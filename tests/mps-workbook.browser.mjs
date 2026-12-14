import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { mpsDownloadText } from './helpers/mps-download.mjs';

test('browser downloads the MPS workbook without allocating a character array for the archive', async (t) => {
  const bundle = await build({
    entryPoints: ['static/mps/source/workbook.js'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button>导出产销存结果</button>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const rows = Array.from({ length: 800 }, (_, index) => ({
      产品编码: String(index).padStart(5, '0'),
      异常说明: 'X'.repeat(1500),
    }));
    const arrayLengths = [];
    globalThis.mpsExportArrayLengths = arrayLengths;
    document.querySelector('button').onclick = async () => {
      const NativeArray = Array;
      globalThis.Array = new Proxy(NativeArray, {
        construct(target, args, receiver) {
          if (args.length === 1 && typeof args[0] === 'number') arrayLengths.push(args[0]);
          return Reflect.construct(target, args, receiver);
        },
      });
      try {
        await globalThis.mpsWorkbook.downloadWorkbook('产销存结果.xlsx', [
          { name: '产销存结果', columns: ['产品编码', '异常说明'], rows },
        ]);
      } finally {
        globalThis.Array = NativeArray;
      }
    };
  });
  const file = page.waitForEvent('download', { timeout: 10000 });
  await page.getByRole('button', { name: '导出产销存结果' }).click();
  const download = await file;
  const allocation = await page.evaluate(() => Math.max(...globalThis.mpsExportArrayLengths));
  assert.ok(allocation < 800 * 1500, `Unexpected archive-sized Array allocation of ${allocation}`);
  const csv = await mpsDownloadText(await download.path(), '产销存结果');
  assert.equal(csv.split('\n').length, 801);
  assert.match(csv, /^产品编码,异常说明\n00000,X+/);
  assert.ok(csv.endsWith(`\n00799,${'X'.repeat(1500)}`));
});

test('Excel export can be cancelled while writing without a late download', async (t) => {
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const bundle = await build({
    entryPoints: ['static/mps/source/workbook.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button id="export">导出</button><input aria-label="继续输入">');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.evaluate(() => {
    const columns = Array.from({ length: 48 }, (_, index) => `列${index}`);
    const rows = Array.from({ length: 5770 }, (_, index) =>
      Object.fromEntries(columns.map((column) => [column, `${index}-${column}`])),
    );
    document.querySelector('#export').onclick = () => {
      globalThis.exportResult = globalThis.mpsWorkbook
        .downloadWorkbook('结果.xlsx', [{ name: '全部结果', columns, rows }])
        .then(
          () => 'finished',
          (error) => error.name,
        );
    };
  });
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '写出Excel' }).waitFor();
  await page.getByRole('button', { name: '取消导出' }).click({ timeout: 3000 });
  await page.getByLabel('继续输入').fill('继续');
  assert.equal(await page.evaluate(() => globalThis.exportResult), 'AbortError');
  assert.match(await page.getByRole('status').innerText(), /已取消/);
  await page.waitForTimeout(300);
  assert.equal(downloads, 0);
});

test('5770 SKU Excel export keeps the page responsive and preserves every row and column', async (t) => {
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const bundle = await build({
    entryPoints: ['static/mps/source/workbook.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button>导出大样本</button><input aria-label="导出时输入">');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const columns = [
      '产品编码',
      '产品名称',
      '数量',
      '环比',
      ...Array.from({ length: 44 }, (_, i) => `月份${i}`),
    ];
    const rows = Array.from({ length: 5770 }, (_, index) => ({
      产品编码: String(index).padStart(6, '0'),
      产品名称: '=产品',
      数量: index === 0 ? 0 : index,
      环比: index === 0 ? '' : 0.125,
      ...Object.fromEntries(columns.slice(4).map((column, i) => [column, index + i])),
    }));
    globalThis.exportStages = [];
    globalThis.maxExportGap = 0;
    document.querySelector('button').onclick = async () => {
      let previous = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        globalThis.maxExportGap = Math.max(globalThis.maxExportGap, now - previous);
        previous = now;
      }, 10);
      try {
        await globalThis.mpsWorkbook.downloadWorkbook(
          '全部结果.xlsx',
          [{ name: '全部结果', columns, rows }],
          { onProgress: (stage) => globalThis.exportStages.push(stage) },
        );
      } finally {
        clearInterval(timer);
      }
    };
  });
  const file = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出大样本' }).click();
  await page.getByLabel('导出时输入').fill('仍可输入');
  const download = await file;
  assert.equal(download.suggestedFilename(), '全部结果.xlsx');
  const csv = await mpsDownloadText(await download.path(), '全部结果');
  assert.equal(csv.split('\n').length, 5771);
  assert.match(csv, /\n000000,=产品,0,,0,1,2/);
  assert.ok(csv.endsWith(',5810,5811,5812'));
  const metrics = await page.evaluate(() => ({ gap: maxExportGap, stages: exportStages }));
  assert.ok(metrics.stages.some((stage) => stage.startsWith('准备数据 ')));
  assert.ok(metrics.stages.includes('写出Excel'));
  assert.ok(metrics.gap < 200, `Export blocked the page for ${metrics.gap} ms`);
  t.diagnostic(JSON.stringify({ rows: 5770, columns: 48, maxTimerGapMs: metrics.gap }));
});

test('Excel export reports the original failure and a newer export suppresses the previous download', async (t) => {
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const bundle = await build({
    entryPoints: ['static/mps/source/workbook.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const error = await page.evaluate(async () => {
    try {
      await mpsWorkbook.downloadWorkbook('失败.xlsx', [
        { name: '不合法/表名', columns: ['数量'], rows: [] },
      ]);
    } catch (error) {
      return error.message;
    }
  });
  assert.match(error, /Sheet name cannot contain/);
  assert.match(await page.getByRole('alert').innerText(), /导出失败/);
  const downloads = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const file = page.waitForEvent('download');
  assert.deepEqual(
    await page.evaluate(async () => {
      const tables = [{ name: '结果', columns: ['数量'], rows: [{ 数量: 0 }] }];
      const first = mpsWorkbook
        .downloadWorkbook('旧结果.xlsx', tables)
        .catch((error) => error.name);
      await mpsWorkbook.downloadWorkbook('新结果.xlsx', tables);
      return first;
    }),
    'AbortError',
  );
  await file;
  await page.waitForTimeout(100);
  assert.deepEqual(downloads, ['新结果.xlsx']);
});

test('annual Excel uses the same background path and product imports preserve Excel identifiers', async (t) => {
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `export {workbookBytes} from './static/mps/source/workbook.js'; export {productFileText} from './static/mps/source/product-file.js';`,
    },
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const actual = await page.evaluate(async () => {
    const source = [
      {
        belong_base: '甲',
        material_code: '00001234',
        material_name: '=产品',
        sub_category: '水饺',
        stat_month: '2026-12',
        demand_qty: 0,
      },
    ];
    const bytes = await mpsWorkbook.workbookBytes([source, ['2026-12'], '甲'], { annual: true });
    const obsoleteBytes = bytes.buffer.slice(0);
    const csv = await mpsWorkbook.productFileText({
      name: '年度.xlsx',
      arrayBuffer: async () => bytes.buffer,
    });
    const controller = new AbortController();
    const NativeWorker = Worker;
    let terminated = 0;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        queueMicrotask(() => controller.abort());
      }
      terminate() {
        terminated++;
        return super.terminate();
      }
    };
    let cancelled;
    try {
      await mpsWorkbook.productFileText(
        { name: '已重选.xlsx', arrayBuffer: async () => obsoleteBytes },
        { signal: controller.signal },
      );
    } catch (error) {
      cancelled = error.name;
    } finally {
      window.Worker = NativeWorker;
    }
    if (cancelled !== 'AbortError' || terminated !== 1)
      throw Error(`Obsolete product import was not terminated: ${cancelled}, ${terminated}`);
    try {
      await mpsWorkbook.workbookBytes([source, ['2026-12'], '乙'], { annual: true });
    } catch (error) {
      return { csv, error: error.message };
    }
  });
  assert.match(actual.csv, /00001234,=产品,0,0/);
  assert.equal(actual.error, '年度明细超出当前基地或月份范围，请重新下载');
});

test('exports started in a native dialog remain cancellable after the dialog closes', async (t) => {
  const { mpsComputePlugin } = await import('../scripts/mps-compute-build.mjs');
  const bundle = await build({
    entryPoints: ['static/mps/source/workbook.js'],
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName: 'mpsWorkbook',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<div class="ap-board"><header class="ap-board-head"><button id="page-action">页面动作</button></header><main class="ap-board-body"><div style="height:2400px">页面内容</div></main></div><dialog class="dc-dialog"><div class="dc-dialog-head"><button>弹窗导出</button><button id="close">关闭原弹窗</button></div><div class="dc-dialog-body">弹窗内容</div></dialog>',
  );
  for (const name of ['layout.css', 'demand-confirmation.css'])
    await page.addStyleTag({ content: await readFile('static/mps/source/' + name, 'utf8') });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    document.querySelector('.ap-board-body').scrollTop = 600;
    document.querySelector('#page-action').onclick = () => {
      window.pageActionRan = true;
    };
    const dialog = document.querySelector('dialog');
    dialog.showModal();
    document.querySelector('#close').onclick = () => dialog.close();
    dialog.querySelector('button').onclick = () => {
      globalThis.exportResult = mpsWorkbook
        .downloadWorkbook('弹窗结果.xlsx', async ({ signal }) => {
          while (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 10));
          signal.throwIfAborted();
        })
        .catch((error) => error.name);
    };
  });
  await page.getByRole('button', { name: '弹窗导出' }).click();
  assert.equal(await page.locator('dialog').getByRole('button', { name: '取消导出' }).count(), 1);
  await page.getByRole('button', { name: '关闭原弹窗' }).click();
  assert.equal(await page.locator('.ap-board-body').evaluate((element) => element.scrollTop), 600);
  await expect(page.locator('.ap-board > .mps-export-status')).toHaveCount(1);
  await page.getByRole('button', { name: '页面动作' }).click();
  assert.equal(await page.evaluate(() => window.pageActionRan), true);
  await page.getByRole('button', { name: '取消导出' }).click();
  assert.equal(await page.evaluate(() => exportResult), 'AbortError');
  await page.getByRole('button', { name: '关闭导出提示' }).click();
  assert.equal(await page.getByRole('status').count(), 0);
});
