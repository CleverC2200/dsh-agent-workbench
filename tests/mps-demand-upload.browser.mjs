import { displayMonth } from '../static/mps/source/month-display.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  waitForProductImport,
} from './helpers/mps-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import { expect } from '@playwright/test';
import { authorPage } from './helpers/author-page.mjs';
import { workflowExportRows } from './helpers/mps-workflow-export.mjs';

const columns = '基地,SKU,月份,修正数量,调整原因,说明';
async function upload(frame, label, text) {
  await frame.getByLabel(label, { exact: true }).setInputFiles({
    name: '需求.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  });
}
async function draft(page) {
  return page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((row) => row.id === state.selected);
  });
}
async function setup(t, delisted = false) {
  let page;
  if (delisted) {
    const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
    ({ page } = await mpsPage(t, config, ({ queryId }) => ({
      rows: queryId.endsWith('.count')
        ? [{ total: queryId === 'transfers.count' ? 1 : 0 }]
        : queryId === 'transfers.detail'
          ? [
              {
                ...Object.fromEntries(
                  config.queries[queryId].columns.map((column) => [column, null]),
                ),
                stat_period: '2026-11',
                material_code: 'A',
                target_base: '郑州',
                transfer_tag: '下市品',
              },
            ]
          : [],
      returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
      rejectedColumns: [],
      configVersion: 'upload-fixture',
    })));
  } else {
    page = await authorPage(t);
    await page.evaluate(() => window.openAuthor('mps', 1200));
  }
  page.setDefaultTimeout(10000);
  const frame = page.frameLocator('iframe');
  await expect.poll(() => page.evaluate(() => window.readView())).toBeDefined();
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,物料组名称,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,G1,物料组,,\n郑州,B,产品乙,汤圆,系列,G1,物料组,,\n华东,A,产品甲,汤圆,系列,G1,物料组,,',
  );
  await waitForProductImport(page, 3);
  const month = (await draft(page)).month;
  await upload(
    frame,
    '选择计划提报CSV',
    `月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n${month},郑州,A,产品甲,汤圆,系列,G1,60,60\n${month},郑州,B,产品乙,汤圆,系列,G1,40,40\n${month},华东,A,产品甲,汤圆,系列,G1,20,20`,
  );
  await expect.poll(async () => (await draft(page)).inputs.report?.rows.length).toBe(3);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  return {
    page,
    frame,
    month,
    view: frame.getByRole('region', { name: '需求加工与收敛', exact: true }),
  };
}

test('需求导入只作对比，再导入保留手调，撤销后回到需求列', async (t) => {
  const { page, frame, month, view } = await setup(t);
  const heading = view
    .getByRole('region', { name: '加工后的需求', exact: true })
    .locator(':scope > .dc-card-head');
  const imports = heading.getByRole('group', { name: '需求修正', exact: true });
  await expect(imports.getByRole('button', { name: '上传需求修正', exact: true })).toBeVisible();
  const help = imports.getByRole('button', { name: '上传说明与模板', exact: true });
  await expect(help.locator('svg')).toBeVisible();
  const panel = imports.locator('[popover]');
  await expect(panel).toBeHidden();
  await help.click();
  await expect(panel).toContainText('含第四月库存参考');
  const templatePending = page.waitForEvent('download');
  await panel.getByRole('button', { name: '下载模板', exact: true }).click();
  const template = await templatePending;
  assert.equal(template.suggestedFilename(), '需求修正-模板.xlsx');
  const templateText = await mpsDownloadText(await template.path());
  assert.equal(templateText.split('\n')[0], columns);
  assert.deepEqual(
    templateText.trim().split('\n').slice(1).sort(),
    ['全国,A', '全国,B', '郑州,A', '郑州,B', '华东,A']
      .map((key) => key + ',' + month + ',,,')
      .sort(),
  );
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(
    heading.getByRole('button', { name: '下载当前范围需求', exact: true }),
  ).toBeVisible();
  const summary = view.getByRole('table', { name: '大类需求总表', exact: true });
  const detail = view.getByRole('table', { name: '加工后的需求明细', exact: true });
  await expect(
    summary.getByRole('columnheader', { name: `${displayMonth(month)} 人工导入`, exact: true }),
  ).toHaveCount(1);
  await expect(
    detail.getByRole('columnheader', {
      name: `${displayMonth(month)} 最终预测（可调整）`,
      exact: true,
    }),
  ).toHaveCount(1);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},130,销售变化,`);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect.poll(async () => (await draft(page)).demandImports?.[0]?.quantity).toBe(130);
  await expect(detail).toContainText('1/2项已导入');
  const download = async () => {
    const pending = page.waitForEvent('download');
    await view.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
    const text = await mpsDownloadText(await (await pending).path());
    const book = XLSX.read(text.replace(/^\uFEFF/, ''), { type: 'string', raw: true });
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  };
  let rows = await download();
  let leaf = rows.find(
    (row) =>
      row['粒度'] === '基地SKU' &&
      row['基地'] === '郑州' &&
      row['产品编码'] === 'A' &&
      row['月份'] === month,
  );
  assert.equal(Number(leaf['人工导入']), 130);
  assert.equal(leaf['最终预测'], leaf['系统需求数量']);
  assert.equal(
    leaf['预测偏差'],
    leaf['系统需求数量'] === '' ? '' : 130 - Number(leaf['系统需求数量']),
  );
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},0,销售变化,`);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect.poll(async () => (await draft(page)).demandImports?.[0]?.quantity).toBe(0);
  await view.getByLabel('搜索当前步骤').fill('产品甲');
  await frame.getByRole('button', { name: '调整', exact: true }).click();
  await view.getByLabel(`汤圆 G1 A 郑州 ${month} 需求数量`, { exact: true }).fill('140');
  await view.getByLabel('汤圆 G1 A 郑州 调整原因', { exact: true }).selectOption('数据纠错');
  await frame.getByRole('button', { name: '保存调整', exact: true }).click();
  rows = await download();
  leaf = rows.find(
    (row) =>
      row['粒度'] === '基地SKU' &&
      row['基地'] === '郑州' &&
      row['产品编码'] === 'A' &&
      row['月份'] === month,
  );
  assert.equal(Number(leaf['人工导入']), 0);
  assert.equal(Number(leaf['最终预测']), 140);
  assert.equal((await draft(page)).demandImports[0].quantity, 0);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},0,销售变化,`);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect
    .poll(async () => (await draft(page)).adjustments.history.at(-1).action)
    .toBe('import');
  assert.equal((await draft(page)).adjustments.quantities[0].quantity, 140);
  await frame.getByRole('button', { name: '调整', exact: true }).click();
  await view.getByLabel(`汤圆 G1 A 郑州 ${month} 需求数量`, { exact: true }).fill('');
  await view.getByLabel('汤圆 G1 A 郑州 调整原因', { exact: true }).selectOption('数据纠错');
  await frame.getByRole('button', { name: '保存调整', exact: true }).click();
  rows = await download();
  leaf = rows.find(
    (row) =>
      row['粒度'] === '基地SKU' &&
      row['基地'] === '郑州' &&
      row['产品编码'] === 'A' &&
      row['月份'] === month,
  );
  assert.equal(leaf['最终预测'], leaf['系统需求数量']);
  assert.equal(Number(leaf['人工导入']), 0);
  assert.equal((await draft(page)).adjustments.history.at(-1).action, 'undo');
});

test('CSV预览不写入，确认保留对比历史且不改变第四月参考和有效需求', async (t) => {
  const { page, frame, month } = await setup(t);
  const initialRows = await workflowExportRows(frame);
  const original = await draft(page);
  const referenceDate = new Date(`${month}-01T00:00:00Z`);
  referenceDate.setUTCMonth(referenceDate.getUTCMonth() + 3);
  const fourth = referenceDate.toISOString().slice(0, 7);
  await upload(
    frame,
    '选择需求修正Excel或CSV',
    `${columns}\n郑州,A,${month},55.75,销售变化,\n郑州,A,${fourth},7,其他,第四月库存参考`,
  );
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传', exact: true });
  await expect(preview)
    .toContainText('55.75')
    .catch(async (failure) => {
      t.diagnostic(JSON.stringify(await frame.getByRole('alert').allTextContents()));
      throw failure;
    });
  await expect(preview).toContainText('第四月库存参考');
  assert.deepEqual(await draft(page), original);
  await preview.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect.poll(async () => (await draft(page)).demandImports?.length).toBe(2);
  const saved = await draft(page);
  assert.deepEqual(saved.adjustments.quantities, []);
  assert.equal(saved.demandImports[0].quantity, 55.75);
  assert.equal(saved.demandImports[1].quantity, 7);
  assert.equal(saved.adjustments.history[1].reason, '其他：第四月库存参考');
  assert.equal(saved.adjustments.history[0].reason, '销售变化');
  assert.deepEqual(saved.inputs, original.inputs);
  const planned = (rows) =>
    rows
      .filter((row) => row['产品编码'])
      .map((row) => [row['月份'], row['基地'], row['产品编码'], row['需求数量'], row['调整原因']]);
  assert.deepEqual(planned(await workflowExportRows(frame)), planned(initialRows));
});

test('中文 Windows CSV 按模板预览，格式错误与明细错误分别提示且不写入', async (t) => {
  const { page, frame, month } = await setup(t);
  const original = await draft(page);
  const label = '选择需求修正Excel或CSV';
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传', exact: true });
  const gbk = Buffer.concat([
    Buffer.from(
      'bbf9b5d82c534b552cd4c2b7dd2cd0ded5fdcafdc1bf2cb5f7d5fbd4add2f22ccbb5c3f70ad6a3d6dd2c412c',
      'hex',
    ),
    Buffer.from(month),
    Buffer.from('2c38302cb4d9cffabbeeb6af2cd2d1c8b7c8cf', 'hex'),
  ]);
  await upload(frame, label, gbk);
  await expect(preview).toContainText('促销活动：已确认');
  await preview.getByText('取消上传').click();
  const valid = `${columns}\n郑州,A,${month},80,销售变化,`;
  for (const [text, message] of [
    [Buffer.from([0x50, 0x4b, 3, 4]), '工作簿'],
    [Buffer.from([0xef, 0xbb, 0xbf, 0xff]), '编码'],
    [valid.replaceAll(',', '\t'), '英文逗号'],
    [valid.replaceAll(',', ';'), '英文逗号'],
    [valid.replace('说明', '说明,'), '表头必须依模板排列'],
    [valid.replace('郑州', '全国').replace(month, '2020-01'), '当前版本有效范围'],
    [valid.replace(month, '2020-01'), month],
  ]) {
    await upload(frame, label, text);
    await expect(frame.getByRole('alert').last()).toContainText(message);
    await expect(preview).toHaveCount(0);
    assert.deepEqual(await draft(page), original);
  }
  await upload(frame, label, Buffer.from('\uFEFF' + valid, 'utf16le'));
  await expect(preview).toContainText('销售变化');
  assert.deepEqual(await draft(page), original);
});

test('无效文件不覆盖有效修正，后选文件不会被先选文件的迟到读取替换', async (t) => {
  const { page, frame, month } = await setup(t);
  const valid = `${columns}\n郑州,A,${month},80,促销活动,已确认`;
  await upload(frame, '选择需求修正Excel或CSV', valid);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect.poll(async () => (await draft(page)).demandImports?.[0]?.quantity).toBe(80);
  const original = await draft(page);
  const invalid = [
    ['', '没有需求修正行'],
    [`郑州,A,${month},99,其他,`, '说明'],
    [`郑州,A,${month},99,随意原因,`, '合法调整原因'],
    [`郑州,A,${month},-1,库存调整,`, '非负有限数'],
    [`郑州,A,${month},,库存调整,`, '非负有限数'],
    [`郑州,A,2020-01,99,供应变化,`, '当前版本有效范围'],
    [`不存在,A,${month},99,供应变化,`, '当前版本有效范围'],
    [`郑州,不存在,${month},99,数据纠错,`, '当前版本有效范围'],
    [`郑州,A,${month},99,数据纠错,\n郑州,A,${month},100,数据纠错,`, '重复'],
    [`郑州,A,${month},99,数据纠错,"未闭合`, '引号未闭合'],
  ];
  for (const [body, message] of invalid) {
    await upload(frame, '选择需求修正Excel或CSV', `${columns}\n${body}`);
    await expect(frame.getByRole('alert').last()).toContainText(message);
    await expect(frame.getByRole('dialog', { name: '确认需求修正上传', exact: true })).toHaveCount(
      0,
    );
    assert.deepEqual(await draft(page), original);
  }
  await frame.locator('body').evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = original;
      return new Promise((resolve) => {
        window.releaseDemandUpload = () => original.call(this).then(resolve);
      });
    };
  });
  await upload(frame, '选择需求修正Excel或CSV', valid);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},-1,库存调整,`);
  await expect(frame.getByRole('alert').last()).toContainText('非负有限数');
  await frame.locator('body').evaluate(() => window.releaseDemandUpload());
  await expect(frame.getByRole('dialog', { name: '确认需求修正上传', exact: true })).toHaveCount(0);
  assert.deepEqual(await draft(page), original);
});

test('完整三个月导入与再导入保留旧调整、第四月和完整历史', async (t) => {
  const { page, frame, month } = await setup(t);
  await expect.poll(() => page.evaluate(() => window.readView()?.tab)).toBe('process');
  await page.evaluate(async () => {
    const seed = window.readView();
    const current = seed.localDrafts.drafts.find((row) => row.id === seed.localDrafts.selected);
    const product = current.inputs.products.rows[0];
    current.inputs.products.rows = Array.from({ length: 5770 }, (_, index) => ({
      ...product,
      产品编码: `FULL${index}`,
    }));
    current.adjustments.quantities = [
      {
        kind: 'base-sku',
        month: new Date(
          Date.UTC(Number(current.month.slice(0, 4)), Number(current.month.slice(5)) + 2, 1),
        )
          .toISOString()
          .slice(0, 7),
        category: '汤圆',
        group: 'G1',
        base: '郑州',
        code: 'FULL1',
        quantity: 7,
        systemValue: null,
        reason: '旧调整保留',
        at: '2026-11-01T00:00:00.000Z',
      },
    ];
    current.adjustments.history = [
      {
        kind: 'quantities',
        key: '旧记录',
        action: 'set',
        value: 7,
        systemValue: null,
        reason: '旧历史保留',
        at: '2026-11-01T00:00:00.000Z',
      },
    ];
    await window.openAuthor('mps', 1200, seed);
  });
  await expect(frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' })).toHaveAttribute(
    'data-active',
    'true',
    { timeout: 30000 },
  );
  const months = Array.from({ length: 4 }, (_, index) => {
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + index);
    return date.toISOString().slice(0, 7);
  });
  const imported = months
    .slice(0, 3)
    .flatMap((period) =>
      Array.from(
        { length: 5770 },
        (_, index) => `郑州,FULL${index},${period},${index % 2 ? 0 : 13},销售变化,`,
      ),
    );
  for (let iteration = 0; iteration < 2; iteration++) {
    await upload(
      frame,
      '选择需求修正Excel或CSV',
      `${columns}\n${imported.join('\n')}\n郑州,FULL0,${months[3]},7,库存调整,`,
    );
    const preview = frame.getByRole('dialog', { name: '确认需求修正上传', exact: true });
    await expect(preview).toContainText('共17311条', { timeout: 30000 });
    await preview
      .getByRole('button', { name: '确认应用修正', exact: true })
      .click({ timeout: 30000 });
    await expect(preview)
      .toHaveCount(0, { timeout: 30000 })
      .catch(async (failure) => {
        t.diagnostic(JSON.stringify(await frame.getByRole('alert').allTextContents()));
        throw failure;
      });
    const saved = await draft(page);
    assert.equal(saved.demandImports.length, 17311);
    assert.equal(saved.adjustments.quantities.length, 1);
    assert.equal(saved.adjustments.history.length, 1 + (iteration + 1) * 17311);
    assert.equal(
      saved.adjustments.quantities.find((row) => row.code === 'FULL1' && row.month === months[3])
        .quantity,
      7,
    );
    assert.equal(saved.demandImports.find((row) => row.month === months[3]).quantity, 7);
    assert.equal(saved.demandImports.find((row) => row.code === 'FULL1').quantity, 0);
    assert.equal(saved.adjustments.history[0].reason, '旧历史保留');
  }
  const saved = await page.evaluate(() => window.readView());
  await page.evaluate(async (seed) => window.openAuthor('mps', 1200, seed), saved);
  assert.deepEqual(await page.evaluate(() => window.readView().localDrafts), saved.localDrafts);
});

test('跨月参考保留原版人工导入且新版从系统值开始', async (t) => {
  const { page, frame, month } = await setup(t);
  const following = new Date(`${month}-01T00:00:00Z`);
  following.setUTCMonth(following.getUTCMonth() + 1);
  const nextMonth = following.toISOString().slice(0, 7);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${nextMonth},333,销售变化,`);
  await frame
    .getByRole('dialog', { name: '确认需求修正上传', exact: true })
    .getByRole('button', { name: '确认应用修正', exact: true })
    .click();
  await expect.poll(async () => (await draft(page)).demandImports?.length).toBe(1);
  const base = await draft(page);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await creation.getByLabel('评估月份', { exact: true }).fill(nextMonth);
  await creation.getByLabel('参考版本', { exact: true }).selectOption(base.id);
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect.poll(async () => (await draft(page)).month).toBe(nextMonth);
  assert.deepEqual((await draft(page)).demandImports ?? [], []);
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption(month);
  await frame.getByLabel('评估版本选择', { exact: true }).selectOption(base.id);
  await expect.poll(async () => (await draft(page)).id).toBe(base.id);
  assert.deepEqual((await draft(page)).demandImports, base.demandImports);
});

test('上传不能使完整修正历史超出本地草稿可保存范围', async (t) => {
  const { page, frame, month } = await setup(t);
  await expect.poll(() => page.evaluate(() => window.readView()?.tab)).toBe('process');
  await page.evaluate(async () => {
    const seed = window.readView();
    const draft = seed.localDrafts.drafts.find((row) => row.id === seed.localDrafts.selected);
    draft.adjustments.history = Array.from({ length: 90000 }, () => ({
      kind: 'quantities',
      key: '历史叶子',
      action: 'set',
      systemValue: null,
      value: 1,
      reason: '保留历史',
      at: '2026-11-01T00:00:00.000Z',
    }));
    await window.openAuthor('mps', 1200, seed);
  });
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  const original = await draft(page);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},90,销售变化,`);
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传', exact: true });
  await preview.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect(preview.getByRole('alert')).toContainText('可保存范围');
  assert.deepEqual(await draft(page), original);
});

test('取消上传不写入，版本切换及恢复保留各自修正并丢弃迟到预览', async (t) => {
  const { page, frame, month } = await setup(t);
  const valid = `${columns}\n郑州,A,${month},70,供应变化,保留版本一`;
  await upload(frame, '选择需求修正Excel或CSV', valid);
  await frame.getByRole('button', { name: '取消上传', exact: true }).click();
  assert.equal((await draft(page)).adjustments.quantities.length, 0);
  await upload(frame, '选择需求修正Excel或CSV', valid);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect.poll(async () => (await draft(page)).demandImports?.[0]?.quantity).toBe(70);
  const first = await draft(page);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame
    .getByRole('dialog', { name: '新建评估版本', exact: true })
    .getByRole('button', { name: '创建本地版本', exact: true })
    .click();
  await expect.poll(async () => (await draft(page)).id).not.toBe(first.id);
  const second = await draft(page);
  assert.notEqual(second.id, first.id);
  assert.equal(second.adjustments.quantities.length, 0);
  await frame.getByLabel('评估版本选择', { exact: true }).selectOption(first.id);
  await expect.poll(async () => (await draft(page)).id).toBe(first.id);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await frame.locator('body').evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = original;
      return new Promise((resolve) => {
        window.releaseDemandUpload = () => original.call(this).then(resolve);
      });
    };
  });
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},99,销售变化,`);
  await frame.getByLabel('评估版本选择', { exact: true }).selectOption(second.id);
  await expect.poll(async () => (await draft(page)).id).toBe(second.id);
  await frame.locator('body').evaluate(() => window.releaseDemandUpload());
  await expect(frame.getByRole('dialog', { name: '确认需求修正上传', exact: true })).toHaveCount(0);
  assert.deepEqual(await draft(page), second);
  await frame.getByLabel('评估版本选择', { exact: true }).selectOption(first.id);
  await expect.poll(async () => (await draft(page)).id).toBe(first.id);
  assert.deepEqual((await draft(page)).adjustments, first.adjustments);
  const saved = await page.evaluate(() => window.readView());
  await page.evaluate(async (seed) => window.openAuthor('mps', 1200, seed), saved);
  assert.deepEqual(await page.evaluate(() => window.readView().localDrafts), saved.localDrafts);
});

test('下市品上传正需求只保留原值，其他基地及兄弟SKU继续计算', async (t) => {
  const { page, frame, month } = await setup(t, true);
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  const report = frame.getByRole('region', { name: '下市品需求与库存报告', exact: true });
  await expect(report).toContainText('下市品停止自动补货');
  await upload(
    frame,
    '选择需求修正Excel或CSV',
    `${columns}\n郑州,B,${month},40,数据纠错,\n华东,A,${month},20,供应变化,`,
  );
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  const before = await workflowExportRows(frame);
  await upload(frame, '选择需求修正Excel或CSV', `${columns}\n郑州,A,${month},88,库存调整,人工保留`);
  await frame.getByRole('button', { name: '确认应用修正', exact: true }).click();
  await expect(report).not.toContainText('下市品人工修正按0');
  await expect
    .poll(async () => {
      const saved = await draft(page);
      return saved.demandImports.find((row) => row.base === '郑州' && row.code === 'A')?.quantity;
    })
    .toBe(88);
  const saved = await draft(page);
  assert.equal(saved.adjustments.history.length, 3);
  const after = await workflowExportRows(frame);
  const leaf = after.find(
    (row) => row['基地'] === '郑州' && row['产品编码'] === 'A' && row['月份'] === month,
  );
  assert.equal(Number(leaf['需求数量']), 0);
  assert.equal(leaf['下市品处理'], '需求、发货和补货按0');
  assert.equal(leaf['下市品人工修正原值'], '');
  assert.deepEqual(saved.adjustments.quantities, []);
  const unaffected = (rows) =>
    rows
      .filter((row) => row['产品编码'] && (row['基地'] !== '郑州' || row['产品编码'] !== 'A'))
      .map((row) => [row['基地'], row['产品编码'], row['月份'], row['需求数量']]);
  assert.deepEqual(unaffected(after), unaffected(before));
  assert.deepEqual(
    after.filter((r) => r['产品编码']).map((r) => r['需求数量']),
    before.filter((r) => r['产品编码']).map((r) => r['需求数量']),
  );
  await view.getByLabel('基地筛选', { exact: true }).selectOption('郑州');
  await view.getByLabel('月份筛选', { exact: true }).selectOption(month);
  await expect(view.getByRole('table', { name: '加工后的需求明细', exact: true })).toContainText(
    '128',
  );
});

test('差异清单包含整批错误行，保留原数量，重新上传并取消不写草稿', async (t) => {
  const { frame, page, month } = await setup(t);
  const original = await draft(page);
  const valid = '郑州,A,' + month + ',81,,';
  await upload(
    frame,
    '选择需求修正Excel或CSV',
    [
      columns,
      valid,
      '全国,10006956,' + month + ',0,,',
      '郑州,=A,' + month + ',4,,',
      '华东,A,' + month + ',2,其他,',
    ].join('\n'),
  );
  const alert = frame.getByRole('alert').last();
  await expect(alert).toContainText('第5行其他原因必须填写说明');
  await expect(alert).toContainText('需核对3行（零值1、非零2');
  const pending = page.waitForEvent('download');
  await alert.getByRole('button', { name: '下载差异清单' }).click();
  const content = await mpsDownloadText(await (await pending).path());
  assert.match(content, /3,全国,10006956,.*?,0,/);
  assert.match(content, /4,郑州,'=A,.*?,4,/);
  assert.match(content, /5,华东,A,.*?,2,其他原因必须填写说明/);
  assert.deepEqual(await draft(page), original);
  await upload(frame, '选择需求修正Excel或CSV', columns + '\n' + valid);
  await frame.getByRole('button', { name: '取消上传' }).click();
  await expect(frame.getByRole('button', { name: '下载差异清单' })).toHaveCount(0);
  assert.deepEqual(await draft(page), original);
});

test('数量格式错误也进入差异清单，负数和越界不计为非零，整批不写', async (t) => {
  const { frame, page, month } = await setup(t);
  const original = await draft(page);
  const rows = ['0', '2', '', '-1', '9007199254740992', '文本', '=1+1'].map((q, i) =>
    ['全国', 'X' + i, month, q, '', ''].join(','),
  );
  await upload(
    frame,
    '选择需求修正Excel或CSV',
    [columns, '郑州,A,' + month + ',1,,', ...rows].join('\n'),
  );
  const alert = frame.getByRole('alert').last();
  await expect(alert).toContainText('需核对7行（零值1、非零1、未填1、数量无效4）');
  const pending = page.waitForEvent('download');
  await alert.getByRole('button', { name: '下载差异清单' }).click();
  const text = await mpsDownloadText(await (await pending).path());
  assert.equal(text.trim().split(/\r?\n/).length, 8);
  assert.ok(text.includes(",'=1+1,"));
  await expect(frame.getByRole('dialog', { name: '确认需求修正上传' })).toHaveCount(0);
  assert.deepEqual(await draft(page), original);
});

test('下载本版 XLSX 修正模板，空模板、错误和取消不写入，编辑保存后全国与基地分别回读', async (t) => {
  const { frame, page, month } = await setup(t);
  const fileInput = frame.getByLabel('选择需求修正Excel或CSV', { exact: true });
  await expect(fileInput).toHaveAttribute('accept', /\.xlsx.*\.csv/);
  const original = await draft(page);
  const group = frame.getByRole('group', { name: '需求修正', exact: true });
  await group.getByRole('button', { name: '上传说明与模板', exact: true }).click();
  const pending = page.waitForEvent('download');
  await group.getByRole('button', { name: '下载模板', exact: true }).click();
  const template = await pending;
  const bytes = await readFile(await template.path());
  const book = XLSX.read(bytes, { type: 'buffer', cellNF: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.B2.z, '@');
  assert.equal(sheet.C2.z, '@');
  assert.equal(sheet.C2.v, month);
  assert.equal(sheet.C2.t, 's');
  await page.keyboard.press('Escape');
  const save = () => XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const send = (buffer) =>
    fileInput.setInputFiles({
      name: '修正.XLSX',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    });
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传', exact: true });
  const reject = async (buffer, message) => {
    await send(buffer);
    await expect(frame.getByRole('alert').last()).toContainText(message);
    await expect(preview).toHaveCount(0);
    assert.deepEqual(await draft(page), original);
  };
  await reject(bytes, '没有需求修正行');
  await reject(Buffer.from(columns), '工作簿');
  XLSX.utils.sheet_add_aoa(sheet, [['全国', 'A', month, 1000, '其他', '跨月,计划']], {
    origin: 'A2',
  });
  XLSX.utils.sheet_add_aoa(
    sheet,
    [
      ['郑州', 'A', month, 0],
      ['华东', 'A', month, 0],
    ],
    { origin: 'A4' },
  );
  sheet.D4.f = '1+2';
  await reject(save(), '公式');
  delete sheet.D4.f;
  sheet.B4.v = '池外';
  await send(save());
  await expect(preview).toContainText('零值 1 行将跳过');
  await expect(preview.getByRole('checkbox')).toHaveCount(0);
  await expect(preview.getByRole('button', { name: '确认应用修正' })).toBeEnabled();
  const differences = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载差异清单' }).click();
  assert.ok(
    (await mpsDownloadText(await (await differences).path())).includes(
      '4,郑州,池外,' + month + ',0,',
    ),
  );
  await preview.getByRole('button', { name: '取消上传' }).click();
  assert.deepEqual(await draft(page), original);
  sheet.B4.v = 'A';
  sheet.A4.v = '全国';
  await reject(save(), '重复');
  sheet.A4.v = '郑州';
  sheet.C4.v = '2000-03';
  await reject(save(), '月份可选');
  sheet.C4.v = month;
  sheet.D4.v = -1;
  await reject(save(), '非负');
  sheet.D4.v = 0;
  const note = sheet.F2;
  delete sheet.F2;
  await reject(save(), '其他原因必须填写说明');
  sheet.F2 = note;
  await send(save());
  await expect(preview).toContainText('共3条');
  await expect(preview).toContainText('其他：跨月,计划');
  await preview.getByRole('button', { name: '取消上传' }).click();
  assert.deepEqual(await draft(page), original);
  await send(save());
  await preview.getByRole('button', { name: '确认应用修正' }).click();
  await expect.poll(async () => (await draft(page)).demandImports?.length).toBe(3);
  const after = await draft(page);
  assert.deepEqual(
    after.demandImports.map((r) => [r.base, r.code, r.month, r.quantity]),
    [
      ['全国', 'A', month, 1000],
      ['郑州', 'A', month, 0],
      ['华东', 'A', month, 0],
    ],
  );
  assert.deepEqual(after.adjustments.quantities, original.adjustments.quantities);
  assert.equal(after.adjustments.history.at(-3).reason, '其他：跨月,计划');
  await send(bytes);
  await expect(frame.getByRole('alert').last()).toContainText('没有需求修正行');
  assert.deepEqual(await draft(page), after);
});

test('跳过池外非零行须明确确认，全国和基地分列，取消及换文件重置确认', async (t) => {
  const { page, frame, month } = await setup(t);
  const original = await draft(page);
  const valid = ['郑州', 'A', month, 0, '', ''];
  const lines = [
    valid,
    ['全国', 'X', month, 120, '', ''],
    ['华东', 'X', month, 70, '', ''],
    ['郑州', 'X', month, 50, '', ''],
    ['全国', 'Y', month, 0, '', ''],
  ];
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传' });
  const apply = preview.getByRole('button', { name: '确认应用修正' });
  const ack = preview.getByRole('checkbox', { name: '我已核对，确认跳过 3 行池外非零需求' });
  const send = () =>
    upload(
      frame,
      '选择需求修正Excel或CSV',
      [columns, ...lines.map((row) => row.join(','))].join('\n'),
    );
  await send();
  await expect(preview).toContainText('共1条');
  for (const amount of ['全国 120 件', '华东 70 件', '郑州 50 件'])
    await expect(preview).toContainText(amount);
  await expect(apply).toBeDisabled();
  await preview.locator('summary').click();
  const details = preview.getByRole('table', { name: '池外非零明细' });
  await expect(details.locator('tbody tr').first().locator('td').nth(3)).toHaveText(
    displayMonth(month),
  );
  await expect(details.locator('tbody td:first-child')).toHaveText(['3', '4', '5']);
  await ack.check();
  await expect(apply).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  assert.deepEqual(await draft(page), original);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([columns.split(','), ...lines]),
    '需求修正',
  );
  await frame.getByLabel('选择需求修正Excel或CSV', { exact: true }).setInputFiles({
    name: '需求.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }),
  });
  await expect(ack).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await ack.check();
  await ack.uncheck();
  await expect(apply).toBeDisabled();
  await ack.check();
  assert.deepEqual(await draft(page), original);
  await apply.click();
  await expect.poll(async () => (await draft(page)).demandImports?.length).toBe(1);
  const after = await draft(page);
  assert.equal(after.demandImports[0].quantity, 0);
  assert.equal(after.adjustments.history.length, original.adjustments.history.length + 1);
  assert.deepEqual(after.adjustments.quantities, original.adjustments.quantities);
  await expect(frame.getByRole('status').filter({ hasText: '已跳过池外 4 行' })).toBeVisible();
});

test('只有池外零值时提示后可确认，整批只有池外行时不能应用', async (t) => {
  const { page, frame, month } = await setup(t);
  const before = await draft(page);
  const outside = '郑州,X,' + month + ',0,,';
  const send = (...lines) =>
    upload(frame, '选择需求修正Excel或CSV', [columns, ...lines].join('\n'));
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传' });
  await send(outside);
  await expect(frame.getByRole('alert').last()).toContainText('没有可导入的有效行');
  await expect(preview).toHaveCount(0);
  await send(outside, '郑州,A,' + month + ',27,,');
  await expect(preview).toContainText('零值 1 行将跳过');
  await expect(preview.getByRole('checkbox')).toHaveCount(0);
  assert.deepEqual(await draft(page), before);
  await preview.getByRole('button', { name: '确认应用修正' }).click();
  await expect
    .poll(async () => (await draft(page)).demandImports?.map((r) => [r.code, r.quantity]))
    .toEqual([['A', 27]]);
  assert.equal(
    (await draft(page)).adjustments.history.length,
    before.adjustments.history.length + 1,
  );
});

test('文件行数超过本版组合数时，池外非零明细仍按原行号分页且可取消', async (t) => {
  const { page, frame, month } = await setup(t);
  const before = await draft(page);
  const outside = Array.from({ length: 51 }, (_, i) =>
    ['全国', 'X' + (51 - i), month, 1, '', ''].join(','),
  );
  await upload(
    frame,
    '选择需求修正Excel或CSV',
    [columns, '郑州,A,' + month + ',1,,', ...outside].join('\n'),
  );
  const preview = frame.getByRole('dialog', { name: '确认需求修正上传' });
  await expect(preview).toContainText('全国 51 件');
  await preview.locator('summary').click();
  const numbers = preview
    .getByRole('table', { name: '池外非零明细' })
    .locator('tbody td:first-child');
  await expect(numbers).toHaveText(Array.from({ length: 50 }, (_, i) => String(i + 3)));
  const next = preview.getByRole('button', { name: '下一页' });
  await next.click();
  await expect(numbers).toHaveText(['53']);
  await expect(next).toBeDisabled();
  await preview.getByRole('button', { name: '上一页' }).click();
  await expect(numbers.first()).toHaveText('3');
  await expect(preview.getByRole('button', { name: '确认应用修正' })).toBeDisabled();
  await preview.getByRole('button', { name: '取消上传' }).click();
  assert.deepEqual(await draft(page), before);
});
