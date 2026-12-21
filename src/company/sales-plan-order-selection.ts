import { useEffect, useRef, useState } from 'react';
import { readOrderPages, type SalesPlanRow, type SalesPlanScope } from './sales-plan-data.ts';
import { downloadSalesPlanCsv } from './sales-plan-csv.ts';

export const orderKey = (row: SalesPlanRow) =>
  JSON.stringify([String(row.order_no), String(row.customer_code)]);
export function useOrderSelection(
  scope: SalesPlanScope,
  search: string,
  filter: string,
  total: number | null | undefined,
) {
  const [selection, setSelection] = useState(new Map<string, SalesPlanRow>());
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function clear() {
    request.current?.abort();
    request.current = null;
    setSelection(new Map());
    setProgress('');
    setError('');
  }
  function toggle(rows: SalesPlanRow[], checked: boolean) {
    setSelection((old) => {
      const next = new Map(old);
      for (const row of rows) {
        if (!checked) next.delete(orderKey(row));
        else if (row.order_no && row.customer_code) next.set(orderKey(row), row);
      }
      return next;
    });
  }
  async function run(action: 'select' | 'all' | 'selected') {
    if (request.current || !scope.warehouse) return;
    const controller = new AbortController();
    const signal = controller.signal;
    request.current = controller;
    setProgress('正在读取订单…');
    setError('');
    try {
      const orders =
        action === 'selected'
          ? [...selection.values()]
          : await readOrderPages(
              scope,
              'current-orders',
              { search, filter },
              signal,
              total ?? undefined,
            );
      signal.throwIfAborted();
      if (action === 'select') {
        setSelection(new Map(orders.map((row) => [orderKey(row), row])));
        return;
      }
      const csv: (string | number)[][] = [
        [
          '订单号',
          '分仓',
          '下游客户',
          '产品编码',
          '产品名称',
          '需求量（件）',
          '分仓已占用（件）',
          '剩余需求量（件）',
          '缺货量（件）',
        ],
      ];
      for (const [i, order] of orders.entries()) {
        setProgress('正在读取明细 ' + (i + 1) + ' / ' + orders.length);
        const lines = await readOrderPages(
          scope,
          'current-lines',
          { orderNo: String(order.order_no), customerCode: String(order.customer_code) },
          signal,
        );
        signal.throwIfAborted();
        for (const row of lines)
          csv.push(
            [
              order.order_no,
              order.warehouse_name ?? scope.warehouse,
              order.customer_name,
              row.sku,
              row.material_name,
              row.demand,
              row.allocated,
              row.remaining,
              row.shortage,
            ].map((v) => (typeof v === 'number' ? v : String(v ?? ''))),
          );
      }
      if (csv.length > 1) downloadSalesPlanCsv('当前订单明细-' + scope.warehouse + '.csv', csv);
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : '读取订单失败，请重试');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setProgress('');
      }
    }
  }
  return { selection, toggle, run, clear, progress, error, cancel: () => request.current?.abort() };
}
