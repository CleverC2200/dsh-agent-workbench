import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

test('冻结清单同范围不重启，超时可重试且旧响应不可覆盖新结果', async (t) => {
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
          api.onResolve({ filter: /configured-stock$|dsh-ui\/controls$/ }, (args) => ({
            path: args.path,
            namespace: 'mock',
          }));
          api.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents:
              'export const DataPagination=()=>null; export const readTurnoverCandidates=(...args)=>readStock(...args);',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  const calls = [];
  const readStock = (bases, signal, options) =>
    new Promise((resolve) => calls.push({ bases, signal, options, resolve }));
  new Function('module', 'require', 'readStock', bundle.outputFiles[0].text)(
    mod,
    createRequire(import.meta.url),
    readStock,
  );
  const product = { base: '华东', sku: '10000055', name: '汤圆' };
  const sapCatalog = async () => ({
    visible: true,
    mode: 'catalog',
    skuFilter: [product.sku],
    products: [product],
  });
  const render = () =>
    act(async () =>
      root.render(
        React.createElement(mod.exports.FreezeProducts, {
          bases: ['华东'],
          sapCatalog,
          readRevision: 0,
        }),
      ),
    );
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await render();
  await render();
  assert.equal(calls.length, 1);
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

  // 插件沙箱禁止表单提交，关闭预测必须直接调用 dialog.close()。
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
});
