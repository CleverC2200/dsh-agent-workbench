import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('多 SKU 查询仅勾选本页已确认且有权限的冻结工厂，取消和翻页均不执行操作', async (t) => {
  const resolver = createRequire(import.meta.url);
  const { outputFiles } = await build({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client';
      import {FreezeProducts} from './business/inventory-aqkc/source/inventory-light-plugins/src/pages/freeze-products';
      const rows = Array.from({length:12},(_,i)=>({sku:String(10000001+i),base:'郑州', name:'测试产品',days:25}));
      window.stock = {date:'2026-12-15',rows};
      window.changes = [];
      createRoot(document.getElementById('root')).render(<FreezeProducts bases={['郑州']} readRevision={0}
        sapCatalog={async()=>({visible:true,mode:'catalog',products:rows,skuFilter:rows.map(row=>row.sku)})}
        readSapStatus={async items=>items.map(row=>({...row,plants:[{kind:'confirmed',plant:'3001',
          code:row.sku==='10000003'?'Z2':row.sku==='10000004'?'':'04',canChange:row.sku!=='10000005'},
          ...(row.sku==='10000002'?[{kind:'confirmed',code:'04',plant:'S101',canChange:true}]:[])]}))}
        changeSapStatus={(...args)=>window.changes.push(args)} />)
    `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    outfile: 'test.js',
    plugins: [
      {
        name: 'fixture',
        setup(api) {
          api.onResolve({ filter: /^react(?:-dom)?(?:\/|$)/ }, (args) => ({
            path: resolver.resolve(args.path),
          }));
          api.onResolve({ filter: /configured-stock$/ }, (args) => ({
            path: args.path,
            namespace: 'fixture',
          }));
          api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents:
              'export const readTurnoverCandidates=async()=>window.stock;export const turnoverCandidate=()=>[];',
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1040, height: 820 } });
  await page.route('**/*', (route) => route.abort());
  await page.setContent('<div id="root"></div>');
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text });
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text });
  const query = page.getByRole('button', { name: '查询', exact: true });
  const batch = page.getByRole('button', { name: '批量解冻' });
  const checks = page.getByRole('checkbox');
  await expect(page.locator('button.freeze-action').first()).toBeVisible();
  await expect(batch).toHaveCount(0);
  await page
    .locator('input[name=sku]')
    .fill(Array.from({ length: 12 }, (_, i) => String(10000001 + i)).join('、'));
  await query.click();
  await expect(checks).toHaveCount(10);
  await expect(batch).toBeDisabled();
  for (const i of [2, 3, 4]) await expect(checks.nth(i)).toBeDisabled();
  await checks.first().check();
  await checks.nth(1).check();
  await expect(batch).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await batch.click();
  const dialog = page.getByRole('dialog', { name: '确认解冻' });
  await expect(dialog.getByRole('listitem')).toHaveCount(3);
  await expect(dialog).toContainText('S101 / 10000002');
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(batch).toBeDisabled();
  await expect(checks).toHaveCount(2);
  await checks.first().check();
  await query.click();
  await expect(batch).toBeDisabled();
  await expect(page.locator('progress')).toHaveCount(0);
  await expect(page.locator('[aria-current="page"]')).toHaveCSS('justify-content', 'center');
  await expect(page.locator('button[data-action="freeze"]').first()).toHaveCSS(
    'background-color',
    'rgb(221, 18, 60)',
  );
  await expect(batch).toBeDisabled();
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});
