import type {
  GeaSalesPlanListItem,
  GeaSalesPlanPage,
  GeaSalesPlanSku,
  GeaSalesPlanReportResult,
  GeaSalesPlanReportFacts,
} from '../../../contracts.ts';
import type { WorkbenchHost } from '../../../bridge.ts';
import { isBackendHttpError } from '../../../http-error.ts';
import {
  addExactDecimals,
  multiplyExactDecimals,
  subtractExactDecimals,
} from '../regionalApprovalQueryModel.ts';
import { roundPlanQuantity } from './salesPlanQuantityModel.ts';

export const SALES_PLAN_MONTHLY_REPORT_HEADERS = [
  '分级',
  '所属基地',
  '库存组织',
  '大区',
  '省区',
  '区域名称',
  '客户类型',
  '客户组名称',
  '客户编码',
  '客户名称',
  '产品大类',
  '物料组编码',
  '物料组名称',
  '产品编码',
  '产品名称',
  '状态',
  '纠偏状态',
  '月份',
  '月初计划',
  '纠偏计划（客户）',
  '纠偏计划（品类）',
  '纠偏后计划',
  '月初计划额',
  '纠偏后计划额',
] as const;

export type SalesPlanMonthlyReportSource = {
  plan: GeaSalesPlanListItem;
  skus: readonly GeaSalesPlanSku[];
};

export type SalesPlanReportMonthSource = SalesPlanMonthlyReportSource & { month: string };

export type SalesPlanMonthlyReportFacts = Omit<GeaSalesPlanReportFacts['rows'][number], 'skuCode'> &
  Pick<GeaSalesPlanReportFacts, 'fallbackAreaName'>;

export type SalesPlanMonthlyReportRow = readonly (string | number)[];
export type SalesPlanMonthlyReportFactsReader = (
  dealerCode: string,
  skuCode: string,
) => SalesPlanMonthlyReportFacts | undefined;

export class SalesPlanMonthlyReportError extends Error {
  constructor(
    readonly code: string,
    readonly columns: readonly string[] = [],
  ) {
    super(columns.length ? `${code}: ${columns.join('、')}` : code);
    this.name = 'SalesPlanMonthlyReportError';
  }
}

async function readPages<T>(
  read: (pageNo: number) => Promise<GeaSalesPlanPage<T>>,
  signal: AbortSignal,
): Promise<T[]> {
  const records: T[] = [];
  let total: number | undefined;
  let size: number | undefined;
  for (let pageNo = 1; ; pageNo++) {
    signal.throwIfAborted();
    const page = await read(pageNo);
    signal.throwIfAborted();
    if (
      !Array.isArray(page.records) ||
      !Number.isSafeInteger(page.total) ||
      page.total < 0 ||
      !Number.isSafeInteger(page.size) ||
      page.size < 1 ||
      page.current !== pageNo ||
      (total !== undefined && page.total !== total) ||
      (size !== undefined && page.size !== size) ||
      (page.pages !== Math.ceil(page.total / page.size) &&
        !(page.total === 0 && page.pages === 1)) ||
      page.records.length !== Math.min(page.size, page.total - records.length)
    )
      throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_PAGE');
    total = page.total;
    size = page.size;
    records.push(...page.records);
    if (records.length === total) return records;
  }
}

const planSnapshot = (plan: GeaSalesPlanListItem | undefined) =>
  plan &&
  JSON.stringify([
    plan.planId,
    plan.versionId,
    plan.periodId,
    plan.seq,
    plan.planTypeCode,
    plan.orderType,
    plan.dealerCode,
    plan.dealerName,
    plan.status,
    plan.skuCount,
    plan.currentQty,
    plan.currentAmount,
    plan.updatedAt,
    plan.baseName,
    plan.areaCode,
    plan.areaName,
    plan.provinceCode,
    plan.provinceName,
    plan.orgCode,
    plan.orgName,
  ]);

type ReportClient = Pick<WorkbenchHost['salesPlan'], 'periods' | 'list' | 'reportBatch'>;

export function salesPlanReportScopeDenied(error: unknown): boolean {
  return (
    isBackendHttpError(error) && (error.status === 403 || error.code === 'SALES_PLAN_FORBIDDEN')
  );
}

const unavailableReportFacts: SalesPlanMonthlyReportFacts = {
  grading: null,
  inventoryOrganization: null,
  customerType: null,
  customerGroup: null,
  materialGroupCode: null,
  materialGroupName: null,
};

const skippedReportScope = Symbol('skippedReportScope');

async function readReportScope<T>(
  read: () => Promise<T>,
  signal: AbortSignal,
  onDenied?: () => void,
): Promise<T | typeof skippedReportScope> {
  try {
    return await read();
  } catch (error) {
    signal.throwIfAborted();
    if (!onDenied || !salesPlanReportScopeDenied(error)) throw error;
    onDenied();
    return skippedReportScope;
  }
}

export async function readSalesPlanMonthlyReport(
  client: ReportClient,
  {
    month,
    signal,
    statusText,
  }: { month: string; signal: AbortSignal; statusText: (plan: GeaSalesPlanListItem) => string },
): Promise<{
  rows: SalesPlanMonthlyReportRow[];
  skippedScope: boolean;
  omittedFacts: boolean;
}> {
  const facts = new Map<string, { monthly: boolean; value: SalesPlanMonthlyReportFacts }>();
  const restrictedFactKeys = new Set<string>();
  let skippedScope = false;
  const onScopeDenied = () => {
    skippedScope = true;
  };
  const sources = await readSalesPlanMonthlyReportSources(client, {
    month,
    signal,
    onScopeDenied,
    collectFacts: (source, result) => {
      if (result === null) {
        for (const sku of source.skus)
          restrictedFactKeys.add(JSON.stringify([source.plan.dealerCode, sku.skuCode]));
        return;
      }
      const resolveAreaName = !source.plan.areaName?.trim();
      const unmatchedCodes = new Set(source.skus.map((sku) => sku.skuCode));
      if (
        !result ||
        result.planId !== source.plan.planId ||
        result.versionId !== source.plan.versionId ||
        result.month !== month ||
        (resolveAreaName &&
          result.fallbackAreaName !== null &&
          typeof result.fallbackAreaName !== 'string') ||
        !Array.isArray(result.rows) ||
        result.rows.length !== source.skus.length ||
        result.rows.some((row) => !unmatchedCodes.delete(row.skuCode))
      )
        throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_FACTS');
      for (const row of result.rows) {
        const key = JSON.stringify([source.plan.dealerCode, row.skuCode]);
        const monthly = source.plan.orderType === 'M';
        if (!facts.get(key)?.monthly)
          facts.set(key, { monthly, value: { ...row, fallbackAreaName: result.fallbackAreaName } });
      }
    },
  });
  const rows = salesPlanMonthlyReportRows(
    month,
    sources,
    (customer, sku) => {
      const key = JSON.stringify([customer, sku]);
      return (
        facts.get(key)?.value ?? (restrictedFactKeys.has(key) ? unavailableReportFacts : undefined)
      );
    },
    statusText,
  );
  return {
    rows,
    skippedScope,
    omittedFacts: [...restrictedFactKeys].some((key) => !facts.has(key)),
  };
}

export async function readSalesPlanMonthlyReportSources(
  client: ReportClient,
  {
    month,
    signal,
    collectFacts,
    onScopeDenied,
  }: {
    month: string;
    signal: AbortSignal;
    collectFacts?: (
      source: SalesPlanReportMonthSource,
      facts: GeaSalesPlanReportFacts | null,
    ) => void;
    onScopeDenied?: () => void;
  },
): Promise<SalesPlanReportMonthSource[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new SalesPlanMonthlyReportError('INVALID_REPORT_MONTH');
  const reader = client.reportBatch;
  if (!reader) throw new SalesPlanMonthlyReportError('REPORT_HOST_UPDATE_REQUIRED');
  const cancellation = new AbortController();
  const active = AbortSignal.any([signal, cancellation.signal]);
  const cancelReport = (error: unknown): never => {
    cancellation.abort(error);
    throw error;
  };
  const scan = async (phase: 'initial' | 'verify') => {
    const periods = await readPages(
      (pageNo) =>
        client.periods.invoke({
          periodMonth: month,
          ...(phase === 'initial' || pageNo > 1
            ? { periodsOnly: true as const }
            : { forceRefresh: true }),
          pageNo,
          pageSize: 200,
          signal: active,
        }),
      active,
    );
    const typesByPeriod = new Map<string, Set<string>>();
    for (const { periodId, periodMonth, planTypeCode } of periods) {
      const types = typesByPeriod.get(periodId) ?? new Set<string>();
      if (periodMonth !== month || !periodId || !planTypeCode?.trim() || types.has(planTypeCode))
        throw new SalesPlanMonthlyReportError('INVALID_REPORT_PERIOD');
      types.add(planTypeCode);
      typesByPeriod.set(periodId, types);
    }
    const plans = new Map<string, GeaSalesPlanListItem>();
    const versions = new Set<string>();
    const deniedScopes: string[] = [];
    const readOrder = async (periodId: string, orderType: 'M' | 'Z') => {
      const page = await readReportScope(
        () =>
          readPages(
            (pageNo) =>
              client.list.invoke({
                periodId,
                orderType,
                pageNo,
                pageSize: 200,
                forReport: true,
                signal: active,
              }),
            active,
          ),
        active,
        onScopeDenied,
      );
      return { orderType, page } as const;
    };
    for (const [periodId, types] of typesByPeriod) {
      const pages = await Promise.all([readOrder(periodId, 'M'), readOrder(periodId, 'Z')]).catch(
        cancelReport,
      );
      for (const { orderType, page } of pages) {
        if (page === skippedReportScope) {
          deniedScopes.push(JSON.stringify([periodId, orderType]));
          continue;
        }
        for (const plan of page) {
          if (
            !plan.planId ||
            !plan.versionId ||
            !plan.dealerCode ||
            plan.periodId !== periodId ||
            !types.has(plan.planTypeCode) ||
            plan.orderType !== orderType ||
            plans.has(plan.planId) ||
            versions.has(plan.versionId)
          )
            throw new SalesPlanMonthlyReportError('INVALID_REPORT_PLAN_IDENTITY');
          plans.set(plan.planId, { ...plan });
          versions.add(plan.versionId);
        }
      }
    }
    return { typesByPeriod, plans, deniedScopes };
  };
  const before = await scan('initial');
  const plans = [...before.plans.values()];
  const sources: SalesPlanReportMonthSource[] = [];
  for (let offset = 0; offset < plans.length; offset += 200) {
    const batch = plans.slice(offset, offset + 200);
    active.throwIfAborted();
    const results = await reader.invoke({
      month,
      plans: batch.map((plan) => ({
        planId: plan.planId,
        versionId: plan.versionId,
        ...(!plan.areaName?.trim() ? { resolveAreaName: true as const } : {}),
      })),
      signal: active,
    });
    active.throwIfAborted();
    if (!Array.isArray(results) || results.length !== batch.length)
      throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_BATCH');
    for (const [index, plan] of batch.entries()) {
      const result: GeaSalesPlanReportResult = results[index];
      if (!result || result.planId !== plan.planId || result.versionId !== plan.versionId)
        throw new SalesPlanMonthlyReportError('INVALID_REPORT_PLAN_IDENTITY');
      if (result.status === 'denied' && onScopeDenied) {
        onScopeDenied();
        continue;
      }
      if (result.status !== 'complete' && result.status !== 'restricted')
        throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_BATCH');
      const { skus } = result;
      if (
        !Array.isArray(skus) ||
        !Number.isSafeInteger(plan.skuCount) ||
        plan.skuCount < 0 ||
        skus.length !== plan.skuCount ||
        new Set(skus.map((sku) => sku.id)).size !== skus.length ||
        new Set(skus.map((sku) => sku.skuCode)).size !== skus.length ||
        skus.some((sku) => !sku.id || !sku.skuCode || sku.versionId !== plan.versionId)
      )
        throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_SKUS');
      const source = { month, plan, skus: skus.map((sku) => ({ ...sku })) };
      if (result.status === 'complete' && !result.facts)
        throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_FACTS');
      collectFacts?.(source, result.status === 'complete' ? result.facts : null);
      sources.push(source);
    }
  }
  const after = await scan('verify');
  if (
    before.typesByPeriod.size !== after.typesByPeriod.size ||
    [...before.typesByPeriod].some(([id, types]) => {
      const current = after.typesByPeriod.get(id);
      return (
        !current || current.size !== types.size || [...types].some((type) => !current.has(type))
      );
    }) ||
    JSON.stringify(before.deniedScopes.sort()) !== JSON.stringify(after.deniedScopes.sort()) ||
    before.plans.size !== after.plans.size ||
    [...before.plans].some(([id, plan]) => planSnapshot(plan) !== planSnapshot(after.plans.get(id)))
  )
    throw new SalesPlanMonthlyReportError('REPORT_VERSION_CHANGED');
  return sources;
}

const numeric = (value: unknown, column: string): string => {
  if (value === undefined)
    throw new SalesPlanMonthlyReportError('UNCONFIRMED_REPORT_FIELDS', [column]);
  if (
    typeof value !== 'string' ||
    !/^-?\d+(?:\.\d+)?$/.test(value) ||
    (value.startsWith('-') && !/^-0(?:\.0+)?$/.test(value))
  )
    throw new SalesPlanMonthlyReportError('INVALID_REPORT_FIELD', [column]);
  return value;
};

const adjustment = (add: unknown, cut: unknown, column: string): string =>
  subtractExactDecimals(
    numeric(add === null ? '0' : add, column),
    numeric(cut === null ? '0' : cut, column),
  );

const text = (value: unknown, column: string): string => {
  if (value === null) return '';
  if (typeof value !== 'string')
    throw new SalesPlanMonthlyReportError('UNCONFIRMED_REPORT_FIELDS', [column]);
  return value.trim() ? value : '';
};

const gradingLabel = (value: unknown): string => {
  switch (text(value, '分级').trim()) {
    case 'FACTORY_WH':
      return '工厂级';
    case 'BRANCH_WH':
      return '分仓';
    case '':
      return '';
    default:
      throw new SalesPlanMonthlyReportError('INVALID_REPORT_FIELD', ['分级']);
  }
};

const quantity = (sku: GeaSalesPlanSku): string => {
  const value =
    sku.categoryConfirmedQty ??
    sku.areaConfirmedQty ??
    sku.provinceConfirmedQty ??
    sku.regionConfirmedQty ??
    sku.qty;
  return roundPlanQuantity(numeric(value, '月初计划'));
};

const amount = (qty: string, sku: GeaSalesPlanSku): string => {
  const result = multiplyExactDecimals(qty, numeric(sku.price, '有效版本单价'));
  if (result === undefined) throw new SalesPlanMonthlyReportError('INVALID_REPORT_AMOUNT');
  return result;
};

type Line = { plan: GeaSalesPlanListItem; sku: GeaSalesPlanSku };
type Pair = { monthly?: Line; correction?: Line };

export function salesPlanMonthlyReportRows(
  month: string,
  sources: readonly SalesPlanMonthlyReportSource[],
  readFacts: SalesPlanMonthlyReportFactsReader,
  statusText: (plan: GeaSalesPlanListItem) => string,
): SalesPlanMonthlyReportRow[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new SalesPlanMonthlyReportError('INVALID_REPORT_MONTH');
  const pairs = new Map<string, Pair>();
  for (const { plan, skus } of sources) {
    if (
      !plan.dealerCode ||
      !plan.versionId ||
      !plan.planId ||
      !['M', 'Z'].includes(plan.orderType ?? '') ||
      !Number.isSafeInteger(plan.skuCount) ||
      plan.skuCount < 0 ||
      skus.length !== plan.skuCount
    )
      throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_SOURCE');
    const codes = new Set<string>();
    for (const sku of skus) {
      if (!sku.id || !sku.skuCode || sku.versionId !== plan.versionId || codes.has(sku.skuCode))
        throw new SalesPlanMonthlyReportError('INVALID_REPORT_SKU_IDENTITY');
      codes.add(sku.skuCode);
      const key = JSON.stringify([plan.dealerCode, sku.skuCode]);
      const pair = pairs.get(key) ?? {};
      const kind = plan.orderType === 'M' ? 'monthly' : 'correction';
      if (pair[kind]) throw new SalesPlanMonthlyReportError('AMBIGUOUS_CUSTOMER_SKU_MONTH');
      pair[kind] = { plan, sku };
      pairs.set(key, pair);
    }
  }
  return [...pairs.values()]
    .map(({ monthly, correction }) => {
      const line = monthly ?? correction;
      if (!line) throw new SalesPlanMonthlyReportError('INCOMPLETE_REPORT_SOURCE');
      const { plan, sku } = line;
      const facts = readFacts(plan.dealerCode!, sku.skuCode);
      if (!facts)
        throw new SalesPlanMonthlyReportError('UNCONFIRMED_REPORT_FIELDS', [
          '分级',
          '库存组织',
          '客户类型',
          '客户组名称',
          '物料组编码',
          '物料组名称',
        ]);
      const monthlyQty = monthly
        ? quantity(monthly.sku)
        : roundPlanQuantity(numeric(sku.corrBaseQty ?? sku.qty, '月初计划'));
      const correctionQty = correction
        ? adjustment(correction.sku.adjAddQty, correction.sku.adjCutQty, '纠偏计划（客户）')
        : '0';
      const consensusQty =
        correction && [5, 10].includes(correction.plan.status)
          ? subtractExactDecimals(
              numeric(correction.sku.categoryConfirmedQty, '纠偏计划（品类）'),
              numeric(correction.sku.corrBaseQty, '纠偏基准数量'),
            )
          : '0';
      const correctedQty = addExactDecimals([monthlyQty, consensusQty]);
      const emptyFact = facts === unavailableReportFacts ? '' : 0;
      return [
        gradingLabel(facts.grading),
        text(plan.baseName, '所属基地'),
        text(facts.inventoryOrganization, '库存组织'),
        text(plan.areaName ?? null, '大区') || text(facts.fallbackAreaName ?? null, '大区'),
        text(plan.provinceName, '省区'),
        text(plan.orgName, '区域名称'),
        text(facts.customerType, '客户类型') || emptyFact,
        text(facts.customerGroup, '客户组名称') || emptyFact,
        plan.dealerCode!,
        text(plan.dealerName, '客户名称') || 0,
        text(sku.productCategName, '产品大类') || 0,
        text(facts.materialGroupCode, '物料组编码') || emptyFact,
        text(facts.materialGroupName, '物料组名称') || emptyFact,
        sku.skuCode,
        text(sku.materialDescription ?? sku.skuName, '产品名称') || 0,
        monthly ? statusText(monthly.plan) : '期初未提报',
        correction ? statusText(correction.plan) : 0,
        month,
        monthlyQty,
        correctionQty,
        consensusQty,
        correctedQty,
        monthly ? amount(monthlyQty, monthly.sku) : numeric(sku.amt, '月初计划额'),
        amount(correctedQty, correction?.sku ?? sku),
      ];
    })
    .toSorted(
      (a, b) =>
        String(a[8]).localeCompare(String(b[8])) || String(a[13]).localeCompare(String(b[13])),
    );
}
