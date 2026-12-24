import { useEffect, useState } from 'react';
import { z } from 'zod';

const row = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const shanghaiDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export const salesPlanToday = () => shanghaiDay.format(new Date());
const data = z.object({
  rows: z.array(row).default([]),
  total: z.number().int().nonnegative().nullish(),
  summary: row.nullish(),
  priorSummary: row.nullish(),
  periodOrderSummary: row.nullish(),
  movementSummary: row.nullish(),
  tableSummary: row.nullish(),
  snapshotDate: z.string().nullish(),
  period: z.object({ start: z.string().optional(), end: z.string().optional() }).nullish(),
  message: z.string().optional(),
});
const response = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: data }),
  z.object({
    ok: z.literal(false),
    message: z.string().optional(),
    error: z.object({ message: z.string().optional() }).optional(),
  }),
]);

export type SalesPlanRow = z.infer<typeof row>;
export type SalesPlanScope = {
  asOf: string;
  warehouse?: string;
  cycleDays: number;
  freshAfter?: number;
};
export type SalesPlanReadState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'ready'; value: z.infer<typeof data> }
  | { kind: 'failed'; message: string };
type ListParams = {
  page?: number;
  pageSize?: number;
  search?: string;
  filter?: string;
  ageBand?: string;
  category?: string;
  ageRisk?: string;
  neededOnly?: boolean;
  businessOnly?: boolean;
  orderNo?: string;
  customerCode?: string;
};

async function readSalesPage(section: string, key: string, signal: AbortSignal) {
  const reply = await fetch('/api/gea-proof/sales-plan/dashboard', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    priority: section === 'urgent-overview' ? 'low' : 'auto',
    signal,
    body: key,
  });
  const parsed = response.safeParse(await reply.json());
  if (!parsed.success) throw Error('销售计划数据格式无效，请刷新重试');
  const result = parsed.data;
  if (!result.ok) throw Error(result.error?.message ?? result.message ?? '数据读取失败');
  if (!reply.ok) throw Error('销售计划数据读取失败');
  return result.value;
}

export async function readSalesPages(
  scope: SalesPlanScope,
  section: 'current-orders' | 'current-lines' | 'replenishment',
  params: ListParams,
  signal: AbortSignal,
  expected?: number,
  snapshot?: string | null,
) {
  const label = section === 'replenishment' ? '补货' : '订单';
  const rows: SalesPlanRow[] = [];
  const seen = new Set<string>();
  const size = 50;
  for (let page = 1; page <= 10000; page++) {
    const data = await readSalesPage(
      section,
      JSON.stringify({ section, ...scope, ...params, page, pageSize: size }),
      signal,
    );
    signal.throwIfAborted();
    const { total } = data;
    if (section === 'replenishment' && (snapshot ?? null) !== (data.snapshotDate ?? null))
      throw Error('库存快照已变化，请刷新后重试');
    if (
      total == null ||
      !total ||
      (expected !== undefined && total !== expected) ||
      data.rows.length !== Math.min(size, total - rows.length)
    )
      throw Error(data.message || label + '数据不完整或已变化，请刷新后重试');
    expected = total;
    for (const row of data.rows) {
      const keys = section === 'current-orders' ? [row.order_no, row.customer_code] : [row.sku];
      const key = JSON.stringify(keys.map(String));
      if (
        keys.some((x) => !String(x ?? '').trim()) ||
        seen.has(key) ||
        (row.warehouse_code != null && row.warehouse_code !== scope.warehouse) ||
        (section === 'current-lines' &&
          ((row.order_no != null && row.order_no !== params.orderNo) ||
            (row.customer_code != null && row.customer_code !== params.customerCode)))
      )
        throw Error(label + '范围不匹配或数据重复，请刷新后重试');
      seen.add(key);
      rows.push(row);
    }
    if (rows.length === total) return rows;
  }
  throw Error(label + '数量超出分页范围，请缩小查询范围');
}

export function useSalesPlanData(
  section: string,
  scope: SalesPlanScope,
  params: ListParams = {},
  enabled = Boolean(scope.warehouse),
): SalesPlanReadState {
  const key = enabled ? JSON.stringify({ section, ...scope, ...params }) : '';
  const [state, setState] = useState<{ key: string; result: SalesPlanReadState }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const value = await readSalesPage(section, key, controller.signal);
        if (!controller.signal.aborted) setState({ key, result: { kind: 'ready', value } });
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            key,
            result: {
              kind: 'failed',
              message: error instanceof Error ? error.message : '数据读取失败',
            },
          });
      }
    })();
    return () => controller.abort();
  }, [key]);
  if (!key) return { kind: 'idle' };
  return state?.key === key ? state.result : { kind: 'loading' };
}

export function salesNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const quantity = Number(value);
  return Number.isFinite(quantity) ? quantity : null;
}

export const salesFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function salesDisplay(value: unknown, unit = '') {
  const quantity = salesNumber(value);
  return quantity === null ? '-' : salesFormat.format(quantity) + unit;
}

export function salesRatio(value: unknown, denominator: unknown) {
  const numerator = salesNumber(value);
  const base = salesNumber(denominator);
  return numerator !== null && base !== null && base > 0 ? numerator / base : null;
}
