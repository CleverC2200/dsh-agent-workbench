import test from 'node:test';
import assert from 'node:assert/strict';
import {
  amountUnit,
  demandAmountUnit,
  displayAmount,
  displayAmountPair,
} from '../static/mps/source/amount-display.js';

test('严格超过十万元，按原值计算占比，恰好一半即切换', () => {
  assert.equal(amountUnit([100000, '100000.00']), '元');
  assert.equal(amountUnit(['100000.01', '100000.00']), '万元');
  assert.equal(amountUnit(['100000.01', 0, 100000]), '元');
  assert.equal(amountUnit([null, undefined, '', ' ', false, NaN, Infinity]), '元');
  assert.equal(amountUnit([null, '', 100001, 0]), '万元');
  assert.equal(amountUnit([-200000, 0, 200000]), '元');
  assert.equal(amountUnit([-200000, 200000]), '万元');
});

test('整页统一两位小数，十亿仍按万元，保留负号并消除负零', () => {
  assert.equal(displayAmount('1168919540.00', '万元'), '116891.95');
  assert.equal(displayAmount('9007199254740994.01', '元'), '9007199254740994.01');
  assert.equal(displayAmount(5000, '万元'), '0.50');
  assert.equal(displayAmount(80000, '万元'), '8.00');
  assert.equal(displayAmount(-5050, '万元'), '-0.51');
  assert.equal(displayAmount(-1, '万元'), '0.00');
  assert.equal(displayAmount(0, '元'), '0.00');
  assert.equal(displayAmount(null, '万元'), '待补');
  assert.equal(displayAmountPair(5000, null, '万元'), '0.50万元、待补');
  assert.equal(displayAmountPair(null, null, '元'), '待补、待补');
});

test('大类预算与对比列同页统计，排除重复合计、未显示的大类、缺项，保留已知小计和差额', () => {
  const total = { initial: { amount: 200000 }, final: { amount: 200000 } };
  const detail = {
    initial: { amount: '100000.00' },
    final: { amount: null, knownAmount: '100000.01' },
    generatedAmount: null,
    generatedKnown: null,
    difference: -300000,
  };
  const categories = new Set(['汤圆']);
  const company = { budget: 5000000 };
  const unit = (budget) =>
    demandAmountUnit(
      { rows: [total, detail] },
      categories,
      {
        categories: new Map([
          ['汤圆', { budget }],
          ['其他', company],
        ]),
      },
      company,
    );
  assert.equal(unit(100000), '元');
  assert.equal(unit(100001), '万元');
  assert.equal(demandAmountUnit({ rows: [total] }, [], {}, company), '万元');
});
