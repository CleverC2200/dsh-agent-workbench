export const taskChangesEvent = 'gea:tasks-changed';

export async function requestTaskService<T>(
  operation: 'list' | 'detail' | 'assignees' | 'dispatch' | 'action' | 'pending-count',
  payload: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/gea-proof/tasks/' + operation, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) throw Error('AGED_TASK_HTTP_' + response.status);
  const result = await response.json();
  if (!result.ok) throw Error(result.error?.code ?? 'AGED_TASK_FAILED');
  if (operation === 'dispatch' || operation === 'action')
    window.dispatchEvent(new Event(taskChangesEvent));
  return result.value;
}
