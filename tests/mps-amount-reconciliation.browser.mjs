import { displayMonth } from '../static/mps/source/month-display.js';
import { seedLeafQuantities } from './helpers/mps-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  openMpsCategoryFilter,
} from './helpers/mps-page.mjs';
import { adjustLeaf } from './helpers/mps-edit.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
async function setup(t, extra = {}, { afterCutoff = false } = {}) {
  const sources = {
    'products.detail': ['A', 'B'].map((code) => ({
      material_code: code,
      target_base: '郑州',
      material_name: `产品${code}`,
      responsible_item: '汤圆',
      series: '系列',
      product_item: '组',
      product_item_name: '组',
      source_rows: 1,
    })),
    'facts.report': ['A', 'B'].map((code, i) => ({
      belong_base: '郑州',
      material_code: code,
      plannum_total: i ? 40 : 60,
      allnum_total: i ? 40 : 60,
    })),
    'products.prices': [
      { material_code: 'A', cif_price: '2.00' },
      { material_code: 'B', cif_price: '3.00' },
    ],
    'facts.report-amounts': [
      { belong_base: '郑州', material_code: 'A', ycplanamount: '120.00', monthamount: '150.00' },
      { belong_base: '郑州', material_code: 'B', ycplanamount: '160.00', monthamount: '150.00' },
    ],
    'facts.history-annual': ['A', 'B'].map((code, i) => ({
      'agents_scm_cust_deliv_daily_di.belong_base': '郑州',
      'agents_scm_cust_deliv_daily_di.material_code': code,
      'agents_scm_cust_deliv_daily_di.material_name': `产品${code}`,
      'agents_scm_cust_deliv_daily_di.product_categ_name': '汤圆',
      'agents_scm_cust_deliv_daily_di.act_dl_qty_total': i ? 40 : 60,
    })),
    ...extra,
  };
  const execute = ({ queryId, parameters }) => {
    const sourceId =
      Object.keys(config.queries).find(
        (key) => config.queries[key].pagination?.countQuery === queryId,
      ) ?? queryId;
    const rows = (sources[sourceId] ?? []).map((row) => ({
      ...Object.fromEntries((config.queries[queryId].columns ?? []).map((key) => [key, null])),
      ...row,
      ...(sourceId === 'products.detail' ? { stat_period: parameters.month } : {}),
      ...(sourceId === 'facts.report-amounts' && parameters.month !== '2026-12-01'
        ? { monthamount: parameters.month === '2027-02-01' ? '17.00' : '13.00' }
        : {}),
    }));
    for (const row of rows)
      for (const key of ['ycplanamount', 'monthamount', 'cif_price'])
        if (row[key] != null) row[key] = String(Number(row[key]) * 10000);
    return {
      rows: queryId.endsWith('.count')
        ? [{ total: rows.length }]
        : rows.slice(
            parameters.offset ?? 0,
            (parameters.offset ?? 0) + (parameters.page_size ?? rows.length),
          ),
      returnedColumns: config.queries[queryId].columns,
      configVersion: 'amount-reconciliation',
      ...(queryId === 'facts.history-annual'
        ? {
            totalRowCount: rows.length,
            offset: parameters.offset,
            hasMorePages: false,
            dataStatus: 'ok',
            warnings: [],
          }
        : {}),
    };
  };
  const result = await mpsPage(t, config, execute, {
    time: afterCutoff ? '2026-12-28T12:00:00+08:00' : '2026-12-15T12:00:00+08:00',
  });
  const { frame } = result;
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(frame.getByRole('region', { name: '产品明细', exact: true })).toContainText(
    '2 个产品',
  );
  await frame
    .getByRole('region', { name: '销售提报', exact: true })
    .getByRole('button', { name: '同步', exact: true })
    .click();
  await expect(frame.getByRole('region', { name: '销售提报', exact: true })).toContainText(
    /最终计划总金额：[0-9]/,
  );
  await expect(
    frame
      .getByRole('region', { name: '销售提报', exact: true })
      .getByRole('button', { name: '同步', exact: true }),
  ).toBeEnabled();
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: 'amount.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品A,汤圆,系列,组,60,60\n2026-12,郑州,B,产品B,汤圆,系列,组,40,40',
    ),
  });
  await frame.getByRole('button', { name: '读取去年发运占比源值', exact: true }).click();
  await expect(frame.getByText('全年历史读取中…')).toHaveCount(0);
  const selected = frame.getByLabel('评估月份选择', { exact: true });
  await expect(selected).toHaveValue('2026-12');
  await seedLeafQuantities(
    frame,
    [
      ['A', 60],
      ['B', 40],
    ].map(([code, quantity]) => ({
      base: '郑州',
      category: '汤圆',
      group: '组',
      code,
      month: '2026-12',
      quantity,
      systemValue: null,
    })),
  );
  if (afterCutoff) {
    await expect(selected).toHaveValue('2027-01');
    await selected.selectOption('2026-12');
  }
  await expect(selected).toHaveValue('2026-12');
  const sales = frame.getByRole('region', { name: '销售提报', exact: true });
  const sync = sales.getByRole('button', { name: '同步', exact: true });
  await expect(sync).toBeEnabled();
  await sync.press('Enter');
  await expect(sales).toContainText(/最终计划总金额：[0-9]/);
  await expect(sync).toBeEnabled();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  return { ...result, amounts: frame.getByRole('region', { name: '需求金额对比', exact: true }) };
}

test('需求金额按SKU有效量计算，调整、筛选和下载使用同一月份及范围', async (t) => {
  const { page, frame, amounts } = await setup(t, {}, { afterCutoff: true });
  await expect(amounts).toBeVisible();
  await expect(amounts).toContainText('单位：万元');
  const total = amounts.getByRole('row').filter({ hasText: '全国' }).first();
  await expect(total).toContainText('280.00');
  await expect(total).toContainText('300.00');
  await expect(total).toContainText('240.00');
  await expect(total).toContainText('-60.00');
  await frame.getByLabel('搜索当前步骤').fill('2026-12');
  const searched = amounts.getByRole('row').filter({ hasText: '当前范围' }).first();
  for (const amount of ['280.00', '300.00', '240.00', '-60.00'])
    await expect(searched).toContainText(amount);
  const monthDownload = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const monthBook = XLSX.read(await readFile(await (await monthDownload).path()), {
    type: 'buffer',
  });
  const monthRow = XLSX.utils.sheet_to_json(monthBook.Sheets[monthBook.SheetNames[0]])[0];
  assert.equal(monthRow.金额单位, '万元');
  assert.equal(Number(monthRow['月初计划金额']), 280);
  assert.equal(Number(monthRow['最终计划金额']), 300);
  assert.equal(Number(monthRow['生成需求金额']), 240);
  assert.equal(Number(monthRow['差额']), -60);
  await frame.getByLabel('搜索当前步骤').fill('');
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  for (const [code, quantity] of [
    ['A', 72],
    ['B', 48],
  ])
    await adjustLeaf(
      frame,
      { category: '汤圆', group: '组', code, base: '郑州', month: '2026-12' },
      quantity,
      'SKU有效量对账',
    );
  await expect.poll(() => view.getByRole('alert').allTextContents()).toEqual([]);
  await expect(total).toContainText('288.00');
  await expect(total).toContainText('-12.00');
  await frame.getByLabel('搜索当前步骤').fill('产品A');
  await expect(amounts.getByRole('row').filter({ hasText: '当前范围' }).first()).toContainText(
    '144.00',
  );
  const pending = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  assert.equal(Number(exported[0]['生成需求金额']), 144);
  assert.equal(Number(exported[0]['最终计划金额']), 150);
  assert.equal(Number(exported[0]['差额']), -6);
  await frame.getByLabel('搜索当前步骤').fill('');
  for (const [month, final] of [
    ['2027-01', '26.00'],
    ['2027-02', '34.00'],
    ['2026-12', '300.00'],
  ]) {
    await frame.getByLabel('月份筛选', { exact: true }).selectOption(month);
    await expect(amounts.getByRole('row').filter({ hasText: '全国合计' }).first()).toContainText(
      final,
    );
    await expect(amounts).toContainText(displayMonth(month));
    const download = page.waitForEvent('download');
    await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
    const workbook = XLSX.read(await readFile(await (await download).path()), { type: 'buffer' });
    const [row] = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]);
    assert.equal(row.月份, month);
    assert.equal(Number(row.最终计划金额), Number(final));
  }
  if (process.env.MPS_AMOUNT_SCREENSHOTS) {
    for (const width of [1200, 720]) {
      await page.evaluate((width) => {
        document.getElementById('root').style.width = `${width + 520}px`;
      }, width);
      await amounts.screenshot({
        path: `${process.env.MPS_AMOUNT_SCREENSHOTS}/${width}-amounts.png`,
      });
    }
  }
});

test('零价与缺价按大类计价，汇总、明细及下载标明估算且原始计划金额不变', async (t) => {
  const { page, frame, amounts } = await setup(t, {
    'products.prices': [{ material_code: 'A', cif_price: '0.00' }],
  });
  const total = amounts.getByRole('row').filter({ hasText: '全国合计' }).first();
  const category = amounts.getByRole('row').filter({ hasText: '汤圆' }).first();
  for (const row of [total, category]) {
    await expect(row).toContainText('大类估算2项（缺价1项，零价1项）');
    await expect(row).toContainText('0.80');
    await expect(row).toContainText('-299.20');
  }
  await expect(category).toContainText('80元/件');
  if (process.env.MPS_PRICE_PROOF)
    await amounts.screenshot({ path: process.env.MPS_PRICE_PROOF + '/estimate.png' });
  const pending = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const downloaded = await pending;
  if (process.env.MPS_PRICE_PROOF)
    await downloaded.saveAs(process.env.MPS_PRICE_PROOF + '/estimate.csv');
  const book = XLSX.read(await readFile(await downloaded.path()), { type: 'buffer' });
  const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(exported.length, 2);
  for (const entry of exported) {
    assert.equal(Number(entry.生成需求金额), 0.8);
    assert.equal(Number(entry.月初计划金额), 280);
    assert.equal(Number(entry.最终计划金额), 300);
    assert.equal(Number(entry.差额), -299.2);
    assert.match(entry.覆盖情况, /大类估算2项/);
  }
  assert.match(exported[1].覆盖情况, /80元\/件/);
  await frame.getByLabel('搜索当前步骤').fill('产品A');
  const sku = amounts.getByRole('row').filter({ hasText: '当前范围' }).first();
  await expect(sku).toContainText('0.48');
  await expect(sku).toContainText('大类估算1项（缺价0项，零价1项）');
});

test('单价来源读取失败不按大类估算，下载仍给出源金额及失败原因', async (t) => {
  const { page, amounts } = await setup(t, {
    'products.prices': [{ material_code: 'A', cif_price: 'bad' }],
  });
  const total = amounts.getByRole('row').filter({ hasText: '全国合计' }).first();
  await expect(total).toContainText('单价读取失败');
  await expect(total).not.toContainText('大类估算');
  const pending = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  const [row] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  assert.equal(Number(row.最终计划金额), 300);
  assert.equal(row.生成需求金额, '');
  assert.equal(row.差额, '');
  assert.match(row.覆盖情况, /单价读取失败/);
});

test('完整分页金额包含池外及缺基地，缺价使用大类估算，筛选后报告未归属金额并同步下载', async (t) => {
  const source = [
    { belong_base: '郑州', material_code: 'A', ycplanamount: '120.00', monthamount: '150.00' },
    { belong_base: '郑州', material_code: 'B', ycplanamount: '160.00', monthamount: '150.00' },
    { belong_base: null, material_code: 'A', ycplanamount: '10.00', monthamount: '10.00' },
    ...Array.from({ length: 198 }, (_, index) => ({
      belong_base: '郑州',
      material_code: `池外${index}`,
      ycplanamount: '1.00',
      monthamount: '1.00',
    })),
  ];
  const { page, frame, amounts, calls } = await setup(
    t,
    {
      'products.prices': [{ material_code: 'A', cif_price: '2.00' }],
      'facts.report-amounts': source,
    },
    { afterCutoff: true },
  );
  const total = amounts.getByRole('row').filter({ hasText: '全国合计' }).first();
  await expect(total).toContainText('488.00');
  await expect(total).toContainText('508.00');
  await expect(total).toContainText('120.32（已知小计）');
  await expect(total).toContainText('大类估算1项（缺价1项，零价0项）');
  await expect(total).toContainText('含缺基地源金额');
  await expect(amounts.getByRole('row').filter({ hasText: '未归类' }).last()).toContainText(
    '198.00',
  );
  assert(
    calls.some(
      (call) => call.queryId === 'facts.report-amounts' && call.parameters.page_size === 5000,
    ),
  );
  await frame.getByLabel('基地筛选', { exact: true }).selectOption('郑州');
  await expect(amounts).toContainText('1条源金额无法归属当前筛选范围');
  await expect(amounts).toContainText('分别为10.00、10.00万元');
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '汤圆', exact: true }).check();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect(amounts).toContainText('199条源金额无法归属当前筛选范围');
  await expect(amounts).toContainText('分别为208.00、208.00万元');
  const pending = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  assert.equal(Number(exported[0]['生成需求金额']), 120.32);
  assert.match(exported[0]['覆盖情况'], /大类估算1项/);
  assert.equal(exported[0]['生成金额完整性'], '完整（含估算）');
  assert.equal(Number(exported[0]['差额']), -179.68);
  assert.equal(Number(exported[0]['未归属当前范围源金额条数']), 199);
});

test('跨月提报先显示已确认数量，金额等待独立完成', async (t) => {
  let releaseAmount;
  const holdAmount = new Promise((resolve) => {
    releaseAmount = resolve;
  });
  t.after(() => releaseAmount());
  const { frame, calls } = await mpsPage(
    t,
    config,
    async ({ queryId, parameters }) => {
      const isDecember = parameters.month === '2026-12-01';
      const amount = queryId.startsWith('facts.report-amounts');
      const report = queryId.startsWith('facts.report') && !amount;
      if (isDecember && queryId === 'facts.report-amounts.count') await holdAmount;
      const rows = ['products.detail', 'products.count'].includes(queryId)
        ? [
            {
              ...Object.fromEntries(
                (config.queries[queryId].columns ?? []).map((column) => [column, null]),
              ),
              material_code: 'A',
              target_base: '郑州',
              responsible_item: '汤圆',
              material_name: '产品A',
              series: '系列',
              product_item: '组',
              product_item_name: '组',
              stat_period: parameters.month,
            },
          ]
        : isDecember && (report || amount)
          ? [
              {
                ...Object.fromEntries(
                  (config.queries[queryId].columns ?? []).map((column) => [column, null]),
                ),
                belong_base: '郑州',
                material_code: 'A',
                ...(report
                  ? { plannum_total: 42, allnum_total: 43 }
                  : { ycplanamount: '84.00', monthamount: '86.00' }),
              },
            ]
          : [];
      return {
        rows: queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'separate-report-load',
      };
    },
    { time: '2026-11-18T12:00:00+08:00' },
  );
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption('2026-12');
  await expect(frame.getByRole('region', { name: '产品明细', exact: true })).toContainText(
    '1 个产品',
  );
  const report = frame.getByRole('region', { name: '销售提报', exact: true });
  await expect(report).toContainText('数量合计42件');
  await report.locator('.dc-card-head').scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      calls.some(
        ({ queryId, parameters }) =>
          queryId === 'facts.report-amounts.count' && parameters.month === '2026-12-01',
      ),
    )
    .toBe(true);
  await expect(report.getByRole('button', { name: '预览当前明细', exact: true })).toBeEnabled();
  await expect(report).toContainText('最终计划总金额：待补');
  releaseAmount();
  await expect(report).toContainText('最终计划总金额：86.00元');
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption('2027-01');
  await expect(report).toContainText('当前期间提报源未返回记录，数量待补。');
  await expect(report.getByText('正在读取…', { exact: true })).toHaveCount(0);
});

test('版本切换后的迟到金额响应不覆盖新版本，切回旧版本重新读取对应月份', async (t) => {
  let releaseOld;
  const oldRead = new Promise((resolve) => {
    releaseOld = resolve;
  });
  t.after(() => releaseOld());
  let held = false;
  const execute = async ({ queryId, parameters }) => {
    const monetary = queryId.startsWith('facts.report-amounts');
    if (queryId === 'facts.report-amounts.count' && parameters.month === '2026-11-01' && !held) {
      held = true;
      await oldRead;
    }
    const rows = ['products.detail', 'products.count'].includes(queryId)
      ? [
          {
            ...Object.fromEntries(
              (config.queries[queryId].columns ?? []).map((column) => [column, null]),
            ),
            material_code: 'A',
            target_base: '郑州',
            responsible_item: '汤圆',
            material_name: '产品A',
            series: '系列',
            product_item: '组',
            product_item_name: '组',
            stat_period: parameters.month,
          },
        ]
      : monetary
        ? [
            {
              belong_base: '郑州',
              material_code: 'A',
              ycplanamount: '1.00',
              monthamount: parameters.month === '2026-12-01' ? '120.00' : '990.00',
            },
          ]
        : [];
    return {
      rows: queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
      returnedColumns: config.queries[queryId].columns,
      configVersion: 'late-amount',
    };
  };
  const { frame } = await mpsPage(t, config, execute, { time: '2026-11-15T12:00:00+08:00' });
  const source = frame.getByRole('region', { name: '销售提报', exact: true });
  await expect(source.getByText('业务来源', { exact: true })).toBeVisible();
  await source.locator('.dc-card-head').scrollIntoViewIfNeeded();
  await expect.poll(() => held).toBe(true);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(frame.getByRole('region', { name: '产品明细', exact: true })).toContainText(
    '1 个产品',
  );
  await expect(source.getByText('业务来源', { exact: true })).toBeVisible();
  await source.locator('.dc-card-head').scrollIntoViewIfNeeded();
  await source.getByRole('button', { name: '口径说明', exact: true }).click();
  const help = source.getByRole('region', { name: '销售提报 · 口径说明', exact: true });
  await expect(help).toBeVisible();
  await expect(help).toContainText('最终计划总金额：120.00元');
  releaseOld();
  await expect(source).not.toContainText('990.00元');
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption('2026-11');
  await expect(source.getByText('业务来源', { exact: true })).toBeVisible();
  await source.locator('.dc-card-head').scrollIntoViewIfNeeded();
  await expect(source).toContainText('最终计划总金额：990.00元');
  await expect(source).not.toContainText('120.00元');
});

test('全部计价后仍解释缺基地零金额，通过工作簿定位且筛选后移除明细', async (t) => {
  const { page, frame, amounts } = await setup(t, {
    'facts.report-amounts': [
      { belong_base: '郑州', material_code: 'A', ycplanamount: '120.00', monthamount: '150.00' },
      { belong_base: '郑州', material_code: 'B', ycplanamount: '160.00', monthamount: '150.00' },
      { belong_base: null, material_code: 'A', ycplanamount: '0.00', monthamount: '0.00' },
    ],
  });
  const total = amounts.getByRole('row').filter({ hasText: '全国合计' }).first();
  await expect(total).toContainText('2/2项有效需求已计价');
  await expect(total).toContainText('缺基地1条');
  await expect(total).toContainText('最终金额为零1条');
  await expect(total).toContainText('待补');
  await expect(amounts).toContainText('即使金额为零');
  const download = async (name) => {
    const pending = page.waitForEvent('download');
    await amounts.getByRole('button', { name, exact: true }).click();
    const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  };
  const issues = await download('下载待补明细');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].SKU, 'A');
  assert.equal(issues[0].基地, '');
  assert.equal(issues[0]['最终计划金额（元）'], '0.00');
  assert.match(issues[0].原因, /缺基地/);
  const summary = await download('下载金额对比');
  assert.equal(summary[0].差额, '');
  assert.match(summary[0].覆盖情况, /缺基地1条.*最终金额为零1条/);
  if (process.env.MPS_RETEST_PROOF)
    await amounts.screenshot({ path: process.env.MPS_RETEST_PROOF + '/zero-source.png' });
  await frame.getByLabel('基地筛选', { exact: true }).selectOption('郑州');
  await expect(amounts.getByRole('button', { name: '下载待补明细' })).toHaveCount(0);
  await expect(amounts).toContainText('1条源金额无法归属当前筛选范围');
  await expect(amounts).toContainText('-60.00');
});

test('对比四列恰有两项超过十万，筛选小额 SKU 仍与两张预算表统一万元', async (t) => {
  const { frame, amounts } = await setup(t, {
    'products.prices': ['A', 'B'].map((material_code) => ({ material_code, cif_price: '0.01' })),
    'facts.report-amounts': [
      { belong_base: '郑州', material_code: 'A', ycplanamount: '14', monthamount: '14' },
      { belong_base: '郑州', material_code: 'B', ycplanamount: '0.5', monthamount: '0.5' },
    ],
  });
  await expect(amounts).toContainText('单位：万元');
  await frame.getByLabel('搜索当前步骤').fill('产品B');
  const total = amounts.getByRole('row').filter({ hasText: '当前范围' }).first();
  await expect(total.getByRole('cell').filter({ hasText: /^0\.50$/ })).toHaveCount(2);
  await expect(total).toContainText('-0.10');
  await expect(amounts).toContainText('单位：万元');
  for (const name of ['大类需求总表', '加工后的需求明细']) {
    await expect(frame.getByRole('table', { name, exact: true })).toContainText(
      '销售月度预算（万元）',
    );
  }
});

test('对比金额未达阈值整页元，原下载仍按万元', async (t) => {
  const { page, amounts } = await setup(t, {
    'products.prices': ['A', 'B'].map((material_code) => ({ material_code, cif_price: '0.01' })),
    'facts.report-amounts': ['A', 'B'].map((material_code) => ({
      belong_base: '郑州',
      material_code,
      ycplanamount: '5',
      monthamount: '0.5',
    })),
  });
  await expect(amounts).toContainText('单位：元。');
  const total = amounts.getByRole('row').filter({ hasText: '全国合计' }).first();
  await expect(total).toContainText('100000.00');
  await expect(total).toContainText('10000.00');
  const pending = page.waitForEvent('download');
  await amounts.getByRole('button', { name: '下载金额对比', exact: true }).click();
  const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  const [row] = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(row.金额单位, '万元');
  assert.equal(Number(row.月初计划金额), 10);
  assert.equal(Number(row.最终计划金额), 1);
});
