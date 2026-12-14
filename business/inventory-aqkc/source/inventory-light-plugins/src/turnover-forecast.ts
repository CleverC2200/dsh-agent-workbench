type RecordRow = Record<string, unknown>;
type Product = { base: string; sku: string; inventory: number | null };
export const productKey = (item: Pick<Product, 'base' | 'sku'>) => item.base + ':' + item.sku;
export function forecastCalendar(start: string) {
  const first = Date.parse(start + 'T00:00:00Z');
  return Array.from({ length: 10 }, (_, index) => {
    const date = new Date(first + index * 86400000);
    const next = date.getUTCDate() > 20;
    const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (next ? 2 : 1), 0));
    return {
      date: date.toISOString().slice(0, 10),
      month: end.toISOString().slice(0, 7) + '-01',
      divisor: end.getUTCDate(),
      versions: next ? ['月初', '滚动'] : ['纠偏', '月初'],
    };
  });
}
function quantity(value: unknown) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
export function forecast(
  item: Product,
  calendar: ReturnType<typeof forecastCalendar>,
  plans: RecordRow[],
  production: RecordRow[],
  inbound: RecordRow[],
) {
  const matches = (r: RecordRow) => r.base === item.base && r.sku === item.sku;
  const arrivals = inbound.filter(matches);
  let balance = quantity(item.inventory);
  const uncertainArrival = arrivals.some((r) => {
    const day = String(r.arrival_day);
    const ms = Date.parse(day + 'T00:00:00Z');
    return (
      !Number.isFinite(ms) ||
      new Date(ms).toISOString().slice(0, 10) !== day ||
      day < calendar[0].date
    );
  });
  if (uncertainArrival) balance = null;
  return calendar.map(({ date, month, divisor, versions }) => {
    const available = plans.filter((r) => r.base === item.base && r.plan_month === month);
    const version = versions.find((v) => available.some((r) => r.version_name === v));
    const rows = available.filter((r) => matches(r) && version && r.version_name === version);
    const sales = quantity(rows[0]?.sales),
      transfers = quantity(rows[0]?.transfers);
    const demand =
      rows.length === 1 && sales !== null && transfers !== null
        ? (sales + transfers * 0.5) / divisor
        : null;
    const orders = production.filter(
      (r) => matches(r) && r.production_day === date.replaceAll('-', ''),
    );
    const scheduled = orders.length > 1 ? null : orders.length ? quantity(orders[0].qty) : 0;
    const incoming = arrivals.filter((r) => r.arrival_day === date);
    const transit = uncertainArrival
      ? null
      : incoming.reduce<number | null>((total, r) => {
          const qty = quantity(r.qty);
          return total === null || qty === null ? null : total + qty;
        }, 0);
    balance =
      balance === null || scheduled === null || transit === null || demand === null
        ? null
        : balance + scheduled + transit - demand;
    const days =
      balance !== null && balance >= 0 && demand !== null && demand > 0 ? balance / demand : null;
    return { date, month, version, demand, scheduled, transit, balance, days };
  });
}
