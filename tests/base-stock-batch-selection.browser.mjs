import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

async function openList(t, count = 12) {
  const resolver = createRequire(import.meta.url);
  const { outputFiles } = await build({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client';
      import {FreezeProducts} from './business/inventory-aqkc/source/inventory-light-plugins/src/pages/freeze-products';
      const rows = Array.from({length:${count}},(_,i)=>({sku:String(10000001+i),base:'郑州', name:'测试产品',days:25}));
      window.stock = {date:'2026-12-15',rows};
      window.changes = [];
      window.reads = [];
      const status = (row) => {
        if (rows.length === 12) return [{kind:'confirmed',plant:'3001',
          code:row.sku==='10000003'?'Z2':row.sku==='10000004'?'':'04',canChange:row.sku!=='10000005'},
          ...(row.sku==='10000002'?[{kind:'confirmed',code:'04',plant:'S101',canChange:true}]:[])];
        const plant = {kind:'confirmed',plant:'3001',code:'04',canChange:true};
        if (row.sku==='10000021') return [plant,{...plant,plant:'S101',code:'Z2'}];
        if (row.sku==='10000022') return [{plant:'3001',kind:'failed'}];
        if (row.sku==='10000023') return [];
        if (row.sku==='10000024') return [plant];
        if (row.sku==='10000025') return [{...plant,code:''}];
        return [{...plant,code:'Z2'}];
      };
      createRoot(document.getElementById('root')).render(<FreezeProducts bases={['郑州']} readRevision={0}
        sapCatalog={async()=>({visible:true,mode:'catalog',products:rows,skuFilter:rows.map(row=>row.sku)})}
        readSapStatus={async items=>{
          window.reads.push(items.length);
          if(window.incomplete) return [];
          return items.map(row=>({...row,plants:status(row)}));
        }}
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
  return page;
}

test('只显示已确认的空状态或 04，混合限制、无工厂和失败均不当作空码', async (t) => {
  const page = await openList(t, 25);
  const more = page.getByRole('button', { name: '继续查询' });
  await expect(more).toBeVisible();
  const rows = page.locator('.freeze-products tbody tr');
  await expect(rows).toHaveCount(0);
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10]);
  await more.click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('10000024');
  await expect(rows.first()).toContainText('已冻结');
  await expect(rows.last()).toContainText('10000025');
  await expect(rows.last()).toContainText('未冻结');
  await expect(page.getByText(/部分 SAP 状态无法确认/)).toBeVisible();
  await expect(page.getByText('共 2 条')).toBeVisible();
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 5]);
  const query = page.getByRole('button', { name: '查询', exact: true });
  await page.getByLabel('产品编码').fill('10000024');
  await page.evaluate(() => {
    window.incomplete = true;
  });
  await query.click();
  await expect(page.getByText(/SAP 状态查询失败/)).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.evaluate(() => {
    window.incomplete = false;
  });
  await query.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000024');
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('多 SKU 查询仅勾选本页已确认且有权限的冻结工厂，取消和翻页均不执行操作', async (t) => {
  const page = await openList(t);
  const query = page.getByRole('button', { name: '查询', exact: true });
  const batch = page.getByRole('button', { name: '批量解冻' });
  const checks = page.getByRole('checkbox');
  await expect(page.locator('button.freeze-action').first()).toBeVisible();
  await expect(batch).toHaveCount(0);
  const sku = page.getByLabel('产品编码', { exact: true });
  const rows = page.locator('.freeze-products tbody tr');
  await expect(page.locator('.freeze-products input[list], .freeze-products datalist')).toHaveCount(
    0,
  );
  await expect(sku).toHaveAttribute('autocomplete', 'off');
  await sku.pressSequentially('10000008');
  await expect(sku).toHaveValue('10000008');
  await sku.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await sku.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await expect(rows).toHaveCount(10);
  await expect(page.locator('select[name=status] option')).toHaveCount(3);
  await expect(page.locator('tbody')).not.toContainText('10000003');
  await expect(page.locator('tbody')).toContainText('10000011');
  await sku.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000008');
  await expect(sku).toHaveValue('10000008');
  await sku.fill('10000002，10000002');
  await query.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000002');
  await expect(batch).toHaveCount(0);
  await page.getByRole('button', { name: '重置' }).click();
  await expect(sku).toHaveValue('');
  await expect(rows).toHaveCount(10);
  const codes = Array.from({ length: 12 }, (_, i) => String(10000001 + i)).join('、');
  await sku.fill(codes);
  await query.click();
  await expect(checks).toHaveCount(10);
  await expect(batch).toBeDisabled();
  for (const i of [2, 3]) await expect(checks.nth(i)).toBeDisabled();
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
  await expect(checks).toHaveCount(1);
  await expect(rows).toContainText('10000012');
  await checks.first().check();
  await expect(batch).toBeEnabled();
  await sku.fill('10000008');
  await expect(batch).toBeDisabled();
  await sku.fill(codes);
  await expect(batch).toBeDisabled();
  await query.click();
  await expect(batch).toBeDisabled();
  await expect(page.locator('progress')).toHaveCount(0);
  await expect(page.locator('[aria-current="page"]')).toHaveCSS('justify-content', 'center');
  await expect(page.locator('button[data-action="freeze"]').first()).toHaveCSS(
    'background-color',
    'rgb(221, 18, 60)',
  );
  await expect(batch).toBeDisabled();
  await sku.fill('10000003');
  await query.click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByText('没有符合 SAP 状态条件的产品。')).toBeVisible();
  await sku.fill('');
  await page.locator('select[name=status]').selectOption('unfrozen');
  await query.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000004');
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});
