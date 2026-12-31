import workerSource from 'mps-workbook-worker-source';

export function runWorkbookTask(operation, payload, { signal, onProgress = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
    let worker;
    try {
      worker = new Worker(url);
    } catch (error) {
      URL.revokeObjectURL(url);
      reject(error);
      return;
    }
    let pending,
      stopped = false;
    const finish = (error, result) => {
      if (stopped) return;
      stopped = true;
      worker.terminate();
      URL.revokeObjectURL(url);
      signal?.removeEventListener('abort', abort);
      pending?.reject(error ?? new DOMException('导出已结束', 'AbortError'));
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => finish(signal.reason ?? new DOMException('已取消导出', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = (event) => finish(new Error(event.message || 'Excel后台任务失败'));
    worker.onmessage = ({ data }) => {
      if (data.error) {
        const error = new Error(data.error);
        error.name = data.name;
        finish(error);
      } else if (data.progress) onProgress(data.progress);
      else if (data.ready) {
        const waiting = pending;
        pending = null;
        waiting?.resolve();
      } else finish(null, data.result);
    };
    const send = (data, transfer = []) =>
      new Promise((resolve, reject) => {
        if (stopped) return reject(signal?.reason ?? new DOMException('已取消导出', 'AbortError'));
        pending = { resolve, reject };
        worker.postMessage(data, transfer);
      });
    const prepare = async () => {
      if (operation === 'product' || operation === 'demand') {
        await send({ type: 'init', operation, payload }, [
          operation === 'product' ? payload : payload.bytes,
        ]);
      } else {
        const tables = operation === 'annual' ? [{ rows: payload[0] }] : payload;
        const header =
          operation === 'annual'
            ? [[], ...payload.slice(1)]
            : tables.map(
                ({ name, columns, textColumns, percentageRows, widths, frozenColumns }) => ({
                  name,
                  columns,
                  textColumns,
                  percentageRows,
                  widths,
                  frozenColumns,
                  rows: [],
                }),
              );
        await send({ type: 'init', operation, payload: header });
        const total = tables.reduce((sum, table) => sum + table.rows.length, 0);
        let completed = 0;
        for (let table = 0; table < tables.length; table++) {
          const { rows, columns } = tables[table];
          for (let start = 0; start < rows.length; start += 128) {
            const chunk = rows
              .slice(start, start + 128)
              .map((row) =>
                columns
                  ? Array.isArray(row)
                    ? row
                    : columns.map((column) => row[column] ?? '')
                  : row,
              );
            await send({ type: 'rows', table, rows: chunk });
            completed += chunk.length;
            onProgress(`准备数据 ${completed}/${total} 行`);
          }
        }
      }
      if (!stopped) worker.postMessage({ type: 'finish' });
    };
    prepare().catch((error) => finish(error));
  });
}
