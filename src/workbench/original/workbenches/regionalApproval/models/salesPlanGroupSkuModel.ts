import { correctionConfirmedQuantity } from './salesPlanCorrectionModel.ts';
import type { GeaSalesPlanSku } from '../../../bridge.ts';
import type { ApprovalStageId } from '../salesPlanDomain.ts';
import type { RegionalApprovalLiveRow } from '../regionalApprovalQueryModel.ts';
import {
  addExactDecimals,
  multiplyExactDecimals,
  salesPlanSkuCategoryName,
  subtractExactDecimals,
} from '../regionalApprovalQueryModel.ts';
import { salesPlanConfirmedQuantity, roundPlanQuantity } from './salesPlanQuantityModel.ts';

type GroupSkuSource = {
  plan: RegionalApprovalLiveRow;
  skus: readonly GeaSalesPlanSku[];
};

export type GroupSkuSummaryRow = {
  skuCode: string;
  categoryName: string;
  description: string;
  baseQty: string;
  qty: string;
  baseAmount: string;
  amount: string;
  adjustmentQty: string;
  adjustmentAmount: string;
};

const decimal = (value: string) => /^\d+(?:\.\d+)?$/.test(value);

export class SalesPlanGroupSkuValueError extends Error {
  constructor(
    readonly skuCode: string,
    options?: ErrorOptions,
  ) {
    super('INVALID_GROUP_SKU_VALUE', options);
  }
}

const groupSkuQuantities = (
  plan: RegionalApprovalLiveRow,
  sku: GeaSalesPlanSku,
  code: string,
  approvalRole: ApprovalStageId | undefined,
  pending: string | undefined,
) => {
  try {
    const correction = plan.orderType === 'Z';
    const qty = correction
      ? roundPlanQuantity(
          pending ??
            correctionConfirmedQuantity(
              sku,
              plan.status,
              plan.planTypeCode,
              approvalRole === 'customer' ? undefined : approvalRole,
            ),
        )
      : salesPlanConfirmedQuantity(sku, plan.status, plan.planTypeCode, approvalRole, pending);
    const baseQty = String(correction ? (sku.corrBaseQty ?? sku.qty) : sku.baseQty);
    const baseAmount = String(correction ? sku.amt : sku.amtBase);
    const price = String(sku.price);
    const amount = multiplyExactDecimals(qty, price);
    const adjustment = subtractExactDecimals(qty, baseQty);
    const adjustmentAmount = multiplyExactDecimals(adjustment, price);
    if (
      ![qty, baseQty, baseAmount, price].every(decimal) ||
      amount === undefined ||
      adjustmentAmount === undefined
    )
      throw new Error('INVALID_GROUP_SKU_DECIMAL');
    return { qty, baseQty, baseAmount, amount, adjustment, adjustmentAmount };
  } catch (cause) {
    throw new SalesPlanGroupSkuValueError(code, { cause });
  }
};

export const summarizeGroupSkus = (
  sources: readonly GroupSkuSource[],
  approvalRole?: ApprovalStageId,
  pendingValues: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
  categoryName?: string,
): GroupSkuSummaryRow[] => {
  const grouped = new Map<
    string,
    {
      categories: Set<string>;
      descriptions: Set<string>;
      baseQty: string[];
      qty: string[];
      baseAmount: string[];
      amount: string[];
      adjustmentQty: string[];
      adjustmentAmount: string[];
    }
  >();
  for (const { plan, skus } of sources) {
    const codes = skus.map((sku) => String(sku.skuCode ?? '').trim());
    if (
      skus.length !== plan.skuCount ||
      skus.some((sku) => sku.versionId !== plan.versionId) ||
      codes.includes('') ||
      new Set(codes).size !== codes.length
    )
      throw new Error('INCOMPLETE_GROUP_SKUS');
    for (const [index, sku] of skus.entries()) {
      const category = salesPlanSkuCategoryName(sku.productCategName);
      if (categoryName !== undefined && category !== categoryName) continue;
      const code = codes[index];
      const { qty, baseQty, baseAmount, amount, adjustment, adjustmentAmount } = groupSkuQuantities(
        plan,
        sku,
        code,
        approvalRole,
        pendingValues[plan.planId]?.[code],
      );
      const item = grouped.get(code) ?? {
        categories: new Set<string>(),
        descriptions: new Set<string>(),
        baseQty: [],
        qty: [],
        baseAmount: [],
        amount: [],
        adjustmentQty: [],
        adjustmentAmount: [],
      };
      item.categories.add(category);
      const description = sku.materialDescription?.trim() || sku.skuName?.trim();
      if (description) item.descriptions.add(description);
      item.baseQty.push(baseQty);
      item.qty.push(qty);
      item.baseAmount.push(baseAmount);
      item.amount.push(amount);
      item.adjustmentQty.push(adjustment);
      item.adjustmentAmount.push(adjustmentAmount);
      grouped.set(code, item);
    }
  }
  return [...grouped]
    .map(([skuCode, item]) => ({
      skuCode,
      categoryName: [...item.categories].join(' / '),
      description: [...item.descriptions].join(' / '),
      baseQty: addExactDecimals(item.baseQty),
      qty: addExactDecimals(item.qty),
      baseAmount: addExactDecimals(item.baseAmount),
      amount: addExactDecimals(item.amount),
      adjustmentQty: addExactDecimals(item.adjustmentQty),
      adjustmentAmount: addExactDecimals(item.adjustmentAmount),
    }))
    .toSorted(
      (left, right) =>
        left.categoryName.localeCompare(right.categoryName, 'zh-CN') ||
        left.skuCode.localeCompare(right.skuCode),
    );
};
