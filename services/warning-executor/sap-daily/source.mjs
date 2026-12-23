import config from '../../../business/inventory-aqkc/sql.config.json' with { type: 'json' };
import { createAgentQueries } from '../../../business/shared/agent-query.ts';
import {
  freezeThreshold,
  readFreezeMetrics,
} from '../../../business/inventory-aqkc/source/inventory-light-plugins/src/configured-stock.ts';
import {
  blocksOrderingByTarget,
  forecastCalendar,
} from '../../../business/inventory-aqkc/source/inventory-light-plugins/src/turnover-forecast.ts';
import { readForecast } from '../../../business/inventory-aqkc/source/inventory-light-plugins/src/read-forecast.ts';

const bases = ['华东', '华南', '西南', '遂平', '郑州'];
const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
const scope = `FROM agents_inv_base_sku_day AS m
WHERE m.inv_batch_id = :gea_p90001 AND m.inv_variant_id = CONCAT('BASE_STOCK:', :gea_p2)
 AND m.month = :gea_p1 AND m.stock_date = :gea_p3 AND m.belong_base IN (:gea_p5)
 AND TRIM(m.belong_base) NOT IN ('濮阳','濮阳基地')
 AND TRIM(m.sku) NOT LIKE '19%'
 AND TRIM(COALESCE(m.material_name,'')) NOT LIKE 'C%'
 AND COALESCE(m.material_name,'') NOT LIKE '%中试%'
 AND COALESCE(m.material_name,'') NOT LIKE '%饺鲜说%'
 AND COALESCE(m.material_name,'') NOT LIKE '%满嘴鲜%'
 AND TRIM(COALESCE(m.category,'')) NOT IN ('饺鲜说','满嘴鲜')
 AND (m.stock_source_rows > 0 OR m.target_source_rows > 0)`;
function products(count) {
  const definition = config.queries['snapshot.turnover-stock'];
  const keys = [
    'gea_p90001',
    'gea_p2',
    'gea_p1',
    'gea_p3',
    'gea_p5',
    ...(count ? [] : ['gea_p20', 'gea_p21']),
  ];
  const pick = (source) => Object.fromEntries(keys.map((key) => [key, source[key]]));
  const sql = count
    ? `SELECT COUNT(*) AS total ${scope}`
    : `SELECT m.belong_base AS base, m.sku AS sku, m.material_name AS material_name, m.category AS category
     ${scope} ORDER BY m.belong_base, m.sku LIMIT :gea_p20 OFFSET :gea_p21`;
  return {
    title: '日批库存产品范围',
    grain: count ? [] : ['base', 'sku'],
    plugins: ['aqkc'],
    ...(!count
      ? { pagination: { mode: 'sql_limit_offset', countQuery: 'daily.products.count' } }
      : {}),
    parameterSpec: pick(definition.parameterSpec),
    request: { sql, parameters: pick(definition.request.parameters), includeTotal: false },
    resultColumns: count ? ['total'] : ['base', 'sku', 'material_name', 'category'],
  };
}
const dailyConfig = {
  ...config,
  queries: {
    ...config.queries,
    'daily.products': products(false),
    'daily.products.count': products(true),
  },
};
export function eligible(row, threshold) {
  return blocksOrderingByTarget(row.targetDays) || (row.days != null && row.days >= threshold);
}
export async function loadSource(query, now, signal) {
  const day = shanghai.format(now);
  const plan = forecastCalendar(day)[0];
  const threshold = freezeThreshold(day);
  const execute = async (request, { queryId, values }) => {
    signal.throwIfAborted();
    const metrics = queryId === 'snapshot.freeze-metrics';
    if (
      metrics &&
      (values.summary_batch_id !== snapshot.batchId ||
        values.month !== plan.month ||
        values.stock_date !== day ||
        values.inventory_version !== snapshot.defaultInventoryVersion)
    )
      throw Error('取数期间汇总批次或版本已变化');
    const result = await query(request);
    if (
      result.failure ||
      result.rejectedColumns?.length ||
      result.dataStatus === 'partial' ||
      (metrics && result.rows?.length !== values.pairs.length)
    )
      throw Error('日批查询未完整返回');
    return { ...result, configVersion: 'sap-daily' };
  };
  const freshClient = () =>
    createAgentQueries(dailyConfig, (request, options) => execute(request, options), {
      individualReads: true,
    });
  const client = freshClient();
  const snapshot = await client.snapshot({ signal });
  if (
    snapshot.kind !== 'ready' ||
    snapshot.stockDate !== day ||
    snapshot.businessDate !== day ||
    !snapshot.planScopeLocked ||
    snapshot.targetMonth !== plan.month ||
    !plan.versions.includes(snapshot.defaultInventoryVersion)
  )
    throw Error('当日库存或计划批次未就绪');
  const id = 'daily.products';
  const products = await client.readAll(
    id,
    {
      summary_batch_id: snapshot.batchId,
      month: plan.month,
      inventory_version: snapshot.defaultInventoryVersion,
      stock_date: day,
      bases,
      page_size: 200,
      offset: 0,
    },
    {
      signal,
      requiredColumns: dailyConfig.queries[id].resultColumns,
      keyFields: ['base', 'sku'],
      maxRows: 50000,
    },
  );
  const rows = [];
  const valid = new Set();
  const versions = new Map();
  for (let i = 0; i < products.rows.length; i += 50) {
    const items = products.rows.slice(i, i + 50).map(({ base, sku, category, material_name }) => ({
      base,
      sku: String(sku),
      category,
      name: material_name ?? '',
    }));
    if (items.some((r) => !bases.includes(r.base))) throw Error('日批产品超出授权基地');
    const result = await readFreezeMetrics(items, signal, { execute, now });
    for (const row of result.rows) {
      if (row.version) {
        if (row.demand == null) throw Error('目标库存缺上游日均出库量，日批已停止');
        if (
          !plan.versions.includes(row.version) ||
          (versions.has(row.base) && versions.get(row.base) !== row.version)
        )
          throw Error('基地计划版本异常');
        versions.set(row.base, row.version);
      }
      if (row.demand > 0 && row.days != null && row.targetDays != null) valid.add(row.base);
      if (eligible(row, threshold)) rows.push(row);
    }
  }
  if (!rows.length || valid.size !== bases.length || versions.size !== bases.length)
    throw Error('当日基地、库存或计划指标不完整');
  const current = await freshClient().snapshot({ signal });
  if (
    current.kind !== 'ready' ||
    current.batchId !== snapshot.batchId ||
    current.stockDate !== day ||
    current.businessDate !== day ||
    current.targetMonth !== plan.month ||
    !current.planScopeLocked ||
    current.defaultInventoryVersion !== snapshot.defaultInventoryVersion
  )
    throw Error('写入前汇总批次已变化');
  return {
    date: day,
    businessDate: day,
    threshold,
    plan: {
      month: plan.month,
      version: new Set(versions.values()).size > 1 ? '按基地选版' : versions.values().next().value,
    },
    rows,
    source: snapshot.batchId,
    variant: 'BASE_STOCK:' + snapshot.defaultInventoryVersion,
    forecast: (items) => readForecast(items, day, day, signal, execute),
  };
}
