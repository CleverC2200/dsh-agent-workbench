import test from 'node:test';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('产销派发草稿复用人员目录和截止日期，只有确认后才提交', async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {ApsTaskDraft,parseApsDraft} from './src/client/task-inbox.tsx';
 const draft=parseApsDraft({scope:'测试基地',metrics:['库存量','订单满足率'],period:'月度视角',cutoff:'2026.12.14'});
 window.calls=[];
 const request=async(op,data)=>{window.calls.push([op,data]);if(op==='assignees')return {people:[{realname:'测试人员',username:'test-owner'}],hasMore:false};return {id:'test-task'}};
 const root=createRoot(document.getElementById('root'));
 root.render(<ApsTaskDraft draft={draft} request={request} onClose={()=>root.unmount()}/>);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    loader: { '.css': 'text' },
    bundle: true,
    write: false,
    platform: 'browser',
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 720, height: 690 } });
    page.setDefaultTimeout(5000);
    await page.route('https://verify.test/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
    );
    await page.goto('https://verify.test/');
    await page.addScriptTag({ content: outputFiles[0].text });
    const dialog = page.getByRole('dialog', { name: /派发任务/ });
    await expect(dialog).toBeVisible();
    const title = dialog.locator('[name="title"]');
    await expect(title).toHaveValue('测试基地 · 库存量');
    await title.fill('核对当日数据');
    await dialog.getByRole('button', { name: '订单满足率' }).click();
    await expect(title).toHaveValue('核对当日数据');
    await dialog.getByPlaceholder('输入姓名或 GEA 账号').fill('测试');
    await dialog.getByRole('button', { name: /测试人员/ }).click();
    await dialog.locator('.task-date-trigger').click();
    await dialog.locator('button[aria-label^="20"]:enabled').first().click();
    expect(await page.evaluate(() => window.calls)).toEqual([['assignees', { q: '测试' }]]);
    await dialog.getByRole('button', { name: '确认派发' }).click();
    await expect(page.getByRole('status')).toContainText('派发成功');
    expect(await page.evaluate(() => window.calls[1])).toEqual([
      'dispatch',
      expect.objectContaining({
        title: '核对当日数据',
        owner_username: 'test-owner',
        due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    ]);
  } finally {
    await browser.close();
  }
});
