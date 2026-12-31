import { factoryMaster } from './factory-master.js';
import { seriesRatios } from './source-ratios.js';
import { delistedReportIssues } from './delisted-report.js';
import { historyMonthOffset } from './category-history-periods.js';
import { excludedCategory, canonicalBaseName, skuTagIndex } from './relations.js';
import {
  excludedProductCodes,
  sourceDimensions,
  sourceProductMappings,
  createSourceProductMatcher,
  createHistoryDependentLookup,
} from './source-projections.js';
import { buildCategoryDemand, demandShipmentQuantity } from './category-demand.js';
import { mpsPoolExceptions } from 'dsh-agent-manage/mps-compute/pool-exceptions';
import { buildDemandDiagnostics } from './demand-diagnostics.js';
import { computeMpsWorkflow, previousFiscalYear } from 'dsh-agent-manage/mps-compute/workflow';
import { solveMpsPlan } from 'dsh-agent-manage/mps-compute/plan';
import { buildPlanSources, resolveWeightPairs } from './plan-inputs.js';
import { attachPlanReport } from './plan-diagnostics.js';
import {
  inventoryVersionOrder,
  selectedInventoryMonth,
  selectedInventoryBusinessDate,
} from './inventory-selection.js';
import { buildCapacityReport } from 'dsh-agent-manage/mps-compute/capacity-report';
import { productionCalendarDays } from './production-calendar.js';
import { buildProductScope } from './product-scope.js';
import { isBusinessDate, isCalendarMonthEnd, isClosedBusinessMonth } from './business-date.js';
import {
  inventoryMovementFields,
  resolveInventoryMovement,
  inventoryMovementStatus,
} from './inventory-movements.js';

const number = (value) => {
  if (
    value === null ||
    value === undefined ||
    (typeof value !== 'number' &&
      !(typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())))
  )
    return null;
  const result = Number(value);
  return Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER ? result : null;
};
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const historyWarningMessages = (warnings) => [
  ...new Set(
    (warnings ?? []).map((warning) => {
      const message = text(warning) || text(warning?.message);
      const code = text(warning?.code);
      return (
        message ||
        (code === 'METRIC_VALUE_UNAVAILABLE'
          ? '部分指标未返回有效值（METRIC_VALUE_UNAVAILABLE）'
          : code) ||
        '来源返回警告，未提供说明'
      );
    }),
  ),
];
const demo = (value) => /demo|演示|原型/i.test(String(value ?? ''));
const rowKey = (row) => JSON.stringify([row.base, row.code]);
const inventoryKey = (row) => JSON.stringify([row.month, row.base, row.code]);
const inventoryIdentity = (row) => ({
  ...row,
  base: canonicalBaseName(row.base),
  code: text(row.code),
});
function productHistoryMappings(products, raw) {
  const sources = new Map();
  for (const row of raw ?? []) {
    if (!Object.hasOwn(row, 'replace_num')) continue;
    const code = text(row.material_code);
    sources.set(code, [...(sources.get(code) ?? []), row]);
  }
  return products.flatMap((product) => {
    if (!product.historyCode) return [product];
    const matching = (sources.get(product.code) ?? []).filter(
      (row) => text(row.replacement_material_code) === product.historyCode,
    );
    if (!matching.length)
      return [{ ...product, ...(sources.has(product.code) ? { historyFactor: null } : {}) }];
    const byBase = new Map();
    for (const row of matching) {
      const base = canonicalBaseName(row.target_base);
      if (!base || (product.base && base !== canonicalBaseName(product.base))) continue;
      byBase.set(base, [...(byBase.get(base) ?? []), row]);
    }
    const specific = [...byBase].map(([base, rows]) => {
      const factors = rows.map((row) =>
        row.replace_num == null || row.replace_num === '' ? 1 : number(row.replace_num),
      );
      const unique = new Set(factors);
      return {
        ...product,
        base: product.base || base,
        historyFactor:
          unique.size === 1 && factors[0] !== null && factors[0] >= 0 ? factors[0] : null,
      };
    });
    return product.base && specific.length
      ? specific
      : [{ ...product, historyFactor: null }, ...specific];
  });
}
const sourceIssues = (draft, source, month) => {
  const current = draft[source + 'Read'];
  const read = current?.periods?.[month] ?? current;
  const status = typeof read === 'string' ? read : read?.status;
  return [
    ...(status === 'loading' ? ['当前来源正在读取，旧数据暂不参与计算'] : []),
    ...(['failed', 'denied', 'error'].includes(status)
      ? [text(read?.error) || text(draft[source + 'Error']) || '当前来源读取失败或无权限']
      : []),
    ...(demo(draft[source + 'Source']) ? ['演示来源不参与后续计算'] : []),
  ];
};

function workflowReportInputs(draft) {
  const reportColumn = draft.pull === 'monthly' ? '月初数量' : '纠偏数量';
  const readQuantity = (rows, column) =>
    (rows ?? []).map((row) => ({
      month: text(row['月份']),
      base: canonicalBaseName(row['基地']),
      code: text(row['产品编码']),
      name: text(row['产品名称']),
      category: text(row['大类']),
      quantity: number(row[column]),
    }));
  const availableQuantity = (source, column) =>
    readQuantity(draft[source], column).map((row) => ({
      ...row,
      quantity: sourceIssues(draft, source, row.month).length ? null : row.quantity,
    }));
  const reportIssues = (() => {
    const source = draft.reportSource === 'business' ? 'planRates' : 'report';
    const issues = sourceIssues(draft, source, draft.month);
    return source === 'planRates' && draft.planRatesRead?.status !== 'ready' && !issues.length
      ? ['销售提报占比尚未同步']
      : issues;
  })();
  const planRows = (draft.planRates ?? []).filter((row) => row['月份'] === draft.month);
  const namedRowsByCode = Map.groupBy(
    planRows.filter((row) => text(row['产品编码']) && text(row['产品名称'])),
    (row) => text(row['产品编码']),
  );
  const basePlanRows = planRows.filter((row) => row['维度类型'] === '基地+产品');
  const planKeys = new Map();
  for (const row of basePlanRows) {
    const key = JSON.stringify([text(row['月份']), text(row['基地']), text(row['产品编码'])]);
    planKeys.set(key, (planKeys.get(key) ?? 0) + 1);
  }
  const submittedReport = availableQuantity('report', reportColumn)
    .filter((row) => row.month === draft.month)
    .map((row) => ({
      ...row,
      name:
        row.name ||
        [
          ...new Set((namedRowsByCode.get(row.code) ?? []).map((plan) => text(plan['产品名称']))),
        ].join('；'),
    }));
  const reportBasis =
    draft.reportSource === 'business'
      ? basePlanRows.map((row) => ({
          month: text(row['月份']),
          base: canonicalBaseName(row['基地']),
          code: text(row['产品编码']),
          name: text(row['产品名称']),
          category: text(row['大类']),
          group: text(row['物料组']),
          series: text(row['系列']),
          quantity:
            reportIssues.length ||
            planKeys.get(
              JSON.stringify([text(row['月份']), text(row['基地']), text(row['产品编码'])]),
            ) !== 1
              ? null
              : number(row['当前维度计划量']),
        }))
      : submittedReport;
  const submittedKeys = new Set(submittedReport.map(rowKey));
  const poolReport = [
    ...submittedReport,
    ...reportBasis.filter((row) => !submittedKeys.has(rowKey(row))),
  ];
  return { reportBasis, poolReport, reportIssues };
}

function workflowProducts(draft, mappings) {
  return demo(draft.productSource)
    ? []
    : productHistoryMappings(
        mappings.map((row) => ({
          base: canonicalBaseName(row['基地']),
          code: text(row['产品编码']),
          name: text(row['产品名称']),
          category: text(row['大类']),
          series: text(row['系列']),
          group: text(row['物料组']),
          ...(text(row['老品编码']) ? { historyCode: text(row['老品编码']) } : {}),
        })),
        draft.productRaw,
      );
}

function sourceRatios(draft, rows, field) {
  const ratios = [];
  const productsByCategory = Map.groupBy(draft.products ?? [], (product) => product['大类']);
  const productsByCode = Map.groupBy(draft.products ?? [], (product) => product['产品编码']);
  const currentRows = rows.filter((row) => row.月份 === draft.month && Object.hasOwn(row, field));
  for (const row of currentRows) {
    const byCategory = row['维度类型'] === '大类+物料组';
    const candidates = byCategory
      ? productsByCategory.get(row['大类'])
      : productsByCode.get(row['产品编码']);
    const matches =
      byCategory || row['维度类型'] === '物料组+产品'
        ? (candidates ?? []).filter((product) =>
            [product['物料组'], product['物料组名称']].includes(row['物料组名称']),
          )
        : (candidates ?? []);
    const scopes = [
      ...new Map(
        matches.map((product) => [
          JSON.stringify([product['大类'], product['物料组']]),
          { category: product['大类'], group: product['物料组'] },
        ]),
      ).values(),
    ];
    if (scopes.length !== 1) continue;
    const common = { ...scopes[0], share: number(row[field]) };
    if (row['维度类型'] === '大类+物料组') ratios.push({ ...common, kind: 'group' });
    if (row['维度类型'] === '物料组+产品')
      ratios.push({ ...common, kind: 'sku', code: row['产品编码'] });
    if (row['维度类型'] === '基地+产品')
      ratios.push({
        ...common,
        kind: 'base',
        code: row['产品编码'],
        base: canonicalBaseName(row['基地']),
        ...(field === '历史占比'
          ? { quantity: number(row.数量), parentQuantity: number(row.父级数量) }
          : {}),
      });
  }

  return ratios.concat(
    seriesRatios(currentRows, productsByCode, ratios, (row) => number(row[field])),
  );
}
export function submittedPoolExceptions(draft) {
  return mpsPoolExceptions({
    context: { id: draft.id, name: draft.name, month: draft.month },
    products: workflowProducts(draft, sourceProductMappings(draft.products, draft.productRaw)),
    report: workflowReportInputs(draft).poolReport,
    history: [],
  });
}

function currentMonthClosing(draft, snapshot) {
  const cutoff = draft.shipment?.cutoff ?? draft.shipment?.business?.cutoff;
  if (
    !snapshot ||
    snapshot.draftId !== draft.id ||
    snapshot.month !== draft.month ||
    snapshot.shipmentMonth !== draft.month ||
    !isBusinessDate(cutoff) ||
    !cutoff.startsWith(draft.month + '-') ||
    snapshot.cutoff !== cutoff ||
    snapshot.sourceKind !== 'business' ||
    demo(snapshot.source) ||
    !['ok', 'partial'].includes(snapshot.status)
  )
    return undefined;
  const rows = (snapshot.rows ?? []).map(inventoryIdentity);
  const accepted = [];
  for (const matches of Map.groupBy(rows, rowKey).values()) {
    if (matches.length !== 1) continue;
    const [row] = matches;
    const quantity = number(row.end);
    if (
      !row.base ||
      !row.code ||
      row.month !== draft.month ||
      row.sourceDays === 0 ||
      row.sourceDateIssue ||
      number(row.rawOpen) === null ||
      number(row.rawOpen) < 0 ||
      number(row.rawOpen) !== number(row.open) ||
      quantity === null ||
      quantity < 0 ||
      number(row.rawEnd) !== quantity ||
      row.inventoryIssues?.length ||
      row.transferIssues?.length ||
      ['open', 'inbound', 'remaining', 'transferIn', 'transferOut', 'fin'].some(
        (field) => number(row[field]) === null,
      )
    )
      continue;
    accepted.push({ base: row.base, code: row.code, quantity });
  }
  return { draftId: draft.id, month: draft.month, rows: accepted };
}

export function buildMpsWorkflow(draft, relations, shipmentSnapshot, evaluation, categorySources) {
  return prepareWorkflow(draft, relations, shipmentSnapshot, evaluation, categorySources).preview();
}

export function preparePlanEvaluation(
  draft,
  relations,
  shipmentSnapshot,
  evaluation,
  categorySources,
) {
  const { startPlan, categoryComputation } = prepareWorkflow(
    draft,
    relations,
    shipmentSnapshot,
    evaluation,
    categorySources,
  );
  const completePlan = startPlan();
  return (annual) => ({ plan: completePlan(annual), categoryComputation });
}

function prepareWorkflow(draft, relations, shipmentSnapshot, evaluation, categorySources) {
  const categoryComputation = buildCategoryDemand(
    draft,
    shipmentSnapshot,
    undefined,
    categorySources,
  );
  const context = {
    id: draft.id,
    name: draft.name,
    month: draft.month,
    ...(categoryComputation.festival ? { festival: categoryComputation.festival } : {}),
  };
  const excludedShipments = categoryComputation.shipmentScope.excluded;
  const excludedShipmentKeys = new Set(excludedShipments.map(rowKey));
  const mappings = sourceProductMappings(draft.products, draft.productRaw);
  const sourceMatcher = createSourceProductMatcher(mappings);
  const historyDependents = createHistoryDependentLookup(mappings);
  const excludedCodes = new Set(excludedShipments.map((row) => row.code));
  const participatingCodes = new Set(
    (shipmentSnapshot?.rows ?? [])
      .filter((row) => !excludedShipmentKeys.has(rowKey(row)))
      .map((row) => row.code),
  );
  const replacements = Map.groupBy(
    mappings,
    (product) => product['老品编码'] || product.replacement_material_code,
  );
  const includedShipment = (row) => {
    if (!excludedShipmentKeys.size) return true;
    const currentCode = sourceMatcher(row.code, row.base).currentCode;
    const codes = currentCode
      ? [currentCode]
      : (replacements.get(row.code) ?? []).map(
          (product) => product['产品编码'] || product.material_code,
        );
    if (!codes.length) return !excludedShipmentKeys.has(rowKey(row));
    return row.base
      ? codes.some((code) => !excludedShipmentKeys.has(rowKey({ base: row.base, code })))
      : codes.some((code) => !excludedCodes.has(code) || participatingCodes.has(code));
  };
  const months = Array.from({ length: 3 }, (_, offset) => {
    const date = new Date(`${draft.month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + offset);
    return date.toISOString().slice(0, 7);
  });
  const { reportBasis, poolReport, reportIssues } = workflowReportInputs(draft);
  const report = reportBasis.filter(includedShipment);
  const fiscal = previousFiscalYear(draft.month);
  const annualData = draft.historyAnnual?.periods?.find(
    (entry) => entry.start === fiscal.start && entry.end === fiscal.end,
  );
  const annualSourceIssues = sourceIssues(draft, 'historyAnnual');
  const annualReady = ['ready', 'partial'].includes(draft.historyAnnualRead?.status);
  const annualIssues = [
    ...annualSourceIssues,
    ...(annualData?.rateError ? [annualData.rateError] : []),
    ...(annualData?.metadata?.partial ? ['上一完整财年发货读取不完整'] : []),
    ...historyWarningMessages(annualData?.metadata?.warnings),
    ...(annualData?.error
      ? [annualData.error]
      : !annualData || (!annualReady && !annualSourceIssues.length)
        ? ['尚未读取上一完整财年的发货数量']
        : []),
  ];
  const omittedCodes = excludedProductCodes(draft, relations?.sources?.transfers, annualData?.rows);
  const annualHistory = (annualData?.rows ?? [])
    .filter((row) => !omittedCodes.has(row['产品编码']))
    .map((row) => ({
      month: draft.month,
      base: canonicalBaseName(row['基地']),
      code: text(row['产品编码']),
      category: text(row['大类']),
      quantity:
        annualSourceIssues.length || annualData.error || !annualReady ? null : number(row['数量']),
    }));
  const includedAnnualHistory = annualHistory.filter(
    ({ base, code }) =>
      base &&
      code &&
      historyDependents(code, base).some(
        (currentCode) => !excludedShipmentKeys.has(rowKey({ base, code: currentCode })),
      ),
  );
  const history = months.flatMap((month) =>
    includedAnnualHistory.map((row) => ({ ...row, month })),
  );
  const relationSources =
    relations && (!relations.month || relations.month === draft.month) ? relations.sources : null;
  const capacities = (relationSources?.sku_capacity ?? []).map((row) => ({
    base: canonicalBaseName(row.belong_base),
    code: text(row.material_code),
    line: [text(row.workshop), text(row.tunnel_no)].filter(Boolean).join(' / '),
    dailyPieces: number(row.standard_daily_output_pc),
    dailyTons: number(row.standard_daily_output_ton),
    missing: [
      ...(!text(row.belong_base) ? ['缺源基地'] : []),
      ...(!text(row.material_code) ? ['缺源物料编码'] : []),
      ...(!text(row.tunnel_no) ? ['缺隧道号'] : []),
      ...(number(row.standard_daily_output_pc) === null ? ['缺标准日产件数'] : []),
      ...(number(row.standard_daily_output_ton) === null ? ['缺标准日产吨数'] : []),
    ],
  }));
  const date = new Date(`${draft.month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  const shipmentMonth = date.toISOString().slice(0, 7);
  const savedCutoff =
    draft.shipment?.calculationCutoff ?? draft.shipment?.cutoff ?? draft.shipment?.business?.cutoff;
  const validShipment =
    shipmentSnapshot?.draftId === draft.id &&
    shipmentSnapshot.month === draft.month &&
    shipmentSnapshot.shipmentMonth === shipmentMonth &&
    (!savedCutoff || shipmentSnapshot.cutoff === savedCutoff) &&
    shipmentSnapshot.sourceKind !== 'demo' &&
    !demo(shipmentSnapshot.source) &&
    !['loading', 'failed', 'error', 'denied'].includes(shipmentSnapshot.status);
  const openingInventory = validShipment
    ? (shipmentSnapshot.rows ?? []).map((row) => ({
        base: canonicalBaseName(row.base),
        code: text(row.code),
        quantity: number(row.end),
        rawQuantity: number(row.rawEnd === undefined ? row.end : row.rawEnd),
      }))
    : [];
  const monthlyInventory = Map.groupBy(
    (evaluation?.inventory?.monthly?.rows ?? []).map(inventoryIdentity),
    inventoryKey,
  );
  const transitInventory = Map.groupBy(
    (evaluation?.inventory?.transit?.rows ?? []).map(inventoryIdentity),
    inventoryKey,
  );
  const physicalInventory = Map.groupBy(
    (evaluation?.inventory?.physical?.rows ?? []).map(inventoryIdentity),
    rowKey,
  );
  const openingSources = new Map();
  const products = workflowProducts(draft, mappings);
  const productMonths = new Map(
    products
      .filter((row) => row.base && row.code && !excludedShipmentKeys.has(rowKey(row)))
      .map((row) => [
        JSON.stringify([draft.month, row.base, row.code]),
        {
          month: draft.month,
          base: row.base,
          code: row.code,
          name: row.name,
          category: row.category,
        },
      ]),
  );
  if (
    validShipment &&
    shipmentSnapshot.sourceKind === 'business' &&
    ['ok', 'partial'].includes(shipmentSnapshot.status) &&
    isCalendarMonthEnd(shipmentSnapshot.cutoff)
  ) {
    const covered = new Set(openingInventory.map(rowKey));
    for (const product of productMonths.values()) {
      const key = rowKey(product);
      if (covered.has(key)) continue;
      const monthly = monthlyInventory.get(inventoryKey(product)) ?? [];
      const physical = physicalInventory.get(key) ?? [];
      const monthOpening = monthly.length === 1 ? number(monthly[0].opening) : null;
      const physicalOpening =
        physical.length === 1 && evaluation.inventory.physical.cutoff === shipmentSnapshot.cutoff
          ? number(physical[0].opening)
          : null;
      const quantity = monthOpening ?? physicalOpening;
      if (quantity === null) continue;
      openingInventory.push({ ...product, quantity, rawQuantity: quantity });
      openingSources.set(
        key,
        monthOpening !== null
          ? `库存日报 begin_stock（${monthly[0].sourceDate} 同月月初）`
          : `基地批次实存 live_qty（${shipmentSnapshot.cutoff}，仓类01/02）`,
      );
    }
  }
  const reportRead =
    draft.reportSource === 'business'
      ? draft.planRatesRead
      : (draft.reportRead?.periods?.[draft.month] ?? draft.reportRead);
  const reportMissingAsZero = new Set();
  const reportedWithoutRate = new Set();
  const corrections = new Set(
    draft.reportSource === 'business' && !sourceIssues(draft, 'report', draft.month).length
      ? (draft.report ?? [])
          .filter((row) => row.月份 === draft.month && number(row.纠偏数量) > 0)
          .map((row) => rowKey({ base: canonicalBaseName(row.基地), code: text(row.产品编码) }))
      : [],
  );
  if (
    reportRead?.status === 'ready' &&
    (!reportRead.month || reportRead.month === draft.month) &&
    reportRead.metadata?.partial !== true &&
    !reportIssues.length
  ) {
    const reported = new Set(report.map(rowKey));
    for (const product of productMonths.values()) {
      if (reported.has(rowKey(product))) continue;
      report.push({ ...product, quantity: 0, missingAsZero: true });
      reportMissingAsZero.add(rowKey(product));
    }
  }
  const reportRatios =
    draft.reportSource === 'business' && !reportIssues.length
      ? sourceRatios(draft, draft.planRates ?? [], '计划占比')
      : [];
  const historyRatios = annualData?.rates
    ? sourceRatios(draft, annualReady ? annualData.rates : [], '历史占比')
    : undefined;
  const productIssues = sourceIssues(draft, 'products');
  const windowRead = draft.historyWindowRead;
  const windowFailure =
    windowRead?.status === 'failed' &&
    !(draft.historyWindow?.periods ?? []).some((period) => period.error);
  const windowUnread = !windowRead || ['loading', 'unread'].includes(windowRead.status);
  const { delistedSources } = skuTagIndex(draft.productRaw, relationSources?.transfers);
  const eligibleException = (row) =>
    !omittedCodes.has(row.code) && !delistedSources.has(rowKey(row)) && !excludedCategory(row);
  const recentHistory = new Map();
  const firstMonth = historyMonthOffset(draft.month, -3);
  for (const period of windowUnread || windowFailure ? [] : (draft.historyWindow?.periods ?? [])) {
    if (period.error || period.month < firstMonth || period.month > draft.month) continue;
    for (const source of period.rows ?? []) {
      const quantity = number(source['数量']);
      if (quantity == null || excludedCategory(source)) continue;
      const row = {
        base: canonicalBaseName(source['基地']),
        code: text(source['产品编码']),
        category: text(source['大类']),
        name: text(source['产品名称']),
        month: draft.month,
        quantity,
      };
      if (!eligibleException(row)) continue;
      const id = rowKey(row);
      const record = recentHistory.get(id);
      if (record) record.quantity += quantity;
      else recentHistory.set(id, row);
    }
  }
  const stockBySku = validShipment ? Map.groupBy(shipmentSnapshot.rows ?? [], rowKey) : null;
  const delistedProducts = products.flatMap((product) => {
    const key = rowKey(product);
    if (!delistedSources.has(key)) return [];
    const stock = stockBySku?.get(key)?.[0];
    const average = validShipment
      ? number(stock?.rawAverage === undefined ? stock?.average : stock.rawAverage)
      : null;
    const issue = !validShipment
      ? `库存日报读取状态${shipmentSnapshot?.status ?? 'unread'}；${shipmentSnapshot?.error ?? '同版本库存快照尚未就绪'}`
      : !stock
        ? `${shipmentSnapshot.cutoff ?? '截止日'}库存日报无同基地SKU记录`
        : average === null || average < 0
          ? '截止日库存日报avg_30d_send为空或无效'
          : null;
    return [
      {
        ...product,
        dailyShipment: issue ? null : average,
        ...(issue ? { dailyShipmentIssue: issue } : {}),
      },
    ];
  });
  const confirmedMovements = new Map(
    (draft.inventoryMovements ?? []).map(inventoryIdentity).map((row) => [inventoryKey(row), row]),
  );
  const movementIdentities = new Map();
  for (const product of productMonths.values()) {
    for (const month of months) {
      const identity = { ...product, month };
      movementIdentities.set(inventoryKey(identity), identity);
    }
  }
  for (const row of [
    ...[...monthlyInventory.values()].map(([row]) => row),
    ...[...transitInventory.values()].map(([row]) => row),
    ...confirmedMovements.values(),
  ]) {
    movementIdentities.set(inventoryKey(row), {
      ...movementIdentities.get(inventoryKey(row)),
      month: row.month,
      base: row.base,
      code: row.code,
    });
  }
  const evaluationCutoff =
    evaluation?.inventory?.cutoff ??
    (evaluation ? undefined : selectedInventoryBusinessDate(draft));
  const inventoryMovements = [...movementIdentities]
    .map(([key, identity]) => {
      if (!months.includes(identity.month)) return null;
      const future = Boolean(evaluationCutoff && evaluationCutoff < identity.month + '-01');
      const matches = monthlyInventory.get(key) ?? [];
      const published = matches.length === 1 ? matches[0] : undefined;
      const arrivals = transitInventory.get(key) ?? [];
      const transit = arrivals.length === 1 ? arrivals[0] : null;
      const unavailableFields = inventoryMovementFields.flatMap(([field]) => {
        const inTransit = field === 'inTransitInbound';
        const source = inTransit ? evaluation?.inventory?.transit : evaluation?.inventory?.monthly;
        const candidates = inTransit ? arrivals : matches;
        return candidates.length > 1 || source?.error || source?.metadata?.partial ? [field] : [];
      });
      const sourceValues = {};
      const fieldSources = {};
      for (const [field] of inventoryMovementFields) {
        sourceValues[field] = unavailableFields.includes(field)
          ? null
          : field === 'inTransitInbound'
            ? number(transit?.quantity)
            : number(published?.[field]);
        fieldSources[field] =
          field === 'productionInbound'
            ? `库存日报截至 ${published?.sourceDate} 实际生产入库`
            : field === 'inTransitInbound'
              ? `WMS 发运和收货 / TMS 到货 / ASN ${transit?.sourceOrders} 单尚未收货`
              : `库存日报截至 ${published?.sourceDate} 实际调拨`;
      }
      return resolveInventoryMovement(
        {
          ...identity,
          sourceValues,
          fieldSources,
          future,
          defaultMissingToZero: Boolean(evaluation),
          unavailableFields,
        },
        confirmedMovements.get(key),
      );
    })
    .filter(Boolean);
  const workflowInput = {
    context,
    inventoryTargets: draft.inventoryTargets ?? [],
    inventoryTargetVersion: draft.constraints?.targetVersion ?? 'auto',
    inventoryTurnoverMonth: selectedInventoryMonth(draft),
    inventoryTargetPriority: inventoryVersionOrder(
      selectedInventoryMonth(draft),
      selectedInventoryBusinessDate(draft),
    ),
    requireSourceTurnoverDays: true,
    missingTurnoverDaysAsZero: true,
    inventoryTargetIssues:
      draft.inventoryTargetsRead?.status === 'ready'
        ? []
        : [
            draft.inventoryTargetsRead?.error ||
              (draft.inventoryTargetsRead?.status === 'loading'
                ? '目标库存来源正在读取'
                : '目标库存来源尚未读取'),
          ],
    products,
    productMonths: [...productMonths.values()].filter(includedShipment),
    scopeCoverage: 'in-scope',
    categoryDemand: (draft.festivalBasis
      ? categoryComputation.rows
      : (draft.categoryDemand ?? categoryComputation.rows)
    ).map((row) => ({
      month: text(row.month),
      category: text(row.category),
      quantity: number(row.quantity),
      ...(Object.hasOwn(row, 'systemQuantity')
        ? { systemQuantity: number(row.systemQuantity) }
        : {}),
    })),
    report,
    poolEvidence: {
      report: poolReport.filter(eligibleException),
      history: [...recentHistory.values()],
    },
    historyRatios,
    reportRatios,
    history,
    historySourceIssues: annualIssues,
    historySourceStatus: ['ready', 'partial'].includes(draft.historyAnnualRead?.status)
      ? draft.historyAnnualRead.status
      : ['failed', 'denied', 'error'].includes(draft.historyAnnualRead?.status)
        ? 'failed'
        : 'unread',
    historyAsOfMonth: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
    historyPeriods: (draft.historyWindow?.periods ?? []).map((period) => ({
      month: period.month,
      status: windowUnread
        ? 'unread'
        : windowFailure
          ? 'failed'
          : period.error
            ? 'failed'
            : period.metadata?.partial
              ? 'partial'
              : 'ready',
      issues: [
        ...(windowFailure ? [windowRead.error || '历史窗口读取失败'] : []),
        ...(period.error ? [period.error] : []),
        ...historyWarningMessages(period.metadata?.warnings),
      ],
      rows: (period.rows ?? []).map((row) => ({
        month: period.month,
        base: canonicalBaseName(row['基地']),
        code: text(row['产品编码']),
        quantity: number(row['数量']),
      })),
    })),
    sourceIssues: {
      report: productIssues,
      history: productIssues,
    },
    openingInventory,
    delistedProducts,
    inventoryMovements,
    capacities,
    adjustments: {
      categoryDemand: (draft.adjustments?.categoryDemand ?? []).map(
        ({ month, category, quantity }) => ({ month, category, quantity }),
      ),
      quantities: (draft.adjustments?.quantities ?? []).map(
        ({ kind, month, category, group, code, base, quantity }) => ({
          kind,
          month,
          category,
          ...(group === undefined ? {} : { group }),
          ...(code === undefined ? {} : { code }),
          ...(base === undefined ? {} : { base }),
          quantity,
        }),
      ),
      shares: (draft.adjustments?.shares ?? []).map(({ rowId, share }) => ({ rowId, share })),
    },
    productionDays: [
      ...new Set([...productMonths.values()].map((row) => row.base).filter(Boolean)),
    ].flatMap((base) =>
      months.map((month) => ({
        base,
        month,
        days: productionCalendarDays(base, month, draft.productionDays),
      })),
    ),
    unitWeights: (draft.unitWeights ?? []).map((row) => ({
      base: text(row.base),
      code: text(row.code),
      tonsPerPiece: number(row.tonsPerPiece),
    })),
    resources: (draft.resources ?? []).map((row) => ({
      id: text(row.id),
      base: text(row.base),
      kind: row.kind,
      name: text(row.name),
      dailyTons: number(row.dailyTons),
      workshop: text(row.workshop),
      tunnel: text(row.tunnel),
      productionLines: [
        ...new Set(
          (Array.isArray(row.productionLines) ? row.productionLines : []).map(text).filter(Boolean),
        ),
      ],
    })),
    resourceAssignments: (draft.resourceAssignments ?? []).map((row) => ({
      month: text(row.month),
      base: text(row.base),
      code: text(row.code),
      resourceId: text(row.resourceId),
      share: number(row.share),
    })),
    constraints: {
      safetyDays: (draft.constraints?.safetyDays ?? []).map((row) => ({
        base: text(row.base),
        days: number(row.days),
      })),
      turnoverDays: (draft.constraints?.turnoverDays ?? []).map((row) => ({
        base: text(row.base),
        code: text(row.code),
        days: number(row.days),
      })),
      rules: structuredClone(draft.constraints?.rules ?? {}),
    },
  };
  const movementByIdentity = new Map(inventoryMovements.map((row) => [inventoryKey(row), row]));
  const partial = excludedShipments.length > 0;
  const scopeStatus = partial ? 'partial' : 'in-scope';
  function startPlan() {
    const planSources = buildPlanSources(draft, relations, evaluation.weights, [
      ...workflowInput.productMonths,
    ]);
    const planInput = {
      ...workflowInput,
      ...planSources,
      estimatedClosing: currentMonthClosing(draft, evaluation.closingSnapshot),
      planSourceIssues: [...planSources.planSourceIssues, ...(evaluation.sourceIssues ?? [])],
    };
    const plan = solveMpsPlan(planInput);
    for (const row of plan.rows) {
      if (row.delisted) row.delistedSourceTable = delistedSources.get(rowKey(row));
      row.openingInventorySource =
        row.openingInventory === null
          ? ''
          : row.month === draft.month
            ? (openingSources.get(rowKey(row)) ?? '第二步预计月末结存')
            : row.estimatedOpeningFrom
              ? `第二步 ${row.estimatedOpeningFrom} 预计月末结存（同版，上月缺产线）`
              : '上月求解实际期末库存';
      const movement = movementByIdentity.get(inventoryKey(row));
      row.inventoryMovementSource = movement?.source ?? '';
      row.inventoryMovementMissing = movement?.missingFields ?? [];
      row.inventoryMovementState = movement ? inventoryMovementStatus(movement) : '';
    }
    plan.partial = partial;
    plan.scopeStatus = scopeStatus;
    plan.excludedShipments = excludedShipments;
    plan.summary.scopeStatus = scopeStatus;
    plan.summary.excludedShipmentCount = excludedShipments.length;
    return (annual) => {
      const annualWeights = resolveWeightPairs(
        draft.unitWeights ?? [],
        annual?.rows ?? [],
        {
          rows: [...(evaluation.weights?.rows ?? []), ...(annual?.extraWeights?.rows ?? [])],
        },
        draft.productRaw,
      );
      plan.capacityReport = buildCapacityReport(
        { ...planInput, unitWeights: annualWeights.weights },
        plan,
        annual ? { ...annual, unitWeightGaps: annualWeights.issues } : undefined,
      );
      plan.capacityReport.oemSource = {
        catalogMonth: planSources.oemCatalogMonth,
        period: planSources.metadata.oemSourcePeriod,
        products: planSources.oemSources.length,
      };
      plan.capacityReport.scopeStatus = scopeStatus;
      plan.capacityReport.excludedShipmentCount = excludedShipments.length;
      plan.capacityLineDetails = planSources.resources.map((resource) => {
        const source = (relations?.sources?.tunnels ?? []).find(
          (row) =>
            row.belong_base === resource.base &&
            row.production_unit === resource.workshop &&
            row.tunnel_no === resource.tunnel,
        );
        return {
          resourceId: resource.id,
          workshop: resource.workshop ?? '',
          productionLines: resource.productionLines ?? [],
          tunnel: resource.tunnel ?? '',
          specification: source?.tunnel_tonnage ?? '',
          outsourced: /濮阳|代工/.test(resource.workshop ?? resource.name),
        };
      });
      plan.sources = planSources.metadata;
      plan.factoryMaster = factoryMaster(draft.month, relationSources);
      attachPlanReport(plan, planSources, relations, {
        categoryComputation,
        shipmentSnapshot,
        inventory: evaluation.inventory,
      });
      return plan;
    };
  }
  function preview() {
    const result = computeMpsWorkflow(workflowInput);
    result.inventoryMovements = inventoryMovements;
    for (const row of result.rows) {
      if (row.delisted) row.delistedSourceTable = delistedSources.get(rowKey(row));
      const movement = movementByIdentity.get(inventoryKey(row));
      if (movement) {
        row.inventoryMovementSource = movement.source;
        row.inventoryMovementState = inventoryMovementStatus(movement);
      }
    }
    result.productScope = buildProductScope(draft, products, result, excludedShipments);
    result.delistedIssues = delistedReportIssues(result.rows, result.context);
    result.categoryComputation = draft.adjustments?.quantities?.some(
      (entry) => entry.kind === 'base-sku',
    )
      ? {
          ...categoryComputation,
          rows: categoryComputation.rows.map((row) => {
            const effective = result.categoryRows.find(
              (entry) => entry.month === row.month && entry.category === row.category,
            );
            return effective?.adjusted
              ? { ...row, quantity: effective.quantity, adjusted: true }
              : row;
          }),
        }
      : categoryComputation;
    result.excludedShipments = excludedShipments;
    result.partial = partial;
    result.scopeStatus = scopeStatus;
    result.summary.scopeStatus = result.scopeStatus;
    result.summary.excludedShipmentCount = excludedShipments.length;
    if (result.partial) {
      result.summary.requiredProductionTons = null;
      result.summary.missing.push('待定单品已排除，仅计算当前参与范围，完整范围总量未知');
    }
    const forecast = sourceDimensions(draft.forecast ?? [], draft.products ?? []);
    const shipmentClosed = isClosedBusinessMonth(shipmentMonth);
    const shipment = validShipment
      ? sourceDimensions(
          (shipmentSnapshot.rows ?? []).map((row) => ({
            ...row,
            fin: demandShipmentQuantity(row, shipmentClosed),
            基地: row.base,
            产品编码: row.code,
          })),
          draft.products ?? [],
        )
      : [];
    const summarize = (rows, field, issues = [], missingAsZero = false) => {
      const known = rows.map((row) => number(row[field])).filter((value) => value !== null);
      const total = known.reduce((sum, value) => sum + value, 0);
      return {
        quantity:
          !issues.length && (missingAsZero || (rows.length && known.length === rows.length))
            ? total
            : null,
        knownQuantity: !issues.length && known.length ? total : null,
        missingCount: issues.length ? Math.max(1, rows.length) : rows.length - known.length,
        count: rows.length,
        issues,
      };
    };
    result.comparisonSources = {
      historyPeriod: previousFiscalYear(draft.month),
      shipment: shipment.filter((row) =>
        includedShipment({ base: row['基地'], code: row['产品编码'] }),
      ),
      forecast: forecast
        .filter((row) => includedShipment({ base: row['基地'], code: row['产品编码'] }))
        .map((row) => ({
          ...row,
          数量: sourceIssues(draft, 'forecast', row['月份']).length ? null : row['数量'],
        })),
    };
    result.categoryComparisons = [...new Set(result.categoryRows.map((row) => row.category))].map(
      (category) => ({
        category,
        shipment: summarize(
          shipment.filter(
            (row) =>
              row['大类'] === category &&
              includedShipment({ base: row['基地'], code: row['产品编码'] }),
          ),
          'fin',
          validShipment ? [] : ['第二步同版预估发货尚未就绪'],
        ),
        excluded: excludedShipments.filter((row) => row.category === category).length,
        forecast: Object.fromEntries(
          months.slice(0, 2).map((month) => [
            month,
            summarize(
              forecast.filter(
                (row) =>
                  row['月份'] === month &&
                  row['大类'] === category &&
                  includedShipment({ base: row['基地'], code: row['产品编码'] }),
              ),
              '数量',
              sourceIssues(draft, 'forecast', month),
              (draft.forecastRead?.periods?.[month] ?? draft.forecastRead)?.status === 'ready',
            ),
          ]),
        ),
      }),
    );
    result.categoryComparisons.forEach((row) => {
      row.shipment.excluded = row.excluded;
    });
    if (evaluation) result.plan = startPlan()(evaluation.annual);
    for (const row of result.rows) {
      row.reportMissingAsZero = reportMissingAsZero.has(rowKey(row));
      if (!row.delisted && row.reportMissingAsZero && corrections.has(rowKey(row))) {
        reportedWithoutRate.add(rowKey(row));
        row.reportRateIssue = '纠偏提报有量，计划占比表缺少该基地商品记录';
        row.coefficientFallback = [...row.coefficientFallback, row.reportRateIssue];
      }
      for (const source of ['report', 'history']) {
        const issues = source === 'report' ? reportIssues : annualIssues;
        for (const field of [source + 'Quantity', source + 'Share'])
          row.missing[field] = [...new Set([...row.missing[field], ...issues])];
      }
    }
    const knownProducts = new Set(
      result.rows.filter((row) => row.month === draft.month).map(rowKey),
    );
    const readIssues = months.flatMap((month) => [
      ...reportIssues.map((issue) => `${month} 销售提报占比：${issue}`),
      ...annualIssues.map((issue) => `${month} 上一财年发货：${issue}`),
    ]);
    if (readIssues.length) result.summary.requiredProductionTons = null;
    result.summary.missing.push(...readIssues);
    result.missing.push(...readIssues);
    result.missing.push(...productIssues);
    if (reportedWithoutRate.size)
      result.missing.push(
        `${reportedWithoutRate.size} 个基地与商品组合有纠偏提报，但计划占比表缺行。详见需求拆分导出的提报数量口径。`,
      );
    result.missing.push(
      '占比按当前产品明细的物料编码、物料组编码和基地逐层计算。缺一侧时整组用另一侧，两侧都不可用时拆分为0，未分配量单列。池外记录单列。',
    );
    if (demo(draft.productSource)) result.missing.push('原型产品清单未接入后续计算');
    if (validShipment && openingInventory.some((row) => !knownProducts.has(rowKey(row))))
      result.missing.push('部分发货结存尚无本版本产品对应');
    result.demandDiagnostics = buildDemandDiagnostics(result, workflowInput.categoryDemand);
    return result;
  }
  return { preview, startPlan, categoryComputation };
}

const previewDisplayFields = new Set([
  'reportAmounts',
  'productPrices',
  'annual',
  'annualRead',
  'annualSource',
  'history',
  'historyRead',
  'historySource',
  'delivery',
  'deliveryRead',
  'deliverySource',
]);

export function createMpsWorkflowPreview() {
  let previous;
  return (draft, relations, shipment, categorySources, scope) => {
    const fields = Object.keys(draft).filter((key) => !previewDisplayFields.has(key));
    const capacity =
      !relations?.month || relations.month === draft.month
        ? relations?.sources?.sku_capacity
        : undefined;
    const transfers = relations?.sources?.transfers;
    const capacityInput = capacity?.length ? capacity : undefined;
    const transferInput = transfers?.length ? transfers : undefined;
    if (
      previous &&
      previous.scope === scope &&
      fields.length === previous.fields.length &&
      fields.every(
        (key) => Object.hasOwn(previous.draft, key) && previous.draft[key] === draft[key],
      ) &&
      previous.month === relations?.month &&
      previous.capacity === capacityInput &&
      previous.transfers === transferInput &&
      previous.shipment === shipment &&
      previous.categorySources === categorySources
    )
      return previous.result;
    const result = buildMpsWorkflow(draft, relations, shipment, undefined, categorySources);
    previous = {
      draft,
      fields,
      scope,
      month: relations?.month,
      capacity: capacityInput,
      transfers: transferInput,
      shipment,
      categorySources,
      result,
    };
    return result;
  };
}
