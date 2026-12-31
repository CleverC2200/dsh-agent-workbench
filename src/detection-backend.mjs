import { partitionDetection, normalizedObjectKey } from './detection-partition.mjs';
import { inventoryAgeWarning } from './inventory-age-warning.mjs';
import { createGeaRoleAccess } from './role-gea.mjs';
import { isDeepStrictEqual } from 'node:util';
import { warningUnit } from '../business/shared/warning-format.mjs';
import {
  automaticWarningScopes,
  isDailyTimeOnlyEdit,
  warningMetricAgent,
  warningMetricContext,
  warningMetricInfo,
  warningScopeError,
} from '../business/shared/warning-metrics.mjs';
import {
  permitsNullHealthy,
  validateTaskRule,
  displayRule,
  displayValue,
  usesThreeDayPlan,
  checkThreeDayPlan,
} from './task-rules.mjs';
import { warningOwner, ownsWarningTask, createOwnerScopedApi } from './warning-ownership.mjs';
import { deleteDetectionTask } from './task-management.mjs';
import {
  sendPersonalNotification,
  enqueueChanges,
  enqueueNotification,
  drainNotifications,
  requeueFailedNotification,
} from './feishu-warning-transport.mjs';
import {
  baseOwners,
  branchOwners,
  ownerCategories,
  matchWarningOwners,
  resolveWarningRoutes,
  warningOwnerDirectory,
} from './warning-recipient-routing.mjs';
import {
  roleCard,
  compareRoleReadings,
  rolePrompt,
  roleInput,
  roleUnavailable,
  roleMetrics,
  roleHash,
  verifyRole,
} from './role-warning.mjs';
import {
  scopeOptions,
  regionalDeliveries,
  validBinding,
  verifyRegionalBatch,
} from './warning-scopes.mjs';
import { validateOwnerDirectory } from './warning-owner-directory.mjs';
import { normalizeDetectionScope, parseDetectionOutput } from './detection-output.mjs';
import { confirmedGap, detectionNullPolicy, usableRun } from './detection-null-policy.mjs';
import { planningWarningEvents } from './planning-warning-events.mjs';
export const normalizeCutoff = (value) =>
  String(value || '')
    .trim()
    .match(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/)?.[0] || String(value || '').trim();
function compareCutoffs(left, right) {
  const date = /^\d{4}-\d{2}-\d{2}/;
  if (!date.test(left) || !date.test(right)) return 0;
  return left.replace('T', ' ').localeCompare(right.replace('T', ' '));
}
function eventKey(metric, scope, object, rule, period, monitorId, objectName) {
  if (rule.sourceType === 'task')
    return [
      monitorId || '',
      metric,
      scope,
      normalizedObjectKey(scope, object, objectName),
      'task',
      rule.taskQuote,
    ].join('|');
  return [
    monitorId || '',
    metric,
    scope,
    normalizedObjectKey(scope, object, objectName),
    'threshold-' + rule.direction,
    rule.healthyOperator,
    rule.healthy,
    rule.severe,
  ].join('|');
}
export function canonicalize(state) {
  const groups = new Map();
  for (const e of state.events) {
    if (!e.rule) continue;
    e.originalKey ??= e.monitorKey;
    e.monitorKey = eventKey(
      e.metricName,
      e.scopeType,
      e.objectKey,
      e.rule,
      e.period,
      e.monitorId,
      e.scope,
    );
    e.cutoffNote ??= e.cutoff;
    e.cutoff = normalizeCutoff(e.cutoff);
    e.history = (e.history || []).map((h) => ({ ...h, cutoff: normalizeCutoff(h.cutoff) }));
    e.range = displayRule(e.rule, e.unit);
    if (e.eventStatus === '活跃' || (e.eventStatus === '已恢复' && e.pendingClose === true)) {
      if (!groups.has(e.monitorKey)) groups.set(e.monitorKey, []);
      groups.get(e.monitorKey).push(e);
    }
  }
  for (const [key, group] of groups) {
    group.sort((a, b) => new Date(a.first) - new Date(b.first));
    let first = group[0];
    for (const duplicate of group.slice(1)) {
      const pending = [...(first.notifications || []), ...(duplicate.notifications || [])].some(
        (n) => ['待发送', '发送中'].includes(n.status),
      );
      if (pending) {
        first.monitorKey = key + '|episode:' + first.id;
        first = duplicate;
        continue;
      }
      const lastRun =
        new Date(duplicate.lastChecked || duplicate.first) >=
        new Date(first.lastChecked || first.first)
          ? duplicate
          : first;
      const cutoffOrder = compareCutoffs(duplicate.cutoff, first.cutoff);
      const latest = cutoffOrder > 0 ? duplicate : cutoffOrder < 0 ? first : lastRun;
      const lastChecked = lastRun.lastChecked || lastRun.first;
      const history = [
        ...new Map(
          [...(first.history || []), ...(duplicate.history || [])].map((h, _i) => [
            h.runId || `${h.at}|${h.cutoff}|${_i}`,
            h,
          ]),
        ).values(),
      ].sort((a, b) => new Date(a.at) - new Date(b.at));
      const notifications = [
        ...new Map(
          [...(first.notifications || []), ...(duplicate.notifications || [])].map((n) => [
            n.id || JSON.stringify(n),
            n,
          ]),
        ).values(),
      ];
      const retained = {
        id: first.id,
        first: first.first,
        originalKey: first.originalKey,
        monitorKey: key,
      };
      Object.assign(first, latest, retained, {
        history,
        notifications,
        lastChecked,
        hits: new Set(history.filter((h) => h.status !== '健康').map((h) => h.cutoff)).size,
        checkCount: history.length,
      });
      if (cutoffOrder === 0 && history.length > 1)
        first.trend = `${history[history.length - 2].value} → ${history[history.length - 1].value}`;
      duplicate.eventStatus = '已合并';
      duplicate.mergedIntoId = first.id;
    }
  }
  return state;
}
import { createWhitelistStore } from './detection-whitelist.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
const ROOT =
  process.env.GEA_WARNING_HOME || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'warning');
const WARNING_POLL_MS = 20 * 60_000;
const DISPATCH_WINDOW_MS = 5 * 60_000;
const PICKUP_DELAY_MS = 5000;
const DETECTION_TIMEOUT_MS = 9 * 60_000;

function nextPickup(tasks, now, deadline) {
  const local = new Date(now + 8 * 3600000);
  for (const { enabled, deletedAt, schedule } of tasks) {
    if (!enabled || deletedAt || !schedule || schedule.frequency === 'interval') continue;
    const [hour, minute] = String(schedule.time || '09:00')
      .split(':')
      .map(Number);
    const slot = new Date(local);
    slot.setUTCHours(hour, minute, 0, PICKUP_DELAY_MS);
    if (slot <= local) slot.setUTCDate(slot.getUTCDate() + 1);
    const time = slot.getTime() - 8 * 3600000;
    if (!(time > now && time < deadline)) continue;
    const day = slot.getUTCDay() || 7;
    if (
      schedule.frequency === 'daily' ||
      (schedule.frequency === 'workdays' && day <= 5) ||
      (schedule.frequency === 'weekly' && schedule.days?.map(Number).includes(day)) ||
      (schedule.frequency === 'monthly' && Number(schedule.monthday) === slot.getUTCDate())
    )
      deadline = time;
  }
  return deadline;
}

function waitingForDispatch({ tasks, runs }, now) {
  return tasks.some((task) => {
    const due = nextPickup([task], now - DISPATCH_WINDOW_MS, now + 1);
    return (
      due <= now &&
      !runs.some(
        (run) =>
          run.taskId === task.id &&
          run.runKey?.startsWith('xxl-') &&
          Date.parse(run.at) >= due - PICKUP_DELAY_MS,
      )
    );
  });
}

export function cron(s) {
  const time = s.frequency === 'interval' ? '00:00' : s.time;
  if (typeof time !== 'string' || !/^(?:[01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(time))
    throw Error('执行时间无效');
  const [h, m] = time.split(':').map(Number);
  switch (s.frequency) {
    case 'daily':
      return `0 ${m} ${h} * * ?`;
    case 'workdays':
      return `0 ${m} ${h} ? * MON-FRI`;
    case 'weekly': {
      const d = (s.days || []).map(
        (x) => ['', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'][Number(x)],
      );
      if (!d.length || d.some((x) => !x)) throw Error('执行星期无效');
      return `0 ${m} ${h} ? * ${d.join(',')}`;
    }
    case 'monthly':
      if (!/^([1-9]|1[0-9]|2[0-8])$/.test(String(s.monthday))) throw Error('月度日期请选择1至28日');
      return `0 ${m} ${h} ${s.monthday} * ?`;
    case 'interval':
      if (
        !Number.isInteger(Number(s.interval)) ||
        Number(s.interval) < 1 ||
        Number(s.interval) > 23
      )
        throw Error('间隔需为1至23小时');
      return `0 0 0/${s.interval} * * ?`;
    default:
      throw Error('执行频次无效');
  }
}
export function validate(result, task) {
  if (result.complete !== true || !Array.isArray(result.results) || !result.results.length)
    throw Error(result.error || '问数结果不完整，不能判定恢复');
  if (!permitsNullHealthy(task.description)) {
    const missing = result.results.filter((row) => row?.value === null && !confirmedGap(row));
    if (missing.length) {
      const details = missing
        .slice(0, 3)
        .map(
          (row) =>
            String(row.objectName || row.objectKey || '未标明对象') +
            '（' +
            String(row.evidence || '未返回取数依据').slice(0, 160) +
            '）',
        );
      throw Error(
        '有 ' + missing.length + ' 个对象的指标值为空，未更新预警。' + details.join('、'),
      );
    }
  }
  const allowHealthyNull = permitsNullHealthy(task.description);
  const seen = new Set();
  const nullPolicyText = detectionNullPolicy(task);
  for (const x of result.results) {
    if (x.rule || result.rule) x.rule = { ...(x.rule || result.rule) };
    x.scope = normalizeDetectionScope(x.scope);
    if (
      x.scope !== task.scope ||
      typeof x.objectKey !== 'string' ||
      !x.objectKey ||
      seen.has(normalizedObjectKey(task.scope, x.objectKey, x.objectName))
    )
      throw Error('检测颗粒度或对象编码无效');
    seen.add(normalizedObjectKey(task.scope, x.objectKey, x.objectName));
    if ((!allowHealthyNull || warningMetricInfo(task.metric).inventoryAge) && confirmedGap(x)) {
      x.analysis = x.missingReason;
      continue;
    }
    if (x.status === '暂无数据' || (x.dataStatus === 'queried-null' && x.value !== null))
      throw Error('缺数标记与查询结果不一致');
    if (x.rule?.sourceType == null && x.rule?.source === 'task') x.rule.sourceType = 'task';
    if (usesThreeDayPlan(task)) {
      checkThreeDayPlan(x);
      if (confirmedGap(x)) continue;
    }
    if (['gt', 'gte', 'lt', 'lte'].includes(x.rule?.healthyOperator)) {
      const direction = ['gt', 'gte'].includes(x.rule.healthyOperator) ? 'higher' : 'lower';
      if (x.rule.direction && x.rule.direction !== direction)
        x.rule.originalDirection = x.rule.direction;
      x.rule.direction = direction;
    }
    if (x.rule?.sourceType === 'task') {
      if (!x.unit || !x.objectName || !x.period || !x.cutoff || !x.evidence)
        throw Error('任务检测缺少对象、期间、截止时间或取数证据');
      if (validateTaskRule(x, task, nullPolicyText)) continue;
    }
    if (x.value === null)
      throw Error(
        String(x.objectName || x.objectKey) +
          ' 的指标值为空，未满足空值判定规则。' +
          String(x.evidence || '').slice(0, 160),
      );
    if (
      !x.unit ||
      typeof x.objectName !== 'string' ||
      !Number.isFinite(x.value) ||
      !x.period ||
      !x.cutoff ||
      !x.evidence ||
      !x.rule?.source ||
      !x.rule?.id ||
      !x.rule?.version
    )
      throw Error('缺少指标值、期间、截止时间、取数证据或指标库规则');
    const r = x.rule;
    if (!['higher', 'lower'].includes(r.direction) || ![r.healthy, r.severe].every(Number.isFinite))
      throw Error('指标规则尚不支持或缺失，需核查');
    if (
      (r.direction === 'higher' && r.severe > r.healthy) ||
      (r.direction === 'lower' && r.severe < r.healthy)
    )
      throw Error('规则阈值顺序错误');
    if (!r.healthyOperator) {
      const src = r.source.replace(/\s/g, '');
      r.healthyOperator = src.includes('健康x>' + r.healthy)
        ? 'gt'
        : src.includes('健康x≥' + r.healthy) || src.includes('健康x>=' + r.healthy)
          ? 'gte'
          : src.includes('健康x<' + r.healthy)
            ? 'lt'
            : src.includes('健康x≤' + r.healthy) || src.includes('健康x<=' + r.healthy)
              ? 'lte'
              : null;
    }
    if (!['gt', 'gte', 'lt', 'lte'].includes(r.healthyOperator))
      throw Error('健康线比较符缺失，请返回指标库完整规则');
    const v = x.value;
    const healthy =
      r.healthyOperator === 'gt'
        ? v > r.healthy
        : r.healthyOperator === 'gte'
          ? v >= r.healthy
          : r.healthyOperator === 'lt'
            ? v < r.healthy
            : v <= r.healthy;
    const status =
      r.direction === 'higher'
        ? healthy
          ? '健康'
          : v < r.severe
            ? '严重'
            : '预警'
        : healthy
          ? '健康'
          : v > r.severe
            ? '严重'
            : '预警';
    if (x.status !== status) throw Error('AI风险状态与指标库规则不一致');
  }
  return result.results;
}
export function merge(state, task, results, run) {
  for (const row of results) {
    row.cutoffNote = row.cutoff;
    row.cutoff = normalizeCutoff(row.cutoff);
  }
  for (const x of results) {
    if (x.status === '暂无数据') continue;
    const key = eventKey(
      task.metric,
      task.scope,
      x.objectKey,
      x.rule,
      x.period,
      task.id,
      x.objectName,
    );
    let old = state.events.find(
      (e) =>
        e.monitorKey === key &&
        (e.eventStatus === '活跃' || (e.eventStatus === '已恢复' && e.pendingClose === true)),
    );
    if (x.status === '健康' && !old) continue;
    const now = run.at;
    const earlierCutoff = old && compareCutoffs(x.cutoff, old.cutoff) < 0;
    const changed = !old || (!earlierCutoff && old.cutoff !== x.cutoff);
    const unit = warningUnit(x.unit);
    const h = {
      at: now,
      period: x.period,
      cutoff: x.cutoff,
      value: displayValue(x.value, unit),
      status: x.status,
      result: x.status === '健康' ? '指标恢复' : old ? '持续异常，更新原卡片' : '首次发现异常',
      runId: run.id,
    };
    if (old) old.objectKey = x.objectKey;
    if (old && !changed) {
      old.lastChecked = now;
      old.checkCount = (old.checkCount || old.history.length) + 1;
      old.history.push({
        ...h,
        retainedCutoff: earlierCutoff ? 'older' : 'same',
        result: earlierCutoff ? '数据截止早于当前记录，保留原预警' : '数据截止未变化，保留原预警',
      });
      run.unchanged = (run.unchanged || 0) + 1;
      continue;
    }
    const reading = {
      metric: task.metric + ' ' + h.value,
      value: x.value,
      unit,
      rule: x.rule,
      period: x.period,
      cutoff: x.cutoff,
      cutoffNote: x.cutoffNote,
      lastChecked: now,
      evidence: x.evidence,
      trend: old ? displayValue(old.value, warningUnit(old.unit)) + ' → ' + h.value : '首次检测',
      range: displayRule(x.rule, unit),
      target:
        x.rule.kind === 'range' ? `${x.rule.min}—${x.rule.max}${unit}` : `${x.rule.healthy}${unit}`,
      gap:
        x.value === null
          ? '空值按任务规则正常'
          : x.rule.kind === 'range'
            ? x.status === '健康'
              ? '处于任务正常区间'
              : '超出任务正常区间'
            : `距健康线 ${(x.value - x.rule.healthy).toFixed(2)}${unit === '%' ? 'pp' : unit}`,
    };
    if (x.status === '健康') {
      if (old.eventStatus !== '已恢复') {
        old.recoveredAt = now;
        run.recovered++;
      }
      old.eventStatus = '已恢复';
      old.pendingClose = true;
      Object.assign(old, reading);
      old.checkCount = (old.checkCount || 0) + 1;
      old.history.push(h);
      old.diagnosis = x.analysis || '本次检测已恢复正常';
      old.level = '健康';
      continue;
    }
    const event = {
      ...old,
      id: old?.id || 'alert-' + randomUUID(),
      monitorId: task.id,
      monitorKey: key,
      scope: x.objectName,
      scopeType: task.scope,
      objectKey: x.objectKey,
      ...reading,
      metricName: task.metric,
      source: run.runKey?.startsWith('manual-') ? '手动执行 · GEA问数' : 'XXL-JOB · GEA问数',
      first: old?.first || now,
      eventStatus: '活跃',
      pendingClose: true,
      level: x.status,
      diagnosis: x.analysis || '暂无分析说明',
      hits: (old?.hits || 0) + 1,
      checkCount: (old?.checkCount || 0) + 1,
      history: [...(old?.history || []), h],
      task: {
        name: task.name,
        scope: task.scope,
        frequency: task.frequency,
        description: task.description,
        enabled: task.enabled,
      },
      confidence: null,
      dimension: task.scope === '基地' ? 'base' : task.scope === '分仓' ? 'warehouse' : 'category',
    };
    if (old) Object.assign(old, event);
    else state.events.unshift(event);
    old ? run.updated++ : run.created++;
  }
}
export async function installDetection(ctx, roleAccess, register) {
  await mkdir(ROOT, { recursive: true });
  const state = { tasks: [], runs: [], events: [] };
  const store = createWhitelistStore(ctx);
  if (register && !roleAccess) {
    roleAccess = createGeaRoleAccess(store);
    register(roleAccess.query);
  }
  ctx.effect(() => () => {
    void store.close();
  });
  let writes = Promise.resolve();
  const save = (nextState = state) => {
    const snapshot = JSON.stringify(nextState);
    const next = writes.then(async () => {
      await store.save(JSON.parse(snapshot));
    });
    writes = next.catch(() => {});
    return next;
  };
  let serial = Promise.resolve();
  const locked = (fn) => {
    const p = serial.then(() => fn());
    serial = p.catch(() => {});
    return p;
  };
  async function updateLatestState(update) {
    for (let attempt = 0; ; attempt++) {
      const latest = await store.load();
      const { value, changed } = update(latest);
      try {
        if (changed) await save(latest);
      } catch (error) {
        if (attempt < 2 && error.code === 'WARNING_WRITE_CONFLICT') continue;
        throw error;
      }
      Object.assign(state, latest);
      return value;
    }
  }
  async function currentOwner() {
    const response = await ctx.connection
      .createSharedFetchHandler('/api')
      .fetch(new Request('http://host/api/gea-html/identity'));
    if (!response.ok) throw Error('无法读取 GEA 登录身份');
    const result = await response.json();
    return warningOwner(result?.status);
  }
  async function scheduler(input) {
    const response = await ctx.connection.createSharedFetchHandler('/api').fetch(
      new Request('http://host/api/gea-proof/warning/scheduler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
    const body = await response.json();
    if (!response.ok || body.ok !== true)
      throw Object.assign(Error(body.error?.message || '预警调度服务不可用'), {
        status: response.status,
        code: body.error?.code,
      });
    return body.value;
  }
  async function acknowledge(input) {
    try {
      return await scheduler(input);
    } catch (error) {
      if (
        disposed ||
        input.receiptSession == null ||
        error.status < 500 ||
        error.code === 'STALE_LOGIN' ||
        error.message === 'STALE_LOGIN'
      )
        throw error;
      return scheduler(input);
    }
  }
  async function notificationConfig(recipient = 'self') {
    if (recipient === 'none') return null;
    const username =
      recipient === 'self' ? 'self' : recipient.startsWith('gea:') ? recipient.slice(4) : '';
    if (!username) throw Error('请选择有效的GEA飞书接收人');
    const config = await scheduler({ operation: 'feishu-recipient', username });
    return validBinding(config, username === 'self' ? (await currentOwner()).username : username)
      ? config
      : null;
  }
  async function sendNotification(job, entries = []) {
    const regionalBatch = entries.some(({ event }) => regional(event.scopeType));
    if (
      job.kind === 'test' &&
      job.transport === 'shared-feishu-app' &&
      job.receiveId !== (await currentOwner()).username
    )
      throw Error('个人验证只允许发送给本人');
    if (
      regionalBatch ||
      (entries.length && job.kind !== 'test' && job.transport === 'shared-feishu-app')
    ) {
      const task = state.tasks.find((item) => item.id === job.taskId);
      const owner = await currentOwner();
      if (
        !task?.enabled ||
        task.deletedAt ||
        !ownsWarningTask(task, owner) ||
        entries.some(
          ({ event, job: entry }) =>
            event.scopeType !== task.scope ||
            event.monitorId !== task.id ||
            entry.recipientName !== job.recipientName ||
            (event.metricName && event.metricName !== task.metric),
        ) ||
        task.notifyStrategy === 'off'
      )
        throw Error('任务或设置人权限已变更，未推送');
      const recipient = await notificationConfig('gea:' + job.receiveId);
      if (
        !recipient ||
        recipient.recipientName !== job.recipientName ||
        recipient.transport !== job.transport ||
        recipient.receiveIdType !== job.receiveIdType ||
        (recipient.credentialProfile || 'default') !== job.credentialProfile
      )
        throw Error('接收人飞书绑定已变更，未推送');
      const explicit =
        task.notifyStrategy !== 'automatic' &&
        taskRecipients(task).some(
          (id) =>
            id === 'gea:' + job.receiveId || (id === 'self' && owner.username === job.receiveId),
        );
      const automatic = task.notifyStrategy === 'automatic' || task.notifyStrategy === 'combined';
      const owners = !explicit && automatic ? (await store.ownerDirectory.load()).owners : [];
      if (!regional(task.scope)) {
        if (
          !explicit &&
          entries.some(
            ({ event }) =>
              !matchWarningOwners(task.scope, event.scope, owners, event.objectKey).includes(
                'gea:' + job.receiveId,
              ),
          )
        )
          throw Error('通知负责人已变更，未推送');
      } else
        await verifyRegionalBatch(
          task,
          job,
          entries,
          recipient,
          await regions(),
          owners,
          explicit,
          roleAccess?.authorizeObject?.bind(roleAccess),
        );
    }
    if (job.transport !== 'shared-feishu-app') return sendPersonalNotification(job);
    let result;
    try {
      result = await scheduler({
        operation: 'feishu-send',
        taskId: job.taskId,
        username: job.receiveId,
        uuid: job.uuid,
        card: job.card,
      });
    } catch {
      throw Object.assign(Error('飞书发送结果待核实，请核对原通知；不自动重发'), { unknown: true });
    }
    if (
      result?.ok !== true ||
      typeof result.messageId !== 'string' ||
      !/^om_[a-zA-Z0-9_-]+$/.test(result.messageId)
    )
      throw Object.assign(Error(result?.error || '飞书通知未取得成功回执'), {
        unknown: result?.unknown !== false || result?.ok !== false || Boolean(result?.messageId),
        retryable:
          result?.unknown === false &&
          result?.ok === false &&
          result?.retryable === true &&
          !result?.messageId,
      });
    return result;
  }
  const xxl = (path, data) => scheduler({ operation: 'xxl', path, data });
  async function configure(t, edit = false) {
    const body = {
      jobGroup: '1',
      jobDesc: t.name,
      author: 'GEA',
      scheduleType: t.schedule.frequency === 'interval' ? 'FIX_RATE' : 'CRON',
      scheduleConf:
        t.schedule.frequency === 'interval'
          ? String(Number(t.schedule.interval) * 3600)
          : cron(t.schedule),
      misfireStrategy: 'DO_NOTHING',
      executorRouteStrategy: 'FIRST',
      executorHandler: 'geaDetectionHandler',
      executorParam: JSON.stringify({ taskId: t.id }),
      executorBlockStrategy: 'DISCARD_LATER',
      executorTimeout: '600',
      executorFailRetryCount: '0',
      glueType: 'BEAN',
      alarmEmail: '',
      childJobId: '',
    };
    if (edit) body.id = String(t.jobId);
    const id = await xxl(edit ? '/jobinfo/update' : '/jobinfo/add', body);
    if (!edit) {
      const jobId = Number(id);
      if (!Number.isSafeInteger(jobId) || jobId <= 0) throw Error('未取得有效的调度任务编号');
      t.jobId = jobId;
    }
  }
  async function saveConfiguredTask(old, task) {
    const tasks = old ? state.tasks.map((t) => (t === old ? task : t)) : [task, ...state.tasks];
    try {
      await save({ ...state, tasks });
      state.tasks = tasks;
      return task;
    } catch (error) {
      if (!old || error.code !== 'WARNING_WRITE_CONFLICT') throw error;
    }
    return updateLatestState((latest) => {
      const index = latest.tasks.findIndex((entry) => entry.id === old.id);
      const current = latest.tasks[index];
      if (
        !current ||
        !isDeepStrictEqual({ ...current, lastRun: old.lastRun }, { ...old, lastRun: old.lastRun })
      )
        throw Error('调度已提交，但任务配置已被其他会话修改，请刷新并核对执行时间');
      const updated = { ...task };
      if (current.lastRun !== undefined) updated.lastRun = current.lastRun;
      latest.tasks[index] = updated;
      return { changed: true, value: updated };
    });
  }

  async function setTaskEnabled(task, enabled) {
    await xxl(enabled ? '/jobinfo/start' : '/jobinfo/stop', { id: String(task.jobId) });
    const updated = { ...task, enabled };
    const tasks = state.tasks.map((entry) => (entry.id === task.id ? updated : entry));
    await save({ ...state, tasks });
    state.tasks = tasks;
    return updated;
  }
  const DEFAULT_AGENT = 'gea-html-inventory-apsplan';
  async function availableAgents() {
    const registry = ctx.get('agentPresets');
    if (!registry) throw Error('Agent列表暂不可用');
    return (await registry.list())
      .filter((x) => x.id.startsWith('gea-html-inventory-') || x.id === 'gea-readonly')
      .map((x) => ({ id: x.id, name: x.name || x.id, broken: x.broken || null }));
  }
  async function metricInfo(name) {
    return warningMetricInfo(name);
  }

  async function ai(t, run, signal) {
    const metric = warningMetricInfo(t.metric);
    const scopeError = t.kind === 'role' ? '' : warningScopeError(metric, t.scope);
    if (scopeError) {
      if (metric.name === '产销进度偏差率' && t.scope === '品类*基地') throw Error(scopeError);
      throw Error(scopeError + '，请在检测任务中修改后重新执行');
    }

    const requestedAgent = t.agentPreset || DEFAULT_AGENT;
    const agents = await availableAgents();
    const chosen = agents.find((x) => x.id === requestedAgent);
    if (!chosen || chosen.broken) throw Error('所选Agent不可用，请重新选择');
    run.requestedAgent = { id: chosen.id, name: chosen.name };
    let sessionCwd = process.env.GEA_DETECTION_SESSION_CWD;
    if (!sessionCwd) {
      try {
        sessionCwd = (await readFile(ROOT + '/config/session-workspace.txt', 'utf8')).trim();
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    sessionCwd = sessionCwd || ROOT;
    signal.throwIfAborted();
    const created = await ctx.sessionController.create({ cwd: sessionCwd, agentPreset: chosen.id });
    signal.throwIfAborted();
    run.sessionId = created.sessionId;
    if (t.kind === 'role') roleAccess?.bind?.(t, run, signal);
    run.sessionCwd = sessionCwd;
    if (created.agentPreset)
      run.actualAgent = {
        id: created.agentPreset,
        name: agents.find((x) => x.id === created.agentPreset)?.name || created.agentPreset,
      };
    const metricContext = warningMetricContext(metric);
    run.context = { metricContext, scope: t.scope, description: t.description };
    if (t.kind === 'role' && roleAccess?.requiresBatch?.(t.metrics)) {
      const answer = await roleAccess.query(run.sessionId, run.id);
      signal.throwIfAborted();
      return JSON.parse(answer);
    }
    const prompt =
      t.kind === 'role'
        ? rolePrompt(roleInput(t, run)) +
          (roleAccess?.bind
            ? '\n本次唯一取数入口为 gea_warning_read，传本次 executionId。该工具按任务逐项执行已授权的 GEA 指标查询及规则核对，一次返回所有指标。保留工具原始精度、单位、对象编码、对象名称、目标和缺数原因，按其结果返回完整 JSON。勿在其他工具或历史记录中补数。证据不全返回 review。'
            : '')
        : `指标：${t.metric}
检测范围：${t.scope}
${regional(t.scope) ? '按业务组织目录分组，objectKey 必须返回该层级的真实业务编码，objectName 返回该层级名称。不得用名称代替编码或跨层级推断。' : ''}
任务说明：${t.description}
已固定的V0.6指标口径：${JSON.stringify(metricContext)}
以上定义、公式、排除项、统计期间与单位须在取数和汇总中一致执行，不得另查其他版本覆盖。阈值未维护时不能自行推断健康线。实际数据仍使用当前授权工具查询。查询前按模型名核对已发布字段及口径，查询 Cube 时在每个 query 中指定 total: true，分页查完并核实完整性。协同工作台的订单满足率、作废率、改单率分别核对 workbench_fulfillment_qa、workbench_cancellation_qa、workbench_amendment_qa，不套用于基地或分仓库存同名指标。产销进度偏差率不得用需求量与实际产量之比代替；缺少同口径指标或缺少分子、分母时，指出缺少的数据及检测范围。${t.scope === '分仓' ? '\n分仓检测按有权限查询的分仓逐仓分组，以分仓编码或仓名识别；不能用实际发货基地、大区或省区替代。' : ''}
当前上海时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
空值处理补充：${detectionNullPolicy(t)}
${usesThreeDayPlan(t) ? '仅检测范围为品类*基地时，缺口通过 gea_current_shortage 的 view="base-categories"、locationType="基地" 查询。按全部返回的基地品类逐项判断，保留跳过项，不得以待映射项否定其他对象。对每项原样返回 shortage 为 value、unmappedRemaining 为待映射需求上限（没有时也须保留工具返回的 0）；缺口区间跨风险线时只跳过该项。未映射需求不直接加到缺口上，已核实排产量须严格大于缺口加待映射上限才能认定覆盖。仅收集可核验排产数据，单位不明、重复单或缺天只影响相关对象。缺口单位为件，rule 使用 sourceType:"task"、healthy:0、healthyOperator:"lte"。每个正缺口对象另返回 plan，包含 baseDays（以缺口截止日次日起连续3天中，该基地全品类有排产记录的日期去重数组，YYYY-MM-DD）、hasOrders（该品类有单为 true）、verifiedQty（同基地同品类三天合计已核实件数）、unresolved（空数量、重复或单位不明等待核实的分组数）。仅完整查完基地三天且该品类无单时按0件。已核实排产量大于缺口时可判预警并注明下限，其他数据不足的正缺口保留待核实。无缺口优先判健康。' : ''}
已核实的局部缺数必须继续检测其他对象，逐对象隔离异常。授权范围与对象清单完整时，个别对象映射缺失、重复、口径证据不足、分母无效或排产不完整，保留其标识和证据，返回 value:null、dataStatus:"invalid"、status:"暂无数据"、missingReason 写明原因，整体 complete:true，不设置顶层 error。不得因局部异常丢弃其他已确认结果，保留全部对象和有效异常。已成功查询、分页完整、无漏项，且仅个别或全部对象缺值（含零分母）时仍返回 complete:true。空值按任务规则正常的情形遵循上面的补充。其余已核实缺值的对象必须返回 value:null、dataStatus:"queried-null"、status:"暂无数据"、missingReason 写具体缺数原因，保留对象编码、名称、维度、期间、截止时间、单位和 evidence 取数依据。不得补零、判健康或据此恢复预警。缺失数据源、口径不可用、查询失败、未取全分页或对象漏返时必须返回 complete:false。

请使用已授权的问数和知识库工具完成检测，按指标定义、统计期间和规则查询该范围的全部对象，包括健康对象。区分事实与待核查原因；任务说明中明确的阈值、区间和空值处理规则优先于指标库，规则来源标为任务自定义；缺少指标库编号、版本或严重阈值不能单独作为失败理由。任务未指定的规则使用上面的V0.6固定配置，不再查询外部指标库；任务说明可补充阈值和空值判定，但不改变本指标的定义、公式和排除范围。成功查询且返回空值时，若任务明确指定空值算正常，则按正常返回；不得将工具报错、查询失败或遗漏对象当成空值。整批无法核实维度、规则、数据覆盖或指标来源时，不要猜测，返回完整性失败，避免错误判断预警恢复。仅执行只读查询。无人值守任务不得请求权限升级或等待人工审批；所需工具不可用时立即返回完整性失败并说明具体错误。

面向用户的说明（如 analysis）中，指标值、比率、差值等数字按原单位四舍五入保留 1 位小数，例如 13.7841 天写为 13.8 天，12 天写为 12.0 天。业务日期、统计期间、编号以及引用的规则原文保持原样。结构化 value、规则阈值和风险判断使用原始精度。
百分比的 unit 统一返回 %。若按自然日累计，period 写实际包含的首末日期，cutoff 写最后纳入的业务日期，不把次日零点的开区间边界当成多一天。非日粒度保留实际截至时刻。evidence 和 analysis 使用业务名称与实际数量，保留可复核的计算依据，不重复统计期间，不输出技术字段、内部参数、版本号或查询语句。健康时只说明本次达标的事实，不沿用异常处置建议。

最终回复只输出一个完整的 JSON 对象。使用以下格式；字段值必须依据实际查询，不得照抄示例或编造。每个对象必须具有唯一且稳定的 objectKey；优先使用来源系统稳定编码，若只能用名称，直接用 objectName，不拼接检测范围。value 为数值，百分比用 0 至 100 的数值；已核实空值按上文逐对象处理。仅任务明确允许空值正常时，空值对象的 status 返回健康，analysis 注明非实测达标。scope 必须与检测范围一致，period 为实际统计期间，cutoff 为业务数据截止时间。rule 的健康线比较符 healthyOperator 只能为 gt、gte、lt、lte，direction 只能为 higher 或 lower。有效值的 status 按规则返回健康、预警或严重。规则编号或版本未登记时请明确标注，不得编造。任务自定义规则使用 sourceType:"task"；taskQuote 逐字引用“任务说明”中的原文，包含其中实际写明的阈值和空值条款，不添加标题或系统的“空值处理补充”。仅当任务原文明示空值正常时使用 nullPolicy:"healthy"；id 和 version 由系统记录。没有严重阈值时 severe:null，异常只判预警。任务自定义严重线包含相等时，≥ 使用 severeOperator:"gte"，≤ 使用 severeOperator:"lte"；severe 保留原阈值，不减精度。缺口量为零健康的规则优先判断零缺口。双侧区间使用 kind:"range"、min、max（含边界为正常）；例如偏离目标超过±20%，min=目标×0.8，max=目标×1.2，计算须有工具证据，保留原指标值和单位。不要硬套单侧阈值结构。
{"complete":true,"results":[{"scope":"检测范围","objectKey":"稳定对象编码或名称","objectName":"对象名称","value":0,"unit":"单位","period":"统计期间","cutoff":"业务数据截止时间","status":"健康或预警或严重","evidence":"取数及规则依据","analysis":"事实及待核查原因","rule":{"id":"规则编号或未登记","version":"规则版本或未登记","source":"规则来源","direction":"higher或lower","healthy":0,"healthyOperator":"gt或gte或lt或lte","severe":0}}]}
无法完整可靠检测时返回 {"complete":false,"error":"指标、范围、缺失对象数量、示例及具体原因"}。`;
    run.prompt = prompt;
    await ctx.sessionController.prompt(
      {
        requestId: 'request-' + randomUUID(),
        sessionId: created.sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
        clientTimeZone: 'Asia/Shanghai',
      },
      signal,
    );
    try {
      const stream = ctx.sessionController.follow(
        { address: { kind: 'session', sessionId: created.sessionId }, maxMessages: 100 },
        signal,
      );
      let texts = [];
      for await (const frame of stream) {
        signal.throwIfAborted();
        const events =
          frame.type === 'snapshot'
            ? frame.records.map((r) => r.event)
            : frame.type === 'event'
              ? [frame.event]
              : [];
        for (const e of events) {
          if (e.type === 'approval/asked') {
            try {
              await ctx.sessionController.cancel({ sessionId: created.sessionId });
            } catch {}
            throw Error(
              '检测需要人工权限审批，无人值守任务已停止；请检查 Agent 工具权限及检测会话工作目录配置。',
            );
          }
          if (e.type === 'tool/result' && e.data?.message?.isError) {
            const content = e.data.message.content || [];
            const errorText = content
              .filter((x) => x.type === 'text')
              .map((x) => x.text || '')
              .join(' ');
            if (/SetNamedSecurityInfoW failed.*grantWrite/i.test(errorText)) {
              try {
                await ctx.sessionController.cancel({ sessionId: created.sessionId });
              } catch {}
              throw Error(
                '检测会话工作目录沙箱授权失败（Win32 5）；请检查目录权限或配置 GEA_DETECTION_SESSION_CWD。',
              );
            }
          }
          if (e.type === 'request/header') {
            const config = e.data?.header?.config;
            if (config?.provider && config?.model) {
              run.actualModel = {
                provider: String(config.provider),
                model: String(config.model),
                ...(config.reasoningEffort
                  ? { reasoningEffort: String(config.reasoningEffort) }
                  : {}),
              };
            }
          }
          if (e.type === 'assistant/message') {
            const m = e.data?.message;
            const parts = m?.content || [];
            const text =
              typeof parts === 'string'
                ? parts
                : parts
                    .filter((p) => p.type === 'text')
                    .map((p) => p.text)
                    .join('');
            if (text) texts.push(text);
          }
          if (e.type === 'turn/end') {
            if (e.data?.reason?.kind === 'error')
              throw Error(e.data.reason.error?.message || 'Agent 检测执行失败');
            if (e.data?.reason?.kind !== 'completed')
              throw Error('Agent 检测未正常完成，请检查执行记录');
            return parseDetectionOutput(texts, e.data.reason);
          }
        }
      }
    } finally {
      if (signal.aborted && t.kind === 'role') {
        try {
          await ctx.sessionController.cancel({ sessionId: created.sessionId });
        } catch {}
      }
    }
    throw Error('问数执行未完成');
  }
  const running = new Set();
  function taskRecipients(task) {
    return (
      task?.notifyRecipients ??
      (task?.notifyRecipient === 'none' ? [] : [task?.notifyRecipient || 'self'])
    );
  }

  function settleInterrupted(latest, owner) {
    const cutoff = Date.now() - DETECTION_TIMEOUT_MS - 60_000;
    const owned = new Set(
      latest.tasks
        .filter((t) => !t.deletedAt && !running.has(t.id) && ownsWarningTask(t, owner))
        .map((t) => t.id),
    );
    let changed = false;
    for (const run of latest.runs) {
      if (!owned.has(run.taskId) || run.status !== '执行中' || !(Date.parse(run.at) <= cutoff))
        continue;
      run.status = '待核实';
      run.result = '检测中断，超过10分钟未收到最终回执，未自动重跑。';
      run.completedAt = new Date().toISOString();
      changed = true;
    }
    return changed;
  }

  async function startTask(id, runKey) {
    const owner = await currentOwner();
    return locked(async () => {
      const { task, run, started } = await updateLatestState((latest) => {
        const task = latest.tasks.find((entry) => entry.id === id);
        if (!task || !task.enabled || task.deletedAt) throw Error('检测任务不存在或已停用');
        if (!ownsWarningTask(task, owner)) throw Error('请使用预警设置人的账号执行检测');
        const recovered = settleInterrupted(latest, owner);
        const previous = latest.runs.find(
          (entry) => entry.runKey === runKey && entry.taskId === id,
        );
        if (previous) {
          if (previous.status === '执行中' && task.kind !== 'role')
            throw Error('上次执行状态仍待核实，请勿重复执行');
          return { value: { task, run: previous, started: false }, changed: recovered };
        }
        if (running.has(id)) throw Error('上一次检测仍在执行');
        const run = {
          id: 'run-' + randomUUID(),
          runKey,
          taskId: id,
          name: task.name,
          ...(task.kind === 'role'
            ? {
                kind: 'role',
                configVersion: task.configVersion,
                recipient: task.recipient,
                metrics: task.metrics,
                schedule: task.schedule,
              }
            : {}),
          at: new Date().toISOString(),
          status: '执行中',
          created: 0,
          updated: 0,
          recovered: 0,
        };
        latest.runs.unshift(run);
        return { value: { task, run, started: true }, changed: true };
      });
      if (!started) {
        if (
          task.kind === 'role' &&
          run.delivery?.status === '待发送' &&
          roleReady &&
          !running.has(task.id)
        ) {
          return {
            run,
            completion: deliverRole(task, run, AbortSignal.timeout(DETECTION_TIMEOUT_MS)),
          };
        }
        return { run, completion: Promise.resolve(run) };
      }
      running.add(id);
      return { run, completion: executeTask(task, run) };
    });
  }

  async function runTask(id, runKey) {
    return (await startTask(id, runKey)).completion;
  }

  async function startManualRun(id, key) {
    const role = state.tasks.some((t) => t.id === id && t.kind === 'role');
    if (role && !/^[a-zA-Z0-9-]{16,64}$/.test(key ?? '')) throw Error('缺少执行请求编号');
    const { run, completion } = await startTask(id, 'manual-' + (role ? key : randomUUID()));
    void completion.then(() => deliver()).catch(() => {});
    return role ? { id: run.id, taskId: run.taskId, status: run.status, at: run.at } : run;
  }

  function completeRun(task, run, complete) {
    return updateLatestState((latest) => {
      if (
        !ownsWarningTask(
          latest.tasks.find((entry) => entry.id === task.id),
          task.owner,
        )
      )
        throw Error('登录身份已变化，检测回执待核实');
      const stored = latest.runs.find((entry) => entry.id === run.id && entry.taskId === task.id);
      if (!stored) throw Error('无法核对原执行记录');
      if (stored.status !== '执行中') return { value: stored, changed: false };
      Object.assign(stored, run, { completedAt: new Date().toISOString() });
      complete(latest, stored);
      return { value: stored, changed: true };
    });
  }

  const roleReady =
    typeof roleAccess?.authorize === 'function' && typeof roleAccess?.evidence === 'function';
  async function authorizeRole(task, stage, run) {
    if (!roleReady) throw Error(roleUnavailable);
    const owner = await currentOwner();
    if (
      !ownsWarningTask(task, owner) ||
      (await roleAccess.authorize({ owner, task, stage, run })) !== true
    )
      throw Object.assign(Error('设置人或接收人权限不足'), { code: 'ROLE_BLOCKED' });
    const metrics = await roleMetrics(
      task.metrics.map((m) => ({
        metricName: m.metricName,
        ...(m.thresholds ? { thresholds: m.thresholds } : {}),
        dimension: m.dimensions.join('*'),
        scope: m.scope,
      })),
      store.scopes,
    );
    if (!isDeepStrictEqual(metrics, task.metrics))
      throw Error('指标规则或组织范围已变更，请重新确认角色预警');
    const config = await notificationConfig('gea:' + task.recipient.id);
    if (!config || config.recipientName !== task.recipient.name)
      throw Error('接收人飞书绑定已失效');
  }
  async function saveRole(v) {
    if (Object.hasOwn(v, 'scope')) throw Error('人员预警不能设置任务级范围，请按指标分别设置');
    cron(v.schedule);
    const id = String(v.recipient?.id ?? '').trim();
    if (!/^[A-Za-z0-9._@-]{1,100}$/.test(id)) throw Error('请选择接收人');
    const old =
      v.id &&
      state.tasks.find(
        (t) => t.id === v.id && t.kind === 'role' && !t.deletedAt && ownsWarningTask(t, v.owner),
      );
    if (v.id && (!old || old.recipient.id !== id || running.has(v.id)))
      throw Error('角色任务不存在、正在执行或接收人已改变');
    if (
      state.tasks.some(
        (t) =>
          t.kind === 'role' &&
          !t.deletedAt &&
          t.id !== old?.id &&
          ownsWarningTask(t, v.owner) &&
          t.recipient.id === id,
      )
    )
      throw Error('该接收人已有角色预警，请去编辑');
    const config = await notificationConfig('gea:' + id);
    if (!config?.recipientName || config.recipientName !== v.recipient.name)
      throw Error('请核实接收人的飞书账号和姓名');
    const metrics = await roleMetrics(v.metrics, store.scopes);
    const count = state.tasks.filter(
      (t) => t.kind === 'role' && t.recipient.id === id && ownsWarningTask(t, v.owner),
    ).length;
    const task = {
      ...old,
      kind: 'role',
      name: config.recipientName + '的角色预警',
      recipient: { id, name: config.recipientName },
      owner: v.owner,
      definedBy: v.owner.name,
      createdAt: old?.createdAt ?? new Date().toISOString(),
      id: old?.id ?? 'monitor-' + roleHash([v.owner.key, id, count]),
      metrics,
      metric: metrics[0].metricName,
      scope: metrics[0].dimensions.join('*'),
      description: '按指标库逐项检测',
      agentPreset: DEFAULT_AGENT,
      configVersion: (old?.configVersion ?? 0) + 1,
      schedule: v.schedule,
      frequency: String(v.frequency ?? '').slice(0, 80),
      notifyRecipients: ['gea:' + id],
      enabled: old?.enabled ?? false,
    };
    if (roleReady) {
      await authorizeRole(task, 'save');
      await configure(task, Boolean(old?.jobId));
    } else if (old?.jobId) throw Error(roleUnavailable);
    const saved = await saveConfiguredTask(old, task);
    if (!old && roleReady) return setTaskEnabled(saved, true);
    return saved;
  }
  async function mayReadRole(task, run, historyCache) {
    if (
      !roleReady ||
      !task ||
      task.deletedAt ||
      !run?.metrics ||
      task.id !== run.taskId ||
      task.recipient.id !== run.recipient?.id
    )
      return false;
    try {
      const owner = await currentOwner();
      if (!ownsWarningTask(task, owner)) return false;
      const snapshot = {
        ...task,
        metrics: run.metrics,
        recipient: run.recipient,
        schedule: run.schedule,
        configVersion: run.configVersion,
        metric: run.metrics[0].metricName,
        scope: run.metrics[0].dimensions.join('*'),
      };
      return (
        (await roleAccess.authorize({
          owner,
          task: snapshot,
          stage: 'history',
          run,
          historyCache,
        })) === true
      );
    } catch {
      return false;
    }
  }
  async function executeRole(t, run, signal) {
    await authorizeRole(t, 'run', run);
    signal.throwIfAborted();
    const request = roleInput(t, run);
    const answer = await ai(t, run, signal);
    signal.throwIfAborted();
    if (answer?.status === 'blocked')
      throw Object.assign(Error('授权不足，已阻止检测'), { code: 'ROLE_BLOCKED' });
    if (answer?.status === 'review')
      throw Object.assign(Error('本次检测范围、规则或取数完整性待核实'), { code: 'ROLE_REVIEW' });
    const evidence = await roleAccess.evidence({
      task: t,
      executionId: run.id,
      sessionId: run.sessionId,
      signal,
    });
    const verified = verifyRole(request, answer, evidence);
    const prior = state.runs
      .filter((r) => r.taskId === t.id && r.id !== run.id && r.at <= run.at)
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    const readable = prior?.roleResult && (await mayReadRole(t, prior));
    signal.throwIfAborted();
    const persisted = await locked(() =>
      completeRun(t, run, (latest, receipt) => {
        const active = latest.tasks.find((x) => x.id === t.id);
        active.lastRun = receipt.at;
        const previous = latest.runs
          .filter((r) => r.taskId === t.id && r.id !== run.id && r.at <= run.at)
          .sort((a, b) => b.at.localeCompare(a.at))[0];
        receipt.roleResult = structuredClone(verified);
        const comparable = readable && prior.id === previous?.id;
        compareRoleReadings(receipt, comparable ? prior : previous ? {} : null);
        if (
          comparable &&
          receipt.roleResult.metrics.some((m) =>
            m.objects.some((o) => Number.isFinite(o.previousValue)),
          )
        )
          receipt.previousRunId = prior.id;
        receipt.status = verified.status;
        receipt.result =
          '检测 ' +
          verified.metrics.length +
          ' 项，异常 ' +
          verified.abnormal +
          ' 项' +
          (verified.outsideDirectory
            ? '，授权组织目录外 ' + verified.outsideDirectory + ' 组未纳入'
            : '') +
          (verified.objectGaps ? '，缺数对象 ' + verified.objectGaps + ' 个' : '') +
          (verified.unavailable.length ? '，未取得结果 ' + verified.unavailable.join('、') : '');
        receipt.delivery = {
          id: roleHash([t.owner.key, t.id, run.id, t.recipient.id, 'feishu']),
          templateVersion: 'role-alert-v2',
          status: verified.abnormal ? '待发送' : '无需发送',
          ...(!verified.abnormal
            ? {
                reason:
                  verified.status === '暂无数据'
                    ? '无有效结果'
                    : verified.status === '部分成功'
                      ? '有效对象均健康，部分缺数'
                      : '全部健康',
              }
            : {}),
        };
      }),
    );
    return deliverRole(t, persisted, signal);
  }
  const oversizedDeliveries = new Set();
  function roleQueueView(row, runs) {
    const delivery = row.delivery;
    if (row.kind !== 'role' || delivery?.status !== '待发送') return row;
    if (delivery.messageId || delivery.attemptedAt)
      return { ...row, delivery: { ...delivery, status: '待核实' } };
    const deadline = Date.parse(row.completedAt || row.at) + 60 * 60_000;
    const newer = runs.some(
      (r) =>
        r.taskId === row.taskId &&
        r.at > row.at &&
        usableRun(r.status) &&
        Date.parse(r.completedAt || r.at) <= deadline,
    );
    if (!newer && deadline >= Date.now()) {
      if (!oversizedDeliveries.has(delivery.id)) return row;
      return {
        ...row,
        delivery: { ...delivery, status: '未发送', reason: '预警记录超出回写容量，未发起投递' },
      };
    }
    const reason = newer
      ? '已有更新的检测批次，旧批次未发送'
      : '待发超过一小时，请重新检测以免推送过期数据';
    return { ...row, delivery: { ...delivery, status: '未发送', reason } };
  }
  async function deliverRole(t, persisted, signal) {
    if (persisted.delivery?.status !== '待发送') return persisted;
    const run = persisted;
    return locked(async () => {
      const claim = await updateLatestState((latest) => {
        const row = latest.runs.find((r) => r.id === run.id && r.taskId === t.id);
        if (
          row?.delivery?.status !== '待发送' ||
          row.delivery.messageId ||
          row.deletedAt ||
          row.delivery.id !== persisted.delivery.id
        )
          return { value: null, changed: false };
        const current = roleQueueView(row, latest.runs);
        if (current.delivery.status !== '待发送') {
          if (current.delivery.status !== '未发送') return { value: null, changed: false };
          row.delivery = current.delivery;
          return { value: null, changed: true };
        }
        const active = latest.tasks.find((x) => x.id === t.id);
        if (
          !active?.enabled ||
          !ownsWarningTask(active, t.owner) ||
          active.deletedAt ||
          active.configVersion !== t.configVersion ||
          row.configVersion !== active.configVersion ||
          row.recipient?.id !== active.recipient.id ||
          active.recipient.id !== t.recipient.id
        ) {
          row.delivery.status = '配置已变更，取消发送';
          return { value: null, changed: true };
        }
        row.delivery.status = '发送中，待核实';
        row.delivery.attemptedAt = new Date().toISOString();
        row.delivery.card ??= roleCard(row, active.definedBy || active.owner?.name);
        return { value: row.delivery, changed: true };
      }).catch(async (error) => {
        if (error.code !== 'WARNING_RECORD_TOO_LARGE') throw error;
        await updateLatestState((latest) => {
          const row = latest.runs.find((r) => r.taskId === t.id && r.id === run.id);
          if (
            row?.delivery?.id !== persisted.delivery.id ||
            row.delivery.status !== '待发送' ||
            row.delivery.attemptedAt ||
            row.delivery.messageId
          )
            return { changed: false };
          row.delivery.status = '未发送';
          row.delivery.reason = '回执容量不足，未发起投递，请缩小单次检测范围';
          return { changed: true };
        });
        return null;
      });
      if (!claim)
        return roleQueueView(state.runs.find((r) => r.id === run.id) ?? persisted, state.runs);
      let outcome;
      const attempts = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        let submitted = false;
        try {
          await authorizeRole(t, 'send', persisted);
          if (
            persisted.previousRunId &&
            !(await mayReadRole(
              t,
              state.runs.find((r) => r.id === persisted.previousRunId),
            ))
          )
            throw Error('历史对比数据授权已变更，已停止投递');
          signal.throwIfAborted();
          submitted = true;
          const response = await sendNotification({
            transport: 'shared-feishu-app',
            taskId: t.id,
            receiveId: t.recipient.id,
            uuid: claim.id,
            card: claim.card,
          });
          outcome = {
            status: '已发送',
            messageId: response.messageId,
            sentAt: new Date().toISOString(),
          };
        } catch (e) {
          outcome = {
            status: e.unknown ? '发送待核实' : '未发送',
            reason: String(e.message || '无法核实投递结果').slice(0, 200),
          };
          if (submitted && attempt === 0 && e.retryable === true && !e.unknown) {
            attempts.push({ ...outcome, submitted, at: new Date().toISOString() });
            continue;
          }
        }
        attempts.push({ ...outcome, submitted, at: new Date().toISOString() });
        break;
      }
      return updateLatestState((latest) => {
        const row = latest.runs.find((r) => r.taskId === t.id && r.id === run.id);
        if (row?.delivery?.id !== claim.id) throw Error('发送回执不匹配');
        if (row.delivery.messageId || row.delivery.status !== '发送中，待核实')
          return { value: row, changed: false };
        Object.assign(row.delivery, outcome, { attempts });
        return { value: row, changed: true };
      });
    });
  }
  async function prepareMetric(t, run, signal) {
    const result = warningMetricInfo(t.metric).inventoryAge
      ? await inventoryAgeWarning(t, store, signal)
      : await ai(t, run, signal);
    signal.throwIfAborted();
    run.response = result;
    const checked = partitionDetection(result, t, validate);
    run.response.results = checked;
    const gaps = checked.filter((row) => row.status === '暂无数据');
    const rows = checked.filter((row) => row.status !== '暂无数据');
    const resolvedAccounts = new Map();
    async function resolveRecipient(account) {
      if (resolvedAccounts.has(account)) return resolvedAccounts.get(account);
      const config = await notificationConfig(account);
      if (config) resolvedAccounts.set(account, config);
      return config;
    }
    const automatic = t.notifyStrategy === 'automatic' || t.notifyStrategy === 'combined';
    const validRegions = new Set();
    const regionIssues = [];
    let authorized = new Map();
    if (rows.length && regional(t.scope) && t.notifyStrategy !== 'off') {
      try {
        authorized = new Map(
          (await regions()).filter((o) => o.type === t.scope).map((o) => [o.id, o]),
        );
        for (const row of rows) {
          const org = authorized.get(row.objectKey);
          if (org && [org.name, org.label].includes(row.objectName))
            validRegions.add(row.objectKey);
          else regionIssues.push(row.objectName + '：组织编码或授权范围待核实');
        }
      } catch {
        regionIssues.push('组织目录加载失败，未推送');
      }
    }
    if (t.notifyStrategy === 'off') run.notificationsDisabled = true;
    const recipients =
      !rows.length || t.notifyStrategy === 'automatic' || t.notifyStrategy === 'off'
        ? []
        : taskRecipients(t);
    let routing;
    if (rows.length && automatic) {
      try {
        const directory = await store.ownerDirectory.load();
        let active = directory.owners;
        const invalid = [];
        if (regional(t.scope)) {
          active = active.filter(
            (o) => o.type === t.scope && authorized.get(o.objectKey)?.name === o.scope,
          );
          for (const row of rows) {
            if (!validRegions.has(row.objectKey)) {
              active = active.filter((o) => o.objectKey !== row.objectKey);
            } else if (
              !active.some((o) => o.objectKey === row.objectKey) &&
              directory.owners.some((o) => o.type === t.scope && o.objectKey === row.objectKey)
            )
              invalid.push(row.objectName + '：组织关系已失效');
          }
        }
        routing = await resolveWarningRoutes(rows, t.scope, resolveRecipient, active);
        routing.unresolved.push(...invalid);
        run.notificationRouting = {
          strategy: t.notifyStrategy,
          directoryRevision: directory.revision,
          matches: rows.map((row) => ({
            objectKey: row.objectKey,
            objectName: row.objectName,
            recipients: (routing.routes.get(row.objectKey) || []).map((person) => ({
              name: person.recipientName,
              account: person.receiveId,
            })),
          })),
        };
      } catch (error) {
        routing = {
          routes: new Map(),
          unresolved: ['负责人配置未能读取，无法向对应负责人推送：' + error.message],
        };
      }
    }
    const resolved = await Promise.allSettled(recipients.map(resolveRecipient));
    const deliveryConfig = resolved.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : [],
    );
    const unavailable = recipients.length - deliveryConfig.length;
    const issues = [...regionIssues, ...(routing?.unresolved ?? [])];
    if (unavailable) issues.push(unavailable + ' 位指定接收人不可用');
    const regionalBatch =
      rows.length && regional(t.scope) && (automatic || deliveryConfig.length)
        ? await regionalDeliveries(
            t,
            run.id,
            rows.filter((row) => validRegions.has(row.objectKey)),
            routing?.routes,
            deliveryConfig,
            roleAccess?.authorizeObject?.bind(roleAccess),
          )
        : null;
    if (regionalBatch) {
      issues.push(...regionalBatch.issues);
      run.notificationRouting = {
        ...run.notificationRouting,
        strategy: t.notifyStrategy,
        matches: regionalBatch.matches,
      };
    }
    if (issues.length) run.notificationIssue = issues.join('；');
    if (t.notifyStrategy === 'combined') {
      run.notificationRouting ??= { strategy: 'combined', matches: [] };
      run.notificationRouting.specifiedRecipients = deliveryConfig.map((person) => ({
        name: person.recipientName,
        account: person.receiveId,
      }));
    }
    signal.throwIfAborted();
    return (latest, receipt) => {
      const previous = new Map(
        latest.events.map((e) => [e.id, { level: e.level, eventStatus: e.eventStatus }]),
      );
      merge(
        latest,
        t,
        rows.map((row) => ({ ...row })),
        receipt,
      );
      receipt.status = gaps.length ? (rows.length ? '部分成功' : '暂无数据') : '成功';
      if (regionalBatch) enqueueChanges(latest, previous, receipt, regionalBatch.eligible, t);
      else {
        if (routing) enqueueChanges(latest, previous, receipt, routing.routes, t);
        if (deliveryConfig.length) enqueueChanges(latest, previous, receipt, deliveryConfig, t);
      }
      receipt.result = `新增${receipt.created}，更新${receipt.updated}，恢复${receipt.recovered}，数据未更新${receipt.unchanged || 0}`;
      if (gaps.length) {
        const examples = gaps
          .slice(0, 3)
          .map((row) => row.objectName + '（' + row.missingReason.slice(0, 100) + '）');
        const label = gaps.some((row) => row.dataStatus === 'invalid')
          ? '缺数或异常跳过 '
          : '缺数 ';
        receipt.result += '；' + label + gaps.length + ' 个，保留原预警。' + examples.join('、');
      }
      if (receipt.notificationIssue) receipt.result += '；通知待处理：' + receipt.notificationIssue;
      const task = latest.tasks.find((entry) => entry.id === t.id);
      if (!task.lastRun || task.lastRun < receipt.at) task.lastRun = receipt.at;
    };
  }
  async function executeTask(t, started) {
    const run = { ...started };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), DETECTION_TIMEOUT_MS);
    try {
      const deadline = new Promise((_, reject) => {
        ac.signal.addEventListener(
          'abort',
          () => {
            reject(ac.signal.reason);
            if (run.sessionId)
              void Promise.resolve()
                .then(() => ctx.sessionController.cancel({ sessionId: run.sessionId }))
                .catch(() => {});
          },
          { once: true },
        );
      });
      if (t.kind === 'role') return await Promise.race([executeRole(t, run, ac.signal), deadline]);
      const commit = await Promise.race([prepareMetric(t, run, ac.signal), deadline]);
      clearTimeout(timer);
      return await locked(() => completeRun(t, run, commit));
    } catch (e) {
      const result = ac.signal.aborted
        ? '检测超过9分钟未完成，请检查问数及工具授权状态'
        : e.message;
      const recordFailure = (snapshot) =>
        locked(() =>
          completeRun(t, snapshot, (_latest, failed) => {
            failed.status =
              t.kind === 'role' && e.code === 'ROLE_REVIEW'
                ? '待核实'
                : t.kind === 'role' && e.code === 'ROLE_BLOCKED'
                  ? '已拦截'
                  : '失败';
            failed.result = result;
          }),
        );
      const receipt = await recordFailure({ ...run }).catch((error) => {
        if (t.kind === 'role') throw error;
        return recordFailure({ ...started, sessionId: run.sessionId });
      });
      if (usableRun(receipt.status)) return receipt;
      throw Error(receipt.result || result, { cause: e });
    } finally {
      if (t.kind === 'role') roleAccess?.release?.(run.sessionId);
      clearTimeout(timer);
      running.delete(t.id);
      if (!running.size && waitingForIdle && !disposed && !polling) {
        clearTimeout(pollTimer);
        void pollExecutor();
      }
    }
  }
  let editingDirectoryId;
  const regions = async () => scopeOptions('region', (await store.scopes('region')).rows);
  const regional = (type) => type === '大区' || type === '省区';
  async function api(input) {
    switch (input.op) {
      case 'owner-directory': {
        let choices = [],
          regionError = '';
        try {
          choices = await regions();
        } catch {
          regionError = '组织目录读取失败，请检查组织数据权限';
        }
        const directory = await store.ownerDirectory.load();
        editingDirectoryId = directory.directoryId;
        return {
          ...directory,
          regions: choices,
          regionError,
          defaults: warningOwnerDirectory(),
          bases: Object.keys(baseOwners),
          categories: ownerCategories,
          branches: Object.keys(branchOwners),
        };
      }
      case 'owner-directory-save': {
        const owners = validateOwnerDirectory(
          input.owners,
          Array.isArray(input.owners) && input.owners.some((o) => regional(o?.type))
            ? await regions()
            : [],
        );
        const prior = await store.ownerDirectory.load();
        if (prior.directoryId !== editingDirectoryId || prior.revision !== input.revision)
          throw Error('负责人配置或登录账号已变化，请刷新后重试');
        const existing = new Set(
          prior.owners.map(({ type, scope, name, employeeNo, objectKey }) =>
            JSON.stringify([type, scope, name, employeeNo, objectKey]),
          ),
        );
        const identities = new Map();
        for (const row of owners) {
          if (
            existing.has(
              JSON.stringify([row.type, row.scope, row.name, row.employeeNo, row.objectKey]),
            )
          )
            continue;
          const label = row.scope + ' · ' + row.name + '（' + row.employeeNo + '）';
          if (!identities.has(row.employeeNo)) {
            try {
              identities.set(row.employeeNo, await notificationConfig('gea:' + row.employeeNo));
            } catch (error) {
              throw Error(label + ' 校验失败：' + error.message, { cause: error });
            }
          }
          const identity = identities.get(row.employeeNo);
          if (!identity || identity.mapped === false || identity.recipientName !== row.name)
            throw Error(label + ' 与飞书姓名不匹配或账号不可用，请核对后保存');
        }
        return store.ownerDirectory.save(input.revision, owners, prior.directoryId);
      }
      case 'agents':
        return await availableAgents();
      case 'recipient-check': {
        const recipient = 'gea:' + String(input.username || '');
        return { mapped: Boolean(await notificationConfig(recipient)) };
      }
      case 'notify-test': {
        const config = await notificationConfig();
        if (!config) throw Error('飞书推送未启用或个人接收账号未配置');
        let job;
        await locked(async () => {
          const event = state.events.find((e) => e.id === input.eventId);
          if (!event) throw Error('预警事件不存在');
          if (state.tasks.find((task) => task.id === event.monitorId)?.deletedAt)
            throw Error('检测任务已删除，历史预警不可发送');
          job = enqueueNotification(event, 'test', 'manual-personal-test-v1', config);
          await save();
        });
        await deliver(true);
        job =
          state.events
            .find((e) => e.id === input.eventId)
            ?.notifications?.find((n) => n.id === job.id) ?? job;
        return {
          id: job.id,
          status: job.status,
          messageId: job.messageId,
          error: job.error,
          recipientName: job.recipientName,
        };
      }
      case 'delete-run':
        return locked(() =>
          updateLatestState((latest) => {
            const run = latest.runs.find((entry) => entry.id === input.runId);
            const task = latest.tasks.find((entry) => entry.id === run?.taskId);
            if (!run || !ownsWarningTask(task, input.owner))
              throw Error('执行记录不存在或不属于当前用户');
            if (run.status !== '失败') throw Error('只能删除失败的执行记录，请刷新后重试');
            const changed = !run.deletedAt;
            if (changed) run.deletedAt = new Date().toISOString();
            return { value: { id: run.id, deletedAt: run.deletedAt }, changed };
          }),
        );
      case 'retry-notification': {
        const owner = await currentOwner();
        await locked(() =>
          updateLatestState((latest) => {
            const run = latest.runs.find((entry) => entry.id === input.runId && !entry.deletedAt);
            const task = latest.tasks.find((entry) => entry.id === run?.taskId);
            if (
              !ownsWarningTask(task, owner) ||
              !task.enabled ||
              task.deletedAt ||
              task.notifyStrategy === 'off' ||
              !/^[a-f0-9]{32}$/.test(input.batchId || '')
            )
              throw Error('检测任务已停用或发送批次无效');
            latest.events = requeueFailedNotification(latest, task.id, run.id, input.batchId);
            return { changed: true };
          }),
        );
        void deliver(true, input.batchId).catch(() => {});
        return { status: '待发送' };
      }
      case 'close-events':
      case 'close-event':
        return locked(() =>
          updateLatestState((latest) => {
            const batch = input.op === 'close-events';
            const selected = batch ? input.events : [{ id: input.id }];
            const events = new Map(latest.events.map((event) => [event.id, event]));
            const tasks = new Map(latest.tasks.map((task) => [task.id, task]));
            const closedIds = [];
            const closedAt = new Date().toISOString();
            for (const item of selected) {
              const event = events.get(item.id);
              const task = event && tasks.get(event.monitorId);
              if (!event || !ownsWarningTask(task, input.owner))
                throw Error('预警不存在或不属于当前用户');
              if (task.deletedAt) {
                if (batch) continue;
                throw Error('检测任务已删除，历史预警无需关闭');
              }
              if (
                batch &&
                (event.eventStatus !== item.eventStatus || event.lastChecked !== item.lastChecked)
              )
                continue;
              if (event.eventStatus === '已关闭') continue;
              if (
                event.eventStatus !== '活跃' &&
                !(event.eventStatus === '已恢复' && event.pendingClose)
              ) {
                if (batch) continue;
                throw Error('预警不存在或已关闭');
              }
              event.closedRisk = event.eventStatus;
              event.eventStatus = '已关闭';
              event.pendingClose = false;
              event.closedAt = closedAt;
              event.closedBy = null;
              closedIds.push(item.id);
            }
            return {
              value: batch ? { closedIds, closedAt } : { id: input.id, status: '已关闭' },
              changed: closedIds.length > 0,
            };
          }),
        );
      case 'metric':
        return metricInfo(String(input.metric || ''));
      case 'save': {
        const { task, runImmediately } = await locked(async () => {
          const v = input.task;
          if (v?.kind === 'role') return { task: await saveRole(v) };
          if (
            typeof v?.metric !== 'string' ||
            !v.metric.trim() ||
            typeof v.description !== 'string' ||
            !v.description.trim()
          )
            throw Error('指标或任务说明无效');
          const metric = warningMetricInfo(v.metric);
          const scopeError = warningScopeError(metric, v.scope);
          if (scopeError) {
            const previous = v.id && state.tasks.find((entry) => entry.id === v.id);
            if (!isDailyTimeOnlyEdit(previous, v) || !ownsWarningTask(previous, v.owner))
              throw Error(scopeError);
          }
          cron(v.schedule);
          const selectedAgent = warningMetricAgent(metric)?.id;
          const eligibleAgents = await availableAgents();
          if (!eligibleAgents.some((x) => x.id === selectedAgent && !x.broken))
            throw Error('该指标关联的执行数字人暂不可用');
          v.agentPreset = selectedAgent;
          const createdId =
            typeof v.requestKey === 'string' && /^[a-f0-9]{32}$/.test(v.requestKey)
              ? 'monitor-' + v.requestKey
              : undefined;
          const old = state.tasks.find((task) => task.id === (v.id || createdId));
          if (old?.kind === 'role') throw Error('不可切换预警类型');
          if (old && running.has(old.id)) throw Error('检测正在执行，请结束后再修改任务');
          if (v.id && (!old || old.deletedAt)) throw Error('任务不存在或已删除');
          const notifyStrategy = v.notifyStrategy ?? old?.notifyStrategy ?? 'specified';
          if (!['specified', 'automatic', 'combined', 'off'].includes(notifyStrategy))
            throw Error('请选择有效的接收人策略');
          if (
            ['automatic', 'combined'].includes(notifyStrategy) &&
            !automaticWarningScopes.includes(v.scope)
          )
            throw Error('自动匹配仅支持品类、基地、品类×基地和分仓');
          const recipients = !['specified', 'combined'].includes(notifyStrategy)
            ? []
            : (v.notifyRecipients ??
              (v.notifyRecipient == null
                ? notifyStrategy === 'combined'
                  ? (old?.notifyRecipients ?? [])
                  : taskRecipients(old)
                : taskRecipients({ notifyRecipient: v.notifyRecipient })));
          if (
            !Array.isArray(recipients) ||
            recipients.some(
              (id) => typeof id !== 'string' || (id !== 'self' && !/^gea:[^\s:]{1,80}$/.test(id)),
            )
          )
            throw Error('请选择有效的飞书接收人');
          if (notifyStrategy === 'combined' && !recipients.length)
            throw Error('请添加指定接收人，或只勾选对应责任人');
          v.notifyRecipients = [...new Set(recipients)];
          const configs = await Promise.all(
            v.notifyRecipients.map((recipient) => notificationConfig(recipient)),
          );
          if (configs.some((config) => !config))
            throw Error('部分接收人未配置飞书账号映射或推送未启用');
          const notifyMode = v.notifyMode ?? old?.notifyMode ?? 'repeat';
          if (!['once', 'repeat'].includes(notifyMode)) throw Error('请选择有效的通知频率');
          const definedBy =
            old?.definedBy || (typeof v.definedBy === 'string' ? v.definedBy.trim() : '');
          if (!definedBy || definedBy.length > 120)
            throw Error('无法记录预警设置人，请重新登录后保存');
          let t = {
            ...old,
            ...(!old && { createdAt: new Date().toISOString() }),
            id: old?.id || createdId || 'monitor-' + randomUUID(),
            name: v.metric + '检测',
            metric: v.metric.trim(),
            scope: v.scope,
            description: v.description.trim(),
            agentPreset: v.agentPreset,
            notifyRecipient: undefined,
            notifyRecipients: v.notifyRecipients,
            notifyMode,
            notifyStrategy,
            definedBy,
            owner: old?.owner || v.owner,
            schedule: v.schedule,
            frequency: v.frequency,
            enabled: old?.enabled ?? false,
          };
          if (
            state.tasks.some(
              (x) =>
                x.kind !== 'role' &&
                x.id !== t.id &&
                ownsWarningTask(x, t.owner) &&
                x.metric === t.metric &&
                x.scope === t.scope &&
                x.enabled,
            )
          )
            throw Error('已有相同指标与检测范围的启用任务');
          if (scopeError) {
            t = {
              ...old,
              schedule: { ...old.schedule, time: v.schedule.time },
              frequency: '每天 ' + v.schedule.time,
            };
          }
          try {
            await configure(t, Boolean(old));
          } catch (error) {
            throw Error('检测调度配置失败：' + error.message, { cause: error });
          }
          try {
            t = await saveConfiguredTask(old, t);
          } catch (error) {
            if (error.code === 'WARNING_WRITE_CONFLICT') throw error;
            throw Error('检测任务写入失败：' + error.message, { cause: error });
          }
          if (!old) {
            try {
              t = await setTaskEnabled(t, true);
            } catch (error) {
              return {
                task: { ...t, scheduleActivationError: error.message },
                runImmediately: false,
              };
            }
          }
          return { task: t, runImmediately: !old && v.runImmediately === true };
        });
        if (!runImmediately) return task;
        try {
          return { ...task, immediateRun: await startManualRun(task.id) };
        } catch (error) {
          return { ...task, immediateRunError: error.message };
        }
      }
      case 'delete':
        return locked(() =>
          deleteDetectionTask({
            state,
            id: input.id,
            running,
            stopJob: (jobId) => jobId && xxl('/jobinfo/stop', { id: String(jobId) }),
            save,
          }),
        );
      case 'toggle':
        return locked(async () => {
          const t = state.tasks.find((t) => t.id === input.id);
          if (!t || t.deletedAt) throw Error('任务不存在或已删除');
          if (t.kind === 'role' && !t.enabled) {
            await authorizeRole(t, 'enable');
            if (!t.jobId) throw Error('请先编辑保存，登记调度任务');
          }
          return setTaskEnabled(t, !t.enabled);
        });
      case 'run':
        return { accepted: true, run: await startManualRun(input.id, input.requestKey) };
      default:
        throw Error('未知检测操作');
    }
  }
  const ownedApi = createOwnerScopedApi({ state, currentOwner, api });
  let delivering = false;
  const reloadIdleState = () =>
    locked(async () => {
      if (!running.size && !delivering) Object.assign(state, await store.load());
    });
  let requests = Promise.resolve();
  async function readScopes(kind) {
    const owner = await currentOwner();
    const options = scopeOptions(kind, (await store.scopes(kind)).rows);
    if ((await currentOwner()).key !== owner.key) throw Error('登录账号已变化，请重新读取预警范围');
    return options;
  }
  const scopedApi = (input) => {
    if (input.op === 'recheck-warning-access') return recheckAccess();
    if (input.op === 'scope-options') return readScopes(input.kind);
    const pending = requests.then(async () => {
      await reloadIdleState();
      const result = await ownedApi(input);
      if (['list', 'toggle', 'save', 'delete'].includes(input.op)) {
        scheduleLoaded = true;
        armPickup();
      }
      if (input.op !== 'list') return result;
      const roleTasks = result.tasks.filter((t) => t.kind === 'role');
      const byId = new Map(roleTasks.map((task) => [task.id, task]));
      const visible = [];
      const historyCache = new Map();
      for (const run of result.runs) {
        if (run.kind !== 'role' || (await mayReadRole(byId.get(run.taskId), run, historyCache))) {
          visible.push(roleQueueView(run, result.runs));
          continue;
        }
        const { id, taskId, name, kind, at, status, configVersion } = run;
        visible.push({
          id,
          taskId,
          name,
          kind,
          at,
          status,
          configVersion,
          result: '当前授权无法查看该批次明细',
        });
      }
      const allowedIds = new Set(
        visible.filter((r) => r.kind === 'role' && r.roleResult).map((r) => r.id),
      );
      result.runs = visible.map((r) => {
        if (r.kind !== 'role' || !r.previousRunId || allowedIds.has(r.previousRunId)) return r;
        const safe = structuredClone(r);
        if (safe.delivery) delete safe.delivery.card;
        for (const m of safe.roleResult.metrics)
          for (const o of m.objects) {
            o.previousValue = null;
            o.firstTriggeredAt = null;
            o.change = null;
          }
        return safe;
      });
      const cutoff = Date.now() - DETECTION_TIMEOUT_MS;
      return {
        ...result,
        roleUnavailable: roleReady ? undefined : roleUnavailable,
        roleMetrics: roleAccess?.supported,
        runs: result.runs.map((run) =>
          run.status === '执行中' && Date.parse(run.at) <= cutoff
            ? { ...run, status: '待核实', result: '检测已超过9分钟，尚未收到最终回执。' }
            : run,
        ),
      };
    });
    requests = pending.catch(() => {});
    return pending;
  };
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-workbench/detection',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (req) => {
        try {
          return Response.json(await scopedApi(await req.json()), {
            headers: { 'Cache-Control': 'no-store' },
          });
        } catch (e) {
          return Response.json({ error: e.message }, { status: 400 });
        }
      },
    }),
  );
  let deliveryTail = Promise.resolve();
  let deliveryTimer;
  function deliver(manual = false, onlyBatchId) {
    const next = deliveryTail.then(async () => {
      if (
        disposed ||
        (!manual && !state.events.some((e) => e.notifications?.some((n) => n.status === '待发送')))
      )
        return;
      delivering = true;
      try {
        const status = await scheduler({
          operation: 'feishu-status',
          ...(manual ? { manual: true } : {}),
        });
        if (!disposed && !status.paused && status.enabled === true)
          await drainNotifications({
            state,
            locked,
            updateLatestState,
            onlyBatchId,
            send: sendNotification,
          });
      } catch (error) {
        if (
          !disposed &&
          !deliveryTimer &&
          state.events.some((e) => e.notifications?.some((n) => n.status === '待发送'))
        ) {
          deliveryTimer = setTimeout(() => {
            void deliver()
              .catch(() => {})
              .finally(() => {
                deliveryTimer = undefined;
              });
          }, 60_000);
          deliveryTimer.unref();
        }
        throw error;
      } finally {
        delivering = false;
      }
    });
    deliveryTail = next.catch(() => {});
    return next;
  }
  function outstanding(snapshot) {
    const pending = [];
    const cutoff = Date.now() - DETECTION_TIMEOUT_MS - 60_000;
    const include = (row, id, at, taskId, role) => {
      if (!row || row.messageId || running.has(taskId) || !/^[a-f0-9]{32}$/.test(id)) return;
      const time = Date.parse(row.attemptedAt || at);
      const interrupted = row.status === (role ? '发送中，待核实' : '发送中');
      if (
        interrupted
          ? time <= cutoff
          : row.status === (role ? '发送待核实' : '待核实') && time >= Date.now() - 86400000
      )
        pending.push({ row, id, taskId, role, interrupted });
    };
    for (const event of snapshot.events)
      for (const job of event.notifications || [])
        if (job.transport === 'shared-feishu-app')
          include(job, job.batchId, job.at, event.monitorId, false);
    for (const run of snapshot.runs)
      if (run.kind === 'role' && !run.deletedAt)
        include(run.delivery, run.delivery?.id, run.completedAt || run.at, run.taskId, true);
    return pending;
  }
  async function reconcileReceipts() {
    const candidates = outstanding(state);
    if (!candidates.length) return;
    const owner = await currentOwner();
    const owned = (snapshot) =>
      new Set(snapshot.tasks.filter((t) => ownsWarningTask(t, owner)).map((t) => t.id));
    const tasks = owned(state);
    const ids = [...new Set(candidates.filter((c) => tasks.has(c.taskId)).map((c) => c.id))];
    for (let i = 0; i < ids.length; i += 50) {
      const receiptIds = ids.slice(i, i + 50);
      const status = await scheduler({ operation: 'feishu-status', receiptIds });
      if (disposed || status.paused) return;
      await locked(() =>
        updateLatestState((latest) => {
          const active = owned(latest);
          let changed = false;
          for (const { row, id, taskId, role, interrupted } of outstanding(latest)) {
            if (!active.has(taskId) || !receiptIds.includes(id)) continue;
            const receipt = status.receipts?.[id];
            const reason = role ? 'reason' : 'error';
            if (
              typeof receipt?.messageId === 'string' &&
              /^om_[A-Za-z0-9]+$/.test(receipt.messageId)
            ) {
              row.status = '已发送';
              row.messageId = receipt.messageId;
              if (Number.isFinite(Date.parse(receipt.sentAt))) row.sentAt = receipt.sentAt;
              delete row[reason];
            } else if (interrupted) {
              row.status = role ? '发送待核实' : '待核实';
              row[reason] = '发送中断，尚未查到飞书回执，不自动重发';
            } else continue;
            changed = true;
          }
          return { changed };
        }),
      );
    }
  }
  async function resumeRoleQueue() {
    if (!roleReady) return;
    const waiting = [],
      expired = [];
    for (const row of state.runs) {
      if (
        disposed ||
        row.kind !== 'role' ||
        row.deletedAt ||
        row.delivery?.status !== '待发送' ||
        running.has(row.taskId)
      )
        continue;
      const status = roleQueueView(row, state.runs).delivery.status;
      if (status === '待发送') waiting.push(row);
      if (status === '未发送' && !oversizedDeliveries.has(row.delivery.id)) expired.push(row);
    }
    for (const row of [...waiting, ...expired]) {
      if (disposed) return;
      const task = state.tasks.find((t) => t.id === row.taskId);
      if (!task || !ownsWarningTask(task, await currentOwner())) continue;
      try {
        await deliverRole(task, row, AbortSignal.timeout(DETECTION_TIMEOUT_MS));
      } catch (error) {
        if (error.code !== 'WARNING_RECORD_TOO_LARGE') throw error;
        oversizedDeliveries.add(row.delivery.id);
      }
    }
  }
  let pollTimer;
  let disposed = false;
  let polling = false;
  let waitingForIdle = false;
  let scheduleLoaded = false;
  let idleUntil = 0;
  function armPickup() {
    if (disposed || polling || !idleUntil) return;
    clearTimeout(pollTimer);
    const now = Date.now();
    const due = nextPickup(state.tasks, now, idleUntil);
    pollTimer = setTimeout(() => void pollExecutor(), Math.max(0, due - now));
    pollTimer.unref();
  }
  async function recheckAccess() {
    const status = await scheduler({
      operation: 'feishu-status',
      recheck: true,
    });
    if (status.resumed && !disposed) {
      clearTimeout(pollTimer);
      void pollExecutor();
    }
    return { paused: status.paused === true };
  }
  async function pollExecutor() {
    if (disposed || polling) return;
    polling = true;
    waitingForIdle = false;
    idleUntil = 0;
    let pausedByHost = false;
    const startedAt = Date.now();
    let nextPoll = startedAt + WARNING_POLL_MS;
    try {
      while (!disposed) {
        const busy = running.size > 0;
        const { job, paused, receiptSession } = await scheduler({
          operation: 'poll',
          busy,
        });
        if (paused || disposed) {
          pausedByHost = true;
          return;
        }
        if (!job) {
          if (busy) {
            if (!running.size) continue;
            waitingForIdle = true;
            return;
          }
          if (!scheduleLoaded) {
            await reloadIdleState();
            scheduleLoaded = true;
          }
          if (
            state.runs.some(
              (r) =>
                r.status === '执行中' &&
                Date.parse(r.at) <= Date.now() - DETECTION_TIMEOUT_MS - 60_000,
            )
          ) {
            const owner = await currentOwner();
            await locked(() =>
              updateLatestState((latest) => ({ changed: settleInterrupted(latest, owner) })),
            );
          }
          await deliver().catch(() => {});
          await reconcileReceipts().catch(() => {});
          await resumeRoleQueue();
          const now = Date.now();
          if (waitingForDispatch(state, now)) nextPoll = Math.min(nextPoll, now + 15_000);
          return;
        }
        await requests;
        await runTask(job.taskId, job.runKey)
          .then(
            (result) =>
              acknowledge({
                operation: 'complete',
                receiptSession,
                logId: job.logId,
                code: usableRun(result.status) ? 200 : 500,
                message: result.result || '检测状态待核实',
                ...(job.planningCapture === true
                  ? {
                      planningWarnings: planningWarningEvents(state.events, job.taskId, result),
                    }
                  : {}),
              }),
            (error) =>
              acknowledge({
                operation: 'complete',
                receiptSession,
                logId: job.logId,
                code: 500,
                message: error.message,
              }),
          )
          .catch(() => {});
        if (!disposed) await deliver().catch(() => {});
      }
    } catch {
      const now = Date.now();
      const due = nextPickup(state.tasks, now - DISPATCH_WINDOW_MS, now + 1);
      if (due <= now || !scheduleLoaded) nextPoll = Math.min(nextPoll, now + 60_000);
    } finally {
      polling = false;
      if (!disposed) {
        if (!pausedByHost) {
          idleUntil = nextPoll;
          armPickup();
        } else {
          pollTimer = setTimeout(() => void pollExecutor(), Math.max(0, nextPoll - Date.now()));
          pollTimer.unref();
        }
      }
    }
  }
  pollTimer = setTimeout(() => void pollExecutor(), 1000);
  pollTimer.unref();
  ctx.effect(() => () => {
    disposed = true;
    clearTimeout(deliveryTimer);
    clearTimeout(pollTimer);
  });
  return { api: scopedApi, runTask };
}
