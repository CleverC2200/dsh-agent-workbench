import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

test('27-1 全国全部设备、大类，评估恢复和分厂导出区分 OEM 状态', async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {createEvaluationOverview} from './static/mps/source/evaluation-view.js';
import {renderTableFooter} from './static/mps/source/report-page.js';
import {evaluationResult} from './static/mps/source/evaluation-result.js';
import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
const h=React.createElement;
const root=createRoot(document.getElementById('root'));
const View=createEvaluationOverview(React,{Dialog:()=>null,downloadCsv(){}});
const card=(title,body,actions)=>h('section',{className:'dc-card','aria-label':title},h('div',{className:'dc-card-head'},h('h2',null,title),actions),body);
const table=(name,columns,rows,_,footer)=>h('div',{className:'dc-table-scroll wf-table-scroll'},h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map((c,i)=>h('th',{key:i},c)))),h('tbody',null,...rows.map((r,i)=>h('tr',{key:i},...r.map((v,j)=>h('td',{key:j},v?.content??v))))),renderTableFooter(h,columns,footer)));
const numberText=(value,percent=false,decimals=0)=>value==null?'待补':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:percent?2:decimals}).format(percent?value*100:value)+(percent?'%':'');
window.run=(mode,step='capacity',filters={})=>{
 const data=JSON.parse(JSON.stringify(workflowPerformanceInput(3)).replace(/2026-11|2026-12|2027-0[1-3]/g,m=>({'2026-11':'2026-12','2026-12':'2027-01','2027-01':'2027-02','2027-02':'2027-03','2027-03':'2027-04'})[m]));
 const {draft}=data;
 draft.name='第4版 · 本地对照样例';
 draft.resources=[];draft.resourceAssignments=[];
 draft.productionDays.forEach(r=>r.days=1);
 draft.unitWeights.forEach(r=>r.tonsPerPiece=0.1);
 draft.categoryDemand.forEach(r=>r.quantity=300);
 const daily=mode==='zero'?210:150;
 const tunnel={belong_base:'甲',production_unit:'一车间',tunnel_no:'T1',series:'系列',standard_daily_output_pc:daily,standard_daily_output_ton:daily/10};
 const sources={products:[],tunnels:[tunnel],sku_capacity:[],transfers:[]};
 for (const product of draft.products){
   const code=product.产品编码;
   product.产品名称=['外供甲','自产乙','双来源丙'][Number(code)];
   if(code!=='0')sources.sku_capacity.push({...tunnel,workshop:'一车间',material_code:code});
   const transfer={stat_period:'2026-12-30',target_base:'甲',material_code:code,transfer_tag:code==='0'?'ODM代工品':'自产品',series:code==='2'&&mode!=='absent'?'自产+OEM汤圆':'常规'};
   sources.transfers.push(transfer);
   sources.products.push({...transfer,stat_period:'2027-01'});
 }
 if(mode==='conflict')sources.sku_capacity.push({material_code:'2',belong_base:'ODM',workshop:'ODM代工',tunnel_no:'ODM',production_category:'ODM'});
 const result=JSON.parse(JSON.stringify(evaluationResult(buildMpsWorkflow(draft,{sources},data.shipment,data.evaluation))));
 if(mode==='old'){
  for(const row of [...result.plan.rows,...result.plan.capacityReport.productDetails])for(const field of Object.keys(row))if(field.startsWith('oem'))delete row[field];
  delete result.plan.capacityReport.oemSource;
  delete result.plan.factoryMaster;
 }
 window.snapshot=result.plan.rows.filter(r=>r.month===draft.month);
 document.querySelector('.ap-app').dataset.step=step;
 root.render(h(View,{step,draft,currentEvaluation:{at:'本地对照',result,restored:true},stale:mode==='old',filters,table,card,numberText,onExecute(){}}));
};
`,
    },
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1840, height: 950 } });
  await page.route('https://local.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="ap-app"><div class="ap-board"><div class="ap-board-body dc-page"><div id="root" class="wf-page" data-planning="true"></div></div></div></main>',
    }),
  );
  await page.goto('https://local.test/');
  for (const file of [
    'theme/tokens.css',
    ...['vendor', 'layout', 'demand-confirmation', 'workflow'].map(
      (n) => 'static/mps/source/' + n + '.css',
    ),
  ])
    await page.addStyleTag({ content: await readFile(file, 'utf8') });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const run = async (mode, step, filters) => {
    await page.evaluate((args) => window.run(...args), [mode, step, filters]);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
  };
  const shot = async (locator, name) => {
    if (process.env.MPS_EXTERNAL_EVIDENCE)
      await locator.screenshot({ path: process.env.MPS_EXTERNAL_EVIDENCE + '/' + name + '.png' });
  };
  const table = (name) => page.getByRole('table', { name, exact: true });
  const area = page.getByRole('region', { name: '设备范围与产品占用', exact: true });
  await run('old');
  await expect(table('所选设备范围汇总')).toContainText('ODM外部供应');
  await expect(page.getByRole('button', { name: '下载设备范围与产品占用' })).toBeDisabled();
  for (const [mode, expected] of [
    ['old', '重新评估'],
    ['absent', '未识别'],
    ['conflict', '来源冲突'],
    ['zero', '本期无量'],
    ['positive', 'OEM外部需求'],
  ]) {
    await run(mode);
    for (const name of ['所选设备范围汇总', '设备范围产品占用']) {
      const footer = table(name).locator('tfoot');
      await expect(footer).toContainText('OEM外部需求');
      await expect(footer).toContainText(expected);
    }
    await shot(area, mode);
  }
  const protectedRow = await page.evaluate(() => window.snapshot.find((r) => r.code === '1'));
  assert.ok(Math.abs(protectedRow.mainPlan - 100) < 1e-6);
  const row = await page.evaluate(() => window.snapshot.find((r) => r.code === '2'));
  assert.ok(Math.abs(row.oemRequest - 50) < 1e-6);
  assert.ok(Math.abs(row.mainPlan - 50) < 1e-6);
  assert.equal(row.odmArrival, 0);
  assert.equal(row.closingInventory, 0);
  assert.equal(row.unfulfilled, row.oemRequest);
  await run('positive', 'capacity', { search: '自产乙' });
  await expect(table('所选设备范围汇总')).toContainText('当前筛选');
  await shot(area, 'filtered');
  await run('positive', 'report', { month: '2027-02' });
  await expect(table('外供需求与转单')).toContainText('不跨月');
  await run('positive', 'report', { month: '2027-01' });
  await expect(table('外供需求与转单')).toContainText('OEM外部需求');
  await shot(table('外供需求与转单'), 'board');
  const download = async (name) => {
    const ready = page.waitForEvent('download');
    await page.getByRole('button', { name, exact: true }).click();
    return readFile(await (await ready).path());
  };
  const html = (await download('下载报告')).toString();
  if (process.env.MPS_EXTERNAL_EVIDENCE)
    await writeFile(process.env.MPS_EXTERNAL_EVIDENCE + '/sample.html', html);
  assert.match(html, /外供需求明细/);
  assert.match(html, /转OEM净需求件数 /);
  assert.match(html, /OEM外部需求/);
  assert.match(html, /双来源丙/);
  await page.getByRole('button', { name: '分厂计划', exact: true }).click();
  await expect(table('全国计划总量')).toContainText('转OEM净需求');
  await expect(table('外部供应需求')).toContainText('50');
  await table('外部供应需求').getByRole('button', { name: 'OEM外部需求' }).click();
  await shot(table('外部供应需求'), 'factory');
  const bytes = await download('下载分厂计划');
  if (process.env.MPS_EXTERNAL_EVIDENCE)
    await writeFile(process.env.MPS_EXTERNAL_EVIDENCE + '/factory.xlsx', bytes);
  const book = XLSX.read(bytes, { type: 'buffer' });
  const detail = XLSX.utils.sheet_to_json(book.Sheets['OEM外部需求明细']);
  assert.equal(detail.length, 1);
  assert.ok(Math.abs(detail[0].转OEM净需求件数 - 50) < 1e-6);
  assert.ok(Math.abs(detail[0].需求吨数 - 5) < 1e-6);
  assert.ok(
    Math.abs(XLSX.utils.sheet_to_json(book.Sheets['全国计划总量'])[0]['已知计划（件）'] - 150) <
      1e-6,
  );
});
