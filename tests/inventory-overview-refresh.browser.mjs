import test from 'node:test';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('the completed inventory stays visible during a same-scope refresh and clears after a denial', async (t) => {
  const output = await build({
    stdin: {
      contents: `import React,{useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {useConfiguredOverview} from './business/shared/use-configured-overview.ts';
      const config={agentId:'inventory-qll'};
      function App() {
        const [revision,refresh]=useState(0);
        const [date,changeDate]=useState('2026-12-07');
        const value=useConfiguredOverview(config,date,'',revision);
        return <div><button onClick={()=>refresh(revision+1)}>刷新</button>
          <button onClick={()=>changeDate('2026-12-06')}>换日期</button>
          <p>{value.parts.health?.summary?.total_qty ?? '无库存'}</p>
          <p>{value.errors.join('，')}</p></div>;
      }
      createRoot(document.getElementById('app')).render(<App/>);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    plugins: [
      {
        name: 'inventory-overview-fixture',
        setup(api) {
          api.onLoad({ filter: /[/\\]configured-overview\.ts$/ }, () => ({
            contents: `export async function readConfiguredOverview(_,date,customer,{onProgress}) {
             const result = await window.inventoryFixture(date);
             onProgress(result);
             return result;
           }`,
            loader: 'ts',
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.setContent('<div id="app"></div>');
  await page.evaluate(() => {
    window.inventoryCalls = [];
    window.inventoryFixture = (date) =>
      new Promise((resolve) => window.inventoryCalls.push({ date, resolve }));
  });
  await page.addScriptTag({ content: output.outputFiles[0].text });
  const count = () => page.evaluate(() => window.inventoryCalls.length);
  const release = (result) =>
    page.evaluate((value) => window.inventoryCalls.at(-1).resolve(value), result);
  const stock = (quantity, date) => ({
    health: { summary: { total_qty: quantity }, snapshotDate: date },
  });
  const refresh = page.getByRole('button', { name: '刷新' });
  await expect.poll(count).toBe(1);
  await release(stock(1083, '2026-12-06'));
  await expect(page.getByText('1083')).toBeVisible();

  await refresh.click();
  await expect.poll(count).toBe(2);
  await expect(page.getByText('1083')).toBeVisible();
  await release({ health: { error: '查询超时', errorCode: 'QUERY_TIMEOUT' } });
  await expect(page.getByText(/继续显示上一次/)).toBeVisible();
  await expect(page.getByText('1083')).toBeVisible();

  await refresh.click();
  await expect.poll(count).toBe(3);
  await release(stock(1649, '2026-12-07'));
  await expect(page.getByText('1649')).toBeVisible();
  await expect(page.getByText('1083')).toHaveCount(0);

  await refresh.click();
  await expect.poll(count).toBe(4);
  await release({ health: { error: '当前账号暂无数据权限', errorCode: 'DATA_PERMISSION_DENIED' } });
  await expect(page.getByText('无库存')).toBeVisible();
  await expect(page.getByText('1649')).toHaveCount(0);

  await refresh.click();
  await expect.poll(count).toBe(5);
  await release(stock(1649, '2026-12-07'));
  await expect(page.getByText('1649')).toBeVisible();
  await page.getByRole('button', { name: '换日期' }).click();
  await expect.poll(count).toBe(6);
  await expect(page.getByText('无库存')).toBeVisible();
  await release(stock(1083, '2026-12-06'));
  await expect(page.getByText('1083')).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('gea-identity-changed')));
  await expect.poll(count).toBe(7);
  await expect(page.getByText('无库存')).toBeVisible();
  expect(pageErrors).toEqual([]);
});
