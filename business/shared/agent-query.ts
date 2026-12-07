import { executeDailyBundle } from './daily-summary-bundle';
import { isInventoryTransportFailure } from './query-error.js';
import { historicalChainStock } from './qll-historical-stock';
import { businessDay } from './business-day';
import { inFlightQueries } from './in-flight-query';
import { configuredQueryFreshAfter } from './query-cache';
import { inventoryCacheTtl } from './inventory-cache-policy';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';
import { createQueryClient } from './configured-query-client.mjs';
import {
  dailySummaryQuery,
  parseDailySummarySnapshot,
  type DailySummarySnapshot,
} from './daily-summary';

const sourceFetch = globalThis.fetch?.bind(globalThis);

export type ConfiguredExecution = (
  request: any,
  options: {
    signal?: AbortSignal;
    deferTransportWarning?: boolean;
    queryId: string;
    values: Record<string, unknown>;
  },
) => Promise<any>;

const pageReads = inFlightQueries<any>();
let identityGeneration = 0;
const suppliedReads = new WeakMap<ConfiguredExecution, ReturnType<typeof inFlightQueries<any>>>();
type SummaryRead = {
  snapshot: DailySummarySnapshot;
  preloaded?: { at: number; result: any };
  useIndividualReads?: boolean;
};
type SummaryReads = Map<string, { expiresAt: number; result: Promise<SummaryRead> }>;
const pageSummaries: SummaryReads = new Map();
const suppliedSummaries = new WeakMap<ConfiguredExecution, SummaryReads>();
const branchPageSnapshots = new Map<string | undefined, DailySummarySnapshot>();
if (typeof window !== 'undefined')
  window.addEventListener('gea-identity-changed', () => {
    identityGeneration++;
    branchPageSnapshots.clear();
  });

export function createAgentQueries(
  fallback: AgentSqlConfig,
  execute?: ConfiguredExecution,
  freshness: {
    freshAfter?: number;
    businessDate?: string;
    individualReads?: boolean;
    retryHeadlineTransport?: boolean;
  } = {},
) {
  const config = agentSqlConfig(fallback);
  const isBranchPage =
    config.agentId === 'inventory-fc' && !execute && typeof window !== 'undefined';
  const freshAfter = freshness.freshAfter ?? configuredQueryFreshAfter();
  const individualReads = config.agentId === 'inventory-fc' || freshness.individualReads === true;
  const transport: ConfiguredExecution =
    execute ??
    (async (request, options) => {
      const local =
        typeof document === 'undefined' ? null : document.getElementById('agent-sql-direct');
      if (local) {
        const settings = JSON.parse(local.textContent || '{}');
        if (!/^\/api\/agents\/[a-z-]+\/query$/.test(settings.path))
          throw Error('INVALID_SQL_TRANSPORT');
        if (!sourceFetch) throw Error('SQL_TRANSPORT_UNAVAILABLE');
        const response = await sourceFetch(settings.path, {
          method: 'POST',
          signal: options.signal,
          headers: {
            'Content-Type': 'application/json',
            'X-SQL-Preview': settings.token,
          },
          body: JSON.stringify({
            queryId: options.queryId,
            parameters: options.values,
          }),
        });
        const body = await response.json();
        if (!response.ok) throw Object.assign(Error(body.message || 'DIRECT_SQL_FAILED'), body);
        return body;
      }

      if (typeof window === 'undefined')
        throw Object.assign(Error('请在已连接的工作台页面内查询'), {
          code: 'PAGE_CHANNEL_UNAVAILABLE',
        });
      const { call, ready } = await import('./channel.js');
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          cleanup();
          reject(options.signal?.reason);
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(
            Object.assign(Error('页面尚未连接统一身份，请重新打开'), {
              code: 'PAGE_CHANNEL_UNAVAILABLE',
            }),
          );
        }, 30000);
        const cleanup = () => {
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', abort);
        };
        if (options.signal?.aborted) return abort();
        options.signal?.addEventListener('abort', abort, { once: true });
        ready.then(
          () => {
            cleanup();
            resolve();
          },
          (error) => {
            cleanup();
            reject(error);
          },
        );
      });
      options.signal?.throwIfAborted();
      return call(
        'sql',
        {
          queryId: options.queryId,
          parameters: options.values,
          freshAfter,
        },
        {
          signal: options.signal,
          deferTransportWarning: options.deferTransportWarning,
        },
      );
    });
  const retryHeadline = freshness.retryHeadlineTransport === true;
  const canRetry = (error: unknown) =>
    isInventoryTransportFailure(error) ||
    (retryHeadline &&
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'GEA_SQL_CONNECTION_BUSY');
  const run: ConfiguredExecution = async (request, options) => {
    if (
      (!retryHeadline && config.agentId !== 'inventory-qll') ||
      options.queryId === config.dailySummary?.bundle?.queryId
    )
      return transport(request, options);
    const generation = identityGeneration;
    const refreshGeneration = configuredQueryFreshAfter();
    try {
      const result = await transport(request, {
        ...options,
        deferTransportWarning: true,
      });
      if (!canRetry(result)) return result;
    } catch (error) {
      if (!canRetry(error)) throw error;
    }
    if (retryHeadline) await new Promise((resolve) => setTimeout(resolve, 300));
    options.signal?.throwIfAborted();
    if (generation !== identityGeneration || refreshGeneration !== configuredQueryFreshAfter())
      throw new DOMException('读取已被替换', 'AbortError');
    return transport(request, options);
  };
  let selectedSnapshot: DailySummarySnapshot | undefined;
  let useIndividualReads = individualReads;
  let selectedIdentity = identityGeneration;
  let preloaded: SummaryRead['preloaded'];
  const readBundle = (request: any, options: Parameters<ConfiguredExecution>[1], dispatch = run) =>
    useIndividualReads
      ? dispatch(request, options)
      : executeDailyBundle(
          config,
          selectedSnapshot,
          dispatch,
          execute,
          request,
          options,
          freshAfter,
          preloaded,
        );
  const client =
    config.agentId === 'inventory-qll' && config.dailySummary?.bundle
      ? createQueryClient(config, run, readBundle)
      : createQueryClient(config, readBundle);
  const shared = execute
    ? (suppliedReads.get(execute) ??
      (() => {
        const reads = inFlightQueries<any>();
        suppliedReads.set(execute, reads);
        return reads;
      })())
    : pageReads;
  const summaryReads = execute
    ? (suppliedSummaries.get(execute) ??
      (() => {
        const reads: SummaryReads = new Map();
        suppliedSummaries.set(execute, reads);
        return reads;
      })())
    : pageSummaries;
  const readSnapshot = async (
    scopeSnapshotId?: string,
    businessDate?: string,
    refreshBranchPage = false,
  ): Promise<DailySummarySnapshot> => {
    const readIdentity = identityGeneration;
    if (selectedIdentity !== identityGeneration) {
      selectedSnapshot = undefined;
      preloaded = undefined;
      useIndividualReads = individualReads;
      selectedIdentity = identityGeneration;
    }
    if (isBranchPage && !refreshBranchPage) {
      const pinned = branchPageSnapshots.get(scopeSnapshotId);
      if (pinned) {
        if (!scopeSnapshotId) selectedSnapshot = pinned;
        return pinned;
      }
    }
    if (!scopeSnapshotId && !refreshBranchPage && selectedSnapshot?.kind === 'ready')
      return selectedSnapshot;
    if (!config.dailySummary) return { kind: 'unavailable' };
    const bootstrapId =
      scopeSnapshotId || useIndividualReads
        ? undefined
        : config.dailySummary.bundle?.bootstrapQueryId;
    const snapshotId = scopeSnapshotId ?? bootstrapId ?? config.dailySummary.snapshotQueryId;
    if (typeof snapshotId !== 'string' || !config.queries[snapshotId])
      throw Error('SUMMARY_SNAPSHOT_NOT_CONFIGURED');
    const key = JSON.stringify([
      identityGeneration,
      config.agentId,
      config.queries[snapshotId],
      businessDate,
      businessDay(),
      freshAfter,
    ]);

    let snapshot = summaryReads.get(key);
    if (snapshot && Date.now() >= snapshot.expiresAt) {
      summaryReads.delete(key);
      snapshot = undefined;
    }
    if (!snapshot) {
      const metadataColumns =
        config.queries[scopeSnapshotId ?? config.dailySummary.snapshotQueryId].resultColumns;
      const result = client
        .read(snapshotId, businessDate ? { business_date: businessDate } : {}, {
          requiredColumns: metadataColumns,
        })
        .then((response: any): SummaryRead => {
          if (!bootstrapId) return { snapshot: parseDailySummarySnapshot(response) };
          const metadata = (row: any) =>
            Object.fromEntries(metadataColumns.map((name: string) => [name, row[name]]));
          const rows = response.rows;
          if (!Array.isArray(rows)) throw Error('SUMMARY_SNAPSHOT_INVALID');
          if (
            rows.some(
              (row: any) => JSON.stringify(metadata(row)) !== JSON.stringify(metadata(rows[0])),
            )
          )
            throw Error('SUMMARY_SNAPSHOT_INVALID');
          const businessColumns = (columns: any[] | undefined) =>
            columns?.filter(
              (column) =>
                !metadataColumns.includes(
                  typeof column === 'string'
                    ? column
                    : (column.outputAlias ?? column.alias ?? column.name ?? column.columnName),
                ),
            );
          return {
            snapshot: parseDailySummarySnapshot({
              rows: rows.length ? [metadata(rows[0])] : [],
              configVersion: response.configVersion,
            }),
            preloaded: {
              at: Date.now(),
              result: {
                ...response,
                returnedColumns: businessColumns(response.returnedColumns),
                rejectedColumns: businessColumns(response.rejectedColumns),
              },
            },
          };
        })
        .catch(async (error) => {
          if (!bootstrapId || !isInventoryTransportFailure(error)) throw error;
          const result = await client.read(
            config.dailySummary!.snapshotQueryId,
            {},
            {
              requiredColumns: metadataColumns,
            },
          );
          return { snapshot: parseDailySummarySnapshot(result), useIndividualReads: true };
        });
      snapshot = {
        expiresAt: ['inventory-fc', 'inventory-qll'].includes(config.agentId)
          ? Date.now() + inventoryCacheTtl(config.agentId)
          : Infinity,
        result,
      };
      summaryReads.set(key, snapshot);
      result.catch((error) => {
        const code = error?.failure?.reasonCode ?? error?.code ?? '';

        if (
          /PERMISSION|NOT_PUBLISHED|NO_RETURN_COLUMN_ALLOWED|REQUIRED_COLUMN_UNAVAILABLE/.test(code)
        ) {
          if (config.agentId === 'inventory-qll') {
            const denied = summaryReads.get(key);
            if (denied?.result === result) denied.expiresAt = Date.now() + 45000;
          }
          return;
        }
        if (summaryReads.get(key)?.result === result) summaryReads.delete(key);
      });

      if (summaryReads.size > 32) summaryReads.delete(summaryReads.keys().next().value ?? '');
    }
    const selectedRead = await snapshot.result;
    if (readIdentity !== identityGeneration)
      throw Object.assign(Error('身份已变化，请重新读取当前账号的数据'), {
        code: 'IDENTITY_CHANGED',
      });

    if (selectedRead.snapshot.kind === 'unavailable')
      snapshot.expiresAt = Math.min(snapshot.expiresAt, Date.now() + 45000);
    if (!scopeSnapshotId) {
      const historicalId = config.dailySummary.historicalSnapshotQueryId;
      if (
        historicalId &&
        freshness.businessDate &&
        selectedRead.snapshot.kind === 'ready' &&
        freshness.businessDate < selectedRead.snapshot.businessDate
      ) {
        selectedSnapshot = await readSnapshot(historicalId, freshness.businessDate);
        preloaded = undefined;
        return selectedSnapshot;
      }
      selectedSnapshot = selectedRead.snapshot;
      preloaded = selectedRead.preloaded;
      useIndividualReads ||= selectedRead.useIndividualReads === true;
    }
    return selectedRead.snapshot;
  };
  const selectRead = async (
    id: string,
    values: Record<string, unknown>,
    pageSnapshots?: ReadonlyMap<string | undefined, DailySummarySnapshot>,
  ) => {
    const scoped = config.scopedQueryRoutes?.find((route) => {
      const value = values[route.parameter];
      return (
        typeof value === 'string' &&
        route.values.includes(value) &&
        config.queries[route.prefix + id]
      );
    });
    if (scoped) {
      const queryId = scoped.prefix + id;
      id = queryId;
      values = { ...values, ...config.queries[queryId].inputOverrides };
    }
    if (!config.dailySummary || !config.queries[id]?.summaryRoute) return { id, values };
    const scopeSnapshotId = config.queries[id].summaryRoute.snapshotQueryId;
    const snapshot = pageSnapshots?.get(scopeSnapshotId) ?? (await readSnapshot(scopeSnapshotId));
    if (scopeSnapshotId && snapshot.kind === 'unavailable')
      throw Object.assign(Error('当前范围的汇总数据尚未就绪'), {
        code: 'SUMMARY_NOT_AVAILABLE',
      });
    const selected = dailySummaryQuery(config.queries[id], snapshot, values);
    if (!selected && config.queries[id].summaryRoute.required === true)
      throw Object.assign(Error('当前范围的汇总数据尚未就绪'), {
        code:
          snapshot.kind === 'unavailable' ? 'SUMMARY_NOT_AVAILABLE' : 'SUMMARY_SCOPE_NOT_COVERED',
      });
    return selected ? { id: selected.queryId, values: selected.values } : { id, values };
  };
  return {
    config,
    async snapshot(
      options: {
        signal?: AbortSignal;
        branchPageDay?: string;
        branchScopeSnapshotId?: string;
      } = {},
    ) {
      const generation = identityGeneration;
      options.signal?.throwIfAborted();
      const { branchPageDay, branchScopeSnapshotId } = options;
      const snapshot = await readSnapshot(branchScopeSnapshotId, undefined, Boolean(branchPageDay));
      options.signal?.throwIfAborted();
      if (generation !== identityGeneration)
        throw Object.assign(Error('身份已变化，请重新读取当前账号的数据'), {
          code: 'IDENTITY_CHANGED',
        });
      if (branchPageDay && snapshot.kind === 'ready' && snapshot.businessDate > branchPageDay)
        throw Error('汇总日期晚于当前日期，请核对同步任务');
      if (isBranchPage && branchPageDay) branchPageSnapshots.set(branchScopeSnapshotId, snapshot);
      return structuredClone(snapshot);
    },
    read(id: string, values: Record<string, unknown>, options: any = {}) {
      const generation = identityGeneration;
      const pageSnapshots = isBranchPage ? new Map(branchPageSnapshots) : undefined;
      const key = JSON.stringify([
        identityGeneration,
        config.agentId,
        id,
        config.queries[id],
        freshness.businessDate,
        individualReads,
        values,
        options.requiredColumns,
        freshAfter,
        pageSnapshots &&
          Array.from(pageSnapshots, ([scope, snapshot]) => [
            scope,
            snapshot.kind === 'ready' ? snapshot.batchId : null,
          ]),
      ]);
      return shared(
        key,
        async (signal) => {
          const selected = await selectRead(id, values, pageSnapshots);
          signal?.throwIfAborted();
          if (
            config.agentId === 'inventory-qll' &&
            id === config.overviewQuickStock &&
            selected.id === id &&
            selectedSnapshot?.kind === 'unavailable' &&
            config.queries['overview.stock-on-day'] &&
            typeof values.as_of === 'string'
          ) {
            return historicalChainStock(config, client.read, values.as_of, signal);
          }
          if (
            id === 'category-tree.base' &&
            selected.id === id &&
            selectedSnapshot?.kind === 'unavailable' &&
            config.queries['history.category-tree.base']
          ) {
            const queryId = 'history.category-tree.base';
            const inputs = Object.fromEntries(
              Object.values(config.queries[queryId].parameterSpec).map((p: any) => [
                p.name,
                values[p.name],
              ]),
            );
            return client.read(queryId, inputs, { ...options, signal });
          }
          return client.read(selected.id, selected.values, {
            ...options,
            signal,
          });
        },
        options.signal,
      ).then((result) => {
        if (generation !== identityGeneration)
          throw Object.assign(Error('身份已变化，请重新读取当前账号的数据'), {
            code: 'IDENTITY_CHANGED',
          });
        return structuredClone(result);
      });
    },
    async readAll(id: string, values: Record<string, unknown>, options: any) {
      const generation = identityGeneration;
      const selected = await selectRead(
        id,
        values,
        isBranchPage ? new Map(branchPageSnapshots) : undefined,
      );
      options?.signal?.throwIfAborted();
      const result = await client.readAll(selected.id, selected.values, options);
      if (generation !== identityGeneration)
        throw Object.assign(Error('身份已变化，请重新读取当前账号的数据'), {
          code: 'IDENTITY_CHANGED',
        });
      return result;
    },
  };
}
