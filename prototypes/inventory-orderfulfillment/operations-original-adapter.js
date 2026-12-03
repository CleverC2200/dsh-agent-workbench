import { operationsExportCell } from './operations-export.mjs';
import { templateOperationsTableCell } from './operations-table-cell.mjs';
import { createOperationsLoader } from './operations-loader.mjs';
import { bucketOrderAges } from './operations-model.mjs';
import { enrichOriginalData, operationsBaseNames } from './operations-original-data.mjs';
import { bindDocumentedPendingShortages } from './operations-document-shortage.mjs';
import { documentedNextDeadline } from './operations-document-metrics.mjs';
import { operationsViewInvalidations } from './operations-view-cache.mjs';
import { operationsTooltip } from './operations-tooltip.mjs';
import { bindDocumentedItemOpenings } from './operations-item-data.mjs';
import {
  documentedProgressSeries,
  documentedAchievementSeries,
  documentedPendingAgeChart,
  documentedRegionalCauseUnits,
  documentedItemRateGroups,
  documentedRegionalCausePie,
  documentedRateGroups,
  documentedChartAxes,
} from './operations-document-charts.mjs';
import { knownShortageSummary, knownOrderPlanSummary } from './operations-original-aggregation.mjs';

document.querySelector('#c_base_rate + .legend-inline')?.remove();
const snapshotDay = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const escaped = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const unknown = (value) =>
  value === null
    ? NaN
    : Array.isArray(value)
      ? value.map(unknown)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unknown(item)]))
        : value;
const preparedTemplates = Object.fromEntries(
  Object.entries(ORIGINAL_TEMPLATES).map(([name, value]) => [name, unknown(value)]),
);
const rowTemplate = (name) => structuredClone(preparedTemplates[name]);
const finite = (value) =>
  value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : NaN;
const total = (rows, key) =>
  rows.length && rows.every((row) => Number.isFinite(row[key]))
    ? rows.reduce((sum, row) => sum + row[key], 0)
    : NaN;
let port,
  connected = false,
  sequence = 0,
  active = 'overview';
const pending = new Map(),
  cache = new Map();
const needs = {
  overview: [
    'plan.base',
    'orders.age',
    'stock.sku',
    'shortage.sku',
    'orders.facts',
    'supply.branch',
  ],
  base: ['plan.base', 'stock.sku', 'orders.facts', 'warehouse.stock'],
  region: ['plan.region', 'orders.facts', 'orders.received.region'],
  unopen: ['orders.pending', 'orders.facts'],
  item: [
    'orders.opened.item',
    'plan.item',
    'plan.sku',
    'stock.sku',
    'orders.facts',
    'sku.attributes',
    'product.attributes',
    'product.master.attributes',
  ],
  shortage: [
    'shortage.sku',
    'stock.sku',
    'supply.oem.stock',
    'orders.shipment.default',
    'supply.pickup',
    'supply.branch',
    'sku.attributes',
    'stock.age',
    'product.unit.factors',
    'production.future',
    'orders.facts',
    'product.attributes',
    'product.master.attributes',
  ],
  warehouse: ['warehouse.stage', 'orders.facts', 'warehouse.stock', 'orders.opened.warehouse'],
};
for (const key of Object.keys(needs)) {
  needs[key].unshift('plan.nodes');
  needs[key].push('orders.received', 'orders.opened', 'stock.controls', 'orders.shipment');
}
const originalSwitch = switchTab;
const originalChart = chart;
const chartMissingReasons = {
  c_ov_reason:
    '存在缺数量、多原因或未归类订单，三类原因尚不能覆盖全部未开量；不能把已知部分画成全量占比',
  c_ov_gap:
    '应达公式与计划已接；完整自然月下单、开单、发货分子仍不可判定，不用已知小计冒充完整达成率',
  c_reg_prog: '当前所选范围原因数量未完整对平；有组织明细数据，但尚不能计算整个范围的原因占比',
  c_reg_rate: '承诺超期缺少从到货时间倒推开单时间的提前量规则，不能凑成完整账龄占比',
  c_item_unopen: '品项数量缺失或存在未识别品项，已知小计可显示，但不能计算全部品项订单占比',
  c_wh_pie:
    '模板仅有已开未派、已派未到、装车中三类；源中另有备单完毕、提货中，且部分数量不完整，不能当作全部待发占比',
  c_un_rsn: '部分订单原因或数量不能完整归入互斥分类，不能把可确认部分画成全部原因占比',
  wd_trend: '当前基地与仓点没有可确认关联的备单完成事件；不从当前状态反推历史，不将缺日期补0',
};
chart = (id, opt) => {
  if (id === 'c_base_rate' || (id === 'c_rate_dist' && unopenTab !== 'item')) {
    const field = id === 'c_base_rate' ? 'base' : UNOPEN_EXTRA_MAP[unopenTab]?.dist;
    const keys = ['rate95', 'rate90_95', 'rate80_90', 'rate70_80', 'rateBelow70', 'unallocated'];
    const observed = documentedRateGroups(D.orderDetail, field);
    const groups =
      id === 'c_base_rate'
        ? BASES.map(
            (base) =>
              observed.find((row) => row.label === base.base) ?? {
                label: base.base,
                known: 0,
                unknown: D.orderDetail.filter((row) => row.base === base.base).length,
                quantities: Object.fromEntries(keys.map((key) => [key, NaN])),
              },
          )
        : observed.slice(0, 12).reverse();
    opt = {
      ...opt,
      yAxis: { ...opt.yAxis, data: groups.map((row) => row.label) },
      series: opt.series.map((series, index) => ({
        ...series,
        data: groups.map((row) =>
          id === 'c_base_rate'
            ? Number(
                (
                  (100 * row.quantities[keys[index]]) /
                  Object.values(row.quantities).reduce((a, b) => a + b, 0)
                ).toFixed(1),
              )
            : row.counts[keys[index]],
        ),
      })),
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const row = groups.find((row) => row.label === params[0]?.axisValueLabel);
          if (!row) return '—';
          return (
            escaped(row.label) +
            '；可判定 ' +
            row.known +
            ' 单，另有 ' +
            row.unknown +
            ' 单数量未确认<br/>' +
            params
              .map(
                (point) =>
                  escaped(point.seriesName) +
                  '：' +
                  point.value +
                  (id === 'c_base_rate' ? '%' : '张'),
              )
              .join('<br/>') +
            '<br/>分布仅包含可判定订单，未知订单不补零，不代表全量占比'
          );
        },
      },
    };
    if (groups.some((row) => row.known > 0) && !D.liveCharts.includes(id)) D.liveCharts.push(id);
  }
  if (id === 'c_rate_dist' && unopenTab === 'item') {
    const groups = documentedItemRateGroups(D.orderDetail).reverse(),
      keys = ['rate95', 'rate90_95', 'rate80_90', 'rate70_80', 'rateBelow70', 'unallocated'];
    opt = {
      ...opt,
      yAxis: { ...opt.yAxis, data: groups.map((row) => row.item) },
      series: opt.series.map((series, index) => ({
        ...series,
        data: groups.map((row) => row.counts[keys[index]]),
      })),
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const group = groups.find((row) => row.item === params[0]?.axisValueLabel);
          if (!group) return '—';
          return (
            escaped(group.item) +
            '；可判定 ' +
            group.known +
            ' 单，另有 ' +
            group.unknown +
            ' 单品项或数量未确认，未计入<br/>' +
            params
              .map((point) => escaped(point.seriesName) + '：' + num(point.value) + '张')
              .join('<br/>') +
            '<br/>按整单占用率在包含该品项的可判定订单中分档；同单可含多品项，各品项张数不能相加作为全量张数'
          );
        },
      },
    };
    if (groups.length && !D.liveCharts.includes(id)) D.liveCharts.push(id);
  }
  if (id === 'c_reg_prog') {
    const values = documentedRegionalCausePie(D.areaProgress, regLevel, regRegion, regProv);
    const organizationKnown =
      regLevel > 0 ||
      (D.documentedPendingGroups ?? []).every((entry) =>
        entry.source.every((row) =>
          [row.region_name, row.province_region_name, row.sales_group_name].every(
            (value) => value != null && value !== '',
          ),
        ),
      );
    if (values && organizationKnown) {
      opt = {
        ...opt,
        series: opt.series.map((series) => ({
          ...series,
          data: series.data.map((point, index) => ({ ...point, value: values[index] })),
        })),
      };
      if (!D.liveCharts.includes(id)) D.liveCharts.push(id);
    } else D.liveCharts = D.liveCharts.filter((name) => name !== id);
    const node = $(id);
    if (node)
      node.title =
        '仅在当前所选组织归属已确认、原因分类完整且与未开总量对平时绘制；全局缺口不会被归零';
  }
  if (id === 'wd_trend') {
    opt = {
      ...opt,
      tooltip: {
        trigger: 'axis',
        formatter: (params) =>
          escaped(params[0]?.axisValueLabel ?? '') +
          '<br/>' +
          params
            .map(
              (point) =>
                escaped(point.seriesName) +
                '：' +
                (Number.isFinite(point.value) ? num(point.value) : '—') +
                '件',
            )
            .join('<br/>') +
          '<br/>按备单完成时间和发货仓汇总已关联出库单；缺日期、仓点或数量冲突的未计入；空日期不补0',
      },
    };
    const node = $(id);
    if (node)
      node.title =
        '近11日备单完成事件可确认小计；不等同实际发货，不从当前状态反推历史，不将缺日期补0';
  }
  if (id === 'c_ov_age' && Array.isArray(D.documentedPendingGroups)) {
    const ages = documentedPendingAgeChart(D.orderDetail, snapshotDay());
    opt = {
      ...opt,
      series: opt.series.map((series) => ({
        ...series,
        data: series.data.map((point, index) => ({ ...point, value: ages.values[index] })),
      })),
      tooltip: {
        trigger: 'item',
        formatter: (point) =>
          escaped(point.name) +
          '：' +
          num(point.value) +
          '张；已确认创建日期 ' +
          ages.known +
          '/' +
          ages.total +
          ' 单，未知日期 ' +
          ages.unknown +
          ' 单未计入',
      },
    };
    if (ages.known > 0 && !D.liveCharts.includes(id)) D.liveCharts.push(id);
  }
  if (id === 'c_reg_unopen') {
    const units = documentedRegionalCauseUnits(
      D.areaProgress,
      regLevel,
      regRegion,
      regProv,
    ).reverse();
    opt = {
      ...opt,
      yAxis: { ...opt.yAxis, data: units.map((row) => row.key) },
      series: opt.series.map((series) => ({
        ...series,
        data: units.map((row) => Number(((100 * row.causes[series.name]) / row.total).toFixed(1))),
      })),
    };
    if (units.length && !D.liveCharts.includes(id)) D.liveCharts.push(id);
    const node = $(id);
    if (node)
      node.title =
        '仅显示原因分类完整、四类数量与未开总量对平的区域；其他区域不补0；不代表全国完整原因占比';
  }
  opt = documentedChartAxes({ ...opt, tooltip: operationsTooltip(opt.tooltip) });
  const result = originalChart(id, opt),
    node = $(id);
  if (node?.textContent === '—' && chartMissingReasons[id]) node.title = chartMissingReasons[id];
  return result;
};
const originalCatBar = catBar;
catBar = (id, labels, series, extra = {}) => {
  if (!['c_ov_funnel', 'c_base_prog', 'c_base_unopen', 'c_ov_gap', 'c_item_ship'].includes(id))
    return originalCatBar(id, labels, series, extra);
  const values =
    id === 'c_item_ship'
      ? series.map((entry) =>
          entry.name !== '累计开单'
            ? entry
            : {
                ...entry,
                data: entry.data.map((value, index) => {
                  const opening = D.itemOpenings?.[labels[index]];
                  return !Number.isFinite(value) && Number.isFinite(opening?.knownQuantity)
                    ? {
                        value: Math.round(opening.knownQuantity),
                        sourceScope:
                          '已确认开单小计；覆盖 ' +
                          opening.known +
                          '/' +
                          opening.groups +
                          ' 组；另有 ' +
                          opening.unresolvedGroups +
                          ' 组品项或销售归属未确认，不计入完整进度',
                      }
                    : value;
                }),
              },
        )
      : id === 'c_ov_gap'
        ? documentedAchievementSeries(labels, series, D)
        : documentedProgressSeries(labels, series, D);
  if (
    ['c_base_unopen', 'c_ov_gap'].includes(id) &&
    values.some((item) =>
      item.data.some((point) =>
        Number.isFinite(point && typeof point === 'object' ? point.value : point),
      ),
    ) &&
    !D.liveCharts.includes(id)
  )
    D.liveCharts.push(id);
  return originalCatBar(id, labels, values, {
    ...extra,
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params) =>
        escaped(params[0]?.axisValueLabel ?? '') +
        '<br/>' +
        params
          .map(
            (item) =>
              item.marker +
              escaped(item.seriesName) +
              '：' +
              (item.value != null && item.value !== '' && Number.isFinite(Number(item.value))
                ? num(item.value)
                : '—') +
              (/进度|达成率/.test(item.seriesName) ? '%' : '件') +
              (item.data?.sourceScope ? '（' + escaped(item.data.sourceScope) + '）' : ''),
          )
          .join('<br/>'),
    },
  });
};
const originalKpis = renderKPI;
renderKPI = () => {
  originalKpis();
  const cards = [...document.querySelectorAll('#kpis .kpi')];
  for (const card of cards) {
    card.querySelectorAll('.tag').forEach((tag) => (tag.textContent = '—'));
    card.querySelectorAll('.bar i').forEach((bar) => (bar.style.width = '0%'));
  }
  const templateFootnotes = cards.map((card) => card.querySelector('.foot').innerHTML);
  if (cards[0])
    cards[0].querySelector('.foot').innerHTML =
      '纠偏计划 ' +
      f(D.correctionPlan) +
      ' <span class="tag info">差 —</span><span style="display:block;color:#94a3b8;font-size:10px;margin-top:1px">纠偏−评估差异 · 总计划(DMS) ' +
      f(D.baseProgress.find((row) => row.base === '合计')?.planDms) +
      '</span>';
  if (cards[1]) {
    const row = D.baseProgress.find((row) => row.base === '合计');
    const partial = !Number.isFinite(row?.orderTotal) && Number.isFinite(row?.orderedKnown);
    cards[1].querySelector('.foot').textContent =
      '报单进度 — / 应达 — · 下单合计 ' +
      (partial
        ? '已知 ' +
          f(row.orderedKnown) +
          '；覆盖 ' +
          num(row.orderCovered) +
          '/' +
          num(row.orderSourceRows) +
          '条'
        : f(row?.orderTotal));
  }
  if (cards[2])
    cards[2].querySelector('.foot').textContent = '开单进度 — / 应达 — · 参考月度评估计划量';
  if (cards[3])
    cards[3].querySelector('.foot').textContent = '发货进度 — / 应达 — · 参考月度评估计划量';
  if (cards[5]) cards[5].querySelector('.foot').textContent = '占未开 — · 承诺超期 —';
  if (cards[4])
    cards[4].title =
      '来源库存快照 ' +
      [...new Set((cache.get('stock.sku')?.rows ?? []).map((row) => row.stock_date))].join('、') +
      '；源字段：未备单订单量／未开订单量。';
  const shortage = knownShortageSummary(D.sku);
  if (cards[7]) {
    cards[7].querySelector('.val').textContent = shortage.knownSkus
      ? '已知 ' + f(shortage.qty)
      : '—';
    cards[7].querySelector('.foot').textContent = shortage.knownSkus
      ? '已关联来源小计；' + num(shortage.skus) + '个基地/SKU有缺货；全量覆盖待确认'
      : '当前累计缺货 —（—个SKU）· 全量缺货 —';
  }
  const pendingShip = D.baseProgress.find((row) => row.base === '合计');
  if (
    cards[6] &&
    !Number.isFinite(pendingShip?.pendingShip) &&
    Number.isFinite(pendingShip?.pendingShipKnown)
  ) {
    cards[6].querySelector('.val').textContent = '已知 ' + f(pendingShip.pendingShipKnown);
    cards[6].title =
      '数量完整的仓点小计；覆盖 ' +
      pendingShip.pendingShipCovered +
      '/' +
      pendingShip.pendingShipSourceRows +
      ' 个仓点，未覆盖部分未知。';
  }
  if (cards[8] && D.rateCoverage?.totalOrders) {
    if (!Number.isFinite(D.rate90above.qty) && D.rateCoverage.knownOrders > 0)
      cards[8].querySelector('.val').textContent = '已知 ' + f(D.rateCoverage.highQty);
    cards[8].querySelector('.foot').textContent =
      '可判定 ' +
      num(D.rateCoverage.knownOrders) +
      '/' +
      num(D.rateCoverage.totalOrders) +
      '单，其中>90%为' +
      num(D.rateCoverage.highOrders) +
      '单；未完整覆盖时不计算全量占比';
  }
  for (const [index, card] of cards.entries()) {
    const foot = card.querySelector('.foot');
    if (foot.innerHTML !== templateFootnotes[index])
      card.title = [card.title, foot.textContent].filter(Boolean).join('；');
    foot.innerHTML = templateFootnotes[index];
    card.querySelector('.val').textContent = card
      .querySelector('.val')
      .textContent.replace(/^已知 /, '');
  }
  const order = D.baseProgress.find((row) => row.base === '合计');
  if (cards[3] && order?.documentedShipmentCoverage)
    cards[3].title =
      '按SAP交货单实际发货日期关联执行单；EA按执行明细转换率折件；仅出库单去重后数量核对一致且日期窗口可判定的部分可计算；覆盖 ' +
      order.documentedShipmentCoverage.known +
      '/' +
      order.documentedShipmentCoverage.total +
      ' 组，已知小计 ' +
      num(order.natShipKnown) +
      '件；未完整覆盖时保留横线，不把计划表累计发货作为该指标';
  if (cards[2] && !Number.isFinite(order?.natOpen) && Number.isFinite(order?.natOpenKnown)) {
    cards[2].querySelector('.val').textContent = f(order.natOpenKnown);
    cards[2].title =
      '按订单跟踪表备单完成时间汇总出库占用量折合件；执行单及出库单去重；可判定 ' +
      order.documentedOpeningCoverage.known +
      '/' +
      order.documentedOpeningCoverage.groups +
      ' 组；其余部分未知，不用于完整进度计算';
  }
  if (
    cards[1] &&
    !Number.isFinite(order?.natOrder) &&
    Number.isFinite(order?.naturalOrderedKnown)
  ) {
    cards[1].querySelector('.val').textContent = f(order.naturalOrderedKnown);
    cards[1].title =
      '按OMS接收时间汇总自然月调整需求量备份，原始来源行去重；已知小计，不用于完整进度计算';
  }
  if (cards[4] && order?.unopenedCoverage) {
    if (!Number.isFinite(order.unopened) && Number.isFinite(order.unopenedKnown))
      cards[4].querySelector('.val').textContent = f(order.unopenedKnown);
    cards[4].title =
      '按文档汇总备单中调整需求量；已剔除安全库存、调账、虚拟1/2、短拨和外协；数量覆盖 ' +
      order.unopenedCoverage.covered +
      '/' +
      order.unopenedCoverage.total +
      ' 个逻辑需求；不完整时只显示已知小计';
    for (const [label, field] of [
      ['缺货', 'lackFactor'],
      ['销售', 'salesFactor'],
    ])
      if (!Number.isFinite(order[field]) && Number.isFinite(order.documentedCauseKnown?.[field]))
        cards[4].querySelector('.foot').innerHTML = cards[4]
          .querySelector('.foot')
          .innerHTML.replace(label + ' —', label + ' ' + f(order.documentedCauseKnown[field]));
  }
  if (cards[7] && D.documentedShortage)
    cards[7].title =
      '按文档截至当前时点的备单中未占用需求减现可用量；每个库存池只抵扣一次；可判定 ' +
      D.documentedShortage.valuedPools +
      '/' +
      D.documentedShortage.pools +
      ' 个池，另有 ' +
      D.documentedShortage.unresolvedGroups +
      ' 个需求归属不明；只显示可判定小计';
  if (cards[5] && order?.deadlineCoverage) {
    if (!Number.isFinite(order.overdue) && Number.isFinite(order.overdueKnown))
      cards[5].querySelector('.val').textContent = f(order.overdueKnown);
    cards[5].title =
      '按最晚开单时间与当前时刻比较，汇总备单中调整需求量；截止时间及数量可判定 ' +
      order.deadlineCoverage.known +
      '/' +
      order.deadlineCoverage.total +
      ' 个逻辑需求；缺时间、缺量或拆单跨时段保留未知';
  }
  if (cards[0] && !Number.isFinite(order?.planEval) && Number.isFinite(order?.planEvalKnown)) {
    cards[0].querySelector('.val').textContent = f(order.planEvalKnown);
    cards[0].title =
      '月评估计划已知小计；覆盖 ' +
      order.planEvalCoverage.covered +
      '/' +
      order.planEvalCoverage.total +
      ' 个基地SKU；版本 ' +
      (D.assessmentSelection?.version ?? '未知') +
      '；计划月份 ' +
      (D.assessmentSelection?.month ?? '未知') +
      '；缺失部分未知，不作完整比率分母';
  }
  if (cards[1] && !Number.isFinite(order?.orderTotal) && Number.isFinite(order?.orderedKnown))
    cards[1].querySelector('.foot').innerHTML = templateFootnotes[1].replace(
      '下单合计 —',
      '下单合计 ' + f(order.orderedKnown),
    );
};
const originalTable = Table;
const originalRegionRow = regionRow;
regionRow = (key, rows, extra) => {
  const result = originalRegionRow(key, rows, extra);
  const organizations = new Set(
    rows.map((row) => JSON.stringify([row.region, row.province, row.salesGroup])),
  );
  const candidates = D.orderDetail.filter((order) =>
    order.organizationKeys?.some((key) => organizations.has(key)),
  );
  const complete = candidates.filter((order) =>
    order.organizationKeys.every((key) => organizations.has(key)),
  );
  const rate = documentedRateGroups(complete, () => '当前组织')[0];
  if (rate) {
    result.rateKnownValues = rate.quantities;
    result.rateKnownCoverage = {
      known: rate.known,
      unknown: rate.unknown + candidates.length - complete.length,
    };
  }
  const selected = (D.documentedPendingGroups ?? []).filter(
    (entry) =>
      entry.source.length &&
      entry.source.every((source) =>
        organizations.has(
          JSON.stringify([
            escaped(source.region_name),
            escaped(source.province_region_name),
            escaped(source.sales_group_name),
          ]),
        ),
      ),
  );
  const quantities = selected.filter((entry) =>
    Number.isFinite(finite(entry.quantity.adjusted_qty)),
  );
  result.unopenKnown = quantities.length
    ? quantities.reduce((sum, entry) => sum + Number(entry.quantity.adjusted_qty), 0)
    : NaN;
  result.unopenCoverage = { known: quantities.length, total: selected.length };
  const known = rows.filter(
    (row) => row.deadlineCoverage?.known > 0 && Number.isFinite(row.overdueKnown),
  );
  result.overdueKnown = known.length ? known.reduce((sum, row) => sum + row.overdueKnown, 0) : NaN;
  result.deadlineCoverage = {
    known: rows.reduce((sum, row) => sum + (row.deadlineCoverage?.known ?? 0), 0),
    total: rows.reduce((sum, row) => sum + (row.deadlineCoverage?.total ?? 0), 0),
  };
  return result;
};
const knownDmsPlan = (row) => {
  const rows = (Array.isArray(row.orderSources) ? row.orderSources : []).filter((source) =>
    Number.isFinite(finite(source.adjusted_plan)),
  );
  return rows.length ? rows.reduce((sum, source) => sum + Number(source.adjusted_plan), 0) : NaN;
};
const originalRateCols = rateCols;
rateCols = (getRate) => {
  const selections = new WeakMap();
  const select = (row) => {
    if (selections.has(row)) return selections.get(row);
    const full = getRate(row) ?? {};
    let result = { values: full, partial: false };
    if (
      !Object.values(full).length ||
      Object.values(full).some((value) => !Number.isFinite(value))
    ) {
      if (row.rateKnownValues)
        result = { values: row.rateKnownValues, partial: true, ...row.rateKnownCoverage };
      const field = row.pickup ? 'pickup' : row.base ? 'base' : null;
      if (field) {
        const candidates = D.orderDetail.filter((order) => !row.base || order.base === row.base);
        const group = documentedRateGroups(candidates, field).find(
          (group) => group.label === row[field],
        );
        if (group)
          result = {
            values: group.quantities,
            partial: true,
            known: group.known,
            unknown: group.unknown,
          };
      }
    }
    selections.set(row, result);
    return result;
  };
  return originalRateCols((row) => select(row).values).map((column) => ({
    ...column,
    fmt: (value, row) => {
      const selected = select(row),
        formatted = column.fmt(value, row);
      return selected.partial
        ? '<span title="满足率分档可判定小计；' +
            selected.known +
            ' 单已确认，' +
            selected.unknown +
            ' 单未知；占比仅在已确认样本内计算">' +
            formatted +
            '</span>'
        : formatted;
    },
    raw: (_value, row) =>
      select(row).partial ? '已知 ' + select(row).values[column.k] : select(row).values[column.k],
  }));
};
const originalAgeCols = ageCols;
ageCols = (prefix) =>
  originalAgeCols(prefix).map((column) => ({
    ...column,
    fmt: (value, row) => {
      const summary = row[prefix];
      if (
        summary &&
        !Number.isFinite(summary[column.k]) &&
        Number.isFinite(summary.known?.[column.k])
      ) {
        const known = summary.known[column.k],
          covered = summary.coverage?.[column.k] ?? summary.coverage?.age;
        return (
          '<span title="可判定小计；覆盖 ' +
          covered +
          '/' +
          summary.coverage.total +
          ' 单；其余未知，未补零">' +
          (column.k === 'qty' ? fv(known) : num(known)) +
          '</span>'
        );
      }
      return column.fmt(value, row);
    },
  }));
Table = (host, cfg) => {
  if (host === 't_region')
    cfg = {
      ...cfg,
      rows: cfg.rows.map((row) =>
        row.salesGroup
          ? Object.assign({}, row, regionRow(row.salesGroup, [row]), {
              group: row.salesGroup,
              pending: row.pendingShip,
            })
          : row,
      ),
    };
  const protectedConfig = {
    ...cfg,
    cols: cfg.cols.map((column) => ({
      ...column,
      fmt: (value, row) => {
        if (host === 't_item' && column.k === 'open' && !Number.isFinite(value)) {
          const opening = D.itemOpenings?.[row.item];
          if (Number.isFinite(opening?.knownQuantity))
            return (
              '<span title="已确认开单小计；覆盖 ' +
              opening.known +
              '/' +
              opening.groups +
              ' 组；另有 ' +
              opening.unresolvedGroups +
              ' 组品项或销售归属未确认，不代表全量">' +
              fv(opening.knownQuantity) +
              '</span>'
            );
        }
        if (column.k === 'unopen' && !Number.isFinite(value) && Number.isFinite(row.unopenKnown))
          return (
            '<span title="当前组织可判定未开需求小计；数量覆盖 ' +
            row.unopenCoverage.known +
            '/' +
            row.unopenCoverage.total +
            ' 组；跨组织或缺值部分未计入">' +
            fv(row.unopenKnown) +
            '</span>'
          );
        if (column.k === 'planDms' && !Number.isFinite(value) && Number.isFinite(knownDmsPlan(row)))
          return (
            '<span title="已提供纠偏计划的来源分组小计；缺少计划的组织未计入，不代表全量">' +
            fv(knownDmsPlan(row)) +
            '</span>'
          );
        if (
          value &&
          typeof value === 'object' &&
          !Number.isFinite(value.qty) &&
          Number.isFinite(value.known?.qty)
        )
          return (
            '<span title="数量可判定小计；覆盖 ' +
            value.coverage.qty +
            '/' +
            value.coverage.total +
            ' 单；其余未知，未补零">' +
            fv(value.known.qty) +
            '</span>'
          );
        if (
          ['maxShip', 'avgShip', 'maxOpen', 'avgOpen'].includes(column.k) &&
          row.documentedOpeningHistory &&
          !row.documentedOpeningHistory.complete
        )
          return '—';
        if (column.k === 'orderTotal' && row.documentedOrderCoverage?.reportingPeriod) {
          const quantity = Number.isFinite(value) ? value : row.orderedKnown;
          const period = row.documentedOrderCoverage.reportingPeriod;
          return (
            '<span title="订单月接单窗口 ' +
            period.start +
            ' 至 ' +
            period.endExclusive +
            '（不含结束日）；每月最后3天归次月；缺量或归属冲突时仅显示已知小计，不代替自然月下单量">' +
            (Number.isFinite(quantity) ? fv(quantity) : '—') +
            '</span>'
          );
        }
        if (column.k === 'avgShip30')
          return (
            '<span title="按用户确认取今天及前29天，剔除短拨，单品发货折件量÷30；日期及折件核对一致的执行单才能计入；执行提货点已知小计 ' +
            num(row.avgShipRecentKnown) +
            '件/天；客户默认提货点已知小计 ' +
            (Number.isFinite(row.avgShipDefaultKnown) ? num(row.avgShipDefaultKnown) : '—') +
            '件/天；未完整覆盖时横线">' +
            (Number.isFinite(value) ? num(value) : '—') +
            '</span>'
          );
        if (column.k === 'avgDemand')
          return (
            '<span title="按当前行销售计划加调拨计划合计；上旬25%÷10，中旬35%÷10，下旬40%÷当月剩余旬天数；缺计划则未知">' +
            (Number.isFinite(value) ? num(value) : '—') +
            '</span>'
          );
        if (column.k === 'waitDc' && D.documentedWaitingTransfers)
          return (
            '<span title="备单中基地间调拨调整需求量，按收货仓和SKU唯一关联当前物理仓库存归属；' +
            D.documentedWaitingTransfers.unresolvedGroups +
            '组收货仓、客户类型或归属未确认，受影响SKU保留未知">' +
            (Number.isFinite(value) ? num(value) : '—') +
            '</span>'
          );
        if (column.k === 'lackAll' && row.documentedReceived)
          return (
            '<span title="全部备单中缺货；系统内全部接收订单另算缺货量 ' +
            (Number.isFinite(row.allOrderLack) ? num(row.allOrderLack) : '—') +
            '件、未备执行单 ' +
            (Number.isFinite(row.allOrderUnprepared) ? num(row.allOrderUnprepared) : '—') +
            '张；缺少库存或执行单跨分组时未知">' +
            (Number.isFinite(value) ? num(value) : '—') +
            '</span>'
          );
        if (['natOpen', 'natOrder'].includes(column.k) && !Number.isFinite(value)) {
          const known = row[column.k === 'natOpen' ? 'natOpenKnown' : 'naturalOrderedKnown'];
          if (Number.isFinite(known))
            return (
              '<span title="按文档日期与剔除规则计算的已知小计；缺失或冲突部分未知，进度不采用部分分子">' +
              fv(known) +
              '</span>'
            );
        }
        if (column.k === 'stock' && row.inventoryControlCoverage)
          return (
            '<span title="非限制库存 ' +
            (Number.isFinite(row.nonRestrictedStock) ? num(row.nonRestrictedStock) : '—') +
            '件；冻结量字段已知小计 ' +
            (Number.isFinite(row.frozenOnlyKnown) ? num(row.frozenOnlyKnown) : '—') +
            '件；不良品标志覆盖 ' +
            row.inventoryControlCoverage.qualityKnown +
            '/' +
            row.inventoryControlCoverage.rows +
            ' 条，冻结加不良品总量暂不能确认">' +
            num(value) +
            '</span>'
          );
        if (column.k === 'overdue' && !Number.isFinite(value) && Number.isFinite(row.overdueKnown))
          return (
            '<span title="超期未开调整需求量已知小计；截止时间及数量可判定 ' +
            row.deadlineCoverage.known +
            '/' +
            row.deadlineCoverage.total +
            ' 个逻辑需求">' +
            fv(row.overdueKnown) +
            '</span>'
          );
        if (
          column.k === 'unopened' &&
          !Number.isFinite(value) &&
          Number.isFinite(row.unopenedKnown)
        )
          return (
            '<span title="备单中调整需求量已知小计；数量覆盖 ' +
            row.unopenedCoverage.covered +
            '/' +
            row.unopenedCoverage.total +
            ' 个逻辑需求">' +
            fv(row.unopenedKnown) +
            '</span>'
          );
        if (
          row.documentedShortage &&
          ['lackToday', 'lack5d', 'lackAll', 'lackOrdersToday', 'lackOrders5d'].includes(column.k)
        )
          return Number.isFinite(value)
            ? '<span title="按文档截止当日/未来5日/全部备单中需求计算；同一库存池只抵扣一次；库存快照 ' +
                escaped(row.documentedShortage.stockDate ?? '来源未提供') +
                '；缺日期、缺数量或拆单归属不明保留未知；系统内全部接收订单缺货量 ' +
                (Number.isFinite(row.allOrderLack) ? num(row.allOrderLack) : '—') +
                '件，未备执行单 ' +
                (Number.isFinite(row.allOrderUnprepared) ? num(row.allOrderUnprepared) : '—') +
                '张">' +
                num(value) +
                '</span>'
            : '—';
        if (column.k === 'openUnship' && Number.isFinite(value))
          return (
            '<span title="销售加分拨 ' +
            (Number.isFinite(row.openUnshipSales) ? num(row.openUnshipSales) : '—') +
            '件；基地间调拨 ' +
            (Number.isFinite(row.openUnshipDc) ? num(row.openUnshipDc) : '—') +
            '件；来源客户类型缺失或混合时保留未知">' +
            num(value) +
            '</span>'
          );
        if (
          column.k === 'planEval' &&
          !Number.isFinite(value) &&
          Number.isFinite(row.planEvalKnown)
        )
          return (
            '<span title="月评估计划已知小计；覆盖 ' +
            row.planEvalCoverage.covered +
            '/' +
            row.planEvalCoverage.total +
            ' 个基地SKU；其余未知">' +
            fv(row.planEvalKnown) +
            '</span>'
          );
        if (
          host === 't_warehouse' &&
          ['maxShip', 'avgShip', 'maxOpen', 'avgOpen'].includes(column.k) &&
          !['t10', 't9', 't8', 't7', 't6', 't5', 't4', 't3', 't2', 't1', 'todayOpen'].every((key) =>
            Number.isFinite(row.total?.[key]),
          )
        )
          return '—';
        if (
          [
            'base',
            'date',
            'region',
            'province',
            'group',
            'pickup',
            'custName',
            'custType',
            'attr',
            'reason',
            'code',
            'name',
            'item',
            'series',
            'owner',
          ].includes(column.k) &&
          (value == null || value === '')
        )
          return '—';
        if (column.k === 'stock' && ['t_warehouse', 'bd_wh'].includes(host)) {
          if (row.code === '*') return '<span title="尚未分配具体仓库，库存不适用">—</span>';
          if (row.stockShared && Number.isFinite(row.total?.stock))
            return (
              '<span title="当前授权源的唯一仓库库存池；库存归属 ' +
              escaped(row.stockSourceBase) +
              '，不按订单基地分摊，不与同仓其他基地行重复相加">共享仓库 ' +
              fv(row.total.stock) +
              '</span>'
            );
        }
        if (['loading', 'openedUnassigned', 'assignedNotArrive'].includes(column.k)) {
          const quantity = row.total?.[column.k] ?? row[column.k];
          if (Number.isFinite(quantity))
            return (
              '<span title="按同名原始执行状态统计；未将备单完毕、提货中擅自合并，状态映射待业务确认">' +
              (column.fmt ? column.fmt(value, row) : fv(quantity)) +
              '</span>'
            );
        }
        if (
          ['prodToday', 'prod5sum'].includes(column.k) &&
          row.productionScope &&
          ['prodToday', 'prod1', 'prod2', 'prod3', 'prod4', 'prod5'].every((field) =>
            Number.isFinite(row[field]),
          )
        )
          return '<span title="' + escaped(row.productionScope) + '">0</span>';
        if (['lackOrdersToday', 'turn17Qty'].includes(column.k) && Number.isFinite(value))
          return '已知 ' + (column.k === 'lackOrdersToday' ? num(value) : fv(value));
        if (column.k === 'rate' && host === 'detail_drill')
          return Number.isFinite(row.totalQty) &&
            row.totalQty > 0 &&
            Number.isFinite(row.occupied) &&
            row.occupied >= 0
            ? ((row.occupied / row.totalQty) * 100).toFixed(1)
            : '—';
        if (
          column.k === 'rate' &&
          host === 't_item' &&
          (!Number.isFinite(row.plan) || row.plan <= 0 || !Number.isFinite(row.salesShip))
        )
          return '—';
        if (['id_base', 'id_sku'].includes(host) && ['shipRate', 'dRate'].includes(column.k)) {
          const plan = column.k === 'shipRate' ? row.plan : row.dplan,
            shipped = column.k === 'shipRate' ? row.ship : row.dship;
          if (!Number.isFinite(plan) || plan <= 0 || !Number.isFinite(shipped)) return '—';
        }
        if (column.k === 'order' && !Number.isFinite(value) && row.orderSources?.length) {
          const source = knownOrderPlanSummary(row.orderSources);
          if (source?.covered > 0)
            return (
              '<span title="已知下单量；覆盖 ' +
              source.covered +
              '/' +
              source.total +
              ' 条来源">已知 ' +
              fv(source.quantity) +
              '</span>'
            );
        }
        if (
          (host === 'id_base' || host === 'id_sku') &&
          column.k === 'lack' &&
          Number.isFinite(value)
        )
          return '已知 ' + fv(value);
        if (host === 't_item' && column.k === 'order' && !Number.isFinite(value)) {
          const source = D.itemOrderCoverage?.[row.item];
          if (source?.covered > 0)
            return (
              '<span title="已知报单量小计；覆盖 ' +
              source.covered +
              '/' +
              source.total +
              ' 条来源；其余未知">已知 ' +
              fv(source.quantity) +
              '</span>'
            );
        }
        if (
          column.k === 'pendingShip' &&
          !Number.isFinite(value) &&
          Number.isFinite(row.pendingShipKnown)
        )
          return (
            '<span title="数量完整仓点小计；覆盖 ' +
            row.pendingShipCovered +
            '/' +
            row.pendingShipSourceRows +
            ' 个仓点">已知 ' +
            fv(row.pendingShipKnown) +
            '</span>'
          );
        if (
          column.k === 'orderTotal' &&
          !Number.isFinite(value) &&
          Number.isFinite(row.orderedKnown)
        )
          return '已知 ' + fv(row.orderedKnown);
        if (host === 't_item_unopen' && !cache.has('orders.facts') && column.k !== 'item')
          return '—';
        if (
          host === 't_item_unopen' &&
          ['qty', 'unprepared'].includes(column.k) &&
          !Number.isFinite(value)
        ) {
          const source = D.itemUnopenCoverage?.[row.item]?.[column.k];
          if (source?.covered > 0)
            return (
              '<span title="已知品项小计；数量覆盖 ' +
              source.covered +
              '/' +
              source.total +
              ' 条备单中明细；品项不明 ' +
              source.unclassified +
              ' 条，未计入；其余数量未知">' +
              fv(source.quantity) +
              '</span>'
            );
        }
        if (Array.isArray(row.planSourceBindings) && row.planSourceBindings.includes(column.k))
          return (
            '<span title="当前月销售口径计划表补充；库存快照对应字段缺失；不覆盖已有库存字段">' +
            (column.fmt ? column.fmt(value, row) : num(value)) +
            '</span>'
          );
        if (
          column.k === 'dcInTransit' &&
          row.supplyEntityKind === 'warehouse' &&
          Number.isFinite(value)
        )
          return (
            '<span title="分仓仓点+SKU源在途总量；来源未提供快照日期；未按销售组织分摊，也未计入工厂补位">' +
            num(value) +
            '</span>'
          );
        if (column.k === 'odmStock' && Number.isFinite(value) && row.oemStockEvidence)
          return (
            '<span title="' +
            escaped(
              '03类OEM成品仓源净库存；快照' +
                row.oemStockEvidence.snapshotDate +
                '；负批次' +
                row.oemStockEvidence.negativeRows +
                '条；ODM完整覆盖未确认，未计入补位计算',
            ) +
            '">' +
            num(value) +
            '</span>'
          );
        if (value === '' || (typeof value === 'number' && !Number.isFinite(value))) return '—';
        if (
          value == null &&
          ![
            'qty',
            'orders',
            'd3',
            'd3_6',
            'd6_10',
            'd10p',
            't',
            'stock',
            'unopen',
            'openPending',
            'openedUnassigned',
            'assignedNotArrive',
            'loading',
            'rate95',
            'rate90_95',
            'rate80_90',
            'rate70_80',
            'rateBelow70',
            'unallocated',
            'maxShip',
            'avgShip',
            'maxOpen',
            'avgOpen',
            'sShipRate',
            'sDcRate',
            'prod5sum',
          ].includes(column.k)
        )
          return '—';
        if (
          column.k === 'sShipRate' ||
          column.k === 'sDcRate' ||
          column.k === 'prod5sum' ||
          column.k === 'shipDays'
        ) {
          const required =
            column.k === 'sShipRate'
              ? ['shipSales', 'planSalesMonth']
              : column.k === 'sDcRate'
                ? ['shipDc', 'planDcMonth']
                : column.k === 'prod5sum'
                  ? ['prodToday', 'prod1', 'prod2', 'prod3', 'prod4', 'prod5']
                  : ['shipDays'];
          if (required.some((key) => !Number.isFinite(row[key]))) return '—';
        }
        const rendered = column.fmt ? column.fmt(value, row) : value;
        return rendered == null || rendered === '' ? '—' : rendered;
      },
    })),
  };
  for (const column of protectedConfig.cols) {
    const format = column.fmt;
    column.fmt = (value, row) => templateOperationsTableCell(format(value, row));
  }
  return originalTable(host, protectedConfig);
};
const originalCsv = csv;
csv = (cfg, rows) =>
  originalCsv(
    {
      ...cfg,
      cols: cfg.cols.map((column) => ({
        ...column,
        raw: (value, row) => {
          const resolve = () => {
            if (
              column.k === 'open' &&
              row.item &&
              (value === '' || !Number.isFinite(value)) &&
              Number.isFinite(D.itemOpenings?.[row.item]?.knownQuantity)
            )
              return '已知 ' + D.itemOpenings[row.item].knownQuantity;
            if (
              column.k === 'unopen' &&
              !Number.isFinite(value) &&
              Number.isFinite(row.unopenKnown)
            )
              return '已知 ' + row.unopenKnown;
            if (
              column.k === 'planDms' &&
              !Number.isFinite(value) &&
              Number.isFinite(knownDmsPlan(row))
            )
              return '已知 ' + knownDmsPlan(row);
            if (
              value &&
              typeof value === 'object' &&
              !Number.isFinite(value.qty) &&
              Number.isFinite(value.known?.qty)
            )
              return '已知 ' + value.known.qty;
            if (
              row.total &&
              !Number.isFinite(row.total[column.k]) &&
              Number.isFinite(row.total.known?.[column.k]) &&
              ['qty', 'd3', 'd3_6', 'd6_10', 'd10p'].includes(column.k)
            )
              return '已知 ' + row.total.known[column.k];
            if (
              ['maxShip', 'avgShip', 'maxOpen', 'avgOpen'].includes(column.k) &&
              row.documentedOpeningHistory &&
              !row.documentedOpeningHistory.complete
            )
              return NaN;
            const knownField = {
              planEval: 'planEvalKnown',
              unopened: 'unopenedKnown',
              overdue: 'overdueKnown',
              natOpen: 'natOpenKnown',
              natOrder: 'naturalOrderedKnown',
            }[column.k];
            if (knownField && !Number.isFinite(value) && Number.isFinite(row[knownField]))
              return '已知 ' + row[knownField];
            if (
              cfg.title === '未开订单品项汇总' &&
              ['qty', 'unprepared'].includes(column.k) &&
              !Number.isFinite(value)
            ) {
              const source = D.itemUnopenCoverage?.[row.item]?.[column.k];
              if (source?.covered > 0) return '已知 ' + source.quantity;
            }
            if (column.k === 'stock' && row.stockShared && Number.isFinite(row.total?.stock))
              return '共享仓库 ' + row.total.stock;
            if (['lackOrdersToday', 'turn17Qty'].includes(column.k) && Number.isFinite(value))
              return '已知 ' + value;
            if (column.k === 'order' && !Number.isFinite(value) && row.orderSources?.length) {
              const source = knownOrderPlanSummary(row.orderSources);
              if (source?.covered > 0) return '已知 ' + source.quantity;
            }
            if (
              (cfg.title?.includes(' · 基地维度') || cfg.title?.includes(' · 单品维度')) &&
              column.k === 'lack' &&
              Number.isFinite(value)
            )
              return '已知 ' + value;
            if (
              column.k === 'orderTotal' &&
              !Number.isFinite(value) &&
              Number.isFinite(row.orderedKnown)
            )
              return '已知 ' + row.orderedKnown;
            if (
              cfg.title?.startsWith('品项进销存进度') &&
              column.k === 'order' &&
              !Number.isFinite(value)
            ) {
              const source = D.itemOrderCoverage?.[row.item];
              if (source?.covered > 0) return '已知 ' + source.quantity;
            }
            if (
              column.k === 'pendingShip' &&
              !Number.isFinite(value) &&
              Number.isFinite(row.pendingShipKnown)
            )
              return '已知 ' + row.pendingShipKnown;
            if (
              column.k === 'prod5sum' &&
              ['prodToday', 'prod1', 'prod2', 'prod3', 'prod4', 'prod5'].some(
                (key) => row[key] === '' || !Number.isFinite(Number(row[key])),
              )
            )
              return '';
            return column.raw ? column.raw(value, row) : value;
          };
          return operationsExportCell(column, resolve(), row);
        },
      })),
    },
    rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'string' && /^[=+\-@\t\r]/.test(value)
            ? "'" + value
            : typeof value === 'number' && !Number.isFinite(value)
              ? ''
              : value,
        ]),
      ),
    ),
  );
const originalSkuMetrics = skuMetrics;
skuMetrics = (rows) => {
  const known = knownShortageSummary(rows);
  return {
    ...originalSkuMetrics(rows),
    curQty: known.qty,
    curSkus: known.skus,
    d5Qty: known.fiveQty,
    d5Skus: known.fiveSkus,
    shortageCoverage: { known: known.knownSkus, five: known.fiveKnown, total: known.totalSkus },
    afterQty: NaN,
    afterSkus: NaN,
    turn17Qty: known.turnLackQty,
    turn17Skus: known.turnKnown ? known.turnSkus : NaN,
  };
};
const originalShortage = renderShortage;
renderShortage = () => {
  originalShortage();
  const known = knownShortageSummary(skuFiltered);
  const cards = [...document.querySelectorAll('#skpis .kpi')];
  const templateFootnotes = cards.map((card) => card.querySelector('.foot').innerHTML);
  const turn = document.getElementById('turn17_txt');
  const templateTurn = turn.textContent;
  for (const index of [2, 3])
    if (cards[index])
      cards[index].title =
        '未来5日缺货可判定小计；覆盖 ' +
        known.fiveKnown +
        '/' +
        known.totalSkus +
        ' 个库存池SKU；缺日期、库存或数量的未计入，不代表全量';
  for (const index of [0, 1]) {
    if (!cards[index]) continue;
    cards[index].querySelector('.val').textContent = known.knownSkus
      ? '已知 ' + (index === 0 ? f(known.qty) : num(known.skus))
      : '—';
    cards[index].querySelector('.foot').textContent = '已关联来源小计；未匹配部分未知';
  }
  if (cards[6]) {
    cards[6].querySelector('.val').textContent = known.turnKnown
      ? '已知 ' + num(known.turnSkus)
      : '—';
    cards[6].querySelector('.foot').textContent = '已折合件且可判定可发货天数的SKU子集';
  }
  document.getElementById('turn17_txt').textContent = known.turnKnown
    ? '已知 ' + num(known.turnSkus) + '个SKU'
    : '—';
  for (const [index, card] of cards.entries()) {
    const foot = card.querySelector('.foot');
    if (foot.innerHTML !== templateFootnotes[index]) card.title = foot.textContent;
    foot.innerHTML = templateFootnotes[index];
    card.querySelector('.val').textContent = card
      .querySelector('.val')
      .textContent.replace(/^已知 /, '');
  }
  turn.title = turn.textContent;
  turn.textContent = templateTurn;
};
RENDER.shortage = renderShortage;
function values() {
  const today = snapshotDay();
  return {
    month: today.slice(0, 7) + '-01',
    today,
    plan_end: new Date(Date.parse(today + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10),
    basis: '销售口径',
    base: null,
    region: null,
    province: null,
    sales_group: null,
  };
}
function request(dataset, page = 1) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    port.postMessage({ type: 'query', id, dataset, page, filters: values() });
  });
}
async function read(dataset) {
  const first = await request(dataset);
  let rows = first.rows;
  if (first.size) {
    for (let page = 2; page <= Math.ceil(first.total / first.size); page++) {
      const next = await request(dataset, page);
      if (next.total !== first.total || next.configVersion !== first.configVersion)
        throw Error('读取期间数据发生变化，请重新进入页面');
      rows.push(...next.rows);
    }
    if (rows.length !== first.total) throw Error('数据未完整读取');
  }
  return { rows };
}
function update(changedDatasets) {
  const timeChanged = projectionDay !== snapshotDay() || Date.now() >= nextProjectionAt;
  const baseRows = cache.get('plan.base')?.rows ?? [];
  D.baseProgress = operationsBaseNames(cache).map((base) =>
    Object.assign(rowTemplate('baseProgress'), {
      base: escaped(base),
      ym: values().month.slice(0, 7),
      orderTotal: finite(baseRows.find((row) => (row.base || '归属未知') === base)?.ordered),
      natShip: finite(baseRows.find((row) => (row.base || '归属未知') === base)?.shipped),
      orderSources: baseRows.filter((row) => (row.base || '归属未知') === base),
    }),
  );
  if (D.baseProgress.length)
    D.baseProgress.push(
      Object.assign(rowTemplate('baseProgress'), {
        base: '合计',
        orderTotal: total(D.baseProgress, 'orderTotal'),
        natShip: total(D.baseProgress, 'natShip'),
      }),
    );
  D.correctionPlan =
    baseRows.length && baseRows.every((row) => Number.isFinite(finite(row.adjusted_plan)))
      ? baseRows.reduce((n, row) => n + Number(row.adjusted_plan), 0)
      : NaN;
  BASES.splice(0, BASES.length, ...D.baseProgress.filter((row) => row.base !== '合计'));
  D.areaProgress = (cache.get('plan.region')?.rows ?? []).map((row) =>
    Object.assign(rowTemplate('areaProgress'), {
      region: escaped(row.region),
      province: escaped(row.province),
      salesGroup: escaped(row.sales_group),
      orderSources: [row],
      planDms: finite(row.adjusted_plan),
      orderTotal: finite(row.ordered),
      natShip: finite(row.shipped),
    }),
  );
  const items = ['休闲', '水饺', '汤圆', '火锅料', '面点', '预制食材', '馄饨'];
  const itemRows = cache.get('plan.item')?.rows ?? [];
  D.itemOrderCoverage = Object.fromEntries(
    items.map((item) => [item, knownOrderPlanSummary(itemRows.filter((row) => row.item === item))]),
  );
  D.dailyItem = [
    ['纠偏计划', 'adjusted_plan'],
    ['累计报单量', 'ordered'],
    ['累计发货量', 'shipped'],
  ].map(([metric, key]) => ({
    metric,
    vals: [
      ...items.map((item) => {
        const rows = itemRows.filter((row) => row.item === item);
        return rows.length && rows.every((row) => Number.isFinite(finite(row[key])))
          ? rows.reduce((n, row) => n + Number(row[key]), 0)
          : NaN;
      }),
      ...Array(14).fill(NaN),
    ],
  }));
  const skuMap = new Map();
  for (const row of cache.get('plan.sku')?.rows ?? []) {
    const key = JSON.stringify([row.base, row.sku]);
    skuMap.set(
      key,
      Object.assign(rowTemplate('sku'), {
        pickup: escaped(row.base || '归属未知'),
        code: escaped(row.sku),
        name: escaped(row.material_name),
        planSalesStart: finite(row.initial_plan),
        planSalesFix: finite(row.adjusted_plan),
      }),
    );
  }
  for (const row of cache.get('shortage.sku')?.rows ?? []) {
    const key = JSON.stringify([row.base, row.sku]);
    const sku =
      skuMap.get(key) ??
      Object.assign(rowTemplate('sku'), {
        pickup: escaped(row.base),
        code: escaped(row.sku),
        name: escaped(row.material_name),
      });
    sku.item = escaped(row.item);
    skuMap.set(key, sku);
  }
  D.sku = [...skuMap.values()];
  skuFiltered = D.sku;
  const ageRows = cache.get('orders.age')?.rows;
  D.unopenPickup = [];
  if (ageRows) {
    const groups = bucketOrderAges(ageRows, snapshotDay());
    const map = { '0–2天': 'd3', '3–5天': 'd3_6', '6–9天': 'd6_10', '10天及以上': 'd10p' };
    const row = rowTemplate('unopenPickup');
    Object.assign(row, { base: '全部授权基地', pickup: '全部授权提货点' });
    Object.assign(row.total, {
      orders: groups.reduce((n, g) => n + g.orders, 0),
      d3: 0,
      d3_6: 0,
      d6_10: 0,
      d10p: 0,
    });
    for (const group of groups)
      if (map[group.age_band]) row.total[map[group.age_band]] = group.orders;
    D.unopenPickup = [row];
  }
  D.orderDetail = (cache.get('orders.pending')?.rows ?? []).map((row) =>
    Object.assign(rowTemplate('orderDetail'), {
      doc: escaped(row.cust_order_no),
      src: escaped(row.cust_order_no),
      date: escaped(row.created_at),
      pickup: escaped(row.base),
    }),
  );
  D.warehouse = (cache.get('warehouse.stage')?.rows ?? [])
    .filter(
      (row, i, rows) =>
        rows.findIndex((other) => other.base === row.base && other.warehouse === row.warehouse) ===
        i,
    )
    .map((row) =>
      Object.assign(rowTemplate('warehouse'), {
        base: escaped(row.base),
        name: escaped(row.warehouse),
      }),
    );
  D.liveCharts = ['c_ov_funnel', 'c_base_prog', 'c_item_ship', ...(ageRows ? ['c_ov_age'] : [])];
  enrichOriginalData(D, cache, rowTemplate, snapshotDay());
  bindDocumentedPendingShortages(D, cache, snapshotDay(), Date.now(), rowTemplate);
  bindDocumentedItemOpenings(D, cache, snapshotDay());
  const overall = D.baseProgress.find((row) => row.base === '合计');
  for (const description of document.querySelectorAll('#p-overview .desc'))
    if (description.textContent.startsWith('柱高为累计量；折线为发货进度，虚线为应达进度'))
      description.textContent =
        '柱高为累计量；折线为发货进度，虚线为应达进度 ' + pct(overall?.natShipShould);
  const overviewNote = document.querySelector('#p-overview > .note');
  if (overviewNote)
    overviewNote.textContent =
      '口径说明：进度=自然月累计量÷月评估计划；应达进度为月度时间进度基准（开单 ' +
      pct(overall?.natOpenShould) +
      '、发货 ' +
      pct(overall?.natShipShould) +
      '）。缺口为负表示落后应达基准。点击表格列头可排序。';
  skuFiltered = D.sku;
  D.meta = {
    period: values().month.slice(0, 7),
    generated: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }),
  };
  const periodBadge = document.querySelector('.hd-title .badge');
  if (periodBadge) periodBadge.textContent = 'OVERVIEW · ' + D.meta.period;
  projectionDay = snapshotDay();
  nextProjectionAt = documentedNextDeadline(D.documentedPendingGroups, Date.now());
  renderMeta();
  renderKPI();
  for (const key of operationsViewInvalidations(timeChanged ? undefined : changedDatasets))
    delete inited[key];
  originalSwitch(active);
}
let renderTimer,
  projectionDirty = false,
  projectionDay = snapshotDay(),
  nextProjectionAt = Infinity;
const changedDatasets = new Set();
function flushProjection() {
  clearTimeout(renderTimer);
  renderTimer = undefined;
  if (!projectionDirty) return;
  projectionDirty = false;
  const datasets = new Set(changedDatasets);
  changedDatasets.clear();
  update(datasets);
}
const loader = createOperationsLoader({
  cache,
  read,
  unchanged(name, previous, result) {
    return (
      name === 'plan.nodes' &&
      previous &&
      JSON.stringify(previous.rows) === JSON.stringify(result.rows)
    );
  },
  changed(name) {
    projectionDirty = true;
    changedDatasets.add(name);
    if (!needs[active].includes(name)) return;
    if (
      cache.has('orders.facts') &&
      name !== 'orders.facts' &&
      !needs[active].every((dataset) => cache.has(dataset))
    )
      return;
    if (renderTimer !== undefined) return;
    renderTimer = setTimeout(flushProjection, 60);
  },
  status(value) {
    D.readStatus = value;
    if (value !== '读取中…' && projectionDirty) flushProjection();
    else renderMeta();
  },
});
async function load() {
  if (!connected || !port) return;
  if (projectionDay !== snapshotDay()) reset();
  else if (Date.now() >= nextProjectionAt) {
    projectionDirty = true;
    flushProjection();
  }
  await loader.load(needs[active], { refresh: ['plan.nodes'] });
}
switchTab = (key) => {
  active = key;
  if (projectionDirty) flushProjection();
  else originalSwitch(key);
  void load();
};
function reset() {
  loader.reset();
  clearTimeout(renderTimer);
  renderTimer = undefined;
  projectionDirty = false;
  changedDatasets.clear();
  cache.clear();
  for (const key of Object.keys(inited)) delete inited[key];
  regLevel = 0;
  regRegion = '';
  regProv = '';
  document
    .querySelectorAll('#f_region,#f_shortage,#sf_top_base')
    .forEach((node) => node.replaceChildren());
  for (const [id, chart] of Object.entries(CH)) {
    chart.dispose();
    delete CH[id];
  }
  document
    .querySelectorAll('.tbl-card,#base_drill,#item_drill,#sku_drill,#wh_drill,#unopen_body')
    .forEach((node) => node.replaceChildren());
  for (const task of pending.values()) task.reject(Error('授权或会话已变化'));
  pending.clear();
  port?.postMessage({ type: 'cancel' });
  D.readStatus = '等待当前用户授权数据';
  D.liveCharts = [];
  update();
}
boot();
reset();
document.documentElement.style.overflowY = 'hidden';
let measuredHeight = 0,
  heightFrame;
function reportHeight() {
  if (heightFrame !== undefined) return;
  heightFrame = requestAnimationFrame(() => {
    heightFrame = undefined;
    if (!port) return;
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    if (height > 0 && height !== measuredHeight) {
      measuredHeight = height;
      port.postMessage({ type: 'height', height });
    }
  });
}
new ResizeObserver(reportHeight).observe(document.body);
window.addEventListener('message', (event) => {
  if (
    event.source !== parent ||
    event.data?.protocol !== 'delivery-operations-v1' ||
    event.data.type !== 'connect' ||
    !event.ports[0] ||
    port
  )
    return;
  port = event.ports[0];
  connected = event.data.connected;
  port.onmessage = ({ data }) => {
    if (data.type === 'reset') {
      connected = data.connected;
      reset();
      if (connected) void load();
      return;
    }
    if (data.type === 'session-ready') {
      connected = true;
      void load();
      return;
    }
    const task = pending.get(data.id);
    if (!task) return;
    pending.delete(data.id);
    if (data.error) task.reject(Error(data.error));
    else task.resolve(data.result);
  };
  port.start();
  reportHeight();
  if (connected) void load();
});
parent.postMessage({ protocol: 'delivery-operations-v1', type: 'ready' }, '*');
