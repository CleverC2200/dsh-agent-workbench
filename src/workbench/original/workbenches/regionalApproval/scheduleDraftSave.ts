export function scheduleDraftSave(
  owner: AbortSignal | undefined,
  interrupted: () => void,
  save: (signal: AbortSignal) => Promise<unknown>,
) {
  if (owner?.aborted) {
    interrupted();
    return;
  }
  const request = new AbortController();
  const dispose = () => {
    owner?.removeEventListener('abort', cancel);
    clearTimeout(timer);
    request.abort();
  };
  const cancel = () => {
    dispose();
    interrupted();
  };
  const timer = setTimeout(() => {
    void save(request.signal).finally(() => owner?.removeEventListener('abort', cancel));
  }, 500);
  owner?.addEventListener('abort', cancel, { once: true });
  return dispose;
}
