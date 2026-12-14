import test from 'node:test';
import assert from 'node:assert/strict';
import {
  forecast,
  forecastCalendar,
} from '../business/inventory-aqkc/source/inventory-light-plugins/src/turnover-forecast.ts';
const item = { base: '华东', sku: '10000055', inventory: 100 };
const plan = { ...item, plan_month: '2026-12-01', version_name: '月初', sales: 279, transfers: 62 };
const calendar = forecastCalendar('2026-12-20');
const next = { ...plan, plan_month: '2027-01-01', sales: 589 };
test('跨21日按基地选版，排产与调入仅计算一次，逐日结转', () => {
  const result = forecast(
    item,
    calendar,
    [plan, next, { ...next, version_name: '滚动', sales: 3100 }],
    [{ ...item, production_day: '20261220', qty: 30 }],
    [{ ...item, arrival_day: '2026-12-21', qty: 10 }],
  );
  assert.equal(result.length, 10);
  assert.deepEqual(
    result.slice(0, 3).map((x) => x.days),
    [12, 5.5, 4.5],
  );
  assert.equal(result.at(-1).days, null);
  assert.equal(forecastCalendar('2028-01-21')[0].divisor, 29);
});
test('纠偏版本在其他商品时不混用，真实零不换版，缺数不猜测', () => {
  for (const row of [
    { sku: 'other' },
    { sales: 0, transfers: 0 },
    { sales: -1 },
    { transfers: null },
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
    forecast(item, calendar, [plan], [], [{ ...item, arrival_day: null, qty: 8 }])[0].days,
    null,
  );
  assert.equal(
    forecast(item, calendar, [plan, { ...next, version_name: '滚动' }], [], [])[1].days,
    3.5,
  );
});
