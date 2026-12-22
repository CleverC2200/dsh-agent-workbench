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
    await expect(dialog.getByText(/由你验收/)).toBeVisible();
    await expect(dialog.getByText('逐级办理与验收')).toHaveCount(0);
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
        issuer_review: true,
        due_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    ]);
  } finally {
    await browser.close();
  }
});

test('办理人只能提交，派发人可验收或退回，历史普通任务明确提示直接办结', async (t) => {
  const { outputFiles } = await build({
    stdin: {
      contents: `import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {TaskInbox} from './src/client/task-inbox.tsx';
   const task={id:'a',task_name:'缺货核查',due_date:'2026-12-31',native:true,owner:'办理人员',dispatcher:'派发人员',instruction:'核查',version:1,issuer_review:true,status:'待办理',actions:['start','progress','submit'],timeline:[]};
   window.calls=[];
   const request=async(op,data)=>{
     if(op==='list')return {rows:[task],native:true,total_rows:1,total_pages:1,page:1};
     if(op==='action'){
       window.calls.push(data);
       Object.assign(task,{actions:['start','progress','accept','return'],status:'待验收',version:2,timeline:[{action:'提交验收',note:data.note,actor:'办理人员',created_at:'2026-12-22',evidence:''}]});
     }
     if(window.legacy)Object.assign(task,{actions:['start','progress','complete'],issuer_review:false,direct_task:true});
     return {...task}
   };
   createRoot(document.getElementById('root')).render(<TaskInbox request={request}/>);`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    loader: { '.css': 'text' },
    bundle: true,
    platform: 'browser',
    write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: outputFiles[0].text });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.gea-task-detail-button').click();
  await expect(button('办结任务')).toHaveCount(0);
  await button('提交验收').click();
  await expect(page.getByRole('alert')).toContainText('请填写实际处置结果');
  await page.locator('.gea-task-handling textarea').fill('库存已复核');
  await button('提交验收').click();
  await expect(button('验收通过')).toBeVisible();
  await expect(page.locator('.gea-task-submission')).toContainText('库存已复核');
  await page.locator('.gea-task-operation button').first().click();
  await expect(page.getByRole('option', { name: '退回处理' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button('验收通过').click();
  await expect(page.getByText('确认通过验收？')).toBeVisible();
  expect(await page.evaluate(() => window.calls.map((c) => c.action))).toEqual(['submit']);
  await page.evaluate(() => {
    window.legacy = true;
  });
  await button('确认操作').click();
  await expect(page.getByText(/未设置验收/)).toBeVisible();
  expect(await page.evaluate(() => window.calls.map((c) => c.action))).toEqual([
    'submit',
    'accept',
  ]);
});
