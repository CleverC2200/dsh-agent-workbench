import { useBusinessSurfaceSession } from '../../session-context.tsx';
import {
  useWorkbenchHost,
  type GeaSalesPlanActionReceipt,
  type GeaSalesPlanActionRequest,
  type GeaSalesPlanDetail,
  type GeaSalesPlanSku,
} from '../../bridge.ts';
import { isBackendHttpError } from '../../http-error.ts';
import { Alert, Button, Checkbox, Input, Modal, Radio, Select, Spin } from '@arco-design/web-react';
import type { TFunction } from 'i18next';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSalesPlanAction } from './hooks/useSalesPlanAction.ts';
import {
  businessSafeErrorMessage,
  salesPlanRejectionMessage,
  reportSalesPlanError,
  classifySalesPlanActionError,
  salesPlanActionTargetStatus,
  type SalesPlanActionClient,
  type SalesPlanActionError,
  type SalesPlanActionErrorKind,
} from './models/salesPlanActionModel.ts';
import {
  salesPlanSkusMatchVersion,
  salesPlanSkuNodeComparison,
} from './models/salesPlanDetailModel.ts';
import {
  addExactDecimals,
  approvalCustomerName,
  multiplyExactDecimals,
  subtractExactDecimals,
  formatExactDecimal,
  type RegionalApprovalLiveRow,
} from './regionalApprovalQueryModel.ts';
import type { ApprovalStageId } from './salesPlanDomain.ts';
import { SALES_PLAN_ROLES, salesPlanWorkflow } from '../../salesPlanWorkflow.ts';
import { salesPlanAccessForRow, salesPlanEditableQuantity } from './models/salesPlanAccessModel.ts';
import {
  salesPlanReturnDestination,
  type SalesPlanReturnDestination,
  salesPlanReturnAdjustments,
} from './models/salesPlanReturnModel.ts';
import {
  checkSubmissionSource,
  checkSubmissionSkus,
  SubmissionSourceError,
} from './models/salesPlanPreflightModel.ts';
import {
  salesPlanApprovalDraftValues,
  salesPlanApprovalRequestAdjustments,
  salesPlanDraftMatches,
} from './models/salesPlanLocalDraftModel.ts';
import styles from './RegionalApprovalActionDialog.module.css';

export type LiveActionKind = 'APPROVE' | 'REJECT' | 'SAVE';

const SIGNED_DECIMAL_PATTERN = /^[+-]?\d+(?:\.\d{1,3})?$/;
const ZERO_DECIMAL_PATTERN = /^[+-]?0+(?:\.0{1,3})?$/;

type AdjustmentSkuState =
  | { status: 'idle' | 'loading' }
  | { status: 'success'; data: GeaSalesPlanSku[] }
  | { status: 'error' };

const decimalText = (value: unknown): string | undefined => {
  if (typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const signedDecimal = (value: string, currency = false) => {
  const negative = value.startsWith('-');
  const absolute = negative ? value.slice(1) : value;
  const prefix = negative ? '-' : /^0(?:\.0+)?$/.test(absolute) ? '' : '+';
  return `${prefix}${currency ? '¥' : ''}${formatExactDecimal(absolute)}`;
};

const errorKey = (kind: SalesPlanActionErrorKind) =>
  `common.assistantSurface.regionalApproval.liveAction.errors.${kind}` as const;

export const actionErrorText = (t: TFunction, error: SalesPlanActionError): string => {
  const fallback = t(errorKey(error.kind));
  const cause = error.cause;
  if (!isBackendHttpError(cause)) return fallback;
  reportSalesPlanError('sales-plan-action', cause);
  const rejection = salesPlanRejectionMessage(cause);
  if (rejection) return rejection;
  const businessReason = upstreamRejectionText(t, cause);
  if (businessReason) {
    return businessReason;
  }
  const safe = businessSafeErrorMessage(cause.backendMessage);
  if (safe) return safe;
  return fallback;
};

const UPSTREAM_REJECTION_CODES = [
  'SALES_PLAN_APPROVAL_STATE_INVALID',
  'NOTIFICATION_PAYLOAD_INVALID',
  'APPROVAL_OPERATOR_NOT_ALLOWED',
] as const;

const upstreamRejectionText = (
  t: TFunction,
  cause: { details?: unknown; backendMessage?: string },
): string | undefined => {
  const details = cause.details;
  const code =
    details &&
    typeof details === 'object' &&
    typeof (details as { upstreamCode?: unknown }).upstreamCode === 'string'
      ? (details as { upstreamCode: string }).upstreamCode
      : '';
  if (!(UPSTREAM_REJECTION_CODES as readonly string[]).includes(code)) return undefined;
  if (code === 'SALES_PLAN_APPROVAL_STATE_INVALID') {
    const reason = businessSafeErrorMessage(
      cause.backendMessage?.replace(/^GEA_HTTP_\d{3}[：:]\s*/u, ''),
    );
    if (reason) return reason;
  }
  return t(`common.assistantSurface.regionalApproval.liveAction.errors.upstream.${code}`);
};

const InlineAction: React.FC<React.ComponentProps<typeof Modal>> = ({ children, footer }) => (
  <div>
    {children}
    {typeof footer === 'function' ? footer(null, null) : footer}
  </div>
);

const RegionalApprovalLiveActionDialog: React.FC<{
  visible: boolean;
  embedded?: boolean;
  row: RegionalApprovalLiveRow;
  approvalStage: ApprovalStageId;
  initialAction?: LiveActionKind;
  autoSubmitApproval?: boolean;
  t: TFunction;
  client?: SalesPlanActionClient;
  evidence?: GeaSalesPlanDetail;
  approvalStages?: readonly ApprovalStageId[];

  pendingValues?: Record<string, string>;
  pendingAddedSkus?: (role: ApprovalStageId) => GeaSalesPlanActionRequest['addedSkus'];
  onPermissionDenied: (versionId: string) => void;
  onSucceeded: (
    receipt: GeaSalesPlanActionReceipt,
    request: GeaSalesPlanActionRequest,
  ) => void | Promise<void>;
  onRefresh: () => void;

  onAttemptFailed?: () => void;
  onClose: (pending?: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onPendingChange?: (pending: boolean, message: string) => void;
  onResultConfirmed?: () => void;
  remarkPatch?: { at: number; remark: string };

  submitRequest?: { at: number };
}> = ({
  visible,
  embedded = false,
  row,
  approvalStage,
  initialAction = 'APPROVE',
  autoSubmitApproval = false,
  t,
  client,
  evidence,
  approvalStages,
  pendingValues,
  pendingAddedSkus,
  onPermissionDenied,
  onSucceeded,
  onRefresh,
  onAttemptFailed,
  onClose,
  onBusyChange,
  onPendingChange,
  onResultConfirmed,
  remarkPatch,
  submitRequest,
}) => {
  const { writeUnavailableReason, writeSignal } = useBusinessSurfaceSession();
  const { salesPlan } = useWorkbenchHost();
  const customerName = approvalCustomerName(row, t);
  const [snapshot] = useState(evidence);
  const Container = embedded ? InlineAction : Modal;
  const availableRoles = SALES_PLAN_ROLES.filter(
    (role) => snapshot && salesPlanAccessForRow(row, snapshot, approvalStages ?? [], role),
  );
  const [selectedRole, setSelectedRole] = useState<ApprovalStageId | undefined>(
    availableRoles.includes(approvalStage)
      ? approvalStage
      : availableRoles.length === 1
        ? availableRoles[0]
        : undefined,
  );
  const access =
    snapshot &&
    selectedRole &&
    salesPlanAccessForRow(row, snapshot, approvalStages ?? [], selectedRole);
  const unsupportedRole = Boolean(
    access &&
    !access.roleContractSupported &&
    salesPlanWorkflow(row.planTypeCode).actor(row.status) !== access.approvalRole,
  );
  const submittedRequest = useRef<GeaSalesPlanActionRequest | undefined>(undefined);
  const [kind, setKind] = useState<LiveActionKind>(initialAction);
  const directApproval = autoSubmitApproval && initialAction === 'APPROVE';
  const directSubmissionStarted = useRef(false);
  const initialWriteSignal = useRef(writeSignal);
  const [remark, setRemark] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [preflightError, setPreflightError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [verificationReason, setVerificationReason] = useState<string>();
  const [resultConfirmed, setResultConfirmed] = useState(false);
  const submitting = useRef(false);
  const [discardConfirmVisible, setDiscardConfirmVisible] = useState(false);
  const [adjustmentValues, setAdjustmentValues] = useState<Record<string, string>>({});
  const [draftReady, setDraftReady] = useState(initialAction === 'SAVE');
  const [draftError, setDraftError] = useState('');
  const [returnDestination, setReturnDestination] = useState<SalesPlanReturnDestination>();
  const [returnHasAdjustmentDraft, setReturnHasAdjustmentDraft] = useState(false);
  useEffect(() => {
    if (initialAction === 'SAVE') return;
    const controller = new AbortController();
    setDraftReady(false);
    setDraftError('');
    setReturnDestination(undefined);
    setReturnHasAdjustmentDraft(false);
    void salesPlan
      .draft!.invoke({ planId: row.planId, versionId: row.versionId, signal: controller.signal })
      .then(async (result) => {
        if (controller.signal.aborted) return;
        if (result.stale) {
          setDraftError('stale');
          return;
        }
        if (initialAction === 'REJECT') {
          if (!snapshot || !selectedRole) throw new Error('RETURN_DESTINATION_UNAVAILABLE');
          const context = salesPlanReturnDestination(snapshot, selectedRole);
          if (controller.signal.aborted) return;
          const changes = salesPlanReturnAdjustments(
            snapshot,
            row,
            selectedRole,
            context,
            result.draft?.role && result.draft.role !== selectedRole
              ? []
              : (result.draft?.adjustments ?? []),
            selectedRole === approvalStage ? pendingValues : undefined,
          );
          setReturnDestination(context);
          setReturnHasAdjustmentDraft(
            Boolean(
              (result.draft?.role && result.draft.role !== selectedRole
                ? 0
                : result.draft?.adjustments.length) ||
              (selectedRole === approvalStage && Object.keys(pendingValues ?? {}).length),
            ),
          );
          setAdjustmentValues(
            Object.fromEntries(changes.map((item) => [item.skuCode, item.adjustQty])),
          );
          setDraftReady(true);
          return;
        }
        setAdjustmentValues(
          salesPlanApprovalDraftValues(
            snapshot,
            row,
            selectedRole,
            result.draft?.role && result.draft.role !== selectedRole
              ? []
              : (result.draft?.adjustments ?? []),
            selectedRole === approvalStage ? pendingValues : undefined,
          ),
        );
        setDraftReady(true);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SubmissionSourceError) {
          setPreflightError(
            t(`common.assistantSurface.regionalApproval.liveSubmit.errors.${cause.key}`),
          );
          setDraftReady(true);
        } else setDraftError('loadFailed');
      });
    return () => controller.abort();
  }, [row.planId, row.versionId, initialAction, directApproval, selectedRole, t]);
  const [confirmedInputs, setConfirmedInputs] = useState<Record<string, string>>({});
  const [adjustmentSkus, setAdjustmentSkus] = useState<AdjustmentSkuState>({ status: 'idle' });
  const action = useSalesPlanAction({ client });
  const loading = checking || action.state.status === 'loading';
  const canClose = !loading;
  const pending =
    !resultConfirmed && action.state.status === 'error' && action.state.error.retrySameIntent;
  const pendingReason =
    pending || refreshFailed
      ? verificationReason
        ? t(`common.assistantSurface.regionalApproval.liveSubmit.errors.${verificationReason}`)
        : kind === 'SAVE' && pending
          ? t('common.assistantSurface.regionalApproval.liveAction.saveUnconfirmed')
          : refreshFailed
            ? t('common.assistantSurface.regionalApproval.liveAction.refreshFailed')
            : action.state.status === 'error'
              ? actionErrorText(t, action.state.error)
              : ''
      : '';
  const pendingMessage = pendingReason
    ? t('common.assistantSurface.regionalApproval.liveSubmit.pendingNotice', {
        plan: customerName,
        reason: pendingReason,
      })
    : '';
  useEffect(
    () => onPendingChange?.(pending || refreshFailed, pendingMessage),
    [pending, refreshFailed, pendingMessage, onPendingChange],
  );
  useEffect(
    () => onBusyChange?.(loading || (directApproval && !draftReady && !draftError)),
    [loading, directApproval, draftReady, draftError, onBusyChange],
  );
  const intentLocked =
    directApproval ||
    loading ||
    action.state.status === 'success' ||
    (action.state.status === 'error' && action.state.error.retrySameIntent);
  const targetStatus =
    kind === 'REJECT'
      ? returnDestination?.targetStatus
      : access?.roleContractSupported
        ? row.status
        : salesPlanActionTargetStatus(kind, row.status, row.planTypeCode);
  const approvalNodeOrder = access?.nodeOrder ?? undefined;
  const supportsAdjustments = approvalNodeOrder !== undefined && approvalNodeOrder >= 2;
  const adjustments = useMemo(
    () =>
      Object.entries(adjustmentValues)
        .map(([skuCode, adjustQty]) => ({ skuCode, adjustQty: adjustQty.trim() }))
        .filter(
          ({ adjustQty }) =>
            adjustQty && (kind === 'REJECT' || !ZERO_DECIMAL_PATTERN.test(adjustQty)),
        ),
    [adjustmentValues, kind],
  );
  const adjustmentsInvalid = Object.values(adjustmentValues).some((value) => {
    const normalized = value.trim();
    return normalized.length > 0 && !SIGNED_DECIMAL_PATTERN.test(normalized);
  });
  const nodeComparisons = useMemo(() => {
    if (adjustmentSkus.status !== 'success') return [];
    return adjustmentSkus.data.map((sku) => {
      const skuCode = String(sku.skuCode);
      const input = adjustmentValues[skuCode]?.trim() ?? '';
      const adjustmentQty = input || '0';
      const adjustmentValid = SIGNED_DECIMAL_PATTERN.test(adjustmentQty);
      const previousQty = salesPlanEditableQuantity(
        sku,
        row.status,
        row.planTypeCode,
        selectedRole,
      );
      const price = decimalText(sku.price);
      const previousAmount =
        previousQty && price ? multiplyExactDecimals(previousQty, price) : undefined;
      const confirmedQty =
        previousQty && adjustmentValid ? addExactDecimals([previousQty, adjustmentQty]) : undefined;
      const normalizedConfirmedQty = confirmedQty === '—' ? undefined : confirmedQty;
      if (kind !== 'SAVE' && !Object.hasOwn(adjustmentValues, skuCode)) {
        const saved = salesPlanSkuNodeComparison(sku, selectedRole ?? approvalStage);
        return {
          sku,
          skuCode,
          adjustmentQty: saved.qtyDelta,
          adjustmentValid: SIGNED_DECIMAL_PATTERN.test(saved.qtyDelta),
          previousQty: saved.previousQty,
          previousAmount: saved.previousAmount,
          confirmedQty: saved.currentQty,
          confirmedAmount: saved.currentAmount,
          amountDelta: saved.amountDelta,
        };
      }
      return {
        sku,
        skuCode,
        adjustmentQty,
        adjustmentValid,
        previousQty,
        previousAmount,
        confirmedQty: normalizedConfirmedQty,
        confirmedAmount:
          normalizedConfirmedQty && price
            ? multiplyExactDecimals(normalizedConfirmedQty, price)
            : undefined,
        amountDelta:
          adjustmentValid && price ? multiplyExactDecimals(adjustmentQty, price) : undefined,
      };
    });
  }, [adjustmentSkus, adjustmentValues, row.status, kind, approvalStage, selectedRole]);
  const nodeTotals = useMemo(() => {
    if (nodeComparisons.length === 0) return undefined;
    const total = (values: Array<string | undefined>) => {
      if (values.some((value) => value === undefined)) return undefined;
      const result = addExactDecimals(values as string[]);
      return result === '—' ? undefined : result;
    };
    return {
      previousQty: total(nodeComparisons.map((item) => item.previousQty)),
      previousAmount: total(nodeComparisons.map((item) => item.previousAmount)),
      adjustmentQty: total(
        nodeComparisons.map((item) => (item.adjustmentValid ? item.adjustmentQty : undefined)),
      ),
      amountDelta: total(nodeComparisons.map((item) => item.amountDelta)),
      confirmedQty: total(nodeComparisons.map((item) => item.confirmedQty)),
      confirmedAmount: total(nodeComparisons.map((item) => item.confirmedAmount)),
    };
  }, [nodeComparisons]);
  const visibleComparisons =
    kind === 'SAVE'
      ? nodeComparisons
      : nodeComparisons.filter(
          (item) =>
            (item.adjustmentValid && !ZERO_DECIMAL_PATTERN.test(item.adjustmentQty)) ||
            Boolean(item.amountDelta && !ZERO_DECIMAL_PATTERN.test(item.amountDelta)),
        );
  const invalid =
    unsupportedRole ||
    !selectedRole ||
    !access?.allowedActions.includes(kind) ||
    targetStatus === undefined ||
    (kind === 'REJECT'
      ? !draftReady ||
        !returnDestination ||
        adjustmentsInvalid ||
        !remark.trim() ||
        Array.from(remark.trim()).length > 1000
      : kind === 'SAVE'
        ? !draftReady ||
          !confirmed ||
          adjustments.length === 0 ||
          adjustmentSkus.status !== 'success' ||
          adjustmentsInvalid ||
          nodeComparisons.some((item) => !item.confirmedQty || item.confirmedQty.startsWith('-'))
        : !draftReady ||
          (!directApproval && !confirmed) ||
          adjustmentsInvalid ||
          (adjustments.length > 0 && adjustmentSkus.status !== 'success') ||
          nodeComparisons.some((item) => !item.confirmedQty || item.confirmedQty.startsWith('-')));
  let directBlock: string | undefined;
  if (directApproval && draftReady && invalid) {
    directBlock = t(
      `common.assistantSurface.regionalApproval.liveAction.${unsupportedRole ? 'roleContractUnavailable' : !selectedRole ? 'roleMissing' : !access?.allowedActions.includes(kind) ? 'accessBlocked' : targetStatus === undefined ? 'finalNode' : 'quantityBlocked'}`,
    );
    if (snapshot) {
      try {
        checkSubmissionSource(
          {
            planId: row.planId,
            versionId: row.versionId,
            row,
            period: { periodId: row.periodId, planTypeCode: row.planTypeCode },
          },
          snapshot,
        );
      } catch (cause) {
        if (cause instanceof SubmissionSourceError)
          directBlock = t(
            `common.assistantSurface.regionalApproval.liveSubmit.errors.${cause.key}`,
            cause.key === 'skuValueChanged'
              ? {
                  ...cause.values,
                  field: t(
                    `common.assistantSurface.regionalApproval.liveSubmit.fields.${cause.values.field}`,
                  ),
                }
              : cause.values,
          );
      }
    }
  }
  const unknown = t('common.assistantSurface.regionalApproval.liveAction.checksum.unknown');
  const hasAdjustmentDraft =
    initialAction === 'REJECT'
      ? returnHasAdjustmentDraft
      : Object.values(adjustmentValues).some((value) => value.trim().length > 0);
  const displayDecimal = (value: unknown, currency = false) =>
    typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())
      ? `${currency ? '¥' : ''}${formatExactDecimal(value)}`
      : unknown;
  const displayNodeTotal = (quantity: string | undefined, amount: string | undefined) =>
    quantity && amount
      ? `${formatExactDecimal(quantity)} · ¥${formatExactDecimal(amount)}`
      : unknown;
  const organizationPath = [
    row.areaName ?? row.regionName,
    row.provinceName ?? row.provinceRegionName,
    row.orgName ?? row.salesGroupName,
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const organization = `${row.baseName?.trim() || row.dealerCode?.trim() || unknown} · ${
    organizationPath.length > 0 ? organizationPath.join(' / ') : unknown
  }`;
  const checksum = [
    {
      label: t('common.assistantSurface.regionalApproval.liveAction.checksum.organization'),
      value: organization,
    },
    {
      label: t('common.assistantSurface.regionalApproval.liveAction.checksum.stage'),
      value: t(`common.assistantSurface.regionalApproval.stages.${selectedRole ?? approvalStage}`),
    },
    {
      label: t('common.assistantSurface.regionalApproval.liveAction.checksum.difference'),
      value: t('common.assistantSurface.regionalApproval.liveAction.checksum.differenceValue', {
        currentQty: displayDecimal(row.currentQty),
        targetAmount: displayDecimal(row.targetAmount, true),
        currentAmount: displayDecimal(row.currentAmount, true),
      }),
    },
    {
      label: t('common.assistantSurface.regionalApproval.liveAction.checksum.scope'),
      value: t('common.assistantSurface.regionalApproval.liveAction.checksum.scopeValue', {
        planCount: 1,
        skuCount: Number.isSafeInteger(row.skuCount) && row.skuCount >= 0 ? row.skuCount : unknown,
      }),
    },
  ];

  useEffect(() => {
    if (!visible || !supportsAdjustments) {
      setAdjustmentSkus({ status: 'idle' });
      return;
    }
    setAdjustmentSkus(
      snapshot && salesPlanSkusMatchVersion(row.versionId, snapshot.skus)
        ? { status: 'success', data: snapshot.skus }
        : { status: 'error' },
    );
  }, [snapshot, row.versionId, supportsAdjustments, visible]);

  const checkResult = async () => {
    setChecking(true);
    try {
      const detail = await salesPlan.detail.invoke({ planId: row.planId });
      if (action.resultConfirmed(detail) && onResultConfirmed) {
        setResultConfirmed(true);
        setRefreshFailed(false);
        onResultConfirmed();
        return;
      }
      setVerificationReason(
        detail.currentVersion.id !== row.versionId ? 'resultVersionChanged' : 'resultUnconfirmed',
      );
    } catch {
      setVerificationReason('resultReadFailed');
    } finally {
      setChecking(false);
    }
  };

  const complete = async (promise: Promise<GeaSalesPlanActionReceipt>) => {
    try {
      const receipt = await promise;
      try {
        if (!submittedRequest.current) throw new Error('Missing submitted request');
        await onSucceeded(receipt, submittedRequest.current);
        setRefreshFailed(false);
      } catch {
        setRefreshFailed(true);
      }
    } catch (error) {
      if (kind !== 'SAVE' && classifySalesPlanActionError(error).retrySameIntent)
        await checkResult();
      if (error && typeof error === 'object' && 'kind' in error && error.kind === 'permission') {
        onPermissionDenied(row.versionId);
      } else {
        onAttemptFailed?.();
      }
    }
  };

  const submit = async () => {
    if (writeUnavailableReason) return;
    setAttempted(true);
    if (
      invalid ||
      loading ||
      submitting.current ||
      action.state.status === 'success' ||
      (action.state.status === 'error' && action.state.error.retrySameIntent)
    )
      return;
    submitting.current = true;
    setChecking(true);
    setPreflightError(undefined);
    try {
      const fresh = await salesPlan.detail.invoke({ planId: row.planId });
      checkSubmissionSource(
        {
          planId: row.planId,
          versionId: row.versionId,
          row,
          period: { periodId: row.periodId, planTypeCode: row.planTypeCode },
        },
        fresh,
      );
      if (snapshot) checkSubmissionSkus(row.versionId, snapshot.skus, fresh.skus);
      const stored = await salesPlan.draft!.invoke({
        planId: row.planId,
        versionId: row.versionId,
        approvalRole: selectedRole,
      });
      if (
        stored.stale ||
        (stored.draft && !salesPlanDraftMatches(stored.draft, row, fresh, selectedRole))
      ) {
        setDraftError('stale');
        return;
      }
      const freshAccess =
        selectedRole && salesPlanAccessForRow(row, fresh, approvalStages ?? [], selectedRole);
      if (!selectedRole || !freshAccess?.allowedActions.includes(kind))
        throw new SubmissionSourceError('accessChanged');
      const freshAdjustments =
        kind === 'REJECT'
          ? salesPlanReturnAdjustments(
              fresh,
              row,
              selectedRole,
              salesPlanReturnDestination(fresh, selectedRole!),
              stored.draft?.role && stored.draft.role !== selectedRole
                ? []
                : (stored.draft?.adjustments ?? []),
              selectedRole === approvalStage ? pendingValues : undefined,
            )
          : kind === 'SAVE'
            ? adjustments
            : salesPlanApprovalRequestAdjustments(
                fresh,
                row,
                selectedRole,
                salesPlanApprovalDraftValues(
                  fresh,
                  row,
                  selectedRole,
                  stored.draft?.role && stored.draft.role !== selectedRole
                    ? []
                    : (stored.draft?.adjustments ?? []),
                  selectedRole === approvalStage ? pendingValues : undefined,
                ),
              );
      const request: GeaSalesPlanActionRequest = {
        approvalRole: freshAccess.approvalRole,
        ...(freshAccess.roleContractSupported
          ? { approvalPolicy: 'role-visible-v1' as const }
          : {}),
        action: kind,
        expectedStatus: row.status,
        ...(freshAccess.snapshotHash ? { expectedSnapshot: freshAccess.snapshotHash } : {}),
        ...(remark.trim() ? { remark: remark.trim() } : {}),
        ...(kind === 'REJECT'
          ? {
              adjustments: freshAdjustments,
              expectedReturnTargetStage: salesPlanReturnDestination(fresh, selectedRole!)
                .targetStage,
            }
          : freshAdjustments.length > 0
            ? { adjustments: freshAdjustments }
            : {}),
      };
      const additions =
        pendingAddedSkus?.(selectedRole) ??
        (stored.draft?.role && stored.draft.role !== selectedRole
          ? undefined
          : stored.draft?.addedSkus);
      if (kind !== 'SAVE' && additions?.length) request.addedSkus = additions;
      if (writeSignal?.aborted) throw new SubmissionSourceError('accessChanged');
      submittedRequest.current = request;
      await complete(
        action.execute({
          planId: row.planId,
          planTypeCode: row.planTypeCode,
          versionId: row.versionId,
          request,
          serverWorkflowResult: !freshAccess.snapshotHash,
          serverRoleResult: freshAccess.roleContractSupported,
        }),
      );
    } catch (cause) {
      if (cause instanceof SubmissionSourceError)
        setPreflightError(
          t(
            `common.assistantSurface.regionalApproval.liveSubmit.errors.${cause.key}`,
            cause.key === 'skuValueChanged'
              ? {
                  ...cause.values,
                  field: t(
                    `common.assistantSurface.regionalApproval.liveSubmit.fields.${cause.values.field}`,
                  ),
                }
              : cause.values,
          ),
        );
      else setDraftError('loadFailed');
    } finally {
      submitting.current = false;
      setChecking(false);
    }
  };

  const appliedRemarkPatch = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!remarkPatch || appliedRemarkPatch.current === remarkPatch.at) return;
    appliedRemarkPatch.current = remarkPatch.at;
    setRemark(remarkPatch.remark);
  }, [remarkPatch]);
  const appliedSubmitRequest = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!submitRequest || appliedSubmitRequest.current === submitRequest.at) return;
    appliedSubmitRequest.current = submitRequest.at;
    submit();
  }, [submitRequest]);

  useEffect(() => {
    if (
      !directApproval ||
      !visible ||
      directSubmissionStarted.current ||
      loading ||
      action.state.status !== 'idle'
    )
      return;
    if (initialWriteSignal.current?.aborted || initialWriteSignal.current !== writeSignal) {
      directSubmissionStarted.current = true;
      setPreflightError(
        t('common.assistantSurface.regionalApproval.liveSubmit.errors.accessChanged'),
      );
      return;
    }
    if (draftError || preflightError) {
      directSubmissionStarted.current = true;
      return;
    }
    if (invalid) return;
    directSubmissionStarted.current = true;
    submit();
  }, [
    action.state.status,
    directApproval,
    draftError,
    invalid,
    loading,
    preflightError,
    submit,
    visible,
  ]);

  const retry = () => {
    if (loading || action.state.status !== 'error' || !action.state.error.retrySameIntent) return;
    if (kind === 'SAVE') void complete(action.retry());
    else void checkResult();
  };

  const wasVisible = useRef(visible);
  useEffect(() => {
    const reopened = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (reopened && pending && !loading && kind !== 'SAVE') void checkResult();
  }, [visible, pending, loading, kind, checkResult]);

  const requestClose = () => {
    if (!canClose) return;
    if (hasAdjustmentDraft && action.state.status !== 'success') {
      setDiscardConfirmVisible(true);
      return;
    }
    onClose();
  };

  if (
    directApproval &&
    action.state.status !== 'error' &&
    !draftError &&
    !directBlock &&
    !preflightError &&
    !refreshFailed
  )
    return null;

  const discardConfirmModal = (
    <Modal
      visible={discardConfirmVisible}
      title={t('common.assistantSurface.regionalApproval.liveAction.adjustments.discardTitle')}
      okText={t('common.assistantSurface.regionalApproval.liveAction.adjustments.discard')}
      cancelText={t('common.assistantSurface.regionalApproval.liveAction.adjustments.keepEditing')}
      okButtonProps={{ status: 'danger' }}
      maskClosable={false}
      focusLock
      onCancel={() => setDiscardConfirmVisible(false)}
      onOk={() => {
        setDiscardConfirmVisible(false);
        onClose();
      }}
    >
      {t('common.assistantSurface.regionalApproval.liveAction.adjustments.discardDescription')}
    </Modal>
  );

  if (
    (directApproval || kind === 'REJECT') &&
    (action.state.status === 'error' ||
      (directApproval && (draftError || directBlock)) ||
      preflightError ||
      refreshFailed)
  ) {
    return (
      <Modal
        visible={visible}
        className={styles.resultModal}
        style={{ width: 'min(560px, calc(100vw - 24px))', maxWidth: 'calc(100vw - 24px)' }}
        title={t('common.assistantSurface.regionalApproval.liveAction.resultTitle')}
        maskClosable={false}
        closable={canClose}
        onCancel={() => onClose(pending || refreshFailed)}
        footer={
          <div className={styles.submissionFooter}>
            <Button disabled={!canClose} onClick={() => onClose(pending || refreshFailed)}>
              {t('common.assistantSurface.regionalApproval.liveAction.close')}
            </Button>
            {resultConfirmed ? null : refreshFailed && action.state.status === 'success' ? (
              <Button
                type="primary"
                onClick={() =>
                  action.state.status === 'success' &&
                  void (kind === 'SAVE'
                    ? complete(Promise.resolve(action.state.receipt))
                    : checkResult())
                }
              >
                {t(
                  `common.assistantSurface.regionalApproval.liveAction.${kind === 'SAVE' ? 'verifySave' : 'retry'}`,
                )}
              </Button>
            ) : action.state.status === 'error' && action.state.error.retrySameIntent ? (
              <Button type="primary" disabled={Boolean(writeUnavailableReason)} onClick={retry}>
                {t('common.assistantSurface.regionalApproval.liveAction.retry')}
              </Button>
            ) : draftError ||
              directBlock ||
              preflightError ||
              (action.state.status === 'error' && action.state.error.kind === 'conflict') ? (
              <Button
                type="primary"
                onClick={() => {
                  onRefresh();
                  onClose();
                }}
              >
                {t('common.assistantSurface.regionalApproval.liveAction.refresh')}
              </Button>
            ) : (
              <Button
                type="primary"
                title={writeUnavailableReason}
                disabled={
                  Boolean(writeUnavailableReason) ||
                  loading ||
                  invalid ||
                  (action.state.status === 'error' &&
                    ['permission', 'authentication'].includes(action.state.error.kind))
                }
                onClick={submit}
              >
                {t('common.assistantSurface.regionalApproval.liveAction.submitAgain')}
              </Button>
            )}
          </div>
        }
      >
        <div className={styles.compactRejectBody}>
          <strong>{customerName}</strong>
          <Alert
            type={resultConfirmed ? 'success' : pending || refreshFailed ? 'warning' : 'error'}
            content={
              (resultConfirmed
                ? t('common.assistantSurface.regionalApproval.liveSubmit.itemSuccess')
                : '') ||
              pendingReason ||
              preflightError ||
              directBlock ||
              (draftError
                ? t(`common.assistantSurface.regionalApproval.draft.${draftError}`)
                : refreshFailed
                  ? t('common.assistantSurface.regionalApproval.liveAction.refreshFailed')
                  : action.state.status === 'error'
                    ? actionErrorText(t, action.state.error)
                    : '')
            }
          />
        </div>
      </Modal>
    );
  }

  if (kind === 'REJECT') {
    return (
      <>
        <Modal
          visible={visible}
          className={styles.liveRejectModal}
          title={t('common.assistantSurface.regionalApproval.liveAction.reject')}
          maskClosable={false}
          closable={canClose}
          okText={t('common.assistantSurface.regionalApproval.liveAction.confirmReject')}
          cancelText={t('common.cancel')}
          okButtonProps={{
            disabled: invalid || loading || action.state.status === 'success',
            status: 'danger',
          }}
          onCancel={requestClose}
          onOk={submit}
        >
          <div className={styles.compactRejectBody}>
            {!draftReady && !draftError ? <Spin size={16} /> : null}
            {draftError ? (
              <Alert
                type="error"
                content={t('common.assistantSurface.regionalApproval.returnDestinationUnavailable')}
              />
            ) : null}
            <label className={styles.formControl}>
              <span>{t('common.assistantSurface.regionalApproval.liveAction.rejectRemark')}</span>
              <Input.TextArea
                value={remark}
                maxLength={1000}
                showWordLimit
                autoFocus
                disabled={intentLocked}
                status={attempted && !remark.trim() ? 'error' : undefined}
                aria-label={t('common.assistantSurface.regionalApproval.liveAction.rejectRemark')}
                placeholder={t(
                  'common.assistantSurface.regionalApproval.liveAction.remarkPlaceholder',
                )}
                autoSize={{ minRows: 3, maxRows: 5 }}
                onChange={setRemark}
              />
            </label>
            {attempted && invalid ? (
              <Alert
                type="error"
                showIcon
                content={t('common.assistantSurface.regionalApproval.liveAction.required')}
              />
            ) : null}
            {loading ? (
              <div className={styles.loadingState}>
                <Spin size={16} />
                <span>{t('common.assistantSurface.regionalApproval.liveAction.loading')}</span>
              </div>
            ) : null}
            {action.state.status === 'error' ? (
              <Alert type="error" showIcon content={actionErrorText(t, action.state.error)} />
            ) : null}
          </div>
        </Modal>
        {discardConfirmModal}
      </>
    );
  }

  return (
    <>
      <Container
        visible={visible}
        className={styles.liveModal}
        title={t(
          kind === 'SAVE'
            ? 'common.assistantSurface.regionalApproval.liveAction.saveTitle'
            : 'common.assistantSurface.regionalApproval.liveAction.title',
        )}
        maskClosable={false}
        closable={canClose}
        focusLock
        onCancel={requestClose}
        footer={
          <div className={styles.footer}>
            <div>
              <Button disabled={!canClose} onClick={requestClose}>
                {t('common.assistantSurface.regionalApproval.liveAction.close')}
              </Button>
              {refreshFailed && action.state.status === 'success' ? (
                <Button
                  type="primary"
                  onClick={() =>
                    action.state.status === 'success' &&
                    void (kind === 'SAVE'
                      ? complete(Promise.resolve(action.state.receipt))
                      : checkResult())
                  }
                >
                  {t(
                    `common.assistantSurface.regionalApproval.liveAction.${kind === 'SAVE' ? 'verifySave' : 'retry'}`,
                  )}
                </Button>
              ) : action.state.status === 'error' && action.state.error.retrySameIntent ? (
                <Button
                  type="primary"
                  disabled={loading || Boolean(writeUnavailableReason)}
                  onClick={retry}
                >
                  {t(
                    `common.assistantSurface.regionalApproval.liveAction.${kind === 'SAVE' ? 'retrySave' : 'retry'}`,
                  )}
                </Button>
              ) : action.state.status === 'error' && action.state.error.kind === 'conflict' ? (
                <Button
                  type="primary"
                  onClick={() => {
                    onRefresh();
                    onClose();
                  }}
                >
                  {t('common.assistantSurface.regionalApproval.liveAction.refresh')}
                </Button>
              ) : (
                <Button
                  type="primary"
                  title={writeUnavailableReason}
                  disabled={
                    Boolean(writeUnavailableReason) ||
                    invalid ||
                    loading ||
                    action.state.status === 'success' ||
                    (directApproval &&
                      action.state.status === 'error' &&
                      ['permission', 'authentication'].includes(action.state.error.kind))
                  }
                  onClick={submit}
                >
                  {t(
                    action.state.status === 'success'
                      ? 'common.assistantSurface.regionalApproval.liveAction.completed'
                      : directApproval && action.state.status === 'error'
                        ? 'common.assistantSurface.regionalApproval.liveAction.submitAgain'
                        : kind === 'SAVE'
                          ? 'common.assistantSurface.regionalApproval.liveAction.confirmSave'
                          : kind === 'APPROVE'
                            ? 'common.assistantSurface.regionalApproval.liveAction.confirmApprove'
                            : 'common.assistantSurface.regionalApproval.liveAction.confirmReject',
                  )}
                </Button>
              )}
            </div>
          </div>
        }
      >
        {directApproval && action.state.status === 'error' && (
          <Alert type="error" showIcon content={actionErrorText(t, action.state.error)} />
        )}
        {draftError && (
          <Alert
            type="warning"
            content={t(`common.assistantSurface.regionalApproval.draft.${draftError}`)}
            action={
              <Button
                onClick={() => {
                  onRefresh();
                  onClose();
                }}
              >
                {t('common.assistantSurface.regionalApproval.liveAction.refresh')}
              </Button>
            }
          />
        )}
        <div className={styles.body} data-testid="regional-approval-live-action-dialog">
          <section
            className={styles.businessChecksum}
            data-testid="regional-approval-live-action-checksum"
          >
            <h3>
              {t(
                kind === 'SAVE'
                  ? 'common.assistantSurface.regionalApproval.liveAction.saveChecksumTitle'
                  : 'common.assistantSurface.regionalApproval.liveAction.checksum.title',
              )}
            </h3>
            <dl>
              {checksum.map((item) => (
                <div key={String(item.label)}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <div className={styles.form}>
            <div className={styles.formControl}>
              <span>{t('common.assistantSurface.regionalApproval.liveAction.approvalRole')}</span>
              <Select
                value={selectedRole}
                disabled={intentLocked}
                aria-label={t('common.assistantSurface.regionalApproval.liveAction.approvalRole')}
                placeholder={t('common.assistantSurface.regionalApproval.liveAction.selectRole')}
                onChange={(role) => {
                  setSelectedRole(role);
                  setAdjustmentValues({});
                  setConfirmedInputs({});
                  setConfirmed(false);
                  setAttempted(false);
                }}
              >
                {availableRoles.map((role) => (
                  <Select.Option key={role} value={role}>
                    {t(`common.assistantSurface.regionalApproval.stages.${role}`)}
                  </Select.Option>
                ))}
              </Select>
            </div>
            {unsupportedRole ? (
              <Alert
                type="warning"
                content={t(
                  'common.assistantSurface.regionalApproval.liveAction.roleContractUnavailable',
                )}
              />
            ) : null}

            <div className={styles.formControl}>
              <span>{t('common.assistantSurface.regionalApproval.liveAction.action')}</span>
              {initialAction === 'SAVE' ? (
                <span>{t('common.assistantSurface.regionalApproval.liveAction.saveBoundary')}</span>
              ) : (
                <Radio.Group
                  value={kind}
                  aria-label={t('common.assistantSurface.regionalApproval.liveAction.action')}
                  disabled={approvalNodeOrder === undefined || intentLocked}
                  onChange={(value) => {
                    setKind(value as LiveActionKind);
                    setAttempted(false);
                  }}
                >
                  <Radio value="APPROVE" disabled={!access?.allowedActions.includes('APPROVE')}>
                    {t('common.assistantSurface.regionalApproval.liveAction.approve')}
                  </Radio>
                  <Radio
                    value="REJECT"
                    disabled={
                      !access?.allowedActions.includes('REJECT') ||
                      salesPlanWorkflow(row.planTypeCode).pending(
                        access?.approvalRole ?? 'customer',
                      ) === undefined
                    }
                  >
                    {t('common.assistantSurface.regionalApproval.liveAction.reject')}
                  </Radio>
                </Radio.Group>
              )}
            </div>
            {targetStatus === undefined ? (
              <Alert
                type="info"
                showIcon
                content={t('common.assistantSurface.regionalApproval.liveAction.finalNode')}
              />
            ) : null}
            {supportsAdjustments ? (
              <section
                className={styles.adjustments}
                aria-label={t(
                  'common.assistantSurface.regionalApproval.liveAction.adjustments.title',
                )}
              >
                <div className={styles.adjustmentHeader}>
                  <strong>
                    {t('common.assistantSurface.regionalApproval.liveAction.adjustments.title')}
                  </strong>
                  <span>
                    {t('common.assistantSurface.regionalApproval.liveAction.adjustments.summary', {
                      count: kind === 'SAVE' ? adjustments.length : visibleComparisons.length,
                    })}
                  </span>
                </div>
                <p>{t('common.assistantSurface.regionalApproval.liveAction.adjustments.help')}</p>
                {adjustmentSkus.status === 'loading' ? (
                  <div className={styles.loadingState}>
                    <Spin size={18} />
                    <span>
                      {t('common.assistantSurface.regionalApproval.liveAction.adjustments.loading')}
                    </span>
                  </div>
                ) : adjustmentSkus.status === 'error' ? (
                  <Alert
                    type="warning"
                    showIcon
                    content={t(
                      'common.assistantSurface.regionalApproval.liveAction.adjustments.loadFailed',
                    )}
                  />
                ) : adjustmentSkus.status === 'success' ? (
                  <>
                    <div
                      className={styles.nodeTotals}
                      aria-label={t(
                        'common.assistantSurface.regionalApproval.liveAction.adjustments.nodeSummary',
                      )}
                    >
                      <span>
                        <small>
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.previousTotal',
                          )}
                        </small>
                        <strong>
                          {displayNodeTotal(nodeTotals?.previousQty, nodeTotals?.previousAmount)}
                        </strong>
                      </span>
                      <span>
                        <small>
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.changeTotal',
                          )}
                        </small>
                        <strong>
                          {nodeTotals?.adjustmentQty && nodeTotals.amountDelta
                            ? `${signedDecimal(nodeTotals.adjustmentQty)} · ${signedDecimal(nodeTotals.amountDelta, true)}`
                            : unknown}
                        </strong>
                      </span>
                      <span>
                        <small>
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.confirmedTotal',
                          )}
                        </small>
                        <strong>
                          {displayNodeTotal(nodeTotals?.confirmedQty, nodeTotals?.confirmedAmount)}
                        </strong>
                      </span>
                    </div>
                    <div className={styles.adjustmentTable} role="table">
                      <div className={styles.adjustmentTableHeader} role="row">
                        <span role="columnheader">
                          {t('common.assistantSurface.regionalApproval.liveAction.adjustments.sku')}
                        </span>
                        <span role="columnheader">
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.previousNode',
                          )}
                        </span>
                        <span role="columnheader">
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.adjustQty',
                          )}
                        </span>
                        <span role="columnheader">
                          {t(
                            'common.assistantSurface.regionalApproval.liveAction.adjustments.currentNode',
                          )}
                        </span>
                      </div>
                      {visibleComparisons.map((comparison) => {
                        const value = adjustmentValues[comparison.skuCode] ?? '';
                        const invalidValue = !comparison.adjustmentValid;
                        const inputLabel = t(
                          'common.assistantSurface.regionalApproval.liveAction.adjustments.inputLabel',
                          {
                            sku: comparison.skuCode,
                          },
                        );
                        return (
                          <div
                            className={styles.adjustmentTableRow}
                            role="row"
                            key={comparison.sku.id}
                          >
                            <span role="cell">
                              <strong>{comparison.skuCode}</strong>
                              {comparison.sku.materialDescription ? (
                                <small>{comparison.sku.materialDescription}</small>
                              ) : null}
                              <small>{comparison.sku.productCategName}</small>
                            </span>
                            <span role="cell" className={styles.nodeValue}>
                              <strong>{displayDecimal(comparison.previousQty)}</strong>
                              <small>{displayDecimal(comparison.previousAmount, true)}</small>
                            </span>
                            <span role="cell">
                              {kind === 'SAVE' ? (
                                <Input
                                  size="small"
                                  value={
                                    embedded
                                      ? (confirmedInputs[comparison.skuCode] ??
                                        comparison.confirmedQty ??
                                        '')
                                      : value
                                  }
                                  status={invalidValue ? 'error' : undefined}
                                  disabled={intentLocked}
                                  aria-label={
                                    embedded
                                      ? t(
                                          'common.assistantSurface.regionalApproval.liveAdjustment.editQty',
                                          {
                                            sku: comparison.skuCode,
                                          },
                                        )
                                      : inputLabel
                                  }
                                  placeholder={t(
                                    'common.assistantSurface.regionalApproval.liveAction.adjustments.placeholder',
                                  )}
                                  onChange={(nextValue) => {
                                    if (embedded)
                                      setConfirmedInputs((current) => ({
                                        ...current,
                                        [comparison.skuCode]: nextValue,
                                      }));
                                    setAdjustmentValues((current) => ({
                                      ...current,
                                      [comparison.skuCode]: embedded
                                        ? subtractExactDecimals(
                                            nextValue,
                                            comparison.previousQty ?? '0',
                                          )
                                        : nextValue,
                                    }));
                                  }}
                                />
                              ) : (
                                <span>{signedDecimal(comparison.adjustmentQty)}</span>
                              )}
                            </span>
                            <span role="cell" className={styles.nodeValue}>
                              <strong>{displayDecimal(comparison.confirmedQty)}</strong>
                              {embedded ? (
                                <Input
                                  readOnly
                                  value={displayDecimal(comparison.confirmedAmount, true)}
                                  aria-label={t(
                                    'common.assistantSurface.regionalApproval.liveAdjustment.editAmount',
                                    {
                                      sku: comparison.skuCode,
                                    },
                                  )}
                                />
                              ) : (
                                <small>{displayDecimal(comparison.confirmedAmount, true)}</small>
                              )}
                              <em>
                                {comparison.adjustmentValid && comparison.amountDelta
                                  ? `${signedDecimal(comparison.adjustmentQty)} · ${signedDecimal(comparison.amountDelta, true)}`
                                  : unknown}
                              </em>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {kind === 'APPROVE' && visibleComparisons.length === 0 ? (
                      <Alert
                        type="info"
                        showIcon
                        content={t(
                          'common.assistantSurface.regionalApproval.liveAction.adjustments.empty',
                        )}
                      />
                    ) : null}
                  </>
                ) : (
                  <Alert
                    type="warning"
                    showIcon
                    content={t(
                      'common.assistantSurface.regionalApproval.liveAction.adjustments.unavailable',
                    )}
                  />
                )}
              </section>
            ) : (
              <Alert
                type="info"
                showIcon
                content={t(
                  'common.assistantSurface.regionalApproval.liveAction.adjustments.nodeBoundary',
                )}
              />
            )}
            <div className={styles.formControl}>
              <span>
                {t(
                  kind === 'SAVE'
                    ? 'common.assistantSurface.regionalApproval.liveAction.saveRemark'
                    : 'common.assistantSurface.regionalApproval.liveAction.approveRemark',
                )}
              </span>
              <Input.TextArea
                value={remark}
                maxLength={1000}
                showWordLimit
                disabled={intentLocked}
                status={undefined}
                aria-label={t(
                  kind === 'SAVE'
                    ? 'common.assistantSurface.regionalApproval.liveAction.saveRemark'
                    : 'common.assistantSurface.regionalApproval.liveAction.approveRemark',
                )}
                placeholder={t(
                  'common.assistantSurface.regionalApproval.liveAction.remarkPlaceholder',
                )}
                autoSize={{ minRows: 2, maxRows: 4 }}
                onChange={setRemark}
              />
            </div>
            <Checkbox
              checked={confirmed}
              disabled={intentLocked}
              aria-label={t(
                kind === 'SAVE'
                  ? 'common.assistantSurface.regionalApproval.liveAction.saveConfirmation'
                  : 'common.assistantSurface.regionalApproval.liveAction.confirmation',
              )}
              onChange={setConfirmed}
            >
              {t(
                kind === 'SAVE'
                  ? 'common.assistantSurface.regionalApproval.liveAction.saveConfirmation'
                  : 'common.assistantSurface.regionalApproval.liveAction.confirmation',
              )}
            </Checkbox>
            {attempted && invalid ? (
              <Alert
                type="error"
                showIcon
                content={t('common.assistantSurface.regionalApproval.liveAction.required')}
              />
            ) : null}
          </div>

          {loading ? (
            <div className={styles.loadingState}>
              <Spin size={20} />
              <span>{t('common.assistantSurface.regionalApproval.liveAction.loading')}</span>
            </div>
          ) : null}
          {!directApproval && action.state.status === 'error' ? (
            <Alert type="error" showIcon content={actionErrorText(t, action.state.error)} />
          ) : null}
          {action.state.status === 'success' ? (
            <Alert
              type="success"
              showIcon
              content={t(
                kind === 'SAVE'
                  ? 'common.assistantSurface.regionalApproval.liveAction.saveReceipt'
                  : 'common.assistantSurface.regionalApproval.liveAction.success',
              )}
            />
          ) : null}
          {refreshFailed ? (
            <Alert
              type="warning"
              showIcon
              content={t(
                kind === 'SAVE'
                  ? 'common.assistantSurface.regionalApproval.liveAction.saveRefreshFailed'
                  : 'common.assistantSurface.regionalApproval.liveAction.refreshFailed',
              )}
            />
          ) : null}
        </div>
      </Container>
      {discardConfirmModal}
    </>
  );
};

export default RegionalApprovalLiveActionDialog;
