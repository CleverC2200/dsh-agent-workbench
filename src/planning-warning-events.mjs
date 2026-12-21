export function planningWarningEvents(events, taskId, run) {
  if (!['成功', '部分成功'].includes(run.status)) return [];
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
