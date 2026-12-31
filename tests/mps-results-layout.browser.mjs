import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

const output = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {createEvaluationOverview} from './static/mps/source/evaluation-view.js';
    import {createTablePresentation} from './static/mps/source/table-presentation.js';
    import {createConstraintPanel} from './static/mps/source/constraint-view.js';
    import {createCapacityScopeView} from './static/mps/source/capacity-scope-view.js';
    import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
    import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
    const h=React.createElement,root=createRoot(document.getElementById('root'));
    const table=(name,columns,rows)=>h('div',null,h('table',{'aria-label':name},h('thead',null,h('tr',null,...columns.map((c,i)=>h('th',{key:i},c)))),h('tbody',null,...rows.map((r,i)=>h('tr',{key:i},...r.map((v,j)=>h('td',{key:j},v)))))));
    const card=(title,body,actions)=>h('section',{'aria-label':title},h('h2',null,title),actions,body);
    const Dialog=({title,children,footer,close,className=''})=>{const ref=React.useRef();React.useLayoutEffect(()=>{ref.current.showModal()},[]);return h('dialog',{ref,'aria-label':title,className:'dc-dialog '+className},h('header',{className:'dc-dialog-head'},h('h2',null,title),h('button',{onClick:close},'关闭')),h('div',{className:'dc-dialog-body'},h('div',{className:'dc-dialog-content'},children)),h('footer',{className:'dc-dialog-footer'},footer));};
    const Constraints=createConstraintPanel(React,{Dialog});
    const Scope=createCapacityScopeView(React);
    const sample=workflowPerformanceInput(61);sample.draft.resources=[];sample.draft.resourceAssignments=[];
    const result=buildMpsWorkflow(sample.draft,sample.relations,sample.shipment,sample.evaluation);
    window.showConstraints=()=>root.render(h(Constraints,{draft:sample.draft,result,update:(v)=>window.saved=v,bases:['甲'],table,card,previewRules:()=>result}));
    const Evaluation=createEvaluationOverview(React,{Dialog,downloadCsv(){}});
    const {Provider}=createTablePresentation(React);
    import {createStepViewState} from './static/mps/source/step-view-state.js';
    const view=createStepViewState();
    const [first,second,third]=result.plan.months;
    const gapRow=(month,base,category,code,demand,unfulfilled)=>({
      ...result.plan.rows[0],id:[month,base,code].join('/'),month,base,category,code,name:category+code,
      demand,unfulfilled,fulfilledDemand:unfulfilled===null?null:Math.max(0,demand-unfulfilled),
      planMissing:unfulfilled===null?['待补']:[],reportMissing:[],reportIssueKinds:[],
    });
    const gapRows=[
      gapRow(first,'郑州','汤圆','A',100,30),gapRow(first,'西南','汤圆','A',50,0),
      gapRow(first,'郑州','水饺','B',10,null),
      ...Array.from({length:26},(_,i)=>gapRow(second,'郑州','汤圆',String(i),10,2)),
      gapRow(third,'郑州','水饺','B',0,0),
    ];
    const gapPlan={...result.plan,rows:gapRows,reportIssues:[],allocations:[
      {rowId:gapRows[0].id,base:'遂平',month:first,code:'A',quantity:10},
    ]};
    window.showGaps=(filters={})=>root.render(h(Provider,{draft:sample.draft},h(Evaluation,{
      step:'report',view,draft:sample.draft,currentEvaluation:{at:'验收',result:{...result,plan:gapPlan}},
      filters,table,card,numberText:String,
    })));
    window.showEvaluation=()=>{
      result.plan.rows.forEach(row=>{row.planMissing=[];row.reportIssueKinds=[];row.unfulfilled=0});
      const rows=result.plan.rows.filter(row=>row.month==='2026-12');
      rows[0].safetyDaysSource='missing-turnover-days-zero';
      rows[0].planMissing=['缺来源'];rows[0].reportMissing=['缺来源'];rows[0].unfulfilled=2;rows[1].unfulfilled=3;
      rows[0].reportIssueKinds=['缺产线产能'];rows[2].reportIssueKinds=['缺产线产能'];
      result.plan.rows.push({...rows[0],id:'duplicate',planMissing:[],reportMissing:[],unfulfilled:0,reportIssueKinds:['非阻断提示']});
      result.plan.reportIssues=[rows[0],rows[2]].map(row=>({...row,kind:'缺产线产能',reason:'待补产能',sourceTable:'离线样本',sourceFields:'产能'}));
      root.render(h(Provider,{draft:sample.draft},h(Evaluation,{step:'report',draft:sample.draft,currentEvaluation:{at:'验收',result},filters:{month:'2026-12',onlyMissing:true},table,card,numberText:v=>v??'待补'})));
    };
    window.showReport=(stale=false)=>{
      const original=result.plan.rows[0];
      const month=original.month;
      const row={...original,base:'所选基地',category:'入选',month,planMissing:[],demand:0,unfulfilled:0,fulfilledDemand:0,reportIssueKinds:['待核']};
      const issues=Array.from({length:201},(_,i)=>({...row,kind:'待核',reason:'证据'+i+'<img src=x onerror=alert(1)>',sourceTable:'测试表',sourceFields:'测试字段'}));
      const rows=[row,{...row,base:'其他基地'},{...row,category:'其他大类',code:'跳过大类'},{...row,month:'2030-01',code:'跳过月份'}];
      const plan={...result.plan,rows,allocations:[],reportIssues:[...issues,{...row,kind:'另一个分类',reason:'其他原因'},{...rows[1],kind:'待核',reason:'其他基地证据'}]};
      const draft={...sample.draft,name:'</title><script>bad()</script>'};
      root.render(h(Provider,{draft},h(Evaluation,{step:'report',draft,currentEvaluation:{at:'测试时间',result:{...result,plan}},stale,filters:{month,base:row.base,category:row.category},table,card,numberText:v=>v??'待补'})));
    };
    window.showFactory=()=>{
      const input=workflowPerformanceInput(1);
      input.draft.resources=[];input.draft.resourceAssignments=[];
      const product={material_code:'0',target_base:'甲',transfer_tag:'ODM代工品',stat_period:input.draft.month};
      const line={belong_base:'ODM',production_category:'ODM',tunnel_no:'ODM'};
      const relations={sources:{products:[product],transfers:[product],sku_capacity:[{...line,material_code:'0',workshop:'ODM代工'}],tunnels:[{...line,production_unit:'ODM代工'}]}};
      const calculated=buildMpsWorkflow(input.draft,relations,input.shipment,input.evaluation);
      root.render(h(Provider,{draft:input.draft},h(Evaluation,{step:'report',draft:input.draft,currentEvaluation:{at:'验收',result:calculated},filters:{},table,card,numberText:v=>v??'待补'})));
    };
    window.showScope=()=>root.render(h(Scope,{plan:result.plan,month:'2026-12',filters:{},isDelisted:()=>false,active:true,table,card,numberText:v=>v??'待补'}));
  `,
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
  const page = await browser.newPage({ viewport: { width: 680, height: 900 } });
  await page.route('https://mps-results.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main class="wf-page dc-page"><div id="root"></div></main>',
    }),
  );
  await page.goto('https://mps-results.test/');
  await page.addStyleTag({ content: await readFile('theme/tokens.css', 'utf8') });
  for (const name of ['vendor.css', 'layout.css', 'demand-confirmation.css', 'workflow.css'])
    await page.addStyleTag({ content: await readFile('static/mps/source/' + name, 'utf8') });
  await page.addScriptTag({ content: output.outputFiles[0].text });
  return page;
}
test('约束按规则、适用范围和时间组织，核对值按月并列，修正后清除错误', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showConstraints());
  await page.getByRole('button', { name: '新增约束', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新增约束', exact: true });
  await expect(dialog.getByRole('group', { name: '规则设置', exact: true })).toBeVisible();
  await expect(dialog.getByRole('group', { name: '适用范围', exact: true })).toBeVisible();
  await expect(dialog.getByRole('group', { name: '生效时间', exact: true })).toBeVisible();
  await expect(dialog.getByLabel('生效月份', { exact: true })).toHaveAttribute('type', 'text');
  await expect(dialog.getByLabel('生效至（留空为长期）', { exact: true })).toHaveAttribute(
    'placeholder',
    '长期有效',
  );
  await dialog.getByLabel('生效至（留空为长期）', { exact: true }).fill('2027-02');
  await dialog.getByLabel('生效至（留空为长期）', { exact: true }).fill('');
  await dialog.getByLabel('约束内容', { exact: true }).focus();
  await expect(dialog.getByLabel('生效至（留空为长期）', { exact: true })).toHaveValue('');
  const amount = await dialog.getByLabel('规则参数', { exact: true }).boundingBox();
  const strength = await dialog.getByLabel('约束强度', { exact: true }).boundingBox();
  assert.ok(Math.abs(amount.y - strength.y) < 3);
  await dialog.getByRole('button', { name: '保存约束', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('请填写约束内容');
  await dialog.getByLabel('约束内容', { exact: true }).fill('核对测试');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByLabel('规则类型', { exact: true }).selectOption('transfer-limit');
  await expect(dialog.getByRole('table', { name: '方案核对输入' }).locator('tbody tr')).toHaveCount(
    3,
  );
  for (const width of [1280, 680, 520]) {
    await page.setViewportSize({ width, height: 900 });
    for (const kind of [
      'inventory-days',
      'resource-unavailable',
      'production-days',
      'self-only',
      'transfer-limit',
      'cost-limit',
      'lead-days',
    ]) {
      await dialog.getByLabel('规则类型', { exact: true }).selectOption(kind);
      const bounds = await dialog.boundingBox();
      assert.ok(bounds.width <= width && bounds.x >= 0);
      assert.equal(
        await dialog
          .locator('.wf-rule-editor')
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
        true,
      );
      if (kind === 'transfer-limit') {
        for (const month of ['2026-12', '2027-01', '2027-02']) {
          const amount = dialog.getByLabel(month + ' 方案核对值', { exact: true });
          const source = dialog.getByLabel(month + ' 核对来源', { exact: true });
          await amount.fill('2');
          await source.fill('核对依据');
          const a = await amount.boundingBox(),
            b = await source.boundingBox();
          assert.ok(b.x - a.x - a.width >= 7, '数值和依据输入框至少间隔7px');
          await expect(amount).toHaveValue('2');
          await expect(source).toHaveValue('核对依据');
        }
      }
      if (process.env.MPS_RESULTS_SHOTS && ['inventory-days', 'transfer-limit'].includes(kind)) {
        await mkdir(process.env.MPS_RESULTS_SHOTS, { recursive: true });
        await dialog.screenshot({
          path: process.env.MPS_RESULTS_SHOTS + '/' + kind + '-' + width + '.png',
        });
      }
    }
  }
  await dialog.getByLabel('规则类型', { exact: true }).selectOption('transfer-limit');
  await dialog.getByLabel('规则参数', { exact: true }).fill('0');
  await dialog.getByLabel('2026-12 方案核对值', { exact: true }).fill('0');
  await dialog.getByRole('button', { name: '保存约束', exact: true }).click();
  const saved = await page.evaluate(() => window.saved.constraints.rules.local.at(-1));
  assert.equal(saved.effect.value, 0);
  assert.equal(saved.strength, '硬');
  assert.equal(saved.until, '');
  assert.equal(saved.observations.find((row) => row.month === '2026-12').value, 0);
});
test('无设备关联需求折叠时不挂载，展开后每页25条并保留总量', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showScope());
  const details = page
    .locator('details')
    .filter({ has: page.locator('summary').filter({ hasText: '无设备关联需求' }) });
  await expect(details).toHaveCount(1);
  const table = page.getByRole('table', { name: '无设备关联需求', exact: true });
  await expect(table).toHaveCount(0);
  await details.locator('summary').click();
  await expect(table.locator('tbody tr')).toHaveCount(25);
  await expect(details.getByRole('status')).toHaveText('第1/3页 · 共61条');
  await details.getByRole('button', { name: '无设备关联需求下一页', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(25);
  await expect(details.getByRole('status')).toHaveText('第2/3页 · 共61条');
  await details.locator('summary').click();
  await expect(table).toHaveCount(0);
  await details.locator('summary').click();
  await expect(details.getByRole('status')).toHaveText('第2/3页 · 共61条');
});

test('异常分类总数去重，数量可打开对应明细并保留月份范围', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showEvaluation());
  const summary = page.getByRole('group', { name: '当前筛选的异常单品月份' });
  await expect(summary).toContainText('异常合计 3');
  await expect(summary.getByRole('button', { name: '未评估 1', exact: true })).toBeVisible();
  await expect(summary.getByRole('button', { name: '报表问题 2', exact: true })).toBeVisible();
  await summary.getByRole('button', { name: '未评估 1', exact: true }).click();
  await expect(page.getByRole('table', { name: '异常单品明细', exact: true })).toContainText(
    '缺来源',
  );
  await summary.getByRole('button', { name: '供应不足 2', exact: true }).click();
  const details = page.getByRole('table', { name: '异常单品明细', exact: true });
  await expect(details.locator('tbody tr')).toHaveCount(2);
  await expect(details).toContainText('2026-12');
  await page.getByRole('button', { name: '返回异常分类', exact: true }).click();
  await expect(summary.getByRole('button', { name: '供应不足 2', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '缺产线产能 2', exact: true }).click();
  await expect(page.getByLabel('问题分类筛选', { exact: true })).toHaveValue('缺产线产能');
  await expect(
    page.getByRole('table', { name: '分类问题明细', exact: true }).locator('tbody tr'),
  ).toHaveCount(2);
});

test('周转待补说明位于结果状态内，与整轮结果相邻', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showEvaluation());
  const status = page.getByRole('region', { name: '产销存报告 · 结果状态', exact: true });
  await expect(status.getByRole('button', { name: /周转待补/ })).toBeVisible();
});

test('离线报告保留全部筛选证据，区分零值与待补，过期后禁止下载', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showReport());
  const board = page.locator('.mps-board');
  await expect(board.locator('.board-month strong')).toHaveText('0');
  await expect(board).not.toContainText('其他基地');
  const problems = page.getByRole('region', { name: '问题分类与补充清单' });
  await problems.getByRole('button', { name: /待核.*201/ }).click();
  const button = page.getByRole('button', { name: '下载报告', exact: true });
  const waiting = page.waitForEvent('download');
  await button.click();
  const file = await waiting;
  const html = await readFile(await file.path(), 'utf8');
  assert.doesNotMatch(html, /<script|<img|其他基地|其他原因|跳过大类|跳过月份/);
  assert.match(html, /证据200&lt;img/);
  assert.match(html, /源表 测试表/);
  assert.match(html, /字段 测试字段/);
  assert.equal(html.match(/证据\d+&lt;/g).length, 201);
  await page.evaluate(() => window.showReport(true));
  await expect(button).toBeDisabled();
});

test('第七步按大类跨基地下钻，切月重置分页，回退保留月份并恢复焦点', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showGaps());
  const card = page.getByRole('region', { name: '缺口分布', exact: true });
  const entry = card.getByRole('button', { name: /汤圆，按大类/ });
  const back = card.getByRole('button', { name: '返回缺口分布' });
  const rows = card.getByRole('table', { name: '缺口明细' }).locator('tbody tr');
  await expect(card).toContainText('需求 160');
  await expect(card).toContainText('含 1 条待补');
  await expect(card.getByRole('button', { name: /遂平/ })).toHaveCount(0);
  await expect(entry).toHaveAttribute('aria-description', '需求 150，未满足 30，未满足率 20.0%');
  await entry.press('Enter');
  await expect(back).toBeFocused();
  await expect(card).toContainText('全国 · 汤圆');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('td')).toHaveText([
    '郑州',
    'A',
    '30',
    '30.0%',
    '100',
    '70',
    '汤圆',
    '汤圆A',
  ]);
  await expect(rows.last()).toContainText('西南');
  await card.getByRole('button', { name: '2027-01' }).click();
  await expect(card).toContainText('未满足 52');
  await expect(rows).toHaveCount(25);
  await card.getByRole('button', { name: '下一页' }).click();
  await expect(rows).toHaveCount(1);
  await back.press('Space');
  await expect(entry).toBeFocused();
  await expect(card.getByRole('button', { name: '2027-01' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await entry.click();
  await card.getByRole('button', { name: '2027-02' }).click();
  await expect(card.getByRole('status')).toContainText('暂无');
  await expect(rows).toHaveCount(0);
  await back.click();
  await expect(card.getByRole('button', { name: /水饺，按大类/ })).toHaveAttribute(
    'aria-description',
    '需求 0，未满足 0，未满足率 —',
  );
});

test('基地入口与大类入口使用同一组筛选后的需求行，缺量和无匹配分别显示', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showGaps({ month: '2026-12', base: '郑州' }));
  const card = page.getByRole('region', { name: '缺口分布', exact: true });
  await card.getByRole('button', { name: /郑州，按基地/ }).click();
  await expect(card.locator('tbody tr')).toHaveCount(2);
  await expect(card.locator('tbody')).toContainText('待补');
  await page.evaluate(() => window.showGaps({ base: '西南', category: '汤圆', search: 'A' }));
  await expect(card).toContainText('需求 50');
  await card.getByRole('button', { name: /汤圆，按大类/ }).click();
  await expect(card).toContainText('西南 · 汤圆');
  await expect(card.locator('tbody tr')).toHaveCount(1);
  await expect(card.locator('tbody tr')).toContainText('0.0%');
  await page.evaluate(() => window.showGaps({ onlyMissing: true, category: '汤圆' }));
  await expect(card).toContainText('需求 100');
  await page.evaluate(() => window.showGaps({ search: '无匹配' }));
  await expect(card.getByRole('status')).toContainText('暂无');
  await expect(card.getByRole('button', { name: /按大类|按基地/ })).toHaveCount(0);
});

test('分厂计划独立查看全国内部排产和当前筛选，保留缺项并支持返回', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showEvaluation());
  await page.getByRole('button', { name: '分厂计划', exact: true }).click();
  await expect(page.getByRole('table', { name: '全国计划总量' })).toContainText('内部实际排产');
  const detail = page.getByRole('table', { name: '分厂计划明细' });
  await expect(detail).toContainText('第四周日均');
  await expect(detail).toContainText('待补');
  await page.locator('summary').filter({ hasText: '分厂与基地小计' }).click();
  await expect(page.getByRole('table', { name: '分厂与基地小计' })).toContainText('基地合计');
  await page.getByRole('button', { name: '产销存汇总', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.getByRole('button', { name: '分厂计划', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

test('当月主数据随本轮求解进入报告，后两个月保留复算提示', async (t) => {
  const page = await pageFor(t);
  await page.evaluate(() => window.showFactory());
  await page.getByRole('button', { name: '分厂计划', exact: true }).click();
  const national = page.getByRole('table', { name: '全国计划总量' });
  await expect(national.locator('tbody tr').first().locator('td').nth(3)).toHaveText('100');
  await expect(national.locator('tbody tr').filter({ hasText: '更新后复算' })).toHaveCount(2);
  const detail = page.getByRole('table', { name: '分厂计划明细' });
  await expect(detail.locator('tbody tr').filter({ hasText: 'ODM代工' })).toHaveCount(1);
  const columns = await detail.locator('thead th').allTextContents();
  for (const field of ['日均计划', '第一周日均计划', '第四周日均计划']) {
    assert.ok(columns.includes(field));
    await expect(
      detail
        .locator('tbody tr')
        .filter({ hasText: 'ODM代工' })
        .locator('td')
        .nth(columns.indexOf(field)),
    ).toHaveText('待补');
  }
  await page.getByRole('button', { name: '产销存汇总', exact: true }).click();
  await page.getByRole('button', { name: '分厂计划', exact: true }).click();
  await expect(detail.locator('tbody tr').filter({ hasText: 'ODM代工' })).toHaveCount(1);
  await page.locator('summary').filter({ hasText: '代工需求核对' }).click();
  await expect(page.getByRole('table', { name: '代工需求核对' })).toContainText(
    '当月 ODM 与产线匹配',
  );
});
