export const capacityBalanceColumn = '产能结余（吨）';

export const cappedTunnelUtilization = (value) => (value == null ? null : Math.min(value, 1));

export const capacityBalance = (capacity, demand) =>
  capacity == null || demand == null ? null : capacity - demand;

export const capacityPercent = (value) => (value == null ? '待补' : `${(value * 100).toFixed(1)}%`);

export const capacityWarning = (load, balance) =>
  (balance != null && balance < 0) ||
  (load != null && capacityPercent(cappedTunnelUtilization(load)) === '100.0%');

export function capacityMetricCell(h, content, warning) {
  return h(
    'span',
    { className: 'wf-capacity-metric', 'data-warning': warning || undefined },
    content,
  );
}
