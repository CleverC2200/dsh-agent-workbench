import type { GeaSalesPlanApprovalLog, GeaSalesPlanSku } from '../../../bridge.ts';
import { SALES_PLAN_ROLES, type SalesPlanRole } from '../../../salesPlanWorkflow.ts';
import { salesPlanSkuCategoryName } from '../regionalApprovalQueryModel.ts';
import { correctionDecimal } from './salesPlanCorrectionModel.ts';

type PreviousStageRow = { planId: string; versionId: string; status: number };

export const previousAdjustmentRole = (
  row: PreviousStageRow,
  viewingRole: SalesPlanRole | undefined,
  logs: readonly GeaSalesPlanApprovalLog[] = [],
): SalesPlanRole | undefined => {
  const stage = viewingRole ? SALES_PLAN_ROLES.indexOf(viewingRole) + 1 : 0;
  if (stage < 2) return undefined;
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

export type PreviousSkuAdjustments = ReadonlyMap<
  string,
  { categoryName: string; delta: string | undefined }
>;

export function previousSkuAdjustments(
  skus: readonly GeaSalesPlanSku[],
  role: SalesPlanRole,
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
          : confirmed == null
            ? undefined
            : correctionDecimal(confirmed)
                .minus(sku.corrBaseQty ?? sku.qty)
                .toFixed();
      return [
        String(sku.skuCode),
        { categoryName: salesPlanSkuCategoryName(sku.productCategName), delta },
      ];
    }),
  );
}

export function previousAdjustmentTotals(deltas: Iterable<string | undefined>) {
  let add = correctionDecimal('0');
  let cut = correctionDecimal('0');
  let known = false;
  for (const delta of deltas) {
    if (delta === undefined) continue;
    known = true;
    const amount = correctionDecimal(delta);
    if (amount.isNegative()) cut = cut.minus(amount);
    else add = add.plus(amount);
  }
  return known ? { add: add.toFixed(), cut: cut.toFixed() } : undefined;
}
