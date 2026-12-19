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

export function createSalesPlanConnection() {
  let retries = 0;
  return (fetcher: typeof fetch): typeof fetch =>
    async (url, init) => {
      const signal = init?.signal;
      if (!signal) return fetcher(url, init);
      for (;;) {
        signal.throwIfAborted();
        const timeout = AbortSignal.timeout(8000);
        try {
          const response = await fetcher(url, {
            ...init,
            signal: AbortSignal.any([signal, timeout]),
          });
          if (
            retries >= retryDelays.length ||
            !transientStatus.has(response.status) ||
            response.headers.has('Retry-After')
          )
            return response;
          void response.body?.cancel().catch(() => {});
        } catch (error) {
          signal.throwIfAborted();
          if (
            retries >= retryDelays.length ||
            !(
              timeout.aborted ||
              (error instanceof TypeError &&
                /failed to fetch|networkerror|network request failed|fetch failed/i.test(
                  error.message,
                ))
            )
          )
            throw error;
        }
        const delay = retryDelays[retries++] * (0.9 + Math.random() * 0.2);
        await waitForRetry(delay, signal);
      }
    };
}
