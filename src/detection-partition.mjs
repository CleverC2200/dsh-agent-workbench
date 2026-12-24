import { warningUnit } from '../business/shared/warning-format.mjs';
import { warningMetricInfo } from '../business/shared/warning-metrics.mjs';
import { usesThreeDayPlan } from './task-rules.mjs';
import { normalizeDetectionScope } from './detection-output.mjs';

export function normalizedObjectKey(scope, objectKey, objectName) {
  const key = String(objectKey || '')
    .trim()
    .normalize('NFC');
  const name = String(objectName || '')
    .trim()
    .normalize('NFC');
  const prefix = key.match(/^([^:：\-–—]+)\s*[:：\-–—]\s*(.+)$/);
  return name && prefix?.[1].trim() === scope && prefix[2].trim() === name ? name : key;
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

function skipped(row, index, reason) {
  return {
    scope: text(row?.scope),
    objectKey: text(row?.objectKey),
    objectName: text(row?.objectName) || text(row?.objectKey) || '第' + (index + 1) + '条',
    period: text(row?.period),
    cutoff: text(row?.cutoff),
    unit: text(row?.unit),
    value: null,
    status: '暂无数据',
    dataStatus: 'invalid',
    missingReason: reason,
    evidence: text(row?.evidence).slice(0, 320),
    analysis: reason,
  };
}

export function partitionDetection(result, task, validate) {
  if (
    result?.complete !== true ||
    result.error ||
    result.failure ||
    result.hasMore ||
    result.rejectedColumns?.length ||
    result.truncated ||
    result.hasMorePages ||
    !Array.isArray(result.results) ||
    !result.results.length
  )
    throw Error(result?.error || '问数结果不完整，不能判定恢复');
  const groups = new Map();
  result.results.forEach((row, index) => {
    const key = normalizedObjectKey(task.scope, text(row?.objectKey), text(row?.objectName));
    const id = key || Symbol();
    const prior = groups.get(id);
    if (prior) prior.duplicate = true;
    else groups.set(id, { row, index, key });
  });
  const checked = [];
  const metric = warningMetricInfo(task.metric);
  const unit = warningUnit(metric.unit);
  const threeDayPlan = usesThreeDayPlan(task) && task.scope === '品类*基地';
  for (const { row, index, key, duplicate } of groups.values()) {
    if (!key || normalizeDetectionScope(row.scope) !== task.scope || duplicate) {
      checked.push(
        skipped(
          row,
          index,
          duplicate ? '对象编码重复，无法确定唯一结果' : '检测颗粒度或对象编码无效',
        ),
      );
      continue;
    }
    if (
      !['objectName', 'unit', 'cutoff', 'period', 'evidence'].every((k) => text(row[k])) ||
      (row.dataStatus != null && !['ok', 'queried-null'].includes(row.dataStatus)) ||
      (row.status !== '暂无数据' && text(row.missingReason))
    ) {
      checked.push(
        skipped(row, index, text(row.missingReason) || '对象、单位、期间、取数依据或数据状态无效'),
      );
      continue;
    }
    if (['%', '件', '天'].includes(unit) && warningUnit(row.unit) !== unit) {
      checked.push(skipped(row, index, '返回单位与指标单位不一致，预期为' + unit));
      continue;
    }
    if (
      metric.name === '订单满足率' &&
      Number.isFinite(row.value) &&
      (row.value < 0 || row.value > 100)
    ) {
      checked.push(skipped(row, index, '订单满足率超出 0% 至 100% 的有效范围'));
      continue;
    }
    if (threeDayPlan && row.value !== null && !Number.isFinite(row.unmappedRemaining)) {
      checked.push(skipped(row, index, '待映射需求上限未核实'));
      continue;
    }
    try {
      const [entry] = validate({ complete: true, rule: result.rule, results: [{ ...row }] }, task);
      checked.push(entry);
    } catch (error) {
      checked.push(skipped(row, index, error.message));
    }
  }
  if (checked.every((row) => row.dataStatus === 'invalid'))
    throw Error(
      checked.length +
        ' 个对象均无法核实，保留原预警。' +
        checked
          .slice(0, 3)
          .map((row) => row.objectName + '（' + row.missingReason.slice(0, 180) + '）')
          .join('、'),
    );
  return checked;
}
