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
  orderNo?: string;
  customerCode?: string;
};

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
        const reply = await fetch('/api/gea-proof/sales-plan/dashboard', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          priority: section === 'urgent-overview' ? 'low' : 'auto',
          signal: controller.signal,
          body: key,
        });
        const parsed = response.safeParse(await reply.json());
        if (!parsed.success) throw Error('销售计划数据格式无效，请刷新重试');
        const result = parsed.data;
        if (!result.ok) throw Error(result.error?.message ?? result.message ?? '数据读取失败');
        if (!reply.ok) throw Error('销售计划数据读取失败');
        if (!controller.signal.aborted)
          setState({ key, result: { kind: 'ready', value: result.value } });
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
