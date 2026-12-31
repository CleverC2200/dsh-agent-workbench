import { scheduleDraftSave } from './scheduleDraftSave.ts';
import { useBusinessSurfaceSession } from '../../session-context.tsx';
import {
  isPlanQuantityInput,
  roundPlanQuantity,
  salesPlanConfirmedQuantity,
} from './models/salesPlanQuantityModel.ts';
import {
  correctionDisplayedQuantity,
  isZeroCorrectionSku,
} from './models/salesPlanCorrectionModel.ts';
import { SkuQuantityAmount } from './SkuQuantityAmount.tsx';
import type { PreviousSkuAdjustments } from './models/salesPlanPreviousAdjustmentModel.ts';
import { SalesPlanSkuAdditionEditor } from './SalesPlanSkuAdditionEditor.tsx';
import styles from './InlineSkuDetails.module.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Input, Spin } from '@arco-design/web-react';
import type { TFunction } from 'i18next';
import {
  useWorkbenchHost,
  type GeaSalesPlanAddedSku,
  type GeaSalesPlanDetail,
  type GeaSalesPlanSku,
  type GeaSalesPlanSkuQuote,
} from '../../bridge.ts';
import {
  formatExactDecimal,
  multiplyExactDecimals,
  salesPlanSkuCategoryName,
  subtractExactDecimals,
  type RegionalApprovalLiveRow,
} from './regionalApprovalQueryModel.ts';
import {
  salesPlanDraftSnapshot,
  salesPlanDraftInputValues,
  type SalesPlanLocalDraft,
} from './models/salesPlanLocalDraftModel.ts';
import { salesPlanEditableQuantity } from './models/salesPlanAccessModel.ts';
import { salesPlanSkuDetailSections } from './models/salesPlanSkuDetailSections.ts';
import type { ApprovalStageId } from './salesPlanDomain.ts';
import type { SalesPlanQuotedAddition } from './models/salesPlanSubmitModel.ts';

const DECIMAL = /^[+-]?\d{1,15}(?:\.\d{1,3})?$/;
const quantityText = (value: string) => formatExactDecimal(value).replace(/\.0+$/, '');

const editableQuantityText = (value: string) => quantityText(value).replace(/,/g, '');
const draftLog = (stage: string, detail: unknown) => console.warn(`[gea-draft] ${stage}`, detail);

export function InlineSkuDetails({
  row,
  orderType = 'M',
  t,
  detail,
  canEdit,
  canAdd,
  additionFocusRequest,
  approvalRole,
  categoryName,
  onPendingValuesChange,
  draftPatch,
  onElementsChange,
  initialInputValues,
  onInputChange,
  initialAdditions,
  onAdditionsChange,
  onPricedAdditionsChange,
  selectedSkus,
  previousAdjustments,
  unavailable = false,
  loading = false,
}: {
  selectedSkus?: GeaSalesPlanSku[];
  previousAdjustments?: PreviousSkuAdjustments;
  unavailable?: boolean;
  loading?: boolean;
  row: RegionalApprovalLiveRow;
  orderType?: 'M' | 'Z';
  t: TFunction;
  detail?: GeaSalesPlanDetail;
  canEdit?: boolean;
  canAdd?: boolean;
  additionFocusRequest?: number;
  approvalRole?: ApprovalStageId;
  categoryName?: string;

  onPendingValuesChange?: (values: Record<string, string>) => void;
  initialInputValues?: Record<string, string>;

  onInputChange?: (changes: Record<string, string>) => void;
  initialAdditions?: GeaSalesPlanAddedSku[];
  onAdditionsChange?: (items: GeaSalesPlanAddedSku[]) => void;
  onPricedAdditionsChange?: (items: SalesPlanQuotedAddition[] | null) => void;

  draftPatch?: { at: number; quantity: string; skuCodes?: string[]; writeSignal?: AbortSignal };

  onElementsChange?: (
    fields: Array<{ id: string; label: string; value: string; editable: boolean }>,
    collection?: { id: string; label: string; members: string[] },
  ) => void;
}) {
  const { writeUnavailableReason, writeSignal } = useBusinessSurfaceSession();
  const { salesPlan } = useWorkbenchHost();
  const skuRows = useRef(new Map<string, HTMLTableRowElement>());
  const [skus, setSkus] = useState<GeaSalesPlanSku[]>();
  const [failed, setFailed] = useState(false);
  const [editingSku, setEditingSku] = useState<{
    code: string;
    quantity: string;
    input?: string;
  }>();
  const displayedSkus = useMemo(() => {
    return skus?.filter(
      (sku) =>
        categoryName === undefined ||
        salesPlanSkuCategoryName(sku.productCategName) === categoryName,
    );
  }, [skus, categoryName]);
  const [confirmedValues, setConfirmedValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(initialInputValues ?? {})
        .filter(([, value]) => orderType !== 'Z' || isPlanQuantityInput(value))
        .map(([code, value]) => [code, roundPlanQuantity(value)]),
    ),
  );
  const userEdited = useRef<{ writeSignal?: AbortSignal } | undefined>(undefined);
  const [draftState, setDraftState] = useState<'idle' | 'loading' | 'saved' | 'saving' | 'failed'>(
    'idle',
  );
  const [saveRetry, setSaveRetry] = useState(0);

  const [savedDraft, setSavedDraft] = useState('');
  const appliedPatch = useRef<number | undefined>(undefined);
  const initialAddedSkus = useRef(initialAdditions);
  const [addedSkus, setAddedSkus] = useState<GeaSalesPlanAddedSku[]>(initialAdditions ?? []);
  const [savedAdditions, setSavedAdditions] = useState('[]');
  const [quotes, setQuotes] = useState<Record<string, GeaSalesPlanSkuQuote>>({});
  const additionCodes = addedSkus
    .map((item) => item.skuCode)
    .sort()
    .join(',');
  useEffect(() => {
    if (!canEdit || !salesPlan.skuQuotes || !additionCodes) return;
    const controller = new AbortController();
    void salesPlan.skuQuotes
      .invoke({
        planId: row.planId,
        versionId: row.versionId,
        skuCodes: additionCodes.split(','),
        signal: controller.signal,
      })
      .then((rows) => {
        if (!controller.signal.aborted)
          setQuotes(Object.fromEntries(rows.map((quote) => [quote.skuCode, quote])));
      })
      .catch(() => {
        if (!controller.signal.aborted) setQuotes({});
      });
    return () => controller.abort();
  }, [additionCodes, canEdit, row.planId, row.versionId, salesPlan.skuQuotes]);

  useEffect(() => {
    if (!draftPatch || !canEdit || !skus || skus.length === 0) return;
    if (draftPatch.writeSignal !== writeSignal || writeSignal?.aborted) return;
    if (orderType === 'Z' && !isPlanQuantityInput(draftPatch.quantity)) return;
    if (appliedPatch.current === draftPatch.at) return;
    appliedPatch.current = draftPatch.at;
    const target = draftPatch.skuCodes?.length
      ? skus.filter((sku) => draftPatch.skuCodes!.includes(String(sku.skuCode)))
      : skus;
    if (target.length === 0) return;
    userEdited.current = { writeSignal: draftPatch.writeSignal };
    const changes = Object.fromEntries(
      target.map((sku) => [String(sku.skuCode), roundPlanQuantity(draftPatch.quantity)]),
    );
    onInputChange?.(changes);
    setConfirmedValues((current) => {
      const next = { ...current };
      for (const sku of target) next[String(sku.skuCode)] = changes[String(sku.skuCode)];
      return next;
    });
  }, [canEdit, draftPatch, skus, onInputChange, orderType]);
  useEffect(() => {
    const controller = new AbortController();
    setSkus(undefined);
    setFailed(false);
    if (loading) return () => controller.abort();
    const source = selectedSkus
      ? Promise.resolve(selectedSkus)
      : detail?.skus && detail.currentVersion.id === row.versionId
        ? Promise.resolve(detail.skus)
        : salesPlan.versionSkus.invoke({ versionId: row.versionId, signal: controller.signal });
    void source
      .then((data) => {
        if (!controller.signal.aborted) setSkus(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [row.versionId, selectedSkus, loading]);
  useEffect(() => {
    if (!canEdit || !detail) {
      setDraftState('idle');
      return;
    }
    const controller = new AbortController();
    setDraftState('loading');
    setSavedDraft('');
    void salesPlan
      .draft!.invoke({
        planId: row.planId,
        versionId: row.versionId,
        approvalRole,
        signal: controller.signal,
      })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.stale || (result.draft?.role && result.draft.role !== approvalRole)) {
          setSavedDraft('{}');
          setDraftState('idle');
          return;
        }
        const next = salesPlanDraftInputValues(detail.skus, row, result.draft, approvalRole);
        setSavedDraft(JSON.stringify(next));
        const restored = result.draft?.addedSkus ?? [];
        setSavedAdditions(JSON.stringify(restored));
        if (initialAddedSkus.current === undefined) setAddedSkus(restored);

        setConfirmedValues((current) => ({ ...next, ...current }));
        setDraftState('saved');
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        draftLog('读取草稿失败，按无草稿继续', error);
        setSavedDraft('{}');
        setDraftState('failed');
      });
    return () => controller.abort();
  }, [approvalRole, canEdit, detail, row.planId, row.planTypeCode, row.status, row.versionId]);
  useEffect(() => {
    if (draftState !== 'saved') return;
    const timer = window.setTimeout(() => setDraftState('idle'), 1400);
    return () => window.clearTimeout(timer);
  }, [draftState]);
  const baselineFor = (sku: GeaSalesPlanSku) =>
    salesPlanEditableQuantity(sku, row.status, row.planTypeCode, approvalRole) ?? String(sku.qty);
  const cityCorrection = orderType === 'Z' && approvalRole === 'region';
  const effectiveValues = useMemo(
    () =>
      Object.fromEntries(
        (skus ?? []).map((sku) => {
          const code = String(sku.skuCode);
          return [
            code,
            orderType === 'Z'
              ? correctionDisplayedQuantity(
                  sku,
                  row.status,
                  row.planTypeCode,
                  approvalRole,
                  confirmedValues[code],
                )
              : salesPlanConfirmedQuantity(
                  sku,
                  row.status,
                  row.planTypeCode,
                  approvalRole,
                  confirmedValues[code],
                ),
          ];
        }),
      ),
    [skus, confirmedValues, row.status, row.planTypeCode, approvalRole, orderType],
  );
  const pricedAdditions = useMemo(
    () =>
      addedSkus.flatMap((item) => {
        const quote = quotes[item.skuCode];
        return quote?.price == null
          ? []
          : [{ ...item, price: quote.price, productCategName: quote.productCategName }];
      }),
    [addedSkus, quotes],
  );
  useEffect(() => {
    onPricedAdditionsChange?.(
      orderType === 'Z' && pricedAdditions.length !== addedSkus.length ? null : pricedAdditions,
    );
  }, [pricedAdditions, addedSkus.length, orderType, onPricedAdditionsChange]);
  const draftAdjustments = useMemo(
    () =>
      (skus ?? [])
        .map((sku) => {
          const code = String(sku.skuCode),
            value = effectiveValues[code];
          if (cityCorrection && confirmedValues[code] === undefined) return undefined;
          if (value === undefined || value.trim() === '') return undefined;
          const adjustQty = subtractExactDecimals(value, baselineFor(sku));
          return DECIMAL.test(adjustQty) &&
            (cityCorrection || !/^[-+]?0(?:\.0{1,3})?$/.test(adjustQty))
            ? { skuCode: code, adjustQty }
            : undefined;
        })
        .filter((item): item is { skuCode: string; adjustQty: string } => Boolean(item)),
    [
      effectiveValues,
      skus,
      row.status,
      row.planTypeCode,
      approvalRole,
      cityCorrection,
      confirmedValues,
    ],
  );
  useEffect(() => {
    onPendingValuesChange?.(cityCorrection ? confirmedValues : effectiveValues);
  }, [cityCorrection, confirmedValues, effectiveValues, onPendingValuesChange]);

  useEffect(() => {
    if (!onElementsChange) return;
    if (!displayedSkus || displayedSkus.length === 0) {
      onElementsChange([]);
      return;
    }
    const quantityFields = displayedSkus.map((sku) => {
      const code = String(sku.skuCode);
      const confirmed = canEdit
        ? (confirmedValues[code] ?? effectiveValues[code] ?? baselineFor(sku))
        : (effectiveValues[code] ?? baselineFor(sku));
      return {
        id: `field:${row.planId}:${code}:qty`,
        label: `${sku.materialDescription ?? sku.productCategName ?? code} ${tr('columns.qty')}`,
        value: quantityText(confirmed),
        editable: Boolean(canEdit),
      };
    });
    const readOnlyFields = displayedSkus.flatMap((sku) => {
      const code = String(sku.skuCode);
      const confirmed = effectiveValues[code] ?? editableQuantityText(baselineFor(sku));
      const amount = multiplyExactDecimals(confirmed, String(sku.price));
      return [
        {
          id: `field:${row.planId}:${code}:baseQty`,
          label: `${code} ${tr('columns.baseQty')}`,
          value: quantityText(row.orderType === 'Z' ? (sku.corrBaseQty ?? sku.qty) : sku.baseQty),
          editable: false,
        },
        {
          id: `field:${row.planId}:${code}:baseAmount`,
          label: `${code} ${tr('columns.baseAmount')}`,
          value: formatExactDecimal(row.orderType === 'Z' ? sku.amt : sku.amtBase),
          editable: false,
        },
        {
          id: `field:${row.planId}:${code}:amount`,
          label: `${code} ${tr('columns.amount')}`,
          value: amount === undefined ? '—' : formatExactDecimal(amount),
          editable: false,
        },
        ...(orderType === 'Z'
          ? [
              {
                id: `field:${row.planId}:${code}:adjustmentQty`,
                label: `${code} ${t('common.correction.adjustment')}`,
                value: quantityText(
                  subtractExactDecimals(confirmed, String(sku.corrBaseQty ?? sku.qty)),
                ),
                editable: false,
              },
              {
                id: `field:${row.planId}:${code}:adjustmentAmount`,
                label: `${code} ${t('common.correction.adjustmentAmount')}`,
                value: formatExactDecimal(
                  multiplyExactDecimals(
                    subtractExactDecimals(confirmed, String(sku.corrBaseQty ?? sku.qty)),
                    String(sku.price),
                  ) ?? '—',
                ),
                editable: false,
              },
            ]
          : []),
        {
          id: `field:${row.planId}:${code}:description`,
          label: `${code} ${tr('columns.sku')}`,
          value: sku.materialDescription || sku.skuName || tr('missingDescription'),
          editable: false,
        },
      ];
    });
    onElementsChange([...quantityFields, ...readOnlyFields], {
      id: `collection:${row.planId}:qty`,
      label: `${row.dealerName ?? row.orgName ?? row.planId} 全部 SKU 的确认计划量`,
      members: quantityFields.map((field) => field.id),
    });
  }, [
    canEdit,
    effectiveValues,
    confirmedValues,
    onElementsChange,
    row.dealerName,
    row.orgName,
    row.planId,
    displayedSkus,
    orderType,
    t,
  ]);
  useEffect(() => {
    if (
      !canEdit ||
      !detail ||
      !skus ||
      draftState === 'loading' ||
      (!userEdited.current && saveRetry === 0)
    )
      return;
    const serialized = JSON.stringify(confirmedValues);
    const serializedAdditions = JSON.stringify(addedSkus);
    if (serialized === savedDraft && serializedAdditions === savedAdditions) return;
    const invalidValues = Object.values(confirmedValues).filter(
      (value) => value.trim() && !DECIMAL.test(value),
    );
    if (invalidValues.length) {
      draftLog('暂存跳过：调整量格式不合法', invalidValues);
      setDraftState('failed');
      return;
    }
    const snapshot = salesPlanDraftSnapshot(
      { planId: row.planId, versionId: row.versionId, status: row.status },
      detail,
    );
    if (!snapshot) {
      draftLog('暂存跳过：本地快照无法生成（行与详情的版本/状态/生效标记不一致）', {
        rowVersionId: row.versionId,
        detailVersionId: detail.currentVersion.id,
        rowStatus: row.status,
        detailStatus: detail.currentVersion.status,
        effective: detail.currentVersion.effective,
      });
      setDraftState('failed');
      return;
    }
    setDraftState('saving');
    return scheduleDraftSave(
      userEdited.current?.writeSignal,
      () => setDraftState('failed'),
      (signal) => {
        const draft: SalesPlanLocalDraft = {
          planId: row.planId,
          versionId: row.versionId,
          status: row.status,
          sourceSnapshot: snapshot,
          remark: '',
          adjustments: draftAdjustments,
          ...(addedSkus.length ? { addedSkus } : {}),
          ...(approvalRole ? { role: approvalRole } : {}),
        };
        return salesPlan
          .draft!.invoke({
            planId: row.planId,
            versionId: row.versionId,
            approvalRole,
            draft,
            signal,
          })
          .then(() => {
            if (!signal.aborted) {
              setSavedDraft(serialized);
              setSavedAdditions(serializedAdditions);
              setDraftState('saved');
            }
          })
          .catch((error: unknown) => {
            if (!signal.aborted) {
              draftLog('暂存失败（服务端拒绝）', error);
              setDraftState('failed');
            }
          });
      },
    );
  }, [
    addedSkus,
    approvalRole,
    canEdit,
    confirmedValues,
    detail,
    draftAdjustments,
    row.planId,
    row.status,
    row.versionId,
    saveRetry,
    savedAdditions,
    savedDraft,
    skus,
  ]);
  const tr = (key: string) => t(`common.assistantSurface.regionalApproval.liveAdjustment.${key}`);

  const savedValues = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(savedDraft || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }, [savedDraft]);
  const text = (key: string) => t(`common.assistantSurface.regionalApproval.skuDetails.${key}`);
  const correction = orderType === 'Z';
  const columns = correction
    ? ['plan', 'confirmed', 'confirmationDelta', 'adjustmentSummary']
    : ['plan', 'confirmed'];
  const rows = (displayedSkus ?? []).flatMap((sku) => {
    const code = String(sku.skuCode);
    const confirmed = effectiveValues[code] ?? editableQuantityText(baselineFor(sku));
    const adjustment = subtractExactDecimals(confirmed, String(sku.corrBaseQty ?? sku.qty));
    const previousAdjustment = previousAdjustments?.get(code)?.delta;
    if (
      correction &&
      code !== editingSku?.code &&
      isZeroCorrectionSku(confirmed, adjustment) &&
      isZeroCorrectionSku('0', previousAdjustment ?? '0')
    )
      return [];
    const categoryName = sku.productCategName.trim() || '其他';
    return [{ sku, code, confirmed, adjustment, previousAdjustment, categoryName }];
  });
  const sections = salesPlanSkuDetailSections(
    rows,
    (row) => row.categoryName,
    correction
      ? (row) => (editingSku?.code === row.code ? editingSku.quantity : row.confirmed)
      : undefined,
  );

  return (
    <section className={styles.root} aria-label={tr('columns.sku')}>
      {canAdd && detail && skus && salesPlan.skuQuotes ? (
        <SalesPlanSkuAdditionEditor
          query={(input) =>
            salesPlan.skuQuotes!.invoke({
              ...input,
              planId: row.planId,
              versionId: row.versionId,
            })
          }
          additions={addedSkus}
          quotes={quotes}
          focusRequest={additionFocusRequest}
          existing={new Set(skus.map((sku) => String(sku.skuCode)))}
          onLocateExisting={(code) => {
            if (correction && !skuRows.current.has(code))
              flushSync(() => setEditingSku({ code, quantity: '0' }));
            const row = skuRows.current.get(code);
            row?.scrollIntoView({ block: 'nearest' });
            row?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
          }}
          onChange={(items) => {
            userEdited.current = { writeSignal };
            setAddedSkus(items);
            onAdditionsChange?.(items);
          }}
          onQuote={(quote) => setQuotes((current) => ({ ...current, [quote.skuCode]: quote }))}
          t={t}
        />
      ) : null}
      {loading ? (
        <Spin />
      ) : unavailable ? (
        <Alert type="info" content={text('missing')} />
      ) : failed ? (
        <Alert type="error" content={tr('loadError')} />
      ) : !skus ? (
        <Spin />
      ) : correction && rows.length === 0 ? (
        <p>{tr('empty')}</p>
      ) : (
        <div className={styles.viewport} tabIndex={0} role="region" aria-label={tr('columns.sku')}>
          <table
            className={[orderType === 'Z' ? styles.correctionTable : undefined, styles.table]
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
                <th scope="col">{tr('columns.sku')}</th>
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
                {items.map((item) => {
                  const { sku, code, confirmed, adjustment, previousAdjustment, categoryName } =
                    item;
                  const changed =
                    formatExactDecimal(
                      row.orderType === 'Z' ? (sku.corrBaseQty ?? sku.qty) : sku.baseQty,
                    ) !== formatExactDecimal(sku.qty) ||
                    formatExactDecimal(row.orderType === 'Z' ? sku.amt : sku.amtBase) !==
                      formatExactDecimal(sku.amt);
                  const confirmedAmount = multiplyExactDecimals(confirmed, String(sku.price));
                  return (
                    <tr
                      key={`${sku.id}:${code}`}
                      ref={(element) => {
                        if (element) skuRows.current.set(code, element);
                        else skuRows.current.delete(code);
                      }}
                      className={changed ? styles.changed : undefined}
                    >
                      <td>
                        <div className={styles.sku}>
                          <span>{code}</span>
                          {category === undefined && (
                            <span className={styles.skuCategory}>{categoryName}</span>
                          )}
                        </div>
                        <span className={styles.description}>
                          {sku.materialDescription || sku.skuName || tr('missingDescription')}
                        </span>
                      </td>
                      <td>
                        <SkuQuantityAmount
                          quantity={
                            row.orderType === 'Z' ? (sku.corrBaseQty ?? sku.qty) : sku.baseQty
                          }
                          amount={row.orderType === 'Z' ? sku.amt : sku.amtBase}
                        />
                      </td>
                      <td>
                        <SkuQuantityAmount quantity={confirmed} amount={confirmedAmount}>
                          {canEdit ? (
                            <div className={styles.quantityCell}>
                              <Input
                                title={writeUnavailableReason}
                                disabled={Boolean(writeUnavailableReason)}
                                className={styles.quantityInput}
                                type="number"
                                step={1}
                                size="small"
                                value={
                                  (editingSku?.code === code ? editingSku.input : undefined) ??
                                  confirmedValues[code] ??
                                  confirmed
                                }
                                min={correction ? 0 : undefined}
                                onFocus={() => {
                                  if (correction) setEditingSku({ code, quantity: confirmed });
                                }}
                                onBlur={() => {
                                  if (correction) setEditingSku(undefined);
                                  if (confirmedValues[code] !== undefined) {
                                    const rounded = roundPlanQuantity(confirmedValues[code]);
                                    setConfirmedValues((current) => ({
                                      ...current,
                                      [code]: rounded,
                                    }));
                                    onInputChange?.({ [code]: rounded });
                                  }
                                }}
                                aria-label={`${tr('columns.qty')} ${code}`}
                                onChange={(value) => {
                                  if (correction) {
                                    setEditingSku((current) => ({
                                      code,
                                      quantity:
                                        current?.code === code ? current.quantity : confirmed,
                                      input: value,
                                    }));
                                    if (!isPlanQuantityInput(value)) return;
                                  }
                                  userEdited.current = { writeSignal };
                                  setConfirmedValues((current) => ({
                                    ...current,
                                    [code]: value,
                                  }));
                                  onInputChange?.({ [code]: value });
                                }}
                              />
                              {savedValues[code] === confirmedValues[code] ? null : draftState ===
                                'failed' ? (
                                <span
                                  className={styles.draftFailed}
                                  role="alert"
                                  title={tr('draft.failed')}
                                >
                                  <span className={styles.draftFailedText}>
                                    {tr('draft.failedShort')}
                                  </span>
                                  <button
                                    disabled={Boolean(writeUnavailableReason)}
                                    type="button"
                                    className={styles.draftRetry}
                                    onClick={() => {
                                      userEdited.current = { writeSignal };
                                      setSaveRetry((value) => value + 1);
                                    }}
                                  >
                                    {tr('draft.retryShort')}
                                  </button>
                                </span>
                              ) : draftState === 'saving' ? (
                                <span className={styles.draftSaving} role="status">
                                  {tr('draft.saving')}
                                </span>
                              ) : null}
                            </div>
                          ) : undefined}
                        </SkuQuantityAmount>
                      </td>
                      {orderType === 'Z' && (
                        <td>
                          <SkuQuantityAmount
                            quantity={adjustment}
                            amount={multiplyExactDecimals(adjustment, String(sku.price))}
                            signed
                          />
                        </td>
                      )}
                      {correction && (
                        <td>
                          {previousAdjustment === undefined
                            ? '—'
                            : formatExactDecimal(previousAdjustment)}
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
