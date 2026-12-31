import {
  materialGroupNames,
  productCells,
  productColumns,
  productHeaders,
  productTree,
  productWidth,
} from './product-hierarchy.js';
import { displayMonth } from './month-display.js';
import { downloadWorkbook } from './workbook.js';
import {
  businessBases,
  productColumn,
  compareBusinessRows,
  compareBusinessValues,
  createTablePresentation,
} from './table-presentation.js';
import {
  applyShipmentCoefficient,
  deriveShipmentCoefficient,
  deriveShipmentForecast as derive,
  shipmentCoefficientPeriods,
} from './shipment-forecast.js';
import { matchesCategories } from './category-filter.js';
import { createCalculationHelp } from './calculation-help.js';
import {
  createSourceProductMatcher,
  sourceDimensions,
  sourceProductMappings,
  createProductScopeMatcher,
} from './source-projections.js';
import { prototypeShipments } from './prototype-shipments.js';
import {
  readLatestShipmentDate,
  readShipmentCoefficientFacts,
  readShipmentInputs,
} from './facts.js';
import { hasMpsSource } from './master-data.js';
import { readFailureText } from './mps-read.js';
import { createBatchEdit, previewBatch } from './batch-edit.js';
import { createReportPage } from './report-page.js';
import { mpsBusinessDate } from './business-date.js';
import { canonicalBaseName } from './relations.js';
const emptyRows = [];
const calculationShipmentPriority = 4;
const shipmentPlanSource = 'ai_db.agents_ads_scm_base_sku_daily_plan_detail_d';
const openingStockSource = shipmentPlanSource + '.stock_available_qty';
const shipmentSourceTables = `ai_db.agents_scm_stock_detail_d / ${shipmentPlanSource}`;
const noShipmentPlan = '该基地SKU当月截至统计日无日度计划，按0计算';
const bases = businessBases;
const shipmentColumnGroups = [
  [
    '库存与发货输入',
    [
      'open',
      'transferIn',
      'transferOut',
      'inbound',
      'monthOrder',
      'shipped',
      'prepped',
      'unprepped',
      'daily3',
      'average',
    ],
  ],
  ['系统预测', ['shipDays', 'prediction']],
  ['人工预测与采用值', ['manualPrediction', 'deviation', 'fin', 'remainingDaily']],
  ['当月结存', ['remaining', 'end']],
];
const fields = shipmentColumnGroups.flatMap(([, columns]) => columns);
const keyFields = ['shipped', 'fin', 'end'];
const shipmentBranch = (scope, category) => JSON.stringify([scope, category]);
const productGroup = ['产品信息', productColumns];
const fullColumnGroups = [productGroup, ...shipmentColumnGroups];
const compactColumnGroups = [
  ['关键数量', keyFields],
  productGroup,
  ...shipmentColumnGroups
    .map(([label, columns]) => [label, columns.filter((field) => !keyFields.includes(field))])
    .filter(([, columns]) => columns.length),
];
const names = [
  '月初 1 号库存',
  '调入计划',
  '调出计划',
  '本月生产入库',
  '月下单量',
  '本月已发货',
  '已备',
  '未备',
  '近三日日均发货',
  '近 30 天日均发货',
  '已备未备预估发运天数',
  '本月预测量',
  '人工预测',
  '预测偏差',
  '整月预估发货',
  '剩余日均发货',
  '剩余天数入库',
  '预计月末结存',
];
const inputFields = ['shipped', 'prepped', 'unprepped', 'daily3', 'open', 'inbound', 'remaining'];
const inputNames = {
  shipped: '本月已发货',
  prepped: '已备',
  unprepped: '未备',
  daily3: '近三天日均发货量',
  open: '月初库存',
  inbound: '本月生产入库',
  remaining: '剩余天数入库',
  average: '近30天日均发货',
};
const excludedPlanColumns = [
  ['monthOrder', '月下单量'],
  ['prepped', '已备'],
  ['unprepped', '未备'],
  ['average', '近30天日均发货'],
  ['transferIn', '调入计划'],
  ['transferOut', '调出计划'],
];
const excludedMetrics = [
  ['open', '期初可用库存', 2],
  ['inbound', '本月生产入库', 2],
  ['shipped', '本月已发货', 2],
  ...excludedPlanColumns,
];
const columns = [
  '月份',
  '基地',
  '产品编码',
  '产品名称',
  '大类',
  '系列',
  '物料组',
  ...inputFields.map((field) => inputNames[field]),
];
const forecastColumns = ['月份', '基地', '产品编码', '人工预测'];
const forecastKey = (row) => JSON.stringify([row.month, row.base, row.code]);
const deviationBand = (prediction, manual) => {
  if (prediction == null || manual == null) return '';
  if (prediction === 0) return 'zero';
  const difference = Math.abs(manual - prediction);
  return difference >= Math.abs(prediction) * 0.5
    ? 'red'
    : difference >= Math.abs(prediction) * 0.3
      ? 'yellow'
      : '';
};
const keyOf = (row) => JSON.stringify([row.base, row.code]);
const display = (value, field) =>
  value == null
    ? field === 'remainingDaily'
      ? '—'
      : '待定'
    : (Object.is(value, -0) ? 0 : value).toLocaleString('zh-CN', {
        maximumFractionDigits: [
          'average',
          'remainingDaily',
          'monthOrder',
          'manualPrediction',
          'deviation',
          'fin',
        ].includes(field)
          ? 4
          : 0,
      });
const knownSum = (rows, field) => {
  const known = rows.filter((row) => row[field] != null);
  return known.length ? finite(known.reduce((sum, row) => sum + row[field], 0)) : null;
};
const finite = (number) =>
  Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : null;
const displayFactor = (value) => value.toLocaleString('zh-CN', { maximumFractionDigits: 6 });

function shipmentQuantityByCategory(rows, matchProduct) {
  const totals = new Map();
  for (const row of rows) {
    const base = canonicalBaseName(row['基地']);
    if (!bases.includes(base)) continue;
    const { category } = matchProduct(row['产品编码'], base);
    if (!category) continue;
    const quantity = row['数量'];
    const total = totals.has(category) ? totals.get(category) : 0;
    totals.set(category, quantity === '' || total == null ? null : finite(total + quantity));
  }
  return totals;
}

function allocate(weights, target) {
  if (weights.some((value) => value == null)) throw Error('存在待定权重，无法重摊，请先补齐输入。');
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(target) || finite(total) == null)
    throw Error('调整值须为安全范围内的整数件数。');
  if (!total) {
    if (target) throw Error('当前有效量合计为0，非零目标的分摊口径待确认，未修改原值。');
    return weights.map(() => 0);
  }
  const raw = weights.map((weight) => (weight / total) * target);
  const values = raw.map(Math.trunc);
  if (values.some((value) => !Number.isSafeInteger(value)))
    throw Error('重摊结果超出安全范围，未修改原值。');
  const residual = Number(BigInt(target) - values.reduce((sum, value) => sum + BigInt(value), 0n));
  if (Math.abs(residual) > weights.length) throw Error('权重精度不足以可靠重摊，未修改原值。');
  const direction = Math.sign(residual);
  const order = raw
    .map((value, index) => ({ index, remainder: value - values[index] }))
    .sort(
      (left, right) => direction * (right.remainder - left.remainder) || left.index - right.index,
    );
  for (let index = 0; index < Math.abs(residual); index++) values[order[index].index] += direction;
  if (values.some((value) => !Number.isSafeInteger(value)))
    throw Error('重摊结果超出安全范围，未修改原值。');
  return values;
}
function shipmentMonthDays(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

function projectShipment(draft, cutoff, month, sourceKind, inputRows, coefficientFacts) {
  const passed = Number(cutoff.slice(8));
  const totalDays = shipmentMonthDays(month);
  const products = ['loading', 'failed'].includes(draft.productsRead?.status)
    ? emptyRows
    : (draft.products ?? emptyRows);
  const productMappings = sourceProductMappings(products, draft.productRaw);
  const namesByCode = Map.groupBy(productMappings, (row) => row['产品编码']);
  const inScope = createProductScopeMatcher(productMappings);
  const shipmentsWithoutStock = new Map();
  const sourceRows = inputRows.filter((row) => {
    if (sourceKind !== 'business' || row.sourceDays !== 0) return true;
    shipmentsWithoutStock.set(forecastKey(row), row);
    return false;
  });
  if (sourceKind === 'business') {
    const present = new Set(sourceRows.filter((row) => row.month === month).map(keyOf));
    for (const product of productMappings) {
      const base = canonicalBaseName(product['基地']);
      const code = product['产品编码'];
      const key = keyOf({ base, code });
      if (!bases.includes(base) || !code || present.has(key)) continue;
      present.add(key);
      const planRow = shipmentsWithoutStock.get(forecastKey({ month, base, code }));
      sourceRows.push({
        month,
        base,
        code,
        name: product['产品名称'],
        series: product['系列'],
        group: product['物料组'],
        shipped: planRow?.shipped === undefined ? 0 : planRow.shipped,
        prepped: planRow ? planRow.prepped : 0,
        unprepped: planRow ? planRow.unprepped : 0,
        daily3: 0,
        average: planRow ? planRow.average : 0,
        rawAverage: null,
        open: planRow ? planRow.open : 0,
        openingStockDate: planRow?.openingStockDate ?? null,
        inbound: planRow ? planRow.inbound : 0,
        remaining: planRow ? planRow.remaining : 0,
        monthOrder: planRow ? planRow.monthOrder : 0,
        monthOrderMissing: planRow?.monthOrderMissing ?? true,
        planConflicts: planRow?.planConflicts ?? 0,
        transferIn: planRow?.transferIn ?? 0,
        transferOut: planRow?.transferOut ?? 0,
        transferInDate: planRow?.transferInDate ?? null,
        transferOutDate: planRow?.transferOutDate ?? null,
        transferInSource: planRow?.transferInSource ?? noShipmentPlan,
        transferOutSource: planRow?.transferOutSource ?? noShipmentPlan,
        transferIssues: planRow?.transferIssues ?? [],
        sourceDays: 0,
        duplicateDays: 0,
        shipmentMissingAsZero: true,
      });
    }
  }
  const dimensions =
    sourceKind === 'business'
      ? new Map(
          sourceDimensions(
            sourceRows.map((row) => ({ 基地: row.base, 产品编码: row.code })),
            products,
          ).map((row) => [JSON.stringify([row['基地'], row['产品编码']]), row]),
        )
      : new Map();
  const periods = cutoff ? shipmentCoefficientPeriods(cutoff) : null;
  const coefficients = new Map();
  if (sourceKind === 'business' && coefficientFacts && !coefficientFacts.reason) {
    const matchProduct = createSourceProductMatcher(
      sourceProductMappings(products, draft.productRaw),
    );
    const elapsed = shipmentQuantityByCategory(coefficientFacts.elapsed, matchProduct);
    const remaining = shipmentQuantityByCategory(coefficientFacts.remaining, matchProduct);
    for (const category of new Set([...elapsed.keys(), ...remaining.keys()]))
      coefficients.set(
        category,
        deriveShipmentCoefficient(
          elapsed.get(category) ?? null,
          remaining.get(category) ?? null,
          periods,
        ),
      );
  }
  const defaultCoefficient = {
    factor: 1,
    elapsed: null,
    remaining: null,
    reason:
      periods?.reason ||
      (sourceKind !== 'business'
        ? '当前来源未同步 BI 发运量'
        : coefficientFacts?.reason || '大类缺少完整的上月 BI 区间发运量'),
  };
  const deriveRows = (currentState) => {
    return sourceRows
      .filter(
        (row) => row.month === month && bases.includes(row.base) && inScope(row.base, row.code),
      )
      .map((row) => {
        const dimension = dimensions.get(keyOf(row));
        const masterName = [
          ...new Set(
            (namesByCode.get(row.code) ?? [])
              .filter(
                (product) => !product['基地'] || canonicalBaseName(product['基地']) === row.base,
              )
              .map((product) => product['产品名称'])
              .filter(Boolean),
          ),
        ].join('；');
        const category = sourceKind === 'business' ? (dimension?.['大类'] ?? '') : row.category;
        const derived = applyShipmentCoefficient(
          derive(row, passed, totalDays),
          coefficients.get(category) ??
            (category ? defaultCoefficient : { ...defaultCoefficient, reason: '当前大类未匹配' }),
        );
        const adjustment = currentState.values?.[keyOf(row)];
        const remainingEdit = currentState.remaining?.[row.base];
        const remainingValue = remainingEdit?.values[keyOf(row)];
        const remaining = remainingValue ?? row.remaining;
        const manualPrediction = draft.shipment?.forecasts?.[forecastKey(row)] ?? null;
        const fin = adjustment ? adjustment.value : (manualPrediction ?? derived.prediction);
        const deviation =
          manualPrediction == null || derived.prediction == null
            ? null
            : finite(manualPrediction - derived.prediction);
        const transferIn = sourceKind === 'business' ? (row.transferIn ?? 0) : null;
        const transferOut = sourceKind === 'business' ? (row.transferOut ?? 0) : null;
        const open = row.open == null ? null : Math.max(0, row.open);
        const inputs = { ...row, remaining, transferIn, transferOut };
        const rawEnd = [open, fin, transferIn, transferOut].every((value) => value != null)
          ? finite(open + (row.inbound ?? 0) + (remaining ?? 0) + transferIn - transferOut - fin)
          : null;
        const end = rawEnd == null ? null : Math.max(0, rawEnd);
        const inventoryIssues = [
          ...(row.open < 0
            ? [
                {
                  metric: 'openingInventory',
                  rawValue: row.open,
                  calculationValue: 0,
                  reason: '原始月初库存为负，原因待核；计算用值归0',
                },
              ]
            : []),
          ...(rawEnd < 0
            ? [
                {
                  metric: 'projectedClosing',
                  rawValue: rawEnd,
                  calculationValue: 0,
                  reason: '库存收支预测为负，原因待核；计算用值归0，原始不足保留',
                },
              ]
            : []),
        ];
        return {
          ...derived,
          name: masterName || row.name,
          nameSource: masterName ? '产品主数据' : row.name ? '发货输入' : '',
          monthOrder: row.monthOrder ?? null,
          manualPrediction,
          deviation,
          deviationRate: derived.prediction
            ? deviation == null
              ? null
              : deviation / derived.prediction
            : null,
          deviationBand: deviationBand(derived.prediction, manualPrediction),
          rawOpen:
            sourceKind === 'business' && row.sourceDays === 0 && !row.openingStockDate
              ? null
              : row.open,
          open,
          rawEnd,
          inventoryIssues,
          ...(sourceKind === 'business'
            ? {
                category,
                group: dimension?.['物料组'] ?? '',
                groupName: dimension?.['物料组名称'] ?? '',
                dimensionIssue: dimension?.['缺项原因'] ?? '',
              }
            : {}),
          fin,
          remainingDaily:
            totalDays > passed && fin != null && row.shipped != null
              ? Math.max(0, fin - row.shipped) / (totalDays - passed)
              : null,
          remaining,
          inputRemaining: row.remaining,
          transferIn,
          transferOut,
          end,
          adjustment: adjustment ?? null,
          remainingSource: remainingValue == null ? null : remainingEdit.source,
          missingFields: [
            ...inputFields,
            'transferIn',
            'transferOut',
            ...(sourceKind === 'business' ? ['average'] : []),
          ].filter((field) => inputs[field] == null),
        };
      });
  };
  const excluded =
    sourceKind === 'business' && productMappings.length
      ? inputRows.filter(
          (row) => row.month === month && bases.includes(row.base) && !inScope(row.base, row.code),
        )
      : [];
  const excludedTotals = excluded.length
    ? excludedMetrics.map(([field, label, maximumFractionDigits = 4]) => {
        const total = excluded.every((row) => Number.isFinite(row[field]))
          ? knownSum(excluded, field)
          : null;
        const unit = field === 'average' ? '件/天' : '件';
        const value =
          total == null
            ? '待核'
            : `${total.toLocaleString('zh-CN', { maximumFractionDigits })} ${unit}`;
        return [field, `${label} ${value}`];
      })
    : [];
  return {
    deriveRows,
    coefficients,
    defaultCoefficient,
    coefficientPeriods: periods,
    excludedTotals,
    excluded,
  };
}

function needsDailyCheck(rows) {
  return rows.every((row) => row.rawAverage == null);
}

async function readShipmentBusiness(cutoff, signal, priority, onCoefficients) {
  const month = cutoff.slice(0, 7);
  const passed = Number(cutoff.slice(8));
  const totalDays = shipmentMonthDays(month);
  let coefficientsPending = true;
  const [result, coefficientFacts] = await Promise.all([
    readShipmentInputs(cutoff, signal, priority).then((result) => {
      if (coefficientsPending) onCoefficients();
      return result;
    }),
    readShipmentCoefficientFacts(shipmentCoefficientPeriods(cutoff), signal, priority).then(
      (facts) => {
        coefficientsPending = false;
        return facts;
      },
    ),
  ]);
  const rows = result.rows.filter((row) => row.base && row.code && bases.includes(row.base));
  if (needsDailyCheck(rows)) {
    const latest = await readLatestShipmentDate(cutoff, signal, priority);
    if (latest.date !== cutoff) {
      const hint = latest.date
        ? `最近可用日期为 ${latest.date}，请选择该日期后重新同步。`
        : `该取数区间没有库存日报记录（${month}-01 至 ${cutoff}），请等待日报更新。`;
      throw Error(`${cutoff} 暂无库存日报，无法计算当日指标。${hint}`);
    }
  }
  const omitted = result.rows.length - rows.length;
  const missingDimensions = rows.filter((row) => !row.name || !row.series || !row.group).length;
  const incompleteRows = rows.filter(
    (row) =>
      inputFields.some((field) => row[field] == null) ||
      row.planConflicts > 0 ||
      row.average == null ||
      row.transferIn == null ||
      row.transferOut == null ||
      derive(row, passed, totalDays).sourceDateIssue,
  ).length;
  const duplicateRows = rows.filter((row) => row.duplicateDays > 0).length;
  return {
    month,
    cutoff,
    rows,
    sourceRecords: result.rows,
    coefficientFacts,
    metadata: {
      ...result.metadata,
      openingStockSource,
      orderSnapshotSource: shipmentPlanSource,
      partial:
        result.metadata.partial ||
        Boolean(coefficientFacts.error) ||
        Boolean(!rows.length || omitted || missingDimensions || incompleteRows || duplicateRows),
      coefficientError: coefficientFacts.error,
      recentStatus: passed < 3 ? 'insufficient-days' : 'ok',
      omittedRows: omitted,
      missingDimensions,
      incompleteRows,
      duplicateRows,
    },
  };
}

function assignShipmentForecast(values, children, amount, label) {
  const weights = children.map((child) => child.fin);
  const allocated = allocate(weights, amount);
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  children.forEach((child, index) => {
    values[keyOf(child)] = {
      value: allocated[index],
      source: label,
      target: amount,
      previous: child.fin,
      weightTotal,
    };
  });
}

function applyShipmentForecastChanges(edits, changes, deriveRows) {
  const values = { ...edits.values };
  const next = { ...edits, values };
  for (const change of changes) {
    const selected = deriveRows(next).filter((row) => change.keys.includes(keyOf(row)));
    if (!selected.length) throw Error('当前对象无本月发货明细，未修改。');
    assignShipmentForecast(values, selected, change.value, change.label);
  }
  return next;
}

const missingShipmentInput = (row, field) =>
  field !== 'transferIn' &&
  field !== 'transferOut' &&
  (row.prediction != null || ['open', 'inbound', 'remaining'].includes(field));

export function createShipment(
  react,
  useMpsPart,
  { Button, Dialog, Upload, parseCsv, downloadCsv, monthOffset, createPortal },
) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  const { useBatchEdit, Actions, Field } = createBatchEdit(react, createPortal);
  const ReportPage = createReportPage(react);
  return function Shipment({
    draft,
    update,
    active,
    autoRead = false,
    autoReadCalculation = false,
    calculationRetry = 0,
    scopeGeneration,
    onSnapshot,
    refreshRef,
    calculationSnapshot,
    commitChanges,
    onEditingChange,
    adjustmentActionsTarget,
    controlsTarget,
    infoTarget,
    selectedCategories = [],
  }) {
    const appliedRetry = react.useRef(calculationRetry);
    const appliedBackgroundRetry = react.useRef(calculationRetry);
    const batch = useBatchEdit({
      scope: `${draft.id}:${draft.month}:${scopeGeneration.current}`,
      onEditingChange,
    });
    const today = mpsBusinessDate();
    const minCutoff = `${monthOffset(draft.month, -1)}-01`;
    const [evaluationYear, evaluationMonth] = draft.month.split('-').map(Number);
    const evaluationEnd = `${draft.month}-${new Date(Date.UTC(evaluationYear, evaluationMonth, 0)).getUTCDate()}`;
    const maxCutoff = today < evaluationEnd ? today : evaluationEnd;
    const hasCutoffRange = minCutoff <= maxCutoff;
    const state = draft.shipment ?? {};
    const calculationMonth = monthOffset(draft.month, -1);
    const calculationEnd = `${calculationMonth}-${new Date(Date.UTC(evaluationYear, evaluationMonth - 1, 0)).getUTCDate()}`;
    const cutoff = state.cutoff ?? state.business?.cutoff ?? '';
    const cutoffIssue =
      !cutoff && !hasCutoffRange ? `最早可选日期为 ${minCutoff}，该评估版本尚无可选截止日` : null;
    const month = (cutoff || (hasCutoffRange ? maxCutoff : minCutoff)).slice(0, 7);
    const passed = Number(cutoff.slice(8));
    const totalDays = shipmentMonthDays(month);
    const calculationThrough = calculationEnd < maxCutoff ? calculationEnd : maxCutoff;
    const demo =
      draft.productSource.startsWith('demo') &&
      state.rows == null &&
      !state.businessAttempted &&
      cutoff === '2026-09-22';
    const savedBusiness =
      state.business?.month === month && state.business?.cutoff === cutoff ? state.business : null;
    const needsRefresh = Boolean(
      savedBusiness &&
      (savedBusiness.metadata?.openingStockSource !== openingStockSource ||
        savedBusiness.metadata?.orderSnapshotSource !== shipmentPlanSource),
    );
    const business = needsRefresh ? null : savedBusiness;
    const activeSource = state.activeSource ?? (state.rows != null ? 'local-file' : 'business');
    const sourceRows =
      activeSource === 'local-file'
        ? (state.rows ?? emptyRows)
        : (business?.rows ?? (demo ? prototypeShipments : emptyRows));
    const sourceKind =
      activeSource === 'local-file' && state.rows != null
        ? 'local-file'
        : business && activeSource === 'business'
          ? 'business'
          : demo
            ? 'demo'
            : 'unread';
    const stateRef = react.useRef(state);
    stateRef.current = state;
    const snapshotCallback = react.useRef(onSnapshot);
    snapshotCallback.current = onSnapshot;
    const controller = react.useRef(null);
    const pendingShipment = react.useRef(null);
    const calculationController = react.useRef(null);
    const forecastRequest = react.useRef(0);
    const [automaticBasis, setAutomaticBasis] = react.useState(null);
    const [syncStatus, setSyncStatus] = react.useState('unread');
    const [expanded, setExpanded] = react.useState(() => new Map());
    const [deviationFilter, setDeviationFilter] = react.useState('all');
    const [skuSearch, setSkuSearch] = react.useState('');
    const [issuesOpen, setIssuesOpen] = react.useState(false);
    const [locatedSku, setLocatedSku] = react.useState(null);
    const issueReportRef = react.useRef(null);
    const shipmentTableRef = react.useRef(null);
    const [compact, setCompact] = react.useState(false);
    const visibleGroups = compact ? compactColumnGroups : fullColumnGroups;
    const groupName = react.useMemo(() => materialGroupNames(draft.products), [draft.products]);
    react.useLayoutEffect(() => {
      const container = shipmentTableRef.current;
      if (!active || !container) return;
      const updateLayout = () => setCompact(container.clientWidth <= 780);
      updateLayout();
      const observer = new ResizeObserver(updateLayout);
      observer.observe(container);
      return () => observer.disconnect();
    }, [active]);
    react.useLayoutEffect(() => {
      if (shipmentTableRef.current) shipmentTableRef.current.scrollLeft = 0;
    }, [compact]);
    react.useLayoutEffect(() => {
      if (!active || !locatedSku) return;
      const target = [...shipmentTableRef.current.querySelectorAll('tr[data-shipment-sku]')].find(
        (row) =>
          row.dataset.shipmentBase === locatedSku.base &&
          row.dataset.shipmentSku === locatedSku.code,
      );
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [active, locatedSku]);
    const [formula, setFormula] = react.useState(null);
    const [error, setError] = react.useState('');
    const [busy, setBusy] = react.useState(false);
    const [waitingForCoefficients, setWaitingForCoefficients] = react.useState(false);
    const [pendingCalculationRead, setPendingCalculationRead] = react.useState(null);
    const generation = react.useRef(0);
    react.useEffect(() => {
      generation.current++;
      setFormula(null);
      setError('');
      setExpanded(new Map());
      setDeviationFilter('all');
      setLocatedSku(null);
      setBusy(false);
      setSyncStatus('unread');
      return () => {
        generation.current++;
        controller.current?.abort();
      };
    }, [draft.id, draft.month, cutoff]);
    const coefficientFacts = business?.coefficientFacts;
    const {
      deriveRows,
      coefficients,
      defaultCoefficient,
      coefficientPeriods,
      excludedTotals,
      excluded,
    } = react.useMemo(
      () => projectShipment(draft, cutoff, month, sourceKind, sourceRows, coefficientFacts),
      [
        draft.products,
        draft.productsRead,
        draft.productRaw,
        draft.shipment?.forecasts,
        cutoff,
        month,
        sourceKind,
        sourceRows,
        coefficientFacts,
      ],
    );
    const aggregate = (children, who) => {
      const inputs = Object.fromEntries(
        inputFields.map((field) => [field, knownSum(children, field)]),
      );
      const forecastRows = children.filter((row) => row.prediction != null);
      const { prediction: _prediction, ...calculation } = derive(
        Object.fromEntries(
          [...inputFields, 'average'].map((field) => [field, knownSum(forecastRows, field)]),
        ),
        passed,
        totalDays,
      );
      const comparable = children.filter(
        (row) => row.prediction != null && row.manualPrediction != null,
      );
      const comparableSystem = knownSum(comparable, 'prediction');
      const deviation = knownSum(comparable, 'deviation');
      return {
        ...calculation,
        ...inputs,
        prediction: knownSum(children, 'prediction'),
        monthOrder: knownSum(children, 'monthOrder'),
        manualPrediction: knownSum(children, 'manualPrediction'),
        importedCount: children.filter((row) => row.manualPrediction != null).length,
        deviation,
        deviationBand: deviationBand(comparableSystem, knownSum(comparable, 'manualPrediction')),
        deviationRate: comparableSystem ? deviation / comparableSystem : null,
        average: knownSum(children, 'average'),
        transferIn: knownSum(children, 'transferIn'),
        transferOut: knownSum(children, 'transferOut'),
        who,
        fin: knownSum(children, 'fin'),
        remainingDaily:
          totalDays > passed && knownSum(children, 'fin') != null && inputs.shipped != null
            ? Math.max(0, knownSum(children, 'fin') - inputs.shipped) / (totalDays - passed)
            : null,
        end: knownSum(children, 'end'),
        calculation,
        missingCounts: Object.fromEntries(
          fields.map((field) => [field, children.filter((row) => row[field] == null).length]),
        ),
        children,
      };
    };
    const calculate = (currentState) => {
      const currentRows = deriveRows(currentState);
      return {
        rows: currentRows,
        groups: bases.map((base) =>
          aggregate(
            currentRows.filter((row) => row.base === base),
            base,
          ),
        ),
        national: aggregate(currentRows, '全国合计'),
      };
    };
    const changeState = (currentState, row, kind, target, who, currentGroups) => {
      if (target === null) {
        if (kind === 'remaining') {
          const remaining = { ...currentState.remaining };
          const keys = new Set(row.children.map(keyOf));
          const values = Object.fromEntries(
            Object.entries(remaining[who]?.values ?? {}).filter(([key]) => !keys.has(key)),
          );
          if (Object.keys(values).length) remaining[who] = { ...remaining[who], values };
          else delete remaining[who];
          return { ...currentState, remaining };
        }
        const values = { ...currentState.values };
        for (const child of row.children ?? [row]) delete values[keyOf(child)];
        return { ...currentState, values };
      }
      if (!Number.isSafeInteger(target)) throw Error('请输入安全范围内的整数件数。');
      if (kind === 'remaining') {
        if (target < 0) throw Error('剩余天数入库须大于或等于0。');
        const allocated = allocate(
          row.children.map((child) => child.inputRemaining),
          target,
        );
        return {
          ...currentState,
          remaining: {
            ...currentState.remaining,
            [who]: {
              values: {
                ...currentState.remaining?.[who]?.values,
                ...Object.fromEntries(
                  row.children.map((child, index) => [keyOf(child), allocated[index]]),
                ),
              },
              source: `${who}基地覆盖${target}件，按原剩余入库权重重摊并补偿舍入残差`,
            },
          },
        };
      }
      const values = { ...currentState.values };
      const assign = (children, amount, label) =>
        assignShipmentForecast(values, children, amount, label);
      if (who === '全国合计') {
        const present = currentGroups.filter((group) => group.children.length);
        if (!present.length) throw Error('当前月份无明细，无法重摊。');
        const amounts = allocate(
          present.map((group) => group.fin),
          target,
        );
        present.forEach((group, index) =>
          assign(
            group.children,
            amounts[index],
            `全国合计覆盖${target}件→${group.who}分配${amounts[index]}件，按当前有效量两级重摊并补偿舍入残差`,
          ),
        );
      } else if (row.children)
        assign(
          row.children,
          target,
          `${who}覆盖${target}件，按明细当前有效量重摊并补偿舍入残差，替换单品覆盖`,
        );
      else values[keyOf(row)] = { value: target, source: '单品人工覆盖', previous: row.fin };
      return { ...currentState, values };
    };
    const prepareBatch = (entries) => {
      if (!entries.length) return;
      let next = state;
      for (const entry of [...entries].sort((a, b) => a.meta.level - b.meta.level)) {
        const current = calculate(next);
        let row =
          entry.meta.level === 0
            ? current.national
            : entry.meta.level === 1
              ? current.groups.find((row) => row.who === entry.meta.who)
              : current.rows.find(
                  (row) => row.base === entry.meta.base && row.code === entry.meta.code,
                );
        if (row?.children && entry.meta.keys)
          row = aggregate(
            row.children.filter((child) => entry.meta.keys.includes(keyOf(child))),
            row.who,
          );
        if (!row) throw Error(`${entry.label} 已不在当前范围，请取消后重新调整。`);
        try {
          next = changeState(
            next,
            row,
            entry.meta.kind,
            entry.value,
            entry.meta.who,
            current.groups.map((group) =>
              entry.meta.keys
                ? aggregate(
                    group.children.filter((child) => entry.meta.keys.includes(keyOf(child))),
                    group.who,
                  )
                : group,
            ),
          );
        } catch (failure) {
          throw Error(`${entry.label}：${failure.message}`);
        }
      }
      return { shipment: next };
    };
    const preview = react.useMemo(
      () => previewBatch(batch.previewEntries, prepareBatch),
      [batch.previewEntries, deriveRows, state],
    );
    const applyBatch = (entries) => {
      if (entries.length) return commitChanges(prepareBatch(entries));
    };
    react.useLayoutEffect(() => {
      batch.commit.current = applyBatch;
      return () => {
        if (batch.commit.current === applyBatch) batch.commit.current = null;
      };
    }, [batch.commit, applyBatch]);
    const rows = react.useMemo(
      () => deriveRows(preview.shipment ?? state),
      [deriveRows, state.values, state.remaining, preview.shipment],
    );
    const categoryRows = rows.filter(
      (row) =>
        matchesCategories(row.category, selectedCategories) &&
        (deviationFilter === 'all' ||
          (deviationFilter === 'zero'
            ? row.prediction === 0
            : row.deviationBand === deviationFilter)),
    );
    const coefficientCategories = [
      ...new Set(categoryRows.map((row) => row.category).filter(Boolean)),
    ];
    const searchTerm = skuSearch.trim().toLocaleLowerCase();
    const tree = productTree(expanded, setExpanded, searchTerm);
    const matchesSku = (row) =>
      !searchTerm ||
      [row.code, row.name].some((value) => value?.toLocaleLowerCase().includes(searchTerm));
    const visibleRows = categoryRows.filter(matchesSku);
    const issueRows = visibleRows.filter(
      (row) =>
        row.dimensionIssue ||
        row.transferIssues?.length ||
        row.inventoryIssues.length ||
        row.prediction == null ||
        row.missingFields.some((field) => missingShipmentInput(row, field)),
    );
    const openIssueReport = () => {
      const report = issueReportRef.current;
      report.open = true;
      report.firstElementChild.focus({ preventScroll: true });
      report.firstElementChild.scrollIntoView({ block: 'nearest' });
    };
    const sourceName = sourceKind === 'business' ? shipmentSourceTables : '本地输入';
    const issueScopeColumns = ['评估版本', '评估月份', '统计基月', '截止日', '月份'];
    const issueColumns = [
      ...issueScopeColumns,
      '基地',
      '产品编码',
      '产品名称',
      '异常类别',
      '指标',
      '原始值',
      '计算用值',
      '实际处理',
      '来源',
      '原因',
    ];
    const issueDisplayColumns = [
      '产品编码',
      '产品名称',
      '基地',
      '异常类别',
      '指标',
      '计算用值',
      '实际处理',
      '原始值',
      '来源',
      '原因',
      ...issueScopeColumns,
    ];
    const stockIssues = (issuesOpen ? issueRows : emptyRows)
      .flatMap((row) => {
        const missing = row.missingFields.filter((field) => missingShipmentInput(row, field));
        const closingUsesMissingInbound =
          row.end != null && (missing.includes('inbound') || missing.includes('remaining'));
        return [
          ...(row.dimensionIssue
            ? [
                {
                  月份: month,
                  基地: row.base,
                  产品编码: row.code,
                  产品名称: row.name,
                  异常类别: '分类异常',
                  指标: '产品分类',
                  实际处理: '保留已有数量',
                  来源: '当前产品清单',
                  原因: row.dimensionIssue,
                },
              ]
            : []),
          ...(missing.length
            ? [
                {
                  月份: month,
                  基地: row.base,
                  产品编码: row.code,
                  产品名称: row.name,
                  异常类别: '输入缺项',
                  指标: missing.map((field) => names[fields.indexOf(field)]).join('、'),
                  计算用值: '待补',
                  实际处理: closingUsesMissingInbound
                    ? '未取得的入库量按0计算结存'
                    : '缺失输入保留待定',
                  来源:
                    sourceKind === 'business' &&
                    (missing.includes('inbound') || missing.includes('open'))
                      ? shipmentSourceTables
                      : sourceName,
                  原因: '未取得有效输入值',
                },
              ]
            : []),
          ...(row.transferIssues ?? []).map((plan) => ({
            月份: month,
            基地: row.base,
            产品编码: row.code,
            产品名称: row.name,
            异常类别: '调拨来源异常',
            指标: plan.label,
            计算用值: plan.value,
            实际处理: plan.date ? '取最近有效计划量' : '无有效计划量，按0计算结存',
            来源: shipmentPlanSource,
            原因: `当月有${plan.conflictingDays}天的同方向计划量冲突，已跳过。采用来源：${plan.source}`,
          })),
          ...row.inventoryIssues.map((issue) => ({
            月份: month,
            基地: row.base,
            产品编码: row.code,
            产品名称: row.name,
            异常类别: '负库存',
            指标: issue.metric === 'openingInventory' ? '月初库存' : '预测期末库存',
            原始值: issue.rawValue,
            计算用值: issue.calculationValue,
            实际处理: '逐SKU归0后承接汇总，原始值和不足保留',
            来源:
              sourceKind === 'business'
                ? issue.metric === 'openingInventory'
                  ? openingStockSource
                  : shipmentSourceTables + ' / 库存收支'
                : '本地输入 / 库存收支',
            原因: issue.reason,
          })),
          ...(row.planConflicts > 0
            ? [
                {
                  月份: month,
                  基地: row.base,
                  产品编码: row.code,
                  产品名称: row.name,
                  异常类别: '产销日计划快照冲突',
                  指标: ['monthOrder', 'prepped', 'unprepped', 'average']
                    .filter((field) => row[field] == null)
                    .map((field) => names[fields.indexOf(field)])
                    .join('、'),
                  原始值: '同日多值',
                  计算用值: '待核',
                  实际处理: '保留冲突，不用旧值或零值替代',
                  来源: '产销日计划',
                  原因: '同基地、SKU 最近有效日存在不同数量',
                },
              ]
            : []),
          ...(row.prediction == null
            ? [
                {
                  月份: month,
                  基地: row.base,
                  产品编码: row.code,
                  产品名称: row.name,
                  异常类别: '发货输入待补',
                  指标: '本月预估发货',
                  原始值: JSON.stringify({
                    shipped: row.shipped,
                    prepped: row.prepped,
                    unprepped: row.unprepped,
                    daily3: row.daily3,
                    average: row.average,
                    sourceDays: row.sourceDays,
                    duplicateDays: row.duplicateDays,
                  }),
                  计算用值: row.fin ?? '待补',
                  实际处理:
                    row.fin == null
                      ? '保留待补，未按无发货置0'
                      : '保留人工有效修正，系统预测依据仍待补',
                  来源: sourceName,
                  原因:
                    row.forecastIssue ||
                    `缺失或无效发货依据：${row.missingFields.map((field) => names[fields.indexOf(field)]).join('、') || '原因待核'}`,
                },
              ]
            : []),
        ];
      })
      .map((issue) => ({
        评估版本: draft.name,
        评估月份: draft.month,
        统计基月: month,
        截止日: cutoff,
        ...issue,
      }));
    const groups = bases.map((base) =>
      aggregate(
        categoryRows.filter((row) => row.base === base),
        base,
      ),
    );
    const national = aggregate(categoryRows, '全国合计');
    const updateState = (changes) => update({ shipment: { ...stateRef.current, ...changes } });
    const changeCutoff = (value, cutoffMetadata) => {
      generation.current++;
      controller.current?.abort();
      const byCutoff = { ...state.editsByCutoff };
      const saved = byCutoff[value] ?? {};
      delete byCutoff[value];
      const current = {
        ...state.sourceEdits,
        [activeSource]: { values: state.values, remaining: state.remaining },
      };
      if (
        cutoff &&
        Object.values(current).some(
          (edits) =>
            Object.keys(edits.values ?? {}).length || Object.keys(edits.remaining ?? {}).length,
        )
      )
        byCutoff[cutoff] = current;
      updateState({
        cutoff: value,
        ...(value.startsWith(calculationMonth) ? { calculationCutoff: value } : {}),
        cutoffMetadata,
        business: null,
        editsByCutoff: Object.keys(byCutoff).length ? byCutoff : undefined,
        sourceEdits: saved,
        values: saved[activeSource]?.values ?? {},
        remaining: saved[activeSource]?.remaining ?? {},
      });
      setFormula(null);
    };
    const publishCalculationRead = (
      status,
      { error: failure = null, waitingForCoefficients = false, requestId } = {},
    ) =>
      snapshotCallback.current?.({
        draftId: draft.id,
        month: draft.month,
        shipmentMonth: calculationMonth,
        cutoff: state.calculationCutoff ?? '',
        source: '产销日计划与库存日报统计基月读取',
        sourceKind: 'business',
        status,
        requestId,
        waitingForCoefficients,
        error: failure,
        rows: [],
      });
    const calculationCutoff = state.calculationCutoff?.startsWith(calculationMonth + '-')
      ? state.calculationCutoff
      : cutoff.startsWith(calculationMonth + '-')
        ? cutoff
        : '';
    const productInputsLoading =
      draft.productSource === 'business-unread' || draft.productsRead?.status === 'loading';
    const usableCalculationSnapshot =
      !productInputsLoading &&
      calculationSnapshot?.draftId === draft.id &&
      calculationSnapshot.month === draft.month &&
      calculationSnapshot.shipmentMonth === calculationMonth &&
      calculationSnapshot.cutoff === calculationCutoff &&
      ['business', 'local-file'].includes(calculationSnapshot.sourceKind) &&
      ['ok', 'partial', 'local-file'].includes(calculationSnapshot.status);
    const separateCalculation = month !== calculationMonth && activeSource === 'business';
    const autoReadDisplay =
      (autoRead && active) || (autoReadCalculation && month === calculationMonth);
    const canLoadCalculation =
      autoReadCalculation && separateCalculation && hasCutoffRange && hasMpsSource();
    react.useEffect(() => {
      const retry = appliedBackgroundRetry.current !== calculationRetry;
      appliedBackgroundRetry.current = calculationRetry;
      if (
        !canLoadCalculation ||
        (!retry && (usableCalculationSnapshot || automaticBasis?.cutoff === calculationCutoff))
      )
        return;
      const stop = new AbortController();
      const requestId = Symbol();
      calculationController.current = stop;
      const scope = scopeGeneration.current;
      const current = () => !stop.signal.aborted && scope === scopeGeneration.current;
      publishCalculationRead('loading', { requestId });
      const load = async () => {
        const date =
          calculationCutoff && calculationCutoff <= calculationThrough
            ? calculationCutoff
            : (
                await readLatestShipmentDate(
                  calculationThrough,
                  stop.signal,
                  calculationShipmentPriority,
                )
              ).date;
        if (!current()) return;
        if (!date) throw Error('统计基月暂无可用发货日期');
        const basis = await readShipmentBusiness(
          date,
          stop.signal,
          calculationShipmentPriority,
          () => {
            if (current())
              publishCalculationRead('loading', { requestId, waitingForCoefficients: true });
          },
        );
        if (!current()) return;
        setAutomaticBasis(basis);
        if (date !== stateRef.current.calculationCutoff) updateState({ calculationCutoff: date });
      };
      void load().catch((failure) => {
        if (current()) publishCalculationRead('failed', { error: readFailureText(failure) });
      });
      return () => {
        stop.abort();
        publishCalculationRead('cancelled', { requestId });
      };
    }, [
      canLoadCalculation,
      draft.id,
      draft.month,
      calculationThrough,
      calculationCutoff,
      calculationRetry,
    ]);
    const backgroundBasis =
      separateCalculation && automaticBasis?.cutoff === calculationCutoff ? automaticBasis : null;
    const basisProjection = react.useMemo(
      () =>
        backgroundBasis &&
        projectShipment(
          draft,
          calculationCutoff,
          calculationMonth,
          'business',
          backgroundBasis.rows,
          backgroundBasis.coefficientFacts,
        ),
      [
        draft.products,
        draft.productsRead,
        draft.productRaw,
        draft.shipment?.forecasts,
        calculationCutoff,
        calculationMonth,
        backgroundBasis,
      ],
    );
    const basisEdits = state.editsByCutoff?.[calculationCutoff]?.business;
    react.useEffect(() => {
      if (!backgroundBasis || batch.active) return;
      const { deriveRows } = basisProjection;
      snapshotCallback.current?.({
        draftId: draft.id,
        month: draft.month,
        shipmentMonth: calculationMonth,
        cutoff: calculationCutoff,
        source: `业务来源：${shipmentSourceTables}，${calculationMonth}-01 至 ${calculationCutoff}`,
        sourceKind: 'business',
        status: backgroundBasis.metadata.partial ? 'partial' : 'ok',
        error: backgroundBasis.metadata.coefficientError ?? null,
        sourceRows: backgroundBasis.rows,
        sourceRecords: backgroundBasis.sourceRecords,
        rows: deriveRows(basisEdits ?? {}),
        metadata: backgroundBasis.metadata,
        prepareForecast: (changes) => {
          const current = stateRef.current;
          const previous = current.editsByCutoff?.[calculationCutoff] ?? {};
          const edits = applyShipmentForecastChanges(previous.business ?? {}, changes, deriveRows);
          return {
            state: {
              ...current,
              editsByCutoff: {
                ...current.editsByCutoff,
                [calculationCutoff]: { ...previous, business: edits },
              },
            },
            rows: deriveRows(edits),
          };
        },
      });
    }, [
      draft.id,
      draft.month,
      calculationMonth,
      calculationCutoff,
      backgroundBasis,
      basisProjection,
      basisEdits,
      batch.active,
    ]);
    const readLatestDate = async (latest = maxCutoff, synchronize = false) => {
      if (!hasCutoffRange) return;
      if (synchronize) {
        calculationController.current?.abort();
        setAutomaticBasis(null);
      }
      controller.current?.abort();
      const stop = new AbortController();
      controller.current = stop;
      const request = ++generation.current;
      const scope = scopeGeneration.current;
      const valid = () =>
        !stop.signal.aborted && request === generation.current && scope === scopeGeneration.current;
      setBusy(true);
      setError('');
      if (synchronize) publishCalculationRead('loading');
      try {
        const result = await readLatestShipmentDate(latest, stop.signal);
        if (!valid()) return;
        if (result.date === null) {
          setSyncStatus('failed');
          setError('该统计月份暂无可用发货日期，请补齐来源或手动选择截止日');
          if (synchronize) publishCalculationRead('failed', { error: '统计基月暂无可用发货日期' });
          return;
        }
        if (result.date !== cutoff) changeCutoff(result.date, result.metadata);
        if (synchronize) setPendingCalculationRead(result.date);
      } catch (failure) {
        if (valid()) {
          setSyncStatus('failed');
          setError('读取最新发货日期失败：' + readFailureText(failure));
          if (synchronize) publishCalculationRead('failed', { error: readFailureText(failure) });
        }
      } finally {
        if (valid()) setBusy(false);
      }
    };
    const shouldReadDate = active || autoReadDisplay;
    react.useEffect(() => {
      if (!shouldReadDate || cutoff || !hasCutoffRange) return;
      void readLatestDate();
      const dateController = controller.current;
      return () => {
        dateController.abort();
        if (controller.current === dateController) setBusy(false);
      };
    }, [shouldReadDate, hasCutoffRange, draft.id, minCutoff, maxCutoff, cutoff]);
    react.useEffect(() => {
      if (calculationRetry === appliedRetry.current) return;
      appliedRetry.current = calculationRetry;
      if (!separateCalculation) void readLatestDate(calculationThrough, true);
    }, [calculationRetry]);
    if (refreshRef)
      refreshRef.current =
        active && !busy && !pendingCalculationRead && !batch.active && hasCutoffRange
          ? () => readLatestDate(calculationThrough, true)
          : null;
    const selectSource = (next) => {
      if (next === 'local-file') {
        setSyncStatus('unread');
        setError('');
      }
      updateState({
        activeSource: next,
        sourceEdits: {
          ...state.sourceEdits,
          [activeSource]: { values: state.values, remaining: state.remaining },
        },
        values: state.sourceEdits?.[next]?.values ?? {},
        remaining: state.sourceEdits?.[next]?.remaining ?? {},
      });
      setFormula(null);
    };
    const source =
      sourceKind === 'demo'
        ? '演示数据 · 原型2026-09汤圆645条；四输入按原型确定性映射，剩余入库按本月生产入库÷22×8四舍五入演示推算'
        : sourceKind === 'local-file'
          ? `本地CSV：${state.file}`
          : business
            ? `业务来源：${shipmentSourceTables}，${month}-01 至 ${cutoff}`
            : '数仓输入尚未同步';
    react.useEffect(() => {
      if (batch.active) return;
      snapshotCallback.current?.({
        draftId: draft.id,
        month: draft.month,
        shipmentMonth: month,
        cutoff,
        source,
        sourceKind,
        error:
          cutoffIssue ??
          (syncStatus === 'failed' ? error : (business?.metadata.coefficientError ?? null)),
        waitingForCoefficients: busy && waitingForCoefficients,
        status: busy
          ? 'loading'
          : cutoffIssue || syncStatus === 'failed'
            ? 'failed'
            : sourceKind === 'business'
              ? business.metadata.partial
                ? 'partial'
                : 'ok'
              : sourceKind,
        sourceRows,
        sourceRecords: sourceKind === 'business' ? business.sourceRecords : sourceRows,
        rows,
        prepareForecast: (changes) => prepareForecast(changes),
        metadata: sourceKind === 'business' ? business.metadata : null,
      });
    }, [
      draft.id,
      draft.month,
      month,
      cutoff,
      source,
      sourceKind,
      sourceRows,
      rows,
      business,
      batch.active,
      busy,
      waitingForCoefficients,
      syncStatus,
      error,
      cutoffIssue,
    ]);
    const sync = async () => {
      if (!cutoff) return;
      controller.current?.abort();
      const stop = new AbortController();
      controller.current = stop;
      const request = ++generation.current;
      const scope = scopeGeneration.current;
      const valid = () =>
        !stop.signal.aborted && request === generation.current && scope === scopeGeneration.current;
      pendingShipment.current = { cutoff, stop };
      setBusy(true);
      setWaitingForCoefficients(false);
      setSyncStatus('loading');
      setError('');
      updateState({
        business: null,
        businessAttempted: true,
        activeSource: 'business',
        ...(activeSource === 'local-file'
          ? {
              sourceEdits: {
                ...state.sourceEdits,
                [activeSource]: { values: state.values, remaining: state.remaining },
              },
              values: state.sourceEdits?.business?.values ?? {},
              remaining: state.sourceEdits?.business?.remaining ?? {},
            }
          : {}),
      });
      try {
        const nextBusiness = await readShipmentBusiness(
          cutoff,
          stop.signal,
          month === calculationMonth ? calculationShipmentPriority : undefined,
          () => {
            if (valid()) setWaitingForCoefficients(true);
          },
        );
        if (!valid()) return;
        updateState({
          ...(month === calculationMonth ? { calculationCutoff: cutoff } : {}),
          business: nextBusiness,
        });
        setSyncStatus('ok');
      } catch (failure) {
        if (!valid()) return;
        setSyncStatus('failed');
        setError(
          /AGENT_ACCESS_DENIED|PERMISSION_DENIED|RESOURCE_NOT_IN_DATASET/.test(failure.message)
            ? '当前账号暂无库存日计划数据权限'
            : readFailureText(failure),
        );
      } finally {
        if (pendingShipment.current?.stop === stop) pendingShipment.current = null;
        if (valid()) setBusy(false);
      }
    };
    react.useEffect(() => {
      if (pendingCalculationRead === cutoff && cutoff && hasMpsSource()) {
        setPendingCalculationRead(null);
        void sync();
      }
    }, [pendingCalculationRead, cutoff]);
    react.useEffect(() => {
      if (
        pendingCalculationRead ||
        !autoReadDisplay ||
        !cutoff ||
        activeSource !== 'business' ||
        business ||
        (pendingShipment.current?.cutoff === cutoff &&
          !pendingShipment.current.stop.signal.aborted) ||
        !hasMpsSource()
      )
        return;
      void sync();
    }, [autoReadDisplay, draft.id, month, cutoff, activeSource]);
    const explain = (row, field, who) => setFormula({ row, field, who });
    const prepareForecast = (changes) => {
      const currentState = stateRef.current;
      const initial =
        currentState.cutoff === cutoff
          ? currentState
          : {
              ...state,
              editsByCutoff: {
                ...currentState.editsByCutoff,
                [currentState.cutoff]: {
                  ...currentState.sourceEdits,
                  [currentState.activeSource ?? 'business']: {
                    values: currentState.values,
                    remaining: currentState.remaining,
                  },
                },
              },
            };
      const next = applyShipmentForecastChanges(initial, changes, deriveRows);
      return { state: next, rows: deriveRows(next) };
    };
    const read = async (file) => {
      controller.current?.abort();
      const request = ++generation.current;
      const scope = scopeGeneration.current;
      const valid = () => request === generation.current && scope === scopeGeneration.current;
      setBusy(true);
      try {
        if (file.size > 5 * 1024 * 1024) throw Error('文件超过5 MiB上限，未读取任何行。');
        const text = await file.text();
        let records;
        try {
          records = parseCsv(text, [...columns, '近30天日均发货']);
        } catch (failure) {
          if (!failure.message.startsWith('表头必须依模板排列：')) throw failure;
          records = parseCsv(text, columns);
        }
        const seen = new Set();
        const parsed = records.map((record, index) => {
          const row = {
            month: record['月份'],
            base: record['基地'],
            code: record['产品编码'],
            name: record['产品名称'],
            category: record['大类'],
            series: record['系列'],
            group: record['物料组'],
          };
          if (
            ![...bases, '濮阳'].includes(row.base) ||
            !row.code ||
            !row.name ||
            !row.category ||
            !row.series ||
            !row.group
          )
            throw Error(`第${index + 2}行基地或产品维度不完整，未替换原输入。`);
          const key = JSON.stringify([row.month, row.base, row.code]);
          if (seen.has(key)) throw Error(`第${index + 2}行同月同基地产品重复，未替换原输入。`);
          seen.add(key);
          [...inputFields, 'average'].forEach((field) => {
            const value = record[inputNames[field]] ?? '';
            if (value !== '' && (!/^\d+(\.\d+)?$/.test(value) || finite(Number(value)) == null))
              throw Error(
                `第${index + 2}行${inputNames[field]}须为非负有限数或留空，未替换原输入。`,
              );
            row[field] = value === '' ? null : Number(value);
          });
          return row;
        });
        for (const field of [...inputFields, 'average'])
          if (finite(parsed.reduce((sum, row) => sum + (row[field] ?? 0), 0)) == null)
            throw Error('输入合计超出安全范围，未替换原输入。');
        if (!valid()) return;
        updateState({
          rows: parsed,
          file: file.name,
          activeSource: 'local-file',
          values: {},
          remaining: {},
        });
        setSyncStatus('unread');
        setError('');
        setExpanded(new Map());
        setFormula(null);
      } catch (failure) {
        if (valid()) setError(failure.message);
      } finally {
        if (valid()) setBusy(false);
      }
    };
    const readForecast = async (file) => {
      const requestScope = scopeGeneration.current;
      const request = ++forecastRequest.current;
      const inputGeneration = generation.current;
      const valid = () =>
        request === forecastRequest.current &&
        requestScope === scopeGeneration.current &&
        inputGeneration === generation.current;
      try {
        if (file.size > 5 * 1024 * 1024) throw Error('文件超过5 MiB上限，未导入。');
        const records = parseCsv(await file.text(), forecastColumns);
        if (!records.length) throw Error('文件没有预测明细，未导入。');
        const scope = createProductScopeMatcher(
          sourceProductMappings(draft.products ?? [], draft.productRaw),
        );
        const seen = new Set();
        const imported = {};
        const covered = new Set();
        for (const [index, record] of records.entries()) {
          const row = {
            month: record['月份'],
            base: canonicalBaseName(record['基地']),
            code: record['产品编码'],
          };
          if (row.month !== calculationMonth)
            throw Error(`第${index + 2}行月份须为发货基月 ${calculationMonth}，未导入。`);
          if (!bases.includes(row.base) || !row.code || !scope(row.base, row.code))
            throw Error(`第${index + 2}行基地或产品不在当前评估范围，未导入。`);
          const key = forecastKey(row);
          if (seen.has(key)) throw Error(`第${index + 2}行同月同基地产品重复，未导入。`);
          seen.add(key);
          const value = record['人工预测'];
          if (!/^\d+(\.\d+)?$/.test(value) || finite(Number(value)) == null)
            throw Error(`第${index + 2}行人工预测须为非负有限数，未导入。`);
          imported[key] = Number(value);
          covered.add(keyOf(row));
        }
        if (finite(Object.values(imported).reduce((sum, value) => sum + value, 0)) == null)
          throw Error('导入合计超出安全范围，未导入。');
        if (!valid()) return;
        const current = stateRef.current;
        const clearEdits = (edits) => ({
          ...edits,
          values: Object.fromEntries(
            Object.entries(edits?.values ?? {}).filter(([key]) => !covered.has(key)),
          ),
        });
        const clearSources = (sources) =>
          Object.fromEntries(
            Object.entries(sources ?? {}).map(([key, edits]) => [key, clearEdits(edits)]),
          );
        updateState({
          forecasts: { ...current.forecasts, ...imported },
          ...(month === calculationMonth
            ? { values: clearEdits(current).values, sourceEdits: clearSources(current.sourceEdits) }
            : {}),
          editsByCutoff: Object.fromEntries(
            Object.entries(current.editsByCutoff ?? {}).map(([date, sources]) => [
              date,
              date.startsWith(calculationMonth + '-') ? clearSources(sources) : sources,
            ]),
          ),
        });
        setError('');
        setFormula(null);
      } catch (failure) {
        if (valid()) setError(failure.message);
      }
    };
    const excludedStockSheet = () => ({
      name: '清单外库存',
      columns: [
        '截止日',
        '基地',
        '产品编码',
        '产品名称',
        '期初可用库存',
        '取数日期',
        ...excludedPlanColumns.map(([, label]) => label),
        '来源',
        '处理',
      ],
      rows: excluded.map((row) => ({
        截止日: cutoff,
        基地: row.base,
        产品编码: row.code,
        产品名称: row.name,
        期初可用库存: row.open ?? '待核',
        ...Object.fromEntries(
          excludedPlanColumns.map(([field, label]) => [
            label,
            Number.isFinite(row[field]) ? row[field] : '待核',
          ]),
        ),
        取数日期: row.openingStockDate ?? '',
        来源: shipmentPlanSource,
        处理: '未计入清单内合计、结存及排产',
      })),
    });
    const shipmentDetailSheet = () => {
      const outputColumns = [
        '评估版本',
        '评估月份',
        '截止日',
        '已过天数',
        '本月天数',
        '月份',
        '基地',
        '产品编码',
        '产品名称',
        '大类',
        '系列',
        '物料组',
        ...names,
        '预测偏差率',
        '应用系数前预测量',
        '实际应用发运系数',
        '发运系数说明',
        '调拨计划来源',
        '原始月初库存',
        '月初库存取数日期',
        '月初库存来源',
        '原始预计月末结存',
        '库存归零处理',
        '输入来源',
        '调整来源',
        '剩余入库来源',
        '缺失输入',
        '发运速度来源',
        '发运速度',
        '预估待补原因',
        '发货来源日期异常',
        '物料组名称',
        '分类待补原因',
        '产品名称来源',
      ];
      return {
        name: '基地SKU明细',
        columns: outputColumns,
        rows: visibleRows.map((row) => ({
          评估版本: draft.name,
          评估月份: draft.month,
          截止日: cutoff,
          已过天数: passed,
          本月天数: totalDays,
          月份: month,
          基地: row.base,
          产品编码: row.code,
          产品名称: row.name,
          产品名称来源: row.nameSource,
          大类: row.category,
          系列: row.series,
          物料组: row.group,
          ...Object.fromEntries(fields.map((field, index) => [names[index], row[field] ?? ''])),
          预测偏差率: row.deviationRate ?? '',
          应用系数前预测量: row.basePrediction ?? '',
          实际应用发运系数: row.basePrediction == null ? '' : row.shipmentFactor,
          发运系数说明: row.coefficientReason,
          调拨计划来源: `调入：${row.transferInSource ?? '来源未同步'}；调出：${row.transferOutSource ?? '来源未同步'}`,
          原始月初库存: row.rawOpen ?? '',
          月初库存取数日期: row.openingStockDate ?? '',
          月初库存来源: sourceKind === 'business' ? openingStockSource : source,
          原始预计月末结存: row.rawEnd ?? '',
          库存归零处理: row.inventoryIssues.map((issue) => issue.reason).join('；'),
          输入来源: source,
          调整来源: row.adjustment ? JSON.stringify(row.adjustment) : '',
          剩余入库来源: row.remainingSource ?? '',
          缺失输入: row.missingFields.map((field) => names[fields.indexOf(field)]).join('、'),
          发运速度来源: row.paceSource,
          发运速度: row.pace,
          预估待补原因: row.forecastIssue,
          发货来源日期异常: row.sourceDateIssue,
          物料组名称: row.groupName ?? '',
          分类待补原因: row.dimensionIssue ?? '',
        })),
      };
    };
    const contextFields = [
      'base',
      'code',
      ...inputFields,
      'average',
      'pace',
      'paceSource',
      'forecastIssue',
      'sourceDateIssue',
      'prediction',
      'monthOrder',
      'manualPrediction',
      'deviation',
      'deviationRate',
      'fin',
      'transferIn',
      'transferOut',
      'end',
    ];
    const contextRows = [];
    let contextLength = 0;
    for (const row of rows) {
      const values = contextFields.map((field) => row[field]);
      contextLength += JSON.stringify(values).length + 1;
      if (contextLength > 70000) break;
      contextRows.push(values);
    }
    useMpsPart(
      react,
      'ship',
      {
        scope: 'local-check-only',
        draft: { id: draft.id, name: draft.name, month: draft.month },
        month,
        cutoff,
        passedDays: passed,
        totalDays,
        unit: '件',
        source,
        businessSave: 'not-connected',
        nextStage: 'shared-snapshot',
        sourceKind,
        metadata: sourceKind === 'business' ? business.metadata : null,
        rowFields: contextFields,
        rows: contextRows,
        rowCount: rows.length,
        omittedRows: rows.length - contextRows.length,
        fullDetail: '通过下载明细获取全部有效逐SKU输入、结存及覆盖来源',
        bases: groups.map(({ children: _children, ...group }) => group),
        totals: { ...national, children: undefined },
        carryToMonth: draft.month,
        retention: 'memory-only',
      },
      '本月预估发货',
      active && !batch.pendingCount,
    );
    const numberCell = (row, field, who) => {
      const editable =
        !row.readOnly &&
        (field === 'fin' || (field === 'remaining' && row.children && who !== '全国合计'));
      return h(
        'td',
        {
          key: field,
          className: row[field] < 0 ? 'sp-negative' : undefined,
        },
        editable
          ? h(Field, {
              batch,
              id: `${who}:${field}`,
              meta: {
                who,
                kind: field,
                level: who === '全国合计' ? 0 : row.children ? 1 : 2,
                base: row.base,
                code: row.code,
                keys: row.children?.map(keyOf),
              },
              value: row[field],
              integer: true,
              placeholder: '待定',
              min: field === 'fin' ? null : 0,
              label: `${who} ${names[fields.indexOf(field)]}`,
              format: display,
              editFormat: (value) => String(Math.round(value)),
              onExplain: () => explain(row, field, who),
            })
          : h(
              'button',
              {
                className: 'sp-number',
                'aria-label': `${who} ${names[fields.indexOf(field)]} 计算过程`,
                onClick: () => explain(row, field, who),
              },
              field === 'manualPrediction'
                ? row[field] == null
                  ? ''
                  : `${display(row[field], field)}${row.children ? `（覆盖 ${row.importedCount}/${row.children.length}）` : ''}`
                : field === 'deviation'
                  ? row.deviation == null
                    ? ''
                    : `${row.deviation > 0 ? '+' : ''}${display(row.deviation)}${row.deviationRate == null ? '' : `（${row.deviationRate > 0 ? '+' : ''}${(row.deviationRate * 100).toFixed(1)}%）`}`
                  : field === 'monthOrder' && row[field] == null
                    ? '待补'
                    : display(row[field], field),
            ),
        row === national &&
          ['shipped', 'fin', 'end'].includes(field) &&
          national.missingCounts[field] > 0 &&
          h('small', { className: 'sp-missing-count' }, `${national.missingCounts[field]} 项待定`),
      );
    };
    const renderRow = (row, who, label, className, product) =>
      h(
        'tr',
        {
          key: JSON.stringify([className, who, row.category, row.group]),
          className,
          'data-deviation': row.deviationBand || undefined,
          ...(row.base && row.code && !row.children
            ? { 'data-shipment-base': row.base, 'data-shipment-sku': row.code, tabIndex: -1 }
            : {}),
        },
        h('th', { scope: 'row' }, label),
        ...visibleGroups.flatMap(([, columns]) =>
          columns === productColumns
            ? productCells(h, product)
            : columns.map((field) => numberCell(row, field, who)),
        ),
      );
    const toggleLabel = (id, who, label, count, group) => {
      const open = tree.expanded(id, group);
      return h(
        react.Fragment,
        {},
        h(
          'button',
          {
            type: 'button',
            className: 'sp-toggle',
            'aria-label': `${open ? '收起' : '展开'} ${who}`,
            'aria-expanded': open,
            disabled: Boolean(searchTerm),
            onClick: () => tree.toggle(id, group),
          },
          h(
            'svg',
            {
              width: 12,
              height: 12,
              viewBox: '0 0 12 12',
              fill: 'none',
              stroke: 'currentColor',
              style: { transform: open ? 'rotate(90deg)' : undefined },
              'aria-hidden': true,
            },
            h('path', { d: 'M4 2l4 4-4 4' }),
          ),
          h('span', { className: 'sp-hierarchy-name', title: label }, label),
        ),
        h('span', { className: 'sp-count' }, `${count} 个单品`),
      );
    };
    const skuName = (row) =>
      row.name
        ? `${row.name}${row.nameSource === '发货输入' ? '（来源：发货输入）' : ''}`
        : '产品名称未提供';
    const skuLabel = (row) =>
      h(
        react.Fragment,
        {},
        h(
          'span',
          { className: 'sp-code' },
          h(createTablePresentation(react).Code, { row, participants: row.children }),
        ),
        h(
          'span',
          {
            className: 'sp-product-name',
            title: [row.name, row.category, row.series, row.group, row.groupName]
              .filter(Boolean)
              .join(' · '),
          },
          skuName(row),
        ),
      );
    const shipmentGroupName = (children, scope) => {
      const { category, group } = children[0];
      if (!group) return '';
      if (sourceKind !== 'business')
        return groupName({ base: scope === '全国合计' ? undefined : scope, category, group });
      const names = new Set(children.map((row) => row.groupName).filter(Boolean));
      if (names.size > 1) return '名称冲突';
      return children.every((row) => row.groupName) ? children[0].groupName : '名称未提供';
    };
    const renderHierarchy = (parent, scope, path, rows, exportLevels) => {
      const id = shipmentBranch(scope, path[0]);
      if (!exportLevels && !tree.expanded(id, path[1])) return;
      const levelRows = exportLevels?.[path.length] ?? rows;
      const dimension = ['category', 'group'][path.length];
      if (dimension) {
        const partition = new Map();
        for (const row of parent.children.filter(matchesSku)) {
          const name = row[dimension] || (dimension === 'category' ? '大类未提供' : '物料组未提供');
          if (!partition.has(name)) partition.set(name, []);
          partition.get(name).push(row);
        }
        for (const [value, children] of [...partition].sort(([left], [right]) =>
          compareBusinessValues(dimension, left, right),
        )) {
          const materialGroupName = dimension === 'group' ? shipmentGroupName(children, scope) : '';
          const name =
            sourceKind === 'business' && materialGroupName
              ? `${value} · ${materialGroupName}`
              : value;
          const nextPath = [...path, value];
          const who = [scope, ...path, name].join(' ');
          const group = {
            ...aggregate(children, who),
            category: nextPath[0],
            group: dimension === 'group' ? name : undefined,
            readOnly: true,
          };
          levelRows.push(
            exportLevels
              ? { ...group, base: scope, level: dimension === 'category' ? '大类' : '物料组' }
              : renderRow(
                  group,
                  who,
                  toggleLabel(
                    shipmentBranch(scope, nextPath[0]),
                    who,
                    name,
                    scope === '全国合计'
                      ? new Set(children.map((row) => row.code)).size
                      : children.length,
                    nextPath[1],
                  ),
                  `sp-level-${nextPath.length}`,
                  {
                    category: nextPath[0],
                    group: nextPath[1],
                    groupName: materialGroupName,
                  },
                ),
          );
          renderHierarchy(group, scope, nextPath, rows, exportLevels);
        }
        return;
      }
      const byCode = new Map();
      if (scope === '全国合计')
        for (const row of parent.children) {
          if (!byCode.has(row.code)) byCode.set(row.code, []);
          byCode.get(row.code).push(row);
        }
      const skus =
        scope === '全国合计'
          ? [...byCode].map(([code, children]) => ({
              ...Object.fromEntries(
                ['code', 'name', 'category', 'series', 'group', 'groupName'].map((key) => [
                  key,
                  children[0][key],
                ]),
              ),
              ...aggregate(children, `${scope} ${code}`),
              readOnly: true,
            }))
          : parent.children;
      const children = skus.filter(matchesSku).sort(compareBusinessRows);
      if (exportLevels) {
        levelRows.push(...children.map((row) => ({ ...row, base: scope, level: 'SKU' })));
        return;
      }
      levelRows.push(
        ...children.map((row) =>
          renderRow(row, `${scope} ${row.code}`, skuLabel(row), 'sp-sku', {
            category: row.category,
            group: row.group,
            groupName: row.children
              ? shipmentGroupName(row.children, scope)
              : (row.groupName ?? groupName(row)),
            code: row.code,
            name: row.children ? [...new Set(row.children.map(skuName))].join('；') : skuName(row),
          }),
        ),
      );
    };
    const shipmentHierarchy = (parent, scope, showAll = false) => {
      const rows = [];
      const exportLevels = showAll ? [[], [], []] : null;
      renderHierarchy(parent, scope, [], rows, exportLevels);
      return exportLevels?.flat() ?? rows;
    };
    const shipmentSummarySheet = () => ({
      name: '发货汇总',
      columns: [
        '评估月份',
        '统计月',
        '截止日',
        '基地',
        '粒度',
        '大类',
        '物料组',
        '产品编码',
        '产品名称',
        ...names,
        '人工预测覆盖',
        '预测偏差率',
      ],
      rows: [national, ...groups].flatMap((group) => {
        const scope = group.who;
        return [
          { ...group, base: scope, level: '合计' },
          ...shipmentHierarchy(group, scope, true),
        ].map((row) => ({
          评估月份: draft.month,
          统计月: month,
          截止日: cutoff,
          基地: row.base,
          粒度: row.level,
          大类: row.category,
          物料组: row.group,
          产品编码: row.code,
          产品名称: row.name,
          ...Object.fromEntries(fields.map((field, index) => [names[index], row[field]])),
          人工预测覆盖: row.children
            ? `${row.importedCount}/${row.children.length}`
            : row.manualPrediction == null
              ? '0/1'
              : '1/1',
          预测偏差率: row.deviationRate ?? '',
        }));
      }),
    });
    const formulas =
      formula &&
      (() => {
        const { row, field, who } = formula;
        const calculation = row.children && field === 'shipDays' ? row.calculation : row;
        const raw = (key) => (calculation[key] == null ? '待定' : String(calculation[key]));
        const fallback =
          calculation.paceSource === '近30天日均'
            ? `近三天日均不大于0，使用近30天日均：${raw('average')}。`
            : calculation.confirmedNoShipment
              ? '本月已发货、已备、未备均确认是0，整月预估为0。'
              : calculation.forecastIssue;
        const expressions = {
          shipDays: [
            '发运天数 = (已备 + 未备) ÷ 发运速度；近三天日均不大于0时使用正的近30天日均；两项日均确认均不大于0并采用数量合计时，发运天数为0；无待发订单时为0',
            calculation.usedQuantityFallback
              ? `近三天日均 ${raw('daily3')}、近30天日均 ${raw('average')}，采用已发已备未备合计，发运天数为0。`
              : `${raw('prepped')} + ${raw('unprepped')}；采用速度${raw('pace')}；${fallback}`,
          ],
          average: [
            '近30天日均发货取产销日计划 act_dl_qty_30days，按基地和 SKU 取当月截至统计日的最近有效值，汇总按单品求和',
            sourceKind === 'business'
              ? `${cutoff}，产销日计划；表内取值 ${raw('average')}`
              : '当前输入未提供近30天日均发货，保持待定。',
          ],
          prediction: row.children
            ? [
                '本月预测量 = 各基地、各SKU修正后的系统预测量之和',
                `逐基地、逐SKU修正后预测量求和 = ${display(row.prediction)} 件。`,
              ]
            : calculation.usedQuantityFallback
              ? [
                  '两项日均确认均不大于0时，本月预测量 = 本月已发货 + 已备 + 未备',
                  `${raw('shipped')} + ${raw('prepped')} + ${raw('unprepped')} = ${raw('prediction')} 件。`,
                ]
              : [
                  '本月预测量 = 预测日均 × 发运系数 × max(0,总天数 − 已过天数 − 发运天数) + 已发货 + 已备 + 未备，四舍五入为件',
                  `(${calculation.hold ?? '待定'} ÷ (${passed} + ${calculation.shipDays ?? '待定'})) × ${calculation.shipmentFactor} × max(0, ${totalDays} − ${passed} − ${calculation.shipDays ?? '待定'}) + ${calculation.hold ?? '待定'}；预测日均${raw('forecastAverage')}，中间值不舍入。${fallback}`,
                ],
          open: [
            sourceKind === 'business'
              ? '月初库存取产销日计划的期初可用库存（stock_available_qty），同月按基地、产品取截止日及以前最近有效值，不逐日累加。负值按0计算。'
              : '月初库存取当前输入，负值按0计算。',
            row.children
              ? `清单内下级有效值求和 = ${raw('open')}`
              : `${row.openingStockDate ?? ''} 原始值 ${raw('rawOpen')}，计算用值 ${raw('open')}`,
          ],
          monthOrder: [
            '月下单量取产销日计划 need_qty_origin，按基地和 SKU 取当月截至统计日的最近有效值。来源读取成功但缺值时用0。',
            `${cutoff}；表内取值 ${raw('monthOrder')}${row.monthOrderMissing ? (row.monthOrder == null ? '（产销日计划快照冲突，待核）' : '（来源缺项，按0计算）') : ''}`,
          ],
          shipped: [
            sourceKind === 'business'
              ? '本月已发货取日度计划明细的 ship_qty，按月初至截止日合计。无记录按0，重复日或数量为空时待定。'
              : `本月已发货 = ${row.children ? '下级同字段已有数据之和' : '当前月份输入原值'}`,
            `表内取值 ${raw('shipped')}`,
          ],
          remainingDaily: [
            '剩余日均发货 = max(0, 整月预估发货 − 已发货) ÷ 截止日之后的剩余自然日；没有剩余天数显示 —。',
          ],
          manualPrediction: [
            '人工预测 = 当前评估最近一次导入的发货预测，后续手工调整不改变此列',
            `表内取值 ${raw('manualPrediction')}`,
          ],
          deviation: [
            '预测偏差 = 人工预测 − 本月预测量；汇总只包含两者均有效的明细',
            `偏差 ${raw('deviation')} 件；偏差率 ${row.deviationRate == null ? '留空' : `${row.deviationRate * 100}%`}`,
          ],
          fin: [
            '整月预估发货 = 单品有效值之和；单品先取人工预测，无导入时取系统预测，人工覆盖按当前有效权重重摊并补偿残差',
            row.adjustment
              ? JSON.stringify(row.adjustment)
              : row.children
                ? '下级有效值求和；重摊后单品覆盖被替换，单品后改仅改变该行'
                : '默认单品预测值',
          ],
          inbound: [
            sourceKind === 'business'
              ? '本月生产入库取日度计划明细的 in_qty，按月初至截止日逐日合计。保留负数冲销，无记录或数量为空按0，重复日待核。'
              : '本月生产入库 = 当前输入原值',
            `${cutoff}；表内取值 ${raw('inbound')}`,
          ],
          remaining: [
            '剩余天数入库 = 单品入库日均 × 剩余天数；基地覆盖按明细原剩余入库权重重摊并补偿残差',
            row.remainingSource ??
              (sourceKind === 'demo'
                ? '演示推算：本月生产入库 ÷ 22 × 8，逐SKU四舍五入'
                : sourceKind === 'business'
                  ? passed <= 1
                    ? '截止日日号减1为0，无法推算日均，剩余入库按0'
                    : `${raw('inbound')} ÷ ${passed - 1} × ${totalDays - passed}，逐SKU四舍五入`
                  : '本地CSV输入，BI排产未核齐'),
          ],
          transferIn: [
            '调入计划取当月截至统计日最近的有效值。同一天优先用纠偏计划，整月无有效值按0。',
            `${raw('transferIn')} 件。${row.transferInSource ?? '按单品汇总。'}`,
          ],
          transferOut: [
            '调出计划取当月截至统计日最近的有效值。同一天优先用纠偏计划，整月无有效值按0。',
            `${raw('transferOut')} 件。${row.transferOutSource ?? '按单品汇总。'}`,
          ],
          end: [
            (row.children
              ? '预计月末结存 = 已有单品结存之和。'
              : '预计月末结存 = max(0, 计算用月初库存 + 本月生产入库 + 剩余天数入库 + 调入计划 − 调出计划 − 整月预估发货)。负月初库存先归0。') +
              (sourceKind === 'business'
                ? '月初库存取产销日计划同月截至统计日最近有效的期初可用库存。'
                : '') +
              '未取得的累计生产入库或剩余入库按0计。调入和调出分别取当月最近有效计划量，无值的方向按0。',
            row.children
              ? `${row.children.length - row.missingCounts.end}个可计算单品结存求和 = ${raw('end')}`
              : `${raw('open')} + ${row.inbound ?? 0} + ${row.remaining ?? 0} + ${raw('transferIn')} − ${raw('transferOut')} − ${raw('fin')}。原始月初库存${raw('rawOpen')}${row.openingStockDate ? `，取数日${row.openingStockDate}` : ''}，归零前结存${raw('rawEnd')}，计算用结存${raw('end')}`,
          ],
        };
        const [expression, substitution] = expressions[field] ?? [
          `${names[fields.indexOf(field)]} = ${row.children ? '下级同字段已有数据之和' : '当前月份输入原值'}`,
          `表内取值 ${raw(field)}`,
        ];
        return h(
          Dialog,
          {
            title: `计算过程 · ${who} · ${names[fields.indexOf(field)]}`,
            close: () => setFormula(null),
          },
          h('div', { className: 'sp-formula' }, expression),
          row.children &&
            h(
              'p',
              {},
              field === 'shipDays'
                ? `按可计算的${row.children.filter((child) => child.prediction != null).length}/${row.children.length}个单品重算，缺失输入未补零。`
                : `已汇总${row.children.length - row.missingCounts[field]}/${row.children.length}个单品，待定单品未补零。`,
            ),
          h(
            'table',
            { className: 'sp-formula-inputs' },
            h(
              'tbody',
              {},
              ...(
                {
                  shipDays: ['prepped', 'unprepped', 'daily3', 'average'],
                  average: ['average'],
                  prediction: row.children ? [] : ['shipped', 'prepped', 'unprepped', 'shipDays'],
                  fin: ['prediction', 'fin'],
                  remaining: ['inbound', 'remaining'],
                  end: ['open', 'inbound', 'remaining', 'transferIn', 'transferOut', 'fin'],
                }[field] ?? [field]
              ).map((key) =>
                h(
                  'tr',
                  { key },
                  h('td', {}, names[fields.indexOf(key)]),
                  h('td', {}, display(calculation[key], key)),
                ),
              ),
              h('tr', {}, h('td', {}, '计算'), h('td', {}, substitution)),
            ),
          ),
          field === 'prediction' &&
            !row.children &&
            !row.usedQuantityFallback &&
            row.basePrediction != null &&
            h(
              'p',
              {},
              `预测日均 ${row.forecastAverage} × 发运系数 ${displayFactor(row.shipmentFactor)} × 预测剩余天数 ${row.rest} + 已发已备未备 ${row.hold}，四舍五入为 ${display(row.prediction)} 件。${row.coefficientReason ? `${row.coefficientReason}。` : ''}`,
            ),
          h(
            'div',
            { className: 'sp-formula-result' },
            h('span', {}, '结果'),
            h(
              'b',
              {},
              `${display(row[field], field)}${field === 'shipDays' ? '天' : field === 'average' || field === 'daily3' ? '件/天' : '件'}`,
            ),
          ),
          row[field] == null && h('p', {}, '输入缺失或分母为0且存在订单，结果待定；未补零。'),
          row.children &&
            ['fin', 'remaining', 'end'].includes(field) &&
            h(
              'details',
              {},
              h('summary', {}, '下级求和与调整来源'),
              ...(who === '全国合计'
                ? groups.filter((group) => group.children.length)
                : row.children.slice(0, 12)
              ).map((child, index) =>
                h(
                  'p',
                  { key: index },
                  `${child.who ?? `${child.base} ${child.code}`}：${display(child[field])}；${field === 'remaining' ? (child.remainingSource ?? '原输入或基地重摊，完整来源见下载明细') : (child.adjustment?.source ?? (child.children ? '基地下级有效值求和' : '默认单品预测值'))}`,
                ),
              ),
              who !== '全国合计' &&
                row.children.length > 12 &&
                h(
                  'p',
                  {},
                  `另有${row.children.length - 12}条未展开，完整输入与调整来源见下载明细。`,
                ),
            ),
          row.inventoryIssues?.length > 0 &&
            h(
              'p',
              {},
              row.inventoryIssues
                .map((issue) => `${issue.reason}；原始值${issue.rawValue}，计算用值0`)
                .join('；'),
            ),
        );
      })();
    const snapshotStatus = usableCalculationSnapshot
      ? `${calculationSnapshot.cutoff} 快照已进入评估。${calculationSnapshot.rows.length} 条基地 SKU；发货待补 ${calculationSnapshot.rows.filter((row) => row.fin == null).length} 条，预计月末结存待补 ${calculationSnapshot.rows.filter((row) => row.end == null).length} 条。`
      : calculationSnapshot?.status === 'loading'
        ? calculationSnapshot.waitingForCoefficients
          ? '正在读取上月发运系数'
          : `正在读取 ${displayMonth(calculationMonth)} 发货快照`
        : productInputsLoading && (business || backgroundBasis)
          ? '发货来源已读取，正在等待产品清单'
          : `${displayMonth(calculationMonth)} 计算快照尚未取得或已失效。${calculationSnapshot?.shipmentMonth === calculationMonth && calculationSnapshot.error !== error ? (calculationSnapshot.error ?? '') : ''}`;
    const snapshotDetails = h(
      react.Fragment,
      null,
      h(
        'p',
        null,
        `当前展示月 ${displayMonth(month)}；评估所需统计基月 ${displayMonth(calculationMonth)}。`,
      ),
      h(
        'p',
        usableCalculationSnapshot ? { role: 'status', 'aria-label': '计算快照状态' } : null,
        snapshotStatus,
      ),
      !busy &&
        sourceKind === 'business' &&
        h('p', { title: source }, `数据期间 ${month}-01 至 ${cutoff}`),
      !busy && sourceKind === 'local-file' && h('p', null, source),
      h(
        'p',
        null,
        `已过天数 ${cutoff ? `${passed} 天` : '待定'} · 本月共计天数 ${cutoff || hasCutoffRange ? `${totalDays} 天` : '待定'} · 单位 件`,
      ),
    );
    const shipmentControls = h(
      'div',
      { className: 'sp-heading-controls' },
      h(
        'label',
        {},
        '数据截止',
        h('input', {
          type: 'date',
          'aria-label': '数据截止日',
          value: cutoff,
          min: minCutoff,
          max: maxCutoff,
          disabled: !hasCutoffRange || batch.active,
          onChange: ({ target }) => {
            const value = target.value;
            if (!value || value === cutoff || !target.validity.valid) return;
            setPendingCalculationRead(null);
            changeCutoff(value);
          },
        }),
      ),
      hasCutoffRange &&
        (!cutoff || (syncStatus === 'failed' && activeSource === 'business')) &&
        h(
          'button',
          { disabled: busy || batch.active, onClick: () => readLatestDate(cutoff || maxCutoff) },
          busy ? '读取最新日期中…' : '读取最新可用日期',
        ),
      (state.rows != null || state.businessAttempted || business) &&
        h(
          'label',
          {},
          '发货数据来源',
          h(
            'select',
            {
              'aria-label': '发货数据来源',
              value: activeSource,
              disabled: busy || batch.active,
              onChange: (event) => selectSource(event.target.value),
            },
            h('option', { value: 'business' }, '实际发货'),
            h('option', { value: 'local-file', disabled: state.rows == null }, '本地CSV'),
          ),
        ),
      h(
        Button,
        {
          type: 'primary',
          className: 'dc-primary',
          disabled: busy || batch.active || !cutoff || !hasMpsSource(),
          onClick: sync,
        },
        '同步实际发货',
      ),
    );
    return h(
      'section',
      { hidden: !active, className: 'sp-page' },
      active &&
        (controlsTarget ? createPortal(shipmentControls, controlsTarget) : shipmentControls),
      active && infoTarget && createPortal(snapshotDetails, infoTarget),
      h(
        'div',
        { className: 'dc-card sp-card', onKeyDown: batch.keyDown },
        preview.unavailable &&
          h('p', { className: 'dc-card-note' }, '当前调整无法预览，关联数据仍显示已保存值。'),
        h(
          'div',
          { className: 'dc-card-head mps-report-heading mps-table-heading dc-report-filters' },
          h(
            'div',
            { className: 'dc-calculation-heading' },
            h('h3', {}, '本月预估发货'),
            h(
              CalculationHelp,
              { title: '本月预估发货口径' },
              h(
                'p',
                {},
                `${displayMonth(month)}调拨计划取日度计划明细截至统计日最近有效值，优先用纠偏计划，再用初版计划。完整读取后确认无该基地SKU记录时按0。`,
              ),
              h(
                'p',
                {},
                '发运天数=(已备+未备)÷发运速度；近三天日均不大于0时使用正的近30天日均发货；两项日均确认均不大于0时，本月预估取已发货+已备+未备，发运天数为0。三数量均确认是0时预估为0；来源日期缺失、重复或冲突时保留待核。',
              ),
              h(
                'p',
                {},
                '预测日均=(已发货+已备+未备)÷(已过天数+发运天数)。原预测量=预测日均×max(0,总天数−已过天数−发运天数)+已发货+已备+未备，四舍五入。常规预测再乘大类发运系数并四舍五入，数量合计直接使用。本月预测量汇总取各基地、各SKU修正后的系统预测量之和。',
              ),
              h(
                'p',
                {},
                '月下单量、已备、未备和近30天日均发货取产销日计划，按基地和 SKU 分别取当月截至统计日的最近有效值，保留零值，同日冲突待核。累计生产入库取日度计划明细 in_qty，保留负数冲销。无记录或数量为空按0，重复日待核。入库日均=累计生产入库÷(截止日日号−1)，剩余自然天数保持原算法。',
              ),
            ),
          ),
          h('input', {
            'aria-label': '搜索发货单品',
            placeholder: '搜索编码或名称',
            value: skuSearch,
            onChange: (event) => {
              setLocatedSku(null);
              setSkuSearch(event.target.value);
            },
          }),
          h(
            'label',
            {},
            '预测偏差',
            h(
              'select',
              {
                'aria-label': '发货预测偏差筛选',
                value: deviationFilter,
                onChange: (event) => setDeviationFilter(event.target.value),
              },
              ...[
                ['all', '全部'],
                ['yellow', '浅黄（30% 至 50%）'],
                ['red', '浅红（50% 及以上）'],
                ['zero', '系统预测为 0'],
              ].map(([value, label]) => h('option', { key: value, value }, label)),
            ),
          ),
          h(
            Button,
            { type: 'outline', onClick: openIssueReport },
            issueRows.length ? `查看异常 · ${issueRows.length} 个基地 SKU` : '查看异常',
          ),
          h(
            'div',
            { className: 'mps-report-actions' },
            sourceKind === 'demo' && h('span', { className: 'dc-status' }, '演示数据'),
            h(Actions, {
              container: adjustmentActionsTarget,
              batch,
              disabled: busy || !rows.length,
            }),
            batch.active &&
              (Object.keys(state.values ?? {}).length > 0 ||
                Object.keys(state.remaining ?? {}).length > 0) &&
              h(
                'button',
                {
                  disabled:
                    !Object.keys(state.values ?? {}).length &&
                    !Object.keys(state.remaining ?? {}).length,
                  onClick: () => {
                    batch.replace(
                      Object.fromEntries([
                        [
                          '全国合计:fin',
                          {
                            label: '全国合计 整月预估发货',
                            text: '',
                            meta: { who: '全国合计', kind: 'fin', level: 0 },
                          },
                        ],
                        ...groups.map((group) => [
                          `${group.who}:remaining`,
                          {
                            label: `${group.who} 剩余天数入库`,
                            text: '',
                            meta: { who: group.who, kind: 'remaining', level: 1 },
                          },
                        ]),
                      ]),
                    );
                    setError('');
                    setFormula(null);
                  },
                },
                '重置',
              ),
            h(
              'div',
              { className: 'mps-import-action', role: 'group', 'aria-label': '发货输入' },
              !batch.active && h(Upload, { label: '选择发货输入CSV', text: '上传发货输入', read }),
              h(
                CalculationHelp,
                { title: '发货输入模板', label: '发货输入模板', icon: !batch.active },
                h('p', null, '用于上传各基地单品的发货和库存输入。'),
                h(
                  'button',
                  {
                    className: 'mps-download',
                    onClick: () =>
                      downloadCsv('发货输入-模板.csv', [...columns, '近30天日均发货'], []),
                  },
                  '下载模板',
                ),
              ),
            ),
            h(
              'div',
              { className: 'mps-import-action', role: 'group', 'aria-label': '人工预测' },
              !batch.active &&
                h(Upload, {
                  label: '选择发货人工预测CSV',
                  text: '导入人工预测',
                  read: readForecast,
                }),
              h(
                'button',
                {
                  className: 'mps-download',
                  onClick: () =>
                    downloadCsv(
                      `发货人工预测-${calculationMonth}-空白模板.csv`,
                      forecastColumns,
                      [],
                    ),
                },
                '下载空白模板',
              ),
              h(
                CalculationHelp,
                { title: '人工预测模板', label: '示例模板' },
                h('p', null, '模板含虚拟示例，导入前替换或删除。'),
                h(
                  'button',
                  {
                    className: 'mps-download',
                    onClick: () =>
                      downloadCsv(
                        `发货人工预测-${calculationMonth}-模板.csv`,
                        forecastColumns,
                        [
                          ['郑州', '示例SKU001', 120],
                          ['华东', '示例SKU002', 80],
                          ['遂平', '示例SKU003', 60],
                        ].map(([base, code, quantity]) => ({
                          月份: calculationMonth,
                          基地: base,
                          产品编码: code,
                          人工预测: quantity,
                        })),
                      ),
                  },
                  '下载模板',
                ),
              ),
            ),
            h(
              'button',
              {
                className: 'mps-download',
                disabled:
                  batch.pendingCount > 0 || !cutoff || (!visibleRows.length && !excluded.length),
                onClick: () =>
                  downloadWorkbook(`MPS-${draft.month}-${draft.id}-发货与结存.xlsx`, [
                    shipmentDetailSheet(),
                    shipmentSummarySheet(),
                    ...(excluded.length ? [excludedStockSheet()] : []),
                  ]),
              },
              '下载发货与结存',
            ),
          ),
        ),
        busy && h('p', { role: 'status' }, '正在读取发货数据…'),
        cutoffIssue && h('p', { role: 'status', className: 'dc-report-message' }, cutoffIssue),
        !usableCalculationSnapshot &&
          h(
            'p',
            { role: 'status', 'aria-label': '计算快照状态', className: 'dc-report-message' },
            snapshotStatus,
          ),
        !busy &&
          syncStatus === 'failed' &&
          activeSource === 'business' &&
          !error &&
          h('p', { role: 'alert', className: 'sp-error' }, '发货数据同步失败'),
        !busy &&
          needsRefresh &&
          activeSource === 'business' &&
          h(
            'p',
            { role: 'status' },
            '原快照未使用产销日计划的最新取数口径，请重新同步实际发货，核对期初、月下单、已备、未备和近30天日均。',
          ),
        excluded.length > 0 &&
          h(
            'p',
            { className: 'dc-report-message', style: { textWrap: 'pretty' } },
            `月初库存采用产销日计划的期初可用库存。全国合计按产品清单统计。筛选前，清单外 ${excluded.length} 条基地产品记录未计入。`,
            excludedTotals.map(([field, text], index) =>
              h(
                'span',
                { key: field, style: { whiteSpace: 'nowrap' } },
                text,
                index === excludedTotals.length - 1 ? '。' : '、',
              ),
            ),
          ),
        error && h('p', { role: 'alert', className: 'sp-error' }, error),
        searchTerm && !visibleRows.length && h('p', { role: 'status' }, '主表中没有匹配的单品'),
        coefficientCategories.length > 0 &&
          h(
            'details',
            { className: 'mps-report-details' },
            h('summary', {}, '大类发运系数'),
            coefficientPeriods?.elapsed &&
              h(
                'div',
                { className: 'dc-toolbar dc-report-filters mps-disclosure-toolbar' },
                h(
                  CalculationHelp,
                  { title: '大类发运系数口径说明' },
                  h(
                    'p',
                    null,
                    `按 BI 发运日期统计。上月已过区间 ${coefficientPeriods.elapsed.start} 至 ${coefficientPeriods.elapsed.end}（${coefficientPeriods.elapsed.days} 天），未过区间 ${coefficientPeriods.remaining.start} 至 ${coefficientPeriods.remaining.end}（${coefficientPeriods.remaining.days} 天）。`,
                  ),
                ),
              ),
            h(
              'div',
              {
                className: 'dc-table-scroll',
                tabIndex: 0,
                role: 'region',
                'aria-label': '大类发运系数滚动区域',
              },
              h(
                'table',
                { 'aria-label': '大类发运系数' },
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    ...[
                      '大类',
                      '已过区间发货量（件）',
                      '未过区间发货量（件）',
                      '系数',
                      '取值依据',
                    ].map((label) => h('th', { key: label, scope: 'col' }, label)),
                  ),
                ),
                h(
                  'tbody',
                  {},
                  ...coefficientCategories.map((category) => {
                    const coefficient = coefficients.get(category) ?? defaultCoefficient;
                    return h(
                      'tr',
                      { key: category },
                      h('th', { scope: 'row' }, category),
                      h('td', {}, coefficient.elapsed == null ? '—' : display(coefficient.elapsed)),
                      h(
                        'td',
                        {},
                        coefficient.remaining == null ? '—' : display(coefficient.remaining),
                      ),
                      h('td', {}, displayFactor(coefficient.factor)),
                      h('td', {}, coefficient.reason || '未过区间日均 ÷ 已过区间日均'),
                    );
                  }),
                ),
              ),
            ),
          ),
        h(
          'div',
          {
            className: 'dc-table-scroll sp-scroll',
            ref: shipmentTableRef,
            tabIndex: 0,
            role: 'region',
            'aria-label': '本月预估发货明细滚动区域',
          },
          h(
            'table',
            {
              className: 'sp-table',
              'data-compact': compact ? 'true' : undefined,
              'aria-label': '本月预估发货明细',
            },
            h('colgroup', null, h('col', { style: { width: 'var(--sp-row-header-width)' } })),
            ...visibleGroups.map(([label, columns]) =>
              h(
                'colgroup',
                { key: label },
                ...(columns === productColumns
                  ? columns.map(([key, , width]) =>
                      h('col', {
                        key,
                        style: {
                          width: compact
                            ? width
                            : `min(${width}px, var(--sp-product-space) * ${width} / ${productWidth})`,
                        },
                      }),
                    )
                  : columns.map((field) =>
                      h('col', {
                        key: field,
                        style: {
                          width:
                            compact && keyFields.includes(field)
                              ? 'var(--sp-key-column-width)'
                              : 'var(--sp-metric-width)',
                        },
                      }),
                    )),
              ),
            ),
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h(
                  'th',
                  { rowSpan: 2, scope: 'col' },
                  compact ? '范围 / 单品' : '全国 / 基地 / 大类 / 物料组 / 单品',
                ),
                ...visibleGroups.map(([label, columns]) =>
                  h('th', { key: label, colSpan: columns.length, scope: 'colgroup' }, label),
                ),
              ),
              h(
                'tr',
                {},
                ...visibleGroups.flatMap(([, columns]) =>
                  columns === productColumns
                    ? productHeaders(h)
                    : columns.map((field) => {
                        const name = names[fields.indexOf(field)];
                        const editable = field === 'fin' || field === 'remaining';
                        return h(
                          'th',
                          { key: field, scope: 'col' },
                          editable
                            ? h(
                                'button',
                                {
                                  className: 'sp-column-formula',
                                  onClick: () => explain(national, field, '全国合计'),
                                },
                                name,
                              )
                            : name,
                        );
                      }),
                ),
              ),
            ),
            h(
              'tbody',
              {},
              renderRow(
                national,
                '全国合计',
                toggleLabel(
                  shipmentBranch('全国合计'),
                  '全国合计',
                  '全国合计',
                  new Set(categoryRows.map((row) => row.code)).size,
                ),
                'sp-total',
              ),
              ...shipmentHierarchy(national, '全国合计'),
              ...groups.flatMap((group) => [
                renderRow(
                  group,
                  group.who,
                  toggleLabel(
                    shipmentBranch(group.who),
                    group.who,
                    group.who,
                    group.children.length,
                  ),
                  'sp-base',
                ),
                ...shipmentHierarchy(group, group.who),
              ]),
            ),
          ),
        ),
        h(
          'details',
          {
            className: 'sp-method sp-issue-report mps-report-details',
            ref: issueReportRef,
            onToggle: (event) => setIssuesOpen(event.currentTarget.open),
          },
          h('summary', {}, '发货与库存异常报告'),
          h(
            'button',
            {
              className: 'mps-download',
              disabled: batch.pendingCount > 0 || !stockIssues.length || busy,
              onClick: () =>
                downloadCsv(`MPS-${draft.month}-发货与库存异常.csv`, issueColumns, stockIssues),
            },
            '下载发货与库存异常',
          ),
          issuesOpen &&
            h(
              react.Fragment,
              null,
              sourceKind === 'business' &&
                !(business.sourceRecords ?? business.rows).length &&
                h('p', {}, '该取数区间没有库存日报记录'),
              business?.metadata.omittedRows > 0 &&
                h(
                  'p',
                  {},
                  `源数据${business.metadata.omittedRows}条缺基地或产品编码，或基地不在本表范围，未并入明细`,
                ),
              business?.metadata.missingDimensions > 0 &&
                h(
                  'p',
                  {},
                  `源数据${business.metadata.missingDimensions}条产品名称、系列或品项缺失或冲突，保留数量与源状态`,
                ),
              business?.metadata.incompleteRows > 0 &&
                h(
                  'p',
                  {},
                  `源数据${business.metadata.incompleteRows}个单品的来源记录不完整，请查看发货与库存异常报告`,
                ),
              business?.metadata.duplicateRows > 0 &&
                h(
                  'p',
                  {},
                  `源数据${business.metadata.duplicateRows}个单品有重复日期，相关输入未采用`,
                ),
              business?.metadata.recentStatus === 'insufficient-days' &&
                h('p', {}, '截止日前本月不足三天，近三天日均未提供'),
              h(
                ReportPage,
                { stateKey: 'shipmentIssues', label: '发货与库存异常', rows: stockIssues },
                (pageRows) =>
                  h(
                    'div',
                    {
                      className: 'dc-table-scroll',
                      tabIndex: 0,
                      role: 'region',
                      'aria-label': '发货与库存异常报告滚动区域',
                    },
                    h(
                      'table',
                      { 'aria-label': '发货与库存异常报告' },
                      h(
                        'thead',
                        {},
                        h(
                          'tr',
                          {},
                          issueDisplayColumns.map((column) =>
                            h(
                              'th',
                              { key: column, scope: 'col', 'data-product': productColumn(column) },
                              column,
                            ),
                          ),
                        ),
                      ),
                      h(
                        'tbody',
                        {},
                        pageRows.map((issue, index) =>
                          h(
                            'tr',
                            { key: index },
                            issueDisplayColumns.map((column) =>
                              h(
                                'td',
                                { key: column, 'data-product': productColumn(column) },
                                column === '产品编码'
                                  ? h(
                                      'button',
                                      {
                                        className: 'sp-issue-sku',
                                        'aria-label': `定位 ${issue.基地} ${issue.产品编码}`,
                                        onClick: () => {
                                          setSkuSearch(issue.产品编码);
                                          setLocatedSku({ base: issue.基地, code: issue.产品编码 });
                                        },
                                      },
                                      issue.产品编码,
                                    )
                                  : issue[column],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
              ),
              !stockIssues.length && h('p', {}, '当前范围无发货或库存异常'),
            ),
        ),
        !rows.length && h('p', { className: 'dc-empty' }, '暂无数据'),
      ),
      formulas,
    );
  };
}
