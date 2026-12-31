import { historyFiscalMonths, categoryHistoryMonths } from './category-history-periods.js';
import { sourceDimensions } from './source-projections.js';
import { createMpsQueryClient } from './mps-read.js';
import { annualRows, normalizedMonth, sourceMonthValues } from './master-data.js';
import { exceedsReadSizeLimit } from './read-size-limit.js';

const text = (value) => {
  if (value === null) return '';
  if (typeof value !== 'string') throw Error('新来源返回了无效文本字段');
  return value;
};
const decimal = (value) => {
  if (value === null) return '';
  if (
    !['string', 'number'].includes(typeof value) ||
    (typeof value === 'string' && !/^-?\d+(\.\d+)?$/.test(value)) ||
    !Number.isFinite(Number(value)) ||
    (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER)
  )
    throw Error('新来源返回了无效数值');
  return value;
};
function dimensionRate(value) {
  const match = typeof value === 'string' && /^(-?)(\d)(?:\.(\d+))?[Ee]-(\d{1,2})$/.exec(value);
  if (!match) return decimal(value);
  const [, sign, digit, fraction = '', exponent] = match;
  const places = Number(exponent);
  if (places < 1 || places + fraction.length > 12) throw Error('占比来源返回了无效数值');
  return sign + '0.' + '0'.repeat(places - 1) + digit + fraction;
}
const quantity = (value) => {
  const parsed = decimal(value);
  if (parsed === '') return '';
  if (Math.abs(Number(parsed)) > Number.MAX_SAFE_INTEGER) throw Error('预测数量超出可靠计算范围');
  const canonical = (value) =>
    String(value)
      .replace(/^(-?)0+(?=\d)/, '$1')
      .replace(/(\.\d*?)0+$/, '$1')
      .replace(/\.$/, '')
      .replace(/^-?0$/, '0');
  if (typeof parsed === 'string' && canonical(Number(parsed)) !== canonical(parsed))
    throw Error('预测数量超出可靠计算精度');
  return Number(parsed);
};
const sourceCount = (row) => {
  const count = Number(row.source_rows);
  if (!Number.isSafeInteger(count) || count < 1) throw Error('缺少来源记录计数');
  return count;
};
const monthOffset = (month, offset) => {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
};
const countsBy = (rows, key) => {
  const counts = new Map();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + sourceCount(row));
  return counts;
};
export function hasSourceCalculation(kind) {
  const config = document.getElementById('agent-sql-config');
  return !!config && Boolean(JSON.parse(config.textContent).queries[kind + '.calculation.detail']);
}

const tableMonth = (value) => {
  const source = text(value);
  const compact = /^(\d{4})(0[1-9]|1[0-2])$/.exec(source);
  const slash = /^(\d{4})\/(0?[1-9]|1[0-2])(?:\/0?1)?$/.exec(source);
  return (
    normalizedMonth(source) ??
    (compact
      ? `${compact[1]}-${compact[2]}`
      : slash
        ? `${slash[1]}-${slash[2].padStart(2, '0')}`
        : null)
  );
};
export function sourceTableParameters(kind, month, requestedHistoryMonths) {
  const months = sourceMonthValues(month);
  if (kind === 'category-history')
    return {
      months: (requestedHistoryMonths ?? categoryHistoryMonths(month)).map((period) =>
        period.replace('-', ''),
      ),
    };
  if (kind === 'annual-pool') return {};
  if (kind === 'annual-pool.calculation')
    return {
      months: Array.from({ length: 9 }, (_, index) =>
        sourceMonthValues(monthOffset(month, index - 5)),
      ).flat(),
    };
  if (kind === 'festival-history')
    return {
      months: Array.from({ length: 8 }, (_, index) =>
        monthOffset(month, index - 4).replace('-', ''),
      ),
    };
  if (kind === 'forecast')
    return {
      months: [
        ...months,
        `${month.slice(0, 4)}/${Number(month.slice(5))}`,
        `${month.slice(0, 4)}/${Number(month.slice(5))}/1`,
        month.replace('-', ''),
      ],
    };
  if (kind === 'history-rate')
    return { fiscal_year: historyFiscalMonths(monthOffset(month, -12))[0].slice(2, 4) + '财年' };
  if (kind === 'plan-rate')
    return {
      months: [month.replace('-', '')],
    };
  if (kind === 'delivery') return { months: [...months, month.replace('-', '')] };
  throw Error('未知月主计划来源');
}
export function forecastRows(rows, month) {
  sourceMonthValues(month);
  const key = (row) =>
    JSON.stringify([tableMonth(row.stat_month), row.belong_base, row.material_code]);
  const counts = new Map();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return rows.flatMap((row) => {
    if (tableMonth(row.stat_month) !== month) throw Error('预测来源批次与请求月份不一致');
    const base = text(row.belong_base),
      code = text(row.material_code);
    const count = counts.get(key(row));
    const issue =
      !base.trim() || !code.trim()
        ? '缺基地或物料编码'
        : count > 1
          ? '同批次基地物料汇总重复，未合计'
          : '';
    const current = quantity(row.current_month_forecast_qty),
      next = quantity(row.next_month_forecast_qty);
    return [current, next].map((value, offset) => ({
      月份: monthOffset(month, offset),
      基地: base,
      产品编码: code,
      产品名称: text(row.material_name),
      大类: '',
      系列: '',
      物料组: '',
      物料组名称: '',
      数量: issue ? '' : value,
      预测批次: month,
      源批次月份: text(row.stat_month),
      源当月预测数量: decimal(row.current_month_forecast_qty),
      源下一月预测数量: decimal(row.next_month_forecast_qty),
      源记录数: sourceCount(row),
      缺项原因: issue || (value === '' ? '预测数量缺失' : ''),
    }));
  });
}
export function forecastDimensions(rows, products) {
  return sourceDimensions(rows, products);
}
export const deliveryColumns = {
  dimension_type: '维度类型',
  stat_month: '源月份',
  belong_base: '基地',
  dimension_value: '维度值',
  product_name: '产品名称',
  dimension_act_dl_qty: '月发货数量',
  fiscal_year: '财年',
  national_dimension_fiscal_act_dl_qty: '全国维度财年发货数量',
  dimension_act_dl_qty_rate: '月发货占财年比例',
  last_year_stat_month: '上年同期月份',
  last_year_dimension_act_dl_qty: '上年同期发货数量',
  year_on_year_act_dl_qty: '同比数量差额',
  year_on_year_rate: '同比增长率',
  last_month_stat_month: '上月月份',
  last_month_dimension_act_dl_qty: '上月发货数量',
  month_on_month_act_dl_qty: '环比数量差额',
  month_on_month_rate: '环比增长率',
};

const deliveryText = new Set([
  'dimension_type',
  'stat_month',
  'belong_base',
  'dimension_value',
  'product_name',
  'fiscal_year',
  'last_year_stat_month',
  'last_month_stat_month',
]);
export function deliveryRows(rows, month) {
  sourceMonthValues(month);
  const key = (row) =>
    JSON.stringify([
      row.dimension_type,
      tableMonth(row.stat_month),
      row.belong_base,
      row.dimension_value,
    ]);
  const counts = countsBy(rows, key);
  return rows.map((row) => {
    if (tableMonth(row.stat_month) !== month) throw Error('发货指标来源月份与请求不一致');
    const complete = [row.dimension_type, row.belong_base, row.dimension_value].every(
      (value) => typeof value === 'string' && value.trim(),
    );
    return {
      月份: month,
      ...Object.fromEntries(
        Object.entries(deliveryColumns).map(([field, name]) => [
          name,
          deliveryText.has(field) ? text(row[field]) : decimal(row[field]),
        ]),
      ),
      源记录数: sourceCount(row),
      粒度状态: !complete
        ? '关键维度缺失'
        : counts.get(key(row)) > 1
          ? '业务键重复，仅保留源值'
          : '唯一',
    };
  });
}
export const planRateColumns = {
  dimension_type: '维度类型',
  stat_month: '源月份',
  belong_base: '基地',
  category_name: '大类',
  material_group_name: '物料组名称',
  material_code: '产品编码',
  product_name: '产品名称',
  dimension_allnum: '当前维度计划量',
  parent_allnum: '父级计划量',
  dimension_rate: '计划占比',
};
export function planRateRows(rows, month) {
  const months = [month, monthOffset(month, 1), monthOffset(month, 2)];
  return rows.map((row) => {
    const period = tableMonth(row.stat_month);
    if (!months.includes(period)) throw Error('计划占比来源月份与请求不一致');
    return {
      月份: period,
      ...Object.fromEntries(
        Object.entries(planRateColumns).map(([field, name]) => [
          name,
          field === 'dimension_rate'
            ? dimensionRate(row[field])
            : ['dimension_allnum', 'parent_allnum'].includes(field)
              ? decimal(row[field])
              : text(row[field]),
        ]),
      ),
    };
  });
}
export function createCategoryHistoryReader(signal, priority) {
  const owners = new Map();
  const projected = hasSourceCalculation('category-history');
  return async (period, months) => {
    const read = (requested) =>
      readSourceTable('category-history', period, signal, requested, priority);
    if (!projected) return read(months);
    const pending = months.filter((month) => !owners.has(month));
    if (pending.length) {
      const request = read(pending).then(({ rows, metadata }) => {
        const groups = Map.groupBy(rows, (row) => row.月份);
        if ([...groups.keys()].some((month) => !pending.includes(month)))
          throw Error('历史来源月份与请求不一致');
        return { groups, metadata };
      });
      for (const month of pending) owners.set(month, request);
    }
    const sources = [...new Set(months.map((month) => owners.get(month)))];
    let parts;
    try {
      parts = await Promise.all(sources);
    } catch (error) {
      signal?.throwIfAborted();
      if (sources.length === 1 && pending.length === months.length) throw error;
      return read(months);
    }
    const metadata = parts[0].metadata;
    if (parts.some((part) => part.metadata.configVersion !== metadata.configVersion))
      throw Error('历史窗口配置发生变化，请重新同步');
    const rows = months.flatMap(
      (month) => parts.find((part) => part.groups.has(month))?.groups.get(month) ?? [],
    );
    if (rows.length > 100000) throw Error('历史窗口计算范围超过上限');
    return { rows, metadata: { ...metadata, period, requestedMonths: months, total: rows.length } };
  };
}

export async function readSourceTable(
  kind,
  month,
  signal,
  requestedHistoryMonths,
  priority,
  { full = false } = {},
) {
  const element = document.getElementById('agent-sql-config');
  if (!element) throw Error('月主计划数据源尚未装载');
  const config = JSON.parse(element.textContent);
  const client = createMpsQueryClient(config);
  const useCalculation =
    !full &&
    ['annual-pool', 'category-history'].includes(kind) &&
    Boolean(config.queries[kind + '.calculation.detail']);
  const queryKind = useCalculation ? kind + '.calculation' : kind;
  const parameters = sourceTableParameters(
    kind === 'annual-pool' ? queryKind : kind,
    month,
    requestedHistoryMonths,
  );
  const definition = config.queries[queryKind + '.detail'];
  const readPages = (pageSize, atomicPages) =>
    client.readAll(
      queryKind + '.detail',
      { ...parameters, page_size: pageSize, offset: 0 },
      {
        signal,
        keyFields: definition.grain,
        requiredColumns: definition.columns,
        maxRows: 100000,
        priority,
        atomicPages,
        singlePageFirst: ['plan-rate', 'forecast', 'history-rate'].includes(kind),
      },
    );
  const readComplete = async (pageSize) => {
    try {
      return await readPages(pageSize, Boolean(config.queries[definition.pagination?.atomicQuery]));
    } catch (error) {
      if (!signal?.aborted && definition.pagination?.atomicQuery && error.code === 'INVALID_COUNT')
        return readPages(pageSize, false);
      throw error;
    }
  };
  const pageSizes = useCalculation
    ? [20000, 10000, 5000]
    : kind === 'history-rate'
      ? [10000, 5000]
      : [5000];
  let result;
  for (const pageSize of pageSizes) {
    try {
      result = await readComplete(pageSize);
      break;
    } catch (error) {
      if (signal?.aborted || pageSize === pageSizes.at(-1) || !exceedsReadSizeLimit(error))
        throw error;
    }
  }
  return {
    rows:
      kind === 'forecast'
        ? forecastRows(result.rows, month)
        : kind === 'festival-history'
          ? result.rows.map((row) => ({
              ...row,
              metrics: deliveryRows([{ ...row, source_rows: 1 }], tableMonth(row.stat_month))[0],
            }))
          : kind === 'annual-pool'
            ? annualRows(result.rows)
            : kind === 'category-history'
              ? useCalculation
                ? result.rows.map(categoryHistoryCalculationRow)
                : result.rows.map((row) => ({
                    ...deliveryRows([row], tableMonth(row.stat_month))[0],
                    基地维度财年发货数量: decimal(row.base_fiscal_act_dl_qty ?? null),
                    基地财年源月份数: decimal(row.base_fiscal_month_count ?? null),
                    基地财年有效月份数: decimal(row.base_fiscal_quantity_month_count ?? null),
                  }))
              : kind === 'history-rate'
                ? result.rows.map((row) => {
                    if (row.fiscal_year !== parameters.fiscal_year)
                      throw Error('历史占比来源财年与请求不一致');
                    return {
                      月份: month,
                      维度类型: text(row.dimension_type),
                      大类: text(row.category_name),
                      物料组名称: text(row.material_group_name),
                      基地: text(row.belong_base),
                      产品编码: text(row.material_code),
                      历史占比: dimensionRate(row.dimension_rate),
                      产品名称: text(row.product_name),
                      数量: decimal(row.dimension_act_dl_qty),
                      父级数量: decimal(row.parent_act_dl_qty),
                    };
                  })
                : kind === 'plan-rate'
                  ? planRateRows(result.rows, month)
                  : deliveryRows(result.rows, month),
    metadata: {
      period: month,
      ...(useCalculation ? { projection: 'calculation' } : {}),
      ...(kind === 'category-history'
        ? { requestedMonths: parameters.months.map(tableMonth) }
        : {}),
      source:
        kind === 'forecast'
          ? 'agents_scm_sales_forecast_mi'
          : kind === 'annual-pool'
            ? 'agents_dim_demand_annual_mi'
            : kind === 'history-rate'
              ? 'agents_scm_dimension_rate_mi'
              : kind === 'plan-rate'
                ? 'agents_scm_dimension_plan_rate_mi'
                : kind === 'festival-history'
                  ? 'agents_scm_base_festival_mi'
                  : 'agents_scm_base_dimension_delivery_mi',
      total: result.rows.length,
      configVersion: result.configVersion,
      units: kind === 'forecast' ? '件' : 'unconfirmed',
    },
  };
}

function categoryHistoryCalculationRow(row) {
  const month = tableMonth(row.stat_month);
  if (!month) throw Error('历史来源月份无法识别');
  const base = text(row.belong_base);
  const code = text(row.dimension_value);
  return {
    月份: month,
    基地: base,
    维度类型: '基地+产品',
    维度值: code,
    财年: text(row.fiscal_year),
    月发货数量: decimal(row.dimension_act_dl_qty),
    全国维度财年发货数量: decimal(row.national_dimension_fiscal_act_dl_qty),
    源记录数: 1,
    粒度状态: base.trim() && code.trim() ? '唯一' : '关键维度缺失',
  };
}
