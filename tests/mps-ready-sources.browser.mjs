import { fiscalRates } from './helpers/mps-fixtures.mjs';
import {
  beginAdjustment,
  saveAdjustment,
  adjustLeaf,
  openCategoryCalculation,
} from './helpers/mps-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, copyFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';
import { expect } from '@playwright/test';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  openMpsProductDetails,
  openMpsCategoryFilter,
} from './helpers/mps-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import { shipmentSourceResponse, shipmentSourceRow } from './helpers/mps-shipment-source.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const record = (id, values) => ({
  ...Object.fromEntries(config.queries[id].columns.map((key) => [key, null])),
  ...values,
});
const products = [
  record('products.detail', {
    product_item: 'G',
    product_item_name: '物料组甲',
    material_code: '',
    material_name: '物料组甲',
    source_rows: 1,
  }),
  ...['A', 'B'].map((code) =>
    record('products.detail', {
      product_item: 'G',
      product_item_name: '物料组甲',
      material_code: code,
      target_base: '郑州',
      material_name: '产品' + code,
      sub_category: '汤圆',
      series: '系列甲',
      responsible_item: '汤圆',
      source_rows: 1,
      replacement_material_code: null,
      replacement_product: null,
    }),
  ),
];
function fixture({ queryId, parameters }) {
  let rows = [];
  if (queryId.startsWith('products.'))
    rows = products.map((row) => ({ ...row, stat_period: parameters.month ?? '2026-11' }));
  if (queryId.startsWith('facts.report'))
    rows = ['A', 'B'].map((code, index) =>
      record('facts.report', {
        belong_base: '郑州',
        material_code: code,
        plannum_total: index ? 30 : 10,
        allnum_total: index ? 60 : 20,
      }),
    );
  if (queryId.startsWith('facts.factory-actual'))
    rows = ['A', 'B'].map((material_code) =>
      record('facts.factory-actual', {
        belong_base: '郑州',
        material_code,
        material_name: '产品' + material_code,
        product_categ_name: '汤圆',
        material_group_name: '物料组甲',
        factory_qty: 20,
        gift_qty: 1,
      }),
    );
  if (queryId.startsWith('facts.plan-quantity'))
    rows = ['A', 'B'].map((material_code, index) =>
      record('facts.plan-quantity', {
        belong_base: '郑州',
        material_code,
        plan_qty_total: index ? 30 : 10,
        known_plan_qty_total: index ? 30 : 10,
        source_plan_qty_total: index ? 30 : 10,
        source_date_start: '20260101',
        source_date_end: '20261231',
        source_rows: 1,
        missing_rows: 0,
        duplicate_rows: 0,
      }),
    );
  if (queryId === 'facts.history' || queryId === 'facts.history-annual')
    rows = ['A', 'B'].map((code) =>
      record(queryId, {
        'agents_scm_cust_deliv_daily_di.belong_base': '郑州',
        'agents_scm_cust_deliv_daily_di.material_code': code,
        'agents_scm_cust_deliv_daily_di.material_name': '产品' + code,
        'agents_scm_cust_deliv_daily_di.product_categ_name': '汤圆',
        'agents_scm_cust_deliv_daily_di.material_group_name': '物料组甲',
        'agents_scm_cust_deliv_daily_di.act_dl_qty_total': 20,
        'agents_scm_cust_deliv_daily_di.act_dl_qty_all_total': 21,
      }),
    );
  if (queryId.startsWith('annual-pool.'))
    rows = ['2026-11', '2026-12', '2027-01'].map((stat_month, index) =>
      record('annual-pool.detail', {
        belong_base: '郑州',
        material_code: 'A',
        sub_category: '汤圆',
        stat_month,
        source_rows: 1,
        missing_qty: 0,
        duplicate_rows: 0,
        demand_qty: 100 * (index + 1),
      }),
    );
  if (queryId.startsWith('history-rate.'))
    return fiscalRates(config, { queryId, parameters }, '汤圆', '郑州', [
      [
        '物料组甲',
        1,
        [
          ['A', 0.5],
          ['B', 0.5],
        ],
      ],
    ]);
  if (queryId.startsWith('plan-rate.'))
    rows = ['大类+物料组', '物料组+产品', '基地+产品'].map((dimension_type, index) =>
      record('plan-rate.detail', {
        dimension_type,
        stat_month: parameters.months[0],
        belong_base: index === 2 ? '郑州' : null,
        category_name: index === 0 ? '汤圆' : null,
        material_group_name: index !== 2 ? '物料组甲' : null,
        material_code: index ? 'A' : null,
        product_name: index ? '产品A' : null,
        dimension_allnum: 25,
        parent_allnum: 100,
        dimension_rate: '0.250000000000',
      }),
    );
  if (queryId.startsWith('category-history.'))
    rows = parameters.months.map((month) =>
      record('category-history.detail', {
        dimension_type: '基地+产品',
        stat_month: month,
        belong_base: '郑州',
        dimension_value: 'A',
        dimension_act_dl_qty: 100,
        last_year_dimension_act_dl_qty: 90,
        last_month_dimension_act_dl_qty: 80,
        national_dimension_fiscal_act_dl_qty: 999999,
        base_fiscal_act_dl_qty: 1000,
        fiscal_year: `${Number(month.slice(0, 4)) - (Number(month.slice(4)) < 7 ? 1 : 0)}财年`,
        source_rows: 1,
      }),
    );
  if (queryId.startsWith('delivery.'))
    rows = [
      record('delivery.detail', {
        dimension_type: '基地+大类',
        stat_month: parameters.months[0].replace('-', ''),
        belong_base: '郑州',
        dimension_value: '汤圆',
        dimension_act_dl_qty: 100,
        last_year_stat_month: '202210',
        last_year_dimension_act_dl_qty: 90,
        year_on_year_rate: '0.111111111111',
        last_month_stat_month: '202309',
        last_month_dimension_act_dl_qty: 80,
        month_on_month_rate: '0.25',
        national_dimension_fiscal_act_dl_qty: 1000,
        dimension_act_dl_qty_rate: '0.1',
        fiscal_year: '源财年',
        source_rows: 1,
      }),
    ];
  const count = queryId.endsWith('.count');
  return {
    rows: count
      ? [{ total: rows.length }]
      : rows.slice(
          parameters.offset ?? 0,
          (parameters.offset ?? 0) + (parameters.page_size ?? 200),
        ),
    returnedColumns: count ? ['total'] : config.queries[queryId].columns,
    rejectedColumns: [],
    configVersion: 'ready-fixture',
    totalRowCount: rows.length,
    offset: parameters.offset ?? 0,
    hasMorePages: (parameters.offset ?? 0) + (parameters.page_size ?? 200) < rows.length,
    dataStatus: queryId === 'facts.history' ? 'partial' : 'ok',
    warnings: queryId === 'facts.history' ? [{ code: 'METRIC_VALUE_UNAVAILABLE' }] : [],
  };
}
async function version(frame, month = '2026-10') {
  await frame
    .locator('body')
    .page()
    .clock.setFixedTime(new Date(`${month}-15T12:00:00+08:00`));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
}

for (const saveData of [false, true]) {
  test(`首屏只查询当前提报，后续步骤和收起的明细按需读取，节流模式为 ${saveData}`, async (t) => {
    const history = Promise.withResolvers();
    t.after(() => history.resolve());
    const { frame, calls } = await mpsPage(
      t,
      config,
      async (query) => {
        if (query.queryId === 'category-history.detail') await history.promise;
        return (
          shipmentSourceResponse(
            config,
            query,
            ['A', 'B'].map((material_code) => shipmentSourceRow({ material_code, shipped: 160 })),
            query.parameters.month === '2026-10-01' ? '2026-10-31' : '2026-11-14',
          ) ?? fixture(query)
        );
      },
      {
        time: '2026-11-15T12:00:00+08:00',
        beforeOpen: (page) =>
          page.addInitScript((saveData) => {
            Object.defineProperties(navigator, {
              hardwareConcurrency: { value: 8 },
              deviceMemory: { value: 8 },
              connection: { value: { saveData, effectiveType: '4g', rtt: 40, downlink: 20 } },
            });
          }, saveData),
      },
    );
    const attempts = () =>
      calls.filter((call) => call.queryId === 'inventory-targets.count').length;
    const reportMonths = () => [
      ...new Set(
        calls
          .filter((call) => call.queryId === 'facts.report')
          .map((call) => call.parameters.month),
      ),
    ];
    const longHistory = () =>
      calls.some(
        (call) => call.queryId === 'facts.history' && call.parameters.month === '2026-01-01',
      );
    const deliveryReads = () => calls.filter((call) => call.queryId === 'delivery.detail').length;
    const progress = frame.getByRole('region', { name: '数据加载进度' });
    await expect(progress.getByRole('progressbar')).toBeVisible();
    await expect
      .poll(() => calls.some((call) => call.queryId === 'category-history.detail'))
      .toBe(true);
    history.resolve();
    await expect(progress.getByRole('status').first()).toContainText('数据已核对');
    await expect(progress.getByRole('progressbar')).toHaveCount(0);
    assert.deepEqual(reportMonths(), ['2026-11-01']);
    assert.equal(longHistory(), false);
    assert.equal(attempts(), 0);
    assert.equal(deliveryReads(), 0);
    await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
    await expect(frame.getByRole('heading', { name: '本月预估发货', level: 1 })).toBeVisible();
    assert.deepEqual(reportMonths(), ['2026-11-01']);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
    await expect.poll(reportMonths).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    await expect.poll(longHistory).toBe(true);
    assert.equal(attempts(), 0);
    await frame.locator('.ap-page-tab').filter({ hasText: '约束与配置' }).click();
    await expect.poll(attempts).toBe(2);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    assert.equal(deliveryReads(), 0);
    await frame
      .getByRole('region', { name: '基地多维发货指标' })
      .locator('summary')
      .first()
      .click();
    await expect.poll(deliveryReads).toBe(1);
    assert.equal(attempts(), 2);
  });
}

test('product replacement fields retain source columns and explain combined history without base names', async (t) => {
  const { frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId.startsWith('products.'))
      result.rows = result.rows.map((row) =>
        row.material_code === 'A'
          ? { ...row, replacement_material_code: 'REPLACE', replacement_product: '源替换品' }
          : row,
      );
    return result;
  });
  const section = await openMpsProductDetails(frame);
  await expect(section.getByRole('columnheader', { name: '基地名称', exact: true })).toHaveCount(0);
  await expect(section).not.toContainText('源标签：汤圆');
  await expect(section.getByRole('button', { name: /^查看源字段/ })).toHaveCount(0);
  await expect(
    section.getByRole('columnheader', { name: '物料组名称', exact: true }),
  ).toBeVisible();
  const parent = section.locator('tbody tr').filter({
    has: frame.getByRole('button', { name: '查看物料组 G 的2个SKU', exact: true }),
  });
  await expect(parent).toContainText('汤圆');
  await section.getByRole('button', { name: '查看物料组 G 的2个SKU', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '产品源字段与物料组SKU', exact: true });
  await expect(dialog).toContainText('源替换物料编码');
  await expect(dialog).toContainText('REPLACE');
  await expect(dialog).toContainText('产品A');
  await expect(dialog).toContainText('产品B');
  await expect(dialog).toContainText(
    '替换物料编码、替换品名称分别读取源表的替换编码及替换品名称。',
  );
  await expect(dialog).toContainText('历史合计量＝同基地当前SKU自身历史量＋替换品历史量×替换系数');
  await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const child = section
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: /^(?:常规\s*)?A$/ }) });
  await expect(child.locator('td').nth(6)).toHaveText('REPLACE');
  await expect(child.locator('td').nth(7)).toHaveText('源替换品');
});

test('historical shares reuse the existing computation while final category demand remains unavailable', async (t) => {
  const { page, frame } = await mpsPage(t, config, fixture);
  await version(frame);
  const region = frame.getByRole('region', { name: '系统派生口径参数' });
  const card = region
    .locator('section')
    .filter({ has: frame.getByRole('heading', { name: '去年发运占比', exact: true }) });
  await expect(card).toContainText('2 / 2 条可计算');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '去年发运占比 · 源值核对', exact: true });
  await expect(dialog).toContainText('100.00%');
  await expect(dialog.getByRole('columnheader', { name: '物料组编码', exact: true })).toBeVisible();
  await expect(dialog).toContainText('50.00%');
  const waiting = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
  const csv = await mpsDownloadText(await (await waiting).path());
  assert.match(csv, /,1,0\.5,/);
  assert.doesNotMatch(csv, /\d+\.\d+%/);
  await expect(dialog.getByRole('button', { name: /^关闭(?:弹窗)?$/ })).toHaveCount(1);
  await expect(dialog.locator('.dc-dialog-footer').getByRole('button')).toHaveText('下载源值');
  await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await expect(
    frame
      .getByRole('region', { name: '大类预估需求数量', exact: true })
      .getByRole('columnheader', { name: '27-1 库存参考', exact: true }),
  ).toBeVisible();
});

test('source checks read allnum planned pieces for the same explicit window in both evaluation modes', async (t) => {
  const { frame, calls } = await mpsPage(t, config, fixture);
  await version(frame, '2026-11');
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const heading = section.locator('.dc-card-head');
  await expect(heading).toContainText('26-7 至 26-9');
  await expect(heading.getByRole('button', { name: '下载源值核对', exact: true })).toBeVisible();
  await expect(section.locator('.mps-download')).toHaveCount(1);
  const headers = section.getByRole('columnheader');
  for (const [index, name] of [
    '26-9\n发货',
    '26-7–26-9\n发货合计',
    '26-7–26-9\n计划量',
    '26-7–26-9\n历史发货占比合计',
  ].entries())
    await expect.poll(() => headers.nth(index + 1).innerText()).toBe(name);
  const row = section
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
  await expect(row).toContainText('100.00%');
  await expect(row.locator('td').nth(1)).toHaveText('40');
  await expect(row.locator('td').nth(2)).toHaveText('120');
  await expect(row.locator('td').nth(3)).toHaveText('120');
  const national = section.locator('tbody tr').first();
  await expect(national.locator('td').first()).toHaveText('全国');
  await expect(national.locator('td').nth(2)).toHaveText('120');
  await expect(national.locator('td').nth(3)).toHaveText('120');
  await expect(national.locator('td').nth(4)).toHaveText('25.00%');
  await expect(national.locator('td').nth(5)).toHaveText('480');
  await expect(national.locator('td').nth(6)).toHaveText('100.00%');

  for (const month of ['2026-07-01', '2026-08-01', '2026-09-01'])
    assert(
      calls.some(
        (call) => call.queryId === 'facts.plan-quantity' && call.parameters.month === month,
      ),
    );
  await frame.getByLabel('提报口径', { exact: true }).selectOption('adjust');
  await expect(section.locator('.dc-card-head')).toContainText('至 26-10');
  for (const [index, name] of [
    '26-10\n发货',
    '26-8–26-10\n发货合计',
    '26-8–26-10\n计划量',
    '26-8–26-10\n历史发货占比合计',
  ].entries())
    await expect.poll(() => headers.nth(index + 1).innerText()).toBe(name);
  await expect(row.locator('td').nth(3)).toHaveText('120');
  await expect(row).toContainText('100.00%');
  await expect(section).toContainText('26-8 至 26-10');
  await expect(section.getByRole('columnheader', { name: '核对说明' })).toHaveCount(0);
  await expect(section).not.toContainText('BI实绩与计划量按所示三个月核对');
});

test('missing recent plans preserve the independent annual estimate and disclose the monthly dependency', async (t) => {
  const { frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    return query.queryId === 'facts.plan-quantity'
      ? { ...result, rows: [], totalRowCount: 0, hasMorePages: false }
      : result;
  });
  await version(frame, '2026-11');
  const basic = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const row = basic.locator('tbody tr').first();
  await expect(row.locator('td').nth(2)).toHaveText('120');
  await expect(row.locator('td').nth(5)).toHaveText('480');
  await expect(row.locator('td').nth(6)).toHaveText('-');
  await openCategoryCalculation(frame);
  const calculation = frame.getByRole('region', { name: '逐月测算', exact: true });
  await expect(
    frame
      .getByRole('region', { name: '大类预估需求数量', exact: true })
      .getByRole('row')
      .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) })
      .locator('.dc-demand-amount')
      .first(),
  ).toHaveAttribute('title', /2026-07至2026-09 计划量缺失或不完整/);
  await expect(calculation.locator('tbody tr').first().locator('td').nth(6)).toHaveText('40');
});

test('nationwide source checks accept base-free plan quantities while retaining missing-code, duplicate and missing-quantity anomalies', async (t) => {
  let invalid = false;
  const { page, frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'facts.plan-quantity.count' && invalid)
      return { ...result, rows: [{ total: 3 }] };
    if (query.queryId !== 'facts.plan-quantity') return result;
    result.rows.forEach((row, index) => {
      row.belong_base = '';
      row.plan_qty_total = invalid ? null : index ? 0 : 20;
      row.known_plan_qty_total = index ? 0 : 20;
      row.source_plan_qty_total = index ? 0 : 20;
      row.duplicate_rows = invalid && !index ? 2 : 0;
      row.source_rows = invalid && !index ? 2 : 1;
      row.missing_rows = invalid && index ? 1 : 0;
    });
    if (invalid)
      result.rows.push(
        record('facts.plan-quantity', {
          belong_base: '',
          material_code: '',
          plan_qty_total: 5,
          known_plan_qty_total: 5,
          source_plan_qty_total: 5,
          source_rows: 1,
          duplicate_rows: 0,
          missing_rows: 0,
        }),
      );
    return { ...result, totalRowCount: result.rows.length };
  });
  await version(frame, '2026-11');
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '有基地产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列甲,G,,\n郑州,B,产品乙,汤圆,系列甲,G,,',
    ),
  });
  const source = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const category = source.locator('tbody tr').filter({
    has: frame.getByRole('cell', { name: '汤圆', exact: true }),
  });
  await expect(category.locator('td').nth(3)).toHaveText('60');
  await expect(category.locator('td').nth(6)).toHaveText('200.00%');
  await expect(category).not.toContainText('缺基地');
  const exportRows = async (sheet) => {
    const pending = page.waitForEvent('download');
    await source.getByRole('button', { name: '下载源值核对', exact: true }).click();
    const text = await mpsDownloadText(await (await pending).path(), sheet);
    const book = XLSX.read(text, { type: 'string', raw: true });
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  };
  const checks = await exportRows('月度核对');
  assert.equal(checks.length, 3);
  assert(checks.every((row) => row['计划源数量'] === '20' && row['核对比值'] === '2'));
  const valid = (await exportRows('来源明细')).filter((row) => row['来源'] === '计划量');
  assert.equal(valid.length, 6);
  assert(valid.every((row) => !row['基地'] && !row['原因']));
  assert.equal(valid.filter((row) => row['产品编码'] === 'B' && row['计划数量'] === '0').length, 3);
  invalid = true;
  await source.getByRole('button', { name: '读取三月源值', exact: true }).click();
  await expect(category.locator('td').nth(6)).toHaveText('-');
  await expect(category).toContainText('计划来源六维业务键重复');
  await expect(category).toContainText('计划数量缺失');
  const incomplete = (await exportRows('来源明细')).filter((row) => row['来源'] === '计划量');
  assert.equal(incomplete.length, 9);
  assert.equal(
    incomplete.filter((row) => !row['产品编码'] && row['原因'] === '不在当前产品池；缺物料编码')
      .length,
    3,
  );
  assert.equal(
    incomplete.filter(
      (row) => row['产品编码'] === 'A' && !row['计划数量'] && row['重复键条数'] === '2',
    ).length,
    3,
  );
  assert.equal(
    incomplete.filter(
      (row) => row['产品编码'] === 'B' && !row['计划数量'] && row['缺数量条数'] === '1',
    ).length,
    3,
  );
});

test('three-year cards read complete historical periods and disclose the valid years of the mean', async (t) => {
  const { frame, calls } = await mpsPage(t, config, fixture);
  await version(frame);
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  const region = frame.getByRole('region', { name: '系统派生口径参数' });
  const card = region
    .locator('section')
    .filter({ has: frame.getByRole('heading', { name: '三年同比', exact: true }) });
  await expect(card).toContainText('8 / 8 项可计算');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '三年同比 · 源值核对', exact: true });
  for (const year of [2023, 2024, 2025]) {
    await expect(dialog).toContainText(String(year).slice(-2) + '-10');
    assert(
      calls.some(
        (call) =>
          call.queryId === 'category-history.detail' &&
          call.parameters.months.includes(year + '10'),
      ),
    );
  }
  await expect(
    dialog
      .getByRole('table')
      .filter({ has: frame.getByRole('columnheader', { name: '同比有效年份', exact: true }) })
      .locator('tbody tr')
      .first()
      .locator('td')
      .nth(2),
  ).toHaveText('1');
  await expect(dialog).toContainText('等权平均');
  await expect(dialog).toContainText('2025、2024、2023（3年）');
  await expect(dialog).toContainText('22-10');
  await expect(dialog).toContainText('3/3组 · 三年齐备');
  for (const label of ['分子年月', '分母年月', '分子数量', '分母数量', '参与平均', '排除原因'])
    await expect(dialog.getByRole('columnheader', { name: label, exact: true })).toBeVisible();
});

test('three-year yoy preview and downloads contain only yoy values and their basis', async (t) => {
  const { page, frame } = await mpsPage(t, config, fixture);
  await version(frame);
  const card = frame.locator('section.dc-parameter').filter({
    has: frame.getByRole('heading', { name: '三年同比', exact: true }),
  });
  await expect(card).toContainText('8 / 8 项可计算');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '三年同比 · 源值核对', exact: true });
  for (const label of [
    '三年环比系数',
    '三年月占比',
    '上月发货数量',
    '环比增长率',
    '月发货占财年比例',
  ])
    await expect(dialog.getByRole('columnheader', { name: label, exact: true })).toHaveCount(0);
  await expect(
    dialog.getByRole('columnheader', { name: '同比有效年份', exact: true }),
  ).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
  const csv = await mpsDownloadText(await (await downloaded).path());
  assert.match(csv, /上年同期发货数量/);
  assert.doesNotMatch(csv, /上月|环比|财年/);
});

test('mom and monthly-share previews keep their own basis, filters, pagination and downloads', async (t) => {
  const scopedConfig = structuredClone(config);
  scopedConfig.queries['category-history.detail'].grain.push('belong_base');
  const { page, frame } = await mpsPage(t, scopedConfig, (query) => {
    const result = fixture(query);
    if (query.queryId === 'products.detail') {
      result.rows.push({
        ...result.rows.find((row) => row.material_code === 'A'),
        target_base: '乙',
      });
      result.totalRowCount = result.rows.length;
    }
    if (query.queryId === 'products.count') {
      result.rows[0].total += 1;
      result.totalRowCount += 1;
    }
    if (query.queryId === 'category-history.detail') {
      result.rows = result.rows.flatMap((row) => [
        row,
        {
          ...row,
          belong_base: '乙',
          dimension_act_dl_qty: 200,
          last_month_dimension_act_dl_qty: 50,
        },
      ]);
      result.totalRowCount = result.rows.length;
    }
    if (query.queryId === 'category-history.count') {
      result.rows[0].total *= 2;
      result.totalRowCount *= 2;
    }
    return result;
  });
  await version(frame);
  for (const [name, coefficient, basisLabel, expected, displayed, omitted] of [
    ['三年环比', '三年环比系数', '环比系数', 1, '1.00', /同比|占比|财年/],
    ['三年该月占比', '三年月占比', '月占比', 1 / 36, '2.78%', /同比|环比|上月/],
  ]) {
    const card = frame.locator('section.dc-parameter').filter({
      has: frame.getByRole('heading', { name, exact: true }),
    });
    await expect(card).toContainText('原值已读取');
    await card.getByRole('button', { name: '预览', exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: name + ' · 源值核对', exact: true });
    if (name === '三年该月占比')
      await expect(dialog.getByLabel('历史指标基地', { exact: true })).toHaveValue('郑州');
    await dialog.getByLabel('历史指标基地', { exact: true }).selectOption('');
    await expect(dialog.getByRole('columnheader', { name: '同比系数', exact: true })).toHaveCount(
      0,
    );
    const headers = await dialog.getByRole('columnheader').allTextContents();
    assert.doesNotMatch(headers.join(','), omitted);
    const sourceTable = dialog.getByRole('table').filter({
      has: frame.getByRole('columnheader', { name: '维度类型', exact: true }),
    });
    await expect(sourceTable.locator('tbody tr')).toHaveCount(25);
    await dialog.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(sourceTable.locator('tbody tr')).toHaveCount(23);
    const allDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
    const allBook = XLSX.read(await readFile(await (await allDownload).path()), { type: 'buffer' });
    assert.equal(XLSX.utils.sheet_to_json(allBook.Sheets[allBook.SheetNames[0]]).length, 48);
    await dialog.getByLabel('历史指标基地', { exact: true }).selectOption('郑州');
    await expect(dialog).toContainText('第1/1页 · 共24条');
    const summary = dialog.getByRole('table').filter({
      has: frame.getByRole('columnheader', { name: coefficient, exact: true }),
    });
    await expect(summary.locator('tbody tr').first()).toContainText(displayed);
    const basis = dialog.getByRole('table').filter({
      has: frame.getByRole('columnheader', { name: basisLabel, exact: true }),
    });
    await expect(basis.locator('tbody tr').first()).toContainText(String(expected));
    const resultDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
    const resultFile = await (await resultDownload).path();
    const resultCsv = await mpsDownloadText(resultFile, '指标结果');
    assert.match(resultCsv, new RegExp(name === '三年环比' ? '1' : '0.027777778'));
    assert.doesNotMatch(resultCsv, omitted);
    const basisBook = XLSX.read(await readFile(resultFile), { type: 'buffer' });
    assert.deepEqual(basisBook.SheetNames, ['来源明细', '指标结果', '分子分母']);
    const basisRows = XLSX.utils.sheet_to_json(basisBook.Sheets['分子分母']);
    assert.equal(basisRows.length, 24);
    assert.equal(basisRows[0]['分子数量'], 100);
    assert.equal(basisRows[0]['分母数量'], name === '三年环比' ? 100 : 3600);
    assert.equal(basisRows[0][basisLabel], expected);
    const sourceDownload = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
    const csv = await mpsDownloadText(await (await sourceDownload).path());
    assert.match(csv, /郑州/);
    assert.doesNotMatch(csv, /乙/);
    assert.doesNotMatch(csv, omitted);
    await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  }
});

test('failed source-check refresh retracts old comparisons instead of leaving an earlier ratio visible', async (t) => {
  let deny = false;
  const { frame } = await mpsPage(t, config, (query) => {
    if (deny && query.queryId === 'facts.plan-quantity') throw Error('SOURCE_READ_DENIED');
    return fixture(query);
  });
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await section.getByRole('button', { name: '读取三月源值', exact: true }).click();
  await expect(section).toContainText('100.00%');
  deny = true;
  await section.getByRole('button', { name: '读取三月源值', exact: true }).click();
  await expect(section.getByRole('alert')).toContainText('数据读取失败');
  await expect(section).not.toContainText('100.00%');
  const row = section
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
  await expect(row.locator('td').nth(2)).toHaveText('120');
  await expect(row.locator('td').nth(3)).toHaveText('-');
});

test('历史窗口读取失败时保留已读窗口，来源重读只读取失败窗口', async (t) => {
  let unavailable = true;
  const { frame, calls } = await mpsPage(t, config, (query) => {
    if (
      unavailable &&
      query.queryId.startsWith('category-history.') &&
      query.parameters.months.includes('202310')
    )
      throw Error('HISTORICAL_YEAR_UNAVAILABLE');
    return fixture(query);
  });
  await version(frame);
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  const card = frame
    .getByRole('region', { name: '系统派生口径参数' })
    .locator('section')
    .filter({ has: frame.getByRole('heading', { name: '三年同比', exact: true }) });
  await expect(card).toContainText('部分原值已读取');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '三年同比 · 源值核对', exact: true });
  await expect(dialog).toContainText('24-10');
  await expect(dialog).toContainText('25-10');
  await expect(dialog).toContainText('共24条');
  await expect(dialog).toContainText('2025（1年）');
  await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const readAfter = calls.length;
  unavailable = false;
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  await expect(card).toContainText(/\d+ \/ \d+ 项可计算/);
  await expect(card).not.toContainText('部分原值已读取');
  const historyRequests = calls
    .slice(readAfter)
    .filter(({ queryId }) => queryId.startsWith('category-history.'));
  assert(historyRequests.length > 0);
  assert(historyRequests.every(({ parameters }) => parameters.months.includes('202310')));
});

test('大类测算展示同环比异常及替代值，基地发货源异常仅随指标下载', async (t) => {
  const { frame, page } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'category-history.detail')
      for (const row of result.rows)
        if (row.stat_month === '202510') {
          row.dimension_act_dl_qty = 1;
          row.last_month_dimension_act_dl_qty = 100;
          row.month_on_month_rate = 99;
        }
    if (query.queryId === 'delivery.detail')
      Object.assign(result.rows[0], {
        last_year_dimension_act_dl_qty: -9,
        year_on_year_rate: '-126.7778',
      });
    return result;
  });
  await version(frame, '2026-11');
  const anomalyReport = frame.locator('details[aria-label="同比环比异常报告"]:visible');
  await expect(anomalyReport.locator('summary')).toContainText('同比环比异常报告');
  await anomalyReport.locator('summary').click();
  await expect(anomalyReport).toContainText('试算倍率用1');
  const download = anomalyReport.getByRole('button', { name: '下载同比环比异常报告' });
  await expect(download).toHaveClass(/mps-download/);
  await expect(
    anomalyReport.getByRole('columnheader', { name: '评估版本', exact: true }),
  ).toHaveCount(0);
  await expect(anomalyReport.getByText('预览前25条', { exact: false })).toHaveCount(0);
  const sameRow = await anomalyReport.evaluate((node) => {
    const title = node.querySelector('summary').getBoundingClientRect();
    const action = node.querySelector('.mps-download').getBoundingClientRect();
    return action.top >= title.top && action.bottom <= title.bottom;
  });
  assert.equal(sameRow, true);
  const waiting = page.waitForEvent('download');
  await download.click();
  await expect(anomalyReport).toHaveAttribute('open', '');
  const csv = await mpsDownloadText(await (await waiting).path());
  assert.match(csv, /原增长率.*采用增长率.*计算倍率.*采用月份/);
  assert.match(csv, /2025-11.*历史环比.*99,0,1,,/);
  const delivery = frame.getByRole('region', { name: '基地多维发货指标', exact: true });
  await delivery.locator('details > summary').click();
  await expect(
    delivery.getByRole('columnheader', { name: '同比增长率', exact: true }),
  ).toBeVisible();
  await expect(delivery.getByRole('columnheader', { name: '增幅异常', exact: true })).toHaveCount(
    0,
  );
  await expect(delivery.locator('details[aria-label="同比环比异常报告"]')).toHaveCount(0);
  const waitingDelivery = page.waitForEvent('download');
  await delivery.getByRole('button', { name: '下载当前指标', exact: true }).click();
  const deliveryCsv = await mpsDownloadText(await (await waitingDelivery).path());
  assert.match(deliveryCsv, /同比增长率.*增幅异常/);
  assert.match(deliveryCsv, /-126\.7778.*同比：基期为零或负数/);
});

test('identity reset cancels pending source checks even when the replacement draft reuses local-1', async (t) => {
  let release,
    held = false,
    completed = false;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  const { page, frame } = await mpsPage(t, config, async (query) => {
    if (!held && query.queryId === 'facts.plan-quantity') {
      held = true;
      await pending;
      completed = true;
    }
    return fixture(query);
  });
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await expect.poll(() => held).toBe(true);
  await frame
    .locator('body')
    .evaluate(() => window.dispatchEvent(new Event('gea-identity-changed')));
  release();
  await expect.poll(() => completed).toBe(true);
  await expect(section).toHaveCount(0);
  await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
  await expect(section).toContainText('100.00%');
  await expect(section).not.toContainText('尚未读取核对窗口');
});

test('identity and page lifecycle resets pause sources until the owned view restores', async (t) => {
  const { page, frame, calls } = await mpsPage(t, config, fixture);
  const productsSection = frame.getByRole('region', { name: '产品明细', exact: true });
  await expect(productsSection).toContainText('3 个产品');
  const checks = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const sources = ['products.detail', 'annual-pool.count', 'facts.report', 'facts.plan-quantity'];
  for (const event of ['gea-identity-changed', 'gea-session-changing', 'pagehide']) {
    await expect
      .poll(() => sources.filter((queryId) => !calls.some((call) => call.queryId === queryId)))
      .toEqual([]);
    await expect(checks).toContainText('100.00%');
    await expect(checks.getByRole('button', { name: '读取三月源值', exact: true })).toBeEnabled();
    const before = new Map(
      sources.map((queryId) => [queryId, calls.filter((call) => call.queryId === queryId).length]),
    );
    await frame.locator('body').evaluate((_element, name) => {
      window.lifecycleSqlStarts = [];
      const send = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (message, ...args) {
        if (message?.type === 'request' && message.method === 'sql')
          window.lifecycleSqlStarts.push(message.parameters.queryId);
        return send.call(this, message, ...args);
      };
      window.dispatchEvent(new Event(name));
    }, event);
    await expect(productsSection).toHaveCount(0);
    await frame
      .locator('body')
      .evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    assert.deepEqual(await frame.locator('body').evaluate(() => window.lifecycleSqlStarts), []);
    await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
    await expect(productsSection).toContainText('3 个产品', { timeout: 1500 });
    await expect
      .poll(() => ({
        event,
        missing: sources.filter(
          (queryId) =>
            calls.filter((call) => call.queryId === queryId).length <= before.get(queryId),
        ),
      }))
      .toEqual({ event, missing: [] });
  }
});

test('first-page sources resume when the business channel reconnects after an identity change', async (t) => {
  const { page, frame } = await mpsPage(t, config, fixture);
  const section = frame.getByRole('region', { name: '产品明细', exact: true });
  await expect(section).toContainText('3 个产品');
  await page.evaluate(() => window.mpsPort.postMessage({ type: 'identity-changed' }));
  await expect(section).toHaveCount(0);
  await page.evaluate(() =>
    window.mpsPort.postMessage({
      type: 'context',
      context: { session: 'fixture-restored-session', plugin: 'inventory-mps' },
    }),
  );
  await expect(section).toContainText('3 个产品', { timeout: 1500 });
});

test('工厂仓实绩保留小数，下载保留源值与评估版本', async (t) => {
  const { page, frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'facts.factory-actual')
      result.rows.forEach((row, index) => {
        row.factory_qty = index ? 20.5 : 20.25;
      });
    return result;
  });
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await section.getByRole('button', { name: '读取三月源值', exact: true }).click();
  const row = section
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
  await expect(row.locator('td').nth(1)).toHaveText('40.75');
  const waiting = page.waitForEvent('download');
  await section.getByRole('button', { name: '下载源值核对', exact: true }).click();
  const csv = await mpsDownloadText(await (await waiting).path());
  assert.match(csv, /评估版本,评估月份,源月份/);
  assert.match(csv, /,汤圆,40\.75,40,,,1\.01875/);
  assert.doesNotMatch(csv, /计划量口径|核对说明/);
});

test('entering demand confirmation reads the three-month source check without a separate click', async (t) => {
  const { frame } = await mpsPage(t, config, fixture);
  await version(frame);
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const row = section
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
  await expect(row.locator('td').nth(2)).toHaveText('120');
});

test('从发货步骤恢复时先读取发货所需数据，进入需求步骤才读历史和提报核对', async (t) => {
  const { frame, calls } = await mpsPage(t, config, fixture, { startAtShipment: true });
  const requested = (id) => calls.some(({ queryId }) => queryId === id);
  const demandQueries = ['facts.history-annual', 'facts.plan-quantity', 'category-history.detail'];
  await expect.poll(() => requested('products.detail')).toBe(true);
  assert.deepEqual(demandQueries.filter(requested), []);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect.poll(() => demandQueries.filter(requested)).toEqual(demandQueries);
});

test('sales plan share card rebuilds three dimensions using current material-group codes', async (t) => {
  const { page, frame, calls } = await mpsPage(t, config, fixture);
  await version(frame);
  const card = frame.getByRole('region', { name: '销售提报占比', exact: true });
  await card.getByRole('heading').scrollIntoViewIfNeeded();
  await expect(card).toContainText('3 条源记录');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '销售提报占比 · 当前物料组核对', exact: true });
  await expect(dialog).toContainText('100.00%');
  await expect(dialog.getByRole('columnheader', { name: '物料组编码', exact: true })).toBeVisible();
  for (const dimension of ['大类+物料组', '物料组+产品', '基地+产品']) {
    await dialog.getByLabel('计划占比维度').selectOption(dimension);
    await expect(dialog.locator('tbody')).toContainText(dimension);
  }
  const waiting = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
  const csv = await mpsDownloadText(await (await waiting).path());
  assert.match(csv, /,G,/);
  assert(!csv.includes('0.250000000000'));
  assert(!csv.includes('25.00%'));
  assert(
    calls.some(
      (call) => call.queryId === 'plan-rate.detail' && call.parameters.months.join() === '202610',
    ),
  );
});

test(
  'confirmed category computation reaches the monthly table and keeps raw downloadable results',
  { timeout: 120000 },
  async (t) => {
    const { page, frame } = await mpsPage(t, config, (query) => {
      if (!query.queryId.startsWith('annual.summary') && !query.queryId.startsWith('annual-pool.'))
        return fixture(query);
      const rows = [
        ['2026-10', 100],
        ['2026-11', 100],
        ['2026-12', 150],
        ['2027-01', 300],
      ].map(([stat_month, demand_qty]) =>
        record('annual-pool.detail', {
          belong_base: '郑州',
          material_code: 'A',
          sub_category: '汤圆',
          stat_month,
          demand_qty,
          source_rows: 1,
          missing_qty: 0,
          duplicate_rows: 0,
        }),
      );
      return {
        rows: query.queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
        returnedColumns: query.queryId.endsWith('.count')
          ? ['total']
          : config.queries[query.queryId].columns,
        configVersion: 'category-fixture',
      };
    });
    await version(frame);
    await page.clock.setFixedTime(new Date('2026-09-22T12:00:00+08:00'));
    await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
    await frame.getByLabel('数据截止日').fill('2026-09-22');
    await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
      name: '环比起点.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库\n2026-09,郑州,A,产品A,汤圆,系列,组,220,10,10,10,100,200,80\n2026-09,郑州,B,产品B,汤圆,系列,组,110,0,0,0,10,20,8',
      ),
    });
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    const result = frame
      .getByRole('region', { name: '大类预估需求数量', exact: true })
      .locator('tbody tr')
      .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
    await expect(result.locator('td').nth(1).locator('.dc-demand-amount')).toHaveText('143');
    await expect(result.locator('td').nth(2).locator('.dc-demand-amount')).toHaveText('245');
    await expect(result.locator('td').nth(3).locator('.dc-demand-amount')).toHaveText('358');
    await expect(result.locator('td').nth(4).locator('.dc-demand-amount')).toHaveText('695');
    await openCategoryCalculation(frame);
    const calculation = frame
      .getByRole('region', { name: '逐月测算', exact: true })
      .locator('tbody tr')
      .first();
    const main = frame.locator('.dc-category-demand-main');
    await expect(main.getByRole('columnheader', { name: '大类预估需求数量' })).toHaveCount(0);
    await expect(main.getByRole('columnheader', { name: '操作', exact: true })).toHaveCount(0);
    await expect(calculation.locator('td').nth(2)).toHaveText('100.00%');
    await expect(main.locator('tbody tr td:nth-child(4)')).toHaveText([
      '',
      '',
      '150.00%',
      '200.00%',
    ]);
    await expect(calculation.locator('td').nth(4)).toHaveText('450');
    await expect(calculation.locator('td').nth(5)).toHaveText('8.33%');
    await expect(calculation.locator('td').nth(6)).toHaveText('40');
    await expect(calculation.locator('td').nth(7)).toHaveText('245');
    await expect(main).toContainText('年度环比');
    const calculationSection = frame.getByRole('region', { name: '逐月测算', exact: true });
    const calculationHelp = calculationSection.getByRole('region', { name: '逐月测算口径' });
    await expect(calculationHelp).toBeHidden();
    const help = calculationSection.getByRole('button', { name: '口径说明', exact: true });
    await help.click();
    await expect(calculationHelp).toContainText('发货基数 × 环比');
    await expect(calculationHelp).toContainText(
      '基月已结束时，发货基数使用已有实际发货合计；基月进行中时，使用整月预估发货。',
    );
    await help.press('Escape');
    const waiting = page.waitForEvent('download');
    await frame.getByRole('button', { name: '下载测算明细', exact: true }).click();
    const downloadPath = await (await waiting).path();
    const book = XLSX.read(await readFile(downloadPath), { type: 'buffer' });
    const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
    const [raw] = exported;
    assert.deepEqual(
      exported.map((row) => row['两法平均量']),
      [245, 245, 357.5, 695],
    );
    assert.deepEqual(
      exported.map((row) => row['大类预估需求数量']),
      [142.5, 245, 357.5, 695],
    );
    assert.deepEqual(
      exported.map((row) => row['加权'] ?? null),
      [142.5, '', '', ''],
    );
    assert.equal(raw['① 环比法'], 450);
    assert.equal(raw['加权'], 142.5);
    assert.deepEqual(
      exported.map((row) => row['年度环比']),
      ['', '', 1.5, 2],
    );
    assert.deepEqual(
      exported.map((row) => row['年度环比比较月份']),
      ['', '', '2026-12 对 2026-11', '2027-01 对 2026-12'],
    );
    assert.deepEqual(
      exported.map((row) => row['历史平均环比']),
      [1, 1, '', ''],
    );
    assert(Math.abs(raw['同期平均占比'] - 1 / 12) < 1e-12);
    const csv = await mpsDownloadText(downloadPath);
    assert.match(csv, /142\.5/);
    assert.match(csv, /1350/);
    assert.equal(raw['两法平均量'], 245);
    assert.equal(raw['销售提报量'], 40);
    assert.equal(raw['销售校正量'], 40);
    assert.equal(raw['统计基月'], '2026-09');
    if (process.env.MPS05_EVIDENCE_DIR) {
      await copyFile(downloadPath, `${process.env.MPS05_EVIDENCE_DIR}/monthly-demand.xlsx`);
      await page.screenshot({ path: `${process.env.MPS05_EVIDENCE_DIR}/monthly-demand.png` });
    }
    await frame.getByLabel('提报口径', { exact: true }).selectOption('adjust');
    await expect(result.locator('td').nth(1).locator('.dc-demand-amount')).toHaveText('163');
    await expect(result.locator('td').nth(3).locator('.dc-demand-amount')).toHaveText('358');
    await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
    await beginAdjustment(frame);
    await frame
      .getByRole('table', { name: '本月预估发货明细' })
      .getByLabel('全国合计 整月预估发货', { exact: true })
      .fill('900');
    await saveAdjustment(frame);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    await expect(result.locator('td').nth(1).locator('.dc-demand-amount')).toHaveText('275');
    await expect(result.locator('td').nth(3).locator('.dc-demand-amount')).toHaveText('695');
    await adjustLeaf(
      frame,
      { base: '郑州', code: 'A', category: '汤圆', group: 'G', month: '2026-11' },
      999,
      '验证环比独立',
    );
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    await expect(result.locator('td').nth(2).locator('.dc-demand-amount')).toHaveText('1234');
    await expect(result.locator('td').nth(3).locator('.dc-demand-amount')).toHaveText('695');
    const updatedDownload = page.waitForEvent('download');
    await frame.getByRole('button', { name: '下载测算明细', exact: true }).click();
    const updatedPath = await (await updatedDownload).path();
    const updatedBook = XLSX.read(await readFile(updatedPath), { type: 'buffer' });
    const updated = XLSX.utils.sheet_to_json(updatedBook.Sheets[updatedBook.SheetNames[0]]);
    assert.equal(updated[0]['本月有效预估发货'], 900);
    assert.equal(updated[0]['销售提报量'], 80);
    assert.equal(updated[0]['加权'], 275);
    assert.equal(updated[1]['大类预估需求数量'], 999 + 470 / 2);
    assert.equal(updated[1]['系统需求数量'], 470);
    assert.equal(updated[2]['① 环比法'], 1350);
    if (process.env.MPS05_EVIDENCE_DIR)
      await copyFile(updatedPath, `${process.env.MPS05_EVIDENCE_DIR}/adjusted-demand.xlsx`);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
    const previewTitle = frame.getByText('预览大类计算过程', { exact: true });
    await previewTitle.click();
    const previewToolbar = previewTitle.locator('xpath=..').locator('.mps-disclosure-toolbar');
    const preview = frame.getByRole('region', { name: '大类计算过程预览', exact: true });
    await previewToolbar.getByLabel('计算月份').selectOption('2026-10');
    const steps = preview.getByRole('table', { name: '大类计算步骤', exact: true });
    await expect(
      steps.getByRole('row').filter({ hasText: '最终两次平均' }).getByRole('cell').nth(1),
    ).toHaveText('275');
    await expect(steps.getByRole('row', { name: /^所用环比系数 / })).toContainText('100.00%');
    const basis = frame.getByRole('region', { name: '本月采用依据与业务影响', exact: true });
    await expect(basis).toBeHidden();
    const basisButton = previewToolbar.getByRole('button', { name: '口径说明', exact: true });
    await expect(
      previewToolbar.locator(':scope > button[aria-label="口径说明"]:first-child svg'),
    ).toBeVisible();
    await basisButton.hover();
    await expect(basis).toBeVisible();
    await basisButton.click();
    await expect(basis).toContainText('同比未参与本次大类需求计算');
    await expect(basis).toContainText('100.00% 表示1倍，环比增长率为0.00%');
    await page.keyboard.press('Escape');
    await expect(
      preview.getByRole('table', { name: '三年历史计算依据', exact: true }),
    ).toContainText('25-10');
    const historyQuantities = await preview
      .getByRole('table', { name: '三年历史计算依据', exact: true })
      .locator('tbody tr td')
      .allTextContents();
    assert.ok(historyQuantities.every((value) => !value.includes('%')));
    await previewToolbar.getByLabel('计算月份').selectOption('2026-11');
    await expect(steps.getByRole('row').filter({ hasText: '有效大类需求' })).toContainText('1,234');
    await expect(steps.getByRole('row').filter({ hasText: '最终两次平均' })).toContainText(
      '不适用',
    );
    await previewToolbar.getByLabel('计算月份').selectOption('2026-12');
    await expect(steps.getByRole('row', { name: /^占比测算量 / })).toContainText('40');
    await expect(steps.getByRole('row', { name: /^两法平均量 / })).toContainText('695');
    await expect(steps.getByRole('row').filter({ hasText: '系统大类需求' })).toContainText('695');
    await expect(steps.getByRole('row').filter({ hasText: '最终两次平均' })).toContainText(
      '不适用',
    );
    await previewToolbar.getByLabel('计算月份').selectOption('2026-11');
    const traceWaiting = page.waitForEvent('download');
    await previewToolbar.getByRole('button', { name: '下载当前计算过程', exact: true }).click();
    const tracePath = await (await traceWaiting).path();
    const traceBook = XLSX.read(await readFile(tracePath), { type: 'buffer', raw: true });
    const trace = XLSX.utils.sheet_to_json(traceBook.Sheets[traceBook.SheetNames[0]]);
    assert.equal(Number(trace.find((row) => row['步骤'] === '有效大类需求')['数值']), 1234);
    assert.equal(Number(trace.find((row) => row['步骤'] === '26-9 预估发货')['数值']), 900);
    assert.deepEqual([...new Set(trace.map((row) => row['月份']))], ['2026-11']);
    if (process.env.MPS07_EVIDENCE_DIR) {
      await copyFile(tracePath, `${process.env.MPS07_EVIDENCE_DIR}/calculation.csv`);
      await page.screenshot({ path: `${process.env.MPS07_EVIDENCE_DIR}/calculation.png` });
    }
    const processed = frame.getByRole('table', { name: '加工后的需求明细', exact: true });
    const geometry = await processed.evaluate((table) => ({
      width: table.getBoundingClientRect().width,
      available: table.parentElement.clientWidth,
      columns: table.querySelectorAll('thead th').length,
    }));
    assert.equal(geometry.columns, 18);
    await expect(processed.getByRole('columnheader').nth(1)).toHaveText('26-9 销售月度预算（元）');
    await expect(processed.getByRole('columnheader').nth(2)).toHaveText('26-9 销售月度预算达成率');
    assert.ok(geometry.width > geometry.available, JSON.stringify(geometry));
    if (process.env.MPS05_EVIDENCE_DIR) {
      await processed.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.MPS05_EVIDENCE_DIR}/processed-desktop.png` });
      await page.evaluate(() => (document.getElementById('root').style.width = '1240px'));
      await processed.scrollIntoViewIfNeeded();
      const narrow = await processed.evaluate((table) => ({
        width: table.getBoundingClientRect().width,
        region: table.parentElement.getBoundingClientRect().width,
        font: parseFloat(getComputedStyle(table.querySelector('td')).fontSize),
      }));
      assert.ok(narrow.width > narrow.region);
      assert.ok(narrow.font >= 11);
      await page.screenshot({ path: `${process.env.MPS05_EVIDENCE_DIR}/processed-narrow.png` });
      await page.evaluate(() => (document.getElementById('root').style.width = '1720px'));
    }
    await processed.getByRole('button', { name: '基地 · 郑州', exact: true }).press('Enter');
    await processed.getByRole('button', { name: '郑州 大类 · 汤圆', exact: true }).press('Enter');
    await expect(processed.getByRole('button', { name: /^郑州 物料组 · / })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await processed
      .getByRole('button', { name: '运算过程 郑州 A 26-10', exact: true })
      .press('Enter');
    const explanation = frame.getByRole('dialog');
    await expect(explanation).toContainText('数量来源：评估月份26-10销售提报');
    await expect(explanation).toContainText('同比未参与本次大类需求计算');
    await expect(explanation).toContainText('环比倍率100.00%，对应环比增长率0.00%');
    assert.doesNotMatch(await explanation.innerText(), /[×÷]/);
    if (process.env.MPS05_EVIDENCE_DIR)
      await page.screenshot({ path: `${process.env.MPS05_EVIDENCE_DIR}/sku-explanation.png` });
    await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
    await expect(processed.getByLabel(/ A 郑州 2026-10 需求数量$/)).toBeVisible();
    const summaryDownload = page.waitForEvent('download');
    await frame.getByRole('button', { name: '下载大类需求总表', exact: true }).click();
    const summaryPath = await (await summaryDownload).path();
    const summaryBook = XLSX.read(await readFile(summaryPath), { type: 'buffer' });
    const [summaryRow] = XLSX.utils.sheet_to_json(summaryBook.Sheets[summaryBook.SheetNames[0]]);
    assert.equal(summaryRow['26-10 有效需求'], 275);
    assert.equal(summaryRow['26-11 有效需求'], 999 + 470 / 2);
    assert.equal(summaryRow['26-11 最终预测（可调整）'], 999 + 470 / 2);
    assert.equal(summaryRow['26-12 需求'], 695);
    if (process.env.MPS05_EVIDENCE_DIR)
      await copyFile(summaryPath, `${process.env.MPS05_EVIDENCE_DIR}/processed-demand.csv`);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    await version(frame, '2026-11');
    const november = Date.parse('2026-11-15T12:00:00+08:00');
    for (const target of page.frames()) {
      assert.deepEqual(await target.evaluate(() => [Date.now(), new Date().getTime()]), [
        november,
        november,
      ]);
    }
    await expect(result.locator('td').nth(1).locator('.dc-demand-amount')).toHaveText('待补');
    await expect(result.locator('td').nth(1).locator('.dc-demand-amount')).toHaveAttribute(
      'title',
      /2026-10 实际发货合计缺失/,
    );
    await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
    await frame.getByText('预览大类计算过程', { exact: true }).click();
    await expect(frame.getByLabel('计算月份')).toHaveValue('2026-11');
    await expect(
      frame
        .getByRole('table', { name: '大类计算步骤', exact: true })
        .getByRole('row', { name: /^26-10 实际发货合计 / }),
    ).toContainText('待补');
  },
);

test('the opening plan reads June to August while the adjusted plan reads July to September', async (t) => {
  const { frame, calls } = await mpsPage(t, config, fixture);
  await version(frame);
  let section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await expect(section.locator('.dc-card-head')).toContainText('至 26-8');
  await expect
    .poll(() =>
      ['2026-06-01', '2026-07-01', '2026-08-01'].every((month) =>
        calls.some(
          (call) => call.queryId === 'facts.factory-actual' && call.parameters.month === month,
        ),
      ),
    )
    .toBe(true);
  await frame.getByLabel('提报口径', { exact: true }).selectOption('adjust');
  await expect(section.locator('.dc-card-head')).toContainText('至 26-9');
  await expect
    .poll(() =>
      calls.some(
        (call) => call.queryId === 'facts.factory-actual' && call.parameters.month === '2026-09-01',
      ),
    )
    .toBe(true);
});

test('打开和恢复11月评估自动用10月快照计算需求，11月发货视图仍独立', async (t) => {
  const november = { time: '2026-11-15T12:00:00+08:00' };
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      const october = query.parameters.month === '2026-10-01';
      return (
        shipmentSourceResponse(
          config,
          query,
          ['A', 'B'].map((material_code) =>
            shipmentSourceRow({ material_code, shipped: october ? 160 : 20 }),
          ),
          october ? '2026-10-31' : '2026-11-14',
        ) ?? fixture(query)
      );
    },
    november,
  );
  await expect(frame.getByLabel('评估月份选择')).toHaveValue('2026-11');
  const demand = frame.getByRole('region', { name: '大类预估需求数量', exact: true });
  const category = demand.getByRole('row').filter({
    has: frame.getByRole('cell', { name: '汤圆', exact: true }),
  });
  await expect(category.locator('.dc-demand-amount').first()).toHaveText(/^\d+$/);
  assert.ok(
    !calls.some(
      (call) => call.queryId === 'facts.shipment' && call.parameters.cutoff === '2026-11-14',
    ),
  );
  assert.ok(
    !calls.some(
      (call) => call.queryId === 'facts.history' && call.parameters.month === '2026-01-01',
    ),
  );
  for (const month of ['2026-07-01', '2026-08-01', '2026-09-01'])
    assert.equal(
      calls.filter(
        (call) => call.queryId === 'facts.factory-actual' && call.parameters.month === month,
      ).length,
      1,
    );
  const saved = await page.evaluate(() => window.readView());
  const reads = () =>
    calls.filter(
      (call) => call.queryId === 'facts.shipment' && call.parameters.cutoff === '2026-10-31',
    ).length;
  assert.equal(reads(), 1);
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), saved);
  await expect(category.locator('.dc-demand-amount').first()).toHaveText(/^\d+$/);
  assert.equal(reads(), 2);
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-11-14');
  await expect
    .poll(() =>
      calls.some(
        (call) => call.queryId === 'facts.shipment' && call.parameters.cutoff === '2026-11-14',
      ),
    )
    .toBe(true);
  await expect(frame.locator('[popover][aria-label="页面说明"]')).toContainText(
    '2026-10-31 快照已进入评估',
  );
});

test('missing current shipment keeps demand pending and exports the missing source from the real page path', async (t) => {
  const { page, frame } = await mpsPage(t, config, fixture);
  await version(frame);
  await frame.getByLabel('提报口径', { exact: true }).selectOption('adjust');
  await openCategoryCalculation(frame);
  const methods = frame.getByRole('region', { name: '逐月测算', exact: true });
  await expect(methods).toContainText('0 / 4 项可计算');
  const summary = frame.getByRole('region', { name: '大类预估需求数量', exact: true });
  await expect(summary.locator('tbody tr')).toHaveCount(2);
  const cells = await summary
    .locator('tbody tr')
    .first()
    .locator('.dc-demand-amount')
    .allTextContents();
  assert.deepEqual(cells, ['待补', '待补', '待补', '待补']);
  const waiting = page.waitForEvent('download');
  await methods.getByRole('button', { name: '下载测算明细', exact: true }).click();
  const csv = await mpsDownloadText(await (await waiting).path());
  assert.match(csv, /2026-10,/);
  assert.match(csv, /2027-01,/);
  assert.match(csv, /2026-09 实际发货合计缺失/);
  assert.doesNotMatch(csv, /NaN|Infinity/);
});

test('需求确认导出待定单品异常，拆分页面隐藏提示且导出仍标注四个月部分需求', async (t) => {
  const { page, frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'annual-pool.detail') {
      result.rows.push(
        record('annual-pool.detail', {
          belong_base: '郑州',
          material_code: 'A',
          sub_category: '汤圆',
          stat_month: '2027-02',
          source_rows: 1,
          missing_qty: 0,
          duplicate_rows: 0,
          demand_qty: 400,
        }),
      );
      result.totalRowCount = result.rows.length;
    }
    if (query.queryId === 'annual-pool.count') result.rows[0].total = 4;
    return result;
  });
  await version(frame, '2026-11');
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await frame.getByLabel('数据截止日').fill('2026-10-31');
  await expect(frame.locator('[popover][aria-label="页面说明"]')).toContainText('已过天数 31 天');
  await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
    name: '部分待定.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库\n2026-10,郑州,A,产品A,汤圆,系列甲,G,100,0,0,1,100,100,0\n2026-10,郑州,B,产品B,汤圆,系列甲,G,,,0,1,100,100,0',
    ),
  });
  await expect(
    frame.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('100');
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  const notice = frame.getByRole('region', { name: '待定单品异常', exact: true });
  await expect(notice).toContainText('参与1条，排除1条');
  const summary = frame.getByRole('region', { name: '大类预估需求数量', exact: true });
  await expect(summary).not.toContainText('待补');
  await expect(summary).toContainText('部分可计算');
  const waiting = page.waitForEvent('download');
  await notice.getByRole('button', { name: '下载待定单品异常CSV', exact: true }).click();
  const exceptionDownload = await waiting;
  assert.match(exceptionDownload.suggestedFilename(), /\.csv$/);
  const exceptionBytes = await readFile(await exceptionDownload.path());
  assert.notEqual(exceptionBytes.subarray(0, 2).toString(), 'PK');
  const csv = exceptionBytes.toString('utf8');
  assert.match(csv, /产品B/);
  assert.match(csv, /实际发货数量待定/);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect(notice).toHaveCount(0);
  const downstream = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载需求拆分', exact: true }).click();
  const workbook = XLSX.read(await readFile(await (await downstream).path()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
  const details = rows.filter((row) => row['产品编码']);
  assert.ok(details.length > 0);
  assert.ok(details.every((row) => row['产品编码'] === 'A'));
  assert.ok(
    rows.filter((row) => row['粒度'] === '大类').every((row) => /部分/.test(row['计算范围'])),
  );
});

test('历史占比读取上一完整财年，预览列出当前物料组和全年数量并支持未对应明细', async (t) => {
  const { frame, calls } = await mpsPage(t, config, fixture);
  await version(frame, '2026-11');
  const card = frame
    .locator('section.dc-parameter')
    .filter({ has: frame.getByRole('heading', { name: '去年发运占比', exact: true }) });
  await expect(card).toContainText('2025-07-01至2026-06-30');
  await expect(card).toContainText('条可计算');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '去年发运占比 · 源值核对', exact: true });
  await expect(
    dialog.getByRole('columnheader', { name: '上一财年发货数量', exact: true }),
  ).toBeVisible();
  const row = dialog
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: /^(?:常规\s*)?A$/ }) });
  await expect(dialog).toContainText('2025-07-01至2026-06-30');
  await expect(row.getByRole('cell', { name: 'G', exact: true })).toBeVisible();
  await expect(row).toContainText('50.00%');
  assert(
    calls.some(
      (call) =>
        call.queryId === 'facts.history-annual' &&
        call.parameters.start === '2025-07-01' &&
        call.parameters.end === '2026-06-30',
    ),
  );
  await dialog.getByRole('button', { name: /未对应记录/ }).click();
  await expect(dialog.getByRole('columnheader', { name: '未对应原因', exact: true })).toBeVisible();
});

test('较长历史窗口未结束时，比较窗已经发出，上一财年占比仍可独立完成读取', async (t) => {
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  const { frame, calls } = await mpsPage(t, config, async (query) => {
    if (query.queryId.startsWith('category-history.') && query.parameters.months.length > 8)
      await blocked;
    return fixture(query);
  });
  try {
    await expect
      .poll(() =>
        calls.some(
          ({ queryId, parameters }) =>
            queryId === 'category-history.count' && parameters.months.length === 8,
        ),
      )
      .toBe(true);
    const card = frame
      .locator('section.dc-parameter')
      .filter({ has: frame.getByRole('heading', { name: '去年发运占比', exact: true }) });
    await expect(card).toContainText('2 / 2 条可计算');
  } finally {
    release();
  }
});

test('模型预测预览保留四项统计，明细保留物料组及零数量', async (t) => {
  const { frame } = await mpsPage(t, config, (query) => {
    if (!query.queryId.startsWith('forecast.')) return fixture(query);
    const rows = ['A', 'B'].map((code, index) =>
      record('forecast.detail', {
        stat_month: '2026-11',
        belong_base: '郑州',
        material_code: code,
        material_name: '产品' + code,
        current_month_forecast_qty: index ? 5 : 0,
        next_month_forecast_qty: index ? 7 : 10,
        source_rows: 1,
      }),
    );
    const count = query.queryId.endsWith('.count');
    return {
      rows: count
        ? [{ total: rows.length }]
        : rows.slice(query.parameters.offset, query.parameters.offset + query.parameters.page_size),
      returnedColumns: count ? ['total'] : config.queries[query.queryId].columns,
      configVersion: 'forecast-sku-fixture',
    };
  });
  await version(frame, '2026-11');
  const card = frame.getByRole('region', { name: '模型预测', exact: true });
  await expect(card.locator('tfoot td').last()).toHaveText('5');
  await card.getByRole('button', { name: '预览当前明细', exact: true }).click();
  await expect(card.getByRole('button', { name: '大类 1', exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: '系列 1', exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: /^物料组/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: '产品 2', exact: true })).toBeVisible();
  const dialog = frame.getByRole('dialog');
  const row = dialog
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: /^(?:常规\s*)?A$/ }) });
  await expect(row).toContainText('汤圆');
  await expect(row).toContainText('系列甲');
  await expect(row.getByRole('cell', { name: 'G', exact: true })).toBeVisible();
  const columns = await dialog.getByRole('columnheader').allTextContents();
  const quantityColumn = columns.findIndex((column) => column.startsWith('数量（'));
  assert(quantityColumn >= 0);
  await expect(row.locator('td').nth(quantityColumn)).toHaveText('0');
});

test('同比缺一年时预览按两年计算并列出有效年份', async (t) => {
  const { frame, contexts } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'category-history.detail')
      result.rows.forEach((row) => {
        if (row.stat_month.startsWith('2022')) row.dimension_act_dl_qty = null;
      });
    return result;
  });
  await version(frame, '2026-11');
  const card = frame
    .locator('section.dc-parameter')
    .filter({ has: frame.getByRole('heading', { name: '三年同比', exact: true }) });
  await expect(card).toContainText('8 / 8 项可计算');
  await expect(card).toContainText('按有效年份等权平均');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '三年同比 · 源值核对', exact: true });
  const table = dialog
    .getByRole('table')
    .filter({ has: frame.getByRole('columnheader', { name: '同比有效年份', exact: true }) });
  const row = table
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '26-11', exact: true }) });
  await expect(row).toContainText('2025、2024（2年）');
  await expect(row.locator('td').nth(2)).toHaveText('1');
  await expect
    .poll(() =>
      contexts.some((entry) =>
        entry.parts?.['source-inputs-parameters']?.factors?.some(
          (factor) => factor.month === '2026-11' && factor.yoyYears?.length === 2,
        ),
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      contexts.some((entry) => {
        const historical = entry.parts?.['category-demand']?.historical;
        return (
          historical?.some((factor) => factor.month === '2026-11') &&
          historical.every((factor) => !('years' in factor) && !('yoyYears' in factor))
        );
      }),
    )
    .toBe(true);
});

test('basic source anomalies keep known BI quantities and export every row while the plan dataset is denied', async (t) => {
  const currentProducts = [
    ...products,
    ...Array.from({ length: 30 }, (_, index) =>
      record('products.detail', {
        product_item: 'G',
        product_item_name: '物料组甲',
        target_base: '郑州',
        material_code: `IN-${index + 1}`,
        material_name: `池内产品${index + 1}`,
        responsible_item: '汤圆',
        series: '系列甲',
        source_rows: 1,
      }),
    ),
  ];
  const { page, frame } = await mpsPage(t, config, (query) => {
    if (query.queryId.startsWith('facts.plan-quantity'))
      throw Error('AUTHORIZATION_REWRITE：数据表不在当前租户启用数据集范围内');
    if (!query.queryId.startsWith('products.') && !query.queryId.startsWith('facts.factory-actual'))
      return fixture(query);
    const rows = query.queryId.startsWith('products.')
      ? currentProducts.map((row) => ({ ...row, stat_period: query.parameters.month }))
      : Array.from({ length: 32 }, (_, index) =>
          record('facts.factory-actual', {
            belong_base: '郑州',
            material_code: index === 0 ? 'A' : index < 31 ? `IN-${index}` : 'OUT-31',
            material_name: `来源产品${index}`,
            factory_qty: index === 0 ? 0 : index,
            gift_qty: 0,
          }),
        );
    return {
      rows: query.queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
      returnedColumns: query.queryId.endsWith('.count')
        ? ['total']
        : config.queries[query.queryId].columns,
      configVersion: 'denied-plan-fixture',
      totalRowCount: rows.length,
      offset: 0,
      hasMorePages: false,
      dataStatus: 'ok',
      warnings: [],
    };
  });
  await version(frame);
  const source = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await expect(source).toContainText('当前租户尚未启用此数据集，请联系管理员启用');
  const category = source
    .locator('tbody tr')
    .filter({ has: frame.getByRole('cell', { name: '汤圆', exact: true }) });
  await expect(category.locator('td').nth(2)).toHaveText('1,395');
  await source.getByRole('button', { name: '查看明细（6条异常）', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '基础核对异常与来源明细', exact: true });
  await expect(dialog.getByRole('button', { name: /^关闭(?:弹窗)?$/ })).toHaveCount(1);
  await expect(dialog.locator('.dc-dialog-footer')).toHaveCount(0);
  await expect(dialog.locator('tbody tr')).toHaveCount(25);
  await expect(dialog).toContainText('26-6至26-8');
  await expect(dialog).toContainText('异常6条');
  const displayed = [];
  while (true) {
    displayed.push(...(await dialog.locator('tbody tr').allTextContents()));
    const next = dialog.getByRole('button', { name: '下一页来源明细', exact: true });
    if (await next.isDisabled()) break;
    await next.click();
  }
  assert.equal(displayed.length, 99);
  assert.ok(displayed.some((row) => row.includes('读取失败')));
  assert.ok(displayed.some((row) => row.includes('OUT-31') && row.includes('不在当前产品池')));
  assert.ok(displayed.some((row) => row.includes('IN-19')));
  await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const pending = page.waitForEvent('download');
  await source.getByRole('button', { name: '下载源值核对', exact: true }).click();
  const csv = await mpsDownloadText(await (await pending).path(), '来源明细');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(rows.length, 99);
  assert.equal(rows.filter((row) => row['来源'] === '计划量').length, 3);
  assert(rows.some((row) => row['产品编码'] === 'A'));
  assert(rows.some((row) => row['产品编码'] === 'IN-1'));
  assert.equal(
    rows.filter((row) => row['产品编码'] === 'OUT-31' && row['原因'] === '不在当前产品池').length,
    3,
  );
});

test('退出或切换归属时不把默认版本写回旧评估，重新归属后保留所有人工输入', async (t) => {
  const { page, frame } = await mpsPage(t, config, fixture);
  await version(frame, '2026-11');
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '保留.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,原人工产品,汤圆,系列甲,G,,',
    ),
  });
  const productCell = () => frame.getByRole('cell', { name: '原人工产品', exact: true });
  await openMpsProductDetails(frame);
  await expect(productCell()).toBeVisible();
  const saved = await page.evaluate(() => window.readView().localDrafts);
  assert.equal(saved.drafts.length, 2);
  for (const event of ['gea-identity-changed', 'gea-session-changing', 'pagehide']) {
    await frame
      .locator('body')
      .evaluate((_el, name) => window.dispatchEvent(new Event(name)), event);
    await expect(productCell()).toHaveCount(0);
    await frame
      .locator('body')
      .evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    assert.deepEqual(
      await page.evaluate(() => window.readView().localDrafts),
      saved,
      event + ' must not overwrite old ownership',
    );
    await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
    await openMpsProductDetails(frame);
    await expect(productCell()).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.readView().localDrafts), saved);
  }
});

test('全国基础指标按合计分子分母计算占比与达成率', async (t) => {
  const { frame } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query);
      if (query.queryId.startsWith('products.') && !query.queryId.endsWith('.count'))
        result.rows = result.rows.map((row) =>
          row.material_code === 'B'
            ? { ...row, sub_category: '水饺', responsible_item: '水饺' }
            : row,
        );
      if (query.queryId === 'facts.factory-actual')
        result.rows = result.rows.map((row) => ({
          ...row,
          factory_qty: row.material_code === 'B' ? 60 : 20,
        }));
      if (query.queryId === 'category-history.count') result.rows[0].total *= 2;
      if (query.queryId === 'category-history.detail')
        result.rows = result.rows.flatMap((row) =>
          ['A', 'B'].map((dimension_value) => ({
            ...row,
            dimension_value,
            dimension_act_dl_qty:
              dimension_value === 'A' || ['07', '08', '09'].includes(row.stat_month.slice(-2))
                ? 100
                : 300,
          })),
        );
      result.totalRowCount = query.queryId.endsWith('.count')
        ? result.rows[0]?.total
        : result.rows.length;
      return result;
    },
    { time: '2026-11-15T12:00:00+08:00' },
  );
  const national = frame
    .getByRole('region', { name: '大类基础指标源值核对' })
    .locator('tbody tr')
    .first();
  await expect(national.getByRole('cell').first()).toHaveText('全国');
  await expect(national.getByRole('cell').nth(1)).toHaveText('80');
  await expect(national.getByRole('cell').nth(2)).toHaveText('240');
  await expect(national.getByRole('cell').nth(3)).toHaveText('120');
  await expect(national.getByRole('cell').nth(4)).toHaveText('11.76%');
  await expect(national.getByRole('cell').nth(5)).toHaveText('2,040');
  await expect(national.getByRole('cell').nth(6)).toHaveText('200.00%');
});

test('工厂仓全国实绩与导出包含池外，全年预估及达成率只用池内，筛选不冒充全国', async (t) => {
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query);
      if (query.queryId === 'facts.factory-actual.count') result.rows[0].total = 3;
      if (query.queryId === 'facts.factory-actual')
        result.rows.push(
          record(query.queryId, {
            belong_base: '郑州',
            material_code: 'OUT',
            product_categ_name: '粽子',
            factory_qty: '95.787',
            gift_qty: 1,
          }),
        );
      return result;
    },
    { time: '2026-11-15T12:00:00+08:00' },
  );
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const total = section.locator('tbody tr').first().locator('td');
  await expect(total.nth(1)).toHaveText('135.787');
  await expect(total.nth(2)).toHaveText('407.361');
  await expect(total.nth(5)).toHaveText('480');
  await expect(total.nth(6)).toHaveText('100.00%');
  await expect(section).toContainText('池内 40 件，池外 95.787 件');
  assert(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'facts.factory-actual' &&
        parameters.month === '2026-09-01' &&
        parameters.next_month === '2026-10-01',
    ),
  );
  const waiting = page.waitForEvent('download');
  await section.getByRole('button', { name: '下载源值核对' }).click();
  const csv = await mpsDownloadText(await (await waiting).path(), '全国工厂仓');
  assert.match(csv, /2026-09,135\.787,3,40,95\.787/);
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '汤圆', exact: true }).check();
  await expect(total.first()).toHaveText('所选大类合计');
  await expect(total.nth(1)).toHaveText('40');
});

test('工厂仓实绩部分返回时撤回全国数及三月合计，不回退到原BI发货量', async (t) => {
  let incomplete = false;
  const { frame } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query);
      if (
        incomplete &&
        query.queryId === 'facts.factory-actual' &&
        query.parameters.month === '2026-09-01'
      )
        result.dataStatus = 'partial';
      return result;
    },
    { time: '2026-11-15T12:00:00+08:00' },
  );
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  const national = section.locator('tbody tr').first().locator('td');
  await expect(national.nth(1)).toHaveText('40');
  incomplete = true;
  await section.getByRole('button', { name: '读取三月源值', exact: true }).click();
  await expect(section).toContainText('工厂仓发货数据不完整');
  await expect(national.nth(1)).toHaveText('-');
  await expect(national.nth(2)).toHaveText('-');
});

test('三年环比两处系数仅在页面显示两位，工作簿保留原始小数', async (t) => {
  const { page, frame } = await mpsPage(t, config, (query) => {
    const result = fixture(query);
    if (query.queryId === 'category-history.detail')
      for (const row of result.rows)
        row.dimension_act_dl_qty = 100 + Number(row.stat_month.slice(-2));
    return result;
  });
  await version(frame);
  const card = frame.locator('section.dc-parameter').filter({
    has: frame.getByRole('heading', { name: '三年环比', exact: true }),
  });
  await expect(card).toContainText('原值已读取');
  await card.getByRole('button', { name: '预览', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '三年环比 · 源值核对', exact: true });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载源值', exact: true }).click();
  const book = XLSX.read(await readFile(await (await download).path()), { type: 'buffer' });
  for (const [sheet, name] of [
    ['指标结果', '三年环比系数'],
    ['分子分母', '环比系数'],
  ]) {
    const table = dialog.getByRole('table').filter({
      has: frame.getByRole('columnheader', { name, exact: true }),
    });
    const index = (await table.getByRole('columnheader').allTextContents()).indexOf(name);
    const rows = XLSX.utils.sheet_to_json(book.Sheets[sheet]);
    const raw = rows[0][name];
    assert.equal(typeof raw, 'number');
    assert.notEqual(raw, Number(raw.toFixed(2)));
    await expect(table.locator('tbody tr').first().locator('td').nth(index)).toHaveText(
      raw.toFixed(2),
    );
    if (sheet === '分子分母')
      assert.ok(Math.abs(raw - rows[0]['分子数量'] / rows[0]['分母数量']) < 1e-12);
  }
});
test('老大类矩阵按当期提报、预测、历史发货独立刷新，工作簿矩阵逐格一致', async (t) => {
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      if (query.queryId.startsWith('facts.report-amounts'))
        return {
          rows: query.queryId.endsWith('.count') ? [{ total: 0 }] : [],
          returnedColumns: config.queries[query.queryId].columns,
          configVersion: 'ready-fixture',
          totalRowCount: 0,
          offset: 0,
          hasMorePages: false,
        };
      const kind = query.queryId.split('.')[0];
      if (!['transfers', 'forecast'].includes(kind)) return fixture(query);
      const rows =
        kind === 'transfers'
          ? [
              record('transfers.detail', {
                target_base: '郑州基地',
                stat_period: '2026-11',
                material_code: 'A',
                old_category: '蒸煎饺',
                source_rows: 1,
              }),
            ]
          : [
              record('forecast.detail', {
                stat_month: query.parameters.months[0],
                belong_base: '郑州',
                material_code: 'A',
                current_month_forecast_qty: 0,
                next_month_forecast_qty: 12.5,
                source_rows: 1,
              }),
            ];
      const count = query.queryId.endsWith('.count');
      return {
        rows: count ? [{ total: rows.length }] : rows,
        returnedColumns: count ? ['total'] : config.queries[query.queryId].columns,
        configVersion: 'ready-fixture',
        totalRowCount: rows.length,
        offset: 0,
        hasMorePages: false,
      };
    },
    { time: '2026-11-10T12:00:00+08:00' },
  );
  const card = (name) => frame.getByRole('region', { name, exact: true });
  const report = card('销售提报'),
    forecast = card('模型预测'),
    history = card('历史同期发货');
  const row = (section, label) =>
    section
      .locator('.dc-matrix tr')
      .filter({ has: frame.getByRole('rowheader', { name: label, exact: true }) })
      .locator('td');
  await expect(row(report, '蒸煎饺')).toHaveText(['10', '', '', '', '', '10']);
  await expect(row(report, '#N/A')).toHaveText(['30', '', '', '', '', '30']);
  await expect(row(forecast, '蒸煎饺')).toHaveText(['0', '', '', '', '', '0']);
  await expect(row(history, '蒸煎饺')).toHaveText(['20', '', '', '', '', '20']);
  await report.getByLabel('提报口径').selectOption('adjust');
  await forecast.getByLabel('预测期间').selectOption('2');
  await expect(row(report, '总计')).toHaveText(['80', '', '', '', '', '80']);
  await expect(row(forecast, '总计')).toHaveText(['12.5', '', '', '', '', '12.5']);
  await expect(row(history, '总计')).toHaveText(['40', '', '', '', '', '40']);
  assert.equal(calls.filter((call) => call.queryId === 'transfers.detail').length, 1);
  for (const [section, title, total] of [
    [report, '销售提报', 80],
    [forecast, '模型预测', 12.5],
    [history, '历史同期发货', 40],
  ]) {
    const pending = page.waitForEvent('download');
    await section.getByRole('button', { name: '下载' + title, exact: true }).click();
    const file = await (await pending).path();
    if (process.env.MPS_MATRIX_PROOF)
      await copyFile(file, process.env.MPS_MATRIX_PROOF + '/' + title + '.xlsx');
    const book = XLSX.read(await readFile(file), { type: 'buffer' });
    const lines = XLSX.utils.sheet_to_json(book.Sheets['老大类×基地（件）'], {
      header: 1,
      defval: '',
    });
    const visible = await section
      .locator('.dc-matrix tbody tr, .dc-matrix tfoot tr')
      .evaluateAll((trs) => trs.map((tr) => Array.from(tr.cells, (cell) => cell.textContent)));
    assert.deepEqual(
      lines.slice(1).map((row) => row.map(String)),
      visible,
    );
    const detail = XLSX.utils.sheet_to_json(book.Sheets['矩阵明细']);
    assert.equal(
      detail.reduce((sum, item) => sum + item['本期件数'], 0),
      total,
    );
    assert.equal(detail.find((item) => item['产品编码'] === 'A')['老大类'], '蒸煎饺');
    await frame.getByRole('button', { name: '关闭导出提示' }).click();
  }
  for (const width of [1440, 720, 480]) {
    await page
      .locator('#root')
      .evaluate((node, width) => (node.style.width = width + 300 + 'px'), width);
    await expect(frame.locator('.dc-matrix table')).toHaveCount(3);
    const grid = frame.locator('.dc-source-grid');
    assert(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    if (process.env.MPS_MATRIX_PROOF)
      await (width === 1440 ? grid : report).screenshot({
        path: process.env.MPS_MATRIX_PROOF + '/report-' + width + '.png',
      });
  }
});
