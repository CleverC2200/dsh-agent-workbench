import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx-republish';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

test('第6步按源系列需求分配天数，件数汇总含未分配需求，筛选和下载使用同一结果', async (t) => {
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
        const table=(name,columns,rows,detail)=>h('div',{className:"dc-table-scroll wf-table-scroll"},h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map((c,i)=>h('th',{key:i,scope:'col'},c)))),h('tbody',null,...rows.map((r,i)=>h(React.Fragment,{key:i},h('tr',null,...r.map((v,j)=>h('td',{key:j},v?.content??v))),detail?.(r,i))))));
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
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="ap-app" data-step="capacity"><div class="ap-board dc-page"><div id="root" class="wf-page" data-planning="true"></div></div></main>',
    }),
  );
  await page.goto('https://mps-v8.test/');
  for (const name of ['vendor.css', 'layout.css', 'demand-confirmation.css', 'workflow.css'])
    await page.addStyleTag({ content: await readFile('static/mps/source/' + name, 'utf8') });
  await page.addScriptTag({ content: output.outputFiles[0].text });
  const series = page.getByRole('table', { name: '隧道系列明细', exact: true });
  await expect(series).toHaveCount(0);
  const scope = page.getByRole('table', { name: '所选设备范围汇总', exact: true });
  const check = async (table, field, expected) => {
    const columns = await table.getByRole('columnheader').allTextContents();
    assert.ok(columns.includes(field), field);
    await expect(
      table.locator('tbody tr').first().locator('td').nth(columns.indexOf(field)),
    ).toHaveText(expected);
  };
  for (const table of [scope, page.getByRole('table', { name: '设备范围明细', exact: true })]) {
    for (const [field, value] of [
      ['总需求（件）', '300'],
      ['自产需求（件）', '300'],
      ['调拨需求（件）', '0'],
      ['月产能（件）', '305'],
      ['产能结余（件）', '5'],
    ])
      await check(table, field, value);
  }
  const rccp = page.getByRole('table', { name: '基地大类RCCP', exact: true });
  const point = rccp.locator('tbody tr').filter({ hasText: '点心' }).first();
  const columns = await rccp.getByRole('columnheader').allTextContents();
  for (const [column, value] of [
    ['总需求件数', '300'],
    ['未分配需求件数', '140'],
    ['产能件数', '205'],
    ['结余件数', '-95'],
  ])
    await expect(point.locator('td').nth(columns.indexOf(column))).toHaveText(value);
  const toggle = page.getByRole('button', { name: '甲 一车间 T1 系列对比' });
  await toggle.click();
  await expect(series.locator('tbody tr')).toHaveCount(3);
  await check(series, '总需求（件）', '100');
  await check(series, '产能结余（件）', '0');
  await check(series, '分配生产天数', '10.0');
  assert.ok(
    await toggle.evaluate((button) =>
      button.closest('tr').nextElementSibling?.querySelector('table[aria-label="隧道系列明细"]'),
    ),
  );
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(series).not.toContainText('主数据产品');
  await toggle.click();
  await expect(series).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载设备范围与产品占用', exact: true }).click();
  const file = await pending;
  const book = XLSX.read(await readFile(await file.path()), { type: 'buffer' });
  const [line] = XLSX.utils.sheet_to_json(book.Sheets['设备范围']);
  assert.deepEqual(
    [line.总需求件数, line.自产需求件数, line.调拨需求件数, line.产能件数, line.结余件数],
    [300, 300, 0, 305, 5],
  );
  const categories = XLSX.utils.sheet_to_json(book.Sheets['产品占用']);
  assert.deepEqual(
    categories.map((row) => [row.大类, row.月产能吨数, row.产能结余吨数]),
    [
      ['点心', 14, -6],
      ['饺子', 10, 0],
    ],
  );
  assert.equal(book.Sheets['隧道系列明细'].H2.w, '10.0');
  const rows = XLSX.utils.sheet_to_json(book.Sheets['隧道系列明细']);
  assert.deepEqual(
    rows.map((row) => [row.源系列, row.分配生产天数, row.产能件数, row.产品名称]),
    [
      ['源系列0', 10, 100, '主数据产品0'],
      ['源系列1', 5, 100, '主数据产品1'],
      ['源系列2', 3.5, 105, '主数据产品2'],
    ],
  );
  await page.evaluate(() => window.show({ category: '饺子' }));
  await expect(series).toHaveCount(0);
  await check(scope, '月产能（吨）', '10');
  await check(scope, '月产能（件）', '100');
  await t.test('隧道长明细为后续行留足高度，横滚时父子表固定列对齐', async () => {
    await page.evaluate(() => {
      const report = window.result.plan.capacityReport;
      const line = report.lines.find((row) => row.month === '2026-12');
      const source = report.tunnelSeries.find(
        (row) => row.resourceId === line.resourceId && row.month === line.month,
      );
      report.lines.push({ ...line, resourceId: 'second', tunnel: 'T2' });
      for (let i = 0; i < 9; i++)
        report.tunnelSeries.push({ ...source, products: [], series: '追加系列' + i });
      window.show();
    });
    await toggle.click();
    await expect(series.locator('tbody tr')).toHaveCount(12);
    for (const width of [1440, 520]) {
      await page.setViewportSize({ width, height: 850 });
      const region = page.getByRole('region', { name: '设备范围明细滚动区' });
      const layout = await region.evaluate((scroll) => {
        const detail = scroll.querySelector('.wf-series-row');
        const child = detail.querySelector('table');
        const next = detail.nextElementSibling;
        scroll.scrollLeft = scroll.scrollWidth;
        const edges = (row) =>
          Array.from(row.cells)
            .slice(0, 3)
            .map((cell) =>
              Math.round(cell.getBoundingClientRect().left - scroll.getBoundingClientRect().left),
            );
        return {
          scroll: scroll.scrollLeft,
          overlap: child.getBoundingClientRect().bottom - next.getBoundingClientRect().top,
          columns: [
            scroll.firstElementChild.tHead.rows[0],
            next,
            child.tHead.rows[0],
            child.rows[1],
          ].map(edges),
        };
      });
      assert.ok(layout.overlap <= 0, JSON.stringify(layout));
      assert.ok(layout.scroll > 0);
      const [base, workshop, tunnel] = layout.columns[0];
      assert.equal(base, 0);
      assert.ok(base < workshop && workshop < tunnel, JSON.stringify(layout));
      for (const columns of layout.columns) assert.deepEqual(columns, layout.columns[0]);
    }
    await toggle.click();
    await expect(series).toHaveCount(0);
  });
});
