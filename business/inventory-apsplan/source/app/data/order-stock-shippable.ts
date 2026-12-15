import { loadWorkbenchReport } from '../../../../../prototypes/inventory-orderworkbench/report-source.js';
import { stockDaily } from '../../../../../prototypes/inventory-orderworkbench/metric-model.mjs';
import type { AgentSqlConfig } from '../../../../shared/sql-config';

const number = (value: unknown) =>
  (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;

export function orderStockShippableRow(row: Record<string, unknown>) {
  const stockRecords = number(row.national_stock_records);
  const planRecords = number(row.national_plan_records);
  const stockValid = stockRecords !== null && number(row.national_stock_invalid) === 0;
  const planValid = planRecords !== null && number(row.national_plan_invalid) === 0;
  const baseValid = planValid && number(row.base_plan_invalid) === 0;
  const plan = {
    ...row,
    sales_plan: row.national_sales_plan,
    transfer_plan: row.base_transfer_plan,
  };
  return {
    base: row.base,
    category: typeof row.category === 'string' && row.category.trim() ? row.category : '未映射',
    item: typeof row.item === 'string' && row.item.trim() ? row.item : '未映射',
    ...(typeof row.material === 'string' &&
      row.material.trim() && { material: row.material.trim() }),
    source_date: row.stock_date,
    inventory: stockValid ? (stockRecords === 0 ? 0 : number(row.national_inventory)) : null,
    demand: planValid ? (planRecords === 0 ? 0 : stockDaily(plan, 'national')) : null,
    base_demand: baseValid ? (planRecords === 0 ? 0 : stockDaily(plan, 'base')) : null,
    stock_records: stockRecords,
    plan_records: planRecords,
  };
}

export async function readOrderStockShippable(
  config: AgentSqlConfig,
  start: string,
  endExclusive: string,
  signal?: AbortSignal,
) {
  const report = await loadWorkbenchReport(start, endExclusive, signal, {
    config,
    singlePeriod: { start, end: endExclusive, inventoryEnd: endExclusive, kind: 'range' },
    sections: ['stock'],
    metadata: false,
    summary: true,
    periodQueries: false,
    turnoverScope: 'national',
  });
  const periods: Record<string, unknown> = report.periods;
  const period = periods.month;
  if (
    !period ||
    typeof period !== 'object' ||
    !('sections' in period) ||
    !Array.isArray(period.sections)
  )
    throw Error('库存计划快照未返回有效分组');
  const section = period.sections.find((part: { id: string }) => part.id === 'stock');
  if (section?.status !== 'ready')
    throw Object.assign(Error(section?.detail || '库存计划快照读取失败'), {
      code: section?.code || 'GEA_QUERY_FAILED',
      rejectedColumns: section?.rejectedColumns,
    });
  return section.rows.map(orderStockShippableRow);
}
