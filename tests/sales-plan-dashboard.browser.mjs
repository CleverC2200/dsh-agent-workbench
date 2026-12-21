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
  await page.route('http://sales-dashboard.test/**', async (route) => {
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
  await page.goto('http://sales-dashboard.test/');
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
