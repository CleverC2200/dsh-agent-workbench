import { documentedMonthlyOrderShould } from './operations-document-metrics.mjs';
const number = (value) => (value == null || value === '' ? NaN : Number(value));
export function bindDocumentedItemOpenings(data, cache, today) {
  const items = ['休闲', '水饺', '汤圆', '火锅料', '面点', '预制食材', '馄饨'];
  data.itemOpenings = {};
  data.dailyItem ??= [];
  data.dailyItem = data.dailyItem.filter(
    (row) => !['累计开单量', '应报单进度'].includes(row.metric),
  );
  data.dailyItem.push({
    metric: '应报单进度',
    vals: [
      ...items.map(() => documentedMonthlyOrderShould(today, today.slice(0, 7) + '-01')),
      ...Array(14).fill(NaN),
    ],
  });
  const rows = cache.get('orders.opened.item')?.rows;
  if (!rows) return;
  const unresolved = rows.filter((row) => !row.item || !row.flow);
  const unresolvedGroups = unresolved.reduce((sum, row) => sum + number(row.source_groups), 0);
  for (const item of items) {
    const selected = rows.filter((row) => row.item === item && row.flow === 'sales');
    const known = selected.filter(
      (row) => number(row.known_groups) > 0 && Number.isFinite(number(row.known_quantity)),
    );
    data.itemOpenings[item] = {
      quantity:
        selected.length &&
        !unresolvedGroups &&
        selected.every((row) => Number.isFinite(number(row.quantity)))
          ? selected.reduce((sum, row) => sum + number(row.quantity), 0)
          : NaN,
      knownQuantity: known.length
        ? known.reduce((sum, row) => sum + number(row.known_quantity), 0)
        : NaN,
      known: selected.reduce((sum, row) => sum + number(row.known_groups), 0),
      groups: selected.reduce((sum, row) => sum + number(row.source_groups), 0),
      unresolvedGroups,
    };
  }
  data.dailyItem.push({
    metric: '累计开单量',
    vals: [...items.map((item) => data.itemOpenings[item].quantity), ...Array(14).fill(NaN)],
  });
}
