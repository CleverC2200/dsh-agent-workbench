import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { authorPage } from './helpers/author-page.mjs';
import {
  waitForProductImport,
  mpsPageWithExactProductPeriod as mpsPage,
} from './helpers/mps-page.mjs';
import { readFile } from 'node:fs/promises';
import { workflowExportRows } from './helpers/mps-workflow-export.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const emptySource = ({ queryId }) => ({
  rows: queryId.endsWith('.count') ? [{ total: 0 }] : [],
  returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
  rejectedColumns: [],
  configVersion: 'navigation-fixture',
});

const selectStep = (frame, title) =>
  frame.locator('.ap-page-tab').filter({ hasText: title }).click();

async function navigationPage(t, connected = false, width = 1200) {
  const source = connected ? await mpsPage(t, config, emptySource) : null;
  const page = source?.page ?? (await authorPage(t, { time: '2026-12-03T12:00:00+08:00' }));
  if (!connected) await page.evaluate((width) => window.openAuthor('mps', width), width);
  const frame = page.frameLocator('iframe');
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列甲,物料组甲,,\n郑州,B,产品乙,水饺,系列乙,物料组乙,,',
    ),
  });
  await waitForProductImport(page, 2);
  const month = await frame.getByLabel('评估月份选择').inputValue();
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: '提报.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n${month},郑州,A,产品甲,汤圆,系列甲,物料组甲,100,100\n${month},郑州,B,产品乙,水饺,系列乙,物料组乙,200,200`,
    ),
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.readView()?.localDrafts;
        return state?.drafts.find((draft) => draft.id === state.selected)?.inputs.report?.rows
          .length;
      }),
    )
    .toBe(2);
  return { page, frame, calls: source?.calls, month };
}

test('窄屏加工表切步返回恢复横向位置，新版本从起点浏览', async (t) => {
  const { frame } = await navigationPage(t, false, 720);
  await selectStep(frame, '需求加工与收敛');
  const area = frame.getByRole('region', { name: '加工后的需求横向滚动区', exact: true });
  await expect(area.getByRole('columnheader')).toHaveText([
    '全国 / 基地 / 大类 / 物料组 / SKU',
    '产品大类',
    '物料组编码',
    '物料组名称',
    '物料编码',
    'SAP品名',
    '26-11 销售月度预算（元）',
    '26-11 销售月度预算达成率',
    '26-11 实际发货合计',
    '26-12 计划提报',
    ...['26-12', '27-1', '27-2'].flatMap((period) => [
      `${period} 需求`,
      `${period} 人工导入`,
      `${period} 预测偏差`,
      `${period} 最终预测（可调整）`,
    ]),
    '27-3 库存参考（可调整）',
  ]);
  const total = area.getByRole('row').filter({ hasText: '全国合计' });
  await expect(total.locator('td:not(.mps-product-field)').first()).not.toContainText('系统预估');
  await expect(total.locator('td:not(.mps-product-field)').nth(3)).toHaveText('300');
  const base = area.getByRole('row').filter({ hasText: '基地 · 郑州' });
  await expect(base.locator('td:not(.mps-product-field)').first()).not.toContainText('系统预估');
  await expect(base.locator('td:not(.mps-product-field)').nth(3)).toHaveText('300');
  assert.deepEqual(
    await area
      .locator('thead th:nth-child(9), tbody tr td:nth-child(9)')
      .evaluateAll((cells) => [...new Set(cells.map((cell) => getComputedStyle(cell).textAlign))]),
    ['end'],
  );
  const shipmentColumn = await area
    .getByRole('columnheader', { name: '26-11 实际发货合计', exact: true })
    .boundingBox();
  assert.ok(shipmentColumn.width >= 100 && shipmentColumn.width < 115);
  const national = area.getByRole('button', { name: '全国', exact: true });
  await national.click();
  await area.getByRole('button', { name: '全国 大类 · 汤圆', exact: true }).click();
  await expect(
    area.getByRole('button', { name: '全国 物料组 · 物料组甲', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expect(area.locator('tbody tr th').filter({ hasText: 'SKU · A 产品甲' })).toHaveCount(1);
  const left = await area.evaluate((element) => {
    element.scrollLeft = 200;
    return element.scrollLeft;
  });
  assert.ok(left > 0);
  await selectStep(frame, '约束与配置');
  await selectStep(frame, '需求加工与收敛');
  await expect.poll(() => area.evaluate((element) => element.scrollLeft)).toBe(left);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本' });
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect.poll(() => area.evaluate((element) => element.scrollLeft)).toBe(0);
});

test('同版本返回步骤保留独立筛选、层级展开和滚动位置', async (t) => {
  const { frame } = await navigationPage(t);
  await selectStep(frame, '需求加工与收敛');
  const search = frame.getByLabel('搜索当前步骤', { exact: true });
  const base = frame.getByRole('button', { name: '基地 · 郑州', exact: true });
  await base.press('Enter');
  await expect(base).toHaveAttribute('aria-expanded', 'true');
  await search.fill('产品甲');
  const disclosure = frame.getByText('来源诊断与缺项清单', { exact: true });
  await disclosure.click();
  const scroll = await frame.locator('.ap-board-body').evaluate((element) => {
    element.scrollTop = 280;
    return element.scrollTop;
  });
  assert.ok(scroll > 0);
  await selectStep(frame, '产能评估与缺口');
  await expect(search).toHaveValue('');
  await search.fill('产品乙');
  await selectStep(frame, '需求确认');
  await selectStep(frame, '需求加工与收敛');
  await expect(search).toHaveValue('产品甲');
  await expect(base).toHaveAttribute('aria-expanded', 'true');
  await expect(disclosure.locator('..')).toHaveAttribute('open', '');
  await expect
    .poll(() => frame.locator('.ap-board-body').evaluate((element) => element.scrollTop))
    .toBe(scroll);
  await selectStep(frame, '产能评估与缺口');
  await expect(search).toHaveValue('产品乙');
});

test('返回同一计算实例不追加查询，上游输入更新后读取新结果且新版本不继承筛选', async (t) => {
  const { page, frame, calls, month } = await navigationPage(t, true);
  await selectStep(frame, '需求加工与收敛');
  const search = frame.getByLabel('搜索当前步骤', { exact: true });
  await search.fill('产品甲');
  const initial = await workflowExportRows(frame);
  assert.equal(Number(initial.find((row) => row['产品编码'] === 'A')['提报数量']), 100);
  const workflow = await frame.locator('.wf-page').elementHandle();
  const before = calls.length;
  await selectStep(frame, '需求确认');
  assert.equal(await workflow.evaluate((element) => element.isConnected), true);
  await selectStep(frame, '需求加工与收敛');
  await expect(search).toHaveValue('产品甲');
  assert.equal(calls.length, before);
  await selectStep(frame, '需求确认');
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: '更新提报.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n${month},郑州,A,产品甲,汤圆,系列甲,物料组甲,350,350`,
    ),
  });
  await selectStep(frame, '需求加工与收敛');
  await expect(search).toHaveValue('产品甲');
  const updated = await workflowExportRows(frame);
  assert.equal(Number(updated.find((row) => row['产品编码'] === 'A')['提报数量']), 350);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本' });
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(search).toHaveValue('');
  assert.equal(await frame.locator('.ap-board-body').evaluate((element) => element.scrollTop), 0);
  assert.equal(await page.evaluate(() => window.peerDraft), '历史草稿，请保留。');
});

for (const width of [1200, 720, 480]) {
  test(`评估宽度 ${width} 内七步同时可见且可操作`, async (t) => {
    const { frame } = await navigationPage(t, false, width);
    const navigation = frame.getByRole('navigation', { name: '月主计划评估步骤' });
    await expect(navigation.getByRole('combobox')).toHaveCount(0);
    const steps = navigation.getByRole('button');
    await expect(steps).toHaveCount(7);
    const tops = await steps.evaluateAll((elements) =>
      elements.map((element) => Math.round(element.getBoundingClientRect().top)),
    );
    assert.equal(new Set(tops).size, 1, 'seven steps stay on one row');
    for (const step of await steps.all()) {
      await expect(step).toBeVisible();
      const inside = await step.evaluate((element) => {
        const item = element.getBoundingClientRect();
        const nav = element.closest('nav').getBoundingClientRect();
        return (
          item.left >= nav.left &&
          item.right <= nav.right &&
          item.top >= nav.top &&
          item.bottom <= nav.bottom
        );
      });
      assert.equal(inside, true);
      await step.click();
      await expect(step).toHaveAttribute('aria-current', 'step');
    }
  });
}

test('销售提报和模型预测切换取数口径后矩阵与本地明细一致，缺老大类映射不借用大类', async (t) => {
  const { page, frame, month } = await navigationPage(t);
  const report = frame.getByRole('region', { name: '销售提报', exact: true });
  const summary = report.locator('tfoot td');
  await expect(summary).toHaveText(['300', '', '', '', '', '300']);
  await expect(report.getByRole('row', { name: /#N\/A/ }).locator('td')).toHaveText([
    '300',
    '',
    '',
    '',
    '',
    '300',
  ]);
  await frame.getByLabel('选择计划提报CSV', { exact: true }).setInputFiles({
    name: '纠偏.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n${month},郑州,A,产品甲,汤圆,系列甲,物料组甲,100,450\n${month},郑州,B,产品乙,水饺,系列乙,物料组乙,200,0`,
    ),
  });
  await report.getByLabel('提报口径').selectOption('adjust');
  await expect(summary).toHaveText(['450', '', '', '', '', '450']);
  await frame.getByLabel('选择模型预测CSV', { exact: true }).setInputFiles({
    name: '预测.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      `月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n${month},郑州,A,产品甲,汤圆,系列甲,物料组甲,80\n${month},郑州,B,产品乙,水饺,系列乙,物料组乙,120`,
    ),
  });
  const forecast = frame.getByRole('region', { name: '模型预测', exact: true });
  await expect(forecast.locator('tfoot td')).toHaveText(['200', '', '', '', '', '200']);
  assert.deepEqual(await page.evaluate(() => window.corePrompts), []);
});

test('同月切换评估版本恢复各自的口径和件数，窄卡只在表内横滚', async (t) => {
  const { page, frame, month } = await navigationPage(t, false, 720);
  const report = frame.getByRole('region', { name: '销售提报', exact: true });
  const version = frame.getByLabel('评估版本选择', { exact: true });
  const original = await version.inputValue();
  await report.getByLabel('提报口径').selectOption('adjust');
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByLabel('参考版本', { exact: true }).selectOption(original);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(version).not.toHaveValue(original);
  const second = await version.inputValue();
  const bases = ['郑州', '西南', '华东', '华南', '遂平'];
  const upload = async (label, header, lines) =>
    frame.getByLabel(label, { exact: true }).setInputFiles({
      name: '矩阵.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from([header, ...lines].join('\n')),
    });
  await upload(
    '选择产品关系CSV或Excel',
    '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称',
    bases.map((base) => base + ',A,产品甲,汤圆,系列甲,物料组甲,,'),
  );
  await upload(
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量',
    bases.map(
      (base, i) => month + ',' + base + ',A,产品甲,汤圆,系列甲,物料组甲,' + (1234567 + i) + ',0',
    ),
  );
  await report.getByLabel('提报口径').selectOption('monthly');
  const total = report.locator('tfoot td').last();
  await expect(total).toHaveText('6172845');
  const scroll = report.locator('.dc-matrix');
  const geometry = await scroll.evaluate((node) => {
    const first = node.querySelector('tbody th');
    const left = first.getBoundingClientRect().left;
    node.scrollLeft = node.scrollWidth;
    return {
      offset: node.scrollLeft,
      delta: first.getBoundingClientRect().left - left,
      overflow: node.closest('section').scrollWidth - node.closest('section').clientWidth,
    };
  });
  assert(geometry.offset > 0);
  assert(Math.abs(geometry.delta) < 1);
  assert(geometry.overflow <= 1);
  if (process.env.MPS_MATRIX_PROOF)
    await report.screenshot({ path: process.env.MPS_MATRIX_PROOF + '/scrolled.png' });
  await version.selectOption(original);
  await expect(report.getByLabel('提报口径')).toHaveValue('adjust');
  await expect(total).toHaveText('300');
  await version.selectOption(second);
  await expect(report.getByLabel('提报口径')).toHaveValue('monthly');
  await expect(total).toHaveText('6172845');
  assert.deepEqual(await page.evaluate(() => window.corePrompts), []);
});
