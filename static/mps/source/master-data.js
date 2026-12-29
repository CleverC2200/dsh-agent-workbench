import { excludedCategory, readRelationSource } from './relations.js';
import { months, normalizedMonth } from './normalized-month.js';
export { normalizedMonth } from './normalized-month.js';
import { createMpsQueryClient } from './mps-read.js';
import { exceedsReadSizeLimit } from './read-size-limit.js';
import { sourceDecimal } from './source-money.js';
import { productRows } from './source-projections.js';
export { productRows };

const productSnapshotPriority = 4;

export const sourceNames = {
  products: '产品清单',
  annual: '年度需求',
  tunnels: '隧道产能',
  sku_capacity: 'SKU隧道产能',
  transfers: '调拨方向',
};
export function sourceMonthValues(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('评估月份无效');
  const name = months[Number(month.slice(5)) - 1];
  return [
    month,
    name[0].toUpperCase() + name.slice(1) + '-' + month.slice(2, 4),
    `${month.slice(0, 4)}年${Number(month.slice(5))}月`,
    ...(month[5] === '0' ? [`${month.slice(0, 4)}-${Number(month.slice(5))}`] : []),
  ];
}
export function hasMpsSource() {
  return !!document.getElementById('agent-sql-config');
}
function client() {
  const element = document.getElementById('agent-sql-config');
  if (!element) throw Error('月主计划数据源尚未装载，请重新打开页面');
  const config = JSON.parse(element.textContent);
  return {
    config,
    query: createMpsQueryClient(config),
  };
}
const number = (value) => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)))
    throw Error('数据源返回了无效数量');
  const result = Number(value);
  if (!Number.isFinite(result) || Math.abs(result) > Number.MAX_SAFE_INTEGER)
    throw Error('数据源数量超出可靠计算范围');
  return result;
};
const text = (value) => {
  if (value == null) return '';
  if (typeof value !== 'string') throw Error('数据源返回了无效文本字段');
  return value;
};
export function annualRows(rows) {
  const records = rows
    .filter((row) => !excludedCategory(row))
    .map((row) => {
      const month = normalizedMonth(row.stat_month);
      if (!month) throw Error(`年度需求月份无法识别：${text(row.stat_month)}`);
      return {
        基地: text(row.belong_base),
        ...(Object.hasOwn(row, 'material_code') ? { 产品编码: text(row.material_code) } : {}),
        月份: month,
        大类: text(row.sub_category),
        数量: number(row.missing_qty) || number(row.duplicate_rows) ? '' : number(row.demand_qty),
        源月份: text(row.stat_month),
        源记录数: number(row.source_rows),
        缺失数量: number(row.missing_qty),
        重复记录数: number(row.duplicate_rows),
      };
    });
  const keys = records.map((row) =>
    JSON.stringify([row['基地'], row['产品编码'] ?? row['大类'], row['月份']]),
  );
  const counts = new Map();
  keys.forEach((key) => counts.set(key, (counts.get(key) ?? 0) + 1));
  return records.map((row, index) =>
    counts.get(keys[index]) > 1 ? { ...row, 数量: '', 重复记录数: row['源记录数'] } : row,
  );
}
export async function readMasterPage(
  kind,
  month,
  page,
  signal,
  { configVersion, complete = false } = {},
) {
  if (kind === 'products') requireProductMonth(month);
  const { config, query } = client();
  const id = kind + '.detail';
  const scope =
    kind === 'annual' ? { months: sourceMonthValues(month) } : kind === 'products' ? { month } : {};
  if (complete) {
    const definition = config.queries[id];
    const result =
      kind === 'annual'
        ? await query.readAll(
            id,
            { ...scope, page_size: 5000, offset: 0 },
            {
              signal,
              keyFields: definition.grain,
              requiredColumns: definition.columns,
              maxRows: 100000,
            },
          )
        : await readRelationSource(config, query, kind, month, signal);
    if (kind === 'products') requireProductSnapshot(result, month, configVersion);
    return {
      rows: result.rows,
      columns: definition.columns,
      total: result.rows.length,
      configVersion: result.configVersion,
    };
  }
  const [count, result] = await Promise.all([
    query.read(kind + '.count', scope, { signal, requiredColumns: ['total'] }),
    query.read(
      id,
      { ...scope, page_size: 25, offset: page * 25 },
      { signal, requiredColumns: config.queries[id].columns },
    ),
  ]);
  const total = number(count.rows[0]?.total);
  if (count.rows.length !== 1 || !Number.isSafeInteger(total) || total < 0)
    throw Error('数据源返回了无效行数');
  if (
    result.configVersion !== count.configVersion ||
    result.rows.length !== Math.min(25, Math.max(0, total - page * 25))
  )
    throw Error('数据源在读取期间变化，请重新同步');
  if (kind === 'products') requireProductSnapshot(result, month, configVersion);
  return {
    rows: result.rows,
    total,
    columns: config.queries[id].columns,
    page,
    configVersion: result.configVersion,
  };
}
function requireProductMonth(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw Error('产品统计期无效');
}
function productPeriod(targetMonth, adoptedMonth, configVersion) {
  requireProductMonth(targetMonth);
  if (adoptedMonth !== null) {
    if (
      typeof adoptedMonth !== 'string' ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(adoptedMonth) ||
      adoptedMonth > targetMonth
    )
      throw Error('产品清单返回了无效采用月份');
  }
  if (configVersion !== undefined) requireProductVersion(configVersion);
  return { targetMonth, adoptedMonth, configVersion };
}
function requireProductVersion(configVersion) {
  if (typeof configVersion !== 'string' || !configVersion.trim())
    throw Error('产品清单缺少查询配置版本，请重新同步');
}
function requireProductSnapshot(result, month, configVersion) {
  requireProductVersion(result.configVersion);
  if (configVersion !== undefined && result.configVersion !== configVersion)
    throw Error('产品清单查询配置在读取期间发生变化，请重新同步');
  if (
    result.rows.some(
      (row) => typeof row.stat_period !== 'string' || row.stat_period.slice(0, 7) !== month,
    )
  )
    throw Error('产品清单统计月份与采用产品统计期不一致，请重新同步');
}
export async function resolveProductPeriod(targetMonth, signal) {
  requireProductMonth(targetMonth);
  const { query } = client();
  const result = await query.read(
    'products.period',
    { month: targetMonth },
    {
      signal,
      requiredColumns: ['month'],
      priority: productSnapshotPriority,
    },
  );
  if (result.rows.length !== 1) throw Error('产品清单采用月份须返回唯一汇总行');
  requireProductVersion(result.configVersion);
  return productPeriod(targetMonth, result.rows[0].month, result.configVersion);
}
export async function readProducts(targetMonth, signal) {
  return readProductSnapshot(await resolveProductPeriod(targetMonth, signal), signal);
}
export async function readProductSnapshot(period, signal) {
  period = productPeriod(period.targetMonth, period.adoptedMonth, period.configVersion);
  const { config, query } = client();
  const month = period.adoptedMonth;
  if (month === null) return { rows: [], raw: [], period, metadata: period };
  const result = await readRelationSource(
    config,
    query,
    'products',
    month,
    signal,
    productSnapshotPriority,
  );
  requireProductSnapshot(result, month, period.configVersion);
  period = productPeriod(period.targetMonth, month, result.configVersion);
  const excludedCodes = [
    ...new Set(
      result.rows
        .filter(excludedCategory)
        .map((row) => row.material_code)
        .filter(Boolean),
    ),
  ];
  const raw = result.rows.filter((row) => !excludedCategory(row));
  return {
    rows: productRows(raw),
    raw,
    period,
    metadata: excludedCodes.length ? { ...period, excludedCodes } : period,
  };
}
export async function readProductPrices(signal) {
  try {
    const { config, query } = client();
    const definition = config.queries['products.prices'];
    const source = await query.readAll(
      'products.prices',
      { page_size: 5000, offset: 0 },
      {
        signal,
        keyFields: definition.grain,
        requiredColumns: definition.columns,
        maxRows: 100000,
        priority: -1,
        atomicPages: Boolean(config.queries[definition.pagination?.atomicQuery]),
      },
    );
    return {
      status: 'ready',
      sourceTable: 'agents_scm_cust_jxc_ai_daliy_d',
      configVersion: source.configVersion,
      rows: source.rows.map((row) => ({
        产品编码: text(row.material_code),
        未税到岸单价: sourceDecimal(row.cif_price),
      })),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {
      status: 'failed',
      sourceTable: 'agents_scm_cust_jxc_ai_daliy_d',
      rows: [],
      error: error.message,
    };
  }
}
export async function readCapacityAnnual(months, signal) {
  const { config, query } = client();
  const definition = config.queries['annual.capacity.detail'];
  const scope = { months: [...new Set(months.flatMap(sourceMonthValues))] };
  const count = async () => {
    const result = await query.read('annual.count', scope, { signal, requiredColumns: ['total'] });
    const raw = result.rows[0]?.total;
    if (
      result.rows.length !== 1 ||
      !/^(0|[1-9]\d*)$/.test(String(raw)) ||
      !Number.isSafeInteger(Number(raw))
    )
      throw Error('年度全源计数必须是唯一非负整数');
    if (Number(raw) > 100000) throw Error('完整计算范围超过上限，请缩小业务范围');
    return { total: Number(raw), configVersion: result.configVersion };
  };
  const before = await count();
  const atomic = Boolean(config.queries[definition.pagination?.atomicQuery]);
  const readPages = (pageSize, atomicPages) =>
    query.readAll(
      'annual.capacity.detail',
      { ...scope, page_size: pageSize, offset: 0 },
      {
        signal,
        atomicPages,
        keyFields: definition.grain,
        requiredColumns: definition.columns,
        maxRows: 100000,
      },
    );
  const readComplete = (pageSize) =>
    readPages(pageSize, atomic).catch((error) => {
      if (signal?.aborted || !atomic || error.code !== 'INVALID_COUNT') throw error;
      return readPages(pageSize, false);
    });
  const result = await readComplete(definition.parameterSpec.gea_p98.maximum).catch((error) => {
    if (signal?.aborted || !exceedsReadSizeLimit(error)) throw error;
    return readComplete(5000);
  });
  const after = await count();
  if (before.configVersion !== result.configVersion || before.configVersion !== after.configVersion)
    throw Error('年度查询配置在读取期间发生变化，请重新读取');
  if (before.total !== after.total || result.rows.length > before.total)
    throw Error('读取期间年度源计数变化，请重新查询');
  const projected = capacityAnnualRows(result.rows, months);
  projected.excludedRows += before.total - result.rows.length;
  return projected;
}
export function capacityAnnualRows(source, months) {
  const groups = new Map();
  const unmapped = [];
  let excludedRows = 0;
  for (const row of source) {
    const month = normalizedMonth(row.stat_month);
    const base = text(row.belong_base).trim(),
      code = text(row.material_code).trim();
    if (!code) {
      excludedRows++;
      continue;
    }
    if (!month || !base || !months.includes(month)) {
      unmapped.push({
        month,
        code,
        reason: !month || !months.includes(month) ? 'stat_month未匹配本财年' : 'belong_base为空',
      });
      continue;
    }
    const key = JSON.stringify([month, base, code]);
    const group = groups.get(key) ?? [];
    group.push({
      month,
      base,
      code,
      ...(typeof row.sub_category === 'string' && row.sub_category.trim()
        ? { category: row.sub_category.trim() }
        : {}),
      ...((typeof row.product_item === 'string' && row.product_item.trim()) ||
      Number.isSafeInteger(row.product_item)
        ? { group: String(row.product_item).trim() }
        : {}),
      ...(typeof row.product_item_name === 'string' && row.product_item_name.trim()
        ? { series: row.product_item_name.trim() }
        : {}),
      quantity: row.demand_qty === null ? null : number(row.demand_qty),
    });
    groups.set(key, group);
  }
  return {
    excludedRows,
    unmapped,
    rows: [...groups.values()].map((rows) => {
      const row = {
        ...rows[0],
        quantity: new Set(rows.map((row) => row.quantity)).size === 1 ? rows[0].quantity : null,
      };
      for (const field of ['category', 'group', 'series'])
        if (new Set(rows.map((item) => item[field])).size > 1) delete row[field];
      return row;
    }),
  };
}
export async function readAnnualDetails(months, base, signal) {
  const { config, query } = client();
  const definition = config.queries['annual.export'];
  const result = await query.readAll(
    'annual.export',
    { months: [...new Set(months.flatMap(sourceMonthValues))], base, page_size: 5000, offset: 0 },
    { signal, keyFields: definition.grain, requiredColumns: definition.columns, maxRows: 100000 },
  );
  return result.rows;
}
