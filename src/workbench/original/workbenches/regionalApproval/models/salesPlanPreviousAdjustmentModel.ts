import type { GeaSalesPlanApprovalLog, GeaSalesPlanSku } from '../../../bridge.ts';
import {
  SALES_PLAN_RETURN_CODES,
  SALES_PLAN_ROLES,
  type SalesPlanRole,
} from '../../../salesPlanWorkflow.ts';
import { salesPlanSkuCategoryName } from '../regionalApprovalQueryModel.ts';
import type { SalesPlanQuotedAddition } from './salesPlanSubmitModel.ts';
import { correctionDecimal, correctionDisplayedQuantity } from './salesPlanCorrectionModel.ts';

type PreviousStageRow = { planId: string; versionId: string; status: number };

export const previousAdjustmentRole = (
  row: PreviousStageRow,
  viewingRole: SalesPlanRole | undefined,
  logs: readonly GeaSalesPlanApprovalLog[] = [],
): SalesPlanRole | undefined => {
  const stage = viewingRole ? SALES_PLAN_ROLES.indexOf(viewingRole) + 1 : 0;
  if (stage < 2) return undefined;
  if (viewingRole && SALES_PLAN_RETURN_CODES[viewingRole] === row.status) return viewingRole;
  if (row.status >= 1 && row.status < stage) return SALES_PLAN_ROLES[row.status - 1];
  let versionId = row.versionId;
  for (const entry of logs.toReversed()) {
    if (entry.planId !== row.planId || entry.versionId !== versionId) continue;
    if (
      entry.actionCode === 'APPROVE' &&
      (entry.toStatus === stage || (stage === 5 && entry.toStatus === 10)) &&
      entry.fromStatus != null &&
      entry.fromStatus >= 1 &&
      entry.fromStatus < stage
    )
      return SALES_PLAN_ROLES[entry.fromStatus - 1];
    if (entry.actionCode === 'RESUBMIT' && entry.toStatus >= stage) {
      const seq = Number(versionId.match(/-(\d+)$/)?.[1]);
      if (seq > 1) versionId = `${row.planId}-${seq - 1}`;
    }
  }
  return undefined;
};

type Adjustment = { categoryName: string; delta: string | undefined; price: string };
export type PreviousSkuAdjustments = ReadonlyMap<string, Adjustment>;

export function previousSkuAdjustments(
  skus: readonly GeaSalesPlanSku[],
  role: SalesPlanRole,
  returned = false,
): PreviousSkuAdjustments {
  return new Map(
    skus.map((sku) => {
      const confirmed = role === 'customer' ? undefined : sku[`${role}ConfirmedQty`];
      const delta =
        role === 'customer'
          ? sku.adjAddQty == null && sku.adjCutQty == null
            ? undefined
            : correctionDecimal(sku.adjAddQty ?? '0')
                .minus(sku.adjCutQty ?? '0')
                .toFixed()
          : confirmed == null || confirmed === '' || (returned && sku.corrBaseQty == null)
            ? undefined
            : correctionDecimal(confirmed)
                .minus(sku.corrBaseQty ?? sku.qty)
                .toFixed();
      return [
        String(sku.skuCode),
        { categoryName: salesPlanSkuCategoryName(sku.productCategName), delta, price: sku.price },
      ];
    }),
  );
}

export function currentCorrectionPlan(
  row: PreviousStageRow & { planTypeCode: string; skuCount: number },
  skus: readonly GeaSalesPlanSku[],
  role: SalesPlanRole | undefined,
  pending: Readonly<Record<string, string>> = {},
  additions: readonly SalesPlanQuotedAddition[] | null = [],
) {
  if (
    !additions ||
    skus.length !== row.skuCount ||
    skus.some((sku) => sku.versionId !== row.versionId)
  )
    return undefined;
  let preview = additions.length > 0;
  let quantity = correctionDecimal('0');
  let amount = correctionDecimal('0');
  const lines: Adjustment[] = [];
  const append = (qty: string, base: string, price: string, category: string) => {
    const value = correctionDecimal(qty);
    quantity = quantity.plus(value);
    amount = amount.plus(value.times(correctionDecimal(price)).toDecimalPlaces(2));
    lines.push({
      categoryName: salesPlanSkuCategoryName(category),
      delta: value.minus(base).toFixed(),
      price,
    });
  };
  for (const sku of skus) {
    const edit = pending[sku.skuCode];
    if (
      role &&
      role !== 'customer' &&
      SALES_PLAN_RETURN_CODES[role] === row.status &&
      edit === undefined &&
      (sku[`${role}ConfirmedQty`] == null || sku[`${role}ConfirmedQty`] === '')
    )
      return undefined;
    const saved = correctionDisplayedQuantity(sku, row.status, row.planTypeCode, role);
    const qty =
      edit === undefined
        ? saved
        : correctionDisplayedQuantity(sku, row.status, row.planTypeCode, role, edit);
    if (!/^\d+$/.test(qty) || !/^\d+(?:\.\d+)?$/.test(sku.price)) return undefined;
    if (qty !== saved) preview = true;
    append(qty, sku.corrBaseQty ?? sku.qty, sku.price, sku.productCategName);
  }
  for (const item of additions) append(item.qty, '0', item.price, item.productCategName);
  return { quantity: quantity.toFixed(), amount: amount.toFixed(2), lines, preview };
}

export function previousAdjustmentTotals(
  lines: Iterable<Adjustment | undefined>,
  category?: string,
) {
  let add = correctionDecimal('0');
  let cut = correctionDecimal('0');
  let known = false;
  let addAmount = correctionDecimal('0');
  let cutAmount = correctionDecimal('0');
  for (const line of lines) {
    if (line?.delta === undefined || (category !== undefined && line.categoryName !== category))
      continue;
    if (!/^\d+(?:\.\d+)?$/.test(line.price)) return undefined;
    known = true;
    const delta = correctionDecimal(line.delta);
    const money = delta.times(line.price).toDecimalPlaces(2);
    if (delta.isNegative()) {
      cut = cut.minus(delta);
      cutAmount = cutAmount.minus(money);
    } else {
      add = add.plus(delta);
      addAmount = addAmount.plus(money);
    }
  }
  return known
    ? {
        add: add.toFixed(),
        cut: cut.toFixed(),
        addAmount: addAmount.toFixed(2),
        cutAmount: cutAmount.toFixed(2),
      }
    : undefined;
}
