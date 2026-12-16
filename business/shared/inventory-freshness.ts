import { createAgentQueries } from './agent-query';
import { businessDay } from './business-day';
import { parseDailySummarySnapshot } from './daily-summary';
import { agentSqlConfig, type AgentSqlConfig } from './sql-config';

export function watchInventoryBatch(
  config: AgentSqlConfig,
  queryId: string,
  displayed: string,
  refresh: () => void,
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(displayed)) return;
  const controller = new AbortController();
  let nextCheck = 0;
  let checking = false;
  const check = async () => {
    const today = businessDay();
    if (
      checking ||
      document.hidden ||
      displayed >= today ||
      Date.now() < nextCheck ||
      Date.now() < Date.parse(today + 'T09:00:00+08:00')
    )
      return;
    checking = true;
    nextCheck = Date.now() + 300000;
    try {
      const source = agentSqlConfig(config);
      const result = await createAgentQueries(source, undefined, { freshAfter: Date.now() }).read(
        queryId,
        {},
        {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
          requiredColumns: source.queries[queryId].resultColumns,
        },
      );
      const batch = parseDailySummarySnapshot(result);
      if (
        !controller.signal.aborted &&
        batch.kind === 'ready' &&
        batch.planScopeLocked &&
        batch.businessDate <= today &&
        batch.stockDate > displayed
      )
        refresh();
    } catch {
      return;
    } finally {
      checking = false;
    }
  };
  const timer = window.setInterval(check, 60000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  void check();
  return () => {
    controller.abort();
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('focus', check);
  };
}
