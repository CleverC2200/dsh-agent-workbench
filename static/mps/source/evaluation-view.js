import {
  createTargetInventoryBalanceRows,
  ratioColumns,
  ratioFields,
  targetInventoryRatio,
  targetInventorySheet,
} from './target-inventory-ratio.js';
import { createReportDashboard } from './report-dashboard.js';
import { downloadReport } from './report-html.js';
import { renderFactoryReport } from './factory-report.js';
import { displayMonth } from './month-display.js';
import { createProductNameLookup } from './source-projections.js';
import { capacityPercent } from './capacity-metrics.js';
import { downloadWorkbook } from './workbook.js';
import { createCalculationHelp } from './calculation-help.js';
import { renderTablePagination } from './report-page.js';
import {
  sortBusinessRows,
  compareBusinessValues,
  createTablePresentation,
} from './table-presentation.js';
import {
  createExternalDemand,
  externalDemandGroups,
  externalDemandIndex,
  externalDemandSheets,
} from './external-demand.js';
import { createCapacityScopeView } from './capacity-scope-view.js';
import { delistedDownloadColumns, delistedDownloadFields } from './delisted-report.js';
import { useStepViewField } from './step-view-state.js';
import { demandBasisLabel } from './festival-demand.js';
import { createGapDistribution } from './gap-distribution.js';
import { createCapacityReport } from './capacity-report-view.js';
import {
  turnoverDaysSources,
  inventoryDependencyFields,
  inventoryDependencyColumns,
} from './inventory-target-view.js';

const baseSkuKey = (row) => JSON.stringify([row.base, row.code]);
const valid = (value) => typeof value === 'number' && Number.isFinite(value);
const displayValue = (row, field) =>
  field === 'mainPlan' && row.mainPlan === 0 && row.planMissing.length ? null : row[field];
const reportMissing = (row) => row.reportMissing ?? row.planMissing;
const reportStatus = (row) => {
  const missing = reportMissing(row).join('；');
  const status = missing || (row.unfulfilled > 0 ? '供应受限，未满足量已单列' : '已评估');
  const result =
    row.reportIssueKinds?.includes('下市品人工修正按0') && !status.includes('下市品人工修正按0')
      ? `${status}；下市品人工修正按0`
      : status;
  const supply =
    row.supplyMode === 'odm' || row.odmArrival > 0
      ? `${result}；ODM按常规产能后的剩余需求估算，供方能力及实际到货未验证`
      : result;
  return row.safetyDaysSource === 'missing-turnover-days-zero'
    ? `${supply}；源周转天数待补，默认按0天`
    : supply;
};
const fields = [
  'openingInventory',
  'demand',
  'requiredProduction',
  'projectedClosing',
  'requiredProductionTons',
];

function previewValue(value, rowLimit) {
  if (typeof value === 'string') return value.length > 200 ? value.slice(0, 200) + '…' : value;
  if (Array.isArray(value))
    return value.slice(0, rowLimit).map((item) => previewValue(item, rowLimit));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => [
        [key, previewValue(item, rowLimit)],
        ...(Array.isArray(item) && item.length > rowLimit ? [[key + 'Total', item.length]] : []),
      ]),
    );
  return value;
}

export function workflowContextPreview(value) {
  for (const rowLimit of [10, 5, 2, 1, 0]) {
    const preview = { ...previewValue(value, rowLimit), previewRowsPerGroup: rowLimit };
    if (JSON.stringify(preview).length < 60000 || rowLimit === 0) return preview;
  }
}

export function summarizeEvaluation(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.month, row.base]);
    if (!groups.has(key))
      groups.set(key, { month: row.month, base: row.base, rows: [], metrics: {} });
    groups.get(key).rows.push(row);
  }
  for (const group of groups.values()) {
    for (const field of fields) {
      const values = group.rows.map((row) => row[field]).filter(valid);
      group.metrics[field] = {
        value: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
        known: values.length,
        missing: group.rows.length - values.length,
      };
    }
  }
  return [...groups.values()].sort(
    (a, b) => a.month.localeCompare(b.month) || compareBusinessValues('base', a.base, b.base),
  );
}

export function planContext(plan, visible, { base, month }) {
  const ids = new Set(visible.map((row) => row.id));
  const fields = [
    'id',
    'month',
    'base',
    'code',
    'name',
    'category',
    'group',
    'demand',
    'openingInventory',
    'targetInventory',
    'requiredProduction',
    'mainPlan',
    'supplyMode',
    'oemRequest',
    'oemRequestTons',
    'odmArrival',
    'odmArrivalTons',
    'transferIn',
    'transferOut',
    'closingInventory',
    'fulfilledDemand',
    'fulfillment',
    'unfulfilled',
  ];
  const resources = plan.resourceSchedules.filter(
    (row) => (!base || row.base === base) && (!month || row.month === month),
  );
  const transfers = plan.transfers.filter(
    (row) => (!base || row.from === base || row.to === base) && (!month || row.month === month),
  );
  return {
    scopeStatus: plan.partial ? 'partial' : 'in-scope',
    excludedShipmentCount: plan.excludedShipments?.length ?? 0,
    summary: plan.summary,
    sources: plan.sources,
    rows: plan.rows
      .filter((row) => ids.has(row.id))
      .slice(0, 25)
      .map((row) => ({
        ...Object.fromEntries(fields.map((field) => [field, row[field]])),
        missing: reportMissing(row)
          .slice(0, 3)
          .map((reason) => reason.slice(0, 200)),
        missingCount: reportMissing(row).length,
        issueKinds: row.reportIssueKinds,
        supplyTags: row.supplyTags,
      })),
    resources: resources.slice(0, 25),
    resourceTotal: resources.length,
    transfers: transfers.slice(0, 25),
    transferTotal: transfers.length,
    odmSchedules: (plan.odmSchedules ?? [])
      .filter((row) => !month || row.month === month)
      .slice(0, 25),
    odmBasis: 'ODM默认计划到货量按件/月估算，不代表已验证的供方产能或实际到货',
    preview: '单品按当前页，资源与调拨最多25条；完整数据在页面和导出中查看',
  };
}

export function createEvaluationOverview(react, { downloadCsv, Dialog }) {
  const preparedPlans = new WeakMap();
  const filteredPlans = new WeakMap();
  const anomalySelections = new WeakMap();
  const GapDistribution = createGapDistribution(react);
  const CapacityReport = createCapacityReport(react, { downloadCsv, Dialog });
  const CapacityScopeView = createCapacityScopeView(react);
  const CalculationHelp = createCalculationHelp(react);
  const { useSkuLabel } = createTablePresentation(react);
  const h = react.createElement;
  const external = createExternalDemand(react);
  const plannedFields = [
    'demand',
    'openingInventory',
    'mainPlan',
    'odmArrival',
    'transferIn',
    'transferOut',
    'targetInventory',
    'closingInventory',
    'unfulfilled',
  ];
  const labels = [
    '需求数量',
    '期初库存',
    '内部实际排产量',
    'ODM默认计划到货量',
    '调入',
    '调出',
    '目标期末库存',
    '实际期末库存',
    '未满足供应量',
  ];
  const balancePriority = ['demand', 'closingInventory', 'unfulfilled'];
  const balanceRemaining = plannedFields.filter((field) => !balancePriority.includes(field));
  const known = (rows, read) => {
    let sum = 0;
    let count = 0;
    for (const row of rows) {
      const value = read(row);
      if (!valid(value)) continue;
      sum += value;
      count++;
    }
    return { value: count ? sum : null, missing: rows.length - count };
  };
  const balanceSummaries = new WeakMap();
  const balanceSummary = (rows, field) => {
    if (!balanceSummaries.has(rows)) balanceSummaries.set(rows, new Map());
    const fields = balanceSummaries.get(rows);
    if (!fields.has(field))
      fields.set(
        field,
        known(rows, (row) => displayValue(row, field)),
      );
    return fields.get(field);
  };
  const ReportDashboard = react.memo(createReportDashboard(react, balanceSummary));
  return function EvaluationOverview({
    reportAppendix,
    reportSections,
    view,
    step,
    draft,
    currentEvaluation,
    storageError,
    loadingSavedResult,
    stale,
    executing,
    saving = false,
    preparingInputs = false,
    error,
    onExecute,
    getReferenceSheet,
    filters,
    table,
    card,
    numberText: formatNumber,
  }) {
    const boardRef = react.useRef(null);
    const referenceName = react.useMemo(
      () => createProductNameLookup(draft.products),
      [draft.products],
    );
    const numberText = (value, percent = false, decimals) =>
      percent ? capacityPercent(value) : formatNumber(value, false, decimals);
    const [trace, setTrace] = react.useState(null);
    const [reportExpanded, setReportExpanded] = useStepViewField(
      react,
      view,
      'EvaluationOverview.reportExpanded',
      {},
    );
    const [detailPages, setDetailPages] = useStepViewField(
      react,
      view,
      'EvaluationOverview.detailPages',
      {},
    );
    const [expanded, setExpanded] = useStepViewField(
      react,
      view,
      'EvaluationOverview.expanded',
      {},
    );
    const disclosureNodes = react.useRef(new Map());
    const problemOrigin = react.useRef(null);
    const [anomalyKind, setAnomalyKind] = useStepViewField(
      react,
      view,
      'EvaluationOverview.anomalyKind',
      '',
    );
    const [reportOpen, setReportOpen] = react.useState(null);
    const [detailSelection, setDetailSelection] = useStepViewField(
      react,
      view,
      'EvaluationOverview.detailSelection',
      {},
    );
    const [issueKind, setIssueKind] = useStepViewField(
      react,
      view,
      'EvaluationOverview.issueKind',
      '',
    );
    const [causeGroupId, setCauseGroupId] = useStepViewField(
      react,
      view,
      'EvaluationOverview.causeGroupId',
      '',
    );
    const plan = currentEvaluation?.result.plan;
    const skuLabel = useSkuLabel();
    const delistedPairs = react.useMemo(
      () => new Set(plan?.rows.filter((row) => row.delisted).map(baseSkuKey)),
      [plan],
    );
    const isDelisted = (row) => delistedPairs.has(baseSkuKey(row)) || skuLabel(row) === '下市';
    const festival = currentEvaluation?.result.categoryComputation?.festival;
    const stamp = currentEvaluation?.at;
    const inputScope = JSON.stringify([
      stamp,
      filters.month,
      filters.base,
      filters.category,
      filters.search,
      filters.onlyMissing,
    ]);
    const [shownInput, setShownInput] = useStepViewField(
      react,
      view,
      'EvaluationOverview.input',
      inputScope,
    );
    react.useEffect(() => {
      if (shownInput === inputScope) return;
      setShownInput(inputScope);
      setTrace(null);
      setReportExpanded({});
      setReportOpen(null);
      setDetailSelection({});
      setDetailPages({});
      setIssueKind('');
    }, [inputScope, shownInput, setShownInput]);
    const {
      physicalRows,
      orderedDemandRows,
      searchValues,
      rowKeys,
      issueKeys,
      scopedIssues,
      issuesByKey,
      issueOrder,
    } = react.useMemo(() => {
      if (!plan)
        return {
          physicalRows: [],
          orderedDemandRows: [],
          searchValues: new Map(),
          rowKeys: new Map(),
          issueKeys: new Map(),
          scopedIssues: [],
          issuesByKey: new Map(),
          issueOrder: new Map(),
        };
      if (preparedPlans.has(plan)) return preparedPlans.get(plan);
      const rows = [...plan.rows];
      const rowKey = (row) => JSON.stringify([row.month, row.base, row.code]);
      const demandKeys = new Set(rows.map(rowKey));
      const rowsById = new Map();
      for (const row of rows) if (!rowsById.has(row.id)) rowsById.set(row.id, row);
      const donorPairs = new Map();
      for (const item of plan.allocations) {
        const key = rowKey(item);
        if (demandKeys.has(key)) continue;
        const donor = donorPairs.get(key) ?? {
          ...rowsById.get(item.rowId),
          id: key,
          month: item.month,
          base: item.base,
          demand: null,
          openingInventory: null,
          mainPlan: 0,
          transferIn: 0,
          transferOut: 0,
          targetInventory: null,
          nextMonthDemand: null,
          closingInventory: null,
          unfulfilled: null,
          planMissing: ['仅调拨承接生产，未取得本基地需求与库存'],
        };
        donor.mainPlan += item.quantity;
        donor.transferOut += item.quantity;
        donorPairs.set(key, donor);
      }
      const physicalRows = sortBusinessRows([...rows, ...donorPairs.values()]);
      const orderedDemandRows = donorPairs.size
        ? physicalRows.filter((row) => demandKeys.has(rowKey(row)))
        : physicalRows;
      const scopedIssues = (plan.reportIssues ?? []).filter((row) => demandKeys.has(rowKey(row)));
      const prepared = {
        scopedIssues,
        issuesByKey: Map.groupBy(scopedIssues, rowKey),
        issueOrder: new Map(scopedIssues.map((row, index) => [row, index])),
        physicalRows,
        orderedDemandRows,
        searchValues: new Map(
          physicalRows.map((row) => [
            row,
            [row.code, row.name, row.series, row.group].map((value) => String(value ?? '')),
          ]),
        ),
        rowKeys: new Map(rows.map((row) => [row, rowKey(row)])),
        issueKeys: new Map((plan.reportIssues ?? []).map((row) => [row, rowKey(row)])),
      };
      preparedPlans.set(plan, prepared);
      return prepared;
    }, [plan]);
    const previousSelection = react.useRef(null);
    const { reportRows, demandRows } = react.useMemo(() => {
      const matches = (row) =>
        (!filters.month || row.month === filters.month) &&
        (!filters.base || row.base === filters.base) &&
        (!filters.category || row.category === filters.category) &&
        (!filters.search ||
          searchValues.get(row).some((value) => value.includes(filters.search))) &&
        (!filters.onlyMissing ||
          row.planMissing.length ||
          row.unfulfilled > 0 ||
          row.reportIssueKinds?.length);
      const select = (rows, previous) => {
        const selected = rows.filter(matches);
        if (selected.length === rows.length) return rows;
        return previous?.length === selected.length &&
          selected.every((row, index) => row === previous[index])
          ? previous
          : selected;
      };
      const previous = previousSelection.current?.plan === plan ? previousSelection.current : null;
      const reportRows = select(physicalRows, previous?.reportRows);
      const demandRows =
        physicalRows === orderedDemandRows
          ? reportRows
          : select(orderedDemandRows, previous?.demandRows);
      const selection = { plan, reportRows, demandRows };
      previousSelection.current = selection;
      return selection;
    }, [
      plan,
      physicalRows,
      orderedDemandRows,
      searchValues,
      filters.month,
      filters.base,
      filters.category,
      filters.search,
      filters.onlyMissing,
    ]);
    const { issues, issueKinds, issuesByRow, reportGroups } = react.useMemo(() => {
      if (filteredPlans.has(reportRows)) return filteredPlans.get(reportRows);
      const issues =
        demandRows === orderedDemandRows
          ? scopedIssues
          : [...new Set(demandRows.map((row) => rowKeys.get(row)))]
              .flatMap((key) => issuesByKey.get(key) ?? [])
              .sort((left, right) => issueOrder.get(left) - issueOrder.get(right));
      const issueKinds = [
        ...new Set([
          '下市品人工修正按0',
          '缺产线产能',
          '缺调拨关系',
          '缺件吨系数',
          ...issues.map((row) => row.kind),
        ]),
      ];
      const issuesByRow = Map.groupBy(issues, (row) => issueKeys.get(row));
      const reportGroups = [
        ...[...Map.groupBy(reportRows, (row) => row.month).values()].map((rows) => ({
          month: rows[0].month,
          base: '全国',
          rows,
        })),
        ...[...Map.groupBy(reportRows, (row) => (row.base === '濮阳' ? '郑州' : row.base))].flatMap(
          ([base, baseRows]) =>
            [...Map.groupBy(baseRows, (row) => row.month).values()].map((rows) => ({
              month: rows[0].month,
              base: rows.some((row) => row.base === '濮阳') ? '郑州（含濮阳）' : base,
              rows,
            })),
        ),
      ];
      const prepared = { issues, issueKinds, issuesByRow, reportGroups };
      filteredPlans.set(reportRows, prepared);
      return prepared;
    }, [
      reportRows,
      demandRows,
      orderedDemandRows,
      scopedIssues,
      issuesByKey,
      issueOrder,
      rowKeys,
      issueKeys,
    ]);
    const { selectedIssues, causeGroups, causeIds, causes, groupsByCause } = react.useMemo(() => {
      const selectedIssues = issueKind ? issues.filter((row) => row.kind === issueKind) : issues;
      const selectedCauseGroupIds = new Set(selectedIssues.map((row) => row.causeGroupId));
      const causeGroups = (plan?.reportCauseGroups ?? []).filter((group) =>
        selectedCauseGroupIds.has(group.id),
      );
      const causeIds = new Set(causeGroups.flatMap((group) => group.causeIds));
      const causes = (plan?.reportCauses ?? []).filter((cause) => causeIds.has(cause.id));
      const groupsByCause = new Map();
      for (const group of causeGroups)
        for (const id of group.causeIds) {
          const groups = groupsByCause.get(id) ?? [];
          groups.push(group.id);
          groupsByCause.set(id, groups);
        }
      return { selectedIssues, causeGroups, causeIds, causes, groupsByCause };
    }, [issues, issueKind, plan]);
    const selectedCauseGroup = causeGroups.find((group) => group.id === causeGroupId);
    const displayedCauseIds = selectedCauseGroup ? new Set(selectedCauseGroup.causeIds) : causeIds;
    const displayedCauses = causes.filter((cause) => displayedCauseIds.has(cause.id));
    const detailLevels = (inputRows, national) => {
      const rows = sortBusinessRows(inputRows, ['category', 'group', 'code', 'base', 'month']);
      return [
        ...[...Map.groupBy(rows, (row) => row.category).values()].map((items) => ({
          level: '大类',
          category: items[0].category,
          rows: items,
        })),
        ...[...Map.groupBy(rows, (row) => JSON.stringify([row.category, row.group])).values()].map(
          (items) => ({
            level: '物料组',
            category: items[0].category,
            group: items[0].group,
            rows: items,
          }),
        ),
        ...[
          ...Map.groupBy(rows, (row) =>
            JSON.stringify([row.category, row.group, row.code, national ? '' : row.base]),
          ).values(),
        ].map((items) => ({
          level: 'SKU',
          category: items[0].category,
          group: items[0].group,
          code: items[0].code,
          name: items[0].name,
          rows: items,
        })),
      ];
    };
    const downloadBalanceLevels = () => {
      const bySku = externalDemandIndex(externalGroups);
      const metrics = [
        'ODM需求件数',
        'ODM需求吨数',
        'OEM需求件数',
        'OEM需求吨数',
        '转OEM净需求件数',
        '转OEM净需求吨数',
      ];
      downloadCsv(
        `${draft.month}-产销存分层汇总及明细.csv`,
        [
          '月份',
          '基地',
          '粒度',
          '大类',
          '物料组',
          '产品编码',
          '产品名称',
          ...(festival ? ['推算口径'] : []),
          ...metrics,
          ...ratioColumns,
          ...labels.flatMap((label) => [label, `${label}待补数`, `${label}完整性`]),
        ],
        reportGroups.flatMap((scope) =>
          [
            { level: '合计', rows: scope.rows },
            ...detailLevels(scope.rows, scope.base === '全国'),
          ].map((entry) => ({
            月份: scope.month,
            基地: scope.base,
            粒度: entry.level,
            大类: entry.category,
            物料组: entry.group,
            产品编码: entry.code,
            产品名称: entry.name,
            推算口径: demandBasisLabel(festival, scope.month, entry.category),
            ...ratioFields(
              scope.month,
              entry.rows.filter((row) => rowKeys.has(row)),
            ),
            ...Object.fromEntries(
              metrics.map((field) => {
                const data = entry.rows.map(bySku).filter((item) => item && field in item);
                return [
                  field,
                  data.length && data.every((item) => Number.isFinite(item[field]))
                    ? data.reduce((sum, item) => sum + item[field], 0)
                    : null,
                ];
              }),
            ),
            ...Object.fromEntries(
              plannedFields.flatMap((field, index) => {
                const data = known(entry.rows, (row) => row[field]);
                return [
                  [labels[index], data.value],
                  [`${labels[index]}待补数`, data.missing],
                  [
                    `${labels[index]}完整性`,
                    data.missing ? (data.value === null ? '未知' : '已知小计') : '完整',
                  ],
                ];
              }),
            ),
          })),
        ),
      );
    };
    const metric = (rows, field) => {
      const data = balanceSummary(rows, field);
      if (field === 'mainPlan' && data.value === null)
        return h('span', { className: 'wf-result-pending' }, '待评估');
      return h(
        'span',
        {
          className: 'wf-summary-value',
          title: data.missing
            ? `${data.missing}项缺失${data.value === null ? '' : '，当前为已知小计'}`
            : undefined,
        },
        numberText(data.value),
        data.missing && data.value !== null
          ? h('sup', { 'aria-label': '已知小计，含缺项' }, '*')
          : null,
      );
    };
    const paginate = (name, columns, rows, key, render = (row) => row) => {
      const page = Math.min(detailPages[key] ?? 0, Math.max(0, Math.ceil(rows.length / 25) - 1));
      return h(
        react.Fragment,
        null,
        table(name, columns, rows.slice(page * 25, (page + 1) * 25).map(render)),
        renderTablePagination(h, {
          label: name,
          page,
          total: rows.length,
          onPageChange: (next) => setDetailPages({ ...detailPages, [key]: next }),
        }),
      );
    };
    const disclosure = (name, count, body, controls) =>
      h(
        'details',
        {
          className: 'wf-plan-disclosure mps-report-details',
          ref: (node) => {
            if (node) disclosureNodes.current.set(name, node);
            else disclosureNodes.current.delete(name);
          },
          open: Boolean(expanded[name]),
          onToggle: (event) => {
            if (event.target === event.currentTarget)
              setExpanded((value) => ({ ...value, [name]: event.currentTarget.open }));
          },
        },
        h(
          'summary',
          { tabIndex: 0 },
          name,
          count === null ? null : h('span', { className: 'dc-count' }, `${count}条`),
        ),
        expanded[name] &&
          h(
            react.Fragment,
            null,
            controls &&
              h(
                'div',
                { className: 'dc-toolbar dc-report-filters mps-disclosure-toolbar wf-filters' },
                controls,
              ),
            body(),
          ),
      );
    const active = Boolean(plan?.summary.totalRows && !stale && !executing && !error);
    const waitingForFirstResult = preparingInputs && !plan;
    const status = loadingSavedResult
      ? '正在读取上次评估结果'
      : waitingForFirstResult
        ? '正在准备需求、发货与库存输入'
        : executing
          ? saving
            ? '计算已完成，正在保存到本机'
            : '正在评估当前版本'
          : error
            ? error.includes('已取消')
              ? '本轮评估已取消，请重新评估'
              : plan
                ? '本次评估失败，当前展示上次结果'
                : '本次评估失败'
            : !plan
              ? '尚未评估'
              : stale
                ? '输入已变化，需重新评估'
                : plan.partial && plan.status === 'complete'
                  ? '参与范围内已完成求解，待定单品仍需补齐'
                  : plan.status === 'complete'
                    ? '已完成求解'
                    : plan.summary.evaluatedRows
                      ? '部分可评估，缺项已单列'
                      : plan.summary.totalRows
                        ? '暂无单品月份满足排产条件，缺项待补'
                        : '缺需求单品范围，尚未生成排产';
    const externalGroups = react.useMemo(
      () => externalDemandGroups(plan?.capacityReport, {}, demandRows),
      [plan, demandRows],
    );
    const exportPlan = () =>
      downloadWorkbook(
        `${draft.month}-${step === 'report' ? '产销存结果' : '求解结果'}.xlsx`,
        async ({ signal, onProgress }) => {
          const inputRows = active ? reportRows : [];
          const rows = [];
          for (let start = 0; start < inputRows.length; start += 128) {
            signal.throwIfAborted();
            rows.push(
              ...inputRows.slice(start, start + 128).map((row) => ({
                评估版本: draft.name,
                计算范围: plan.partial ? '部分可计算，待定单品已排除' : '当前参与范围',
                排除单品记录数: plan.excludedShipments?.length ?? 0,
                结果时间: stamp,
                月份: row.month,
                ...(festival
                  ? { 推算口径: demandBasisLabel(festival, row.month, row.category) }
                  : {}),
                基地: row.base,
                大类: row.category,
                系列: row.series,
                物料组: row.group,
                产品编码: row.code,
                产品名称: row.name,
                历史参考物料编码: row.historyCode || row.code,
                历史参考物料名称: referenceName(row.historyCode || row.code),
                历史源数量: row.historyReferenceQuantity,
                自身历史源数量: row.historyOwnQuantity,
                自身历史源记录数: row.historyOwnRows,
                替换品历史源记录数: row.historyReferenceRows,
                历史合计数量: row.historyQuantity,
                替换系数: row.historyCode
                  ? row.historyFactor === undefined
                    ? 1
                    : row.historyFactor
                  : '',
                ...Object.fromEntries(
                  plannedFields.map((field, index) => [
                    labels[index],
                    step === 'report' ? displayValue(row, field) : row[field],
                  ]),
                ),
                ...delistedDownloadFields(row),
                期初库存来源: row.openingInventorySource,
                既有库存变动来源: row.inventoryMovementSource,
                既有库存变动状态: row.inventoryMovementState,
                需求已满足量: row.fulfilledDemand,
                转OEM净需求件数: row.oemRequest,
                转OEM净需求吨数: row.oemRequestTons,
                OEM待核原因: row.oemReason,
                ODM默认计划到货吨数: row.odmArrivalTons,
                ODM估算说明: row.odmBasis,
                供应满足率: row.fulfillment,
                有效目标周转天数: row.safetyDays,
                周转天数口径: turnoverDaysSources[row.safetyDaysSource],
                源目标周转天数: row.turnoverPolicy?.sourceDays,
                ...inventoryDependencyFields(row),
                状态: reportStatus(row),
                问题分类: row.reportIssueKinds?.join('；'),
                来源标签: row.supplyTags,
                标签所属月: row.supplySourceMonth,
                异常说明: (issuesByRow.get(JSON.stringify([row.month, row.base, row.code])) ?? [])
                  .map((issue) => issue.reason)
                  .join('；'),
                需人工补齐: [
                  ...new Set(
                    (issuesByRow.get(JSON.stringify([row.month, row.base, row.code])) ?? []).map(
                      (issue) => issue.action,
                    ),
                  ),
                ].join('；'),
              })),
            );
            onProgress(
              `整理导出字段 ${Math.min(start + 128, inputRows.length)}/${inputRows.length} 行`,
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          signal.throwIfAborted();
          const sheets = [];
          if (rows.length)
            sheets.push({
              name: step === 'report' ? '产销存结果' : '求解结果',
              columns: [
                '评估版本',
                '计算范围',
                '排除单品记录数',
                '结果时间',
                '月份',
                ...(festival ? ['推算口径'] : []),
                '基地',
                '大类',
                '系列',
                '物料组',
                '产品编码',
                '产品名称',
                '历史参考物料编码',
                '历史参考物料名称',
                '历史源数量',
                '自身历史源数量',
                '自身历史源记录数',
                '替换品历史源记录数',
                '历史合计数量',
                '替换系数',
                ...labels,
                ...delistedDownloadColumns,
                '期初库存来源',
                '既有库存变动来源',
                '需求已满足量',
                '转OEM净需求件数',
                '转OEM净需求吨数',
                'OEM待核原因',
                'ODM默认计划到货吨数',
                'ODM估算说明',
                '供应满足率',
                '有效目标周转天数',
                '周转天数口径',
                '源目标周转天数',
                ...inventoryDependencyColumns,
                '状态',
                '问题分类',
                '来源标签',
                '标签所属月',
                '异常说明',
                '需人工补齐',
              ],
              rows,
            });
          if (active) sheets.push(...externalDemandSheets(externalGroups));
          if (step === 'report' && rows.length && demandRows.length)
            sheets.push(
              targetInventorySheet(
                Array.from(
                  Map.groupBy(demandRows, (row) => row.month),
                  ([month, records]) => targetInventoryRatio(month, records),
                ),
              ),
            );
          if (getReferenceSheet) sheets.push(await getReferenceSheet({ signal, onProgress }));
          return sheets;
        },
      );
    const formula = (row, field) => {
      const value = (item) => (item == null ? '未提供' : String(item));
      const missing = reportMissing(row).join('；');
      const explanation =
        field === 'closingInventory'
          ? `可用量=${value(row.openingInventory)}+既有生产入库${value(row.existingProductionInbound)}+既有在途入库${value(row.existingInTransitInbound)}+本期新增生产${value(row.mainPlan)}+${value(row.odmArrival)}+${value(row.transferIn)}-${value(row.transferOut)}；扣除本期发货${value(row.fulfilledDemand)}，期末=${value(row.closingInventory)}。未满足需求单列，不自动修改下月原需求。`
          : field === 'odmArrival'
            ? `ODM默认计划到货量按件/月估算：单基地净缺口=max(0,有效需求+目标期末库存-可用期初库存)；多基地按同一供方SKU月汇总净缺口，在收货点记录一次到货，后续逐段调拨。当前收货点计划到货=${value(row.odmArrival)}件。内部排产为0；${row.odmBasis || '默认估算，供方真实能力、交期及实际到货尚未验证'}。`
            : field === 'mainPlan'
              ? row.supplyMode === 'odm'
                ? '该SKU按ODM外部供应计算，内部排产量为0，不消耗内部产线产能；默认计划到货和后续调拨单列。'
                : `待生产需求=${value(row.demand)}+${value(row.targetInventory)}-${value(row.openingInventory)}，非负需求=${value(row.requiredProduction)}；同隧道优先保障其他产品，自产+OEM产品使用剩余能力，同优先级按共同满足率分配，并逐资源校验不超产能。本基地实际排产=${value(row.mainPlan)}件，调入=${value(row.transferIn)}件，未满足生产=${value(row.unfulfilled)}件。`
              : `同一求解结果：需求${value(row.demand)}，期初${value(row.openingInventory)}，目标期末${value(row.targetInventory)}，本基地排产${value(row.mainPlan)}，ODM默认计划到货${value(row.odmArrival)}，调入${value(row.transferIn)}，调出${value(row.transferOut)}，已满足需求${value(row.fulfilledDemand)}，实际期末${value(row.closingInventory)}。`;
      setTrace({
        title: `${row.base} ${row.name || row.code} · ${labels[plannedFields.indexOf(field)] || field}`,
        text:
          field === 'openingInventory' && row.openingInventorySource
            ? [
                row.openingInventorySource + '，期初 ' + value(row.openingInventory) + ' 件',
                missing,
              ]
                .filter(Boolean)
                .join('；')
            : missing || explanation,
      });
    };
    const quantityCell = (row, field) =>
      h(
        'button',
        {
          className: 'wf-number',
          onClick: () => formula(row, field),
          'aria-label': `${row.base} ${row.code} ${row.month} ${labels[plannedFields.indexOf(field)]} 求解过程`,
        },
        field === 'mainPlan' && displayValue(row, field) === null
          ? '待评估'
          : numberText(row[field]),
      );
    const reportColumnHeading = (name) =>
      name === 'ODM默认计划到货量'
        ? h(
            'span',
            { className: 'wf-odm-arrival-label', title: '按净缺口估算，实际到货待核' },
            name,
          )
        : name;
    const detail = (rows, key, national) => {
      const selection = detailSelection[key] ?? {};
      const categories = [...new Set(rows.map((row) => row.category || '分类待补'))].sort(
        (left, right) => compareBusinessValues('category', left, right),
      );
      const category = categories.includes(selection.category) ? selection.category : '';
      const categoryRows = rows.filter(
        (row) => !category || (row.category || '分类待补') === category,
      );
      const groups = [...new Set(categoryRows.map((row) => row.group || '物料组待补'))].sort(
        (left, right) => compareBusinessValues('group', left, right),
      );
      const group = groups.includes(selection.group) ? selection.group : '';
      const levels = detailLevels(
        categoryRows.filter((row) => !group || (row.group || '物料组待补') === group),
        national,
      );
      const selected = levels.filter((entry) => entry.level === 'SKU');
      const entryKey = (entry) => JSON.stringify([key, entry.level, entry.category, entry.group]);
      const categoryOpen = (value) =>
        reportExpanded[entryKey({ level: '大类', category: value })] ?? Boolean(category || group);
      const groupOpen = (entry) =>
        reportExpanded[entryKey({ ...entry, level: '物料组' })] ?? Boolean(category || group);
      const toggle = (entry) => {
        const id = entryKey(entry);
        const open = entry.level === '大类' ? categoryOpen(entry.category) : groupOpen(entry);
        const next = { ...reportExpanded, [id]: !open };
        if (entry.level === '大类' && !open)
          for (const child of levels.filter(
            (row) => row.level === '物料组' && row.category === entry.category,
          ))
            next[entryKey(child)] = true;
        setReportExpanded(next);
      };
      const visible = levels.filter(
        (entry) =>
          entry.level === '大类' ||
          (categoryOpen(entry.category) && (entry.level === '物料组' || groupOpen(entry))),
      );
      const disclosure = (entry, text) => {
        const open = entry.level === '大类' ? categoryOpen(entry.category) : groupOpen(entry);
        return h(
          'button',
          {
            type: 'button',
            className: 'wf-report-toggle',
            title: text,
            'aria-label':
              entry.level === '大类'
                ? `产销存 大类 · ${entry.category}`
                : `产销存 ${entry.category} 物料组 · ${entry.group}`,
            'aria-expanded': open,
            onClick: () => toggle(entry),
          },
          h(
            'svg',
            { viewBox: '0 0 12 12', width: 12, height: 12, 'aria-hidden': true },
            h('path', {
              d: open ? 'M2 4 L6 8 L10 4' : 'M4 2 L8 6 L4 10',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.5,
            }),
          ),
          text,
        );
      };
      return h(
        react.Fragment,
        null,
        h(
          'div',
          { className: 'wf-plan-detail-filters' },
          h(
            'label',
            null,
            '大类',
            h(
              'select',
              {
                'aria-label': '单品明细大类',
                value: category,
                onChange: (event) =>
                  setDetailSelection({
                    ...detailSelection,
                    [key]: { category: event.target.value },
                  }),
              },
              h('option', { value: '' }, '全部大类'),
              categories.map((value) => h('option', { key: value, value }, value)),
            ),
          ),
          h(
            'label',
            null,
            '物料组',
            h(
              'select',
              {
                'aria-label': '单品明细物料组',
                value: group,
                onChange: (event) =>
                  setDetailSelection({
                    ...detailSelection,
                    [key]: { category, group: event.target.value },
                  }),
              },
              h('option', { value: '' }, '全部物料组'),
              groups.map((value) => {
                const sample = categoryRows.find((row) => (row.group || '物料组待补') === value);
                return h(
                  'option',
                  { key: value, value },
                  `${value}${sample.series ? ` · ${sample.series}` : ''}`,
                );
              }),
            ),
          ),
          h(
            'span',
            null,
            `${numberText(new Set(selected.map((entry) => entry.code)).size)} 个去重单品`,
          ),
        ),
        table(
          '求解单品明细',
          [
            '粒度',
            '大类',
            '物料组',
            '产品编码',
            '产品名称',
            ...labels.map(reportColumnHeading),
            '状态',
          ],
          visible.map((entry) => [
            entry.level,
            entry.level === '大类' ? disclosure(entry, entry.category) : entry.category,
            entry.level === '物料组' ? disclosure(entry, entry.group) : entry.group,
            entry.code
              ? h(createTablePresentation(react).Code, { row: entry, participants: entry.rows })
              : entry.code,
            entry.name,
            ...plannedFields.map((field) =>
              entry.level === 'SKU' && !national
                ? quantityCell(entry.rows[0], field)
                : metric(entry.rows, field),
            ),
            entry.level === 'SKU' && !national ? reportStatus(entry.rows[0]) : '',
          ]),
        ),
        h(
          'div',
          { className: 'dc-card-foot' },
          `已展开 ${numberText(new Set(visible.filter((entry) => entry.level === 'SKU').map((entry) => entry.code)).size)} 个去重单品`,
        ),
      );
    };
    const balanceTable = () =>
      card(
        '滚动主计划与产销存',
        h(
          react.Fragment,
          null,
          h(
            'div',
            {
              className: 'dc-table-scroll wf-plan-balances',
              tabIndex: 0,
              role: 'region',
              'aria-label': '产销存汇总滚动区域',
            },
            h(
              'table',
              { 'aria-label': '产销存汇总' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  ['计划月', '基地', ...balancePriority, '状态 / 明细', ...balanceRemaining].map(
                    (field) =>
                      h(
                        'th',
                        {
                          key: field,
                          scope: 'col',
                          className: field === '状态 / 明细' ? 'wf-plan-balance-status' : undefined,
                        },
                        reportColumnHeading(labels[plannedFields.indexOf(field)] ?? field),
                      ),
                  ),
                ),
              ),
              h(
                'tbody',
                null,
                reportGroups.length
                  ? reportGroups.map((group) => {
                      const key = JSON.stringify([group.month, group.base]);
                      const missing = group.rows.filter((row) => row.planMissing.length).length;
                      const shortage = group.rows.filter((row) => row.unfulfilled > 0).length;
                      return h(
                        react.Fragment,
                        { key },
                        h(
                          'tr',
                          { className: reportOpen === key ? 'wf-plan-selected' : undefined },
                          h('td', null, displayMonth(group.month)),
                          h('td', null, group.base),
                          ...balancePriority.map((field) =>
                            h(
                              'td',
                              { key: field, className: 'wf-plan-number' },
                              metric(group.rows, field),
                            ),
                          ),
                          h(
                            'td',
                            { className: 'wf-plan-balance-status' },
                            h(
                              'span',
                              { className: 'wf-plan-row-status' },
                              missing
                                ? `${numberText(missing)} 条基地 SKU 待补`
                                : shortage
                                  ? `${numberText(shortage)} 条基地 SKU 有缺口`
                                  : '已评估',
                            ),
                            h(
                              'button',
                              {
                                className: 'dc-link',
                                'aria-expanded': reportOpen === key,
                                'aria-label':
                                  group.base === '全国'
                                    ? `${reportOpen === key ? '收起' : '展开'}全国 ${group.month}`
                                    : undefined,
                                onClick: () => setReportOpen(reportOpen === key ? null : key),
                              },
                              `${reportOpen === key ? '收起' : '展开'} ${numberText(group.rows.length)} 条基地 SKU 记录`,
                            ),
                          ),
                          ...balanceRemaining.map((field) =>
                            h(
                              'td',
                              { key: field, className: 'wf-plan-number' },
                              metric(group.rows, field),
                            ),
                          ),
                        ),
                        reportOpen === key
                          ? h(
                              'tr',
                              { className: 'wf-plan-detail-row' },
                              h(
                                'td',
                                { colSpan: labels.length + 3 },
                                h(
                                  'div',
                                  { className: 'wf-plan-detail-title' },
                                  `${displayMonth(group.month)} / ${group.base} · 单品明细`,
                                ),
                                detail(group.rows, key, group.base === '全国'),
                              ),
                            )
                          : null,
                      );
                    })
                  : h(
                      'tr',
                      null,
                      h(
                        'td',
                        { colSpan: labels.length + 3, className: 'wf-empty' },
                        '当前筛选没有计划明细',
                      ),
                    ),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'mps-report-actions' },
          h(
            'span',
            { className: 'dc-card-note' },
            reportGroups.some(({ rows }) =>
              plannedFields.some((field) => {
                const summary = balanceSummary(rows, field);
                return summary.missing > 0 && summary.value !== null;
              }),
            )
              ? '单位：件 · * 已知小计'
              : '单位：件',
          ),
          h(
            'button',
            {
              className: 'mps-download',
              type: 'button',
              disabled: !active || !reportGroups.length,
              onClick: downloadBalanceLevels,
            },
            '下载产销存分层汇总及明细',
          ),
        ),
      );

    const [factoryOpen, setFactoryOpen] = useStepViewField(
      react,
      view,
      'EvaluationOverview.factoryPlan',
      false,
    );
    const balances = () =>
      h(
        react.Fragment,
        null,
        balanceTable(),
        externalGroups.length > 0 &&
          card(
            '外部供应需求',
            h(
              react.Fragment,
              null,
              external.summary(externalGroups, table, numberText),
              h(
                'p',
                { className: 'wf-note' },
                '按第三步需求与第四步供给关系拆分。转 OEM 净需求另计库存及调拨，供方未确认前保留缺口。',
              ),
            ),
          ),
      );
    const capacityScope = () =>
      h(CapacityScopeView, {
        plan,
        month: filters.month || draft.month,
        filters,
        showOdmDemand: step === 'capacity',
        isDelisted,
        view,
        active,
        card,
        table,
        numberText,
      });
    const defaultedTurnoverRows = react.useMemo(
      () => plan?.rows.filter((row) => row.safetyDaysSource === 'missing-turnover-days-zero') ?? [],
      [plan],
    );
    const anomalyIndex = react.useMemo(() => {
      if (anomalySelections.has(demandRows)) return anomalySelections.get(demandRows);
      const byKey = new Map();
      for (const row of demandRows) {
        if (!row.planMissing.length && !(row.unfulfilled > 0) && !row.reportIssueKinds?.length)
          continue;
        const key = JSON.stringify([row.month, row.base, row.code]);
        const previous = byKey.get(key);
        byKey.set(
          key,
          previous
            ? {
                ...row,
                planMissing: [...new Set([...previous.planMissing, ...row.planMissing])],
                reportMissing: [...new Set([...reportMissing(previous), ...reportMissing(row)])],
                unfulfilled: Math.max(previous.unfulfilled ?? 0, row.unfulfilled ?? 0),
                reportIssueKinds: [
                  ...new Set([
                    ...(previous.reportIssueKinds ?? []),
                    ...(row.reportIssueKinds ?? []),
                  ]),
                ],
              }
            : row,
        );
      }
      const rows = [...byKey.values()];
      const groups = { 未评估: [], 供应不足: [], 报表问题: [] };
      for (const row of rows) {
        if (row.planMissing.length) groups['未评估'].push(row);
        if (row.unfulfilled > 0) groups['供应不足'].push(row);
        if (row.reportIssueKinds?.length) groups['报表问题'].push(row);
      }
      const selection = { rows, groups };
      anomalySelections.set(demandRows, selection);
      return selection;
    }, [demandRows]);
    const anomalyRows = anomalyIndex.rows;
    const selectedAnomalies = anomalyIndex.groups[anomalyKind] ?? anomalyRows;
    const openProblem = (event, name) => {
      problemOrigin.current = event.currentTarget;
      setExpanded((value) => ({ ...value, [name]: true }));
      requestAnimationFrame(() => {
        const summary = disclosureNodes.current.get(name)?.querySelector('summary');
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView({ block: 'nearest' });
      });
    };
    const returnToProblems = () =>
      problemOrigin.current &&
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            problemOrigin.current?.focus({ preventScroll: true });
            problemOrigin.current?.scrollIntoView({ block: 'nearest' });
          },
        },
        '返回异常分类',
      );
    const issueCounts = react.useMemo(() => Map.groupBy(issues, (row) => row.kind), [issues]);
    const problems = () =>
      card(
        '问题分类与补充清单',
        h(
          react.Fragment,
          null,
          h(
            'div',
            {
              className: 'wf-anomaly-summary',
              role: 'group',
              'aria-label': '当前筛选的异常单品月份',
            },
            h('strong', null, `异常合计 ${anomalyRows.length} 个单品月份`),
            Object.entries(anomalyIndex.groups).map(([kind, rows]) =>
              h(
                'button',
                {
                  key: kind,
                  type: 'button',
                  disabled: !rows.length,
                  onClick: (event) => {
                    setAnomalyKind(kind);
                    setDetailPages((value) => ({ ...value, anomalyRows: 0 }));
                    openProblem(event, '查看异常单品明细');
                  },
                },
                `${kind} ${rows.length}`,
              ),
            ),
            h(
              CalculationHelp,
              { label: '异常统计说明', title: '异常统计说明' },
              h(
                'p',
                null,
                '分类可重叠。合计按月份、基地、产品去重。数量打开当前月份、基地与产品范围内的明细。',
              ),
            ),
          ),
          anomalyKind &&
            disclosure('查看异常单品明细', selectedAnomalies.length, () =>
              h(
                react.Fragment,
                null,
                h('strong', null, anomalyKind || '全部异常'),
                paginate(
                  '异常单品明细',
                  ['月份', '基地', '产品编码', '产品名称', '状态'],
                  selectedAnomalies,
                  'anomalyRows',
                  (row) => [row.month, row.base, row.code, row.name, reportStatus(row)],
                ),
                returnToProblems(),
              ),
            ),
          issueCounts.size
            ? h(
                'ul',
                { className: 'wf-issue-summary', 'aria-label': '当前筛选的问题分类' },
                issueKinds
                  .filter((kind) => issueCounts.has(kind))
                  .map((kind) =>
                    h(
                      'li',
                      { key: kind },
                      h(
                        'button',
                        {
                          type: 'button',
                          onClick: (event) => {
                            setIssueKind(kind);
                            setDetailPages((value) => ({ ...value, classifiedIssues: 0 }));
                            openProblem(event, '查看分类问题明细');
                          },
                        },
                        `${kind} ${numberText(issueCounts.get(kind).length)}`,
                      ),
                    ),
                  ),
              )
            : h('p', { className: 'wf-note' }, '当前筛选没有分类问题。'),
          causeGroups.length
            ? disclosure('查看大类需求上游原因', causes.length, () =>
                h(
                  react.Fragment,
                  null,
                  paginate(
                    '大类需求上游组',
                    ['上游原因组', '需求月份', '大类', '上游原因数'],
                    causeGroups,
                    'classifiedCauseGroups',
                    (group) => [group.id, group.month, group.category, group.causeIds.length],
                  ),
                  h(
                    'label',
                    null,
                    '上游原因组',
                    h(
                      'select',
                      {
                        'aria-label': '上游原因组筛选',
                        value: selectedCauseGroup?.id ?? '',
                        onChange: (event) => {
                          setCauseGroupId(event.target.value);
                          setDetailPages((value) => ({ ...value, classifiedCauses: 0 }));
                        },
                      },
                      h('option', { value: '' }, '全部'),
                      causeGroups.map((group) =>
                        h('option', { key: group.id, value: group.id }, group.id),
                      ),
                    ),
                  ),
                  paginate(
                    '大类需求上游原因',
                    ['上游原因编号', '源值与证据'],
                    displayedCauses,
                    'classifiedCauses',
                    (cause) => [cause.id, cause.reason],
                  ),
                ),
              )
            : null,
          disclosure(
            '查看分类问题明细',
            issues.length,
            () =>
              h(
                react.Fragment,
                null,
                paginate(
                  '分类问题明细',
                  ['需求月份', '问题分类', '基地', '产品编码', '源值与证据', '产品名称'],
                  selectedIssues,
                  'classifiedIssues',
                  (row) => [
                    row.month,
                    row.kind,
                    row.base,
                    row.code,
                    h(
                      react.Fragment,
                      null,
                      h('span', { className: 'wf-evidence-preview' }, row.reason),
                      h(
                        CalculationHelp,
                        {
                          label: '查看证据',
                          title: `${displayMonth(row.month)} ${row.base} ${row.code} · ${row.kind}`,
                        },
                        h('p', { className: 'wf-evidence-text' }, row.reason),
                        row.causeGroupId && h('p', null, `上游原因组 ${row.causeGroupId}`),
                        h(
                          'p',
                          null,
                          `来源标签 / 所属月 · ${row.tags || '未提供'} / ${displayMonth(row.sourceMonth) || '未提供'}`,
                        ),
                        h(
                          'p',
                          { className: 'wf-evidence-text' },
                          `源表 / 字段 · ${row.sourceTable} / ${row.sourceFields}`,
                        ),
                        h('p', { className: 'wf-evidence-text' }, `核对处理 · ${row.action}`),
                      ),
                    ),
                    row.name,
                  ],
                ),
                returnToProblems(),
              ),
            h(
              'label',
              null,
              '问题分类',
              h(
                'select',
                {
                  'aria-label': '问题分类筛选',
                  value: issueKind,
                  onChange: (event) => {
                    setIssueKind(event.target.value);
                    setDetailPages((value) => ({ ...value, classifiedIssues: 0 }));
                  },
                },
                h('option', { value: '' }, '全部'),
                issueKinds.map((kind) => h('option', { key: kind, value: kind }, kind)),
              ),
            ),
          ),
        ),
        h(
          'button',
          {
            className: 'mps-download',
            disabled: !active || !(selectedIssues.length || causeGroups.length || causes.length),
            onClick: () =>
              downloadCsv(
                `${draft.month}-分类问题清单.csv`,
                [
                  '评估版本',
                  '结果时间',
                  '粒度',
                  '大类',
                  '上游原因组',
                  '上游原因编号',
                  '上游原因数',
                  '需求月份',
                  '基地',
                  '产品编码',
                  '产品名称',
                  '问题分类',
                  '来源标签',
                  '标签所属月',
                  '需求数量',
                  '源表',
                  '字段',
                  '原始值',
                  '计算用值',
                  '源值与证据',
                  '核对处理',
                  '处理性质',
                  '根因月份',
                  '根因链',
                  '根因源表',
                  '根因字段',
                ],
                [
                  ...selectedIssues.map((row) => ({
                    评估版本: draft.name,
                    结果时间: stamp,
                    粒度: '基地SKU问题',
                    大类: row.productCategory,
                    上游原因组: row.causeGroupId,
                    需求月份: row.month,
                    基地: row.base,
                    产品编码: row.code,
                    产品名称: row.name,
                    问题分类: row.kind,
                    来源标签: row.tags,
                    标签所属月: row.sourceMonth,
                    需求数量: row.demand,
                    源表: row.sourceTable,
                    字段: row.sourceFields,
                    原始值: row.rawValue === null ? '缺失或无效' : row.rawValue,
                    计算用值: row.calculationValue,
                    源值与证据: row.reason,
                    核对处理: row.action,
                    根因月份: row.rootMonth,
                    根因链: row.rootCause,
                    根因源表: row.rootSourceTable,
                    根因字段: row.rootSourceFields,
                    处理性质: row.blocking
                      ? '仅影响对应基地SKU月份，补齐后重算'
                      : row.kind === '负库存归零'
                        ? '库存计算用值已归0；原始不足及修正历史保留'
                        : row.kind === '拆分依据待补'
                          ? '来源缺项提示，不阻断当前零需求'
                          : row.kind === '缺件吨系数'
                            ? '来源缺项提示，不阻断当前件数计划；吨数报告待补'
                            : row.kind === '下市品停止自动补货'
                              ? '自动新增需求及补货已停止，库存继续滚动'
                              : row.kind === '下市品日均缺失'
                                ? '仅日均计算补0，来源状态保留'
                                : '保留人工修正原值，试算按0',
                  })),
                  ...causeGroups.map((group) => ({
                    评估版本: draft.name,
                    结果时间: stamp,
                    粒度: '大类需求上游组',
                    需求月份: group.month,
                    大类: group.category,
                    上游原因组: group.id,
                    上游原因数: group.causeIds.length,
                  })),
                  ...causes.map((cause) => ({
                    评估版本: draft.name,
                    结果时间: stamp,
                    粒度: '大类需求上游原因',
                    上游原因组: groupsByCause.get(cause.id).join('；'),
                    上游原因编号: cause.id,
                    源值与证据: cause.reason,
                  })),
                ],
              ),
          },
          '导出分类问题清单',
        ),
      );

    return h(
      react.Fragment,
      null,
      card(
        step === 'capacity' ? '产能评估 · 求解过程' : '产销存报告 · 结果状态',
        h(
          'div',
          {
            className: 'wf-plan-toolbar',
            'data-state':
              loadingSavedResult || waitingForFirstResult || executing
                ? 'loading'
                : error
                  ? 'error'
                  : !plan || stale || !plan.summary.evaluatedRows
                    ? 'pending'
                    : plan.partial || plan.status !== 'complete'
                      ? 'partial'
                      : 'complete',
          },
          h(
            'div',
            { className: 'wf-plan-status', role: 'status' },
            h('strong', null, status),
            stamp &&
              h(
                'span',
                null,
                `${stale || error ? '上次生成' : '生成时间'} ${stamp} · 已评估 ${plan.summary.evaluatedRows}/${plan.summary.totalRows} 个单品月份`,
              ),
          ),
          defaultedTurnoverRows.length > 0 &&
            h(
              CalculationHelp,
              {
                label: `周转待补 ${defaultedTurnoverRows.length} 项，暂按 0 天`,
                title: '周转天数待补记录',
              },
              h(
                'p',
                null,
                '本轮缺少源目标周转天数的记录暂按 0 天计算，与明确填写 0 天的记录分开统计。请在第 5 步补齐后重新评估。',
              ),
              paginate(
                '周转天数待补记录',
                ['月份', '基地', '产品编码', '产品名称'],
                defaultedTurnoverRows,
                'defaultedTurnover',
                (row) => [row.month, row.base, row.code, row.name],
              ),
            ),
          step === 'capacity'
            ? h(
                'button',
                {
                  className: 'dc-primary',
                  disabled: loadingSavedResult || executing || preparingInputs,
                  onClick: onExecute,
                },
                preparingInputs
                  ? '输入准备中…'
                  : executing
                    ? saving
                      ? '保存中…'
                      : '评估中…'
                    : plan
                      ? '重新评估'
                      : '执行评估',
              )
            : null,
        ),
        h(
          'div',
          { className: 'mps-report-actions' },
          plan &&
            h(
              'span',
              { className: 'wf-result-scope' },
              `整轮 ${plan.summary.totalRows} · 筛选 ${reportRows.length} 条`,
            ),
          plan &&
            h(
              CalculationHelp,
              { label: '范围说明', title: '结果与下载范围' },
              h(
                'p',
                null,
                `整轮按需求单品月份统计。当前筛选含 ${demandRows.length} 个需求单品月份及调拨承接生产记录。`,
              ),
              h(
                'p',
                null,
                '结果明细与分层汇总下载包含当前筛选的全部记录，不限当前页。分类问题下载另受问题分类筛选；各分类可重叠。',
              ),
            ),
          step === 'report' &&
            h(
              'button',
              {
                className: 'mps-download',
                type: 'button',
                title: '按当前筛选下载离线 HTML 报告',
                disabled:
                  factoryOpen ||
                  !active ||
                  loadingSavedResult ||
                  preparingInputs ||
                  !reportRows.length,
                onClick: () =>
                  downloadReport({
                    board: boardRef.current,
                    externalGroups,
                    draft,
                    stamp,
                    status,
                    plan,
                    reportRows,
                    columns: plannedFields.map((field, index) => ({
                      label: labels[index],
                      read: (row) => displayValue(row, field),
                    })),
                    reportStatus,
                    anomalyIndex,
                    anomalyKind,
                    selectedAnomalies,
                    issueCounts,
                    issueKind,
                    selectedIssues,
                    causeGroups,
                    causes,
                  }),
              },
              '下载报告',
            ),
          h(
            'button',
            {
              className: 'mps-download',
              disabled: !getReferenceSheet && (!active || !reportRows.length),
              onClick: exportPlan,
            },
            (!active || !reportRows.length) && getReferenceSheet
              ? '下载需求推导参考'
              : step === 'capacity'
                ? '导出求解结果'
                : '导出产销存结果',
          ),
        ),
      ),
      error ? h('p', { role: 'alert' }, error) : null,
      storageError ? h('p', { role: 'alert' }, storageError) : null,
      !plan
        ? step === 'report' &&
            !loadingSavedResult &&
            !preparingInputs &&
            !executing &&
            h('p', { className: 'wf-note' }, '请先在第 6 步执行评估。')
        : step === 'report'
          ? h(
              react.Fragment,
              null,
              h(
                'div',
                {
                  className: 'dc-toolbar mps-month-options',
                  role: 'group',
                  'aria-label': '报告视图',
                },
                ['产销存汇总', '分厂计划'].map((label, i) =>
                  h(
                    'button',
                    {
                      key: label,
                      type: 'button',
                      'aria-pressed': factoryOpen === Boolean(i),
                      onClick: () => setFactoryOpen(Boolean(i)),
                    },
                    label,
                  ),
                ),
              ),
              factoryOpen
                ? renderFactoryReport(react, {
                    external,
                    plan,
                    physicalRows,
                    reportRows,
                    month: draft.month,
                    active,
                    table,
                    card,
                    paginate,
                    disclosure,
                    numberText,
                  })
                : h(
                    react.Fragment,
                    null,
                    h(ReportDashboard, {
                      boardRef,
                      draft,
                      stamp,
                      plan,
                      filters,
                      reportRows,
                      demandRows,
                      numberText: formatNumber,

                      sections: {
                        ...reportSections,
                        balanceRows: createTargetInventoryBalanceRows(h),
                        gapDetail: () =>
                          h(GapDistribution, {
                            key: JSON.stringify([
                              stamp,
                              filters.base,
                              filters.category,
                              filters.search,
                              filters.onlyMissing,
                            ]),
                            view,
                            rows: demandRows,
                            months: plan.months,
                            filters,
                            card,
                            table,
                            numberText,
                          }),
                      },
                    }),
                    balances(),
                    disclosure('设备范围与产品占用', null, capacityScope),
                  ),
            )
          : h(
              react.Fragment,
              null,
              problems(),
              capacityScope(),
              h(CapacityReport, {
                view,
                plan,
                isDelisted,
                draft,
                stamp,
                filters,
                card,
                table,
                numberText,
                active,
              }),
              disclosure(
                '未覆盖缺口与公平分配',
                demandRows.filter((row) => row.unfulfilled > 0 || row.planMissing.length).length,
                () =>
                  h(
                    react.Fragment,
                    null,
                    paginate(
                      '求解缺口明细',
                      [
                        '月份',
                        '基地',
                        '单品',
                        '待生产需求（件）',
                        '分配供应量（件）',
                        '满足率',
                        '未满足量（件）',
                        '状态',
                      ],
                      demandRows
                        .filter((row) => row.unfulfilled > 0 || row.planMissing.length)
                        .map((row) => [
                          row.month,
                          row.base,
                          row.code,
                          numberText(row.requiredProduction),
                          row.fulfillment === null
                            ? '—'
                            : numberText((row.requiredProduction ?? 0) * row.fulfillment),
                          numberText(row.fulfillment, true),
                          numberText(row.unfulfilled),
                          reportStatus(row),
                        ]),
                      'gaps',
                    ),
                  ),
              ),
            ),
      step === 'report' && (!plan || !reportRows.length) && reportSections?.achievement?.(),
      reportAppendix,
      step === 'report' && plan && problems(),
      trace
        ? h(Dialog, { title: trace.title, close: () => setTrace(null) }, h('p', null, trace.text))
        : null,
    );
  };
}
