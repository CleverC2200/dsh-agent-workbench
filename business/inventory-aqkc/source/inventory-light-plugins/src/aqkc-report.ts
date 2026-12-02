import sqlConfiguration from '../../../sql.config.json';
import { createAgentQueries } from '../../../../shared/agent-query';
import { readBatchAge } from '../../../../shared/batch-age';
import { readConfiguredStock } from './configured-stock';
import { readCurrentShortage } from '../../../../shared/current-shortage';
import { agentSqlConfig, usesConfiguredSql } from '../../../../shared/sql-config';
import { readWorkspaceQuery } from '../../../../shared/workspace-query';
import { safetyStockRowsForBase } from '../../aqkc/web/src/lib/workbench-sql';
import { queryStock } from './data';
import { sqlReportCopy } from './query-error.js';
import {
  selectWorkbenchTargetRows,
  targetInventoryOutput,
} from '../../aqkc/web/src/lib/cube-dashboard';
import { dailyReportSql } from '../../aqkc/web/src/lib/daily-report-sql';
import {
  buildDailyReport,
  reportNumber,
  reportDate,
  type DailySource,
  type DailyReportInput,
} from '../../aqkc/web/src/lib/daily-report';
import type { WorkbenchSqlRow } from '../../aqkc/web/src/lib/workbench-sql-types';
const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const nonnegative = (value: unknown) => {
  const n = reportNumber(value);
  return n !== null && n >= 0 ? n : null;
};
const reportPageSize = 50;
async function readReportPages<T>(
  readPage: (page: number) => Promise<{ rows: T[]; total: number; snapshotDate?: string | null }>,
) {
  const first = await readPage(1);
  const rows = [...first.rows];
  for (let page = 2; rows.length < first.total; page++) {
    const next = await readPage(page);
    if (next.total !== first.total || next.snapshotDate !== first.snapshotDate || !next.rows.length)
      throw Error('日报读取期间明细发生变化，请重新读取');
    rows.push(...next.rows);
  }
  if (rows.length !== first.total) throw Error('日报明细分页不完整，请重新读取');
  return { rows, snapshotDate: first.snapshotDate };
}

async function readReportAge(base: string, asOf: string, signal?: AbortSignal) {
  const config = agentSqlConfig(sqlConfiguration);
  const { rows, snapshotDate } = await readReportPages((page) =>
    readBatchAge(
      config,
      { asOf, bases: [base], groupBy: 'sku', page, pageSize: reportPageSize },
      { signal },
    ),
  );
  if (new Set(rows.map((row) => row.material_code)).size !== rows.length)
    throw Error('日报货龄明细分页不完整，请重新读取');
  const exposures = new Map<string, { next7: number; next14: number }>();
  const candidates = rows.filter(
    (row) =>
      row.age41_60 > 0 && row.unknown_age_qty === 0 && row.negative_qty === 0 && row.material_code,
  );
  if (snapshotDate && candidates.length) {
    const ageDate = (days: number) => {
      const date = new Date(snapshotDate + 'T00:00:00Z');
      date.setUTCDate(date.getUTCDate() - days);
      return date.toISOString().slice(0, 10);
    };
    const client = createAgentQueries(config);
    const queryId = 'daily-report.natural-aging';
    for (let offset = 0; offset < candidates.length; offset += reportPageSize) {
      const group = candidates.slice(offset, offset + reportPageSize);
      try {
        const result = await client.read(
          queryId,
          {
            base,
            skus: group.map((r) => r.material_code),
            snapshot_key: snapshotDate.replaceAll('-', ''),
            age60_date: ageDate(60),
            age41_date: ageDate(41),
            age54_date: ageDate(54),
            age47_date: ageDate(47),
          },
          { signal, requiredColumns: config.queries[queryId].resultColumns },
        );
        for (const fact of result.rows) {
          const sku = text(fact.sku),
            row = group.find((r) => r.material_code === sku);
          const seven = nonnegative(fact.new7),
            fourteen = nonnegative(fact.new14);
          if (
            row &&
            nonnegative(fact.inventory) === row.total_qty &&
            nonnegative(fact.age41_60) === row.age41_60 &&
            seven !== null &&
            fourteen !== null &&
            seven <= fourteen &&
            fourteen <= row.age41_60
          ) {
            exposures.set(sku, {
              next7: row.age60_plus + seven,
              next14: row.age60_plus + fourteen,
            });
          }
        }
      } catch {
        signal?.throwIfAborted();
        break;
      }
    }
  }
  const natural = (row: (typeof rows)[number], horizon: 'next7' | 'next14') =>
    row.negative_qty === 0 && row.unknown_age_qty === 0 && row.age41_60 === 0
      ? row.age60_plus
      : (exposures.get(row.material_code ?? '')?.[horizon] ?? null);
  return rows.map((row) => ({
    base,
    material: row.material_code,
    material_name: row.material_name,
    category: row.product_categ_name,
    inventory: row.total_qty,
    age_0: row.age0_30,
    age_30: row.age31_40,
    age_40: row.age41_60,
    age_60: row.age60_plus,
    age_unknown: row.unknown_age_qty,
    natural_7: natural(row, 'next7'),
    natural_14: natural(row, 'next14'),
    weighted_age: row.weighted_age,
    invalid_quantity: row.negative_qty,
    snapshot: snapshotDate,
  }));
}

async function readConfiguredSource(
  source: DailySource,
  base: string,
  day: string,
  signal?: AbortSignal,
) {
  const config = agentSqlConfig(sqlConfiguration);
  if (source === 'age') return readReportAge(base, day, signal);
  if (source === 'stock')
    return readConfiguredStock(safetyStockRowsForBase(base), {
      signal,
      dashboardScope: true,
    });
  if (source === 'fulfillment')
    return readWorkspaceQuery(
      config,
      dailyReportSql.fulfillment.name,
      {
        base,
        start: day.slice(0, 7) + '-01',
        end: day,
        version: '滚动',
        order_type: 'M',
      },
      { signal },
    );
  const { rows } = await readReportPages<Record<string, unknown>>((page) =>
    readCurrentShortage(
      config,
      'current-shortage.detail',
      { base },
      { signal, page, pageSize: reportPageSize },
    ),
  );
  const bySku = new Map<
    string,
    {
      quantity: number | null;
      shortage: number | null;
      allocated: number | null;
    }
  >();
  const keys = new Set<string>();
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  let snapshot = '';
  for (const row of rows) {
    if (row.base !== base || row.location_type !== '基地') continue;
    const sku = text(row.sku),
      day = text(row.snapshot_date);
    const key = JSON.stringify([row.location_code, row.warehouse_code, sku]);
    if (!sku || !day || (snapshot && snapshot !== day) || keys.has(key))
      throw Error('日报订单快照或明细不一致，请重新读取');
    snapshot = day;
    keys.add(key);
    const sum = bySku.get(sku) ?? { quantity: 0, shortage: 0, allocated: 0 };
    bySku.set(sku, {
      quantity: add(sum.quantity, nonnegative(row.demand)),
      shortage: add(sum.shortage, nonnegative(row.shortage)),
      allocated: add(sum.allocated, nonnegative(row.allocated)),
    });
  }
  return Array.from(bySku, ([sku, sum]) => ({
    'workbench.domain': 'pending_sku',
    'workbench.base': base,
    'workbench.material_code': sku,
    'workbench.order_quantity': sum.quantity,
    'workbench.shortage_quantity': sum.shortage,
    'workbench.allocated_quantity': sum.allocated,
    'report.order_snapshot': snapshot,
  }));
}

export async function loadDailyReportInput(
  signal?: AbortSignal,
  read = queryStock,
  base?: string,
): Promise<
  DailyReportInput & {
    sourceErrors: Record<string, { code: string; message: string }>;
  }
> {
  const sources = Object.keys(dailyReportSql) as DailySource[];
  const generatedAt = new Date().toISOString();
  const results = await Promise.allSettled(
    sources.map((source) =>
      base && usesConfiguredSql()
        ? readConfiguredSource(source, base, reportDate(generatedAt), signal)
        : read(dailyReportSql[source], signal),
    ),
  );
  signal?.throwIfAborted();
  const rows = results.map((result) => (result.status === 'fulfilled' ? result.value : []));
  const data = Object.fromEntries(sources.map((source, index) => [source, rows[index]])) as Record<
    DailySource,
    WorkbenchSqlRow[]
  >;
  const failedSources: DailySource[] = sources.filter(
    (_, index) => results[index].status === 'rejected',
  );
  const sourceErrors = Object.fromEntries(
    results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [
            [
              sources[index],
              {
                code: String(result.reason?.cause?.code ?? result.reason?.code ?? 'QUERY_FAILED'),
                message: String(result.reason?.message ?? result.reason),
              },
            ],
          ]
        : [],
    ),
  );
  const selected = selectWorkbenchTargetRows(data.stock, new Date(generatedAt));
  const categories = new Map(
    selected.rows.map((row) => [
      JSON.stringify([row['safety_stock.base_name'], row['safety_stock.material_code']]),
      text(row['safety_stock.product_categ_name']),
    ]),
  );
  return {
    generatedAt,
    localPreview: false,
    failedSources,
    sourceErrors,
    targetMonth: selected.scope.targetMonthLabel,
    targetVersion: selected.scope.versionLabel,
    targetRule: selected.scope.selectionRule,
    stock: selected.rows.map((row) => {
      const seasonal = [
        'safety_stock.product_categ_name',
        'safety_stock.product_label',
        'safety_stock.material_name',
      ].some((field) => text(row[field]).includes('粽子'));
      const demand = nonnegative(row['safety_stock.planned_daily_demand']);

      const target =
        seasonal &&
        (demand === null ||
          (demand > 0 && nonnegative(row['safety_stock.turnover_inventory']) === null))
          ? null
          : nonnegative(targetInventoryOutput(row));
      return {
        base: text(row['safety_stock.base_name']),
        material: text(row['safety_stock.material_code']),
        name: text(row['safety_stock.material_name']),
        category: text(row['safety_stock.product_categ_name']),
        inventory: nonnegative(row['safety_stock.current_inventory']),
        stockSourceRows: nonnegative(row['safety_stock.stock_source_rows']),
        target,
        demand,
        shipment30: nonnegative(row['safety_stock.last_30d_shipment_quantity']),
        snapshot: text(row['safety_stock.snapshot_time']),
      };
    }),
    age: data.age.map((row) => ({
      base: text(row.base),
      material: text(row.material),
      name: text(row.material_name),
      category:
        text(row.category) || categories.get(JSON.stringify([row.base, row.material])) || '',
      inventory: nonnegative(row.inventory),
      bands: [row.age_0, row.age_30, row.age_40, row.age_60, row.age_unknown].map(nonnegative),
      natural7: nonnegative(row.natural_7),
      natural14: nonnegative(row.natural_14),
      weightedAge: nonnegative(row.weighted_age),
      invalidQuantity: reportNumber(row.invalid_quantity) !== 0,
      snapshot: text(row.snapshot),
    })),
    pendingSnapshot: text(data.pending[0]?.['report.order_snapshot']),
    pending: data.pending
      .filter((row) => row['workbench.domain'] === 'pending_sku')
      .map((row) => ({
        base: text(row['workbench.base']),
        material: text(row['workbench.material_code']),
        quantity: nonnegative(row['workbench.order_quantity']),
        shortage: nonnegative(row['workbench.shortage_quantity']),
        allocated: nonnegative(row['workbench.allocated_quantity']),
        snapshot: text(row['report.order_snapshot']),
        inventorySnapshot: text(row['report.inventory_snapshot']),
      })),
    fulfillment: data.fulfillment.map((row) => ({
      base: text(row.base),
      material: text(row.material),
      need: nonnegative(row.need),
      shortage: nonnegative(row.shortage),
      invalidQuantity: reportNumber(row.invalid_quantity) !== 0,
      snapshot: text(row.snapshot),
    })),
  };
}
export async function loadDailyReport(selectedBases?: string[], signal?: AbortSignal) {
  return sqlReportCopy(
    buildDailyReport({
      ...(await loadDailyReportInput(
        signal,
        queryStock,
        selectedBases?.length === 1 ? selectedBases[0] : undefined,
      )),
      selectedBases,
    }),
  );
}
