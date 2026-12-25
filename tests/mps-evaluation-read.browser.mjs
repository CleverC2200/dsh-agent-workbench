import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const output = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import {createWorkflow} from './static/mps/source/workflow-view.js'; import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
      import {readRelations} from './static/mps/source/relations.js';
      import {useMpsEvaluation} from './static/mps/source/evaluation-storage.js';
      window.reads=[];
      const view={hasEvaluationStorage:()=>true,evaluationRequest:({version})=>new Promise((resolve,reject)=>window.reads.push({version,resolve,reject}))};
      function Snapshot({step,scope}){
        const state=useMpsEvaluation(React,view,draft,scope,step==='capacity',step==='constraints');
        return state.evaluation?.at??(state.loading?'loading':'idle');
      }
      window.step=(step,scope)=>root.render(React.createElement(Snapshot,{step,scope}));
      const Workflow=createWorkflow(React,()=>{},{});
      const root=createRoot(document.getElementById('root'));
      const draft={id:'test',name:'测试',month:'2026-12',pull:'monthly',productSource:'local-file',
        products:[{基地:'甲',产品编码:'A',产品名称:'A',大类:'点心',系列:'系列',物料组:'包点'}]};
      const scopeKey=JSON.stringify([draft.id,draft.month,1,draft.month]);
      window.completed=[];
      window.show=async(state='ready')=>{
        const config=JSON.parse(document.getElementById('agent-sql-config').textContent);
        const result=await readRelations(config,async(_request,{queryId})=>({rows:queryId.endsWith('.count')?[{total:0}]:[],returnedColumns:config.queries[queryId].columns,rejectedColumns:[],configVersion:'v1'}),draft.month);
        const relations={...result,scopeKey,...(state==='busy'?{busy:true}:state==='error'?{error:'刷新失败'}:state==='scope'?{scopeKey:'old'}:state==='config'?{configSignature:'old'}:state==='incomplete'?{sources:{}}:state==='unversioned'?{configVersion:undefined}:state==='version'?{configVersion:'old'}:{})};
        const input=state==='preparing'?{...draft,reportRead:{periods:{'2027-02':{status:'loading'}}}}:draft;
        root.render(React.createElement(Workflow,{step:'capacity',result:buildMpsWorkflow(input,relations,null),draft:input,scopeGeneration:1,relations,update(){},setEvaluation:value=>{window.completed.push(value);if(window.holdSave)return new Promise(resolve=>window.releaseSave=resolve)}}));
      };`,
  },
  plugins: [await mpsComputePlugin(process.env.MPS_MANAGE_SOURCE)],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
});

test('评估复用当前完整关系，刷新、范围或配置变化后重新读取', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const calls = [];
  let held = false,
    release = () => {};
  t.after(() => release());
  await page.exposeFunction('query', async ({ queryId }) => {
    calls.push(queryId);
    if (held && queryId === 'unit-weights.atomic')
      await new Promise((resolve) => {
        release = resolve;
      });
    return {
      rows:
        queryId === 'unit-weights.atomic'
          ? [
              {
                material_code: null,
                channel_name: null,
                ton_per_piece: null,
                page_scope_total: 0,
                page_row_present: null,
              },
            ]
          : queryId.endsWith('.count')
            ? [{ total: 0 }]
            : [],
      returnedColumns: config.queries[queryId].columns,
      rejectedColumns: [],
      configVersion: 'v1',
    };
  });
  await page.route('https://mps.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script id="agent-sql-config" type="application/json">${JSON.stringify(config)}</script><div id="root"></div>`,
    }),
  );
  await page.goto('https://mps.test/');
  await page.addScriptTag({ content: output.outputFiles[0].text });
  await page.evaluate(() => {
    window.addEventListener('message', (event) => {
      if (event.data?.type !== 'ready') return;
      const pair = new MessageChannel();
      const pending = new Map();
      window.cancelled = [];
      pair.port1.onmessage = async ({ data }) => {
        if (data.type === 'cancel') {
          window.cancelled.push(pending.get(data.id));
          return;
        }
        if (data.type !== 'request') return;
        pending.set(data.id, data.parameters.queryId);
        pair.port1.postMessage({
          type: 'response',
          id: data.id,
          result: await window.query(data.parameters),
        });
      };
      window.postMessage(
        { protocol: 'gea-html-v2', type: 'connect', context: { session: 'test', plugin: 'mps' } },
        '*',
        [pair.port2],
      );
    });
    window.postMessage({ protocol: 'gea-html-v2', type: 'ready' }, '*');
  });
  await page.evaluate(() => window.show('preparing'));
  await expect(page.getByRole('button', { name: '输入准备中…', exact: true })).toBeDisabled();
  assert.equal(calls.length, 0);
  for (const state of ['ready', 'busy', 'error', 'scope', 'config', 'incomplete', 'unversioned']) {
    await page.evaluate((state) => window.show(state), state);
    await expect(page.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
    const before = calls.length;
    const completed = await page.evaluate(() => window.completed.length);
    await page.getByRole('button', { name: '执行评估', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.completed.length)).toBe(completed + 1);
    const relations = calls
      .slice(before)
      .filter((id) => /^(products|sku_capacity|tunnels|transfers)\./.test(id));
    assert.equal(relations.length, state === 'ready' ? 0 : 12, state);
  }
  await page.evaluate(() => {
    window.holdSave = true;
  });
  await page.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(page.getByText('计算已完成，正在保存到本机', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '保存中…', exact: true })).toBeDisabled();
  await page.evaluate(() => {
    window.holdSave = false;
    window.releaseSave();
  });
  await expect(page.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
  const results = await page.evaluate(() => window.completed.map((item) => item.result));
  for (const result of results.slice(1)) assert.deepEqual(result, results[0]);
  await page.evaluate(() => window.show('version'));
  await page.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect(page.getByText('关系来源与件吨系数配置版本不一致，请重新读取')).toBeVisible();
  assert.equal(await page.evaluate(() => window.completed.length), results.length);
  await page.evaluate(() => window.show('ready'));
  await expect(page.getByRole('button', { name: '执行评估', exact: true })).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('gea-session-changed')));
  held = true;
  const before = calls.length;
  await page.getByRole('button', { name: '执行评估', exact: true }).click();
  await expect.poll(() => calls.slice(before).includes('unit-weights.atomic')).toBe(true);
  await page.evaluate(() => window.show('error'));
  await expect
    .poll(() =>
      page.evaluate(() => window.cancelled.filter((id) => id === 'unit-weights.atomic').length),
    )
    .toBe(1);
  release();
});

test('约束只准备本轮快照，产能页复用未完成的读取，切换范围和失败后重新读取', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: output.outputFiles[0].text });
  const root = page.locator('#root');
  const step = async (name, scope, count, status) => {
    await page.evaluate(
      ([name, scope]) => {
        window.step(name, scope);
      },
      [name, scope],
    );
    await expect(root).toHaveText(status);
    await expect.poll(() => page.evaluate(() => window.reads.length)).toBe(count);
  };
  await step('constraints', 1, 1, 'idle');
  await step('capacity', 1, 1, 'loading');
  await page.evaluate(() => window.reads[0].resolve({ at: 'first', result: { plan: {} } }));
  await expect(root).toHaveText('first');
  await step('constraints', 2, 2, 'idle');
  await page.evaluate(() => window.reads[1].resolve({ at: 'old', result: { plan: {} } }));
  await step('capacity', 3, 3, 'loading');
  await page.evaluate(() => window.reads[2].resolve({ at: 'third', result: { plan: {} } }));
  await expect(root).toHaveText('third');
  await step('constraints', 4, 4, 'idle');
  await page.evaluate(() => window.reads[3].reject(Error('failed')));
  await step('capacity', 4, 5, 'loading');
  await page.evaluate(() => window.reads[4].resolve(null));
  await expect(root).toHaveText('idle');
});
