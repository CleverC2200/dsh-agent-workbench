export async function runWorkbookTask(operation, payload, options = {}) {
  options.signal?.throwIfAborted();
  const engine = await import('./workbook-engine.js');
  options.signal?.throwIfAborted();
  return engine.runWorkbookTask(operation, payload, options);
}
