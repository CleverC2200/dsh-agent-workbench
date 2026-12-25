import test from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

async function openList(t, count = 12, delaySecondBatch = false) {
  const resolver = createRequire(import.meta.url);
  const { outputFiles } = await build({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client';
      import {FreezeProducts} from './business/inventory-aqkc/source/inventory-light-plugins/src/pages/freeze-products';
      const rows = Array.from({length:${count}},(_,i)=>({sku:String(10000001+i),base:${count}===32 && i>=20?'华东':'郑州', name:'测试产品',days:25}));
      window.stock = {date:'2026-12-15',rows};
      window.changes = [];
      window.reads = [];
      const status = (row) => {
        if (rows.length === 12) return [{kind:'confirmed',plant:'3001',
          code:row.sku==='10000003'?'Z2':row.sku==='10000004'?'':'04',canChange:row.sku!=='10000005'},
          ...(row.sku==='10000002'?[{kind:'confirmed',code:'04',plant:'S101',canChange:true}]:[])];
        const plant = {kind:'confirmed',plant:'3001',code:'04',canChange:true};
        if (rows.length === 32) return [plant];
        if (rows.length === 65) return Number(row.sku)<=10000010 || ['10000041','10000065'].includes(row.sku)
          ? [plant] : [{...plant,code:'Z2'}];
        if (row.sku==='10000021') return [plant,{...plant,plant:'S101',code:'Z2'}];
        if (row.sku==='10000022') return [{plant:'3001',kind:'failed'}];
        if (row.sku==='10000023') return [];
        if (row.sku==='10000024') return [plant];
        if (row.sku==='10000025') return [{...plant,code:''}];
        return [{...plant,code:'Z2'}];
      };
      createRoot(document.getElementById('root')).render(<FreezeProducts bases={['郑州','华东']} readRevision={0}
        sapCatalog={async()=>({visible:true,mode:'catalog',products:rows,skuFilter:rows.map(row=>row.sku)})}
        readSapStatus={async (items,signal)=>{
          window.reads.push(items.length);
          if (${delaySecondBatch} && window.reads.length===2) {
            signal.addEventListener('abort',()=>{window.cancelled=true});
            await new Promise(resolve=>{window.resume=resolve});
          }
          if (window.pauseReturn && !signal.aborted) {
            window.pauseReturn=false;
            await new Promise(resolve=>{window.finishReturn=resolve});
          }
          if(window.incomplete) return [];
          if(window.restore) return items.map(row=>({...row,plants:[{plant:'3001',kind:'confirmed',code:'',canChange:true}]}));
          if(window.missing) return items.slice(1).map(row=>({...row,plants:status(row)}));
          return items.map(row=>({...row,plants:status(row)}));
        }}
        changeSapStatus={async (action,item)=>{
          window.changes.push([action,item.plant,item.sku]);
          if(item.plant==='S101') throw new Error('模拟工厂失败');
          return {...item,kind:'updated',code:action==='freeze'?'04':''};
        }} />)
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
              'export const readFreezeMetrics=async()=>{throw Error()};export const readTurnoverCandidates=async()=>window.stock;export const turnoverCandidate=()=>[];',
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

test('自动跨过连续受限批次，无需翻页就能查完并显示总数，不将每页条数当作总数', async (t) => {
  const page = await openList(t, 65);
  const rows = page.locator('.freeze-products tbody tr');
  const next = page.getByRole('button', { name: '下一页' });
  await expect(next).toBeEnabled();
  await expect(rows).toHaveCount(10);
  await expect(page.getByText('继续查询')).toHaveCount(0);
  await expect(page.getByText(/本页已选 0 行|共 10 条/)).toHaveCount(0);
  await expect(page.getByText('共 12 条')).toBeVisible();
  const scroll = page.locator('.freeze-scroll');
  await scroll.evaluate((el) => {
    el.style.maxHeight = '160px';
    el.scrollTop = 200;
  });
  await next.click();
  await expect(rows).toHaveCount(2);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(rows.first()).toContainText('10000041');
  await expect(rows.last()).toContainText('10000065');
  await expect(page.getByText('共 12 条')).toBeVisible();
  await expect(next).toBeDisabled();
  await page.getByRole('button', { name: '上一页' }).click();
  await expect(rows).toHaveCount(10);
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 10, 10, 10, 10, 5]);
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('下一页探查不锁住已满的本页，重新搜索取消旧请求，迟到的响应不覆盖新结果', async (t) => {
  const page = await openList(t, 65, true);
  await page.waitForFunction(() => typeof window.resume === 'function');
  const rows = page.locator('.freeze-products tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(page.getByRole('checkbox', { name: '全选本页可操作产品' })).toBeEnabled();
  await page.getByLabel('产品编码').fill('10000065');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000065');
  expect(await page.evaluate(() => window.cancelled)).toBe(true);
  await page.evaluate(async () => {
    window.resume();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('10000065');
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 1]);
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('只显示已确认的空状态或 04，混合限制、无工厂和失败均不当作空码', async (t) => {
  const page = await openList(t, 25);
  const rows = page.locator('.freeze-products tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('10000024');
  await expect(rows.first()).toContainText('已冻结');
  await expect(rows.last()).toContainText('10000025');
  await expect(rows.last()).toContainText('未冻结');
  await expect(page.getByText(/部分 SAP 状态无法确认/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '重试 2 条未确认状态' })).toBeVisible();
  await expect(page.getByText('已匹配 2 条')).toBeVisible();
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 5]);
  const query = page.getByRole('button', { name: '查询', exact: true });
  await page.getByLabel('产品编码').fill('10000024');
  await page.evaluate(() => {
    window.incomplete = true;
  });
  await query.click();
  await expect(page.getByText(/仍有 1 条 SAP 状态待核实/)).toBeVisible();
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
  const checks = page.locator('tbody').getByRole('checkbox');
  await expect(page.locator('tbody button.freeze-action').first()).toBeVisible();
  await expect(batch).toBeDisabled();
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
  await expect(batch).toBeDisabled();
  await page.getByRole('button', { name: '重置' }).click();
  await expect(sku).toHaveValue('');
  await expect(rows).toHaveCount(10);
  const codes = Array.from({ length: 12 }, (_, i) => String(10000001 + i)).join('、');
  await sku.fill(codes);
  await query.click();
  await expect(checks).toHaveCount(10);
  await expect(batch).toBeDisabled();
  await expect(checks.nth(2)).toBeEnabled();
  await expect(checks.nth(3)).toBeDisabled();
  await checks.first().check();
  await checks.nth(1).check();
  await expect(batch).toHaveCSS('background-color', 'rgb(221, 18, 60)');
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
  await expect(page.locator('tbody button[data-action="freeze"]').first()).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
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

test('冻结清单的基地和状态筛选使用线条箭头，选中标记靠右且键盘切换不改变宽度', async (t) => {
  const page = await openList(t);
  await page.addStyleTag({ content: 'body { font: 12px/1.5 sans-serif; }' });
  const filters = page.getByRole('search', { name: '冻结产品筛选' });
  for (const name of ['基地', '状态']) {
    const select = filters.getByRole('combobox', { name, exact: true });
    const initial = await select.boundingBox();
    await select.click();
    await expect(select).toHaveCSS('appearance', 'base-select');
    await expect(select.locator('option:checked')).toBeVisible();
    const icons = await select.evaluate((el) => {
      const arrow = getComputedStyle(el, '::picker-icon');
      const mark = getComputedStyle(el.selectedOptions[0], '::checkmark');
      return [arrow.width, arrow.maskImage !== 'none', mark.order];
    });
    expect(icons).toEqual(['14px', true, '1']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(select).not.toHaveValue('');
    await expect(select).toBeFocused();
    expect((await select.boundingBox()).width).toBe(initial.width);
  }
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('冻结用白底灰字，解冻用红底白字，行内和批量操作配色一致', async (t) => {
  const page = await openList(t);
  const all = page.getByRole('checkbox', { name: '全选本页可操作产品' });
  await expect(all).toBeEnabled();
  const white = 'rgb(255, 255, 255)';
  for (const action of ['冻结', '解冻']) {
    const button = page.getByRole('button', { name: '批量' + action, exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveCSS('background-color', white);
  }
  await all.check();
  for (const area of [page.getByRole('search'), page.locator('tbody')]) {
    const freeze = area.getByRole('button', { name: /^(批量)?冻结/ }).first();
    const unfreeze = area.getByRole('button', { name: /^(批量)?解冻/ }).first();
    await expect(freeze).toHaveCSS('background-color', white);
    await expect(freeze).toHaveCSS('color', 'rgb(98, 107, 120)');
    await expect(unfreeze).toHaveCSS('background-color', 'rgb(221, 18, 60)');
    await expect(unfreeze).toHaveCSS('color', white);
    await freeze.hover();
    await expect(freeze).toHaveCSS('background-color', 'rgb(243, 244, 246)');
    await unfreeze.hover();
    await expect(unfreeze).toHaveCSS('background-color', 'rgb(201, 16, 41)');
  }
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('默认列表全选限当前页，批量操作按工厂状态分组，选中和取消均不写入', async (t) => {
  const page = await openList(t);
  const all = page.getByRole('checkbox', { name: '全选本页可操作产品' });
  const freeze = page.getByRole('button', { name: '批量冻结', exact: true });
  const unfreeze = page.getByRole('button', { name: '批量解冻', exact: true });
  const one = page.getByRole('checkbox', { name: '选择 郑州 10000004' });
  await expect(all).toBeEnabled();
  await expect(freeze).toBeDisabled();
  await one.focus();
  await page.keyboard.press('Space');
  await expect(all).toHaveJSProperty('indeterminate', true);
  await expect(freeze).toBeEnabled();
  await expect(unfreeze).toBeDisabled();
  await all.check();
  await expect(all).toBeChecked();
  await expect(page.locator('tbody input:checked')).toHaveCount(9);
  await expect(page.getByText(/本页已选 9 行/)).toBeVisible();
  await freeze.click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('确认冻结');
  await expect(dlg.getByRole('listitem')).toHaveCount(1);
  await expect(dlg).toContainText('3001 / 10000004');
  await page.keyboard.press('Escape');
  await expect(freeze).toBeFocused();
  await unfreeze.click();
  await expect(dlg).toContainText('确认解冻');
  await expect(dlg.getByRole('listitem')).toHaveCount(9);
  await expect(dlg).toContainText('S101 / 10000002');
  await expect(dlg).not.toContainText(/1000000[345]|10000012/);
  await dlg.getByRole('button', { name: '取消' }).click();
  await all.uncheck();
  await expect(freeze).toBeDisabled();
  await expect(unfreeze).toBeDisabled();
  await page.setViewportSize({ width: 530, height: 840 });
  await expect(all).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('本地模拟批量确认只提交对应方向，每个工厂只提交一次，逐条反馈失败', async (t) => {
  const page = await openList(t);
  const all = page.getByRole('checkbox', { name: '全选本页可操作产品' });
  const sku = page.getByLabel('产品编码', { exact: true });
  await sku.fill('10000002，10000002、10000004');
  await sku.press('Enter');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  for (const action of ['解冻', '冻结']) {
    await all.check();
    await page.getByRole('button', { name: '批量' + action }).click();
    const dialog = page.getByRole('dialog');
    await dialog
      .locator('button')
      .last()
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await expect(dialog).not.toBeVisible();
    await expect(
      page.getByText(action + '成功 1 条，失败 ' + (action === '冻结' ? 0 : 1) + ' 条。', {
        exact: true,
      }),
    ).toBeVisible();
    if (action === '解冻')
      await expect(page.getByRole('alert')).toContainText('S101 / 10000002 · 模拟工厂失败');
    await expect(all).not.toBeChecked();
  }
  expect(await page.evaluate(() => window.changes)).toEqual([
    ['unfreeze', '3001', '10000002'],
    ['unfreeze', 'S101', '10000002'],
    ['freeze', '3001', '10000004'],
  ]);
});

test('只重查未确认项，切换状态复用本轮结果，缺项不会让后续页消失', async (t) => {
  const page = await openList(t, 25);
  const retry = page.getByRole('button', { name: '重试 2 条未确认状态' });
  await expect(retry).toBeVisible();
  await page.evaluate(() => {
    window.restore = true;
  });
  await retry.click();
  await expect(page.getByText('共 4 条')).toBeVisible();
  await page.locator('select[name=status]').selectOption('frozen');
  const search = page.getByRole('button', { name: '查询', exact: true });
  await search.click();
  await expect(page.getByText('共 1 条')).toBeVisible();
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 5, 2]);
  await page.evaluate(() => {
    window.restore = false;
    window.missing = true;
  });
  await search.click();
  await expect(page.getByRole('button', { name: '重试 5 条未确认状态' })).toBeVisible();
  await expect(page.locator('.freeze-scroll tbody tr')).toContainText('10000024');
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});

test('切换基地后返回全部，保留已确认的数据并仅补查未读产品', async (t) => {
  const page = await openList(t, 32, true);
  await page.waitForFunction(() => typeof window.resume === 'function');
  const rows = page.locator('.freeze-scroll tbody tr');
  const search = page.getByRole('button', { name: '查询', exact: true });
  await page.locator('select[name=base]').selectOption('华东');
  await search.click();
  await expect(page.getByText('共 12 条')).toBeVisible();
  await expect(rows.first()).toContainText('10000021');
  await page.evaluate(() => {
    window.pauseReturn = true;
    window.resume();
  });
  await page.getByRole('button', { name: '重置' }).click();
  await page.waitForFunction(() => typeof window.finishReturn === 'function');
  await expect(page.getByText('已匹配 22 条')).toBeVisible();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(rows.first()).toContainText('10000021');
  await page.evaluate(() => window.finishReturn());
  await expect(page.getByText('共 32 条')).toBeVisible();
  await expect(rows.first()).toContainText('10000021');
  expect(await page.evaluate(() => window.reads)).toEqual([10, 10, 10, 2, 10]);
  expect(await page.evaluate(() => window.changes)).toEqual([]);
});
