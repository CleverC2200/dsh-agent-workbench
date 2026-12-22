import assert from 'node:assert/strict';
import test from 'node:test';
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
          ? { jfjsl: 0.78, kwfhl: 0 }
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
  await expect(page.getByText('54,321 件', { exact: true })).toBeVisible();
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
      rows = ['汤圆', '水饺', '面点'].map((category, i) => ({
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
        urgent_replenishment_qty: 44,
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
          risk_current: '预警',
          product_categ_name: '汤圆',
          warehouse_name: '南昌分仓',
          total_qty: 100,
          age0_30: 50,
          age31_60: 30,
          age60_89: 15,
          age90_plus: 5,
        },
      ];
    if (section === 'replenishment')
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
          snapshotDate: input.asOf,
          ...(section === 'plan'
            ? {
                movementSummary: { outgoing_qty: 1818, incoming_qty: 1878 },
                tableSummary: {
                  plan_row_count: 1,
                  period_current_transfer: 3900,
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
  await expect(page.locator('.sales-plan-bars li')).toHaveCount(9);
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
  await page.getByLabel('60–89 天', { exact: true }).check();
  await page.getByLabel('90 天及以上', { exact: true }).check();
  await expect.poll(() => calls.findLast((c) => c.section === 'age')?.ageBand).toBe('60-90,90+');
  await expect(page.getByText('15 / 15.0%')).toBeVisible();
  await expect(page.getByText('50 / 50.0%')).toBeVisible();
  await expect(page.getByText('30 / 30.0%')).toBeVisible();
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
  await page.setViewportSize({ width: 412, height: 850 });
  for (const title of ['产品补货计划', '货龄结构', '当前订单']) {
    await tab(title).click();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      title,
    );
  }
});
