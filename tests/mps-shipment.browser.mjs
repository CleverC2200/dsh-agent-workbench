import { mpsDownloadText } from './helpers/mps-download.mjs';
import { expandShipmentBase } from './helpers/mps-shipment.mjs';
import { beginAdjustment, saveAdjustment } from './helpers/mps-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  mpsPageWithExactProductPeriod as mpsPage,
  openMpsProductDetails,
} from './helpers/mps-page.mjs';
import { authorPage } from './helpers/author-page.mjs';
import { checkMpsReportHeading } from './helpers/mps-report-heading.mjs';

const columns =
  '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库,近30天日均发货';
async function shipment(t, month = '2026-10', width = 1200) {
  const page = await authorPage(t);
  await page.clock.setFixedTime(new Date(`${month}-15T12:00:00+08:00`));
  await page.evaluate((width) => window.openAuthor('mps', width), width);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  const previous = new Date(month + '-01T00:00:00Z');
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  await frame.getByLabel('数据截止日').fill(previous.toISOString().slice(0, 7) + '-22');
  return { page, frame, table: frame.getByRole('table', { name: '本月预估发货明细' }) };
}
async function upload(frame, rows, valid = true) {
  const page = frame.locator('body').page();
  if (valid && !(await frame.locator('#agent-sql-config').count())) {
    const draft = await page
      .waitForFunction(() => {
        const state = window.readView()?.localDrafts;
        return state?.drafts.find((row) => row.id === state.selected);
      })
      .then((snapshot) => snapshot.jsonValue());
    const products = new Map(
      (draft.inputs.products?.rows ?? []).map((row) => [
        JSON.stringify([row['基地'], row['产品编码']]),
        row,
      ]),
    );
    for (const row of rows) {
      const [, base, code, name, category, series, group] = row.split(',');
      if (!['西南', '郑州', '遂平', '华东', '华南'].includes(base)) continue;
      products.set(JSON.stringify([base, code]), {
        基地: base,
        产品编码: code,
        产品名称: name,
        大类: category,
        系列: series,
        物料组: group,
      });
    }
    const columns = [
      '基地',
      '产品编码',
      '产品名称',
      '大类',
      '系列',
      '物料组',
      '物料组名称',
      '老品编码',
      '老品名称',
    ];
    await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
    await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
      name: '本例产品范围.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          columns.join(','),
          ...[...products.values()].map((row) =>
            columns.map((column) => row[column] ?? '').join(','),
          ),
        ].join('\n'),
      ),
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const state = window.readView()?.localDrafts;
          return state?.drafts
            .find((row) => row.id === state.selected)
            ?.inputs.products?.rows.map((row) => JSON.stringify([row['基地'], row['产品编码']]));
        }),
      )
      .toEqual([...products.keys()]);
    await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  }
  await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
    name: '发货核对.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      columns +
        '\n' +
        rows.map((row) => (row.split(',').length === 14 ? row + ',' : row)).join('\n'),
    ),
  });
  if (valid)
    await expect(frame.locator('[popover][aria-label="页面说明"]')).toContainText(
      '本地CSV：发货核对.csv',
    );
}

test('MPS shipment totals corrected SKU forecasts and explains the SKU calculation separately', async (t) => {
  const { page, frame, table } = await shipment(t);
  const head = frame.locator('.sp-card > .dc-card-head');
  for (const [group, uploadLabel, template, filename, header] of [
    ['发货输入', '上传发货输入', '发货输入模板', '发货输入-模板.csv', columns],
    [
      '人工预测',
      '导入人工预测',
      '人工预测模板',
      '发货人工预测-2026-09-模板.csv',
      '月份,基地,产品编码,人工预测',
    ],
  ]) {
    const actions = head.getByRole('group', { name: group, exact: true });
    await expect(actions.getByRole('button', { name: uploadLabel, exact: true })).toBeVisible();
    const help = actions.locator('[popover]');
    await expect(help).toBeHidden();
    await actions
      .getByRole('button', { name: group === '发货输入' ? template : '示例模板', exact: true })
      .click();
    await expect(help).toBeVisible();
    const pending = page.waitForEvent('download');
    await help.getByRole('button', { name: '下载模板', exact: true }).click();
    const result = await pending;
    assert.equal(result.suggestedFilename(), filename);
    assert.equal((await mpsDownloadText(await result.path())).trim().split(/\r?\n/)[0], header);
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
  }
  await expect(frame.locator('.sp-card > .dc-card-foot')).toHaveCount(0);
  await upload(frame, [
    '2026-09,郑州,A,产品A,汤圆,系列,组,220,10,10,10,100,200,80',
    '2026-09,郑州,B,产品B,汤圆,系列,组,110,0,0,0,10,20,8',
  ]);
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-09-22');
  const help = frame.locator('[popover][aria-label="本月预估发货口径"]');
  await expect(help).toBeHidden();
  await frame.getByRole('button', { name: '口径说明', exact: true }).click();
  await expect(help).toBeVisible();
  await expect(help).toContainText('26-9调拨计划取日度计划明细截至统计日最近有效值');
  await frame.getByRole('heading', { name: '本月预估发货', level: 3, exact: true }).click();
  await expect(help).toBeHidden();
  await expect(
    table.getByRole('button', { name: '全国合计 整月预估发货 计算过程', exact: true }),
  ).toHaveText('450');
  await expectShipment(table, '全国合计 本月预测量', '450');
  await expectShipment(table, '郑州 本月预测量', '450');
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 A 整月预估发货', '300');
  await expectShipment(table, '郑州 B 整月预估发货', '150');
  await table.getByRole('button', { name: '郑州 A 本月预测量 计算过程', exact: true }).click();
  const formula = frame.getByRole('dialog', { name: /计算过程/ });
  await expect(formula).toContainText('(240 ÷ (22 + 2)) × 1 × max(0, 30 − 22 − 2) + 240');
  await expect(formula).toContainText('300');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await table.getByRole('button', { name: '全国合计 本月预测量 计算过程', exact: true }).click();
  await expect(formula).toContainText('逐基地、逐SKU修正后预测量求和 = 450 件');
});

async function edit(table, label, value) {
  const input = table.getByLabel(label, { exact: true });
  const frame = table.page().frameLocator('iframe');
  await beginAdjustment(frame);
  await input.fill(String(value));
  await saveAdjustment(frame);
}
async function exported(page, frame, name = '下载发货与结存', sheet) {
  const button = frame.getByRole('button', { name, exact: true });
  await expect(button).toBeEnabled();
  const waiting = page.waitForEvent('download');
  await button.press('Enter');
  return mpsDownloadText(await (await waiting).path(), sheet);
}
test('MPS shipment summarizes available values and marks missing SKUs without filling unknown inputs with zero', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, [
    '2026-09,郑州,A,完整产品,汤圆,系列,组,220,10,10,10,100,200,80',
    '2026-09,郑州,B,缺项产品,汤圆,系列,组,110,,10,10,,20,8',
    '2026-09,华东,C,全缺产品,汤圆,系列,组,,,,,,,',
    '2026-09,西南,Z,真实零,汤圆,系列,组,0,0,0,0,0,0,0,0',
  ]);
  for (const [field, value] of [
    ['本月已发货', '330'],
    ['已备', '10'],
    ['未备', '20'],
    ['近三日日均发货', '20'],
    ['月初 1 号库存', '100'],
    ['本月生产入库', '220'],
    ['预计月末结存', '待定'],
  ])
    await expect(
      table.getByRole('button', { name: `郑州 ${field} 计算过程`, exact: true }),
    ).toHaveText(value);
  await expectShipment(table, '郑州 整月预估发货', '300');
  await expectShipment(table, '全国合计 整月预估发货', '300');
  await expectShipment(table, '华东 整月预估发货', '');
  await expectShipment(table, '西南 整月预估发货', '0');
  await expect(table.getByRole('row').filter({ hasText: '郑州' })).not.toContainText('部分汇总');
  await table.getByRole('button', { name: '郑州 本月预测量 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText('已汇总1/2个单品');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await table.getByRole('button', { name: '郑州 预计月末结存 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText(
    '0个可计算单品结存求和 = 待定',
  );
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await expandShipmentBase(frame, '郑州');
  await expect(table.locator('.sp-warning, .sp-coverage')).toHaveCount(0);
  await frame.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(frame.getByRole('table', { name: '发货与库存异常报告' })).toContainText(
    '月初 1 号库存',
  );
  await expect(table.getByRole('button', { name: '郑州 B 已备 计算过程', exact: true })).toHaveText(
    '待定',
  );
  await expectShipment(table, '郑州 B 整月预估发货', '');
  const csv = await exported(page, frame);
  assert.match(csv, /缺失输入/);
  assert.match(csv, /已备、月初 1 号库存/);
});
test('MPS narrow shipment jumps from the anomaly report to the matching base and SKU', async (t) => {
  const { page, frame, table } = await shipment(t, '2026-10', 640);
  await upload(frame, [
    '2026-09,郑州,A,完整产品,汤圆,系列,组,220,10,10,10,100,200,80',
    '2026-09,郑州,B,缺项产品,汤圆,系列,组,110,,10,10,,20,8',
  ]);
  const navigation = frame.getByRole('navigation', { name: '月主计划评估步骤' });
  await expect(navigation.getByRole('button')).toHaveCount(7);
  await navigation.getByRole('button', { name: /需求加工与收敛/ }).click();
  await expect(frame.locator('[aria-current="step"]')).toContainText('需求加工与收敛');
  await navigation.getByRole('button', { name: /本月预估发货/ }).click();
  await expect(frame.locator('[aria-current="step"]')).toContainText('本月预估发货');
  if (process.env.MPS_SHIPMENT_SCREENSHOT) {
    await frame.locator('.ap-board-body').evaluate((body) => {
      body.scrollTop = 0;
    });
    await page
      .locator('iframe')
      .screenshot({ path: process.env.MPS_SHIPMENT_SCREENSHOT, animations: 'disabled' });
  }
  await frame.getByRole('button', { name: /查看异常 · .* 个基地 SKU/ }).click();
  const issues = frame.getByRole('table', { name: '发货与库存异常报告' });
  await issues.getByRole('button', { name: '定位 郑州 B', exact: true }).first().click();
  await expect(frame.getByLabel('搜索发货单品')).toHaveValue('B');
  const sku = table.locator('tr[data-shipment-base="郑州"][data-shipment-sku="B"]');
  await expect(sku).toBeFocused();
  await expect(sku.getByRole('rowheader')).toContainText('缺项产品');
  const left = await sku.getByRole('rowheader').evaluate((header) => {
    const region = header.closest('.sp-scroll');
    region.scrollLeft = 0;
    const before = header.getBoundingClientRect().left;
    region.scrollLeft = 260;
    return { moved: region.scrollLeft, shift: header.getBoundingClientRect().left - before };
  });
  assert.ok(left.moved > 0);
  assert.ok(Math.abs(left.shift) < 1);
});
test('MPS shipment applies SKU, base and national adjustments to current effective values with exact totals, residuals and signed export evidence', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, [
    '2026-09,郑州,A,=1+1,汤圆,系列,组,220,10,10,10,100,200,80',
    '2026-09,郑州,B,产品B,汤圆,系列,组,110,0,0,0,10,20,8',
    '2026-09,华东,C,产品C,汤圆,系列,组,110,0,0,0,10,20,8',
    '2026-09,濮阳,D,不计入全国,汤圆,系列,组,999,0,0,1,0,0,0',
  ]);
  await expandShipmentBase(frame, '郑州');
  await edit(table, '郑州 A 整月预估发货', 301);
  await expectShipment(table, '郑州 B 整月预估发货', '150');
  await edit(table, '郑州 整月预估发货', 100);
  await expectShipment(table, '郑州 A 整月预估发货', '67');
  await expectShipment(table, '郑州 B 整月预估发货', '33');
  await edit(table, '郑州 B 整月预估发货', 34);
  await expectShipment(table, '郑州 A 整月预估发货', '67');
  await edit(table, '全国合计 整月预估发货', 101);
  await expectShipment(table, '郑州 整月预估发货', '41');
  await expectShipment(table, '华东 整月预估发货', '60');
  await expectShipment(table, '郑州 A 整月预估发货', '27');
  await expectShipment(table, '郑州 B 整月预估发货', '14');
  await edit(table, '郑州 剩余天数入库', 11);
  await expect(
    table.getByRole('button', { name: '郑州 A 剩余天数入库 计算过程', exact: true }),
  ).toHaveText('10');
  await expect(
    table.getByRole('button', { name: '郑州 B 剩余天数入库 计算过程', exact: true }),
  ).toHaveText('1');
  await edit(table, '郑州 A 整月预估发货', -3);
  await edit(table, '华东 整月预估发货', 1000);
  await expect(
    table.getByRole('button', { name: '华东 预计月末结存 计算过程', exact: true }),
  ).toHaveText('待定');
  await table.getByRole('button', { name: '郑州 B 整月预估发货 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText('全国合计覆盖101件');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const csv = await exported(page, frame);
  assert.match(csv, /截止日/);
  assert.match(csv, /2026-09-22/);
  assert.match(csv, /=1\+1/);
  assert.match(csv, /,-3,/);
  assert.match(csv, /原始预计月末结存/);
  assert.match(csv, /调入计划、调出计划/);
  assert.doesNotMatch(csv, /不计入全国/);
  await beginAdjustment(frame);
  await frame.getByRole('button', { name: '重置', exact: true }).click();
  await saveAdjustment(frame);
  await expectShipment(table, '全国合计 整月预估发货', '600');
});

test('MPS shipment keeps positive equal-weight residuals nonnegative and allocates signed targets exactly', async (t) => {
  const { frame, table } = await shipment(t);
  await upload(
    frame,
    ['A', 'B', 'C', 'D'].map(
      (code) => `2026-09,郑州,${code},产品${code},汤圆,系列,组,22,0,0,1,0,0,1`,
    ),
  );
  await expectShipment(table, '郑州 整月预估发货', '120');
  await expandShipmentBase(frame, '郑州');
  for (const code of ['A', 'B', 'C', 'D'])
    await expectShipment(table, `郑州 ${code} 整月预估发货`, '30');
  await edit(table, '郑州 整月预估发货', 2);
  const amounts = async () =>
    Promise.all(
      ['A', 'B', 'C', 'D'].map((code) =>
        table
          .getByRole('button', { name: `郑州 ${code} 整月预估发货 计算过程`, exact: true })
          .textContent(),
      ),
    );
  await expect.poll(amounts).toEqual(['1', '1', '0', '0']);
  await edit(table, '郑州 剩余天数入库', 2);
  for (const [index, code] of ['A', 'B', 'C', 'D'].entries())
    await expect(
      table.getByRole('button', { name: `郑州 ${code} 剩余天数入库 计算过程`, exact: true }),
    ).toHaveText(index < 2 ? '1' : '0');
  await beginAdjustment(frame);
  await frame.getByRole('button', { name: '重置', exact: true }).click();
  await saveAdjustment(frame);
  await edit(table, '郑州 整月预估发货', -2);
  await expect.poll(amounts).toEqual(['-1', '-1', '0', '0']);
  await expectShipment(table, '全国合计 整月预估发货', '-2');
});

test('MPS shipment distinguishes missing input from zero, uses the recent30 fallback and keeps orders beyond month end without fabricated data', async (t) => {
  const { frame, table } = await shipment(t);
  await upload(frame, [
    '2026-09,西南,Z,零输入,汤圆,系列,组,0,0,0,0,0,0,0,0',
    '2026-09,郑州,F,回退日均,汤圆,系列,组,220,10,10,0,0,0,0,10',
    '2026-09,郑州,U,无可用日均,汤圆,系列,组,0,1,1,0,0,0,0',
    '2026-09,郑州,M,缺已备,汤圆,系列,组,220,,0,1,0,0,0',
    '2026-09,郑州,L,订单覆盖月底,汤圆,系列,组,22,100,0,1,0,0,0',
  ]);
  await expectShipment(table, '郑州 整月预估发货', '422');
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 F 整月预估发货', '300');
  await expectShipment(table, '郑州 U 整月预估发货', '');
  await expectShipment(table, '郑州 M 整月预估发货', '');
  await expectShipment(table, '郑州 L 整月预估发货', '122');
  await expectShipment(table, '西南 整月预估发货', '0');
  await edit(table, '西南 整月预估发货', 1);
  await expect(frame.getByRole('alert')).toContainText('非零目标的分摊口径待确认');
  await expect(table.getByLabel('西南 整月预估发货', { exact: true })).toHaveValue('1');
  await table.getByLabel('西南 整月预估发货', { exact: true }).press('Escape');
  await frame
    .getByRole('alertdialog', { name: '取消本次调整', exact: true })
    .getByRole('button', { name: '放弃调整', exact: true })
    .click();
  await expectShipment(table, '西南 整月预估发货', '0');
  await edit(table, '西南 剩余天数入库', 1);
  await expect(frame.getByRole('alert')).toContainText('非零目标的分摊口径待确认');
  await table.getByLabel('西南 剩余天数入库', { exact: true }).press('Escape');
  await frame
    .getByRole('alertdialog', { name: '取消本次调整', exact: true })
    .getByRole('button', { name: '放弃调整', exact: true })
    .click();
  await edit(table, '郑州 剩余天数入库', -1);
  await expect(frame.getByRole('alert')).toContainText('不能小于0');
  await table.getByLabel('郑州 剩余天数入库', { exact: true }).press('Escape');
  await frame
    .getByRole('alertdialog', { name: '取消本次调整', exact: true })
    .getByRole('button', { name: '放弃调整', exact: true })
    .click();
  await table
    .getByRole('button', { name: '郑州 F 已备未备预估发运天数 计算过程', exact: true })
    .click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText(
    '近三天日均不大于0，使用近30天日均：10',
  );
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await upload(frame, ['2026-09,郑州,BAD,无效替换,汤圆,系列,组,NaN,0,0,1,0,0,0'], false);
  await expect(frame.getByRole('alert')).toContainText('未替换原输入');
  await expectShipment(table, '郑州 F 整月预估发货', '300');
  await frame.getByLabel('选择发货输入CSV', { exact: true }).setInputFiles({
    name: 'over.csv',
    mimeType: 'text/csv',
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(frame.getByRole('alert')).toContainText('超过5 MiB');
  await upload(
    frame,
    Array.from(
      { length: 10001 },
      (_, index) => `2026-09,郑州,P${index},产品,汤圆,系列,组,0,0,0,1,0,0,0`,
    ),
    false,
  );
  await expect(frame.getByRole('alert')).toContainText('超过10000条');
  await expectShipment(table, '郑州 F 整月预估发货', '300');
});

test('MPS shipment calendars cross the year and leap February while shared evaluation versions keep inputs isolated', async (t) => {
  const { frame, table } = await shipment(t, '2024-03');
  await expect(frame.getByRole('region', { name: '发货本地核对' })).toContainText('暂无数据');
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2024-02-22');
  await expect(frame.getByRole('region', { name: '发货本地核对' })).toContainText(
    '本月共计天数 29 天',
  );
  await upload(frame, ['2024-02,郑州,A,二月,汤圆,系列,组,220,0,0,0,0,0,0']);
  await expectShipment(table, '郑州 整月预估发货', '290');
  await edit(table, '郑州 整月预估发货', 291);
  await frame.locator('body').page().clock.setFixedTime(new Date('2027-01-15T12:00:00+08:00'));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await creation.getByLabel('评估月份', { exact: true }).fill('2027-01');
  await creation.getByLabel('参考版本', { exact: true }).selectOption('local-2');
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.getByLabel('数据截止日').fill('2026-12-22');
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-12-22');
  await expect(frame.getByRole('region', { name: '发货本地核对' })).toContainText(
    '本月共计天数 31 天',
  );
  await expectShipment(table, '郑州 整月预估发货', '');
  await upload(frame, ['2026-12,郑州,B,十二月,汤圆,系列,组,220,0,0,0,0,0,0']);
  await expectShipment(table, '郑州 整月预估发货', '310');
  await frame.getByLabel('评估月份选择', { exact: true }).selectOption('2024-03');
  await frame.getByLabel('评估版本选择', { exact: true }).selectOption('local-2');
  await expectShipment(table, '郑州 整月预估发货', '291');
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect(frame.locator('.ap-app')).toHaveAttribute('data-step', 'process');
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expectShipment(table, '郑州 整月预估发货', '291');
});

const sourceConfig = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
function shipmentFacts(query) {
  if (query.queryId === 'facts.shipment-latest')
    return {
      rows: [{ latest_date: '2026-09-22' }],
      returnedColumns: ['latest_date'],
      configVersion: 'ship-v2',
    };
  const count = query.queryId === 'facts.shipment.count';
  const stock = query.queryId === 'facts.shipment';
  const rows = count
    ? [{ total: 1 }]
    : stock
      ? [
          {
            belong_base: '郑州',
            material_code: 'A',
            material_name: '产品A',
            series: '系列',
            product_item: '汤圆',
            month_order_qty: null,
            shipped: 220,
            prepped: 10,
            unprepped: 10,
            daily3: 10,
            average: 12.5,
            open: 100,
            inbound: 200,
            source_days: Number(query.parameters.cutoff.slice(8)),
            duplicate_days: 0,
            transfer_date: query.parameters.cutoff,
            transfer_rows: 1,
            transfer_in_plan_v1: 0,
            transfer_in_plan_adj: null,
            transfer_out_plan_v1: 0,
            transfer_out_plan_adj: null,
          },
        ]
      : query.queryId.endsWith('.count')
        ? [{ total: 0 }]
        : [];
  return {
    rows,
    returnedColumns: sourceConfig.queries[query.queryId].columns,
    configVersion: 'ship-v2',
    totalRowCount: stock ? 1 : 0,
    offset: query.parameters.offset ?? 0,
    hasMorePages: false,
  };
}
async function businessShipment(t, execute = shipmentFacts, pool = ['A']) {
  const products = pool.map((code) => ({
    ...Object.fromEntries(
      sourceConfig.queries['products.detail'].columns.map((key) => [key, null]),
    ),
    target_base: '郑州',
    material_code: code,
    material_name: `产品${code}`,
    responsible_item: '汤圆',
    series: '系列',
    product_item: '汤圆',
    source_rows: 1,
  }));
  const result = await mpsPage(
    t,
    sourceConfig,
    async (query) => {
      const response = await execute(query);
      if (query.queryId === 'products.count' && response.rows[0].total === 0)
        response.rows = [{ total: products.length }];
      if (query.queryId === 'products.detail')
        response.rows = (response.rows.length ? response.rows : products).map((row) => ({
          ...row,
          stat_period: query.parameters.month,
          target_base: row.target_base ?? '郑州',
        }));
      if (query.queryId === 'facts.shipment')
        response.rows = response.rows.map((row) => ({ raw_average: row.average, ...row }));
      return response;
    },
    { time: '2026-09-30T12:00:00+08:00' },
  );
  const { frame } = result;
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toHaveValue('2026-10');
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-09-22');
  return { ...result, table: frame.getByRole('table', { name: '本月预估发货明细' }) };
}

test('第二步按上月BI日期分段应用大类系数，保留数量保底与人工覆盖', async (t) => {
  const history = 'facts.shipment-history';
  const prefix = 'agents_scm_cust_deliv_daily_di.';
  let rejectHistory = false;
  const { page, frame, table, calls } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === history && query.parameters.start.startsWith('2026-08')) {
      if (rejectHistory) throw Error('BI unavailable');
      const isElapsed = query.parameters.start === '2026-08-01';
      const rows = [
        {
          belong_base: '郑州',
          material_code: 'A',
          act_dl_qty_total: isElapsed ? 210 : 200,
        },
        {
          belong_base: '郑州',
          material_code: 'C',
          act_dl_qty_total: isElapsed ? 0 : 500,
        },
      ];
      result.rows = rows.map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, value]) => [prefix + key, value])),
      );
      result.totalRowCount = rows.length;
    }
    if (query.queryId === 'facts.shipment.count') result.rows[0].total = 3;
    if (query.queryId === 'facts.shipment') {
      result.rows.push(
        {
          ...result.rows[0],
          material_code: 'B',
          material_name: '产品B',
          month_order_qty: null,
          shipped: 1,
          prepped: 10,
          unprepped: 0,
          daily3: 0,
          average: 0,
        },
        { ...result.rows[0], material_code: 'C', material_name: '产品C' },
      );
      result.totalRowCount = 3;
    }
    return result;
  });
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品关系.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n' +
        '郑州,A,产品A,汤圆,系列,汤圆组,OLD_A,老品\n郑州,B,产品B,汤圆,系列,汤圆组,,\n郑州,C,产品C,水饺,系列,水饺组,,',
    ),
  });
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expectShipment(table, '郑州 整月预估发货', '671');
  const periods = calls
    .filter((query) => query.queryId === history && query.parameters.start.startsWith('2026-08'))
    .map(({ parameters: { start, end } }) => [start, end])
    .sort();
  assert.deepEqual(periods, [
    ['2026-08-01', '2026-08-21'],
    ['2026-08-22', '2026-08-31'],
  ]);
  const title = frame.getByText('大类发运系数', { exact: true });
  await title.click();
  const factors = frame.getByRole('table', { name: '大类发运系数' });
  const coefficient = frame.locator('details').filter({ has: title });
  const help = coefficient.getByRole('button', { name: '口径说明', exact: true });
  const period = frame.getByText(/未过区间 2026-08-22 至 2026-08-31（10 天）/);
  await checkMpsReportHeading(page, {
    report: coefficient,
    title,
    controls: [help],
    table: factors,
  });
  await expect(period).toBeHidden();
  await help.click();
  await expect(period).toBeVisible();
  await help.press('Escape');
  await expect(period).toBeHidden();
  await expect(factors.getByRole('row').filter({ hasText: '汤圆' }).getByRole('cell')).toHaveText([
    '210',
    '200',
    '2',
    '未过区间日均 ÷ 已过区间日均',
  ]);
  await expect(factors.getByRole('row').filter({ hasText: '水饺' }).getByRole('cell')).toHaveText([
    '0',
    '500',
    '1',
    '上月已过区间日均不大于 0',
  ]);
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 A 整月预估发货', '360');
  await expectShipment(table, '郑州 B 已备未备预估发运天数', '0');
  await expectShipment(table, '郑州 B 整月预估发货', '11');
  await expectShipment(table, '郑州 C 整月预估发货', '300');
  await table.getByRole('button', { name: '郑州 A 本月预测量 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog')).toContainText(
    '预测日均 10 × 发运系数 2 × 预测剩余天数 6 + 已发已备未备 240，四舍五入为 360 件',
  );
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await edit(table, '郑州 A 整月预估发货', 650);
  await expectShipment(table, '全国合计 本月预测量', '671');
  await expectShipment(table, '全国合计 整月预估发货', '961');
  await expectShipment(table, '郑州 整月预估发货', '961');
  const csv = await exported(page, frame);
  assert.match(csv, /应用系数前预测量,实际应用发运系数,发运系数说明/);
  assert.match(csv, /,360,,,650,/);
  assert.match(csv, /,11,1,已发已备未备合计,/);
  rejectHistory = true;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await frame.getByText('大类发运系数', { exact: true }).click();
  await expect(factors.getByRole('row').filter({ hasText: '汤圆' })).toContainText(
    '上月 BI 发运量读取失败',
  );
  await expectShipment(table, '郑州 整月预估发货', '961');
  await expandShipmentBase(frame, '郑州');
  await table.getByRole('button', { name: '郑州 A 本月预测量 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog')).toContainText(
    '预测日均 10 × 发运系数 1 × 预测剩余天数 6 + 已发已备未备 240，四舍五入为 300 件',
  );
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const priorReads = calls.filter(
    (query) => query.queryId === history && query.parameters.start.startsWith('2026-08'),
  ).length;
  await frame.getByLabel('数据截止日').fill('2026-09-30');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expectShipment(table, '郑州 整月预估发货', '491');
  await frame.getByText('大类发运系数', { exact: true }).click();
  await expect(factors.getByRole('row').filter({ hasText: '汤圆' })).toContainText(
    '统计月已到月底',
  );
  assert.equal(
    calls.filter(
      (query) => query.queryId === history && query.parameters.start.startsWith('2026-08'),
    ).length,
    priorReads,
  );
});

test('MPS shipment finishes the current sync after moving to processing', async (t) => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  let started = false;
  const { frame, table } = await businessShipment(t, async (query) => {
    if (query.queryId === 'facts.shipment') {
      started = true;
      await pending;
    }
    return shipmentFacts(query);
  });
  await expect.poll(() => started).toBe(true);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  release();
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect(
    table.getByRole('button', { name: '郑州 预计月末结存 计算过程', exact: true }),
  ).toHaveText('76');
});

test('MPS shipment loads every warehouse input from the stock table and derives forecast and remaining inbound', async (t) => {
  const { page, frame, table, calls } = await businessShipment(t);
  for (const [name, value] of [
    ['本月已发货', '220'],
    ['已备', '10'],
    ['未备', '10'],
    ['近三日日均发货', '10'],
    ['近 30 天日均发货', '12.5'],
    ['月初 1 号库存', '100'],
    ['本月生产入库', '200'],
  ])
    await expect(
      table.getByRole('button', { name: `郑州 ${name} 计算过程`, exact: true }),
    ).toHaveText(value);
  await expectShipment(table, '郑州 整月预估发货', '300');
  await expectShipment(table, '郑州 剩余天数入库', '76');
  await expect(
    table.getByRole('button', { name: '郑州 预计月末结存 计算过程', exact: true }),
  ).toHaveText('76');
  const queries = calls.filter((call) => call.queryId === 'facts.shipment');
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].parameters, {
    month: '2026-09-01',
    cutoff: '2026-09-22',
    recent_start: '2026-09-20',
    page_size: 5000,
    offset: 0,
  });
  await expandShipmentBase(frame, '郑州');
  await table.getByRole('button', { name: '郑州 A 剩余天数入库 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText('200 ÷ 21 × 8');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const csv = await exported(page, frame);
  assert.match(csv, /100,0,0,200,0,220,10,10,10,12.5/);
  assert.match(csv, /近 30 天日均发货/);
  assert.match(csv, /12.5/);
  assert.match(csv, /ai_db.agents_scm_stock_detail_d/);
  if (process.env.MPS_SHIPMENT_SCREENSHOT)
    await page.screenshot({ path: process.env.MPS_SHIPMENT_SCREENSHOT, fullPage: true });
});

test('零三天及本月发货时用近30天日均估算，零日均取订单合计，缺失仍待定', async (t) => {
  let average = 5;
  const { page, frame, table } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'facts.shipment')
      Object.assign(result.rows[0], { shipped: 0, prepped: 10, unprepped: 10, daily3: 0, average });
    return result;
  });
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 A 已备未备预估发运天数', '4');
  await expectShipment(table, '郑州 A 整月预估发货', '23');
  await table
    .getByRole('button', { name: '郑州 A 已备未备预估发运天数 计算过程', exact: true })
    .click();
  await expect(frame.getByRole('dialog')).toContainText('使用近30天日均：5');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const csv = await exported(page, frame);
  assert.match(csv, /发运速度来源/);
  assert.match(csv, /近30天日均/);
  for (average of [0, null]) {
    await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
    await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
    await expandShipmentBase(frame, '郑州');
    await expectShipment(table, '郑州 A 整月预估发货', average === 0 ? '20' : '');
    await expectShipment(table, '郑州 A 已备未备预估发运天数', average === 0 ? '0' : '');
  }
});
test('V5发货回退、真实零、确认缺天与日期冲突在页面和下载保持一致', async (t) => {
  const cases = [
    { material_code: 'NEG', shipped: 100, prepped: 10, unprepped: 10, daily3: -3, average: 5 },
    { material_code: 'HOLD', shipped: 46, prepped: 0, unprepped: 24, daily3: 0, average: 0 },
    { material_code: 'ZERO', shipped: 0, prepped: 0, unprepped: 0, daily3: 0, average: 39 },
    { material_code: 'GAP', source_days: 20 },
    { material_code: 'DUP', duplicate_days: 1 },
    { material_code: 'MISSING', prepped: null },
  ];
  const { page, frame, table } = await businessShipment(
    t,
    (query) => {
      const result = shipmentFacts(query);
      if (query.queryId === 'facts.shipment')
        result.rows = cases.map((row) => ({ ...result.rows[0], ...row }));
      if (query.queryId === 'facts.shipment.count') result.rows[0].total = cases.length;
      return result;
    },
    cases.map((row) => row.material_code),
  );
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expandShipmentBase(frame, '郑州');
  for (const [code, forecast] of [
    ['NEG', '138'],
    ['HOLD', '70'],
    ['ZERO', '0'],
    ['GAP', '300'],
    ['DUP', ''],
    ['MISSING', ''],
  ])
    await expectShipment(table, `郑州 ${code} 整月预估发货`, forecast);
  const { read, utils } = await import('xlsx-republish');
  const records = utils.sheet_to_json(
    read(await exported(page, frame), { type: 'string', raw: true }).Sheets.Sheet1,
    { defval: '' },
  );
  const byCode = new Map(records.map((row) => [row['产品编码'], row]));
  assert.equal(byCode.get('ZERO')['本月预测量'], '0');
  assert.equal(byCode.get('HOLD')['本月预测量'], '70');
  assert.equal(byCode.get('GAP')['预估待补原因'], '');
  assert.equal(byCode.get('GAP')['发货来源日期异常'], '');
  assert.match(byCode.get('DUP')['预估待补原因'], /重复1条/);
  assert.match(byCode.get('MISSING')['预估待补原因'], /已备/);
  assert.equal(byCode.get('NEG')['发运速度来源'], '近30天日均');
  await frame.locator('summary').filter({ hasText: '发货与库存异常报告' }).click();
  const issues = utils
    .sheet_to_json(
      read(await exported(page, frame, '下载发货与库存异常'), { type: 'string', raw: true }).Sheets
        .Sheet1,
      { defval: '' },
    )
    .filter((row) => row['异常类别'] === '发货输入待补');
  assert.equal(issues.length, 2);
  for (const issue of issues) {
    assert.equal(issue['评估月份'], '2026-10');
    assert.equal(issue['统计基月'], '2026-09');
    assert.equal(issue['截止日'], '2026-09-22');
    assert.equal(issue['基地'], '郑州');
  }
  assert.equal(
    issues.find((row) => row['产品编码'] === 'MISSING')['原因'],
    '缺失或无效发货依据：已备',
  );
});

test('MPS cutoff average keeps four source decimal places in summaries, SKU details, formula and download', async (t) => {
  const { page, frame, table } = await businessShipment(
    t,
    (query) => {
      const result = shipmentFacts(query);
      if (query.queryId === 'facts.shipment') {
        result.rows = [12.3456, 0.1, 0.2].map((average, index) => ({
          ...result.rows[0],
          material_code: ['A', 'B', 'C'][index],
          average,
        }));
        result.totalRowCount = 3;
      }
      if (query.queryId === 'facts.shipment.count') result.rows[0].total = 3;
      return result;
    },
    ['A', 'B', 'C'],
  );
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    table.getByRole('button', { name: '全国合计 近 30 天日均发货 计算过程', exact: true }),
  ).toHaveText('12.6456');
  await expect(
    table.getByRole('button', { name: '郑州 近 30 天日均发货 计算过程', exact: true }),
  ).toHaveText('12.6456');
  await expandShipmentBase(frame, '郑州');
  const average = table.getByRole('button', {
    name: '郑州 A 近 30 天日均发货 计算过程',
    exact: true,
  });
  await expect(average).toHaveText('12.3456');
  await average.click();
  const formula = frame.getByRole('dialog', { name: /计算过程/ });
  await expect(formula).toContainText('12.3456件/天');
  await expect(formula.getByRole('button', { name: /^关闭(?:弹窗)?$/ })).toHaveCount(1);
  await expect(formula.locator('.dc-dialog-footer')).toHaveCount(0);
  await formula.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  assert.match(await exported(page, frame), /12\.3456/);
});

test('MPS cutoff snapshots keep zero and missing averages distinct and do not invent first-day inbound pace', async (t) => {
  const { page, frame, table } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'facts.shipment') {
      result.rows[0].average = query.parameters.cutoff === '2026-09-22' ? null : 0;
      result.rows[0].inbound = query.parameters.cutoff === '2026-09-22' ? null : 210;
    }
    return result;
  });
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 A 近 30 天日均发货', '');
  await expectShipment(table, '郑州 A 本月生产入库', '');
  await expectShipment(table, '郑州 A 剩余天数入库', '');
  const missingCsv = await exported(page, frame);
  for (const field of ['近 30 天日均发货', '本月生产入库', '剩余天数入库'])
    assert.match(missingCsv, new RegExp(field));
  await frame.getByLabel('数据截止日').fill('2026-09-01');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 A 近 30 天日均发货', '0');
  await expectShipment(table, '郑州 A 本月生产入库', '210');
  await expectShipment(table, '郑州 A 剩余天数入库', '0');
  await table.getByRole('button', { name: '郑州 A 剩余天数入库 计算过程', exact: true }).click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText('截止日日号减1为0');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const csv = await exported(page, frame);
  assert.doesNotMatch(csv, /截止日日号减1为0/);
  assert.doesNotMatch(csv, /Infinity|NaN/);
  await page.clock.setFixedTime(new Date('2026-10-22T12:00:00+08:00'));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill('2026-11');
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.getByLabel('数据截止日').fill('2026-10-22');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expectShipment(table, '郑州 本月生产入库', '210');
  await expectShipment(table, '郑州 剩余天数入库', '90');
});

test('MPS actual shipment failure withdraws prior business output and switches explicitly between preserved CSV and current business rows', async (t) => {
  let denied = false;
  const { frame, table } = await businessShipment(
    t,
    (query) => {
      if (denied && query.queryId === 'facts.shipment') throw Error('AGENT_ACCESS_DENIED');
      return shipmentFacts(query);
    },
    ['A', 'CSV'],
  );
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('220');
  denied = true;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    frame.getByRole('region', { name: '发货本地核对' }).getByRole('alert'),
  ).toContainText('暂无数据权限');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('待定');
  await upload(frame, ['2026-09,郑州,CSV,本地产品,汤圆,系列,组,22,0,0,1,0,0,0']);
  denied = false;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('220');
  await expect(frame.getByLabel('发货数据来源', { exact: true })).toHaveValue('business');
  await frame.getByLabel('发货数据来源', { exact: true }).selectOption('local-file');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('22');
  await expect(frame.getByRole('region', { name: '发货本地核对' })).toContainText(
    '本地CSV：发货核对.csv',
  );
  await frame.getByLabel('发货数据来源', { exact: true }).selectOption('business');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('220');
  denied = true;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    frame.getByRole('region', { name: '发货本地核对' }).getByRole('alert'),
  ).toContainText('暂无数据权限');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('待定');
  await frame.getByLabel('发货数据来源', { exact: true }).selectOption('local-file');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('22');
});
test('MPS stock inputs preserve paging, zero, NULL and incomplete source status', async (t) => {
  const { frame, table, calls } = await businessShipment(
    t,
    (query) => {
      if (query.queryId === 'facts.shipment.count')
        return { ...shipmentFacts(query), rows: [{ total: 202 }] };
      if (query.queryId !== 'facts.shipment') return shipmentFacts(query);
      const records = Array.from({ length: 202 }, (_, i) => ({
        belong_base: i === 201 ? null : '郑州',
        material_code: String(i).padStart(5, '0'),
        material_name: '真实产品' + i,
        series: '系列',
        product_item: '汤圆',
        month_order_qty: null,
        shipped: i === 200 ? null : 0,
        prepped: 0,
        unprepped: 0,
        daily3: i === 200 ? null : 0,
        average: i === 200 ? null : 0,
        open: 0,
        inbound: 0,
        source_days: 22,
        duplicate_days: 0,
        transfer_date: '2026-09-22',
        transfer_rows: 1,
        transfer_in_plan_v1: 0,
        transfer_in_plan_adj: null,
        transfer_out_plan_v1: 0,
        transfer_out_plan_adj: null,
      }));
      return {
        ...shipmentFacts(query),
        rows: records.slice(
          query.parameters.offset,
          query.parameters.offset + query.parameters.page_size,
        ),
        totalRowCount: records.length,
        offset: query.parameters.offset,
        hasMorePages: query.parameters.offset + query.parameters.page_size < records.length,
      };
    },
    Array.from({ length: 201 }, (_, index) => String(index).padStart(5, '0')),
  );
  const region = frame.getByRole('region', { name: '发货本地核对' });
  await region.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(region).toContainText('源数据1条缺基地或产品编码');
  await expect(region).toContainText('源数据1个单品的来源记录不完整');
  await expandShipmentBase(frame, '郑州');
  for (const [code, value] of [
    ['00000', '0'],
    ['00200', '待定'],
  ]) {
    await frame.getByLabel('搜索发货单品', { exact: true }).fill(code);
    await expect(
      table.getByRole('button', { name: `郑州 ${code} 本月已发货 计算过程`, exact: true }),
    ).toHaveText(value);
  }
  assert.deepEqual(
    calls.filter((q) => q.queryId === 'facts.shipment').map((q) => q.parameters.offset),
    [0],
  );
});
test('MPS cutoff changes invalidate a pending earlier read and incomplete pages never become current business data', async (t) => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let started = false;
  let incomplete = false;
  const { frame, table } = await businessShipment(t, async (query) => {
    if (
      query.queryId === 'facts.shipment' &&
      query.parameters.cutoff === '2026-09-22' &&
      query.parameters.month === '2026-09-01'
    ) {
      started = true;
      await pending;
    }
    const result = shipmentFacts(query);
    if (query.queryId === 'facts.shipment' && query.parameters.cutoff === '2026-09-25') {
      result.rows[0].shipped = 250;
      result.rows[0].average = 21;
      result.rows[0].inbound = 210;
      if (incomplete) result.rows = [];
    }
    return result;
  });
  await expect.poll(() => started).toBe(true);
  await frame.getByLabel('数据截止日').fill('2026-09-25');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('250');
  release();
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-09-25');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('250');
  await expectShipment(table, '郑州 近 30 天日均发货', '21');
  await expectShipment(table, '郑州 本月生产入库', '210');
  await expectShipment(table, '郑州 剩余天数入库', '44');
  incomplete = true;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    frame.getByRole('region', { name: '发货本地核对' }).getByRole('alert'),
  ).toContainText('分页与计数不一致');
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('待定');
});
test('MPS stock input missing product dimensions retain quantities without inventing a category', async (t) => {
  const { page, frame, table } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'products.detail')
      result.rows = [
        {
          ...Object.fromEntries(
            sourceConfig.queries['products.detail'].columns.map((key) => [key, null]),
          ),
          target_base: '郑州',
          material_code: 'A',
        },
      ];
    if (query.queryId === 'facts.shipment') {
      result.rows[0].material_name = null;
      result.rows[0].product_item = null;
    }
    return result;
  });
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await expect(
    table.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('220');
  await frame.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(frame.getByRole('region', { name: '发货本地核对' })).toContainText(
    '产品名称、系列或品项缺失或冲突',
  );
  await expandShipmentBase(frame, '郑州');
  await expect(table.locator('tbody tr[data-shipment-sku="A"]')).toContainText('产品名称未提供');
  const csv = await exported(page, frame);
  assert.doesNotMatch(csv, /汤圆/);
});

test('MPS shipment rounds displayed quantities while keeping decimal source values in exports', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, ['2026-09,郑州,A,产品A,汤圆,系列,组,12.5,0,0,1.5,100,200,80.375']);
  await expectShipment(table, '郑州 本月已发货', '13');
  await expandShipmentBase(frame, '郑州');
  await expect(
    table.getByRole('button', { name: '郑州 A 本月已发货 计算过程', exact: true }),
  ).toHaveText('13');
  await expect(
    table.getByRole('button', { name: '郑州 A 近三日日均发货 计算过程', exact: true }),
  ).toHaveText('2');
  const csv = await exported(page, frame);
  assert(csv.includes('12.5,0,0,1.5'));
  await expectShipment(table, '郑州 剩余天数入库', '80');
  assert(csv.includes('80.375'));
});

test('shipment requires an explicit save and expands all category SKUs without changing complete totals or export', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(
    frame,
    Array.from(
      { length: 53 },
      (_, index) => `2026-09,郑州,P${index},产品${index},汤圆,系列,组,220,10,10,10,100,200,80`,
    ),
  );
  const total = table.getByRole('button', { name: '全国合计 整月预估发货 计算过程', exact: true });
  await expect(total).toHaveText('15,900');
  await expandShipmentBase(frame, '郑州');
  await expect(
    table.getByRole('button', { name: /^郑州 P\d+ 整月预估发货 计算过程$/ }),
  ).toHaveCount(53);
  await expandShipmentBase(frame, '全国合计');
  await expect(
    table.getByRole('button', { name: /^全国合计 P\d+ 整月预估发货 计算过程$/ }),
  ).toHaveCount(53);
  const original = await exported(page, frame);
  await frame.getByLabel('搜索发货单品', { exact: true }).fill('P52');
  await expect(
    table.getByRole('button', { name: /^郑州 P\d+ 整月预估发货 计算过程$/ }),
  ).toHaveCount(1);
  await expect(
    table.getByRole('button', { name: /^全国合计 P\d+ 整月预估发货 计算过程$/ }),
  ).toHaveCount(1);
  await expect(total).toHaveText('15,900');
  const filteredCsv = await exported(page, frame);
  assert.equal(filteredCsv.trim().split(/\r?\n/).length, 2);
  assert.match(filteredCsv, /,P52,产品52,/);
  await frame.getByLabel('搜索发货单品', { exact: true }).fill('');
  assert.equal(await exported(page, frame), original);
  await frame.getByLabel('搜索发货单品', { exact: true }).fill('P52');
  const input = table.getByLabel('郑州 P52 整月预估发货', { exact: true });
  await beginAdjustment(frame);
  await input.fill('400');
  await input.press('Tab');
  await expect(table.getByLabel('全国合计 整月预估发货', { exact: true })).toHaveValue('16000');
  await expect(frame.getByRole('button', { name: '下载发货与结存', exact: true })).toBeDisabled();
  await expect(frame.getByRole('button', { name: '保存调整', exact: true })).toBeVisible();
  await input.press('Escape');
  await frame
    .getByRole('alertdialog', { name: '取消本次调整', exact: true })
    .getByRole('button', { name: '放弃调整', exact: true })
    .click();
  await expectShipment(table, '郑州 P52 整月预估发货', '300');
  await beginAdjustment(frame);
  await input.fill('400');
  await saveAdjustment(frame);
  await expect(total).toHaveText('16,000');
  await expect(frame.getByRole('status').filter({ hasText: '已保存到本地草稿' })).toContainText(
    '已保存到本地草稿',
  );
});

async function expectShipment(table, label, value) {
  const text =
    value === '' || value === '待定'
      ? '待定'
      : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }).format(Number(value));
  await expect(table.getByRole('button', { name: `${label} 计算过程`, exact: true })).toHaveText(
    text,
  );
}

test('shipment exposes national and base category, material group and SKU levels before the bases', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, [
    '2026-09,郑州,A,产品A,汤圆,系列,黑芝麻,220,10,10,10,100,200,80',
    '2026-09,华东,A,产品A,汤圆,系列,黑芝麻,110,0,0,0,10,20,8',
    '2026-09,郑州,B,产品B,水饺,系列,猪肉,110,0,0,0,10,20,8',
  ]);
  await expect(table.locator('tbody > tr').first()).toContainText('全国合计');
  await table.getByRole('button', { name: '展开 全国合计', exact: true }).click();
  await expectShipment(table, '全国合计 汤圆 本月预测量', '450');
  await expectShipment(table, '全国合计 汤圆 整月预估发货', '450');
  await table.getByRole('button', { name: '展开 全国合计 汤圆', exact: true }).click();
  await expectShipment(table, '全国合计 汤圆 黑芝麻 本月预测量', '450');
  await expectShipment(table, '全国合计 汤圆 黑芝麻 整月预估发货', '450');
  await expect(
    table.getByRole('button', { name: '收起 全国合计 汤圆 黑芝麻', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expectShipment(table, '全国合计 A 整月预估发货', '450');
  await expect(
    table.getByRole('button', { name: '全国合计 A 整月预估发货 计算过程', exact: true }),
  ).toHaveCount(1);
  await table.getByRole('button', { name: '展开 郑州', exact: true }).click();
  await expectShipment(table, '郑州 汤圆 整月预估发货', '300');
  await table.getByRole('button', { name: '展开 郑州 汤圆', exact: true }).click();
  await expect(
    table.getByRole('button', { name: '收起 郑州 汤圆 黑芝麻', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expectShipment(table, '郑州 A 整月预估发货', '300');
  const levels = await table
    .locator('tbody > tr')
    .evaluateAll((rows) => rows.slice(0, 5).map((row) => row.className));
  assert.deepEqual(levels, ['sp-total', 'sp-level-1', 'sp-level-1', 'sp-level-2', 'sp-sku']);
  const hierarchy = await exported(page, frame, '下载发货与结存', '发货汇总');
  assert.match(
    hierarchy,
    /全国合计,合计[\s\S]*全国合计,大类,水饺[\s\S]*全国合计,大类,汤圆[\s\S]*全国合计,物料组,汤圆[\s\S]*全国合计,SKU,汤圆/,
  );
  const search = frame.getByLabel('搜索发货单品', { exact: true });
  await table.getByRole('button', { name: '收起 郑州', exact: true }).click();
  await search.fill('A');
  await search.press('Enter');
  await expectShipment(table, '郑州 A 整月预估发货', '300');
  await expect(
    table.getByRole('button', { name: '郑州 B 整月预估发货 计算过程', exact: true }),
  ).toHaveCount(0);
  await search.fill('不存在');
  await expect(frame.getByText('主表中没有匹配的单品', { exact: true })).toBeVisible();
});

test('shipment hierarchy uses current product categories and material codes, retains conflicting in-pool quantities and excludes out-of-pool SKUs', async (t) => {
  const { page, frame, table } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'products.detail')
      result.rows = [
        {
          material_code: 'A',
          material_name: '产品A',
          responsible_item: '汤圆',
          series: '系列',
          product_item: 'G',
          product_item_name: '组',
          source_rows: 1,
        },
        {
          material_code: 'B',
          material_name: '产品B',
          responsible_item: '汤圆',
          series: '系列',
          product_item: 'G',
          product_item_name: '组',
          source_rows: 1,
        },
        {
          material_code: 'B',
          material_name: '产品B',
          responsible_item: '水饺',
          series: '系列',
          product_item: 'G2',
          product_item_name: '组2',
          source_rows: 1,
        },
      ];
    if (query.queryId === 'products.detail')
      result.rows = result.rows.map((row) => ({
        ...Object.fromEntries(
          sourceConfig.queries[query.queryId].columns.map((key) => [key, null]),
        ),
        ...row,
      }));
    if (query.queryId === 'products.detail' || query.queryId === 'facts.shipment')
      result.totalRowCount = 3;
    if (query.queryId === 'products.count' || query.queryId === 'facts.shipment.count')
      result.rows = [{ total: 3 }];
    if (query.queryId === 'facts.shipment')
      result.rows = ['A', 'B', 'C'].map((code) => ({
        ...result.rows[0],
        material_code: code,
        material_name: `产品${code}`,
      }));
    return result;
  });
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  const products = await openMpsProductDetails(frame);
  await products.getByRole('button', { name: '同步产品', exact: true }).click();
  await expect(products).toContainText('3 个产品');
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeEnabled();
  await table.getByRole('button', { name: '展开 全国合计', exact: true }).click();
  await expectShipment(table, '全国合计 汤圆 整月预估发货', '300');
  await expectShipment(table, '全国合计 大类未提供 整月预估发货', '300');
  await expectShipment(table, '全国合计 整月预估发货', '600');
  await table.getByRole('button', { name: '展开 全国合计 汤圆', exact: true }).click();
  await expectShipment(table, '全国合计 汤圆 G · 组 整月预估发货', '300');
  await expect(
    table.getByRole('button', { name: '收起 全国合计 汤圆 G · 组', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expectShipment(table, '全国合计 A 整月预估发货', '300');
  await table.getByRole('button', { name: '展开 全国合计 大类未提供', exact: true }).focus();
  await table.getByRole('button', { name: '展开 全国合计 大类未提供', exact: true }).press('Enter');
  await expectShipment(table, '全国合计 大类未提供 物料组未提供 整月预估发货', '300');
  await expect(table).not.toContainText('分类待补');
  await frame.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(frame.getByRole('table', { name: '发货与库存异常报告' })).toContainText(
    '物料组存在多个当前值',
  );
  await expect(table.locator('tr.sp-sku').filter({ hasText: '产品C' })).toHaveCount(0);
  const csv = await exported(page, frame);
  const { read, utils } = await import('xlsx-republish');
  const records = utils.sheet_to_json(read(csv, { type: 'string', raw: true }).Sheets.Sheet1);
  assert.equal(records.length, 2);
  assert.equal(
    records.reduce((sum, row) => sum + Number(row['整月预估发货']), 0),
    600,
  );
  assert.equal(records.find((row) => row['产品编码'] === 'A')['物料组'], 'G');
  assert.equal(records.find((row) => row['产品编码'] === 'A')['物料组名称'], '组');
  assert.match(
    records.find((row) => row['产品编码'] === 'B')['分类待补原因'],
    /物料组存在多个当前值/,
  );
  assert.match(csv, /郑州,A,产品A,汤圆,/);
  assert.match(csv, /郑州,B,产品B,,/);
  assert.doesNotMatch(csv, /郑州,C,产品C,,/);
});

test('shipment national SKU preserves base adjustment sources, aggregate days and leaf-only download across expanded hierarchy', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, [
    '2026-09,郑州,A,产品A,汤圆,系列,组,220,10,10,10,100,200,80',
    '2026-09,华东,A,产品A,汤圆,系列,组,110,10,10,10,10,20,8',
    '2026-09,郑州,B,缺项产品,汤圆,系列,组,110,,10,10,,20,8',
    '2026-09,濮阳,X,范围外产品,汤圆,系列,组,999,0,0,1,0,0,0',
  ]);
  await expectShipment(table, '全国合计 本月已发货', '440');
  await expandShipmentBase(frame, '郑州');
  await edit(table, '郑州 A 整月预估发货', 301);
  await table.getByRole('button', { name: '展开 全国合计', exact: true }).click();
  await table.getByRole('button', { name: '展开 全国合计 汤圆', exact: true }).click();
  await expect(
    table.getByRole('button', { name: '收起 全国合计 汤圆 组', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expectShipment(table, '全国合计 A 整月预估发货', '464');
  await expectShipment(table, '全国合计 A 已备未备预估发运天数', '2');
  await expectShipment(table, '全国合计 汤圆 组 整月预估发货', '464');
  await expectShipment(table, '全国合计 汤圆 本月已发货', '440');
  await expectShipment(table, '全国合计 汤圆 已备', '20');
  await expect(table).not.toContainText('部分汇总');
  await table
    .getByRole('button', { name: '全国合计 A 整月预估发货 计算过程', exact: true })
    .click();
  const formula = frame.getByRole('dialog', { name: /计算过程/ });
  await expect(formula).toContainText('下级有效值求和');
  await formula.getByText('下级求和与调整来源', { exact: true }).click();
  await expect(formula).toContainText('郑州 A：301');
  await expect(formula).toContainText('华东 A：163');
  await frame.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const csv = await exported(page, frame);
  const { read, utils } = await import('xlsx-republish');
  const records = utils.sheet_to_json(read(csv, { type: 'string', raw: true }).Sheets.Sheet1);
  assert.equal(records.length, 3);
  assert.equal(
    records.reduce((sum, row) => sum + Number(row['本月已发货']), 0),
    440,
  );
  assert.equal(
    records.reduce((sum, row) => sum + Number(row['整月预估发货'] || 0), 0),
    464,
  );
  assert.equal(
    records.filter((row) => !Object.hasOwn(row, '整月预估发货') || row['整月预估发货'] === '')
      .length,
    1,
  );
  assert(!csv.includes('范围外产品'));
  await table.getByRole('button', { name: '收起 全国合计', exact: true }).click();
  await expectShipment(table, '全国合计 整月预估发货', '464');
  assert.equal(await exported(page, frame), csv);
  await frame.getByLabel('搜索发货单品', { exact: true }).fill('A');
  await expectShipment(table, '全国合计 整月预估发货', '464');
  const filteredCsv = await exported(page, frame);
  const filteredRecords = utils.sheet_to_json(
    read(filteredCsv, { type: 'string', raw: true }).Sheets.Sheet1,
  );
  assert.equal(filteredRecords.length, 2);
  assert.ok(filteredRecords.every((row) => row['产品编码'] === 'A'));
  await frame.getByLabel('搜索发货单品', { exact: true }).fill('');
  assert.equal(await exported(page, frame), csv);
  if (process.env.MPS_SHIPMENT_SCREENSHOT) {
    await frame.getByLabel('搜索发货单品', { exact: true }).fill('');
    await table.getByRole('button', { name: '展开 全国合计', exact: true }).click();
    await page.screenshot({ path: process.env.MPS_SHIPMENT_SCREENSHOT, fullPage: true });
  }
});

test('日度调拨分别呈现最近有效日期，纠偏零优先，并用于月末结存', async (t) => {
  const { page, frame, table, calls } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'facts.shipment')
      Object.assign(result.rows[0], {
        transfer_in_date: '2026-09-22',
        transfer_in_qty: 0,
        transfer_in_adjusted: 1,
        transfer_out_date: '2026-09-21',
        transfer_out_qty: 5,
        transfer_out_adjusted: 0,
      });
    return result;
  });
  await expectShipment(table, '全国合计 调入计划', '0');
  await expectShipment(table, '全国合计 调出计划', '5');
  await expectShipment(table, '全国合计 预计月末结存', '71');
  await expandShipmentBase(frame, '郑州');
  await beginAdjustment(frame);
  await expect(table.getByLabel('郑州 A 调入计划', { exact: true })).toHaveCount(0);
  await expect(
    frame.getByRole('button', { name: '确认当前月份全部明细无调拨', exact: true }),
  ).toHaveCount(0);
  await frame.getByRole('button', { name: '取消', exact: true }).click();
  const saved = await page.evaluate(() => window.readView());
  const selected = saved.localDrafts.drafts.find((row) => row.id === saved.localDrafts.selected);
  assert.equal(Object.hasOwn(selected.shipment, 'business'), false);
  selected.shipment.transferPlans = [
    { month: '2026-09', base: '郑州', code: 'A', inbound: 999, outbound: 999 },
  ];
  const shipmentReads = () => calls.filter((call) => call.queryId === 'facts.shipment').length;
  const before = shipmentReads();
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), saved);
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect.poll(shipmentReads).toBeGreaterThan(before);
  await expectShipment(table, '全国合计 调入计划', '0');
  await expectShipment(table, '全国合计 调出计划', '5');
  await expectShipment(table, '全国合计 预计月末结存', '71');
  const restored = await page.evaluate(() => window.readView());
  assert.deepEqual(
    restored.localDrafts.drafts.find((row) => row.id === restored.localDrafts.selected).shipment
      .transferPlans,
    selected.shipment.transferPlans,
  );
  assert.doesNotMatch(await exported(page, frame), /纠偏优先，初版回退/);
  assert.match(
    await exported(page, frame),
    /2026-09-22 日度计划明细纠偏计划.*2026-09-21 日度计划明细初版计划/,
  );
});

test('无有效调拨量按0计算结存，报告保留冲突日和读取失败', async (t) => {
  let fail = false;
  const { page, frame, table } = await businessShipment(
    t,
    (query) => {
      if (query.queryId === 'facts.shipment' && fail) throw Error('TRANSFER_SOURCE_UNAVAILABLE');
      const result = shipmentFacts(query);
      if (query.queryId === 'facts.shipment.count') result.rows = [{ total: 4 }];
      if (query.queryId === 'facts.shipment') {
        const base = result.rows[0];
        result.rows = [
          {
            ...base,
            material_code: 'A',
            transfer_in_plan_v1: 50,
            transfer_in_plan_adj: 0,
            transfer_out_plan_v1: 20,
          },
          {
            ...base,
            material_code: 'B',
            transfer_in_plan_v1: 30,
            transfer_out_plan_v1: 40,
            transfer_out_plan_adj: 5,
          },
          { ...base, material_code: 'C', transfer_in_plan_v1: null, transfer_out_plan_v1: null },
          { ...base, material_code: 'D', transfer_rows: 2 },
        ];
        result.totalRowCount = 4;
      }
      return result;
    },
    ['A', 'B', 'C', 'D', 'E'],
  );
  await expectShipment(table, '全国合计 调入计划', '30');
  await expectShipment(table, '全国合计 调出计划', '25');
  await expectShipment(table, '全国合计 预计月末结存', '309');
  await expandShipmentBase(frame, '郑州');
  await expectShipment(table, '郑州 C 调入计划', '0');
  await expectShipment(table, '郑州 C 调出计划', '0');
  await expectShipment(table, '郑州 E 本月生产入库', '0');
  await expectShipment(table, '郑州 E 调入计划', '0');
  await expectShipment(table, '郑州 E 调出计划', '0');
  await expectShipment(table, '郑州 E 预计月末结存', '0');
  await expectShipment(table, '郑州 D 调入计划', '0');
  await expectShipment(table, '郑州 D 预计月末结存', '76');
  await frame.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(frame.getByRole('table', { name: '发货与库存异常报告' })).toContainText(
    '当月有1天的同方向计划量冲突',
  );
  const csv = await exported(page, frame);
  assert.match(csv, /该基地SKU当月截至统计日无日度计划，按0计算/);
  assert.match(csv, /无有效调入计划数量，按0计算/);
  fail = true;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(frame.getByRole('alert')).toContainText('数据读取失败');
  await expectShipment(table, '全国合计 调入计划', '待定');
  await expectShipment(table, '全国合计 预计月末结存', '待定');
});

test('V6 发货人工导入独立于原始输入，采用导入、偏差分档、导出、手调与原值保全', async (t) => {
  const { page, frame, table } = await shipment(t);
  await upload(frame, ['2026-09,西南,V6,测试品,汤圆,系列,组,100,0,0,10,1000,0,0,10']);
  await frame.getByLabel('搜索发货单品').fill('V6');
  const headers = await table
    .locator('thead tr')
    .last()
    .locator('th:not(.mps-product-field)')
    .allTextContents();
  assert.deepEqual(
    headers.map((v) => v.replaceAll('（可改）', '')),
    [
      '月初 1 号库存',
      '调入计划',
      '调出计划',
      '本月生产入库',
      '月下单量',
      '本月已发货',
      '已备',
      '未备',
      '近三日日均发货',
      '近 30 天日均发货',
      '已备未备预估发运天数',
      '本月预测量',
      '人工预测',
      '预测偏差',
      '整月预估发货',
      '剩余日均发货',
      '剩余天数入库',
      '预计月末结存',
    ],
  );
  const forecast = frame.getByLabel('选择发货人工预测CSV', { exact: true });
  await forecast.setInputFiles({
    name: '人工.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-09,西南,V6,204'),
  });
  const sku = table.locator('tr.sp-sku').filter({ hasText: 'V6' }).last();
  await expect(sku).toHaveAttribute('data-deviation', 'red');
  assert.deepEqual(
    await sku
      .locator(':scope > *')
      .evaluateAll((cells) => [
        ...new Set(cells.map((cell) => getComputedStyle(cell).backgroundColor)),
      ]),
    ['rgb(255, 229, 229)'],
  );
  await expect(
    sku.getByRole('button', { name: '西南 V6 人工预测 计算过程', exact: true }),
  ).toHaveText('204');
  await expect(
    sku.getByRole('button', { name: '西南 V6 预测偏差 计算过程', exact: true }),
  ).toContainText('+68');
  await expect(
    sku.getByRole('button', { name: '西南 V6 整月预估发货 计算过程', exact: true }),
  ).toHaveText('204');
  await frame.getByLabel('发货预测偏差筛选').selectOption('yellow');
  await expect(table.locator('tr.sp-sku')).toHaveCount(0);
  await frame.getByLabel('发货预测偏差筛选').selectOption('red');
  await expect(sku).toBeVisible();
  const csv = await exported(page, frame);
  assert.match(csv, /人工预测,预测偏差,整月预估发货/);
  assert.match(csv, /204/);
  await forecast.setInputFiles({
    name: '重复.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-09,西南,V6,0\n2026-09,西南,V6,10'),
  });
  await expect(frame.getByRole('alert')).toContainText('重复');
  await expect(
    sku.getByRole('button', { name: '西南 V6 人工预测 计算过程', exact: true }),
  ).toHaveText('204');
  await forecast.setInputFiles({
    name: '零.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-09,西南,V6,0'),
  });
  await expect(
    sku.getByRole('button', { name: '西南 V6 整月预估发货 计算过程', exact: true }),
  ).toHaveText('0');
  const firstVersion = await page.evaluate(() => window.readView().localDrafts.selected);
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const creation = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await creation.getByLabel('评估月份', { exact: true }).fill('2026-10');
  await creation.getByLabel('参考版本', { exact: true }).selectOption(firstVersion);
  await creation.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.getByLabel('数据截止日').fill('2026-09-22');
  await frame.getByLabel('搜索发货单品').fill('V6');
  await expect(
    sku.getByRole('button', { name: '西南 V6 人工预测 计算过程', exact: true }),
  ).toHaveText('');
  await expect(
    sku.getByRole('button', { name: '西南 V6 整月预估发货 计算过程', exact: true }),
  ).toHaveText('136');
  await frame.getByLabel('评估版本选择').selectOption(firstVersion);
  await frame.getByLabel('搜索发货单品').fill('V6');
  await expect(
    sku.getByRole('button', { name: '西南 V6 整月预估发货 计算过程', exact: true }),
  ).toHaveText('0');
});

test('V6 发货偏差正负边界、零系统、待补系统与部分导入共用可比汇总', async (t) => {
  const { page, frame, table } = await shipment(t);
  const rows = ['P30', 'N30', 'P50', 'N50', 'MISSING'].map(
    (code) => `2026-09,西南,${code},品${code},汤圆,系列,组,100,0,0,0,1000,0,0,0`,
  );
  rows.push(
    '2026-09,西南,ZERO,零品,汤圆,系列,组,0,0,0,0,1000,0,0,0',
    '2026-09,西南,PENDING,待补品,汤圆,系列,组,,0,0,,1000,0,0,',
  );
  await upload(frame, rows);
  await expandShipmentBase(frame, '西南');
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '边界.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,人工预测\n' +
        [
          ['P30', 130],
          ['N30', 70],
          ['P50', 150],
          ['N50', 50],
          ['ZERO', 10],
          ['PENDING', 75],
        ]
          .map(([code, qty]) => `2026-09,西南,${code},${qty}`)
          .join('\n'),
    ),
  });
  for (const [code, band] of [
    ['P30', 'yellow'],
    ['N30', 'yellow'],
    ['P50', 'red'],
    ['N50', 'red'],
    ['ZERO', 'zero'],
  ])
    await expect(table.locator('tr.sp-sku').filter({ hasText: code }).last()).toHaveAttribute(
      'data-deviation',
      band,
    );
  await expect(
    table.getByRole('button', { name: '西南 ZERO 预测偏差 计算过程', exact: true }),
  ).toHaveText('+10');
  await expect(
    table.getByRole('button', { name: '西南 PENDING 预测偏差 计算过程', exact: true }),
  ).toHaveText('');
  await expect(
    table.getByRole('button', { name: '西南 PENDING 整月预估发货 计算过程', exact: true }),
  ).toHaveText('75');
  await expect(
    table.getByRole('button', { name: '西南 MISSING 人工预测 计算过程', exact: true }),
  ).toHaveText('');
  await expect(
    table.getByRole('button', { name: '西南 人工预测 计算过程', exact: true }),
  ).toHaveText('485（覆盖 6/7）');
  await expect(
    table.getByRole('button', { name: '西南 预测偏差 计算过程', exact: true }),
  ).toHaveText('+10（+2.5%）');
  await frame.getByLabel('发货预测偏差筛选').selectOption('yellow');
  await expect(
    table.getByRole('button', { name: '西南 人工预测 计算过程', exact: true }),
  ).toHaveText('200（覆盖 2/2）');
  await frame.getByLabel('发货预测偏差筛选').selectOption('all');
  await edit(table, '西南 P30 整月预估发货', 180);
  await expect(
    table.getByRole('button', { name: '西南 P30 整月预估发货 计算过程', exact: true }),
  ).toHaveText('180');
  await expect(
    table.getByRole('button', { name: '西南 P30 人工预测 计算过程', exact: true }),
  ).toHaveText('130');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.readView().localDrafts;
        return state.drafts.find((row) => row.id === state.selected).shipment.values?.[
          JSON.stringify(['西南', 'P30'])
        ]?.value;
      }),
    )
    .toBe(180);
  const seed = await page.evaluate(() => window.readView());
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), seed);
  await frame.getByLabel('搜索发货单品').fill('P30');
  await expect(
    table.getByRole('button', { name: '西南 P30 整月预估发货 计算过程', exact: true }),
  ).toHaveText('180');
  await expect(
    table.getByRole('button', { name: '西南 P30 人工预测 计算过程', exact: true }),
  ).toHaveText('130');
});

test('V6 同版月下单量缺值按零，月末结存采用人工值且同步保留手调', async (t) => {
  let monthOrder = 0;
  const { frame, table } = await businessShipment(t, (query) => {
    const result = shipmentFacts(query);
    if (query.queryId === 'facts.shipment')
      result.rows = result.rows.map((row) => ({ ...row, month_order_qty: monthOrder }));
    return result;
  });
  await expectShipment(table, '郑州 本月预测量', '300');
  await expandShipmentBase(frame, '郑州');
  await expect(
    table.getByRole('button', { name: '郑州 A 月下单量 计算过程', exact: true }),
  ).toHaveText('0');
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '150.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-09,郑州,A,150'),
  });
  await expectShipment(table, '郑州 A 整月预估发货', '150');
  await expectShipment(table, '郑州 A 预计月末结存', '226');
  await beginAdjustment(frame);
  const adopted = table.getByLabel('郑州 A 整月预估发货', { exact: true });
  await adopted.fill('220');
  await expectShipment(table, '郑州 A 预计月末结存', '156');
  await adopted.fill('221');
  await expectShipment(table, '郑州 A 预计月末结存', '155');
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expectShipment(table, '郑州 A 预计月末结存', '226');
  await edit(table, '郑州 A 整月预估发货', 220);
  monthOrder = null;
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(
    table.getByRole('button', { name: '郑州 A 月下单量 计算过程', exact: true }),
  ).toHaveText('0');
  await expectShipment(table, '郑州 A 整月预估发货', '220');
  await expectShipment(table, '郑州 A 预计月末结存', '156');
  await expect(
    table.getByRole('button', { name: '郑州 A 人工预测 计算过程', exact: true }),
  ).toHaveText('150');
  for (const line of ['2026-10,郑州,A,10', '2026-09,华南,OUT,10', '2026-09,郑州,A,-1']) {
    await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
      name: '错误.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('月份,基地,产品编码,人工预测\n' + line),
    });
    await expect(frame.getByRole('alert')).toBeVisible();
    await expectShipment(table, '郑州 A 整月预估发货', '220');
  }
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '再导入.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-09,郑州,A,180'),
  });
  await expectShipment(table, '郑州 A 整月预估发货', '180');
});

test('剩余日均按整月采用量减已发货和截止日后的自然日计算，模板直接下载且名称可换行', async (t) => {
  const { page, frame, table } = await shipment(t, '2026-12');
  await frame.getByLabel('数据截止日').fill('2026-11-20');
  await upload(frame, [
    '2026-11,郑州,A,这是需要完整展示并允许换行的很长产品名称汤圆家庭装,汤圆,系列,组,100,0,0,10,1000,0,0,10',
  ]);
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '人工.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-11,郑州,A,300'),
  });
  await expandShipmentBase(frame, '郑州');
  const row = table.locator('tr[data-shipment-sku="A"]');
  await expect(
    row.getByRole('button', { name: '郑州 A 剩余日均发货 计算过程', exact: true }),
  ).toHaveText('20');
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '达成.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-11,郑州,A,90'),
  });
  await expect(
    row.getByRole('button', { name: '郑州 A 剩余日均发货 计算过程', exact: true }),
  ).toHaveText('0');
  const name = row.locator('.sp-product-name');
  assert.equal(await name.evaluate((element) => getComputedStyle(element).whiteSpace), 'normal');
  await frame.locator('.sp-scroll').evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  assert.ok(
    await name.evaluate((element) => {
      const parent = element.closest('th').getBoundingClientRect();
      const scroll = element.closest('.sp-scroll').getBoundingClientRect();
      return parent.left >= scroll.left - 1 && parent.right <= scroll.right + 1;
    }),
  );
  const imports = frame.getByRole('group', { name: '人工预测', exact: true });
  await imports.getByRole('button', { name: '示例模板', exact: true }).click();
  const pending = page.waitForEvent('download');
  await imports.getByRole('button', { name: '下载模板', exact: true }).click();
  const csv = await mpsDownloadText(await (await pending).path());
  assert.equal(csv.trim().split(/\r?\n/).length, 4);
  assert.match(csv, /月份,基地,产品编码,人工预测/);
  await expect(imports).toContainText('导入前替换或删除');
  const blankPending = page.waitForEvent('download');
  await imports.getByRole('button', { name: '下载空白模板', exact: true }).click();
  const blank = await mpsDownloadText(await (await blankPending).path());
  assert.equal(blank.trim(), '月份,基地,产品编码,人工预测');
  await frame.getByLabel('数据截止日').fill('2026-11-30');
  await upload(frame, ['2026-11,郑州,A,产品A,汤圆,系列,组,100,0,0,10,1000,0,0,10']);
  await expandShipmentBase(frame, '郑州');
  await expect(
    row.getByRole('button', { name: '郑州 A 剩余日均发货 计算过程', exact: true }),
  ).toHaveText('—');
});

test('月结后的第三步使用已有实际发货合计，预估缺项也保留已发货数量', async (t) => {
  const { page, frame } = await shipment(t, '2026-12');
  await upload(frame, ['2026-11,郑州,A,产品A,汤圆,系列,组,100,,,10,1000,0,0,10']);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  const table = frame.getByRole('table', { name: '加工后的需求明细', exact: true });
  await expect(
    table.getByRole('columnheader', { name: '26-11 实际发货合计', exact: true }),
  ).toBeVisible();
  await expect(
    table.locator('tbody tr').first().locator('td:not(.mps-product-field)').nth(2),
  ).toHaveText('100');
  const pending = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
  const csv = await mpsDownloadText(await (await pending).path());
  assert.match(csv, /26-11 实际发货合计/);
});

test('发货期间进行中第三步列名包含月份并采用整月预估', async (t) => {
  const { page, frame } = await shipment(t, '2026-12');
  await page.clock.setFixedTime(new Date('2026-11-22T12:00:00+08:00'));
  await upload(frame, ['2026-11,郑州,A,产品A,汤圆,系列,组,100,0,0,10,1000,0,0,10']);
  await frame.getByLabel('选择发货人工预测CSV', { exact: true }).setInputFiles({
    name: '人工.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('月份,基地,产品编码,人工预测\n2026-11,郑州,A,300'),
  });
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  const table = frame.getByRole('table', { name: '加工后的需求明细', exact: true });
  await expect(
    table.getByRole('columnheader', { name: '26-11 预估发货（可调整）', exact: true }),
  ).toBeVisible();
  await expect(
    table.locator('tbody tr').first().locator('td:not(.mps-product-field)').nth(2),
  ).toHaveText('300');
});
