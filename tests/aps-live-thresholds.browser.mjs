import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const ui = resolve('business/inventory-apsplan/source');
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import Home from './business/inventory-apsplan/source/app/workbench-app';
      createRoot(document.getElementById('root')).render(<Home initialWorkspace="plan" embedMode liveData/>);`,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  outfile: 'page.js',
  jsx: 'automatic',
  tsconfig: resolve(ui, 'tsconfig.json'),
  define: { APS_MOCK: 'false' },
  alias: {
    react: resolve(ui, 'node_modules/react'),
    'react-dom': resolve(ui, 'node_modules/react-dom'),
  },
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'live-workspace-fixture',
      setup(api) {
        api.onResolve({ filter: /^dsh-agent-manage\/aps-compute\/[a-z-]+$/ }, ({ path }) => ({
          path: resolve('../dsh-agent-manage/src/aps-compute', path.split('/').at(-1) + '.ts'),
        }));
        api.onResolve({ filter: /\/data\/use-workspace$/ }, ({ path }) => ({
          path,
          namespace: 'workspace',
        }));
        api.onLoad({ filter: /.*/, namespace: 'workspace' }, () => ({
          contents: 'export const useWorkspace=()=>window.fixture;',
        }));
      },
    },
  ],
});

test('live production drilldowns judge attainment and risk from the prototype thresholds', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  page.setDefaultNavigationTimeout(3000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://aps.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.route(/^http:\/\/aps.test\/images\/aps-help-[a-f0-9]+\.webp$/, (route) =>
    route.fulfill({
      path: resolve(ui, 'public', new URL(route.request().url()).pathname.slice(1)),
    }),
  );
  await page.goto('http://aps.test/');
  await page.evaluate(() => {
    const rows = [
      {
        base: '郑州',
        category: '饼类',
        item: '休闲',
        material: '健康品',
        demand: 10000,
        shortage: 192,
        invalid: 0,
      },
      {
        base: '郑州',
        category: '调理肉制品',
        item: '火锅料',
        material: '预警品',
        demand: 10000,
        shortage: 548,
        invalid: 0,
      },
      {
        base: '郑州',
        category: '馄饨',
        item: '馄饨',
        material: '严重品',
        demand: 10000,
        shortage: 1500,
        invalid: 0,
      },
      {
        base: '郑州',
        category: '面点',
        item: '面点',
        material: '无缺口',
        demand: 10000,
        shortage: 0,
        invalid: 0,
      },
    ];
    window.fixture = {
      data: {
        start: '2026-11-01',
        end: '2026-11-09',
        granularity: 'month',
        sections: [
          { id: 'orders', status: 'ready', rows },
          {
            id: 'stock',
            status: 'ready',
            rows: [
              {
                base: '郑州',
                category: '粽子',
                inventory: 100,
                available: 100,
                demand: 10,
                invalid: 0,
              },
            ],
          },
        ],
        readAt: '2026-11-09T08:00:00',
        limitations: [],
      },
      previous: null,
      annual: null,
      busy: false,
      comparisonBusy: false,
      error: '',
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles.find((x) => x.path.endsWith('.js')).text });
  await page.evaluate(() => document.documentElement.classList.add('aps-plugin-host'));
  await page.addStyleTag({
    content: await readFile(resolve(ui, 'app/data/plugin-host.css'), 'utf8'),
  });
  for (const [name, rule] of [
    ['销售预算达成率', '仅用不含税收入'],
    ['订单满足率', '无'],
  ]) {
    const trigger = page
      .getByRole('button', { name: '查看' + name + '指标说明', exact: true })
      .first();
    await trigger.click();
    const help = page.getByRole('dialog', { name: name + '指标说明' });
    await expect(help.locator('h3')).toHaveText(['指标定义', '指标公式', '排除口径', '系统截图']);
    await expect(help.locator('small')).toHaveText('核心指标问数 V0.3 · 冻结版');
    await expect(help.locator('.metric-help-exclusions + p')).toHaveText(rule);
    await expect(help).toHaveCSS('width', '660px');
    const screenshot = help.locator('img').first();
    await screenshot.scrollIntoViewIfNeeded();
    await screenshot.evaluate((image) => image.decode());
    await expect(help.getByRole('button', { name: '关闭' })).toBeInViewport();
    await expect(help.locator('h2')).toBeInViewport();
    await help.locator('.metric-help-body').evaluate((el) => (el.scrollTop = 0));
    if (process.env.APS_HELP_EVIDENCE && name === '销售预算达成率')
      await help.screenshot({ path: process.env.APS_HELP_EVIDENCE });
    await page.setViewportSize({ width: 412, height: 560 });
    await expect(help).toHaveCSS('width', '380px');
    await screenshot.scrollIntoViewIfNeeded();
    await expect(help.locator('h2')).toBeInViewport();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(help).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await page.evaluate(() => document.documentElement.classList.remove('aps-plugin-host'));
  await page.getByRole('tab', { name: '生产视角', exact: true }).click();
  await page.getByRole('tab', { name: '订单满足率', exact: true }).last().click();
  const rows = page.locator('.category-drill-row.category-level');
  await expect(rows).toHaveCount(5);
  const row = rows.filter({ hasText: '饼类' });
  await expect(row).toContainText('98.08%');
  await expect(row.locator('.category-drill-status')).toHaveText('达标');
  await expect(row.locator('.category-drill-risk')).toHaveText('健康');
  const watch = rows.filter({ hasText: '调理肉制品' });
  await expect(watch.locator('.category-drill-status')).toHaveText('未达');
  await expect(watch.locator('.category-drill-risk')).toHaveText('预警');
  const severe = rows.filter({ hasText: '馄饨' });
  await expect(severe.locator('.category-drill-risk')).toHaveText('严重');
  const missing = rows.filter({ hasText: '粽子' });
  await expect(missing.locator('.category-drill-status')).toHaveText('无数据');
  await expect(missing.locator('.category-drill-risk')).toHaveText('无数据');
  await row.locator('.category-drill-toggle').click();
  const item = page.locator('.category-drill-row.item-level').filter({ hasText: '休闲' });
  await expect(item.locator('.category-drill-status')).toHaveText('达标');
  await item.locator('.category-drill-toggle').click();
  await expect(
    page
      .locator('.category-drill-row.material-level')
      .filter({ hasText: '健康品' })
      .locator('.category-drill-risk'),
  ).toHaveText('健康');
  await page.getByRole('tab', { name: '订单缺货量', exact: true }).last().click();
  await expect(row.locator('.category-drill-status')).toHaveText('未达');
  await expect(row.locator('.category-drill-risk')).toHaveText('预警');
  await expect(rows.filter({ hasText: '面点' }).locator('.category-drill-status')).toHaveText(
    '达标',
  );
  await expect(rows.filter({ hasText: '面点' }).locator('.category-drill-risk')).toHaveText('健康');
  await page.getByRole('tab', { name: '库存量', exact: true }).last().click();
  await expect(missing.locator('.category-drill-status')).toHaveText('无目标');
  await expect(missing.locator('.category-drill-risk')).toHaveText('无目标');
  await page.getByRole('tab', { name: '基地维度', exact: true }).click();
  await page.getByRole('tab', { name: '订单满足率', exact: true }).last().click();
  const base = page.locator('.category-drill-row.base-level').filter({ hasText: '郑州' });
  await expect(base.locator('.category-drill-status')).toHaveText('未达');
  await expect(base.locator('.category-drill-risk')).toHaveText('预警');
  expect(errors).toEqual([]);
});

test('live sales organization metrics use configured targets and preserve unavailable organizations', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://aps.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://aps.test/');
  await page.evaluate(() => {
    const scope = {
      month: '202611',
      region: '国外大区',
      province: '北美区',
      sales_group: '加拿大销售组',
      invalid: 0,
    };
    const missingScope = {
      ...scope,
      region: '港澳大区',
      province: '香港省区',
      sales_group: '香港销售组',
    };
    const partialScope = {
      ...scope,
      region: '电商运营部',
      province: '传统电商',
      sales_group: '京东组',
    };
    window.fixture = {
      data: {
        start: '2026-11-01',
        end: '2026-11-09',
        granularity: 'month',
        missingValuePolicy: 'zero',
        readAt: '2026-11-09',
        limitations: [],
        sections: [
          {
            id: 'finance',
            status: 'ready',
            rows: [
              { ...scope, actual: 9700 },
              { ...partialScope, actual: 100 },
              { ...partialScope, sales_group: '仅实绩', actual: 10000 },
              { ...missingScope, actual: null },
            ],
          },
          {
            id: 'sales-budget',
            status: 'ready',
            rows: [
              { ...scope, budget: 10000 },
              { ...partialScope, budget: 0 },
              { ...missingScope, budget: 0 },
            ],
          },
          {
            id: 'sales-accuracy',
            status: 'ready',
            rows: [
              {
                ...scope,
                initial_plan: 100,
                adjusted_plan: 100,
                initial_deviation: 30,
                adjusted_deviation: 30,
                actual: 100,
              },
              {
                ...missingScope,
                initial_plan: 0,
                adjusted_plan: 0,
                initial_deviation: 0,
                adjusted_deviation: 0,
              },
              {
                ...partialScope,
                initial_plan: 100,
                adjusted_plan: 100,
                initial_deviation: 100,
                adjusted_deviation: 100,
              },
              {
                ...scope,
                sales_group: '空销售组',
                initial_plan: 0,
                adjusted_plan: 0,
                initial_deviation: 0,
                adjusted_deviation: 0,
              },
            ],
          },
        ],
      },
      previous: null,
      annual: null,
      busy: false,
      comparisonBusy: false,
      error: '',
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles.find((x) => x.path.endsWith('.js')).text });
  await page.getByRole('tab', { name: '销售视角', exact: true }).click();
  const region = page.locator('.sales-org-row.sales-org-region').filter({ hasText: '国外大区' });
  await expect(region.locator('.achievement-status')).toHaveText(['进度正常', '未达']);
  await expect(region.locator('.sales-org-risk')).toHaveText('预警');
  const cards = page.locator('.sales-region-card');
  const regions = page.locator('.sales-org-row.sales-org-region');
  await expect(cards).toHaveCount(2);
  const partial = cards.filter({ hasText: '电商运营部' });
  await expect(partial).toContainText('无有效预算');
  await expect(partial).toContainText('0.00%');
  await region.locator('.sales-org-toggle').click();
  await page.locator('.sales-org-province .sales-org-toggle').click();
  await expect(page.locator('.sales-org-team')).toHaveCount(1);
  const all = page.getByRole('checkbox', { name: '显示无数据组织' });
  await all.check();
  await expect(cards).toHaveCount(3);
  await expect(cards.filter({ hasText: 'B端营销部' })).toHaveCount(0);
  await expect(page.locator('.sales-org-team')).toHaveCount(2);
  const missing = regions.filter({ hasText: '港澳大区' });
  await expect(missing.locator('.achievement-status')).toHaveText(['无有效预算', '无有效提报计划']);
  await expect(missing.locator('.sales-org-risk')).toHaveText('无数据');
  await all.uncheck();
  await expect(missing).toHaveCount(0);
  await page.getByRole('tab', { name: '销售预算达成率', exact: true }).last().click();
  await expect(regions).toHaveCount(1);
  await expect(region).toContainText('时间进度 30.00%');
  await expect(region.locator('.achievement-status')).toHaveText('进度正常');
  await expect(region.locator('.sales-org-risk')).toHaveText('健康');
  await partial.getByRole('button', { name: '查看电商运营部销售预算达成率明细' }).click();
  await expect(all).not.toBeChecked();
  await expect(regions.filter({ hasText: '电商运营部' })).toBeVisible();
  await expect(missing).toHaveCount(0);
  await page.getByRole('tab', { name: '两指标总览', exact: true }).click();
  await page
    .locator('.sales-org-province')
    .filter({ hasText: '传统电商' })
    .locator('.sales-org-toggle')
    .click();
  await expect(page.locator('.sales-org-team').filter({ hasText: '仅实绩' })).toContainText(
    '1万元',
  );
});

test('production materials paginate only current values for each metric and branch', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.route('http://aps.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  const tab = (name) => page.getByRole('tab', { name, exact: true }).last().click();
  const expand = (level, name) =>
    page
      .locator('.category-drill-row.' + level)
      .filter({ hasText: name })
      .locator('.category-drill-toggle')
      .click();
  const materials = page.locator('.category-drill-row.material-level');
  const pager = page.getByRole('navigation', { name: '物料组分页' });
  const open = async (status) => {
    await page.goto('http://aps.test/');
    await page.evaluate((status) => {
      const path = { base: '华东', category: '饼类', item: '休闲' };
      const orders = Array.from({ length: 11 }, (_, i) => ({
        ...path,
        material: '手抓饼' + String(i).padStart(2, '0'),
        demand: 10000,
        shortage: i * 100,
        invalid: 0,
      }));
      const production = {
        ...path,
        material: '手抓饼10',
        planned: 100,
        actual: 101,
        records: 1,
        invalid: 0,
        source_basis: 'MES_QUANTITY',
      };
      const data = {
        start: '2026-12-01',
        end: '2026-12-24',
        granularity: 'month',
        missingValuePolicy: 'zero',
        readAt: '2026-12-25T08:00:00',
        limitations: [],
        sections: [
          { id: 'orders', status: 'ready', rows: orders },
          { id: 'orders-products', status: 'ready', rows: orders },
          { id: 'production', status, rows: status === 'ready' ? [production] : [] },
          {
            id: 'stock',
            status: 'ready',
            rows: [
              { ...path, material: '只有库存', inventory: 2500, invalid: 0 },
              {
                ...path,
                category: '调理肉制品',
                item: '火锅料',
                material: '烤肠',
                inventory: 100,
                invalid: 0,
              },
            ],
          },
          {
            id: 'demand-accuracy',
            status: 'ready',
            rows: [
              {
                ...path,
                material: '无有效分母',
                initial_plan: 0,
                adjusted_plan: 0,
                actual: 0,
                invalid: 0,
              },
            ],
          },
        ],
      };
      window.fixture = {
        data,
        previous: {
          ...data,
          sections: [
            { id: 'production', status: 'ready', rows: [{ ...production, material: '只有库存' }] },
          ],
        },
        annual: null,
        busy: status === 'loading',
        comparisonBusy: false,
        error: '',
        loadingScope:
          status === 'loading'
            ? { mode: 'category', categories: ['饼类'], items: ['饼类::休闲'] }
            : undefined,
      };
    }, status);
    await page.addScriptTag({
      content: bundle.outputFiles.find((x) => x.path.endsWith('.js')).text,
    });
    await tab('生产视角');
    await expand('category-level', '饼类');
    await expand('item-level', '休闲');
  };
  await open('ready');
  await expect(pager).toContainText('共 12 条', { timeout: 1200 });
  const show = page.getByRole('checkbox', { name: '显示无数据物料组' }).first();
  await show.focus();
  await page.keyboard.press('Space');
  await expect(pager).toContainText('共 13 条');
  await show.uncheck();
  await expect(pager).toContainText('共 12 条');
  await pager.getByRole('button', { name: '下一页' }).click();
  await expect(materials).toHaveCount(2);
  await tab('日排产计划达成率');
  await expect(materials).toHaveCount(1);
  await expect(materials).toContainText(['手抓饼10']);
  await expect(materials).toContainText(['101.00%']);
  await expect(pager).toHaveCount(0);
  await expand('category-level', '调理肉制品');
  await expand('item-level', '火锅料');
  await expect(page.getByText('火锅料在当前范围内暂无日排产计划达成率数据')).toBeVisible();
  await tab('订单缺货量');
  await expect(pager).toContainText('共 11 条');
  await expect(materials.first()).toContainText('手抓饼00');
  await expect(materials.first()).toContainText('0.00万箱');
  await tab('基地维度');
  await tab('日排产计划达成率');
  await expand('base-category-level', '饼类');
  await expand('base-item-level', '休闲');
  await expect(materials).toHaveCount(1);
  await expect(materials).toContainText(['手抓饼10']);
  await tab('6项指标总览');
  await expect(pager).toContainText('共 12 条');
  await open('loading');
  await tab('日排产计划达成率');
  await expect(page.getByRole('status', { name: '休闲物料组加载中' })).toBeVisible();
  await expect(page.getByText(/休闲在当前范围内暂无/)).toHaveCount(0);
  await open('error');
  await tab('日排产计划达成率');
  await expect(page.getByText('休闲物料组数据读取失败，请刷新重试')).toBeVisible();
});
