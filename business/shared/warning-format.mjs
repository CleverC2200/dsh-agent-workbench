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

function periodWindow(period) {
  const match =
    typeof period === 'string' &&
    period
      .trim()
      .match(
        /^(\d{4}-\d{2}-\d{2})\s*(?:至|到|~|—)\s*(\d{4}-\d{2}-\d{2})\s*[（(]左闭右开[^）)]*[）)]$/,
      );
  if (!match || !(Date.parse(match[2]) > Date.parse(match[1]))) return { period };
  const last = new Date(Date.parse(match[2]) - 86400000).toISOString().slice(0, 10);
  return { period: match[1] + ' 至 ' + last, last, end: match[2] };
}

function businessExplanation(value) {
  if (typeof value !== 'string') return value;
  const lines = warningText(value)
    .replace(
      /(?:结果表版本|recordId)\s*[:：=]?\s*[\w.-]+|V\d+(?:\.\d+)+\s*口径|(?:scope_base|dataStatus|暂算)\s*[:：=]\s*[\w\u4e00-\u9fff.-]+/gi,
      '',
    )
    .replace(/[（(]\s*[，,、；;\s]*[）)]/g, '')
    .replace(/^[\s，,、：:；;。]+|[，,、\s]+(?=[，,、；;。]|$)/g, '')
    .replace(/勾稽通过[，,、]\s*(?=[^。；;\n]*(?:未确认|覆盖率|缺失))/g, '勾稽通过。')
    .split(/(?<=[。；;\n])/)
    .filter((line) => /[^\s。；;]/.test(line));
  const rank = (line) => (/未确认|未核实|待核查|缺失|最低|覆盖率/.test(line) ? 0 : 1);
  return lines
    .sort((a, b) => rank(a) - rank(b))
    .reduce((text, line) => text + (text && !/[。；;\n]$/.test(text) ? '。' : '') + line, '')
    .trim();
}

export function warningPresentation(item) {
  const { period, last, end } = periodWindow(item.period);
  const cutoff = item.cutoffNote || item.cutoff;
  const exclusive =
    end && (warningTime(cutoff, '') === end + ' 00:00:00' || cutoff === end.slice(5) + ' 00:00');
  const first = item.history?.reduce(
    (earliest, point) =>
      !earliest || warningTimestamp(point.at) < warningTimestamp(earliest.at) ? point : earliest,
    null,
  );
  const current = item.metricName && Number.isFinite(item.value) ? warningMetricValue(item) : null;
  const trend =
    current && typeof item.trend === 'string' && /^[^→]+→\s*[-+\d.,]+\s*[^\s→]*$/.test(item.trend)
      ? item.trend.split('→')[0].trim() + ' → ' + current
      : item.trend;
  return {
    ...item,
    period,
    trend: warningText(trend),
    metric: current ? item.metricName + ' ' + current : warningText(item.metric),
    cutoffNote: exclusive ? last : item.cutoffNote,
    firstPeriod: periodWindow(first?.period).period,
    evidence: businessExplanation(item.evidence),
    diagnosis: businessExplanation(item.diagnosis),
    analysis: businessExplanation(item.analysis),
  };
}
