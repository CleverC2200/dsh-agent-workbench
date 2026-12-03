import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';

const output = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {createInventoryTargetPanel} from './static/mps/source/inventory-target-view.js';
      import {createStepViewState} from './static/mps/source/step-view-state.js';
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
`,
  },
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
  const download = async () => {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载目标库存', exact: true }).click();
    return XLSX.read(await readFile(await (await pending).path()), { type: 'buffer' });
  };
  const book = await download();
  const [summary] = XLSX.utils.sheet_to_json(book.Sheets['三个月库存汇总']);
  assert.equal(String(summary['库存周转天数']), '10');
  assert.equal(summary['周转计算范围'], '已知范围 1/2 SKU');
  const [record] = XLSX.utils.sheet_to_json(book.Sheets['目标源记录']);
  assert.equal(record['产品编码'], 'A');
  assert.equal(record['产品名称'], '主数据产品A');
  await page.evaluate(() => window.showTargets('zero'));
  const zeroBook = await download();
  const [zero] = XLSX.utils.sheet_to_json(zeroBook.Sheets['三个月库存汇总']);
  assert.equal(zero['库存周转天数'], '不可算：下月日均需求为0');
});
