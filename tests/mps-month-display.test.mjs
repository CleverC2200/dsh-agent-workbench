import test from 'node:test';
import assert from 'node:assert/strict';
import {
  displayMonth,
  displayPeriod,
  displayMonthCell,
} from '../static/mps/source/month-display.js';

test('月份显示保留两位年份，跨年后月份不补零', () => {
  assert.deepEqual(['2006-01', '2026-11', '2026-12', '2027-01', '2027-10'].map(displayMonth), [
    '06-1',
    '26-11',
    '26-12',
    '27-1',
    '27-10',
  ]);
  assert.equal(displayPeriod('2026-12 对 2027-01'), '26-12 对 27-1');
  assert.equal(
    displayMonthCell('期间', '2027-01（2025-07-01至2026-06-30）'),
    '27-1（2025-07-01至2026-06-30）',
  );
});

test('月份显示不改日期、原始编码、空值或其他单元格', () => {
  for (const input of [
    null,
    undefined,
    '',
    '2026-13',
    '2026-01-01',
    '2027-03-05T00:00:00Z',
    '未提供',
    0,
  ]) {
    assert.equal(displayMonthCell('月份', input), input);
  }
  assert.equal(displayMonthCell('产品编码', '2027-01'), '2027-01');
  assert.equal(displayMonthCell('调整原因', '保留2026-11'), '保留2026-11');
});
