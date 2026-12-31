import assert from 'node:assert/strict';
import test from 'node:test';
import { gapDistribution } from '../static/mps/source/gap-distribution.js';

test('两维共用当月原行，郑州含濮阳但不改明细基地，缺口不截断', () => {
  const row = (base, category, demand, unfulfilled) => ({
    month: '2027-01',
    base,
    category,
    code: 'A',
    demand,
    unfulfilled,
  });
  const rows = [
    row('郑州', '汤圆', 12.6, 20.3),
    row('濮阳', '汤圆', 7.4, 1.7),
    row('西南', '水饺', 0, 0),
    { ...row('郑州', '汤圆', 900, 800), month: '2027-02' },
  ];
  const { base, category, total } = gapDistribution(rows, '2027-01');
  assert.deepEqual(total, { demand: 20, unfulfilled: 22, missing: 0 });
  assert.deepEqual(
    base.map((item) => item.label),
    ['郑州（含濮阳）', '西南'],
  );
  assert.deepEqual(
    base[0].rows.map((item) => item.base),
    ['郑州', '濮阳'],
  );
  assert.equal(category[1].label, '汤圆');
  assert.deepEqual(category[1].rows, base[0].rows);
  assert.equal(category[1].unfulfilled, 22);
  assert.equal(category[0].unfulfilled, 0);
});

test('逐列取已知值，整列待补与没有记录分开', () => {
  const row = { month: '2027-01', base: '华南', category: '', demand: 100, unfulfilled: null };
  const rows = [row, { ...row, category: '水饺', demand: null, unfulfilled: null }];
  const data = gapDistribution(rows, '2027-01');
  assert.deepEqual(data.total, { demand: 100, unfulfilled: null, missing: 2 });
  assert.equal(data.category[1].label, '未归类');
  assert.deepEqual(gapDistribution(rows, '2027-02'), { base: [], category: [], total: null });
});
