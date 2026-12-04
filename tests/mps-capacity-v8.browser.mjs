import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

test('第6步按源系列均分天数，件数汇总含未分配需求，筛选和下载使用同一结果', async (t) => {
  const output = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import {createEvaluationOverview} from './static/mps/source/evaluation-view.js';
        import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
        import {downloadCsv} from './static/mps/source/demand-confirmation.js';
        import {createStepViewState} from './static/mps/source/step-view-state.js';
        import {createTablePresentation} from './static/mps/source/table-presentation.js';
        import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
        const sample=workflowPerformanceInput(4);
        sample.draft.resources=[];sample.draft.resourceAssignments=[];
        sample.draft.productionDays.forEach(row=>row.days=24);
        sample.draft.unitWeights.forEach(row=>row.tonsPerPiece=0.1);
        sample.draft.products.forEach((row,index)=>{row['系列']='源系列'+index;row['产品名称']='主数据产品'+index;row['大类']=index===1?'饺子':'点心'});
        sample.draft.categoryDemand=sample.draft.categoryDemand.flatMap(row=>[{...row,quantity:300},{...row,category:'饺子',quantity:100}]);
        const tunnels=[0,1,2].map(index=>({belong_base:'甲',production_unit:'一车间',tunnel_no:'T1',series:'源系列'+index,standard_daily_output_pc:[10,20,30][index],standard_daily_output_ton:1}));
        sample.relations={sources:{tunnels,sku_capacity:tunnels.map((row,index)=>({...row,workshop:'一车间',material_code:String(index)})),transfers:[]}};
        const result=buildMpsWorkflow(sample.draft,sample.relations,sample.shipment,sample.evaluation);
        window.result=result;
        const root=createRoot(document.getElementById('root'));const h=React.createElement;
        const {Provider}=createTablePresentation(React);const view=createStepViewState();
        const View=createEvaluationOverview(React,{Dialog:()=>null,downloadCsv});
        const card=(title,body,actions,help)=>h('section',{'aria-label':title},h('h2',null,title),actions,help,body);
        const table=(name,columns,rows)=>h('div',null,h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map((c,i)=>h('th',{key:i,scope:'col'},c)))),h('tbody',null,...rows.map((r,i)=>h('tr',{key:i},...r.map((v,j)=>h('td',{key:j},v?.content??v)))))));
        const numberText=value=>value==null?'待补':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(value);
        window.show=(filters={})=>root.render(h(Provider,{draft:sample.draft},h(View,{view,step:'capacity',draft:sample.draft,currentEvaluation:{at:'验收',result},filters:{month:'2026-12',...filters},table,card,numberText,onExecute(){}})));
        window.show();`,
    },
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://mps-v8.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' }),
  );
  await page.goto('https://mps-v8.test/');
  await page.addScriptTag({ content: output.outputFiles[0].text });
  const series = page.getByRole('table', { name: '隧道系列明细', exact: true });
  await expect(series.locator('tbody tr')).toHaveCount(3);
  for (const [index, capacity] of [
    [0, '80'],
    [1, '160'],
    [2, '240'],
  ]) {
    const cells = series.locator('tbody tr').nth(index).locator('td');
    await expect(cells.nth(6)).toHaveText('8');
    await expect(cells.nth(9)).toHaveText(capacity);
    await expect(cells.nth(5)).toHaveText('主数据产品' + index);
  }
  const rccp = page.getByRole('table', { name: '基地大类RCCP', exact: true });
  const point = rccp.locator('tbody tr').filter({ hasText: '点心' }).first();
  const columns = await rccp.getByRole('columnheader').allTextContents();
  for (const [column, value] of [
    ['总需求件数', '300'],
    ['未分配需求件数', '140'],
    ['产能件数', '320'],
    ['结余件数', '20'],
  ])
    await expect(point.locator('td').nth(columns.indexOf(column))).toHaveText(value);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载设备范围与产品占用', exact: true }).click();
  const file = await pending;
  const book = XLSX.read(await readFile(await file.path()), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets['隧道系列明细']);
  assert.deepEqual(
    rows.map((row) => [row.源系列, row.分配生产天数, row.产能件数, row.产品名称]),
    [
      ['源系列0', 8, 80, '主数据产品0'],
      ['源系列1', 8, 160, '主数据产品1'],
      ['源系列2', 8, 240, '主数据产品2'],
    ],
  );
  await page.evaluate(() => window.show({ category: '饺子' }));
  await expect(series.locator('tbody tr')).toHaveCount(1);
  await expect(series.locator('tbody tr td').nth(6)).toHaveText('8');
  const scope = page.getByRole('table', { name: '所选设备范围汇总', exact: true });
  await expect(scope.locator('tbody tr td').nth(4)).toHaveText('24');
});
