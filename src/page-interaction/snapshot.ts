import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { SpillStore } from '@deepseek-ai/dsh-spill';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { REFERENCE_TEXT_LIMIT, type PageReference } from './reference.ts';
import { tableSchema } from './reference-domain.ts';

const captureSchema = z.object({
  capturedAt: z.string().datetime(),
  text: z.string(),
  scope: z.array(z.string()).default([]),
  tables: z.array(tableSchema),
  pagination: z.array(
    z.object({
      label: z.string(),
      page: z.string().nullable(),
      pageSize: z.string().nullable(),
      total: z.string().nullable(),
    }),
  ),
});
const requestSchema = z
  .object({
    mode: z.enum(['summary', 'rows', 'text', 'file']).default('summary'),
    table: z.number().int().positive().optional(),
    columns: z.array(z.number().int().positive()).min(1).max(512).optional(),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
    revision: z.string().min(1).max(64).optional(),
    reload: z.boolean().optional(),
    ifRevision: z.string().max(64).optional(),
  })
  .strict();
type Request = z.infer<typeof requestSchema>;
type Selected = PageReference & { tool?: string };
type Snapshot = z.infer<typeof captureSchema> & {
  source: 'USER_PAGE_REFERENCE' | 'CURRENT_PAGE';
  page: string;
  revision: string;
  reference?: Selected;
};
export type SnapshotAccess = {
  exec: ToolRunContext;
  store: () => SpillStore | undefined;
  check: () => void;
};
export function snapshotRequest(input: unknown) {
  const request = requestSchema.safeParse(input);
  if (!request.success)
    throw Error(
      'PAGE_READ_ARGUMENT: mode=summary|rows|text|file，table和columns从1起，offset从0起',
    );
  const r = request.data;
  if (
    (r.ifRevision && (r.revision || r.mode !== 'summary' || r.table || r.reload)) ||
    (r.columns && r.mode !== 'rows') ||
    ((r.limit || r.offset !== undefined) && r.mode !== 'text' && r.mode !== 'rows') ||
    (r.table && r.mode === 'text')
  )
    throw Error('PAGE_READ_ARGUMENT');
  return r;
}

export function capturedSnapshot(payload: string, page: string, owner: string): Snapshot {
  const { capturedAt, ...data } = captureSchema.parse(JSON.parse(payload));
  if (!data.tables.length && !data.text) throw Error('PAGE_CAPTURE_EMPTY');
  const revision = createHash('sha256')
    .update(owner)
    .update(JSON.stringify(data))
    .digest('hex')
    .slice(0, 24);
  return { source: 'CURRENT_PAGE', page, capturedAt, revision, ...data };
}

export function historicalSnapshot(reference: Selected, id: string): Snapshot {
  return {
    source: 'USER_PAGE_REFERENCE',
    page: reference.page,
    capturedAt: reference.capturedAt,
    revision: id,
    reference,
    text: reference.text,
    tables: reference.table ? [reference.table] : [],
    pagination: [],
    scope: reference.scope ? [reference.scope] : [],
  };
}

function encode(value: unknown) {
  const result = JSON.stringify(value);
  if (result.length > REFERENCE_TEXT_LIMIT) throw Error('PAGE_RESULT_TOO_LARGE: 请使用mode=file');
  return result;
}

export async function readSnapshot(snapshot: Snapshot, r: Request, access: SnapshotAccess) {
  const { source, page, capturedAt, revision, text, tables, pagination, reference } = snapshot;
  const { exec } = access;
  access.check();
  exec.signal.throwIfAborted();
  if (r.revision && r.revision !== revision) throw Error('PAGE_VERSION_UNAVAILABLE');
  const tool = reference ? 'page_reference_read' : 'gea_page';
  const call = (options: Partial<Request>) => ({
    tool,
    args: {
      ...(reference ? { id: revision } : { action: 'snapshot' }),
      parameters: JSON.stringify({ ...options, ...(!reference ? { revision } : {}) }),
    },
  });
  const meta = {
    source,
    page,
    revision,
    capturedAt,
    readMode: reference ? 'historical' : r.revision ? 'pinned' : 'fresh',
    coverage: reference ? 'selected-at-capture' : 'rendered-only',
    truncated: reference?.truncated === true,
  };
  if (r.ifRevision === revision)
    return encode({ ...meta, unchanged: true, reload: call({ reload: true }) });
  const selected = r.table ? tables[r.table - 1] : undefined;
  if (r.table && !selected) throw Error('PAGE_TABLE_NOT_FOUND');
  const fileRead = call({ mode: 'file', table: r.table });
  const width = REFERENCE_TEXT_LIMIT;
  const summaryId = 'summary-' + revision;
  const summaryVisible = () =>
    exec.agent?.session
      .deriveMessages()
      .some(
        (message) =>
          message.role === 'tool' &&
          message.content.some(
            (block) =>
              block.type === 'text' && block.text.includes('"summaryId":"' + summaryId + '"'),
          ),
      );
  if (
    r.mode === 'summary' &&
    reference?.kind !== 'row' &&
    !r.table &&
    !r.reload &&
    !r.revision &&
    summaryVisible()
  )
    return encode({
      ...meta,
      unchanged: true,
      reload: call({ reload: true }),
      ...(meta.truncated ? {} : { fileRead }),
    });
  if (r.mode === 'file') {
    if (meta.truncated) throw Error('PAGE_REFERENCE_TRUNCATED: 原引用不完整，不能还原缺失数据');
    const store = access.store();
    const unavailable = () =>
      encode({
        ...meta,
        error: 'SPILL_UNAVAILABLE',
        nextRead: call({
          mode: tables.length ? 'rows' : 'text',
          table: tables.length ? (r.table ?? 1) : undefined,
        }),
      });
    if (!store || !exec.agent) return unavailable();
    const content = JSON.stringify({
      ...meta,
      text: selected || reference?.table ? undefined : text,
      pagination,
      scope: snapshot.scope,
      tables: selected ? [selected] : tables,
    });
    const artifact = await store
      .saveText({
        owner: { sessionId: exec.agent.session.header.id },
        source: { kind: 'tool', toolName: tool, callId: exec.callId, label: 'page-snapshot' },
        suggestedName: 'page-snapshot.json',
        content,
      })
      .catch(() => undefined);
    exec.signal.throwIfAborted();
    access.check();
    if (!artifact) return unavailable();
    return encode({
      ...meta,
      artifact,
      format:
        'JSON: tables[].columns 与 tables[].rows 按列号对应，值为页面显示文本。空值保持原样。',
      rowCounts: (selected ? [selected] : tables).map((t) => t.rows.length),
    });
  }
  const offset = r.offset ?? 0;
  if (r.mode === 'rows') {
    const table = selected ?? (tables.length === 1 ? tables[0] : undefined);
    if (!table)
      return encode({
        ...meta,
        tableCount: tables.length,
        tables: tables.slice(0, 10).map((item, index) => ({
          table: index + 1,
          label: item.label.slice(0, 80),
          rowCount: item.rows.length,
          readRows: call({ mode: 'rows', table: index + 1 }),
        })),
        pagination: pagination.slice(0, 3).map((p) => ({ ...p, label: p.label.slice(0, 80) })),
        note: tables.length
          ? '多张表，请按名称选择 table 编号，再指定所需行列。'
          : '当前没有可用的结构化表格，不能按零行计算。',
        ...(tables.length ? { fileRead } : { readText: call({ mode: 'text' }) }),
      });
    const indices = r.columns?.map((n) => n - 1) ?? table.columns.map((_, i) => i);
    if (indices.some((i) => i >= table.columns.length)) throw Error('PAGE_COLUMN_NOT_FOUND');
    if (offset > table.rows.length) throw Error('PAGE_OFFSET_INVALID');
    const fields = indices.map((i) => table.columns[i]);
    const rows: string[][] = [];
    const payload = () => ({
      ...meta,
      table: r.table ?? 1,
      columns: fields,
      offset,
      rowCount: table.rows.length,
      merged: table.merged,
      rows,
      nextRead:
        offset + rows.length < table.rows.length
          ? call({ ...r, offset: offset + rows.length })
          : null,
    });
    for (const row of table.rows.slice(offset, offset + Math.min(100, r.limit ?? 100))) {
      rows.push(indices.map((i) => row[i]));
      if (JSON.stringify(payload()).length > width) {
        rows.pop();
        break;
      }
    }
    if ((!rows.length && offset < table.rows.length) || JSON.stringify(payload()).length > width)
      return encode({
        ...meta,
        error: 'PAGE_ROW_TOO_WIDE',
        note: '减少columns或用文件处理',
        fileRead,
      });
    return encode(payload());
  }
  if (r.mode === 'text') {
    if (offset > text.length || (offset && /[\uDC00-\uDFFF]/.test(text[offset])))
      throw Error('PAGE_OFFSET_INVALID');
    let end = Math.min(text.length, offset + Math.min(width, r.limit ?? width));
    for (;;) {
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      if (end <= offset && offset < text.length) throw Error('PAGE_TEXT_LIMIT_TOO_SMALL');
      const part = {
        ...meta,
        text: text.slice(offset, end),
        offset,
        nextRead: end < text.length ? call({ ...r, offset: end }) : null,
      };
      if (JSON.stringify(part).length <= width) return encode(part);
      if (end <= offset) throw Error('PAGE_RESULT_TOO_LARGE');
      end = offset + Math.floor((end - offset) / 2);
    }
  }
  if (reference && !r.table) {
    const { table: _, ...small } = reference;
    const result = JSON.stringify({
      ...small,
      ...meta,
      summaryId,
      ...(tables.length ? { fileRead, rowCount: tables[0].rows.length } : {}),
    });
    if (result.length <= width && !meta.truncated) return result;
  }
  const list = (selected ? [selected] : tables).map((table, index) => ({
    table: r.table ?? index + 1,
    label: table.label.slice(0, 140),
    rowCount: table.rows.length,
    columnCount: table.columns.length,
    ...(!selected && tables.length > 1
      ? { readRows: call({ mode: 'rows', table: index + 1 }) }
      : {}),
    columns: table.columns.slice(0, 40).map((c) => c.slice(0, 80)),
    merged: table.merged,
  }));
  const summary = {
    ...meta,
    ...(!r.table ? { summaryId } : {}),
    tableCount: tables.length,
    tables: list.slice(0, 10),
    pagination: pagination.slice(0, 10),
    scope: snapshot.scope.slice(0, 10).map((v) => v.slice(0, 128)),
    preview: text.slice(0, 500),
    textLength: text.length,
    ...(reference ? { label: reference.label, tool: reference.tool } : {}),
    ...(selected || tables.length === 1
      ? { readRows: call({ mode: 'rows', table: r.table ?? 1 }) }
      : {}),
    ...(text ? { readText: call({ mode: 'text' }) } : {}),
    ...(meta.truncated ? { note: '旧引用已截断，后续内容不可恢复' } : { fileRead }),
  };
  if (JSON.stringify(summary).length <= width) return encode(summary);
  return encode({
    ...meta,
    tableCount: tables.length,
    tables: list.slice(0, 10).map(({ columns: _columns, ...rest }) => rest),
    note: '摘要已缩略，按table编号读取或用文件处理',
    ...(meta.truncated ? { readText: call({ mode: 'text' }) } : { fileRead }),
  });
}
