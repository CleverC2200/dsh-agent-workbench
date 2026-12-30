import { businessDay } from '../../../../shared/business-day';
import { createAgentQueries } from '../../../../shared/agent-query';
import { inFlightQueries } from '../../../../shared/in-flight-query';
import { isInventoryTransportFailure } from '../../../../shared/query-error.js';
import {
  configuredQueryFreshAfter,
  configuredQueryIdentity,
  subscribeQueryIdentity,
} from '../../../../shared/query-cache';
import { agentSqlConfig } from '../../../../shared/sql-config';
import { deriveMetrics } from 'dsh-agent-manage/aps-compute/metrics';
import configuredSql from '../../../sql.config.json';

export type DateRange = { from: string; to: string };
export type PeriodView = 'year' | 'month' | 'week' | 'day';
export type SalesOrganizationPath =
  | readonly []
  | readonly [region: string, province: string, salesGroup: string];
export type DashboardModule = 'sales' | 'production' | 'inventory';
export type InventoryScope = 'all' | 'base' | 'branch' | 'customer';
export type DashboardPeriod = { view: PeriodView; range: DateRange };
export type MetricKey =
  | 'budget'
  | 'amendment'
  | 'salesPlan'
  | 'openQuantity'
  | 'openShortage'
  | 'production'
  | 'planning'
  | 'fulfillment'
  | 'inventory'
  | 'age'
  | 'stockValue'
  | 'freshness'
  | 'largeDate';
type Source =
  | 'budget'
  | 'accuracy'
  | 'amendment'
  | 'budgetProvince'
  | 'openOrders'
  | 'production'
  | 'planning'
  | 'fulfillment'
  | 'base'
  | 'branch'
  | 'customer';

type Row = Record<string, unknown>;
type SourceResult =
  | { status: 'ready'; rows: Row[]; date?: string; stale?: true }
  | { status: 'failed'; reason: string; restricted: boolean; transient?: true };

export type LanternFacts = Partial<Record<Source, SourceResult>>;
export type Scope = {
  base?: string;
  customer?: string;
  province?: string;
  provinces?: readonly string[];
  organization?: readonly string[];
  classification?: string;
  sku?: string;
  product?: readonly string[];
};
export type ProductFilters = {
  category: string;
  classification: string;
  series: string;
  group: string;
  sku: string;
  level: number;
};
export type Observation = {
  planVersion?: string;
  value: number | null;
  date?: string;
  details?: readonly (readonly [string, number | null])[];
  note?: string;
  failed?: boolean;
  stale?: true;
  progress?: number;
};

const config = agentSqlConfig(configuredSql);
const sources = {
  sales: ['openOrders', 'accuracy', 'budget', 'amendment', 'budgetProvince'],
  production: ['production', 'fulfillment', 'planning'],
  inventory: ['base', 'branch', 'customer'],
} satisfies Record<DashboardModule, readonly Source[]>;

export const sourceLabels: Record<Source, string> = {
  budget: '销售预算',
  accuracy: '销售提报',
  amendment: '改单率',
  budgetProvince: '省区销售预算',
  openOrders: '未开订单量与缺货量',
  production: '生产计划与实绩',
  planning: '生产规划达成率',
  fulfillment: '订单满足率',
  base: '基地库存',
  branch: '分仓库存',
  customer: '客户库存',
};
export const lanternCategory = '汤圆';
export const customerPageSize = 50;
const durationDay = 86_400_000;
const openOrdersReadDeadlineMs = 65_000;
const compact = (day: string) => day.replaceAll('-', '');
const monthStart = (day: string) => day.slice(0, 7) + '-01';
export function shiftDay(day: string, count: number) {
  return new Date(Date.parse(day + 'T00:00:00Z') + count * durationDay).toISOString().slice(0, 10);
}
export const latestBusinessDate = () => shiftDay(businessDay(), -1);
export const shiftMonth = (day: string, count: number) => {
  const date = new Date(monthStart(day) + 'T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + count);
  return shiftDay(date.toISOString().slice(0, 10), 0);
};
const number = (value: unknown) => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};
const known = (rows: readonly Row[], key: string) => {
  let total: number | null = null;
  for (const row of rows) {
    const amount = number(row[key]);
    if (amount !== null) total = (total ?? 0) + amount;
  }
  return total;
};
const complete = (rows: readonly Row[], key: string) =>
  rows.every((row) => number(row[key]) !== null) ? known(rows, key) : null;
const ratio = (numerator: number | null, denominator: number | null, scale = 100) =>
  numerator === null || denominator === null || denominator <= 0
    ? null
    : (numerator / denominator) * scale;
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const sourceDate = (value: unknown) => {
  const day = text(value)
    .replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
    .slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;
};

const recentReads = new Map<string, { expires: number; rows: Row[] }>();
const pendingReads = inFlightQueries<Row[]>();
subscribeQueryIdentity(() => recentReads.clear());

function queryFailureText(error: unknown): string {
  const parts: string[] = [];
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ('code' in cause) parts.push(String(cause.code));
    parts.push(cause.message);
  }
  return parts.join(' ');
}

const restrictedQuery = /PERMISSION|DENIED|NOT_PUBLISHED|NOT_IN_DATASET|RETURN_COLUMN/;
const queryTimeout = /\bGEA_SQL_QUERY_TIMEOUT\b|GEA SQL 查询超时|业务请求超时/;

async function read(
  client: ReturnType<typeof createAgentQueries>,
  id: string,
  overrides: Record<string, unknown>,
  signal: AbortSignal,
  keyFields: string[] | undefined,
  cacheScope: { identity: number; freshness: number } | undefined,
  background: boolean,
  categoryView: boolean,
): Promise<Row[]> {
  const { parameterSpec, request, resultColumns, pagination } = client.config.queries[id];
  const parameters: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(parameterSpec)) {
    if (!field || typeof field !== 'object' || !('name' in field) || typeof field.name !== 'string')
      throw Error('INVALID_LANTERN_QUERY_PARAMETER');
    parameters[field.name] = request.parameters[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (Object.hasOwn(parameters, key)) parameters[key] = value;
  }
  const requiredColumns = resultColumns.filter(
    (column: string) => !['material_name', 'customer_name', 'warehouse_name'].includes(column),
  );
  const foregroundPriority = id.startsWith('lantern.open-orders')
    ? 2
    : categoryView
      ? 1
      : undefined;
  const priority = background ? -1 : foregroundPriority;
  const stockDetail = id === 'lantern.stock-base' || id === 'lantern.warehouse-inventory';
  const atomicPages =
    Boolean(pagination?.atomicQuery) &&
    (!stockDetail ||
      (parameters.sku_detail === true &&
        !parameters.product_pattern &&
        !parameters.warehouse_code));
  const loadOnce = async (requestSignal: AbortSignal) => {
    if (!keyFields)
      return (
        await client.read(id, parameters, { requiredColumns, signal: requestSignal, priority })
      ).rows;
    return (
      await client.readAll(
        id,
        { ...parameters, page_size: 200, offset: 0 },
        {
          signal: requestSignal,
          keyFields,
          requiredColumns,
          maxRows: 12_000,
          singlePageFirst: true,
          atomicPages,
          priority,
        },
      )
    ).rows;
  };
  if (!cacheScope) return loadOnce(signal);
  signal.throwIfAborted();
  const { identity, freshness } = cacheScope;
  if (identity !== configuredQueryIdentity()) throw new DOMException('Aborted', 'AbortError');
  const key = JSON.stringify([identity, freshness, id, parameters]);
  const cached = recentReads.get(key);
  if (cached && cached.expires > Date.now()) return cached.rows;
  return pendingReads(
    key,
    async (requestSignal) => {
      const rows = await loadOnce(requestSignal);
      requestSignal.throwIfAborted();
      if (identity !== configuredQueryIdentity()) throw new DOMException('Aborted', 'AbortError');
      if (freshness === configuredQueryFreshAfter()) {
        recentReads.delete(key);
        recentReads.set(key, { expires: Date.now() + 120_000, rows });
        const oldest = recentReads.keys().next().value;
        if (recentReads.size > 48 && oldest !== undefined) recentReads.delete(oldest);
      }
      return rows;
    },
    signal,
  );
}

export function supportsLanternSource(source: Source, period: DashboardPeriod) {
  if (source === 'budget' || source === 'budgetProvince')
    return period.view === 'month' || period.view === 'year';
  if (source === 'planning') return period.view === 'month';
  if (source === 'openOrders') return period.range.to === latestBusinessDate();
  if (source === 'accuracy')
    return (
      period.view === 'month' ||
      (period.view === 'year' &&
        (period.range.to === latestBusinessDate() || shiftDay(period.range.to, 1).endsWith('-01')))
    );
  if (source === 'amendment') return ['day', 'week', 'month'].includes(period.view);
  return true;
}

export function trendUnavailableReason(
  metric: MetricKey,
  period: DashboardPeriod,
  inventoryScope?: InventoryScope,
) {
  if (metric === 'openQuantity' || metric === 'openShortage') return '未开订单来源仅提供当前快照。';
  if (metric === 'stockValue' && inventoryScope !== 'customer')
    return '该库存范围暂无已确认的库存价值口径。';
  if (metric === 'salesPlan' || metric === 'planning')
    return period.view === 'month' ? undefined : '该指标按月统计，可切换到月度视角查看趋势。';
  if (!supportsLanternSource(sourceForMetric(metric), period))
    return '当前时间粒度暂无同口径的趋势数据。';
}

function loadProductDirectory(
  query: (id: string, params: Record<string, unknown>, keys: string[]) => Promise<Row[]>,
  category: string,
) {
  const date = latestBusinessDate();
  return query(
    'lantern.product-directory',
    {
      start: compact(shiftMonth(date, -6)),
      end_exclusive: compact(shiftDay(date, 1)),
      product_category: category,
    },
    ['sku'],
  );
}

export function readProductDirectory(signal: AbortSignal) {
  const freshness = configuredQueryFreshAfter();
  const identity = configuredQueryIdentity();
  const client = createAgentQueries(config, undefined, { freshAfter: freshness });
  return loadProductDirectory(
    (id, params, keys) =>
      read(client, id, params, signal, keys, { identity, freshness }, true, true),
    lanternCategory,
  );
}

export async function readLanternFacts({
  module,
  period,
  signal,
  onSource,
  orgPath,
  only,
  inventoryScope,
  product,
  categoryView = false,
  organization = false,
  warehouseView = false,
  warehouseCode,
  customerCode,
  customerPage,
  customerPageSize: selectedCustomerPageSize = customerPageSize,
  customerKeyword,
  customerSkus,
  background = false,
  execute,
}: {
  module: DashboardModule;
  period: DashboardPeriod;
  signal: AbortSignal;
  onSource?: (name: Source, data: SourceResult) => void;
  orgPath?: SalesOrganizationPath;
  only?: MetricKey;
  inventoryScope?: InventoryScope;
  product?: ProductFilters;
  categoryView?: boolean;
  organization?: boolean;
  warehouseView?: boolean;
  warehouseCode?: string;
  customerCode?: string;
  customerPage?: number;
  customerPageSize?: number;
  customerKeyword?: string;
  customerSkus?: string[];
  background?: boolean;
  execute?: Parameters<typeof createAgentQueries>[1];
}): Promise<LanternFacts> {
  const freshness = configuredQueryFreshAfter();
  const cacheScope = execute ? undefined : { identity: configuredQueryIdentity(), freshness };
  const client = createAgentQueries(config, execute, { freshAfter: freshness });
  const query = (id: string, overrides: Record<string, unknown>, keyFields?: string[]) =>
    read(client, id, overrides, signal, keyFields, cacheScope, background, categoryView);
  const { from, to } = period.range;
  const fromMonth = monthStart(from),
    nextMonth = shiftMonth(to, 1);
  const end = shiftDay(to, 1);
  const pattern = (value = '') => {
    const search = value.trim();
    return search ? '%' + search.toLowerCase().replace(/[\\%_]/g, '\\$&') + '%' : null;
  };
  const category = lanternCategory;
  const detail = Boolean(product && (product.level > 0 || product.group || product.sku));
  const skuSearch = product?.sku.trim().normalize('NFKC') ?? '';
  const codePattern = /^[a-z0-9_-]+$/i.test(skuSearch) ? pattern(skuSearch) : null;
  const productDimensions = {
    sku_detail: detail,
    product_pattern: codePattern,
    group_detail: Boolean(product && product.level >= 1),
    material_detail: detail,
    product_category: category,
  };
  const productionDimensions = {
    ...productDimensions,
    product_series: null,
    group_pattern: null,
    sku_pattern: codePattern,
  };
  const results: LanternFacts = {};
  let directory: Promise<Map<string, Row>> | undefined;
  const enrich = async (result: Promise<Row[]>, directoryCategory = category) => {
    const rows = await result;
    if (!rows.some((row) => text(row.sku))) return rows;
    directory ??= loadProductDirectory(query, directoryCategory)
      .then((items) => new Map(items.map((row) => [text(row.sku), row])))
      .catch((error) => {
        signal.throwIfAborted();
        if (!restrictedQuery.test(queryFailureText(error))) throw error;
        return new Map<string, Row>();
      });
    const names = await directory;
    return rows.map((row) => {
      const item = names.get(text(row.sku));
      return {
        ...row,
        product_class: item?.product_class,
        item: item?.item ?? row.item,
        material: item?.material ?? row.material,
        material_name: item?.material_name ?? row.material_name,
      };
    });
  };
  let dates: Promise<Row[]> | undefined;
  const dateFor = async (source: 'base' | 'branch' | 'customer') => {
    if (source === 'customer') {
      const rows = await query('lantern.customer-date', { start_day: from, end_day: to });
      return sourceDate(rows[0]?.day);
    }
    dates ??= query('lantern.stock-dates', { start_day: compact(from), end_day: compact(to) });
    const rows = await dates;
    return (
      sourceDate(rows.find((row) => row.scope === 'all')?.day) ??
      sourceDate(rows.find((row) => row.scope === source)?.day)
    );
  };
  const get = async (source: Source): Promise<SourceResult> => {
    const ready = (rows: Row[], date?: string): SourceResult => ({ status: 'ready', rows, date });
    if (orgPath && (source === 'budget' || source === 'accuracy')) {
      const skuRows = orgPath.length === 3;
      const dates =
        source === 'budget'
          ? {
              start_month: compact(fromMonth).slice(0, 6),
              end_month_exclusive: compact(nextMonth).slice(0, 6),
              as_of: to,
              start: compact(from),
              end_exclusive: compact(end),
            }
          : { start_month: fromMonth, end_month_exclusive: nextMonth, end_exclusive: compact(end) };
      const rows = query(
        'lantern.sales-org-' + (skuRows ? 'sku-' : '') + source,
        {
          ...dates,
          product_category: lanternCategory,
          ...(skuRows
            ? { org_region: orgPath[0], org_province: orgPath[1], org_sales_group: orgPath[2] }
            : {}),
        },
        skuRows ? ['month', 'sku'] : ['month', 'region', 'province', 'sales_group'],
      );
      return ready(skuRows ? await enrich(rows) : await rows);
    }
    switch (source) {
      case 'budget':
      case 'budgetProvince': {
        const byProduct = source === 'budget' && categoryView && detail;
        const byProvince = source === 'budgetProvince';
        const rows = query(
          byProduct
            ? 'lantern.product-budget'
            : byProvince
              ? 'lantern.province-budget'
              : 'lantern.budget',
          {
            start_month: compact(fromMonth).slice(0, 6),
            end_month_exclusive: compact(nextMonth).slice(0, 6),
            as_of: to,
            start: compact(from),
            end_exclusive: compact(end),
            product_category: lanternCategory,
          },
          byProduct ? ['month', 'sku'] : byProvince ? ['month', 'province'] : ['month'],
        );
        const facts = byProduct ? await enrich(rows, lanternCategory) : await rows;
        return ready(
          categoryView && !byProduct
            ? facts.map((row) => ({ ...row, category: lanternCategory }))
            : facts,
        );
      }
      case 'accuracy': {
        const byProduct = categoryView && detail;
        const rows = query(
          byProduct ? 'lantern.product-accuracy' : 'lantern.accuracy',
          {
            start_month: fromMonth,
            end_month_exclusive: nextMonth,
            end_exclusive: compact(end),
            product_category: lanternCategory,
          },
          byProduct ? ['month', 'category', 'sku'] : ['month', 'region', 'province'],
        );
        const facts = byProduct ? await enrich(rows, lanternCategory) : await rows;
        return ready(
          categoryView && !byProduct
            ? facts.map((row) => ({ ...row, category: lanternCategory }))
            : facts,
        );
      }
      case 'amendment':
        if (categoryView)
          return ready(
            await enrich(
              query(
                'lantern.product-' + source,
                {
                  report_base: '',
                  start: from,
                  end_exclusive: end,
                  ...productDimensions,
                },
                ['category', 'item', 'material', 'sku'],
              ),
            ),
          );
        return ready(
          await query(
            'lantern.' + source,
            {
              report_base: '',
              start: from,
              end_exclusive: end,
              product_category: lanternCategory,
            },
            ['base', 'region', 'province', 'kind'],
          ),
        );
      case 'openOrders': {
        const today = businessDay();
        const orderClient = createAgentQueries(config, execute, {
          freshAfter: freshness,
          retryHeadlineTransport: true,
        });
        const deadline = AbortSignal.timeout(openOrdersReadDeadlineMs);
        const orderSignal = AbortSignal.any([signal, deadline]);
        const readOrders = (id: string, overrides: Record<string, unknown>, keyFields?: string[]) =>
          read(
            orderClient,
            id,
            overrides,
            orderSignal,
            keyFields,
            cacheScope,
            background,
            categoryView,
          );
        try {
          const [snapshot] = await readOrders('lantern.open-orders-stock-date', {
            snapshot_start: compact(shiftDay(today, -7)),
            snapshot_end: compact(today),
          });
          const date = sourceDate(snapshot?.day);
          if (!date) throw Error('最近 7 天未取得可用的库存快照');
          return ready(
            await enrich(
              readOrders(
                'lantern.open-orders',
                { ...productDimensions, stock_snapshot: compact(date) },
                ['source_date', 'base', 'category', 'item', 'material', 'sku'],
              ),
            ),
            date,
          );
        } catch (error) {
          signal.throwIfAborted();
          if (deadline.aborted)
            throw Object.assign(Error('业务请求超时', { cause: error }), {
              code: 'GEA_SQL_QUERY_TIMEOUT',
            });
          throw error;
        }
      }
      case 'planning':
        return ready(
          await enrich(
            query(
              'lantern.planning',
              {
                ...productionDimensions,
                start_month: fromMonth,
                end_month_exclusive: nextMonth,
                end_exclusive: end,
              },
              ['month', 'base', 'category', 'item', 'material', 'sku'],
            ),
          ),
        );
      case 'production':
        return ready(
          await enrich(
            query(
              'lantern.production',
              {
                start: compact(from),
                end_exclusive: compact(end),
                ...productionDimensions,
              },
              ['base', 'category', 'item', 'material', 'sku'],
            ),
          ),
        );
      case 'fulfillment': {
        const monthly = period.view === 'month';
        return ready(
          await enrich(
            query(
              'lantern.fulfillment',
              {
                date_basis: monthly ? 'order_month' : 'created',
                start: from,
                end_exclusive: end,
                ...productionDimensions,
                category_mode: 'equal',
                category,
              },
              ['base', 'category', 'item', 'material', 'sku'],
            ),
          ),
        );
      }
      case 'base':
      case 'branch':
      case 'customer': {
        const date = await dateFor(source);
        if (!date) return ready([]);
        if (date < from || date > to) throw Error('库存快照日期超出所选范围');
        const customerDirectory = source === 'customer' && customerPage !== undefined;
        const byCustomer =
          source === 'customer' && (customerDirectory || customerCode !== undefined);
        const id = byCustomer
          ? 'lantern.customer-inventory'
          : source === 'branch' && warehouseView
            ? 'lantern.warehouse-inventory'
            : source === 'customer'
              ? 'lantern.customer-stock'
              : 'lantern.stock-' + source;
        const productKeys = ['category', 'item', 'material', 'sku'];
        if (byCustomer && customerSkus?.length === 0) return ready([], date);
        const skuSelection =
          byCustomer && customerSkus ? { filter_skus: true, selected_skus: customerSkus } : {};
        if (customerDirectory) {
          const rows = await query(id, {
            stat_date: date,
            ...productDimensions,
            ...skuSelection,
            customer_pattern: pattern(customerKeyword),
            page_size: selectedCustomerPageSize + 1,
            offset: customerPage * selectedCustomerPageSize,
          });
          return ready(
            rows.filter((row) => Number(row.page_row_present ?? 1) === 1),
            date,
          );
        }
        return ready(
          await enrich(
            query(
              id,
              {
                stat_date: date,
                ...productDimensions,
                group_detail: Boolean(product),
                ...skuSelection,
                customer_code: customerCode || null,
                warehouse_code: warehouseCode || null,
              },
              byCustomer
                ? ['customer_code', ...productKeys]
                : source === 'customer'
                  ? productKeys
                  : ['base', ...productKeys],
            ),
          ),
          date,
        );
      }
    }
  };
  const metricSource = only ? sourceForMetric(only, organization) : undefined;
  const names = sources[module].filter(
    (source) =>
      supportsLanternSource(source, period) &&
      (!orgPath || source === 'budget' || source === 'accuracy') &&
      (organization ? source === 'budgetProvince' : source !== 'budgetProvince') &&
      (!only || source === metricSource || inventorySources.includes(source)) &&
      (module !== 'inventory' ||
        !inventoryScope ||
        inventoryScope === source ||
        (inventoryScope === 'all' && (source === 'base' || source === 'branch'))),
  );
  async function queue() {
    let next: Source | undefined;
    while ((next = names.shift()) !== undefined) {
      signal.throwIfAborted();
      let result: SourceResult;
      try {
        result = await get(next);
      } catch (error) {
        signal.throwIfAborted();
        const failure = queryFailureText(error);
        const restricted = restrictedQuery.test(failure);
        const timedOut = queryTimeout.test(failure);
        const transient = !restricted && (timedOut || isInventoryTransportFailure(error));
        result = {
          status: 'failed',
          restricted,
          ...(transient ? { transient: true } : {}),
          reason: restricted
            ? '当前账号或指标来源未开放所需数据'
            : timedOut
              ? '查询超时，可刷新重试'
              : '查询失败',
        };
      }
      results[next] = result;
      onSource?.(next, result);
    }
  }
  const concurrentSources = names.includes('openOrders') ? 2 : 3;
  await Promise.all(Array.from({ length: Math.min(concurrentSources, names.length) }, queue));
  return results;
}

const inventorySources: readonly Source[] = ['base', 'branch', 'customer'];
export function sourceForMetric(key: MetricKey, organization = false): Source {
  if (key === 'budget' && organization) return 'budgetProvince';
  if (key === 'salesPlan') return 'accuracy';
  if (key === 'openQuantity' || key === 'openShortage') return 'openOrders';
  if (
    key === 'inventory' ||
    key === 'age' ||
    key === 'freshness' ||
    key === 'largeDate' ||
    key === 'stockValue'
  )
    return 'base';
  return key;
}
export const unknownProductClass = '未归属分类';

export function productPath(row: Row) {
  const category = text(row.category) || '未分类';
  const parts = [
    category,
    category === lanternCategory ? text(row.product_class) || unknownProductClass : '其他品类',
    text(row.item) || '未归属系列',
    text(row.material) || '未归属物料组',
  ];
  const sku = text(row.sku);
  if (sku) parts.push(sku);
  return parts;
}

function scoped(rows: Row[], scope: Scope) {
  return rows.filter((row) => {
    if (scope.classification && productPath(row)[1] !== scope.classification) return false;
    if (scope.sku && text(row.sku) !== scope.sku) return false;
    if (scope.base && row.base !== scope.base) return false;
    if (scope.customer && text(row.customer_code) !== scope.customer) return false;
    if (scope.province && text(row.province) !== scope.province) return false;
    if (scope.provinces && !scope.provinces.includes(text(row.province))) return false;
    if (
      scope.product &&
      ((!Object.hasOwn(row, 'category') && !Object.hasOwn(row, 'sku')) ||
        scope.product.some((part, i) => productPath(row)[i] !== part))
    )
      return false;
    return !scope.organization?.some(
      (part, i) => text(row[['region', 'province', 'sales_group', 'sales_group'][i]]) !== part,
    );
  });
}

export function productFacts(facts: LanternFacts, keys: readonly Source[], scope: Scope = {}) {
  return keys.flatMap((name) => {
    const source = facts[name];
    return source?.status === 'ready' ? scoped(source.rows, scope) : [];
  });
}

export function observe(
  key: MetricKey,
  facts: LanternFacts,
  period: DashboardPeriod,
  scope: Scope = {},
  inventoryScope: InventoryScope = 'all',
): Observation {
  const pick = (name: Source) => productFacts(facts, [name], scope);
  const source = (name: Source) => {
    const result = facts[name];
    return result?.status === 'ready' ? result.date : undefined;
  };
  const cut = (rows: Row[]) =>
    rows
      .map((row) => sourceDate(row.source_date))
      .filter(Boolean)
      .sort()
      .at(-1);
  const derived = (name: string, id: string, rows: Row[]) =>
    deriveMetrics({
      start: period.range.from,
      end: period.range.to,
      granularity: period.view,
      missingValuePolicy: 'zero',
      sections: [
        { id, status: rows.length ? 'ready' : 'empty', rows },
        ...(id === 'finance' ? [{ id: 'sales-budget', status: 'ready', rows }] : []),
      ],
    })[name];
  const metric = (name: string, id: string, rows: Row[]) => derived(name, id, rows)?.value ?? null;
  if (key === 'budget') {
    const rows = pick(scope.province || scope.provinces ? 'budgetProvince' : 'budget');
    const budget = derived('销售预算达成率', 'finance', rows);
    return {
      value: budget?.value ?? null,
      date: cut(rows),
      details: [
        ['销售额', known(rows, 'actual')],
        ['月度预算', known(rows, 'budget')],
      ],
      note:
        (facts.budget?.status === 'ready' ? budget?.detail : undefined) ??
        (supportsLanternSource('budget', period) ? '汤圆未税收入与月度预算' : '预算按月发布'),
    };
  }
  if (key === 'salesPlan') {
    const rows = pick('accuracy');
    const shipped = known(rows, 'shipped_qty');
    const planned = known(rows, 'submitted_plan_qty');
    const monthly = period.view === 'month';
    const { to } = period.range;
    const monthDays = new Date(
      Date.parse(shiftMonth(to, 1) + 'T00:00:00Z') - durationDay,
    ).getUTCDate();
    const progress = monthly ? (Number(to.slice(-2)) * 100) / monthDays : undefined;
    return {
      value:
        monthly && (known(rows, 'missing_ship_plan') ?? 0) === 0 ? ratio(shipped, planned) : null,
      progress,
      details: [
        ['实际发货量', shipped],
        ['销售提报计划量', planned],
      ],
      note: monthly ? '纠偏计划优先，缺纠偏取月初计划' : '销售提报达成率按月统计',
    };
  }
  if (key === 'planning') {
    const rows = pick(key);
    const inbound = known(rows, 'inbound_qty');
    const planned = known(
      rows.map((row) => ({
        qty: Number(row.use_adjusted ?? 1) === 1 ? row.adjusted_plan_qty : row.initial_plan_qty,
      })),
      'qty',
    );
    const versions = new Set(
      rows.map((row) => (Number(row.use_adjusted ?? 1) === 1 ? '纠偏' : '月初')),
    );
    const version = versions.size > 1 ? '分基地选版' : [...versions][0];
    return {
      planVersion: version,
      value: (known(rows, 'invalid') ?? 0) === 0 ? ratio(inbound, planned) : null,
      date: cut(rows),
      details: [
        ['实际入库量', inbound],
        ['生产计划量', planned],
      ],
      note:
        period.view !== 'month'
          ? '生产规划达成率按月统计'
          : planned === 0
            ? '当月生产计划量为 0，无法计算达成率'
            : planned === null
              ? '缺当月生产计划量'
              : (known(rows, 'invalid') ?? 0) > 0
                ? '入库或计划明细不完整，无法计算达成率'
                : `累计入库量 ÷ 月生产计划量（${version}）`,
    };
  }
  if (key === 'openQuantity' || key === 'openShortage') {
    const orderSource = facts.openOrders;
    if (orderSource?.status === 'failed')
      return { value: null, failed: true, note: orderSource.reason };
    const rows = pick('openOrders');
    const value = key === 'openQuantity' ? known(rows, 'open_qty') : known(rows, 'shortage_qty');
    const coverage =
      key === 'openShortage' && (known(rows, 'invalid') ?? 0) > 0
        ? '仅含可判定的交付范围'
        : undefined;
    return {
      value,
      date: source('openOrders') ?? cut(rows),
      stale: orderSource?.stale,
      note:
        period.range.to !== latestBusinessDate()
          ? '当前未开订单来源未提供历史快照'
          : orderSource?.stale
            ? ['暂显示上次成功读取的数据', coverage].filter(Boolean).join('，')
            : coverage,
    };
  }
  if (key === 'production') {
    const rows = pick('production');
    return {
      value: metric('生产计划达成率', 'production', rows),
      date: cut(rows),
      note: 'MES 已返回产线',
    };
  }
  if (key === 'fulfillment') return { value: metric('订单满足率', 'orders', pick(key)) };
  if (key === 'amendment') {
    const rows = pick(key);
    const all = ratio(complete(rows, 'numerator'), complete(rows, 'denominator'));
    const sample = ratio(known(rows, 'sample_numerator'), known(rows, 'sample_denominator'));
    const partial =
      all === null ||
      (known(rows, 'invalid') ?? 0) > 0 ||
      (known(rows, 'unknown_quantity') ?? 0) > 0;
    return partial
      ? { value: sample, note: sample === null ? undefined : '可判定样本' }
      : { value: all };
  }
  const date =
    inventoryScope === 'all'
      ? source('base') && source('base') === source('branch')
        ? source('base')
        : undefined
      : source(inventoryScope);
  const rows = date
    ? inventoryScope === 'all'
      ? [...pick('base'), ...pick('branch')]
      : pick(inventoryScope)
    : [];
  const stock = known(rows, 'inventory'),
    large = known(rows, 'older_qty');
  const oldCoverage =
    (known(rows, 'unknown_age_qty') ?? 0) + (known(rows, 'unknown_older_rows') ?? 0);
  const unknownStock = (known(rows, 'unknown_inventory_rows') ?? 0) > 0;
  const note =
    inventoryScope === 'all' && !date && (source('base') || source('branch'))
      ? '所选期间内暂无基地与分仓的同日快照'
      : undefined;
  switch (key) {
    case 'inventory':
      return { value: stock, date, note: unknownStock ? '已知数量' : note };
    case 'age':
      return { value: ratio(known(rows, 'age_sum'), known(rows, 'age_qty'), 1), date, note };
    case 'stockValue':
      return {
        value: known(rows, 'stock_value'),
        date,
        note:
          inventoryScope !== 'customer'
            ? '库存金额来源仅覆盖客户库存'
            : (known(rows, 'unknown_value_rows') ?? 0) > 0
              ? '已知金额'
              : note,
      };
    case 'freshness': {
      const share = ratio(large, stock);
      return {
        value: share === null || share < 0 || share > 100 ? null : 100 - share,
        date,
        note: unknownStock ? '按已知库存测算' : oldCoverage > 0 ? '部分货龄，测算上限' : note,
      };
    }
    case 'largeDate':
      return { value: large, date, note: oldCoverage > 0 ? '已知数量' : note };
  }
}

export function comparisonPeriods(period: DashboardPeriod) {
  const { view, range } = period;
  const shift = (day: string, months: number) => {
    const start = shiftMonth(day, months);
    const last = shiftDay(shiftMonth(start, 1), -1);
    return (
      start.slice(0, 8) +
      String(Math.min(Number(day.slice(-2)), Number(last.slice(-2)))).padStart(2, '0')
    );
  };
  const remap = (move: (day: string) => string): DashboardPeriod => ({
    view,
    range: { from: move(range.from), to: move(range.to) },
  });
  return view === 'year'
    ? [
        { label: '前年同期', period: remap((day) => shift(day, -24)) },
        { label: '去年同期', period: remap((day) => shift(day, -12)) },
      ]
    : [
        {
          label: view === 'month' ? '去年同月同期' : view === 'week' ? '去年同期' : '去年同日',
          period: remap((day) => shift(day, -12)),
        },
        {
          label: view === 'month' ? '上月同期' : view === 'week' ? '上周同期' : '前一日',
          period: remap((day) =>
            view === 'month' ? shift(day, -1) : shiftDay(day, view === 'week' ? -7 : -1),
          ),
        },
      ];
}
