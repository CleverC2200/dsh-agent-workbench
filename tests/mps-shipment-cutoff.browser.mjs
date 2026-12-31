import { mpsDownloadText } from './helpers/mps-download.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';

const october = { time: '2026-10-31T14:00:00+08:00' };
const november = { time: '2026-11-18T13:30:00+08:00' };
const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
function fixture({ queryId, parameters }, latest = '2026-10-31') {
  const rows =
    queryId === 'facts.shipment-latest'
      ? [{ latest_date: latest }]
      : queryId === 'facts.shipment'
        ? [
            {
              belong_base: '郑州',
              material_code: 'A',
              material_name: '产品A',
              series: '系列',
              product_item: '汤圆',
              month_order_qty: null,
              shipped: 310,
              prepped: 0,
              unprepped: 0,
              daily3: 10,
              average: 10,
              raw_average: 10,
              open: 100,
              inbound: 200,
              source_days: Number(parameters.cutoff.slice(8)),
              duplicate_days: 0,
              transfer_date: parameters.cutoff,
              transfer_rows: 1,
              transfer_in_plan_v1: null,
              transfer_in_plan_adj: null,
              transfer_out_plan_v1: null,
              transfer_out_plan_adj: null,
            },
          ]
        : queryId.endsWith('.count')
          ? [{ total: queryId === 'facts.shipment.count' ? 1 : 0 }]
          : [];
  return {
    rows:
      queryId === 'products.count'
        ? [{ total: 1 }]
        : queryId === 'products.detail'
          ? [
              {
                ...Object.fromEntries(
                  config.queries[queryId].columns.map((column) => [column, null]),
                ),
                stat_period: parameters.month,
                target_base: '郑州',
                material_code: 'A',
                material_name: '产品A',
                responsible_item: '汤圆',
                series: '系列',
                product_item: '汤圆',
                source_rows: 1,
              },
            ]
          : rows,
    returnedColumns:
      queryId === 'facts.shipment-latest' ? ['latest_date'] : config.queries[queryId].columns,
    configVersion: 'cutoff-fixture',
    rejectedColumns: [],
  };
}
async function create(frame, month = '2026-11', reference) {
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  if (reference) await dialog.getByLabel('参考版本', { exact: true }).selectOption(reference);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
}
const selected = (page) =>
  page.evaluate(() => {
    const state = window.readView().localDrafts;
    return state.drafts.find((row) => row.id === state.selected);
  });

async function reopenNovemberShipment(page, frame, snapshot) {
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), snapshot);
  await expect.poll(() => selected(page)).toMatchObject({ month: '2026-12' });
  await frame.getByLabel('评估月份选择').selectOption('2026-11');
  await frame.getByLabel('评估版本选择').selectOption(snapshot.localDrafts.selected);
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
}

test('new MPS versions discover the latest source date for their statistical month and export that synchronized cutoff', async (t) => {
  const { page, frame, calls } = await mpsPage(t, config, fixture, october);
  await create(frame);
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-31');
  assert.deepEqual(
    calls.find(
      (row) => row.queryId === 'facts.shipment-latest' && row.parameters.month === '2026-10-01',
    ).parameters,
    {
      month: '2026-10-01',
      month_end: '2026-10-31',
    },
  );
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(
    frame.getByRole('button', { name: '郑州 本月已发货 计算过程', exact: true }),
  ).toHaveText('310');
  assert.equal((await selected(page)).shipment.cutoff, '2026-10-31');
  assert.equal(
    calls.find((row) => row.queryId === 'facts.shipment').parameters.cutoff,
    '2026-10-31',
  );
  const waiting = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载发货与结存', exact: true }).click();
  assert.match(await mpsDownloadText(await (await waiting).path()), /2026-10-31,31,31,2026-10/);
});

test('an existing explicit cutoff survives restore while a new reference copy discovers its own latest date', async (t) => {
  let latest = '2026-10-31';
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => fixture(query, latest),
    october,
  );
  await create(frame);
  await expect(frame.getByLabel('数据截止日')).toHaveValue(latest);
  await frame.getByLabel('数据截止日').fill('2026-10-22');
  await expect.poll(async () => (await selected(page)).shipment.cutoff).toBe('2026-10-22');
  const snapshot = await page.evaluate(() => window.readView());
  const reads = calls.filter((row) => row.queryId === 'facts.shipment-latest').length;
  await page.evaluate((seed) => window.openAuthor('mps', 1200, seed), snapshot);
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-22');
  assert.equal(calls.filter((row) => row.queryId === 'facts.shipment-latest').length, reads);
  latest = '2026-10-30';
  await create(frame, '2026-11', 'local-2');
  await expect(frame.getByLabel('数据截止日')).toHaveValue(latest);
  await frame.getByLabel('评估版本选择').selectOption('local-2');
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-22');
});

test('a late source-date response cannot overwrite a manually selected cutoff', async (t) => {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const { frame, calls } = await mpsPage(
    t,
    config,
    async (query) => {
      if (query.queryId === 'facts.shipment-latest') await waiting;
      return fixture(query);
    },
    october,
  );
  await create(frame);
  await expect.poll(() => calls.some((row) => row.queryId === 'facts.shipment-latest')).toBe(true);
  await frame.getByLabel('数据截止日').fill('2026-10-22');
  release();
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-22');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect
    .poll(() => calls.find((row) => row.queryId === 'facts.shipment')?.parameters.cutoff)
    .toBe('2026-10-22');
});

test('switching versions cancels an older statistical-month date read', async (t) => {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    async (query) => {
      if (query.queryId === 'facts.shipment-latest' && query.parameters.month === '2026-10-01') {
        await waiting;
        return fixture(query, '2026-10-31');
      }
      return fixture(query, '2026-11-08');
    },
    october,
  );
  await create(frame);
  await expect.poll(() => calls.some((row) => row.queryId === 'facts.shipment-latest')).toBe(true);
  await page.clock.setFixedTime(new Date(november.time));
  await create(frame, '2026-12');
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-11-08');
  release();
  await expect.poll(async () => (await selected(page)).shipment.cutoff).toBe('2026-11-08');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect
    .poll(() => calls.find((row) => row.queryId === 'facts.shipment')?.parameters.cutoff)
    .toBe('2026-11-08');
});

for (const [name, latest] of [
  ['empty source', null],
  ['wrong-month source date', '2026-11-08'],
  ['invalid source date', '2026-10-32'],
  ['failed source read', 'failure'],
]) {
  test(`new MPS versions keep an unknown cutoff for ${name} instead of inventing a default`, async (t) => {
    const { frame } = await mpsPage(
      t,
      config,
      (query) => {
        if (query.queryId === 'facts.shipment-latest' && latest === 'failure')
          throw Error('SOURCE_UNAVAILABLE');
        return fixture(query, latest);
      },
      october,
    );
    await create(frame);
    const view = frame.getByRole('region', { name: '发货本地核对' });
    await expect(view.getByRole('alert')).toContainText(/日期|SOURCE_UNAVAILABLE/);
    await expect(frame.getByLabel('数据截止日')).toHaveValue('');
    await expect(frame.getByRole('button', { name: '同步实际发货', exact: true })).toBeDisabled();
  });
}

test('11月评估版本可按11月截止日读取实际发货并追踪公式', async (t) => {
  const { frame, calls } = await mpsPage(
    t,
    config,
    (query) =>
      fixture(query, query.parameters.month === '2026-11-01' ? '2026-11-16' : '2026-10-31'),
    november,
  );
  await create(frame);
  const cutoff = frame.getByLabel('数据截止日');
  const view = frame.getByRole('region', { name: '发货本地核对' });
  await expect(cutoff).toHaveValue('2026-11-16');
  await expect(cutoff).toHaveAttribute('max', '2026-11-18');
  await cutoff.fill('2026-11-15');
  await view.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(view).toContainText('2026-11-01 至 2026-11-15');
  await expect(view).toContainText('已过天数 15 天');
  await expect(view).toContainText('本月共计天数 30 天');
  const query = calls.find(
    (row) => row.queryId === 'facts.shipment' && row.parameters.cutoff === '2026-11-15',
  );
  assert.equal(query.parameters.month, '2026-11-01');
  assert.equal(query.parameters.cutoff, '2026-11-15');
  assert.equal(query.parameters.recent_start, '2026-11-13');
  const result = view.getByRole('button', { name: '郑州 本月预测量 计算过程', exact: true });
  await expect(result).toHaveText('620');
  await result.click();
  await expect(frame.getByRole('dialog', { name: /计算过程/ })).toContainText('620');
});

test('当月发货可查看且能取得并保留上月计算快照', async (t) => {
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) =>
      fixture(query, query.parameters.month === '2026-10-01' ? '2026-10-31' : '2026-11-16'),
    { ...november, startAtShipment: true },
  );
  await create(frame);
  const view = frame.getByRole('region', { name: '发货本地核对' });
  await expect(view.getByLabel('数据截止日')).toHaveValue('2026-11-16');
  const heading = view.locator('.dc-page-head');
  await expect(heading.getByLabel('数据截止日')).toBeVisible();
  await expect(heading.getByLabel('发货数据来源')).toBeVisible();
  await expect(heading.getByRole('button', { name: '同步实际发货' })).toBeVisible();
  const infoButton = heading.getByRole('button', { name: '页面说明', exact: true });
  const info = heading.locator('[popover][aria-label="页面说明"]');
  await expect(info).toBeHidden();
  await expect(view.getByRole('status', { name: '计算快照状态' })).toHaveCount(0);
  await infoButton.hover();
  await expect(info).toBeVisible();
  await expect(infoButton).toHaveAttribute('aria-expanded', 'true');
  await expect(info).toContainText('当前展示月 26-11');
  await expect(info).toContainText('评估所需统计基月 26-10');
  await expect(info).toContainText('2026-10-31 快照已进入评估');
  await page.keyboard.press('Escape');
  await expect(info).toBeHidden();
  await infoButton.press('Enter');
  await expect(info).toBeVisible();
  await page.keyboard.press('Escape');
  const refresh = frame.locator('.dc-page-head').getByRole('button', { name: '刷新', exact: true });
  await expect(view.getByRole('button', { name: /读取.*计算快照/ })).toHaveCount(0);
  const refreshStart = calls.length;
  await refresh.click();
  await expect(view.getByLabel('数据截止日')).toHaveValue('2026-10-31');
  await expect(info).toContainText('已进入评估');
  await expect
    .poll(async () => (await selected(page)).shipment.calculationCutoff)
    .toBe('2026-10-31');
  const refreshQueries = calls.slice(refreshStart).map(({ queryId }) => queryId);
  assert.ok(refreshQueries.includes('facts.shipment-latest'));
  assert.ok(refreshQueries.includes('facts.shipment'));
  assert.ok(
    refreshQueries.every((queryId) => /^facts\.shipment(?:[.-]|$)/.test(queryId)),
    refreshQueries.join(', '),
  );
  await view.getByLabel('数据截止日').fill('2026-11-16');
  await view.getByRole('button', { name: '同步实际发货', exact: true }).click();
  await expect(view).toContainText('当前展示月 26-11');
  await expect(info).toContainText('2026-10-31 快照已进入评估');
  assert.ok(
    calls.some((row) => row.queryId === 'facts.shipment' && row.parameters.cutoff === '2026-10-31'),
  );
});

test('重读失败清除旧快照，恢复页面后按保存的统计基月截止日自动取数', async (t) => {
  let fail = false;
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      if (fail && query.queryId === 'facts.shipment-latest') throw Error('BASE_MONTH_UNAVAILABLE');
      return fixture(query, query.parameters.month === '2026-10-01' ? '2026-10-31' : '2026-11-16');
    },
    november,
  );
  await create(frame);
  const view = frame.getByRole('region', { name: '发货本地核对' });
  const status = view.getByRole('status', { name: '计算快照状态' });
  const info = view.locator('[popover][aria-label="页面说明"]');
  await expect(view.getByLabel('数据截止日')).toHaveValue('2026-11-16');
  const read = frame.locator('.dc-page-head').getByRole('button', { name: '刷新', exact: true });
  await read.click();
  await expect(info).toContainText('已进入评估');
  await view.getByLabel('数据截止日').fill('2026-11-16');
  fail = true;
  await read.click();
  await expect(status).toContainText('读取失败');
  await expect(status).toContainText('已失效');
  const saved = await page.evaluate(() => window.readView());
  const octoberReads = () =>
    calls.filter(
      (entry) => entry.queryId === 'facts.shipment' && entry.parameters.cutoff === '2026-10-31',
    ).length;
  const beforeRestore = octoberReads();
  await reopenNovemberShipment(page, frame, saved);
  await expect(info).toContainText('2026-10-31 快照已进入评估');
  assert.equal(octoberReads(), beforeRestore + 1);
  await expect(view.getByLabel('数据截止日')).toHaveValue('2026-11-16');
  assert.equal((await selected(page)).shipment.calculationCutoff, '2026-10-31');
});

test('未到数的当日保持待补，未来评估月不读取未来实际发货', async (t) => {
  const { frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      const data = fixture(query, null);
      if (query.queryId === 'facts.shipment.count') data.rows = [{ total: 0 }];
      if (query.queryId === 'facts.shipment') data.rows = [];
      return data;
    },
    november,
  );
  await create(frame);
  const view = frame.getByRole('region', { name: '发货本地核对' });
  const cutoff = view.getByLabel('数据截止日');
  await expect(view.getByRole('alert')).toContainText('暂无可用发货日期');
  await expect(cutoff).toHaveValue('');
  await cutoff.fill('2026-11-19');
  await expect(cutoff).toHaveValue('');
  await cutoff.fill('2026-11-18');
  await view.getByText('发货与库存异常报告', { exact: true }).click();
  await expect(view).toContainText('该取数区间没有库存日报记录');
  await expect(view).toContainText('2026-11-01 至 2026-11-18');
  const count = calls.filter((row) => row.queryId === 'facts.shipment-latest').length;
  await create(frame, '2027-01');
  await expect(cutoff).toBeDisabled();
  await expect(view).toContainText('该评估版本尚无可选截止日');
  assert.equal(calls.filter((row) => row.queryId === 'facts.shipment-latest').length, count);
  await frame.locator('.ap-page-tab').filter({ hasText: '产能评估与缺口' }).click();
  await expect(frame.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
});

test('旧草稿跨月切换后可恢复原截止日的人工调整', async (t) => {
  const { page, frame } = await mpsPage(t, config, (query) => fixture(query, null), november);
  await create(frame);
  const oldDraft = await page.evaluate(() => window.readView());
  const draft = oldDraft.localDrafts.drafts.find((row) => row.id === oldDraft.localDrafts.selected);
  const values = { '["郑州","A"]': { value: 77, source: '本地调整', previous: 50 } };
  draft.shipment = { cutoff: '2026-10-22', activeSource: 'business', values };
  await reopenNovemberShipment(page, frame, oldDraft);
  const cutoff = frame.getByLabel('数据截止日');
  await expect(cutoff).toHaveValue('2026-10-22');
  await cutoff.fill('2026-11-16');
  await expect.poll(async () => (await selected(page)).shipment.values).toEqual({});
  const saved = await page.evaluate(() => window.readView());
  await reopenNovemberShipment(page, frame, saved);
  await expect(cutoff).toHaveValue('2026-11-16');
  await cutoff.fill('2026-10-22');
  await expect.poll(async () => (await selected(page)).shipment.values).toEqual(values);
  assert.equal(await page.evaluate(() => window.peerDraft), '历史草稿，请保留。');
});

test('an absent daily snapshot cannot supply zeros to the assessment and recovery keeps real zeros', async (t) => {
  const latest = '2026-10-30';
  const { page, frame } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query, latest);
      if (query.queryId === 'facts.shipment') {
        const available = query.parameters.cutoff === latest;
        Object.assign(result.rows[0], {
          raw_average: null,
          average: 0,
          month_order_qty: available ? 0 : null,
          source_days: 30,
        });
      }
      return result;
    },
    october,
  );
  await create(frame);
  const date = frame.getByLabel('数据截止日');
  const sync = frame.getByRole('button', { name: '同步实际发货', exact: true });
  await expect(date).toHaveValue(latest);
  await date.fill('2026-10-31');
  await sync.click();
  await expect(
    frame.getByRole('alert').filter({ hasText: '2026-10-31 暂无库存日报' }),
  ).toContainText(latest);
  await expect(date).toHaveValue('2026-10-31');
  await expect(
    frame.getByRole('button', { name: '全国合计 本月已发货 计算过程', exact: true }),
  ).toHaveText('待定');
  await frame.getByRole('button', { name: '读取最新可用日期' }).click();
  await expect(date).toHaveValue(latest);
  await sync.click();
  await expect(
    frame.getByRole('button', { name: '全国合计 月下单量 计算过程', exact: true }),
  ).toHaveText('0');
  assert.equal((await selected(page)).shipment.cutoff, latest);
});

test('清单外六列按基地和产品汇总，搜索不改变范围，下载可与清单内逐列核对', async (t) => {
  const { page, frame } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query);
      if (query.queryId === 'facts.shipment.count') result.rows = [{ total: 4 }];
      if (query.queryId === 'facts.shipment') {
        const inside = result.rows[0];
        Object.assign(inside, {
          month_order_qty: 90,
          prepped: 4,
          unprepped: 2,
          transfer_in_plan_v1: 19,
          transfer_out_plan_v1: 7,
        });
        result.rows.push(
          {
            ...inside,
            material_code: 'B',
            shipped: 27.55,
            month_order_qty: 100,
            prepped: 14,
            unprepped: 27,
            average: 3.5,
            open: 120,
            open_date: '2026-10-29',
            transfer_in_plan_adj: 0,
            transfer_out_plan_adj: 13,
          },
          {
            ...inside,
            belong_base: '西南',
            source_days: 0,
            open: 0,
            inbound: 0,
            shipped: 0,
            month_order_qty: 1200,
            average: 0.125,
            transfer_in_plan_v1: 18.25,
            transfer_out_plan_v1: 0,
          },
          { ...inside, belong_base: 'ODM' },
        );
      }
      return result;
    },
    october,
  );
  await create(frame);
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-31');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  const note = frame.getByText(/筛选前，清单外 2 条基地产品记录/);
  for (const metric of [
    '期初可用库存 120',
    '本月生产入库 200',
    '本月已发货 27.55',
    '月下单量 1,300',
    '已备 18',
    '未备 29',
    '近30天日均发货 3.625 件/天',
    '调入计划 18.25',
    '调出计划 13',
  ])
    await expect(note).toContainText(metric);
  for (const [label, value] of [
    ['本月已发货', '310'],
    ['月初 1 号库存', '100'],
    ['月下单量', '90'],
    ['已备', '4'],
    ['未备', '2'],
    ['近 30 天日均发货', '10'],
    ['调入计划', '19'],
    ['调出计划', '7'],
  ])
    await expect(
      frame.getByRole('button', { name: '全国合计 ' + label + ' 计算过程', exact: true }),
    ).toHaveText(value);
  const unfiltered = await note.textContent();
  await frame.getByLabel('搜索发货单品').fill('B');
  await expect(frame.getByText('主表中没有匹配的单品')).toBeVisible();
  await expect(note).toHaveText(unfiltered);
  const waiting = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载发货与结存', exact: true }).click();
  const path = await (await waiting).path();
  const outside = await mpsDownloadText(path, '清单外库存');
  assert.match(outside, /月下单量,已备,未备,近30天日均发货,调入计划,调出计划/);
  assert.match(outside, /郑州,B,.*120,2026-10-29,100,14,27,3.5,0,13,/);
  assert.match(outside, /西南,A,.*1200,4,2,0.125,18.25,0,/);
  assert.doesNotMatch(outside, /郑州,A,|ODM,/);
  assert.doesNotMatch(await mpsDownloadText(path, '基地SKU明细'), /郑州,B,|西南,A,/);
});

test('清单外零值保留，任一行缺数时仅该列待核，导出不补零', async (t) => {
  const { page, frame } = await mpsPage(
    t,
    config,
    (query) => {
      const result = fixture(query);
      if (query.queryId === 'facts.shipment.count') result.rows = [{ total: 3 }];
      if (query.queryId === 'facts.shipment') {
        const row = result.rows[0];
        result.rows.push(
          { ...row, material_code: 'B', month_order_qty: 20, unprepped: 7 },
          {
            ...row,
            material_code: 'C',
            plan_conflicts: 3,
            unprepped: null,
            average: null,
            transfer_out_qty: null,
          },
        );
      }
      return result;
    },
    october,
  );
  await create(frame);
  await expect(frame.getByLabel('数据截止日')).toHaveValue('2026-10-31');
  await frame.getByRole('button', { name: '同步实际发货', exact: true }).click();
  const note = frame.getByText(/清单外 2 条基地产品记录/);
  for (const metric of [
    '月下单量 待核',
    '已备 0',
    '未备 待核',
    '近30天日均发货 待核',
    '调入计划 0',
    '调出计划 待核',
  ])
    await expect(note).toContainText(metric);
  const waiting = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载发货与结存', exact: true }).click();
  const path = await (await waiting).path();
  assert.match(await mpsDownloadText(path, '清单外库存'), /郑州,C,.*待核,0,待核,待核,0,待核,/);
});
