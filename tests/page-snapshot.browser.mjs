import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { createPageBridge } from '../src/page-bridge/host.ts';
import { CAPTURE_REQUEST } from '../src/page-interaction/page-bridge/protocol.ts';
import { capturedSnapshot } from '../src/page-interaction/snapshot.ts';

async function bundle(contents) {
  const result = await build({
    stdin: { contents, resolveDir: process.cwd() },
    write: false,
    bundle: true,
    format: 'iife',
    platform: 'browser',
  });
  return result.outputFiles[0].text;
}

test('sandboxed business frame captures changed pagination without refreshing or exposing hidden fields', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bridge = createPageBridge();
  const session = 'session-33333333-3333-4333-8333-333333333333';
  await page.exposeFunction('pull', (payload) => ({
    events: bridge.pull(session, payload.toolMessages),
  }));
  const picker = await bundle(`
 import {mountPicker,describeElement} from './src/page-interaction/picker.ts';
 mountPicker();
 window.quote=()=>describeElement(document.querySelector('table'),'测试');
 `);
  const host = await bundle(`
 import {connectHtmlFrame} from './src/html-bridge.ts';
 import {installPageInteraction} from './src/page-interaction/client.ts';
 const ctx={get:()=>undefined,provide(){},effect:f=>f(),inject:(names,fn)=>{if(!names.includes('slots'))fn({...ctx,inputTriggers:{registerSource:()=>()=>{}},conversation:{input:{for:()=>{throw Error('unused');}}}});}};
 const frame=document.querySelector('iframe');
 const id='${session}';
 const binding={ctx:{},sessionId:id};
 const reference={sessionId:id,ready:Promise.resolve(binding),binding,release(){}};
 const api=installPageInteraction(ctx);
 api.mountTrigger(document.getElementById('trigger'),id);
 const owner='owner-1';
 const connection={page:{pluginId:'fixture'},sessionId:id,owner};
 const execution={call:(_,method,args)=>method==='events'?[]:window.pull(args)};
 const off=connectHtmlFrame(frame,connection,execution,()=>({}),new AbortController().signal,e=>{throw e});
 const unbind=api.bindFrame({frame,mode:'business',owner,surface:'fixture',reference,page:'基地库存',inputActions:{}});
 window.shutdown=()=>{unbind();off()};
 `);
  await page.route('https://test.invalid/**', (route) =>
    route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: '<div id="trigger"></div><iframe sandbox="allow-scripts"></iframe>',
    }),
  );
  await page.route('**/api/page-interaction/binding', (route) =>
    route.fulfill({ json: { generation: 'fixture' } }),
  );
  await page.goto('https://test.invalid/');
  const frame = page.frames()[1];
  await frame.setContent(
    '<section aria-label="当前页" data-page-reference-scope="华东"><button role="tab" aria-selected="true">冻结产品</button><input type="password" value="hidden-secret"><span data-gea-ignore>ignored</span><table><thead><tr><th>编号</th><th>品名</th><th>库存</th></tr></thead><tbody></tbody></table><nav data-plan-pagination data-current-page="1" data-total-count="428">分页</nav></section>',
  );
  const render = (n) =>
    frame.evaluate((n) => {
      document.querySelector('nav').dataset.pageSize = String(n);
      document.querySelector('tbody').innerHTML = Array.from(
        { length: n },
        (_, i) =>
          '<tr><th scope="row">' +
          (i + 1) +
          '</th><td>' +
          '长品名'.repeat(60) +
          '</td><td>' +
          (i === 27 ? '' : i) +
          '</td></tr>',
      ).join('');
    }, n);
  await render(10);
  await frame.addScriptTag({ content: picker });
  await page.addScriptTag({ content: host });
  await expect(page.getByRole('button', { name: '选择内容', exact: true })).toBeEnabled();
  const snapshot = async () => {
    const key = bridge.enqueue(session, { toolCallName: CAPTURE_REQUEST, args: {} });
    const reply = await bridge.wait(session, key, 7000, 20);
    assert.ok(reply);
    assert.equal(reply.error, undefined);
    return capturedSnapshot(reply.content, '基地库存', 'owner-1');
  };
  const ten = await snapshot();
  assert.equal(ten.tables[0].rows.length, 10);
  await render(50);
  const fifty = await snapshot();
  assert.notEqual(fifty.revision, ten.revision);
  assert.deepEqual(fifty.scope, ['华东', '冻结产品']);
  assert.equal(fifty.pagination[0].pageSize, '50');
  assert.equal(fifty.pagination[0].total, '428');
  assert.equal(fifty.tables[0].rows.length, 50);
  assert.equal(fifty.tables[0].rows[27][2], '');
  assert.equal(fifty.tables[0].rows[49][2], '49');
  assert.doesNotMatch(JSON.stringify(fifty), /hidden-secret|ignored/);
  const quote = await frame.evaluate(() => window.quote());
  assert.equal(quote.truncated, false);
  assert.ok(quote.text.length > 6000);
  assert.equal(quote.table.rows.length, 50);
  assert.deepEqual(quote.table.rows, fifty.tables[0].rows);
  await frame.locator('table').evaluate((table) => table.setAttribute('aria-busy', 'true'));
  await assert.rejects(snapshot, /PAGE_CAPTURE_NOT_READY/);
  await page.evaluate(() => window.shutdown());
  assert.deepEqual(errors, []);
});

test('an expanded SKU table owns its header and detail rows without duplicating them in the parent', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(
    '<table><thead><tr><th>基地</th><th>库存</th></tr></thead><tbody><tr><td>华东</td><td>100</td></tr><tr><td colspan="2"><section><table id="detail"><thead><tr><th><button>SKU</button></th></tr></thead><tbody><tr><td>001</td></tr></tbody></table></section></td></tr></tbody></table>',
  );
  await page.addScriptTag({
    content: await bundle(`
 import {selectionTarget,describeElement} from './src/page-interaction/picker.ts';
 import {capturePage} from './src/page-interaction/capture.ts';
 window.inspect=()=>({tables:capturePage(document.body).tables,selected:['#detail button','#detail td'].map(selector=>describeElement(selectionTarget(document.querySelector(selector)),'基地库存'))});
 `),
  });
  const { tables, selected } = await page.evaluate(() => window.inspect());
  assert.equal(selected[0].kind, 'table');
  assert.deepEqual(selected[0].table.rows, [['001']]);
  assert.equal(selected[1].kind, 'row');
  assert.deepEqual(
    tables.map((t) => t.rows),
    [[['华东', '100']], [['001']]],
  );
});
