import { poolSubmissionRows } from '../static/mps/source/pool-exception-view.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';
import { delistedInput } from './helpers/mps-delisted.mjs';

const compiled = await build({
  entryPoints: ['static/mps/source/workflow-inputs.js'],
  plugins: [await mpsComputePlugin(process.env.MPS_MANAGE_SOURCE)],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'esm',
});
const { buildMpsWorkflow } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

test('下市来源日均只保留核对，未来调拨和库存继续入账', () => {
  const sample = delistedInput();
  const result = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  );
  for (const rows of [result.rows, result.plan.rows]) {
    const retired = rows.filter((row) => row.code === '0');
    assert.deepEqual(
      retired.map((row) => row.demand),
      [0, 0, 0],
    );
    assert.deepEqual(
      retired.map((row) => row.expectedShipment),
      [0, 0, 0],
    );
    assert.deepEqual(
      retired.map((row) => row.projectedClosing),
      [100, 95, 95],
    );
    assert.ok(rows.filter((row) => row.code === '1').every((row) => row.demand === 100));
  }
  assert.ok(
    result.plan.reportIssues.some(
      (issue) => issue.kind === '下市品停止自动补货' && /原系统拆分需求/.test(issue.reason),
    ),
  );
});

test('下市人工正需求试算按0，原修正与历史保留', () => {
  const sample = delistedInput();
  sample.draft.adjustments = {
    quantities: [
      {
        kind: 'base-sku',
        month: '2026-12',
        category: '点心',
        group: '包点',
        code: '0',
        base: '甲',
        quantity: 120,
        reason: '促销活动',
        at: '2026-11-17T08:00:00Z',
        systemValue: 50,
      },
      {
        kind: 'base-sku',
        month: '2027-01',
        category: '点心',
        group: '包点',
        code: '0',
        base: '甲',
        quantity: 20,
        reason: '人工确认',
        at: '2026-11-17T08:01:00Z',
        systemValue: 50,
      },
    ],
    history: [{ quantity: 110, reason: '历史修正' }],
  };
  const original = structuredClone(sample.draft.adjustments);
  const result = buildMpsWorkflow(
    sample.draft,
    sample.relations,
    sample.shipment,
    sample.evaluation,
  );
  const rows = result.plan.rows.filter((row) => row.code === '0');
  assert.deepEqual(
    rows.map((row) => row.demand),
    [0, 0, 0],
  );
  assert.deepEqual(
    rows.map((row) => row.automaticDemandStopped),
    [true, true, true],
  );
  assert.ok(rows.every((row) => row.mainPlan === 0));
  assert.ok(
    result.plan.reportIssues.some(
      (issue) =>
        issue.kind === '下市品人工修正按0' &&
        issue.rawValue === 120 &&
        issue.calculationValue === 0,
    ),
  );
  assert.deepEqual(sample.draft.adjustments, original);
});

test('日均真实零与缺失补零报告可区分，原始来源失败原因不改写成成功', () => {
  const sample = delistedInput();
  sample.shipment.rows[0].average = null;
  let result = buildMpsWorkflow(sample.draft, sample.relations, sample.shipment, sample.evaluation);
  const missing = result.delistedIssues.filter((issue) => issue.kind === '下市品日均缺失');
  assert.equal(missing.length, 2);
  assert.ok(
    missing.every(
      (issue) =>
        issue.rawValue === null &&
        issue.calculationValue === 0 &&
        /avg_30d_send/.test(issue.reason),
    ),
  );
  sample.shipment.rows[0].average = 0;
  result = buildMpsWorkflow(sample.draft, sample.relations, sample.shipment, sample.evaluation);
  assert.ok(result.delistedIssues.every((issue) => issue.kind !== '下市品日均缺失'));
  sample.shipment.status = 'failed';
  sample.shipment.error = '库存来源访问失败';
  result = buildMpsWorkflow(sample.draft, sample.relations, sample.shipment, sample.evaluation);
  assert.ok(
    result.delistedIssues.some(
      (issue) => issue.kind === '下市品日均缺失' && /failed.*访问失败/.test(issue.reason),
    ),
  );
  assert.equal(sample.shipment.status, 'failed');
});

test('评估时仅使用各月既有变动，缺变动按零且前月不重复入账', () => {
  const sample = delistedInput();
  sample.shipment.rows[0].average = null;
  sample.draft.inventoryMovements = ['2026-11', '2026-12', '2027-01', '2027-02'].map((month) => ({
    month,
    base: '甲',
    code: '0',
    productionInbound: month === '2026-12' ? 20 : 0,
    inTransitInbound: month === '2027-01' ? 5 : 0,
    transferIn: 0,
    transferOut: 0,
    source: '已有计划核对',
    reason: '人工确认',
    at: '2026-11-17T08:00:00.000Z',
  }));
  let result = buildMpsWorkflow(sample.draft, sample.relations, sample.shipment, sample.evaluation);
  assert.deepEqual(
    result.rows.filter((row) => row.code === '0').map((row) => row.projectedClosing),
    [120, 125, 125],
  );
  sample.draft.inventoryMovements = sample.draft.inventoryMovements.filter(
    (row) => row.month !== '2027-01',
  );
  result = buildMpsWorkflow(sample.draft, sample.relations, sample.shipment, sample.evaluation);
  assert.deepEqual(
    result.rows.filter((row) => row.code === '0').map((row) => row.projectedClosing),
    [120, 120, 120],
  );
});

const pendingDelisting = '预下市(处理库存)';

function evaluateTags(catalog, transfers) {
  const { draft, relations, shipment, evaluation } = delistedInput();
  const [sku, regular] = relations.sources.transfers;
  draft.productRaw = catalog.map((transfer_tag) => ({
    ...sku,
    stat_period: '2026-12-15',
    target_base: '甲基地',
    transfer_tag,
  }));
  relations.sources.transfers = [
    regular,
    ...transfers.map((transfer_tag) => ({ ...sku, transfer_tag })),
    { ...sku, stat_period: '2026-10', transfer_tag: '调拨品' },
  ];
  const original = structuredClone([draft.productRaw, relations.sources.transfers]);
  const result = buildMpsWorkflow(draft, relations, shipment, evaluation);
  assert.deepEqual([draft.productRaw, relations.sources.transfers], original);
  return result;
}

test('仅产品清单标注预下市时按下市品试算，保留调拨变动和实际来源', () => {
  const result = evaluateTags([pendingDelisting], []);
  assert.deepEqual(result, evaluateTags(['下市品'], []));
  assert.deepEqual(result, evaluateTags([' 预下市(处理库存) '], []));
  const reference = evaluateTags([], ['下市品']);
  for (const rows of [result.rows, result.plan.rows]) {
    const retired = rows.filter((row) => row.code === '0');
    assert.deepEqual(
      retired.map((row) => row.demand),
      [0, 0, 0],
    );
    assert.deepEqual(
      retired.map((row) => row.expectedShipment),
      [0, 0, 0],
    );
    assert.deepEqual(
      retired.map((row) => row.projectedClosing),
      [100, 95, 95],
    );
    assert.ok(rows.filter((row) => row.code === '1').every((row) => row.demand === 100));
  }
  assert.ok(result.plan.rows.filter((row) => row.code === '0').every((row) => row.mainPlan === 0));
  assert.deepEqual(result.plan.allocations, reference.plan.allocations);
  for (const issues of [result.delistedIssues, result.plan.reportIssues]) {
    const stopped = issues.find((issue) => issue.kind === '下市品停止自动补货');
    assert.match(stopped.sourceTable, /agents_dim_product_list_mi/);
  }
});

test('最新调拨关系中下市同义标签合并，常规和调拨标签不被产品清单覆盖', () => {
  const reference = evaluateTags([], ['下市品']);
  for (const tags of [[pendingDelisting], ['下市品', pendingDelisting]]) {
    const result = evaluateTags([], tags);
    assert.deepEqual(result.rows, reference.rows);
    assert.deepEqual(result.delistedIssues, reference.delistedIssues);
    assert.equal(result.plan.rows.find((row) => row.code === '0').supplyTags, tags.join('、'));
  }
  assert.ok(evaluateTags(['常规'], [pendingDelisting]).rows.some((row) => row.delisted));
  assert.ok(evaluateTags([pendingDelisting], [' ']).rows.some((row) => row.delisted));
  for (const tag of ['自产品', '调拨品', 'ODM代工品']) {
    const result = evaluateTags([pendingDelisting], [tag]);
    assert.deepEqual(result.plan.rows, evaluateTags(['常规'], [tag]).plan.rows);
    assert.ok(result.rows.every((row) => !row.delisted));
  }
  assert.ok(
    evaluateTags([pendingDelisting], ['调拨品', pendingDelisting]).rows.every(
      (row) => !row.delisted,
    ),
  );
  assert.ok(evaluateTags(['常规', pendingDelisting], []).rows.every((row) => !row.delisted));
  assert.ok(evaluateTags(['预下市'], []).rows.every((row) => !row.delisted));
});

test('池外提报剔除两种来源的预下市，保留其他基地同编码和调拨品', () => {
  const product = { target_base: '甲', material_code: 'A', transfer_tag: pendingDelisting };
  const transfers = [{ ...product, stat_period: '2026-12', material_code: 'B' }];
  const report = [
    ['甲', 'A'],
    ['乙', 'A'],
    ['甲', 'B'],
    ['甲', 'C'],
  ].map(([base, code]) => ({ base, code, quantity: 1 }));
  const rows = poolSubmissionRows(
    { report },
    [product, { ...product, material_code: 'C', transfer_tag: '调拨品' }],
    { sources: { transfers } },
  );
  assert.deepEqual(
    rows.map((row) => [row.基地, row.SKU]),
    [
      ['乙', 'A'],
      ['甲', 'C'],
    ],
  );
});

test('清单和最新调拨标签冲突时，池外提示和下市角标跟随最新调拨关系', async () => {
  const { createTablePresentation } = await import('../static/mps/source/table-presentation.js');
  const { default: React } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { Provider, Tag } = createTablePresentation(React);
  const product = { target_base: '湖州基地', material_code: 'A', transfer_tag: pendingDelisting };
  const row = { base: '华东', code: 'A', quantity: 10 };
  const draft = { productRaw: [product] };
  const transfers = [
    { ...product, stat_period: '2026-11', transfer_tag: '下市品' },
    { ...product, stat_period: '2026-12', target_base: '华东', transfer_tag: '调拨品' },
  ];
  const relations = { sources: { transfers } };
  const badge = () =>
    renderToStaticMarkup(
      React.createElement(Provider, { draft, relations }, React.createElement(Tag, { row })),
    );
  const warnings = () => poolSubmissionRows({ report: [row] }, draft.productRaw, relations);
  assert.equal(warnings().length, 1);
  assert.match(badge(), /常规/);
  product.transfer_tag = '常规';
  transfers[1].transfer_tag = pendingDelisting;
  assert.equal(warnings().length, 0);
  assert.match(badge(), /下市/);
  product.transfer_tag = '新品';
  assert.match(badge(), /下市/);
});
