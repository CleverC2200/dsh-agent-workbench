import { transientConnectionResponse } from './business-page-connection.ts';
let activeReads = 0;
const queuedReads: Array<() => void> = [];

function scheduleRead<T>(execute: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      const index = queuedReads.indexOf(start);
      if (index >= 0) queuedReads.splice(index, 1);
      reject(signal.reason);
    };
    const start = () => {
      signal.removeEventListener('abort', abort);
      activeReads++;
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return execute();
        })
        .then(resolve, reject)
        .finally(() => {
          activeReads--;
          while (activeReads < 3 && queuedReads.length) queuedReads.shift()!();
        });
    };
    if (signal.aborted) return reject(signal.reason);
    if (activeReads < 3) start();
    else {
      queuedReads.push(start);
      signal.addEventListener('abort', abort, { once: true });
    }
  });
}

export function createPageRequest(fetcher?: typeof fetch) {
  return (operation: string, input: object, signal: AbortSignal): Promise<any> => {
    const execute = async () => {
      const response = await (fetcher ?? fetch)('/api/agent-workbench/page', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, ...input }),
        signal,
      });
      if (!response.ok) {
        const value = await response.json().catch(() => null);
        const temporary = transientConnectionResponse(response);
        if (!temporary && operation !== 'open' && operation !== 'open-view')
          signal.throwIfAborted();
        throw Object.assign(
          Error(
            value?.error ??
              response.headers?.get('X-Workbench-Connection-Error') ??
              'PAGE_REQUEST_FAILED',
          ),
          {
            code: value?.code,
            ...(temporary ? { temporaryConnection: true } : {}),
            status: response.status,
          },
        );
      }
      const value = await response.json();
      if (operation !== 'open' && operation !== 'open-view') signal.throwIfAborted();
      return value;
    };
    return operation === 'sql' ||
      (operation === 'read-view' && 'method' in input && input.method === 'sql')
      ? scheduleRead(execute, signal)
      : execute();
  };
}
