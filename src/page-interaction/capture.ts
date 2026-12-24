import type { PageTable } from './reference.ts';

const tableSelector = 'table,[role=table],[role=grid]';
const rowSelector = 'tr,[role=row]';
const cellSelector = 'td,th,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]';
export const clean = (value: string | null | undefined) =>
  (value ?? '').replace(/\s+/g, ' ').trim();
export const isRendered = (element: Element) =>
  element.getClientRects().length > 0 &&
  getComputedStyle(element).visibility !== 'hidden' &&
  !element.closest('[data-gea-ignore],[hidden]');

export function visibleText(
  element: Element,
  mode: 'selection' | 'page' | 'table' = 'selection',
): string {
  if (!isRendered(element) || element.matches('script,style,noscript,template')) return '';
  if (mode === 'page' && element.matches(tableSelector) && element.querySelector(cellSelector))
    return '';
  if (mode !== 'selection' && element.matches('input,textarea,[contenteditable=true]')) return '';
  if (element.matches('select'))
    return Array.from((element as HTMLSelectElement).selectedOptions)
      .map((option) => clean(option.textContent))
      .join(' ');
  if (element.matches('input,textarea')) {
    const input = element as HTMLInputElement;
    return ['checkbox', 'radio', 'hidden', 'password', 'file'].includes(input.type)
      ? ''
      : input.value;
  }
  return clean(
    Array.from(element.childNodes)
      .map((node) =>
        node.nodeType === 3
          ? node.textContent
          : node.nodeType === 1
            ? visibleText(node as Element, mode)
            : '',
      )
      .join(' '),
  );
}

export function assertReady(element: Element) {
  if (
    element.closest(
      '[aria-busy=true],[data-page-reference-ready]:not([data-page-reference-ready=true])',
    )
  )
    throw Error('页面数据正在更新，请完成查询后重新选择。');
}

function cells(row: Element, mode: 'selection' | 'table') {
  return Array.from(row.children)
    .filter((cell) => cell.matches(cellSelector) && isRendered(cell))
    .map((cell) => visibleText(cell, mode));
}

export function captureTable(element: Element, mode: 'selection' | 'table' = 'table'): PageTable {
  assertReady(element);
  const labels = element.querySelector('caption,h1,h2,h3,h4,[role=heading]');
  const label = clean(
    element.getAttribute('aria-label') ||
      (labels && visibleText(labels, mode)) ||
      element.closest('[role=region]')?.getAttribute('aria-label') ||
      '表格',
  );
  const columns: string[] = [];
  const rows: string[][] = [];
  const spans: number[] = [];
  let merged = false;
  for (const row of element.querySelectorAll(rowSelector)) {
    if (row.closest(tableSelector) !== element || !isRendered(row) || row.closest('tfoot'))
      continue;
    if (
      row.children.length === 1 &&
      row.firstElementChild?.matches('td[colspan]') &&
      Array.from(row.querySelectorAll(tableSelector)).some(isRendered)
    )
      continue;
    const header =
      row.parentElement?.matches('thead') || !!row.querySelector(':scope > [role=columnheader]');
    const values: string[] = [];
    let index = 0;
    for (const cell of row.children) {
      if (!cell.matches(cellSelector) || !isRendered(cell)) continue;
      while (spans[index] > 0) {
        values.push('');
        index++;
      }
      const width = Math.min(
        1000,
        Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1),
      );
      const height = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1);
      const value = visibleText(cell, mode);
      if (!header && (width > 1 || height > 1)) merged = true;
      for (let j = 0; j < width; j++) {
        if (header) columns[index] = [columns[index], value].filter(Boolean).join(' / ');
        values.push(j === 0 ? value : '');
        spans[index++] = height;
      }
    }
    for (let i = 0; i < spans.length; i++) if (spans[i] > 0) spans[i]--;
    if (!header && values.length) rows.push(values);
  }
  const width = rows.reduce((max, row) => Math.max(max, row.length), columns.length);
  for (let i = 0; i < width; i++) columns[i] ||= '第 ' + (i + 1) + ' 列';
  if (width * rows.length > 500_000) throw Error('PAGE_CAPTURE_TOO_LARGE');
  for (const row of rows) while (row.length < width) row.push('');
  return { label, columns, rows, ...(merged ? { merged: true } : {}) };
}

export function rowText(row: Element) {
  const headers = row.closest(tableSelector)?.querySelectorAll('thead th,[role=columnheader]');
  return cells(row, 'selection')
    .map((value, index) =>
      value
        ? ((headers?.[index] ? visibleText(headers[index]) : '') || '第 ' + (index + 1) + ' 列') +
          '：' +
          value
        : '',
    )
    .filter(Boolean)
    .join('\n');
}
export function tableText(table: PageTable) {
  return table.rows
    .map(
      (row, i) =>
        '第 ' +
        (i + 1) +
        ' 行\n' +
        row
          .map((v, j) => (v ? table.columns[j] + '：' + v : ''))
          .filter(Boolean)
          .join('\n'),
    )
    .join('\n\n');
}

export function capturePage(root: HTMLElement) {
  if (!root.isConnected || !isRendered(root)) throw Error('PAGE_NOT_VISIBLE');
  assertReady(root);
  if (
    Array.from(
      root.querySelectorAll('[data-page-reference-ready]:not([data-page-reference-ready=true])'),
    ).some(isRendered)
  )
    throw Error('PAGE_CAPTURE_NOT_READY');
  const tables = Array.from(root.querySelectorAll(tableSelector))
    .filter(isRendered)
    .map((table) => captureTable(table));
  const scope = Array.from(
    root.querySelectorAll('[data-page-reference-scope],[role=tab][aria-selected=true],select'),
  )
    .filter((element) => isRendered(element) && !element.closest(tableSelector))
    .map((element) =>
      clean(element.getAttribute('data-page-reference-scope') || visibleText(element, 'page')),
    )
    .filter(Boolean);
  const pagination = Array.from(root.querySelectorAll('[data-plan-pagination]'))
    .filter(isRendered)
    .map((node) => ({
      label: node.getAttribute('aria-label') || '分页',
      page: node.getAttribute('data-current-page'),
      pageSize: node.getAttribute('data-page-size'),
      total: node.getAttribute('data-total-count'),
    }));
  return {
    capturedAt: new Date().toISOString(),
    text: visibleText(root, 'page'),
    scope,
    tables,
    pagination,
  };
}
