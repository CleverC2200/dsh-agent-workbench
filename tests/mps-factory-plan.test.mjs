import assert from 'node:assert/strict';
import test from 'node:test';
import { factoryMaster } from '../static/mps/source/factory-master.js';
import { factoryPlan, factorySheets } from '../static/mps/source/factory-plan.js';

const month = '2027-01';
const row = {
  month,
  base: '甲',
  code: 'a',
  mainPlan: 90,
  category: '食品',
  series: 'A',
  planMissing: [],
};
const line = { month, base: '甲', resourceId: 'T', workshop: '一车间', tunnel: '1', days: 20 };
const component = {
  ...line,
  series: 'A',
  categories: ['食品'],
  days: 9,
  dailyPieces: 12,
  capacityPieces: 108,
};
const allocation = {
  month,
  base: '甲',
  code: 'a',
  resourceId: 'T',
  quantity: 90,
  demandBase: '乙',
};
const report = { lines: [line], allocations: [allocation], tunnelSeries: [component] };
test('分厂按生产地算一次，不叠加调拨、外协和设备计划，不补空值', () => {
  const input = [
    { ...row, transferIn: 80, odmArrival: 120 },
    { ...row, code: 'b', mainPlan: null },
    { ...row, code: 'c', mainPlan: 0, planMissing: [] },
    { ...row, code: 'd', mainPlan: 0, planMissing: ['未定'] },
  ];
  const x = factoryPlan(input, input, report);
  assert.deepEqual(x.national, [{ month, total: 90, missing: 2 }]);
  assert.equal(x.detail[0].base, '甲');
  assert.equal(x.detail[0].factory, '一车间');
  assert.equal(x.detail[0].total, 90);
  assert.equal(x.detail.filter((r) => r.total === 0).length, 1);
  assert.equal(x.capacity[0].margin, 18);
});
test('同设备共享天数，过滤和跨月不污染全国合计', () => {
  const rows = [
    row,
    { ...row, code: 'b', series: 'B', mainPlan: 20 },
    { ...row, month: '2027-02', mainPlan: null },
  ];
  const x = factoryPlan(rows, rows.slice(0, 1), {
    ...report,
    allocations: [allocation, { ...allocation, code: 'b', quantity: 20 }],
    tunnelSeries: [component, { ...component, series: 'B', days: 11, capacityPieces: 132 }],
  });
  assert.deepEqual(x.national, [
    { month, total: 110, missing: 0 },
    { month: '2027-02', total: null, missing: 1 },
  ]);
  assert.equal(x.detail.length, 1);
  assert.equal(x.capacity.length, 1);
  assert.equal(x.capacity[0].pieces, 240);
  assert.equal(x.capacity[0].margin, 130);
});
test('拆分可对账，缺分配、冲突和重复产能保留待补', () => {
  const splits = [
    { ...allocation, quantity: 60 },
    { ...allocation, resourceId: 'X', quantity: 30 },
  ];
  const r = {
    ...report,
    allocations: splits,
    lines: [line, { ...line, resourceId: 'X', workshop: '二车间', tunnel: '2' }],
    tunnelSeries: [component, component],
  };
  const x = factoryPlan([row], [row], r);
  assert.deepEqual(x.detail.map((g) => g.total).sort(), [30, 60]);
  assert.equal(x.capacity.find((x) => x.resourceId === 'T').margin, null);
  const y = factoryPlan([row], [row], { ...r, allocations: splits.slice(0, 1) });
  assert.equal(y.detail[0].factory, '待补');
  assert.equal(y.detail[0].total, 90);
  assert.equal(y.capacity[0].margin, null);
  assert.equal(factoryPlan([row], [], null).detail.length, 0);
});

test('跨基地同名车间分开，产量未知时不计算弹性，零天零计划保留为零', () => {
  const other = { ...row, base: '乙', code: 'b', mainPlan: 0 };
  const prod = {
    ...report,
    lines: [line, { ...line, base: '乙', days: 0 }],
    tunnelSeries: [component, { ...component, base: '乙', days: 0 }],
    allocations: [allocation, { ...allocation, base: '乙', code: 'b', quantity: 0 }],
  };
  const x = factoryPlan([row, other], [row, other], prod);
  assert.equal(x.detail.length, 2);
  assert.deepEqual(
    x.capacity.map((x) => x.margin),
    [18, 0],
  );
  const unknown = { ...row, mainPlan: null };
  assert.equal(factoryPlan([unknown], [unknown], prod).capacity[0].margin, null);
  const duplicate = factoryPlan([row, row], [row], prod);
  assert.equal(duplicate.national[0].total, null);
  assert.equal(duplicate.capacity[0].margin, null);
});

test('分厂使用生产单位，冲突天数不算弹性', () => {
  const x = factoryPlan([row], [row], {
    ...report,
    lines: [{ ...line, factory: '一厂', days: 8 }],
  });
  assert.equal(x.detail[0].factory, '一车间');
  assert.equal(x.capacity[0].margin, null);
});

const product = {
  material_code: 'a',
  stat_period: month,
  target_base: '甲',
  transfer_tag: 'ODM代工品',
};
const tunnel = {
  belong_base: 'ODM',
  production_unit: 'ODM代工',
  tunnel_no: 'ODM',
  production_category: 'ODM',
};
const link = {
  material_code: 'a',
  belong_base: 'ODM',
  workshop: 'ODM代工',
  tunnel_no: 'ODM',
  production_category: 'ODM',
};
const catalog = {
  products: [product, { ...product, target_base: '乙', transfer_tag: '调拨品' }],
  transfers: [{ ...product, stat_period: '2026-12-30' }],
  tunnels: [tunnel],
  sku_capacity: [link],
};
const outsourced = { ...row, mainPlan: 0, demand: 101, odmArrival: 86, transferOut: 9 };

test('当月 ODM 按第三步最终需求合计，重复来源不重计，二三月等同月资料复算', () => {
  const master = factoryMaster(month, { ...catalog, sku_capacity: [link, link] });
  const rows = [
    outsourced,
    { ...outsourced, base: '乙', demand: 19, transferIn: 9 },
    ...['2027-02', '2027-03'].map((month) => ({ ...outsourced, month })),
  ];
  const result = factoryPlan(rows, rows, null, master);
  assert.equal(result.external.get(month), 120);
  assert.deepEqual(
    result.national.map((x) => x.total),
    [120, 0, 0],
  );
  assert.equal(result.detail[0].factory, 'ODM代工');
  const sheets = factorySheets(result);
  assert.equal(sheets[1].rows[0].第一周日均计划, '待补');
  assert.equal(sheets[1].rows[0].日均计划, '待补');
  assert.equal(sheets[2].rows[0].第四周日均计划, '待补');
  const totals = sheets[0].rows;
  assert.deepEqual(
    totals.map((r) => r['ODM 试算（件）']),
    [120, '待补', '待补'],
  );
  assert.equal(totals[0]['转OEM净需求（件）'], '待补');
  assert.ok(totals[1].代工依据.includes('复算'));
  assert.equal(factoryMaster('2027-02', catalog), null);
  const selected = factoryPlan(rows, [rows[1]], null, master);
  assert.equal(selected.detail[0].total, 19);
  assert.equal(selected.national[0].total, 120);
  assert.equal(selected.review.length, 1);
  const recalculated = factoryPlan([{ ...outsourced, demand: 56 }], [], null, master);
  assert.equal(recalculated.external.get(month), 56);
});

test('四周平均分配保留小数，零计划和缺失可区分，汇总不重复', () => {
  const rows = [
    row,
    { ...row, code: 'b', series: 'B', mainPlan: 0 },
    { ...row, code: 'c', series: 'C', mainPlan: null },
  ];
  const sheets = factorySheets(factoryPlan(rows, rows, report));
  const [a, b, c] = sheets[1].rows;
  assert.equal(a['每周计划（件）'], 22.5);
  for (const w of '一二三四') assert.equal(a['第' + w + '周日均计划'], '待补');
  assert.equal(b['每周计划（件）'], 0);
  assert.equal(b.第一周日均计划, '待补');
  assert.equal(c.第四周日均计划, '待补');
  const base = sheets[2].rows.find((x) => x.分厂 === '基地合计');
  assert.equal(base['月计划（件）'], 90);
  assert.equal(base.第一周日均计划, '待补');
});

test('含 OEM 名称、混供、缺生产单位或自有产线冲突均只供核对', () => {
  for (const patch of [
    { transfers: [{ ...product, series: 'OEM汤圆' }] },
    { transfers: [{ ...product, series: '自产+OEM汤圆' }] },
    { products: [product, { ...product, target_base: '乙', transfer_tag: '自产品' }] },
    { transfers: [{ ...product, target_base: '乙' }] },
    { sku_capacity: [link, { ...link, belong_base: '郑州' }] },
    { tunnels: [{ ...tunnel, production_unit: '其他' }] },
  ]) {
    const master = factoryMaster(month, { ...catalog, ...patch });
    const result = factoryPlan([outsourced], [outsourced], null, master);
    assert.equal(result.external.size, 0);
    assert.ok(result.review[0].issue);
    assert.equal(result.review[0].demand, 101);
  }
});

test('同 SKU 已有内部排产、重复需求或缺需求时不追加代工，缺需求不填零', () => {
  const master = factoryMaster(month, catalog);
  for (const rows of [
    [row, { ...outsourced, base: '乙' }],
    [outsourced, outsourced],
    [{ ...outsourced, demand: null }],
  ]) {
    const result = factoryPlan(rows, rows, report, master);
    assert.equal(result.external.size, 0);
    assert.equal(result.national[0].total, rows[0] === row ? 90 : null);
    assert.ok(result.review.every((r) => r.issue));
  }
});

test('系列按独占的分配天数计弹性，同一系列被筛去部分 SKU 时不占整条产能', () => {
  const rows = [row, { ...row, code: 'b', mainPlan: 10 }];
  const data = {
    ...report,
    allocations: [allocation, { ...allocation, code: 'b', quantity: 10 }],
    tunnelSeries: [{ ...component, products: [{ code: 'a' }, { code: 'b' }] }],
  };
  const fields = (selected) => factorySheets(factoryPlan(rows, selected, data))[1].rows[0];
  assert.equal(fields(rows)['月产能弹性（件）'], 8);
  assert.equal(fields(rows)['现有日产能（件）'], 12);
  assert.equal(fields(rows).生产天数, 9);
  assert.equal(fields([row])['月产能弹性（件）'], '待补');
});

test('月计划按实际需求对应的系列分配天数计算日均，四周日均和分厂小计同口径', () => {
  for (const days of [9, 2.5, 0, null, undefined, -1, NaN]) {
    const data = { ...report, tunnelSeries: [{ ...component, days, products: [{ code: 'a' }] }] };
    const sheets = factorySheets(factoryPlan([row], [row], data));
    const expected = days > 0 ? 90 / days : '待补';
    for (const x of [...sheets[1].rows, ...sheets[2].rows]) {
      assert.equal(x.日均计划, expected);
      if (days === 0) assert.equal(x.生产天数, 0);
      for (const w of '一二三四') assert.equal(x['第' + w + '周日均计划'], expected);
      assert.equal(x['每周计划（件）'], 22.5);
    }
  }
});
test('同一隧道的系列按分配天数汇总，平行隧道不累加天数', () => {
  const other = { ...row, code: 'b', series: 'B', mainPlan: 30 };
  const rows = [row, other];
  for (const parallel of [true, false]) {
    const resourceId = parallel ? 'U' : 'T';
    const data = {
      lines: parallel ? [line, { ...line, resourceId, tunnel: '2' }] : [line],
      allocations: [allocation, { ...allocation, resourceId, code: 'b', quantity: 30 }],
      tunnelSeries: [
        { ...component, products: [{ code: 'a' }] },
        { ...component, resourceId, series: 'B', days: 3, products: [{ code: 'b' }] },
      ],
    };
    const sheets = factorySheets(factoryPlan(rows, rows, data));
    for (const x of sheets[2].rows) assert.equal(x.第一周日均计划, parallel ? '待补' : 10);
    assert.deepEqual(
      sheets[1].rows.map((r) => r.日均计划),
      [10, 10],
    );
  }
});

test('同隧道零需求系列缺日产能时，保留可核对的生产天数与日均，整线产能待补', () => {
  const first = { ...component, products: [{ code: 'a' }] };
  const idle = { ...component, series: 'B', days: 0, dailyPieces: null, products: [{ code: 'b' }] };
  const fields = (parts) =>
    factorySheets(factoryPlan([row], [row], { ...report, tunnelSeries: parts }));
  const sheets = fields([first, idle]);
  const detail = sheets[1].rows[0];
  assert.equal(detail.生产天数, 9);
  assert.equal(detail.日均计划, 10);
  assert.equal(detail.第四周日均计划, 10);
  assert.equal(detail['月产能弹性（件）'], 18);
  assert.equal(sheets.at(-1).rows[0]['月产能（件）'], '待补');
  assert.equal(sheets.at(-1).rows[0]['月产能弹性（件）'], '待补');
  const noRate = fields([{ ...first, dailyPieces: null }, idle])[1].rows[0];
  assert.equal(noRate.日均计划, 10);
  assert.equal(noRate['月产能弹性（件）'], '待补');
  assert.equal(fields([first, { ...idle, days: 12 }])[1].rows[0].日均计划, '待补');
  assert.equal(fields([first, { ...idle, products: [{ code: 'a' }] }])[1].rows[0].日均计划, '待补');
});

test('OEM 按当月需求基地筛选，已知零量、转单待核、缺依据不互换', () => {
  const all = [
    { ...row, demand: 100 },
    { ...row, base: '乙', demand: 10, mainPlan: 10 },
  ];
  const details = all.map((r, i) => ({
    ...r,
    oemKind: 'dual',
    oemDemand: i ? 0 : 10,
    oemDemandTons: i ? 0 : 1,
    oemRequest: i ? 0 : 10,
    oemRequestTons: i ? 0 : 1,
  }));
  const selected = factorySheets(factoryPlan(all, [all[1]], { productDetails: details }));
  assert.equal(selected[0].rows[0]['转OEM净需求（件）'], 10);
  assert.equal(selected[0].rows[0]['已知计划（件）'], 100);
  const check = (sheets) => sheets.find((s) => s.name === 'OEM需求核对').rows[0];
  assert.equal(check(selected).状态, '本期无量');
  assert.equal(check(selected).需求件数, 0);
  const conflict = details.map((r) => ({
    ...r,
    oemKind: 'pending',
    oemDemand: null,
    oemDemandTons: null,
    oemRequest: null,
    oemRequestTons: null,
    oemReason: 'OEM与ODM标识重叠',
  }));
  const pending = factorySheets(factoryPlan(all, all, { productDetails: conflict }));
  assert.equal(check(pending).转OEM净需求件数, null);
  assert.equal(check(pending).来源待核记录, 2);
  assert.match(check(pending).状态, /冲突/);
  assert.ok(!pending.some((s) => s.name === 'OEM外部需求明细'));
});

test('分厂与排产共用明确系列前缀，保留日期粒度、空白和全角加号的输入', async () => {
  const { buildPlanSources } = await import('../static/mps/source/plan-inputs.js');
  const sources = {
    products: [{ ...product, stat_period: '2027-01-01', transfer_tag: '自产品' }],
    transfers: [
      {
        ...product,
        stat_period: '2026-12-30',
        transfer_tag: '自产品',
        series: ' 自产 ＋ oem 汤圆',
      },
    ],
    sku_capacity: [],
    tunnels: [],
  };
  const plan = buildPlanSources({ month }, { sources });
  assert.equal(plan.oemCatalogMonth, month);
  assert.equal(plan.oemSources[0].kind, 'dual');
  assert.equal(factoryMaster(month, sources).items[0].kind, 'OEM');
});
