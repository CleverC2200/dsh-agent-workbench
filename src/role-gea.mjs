import { warningMetricInfo, warningDetectionScopes } from '../business/shared/warning-metrics.mjs';
import { scopeOptions } from './warning-scopes.mjs';
import { roleInput } from './role-warning.mjs';

const rules = new Map([
  ['作废率', ['cancellation', '<', 6, 10]],
  ['改单率', ['amendment', '<', 2, 5]],
  ['准交率', ['ontime', '>', 98.5, 94]],
  ['订单满足率', ['fulfillment', '>', 95, 90]],
  ['订单满足率（订单工作台）', ['fulfillment', '>', 95, 90]],
]);
const levels = ['暂无数据', '健康', '预警', '严重'];
const review = (message) => Object.assign(Error(message), { code: 'ROLE_REVIEW' });
const blocked = () =>
  Object.assign(Error('设置人或接收人授权不完整，已停止本批次'), { code: 'ROLE_BLOCKED' });
const supports = (name, scope) =>
  rules.has(name) && warningDetectionScopes(warningMetricInfo(name)).includes(scope);
export const supportedRoleMetrics = Array.from(rules.keys());
const accessQuery = (owner, recipient) => ({
  operator: owner.id,
  recipient: recipient.id,
  name: recipient.name,
});
function mapMetric(m, reply, options, request) {
  const [code, op, target, boundary] = rules.get(m.metricName);
  const asOf = request.executionTime.slice(0, 10);
  if (reply?.allowed !== true) throw blocked();
  if (
    reply.code !== code ||
    reply.complete !== true ||
    !Array.isArray(reply.rows) ||
    !reply.queryRef ||
    reply.start !== request.period + '-01' ||
    reply.end !== new Date(Date.parse(asOf) - 86400000).toISOString().slice(0, 10)
  )
    throw review('指标取数期间或范围不完整');
  const unassigned = [];
  let outsideDirectory = 0;
  const rows = [],
    seen = new Set();
  for (const fact of reply.rows) {
    if (
      !Array.isArray(fact.labels) ||
      fact.labels.length !== m.dimensions.length ||
      fact.unit !== '%' ||
      fact.target !== op + target + '%'
    )
      throw review('指标维度、单位或目标规则已变化');
    const axis = m.dimensions[0];
    if (['大区', '省区'].includes(axis)) {
      const directory = options.filter((o) => o.type === axis);
      if (!directory.length || m.dimensions.length !== 1) throw review('无法核对组织范围');
      const label = fact.labels[0];
      if (typeof label === 'string' && label.trim() && !directory.some((o) => o.label === label)) {
        if (m.scope[axis] === '全部') outsideDirectory++;
        continue;
      }
    }
    const ids = {},
      names = [];
    let selected = true,
      gapDimension = '';
    for (const [index, d] of m.dimensions.entries()) {
      const label = fact.labels[index];
      if (label === null && fact.value === null && fact.reason?.trim() && m.scope[d] === '全部') {
        gapDimension = d;
        continue;
      }
      const matches = options.filter((o) => o.type === d && o.label === label);
      if (
        !matches.length &&
        ['品类', '基地'].includes(d) &&
        m.scope[d] === '全部' &&
        typeof label === 'string' &&
        label.trim() &&
        label.trim() === label &&
        label !== '全部'
      ) {
        matches.push({ id: label, name: label });
      }
      if (matches.length !== 1) {
        if (m.scope[d] !== '全部' && !matches.some((o) => o.id === m.scope[d])) {
          selected = false;
          continue;
        }
        throw review(m.metricName + '有' + d + '无法唯一匹配组织编码，未推送');
      }
      const o = matches[0];
      if (m.scope[d] !== '全部' && o.id !== m.scope[d]) selected = false;
      ids[d] = o.id;
      names.push(o.name);
    }
    if (!selected) continue;
    if (gapDimension) {
      unassigned.push(gapDimension + '未分配，' + fact.reason);
      continue;
    }
    const objectId = m.dimensions.map((d) => encodeURIComponent(ids[d])).join('|');
    if (seen.has(objectId)) throw review('同一指标对象重复');
    seen.add(objectId);
    const v = fact.value;
    const gap = fact.provisional === true || v === null;
    if (
      (v !== null && !Number.isFinite(v)) ||
      (!gap && !(Number.isFinite(fact.denominator) && fact.denominator > 0))
    )
      throw review('预警取数缺少有效数值或分母');
    const level = gap
      ? '暂无数据'
      : op === '<'
        ? v < target
          ? '健康'
          : v > boundary
            ? '严重'
            : '预警'
        : v > target
          ? '健康'
          : v < boundary
            ? '严重'
            : '预警';
    const missingReason = gap
      ? fact.provisional
        ? '指标结果仍待核实'
        : fact.reason || (fact.denominator === 0 ? '分母为零' : null)
      : null;
    if (gap && !missingReason) throw review('缺少指标空值依据');
    rows.push({
      objectType: m.dimensions.join('*'),
      objectId,
      objectName: names.join(' / '),
      dimensionIds: ids,
      actualValue: gap ? null : v,
      unit: m.unit,
      targetOperator: op,
      targetValue: target,
      level,
      dataDate: reply.end,
      missingReason,
      analysis: fact.pending > 0 ? '源指标含待判定记录 ' + fact.pending + ' 条' : null,
    });
  }
  if (outsideDirectory && !rows.length) throw review('指标结果与授权组织目录无交集，待核实');
  return {
    ...m,
    rows,
    outsideDirectory,
    queryRef: reply.queryRef,
    generation: reply.generation,
    periodStart: reply.start,
    triggerRule: `健康 ${op}${target}%，严重 ${op === '<' ? '>' : '<'}${boundary}%`,
    complete: true,
    unassigned,
    missingReason: unassigned.length
      ? unassigned.join('、')
      : rows.length
        ? null
        : '所选范围在本期无记录',
  };
}

export function createGeaRoleAccess(store) {
  const sessions = new Map();
  async function allowed(owner, recipient) {
    return (
      (await store.authority({ operation: 'warning-access', ...accessQuery(owner, recipient) }))
        ?.allowed === true
    );
  }
  async function read(entry) {
    const { task, request, signal } = entry;
    const directories = new Map();
    const metrics = [];
    for (const m of request.metrics) {
      signal.throwIfAborted();
      const kind = m.dimensions.some((d) => ['大区', '省区'].includes(d)) ? 'region' : 'product';
      if (!directories.has(kind))
        directories.set(kind, scopeOptions(kind, (await store.scopes(kind)).rows));
      const result = await store.authority(
        {
          operation: 'warning-measure',
          ...accessQuery(task.owner, task.recipient),
          metric: m.metricName,
          dimensions: m.dimensions,
          date: request.executionTime.slice(0, 10),
        },
        signal,
      );
      signal.throwIfAborted();
      metrics.push(mapMetric(m, result, directories.get(kind), request));
    }
    const { taskId, executionId } = request;
    entry.proof = { taskId, executionId, recipientId: task.recipient.id, complete: true, metrics };
    return JSON.stringify({
      taskId,
      executionId,
      status: 'ok',
      metrics: metrics.map((m) => ({
        metricId: m.metricId,
        metricName: m.metricName,
        objects: m.rows.map((o) => ({ ...o })),
        level: levels[Math.max(0, ...m.rows.map((o) => levels.indexOf(o.level)))],
        missingReason: m.missingReason,
      })),
    });
  }
  return {
    supported: supportedRoleMetrics,
    async authorize({ owner, task, historyCache }) {
      if (
        owner.key !== task.owner?.key ||
        !task.metrics?.length ||
        !task.metrics.every(
          (m) =>
            supports(m.metricName, m.dimensions.join('*')) &&
            m.metricId === warningMetricInfo(m.metricName).recordId,
        )
      )
        return false;
      if (!historyCache) return allowed(owner, task.recipient);
      const key = JSON.stringify([owner.key, task.recipient.id, task.recipient.name]);
      if (!historyCache.has(key)) historyCache.set(key, allowed(owner, task.recipient));
      return historyCache.get(key);
    },
    async authorizeObject({ task, recipient, objectKey, objectName }) {
      if (
        !supports(task.metric, task.scope) ||
        !['大区', '省区'].includes(task.scope) ||
        !task.owner?.id
      )
        return false;
      const org = scopeOptions('region', (await store.scopes('region')).rows).find(
        (o) => o.type === task.scope && o.id === objectKey,
      );
      if (!org || ![org.name, org.label].includes(objectName)) return false;
      return allowed(task.owner, { id: recipient.receiveId, name: recipient.recipientName });
    },
    bind(task, run, signal) {
      if (!run.sessionId || sessions.has(run.sessionId)) throw blocked();
      sessions.set(run.sessionId, { task, request: roleInput(task, run), signal });
    },
    async query(sessionId, executionId) {
      const entry = sessions.get(sessionId);
      if (!entry || entry.request.executionId !== executionId) throw blocked();
      entry.signal.throwIfAborted();
      entry.promise ??= read(entry).catch((err) => {
        entry.failure = err;
        throw err;
      });
      return entry.promise;
    },
    async evidence({ sessionId, executionId }) {
      const entry = sessions.get(sessionId);
      if (!entry || entry.request.executionId !== executionId) throw blocked();
      if (entry.failure) throw entry.failure;
      if (!entry.proof) throw review('本次未收到 GEA 取数凭证，未发送');
      return entry.proof;
    },
    release(sessionId) {
      sessions.delete(sessionId);
    },
  };
}
