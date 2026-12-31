import {
  warningPresentation,
  warningUnit,
  warningText,
  warningTime,
} from '../business/shared/warning-format.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
const ROOT = process.env.GEA_WARNING_HOME || '';
export function resolveNotificationRecipient(config, recipient = 'self') {
  if (config.enabled !== true || recipient === 'none') return null;
  let resolved = config;
  if (recipient.startsWith('gea:')) {
    const username = recipient.slice(4);
    const mappings = config.recipientMappings;
    if (!username || !mappings || !Object.hasOwn(mappings, username)) return null;
    const mapping = mappings[username];
    if (!mapping || typeof mapping !== 'object') return null;

    resolved = {
      ...config,
      receiveId: mapping.receiveId,
      receiveIdType: mapping.receiveIdType,
      recipientName: mapping.recipientName,
    };
  }
  if (
    !['open_id', 'user_id', 'email'].includes(resolved.receiveIdType) ||
    typeof resolved.receiveId !== 'string' ||
    !resolved.receiveId.trim() ||
    !resolved.recipientName ||
    resolved.receiveId.startsWith('cli_') ||
    (resolved.receiveIdType === 'open_id' && !/^ou_[a-zA-Z0-9]+$/.test(resolved.receiveId))
  ) {
    throw Error('飞书接收账号映射配置不完整');
  }
  return resolved;
}
export async function notificationConfig(recipient = 'self') {
  if (!ROOT) return null;
  try {
    const config = JSON.parse(await readFile(ROOT + '/config/feishu-warning.json', 'utf8'));
    if (config.enabled === true && recipient.startsWith('gea:')) {
      const identity = await lookupFeishuRecipient(
        recipient.slice(4),
        config.credentialProfile || 'default',
      );
      return { ...config, ...identity };
    }
    return resolveNotificationRecipient(config, recipient);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function lookupFeishuRecipient(username, credentialProfile) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', [ROOT + '/resolve-feishu-recipient.py'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(Error('飞书身份查询超时，请重试'));
    }, 40000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {});
    child.on('error', () => {
      clearTimeout(timer);
      reject(Error('飞书身份查询服务未能启动'));
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(output);
        if (!result.ok) return reject(Error(result.error || '飞书身份查询失败'));
        if (
          result.receiveIdType !== 'open_id' ||
          !/^ou_[A-Za-z0-9]+$/.test(result.receiveId) ||
          !result.recipientName
        )
          throw Error();
        resolve({
          receiveId: result.receiveId,
          receiveIdType: result.receiveIdType,
          recipientName: result.recipientName,
        });
      } catch {
        reject(Error('飞书身份查询返回无效结果'));
      }
    });
    child.stdin.end(JSON.stringify({ username, credentialProfile }));
  });
}
const text = (v) =>
  String(v ?? '—').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const notificationNumber = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
  useGrouping: false,
});
const groupedNotificationNumber = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
function formatNotificationDecimals(content, evidence = false) {
  const decimals =
    /`+[^`\n]+`+|(?:版本|SKU(?:编码)?|产品编码|工号|编号|模型(?:ID)?)\s*[:：]?\s*[A-Z0-9_.-]+|(?<![\w.])(?<relation>(?<![<>=!])(?<!&lt;)(?<!&gt;)[=＝]\s*(?:\*\*)?)?(?<value>[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+)(?!\d|\.\d|(?!(?:pp|kg|km)\b)[A-Z_])/giu;
  return warningText(content).replace(decimals, (original, relation, value) => {
    if (value === undefined) return original;
    const number = Number(value.replaceAll(',', ''));
    if (!Number.isFinite(number)) return original;
    const formatted = notificationNumber.format(number);
    const prefix =
      evidence && relation && Number(formatted) !== number
        ? relation.replace(/^[=＝]/, '≈')
        : (relation ?? '');
    const display = value.includes(',') ? groupedNotificationNumber.format(number) : formatted;
    return `${prefix}${value.startsWith('+') ? '+' : ''}${display}`;
  });
}
function notificationText(value, length) {
  const content = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!content || content === '—') return '';
  return text(content.length > length ? content.slice(0, length - 1) + '…' : content);
}
function notificationDetail(value, length, evidence = false) {
  return notificationText(formatNotificationDecimals(String(value ?? ''), evidence), length);
}
export function warningFields(entries, { highlightValue = false } = {}) {
  return {
    tag: 'div',
    fields: entries.map(([k, v]) => ({
      is_short: true,
      text: {
        tag: 'lark_md',
        content: highlightValue ? `${text(k)}\n**${text(v)}**` : `**${k}**\n${text(v)}`,
      },
    })),
  };
}
export function warningSections(entries) {
  return {
    tag: 'div',
    text: {
      tag: 'lark_md',
      content: entries.map(([k, v]) => `**${k}**\n${text(v)}`).join('\n\n'),
    },
  };
}
export function warningAction(metric, recovered = false) {
  if (recovered) return '确认恢复是否持续，核对尚未完成的处置。';
  if (/缺货|满足率|准交|交付/.test(metric)) return '先核对缺货订单和可用库存，再确认补货或调拨。';
  if (/货龄|大日期|新鲜度|超龄|滞库|60天以上库存占比/.test(metric))
    return '核对待发订单，优先安排临期批次出库。';
  if (/库存|周转|可发货天数/.test(metric))
    return '核对现存、在途与近期需求，按缺口补货或调整后续排产。';
  if (/排产|生产|产销/.test(metric)) return '逐项核对计划与实绩，确认偏差产线和可调整的排产时段。';
  if (/作废|改单/.test(metric)) return '核对变更集中的订单、原因与发车时间，联系业务确认。';
  return '核对异常对象的明细与目标，确认偏差原因和处理时限。';
}
function location(scope, type) {
  if (['基地', '分仓'].includes(type) && scope && !String(scope).endsWith(type))
    return [scope + type, ''];
  const parts = String(scope)
    .trim()
    .split(/\s*[×*·/／-]\s*/u);
  const dims = String(type).split(/\s*[×*]\s*/u);
  if (
    parts.length !== 2 ||
    !parts.every(Boolean) ||
    dims.length !== 2 ||
    !dims.some((d) => d === '基地' || d === '分仓')
  )
    return [String(scope), ''];
  let pos = parts.findIndex((p) => /(基地|分仓)$/.test(p));
  if (pos === -1 && dims.includes('基地'))
    pos = parts.findIndex((p) => /^(华东|华南|遂平|郑州|西南|濮阳)$/.test(p));
  if (pos === -1) pos = dims.findIndex((d) => d === '基地' || d === '分仓');
  const suffix = dims.includes('基地') ? '基地' : '分仓';
  return [/(基地|分仓)$/.test(parts[pos]) ? parts[pos] : parts[pos] + suffix, parts[1 - pos]];
}
const riskNames = ['严重', '预警', '已恢复'];
const valueFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function warningGap(value, target, unit, label = '健康线') {
  if (!Number.isFinite(value) || !Number.isFinite(target)) return null;
  const delta = value - target;
  const distance = Math.abs(delta);
  const suffix = warningUnit(unit);
  const displayUnit = suffix && suffix !== '%' ? ' ' + suffix : suffix;
  return {
    distance,
    label: (delta === 0 ? '正好达到' : delta > 0 ? '高于' : '低于') + label,
    amount:
      delta === 0
        ? valueFormat.format(target) + displayUnit
        : (distance < 0.01 ? '不足 0.01' : valueFormat.format(distance)) +
          (suffix === '%' ? ' 个百分点' : displayUnit),
  };
}

function eventGap(e) {
  const rule = e.rule;
  if (!rule || rule.kind === 'range' || e.eventStatus === '已恢复') return null;
  const severe = e.level === '严重' && Number.isFinite(rule.severe);
  return warningGap(
    e.value,
    severe ? rule.severe : rule.healthy,
    e.unit,
    severe ? '严重线' : '健康线',
  );
}

function fold(title, elements) {
  return {
    tag: 'collapsible_panel',
    expanded: false,
    header: {
      title: { tag: 'plain_text', content: title },
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      padding: '6px 0px 6px 0px',
    },
    elements,
  };
}

function paragraph(content) {
  return { tag: 'div', text: { tag: 'lark_md', content } };
}

export function focusedWarning({ level, value, gap, fallback, action, context, details }) {
  return [
    warningFields([[level + ' · 当前值', value], gap ? [gap.label, gap.amount] : fallback], {
      highlightValue: true,
    }),
    paragraph('**处理建议**　' + text(action)),
    ...(context ? [{ tag: 'note', elements: [{ tag: 'plain_text', content: context }] }] : []),
    fold('查看触发规则、趋势与依据', details),
  ];
}

export function groupedWarningCard({ header, summary, rows, note, omitted = 0, action, context }) {
  const groups = new Map();
  const firstBasis = rows.find((row) => row.priority !== 2)?.basis;
  const comparable = rows.every(
    (r) => r.priority === 2 || (r.gap && r.basis && r.basis === firstBasis),
  );
  const ordered = [...rows].sort(
    (a, b) =>
      a.priority - b.priority ||
      (comparable && a.priority !== 2 ? b.gap.distance - a.gap.distance : 0),
  );
  for (const row of ordered) {
    const [name, label] = location(row.scope, row.type);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ ...row, label });
  }
  const grouped = [...groups.entries()];
  const [firstName, [first]] = grouped[0];
  const subject = [firstName, first.label].filter(Boolean).join(' · ');
  const risk =
    first.priority === 2 ? '已恢复' : first.priority === 0 ? '严重 · 优先核查' : '优先核查';
  const place = ['基地', '分仓'].find((k) => grouped.every(([name]) => name.endsWith(k)));
  const title = place ? groups.size + ' 个' + place + ' · ' + context : context;
  const overview = grouped.slice(0, 5).map(([name, list]) => {
    const row = list[0];
    const detail = [text(row.label), row.brief ?? row.value].filter(Boolean).join(' ');
    const count = list.length > 1 ? ' 等 ' + list.length + ' 项' : '';
    const status = row.priority === first.priority ? '' : ' · ' + riskNames[row.priority];
    return `${text(name)}　${detail}${count}${status}`;
  });
  const card = { config: { wide_screen_mode: true }, header, elements: [] };
  const comparison = first.gap ? '　' + text(first.gap.label + ' ' + first.gap.amount) : '';
  const visible = [
    paragraph(`**${risk}　${text(subject)}**\n**${first.brief ?? first.value}**${comparison}`),
    paragraph('**处理建议**　' + text(action)),
    { tag: 'hr' },
    paragraph(
      [
        '**' + text(title) + '**',
        ...(groups.size > 1 ? overview : []),
        groups.size > 5 && '其余 ' + (groups.size - 5) + ' 组见明细',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  ];
  const groupsShown = [];
  let count = 0;
  const render = () => {
    const remaining = rows.length + omitted - count;
    card.elements = [
      ...visible,
      fold('查看分组明细与依据', [
        ...summary,
        ...(summary.length ? [{ tag: 'hr' }] : []),
        ...groupsShown.map(({ name, lines }) =>
          paragraph('**' + text(name) + '**\n' + lines.join('\n')),
        ),
        {
          tag: 'div',
          text: {
            tag: 'plain_text',
            content:
              (remaining ? '另有 ' + remaining + ' 条异常明细，请在执行记录查看。\n' : '') + note,
          },
        },
      ]),
    ];
    return Buffer.byteLength(JSON.stringify({ content: JSON.stringify(card) })) <= 22000;
  };
  outer: for (const [name, list] of grouped) {
    const group = { name, lines: [] };
    groupsShown.push(group);
    for (const r of list) {
      const line =
        '**' + riskNames[r.priority] + '**  ' + (r.label ? text(r.label) + ' · ' : '') + r.value;
      group.lines.push(line + (r.detail ? '\n' + r.detail : ''));
      count++;
      if (count > 30 || !render()) {
        group.lines.pop();
        count--;
        if (!group.lines.length) groupsShown.pop();
        break outer;
      }
    }
  }
  render();
  return card;
}
export function warningCard(
  event,
  kind,
  senderName = '未记录',
  runNote = '',
  taskDescription = '',
) {
  const e = warningPresentation(event);
  const recovered = kind === 'recovered' || e.eventStatus === '已恢复';
  const firstPeriod = e.firstPeriod;
  const first = warningTime(e.first, e.first);
  const details = [
    taskDescription && `**任务要求**\n${notificationDetail(taskDescription, 160)}`,
    `**触发规则**\n${text(formatNotificationDecimals(String(e.range ?? '—')))}`,
    `**变化趋势**\n${text(formatNotificationDecimals(String(e.trend ?? '—')))}${e.history?.at(-1)?.result?.includes('数据截止未变化') ? '（数据尚未更新）' : ''}`,
    e.evidence && `**数据依据**\n${notificationDetail(e.evidence, 220, true)}`,
    `**${recovered ? '恢复情况' : '分析与处置建议 · 待核实'}**\n${text(formatNotificationDecimals(String(e.diagnosis || '暂无分析')).slice(0, 280))}`,
  ].filter(Boolean);
  const metric =
    e.metricName && Number.isFinite(e.value)
      ? `${e.metricName} ${notificationNumber.format(e.value)}${warningUnit(e.unit)}`
      : formatNotificationDecimals(String(e.metric ?? '—'));
  return {
    config: { wide_screen_mode: true },
    header: {
      template: recovered || e.level === '健康' ? 'green' : e.level === '严重' ? 'red' : 'orange',
      title: {
        tag: 'plain_text',
        content: `${recovered ? '预警已恢复' : kind === 'escalated' ? '预警升级' : kind === 'test' ? '预警通知联调测试' : kind === 'feedback' ? '预警检测反馈' : '指标预警'}｜${e.scope} · ${e.metricName}`,
      },
    },
    elements: focusedWarning({
      level: recovered ? '已恢复' : e.level,
      value: Number.isFinite(e.value)
        ? valueFormat.format(e.value) +
          (warningUnit(e.unit) === '%' ? '%' : ' ' + warningUnit(e.unit))
        : e.metric,
      gap: recovered ? null : eventGap(e),
      fallback:
        e.trend && e.trend.includes('→') ? ['变化趋势', e.trend] : ['检测范围', e.scopeType],
      action: warningAction(e.metricName, recovered),
      context: [
        kind === 'test' && '联调测试',
        runNote || (e.history?.at(-1)?.result?.includes('数据截止未变化') && '数据尚未更新'),
        e.cutoffNote || e.cutoff
          ? '数据截止 ' + warningTime(e.cutoffNote, warningTime(e.cutoff, e.cutoff))
          : e.period,
      ]
        .filter(Boolean)
        .join(' · '),
      details: [
        warningFields([
          ['预警设置人', senderName],
          ['当前指标', metric],
          ['风险 / 状态', e.level + ' / ' + e.eventStatus],
          ['检测范围', e.scopeType],
          ['统计期间', e.period],
          ['数据截止', warningTime(e.cutoffNote, warningTime(e.cutoff, e.cutoff))],
          [
            '首次触发',
            first && firstPeriod && firstPeriod !== e.period
              ? `${first}（当时统计期间 ${firstPeriod}）`
              : first,
          ],
        ]),
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: details.join('\n\n'),
          },
        },
        {
          tag: 'div',
          text: {
            tag: 'plain_text',
            content: '预警编号 ' + e.id + ' · 在 GEA 工作台查看详情，未创建处置任务。',
          },
        },
      ],
    }),
  };
}
export function enqueueNotification(event, kind, runId, config) {
  event.notifications ??= [];
  const key = [
    config.credentialProfile || 'default',
    event.id,
    kind,
    runId,
    config.receiveIdType,
    config.receiveId,
  ].join('|');
  const old = event.notifications.find((n) => n.key === key);
  if (old) return old;
  const view = warningPresentation(event);
  const job = {
    id: 'delivery-' + randomUUID(),
    key,
    uuid: createHash('sha256').update(key).digest('hex').slice(0, 32),
    eventId: event.id,
    taskId: event.monitorId,
    ...(config.transport === 'shared-feishu-app'
      ? { transport: config.transport, taskId: event.monitorId }
      : {}),
    runId,
    kind,
    credentialProfile: config.credentialProfile || 'default',
    status: '待发送',
    at: new Date().toISOString(),
    recipientName: config.recipientName,
    receiveId: config.receiveId,
    receiveIdType: config.receiveIdType,
    card: warningCard(event, kind, config.senderName, config.runNote, config.taskDescription),
    digestDetail: {
      focus: {
        metric: event.metricName,
        scope: event.scope,
        type: event.scopeType,
        gap: eventGap(event),
        basis: JSON.stringify([
          event.metricName,
          warningUnit(event.unit),
          event.scopeType,
          event.period,
          event.cutoff,
          event.rule?.direction,
          event.rule?.version,
        ]),
      },
      task: notificationDetail(config.taskDescription, 400),
      rule: notificationDetail(event.range, 200),
      cutoff: notificationText(
        warningTime(view.cutoffNote, warningTime(event.cutoff, event.cutoff)),
        64,
      ),
      evidence: notificationDetail(view.evidence, 320, true),
      analysis: notificationDetail(view.diagnosis, 520),
      runNote: notificationDetail(config.runNote, 120),
    },
  };
  event.notifications.push(job);
  return job;
}
export function enqueueChanges(state, before, run, config, task) {
  if (!config) return;
  const routes = config instanceof Map ? config : null;
  const specified = Array.isArray(config) ? config : [config];
  const senderName = task?.definedBy || '未记录';
  const taskDescription = typeof task?.description === 'string' ? task.description.trim() : '';
  for (const event of state.events) {
    if (run.taskId && event.monitorId !== run.taskId) continue;
    const active = event.eventStatus === '活跃';
    const recovered = event.eventStatus === '已恢复' && event.pendingClose === true;
    if (!active && !recovered) continue;
    const observation = event.history?.find((item) => item.runId === run.id);
    if (!observation && (routes || run.status === '部分成功' || run.status === '暂无数据'))
      continue;
    const recipients = routes ? routes.get(event.objectKey) || [] : specified;
    const old = before.get(event.id);
    const retainedNote =
      observation?.retainedCutoff === 'older'
        ? '本轮数据截止时间早于已有记录，沿用上次结果。'
        : observation?.retainedCutoff === 'same'
          ? '本轮数据截止时间未变化，沿用上次结果。'
          : '';
    if (task?.notifyMode === 'once') {
      if (!active || !observation || observation.status === '健康') continue;

      for (const recipient of recipients) {
        const notified = event.notifications?.some(
          (job) =>
            job.kind !== 'test' &&
            !['发送失败', '已取消'].includes(job.status) &&
            job.receiveId === recipient.receiveId &&
            job.receiveIdType === recipient.receiveIdType &&
            (job.credentialProfile || 'default') === (recipient.credentialProfile || 'default'),
        );
        if (!notified)
          enqueueNotification(event, 'new', run.id, {
            ...recipient,
            senderName,
            taskDescription,
            runNote: retainedNote,
          });
      }
      continue;
    }
    if (!observation && !run.taskId) continue;
    const kind =
      !old && active
        ? 'new'
        : active && old?.level !== '严重' && event.level === '严重'
          ? 'escalated'
          : recovered && old?.eventStatus === '活跃'
            ? 'recovered'
            : 'feedback';
    const runNote = !observation
      ? '本次检测未返回该预警的有效观测，以下为最近一次记录。'
      : recovered
        ? '指标已恢复，预警待关闭。'
        : '';
    for (const recipient of recipients) {
      enqueueNotification(event, kind, run.id, {
        ...recipient,
        senderName,
        runNote: retainedNote + runNote,
        taskDescription,
      });
    }
  }
}
export async function sendPersonalNotification(job) {
  return new Promise((resolve, reject) => {
    const p = spawn('python', [ROOT + '/send-feishu-warning.py'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    let out = '';
    const timer = setTimeout(() => {
      p.kill();
      reject(Object.assign(Error('飞书发送超时，结果待核实，不自动重发'), { unknown: true }));
    }, 45000);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', () => {});
    p.on('error', () => {
      clearTimeout(timer);
      reject(Object.assign(Error('飞书发送进程未能启动'), { unknown: false }));
    });
    p.on('close', () => {
      clearTimeout(timer);
      try {
        const v = JSON.parse(out);
        if (v.ok && v.messageId.startsWith('om_')) resolve(v);
        else
          reject(
            Object.assign(Error(v.error || '飞书发送未返回有效回执'), {
              unknown: v.unknown !== false,
              providerCode: v.code,
            }),
          );
      } catch {
        reject(Object.assign(Error('飞书发送回执无法解析，需核实'), { unknown: true }));
      }
    });
    p.stdin.end(
      JSON.stringify({
        credentialProfile: job.credentialProfile || 'default',
        receiveId: job.receiveId,
        receiveIdType: job.receiveIdType,
        uuid: job.uuid,
        card: job.card,
      }),
    );
  });
}
function deliveryGroup(event, job) {
  if (job.kind === 'test' || !job.runId || !(job.taskId || event.monitorId))
    return job.key || job.id;
  return JSON.stringify([
    job.taskId || event.monitorId,
    job.runId,
    job.transport || 'personal',
    job.credentialProfile || 'default',
    job.receiveIdType,
    job.receiveId,
  ]);
}
export function requeueFailedNotification(state, taskId, runId, batchId) {
  const entries = state.events.flatMap((event) =>
    event.monitorId === taskId
      ? (event.notifications || [])
          .filter((job) => job.runId === runId && job.kind !== 'test')
          .map((job) => ({ event, job }))
      : [],
  );
  const first = entries.find(({ job }) => job.batchId === batchId);
  if (!first) throw Error('未找到原发送批次');
  const group = deliveryGroup(first.event, first.job);
  const recipients = entries.filter(({ event, job }) => deliveryGroup(event, job) === group);
  if (
    recipients.some(
      ({ event, job }) =>
        job.batchId !== batchId ||
        job.status !== '发送失败' ||
        job.messageId ||
        ['已关闭', '已合并', '已归档'].includes(event.eventStatus),
    )
  )
    throw Error('仅可补发明确失败且仍有效的通知，请刷新后核对原回执');
  const retry = new Set(recipients.map(({ job }) => job));
  return state.events.map((event) =>
    event.notifications?.some((job) => retry.has(job))
      ? {
          ...event,
          notifications: event.notifications.map((job) =>
            retry.has(job)
              ? { ...job, status: '待发送', error: undefined, providerCode: undefined }
              : job,
          ),
        }
      : event,
  );
}
function formatNotificationField(content) {
  return content.startsWith('**当前指标**\n') ? formatNotificationDecimals(content) : content;
}
export function notificationDigest(entries) {
  const counts = { severe: 0, warning: 0, recovered: 0 };
  const rows = entries.map(({ job }) => {
    const template = job.card.header?.template;
    const details =
      job.card.elements?.find((e) => e.tag === 'collapsible_panel')?.elements ?? job.card.elements;
    counts[template === 'green' ? 'recovered' : template === 'red' ? 'severe' : 'warning']++;
    return {
      title: String(job.card.header?.title?.content || '指标预警'),
      template,
      detail: Object.fromEntries(
        Object.entries(job.digestDetail ?? {}).map(([key, value]) => [
          key,
          key === 'cutoff' || typeof value !== 'string'
            ? value
            : formatNotificationDecimals(value, key === 'evidence'),
        ]),
      ),
      fields: (details?.[0]?.fields ?? [])
        .slice(0, 5)
        .map((field) => formatNotificationField(String(field.text?.content || ''))),
    };
  });
  const commonFields = rows[0].fields.filter(
    (field) =>
      /^\*\*(预警设置人|检测范围|统计期间)\*\*\n/.test(field) &&
      rows.every((row) => row.fields.includes(field)),
  );
  const metricName = rows[0].detail.focus?.metric ?? entries[0].event?.metricName;
  const metricSuffix = ` · ${metricName}`;
  const metricPrefix = `**当前指标**\n${text(metricName)} `;
  const sharedMetric =
    metricName &&
    rows.every(
      ({ title, fields }) =>
        title.endsWith(metricSuffix) && fields.some((field) => field.startsWith(metricPrefix)),
    );
  const extraFields = [
    ['task', '任务要求'],
    ['rule', '触发规则'],
    ['cutoff', '数据截止'],
  ];
  const sharedExtras = extraFields.filter(([key]) => {
    const value = rows[0].detail[key];
    return value && rows.every(({ detail }) => detail[key] === value);
  });
  const shared = new Set(sharedExtras.map(([key]) => key));
  const info = commonFields
    .map((f) => f.split('\n'))
    .map(([k, ...v]) => [k.replaceAll('**', ''), v.join(' ')]);
  const context = [
    counts.severe && '严重 ' + counts.severe + ' 项',
    counts.warning && '预警 ' + counts.warning + ' 项',
    counts.recovered && '已恢复 ' + counts.recovered + ' 项',
    shared.has('cutoff') && '截至 ' + rows[0].detail.cutoff,
    rows.some((r) => r.detail.runNote?.includes('沿用上次')) && '含上次结果',
  ]
    .filter(Boolean)
    .join(' · ');
  const summary = [
    ...(info.length
      ? [
          {
            tag: 'div',
            fields: info.map(([k, v]) => ({
              is_short: true,
              text: { tag: 'lark_md', content: '**' + k + '**\n' + v.slice(0, 180) },
            })),
          },
        ]
      : []),
    ...(sharedExtras.length
      ? [
          paragraph(
            sharedExtras
              .map(([key, label]) => '**' + label + '** ' + rows[0].detail[key].slice(0, 180))
              .join('\n'),
          ),
        ]
      : []),
  ];
  return groupedWarningCard({
    action: warningAction(sharedMetric ? metricName : '', counts.recovered === entries.length),
    context,
    header: {
      template: counts.severe ? 'red' : counts.warning ? 'orange' : 'green',
      title: {
        tag: 'plain_text',
        content: `${counts.recovered === entries.length ? '预警已恢复' : '预警检测汇总'}｜${sharedMetric ? metricName + ' · ' : ''}${entries.length} 项`,
      },
    },
    summary,
    rows: rows.map(({ title, template, fields, detail }, i) => {
      const scope =
        title.split('｜').slice(1).join('｜').split(' · ').slice(0, -1).join(' · ') ||
        entries[i].event?.scope ||
        title;
      const field = fields.find((f) => f.startsWith('**当前指标**\n'));
      const value =
        field?.slice(
          sharedMetric && field.startsWith(metricPrefix)
            ? metricPrefix.length
            : '**当前指标**\n'.length,
        ) || '待核实';
      const extra = fields
        .filter((f) => !commonFields.includes(f) && !/^\*\*(当前指标|风险 \/ 状态)\*\*/.test(f))
        .map((f) => f.split('\n').slice(1).join(' ').slice(0, 120));
      return {
        scope: detail.focus?.scope ?? scope,
        type: detail.focus?.type ?? entries[i].event?.scopeType,
        gap: template === 'green' ? null : detail.focus?.gap,
        basis: detail.focus?.basis,
        brief: value,
        priority: template === 'green' ? 2 : template === 'red' ? 0 : 1,
        value: [value, ...extra].join(' · '),
        detail: [
          detail.runNote,
          ...extraFields
            .filter(([k]) => !shared.has(k) && detail[k])
            .map(([k, label]) => label + ' ' + detail[k].slice(0, 120)),
          detail.evidence?.slice(0, 150),
          detail.analysis?.slice(0, 150),
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }),
    note: '在 GEA「预警管理 → 执行记录」查看完整明细与依据。执行编号 ' + entries[0].job.runId,
  });
}
function singleNotificationCard(card) {
  if (!Array.isArray(card.elements)) return card;
  const elements = card.elements.map((element) => {
    if (element.tag === 'collapsible_panel') return singleNotificationCard(element);
    if (Array.isArray(element.fields))
      return {
        ...element,
        fields: element.fields.map((field) => {
          const content = field.text?.content;
          const formatted =
            typeof content === 'string' ? formatNotificationField(content) : content;
          return formatted === content
            ? field
            : { ...field, text: { ...field.text, content: formatted } };
        }),
      };
    const content = element.text?.content;
    if (element.tag !== 'div' || element.text?.tag !== 'lark_md' || typeof content !== 'string')
      return element;
    const formatted = formatNotificationDecimals(
      content.replace(
        /^(\*\*数据依据\*\*\n)([^\n]+)/gm,
        (_, label, evidence) => label + formatNotificationDecimals(evidence, true),
      ),
    );
    return formatted === content
      ? element
      : { ...element, text: { ...element.text, content: formatted } };
  });
  return { ...card, elements };
}
export async function drainNotifications({
  state,
  save,
  locked,
  updateLatestState,
  onlyBatchId,
  send = sendPersonalNotification,
}) {
  const update = (change) =>
    locked(async () => {
      if (updateLatestState) return updateLatestState(change);
      const { changed, value } = change(state);
      if (changed) await save();
      return value;
    });
  const groups = new Set();
  for (const event of state.events)
    for (const job of event.notifications || [])
      if (job.status === '待发送' && (!onlyBatchId || job.batchId === onlyBatchId))
        groups.add(deliveryGroup(event, job));
  for (const key of groups) {
    const batch = await update((latest) => {
      const entries = [],
        cancelled = [];
      for (const event of latest.events)
        for (const job of event.notifications || []) {
          if (job.status !== '待发送' || job.messageId || deliveryGroup(event, job) !== key)
            continue;
          if (
            latest.tasks?.some(
              (task) =>
                task.id === event.monitorId &&
                (task.deletedAt ||
                  (job.kind !== 'test' && (!task.enabled || task.notifyStrategy === 'off'))),
            ) ||
            (job.kind !== 'test' && ['已关闭', '已合并', '已归档'].includes(event.eventStatus))
          ) {
            job.status = '已取消';
            cancelled.push(job);
          } else entries.push({ event, job });
        }
      if (!entries.length) {
        return { changed: cancelled.length > 0, value: null };
      }
      const first = entries[0].job;
      const uuid = createHash('sha256')
        .update('warning-digest|' + key)
        .digest('hex')
        .slice(0, 32);
      const delivery = {
        ...first,
        uuid: first.kind === 'test' ? first.uuid : first.batchId || uuid,
        card:
          entries.length === 1 ? singleNotificationCard(first.card) : notificationDigest(entries),
      };
      for (const { job } of entries)
        Object.assign(job, {
          status: '发送中',
          attemptedAt: new Date().toISOString(),
          batchId: delivery.uuid,
        });
      return { changed: true, value: { entries, delivery } };
    });
    if (!batch) continue;
    let outcome;
    try {
      const receipt = await send(batch.delivery, batch.entries);
      if (
        typeof receipt?.messageId !== 'string' ||
        !receipt.messageId.trim() ||
        (batch.delivery.transport === 'shared-feishu-app' &&
          !/^om_[a-zA-Z0-9_-]+$/.test(receipt.messageId))
      )
        throw Object.assign(Error('飞书发送未返回有效回执，请核实'), { unknown: true });
      outcome = {
        status: '已发送',
        messageId: receipt.messageId,
        sentAt: new Date().toISOString(),
      };
    } catch (error) {
      outcome = {
        status: error.unknown ? '待核实' : '发送失败',
        error: error.message,
        providerCode: error.providerCode,
      };
    }
    await update((latest) => {
      let changed = false;
      for (const { event, job } of batch.entries) {
        const current = latest.events
          .find((entry) => entry.id === event.id)
          ?.notifications?.find((entry) => entry.id === job.id);
        if (
          current?.status === '发送中' &&
          current.batchId === batch.delivery.uuid &&
          !current.messageId
        ) {
          Object.assign(current, outcome);
          changed = true;
        }
      }
      return { changed };
    });
  }
}
