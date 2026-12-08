import { createAgentQueries, type ConfiguredExecution } from './agent-query';
import { unpackAtomicPage } from './atomic-page';
import { businessDay } from './business-day';
import { readConfiguredFacts } from './configured-facts';
import { resolveFcDataSnapshot } from './fc-data-day';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';

type Row = Record<string, unknown>;
type DashboardInput = {
  section: string;
  asOf: string;
  warehouse: string;
  cycleDays: number;
  page: number;
  pageSize: number;
  search: string;
  filter: string;
  orderNo?: string;
  customerCode?: string;
};

const fallback = (message: string) => ({ rows: [], total: 0, summary: null, message });
const rowsOnly = (result: { rows: Row[]; total: number }) => ({
  rows: result.rows,
  total: result.total,
});

export async function readSalesPlanDashboard(
  fallbackConfig: AgentSqlConfig,
  input: DashboardInput,
  options: { signal: AbortSignal; execute: ConfiguredExecution; freshAfter?: number },
) {
  const config = agentSqlConfig(fallbackConfig);
  if (config.agentId !== 'inventory-fc') throw Error('分仓取数配置不可用');
  const { asOf, section, warehouse, cycleDays, page, pageSize, search, filter } = input;
  const today = businessDay();
  const client = createAgentQueries(config, options.execute, { freshAfter: options.freshAfter });
  if (section === 'warehouses') {
    const { rows } = await client.readAll(
      'branch-warehouse.directory',
      { as_of: asOf, page_size: 200, offset: 0 },
      { signal: options.signal, keyFields: ['warehouse_code'], singlePageFirst: true },
    );
    return { rows, total: rows.length };
  }
  const filters: Record<string, string> = { warehouse_code: warehouse };
  const facts = async (
    viewId: string,
    params: Parameters<typeof readConfiguredFacts>[2],
    mode: 'summary' | 'detail',
  ) => {
    const result = await readConfiguredFacts(config, viewId, params, {
      ...options,
      summaryOnly: mode === 'summary',
      detailsOnly: mode === 'detail',
    });
    return {
      rows: result.rows as Row[],
      total: result.total as number | null,
      summary: result.summary ?? null,
      tableSummary: result.tableSummary ?? null,
      snapshotDate: result.snapshotDate ?? null,
      period: result.period ?? null,
      configVersion: result.configVersion,
      message: result.message,
    };
  };
  const params = { asOf, cycleDays, page, pageSize, filters };
  const read = async (queryId: string, values: Row) =>
    client.read(queryId, values, { signal: options.signal });
  const readAtomic = async (queryId: string, values: Row) => {
    const result = await read(queryId, {
      warehouse_code: warehouse,
      page_size: pageSize,
      offset: (page - 1) * pageSize,
      ...values,
    });
    return rowsOnly(unpackAtomicPage(result, page, pageSize));
  };
  if (section === 'operations' || section === 'prior-operations') {
    const [year, month] = asOf.split('-');
    const date = new Date(
      Date.UTC(Number(year) - Number(section === 'prior-operations'), Number(month) - 1, 1),
    );
    const start = date.toISOString().slice(0, 7).replace('-', '');
    date.setUTCMonth(date.getUTCMonth() + 1);
    const result = await read('branch-operations.summary', {
      start,
      end_exclusive: date.toISOString().slice(0, 7).replace('-', ''),
      warehouse_id_mode: 'equal',
      warehouse_id: warehouse,
      page_size: 10,
      offset: 0,
    });
    return { summary: result.rows[0] ?? null };
  }
  if (section === 'orders' || section === 'branch-stock' || section === 'warehouse-outbound')
    return facts(section, params, 'summary');
  if (
    section === 'stock-plan' ||
    section === 'replenishment' ||
    section === 'turnover-categories'
  ) {
    const day =
      asOf === today ? (await resolveFcDataSnapshot(config, asOf, options)).businessDate : asOf;
    if (section === 'stock-plan')
      return facts('replenishment', { ...params, asOf: day }, 'summary');
    if (section === 'turnover-categories') {
      const rows = await Promise.all(
        ['汤圆', '饺子', '面点'].map(async (category) => {
          const { summary } = await facts(
            'replenishment',
            {
              ...params,
              asOf: day,
              filters: { ...filters, category },
            },
            'summary',
          );
          return {
            category,
            review: summary?.historical_turnover_days ?? null,
            forecast: summary?.forecast_turnover_days ?? null,
            targetInventory: summary?.target_turn_qty ?? null,
            targetDaily: summary?.target_turn_daily ?? null,
          };
        }),
      );
      return { rows, total: rows.length };
    }
    if (search) filters.search = search;
    if (filter === 'shortage') filters.list_mode = 'urgent';
    return facts('replenishment', { ...params, asOf: day }, 'detail');
  }
  if (section === 'plan') return facts('plan', { ...params, page: 1, pageSize: 10 }, 'detail');
  if (section === 'age') {
    if (search) filters.search = search;
    if (filter === 'aging') filters.age_filter = '90+';
    if (filter === 'overstock') filters.risk = '滞库';
    return facts('inventory', params, 'detail');
  }
  if (section === 'age-batches')
    return readAtomic('branch-batches.page', { sku: input.orderNo, stat_date: asOf });
  if (section === 'month-shortage' || section === 'month-shortage-sku') {
    const batchSize = 200;
    const first = await facts('orders', { ...params, page: 1, pageSize: batchSize }, 'detail');
    const count = first.total ?? 0;
    if (count > 20000) throw Error('当月订单超出排名统计上限，请缩小范围。');
    const bySku = section === 'month-shortage-sku';
    const groups = new Map<string, { code: string; name: unknown; shortage: number }>();
    const collect = (rows: Row[]) => {
      for (const row of rows) {
        const code = bySku ? row.sku : row.from_order;
        const qty = row.shortage == null || row.shortage === '' ? NaN : Number(row.shortage);
        if (!Number.isFinite(qty) || qty < 0 || Number(row.invalid) > 0)
          throw Error('当月订单存在缺货量不完整的记录，排名暂不可用。');
        if (qty === 0) continue;
        if (typeof code !== 'string' || !code) throw Error('当月缺货记录缺少归属编码。');
        const entry = groups.get(code);
        if (entry) entry.shortage += qty;
        else
          groups.set(code, {
            code,
            name: bySku ? row.material_name : row.customer_name,
            shortage: qty,
          });
      }
    };
    collect(first.rows);
    for (let next = 2; next <= Math.ceil(count / batchSize); next++) {
      const part = await facts('orders', { ...params, page: next, pageSize: batchSize }, 'detail');
      if (
        part.total !== count ||
        part.configVersion !== first.configVersion ||
        part.rows.length !== Math.min(batchSize, count - (next - 1) * batchSize)
      )
        throw Error('订单来源在排名读取期间发生变化，请刷新。');
      collect(part.rows);
    }
    const result = [...groups.values()]
      .sort((a, b) => b.shortage - a.shortage || a.code.localeCompare(b.code))
      .slice(0, bySku ? 20 : 10)
      .filter(
        (row) =>
          !search || `${row.code} ${row.name ?? ''}`.toLowerCase().includes(search.toLowerCase()),
      );
    return {
      rows: result.slice((page - 1) * pageSize, page * pageSize),
      total: result.length,
      period: first.period,
    };
  }
  if (section === 'month-order-lines')
    return facts(
      'orders',
      { ...params, filters: { ...filters, ...(search ? { search } : {}) } },
      'detail',
    );
  if (asOf !== today) return fallback('当前订单仅提供实时快照，请切换到今天查看。');
  if (section === 'current-lines')
    return readAtomic('branch-current-orders.lines', {
      order_no: input.orderNo,
      customer_code: input.customerCode,
    });
  if (section === 'current-orders') {
    const result = await read('branch-current-orders.page', {
      warehouse_code: warehouse,
      customer_code: null,
      search_pattern: search ? '%' + search.replace(/[\\%_]/g, '\\$&') + '%' : null,
      warehouse_search_pattern: null,
      shortage_only: filter === 'current-shortage',
      page_size: pageSize,
      offset: (page - 1) * pageSize,
    });
    return {
      ...rowsOnly(unpackAtomicPage(result, page, pageSize)),
      summary: result.rows[0] ?? null,
    };
  }
  throw Error('未知销售计划工作台查询');
}
