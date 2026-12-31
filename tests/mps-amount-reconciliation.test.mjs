import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileDemandAmounts } from '../static/mps/source/amount-reconciliation.js';
import { sumSourceAmounts } from '../static/mps/source/source-money.js';

test('已读提报金额缺项按0汇总，保留来源缺项计数', () => {
  assert.deepEqual(sumSourceAmounts([{ 金额: '8.20' }, { 金额: '' }], '金额', true), {
    amount: '8.20',
    knownAmount: '8.20',
    missing: 1,
  });
  assert.equal(sumSourceAmounts([{ 金额: '' }], '金额', true).amount, '0.00');
  assert.equal(sumSourceAmounts([], '金额').amount, null);
});

const setup = () => ({
  month: '2026-12',
  products: ['A', 'B', 'C'].map((code) => ({ 产品编码: code, 大类: '汤圆' })),
  productPrices: {
    status: 'ready',
    rows: [
      { 产品编码: 'A', 未税到岸单价: '0.005' },
      { 产品编码: 'B', 未税到岸单价: '0.005' },
    ],
  },
  reportRead: { periods: { '2026-12': { status: 'ready' } } },
  reportAmounts: {
    '2026-12': {
      status: 'ready',
      period: '2026-12',
      rows: [
        {
          月份: '2026-12',
          基地: '郑州',
          产品编码: 'A',
          月初计划金额: '0.01',
          最终计划金额: '0.00',
        },
        { 月份: '2026-12', 基地: '郑州', 产品编码: 'B', 月初计划金额: '', 最终计划金额: '0.00' },
      ],
    },
  },
});
const demand = (code, quantity) => ({
  month: '2026-12',
  base: '郑州',
  code,
  category: '汤圆',
  demand: quantity,
});

test('金额精度逐SKU累加后取两位，并保留源金额缺项', () => {
  const result = reconcileDemandAmounts(setup(), {}, [demand('A', 1), demand('B', 1)]).rows[0];
  assert.equal(result.generatedAmount, '0.01');
  assert.equal(result.difference, '0.01');
  assert.equal(result.initial.amount, null);
  assert.equal(result.initial.knownAmount, '0.01');
  assert.match(result.coverage, /月初金额缺1条/);
});

test('缺价缺量仍保留已知小计，缺基地及池外源金额进入全国并标明覆盖', () => {
  const draft = setup();
  draft.reportAmounts['2026-12'].rows.push(
    { 月份: '2026-12', 基地: '', 产品编码: 'A', 月初计划金额: '2.00', 最终计划金额: '3.00' },
    { 月份: '2026-12', 基地: '郑州', 产品编码: '池外', 月初计划金额: '4.00', 最终计划金额: '5.00' },
  );
  const amounts = reconcileDemandAmounts(draft, {}, [
    demand('A', 0),
    demand('B', null),
    { ...demand('C', 3), category: '未定品类' },
  ]);
  const total = amounts.rows[0];
  assert.equal(total.final.amount, '8.00');
  assert.equal(total.generatedAmount, null);
  assert.equal(total.generatedKnown, '0.00');
  assert.equal(total.difference, null);
  assert.match(total.coverage, /缺价1项/);
  assert.match(total.coverage, /缺量1项/);
  assert.match(total.coverage, /源金额2条无同范围需求/);
  assert.match(total.coverage, /含缺基地源金额/);
  assert.equal(amounts.rows.find((row) => row.category === '未归类').final.amount, '5.00');
  const filtered = reconcileDemandAmounts(
    draft,
    {},
    [demand('A', 0), demand('B', null), demand('C', 3)],
    { base: '郑州', category: '汤圆' },
  );
  assert.deepEqual(filtered.excluded, { count: 2, initial: '6.00', final: '8.00' });
  assert.equal(filtered.rows[0].final.amount, '0.00');
});

test('未来月份或提报刷新失败不复用旧金额；负数与大额小数计算保留精度', () => {
  const draft = setup();
  draft.productPrices.rows = [
    { 产品编码: 'A', 未税到岸单价: '9007199254740992.01' },
    { 产品编码: 'B', 未税到岸单价: '0.004' },
  ];
  const rows = [demand('A', 3), demand('B', -2)];
  const total = reconcileDemandAmounts(draft, {}, rows).rows[0];
  assert.equal(total.generatedAmount, '27021597764222976.02');
  assert.equal(total.difference, '27021597764222976.02');
  draft.reportRead.periods['2026-12'].status = 'error';
  assert.equal(reconcileDemandAmounts(draft, {}, rows).rows[0].final.knownAmount, null);
  const future = reconcileDemandAmounts(draft, {}, rows, { month: '2027-01' });
  assert.equal(future.rows[0].generatedKnown, null);
  assert.equal(future.rows[0].final.knownAmount, null);
});

test('金额仅按当前池编码归属，池外老品金额保留审计且不改源编码', () => {
  const draft = setup();
  draft.products = [
    { 产品编码: 'N1', 大类: '汤圆', 老品编码: 'X' },
    { 产品编码: 'X', 大类: '水饺' },
    { 产品编码: 'A', 大类: '汤圆', 老品编码: 'Z' },
    { 产品编码: 'N2', 大类: '点心', 老品编码: 'Y' },
    { 产品编码: 'N3', 大类: '汤圆', 老品编码: 'Y' },
  ];
  draft.productPrices.rows = [
    { 产品编码: 'X', 未税到岸单价: '10' },
    { 产品编码: 'A', 未税到岸单价: '20' },
  ];
  draft.reportAmounts['2026-12'].rows = ['X', 'Z', 'Y'].map((产品编码, index) => ({
    月份: '2026-12',
    基地: '郑州',
    产品编码,
    月初计划金额: `${index + 1}0.00`,
    最终计划金额: `${index + 1}0.00`,
  }));
  const original = structuredClone(draft.reportAmounts);
  const rows = [{ ...demand('X', 1), category: '水饺' }, demand('A', 1)];
  const amounts = reconcileDemandAmounts(draft, {}, rows);
  assert.equal(amounts.rows[0].final.amount, '60.00');
  assert.equal(amounts.rows[0].missingDemand, 2);
  assert.equal(amounts.rows.find((row) => row.category === '水饺').final.amount, '10.00');
  assert.equal(amounts.rows.find((row) => row.category === '汤圆').final.amount, null);
  assert.equal(amounts.rows.find((row) => row.category === '未归类').final.amount, '50.00');
  assert.deepEqual(draft.reportAmounts, original);
});

test('按月份搜索保留同范围源金额和有效需求差额', () => {
  const draft = setup();
  draft.productPrices.rows = [{ 产品编码: 'A', 未税到岸单价: '2' }];
  draft.reportAmounts['2026-12'].rows = [
    {
      月份: '2026-12',
      基地: '郑州',
      产品编码: 'A',
      月初计划金额: '10.00',
      最终计划金额: '12.00',
    },
  ];
  const total = reconcileDemandAmounts(draft, {}, [demand('A', 10)], { search: '2026-12' }).rows[0];
  assert.equal(total.initial.amount, '10.00');
  assert.equal(total.final.amount, '12.00');
  assert.equal(total.generatedAmount, '20.00');
  assert.equal(total.difference, '8.00');
});

test('单品缺价与零价仅在价格读取成功后按大类估算，原价、源金额和需求不变', () => {
  const draft = setup();
  draft.productPrices.rows = [
    { 产品编码: 'A', 未税到岸单价: '2.25' },
    { 产品编码: 'B', 未税到岸单价: '0.000' },
    { 产品编码: 'C', 未税到岸单价: '' },
  ];
  const rows = [demand('A', 4), demand('B', 2), demand('C', 3), demand('D', 1)];
  const before = structuredClone({ draft, rows });
  const [total, category] = reconcileDemandAmounts(draft, {}, rows).rows;
  for (const item of [total, category]) {
    assert.equal(item.generatedAmount, '489.00');
    assert.equal(item.difference, '489.00');
    assert.equal(item.final.amount, '0.00');
    assert.equal(item.missingPrice, 0);
    assert.match(item.coverage, /大类估算3项（缺价2项，零价1项）/);
  }
  assert.match(category.coverage, /80元\/件/);
  assert.deepEqual({ draft, rows }, before);
  for (const status of ['failed', 'loading', 'unread']) {
    draft.productPrices.status = status;
    const unavailable = reconcileDemandAmounts(draft, {}, rows).rows[0];
    assert.equal(unavailable.generatedKnown, null);
    assert.equal(unavailable.difference, null);
    assert.doesNotMatch(unavailable.coverage, /估算|缺价/);
    if (status === 'failed') assert.match(unavailable.coverage, /单价读取失败/);
  }
});

test('水饺和饺子同价，未列大类不借用相似名称，缺量不计金额', () => {
  const draft = setup();
  draft.productPrices.rows = [{ 产品编码: 'F', 未税到岸单价: '-0.00' }];
  draft.reportAmounts['2026-12'].rows = [];
  const prices = [
    ['休闲', 71],
    ['汤圆', 80],
    ['调理肉制品', 118],
    ['面点', 65],
    ['饺子', 66],
    ['水饺', 66],
    ['饼类', 61],
    ['馄饨', 85],
  ];
  const rows = prices.map(([category], i) => ({ ...demand('SKU' + i, 1), category }));
  const totals = reconcileDemandAmounts(draft, {}, rows).rows;
  assert.equal(totals[0].generatedAmount, '612.00');
  for (const [category, price] of prices)
    assert.equal(totals.find((row) => row.category === category).generatedAmount, price.toFixed(2));
  for (const unknown of ['煎饺', '其他火锅料', '未分类']) {
    const mixed = reconcileDemandAmounts(draft, {}, [
      ...rows,
      { ...demand('F', 1), category: unknown },
      demand('E', null),
    ]).rows[0];
    assert.equal(mixed.generatedAmount, null);
    assert.equal(mixed.generatedKnown, '612.00');
    assert.equal(mixed.missingPrice, 1);
    assert.equal(mixed.missingQuantity, 1);
    assert.match(mixed.coverage, /大类估算8项/);
  }
});

test('价格齐全时仍区分缺基地零金额、老品非零金额与源金额空值，明细按范围导出', () => {
  const draft = setup();
  draft.products[0].老品编码 = '旧';
  const plan = (code, base, amount) => ({
    月份: draft.month,
    基地: base,
    产品编码: code,
    月初计划金额: '0.00',
    最终计划金额: amount,
  });
  draft.reportAmounts[draft.month].rows = [
    plan('A', '', '0.00'),
    plan('旧', '郑州', '5.60'),
    plan('池外', '郑州', ''),
    plan('B', '郑州', '0.00'),
  ];
  const rows = [demand('A', 1), demand('B', 2)];
  const {
    issues,
    rows: [total, soup],
  } = reconcileDemandAmounts(draft, {}, rows);
  assert.equal(total.zeroFinal, 1);
  assert.deepEqual(total.unmatchedFinal, { amount: null, knownAmount: '5.60', missing: 1 });
  assert.equal(soup.difference, null);
  assert.equal(soup.missingPrice, 0);
  assert.equal(soup.missingDemand, 1);
  assert.equal(issues.length, 3);
  assert.match(issues[0].原因, /缺基地/);
  assert.match(issues[1].原因, /老品/);
  assert.match(issues[2].原因, /最终金额缺失/);
  assert.equal(issues[2]['最终计划金额（元）'], '');
  const filtered = reconcileDemandAmounts(draft, {}, rows, { base: '郑州', category: '汤圆' });
  assert.deepEqual(filtered.issues, []);
  assert.equal(filtered.excluded.count, 3);
});

test('未列大类不套价，区分零单价、缺价和缺量，不重复生成大类明细', () => {
  const draft = setup();
  draft.productPrices.rows[0].未税到岸单价 = '0';
  const rows = [demand('A', 0), demand('C', null)].map((row) => ({ ...row, category: '未定品类' }));
  const result = reconcileDemandAmounts(draft, {}, rows);
  assert.equal(result.rows[0].missingPrice, 2);
  assert.equal(result.issues.length, 3);
  assert.match(result.issues[0].原因, /零价/);
  assert.equal(result.issues[0].需求数量, 0);
  assert.match(result.issues[1].原因, /缺量.*缺价/);
  assert.equal(result.issues[1].需求数量, '');
  draft.productPrices.status = 'failed';
  const failed = reconcileDemandAmounts(draft, {}, rows);
  assert.match(failed.issues[0].原因, /读取失败/);
  assert.doesNotMatch(failed.issues[0].原因, /缺价/);
});

test('新增估价只覆盖有效需求缺价或零价，未归类源金额不生成需求，不抵消对账缺口', () => {
  for (const [category, price] of [
    ['蒸煎饺', 66],
    ['火锅料', 118],
    ['鸡调理', 118],
    ['未归类', 70],
    ['水饺', 66],
  ]) {
    const draft = setup();
    draft.products = draft.products.map((p) => ({ ...p, 大类: category }));
    draft.productPrices.rows = [
      { 产品编码: 'A', 未税到岸单价: '3.25' },
      { 产品编码: 'B', 未税到岸单价: '0.00' },
    ];
    draft.reportAmounts[draft.month].rows.push({
      月份: draft.month,
      基地: '',
      产品编码: '池外',
      月初计划金额: '10.00',
      最终计划金额: '12.34',
    });
    const rows = ['A', 'B', 'C'].map((code) => ({ ...demand(code, 2), category }));
    const original = structuredClone({ draft, rows });
    const result = reconcileDemandAmounts(draft, {}, rows);
    const total = result.rows[0];
    assert.equal(total.generatedKnown, (6.5 + 4 * price).toFixed(2));
    assert.equal(total.missingPrice, 0);
    assert.equal(total.missingDemand, 1);
    assert.equal(total.final.amount, '12.34');
    assert.equal(total.difference, null);
    assert.equal(total.generatedAmount, null);
    assert.match(total.coverage, /3[/]3项有效需求已计价.*缺价1项，零价1项/);
    assert.equal(result.issues.length, 2);
    assert.equal(result.issues.at(-1).SKU, '池外');
    assert.equal(result.issues.at(-1).需求数量, '');
    assert.deepEqual({ draft, rows }, original);
    draft.productPrices.status = 'failed';
    assert.equal(reconcileDemandAmounts(draft, {}, rows).rows[0].generatedKnown, null);
  }
});

test('同码异地分别核对现码和大类，异地现码不能遮住本地老品候选', () => {
  const draft = setup();
  draft.products = [
    { 基地: '郑州', 产品编码: 'A', 大类: '汤圆' },
    { 基地: '西南', 产品编码: 'A', 大类: '水饺' },
    { 基地: '西南', 产品编码: '旧', 大类: '水饺' },
    { 基地: '郑州', 产品编码: '新', 大类: '汤圆', 老品编码: '旧' },
  ];
  draft.productPrices.rows = [{ 产品编码: '旧', 未税到岸单价: '100.00' }];
  draft.reportAmounts[draft.month].rows = [
    ['郑州', 'A', '80.00'],
    ['西南', 'A', '66.00'],
    ['郑州', '旧', '15.00'],
    ['郑州', '新', '160.00'],
  ].map(([基地, 产品编码, 金额]) => ({
    月份: draft.month,
    基地,
    产品编码,
    月初计划金额: 金额,
    最终计划金额: 金额,
  }));
  const rows = [
    demand('A', 1),
    { ...demand('A', 1), base: '西南', category: '水饺' },
    demand('新', 2),
  ];
  const view = reconcileDemandAmounts(draft, {}, rows);
  const [total, soup, dumpling, unknown] = view.rows;
  assert.equal(total.generatedKnown, '306.00');
  assert.equal(total.final.amount, '321.00');
  assert.equal(total.difference, null);
  assert.equal(total.missingDemand, 1);
  assert.equal(soup.final.amount, '240.00');
  assert.equal(dumpling.final.amount, '66.00');
  assert.equal(unknown.final.amount, '15.00');
  assert.equal(view.issues.length, 1);
  assert.match(view.issues[0].原因, /候选现码 新，未自动替换/);
  const filtered = reconcileDemandAmounts(draft, {}, [rows[0], rows[2]], {
    base: '郑州',
    category: '汤圆',
  });
  assert.equal(filtered.rows[0].difference, '0.00');
  assert.equal(filtered.excluded.final, '15.00');
});

test('待补按实际清单月份和去重编码说明，已有单价和类别估价均不补造需求', () => {
  const draft = setup();
  draft.productReadPeriod = { targetMonth: draft.month, adoptedMonth: '2026-11' };
  draft.productPeriod = { targetMonth: draft.month, adoptedMonth: draft.month };
  draft.productPrices.rows = [{ 产品编码: '池外', 未税到岸单价: '160.00' }];
  draft.reportAmounts[draft.month].rows = ['郑州', '西南'].map((基地) => ({
    月份: draft.month,
    基地,
    产品编码: '池外',
    月初计划金额: '10.00',
    最终计划金额: '10.00',
  }));
  const view = reconcileDemandAmounts(draft, {}, [demand('A', 2)]);
  assert.match(view.rows[0].coverage, /源金额2条无同范围需求.*1个SKU.*产品清单采用2026-11/);
  assert.equal(view.rows[0].generatedKnown, '160.00');
  assert.equal(view.rows[0].unmatchedFinal.amount, '20.00');
  assert.equal(view.rows[0].difference, null);
  assert.deepEqual(
    view.issues.map((row) => row.需求数量),
    ['', ''],
  );
});
