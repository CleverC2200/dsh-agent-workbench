import { seedLeafQuantities } from './helpers/mps-fixtures.mjs';
import { selectAdjustmentReason } from './helpers/mps-edit.mjs';
import { expandShipmentBase } from './helpers/mps-shipment.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
async function setup(t, missingNames = false, options = {}) {
  const annual = ['郑州', '华东'].flatMap((base) =>
    ['A', 'B'].map((code, i) => ({
      ...Object.fromEntries(
        config.queries['facts.history-annual'].columns.map((column) => [column, null]),
      ),
      'agents_scm_cust_deliv_daily_di.belong_base': base,
      'agents_scm_cust_deliv_daily_di.material_code': code,
      'agents_scm_cust_deliv_daily_di.material_name': i ? '产品乙' : '产品甲',
      'agents_scm_cust_deliv_daily_di.product_categ_name': '汤圆',
      'agents_scm_cust_deliv_daily_di.act_dl_qty_total': i ? 40 : 60,
    })),
  );
  const result = await mpsPage(
    t,
    config,
    ({ queryId }) =>
      queryId === 'products.count' && missingNames
        ? {
            rows: [{ total: 4 }],
            returnedColumns: ['total'],
            configVersion: 'missing-name-fixture',
          }
        : queryId === 'products.detail' && missingNames
          ? {
              rows: ['郑州', '华东'].flatMap((base) =>
                ['A', 'B'].map((code) => ({
                  ...Object.fromEntries(
                    config.queries[queryId].columns.map((column) => [column, null]),
                  ),
                  stat_period: '2026-12',
                  target_base: base,
                  material_code: code,
                  responsible_item: '汤圆',
                  product_item: '汤圆',
                  series: '系列',
                  material_group: '组',
                  source_rows: 1,
                })),
              ),
              returnedColumns: config.queries[queryId].columns,
              configVersion: 'missing-name-fixture',
            }
          : queryId === 'facts.history-annual'
            ? {
                rows: annual,
                returnedColumns: config.queries[queryId].columns,
                configVersion: 'annual-batch-fixture',
                totalRowCount: 4,
                offset: 0,
                hasMorePages: false,
                dataStatus: 'ok',
                warnings: [],
              }
            : {
                rows: queryId.endsWith('.count') ? [{ total: 0 }] : [],
                returnedColumns: queryId.endsWith('.count')
                  ? ['total']
                  : config.queries[queryId].columns,
                rejectedColumns: [],
                configVersion: 'batch-fixture',
              },
    options,
  );
  const { page, frame } = result;
  await page.clock.install({ time: new Date('2026-11-17T12:00:00+08:00') });
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill('2026-12');
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  if (!missingNames)
    await upload(
      frame,
      '选择产品关系CSV或Excel',
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,汤圆,系列,组,,\n郑州,B,产品乙,汤圆,系列,组,,\n华东,A,产品甲,汤圆,系列,组,,\n华东,B,产品乙,汤圆,系列,组,,',
    );
  await upload(
    frame,
    '选择计划提报CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,月初数量,纠偏数量\n2026-12,郑州,A,产品甲,汤圆,系列,组,60,60\n2026-12,郑州,B,产品乙,汤圆,系列,组,40,40\n2026-12,华东,A,产品甲,汤圆,系列,组,60,60\n2026-12,华东,B,产品乙,汤圆,系列,组,40,40',
  );
  await frame.getByRole('button', { name: '读取去年发运占比源值', exact: true }).click();
  await expect(frame.getByText('全年历史读取中…')).toHaveCount(0);
  return result;
}
async function upload(frame, label, csv) {
  await frame
    .getByLabel(label, { exact: true })
    .setInputFiles({ name: 'batch.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
}
async function step(frame, name) {
  await frame.locator('.ap-page-tab').filter({ hasText: name }).click();
  return frame.getByRole('region', { name, exact: true });
}
async function draft(page) {
  return page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((row) => row.id === state.selected);
  });
}
async function begin(frame) {
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '调整', exact: true })
    .click();
}
async function save(frame) {
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '保存调整', exact: true })
    .click();
}

test('分屏批量编辑让焦点字段可见，Esc 先确认并保留未保存输入', async (t) => {
  const { page, frame } = await setup(t);
  await seedLeafQuantities(frame, [
    {
      month: '2026-12',
      base: '郑州',
      code: 'A',
      category: '汤圆',
      group: '组',
      quantity: 60,
      systemValue: null,
    },
  ]);
  await step(frame, '需求加工与收敛');
  await page.locator('#root').evaluate((root) => {
    root.style.width = '980px';
  });
  await begin(frame);
  const field = frame.locator('.mps-batch-input:focus');
  await expect(field).toHaveCount(1);
  const focusedFieldVisible = () =>
    field.evaluate((input) => {
      const bounds = input.getBoundingClientRect();
      const scroll = input
        .closest('.wf-table-scroll, .sp-scroll, .dc-table-scroll')
        .getBoundingClientRect();
      const identity = input
        .closest('tr')
        .querySelector('th:first-child, td:first-child')
        .getBoundingClientRect();
      const heading = input
        .closest('table')
        .querySelector('thead th:first-child')
        .getBoundingClientRect();
      return (
        bounds.left >= scroll.left &&
        bounds.right <= scroll.right &&
        identity.left >= scroll.left - 1 &&
        identity.right < bounds.left &&
        heading.left >= scroll.left - 1
      );
    });
  assert.ok(await focusedFieldVisible(), '首次编辑的字段完整显示在表格滚动范围内');
  const initialFocus = await field.getAttribute('aria-label');
  await expect(frame.getByRole('button', { name: '下载当前范围需求', exact: true })).toBeEnabled();
  await expect(field).toHaveAttribute('aria-label', initialFocus);
  assert.ok(await focusedFieldVisible(), '需求刷新列宽后，当前编辑字段仍完整可见');
  const originalText = await field.inputValue();
  await field.fill(originalText);
  await field.press('Escape');
  await expect(frame.getByRole('alertdialog', { name: '取消本次调整', exact: true })).toHaveCount(
    0,
  );
  await expect(frame.locator('.mps-batch-input')).toHaveCount(0);
  await begin(frame);
  if (process.env.MPS_BATCH_SCREENSHOTS)
    await page.screenshot({ path: `${process.env.MPS_BATCH_SCREENSHOTS}/focus-680.png` });
  const name = await field.getAttribute('aria-label');
  await field.fill('321');
  await field.press('Escape');
  const confirmation = frame.getByRole('alertdialog', { name: '取消本次调整', exact: true });
  await expect(confirmation).toBeVisible();
  if (process.env.MPS_BATCH_SCREENSHOTS)
    await page.screenshot({
      path: `${process.env.MPS_BATCH_SCREENSHOTS}/cancel-confirmation-680.png`,
    });
  await expect(confirmation.getByRole('button', { name: '继续调整', exact: true })).toBeFocused();
  await confirmation.getByRole('button', { name: '继续调整', exact: true }).click();
  await expect(frame.getByLabel(name, { exact: true })).toHaveValue('321');
  await frame.getByLabel(name, { exact: true }).press('Escape');
  await confirmation.getByRole('button', { name: '放弃调整', exact: true }).click();
  await expect(
    frame.locator('.dc-adjustment-actions').getByRole('button', { name: '调整', exact: true }),
  ).toBeFocused();
  await expect(frame.locator('.mps-batch-input')).toHaveCount(0);
});

test('shipment stages multiple hierarchy edits atomically, cancels across pages and preserves source precision', async (t) => {
  const { page, frame } = await setup(t);
  await step(frame, '本月预估发货');
  await frame.getByLabel('数据截止日').fill('2026-11-17');
  await upload(
    frame,
    '选择发货输入CSV',
    '月份,基地,产品编码,产品名称,大类,系列,物料组,本月已发货,已备,未备,近三天日均发货量,月初库存,本月生产入库,剩余天数入库\n2026-11,郑州,A,产品甲,汤圆,系列,组,220.125,10,10,10,100,200,80\n2026-11,郑州,B,产品乙,汤圆,系列,组,110,0,0,0,10,20,8',
  );
  const view = frame.locator('.sp-card');
  await expect.poll(async () => (await draft(page)).shipment?.rows?.length).toBe(2);
  const original = (await draft(page)).shipment;
  await expandShipmentBase(frame, '郑州');
  await expect(view.locator('.mps-batch-input')).toHaveCount(0);
  await begin(frame);
  await view.getByLabel('全国合计 整月预估发货', { exact: true }).fill('101');
  await view.getByLabel('郑州 A 整月预估发货', { exact: true }).fill('40');
  const closing = view.getByRole('button', { name: '郑州 A 预计月末结存 计算过程', exact: true });
  await expect(closing).toHaveText('待定');
  const total = view.getByLabel('郑州 整月预估发货', { exact: true });
  const others = Number(await view.getByLabel('郑州 B 整月预估发货', { exact: true }).inputValue());
  await expect(total).toHaveValue(String(others + 40));
  await expect(view.getByRole('button', { name: '下载发货与结存' })).toBeDisabled();
  await view.getByLabel('郑州 A 整月预估发货', { exact: true }).fill('42');
  await expect(total).toHaveValue(String(others + 42));
  assert.deepEqual((await draft(page)).shipment, original);
  await expect(frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' })).toBeDisabled();
  const switchHint = frame.getByText('请保存或取消当前调整，再切换步骤、月份或版本。', {
    exact: true,
  });
  await expect(switchHint).toBeVisible();
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toBeDisabled();
  await expect(frame.getByLabel('评估版本选择', { exact: true })).toBeDisabled();
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await expect(switchHint).toHaveCount(0);
  await expect(frame.getByLabel('评估版本选择', { exact: true })).toBeEnabled();
  assert.deepEqual((await draft(page)).shipment, original);
  await begin(frame);
  await view.getByLabel('郑州 剩余天数入库', { exact: true }).fill('-1');
  await save(frame);
  await expect(frame.locator('.dc-adjustment-actions').getByRole('alert')).toContainText(
    '不能小于0',
  );
  assert.deepEqual((await draft(page)).shipment, original);
  await view.getByLabel('郑州 剩余天数入库', { exact: true }).fill('11');
  await view.getByLabel('全国合计 整月预估发货', { exact: true }).fill('101');
  await view.getByLabel('郑州 A 整月预估发货', { exact: true }).fill('40');
  await save(frame);
  await expect
    .poll(async () => (await draft(page)).shipment?.values?.[JSON.stringify(['郑州', 'A'])]?.value)
    .toBe(40);
  const saved = (await draft(page)).shipment;
  assert.equal(saved.rows[0].shipped, 220.125);
  assert.equal(saved.values[JSON.stringify(['郑州', 'A'])].value, 40);
  await expect(
    view.getByRole('button', { name: '郑州 A 整月预估发货 计算过程', exact: true }),
  ).toHaveText('40');
  await begin(frame);
  await view.getByLabel('全国合计 整月预估发货', { exact: true }).fill('');
  await view.getByLabel('郑州 剩余天数入库', { exact: true }).fill('');
  await save(frame);
  await expect.poll(async () => Object.keys((await draft(page)).shipment.values).length).toBe(0);
  assert.deepEqual((await draft(page)).shipment.values, {});
  assert.deepEqual((await draft(page)).shipment.remaining, {});
});

test('processing saves multiple base SKU months atomically and keeps other bases unchanged', async (t) => {
  const { page, frame } = await setup(t);
  const actions = frame.locator('.dc-adjustment-actions');
  await seedLeafQuantities(
    frame,
    ['2026-12', '2027-01'].flatMap((month) =>
      ['郑州', '华东'].flatMap((base) =>
        [
          ['A', 60],
          ['B', 40],
        ].map(([code, quantity]) => ({
          month,
          base,
          code,
          category: '汤圆',
          group: '组',
          quantity,
          systemValue: null,
        })),
      ),
    ),
  );
  const view = await step(frame, '需求加工与收敛');
  await view.getByLabel('搜索当前步骤').fill('A');
  const original = (await draft(page)).adjustments;
  await begin(frame);
  await expect(
    view.getByRole('textbox', { name: '汤圆 2026-12 需求数量', exact: true }),
  ).toHaveCount(0);
  const first = view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true });
  const second = view.getByLabel('汤圆 组 A 郑州 2027-01 需求数量', { exact: true });
  await first.fill('50.75');
  await second.fill('220');
  await save(frame);
  await expect(actions.getByRole('alert')).toContainText('调整原因');
  assert.deepEqual((await draft(page)).adjustments, original);
  await selectAdjustmentReason(frame, '同批调整两处');
  await save(frame);
  await expect(actions.getByRole('alert')).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await draft(page)).adjustments.quantities.find(
          (row) => row.base === '郑州' && row.code === 'A' && row.month === '2026-12',
        ).quantity,
    )
    .toBe(50.75);
  const changed = (await draft(page)).adjustments;
  assert.equal(changed.categoryDemand.length, 0);
  assert.equal(
    changed.quantities.find(
      (row) => row.base === '郑州' && row.code === 'A' && row.month === '2027-01',
    ).quantity,
    220,
  );
  assert.equal(
    changed.quantities.find(
      (row) => row.base === '华东' && row.code === 'A' && row.month === '2026-12',
    ).quantity,
    60,
  );
  assert.ok(changed.history.every((row) => row.reason === '其他：同批调整两处'));
  await begin(frame);
  await first.fill('999');
  await actions.getByRole('button', { name: '取消', exact: true }).click();
  assert.deepEqual((await draft(page)).adjustments, changed);
});

test('configuration stages calendar, rules and resources together; invalid hidden input blocks the whole save', async (t) => {
  const { page, frame } = await setup(t);
  const view = await step(frame, '约束与配置');
  await expect(view.getByRole('button', { name: '新增约束', exact: true })).toBeDisabled();
  const productionDays = view.getByRole('table', { name: '可用生产天数', exact: true });
  await expect(productionDays).toBeHidden();
  await view.locator('summary').filter({ hasText: '高级配置：' }).click();
  await expect(productionDays).toBeVisible();
  await expect(view.locator('.mps-batch-input')).toHaveCount(0);
  const original = await draft(page);
  await begin(frame);
  const days = view.getByLabel('郑州 A 补充目标周转天数', { exact: true });
  await days.fill('7');
  await expect(days.locator('xpath=ancestor::tr').locator('td').nth(4)).toHaveText('7');
  await expect(days.locator('xpath=ancestor::tr')).toContainText('人工补充目标周转天数');
  assert.deepEqual(await draft(page), original);
  await view.getByLabel('郑州 2026-12 生产天数', { exact: true }).fill('32');
  await expect(view.getByLabel('郑州 A 件吨系数', { exact: true })).toHaveCount(0);
  await view.getByRole('button', { name: '新增产能资源', exact: true }).click();
  await view.getByLabel('资源1 唯一编号', { exact: true }).fill('R1');
  await view.getByLabel('资源1 基地', { exact: true }).fill('郑州');
  await view.getByLabel('资源1 名称', { exact: true }).fill('验收隧道');
  await view.getByLabel('资源1 日产吨数', { exact: true }).fill('8');
  await view.locator('summary').filter({ hasText: '高级配置：' }).click();
  await save(frame);
  await expect(frame.locator('.dc-adjustment-actions').getByRole('alert')).toContainText(
    '生产天数',
  );
  assert.deepEqual(await draft(page), original);
  await expect(view.getByLabel('郑州 2026-12 生产天数', { exact: true })).toBeVisible();
  await view.getByLabel('郑州 2026-12 生产天数', { exact: true }).fill('15');
  const load = view
    .getByRole('table', { name: '资源负荷核对', exact: true })
    .getByRole('row')
    .filter({ hasText: '26-12' })
    .filter({ hasText: '验收隧道' });
  await expect(load.locator('td').nth(3)).toHaveText('15');
  await expect(load.locator('td').nth(4)).toHaveText('8');
  assert.deepEqual(await draft(page), original);
  await save(frame);
  await expect
    .poll(
      async () =>
        (await draft(page)).constraints?.turnoverDays?.find(
          (row) => row.base === '郑州' && row.code === 'A',
        )?.days,
    )
    .toBe(7);
  const saved = await draft(page);
  assert.equal(
    saved.constraints.turnoverDays.find((row) => row.base === '郑州' && row.code === 'A').days,
    7,
  );
  assert.equal(
    saved.productionDays.find((row) => row.base === '郑州' && row.month === '2026-12').days,
    15,
  );
  assert.deepEqual(saved.unitWeights, original.unitWeights);
  assert.equal(saved.resources[0].dailyTons, 8);
  await begin(frame);
  await view.getByLabel('郑州 A 补充目标周转天数', { exact: true }).fill('999');
  await view.getByRole('button', { name: '删除资源1', exact: true }).click();
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  assert.deepEqual(await draft(page), saved);
});

test('seven pages retain readable compact headers and contained toolbars at desktop and narrow widths', async (t) => {
  const { page, frame } = await setup(t);
  const header = frame.locator('.dc-page-head');
  const actions = header.locator('.dc-version-actions > .dc-adjustment-actions:last-child');
  const adjust = { name: '调整', exact: true };
  for (const width of [1550, 1200, 755]) {
    await page.evaluate((width) => {
      document.getElementById('root').style.width = `${width + 300}px`;
    }, width);
    await expect
      .poll(() => page.locator('iframe').evaluate((element) => element.clientWidth))
      .toBe(width);
    for (const name of [
      '需求确认',
      '本月预估发货',
      '需求加工与收敛',
      '主数据对应关系',
      '约束与配置',
      '产能评估与缺口',
      '产销存报告',
    ]) {
      await frame.locator('.ap-page-tab').filter({ hasText: name }).click();
      const title = header.getByRole('heading', { name, exact: true, level: 1 });
      await expect(title).toBeVisible();
      await expect(frame.getByRole('button', { name: /^下一步[:：]/ })).toHaveCount(0);
      const adjustmentCount = ['本月预估发货', '需求加工与收敛', '约束与配置'].includes(name)
        ? 1
        : 0;
      await expect(header.getByText('本地草稿', { exact: true })).toHaveCount(0);
      await expect(actions.getByRole('button', adjust)).toHaveCount(adjustmentCount);
      await expect(frame.getByRole('button', adjust)).toHaveCount(adjustmentCount);
      const pageFilters = ['需求加工与收敛', '产能评估与缺口', '产销存报告'].includes(name);
      const row = header.locator('.dc-title-row');
      const filters = row.getByRole('group', { name: '当前步骤筛选', exact: true });
      await expect(frame.getByLabel('月份筛选', { exact: true })).toHaveCount(Number(pageFilters));
      if (pageFilters) {
        await expect(filters).toBeVisible();
        if (name === '需求加工与收敛')
          await expect(
            filters.getByRole('button', { name: '下载需求拆分', exact: true }),
          ).toBeVisible();
        const controls = filters.locator('label:visible, button:visible');
        const versionSwitch = row.locator('.dc-version-switch');
        const verticalCenter = (box) => box.y + box.height / 2;
        const [head, rowBounds, first, versions] = await Promise.all([
          title.boundingBox(),
          row.boundingBox(),
          controls.first().boundingBox(),
          versionSwitch.boundingBox(),
        ]);
        if (name === '需求加工与收敛' && width >= 1200) {
          assert.ok(
            versions.x >= rowBounds.x &&
              versions.x + versions.width <= rowBounds.x + rowBounds.width + 1,
            `${width}px 版本操作留在抬头内`,
          );
          const centerGap = verticalCenter(versions) - verticalCenter(head);
          assert.ok(
            Math.abs(centerGap) <= 4 ||
              (width === 1200 && versions.y >= head.y + head.height && centerGap <= 44),
            `${width}px 版本操作和标题同排或紧接下一排：${centerGap}px`,
          );
        }
        for (const control of await controls.all()) {
          const bounds = await control.boundingBox();
          assert.ok(
            bounds.x >= rowBounds.x && bounds.x + bounds.width <= rowBounds.x + rowBounds.width + 1,
            `${name} ${width}px 筛选保留在抬头内`,
          );
          if (width === 1550 || (name === '需求加工与收敛' && width === 1200)) {
            assert.ok(
              Math.abs(verticalCenter(bounds) - verticalCenter(head)) <= 4,
              `${name} ${width}px 标题和筛选同排`,
            );
          }
        }
        if (width === 755) {
          assert.ok(first.y < versions.y, `${name} 分栏时筛选紧接标题`);
          const help = filters.getByRole('button', { name: '统计范围', exact: true });
          const period = filters.getByText(/^发货所属月/);
          assert.ok(
            Math.abs(verticalCenter(await help.boundingBox()) - verticalCenter(first)) <= 4,
            `${name} 分栏时统计说明留在筛选行`,
          );
          await expect(period).toBeHidden();
          await help.click();
          await expect(period).toBeVisible();
          await help.press('Escape');
          await expect(period).toBeHidden();
        }
      } else {
        await expect(filters).toHaveCount(0);
        await expect(header.locator('summary[aria-label="大类筛选"]')).toBeVisible();
      }
      if (name === '本月预估发货') {
        await expect(row.getByLabel('数据截止日', { exact: true })).toBeVisible();
        await expect(header.getByLabel('搜索发货单品', { exact: true })).toHaveCount(0);
      }
      if (name === '主数据对应关系')
        await expect(header.getByLabel('搜索关系记录', { exact: true })).toHaveCount(0);
      if (name === '约束与配置')
        await expect(header.getByLabel('目标明细月份', { exact: true })).toHaveCount(0);
      if (name === '需求加工与收敛') {
        await begin(frame);
        const headerBounds = await header.boundingBox();
        for (const label of ['保存调整', '取消']) {
          const button = actions.getByRole('button', { name: label, exact: true });
          await expect(button).toBeVisible();
          const bounds = await button.boundingBox();
          assert.ok(bounds.x >= headerBounds.x);
          assert.ok(bounds.x + bounds.width <= headerBounds.x + headerBounds.width);
        }
        if (process.env.MPS_BATCH_SCREENSHOTS)
          await page.screenshot({
            path: `${process.env.MPS_BATCH_SCREENSHOTS}/${width}-editing.png`,
          });
        await actions.getByRole('button', { name: '取消', exact: true }).click();
      }
      if (process.env.MPS_BATCH_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.MPS_BATCH_SCREENSHOTS}/${width}-${name}.png`,
        });
    }
  }
});

test('全国SKU保存后分到基地，基地手调后再次全国SKU修改覆盖先前基地手调', async (t) => {
  const { page, frame } = await setup(t);
  const view = await step(frame, '需求加工与收敛');
  await view.getByLabel('搜索当前步骤').fill('A');
  const national = view.getByLabel('汤圆 组 A 2026-12 需求数量', { exact: true });
  await begin(frame);
  await expect(national).toBeEditable();
  const original = await draft(page);
  await national.fill('100');
  const zhengzhou = view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true });
  await expect(zhengzhou).toHaveValue('50');
  await national.fill('120');
  await expect(zhengzhou).toHaveValue('60');
  await national.fill('100');
  await expect(zhengzhou).toHaveValue('50');
  await expect(view.getByRole('button', { name: '下载当前范围需求' })).toBeDisabled();
  assert.deepEqual(await draft(page), original);
  await selectAdjustmentReason(frame, '全国SKU调整');
  await save(frame);
  await expect(frame.locator('.dc-adjustment-actions').getByRole('alert')).toHaveCount(0);
  await begin(frame);
  await expect(view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true })).toHaveValue(
    '50',
  );
  await view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true }).fill('80');
  await selectAdjustmentReason(frame, '基地SKU调整');
  await save(frame);
  await begin(frame);
  await expect(national).toHaveValue('130');
  await national.fill('200');
  await selectAdjustmentReason(frame, '重新分摊');
  await save(frame);
  await begin(frame);
  await expect(view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true })).toHaveValue(
    '100',
  );
  await expect(view.getByLabel('汤圆 组 A 华东 2026-12 需求数量', { exact: true })).toHaveValue(
    '100',
  );
  await frame
    .locator('.dc-adjustment-actions')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  const snapshot = await page.evaluate(() => window.readView());
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), snapshot);
  await expect
    .poll(async () => (await draft(page)).adjustments.quantities.at(-1).kind)
    .toBe('national-sku');
});

test('主数据缺名称时第三步和结果下载补显同编码销售提报名并注明来源', async (t) => {
  const { page, frame } = await setup(t, true);
  const view = await step(frame, '需求加工与收敛');
  await view.getByLabel('搜索当前步骤').fill('A');
  await expect(view.getByRole('table', { name: '加工后的需求明细', exact: true })).toContainText(
    '产品甲（来源：销售提报）',
  );
  const pending = page.waitForEvent('download');
  await view.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
  const { mpsDownloadText } = await import('./helpers/mps-download.mjs');
  const { read, utils } = await import('xlsx-republish');
  const csv = await mpsDownloadText(await (await pending).path());
  const book = read(csv, { type: 'string', raw: true });
  const rows = utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(
    rows.find(
      (row) => row['粒度'] === '基地SKU' && row['基地'] === '郑州' && row['产品编码'] === 'A',
    )['产品名称'],
    '产品甲（来源：销售提报）',
  );
});

test('保存后的下一帧保留用户已选择的搜索和树焦点，未移焦时恢复调整按钮', async (t) => {
  const { frame } = await setup(t);
  const view = await step(frame, '需求加工与收敛');
  await view.getByLabel('需求层级视角').selectOption('base');
  for (const target of ['search', 'tree', 'unchanged']) {
    await begin(frame);
    const retained = await view.evaluate(async (element, target) => {
      const actions = element.querySelector('.dc-adjustment-actions');
      const save = [...actions.querySelectorAll('button')].find(
        (button) => button.textContent.trim() === '保存调整',
      );
      save.click();
      const next =
        target === 'search'
          ? element.querySelector('input[aria-label="搜索当前步骤"]')
          : target === 'tree'
            ? [...element.querySelectorAll('button')].find(
                (button) => button.textContent.trim() === '基地 · 郑州',
              )
            : null;
      if (target !== 'unchanged' && !next) throw Error('缺少用户要聚焦的控件');
      next?.focus();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const expected =
        next ??
        [...actions.querySelectorAll('button')].find(
          (button) => button.textContent.trim() === '调整',
        );
      return document.activeElement === expected;
    }, target);
    assert.equal(retained, true, target);
  }
});

test('第三步两表逐行填写原因，同一行跨月共享，未改行和改回原值不写入', async (t) => {
  const { page, frame } = await setup(t);
  const view = await step(frame, '需求加工与收敛');
  const actions = frame.locator('.dc-adjustment-actions');
  const summary = view.getByRole('table', { name: '大类需求总表', exact: true });
  const detail = view.getByRole('table', { name: '加工后的需求明细', exact: true });
  const reason = (row) => view.getByLabel(row + ' 调整原因', { exact: true });
  const quantity = (row, month = '2026-12') =>
    view.getByLabel(row + ' ' + month + ' 需求数量', { exact: true });
  const first = '汤圆 组 A 郑州';
  const second = '汤圆 组 A 华东';
  const original = await draft(page);
  const shot = async (name) => {
    if (process.env.MPS_REASON_SCREENSHOTS)
      await page
        .locator('iframe')
        .screenshot({ path: `${process.env.MPS_REASON_SCREENSHOTS}/${name}.png` });
  };
  await begin(frame);
  await expect(actions.getByRole('combobox')).toHaveCount(0);
  await expect(
    summary.getByRole('row').filter({ hasText: '全国' }).getByRole('combobox'),
  ).toHaveCount(0);
  await quantity('汤圆').fill('320');
  await quantity('汤圆', '2027-01').fill('350');
  await summary.getByLabel('汤圆 调整备注').fill('备货核对');
  await view
    .getByRole('region', { name: '大类需求总表滚动区' })
    .evaluate((e) => (e.scrollLeft = e.scrollWidth));
  await save(frame);
  await expect(reason('汤圆')).toBeFocused();
  await reason('汤圆').selectOption('其他');
  const summaryDetail = summary.getByLabel('汤圆 其他原因说明', { exact: true });
  await expect(summaryDetail).toBeFocused();
  await save(frame);
  await expect(actions.getByRole('alert')).toContainText('其他原因说明');
  await summaryDetail.fill('改用常规原因');
  await shot('summary-other');
  await reason('汤圆').selectOption('促销活动');
  await expect(summaryDetail).toHaveCount(0);
  await view
    .getByRole('region', { name: '大类需求总表滚动区' })
    .evaluate((e) => (e.scrollLeft = 0));
  await shot('summary');
  await view.getByLabel('搜索当前步骤').fill('A');
  await quantity(first).fill('72.25');
  await quantity(first, '2027-01').fill('83');
  await quantity(second).fill('90');
  await expect(detail.locator('select:required')).toHaveCount(2);
  await expect(detail.getByRole('columnheader').nth(1)).toHaveText('调整原因');
  await expect(detail.getByRole('button', { name: /^运算过程/ })).toHaveCount(2);
  assert.ok(
    await detail.evaluate((table) =>
      [...table.rows].every((row) => row.cells.length === table.rows[0].cells.length),
    ),
  );

  await reason(first).selectOption('库存调整');
  await reason(second).selectOption('其他');
  const explanation = view.getByLabel(second + ' 其他原因说明', { exact: true });
  await explanation.fill('   ');
  await save(frame);
  await expect(explanation).toBeFocused();
  await expect(actions.getByRole('alert')).toContainText('华东');
  assert.deepEqual((await draft(page)).adjustments, original.adjustments);
  await shot('validation');
  await explanation.fill('  客户加单  ');
  const processButton = detail.getByRole('button', { name: '运算过程 华东 A 26-12', exact: true });
  await processButton.click();
  const dialog = frame.getByRole('dialog', { name: /华东 A 26-12 需求数量计算过程/ });
  await expect(dialog).toContainText('产品甲');
  assert.doesNotMatch(await dialog.innerText(), /M\+\d|20\d\d-\d\d/);
  await dialog.getByRole('button', { name: '关闭弹窗' }).click();
  await expect(explanation).toHaveValue('  客户加单  ');
  await expect(quantity(first, '2027-01')).toHaveValue('83');
  await expect(reason(second)).toHaveValue('其他');
  await expect(reason(first)).toHaveValue('库存调整');
  await quantity(first).focus();
  await quantity(first).evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  const skuRow = reason(first).locator('xpath=ancestor::tr');
  assert.ok(
    await skuRow.evaluate((row) => {
      const [name, reason] = row.cells;
      const quantity = row.querySelector('input[aria-label$="需求数量"]');
      const center = (element) => {
        const rect = element.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      return (
        row.offsetHeight < 60 &&
        Math.abs(center(name) - center(reason.querySelector('select'))) < 4 &&
        Math.abs(center(quantity) - center(reason.querySelector('select'))) < 4
      );
    }),
  );
  await shot('details');
  for (const width of [480, 600]) {
    await page.evaluate(
      (width) => (document.getElementById('root').style.width = width + 300 + 'px'),
      width,
    );
    await detail.evaluate((table) => (table.parentElement.scrollLeft = 728));
    await explanation.focus();
    await explanation.evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'nearest' }));
    for (const field of [reason(second), explanation]) {
      assert.ok(
        await field.evaluate((e) => {
          const rect = e.getBoundingClientRect();
          const cell = e.closest('td').getBoundingClientRect();
          return (
            rect.left >= cell.left &&
            rect.right <= cell.right &&
            rect.width >= 60 &&
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === e
          );
        }),
      );
    }
    await shot('split-' + width);
  }
  await save(frame);
  await expect(actions.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await draft(page)).adjustments.history.length).toBe(5);
  const saved = await draft(page);
  assert.deepEqual(saved.inputs, original.inputs);
  assert.deepEqual(
    saved.adjustments.history.map(({ value, reason }) => [value, reason]),
    [
      [320, '促销活动'],
      [350, '促销活动'],
      [72.25, '库存调整'],
      [83, '库存调整'],
      [90, '其他：客户加单'],
    ],
  );
  assert.ok(saved.adjustments.quantities.every((item) => !('editorRow' in item)));
  await begin(frame);
  await expect(reason(first)).toHaveValue('');
  await quantity(first).fill('91');
  await quantity(first).fill('72');
  await reason(second).selectOption('其他');
  await save(frame);
  await expect(actions.getByRole('button', { name: '调整', exact: true })).toBeVisible();
  assert.deepEqual((await draft(page)).adjustments, saved.adjustments);
  await begin(frame);
  await quantity(second).fill('180');
  await reason(second).selectOption('供应变化');
  await actions.getByRole('button', { name: '取消', exact: true }).click();
  assert.deepEqual((await draft(page)).adjustments, saved.adjustments);
  await view
    .locator('summary')
    .filter({ hasText: /^需求调整记录/ })
    .click();
  const history = view.getByRole('table', { name: '需求调整记录', exact: true });
  await expect(history.getByRole('row').filter({ hasText: '华东' })).toContainText(
    '其他：客户加单',
  );
  await history.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await shot('history');
});

test('第三步拒绝保存后保留预览，重试只记一次并按生效数量导出', async (t) => {
  const { page, frame } = await setup(t, false, {
    beforeOpen: (page) =>
      page.evaluate(() => {
        function reject(event) {
          const message = event.data;
          if (message?.type !== 'save' || !message.draftRequest) return;
          window.removeEventListener('message', reject);
          message.state.localDrafts.selected = 'missing-version';
        }
        window.addEventListener('message', reject);
      }),
  });
  const view = await step(frame, '需求加工与收敛');
  await view.getByLabel('搜索当前步骤').fill('A');
  const original = await draft(page);
  await begin(frame);
  const national = view.getByLabel('汤圆 组 A 2026-12 需求数量', { exact: true });
  await national.fill('200');
  await selectAdjustmentReason(frame, '促销活动');
  await save(frame);
  const actions = frame.locator('.dc-adjustment-actions');
  await expect(actions.getByRole('alert')).toContainText('调整已保留');
  await expect(national).toHaveValue('200');
  await expect(view.getByLabel('汤圆 组 A 郑州 2026-12 需求数量', { exact: true })).toHaveValue(
    '100',
  );
  assert.deepEqual(await draft(page), original);
  await save(frame);
  await expect(actions.getByText('已保存到本地草稿')).toBeVisible();
  const saved = await draft(page);
  assert.equal(saved.adjustments.history.length, original.adjustments.history.length + 1);
  assert.equal(saved.adjustments.history.at(-1).reason, '促销活动');
  const pending = page.waitForEvent('download');
  await view.getByRole('button', { name: '下载当前范围需求', exact: true }).click();
  const { mpsDownloadText } = await import('./helpers/mps-download.mjs');
  const { read, utils } = await import('xlsx-republish');
  const book = read(await mpsDownloadText(await (await pending).path()), {
    type: 'string',
    raw: true,
  });
  const records = utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  const rows = records.filter(
    (row) => row['粒度'] === '基地SKU' && row['月份'] === '2026-12' && row['产品编码'] === 'A',
  );
  assert.deepEqual(
    rows.map((row) => Number(row['最终预测'])),
    [100, 100],
  );
});
