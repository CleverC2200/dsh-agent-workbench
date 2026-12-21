import type {
  WorkbenchHost,
  GeaSalesPlanListItem,
  GeaSalesPlanPage,
  GeaSalesPlanPeriod,
} from '../original/bridge.ts';

export type OverviewReader = Pick<
  WorkbenchHost['salesPlan'],
  'list' | 'periods' | 'authorizedDealers' | 'logs'
>;

async function collect<T>(
  read: (pageNo: number) => Promise<GeaSalesPlanPage<T>>,
  key: (row: T) => string,
  signal: AbortSignal,
): Promise<T[]> {
  const rows = new Map<string, T>();
  let total: number | undefined;
  let size: number | undefined;
  for (let index = 1; ; index++) {
    signal.throwIfAborted();
    const page = await read(index);
    signal.throwIfAborted();
    total ??= page.total;
    size ??= page.size;
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      page.current !== index ||
      page.total !== total ||
      page.size !== size ||
      (page.pages !== Math.ceil(total / size) && !(total === 0 && page.pages === 1)) ||
      page.records.length !== Math.min(size, total - rows.size)
    )
      throw Error('INCOMPLETE_PLAN_OVERVIEW');
    for (const row of page.records) {
      const id = key(row);
      if (!id || rows.has(id)) throw Error('INVALID_PLAN_OVERVIEW_KEY');
      rows.set(id, row);
    }
    if (rows.size === total) return [...rows.values()];
  }
}

export function monthlyPeriods(reader: OverviewReader, signal: AbortSignal) {
  return collect(
    (pageNo) =>
      reader.periods.invoke({
        periodsOnly: true,
        planType: 'MONTHLY',
        pageNo,
        pageSize: 200,
        signal,
      }),
    (row) =>
      row.periodId &&
      row.planTypeCode &&
      row.periodMonth &&
      JSON.stringify([row.periodId, row.planTypeCode]),
    signal,
  );
}

export async function monthlyPlans(
  reader: OverviewReader,
  periods: GeaSalesPlanPeriod[],
  month: string,
  signal: AbortSignal,
) {
  const plans: GeaSalesPlanListItem[] = [];
  const ids = new Set<string>();
  const typesByPeriod = new Map<string, Set<string>>();
  for (const { periodId, planTypeCode, periodMonth } of periods) {
    if (periodMonth !== month) continue;
    const types = typesByPeriod.get(periodId) ?? new Set<string>();
    types.add(planTypeCode);
    typesByPeriod.set(periodId, types);
  }
  for (const [periodId, types] of typesByPeriod) {
    const records = await collect(
      (pageNo) =>
        reader.list.invoke({
          forReport: true,
          periodId,
          orderType: 'M',
          pageNo,
          pageSize: 200,
          signal,
        }),
      (row) => row.planId,
      signal,
    );
    for (const row of records) {
      if (
        !row.dealerCode?.trim() ||
        row.periodId !== periodId ||
        !types.has(row.planTypeCode) ||
        (row.orderType && row.orderType !== 'M') ||
        ids.has(row.planId)
      )
        throw Error('PLAN_OVERVIEW_SCOPE_MISMATCH');
      ids.add(row.planId);
      plans.push(row);
    }
  }
  return plans;
}
