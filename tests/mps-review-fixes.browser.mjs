import test from 'node:test';
import assert from 'node:assert/strict';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('约束月份保留合法修改与清空保存，无效编辑不会保存旧值', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {createConstraintPanel} from './static/mps/source/constraint-view.js';
      import {createStepViewState} from './static/mps/source/step-view-state.js';
      const h=React.createElement;const root=createRoot(document.getElementById('root'));
      const view=createStepViewState();
      const Panel=createConstraintPanel(React,{Dialog:({title,children,footer})=>h('section',{'role':'dialog','aria-label':title},children,footer)});
      const table=(name,columns,rows)=>h('div',null,...rows.flat());
      const card=(title,body,actions)=>h('section',null,body,actions);
      function App(){const[draft,setDraft]=React.useState({id:'test',month:'2026-12',products:[],constraints:{rules:{local:[]}}});
        window.saved=draft;return h(Panel,{view,draft,result:{rows:[],months:['2026-12']},update:patch=>setDraft(d=>({...d,...patch})),bases:[],table,card});}
      root.render(h(App));`,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.getByRole('button', { name: '新增约束', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const from = dialog.getByLabel('生效月份', { exact: true });
  await dialog.getByLabel('约束内容', { exact: true }).fill('测试约束');
  await from.fill('2027-01');
  await from.blur();
  await expect(from).toHaveValue('2027-01');
  await from.fill('');
  await from.blur();
  await expect(from).toHaveValue('');
  await dialog.getByRole('button', { name: '保存约束', exact: true }).click();
  assert.equal(await page.evaluate(() => window.saved.constraints.rules.local[0].from), '');
  await page.getByRole('button', { name: '编辑约束1', exact: true }).click();
  await expect(from).toHaveValue('');
  await from.fill('2027-03');
  await from.blur();
  await dialog.getByRole('button', { name: '保存约束', exact: true }).click();
  await page.getByRole('button', { name: '编辑约束1', exact: true }).click();
  await expect(from).toHaveValue('2027-03');
  await from.fill('2027-99');
  await from.blur();
  await expect(from).toHaveValue('2027-99');
  await expect(from).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('button', { name: '保存约束', exact: true })).toBeDisabled();
  assert.equal(await page.evaluate(() => window.saved.constraints.rules.local[0].from), '2027-03');
});

test('所有来源核对完成时收起进度且不显示待处理标题', async (t) => {
  const bundle = await build({
    plugins: [await mpsComputePlugin()],
    stdin: {
      resolveDir: process.cwd(),
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import {createLoadingProgress} from './static/mps/source/loading-progress.js';
        const Progress=createLoadingProgress(React);
        const root = createRoot(document.getElementById('root'));
window.showPartial = () => root.render(React.createElement(Progress,{connected:true,draft:{month:'2026-12'},shipment:{rows:[{base:'甲',code:'A',missingFields:['shipped']}]},primary:[{name:'发货快照',pending:false,status:'部分可用',retry:()=>{},actionLabel:'重试'}]}));
root.render(React.createElement(Progress,{connected:true,primary:[{name:'产品清单',pending:false,status:'已读取'},{name:'发货快照',pending:false,status:'已读取'}]}));`,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const progress = page.getByRole('region', { name: '数据加载进度' });
  await expect(progress.getByText('数据核对完成', { exact: true })).toBeVisible();
  await expect(progress.getByRole('status')).toHaveText('数据已核对');
  await expect(progress.getByRole('progressbar')).toHaveCount(0);
  await expect(progress.getByText('数据来源待处理', { exact: true })).toHaveCount(0);
  await expect(progress.getByRole('listitem')).toHaveCount(0);
  await page.evaluate(() => window.showPartial());
  const name = '发货快照缺失明细与影响';
  await progress.getByRole('button', { name }).click();
  const details = page.getByRole('region', { name });
  await expect(details).toContainText('甲 · A · 本月已发货');
  await expect(details).toContainText('可定位 1 条问题记录');
  await expect(details).toContainText('步骤②发货预估');
  await page.keyboard.press('Escape');
  await expect(details).not.toBeVisible();
});
