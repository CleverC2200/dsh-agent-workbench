import { warningMetricInfo } from '../business/shared/warning-metrics.mjs';

export async function inventoryAgeWarning(task, store, signal) {
  const metric = warningMetricInfo(task.metric);
  if (task.scope !== '基地' || !metric.inventoryAge) throw Error('满60天库存预警仅支持基地');
  const { date, queryRef, rows } = await store.authority(
    { operation: 'warning-inventory-age', operator: task.owner.id },
    signal,
  );
  signal.throwIfAborted();
  if (!queryRef || !date || !Array.isArray(rows) || !rows.length) throw Error('未取得基地库存快照');
  const percent = metric.unit === '%';
  const results = rows.map(({ base, qty, total, share }) => {
    const context = {
      scope: '基地',
      objectKey: base,
      objectName: base,
      unit: metric.unit,
      period: date,
      cutoff: date,
      evidence:
        date +
        ' ' +
        base +
        '，满60天库存 ' +
        (qty ?? '缺失') +
        ' 件，当前库存 ' +
        (total ?? '缺失') +
        ' 件',
    };
    const missingReason =
      !Number.isFinite(total) || total <= 0
        ? '当前库存缺失或非正，无法计算占比和件数阈值'
        : !Number.isFinite(qty) || !Number.isFinite(share)
          ? '满60天库存量或占比缺失'
          : Math.abs(qty / total - share) > 0.00001001
            ? '库存占比与同日件数不一致'
            : '';
    if (missingReason)
      return {
        ...context,
        status: '暂无数据',
        dataStatus: 'queried-null',
        missingReason,
        value: null,
      };
    const scale = percent ? 100 : total;
    const value = percent ? (qty * 100) / total : qty;
    const healthy = (scale * 2) / 100,
      severe = (scale * 4) / 100;
    const status = value < healthy ? '健康' : value > severe ? '严重' : '预警';
    return {
      ...context,
      value,
      status,
      rule: {
        id: metric.recordId,
        version: metric.version,
        source: metric.measureRules,
        direction: 'lower',
        healthyOperator: 'lt',
        healthy,
        severe,
      },
      analysis:
        status === '健康'
          ? '库存占比低于 2%。'
          : '满60天库存占比 ' +
            ((qty * 100) / total).toFixed(2) +
            '%，建议核对高货龄批次和近期出库安排。',
    };
  });
  return { complete: true, queryRef, results };
}
