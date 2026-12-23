import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

test('冻结清单可重试且不被旧响应覆盖，沙箱内查询和确认无需提交表单', async (t) => {
  const dom = new JSDOM('<div id="root"></div>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.querySelector('#root'));
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const bundle = await build({
    entryPoints: [
      'business/inventory-aqkc/source/inventory-light-plugins/src/pages/freeze-products.tsx',
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'freeze.cjs',
    write: false,
    jsx: 'automatic',
    external: ['react', 'react-dom'],
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'stock',
        setup(api) {
          api.onResolve(
            { filter: /read-forecast$|configured-stock$|dsh-ui\/controls$/ },
            (args) => ({
              path: args.path,
              namespace: 'mock',
            }),
          );
          api.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents:
              'export const readForecast=async rows=>{forecasts.push(rows);return new Map()};export const DataPagination=(props)=>{pagination.push(props);return null}; export const readFreezeMetrics=(...args)=>readStock(...args);export const readTurnoverCandidates=(...args)=>readStock(...args);',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  const calls = [];
  const readStock = (bases, signal, options) =>
    new Promise((resolve) => calls.push({ bases, signal, options, resolve }));
  const pagination = [];
  const forecasts = [];
  new Function(
    'module',
    'require',
    'readStock',
    'pagination',
    'forecasts',
    bundle.outputFiles[0].text,
  )(mod, createRequire(import.meta.url), readStock, pagination, forecasts);
  const product = { base: '华东', sku: '10000055', name: '汤圆' };
  const sapCatalog = async () => ({
    visible: true,
    mode: 'catalog',
    skuFilter: [product.sku],
    products: [product],
  });
  const writes = [];
  let reads = 0;
  const readSapStatus = async (items) => {
    reads++;
    return items.map((row) => ({
      ...row,
      plants: [{ plant: '6001', kind: 'confirmed', code: '04', canChange: true }],
    }));
  };
  const changeSapStatus = async (action, row) => {
    writes.push(action);
    return { ...row, kind: 'confirmed', code: '' };
  };
  const render = () =>
    act(async () =>
      root.render(
        React.createElement(mod.exports.FreezeProducts, {
          bases: ['华东'],
          sapCatalog,
          readSapStatus,
          changeSapStatus,
          readRevision: 0,
        }),
      ),
    );
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await render();
  await render();
  assert.equal(calls.length, 1);
  assert.equal(document.querySelector('.freeze-scroll tbody td[colspan]').colSpan, 13);
  assert.deepEqual(calls[0].options.skuFilter, [product.sku]);
  await act(async () => t.mock.timers.tick(35001));
  assert.equal(calls[0].signal.aborted, true);
  assert.match(document.querySelector('[role=alert]').textContent, /超时/);
  await act(async () => document.querySelector('[role=alert] button').click());
  assert.equal(calls.length, 2);
  await act(async () => calls[1].resolve({ date: '2026-12-11', rows: [{ ...product, days: 12 }] }));
  await act(async () => calls[0].resolve({ date: '2026-12-09', rows: [] }));
  assert.match(document.body.textContent, /汤圆/);
  assert.doesNotMatch(document.body.textContent, /数据更新中|2026-12-09|超时/);

  const chart = document.querySelector('button.freeze-days');
  const dialog = document.querySelector('dialog.forecast-dialog');
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  await act(async () => chart.click());
  assert.equal(dialog.open, true);
  const close = dialog.querySelector('button');
  assert.equal(close.type, 'button');
  await act(async () => close.click());
  assert.equal(dialog.open, false);
  await act(async () => chart.click());
  assert.equal(dialog.open, true);

  await act(async () => close.click());
  const before = reads;
  await act(async () => document.querySelector('button.freeze-search').click());
  assert.equal(reads, before + 1);
  const confirm = document.querySelector('dialog:not(.forecast-dialog)');
  confirm.showModal = () => {
    confirm.open = true;
  };
  confirm.close = (value) => {
    confirm.returnValue = value;
    confirm.open = false;
    confirm.dispatchEvent(new dom.window.Event('close'));
  };
  const buttons = confirm.querySelectorAll('button');
  for (const button of buttons) {
    await act(async () => document.querySelector('tbody button.freeze-action').click());
    assert.equal(confirm.open, true);
    assert.equal(button.type, 'button');
    assert.deepEqual(writes, []);
    await act(async () => button.click());
    assert.equal(confirm.open, false);
  }
  assert.deepEqual(writes, ['unfreeze']);
  const allBases = ['华东', '华南', '西南', '遂平', '郑州'];
  const liveCatalog = async () => ({ mode: 'turnover', visible: true, managed: true });
  await act(async () =>
    root.render(
      React.createElement(mod.exports.FreezeProducts, {
        key: 'managed',
        bases: allBases,
        sapCatalog: liveCatalog,
        readSapStatus,
        changeSapStatus,
        readRevision: 1,
      }),
    ),
  );
  const latest = calls.at(-1);
  assert.deepEqual(latest.bases, allBases);
  assert.equal(latest.options.managed, true);
  assert.equal(latest.options.skuFilter, undefined);
  assert.equal(latest.options.includeBelowThreshold, false);
  const rows = Array.from({ length: 25 }, (_, i) => ({
    ...product,
    base: allBases[Math.floor(i / 5)],
    sku: String(20000000 + (i % 5)),
    inventory: i === 0 ? null : 200,
    target: 100,
    targetDays: i === 1 ? 0 : i === 2 ? null : 10,
    demand: i === 1 ? 0 : i === 2 ? null : 8,
    dailyOutbound: i === 1 ? null : i === 2 ? 0 : 10,
    days: i < 3 ? null : 25,
  }));
  await act(async () =>
    latest.resolve({
      rows,
      threshold: 20,
      date: '2026-12-14',
      businessDate: '2026-12-15',
      plan: { month: '2026-12-01', version: '按基地选版' },
    }),
  );
  const table = document.querySelector('.freeze-scroll > table');
  const headers = [...table.querySelectorAll('thead th[scope="col"]')].map((th) => th.textContent);
  assert.equal(headers.length, 13);
  assert.deepEqual(headers.slice(4, 8), [
    '目标天数',
    '日均需求计划量（件/天）',
    '日均出库量（件/天）',
    '当前库存',
  ]);
  assert.deepEqual(
    [...table.tBodies[0].rows]
      .slice(0, 3)
      .map((row) => [row.cells[5].textContent, row.cells[6].textContent]),
    [
      ['8', '10'],
      ['0', '-'],
      ['-', '0'],
    ],
  );
  const summary = document.getElementById(table.getAttribute('aria-describedby'));
  assert.ok(
    summary && summary.compareDocumentPosition(table) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.match(
    summary.textContent,
    /库存快照 2026-12-14 · 计划 2026-12 按基地选版 · 2026-12-15 展望周转 ≥ 20 天，或目标周转天数为 0 或空。/,
  );
  assert.doesNotMatch(document.body.textContent, /仅显示 SAP 状态|继续查询|本页已选 0 行/);
  assert.equal(document.querySelector('select[name=base]').value, '');
  assert.doesNotMatch(table.querySelector('tbody tr').textContent, /不可下单/);
  assert.match(document.body.textContent, /目标周转天数为空 · 按规则不可下单/);
  assert.match(document.body.textContent, /目标周转天数为 0 · 按规则不可下单/);
  assert.equal(document.querySelectorAll('tbody button.freeze-action').length, 10);
  assert.deepEqual(forecasts.at(-1), rows.slice(0, 10));
  assert.equal(pagination.at(-1).totalCount, 25);
  assert.equal(pagination.at(-1).hasNext, true);
  await act(async () => pagination.at(-1).onPageChange(2));
  assert.equal(pagination.at(-1).totalCount, 25);
  assert.deepEqual(forecasts.at(-1), rows.slice(10, 20));
  await act(async () => pagination.at(-1).onPageChange(3));
  assert.deepEqual(forecasts.at(-1), rows.slice(20));
  assert.equal(document.querySelectorAll('tbody button.freeze-action').length, 5);
  assert.deepEqual(writes, ['unfreeze']);

  const old = {
    ...product,
    inventory: 6050,
    days: 23.74,
    target: 2200,
    demand: 200,
    targetDays: 8.22,
    plants: [{ plant: '6001', kind: 'confirmed', code: '04', version: 'v1' }],
    forecast: [{ days: 22.9 }],
  };
  const catalog = Object.assign(async () => ({ mode: 'turnover', visible: true, daily: true }), {
    loadDaily: async () => ({
      kind: 'ready',
      batchId: 'old',
      revision: 'v1',
      date: '2026-12-16',
      rows: [old],
    }),
  });
  const beforeMetrics = reads;
  await act(async () =>
    root.render(
      React.createElement(mod.exports.FreezeProducts, {
        key: 'daily',
        bases: ['华东'],
        sapCatalog: catalog,
        readSapStatus,
        changeSapStatus,
        readRevision: 2,
      }),
    ),
  );
  assert.doesNotMatch(document.body.textContent, /6,050|23\.74/);
  const fresh = {
    ...old,
    inventory: 5406,
    days: 54.00599,
    target: 1201.2,
    demand: 100.1,
    dailyOutbound: 50.05,
    targetDays: 24,
    gap: 4204.8,
    forecast: undefined,
    version: '纠偏',
  };
  await act(async () =>
    calls.at(-1).resolve({
      date: '2026-12-17',
      businessDate: '2026-12-17',
      plan: { month: '2026-12-01', version: '纠偏' },
      rows: [fresh],
    }),
  );
  assert.match(document.body.textContent, /SAP 清单 2026-12-16.*库存快照 2026-12-17.*纠偏/);
  assert.match(document.body.textContent, /当前和预测均按日均需求计划量计算/);
  assert.equal(document.querySelector('.freeze-days b').textContent, '54.0');
  assert.deepEqual(
    [...document.querySelectorAll('.freeze-scroll > table > tbody > tr > td')]
      .slice(3, 9)
      .map((cell) => cell.textContent),
    ['24.0', '100.1', '50.05', '5,406', '1,201.2', '+4,204.8'],
  );
  assert.match(document.body.textContent, /已冻结（只读）/);
  assert.doesNotMatch(document.body.textContent, /6,050|23\.74|22\.9/);
  assert.equal(document.querySelectorAll('tbody button.freeze-action').length, 0);
  assert.equal(reads, beforeMetrics);
  assert.deepEqual(forecasts.at(-1), [fresh]);
  assert.deepEqual(writes, ['unfreeze']);
});
