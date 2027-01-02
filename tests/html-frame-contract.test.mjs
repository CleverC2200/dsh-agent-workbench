import test from 'node:test';
import assert from 'node:assert/strict';
import { glob } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { build } from 'esbuild';
import { readFile } from './helpers/prepared-assets.mjs';
import { chromium, expect } from '@playwright/test';

const { outputFiles } = await build({
  alias: {
    '@deepseek-ai/dsh-client-ui-primitives':
      '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
    '@deepseek-ai/dsh-client-ui-primitives/client':
      '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
  },
  nodePaths: (process.env.WORKBENCH_BROWSER_NODE_PATH ?? '').split(delimiter).filter(Boolean),
  stdin: {
    contents: `
import React,{useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {mountFramePresentation} from './src/frame-presenter.tsx';
import {WorkbenchController} from './src/workbench.ts';
const effects=[],themeListeners=new Set(),sessionListeners=new Set(),locale={active:'zh'};
let Document,Conversation,mainSession=window.defaultAgent?undefined:'session-1';
let snapshot={active:{colorScheme:'light',tokens:{}},fontSizes:{text:14}};
const identitySnapshot={state:'confirmed',scope:'principal-a',subject:'fixture-user-a',status:{authenticated:true}};
window.calls=[];window.opens=[];window.releases=[];window.prompts=[];window.gates={};
const gate=id=>window.gates[id]??=Promise.withResolvers();
window.finishOpen=id=>gate(id).resolve();
window.failOpen=id=>{gate(id).resolve({error:'无权访问此页面'});delete window.gates[id];};
window.fetch=async(url,options)=>{
  if(url!=='/api/agent-workbench/page')throw Error('unexpected fetch '+url);
  const input=JSON.parse(options.body);window.calls.push(input);
  if(input.operation==='open-view')return Response.json({owner:'read-owner-'+window.calls.length});
  if(input.operation==='read-view')return Response.json(input.method==='access'?{principalId:'user'}:{rows:[{amount:42}]});
  if(input.operation==='open'){
    window.opens.push(input.sessionId);const denial=await gate(input.sessionId).promise;
    if(denial)return Response.json(denial,{status:denial.status??403});
    return Response.json({owner:'owner-'+input.sessionId,binding:{surface:'gea-html-inventory-fixture',tool:'gea_plugin_page_apply'}});
  }
  if(input.operation==='events'&&window.failEvents)return Response.json({error:'页面连接已断开'},{status:503});
  return Response.json(input.operation==='events'?(window.nextEvents?.splice(0)??[]):input.operation==='catalog'?{events:window.nextCatalogEvents?.splice(0)??[]}:{});
};
const ctx={
  get:()=>undefined,provide(){},
  locale:{subscribe:()=>()=>{},getSnapshot:()=>locale},
  theme:{getTheme:()=>snapshot},on:(event,listener)=>{if(event==='theme/change'){themeListeners.add(listener);return()=>themeListeners.delete(listener);}return()=>{};},
  effect:fn=>{const off=fn();if(typeof off==='function')effects.push(off);},
  slots:{registerFactory:(_meta,component)=>{Document=component;return()=>{};},register:(_meta,component)=>{Conversation=component;return()=>{};},inject:(_name,fn)=>fn()},
  remote:{session:{prompt:async input=>{window.prompts.push(input);return{ok:true};}}},
  businessAccount:{getSnapshot:()=>identitySnapshot,subscribe:()=>()=>{}},
  workspaces:{list:{subscribe:listener=>{sessionListeners.add(listener);return()=>sessionListeners.delete(listener)},getSnapshot:()=>({phase:'ready',items:[{workspaceId:'test',path:'/test',sessionIds:mainSession?[mainSession]:[]}],archivedSessionIds:[]})}},
  sessions:{list:{getSnapshot:()=>({phase:'ready',ids:mainSession?[mainSession]:[],byId:mainSession?{[mainSession]:{cwd:'/test'}}:{}})},retain:(id,{signal})=>({sessionId:id,ready:Promise.resolve(),release:()=>window.releases.push(id)}),retainInfo:()=>({getSnapshot:()=>({retainedBy:{mainView:true}})})},
  inject:(names,fn)=>{if(names.includes('businessAccount'))fn(ctx);},
};
const workbench=new WorkbenchController({panel:()=>{},document:()=>{},workspaceForSession:id=>ctx.workspaces.list.getSnapshot().items.find(w=>w.sessionIds.includes(id))?.workspaceId});
const page={independentView:window.testIndependentView,id:window.testFramePageId??'inventory-fixture',kind:window.testFramePageId==='gea-proof'?'native':'html',src:'/html',label:'Fixture',pluginId:'inventory-fixture',resourceId:window.defaultAgent??'original'};
workbench.registerFrame(page);void workbench.open(page.id);
window.bind=id=>{mainSession=id;workbench.associateSession(page.id,{sessionId:id,preset:page.resourceId,ownerScope:'principal-a',subject:'fixture-user-a'});for(const notify of sessionListeners)notify();};
window.suspend=()=>workbench.forgetSession(page.id);
window.publishTheme=next=>{snapshot=next;for(const listener of themeListeners)listener();};
window.themeListenerCount=()=>themeListeners.size;
window.diagnostics=[];
window.rejectPreset=id=>gate(id).resolve({error:'PAGE_AGENT_PRESET_NOT_ALLOWED',status:400});
window.createdAgents=[];
const resources={
 fetch:async(url,init)=>Response.json(url.endsWith('/config')?{cwd:'/test'}:
   url.endsWith('/select')?{preset:JSON.parse(init.body).id}:[{id:page.resourceId,kind:'prompt',installed:true,enabled:true}]),
 workspace:async path=>({workspaceId:'test',path}),
 create:async({agentPreset})=>{window.createdAgents.push(agentPreset);return 'restored'},
 open:async(id,skill,signal,before)=>{signal.throwIfAborted();await before({sessionId:id,preset:page.resourceId,cwd:'/test'});mainSession=id;for(const notify of sessionListeners)notify()},
};
mountFramePresentation(ctx,()=>window.defaultAgent&&mainSession?resources:undefined,key=>window.testFrameTranslations?.[key]??key,workbench,(_,record)=>window.diagnostics.push(record));
const root=createRoot(document.getElementById('app'));
const inputActions={setDraft:text=>{document.querySelector('[aria-label="public draft fixture"]').value=text;window.calls.push({draft:text});},captureInsertion:()=>({start:0,end:0,draftRev:0}),insertText:()=>true,persistDraft:()=>{}};
function Main(){
 const sessionId=useSyncExternalStore(listener=>{sessionListeners.add(listener);return()=>sessionListeners.delete(listener);},()=>mainSession);
 const state=useSyncExternalStore(workbench.subscribe,workbench.getSnapshot);
 return <Document page={page} active={true} useSessions={select=>select({byId:{}})} sessionId={sessionId} inputActions={inputActions} useProjection={()=>page.resourceId} useSession={select=>select({openState:'open'})} renderSlot={()=> <>{['gea-proof','reporting-fixture'].includes(page.id)&&<Conversation page={page.id} renderFactorySlot={(_name,_options,extension)=>{const Views=extension.slots.views;return <Views inputActions={inputActions} useSession={select=>select({blank:false,running:false,promptAttempted:false})} renderSlot={()=> <article>历史消息</article>}/>;}}/>}<textarea aria-label="public draft fixture" defaultValue=""/></>}/>;
}
window.unmount=()=>{root.unmount();effects.reverse().forEach(off=>off());};
root.render(<Main/>);if(!window.testIndependentView)window.bind('session-1');
`,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  loader: { '.png': 'dataurl', '.css': 'text', '.module.css': 'text' },
});

const html = `<input id="filter"><div style="height:2000px">Original table</div><script>
window.connects=[];window.messages=[];window.timeline=[];window.ports=[];window.readyCount=0;
function ready(){readyCount++;parent.postMessage({protocol:'gea-html-v2',type:'ready'},'*');}
addEventListener('message',event=>{
 if(event.source!==parent)return;
 if(event.data?.type==='request-ready'){ready();return;}
 if(event.data?.type!=='connect')return;
 timeline.push({type:'connect',context:event.data.context});connects.push(event.data.context);window.context=event.data.context;window.port=event.ports[0];ports.push(port);
 port.onmessage=event=>{messages.push(event.data);timeline.push(event.data);if(event.data.type==='context')window.context=event.data.context;};port.start();
 if(window.autoSubscribeTheme)port.postMessage({type:'theme:subscribe',session:context.session});
 port.postMessage({type:'register',session:context.session,name:'filter',description:'Filter rows'});
});ready();
window.request=(id,method,parameters={},session=context.session)=>port.postMessage({type:'request',id,method,parameters,session});
</script>`;

async function fixture(
  t,
  pageId = 'inventory-fixture',
  frameHtml,
  translations,
  independentView = false,
  defaultAgent,
) {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.GEA_TEST_CHROMIUM,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  let loads = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http://127.0.0.1:19481/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/html') loads++;
    return route.fulfill({
      contentType: 'text/html',
      body:
        path === '/html'
          ? (frameHtml ??
            `<script>window.autoSubscribeTheme=${pageId === 'plan-category-production'}</script>${html}`)
          : '<div id="app"></div>',
    });
  });
  await page.goto('http://127.0.0.1:19481/');
  await page.evaluate((id) => {
    window.testFramePageId = id;
  }, pageId);
  await page.evaluate((value) => {
    window.testFrameTranslations = value;
  }, translations);
  await page.evaluate((value) => (window.testIndependentView = value), independentView);
  await page.evaluate((value) => (window.defaultAgent = value), defaultAgent);
  await page.addScriptTag({ content: outputFiles[0].text });
  if (independentView)
    await expect
      .poll(() => page.evaluate(() => calls.some((c) => c.operation === 'open-view')))
      .toBe(true);
  else await expect.poll(() => page.evaluate(() => opens)).toEqual(['session-1']);
  const child = page.frames().find((frame) => frame !== page.mainFrame());
  if (!frameHtml) await child.waitForFunction(() => readyCount > 0);
  return { page, child, errors, loads: () => loads };
}

async function disconnect(page) {
  await page.evaluate(() => {
    window.failEvents = true;
  });
  await expect(page.getByRole('alert').filter({ hasText: '页面连接已断开' })).toBeVisible();
  await page.evaluate(() => {
    window.failEvents = false;
  });
}

test('MPS reconnect success stays on one line outside the crowded toolbar and dismisses automatically', async (t) => {
  const { page, errors } = await fixture(t, 'plan-category-production', undefined, {
    pageReconnect: '重新连接页面能力',
    pageReconnected: '页面已重新连接',
  });
  await page.addStyleTag({ content: await readFile('src/company/shell.css', 'utf8') });
  await page.addStyleTag({ content: '.gea-page-toolbar-seat { width: 420px; }' });
  await page.evaluate(() => window.finishOpen('session-1'));
  const retry = page.getByRole('button', { name: '重新连接页面能力', exact: true });
  await expect(retry).toHaveCount(0);
  await disconnect(page);
  await retry.click();
  const notice = page.getByRole('status');
  await expect(notice).toHaveText('页面已重新连接');
  const geometry = await notice.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const toolbar = element.closest('.gea-conversation-toolbar').getBoundingClientRect();
    return { height: bounds.height, top: bounds.top, bottom: toolbar.bottom };
  });
  assert.ok(geometry.height <= 30, `success notice wraps to ${geometry.height}px`);
  assert.ok(geometry.top >= geometry.bottom, 'success notice must not squeeze toolbar actions');
  await expect(notice).toBeHidden({ timeout: 5000 });
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('MPS reconnect replaces the owned frame, releases the old connection and preserves the Conversation draft', async (t) => {
  const { page, errors, loads } = await fixture(t, 'plan-category-production');
  await page.evaluate(() => window.finishOpen('session-1'));
  const retry = page.getByRole('button', { name: 'pageReconnect', exact: true });
  await expect(retry).toHaveCount(0);
  await page.getByLabel('public draft fixture').fill('重连保留的会话草稿');
  await disconnect(page);
  const before = loads();
  await retry.click();
  await expect(page.getByRole('status')).toContainText('pageReconnected');
  await expect.poll(() => loads()).toBe(before + 1);
  await expect.poll(() => page.evaluate(() => opens.length)).toBe(2);
  await expect
    .poll(() => page.evaluate(() => calls.filter((call) => call.operation === 'close').length))
    .toBe(1);
  await expect(page.getByLabel('public draft fixture')).toHaveValue('重连保留的会话草稿');
  assert.deepEqual(errors, []);
});

test('the MPS refresh action reaches the Host without replacing the page connection', async (t) => {
  const author = await build({
    stdin: {
      contents:
        "import { registerMpsRefresh } from './static/mps/source/context.js'; registerMpsRefresh(() => { document.body.dataset.refreshed = 'yes'; });",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
  });
  const { page, errors, loads } = await fixture(
    t,
    'plan-category-production',
    `<div id="mps-context-status"></div><script>${author.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`,
  );
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect
    .poll(() =>
      page.evaluate(() =>
        calls.some((call) => call.operation === 'register' && call.parameters?.name === 'refresh'),
      ),
    )
    .toBe(true);
  const before = loads();
  await page.getByLabel('public draft fixture').fill('刷新时保留的会话草稿');
  await page.evaluate(() => {
    window.nextCatalogEvents = [
      { type: 'TOOL_CALL_START', toolCallId: 'mps-refresh', toolCallName: 'gea_plugin_page_apply' },
      {
        type: 'TOOL_CALL_ARGS',
        toolCallId: 'mps-refresh',
        delta: JSON.stringify({
          kind: 'invoke',
          target: 'control:refresh',
          reason: '刷新当前步骤',
        }),
      },
      { type: 'TOOL_CALL_END', toolCallId: 'mps-refresh' },
    ];
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          calls
            .flatMap((call) => call.parameters?.toolMessages ?? [])
            .find((message) => message.toolCallId === 'mps-refresh')?.content,
      ),
    )
    .toBe(JSON.stringify({ toolCallId: 'mps-refresh', applied: true }));
  await expect(page.frameLocator('iframe').locator('body')).toHaveAttribute(
    'data-refreshed',
    'yes',
  );
  assert.equal(loads(), before);
  assert.deepEqual(await page.evaluate(() => opens), ['session-1']);
  assert.equal(await page.evaluate(() => calls.some((call) => call.operation === 'close')), false);
  await expect(page.getByLabel('public draft fixture')).toHaveValue('刷新时保留的会话草稿');
  assert.deepEqual(errors, []);
});

test('MPS reconnect exposes an opening denial and retries through the same owned Session', async (t) => {
  const { page, errors } = await fixture(t, 'plan-category-production');
  await page.evaluate(() => window.failOpen('session-1'));
  await expect(page.getByText('无权访问此页面', { exact: true })).toBeVisible();
  const retry = page.getByRole('button', { name: 'pageReconnect', exact: true });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(retry).toBeDisabled();
  await expect.poll(() => page.evaluate(() => opens)).toEqual(['session-1', 'session-1']);
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect(page.getByRole('status')).toContainText('pageReconnected');
  await expect(page.getByText('无权访问此页面', { exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('MPS reconnect reopens the owned Session after a lost channel', async (t) => {
  const { page, errors } = await fixture(t, 'plan-category-production');
  await page.evaluate(() => window.finishOpen('session-1'));
  const retry = page.getByRole('button', { name: 'pageReconnect', exact: true });
  await expect(retry).toHaveCount(0);
  await disconnect(page);
  await retry.click();
  await expect(page.getByRole('status')).toContainText('pageReconnected');
  await expect.poll(() => page.evaluate(() => opens.length)).toBe(2);
  assert.deepEqual(errors, []);
});

test('MPS reconnect restores the actual product input and the unsent Conversation draft', async (t) => {
  const { page, errors } = await fixture(
    t,
    'plan-category-production',
    await readFile('lib/static/mps/index.html', 'utf8'),
  );
  await page.evaluate(() => window.finishOpen('session-1'));
  const retry = page.getByRole('button', { name: 'pageReconnect', exact: true });
  await expect(retry).toHaveCount(0);
  const frame = page.frameLocator('iframe');
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: 'reconnect-products.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n,00123,重连保留产品,汤圆,系列,组,,',
    ),
  });
  const products = frame.getByRole('region', { name: '产品明细', exact: true });
  await expect(products.locator('tbody tr')).toHaveCount(1);
  await page.getByLabel('public draft fixture').fill('实际MPS重连前未发送的草稿');
  await disconnect(page);
  await retry.click();
  await expect(page.getByRole('status')).toContainText('pageReconnected');
  await expect(products.locator('tbody tr')).toHaveCount(1);
  await expect(products).toContainText('00123');
  await expect(products).toContainText('重连保留产品');
  await expect(page.getByLabel('public draft fixture')).toHaveValue('实际MPS重连前未发送的草稿');
  assert.deepEqual(errors, []);
});

test('ready before the current opening finishes connects once to the latest Session', async (t) => {
  const { page, child, errors } = await fixture(t);
  await page.evaluate(() => window.bind('session-2'));
  await child.evaluate(() => {
    for (let i = 0; i < 3; i++) parent.postMessage({ protocol: 'gea-html-v2', type: 'ready' }, '*');
  });
  assert.deepEqual(await child.evaluate(() => connects), []);
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect.poll(() => page.evaluate(() => opens)).toEqual(['session-1', 'session-2']);
  await page.evaluate(() => window.finishOpen('session-2'));
  await expect
    .poll(() => child.evaluate(() => connects))
    .toEqual([{ plugin: 'inventory-fixture', session: 'session-2' }]);
  assert.deepEqual(errors, []);
});

test('two superseded openings and repeated ready connect only the latest Session', async (t) => {
  const { page, child, errors } = await fixture(t);
  await page.evaluate(() => window.bind('session-2'));
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect.poll(() => page.evaluate(() => opens)).toEqual(['session-1', 'session-2']);
  await page.evaluate(() => window.bind('session-3'));
  await child.evaluate(() => {
    for (let i = 0; i < 3; i++) parent.postMessage({ protocol: 'gea-html-v2', type: 'ready' }, '*');
  });
  assert.deepEqual(await child.evaluate(() => connects), []);
  await page.evaluate(() => window.finishOpen('session-2'));
  await expect
    .poll(() => page.evaluate(() => opens))
    .toEqual(['session-1', 'session-2', 'session-3']);
  await page.evaluate(() => window.finishOpen('session-3'));
  await expect
    .poll(() => child.evaluate(() => connects))
    .toEqual([{ plugin: 'inventory-fixture', session: 'session-3' }]);
  const calls = await page.evaluate(() => window.calls);
  for (const id of ['session-1', 'session-2'])
    assert.ok(calls.some((call) => call.operation === 'close' && call.owner === 'owner-' + id));
  assert.deepEqual(errors, []);
});

test('an absent page association keeps ready available for a later valid Session', async (t) => {
  const { page, child, errors } = await fixture(t);
  await page.evaluate(() => window.suspend());
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.evaluate(() => parent.postMessage({ protocol: 'gea-html-v2', type: 'ready' }, '*'));
  assert.deepEqual(await child.evaluate(() => connects), []);
  await page.evaluate(() => window.bind('session-3'));
  await expect.poll(() => page.evaluate(() => opens.includes('session-3'))).toBe(true);
  await page.evaluate(() => window.finishOpen('session-3'));
  await expect
    .poll(() => child.evaluate(() => connects))
    .toEqual([{ plugin: 'inventory-fixture', session: 'session-3' }]);
  assert.deepEqual(errors, []);
});

test('unmount cancels a pending first opening without transferring a port', async (t) => {
  const { page, child, errors } = await fixture(t);
  assert.deepEqual(await child.evaluate(() => connects), []);
  await page.evaluate(() => window.unmount());
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => releases)).toEqual(['session-1']);
  assert.equal(await page.evaluate(() => calls.some((call) => call.operation === 'events')), false);
  assert.deepEqual(errors, []);
});

test('Session replacement keeps the same page values and scroll but refuses old port and Session requests', async (t) => {
  const { page, child, errors, loads } = await fixture(t);
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => !!window.port);
  await child.locator('#filter').fill('华东');
  await child.evaluate(() => {
    window.marker = 'retained';
    window.scrollTo(0, 300);
  });
  await page.getByRole('textbox', { name: 'public draft fixture' }).fill('尚未发送的公开草稿');
  await page.evaluate(() => window.bind('session-2'));
  await expect.poll(() => page.evaluate(() => opens.includes('session-2'))).toBe(true);
  await page.evaluate(() => window.finishOpen('session-2'));
  await child.waitForFunction(() => context?.session === 'session-2');
  await child.evaluate(() => {
    ports[0].postMessage({
      type: 'request',
      id: 'old-port',
      method: 'workspace',
      session: 'session-1',
      parameters: { marker: 'old-port' },
    });
    request('wrong-session', 'workspace', { marker: 'old-session' }, 'session-1');
    request('current', 'workspace', { marker: 'new' });
    request('ask', 'conversation', {
      text: 'hello',
      context: { filter: document.querySelector('input').value },
    });
  });
  await expect.poll(() => page.evaluate(() => window.prompts.at(-1)?.sessionId)).toBe('session-2');
  const calls = await page.evaluate(() => window.calls);
  assert.equal(
    calls.some((call) => call.parameters?.marker?.startsWith('old')),
    false,
  );
  assert.equal(calls.find((call) => call.parameters?.marker === 'new').owner, 'owner-session-2');
  assert.ok(
    calls.some((call) => call.operation === 'register' && call.owner === 'owner-session-2'),
  );
  assert.ok(calls.some((call) => call.operation === 'close' && call.owner === 'owner-session-1'));
  assert.equal(loads(), 1);
  assert.equal(await child.locator('#filter').inputValue(), '华东');
  assert.equal(await child.evaluate(() => marker), 'retained');
  assert.equal(await child.evaluate(() => scrollY), 300);
  await expect(page.getByRole('textbox', { name: 'public draft fixture' })).toHaveValue(
    '尚未发送的公开草稿',
  );
  assert.deepEqual(errors, []);
});

test('theme subscription uses the current owned port and releases listeners with the frame', async (t) => {
  const { page, child, errors } = await fixture(t);
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => !!window.port);
  await page.evaluate(() => window.postMessage({ protocol: 'gea-html-v2', type: 'ready' }, '*'));
  await child.evaluate(() => port.postMessage({ type: 'theme:subscribe', session: 'obsolete' }));
  await child.waitForFunction(() =>
    messages.some((message) => message.error === 'PAGE_SESSION_CHANGED'),
  );
  assert.equal(
    await child.evaluate(() => messages.some((message) => message.type === 'theme')),
    false,
  );
  await child.evaluate(() => port.postMessage({ type: 'theme:subscribe', session: 'session-1' }));
  await child.waitForFunction(() => messages.some((message) => message.type === 'theme'));
  const first = await child.evaluate(() => messages.find((message) => message.type === 'theme'));
  assert.equal(first.context.session, 'session-1');
  assert.equal(first.version, '1.1.1');
  assert.equal(first.fontSize, 14);
  await page.evaluate(() => document.body.style.setProperty('--workbench-font-size', '17px'));
  assert.equal(
    await child.evaluate(() => messages.filter((message) => message.type === 'theme').length),
    1,
  );
  await page.evaluate(() =>
    window.publishTheme({
      fontSizes: { text: 17 },
      active: { colorScheme: 'dark', tokens: { '--dsw-alias-label-primary': '#112233' } },
    }),
  );
  await child.waitForFunction(() =>
    messages.some((message) => message.type === 'theme' && message.fontSize === 17),
  );
  const changed = await child.evaluate(() =>
    messages.filter((message) => message.type === 'theme').at(-1),
  );
  assert.equal(changed.colorScheme, 'dark');
  assert.equal(changed.tokens['--dsw-alias-label-primary'], '#112233');
  await page.evaluate(() => window.bind('session-2'));
  await expect.poll(() => page.evaluate(() => opens.includes('session-2'))).toBe(true);
  await page.evaluate(() => window.finishOpen('session-2'));
  await child.waitForFunction(() => context?.session === 'session-2');
  await child.evaluate(() => port.postMessage({ type: 'theme:subscribe', session: 'session-2' }));
  await child.waitForFunction(() =>
    messages.some((message) => message.type === 'theme' && message.context.session === 'session-2'),
  );
  const timeline = await child.evaluate(() => window.timeline);
  const suspended = timeline.findIndex(
    (message) => message.type === 'context' && message.context === null,
  );
  const rebound = timeline.findIndex(
    (message) => message.type === 'connect' && message.context?.session === 'session-2',
  );
  assert.ok(suspended >= 0 && rebound > suspended);
  await page.evaluate(() => window.unmount());
  await expect(page.locator('iframe')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.themeListenerCount()), 0);
  assert.deepEqual(errors, []);
});

test('the shipped standalone sample renders its four rows without an invented business lease or Session', async (t) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.GEA_TEST_CHROMIUM,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sample = await readFile('lib/samples/index.html', 'utf8');
  const requests = [];
  await page.route('http://127.0.0.1:19482/**', (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ contentType: 'text/html', body: sample });
  });
  await page.goto('http://127.0.0.1:19482/sample');
  await expect(page.locator('#query')).toBeEnabled();
  await expect(page.locator('#rows tr')).toHaveCount(4);
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(247, 248, 250)');
  await expect(page.locator('body')).toHaveCSS('font-size', '14px');
  await page.evaluate(() =>
    postMessage({ protocol: 'agent-workbench-theme', dark: true, fontSize: 17 }, location.origin),
  );
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(27, 29, 33)');
  await expect(page.locator('body')).toHaveCSS('font-size', '17px');
  await expect(page.locator('#rows tr')).toHaveCount(4);
  assert.deepEqual(requests, ['/sample']);
  assert.deepEqual(errors, []);
});

const quickSnapshot = {
  agent: 'sales-approval',
  scope: '2026年12月',
  selection: 'selected',
  rows: [
    {
      name: '华南',
      facts: {
        progress: { label: '月提报达成', display: '77.3%' },
        plan: { label: '月计划', display: '−¥1,234.50' },
        target: { label: '月度目标', display: '¥743.01万' },
      },
    },
  ],
};

test('owned native snapshots update capsules with history present and reject stale or foreign messages', async (t) => {
  const { page, child, errors } = await fixture(
    t,
    'gea-proof',
    `<script>
    addEventListener('message',event=>{if(event.source===parent&&event.data?.type==='workbench:session'){window.owner=event.data.owner;window.sessionId=event.data.sessionId;}});
  </script>`,
  );
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => window.owner);
  const send = (snapshot, sequence, owner) =>
    child.evaluate(
      ({ snapshot, sequence, owner }) => {
        parent.postMessage(
          {
            protocol: 'workbench-quick-questions-v1',
            owner: owner ?? window.owner,
            sessionId: window.sessionId,
            sequence,
            snapshot,
          },
          location.origin,
        );
      },
      { snapshot, sequence, owner },
    );
  const capsules = page.getByRole('region', { name: '推荐问法' });
  await send(quickSnapshot, 1);
  await expect(capsules.getByRole('button')).toHaveCount(4);
  await expect(page.getByText('历史消息')).toBeVisible();
  const text = await capsules.getByRole('button').first().textContent();
  await capsules.getByRole('button').first().click();
  await expect(page.getByLabel('public draft fixture')).toHaveValue(text);
  assert.deepEqual(await page.evaluate(() => window.prompts), []);
  const foreign = {
    ...quickSnapshot,
    rows: quickSnapshot.rows.map((row) => ({ ...row, name: '不可显示的旧对象' })),
  };
  await send(foreign, 0);
  await send(foreign, 3, 'wrong-owner');
  await page.evaluate(
    (snapshot) =>
      window.postMessage(
        {
          protocol: 'workbench-quick-questions-v1',
          owner: 'owner-session-1',
          sessionId: 'session-1',
          sequence: 4,
          snapshot,
        },
        location.origin,
      ),
    foreign,
  );
  await expect(capsules.getByRole('button').first()).toHaveText(text);
  await send(null, 2);
  await expect(capsules).toHaveCount(0);
  await send(quickSnapshot, 1);
  await expect(capsules).toHaveCount(0);
  await send(quickSnapshot, 3);
  await expect(capsules.getByRole('button')).toHaveCount(4);
  await page.evaluate(() => window.bind('session-2'));
  await expect(capsules).toHaveCount(0);
  await expect(page.getByLabel('public draft fixture')).toHaveValue(text);
  assert.deepEqual(errors, []);
});

test('HTML page context carries reporting display facts through the common capsule and draft path', async (t) => {
  const { page, child, errors } = await fixture(t, 'reporting-fixture');
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => window.port);
  const reporting = {
    agent: 'sales-reporting',
    scope: '客户甲／2026年12月',
    selection: 'list',
    rows: [
      {
        name: '客户甲的汤圆',
        facts: {
          quantity: { label: '确认计划量', display: '1,030 件' },
          amount: { label: '提报金额', display: '¥83,000.00' },
          adjustment: { label: '追减', display: '−15 件／−¥1,234.50' },
        },
      },
    ],
  };
  await child.evaluate(
    (snapshot) => window.request('quick-1', 'context', { quickQuestions: snapshot }),
    reporting,
  );
  const capsules = page.getByRole('region', { name: '推荐问法' });
  await expect(capsules.getByRole('button')).toHaveCount(4);
  const texts = await capsules.getByRole('button').allTextContents();
  assert.ok(texts.some((text) => text.includes('1,030 件')));
  assert.ok(texts.some((text) => text.includes('−15 件／−¥1,234.50')));
  await capsules.getByRole('button').first().click();
  await expect(page.getByLabel('public draft fixture')).toHaveValue(texts[0]);
  assert.deepEqual(await page.evaluate(() => window.prompts), []);
  await child.evaluate(() => window.request('quick-2', 'context', null));
  await expect(capsules).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('independent page reads survive a denied chat and attach later without replacing the view', async (t) => {
  const { page, child, errors, loads } = await fixture(
    t,
    'inventory-qll',
    undefined,
    undefined,
    true,
  );
  await child.waitForFunction(() => window.context?.session?.startsWith('view-'));
  const call = async (id, method, params = {}) => {
    await child.evaluate(
      ([id, method, params]) => request(id, method, params),
      [id, method, params],
    );
    await child.waitForFunction((id) => messages.some((m) => m.id === id), id);
    return child.evaluate((id) => messages.find((m) => m.id === id), id);
  };
  assert.equal((await call('access', 'access')).result.principalId, 'user');
  assert.deepEqual((await call('before', 'sql')).result.rows, [{ amount: 42 }]);
  for (const method of [
    'conversation',
    'draft',
    'insight',
    'sap-freeze-change',
    'workspace',
    'branch-storage',
    'branch-dms',
    'aps-task-draft',
  ]) {
    assert.match(
      (await call(method, method, { text: 'blocked', operation: 'save' })).error,
      /请先连接/,
    );
  }
  assert.deepEqual(await page.evaluate(() => opens), []);
  await page.evaluate(() => window.bind('session-1'));
  await page.evaluate(() => window.failOpen('session-1'));
  const retry = page.getByRole('button', { name: 'reconnectConversation' });
  await expect(retry).toBeVisible();
  assert.deepEqual((await call('after', 'sql')).result.rows, [{ amount: 42 }]);
  await retry.click();
  await page.evaluate(() => window.finishOpen('session-1'));
  await expect
    .poll(() => page.evaluate(() => calls.some((c) => c.operation === 'events')))
    .toBe(true);
  assert.equal((await call('ask', 'conversation', { text: 'question' })).result.sent, true);
  assert.equal(await page.evaluate(() => prompts.length), 1);
  assert.equal(
    await page.evaluate(() => calls.filter((c) => c.operation === 'open-view').length),
    1,
  );
  assert.equal(await child.evaluate(() => connects.length), 1);
  assert.equal(loads(), 1);
  await page.evaluate(() => window.suspend());
  await expect
    .poll(() => page.evaluate(() => calls.some((c) => c.operation === 'close')))
    .toBe(true);
  assert.deepEqual((await call('suspended', 'sql')).result.rows, [{ amount: 42 }]);
  assert.match((await call('late', 'conversation', { text: 'later' })).error, /请先连接/);
  assert.equal(await page.evaluate(() => prompts.length), 1);
  assert.deepEqual(errors, []);
});
test('actual MPS product input works before the first conversation and survives attachment', async (t) => {
  const { page, errors, loads } = await fixture(
    t,
    'plan-category-production',
    await readFile('lib/static/mps/index.html', 'utf8'),
    undefined,
    true,
  );
  const frame = page.frameLocator('iframe');
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: 'independent-products.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n,00123,独立产品,汤圆,系列,组,,',
    ),
  });
  const products = frame.getByRole('region', { name: '产品明细', exact: true });
  await expect(products).toContainText('00123');
  assert.deepEqual(await page.evaluate(() => opens), []);
  await page.evaluate(() => {
    window.bind('session-1');
    window.finishOpen('session-1');
  });
  await expect
    .poll(() => page.evaluate(() => calls.some((c) => c.operation === 'events')))
    .toBe(true);
  await expect(products).toContainText('00123');
  assert.equal(loads(), 1);
  assert.deepEqual(errors, []);
});

test('an interrupted independent channel reconnects only twice and keeps its reads live', async (t) => {
  const { page, child, errors, loads } = await fixture(
    t,
    'inventory-fc',
    undefined,
    undefined,
    true,
  );
  await child.waitForFunction(() => window.context?.session?.startsWith('view-'));
  await page.evaluate(() => {
    window.failEvents = true;
    window.bind('session-1');
    window.finishOpen('session-1');
  });
  await expect(page.getByRole('button', { name: 'reconnectConversation' })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => opens), ['session-1', 'session-1', 'session-1']);
  const records = await page.evaluate(() => window.diagnostics);
  assert.ok(records.some((record) => record.steps.at(-1).stage === 'handshake'));
  assert.deepEqual(
    records.at(-1).steps.map((step) => [step.stage, step.result, step.status]),
    [
      ['events', 'retry', 503],
      ['events', 'retry', 503],
      ['events', 'failed', 503],
    ],
  );
  assert.doesNotMatch(JSON.stringify(records), /session-1|read-owner|principal-a|user|token/i);
  await child.evaluate(() => request('still-readable', 'sql'));
  await child.waitForFunction(() =>
    messages.some((m) => m.id === 'still-readable' && m.result?.rows[0].amount === 42),
  );
  await page.evaluate(() => {
    window.failEvents = false;
  });
  await page.getByRole('button', { name: 'reconnectConversation' }).click();
  await expect
    .poll(() => page.evaluate(() => calls.filter((c) => c.operation === 'events').length))
    .toBeGreaterThan(3);
  assert.equal(await page.evaluate(() => opens.length), 4);
  assert.equal(
    await page.evaluate(() => calls.filter((c) => c.operation === 'open-view').length),
    1,
  );
  assert.equal(loads(), 1);
  assert.deepEqual(errors, []);
});

test('changing the conversation acquires a distinct read grant for the new session', async (t) => {
  const { page, errors } = await fixture(t, 'inventory-aqkc', undefined, undefined, true);
  for (const session of ['session-1', 'session-2']) {
    await page.evaluate((s) => {
      window.bind(s);
      window.finishOpen(s);
    }, session);
    await expect
      .poll(() =>
        page.evaluate(
          (s) => calls.some((c) => c.operation === 'events' && c.owner === 'owner-' + s),
          session,
        ),
      )
      .toBe(true);
  }
  const owners = await page.evaluate(() =>
    calls.filter((c) => c.operation === 'open').map((c) => c.viewOwner),
  );
  assert.equal(owners.length, 2);
  assert.notEqual(owners[0], owners[1]);
  assert.equal(
    await page.evaluate(
      (first) => calls.some((c) => c.operation === 'close-view' && c.owner === first),
      owners[0],
    ),
    true,
  );
  assert.deepEqual(errors, []);
});

test('基地库存确认后等授权会话就绪，只向原页面的会话提交一次，取消的请求不补发', async (t) => {
  const { page, child } = await fixture(t, 'inventory-aqkc', undefined, undefined, true);
  await child.waitForFunction(() => window.context?.session?.startsWith('view-'));
  await page.evaluate(() => window.bind('session-1'));
  await expect.poll(() => page.evaluate(() => opens.length)).toBe(1);
  await child.evaluate(() => {
    request('cancelled-change', 'sap-freeze-change', {
      action: 'freeze',
      item: { sku: 'cancelled' },
    });
    port.postMessage({ type: 'cancel', id: 'cancelled-change', session: context.session });
    request('change', 'sap-freeze-change', { action: 'unfreeze', item: { sku: 'test' } });
  });
  await child.evaluate(() => request('read-during-attach', 'access'));
  await child.waitForFunction(() => messages.some((m) => m.id === 'read-during-attach'));
  const submitted = () =>
    page.evaluate(() =>
      calls.filter((c) => c.operation === 'sap-freeze-change' || c.method === 'sap-freeze-change'),
    );
  assert.deepEqual(await submitted(), []);
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => messages.some((m) => m.id === 'change'));
  assert.deepEqual(
    (await submitted()).map((c) => c.owner),
    ['owner-session-1'],
  );
});

test('HTML recovery is confirmed by a successful event poll and preserves the first failure', async (t) => {
  const { page, child } = await fixture(t, 'inventory-fc', undefined, undefined, true);
  await child.waitForFunction(() => window.context?.session?.startsWith('view-'));
  await page.evaluate(() => {
    window.failEvents = true;
    window.bind('session-1');
    window.finishOpen('session-1');
  });
  await page.waitForFunction(() =>
    window.diagnostics.some((record) => record.steps[0].result === 'retry'),
  );
  await page.evaluate(() => {
    window.failEvents = false;
  });
  await expect
    .poll(() =>
      page.evaluate(() => window.diagnostics.at(-1).steps.map((step) => [step.stage, step.result])),
    )
    .toEqual([
      ['events', 'retry'],
      ['events', 'connected'],
    ]);
});

test('native reattachment keeps the first failure until the new channel acknowledges it', async (t) => {
  const { page, child } = await fixture(
    t,
    'gea-proof',
    `<script>
 addEventListener('message',({data})=>{if(data?.type==='workbench:session'&&data.owner)window.grant=data});
 </script>`,
  );
  await page.evaluate(() => window.finishOpen('session-1'));
  await child.waitForFunction(() => !!window.grant);
  await child.evaluate(() =>
    parent.postMessage(
      {
        ...window.grant,
        type: 'workbench:disconnected',
        stage: 'catalog',
        temporary: true,
        code: 'NETWORK_ERROR',
        status: 502,
        body: 'forbidden',
      },
      location.origin,
    ),
  );
  await expect.poll(() => page.evaluate(() => opens.length)).toBe(2);
  await expect.poll(() => page.evaluate(() => diagnostics.at(-1).steps[0].result)).toBe('retry');
  await child.evaluate(() =>
    parent.postMessage({ ...window.grant, type: 'workbench:connected' }, location.origin),
  );
  await expect
    .poll(() => page.evaluate(() => diagnostics.at(-1).steps.map((step) => step.result)))
    .toEqual(['retry', 'connected']);
  const record = await page.evaluate(() => diagnostics.at(-1));
  assert.equal(record.steps[0].code, 'NETWORK_ERROR');
  assert.equal(record.steps[0].stage, 'catalog');
  assert.doesNotMatch(JSON.stringify(record), /forbidden|session-1|principal-a|owner-/);
});

test('changing the session during backoff cancels the previous trace without crediting recovery', async (t) => {
  const { page, child } = await fixture(t, 'inventory-fc', undefined, undefined, true);
  await child.waitForFunction(() => window.context?.session?.startsWith('view-'));
  await page.evaluate(() => {
    window.failEvents = true;
    window.bind('session-1');
    window.finishOpen('session-1');
  });
  await page.waitForFunction(() =>
    window.diagnostics.some((record) => record.steps[0].result === 'retry'),
  );
  const old = await page.evaluate(
    () => window.diagnostics.find((record) => record.steps[0].result === 'retry').id,
  );
  await page.evaluate(() => {
    window.failEvents = false;
    window.bind('session-2');
    window.finishOpen('session-2');
  });
  await page.waitForFunction(() =>
    window.calls.some((c) => c.operation === 'events' && c.owner === 'owner-session-2'),
  );
  const steps = await page.evaluate(
    (id) =>
      window.diagnostics
        .filter((record) => record.id === id)
        .at(-1)
        .steps.map((step) => step.result),
    old,
  );
  assert.deepEqual(steps, ['retry', 'cancelled']);
});

for await (const file of glob([
  'business/*/plugin.json',
  'static/*/plugin.json',
  'prototypes/*/plugin.json',
])) {
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  if (manifest.gea?.contract !== 'gea-html-v2') continue;
  for (const { id } of manifest.pages ?? [manifest])
    test(
      'business page restores only its default agent after a refused preset: ' + id,
      async (t) => {
        const agent = 'gea-html-' + manifest.id;
        const { page, errors, loads } = await fixture(t, id, undefined, undefined, true, agent);
        await page.evaluate(() => window.bind('old'));
        await expect.poll(() => page.evaluate(() => window.opens)).toEqual(['old']);
        await page.evaluate(() => window.rejectPreset('old'));
        const restore = page.getByRole('button', { name: 'restorePageAgent' });
        await expect(restore).toBeVisible();
        await expect(page.getByRole('alert')).toHaveText('pageAgentMismatch');
        await expect(page.getByRole('button', { name: 'reconnectConversation' })).toHaveCount(0);
        const failure = await page.evaluate(() =>
          window.diagnostics.flatMap((r) => r.steps).find((step) => step.result === 'failed'),
        );
        assert.equal(failure.code, 'PAGE_AGENT_PRESET_NOT_ALLOWED');
        assert.equal(failure.status, 400);
        assert.equal(failure.stage, 'open');
        await restore.click();
        await expect.poll(() => page.evaluate(() => window.opens)).toEqual(['old', 'restored']);
        await page.evaluate(() => window.finishOpen('restored'));
        await expect
          .poll(() =>
            page.evaluate(() =>
              window.diagnostics.some((record) =>
                record.steps.some((step) => step.stage === 'bind' && step.result === 'connected'),
              ),
            ),
          )
          .toBe(true);
        await expect(restore).toHaveCount(0);
        assert.deepEqual(await page.evaluate(() => window.createdAgents), [agent]);
        assert.equal(await page.evaluate(() => window.prompts.length), 0);
        assert.equal(loads(), 1);
        assert.deepEqual(errors, []);
      },
    );
}
