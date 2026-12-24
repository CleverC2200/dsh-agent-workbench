import assert from 'node:assert/strict';
import test from 'node:test';
import { changedDemandField, demandReason } from '../static/mps/source/demand-row-reason.js';
import { changeAdjustments, emptyAdjustments } from '../static/mps/source/local-draft.js';

test('需求编辑按实际变化判断，保留原精度并区分零、留空和显式撤销', () => {
  const changed = (text) =>
    changedDemandField({ text, originalText: '120', originalValue: 120.375 });
  for (const text of ['120', '120.0', '120.375']) assert.equal(changed(text), false);
  for (const text of ['0', '', '121', '不是数量']) assert.equal(changed(text), true);
  assert.equal(changedDemandField({ text: '0', originalText: '' }), true);
  assert.equal(changedDemandField({ text: ' ', originalText: '' }), false);
  assert.equal(changedDemandField({ text: '' }), true);
  assert.equal(
    changedDemandField({ text: '原备注', originalText: '原备注', textual: true }),
    false,
  );
});

test('仅允许已有原因，其他说明去掉首尾空白后必填，常规原因不带旧说明', () => {
  for (const choice of [undefined, '', '自定义', '其他']) {
    assert.equal(demandReason({ choice, detail: '   ' }), '');
  }
  assert.equal(demandReason({ choice: '其他', detail: '  客户增量  ' }), '其他：客户增量');
  assert.equal(demandReason({ choice: '销售变化', detail: '客户增量' }), '销售变化');
});

test('原调整与撤销按各自原因记录，兼容旧原因并保留系统值', () => {
  const fixed = {
    kind: 'base-sku',
    category: '汤圆',
    group: '组',
    code: 'A',
    base: '郑州',
    month: '2026-12',
    quantity: 13,
    systemValue: 10.75,
    reason: '历史导入原文',
  };
  const before = changeAdjustments(emptyAdjustments(), 'quantities', [{ input: fixed }]);
  const after = changeAdjustments(before, 'quantities', [
    { input: { ...fixed, reason: '数据纠错', effectiveValue: 10.75 }, undo: true },
  ]);
  assert.deepEqual(
    after.history.map(({ action, reason, systemValue }) => [action, reason, systemValue]),
    [
      ['set', '历史导入原文', 10.75],
      ['undo', '数据纠错', 10.75],
    ],
  );
  assert.equal(after.quantities.length, 0);
  assert.equal(before.quantities[0].reason, '历史导入原文');
});
