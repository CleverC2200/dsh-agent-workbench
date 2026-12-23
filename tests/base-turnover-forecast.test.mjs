import test from 'node:test';
import assert from 'node:assert/strict';
import {
  forecast,
  forecastCalendar,
  planDailyDemand,
} from '../business/inventory-aqkc/source/inventory-light-plugins/src/turnover-forecast.ts';
const item = { base: '华东', sku: 'A', inventory: 100, demand: 10, version: '纠偏' };
const calendar = forecastCalendar('2026-12-20');

test('当前及未来十天使用同一日均需求计划量，跨选版日不改分母', () => {
  const row = { ...item, inventory: 208, demand: 3.3 };
  const result = forecast(row, forecastCalendar('2026-12-18'), [], [{ ...row, qty: 118 }]);
  assert.equal(result.length, 10);
  assert.equal((row.inventory / row.demand).toFixed(1), '63.0');
  assert.deepEqual(
    result.slice(0, 3).map((d) => d.days.toFixed(1)),
    ['97.8', '96.8', '95.8'],
  );
  for (const [i, d] of result.entries()) {
    assert.equal(d.demand, row.demand);
    assert.equal(d.version, '纠偏');
    assert.equal(d.month, '2026-12-01');
    assert.ok(Math.abs(d.balance - (326 - 3.3 * (i + 1))) < 1e-9);
    assert.equal(d.days, d.balance / row.demand);
  }
});

test('日均需求为零或无效不切换计划，库存或调入量缺失不猜测', () => {
  for (const demand of [0, -1, null, undefined, NaN, Infinity, '']) {
    const result = forecast({ ...item, demand, monthlyDemand: 310 }, calendar, [], []);
    assert.ok(result.every((d) => d.days === null));
    assert.equal(result[0].balance, demand === 0 ? 100 : null);
  }
  assert.equal(forecast({ ...item, inventory: null }, calendar, [], [])[0].days, null);
  assert.equal(forecast(item, calendar, [], [{ ...item, qty: null }])[0].days, null);
  const order = { ...item, production_day: '20261221', qty: 5 };
  assert.equal(forecast(item, calendar, [order, order], [])[1].days, null);
});

test('全部调入在途只计首日，排产按日计入，不串基地或商品', () => {
  const result = forecast(
    item,
    calendar,
    [{ ...item, production_day: '20261221', qty: 30 }],
    [
      { ...item, qty: 3 },
      { ...item, arrival_day: '2027-01-10', qty: 7 },
      { ...item, base: '西南', qty: 20 },
      { ...item, sku: 'B', qty: 30 },
    ],
  );
  assert.deepEqual(
    result.map((d) => d.transit),
    [10, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(
    result.slice(0, 3).map((d) => d.balance),
    [100, 120, 110],
  );
  assert.deepEqual(
    result.slice(0, 3).map((d) => d.days),
    [10, 12, 11],
  );
});

test('跨年没有新增入库时每天减少一天，零结余显示零，负结余不显示天数', () => {
  const result = forecast(
    { ...item, inventory: 20, version: '月初' },
    forecastCalendar('2026-12-31'),
    [],
    [],
  );
  assert.equal(result[1].date, '2027-01-01');
  assert.deepEqual(
    result.slice(0, 3).map((d) => d.days),
    [1, 0, null],
  );
});

test('保留计划日历的 21 日选版和自然月天数，不改变已选快照', () => {
  for (const [year, days] of [
    [2028, 29],
    [2027, 28],
  ]) {
    const dates = forecastCalendar(year + '-01-20');
    assert.deepEqual(dates[0].versions, ['纠偏', '月初']);
    assert.deepEqual(dates[1].versions, ['月初', '滚动']);
    assert.equal(dates[0].planDays, 31);
    assert.equal(dates[1].planDays, days);
    assert.equal(planDailyDemand(days * 10, dates[1].planDays), 10);
    const result = forecast(item, dates, [], []);
    assert.equal(result[1].version, '纠偏');
    assert.equal(result[1].days, 8);
  }
});
