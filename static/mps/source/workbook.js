import { runWorkbookTask } from './workbook-runtime.js';

export function downloadFile(name, mime, content) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let currentExport, currentPanel;
export function cancelWorkbookDownloads() {
  currentExport?.abort();
  currentPanel?.remove();
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', cancelWorkbookDownloads);

export function downloadWorkbook(name, tables, options = {}) {
  const task = exportWorkbook(name, tables, options);
  task.catch(() => {});
  return task;
}

async function exportWorkbook(name, tables, options) {
  cancelWorkbookDownloads();
  const controller = new AbortController();
  currentExport = controller;
  const abort = () => controller.abort(options.signal.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  currentPanel?.remove();
  const panel = document.createElement('div');
  panel.className = 'mps-export-status';
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  const message = document.createElement('span');
  message.textContent = `${name}：准备导出…`;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = '取消导出';
  cancel.onclick = () => controller.abort();
  panel.append(message, cancel);
  const dialog = document.querySelector('dialog[open]');
  const pageHost =
    document.querySelector('.ap-board') ?? document.querySelector('#root') ?? document.body;
  const moveToPage = () => pageHost.append(panel);
  const remove = () => {
    panel.remove();
    dialog?.removeEventListener('close', moveToPage);
    if (currentPanel?.element === panel) currentPanel = null;
  };
  currentPanel = { element: panel, remove };
  (dialog ?? pageHost).append(panel);
  dialog?.addEventListener('close', moveToPage, { once: true });
  try {
    const bytes = await workbookBytes(tables, {
      ...options,
      signal: controller.signal,
      onProgress: (progress) => {
        message.textContent = `${name}：${progress}`;
        options.onProgress?.(progress);
      },
    });
    controller.signal.throwIfAborted();
    if (options.valid && !options.valid()) throw new DOMException('已取消导出', 'AbortError');
    downloadFile(name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes);
    message.textContent = `${name}：已生成，已交给浏览器下载`;
  } catch (error) {
    message.textContent =
      error.name === 'AbortError' ? `${name}：已取消导出` : `${name}：导出失败，${error.message}`;
    if (error.name !== 'AbortError') panel.setAttribute('role', 'alert');
    throw error;
  } finally {
    cancel.remove();
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭导出提示';
    close.onclick = remove;
    panel.append(close);
    options.signal?.removeEventListener('abort', abort);
    if (currentExport === controller) currentExport = null;
  }
}

export async function workbookBytes(tables, options = {}) {
  options.signal?.throwIfAborted();
  const prepared = typeof tables === 'function' ? await tables(options) : tables;
  options.signal?.throwIfAborted();
  const bytes = await runWorkbookTask(options.annual ? 'annual' : 'workbook', prepared, options);
  options.signal?.throwIfAborted();
  return bytes;
}
