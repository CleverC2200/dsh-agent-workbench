import { plannedTurnover } from './base-planned-turnover';
import { mergeFcOverviews } from './fc-overview-merge';
import { createAgentQueries } from './agent-query';
import type { FcCycleRule } from './fc-cycle-rules';
import { readConfiguredFacts, type FactInput } from './configured-facts';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';
import { readCurrentShortage } from './current-shortage';
import { readGroupedOrderOverview } from './grouped-order-overview';
import { publishedBasePlan } from './qll-base-plan';
import { qllPublishedDate } from './qll-published-date';

export { businessDay } from './business-day';
export function knownNumber(value: unknown): number | null {
  return value == null || String(value).trim() === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value);
}
export function completeValue(summary: any, field: string) {
  return Number(summary?.['missing_' + field]) > 0 ? null : knownNumber(summary?.[field]);
}

export function completeCount(summary: any, field: string, missingFields: string[] = []) {
  const value = knownNumber(summary?.[field]);
  return value !== null &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    missingFields.every((key) => knownNumber(summary?.[key]) === 0)
    ? value
    : null;
}

export function fulfillmentPercent(summary: any) {
  const value = completeValue(summary, 'fulfillment_rate');
  return value == null ? null : value * 100;
}

export async function readConfiguredOverview(
  config: AgentSqlConfig,
  asOf: string,
  customer = '',
  options: {
    signal?: AbortSignal;
    viewIds?: readonly string[];
    cycleDays?: number;
    fcCycleRules?: FcCycleRule[];
    warehouseCode?: string;
    warehouseCodes?: string[];
    fcCycleWarehouse?: string;
    branchOrdersAsOf?: string;
    execute?: any;
    onProgress?: (parts: Record<string, any>) => void;
  } = {},
): Promise<Record<string, any>> {
  if (options.warehouseCodes?.length) {
    const groups = await Promise.all(
      [...new Set(options.warehouseCodes)].map((warehouseCode) =>
        readConfiguredOverview(config, asOf, customer, {
          ...options,
          warehouseCodes: undefined,
          warehouseCode,
          onProgress: undefined,
        }),
      ),
    );
    options.signal?.throwIfAborted();
    const merged = mergeFcOverviews(groups);
    options.onProgress?.(merged);
    return merged;
  }
  const callerConfig = config;
  config = agentSqlConfig(config);
  const planCache =
    config.agentId === 'inventory-qll'
      ? publishedBasePlan(options.execute ? callerConfig : config, options.execute)
      : undefined;
  const requestedAsOf = asOf;
  let publicationError: unknown;
  try {
    asOf = await qllPublishedDate(config, asOf, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    publicationError = error;
  }
  const readDateFor = (id: string) =>
    config.agentId === 'inventory-fc' && id === 'orders'
      ? (options.branchOrdersAsOf ?? asOf)
      : id.startsWith('channel-') ||
          (config.agentId === 'inventory-qll' && id === 'factory-overview')
        ? requestedAsOf
        : asOf;
  const ids: string[] = [
    ...(options.viewIds ??
      config.overviewViewIds ??
      (config.agentId === 'inventory-fc'
        ? ['orders', 'plan']
        : config.agentId === 'inventory-qll'
          ? ['base', 'orders']
          : ['customer'])),
  ];
  const snapshotReads = new Map<string, Promise<any>>();
  const scopeReads = new Map<string, Promise<any>>();
  if (config.queries?.['current-shortage.summary']) ids.push('current-shortage');
  const priority = [
    'health',
    'branch-stock',
    'current-shortage',
    'factory-overview',
    'branch-overview',
  ];
  ids.sort((a, b) => {
    const rank = (id: string) => {
      const at = priority.indexOf(id);
      return at < 0 ? priority.length : at;
    };
    return rank(a) - rank(b);
  });
  const parts: Record<string, any> = {},
    versions = new Set<unknown>();
  let invalid: Error | undefined;
  const publish = (id: string, part: any) => {
    options.signal?.throwIfAborted();
    if (part.configVersion) versions.add(part.configVersion);
    if (versions.size > 1)
      invalid = Object.assign(Error('读取期间配置发生变化，请刷新'), {
        code: 'QUERY_CONFIG_CHANGED',
      });
    if (invalid) throw invalid;
    parts[id] = {
      ...part,
      readDate: readDateFor(id),
    };
    const replenishment = parts.replenishment;
    if (replenishment?.summary && config.queries[replenishment.queryId]?.orderCountFromOverview) {
      const orders = parts['current-shortage'];
      const count = knownNumber(orders?.rows?.[0]?.replenishment_shortage_sku_count);
      const sameSnapshot =
        !orders?.error &&
        orders?.rows?.length === 1 &&
        typeof replenishment.snapshotDate === 'string' &&
        orders.snapshotDate === replenishment.snapshotDate;
      parts.replenishment = {
        ...replenishment,
        summary: {
          ...replenishment.summary,
          known_shortage_sku_count:
            sameSnapshot && count !== null && Number.isSafeInteger(count) && count >= 0
              ? count
              : null,
        },
      };
    }
    options.onProgress?.({ ...parts });
  };
  const fromResult = (result: any) =>
    result.summaryError
      ? { error: result.summaryError.message, errorCode: result.summaryError.code }
      : {
          summary: result.summary,
          total: result.total,
          snapshotDate: result.snapshotDate,
          period: result.period,
          inventoryVersion: result.parameters?.inventory_version,
          configVersion: result.configVersion,
          queryId: result.queryId,
        };
  let quickStockFailure: { error: string; errorCode?: string; partial: true } | undefined;
  const quickStock = (async () => {
    if (publicationError) return;
    if (config.overviewQuickStock && ids.some((id) => ['health', 'branch-stock'].includes(id))) {
      try {
        const result = await createAgentQueries(config, options.execute, {
          businessDate: config.agentId === 'inventory-qll' ? asOf : undefined,
          individualReads: true,
        }).read(
          config.overviewQuickStock,
          { as_of: asOf },
          {
            signal: options.signal,
            requiredColumns: config.queries[config.overviewQuickStock].resultColumns,
          },
        );
        for (const row of result.rows) {
          const id =
            row.location_type === '基地'
              ? 'health'
              : row.location_type === '分仓'
                ? 'branch-stock'
                : undefined;
          if (!id || !ids.includes(id)) continue;
          const { location_type: _type, snapshot_date: snapshotDate, ...summary } = row;
          const instant =
            typeof snapshotDate === 'string' ? Date.parse(snapshotDate + 'T00:00:00Z') : NaN;
          if (
            !Number.isFinite(instant) ||
            new Date(instant).toISOString().slice(0, 10) !== snapshotDate ||
            snapshotDate > asOf
          ) {
            publish(id, { error: '库存快照无效', partial: true });
            continue;
          }
          publish(id, {
            summary,
            snapshotDate,
            total: Number(row.row_count),
            configVersion: result.configVersion,
          });
          const snapshotId = id === 'health' ? 'source.health-date' : 'source.branch-stock-date';
          snapshotReads.set(
            JSON.stringify([config.agentId, snapshotId, { as_of: asOf }]),
            Promise.resolve({ ...result, rows: [{ day: snapshotDate }] }),
          );
        }
      } catch (error: any) {
        if (options.signal?.aborted || error.code === 'QUERY_CONFIG_CHANGED') throw error;
        quickStockFailure = { error: error.message, errorCode: error.code, partial: true };
      }
    }
  })();
  const groupedOrders = new Map<string, ReturnType<typeof readGroupedOrderOverview>>();
  await Promise.all(
    ids.map(async (id) => {
      let part: any;
      const view = config.sourceViews?.views.find((view: any) => view.id === id);

      try {
        if (publicationError && !id.startsWith('channel-')) throw publicationError;
        if (
          id === 'base' &&
          config.agentId === 'inventory-qll' &&
          config.queries['summary.base-turnover']
        ) {
          const client = createAgentQueries(config, options.execute, {
            businessDate: asOf,
          });
          const batch = await client.snapshot({ signal: options.signal });
          if (batch.kind === 'ready' && batch.businessDate === asOf) {
            const queryId = 'summary.base-turnover';
            const result = await client.read(
              queryId,
              {
                summary_batch_id: batch.batchId,
                stock_date: batch.stockDate,
                stock_month: batch.stockDate.slice(0, 7) + '-01',
              },
              {
                signal: options.signal,
                requiredColumns: config.queries[queryId].resultColumns,
              },
            );
            if (result.rows.length !== 1)
              throw Object.assign(Error('本批次缺少唯一的基地计划版本'), {
                code: 'INVALID_PLAN_SCOPE',
              });
            planCache?.remember(batch.batchId, result.rows);
            const row = result.rows[0];
            const turnover = plannedTurnover([row], row.month, false);
            publish(id, {
              summary: {
                matched_turnover_inventory: turnover.turn === null ? null : turnover.inventory,
                matched_turnover_demand: turnover.demand,
              },
              snapshotDate: batch.stockDate,
              turnoverNote:
                (knownNumber(row.month_start_plan_count) ?? 0) > 0
                  ? '基地周转包含沿用月初日均需求的 SKU，按同口径月初销售计划计算。'
                  : turnover.turn === null &&
                      turnover.covered > 0 &&
                      knownNumber(row.sales_plan_qty) === 0 &&
                      knownNumber(row.sales_plan_covered) === 0
                    ? `${row.month.slice(0, 7)} ${row.inventory_version}版已匹配的销售计划量为 0，基地和全链周转天数暂无法计算。`
                    : undefined,
              inventoryVersion: row.inventory_version,
              configVersion: result.configVersion,
              queryId,
            });
            return;
          }
        }
        if (
          ['health', 'branch-stock'].includes(id) ||
          ['source.health-date', 'source.branch-stock-date'].includes(view?.snapshotQuery)
        ) {
          if (config.overviewQuickStock) await quickStock;
          if (
            quickStockFailure &&
            (config.agentId === 'inventory-qll' || ['health', 'branch-stock'].includes(id))
          ) {
            publish(id, quickStockFailure);
            return;
          }
        }
        if (id === 'current-shortage') {
          const result = await readCurrentShortage(
            config,
            config.agentId === 'inventory-fc' && config.queries['current-shortage.overview']
              ? 'current-shortage.overview'
              : id + '.summary',
            options.warehouseCode ? { warehouse_code: options.warehouseCode } : {},
            options,
          );
          part = {
            rows: result.rows,
            partial: result.partial,
            configVersion: result.configVersion,
            snapshotDate: result.rows[0]?.snapshot_date,
          };
        } else if (config.overviewOrderGroups?.views[id] && !customer && !options.warehouseCode) {
          const day = readDateFor(id);
          let group = groupedOrders.get(day);
          if (!group) {
            const viewIds = Object.keys(config.overviewOrderGroups.views).filter(
              (viewId) => readDateFor(viewId) === day,
            );
            group = readGroupedOrderOverview(config, day, { ...options, viewIds });
            groupedOrders.set(day, group);
          }
          part = (await group)[id];
        } else {
          const input: FactInput = {
            asOf: config.agentId === 'inventory-qll' ? requestedAsOf : readDateFor(id),
            customer,
            cycleDays: options.cycleDays,
            fcCycleRules: options.fcCycleRules,
            fcCycleWarehouse: options.fcCycleWarehouse,
            filters:
              options.warehouseCode && config.agentId === 'inventory-fc'
                ? { warehouse_code: options.warehouseCode }
                : id === 'customer' && customer
                  ? { customer }
                  : {},
          };
          const readOptions = { ...options, snapshotReads, scopeReads, summaryOnly: true };

          if (view?.inventorySummaryId && !parts[id]?.summary) {
            const inventory = await readConfiguredFacts(config, id, input, {
              ...readOptions,
              inventoryOnly: true,
            });
            publish(id, fromResult(inventory));
          }
          part = fromResult(await readConfiguredFacts(config, id, input, readOptions));
        }
      } catch (e: any) {
        if (options.signal?.aborted) throw e;
        if (e.code === 'QUERY_CONFIG_CHANGED') invalid = e;
        part = { ...parts[id], error: e.message, errorCode: e.code, partial: true };
      }
      publish(id, part);
    }),
  );
  options.signal?.throwIfAborted();
  const stock = parts['branch-stock'];
  if (
    config.agentId === 'inventory-fc' &&
    config.queries['branch.age-boundaries'] &&
    stock?.snapshotDate &&
    stock.summary &&
    !stock.error
  ) {
    const current = { ...stock.summary };
    const lower = knownNumber(current.overaged_qty);
    const upper = knownNumber(current.stagnant_qty);
    if (lower !== null && upper !== null && lower >= upper && upper >= 0) {
      if (upper === 0) current.days91_plus_qty = 0;
      else {
        try {
          const result = await createAgentQueries(config, options.execute).read(
            'branch.age-boundaries',
            { stat_date: stock.snapshotDate, warehouse_code: options.warehouseCode || null },
            {
              signal: options.signal,
              requiredColumns: config.queries['branch.age-boundaries'].resultColumns,
            },
          );
          if (
            stock.configVersion &&
            result.configVersion &&
            stock.configVersion !== result.configVersion
          )
            throw Object.assign(Error('查询期间配置已更新'), { code: 'QUERY_CONFIG_CHANGED' });
          const row = result.rows[0];
          const strict = knownNumber(row?.days91_plus_qty);
          if (
            result.rows.length === 1 &&
            Number(row.batch_count) > 0 &&
            strict !== null &&
            strict >= 0 &&
            strict <= upper &&
            knownNumber(row.days60_plus_qty) === lower &&
            knownNumber(row.days90_plus_qty) === upper
          ) {
            current.days91_plus_qty = strict;
          } else stock.ageBoundaryError = '同日批次货龄与库存汇总不一致';
        } catch (error: any) {
          options.signal?.throwIfAborted();
          stock.ageBoundaryError = error.message;
          stock.ageBoundaryErrorCode = error.code;
        }
      }
      publish('branch-stock', { ...stock, summary: { ...current } });
    }
  }
  return parts;
}
