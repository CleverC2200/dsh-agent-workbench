import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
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
