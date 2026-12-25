import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SalesPlanDashboard } from './src/company/sales-plan-dashboard.tsx';
      createRoot(document.querySelector('#app')).render(<SalesPlanDashboard />);
    `,
  },
  loader: { '.css': 'text' },
  outfile: 'sales-dashboard.js',
  format: 'iife',
  platform: 'browser',
  bundle: true,
  write: false,
});

test('age details read the selected warehouse and SKU at the compact snapshot date', async () => {
  const { outputFiles } = await build({
    entryPoints: ['business/shared/sales-plan-dashboard-data.ts'],
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  });
  const { readSalesPlanDashboard } = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  );
  const config = JSON.parse(await readFile('business/inventory-fc/sql.config.json', 'utf8'));
  const details = await readSalesPlanDashboard(
    config,
    {
      section: 'age-batches',
      asOf: '2026-12-25',
      warehouse: 'A030',
      orderNo: '10000075',
      page: 1,
      pageSize: 10,
      cycleDays: 7,
      search: '',
      filter: '',
    },
    {
      signal: new AbortController().signal,
      execute: async (request, { queryId }) => {
        assert.equal(queryId, 'branch-batches.page');
        assert.deepEqual(request.parameters, {
          gea_p1: 'A030',
          gea_p2: '10000075',
          gea_p3: '20261225',
          gea_p4: 10,
          gea_p5: 0,
        });
        return {
          rows: [
            {
              warehouse_code: 'A030',
              sku: '10000075',
              production_date: '2026-11-25',
              quantity: 11,
              available_qty: 0,
              page_row_present: 1,
              page_scope_total: 1,
            },
          ],
          returnedColumns: config.queries[queryId].resultColumns,
          rejectedColumns: [],
        };
      },
    },
  );
  assert.equal(details.total, 1);
  assert.equal(details.rows[0].quantity, 11);
});

test('sales dashboard uses the selected warehouse and live pages without showing another warehouse or demo values', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const calls = [];
  await page.route('https://sales-dashboard.test/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta charset="utf-8"><div id="app"></div>',
      });
    const input = route.request().postDataJSON();
    calls.push(input);
    const rows =
      input.section === 'warehouses'
        ? [
            { warehouse_code: 'A030', warehouse_name: '南昌分仓' },
            { warehouse_code: 'A190', warehouse_name: '贵阳分仓' },
          ]
        : input.section === 'current-orders'
          ? [
              {
                order_no: input.warehouse + '-订单-' + (input.page ?? 1),
                customer_code: 'C52',
                customer_name: '当前客户',
                allocated: 0,
              },
            ]
          : input.section === 'current-lines'
            ? [{ sku: 'A1', material_name: '订单产品', demand: 77 }]
            : [];
    const summary =
      input.section === 'stock-overview'
        ? {
            total_qty: input.warehouse === 'A030' ? 4256 : 1155,
            available_qty: 848,
            average_age: 17,
            aging_count: 7,
            aging_qty: 26,
            overstock_count: 5,
            overstock_qty: 31,
            ...(input.warehouse === 'A190' && input.cycleDays === 7
              ? {
                  turnover_row_count: 14,
                  forecast_turnover_days: 12,
                  urgent_replenishment_count: 1,
                  urgent_replenishment_qty: 22,
                }
              : {}),
          }
        : input.section === 'operations'
          ? { jfjsl: 0.78, kwfhl: 0, fc_act_dl_qty: 12710 }
          : input.section === 'stock-plan' && input.cycleDays === 7
            ? { urgent_replenishment_count: 3, urgent_replenishment_qty: 44 }
            : null;
    return route.fulfill({
      json:
        input.section === 'plan' && input.warehouse === 'A030'
          ? { ok: false, message: '当前角色无月度计划读取权限' }
          : {
              ok: true,
              value: {
                rows,
                summary,
                priorSummary:
                  input.section === 'operations'
                    ? { fc_act_dl_qty: 54321 }
                    : input.section === 'plan'
                      ? { fc_act_dl_qty: 67890 }
                      : undefined,
                movementSummary:
                  input.section === 'plan' ? { outgoing_qty: 205, incoming_qty: 190 } : undefined,
                periodOrderSummary:
                  input.section === 'current-orders' && input.warehouse === 'A190'
                    ? {
                        fulfillment_rate: 0.92,
                        fulfillment_order_quantity: 100,
                        fulfillment_shipped_quantity: 92,
                        shipped: 113,
                      }
                    : undefined,
                total:
                  input.section === 'current-orders'
                    ? 25
                    : input.section === 'urgent-overview'
                      ? 2
                      : rows.length,
                tableSummary:
                  input.section === 'urgent-overview' ? { recommended_qty: 11 } : undefined,
                snapshotDate: input.section === 'stock-overview' ? '2026-12-07' : input.asOf,
              },
            },
    });
  });
  await page.goto('https://sales-dashboard.test/');
  await page.addStyleTag({
    content: bundle.outputFiles.find((file) => file.path.endsWith('.css')).text,
  });
  await page.addScriptTag({
    content: bundle.outputFiles.find((file) => file.path.endsWith('.js')).text,
  });
  const arrows = page.locator('.sales-plan-toolbar .sales-plan-chevron');
  await expect(arrows).toHaveCount(3);
  for (const arrow of await arrows.all()) {
    const trigger = arrow.locator('..');
    for (const expanded of [false, true]) {
      await expect(trigger).toHaveAttribute('aria-expanded', String(expanded));
      const offset = await arrow.evaluate((el) => {
        const icon = el.getBoundingClientRect();
        const box = el.parentElement.getBoundingClientRect();
        const mark = getComputedStyle(el, '::before');
        return [
          Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2),
          Math.abs(parseFloat(mark.marginTop) - parseFloat(mark.marginBottom)),
          mark.clipPath,
        ];
      });
      assert.ok(offset[0] <= 0.5 && offset[1] <= 0.5 && offset[2] !== 'none');
      if (!expanded) await trigger.click();
      else await page.keyboard.press('Escape');
    }
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(page.getByText('4,256件', { exact: true })).toBeVisible();
  await expect(page.getByText('78%', { exact: true })).toBeVisible();
  await expect(page.getByText('0%', { exact: true })).toBeVisible();
  const cross = page.locator('.sales-plan-warehouse');
  await expect(cross.locator(':scope > dl dd')).toHaveText([
    '—',
    '—',
    '—',
    '—',
    '12,710 件',
    '54,321 件',
  ]);
  await expect(cross).toContainText('暂不能计算占比');
  const toggle = cross.locator('summary');
  await expect(cross.getByText('12,710 件', { exact: true })).toBeVisible();
  await toggle.click();
  await expect(cross.getByText(/客户过仓明细尚未接入/)).toBeVisible();
  await toggle.press('Enter');
  await expect(cross.getByText(/客户过仓明细尚未接入/)).toBeHidden();
  await expect(cross.getByText('54,321 件', { exact: true })).toBeVisible();
  await toggle.click();
  await expect(page.getByRole('button', { name: /紧急补货预警.*3.*SKU.*44.*件/ })).toBeVisible();
  await expect(page.getByText(/当前角色无月度计划读取权限/)).toBeVisible();
  await expect(page.getByRole('button', { name: /大日期产品追踪.*7.*SKU.*26.*件/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /滞库风险预警.*5.*SKU.*31.*件/ })).toBeVisible();
  assert.equal(calls.filter((call) => call.section === 'stock-overview').length, 1);
  assert.equal(calls.filter((call) => call.section === 'operations').length, 1);
  assert.ok(calls.every((call) => !['prior-operations', 'urgent-overview'].includes(call.section)));
  assert.ok(calls.every((call) => call.section !== 'age'));
  await page.getByRole('button', { name: /大日期产品追踪/ }).click();
  await expect
    .poll(() =>
      calls.some(
        (call) => call.section === 'age' && call.filter === 'aging' && call.asOf === '2026-12-07',
      ),
    )
    .toBe(true);
  await page.getByRole('button', { name: '分仓 南昌分仓', exact: true }).click();
  await page.getByRole('option', { name: '贵阳分仓' }).click();
  await expect(page.getByText('1,155件', { exact: true })).toBeVisible();
  await expect(page.getByText('4,256件', { exact: true })).toHaveCount(0);
  await expect(page.getByText('67,890 件', { exact: true })).toBeVisible();
  await expect(page.getByText('92%', { exact: true })).toBeVisible();
  await expect(page.getByText('113 件', { exact: true })).toBeVisible();
  await expect(page.getByText('8 件', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '当前订单明细表' })).toBeVisible();
  await expect(page.getByRole('button', { name: /紧急补货预警.*1.*SKU.*22.*件/ })).toBeVisible();
  assert.deepEqual(
    calls
      .filter((call) => call.warehouse === 'A190')
      .map((call) => call.section)
      .sort(),
    ['current-orders', 'plan', 'stock-overview', 'turnover-categories'],
  );
  await expect(page.getByText('A190-订单-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.getByText('A190-订单-2', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '展开', exact: true }).click();
  await expect(page.getByText('订单产品', { exact: true })).toBeVisible();
  assert.ok(
    calls.some(
      (call) =>
        call.section === 'current-lines' &&
        call.warehouse === 'A190' &&
        call.orderNo === 'A190-订单-2' &&
        call.customerCode === 'C52',
    ),
  );
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.section === 'stock-overview' &&
          call.warehouse === 'A190' &&
          typeof call.freshAfter === 'number',
      ),
    )
    .toBe(true);
  await expect(page.getByText(/示例客户|演示快照/)).toHaveCount(0);
  await page.getByRole('button', { name: '补货周期 7天', exact: true }).click();
  await page.getByRole('option', { name: '14天' }).click();
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('button', { name: /紧急补货预警.*2.*SKU.*11.*件/ })).toBeVisible();
  assert.ok(
    calls.some(
      (call) =>
        call.section === 'urgent-overview' && call.cycleDays === 14 && call.warehouse === 'A190',
    ),
  );
  await page.setViewportSize({ width: 500, height: 850 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('sales list filters are scoped, selection spans pages and export stops on partial reads', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1420, height: 960 } });
  page.setDefaultTimeout(5000);
  const calls = [];
  let incomplete = false;
  let restockMode = 'single';
  let planCount = 1;
  let transfer = 3900;
  await page.route('https://sales-dashboard.test/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta charset="utf-8"><div id="app"></div>',
      });
    const input = route.request().postDataJSON();
    calls.push(input);
    const { section, warehouse, orderNo, page = 1, pageSize = 10 } = input;
    let rows = [],
      total,
      summary;
    if (section === 'warehouses') rows = [{ warehouse_code: 'A030', warehouse_name: '南昌分仓' }];
    if (section === 'turnover-categories')
      rows = ['汤圆', '水饺', '面点', '调理肉制品', '馄饨', '饼类', '休闲'].map((category, i) => ({
        category,
        review: 11 - i,
        forecast: 10 - i,
        targetInventory: 90 + i * 5,
        targetDaily: 10,
      }));
    if (section === 'stock-overview')
      summary = {
        total_qty: 4256,
        available_qty: 848,
        average_age: 17,
        turnover_row_count: 3,
        forecast_turnover_days: 9,
        historical_turnover_days: 10,
        target_turn_qty: 90,
        target_turn_daily: 10,
        urgent_replenishment_count: 3,
        urgent_replenishment_qty: 0,
        aging_count: 7,
        aging_qty: 26,
        overstock_count: 5,
        overstock_qty: 31,
      };
    if (section === 'plan') summary = { jfjsl: 0.91, kwfhl: 0, ccfje: 1906, ysfje: 7046 };
    if (section === 'current-orders') {
      total = 51;
      summary = { scope_demand: 612, scope_shortage: 51, scope_allocated: 510 };
      const offset = (page - 1) * pageSize;
      rows = Array.from({ length: Math.min(total - offset, pageSize) }, (_, i) => ({
        warehouse_code: warehouse,
        warehouse_name: '南昌分仓',
        order_no: 'SO-' + (1001 + offset + i),
        customer_code: 'C1',
        customer_name: '示例客户',
        demand: 12,
        allocated: 10,
        remaining: 2,
        shortage: 1,
        sku_count: 1,
        order_status: '缺口',
        created_at: '2026-12-21',
      }));
    }
    if (section === 'current-lines') {
      total = incomplete ? 2 : 1;
      rows = [
        {
          warehouse_code: warehouse,
          order_no: orderNo,
          customer_code: 'C1',
          sku: 'T1',
          material_name: '=TEST',
          demand: 12,
          allocated: 10,
          remaining: 2,
          shortage: 1,
        },
      ];
    }
    if (section === 'age')
      rows = [
        {
          material_code: '100001',
          material_name: '黑芝麻汤圆',
          product_tag: '常规',
          risk_current: 5,
          warning: '预警',
          product_categ_name: '汤圆',
          warehouse_name: '南昌分仓',
          total_qty: 86,
          age_weight_qty: 96,
          unknown_age_qty: 4,
          age0_30: 50,
          age31_60: 26,
          age60_89: 15,
          age90_plus: 5,
        },
        ...(!input.ageBand
          ? [
              {
                material_code: '10000075',
                product_tag: null,
                warning: '正常',
                risk_current: 0,
                total_qty: 3,
                age_weight_qty: 11,
                unknown_age_qty: 0,
                age31_60: 11,
              },
            ]
          : []),
      ];
    if (section === 'age-batches' && orderNo === '10000075')
      rows = [{ production_date: '2026-11-25', quantity: 11, available_qty: 0 }];
    if (section === 'replenishment' && restockMode !== 'single') {
      total = 51;
      const offset = (page - 1) * pageSize;
      rows = Array.from({ length: Math.min(pageSize, total - offset) }, (_, i) => {
        const n = offset + i;
        return {
          warehouse_code: warehouse,
          sku: 'SP' + (n + 100),
          recommended_qty: 50 - n,
          inventory_qty: n === 1 ? null : n,
          daily_plan: 12.3,
          urgent: 0,
          current_order_shortage: 4,
          open_transfer_reported_qty: n === 50 ? 62 : 0,
          period_current_transfer: null,
        };
      });
    } else if (section === 'replenishment')
      rows = [
        {
          sku: '100001',
          material_name: '黑芝麻汤圆',
          warehouse_name: '南昌分仓',
          inventory_qty: 110,
          available_qty: 80,
          occupied_qty: 30,
          current_order_demand: 140,
          current_order_shortage: 30,
          recommended_qty: 40,
        },
      ];
    return route.fulfill({
      json: {
        ok: true,
        value: {
          rows,
          total: total ?? rows.length,
          summary,
          snapshotDate:
            section === 'replenishment' && page === 2 && restockMode === 'changed'
              ? '2026-01-01'
              : input.asOf,
          ...(section === 'plan'
            ? {
                movementSummary: { outgoing_qty: 1818, incoming_qty: 1878 },
                tableSummary: {
                  plan_row_count: planCount,
                  period_current_transfer: transfer,
                  period_current_out: 3100,
                },
                priorSummary: { fc_act_dl_qty: 54321 },
              }
            : {}),
          ...(section === 'current-orders'
            ? {
                periodOrderSummary: {
                  fulfillment_rate: 0.98,
                  fulfillment_order_quantity: 100,
                  fulfillment_shipped_quantity: 98,
                  shipped: 98,
                },
              }
            : {}),
        },
      },
    });
  });
  await page.goto('https://sales-dashboard.test/');
  for (const f of bundle.outputFiles)
    if (f.path.endsWith('.css')) await page.addStyleTag({ content: f.text });
    else await page.addScriptTag({ content: f.text });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  await expect(page.locator('.sales-plan-bars li')).toHaveCount(21);
  const cards = page.locator('.sales-plan-order');
  await expect(cards.first().locator('dt')).toHaveText(['下单量', '发货量', '缺货量']);
  await expect(cards.last().locator('dt')).toHaveText(['下单量', '备货量', '缺货量']);
  await expect(cards.last().locator('dd')).toHaveText(['612 件', '561 件', '51 件']);
  await button('未开订单满足率指标说明').click();
  await expect(page.getByRole('dialog')).toContainText('逐行核定');
  await page.keyboard.press('Escape');
  await expect(page.locator('.sales-plan-risk .sales-plan-status')).toHaveText([
    '严重',
    '预警',
    '预警',
  ]);
  await expect(page.locator('.sales-plan-turnover .sales-plan-value')).toHaveCount(3);
  await page.getByLabel(/选择订单 SO-1001/).check();
  await button('下一页').click();
  await page.getByLabel(/选择订单 SO-1011/).check();
  await expect(page.getByText('已选 2 个订单')).toBeVisible();
  const download = page.waitForEvent('download');
  await button('导出已选明细').click();
  const stream = await (await download).createReadStream();
  let csv = '';
  for await (const chunk of stream) csv += chunk.toString();
  assert.ok(csv.includes('SO-1001') && csv.includes('SO-1011') && csv.includes("'=TEST"));
  assert.equal(csv.split('\r\n').length, 3);
  await button('全选筛选结果').click();
  await expect(page.getByText('已选 51 个订单')).toBeVisible();
  assert.ok(calls.some((c) => c.pageSize === 50 && c.page === 2 && c.warehouse === 'A030'));
  await button('清空筛选').click();
  await expect(page.getByText('已选 0 个订单')).toBeVisible();
  incomplete = true;
  let downloaded = false;
  page.on('download', () => {
    downloaded = true;
  });
  await button('导出全部明细').click();
  await expect(page.getByRole('alert')).toContainText('数据不完整');
  assert.equal(downloaded, false);
  await tab('当前订单').press('End');
  await expect(tab('货龄结构')).toBeFocused();
  await expect(tab('当前订单')).toHaveAttribute('aria-selected', 'true');
  await tab('货龄结构').press('Enter');
  const age = page.locator('.sales-plan-age-table');
  await expect(age.locator('td[data-column="warning"]')).toHaveText(['预警', '正常']);
  await expect(age.locator('td[data-column="product_tag"]')).toHaveText(['常规', '暂无标签']);
  await expect(age.locator('td[data-column="age_advice"]')).toHaveText([
    '优先消化高货龄批次',
    '按先进先出执行',
  ]);
  await expect(age.locator('td[data-column="batch_stock"]')).toHaveText(['100', '11']);
  await expect(age.getByText('11 / 100.0%')).toBeVisible();
  await age.getByRole('button', { name: '展开', exact: true }).last().click();
  const batches = page.getByRole('table', { name: '库存批次明细' });
  await expect(batches.locator('td')).toHaveText(['2026-11-25', '11', '0']);
  await expect(batches.locator('th[scope="col"]')).toHaveCount(3);
  await age.getByRole('button', { name: '收起', exact: true }).click();
  await page.getByLabel('60–89 天', { exact: true }).check();
  await page.getByLabel('90 天及以上', { exact: true }).check();
  await expect.poll(() => calls.findLast((c) => c.section === 'age')?.ageBand).toBe('60-90,90+');
  await expect(page.getByText('15 / 15.0%')).toBeVisible();
  await expect(page.getByText('50 / 50.0%')).toBeVisible();
  await expect(page.getByText('26 / 26.0%')).toBeVisible();
  for (const [name, id] of [
    ['货龄结构', '100001'],
    ['当前订单', 'SO-1001'],
    ['产品补货计划', '100001'],
  ]) {
    await tab(name).click();
    const trigger = button('派发任务').first();
    await trigger.click();
    const modal = page.getByRole('dialog');
    await expect(modal).toContainText(id);
    await expect(modal).toContainText('南昌分仓');
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  }
  await tab('产品补货计划').click();
  await button('紧急 SKU').click();
  await page.getByLabel('需补货', { exact: true }).check();
  await page.getByLabel('有业务', { exact: true }).check();
  await expect
    .poll(
      () =>
        calls.filter(
          (c) =>
            c.section === 'replenishment' &&
            c.filter === 'shortage' &&
            c.neededOnly &&
            c.businessOnly,
        ).length,
    )
    .toBe(1);
  await expect(page.getByText('黑芝麻汤圆')).toBeVisible();
  await page.getByRole('button', { name: /紧急补货预警.*点击核对缺口/ }).click();
  await expect(button('紧急 SKU')).toHaveAttribute('aria-pressed', 'true');
  restockMode = 'changed';
  await button('清空筛选').click();
  const table = page.locator('.sales-plan-replenishment-table');
  const top = table.locator('tbody tr:first-child');
  await expect(top).toContainText('SP100');
  await expect(table.locator('th')).toHaveCount(40);
  await expect(table.locator('[aria-sort]')).toContainText('建议补货量');
  await button('现存量').click();
  await expect(page.getByRole('alert')).toContainText('快照已变化');
  await expect(top).toContainText('SP100');
  restockMode = 'ready';
  await button('现存量').click();
  await expect(top).toContainText('SP150');
  await expect(page.getByText('请选择分仓', { exact: true })).toHaveCount(0);
  await expect(top.locator('[data-column="urgent"]')).toHaveText('是');
  await expect(top).toContainText('缺货 4 件，调拨中 62 件');
  await expect(top).toContainText('未查到有效调拨计划');
  await expect(top.locator('[data-column="daily_plan"]')).toHaveText('12.3');
  await button('现存量').press('Enter');
  await expect(table.locator('[aria-sort]')).toHaveAttribute('aria-sort', 'ascending');
  await expect(top).toContainText('SP100');
  const exported = page.waitForEvent('download');
  await button('导出 CSV').click();
  const payload = await (await exported).createReadStream();
  let restockCsv = '';
  for await (const part of payload) restockCsv += part.toString();
  assert.equal(restockCsv.split('\r\n').length, 52);
  assert.ok(restockCsv.split('\r\n').at(-1).startsWith('"SP101"'));
  await button('列设置（39 / 39）').click();
  const columns = page.getByRole('dialog', { name: '补货计划列设置' });
  await expect(columns.getByLabel('产品编码')).toBeDisabled();
  await columns.getByLabel('产品名称').uncheck();
  await expect(table.locator('th')).toHaveCount(39);
  await button('显示全部').click();
  await button('完成').click();
  await expect(columns).toBeHidden();
  await expect(table.locator('th')).toHaveCount(40);
  for (const [n, t, reason] of [
    [0, 0, '未查到本月计划'],
    [1, null, '调拨计划量缺失'],
    [1, 0, '调拨计划为 0'],
  ]) {
    planCount = n;
    transfer = t;
    await button('刷新').click();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
  }
  transfer = 1500;
  await button('刷新').click();
  await expect(page.getByText(/入库进度 125.2%/)).toBeVisible();
  await expect(page.getByText(/调拨计划量缺失/)).toHaveCount(0);
  for (const width of [412, 900, 1160, 1280, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(
      await page.locator('.sales-plan-turnover .sales-plan-metric').evaluateAll(
        (nodes) =>
          nodes.length === 3 &&
          nodes.every((card) => {
            const box = card.getBoundingClientRect();
            return [...card.querySelectorAll('.sales-plan-value span, .sales-plan-bars li')].every(
              (el) =>
                el.getBoundingClientRect().right <= box.right + 1 &&
                el.scrollWidth <= el.clientWidth + 1,
            );
          }),
      ),
      String(width),
    );
  }
  await page.setViewportSize({ width: 412, height: 850 });
  for (const title of ['产品补货计划', '货龄结构', '当前订单']) {
    await tab(title).click();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      title,
    );
  }
});
