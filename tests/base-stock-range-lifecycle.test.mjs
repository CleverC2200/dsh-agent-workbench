import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

test('base changes and closed details cannot retain or publish obsolete query results', async (t) => {
  const require = createRequire(import.meta.url);
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="app"></div>', { url: 'https://html-plugin.local' });
  const previous = new Map(
    [
      'window',
      'document',
      'fetch',
      'CustomEvent',
      'IS_REACT_ACT_ENVIRONMENT',
      'stockRangeTest',
    ].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.getElementById('app');
  Object.defineProperty(container, 'innerText', { get: () => container.textContent });
  const table = (base) => ({
    columns: [
      { key: 'category', label: '品类' },
      { key: 'warning', label: '预警标志' },
      { key: 'current', label: '库存' },
      { key: 'scope', label: '范围' },
    ],
    rows: [
      {
        category: '汤圆',
        warning: '缺货',
        current: base === '华东' ? 100 : 200,
        scope: `${base}品类`,
      },
    ],
  });
  const workspace = (bases) => ({
    title: '基地库存',
    versionSummary: {
      targetMonth: '2026-10',
      currentVersion: '10月滚动版',
      planScope: '固定10月样本',
    },
    kpis: [
      {
        label: '当前库存',
        value: bases?.[0] === '华南' ? '200' : '100',
        delta: '固定样本',
        tone: 'neutral',
      },
    ],
    table: {
      columns: [
        { key: 'base', label: '基地' },
        { key: 'warning', label: '预警标志' },
        { key: 'current', label: '库存' },
      ],
      rows: (bases ?? ['华东', '华南']).map((base) => ({
        base,
        level: base,
        warning: base === '华东' ? '正常' : '库存偏低',
        current: base === '华东' ? 100 : 200,
      })),
    },
  });
  globalThis.stockRangeTest = {
    handlers: {},
    queries: [],
    published: [],
    hold: null,
    deferred: [],
    insightCalls: [],
    overviewCalls: [],
    overviewWaiters: [],
    overviewHold: null,
    load: async (_ref, _op, signal, bases, _gea, onProgress) => {
      stockRangeTest.overviewCalls.push({ bases, signal, onProgress });
      if (bases?.[0] === stockRangeTest.overviewHold)
        return new Promise((resolve) =>
          stockRangeTest.overviewWaiters.push((value = workspace(bases)) => resolve(value)),
        );
      return workspace(bases);
    },
    tabs: (_ref, base, category, tab, _op, signal) => {
      const { columns, rows } = table(base);
      const result = {
        [tab]:
          tab === '货龄结构'
            ? {
                columns: [{ key: 'level', label: '基地' }, ...columns.slice(1)],
                rows: [
                  { level: '华东', warning: '滞库', current: 100 },
                  { level: '华南', warning: '正常', current: 200 },
                ],
              }
            : {
                columns,
                rows: category
                  ? rows.map((row) => ({ ...row, level: 'SKU-1' }))
                  : [
                      ...rows.map((row) => ({ ...row, level: row.category })),
                      { category: '粽子', level: '粽子', warning: '库存偏高', current: 5 },
                      { category: '未分类', level: '未分类', warning: '无目标', current: 1 },
                      { category: '其他', level: '其他', warning: '-', current: 2 },
                    ],
              },
      };
      stockRangeTest.queries.push({ base, category, tab, signal });
      if (
        stockRangeTest.hold &&
        stockRangeTest.hold.base === base &&
        Boolean(category) === stockRangeTest.hold.detail
      )
        return new Promise((done) => stockRangeTest.deferred.push(() => done(result)));
      return Promise.resolve(result);
    },
  };
  let root, page;
  t.after(async () => {
    if (root) await React.act(async () => root.unmount());
    page?.clearContext();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const bundle = await build({
    stdin: {
      contents:
        "export {freezeGroups} from './business/inventory-aqkc/source/inventory-light-plugins/src/pages/freeze-products.tsx';export {InventoryOperationsWorkbench} from './business/inventory-aqkc/source/inventory-light-plugins/src/pages/aqkc.tsx';export {mountBusinessFetch} from './business/inventory-aqkc/source/inventory-light-plugins/src/native/api.ts';export * from './business/inventory-aqkc/source/inventory-light-plugins/src/native/context.ts';",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    outfile: 'page.mjs',
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.module.css': 'local-css' },
    define: { PLUGIN_ID: '"aqkc"' },
    plugins: [
      {
        name: 'local-page-fixture',
        setup(api) {
          api.onResolve(
            { filter: /^(?:react(?:\/jsx-runtime)?|react-dom(?:\/client)?)$/ },
            (args) => ({
              path: pathToFileURL(require.resolve(args.path)).href,
              external: true,
            }),
          );
          api.onResolve(
            {
              filter:
                /channel\.js$|aqkc-engine$|\/data$|workspace-normalizer\.ts$|dsh-ui\/(controls|icons|workbench-loading)$|daily-report-dialog\.tsx$|floating-table-scrollbar\.tsx$/,
            },
            (args) => ({ path: args.path, namespace: 'fixture' }),
          );
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
            contents: args.path.includes('aqkc-engine')
              ? 'export const load=(...a)=>stockRangeTest.load(...a);export const loadInventoryDashboardTabs=(...a)=>stockRangeTest.tabs(...a);'
              : args.path.endsWith('channel.js')
                ? "export const call=async(method,payload)=>method==='insight'?(stockRangeTest.insightCalls.push(payload),{answer:'固定样本'}):({principalId:'fixture',trusted:false});export const ready=Promise.resolve();export const action=(key,info,handler)=>{stockRangeTest.handlers[key]=handler};export const reportElements=()=>()=>{};export const publish=async value=>stockRangeTest.published.push(structuredClone(value));export const ask=async()=>{};"
                : args.path.endsWith('/data')
                  ? 'export const clearReadCache=()=>{};'
                  : args.path.includes('workspace-normalizer')
                    ? 'export const normalizeWorkspaceState=value=>value;'
                    : `import React from "react";const Pass=p=>React.createElement('div',null,p.children);export const Button=p=>React.createElement('button',{onClick:p.onClick,disabled:p.disabled},p.children);export const Table=Pass;export const Input=Pass;export const Dropdown=Pass;export const Menu=Pass;Menu.Item=Pass;export const DataPagination=()=>null;export const IconDown=()=>null;export const DashboardOverviewSkeleton=()=>null;export const DashboardTableSkeleton=()=>null;export const DailyReportButton=()=>null;export const FloatingTableScrollbar=()=>null;`,
          }));
        },
      },
    ],
  });
  page = await import(
    'data:text/javascript;base64,' +
      Buffer.from(bundle.outputFiles.find((file) => file.path.endsWith('.mjs')).text).toString(
        'base64',
      )
  );
  const row = { base: '示例基地', sku: 'SKU' };
  const plant = (plant, code = '') => ({ plant, code, kind: 'confirmed', canChange: true });
  const pair = [
    { ...row, plant: '3001' },
    { ...row, plant: 'S101' },
  ];
  assert.deepEqual(page.freezeGroups(row, [plant('3001'), plant('S101')]), [
    { action: 'freeze', items: pair },
  ]);
  assert.deepEqual(page.freezeGroups(row, [plant('3001', '04'), plant('S101', '04')]), [
    { action: 'unfreeze', items: pair },
  ]);
  assert.deepEqual(page.freezeGroups(row, [plant('3001'), plant('S101', '04')]), [
    { action: 'freeze', items: [pair[0]] },
    { action: 'unfreeze', items: [pair[1]] },
  ]);
  assert.deepEqual(page.freezeGroups(row, [plant('3001'), { plant: 'S101', kind: 'failed' }]), []);
  assert.deepEqual(page.freezeGroups(row, [plant('3001'), plant('S101', 'Z2')]), []);
  root = createRoot(container);
  const settle = () =>
    React.act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  const filter = async (args) => {
    await React.act(async () => {
      await stockRangeTest.handlers.filter(args);
    });
    await settle();
  };
  const assertWarning = (name, label, tone) => {
    const row = [...container.querySelectorAll('#inventory-table-content tbody tr')].find(
      (row) => row.cells[0]?.textContent === name,
    );
    assert.ok(row, name);
    const cell = row.cells[1];
    assert.equal(cell.textContent, label);
    const dot = cell.querySelector('span[aria-hidden="true"]');
    if (tone) assert.match(dot?.className ?? '', new RegExp(`(?:^|_)${tone}(?:\\s|$)`));
    else assert.equal(dot, null);
  };
  {
    await page.mountBusinessFetch();
    globalThis.fetch = (...args) => window.fetch(...args);
    await React.act(async () =>
      root.render(React.createElement(page.InventoryOperationsWorkbench)),
    );
    await settle();
    const scope = container.querySelector('[aria-label="当前库存数据口径"]');
    assert.ok(scope);
    assert.equal(scope.title, '固定10月样本');
    assert.match(scope.textContent, /目标月份：2026-10/);
    assert.match(scope.textContent, /版本：10月滚动版/);
    assertWarning('华东', '正常', 'green');
    assertWarning('华南', '库存偏低', 'amber');
    await filter({ tab: '货龄结构' });
    assertWarning('华东', '滞库', 'amber');
    assertWarning('华南', '正常', 'green');
    await filter({ bases: ['华东基地'], tab: '品类结构' });
    assertWarning('汤圆', '缺货', 'red');
    assertWarning('粽子', '库存偏高', 'amber');
    assertWarning('未分类', '无目标', 'gray');
    assertWarning('其他', '-', null);
    assert.ok(container.textContent.includes('华东品类'));
    await filter({ bases: ['华南基地'] });
    assert.ok(container.textContent.includes('华南品类'));
    assert.ok(!container.textContent.includes('华东品类'));
    assert.equal(page.pageContext().parts.queryState.scope, '华南基地');

    stockRangeTest.hold = { base: '华东', detail: false };
    await filter({ bases: ['华东基地'] });
    assert.equal(stockRangeTest.deferred.length, 1);
    await filter({ bases: ['华南基地'] });
    await React.act(async () => stockRangeTest.deferred.shift()());
    await settle();
    assert.equal(page.pageContext().parts.queryState.state, 'ready');
    assert.equal(page.pageContext().parts.queryState.scope, '华南基地');
    assert.ok(container.textContent.includes('华南品类'));
    assert.ok(!container.textContent.includes('华东品类'));
    assert.equal(page.pageContext().parts.data, undefined);

    stockRangeTest.hold = { base: '华南', detail: true };
    const detailButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent.includes('汤圆'),
    );
    assert.ok(detailButton, 'category detail is reachable through its visible button');
    await React.act(async () => detailButton.click());
    await settle();
    assert.equal(stockRangeTest.deferred.length, 1);
    await React.act(async () => detailButton.click());
    assert.equal(page.pageContext().parts.stockDetail, undefined);
    await React.act(async () => stockRangeTest.deferred.shift()());
    await settle();
    assert.equal(page.pageContext().parts.stockDetail, undefined);
    assert.equal(page.pageContext().parts.data, undefined);

    stockRangeTest.hold = null;
    const beforeRestore = stockRangeTest.queries.length;
    await React.act(async () =>
      window.dispatchEvent(
        new window.MessageEvent('message', {
          source: window.parent,
          data: {
            protocol: 'dsh-workbench-view-v1',
            type: 'restore',
            page: 'inventory-aqkc',
            version: 1,
            channel: 'test-ui-generation',
            generation: 1,
            state: {
              version: 1,
              activeBoardTab: '基地结构',
              pathSelection: ['华南基地'],
              expandedBaseId: '华南',
              expandedCategoryId: '汤圆',
              expandedSkuId: 'SKU-1',
              skuExpanded: true,
              detailTab: '品类结构',
            },
          },
        }),
      ),
    );
    for (let i = 0; i < 8; i++) await settle();
    assert.ok(
      stockRangeTest.queries
        .slice(beforeRestore)
        .some((query) => query.base === '华南' && !query.category),
      'restore obtains the current parent detail',
    );
    assert.ok(
      stockRangeTest.queries
        .slice(beforeRestore)
        .some((query) => query.base === '华南' && query.category === '汤圆'),
      'only a currently visible category restores the SKU detail',
    );
    assert.ok(container.textContent.includes('华南品类'));
    const beforeUnknown = stockRangeTest.queries.length;
    await React.act(async () =>
      window.dispatchEvent(
        new window.MessageEvent('message', {
          source: window.parent,
          data: {
            protocol: 'dsh-workbench-view-v1',
            type: 'restore',
            page: 'inventory-aqkc',
            version: 1,
            channel: 'test-ui-generation',
            generation: 2,
            state: {
              version: 1,
              activeBoardTab: '基地结构',
              pathSelection: ['华南基地'],
              expandedBaseId: '不在当前范围',
              expandedCategoryId: '汤圆',
              skuExpanded: true,
            },
          },
        }),
      ),
    );
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(
      stockRangeTest.queries.slice(beforeUnknown).some((query) => query.base === '不在当前范围'),
      false,
      'unknown restored IDs never trigger a detail read',
    );

    stockRangeTest.overviewHold = '华东';
    await filter({ bases: ['华东基地'], tab: '基地结构' });
    const scoped = stockRangeTest.overviewCalls.at(-1);
    assert.deepEqual(scoped.bases, ['华东']);
    assert.equal(
      typeof scoped.onProgress,
      'function',
      'selected bases must publish ready stock before all sources finish',
    );
    await React.act(async () => scoped.onProgress(workspace(['华东'])));
    await settle();
    const cards = container.querySelector('[data-overview-cards="aqkc"]');
    assert.equal(cards.getAttribute('aria-busy'), 'true');
    assert.equal(container.querySelectorAll('progress').length, 0);
    assert.doesNotMatch(container.textContent, /正在加载基地库存指标/);
    assert.match(cards.textContent, /100件/);
    assert.equal(page.pageContext().parts.queryState.state, 'loading');
    assert.equal(page.pageContext().parts.stockOverview.rows, undefined);
    const insightCount = stockRangeTest.insightCalls.length;
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    assert.equal(
      stockRangeTest.insightCalls.length,
      insightCount,
      'partial overview updates must not spend model calls while remaining facts are pending',
    );
    const count = stockRangeTest.overviewCalls.length;
    await React.act(async () =>
      window.dispatchEvent(
        new CustomEvent('aqkc-dashboard-progress', {
          detail: { workspace: workspace() },
        }),
      ),
    );
    await settle();
    assert.equal(
      stockRangeTest.overviewCalls.length,
      count,
      'national progress must not restart selected-base queries',
    );
    assert.equal(scoped.signal.aborted, false);
    assert.equal(cards.getAttribute('aria-busy'), 'true');
    assert.match(cards.textContent, /100件/);
    assert.equal(page.pageContext().parts.stockOverview.rows, undefined);
    await React.act(async () => scoped.onProgress(workspace(['华东']), 'over60-skus'));
    await settle();
    assert.equal(cards.getAttribute('aria-busy'), 'false');
    assert.match(cards.textContent, /100件/);
    assert.equal(page.pageContext().parts.queryState.state, 'loading');
    assert.equal(page.pageContext().parts.stockOverview.rows, undefined);
    assert.equal(stockRangeTest.insightCalls.length, insightCount);
    await filter({ bases: ['华南基地'], tab: '基地结构' });
    assert.equal(scoped.signal.aborted, true);
    await React.act(async () => {
      window.dispatchEvent(
        new CustomEvent('aqkc-dashboard-progress', {
          detail: { workspace: workspace(['华东']), pending: 'over60-skus', bases: ['华东'] },
        }),
      );
      stockRangeTest.overviewWaiters.shift()();
    });
    await settle();
    assert.equal(page.pageContext().parts.stockOverview.rows[0].level, '华南');
    assert.equal(page.pageContext().parts.queryState.scope, '华南基地');

    stockRangeTest.overviewHold = '华南';
    const beforeRefresh = stockRangeTest.overviewCalls.length;
    await React.act(async () =>
      root.render(React.createElement(page.InventoryOperationsWorkbench, { readRevision: 1 })),
    );
    await settle();
    const refreshing = stockRangeTest.overviewCalls
      .slice(beforeRefresh)
      .find(({ bases }) => bases?.[0] === '华南');
    assert.ok(refreshing);
    const updated = workspace(['华南']);
    const refreshedCards = () => container.querySelector('[data-overview-cards="aqkc"]');
    updated.kpis[0].value = '300';
    await React.act(async () => refreshing.onProgress(updated, 'overview'));
    assert.match(refreshedCards().textContent, /200件/);
    assert.equal(refreshedCards().getAttribute('aria-busy'), 'true');
    assert.equal(container.querySelectorAll('progress').length, 0);
    assert.doesNotMatch(container.textContent, /正在加载基地库存指标/);
    await React.act(async () => refreshing.onProgress(updated, 'over60-skus'));
    assert.match(refreshedCards().textContent, /300件/);
    assert.equal(refreshedCards().getAttribute('aria-busy'), 'false');
    assert.equal(page.pageContext().parts.queryState.state, 'loading');
    await React.act(async () => stockRangeTest.overviewWaiters.shift()(updated));
    await settle();
    assert.equal(page.pageContext().parts.queryState.state, 'ready');
    const freezeTab = () => container.querySelector('[id="inventory-tab-周转天数冻结产品"]');
    const checkVisibility = async (sapCatalog) => {
      await React.act(async () =>
        root.render(
          React.createElement(page.InventoryOperationsWorkbench, { readRevision: 1, sapCatalog }),
        ),
      );
      await settle();
    };
    assert.equal(freezeTab(), null);
    await checkVisibility(async () => ({ mode: 'turnover' }));
    assert.equal(freezeTab(), null);
    await checkVisibility(async () => ({ mode: 'catalog', products: [], visible: true }));
    assert.equal(freezeTab()?.getAttribute('role'), 'tab');
    await checkVisibility(async () => {
      throw Error('无权限');
    });
    assert.equal(freezeTab(), null);
    assert.equal(
      container.querySelector('[role="tab"][aria-selected="true"]').textContent,
      '基地结构',
    );
  }
});
