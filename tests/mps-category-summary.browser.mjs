import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { readFile } from 'node:fs/promises';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  openMpsCategoryFilter,
} from './helpers/mps-page.mjs';
import {
  openCategoryCalculation,
  beginAdjustment,
  saveAdjustment,
  adjustLeaf,
} from './helpers/mps-edit.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));

const holidayRows = (categories) =>
  [
    ['202612', '春节', '2027-02-06', -2],
    ['202701', '春节', '2027-02-06', -1],
    ['202702', '春节', '2027-02-06', 0],
    ['202703', '端午节', '2027-06-09', -3],
  ].flatMap(([mother_month, festival_name, mother_festival_date, month_offset]) =>
    [2024, 2025, 2026].flatMap((festival_year) => {
      const stat_month = `${Number(mother_month.slice(0, 4)) - (2027 - festival_year)}${mother_month.slice(4)}`;
      return categories.map(([, dimension_value]) => ({
        dimension_type: '基地+大类',
        stat_month,
        belong_base: '郑州',
        dimension_value,
        dimension_act_dl_qty: 200,
        last_year_dimension_act_dl_qty: 100,
        last_month_dimension_act_dl_qty: 100,
        national_dimension_fiscal_act_dl_qty: 1000,
        fiscal_year: String(festival_year),
        festival_name,
        festival_year,
        mother_festival_date,
        festival_date: `${festival_year}${mother_festival_date.slice(4)}`,
        mother_month,
        comparison_month: stat_month,
        month_offset,
        actual_start_date: `${stat_month.slice(0, 4)}-${stat_month.slice(4)}-01`,
        actual_end_date: `${stat_month.slice(0, 4)}-${stat_month.slice(4)}-28`,
      }));
    }),
  );

test('缺行保留可核实的提报拆分，最终预测和导出不再整组归零', (t) => checkSummary(t, true));
test('两侧均无可用拆分依据时保留步骤一大类需求并单列未分配量', (t) => checkSummary(t, true, true));
test('category monthly totals retain missing inputs and real zero, and filters match calculations and downloads', (t) =>
  checkSummary(t, false));
async function checkSummary(t, missingShare, noBasis = false) {
  const shipmentRead = Promise.withResolvers();
  t.after(shipmentRead.resolve);
  const { page, frame } = await mpsPage(t, config, async ({ queryId, parameters }) => {
    if (queryId === 'facts.shipment-latest' && parameters.month === '2026-11-01')
      await shipmentRead.promise;
    const products = [
      ['A', '甲类', 100],
      ['B', '乙类', 0],
    ];
    let rows = [];
    if (queryId.startsWith('facts.factory-actual'))
      rows = products.map(([code, , quantity]) => ({
        belong_base: '郑州',
        material_code: code,
        factory_qty: quantity,
      }));
    if (queryId.startsWith('facts.history'))
      rows = products.map(([code, , quantity]) => ({
        'agents_scm_cust_deliv_daily_di.belong_base': '郑州',
        'agents_scm_cust_deliv_daily_di.material_code': code,
        'agents_scm_cust_deliv_daily_di.act_dl_qty_total': quantity,
      }));
    if (queryId.startsWith('facts.plan-quantity'))
      rows = products.map(([material_code]) => ({
        belong_base: '郑州',
        material_code,
        plan_qty_total: 100,
        known_plan_qty_total: 100,
        source_plan_qty_total: 100,
        source_rows: 1,
        missing_rows: 0,
        duplicate_rows: 0,
      }));
    if (queryId.startsWith('category-history.'))
      rows = parameters.months.flatMap((stat_month) =>
        products.map(([dimension_value]) => ({
          dimension_type: '基地+产品',
          stat_month,
          belong_base: '郑州',
          dimension_value,
          dimension_act_dl_qty: 100,
          last_year_dimension_act_dl_qty: 100,
          last_month_dimension_act_dl_qty: 100,
          national_dimension_fiscal_act_dl_qty: 999999,
          base_fiscal_act_dl_qty: 1000,
          fiscal_year: `${Number(stat_month.slice(0, 4)) - (Number(stat_month.slice(4)) < 7 ? 1 : 0)}财年`,
          source_rows: 1,
        })),
      );
    if (queryId.startsWith('annual-pool.')) rows = [];
    if (queryId.startsWith('festival-history.')) rows = holidayRows(products);
    if (queryId === 'facts.shipment-history')
      rows = [
        {
          'agents_scm_cust_deliv_daily_di.belong_base': null,
          'agents_scm_cust_deliv_daily_di.material_code': 'A',
          'agents_scm_cust_deliv_daily_di.act_dl_qty_total': 200,
        },
      ];
    return {
      rows: queryId.endsWith('.count')
        ? [{ total: rows.length }]
        : rows.map((row) => ({
            ...Object.fromEntries(config.queries[queryId].columns.map((column) => [column, null])),
            ...row,
          })),
      returnedColumns: config.queries[queryId].columns,
      configVersion: 'category-summary-source',
      totalRowCount: rows.length,
      offset: 0,
      hasMorePages: false,
      dataStatus: missingShare && queryId === 'facts.history-annual' ? 'partial' : 'ok',
      warnings: [],
    };
  });
  await page.clock.setFixedTime(new Date('2026-11-22T12:00:00+08:00'));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await creation.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(
    frame.getByRole('region', { name: '数据加载进度' }).getByRole('progressbar'),
  ).toBeVisible();
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '大类.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,甲产品,甲类,系列,组,,\n郑州,B,乙产品,乙类,系列,组,,\n郑州,C,丙产品,丙类,系列,组,,'.replace(
        '丙类',
        missingShare ? '甲类' : '丙类',
      ),
    ),
  });
  const matrix = frame.getByRole('region', { name: '大类预估需求数量', exact: true });
  const total = () => matrix.getByRole('row').filter({ hasText: /^全国/ });
  await expect(total().locator('.dc-demand-amount')).toHaveText(['待补', '待补', '待补', '待补'], {
    timeout: 15000,
  });
  shipmentRead.resolve();
  await expect(matrix.getByRole('button', { name: '调整', exact: true })).toHaveCount(0);
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: '计划.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,甲产品,甲类,系列,组,100,100\n2026-12,郑州,B,乙产品,乙类,系列,组,100,100'.replace(
        '组,100,100',
        noBasis ? '组,0,0' : '组,100,100',
      ),
    ),
  });
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  await expect(frame.getByRole('button', { name: '读取三年同比源值', exact: true })).toBeEnabled();
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await frame.getByLabel('数据截止日', { exact: true }).fill('2026-11-22');
  await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
    name: '发货.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库,近30天日均发货\n2026-11,郑州,A,甲产品,甲类,系列,组,100,0,0,0,0,0,0,0\n2026-11,郑州,B,乙产品,乙类,系列,组,0,0,0,0,0,0,0,0',
    ),
  });
  await beginAdjustment(frame);
  await frame.getByLabel('全国合计 整月预估发货', { exact: true }).fill('100');
  await saveAdjustment(frame);
  await expect(frame.getByRole('button', { name: '保存调整', exact: true })).toHaveCount(0);
  await expect(
    frame.getByRole('button', { name: '全国合计 整月预估发货 计算过程', exact: true }),
  ).toHaveText('100');
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  const expected = noBasis ? '50' : '100';
  await expect(total().locator('.dc-demand-amount')).toHaveText([expected, '100', '待补', '待补']);
  if (missingShare) {
    const help = frame.getByRole('button', { name: '上一财年发运占比缺失明细与影响' });
    await help.click();
    const panel = frame.getByRole('region', { name: '上一财年发运占比缺失明细与影响' });
    await expect(panel).toContainText('郑州 · A');
    await expect(panel).toContainText('步骤③');
    await page.keyboard.press('Escape');
    await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
    const summary = frame.getByRole('table', { name: '大类需求总表', exact: true });
    const cells = summary.getByRole('row').filter({ hasText: '甲类' }).getByRole('cell');
    await expect(cells.nth(6)).toHaveText(expected);
    await expect(cells.nth(9)).toHaveText(noBasis ? '0' : '100');
    await expect(summary.locator('tbody tr').first().getByRole('cell').nth(6)).toHaveText(expected);
    const pending = page.waitForEvent('download');
    await frame.getByRole('button', { name: '下载大类需求总表', exact: true }).click();
    const book = XLSX.read(await mpsDownloadText(await (await pending).path()), {
      type: 'string',
      raw: true,
    });
    const row = XLSX.utils
      .sheet_to_json(book.Sheets[book.SheetNames[0]])
      .find((row) => row.大类 === '甲类');
    assert.equal(Number(row['26-12 有效需求']), Number(expected));
    assert.equal(Number(row['26-12 大类未分配需求']), noBasis ? Number(expected) : 0);
    assert.equal(Number(row['26-12 最终预测（可调整）']), noBasis ? 0 : 100);
    return;
  }
  await expect(total().getByRole('cell').nth(1)).toContainText('已知小计 · 1项待补');
  await openCategoryCalculation(frame);
  const calculation = frame.getByRole('region', { name: '逐月测算', exact: true });
  await expect(calculation.locator('tbody tr')).toHaveCount(12);
  const calendar = calculation.getByRole('radio', { name: '自然月', exact: true });
  await expect(calendar).toBeChecked();
  await calculation.getByRole('radio', { name: '节日推算', exact: true }).check();
  await calculation
    .getByLabel('评估节日', { exact: true })
    .selectOption(JSON.stringify(['春节', '2027-02-06']));
  await expect(calculation).toContainText('自然月补齐');
  await expect(calculation).toContainText('无法核清覆盖范围');
  await expect(calculation.getByRole('button', { name: '重试节日发货' })).toHaveCount(0);
  await expect(
    calculation.getByRole('button', { name: '下载测算明细', exact: true }),
  ).toBeEnabled();
  const festivalDownload = page.waitForEvent('download');
  await calculation.getByRole('button', { name: '下载测算明细', exact: true }).click();
  const festivalCsv = await mpsDownloadText(await (await festivalDownload).path());
  assert.match(festivalCsv, /自然月补齐/);
  await calculation.getByRole('button', { name: '改用自然月', exact: true }).click();
  await expect(calendar).toBeChecked();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  const summary = frame.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(summary.getByRole('columnheader')).toHaveText([
    '大类',
    '26-11 销售月度预算（元）',
    '26-11 销售月度预算达成率',
    '26-11 预估发货',
    '26-12 销售提报总量',
    '26-12 模型预测',
    '26-12 有效需求',
    '26-12 人工导入',
    '26-12 预测偏差',
    '26-12 最终预测（可调整）',
    '27-1 模型预测',
    '27-1 有效需求',
    '27-1 人工导入',
    '27-1 预测偏差',
    '27-1 最终预测（可调整）',
    '27-2 需求',
    '27-2 人工导入',
    '27-2 预测偏差',
    '27-2 最终预测（可调整）',
    '27-3 库存参考',
    '调整备注',
  ]);
  await expect(summary.locator('tbody tr').first().getByRole('cell').first()).toHaveText('全国');
  const firstSummary = summary.getByRole('row').filter({ hasText: '甲类' });
  await expect(firstSummary.getByRole('cell').nth(4)).toHaveText('100');
  await expect(firstSummary.getByRole('cell').nth(6)).toHaveText('100');
  await frame.getByText('预览大类计算过程', { exact: true }).click();
  await frame.getByLabel('计算大类', { exact: true }).selectOption('甲类');
  await frame.getByLabel('计算月份', { exact: true }).selectOption('2026-12');
  const evidenceDownload = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载当前计算过程', exact: true }).click();
  const evidenceCsv = await mpsDownloadText(await (await evidenceDownload).path());
  assert.match(evidenceCsv, /2025-12 对 2025-11/);
  const evidenceBook = XLSX.read(evidenceCsv, { type: 'string', raw: true });
  const evidenceRows = XLSX.utils.sheet_to_json(evidenceBook.Sheets[evidenceBook.SheetNames[0]]);
  const evidenceBasis = (step) => evidenceRows.find((row) => row['步骤'] === step)['计算依据'];
  assert.match(
    evidenceBasis('近三月计划数量'),
    /26-\d{1,2}、26-\d{1,2}、26-\d{1,2} 历史计划数量合计/,
  );
  assert.match(
    evidenceBasis('近三月历史占比合计'),
    /26-\d{1,2}、26-\d{1,2}、26-\d{1,2} 历史同期占比合计/,
  );
  assert.match(evidenceBasis('同期平均占比'), /25-12/);
  assert.match(evidenceBasis('环比起点'), /26-11 预估发货/);
  await expect(frame.getByRole('table', { name: '三年历史计算依据', exact: true })).toContainText(
    '25-11',
  );
  const summaryDownload = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载大类需求总表', exact: true }).click();
  const summaryBook = XLSX.read(await mpsDownloadText(await (await summaryDownload).path()), {
    type: 'string',
    raw: true,
  });
  const [summaryHeader, ...summaryValues] = XLSX.utils.sheet_to_json(
    summaryBook.Sheets[summaryBook.SheetNames[0]],
    { header: 1 },
  );
  assert.deepEqual(
    summaryHeader.slice(1, 22),
    (await summary.getByRole('columnheader').allTextContents()).with(
      1,
      '26-11 销售月度预算（万元）',
    ),
  );
  assert.doesNotMatch(summaryHeader.join(' '), /M\+\d/);
  assert.deepEqual(summaryHeader.slice(-6), [
    '26-12 销售提报完整性',
    '26-12 模型完整性',
    '27-1 模型完整性',
    '26-12 导入覆盖',
    '27-1 导入覆盖',
    '27-2 导入覆盖',
  ]);
  assert.equal(summaryValues[0][1], '全国');
  assert.equal(Number(summaryValues.find((row) => row[1] === '甲类')[5]), 100);
  await frame.getByText('有效需求计算核对', { exact: true }).click();
  const demandCheck = frame.getByRole('region', { name: '有效需求计算核对', exact: true });
  const checkRows = demandCheck.getByRole('table', { name: '逐类月需求核对', exact: true });
  const firstCheck = checkRows.getByRole('row').filter({ hasText: /^甲类26-12/ });
  await expect(firstCheck).toContainText('100');
  await expect(firstCheck).toContainText('完整可计算');
  const missingCheck = checkRows.getByRole('row').filter({ hasText: /^丙类26-12/ });
  await expect(missingCheck).toContainText('大类总量未生成');
  await expect(missingCheck).toContainText('发货');
  const checkDownload = page.waitForEvent('download');
  await demandCheck.getByRole('button', { name: '下载需求计算核对', exact: true }).click();
  const checkCsv = await mpsDownloadText(await (await checkDownload).path());
  assert.match(checkCsv, /统计基月/);
  assert.match(checkCsv, /拆分前大类需求/);
  assert.match(checkCsv, /基地SKU首个缺项/);
  assert.match(checkCsv, /2026-11/);
  assert.match(checkCsv, /大类总量未生成/);
  const checkBook = XLSX.read(checkCsv, { type: 'string', raw: true });
  const checkRecords = XLSX.utils.sheet_to_json(checkBook.Sheets[checkBook.SheetNames[0]], {
    defval: '',
  });
  const checkedFirst = checkRecords.find(
    (row) => row['大类'] === '甲类' && row['月份'] === '2026-12',
  );
  assert.equal(Number(checkedFirst['拆分前大类需求']), 100);
  assert.equal(Number(checkedFirst['有效大类需求']), 100);
  assert.equal(Number(checkedFirst['已算条数']), 1);
  assert.equal(Number(checkedFirst['待补条数']), 0);
  const checkedMissing = checkRecords.find(
    (row) => row['粒度'] === '大类月份' && row['大类'] === '丙类' && row['月份'] === '2026-12',
  );
  const checkedMissingSku = checkRecords.find(
    (row) =>
      row['粒度'] === '基地SKU首个缺项' && row['产品编码'] === 'C' && row['月份'] === '2026-12',
  );
  assert.equal(checkedMissingSku['基地'], '郑州');
  assert.equal(checkedMissingSku['首个断点原因'], checkedMissing['首个断点原因']);
  assert.match(checkedMissingSku['首个断点原因'], /发货/);
  await missingCheck.getByRole('button', { name: '查看原因', exact: true }).click();
  const reason = frame.getByRole('region', {
    name: '丙类 26-12 · 首个断点原因',
    exact: true,
  });
  await expect(reason).toContainText(checkedMissing['首个断点原因']);
  await page.keyboard.press('Escape');
  await expect(reason).toBeHidden();
  await frame.locator('.ap-page-tab').filter({ hasText: '产能评估与缺口' }).click();
  await frame.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(frame.getByRole('button', { name: '重新评估', exact: true })).toBeEnabled();
  await frame.locator('.ap-page-tab').filter({ hasText: '产销存报告' }).click();
  await frame.getByRole('button', { name: '分厂计划', exact: true }).click();
  const plantSummary = frame.getByRole('table', { name: '全国计划总量' });
  await expect(plantSummary.locator('tbody tr')).toHaveCount(3);
  const plantDetail = frame.getByRole('table', { name: '分厂计划明细' });
  await expect(plantDetail).toContainText('产品系列');
  await expect(plantDetail).toContainText('第一周日均');
  const checkWidth = async () => {
    const area = frame.getByRole('region', { name: '分厂计划明细滚动区' });
    await area.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        area.evaluate((node) => {
          node.scrollLeft = node.scrollWidth;
          const card = node.closest('.dc-card');
          return node.scrollLeft > 0 && card.scrollWidth <= card.clientWidth + 1;
        }),
      )
      .toBe(true);
    await area.evaluate((node) => {
      node.scrollLeft = 0;
    });
  };
  await page.getByRole('button', { name: '中间区域最大，隐藏会话区' }).click();
  await checkWidth();
  await page.getByRole('button', { name: '同时显示中间区域和会话区' }).click();
  const root = page.locator('#root');
  const oldWidth = await root.evaluate((node) => node.style.width);
  await root.evaluate((node) => {
    node.style.width = '900px';
  });
  await checkWidth();
  if (process.env.MPS_FACTORY_PROOF) {
    await plantDetail.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.MPS_FACTORY_PROOF });
  }
  await root.evaluate((node, width) => {
    node.style.width = width;
  }, oldWidth);
  const factoryExport = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载分厂计划', exact: true }).click();
  const workbook = XLSX.read(await readFile(await (await factoryExport).path()));
  assert.ok(workbook.SheetNames.includes('分厂计划明细'));
  const factoryRows = XLSX.utils.sheet_to_json(workbook.Sheets['分厂计划明细']);
  assert.ok(
    factoryRows.length > 0 &&
      factoryRows.every(
        (x) =>
          Object.hasOwn(x, '第四周日均计划') &&
          x.第四周日均计划 === x.日均计划 &&
          x.日均计划 === (x.生产天数 > 0 && !x.待补记录 ? x['月计划（件）'] / x.生产天数 : '待补'),
      ),
  );
  await frame.getByRole('button', { name: '产销存汇总', exact: true }).click();
  const reportDownload = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载产销存分层汇总及明细', exact: true }).click();
  const reportCsv = await mpsDownloadText(await (await reportDownload).path());
  assert.match(reportCsv, /需求数量/);
  assert.doesNotMatch(reportCsv, /春节/);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await openCategoryCalculation(frame);
  await calendar.check();
  await expect(
    matrix.getByRole('row').filter({ hasText: '甲类' }).locator('.dc-demand-amount'),
  ).toHaveText(['100', '100', '待补', '待补']);
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '乙类', exact: true }).check();
  await expect(total().locator('.dc-demand-amount')).toHaveText(['0', '0', '待补', '待补']);
  await expect(total().getByRole('cell').nth(1)).not.toContainText('待补');
  await expect(calculation.locator('tbody tr')).toHaveCount(4);
  await expect(calculation.locator('tbody tr td:first-child')).toHaveText([
    '乙类',
    '乙类',
    '乙类',
    '乙类',
  ]);
  await expect(calculation).toContainText('2 / 4 项可计算');
  const downloading = page.waitForEvent('download');
  await calculation.getByRole('button', { name: '下载测算明细', exact: true }).click();
  const csv = await mpsDownloadText(await (await downloading).path());
  assert.match(csv, /乙类/);
  assert.doesNotMatch(csv, /甲类|丙类/);
  const returnedFilter = await openMpsCategoryFilter(frame);
  await returnedFilter.getByRole('button', { name: '清空筛选', exact: true }).click();
  await expect(total().locator('.dc-demand-amount').first()).toHaveText('100');
  await expect(calculation.locator('tbody tr')).toHaveCount(12);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  const uploadDemand = async (body) => {
    await frame.getByLabel('选择需求修正Excel或CSV', { exact: true }).setInputFiles({
      name: '需求预测.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('基地,SKU,月份,修正数量,调整原因,说明\n' + body),
    });
    await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  };
  const summaryCells = firstSummary.getByRole('cell');
  const before = await summaryCells.allTextContents();
  await uploadDemand('郑州,A,2026-12,80,销售变化,');
  await expect(summaryCells.nth(9)).toHaveText('100');
  await expect(summaryCells.nth(7)).toHaveText('');
  await uploadDemand(
    '全国,A,2026-12,130,销售变化,\n全国,A,2027-01,140,销售变化,\n全国,A,2027-02,150,销售变化,',
  );
  for (const [index, expected] of [
    [6, '100'],
    [7, '130'],
    [8, '+30'],
    [9, '100'],
    [11, '100'],
    [12, '140'],
    [13, '+40'],
    [14, '100'],
    [16, '150'],
    [17, ''],
    [18, before[18]],
  ])
    await expect(summaryCells.nth(index)).toHaveText(expected);
  const compareDownload = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
  const bookAfter = XLSX.read(await mpsDownloadText(await (await compareDownload).path()), {
    type: 'string',
    raw: true,
  });
  const comparisons = XLSX.utils.sheet_to_json(bookAfter.Sheets[bookAfter.SheetNames[0]], {
    defval: '',
  });
  for (const [base, imported, deviation] of [
    ['全国', 130, 30],
    ['郑州', 80, -20],
  ]) {
    const item = comparisons.find(
      (row) =>
        row['基地'] === base &&
        row['产品编码'] === 'A' &&
        row['月份'] === '2026-12' &&
        ['全国SKU汇总', '基地SKU'].includes(row['粒度']),
    );
    assert.deepEqual(
      [item['系统需求数量'], item['人工导入'], item['预测偏差'], item['最终预测']].map(Number),
      [100, imported, deviation, 100],
    );
  }
  const target = { category: '甲类', group: '组', code: 'A', base: '郑州', month: '2026-12' };
  const baseFilter = frame.getByLabel('基地筛选', { exact: true });
  await baseFilter.selectOption('郑州');
  await expect(summaryCells.nth(7)).toHaveText('80');
  await expect(summaryCells.nth(8)).toHaveText('-20');
  await expect(summaryCells.nth(9)).toHaveText('100');
  if (process.env.MPS_FORECAST_PROOF) {
    await page.screenshot({ path: process.env.MPS_FORECAST_PROOF + '/comparison.png' });
    await (await compareDownload).saveAs(process.env.MPS_FORECAST_PROOF + '/comparison.xlsx');
  }
  await baseFilter.selectOption('');
  await adjustLeaf(frame, target, 115, '销售变化');
  await expect(summaryCells.nth(9)).toHaveText('115');
  await uploadDemand('郑州,A,2026-12,0,,');
  await expect(summaryCells.nth(9)).toHaveText('115');
  await expect(summaryCells.nth(7)).toHaveText('130');
  await adjustLeaf(frame, target, '', '数据纠错');
  await expect(summaryCells.nth(9)).toHaveText('100');
  await baseFilter.selectOption('郑州');
  await expect(summaryCells.nth(7)).toHaveText('0');
  await expect(summaryCells.nth(8)).toHaveText('-100');
  await baseFilter.selectOption('');
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await expect(total().locator('.dc-demand-amount').first()).toHaveText('100');
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  await expect(frame.getByRole('button', { name: '读取三年同比源值', exact: true })).toBeEnabled();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect(firstSummary.getByRole('cell').nth(7)).toHaveText('130');
  await expect(firstSummary.getByRole('cell').nth(9)).toHaveText('100');
  await frame.locator('.ap-page-tab').filter({ hasText: '产能评估与缺口' }).click();
  await frame.getByRole('button', { name: '重新评估', exact: true }).click();
  await expect(frame.getByRole('button', { name: '重新评估', exact: true })).toBeEnabled();
  await frame.locator('.ap-page-tab').filter({ hasText: '产销存报告' }).click();
  const adoptedDownload = page.waitForEvent('download');
  await frame.getByRole('button', { name: '导出产销存结果', exact: true }).click();
  const adoptedBook = XLSX.read(await mpsDownloadText(await (await adoptedDownload).path()), {
    type: 'string',
    raw: true,
  });
  const adoptedRows = XLSX.utils.sheet_to_json(adoptedBook.Sheets[adoptedBook.SheetNames[0]], {
    defval: '',
  });
  for (const [month, quantity] of [
    ['2026-12', 100],
    ['2027-01', 100],
    ['2027-02', ''],
  ]) {
    const leaf = adoptedRows.find(
      (row) => row['产品编码'] === 'A' && row['基地'] === '郑州' && row['月份'] === month,
    );
    assert.equal(leaf['需求数量'], String(quantity));
  }
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await uploadDemand('全国,A,2026-12,1000,,\n郑州,A,2026-12,0,,');
  await expect(summaryCells.nth(7)).toHaveText('1,000');
  await expect(summaryCells.nth(9)).toHaveText('100');
  await frame.locator('.ap-page-tab').filter({ hasText: '产销存报告' }).click();
  await expect(frame.getByText('输入已变化，需重新评估', { exact: false })).toHaveCount(0);
  const afterImport = page.waitForEvent('download');
  await frame.getByRole('button', { name: '导出产销存结果', exact: true }).click();
  const exported = XLSX.read(await mpsDownloadText(await (await afterImport).path()), {
    type: 'string',
    raw: true,
  });
  assert.deepEqual(
    XLSX.utils.sheet_to_json(exported.Sheets[exported.SheetNames[0]], { defval: '' }),
    adoptedRows,
  );
  if (process.env.MPS03_EVIDENCE_DIR)
    await page.screenshot({ path: `${process.env.MPS03_EVIDENCE_DIR}/category-summary.png` });
}

for (const mode of ['traceable', 'failed', 'partial', 'partial-year', 'missing-year']) {
  test(`节日窗口按池内基地SKU计算并逐组补齐自然月：${mode}`, async (t) => {
    const { page, frame } = await mpsPage(
      t,
      config,
      async ({ queryId, parameters }) => {
        const products = [
          ['A', '甲类'],
          ['B', '乙类'],
        ];
        let rows = [];
        if (queryId.startsWith('facts.factory-actual'))
          rows = products.map(([code]) => ({
            belong_base: '郑州',
            material_code: code,
            factory_qty: 100,
          }));
        if (queryId.startsWith('facts.history'))
          rows = products.map(([code]) => ({
            'agents_scm_cust_deliv_daily_di.belong_base': '郑州',
            'agents_scm_cust_deliv_daily_di.material_code': code,
            'agents_scm_cust_deliv_daily_di.act_dl_qty_total': 100,
          }));
        if (queryId === 'facts.shipment-history')
          rows = [
            ['A', 200],
            ['B', 9999],
            ['OUT', 99999],
          ].map(([code, value]) => ({
            'agents_scm_cust_deliv_daily_di.belong_base': '郑州',
            'agents_scm_cust_deliv_daily_di.material_code': code,
            'agents_scm_cust_deliv_daily_di.act_dl_qty_total': value,
          }));
        if (queryId.startsWith('facts.plan-quantity'))
          rows = products.map(([material_code]) => ({
            belong_base: '郑州',
            material_code,
            plan_qty_total: 100,
            known_plan_qty_total: 100,
            source_plan_qty_total: 100,
            source_rows: 1,
            missing_rows: 0,
            duplicate_rows: 0,
          }));
        if (queryId.startsWith('category-history.'))
          rows = parameters.months.flatMap((stat_month) =>
            products.map(([dimension_value]) => ({
              dimension_type: '基地+产品',
              stat_month,
              belong_base: '郑州',
              dimension_value,
              dimension_act_dl_qty: 100,
              fiscal_year: `${Number(stat_month.slice(0, 4)) - (Number(stat_month.slice(4)) < 7 ? 1 : 0)}财年`,
              source_rows: 1,
            })),
          );
        if (queryId.startsWith('annual-pool.'))
          rows = ['2026-12', '2027-01', '2027-02', '2027-03'].flatMap((stat_month) =>
            products.map(([material_code]) => ({
              stat_month,
              belong_base: '郑州',
              material_code,
              source_rows: 1,
              missing_qty: 0,
              duplicate_rows: 0,
              demand_qty: 100,
            })),
          );
        if (queryId.startsWith('festival-history.')) {
          if (mode === 'failed') throw Error('DATA_PERMISSION_DENIED');
          rows = holidayRows([['A', '甲类']]).filter(
            (row) =>
              row.mother_month === '202702' &&
              (mode !== 'missing-year' || row.festival_year !== 2024),
          );
        }
        return {
          rows: queryId.endsWith('.count')
            ? [{ total: rows.length }]
            : rows.map((row) => ({
                ...Object.fromEntries(
                  config.queries[queryId].columns.map((column) => [column, null]),
                ),
                ...row,
              })),
          returnedColumns: config.queries[queryId].columns,
          configVersion: 'festival-sku-fixture',
          totalRowCount: rows.length,
          offset: 0,
          hasMorePages: false,
          dataStatus:
            queryId === 'facts.shipment-history' &&
            (mode === 'partial' || (mode === 'partial-year' && parameters.start.startsWith('2024')))
              ? 'partial'
              : 'ok',
          warnings: [],
        };
      },
      { time: '2026-11-22T12:00:00+08:00' },
    );
    await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
      name: '产品.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,甲产品,甲类,系列,组,,\n郑州,B,乙产品,乙类,系列,组,,',
      ),
    });
    await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
      name: '计划.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,甲产品,甲类,系列,组,100,100\n2026-12,郑州,B,乙产品,乙类,系列,组,100,100',
      ),
    });
    await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
    await frame.getByLabel('数据截止日', { exact: true }).fill('2026-11-22');
    await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
      name: '发货.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库,近30天日均发货\n2026-11,郑州,A,甲产品,甲类,系列,组,100,0,0,0,0,0,0,0\n2026-11,郑州,B,乙产品,乙类,系列,组,100,0,0,0,0,0,0,0',
      ),
    });
    await beginAdjustment(frame);
    await frame.getByLabel('全国合计 整月预估发货', { exact: true }).fill('200');
    await saveAdjustment(frame);
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    await openCategoryCalculation(frame);
    const calculation = frame.getByRole('region', { name: '逐月测算', exact: true });
    await calculation.getByRole('radio', { name: '节日推算', exact: true }).check();
    await expect(calculation).toContainText(
      ['failed', 'partial', 'partial-year'].includes(mode)
        ? '整组用自然月补齐'
        : '缺项按对应大类和月份用自然月补齐',
    );
    await expect(
      calculation.getByRole('columnheader', { name: '采用环比', exact: true }),
    ).toBeVisible();
    await expect(calculation.locator('tbody tr').first().locator('td').nth(3)).toHaveText('1');
    const pending = page.waitForEvent('download');
    await calculation.getByRole('button', { name: '下载测算明细', exact: true }).click();
    const book = XLSX.read(await mpsDownloadText(await (await pending).path()), {
      type: 'string',
      raw: true,
    });
    const records = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
    const find = (category, month) =>
      records.find((row) => row['大类'] === category && row['月份'].startsWith(month));
    const expected = mode === 'traceable' ? 200 : mode === 'missing-year' ? 500 / 3 : 100;
    const basis =
      mode === 'traceable' ? '春节' : mode === 'missing-year' ? '春节 + 自然月补齐' : '自然月补齐';
    assert.ok(Math.abs(Number(find('甲类', '2027-02')['系统需求数量']) - expected) < 0.01);
    assert.equal(find('甲类', '2027-02')['推算口径'], basis);
    assert.equal(Number(find('乙类', '2027-02')['系统需求数量']), 100);
    assert.equal(find('乙类', '2027-02')['推算口径'], '自然月补齐');
    assert.equal(find('甲类', '2026-12')['推算口径'], '自然月补齐');
    assert.equal(find('甲类', '2026-12')['采用环比'], '100.00%');
    await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
    const processedDownload = page.waitForEvent('download');
    await frame.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
    const processedBook = XLSX.read(await mpsDownloadText(await (await processedDownload).path()), {
      type: 'string',
      raw: true,
    });
    const processed = XLSX.utils.sheet_to_json(processedBook.Sheets[processedBook.SheetNames[0]]);
    assert.ok(
      processed.some(
        (row) => row['产品编码'] === 'A' && row['月份'] === '2027-02' && row['推算口径'] === basis,
      ),
    );
    assert.ok(
      processed.some(
        (row) =>
          row['产品编码'] === 'B' && row['月份'] === '2027-02' && row['推算口径'] === '自然月补齐',
      ),
    );
  });
}
