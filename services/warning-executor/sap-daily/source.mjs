import { readTurnoverCandidates } from '../../../business/inventory-aqkc/source/inventory-light-plugins/src/configured-stock.ts';
import { readForecast } from '../../../business/inventory-aqkc/source/inventory-light-plugins/src/read-forecast.ts';
const bases = ['华东', '华南', '西南', '遂平', '郑州'];
export async function loadSource(query, now, signal) {
  const categories = new Map();
  let snapshot;
  const execute = async (request, { queryId }) => {
    const result = await query(request);
    if (queryId === 'summary.snapshot') {
      if (result.rows.length !== 1 || !result.rows[0].batch_id) throw Error('库存批次不完整');
      snapshot = result.rows[0];
    }
    if (queryId === 'snapshot.turnover-stock') {
      for (const { base, sku, category } of result.rows) categories.set(base + ':' + sku, category);
    }
    return { ...result, configVersion: 'sap-daily' };
  };
  const data = await readTurnoverCandidates(bases, signal, { now, managed: true, execute });
  if (
    !snapshot ||
    snapshot.business_date !== data.businessDate ||
    data.date !== data.businessDate ||
    Number(snapshot.plan_scope_locked) !== 1 ||
    !data.rows.length ||
    categories.size !== data.rows.length
  )
    throw Error('当日库存或计划批次未就绪');
  const rows = data.rows.map((row) => ({
    ...row,
    category: categories.get(row.base + ':' + row.sku),
  }));
  return {
    ...data,
    rows,
    source: snapshot.batch_id,
    variant: 'BASE_STOCK:' + snapshot.default_inventory_version,
    forecast: (items) => readForecast(items, data.businessDate, data.date, signal, execute),
  };
}
