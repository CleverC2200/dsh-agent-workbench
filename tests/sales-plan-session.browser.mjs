import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('sales plan displays current SKUs with no conversation and cannot queue writes for a later session', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {WorkbenchPage,workbenchHost} from './src/workbench/page.tsx';
    window.salesPlan=workbenchHost.salesPlan;
    createRoot(document.getElementById('root')).render(<WorkbenchPage t={key=>key}/>);
  `,
    },
    bundle: true,
    write: false,
    outdir: 'out',
    platform: 'browser',
    format: 'esm',
    loader: { '.png': 'dataurl', '.svg': 'dataurl' },
  });
  const browser = await chromium.launch({ executablePath: process.env.GEA_TEST_CHROMIUM });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const calls = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const identity = {
    authenticated: true,
    environment: 'production',
    loginState: 'authenticated',
    user: { id: 'staff', tenantId: 'fixture' },
  };
  const row = {
    planId: 'p1',
    versionId: 'v1',
    seq: 1,
    periodId: 'period',
    planTypeCode: 'Y',
    orderType: 'M',
    dealerCode: 'd1',
    dealerName: '客户甲',
    orgCode: 'org',
    orgName: '销售组甲',
    areaCode: 'area',
    areaName: '大区甲',
    provinceCode: 'province',
    provinceName: '省区甲',
    baseName: '基地甲',
    status: 1,
    updatedAt: '2026-10-01',
    currentQty: '20',
    currentAmount: '200',
    targetQty: '0',
    targetAmount: '400',
    skuCount: 1,
  };
  const plans = Array.from({ length: 8 }, (_, i) => ({
    ...row,
    planId: 'p' + i,
    versionId: 'v' + i,
    dealerCode: 'd' + i,
    dealerName: '客户' + i,
  }));
  const records = (records) => ({
    records,
    total: records.length,
    size: 200,
    current: 1,
    pages: records.length ? 1 : 0,
  });
  const values = {
    status: {
      ...identity,
      pageScope: 'scope-a',
      salesPlanStartupReads: true,
      salesPlanDetailReads: true,
      roles: [{ code: 'sales_plan_region_approver' }],
    },
    'workflow/config': ['0', '1', '2', '3', '4', 'Y'].map((nodeNum, examineLevel) => ({
      typeCode: 'Y',
      examineLevel,
      nodeNum,
    })),
    periods: records([
      { periodId: 'period', periodMonth: '2026-10', planTypeCode: 'Y', status: 'OPEN' },
    ]),
    versionSkus: [
      {
        id: 's1',
        versionId: 'v1',
        skuCode: 'sku1',
        skuName: '汤圆甲',
        productCategName: '汤圆',
        qty: '20',
        amt: '200',
        baseQty: '10',
        amtBase: '100',
        price: '10',
      },
    ],
    'sales-plan/draft': { draft: null },
  };
  await page.route('**/*', (route) => {
    const req = route.request();
    if (req.isNavigationRequest())
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    const body = req.postDataJSON();
    const kind = body?.kind ?? new URL(req.url()).pathname.slice('/api/gea-proof/'.length);
    const q = body?.query;
    calls.push({ kind, scope: req.headers()['x-gea-sales-plan-scope'], body });
    const value =
      kind === 'list'
        ? records(q.orderType === 'Z' || (q.status !== undefined && q.status !== 1) ? [] : plans)
        : kind === 'versionSkus'
          ? values.versionSkus.map((sku) => ({
              ...sku,
              id: 'sku-' + q.versionId,
              versionId: q.versionId,
            }))
          : values[kind];
    return route.fulfill({ json: { ok: value !== undefined, value } });
  });
  await page.goto('https://workbench.test/?locale=zh');
  await page.addScriptTag({
    type: 'module',
    content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text,
  });
  const snapshot = { state: 'confirmed', scope: 'scope-a', status: identity };
  await expect
    .poll(async () => {
      await page.evaluate(
        (snapshot) =>
          window.postMessage({ type: 'gea:identity-snapshot', snapshot }, location.origin),
        snapshot,
      );
      return calls.some((c) => c.kind === 'list') || errors.length > 0;
    })
    .toBe(true);
  assert.deepEqual(errors, []);
  await expect
    .poll(
      () =>
        calls
          .filter((c) => c.kind === 'versionSkus' || c.kind === 'sales-plan/draft')
          .map((c) => c.kind)
          .sort(),
      { timeout: 2500 },
    )
    .toEqual([...Array(8).fill('sales-plan/draft'), ...Array(8).fill('versionSkus')]);
  for (const call of calls.filter((c) => c.kind !== 'status')) assert.equal(call.scope, 'scope-a');
  await expect(page.locator('header strong').first()).not.toHaveText('—');
  await expect(page.getByText('销售组甲', { exact: true }).first()).toBeVisible();
  await page
    .getByRole('button', { name: /销售组甲/ })
    .first()
    .click();
  const summary = page.getByTestId('regional-approval-group-sku-summary');
  await expect(summary).toContainText('8 份计划');
  await expect(summary.getByRole('row').filter({ hasText: 'sku1' })).toContainText('160');
  const blocked = await page.evaluate(async () =>
    Promise.all(
      ['draft', 'action', 'submit'].map(async (key) => {
        try {
          await window.salesPlan[key].invoke({ planId: 'p1', versionId: 'v1', draft: {} });
          return false;
        } catch {
          return true;
        }
      }),
    ),
  );
  assert.deepEqual(blocked, [true, true, true]);
  assert.equal(
    calls.filter(
      (c) => c.body?.draft || ['sales-plan/action', 'sales-plan/submit'].includes(c.kind),
    ).length,
    0,
  );
  assert.deepEqual(errors, []);
});
