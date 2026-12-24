import { createAgentQueries, type ConfiguredExecution } from './agent-query';
import type { AgentSqlConfig } from './sql-config';
import { configuredQueryFreshAfter } from './query-cache';
import { publishedBasePlan } from './qll-base-plan';
import { qllPublishedDate } from './qll-published-date';
import { readConfiguredTargetScope, targetPlanVersionsQuery } from './configured-target-scope';

export type ChainLayer = 'base' | 'branch' | 'customer';
export type TreeRow = Record<string, any> & {
  node_key: string;
  node_name: string;
};
export const layerLabels: Record<ChainLayer, string> = {
  base: '基地',
  branch: '分仓',
  customer: '渠道',
};
export const turnoverLevels = ['全部', '严重', '预警', '健康', '无目标'];

export function turnoverRanks(rows: TreeRow[]) {
  const ranks = new Map<string, number>();
  for (const row of rows) {
    let pairs: unknown = row.sku_risks;
    if (typeof pairs === 'string') {
      try {
        pairs = JSON.parse(pairs);
      } catch {
        return null;
      }
    }
    if (!Array.isArray(pairs) || !pairs.length || pairs.length !== Number(row.risk_size))
      return null;
    for (const pair of pairs) {
      if (typeof pair !== 'string') return null;
      const match = /^([^,:]+):([1-4])$/.exec(pair);
      if (!match) return null;
      ranks.set(match[1], Math.min(ranks.get(match[1]) ?? 4, Number(match[2])));
    }
  }
  return ranks;
}
export const treeRisks = [
  '全部',
  '缺货',
  '库存偏低',
  '库存偏高',
  '滞库',
  '预警',
  '无目标',
  '待核实',
  '正常',
];
const shift = (day: string, count: number) => {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
};
export const treeNumber = (value: unknown): number | null =>
  value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
export function treeRatio(numerator: unknown, denominator: unknown) {
  const n = treeNumber(numerator),
    d = treeNumber(denominator);
  return n === null || d === null || d <= 0 ? null : n / d;
}

export function categoryTreeReader(
  config: AgentSqlConfig,
  execute?: ConfiguredExecution,
  shareOverviewPlan = false,
) {
  return async (
    layer: ChainLayer,
    input: {
      date: string;
      level: 'category' | 'organization' | 'sku';
      category?: string;
      organization?: string;
      page?: number;
      pageSize?: number;
      organizationSearch?: string;
      search?: string;
      risk?: string;
      snapshot?: string;
    },
    signal: AbortSignal,
  ) => {
    const freshAfter = configuredQueryFreshAfter();
    const requestedDate = input.date;
    if (layer !== 'customer')
      input = {
        ...input,
        date: await qllPublishedDate(config, input.date, { execute, signal }),
      };
    const client = createAgentQueries(config, execute, {
      freshAfter,
      businessDate: input.date,
    });
    let id = `category-tree.${layer}`;
    const query = client.config.queries[id];
    if (!query) throw Error('品类下钻查询未装载，请更新全链库存插件');
    let snapshot = input.snapshot;
    if (!snapshot && layer !== 'customer' && config.dailySummary && query.summaryRoute) {
      const batch = await client.snapshot({ signal });
      if (batch.kind === 'ready' && batch.businessDate === input.date) snapshot = batch.stockDate;
    }
    if (!snapshot) {
      const quick = layer !== 'customer' && config.overviewQuickStock;
      const source =
        quick ||
        (layer === 'customer'
          ? 'source.dealer-stock-date'
          : layer === 'branch'
            ? 'source.branch-stock-date'
            : 'source.health-date');
      const result = await client.read(
        source,
        { as_of: input.date },
        {
          signal,
          requiredColumns:
            config.queries[source].snapshotRequiredColumns ?? config.queries[source].resultColumns,
        },
      );
      snapshot = quick
        ? result.rows.find((row) => row.location_type === layerLabels[layer])?.snapshot_date
        : result.rows[0]?.day?.slice(0, 10);
      if (snapshot && (!/^20\d{2}-\d{2}-\d{2}$/.test(snapshot) || snapshot > input.date))
        throw Object.assign(Error('库存快照日期无效'), {
          code: 'INVALID_SOURCE_DATE',
        });
    }
    if (!snapshot)
      return {
        rows: [] as TreeRow[],
        hasNext: false,
        snapshot: undefined,
        readDate: input.date,
      };
    const values: Record<string, any> = {};
    for (const [key, spec] of Object.entries(query.parameterSpec) as [string, any][]) {
      let value = structuredClone(query.request.parameters[key]);
      if (['month', 'order_start'].includes(spec.name)) value = input.date.slice(0, 7) + '-01';
      if (spec.name === 'stock_month') value = snapshot.slice(0, 7) + '-01';
      if (['stock_date', 'stat_date'].includes(spec.name)) value = snapshot;
      if (['order_end_exclusive', 'shipment_end_exclusive'].includes(spec.name))
        value = shift(input.date, 1);
      if (spec.name === 'rolling_start') value = shift(input.date, -29);
      if (spec.name === 'batch_rolling_start') value = shift(input.date, -29);
      if (spec.name === 'batch_end_exclusive') value = shift(input.date, 1);
      if (spec.format === 'YYYYMMDD') value = value.replaceAll('-', '');
      if (spec.format === 'YYYYMM') value = value.slice(0, 7).replace('-', '');
      values[spec.name] = value;
    }
    if (
      layer === 'base' &&
      config.dailySummary &&
      (client.config.queries[targetPlanVersionsQuery] ||
        (await client.snapshot({ signal })).kind === 'ready')
    ) {
      const planQuery = client.config.queries['summary.base-plan'];
      const batch = await client.snapshot({ signal });
      let plan;
      if (
        planQuery &&
        batch.kind === 'ready' &&
        batch.businessDate === input.date &&
        batch.stockDate === snapshot
      ) {
        const planConfig = execute ? config : client.config;
        const published = publishedBasePlan(planConfig, execute, freshAfter);
        plan = published.get(batch.batchId);
        if (!plan) {
          const useTurnover = shareOverviewPlan && client.config.queries['summary.base-turnover'];
          const planId = useTurnover ? 'summary.base-turnover' : 'summary.base-plan';
          const planInputs = useTurnover
            ? {
                summary_batch_id: batch.batchId,
                stock_date: batch.stockDate,
                stock_month: batch.stockDate.slice(0, 7) + '-01',
              }
            : { summary_batch_id: batch.batchId };
          const result = await client.read(planId, planInputs, {
            signal,
            requiredColumns: client.config.queries[planId].resultColumns,
          });
          plan = published.remember(batch.batchId, result.rows);
        }
        if (!plan)
          throw Object.assign(Error('本批次暂无可用目标计划版本'), {
            code: 'SUMMARY_NOT_AVAILABLE',
          });
        if (plan.month !== batch.targetMonth) {
          id = 'snapshot.category-tree.base';
          values.summary_batch_id = batch.batchId;
        }
      }
      if (plan) {
        values.month = plan.month;
        values.inventory_version = plan.inventory_version;
      } else {
        const targetScope = await readConfiguredTargetScope(client, requestedDate, signal);
        values.month = targetScope.targetMonth;
        values.inventory_version = targetScope.inventoryVersion;
      }
    }
    const pageSize = input.pageSize ?? 10;
    const contains = (value?: string) =>
      value?.trim() ? `%${value.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
    Object.assign(values, {
      level: input.level,
      parent_category: input.category ?? null,
      parent_organization: input.organization ?? null,
      tree_search: contains(input.search),
      tree_organization_search: contains(input.organizationSearch),
      tree_risk: input.level === 'sku' && input.risk ? input.risk : null,
      page_size: pageSize + 1,
      offset: ((input.page ?? 1) - 1) * pageSize,
    });

    if (input.category && input.category !== '未分类') {
      if (layer === 'branch') values.category = input.category;
      else if (layer === 'base') {
        values.category_mode = 'equal';
        values.category = input.category;
      }
    }
    if (input.organization && input.organization !== '未归属') {
      if (layer === 'base') {
        values.bases_enabled = true;
        values.bases = [input.organization];
      } else if (layer === 'branch') values.warehouse_code = input.organization;
    }
    const result = await client.read(id, values, {
      signal,
      requiredColumns: query.resultColumns.filter((column) => column !== 'tree_total'),
    });
    const reportedCount = treeNumber(result.rows[0]?.tree_total);
    const minimum = ((input.page ?? 1) - 1) * pageSize + result.rows.length;
    const totalCount =
      reportedCount !== null && reportedCount >= minimum
        ? reportedCount
        : result.rows.length <= pageSize
          ? minimum
          : undefined;
    return {
      totalCount,
      rows: result.rows.slice(0, pageSize) as TreeRow[],
      hasNext: result.rows.length > pageSize,
      snapshot,
      readDate: input.date,
      targetMonth: typeof values.month === 'string' ? values.month : undefined,
      targetVersion:
        typeof values.inventory_version === 'string' ? values.inventory_version : undefined,
    };
  };
}

export function categorySummary(category: string, layers: Partial<Record<ChainLayer, TreeRow[]>>) {
  const row = (layer: ChainLayer) => layers[layer]?.find((r) => r.node_key === category);
  const value = (layer: ChainLayer, field: string) =>
    layers[layer] === undefined ? null : row(layer) ? treeNumber(row(layer)![field]) : 0;
  const baseDate = row('base')?.source_date;
  const branchDate = row('branch')?.source_date;
  const sameDay = !baseDate || !branchDate || baseDate === branchDate;
  const sum = (field: string) => {
    const base = value('base', field),
      branch = value('branch', field);
    return !sameDay || base === null || branch === null ? null : base + branch;
  };
  const base = row('base');
  const branch = row('branch');
  const ranks = Object.values(layers)
    .flatMap(
      (rows) =>
        rows?.filter((r) => r.node_key === category).map((r) => treeNumber(r.risk_rank)) ?? [],
    )
    .filter((n): n is number => n !== null);
  return {
    riskSources: sameDay && layers.base && layers.branch ? [base, branch].filter(Boolean) : [],
    node_key: category,
    node_name: category,
    inventory: sum('inventory'),
    base_inventory: value('base', 'inventory'),
    branch_inventory: value('branch', 'inventory'),
    customer_inventory: value('customer', 'inventory'),
    age_qty: sum('age_qty'),
    age_sum: sum('age_sum'),
    base_overaged: value('base', 'overaged'),
    branch_overaged: value('branch', 'overaged'),
    gap: sum('gap'),
    branch_gap: branch?.gap ?? null,
    branch_target_turnover_qty: branch?.target_turnover_qty,
    branch_target_daily: branch?.target_daily,
    turnover_qty: sum('turnover_qty'),
    daily: sum('daily'),
    target_turnover_qty: sum('target_turnover_qty'),
    target_daily: sum('target_daily'),
    risk_rank: ranks.length ? Math.min(...ranks) : null,
    source_date: [row('base')?.source_date, row('branch')?.source_date].filter(Boolean).sort()[0],
    latest_date: [row('base')?.latest_date, row('branch')?.latest_date]
      .filter(Boolean)
      .sort()
      .at(-1),
  };
}
