import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
const config = JSON.parse(await readFile('business/inventory-qll/sql.config.json', 'utf8'));
const out = await build({
  stdin: {
    contents:
      "export {readConfiguredFacts} from './business/shared/configured-facts';export {qllPublishedDate} from './business/shared/qll-published-date'; export {categoryTreeReader} from './business/shared/qll-category-tree'; export {readConfiguredOverview} from './business/shared/configured-overview'; export {createAgentQueries} from './business/shared/agent-query'; export {readConfiguredTargetScope} from './business/shared/configured-target-scope';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const {
  readConfiguredFacts,
  qllPublishedDate,
  categoryTreeReader,
  readConfiguredOverview,
  createAgentQueries,
  readConfiguredTargetScope,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64')
);
const metadata = {
  batch_id: 'batch',
  business_date: '2026-11-06',
  stock_date: '2026-11-05',
  target_month: '2026-11-01',
};
function snapshotReply(options, row = metadata) {
  return {
    rows: [row],
    returnedColumns: config.queries[options.queryId].resultColumns,
    rejectedColumns: [],
    configVersion: 'fixed',
  };
}
test('a plan version with targets but no demand falls back in publication order', async () => {
  const currentMonth = '2026-11-01';
  const nextMonth = '2026-12-01';
  const rows = [
    { month: nextMonth, inventory_version: '月初', usable_plan_rows: 0 },
    { month: nextMonth, inventory_version: '滚动', usable_plan_rows: 4 },
    { month: currentMonth, inventory_version: '纠偏', usable_plan_rows: 3 },
    { month: currentMonth, inventory_version: '月初', usable_plan_rows: 2 },
  ];
  const scope = (omit, asOf = '2026-11-24') =>
    readConfiguredTargetScope(
      createAgentQueries(config, async (_, options) => {
        assert.equal(options.queryId, 'calendar.target_plan_versions');
        assert.deepEqual(
          options.values.plan_months,
          asOf === '2026-11-24' ? [currentMonth, nextMonth] : [currentMonth],
        );
        const available = rows.filter((row) => options.values.plan_months.includes(row.month));
        return {
          ...snapshotReply(options),
          rows: available.map((row, index) =>
            omit.includes(index) ? { ...row, usable_plan_rows: 0 } : row,
          ),
        };
      }),
      asOf,
    );
  const rolling = await scope([]);
  assert.equal(rolling.targetMonth, nextMonth);
  assert.equal(rolling.inventoryVersion, '滚动');
  assert.equal(rolling.fallbackUsed, true);
  const adjusted = await scope([1]);
  assert.equal(adjusted.targetMonth, currentMonth);
  assert.equal(adjusted.inventoryVersion, '纠偏');
  assert.equal((await scope([0], '2026-11-20')).inventoryVersion, '月初');
  const allMissing = await scope([1, 2, 3]);
  assert.equal(allMissing.targetMonth, nextMonth);
  assert.equal(allMissing.inventoryVersion, '月初');
});
test('latest publication stays within the requested month; historical reads cannot use future facts', async () => {
  const execute = async (_, o) => snapshotReply(o);
  assert.equal(await qllPublishedDate(config, '2026-11-09', { execute }), '2026-11-06');
  assert.equal(await qllPublishedDate(config, '2026-11-06', { execute }), '2026-11-06');
  assert.equal(await qllPublishedDate(config, '2026-11-04', { execute }), '2026-11-04');
  assert.equal(await qllPublishedDate(config, '2026-10-31', { execute }), '2026-10-31');
  assert.equal(
    await qllPublishedDate({ ...config, agentId: 'inventory-fc' }, '2026-11-09', { execute }),
    '2026-11-09',
  );
});
test('a denied publication is never retried through original resources or replaced with zero', async () => {
  const calls = [];
  const execute = async (_, o) => {
    calls.push(o.queryId);
    throw Object.assign(Error('denied'), { code: 'DATA_PERMISSION_DENIED' });
  };
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      qllPublishedDate(config, '2026-11-09', { execute }),
      (e) => e.code === 'DATA_PERMISSION_DENIED',
    );
  assert.deepEqual(calls, ['summary.bootstrap']);
});
test('snapshot lists preserve genuine zero and unknown target independently', async () => {
  const daily = structuredClone(config);
  delete daily.dailySummary.bundle;
  const execute = async (_, o) => {
    const cols = daily.queries[o.queryId].resultColumns;
    if (o.queryId === 'summary.snapshot') return snapshotReply(o);
    if (o.queryId === 'snapshot.overview.quick-stock')
      return {
        rows: [
          {
            location_type: '基地',
            snapshot_date: '2026-11-05',
            row_count: 2,
            total_qty: 100,
            available_qty: 80,
            pack_unit_qty: 0,
            freeze_qty: 0,
          },
        ],
        returnedColumns: cols,
        rejectedColumns: [],
        configVersion: 'fixed',
      };
    if (o.queryId === 'calendar.target_plan_versions')
      return {
        rows: [{ month: '2026-11-01', inventory_version: '月初', usable_plan_rows: 1 }],
        returnedColumns: cols,
        rejectedColumns: [],
        configVersion: 'fixed',
      };
    assert.equal(o.queryId, 'snapshot.category-tree.base');
    return {
      rows: [
        { node_key: 'S0', inventory: 0, target: null, gap: null, daily: 0 },
        { node_key: 'S1', inventory: 100, target: 80, gap: 20, daily: 10 },
      ].map((r) => ({ ...Object.fromEntries(cols.map((c) => [c, null])), ...r })),
      returnedColumns: cols,
      rejectedColumns: [],
      configVersion: 'fixed',
    };
  };
  const result = await categoryTreeReader(daily, execute)(
    'base',
    { date: '2026-11-09', level: 'sku', category: '汤圆', organization: '华南' },
    new AbortController().signal,
  );
  assert.equal(result.readDate, '2026-11-06');
  assert.equal(result.rows[0].inventory, 0);
  assert.equal(result.rows[0].target, null);
  assert.equal(result.rows[0].gap, null);
  assert.equal(result.rows[1].inventory, 100);
  assert.equal(result.rows[1].gap, 20);
});

test('company metadata denial remains an error while an independently authorized channel can load', async () => {
  const calls = [];
  const execute = async (_, o) => {
    calls.push(o.queryId);
    if (o.queryId === 'summary.bootstrap')
      throw Object.assign(Error('company denied'), { code: 'DATA_PERMISSION_DENIED' });
    assert.ok(
      o.queryId === 'source.dealer-stock-date' || o.queryId.startsWith('dealer.stock.'),
      'denied company resources must not be retried',
    );
    const columns = config.queries[o.queryId].resultColumns;
    return {
      rows: [Object.fromEntries(columns.map((c) => [c, c === 'day' ? '2026-11-09' : 1]))],
      returnedColumns: columns,
      rejectedColumns: [],
      configVersion: 'fixed',
    };
  };
  const parts = await readConfiguredOverview(config, '2026-11-09', '', {
    execute,
    viewIds: ['health', 'channel-overview'],
  });
  assert.equal(parts.health.errorCode, 'DATA_PERMISSION_DENIED');
  assert.equal(parts.health.summary, undefined);
  assert.equal(parts['channel-overview'].error, undefined);
  assert.equal(parts['channel-overview'].readDate, '2026-11-09');
  assert.ok(parts['channel-overview'].summary);
  assert.equal(calls.filter((id) => id === 'summary.bootstrap').length, 1);
});

test('base fulfillment retains the base workbench current period while branch fulfillment follows the branch data day', async () => {
  const daily = structuredClone(config);
  delete daily.dailySummary.bundle;
  const calls = [];
  const execute = async (_, o) => {
    calls.push({ id: o.queryId, values: o.values });
    if (o.queryId === 'summary.snapshot') return snapshotReply(o);
    if (o.queryId.endsWith('overview.orders-by-pickup')) {
      const pickup = o.values.pickup_type;
      const base = pickup === '工厂';
      return {
        rows: [
          {
            ...Object.fromEntries(daily.queries[o.queryId].resultColumns.map((c) => [c, 0])),
            pickup_type: pickup,
            row_count: 1,
            fulfillment_order_quantity: 100,
            fulfillment_shipped_quantity: base ? 80 : 95,
            fulfillment_rate: base ? 0.8 : 0.95,
          },
        ],
        returnedColumns: daily.queries[o.queryId].resultColumns,
        rejectedColumns: [],
        configVersion: 'fixed',
      };
    }
    if (o.queryId.includes('current-shortage'))
      return {
        rows: [],
        returnedColumns: daily.queries[o.queryId].resultColumns,
        rejectedColumns: [],
        configVersion: 'fixed',
      };
    throw Error('Unexpected query ' + o.queryId);
  };
  const parts = await readConfiguredOverview(daily, '2026-11-09', '', {
    execute,
    viewIds: ['factory-overview', 'branch-overview'],
  });
  assert.equal(parts['factory-overview'].readDate, '2026-11-09');
  assert.equal(parts['factory-overview'].summary.fulfillment_rate, 0.8);
  assert.equal(parts['branch-overview'].readDate, '2026-11-06');
  assert.equal(parts['branch-overview'].summary.fulfillment_rate, 0.95);
  const orders = calls.filter((c) => c.id.endsWith('overview.orders-by-pickup'));
  assert.deepEqual(orders.map((c) => [c.values.pickup_type, c.values.end_exclusive]).sort(), [
    ['分仓', '2026-11-07'],
    ['工厂', '2026-11-10'],
  ]);
});

test('stock health without a summary route still shares the completed inventory cutoff', async () => {
  const daily = structuredClone(config);
  delete daily.dailySummary.bundle;
  const calls = [];
  const execute = async (_, call) => {
    calls.push(call);
    if (call.queryId === 'summary.snapshot')
      return snapshotReply(call, {
        ...metadata,
        stock_date: '2026-11-06',
      });
    return {
      rows: call.queryId.startsWith('source.')
        ? [{ day: '2026-11-06' }]
        : [
            {
              ...Object.fromEntries(
                daily.queries[call.queryId].resultColumns.map((k) => [k, null]),
              ),
              row_count: 0,
            },
          ],
      returnedColumns: daily.queries[call.queryId].resultColumns,
      rejectedColumns: [],
      configVersion: 'fixed',
    };
  };
  const result = await readConfiguredFacts(
    daily,
    'branch-stock',
    { asOf: '2026-11-09' },
    { execute, summaryOnly: true },
  );
  assert.equal(result.snapshotDate, '2026-11-06');
  assert.equal(
    calls.find((c) => c.queryId === 'source.branch-stock-date').values.as_of,
    '2026-11-06',
  );
});

test('national base turnover uses the released plan and its covered sales and stock', async () => {
  const row = {
    month: '2026-12-01',
    inventory_version: '滚动',
    forecast_stock_qty: 9000,
    forecast_stock_count: 3,
    forecast_plan_count: 3,
    sales_plan_qty: 6200,
    sales_plan_count: 2,
    sales_stock_covered: 2000,
    sales_plan_covered: 3100,
  };
  const scoped = structuredClone(config);
  delete scoped.queries['current-shortage.summary'];
  const calls = [];
  const execute = async (_, options) => {
    calls.push(options.queryId);
    if (options.queryId === 'summary.base-turnover') {
      assert.equal(options.values.summary_batch_id, metadata.batch_id);
      assert.equal(options.values.stock_date, metadata.stock_date);
      return snapshotReply(options, row);
    }
    return snapshotReply(options);
  };
  const { base } = await readConfiguredOverview(scoped, metadata.business_date, '', {
    execute,
    viewIds: ['base'],
  });
  assert.equal(base.inventoryVersion, '滚动');
  assert.equal(base.snapshotDate, metadata.stock_date);
  assert.equal(base.summary.matched_turnover_inventory, 2000);
  assert.equal(base.summary.matched_turnover_demand, 100);
  assert.ok(!calls.includes('calendar.target_plan_versions'));
});
