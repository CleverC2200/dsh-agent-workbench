export const PAGE_INTERACTION = 'dsh-page-interaction-v1';
export const REFERENCE_SOURCE = 'page-content';
export const REFERENCE_TEXT_LIMIT = 6000;

export const CAPTURE_LIMIT = 2_000_000;
export type PageTable = { label: string; columns: string[]; rows: string[][]; merged?: boolean };
export type PageReference = {
  table?: PageTable;
  page: string;
  kind?: 'row' | 'table' | 'block';
  label: string;
  text: string;
  row?: string;
  column?: string;
  scope?: string;
  targets: string[];
  capturedAt: string;
  truncated?: boolean;
};
export type BoundReference = PageReference & {
  sessionId: string;
  surface: string;
  tool?: string;
};

const text = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.trim().slice(0, limit) : '';

function referenceFields(
  v: Record<string, unknown>,
  content: string,
  truncated: boolean,
): PageReference {
  return {
    page: text(v.page, 160),
    kind: v.kind === 'row' || v.kind === 'table' ? v.kind : 'block',
    label: text(v.label, 160) || '页面内容',
    text: content,
    ...(v.kind === 'table' && v.table ? { table: v.table as PageTable } : {}),
    row: text(v.row, 200),
    column: text(v.column, 200),
    scope: text(v.scope, 1000),
    targets: Array.isArray(v.targets)
      ? v.targets.filter((x): x is string => typeof x === 'string' && x.length <= 200)
      : [],
    capturedAt: text(v.capturedAt, 64),
    truncated,
  };
}

export function pageReference(value: unknown): PageReference | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Record<string, unknown>;
  if (typeof v.text !== 'string' || !v.text.trim()) return;
  if (v.text.length > CAPTURE_LIMIT || (v.table && JSON.stringify(v.table).length > CAPTURE_LIMIT))
    throw Error('引用过大，请选择较小范围。');
  return referenceFields(v, v.text, v.truncated === true);
}

export function pageQuoteReference(value: unknown): PageReference | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = (value as Record<string, unknown>).text;
  if (typeof raw !== 'string' || !raw.trim() || raw.length > REFERENCE_TEXT_LIMIT) return;
  return referenceFields(value as Record<string, unknown>, raw, false);
}

export type ReferenceReceipt = { id: string; label: string };

export function serializeReference(value: ReferenceReceipt): string {
  if (!/^R[a-f0-9]{12}$/.test(value.id) || typeof value.label !== 'string')
    throw Error('引用已失效，请重新选择内容。');
  const label = value.label.replace(/[%\x5b\x5d\\@\x2f\r\n]/g, encodeURIComponent);
  return `[${label}](dsh-page:${value.id}) `;
}

export function nextPageReference(text: string, from: number) {
  const pattern = /@?\[([^\]\n]+)\]\(dsh-page:(R[a-f0-9]{12})\)/g;
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  if (!match) return;
  let label = match[1];
  try {
    label = decodeURIComponent(label);
  } catch {}
  return { start: match.index, end: pattern.lastIndex, label };
}

export function projectReferenceText(text: string): {
  text: string;
  labels: string[];
  ranges: Array<{ start: number; end: number }>;
} {
  const labels: string[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  let display = '',
    cursor = 0;
  for (let match; (match = nextPageReference(text, cursor)); ) {
    display += text.slice(cursor, match.start);
    const { label } = match;
    const start = display.length;
    display += label;
    ranges.push({ start, end: display.length });
    labels.push(label);
    cursor = match.end;
  }
  return { text: display + text.slice(cursor), labels, ranges };
}

export function hasPageReferences(events: readonly { type: string; data: unknown }[]): boolean {
  return events.some(
    (event) =>
      event.type === 'user/message' && /dsh-page:R[a-f0-9]{12}/.test(JSON.stringify(event.data)),
  );
}
