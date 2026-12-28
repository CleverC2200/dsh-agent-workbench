import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('sandboxed fulfillment saves settings and reports sales notification results without form submission', async (t) => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.DSH_BROWSER_CHANNEL ? { channel: process.env.DSH_BROWSER_CHANNEL } : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const output = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'js',
      contents: `
import {mountPushSettings} from './prototypes/inventory-orderfulfillment/push-settings.mjs';
import {mountSalesConfirmation} from './prototypes/inventory-orderfulfillment/sales-confirmation.mjs';
let settings={updateIntervalMinutes:0,thresholdEnabled:false,thresholdPercent:95,reminderEnabled:false,reminderHours:2},version='0',writes=0,sends=0;
document.querySelector('#nativeForm').onsubmit=event=>{event.preventDefault();document.querySelector('#nativeSubmits').textContent='1';};
const result=()=>({settings:{...settings},version,workerEnabled:true,workerRunning:true,lastCycleResult:'COMPLETED'});
mountPushSettings(document,async input=>{if(input.operation==='settings_save'){if(input.expectedVersion!==version)throw Error('VERSION_CONFLICT');settings={...input.settings};version='11111111-1111-1111-1111-111111111111';writes++;document.querySelector('#writes').textContent=String(writes);}return result();});
const ui=mountSalesConfirmation(document,undefined,{configuration:async()=>({available:true,mode:'sales'}),notify:async()=>{sends++;document.querySelector('#sends').textContent=String(sends);if(document.querySelector('#reject').checked)throw Error('测试发卡授权被拒绝');return{status:'pending',delivery:'sent'};}});
document.querySelector('#openSales').onclick=()=>ui.open({orderNo:'LOCAL-ORDER',customer:'本地测试客户',customerCode:'C01',base:'郑州',seller:'销售',rate:95,quantity:'100箱',period:'2026-12-04',start:'2026-12-04',endExclusive:'2026-12-05',lines:[]});
`,
    },
    bundle: true,
    write: false,
    format: 'iife',
  });
  const fixture =
    '<form id="nativeForm"><button type="submit">原生提交对照</button></form><span id="nativeSubmits">0</span><button id="fulfillmentPushSettings">推送设置</button><button id="openSales">销售确认</button><label><input id="reject" type="checkbox">拒绝发卡</label><span id="writes">0</span><span id="sends">0</span><div id="salesConfirmOverlay" hidden><section class="confirmation-dialog"><h2 id="salesConfirmTitle"></h2><p id="salesConfirmOrder"></p><form id="salesConfirmForm"></form></section></div><script>' +
    output.outputFiles[0].text +
    '</script>';
  await page.route('https://fulfillment.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html;charset=utf-8',
      body: route.request().url().endsWith('/frame')
        ? fixture
        : '<iframe title="订单履约" sandbox="allow-scripts allow-downloads" src="/frame"></iframe>',
    }),
  );
  await page.goto('https://fulfillment.test/');
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: '原生提交对照', exact: true }).click();
  await expect(frame.locator('#nativeSubmits')).toHaveText('0');
  await frame.getByRole('button', { name: '推送设置', exact: true }).click();
  const save = frame.getByRole('button', { name: '保存设置' });
  await expect(save).toBeEnabled();
  await expect(save).toHaveAttribute('type', 'button');
  await expect(frame.locator('#writes')).toHaveText('0');
  const mergeUpdates = frame.getByRole('checkbox', { name: '同单后续变化按间隔合并' });
  const reminders = frame.getByRole('checkbox', { name: '未确认订单定时提醒' });
  await expect(mergeUpdates).not.toBeChecked();
  await expect(reminders).not.toBeChecked();
  await mergeUpdates.check();
  await reminders.check();
  const minutes = frame.getByRole('spinbutton', { name: '同单更新间隔分钟' });
  const hours = frame.getByRole('spinbutton', { name: '提醒间隔小时' });
  await minutes.fill('17');
  await hours.fill('6');
  await save.click();
  await expect(frame.getByRole('status')).toContainText('设置已保存；后台调度运行中');
  await expect(frame.locator('#writes')).toHaveText('1');
  await frame.getByRole('button', { name: '返回', exact: true }).click();
  await frame.getByRole('button', { name: '推送设置', exact: true }).click();
  await expect(mergeUpdates).toBeChecked();
  await expect(reminders).toBeChecked();
  await expect(minutes).toHaveValue('17');
  await expect(hours).toHaveValue('6');
  await expect(frame.locator('#writes')).toHaveText('1');
  await frame.getByRole('button', { name: '返回', exact: true }).click();
  await frame.getByRole('button', { name: '销售确认', exact: true }).click();
  await frame.getByRole('button', { name: '发送到飞书群', exact: true }).click();
  await expect(frame.getByRole('status')).toContainText('确认卡片已发送');
  await expect(frame.locator('#sends')).toHaveText('1');
  assert.equal(await frame.getByRole('button', { name: '确认任务已登记' }).isEnabled(), false);
  await frame.getByRole('button', { name: '返回', exact: true }).click();
  await frame.getByRole('checkbox', { name: '拒绝发卡' }).check();
  await frame.getByRole('button', { name: '销售确认', exact: true }).click();
  await frame.getByRole('button', { name: '发送到飞书群', exact: true }).click();
  await expect(frame.getByRole('status')).toContainText('测试发卡授权被拒绝');
  await expect(frame.getByRole('button', { name: '发送到飞书群', exact: true })).toBeEnabled();
  await expect(frame.locator('#sends')).toHaveText('2');
  await expect(frame.locator('#nativeSubmits')).toHaveText('0');
});
