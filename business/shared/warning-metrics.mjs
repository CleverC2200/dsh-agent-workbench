import catalog from './warning-metric-catalog.json' with { type: 'json' };

const normalized = (value) =>
  String(value || '')
    .trim()
    .normalize('NFC');
export const warningMetricNames = catalog.records.map((r) => r.selectionName);
const warningModuleAgents = new Map([
  ['产销协同工作台', ['gea-html-inventory-apsplan', '产销协同 Agent']],
  ['主生产计划', ['gea-html-inventory-apsplan', '产销协同 Agent']],
  ['计划模块', ['gea-html-inventory-apsplan', '产销协同 Agent']],
  ['销售模块', ['gea-readonly', '销售计划 Agent']],
  ['销售计划', ['gea-readonly', '销售计划 Agent']],
  ['全链路库存工作台', ['gea-html-inventory-qll', '全链路库存 Agent']],
  ['分仓库存', ['gea-html-inventory-fc', '分仓库存 Agent']],
  ['基地库存', ['gea-html-inventory-aqkc', '基地库存 Agent']],
  ['客户库存', ['gea-html-inventory-customer', '客户库存 Agent']],
  ['经销商库存', ['gea-html-inventory-dealer', '经销商库存 Agent']],
  ['经销商补货', ['gea-html-inventory-dealer', '经销商库存 Agent']],
  ['订单模块', ['gea-html-inventory-orderworkbench', '订单工作台 Agent']],
  ['订单工作台', ['gea-html-inventory-orderworkbench', '订单工作台 Agent']],
  ['订单履约', ['gea-html-inventory-orderfulfillment', '订单履约 Agent']],
]);

export function warningMetricAgent(metric) {
  const modules = metric.module?.split(/[,，、]/).map((value) => value.trim()) ?? [];
  const [id, name] = modules.map((module) => warningModuleAgents.get(module)).find(Boolean) ?? [];
  return id ? { id, name } : undefined;
}
export function warningMetricInfo(name) {
  const key = normalized(name);
  let metric = catalog.records.find((r) => normalized(r.selectionName) === key);
  if (!metric) {
    const aliases = catalog.records.filter((r) =>
      r.aliases.split(/[、，,；;\n]/).some((a) => normalized(a) === key),
    );
    const names = new Set(aliases.map((r) => r.name));
    if (names.size === 1)
      metric = catalog.records.find((r) => r.recordId === catalog.defaults[aliases[0].name]);
  }
  const source = { source: catalog.source, sourceUrl: catalog.sourceUrl, version: catalog.version };
  if (!metric)
    return {
      name: key,
      status: 'unavailable',
      ...source,
      message: 'V0.6 中没有该名称的唯一固定口径，请使用表内已登记的指标。',
    };
  const ruleText = metric.measureRules.replace(/(?:健康|预警|严重)[：:]?|[\s；;，,、。-]/g, '');
  const hasRules =
    !!ruleText && !/^(?:待业务确认|待确认|待维护|未维护|待补充|暂无|未配置|无)+$/.test(ruleText);
  return {
    ...source,
    ...metric,
    status: 'available',
    rulesStatus: hasRules ? 'configured' : 'unconfigured',
    measureRules: hasRules
      ? metric.measureRules
      : 'V0.6 未维护健康、预警、严重阈值；未提供明确任务规则时不判定风险等级。',
  };
}
export const automaticWarningScopes = ['品类', '基地', '品类*基地', '分仓', '大区', '省区'];
const supportedWarningScopes = automaticWarningScopes;

export function warningDetectionScopes(metric) {
  if (metric.status !== 'available') return [];
  const dimensions = new Set();
  for (const path of String(metric.standardDimensions ?? '')
    .normalize('NFKC')
    .split(',')) {
    const parts = path
      .split(/[-‐‑–—]/)
      .map((value) => value.replace(/\s/g, '').replace(/^品类\(新版\)$/, '品类'));
    for (const part of parts) if (part !== '品类*基地') dimensions.add(part);
    if (parts.includes('品类') && parts.includes('基地')) dimensions.add('品类*基地');
  }
  return supportedWarningScopes.filter((scope) => dimensions.has(scope));
}

export function isDailyTimeOnlyEdit(task, next) {
  if (
    !task ||
    task.schedule?.frequency !== 'daily' ||
    next.schedule?.frequency !== 'daily' ||
    !next.schedule.time ||
    next.schedule.time === task.schedule.time ||
    next.metric !== task.metric ||
    next.scope !== task.scope ||
    next.description !== task.description ||
    next.notifyStrategy !== task.notifyStrategy
  )
    return false;
  if (task.notifyStrategy === 'off') return true;
  const current = task.notifyRecipients ?? [task.notifyRecipient || 'self'];
  return (
    (next.notifyMode ?? 'repeat') === (task.notifyMode ?? 'repeat') &&
    Array.isArray(next.notifyRecipients) &&
    current.length === next.notifyRecipients.length &&
    current.every((id, i) => id === next.notifyRecipients[i])
  );
}

export function warningScopeError(metric, scope) {
  const scopes = warningDetectionScopes(metric);
  if (!scopes.length)
    return metric.standardDimensions?.trim() ? '暂无可用维度' : '未维护标准化维度';
  if (!scopes.includes(scope)) {
    const message =
      '此指标的检测范围可选 ' + scopes.map((name) => name.replace('*', '×')).join('、');
    if (metric.name === '产销进度偏差率' && scope === '品类*基地')
      return (
        message +
        '。按品类×基地检测需先补齐该维度下的生产规划达成率和销售提报达成率，并核对差值与比值口径'
      );
    return message;
  }
  return '';
}

export function warningMetricContext(metric) {
  return Object.fromEntries(
    [
      'name',
      'selectionName',
      'primaryModule',
      'module',
      'status',
      'message',
      'version',
      'source',
      'sourceUrl',
      'recordId',
      'sheet',
      'row',
      'unit',
      'direction',
      'definition',
      'formula',
      'exclusions',
      'timeBasis',
      'measureRules',
      'rulesStatus',
      'dimensions',
      'standardDimensions',
    ].map((key) => [key, metric[key] ?? '']),
  );
}
