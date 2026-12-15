import { refreshConfiguredQueries } from './query-cache';
import { useQueryIdentity } from './use-query-identity';
import { useEffect, useState, useRef } from 'react';
import type { FcCycleRule } from './fc-cycle-rules';
import { isInventoryTransportFailure } from './query-error.js';
import { readConfiguredOverview } from './configured-overview';
import type { AgentSqlConfig } from './sql-config';
export function useConfiguredOverview(
  config: AgentSqlConfig,
  date: string,
  customer: string,
  revision: number,
  onRead?: (data: any) => void,
  cycleDays?: number,
  viewIds?: readonly string[],
  fcCycleRules?: FcCycleRule[],
  warehouseCode?: string,
  fcCycleWarehouse?: string,
  warehouseCodes?: string[],
  enabled = true,
  batchId?: string,
  branchOrdersAsOf?: string,
) {
  const identity = useQueryIdentity();
  const previousRevision = useRef(revision);
  if (previousRevision.current !== revision) {
    if (config.agentId !== 'inventory-fc') refreshConfiguredQueries();
    previousRevision.current = revision;
  }
  const retainsDuringRefresh =
    config.agentId === 'inventory-qll' || config.agentId === 'inventory-fc';
  const scopeKey = JSON.stringify([
    identity,
    retainsDuringRefresh ? null : revision,
    config.agentId,
    viewIds,
    date,
    batchId,
    branchOrdersAsOf,
    customer,
    cycleDays,
    fcCycleRules,
    warehouseCode,
    JSON.stringify(warehouseCodes),
    fcCycleWarehouse,
  ]);
  const [state, setState] = useState<any>({ key: scopeKey, parts: {}, busy: true, errors: [] });
  const completed = useRef<{ key: string; revision: number; parts: Record<string, any> } | null>(
    null,
  );
  useEffect(() => {
    if (!enabled) return;
    if (
      config.agentId === 'inventory-fc' &&
      state.key === scopeKey &&
      !state.busy &&
      completed.current?.key === scopeKey &&
      completed.current.revision === revision
    )
      return;
    const controller = new AbortController();
    let previous =
      retainsDuringRefresh && completed.current?.key === scopeKey ? completed.current : null;
    setState({ key: scopeKey, parts: previous?.parts ?? {}, busy: true, errors: [] });
    const clearRetained = (parts: Record<string, any>) => {
      const hardFailure = Object.values(parts).some(
        (part) =>
          part.error && !isInventoryTransportFailure({ code: part.errorCode, message: part.error }),
      );
      if (hardFailure) {
        previous = null;
        completed.current = null;
      }
    };
    void readConfiguredOverview(config, date, customer, {
      signal: controller.signal,
      cycleDays,
      fcCycleRules,
      warehouseCode,
      warehouseCodes,
      fcCycleWarehouse,
      viewIds,
      branchOrdersAsOf,
      onProgress: (parts) => {
        if (controller.signal.aborted) return;
        clearRetained(parts);
        if (previous) return;
        setState({
          key: scopeKey,
          parts,
          busy: true,
          errors: Object.values(parts)
            .map((part) => part.error)
            .filter(Boolean),
        });
      },
    })
      .then((parts) => {
        if (controller.signal.aborted) return;
        clearRetained(parts);
        const errors = Object.values(parts)
          .map((part) => part.error)
          .filter(Boolean);
        const restored = errors.length > 0 && previous;
        const visible = restored ? restored.parts : parts;
        if (
          !errors.length &&
          Object.values(parts).some((part) => part.snapshotDate && part.summary)
        )
          completed.current = { key: scopeKey, revision, parts };
        setState({
          key: scopeKey,
          parts: visible,
          busy: false,
          errors: restored ? ['刷新暂未成功，继续显示上一次读取的库存快照。', ...errors] : errors,
        });
        onRead?.({
          status:
            errors.length || Object.values(parts).some((part) => part.partial)
              ? 'partial'
              : 'available',
          date,
          customer,
          warehouseCode,
          warehouseCodes,
          overview: visible,
          cycleDays,
          coverage: '各来源独立统计；基地库存不等于全链库存，累计订单不等于当前待发',
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          if (!isInventoryTransportFailure(e)) {
            previous = null;
            completed.current = null;
          }
          setState({
            key: scopeKey,
            parts: previous?.parts ?? {},
            busy: false,
            errors: previous
              ? ['刷新暂未成功，继续显示上一次读取的库存快照。', e.message]
              : [e.message],
          });
          onRead?.({ status: 'failed', date, customer, error: e.message });
        }
      });
    return () => controller.abort();
  }, [
    identity,
    config.agentId,
    JSON.stringify(viewIds),
    date,
    customer,
    revision,
    cycleDays,
    JSON.stringify(fcCycleRules),
    warehouseCode,
    JSON.stringify(warehouseCodes),
    fcCycleWarehouse,
    enabled,
    batchId,
    branchOrdersAsOf,
  ]);
  return state.key === scopeKey ? state : { parts: {}, busy: true, errors: [] };
}
