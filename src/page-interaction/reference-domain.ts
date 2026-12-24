import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import { CAPTURE_LIMIT, type BoundReference } from './reference.ts';

export type StoredReference = BoundReference & { principal: string };

export const tableSchema = z
  .object({
    label: z.string(),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    merged: z.boolean().optional(),
  })
  .strict()
  .refine((table) => table.rows.every((row) => row.length === table.columns.length));
export const storedReferenceSchema = z
  .object({
    sessionId: z.string().regex(/^session-[a-z0-9-]+$/i),
    principal: z.string().min(1).max(2000),
    surface: z.string().max(200),
    tool: z.string().max(100).optional(),
    page: z.string().max(160),
    kind: z.enum(['row', 'table', 'block']).optional(),
    label: z.string().max(160),
    text: z.string().min(1).max(CAPTURE_LIMIT),
    table: tableSchema.optional(),
    row: z.string().max(200).optional(),
    column: z.string().max(200).optional(),
    scope: z.string().max(1000).optional(),
    targets: z.array(z.string().max(200)),
    capturedAt: z.string().max(64),
    truncated: z.boolean().optional(),
  })
  .strict();

export const referenceDomain = defineDomain({
  name: 'workbench_page_references',
  version: 1,
  layout: 'per-record',
  tables: { references: domainTable(storedReferenceSchema) },
});
