import { salesPlanConflictErrorKind } from './salesPlanActionModel.ts';
import {
  correctionConfirmedQuantity,
  correctionDecision,
  salesPlanZeroBaselineSku,
  verifySalesPlanAddedSkus,
  correctionLine,
  correctionDecimal,
} from './salesPlanCorrectionModel.ts';

import { salesPlanWorkflow, type SalesPlanWorkflowRow } from '../../../salesPlanWorkflow.ts';
import type { ApprovalStageId } from '../salesPlanDomain.ts';
import { isBackendHttpError } from '../../../http-error.ts';
import type {
  GeaSalesPlanAddedSku,
  GeaSalesPlanDetail,
  GeaSalesPlanPeriod,
  GeaSalesPlanSku,
  GeaSalesPlanSubmitItem,
  GeaSalesPlanSubmitParams,
  GeaSalesPlanSubmitReceipt,
  GeaSalesPlanSubmitRequest,
  GeaSalesPlanVersion,
} from '../../../bridge.ts';

export type SalesPlanCurrentUser = { id: string; username: string };

export type SalesPlanSubmitClient = {
  detail: {
    invoke: (query: { planId: string; signal?: AbortSignal }) => Promise<GeaSalesPlanDetail>;
  };
  versionSkus: {
    invoke: (query: { versionId: string; signal?: AbortSignal }) => Promise<GeaSalesPlanSku[]>;
  };
  currentUser: { invoke: () => Promise<SalesPlanCurrentUser> };
  submit: {
    invoke: (params: GeaSalesPlanSubmitParams) => Promise<GeaSalesPlanSubmitReceipt>;
  };
};

export type SalesPlanQuotedAddition = GeaSalesPlanAddedSku & {
  productCategName: string;
  price: string;
};

export type SalesPlanResubmitSource = {
  period: GeaSalesPlanPeriod;
  planId: string;
  versionId: string;
  detail: GeaSalesPlanDetail;
  skus: GeaSalesPlanSku[];
  currentUser: SalesPlanCurrentUser;
  channelCode?: string;
  addedSkus?: readonly SalesPlanQuotedAddition[];
  confirmedQuantities?: Record<string, string>;
};

export type SalesPlanSubmitInput = {
  request: GeaSalesPlanSubmitRequest;
  sourceSummary: {
    skuCount: number;
    submittedQty: string;
    submittedAmount: string;
  };
  expected: {
    planId: string;
    previousVersionId: string;
    nextSeq: number;
    nextStatus: number;
  };
};

export const salesPlanCanResubmit = (
  version: GeaSalesPlanVersion,
  stages: readonly ApprovalStageId[],
  userId?: string,
): boolean => {
  if (!version.effective || version.status < 6 || version.status > 9) return false;
  if (version.status === 6) return Boolean(userId && version.submitter === userId);
  const role = version.status === 7 ? 'region' : version.status === 8 ? 'province' : 'area';
  return stages.includes(role);
};

export type SalesPlanSubmitErrorKind =
  | 'validation'
  | 'sourceMismatch'
  | 'authentication'
  | 'serviceAuthentication'
  | 'serviceCredential'
  | 'serviceSignedOut'
  | 'serviceConfiguration'
  | 'serviceTenant'
  | 'configuration'
  | 'permission'
  | 'conflict'
  | 'rateLimited'
  | 'serviceUnavailable'
  | 'retryExhausted'
  | 'unavailable'
  | 'failed';

export class SalesPlanSubmitError extends Error {
  constructor(
    readonly kind: SalesPlanSubmitErrorKind,
    readonly retrySameIntent: boolean,
    readonly retryAfterMs?: number,
    options?: ErrorOptions,
  ) {
    super(kind, options);
    this.name = 'SalesPlanSubmitError';
  }
}

const POSITIVE_LONG_PATTERN = /^[1-9]\d*$/;
const MAX_SIGNED_LONG = BigInt('9223372036854775807');
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const CHANNEL_PATTERN = /^[a-z0-9]{1,12}$/;
const BUSINESS_PLAN_ID_PATTERN = /^p-([a-z0-9]{1,12})-(\d{4}-(?:0[1-9]|1[0-2]))-\d{5}$/;

const fail = (kind: SalesPlanSubmitErrorKind = 'validation'): never => {
  throw new SalesPlanSubmitError(kind, false);
};

const validateText = (value: string, max: number): string => {
  const normalized = value.trim();
  if (!normalized || Array.from(value).length > max) return fail();
  return normalized;
};

const validateOptionalText = (
  value: string | null | undefined,
  max: number,
): string | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  if (Array.from(value).length > max) return fail();
  return value;
};

const validatePositiveLong = (value: string | null | undefined): string => {
  if (
    typeof value !== 'string' ||
    !POSITIVE_LONG_PATTERN.test(value) ||
    BigInt(value) > MAX_SIGNED_LONG
  )
    return fail();
  return value;
};

const parseSubmitDecimal = (
  value: string,
  maxInteger: number,
  maxFraction: number,
  targetScale: number,
  signed = false,
): { scaled: bigint; canonical: string } => {
  const match = value.trim().match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match || (!signed && match[1])) return fail();
  const [, sign, whole, fraction = ''] = match;
  const integerDigits = whole.replace(/^0+/, '').length || 1;
  if (integerDigits > maxInteger || fraction.length > maxFraction) return fail();
  const integer = BigInt(whole);
  const paddedFraction = fraction.padEnd(targetScale, '0');
  const magnitude = integer * BigInt(`1${'0'.repeat(targetScale)}`) + BigInt(paddedFraction || '0');
  const negative = sign === '-' && magnitude !== 0n;
  return {
    scaled: negative ? -magnitude : magnitude,
    canonical: `${negative ? '-' : ''}${integer}${targetScale > 0 ? `.${paddedFraction}` : ''}`,
  };
};

const fixedDecimal = (scaled: bigint, scale: number): string => {
  const raw = scaled.toString().padStart(scale + 1, '0');
  return scale === 0 ? raw : `${raw.slice(0, -scale)}.${raw.slice(-scale)}`;
};

export const salesPlanPeriodMonthForPlanId = (planId: string): string | undefined =>
  planId.trim().match(BUSINESS_PLAN_ID_PATTERN)?.[2];

export const salesPlanChannelCodeForPlanId = (
  planId: string,
  periodMonth: string,
): string | undefined => {
  const match = planId.trim().match(BUSINESS_PLAN_ID_PATTERN);
  return match?.[2] === periodMonth ? match[1] : undefined;
};

const validateSku = (sku: GeaSalesPlanSku, correction: boolean) => {
  const qty = parseSubmitDecimal(sku.qty, 15, 3, 3);
  const price = parseSubmitDecimal(sku.price, 14, 4, 4);
  return {
    item: {
      skuCode: validatePositiveLong(sku.skuCode),
      productCategName: validateText(sku.productCategName, 128),
      baseQty: parseSubmitDecimal(sku.baseQty, 15, 3, 3, correction).canonical,
      qty: qty.canonical,
      price: price.canonical,
    },
    qty: qty.scaled,
    roundedAmount: (qty.scaled * price.scaled + BigInt(50_000)) / BigInt(100_000),
  };
};

export const prepareSalesPlanResubmit = (
  source: SalesPlanResubmitSource,
  rows?: readonly SalesPlanWorkflowRow[],
): SalesPlanSubmitInput => {
  const version: GeaSalesPlanVersion = source.detail.currentVersion;
  const nextStatus = salesPlanWorkflow(version.planTypeCode, rows).resubmit(version.status);
  const correction = version.orderType === 'Z';
  if (
    !nextStatus ||
    !version.effective ||
    version.planId !== source.planId ||
    version.id !== source.versionId ||
    version.periodId !== source.period.periodId ||
    version.planTypeCode !== source.period.planTypeCode ||
    version.status < 6 ||
    version.status > 9 ||
    !['M', 'Z'].includes(version.orderType ?? '') ||
    source.skus.length < 1 ||
    source.skus.length + (source.addedSkus?.length ?? 0) > 5000
  ) {
    return fail('sourceMismatch');
  }

  if (!MONTH_PATTERN.test(source.period.periodMonth)) return fail();
  const derivedChannelCode = salesPlanChannelCodeForPlanId(
    version.planId,
    source.period.periodMonth,
  );
  const suppliedChannelCode = source.channelCode?.trim();
  if (
    !derivedChannelCode ||
    (suppliedChannelCode !== undefined &&
      (!CHANNEL_PATTERN.test(suppliedChannelCode) || suppliedChannelCode !== derivedChannelCode))
  ) {
    return fail('sourceMismatch');
  }
  const channelCode = suppliedChannelCode ?? derivedChannelCode;
  validatePositiveLong(source.period.periodId);
  const dealerCode = validatePositiveLong(version.dealerCode);
  const planTypeCode = validateText(source.period.planTypeCode, 32);
  const submitterCode = validateText(source.currentUser.id, 64);
  const submitterName = validateOptionalText(source.currentUser.username, 128);

  const skuCodes = new Set<string>();
  let totalQty = BigInt(0);
  let totalAmount = BigInt(0);
  const items: GeaSalesPlanSubmitItem[] = source.skus.map((sku) => {
    if (sku.versionId !== version.id || skuCodes.has(sku.skuCode)) return fail('sourceMismatch');
    skuCodes.add(sku.skuCode);
    const validated = validateSku(sku, correction);
    if (correction) {
      const line = correctionLine(
        sku,
        correctionDecision(sku, 0, version.planTypeCode, true, rows),
      );
      const confirmed = source.confirmedQuantities?.[sku.skuCode];
      const confirmedQty =
        confirmed === undefined ? undefined : parseSubmitDecimal(confirmed, 15, 3, 3).canonical;
      if (confirmed !== undefined && (version.status === 6 || !salesPlanZeroBaselineSku(sku)))
        return fail();
      const quantity =
        confirmedQty ??
        (salesPlanZeroBaselineSku(sku) && version.status > 6
          ? correctionConfirmedQuantity(sku, version.status, version.planTypeCode)
          : line.qty);
      totalQty += parseSubmitDecimal(quantity, 15, 3, 3).scaled;
      totalAmount += parseSubmitDecimal(
        correctionDecimal(quantity).mul(sku.price).toFixed(2),
        16,
        2,
        2,
      ).scaled;
      return {
        ...validated.item,
        adjAddQty: line.addQty,
        adjCutQty: line.cutQty,
        ...(confirmedQty === undefined ? {} : { confirmedQty }),
      };
    }
    totalQty += validated.qty;
    totalAmount += validated.roundedAmount;
    return validated.item;
  });

  for (const addition of source.addedSkus ?? []) {
    const skuCode = validatePositiveLong(addition.skuCode);
    if (skuCodes.has(skuCode)) return fail('sourceMismatch');
    skuCodes.add(skuCode);
    const qty = parseSubmitDecimal(addition.qty, 15, 3, 3);
    const price = parseSubmitDecimal(addition.price, 14, 4, 4);
    if (price.scaled <= 0) return fail();
    items.push({
      skuCode,
      productCategName: validateText(addition.productCategName, 128),
      price: price.canonical,
      baseQty: '0.000',
      qty: correction ? '0.000' : qty.canonical,
      useLatestSkuPrice: true,
      ...(correction
        ? version.status === 6
          ? { adjAddQty: qty.canonical, adjCutQty: '0' }
          : { adjAddQty: '0', adjCutQty: '0', confirmedQty: qty.canonical }
        : {}),
    });
    totalQty += qty.scaled;
    totalAmount += (qty.scaled * price.scaled + 50_000n) / 100_000n;
  }
  const versionQty = parseSubmitDecimal(version.targetQty, 15, 3, 3).canonical;
  const versionAmount = parseSubmitDecimal(version.targetAmount, 16, 2, 2).canonical;

  return {
    request: {
      ...(correction ? { adjustmentMode: 'ABSOLUTE_NET' as const } : {}),
      orderType: version.orderType as 'M' | 'Z',
      status: nextStatus,
      periodId: source.period.periodId,
      periodMonth: source.period.periodMonth,
      planTypeCode,
      channelCode,
      dealerCode,
      orgCode: validateOptionalText(version.orgCode, 64),
      provinceCode: validateOptionalText(version.provinceCode, 64),
      areaCode: validateOptionalText(version.areaCode, 64),
      baseName: validateOptionalText(version.baseName, 64),
      targetQty: versionQty,
      targetAmount: versionAmount,
      submitterCode,
      submitterName,
      items,
    },
    sourceSummary: {
      skuCount: items.length,
      submittedQty: fixedDecimal(totalQty, 3),
      submittedAmount: fixedDecimal(totalAmount, 2),
    },
    expected: {
      planId: version.planId,
      previousVersionId: version.id,
      nextSeq: version.seq + 1,
      nextStatus,
    },
  };
};

const retryAfterMsFromDetails = (details: unknown): number | undefined => {
  if (!details || typeof details !== 'object') return undefined;
  const value = (details as { retryAfterMs?: unknown }).retryAfterMs;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
};

export const classifySalesPlanSubmitError = (error: unknown): SalesPlanSubmitError => {
  if (error instanceof SalesPlanSubmitError) return error;
  if (isBackendHttpError(error)) {
    if (
      error.details &&
      typeof error.details === 'object' &&
      'resubmitUnavailableReason' in error.details
    ) {
      const reason = error.details.resubmitUnavailableReason;
      const kind =
        reason === 'signed-out'
          ? 'serviceSignedOut'
          : reason === 'configuration'
            ? 'serviceConfiguration'
            : reason === 'tenant'
              ? 'serviceTenant'
              : reason === 'credential'
                ? 'serviceCredential'
                : undefined;
      if (kind) return new SalesPlanSubmitError(kind, false, undefined, { cause: error });
    }
    if (error.status === 400)
      return new SalesPlanSubmitError('validation', false, undefined, { cause: error });
    if (
      error.status === 401 &&
      error.details &&
      typeof error.details === 'object' &&
      'authentication' in error.details &&
      error.details.authentication === 'service'
    )
      return new SalesPlanSubmitError('serviceAuthentication', false, undefined, { cause: error });
    if (error.status === 401)
      return new SalesPlanSubmitError('authentication', false, undefined, { cause: error });
    if (error.status === 403)
      return new SalesPlanSubmitError('permission', false, undefined, { cause: error });
    if (error.status === 409)
      return new SalesPlanSubmitError(salesPlanConflictErrorKind(error.details), false, undefined, {
        cause: error,
      });
    if (
      error.details &&
      typeof error.details === 'object' &&
      'retrySameIntent' in error.details &&
      error.details.retrySameIntent === false
    )
      return new SalesPlanSubmitError('failed', false, undefined, { cause: error });
    if (
      error.details &&
      typeof error.details === 'object' &&
      'retrySameIntent' in error.details &&
      error.details.retrySameIntent === true
    )
      return new SalesPlanSubmitError('unavailable', true, undefined, { cause: error });
    if (error.status === 429) {
      return new SalesPlanSubmitError(
        'rateLimited',
        false,
        retryAfterMsFromDetails(error.details),
        { cause: error },
      );
    }
    if (error.status >= 500) {
      const rejected =
        error.details &&
        typeof error.details === 'object' &&
        'retryable' in error.details &&
        error.details.retryable === false;
      return new SalesPlanSubmitError(
        rejected ? 'failed' : 'serviceUnavailable',
        false,
        undefined,
        { cause: error },
      );
    }
    return new SalesPlanSubmitError('failed', false, undefined, { cause: error });
  }
  if (error instanceof TypeError)
    return new SalesPlanSubmitError('unavailable', true, undefined, { cause: error });
  return new SalesPlanSubmitError('failed', false, undefined, { cause: error });
};

const validSubmitReceipt = (
  input: SalesPlanSubmitInput,
  requestId: string,
  receipt: GeaSalesPlanSubmitReceipt,
): boolean =>
  receipt.planId === input.expected.planId &&
  typeof receipt.versionId === 'string' &&
  receipt.versionId !== input.expected.previousVersionId &&
  receipt.versionId.trim().length > 0 &&
  Number.isSafeInteger(receipt.seq) &&
  receipt.seq > 0 &&
  Number.isSafeInteger(receipt.status) &&
  receipt.status >= 0 &&
  receipt.status <= 10 &&
  receipt.requestId === requestId &&
  typeof receipt.traceId === 'string' &&
  receipt.traceId.trim().length > 0 &&
  (receipt.auditId == null || typeof receipt.auditId === 'string');

export const salesPlanSubmitReceiptMatches = (
  input: SalesPlanSubmitInput,
  requestId: string,
  receipt: GeaSalesPlanSubmitReceipt,
): boolean =>
  validSubmitReceipt(input, requestId, receipt) &&
  receipt.seq === input.expected.nextSeq &&
  receipt.status === input.expected.nextStatus;

export class SalesPlanSubmitAttempt {
  private static readonly MAX_CALLS = 3;
  private command?: GeaSalesPlanSubmitParams;
  private input?: SalesPlanSubmitInput;
  private inFlight?: Promise<GeaSalesPlanSubmitReceipt>;
  private receipt?: GeaSalesPlanSubmitReceipt;
  private failure?: SalesPlanSubmitError;
  private callCount = 0;

  constructor(
    private readonly client: Pick<SalesPlanSubmitClient, 'submit'>,
    private readonly createId: () => string = () => crypto.randomUUID(),
  ) {}

  submit(input: SalesPlanSubmitInput): Promise<GeaSalesPlanSubmitReceipt> {
    if (this.receipt) return Promise.resolve(this.receipt);
    if (this.inFlight) return this.inFlight;
    if (this.command)
      return Promise.reject(this.failure ?? new SalesPlanSubmitError('failed', false));

    this.input = input;
    this.command = {
      source: { planId: input.expected.planId, versionId: input.expected.previousVersionId },
      request: input.request,
      idempotencyKey: `gea-sales-plan-submit:${this.createId()}`,
      requestId: this.createId(),
    };
    return this.invoke();
  }

  retry(): Promise<GeaSalesPlanSubmitReceipt> {
    if (this.receipt) return Promise.resolve(this.receipt);
    if (this.inFlight) return this.inFlight;
    if (!this.command || !this.failure?.retrySameIntent) {
      return Promise.reject(this.failure ?? new SalesPlanSubmitError('failed', false));
    }
    if (this.callCount >= SalesPlanSubmitAttempt.MAX_CALLS) {
      return Promise.reject(this.exhausted());
    }
    return this.invoke();
  }

  resultConfirmed(detail: GeaSalesPlanDetail, sourceSkus: readonly GeaSalesPlanSku[]): boolean {
    const input = this.input;
    const command = this.command;
    if (!input || !command) return false;
    const current = detail.currentVersion;
    if (
      current.planId !== input.expected.planId ||
      current.id === input.expected.previousVersionId ||
      current.seq !== input.expected.nextSeq ||
      !current.effective ||
      (this.receipt &&
        (!validSubmitReceipt(input, command.requestId, this.receipt) ||
          this.receipt.seq !== input.expected.nextSeq ||
          ![input.expected.nextStatus, 10].includes(this.receipt.status) ||
          this.receipt.versionId !== current.id)) ||
      !detail.versions.some(
        (version) =>
          version.id === input.expected.previousVersionId &&
          version.planId === current.planId &&
          !version.effective,
      ) ||
      !detail.logs.some(
        (log) =>
          log.planId === current.planId &&
          log.versionId === current.id &&
          log.requestId === command.requestId &&
          log.actionCode === 'RESUBMIT',
      )
    )
      return false;
    if (current.status === 10) return true;
    return (
      current.status === input.expected.nextStatus &&
      salesPlanResubmitReadbackMatches(
        input.expected.previousVersionId,
        {
          planId: current.planId,
          versionId: current.id,
          seq: current.seq,
          status: current.status,
          requestId: command.requestId,
        },
        detail,
        input.request,
        sourceSkus,
      )
    );
  }

  private invoke(): Promise<GeaSalesPlanSubmitReceipt> {
    const command = this.command;
    const input = this.input;
    if (!command || !input) return Promise.reject(new SalesPlanSubmitError('failed', false));
    if (this.callCount >= SalesPlanSubmitAttempt.MAX_CALLS) return Promise.reject(this.exhausted());
    this.callCount += 1;
    this.failure = undefined;
    this.inFlight = this.client.submit
      .invoke(command)
      .then((receipt) => {
        if (!validSubmitReceipt(input, command.requestId, receipt)) {
          throw new SalesPlanSubmitError('unavailable', true);
        }
        this.receipt = receipt;
        return receipt;
      })
      .catch((error: unknown) => {
        let classified = classifySalesPlanSubmitError(error);
        if (classified.retrySameIntent && this.callCount >= SalesPlanSubmitAttempt.MAX_CALLS) {
          classified = this.exhausted(classified);
        }
        this.failure = classified;
        throw classified;
      })
      .finally(() => {
        this.inFlight = undefined;
      });
    return this.inFlight;
  }

  private exhausted(cause: unknown = this.failure): SalesPlanSubmitError {
    const error = new SalesPlanSubmitError('retryExhausted', false, undefined, { cause });
    this.failure = error;
    return error;
  }
}

export const salesPlanResubmitReadbackMatches = (
  previousVersionId: string,
  receipt: Pick<GeaSalesPlanSubmitReceipt, 'planId' | 'versionId' | 'seq' | 'status' | 'requestId'>,
  detail: GeaSalesPlanDetail,
  request?: GeaSalesPlanSubmitRequest,
  sourceSkus?: readonly GeaSalesPlanSku[],
): boolean => {
  const current = detail.currentVersion;
  if (request?.orderType === 'M') {
    if (
      current.orderType !== 'M' ||
      !sourceSkus ||
      detail.skus.length !== request.items.length ||
      new Set(detail.skus.map((sku) => sku.skuCode)).size !== detail.skus.length
    )
      return false;
    const fields = [
      ['regionConfirmedQty', 'regionConfirmedAmount'],
      ['provinceConfirmedQty', 'provinceConfirmedAmount'],
      ['areaConfirmedQty', 'areaConfirmedAmount'],
      ['categoryConfirmedQty', 'categoryConfirmedAmount'],
    ] as const;
    const matches = request.items.every((item) => {
      const sku = detail.skus.find((row) => row.skuCode === item.skuCode);
      const source = sourceSkus.find((row) => row.skuCode === item.skuCode);
      if (!sku || sku.versionId !== receipt.versionId) return false;
      if (item.useLatestSkuPrice) return verifySalesPlanAddedSkus(detail, [item], request.status);
      if (!source) return false;
      try {
        if (
          !(['qty', 'price', 'baseQty'] as const).every((field) =>
            correctionDecimal(sku[field]).eq(correctionDecimal(item[field])),
          )
        )
          return false;
        if (
          !correctionDecimal(sku.amt).eq(
            correctionDecimal(item.qty).mul(correctionDecimal(item.price)).toDecimalPlaces(2),
          )
        )
          return false;
        return fields.every((pair, index) =>
          pair.every((field) => {
            const expected = index < request.status - 1 ? source[field] : null;
            const actual = sku[field];
            return expected == null
              ? actual == null
              : actual != null && correctionDecimal(actual).eq(correctionDecimal(expected));
          }),
        );
      } catch {
        return false;
      }
    });
    if (!matches) return false;
  }
  if (request?.orderType === 'Z') {
    if (
      current.orderType !== 'Z' ||
      detail.skus.length !== request.items.length ||
      new Set(detail.skus.map((s) => s.skuCode)).size !== detail.skus.length
    )
      return false;
    const matches = request.items.every((item) => {
      const sku = detail.skus.find(
        (s) => s.skuCode === item.skuCode && s.versionId === receipt.versionId,
      );
      if (!sku) return false;
      const source = sourceSkus?.find((row) => row.skuCode === item.skuCode);
      if (!item.useLatestSkuPrice && item.confirmedQty !== undefined) {
        try {
          if (!source || !correctionDecimal(sku.price).eq(correctionDecimal(source.price)))
            return false;
        } catch {
          return false;
        }
      }
      if (item.useLatestSkuPrice || item.confirmedQty !== undefined) {
        const qty = request.status === 1 ? item.adjAddQty : item.confirmedQty;
        return (
          qty !== undefined &&
          verifySalesPlanAddedSkus(
            detail,
            [{ skuCode: item.skuCode, qty }],
            request.status,
            item.useLatestSkuPrice ? 'new' : 'existing',
          )
        );
      }
      try {
        if (
          !['qty', 'price', 'baseQty', 'adjAddQty', 'adjCutQty'].every((field) =>
            correctionDecimal(sku[field as keyof GeaSalesPlanSku]).eq(
              correctionDecimal(item[field as keyof typeof item]),
            ),
          )
        )
          return false;
      } catch {
        return false;
      }
      return (['region', 'province', 'area', 'category'] as const).every((role, index) =>
        (['AdjAddQty', 'AdjCutQty', 'ConfirmedQty', 'ConfirmedAmount'] as const).every((suffix) => {
          const field = `${role}${suffix}` as const;
          const expected = index < request.status - 1 ? source?.[field] : null;
          return expected == null
            ? sku[field] == null
            : sku[field] != null && correctionDecimal(sku[field]).eq(expected);
        }),
      );
    });
    if (!matches) return false;
  }
  const old = detail.versions.find((row) => row.id === previousVersionId);
  return (
    current.planId === receipt.planId &&
    current.id === receipt.versionId &&
    current.seq === receipt.seq &&
    current.status === receipt.status &&
    current.effective === true &&
    old?.effective === false &&
    old.planId === receipt.planId &&
    detail.logs.some(
      (log) =>
        log.requestId === receipt.requestId &&
        log.planId === receipt.planId &&
        log.versionId === receipt.versionId &&
        log.actionCode === 'RESUBMIT',
    )
  );
};
