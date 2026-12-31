import { displayMonth } from '../static/mps/source/month-display.js';
import { fiscalRates } from './helpers/mps-fixtures.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import {
  shipmentSourceRow,
  shipmentSourceResponse,
  syncShipmentSource,
} from './helpers/mps-shipment-source.mjs';
import { fillTurnoverDays } from './helpers/mps-edit.mjs';
import {
  seedLeafQuantities,
  seedNoExistingMovements,
  seedUnitWeights,
} from './helpers/mps-fixtures.mjs';
import { selectAdjustmentReason } from './helpers/mps-edit.mjs';
import { expandShipmentBase } from './helpers/mps-shipment.mjs';
import {
  commitNumber as saveNumber,
  adjustLeaf,
  beginAdjustment,
  saveAdjustment,
  expectNumber,
  workflowStep,
} from './helpers/mps-edit.mjs';
import { expectWorkflowExportValue, workflowExportRows } from './helpers/mps-workflow-export.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  openMpsCategoryFilter,
  openMpsProductDetails,
} from './helpers/mps-page.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const emptySource = ({ queryId }) => ({
  rows: queryId.endsWith('.count') ? [{ total: 0 }] : [],
  returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
  rejectedColumns: [],
  configVersion: 'workflow-fixture-v1',
});
async function columnCell(table, row, name) {
  const index = await table
    .getByRole('columnheader', { name, exact: true })
    .evaluate((header) => header.cellIndex);
  return row.locator(':scope > th, :scope > td').nth(index);
}
const annualFixtures = new WeakMap();
async function workflowPage(t, { transfers = [] } = {}) {
  const state = { rows: [], shipmentRows: [] };
  const result = await mpsPage(t, config, (query) => {
    const shipment = shipmentSourceResponse(config, query, state.shipmentRows, null);
    if (shipment) return shipment;
    if (query.queryId === 'transfers.count')
      return { ...emptySource(query), rows: [{ total: transfers.length }] };
    if (query.queryId === 'transfers.detail') {
      const { offset, page_size: pageSize } = query.parameters;
      const emptyColumns = Object.fromEntries(
        config.queries[query.queryId].columns.map((column) => [column, null]),
      );
      return {
        ...emptySource(query),
        rows: transfers
          .slice(offset, offset + pageSize)
          .map((row) => ({ ...emptyColumns, ...row })),
        totalRowCount: transfers.length,
        offset,
        hasMorePages: offset + pageSize < transfers.length,
        dataStatus: 'ok',
      };
    }
    if (query.queryId.startsWith('history-rate.')) {
      const total = (rows) =>
        rows.reduce((sum, row) => sum + row['agents_scm_cust_deliv_daily_di.act_dl_qty_total'], 0);
      const groups = [];
      for (const [category, products] of Map.groupBy(
        state.rows,
        (row) => row['agents_scm_cust_deliv_daily_di.product_categ_name'],
      )) {
        for (const [group, items] of Map.groupBy(
          products,
          (row) => row['agents_scm_cust_deliv_daily_di.material_group_name'],
        )) {
          const codes = Map.groupBy(
            items,
            (row) => row['agents_scm_cust_deliv_daily_di.material_code'],
          );
          groups.push([
            group,
            total(items) / total(products),
            [...codes].map(([code, rows]) => [
              code,
              total(rows) / total(items),
              rows.map((row) => [
                row['agents_scm_cust_deliv_daily_di.belong_base'],
                row['agents_scm_cust_deliv_daily_di.act_dl_qty_total'] / total(rows),
              ]),
            ]),
            category,
          ]);
        }
      }
      return fiscalRates(config, query, null, null, groups);
    }
    if (query.queryId !== 'facts.history-annual') return emptySource(query);
    const rows = state.rows.slice(
      query.parameters.offset,
      query.parameters.offset + query.parameters.page_size,
    );
    return {
      rows,
      returnedColumns: config.queries[query.queryId].columns,
      configVersion: 'annual-workflow-fixture',
      totalRowCount: state.rows.length,
      offset: query.parameters.offset,
      hasMorePages: query.parameters.offset + rows.length < state.rows.length,
      dataStatus: 'ok',
      warnings: [],
    };
  });
  annualFixtures.set(result.frame, state);
  return result;
}
async function workflowExportRowsForTarget(page, view, sheet = '当前筛选') {
  const csv = await download(page, view, '下载目标库存', sheet);
  const book = XLSX.read(csv, { type: 'string', raw: true });
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
}

async function seedShare(frame, code, share) {
  const rows = await workflowExportRows(frame);
  const row = rows.find(
    (row) => row['月份'] === '2026-12' && row['基地'] === '郑州' && row['产品编码'] === code,
  );
  const page = frame.locator('body').page();
  await page.evaluate(
    async ({ code, share, group, systemValue }) => {
      const seed = window.readView();
      const state = seed.localDrafts;
      const draft = state.drafts.find((draft) => draft.id === state.selected);
      const rowId = JSON.stringify(['2026-12', '郑州', group, code]);
      draft.adjustments.shares = [
        ...draft.adjustments.shares.filter((row) => row.rowId !== rowId),
        {
          rowId,
          share: Number(share),
          systemValue,
          reason: '历史版本占比调整',
          at: new Date().toISOString(),
        },
      ];
      await window.openAuthor('mps', 1200, seed);
    },
    { code, share, group: row['物料组'], systemValue: Number(row['系统占比']) },
  );
  await workflowStep(frame, '需求加工与收敛');
  await expect(frame.getByText('全年历史读取中…')).toHaveCount(0);
}

async function commitNumber(input, value) {
  await saveNumber(input, value);
  await beginAdjustment(input.page().frameLocator('iframe'));
}
async function version(frame, month) {
  const page = frame.locator('body').page();
  await expect
    .poll(() => page.evaluate(() => window.readView()?.localDrafts?.selected))
    .toMatch(/^local-/);
  await page.clock.setFixedTime(new Date(`${month}-15T12:00:00+08:00`));
  await saveAdjustment(frame);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
}

test('春节跨月扣减显示在生产日历和年度矩阵，人工覆盖可恢复默认', async (t) => {
  const { frame } = await workflowPage(t);
  await version(frame, '2025-01');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,',
  );
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await view.locator('summary').filter({ hasText: '高级配置：' }).click();
  await expect(view.getByLabel('郑州 2025-01 生产天数', { exact: true })).toHaveValue('17');
  await expect(view.getByLabel('郑州 2025-02 生产天数', { exact: true })).toHaveValue('23');
  await expect(view.getByLabel('郑州 2025-03 生产天数', { exact: true })).toHaveValue('25');
  await commitNumber(view.getByLabel('郑州 2025-01 生产天数', { exact: true }), '15');
  await expect(view.getByLabel('郑州 2025-01 生产天数', { exact: true })).toHaveValue('15');
  await view.getByRole('button', { name: '郑州 2025-01 恢复默认生产天数', exact: true }).click();
  await expect(view.getByLabel('郑州 2025-01 生产天数', { exact: true })).toHaveValue('17');
  await workflowStep(frame, '产能评估与缺口');
  await frame.getByRole('button', { name: '执行评估', exact: true }).click();
  const matrix = frame.getByRole('table', { name: '全年月度隧道利用率矩阵', exact: true });
  await expect(
    matrix.getByRole('columnheader', { name: '25-1隧道利用率 春节扣8天', exact: true }),
  ).toBeVisible();
  await expect(
    matrix.getByRole('columnheader', { name: '25-2隧道利用率 春节扣2天', exact: true }),
  ).toBeVisible();
  await expect(matrix.locator('th > .wf-capacity-holiday')).toHaveCount(2);
});

test('Tab3 expands base then category, group and SKU with base-scoped totals and compact SKU rows', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,\n华东,A,产品甲,汤圆,系列,组,,\n华东,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,60,60\n2026-12,郑州,B,产品乙,汤圆,系列,组,20,20\n2026-12,华东,A,产品甲,汤圆,系列,组,40,40\n2026-12,华东,B,产品乙,汤圆,系列,组,80,80',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,汤圆,系列,组,60\n2025-12,郑州,B,产品乙,汤圆,系列,组,20\n2025-12,华东,A,产品甲,汤圆,系列,组,40\n2025-12,华东,B,产品乙,汤圆,系列,组,80',
  );
  await workflowStep(frame, '需求加工与收敛');
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await seedLeafQuantities(
    frame,
    [
      ['郑州', 'A', 60],
      ['郑州', 'B', 20],
      ['华东', 'A', 40],
      ['华东', 'B', 80],
    ].map(([base, code, quantity]) => ({
      base,
      code,
      quantity,
      month: '2026-12',
      category: '汤圆',
      group: '组',
      systemValue: null,
    })),
  );
  await workflowStep(frame, '需求加工与收敛');
  await expect(view.locator('.mps-batch-input')).toHaveCount(0);
  const detail = view.getByRole('table', { name: '加工后的需求明细', exact: true });
  await expect(view.getByLabel('需求层级视角')).toHaveValue('all');
  await view.getByLabel('需求层级视角').selectOption('all');
  await expect(
    detail.getByRole('columnheader', { name: '全国 / 基地 / 大类 / 物料组 / SKU', exact: true }),
  ).toBeVisible();
  await view.getByLabel('需求层级视角').selectOption('base');
  await expect(
    detail.getByRole('columnheader', { name: '基地 / 大类 / 物料组 / SKU', exact: true }),
  ).toBeVisible();
  await expect(detail.locator('tbody tr')).toHaveCount(3);
  const zhengzhou = detail
    .getByRole('row')
    .filter({ has: frame.getByRole('button', { name: '基地 · 郑州', exact: true }) });
  await expect(await columnCell(detail, zhengzhou, '26-12 计划提报')).toHaveText('80');
  const baseBranch = detail.getByRole('button', { name: '基地 · 郑州', exact: true });
  if ((await baseBranch.getAttribute('aria-expanded')) === 'false') await baseBranch.press('Enter');
  await detail.getByRole('button', { name: '郑州 大类 · 汤圆', exact: true }).press('Enter');
  await expect(detail.getByRole('button', { name: /^郑州 物料组 · 组/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(detail.getByText('SKU · A 产品甲', { exact: true })).toHaveCount(1);
  await expect(detail.getByText('SKU · B 产品乙', { exact: true })).toHaveCount(1);
  await expect(
    detail.getByRole('button', { name: '运算过程 华东 A 26-12', exact: true }),
  ).toHaveCount(0);
  await detail.getByRole('button', { name: '运算过程 郑州 A 26-12', exact: true }).press('Enter');
  await expect(frame.getByRole('dialog')).toContainText('结果：60');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await expect(detail.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true })).toHaveText(
    '60',
  );
  await beginAdjustment(frame);
  await expect(detail.getByRole('button', { name: '基地 · 郑州', exact: true })).toBeEnabled();
  await view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true }).fill('50');
  await selectAdjustmentReason(frame, '基地单品调整核对');
  await saveAdjustment(frame);
  await expect(view.locator('.mps-batch-input')).toHaveCount(0);
  const adjusted = XLSX.utils.sheet_to_json(
    XLSX.read(await download(page, view, '下载需求拆分'), { type: 'string', raw: true }).Sheets[
      'Sheet1'
    ],
  );
  for (const [base, quantity] of [
    ['郑州', '50'],
    ['华东', '40'],
  ])
    assert.equal(
      adjusted.find(
        (row) => row['月份'] === '2026-12' && row['基地'] === base && row['产品编码'] === 'A',
      )['需求数量'] ?? '',
      quantity,
    );
  await beginAdjustment(frame);
  await view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true }).fill('');
  await selectAdjustmentReason(frame, '恢复系统');
  await saveAdjustment(frame);
  await detail.getByRole('button', { name: '基地 · 郑州', exact: true }).press('Enter');
  await detail.getByRole('button', { name: '基地 · 华东', exact: true }).press('Enter');
  await detail.getByRole('button', { name: '华东 大类 · 汤圆', exact: true }).press('Enter');
  await expect(detail.getByRole('button', { name: /^华东 物料组 · 组/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  const product = detail.getByRole('row').filter({ hasText: 'SKU · A 产品甲' });
  await expect(await columnCell(detail, product, '26-12 计划提报')).toHaveText('40');
  const csv = await download(page, view, '下载需求拆分');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  for (const [base, code, quantity] of [
    ['郑州', 'A', ''],
    ['郑州', 'B', '20'],
    ['华东', 'A', '40'],
    ['华东', 'B', '80'],
  ]) {
    assert.equal(
      rows.find(
        (row) => row['月份'] === '2026-12' && row['基地'] === base && row['产品编码'] === code,
      )['需求数量'],
      quantity,
    );
  }
  for (const name of ['基地 · 郑州', '郑州 大类 · 汤圆', '郑州 物料组 · 组']) {
    const branch = detail.getByRole('button', { name, exact: true });
    if ((await branch.getAttribute('aria-expanded')) === 'false') await branch.press('Enter');
  }
  const effective = async () =>
    (await workflowExportRows(frame))
      .filter((row) => row['月份'] === '2026-12' && row['产品编码'])
      .map((row) => [row['基地'], row['产品编码'], Number(row['需求数量'])])
      .sort();
  for (const [label, value, expected] of [
    ['汤圆 2026-12 需求数量', '240', [48, 96, 72, 24]],
    ['汤圆 组 郑州 2026-12 需求数量', '120', [48, 96, 90, 30]],
    ['汤圆 组 A 郑州 2026-12 需求数量', '100', [48, 96, 100, 30]],
  ]) {
    await beginAdjustment(frame);
    await view.getByLabel(label, { exact: true }).fill(value);
    await selectAdjustmentReason(frame, '层级需求联动核对');
    await saveAdjustment(frame);
    await expect(
      frame
        .locator('.dc-adjustment-actions')
        .getByRole('button', { name: '保存调整', exact: true }),
    ).toHaveCount(0);
    assert.deepEqual(
      (await effective()).map((row) => row[2]),
      expected,
    );
  }
});
const referenceDownload = /^(下载需求推导参考|导出求解结果|导出产销存结果)$/;
async function download(page, view, name, sheet) {
  const waiting = page.waitForEvent('download');
  await view.getByRole('button', { name, exact: true }).click();
  const file = await waiting;
  if (process.env.MPS_DOWNLOAD_EVIDENCE_DIR)
    await file.saveAs(`${process.env.MPS_DOWNLOAD_EVIDENCE_DIR}/${file.suggestedFilename()}`);
  return mpsDownloadText(await file.path(), sheet);
}

async function downloadReviewDraft(page, frame) {
  const pageHelp = frame.getByRole('button', { name: '页面说明', exact: true });
  await pageHelp.click();
  const { draft } = JSON.parse(await download(page, frame, '导出核对底稿'));
  await pageHelp.click();
  return draft;
}

test('MPS split export labels the participating shipment scope and restores full scope when missing SKU becomes zero', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await page.clock.setFixedTime(new Date('2026-09-22T12:00:00+08:00'));
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择模型预测CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2026-10,郑州,A,产品甲,汤圆,系列,组,10\n2026-11,郑州,A,产品甲,汤圆,系列,组,20',
  );
  await workflowStep(frame, '本月预估发货');
  const shipmentHeader =
    '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库,近30天日均发货\n';
  const known = '2026-09,郑州,A,产品甲,汤圆,系列,组,220,10,10,10,100,200,80,0\n';
  await upload(
    frame,
    '选择发货输入CSV',
    shipmentHeader + known + '2026-09,郑州,B,产品乙,汤圆,系列,组,110,,10,10,,20,8,0',
  );
  await workflowStep(frame, '需求加工与收敛');
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  const summary = view.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(
    await columnCell(summary, summary.locator('tbody tr').first(), '26-9 预估发货'),
  ).toHaveText('300');
  await expect(view.getByRole('region', { name: '待定单品异常', exact: true })).toHaveCount(0);
  const categoryRow = summary.locator('tbody tr').first();
  await expect(await columnCell(summary, categoryRow, '26-10 模型预测')).toHaveText('10');
  await expect(await columnCell(summary, categoryRow, '26-11 模型预测')).toHaveText('20');
  const readExport = async () => {
    const csv = await download(page, view, '下载需求拆分');
    const book = XLSX.read(csv, { type: 'string', raw: true });
    return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  };
  const partial = await readExport();
  for (const month of ['2026-10', '2026-11']) {
    const category = partial.find((row) => row['粒度'] === '大类' && row['月份'] === month);
    assert.equal(category['本月预估发货'], '300');
    assert.equal(category['本月预估发货已知小计'], '300');
    assert.equal(category['本月预估发货完整性'], '当前参与范围，另有单品已排除');
    assert.match(category['计算范围'], /部分可计算/);
    assert.equal(category['本月预估发货缺项数'], '0');
    assert.equal(category['模型预测数量'], month === '2026-10' ? '10' : '20');
  }
  assert.ok(partial.filter((row) => row['产品编码']).every((row) => row['产品编码'] !== 'B'));
  await workflowStep(frame, '本月预估发货');
  await upload(
    frame,
    '选择发货输入CSV',
    shipmentHeader + known + '2026-09,郑州,B,产品乙,汤圆,系列,组,0,0,0,0,0,0,0,0',
  );
  await workflowStep(frame, '需求加工与收敛');
  await expect(
    await columnCell(summary, summary.locator('tbody tr').first(), '26-9 预估发货'),
  ).toHaveText('300');
  const complete = (await readExport()).find(
    (row) => row['粒度'] === '大类' && row['月份'] === '2026-10',
  );
  assert.equal(complete['本月预估发货'], '300');
  assert.equal(complete['本月预估发货已知小计'], '300');
  assert.equal(complete['本月预估发货完整性'], '完整');
  assert.equal(complete['本月预估发货缺项数'], '0');
});

test('MPS basic inputs finish while navigating through shipment to processing and are reused on return', async (t) => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  let started = false;
  let countCalls = 0;
  const { frame } = await mpsPage(
    t,
    config,
    async (query) => {
      if (
        query.queryId === 'facts.plan-quantity.count' &&
        query.parameters.month === '2027-01-01'
      ) {
        countCalls++;
        if (!started) {
          started = true;
          await pending;
        }
      }
      if (query.queryId.startsWith('facts.factory-actual')) {
        const result = emptySource(query);
        result.rows = query.queryId.endsWith('.count')
          ? [{ total: 1 }]
          : [
              {
                belong_base: '郑州',
                material_code: 'A',
                material_name: '甲',
                material_group_name: '系列',
                product_categ_name: '饺子',
                factory_qty: 123,
                gift_qty: 3,
              },
            ];
        return result;
      }
      return emptySource(query);
    },
    { time: '2027-03-15T12:00:00+08:00' },
  );
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toHaveValue('2027-03');
  await expect.poll(() => started).toBe(true);
  await workflowStep(frame, '本月预估发货');
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  release();
  await expect.poll(() => countCalls).toBe(2);
  await workflowStep(frame, '需求确认');
  await expect(frame.getByRole('button', { name: '下载源值核对', exact: true })).toBeEnabled();
  await expect(
    frame
      .getByRole('region', { name: '大类基础指标源值核对' })
      .locator('tbody tr')
      .first()
      .locator('td')
      .nth(1),
  ).toHaveText('123');
  assert.equal(countCalls, 2);
});

test('MPS processing carries the same-version shipment closing stock into its visible detail and export', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-10,郑州,A,产品甲,汤圆,系列,组,100,100',
  );
  await workflowStep(frame, '本月预估发货');
  annualFixtures.get(frame).shipmentRows = [
    shipmentSourceRow({
      shipped: 220,
      prepped: 10,
      unprepped: 10,
      daily3: 10,
      average: 10,
      open: 90,
      inbound: 210,
    }),
  ];
  await syncShipmentSource(frame, '2026-09-22');
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await expectWorkflowExportValue(frame, '郑州 A 2026-10 期初库存 计算过程', '80');
  const csv = await download(page, view, '下载需求拆分');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(
    String(rows.find((row) => row['月份'] === '2026-10' && row['产品编码'] === 'A')['期初库存']),
    '80',
  );
});

test('MPS processing shows current evaluation and missing split dependencies in the same downloadable results', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await expect(view).toBeVisible();
  await expect(view).toContainText('26-10');
  await expect(view.getByRole('table', { name: '大类需求总表', exact: true })).toBeVisible();
  for (const category of ['饺子', '调理肉制品', '饼类'])
    await expect(view.getByRole('table', { name: '大类需求总表', exact: true })).not.toContainText(
      category,
    );
  await expect(view.getByRole('table', { name: '加工后的需求明细', exact: true })).toBeVisible();
  await expect(view).toContainText('未评估');
  const csv = await download(page, view, '下载需求拆分');
  assert.match(csv, /2026-10/);
  assert.match(csv, /未评估|缺|待确认/);
  assert.doesNotMatch(csv, /40%|40\/40\/20|模拟/);
});

test('MPS processing includes every current product category in its summary, filters and complete export', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n' +
      ['饺子', '调理肉制品', '饼类', '汤圆']
        .map((category, index) => `郑州,P${index},产品${index},${category},系列,组,,`)
        .join('\n'),
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  const csv = await download(page, view, '下载需求拆分');
  for (const category of ['饺子', '调理肉制品', '饼类']) {
    await expect(view.getByRole('table', { name: '大类需求总表', exact: true })).toContainText(
      category,
    );
    assert.equal(csv.includes(category), true);
  }
  assert.match(csv, /汤圆/);
  await workflowStep(frame, '产销存报告');
  await expect(frame.getByRole('region', { name: '产销存报告', exact: true })).toContainText(
    '饺子',
  );
  await workflowStep(frame, '需求确认');
  const filter = await openMpsCategoryFilter(frame);
  for (const category of ['饺子', '调理肉制品', '饼类'])
    await expect(filter.getByRole('checkbox', { name: category, exact: true })).toHaveCount(1);
  await expect(
    frame.getByRole('region', { name: '产品明细', exact: true }).locator('tbody tr'),
  ).toHaveCount(4);
});

async function upload(frame, label, text) {
  if (label === '选择发货输入CSV')
    await frame.getByLabel('数据截止日').fill(text.split('\n')[1].split(',')[0] + '-22');
  if (label === '设置上一财年发货夹具') {
    const [header, ...lines] = text
      .trim()
      .split('\n')
      .map((line) => line.split(','));
    const rows = new Map();
    for (const line of lines) {
      const value = (name) => line[header.indexOf(name)];
      const key = JSON.stringify([value('基地'), value('产品编码')]);
      const quantity = Number(value('数量'));
      if (
        rows.has(key) &&
        rows.get(key)['agents_scm_cust_deliv_daily_di.act_dl_qty_total'] !== quantity
      )
        throw Error('年度夹具同一基地物料数量冲突');
      rows.set(key, {
        ...Object.fromEntries(
          config.queries['facts.history-annual'].columns.map((column) => [column, null]),
        ),
        'agents_scm_cust_deliv_daily_di.belong_base': value('基地'),
        'agents_scm_cust_deliv_daily_di.material_code': value('产品编码'),
        'agents_scm_cust_deliv_daily_di.material_name': value('产品名称'),
        'agents_scm_cust_deliv_daily_di.product_categ_name': value('大类'),
        'agents_scm_cust_deliv_daily_di.material_group_name': value('物料组'),
        'agents_scm_cust_deliv_daily_di.act_dl_qty_total': quantity,
      });
    }
    annualFixtures.get(frame).rows = [...rows.values()];
    await frame.getByRole('button', { name: '读取去年发运占比源值', exact: true }).click();
    await expect(frame.getByText('全年历史读取中…')).toHaveCount(0);
    return;
  }
  await frame
    .getByLabel(label, { exact: true })
    .setInputFiles({ name: '本地核对.csv', mimeType: 'text/csv', buffer: Buffer.from(text) });
}

test('MPS 评估月提报与完整财年形成固定系数，后月提报不改本轮且池外分类单列', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n甲,A,产品甲,汤圆,系列,组甲,,\n乙,B,产品乙,面点,系列,组乙,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,甲,A,产品甲,汤圆,系列,组甲,30,30\n2027-01,乙,B,产品乙,面点,系列,组乙,80,80\n2026-12,丙,C,池外,面点,系列,组丙,500,500',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,甲,A,产品甲,汤圆,系列,组甲,60\n2026-01,乙,B,产品乙,面点,系列,组乙,40',
  );
  await expect(frame.getByText('2 / 2 条可计算', { exact: true })).toBeVisible();
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await view.getByLabel('月份筛选', { exact: true }).selectOption('2026-12');
  await expectWorkflowExportValue(frame, '甲 A 2026-12 系统占比 计算过程', '100.00%');
  assert.equal(
    (await workflowExportRows(frame)).filter((row) => row['产品编码'] && row['月份'] === '2026-12')
      .length,
    2,
  );
  const december = await download(page, view, '下载需求拆分');
  assert.match(december, /产品甲/);
  assert.match(december, /产品乙/);
  await expectWorkflowExportValue(frame, '乙 B 2026-12 提报数量 计算过程', '0');
  await view.getByLabel('月份筛选', { exact: true }).selectOption('2027-01');
  await expectWorkflowExportValue(frame, '乙 B 2027-01 系统占比 计算过程', '100.00%');
  await expectWorkflowExportValue(frame, '甲 A 2027-01 系统占比 计算过程', '100.00%');
  assert.equal(
    (await workflowExportRows(frame)).filter((row) => row['产品编码'] && row['月份'] === '2027-01')
      .length,
    2,
  );
});

test('MPS constraints retain prototype rule management, collapse advanced inputs and isolate versions', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  const versionSelector = frame.getByLabel('评估版本选择', { exact: true });
  const originalVersion = await versionSelector.inputValue();
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列甲,组甲,,',
  );
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await expect(view.getByRole('table', { name: '约束列表', exact: true })).toBeVisible();
  await expect(view.getByRole('region', { name: '冲突与放宽建议', exact: true })).toHaveCount(0);
  await expect(view.getByLabel('郑州 A 件吨系数', { exact: true })).toBeHidden();
  await fillTurnoverDays(frame, view, '郑州', '0');
  await view.getByRole('button', { name: '新增约束', exact: true }).click();
  const editor = frame.getByRole('dialog', { name: '新增约束', exact: true });
  await editor.getByLabel('约束内容', { exact: true }).fill('最低库存核对');
  await editor.getByLabel('作用基地', { exact: true }).selectOption('郑州');
  await editor.getByLabel('规则参数', { exact: true }).fill('12');
  await editor.getByLabel('生效至（留空为长期）', { exact: true }).fill('2026-10');
  await editor.getByRole('button', { name: '保存约束', exact: true }).click();
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  await expect(view.getByRole('table', { name: '约束列表', exact: true })).toContainText(
    '最低库存核对',
  );
  await expect(view.getByRole('table', { name: '规则计算结果', exact: true })).toContainText(
    '待补计算输入',
  );
  await version(frame, '2026-11');
  await expect(view.getByRole('table', { name: '约束列表', exact: true })).not.toContainText(
    '最低库存核对',
  );
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption('2026-10');
  await versionSelector.selectOption(originalVersion);
  await beginAdjustment(frame);
  await expect(view.getByRole('table', { name: '约束列表', exact: true })).toContainText(
    '最低库存核对',
  );
  await view.getByRole('button', { name: '停用约束1', exact: true }).click();
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  await expect(view.getByRole('table', { name: '约束列表', exact: true })).toContainText('已停用');
  const advanced = view.locator('summary').filter({ hasText: '高级配置：' });
  await advanced.click();
  await expect(view.getByRole('table', { name: '件吨系数', exact: true })).toHaveCount(0);
  await expect(view.getByRole('button', { name: '保存正式配置', exact: true })).toBeDisabled();
  await saveAdjustment(frame);
  const draft = await downloadReviewDraft(page, frame);
  assert.equal(draft.month, '2026-10');
  assert.ok(draft.constraints.rules.local.some((rule) => rule.description === '最低库存核对'));
});

test('MPS capacity and report keep missing formula dependencies empty and export the current source rows', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,=1+1,汤圆,系列甲,组甲,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-10,郑州,A,=1+1,汤圆,系列甲,组甲,10,10',
  );
  await workflowStep(frame, '约束与配置');
  await expect(frame.getByRole('table', { name: '目标周转天数待补', exact: true })).toContainText(
    '缺输入，默认0天',
  );
  await workflowStep(frame, '产能评估与缺口');
  const capacity = frame.getByRole('region', { name: '产能评估与缺口', exact: true });
  await expectWorkflowExportValue(frame, '郑州 A 2026-10 目标库存 计算过程', '0');
  for (const field of ['所需生产量', '参考期末库存', '所需生产吨数', '可执行主计划', '调拨'])
    await expectWorkflowExportValue(frame, `郑州 A 2026-10 ${field} 计算过程`, '—');
  await capacity.getByLabel('月份筛选', { exact: true }).selectOption('2026-10');
  const capacityCsv = await download(page, capacity, referenceDownload, '需求推导参考');
  assert.match(capacityCsv, /=1\+1/);
  const book = XLSX.read(capacityCsv, { type: 'string', raw: true });
  const exportedRows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.ok(exportedRows.every((row) => !row['月份'] || row['月份'] === '2026-10'));
  await workflowStep(frame, '产销存报告');
  const report = frame.getByRole('region', { name: '产销存报告', exact: true });
  await report.getByLabel('月份筛选', { exact: true }).selectOption('2026-10');
  const reportCsv = await download(page, report, referenceDownload, '需求推导参考');
  assert.equal(reportCsv, capacityCsv);
  await expect(report.getByRole('button', { name: '保存正式报告', exact: true })).toHaveCount(0);
});

test('MPS processing rounds source quantities for display and preserves raw values in its download', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-10');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列甲,组甲,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-10,郑州,A,产品甲,汤圆,系列甲,组甲,12.5,0',
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await expectWorkflowExportValue(frame, '郑州 A 2026-10 提报数量 计算过程', '13');
  const csv = await download(page, view, '下载需求拆分');
  assert(csv.includes('12.5'));
});

test('MPS configuration keeps accepted production days, explicit weight and assigned resources in the current local version', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列甲,组甲,,',
  );
  await expect(await openMpsProductDetails(frame)).toContainText('产品甲');
  await seedUnitWeights(frame, [{ base: '郑州', code: 'A', tonsPerPiece: 0.02 }]);
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await view.locator('summary').filter({ hasText: '高级配置：' }).click();
  await expect(view.getByRole('table', { name: '目标周转天数待补', exact: true })).toContainText(
    '产品甲',
  );
  await expect(view.getByLabel('郑州 2026-12 生产天数', { exact: true })).toHaveValue('25');
  await commitNumber(view.getByLabel('郑州 2026-12 生产天数', { exact: true }), '15');
  await view.getByRole('button', { name: '郑州 2026-12 恢复默认生产天数', exact: true }).click();
  await expect(view.getByLabel('郑州 2026-12 生产天数', { exact: true })).toHaveValue('25');
  await view.getByRole('button', { name: '新增产能资源', exact: true }).click();
  await view.getByLabel('资源1 唯一编号', { exact: true }).fill('ZZ-T1');
  await view.getByLabel('资源1 基地', { exact: true }).fill('郑州');
  await view.getByLabel('资源1 名称', { exact: true }).fill('一号隧道');
  await commitNumber(view.getByLabel('资源1 日产吨数', { exact: true }), '8');
  await view.getByRole('button', { name: '新增资源分配', exact: true }).click();
  await view.getByLabel('分配1 月份', { exact: true }).selectOption('2026-12');
  await view.getByLabel('分配1 基地', { exact: true }).fill('郑州');
  await view.getByLabel('分配1 产品编码', { exact: true }).fill('A');
  await view.getByLabel('分配1 资源', { exact: true }).selectOption('ZZ-T1');
  await commitNumber(view.getByLabel('分配1 分配比例', { exact: true }), '1');
  const draft = await downloadReviewDraft(page, frame);
  assert.equal(draft.month, '2026-12');
  assert.equal(draft.resources[0].id, 'ZZ-T1');
  assert.equal(draft.unitWeights[0].tonsPerPiece, 0.02);
  await workflowStep(frame, '产能评估与缺口');
  const capacity = frame.getByRole('region', { name: '产能评估与缺口', exact: true });
  await expect(capacity.getByText('需求与库存参考底稿（非排产结果）', { exact: true })).toHaveCount(
    0,
  );
  await expect(capacity.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
  if (process.env.MPS_WORKFLOW_SCREENSHOT_DIR) {
    await capacity.locator('.wf-scope').scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `${process.env.MPS_WORKFLOW_SCREENSHOT_DIR}/U1-capacity-desktop.png`,
      fullPage: true,
    });
    await workflowStep(frame, '约束与配置');
    await beginAdjustment(frame);
    await view.getByRole('region', { name: '可用生产天数', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `${process.env.MPS_WORKFLOW_SCREENSHOT_DIR}/U1-config-desktop.png`,
      fullPage: true,
    });
    await page.evaluate(() => {
      document.getElementById('root').style.width = '1120px';
    });
    await view.getByRole('region', { name: '可用生产天数', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `${process.env.MPS_WORKFLOW_SCREENSHOT_DIR}/U1-config-narrow.png`,
      fullPage: true,
    });
  }
});

test('MPS processing exposes both three-layer sources and exports their intermediate quantities with the Top1 fallback', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n甲,A,产品甲,汤圆,系列,组,,\n乙,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,甲,A,产品甲,汤圆,系列,组,30,30\n2026-12,乙,B,产品乙,汤圆,系列,组,70,70',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,甲,A,产品甲,汤圆,系列,组,60\n2025-12,乙,B,产品乙,汤圆,系列,组,40',
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  await view.getByLabel('月份筛选', { exact: true }).selectOption('2026-12');
  await expectWorkflowExportValue(frame, '甲 A 2026-12 系统占比 计算过程', '45.00%');
  const csv = await download(page, view, '下载需求拆分');
  assert.match(csv, /提报物料组数量/);
  assert.match(csv, /历史范围内SKU数量/);
  assert.match(csv, /Top1托底/);
});

test('MPS report and CSV derive all three months from evaluation-month coefficients without later submissions', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,100,100',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,汤圆,系列,组,100',
  );
  await seedLeafQuantities(
    frame,
    ['2026-12', '2027-01', '2027-02'].map((month) => ({
      base: '郑州',
      code: 'A',
      category: '汤圆',
      group: '组',
      month,
      quantity: 100,
      systemValue: null,
    })),
  );
  await workflowStep(frame, '本月预估发货');
  annualFixtures.get(frame).shipmentRows = [shipmentSourceRow()];
  await syncShipmentSource(frame, '2026-11-17');
  await seedUnitWeights(frame, [{ base: '郑州', code: 'A', tonsPerPiece: 1 }]);
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const constraints = frame.getByRole('region', { name: '约束与配置', exact: true });
  await constraints.locator('summary').filter({ hasText: '高级配置：' }).click();
  await fillTurnoverDays(frame, constraints, '郑州', '0');
  await saveAdjustment(frame);
  await seedNoExistingMovements(
    frame,
    ['2026-12', '2027-01', '2027-02'].map((month) => ({ month, base: '郑州', code: 'A' })),
  );
  await syncShipmentSource(frame, '2026-11-17');
  await workflowStep(frame, '产销存报告');
  const report = frame.getByRole('region', { name: '产销存报告', exact: true });
  await expect(report.getByRole('button', { name: '导出产销存结果', exact: true })).toHaveCount(0);
  await expect(report.getByRole('button', { name: '下载需求推导参考', exact: true })).toBeEnabled();
  await expect(frame.getByText('全年历史读取中…')).toHaveCount(0);
  let total;
  await expect
    .poll(async () => {
      const csv = await download(page, report, referenceDownload, '需求推导参考');
      const book = XLSX.read(csv, { type: 'string', raw: true });
      const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
      total = exported.find((row) => row['粒度'] === '全版本汇总，需求推导参考');
      return total['完整生产吨数'];
    })
    .toBe('300');
  assert.equal(total['已知生产吨数小计'], '300');
  assert.equal(total['完整生产吨数'], '300', JSON.stringify(total));
  assert.equal(total['总行数'], '3');
  assert.doesNotMatch(total['未评估原因'], /缺月度SKU域/);
  assert.doesNotMatch(total['未评估原因'], /缺明确SKU件吨系数或所需生产/);
});

async function preparedPlan(t, { partialHistory = false, transfers = [] } = {}) {
  const { page, frame, calls } = await workflowPage(t, { transfers });
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  const sourceRows = (months, report) =>
    months
      .flatMap((month) =>
        [
          ['A', 60],
          ['B', 40],
        ].map(
          ([code, quantity]) =>
            `${month},郑州,${code},产品${code},汤圆,系列,组,${quantity}${report ? ',' + quantity : ''}`,
        ),
      )
      .join('\n');
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n' +
      sourceRows(['2026-12', '2027-01', '2027-02'], true),
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n' +
      sourceRows(['2025-12', '2026-01', '2026-02'], false)
        .split('\n')
        .filter((line) => !partialHistory || !line.includes(',B,'))
        .join('\n'),
  );
  await seedLeafQuantities(
    frame,
    [
      ['2026-12', 75, 25],
      ['2027-01', 120, 80],
      ['2027-02', 180, 120],
      ['2027-03', 240, 160],
    ].flatMap(([month, a, b]) =>
      (partialHistory
        ? [['A', a]]
        : [
            ['A', a],
            ['B', b],
          ]
      ).map(([code, quantity]) => ({
        base: '郑州',
        code,
        category: '汤圆',
        group: '组',
        month,
        quantity,
        systemValue: null,
      })),
    ),
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  if (!partialHistory) {
    await seedShare(frame, 'B', '0.25');
    await expectWorkflowExportValue(frame, '郑州 A 2026-12 有效占比 计算过程', '75.00%');
    const retiredA = transfers.some(
      (row) =>
        row.target_base === '郑州' && row.material_code === 'A' && row.transfer_tag === '下市品',
    );
    await expectWorkflowExportValue(
      frame,
      '郑州 B 2026-12 系统占比 计算过程',
      retiredA ? '100.00%' : '40.00%',
    );
  }
  await workflowStep(frame, '本月预估发货');
  annualFixtures.get(frame).shipmentRows = ['A', 'B'].map((material_code) =>
    shipmentSourceRow({
      material_code,
      material_name: material_code === 'A' ? '产品甲' : '产品乙',
    }),
  );
  await syncShipmentSource(frame, '2026-11-17');
  await expandShipmentBase(frame, '郑州');
  const shipmentEstimate = frame.getByLabel('郑州 A 整月预估发货', { exact: true });
  await beginAdjustment(frame);
  await shipmentEstimate.fill('5');
  await saveAdjustment(frame);
  await seedUnitWeights(frame, [
    { base: '郑州', code: 'A', tonsPerPiece: 0.01 },
    { base: '郑州', code: 'B', tonsPerPiece: 0.02 },
  ]);
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const constraints = frame.getByRole('region', { name: '约束与配置', exact: true });
  await constraints.locator('summary').filter({ hasText: '高级配置：' }).click();
  await fillTurnoverDays(frame, constraints, '郑州', '31');
  for (const month of ['2026-12', '2027-01', '2027-02'])
    await commitNumber(constraints.getByLabel(`郑州 ${month} 生产天数`, { exact: true }), '25');
  for (const [index, id, kind, tons] of [
    [1, 'T', 'tunnel', '0.1'],
    [2, 'F', 'forming', '1'],
  ]) {
    await constraints.getByRole('button', { name: '新增产能资源', exact: true }).press('Enter');
    await constraints.getByLabel(`资源${index} 唯一编号`, { exact: true }).fill(id);
    await constraints.getByLabel(`资源${index} 基地`, { exact: true }).fill('郑州');
    await constraints.getByLabel(`资源${index} 类型`, { exact: true }).selectOption(kind);
    await constraints
      .getByLabel(`资源${index} 名称`, { exact: true })
      .fill(id === 'T' ? '共享隧道' : '共享成型机');
    await commitNumber(constraints.getByLabel(`资源${index} 日产吨数`, { exact: true }), tons);
  }
  let index = 0;
  for (const code of ['A', 'B'])
    for (const resource of ['T', 'F']) {
      index++;
      await constraints.getByRole('button', { name: '新增资源分配', exact: true }).press('Enter');
      await constraints.getByLabel(`分配${index} 基地`, { exact: true }).fill('郑州');
      await constraints.getByLabel(`分配${index} 产品编码`, { exact: true }).fill(code);
      await constraints.getByLabel(`分配${index} 资源`, { exact: true }).selectOption(resource);
      await commitNumber(constraints.getByLabel(`分配${index} 分配比例`, { exact: true }), '1');
    }
  await saveAdjustment(frame);
  await seedNoExistingMovements(
    frame,
    ['2026-12', '2027-01', '2027-02'].flatMap((month) =>
      ['A', 'B'].map((code) => ({ month, base: '郑州', code })),
    ),
  );
  await syncShipmentSource(frame, '2026-11-17');
  await workflowStep(frame, '产能评估与缺口');
  const capacity = frame.getByRole('region', { name: '产能评估与缺口', exact: true });
  return { page, frame, capacity, constraints, calls };
}

test('零需求跳过缺失拆分依据，库存缺项逐行导出人工补数，其他SKU继续排产', async (t) => {
  const { page, frame, capacity, constraints } = await preparedPlan(t, { partialHistory: true });
  await workflowStep(frame, '需求确认');
  await seedLeafQuantities(
    frame,
    ['2026-12', '2027-01', '2027-02', '2027-03'].flatMap((month) =>
      ['A', 'B'].map((code) => ({
        base: '郑州',
        code,
        category: '汤圆',
        group: '组',
        month,
        quantity: 0,
        systemValue: null,
      })),
    ),
  );
  await workflowStep(frame, '本月预估发货');
  annualFixtures.get(frame).shipmentRows = [
    shipmentSourceRow(),
    shipmentSourceRow({ material_code: 'B', material_name: '产品乙', open: null }),
  ];
  await syncShipmentSource(frame, '2026-11-17');
  await expandShipmentBase(frame, '郑州');
  await expect(
    frame.getByRole('button', { name: '郑州 B 整月预估发货 计算过程', exact: true }),
  ).toHaveText('0');
  await expect(
    frame.getByRole('button', { name: '郑州 B 月初 1 号库存 计算过程', exact: true }),
  ).toHaveText('待定');
  await expect(
    frame.getByRole('button', { name: '郑州 B 预计月末结存 计算过程', exact: true }),
  ).toHaveText('待定');
  await beginAdjustment(frame);
  await frame.getByLabel('郑州 A 整月预估发货', { exact: true }).fill('5');
  await saveAdjustment(frame);
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  await fillTurnoverDays(frame, constraints, '郑州', '0');
  await workflowStep(frame, '产能评估与缺口');
  await capacity.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(capacity).toContainText('部分可评估，缺项已单列');
  const csv = await download(page, capacity, '导出求解结果');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  assert.equal(rows.length, 6);
  assert.ok(rows.every((row) => row['需求数量'] === '0'));
  const ready = rows.filter((row) => row['产品编码'] === 'A');
  assert.equal(Number(ready[0]['内部实际排产量']), 0);
  assert.ok(
    ready.every((row) => row['状态'].startsWith('已评估')),
    JSON.stringify(ready),
  );
  const pending = rows.filter((row) => row['产品编码'] === 'B');
  assert.ok(
    pending.every(
      (row) =>
        row['内部实际排产量'] === '' &&
        row['问题分类'].includes('缺期初库存') &&
        row['需人工补齐'].length > 0,
    ),
    JSON.stringify(pending),
  );
  assert.match(pending[0]['需人工补齐'], /核对第二步.*当月有效月初库存.*有效月末结存/);
  assert.ok(pending.slice(1).every((row) => row['需人工补齐'].includes('先处理根因月份和来源')));
  const issuesCsv = await download(page, capacity, '导出分类问题清单');
  assert.match(issuesCsv, /期初库存原始值-5，计算用值0/);
  assert.doesNotMatch(issuesCsv, /郑州,A,[^\r\n]*缺大类需求/);
  assert.match(issuesCsv, /stock_available_qty/);
  await workflowStep(frame, '产销存报告');
  const report = frame.getByRole('region', { name: '产销存报告', exact: true });
  assert.equal(await download(page, report, '导出产销存结果'), csv);
  assert.equal(await download(page, report, '导出分类问题清单'), issuesCsv);
});

test('MPS explicit leaf quantities and share history drive the same inventory and shared-resource report export', async (t) => {
  const { page, frame, capacity, constraints, calls } = await preparedPlan(t, {
    transfers: [
      {
        stat_period: '2026-11',
        target_base: '郑州',
        material_code: 'A',
        transfer_tag: '自产品',
      },
    ],
  });
  for (const [field, value] of [
    ['需求数量', '75'],
    ['期初库存', '0'],
    ['目标库存', '120'],
    ['所需生产量', '195'],
    ['参考期末库存', '120'],
    ['所需生产吨数', '2'],
  ]) {
    await expectWorkflowExportValue(frame, `郑州 A 2026-12 ${field} 计算过程`, value);
  }
  const capacityCsv = await download(page, capacity, referenceDownload, '需求推导参考');
  await workflowStep(frame, '产销存报告');
  const report = frame.getByRole('region', { name: '产销存报告', exact: true });
  const reportCsv = await download(page, report, referenceDownload, '需求推导参考');
  assert.equal(reportCsv, capacityCsv);
  if (process.env.MPS_WORKFLOW_SCREENSHOT_DIR) {
    await report.locator('.wf-actions').first().scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `${process.env.MPS_WORKFLOW_SCREENSHOT_DIR}/U1-report-numeric-desktop.png`,
      fullPage: true,
    });
  }
  const book = XLSX.read(reportCsv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  const a = rows.find(
    (row) =>
      row['粒度'] === '需求推导产销存参考' && row['月份'] === '2026-12' && row['产品编码'] === 'A',
  );
  assert.equal(Number(a['所需生产量']), 195);
  assert.equal(Number(a['所需生产吨数']), 1.95);
  const dependencies = rows.filter((row) => row['粒度'] === '需求推导产销存参考');
  assert.equal(dependencies.length, 6);
  for (const row of dependencies) {
    const [nextMonth, aDemand, bDemand] = {
      '2026-12': ['2027-01', 120, 80],
      '2027-01': ['2027-02', 180, 120],
      '2027-02': ['2027-03', 240, 160],
    }[row['月份']];
    assert.equal(row['评估月'], row['月份']);
    assert.equal(row['安全天数来源月'], '2026-12');
    assert.equal(row['依赖需求月'], nextMonth);
    assert.equal(Number(row['下月有效需求']), row['产品编码'] === 'A' ? aDemand : bDemand);
    assert.equal(row['推导状态'], '可计算');
    assert.equal(row['需求依赖说明'], `${displayMonth(nextMonth)}有效需求`);
  }
  if (process.env.MPS_REFERENCE_EVIDENCE_DIR)
    await writeFile(
      `${process.env.MPS_REFERENCE_EVIDENCE_DIR}/workflow-reference-complete.csv`,
      reportCsv,
    );
  const tunnel = rows.find(
    (row) =>
      row['粒度'] === '资源负荷与缺口' && row['月份'] === '2026-12' && row['资源编号'] === 'T',
  );
  assert.ok(Math.abs(Number(tunnel['资源负荷']) - 1.62) < 1e-12);
  assert.ok(Math.abs(Number(tunnel['缺口吨数']) - 1.55) < 1e-12);
  assert.ok(Math.abs(Number(tunnel['超载天数']) - 15.5) < 1e-12);
  assert.equal(
    rows.filter((row) => row['粒度'] === '需求推导产销存参考' && row['月份'] === '2027-03').length,
    0,
  );

  const reportScroll = await frame
    .locator('.ap-board-body')
    .evaluate((element) => element.scrollTop);
  await workflowStep(frame, '产能评估与缺口');
  await capacity.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(capacity.getByRole('button', { name: '导出求解结果', exact: true })).toBeEnabled();
  await capacity.locator('summary').filter({ hasText: '未覆盖缺口与公平分配' }).click();
  await expect(capacity.getByRole('table', { name: '求解缺口明细', exact: true })).toContainText(
    '61.7%',
  );
  const solvedCsv = await download(page, capacity, '导出求解结果');
  await expect(capacity.getByRole('table', { name: '基地大类RCCP', exact: true })).toContainText(
    '无归属需求',
  );
  await expect(
    capacity.getByRole('region', { name: '全年月度隧道利用率', exact: true }),
  ).toBeVisible();
  await expect(capacity.getByRole('region', { name: '缺口明细', exact: true })).toBeVisible();
  const rccpReport = capacity.getByRole('table', { name: '基地大类RCCP', exact: true });
  await expect(rccpReport.getByRole('columnheader')).toHaveCount(14);
  await expect(rccpReport.getByRole('columnheader', { name: '26-12需求（吨）' })).toBeVisible();
  await rccpReport.getByRole('button', { name: '郑州 汤圆 系列明细', exact: true }).click();
  await expect(rccpReport.getByRole('table', { name: 'RCCP系列明细', exact: true })).toContainText(
    '产能配额',
  );
  await capacity.getByRole('button', { name: '口径与规则', exact: true }).click();
  const rules = frame.getByRole('dialog', { name: '口径与规则', exact: true });
  await expect(rules).toContainText('显示为100.0%的隧道利用率标浅红');
  await expect(rules).toContainText('结余及同一范围、同一月份的隧道利用率标浅红');
  await rules.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const physicalLines = capacity.getByRole('region', { name: '物理隧道产能明细', exact: true });
  await physicalLines.locator('summary').first().click();
  await expect(
    physicalLines.getByRole('table', { name: '物理隧道产能明细', exact: true }),
  ).toContainText('隧道吨位（规格）');
  const sourceProblems = capacity.getByRole('region', { name: '问题分类与补充清单', exact: true });
  await expect(sourceProblems).toContainText('缺产线产能');
  const issueDetail = sourceProblems.locator('details');
  await issueDetail.locator('summary').click();
  const detailBounds = await issueDetail.boundingBox();
  const cardBounds = await sourceProblems.boundingBox();
  assert.ok(detailBounds.width > cardBounds.width * 0.9);
  await expect(
    issueDetail.locator('.mps-disclosure-toolbar').getByLabel('问题分类筛选', { exact: true }),
  ).toBeVisible();
  await issueDetail.getByRole('button', { name: '查看证据', exact: true }).first().click();
  const evidence = issueDetail.locator('[popover]:popover-open');
  await expect(evidence).toContainText('源表 / 字段');
  await expect(evidence).toContainText('核对处理');
  await page.keyboard.press('Escape');
  await expect(evidence).toHaveCount(0);
  const classifiedCsv = await download(page, sourceProblems, '导出分类问题清单');
  assert.match(classifiedCsv, /问题分类,来源标签,标签所属月,需求数量,源表,字段/);
  const solvedBook = XLSX.read(solvedCsv, { type: 'string', raw: true });
  const solved = XLSX.utils.sheet_to_json(solvedBook.Sheets[solvedBook.SheetNames[0]]);
  const firstMonth = solved.filter((row) => row['月份'] === '2026-12');
  assert.equal(firstMonth.length, 2);
  const [planA, planB] = ['A', 'B'].map((code) =>
    firstMonth.find((row) => row['产品编码'] === code),
  );
  assert.ok(Math.abs(Number(planA['供应满足率']) - Number(planB['供应满足率'])) < 1e-8);
  const occupied = Number(planA['内部实际排产量']) * 0.01 + Number(planB['内部实际排产量']) * 0.02;
  assert.ok(occupied <= 2.5 + 1e-9, `导出的排产占用 ${occupied} 吨`);
  assert.ok(Number(planA['内部实际排产量']) < Number(a['所需生产量']));
  const secondA = solved.find((row) => row['月份'] === '2027-01' && row['产品编码'] === 'A');
  assert.equal(Number(secondA['期初库存']), Number(planA['实际期末库存']));
  await workflowStep(frame, '产销存报告');
  await expect(report.getByRole('button', { name: '执行评估', exact: true })).toHaveCount(0);
  await expect(report.getByRole('table', { name: '产销存汇总', exact: true })).toHaveCount(1);
  assert.deepEqual(
    (
      await report
        .getByRole('table', { name: '产销存汇总', exact: true })
        .getByRole('columnheader')
        .allTextContents()
    ).slice(0, 6),
    ['计划月', '基地', '需求数量', '实际期末库存', '未满足供应量', '状态 / 明细'],
  );
  assert.ok(
    await report
      .getByRole('region', { name: '滚动主计划与产销存', exact: true })
      .locator(':scope > .dc-card-head')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingInlineStart) >= 16),
  );
  await expect
    .poll(() => frame.locator('.ap-board-body').evaluate((element) => element.scrollTop))
    .toBe(reportScroll);
  await expect(
    report.getByRole('region', { name: '问题分类与补充清单', exact: true }),
  ).toContainText('缺产线产能');
  const actualReportCsv = await download(page, report, '导出产销存结果');
  assert.equal(actualReportCsv, solvedCsv);
  const search = report.getByLabel('搜索当前步骤', { exact: true });
  const searchCalls = calls.length;
  for (const [value, count] of [
    ['产品', 6],
    ['A', 3],
    ['无对应产品', 0],
    ['', 6],
    ['系列', 6],
    ['B', 3],
    ['', 6],
  ]) {
    await search.fill(value);
    await expect(report.locator('.wf-result-scope')).toHaveText(`整轮 6 · 筛选 ${count} 条`);
    const filtered = report.getByRole('region', { name: '问题分类与补充清单', exact: true });
    if (!count) {
      await expect(filtered).toContainText('异常合计 0 个单品月份');
      await expect(filtered).toContainText('当前筛选没有分类问题。');
      await expect(report.getByRole('table', { name: '产销存汇总', exact: true })).toContainText(
        '当前筛选没有计划明细',
      );
    }
    if (value === 'A' || value === 'B') {
      const csv = await download(page, report, '导出产销存结果');
      const book = XLSX.read(csv, { type: 'string', raw: true });
      const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
      assert.equal(rows.length, 3);
      assert.ok(rows.every((row) => row['产品编码'] === value));
    }
  }
  assert.equal(calls.length, searchCalls);
  const layeredCsv = await download(page, report, '下载产销存分层汇总及明细');
  const layeredBook = XLSX.read(layeredCsv, { type: 'string', raw: true });
  const layered = XLSX.utils.sheet_to_json(layeredBook.Sheets[layeredBook.SheetNames[0]]);
  assert.equal(layered[0]['基地'], '全国');
  assert.deepEqual(
    [
      ...new Set(
        layered
          .filter((row) => row['基地'] === '全国' && row['月份'] === layered[0]['月份'])
          .map((row) => row['粒度']),
      ),
    ],
    ['合计', '大类', '物料组', 'SKU'],
  );
  assert.equal(
    await download(
      page,
      report.getByRole('region', { name: '问题分类与补充清单', exact: true }),
      '导出分类问题清单',
    ),
    classifiedCsv,
  );
  await report.getByLabel('月份筛选', { exact: true }).selectOption('2026-12');
  await report.getByRole('button', { name: '展开 2 条基地 SKU 记录', exact: true }).click();
  await report.getByLabel('单品明细大类', { exact: true }).selectOption('汤圆');
  await report.getByLabel('单品明细物料组', { exact: true }).selectOption('组');
  await expect(report.getByRole('table', { name: '求解单品明细', exact: true })).toContainText('A');
  const skuScroll = report.locator('.wf-plan-detail-row .wf-table-scroll');
  assert.ok(await skuScroll.evaluate((element) => getComputedStyle(element).overflowY === 'auto'));
  const skuTable = await skuScroll.getByRole('table').boundingBox();
  const skuPager = await report.locator('.wf-plan-detail-row .dc-card-foot').boundingBox();
  assert.ok(skuPager.y >= skuTable.y + skuTable.height - 2);
  for (const width of [1200, 720]) {
    await page.evaluate((width) => {
      document.getElementById('root').style.width = `${width + 520}px`;
    }, width);
    const frameBounds = await page.locator('iframe').boundingBox();
    const next = await report.locator('.wf-plan-detail-row .dc-card-foot').boundingBox();
    assert.ok(
      next.x >= frameBounds.x && next.x + next.width <= frameBounds.x + frameBounds.width,
      `expanded SKU count remains visible at ${width}px`,
    );
    await report.locator('.wf-plan-balances').evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    const scrolled = await report.locator('.wf-plan-detail-row .dc-card-foot').boundingBox();
    assert.ok(
      scrolled.x >= frameBounds.x &&
        scrolled.x + scrolled.width <= frameBounds.x + frameBounds.width,
      `expanded SKU count remains visible after horizontal scrolling at ${width}px`,
    );
    await report.locator('.wf-plan-balances').evaluate((element) => {
      element.scrollLeft = 0;
    });
  }
  await page.evaluate(() => {
    document.getElementById('root').style.width = '1720px';
  });
  await report
    .getByRole('button', { name: '郑州 A 2026-12 内部实际排产量 求解过程', exact: true })
    .press('Enter');
  await expect(frame.getByRole('dialog')).toContainText('共同满足率');
  await frame.getByRole('dialog').getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  await fillTurnoverDays(frame, constraints, '郑州', '10');
  await workflowStep(frame, '产销存报告');
  await expect(report).toContainText('输入已变化，需重新评估');
  await expect(report.getByRole('button', { name: '导出产销存结果', exact: true })).toHaveCount(0);
  await expect(report.getByRole('button', { name: '下载需求推导参考', exact: true })).toBeEnabled();
});

test('部分需求缺失显示已知负荷，导出保留完整负荷为空和逐SKU缺项', async (t) => {
  const { page, capacity } = await preparedPlan(t, { partialHistory: true });
  await capacity.getByRole('button', { name: '执行评估', exact: true }).click();
  await capacity.getByLabel('月份筛选', { exact: true }).selectOption('2026-12');
  const rccp = capacity.getByRole('table', { name: '基地大类RCCP', exact: true });
  await expect(rccp).toContainText('已知需求隧道利用率');
  await expect(rccp).toContainText('完整隧道利用率待补');
  await capacity.getByText('查看26-12缺项明细 1项', { exact: true }).click();
  const issues = capacity.getByRole('table', { name: '需求与折吨缺项', exact: true });
  await expect(issues).toContainText('B 产品乙');
  await expect(issues).toContainText('缺大类需求');
  await expect(issues).toContainText('本月有效值不可用');
  const csv = await download(page, capacity, '导出需求与折吨缺项');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['产品编码'], 'B');
  assert.equal(rows[0]['历史参考物料'], 'B');
  assert.equal(rows[0]['来源'], '大类需求测算与年度环比');
});

test('MPS share undo preserves group balance and stale overrides remain removable after the product scope changes', async (t) => {
  const { frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,60,60\n2026-12,郑州,B,产品乙,汤圆,系列,组,40,40',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,汤圆,系列,组,60\n2025-12,郑州,B,产品乙,汤圆,系列,组,40',
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  const adjust = async (code, share) => {
    await seedShare(frame, code, share);
  };
  await adjust('B', '0.25');
  await adjust('A', '0.75');
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 B 2026-12', exact: true }).click();
  await expect(view.getByRole('alert')).toContainText('请先撤销关联调整');
  await expectWorkflowExportValue(frame, '郑州 B 2026-12 有效占比 计算过程', '25.00%');
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 A 2026-12', exact: true }).click();
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 B 2026-12', exact: true }).click();
  await expectWorkflowExportValue(frame, '郑州 B 2026-12 有效占比 计算过程', '40.00%');
  await adjust('B', '0.25');
  await adjust('A', '0.75');
  await workflowStep(frame, '需求确认');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,C,产品丙,汤圆,系列,组,,',
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const active = view.getByRole('table', { name: '当前占比调整', exact: true });
  await expect(active).toContainText('不在当前产品范围，未生效');
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 B 2026-12', exact: true }).click();
  await expect(
    view.getByRole('button', { name: '撤销当前占比调整 郑州 B 2026-12', exact: true }),
  ).toHaveCount(0);
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 A 2026-12', exact: true }).click();
  await expect(active).toHaveCount(0);
});

test('MPS accepted share undo audits its recomputed effective value separately from the captured system value', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n华东,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,30,30\n2026-12,华东,A,产品甲,汤圆,系列,组,30,30\n2026-12,郑州,B,产品乙,汤圆,系列,组,40,40',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,汤圆,系列,组,30\n2025-12,华东,A,产品甲,汤圆,系列,组,30\n2025-12,郑州,B,产品乙,汤圆,系列,组,40',
  );
  await workflowStep(frame, '需求加工与收敛');
  await frame.getByText('来源诊断与缺项清单', { exact: true }).click();
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  for (const [code, share] of [
    ['B', '0.2'],
    ['A', '0.3'],
  ]) {
    await seedShare(frame, code, share);
  }
  await expectWorkflowExportValue(frame, '华东 A 2026-12 有效占比 计算过程', '50.00%');
  await view.getByRole('button', { name: '撤销当前占比调整 郑州 A 2026-12', exact: true }).click();
  await expectWorkflowExportValue(frame, '郑州 A 2026-12 有效占比 计算过程', '40.00%');
  const entry = await page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((draft) => draft.id === state.selected).adjustments.history.at(-1);
  });
  assert.equal(entry.systemValue, 0.3);
  assert.equal(entry.value, 0.4);
});

test('MPS leaf undo keeps the independent baseline missing after an earlier effective adjustment changes', async (t) => {
  const { page, frame } = await mpsPage(t, config, (query) => {
    if (!query.queryId.startsWith('annual-pool.')) return emptySource(query);
    return {
      rows: query.queryId.endsWith('.count')
        ? [{ total: 2 }]
        : [
            {
              belong_base: '全国',
              sub_category: '汤圆',
              stat_month: '2026-11',
              source_rows: 1,
              missing_qty: 0,
              duplicate_rows: 0,
              demand_qty: 100,
              update_time: null,
            },
            {
              belong_base: '全国',
              sub_category: '汤圆',
              stat_month: '2026-12',
              source_rows: 1,
              missing_qty: 0,
              duplicate_rows: 0,
              demand_qty: 150,
              update_time: null,
            },
          ],
      returnedColumns: query.queryId.endsWith('.count')
        ? ['total']
        : config.queries[query.queryId].columns,
      rejectedColumns: [],
      configVersion: 'audit-fixture-v1',
    };
  });
  await version(frame, '2026-10');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,',
  );
  await frame.getByRole('button', { name: '读取三年同比源值', exact: true }).click();
  await expect(frame.getByRole('button', { name: '读取三年同比源值', exact: true })).toBeEnabled();
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-10,郑州,A,产品甲,汤圆,系列,组,100,100',
  );
  const leaf = { category: '汤圆', group: '组', base: '郑州', code: 'A' };
  await adjustLeaf(frame, { ...leaf, month: '2026-11' }, '200', '已确认月需求');
  await adjustLeaf(frame, { ...leaf, month: '2026-12' }, '350', '已确认月需求');
  await adjustLeaf(frame, { ...leaf, month: '2026-11' }, '400', '修改前月');
  await adjustLeaf(frame, { ...leaf, month: '2026-12' }, '', '恢复后月系统值');
  const exported = await workflowExportRows(frame);
  const restored = exported.find((row) => row['月份'] === '2026-12' && row['产品编码'] === 'A');
  assert.equal(restored['需求数量'], '');
  const entry = await page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((draft) => draft.id === state.selected).adjustments.history.at(-1);
  });
  assert.equal(entry.systemValue, null);
  assert.equal(entry.value, null);
});

test('MPS business-rule evidence produces a real conflict, keeps preview reversible and saves structured fields', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-11');
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await view.getByRole('button', { name: '新增约束', exact: true }).click();
  const editor = frame.getByRole('dialog', { name: '新增约束', exact: true });
  await editor.getByLabel('规则类型', { exact: true }).selectOption('cost-limit');
  await editor.getByLabel('约束内容', { exact: true }).fill('代工成本增幅不得超过8%');
  await editor.getByLabel('规则参数', { exact: true }).fill('8');
  await editor.getByLabel('2026-11 方案核对值', { exact: true }).fill('10');
  await editor.getByLabel('2026-11 核对来源', { exact: true }).fill('当前月方案成本同比核对');
  const conflict = editor.getByRole('group', { name: '方案核对预览' });
  await expect(conflict).toContainText('存在冲突');
  await expect(conflict).toContainText('10%，上限8%');
  await editor.getByRole('button', { name: '保存约束', exact: true }).click();
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  const result = view.getByRole('table', { name: '规则计算结果', exact: true });
  await expect(result.getByRole('row').filter({ hasText: '26-11' })).toContainText('存在冲突');
  await expect(result).toContainText('10%，上限8%');
  await result.getByRole('button', { name: '预览放宽', exact: true }).click();
  const preview = frame.getByRole('dialog', { name: '放宽约束预览', exact: true });
  await preview.getByRole('button', { name: '保留原约束', exact: true }).click();
  await expect(result).toContainText('存在冲突');
  await expect
    .poll(async () => {
      const saved = await page.evaluate(() => window.readView());
      return saved?.localDrafts?.drafts?.find((row) => row.id === saved.localDrafts.selected)
        ?.constraints?.rules?.local?.[0]?.effect?.value;
    })
    .toBe(8);
  await view.getByRole('button', { name: '编辑约束1', exact: true }).click();
  const edit = frame.getByRole('dialog', { name: '编辑约束', exact: true });
  await edit.getByLabel('2026-11 方案核对值', { exact: true }).fill('7');
  await expect(edit.getByRole('group', { name: '方案核对预览' })).toContainText('满足约束');
  await edit.getByRole('button', { name: '保存约束', exact: true }).click();
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  await expect(result.getByRole('row').filter({ hasText: '26-11' })).toContainText('满足约束');
  if (process.env.MPS_RULE_SCREENSHOTS === '1') {
    await result.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: '.scratch/tab5-implementation/rules-desktop.png',
      fullPage: true,
    });
    await page.evaluate(() => {
      document.getElementById('root').style.width = '1120px';
    });
    await page.screenshot({
      path: '.scratch/tab5-implementation/rules-narrow.png',
      fullPage: true,
    });
  }
  await view.getByRole('button', { name: '编辑约束1', exact: true }).click();
  await edit.getByLabel('约束强度', { exact: true }).selectOption('软');
  await edit.getByLabel('2026-11 方案核对值', { exact: true }).fill('10');
  await edit.getByRole('button', { name: '保存约束', exact: true }).click();
  await saveAdjustment(frame);
  const accept = result.getByRole('button', { name: '采用建议', exact: true });
  await expect(accept).toBeDisabled();
  await beginAdjustment(frame);
  await accept.click();
  await expect(result).toContainText('存在冲突');
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(accept).toBeDisabled();
  await expect(result).toContainText('待决策建议');
});

test('MPS Tab5 reuses explicit SKU turnover supplements across three months while source inventory stays diagnostic', async (t) => {
  let failure = false;
  const annualState = { rows: [] };
  const facts = [
    {
      target_month: '2026-12',
      belong_base: '郑州',
      material_code: 'A',
      inventory_version: '纠偏',
      final_target_inventory: 120,
      avg_daily_planned_demand: 10,
      source_rows: 12,
    },
    {
      target_month: '2026-12',
      belong_base: '郑州',
      material_code: 'A',
      inventory_version: '月初',
      final_target_inventory: 500,
      avg_daily_planned_demand: 10,
      source_rows: 1,
    },
    {
      target_month: '2026-12',
      belong_base: '郑州',
      material_code: 'B',
      inventory_version: '月初',
      final_target_inventory: 300,
      avg_daily_planned_demand: 10,
      source_rows: 1,
    },
    {
      target_month: '2027-01',
      belong_base: '郑州',
      material_code: 'A',
      inventory_version: '滚动',
      final_target_inventory: 220,
      avg_daily_planned_demand: 10,
      source_rows: 1,
    },
    {
      target_month: '2027-02',
      belong_base: '郑州',
      material_code: 'A',
      inventory_version: '滚动',
      final_target_inventory: 50,
      avg_daily_planned_demand: 0,
      source_rows: 1,
    },
  ].map((row) => ({
    final_target_turnover_days: null,
    turnover_days_value_count: 0,
    missing_turnover_days_rows: 1,
    final_target_value_count: 1,
    daily_demand_value_count: 1,
    missing_target_rows: 0,
    missing_daily_rows: 0,
    ...row,
  }));
  const { page, frame, calls } = await mpsPage(t, config, ({ queryId, parameters }) => {
    if (queryId === 'facts.history-annual') {
      const rows = annualState.rows.slice(
        parameters.offset,
        parameters.offset + parameters.page_size,
      );
      return {
        rows,
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'annual-policy-fixture',
        totalRowCount: annualState.rows.length,
        offset: parameters.offset,
        hasMorePages: false,
        dataStatus: 'ok',
        warnings: [],
      };
    }
    if (!queryId.startsWith('inventory-targets.')) return emptySource({ queryId });
    if (failure) throw Error('目标来源暂不可用');
    const rows = facts.filter(
      (row) =>
        row.target_month >= parameters.start_month && row.target_month <= parameters.end_month,
    );
    return {
      rows: queryId.endsWith('.count')
        ? [{ total: rows.length }]
        : rows.slice(parameters.offset, parameters.offset + parameters.page_size),
      returnedColumns: config.queries[queryId].columns,
      rejectedColumns: [],
      configVersion: 'targets-v1',
    };
  });
  annualFixtures.set(frame, annualState);
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,100,100\n2026-12,郑州,B,产品乙,汤圆,系列,组,100,100\n2027-01,郑州,A,产品甲,汤圆,系列,组,100,100\n2027-02,郑州,A,产品甲,汤圆,系列,组,100,100',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,汤圆,系列,组,100\n2025-12,郑州,B,产品乙,汤圆,系列,组,100',
  );
  await seedLeafQuantities(
    frame,
    [
      ['2026-12', 50],
      ['2027-01', 100],
      ['2027-02', 150],
      ['2027-03', 200],
    ].flatMap(([month, quantity]) =>
      ['A', 'B'].map((code) => ({
        base: '郑州',
        code,
        category: '汤圆',
        group: '组',
        month,
        quantity,
        systemValue: null,
      })),
    ),
  );
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await expect(view.getByRole('table', { name: '目标库存单品明细', exact: true })).toHaveCount(0);
  await view.getByLabel('目标库存版本', { exact: true }).selectOption('月初');
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  await expect(view.getByLabel('郑州 A 补充目标周转天数', { exact: true })).toBeVisible();
  let targets = await workflowExportRowsForTarget(page, view);
  assert.equal(targets.find((row) => row['产品编码'] === 'A')['天数来源'], '缺输入，默认0天');
  await fillTurnoverDays(frame, view, '郑州', '10');
  targets = await workflowExportRowsForTarget(page, view);
  assert.equal(targets.find((row) => row['产品编码'] === 'A')['有效周转天数'], '10');
  await view.getByLabel('目标库存版本', { exact: true }).selectOption('月初');
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  targets = await workflowExportRowsForTarget(page, view);
  assert.equal(targets.find((row) => row['产品编码'] === 'B')['天数来源'], '人工补充目标周转天数');
  const targetReads = calls.filter((call) => call.queryId === 'inventory-targets.detail');
  assert.ok(targetReads.length > 0);
  assert.ok(
    targetReads.every(
      (call) =>
        call.parameters.start_month === '2026-12' && call.parameters.end_month === '2026-12',
    ),
  );
  await view.getByLabel('目标库存版本', { exact: true }).selectOption('auto');
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  const sources = await workflowExportRowsForTarget(page, view, '目标源记录');
  assert.deepEqual(
    sources.map((row) => [
      row['来源月'],
      row['基地'],
      row['产品编码'],
      row['来源版本'],
      row['源最终目标库存'],
    ]),
    [
      ['2026-12', '郑州', 'A', '纠偏', '120'],
      ['2026-12', '郑州', 'A', '月初', '500'],
      ['2026-12', '郑州', 'B', '月初', '300'],
    ],
  );
  const summary = await workflowExportRowsForTarget(page, view, '三个月库存汇总');
  assert.deepEqual(
    summary.map((row) => row['月份']),
    ['2026-12', '2027-01', '2027-02'],
  );
  for (const [index, row] of summary.entries()) {
    assert.equal(row['待补目标库存SKU数'], '0');
    assert.ok(
      Math.abs(Number(row['目标库存已知小计（件）']) - [2000 / 31, 3000 / 28, 4000 / 31][index]) <
        1e-6,
      JSON.stringify(row),
    );
  }
  await view.getByLabel('目标库存版本', { exact: true }).selectOption('月初');
  await saveAdjustment(frame);
  await beginAdjustment(frame);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.readView().localDrafts;
        return state.drafts.find((row) => row.id === state.selected).constraints.targetVersion;
      }),
    )
    .toBe('月初');
  const saved = await page.evaluate(() => window.readView());
  const draft = saved.localDrafts.drafts.find((row) => row.id === saved.localDrafts.selected);
  assert.equal(draft.constraints.targetVersion, '月初');
  assert.equal(draft.inventoryTargets, undefined);
  failure = true;
  await saveAdjustment(frame);
  await view.getByRole('button', { name: '同步目标库存', exact: true }).click();
  await beginAdjustment(frame);
  await expect(view).toContainText('数据读取失败');
  targets = await workflowExportRowsForTarget(page, view);
  assert.ok(
    targets.every(
      (row) => row['有效周转天数'] === '10' && row['天数来源'] === '人工补充目标周转天数',
    ),
  );
  await fillTurnoverDays(frame, view, '郑州', '0');
  assert.equal((await workflowExportRowsForTarget(page, view))[0]['目标期末库存'], '0');
  await fillTurnoverDays(frame, view, '郑州', '');
  await expect(view.getByRole('table', { name: '目标周转天数待补', exact: true })).toContainText(
    '来源读取失败',
  );
});

test('MPS processing compares both forecast months and persists fixed quantities with current-baseline undo', async (t) => {
  const { page, frame } = await workflowPage(t);
  await version(frame, '2026-12');
  await page.clock.setFixedTime(new Date('2026-11-22T12:00:00+08:00'));
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,,\n郑州,B,产品乙,汤圆,真实系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,60,60\n2026-12,郑州,B,产品乙,汤圆,真实系列,组,40,40',
  );
  await upload(
    frame,
    '设置上一财年发货夹具',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,60\n2025-12,郑州,B,产品乙,汤圆,真实系列,组,40',
  );
  await upload(
    frame,
    '选择模型预测CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2026-12,郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,0\n2027-01,郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,250',
  );
  await workflowStep(frame, '本月预估发货');
  await upload(
    frame,
    '选择发货输入CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库,近30天日均发货\n2026-11,郑州,A,麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）,汤圆,真实系列,组,220,10,10,10,100,200,80,0\n2026-11,郑州,B,产品乙,汤圆,真实系列,组,0,0,0,0,0,0,0,0',
  );
  await workflowStep(frame, '需求加工与收敛');
  const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
  const apply = async (name, value, reason = '分层数量核对') => {
    await beginAdjustment(frame);
    await view.getByLabel(`${name} 需求数量`, { exact: true }).fill(String(value));
    await selectAdjustmentReason(frame, reason);
    await saveAdjustment(frame);
    await expect(view.locator('.mps-batch-input')).toHaveCount(0);
    const search = view.getByLabel('搜索当前步骤');
    const detail = view.getByRole('table', { name: '加工后的需求明细', exact: true });
    await expect(async () => {
      await search.fill('');
      await expect(detail.getByRole('rowheader', { name: '全国合计', exact: true })).toBeVisible({
        timeout: 750,
      });
    }).toPass({ timeout: 5000 });
  };
  await seedLeafQuantities(
    frame,
    [
      ['2026-12', 'A', 60],
      ['2026-12', 'B', 40],
      ['2027-01', 'A', 120],
      ['2027-01', 'B', 80],
    ].map(([month, code, quantity]) => ({
      base: '郑州',
      code,
      category: '汤圆',
      group: '组',
      month,
      quantity,
      systemValue: null,
    })),
  );
  await workflowStep(frame, '需求加工与收敛');
  const summary = view.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(summary.locator('tbody tr')).toHaveCount(2);
  await expect(
    summary.getByRole('columnheader', { name: '26-12 模型预测', exact: true }),
  ).toBeVisible();
  await expect(
    summary.getByRole('columnheader', { name: '27-1 模型预测', exact: true }),
  ).toBeVisible();
  await expect(
    await columnCell(summary, summary.locator('tbody tr').first(), '26-12 模型预测'),
  ).toHaveText('0');
  await expect(
    await columnCell(summary, summary.locator('tbody tr').first(), '27-1 模型预测'),
  ).toHaveText('250');
  const processed = view.getByRole('table', { name: '加工后的需求明细', exact: true });
  await expect(
    processed.getByRole('columnheader', { name: '26-12 计划提报', exact: true }),
  ).toBeVisible();
  await expect(
    processed.getByRole('columnheader', { name: '26-11 预估发货（可调整）', exact: true }),
  ).toBeVisible();
  const categoryDetail = processed.locator('tbody tr').first();
  await expect(await columnCell(processed, categoryDetail, '26-12 计划提报')).toHaveText('100');
  await expect(await columnCell(processed, categoryDetail, '26-11 预估发货（可调整）')).toHaveText(
    '300',
  );
  const demand = await columnCell(processed, categoryDetail, '26-12 最终预测（可调整）');
  await expect(demand).toHaveText('100');
  for (const name of ['基地 · 郑州', '郑州 大类 · 汤圆', '郑州 物料组 · 组']) {
    const branch = view.getByRole('button', { name, exact: true });
    if ((await branch.getAttribute('aria-expanded')) === 'false') await branch.press('Enter');
  }
  await page.evaluate(async () => {
    const seed = structuredClone(window.readView());
    const selected = seed.localDrafts;
    const adjustments = selected.drafts.find((draft) => draft.id === selected.selected).adjustments;
    adjustments.quantities = [
      ...adjustments.quantities,
      {
        kind: 'sku',
        month: '2026-12',
        category: '汤圆',
        group: '组',
        code: 'B',
        quantity: 20,
        systemValue: 40,
        at: new Date().toISOString(),
        reason: '已有全国单品调整',
      },
    ];
    await window.openAuthor('mps', 1200, seed);
  });
  await workflowStep(frame, '需求加工与收敛');
  await expect(frame.getByRole('region', { name: '历史上层修正冲突', exact: true })).toBeVisible();
  await frame.getByRole('button', { name: '归档历史上层修正', exact: true }).click();
  await view.getByLabel('搜索当前步骤').fill('A');
  await apply('汤圆 组 A 郑州 2026-12', 180, '分层数量核对');
  await expect(processed.getByRole('rowheader', { name: '全国合计', exact: true })).toBeVisible();
  await expect(demand).toHaveText('220');
  await expectWorkflowExportValue(frame, '郑州 A 2026-12 需求数量 计算过程', '180');
  await expectWorkflowExportValue(frame, '郑州 B 2026-12 需求数量 计算过程', '40');
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = window.readView().localDrafts;
        return state.drafts.find((row) => row.id === state.selected).adjustments.quantities.length;
      }),
    )
    .toBe(4);
  await saveAdjustment(frame);
  await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
  await workflowStep(frame, '需求加工与收敛');
  for (const name of ['基地 · 郑州', '郑州 大类 · 汤圆', '郑州 物料组 · 组']) {
    const branch = view.getByRole('button', { name, exact: true });
    if ((await branch.getAttribute('aria-expanded')) === 'false') await branch.press('Enter');
  }
  await adjustLeaf(
    frame,
    { base: '郑州', code: 'B', category: '汤圆', group: '组', month: '2026-12' },
    20,
    '分层数量核对',
  );
  await adjustLeaf(
    frame,
    { base: '郑州', code: 'B', category: '汤圆', group: '组', month: '2026-12' },
    '',
    '恢复系统',
  );
  await expectWorkflowExportValue(frame, '郑州 B 2026-12 需求数量 计算过程', '—');
  if (process.env.T3_UI_SCREENSHOTS === '1') {
    await view.getByRole('heading', { name: '大类需求总表', exact: true }).scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      document.getElementById('root').style.width = '1800px';
    });
    await page.screenshot({ path: '.scratch/t3-ui/process-1280.png' });
    await view
      .getByRole('heading', { name: '加工后的需求', exact: true })
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: '.scratch/t3-ui/tree-1280.png' });
    await page.evaluate(() => {
      document.getElementById('root').style.width = '1120px';
    });
    await page.screenshot({ path: '.scratch/t3-ui/process-600.png' });
    await view
      .getByRole('heading', { name: '加工后的需求', exact: true })
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    const longName = view.getByText('SKU · A 麦德龙定制思念1000g小小玉珍珠黑芝麻汤圆（10袋）', {
      exact: true,
    });
    const textBox = await longName.boundingBox();
    const identityBox = await longName.locator('xpath=ancestor::th').boundingBox();
    assert.ok(
      textBox.x + textBox.width <= identityBox.x + identityBox.width + 1,
      'long product names stay inside the pinned identity column',
    );
    await page.screenshot({ path: '.scratch/t3-ui/tree-600.png' });
  }
  await view.getByLabel('月份筛选').selectOption('2027-01');
  const csv = await download(page, view, '下载需求拆分');
  const book = XLSX.read(csv, { type: 'string', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(
    rows.some((row) => row['月份'] === '2026-12'),
    false,
  );
  assert.equal(
    rows.find((row) => row['月份'] === '2027-01' && row['产品编码'] === 'A')['需求数量'],
    '120',
  );
  assert.equal(
    rows.find((row) => row['月份'] === '2027-01' && row['产品编码'] === 'A')['拆分系数所属月'],
    '2026-12',
  );
  await view.getByLabel('月份筛选').selectOption('');
  const skuCompare = (await workflowExportRows(frame)).find(
    (row) => row['月份'] === '2026-12' && row['产品编码'] === 'A',
  );
  assert.equal(skuCompare['模型预测数量'], '0');
  assert.equal(skuCompare['本月预估发货'], '300');
  assert.equal(skuCompare['本月预估所属月'], '2026-11');
  assert.match(rows.find((row) => row['粒度'] === '全部调整记录')['全部调整记录'], /分层数量核对/);
  const state = await page.evaluate(() => {
    const value = window.readView().localDrafts;
    return value.drafts.find((row) => row.id === value.selected);
  });
  assert.equal(
    state.adjustments.history.filter((row) => row.kind === 'quantities').at(-1).value,
    null,
  );
  await view.getByLabel('月份筛选').selectOption('');
  await beginAdjustment(frame);
  await view.getByLabel('汤圆 郑州 本月预估发货数量', { exact: true }).fill('600');
  const shipmentPreview = await columnCell(
    processed,
    processed.getByRole('row').filter({ hasText: '全国合计' }),
    '26-11 预估发货（可调整）',
  );
  await expect(shipmentPreview).toHaveText('600');
  await selectAdjustmentReason(frame, '核对发货');
  await saveAdjustment(frame);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = window.readView().localDrafts;
        const shipment = state.drafts.find((row) => row.id === state.selected).shipment;
        return Object.values(shipment.values).map((entry) => entry.source);
      }),
    )
    .toEqual(Array(2).fill('第三步 汤圆 郑州 本月预估发货数量 其他：核对发货'));
  await workflowStep(frame, '本月预估发货');
  await expect(
    frame.getByRole('button', { name: '全国合计 整月预估发货 计算过程', exact: true }),
  ).toHaveText('600');
  await workflowStep(frame, '需求加工与收敛');
  const adjustedShipment = await columnCell(
    processed,
    processed.getByRole('row').filter({ hasText: '全国合计' }),
    '26-11 预估发货（可调整）',
  );
  await expect(adjustedShipment).toHaveText('600');
  await expect(view.getByText('系统预估', { exact: true })).toHaveCount(0);
  for (const name of ['基地 · 郑州', '郑州 大类 · 汤圆', '郑州 物料组 · 组']) {
    const branch = view.getByRole('button', { name, exact: true });
    if ((await branch.getAttribute('aria-expanded')) === 'false') await branch.press('Enter');
  }
  await view.getByRole('button', { name: '运算过程 郑州 A 26-12', exact: true }).press('Enter');
  await expect(frame.getByRole('dialog')).toContainText('销售提报占比');
  await expect(frame.getByRole('dialog')).toContainText('上一财年发货占比');
  await expect(frame.getByRole('dialog')).toContainText('同一套系数用于26-12至27-2');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await expect(
    processed.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true }),
  ).toBeVisible();
  await beginAdjustment(frame);
  await view.getByLabel('汤圆 郑州 本月预估发货数量', { exact: true }).fill('700');
  await selectAdjustmentReason(frame, '核对发货');
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await beginAdjustment(frame);
  await frame.getByLabel('全国合计 整月预估发货', { exact: true }).fill('800');
  await saveAdjustment(frame);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await saveAdjustment(frame);
  await expect(frame.locator('.dc-adjustment-actions').getByRole('alert')).toContainText(
    '第二步发货数据已变化',
  );
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(adjustedShipment).toHaveText('800');
});

test('Tab5 uses one source final turnover day per base-SKU and persists manual supplements only for missing sources', async (t) => {
  const source = {
    target_month: '2026-12',
    belong_base: '郑州',
    material_code: 'A',
    inventory_version: '月初',
    final_target_inventory: 120,
    avg_daily_planned_demand: 10,
    final_target_turnover_days: 27,
    source_rows: 1,
    final_target_value_count: 1,
    daily_demand_value_count: 1,
    missing_target_rows: 0,
    missing_daily_rows: 0,
    turnover_days_value_count: 1,
    missing_turnover_days_rows: 0,
  };
  const { page, frame, calls } = await mpsPage(t, config, ({ queryId, parameters }) => {
    if (!queryId.startsWith('inventory-targets.')) return emptySource({ queryId });
    const rows = [
      source,
      { ...source, target_month: '2027-01', final_target_turnover_days: 30 },
      { ...source, target_month: '2027-02', final_target_turnover_days: 40 },
    ].filter(
      (row) =>
        row.target_month >= parameters.start_month && row.target_month <= parameters.end_month,
    );
    return {
      rows: queryId.endsWith('.count') ? [{ total: rows.length }] : rows,
      returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
      configVersion: 'turnover-days-source',
    };
  });
  await version(frame, '2026-12');
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,',
  );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,100,100\n2026-12,郑州,B,产品乙,汤圆,系列,组,100,100',
  );
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  const pending = view.getByRole('table', { name: '目标周转天数待补', exact: true });
  await expect(pending.locator('tbody tr')).toHaveCount(1);
  await expect(pending).toContainText('产品乙');
  await expect(view).toContainText('业务日期2026-12-15，安全天数来源月26-12');
  await expect(view).toContainText('采用版本 月初');
  if (process.env.MPS_TURNOVER_SCREENSHOT)
    await page.screenshot({ path: process.env.MPS_TURNOVER_SCREENSHOT, fullPage: true });
  const referenceRows = async (label) => {
    await workflowStep(frame, '产能评估与缺口');
    const capacity = frame.getByRole('region', { name: '产能评估与缺口', exact: true });
    const csv = await download(page, capacity, referenceDownload, '需求推导参考');
    const sheet = XLSX.read(csv, { type: 'string', raw: true }).Sheets.Sheet1;
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1 })[0];
    for (const column of [
      '评估月',
      '安全天数来源月',
      '安全天数来源版本',
      '依赖需求月',
      '下月有效需求',
      '推导状态',
      '需求依赖说明',
    ])
      assert.ok(headers.includes(column), `workflow reference header missing ${column}`);
    const rows = XLSX.utils
      .sheet_to_json(sheet, { defval: '' })
      .filter((row) => row['粒度'] === '需求推导产销存参考');
    assert.equal(rows.length, 6);
    for (const row of rows) {
      assert.equal(row['评估月'], row['月份']);
      assert.equal(row['安全天数来源月'], '2026-12');
      assert.equal(row['安全天数来源版本'], row['产品编码'] === 'A' ? '月初' : '纠偏');
      assert.equal(
        row['依赖需求月'],
        {
          '2026-12': '2027-01',
          '2027-01': '2027-02',
          '2027-02': '2027-03',
        }[row['月份']],
      );
      assert.equal(row['下月有效需求'], '');
      const zero = row['产品编码'] === 'B';
      assert.equal(row['推导状态'], zero ? '可计算' : '缺推导依赖');
      assert.equal(
        row['需求依赖说明'],
        zero
          ? label === 'zero'
            ? '有效安全天数为0，无需下月需求'
            : '缺周转天数按0天计算，无需下月需求'
          : `${displayMonth(row['依赖需求月'])}有效需求`,
      );
      if (zero) assert.equal(row['目标库存'], '0');
    }
    if (process.env.MPS_REFERENCE_EVIDENCE_DIR)
      await writeFile(
        `${process.env.MPS_REFERENCE_EVIDENCE_DIR}/workflow-reference-${label}.csv`,
        csv,
      );
    await workflowStep(frame, '约束与配置');
    await beginAdjustment(frame);
  };
  await referenceRows('missing');
  const field = view.getByLabel('郑州 B 补充目标周转天数', { exact: true });
  await expect(field).toHaveValue('');
  const targetsAcrossMonths = async () => {
    const month = view.getByLabel('目标明细月份', { exact: true });
    const rows = [];
    for (const period of ['2026-12', '2027-01', '2027-02']) {
      await month.selectOption(period);
      rows.push(...(await workflowExportRowsForTarget(page, view)));
    }
    await month.selectOption('2026-12');
    return rows;
  };
  let rows = await targetsAcrossMonths();
  const businessRows = rows.filter((row) => row['产品编码'] === 'A');
  assert.deepEqual(
    businessRows.map((row) => row['月份']),
    ['2026-12', '2027-01', '2027-02'],
  );
  assert.ok(
    businessRows.every(
      (row) =>
        row['周转天数来源月'] === '2026-12' &&
        row['周转天数来源版本'] === '月初' &&
        row['有效周转天数'] === '27' &&
        row['天数来源'] === '源最终目标周转天数' &&
        row['目标期末库存'] === '' &&
        row['核对事项'].includes('下月'),
    ),
  );
  assert.ok(
    rows
      .filter((row) => row['产品编码'] === 'B')
      .every((row) => row['有效周转天数'] === '0' && row['目标期末库存'] === '0'),
  );
  const sourceRows = await workflowExportRowsForTarget(page, view, '目标源记录');
  assert.equal(sourceRows.length, 1);
  assert.equal(sourceRows[0]['源最终目标周转天数'], '27');
  assert.equal(sourceRows[0]['是否采用周转天数'], '是');
  const targetReads = calls.filter((call) => call.queryId === 'inventory-targets.detail');
  assert.ok(targetReads.length > 0);
  assert.ok(
    targetReads.every(
      (call) =>
        call.parameters.start_month === '2026-12' && call.parameters.end_month === '2026-12',
    ),
  );
  await field.fill('25');
  await field.press('Tab');
  const untouched = await page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((draft) => draft.id === state.selected).constraints?.turnoverDays;
  });
  assert.equal(untouched?.length ?? 0, 0);
  await field.press('Escape');
  await frame
    .getByRole('alertdialog', { name: '取消本次调整', exact: true })
    .getByRole('button', { name: '放弃调整', exact: true })
    .click();
  await expectNumber(field, '');
  await commitNumber(field, '25');
  await expect
    .poll(async () => {
      const saved = await page.evaluate(() => window.readView().localDrafts);
      return saved.drafts.find((draft) => draft.id === saved.selected).constraints
        ?.turnoverDays?.[0]?.days;
    })
    .toBe(25);
  await saveAdjustment(frame);
  await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  await expect(field).toHaveValue('25');
  rows = await targetsAcrossMonths();
  assert.ok(
    rows
      .filter((row) => row['产品编码'] === 'B')
      .every((row) => row['有效周转天数'] === '25' && row['天数来源'] === '人工补充目标周转天数'),
  );
  await commitNumber(field, '0');
  rows = await workflowExportRowsForTarget(page, view);
  assert.equal(rows.find((row) => row['产品编码'] === 'B')['目标期末库存'], '0');
  await referenceRows('zero');
  await commitNumber(field, '');
  await expect(pending).toContainText('缺输入');
});

test('evaluation explains cancellation when a saved input changes during a held source read', async (t) => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  const { page, frame } = await mpsPage(t, config, async (query) => {
    if (query.queryId === 'unit-weights.atomic') await held;
    return emptySource(query);
  });
  await upload(
    frame,
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,',
  );
  await workflowStep(frame, '产能评估与缺口');
  const capacity = frame.getByRole('region', { name: '产能评估与缺口', exact: true });
  await capacity.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(capacity.getByRole('button', { name: '评估中…', exact: true })).toBeDisabled();
  await workflowStep(frame, '约束与配置');
  await beginAdjustment(frame);
  const days = frame.getByLabel('郑州 A 补充目标周转天数', { exact: true });
  await commitNumber(days, '12');
  await expect
    .poll(async () => {
      const state = await page.evaluate(() => window.readView().localDrafts);
      return state.drafts.find((row) => row.id === state.selected).constraints?.turnoverDays?.[0]
        ?.days;
    })
    .toBe(12);
  await workflowStep(frame, '产能评估与缺口');
  await expect(capacity.getByRole('alert')).toContainText('本轮评估已取消。请重新评估');
  await expect(capacity.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
  release();
  await expect(capacity.getByRole('alert')).toContainText('本轮评估已取消');
  await expect(capacity.getByRole('button', { name: '导出求解结果', exact: true })).toHaveCount(0);
  await expect(
    capacity.getByRole('button', { name: '下载需求推导参考', exact: true }),
  ).toBeEnabled();
});

test(
  'processed demand totals retain known 15 and one pending item, follow filters and download the same scope',
  { timeout: 120000 },
  async (t) => {
    const { page, frame } = await workflowPage(t);
    await version(frame, '2026-12');
    await upload(
      frame,
      '选择产品关系CSV或Excel',
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,甲类,系列,组,,\n郑州,B,产品乙,乙类,系列,组,,\n华东,C,产品丙,丙类,系列,组,,',
    );
    await upload(
      frame,
      '选择计划提报CSV',
      '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,甲类,系列,组,10,10\n2026-12,郑州,B,产品乙,乙类,系列,组,,\n2026-12,华东,C,产品丙,丙类,系列,组,5,5',
    );
    await upload(
      frame,
      '设置上一财年发货夹具',
      '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2025-12,郑州,A,产品甲,甲类,系列,组,10\n2025-12,华东,C,产品丙,丙类,系列,组,5',
    );
    await upload(
      frame,
      '选择模型预测CSV',
      '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2026-12,郑州,A,产品甲,甲类,系列,组,10\n2026-12,华东,C,产品丙,丙类,系列,组,5',
    );
    await workflowStep(frame, '需求加工与收敛');
    const view = frame.getByRole('region', { name: '需求加工与收敛', exact: true });
    await seedLeafQuantities(
      frame,
      [
        { base: '郑州', code: 'A', category: '甲类', quantity: 10 },
        { base: '华东', code: 'C', category: '丙类', quantity: 5 },
      ].map((row) => ({ ...row, group: '组', month: '2026-12', systemValue: null })),
    );
    await workflowStep(frame, '需求加工与收敛');
    const detail = view.getByRole('table', { name: '加工后的需求明细', exact: true });
    const total = detail.locator('tbody tr').first();
    const reportTotal = await columnCell(detail, total, '26-12 计划提报');
    const demandTotal = await columnCell(detail, total, '26-12 最终预测（可调整）');
    const systemTotal = await columnCell(detail, total, '26-12 需求');
    const thirdMonthTotal = await columnCell(detail, total, '27-2 最终预测（可调整）');

    await expect(total.getByRole('rowheader')).toHaveText('全国合计');
    for (const cell of [reportTotal, demandTotal]) {
      await expect(cell).toContainText('15');
      await expect(cell).toContainText('已知小计 · 1项待补');
    }
    await expect(systemTotal.locator('.wf-demand-reference')).toHaveText('模型预测15');
    const summaryTable = view.getByRole('table', { name: '大类需求总表', exact: true });
    const missingForecast = summaryTable.getByRole('row').filter({ hasText: '乙类' });
    await expect(await columnCell(summaryTable, missingForecast, '26-12 模型预测')).toHaveText('0');
    await expect(thirdMonthTotal).toContainText('待补');
    const [reportBounds, systemBounds, demandBounds] = await Promise.all(
      [reportTotal, systemTotal, demandTotal].map((cell) =>
        cell.evaluate((element) => {
          const source = element.querySelector('.wf-source-value');
          const range = document.createRange();
          range.selectNodeContents(source.firstChild);
          return {
            value: range.getBoundingClientRect(),
            note: source.querySelector('small')?.getBoundingClientRect(),
            column: element.getBoundingClientRect(),
          };
        }),
      ),
    );
    for (const { value, note, column } of [reportBounds, systemBounds, demandBounds]) {
      assert.ok(
        Math.abs(value.top - reportBounds.value.top) < 1,
        'primary amounts share a baseline',
      );
      assert.ok(Math.abs(column.right - value.right - 6) < 1, 'primary amounts align right');
      if (note) {
        assert.ok(note.top >= value.bottom - 1);
        assert.ok(note.left >= column.left);
        assert.ok(note.right <= column.right);
      }
    }

    if (process.env.MPS07_EVIDENCE_DIR) {
      await total.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.MPS07_EVIDENCE_DIR}/known-total.png` });
      await page.evaluate(() => {
        document.getElementById('root').style.width = '1120px';
      });
      await page.screenshot({ path: `${process.env.MPS07_EVIDENCE_DIR}/known-total-narrow.png` });
      await page.evaluate(() => {
        document.getElementById('root').style.width = '1720px';
      });
    }
    await expect(view.getByRole('region', { name: '加工需求缺项报告', exact: true })).toHaveCount(
      0,
    );
    await view.getByLabel('基地筛选').selectOption('华东');
    await expect(total.getByRole('rowheader')).toHaveText('当前范围合计');
    await expect(reportTotal).toHaveText('5');
    await expect(demandTotal).toHaveText('5');
    await expect(
      (await columnCell(detail, total, '26-12 需求')).locator('.wf-demand-reference'),
    ).toHaveText('模型预测5');
    const csv = await download(page, view, '下载当前范围需求');
    const exported = XLSX.utils.sheet_to_json(
      XLSX.read(csv, { type: 'string', raw: true }).Sheets.Sheet1,
    );
    const summary = exported.find(
      (row) => row['粒度'] === '当前范围合计' && row['月份'] === '2026-12',
    );
    assert.equal(summary['有效需求已知小计'], '5');
    assert.equal(summary['有效需求待补数'], '0');
    assert.ok(exported.filter((row) => row['产品编码']).every((row) => row['产品编码'] === 'C'));
    if (process.env.MPS07_EVIDENCE_DIR)
      await writeFile(`${process.env.MPS07_EVIDENCE_DIR}/current-scope.csv`, csv);
    await adjustLeaf(
      frame,
      { base: '华东', code: 'C', category: '丙类', group: '组', month: '2026-12' },
      7,
      '当前筛选内复核调整',
    );
    await expect(demandTotal).toHaveText('7');
    await expect(
      (await columnCell(detail, total, '26-12 需求')).locator('.wf-demand-reference'),
    ).toHaveText('模型预测5');
    await view.getByLabel('基地筛选').selectOption('');
    await view.getByLabel('搜索当前步骤').fill('B');
    await expect(reportTotal).toHaveText('待补');
    await expect(demandTotal).toHaveText('待补');
    await expect(demandTotal).not.toContainText('0');
    if (process.env.MPS07_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.MPS07_EVIDENCE_DIR}/all-missing.png` });
    }
  },
);

test('historical evaluations stay selected while new evaluations default to next January on December 20 and 21', async (t) => {
  const { page, frame } = await mpsPage(t, config, emptySource, {
    time: '2026-04-15T12:00:00+08:00',
  });
  await version(frame, '2026-04');
  const selected = await frame.getByLabel('评估版本选择').inputValue();
  for (const day of [20, 21]) {
    await page.clock.setFixedTime(new Date(`2026-12-${day}T12:00:00+08:00`));
    await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
    const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
    await expect(dialog.getByLabel('评估月份', { exact: true })).toHaveValue('2027-01');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(frame.getByLabel('评估版本选择')).toHaveValue(selected);
  }
});

test('第七步看板与离线 HTML 共用月份、基地、大类和搜索范围，问题清单置底', async (t) => {
  const { page, frame, capacity, calls } = await preparedPlan(t);
  await workflowStep(frame, '产销存报告');
  const button = frame.getByRole('button', { name: '下载报告', exact: true });
  await expect(button).toBeDisabled();
  await workflowStep(frame, '产能评估与缺口');
  await capacity.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(capacity.getByRole('button', { name: '导出求解结果', exact: true })).toBeEnabled();
  await workflowStep(frame, '产销存报告');
  const board = frame.locator('.mps-board');
  await expect(board.locator('.board-month strong')).toHaveText(['100', '200', '300']);
  await expect(frame.locator('.wf-page > section:last-of-type')).toHaveAttribute(
    'aria-label',
    '问题分类与补充清单',
  );
  const ratio = board.getByRole('row', { name: /目标期末库存占比/ });
  await expect(ratio.getByRole('cell')).toHaveCount(3);
  await expect(board.locator('details.wf-attainment summary')).toBeVisible();
  const proof = process.env.MPS_DASHBOARD_PROOF;
  await page.setViewportSize({ width: 1550, height: 2200 });
  for (const width of [1480, 680]) {
    await page.locator('#root').evaluate((root, w) => {
      root.style.width = w + 'px';
    }, width);
    await expect
      .poll(() => board.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      .toBe(true);
    if (proof) await board.screenshot({ path: proof + '/board-' + width + '.png' });
  }
  const count = calls.length;
  await frame.getByLabel('月份筛选', { exact: true }).selectOption('2027-01');
  await frame.getByLabel('基地筛选', { exact: true }).selectOption('郑州');
  const totals = board.getByRole('table', { name: '基地隧道利用率' });
  await expect(totals.locator('tbody td')).toHaveText(['郑州', '2.8', '100.0%', '-0.3', '2.5']);
  await frame.getByLabel('大类筛选', { exact: true }).selectOption('汤圆');
  await expect(board.locator('.board-month strong')).toHaveText(['200']);
  await expect(ratio.getByRole('cell')).toHaveCount(1);
  await expect(totals).toHaveCount(0);
  await expect(board.getByRole('table', { name: '大类产能结余' }).locator('tbody td')).toHaveText([
    '郑州 · 汤圆',
    '0',
    '待补',
    '待补',
    '待补',
    '待补',
    '2.8',
  ]);
  await board.locator('.board-dist').first().locator('summary').first().press('Enter');
  await expect(board.getByRole('table', { name: '郑州按大类拆分' })).toContainText('汤圆');
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  assert.match(file.suggestedFilename(), /\.html$/);
  if (proof) await file.saveAs(proof + '/offline.html');
  const offline = await page
    .context()
    .browser()
    .newPage({ offline: true, javaScriptEnabled: false });
  const requests = [];
  offline.on('request', (request) => requests.push(request.url()));
  await offline.setContent(await readFile(await file.path(), 'utf8'));
  await expect(offline.locator('script,iframe,link,img')).toHaveCount(0);
  assert.equal(await offline.locator('.mps-board').textContent(), await board.textContent());
  await expect(offline.locator('article').first().locator('li')).toHaveCount(2);
  await expect(offline.getByRole('heading', { name: '外供需求明细' })).toHaveCount(0);
  await expect(offline.locator('article').last()).toContainText('问题分类与补充清单');
  await expect(offline.locator('body')).not.toContainText('2027-02');
  await offline.locator('.board-dist').last().locator('summary').first().click();
  await expect(offline.getByRole('table', { name: '汤圆按基地拆分' })).toBeVisible();
  assert.deepEqual(requests, []);
  await offline.close();
  const search = frame.getByLabel('搜索当前步骤', { exact: true });
  await search.fill('A');
  await expect(board.locator('.board-month strong')).toHaveText(['120']);
  await expect(board.getByRole('region', { name: '产能与缺口' })).toContainText('共享产能');
  await search.fill('无此商品');
  await expect(button).toBeDisabled();
  assert.equal(calls.length, count);
});
