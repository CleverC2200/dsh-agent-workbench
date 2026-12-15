import test from 'node:test';
import assert from 'node:assert/strict';
import {
  documentedProgressSeries,
  documentedPendingAgeChart,
  documentedRegionalCauseUnits,
  documentedAchievementSeries,
  documentedItemRateGroups,
  documentedRegionalCausePie,
  documentedRateGroups,
  documentedChartAxes,
} from '../prototypes/inventory-orderfulfillment/operations-document-charts.mjs';
test('percentage axes reserve label room, retain unknown rates and show real zero on a 100 percent scale', () => {
  const option = {
    grid: { left: 50, right: 24 },
    yAxis: [{ type: 'value' }, { axisLabel: { formatter: '{value}%' } }],
    series: [
      {
        yAxisIndex: 1,
        data: [0, NaN],
        markLine: { data: [{ yAxis: 6.5, label: { formatter: '应达6.5%' } }] },
      },
    ],
  };
  const adjusted = documentedChartAxes(option);
  assert.equal(adjusted.yAxis[1].max, 100);
  assert.equal(adjusted.grid.containLabel, true);
  assert.equal(adjusted.grid.right, 50);
  assert.equal(adjusted.series[0].data[0], 0);
  assert.ok(Number.isNaN(adjusted.series[0].data[1]));
  assert.equal(adjusted.series[0].markLine.data[0].label.position, 'insideEndTop');
  assert.equal(
    documentedChartAxes({ ...option, series: [{ yAxisIndex: 1, data: [123] }] }).yAxis[1].max,
    140,
  );
  assert.equal(option.grid.right, 24);
});
test('rate distributions retain valid samples inside an incomplete group without changing the full denominator', () => {
  const result = documentedRateGroups(
    [
      { base: '郑州', 合计: { qty: 10, occupied: 10 } },
      { base: '郑州', 合计: { qty: 20, occupied: 0 } },
      { base: '郑州', 合计: { qty: NaN, occupied: 0 } },
      { base: '西南', 合计: { qty: NaN, occupied: 0 } },
    ],
    'base',
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].known, 2);
  assert.equal(result[0].unknown, 1);
  assert.equal(result[0].counts.rate95, 1);
  assert.equal(result[0].quantities.unallocated, 20);
});
test('item rate samples exclude unresolved item membership and retain unknown coverage instead of falling back to the global distribution', () => {
  const rows = [
    {
      itemClassificationComplete: true,
      水饺: { qty: 10, occupied: 10 },
      合计: { qty: 10, occupied: 10 },
    },
    { itemClassificationComplete: false, 水饺: { qty: 10, occupied: 0 } },
    { itemClassificationComplete: true, 水饺: { qty: NaN, occupied: 0 } },
  ];
  const result = documentedItemRateGroups(rows);
  assert.equal(result.length, 1);
  assert.equal(result[0].item, '水饺');
  assert.equal(result[0].known, 1);
  assert.equal(result[0].unknown, 2);
  assert.equal(result[0].counts.rate95, 1);
  assert.equal(result[0].counts.unallocated, 0);
});
test('item grouping preserves the existing whole-order allocation rate instead of redefining satisfaction per item', () => {
  const result = documentedItemRateGroups([
    {
      itemClassificationComplete: true,
      水饺: { qty: 5, occupied: 5 },
      汤圆: { qty: 5, occupied: 0 },
      合计: { qty: 10, occupied: 5 },
    },
  ]);
  assert.equal(result.length, 2);
  assert.ok(result.every((row) => row.counts.rateBelow70 === 1 && row.counts.rate95 === 0));
});
test('a complete selected regional cause pie may draw while the incomplete nationwide pie stays unknown', () => {
  const row = {
    region: '餐饮',
    province: '河南',
    unopened: 100,
    lackFactor: 40,
    salesFactor: 30,
    ctrlOpen: 0,
    normalOrder: 30,
  };
  const rows = [row, { ...row, region: '其他', lackFactor: NaN }];
  assert.equal(documentedRegionalCausePie(rows, 0, '', ''), null);
  assert.deepEqual(documentedRegionalCausePie(rows, 1, '餐饮', ''), [40, 30, 0, 30]);
});
test('age bars retain dated orders even when another order has an unknown creation date', () => {
  const result = documentedPendingAgeChart(
    [{ date: '2026-11-30 10:00:00' }, { date: '2026-11-25 08:00:00' }, { date: '' }],
    '2026-11-30',
  );
  assert.deepEqual(result, { known: 2, unknown: 1, total: 3, values: [1, 1, 0, 0] });
  assert.ok(documentedPendingAgeChart([{ date: '' }], '2026-11-30').values.every(Number.isNaN));
});
test('regional percentage charts show only complete cause partitions and never normalize an incomplete region to 100%', () => {
  const row = {
    region: '餐饮',
    province: '河南',
    salesGroup: '一组',
    unopened: 100,
    lackFactor: 40,
    salesFactor: 30,
    ctrlOpen: 0,
    normalOrder: 30,
  };
  const result = documentedRegionalCauseUnits(
    [
      row,
      { ...row, region: '缺数据', salesFactor: NaN },
      { ...row, region: '未分类', normalOrder: 10 },
    ],
    0,
    '',
    '',
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].key, '餐饮');
  assert.equal(result[0].total, 100);
  assert.equal(documentedRegionalCauseUnits([row], 1, '餐饮', '')[0].key, '河南');
});
test('achievement charts require complete actual progress and do not divide a known subtotal by the full target', () => {
  const series = [
    { name: '报单达成率', data: [0] },
    { name: '开单达成率', data: [0] },
  ];
  const [order, open] = documentedAchievementSeries(['郑州'], series, {
    baseProgress: [
      {
        base: '郑州',
        natOrderProg: NaN,
        natOrderShould: 0.5,
        orderedKnown: 100,
        natOpenProg: 0.4,
        natOpenShould: 0.5,
      },
    ],
  });
  assert.ok(Number.isNaN(order.data[0]));
  assert.equal(open.data[0], 80);
});
test('known quantity subtotals can draw without becoming full numerators or progress, and target lines use the daily formula', () => {
  const base = {
    base: '郑州',
    natOpen: NaN,
    natOpenKnown: 25,
    natOpenProg: NaN,
    documentedOpeningCoverage: { known: 1, groups: 2 },
  };
  const series = [
    { name: '开单量', data: [NaN] },
    { name: '发货进度', data: [NaN] },
  ];
  const output = documentedProgressSeries(['郑州'], series, {
    baseProgress: [base, { base: '合计', natShipShould: 0.75 }],
  });
  assert.deepEqual(output[0].data, [{ value: 25, sourceScope: '已知小计；覆盖 1/2 组' }]);
  assert.ok(Number.isNaN(output[1].data[0]));
  assert.ok(Number.isNaN(base.natOpen));
  assert.ok(Number.isNaN(series[0].data[0]));
  assert.equal(output[1].markLine.data[0].yAxis, 75);
});
