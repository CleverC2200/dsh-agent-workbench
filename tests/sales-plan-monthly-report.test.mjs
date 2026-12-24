import { reportBatchFixture } from './helpers/sales-plan-report.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const bundle = await build({
  entryPoints: [
    'src/workbench/original/workbenches/regionalApproval/models/salesPlanMonthlyReportModel.ts',
  ],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const temporary = await mkdtemp(join(tmpdir(), 'sales-monthly-report-'));
await writeFile(join(temporary, 'model.mjs'), bundle.outputFiles[0].contents);
const m = await import(pathToFileURL(join(temporary, 'model.mjs')).href);
test.after(() => rm(temporary, { recursive: true, force: true }));

const plan = (orderType, dealerCode, status = 5) => ({
  planId: orderType + dealerCode,
  versionId: 'v-' + orderType + dealerCode,
  periodId: 'period',
  planTypeCode: 'Y',
  orderType,
  dealerCode,
  dealerName: '客户' + dealerCode,
  orgName: '区域',
  provinceName: '省区',
  areaName: '大区',
  baseName: '郑州',
  status,
  skuCount: 1,
});
const sku = (p, fields = {}) => ({
  id: 's-' + p.versionId,
  versionId: p.versionId,
  skuCode: '10006285',
  skuName: '汤圆',
  productCategName: '汤圆',
  baseQty: '300',
  qty: '300',
  price: '115.04',
  amtBase: '34512',
  amt: '34512',
  regionConfirmedQty: null,
  regionConfirmedAmount: null,
  provinceConfirmedQty: null,
  provinceConfirmedAmount: null,
  areaConfirmedQty: null,
  areaConfirmedAmount: null,
  categoryConfirmedQty: null,
  categoryConfirmedAmount: null,
  adjAddQty: null,
  adjCutQty: null,
  categoryAdjAddQty: null,
  categoryAdjCutQty: null,
  ...fields,
});
const dimensions = {
  grading: 'FACTORY_WH',
  inventoryOrganization: '郑州总库存组织',
  customerType: '经销商',
  customerGroup: '三级',
  materialGroupCode: '102121',
  materialGroupName: '思念312g元宝汤圆',
};
const sources = () => {
  const monthly = plan('M', '10010698');
  const correction = plan('Z', '10010698');
  return [
    { plan: monthly, skus: [sku(monthly)] },
    {
      plan: correction,
      skus: [
        sku(correction, {
          corrBaseQty: '300',
          adjAddQty: '0',
          adjCutQty: '200',
          categoryAdjAddQty: '0',
          categoryAdjCutQty: '150',
          categoryConfirmedQty: '150',
        }),
      ],
    },
  ];
};

const reportPeriod = { periodId: 'period', periodMonth: '2026-11', planTypeCode: 'Y' };

function reportClient(readFacts) {
  const inputs = sources();
  const client = {
    inputs,
    periods: {
      invoke: async () => ({
        records: [reportPeriod],
        total: 1,
        current: 1,
        size: 200,
        pages: 1,
      }),
    },
    list: {
      invoke: async (query) => {
        const records = inputs
          .filter((source) => source.plan.orderType === query.orderType)
          .map((source) => ({ ...source.plan }));
        return {
          records,
          total: records.length,
          current: 1,
          size: 200,
          pages: records.length ? 1 : 0,
        };
      },
    },
    versionSkus: {
      invoke: async ({ versionId }) =>
        inputs.find((source) => source.plan.versionId === versionId).skus,
    },
    reportFacts: {
      invoke: async (query) => {
        await readFacts?.(query, inputs);
        return {
          planId: query.planId,
          versionId: query.versionId,
          month: '2026-11',
          rows: [
            {
              skuCode: '10006285',
              ...dimensions,
              grading: query.planId.startsWith('M') ? 'FACTORY_WH' : 'BRANCH_WH',
            },
          ],
        };
      },
    },
  };
  client.reportBatch = reportBatchFixture(client);
  return client;
}

test('unified report reads authorized version facts before final scope verification and prefers monthly dimensions', async () => {
  const calls = [];
  const client = reportClient(async (query) => calls.push(query));
  const { rows, skippedScope, omittedFacts } = await m.readSalesPlanMonthlyReport(client, {
    month: '2026-11',
    signal: new AbortController().signal,
    statusText: () => '审批完成',
  });
  assert.equal(calls.length, 2);
  assert.equal(skippedScope, false);
  assert.equal(omittedFacts, false);
  assert.equal(rows[0][0], '工厂级');
  assert.deepEqual(rows[0].slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
  assert(calls.every((query) => query.signal instanceof AbortSignal && !('dealerCode' in query)));
});

test('unified report requests a fallback area only for an unnamed plan and preserves existing names', async () => {
  const calls = [];
  const client = reportClient(async (query) => calls.push(query));
  const readFacts = client.reportFacts.invoke;
  client.reportFacts.invoke = async (query) => ({
    ...(await readFacts(query)),
    fallbackAreaName: query.planId.startsWith('M') ? '华南经销大区' : '华东经销大区',
  });
  const read = () =>
    m.readSalesPlanMonthlyReport(client, {
      month: '2026-11',
      signal: new AbortController().signal,
      statusText: () => '审批完成',
    });
  assert.equal((await read()).rows[0][3], '大区');
  assert.equal(
    calls.some((query) => query.resolveAreaName),
    false,
  );
  calls.length = 0;
  client.inputs[0].plan.areaName = ' ';
  assert.equal((await read()).rows[0][3], '华南经销大区');
  assert.deepEqual(
    calls.filter((query) => query.resolveAreaName).map((query) => query.planId),
    [client.inputs[0].plan.planId],
  );
  assert(calls.every((query) => !('dealerCode' in query) && !('provinceCode' in query)));
  client.reportFacts.invoke = readFacts;
  await assert.rejects(read(), { code: 'INCOMPLETE_REPORT_FACTS' });
});

const backendFailure = (status, code) =>
  Object.assign(new Error(code), { name: 'BackendHttpError', status, code });

const readReport = (client) =>
  m.readSalesPlanMonthlyReport(client, {
    month: '2026-11',
    signal: new AbortController().signal,
    statusText: () => '审批完成',
  });

test('authorized plans still export when other plans or supplemental facts are denied', async () => {
  const client = reportClient(async ({ planId }) => {
    if (planId.startsWith('Z')) throw backendFailure(502, 'ROW_SCOPE_DENIED');
  });
  const readSkus = client.versionSkus.invoke;
  client.versionSkus.invoke = async (query) => {
    if (query.versionId.startsWith('v-M')) throw backendFailure(403, 'SALES_PLAN_FORBIDDEN');
    return readSkus(query);
  };

  const { rows, skippedScope, omittedFacts } = await readReport(client);
  assert.equal(rows.length, 1);
  assert.equal(skippedScope, true);
  assert.equal(omittedFacts, true);
  for (const index of [0, 2, 6, 7, 11, 12]) assert.equal(rows[0][index], '');
  assert.equal(rows[0][13], '10006285');
  assert.deepEqual(rows[0].slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
});

test('successful facts from another readable version fill the same month customer and SKU', async () => {
  const client = reportClient(async ({ planId }) => {
    if (planId.startsWith('Z')) throw backendFailure(403, 'ROW_SCOPE_DENIED');
  });

  const { rows, skippedScope, omittedFacts } = await readReport(client);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], '工厂级');
  assert.deepEqual(rows[0].slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
  assert.equal(skippedScope, false);
  assert.equal(omittedFacts, false);
});

test('denied list scopes and SKU details yield an empty result without exposing rows', async () => {
  const client = reportClient();
  const list = client.list.invoke;
  client.list.invoke = async (query) => {
    if (query.orderType === 'M') throw backendFailure(403, 'SALES_PLAN_FORBIDDEN');
    return list(query);
  };
  client.versionSkus.invoke = async () => {
    throw backendFailure(403, 'SALES_PLAN_FORBIDDEN');
  };
  client.reportFacts.invoke = async () => assert.fail('Must not read facts for a denied plan');

  assert.deepEqual(await readReport(client), { rows: [], skippedScope: true, omittedFacts: false });
});

test('a revoked plan permission during supplemental reads excludes the plan', async () => {
  const client = reportClient(async ({ planId }) => {
    if (planId.startsWith('Z')) throw backendFailure(403, 'SALES_PLAN_FORBIDDEN');
  });
  const { rows, skippedScope, omittedFacts } = await readReport(client);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(18).map(Number), [300, 0, 0, 300, 34512, 34512]);
  assert.equal(skippedScope, true);
  assert.equal(omittedFacts, false);
});

test('version changes during report enrichment fail the final scope check', async () => {
  const client = reportClient(async (query, inputs) => {
    if (query.planId.startsWith('M')) inputs[0].plan.versionId = 'new-version';
  });
  await assert.rejects(
    m.readSalesPlanMonthlyReport(client, {
      month: '2026-11',
      signal: new AbortController().signal,
      statusText: () => '',
    }),
    { code: 'REPORT_VERSION_CHANGED' },
  );
});

test('missing, denied or incomplete report facts cannot become a report of zeros', async () => {
  const client = reportClient();
  delete client.reportBatch;
  await assert.rejects(
    m.readSalesPlanMonthlyReport(client, {
      month: '2026-11',
      signal: new AbortController().signal,
      statusText: () => '',
    }),
    { code: 'REPORT_HOST_UPDATE_REQUIRED' },
  );
  client.reportBatch = reportBatchFixture(client);
  for (const invoke of [
    async () => {
      throw Error('FIELD_NOT_PUBLISHED');
    },
    async () => ({ planId: 'wrong', versionId: 'wrong', month: '2026-11', rows: [] }),
  ]) {
    client.reportFacts = { invoke };
    await assert.rejects(
      m.readSalesPlanMonthlyReport(client, {
        month: '2026-11',
        signal: new AbortController().signal,
        statusText: () => '',
      }),
    );
  }
});

test('monthly report merges customer SKU rows and preserves the confirmed 24 columns', () => {
  const rows = m.salesPlanMonthlyReportRows(
    '2026-11',
    sources(),
    () => dimensions,
    () => '审批完成',
  );
  assert.deepEqual(m.SALES_PLAN_MONTHLY_REPORT_HEADERS, [
    '分级',
    '所属基地',
    '库存组织',
    '大区',
    '省区',
    '区域名称',
    '客户类型',
    '客户组名称',
    '客户编码',
    '客户名称',
    '产品大类',
    '物料组编码',
    '物料组名称',
    '产品编码',
    '产品名称',
    '状态',
    '纠偏状态',
    '月份',
    '月初计划',
    '纠偏计划（客户）',
    '纠偏计划（品类）',
    '纠偏后计划',
    '月初计划额',
    '纠偏后计划额',
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
  assert.deepEqual(rows[0].slice(0, 3), ['工厂级', '郑州', '郑州总库存组织']);
});

test('a correction awaiting category approval uses the frozen monthly baseline when the monthly SKU is not readable', () => {
  const correction = plan('Z', '1', 4);
  for (const corrBaseQty of ['600.000', null]) {
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-12',
      [
        {
          plan: correction,
          skus: [
            sku(correction, {
              skuCode: '10002576',
              baseQty: '-73.000',
              qty: '600.000',
              corrBaseQty,
              amt: '35574.00',
              price: '59.2900',
              adjAddQty: '0.000',
              adjCutQty: '73.000',
              areaConfirmedQty: '527.000',
            }),
          ],
        },
      ],
      () => dimensions,
      () => '大区已审批',
    );
    assert.deepEqual(row.slice(18).map(Number), [600, -73, 0, 600, 35574, 35574]);
  }
});

test('approved correction-only reductions apply to the frozen monthly quantity and amount', () => {
  for (const status of [5, 10]) {
    const correction = sources()[1];
    correction.plan.status = status;
    correction.skus[0].price = '120';
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-11',
      [correction],
      () => dimensions,
      () => '审批完成',
    );
    assert.deepEqual(row.slice(18).map(Number), [300, -200, -150, 150, 34512, 18000]);
  }
});

test('derived totals can still be negative when the readable monthly plan and correction differ', () => {
  const input = sources();
  Object.assign(input[0].skus[0], { qty: '0', amt: '0' });
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    input,
    () => dimensions,
    () => '',
  );
  assert.deepEqual(row.slice(18).map(Number), [0, -200, -150, -150, 0, -17256]);
});

test('monthly report uses the existing whole-piece confirmation before computing line amounts', () => {
  const p = plan('M', '1', 1);
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    [
      {
        plan: p,
        skus: [sku(p, { qty: '8420.4', price: '75' })],
      },
    ],
    () => dimensions,
    () => '待审批',
  );
  assert.equal(Number(row[18]), 8420);
  assert.equal(Number(row[22]), 631500);
  assert.equal(Number(row[23]), 631500);
});

test('an approved monthly plan rounds its saved category confirmation rather than the original submitted quantity', () => {
  const p = plan('M', '1', 5);
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    [
      {
        plan: p,
        skus: [sku(p, { qty: '99', price: '75', categoryConfirmedQty: '10.6' })],
      },
    ],
    () => dimensions,
    () => '审批完成',
  );
  assert.equal(Number(row[18]), 11);
  assert.equal(Number(row[22]), 825);
});

test('report collection reads both plan types across every API page without node or selection filters', async () => {
  const calls = [];
  const all = [plan('M', '1', 1), plan('M', '2', 8), plan('Z', '1', 4)];
  const page = (records, q) => ({
    records: records.slice((q.pageNo - 1) * 1, q.pageNo),
    total: records.length,
    current: q.pageNo,
    size: 1,
    pages: records.length,
  });
  const client = {
    periods: { invoke: async (q) => page([reportPeriod], q) },
    list: {
      invoke: async (q) => {
        calls.push(q);
        return page(
          all.filter((p) => p.orderType === q.orderType),
          q,
        );
      },
    },
    versionSkus: {
      invoke: async ({ versionId }) => [sku(all.find((p) => p.versionId === versionId))],
    },
  };
  const result = await m.readSalesPlanMonthlyReportSources(
    { ...client, reportBatch: reportBatchFixture(client) },
    {
      month: '2026-11',
      signal: new AbortController().signal,
    },
  );
  assert.deepEqual(result.map((x) => x.plan.planId).sort(), ['M1', 'M2', 'Z1']);
  assert.equal(calls.filter((q) => q.orderType === 'M' && q.pageNo === 2).length, 2);
  assert.ok(
    calls.every(
      (q) => q.status === undefined && q.approvalRole === undefined && q.versionIds === undefined,
    ),
  );
});

test('one period with multiple plan types reads each order once per scan across period pages', async () => {
  const client = reportClient();
  const other = { ...plan('M', '10010699'), planTypeCode: 'DC' };
  client.inputs.push({ plan: other, skus: [sku(other)] });
  const types = ['Y', 'DC'];
  client.periods.invoke = async ({ pageNo, forceRefresh }) => {
    if (forceRefresh) types.reverse();
    return {
      records: [{ ...reportPeriod, planTypeCode: types[pageNo - 1] }],
      current: pageNo,
      total: 2,
      size: 1,
      pages: 2,
    };
  };
  const list = client.list.invoke;
  const orders = [];
  client.list.invoke = async (q) => {
    orders.push([q.periodId, q.orderType]);
    return list(q);
  };
  const { rows } = await readReport(client);
  assert.deepEqual(
    rows.map((row) => row[8]),
    ['10010698', '10010699'],
  );
  const scan = [
    ['period', 'M'],
    ['period', 'Z'],
  ];
  assert.deepEqual(orders, [...scan, ...scan]);
});

test('duplicate, missing, unlisted and changed period types cannot produce a report', async () => {
  const client = reportClient();
  const periodPage = (...types) => ({
    records: types.map((planTypeCode) => ({ ...reportPeriod, planTypeCode })),
    current: 1,
    total: types.length,
    size: 200,
    pages: 1,
  });
  for (const types of [['Y', 'Y'], [''], [undefined]]) {
    client.periods.invoke = async () => periodPage(...types);
    await assert.rejects(readReport(client), { code: 'INVALID_REPORT_PERIOD' });
  }
  client.periods.invoke = async () => periodPage('DC');
  await assert.rejects(readReport(client), { code: 'INVALID_REPORT_PLAN_IDENTITY' });
  client.periods.invoke = async ({ forceRefresh }) => periodPage('Y', forceRefresh ? 'XN' : 'DC');
  await assert.rejects(readReport(client), { code: 'REPORT_VERSION_CHANGED' });
});

test('only selected-month periods and versions are read, including multiple periods and the final check', async () => {
  const client = reportClient();
  const periods = [
    { periodId: 'older', periodMonth: '2026-10' },
    reportPeriod,
    { ...reportPeriod, periodId: 'second' },
  ];
  client.inputs[1].plan.periodId = 'second';
  const requested = [];
  client.periods.invoke = async ({ periodMonth, pageNo }) => {
    requested.push(periodMonth);
    const matching = periods.filter((p) => p.periodMonth === periodMonth);
    return {
      records: matching.slice(pageNo - 1, pageNo),
      total: matching.length,
      current: pageNo,
      size: 1,
      pages: matching.length,
    };
  };
  const list = client.list.invoke;
  const lists = [];
  client.list.invoke = async (q) => {
    lists.push([q.periodId, q.orderType]);
    const result = await list(q);
    const records = result.records.filter((p) => p.periodId === q.periodId);
    return { ...result, records, total: records.length, pages: records.length };
  };
  const { rows } = await readReport(client);
  assert.deepEqual(requested, Array(4).fill('2026-11'));
  const scan = [
    ['period', 'M'],
    ['period', 'Z'],
    ['second', 'M'],
    ['second', 'Z'],
  ];
  assert.deepEqual(lists, [...scan, ...scan]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][17], '2026-11');
  assert.deepEqual(rows[0].slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
  const readSkus = client.versionSkus.invoke;
  client.versionSkus.invoke = async (query) => {
    periods[2].periodMonth = '2026-12';
    return readSkus(query);
  };
  await assert.rejects(readReport(client), { code: 'REPORT_VERSION_CHANGED' });
});

test('missing or invalid month cannot start an unrestricted report and other months fail closed', async () => {
  const client = reportClient();
  const periods = client.periods.invoke;
  client.periods.invoke = async () => assert.fail('invalid month must not query any period');
  for (const month of [undefined, '', '2027-13', '2027-1']) {
    await assert.rejects(
      m.readSalesPlanMonthlyReport(client, {
        month,
        signal: new AbortController().signal,
        statusText: () => '',
      }),
      { code: 'INVALID_REPORT_MONTH' },
    );
  }
  client.periods.invoke = periods;
  const facts = client.reportFacts.invoke;
  client.reportFacts.invoke = async (q) => ({ ...(await facts(q)), month: '2026-10' });
  await assert.rejects(readReport(client), { code: 'INCOMPLETE_REPORT_FACTS' });
  client.list.invoke = async () => assert.fail('foreign periods must never trigger plan reads');
  client.periods.invoke = async () => ({
    ...(await periods()),
    records: [{ periodId: 'other', periodMonth: '2027-01' }],
  });
  await assert.rejects(readReport(client), { code: 'INVALID_REPORT_PERIOD' });
});

test('duplicate or foreign supplemental SKUs fail the report despite a matching count', async () => {
  const client = reportClient();
  const source = client.inputs[0];
  source.plan.skuCount = 2;
  source.skus.push(sku(source.plan, { id: 'second', skuCode: '009' }));
  const facts = client.reportFacts.invoke;
  for (const skuCode of ['10006285', 'unknown']) {
    client.reportFacts.invoke = async (q) => {
      const result = await facts(q);
      if (q.planId === source.plan.planId) result.rows.push({ ...dimensions, skuCode });
      return result;
    };
    await assert.rejects(readReport(client), { code: 'INCOMPLETE_REPORT_FACTS' });
  }
});

test('monthly and correction lists start together and a failed list cancels its sibling', async () => {
  const client = reportClient();
  const calls = [];
  let active;
  client.list.invoke = async ({ orderType, signal }) => {
    calls.push(orderType);
    if (orderType === 'M') throw Error('failed monthly list');
    active = signal;
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  };
  await assert.rejects(readReport(client), /failed monthly list/);
  assert.deepEqual(calls, ['M', 'Z']);
  assert.equal(active.aborted, true);
});

test('new SKUs with two empty predecessor fields use the saved confirmation and the corresponding price', () => {
  const monthly = plan('M', '1', 2);
  const correction = plan('Z', '2', 5);
  const rows = m.salesPlanMonthlyReportRows(
    '2026-11',
    [
      {
        plan: monthly,
        skus: [
          sku(monthly, { qty: '0', baseQty: '0', price: '295.00', provinceConfirmedQty: '12' }),
        ],
      },
      {
        plan: correction,
        skus: [
          sku(correction, {
            qty: '0',
            baseQty: '0',
            corrBaseQty: '0',
            amt: '0.00',
            price: '295.00',
            regionConfirmedQty: '12',
            categoryConfirmedQty: '12',
            adjAddQty: '12',
            adjCutQty: '0',
            categoryAdjAddQty: '12',
            categoryAdjCutQty: '0',
          }),
        ],
      },
    ],
    () => dimensions,
    () => '待审批',
  );
  assert.deepEqual(rows[0].slice(18).map(Number), [12, 0, 0, 12, 3540, 3540]);
  assert.deepEqual(rows[1].slice(18).map(Number), [0, 12, 12, 12, 0, 3540]);
  assert.equal(rows[1][15], '期初未提报');
  assert.equal(rows[0][16], 0);
});

test('missing classification and inventory organization are blank while unavailable fields fail', () => {
  const nullFacts = Object.fromEntries(Object.keys(dimensions).map((key) => [key, null]));
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    sources(),
    () => nullFacts,
    () => '审批完成',
  );
  assert.equal(row[0], '');
  assert.equal(row[2], '');
  assert.equal(row[6], 0);
  assert.deepEqual(row.slice(19, 22).map(Number), [-200, -150, 150]);
  assert.throws(
    () =>
      m.salesPlanMonthlyReportRows(
        '2026-11',
        sources(),
        () => undefined,
        () => '',
      ),
    /UNCONFIRMED_REPORT_FIELDS.*客户类型/,
  );
  assert.throws(
    () =>
      m.salesPlanMonthlyReportRows(
        '2026-11',
        sources(),
        () => ({ ...dimensions, customerType: undefined }),
        () => '',
      ),
    /UNCONFIRMED_REPORT_FIELDS.*客户类型/,
  );
});

test('collection rejects a version changed while details were being read, including cached list objects', async () => {
  const p = plan('M', '1');
  const page = (records) => ({
    records,
    total: records.length,
    current: 1,
    size: 200,
    pages: records.length ? 1 : 0,
  });
  const client = {
    periods: { invoke: async () => page([reportPeriod]) },
    list: { invoke: async (q) => page(q.orderType === 'M' ? [p] : []) },
    versionSkus: {
      invoke: async () => {
        const s = sku(p);
        p.versionId = 'changed';
        return [s];
      },
    },
  };
  await assert.rejects(
    m.readSalesPlanMonthlyReportSources(
      { ...client, reportBatch: reportBatchFixture(client) },
      {
        month: '2026-11',
        signal: new AbortController().signal,
      },
    ),
    { code: 'REPORT_VERSION_CHANGED' },
  );
});

test('collector fails on missing pages, wrong identities, permission denial and cancellation', async () => {
  const p = plan('M', '1');
  const page = (records) => ({
    records,
    total: records.length,
    current: 1,
    size: 200,
    pages: records.length ? 1 : 0,
  });
  const client = (overrides) => ({
    periods: { invoke: async () => page([reportPeriod]) },
    list: { invoke: async (q) => page(q.orderType === 'M' ? [p] : []) },
    versionSkus: { invoke: async () => [sku(p)] },
    ...overrides,
  });
  const read = (c, signal = new AbortController().signal) =>
    m.readSalesPlanMonthlyReportSources(
      { ...c, reportBatch: reportBatchFixture(c) },
      { month: '2026-11', signal },
    );
  await assert.rejects(
    read(client({ list: { invoke: async () => ({ ...page([p]), size: 1, pages: 2, total: 2 }) } })),
    { code: 'INCOMPLETE_REPORT_PAGE' },
  );
  await assert.rejects(read(client({ versionSkus: { invoke: async () => [] } })), {
    code: 'INCOMPLETE_REPORT_SKUS',
  });
  await assert.rejects(
    read(client({ versionSkus: { invoke: async () => [{ ...sku(p), versionId: 'foreign' }] } })),
    { code: 'INCOMPLETE_REPORT_SKUS' },
  );
  await assert.rejects(
    read(
      client({
        list: {
          invoke: async () => {
            throw new Error('PERMISSION_DENIED');
          },
        },
      }),
    ),
    /PERMISSION_DENIED/,
  );
  const controller = new AbortController();
  await assert.rejects(
    read(
      client({
        versionSkus: {
          invoke: async () => {
            controller.abort();
            return [sku(p)];
          },
        },
      }),
      controller.signal,
    ),
    { name: 'AbortError' },
  );
});

test('unrelated shipment enrichment changes do not invalidate a stable report version', async () => {
  const p = plan('M', '1');
  let read = 0;
  const page = (records) => ({
    records,
    total: records.length,
    current: 1,
    size: 200,
    pages: records.length ? 1 : 0,
  });
  const client = {
    periods: { invoke: async () => page([reportPeriod]) },
    list: {
      invoke: async (q) => page(q.orderType === 'M' ? [{ ...p, shipAmount: String(read++) }] : []),
    },
    versionSkus: { invoke: async () => [sku(p)] },
  };
  assert.equal(
    (
      await m.readSalesPlanMonthlyReportSources(
        { ...client, reportBatch: reportBatchFixture(client) },
        {
          month: '2026-11',
          signal: new AbortController().signal,
        },
      )
    ).length,
    1,
  );
});

test('report translates grading codes and leaves empty organization values blank', () => {
  const input = sources();
  Object.assign(input[0].plan, {
    baseName: '',
    areaName: null,
    provinceName: '  ',
    orgName: null,
  });
  for (const [grading, label] of [
    ['BRANCH_WH', '分仓'],
    [null, ''],
    ['', ''],
    ['  ', ''],
  ]) {
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-11',
      input,
      () => ({ ...dimensions, grading, inventoryOrganization: '' }),
      () => '审批完成',
    );
    assert.deepEqual(row.slice(0, 6), [label, '', '', '', '', '']);
  }
  assert.throws(
    () =>
      m.salesPlanMonthlyReportRows(
        '2026-11',
        sources(),
        () => ({ ...dimensions, grading: undefined }),
        () => '审批完成',
      ),
    /UNCONFIRMED_REPORT_FIELDS.*分级/,
  );
  assert.throws(
    () =>
      m.salesPlanMonthlyReportRows(
        '2026-11',
        input,
        () => ({ ...dimensions, grading: 'UNKNOWN_WH' }),
        () => '审批完成',
      ),
    { code: 'INVALID_REPORT_FIELD', columns: ['分级'] },
  );
});

test('category saved values remain excluded until category approval completes', () => {
  for (const status of [0, 1, 2, 3, 4, 6, 7, 8, 9]) {
    const input = sources();
    input[1].plan.status = status;
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-11',
      input,
      () => dimensions,
      () => '待审批',
    );
    assert.deepEqual(row.slice(18).map(Number), [300, -200, 0, 300, 34512, 34512]);
  }
});

test('zero adjustment values are business zero and unread or malformed source fields fail', () => {
  const input = sources();
  for (const field of ['adjAddQty', 'adjCutQty']) {
    for (const value of [undefined, '', 'bad', '-1', 0]) {
      const changed = structuredClone(input);
      changed[1].skus[0][field] = value;
      assert.throws(
        () =>
          m.salesPlanMonthlyReportRows(
            '2026-11',
            changed,
            () => dimensions,
            () => '',
          ),
        { code: value === undefined ? 'UNCONFIRMED_REPORT_FIELDS' : 'INVALID_REPORT_FIELD' },
      );
    }
  }
  for (const value of [null, '0', '0.000']) {
    const changed = structuredClone(input);
    Object.assign(changed[1].skus[0], {
      adjAddQty: value,
      adjCutQty: value,
      categoryConfirmedQty: '300',
    });
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-11',
      changed,
      () => dimensions,
      () => '',
    );
    assert.deepEqual(row.slice(18).map(Number), [300, 0, 0, 300, 34512, 34512]);
  }
});

test('signed decimal adjustments and each effective version price keep their exact values', () => {
  const input = sources();
  Object.assign(input[0].skus[0], { qty: '9007199254740993', price: '0.01' });
  Object.assign(input[1].skus[0], {
    adjAddQty: '0.1',
    adjCutQty: '0.3',
    corrBaseQty: '300',
    categoryConfirmedQty: '300.1',
    price: '0.02',
  });
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    input,
    () => dimensions,
    () => '',
  );
  assert.deepEqual(row.slice(18), [
    '9007199254740993',
    '-0.2',
    '0.1',
    '9007199254740993.1',
    '90071992547409.93',
    '180143985094819.86',
  ]);
});

test('DMS synchronized completion retains the approved category correction', () => {
  const input = sources();
  input[1].plan.status = 10;
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    input,
    () => dimensions,
    () => '已完成',
  );
  assert.deepEqual(row.slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
});

test('approved ordinary correction derives category change from confirmed quantity and fixed baseline', () => {
  for (const fields of [
    { categoryAdjAddQty: null, categoryAdjCutQty: null },
    { categoryAdjAddQty: '77', categoryAdjCutQty: '0' },
  ]) {
    const input = sources();
    Object.assign(input[1].skus[0], fields);
    const [row] = m.salesPlanMonthlyReportRows(
      '2026-11',
      input,
      () => dimensions,
      () => '',
    );
    assert.deepEqual(row.slice(18).map(Number), [300, -200, -150, 150, 34512, 17256]);
  }
});

test('completed correction requires read category confirmation and baseline while pending nodes do not', () => {
  for (const status of [5, 10]) {
    for (const field of ['categoryConfirmedQty', 'corrBaseQty']) {
      for (const value of [undefined, null, '', 'bad', '-1', 0]) {
        const input = sources();
        input[1].plan.status = status;
        input[1].skus[0][field] = value;
        assert.throws(
          () =>
            m.salesPlanMonthlyReportRows(
              '2026-11',
              input,
              () => dimensions,
              () => '',
            ),
          { code: value === undefined ? 'UNCONFIRMED_REPORT_FIELDS' : 'INVALID_REPORT_FIELD' },
        );
      }
    }
  }
  const input = sources();
  input[1].plan.status = 4;
  Object.assign(input[1].skus[0], {
    categoryConfirmedQty: undefined,
    corrBaseQty: undefined,
    categoryAdjAddQty: undefined,
    categoryAdjCutQty: undefined,
  });
  const [row] = m.salesPlanMonthlyReportRows(
    '2026-11',
    input,
    () => dimensions,
    () => '',
  );
  assert.deepEqual(row.slice(18).map(Number), [300, -200, 0, 300, 34512, 34512]);
});

test('report batches only selected versions and rejects swapped or incomplete results', async () => {
  const client = reportClient();
  const invoke = client.reportBatch.invoke;
  const calls = [];
  const list = client.list.invoke;
  client.list.invoke = async (q) => {
    assert.equal(q.forReport, true);
    return list(q);
  };
  client.reportBatch.invoke = async (input) => {
    calls.push(input);
    return invoke(input);
  };
  await readReport(client);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].month, '2026-11');
  assert.deepEqual(
    calls[0].plans,
    client.inputs.map(({ plan: { planId, versionId } }) => ({ planId, versionId })),
  );
  client.reportBatch.invoke = async (input) => (await invoke(input)).reverse();
  await assert.rejects(readReport(client), { code: 'INVALID_REPORT_PLAN_IDENTITY' });
  client.reportBatch.invoke = async (input) => (await invoke(input)).slice(1);
  await assert.rejects(readReport(client), { code: 'INCOMPLETE_REPORT_BATCH' });
});

test('report fetches 201 plans in bounded batches and rechecks the month and workflow before export', async () => {
  const client = reportClient();
  client.inputs.length = 0;
  for (let i = 0; i < 201; i++) {
    const item = plan('M', String(i + 1));
    client.inputs.push({ plan: item, skus: [sku(item)] });
  }
  const scans = [];
  const periods = client.periods.invoke;
  client.periods.invoke = async (query) => {
    scans.push([query.periodMonth, query.periodsOnly, query.forceRefresh]);
    return periods(query);
  };
  const list = client.list.invoke;
  client.list.invoke = async (q) => {
    const page = await list(q);
    return {
      ...page,
      records: page.records.slice((q.pageNo - 1) * q.pageSize, q.pageNo * q.pageSize),
      pages: Math.ceil(page.total / q.pageSize),
      current: q.pageNo,
    };
  };
  const invoke = client.reportBatch.invoke;
  const batches = [];
  client.reportBatch.invoke = async (query) => {
    batches.push(query.plans.length);
    return invoke(query);
  };
  const { rows } = await readReport(client);
  assert.deepEqual(batches, [200, 1]);
  assert.deepEqual(scans, [
    ['2026-11', true, undefined],
    ['2026-11', undefined, true],
  ]);
  assert.equal(rows.length, 201);
});
