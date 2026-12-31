import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

test('第6步各产能表与下载把ODM需求单独汇总于表尾，收货与内部排产口径正常', async (t) => {
  const output = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';
        import {createEvaluationOverview} from './static/mps/source/evaluation-view.js';
        import {renderTableFooter} from './static/mps/source/report-page.js';
        import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
        import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
        const sample=workflowPerformanceInput(3);
        sample.draft.name='ODM验收';
        sample.draft.categoryDemand.forEach(row=>{row.quantity=300});
        sample.draft.products[2]['物料组']='外供组';
        sample.draft.resourceAssignments=sample.draft.resourceAssignments.filter(row=>row.code==='1');
        sample.draft.constraints.turnoverDays[0].days=6.2;
        sample.shipment.rows[0].end=30;
        sample.relations={sources:{tunnels:[],sku_capacity:[],transfers:['0','2'].map(code=>({stat_period:'2026-11',target_base:'甲',material_code:code,transfer_tag:'ODM代工品',transfer_direction:''}))}};
        sample.evaluation.annual={referenceMonth:'2026-12',rows:[{month:'2026-12',base:'甲',code:'0',quantity:60},{month:'2027-01',base:'甲',code:'0',quantity:80},{month:'2026-12',base:'甲',code:'1',quantity:200},{month:'2026-12',base:'甲',code:'2',quantity:15},{month:'2026-11',base:'甲',code:'1',quantity:null}]};
        let result=buildMpsWorkflow(sample.draft,sample.relations,sample.shipment,sample.evaluation);
        window.downloads=[];
        const View=createEvaluationOverview(React,{Dialog:()=>null,downloadCsv:(name,columns,rows)=>window.downloads.push({name,columns,rows})});
        const h=React.createElement;
        const card=(title,body,actions)=>h('section',null,h('div',null,h('h2',null,title),actions),body);
        const table=(name,columns,rows,_,footer)=>h('div',{className:'dc-table-scroll wf-table-scroll'},h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map((c,i)=>h('th',{key:i},c)))),h('tbody',null,...rows.map((r,i)=>h('tr',{key:i},...r.map((v,j)=>h('td',{key:j},v?.content??v))))),renderTableFooter(h,columns,footer)));
        const root=createRoot(document.getElementById('root'));
        const numberText=(value,percent=false,decimals=0)=>value===null?'待补':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:percent?2:decimals}).format(percent?value*100:value)+(percent?'%':'');
        window.renderStep=(step,filters={})=>root.render(h(View,{step,draft:sample.draft,currentEvaluation:{at:'验收时间',result},filters:{month:'2026-12',...filters},table,card,numberText,onExecute(){}}));
        window.mixed=()=>{
          const data=workflowPerformanceInput(30);
          data.draft.resources=[];data.draft.resourceAssignments=[];
          data.draft.productionDays.forEach(row=>row.days=1);
          data.draft.categoryDemand.forEach(row=>row.quantity=300);
          data.draft.unitWeights.forEach(row=>row.tonsPerPiece=0.1);
          const tunnel={belong_base:'甲',production_unit:'一车间',tunnel_no:'T1',series:'系列',standard_daily_output_pc:100,standard_daily_output_ton:10};
          const sources={tunnels:[tunnel],sku_capacity:[],transfers:[]};
          for(const product of data.draft.products){
            const code=product.产品编码;
            product.产品名称='测试产品'+code;
            if(code!=='0')sources.sku_capacity.push({...tunnel,workshop:'一车间',material_code:code});
            sources.transfers.push({stat_period:'2026-12',target_base:'甲',material_code:code,transfer_tag:code==='0'?'ODM代工品':'自产品',series:Number(code)>1?'自产+OEM汤圆':'常规'});
          }
          sample.draft=data.draft;
          result=buildMpsWorkflow(data.draft,{sources},data.shipment,data.evaluation);
          window.renderStep('capacity');
        };
        window.renderStep('capacity');`,
    },
    plugins: [await mpsComputePlugin(process.env.MPS_MANAGE_SOURCE)],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('https://mps-odm.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="ap-app" data-step="capacity"><div class="ap-board"><div class="ap-board-body dc-page"><div id="root" class="wf-page" data-planning="true"></div></div></div></main>',
    }),
  );
  await page.goto('https://mps-odm.test/');
  for (const path of [
    'theme/tokens.css',
    'static/mps/source/vendor.css',
    'static/mps/source/layout.css',
    'static/mps/source/demand-confirmation.css',
    'static/mps/source/workflow.css',
  ]) {
    await page.addStyleTag({ content: await readFile(path, 'utf8') });
  }
  await page.addScriptTag({ content: output.outputFiles[0].text });
  for (const [name, demandColumn, expected] of [
    ['所选设备范围汇总', 2, '200'],
    ['设备范围产品占用', 1, '200'],
    ['设备范围明细', 6, '200'],
    ['基地需求与月总产能', 2, '200'],
    ['基地大类RCCP', 2, '200'],
    ['全年月度隧道利用率矩阵', 25, '155'],
  ]) {
    const table = page.getByRole('table', { name, exact: true });
    const footer = table.locator('tfoot tr').first();
    await expect(footer.getByRole('rowheader', { name: 'ODM外部供应' })).toBeVisible();
    const cells = await footer
      .locator('th, td')
      .evaluateAll((items) =>
        items.flatMap((item) => [item.textContent, ...Array(item.colSpan - 1).fill('')]),
      );
    if (name === '基地需求与月总产能') {
      assert.equal(cells[demandColumn], '200 吨 · 200 件');
    } else {
      assert.equal(cells[demandColumn], expected);
      assert.deepEqual(
        cells.filter(Boolean),
        name === '全年月度隧道利用率矩阵'
          ? ['ODM外部供应', expected]
          : ['ODM外部供应', expected, '200'],
      );
    }
    await expect(table.locator('tbody')).not.toContainText('ODM外部供应');
  }
  await expect(page.getByRole('table', { name: '外部供应需求', exact: true })).toContainText('200');
  await page.getByRole('button', { name: '甲 点心 系列明细' }).click();
  const series = page.getByRole('table', { name: 'RCCP系列明细', exact: true });
  await expect(series.locator('tfoot')).toContainText('200');
  await expect(series.locator('tbody')).not.toContainText('外供组');
  await page.getByLabel('产品查看层级', { exact: true }).selectOption('sku');
  const products = page.getByRole('table', { name: '设备范围产品占用', exact: true });
  await expect(products.locator('tfoot')).toContainText('200');
  await page.getByLabel('设备隧道', { exact: true }).selectOption('R');
  await expect(products.locator('tfoot')).toHaveCount(0);
  await page.getByLabel('设备隧道', { exact: true }).selectOption('');
  await expect(products.locator('tfoot')).toContainText('200');
  await page.evaluate(() => window.renderStep('capacity', { search: '2' }));
  await expect(products.locator('tfoot')).toContainText('100');
  await page.evaluate(() => window.renderStep('capacity'));
  await expect(products.locator('tfoot')).toContainText('200');
  const scopeDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载设备范围与产品占用', exact: true }).click();
  const scopeBook = XLSX.read(await readFile(await (await scopeDownload).path()), {
    type: 'buffer',
  });
  for (const [sheet, label] of [
    ['产品占用', '名称'],
    ['设备范围', '基地'],
  ]) {
    const summary = XLSX.utils
      .sheet_to_json(scopeBook.Sheets[sheet], { defval: '' })
      .find((row) => row[label] === 'ODM外部供应');
    assert.equal(summary[label], 'ODM外部供应');
    assert.equal(summary.总需求吨数, 200);
    assert.equal(summary.隧道利用率, '');
    assert.equal(summary.月产能吨数 ?? summary.范围月产能吨数, '');
  }
  await page.getByRole('button', { name: '导出产能评估报告', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ODM默认计划到货', exact: true })).toBeVisible();
  await expect(
    page.getByText('ODM默认供给，实际供方待确认', { exact: true }).first(),
  ).toBeVisible();
  const schedules = page.getByRole('table', { name: 'ODM供方SKU月度默认计划' });
  await expect(
    schedules.getByRole('columnheader', { name: '产品名称', exact: true }),
  ).toBeVisible();
  await expect(schedules).toContainText('产品A');
  await expect(schedules.getByRole('cell', { name: '90', exact: true }).first()).toBeVisible();
  await page.evaluate(() => window.renderStep('capacity', { month: '2026-11' }));
  const zeroSchedule = schedules.getByRole('row').filter({ hasText: '无计划到货' });
  await expect(zeroSchedule).toBeVisible();
  assert.deepEqual((await zeroSchedule.locator('td').allTextContents()).slice(-2), ['0', '0']);
  await expect(page.getByRole('heading', { name: /1 项需求已按 0 计算/ })).toBeVisible();
  await expect(page.getByRole('table', { name: '年度评估缺项' })).toContainText('按 0 计算');
  const annualMatrix = page.getByRole('table', { name: '全年月度隧道利用率矩阵' });
  await expect(annualMatrix.locator('tbody tr').first().locator('td').nth(9)).toHaveText('0.0%');
  await page.evaluate(() => window.renderStep('capacity'));
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出求解结果', exact: true }).click();
  await page.getByRole('button', { name: '导出ODM默认计划到货', exact: true }).click();
  const downloads = await page.evaluate(() => window.downloads);
  const capacityExport = downloads.find((item) => item.name.endsWith('产能评估报告.csv'));
  const exportedOdm = capacityExport.rows.filter((row) => row.基地 === 'ODM外部供应');
  assert.equal(exportedOdm.find((row) => row.月份 === '2026-12').ODM需求吨数, 200);
  assert.ok(exportedOdm.every((row) => row.隧道利用率 == null && row.月产能 == null));
  const workbook = XLSX.read(await readFile(await (await download).path()), { type: 'buffer' });
  const solve = XLSX.utils.sheet_to_json(workbook.Sheets['求解结果'], { defval: '' });
  const row = solve.find((item) => item.月份 === '2026-12' && String(item.产品编码) === '0');
  assert.equal(row.内部实际排产量, 0);
  assert.ok(Math.abs(row.ODM默认计划到货量 - 90) < 1e-8);
  assert.ok(Math.abs(row.实际期末库存 - 20) < 1e-8);
  assert.equal(row.历史源数量, 1);
  assert.equal(row.替换系数, '');
  assert.equal(row.历史合计数量, 1);
  assert.equal(row.自身历史源数量, 1);
  assert.match(row.ODM估算说明, /默认估算/);
  const arrivals = downloads.find((item) => item.name.endsWith('ODM默认计划到货.csv'));
  assert.equal(arrivals.rows.find((item) => item.产品编码 === '0')['产品名称'], '产品A');
  const receipt = arrivals.rows.filter((item) => item.月份 === '2026-12' && item.产品编码 === '0');
  assert.equal(receipt.length, 1);
  assert.ok(Math.abs(receipt[0]['默认计划到货量（件）'] - 90) < 1e-8);
  assert.match(receipt[0].说明, /未验证/);
  await page.evaluate(() => window.renderStep('report'));
  const balance = page.getByRole('table', { name: '产销存汇总', exact: true });
  const arrivalColumn = balance.getByRole('columnheader', {
    name: 'ODM默认计划到货量',
    exact: true,
  });
  await expect(arrivalColumn).toBeVisible();
  const arrivalIndex = await arrivalColumn.evaluate((header) => header.cellIndex);
  const national = balance
    .getByRole('row')
    .filter({ hasText: /26-12.*全国/ })
    .first();
  await expect(national.getByRole('cell').nth(arrivalIndex)).toHaveText('190');
  await page.evaluate(() => window.mixed());
  const summary = page.getByRole('table', { name: '所选设备范围汇总', exact: true });
  const toggles = summary.getByRole('button');
  await expect(toggles).toHaveText(['ODM外部供应', 'OEM外部需求']);
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(summary.locator('tfoot > tr').nth(1)).toContainText('190');
  await expect(summary.locator('tfoot > tr').nth(1).locator('td').nth(1)).toHaveText('19');
  await toggles.nth(1).press('Enter');
  const details = summary.getByRole('table', { name: 'OEM外部需求明细', exact: true });
  await expect(details.locator('tbody tr')).toHaveCount(28);
  await expect(details).toContainText('测试产品29');
  await expect(details).toContainText('甲 / 一车间 / T1');
  await toggles.first().click();
  await expect(
    summary.getByRole('table', { name: 'ODM外部供应明细' }).locator('tbody tr'),
  ).toHaveCount(1);
  await toggles.nth(1).press('Space');
  await expect(details).toHaveCount(0);
  const mixedDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载设备范围与产品占用', exact: true }).click();
  const mixedBook = XLSX.read(await readFile(await (await mixedDownload).path()), {
    type: 'buffer',
  });
  const checkExternal = (book) => {
    const rows = XLSX.utils.sheet_to_json(book.Sheets['OEM外部需求明细']);
    assert.equal(rows.length, 28);
    assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.需求件数, 0) - 190) < 1e-7);
    assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.需求吨数, 0) - 19) < 1e-7);
    assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.转OEM净需求件数, 0) - 190) < 1e-6);
    assert.equal(XLSX.utils.sheet_to_json(book.Sheets['ODM外部供应明细']).length, 1);
  };
  checkExternal(mixedBook);
  await page.getByRole('button', { name: '导出产能评估报告', exact: true }).click();
  const csv = await page.evaluate(() => window.downloads.at(-1));
  assert.equal(
    csv.rows.filter(
      (row) =>
        row.供给方式 === 'OEM外部需求' && row.记录类型 === '外供明细' && row.月份 === '2026-12',
    ).length,
    28,
  );
  await page.evaluate(() => window.renderStep('report'));
  const report = page.getByRole('table', { name: '外部供应需求', exact: true });
  await expect(report.getByRole('button')).toHaveText(['ODM外部供应', 'OEM外部需求']);
  await report.getByRole('button', { name: 'OEM外部需求' }).click();
  await expect(
    report.getByRole('table', { name: 'OEM外部需求明细' }).locator('tbody tr'),
  ).toHaveCount(28);
  await page.getByRole('button', { name: '下载产销存分层汇总及明细' }).click();
  await page.locator('.ap-app').evaluate((el) => (el.dataset.step = 'report'));
  const scroll = report.getByRole('region', { name: 'OEM外部需求明细滚动区' });
  for (const width of [1280, 680, 520]) {
    await page.setViewportSize({ width, height: 900 });
    await scroll.focus();
    await expect(scroll).toBeFocused();
    const bounds = await scroll.evaluate((el) => {
      const visible =
        el.querySelector('thead th:nth-child(4)').getBoundingClientRect().right <=
        el.getBoundingClientRect().right;
      el.scrollTop = el.scrollHeight;
      el.scrollLeft = el.scrollWidth;
      const cell = el.querySelector('tbody tr:last-child td:last-child');
      const rect = cell.getBoundingClientRect(),
        box = el.getBoundingClientRect();
      const result = {
        width: el.clientWidth,
        visible,
        reachable: rect.bottom <= box.bottom + 1 && rect.right <= box.right + 1,
      };
      el.scrollTop = 0;
      el.scrollLeft = 0;
      return result;
    });
    assert.ok(bounds.width > 0 && bounds.width <= width);
    assert.ok(bounds.reachable);
    assert.ok(bounds.visible);
    if (process.env.MPS_EXTERNAL_EVIDENCE)
      await report.screenshot({
        path: process.env.MPS_EXTERNAL_EVIDENCE + '/report-' + width + '.png',
      });
  }
  const exported = await page.evaluate(() => window.downloads.at(-1));
  const total = exported.rows.find(
    (row) => row.月份 === '2026-12' && row.基地 === '全国' && row.粒度 === '合计',
  );
  assert.ok(Math.abs(total.OEM需求件数 - 190) < 1e-6);
  assert.ok(Math.abs(total.转OEM净需求吨数 - 19) < 1e-6);
  assert.equal(total.ODM需求件数, 10);
  const reportDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出产销存结果', exact: true }).click();
  checkExternal(XLSX.read(await readFile(await (await reportDownload).path()), { type: 'buffer' }));
  await page.evaluate(() => window.renderStep('report', { search: '测试产品29' }));
  await expect(report.getByRole('button')).toHaveText(['OEM外部需求']);
  await expect(
    report.getByRole('table', { name: 'OEM外部需求明细' }).locator('tbody tr'),
  ).toHaveCount(1);
});
