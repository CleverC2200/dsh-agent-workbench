import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDemandImports,
  createDemandComparison,
  demandImportKey,
  demandImportTargets,
} from '../static/mps/source/demand-comparison.js';
import {
  changeAdjustment,
  decodeLocalDrafts,
  emptyAdjustments,
  encodeLocalDrafts,
} from '../static/mps/source/local-draft.js';
import {
  sameEvaluationDraft,
  evaluationInputs,
  matchesEvaluationInputs,
} from '../static/mps/source/evaluation-storage.js';

const month = '2026-12';
const row = {
  month,
  base: '郑州',
  code: '10006831',
  group: '组',
  category: '汤圆',
  systemDemand: 100,
};
const meta = {
  month,
  base: row.base,
  code: row.code,
  group: row.group,
  category: row.category,
  kind: 'base-sku',
  systemValue: 100,
};
const draft = {
  id: 'local-1',
  name: '第1版',
  month,
  pull: 'monthly',
  files: {},
  adjustments: emptyAdjustments(),
};
const entry = { meta, value: 80, reason: '销售变化' };
const restore = (source, legacy = false) => {
  const saved = encodeLocalDrafts([source], source.id);
  if (legacy) delete saved.drafts[0].demandImportMode;
  return decodeLocalDrafts(
    saved,
    () => ({ files: {} }),
    () => assert.fail('草稿校验失败'),
  ).drafts[0];
};

test('全国数只比较一次，五个基地零值独立保留，不摊差额', () => {
  const rows = ['郑州', '西南', '华东', '华南', '遂平'].map((base, index) => ({
    ...row,
    base,
    systemDemand: index === 0 ? 100 : 0,
  }));
  const imports = [
    { ...row, base: '全国', quantity: 1000 },
    ...rows.map((item) => ({ ...item, quantity: 0 })),
  ];
  const compare = createDemandComparison(imports);
  assert.deepEqual(compare(rows, true), { imported: 1000, deviation: 900, coverage: '' });
  assert.deepEqual(compare(rows, false), { imported: 0, deviation: -100, coverage: '' });
  assert.equal(compare([rows[1]], false).deviation, 0);
  assert.equal(createDemandComparison(imports.slice(0, 1))(rows, false).imported, null);
  assert.equal(createDemandComparison(imports.slice(1))(rows, true).imported, null);
  const over = createDemandComparison([
    { ...row, base: '全国', quantity: 20 },
    { ...row, quantity: 250 },
  ]);
  assert.equal(over(rows, true).imported, 20);
  assert.deepEqual(over(rows, false), { imported: 250, deviation: 150, coverage: '1/5项已导入' });
});

test('缺系统值时不填偏差，跨期、重复与归属冲突不混用', () => {
  const incomplete = [row, { ...row, base: '华东', systemDemand: null }];
  const national = { ...row, base: '全国', quantity: 10 };
  const compare = createDemandComparison([national]);
  assert.equal(compare(incomplete, true).deviation, null);
  assert.equal(compare([{ ...row, month: '2027-01' }], true).imported, null);
  assert.equal(compare([row, { ...row, month: '2027-01' }], true).deviation, -90);
  const targets = demandImportTargets(incomplete);
  assert.equal(targets.get(demandImportKey(national)).systemDemand, null);
  assert.equal(targets.get(demandImportKey(row)).systemDemand, 100);
  assert.equal(demandImportTargets([row, row]).get(demandImportKey(row)), null);
  assert.equal(
    demandImportTargets([row, { ...row, base: '华东', category: '水饺' }]).get(
      demandImportKey(national),
    ),
    null,
  );
});

test('旧草稿只解除有原导入和历史依据的同值修正，保留后续手调与全部历史', () => {
  const old = changeAdjustment(emptyAdjustments(), 'quantities', {
    ...meta,
    quantity: 80,
    reason: entry.reason,
  });
  const imported = {
    ...applyDemandImports(draft, [entry]).demandImports[0],
    at: '2026-12-01T10:00:00.002Z',
  };
  old.quantities[0].at = '2026-12-01T10:00:00.000Z';
  old.history[0].at = '2026-12-01T10:00:00.001Z';
  const original = { ...draft, adjustments: old, demandImports: [imported] };
  const recovered = restore(original, true);
  assert.deepEqual(recovered.adjustments.quantities, []);
  assert.deepEqual(recovered.adjustments.history, old.history);
  assert.deepEqual(recovered.demandImports, [imported]);
  assert.equal(original.adjustments.quantities.length, 1);
  assert.equal(matchesEvaluationInputs(evaluationInputs(original), recovered), false);
  const saved = JSON.parse(evaluationInputs(recovered));
  delete saved.demandImportMode;
  assert.equal(matchesEvaluationInputs(JSON.stringify(saved), recovered), false);
  assert.equal(matchesEvaluationInputs(evaluationInputs(recovered), restore(recovered)), true);
  assert.deepEqual(restore(original).adjustments, old);
  const later = structuredClone(original);
  later.adjustments.quantities[0].at = later.adjustments.history[0].at = '2026-12-01T10:00:00.003Z';
  assert.deepEqual(restore(later, true).adjustments, later.adjustments);
  const manual = structuredClone(original);
  manual.adjustments.quantities[0].quantity = manual.adjustments.history[0].value = 115;
  assert.deepEqual(restore(manual, true).adjustments, manual.adjustments);
  const unknown = structuredClone(original);
  unknown.adjustments.history = [];
  assert.deepEqual(restore(unknown, true).adjustments, unknown.adjustments);
});

test('仅对比的导入不使已保存评估失效，手调即使与导入相同仍保留并触发重新评估', () => {
  const comparison = { ...draft, ...applyDemandImports(draft, [entry]) };
  assert.deepEqual(comparison.adjustments.quantities, []);
  assert.equal(sameEvaluationDraft(draft, comparison), true);
  assert.equal(matchesEvaluationInputs(evaluationInputs(draft), comparison), true);
  const manual = {
    ...comparison,
    adjustments: changeAdjustment(comparison.adjustments, 'quantities', {
      ...meta,
      quantity: 80,
      reason: entry.reason,
    }),
  };
  assert.equal(sameEvaluationDraft(comparison, manual), false);
  assert.equal(matchesEvaluationInputs(evaluationInputs(comparison), manual), false);
  const repeated = { ...manual, ...applyDemandImports(manual, [entry]) };
  assert.equal(restore(repeated).adjustments.quantities[0].quantity, 80);
  assert.deepEqual(
    repeated.adjustments.history.map((item) => item.action),
    ['import', 'set', 'import'],
  );
  assert.equal(repeated.adjustments.history[0].value, 80);
  assert.equal(matchesEvaluationInputs(evaluationInputs(manual), repeated), true);
});
