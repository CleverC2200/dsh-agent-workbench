import { createConnectionTrace, type ConnectionSink } from './page-connection-log.ts';
import type { ConnectionRecord } from './workbench/api-log-contract.ts';
const retryDelays = [500, 1000];
const transientStatus = new Set([408, 502, 503, 504]);

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, delay);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function transientConnectionResponse(response: Response) {
  return transientStatus.has(response.status) && !response.headers?.has('Retry-After');
}
export function temporaryConnectionFailure(error: unknown) {
  return (
    (error instanceof TypeError &&
      /failed to fetch|networkerror|network request failed|fetch failed/i.test(error.message)) ||
    (error instanceof Error &&
      (error.name === 'TimeoutError' ||
        ('temporaryConnection' in error && error.temporaryConnection === true)))
  );
}

export function createBusinessPageConnection(
  report?: ConnectionSink,
  page?: string,
  trigger?: ConnectionRecord['trigger'],
) {
  const session = createConnectionTrace(report, page, trigger);
  const view = createConnectionTrace(report, page, trigger);
  const link = createConnectionTrace(report, page, trigger);
  let retries = 0;
  const backoff = async (signal: AbortSignal, error: unknown, trace = link) => {
    signal.throwIfAborted();
    if (retries >= retryDelays.length) return false;
    const delay = retryDelays[retries++] * (0.9 + Math.random() * 0.2);
    trace.retry(error, delay);
    await waitForRetry(delay, signal);
    return true;
  };
  const wrap =
    (
      fetcher: typeof fetch,
      timeoutMs = 8000,
      stage: 'resources' | 'workspace' | 'open' | 'open-view' = 'open',
    ): typeof fetch =>
    async (url, init) => {
      const signal = init?.signal;
      if (!signal) return fetcher(url, init);
      const trace = stage === 'open-view' ? view : stage === 'open' ? link : session;
      trace.start(stage);
      for (;;) {
        let failure: unknown;
        signal.throwIfAborted();
        const timeout = AbortSignal.timeout(timeoutMs);
        try {
          const response = await fetcher(url, {
            ...init,
            signal: AbortSignal.any([signal, timeout]),
          });
          if (retries >= retryDelays.length || !transientConnectionResponse(response))
            return response;
          failure = Object.assign(
            Error(
              response.headers?.get?.('X-Workbench-Connection-Error') || 'HTTP_' + response.status,
            ),
            { status: response.status },
          );
          void response.body?.cancel().catch(() => {});
        } catch (error) {
          signal.throwIfAborted();
          failure = timeout.aborted ? timeout.reason : error;
          if (
            retries >= retryDelays.length ||
            !(timeout.aborted || temporaryConnectionFailure(error))
          )
            throw error;
        }
        await backoff(signal, failure, trace);
      }
    };
  return Object.assign(wrap, {
    backoff,
    session,
    view,
    link,
    cancel() {
      session.cancel();
      view.cancel();
      link.cancel();
    },
  });
}
