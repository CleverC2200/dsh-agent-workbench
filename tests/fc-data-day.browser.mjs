import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
const config = JSON.parse(await readFile('business/inventory-fc/sql.config.json', 'utf8'));
const output = await build({
  plugins: [
    {
      name: 'clock-fixture',
      setup(api) {
        api.onLoad({ filter: /inventory-fc\/sql\.config\.json$/ }, () => ({
          contents: JSON.stringify(config),
          loader: 'json',
        }));
      },
    },
  ],
  stdin: {
    contents:
      "import './business/inventory-fc/source/inventory-light-plugins/src/dsh-ui/base.css';import React from 'react';import{createRoot}from'react-dom/client';import Page from './business/inventory-fc/source/inventory-light-plugins/src/pages/configured-workbench.tsx';createRoot(document.getElementById('app')).render(React.createElement(Page));",
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  outfile: 'fc-clock.js',
  format: 'iife',
  platform: 'browser',
  alias: { react: resolve('node_modules/react'), 'react-dom': resolve('node_modules/react-dom') },
  define: { PLUGIN_ID: '"fc"', 'process.env.NODE_ENV': '"test"' },
  loader: { '.css': 'css', '.module.css': 'local-css' },
});
const js = output.outputFiles.find((f) => f.path.endsWith('.js')).text;
const css = output.outputFiles.find((f) => f.path.endsWith('.css')).text;
test('current FC page stays populated on an older complete batch and refresh advances every calculation day', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.clock.install({ time: new Date('2026-11-06T01:00:00Z') });
  let businessDate = '2026-11-05';
  let stockDate = '2026-11-04';
  let publicationGate;
  let metadataStarted;
  let metadataFailure;
  const calls = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://fc-clock.test/**', async (route) => {
    if (route.request().method() !== 'POST')
      return route.fulfill({
        contentType: 'text/html',
        body: `<style>${css}</style><div id="app"></div><script id="agent-sql-direct" type="application/json">{"path":"/api/agents/inventory-fc/query","token":"fixture"}</script><script>${js}</script>`,
      });
    const { queryId: id, parameters } = route.request().postDataJSON();
    calls.push({ id, parameters });
    const q = config.queries[id];
    assert.ok(q, id);
    let row = Object.fromEntries(q.resultColumns.map((k) => [k, 0]));
    if (id === 'summary.snapshot' || id === 'base-warehouse.summary.snapshot') {
      metadataStarted?.();
      await publicationGate;
      if (metadataFailure) return route.fulfill(metadataFailure);
      Object.assign(row, {
        batch_id: 'batch-' + businessDate,
        business_date: businessDate,
        stock_date: stockDate,
        target_month: '2026-11-01',
      });
    } else if (id === 'snapshot.branch-warehouse.directory.count') Object.assign(row, { total: 1 });
    else if (id === 'snapshot.branch-warehouse.directory')
      Object.assign(row, { warehouse_code: 'A110', warehouse_name: '测试分仓', base: '郑州' });
    else if (id === 'base-warehouse.directory')
      Object.assign(row, { warehouse_code: 'Y204', warehouse_name: '上海分仓', base: '华东' });
    else if (
      id === 'snapshot.source.branch-stock-date' ||
      id === 'base-warehouse.snapshot.source.branch-stock-date'
    )
      Object.assign(row, {
        day: stockDate,
        row_count: 1,
        total_qty: 80,
        available_qty: 70,
        pack_unit_qty: 10,
        freeze_qty: 0,
      });
    else
      Object.assign(row, {
        row_count: 1,
        warehouse_count: 1,
        warehouse_code: 'A110',
        warehouse_name: '测试分仓',
        sku: 'SKU1',
        material_name: '测试产品',
        stock_date: stockDate,
        day: stockDate,
        page_scope_total: 1,
        page_row_present: 1,
        recommended_qty: 32,
        known_recommended_qty: 32,
        known_preparing: 12,
        known_in_transit: 27,
        inventory_qty: 80,
        available_qty: 70,
        stock_present: 1,
        plan_present: 1,
        plan_calculable: 1,
        cycle_days: 7,
        calculation_status: '正常',
        stat_month: '202611',
        order_no: 'O1',
        customer_code: 'C1',
        customer_name: '测试客户',
        created_at: '2026-11-04',
        requested_at: null,
        order_status: '正常',
      });
    await route.fulfill({
      json: {
        rows: [row],
        returnedColumns: q.resultColumns,
        rejectedColumns: [],
        configVersion: 'fixture',
      },
    });
  });
  const actions = page.getByRole('button', { name: '操作管理', exact: true });
  const replenishment = page.getByRole('region', { name: '补货确认', exact: true });
  for (let entry = 0; entry < 2; entry++) {
    await page.goto('http://fc-clock.test/');
    const card = page.locator('.kpi-card').filter({ hasText: '待补货量' });
    await expect(card.locator('.kpi-value')).toHaveText('32件');
    await expect(card).toContainText('12件');
    await expect(card).toContainText('27件');
    await expect(page.locator('[data-business-toolbar]')).toContainText(
      '库存快照：2026-11-04 09:00',
    );
    await expect(page.locator('[data-business-toolbar]')).toContainText('沿用最近完整批次');
    await expect(page.locator('[data-overview-cards="fc"]')).toHaveAttribute('aria-busy', 'false');
    const header = page.locator('[data-business-toolbar-row]');
    for (const width of [1440, 1280, 640]) {
      await page.setViewportSize({ width, height: 1000 });
      const layout = await header.evaluate((row) => {
        const snapshot = row.querySelector('[data-business-toolbar-actions] form > span');
        const buttons = [...row.querySelectorAll('button')].filter((b) => b.offsetWidth);
        return {
          height: row.offsetHeight,
          snapshot: getComputedStyle(snapshot).fontSize,
          inside: row.scrollWidth <= row.clientWidth,
          oneLine: buttons.every(
            (b) =>
              Math.abs(
                b.getBoundingClientRect().top +
                  b.offsetHeight / 2 -
                  row.getBoundingClientRect().top -
                  row.offsetHeight / 2,
              ) < 1 &&
              b.offsetHeight === 36 &&
              getComputedStyle(b).fontSize === '12px',
          ),
        };
      });
      assert.equal(layout.height, 56);
      assert.equal(layout.snapshot, '11px');
      assert.ok(layout.oneLine, JSON.stringify({ width, layout }));
      if (width >= 1280) assert.ok(layout.inside);
    }
    const shareToolbar = (shared) =>
      page.evaluate(
        (shared) => window.postMessage({ protocol: 'gea-toolbar-layout', shared }, '*'),
        shared,
      );
    await shareToolbar(true);
    const refresh = header.getByRole('button', { name: '刷新', exact: true });
    for (const width of [1440, 1280, 1100, 960, 800]) {
      await page.setViewportSize({ width, height: 1000 });
      await expect
        .poll(async () => {
          const box = await refresh.boundingBox();
          return box.x + box.width;
        })
        .toBeLessThanOrEqual(width - 300);
      const bounds = await header.evaluate((row) => ({
        overflow: row.scrollWidth - row.clientWidth,
        height: row.offsetHeight,
        right: Math.max(
          ...Array.from(
            row.querySelectorAll('button, time'),
            (el) => el.getBoundingClientRect().right,
          ),
        ),
      }));
      assert.ok(bounds.right <= width - 300, JSON.stringify({ width, bounds }));
      assert.equal(bounds.overflow, 0);
      if (width >= 1280) assert.equal(bounds.height, 56);
      await refresh.click({ trial: true });
    }
    await shareToolbar(false);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect
      .poll(async () => {
        const box = await refresh.boundingBox();
        return box.x + box.width;
      })
      .toBe(1440 - 12);
    await actions.click();
    await expect(actions).toHaveAttribute('aria-pressed', 'true');
    await expect(replenishment.locator('table')).toContainText('测试产品');
  }
  assert.equal(
    calls.filter((c) => ['summary.bootstrap', 'summary.first-screen'].includes(c.id)).length,
    0,
  );
  const selected = calls.filter((c) => c.id.startsWith('snapshot-default.replenishment'));
  assert.ok(selected.length > 0);
  assert.ok(
    selected.every((c) => c.parameters.as_of === undefined || c.parameters.as_of === '2026-11-05'),
  );
  assert.equal(
    calls.some((c) => c.id.startsWith('replenishment.')),
    false,
  );
  const beforeCacheExpiry = calls.length;
  await page.clock.fastForward(6 * 60 * 1000);
  businessDate = '2026-11-06';
  stockDate = '2026-11-05';
  await page.getByRole('button', { name: '运营管理', exact: true }).click();
  await expect(page.locator('[data-overview-cards="fc"]')).toHaveAttribute('aria-busy', 'false');
  assert.equal(
    calls.slice(beforeCacheExpiry).some((call) => call.id === 'snapshot.current-shortage.overview'),
    false,
  );
  await actions.click();
  await page.getByRole('button', { name: '当前订单', exact: true }).click();
  await expect
    .poll(
      () =>
        calls
          .slice(beforeCacheExpiry)
          .find((call) => call.id === 'snapshot.branch-current-orders.page')?.parameters
          .summary_batch_id,
    )
    .toBe('batch-2026-11-05');
  await expect(page.locator('[data-business-toolbar]')).toContainText('库存快照：2026-11-04 09:00');
  assert.equal(
    calls.slice(beforeCacheExpiry).filter((call) => call.id === 'summary.snapshot').length,
    0,
  );
  await page.getByRole('button', { name: '补货确认', exact: true }).click();
  await expect(replenishment.locator('table')).toContainText('测试产品');
  const publicationPending = new Promise((resolve) => {
    metadataStarted = resolve;
  });
  let releasePublication;
  publicationGate = new Promise((resolve) => {
    releasePublication = resolve;
  });
  await page.clock.runFor(1000);
  const before = calls.length;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await publicationPending;
  await expect(page.locator('[data-business-toolbar]')).toContainText('库存快照：2026-11-04 09:00');
  await expect(replenishment.locator('table')).toContainText('测试产品');
  businessDate = '2026-11-06';
  stockDate = '2026-11-05';
  releasePublication();
  await expect
    .poll(() =>
      calls
        .slice(before)
        .some(
          (c) =>
            c.id.startsWith('snapshot-default.replenishment') &&
            c.parameters.as_of === '2026-11-06',
        ),
    )
    .toBe(true);
  await expect(page.locator('[data-business-toolbar]')).toContainText('库存快照：2026-11-05 09:00');
  await expect(page.locator('[data-business-toolbar]')).not.toContainText('沿用最近完整批次');
  assert.equal(calls.slice(before).filter((call) => call.id === 'summary.snapshot').length, 1);
  assert.equal(
    calls.slice(before).filter((call) => call.id === 'snapshot-default.replenishment.overview')
      .length,
    0,
  );
  await actions.click();
  await expect(replenishment.locator('table')).toContainText('测试产品');
  await mkdir('.scratch/fc-data-day', { recursive: true });
  await page.screenshot({ path: '.scratch/fc-data-day/restored.png', fullPage: true });
  metadataFailure = { status: 503, json: { code: 'GEA_SQL_UNAVAILABLE' } };
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '刷新暂未成功' })).toBeVisible();
  await expect(replenishment.locator('table')).toContainText('测试产品');
  metadataFailure = {
    status: 403,
    json: { code: 'DATA_PERMISSION_DENIED', message: '当前账号暂无数据权限' },
  };
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('当前账号暂无数据权限');
  await expect(replenishment.locator('table')).toHaveCount(0);
  metadataFailure = undefined;
  businessDate = '2026-11-05';
  stockDate = '2026-11-04';
  await page.goto('http://fc-clock.test/');
  const snapshotTime = page.locator('[data-business-toolbar] time');
  await expect(snapshotTime).toHaveText('2026-11-04 09:00');
  await expect(page.locator('[data-overview-cards="fc"]')).toHaveAttribute('aria-busy', 'false');
  await page.clock.fastForward(6 * 60 * 1000);
  businessDate = '2026-11-06';
  stockDate = '2026-11-05';
  const beforeScopeSwitch = calls.length;
  await page.getByRole('tab', { name: '基地仓属性', exact: true }).click();
  await expect(snapshotTime).toHaveText('2026-11-05 09:00');
  await expect
    .poll(() =>
      calls
        .slice(beforeScopeSwitch)
        .some(
          (call) =>
            call.id.startsWith('base-warehouse.snapshot.') &&
            call.parameters.summary_batch_id === 'batch-2026-11-06',
        ),
    )
    .toBe(true);
  await expect(page.locator('[data-overview-cards="fc"]')).toHaveAttribute('aria-busy', 'false');
  assert.equal(
    calls.slice(beforeScopeSwitch).filter((call) => call.id === 'base-warehouse.summary.snapshot')
      .length,
    1,
  );
  assert.deepEqual(errors, []);
});
