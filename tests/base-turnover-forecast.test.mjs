import test from 'node:test';
import assert from 'node:assert/strict';
import {
  forecast,
  forecastCalendar,
} from '../business/inventory-aqkc/source/inventory-light-plugins/src/turnover-forecast.ts';
const item = { base: '华东', sku: '10000055', inventory: 100 };
const plan = { ...item, plan_month: '2026-12-01', version_name: '月初', monthly_demand: 310 };
const calendar = forecastCalendar('2026-12-20');
const next = { ...plan, plan_month: '2027-01-01', monthly_demand: 620 };
test('跨21日按基地选版，排产与调入仅计算一次，逐日结转', () => {
  const result = forecast(
    item,
    calendar,
    [plan, next, { ...next, version_name: '滚动', monthly_demand: 100 }],
    [{ ...item, production_day: '20261220', qty: 30 }],
    [{ ...item, arrival_day: '2026-12-21', qty: 10 }],
  );
  assert.equal(result.length, 10);
  assert.deepEqual(
    result.slice(0, 3).map((x) => x.days),
    [13, 5.5, 4.5],
  );
  assert.equal(result.at(-1).days, null);
  assert.equal(forecastCalendar('2028-01-21')[0].month, '2028-02-01');
});
test('纠偏版本在其他商品时不混用，真实零不换版，缺数不猜测', () => {
  for (const row of [
    { sku: 'other' },
    { monthly_demand: 0 },
    { monthly_demand: -1 },
    { monthly_demand: null },
  ]) {
    const result = forecast(
      item,
      calendar,
      [plan, { ...plan, version_name: '纠偏', ...row }],
      [],
      [],
    );
    assert.equal(result[0].version, '纠偏');
    assert.equal(result[0].days, null);
  }
  assert.equal(forecast(item, calendar, [plan, plan], [], [])[0].days, null);
  assert.equal(
    forecast(item, calendar, [plan], [], [{ ...item, arrival_day: null, qty: null }])[0].days,
    null,
  );
  assert.equal(
    forecast(item, calendar, [plan, { ...next, version_name: '滚动' }], [], [])[1].days,
    3.5,
  );
});

test('全部调入在途仅在首日计入，不依赖预约日期，不串基地或商品', () => {
  const result = forecast(
    item,
    calendar,
    [plan, next],
    [],
    [
      { ...item, qty: 3 },
      { ...item, arrival_day: '2027-01-10', qty: 7 },
      { ...item, base: '西南', qty: 20 },
      { ...item, sku: '10000056', qty: 30 },
    ],
  );
  assert.deepEqual(
    result.map((day) => day.transit),
    [10, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
  assert.equal(result[0].balance, 100);
  assert.equal(result[1].balance, 80);
});

test('预测的日均与当前展望一致，按计划月自然天数折算', () => {
  for (const [base, sku, inventory, monthly_demand, expected] of [
    ['郑州', '10005604', 4724, 8000, [17.31, 16.31, 15.31]],
    ['华东', '10000055', 32010, 40000, [23.81, 22.81, 21.81]],
  ]) {
    const product = { base, sku, inventory };
    const days = forecast(
      product,
      forecastCalendar('2026-12-14'),
      [{ ...plan, ...product, monthly_demand }],
      [],
      [],
    );
    assert.deepEqual(
      days.slice(0, 3).map((d) => Number(d.days.toFixed(2))),
      expected,
    );
  }
});
test('21 日切换次月自然天数，闰年和非闰年分别按 29 天和 28 天折算', () => {
  for (const [year, days] of [
    [2028, 29],
    [2027, 28],
  ]) {
    const dates = forecastCalendar(year + '-01-20');
    assert.equal(dates[0].planDays, 31);
    assert.equal(dates[1].planDays, days);
    const result = forecast(
      item,
      dates,
      [
        { ...plan, plan_month: year + '-01-01' },
        { ...plan, plan_month: year + '-02-01', version_name: '滚动', monthly_demand: days * 10 },
      ],
      [],
      [],
    );
    assert.equal(result[1].version, '滚动');
    assert.equal(result[1].days, 8);
  }
});
