import assert from 'node:assert/strict';
import test from 'node:test';
import {
  targetInventoryRatio,
  targetInventorySheet,
} from '../static/mps/source/target-inventory-ratio.js';

const row = (targetInventory, nextMonthDemand, nextMonth = '2027-04') => ({
  targetInventory,
  nextMonthDemand,
  nextMonth,
});
const march = (...rows) => targetInventoryRatio('2027-03', rows);

test('库存占比按筛选后的分子分母重算，未知库存保留已知小计，月序与输入顺序无关', () => {
  const sheet = targetInventorySheet([
    targetInventoryRatio('2027-02', [row(1631627, 4938431, '2027-03'), row(null, 0, '2027-03')]),
    targetInventoryRatio('2027-01', [row(2077445, 6075818, '2027-02'), row(null, 0, '2027-02')]),
    march(row(10, 10), row(10, 90)),
  ]);
  assert.deepEqual(sheet.columns, ['项目', '2027-01', '2027-02', '2027-03']);
  assert.equal(sheet.rows[0].项目, '目标期末库存（件）');
  assert.equal(sheet.rows[0]['2027-01'], '2,077,445*');
  assert.deepEqual(sheet.rows[1], {
    项目: '目标期末库存占比',
    '2027-01': '34.2%*',
    '2027-02': '33.0%*',
    '2027-03': '20.0%',
  });
  assert.equal(sheet.rows[2]['2027-03'], '2027-04');
  assert.equal(sheet.rows[3]['2027-03'], 100);
  assert.equal(march(row(10, 10)).text, '100.0%');
  assert.equal(march(row(0, 10)).text, '0.0%');
  assert.equal(march(row(12, 10)).text, '120.0%');
});

test('下月按自然年月校验，零分母、缺数与非有限数分开处理', () => {
  const december = targetInventoryRatio('2026-12', [row(1, 3, '2027-01')]);
  assert.equal(december.nextMonth, '2027-01');
  assert.equal(december.text, '33.3%');
  assert.equal(march(row(1, 0)).text, '下月需求为零');
  assert.equal(march(row(null, 1)).text, '目标库存待补');
  assert.equal(march(row(1, 99, '2027-05')).text, '下月需求待补');
  assert.equal(march(row(1, NaN)).text, '下月需求待补');
  assert.equal(march(row(1, null)).text, '下月需求待补');
  assert.equal(march().text, '下月需求待补');
  assert.equal(march(row(1, 1), row(null, null)).text, '100.0%*');
  assert.equal(march(row(1, null), row(null, 10)).text, '下月需求待补');
  assert.equal(march(row(1, 0), row(1, null)).text, '下月需求待补');
});
