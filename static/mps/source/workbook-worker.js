import { runWorkbookTask } from './workbook-engine.js';

let operation, payload;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      operation = data.operation;
      payload = data.payload;
    } else if (data.type === 'rows') {
      const rows = operation === 'annual' ? payload[0] : payload[data.table].rows;
      for (const row of data.rows) rows.push(row);
    } else if (data.type === 'finish') {
      const result = await runWorkbookTask(operation, payload, {
        onProgress: (message) => self.postMessage({ progress: message }),
      });
      self.postMessage({ result }, result instanceof Uint8Array ? [result.buffer] : []);
      return;
    }
    self.postMessage({ ready: true });
  } catch (error) {
    self.postMessage({ error: error.message, name: error.name });
  }
};
