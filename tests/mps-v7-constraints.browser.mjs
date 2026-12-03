import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

const output = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {createPortal} from 'react-dom';
      import {createInventoryTargetPanel} from './static/mps/source/inventory-target-view.js';
      import {createWorkflow} from './static/mps/source/workflow-view.js';
      import {createStepViewState} from './static/mps/source/step-view-state.js';
      import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
      import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
      const h=React.createElement;
      const root=createRoot(document.getElementById('root'));
      const view=createStepViewState();
      const table=(name,columns,rows)=>h('div',null,h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map(c=>h('th',null,c)))),h('tbody',null,...rows.map(row=>h('tr',null,...row.map(cell=>h('td',null,cell)))))));
      const card=(name,body,actions,help)=>h('section',{'aria-label':name},h('h2',null,name),actions,help,body);
      const Target=createInventoryTargetPanel(React,{NumberInput:()=>null});
      window.showTargets=(scenario='partial')=>{
        const policy={sourceDays:10,sourceMonths:['2026-12'],sourceVersion:'月初',missing:[],fallbackReason:'纠偏缺目标记录，请核对或人工补充'};
        const row={month:'2027-01',base:'西南',code:'A',name:'产品A',category:'点心',safetyDays:10,safetyDaysSource:'target-turnover-days',turnoverPolicy:policy,nextMonth:'2027-02',nextMonthDays:28,nextMonthDemand:280,targetInventory:100,missing:{}};
        const rows=[row,{...row,code:'B',name:'产品B',nextMonthDemand:null,targetInventory:60}];
        if(scenario==='zero') rows.splice(0,rows.length,{...row,nextMonthDemand:0,targetInventory:0});
        root.render(h(Target,{view,draft:{id:'targets',name:'目标测试',month:'2027-01',products:[{产品编码:'A',产品名称:'主数据产品A'}],inventoryTargets:[{month:'2026-12',base:'西南',code:'A',version:'月初',finalTarget:100,dailyDemand:10,finalTurnoverDays:10}],inventoryTargetsRead:{status:'ready',metadata:{businessDate:'2027-01-03',start_month:'2026-12'}}},batch:{active:false},result:{months:['2027-01'],rows},table,card,update(){},sync(){}}));
      };
      const Workflow=createWorkflow(React,()=>{},{downloadCsv(){},downloadAmounts(){},Dialog:()=>null,Upload:()=>null,parseCsv(){},createPortal});
      function Movements(){
        const sample=React.useMemo(()=>workflowPerformanceInput(2),[]);
        const [draft,setDraft]=React.useState(()=>({...sample.draft,inventoryMovements:[{month:'2027-01',base:'甲',code:'0',productionInbound:99,inTransitInbound:0,transferIn:0,transferOut:0,source:'旧值',reason:'保存的人工值'}]}));
        const result=buildMpsWorkflow(draft,null,sample.shipment,{inventory:{cutoff:'2026-12-03',monthly:{rows:[{month:'2026-12',base:'甲',code:'0',productionInbound:4,transferIn:0,transferOut:2,sourceDate:'2026-12-03'}]},transit:{rows:[{month:'2026-12',base:'甲',code:'0',quantity:8,sourceOrders:1}]}}});
        window.savedDraft=draft;
        return h(Workflow,{step:'constraints',draft,result,scopeGeneration:1,adjustmentActionsTarget:document.getElementById('actions'),update:changes=>setDraft(current=>({...current,...changes})),syncInventoryTargets(){}});
      }
      window.showMovements=()=>root.render(h(Movements));`,
  },
  plugins: [await mpsComputePlugin()],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
});

async function pageFor(t) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route('https://mps-v7.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="wf-page"><div id="actions"></div><div id="root"></div></main>',
    }),
  );
  await page.goto('https://mps-v7.test/');
  for (const name of ['vendor.css', 'layout.css', 'demand-confirmation.css', 'workflow.css'])
    await page.addStyleTag({ content: await readFile('static/mps/source/' + name, 'utf8') });
  await page.addScriptTag({ content: output.outputFiles[0].text });
  return page;
}

test('目标库存汇总仅用同批可计算SKU计算周转天数，零需求不产生可用比值', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showTargets());
  const summary = page.getByRole('table', { name: '三个月目标库存汇总', exact: true });
  await expect(
    summary.getByRole('columnheader', { name: '库存周转天数', exact: true }),
  ).toBeVisible();
  const turnoverIndex = await summary
    .getByRole('columnheader', { name: '库存周转天数', exact: true })
    .evaluate((element) => element.cellIndex);
  await expect(summary.locator('tbody tr').first().locator('td').nth(turnoverIndex)).toHaveText(
    '10',
  );
  await expect(summary).toContainText('已知范围 1/2 SKU');
  await expect(
    page
      .getByRole('table', { name: '周转天数与库存目标报告', exact: true })
      .getByRole('columnheader', { name: '下月需求（件）', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('table', { name: '周转天数与库存目标报告', exact: true }),
  ).not.toContainText('周转天数版本回退');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载目标库存', exact: true }).click();
  const book = XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  const source = XLSX.utils.sheet_to_json(book.Sheets['目标源记录']);
  assert.equal(source[0]['产品编码'], 'A');
  assert.equal(source[0]['产品名称'], '主数据产品A');
  await page.evaluate(() => window.showTargets('zero'));
  await expect(summary).toContainText('不可算：下月日均需求为0');
});

test('既有库存变动默认聚焦已开始且待确认的记录，来源值和未来人工历史可查看', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showMovements());
  await page.locator('summary').filter({ hasText: '高级配置：' }).click();
  const table = page.getByRole('table', { name: '既有库存变动确认', exact: true });
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table).toContainText('2026-12');
  await expect(table).not.toContainText('2027-01');
  await page.getByLabel('显示全部既有库存记录', { exact: true }).check();
  await expect(table.locator('tbody tr')).toHaveCount(6);
  const source = table
    .locator('tbody tr')
    .filter({ has: page.getByLabel('甲 0 2026-12 既有生产入库', { exact: true }) });
  await expect(source).toContainText('产品A');
  await expect(page.getByLabel('甲 0 2026-12 既有生产入库', { exact: true })).toHaveText('4');
  await expect(page.getByLabel('甲 0 2027-01 既有生产入库', { exact: true })).toHaveText('0');
  await expect(table).toContainText('历史人工值：既有生产入库 99');
  await expect(page.getByRole('table', { name: '件吨系数', exact: true })).toHaveCount(0);
  assert.equal(
    await page.evaluate(() => window.savedDraft.inventoryMovements[0].productionInbound),
    99,
  );
  await page.getByRole('button', { name: '调整', exact: true }).click();
  const production = page.getByLabel('甲 0 2026-12 既有生产入库', { exact: true });
  await expect(production).toHaveValue('4');
  await production.fill('6');
  await production.blur();
  await page.getByLabel('甲 0 2026-12 既有计划来源', { exact: true }).fill('人工核查');
  await page.getByLabel('甲 0 2026-12 既有计划确认原因', { exact: true }).fill('确认实际入库');
  await page.getByRole('button', { name: '保存调整', exact: true }).click();
  await expect(production).toHaveText('6');
  await page.getByRole('button', { name: '调整', exact: true }).click();
  await page.getByRole('button', { name: '甲 0 2026-12 恢复既有计划来源值', exact: true }).click();
  await page.getByRole('button', { name: '保存调整', exact: true }).click();
  await expect(production).toHaveText('4');
});
