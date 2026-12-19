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

export function createBusinessPageConnection() {
  let retries = 0;
  const backoff = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (retries >= retryDelays.length) return false;
    const delay = retryDelays[retries++] * (0.9 + Math.random() * 0.2);
    await waitForRetry(delay, signal);
    return true;
  };
  const wrap =
    (fetcher: typeof fetch, timeoutMs = 8000): typeof fetch =>
    async (url, init) => {
      const signal = init?.signal;
      if (!signal) return fetcher(url, init);
      for (;;) {
        signal.throwIfAborted();
        const timeout = AbortSignal.timeout(timeoutMs);
        try {
          const response = await fetcher(url, {
            ...init,
            signal: AbortSignal.any([signal, timeout]),
          });
          if (retries >= retryDelays.length || !transientConnectionResponse(response))
            return response;
          void response.body?.cancel().catch(() => {});
        } catch (error) {
          signal.throwIfAborted();
          if (
            retries >= retryDelays.length ||
            !(timeout.aborted || temporaryConnectionFailure(error))
          )
            throw error;
        }
        await backoff(signal);
      }
    };
  return Object.assign(wrap, { backoff });
}
