import { categoryTreeReader, treeRatio, type TreeRow } from './qll-category-tree';
export { readBaseInventoryMetrics } from './base-inventory-metrics';
export { readSalesPlanDashboard } from './sales-plan-dashboard-data';
import { fcCycleParameters, type FcCycleRule } from './fc-cycle-rules';
import { unpackAtomicPage } from './atomic-page';
import { configuredQueryFreshAfter, configuredQueryIdentity } from './query-cache';
import { inventoryCacheTtl } from './inventory-cache-policy';
import { requireColumns } from './configured-query-client.mjs';
import { createAgentQueries } from './agent-query';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';
import { readConfiguredTargetScope } from './configured-target-scope';
import type { ConfiguredExecution } from './agent-query';
import { qllPublishedDate } from './qll-published-date';
import type { DailySummarySnapshot } from './daily-summary';

export async function readBaseCurrentShortage(
  config: AgentSqlConfig,
  id: string,
  values: Record<string, unknown>,
  options: { signal: AbortSignal; execute: ConfiguredExecution },
) {
  const allowed = ['summary', 'locations', 'detail', 'sku-ranking'].map(
    (view) => 'current-shortage.' + view,
  );
  const definition = config.queries[id];
  if (
    config.agentId !== 'inventory-aqkc' ||
    !allowed.includes(id) ||
    definition?.summaryRoute?.required !== true
  )
    throw Object.assign(Error('GEA_WORKBENCH_UPDATE_REQUIRED'), {
      code: 'GEA_WORKBENCH_UPDATE_REQUIRED',
    });
  const client = createAgentQueries(config, options.execute);
  const readOptions = { signal: options.signal, requiredColumns: definition.resultColumns };
  if (definition.pagination?.countQuery) {
    const result = await client.readAll(
      id,
      { ...values, page_size: 50, offset: 0 },
      {
        ...readOptions,
        keyFields: definition.pagination.keyFields,
        atomicPages: true,
        maxRows: 100000,
      },
    );
    return {
      ...result,
      returnedColumns: result.pages[0]?.returnedColumns ?? definition.resultColumns,
      rejectedColumns: result.pages[0]?.rejectedColumns ?? [],
      totalRowCount: result.total,
      hasMorePages: false,
    };
  }
  return client.read(id, values, readOptions);
}

export function readBaseShortageSkuRanking(
  config: AgentSqlConfig,
  values: Record<string, unknown>,
  options: { signal: AbortSignal; execute: ConfiguredExecution },
) {
  return readBaseCurrentShortage(config, 'current-shortage.sku-ranking', values, options);
}

export type FactReadContext = {
  key: string;
  snapshotDate: string;
  configVersion: string;
  readAt?: number;
};
export type FactInput = {
  asOf: string;
  cycleDays?: number;
  fcCycleRules?: FcCycleRule[];
  fcCycleWarehouse?: string;
  page?: number;
  pageSize?: number;
  filters?: Record<string, string>;
  customer?: string;
  readContext?: FactReadContext;
  replenishment?: {
    neededOnly: boolean;
    businessOnly: boolean;
    positiveActualKeys: string[];
    positivePlanKeys?: string[];
    zeroPlanKeys?: string[];
    businessPlanKeys?: string[];
  };
};
const fail = (code: string, message: string): never => {
  throw Object.assign(Error(message), { code });
};
const dateOnly = (day: string) => {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day)) return fail('INVALID_PERIOD', '读取日期无效');
  const d = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(d.valueOf()) || d.toISOString().slice(0, 10) !== day)
    return fail('INVALID_PERIOD', '读取日期无效');
  return d;
};
const nextDay = (day: string) => {
  const d = dateOnly(day);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const nextMonth = (day: string) => {
  const d = dateOnly(day);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
};
function totalOf(result: any): number {
  const raw = result.rows[0]?.total;
  if (
    result.rows.length !== 1 ||
    raw == null ||
    !/^(0|[1-9]\d*)$/.test(String(raw)) ||
    !Number.isSafeInteger(Number(raw))
  )
    return fail('INVALID_COUNT', '来源计数无效，未展示不完整页');
  return Number(raw);
}
const errorInfo = (error: any) => ({
  code: error.code || error.errorCode || 'QUERY_FAILED',
  message: error.message,
  failure: error.failure,
  returnedColumns: error.returnedColumns,
  rejectedColumns: error.rejectedColumns,
});

export function initialFiltersForView(
  config: AgentSqlConfig,
  id: string,
  filters: Record<string, string>,
) {
  const view = config.sourceViews?.views.find((view: any) => view.id === id);
  return Object.fromEntries(
    Object.entries(filters).filter(
      ([key]) =>
        view?.filters.some((field: any) => field.name === key) &&
        !(key === 'base' && view.inheritProductionBaseFilter === false),
    ),
  );
}

export async function readConfiguredFacts(
  fallback: AgentSqlConfig,
  viewId: string,
  input: FactInput,
  options: {
    signal?: AbortSignal;
    execute?: any;
    summaryOnly?: boolean;
    inventoryOnly?: boolean;
    turnoverCategories?: boolean;
    detailsOnly?: boolean;
    snapshotReads?: Map<string, Promise<any>>;
    scopeReads?: Map<string, Promise<any>>;
    freshAfter?: number;
    priority?: number;
    fcStockSnapshot?: DailySummarySnapshot;
  } = {},
): Promise<any> {
  const config = agentSqlConfig(fallback);
  const configuredView = config.sourceViews?.views.find((v: any) => v.id === viewId);
  const view =
    !options.turnoverCategories &&
    options.summaryOnly &&
    configuredView?.overviewSummaryId &&
    !(
      configuredView.overviewRequiresDefaultCycle &&
      input.fcCycleRules?.some((rule) => rule.status !== 'paused')
    ) &&
    Object.entries(input.filters ?? {}).every(
      ([name, value]) => !value.trim() || configuredView.overviewFilterNames?.includes(name),
    ) &&
    !input.customer?.trim()
      ? {
          ...configuredView,
          summaryId:
            options.inventoryOnly && configuredView.inventorySummaryId
              ? configuredView.inventorySummaryId
              : configuredView.overviewSummaryId,
        }
      : configuredView;
  if (!view) return fail('VIEW_NOT_CONFIGURED', '未配置的数据视图');
  if (!view.queryId)
    return {
      status: 'unavailable',
      rows: [],
      total: null,
      viewId,
      description: view.description,
    };
  dateOnly(input.asOf);
  if (view.requiresCustomer && !input.customer?.trim())
    return { status: 'select_customer', rows: [], total: null, viewId };
  if (view.requiresSku && !input.filters?.sku?.trim())
    return { status: 'select_sku', rows: [], total: null, viewId };
  const page = input.page ?? 1,
    pageSize = input.pageSize ?? 10;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !([10, 20, 50, 100].includes(pageSize) || (options.detailsOnly && pageSize === 200))
  )
    return fail('INVALID_PAGE', '分页参数无效');
  for (const [name, value] of Object.entries(input.filters ?? {}))
    if (
      !view.filters.some((f: any) => f.name === name) ||
      typeof value !== 'string' ||
      value.length > 100
    )
      return fail('INVALID_FILTER', '筛选字段或值无效');
  const replenishmentList =
    config.agentId === 'inventory-fc' &&
    Boolean(config.dailySummary?.bundle) &&
    options.detailsOnly === true &&
    ['replenishment', 'replenishment-confirmation'].includes(viewId);
  const client = createAgentQueries(config, options.execute, {
      freshAfter: options.freshAfter,
      businessDate: config.agentId === 'inventory-qll' ? input.asOf : undefined,
      individualReads:
        replenishmentList ||
        (Boolean(config.dailySummary?.bundle) &&
          config.agentId === 'inventory-fc' &&
          viewId === 'branch-stock' &&
          options.inventoryOnly),
    }),
    q = config.queries[view.queryId];
  const requestedAsOf = input.asOf;
  if (
    !viewId.startsWith('channel-') &&
    (q.summaryRoute || ['stock', 'health', 'shipment'].includes(view.timeMode))
  )
    input = { ...input, asOf: await qllPublishedDate(config, input.asOf, options) };

  if (config.agentId === 'inventory-qll' && viewId === 'organization' && config.dailySummary) {
    const read = categoryTreeReader(config, options.execute);
    const signal = options.signal ?? new AbortController().signal;
    const filters = input.filters;
    const groups: TreeRow[] = [];
    let targetMonth: string | undefined;
    let targetVersion: string | undefined;
    let nextPage = true;
    let snapshot: string | undefined;
    for (let page = 1; nextPage; page++) {
      const result = await read(
        'base',
        {
          date: requestedAsOf,
          level: 'organization',
          category: filters?.category,
          organization: filters?.base,
          search: filters?.search,
          page,
          snapshot,
        },
        signal,
      );
      snapshot = result.snapshot;
      if ('targetMonth' in result) targetMonth = result.targetMonth;
      if ('targetVersion' in result) targetVersion = result.targetVersion;
      groups.push(...result.rows);
      nextPage = result.hasNext;
    }
    return {
      status: groups.length ? 'available' : 'empty',
      viewId,
      total: groups.length,
      snapshotDate: snapshot ?? null,
      rows: groups.slice((page - 1) * pageSize, page * pageSize).map((row) => ({
        base: row.node_name,
        known_inventory: row.inventory,
        matched_target_gap: row.gap,
        matched_stock_days: treeRatio(row.turnover_qty, row.daily),
        matched_target_days: treeRatio(row.target_turnover_qty, row.target_daily),
        average_age: treeRatio(row.age_sum, row.age_qty),
        known_over60: row.overaged,
        stock_date: row.source_date ?? snapshot,
        target_scope: [targetMonth?.slice(0, 7), targetVersion].filter(Boolean).join(' · '),
      })),
    };
  }

  const readSize = pageSize;
  const displayOffset = (page - 1) * pageSize;
  const readOffset = displayOffset;
  let version: any,
    versionSeen = false;

  const optionalLabels =
    config.agentId === 'inventory-fc' &&
    ['replenishment', 'replenishment-confirmation'].includes(viewId) &&
    options.detailsOnly
      ? new Set([
          'material_name',
          'warehouse_name',
          'category',
          'material_group',
          'page_scope_has_material_group',
        ])
      : config.agentId === 'inventory-fc' && viewId === 'inventory'
        ? new Set(['product_tag'])
        : new Set<string>();
  const read = async (id: string, values: Record<string, any>, snapshot = false) => {
    const key = JSON.stringify([config.agentId, id, values]);
    const shared = snapshot ? options.snapshotReads : options.scopeReads;
    let job = shared?.get(key);
    if (!job) {
      job = client.read(id, values, {
        signal: options.signal,
        priority:
          options.priority ??
          (replenishmentList && id === q.pagination?.atomicQuery ? 100 : undefined),
        requiredColumns: (snapshot
          ? (config.queries[id].snapshotRequiredColumns ?? config.queries[id].resultColumns)
          : config.queries[id].resultColumns
        ).filter((field: string) => id !== q.pagination?.atomicQuery || !optionalLabels.has(field)),
      });
      shared?.set(key, job);
    }
    const result = await job;
    options.signal?.throwIfAborted();
    if (versionSeen && result.configVersion !== version)
      return fail('QUERY_CONFIG_CHANGED', '读取期间配置发生变化，请刷新重读');
    versionSeen = true;
    version = result.configVersion;
    return result;
  };
  const month = input.asOf.slice(0, 7) + '-01';
  const targetScope = Object.values<{ name: string }>(q.parameterSpec).some(
    (spec) => spec.name === 'inventory_version',
  )
    ? await readConfiguredTargetScope(client, requestedAsOf, options.signal)
    : null;
  if (targetScope) {
    version = targetScope.configVersion;
    versionSeen = true;
  }
  const fcSnapshot =
    config.agentId === 'inventory-fc' && view.snapshotQuery === 'source.branch-stock-date';
  const contextKey = fcSnapshot
    ? JSON.stringify([
        configuredQueryIdentity(),
        config.agentId,
        view.snapshotQuery,
        input.asOf,
        options.freshAfter ?? configuredQueryFreshAfter(),
      ])
    : JSON.stringify([
        config.agentId,
        viewId,
        input.asOf,
        input.customer?.trim() ?? '',
        input.cycleDays,
        input.replenishment,
        input.fcCycleRules,
        input.fcCycleWarehouse,
        Object.entries(input.filters ?? {}).sort(([a], [b]) => a.localeCompare(b)),
      ]);
  let snapshotDate: string | null = null;
  let snapshotResult: any;
  let snapshotReadAt = Date.now();
  if (view.snapshotQuery || view.timeMode === 'stock' || view.timeMode === 'health') {
    const stock = view.timeMode === 'stock';
    const previous = input.readContext;
    if (
      previous?.key === contextKey &&
      typeof previous.configVersion === 'string' &&
      previous.configVersion &&
      (!fcSnapshot ||
        (previous.readAt != null &&
          Date.now() - previous.readAt < inventoryCacheTtl(config.agentId)))
    ) {
      snapshotDate = previous.snapshotDate;
      snapshotReadAt = previous.readAt ?? Date.now();
      version = previous.configVersion;
      versionSeen = true;
    } else if (
      fcSnapshot &&
      options.fcStockSnapshot?.kind === 'ready' &&
      options.fcStockSnapshot.businessDate === input.asOf
    ) {
      snapshotDate = options.fcStockSnapshot.stockDate;
      version = options.fcStockSnapshot.configVersion ?? version;
      versionSeen = Boolean(version);
    } else if (replenishmentList && q.summaryRoute?.required) {
      const batch = await client.snapshot({ signal: options.signal });
      if (batch.kind !== 'ready' || batch.businessDate !== input.asOf)
        return fail('SUMMARY_NOT_AVAILABLE', '所选日期的补货汇总尚未就绪');
      snapshotDate = batch.stockDate;
      version = batch.configVersion;
      versionSeen = Boolean(version);
    } else {
      const snapshotId = view.snapshotQuery ?? (stock ? 'source.stock-date' : 'source.health-date');
      const snapshotValues = Object.fromEntries(
        Object.entries(config.queries[snapshotId].parameterSpec).map(([key, spec]: any) => {
          let value = config.queries[snapshotId].request.parameters[key];
          if (spec.name === 'as_of') value = input.asOf;
          if (spec.name === 'warehouse_code') value = input.filters?.warehouse_code || null;
          if (spec.name === 'month') value = month;
          if (spec.format === 'YYYYMM' && typeof value === 'string')
            value = value.slice(0, 7).replace('-', '');
          return [spec.name, value];
        }),
      );
      const result = await read(snapshotId, snapshotValues, true);
      snapshotResult = result;
      snapshotDate = result.rows[0]?.day ?? null;
    }
    if (!snapshotDate)
      return {
        status: 'empty',
        rows: [],
        total: 0,
        viewId,
        message: '所选读取时点之前没有可用快照。',
        snapshotDate: null,
      };
    dateOnly(snapshotDate);
    if (snapshotDate > input.asOf || (stock && !snapshotDate.startsWith(month.slice(0, 7))))
      return fail('INVALID_SOURCE_DATE', '来源快照不在所选读取范围内');
  }
  const readContext =
    snapshotDate && typeof version === 'string' && version
      ? { key: contextKey, snapshotDate, configVersion: version, readAt: snapshotReadAt }
      : undefined;
  const rollingDate = dateOnly(input.asOf);
  rollingDate.setUTCDate(rollingDate.getUTCDate() - 29);
  const rollingStart = rollingDate.toISOString().slice(0, 10);
  const filters = input.filters ?? {};
  const values: Record<string, any> = {};
  const cycleParameters = fcCycleParameters(input.fcCycleRules);
  for (const [key, spec] of Object.entries(q.parameterSpec) as Array<[string, any]>) {
    const name = spec.name;
    let value = structuredClone(q.request.parameters[key]);
    if (name.startsWith('fc_cycle_')) value = cycleParameters[name];
    if (name === 'start') value = month;
    if (name === 'as_of') value = input.asOf;
    if (name === 'shipment_start') value = month < rollingStart ? month : rollingStart;
    if (name === 'shipment_month_start') value = month;
    if (name === 'rolling_start') value = rollingStart;
    if (name === 'batch_rolling_start') {
      const from = dateOnly(snapshotDate ?? input.asOf);
      from.setUTCDate(from.getUTCDate() - 29);
      value = from.toISOString().slice(0, 10);
    }
    if (name === 'batch_end_exclusive') value = nextDay(snapshotDate ?? input.asOf);
    if (name === 'shipment_end_exclusive') value = nextDay(input.asOf);
    if (name === 'end_exclusive')
      value = spec.format === 'YYYYMM' ? nextMonth(month) : nextDay(input.asOf);
    if (name === 'month') value = targetScope?.targetMonth ?? month;
    if (name === 'stock_month') value = month;
    if (name === 'inventory_version') value = targetScope?.inventoryVersion;
    if (name === 'next_month') value = nextMonth(month);
    if (name === 'days_in_month')
      value = new Date(
        Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
      ).getUTCDate();
    if (name === 'days_remaining_in_month') {
      const day = dateOnly(input.asOf);
      value =
        new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate() -
        day.getUTCDate();
    }
    if (name === 'next_days_in_month') {
      const next = nextMonth(month);
      value = new Date(
        Date.UTC(Number(next.slice(0, 4)), Number(next.slice(5, 7)), 0),
      ).getUTCDate();
    }
    if (name === 'stock_date' || name === 'stat_date') value = snapshotDate;
    if (name === 'fc_cycle_warehouse') value = input.fcCycleWarehouse ?? '';
    if (name === 'cycle_days' && input.cycleDays !== undefined) value = input.cycleDays;
    if (name === 'page_size') value = readSize;
    if (name === 'offset') value = readOffset;
    if (name === 'business_plan_months')
      value = [month, nextMonth(month)].map((day) => day.slice(0, 7).replace('-', ''));
    if (name === 'list_mode' && input.replenishment) value = 'all';
    if (name === 'needed_only') value = input.replenishment?.neededOnly ?? false;
    if (name === 'business_only') value = input.replenishment?.businessOnly ?? false;
    if (name === 'positive_actual_keys')
      value = input.replenishment?.positiveActualKeys.length
        ? input.replenishment.positiveActualKeys
        : [''];
    if (name === 'positive_plan_keys')
      value = input.replenishment?.positivePlanKeys?.length
        ? input.replenishment.positivePlanKeys
        : [''];
    if (name === 'zero_plan_keys')
      value = input.replenishment?.zeroPlanKeys?.length ? input.replenishment.zeroPlanKeys : [''];
    if (name === 'business_plan_keys')
      value = input.replenishment?.businessPlanKeys?.length
        ? input.replenishment.businessPlanKeys
        : [''];
    if (spec.format === 'YYYYMM' && typeof value === 'string')
      value = value.slice(0, 7).replace('-', '');
    if (spec.format === 'YYYYMMDD' && typeof value === 'string') value = value.replaceAll('-', '');
    values[name] = value;
  }
  Object.assign(values, view.overrides);
  for (const [name, raw] of Object.entries(filters)) {
    const value = raw.trim();
    if (!value) continue;
    if (name.startsWith('column_') && name.endsWith('_contains') && name in values)
      values[name] = '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
    else if (name.startsWith('column_') && /_(min|max)$/.test(name) && name in values) {
      const number = Number(value);
      if (!Number.isFinite(number)) return fail('INVALID_FILTER', '数值筛选请输入有效数字');
      values[name] = value;
    } else if (name === 'search')
      values.search_pattern = '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
    else if (name === 'warehouse_search' && 'warehouse_search_pattern' in values)
      values.warehouse_search_pattern = '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
    else if (name === 'base') {
      values.bases_enabled = true;
      values.bases = value
        .split(',')
        .map((base) => base.trim())
        .filter(Boolean);
    } else if (name + '_mode' in values) {
      values[name + '_mode'] = 'equal';
      values[name] = value;
    } else if (name in values) values[name] = value;
    else return fail('INVALID_FILTER', '该查询不支持此筛选：' + name);
  }
  if (view.requiresCustomer || (view.optionalCustomer && input.customer?.trim())) {
    values.customer = input.customer!.trim();
    if ('customer_mode' in values) values.customer_mode = 'equal';
  }
  const subset = (id: string) =>
    Object.fromEntries(
      Object.values(config.queries[id].parameterSpec).map((s: any) => [s.name, values[s.name]]),
    );

  if (
    options.turnoverCategories &&
    config.agentId === 'inventory-fc' &&
    viewId === 'replenishment'
  ) {
    const id = 'sales-plan.category-turnover';
    const grouped = await read(id, subset(id));
    return { rows: grouped.rows, total: grouped.rows.length, viewId, snapshotDate };
  }
  if (
    options.summaryOnly &&
    view.summaryId &&
    config.queries[view.summaryId].resultColumns.includes('row_count')
  ) {
    const useSnapshot =
      options.inventoryOnly && view.inventorySummaryFromSnapshot && snapshotResult;
    const aggregate = useSnapshot
      ? snapshotResult
      : await read(view.summaryId, subset(view.summaryId));
    if (useSnapshot) requireColumns(aggregate, config.queries[view.summaryId].resultColumns);
    const total =
      aggregate.rows.length === 0
        ? 0
        : totalOf({ rows: aggregate.rows.map((row: any) => ({ total: row.row_count })) });
    return {
      status: total ? 'available' : 'empty',
      rows: [],
      total,
      page,
      pageSize,
      viewId,
      summary:
        aggregate.rows.length > 0 && (total || view.preserveEmptySummary)
          ? useSnapshot
            ? Object.fromEntries(
                config.queries[view.summaryId].resultColumns.map((column: string) => [
                  column,
                  aggregate.rows[0][column],
                ]),
              )
            : aggregate.rows[0]
          : null,
      summaryError: null,
      snapshotDate,
      readContext,
      configVersion: version,
      returnedColumns: aggregate.returnedColumns,
      rejectedColumns: aggregate.rejectedColumns,
      source: aggregate.source,
      authorization: aggregate.authorization,
      consistency: 'single_statement_aggregate',
      queryId: view.summaryId,
      parameters: values,
      period:
        view.timeMode === 'current'
          ? null
          : view.timeMode === 'month'
            ? { month: month.slice(0, 7) }
            : { start: month, end: input.asOf },
      rowScope: 'summary_only',
    };
  }
  const countId = q.pagination?.countQuery;
  if (!countId) return fail('INVALID_COLLECTION_CONTRACT', '分页缺少配对计数');

  const readSummary = async () => {
    if (!view.summaryId || options.detailsOnly) return { summary: null, summaryError: null };
    try {
      const aggregate = await read(view.summaryId, subset(view.summaryId));
      if (aggregate.rows.length !== 1) return fail('INVALID_SUMMARY', '汇总未返回唯一记录');
      return { summary: aggregate.rows[0], summaryError: null };
    } catch (error: any) {
      if (options.signal?.aborted || error.code === 'QUERY_CONFIG_CHANGED') throw error;
      return { summary: null, summaryError: errorInfo(error) };
    }
  };

  const readProduction = async () => {
    if (!view.productionQueryId) return { rows: [], error: null, configVersion: undefined };
    const productionValues: Record<string, unknown> = {
      bases_enabled: values.bases_enabled,
      bases: values.bases,
      sku: values.sku,
    };
    for (let i = 0; i < 7; i++) {
      const day = dateOnly(input.asOf);
      day.setUTCDate(day.getUTCDate() + i);
      productionValues['production_day_' + i] = day.toISOString().slice(0, 10).replaceAll('-', '');
    }
    try {
      const result = await client.read(view.productionQueryId, productionValues, {
        signal: options.signal,
        requiredColumns: config.queries[view.productionQueryId].resultColumns,
      });
      return {
        rows: result.rows,
        error: null,
        configVersion: result.configVersion,
      };
    } catch (error: any) {
      if (options.signal?.aborted) throw error;
      return { rows: [], error: errorInfo(error), configVersion: undefined };
    }
  };
  if (!options.summaryOnly && q.pagination?.atomicQuery) {
    const id = q.pagination.atomicQuery;
    const [result, { summary, summaryError }, productionRead] = await Promise.all([
      read(id, subset(id)),
      readSummary(),
      readProduction(),
    ]);
    const production =
      !productionRead.error &&
      productionRead.configVersion &&
      productionRead.configVersion !== result.configVersion
        ? {
            rows: [],
            error: errorInfo(
              Object.assign(Error('排程配置版本发生变化'), { code: 'QUERY_CONFIG_CHANGED' }),
            ),
            configVersion: undefined,
          }
        : productionRead;
    const block = unpackAtomicPage(result, readOffset / readSize + 1, readSize);
    const summaryColumns = config.queries[id].scopeSummaryColumns;
    const tableSummary =
      summaryColumns && result.rows[0]
        ? Object.fromEntries(
            Object.entries(summaryColumns).map(([field, alias]) => [
              field,
              typeof alias === 'string' ? (result.rows[0][alias] ?? null) : null,
            ]),
          )
        : null;
    const unavailableLabels = [...optionalLabels].filter((field) => {
      const alias = (column: any) =>
        typeof column === 'string'
          ? column
          : (column.outputAlias ?? column.alias ?? column.name ?? column.columnName);
      return (
        result.rejectedColumns?.some((column: any) => alias(column) === field) ||
        (result.returnedColumns &&
          !result.returnedColumns.some((column: any) => alias(column) === field))
      );
    });
    requireColumns(
      result,
      [...optionalLabels].filter((field) => !unavailableLabels.includes(field)),
    );
    const total = block.total;
    const rows = block.rows.slice(
      displayOffset - readOffset,
      displayOffset - readOffset + pageSize,
    );
    options.signal?.throwIfAborted();
    return {
      status: total ? 'available' : 'empty',
      rows: view.productionQueryId
        ? rows.map((row: Record<string, unknown>) => {
            const matches = production.rows.filter(
              (p: Record<string, unknown>) => p.base === row.base,
            );
            return matches.length === 1 ? { ...row, ...matches[0] } : row;
          })
        : rows,
      supplementaryError: production.error,
      tableSummary,
      unavailableLabels,
      partial: unavailableLabels.length > 0,
      total,
      page,
      pageSize,
      viewId,
      summary,
      summaryError,
      snapshotDate,
      readContext,
      configVersion: version,
      returnedColumns: result.returnedColumns,
      rejectedColumns: result.rejectedColumns,
      source: result.source,
      authorization: result.authorization,
      consistency: 'single_statement_page',
      period:
        view.timeMode === 'current'
          ? null
          : view.timeMode === 'month'
            ? { month: month.slice(0, 7) }
            : { start: month, end: input.asOf },
      queryId: id,
      parameters: values,
      rowScope: 'current_server_page',
    };
  }
  const before = await read(countId, subset(countId)),
    total = totalOf(before);

  const [result, { summary, summaryError }] =
    total === 0
      ? [
          {
            rows: [],
            source: before.source,
            authorization: before.authorization,
          },
          { summary: null, summaryError: null },
        ]
      : await Promise.all([
          options.summaryOnly
            ? Promise.resolve({
                rows: [],
                source: before.source,
                authorization: before.authorization,
              })
            : read(view.queryId, values),
          readSummary(),
        ]);
  if (
    !options.summaryOnly &&
    result.rows.length !== Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize))
  )
    return fail('RESULT_INCOMPLETE', '分页行数与计数不一致，请刷新重读');
  if (totalOf(await read(countId, subset(countId))) !== total)
    return fail('SOURCE_CHANGED', '读取期间来源计数变化，请刷新重读');
  options.signal?.throwIfAborted();
  return {
    status: total ? 'available' : 'empty',
    rows: result.rows,
    total,
    page,
    pageSize,
    viewId,
    summary,
    summaryError,
    snapshotDate,
    readContext,
    configVersion: version,
    returnedColumns: result.returnedColumns,
    rejectedColumns: result.rejectedColumns,
    source: result.source,
    authorization: result.authorization,
    consistency: 'count_checked_not_atomic_snapshot',

    period:
      view.timeMode === 'current'
        ? null
        : view.timeMode === 'month'
          ? { month: month.slice(0, 7) }
          : { start: month, end: input.asOf },
    queryId: view.queryId,
    parameters: values,
    rowScope: options.summaryOnly ? 'summary_only' : 'current_server_page',
  };
}

export function factMetric(summary: any, metric: any) {
  const value = summary?.[metric.field];
  if (value == null || value === '' || (metric.missing && Number(summary?.[metric.missing]) > 0))
    return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}
