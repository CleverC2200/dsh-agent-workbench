import { openMpsProductDetails, waitForProductImport } from './helpers/mps-page.mjs';
import { openCategoryCalculation } from './helpers/mps-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { authorPage } from './helpers/author-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';

async function confirmation(t) {
  const page = await authorPage(t);
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: '需求确认', exact: true })).toBeVisible();
  return { page, frame };
}

async function createVersion(frame, month) {
  await frame
    .locator('body')
    .page()
    .clock.setFixedTime(new Date(`${month}-15T12:00:00+08:00`));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
}

test('MPS keeps confirmed sources awaiting a Host, including forecast awaiting a Host and formal save disabled', async (t) => {
  const { page, frame } = await confirmation(t);
  const helpToggle = frame.getByRole('button', { name: '页面说明', exact: true });
  const help = frame.getByRole('region', { name: '页面说明', exact: true });
  await expect(helpToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(help).toBeHidden();
  await helpToggle.press('Enter');
  await expect(helpToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(helpToggle).toBeFocused();
  await expect(help).toContainText('表格调整先预览，点击“保存调整”后才写入本地版本');
  await expect(frame.locator('dialog[open]')).toHaveCount(0);
  await helpToggle.click();
  await expect(help).toBeHidden();
  await expect(frame.getByRole('button', { name: '保存调整', exact: true })).toHaveCount(0);
  await expect(frame.locator('.dc-page-head').getByText('本地草稿', { exact: true })).toHaveCount(
    0,
  );
  await expect(frame.locator('.ap-page-tab')).toHaveCount(7);
  for (const name of ['销售提报', '模型预测', '历史同期发货']) {
    const source = frame.getByRole('region', { name, exact: true });
    await expect(source.getByText('待同步', { exact: true })).toBeVisible();
    await expect(source.getByRole('button', { name: '同步', exact: true })).toBeDisabled();
  }
  await expect(frame.getByRole('region', { name: '系统派生口径参数' })).toBeVisible();
  await expect(frame.getByRole('heading', { name: '大类预估需求数量', exact: true })).toBeVisible();
  assert.equal(await page.evaluate(() => window.peerDraft), '历史草稿，请保留。');
  for (const label of [
    '本月预估发货',
    '需求加工与收敛',
    '主数据对应关系',
    '约束与配置',
    '产能评估与缺口',
    '产销存报告',
  ]) {
    await frame.locator('.ap-page-tab').filter({ hasText: label }).click();
    await expect(frame.getByRole('button', { name: 'Studio / 人物设置', exact: true })).toHaveCount(
      0,
    );
    await expect(frame.getByText('AI 助手设置', { exact: true })).toHaveCount(0);
  }
});

test('MPS product relationships stay in their local month draft and can be edited without claiming historical inheritance', async (t) => {
  const { frame } = await confirmation(t);
  const months = frame.getByLabel('评估月份选择', { exact: true });
  const originalMonth = await months.inputValue();
  await createVersion(frame, '2026-12');
  await expect(frame.getByLabel('评估月份选择')).toHaveValue('2026-12');
  const products = await openMpsProductDetails(frame);
  await products.getByLabel('每页产品条数').selectOption('25');
  await products.getByRole('button', { name: '新增产品', exact: true }).click();
  const editor = frame.getByRole('dialog', { name: '新增产品', exact: true });
  await expect(editor.getByLabel('基地名称', { exact: true })).toHaveCount(0);
  await expect(editor).toContainText('默认适用五基地：郑州、遂平、华东、华南、西南');
  for (const [label, value] of Object.entries({
    产品编码: 'P1',
    产品名称: '新品',
    大类: '汤圆',
    系列: '系列甲',
    物料组: '物料组乙',
    替换物料编码: 'OLD1',
    替换品名称: '老品',
  }))
    await editor.getByLabel(label, { exact: true }).fill(value);
  await editor.getByRole('button', { name: '新增', exact: true }).click();
  await expect(products.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
  await frame.getByRole('button', { name: '页面说明', exact: true }).click();
  await expect(frame.getByRole('region', { name: '页面说明', exact: true })).toContainText(
    '自身历史与替换品历史按系数合计',
  );
  await frame.getByRole('button', { name: '页面说明', exact: true }).click();
  await months.selectOption(originalMonth);
  await frame.getByLabel('评估版本选择').selectOption('local-1');
  await expect(products.getByRole('cell', { name: 'P1', exact: true })).toHaveCount(0);
  await months.selectOption('2026-12');
  await frame.getByLabel('评估版本选择').selectOption('local-2');
  await expect(products.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
  await products.getByRole('button', { name: '编辑 P1', exact: true }).click();
  const editing = frame.getByRole('dialog', { name: '修改产品', exact: true });
  await editing.getByLabel('产品名称', { exact: true }).fill('新版名称');
  await editing.getByRole('button', { name: '保存', exact: true }).click();
  await expect(products.getByRole('cell', { name: '新版名称', exact: true })).toBeVisible();
  await frame.getByRole('button', { name: '本月预估发货', exact: false }).first().click();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await expect(products.getByRole('cell', { name: 'P1', exact: true })).toBeVisible();
  await products.getByRole('button', { name: '删除 P1', exact: true }).click();
  await expect(products.getByRole('cell', { name: 'P1', exact: true })).toHaveCount(0);
});

const headers = '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量';
test('MPS rejects reversed known replacement fields in edits and imports while preserving unknown codes', async (t) => {
  const { frame } = await confirmation(t);
  const header = '基地,产品编码,产品名称,大类,系列,物料组,物料组名称,老品编码,老品名称';
  const uploadProducts = (row) =>
    frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
      name: '产品校验.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(header + '\n' + row),
    });
  await uploadProducts(',NEW1,新品甲,汤圆,系列甲,组甲,物料组甲,00123,老品甲');
  const products = await openMpsProductDetails(frame);
  await products.getByRole('button', { name: '编辑 NEW1', exact: true }).click();
  const editor = frame.getByRole('dialog', { name: '修改产品', exact: true });
  await editor.getByLabel('替换物料编码', { exact: true }).fill('老品甲');
  await editor.getByLabel('替换品名称', { exact: true }).fill('00123');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('填反');
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await uploadProducts(',NEW1,新品甲,汤圆,系列甲,组甲,物料组甲,老品甲,00123');
  await expect(products.getByRole('alert')).toContainText('第2行');
  await expect(products.getByRole('cell', { name: '00123', exact: true })).toBeVisible();
  await products.getByRole('button', { name: '编辑 NEW1', exact: true }).click();
  await editor.getByLabel('替换物料编码', { exact: true }).fill('000-UNKNOWN');
  await editor.getByLabel('替换品名称', { exact: true }).fill('资料外老品');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(products.getByRole('cell', { name: '000-UNKNOWN', exact: true })).toBeVisible();
});
const reportProductCsv =
  '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,P1,产品一,汤圆,系列甲,组甲,,\n华东,P2,产品二,汤圆,系列甲,组乙,,';
const reportCsv =
  headers +
  '\n2026-12,郑州,P1,产品一,汤圆,系列甲,组甲,10,12\n2026-12,郑州,P1,产品一,汤圆,系列甲,组甲,5,0\n2026-12,华东,P2,产品二,汤圆,系列甲,组乙,0,\n2026-11,华南,P3,其他月份,饺子,系列乙,组丙,999,999';
async function upload(frame, label, text) {
  await frame
    .getByLabel(label, { exact: true })
    .setInputFiles({ name: '核对.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
}

test('MPS reads CSV atomically and uses the same selected-period rows for coverage, totals, preview and export', async (t) => {
  const { page, frame } = await confirmation(t);
  await createVersion(frame, '2026-12');
  await upload(frame, '选择产品关系CSV或Excel', reportProductCsv);
  const source = frame.getByRole('region', { name: '销售提报', exact: true });
  await upload(frame, '选择计划提报CSV', reportCsv);
  await source.getByRole('button', { name: '口径说明', exact: true }).click();
  await expect(source.getByRole('region', { name: '销售提报 · 口径说明' })).toContainText(
    '核对.csv · 4条',
  );
  await source.getByRole('button', { name: '预览当前明细' }).click();
  await expect(source.getByRole('button', { name: '基地 2', exact: true })).toBeVisible();
  await expect(source.getByRole('button', { name: '大类 1', exact: true })).toBeVisible();
  await expect(source.getByRole('button', { name: '系列 1', exact: true })).toBeVisible();
  await expect(source.getByRole('button', { name: '产品 2', exact: true })).toBeVisible();
  await expect(source).toContainText('当前期间3条，数量合计15件，缺失数量0条');
  await source.getByRole('button', { name: '基地 2', exact: true }).click();
  await expect(source.getByRole('row').filter({ hasText: '郑州' }).last()).toContainText('15');
  await expect(source).not.toContainText('公式：同一基地的有效数量相加');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const download = page.waitForEvent('download');
  await source
    .getByRole('button', { name: /^下载(销售提报|模型预测|历史同期发货)$/, exact: true })
    .click();
  const file = await download;
  const csv = await mpsDownloadText(await file.path());
  assert.match(csv, /2026-12,郑州,P1/);
  assert.doesNotMatch(csv, /999/);
  await source.getByLabel('提报口径').selectOption('adjust');
  await expect(source).toContainText('当前期间3条，数量合计12件，缺失数量1条');
  await upload(frame, '选择计划提报CSV', headers + '\n2026-12,郑州,P4,坏数据,汤圆,系列,组,abc,10');
  await expect(source.getByRole('alert')).toContainText('第2行');
  await expect(source).toContainText('当前期间3条，数量合计12件，缺失数量1条');
  await source.getByRole('button', { name: '预览当前明细', exact: true }).click();
  await expect(source.getByRole('cell', { name: '0', exact: true }).first()).toBeVisible();
  await expect(source.getByRole('cell', { name: '-', exact: true })).toBeVisible();
});

test('MPS forecast crosses the year and historical periods do not borrow other rows; XLSX export keeps formula-like names as text', async (t) => {
  const { page, frame } = await confirmation(t);
  await createVersion(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称' +
      '\n郑州,F1,预测品,汤圆,系列甲,组甲,,' +
      '\n华东,F2,一月,饺子,系列乙,组乙,,' +
      '\n郑州,H1,去年,汤圆,系列,组,,' +
      '\n华东,H2,前年,饺子,系列,组,,',
  );
  const columns = '月份,基地,产品编码,产品名称,大类,系列,物料组,数量';
  await upload(
    frame,
    '选择模型预测CSV',
    columns + '\n2026-12,郑州,F1,=1+1,汤圆,系列甲,组甲,7\n2027-01,华东,F2,一月,饺子,系列乙,组乙,9',
  );
  const forecast = frame.getByRole('region', { name: '模型预测' });
  await openCategoryCalculation(frame);
  const monthly = frame.getByRole('region', { name: '逐月测算', exact: true });
  await expect(monthly.getByRole('cell', { name: '26-12', exact: true })).toHaveCount(2);
  await expect(monthly.getByRole('cell', { name: '27-1', exact: true })).toHaveCount(2);
  await expect(forecast).toContainText('当前期间1条，数量合计7件');
  const download = page.waitForEvent('download');
  await forecast
    .getByRole('button', { name: /^下载(销售提报|模型预测|历史同期发货)$/, exact: true })
    .click();
  const book = XLSX.read(await readFile(await (await download).path()), { type: 'buffer' });
  const cell = Object.values(book.Sheets[book.SheetNames[0]]).find((cell) => cell?.v === '=1+1');
  assert.equal(cell?.t, 's');
  assert.equal(cell?.f, undefined);
  await forecast.getByLabel('预测期间').selectOption('2');
  await expect(forecast.getByLabel('预测期间').locator('option:checked')).toHaveText('27-1');
  await expect(forecast).toContainText('当前期间1条，数量合计9件');
  await upload(
    frame,
    '选择历史发货CSV',
    columns + '\n2025-12,郑州,H1,去年,汤圆,系列,组,0\n2024-12,华东,H2,前年,饺子,系列,组,11',
  );
  const history = frame.getByRole('region', { name: '历史同期发货' });
  await expect(history).toContainText('当前期间1条，数量合计0件，缺失数量0条');
  await expect(history.locator('tfoot td')).toHaveText(['0', '', '', '', '', '0']);
  await history.getByLabel('历史同期', { exact: true }).selectOption('2');
  await expect(history).toContainText('当前期间1条，数量合计11件');
  await expect(history.locator('tfoot td')).toHaveText(['', '', '11', '', '', '11']);
  await history.getByLabel('历史同期', { exact: true }).selectOption('3');
  await expect(history).toContainText('当前期间无已读取记录');
  await expect(history.locator('tfoot td')).toHaveText(['', '', '', '', '', '']);
  await expect(history.getByRole('button', { name: '预览当前明细', exact: true })).toBeDisabled();
  const historyDownload = page.waitForEvent('download');
  await history.getByRole('button', { name: '下载历史同期发货', exact: true }).click();
  const historyRows = await mpsDownloadText(await (await historyDownload).path(), '全部已读明细');
  assert.match(historyRows, /2025-12,郑州,H1/);
  assert.match(historyRows, /2024-12,华东,H2/);
});

test('MPS annual grid retains July to June and unresolved business calculations stay empty with reasons', async (t) => {
  const { frame } = await confirmation(t);
  await createVersion(frame, '2026-12');
  const annual = frame.getByRole('region', { name: '年度销售计划' });
  await annual.getByText('年度销售计划（分月）', { exact: true }).click();
  await expect(annual.getByRole('columnheader', { name: '26-7', exact: true })).toBeVisible();
  await expect(annual.getByRole('columnheader', { name: '27-6', exact: true })).toHaveCount(1);
  await upload(
    frame,
    '选择年度计划CSV',
    '月份,大类,数量\n2026-07,汤圆,0\n2026-08,汤圆,20\n2026-09,汤圆,30',
  );
  await expect(annual).toContainText('分母为0');
  await expect(annual).toContainText('50.00%');
  await expect(
    frame.getByRole('region', { name: '系统派生口径参数' }).locator('section'),
  ).toHaveCount(5);
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n,POOL,当前产品,汤圆,系列,组,,',
  );
  const results = frame.getByRole('region', { name: '大类预估需求数量' });
  await expect(results.getByRole('row')).toHaveCount(3);
  await expect(results.getByRole('button', { name: '调整', exact: true })).toHaveCount(0);
  await expect(results.getByRole('button', { name: /^调整 / })).toHaveCount(0);
  await expect(
    results
      .getByRole('row')
      .filter({ hasText: /^汤圆/ })
      .locator('.dc-demand-missing'),
  ).toHaveText(['待补', '待补', '待补', '待补']);
});

test('MPS bounds large previews without silently dropping rows and rejects an oversized replacement as a whole', async (t) => {
  const { frame } = await confirmation(t);
  const products = await openMpsProductDetails(frame);
  const columns = '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称';
  const rows = Array.from(
    { length: 26 },
    (_, index) => `郑州,P${index},产品${index},汤圆,系列,组,,`,
  );
  await upload(frame, '选择产品关系CSV或Excel', columns + '\n' + rows.join('\n'));
  await expect(products.getByText('演示数据', { exact: true })).toHaveCount(0);
  await products.getByLabel('每页产品条数').selectOption('25');
  await expect(products.getByRole('row')).toHaveCount(26);
  await expect(products).toContainText('第1/2页 · 共26条');
  await products.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(
    products.getByRole('button', { name: '查看产品 P9 的源字段', exact: true }),
  ).toBeVisible();
  await expect(products.getByRole('row')).toHaveCount(2);
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    columns +
      '\n' +
      Array.from({ length: 10001 }, (_, index) => `郑州,Q${index},产品,汤圆,系列,组,,`).join('\n'),
  );
  await expect(products.getByRole('alert')).toContainText('超过10000条上限');
  await expect(
    products.getByRole('button', { name: '查看产品 P9 的源字段', exact: true }),
  ).toBeVisible();
});

test('MPS keeps signed local quantities and excludes records with an unassigned base', async (t) => {
  const { page, frame } = await confirmation(t);
  await createVersion(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,P1,缺字段,汤圆,系列甲,组甲,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    headers + '\n2026-12,郑州,P1,缺字段,汤圆,,组甲,-2,\n2026-12,,P2,未定基地,汤圆,系列甲,,5,7',
  );
  const source = frame.getByRole('region', { name: '销售提报', exact: true });
  await expect(source).toContainText('当前期间1条，数量合计-2件，缺失数量0条');
  await expect(source.locator('tfoot td').last()).toHaveText('-2');
  await expect(source).toContainText('基地缺失0条');
  await expect(source).toContainText('系列缺失0条');
  await source.getByRole('button', { name: '预览当前明细', exact: true }).click();
  await expect(
    source.getByRole('dialog').getByRole('cell', { name: '-2', exact: true }),
  ).toBeVisible();
  await expect(source.getByRole('cell', { name: 'P2', exact: true })).toHaveCount(0);
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await source.getByRole('button', { name: '口径说明', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await source
    .getByRole('button', { name: /^下载(销售提报|模型预测|历史同期发货)$/, exact: true })
    .click();
  const csv = await mpsDownloadText(await (await downloading).path());
  assert.match(csv, /,-2,/);
  assert.doesNotMatch(csv, /'-2|P2/);
  await upload(frame, '选择计划提报CSV', csv);
  await expect(source.getByRole('alert')).toHaveCount(0);
  await expect(source).toContainText('当前期间1条，数量合计-2件');
  await upload(frame, '选择计划提报CSV', headers + '\n2026-12,郑州,P1,无数量,汤圆,系列,组,,');
  await expect(source).toContainText('当前期间1条，数量合计未提供，缺失数量1条');
});

test('MPS starts without sample products when no source is configured and still supports explicit local editing', async (t) => {
  const page = await authorPage(t);
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  const products = await openMpsProductDetails(frame);
  await expect(products.getByRole('row')).toHaveCount(1);
  await products.getByLabel('每页产品条数').selectOption('25');
  await expect(products.getByRole('row')).toHaveCount(1);
  await expect(products.getByText('演示数据', { exact: true })).toHaveCount(0);
  await expect(products).toContainText('月主计划数据源尚未装载，产品列表为空');
  await expect(products.getByRole('columnheader', { name: '基地名称', exact: true })).toHaveCount(
    0,
  );
  await expect(
    products.getByRole('columnheader', { name: '替换物料编码', exact: true }),
  ).toBeVisible();
  await expect(products.getByLabel('产品名称', { exact: true })).toHaveCount(0);
  await products.getByRole('button', { name: '新增产品', exact: true }).click();
  const editor = frame.getByRole('dialog', { name: '新增产品', exact: true });
  await expect(editor).toBeVisible();
  for (const [label, value] of Object.entries({
    产品编码: 'NEW1',
    产品名称: '新增产品测试',
    大类: '汤圆',
    系列: '系列',
    物料组: '组',
  }))
    await editor.getByLabel(label, { exact: true }).fill(value);
  await editor.getByRole('button', { name: '新增', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(products.getByRole('row')).toHaveCount(2);
  await products.getByRole('button', { name: '编辑 NEW1', exact: true }).click();
  const editing = frame.getByRole('dialog', { name: '修改产品', exact: true });
  await editing.getByLabel('产品名称', { exact: true }).fill('编辑后产品');
  await editing.getByRole('button', { name: '保存', exact: true }).click();
  await expect(products.getByRole('cell', { name: '编辑后产品', exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await products.getByRole('button', { name: '下载产品明细', exact: true }).click();
  assert.equal((await download).suggestedFilename(), '产品明细.xlsx');
});

test('MPS creates and compares local evaluation versions in dialogs without displacing the primary demand matrix', async (t) => {
  const page = await authorPage(t, { time: '2026-12-04T12:00:00+08:00' });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: '需求确认', exact: true })).toBeVisible();
  await expect(frame.locator('.dc-page section:visible').first()).toHaveAttribute(
    'aria-label',
    '大类预估需求数量',
  );
  await expect(frame.getByRole('button', { name: 'Studio / 人物设置', exact: true })).toHaveCount(
    0,
  );
  await expect(frame.getByRole('button', { name: '新建评估版本', exact: true })).toBeVisible();
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  const versionName = '十二月核对 · 西南与华东基地月度需求及预计库存差异复核';
  await creation.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await creation.getByLabel('版本名称', { exact: true }).fill(versionName);
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(creation).toHaveCount(0);
  await expect(frame.getByLabel('评估月份选择')).toHaveValue('2026-12');
  const versions = frame.getByLabel('评估版本选择');
  await expect(versions).toHaveValue('local-2');
  await expect(versions.locator('option:checked')).toHaveText(versionName);
  await expect(versions).toHaveAttribute('title', versionName);
  assert.ok((await versions.boundingBox()).width <= 136);
  await frame.getByRole('button', { name: '版本对比', exact: true }).click();
  const compare = frame.getByRole('dialog', { name: '版本对比', exact: true });
  const localDrafts = compare.getByRole('row').filter({ hasText: '本地草稿' });
  await expect(localDrafts.locator('td').nth(1)).toHaveText(versionName);
  await expect(localDrafts.getByRole('combobox')).toBeVisible();
  const count = compare.getByRole('row').filter({ hasText: '产品关系数量' });
  await expect(count.locator('td').nth(1)).toHaveText('0');
  await expect(count.locator('td').nth(2)).toHaveText('0');
  await compare.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await frame.getByRole('button', { name: '页面说明', exact: true }).click();
  await expect(frame.getByRole('region', { name: '页面说明', exact: true })).toContainText(
    '同一账号新建对话后，可以继续使用这些版本',
  );
});

test('MPS keeps source review in cards and opens current-period final results after an upload', async (t) => {
  const page = await authorPage(t, { time: '2026-12-04T12:00:00+08:00' });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  const source = frame.getByRole('region', { name: '销售提报', exact: true });
  await expect(source.locator('input[type="file"]')).toBeHidden();
  await expect(frame.locator('.dc-source-grid > section')).toHaveCount(3);
  await expect(frame.locator('.dc-parameter-grid > section')).toHaveCount(5);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await creation.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await upload(frame, '选择产品关系CSV或Excel', reportProductCsv);
  await upload(frame, '选择计划提报CSV', reportCsv);
  await source.getByRole('button', { name: '预览当前明细' }).click();
  await source.getByRole('button', { name: '基地 2', exact: true }).click();
  const review = frame.getByRole('dialog', { name: '计划提报 · 26-12 · 基地核对', exact: true });
  await expect(review.getByRole('row').filter({ hasText: '郑州' })).toContainText('15');
  await expect(review).not.toContainText('公式：');
  await expect(review.locator('th')).toHaveText(['名称', '数量合计（件）']);
  await review.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await source.getByRole('button', { name: '预览当前明细' }).click();
  await source.getByRole('button', { name: /^产品 / }).click();
  const productReview = frame.getByRole('dialog', {
    name: '计划提报 · 26-12 · 产品编码核对',
    exact: true,
  });
  await expect(productReview.locator('th')).toHaveText(['产品编码', '产品名称', '数量合计（件）']);
  await expect(productReview.getByRole('row').filter({ hasText: 'P1' }).first()).toContainText(
    '产品',
  );
  await productReview.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await source.getByRole('button', { name: '预览当前明细', exact: true }).click();
  await expect(
    frame.getByRole('dialog', { name: '计划提报 · 26-12 · 明细核对', exact: true }),
  ).toContainText('物料组');
});

test('MPS preview keeps its title and close button visible while long content scrolls', async (t) => {
  const { page, frame } = await confirmation(t);
  await createVersion(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n' +
      Array.from({ length: 30 }, (_, i) => `郑州,P${i},产品${i},汤圆,系列,组,,`).join('\n'),
  );
  await waitForProductImport(page, 30);
  await upload(
    frame,
    '选择计划提报CSV',
    headers +
      '\n' +
      Array.from({ length: 30 }, (_, i) => `2026-12,郑州,P${i},产品${i},汤圆,系列,组,${i},0`).join(
        '\n',
      ),
  );
  const report = frame.getByRole('region', { name: '销售提报', exact: true });
  await report.getByRole('button', { name: '预览当前明细' }).click();
  await report.getByRole('button', { name: '产品 30', exact: true }).click();
  const dialog = frame.getByRole('dialog');
  const close = dialog.getByRole('button', { name: '关闭弹窗' });
  const before = await close.boundingBox();
  await dialog.locator('tbody tr').first().hover();
  await page.mouse.wheel(0, 1500);
  await expect
    .poll(() => dialog.locator('.dc-table-scroll').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(close).toBeInViewport();
  assert(Math.abs((await close.boundingBox()).y - before.y) < 1);
  await close.click();
  await expect(dialog).toHaveCount(0);
});

test('核对底稿按当前计算结果标识待补输入，不再固定待业务规则', async (t) => {
  const { page, frame } = await confirmation(t);
  await frame.getByRole('button', { name: '页面说明', exact: true }).click();
  const downloading = page.waitForEvent('download');
  await frame.getByRole('button', { name: '导出核对底稿', exact: true }).click();
  const text = await mpsDownloadText(await (await downloading).path());
  const exported = JSON.parse(text);
  assert.equal(exported.businessSave, 'not-connected');
  assert.equal(exported.calculation.status, 'pending-inputs');
  assert.equal(exported.calculation.calculatedRows, 0);
  assert.ok(exported.calculation.pendingRows >= 0);
});
