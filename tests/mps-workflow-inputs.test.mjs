import { useScopedDraft } from '../static/mps/source/source-projections.js';
import { categoryHistoryMonths } from '../static/mps/source/category-history-periods.js';
import { categorySourceInputs } from '../static/mps/source/category-source-inputs.js';
import test from 'node:test';
import {
  workflowDraft as draft,
  workflowPerformanceInput,
  confirmNoExistingInventoryMovements,
} from './helpers/mps-workflow-fixture.mjs';
import assert from 'node:assert/strict';
import { buildPlanSources } from '../static/mps/source/plan-inputs.js';
import { build } from 'esbuild';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

const compiled = await build({
  stdin: {
    contents:
      "export {buildMpsWorkflow,createMpsWorkflowPreview} from './static/mps/source/workflow-inputs.js'; export {summarizeEvaluation,planContext,workflowContextPreview} from './static/mps/source/evaluation-view.js';",
    resolveDir: process.cwd(),
  },
  plugins: [await mpsComputePlugin()],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
});
const {
  buildMpsWorkflow,
  createMpsWorkflowPreview,
  summarizeEvaluation,
  planContext,
  workflowContextPreview,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

test('产销存汇总保留已知小计、真实零值与缺项，并隔离基地和月份', () => {
  const groups = summarizeEvaluation([
    { month: '2026-12', base: '甲', demand: 100, openingInventory: 0, requiredProduction: 40 },
    { month: '2026-12', base: '甲', demand: null, openingInventory: 20, requiredProduction: null },
    { month: '2027-01', base: '甲', demand: null },
    { month: '2026-12', base: '乙', demand: 0 },
  ]);
  const first = groups.find((row) => row.base === '甲' && row.month === '2026-12');
  assert.deepEqual(first.metrics.demand, { value: 100, known: 1, missing: 1 });
  assert.deepEqual(first.metrics.openingInventory, { value: 20, known: 2, missing: 0 });
  assert.deepEqual(first.metrics.requiredProductionTons, { value: null, known: 0, missing: 2 });
  assert.equal(groups.find((row) => row.base === '乙').metrics.demand.value, 0);
  assert.equal(groups.find((row) => row.month === '2027-01').metrics.demand.value, null);
});

function partialDemandFixture() {
  const source = draft();
  source.month = '2026-11';
  source.shipment = { cutoff: '2026-10-31' };
  delete source.categoryDemand;
  source.report = source.report.map((row) => ({ ...row, 月份: source.month, 月初数量: 150 }));
  source.sourceChecksRead = { status: 'ready', month: source.month };
  source.sourceChecks = {
    periods: ['2026-07', '2026-08', '2026-09'].map((month) => ({
      month,
      history: {
        rows: [
          { 基地: '甲', 产品编码: 'A', 数量: 100 },
          { 基地: '乙', 产品编码: 'B', 数量: 1000 },
        ],
      },
      report: {
        rows: [
          { 基地: '甲', 产品编码: 'A', 计划数量: 125 },
          { 基地: '乙', 产品编码: 'B', 计划数量: 1000 },
        ],
      },
    })),
  };
  source.historicalIndicatorsRead = { status: 'ready', month: source.month };
  source.historicalIndicators = {
    periods: [2023, 2024, 2025].map((year) => ({
      rows: categoryHistoryMonths(`${year}-11`).map((month) => ({
        维度类型: '基地+产品',
        基地: '甲',
        大类: '点心',
        维度值: 'A',
        粒度状态: '唯一',
        月份: month,
        月发货数量: 100,
        上年同期发货数量: 100,
        上月发货数量: 100,
        全国维度财年发货数量: 999999,
        基地维度财年发货数量: 1200,
        财年: `${Number(month.slice(0, 4)) - (Number(month.slice(5)) < 7 ? 1 : 0)}财年`,
      })),
    })),
    annual: {
      rows: ['2026-11', '2026-12', '2027-01', '2027-02'].map((month) => ({
        月份: month,
        大类: '点心',
        基地: '甲',
        产品编码: 'A',
        数量: 100,
      })),
    },
  };
  const snapshot = {
    draftId: source.id,
    month: source.month,
    shipmentMonth: '2026-10',
    cutoff: '2026-10-31',
    status: 'partial',
    sourceKind: 'business',
    source: '真实来源测试替身',
    rows: [
      { base: '甲', code: 'A', category: '点心', fin: 100, shipped: 100, end: 0 },
      {
        base: '乙',
        code: 'B',
        category: '点心',
        fin: null,
        shipped: null,
        end: null,
        missingFields: ['prepped'],
      },
    ],
  };
  return { source, snapshot };
}

test('查看评估当月发货时仍使用同版本统计基月快照计算需求和期初库存', () => {
  const { source, snapshot } = partialDemandFixture();
  source.shipment = { cutoff: '2026-11-19', calculationCutoff: '2026-10-31' };
  snapshot.rows[0].end = 75;
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.equal(result.categoryComputation.rows[0].shipment, 100);
  assert.equal(
    result.rows.find((row) => row.base === '甲' && row.code === 'A').openingInventory,
    75,
  );
  source.shipment.calculationCutoff = '2026-10-30';
  const stale = buildMpsWorkflow(source, null, snapshot);
  assert.equal(stale.categoryComputation.rows[0].shipment, null);
  assert.equal(
    stale.rows.find((row) => row.base === '甲' && row.code === 'A').openingInventory,
    null,
  );
});

test('待定发货单品隔离后，同范围的基数、提报和历史继续计算并传入后续需求', () => {
  const { source, snapshot } = partialDemandFixture();
  const untouched = structuredClone(source);
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.deepEqual(
    result.categoryComputation.rows.map((row) => row.quantity),
    [110, 100, 100, 100],
  );
  assert.equal(result.categoryComputation.shipmentScope.excluded.length, 1);
  assert.equal(result.categoryComputation.rows[0].coverage, 'partial');
  assert.equal(result.categoryComputation.bases[0].actual, 300);
  assert.deepEqual(
    result.demandDiagnostics.map((row) => [
      row.expected,
      row.computed,
      row.includedShipments,
      row.excludedShipments,
    ]),
    [
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
      [1, 1, 1, 1],
    ],
  );
  assert.equal(
    result.rows.find((row) => row.month === source.month && row.code === 'A').demand,
    110,
  );
  assert.ok(result.rows.every((row) => row.code !== 'B'));
  assert.equal(result.excludedShipments[0].code, 'B');
  assert.deepEqual(source, untouched);
  snapshot.rows[0].fin = 0;
  snapshot.rows[0].shipped = 0;
  assert.equal(buildMpsWorkflow(source, null, snapshot).categoryComputation.rows[0].shipment, 0);
  snapshot.draftId = 'other-version';
  assert.equal(buildMpsWorkflow(source, null, snapshot).categoryComputation.rows[0].shipment, null);
});

test('可确认大类的池外来源保留大类数量，未知大类原值只在来源明细', () => {
  const { source } = partialDemandFixture();
  const main = source.historicalIndicators.periods[0].rows[0];
  source.historicalIndicators.periods[0].rows.push(
    { ...main, 维度值: '仅大类', 基地: '', 月发货数量: 12 },
    { ...main, 维度值: '未归属', 基地: '', 大类: '未知', 月发货数量: 30 },
  );
  const { history, readSourceRows } = categorySourceInputs(source);
  assert.ok(
    history.some(
      (row) => row['月份'] === main['月份'] && row['基地'] === '甲' && row['月发货数量'] === 100,
    ),
  );
  assert.ok(
    history.some(
      (row) =>
        row['月份'] === main['月份'] &&
        row['基地'] === '' &&
        row['大类'] === '点心' &&
        row['月发货数量'] === 12,
    ),
  );
  assert.ok(
    readSourceRows().some(
      (row) => row['产品编码'] === '未归属' && row['大类'] === '' && row['原始来源数量'] === 30,
    ),
  );
});

test('全国SKU来源无法裁剪时单列异常，已匹配基地继续试算', () => {
  const { source, snapshot } = partialDemandFixture();
  snapshot.rows.push({ base: '甲', code: 'B', category: '点心', fin: 10, shipped: 10, end: 0 });
  for (const period of source.sourceChecks.periods)
    for (const part of ['history', 'report'])
      period[part].rows.forEach((row) => {
        row['基地'] = '';
      });
  const result = buildMpsWorkflow(source, null, snapshot).categoryComputation;
  assert.equal(result.bases[0].actual, 300);
  assert.equal(result.bases[0].plan, 375);
  assert.equal(result.shipmentScope.excluded.filter((row) => row.code === 'B').length, 1);
  assert.ok(result.shipmentScope.issues.some((issue) => issue.missing.join().includes('缺基地')));
  assert.equal(source.sourceChecks.periods[0].history.rows[1]['数量'], 1000);
  snapshot.rows.forEach((row) => {
    row.fin = null;
    row.shipped = null;
  });
  assert.ok(
    buildMpsWorkflow(source, null, snapshot).categoryComputation.rows.every(
      (row) => row.quantity === null,
    ),
  );
});

test('需求诊断逐类月区分大类缺输入、拆分缺依据与完整有效零，并保留M+4参考', () => {
  const { source, snapshot } = partialDemandFixture();
  source.products = source.products.slice(0, 1);
  source.report = source.report.slice(0, 1);
  snapshot.rows = snapshot.rows.slice(0, 1);
  const complete = buildMpsWorkflow(source, null, snapshot);
  assert.deepEqual(
    complete.demandDiagnostics.map((row) => [row.month, row.status, row.expected, row.computed]),
    [
      ['2026-11', 'complete', 1, 1],
      ['2026-12', 'complete', 1, 1],
      ['2027-01', 'complete', 1, 1],
      ['2027-02', 'complete', 1, 1],
    ],
  );
  assert.equal(complete.demandDiagnostics[0].sourceQuantity, 110);
  assert.equal(complete.demandDiagnostics[3].inventoryReference, true);
  source.adjustments = {
    quantities: [
      { kind: 'base-sku', month: '2027-02', category: '点心', base: '甲', code: 'A', quantity: 25 },
    ],
  };
  const adjusted = buildMpsWorkflow(source, null, snapshot);
  assert.equal(adjusted.demandDiagnostics[3].sourceQuantity, 100);
  assert.equal(adjusted.demandDiagnostics[3].effectiveQuantity, 25);
  assert.equal(adjusted.demandDiagnostics[3].status, 'complete');
  delete source.adjustments;
  const noShipment = buildMpsWorkflow(source);
  assert.equal(noShipment.demandDiagnostics[0].status, 'category-demand-missing');
  assert.match(noShipment.demandDiagnostics[0].reason, /2026-10.*发货/);
  source.products[0]['老品编码'] = 'OLD';
  source.productRaw = [
    { material_code: 'A', target_base: '甲', replacement_material_code: 'OLD', replace_num: null },
  ];
  const outsidePool = buildMpsWorkflow(source, null, snapshot);
  assert.equal(outsidePool.demandDiagnostics[0].status, 'complete');
  assert.equal(outsidePool.demandDiagnostics[0].effectiveQuantity, 110);
  source.products.push({ ...source.products[0], 产品编码: 'OLD', 老品编码: '' });
  source.productRaw.push({ material_code: 'OLD', target_base: '甲' });
  source.report.push({ 月份: source.month, 基地: '甲', 产品编码: 'OLD', 月初数量: 0 });
  source.historyAnnual.periods[0].rows.push({ 基地: '甲', 产品编码: 'OLD', 数量: 0 });
  snapshot.rows.push({ base: '甲', code: 'OLD', category: '点心', fin: 0, shipped: 0, end: 0 });
  const withDefaultFactor = buildMpsWorkflow(source, null, snapshot);
  assert.equal(withDefaultFactor.rows.find((row) => row.code === 'A').historyFactor, 1);
  assert.equal(withDefaultFactor.demandDiagnostics[0].status, 'complete');
  source.categoryDemand = complete.categoryRows.map(({ month, category, quantity }) => ({
    month,
    category,
    quantity,
  }));
  source.report = [];
  source.historyAnnual.periods[0].rows = [];
  const noSplit = buildMpsWorkflow(source, null, snapshot);
  assert.equal(noSplit.demandDiagnostics[0].sourceQuantity, 110);
  assert.equal(noSplit.demandDiagnostics[0].status, 'split-basis-missing');
  assert.equal(noSplit.demandDiagnostics[0].unallocatedQuantity, 110);
  assert.match(noSplit.demandDiagnostics[0].reason, /未分配/);
  assert.deepEqual(
    noSplit.demandDiagnostics[0].firstMissing.map((row) => [row.base, row.code, row.month]),
    [
      ['甲', 'A', '2026-11'],
      ['甲', 'OLD', '2026-11'],
    ],
  );
  source.categoryDemand = complete.months.map((month) => ({
    month,
    category: '点心',
    quantity: 0,
  }));
  const zero = buildMpsWorkflow(source, null, snapshot);
  assert.ok(
    zero.demandDiagnostics.every((row) => row.status === 'complete' && row.effectiveQuantity === 0),
  );
});

test('需求诊断保留第一处读取失败原因，模型变化不回填有效需求或M+4参考', () => {
  const { source, snapshot } = partialDemandFixture();
  source.products = source.products.slice(0, 1);
  source.report = source.report.slice(0, 1);
  snapshot.rows = snapshot.rows.slice(0, 1);
  const before = buildMpsWorkflow(source, null, snapshot);
  source.forecast = [
    { 月份: '2026-11', 基地: '甲', 产品编码: 'A', 数量: 999999 },
    { 月份: '2026-12', 基地: '甲', 产品编码: 'A', 数量: 0 },
  ];
  source.forecastRead = { status: 'ready', month: source.month };
  const changed = buildMpsWorkflow(source, null, snapshot);
  assert.deepEqual(changed.demandDiagnostics, before.demandDiagnostics);
  assert.deepEqual(
    changed.rows.map((row) => row.demand),
    before.rows.map((row) => row.demand),
  );
  assert.equal(changed.categoryComparisons[0].forecast['2026-11'].quantity, 999999);
  source.sourceChecksRead = { status: 'failed', month: source.month, error: 'BI范围查询拒绝' };
  source.historicalIndicatorsRead = {
    status: 'failed',
    month: source.month,
    error: '年度计划读取超时',
  };
  const failed = buildMpsWorkflow(source, null, snapshot);
  assert.equal(failed.demandDiagnostics[0].status, 'category-demand-missing');
  assert.match(failed.demandDiagnostics[0].reason, /BI范围查询拒绝/);
  assert.match(failed.demandDiagnostics[2].reason, /年度计划读取超时/);
  assert.equal(failed.rows[0].demand, null);
  source.forecastRead = { status: 'failed', month: source.month, error: '模型读取失败' };
  assert.deepEqual(
    buildMpsWorkflow(source, null, snapshot).demandDiagnostics,
    failed.demandDiagnostics,
  );
});

test('大类上游缺项在序列化诊断中按类月保留，所有基地SKU断点仍可定位', () => {
  const { draft: source } = workflowPerformanceInput(20);
  delete source.categoryDemand;
  const reason = '历史源读取拒绝-诊断回归';
  source.historicalIndicatorsRead = { status: 'failed', month: source.month, error: reason };
  const result = buildMpsWorkflow(source);
  for (const row of result.demandDiagnostics) {
    assert.equal(row.status, 'category-demand-missing');
    assert.equal(row.sourceQuantity, null);
    assert.equal(row.expected, 20);
    assert.equal(row.missing, 20);
    assert.equal(row.firstMissing.length, 20);
    assert.deepEqual(
      row.firstMissing.map((leaf) => [leaf.base, leaf.code, leaf.month]),
      source.products.map((product) => [product['基地'], product['产品编码'], row.month]),
    );
    assert.match(row.reason, /历史源读取拒绝-诊断回归/);
    assert.ok(
      JSON.stringify(row).split(reason).length - 1 <= 2,
      '同一上游异常不得随基地SKU数重复序列化',
    );
  }
});

test('执行评估集中保留全部大类上游原因，逐SKU问题经序列化仍可追溯', () => {
  const { draft: source, shipment, evaluation } = workflowPerformanceInput(20);
  delete source.categoryDemand;
  const reason = '历史源读取拒绝-评估报告回归';
  source.historicalIndicatorsRead = { status: 'failed', month: source.month, error: reason };
  const result = buildMpsWorkflow(source, null, shipment, evaluation);
  const plan = structuredClone(result.plan);
  const issues = plan.reportIssues.filter((row) => row.kind === '缺有效需求');
  assert.equal(issues.length, 60);
  assert.equal(JSON.stringify(plan).split(reason).length - 1, 1);
  for (const issue of issues) {
    assert.equal(issue.demand, null);
    const group = plan.reportCauseGroups.find((group) => group.id === issue.causeGroupId);
    assert.equal(group.month, issue.month);
    assert.equal(group.category, issue.productCategory);
    assert.ok(
      group.causeIds.some((id) =>
        plan.reportCauses.find((cause) => cause.id === id).reason.includes(reason),
      ),
    );
  }
});

test('新版源老品与保留人工关系不一致时，历史参考系数未知而非一', () => {
  const source = draft();
  source.products.push({
    ...source.products[0],
    基地: '甲',
    产品编码: 'EDITED-OLD',
    大类: '历史参考',
  });
  source.products[0]['老品编码'] = 'EDITED-OLD';
  source.productRaw = [
    {
      material_code: 'A',
      target_base: '甲',
      replacement_material_code: 'SOURCE-OLD',
      replace_num: null,
    },
  ];
  source.historyAnnual.periods[0].rows.push({ 基地: '甲', 产品编码: 'EDITED-OLD', 数量: 100 });
  const row = buildMpsWorkflow(source).rows.find(
    (row) => row.month === source.month && row.code === 'A',
  );
  assert.equal(row.historyReferenceQuantity, 100);
  assert.equal(row.historyQuantity, null);
  assert.equal(source.products[0]['老品编码'], 'EDITED-OLD');
});

test('部分范围求解和对照显式保留范围，完整总量未知而已知小计不丢失', () => {
  const sample = workflowPerformanceInput(2);
  sample.draft.shipment = { cutoff: '2026-11-30' };
  Object.assign(sample.shipment, {
    cutoff: '2026-11-30',
    sourceKind: 'business',
    status: 'partial',
  });
  sample.shipment.rows.forEach((row, index) =>
    Object.assign(row, { fin: index ? null : 10, shipped: index ? null : 10, category: '点心' }),
  );
  const result = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  );
  const context = planContext(result.plan, result.plan.rows, { base: '', month: '' });
  assert.equal(context.scopeStatus, 'partial');
  assert.equal(context.excludedShipmentCount, 1);
  assert.equal(result.summary.requiredProductionTons, null);
  assert.notEqual(result.summary.knownRequiredProductionTons, null);
  assert.equal(result.categoryComparisons[0].shipment.count, 1);
  assert.equal(result.categoryComparisons[0].shipment.excluded, 1);
  assert.equal(result.plan.capacityReport.scopeStatus, 'partial');
});

test('ODM占位产能不进入内部资源，明确收货标签形成外部计划，普通SKU继续排产', async () => {
  const sample = workflowPerformanceInput(2);
  sample.draft.resourceAssignments = sample.draft.resourceAssignments.filter(
    (row) => row.code !== '0',
  );
  sample.relations = {
    sources: {
      tunnels: [
        {
          belong_base: 'ODM',
          production_unit: 'ODM代工',
          tunnel_no: 'ODM',
          standard_daily_output_ton: null,
        },
      ],
      sku_capacity: [
        {
          belong_base: 'ODM',
          workshop: 'ODM代工',
          tunnel_no: 'ODM',
          material_code: '0',
          standard_daily_output_ton: null,
        },
      ],
      transfers: [
        {
          stat_period: '2026-11',
          target_base: '甲',
          material_code: '0',
          transfer_tag: 'ODM代工品',
          transfer_direction: '',
        },
      ],
    },
  };
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const sources = buildPlanSources(sample.draft, sample.relations);
  assert.equal(sources.odmSupplies.length, 1);
  assert.deepEqual(sources.odmConflicts, []);
  assert.ok(sources.resources.every((row) => row.base !== 'ODM'));
  assert.ok(sources.planSourceIssues.every((reason) => !reason.includes('ODM')));
  const result = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  ).plan;
  const first = result.rows.filter((row) => row.month === sample.draft.month);
  const odm = first.find((row) => row.code === '0');
  const internal = first.find((row) => row.code === '1');
  assert.equal(odm.odmArrival, 50);
  assert.equal(odm.mainPlan, 0);
  assert.ok(Math.abs(internal.mainPlan - 50) < 1e-8);
  assert.equal(odm.closingInventory, 0);
  assert.ok(odm.odmBasis.includes('默认估算'));
  assert.ok(result.reportIssues.every((row) => row.code !== '0' || row.kind !== '缺产线产能'));
  const total = result.capacityReport.totals.find(
    (row) => row.month === sample.draft.month && row.base === '甲',
  );
  assert.equal(total.demand.value, 50);
  assert.equal(total.odmDemand.value, 50);
  assert.equal(total.load, 1);
});

test('ODM产能来源缺收货关系时，常规产线继续计算且不生成虚假ODM量', () => {
  const sample = workflowPerformanceInput(1);
  sample.relations = {
    sources: {
      tunnels: [],
      sku_capacity: [
        { belong_base: 'ODM', workshop: 'ODM代工', tunnel_no: 'ODM', material_code: '0' },
      ],
      transfers: [
        {
          stat_period: '2026-11',
          target_base: '甲',
          material_code: '0',
          transfer_tag: '自产品',
          transfer_direction: '',
        },
      ],
    },
  };
  const plan = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  ).plan;
  assert.ok(plan.rows.some((row) => row.mainPlan > 0));
  assert.equal(plan.odmArrivals.length, 0);
  assert.match(plan.issues.join(''), /缺有效ODM收货关系/);
});

test('产品老品编码接入同基地历史参考，其他基地老品不扩张产品范围', () => {
  const source = draft();
  source.products[0]['老品编码'] = 'OLD';
  source.historyAnnual.periods[0].rows.push(
    { 基地: '甲', 产品编码: 'OLD', 数量: 100 },
    { 基地: '丙', 产品编码: 'OLD', 数量: 20 },
  );
  const raw = structuredClone(source.historyAnnual);
  const result = buildMpsWorkflow(source);
  const row = result.rows.find((row) => row.base === '甲' && row.code === 'A');
  assert.equal(row.historyCode, 'OLD');
  assert.equal(row.historyQuantity, 60);
  assert.equal(
    result.rows.some((row) => row.base === '丙' && row.code === 'A'),
    false,
  );
  assert.deepEqual(result.poolExceptions.history, []);
  assert.deepEqual(source.historyAnnual, raw);
  const solved = buildMpsWorkflow(source, null, null, {
    weights: { rows: [{ material_code: 'A', channel_name: '经销商', ton_per_piece: 0.1 }] },
  });
  assert.ok(solved.plan.rows.find((row) => row.base === '甲' && row.code === 'A').demandTons > 0);
  assert.ok(
    !solved.plan.rows
      .find((row) => row.base === '甲' && row.code === 'A')
      .planMissing.includes('缺唯一有效件吨系数'),
  );
});

test('源周转天数读取成功但无值时默认按0天，人工补充后重新计算', () => {
  const source = draft();
  source.constraints.safetyDays = [{ base: '甲', days: 99 }];
  const local = buildMpsWorkflow(source, null);
  assert.ok(local.rows.length > 0);
  assert.ok(local.rows.every((row) => row.safetyDays === null && row.targetInventory === null));
  source.productSource = 'business';
  source.products = source.products.map((row, index) => ({
    ...row,
    基地: index === 0 ? '甲' : '乙',
  }));
  source.productsRead = { status: 'ready' };
  source.inventoryTargetsRead = { status: 'ready' };
  let result = buildMpsWorkflow(source, null);
  assert.ok(result.rows.length > 0);
  assert.ok(
    result.rows.every(
      (row) =>
        row.safetyDays === 0 &&
        row.targetInventory === 0 &&
        row.safetyDaysSource === 'missing-turnover-days-zero',
    ),
  );
  assert.ok(
    result.rows.every(
      (row) => row.turnoverPolicy.sourceDays === null && row.turnoverPolicy.missing.length > 0,
    ),
  );
  source.constraints.turnoverDays = [{ base: '甲', code: 'A', days: 15 }];
  result = buildMpsWorkflow(source, null);
  assert.ok(
    result.rows
      .filter((row) => row.base === '甲')
      .every((row) => row.safetyDays === 15 && row.safetyDaysSource === 'manual-turnover-days'),
  );
});

test('公开Manage source导出驱动页面归一化，收入缺失不阻断数量，切口径重算', () => {
  const source = draft();
  const monthly = buildMpsWorkflow(source);
  assert.ok(Math.abs(monthly.rows[0].demand - 54) < 1e-12);
  assert.equal(monthly.rows[0].base, '甲');
  assert.deepEqual(monthly.constraints, { ...source.constraints, turnoverDays: [] });
  source.pull = 'correction';
  const correction = buildMpsWorkflow(source);
  assert.equal(correction.rows[0].demand, 90);
  assert.equal(monthly.rows[0].reportQuantity, 30);
  source.reportRead = { status: 'failed', error: '无权限' };
  const denied = buildMpsWorkflow(source);
  assert.equal(denied.rows[0].demand, 72);
  assert.equal(denied.rows[0].reportQuantity, null);
  assert.match(denied.missing.join(''), /无权限/);
});

test('仅同版同月非演示结存进入期初，空白不变0，原型产品不进入后续', () => {
  const source = draft();
  const snapshot = {
    draftId: 'v1',
    month: '2026-12',
    shipmentMonth: '2026-11',
    source: 'local-csv',
    status: 'ready',
    rows: [{ base: '甲', code: 'A', end: -5 }],
  };
  assert.equal(buildMpsWorkflow(source, null, snapshot).rows[0].openingInventory, 0);
  assert.equal(buildMpsWorkflow(source, null, snapshot).rows[0].rawOpeningInventory, -5);
  snapshot.rows[0] = { ...snapshot.rows[0], end: 0, rawEnd: -5 };
  assert.equal(buildMpsWorkflow(source, null, snapshot).rows[0].rawOpeningInventory, -5);
  snapshot.draftId = 'v2';
  assert.equal(buildMpsWorkflow(source, null, snapshot).rows[0].openingInventory, null);
  snapshot.draftId = 'v1';
  snapshot.source = 'demo';
  assert.equal(buildMpsWorkflow(source, null, snapshot).rows[0].openingInventory, null);
  source.report[0].月初数量 = '';
  assert.equal(buildMpsWorkflow(source).rows[0].reportQuantity, null);
  source.productSource = 'demo-edited';
  assert.deepEqual(buildMpsWorkflow(source).rows, []);
});

test('按实际期间撤销失效提报与历史，别月成功或失败不改变本月可用性', () => {
  const source = draft();
  source.reportRead = {
    periods: {
      '2026-12': { status: 'ready' },
      '2027-01': { status: 'failed', error: '一月提报拒权' },
    },
  };
  source.historyAnnual.periods[0].error = '上一财年历史拒权';
  const failed = buildMpsWorkflow(source);
  assert.equal(failed.rows[0].historyQuantity, 0);
  assert.equal(failed.rows[0].historyAudit.zeroFilled, true);
  assert.equal(failed.rows[0].reportQuantity, 30);
  assert.equal(failed.rows[0].demand, 36);
  assert.match(failed.rows[0].historyAudit.reasons.join(''), /上一财年历史拒权/);
  assert.equal(failed.rows[0].historyShare, null);
  delete source.historyAnnual.periods[0].error;
  source.historyAnnual.periods.push({
    start: '2024-07-01',
    end: '2025-06-30',
    rows: [],
    error: '前年拒权',
  });
  assert.ok(Math.abs(buildMpsWorkflow(source).rows[0].demand - 54) < 1e-12);
  source.reportRead.periods['2026-12'] = { status: 'loading' };
  assert.equal(buildMpsWorkflow(source).rows[0].reportQuantity, null);
  assert.equal(source.report[0].月初数量, 30);
});

test('产品读取中或失败撤销依赖分类的拆分，但保留独立数量与结存', () => {
  const source = draft();
  const snapshot = {
    draftId: 'v1',
    month: '2026-12',
    shipmentMonth: '2026-11',
    source: 'local-csv',
    rows: [{ base: '甲', code: 'A', end: -8 }],
  };
  for (const status of ['loading', 'failed']) {
    source.productsRead = { status, error: '产品权限已失效' };
    const row = buildMpsWorkflow(source, null, snapshot).rows[0];
    assert.equal(row.demand, null);
    assert.equal(row.share, null);
    assert.equal(row.reportShare, null);
    assert.equal(row.historyShare, null);
    assert.equal(row.reportQuantity, 30);
    assert.equal(row.historyQuantity, 60);
    assert.equal(row.openingInventory, 0);
    assert.equal(row.rawOpeningInventory, -8);
    assert.match(row.missing.demand.join(''), status === 'loading' ? /正在读取/ : /产品权限已失效/);
  }
});

test('产能与有效结存不能扩充月度需求范围，缺正式归属和全国覆盖如实列出', () => {
  const source = draft();
  source.report = [];
  source.history = [];
  source.historyAnnual.periods[0].rows = [];
  const snapshot = {
    draftId: 'v1',
    month: '2026-12',
    shipmentMonth: '2026-11',
    source: 'local-csv',
    rows: [{ base: '郑州', code: 'A', end: -8 }],
  };
  const relations = { sources: { sku_capacity: [{ belong_base: '甲', material_code: 'A' }] } };
  const result = buildMpsWorkflow(source, relations, snapshot);
  assert.equal(result.rows.length, 6);
  assert.ok(result.rows.every((row) => ['甲', '乙'].includes(row.base)));
  assert.deepEqual(result.poolExceptions.other, []);
  assert.equal(result.scopeCoverage, 'in-scope');
  assert.match(result.missing.join(''), /当前产品明细.*物料编码.*物料组编码/);
  assert.match(result.missing.join(''), /全国覆盖.*实际证明/);
});

test('空月来源拒权保留产品清单范围和来源问题', () => {
  const source = draft();
  source.report = [];
  source.history = [];
  source.historyAnnual.periods[0].rows = [];
  source.reportRead = { periods: { '2026-12': { status: 'failed', error: '十二月提报拒权' } } };
  source.historyAnnual.periods[0].error = '十二月历史读取失败';
  const result = buildMpsWorkflow(source);
  assert.equal(result.rows.length, 6);
  assert.match(result.missing.join(''), /2026-12.*十二月提报拒权/);
  assert.match(result.missing.join(''), /2026-12.*十二月历史读取失败/);
  assert.equal(result.summary.requiredProductionTons, null);
  assert.match(result.summary.missing.join(''), /十二月提报拒权/);
});

test('M+2调整后的大类有效链进入需求与M+3库存，系统基线和显式空值保留', () => {
  const source = draft();
  source.month = '2026-10';
  source.products = [source.products[0]];
  source.constraints.turnoverDays = [{ base: '甲', code: 'A', days: 5 }];
  source.report = ['2026-10', '2026-11', '2026-12'].map((month) => ({
    月份: month,
    基地: '甲',
    产品编码: 'A',
    月初数量: 100,
  }));
  source.historyAnnual.periods[0].rows = [{ 基地: '甲', 产品编码: 'A', 数量: 100 }];
  source.categoryDemand = [
    { month: '2026-10', category: '点心', quantity: 125, systemQuantity: 125 },
    { month: '2026-11', category: '点心', quantity: 200, systemQuantity: 125 },
    { month: '2026-12', category: '点心', quantity: 300, systemQuantity: 187.5 },
    { month: '2027-01', category: '点心', quantity: 600, systemQuantity: 375 },
  ];
  source.adjustments = {
    categoryDemand: [{ month: '2026-11', category: '点心', quantity: 200 }],
  };
  const result = buildMpsWorkflow(source);
  const categories = result.categoryRows.filter((row) => row.category === '点心');
  assert.deepEqual(
    categories.map((row) => row.quantity),
    [125, 200, 300, 600],
  );
  assert.deepEqual(
    categories.map((row) => row.systemQuantity),
    [125, 125, 187.5, 375],
  );
  assert.deepEqual(
    categories.map((row) => row.adjusted),
    [false, true, true, true],
  );
  assert.deepEqual(
    result.rows.map((row) => row.demand),
    [125, 200, 300],
  );
  assert.equal(result.rows[2].nextMonthDemand, 600);
  assert.equal(result.rows[2].targetInventory, 96.7741935483871);
  source.categoryDemand[0].systemQuantity = null;
  assert.equal(
    buildMpsWorkflow(source).categoryRows.find((row) => row.category === '点心').systemQuantity,
    null,
  );
});

test('业务销售提报按基地物料allnum重分当前物料组，旧系列占比和月初选择不影响计算', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready', month: source.month };
  source.products[0].物料组 = '102009';
  source.products[1].物料组 = '102009';
  source.planRates = [
    { 月份: source.month, 维度类型: '基地+产品', 基地: '甲', 产品编码: 'A', 当前维度计划量: 30 },
    { 月份: source.month, 维度类型: '基地+产品', 基地: '乙', 产品编码: 'B', 当前维度计划量: 70 },
    { 月份: source.month, 维度类型: '大类+物料组', 物料组名称: '错误系列名称', 计划占比: 0.999 },
  ];
  source.history[0].数量 = 99999;
  const first = buildMpsWorkflow(source).rows[0];
  assert.equal(first.group, '102009');
  assert.equal(first.reportLayers.groupQuantity, 100);
  assert.equal(first.reportLayers.baseShare, 1);
  assert.equal(first.reportShare, 0.3);
  assert.equal(first.historyQuantity, 60);
  source.pull = 'correction';
  assert.equal(buildMpsWorkflow(source).rows[0].reportShare, 0.3);
});

test('未提报数量补零仅供核对，占比按完整历史拆分，读取失败与已有空值不转零', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready', metadata: { partial: false } };
  source.planRates = [
    { 月份: source.month, 维度类型: '基地+产品', 基地: '甲', 产品编码: 'A', 当前维度计划量: 30 },
  ];
  const atB = () => buildMpsWorkflow(source).rows.find((row) => row.code === 'B');
  assert.equal(atB().reportQuantity, 0);
  assert.equal(atB().reportShare, null);
  assert.equal(atB().historyShare, 0.4);
  assert.equal(atB().demand, 48);
  assert.equal(atB().reportMissingAsZero, true);
  assert.equal(source.planRates.length, 1);
  for (const status of ['loading', 'failed', 'unread']) {
    source.planRatesRead = { status };
    assert.equal(atB().reportQuantity, null);
    assert.equal(atB().demand, 48);
  }
  source.planRatesRead = { status: 'ready', metadata: { partial: true } };
  assert.equal(atB().reportQuantity, null);
  source.planRatesRead = { status: 'ready', month: '2027-01' };
  assert.equal(atB().reportQuantity, null);
  source.planRatesRead = { status: 'ready' };
  source.planRates.push({
    月份: source.month,
    维度类型: '基地+产品',
    基地: '乙',
    产品编码: 'B',
    当前维度计划量: null,
  });
  assert.equal(atB().reportQuantity, null);
  assert.equal(atB().reportMissingAsZero, false);
});

test('整类提报为零仅用历史占比，缺值和失败时也可按完整历史回退', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready' };
  source.planRates = [];
  const result = buildMpsWorkflow(source);
  const first = result.rows.filter((row) => row.month === source.month);
  assert.deepEqual(
    first.map((row) => row.reportQuantity),
    [0, 0],
  );
  assert.deepEqual(
    first.map((row) => row.demand),
    [72, 48],
  );
  assert.ok(first.every((row) => row.splitBasis === 'history-only-zero-report'));
  source.planRates.push({
    月份: source.month,
    维度类型: '基地+产品',
    基地: '甲',
    产品编码: 'A',
    当前维度计划量: null,
  });
  assert.equal(buildMpsWorkflow(source).rows[0].demand, 72);
  source.planRatesRead = { status: 'failed' };
  assert.equal(buildMpsWorkflow(source).rows[0].demand, 72);
});

test('跨7月仍用评估月所属上一完整财年，后月不切换本轮系数基期', () => {
  const source = draft();
  source.month = '2026-06';
  source.report = [{ 月份: '2026-06', 基地: '甲', 产品编码: 'A', 月初数量: 1 }];
  source.historyAnnual.periods.push({
    start: '2024-07-01',
    end: '2025-06-30',
    rows: [{ 基地: '甲', 产品编码: 'A', 数量: 9 }],
  });
  const rows = buildMpsWorkflow(source).rows;
  assert.equal(rows.find((row) => row.month === '2026-06' && row.code === 'A').historyQuantity, 9);
  assert.equal(rows.find((row) => row.month === '2026-07' && row.code === 'A').historyQuantity, 9);
  source.historyAnnual.periods.shift();
  assert.equal(
    buildMpsWorkflow(source).rows.find((row) => row.month === '2026-07' && row.code === 'A')
      .historyQuantity,
    9,
  );
  source.historyAnnual.periods = [];
  assert.equal(buildMpsWorkflow(source).rows[0].historyQuantity, 0);
});

test('完整财年查询使用起止日期，不落回单月查询', async () => {
  const { makeRequest } = await import('../business/shared/configured-query-client.mjs');
  const { readFile } = await import('node:fs/promises');
  const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
  const request = makeRequest(config, 'facts.history-annual', {
    start: '2025-07-01',
    end: '2026-06-30',
    page_size: 200,
    offset: 0,
  });
  assert.deepEqual(request.cube.timeDimensions[0].dateRange, ['2025-07-01', '2026-06-30']);
});

test('销售基地物料业务键重复不重复加量，重读或失败会撤销旧占比但不撤销独立历史', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready' };
  source.planRates = [
    { 月份: source.month, 维度类型: '基地+产品', 基地: '甲', 产品编码: 'A', 当前维度计划量: 10 },
  ];
  assert.equal(buildMpsWorkflow(source).rows[0].reportShare, 1);
  source.planRates.push({ ...source.planRates[0] });
  assert.equal(buildMpsWorkflow(source).rows[0].reportShare, null);
  source.planRates.pop();
  for (const status of ['loading', 'failed', 'unread']) {
    source.planRatesRead = { status, error: '提报读取失效' };
    const row = buildMpsWorkflow(source).rows[0];
    assert.equal(row.reportShare, null);
    assert.equal(row.historyShare, 0.6);
  }
  source.historyAnnualRead = { status: 'loading' };
  assert.equal(buildMpsWorkflow(source).rows[0].historyShare, null);
});

test('评估月源三层系数接入Top1剩余占比，同版三个月使用同一基期', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready', month: source.month };
  source.products.push({ ...source.products[0], 产品编码: 'C', 物料组: '另一组' });
  source.historyAnnual.periods[0].rows = [
    { 基地: '甲', 产品编码: 'A', 数量: 60 },
    { 基地: '乙', 产品编码: 'B', 数量: 20 },
    { 基地: '甲', 产品编码: 'C', 数量: 20 },
  ];
  source.planRates = [
    { 维度类型: '大类+物料组', 大类: '点心', 物料组名称: '另一组', 计划占比: 0.3 },
    { 维度类型: '物料组+产品', 产品编码: 'B', 物料组名称: '包点', 计划占比: 0.25 },
    { 维度类型: '物料组+产品', 产品编码: 'C', 物料组名称: '另一组', 计划占比: 1 },
    { 维度类型: '基地+产品', 基地: '甲', 产品编码: 'A', 当前维度计划量: '', 计划占比: 1 },
    { 维度类型: '基地+产品', 基地: '乙', 产品编码: 'B', 当前维度计划量: 20, 计划占比: 1 },
    { 维度类型: '基地+产品', 基地: '甲', 产品编码: 'C', 当前维度计划量: 30, 计划占比: 1 },
  ].map((row) => ({ ...row, 月份: source.month }));
  source.categoryDemand.push({ month: '2027-01', category: '点心', quantity: 200 });
  const result = buildMpsWorkflow(source);
  const a = result.rows.filter((row) => row.code === 'A');
  assert.ok(a.every((row) => Math.abs(row.share - 0.5625) < 1e-12));
  assert.ok(Math.abs(a[1].demand - 112.5) < 1e-12);
  assert.equal(a[0].reportQuantity, null);
  assert.equal(a[0].coefficientFallback.length, 2);
  source.planRates.find((row) => row['维度类型'] === '物料组+产品' && row['产品编码'] === 'B')[
    '物料组名称'
  ] = '旧源物料组';
  assert.equal(buildMpsWorkflow(source).rows[0].demand, 67.5);
});

test('求解装配按物理隧道去重，冲突能力与渠道系数留待补充，最新调拨供三月共用', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = draft();
  source.constraints.rules.local = [];
  const tunnel = {
    belong_base: '甲',
    production_unit: '一车间',
    tunnel_no: 'T',
    standard_daily_output_ton: 5,
  };
  const relations = {
    sources: {
      tunnels: [
        tunnel,
        { ...tunnel, series: '另一系列' },
        { ...tunnel, tunnel_no: 'U', standard_daily_output_ton: 2 },
        { ...tunnel, tunnel_no: 'U', standard_daily_output_ton: 3 },
      ],
      sku_capacity: [{ belong_base: '甲', workshop: '一车间', tunnel_no: 'T', material_code: 'A' }],
      transfers: [
        {
          stat_period: '2026-12',
          material_code: 'A',
          transfer_direction: '甲→乙',
          target_base: '乙',
        },
        { stat_period: '2026-12', material_code: 'B', transfer_direction: '全国' },
      ],
    },
  };
  const weights = {
    rows: [
      { material_code: 'A', channel_name: '商超', ton_per_piece: 0.1 },
      { material_code: 'A', channel_name: '电商', ton_per_piece: 0.2 },
      { material_code: 'B', channel_name: '商超', ton_per_piece: 0.3 },
    ],
  };
  const first = buildPlanSources(source, relations, weights);
  assert.ok(!first.unitWeights.some((row) => row.code === 'A'));
  assert.equal(
    first.unitWeights.find((row) => row.base === '乙' && row.code === 'B').tonsPerPiece,
    0.3,
  );
  assert.equal(first.resources.length, 1);
  assert.equal(first.planCandidates.length, 1);
  assert.match(first.planSourceIssues.join(''), /能力冲突/);
  assert.deepEqual(first.transferRoutes, [
    { from: '甲', to: '乙', code: 'A', sourceMonth: '2026-12' },
  ]);
  assert.equal(first.metadata.transferSourcePeriod, '2026-12');
  assert.equal(first.metadata.pendingRoutes, 1);
  assert.equal(first.productionDays.find((row) => row.month === '2027-02').days, 15);
  source.resources = [{ id: 'manual', base: '甲', kind: 'tunnel', name: '人工隧道', dailyTons: 7 }];
  source.resourceAssignments = [
    { month: '2026-12', base: '甲', code: 'A', resourceId: 'manual', share: 1 },
  ];
  const manual = buildPlanSources(source, relations, null);
  assert.deepEqual(manual.resources, source.resources);
  assert.equal(manual.planCandidates[0].month, '2026-12');
});

test('求解上下文只发布当前页业务值，万行结果与共享资源不重复塞入会话', () => {
  const rows = Array.from({ length: 10956 }, (_, index) => ({
    id: String(index),
    month: '2026-11',
    base: '甲',
    code: 'A' + index,
    mainPlan: 40,
    demand: 80,
    fulfillment: 0.5,
    capacities: Array(200).fill({ source: '重复来源'.repeat(30) }),
    missing: { demand: Array(100).fill('旧版参考缺项') },
    planMissing: ['缺部分库存'],
  }));
  const resources = Array.from({ length: 300 }, (_, index) => ({
    base: '甲',
    month: '2026-11',
    resourceId: String(index),
    capacity: 50,
    scheduledTons: 50,
    load: 1,
  }));
  const context = planContext(
    {
      rows,
      resourceSchedules: resources,
      transfers: [],
      summary: { totalRows: rows.length },
      sources: { resources: 300 },
    },
    rows.slice(0, 25),
    { base: '甲', month: '' },
  );
  assert.equal(context.rows.length, 25);
  assert.equal(context.rows[0].mainPlan, 40);
  assert.equal(context.rows[0].capacities, undefined);
  assert.equal(context.resources.length, 25);
  assert.equal(context.resourceTotal, 300);
  assert.ok(JSON.stringify(context).length < 20000);
});

test('同隧道不同系列不扩产，日产件数冲突和车间未匹配不会自动取最大值或套用唯一隧道', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = draft();
  const tunnel = {
    belong_base: '甲',
    production_unit: '一车间',
    tunnel_no: 'T',
    standard_daily_output_ton: 5,
    standard_daily_output_pc: 100,
  };
  const relations = {
    sources: {
      tunnels: [tunnel],
      sku_capacity: [
        { belong_base: '甲', workshop: '错误车间', tunnel_no: 'T', material_code: 'A' },
      ],
      transfers: [],
    },
  };
  const unmatched = buildPlanSources(source, relations);
  assert.equal(unmatched.resources.length, 1);
  assert.equal(unmatched.planCandidates.length, 0);
  assert.match(unmatched.planSourceIssues.join('；'), /车间.*未匹配/);
  relations.sources.tunnels.push({ ...tunnel, series: '乙系列', standard_daily_output_pc: 200 });
  const conflict = buildPlanSources(source, relations);
  assert.equal(conflict.resources.length, 0);
  assert.match(conflict.planSourceIssues.join('；'), /日产能力冲突/);
});

test('两表同物理隧道标准日产吨数不同保留冲突，不能选择任何一表继续排产', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = draft();
  const relations = {
    sources: {
      tunnels: [
        {
          belong_base: '甲',
          production_unit: '一车间',
          tunnel_no: 'T',
          standard_daily_output_ton: 4400,
          standard_daily_output_pc: null,
        },
      ],
      sku_capacity: [
        {
          belong_base: '甲',
          workshop: '一车间',
          tunnel_no: 'T',
          material_code: 'A',
          standard_daily_output_ton: 43,
          standard_daily_output_pc: 3000,
        },
      ],
      transfers: [],
    },
  };
  const result = buildPlanSources(source, relations);
  assert.equal(result.resources.length, 0);
  assert.equal(result.planCandidates.length, 0);
  assert.match(result.planSourceIssues.join('；'), /两表.*标准日产吨数.*冲突/);
});

test('来源诊断按批次投影产品维度，不为每条记录重建产品索引', async () => {
  const React = await import('react');
  const { renderToString } = await import('react-dom/server');
  const output = await build({
    entryPoints: ['static/mps/source/source-diagnostics.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
  });
  const { createSourceDiagnostics } = await import(
    'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
  );
  let categoryReads = 0;
  const months = ['2026-11', '2026-12', '2027-01'];
  const products = Array.from({ length: 100 }, (_, code) => ({
    基地: '甲',
    产品编码: String(code),
    产品名称: `产品${code}`,
    get 大类() {
      categoryReads++;
      return '汤圆';
    },
    系列: '系列',
    物料组: '组',
    物料组名称: '组名',
  }));
  const facts = products.map((product) => ({
    基地: '甲',
    产品编码: product.产品编码,
    数量: 0,
    月初数量: 0,
  }));
  const source = {
    month: months[0],
    pull: 'monthly',
    products,
    report: months.flatMap((月份) => facts.map((row) => ({ ...row, 月份 }))),
    reportRead: {
      periods: Object.fromEntries(
        months.map((month) => [month, { status: 'ready', metadata: { total: 100 } }]),
      ),
    },
    historyAnnualRead: { month: months[0], status: 'ready' },
    historyAnnual: {
      periods: [{ start: '2025-07-01', end: '2026-06-30', metadata: { total: 100 }, rows: facts }],
    },
  };
  const result = {
    months,
    rows: months.flatMap((month) =>
      facts.map((row) => ({ month, base: row.基地, code: row.产品编码 })),
    ),
  };
  let rows;
  const Diagnostics = createSourceDiagnostics(React, { downloadCsv() {}, Dialog: () => null });
  renderToString(
    React.createElement(Diagnostics, {
      draft: source,
      result,
      table(_name, _columns, values) {
        rows = values;
        return null;
      },
    }),
  );
  assert.equal(rows.length, 6);
  assert.ok(rows.every((row) => row[5] === '100/100' && row[6] === '0'));
  assert.ok(
    categoryReads <= products.length * 10,
    `产品大类被读取${categoryReads}次，应按诊断批次建索引`,
  );
});

test('调拨装配识别源表的从某基地调拨文本，并用目标基地字段确定接收方', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = draft();
  const facts = [
    {
      material_code: 'A',
      stat_period: '2026-12',
      transfer_direction: '从甲调拨',
      transfer_tag: '调拨品',
      target_base: '乙',
    },
    {
      material_code: 'B',
      stat_period: '2026-12',
      transfer_direction: '从甲基地调拨',
      target_base: '乙基地',
    },
    { material_code: 'C', transfer_direction: '从未确认基地调拨', target_base: '乙' },
    { material_code: 'D', transfer_direction: '甲→乙', target_base: '甲' },
    { material_code: 'E', transfer_direction: '从甲调拨', target_base: '甲' },
  ].map((row) => ({ stat_period: '2026-12', ...row }));
  const result = buildPlanSources(source, {
    sources: { tunnels: [], sku_capacity: [], transfers: facts },
  });
  assert.deepEqual(result.transferRoutes, [
    { from: '甲', to: '乙', code: 'A', sourceMonth: '2026-12' },
    { from: '甲', to: '乙', code: 'B', sourceMonth: '2026-12' },
  ]);
  assert.deepEqual(result.transferProducts, [{ base: '乙', code: 'A' }]);
  assert.equal(result.metadata.pendingRoutes, 3);
});

test('调拨装配按已确认的四川广州湖州关系匹配评估基地', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = {
    ...draft(),
    products: ['郑州', '西南', '华南', '华东'].map((base) => ({ 基地: base, 产品编码: 'A' })),
  };
  const transfers = [
    { material_code: 'A', transfer_direction: '从郑州调拨', target_base: '四川' },
    { material_code: 'B', transfer_direction: '从广州基地调拨', target_base: '湖州基地' },
    { material_code: 'C', transfer_direction: '湖州→四川', target_base: '西南' },
    { material_code: 'D', transfer_direction: '从西南调拨', target_base: '四川' },
    { material_code: 'E', transfer_direction: '郑州→四川', target_base: '广州' },
  ].map((row) => ({ stat_period: source.month, ...row }));
  const result = buildPlanSources(source, {
    sources: { tunnels: [], sku_capacity: [], transfers },
  });
  assert.deepEqual(result.transferRoutes, [
    { from: '郑州', to: '西南', code: 'A', sourceMonth: source.month },
    { from: '华南', to: '华东', code: 'B', sourceMonth: source.month },
    { from: '华东', to: '西南', code: 'C', sourceMonth: source.month },
  ]);
  assert.equal(result.metadata.pendingRoutes, 2);
});

test('纯中转基地由最新关系识别并读取件吨，不要求已有本地需求或产线', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const source = {
    month: '2026-12',
    products: [{ 基地: '甲', 产品编码: 'A' }],
    resources: [{ id: 'S', base: '丙', kind: 'tunnel', dailyTons: 5 }],
  };
  const result = buildPlanSources(
    source,
    {
      sources: {
        tunnels: [],
        sku_capacity: [],
        transfers: [
          {
            stat_period: '2026-11',
            material_code: 'A',
            transfer_direction: '丙→乙',
            target_base: '乙',
          },
          {
            stat_period: '2026-11',
            material_code: 'A',
            transfer_direction: '乙→甲',
            target_base: '甲',
          },
        ],
      },
    },
    { rows: [{ material_code: 'A', channel_name: '商超', ton_per_piece: 0.1 }] },
  );
  assert.deepEqual(
    result.transferRoutes.map((row) => [row.from, row.to]),
    [
      ['丙', '乙'],
      ['乙', '甲'],
    ],
  );
  assert.equal(
    result.unitWeights.find((row) => row.base === '乙' && row.code === 'A').tonsPerPiece,
    0.1,
  );
});

test('报告按确认口径区分下市需求、产线、调拨和件吨系数，有资源不误报缺产能', () => {
  const source = draft();
  confirmNoExistingInventoryMovements(source);
  source.constraints.rules = {};
  const codes = ['A', 'B', 'C', 'D'];
  source.products = codes.map((code) => ({
    基地: '甲',
    产品编码: code,
    产品名称: code,
    大类: '点心',
    物料组: '组',
  }));
  source.report = codes.map((code) => ({
    月份: source.month,
    基地: '甲',
    产品编码: code,
    月初数量: 25,
  }));
  source.historyAnnual.periods[0].rows = codes.map((code) => ({
    基地: '甲',
    产品编码: code,
    数量: 25,
  }));
  source.categoryDemand = [{ month: source.month, category: '点心', quantity: 100 }];
  source.constraints.turnoverDays = codes.map((code) => ({ base: '甲', code, days: 0 }));
  source.resources = [{ id: 'R', base: '甲', kind: 'tunnel', name: '产线', dailyTons: 100 }];
  source.resourceAssignments = [{ base: '甲', code: 'A', resourceId: 'R', share: 1 }];
  source.unitWeights = ['B', 'C', 'D'].map((code) => ({ base: '甲', code, tonsPerPiece: 1 }));
  const relations = {
    month: source.month,
    sources: {
      products: [],
      tunnels: [],
      sku_capacity: [],
      transfers: [
        {
          stat_period: source.month,
          target_base: '甲',
          material_code: 'B',
          transfer_tag: '调拨品',
          transfer_direction: '',
        },
        {
          stat_period: source.month,
          target_base: '甲',
          material_code: 'C',
          transfer_tag: '自产品',
          transfer_direction: '',
        },
        {
          stat_period: source.month,
          target_base: '甲',
          material_code: 'D',
          transfer_tag: '下市品',
          transfer_direction: '',
        },
      ],
    },
  };
  const shipment = {
    draftId: source.id,
    month: source.month,
    shipmentMonth: '2026-11',
    sourceKind: 'business',
    rows: codes.map((code) => ({ base: '甲', code, end: 0 })),
  };
  confirmNoExistingInventoryMovements(source);
  const run = () => buildMpsWorkflow(source, relations, shipment, { weights: { rows: [] } }).plan;
  const plan = run();
  const categories = (code) =>
    plan.reportIssues
      .filter((row) => row.month === source.month && row.code === code)
      .map((row) => row.kind);
  assert.deepEqual(categories('A'), ['缺件吨系数']);
  assert.deepEqual(categories('B'), ['缺调拨关系']);
  assert.deepEqual(categories('C'), ['缺产线产能']);
  assert.deepEqual(categories('D'), ['下市品停止自动补货']);
  assert.ok(
    plan.rows
      .find((row) => row.code === 'A')
      .reportMissing.every((reason) => !reason.startsWith('缺产线产能')),
  );
  assert.equal(plan.rows.find((row) => row.code === 'D').demand, 0);
  source.report[3].月初数量 = 0;
  source.historyAnnual.periods[0].rows[3].数量 = 0;
  assert.ok(
    run().reportIssues.every(
      (row) =>
        row.code !== 'D' ||
        !['下市品产生需求', '缺产线产能', '缺调拨关系', '缺件吨系数'].includes(row.kind),
    ),
  );
  source.resources.push({ id: 'R2', base: '乙', kind: 'tunnel', name: '供方产线', dailyTons: 100 });
  source.resourceAssignments.push({ base: '乙', code: 'B', resourceId: 'R2', share: 1 });
  source.resources.push(
    { id: 'FA', base: '甲', kind: 'forming', name: '甲成型机', dailyTons: 100 },
    { id: 'FB', base: '乙', kind: 'forming', name: '乙成型机', dailyTons: 100 },
  );
  source.resourceAssignments.push(
    { month: source.month, base: '甲', code: 'A', resourceId: 'FA', share: 1 },
    { month: source.month, base: '乙', code: 'B', resourceId: 'FB', share: 1 },
  );
  source.unitWeights.push({ base: '乙', code: 'B', tonsPerPiece: 1 });
  relations.sources.transfers[0].transfer_direction = '从乙调拨';
  assert.ok(run().reportIssues.every((row) => row.month !== source.month || row.code !== 'B'));
  source.unitWeights.pop();
  assert.deepEqual(
    run()
      .reportIssues.filter((row) => row.month === source.month && row.code === 'B')
      .map((row) => row.kind),
    ['缺件吨系数'],
  );
  source.unitWeights.push({ base: '甲', code: 'A', tonsPerPiece: 1 });
  source.resources[0].dailyTons = 0;
  const zeroCapacity = run();
  assert.ok(
    zeroCapacity.reportIssues.every((row) => row.month !== source.month || row.code !== 'A'),
  );
  assert.ok(
    zeroCapacity.rows.find((row) => row.month === source.month && row.code === 'A').unfulfilled > 0,
  );
});

test('组合系列为空但物理隧道有效时保留产能，不进入缺产能报告', () => {
  const source = draft();
  confirmNoExistingInventoryMovements(source);
  source.constraints.turnoverDays = [{ base: '甲', code: 'A', days: 0 }];
  source.resources = [
    { id: 'F', base: '甲', kind: 'forming', name: '已批准成型机', dailyTons: 100 },
  ];
  source.resourceAssignments = [
    { month: source.month, base: '甲', code: 'A', resourceId: 'F', share: 1 },
  ];
  source.constraints.rules = {};
  source.products = [source.products[0]];
  source.report = [source.report[0]];
  source.historyAnnual.periods[0].rows = [source.historyAnnual.periods[0].rows[0]];
  source.unitWeights = [{ base: '甲', code: 'A', tonsPerPiece: 0.01 }];
  const tunnel = {
    belong_base: '甲',
    production_unit: '瑾瑜一厂',
    tunnel_no: '2#',
    series: '系列',
    production_category: '点心',
    standard_daily_output_pc: 6000,
    standard_daily_output_ton: 28,
  };
  const relations = {
    month: source.month,
    sources: {
      products: [],
      transfers: [],
      tunnels: [tunnel],
      sku_capacity: [{ ...tunnel, material_code: 'A', workshop: '瑾瑜一厂', combined_series: '' }],
    },
  };
  const shipment = {
    draftId: source.id,
    month: source.month,
    shipmentMonth: '2026-11',
    sourceKind: 'business',
    rows: [{ base: '甲', code: 'A', end: 0 }],
  };
  const plan = buildMpsWorkflow(source, relations, shipment, { weights: { rows: [] } }).plan;
  const row = plan.rows.find((row) => row.month === source.month);
  assert.ok(Math.abs(row.mainPlan - 120) < 1e-8);
  assert.equal(row.candidateResources.length, 1);
  assert.ok(plan.reportIssues.every((issue) => issue.kind !== '缺产线产能'));
});

test('安全天数采用实际读取来源起月与版本，评估月保持独立', () => {
  const source = draft();
  source.inventoryTargetsRead = {
    status: 'ready',
    metadata: { start_month: '2026-11', end_month: '2027-01', businessDate: '2026-11-20' },
  };
  const target = {
    month: '2026-11',
    base: '甲',
    code: 'A',
    version: '纠偏',
    finalTarget: 100,
    dailyDemand: 10,
    finalTurnoverDays: 10,
    sourceRows: 1,
  };
  source.inventoryTargets = [
    target,
    { ...target, month: '2026-12', version: '月初', finalTurnoverDays: 20 },
  ];
  const rows = buildMpsWorkflow(source).rows.filter((row) => row.code === 'A');
  assert.equal(rows.length, 3);
  assert.ok(
    rows.every((row) => row.safetyDays === 10 && row.turnoverPolicy.sourceVersion === '纠偏'),
  );
  assert.ok(rows.every((row) => row.turnoverPolicy.sourceMonths.join() === '2026-11'));
  assert.deepEqual(
    rows.map((row) => row.month),
    ['2026-12', '2027-01', '2027-02'],
  );
});

test('最新产品源按基地应用替换系数，重复标签不倍增，零与未知分开', () => {
  const source = draft();
  source.products.push(
    { ...source.products[0], 基地: '甲', 产品编码: 'OLD', 大类: '历史参考' },
    { ...source.products[0], 基地: '丙', 产品编码: 'OLD', 大类: '历史参考' },
  );
  source.products[0]['基地'] = '';
  source.products[0]['老品编码'] = 'OLD';
  source.productRaw = [
    {
      material_code: 'A',
      target_base: '甲',
      replacement_material_code: 'OLD',
      transfer_tag: '新品',
      replace_num: '2.00000000',
    },
    {
      material_code: 'A',
      target_base: '甲',
      replacement_material_code: 'OLD',
      transfer_tag: '自产',
      replace_num: '2.00000000',
    },
    {
      material_code: 'A',
      target_base: '丙',
      replacement_material_code: 'OLD',
      replace_num: '0.00000000',
    },
  ];
  source.historyAnnual.periods[0].rows.push(
    { 基地: '甲', 产品编码: 'OLD', 数量: 100 },
    { 基地: '丙', 产品编码: 'OLD', 数量: 20 },
    { 基地: '丁', 产品编码: 'OLD', 数量: 999 },
  );
  const raw = structuredClone(source.historyAnnual);
  const rows = buildMpsWorkflow(source).rows.filter(
    (row) => row.month === source.month && row.code === 'A',
  );
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.base === '甲').historyReferenceQuantity, 100);
  assert.equal(rows.find((row) => row.base === '甲').historyQuantity, 260);
  assert.equal(rows.find((row) => row.base === '丙').historyQuantity, 0);
  assert.equal(
    rows.some((row) => row.base === '丁'),
    false,
  );
  assert.deepEqual(source.historyAnnual, raw);
  source.productRaw[1].replace_num = '3';
  const conflict = buildMpsWorkflow(source).rows.find(
    (row) => row.base === '甲' && row.code === 'A',
  );
  assert.equal(conflict.historyQuantity, null);
  assert.match(conflict.missing.historyQuantity.join(), /系数/);
});

test('产品净重按基地及计量单位换算吨数，冲突不退回旧系数，人工值优先', async () => {
  const { productWeightCandidate } = await import('../static/mps/source/unit-weights.js');
  const { resolveWeightPairs } = await import('../static/mps/source/plan-inputs.js');
  const raw = (extra = {}) => ({
    material_code: 'A',
    target_base: '四川',
    net_weight: '8.08000001',
    weight_unit: 'KG',
    measure_unit: '件',
    ...extra,
  });
  assert.equal(productWeightCandidate([raw()], '西南', 'A').tonsPerPiece, 0.00808000001);
  assert.equal(
    productWeightCandidate([raw({ net_weight: '8080', weight_unit: 'g' })], '西南', 'A')
      .tonsPerPiece,
    0.00808,
  );
  assert.equal(
    productWeightCandidate([raw({ net_weight: '1', weight_unit: '吨' })], '西南', 'A').tonsPerPiece,
    1,
  );
  for (const extra of [
    { net_weight: '0' },
    { net_weight: null },
    { weight_unit: 'LB' },
    { measure_unit: null },
  ])
    assert.equal(productWeightCandidate([raw(extra)], '西南', 'A').tonsPerPiece, null);
  assert.equal(
    productWeightCandidate([raw(), raw({ net_weight: '9' })], '西南', 'A').tonsPerPiece,
    null,
  );
  assert.equal(
    productWeightCandidate([raw(), raw({ measure_unit: '袋' })], '西南', 'A').tonsPerPiece,
    null,
  );
  assert.equal(productWeightCandidate([raw()], '郑州', 'A'), null);
  const pairs = [
    { base: '西南', code: 'A' },
    { base: '郑州', code: 'A' },
  ];
  const old = { rows: [{ material_code: 'A', channel_name: '经销商', ton_per_piece: 0.1 }] };
  const resolved = resolveWeightPairs([], pairs, old, [raw(), raw()]);
  assert.deepEqual(
    resolved.weights.map((row) => row.tonsPerPiece),
    [0.00808000001, 0.1],
  );
  const unknown = resolveWeightPairs([], [pairs[0]], old, [raw({ net_weight: null })]);
  assert.equal(unknown.weights.length, 0);
  assert.equal(unknown.issues[0].sourceTable, 'ai_db.agents_dim_product_list_mi');
  const manual = resolveWeightPairs([{ ...pairs[0], tonsPerPiece: 0.2 }], pairs, old, [
    raw({ net_weight: null }),
  ]);
  assert.deepEqual(
    manual.weights.map((row) => row.tonsPerPiece),
    [0.2, 0.1],
  );
  for (const tonsPerPiece of [undefined, null, '', '  ']) {
    const saved = resolveWeightPairs(
      [{ ...pairs[0], tonsPerPiece, channels: '经销商' }],
      pairs,
      old,
      [raw()],
    );
    assert.deepEqual(saved, resolved);
  }
  for (const tonsPerPiece of [0, '无效']) {
    const saved = resolveWeightPairs([{ ...pairs[0], tonsPerPiece }], pairs, old, [raw()]);
    assert.equal(saved.issues[0].sourceTable, '当前评估版本人工参数');
  }
});

test('产品净重在留有空白人工配置时仍进入实际排产和年度吨数报告', () => {
  const sample = workflowPerformanceInput(2);
  sample.draft.unitWeights = [{ base: '甲', code: '0', tonsPerPiece: null, channels: '经销商' }];
  sample.draft.productRaw = ['0', '1'].map((code) => ({
    material_code: code,
    target_base: '甲',
    net_weight: code === '0' ? '10' : '20',
    weight_unit: 'KG',
    measure_unit: '件',
  }));
  const result = buildMpsWorkflow(sample.draft, null, sample.shipment, {
    weights: null,
    annual: { rows: [{ month: sample.draft.month, base: '甲', code: '0', quantity: 100 }] },
  });
  const row = result.plan.rows.find((row) => row.code === '0' && row.month === sample.draft.month);
  assert.equal(row.demand, 50);
  assert.equal(row.demandTons, 0.5);
  assert.ok(Math.abs(row.mainPlan - 50) < 1e-8);
  assert.equal(
    result.plan.capacityReport.annualTotals.find(
      (row) => row.base === '全国' && row.month === sample.draft.month,
    ).demand.value,
    1,
  );
});

test('新版产品源缺目标基地或只有另一基地系数时，不能落回旧版默认系数一', () => {
  for (const base of ['', '甲']) {
    const source = draft();
    source.products.push({ ...source.products[0], 基地: '甲', 产品编码: 'OLD', 大类: '历史参考' });
    source.products[0]['基地'] = base;
    source.products[0]['老品编码'] = 'OLD';
    source.historyAnnual.periods[0].rows.push({ 基地: '甲', 产品编码: 'OLD', 数量: 100 });
    for (const target_base of ['', '乙']) {
      source.productRaw = [
        { material_code: 'A', replacement_material_code: 'OLD', target_base, replace_num: '2' },
      ];
      const result = buildMpsWorkflow(source);
      const row = result.rows.find((row) => row.base === '甲' && row.code === 'A');
      if (!base) {
        assert.equal(row, undefined);
        assert.ok(result.rows.some((item) => item.base === '甲' && item.code === 'OLD'));
        continue;
      }
      assert.equal(row.historyReferenceQuantity, 100);
      assert.equal(row.historyQuantity, null);
      assert.match(row.missing.historyQuantity.join(), /系数/);
    }
  }
});

test('缺基地历史不参与拆分，合法全国实绩和原始发货记录保留', () => {
  const { source, snapshot } = partialDemandFixture();
  source.historyAnnualRead = { status: 'ready' };
  source.historyAnnual.periods[0].rows.push(
    { 基地: '', 产品编码: 'B', 大类: '数仓点心', 数量: 50 },
    { 基地: '', 产品编码: 'B', 大类: '数仓点心', 数量: 0 },
    { 基地: '', 产品编码: 'A', 大类: '数仓点心', 数量: null },
    { 基地: '', 产品编码: 'A', 大类: '数仓面食', 数量: 20 },
  );
  for (const period of source.sourceChecks.periods) period.history.rows[0]['基地'] = '';
  const before = structuredClone(source);
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.deepEqual(source, before);
  assert.equal(result.categoryComputation.bases[0].actual, 300);
  assert.ok(
    result.rows
      .filter((row) => row.month === source.month)
      .every((row) => row.code === 'A' && row.demand !== null),
  );
  assert.equal(result.excludedShipments.length, 1);
  assert.equal(result.excludedShipments[0].code, 'B');
  assert.deepEqual(
    result.poolExceptions.other
      .filter((row) => row.source === 'history' && !row.base)
      .map((row) => row.quantity),
    [],
  );
  assert.equal(result.excludedSources.filter((row) => row.code === 'B').length, 0);
});

test('大型加工结果只投影有条数的上下文预览，计算结果和导出输入不变', () => {
  const context = {
    missing: Array.from({ length: 12000 }, (_, id) => ({ id, reason: '缺项'.repeat(500) })),
    constraints: {
      weights: Array.from({ length: 6000 }, () => ({ base: '甲', code: 'A', value: 1 })),
    },
  };
  const before = structuredClone(context);
  const preview = workflowContextPreview(context);
  assert.equal(preview.missingTotal, 12000);
  assert.equal(preview.constraints.weightsTotal, 6000);
  assert.equal(preview.missing.length, 10);
  assert.ok(JSON.stringify(preview).length < 100000);
  assert.deepEqual(context, before);
});

test('多层真实规模的约束预览在通道限额内保留条数与来源', () => {
  const context = {
    months: ['2026-11', '2026-12', '2027-01'],
    constraints: Array.from({ length: 50 }, (_, id) => ({
      id,
      source: '已读业务来源',
      rows: Array.from({ length: 100 }, (_, code) => ({
        code,
        missing: Array.from({ length: 20 }, (_, field) => ({
          field,
          reason: '待核来源'.repeat(50),
        })),
      })),
    })),
  };
  const before = structuredClone(context);
  const preview = workflowContextPreview(context);
  assert.ok(JSON.stringify(preview).length < 60000);
  assert.equal(preview.constraintsTotal, 50);
  assert.equal(preview.constraints[0].rowsTotal, 100);
  assert.equal(preview.constraints[0].rows[0].missingTotal, 20);
  assert.equal(preview.constraints[0].source, '已读业务来源');
  assert.deepEqual(context, before);
});

test('无关缓存财年与提报月份不改变当前参与范围', () => {
  const { source, snapshot } = partialDemandFixture();
  source.historyAnnualRead = { status: 'ready' };
  source.historyAnnual.periods.push({
    start: '2023-07-01',
    end: '2024-06-30',
    rows: [{ 基地: '', 产品编码: 'A', 数量: 50 }],
  });
  source.planRatesRead = { status: 'ready', month: source.month };
  source.planRates = [
    { 月份: '2026-10', 维度类型: '基地+产品', 基地: '', 产品编码: 'A', 当前维度计划量: 50 },
  ];
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.ok(!result.excludedShipments.some((row) => row.code === 'A'));
  assert.ok(
    result.rows.some(
      (row) => row.code === 'A' && row.month === source.month && row.demand !== null,
    ),
  );
});

test('缺基地的真实零事实不污染部分范围基数，原异常仍由来源校验', () => {
  const { source, snapshot } = partialDemandFixture();
  snapshot.rows.push({ base: '甲', code: 'B', category: '点心', fin: 10, shipped: 10, end: 0 });
  for (const period of source.sourceChecks.periods) {
    Object.assign(period.history.rows[1], { 基地: '', 数量: 0 });
    Object.assign(period.report.rows[1], { 基地: '', 计划数量: 0 });
  }
  const result = buildMpsWorkflow(source, null, snapshot).categoryComputation;
  assert.equal(result.bases[0].actual, 300);
  assert.equal(result.bases[0].plan, 375);
  assert.equal(result.shipmentScope.issues.length, 0);
  assert.equal(result.shipmentScope.excluded.length, 1);
  assert.ok(result.rows[0].quantity !== null);
});

test('只配置成型机时保留真实隧道，成型机不会成为替代隧道候选', () => {
  const source = draft();
  source.resources = [{ id: 'F', base: '甲', kind: 'forming', name: '成型机', dailyTons: 1 }];
  source.resourceAssignments = [
    { month: '2026-12', base: '甲', code: 'A', resourceId: 'F', share: 1 },
  ];
  const relations = {
    sources: {
      tunnels: [
        {
          belong_base: '甲',
          production_unit: '车间',
          tunnel_no: '1',
          standard_daily_output_ton: 5,
          standard_daily_output_pc: 50,
        },
      ],
      sku_capacity: [
        {
          belong_base: '甲',
          workshop: '车间',
          tunnel_no: '1',
          material_code: 'A',
          standard_daily_output_ton: 5,
          standard_daily_output_pc: 50,
        },
      ],
      transfers: [],
    },
  };
  const result = buildPlanSources(source, relations, null);
  assert.ok(result.resources.some((row) => row.id === 'F' && row.kind === 'forming'));
  assert.ok(result.resources.some((row) => row.kind === 'tunnel'));
  assert.ok(
    result.planCandidates.length > 0 &&
      result.planCandidates.every((row) => row.resourceId !== 'F'),
  );
  const input = buildMpsWorkflow(source, relations, null, {});
  assert.ok(input.resourceLoads.some((row) => row.resourceId === 'F'));
});

test('历史占比使用同基地的当前或替换编码，池外编码仅保留来源明细', () => {
  const { source, snapshot } = partialDemandFixture();
  source.products.push({ ...source.products[0], 产品编码: 'NEW', 产品名称: '新品', 老品编码: 'A' });
  source.report.push({ 月份: source.month, 基地: '甲', 产品编码: 'NEW', 月初数量: 50 });
  source.historyAnnual.periods[0].rows.push(
    { 基地: '', 产品编码: 'A', 大类: '数仓点心', 数量: 50 },
    { 基地: '甲', 产品编码: 'OUTSIDE', 大类: '点心', 数量: 999 },
    { 基地: '甲', 产品编码: 'OLD', 大类: '点心', 数量: 20 },
  );
  source.products.find((row) => row['产品编码'] === 'NEW')['老品编码'] = 'OLD';
  snapshot.rows[1] = { ...snapshot.rows[1], fin: 200, shipped: 200, end: 0, missingFields: [] };
  snapshot.rows.push({ base: '甲', code: 'NEW', category: '点心', fin: 50, shipped: 50, end: 0 });
  const before = structuredClone({ source, snapshot });
  const result = buildMpsWorkflow(source, null, snapshot);
  const currentRows = result.rows.filter((row) => row.month === source.month);
  assert.equal(result.excludedShipments.length, 0);
  assert.deepEqual(
    currentRows.map((row) => [row.code, row.historyQuantity, row.historyShare]),
    [
      ['A', 60, 0.6],
      ['B', 40, 0.4],
      ['NEW', 0, null],
    ],
  );
  assert.ok(currentRows.every((row) => row.demand !== null));
  assert.deepEqual(
    result.poolExceptions.history.map(({ code, quantity }) => [code, quantity]),
    [],
  );
  assert.equal(result.categoryComputation.bases[0].actual, 3300);
  assert.deepEqual({ source, snapshot }, before);
});

test('有效新品引用的历史源只供参考，不把已隔离的老品重新带回需求范围', () => {
  const { source, snapshot } = partialDemandFixture();
  source.products.push({ ...source.products[1], 产品编码: 'NEW', 产品名称: '新品', 老品编码: 'B' });
  source.report.push({ 月份: source.month, 基地: '乙', 产品编码: 'NEW', 月初数量: 50 });
  snapshot.rows.push({ base: '乙', code: 'NEW', category: '点心', fin: 50, shipped: 50, end: 0 });
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.ok(result.excludedShipments.some((row) => row.code === 'B'));
  assert.ok(!result.rows.some((row) => row.code === 'B'));
  assert.equal(result.rows.find((row) => row.code === 'NEW').historyQuantity, 40);
});

test('后月期初库存缺项追溯首月来源，不重复要求人工补后月库存', () => {
  const { draft: source, shipment, evaluation } = workflowPerformanceInput(1);
  shipment.rows[0].end = null;
  const result = buildMpsWorkflow(source, null, shipment, evaluation);
  const stocks = result.plan.reportIssues.filter((issue) => issue.kind === '缺期初库存');
  assert.equal(stocks.length, 3);
  const later = stocks.filter((issue) => issue.month !== source.month);
  assert.ok(
    later.every(
      (issue) => issue.rootMonth === source.month && issue.rootCause.includes('缺期初库存'),
    ),
  );
  assert.ok(later.every((issue) => issue.rootSourceTable.includes('agents_scm_stock_detail_d')));
  assert.ok(later.every((issue) => issue.action.includes('不另补后续月份期初库存')));
});

test('原始完整月分类与财年补0分别传入计算，来源失败状态不被补0覆盖', () => {
  const source = draft();
  source.products.push({ ...source.products[0], 基地: '甲', 产品编码: 'OLD', 大类: '历史参考' });
  source.products[0]['老品编码'] = 'OLD';
  source.historyAnnual.periods[0].rows = [
    { 基地: '甲', 产品编码: 'A', 数量: '' },
    { 基地: '甲', 产品编码: 'OLD', 数量: 30 },
    { 基地: '乙', 产品编码: 'B', 数量: 40 },
  ];
  const completedMonth = new Date();
  completedMonth.setUTCDate(1);
  const through =
    source.month < completedMonth.toISOString().slice(0, 7)
      ? source.month
      : completedMonth.toISOString().slice(0, 7);
  source.historyWindow = {
    periods: Array.from({ length: 24 }, (_, index) => {
      const date = new Date(`${through}-01T00:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() - index - 1);
      return { month: date.toISOString().slice(0, 7), rows: [], metadata: { partial: false } };
    }),
  };
  source.historyWindowRead = { status: 'ready', month: source.month };
  let row = buildMpsWorkflow(source).rows[0];
  assert.equal(row.historyQuantity, 30);
  assert.equal(row.historyAudit.classification, '疑似新品或重新上市');
  source.historyWindow.periods[0] = {
    month: source.historyWindow.periods[0].month,
    rows: [],
    error: '月历史拒权',
  };
  source.historyWindowRead.status = 'failed';
  row = buildMpsWorkflow(source).rows[0];
  assert.equal(row.historyQuantity, 30);
  assert.equal(row.historyAudit.classification, '来源异常或其他历史异常');
  assert.match(row.historyAudit.months[0].reasons.join('；'), /月历史拒权/);
  assert.equal(source.historyWindowRead.status, 'failed');
});

test('整轮历史读取失败不复用旧成功窗口作为分类依据', () => {
  const source = draft();
  source.historyWindow = {
    periods: [{ month: '2026-10', rows: [], metadata: { partial: false } }],
  };
  source.historyWindowRead = { status: 'failed', error: '窗口读取中断' };
  const audit = buildMpsWorkflow(source).rows[0].historyAudit;
  assert.equal(audit.months.find((month) => month.month === '2026-10').status, 'failed');
  assert.match(
    audit.months.find((month) => month.month === '2026-10').reasons.join('；'),
    /窗口读取中断/,
  );
});

test('设备报告复用物理隧道与标准日产吨数，来源未提供的独立产线不虚构', () => {
  const sample = workflowPerformanceInput(2);
  sample.draft.resources = [];
  sample.draft.resourceAssignments = [];
  sample.draft.productionDays = [{ base: '甲', month: '2026-12', days: 1 }];
  const tunnel = {
    belong_base: '甲',
    production_unit: '实际车间',
    tunnel_no: 'T1',
    tunnel_tonnage: 999,
    standard_daily_output_ton: 28,
  };
  sample.relations = {
    sources: {
      tunnels: [tunnel, { ...tunnel, series: '另一系列' }],
      sku_capacity: sample.draft.products.map((row) => ({
        belong_base: '甲',
        workshop: '实际车间',
        tunnel_no: 'T1',
        material_code: row.产品编码,
      })),
      transfers: [],
    },
  };
  const report = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  ).plan.capacityReport;
  const lines = report.lines.filter((row) => row.month === '2026-12');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].dailyTons, 28);
  assert.equal(lines[0].capacity, 28);
  assert.equal(lines[0].workshop, '实际车间');
  assert.equal(lines[0].tunnel, 'T1');
  assert.deepEqual(lines[0].productionLines, []);
  assert.ok(
    report.hierarchyIssues.some(
      (row) =>
        row.reason.includes('来源未提供独立产线') && row.sourceTable.includes('tunnel_capacity'),
    ),
  );
  assert.ok(
    report.productDetails
      .filter((row) => row.month === '2026-12')
      .every((row) => row.resourceIds.length === 1),
  );
});

test('历史手填调拨保留在版本中但不进入后续既有库存变动，数仓结存继续承接', () => {
  const source = draft();
  source.shipment = {
    transferPlans: [{ month: '2026-12', base: '甲', code: 'A', inbound: 999, outbound: 10 }],
  };
  const snapshot = {
    draftId: source.id,
    month: source.month,
    shipmentMonth: '2026-11',
    source: 'ai_db.agents_scm_stock_detail_d',
    sourceKind: 'business',
    status: 'ok',
    rows: [{ base: '甲', code: 'A', end: 56, rawEnd: 56 }],
  };
  const row = buildMpsWorkflow(source, null, snapshot).rows.find(
    (row) => row.base === '甲' && row.code === 'A',
  );
  assert.equal(row.openingInventory, 56);
  assert.equal(row.existingTransferIn, null);
  assert.equal(row.existingTransferOut, null);
  assert.equal(source.shipment.transferPlans[0].inbound, 999);
});

test('评估接入已确认的月初及库存变动，保留预计结存和逐字段人工值', () => {
  const source = draft();
  source.shipment = { cutoff: '2026-12-19', calculationCutoff: '2026-11-30' };
  source.inventoryMovements = [
    {
      month: source.month,
      base: '乙',
      code: 'B',
      productionInbound: null,
      inTransitInbound: 0,
      transferIn: 0,
      transferOut: null,
      source: '人工确认',
    },
  ];
  const snapshot = {
    draftId: source.id,
    month: source.month,
    shipmentMonth: '2026-11',
    cutoff: '2026-11-30',
    sourceKind: 'business',
    status: 'partial',
    rows: [{ base: '甲', code: 'A', end: 12, fin: 5, shipped: 5 }],
  };
  const evaluation = {
    inventory: {
      monthly: {
        rows: [
          {
            month: source.month,
            base: '甲',
            code: 'A',
            opening: 44,
            sourceDate: '2026-12-19',
            productionInbound: 8,
            transferIn: 9,
            transferOut: 10,
          },
          {
            month: source.month,
            base: '乙',
            code: 'B',
            opening: 21,
            sourceDate: '2026-12-19',
            productionInbound: 0,
            transferIn: 7,
            transferOut: 3,
          },
        ],
      },
      physical: { cutoff: '2026-11-30', rows: [{ base: '乙', code: 'B', opening: 18 }] },
    },
  };
  const result = buildMpsWorkflow(source, null, snapshot, evaluation);
  const a = result.plan.rows.find((row) => row.month === source.month && row.code === 'A');
  const b = result.plan.rows.find((row) => row.month === source.month && row.code === 'B');
  assert.equal(a.openingInventory, 12);
  assert.equal(a.existingInTransitInbound, 0);
  assert.equal(b.openingInventory, 21);
  assert.equal(b.existingProductionInbound, 0);
  assert.equal(b.existingInTransitInbound, 0);
  assert.equal(b.existingTransferIn, 0);
  assert.equal(b.existingTransferOut, 3);
  assert.match(b.openingInventorySource, /begin_stock/);
  evaluation.inventory.monthly.rows.pop();
  const physical = buildMpsWorkflow(source, null, snapshot, evaluation).plan.rows.find(
    (row) => row.month === source.month && row.code === 'B',
  );
  assert.equal(physical.openingInventory, 18);
  assert.match(physical.openingInventorySource, /live_qty/);
  assert.equal(
    buildMpsWorkflow(source, null, { ...snapshot, cutoff: '2026-11-29' }, evaluation).rows[1]
      .openingInventory,
    null,
  );
});

test('已确认的在途和已入库调入独立接入，缺值按零，重复或读取失败待确认', () => {
  const source = draft();
  const row = { month: source.month, base: '甲', code: 'A' };
  const monthly = { ...row, productionInbound: 4, transferIn: 0, transferOut: 0 };
  const inTransit = { ...row, quantity: 12, sourceOrders: 1 };
  const evaluation = {
    inventory: { monthly: { rows: [monthly] }, transit: { rows: [inTransit] } },
  };
  const solve = () => buildMpsWorkflow(source, null, null, evaluation).plan.rows;
  const actual = () => solve().find((item) => item.month === row.month && item.code === row.code);
  assert.equal(actual().existingInTransitInbound, 12);
  assert.match(actual().inventoryMovementSource, /TMS/);
  for (const received of [2, null]) {
    monthly.transferIn = received;
    assert.equal(actual().existingInTransitInbound, 12);
    assert.equal(actual().existingTransferIn, received ?? 0);
  }
  monthly.transferIn = 0;
  evaluation.inventory.transit.rows = [inTransit, inTransit];
  assert.equal(actual().existingInTransitInbound, null);
  evaluation.inventory.transit = { rows: [], error: '在途来源不可用' };
  assert.equal(actual().existingInTransitInbound, null);
  evaluation.inventory.transit = { rows: [inTransit] };
  source.inventoryMovements = [{ ...row, transferIn: 8 }];
  assert.equal(actual().existingInTransitInbound, 12);
  source.inventoryMovements = [{ ...row, transferIn: 0, inTransitInbound: 0, source: '人工确认' }];
  assert.equal(actual().existingInTransitInbound, 0);
  assert.equal(
    solve().find((item) => item.month === row.month && item.code === 'B').existingInTransitInbound,
    0,
  );
});

test('未开始的12月承接11月预计结存，四项既有变动为零并可按真实约束排产', () => {
  const fixture = workflowPerformanceInput(2);
  const { draft: source, shipment } = fixture;
  shipment.rows[0].end = 10;
  shipment.rows[1].end = null;
  source.inventoryMovements[0].productionInbound = 500;
  const result = buildMpsWorkflow(source, null, shipment, {
    inventory: { cutoff: '2026-11-26', monthly: null, transit: null },
  }).plan;
  const firstMonth = result.rows.filter((row) => row.month === source.month);
  const [complete, missing] = firstMonth;
  assert.equal(complete.openingInventory, 10);
  assert.deepEqual(
    [
      complete.existingProductionInbound,
      complete.existingInTransitInbound,
      complete.existingTransferIn,
      complete.existingTransferOut,
    ],
    [0, 0, 0, 0],
  );
  assert.deepEqual(complete.planMissing, []);
  assert.ok(complete.mainPlan > 0);
  assert.ok(
    result.resourceSchedules.some((row) => row.month === source.month && row.scheduledTons > 0),
  );
  assert.equal(missing.openingInventory, null);
  assert.ok(missing.planMissing.includes('缺前月实际结存'));
  assert.equal(source.inventoryMovements[0].productionInbound, 500);
});

test('既有库存确认使用实际来源，缺项单列且未来月份无需确认', () => {
  const { draft: source, shipment } = workflowPerformanceInput(2);
  const evaluation = {
    inventory: {
      cutoff: '2026-12-03',
      monthly: {
        rows: [
          {
            month: '2026-12',
            base: '甲',
            code: '0',
            productionInbound: 4,
            transferIn: 0,
            transferOut: 2,
            sourceDate: '2026-12-03',
          },
        ],
      },
      transit: {
        rows: [{ month: '2026-12', base: '甲', code: '0', quantity: 8, sourceOrders: 1 }],
      },
    },
  };
  source.inventoryMovements = [
    { month: '2027-01', base: '甲', code: '0', productionInbound: 900, source: '旧人工值' },
  ];
  const result = buildMpsWorkflow(source, null, shipment, evaluation);
  const started = result.inventoryMovements.find(
    (row) => row.month === '2026-12' && row.code === '0',
  );
  assert.deepEqual(
    [started.productionInbound, started.inTransitInbound, started.transferIn, started.transferOut],
    [4, 8, 0, 2],
  );
  assert.deepEqual(started.missingFields, []);
  const missing = result.inventoryMovements.find(
    (row) => row.month === '2026-12' && row.code === '1',
  );
  assert.equal(missing.productionInbound, 0);
  assert.deepEqual(missing.missingFields, [
    'productionInbound',
    'inTransitInbound',
    'transferIn',
    'transferOut',
  ]);
  const future = result.inventoryMovements.find(
    (row) => row.month === '2027-01' && row.code === '0',
  );
  assert.equal(future.productionInbound, 0);
  assert.deepEqual(future.missingFields, []);
  assert.equal(future.future, true);
  assert.equal(source.inventoryMovements[0].productionInbound, 900);
  const diagnostics = result.plan.reportIssues.filter((row) => row.kind === '既有库存来源待确认');
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].blocking, false);
  assert.equal(diagnostics[0].code, '1');
});

test('有效库存版本回退正常参与目标库存，不产生缺项', () => {
  const { draft: source, shipment, evaluation } = workflowPerformanceInput(2);
  source.inventoryTargetsRead = {
    status: 'ready',
    metadata: { start_month: '2026-12', businessDate: '2026-12-03' },
  };
  source.inventoryTargets = ['0', '1'].map((code) => ({
    month: '2026-12',
    base: '甲',
    code,
    version: '月初',
    finalTurnoverDays: 10,
    sourceRows: 1,
  }));
  const result = buildMpsWorkflow(source, null, shipment, evaluation);
  const first = result.rows.find((row) => row.month === '2026-12' && row.code === '0');
  assert.equal(first.turnoverPolicy.sourceVersion, '月初');
  assert.ok(first.turnoverPolicy.fallbackReason);
  assert.deepEqual(first.turnoverPolicy.missing, []);
  assert.deepEqual(first.missing.targetInventory, []);
  assert.equal(first.safetyDays, 10);
  assert.equal(first.targetInventory, 500 / 31);
});

test('闭月仅有部分实绩时，已有实际发货小计进入环比计算，缺全部实绩仍待补', () => {
  const { source, snapshot } = partialDemandFixture();
  snapshot.rows[0].fin = 999;
  snapshot.rows[0].shipped = 50;
  const result = buildMpsWorkflow(source, null, snapshot);
  assert.equal(result.categoryComputation.rows[0].shipment, 50);
  assert.equal(result.categoryComputation.rows[0].momMethod, 50);
  assert.equal(result.categoryComparisons[0].shipment.quantity, 50);
  snapshot.rows[0].shipped = null;
  assert.equal(buildMpsWorkflow(source, null, snapshot).categoryComputation.rows[0].shipment, null);
});

test('同步需求预览复用关系读取进度与展示来源更新，真实读取状态仍立即更新结果', () => {
  const source = draft();
  const preview = createMpsWorkflowPreview();
  const relations = {
    month: source.month,
    sources: { sku_capacity: [], transfers: [] },
    busy: false,
  };
  const first = preview(source, relations, null);
  assert.deepEqual(first, buildMpsWorkflow(source, relations, null));
  const displayed = {
    ...source,
    annualRead: { status: 'loading' },
    history: [],
    reportAmounts: {},
    productPrices: { status: 'ready', rows: [] },
  };
  assert.strictEqual(preview(displayed, { ...relations, busy: true }, null), first);
  const loading = { ...displayed, inventoryTargetsRead: { status: 'loading' } };
  const pending = preview(loading, relations, null);
  assert.notStrictEqual(pending, first);
  assert.deepEqual(pending, buildMpsWorkflow(loading, relations, null));
  const refreshed = {
    ...relations,
    sources: {
      ...relations.sources,
      sku_capacity: [{ belong_base: '甲', material_code: 'A', standard_daily_output_pc: 0 }],
    },
  };
  assert.notStrictEqual(preview(loading, refreshed, null), pending);
  const failed = { ...loading, historyAnnualRead: { status: 'failed', error: '年度发货失败' } };
  assert.deepEqual(preview(failed, refreshed, null), buildMpsWorkflow(failed, refreshed, null));
});

test('同步需求预览隔离工作流身份及读取撤销，保留空值与真实零值', () => {
  const source = draft();
  const preview = createMpsWorkflowPreview();
  const first = preview(source, null, null, undefined, 'scope-1');
  const switched = preview(source, null, null, undefined, 'scope-2');
  assert.notStrictEqual(switched, first);
  assert.deepEqual(switched, first);
  for (const patch of [
    { reportRead: { status: 'loading' } },
    { sourceChecksRead: { status: 'failed', error: '读取失败' } },
    { historicalIndicatorsRead: { status: 'loading' } },
    { festivalHistoryRead: { status: 'loading' } },
    { inventoryTargetsRead: { status: 'failed', error: '库存目标失败' } },
    { report: source.report.map((row) => ({ ...row, 月初数量: 0 })) },
    { report: source.report.map((row) => ({ ...row, 月初数量: null })) },
  ]) {
    const changed = { ...source, ...patch };
    const result = preview(changed, null, null, undefined, 'scope-2');
    assert.notStrictEqual(result, switched);
    assert.deepEqual(result, buildMpsWorkflow(changed, null, null));
  }
});

test('同步预览关系来源的空读取和无关关系不重算，能力与下市来源更新立即生效', () => {
  const source = draft();
  const preview = createMpsWorkflowPreview();
  const first = preview(source, { month: source.month }, null);
  const empty = { month: source.month, sources: { sku_capacity: [], transfers: [], tunnels: [] } };
  assert.strictEqual(preview(source, empty, null), first);
  assert.strictEqual(
    preview(source, { ...empty, sources: { ...empty.sources, tunnels: [{}] } }, null),
    first,
  );
  const changed = {
    ...empty,
    sources: {
      ...empty.sources,
      transfers: [
        { stat_period: '2026-12', target_base: '甲', material_code: 'A', transfer_tag: '下市品' },
      ],
    },
  };
  const updated = preview(source, changed, null);
  assert.notStrictEqual(updated, first);
  assert.deepEqual(updated, buildMpsWorkflow(source, changed, null));
});

test('按编码核对系列后归入当前物料组，不重复投放父级权重，冲突不覆盖直接匹配', () => {
  const source = draft();
  source.products[0].物料组 = 'G1';
  source.products[1].物料组 = 'G2';
  const rates = [
    { 维度类型: '大类+物料组', 大类: '点心', 物料组名称: '系列', 历史占比: 1 },
    { 维度类型: '物料组+产品', 产品编码: 'A', 物料组名称: '系列', 历史占比: 0.6 },
    { 维度类型: '物料组+产品', 产品编码: 'B', 物料组名称: '系列', 历史占比: 0.4 },
    { 维度类型: '基地+产品', 产品编码: 'A', 基地: '甲', 历史占比: 1 },
    { 维度类型: '基地+产品', 产品编码: 'B', 基地: '乙', 历史占比: 1 },
  ].map((row) => ({ ...row, 月份: source.month }));
  source.historyAnnual.periods[0].rates = rates;
  const run = () => buildMpsWorkflow(source).rows.filter((row) => row.month === source.month);
  const rows = run();
  assert.deepEqual(
    rows.map((row) => row.rawHistoryLayers.groupShare),
    [0.6, 0.4],
  );
  assert.deepEqual(
    rows.map((row) => Math.round(row.demand)),
    [54, 66],
  );
  rates.push({ ...rates[0], 大类: '其他' });
  assert.deepEqual(
    run().map((row) => row.rawHistoryLayers.groupShare),
    [null, null],
  );
  rates.pop();
  rates.push({ ...rates[0], 物料组名称: 'G1', 历史占比: 0.2 });
  assert.equal(run()[0].rawHistoryLayers.groupShare, 0.2);
});

test('财年占比的系列、SKU、月份缺失或错位时保留可用提报，禁止按名称误分', () => {
  const source = draft();
  const rates = [
    { 维度类型: '大类+物料组', 大类: '点心', 物料组名称: '系列', 历史占比: 1 },
    { 维度类型: '物料组+产品', 产品编码: 'A', 物料组名称: '系列', 历史占比: 0.8 },
    { 维度类型: '物料组+产品', 产品编码: 'B', 物料组名称: '系列', 历史占比: 0.2 },
  ].map((row) => ({ ...row, 月份: source.month }));
  source.historyAnnual.periods[0].rates = rates;
  const run = () => buildMpsWorkflow(source).rows.filter((row) => row.month === source.month);
  assert.deepEqual(
    run().map((row) => row.rawHistoryLayers.skuShare),
    [0.8, 0.2],
  );
  rates[2].月份 = '2026-11';
  rates[1].物料组名称 = '其他系列';
  assert.deepEqual(
    run().map((row) => row.rawHistoryLayers.skuShare),
    [null, null],
  );
  assert.deepEqual(
    run().map((row) => row.demand),
    [36, 84],
  );
});

test('计划占比表缺行与有量纠偏分开核对，不改变正常商品分配或使用未确认的来源', () => {
  const source = draft();
  source.reportSource = 'business';
  source.planRatesRead = { status: 'ready', month: source.month };
  source.planRates = [
    { 月份: source.month, 维度类型: '基地+产品', 基地: '甲', 产品编码: 'A', 当前维度计划量: 30 },
  ];
  source.historyAnnual.periods[0].rates = [];
  const result = buildMpsWorkflow(source);
  const rows = result.rows.filter((row) => row.month === source.month);
  assert.deepEqual(
    rows.map((row) => row.demand),
    [120, 0],
  );
  assert.equal(rows[0].reportRateIssue, undefined);
  assert.match(rows[1].reportRateIssue, /纠偏提报有量/);
  assert.ok(result.missing.some((message) => message.includes('计划占比表缺行')));
  source.report[1].纠偏数量 = 0;
  const zero = buildMpsWorkflow(source).rows.filter((row) => row.month === source.month);
  assert.equal(zero[1].reportRateIssue, undefined);
  assert.deepEqual(
    zero.map((row) => row.demand),
    [120, 0],
  );
});

test('跨年仅在缺产线时使用同版12月有效预估，不覆盖实际期末或库存异常', () => {
  const { draft, shipment, evaluation } = workflowPerformanceInput(1);
  draft.id = shipment.draftId = 'dec-v2';
  draft.shipment = { cutoff: '2026-12-15', calculationCutoff: '2026-11-30' };
  shipment.cutoff = draft.shipment.calculationCutoff;
  draft.resources = [];
  draft.resourceAssignments = [];
  const balance = {
    base: '甲',
    code: '0',
    month: draft.month,
    rawOpen: 50,
    open: 50,
    inbound: 0,
    remaining: 0,
    transferIn: 0,
    transferOut: 0,
    fin: 35,
    end: 15,
    rawEnd: 15,
  };
  const snapshot = {
    draftId: draft.id,
    month: draft.month,
    shipmentMonth: draft.month,
    cutoff: draft.shipment.cutoff,
    status: 'ok',
    sourceKind: 'business',
    rows: [balance],
  };
  const solve = (closingSnapshot) =>
    buildMpsWorkflow(draft, null, shipment, { ...evaluation, closingSnapshot }).plan;
  const missing = solve();
  assert.equal(missing.rows[1].openingInventory, null);
  assert.ok(
    missing.reportIssues.some((row) => row.month === '2027-01' && row.kind === '缺期初库存'),
  );
  const plan = solve(snapshot);
  assert.equal(plan.rows[0].closingInventory, null);
  assert.ok(plan.rows[0].planMissing.includes('无有效产线承接关系或生产日历'));
  assert.equal(plan.rows[1].openingInventory, 15);
  assert.match(plan.rows[1].openingInventorySource, /第二步 2026-12 预计月末结存/);
  assert.equal(plan.rows[1].requiredProduction, 85);
  assert.equal(plan.rows[2].openingInventory, null);
  assert.ok(!plan.reportIssues.some((row) => row.month === '2027-01' && row.kind === '缺期初库存'));
  for (const change of [
    { draftId: 'dec-v1' },
    { month: '2027-01' },
    { shipmentMonth: '2026-11' },
    { status: 'failed' },
    { sourceKind: 'demo' },
    { cutoff: '2026-12-16' },
    { rows: [balance, balance] },
    ...[
      { base: '乙' },
      { code: '1' },
      { rawOpen: null },
      { month: '2026-11' },
      { sourceDays: 0, shipmentMissingAsZero: true },
      { sourceDateIssue: '重复日期' },
      { rawEnd: -1, end: 0 },
      { end: null },
      { remaining: null },
      { inventoryIssues: [{}] },
      { transferIssues: [{}] },
    ].map((fields) => ({ rows: [{ ...balance, ...fields }] })),
  ]) {
    assert.equal(
      solve({ ...snapshot, ...change }).rows[1].openingInventory,
      null,
      JSON.stringify(change),
    );
  }
  const zero = { ...balance, fin: 50, end: 0, rawEnd: 0 };
  assert.equal(solve({ ...snapshot, rows: [zero] }).rows[1].openingInventory, 0);
  shipment.rows[0].end = 100;
  assert.equal(solve(snapshot).rows[1].openingInventory, 0);
  shipment.rows[0].end = 170;
  assert.equal(solve(snapshot).rows[1].openingInventory, 70);
  shipment.rows[0].end = -5;
  assert.equal(solve(snapshot).rows[1].openingInventory, null);
});

test('展示状态变化复用已过滤的提报，跨来源排除和新提报仍立即生效', () => {
  let cursor = 0;
  const hooks = [];
  const react = {
    useMemo(make, deps) {
      const index = cursor++;
      if (!hooks[index] || deps.some((v, i) => !Object.is(v, hooks[index].deps[i])))
        hooks[index] = { deps, value: make() };
      return hooks[index].value;
    },
  };
  const render = (entry) => {
    cursor = 0;
    return useScopedDraft(react, entry);
  };
  const base = {
    id: 'A',
    month: '2026-12',
    report: [{ 产品编码: 'a' }, { 产品编码: 'b' }],
    productsRead: { metadata: { excludedCodes: ['a'] } },
  };
  const before = render(base);
  assert.deepEqual(before.report, [{ 产品编码: 'b' }]);
  const display = render({ ...base, reportAmounts: {} });
  assert.equal(display.report, before.report);
  assert.equal(display.excludedCodes, before.excludedCodes);
  assert.deepEqual(render({ ...base, forecast: [{ 产品编码: 'b', 大类: '粽子' }] }).report, []);
  assert.deepEqual(render({ ...base, report: [{ 产品编码: 'c' }] }).report, [{ 产品编码: 'c' }]);
  assert.equal(render({ ...base, productsRead: undefined }).report, base.report);
});

test('历史窗口共用月份只用首个完整来源计算，导出保留不同源值并消除重复行', () => {
  const { source } = partialDemandFixture();
  const first = source.historicalIndicators.periods[0].rows[0];
  const partial = { ...first, 月发货数量: 51 };
  const original = categorySourceInputs(source);
  source.historicalIndicators.periods.unshift({
    metadata: { partial: true },
    rows: [partial, { ...partial }],
  });
  const input = categorySourceInputs(source);
  assert.deepEqual(input.history, original.history);
  assert.deepEqual(input.annual, original.annual);
  assert.deepEqual(input.issues, original.issues);
  const read = input.readSourceRows();
  assert.equal(read.length, original.readSourceRows().length + 1);
  assert.deepEqual(
    read
      .filter((row) => row.来源 === '历史发货' && row.月份 === first.月份 && row.产品编码 === 'A')
      .map((row) => row.原始来源数量),
    [51, 100],
  );
  assert.deepEqual(input.readSourceRows(), read);
});

test('第四步仅取最新系列前缀，OEM和ODM重叠、另有自产的OEM系列都不自动转单', () => {
  const data = workflowPerformanceInput(6);
  data.draft.resources = [];
  data.draft.resourceAssignments = [];
  const capacities = [
    { belong_base: '甲', workshop: '代工车间', tunnel_no: '1', material_code: '1' },
    { belong_base: 'ODM', workshop: 'ODM代工', tunnel_no: 'ODM', material_code: '2' },
    { belong_base: '濮阳', workshop: '代工车间', tunnel_no: '1', material_code: '5' },
  ];
  const transfers = ['自产+OEM汤圆', 'OEM烧麦（自产）', 'OEM虾滑', 'OEM小饺', '普通', '普通'].map(
    (series, i) => ({
      stat_period: '2026-12-30',
      material_code: String(i),
      series,
      target_base: '甲',
      transfer_tag: i === 2 ? 'ODM代工品' : '自产品',
    }),
  );
  transfers.push(
    { ...transfers[4], stat_period: '2026-11-30', series: '自产+OEM旧标识' },
    { ...transfers[0], target_base: '乙' },
  );
  const relations = { sources: { sku_capacity: capacities, transfers, tunnels: [] } };
  const sources = buildPlanSources(data.draft, relations);
  assert.deepEqual(
    sources.oemSources.map((row) => [row.code, row.kind]),
    [
      ['0', 'dual'],
      ['1', 'pending'],
      ['2', 'pending'],
      ['3', 'oem'],
    ],
  );
  assert.equal(sources.metadata.oemSourcePeriod, '2026-12-30');
  const { plan } = buildMpsWorkflow(data.draft, relations, data.shipment, data.evaluation);
  const rows = plan.rows.filter((r) => r.month === data.draft.month);
  assert.equal(rows.find((r) => r.code === '0').oemRequest, null);
  assert.match(rows.find((r) => r.code === '2').oemReason, /重叠/);
  assert.ok(!plan.odmArrivals.some((r) => r.code === '2'));
  const later = plan.rows.find((r) => r.code === '3' && r.month === '2027-01');
  assert.equal(later.oemRequest, null);
  assert.match(later.oemReason, /不跨月/);
  const only = rows.find((r) => r.code === '3');
  assert.ok(only.oemRequest > 0);
  assert.equal(only.oemRequest, only.unfulfilled);
  assert.equal(only.mainPlan, 0);
  assert.equal(only.odmArrival, 0);
  const own = plan.capacityReport.productDetails.find((r) => r.code === '3');
  assert.equal(own.oemDemand, only.demand);
  assert.equal(own.demand, 0);
});
