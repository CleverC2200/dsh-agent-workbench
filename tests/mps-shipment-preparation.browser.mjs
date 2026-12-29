import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const compiled = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import {createShipment} from './static/mps/source/shipment.js';
      const Shipment=createShipment(React,()=>{},{Button:'button',Dialog:()=>null,Upload:()=>null,downloadCsv(){},monthOffset:()=> '2026-10'});
      function Page(){
        const [draft,setDraft]=React.useState({id:'restore',month:'2026-11',productSource:'business',products:[{基地:'郑州',产品编码:'A',大类:'汤圆'}],shipment:window.initialShipment??{cutoff:'2026-10-22',activeSource:'business',values:{},remaining:{},transferPlans:[{month:'2026-10',base:'郑州',code:'A',inbound:0,outbound:0}]}});
        const generation=React.useRef(0);
        return React.createElement(Shipment,{draft,scopeGeneration:generation,active:false,autoReadCalculation:true,update:changes=>setDraft(d=>({...d,...changes})),onSnapshot:snapshot=>{window.snapshot={status:snapshot.status,error:snapshot.error,sourceKind:snapshot.sourceKind,rows:snapshot.rows.map(({base,code,fin,end})=>({base,code,fin,end}))};}});
      }
      createRoot(document.getElementById('root')).render(React.createElement(Page));`,
  },
  plugins: [await mpsComputePlugin(process.env.MPS_MANAGE_SOURCE)],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
});

async function mount(t, initialShipment, shipmentHistory) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.setFixedTime(new Date('2026-11-23T12:00:00+08:00'));
  const calls = [];
  await page.exposeFunction('query', ({ queryId, parameters }) => {
    calls.push(queryId);
    if (queryId === 'facts.shipment-history.calculation.periods') {
      assert.deepEqual(
        [parameters.start, parameters.remaining_start, parameters.end_exclusive],
        ['20260901', '20260922', '20261001'],
      );
      if (shipmentHistory) throw Error('GEA_SQL_RESULT_TOO_LARGE');
      return {
        rows: [210, 99].map((act_dl_qty_total, period_index) => ({
          period_index,
          belong_base: '郑州',
          material_code: 'A',
          act_dl_qty_total,
          record_count: 1,
          page_scope_total: 2,
          page_row_present: 1,
        })),
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'v1',
      };
    }
    if (queryId === 'facts.shipment-history.calculation.rollup') {
      if (shipmentHistory) throw Error('GEA_SQL_RESULT_TOO_LARGE');
      return {
        rows: [
          {
            belong_base: '郑州',
            material_code: 'A',
            act_dl_qty_total: parameters.start.endsWith('01') ? 210 : 99,
            record_count: 1,
            page_scope_total: 1,
            page_row_present: 1,
          },
        ],
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'v1',
      };
    }
    if (queryId === 'facts.shipment-history') {
      const values = ['郑州', 'A', parameters.start.endsWith('-01') ? 210 : 99];
      const returnedColumns = config.queries[queryId].columns;
      const row = Object.fromEntries(
        returnedColumns.map((column, index) => [column, values[index]]),
      );
      if (shipmentHistory) return shipmentHistory(parameters, returnedColumns, row);
      return {
        rows: [row],
        returnedColumns,
        configVersion: 'v1',
        totalRowCount: 1,
        offset: 0,
        hasMorePages: false,
      };
    }
    return {
      rows:
        queryId === 'facts.shipment-latest'
          ? [{ latest_date: null }]
          : queryId.endsWith('.count')
            ? [{ total: 1 }]
            : [
                {
                  belong_base: '郑州',
                  material_code: 'A',
                  material_name: '产品A',
                  series: '系列',
                  product_item: '组',
                  month_order_qty: null,
                  shipped: 220,
                  prepped: 10,
                  unprepped: 10,
                  daily3: 10,
                  average: 10,
                  raw_average: 10,
                  plan_conflicts: 0,
                  open: 100,
                  open_date: parameters.cutoff,
                  inbound: 210,
                  source_days: 22,
                  duplicate_days: 0,
                  transfer_in_qty: 0,
                  transfer_in_date: parameters.cutoff,
                  transfer_in_adjusted: 0,
                  transfer_in_conflicts: 0,
                  transfer_out_qty: 0,
                  transfer_out_date: parameters.cutoff,
                  transfer_out_adjusted: 0,
                  transfer_out_conflicts: 0,
                  page_scope_total: 1,
                  page_row_present: 1,
                },
              ],
      returnedColumns: config.queries[queryId].columns,
      configVersion: 'v1',
    };
  });
  await page.route('https://mps-shipment-prepare.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script id="agent-sql-config" type="application/json">${JSON.stringify(config)}</script><div id="root"></div>`,
    }),
  );
  await page.goto('https://mps-shipment-prepare.test/');
  await page.evaluate(() => {
    window.addEventListener('message', (event) => {
      if (event.data?.type !== 'ready') return;
      const pair = new MessageChannel();
      pair.port1.onmessage = async ({ data }) => {
        if (data.type !== 'request') return;
        try {
          pair.port1.postMessage({
            type: 'response',
            id: data.id,
            result: await window.query(data.parameters),
          });
        } catch (error) {
          pair.port1.postMessage({ type: 'response', id: data.id, error: error.message });
        }
      };
      window.postMessage(
        {
          protocol: 'gea-html-v2',
          type: 'connect',
          context: { session: 'fixture', plugin: 'mps' },
        },
        '*',
        [pair.port2],
      );
    });
  });
  if (initialShipment)
    await page.evaluate((value) => {
      window.initialShipment = value;
    }, initialShipment);
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  return { page, calls };
}
test(
  '恢复后直接进入评估时，隐藏的发货步骤同步业务输入并发布有效预估和期初库存',
  { timeout: 20000 },
  async (t) => {
    const { page, calls } = await mount(t);

    await expect
      .poll(() => page.evaluate(() => window.snapshot), { timeout: 3000 })
      .toMatchObject({ sourceKind: 'business', status: 'ok', error: null });
    const snapshot = await page.evaluate(() => window.snapshot);
    assert.equal(snapshot.status, 'ok');
    assert.deepEqual(snapshot.rows, [{ base: '郑州', code: 'A', fin: 317, end: 83 }]);
    assert.deepEqual(
      calls.filter((id) => id !== 'facts.shipment-history.calculation.periods'),
      ['facts.shipment.calculation.atomic'],
    );
    assert.equal(
      calls.filter((id) => id === 'facts.shipment-history.calculation.periods').length,
      1,
    );
  },
);
test('没有可用截止日时发布失败状态，不永久停在输入准备中', { timeout: 20000 }, async (t) => {
  const { page, calls } = await mount(t, { cutoff: '', activeSource: 'business' });
  await expect
    .poll(() => page.evaluate(() => window.snapshot?.status), { timeout: 3000 })
    .toBe('failed');
  assert.match(await page.evaluate(() => window.snapshot.error), /暂无可用发货日期/);
  assert.deepEqual(calls, ['facts.shipment-latest']);
});
test('发运系数后续大页超限时切换小页，从原偏移继续读取', async (t) => {
  const requests = [];
  const { page } = await mount(
    t,
    undefined,
    ({ start, offset, page_size }, returnedColumns, row) => {
      const elapsed = start.endsWith('-01');
      if (elapsed) requests.push([page_size, offset]);
      if (elapsed && page_size === 2500 && offset > 0) throw Error('GEA_MCP_RESPONSE_TOO_LARGE');
      const total = elapsed ? 2501 : 1;
      const rows = Array.from({ length: Math.min(total - offset, page_size) }, (_, index) =>
        offset + index === 0 ? row : { ...row, [returnedColumns[1]]: `其他产品-${offset + index}` },
      );
      return {
        rows,
        returnedColumns,
        totalRowCount: total,
        configVersion: 'v1',
        offset,
        hasMorePages: offset + rows.length < total,
      };
    },
  );
  await expect.poll(() => page.evaluate(() => window.snapshot?.status)).toBe('ok');
  assert.deepEqual((await page.evaluate(() => window.snapshot)).rows, [
    { base: '郑州', code: 'A', fin: 317, end: 83 },
  ]);
  assert.deepEqual(requests, [
    [2500, 0],
    [2500, 2500],
    [200, 2500],
  ]);
});
test('背景准备保留本地CSV和人工发货调整，不覆盖为业务来源', { timeout: 20000 }, async (t) => {
  const { page, calls } = await mount(t, {
    cutoff: '2026-10-22',
    activeSource: 'local-file',
    file: '本地输入.csv',
    rows: [
      {
        month: '2026-10',
        base: '郑州',
        code: 'A',
        category: '汤圆',
        shipped: 220,
        prepped: 10,
        unprepped: 10,
        daily3: 10,
        open: 100,
        inbound: 210,
        remaining: 90,
      },
    ],
    transferPlans: [{ month: '2026-10', base: '郑州', code: 'A', inbound: 0, outbound: 0 }],
    values: { '["郑州","A"]': { value: 400 } },
    remaining: {},
  });
  await expect.poll(() => page.evaluate(() => window.snapshot?.sourceKind)).toBe('local-file');
  assert.deepEqual(await page.evaluate(() => window.snapshot.rows), [
    { base: '郑州', code: 'A', fin: 400, end: null },
  ]);
  assert.equal(calls.length, 0);
});
