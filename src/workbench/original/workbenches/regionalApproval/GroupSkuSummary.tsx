import { scheduleDraftSave } from './scheduleDraftSave.ts';
import { useBusinessSurfaceSession } from '../../session-context.tsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Input, Spin } from '@arco-design/web-react';
import type { TFunction } from 'i18next';
import { useWorkbenchHost, type GeaSalesPlanDetail, type GeaSalesPlanSku } from '../../bridge.ts';
import type { ApprovalStageId } from './salesPlanDomain.ts';
import type { RegionalApprovalLiveRow } from './regionalApprovalQueryModel.ts';
import {
  addExactDecimals,
  formatExactDecimal,
  subtractExactDecimals,
} from './regionalApprovalQueryModel.ts';
import {
  SalesPlanGroupSkuValueError,
  summarizeGroupSkus,
} from './models/salesPlanGroupSkuModel.ts';
import { salesPlanSkuDetailSections } from './models/salesPlanSkuDetailSections.ts';
import { isZeroCorrectionSku } from './models/salesPlanCorrectionModel.ts';
import { allocateGroupSkuQuantity } from './models/salesPlanGroupAllocationModel.ts';
import {
  isPlanQuantityInput,
  salesPlanEditableQuantity,
  roundPlanQuantity,
} from './models/salesPlanQuantityModel.ts';
import {
  salesPlanDraftSnapshot,
  salesPlanDraftMatches,
  type SalesPlanLocalDraft,
} from './models/salesPlanLocalDraftModel.ts';
import { SkuQuantityAmount } from './SkuQuantityAmount.tsx';
import {
  previousAdjustmentTotals,
  type PreviousSkuAdjustments,
} from './models/salesPlanPreviousAdjustmentModel.ts';
import styles from './InlineSkuDetails.module.css';

type PendingValues = Record<string, Record<string, string>>;

export function GroupSkuSummary(props: {
  members: readonly RegionalApprovalLiveRow[];
  categoryName?: string;
  approvalRole?: ApprovalStageId;
  pendingValues?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  skusByPlan: Readonly<Record<string, GeaSalesPlanSku[]>>;
  previousAdjustmentsByPlan?: Readonly<
    Record<string, { previousAdjustments?: PreviousSkuAdjustments }>
  >;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  editablePlans: ReadonlySet<string>;
  detailsByPlan: Readonly<Record<string, GeaSalesPlanDetail>>;
  onPendingValuesChange: (values: PendingValues) => void;
  onValidityChange: (invalid: boolean) => void;
  t: TFunction;
}) {
  const { writeUnavailableReason, writeSignal } = useBusinessSurfaceSession();
  const { members, approvalRole, pendingValues, skusByPlan, t } = props;
  const { salesPlan } = useWorkbenchHost();
  const latest = useRef(props);
  latest.current = props;
  const storedDrafts = useRef<Record<string, SalesPlanLocalDraft>>({});
  const [draftsReady, setDraftsReady] = useState(false);
  const [draftReadFailed, setDraftReadFailed] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editingSku, setEditingSku] = useState<{ code: string; quantity: string }>();
  const [save, setSave] = useState<{
    values: PendingValues;
    revision: number;
    writeSignal?: AbortSignal;
  }>();
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    latest.current.onValidityChange(Object.keys(edits).length > 0);
  }, [edits]);
  useEffect(() => () => latest.current.onValidityChange(false), []);
  const versions = members
    .map(
      (plan) =>
        `${plan.planId}:${plan.versionId}:${plan.status}:${props.editablePlans.has(plan.planId)}`,
    )
    .join('|');
  const text = (key: string) => t(`common.assistantSurface.regionalApproval.skuDetails.${key}`);
  const groupText = (key: string, values?: Record<string, unknown>) =>
    t(`common.assistantSurface.regionalApproval.groupSku.${key}`, values);

  useEffect(() => {
    const controller = new AbortController();
    const context = latest.current;
    setDraftsReady(false);
    setDraftReadFailed(false);
    setEdits({});
    setSave(undefined);
    setSaveState('idle');
    latest.current.onValidityChange(false);
    storedDrafts.current = {};
    const editable = context.members.filter((plan) => context.editablePlans.has(plan.planId));
    void Promise.all(
      editable.map(async (plan) => {
        const result = await salesPlan.draft!.invoke({
          planId: plan.planId,
          versionId: plan.versionId,
          approvalRole,
          signal: controller.signal,
        });
        const detail = context.detailsByPlan[plan.planId];
        const draft = result.draft ?? undefined;
        if (
          !detail ||
          result.stale ||
          (draft?.role && draft.role !== approvalRole) ||
          !salesPlanDraftMatches(draft, plan, detail, approvalRole)
        )
          return [plan.planId, {}] as const;
        storedDrafts.current[plan.planId] = draft;
        return [
          plan.planId,
          Object.fromEntries(
            draft.adjustments.map((item) => {
              const sku = detail.skus.find((row) => String(row.skuCode) === item.skuCode)!;
              const baseline =
                salesPlanEditableQuantity(sku, plan.status, plan.planTypeCode, approvalRole) ??
                String(sku.qty);
              return [item.skuCode, addExactDecimals([baseline, item.adjustQty])];
            }),
          ),
        ] as const;
      }),
    )
      .then((entries) => {
        if (controller.signal.aborted) return;
        const values = Object.fromEntries(
          entries.map(([planId, stored]) => [
            planId,
            { ...stored, ...latest.current.pendingValues?.[planId] },
          ]),
        );
        if (entries.length) latest.current.onPendingValuesChange(values);
        setDraftsReady(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDraftReadFailed(true);
      });
    return () => controller.abort();
  }, [salesPlan, versions, approvalRole, retry]);

  useEffect(() => {
    if (!save) return;
    setSaveState('saving');
    const context = latest.current;
    return scheduleDraftSave(
      save.writeSignal,
      () => setSaveState('failed'),
      (signal) => {
        return Promise.all(
          Object.entries(save.values).map(async ([planId, values]) => {
            const plan = context.members.find((row) => row.planId === planId);
            const detail = context.detailsByPlan[planId];
            if (!plan || !detail || !context.editablePlans.has(planId))
              throw new Error('GROUP_PLAN_READ_ONLY');
            const snapshot = salesPlanDraftSnapshot(plan, detail);
            if (!snapshot) throw new Error('STALE_GROUP_PLAN');
            const adjustments = detail.skus.flatMap((sku) => {
              const value = values[String(sku.skuCode)];
              if (value === undefined) return [];
              const baseline =
                salesPlanEditableQuantity(sku, plan.status, plan.planTypeCode, approvalRole) ??
                String(sku.qty);
              const adjustQty = subtractExactDecimals(value, baseline);
              const keepManualZero = plan.orderType === 'Z' && approvalRole === 'region';
              return !keepManualZero && /^-?0(?:\.0+)?$/.test(adjustQty)
                ? []
                : [{ skuCode: String(sku.skuCode), adjustQty }];
            });
            const draft: SalesPlanLocalDraft = {
              planId,
              versionId: plan.versionId,
              status: plan.status,
              sourceSnapshot: snapshot,
              adjustments,
              remark: storedDrafts.current[planId]?.remark ?? '',
              ...(approvalRole ? { role: approvalRole } : {}),
            };
            await salesPlan.draft!.invoke({
              planId,
              versionId: plan.versionId,
              approvalRole,
              draft,
              signal,
            });
          }),
        )
          .then(() => {
            if (!signal.aborted) setSaveState('saved');
          })
          .catch(() => {
            if (!signal.aborted) setSaveState('failed');
          });
      },
    );
  }, [salesPlan, save, approvalRole]);

  const sources = useMemo(
    () =>
      members.every((plan) => skusByPlan[plan.planId])
        ? members.map((plan) => ({ plan, skus: skusByPlan[plan.planId] }))
        : undefined,
    [members, skusByPlan],
  );
  const correction = members.every((plan) => plan.orderType === 'Z');
  const correctionCategory = correction ? props.categoryName : undefined;
  const result = useMemo(() => {
    if (!sources) return undefined;
    try {
      return { rows: summarizeGroupSkus(sources, approvalRole, pendingValues, correctionCategory) };
    } catch (error) {
      return { error };
    }
  }, [sources, approvalRole, pendingValues, correctionCategory]);
  const summary = result?.rows;
  const previousAdjustments = members.map(
    (plan) => props.previousAdjustmentsByPlan?.[plan.planId]?.previousAdjustments,
  );
  const previousAdjustmentsReady = correction && previousAdjustments.every(Boolean);
  const rows = (summary ?? [])
    .map((row) => ({
      ...row,
      previous: previousAdjustmentsReady
        ? previousAdjustmentTotals(
            previousAdjustments.map((adjustments) => {
              const sku = adjustments?.get(row.skuCode);
              return props.categoryName === undefined || sku?.categoryName === props.categoryName
                ? sku
                : undefined;
            }),
          )
        : undefined,
    }))
    .filter(
      (row) =>
        (props.categoryName === undefined || row.categoryName === props.categoryName) &&
        (!correction ||
          row.skuCode === editingSku?.code ||
          !isZeroCorrectionSku(row.qty, row.adjustmentQty) ||
          (row.previous && !isZeroCorrectionSku(row.previous.add, row.previous.cut))),
    );
  const sections = salesPlanSkuDetailSections(
    rows,
    (row) => row.categoryName,
    correction
      ? (row) => (editingSku?.code === row.skuCode ? editingSku.quantity : row.qty)
      : undefined,
  );
  const editable =
    members.every((plan) => props.editablePlans.has(plan.planId)) &&
    draftsReady &&
    Boolean(sources);
  const columns = correction
    ? ['plan', 'confirmed', 'confirmationDelta', 'adjustmentSummary']
    : ['plan', 'confirmed'];
  return (
    <section
      className={styles.root}
      data-testid="regional-approval-group-sku-summary"
      aria-label={groupText('title')}
    >
      <div className={styles.groupScope}>
        {groupText('scope', { plans: members.length, skus: summary ? rows.length : '—' })}
      </div>
      {editable && <div className={styles.groupScope}>{text('allocation')}</div>}
      {draftReadFailed && (
        <Alert
          type="error"
          content={text('allocationFailed')}
          action={
            <Button size="small" onClick={() => setRetry((value) => value + 1)}>
              {text('allocationRetry')}
            </Button>
          }
        />
      )}
      {saveState === 'failed' && (
        <Alert
          type="error"
          content={text('allocationFailed')}
          action={
            <Button
              size="small"
              disabled={Boolean(writeUnavailableReason)}
              onClick={() =>
                setSave((value) =>
                  value ? { ...value, writeSignal, revision: value.revision + 1 } : value,
                )
              }
            >
              {text('allocationRetry')}
            </Button>
          }
        />
      )}
      {saveState === 'saving' && <div role="status">{text('allocationSaving')}</div>}
      {props.failed || (result && 'error' in result) ? (
        <Alert
          type="error"
          content={
            !props.failed && result?.error instanceof SalesPlanGroupSkuValueError
              ? groupText('valueError', { skuCode: result.error.skuCode })
              : groupText('loadError')
          }
          action={
            <Button size="small" onClick={props.onRetry}>
              {groupText('retry')}
            </Button>
          }
        />
      ) : props.loading ? (
        <Spin />
      ) : !summary ? (
        <Alert type="info" content={text('missing')} />
      ) : !rows.length ? (
        <p>{groupText('empty')}</p>
      ) : (
        <div className={styles.viewport} tabIndex={0} role="region" aria-label={groupText('title')}>
          <table
            className={[correction ? styles.correctionTable : undefined, styles.table]
              .filter(Boolean)
              .join(' ')}
          >
            <colgroup>
              <col className={styles.skuColumn} />
              {columns.map((key) => (
                <col className={styles.metricColumn} key={key} />
              ))}
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">
                  {t('common.assistantSurface.regionalApproval.liveAdjustment.columns.sku')}
                </th>
                {columns.map((key) => (
                  <th
                    scope="col"
                    key={key}
                    aria-sort={correction && key === 'confirmed' ? 'descending' : undefined}
                  >
                    {key === 'confirmationDelta' || key === 'adjustmentSummary'
                      ? t(`common.correction.${key}`)
                      : text(key)}
                  </th>
                ))}
                <th aria-hidden="true" />
              </tr>
            </thead>
            {sections.map(({ category, items }) => (
              <tbody key={correction ? 'correction' : category}>
                {category !== undefined && (
                  <tr className={styles.group}>
                    <th colSpan={columns.length + 2} scope="rowgroup">
                      {category} · {items.length} SKU
                    </th>
                  </tr>
                )}
                {items.map((row) => {
                  return (
                    <tr key={row.skuCode}>
                      <td>
                        <div className={styles.sku}>
                          <span>{row.skuCode}</span>
                          {category === undefined && (
                            <span className={styles.skuCategory}>{row.categoryName}</span>
                          )}
                        </div>
                        {row.description && (
                          <span className={styles.description}>{row.description}</span>
                        )}
                      </td>
                      <td>
                        <SkuQuantityAmount quantity={row.baseQty} amount={row.baseAmount} />
                      </td>
                      <td>
                        <SkuQuantityAmount quantity={row.qty} amount={row.amount}>
                          {editable ? (
                            <Input
                              title={writeUnavailableReason}
                              disabled={Boolean(writeUnavailableReason)}
                              type="number"
                              step={1}
                              size="small"
                              className={styles.quantityInput}
                              aria-label={`${text('confirmed')} ${row.skuCode}`}
                              value={edits[row.skuCode] ?? row.qty}
                              min={correction ? 0 : undefined}
                              onFocus={() => {
                                if (correction)
                                  setEditingSku({ code: row.skuCode, quantity: row.qty });
                              }}
                              onBlur={() => {
                                if (!correction) return;
                                setEditingSku(undefined);
                                setEdits((current) => {
                                  if (current[row.skuCode] === undefined) return current;
                                  const next = { ...current };
                                  delete next[row.skuCode];
                                  return next;
                                });
                              }}
                              error={!correction && edits[row.skuCode] !== undefined}
                              onChange={(value) => {
                                const valid = isPlanQuantityInput(value);
                                setEdits((current) => {
                                  const next = { ...current };
                                  if (valid) delete next[row.skuCode];
                                  else next[row.skuCode] = value;
                                  return next;
                                });
                                if (!sources || !valid) return;
                                const changes = allocateGroupSkuQuantity(
                                  sources,
                                  row.skuCode,
                                  roundPlanQuantity(value),
                                  approvalRole,
                                  correctionCategory,
                                );
                                const next = Object.fromEntries(
                                  Object.entries(changes).map(([planId, change]) => [
                                    planId,
                                    { ...latest.current.pendingValues?.[planId], ...change },
                                  ]),
                                );
                                props.onPendingValuesChange(next);
                                setSave((current) => ({
                                  values: { ...current?.values, ...next },
                                  revision: (current?.revision ?? 0) + 1,
                                  writeSignal,
                                }));
                              }}
                            />
                          ) : undefined}
                        </SkuQuantityAmount>
                      </td>
                      {correction && (
                        <td>
                          <SkuQuantityAmount
                            quantity={row.adjustmentQty}
                            amount={row.adjustmentAmount}
                            signed
                          />
                        </td>
                      )}
                      {correction && (
                        <td>
                          {row.previous
                            ? `+${formatExactDecimal(row.previous.add)} / −${formatExactDecimal(row.previous.cut)}`
                            : '—'}
                        </td>
                      )}
                      <td aria-hidden="true" />
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}
