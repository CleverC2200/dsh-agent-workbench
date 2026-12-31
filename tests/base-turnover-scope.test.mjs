import assert from 'node:assert/strict';
import test from 'node:test';
import { plannedTurnover } from '../business/shared/base-planned-turnover.ts';

const sum = {
  forecast_plan_count: 4,
  sales_plan_count: 4,
  transfer_plan_count: 4,
  forecast_stock_count: 3,
  forecast_stock_qty: 1200,
  sales_plan_qty: 3100,
  transfer_out_plan_qty: 1240,
  target: 900,
  target_count: 4,
  transfer_daily_outbound: 110,
  daily_demand: 120,
  transfer_outbound_count: 4,
  national_ship_daily: 80,
  review_turn_daily: 65,
};

test('仅全国看板的展望、目标、回顾不含调拨，其余范围采用同批含调拨数据', () => {
  const all = plannedTurnover([sum], '2027-01-01', false);
  const base = plannedTurnover([sum], '2027-01-01', true);
  assert.equal(all.turn.toFixed(2), '12.00');
  assert.equal(all.demand, sum.sales_plan_qty / 31);
  assert.equal(base.demand, (sum.sales_plan_qty + sum.transfer_out_plan_qty / 2) / 31);
  assert.equal(base.target, sum.target / 110);
  assert.equal(base.reviewDaily, 80 + 0.5 * 40);
  assert.equal(all.reviewDaily, sum.national_ship_daily);
  const partial = plannedTurnover([{ ...sum, transfer_outbound_count: 3 }], '2027-01-01', true);
  assert.equal(partial.reviewDaily, null);
  assert.equal(partial.target, null);
  assert.equal(partial.turn, base.turn);
  assert.equal(all.target, sum.target / ((all.demand + sum.national_ship_daily) / 2));
});

test('目标库存与计划和发货先汇总再相除，零值有效，缺少分母来源不补零', () => {
  const row = { ...sum, sales_plan_qty: 290, target: 100, national_ship_daily: 20 };
  const calculate = (...rows) => plannedTurnover(rows, '2028-02-01', false).target;
  assert.equal(
    calculate(row, { ...row, target: 0, sales_plan_qty: 0, national_ship_daily: 10 }),
    5,
  );
  assert.equal(calculate({ ...row, national_ship_daily: null }), null);
  assert.equal(calculate({ ...row, target: 0 }), 0);
  assert.equal(calculate({ ...row, sales_plan_qty: 0, national_ship_daily: 0 }), null);
  assert.equal(calculate({ ...row, sales_plan_count: 1 }), null);
});

test('全国用计划模型日均发货，保留无计划实存，分基地和动销仍取各自来源', () => {
  const stockOnly = {
    forecast_stock_qty: 15,
    forecast_stock_count: 1,
    forecast_plan_count: 0,
    review_turn_daily: 5,
    national_ship_daily: null,
  };
  const nationwide = (...rows) => plannedTurnover(rows, '2027-01-01', false);
  const card = nationwide(sum, stockOnly);
  assert.equal(card.inventory, 1215);
  assert.equal(card.reviewDaily, 80);
  assert.equal(card.shipmentDaily, 70);
  assert.equal(card.target, 10);
  for (const invalid of [undefined, null, '', ' ', -1, 'invalid']) {
    const rows = [sum, { ...sum, national_ship_daily: invalid }];
    assert.equal(nationwide(...rows).target, null);
    assert.equal(nationwide(...rows).reviewDaily, null);
    assert.equal(plannedTurnover(rows, '2027-01-01', true).reviewDaily, 200);
  }
  assert.equal(nationwide({ ...sum, national_ship_daily: 0 }).target, 18);
});
