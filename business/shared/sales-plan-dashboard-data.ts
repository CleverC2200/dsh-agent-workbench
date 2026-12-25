import { createAgentQueries, type ConfiguredExecution } from './agent-query';
import { unpackAtomicPage } from './atomic-page';
import { businessDay } from './business-day';
import { readConfiguredFacts } from './configured-facts';
import type { DailySummarySnapshot } from './daily-summary';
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
  ageBand?: string;
  category?: string;
  ageRisk?: string;
  neededOnly?: boolean;
  businessOnly?: boolean;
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
    if (asOf === today && config.queries['sales-plan.warehouse-directory']) {
      const { rows } = await client.read(
        'sales-plan.warehouse-directory',
        { as_of: asOf, page_size: 200 },
        { signal: options.signal, requiredColumns: ['warehouse_code', 'warehouse_name', 'base'] },
      );
      if (rows.length > 0 && rows.length < 200) return { rows, total: rows.length };
    }
    const { rows } = await client.readAll(
      'branch-warehouse.directory',
      { as_of: asOf, page_size: 200, offset: 0 },
      { signal: options.signal, keyFields: ['warehouse_code'], singlePageFirst: true },
    );
    return { rows, total: rows.length };
  }
  const filters: Record<string, string> = { warehouse_code: warehouse };
  const priority =
    section === 'warehouse-outbound'
      ? 60
      : section === 'stock-plan'
        ? 45
        : section === 'urgent-overview'
          ? -10
          : undefined;
  const facts = async (
    viewId: string,
    params: Parameters<typeof readConfiguredFacts>[2],
    mode: 'summary' | 'detail',
    fcStockSnapshot?: DailySummarySnapshot,
  ) => {
    const result = await readConfiguredFacts(config, viewId, params, {
      ...options,
      summaryOnly: mode === 'summary',
      detailsOnly: mode === 'detail',
      priority,
      fcStockSnapshot,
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
  const month = asOf.slice(0, 7).replace('-', '');
  const priorMonth = String(Number(asOf.slice(0, 4)) - 1).padStart(4, '0') + month.slice(4);
  const read = async (queryId: string, values: Row) =>
    client.read(queryId, values, { signal: options.signal });
  const readTotals = (queryId: string, values: Row, priority?: number) =>
    client.read(queryId, values, {
      signal: options.signal,
      priority,
      requiredColumns: config.queries[queryId].resultColumns,
    });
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
    if (section === 'operations' && config.queries['sales-plan.operations-comparison']) {
      const result = await readTotals('sales-plan.operations-comparison', {
        month,
        prior_month: priorMonth,
        warehouse_id: warehouse,
      });
      return {
        summary: result.rows.find((row: Row) => String(row.months) === month) ?? null,
        priorSummary: result.rows.find((row: Row) => String(row.months) === priorMonth) ?? null,
      };
    }
    const readMonth = async (start: string) => {
      const next = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(4)), 1));
      const result = await read('branch-operations.summary', {
        start,
        end_exclusive: next.toISOString().slice(0, 7).replace('-', ''),
        warehouse_id_mode: 'equal',
        warehouse_id: warehouse,
        page_size: 10,
        offset: 0,
      });
      return result.rows[0] ?? null;
    };
    if (section === 'prior-operations') return { summary: await readMonth(priorMonth) };
    const [summary, priorSummary] = await Promise.all([readMonth(month), readMonth(priorMonth)]);
    return { summary, priorSummary };
  }
  if (section === 'orders' || section === 'branch-stock' || section === 'warehouse-outbound')
    return facts(section, params, 'summary');
  if (
    section === 'stock-plan' ||
    section === 'replenishment' ||
    section === 'urgent-overview' ||
    section === 'turnover-categories'
  ) {
    const snapshot =
      asOf === today
        ? await client.snapshot({ branchPageDay: asOf, signal: options.signal })
        : undefined;
    const day = snapshot?.kind === 'ready' ? snapshot.businessDate : asOf;
    if (section === 'stock-plan')
      return facts('replenishment', { ...params, asOf: day }, 'summary', snapshot);
    if (section === 'turnover-categories') {
      const result = await readConfiguredFacts(
        config,
        'replenishment',
        { ...params, asOf: day },
        { ...options, turnoverCategories: true, fcStockSnapshot: snapshot },
      );
      const rows = result.rows.map((row: Row) => ({
        category: row.category,
        review: row.historical_turnover_days,
        forecast: row.forecast_turnover_days,
        targetInventory: row.target_turn_qty,
        targetDaily: row.target_turn_daily,
      }));
      return { rows, total: rows.length };
    }
    if (search) filters.search = search;
    if (section === 'replenishment') {
      filters.sort_field = 'recommended_qty';
      filters.sort_direction = 'desc';
    }
    if (section === 'urgent-overview' || filter === 'shortage') filters.list_mode = 'urgent';
    return facts(
      'replenishment',
      {
        ...params,
        asOf: day,
        ...(input.neededOnly || input.businessOnly
          ? {
              replenishment: {
                neededOnly: !!input.neededOnly,
                businessOnly: !!input.businessOnly,
                positiveActualKeys: [],
              },
            }
          : {}),
      },
      'detail',
      snapshot,
    );
  }
  if (section === 'plan') {
    if (asOf === today && config.queries['sales-plan.monthly-overview']) {
      const end = new Date(asOf + 'T00:00:00Z');
      end.setUTCDate(end.getUTCDate() + 1);
      const result = await client.read(
        'sales-plan.monthly-overview',
        {
          warehouse_id: warehouse,
          month,
          prior_month: priorMonth,
          plan_month: asOf.slice(0, 7) + '-01',
          as_of: asOf,
          end_exclusive: end.toISOString().slice(0, 10),
        },
        { signal: options.signal, priority: 55 },
      );
      const row: Row | undefined = result.rows[0];
      const tableSummary =
        row &&
        Object.hasOwn(row, 'period_current_out') &&
        Object.hasOwn(row, 'period_current_transfer')
          ? {
              plan_row_count: row.plan_row_count ?? null,
              period_current_out: row.period_current_out,
              period_current_transfer: row.period_current_transfer,
            }
          : null;
      const operationsFields = config.queries['sales-plan.operations-comparison'].resultColumns;
      return {
        tableSummary,
        ...(row &&
        Number(row.movement_batch_ready) === 1 &&
        ['movement_row_count', 'incoming_qty', 'outgoing_qty'].every((field) =>
          Object.hasOwn(row, field),
        )
          ? {
              movementSummary:
                Number(row.movement_row_count) > 0
                  ? { incoming_qty: row.incoming_qty, outgoing_qty: row.outgoing_qty }
                  : null,
            }
          : {}),
        ...(row && operationsFields.every((field: string) => Object.hasOwn(row, field))
          ? {
              summary: result.rows.find((item: Row) => String(item.months) === month) ?? null,
              priorSummary:
                result.rows.find((item: Row) => String(item.months) === priorMonth) ?? null,
            }
          : {}),
        ...(row && !tableSummary ? { message: '当前权限未返回完整的月度计划指标' } : {}),
      };
    }
    if (!config.queries['sales-plan.monthly-plan'])
      return facts('plan', { ...params, page: 1, pageSize: 10 }, 'detail');
    const result = await readTotals(
      'sales-plan.monthly-plan',
      { warehouse_code: warehouse, month: asOf.slice(0, 7) + '-01' },
      55,
    );
    return { tableSummary: result.rows[0] ?? null };
  }
  if (section === 'stock-overview') {
    if (asOf === today && cycleDays === 7 && config.queries['sales-plan.inventory-cards']) {
      const result = await client.read(
        'sales-plan.inventory-cards',
        { as_of: asOf, warehouse_code: warehouse },
        { signal: options.signal, priority: 70 },
      );
      const row: Row | undefined = result.rows[0];
      if (typeof row?.snapshot_date === 'string') {
        const complete = config.queries['sales-plan.inventory-cards'].resultColumns.every(
          (field: string) => Object.hasOwn(row, field),
        );
        const summary = complete ? row : { ...row, turnover_row_count: null };
        return { summary, snapshotDate: row.snapshot_date };
      }
    }
    if (config.queries['sales-plan.stock-overview']) {
      const result = await read('sales-plan.stock-overview', {
        as_of: asOf,
        warehouse_code: warehouse,
      });
      const row = result.rows[0];
      if (typeof row?.snapshot_date === 'string')
        return { summary: row, snapshotDate: row.snapshot_date };
    }
    const [stock, risk] = await Promise.all([
      facts('branch-stock', params, 'summary'),
      Promise.allSettled([
        facts('inventory', { ...params, filters: { ...filters, age_filter: '90+' } }, 'detail'),
        facts('inventory', { ...params, filters: { ...filters, risk: '滞库' } }, 'detail'),
      ]),
    ]);
    options.signal.throwIfAborted();
    const [aging, overstock] = risk;
    if (
      aging.status !== 'fulfilled' ||
      overstock.status !== 'fulfilled' ||
      stock.snapshotDate !== aging.value.snapshotDate ||
      stock.snapshotDate !== overstock.value.snapshotDate
    )
      return { ...stock, message: '所选库存快照的货龄风险数据暂不可用' };
    return {
      snapshotDate: stock.snapshotDate,
      summary: {
        ...stock.summary,
        aging_count: aging.value.total,
        aging_qty: aging.value.tableSummary?.age90_plus ?? null,
        overstock_count: overstock.value.total,
        overstock_qty: overstock.value.tableSummary?.total_qty ?? null,
      },
    };
  }
  if (section === 'age') {
    if (search) filters.search = search;
    if (input.ageBand) filters.age_filter = input.ageBand;
    if (input.ageRisk) filters.risk = input.ageRisk;
    if (input.category) filters.category = input.category;
    if (filter === 'aging') filters.age_filter = '90+';
    if (filter === 'overstock') filters.risk = '滞库';
    return facts('inventory', params, 'detail');
  }
  if (section === 'age-batches')
    return readAtomic('branch-batches.page', {
      sku: input.orderNo,
      stat_date: asOf.replaceAll('-', ''),
    });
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
    if (!search && !filter && page === 1 && config.queries['sales-plan.fulfillment']) {
      const result = await read('sales-plan.fulfillment', {
        as_of: asOf,
        warehouse_code: warehouse,
        page_size: pageSize,
        offset: 0,
      });
      const row: Row | undefined = result.rows[0];
      if (row) {
        const periodFields = [
          'period_order_row_count',
          'fulfillment_shipped_quantity',
          'fulfillment_order_quantity',
          'fulfillment_rate',
        ];
        return {
          ...rowsOnly(unpackAtomicPage(result, page, pageSize)),
          summary: row,
          ...(periodFields.every((field) => Object.hasOwn(row, field))
            ? {
                periodOrderSummary: Number(row.period_order_row_count) > 0 ? row : null,
                period: { start: asOf.slice(0, 7) + '-01', end: asOf },
              }
            : {}),
        };
      }
    }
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
