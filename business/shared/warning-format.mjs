const warningNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function warningUnit(unit) {
  const label = String(unit ?? '').trim();
  return /^(?:百分比|百分率|[％%])$/.test(label) ? '%' : label;
}

export function warningText(text) {
  return typeof text === 'string' ? text.replace(/(\d)\s*(?:百分比|百分率|[％%])/g, '$1%') : text;
}

export function warningMetricValue(item) {
  if (!item.metricName || !Number.isFinite(item.value)) return warningText(item.metric);
  const unit = warningUnit(item.unit);
  return warningNumber.format(item.value) + (unit && unit !== '%' ? ' ' : '') + unit;
}

const shanghaiTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function warningTimestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : -Infinity;
  if (typeof value !== 'string') return -Infinity;
  const source = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)
    ? value.replace(' ', 'T') + '+08:00'
    : value;
  const time = Date.parse(source);
  return Number.isFinite(time) ? time : -Infinity;
}

export function warningTime(value, missing = '时间未记录') {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = warningTimestamp(value);
  return Number.isFinite(time) ? shanghaiTime.format(time) : missing;
}
