const iso = (d) => d.toISOString().slice(0, 10);
const shift = (s, n) => iso(new Date(Date.parse(s) + n * 86400000));
const monday = (s) => shift(s, -((new Date(s).getUTCDay() + 6) % 7));
const jan = (y) => monday(y + '-01-04');
export function priorWeekDate(s) {
  const y = Number(shift(monday(s), 3).slice(0, 4));
  const prev = shift(jan(y - 1), (Date.parse(s) - Date.parse(jan(y))) / 86400000);
  return prev < jan(y) ? prev : null;
}
const monthStart = (day, offset) =>
  iso(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + offset, 1)));
const windowFor = (start, end, snap) => ({
  start: snap ? shift(end, -1) : start,
  end,
  inventoryEnd: end,
  kind: 'range',
});
export function trendPeriods(spec, period, snap) {
  const end = snap ? (spec.inventoryEnd ?? spec.end) : spec.end;
  const last = shift(end, -1);
  return Array.from({ length: period === 0 ? 7 : 12 }, (_, i) => {
    const back = i - (period === 0 ? 6 : 11);
    let start, until, previous;
    if (period === 0) {
      start = shift(last, back);
      until = shift(start, 1);
      const prior = String(Number(start.slice(0, 4)) - 1) + start.slice(4);
      if (iso(new Date(prior)) === prior) previous = windowFor(prior, shift(prior, 1), snap);
    } else if (period === 1) {
      start = back ? shift(monday(spec.start), back * 7) : spec.start;
      until = back ? shift(start, 7) : end;
      const prior = priorWeekDate(start);
      if (prior)
        previous = windowFor(
          prior,
          shift(prior, (Date.parse(until) - Date.parse(start)) / 86400000),
          snap,
        );
    } else {
      start = monthStart(last, back);
      until = back ? monthStart(start, 1) : end;
      const prior = monthStart(start, -12);
      const progress = shift(prior, (Date.parse(until) - Date.parse(start)) / 86400000);
      previous = windowFor(
        prior,
        back || progress > monthStart(prior, 1) ? monthStart(prior, 1) : progress,
        snap,
      );
    }
    const actual = windowFor(start, until, snap);
    const range = (p) =>
      !p || p.start >= p.end
        ? '—'
        : p.start === shift(p.end, -1)
          ? p.start
          : p.start + ' 至 ' + shift(p.end, -1);
    return {
      actual,
      previous,
      label: period === 2 ? start.slice(0, 7) : shift(until, -1).slice(5),
      a: range(actual),
      b: range(previous),
      x: null,
      y: null,
    };
  });
}
