import { createAgentQueries, type ConfiguredExecution } from './agent-query';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';

export async function resolveFcDataSnapshot(
  fallback: AgentSqlConfig,
  calendarDay: string,
  options: { signal?: AbortSignal; execute?: ConfiguredExecution } = {},
) {
  const config = agentSqlConfig(fallback);
  if (config.agentId !== 'inventory-fc') throw Error('仅分仓当前工作台可使用汇总业务日期');
  if (!config.dailySummary) return { businessDate: calendarDay, stockDate: null };
  const snapshot = await createAgentQueries(config, options.execute, {
    individualReads: true,
  }).snapshot({ signal: options.signal, branchPageDay: calendarDay });
  if (snapshot.kind === 'unavailable') return { businessDate: calendarDay, stockDate: null };
  return { businessDate: snapshot.businessDate, stockDate: snapshot.stockDate };
}
