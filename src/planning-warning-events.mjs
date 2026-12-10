export function planningWarningEvents(events, taskId, run) {
  if (run.status !== '成功') return [];
  return events
    .filter((event) => event.monitorId === taskId && event.history?.[0]?.runId === run.id)
    .map(({ id, scope, scopeType, metricName, value, unit, level, cutoff, first, range }) => ({
      id,
      scope,
      scopeType,
      metricName,
      value,
      unit,
      level,
      cutoff,
      first,
      range,
    }));
}
