import { Decimal } from 'decimal.js';
import {
  SALES_PLAN_ROLES,
  salesPlanWorkflow,
  type SalesPlanWorkflowRow,
  type SalesPlanRole,
} from '../../../salesPlanWorkflow.ts';
import type {
  GeaSalesPlanAddedSku,
  GeaSalesPlanDetail,
  GeaSalesPlanSku,
} from '../../../contracts.ts';
import type { ApprovalStageId } from '../salesPlanDomain.ts';
import { salesPlanAccessForRow } from './salesPlanAccessModel.ts';
import { roundPlanQuantity, salesPlanZeroBaselineSku } from './salesPlanQuantityModel.ts';
export { salesPlanZeroBaselineSku } from './salesPlanQuantityModel.ts';

const Exact = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });

const zeroQuantity = /^[+-]?0+(?:\.0+)?$/;

export const isZeroCorrectionSku = (confirmed: string, adjustment: string): boolean =>
  zeroQuantity.test(confirmed) && zeroQuantity.test(adjustment);

export type CorrectionNode = Exclude<SalesPlanRole, 'customer'>;
export type CorrectionFields = Partial<
  Record<
    | `${CorrectionNode}${'AdjAddQty' | 'AdjCutQty' | 'AdjAddAmount' | 'AdjCutAmount' | 'ConfirmedQty' | 'ConfirmedAmount'}`
    | 'adjAddQty'
    | 'adjCutQty'
    | 'adjAddAmount'
    | 'adjCutAmount',
    string | null
  >
>;
export type CorrectionSku = Pick<GeaSalesPlanSku, 'qty' | 'price'> & CorrectionFields;
export function correctionDecimal(value: unknown): Decimal {
  if (typeof value !== 'string' || !/^[+-]?\d+(?:\.\d+)?$/.test(value))
    throw new Error('纠偏数据缺失或格式错误');
  return new Exact(value);
}

export function correctionNodeQuantities(
  sku: CorrectionSku,
  status: number,
  typeCode: string,
  includeCurrent = true,
  workflowRows?: readonly SalesPlanWorkflowRow[],
  selectedRole?: CorrectionNode,
): { addQty: string; cutQty: string } {
  const flow = salesPlanWorkflow(typeCode, workflowRows);
  const roles = selectedRole
    ? SALES_PLAN_ROLES.slice(0, SALES_PLAN_ROLES.indexOf(selectedRole) + 1)
        .toReversed()
        .filter((role) => role === selectedRole || flow.pending(role) !== undefined)
    : flow.confirmationRoles(status);
  const selected = includeCurrent ? roles : roles.slice(1);
  const value = (suffix: 'AdjAddQty' | 'AdjCutQty') => {
    for (const role of selected) {
      const candidate =
        role === 'customer'
          ? sku[suffix === 'AdjAddQty' ? 'adjAddQty' : 'adjCutQty']
          : sku[`${role}${suffix}`];
      if (candidate != null) {
        const quantity = correctionDecimal(candidate);
        if (quantity.isNegative()) throw new Error('纠偏追加与追减数量不可为负');
        return quantity;
      }
    }
    return correctionDecimal('0');
  };
  return { addQty: value('AdjAddQty').toFixed(), cutQty: value('AdjCutQty').toFixed() };
}
export function correctionDecision(
  sku: CorrectionSku,
  status: number,
  typeCode: string,
  includeCurrent = true,
  workflowRows?: readonly SalesPlanWorkflowRow[],
  selectedRole?: CorrectionNode,
): string {
  const value = correctionNodeQuantities(
    sku,
    status,
    typeCode,
    includeCurrent,
    workflowRows,
    selectedRole,
  );
  return correctionDecimal(value.addQty).minus(value.cutQty).toFixed();
}
export function correctionConfirmedQuantity(
  sku: CorrectionSku,
  status: number,
  typeCode: string,
  selectedRole?: CorrectionNode,
): string {
  const flow = salesPlanWorkflow(typeCode);
  const roles = selectedRole
    ? SALES_PLAN_ROLES.slice(0, SALES_PLAN_ROLES.indexOf(selectedRole) + 1)
        .toReversed()
        .filter((role) => role === selectedRole || flow.pending(role) !== undefined)
    : flow.confirmationRoles(status);
  for (const role of roles) {
    if (role === 'customer') continue;
    const confirmed = sku[`${role}ConfirmedQty`];
    if (confirmed != null) return correctionDecimal(confirmed).toFixed();
  }
  return correctionDecimal(sku.qty)
    .plus(
      correctionDecision(sku, status, typeCode, selectedRole !== 'region', undefined, selectedRole),
    )
    .toFixed();
}

export function correctionDisplayedQuantity(
  sku: CorrectionSku,
  status: number,
  typeCode: string,
  role?: ApprovalStageId,
  pending?: string,
): string {
  return roundPlanQuantity(
    pending ??
      correctionConfirmedQuantity(sku, status, typeCode, role === 'customer' ? undefined : role),
  );
}

export function verifySalesPlanAddedSkus(
  detail: GeaSalesPlanDetail,
  additions: readonly GeaSalesPlanAddedSku[],
  node: number,
  rowKind: 'new' | 'existing' = 'new',
): boolean {
  const role = SALES_PLAN_ROLES[node - 1];
  if (!role) return false;
  const byCode = new Map(detail.skus.map((sku) => [sku.skuCode, sku]));
  const correction = detail.currentVersion.orderType === 'Z';
  try {
    return additions.every(({ skuCode, qty }) => {
      const sku = byCode.get(skuCode);
      if (!sku || sku.versionId !== detail.currentVersion.id) return false;
      const price = correctionDecimal(sku.price);
      const quantity = correctionDecimal(qty);
      const amount = price.mul(quantity).toDecimalPlaces(2);
      if (!price.gt(0) || !correctionDecimal(sku.baseQty).isZero()) return false;
      if (correction) {
        if (
          !salesPlanZeroBaselineSku(sku) ||
          !correctionDecimal(sku.amtBase).isZero() ||
          !correctionDecimal(sku.amt).isZero()
        )
          return false;
        if (rowKind === 'new') {
          if (
            role !== 'customer' &&
            !(['adjAddQty', 'adjCutQty', 'adjAddAmount', 'adjCutAmount'] as const).every((field) =>
              correctionDecimal(sku[field]).isZero(),
            )
          )
            return false;
          if (
            SALES_PLAN_ROLES.some(
              (other) =>
                other !== 'customer' &&
                other !== role &&
                (
                  [
                    'AdjAddQty',
                    'AdjCutQty',
                    'AdjAddAmount',
                    'AdjCutAmount',
                    'ConfirmedQty',
                    'ConfirmedAmount',
                  ] as const
                ).some((suffix) => sku[`${other}${suffix}`] != null),
            )
          )
            return false;
        }
        const addQty = role === 'customer' ? sku.adjAddQty : sku[`${role}AdjAddQty`];
        const cutQty = role === 'customer' ? sku.adjCutQty : sku[`${role}AdjCutQty`];
        const addAmount = role === 'customer' ? sku.adjAddAmount : sku[`${role}AdjAddAmount`];
        const cutAmount = role === 'customer' ? sku.adjCutAmount : sku[`${role}AdjCutAmount`];
        if (
          !quantity.eq(correctionDecimal(addQty)) ||
          !correctionDecimal(cutQty).isZero() ||
          !amount.eq(correctionDecimal(addAmount)) ||
          !correctionDecimal(cutAmount).isZero()
        )
          return false;
        if (role === 'customer') return correctionDecimal(sku.amt).isZero();
      }
      const confirmedQty = role === 'customer' ? sku.qty : sku[`${role}ConfirmedQty`];
      const confirmedAmount = role === 'customer' ? sku.amt : sku[`${role}ConfirmedAmount`];
      return (
        quantity.eq(correctionDecimal(confirmedQty)) &&
        amount.eq(correctionDecimal(confirmedAmount))
      );
    });
  } catch {
    return false;
  }
}

export function correctionLine(
  sku: Pick<GeaSalesPlanSku, 'qty' | 'price' | 'amt' | 'corrBaseQty'>,
  input: string,
) {
  if (!/^[+-]?\d{1,15}(?:\.\d{1,3})?$/.test(input)) throw new Error('调整量最多三位小数');
  const base = correctionDecimal(sku.qty),
    price = correctionDecimal(sku.price),
    delta = correctionDecimal(input);
  const qty = base.plus(delta);
  const addQty = delta.isNegative() ? correctionDecimal('0') : delta;
  const cutQty = delta.isNegative() ? delta.negated() : correctionDecimal('0');
  const addAmount = addQty.times(price).toFixed(2);
  const cutAmount = cutQty.times(price).toFixed(2);
  if (base.isNegative() || price.isNegative() || qty.isNegative())
    throw new Error('纠偏后计划数量不可为负');
  if (qty.gte('1000000000000000')) throw new Error('纠偏后计划数量超出范围');
  return {
    baseQty: base.toFixed(),
    qty: qty.toFixed(),
    amount: correctionDecimal(sku.amt).plus(addAmount).minus(cutAmount).toFixed(2),
    delta: delta.toFixed(),
    deltaAmount: delta.times(price).toFixed(2),
    addQty: addQty.toFixed(),
    cutQty: cutQty.toFixed(),
    addAmount,
    cutAmount,
    participates: !base.isZero() || !delta.isZero(),
  };
}
export function correctionDisplay(value: string | null | undefined, kind: 'money' | 'quantity') {
  try {
    const number = correctionDecimal(value);
    const sign = number.isNegative() && !number.isZero() ? '−' : '';
    const absolute = number.abs();
    const large = absolute.gte(10000);
    const group = (raw: string) => raw.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const numeric = large ? absolute.div(10000).toFixed(2) + '万' : group(absolute.toFixed());
    return {
      display: kind === 'money' ? `${sign}¥${numeric}` : `${sign}${numeric}件`,
      exact:
        kind === 'money'
          ? `${sign}¥${group(absolute.toFixed(2))}`
          : `${sign}${group(absolute.toFixed(3))}件`,
    };
  } catch {
    return { display: '—', exact: '—' };
  }
}

export function correctionAccess(
  detail: GeaSalesPlanDetail,
  workflowRows?: readonly SalesPlanWorkflowRow[],
  selectedRole?: CorrectionNode,
  stages: readonly ApprovalStageId[] = [],
) {
  const v = detail.currentVersion;
  const flow = salesPlanWorkflow(v.planTypeCode, workflowRows);
  const actor = flow.actor(v.status);
  const role = selectedRole ?? actor;
  if (
    v.orderType !== 'Z' ||
    !v.effective ||
    detail.correctionContext?.monthlyApproved === false ||
    detail.correctionContext?.approvalOpen === false ||
    !role ||
    role === 'customer' ||
    role !== actor ||
    !stages.includes(role)
  )
    return undefined;
  return salesPlanAccessForRow(
    { planId: v.planId, versionId: v.id, status: v.status, planTypeCode: v.planTypeCode },
    detail,
    stages,
    role,
    workflowRows,
  );
}

export function correctionAdjustments(
  detail: GeaSalesPlanDetail,
  edits: Record<string, string>,
  workflowRows?: readonly SalesPlanWorkflowRow[],
  selectedRole?: CorrectionNode,
) {
  return detail.skus.flatMap((sku) => {
    const delta =
      edits[sku.skuCode] ??
      (sku.nodeAdjAddQty != null && sku.nodeAdjCutQty != null
        ? correctionDecimal(sku.nodeAdjAddQty).minus(sku.nodeAdjCutQty).toFixed()
        : undefined) ??
      correctionDecision(
        sku,
        detail.currentVersion.status,
        detail.currentVersion.planTypeCode,
        true,
        workflowRows,
        selectedRole,
      );
    const line = correctionLine(sku, delta);
    return [{ skuCode: sku.skuCode, adjustQty: line.delta }];
  });
}
