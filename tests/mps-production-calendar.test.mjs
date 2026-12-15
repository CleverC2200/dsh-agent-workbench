import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultProductionCalendar } from '../static/mps/source/production-calendar.js';
import { buildPlanSources } from '../static/mps/source/plan-inputs.js';

const calendar = (month, overrides = []) =>
  buildPlanSources(
    {
      month,
      resources: [{ id: 'line', base: '华东', kind: 'tunnel', dailyTons: 10 }],
      productionDays: overrides,
    },
    null,
    null,
  ).productionDays;
const days = (rows, month) => rows.find((row) => row.month === month).days;

test('春节前五天及正月初一起五天按自然日期跨月分摊，普通月默认25天', () => {
  const rows = calendar('2025-01');
  assert.equal(days(rows, '2025-01'), 17);
  assert.equal(days(rows, '2025-02'), 23);
  assert.equal(days(rows, '2025-03'), 25);
  const boundary = calendar('2022-01');
  assert.equal(days(boundary, '2022-01'), 20);
  assert.equal(days(boundary, '2022-02'), 20);
});

test('十个停产日同月只扣该月，春节不固定在二月', () => {
  const current = calendar('2027-01');
  assert.equal(days(current, '2027-01'), 25);
  assert.equal(days(current, '2027-02'), 15);
  const january = calendar('2023-01');
  assert.equal(days(january, '2023-01'), 15);
  assert.equal(days(january, '2023-02'), 25);
});

test('人工生产天数是最终覆盖值，零、留空和重复记录不再套默认扣减', () => {
  const rows = calendar('2025-01', [
    { base: '华东', month: '2025-01', days: 15 },
    { base: '华东', month: '2025-02', days: 0 },
    { base: '华东', month: '2025-03', days: null },
  ]);
  assert.equal(days(rows, '2025-01'), 15);
  assert.equal(days(rows, '2025-02'), 0);
  assert.equal(days(rows, '2025-03'), null);
  assert.equal(
    days(
      calendar('2025-01', [
        { base: '华东', month: '2025-01', days: 15 },
        { base: '华东', month: '2025-01', days: 20 },
      ]),
      '2025-01',
    ),
    null,
  );
});

test('2027年春节停产从2月1日至10日，包含正月初一', () => {
  assert.deepEqual(defaultProductionCalendar('2027-02').holidayDates, [
    '2027-02-01',
    '2027-02-02',
    '2027-02-03',
    '2027-02-04',
    '2027-02-05',
    '2027-02-06',
    '2027-02-07',
    '2027-02-08',
    '2027-02-09',
    '2027-02-10',
  ]);
});
