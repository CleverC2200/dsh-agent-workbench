import test from 'node:test';
import assert from 'node:assert/strict';
import {
  priorWeekDate,
  trendPeriods,
} from '../prototypes/inventory-orderworkbench/trend-periods.mjs';
import { readTrendPoint } from '../prototypes/inventory-orderworkbench/order-trends.mjs';
import { reportPeriods } from '../prototypes/inventory-orderworkbench/metric-model.mjs';

test('同期按周序跨年，闰日及缺失的第53周留空', () => {
  assert.equal(priorWeekDate('2026-12-28'), null);
  assert.equal(priorWeekDate('2027-01-04'), '2025-12-29');
  const periods = reportPeriods('2026-12-01', '2027-01-01', new Date('2026-12-31T02:00Z'));
  assert.equal(periods.yearWeek.start, periods.yearWeek.end);
  assert.equal(trendPeriods(periods.week, 1, false).at(-1).previous, undefined);
  assert.equal(
    trendPeriods({ start: '2024-02-01', end: '2024-03-01' }, 0, false).at(-1).previous,
    undefined,
  );
});
test('未结束周、月同进度，库存单独使用对应时点，订单只取已结束日期', () => {
  const p = reportPeriods('2026-03-01', '2026-04-01', new Date('2026-03-12T02:00Z'));
  assert.equal(trendPeriods(p.month, 2, false).at(-1).b, '2025-03-01 至 2025-03-11');
  assert.equal(trendPeriods(p.month, 2, true).at(-1).b, '2025-03-12');
  assert.equal(trendPeriods(p.week, 1, false).at(-1).b, '2025-03-10 至 2025-03-12');
  assert.equal(trendPeriods(p.week, 1, true).at(-1).a, '2026-03-12');
});
test('仅请求所选指标及当前基地，真实零值保留', async () => {
  const signal = new AbortController().signal;
  const result = await readTrendPoint(
    '作废率',
    { start: '2026-03-01', end: '2026-03-02' },
    '华东',
    signal,
    async (a, b, s, o) => {
      assert.equal(s, signal);
      assert.equal(o.base, '华东');
      assert.deepEqual(o.sections, ['changes']);
      assert.deepEqual(o.changeKinds, ['1']);
      return { periods: { month: { sections: [], metrics: { 作废率: { value: 0 } } } } };
    },
  );
  assert.equal(result, 0);
});
