import { productCatalogMonth } from './product-scope.js';
import { createProductNameLookup } from './source-projections.js';
import { createCalculationHelp } from './calculation-help.js';
import { isClosedBusinessMonth } from './business-date.js';
import { budgetGroupKey, monthlyBudgetBreakdown, useMonthlyBudget } from './monthly-budget.js';
import { compareBusinessRows, createTablePresentation } from './table-presentation.js';
import { mpsLocalDraftSchema } from '../../../src/mps-local-draft.ts';
import { createDemandAdjustmentUpload } from './demand-adjustment-upload.js';
import { historyColumns, historyExportRows } from './history-report-view.js';
import { createUpperAdjustmentConflicts } from './upper-adjustment-conflicts.js';
import { useStepViewField } from './step-view-state.js';
import { demandBasisLabel } from './festival-demand.js';
import { createProcessedDemandEvidence } from './processed-demand-evidence-view.js';
import { createDemandDiagnostics } from './demand-diagnostics-view.js';
import { buildMpsWorkflow } from './workflow-inputs.js';
import {
  changeAdjustments,
  matchesQuantityAdjustment,
  quantityAdjustmentKey,
} from './local-draft.js';
import { createBatchEdit } from './batch-edit.js';
import { createAmountReconciliation } from './amount-reconciliation-view.js';

const formatInteger = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }).format;
const formatBudget = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format;
const number = (value) => (value == null ? '—' : formatInteger(value));
const sum = (rows, field) =>
  rows.length && rows.every((row) => row[field] != null)
    ? rows.reduce((total, row) => total + row[field], 0)
    : null;
const comparison = (value) =>
  value?.quantity != null
    ? number(value.quantity)
    : value?.knownQuantity != null
      ? `${number(value.knownQuantity)}（已知小计）`
      : '—';
const forecastQuantity = (value) => value?.quantity ?? value?.knownQuantity ?? null;
const adjustmentDepth = { 'category-total': 0, 'group-total': 2, 'national-sku': 3, 'base-sku': 4 };
const label = (entry) =>
  [entry.category, entry.group, entry.code, entry.name, entry.base, entry.month]
    .filter(Boolean)
    .join(' ');

export function createProcessedDemand(
  react,
  { downloadCsv, downloadAmounts, Upload, Dialog, parseCsv },
) {
  const h = react.createElement;
  const periodHeader = (column) => {
    const parts = /^((?:M\+\d+ )?\d{4}-\d{2})( .+)$/.exec(column);
    return parts
      ? h(react.Fragment, null, h('span', { className: 'wf-column-period' }, parts[1]), parts[2])
      : column;
  };
  const CalculationHelp = createCalculationHelp(react);
  const { Field } = createBatchEdit(react);
  const DemandAdjustmentUpload = createDemandAdjustmentUpload(react, {
    Upload,
    Dialog,
    parseCsv,
    downloadCsv,
  });
  const AmountReconciliation = createAmountReconciliation(react, { downloadCsv: downloadAmounts });
  const UpperAdjustmentConflicts = createUpperAdjustmentConflicts(react);
  const Evidence = createProcessedDemandEvidence(react, { downloadCsv });
  const DemandDiagnostics = createDemandDiagnostics(react, { downloadCsv });
  return function ProcessedDemand({
    view,
    scopeGeneration,
    draft,
    result,
    rows,
    update,
    relations,
    shipmentSnapshot,
    demandInputsReading,
    planQuantityReading,
    table,
    card,
    onExplain,
    batch,
    filters = {},
  }) {
    const referenceName = react.useMemo(
      () => createProductNameLookup(draft.products),
      [draft.products],
    );
    const namesByCode = react.useMemo(
      () =>
        Map.groupBy(
          [
            ...(draft.products ?? []).map((row) => ({
              code: row['产品编码'],
              base: row['基地'],
              name: row['产品名称'],
              source: '',
            })),
            ...(shipmentSnapshot?.rows ?? []).map((row) => ({
              code: row.code,
              base: row.base,
              name: row.name,
              source: '发货输入',
            })),
            ...(draft.report ?? []).map((row) => ({
              code: row['产品编码'],
              base: row['基地'],
              name: row['产品名称'],
              source: '销售提报',
            })),
          ],
          (row) => row.code,
        ),
      [draft.products, draft.report, shipmentSnapshot?.rows],
    );
    const productName = (entry) => {
      const matches = (namesByCode.get(entry.code) ?? []).filter(
        (row) => (!entry.base || !row.base || row.base === entry.base) && row.name,
      );
      const master = matches.filter((row) => !row.source);
      return [
        ...new Set(
          (master.length ? master : matches).map((row) =>
            row.source ? `${row.name}（来源：${row.source}）` : row.name,
          ),
        ),
      ].join('；');
    };
    const catalogMonth = productCatalogMonth(draft);
    const budgetScope = JSON.stringify([
      draft.id,
      draft.month,
      result.shipmentMonth,
      catalogMonth,
      scopeGeneration,
    ]);
    const {
      company: budget,
      details: budgetDetails,
      retry: retryBudget,
    } = useMonthlyBudget(react, view, budgetScope, result.shipmentMonth, catalogMonth);
    const breakdown = react.useMemo(
      () => monthlyBudgetBreakdown(budgetDetails, budget),
      [budgetDetails, budget],
    );
    const shipmentClosed = isClosedBusinessMonth(result.shipmentMonth);
    const shipmentLabel = `${result.shipmentMonth} ${shipmentClosed ? '实际发货合计' : '预估发货'}`;
    const budgetColumns = [
      `${result.shipmentMonth} 销售月度预算（万元）`,
      `${result.shipmentMonth} 销售月度预算达成率`,
    ];
    const categoryBudget = (category) =>
      (category === null ? budget : breakdown.categories.get(category)) ?? null;
    const entryBudget = (entry) => {
      if (entry.kind === 'national') return budget ?? null;
      if (entry.kind === 'national-category') return categoryBudget(entry.category);
      if (entry.kind === 'national-group')
        return breakdown.groups.get(budgetGroupKey(entry.category, entry.group)) ?? null;
      if (entry.kind === 'national-sku') {
        const sku = breakdown.skus.get(entry.code);
        return sku?.category === entry.category && (sku?.group ?? '') === (entry.group ?? '')
          ? sku
          : null;
      }
      return undefined;
    };
    const budgetValues = (metric) => [
      metric?.budget == null ? null : metric.budget / 10000,
      metric?.rate == null ? null : `${(metric.rate * 100).toFixed(2)}%`,
    ];
    const budgetCells = (metric) =>
      budgetValues(metric).map((value, index) =>
        metric === undefined ? '' : value == null ? '—' : index === 0 ? formatBudget(value) : value,
      );
    const budgetExport = (metric) =>
      Object.fromEntries(
        budgetColumns.map((column, index) => [column, budgetValues(metric)[index]]),
      );
    const unclassified = [
      [breakdown.unclassified.budget, '预算'],
      [breakdown.unclassified.actual, '实绩'],
    ]
      .filter(([value]) => value)
      .map(([value, name]) => `${name}${formatBudget(value)}元`)
      .join('、');
    const budgetNotice = h(
      'div',
      { className: 'wf-note mps-budget-status' },
      h(
        'span',
        { role: 'status' },
        budget?.status === 'error'
          ? `${result.shipmentMonth} 预算读取失败，暂无法计算达成率。${budget.error}`
          : budget?.status !== 'ready'
            ? `${result.shipmentMonth} 预算读取中…`
            : budget.budget === null
              ? '预算缺失，达成率不可算。'
              : budget.budget === 0
                ? '预算为0，达成率不可算。'
                : budget.rate === null
                  ? '实绩缺失，达成率不可算。'
                  : null,
        budget?.issues && `${budget.issues}；当前达成率采用产销协同的全公司本币汇总金额。`,
        budgetDetails?.status === 'loading' && '读取预算明细中…',
        budgetDetails?.status === 'error' &&
          budgetDetails.error !== budget?.error &&
          `预算明细：${budgetDetails.error}`,
        budgetDetails?.rows?.length > 0 &&
          breakdown.categories.size === 0 &&
          `按 ${catalogMonth} 产品清单未能匹配任何大类，请核对当月清单和产品编码。`,
        unclassified && `未归类的${unclassified}计入全国合计。`,
      ),
      (budget?.status === 'error' || budgetDetails?.status === 'error') &&
        h('button', { onClick: retryBudget }, '重试销售预算'),
    );
    const [expanded, setExpanded] = useStepViewField(
      react,
      view,
      'ProcessedDemand.expanded',
      () => new Set(),
    );
    const [hierarchy, setHierarchy] = useStepViewField(
      react,
      view,
      'ProcessedDemand.hierarchy',
      'all',
    );
    const hierarchyId = react.useId();
    const [fixedQuantitiesOpen, setFixedQuantitiesOpen] = useStepViewField(
      react,
      view,
      'ProcessedDemand.fixedQuantitiesOpen',
      false,
    );
    const restoreTableScroll = react.useCallback(
      (element) => {
        if (element) {
          element.scrollLeft = view.get()['ProcessedDemand.scrollLeft'] ?? 0;
          element.scrollTop = view.get()['ProcessedDemand.scrollTop'] ?? 0;
        }
      },
      [view],
    );
    const [historyOpen, setHistoryOpen] = useStepViewField(
      react,
      view,
      'ProcessedDemand.historyOpen',
      false,
    );
    const quantities = draft.adjustments?.quantities ?? [];
    const fixedQuantities = quantities.filter((item) => item.kind === 'base-sku');
    const toggle = (key) => {
      setExpanded((previous) => {
        const next = new Set(previous);
        if (!next.has(key)) {
          next.add(key);
        } else next.delete(key);
        return next;
      });
    };
    const months = result.months;
    const categories = [
      ...new Set(
        rows
          .map((row) => row.category)
          .concat(
            Object.values(filters).some((value) => (Array.isArray(value) ? value.length : value))
              ? []
              : result.categoryRows.map((row) => row.category),
          ),
      ),
    ];
    const savedQuantities = new Map(quantities.map((item) => [quantityAdjustmentKey(item), item]));
    const saved = (entry) => savedQuantities.get(quantityAdjustmentKey(entry));
    const effective = (computed, entry) =>
      sum(
        [...computed.rows, ...(computed.referenceRows ?? [])].filter((row) =>
          matchesQuantityAdjustment(row, entry),
        ),
        'demand',
      );
    const fieldKey = quantityAdjustmentKey;
    const applyBatch = (entries, reason, imported = false) => {
      if (!entries.length) return;
      const remarks = new Map(
        entries
          .filter((entry) => entry.meta.kind === 'category-remark')
          .map((entry) => [entry.meta.category, entry.value]),
      );
      const shipments = entries.filter((entry) => entry.meta.kind === 'shipment');
      if (shipments.length && !shipmentSnapshot?.prepareForecast)
        throw Error('第二步同版预估发货尚未就绪。');
      const shipping = shipments.length
        ? shipmentSnapshot.prepareForecast(
            shipments
              .sort((a, b) => b.meta.keys.length - a.meta.keys.length)
              .map((entry) => ({
                keys: entry.meta.keys,
                value: entry.value,
                label: `第三步 ${entry.label} ${reason}`,
              })),
          )
        : null;
      const snapshot = shipping ? { ...shipmentSnapshot, rows: shipping.rows } : shipmentSnapshot;
      let adjustments = draft.adjustments;
      const quantities = entries
        .filter((entry) => !['shipment', 'category-remark'].includes(entry.meta.kind))
        .sort(
          (a, b) =>
            adjustmentDepth[a.meta.kind] +
            Number(Boolean(a.meta.base)) -
            (adjustmentDepth[b.meta.kind] + Number(Boolean(b.meta.base))),
        );
      const pendingKeys = new Set(quantities.map((entry) => quantityAdjustmentKey(entry.meta)));
      for (const item of draft.adjustments?.quantities ?? []) {
        if (
          item.kind === 'category-total' &&
          remarks.has(item.category) &&
          !pendingKeys.has(quantityAdjustmentKey(item))
        )
          quantities.push({ meta: item, value: item.quantity });
      }
      const changes = quantities.map((entry) => {
        const { editorRow: _editorRow, ...fields } = entry.meta;
        const input = {
          ...fields,
          quantity: entry.value,
          reason: entry.reason ?? reason,
          ...(fields.kind === 'category-total'
            ? {
                remark: remarks.has(fields.category)
                  ? remarks.get(fields.category)
                  : saved(fields)?.remark,
              }
            : {}),
        };
        return { input, undo: entry.value === null };
      });
      const historyStart = adjustments?.history?.length ?? 0;
      adjustments = changeAdjustments(adjustments, 'quantities', changes);
      const candidate = buildMpsWorkflow({ ...draft, adjustments }, relations, snapshot);
      const introduced = (candidate.adjustmentIssues ?? []).filter(
        (issue) => !(result.adjustmentIssues ?? []).includes(issue),
      );
      if (introduced.length) throw Error(introduced.join('；'));
      const candidateRows = [...candidate.rows, ...(candidate.referenceRows ?? [])];
      const adjustedLeaves = new Set(
        candidateRows
          .filter((row) => row.quantityAdjusted || row.delistedDemandAdjustment != null)
          .map((row) => quantityAdjustmentKey({ ...row, kind: 'base-sku' })),
      );
      for (const entry of quantities) {
        if (
          entry.value !== null &&
          !(entry.meta.kind === 'base-sku'
            ? adjustedLeaves.has(quantityAdjustmentKey(entry.meta))
            : candidateRows.some(
                (row) => matchesQuantityAdjustment(row, entry.meta) && row.quantityAdjusted,
              ))
        )
          throw Error('当前需求调整未生效，请核对月份、产品范围和拆分依据。');
      }
      const undos = new Map(
        quantities
          .filter((entry) => entry.value === null)
          .map((entry) => [quantityAdjustmentKey(entry.meta), entry.meta]),
      );
      if (undos.size)
        adjustments = {
          ...adjustments,
          history: adjustments.history.map((item, index) =>
            index >= historyStart && item.action === 'undo' && undos.has(item.key)
              ? { ...item, value: effective(candidate, undos.get(item.key)) }
              : item,
          ),
        };
      if (!mpsLocalDraftSchema.shape.adjustments.safeParse(adjustments).success)
        throw Error('修正及完整历史超出本地草稿可保存范围。请先导出核对，未应用本次修正。');
      const importedKeys = new Set(
        quantities.map((entry) =>
          JSON.stringify([entry.meta.month, entry.meta.base, entry.meta.code]),
        ),
      );
      const demandImports = imported
        ? [
            ...(draft.demandImports ?? []).filter(
              (row) => !importedKeys.has(JSON.stringify([row.month, row.base, row.code])),
            ),
            ...quantities
              .filter((entry) => months.slice(0, 3).includes(entry.meta.month))
              .map((entry) => ({
                month: entry.meta.month,
                base: entry.meta.base,
                code: entry.meta.code,
                category: entry.meta.category,
                group: entry.meta.group,
                quantity: entry.value,
                at: new Date().toISOString(),
              })),
          ]
        : draft.demandImports;
      if (
        demandImports &&
        !mpsLocalDraftSchema.shape.demandImports.safeParse(demandImports).success
      )
        throw Error('导入记录超出本地草稿可保存范围，未应用本次修正。');
      update({
        adjustments,
        ...(imported ? { demandImports } : {}),
        ...(shipping ? { shipment: shipping.state } : {}),
      });
    };
    react.useLayoutEffect(() => {
      batch.commit.current = applyBatch;
      return () => {
        if (batch.commit.current === applyBatch) batch.commit.current = null;
      };
    }, [batch.commit, applyBatch]);
    const readingQuantity = h('span', { className: 'dc-card-note' }, '读取中');
    const controls = (entry, systemValue, value) => {
      if (value == null && demandInputsReading) return readingQuantity;
      const fixed = saved(entry);
      const disabled =
        !months.includes(entry.month) ||
        (entry.kind !== 'base-sku' &&
          ((entry.kind !== 'national-sku' && Boolean(filters.search)) ||
            Boolean(filters.base && !entry.base)));
      return h(
        'div',
        { className: 'wf-quantity-cell' },
        h(Field, {
          batch,
          id: fieldKey(entry),
          label: `${label(entry)} 需求数量`,
          value,
          meta: { ...entry, systemValue: systemValue ?? null },
          disabled,
          format: number,
          editFormat: (value) => String(Math.round(value)),
          title: '留空恢复人工导入，无导入时恢复系统值',
        }),
        fixed && h('small', null, '已调整'),
      );
    };
    const nodeKey = (entry) =>
      JSON.stringify([entry.kind, entry.category, entry.group, entry.code, entry.base]);
    const productKey = (base, code) => JSON.stringify([base, code]);
    const indexed = react.useMemo(() => {
      const all = new Map();
      const children = new Map();
      const roots = new Map();
      const groupNames = new Map();
      for (const product of draft.products ?? []) {
        const key = JSON.stringify([product['大类'], product['物料组']]);
        if (!groupNames.has(key)) groupNames.set(key, new Set());
        if (product['物料组名称']) groupNames.get(key).add(product['物料组名称']);
      }
      const path = (row, scope) =>
        scope === 'national'
          ? [
              { kind: 'national' },
              { kind: 'national-category', category: row.category },
              { kind: 'national-group', category: row.category, group: row.group },
              { kind: 'national-sku', category: row.category, group: row.group, code: row.code },
            ]
          : [
              { kind: 'base', base: row.base },
              { kind: 'base-category', base: row.base, category: row.category },
              { kind: 'base-group', base: row.base, category: row.category, group: row.group },
              {
                kind: 'base-sku',
                category: row.category,
                group: row.group,
                code: row.code,
                base: row.base,
              },
            ];
      const scopes = hierarchy === 'all' ? ['national', 'base'] : [hierarchy];
      for (const scope of scopes) {
        const branches = new Map();
        for (const row of rows) {
          const identity = JSON.stringify([row.category, row.group, row.code, row.base]);
          let buckets = branches.get(identity);
          if (!buckets) {
            const entries = path(row, scope);
            const keys = entries.map(nodeKey);
            roots.set(keys[0], entries[0]);
            buckets = keys.map((key, index) => {
              if (!all.has(key)) all.set(key, []);
              if (index < keys.length - 1) {
                if (!children.has(key)) children.set(key, new Map());
                children.get(key).set(keys[index + 1], entries[index + 1]);
              }
              return all.get(key);
            });
            branches.set(identity, buckets);
          }
          for (const bucket of buckets) bucket.push(row);
        }
      }
      const shipment = new Map(
        (result.comparisonSources?.shipment ?? []).map((row) => [
          productKey(row['基地'], row['产品编码']),
          row,
        ]),
      );
      const forecasts = new Map();
      for (const row of result.comparisonSources?.forecast ?? []) {
        const key = JSON.stringify([row['月份'], row['基地'], row['产品编码']]);
        if (!forecasts.has(key)) forecasts.set(key, []);
        forecasts.get(key).push(row);
      }
      return { all, children, roots, groupNames, shipment, forecasts };
    }, [result, rows, draft.products, hierarchy]);
    const sourceSummary = (source) => {
      const values = source.map((value) => (value == null || value === '' ? null : Number(value)));
      const available = values.filter((value) => value != null);
      return {
        quantity:
          values.length && available.length === values.length
            ? available.reduce((total, value) => total + value, 0)
            : null,
        knownQuantity: available.length
          ? available.reduce((total, value) => total + value, 0)
          : null,
        missing: values.length - available.length,
      };
    };
    const sourceStatus = (value) =>
      [
        value.quantity == null && value.knownQuantity != null ? '已知小计' : '',
        value.missing > 0 ? `${value.missing}项待补` : '',
      ]
        .filter(Boolean)
        .join(' · ');
    const sourceCell = (value, reading) => {
      if (value.quantity == null && reading) return readingQuantity;
      return h(
        'div',
        { className: 'wf-source-value' },
        value.quantity == null && value.knownQuantity == null
          ? h(
              'span',
              { className: 'dc-demand-missing', title: sourceStatus(value) },
              value.missing ? '待补' : '—',
            )
          : number(value.quantity ?? value.knownQuantity),
        (value.quantity != null || value.knownQuantity != null) &&
          sourceStatus(value) &&
          h('small', null, sourceStatus(value)),
      );
    };
    const demandCell = (selected, metric) =>
      sourceCell(sourceSummary(selected.map((row) => row[metric])), demandInputsReading);
    const prediction = (selected) => {
      const imported = selected.filter((row) => row.importedDemand != null);
      const comparable = imported.filter((row) => row.systemDemand != null);
      return {
        imported: imported.length
          ? imported.reduce((total, row) => total + row.importedDemand, 0)
          : null,
        deviation: comparable.length
          ? comparable.reduce((total, row) => total + row.importedDemand - row.systemDemand, 0)
          : null,
        coverage:
          imported.length && imported.length < selected.length
            ? `${imported.length}/${selected.length}项已导入`
            : '',
      };
    };
    const importedCell = (selected) => {
      const values = prediction(selected);
      return h(
        'div',
        { className: 'wf-source-value' },
        values.imported == null ? '' : number(values.imported),
        values.coverage && h('small', null, values.coverage),
      );
    };
    const deviationCell = (selected) => {
      const value = prediction(selected).deviation;
      return value == null ? '' : `${value > 0 ? '+' : ''}${number(value)}`;
    };
    const predictionColumns = (month, index) => [
      `M+${index + 1} ${month} 人工导入`,
      `M+${index + 1} ${month} 预测偏差`,
      `M+${index + 1} ${month} 最终预测（可调整）`,
    ];
    const summaryColumns = [
      '大类',
      ...budgetColumns,
      shipmentLabel,
      `M+1 ${months[0]} 销售提报总量`,
      ...months
        .slice(0, 2)
        .flatMap((month, index) => [
          `M+${index + 1} ${month} 模型预测`,
          `M+${index + 1} ${month} 有效需求`,
          ...predictionColumns(month, index),
        ]),
      `M+3 ${months[2]} 需求`,
      ...predictionColumns(months[2], 2),
      `M+4 ${result.months[3]} 库存参考`,
      '调整备注',
    ];
    const firstMonthByCategory = react.useMemo(
      () =>
        Map.groupBy(
          result.rows.filter((row) => row.month === months[0]),
          (row) => row.category,
        ),
      [result.rows, months[0]],
    );
    const categorySummaries = categories.map((category) => ({
      category,
      compare: result.categoryComparisons?.find((row) => row.category === category),
      report: sourceSummary(
        (firstMonthByCategory.get(category) ?? []).map((row) => row.reportQuantity),
      ),
    }));
    const combineComparisons = (values) => {
      const summary = sourceSummary(values.map((value) => value?.quantity));
      return {
        quantity: summary.quantity,
        knownQuantity: sourceSummary(values.map((value) => value?.knownQuantity ?? value?.quantity))
          .knownQuantity,
      };
    };
    categorySummaries.unshift({
      category: null,
      compare: {
        shipment: combineComparisons(categorySummaries.map((row) => row.compare?.shipment)),
        forecast: Object.fromEntries(
          months.map((month) => [
            month,
            combineComparisons(categorySummaries.map((row) => row.compare?.forecast[month])),
          ]),
        ),
      },
      report: {
        ...sourceSummary(categorySummaries.map((row) => row.report.quantity)),
        knownQuantity: sourceSummary(categorySummaries.map((row) => row.report.knownQuantity))
          .knownQuantity,
        missing: categorySummaries.reduce((total, row) => total + row.report.missing, 0),
      },
    });
    const selectedMonthRows = (category, month) =>
      rows.filter((row) => (category === null || row.category === category) && row.month === month);
    const confirmedDemand = (category, month, selected) => {
      if (filters.base || filters.search || filters.onlyMissing)
        return sourceSummary(selected.map((row) => row.systemDemand));
      const matching = result.categoryComputation.rows.filter(
        (row) =>
          row.month === month &&
          (category === null ? categories.includes(row.category) : row.category === category),
      );
      return sourceSummary(matching.map((row) => row.quantity));
    };
    const summaryRows = categorySummaries.map(({ category, compare, report }) => {
      const demand = (month) => {
        const selected = selectedMonthRows(category, month);
        if (category === null) return demandCell(selected, 'demand');
        return controls(
          { kind: 'category-total', category, month, editorRow: `summary:${category}` },
          sum(selected, 'systemDemand'),
          sum(selected, 'demand'),
        );
      };
      return [
        category ?? '全国',
        ...budgetCells(categoryBudget(category)),
        comparison(compare?.shipment),
        sourceCell(report, planQuantityReading),
        ...months.slice(0, 3).flatMap((month, index) => {
          const selected = selectedMonthRows(category, month);
          const quantity = forecastQuantity(compare?.forecast[month]);
          return [
            ...(index < 2 ? [quantity === null ? '' : number(quantity)] : []),
            sourceCell(confirmedDemand(category, month, selected), demandInputsReading),
            importedCell(selected),
            deviationCell(selected),
            demand(month),
          ];
        }),
        demand(result.months[3]),
        category === null
          ? ''
          : h(Field, {
              batch,
              id: `category-remark:${category}`,
              label: `${category} 调整备注`,
              value:
                [...quantities]
                  .reverse()
                  .find((item) => item.kind === 'category-total' && item.category === category)
                  ?.remark ?? '',
              meta: { kind: 'category-remark', category },
              textual: true,
              placeholder: '未填写',
            }),
      ];
    });
    const forecastReference = (value) => {
      const quantity = forecastQuantity(value);
      return quantity === null
        ? null
        : h(
            'div',
            { className: 'wf-demand-reference' },
            h('span', null, '模型预测'),
            h('div', { className: 'wf-source-value' }, number(quantity)),
          );
    };
    const nodeData = (entry) => {
      const full = entry ? (indexed.all.get(nodeKey(entry)) ?? []) : rows;
      const current = full.filter((row) => row.month === months[0]);
      const identities = [
        ...new Map(
          [...full, ...current].map((row) => [productKey(row.base, row.code), row]),
        ).values(),
      ];
      const first = identities;
      const shipment = identities.map((row) =>
        indexed.shipment.get(productKey(row.base, row.code)),
      );
      return {
        full,
        first,
        identities,
        report: sourceSummary(first.map((row) => row.reportQuantity)),
        history: sourceSummary(first.map((row) => row.historyQuantity)),
        shipmentEffective: sourceSummary(shipment.map((row) => row?.fin ?? null)),
        forecasts: months.slice(0, 2).map((month) =>
          sourceSummary(
            full.some((row) => row.month === month)
              ? identities.map((row) => {
                  const values = indexed.forecasts.get(JSON.stringify([month, row.base, row.code]));
                  return values?.length === 1 ? values[0]['数量'] : null;
                })
              : [],
          ),
        ),
      };
    };
    const nodeName = (entry) => {
      if (entry.kind === 'national') return '全国';
      if (entry.kind === 'base') return `基地 · ${entry.base || '基地缺失'}`;
      if (entry.kind === 'base-category' || entry.kind === 'national-category')
        return `大类 · ${entry.category}`;
      if (entry.kind === 'base-group' || entry.kind === 'national-group') {
        const names = indexed.groupNames.get(JSON.stringify([entry.category, entry.group]));
        return `物料组 · ${[entry.group || '物料组缺失', names?.size === 1 ? [...names][0] : ''].filter(Boolean).join(' ')}`;
      }
      return `SKU · ${entry.code} ${productName(entry)}`;
    };
    const detailColumns = [
      hierarchy === 'national'
        ? '全国 / 大类 / 物料组 / SKU'
        : hierarchy === 'base'
          ? '基地 / 大类 / 物料组 / SKU'
          : '全国 / 基地 / 大类 / 物料组 / SKU',
      ...budgetColumns,
      `${shipmentLabel}${shipmentClosed ? '' : '（可调整）'}`,
      `M+1 ${months[0]} 计划提报`,
      ...months
        .slice(0, 3)
        .flatMap((month, index) => [
          `M+${index + 1} ${month} 需求`,
          ...predictionColumns(month, index),
        ]),
      `M+4 ${months[3]} 库存参考（可调整）`,
    ];
    const isExpanded = (key) => Boolean(filters.search) || expanded.has(key);
    const orderedEntries = (showAll) => {
      const roots = [...indexed.roots.values()].sort(compareBusinessRows);
      const collect = (entries, depth = 0) =>
        entries.sort(compareBusinessRows).flatMap((entry) => {
          const key = nodeKey(entry);
          return [
            { entry, depth },
            ...(showAll || isExpanded(key)
              ? collect([...(indexed.children.get(key)?.values() ?? [])], depth + 1)
              : []),
          ];
        });
      return [
        ...collect(roots.filter((entry) => !entry.base)),
        ...roots.filter((entry) => entry.base).flatMap((entry) => collect([entry])),
      ];
    };
    const detailRows = orderedEntries(false).map(({ entry, depth }) => {
      const key = nodeKey(entry);
      const data = nodeData(entry);
      const children = indexed.children.get(key)?.size;
      const name = nodeName(entry);
      const currentShipment =
        data.shipmentEffective.quantity ??
        (shipmentClosed ? data.shipmentEffective.knownQuantity : null);
      const processRow = data.first[0] ?? data.full[0];
      const rendered = h(
        'tr',
        { key, className: `wf-demand-row wf-demand-level-${depth}` },
        h(
          'th',
          { scope: 'row' },
          h(
            'div',
            { className: 'wf-demand-identity', style: { paddingInlineStart: depth * 16 } },
            children
              ? h(
                  'button',
                  {
                    className: 'wf-demand-toggle',
                    disabled: Boolean(filters.search),
                    'aria-label': ['base', 'national'].includes(entry.kind)
                      ? name
                      : `${entry.base || '全国'} ${name}`,
                    'aria-expanded': isExpanded(key),
                    onClick: () => toggle(key),
                  },
                  h(
                    'svg',
                    { viewBox: '0 0 12 12', width: 12, height: 12, 'aria-hidden': true },
                    h('path', {
                      d: isExpanded(key) ? 'M2 4 L6 8 L10 4' : 'M4 2 L8 6 L4 10',
                      fill: 'none',
                      stroke: 'currentColor',
                      strokeWidth: 1.5,
                    }),
                  ),
                  h('span', null, name),
                )
              : h(
                  'span',
                  { className: 'wf-demand-leaf' },
                  h(createTablePresentation(react).Tag, { row: entry, participants: data.full }),
                  h('span', null, name),
                ),
            entry.kind === 'base-sku' &&
              processRow &&
              h(
                'button',
                {
                  className: 'wf-demand-explain',
                  'aria-label': `运算过程 ${entry.base} ${entry.code} ${processRow.month}`,
                  onClick: () => onExplain(processRow, 'demand'),
                },
                '运算过程',
              ),
          ),
        ),
        ...budgetCells(entryBudget(entry)).map((value, index) =>
          h('td', { key: budgetColumns[index] }, value),
        ),
        h(
          'td',
          null,
          h(Field, {
            batch,
            id: `shipment:${key}`,
            label: `${label(entry)} 本月预估发货数量`,
            value: currentShipment,
            meta: {
              kind: 'shipment',
              keys: data.identities.map((row) => productKey(row.base, row.code)),
            },
            disabled:
              shipmentClosed ||
              !entry.base ||
              currentShipment == null ||
              !shipmentSnapshot?.prepareForecast,
            integer: true,
            min: null,
            format: number,
            editFormat: (value) => String(Math.round(value)),
            title:
              currentShipment == null ? sourceStatus(data.shipmentEffective) : '留空恢复系统值',
          }),
          currentShipment != null &&
            sourceStatus(data.shipmentEffective) &&
            h('small', { className: 'wf-source-status' }, sourceStatus(data.shipmentEffective)),
        ),
        h('td', null, sourceCell(data.report, planQuantityReading)),
        ...months.flatMap((month, index) => {
          const selected = data.full.filter((row) => row.month === month);
          const value = sum(selected, 'demand');
          const system = sum(selected, 'systemDemand');
          const editingKind =
            entry.kind === 'base-category'
              ? 'category-total'
              : ['base-group', 'national-group'].includes(entry.kind)
                ? 'group-total'
                : entry.kind === 'national-sku'
                  ? 'national-sku'
                  : entry.kind === 'base-sku'
                    ? 'base-sku'
                    : null;
          return [
            ...(index < 3
              ? [
                  h(
                    'td',
                    { key: `${month}-system` },
                    demandCell(selected, 'systemDemand'),
                    forecastReference(data.forecasts[index]),
                  ),
                  h('td', { key: `${month}-import` }, importedCell(selected)),
                  h('td', { key: `${month}-deviation` }, deviationCell(selected)),
                ]
              : []),
            h(
              'td',
              { key: month },
              editingKind
                ? controls({ ...entry, kind: editingKind, month, editorRow: key }, system, value)
                : demandCell(selected, 'demand'),
              index === 3 && forecastReference(data.forecasts[index]),
            ),
          ];
        }),
      );
      return rendered;
    });
    const scopeLabel = Object.values(filters).some((value) =>
      Array.isArray(value) ? value.length : value,
    )
      ? '当前范围合计'
      : '全国合计';
    const total = nodeData();
    detailRows.unshift(
      h(
        'tr',
        { key: 'scope-total', className: 'wf-demand-row wf-demand-total' },
        h('th', { scope: 'row' }, scopeLabel),
        ...budgetCells(scopeLabel === '全国合计' ? (budget ?? null) : undefined).map(
          (value, index) => h('td', { key: budgetColumns[index] }, value),
        ),
        h('td', null, sourceCell(total.shipmentEffective)),
        h('td', null, sourceCell(total.report, planQuantityReading)),
        ...months.flatMap((month, index) => {
          const selected = rows.filter((row) => row.month === month);
          return [
            ...(index < 3
              ? [
                  h(
                    'td',
                    { key: `${month}-system` },
                    demandCell(selected, 'systemDemand'),
                    forecastReference(total.forecasts[index]),
                  ),
                  h('td', { key: `${month}-import` }, importedCell(selected)),
                  h('td', { key: `${month}-deviation` }, deviationCell(selected)),
                ]
              : []),
            h('td', { key: month }, demandCell(selected, 'demand')),
          ];
        }),
      ),
    );
    const exportScope = () => {
      const missingRows = rows.flatMap((row) => {
        const metrics = [
          ['有效需求', row.demand, row.missing?.demand?.join('；') || '有效需求缺失'],
          ...(row.month === months[0]
            ? [
                [
                  '计划提报',
                  row.reportQuantity,
                  row.missing?.reportQuantity?.join('；') || '本期销售提报数量缺失',
                ],
                [
                  '上一财年发货',
                  row.historyQuantity,
                  row.missing?.historyQuantity?.join('；') || '上一财年发货缺失',
                ],
              ]
            : []),
          ...(months.slice(0, 2).includes(row.month)
            ? [
                [
                  '模型预测',
                  (() => {
                    const values = indexed.forecasts.get(
                      JSON.stringify([row.month, row.base, row.code]),
                    );
                    return values?.length === 1 ? values[0]['数量'] : null;
                  })(),
                  '模型预测缺失、读取未就绪或同键重复',
                ],
              ]
            : []),
        ];
        return metrics
          .filter(([, value]) => value == null)
          .map(([metric, , reason]) => ({
            基地: row.base,
            产品编码: row.code,
            产品名称: row.name || productName(row),
            大类: row.category,
            月份: row.month,
            缺项指标: metric,
            原因: reason,
          }));
      });
      const festival = result.categoryComputation?.festival;
      const columns = [
        '评估版本',
        '评估月份',
        ...budgetColumns,
        shipmentLabel,
        '粒度',
        '月份',
        ...(festival ? ['推算口径'] : []),
        '基地',
        '产品编码',
        '产品名称',
        '大类',
        '物料组',
        '计划提报已知小计',
        '计划提报待补数',
        '模型预测已知小计',
        '模型预测待补数',
        '有效需求数量',
        '有效需求已知小计',
        '有效需求待补数',
        '缺项指标',
        '原因',
        ...historyColumns.filter((column) => column !== '原因'),
        '系统需求数量',
        '人工导入',
        '导入覆盖',
        '预测偏差',
        '最终预测',
        '人工修正状态',
        '调整原因',
        '原始历史数量',
      ];
      const context = { 评估版本: draft.name, 评估月份: draft.month };
      const leaf = (row) => ({
        ...context,
        [shipmentLabel]: indexed.shipment.get(productKey(row.base, row.code))?.fin ?? null,
        月份: row.month,
        推算口径: demandBasisLabel(festival, row.month, row.category),
        基地: row.base,
        产品编码: row.code,
        大类: row.category,
        物料组: row.group,
        有效需求数量: row.demand,
        ...historyExportRows(
          [row],
          {},
          result.comparisonSources.historyPeriod,
          false,
          referenceName,
        )[0],
        产品名称: row.name || productName(row),
        粒度: '基地SKU',
        系统需求数量: row.systemDemand,
        人工导入: row.importedDemand,
        预测偏差:
          row.importedDemand == null || row.systemDemand == null
            ? null
            : row.importedDemand - row.systemDemand,
        最终预测: row.demand,
        人工修正状态: row.quantityAdjusted ? '有效人工修正' : '系统值',
        调整原因: row.quantityAdjusted
          ? quantities.findLast((item) => matchesQuantityAdjustment(row, item))?.reason
          : undefined,
      });
      downloadCsv(`${draft.month}-当前范围需求.csv`, columns, [
        ...months
          .filter((month) => !filters.month || filters.month === month)
          .map((month) => {
            const selected = rows.filter((row) => row.month === month);
            const demand = sourceSummary(selected.map((row) => row.demand));
            const index = months.indexOf(month);
            const model = index < 2 ? total.forecasts[index] : null;
            return {
              ...context,
              粒度: scopeLabel,
              ...budgetExport(scopeLabel === '全国合计' ? budget : undefined),
              [shipmentLabel]:
                total.shipmentEffective.quantity ?? total.shipmentEffective.knownQuantity,
              月份: month,
              推算口径: demandBasisLabel(festival, month),
              计算用历史数量: total.history.quantity,
              历史期间: `${result.comparisonSources.historyPeriod.start}至${result.comparisonSources.historyPeriod.end}`,
              ...(index === 0
                ? {
                    计划提报已知小计: total.report.knownQuantity,
                    计划提报待补数: total.report.missing,
                  }
                : {}),
              模型预测已知小计: model?.knownQuantity,
              模型预测待补数: model?.missing,
              系统需求数量: sum(selected, 'systemDemand'),
              人工导入: prediction(selected).imported,
              导入覆盖: prediction(selected).coverage,
              预测偏差: prediction(selected).deviation,
              最终预测: demand.quantity ?? demand.knownQuantity,
              有效需求数量: demand.quantity,
              有效需求已知小计: demand.knownQuantity,
              有效需求待补数: demand.missing,
            };
          }),
        ...orderedEntries(true).flatMap(({ entry }) => {
          const data = nodeData(entry);
          if (entry.kind === 'base-sku') return data.full.map(leaf);
          const level =
            entry.kind === 'national'
              ? '全国汇总'
              : entry.kind === 'base'
                ? '基地汇总'
                : entry.kind.endsWith('category')
                  ? '大类汇总'
                  : entry.kind.endsWith('group')
                    ? '物料组汇总'
                    : '全国SKU汇总';
          return months
            .filter((month) => !filters.month || filters.month === month)
            .map((month) => {
              const selected = data.full.filter((row) => row.month === month);
              const demand = sourceSummary(selected.map((row) => row.demand));
              return {
                ...context,
                粒度: level,
                月份: month,
                推算口径: demandBasisLabel(festival, month, entry.category),
                基地: entry.base || '全国',
                大类: entry.category,
                物料组: entry.group,
                产品编码: entry.code,
                产品名称: entry.code ? productName(entry) : undefined,
                ...budgetExport(entryBudget(entry)),
                [shipmentLabel]:
                  data.shipmentEffective.quantity ?? data.shipmentEffective.knownQuantity,
                计算用历史数量: data.history.quantity,
                历史期间: `${result.comparisonSources.historyPeriod.start}至${result.comparisonSources.historyPeriod.end}`,
                系统需求数量: sum(selected, 'systemDemand'),
                人工导入: prediction(selected).imported,
                导入覆盖: prediction(selected).coverage,
                预测偏差: prediction(selected).deviation,
                最终预测: demand.quantity ?? demand.knownQuantity,
                有效需求数量: demand.quantity,
                有效需求已知小计: demand.knownQuantity,
                有效需求待补数: demand.missing,
              };
            });
        }),
        ...historyExportRows(
          rows,
          context,
          result.comparisonSources.historyPeriod,
          true,
          referenceName,
        ),
        ...missingRows.map((row) => ({ ...context, 粒度: '缺项报告', ...row })),
      ]);
    };
    const detailTable = h(
      'div',
      {
        className: 'dc-table-scroll wf-table-scroll wf-processed-scroll',
        tabIndex: 0,
        role: 'region',
        'aria-label': '加工后的需求横向滚动区',
        ref: restoreTableScroll,
        onScroll: (event) =>
          view.update({
            'ProcessedDemand.scrollLeft': event.currentTarget.scrollLeft,
            'ProcessedDemand.scrollTop': event.currentTarget.scrollTop,
          }),
      },
      h(
        'table',
        {
          className: 'wf-processed-table',
          'aria-label': '加工后的需求明细',
          style: { '--wf-demand-metric-columns': detailColumns.length - 1 },
        },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            detailColumns.map((column) =>
              h('th', { key: column, scope: 'col' }, periodHeader(column)),
            ),
          ),
        ),
        h('tbody', null, detailRows),
      ),
    );
    const exportSummary = () => {
      const columns = [
        '评估版本',
        ...summaryColumns,
        ...months.slice(0, 3).map((month) => month + ' 大类未分配需求'),
        '本月预估发货完整性',
        'M+1销售提报完整性',
        'M+1模型完整性',
        'M+2模型完整性',
        ...months.slice(0, 3).map((month, index) => `M+${index + 1} ${month} 导入覆盖`),
      ];
      downloadCsv(
        `${draft.month}-大类需求总表.csv`,
        columns,
        categorySummaries.map(({ category, compare, report }) => {
          const values = [
            category ?? '全国',
            ...budgetValues(categoryBudget(category)),
            compare?.shipment.quantity ?? compare?.shipment.knownQuantity,
            report.quantity ?? report.knownQuantity,
            ...months.slice(0, 3).flatMap((month, index) => {
              const selected = selectedMonthRows(category, month);
              const confirmed = confirmedDemand(category, month, selected);
              return [
                ...(index < 2 ? [forecastQuantity(compare?.forecast[month])] : []),
                confirmed.quantity ?? confirmed.knownQuantity,
                prediction(selected).imported,
                prediction(selected).deviation,
                sum(selected, 'demand'),
              ];
            }),
            sum(selectedMonthRows(category, result.months[3]), 'demand'),
            [...quantities]
              .reverse()
              .find((item) => item.kind === 'category-total' && item.category === category)
              ?.remark ?? '',
          ];
          return {
            评估版本: draft.name,
            ...Object.fromEntries(
              months
                .slice(0, 3)
                .map((month, index) => [
                  `M+${index + 1} ${month} 导入覆盖`,
                  prediction(selectedMonthRows(category, month)).coverage,
                ]),
            ),
            ...Object.fromEntries(
              months.slice(0, 3).map((month) => [
                month + ' 大类未分配需求',
                filters.base || filters.search || filters.onlyMissing
                  ? null
                  : sum(
                      result.categoryRows.filter(
                        (row) =>
                          row.month === month &&
                          (category === null
                            ? categories.includes(row.category)
                            : row.category === category),
                      ),
                      'unallocatedQuantity',
                    ),
              ]),
            ),
            本月预估发货完整性:
              compare?.shipment.quantity != null
                ? '完整'
                : compare?.shipment.knownQuantity != null
                  ? '已知小计'
                  : '缺项',
            'M+1销售提报完整性': report.quantity != null ? '完整' : sourceStatus(report) || '缺项',
            'M+1模型完整性':
              compare?.forecast[months[0]]?.quantity != null ? '完整' : '缺项或已知小计',
            'M+2模型完整性':
              compare?.forecast[months[1]]?.quantity != null ? '完整' : '缺项或已知小计',
            ...Object.fromEntries(summaryColumns.map((column, index) => [column, values[index]])),
          };
        }),
      );
    };
    return h(
      react.Fragment,
      null,
      card(
        '大类需求总表',
        h(
          react.Fragment,
          null,
          budgetNotice,
          result.categoryRows.some(
            (row) => categories.includes(row.category) && row.unallocatedQuantity > 1e-8,
          ) &&
            h(
              'p',
              { className: 'wf-note' },
              '大类有效需求来自需求确认。部分需求尚未分配到单品，未分配量不参与排产，详见有效需求计算核对。',
            ),
          table('大类需求总表', summaryColumns.map(periodHeader), summaryRows),
        ),
        h(
          'div',
          { className: 'wf-card-actions' },
          h('span', { className: 'dc-card-note' }, '需求数量单位：件；预算金额单位：万元'),
          h('button', { className: 'mps-download', onClick: exportSummary }, '下载大类需求总表'),
        ),
        h(
          CalculationHelp,
          { title: '预算口径与来源', label: '预算口径与来源', icon: true },
          h(
            'p',
            null,
            `${result.shipmentMonth}销售月度预算采用产销协同的全公司本币汇总金额，达成率为对应范围的未税实绩除以预算。全国树按 ${catalogMonth} 产品清单的大类、物料组和SKU展示。`,
          ),
        ),
      ),
      h(DemandDiagnostics, { view, draft, result, rows, filters, table }),
      h(Evidence, { view, draft, result: result.categoryComputation, rows, filters, table }),
      card(
        '加工后的需求',
        h(
          react.Fragment,
          null,
          detailTable,
          !rows.length && h('p', { className: 'wf-note' }, '暂无匹配的基地 SKU'),
        ),
        h(
          'div',
          { className: 'wf-card-actions' },
          h(
            'span',
            { className: 'dc-card-note' },
            `${new Set(rows.map((row) => row.code)).size}个单品 · ${new Set(rows.map((row) => row.base)).size}个基地 · 需求数量单位：件；预算金额单位：万元`,
          ),
          h('label', { htmlFor: hierarchyId }, '需求层级视角'),
          h(
            'select',
            {
              id: hierarchyId,
              value: hierarchy,
              onChange: (event) => setHierarchy(event.target.value),
            },
            h('option', { value: 'base' }, '按基地查看'),
            h('option', { value: 'national' }, '全国汇总查看'),
            h('option', { value: 'all' }, '全国和基地'),
          ),
          h(DemandAdjustmentUpload, { draft, result, batch, table, apply: applyBatch }),
          h(
            'button',
            { className: 'mps-download', onClick: exportScope, disabled: demandInputsReading },
            demandInputsReading ? '正在准备需求数据' : '下载当前范围需求',
          ),
        ),
      ),
      (draft.adjustments?.history?.length ?? 0) > 0 &&
        h(
          'details',
          {
            className: 'wf-disclosure mps-report-details',
            open: historyOpen,
            onToggle: (event) => {
              if (event.target === event.currentTarget) setHistoryOpen(event.currentTarget.open);
            },
          },
          h('summary', null, `需求调整记录（${draft.adjustments.history.length}条）`),
          historyOpen &&
            h(
              'section',
              { 'aria-label': '需求调整记录' },
              table(
                '需求调整记录',
                ['对象', '操作', '数量', '原因', '备注', '时间'],
                [...draft.adjustments.history].reverse().map((item) => {
                  let identity = item.key;
                  if (item.kind === 'quantities') {
                    try {
                      const [month, category, group, , code, base] = JSON.parse(item.key);
                      identity = label({
                        month,
                        category,
                        group,
                        code,
                        base,
                        name: productName({ code, base }),
                      });
                    } catch {}
                  }
                  return [
                    identity,
                    { set: '调整', undo: '撤销', archive: '归档' }[item.action],
                    number(item.value),
                    item.reason,
                    item.remark ?? '',
                    item.at,
                  ];
                }),
              ),
            ),
        ),
      h(UpperAdjustmentConflicts, { draft, update }),
      h(AmountReconciliation, { draft, result, rows, filters, card, table }),
      fixedQuantities.length > 0 &&
        h(
          'details',
          {
            className: 'wf-disclosure mps-report-details',
            open: fixedQuantitiesOpen,
            onToggle: (event) => {
              if (event.target === event.currentTarget)
                setFixedQuantitiesOpen(event.currentTarget.open);
            },
          },
          h('summary', null, '当前固定数量'),
          fixedQuantitiesOpen &&
            table(
              '当前固定数量',
              ['对象', '固定数量', '原因', '时间', '操作'],
              fixedQuantities.map((item) => [
                label({ ...item, name: productName(item) }),
                number(item.quantity),
                item.reason,
                item.at,
                h(
                  'button',
                  {
                    'aria-label': `撤销固定数量 ${label(item)}`,
                    disabled: !batch.active,
                    onClick: () =>
                      batch.stage(fieldKey(item), {
                        label: label(item),
                        text: '',
                        meta: item,
                        min: 0,
                      }),
                  },
                  '撤销',
                ),
              ]),
            ),
        ),
    );
  };
}
