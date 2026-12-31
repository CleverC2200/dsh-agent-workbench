import test from 'node:test';
import { monthlyExportChecks } from './helpers/monthly-export-checks.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { readFile } from './helpers/prepared-assets.mjs';
import * as XLSX from 'xlsx-republish';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import React,{useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import i18next from 'i18next';
import zh from './src/workbench/original/zh-CN.json';
import {RegionalApprovalResubmitDialog} from './src/workbench/original/workbenches/regionalApproval/RegionalApprovalResubmitDialog.tsx';
import {reportBatchFixture} from './tests/helpers/sales-plan-report.mjs';
import Workbench from './src/workbench/original/workbenches/regionalApproval/RegionalApprovalWorkbench.tsx';
import {WorkbenchHostProvider} from './src/workbench/original/bridge.ts';
import {salesPlanDraftSnapshot} from './src/workbench/original/workbenches/regionalApproval/models/salesPlanLocalDraftModel.ts';
const i18n=i18next.createInstance();
await i18n.init({lng:'zh-CN',resources:{'zh-CN':{translation:{common:zh}}},interpolation:{escapeValue:false}});
const overviewFixture=new URL(location.href).searchParams.get('overviewFixture');
const rowCount=Number(new URL(location.href).searchParams.get('fixtureRows')??3);
const batchRoles=new URL(location.href).searchParams.has('batchRoles');
const rows=Array.from({length:rowCount},(_,index)=>index+1).map(n=>({planId:'p'+n,versionId:'v'+n,seq:1,periodId:'period',planTypeCode:'Y',orderType:'M',dealerCode:'d'+n,dealerName:'客户'+n,orgCode:'org'+n,orgName:'销售组'+n,areaCode:'area'+n,areaName:'大区'+n,provinceCode:'province'+n,provinceName:'省区'+n,baseName:'基地'+n,status:batchRoles?[1,4,3][n-1]:1,updatedAt:'2026-10-'+String(31-n).padStart(2,'0'),currentQty:'20',currentAmount:'200',targetQty:'0',targetAmount:'400',skuCount:1}));
window.coverageCalls={sku:[],detail:[],draft:0,draftWrite:0,model:0,write:0};
window.batchActions=[];
window.exportBehavior='normal';
window.fixtureRows=rows;
window.localDrafts=JSON.parse(localStorage.getItem('coverage-host-drafts')??'{}');
window.exportMonths=[];
window.exportReads=[];
window.exportReleases=[];
const sku=(versionId)=>({id:'s'+versionId,versionId,skuCode:'sku'+versionId,productCategName:'汤圆',skuName:'汤圆',qty:'20',amt:'200',baseQty:'10',amtBase:'100',price:'10',regionConfirmedQty:null,regionConfirmedAmount:null,provinceConfirmedQty:null,provinceConfirmedAmount:null,areaConfirmedQty:null,areaConfirmedAmount:null,categoryConfirmedQty:null,categoryConfirmedAmount:null});
const detailFor=row=>({currentVersion:{...row,id:row.versionId,effective:true},skus:[sku(row.versionId)],versions:[],logs:[]});
if(batchRoles){
 const row=rows[1];
 window.localDrafts[row.versionId]={planId:row.planId,versionId:row.versionId,status:row.status,role:'region',sourceSnapshot:salesPlanDraftSnapshot(row,detailFor(row)),adjustments:[{skuCode:'skuv2',adjustQty:'6'}],remark:''};
}
const forbid=async()=>{window.coverageCalls.write++;throw Error('fixture write forbidden')};
const noop=()=>{};
function App(){
 const [mode,setMode]=useState('limited');
 const [submissionItems,setSubmissionItems]=useState();
 const [submissionRefreshRequest,setSubmissionRefreshRequest]=useState();
 const salesPlan=useMemo(()=>({
  approvalRoles:{invoke:async()=>{
    window.roleReads=(window.roleReads??0)+1;
    return {roles:['region','province','area','category'].map(name=>({code:'sales_plan_'+name+'_approver'}))}
  }},
  periods:{invoke:async(q)=>{
    if(window.reconnectCase&&!window.periodFailed){
      window.periodFailed=true;
      throw Error('GEA_NETWORK_ERROR')
    }
    if(q.pageSize===200)window.exportMonths.push(q.periodMonth);
    const records=[{periodId:'period',periodMonth:'2026-10',planTypeCode:'Y',status:'OPEN'},{periodId:'empty',periodMonth:'2027-01',planTypeCode:'Y',status:'OPEN'}].filter(p=>!q.periodMonth||p.periodMonth===q.periodMonth);
    return {records,total:records.length,size:100,current:1,pages:1}
  }},
  list:{invoke:async(q)=>{if(q.forReport)window.exportProbe?.('list',q.orderType);const records=q?.periodId==='empty'||q?.orderType==='Z'?[]:q?.status===undefined?rows:rows.filter(row=>row.status===q.status);return {records,total:records.length,size:q?.pageSize??200,current:q?.pageNo??1,pages:records.length?1:0}}},
  detail:{invoke:async({planId})=>{window.coverageCalls.detail.push(planId);return detailFor(rows.find(row=>row.planId===planId));}},
  draft:{invoke:async(query)=>{window.coverageCalls.draft++;if(query.draft){window.coverageCalls.draftWrite++;window.localDrafts[query.versionId]=query.draft;}return {draft:window.localDrafts[query.versionId]??null}}},
  versions:{invoke:async()=>[]},logs:{invoke:async()=>[]},compare:{invoke:async()=>[]},
  skuQuotes:{invoke:async({skuCodes})=>skuCodes.filter(code=>code==='10004778').map(skuCode=>({skuCode,skuName:'新增测试商品',productCategName:'汤圆',price:localStorage.getItem('coverage-latest-price')??'295.00'}))},
  reportFacts:{invoke:async({planId,versionId,resolveAreaName})=>{
    window.exportProbe?.('facts',versionId);
    if(window.exportBehavior==='restricted'&&versionId==='v2')throw Object.assign(Error('ROW_SCOPE_DENIED'),{name:'BackendHttpError',status:502,code:'ROW_SCOPE_DENIED'});
    return {planId,versionId,month:'2026-10',...(resolveAreaName?{fallbackAreaName:'补查大区'}:{}),rows:window.exportBehavior==='unread-facts'?[]:[sku(versionId).skuCode,...(window.exportBehavior==='added-at-province'?['10004778']:[])].map(skuCode=>({skuCode,grading:'FACTORY_WH',inventoryOrganization:versionId==='v1'?'补查库存组织':'总部库存',customerType:'经销商',customerGroup:'组',materialGroupCode:'0001',materialGroupName:'组'}))};
  }},
  versionSkus:{invoke:async({versionId,signal})=>{
   signal?.throwIfAborted();window.coverageCalls.sku.push({versionId,mode});
   window.exportProbe?.('details',versionId);
   const behavior=window.exportBehavior;
   if(behavior!=='normal'){
    const read={versionId,behavior,aborted:false};window.exportReads.push(read);
    signal?.addEventListener('abort',()=>{read.aborted=true},{once:true});
    if(behavior==='held')return new Promise(resolve=>window.exportReleases.push(()=>resolve([sku(versionId)])));
    if(behavior==='partial'&&versionId==='v3')return [];
    if(behavior==='foreign'&&versionId==='v3')return [sku('foreign-version')];
    if(behavior==='failed'&&versionId==='v3')throw Error('fixture detail request failed');
    if(behavior==='all-denied'||(behavior==='restricted'&&versionId==='v3'))throw Object.assign(Error('SALES_PLAN_FORBIDDEN'),{name:'BackendHttpError',status:403,code:'SALES_PLAN_FORBIDDEN'});
    if(behavior==='added-at-province')return [{...sku(versionId),regionConfirmedQty:'20',regionConfirmedAmount:'200',provinceConfirmedQty:'20',provinceConfirmedAmount:'200'},{...sku(versionId),id:'added-'+versionId,skuCode:'10004778',baseQty:'0',corrBaseQty:null,qty:'0',amtBase:'0',amt:'0',price:'295.00',provinceConfirmedQty:'12',provinceConfirmedAmount:'3540.00'}];
    if(behavior==='precise')return [{...sku(versionId),qty:'9007199254740993.125',amt:'123456789012345.6789'}];
   }
   if(mode==='pending')return new Promise((resolve,reject)=>{window.rejectPending=()=>reject(Error('late cancelled read failure'))});
   if(mode==='limited'&&versionId==='v3')throw Object.assign(Error('本次销售只读额度已用完，未发出额外请求'),{code:'GEA_SALES_READONLY_LIMIT'});
   return [sku(versionId)];
  }},
  action:{invoke:batchRoles?async(command)=>{window.batchActions.push(command);throw Error('fixture action recorded');}:forbid},submit:{invoke:forbid}
 }),[mode]);
 const withProgress=row=>({...row,approvalProgress:{versionId:row.versionId,state:row.status===10?'APPROVED':'PENDING',nodes:['REGION','PROVINCE','AREA','CATEGORY'].map((r,i)=>({code:r+'_APPROVAL',state:row.status>i+1?'APPROVED':row.status===i+1?'PENDING':'NOT_REACHED'}))}});
 if(['lazy','missing','slowLogs','failedPlans','staleDirectory','logError'].includes(overviewFixture)){
   window.logRequests=[];
   window.cancelledLogs=[];
   const list=salesPlan.list;
   if(overviewFixture==='failedPlans')salesPlan.list={invoke:async q=>{
     if(q.forReport)throw Error('INCOMPLETE_PLAN_OVERVIEW');
     return list.invoke(q);
   }};
   salesPlan.authorizedDealers=async month=>({month,total:2,dealers:rows.slice(0,2).map(r=>({...r,dealerStatus:'启用'}))});
   if(overviewFixture==='staleDirectory')salesPlan.authorizedDealers=async()=>{throw Object.assign(Error('stale'),{code:'STALE_LOGIN'})};
   if(overviewFixture==='missing')salesPlan.authorizedDealers=async()=>{throw Object.assign(Error('blocked'),{code:'FIELD_NOT_PUBLISHED'})};
   salesPlan.logs={invoke:async({planId,signal})=>{
     const row=rows.find(r=>r.planId===planId);
     window.logRequests.push(planId);
     if(overviewFixture==='logError')throw Error('GEA_NETWORK_ERROR');
     if(overviewFixture==='slowLogs')await new Promise(resolve=>signal.addEventListener('abort',()=>{window.cancelledLogs.push(planId);resolve()},{once:true}));
     return [{planId,versionId:row.versionId,actionCode:'SUBMIT',fromStatus:0,toStatus:1}];
   }};
 }else if(overviewFixture==='mixed'){
   const list=salesPlan.list;
   salesPlan.list={invoke:async q=>{const page=await list.invoke(q);return q.forReport?{...page,records:page.records.map(withProgress)}:page}};

   salesPlan.authorizedDealers=async month=>({month,total:month==='2027-01'?0:rows.length,dealers:month==='2027-01'?[]:rows.map(r=>({...r,dealerStatus:'启用'}))});
 }else if(overviewFixture){
   const dealers=Array.from({length:414},(_,index)=>{
     const group=index<100?'郑州':index<300?'上海':'广州';
     return {dealerStatus:index%2?'启用':'解冻',dealerCode:'D'+String(index+1).padStart(3,'0'),dealerName:'测试客户 '+(index+1),baseName:group+'基地',areaName:group+'大区',provinceName:group+'省区',orgName:group+'区域'};
   });
   if(overviewFixture==='hierarchy')dealers.forEach((dealer,index)=>Object.assign(dealer,{
    baseName:index===413?'乙基地':'甲基地',areaName:'共享大区',provinceName:'同名省区',orgName:'组'+String(index%36).padStart(2,'0')
   }));
   if(overviewFixture==='regional'){
     dealers[331].monthlyTargetAmount='500.25';
     dealers[332].targetIssue='INVALID';
     dealers[316].monthlyTargetAmount='999.00';
   }
   const scopedDealers=overviewFixture==='regional'?dealers.slice(316,336):dealers;
   salesPlan.authorizedDealers=async (month,signal)=>{
     window.directoryReads=(window.directoryReads??0)+1;
     if(overviewFixture==='progressive')await new Promise(resolve=>{window.finishDirectory=resolve;signal.addEventListener('abort',resolve,{once:true})});
     return {month,total:scopedDealers.length,dealers:scopedDealers};
   };
   const list=salesPlan.list;
   salesPlan.list={invoke:async q=>{
     if(!q.forReport)return list.invoke(q);
     const records=dealers.slice(0,331).map((dealer,index)=>({...rows[0],...dealer,orgCode:dealer.orgName,provinceCode:dealer.provinceName,areaCode:dealer.areaName,planId:'P'+index,status:index<3?4:10}));
     records.push({...rows[0],dealerName:'清单外测试客户',status:10});
     const start=(q.pageNo-1)*q.pageSize;
     return {records:records.slice(start,start+q.pageSize).map(r=>q.forReport?withProgress(r):r),current:q.pageNo,total:records.length,pages:Math.ceil(records.length/q.pageSize),size:q.pageSize};
   }};
 }
 salesPlan.reportBatch=reportBatchFixture(salesPlan);
 const host=useMemo(()=>({salesPlan,modelInference:{invoke:async()=>{window.coverageCalls.model++;throw Error('fixture model forbidden')}}}),[salesPlan]);
 return <><button onClick={()=>setMode('complete')}>切换到完整读取的测试上下文</button><button onClick={()=>setMode('pending')}>切换到等待中的测试上下文</button><button onClick={()=>{rows[0].versionId='v1-new'}}>模拟后台计划换版</button><WorkbenchHostProvider value={host}><Workbench submissionRefreshRequest={submissionRefreshRequest} onSubmitBatch={setSubmissionItems} stateScope="coverage-test" t={i18n.t.bind(i18n)} onContextChange={noop} approvalStages={window.reconnectCase?[]:batchRoles?['region','category']:['region']} liveActionsEnabled={new URL(location.href).searchParams.has('fixtureAccess')}/></WorkbenchHostProvider>{submissionItems&&<RegionalApprovalResubmitDialog items={submissionItems} client={{...salesPlan,currentUser:{invoke:async()=>({id:'test',username:'test'})}}} connected t={i18n.t.bind(i18n)} onClose={()=>setSubmissionItems(undefined)} onRefresh={ids=>{setSubmissionItems(undefined);setSubmissionRefreshRequest(ids)}}/>}</>;
}
createRoot(document.getElementById('root')).render(<App/>);
`,
  },
  outfile: '/fixture/app.js',
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"test"' },
  loader: { '.svg': 'dataurl', '.png': 'dataurl' },
});

async function openWorkbench(
  t,
  fixtureRows = 3,
  fixtureAccess = false,
  batchRoles = false,
  overviewFixture = false,
  reconnect = false,
) {
  const assets = new Map(bundle.outputFiles.map((x) => [x.path.split(/[\\/]/).at(-1), x.text]));
  const server = createServer((req, res) => {
    const name = req.url.slice(1);
    if (assets.has(name)) {
      res.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'text/javascript');
      res.end(assets.get(name));
    } else {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        '<meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>',
      );
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.GEA_TEST_CHROMIUM,
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  let externalRequests = 0;
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(/^https?:\/\//, (route) => {
    if (new URL(route.request().url()).hostname !== '127.0.0.1') {
      externalRequests++;
      return route.abort();
    }
    return route.continue();
  });
  if (reconnect)
    await page.addInitScript(() => {
      window.reconnectCase = true;
    });
  await page.goto(
    `http://127.0.0.1:${server.address().port}?fixtureRows=${fixtureRows}${fixtureAccess ? '&fixtureAccess=1' : ''}${batchRoles ? '&batchRoles=1' : ''}${overviewFixture ? '&overviewFixture=' + overviewFixture : ''}`,
  );
  return { page, pageErrors, externalRequests: () => externalRequests };
}

monthlyExportChecks(openWorkbench);

test(
  'batch approval uses each current node and identifies unauthorized plans before confirmation',
  { timeout: 30000 },
  async (t) => {
    const { page } = await openWorkbench(t, 3, true, true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await page.getByTestId('regional-approval-flow-toggle').click();
    const region = page.getByTestId('regional-approval-stage-region');
    await expect(region).toHaveAttribute('aria-pressed', 'true');
    await region.click();
    const checks = page.locator('tbody input[type="checkbox"]:not(:disabled)');
    await expect(checks).toHaveCount(3);
    for (const checkbox of await checks.all()) await checkbox.check();
    await page.getByRole('button', { name: '通过', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('批量审批备注')).toHaveValue('同意');
    await expect(
      dialog.getByRole('alert').filter({ hasText: '当前账号没有大区审批权限' }),
    ).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.batchActions), []);
    await dialog.getByRole('button', { name: '确认提交', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.batchActions.length)).toBe(2);
    const actions = await page.evaluate(() =>
      window.batchActions.map(({ planId, request }) => ({
        planId,
        role: request.approvalRole,
        adjustments: request.adjustments,
        remark: request.remark,
      })),
    );
    assert.deepEqual(actions, [
      { planId: 'p1', role: 'region', adjustments: undefined, remark: '同意' },
      { planId: 'p2', role: 'category', adjustments: undefined, remark: '同意' },
    ]);
  },
);

test(
  'incomplete automatic SKU reads remain unknown, show a failure and recover in a new context',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t);
    await expect.poll(() => page.evaluate(() => window.coverageCalls?.sku.length ?? 0)).toBe(3);
    const monthly = page.locator('[data-testid^="regional-approval-month-plan-"]').first();
    await expect(monthly).toHaveText('——');
    await expect(page.getByTestId('regional-approval-sku-coverage-error')).toContainText(
      '月计划明细未完整读取',
    );
    const totals = page.getByRole('region', { name: '当前页明细汇总', exact: true });
    await expect(totals.locator('strong').nth(1)).toHaveText('—');
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(monthly).toContainText('¥200');
    await expect(monthly).toContainText('20 件');
    await expect(page.getByTestId('regional-approval-sku-coverage-error')).toHaveCount(0);
    await page.getByRole('button', { name: '切换到等待中的测试上下文' }).click();
    await expect
      .poll(() => page.evaluate(() => window.coverageCalls.sku.some((x) => x.mode === 'pending')))
      .toBe(true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await page.evaluate(() => window.rejectPending());
    await expect(monthly).toContainText('¥200');
    await expect(page.getByTestId('regional-approval-sku-coverage-error')).toHaveCount(0);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(
      await page.evaluate(() => ({
        model: window.coverageCalls.model,
        write: window.coverageCalls.write,
      })),
      { model: 0, write: 0 },
    );
    assert.equal(externalRequests(), 0);
  },
);

test(
  'stored monthly draft contributes to collapsed summaries after a fresh mount and refresh without saving',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 3, true);
    await page.evaluate(() => {
      localStorage.setItem(
        'coverage-host-drafts',
        JSON.stringify({
          v1: {
            planId: 'p1',
            versionId: 'v1',
            status: 1,
            role: 'region',
            sourceSnapshot: 'fixture',
            adjustments: [{ skuCode: 'skuv1', adjustQty: '1' }],
            remark: '',
          },
        }),
      );
    });
    await page.reload();
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    const monthly = page.locator('[data-testid^="regional-approval-month-plan-"]').first();
    const totals = page.getByRole('region', { name: '当前页明细汇总', exact: true });
    await expect(monthly).toContainText('¥210');
    await expect(monthly).toContainText('21 件');
    await expect(totals.locator('strong').nth(1)).toHaveText('¥610');
    await expect(page.locator('section[aria-label="SKU 编码 / 物料描述"]')).toHaveCount(0);
    await page.getByRole('switch', { name: '品类维度' }).click();
    const category = page.getByRole('button', { name: '汤圆品类', exact: true }).first();
    await expect(category.locator('xpath=ancestor::tr')).toContainText('¥210');
    await page.getByRole('button', { name: '刷新数据', exact: true }).click();
    await expect(monthly).toContainText('¥210');
    await expect(totals.locator('strong').nth(1)).toHaveText('¥610');
    assert.equal(await page.evaluate(() => window.coverageCalls.draftWrite), 0);
    assert.equal(await page.evaluate(() => window.coverageCalls.write), 0);
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
  },
);

test(
  'normal readable detail opens its local draft and viewing or collapsing never saves it',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 3, true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    await expect
      .poll(() => page.evaluate(() => window.coverageCalls.detail.includes('p1')))
      .toBe(true);
    const open = page.getByRole('button', { name: /^打开 .* 调整明细$/ }).first();
    const draftReads = await page.evaluate(() => window.coverageCalls.draft);
    assert.ok(draftReads >= 3);
    await open.click();
    const detail = page.locator('section[aria-label="SKU 编码 / 物料描述"]');
    await expect(detail).toContainText('skuv1');
    await expect(detail.locator('input[type="number"]')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.coverageCalls.draft)).toBe(draftReads + 1);
    await open.click();
    await expect(detail).toHaveCount(0);
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
    assert.deepEqual(
      await page.evaluate(() => ({
        model: window.coverageCalls.model,
        write: window.coverageCalls.write,
      })),
      { model: 0, write: 0 },
    );
  },
);

test('month selection cancels an old export and an empty month never reads other plans', async (t) => {
  const { page, pageErrors } = await openWorkbench(t);
  await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
  await expect(
    page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
  ).toContainText('¥200');
  const downloads = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  const button = page.getByRole('button', { name: '导出月度计划报表', exact: true });
  await page.evaluate(() => {
    window.exportBehavior = 'held';
  });
  await button.click();
  await expect.poll(() => page.evaluate(() => window.exportReads.length)).toBe(3);
  assert.deepEqual(await page.evaluate(() => window.exportMonths), ['2026-10']);
  await page.getByLabel('销售计划周期').first().click();
  await page.getByRole('option', { name: '2027年1月' }).click();
  await expect
    .poll(() => page.evaluate(() => window.exportReads.every((r) => r.aborted)))
    .toBe(true);
  await page.evaluate(() => window.exportReleases.forEach((release) => release()));
  await button.click();
  await expect(page.getByRole('alert')).toContainText('2027年1月没有可导出的月度计划');
  assert.equal(await page.evaluate(() => window.exportReads.length), 3);
  assert.deepEqual(await page.evaluate(() => window.exportMonths), [
    '2026-10',
    '2027-01',
    '2027-01',
  ]);
  assert.deepEqual(downloads, []);
  assert.deepEqual(pageErrors, []);
});

test(
  'unified XLSX downloads all 23 readable plans and retains exact large values',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 23);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    await page.evaluate(() => {
      window.exportBehavior = 'precise';
      window.fixtureRows[0].areaName = null;
    });
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出月度计划报表', exact: true }).click();
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), '月度计划报表.xlsx');
    const workbook = XLSX.read(await readFile(await download.path()), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets['月度计划'], {
      header: 1,
      defval: null,
    });
    assert.equal(rows.length, 24);
    assert.equal(rows[0].length, 24);
    assert.deepEqual(workbook.SheetNames, ['月度计划']);
    assert.deepEqual(rows.find((row) => row[8] === 'd1').slice(0, 4), [
      '工厂级',
      '基地1',
      '补查库存组织',
      '补查大区',
    ]);
    assert.equal(rows.find((row) => row[8] === 'd2')[3], '大区2');
    const exportedIds = Array.from({ length: 23 }, (_, index) => 'd' + (index + 1));
    assert.deepEqual(
      rows
        .slice(1)
        .map((row) => row[8])
        .sort(),
      [...exportedIds].sort(),
    );
    for (const row of rows.slice(1)) {
      assert.equal(row[17], '2026-10');
      assert.deepEqual(row.slice(18), [
        '9007199254740993',
        0,
        0,
        '9007199254740993',
        '90071992547409930.00',
        '90071992547409930.00',
      ]);
    }
    await expect(
      page.getByText('已导出 2026年10月，共 23 条客户商品计划。', { exact: true }),
    ).toBeVisible();
    assert.deepEqual(
      (await page.evaluate(() => window.exportReads.map((x) => x.versionId))).sort(),
      exportedIds.map((id) => id.replace('d', 'v')).sort(),
    );
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
    assert.deepEqual(
      await page.evaluate(() => ({
        model: window.coverageCalls.model,
        write: window.coverageCalls.write,
      })),
      { model: 0, write: 0 },
    );
  },
);

test(
  'actual XLSX download includes an added SKU without prior node amounts',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).waitFor();
    await page.evaluate(() => {
      window.exportBehavior = 'added-at-province';
      window.fixtureRows.forEach((row) => {
        row.skuCount = 2;
      });
    });
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    const downloaded = page.waitForEvent('download', { timeout: 5000 });
    await page.getByRole('button', { name: '导出月度计划报表', exact: true }).click();
    const download = await downloaded;
    const workbook = XLSX.read(await readFile(await download.path()), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets['月度计划'], {
      header: 1,
      defval: null,
    });
    assert.equal(rows.length, 7);
    const added = rows.slice(1).filter((row) => row[13] === '10004778');
    assert.equal(added.length, 3);
    for (const row of added) assert.deepEqual(row.slice(18), [12, 0, 0, 12, 3540, 3540]);
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
    assert.equal(await page.evaluate(() => window.coverageCalls.write), 0);
  },
);

test(
  'monthly export downloads authorized rows, reports omissions and recovers from a stalled read',
  { timeout: 30000 },
  async (t) => {
    const { page } = await openWorkbench(t);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    const downloadButton = page.getByRole('button', { name: '导出月度计划报表', exact: true });
    await page.evaluate(() => {
      window.exportBehavior = 'restricted';
    });
    const pending = page.waitForEvent('download');
    await downloadButton.click();
    const download = await pending;
    const workbook = XLSX.read(await readFile(await download.path()), { type: 'buffer' });
    const rows = XLSX.utils
      .sheet_to_json(workbook.Sheets['月度计划'], {
        header: 1,
        defval: null,
      })
      .slice(1);
    assert.deepEqual(
      rows.map((row) => row[8]),
      ['d1', 'd2'],
    );
    assert.equal(rows[0][11], '0001');
    for (const column of [0, 2, 6, 7, 11, 12]) assert.equal(rows[1][column], null);
    assert.equal(rows[1][13], 'skuv2');
    assert.equal(rows[1][18], 20);
    await expect(
      page.getByRole('alert').filter({ hasText: '已跳过无权读取的计划或明细' }),
    ).toBeVisible();
    await expect(page.getByText(/对应单元格已留空/)).toBeVisible();

    const extraDownloads = [];
    page.on('download', (file) => extraDownloads.push(file.suggestedFilename()));
    await page.evaluate(() => {
      window.exportBehavior = 'all-denied';
    });
    await downloadButton.click();
    await expect(
      page.getByRole('alert').filter({ hasText: '当前权限范围内没有可导出的月度计划' }),
    ).toBeVisible();
    await expect(downloadButton).toBeEnabled();

    await page.evaluate(() => {
      window.exportBehavior = 'held';
      const timeout = AbortSignal.timeout;
      AbortSignal.timeout = (millis) =>
        timeout.call(AbortSignal, millis === 120_000 ? 150 : millis);
    });
    await downloadButton.click();
    await expect(
      page.getByRole('alert').filter({ hasText: '报表读取超时，未生成文件' }),
    ).toBeVisible();
    await expect(downloadButton).toBeEnabled();
    assert.deepEqual(extraDownloads, []);
    await page.evaluate(() => window.exportReleases.forEach((release) => release()));
  },
);

test(
  'context cancellation and incomplete or foreign-version SKU reads produce no XLSX file',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t);
    const downloads = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    await page.evaluate(() => {
      window.exportBehavior = 'held';
    });
    await page.getByRole('button', { name: '导出月度计划报表', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.exportReads.length)).toBe(3);
    await page.evaluate(() => {
      window.exportBehavior = 'normal';
    });
    await page.getByRole('button', { name: '切换到等待中的测试上下文' }).click();
    await expect
      .poll(() => page.evaluate(() => window.exportReads.every((x) => x.aborted)))
      .toBe(true);
    await page.evaluate(() => window.exportReleases.forEach((release) => release()));
    await expect(page.getByRole('button', { name: '导出月度计划报表', exact: true })).toBeEnabled();
    assert.deepEqual(downloads, []);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(
      page.locator('[data-testid^="regional-approval-month-plan-"]').first(),
    ).toContainText('¥200');
    for (const behavior of ['partial', 'foreign', 'failed', 'unread-facts']) {
      await page.evaluate((behavior) => {
        window.exportBehavior = behavior;
      }, behavior);
      await page.getByRole('button', { name: '导出月度计划报表', exact: true }).click();
      await expect(
        page.getByText('月度计划报表读取失败、数据不完整或版本已变化，请重试；未产生文件。', {
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: '导出月度计划报表', exact: true }),
      ).toBeEnabled();
      await expect
        .poll(() =>
          page.evaluate(
            (behavior) => window.exportReads.filter((x) => x.behavior === behavior).length,
            behavior,
          ),
        )
        .toBe(3);
      assert.deepEqual(downloads, []);
    }
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
    assert.deepEqual(
      await page.evaluate(() => ({
        model: window.coverageCalls.model,
        write: window.coverageCalls.write,
      })),
      { model: 0, write: 0 },
    );
  },
);

test(
  'the shipped dashboard, filter toggle, progress and row selection work through Host responses',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 3, true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await expect(page.getByRole('region', { name: '当前页明细汇总', exact: true })).toContainText(
      '¥600',
    );
    const filters = page.getByRole('button', { name: '筛选条件', exact: true });
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await filters.click();
    await expect(filters).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('大区', { exact: true })).toBeVisible();
    await filters.click();
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: '查看提报进度', exact: true }).click();
    await expect(page.getByTestId('regional-approval-progress-results')).toBeVisible();
    await page.getByRole('button', { name: '关闭', exact: true }).last().click();
    const checks = page.locator('tbody input[type="checkbox"]:not(:disabled)');
    await expect(checks.first()).toBeEnabled();
    await checks.first().check();
    await expect(checks.first()).toBeChecked();
    await expect(page.getByRole('button', { name: /通过/ }).first()).toBeEnabled();
    assert.deepEqual(
      await page.evaluate(() => ({
        model: window.coverageCalls.model,
        write: window.coverageCalls.write,
      })),
      { model: 0, write: 0 },
    );
    assert.deepEqual(pageErrors, []);
    assert.equal(externalRequests(), 0);
  },
);

test(
  'submission recovery refreshes the real queue and clears the old selection and quantities',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors } = await openWorkbench(t, 2, true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    const open = page.getByRole('button', { name: /^打开 .* 调整明细$/ }).first();
    await open.click();
    const input = page
      .locator('section[aria-label="SKU 编码 / 物料描述"] input[type="number"]')
      .first();
    await expect(input).toHaveValue('20');
    await input.fill('15');
    await input.blur();
    await expect.poll(() => page.evaluate(() => Object.keys(window.localDrafts).length)).toBe(1);
    const savedDraft = await page.evaluate(() => window.localDrafts.v1);
    for (const checkbox of await page.locator('input[type="checkbox"]').all())
      await checkbox.check();
    await page.getByRole('button', { name: '模拟后台计划换版' }).click();
    await page.getByRole('button', { name: '通过', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByText('计划版本已变化，请刷新列表后重新选择', { exact: false }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: '刷新列表并重新选择', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('input[type="checkbox"]:checked')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => window.coverageCalls.sku.some((x) => x.versionId === 'v1-new')),
      )
      .toBe(true);
    const detail = page.locator('section[aria-label="SKU 编码 / 物料描述"]');
    if ((await detail.count()) === 0) await open.click();
    await expect(detail.locator('input[type="number"]').first()).toHaveValue('20');
    assert.deepEqual(await page.evaluate(() => window.localDrafts.v1), savedDraft);
    assert.equal(await page.evaluate(() => window.coverageCalls.write), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  'customer detail looks up a sellable SKU and saves its quantity in the approval draft',
  { timeout: 40000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 3, true);
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await page.getByRole('tab', { name: '按客户', exact: true }).click();
    await page
      .getByRole('button', { name: /打开 客户1/ })
      .first()
      .click();
    const editor = page.getByRole('region', { name: '新增 SKU' });
    await editor.getByLabel('SKU 编码').fill('10004778');
    await editor.getByLabel('确认数量').fill('12');
    await editor.getByRole('button', { name: '新增 SKU' }).click();
    await expect(editor.getByText('10004778 新增测试商品')).toBeVisible();
    await expect(editor.getByText('295.00', { exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.localDrafts.v1?.addedSkus))
      .toEqual([{ skuCode: '10004778', qty: '12' }]);
    await expect(page.getByTestId('regional-approval-month-plan-p1')).toContainText('¥3,740');
    await page.evaluate(() => {
      localStorage.setItem('coverage-host-drafts', JSON.stringify(window.localDrafts));
      localStorage.setItem('coverage-latest-price', '300.00');
    });
    await page.reload();
    await page.getByRole('button', { name: '切换到完整读取的测试上下文' }).click();
    await page.getByRole('tab', { name: '按客户', exact: true }).click();
    await expect(page.getByTestId('regional-approval-month-plan-p1')).toContainText('¥3,800');
    assert.equal(await page.evaluate(() => window.coverageCalls.write), 0);
    assert.equal(externalRequests(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  'monthly sales opens read-only overview with scoped drilldown and no write controls',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(t, 23, true, false, 'mixed');
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    const view = page.getByRole('main', { name: '计划概览' });
    await expect(view.getByRole('navigation')).toBeVisible();
    await expect(view.getByRole('note')).toHaveCount(0);
    if (process.env.SALES_OVERVIEW_EVIDENCE) {
      await page.addStyleTag({
        content:
          'body{margin:0}#root{height:100vh}#root>button{display:none}*{box-sizing:border-box}main>header::after{content:"隔离测试数据";color:#875200}',
      });
      await page.screenshot({ path: process.env.SALES_OVERVIEW_EVIDENCE + '/unverified.png' });
    }
    await expect(view.locator('tbody tr')).toHaveCount(20);
    await expect(view.getByRole('checkbox')).toHaveCount(0);
    await expect(
      view.getByRole('button', { name: /^(筛选|刷新|下载|退回|通过|新增 SKU|纠偏)$/ }),
    ).toHaveCount(0);
    await view.getByRole('button', { name: '下一页' }).click();
    await expect(view.locator('tbody tr')).toHaveCount(3);
    for (const role of ['城市经理审批', '省区审批', '大区审批', '品类计划审批', '客户提报']) {
      await view
        .getByRole('button', { name: new RegExp(role) })
        .first()
        .click();
      await expect(view.locator('tbody tr')).toHaveCount(20);
    }
    await view.getByRole('button', { name: '按大区' }).click();
    await expect(view.locator('tbody tr').first()).toContainText('100.0%');
    for (const name of ['大区1 省区', '省区1 区域', '销售组1 客户']) {
      await view.getByRole('button', { name: '展开 ' + name, exact: true }).click();
      await expect(view.getByRole('button', { name: '按大区' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    const detail = view.getByRole('table', { name: '销售组1客户明细' });
    await expect(detail.locator('tbody tr')).toHaveCount(1);
    await expect(detail).toContainText('客户1');
    for (const name of ['销售组1 客户', '省区1 区域', '大区1 省区'])
      await view.getByRole('button', { name: '收起 ' + name, exact: true }).click();
    await expect(view.locator('tbody tr')).toHaveCount(20);
    await view.getByRole('combobox').selectOption('2027-01');
    await expect(view.getByText('当前范围内没有可显示的记录')).toBeVisible();
    await view.getByRole('button', { name: '销售计划' }).click();
    await expect(page.getByTestId('regional-approval-workbench')).toBeVisible();
    assert.deepEqual(
      await page.evaluate(() => [
        window.coverageCalls.draftWrite,
        window.coverageCalls.write,
        window.coverageCalls.model,
      ]),
      [0, 0, 0],
    );
    assert.equal(externalRequests(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  'authorized monthly directory reconciles 414 customers, four groupings, filters and the exact drilldown',
  { timeout: 30000 },
  async (t) => {
    const { page, externalRequests, pageErrors } = await openWorkbench(t, 3, false, false, true);
    await page.setViewportSize({ width: 1340, height: 870 });
    await page.addStyleTag({
      content:
        'body{margin:0}#root{height:100vh}#root>button{display:none}*{box-sizing:border-box}main>header::after{content:"隔离测试数据";color:#875200}',
    });
    const view = page.getByRole('main', { name: '计划概览' });
    const button = (name) => view.getByRole('button', { name });
    const capture = async (name) => {
      if (process.env.SALES_OVERVIEW_EVIDENCE)
        await page.screenshot({ path: process.env.SALES_OVERVIEW_EVIDENCE + '/' + name + '.png' });
    };
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    await expect(button('全部 414')).toBeVisible();
    await expect(button('未提报 83')).toBeVisible();
    await expect(button('待品类计划审批 3')).toBeVisible();
    await expect(button('回写完成 328')).toBeVisible();
    await expect(view.locator('tbody tr').first()).toContainText('未提报');
    await expect(view.getByText(/仅统计本人权限|审批进度取当前有效版本/)).toHaveCount(0);
    const dimension = await button('按客户').boundingBox();
    for (const control of [button('未提报 83'), view.getByRole('searchbox')]) {
      const box = await control.boundingBox();
      assert.ok(Math.abs(box.y + box.height / 2 - dimension.y - dimension.height / 2) < 2);
    }
    await capture('customers');
    await button('待品类计划审批 3').click();
    await expect(view.locator('tbody tr')).toHaveCount(3);
    for (const dim of ['基地', '大区', '省区', '区域']) {
      await button('按' + dim).click();
      await expect(view.locator('tbody tr')).toHaveCount(3);
      await expect(view.locator('tbody tr').first()).toContainText('广州' + dim);
      await expect(view.locator('tbody tr').first()).toContainText('27.2%');
      await expect(view.locator('tbody tr').last()).toContainText('100.0%');
    }
    await capture('summary');
    await button('有未提报 1').click();
    await button('展开 广州区域 客户').click();
    const detail = view.getByRole('table', { name: '广州区域客户明细' });
    await expect(detail.locator('tbody tr')).toHaveCount(83);
    await expect(detail).not.toContainText('回写完成');
    await expect(button('按区域')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('有未提报 1')).toHaveAttribute('aria-pressed', 'true');
    await capture('drill');
    await button('收起 广州区域 客户').click();
    await button('按客户').click();
    await button('未提报 83').click();
    await view.getByRole('searchbox').fill('D414');
    await expect(view.locator('tbody tr')).toHaveCount(1);
    await view.getByRole('searchbox').clear();
    await view
      .getByRole('navigation')
      .getByRole('button', { name: /品类计划审批/ })
      .click();
    await expect(button('待审 3')).toBeVisible();
    await expect(view.getByRole('button', { name: '已通过 328', exact: true })).toBeVisible();
    await button('待审 3').click();
    await expect(view.locator('tbody tr')).toHaveCount(3);
    await page.setViewportSize({ width: 640, height: 800 });
    const navigation = view.getByRole('navigation');
    assert.ok(await navigation.evaluate((node) => node.scrollWidth <= node.clientWidth));
    assert.ok(await view.evaluate((node) => node.scrollWidth <= node.clientWidth));
    await capture('narrow');
    await expect(button('查看清单外')).toHaveCount(0);
    await expect(view.getByText('清单外测试客户')).toHaveCount(0);
    assert.deepEqual(
      await page.evaluate(() => [
        window.coverageCalls.draftWrite,
        window.coverageCalls.write,
        window.coverageCalls.model,
      ]),
      [0, 0, 0],
    );
    assert.equal(externalRequests(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  'regional viewer sees only 20 authorized dealers with 15 submissions across search, nodes and drilldown',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(
      t,
      3,
      false,
      false,
      'regional',
    );
    await page.addStyleTag({
      content:
        'body{margin:0}#root{height:100vh}#root>button{display:none}*{box-sizing:border-box}main>header::after{content:"隔离测试数据 · 区域账号";color:#875200}',
    });
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    const view = page.getByRole('main', { name: '计划概览' });
    const button = (name) => view.getByRole('button', { name });
    await expect(button('客户提报')).toContainText('15 / 20 家 · 75.0%');
    await expect(button('未提报 5')).toBeVisible();
    await expect(view.locator('tbody tr')).toHaveCount(20);
    await expect(view).not.toContainText('上海');
    await expect(view).not.toContainText('郑州');
    const metrics = view.getByRole('region', { name: '计划概览' });
    await expect(metrics).toContainText('目标金额（16/20 家）');
    await expect(metrics.locator('em')).toHaveText([
      '6,500.25元',
      '3,000元',
      '-3,500.25元',
      '300件',
    ]);
    await expect(view.locator('tbody tr').first().locator('td').nth(1)).toHaveText('500.25元');
    await expect(view.locator('tbody tr').nth(1).locator('td').nth(1)).toHaveText('待核实');
    await expect(view.locator('tbody tr').nth(2).locator('td').nth(1)).toHaveText('—');
    if (process.env.SALES_OVERVIEW_EVIDENCE)
      await page.screenshot({ path: process.env.SALES_OVERVIEW_EVIDENCE + '/regional.png' });
    await view.getByRole('searchbox').fill('D001');
    await expect(view.locator('tbody tr')).toHaveCount(0);
    for (const dim of ['基地', '大区', '省区', '区域']) {
      await button('按' + dim).click();
      await expect(view.locator('tbody tr')).toHaveCount(1);
      await expect(view.locator('tbody tr')).toContainText('75.0%');
      await expect(view.locator('tbody tr').locator('td').nth(5)).toHaveText('6,500.25元');
    }
    await button('有未提报 1').click();
    await button('展开 广州区域 客户').click();
    await expect(
      view.getByRole('table', { name: '广州区域客户明细' }).locator('tbody tr'),
    ).toHaveCount(5);
    if (process.env.SALES_OVERVIEW_EVIDENCE)
      await page.screenshot({
        path: process.env.SALES_OVERVIEW_EVIDENCE + '/regional-missing.png',
      });
    await button('按客户').click();
    for (const role of ['城市经理审批', '省区审批', '大区审批', '品类计划审批']) {
      await view.getByRole('navigation').getByRole('button', { name: role }).click();
      await expect(view.locator('tbody tr')).toHaveCount(15);
      await expect(view).not.toContainText('清单外测试客户');
    }
    assert.equal(externalRequests(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test('authorized documents remain readable without a directory but never become eligible-dealer totals', async (t) => {
  const { page } = await openWorkbench(t);
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  await expect(view.getByRole('status')).toContainText('按可见月单汇总');
  await expect(view.locator('tbody tr')).toHaveCount(3);
  await expect(view.getByRole('navigation')).toContainText('可见月单 3 笔');
  await expect(view.getByRole('navigation')).not.toContainText('%');
  await expect(view.getByRole('region', { name: '计划概览' }).locator('em')).toHaveText([
    '1,200元',
    '600元',
    '-600元',
    '60件',
  ]);
  await expect(view.getByRole('region', { name: '计划概览' })).toContainText(
    '目标金额（3 笔月单）',
  );
  await expect(view.getByRole('button', { name: /^未提报/ })).toHaveCount(0);
});

test(
  'one monthly directory request covers approvals, filters and drilldown without partial totals',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors } = await openWorkbench(t, 3, false, false, 'progressive');
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    const view = page.getByRole('main', { name: '计划概览' });
    await expect(view.getByRole('status')).toContainText('正在核对客户目录');
    await expect(view.getByRole('navigation')).toContainText('可见月单 332 笔');
    await expect(view.locator('tbody tr')).toHaveCount(20);
    await expect(view.getByRole('button', { name: /^未提报/ })).toHaveCount(0);
    const cards = view.getByRole('region', { name: '计划概览' }).locator('em');
    await expect(cards).toHaveText(['132,800元', '66,400元', '-66,400元', '6,640件']);
    await view.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(cards).toHaveText(['132,800元', '66,400元', '-66,400元', '6,640件']);
    await page.waitForFunction(() => typeof window.finishDirectory === 'function');
    await page.evaluate(() => window.finishDirectory());
    const nav = view.getByRole('navigation');
    await expect(nav).toContainText('331 / 414');
    await expect(cards).toHaveText(['132,400元', '66,200元', '-66,200元', '6,620件']);
    await nav.getByRole('button', { name: /品类计划审批/ }).click();
    await view.getByRole('button', { name: '待审 3', exact: true }).click();
    await expect(view.locator('tbody tr')).toHaveCount(3);
    await view.getByRole('button', { name: '按基地', exact: true }).click();
    await view.locator('tbody tr').first().getByRole('button').click();
    await expect(view.getByRole('button', { name: /^收起 .* 大区$/ })).toHaveCount(1);
    await expect(view.locator('tr[data-dimension=area]')).toHaveCount(1);
    assert.equal(await page.evaluate(() => window.directoryReads), 1);
    assert.deepEqual(pageErrors, []);
  },
);

test(
  'organization names disclose children inline, preserving siblings, filters, scroll and root pagination',
  { timeout: 30000 },
  async (t) => {
    const { page, pageErrors, externalRequests } = await openWorkbench(
      t,
      3,
      false,
      false,
      'hierarchy',
    );
    await page.setViewportSize({ width: 1200, height: 720 });
    await page.addStyleTag({
      content:
        'body{margin:0}#root{height:100vh}#root>button{display:none}*{box-sizing:border-box}',
    });
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    const view = page.getByRole('main', { name: '计划概览' });
    const button = (name) => view.getByRole('button', { name, exact: true });
    const selected = async (name) => expect(button(name)).toHaveAttribute('aria-pressed', 'true');
    const search = view.getByRole('searchbox');
    await button('按基地').click();
    await button('有未提报 2').click();
    await view.locator('tr[data-dimension=base]').first().locator('td').nth(1).click();
    await expect(view.locator('tr[data-dimension=area]')).toHaveCount(0);
    for (const name of ['甲基地', '乙基地']) await button('展开 ' + name + ' 大区').click();
    const area = view.locator('tr[data-dimension=area]');
    await expect(area).toHaveCount(2);
    assert.deepEqual((await area.locator('td:nth-child(2)').allTextContents()).sort(), [
      '1',
      '413',
    ]);
    await button('收起 乙基地 大区').click();
    await expect(area).toHaveCount(1);
    await expect(area.locator('td').nth(1)).toHaveText('413');
    await button('收起 甲基地 大区').click();
    await search.fill('甲基地');
    const labels = ['甲基地 大区', '共享大区 省区', '同名省区 区域'];
    for (const label of labels) {
      await button('展开 ' + label).click();
      await selected('按基地');
      await selected('有未提报 2');
      await expect(search).toHaveValue('甲基地');
    }
    await expect(view.locator('tr[data-dimension=region]')).toHaveCount(36);
    const region = view.locator('tr[data-dimension=region]').first();
    const regionName = (await region.getByRole('button').textContent()).trim();
    const count = Number(await region.locator('td').nth(3).textContent());
    await region.getByRole('button').click();
    const detail = view.getByRole('table', { name: regionName + '客户明细' });
    await expect(detail.locator('tbody tr')).toHaveCount(count);
    await expect(detail).not.toContainText('乙基地');
    await expect(detail).not.toContainText('回写完成');
    await expect(view.locator('footer')).toContainText('共 1 条');
    if (process.env.SALES_OVERVIEW_EVIDENCE)
      await page.screenshot({ path: process.env.SALES_OVERVIEW_EVIDENCE + '/hierarchy.png' });
    await region.getByRole('button').click();
    for (const label of labels.reverse()) await button('收起 ' + label).click();
    await expect(view.locator('tbody tr')).toHaveCount(1);
    await expect(search).toHaveValue('甲基地');
    await selected('有未提报 2');
    await button('按区域').click();
    await button('下一页').click();
    const scroller = view.locator('table').first().locator('..');
    await scroller.evaluate((el) => (el.scrollTop = 120));
    const top = await scroller.evaluate((el) => el.scrollTop);
    assert.ok(top > 0);
    const middle = view.locator('tr[data-dimension=region]').nth(5).getByRole('button');
    await middle.click();
    await expect(middle).toHaveAttribute('aria-expanded', 'true');
    await middle.click();
    await expect(view.locator('footer')).toContainText('2 / 2');
    assert.equal(await scroller.evaluate((el) => el.scrollTop), top);
    assert.equal(await page.evaluate(() => window.directoryReads), 1);
    assert.equal(externalRequests(), 0);
    assert.deepEqual(pageErrors, []);
  },
);

test('inline approval tree only includes pending customers on the current node', async (t) => {
  const { page } = await openWorkbench(t, 3, false, false, true);
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  const button = (name) => view.getByRole('button', { name, exact: true });
  await view
    .getByRole('navigation')
    .getByRole('button', { name: /品类计划审批/ })
    .click();
  await button('按基地').click();
  await button('有待审 1').click();
  for (const label of ['郑州基地 大区', '郑州大区 省区', '郑州省区 区域', '郑州区域 客户']) {
    await button('展开 ' + label).click();
    await expect(button('按基地')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('有待审 1')).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(
    view.getByRole('table', { name: '郑州区域客户明细' }).locator('tbody tr'),
  ).toHaveCount(3);
  await button('收起 郑州基地 大区').click();
  await expect(view.locator('tbody tr')).toHaveCount(1);
  await expect(
    view.getByRole('navigation').getByRole('button', { name: /品类计划审批/ }),
  ).toHaveAttribute('aria-pressed', 'true');
  assert.equal(await page.evaluate(() => window.directoryReads), 1);
});

test('overview requests logs after first render without a click, only in scope and once per month view', async (t) => {
  const { page, pageErrors } = await openWorkbench(t, 3, false, false, 'lazy');
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  await expect(view.getByRole('navigation')).toContainText('2 / 2');
  await expect.poll(() => page.evaluate(() => window.logRequests.sort())).toEqual(['p1', 'p2']);
  await view
    .getByRole('navigation')
    .getByRole('button', { name: /城市经理审批/ })
    .click();
  await expect(view.getByRole('button', { name: '待审 2', exact: true })).toBeVisible();
  await view.getByRole('button', { name: /品类计划审批/ }).click();
  await view
    .getByRole('navigation')
    .getByRole('button', { name: /城市经理审批/ })
    .click();
  assert.deepEqual(await page.evaluate(() => window.logRequests.sort()), ['p1', 'p2']);
  assert.deepEqual(pageErrors, []);
});

test('an unpublished customer status allows monthly documents and automatic log checks but no directory totals', async (t) => {
  const { page, pageErrors } = await openWorkbench(t, 3, false, false, 'missing');
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  await expect(view.getByRole('status')).toContainText('客户状态未核实');
  await expect(view.locator('tbody tr')).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => window.logRequests.length)).toBe(3);
  await view
    .getByRole('navigation')
    .getByRole('button', { name: /城市经理审批/ })
    .click();
  await expect(view.getByRole('button', { name: '待审 3', exact: true })).toBeVisible();
  await view.getByRole('button', { name: '按基地', exact: true }).click();
  await expect(view.getByRole('columnheader', { name: '月单数' })).toBeVisible();
  await expect(view.locator('tbody')).not.toContainText('%');
  await expect(view.locator('tbody tr').first().locator('td').nth(5)).toHaveText('400元');
  await expect(view.locator('tbody tr').first().locator('td').nth(6)).toHaveText('200元');
  await expect(view.getByRole('region', { name: '计划概览' }).locator('em')).toHaveText([
    '1,200元',
    '600元',
    '-600元',
    '60件',
  ]);
  await view.getByRole('button', { name: /客户提报/ }).click();
  await expect(view.getByRole('button', { name: /已全部提报|有未提报/ })).toHaveCount(0);
  assert.deepEqual(pageErrors, []);
});
test('changing month cancels background reads before late approvals can replace the next month', async (t) => {
  const { page, pageErrors } = await openWorkbench(t, 3, false, false, 'slowLogs');
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  await expect.poll(() => page.evaluate(() => window.logRequests.length)).toBe(2);
  await expect(view.locator('tbody tr')).toHaveCount(2);
  await view.locator('select').selectOption('2027-01');
  await expect.poll(() => page.evaluate(() => window.cancelledLogs.length)).toBe(2);
  await expect(view.getByRole('navigation')).not.toContainText('核对中');
  assert.deepEqual(pageErrors, []);
});
test('a missing plan page cannot turn the whole authorized directory into unsubmitted dealers', async (t) => {
  const { page } = await openWorkbench(t, 3, false, false, 'failedPlans');
  await page.getByRole('button', { name: '计划概览', exact: true }).click();
  const view = page.getByRole('main', { name: '计划概览' });
  await expect(view.getByRole('alert')).toContainText('月单读取失败');
  await expect(view.locator('tbody tr')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.logRequests), []);
});

test('expired identity suppresses monthly records while unavailable approval logs preserve the list', async (t) => {
  for (const fixture of ['staleDirectory', 'logError']) {
    const { page, pageErrors } = await openWorkbench(t, 3, false, false, fixture);
    await page.getByRole('button', { name: '计划概览', exact: true }).click();
    const view = page.getByRole('main', { name: '计划概览' });
    if (fixture === 'staleDirectory') {
      await expect(view.getByRole('alert')).toContainText('权限已变化');
      await expect(view.locator('tbody tr')).toHaveCount(0);
      assert.deepEqual(await page.evaluate(() => window.logRequests), []);
    } else {
      await expect(view.locator('tbody tr')).toHaveCount(2);
      await view
        .getByRole('navigation')
        .getByRole('button', { name: /城市经理审批/ })
        .click();
      await expect(view.getByRole('alert')).toContainText('审批记录读取不完整');
      await view
        .getByRole('navigation')
        .getByRole('button', { name: /客户提报/ })
        .click();
      await expect(view.locator('tbody tr')).toHaveCount(2);
    }
    assert.deepEqual(pageErrors, []);
  }
});

test('offline restored monthly plan refreshes missing approval roles on period retry', async (t) => {
  const { page, pageErrors, externalRequests } = await openWorkbench(
    t,
    3,
    true,
    false,
    false,
    true,
  );
  const stageButtons = page.locator('#regional-approval-stage-lane button:enabled');
  const toggle = page.locator('[aria-controls="regional-approval-stage-lane"]');
  await expect(page.getByText('周期读取失败', { exact: true })).toBeVisible();
  await toggle.click();
  await expect(stageButtons).toHaveCount(0);
  await page.getByRole('button', { name: '重试', exact: true }).first().click();
  await expect(page.getByText('周期读取失败', { exact: true })).toHaveCount(0);
  await expect(stageButtons).toHaveCount(4);
  await expect(stageButtons.first()).toHaveAttribute('aria-pressed', 'true');
  assert.deepEqual(
    await page.evaluate(() => [
      window.roleReads,
      window.coverageCalls.write,
      window.coverageCalls.model,
    ]),
    [1, 0, 0],
  );
  assert.deepEqual(pageErrors, []);
  assert.equal(externalRequests(), 0);
});
