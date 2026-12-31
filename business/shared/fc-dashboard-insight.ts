const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
const number = (value: unknown): number | null =>
  (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;

export function branchDashboardEvidence(input: {
  warehouseCode: string;
  warehouseName: string;
  asOf: string;
  cycleDays: number;
  parts: unknown;
  localPlanTrial: boolean;
  forecastDays: number | null;
  recommendedQty: number | null;
  missingCalculationCount: number;
  currentOrderShortageQty: number | null;
}) {
  const parts = record(input.parts);
  const source = (name: string) => record(parts[name]);
  const summary = (name: string): Record<string, unknown> => {
    const value = source(name);
    return value.error ? {} : record(value.summary);
  };
  const plan = summary('replenishment');
  const stock = summary('branch-stock');
  const shortage = source('current-shortage');
  const currentRows = Array.isArray(shortage.rows) ? shortage.rows.map(record) : [];
  const currentSum = (field: string) => {
    const values = currentRows.map((row) => number(row[field]));
    return shortage.error || !values.length || values.some((value) => value === null)
      ? null
      : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  };
  const available = number(stock.available_qty) ?? number(plan.available_qty);
  const totalRows = number(plan.row_count);
  const comparable = input.localPlanTrial ? null : number(plan.comparable_sku_count);
  const deviation = input.localPlanTrial ? null : number(plan.known_inventory_deviation_qty);
  const comparableTarget = input.localPlanTrial
    ? null
    : number(plan.comparable_target_inventory_qty);
  const target = input.localPlanTrial ? null : number(plan.known_target_inventory_qty);
  const excluded = input.localPlanTrial ? null : number(plan.missing_target_count);
  const eligible =
    totalRows !== null && excluded !== null && excluded >= 0 && excluded <= totalRows
      ? totalRows - excluded
      : null;
  const complete =
    totalRows !== null && totalRows > 0 && comparable === totalRows && excluded === 0;
  const risk = number(stock.overaged_qty);
  const strict = number(stock.days91_plus_qty);
  const validAge = risk !== null && strict !== null && strict >= 0 && strict <= risk;
  const targetCoverage =
    target === null || eligible === null || eligible === 0
      ? '暂无可核实的有效目标'
      : excluded === 0
        ? '全部记录均有目标'
        : '已有有效目标，未满足计算条件的分仓与SKU组合按口径排除';
  const missing = [
    '缺口影响订单数',
    '分仓×品类缺口排名',
    '分仓×品类偏差排名',
    '风险品类集合及SKU交集',
    ...(validAge ? [] : ['91天及以上库存与60–90天库存（现有60/90阈值汇总不用于替代）']),
    '未来7/14日预计新增超龄',
    ...(available === null ? ['当前可用库存'] : []),
    ...(target === null ? ['目标库存'] : []),
    ...(deviation === null ? ['现存量减目标量的库存差额'] : []),
  ];
  return {
    scope: {
      warehouseCode: input.warehouseCode || '全部分仓',
      warehouseName: input.warehouseName,
      asOf: input.asOf,
      unit: '件',
    },
    totals: {
      currentAvailableQty: available,
      targetInventoryQty: excluded === 0 ? target : null,
      orderAdjustedAvailableQty: input.localPlanTrial
        ? null
        : number(plan.order_adjusted_available_qty),
      inventoryDeviationQty: complete ? deviation : null,
      inventoryDeviationPercent:
        complete && deviation !== null && comparableTarget !== null && comparableTarget > 0
          ? (deviation / comparableTarget) * 100
          : null,
      currentOrderShortageQty: shortage.error ? null : input.currentOrderShortageQty,
      shortageSkuCount:
        number(plan.missing_order_adjusted_count) === 0
          ? number(plan.known_shortage_sku_count)
          : null,
      affectedOrderCount: null,
      targetMissingSkuCount: input.localPlanTrial ? null : number(plan.missing_target_count),
    },
    comparison: {
      scope: complete ? '全范围可比' : '仅同一SKU与分仓交集，不能代表全仓',
      skuLocations: comparable,
      orderAdjustedAvailableQty:
        deviation !== null && comparableTarget !== null ? comparableTarget + deviation : null,
      targetInventoryQty: comparableTarget,
      inventoryDeviationQty: deviation,
      inventoryDeviationPercent:
        deviation !== null && comparableTarget !== null && comparableTarget > 0
          ? (deviation / comparableTarget) * 100
          : null,
    },
    skuIntersections: { missingTargetAndCalculation: null },
    decisionEvidence: {
      slowSalesAndAgingConfirmed: false,
      recommendationAllocatedToUrgentSkus: false,
      allowedActions: ['核对缺失目标的口径', '补齐补货计算要素', '核对紧急SKU的备单与调拨情况'],
    },
    operations: {
      monthlyInbound: {
        value: null,
        status: 'not_queried',
        reason:
          '本页摘要未读取运营观察；仅使用本轮operations上下文或固定运营查询返回的入库量，不从截图或历史回答填入。',
      },
      throughput: {
        value: null,
        status: 'not_queried',
        reason: '仅在运营观察来源读取成功后解释；禁止引用历史对话或截图数值作为当前结果。',
      },
    },
    rankings: { shortage: null, deviation: null, complete: false },
    categoryStructure: null,
    aging: {
      days91PlusQty: validAge ? strict : null,
      days91PlusPercent: null,
      days60To90Qty: validAge ? risk - strict : null,
    },
    replenishment: {
      recommendedQty: input.recommendedQty,
      missingCalculationCount: input.missingCalculationCount,
      urgentSkuCount: input.localPlanTrial ? null : number(plan.urgent_sku_count),
      transferPreparingQty: number(plan.known_preparing),
      transferInTransitQty: number(plan.known_in_transit),
      alreadyDeductedFromRecommendation: true,
    },
    customerOrders: {
      direction: '分仓向下游客户供货',
      monthlyDemandQty: number(summary('orders').demand),
      monthlyShippedQty: number(summary('orders').shipped),
      monthlyFulfillmentRate: number(summary('orders').fulfillment_rate),
      currentDemandQty: currentSum('demand'),
      pendingQty: currentSum('remaining'),
      currentBranchAllocatedQty: currentSum('allocated'),
      coverage:
        '月度满足率取考核订单的最终需求和缺货量，包含未发出货的有效考核行。当前订单取分仓有效未完成客户订单。',
    },
    sales: {
      last30DaysQty: number(plan.rolling_ship_positive),
      last30DaysDailyQty: number(plan.rolling_ship_daily),
    },
    turnover: {
      forecastDays: input.forecastDays,
      basis:
        '可用库存加有效调拨在途量，除以未来30日计划日均出货量。仅纳入三个要素都有效的同一分仓/SKU记录；合计日均为零时周转未知。',
    },
    coverage: {
      kind: complete ? '全范围可比' : '仅已核实可比子集，不能判断整体高低库存',
      targetCoverage,
      eligibleTargetSkuLocations: eligible,
      excludedTargetSkuLocations: excluded,
      eligibleTargetQty: eligible !== null && eligible > 0 ? target : null,
      totalSkuLocations: totalRows,
      comparableSkuLocations: comparable,
      comparableTargetQty: comparableTarget,
      missingOrderAdjustedCount: number(plan.missing_order_adjusted_count),
      inventorySnapshot: source('branch-stock').snapshotDate ?? null,
      planSnapshot: source('replenishment').snapshotDate ?? null,
      orderSnapshot: shortage.snapshotDate ?? null,
      planVersion: source('replenishment').inventoryVersion ?? null,
      planSource: input.localPlanTrial
        ? '人工导入试算；目标口径未进入全量摘要'
        : '分仓同步表及近30日发货依据',
      cycleDays: input.cycleDays,
      missingFields: missing,
      failures: Object.entries(parts)
        .filter(([, value]) => record(value).error)
        .map(([name, value]) => ({
          source: name,
          message: record(value).error,
        })),
    },
    definitions: {
      targetScope:
        '目标仅汇总有效计划与补货周期齐全的分仓与SKU组合，零计划有效。1至20日用当月计划，21日起用次月计划，按计划月自然天数折算日均出货量，乘以补货周期加3天。排除数按分仓与SKU组合计数，不是缺计划的独立商品数。有有效目标时禁止称全仓目标缺失。',
      inventoryDeviation:
        '高低库存判断只比较comparison中的同一SKU交集：现存量=该交集目标+差额。totals.currentAvailableQty是全仓可用库存，不能与子集目标、差额或偏差率配对比较。可用库存不含在途。',
      unknown:
        'null为缺失。异常或缺失记录不参与其指标汇总，其余有效记录继续计算，保留忽略数量；零值有效，不把未知事实当0。',
      ranking: '当前没有全量分仓×品类排名或SKU交集证据，不使用列表当前页排名或解释错配原因。',
      intersections:
        '缺目标个数和缺计算要素个数均为独立计数，没有SKU交集，不能断言集中在相同SKU、相同批次或同一原因，也不能用两计数接近推断重叠。',
      actions:
        '没有动销偏慢且货龄偏长的同范围证据，不建议停补或去化。建议补货是可计算SKU合计，没有分配到紧急SKU的明细，不把合计建议量分配给紧急SKU。缺少这些证据时只建议核对口径、计算要素、备单和调拨情况。',
      aging: '分仓大日期阈值为91天及以上，不使用基地61天阈值，也不使用现有90天汇总冒充91天。',
    },
  };
}
