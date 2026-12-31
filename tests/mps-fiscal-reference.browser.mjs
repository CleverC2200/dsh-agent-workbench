import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { mpsPage } from './helpers/mps-page.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const source = [
  ['202606', 4],
  ['202607', 8],
  ['202608', 0],
].flatMap(([stat_month, quantity]) =>
  ['基地+产品', '基地+大类'].map((dimension_type) => ({
    stat_month,
    quantity,
    dimension_type,
    category: dimension_type === '基地+产品' ? '全部产品' : '粽子',
    belong_base: '四川',
    fiscal_year: stat_month === '202606' ? '25财年' : '26财年',
  })),
);

test('步骤一按需下载全部财年，拒权与取消不产生文件', async (t) => {
  let mode = 'ready';
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    async ({ queryId, parameters }) => {
      const fiscal = queryId.startsWith('fiscal-reference.');
      if (fiscal) {
        assert.equal(parameters.before_month, '202612');
        if (mode === 'denied') throw Error('ACCESS_DENIED');
        if (mode === 'waiting') await new Promise((resolve) => setTimeout(resolve, 300));
      }
      const rows = fiscal ? source : [];
      return {
        rows: queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'test',
        totalRowCount: rows.length,
        offset: 0,
        hasMorePages: false,
        dataStatus: fiscal && mode === 'partial' ? 'partial' : 'ok',
        warnings: [],
      };
    },
    { time: '2026-12-30T10:00:00+08:00' },
  );
  page.setDefaultTimeout(6000);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame.getByRole('dialog').getByLabel('评估月份', { exact: true }).fill('2027-01');
  await frame.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,甲产品,水饺,系列,组,,',
    ),
  });
  const button = frame.getByRole('button', { name: '下载财年参考数据 Excel' });
  await expect(button).toBeVisible();
  assert(!calls.some(({ queryId }) => queryId.startsWith('fiscal-reference.')));
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  const pending = page.waitForEvent('download');
  await button.click();
  const file = await pending;
  assert.match(file.suggestedFilename(), /2026-11\.xlsx$/);
  const book = XLSX.read(await readFile(await file.path()), { type: 'buffer', cellNF: true });
  const sheet = book.Sheets['财年参考'];
  assert.equal(sheet['!ref'], 'A1:AD145');
  assert.equal(sheet.T1.v, '7-10月');
  assert.equal(sheet.AB1.v, sheet.T1.v);
  assert.equal(sheet.B7.v, '粽子');
  assert.equal(sheet.E7.v, 8);
  assert.equal(sheet.F7.v, 0);
  assert.equal(sheet.E19.v, 2);
  assert.equal(sheet.E19.z, '0.0%');
  assert.equal(sheet.E73.v, 1);
  assert.equal(sheet.E73.z, '0.0%');
  assert.equal(sheet.Q7?.v ?? '', '');
  assert.equal(sheet.Q25?.v ?? '', '');
  mode = 'denied';
  await button.click();
  await expect(frame.locator('.mps-export-status')).toContainText('权限');
  mode = 'partial';
  await button.click();
  await expect(frame.locator('.mps-export-status')).toContainText('导出失败');
  mode = 'waiting';
  await button.click();
  await frame.getByRole('button', { name: '取消导出' }).click();
  await expect(frame.locator('.mps-export-status')).toContainText('已取消');
  assert.equal(downloads.length, 1);
});
