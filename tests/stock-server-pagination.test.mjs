import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
const config = JSON.parse(await readFile('business/inventory-aqkc/sql.config.json', 'utf8'));
const bundle = await build({
  stdin: {
    contents:
      "export * from './business/inventory-aqkc/source/inventory-light-plugins/src/configured-stock.ts';export{dailySummaryQuery}from'./business/shared/daily-summary.ts';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const {
  readConfiguredStockPage,
  readTurnoverCandidates,
  freezeThreshold,
  turnoverCandidate,
  readConfiguredStockSummary,
  readConfiguredHealthSummary,
  startConfiguredStockReadCycle,
  dailySummaryQuery,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);
const now = new Date('2026-10-15T01:00:00Z');
async function waitFor(predicate) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    assert.ok(Date.now() < end, 'expected asynchronous read did not settle');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
function source() {
  const calls = [];
  const execute = async (_, call) => {
    if (['summary.snapshot', 'summary.bootstrap'].includes(call.queryId)) return { rows: [] };
    calls.push(call);
    const columns = config.queries[call.queryId].resultColumns;
    let rows;
    if (call.queryId === 'calendar.target_plan_versions')
      rows = [{ month: '2026-10-01', inventory_version: '月初', usable_plan_rows: 1 }];
    else if (call.queryId === 'source.health-date') rows = [{ day: '2026-10-14' }];
    else if (call.queryId === 'page.dashboard-groups')
      rows = [
        { ...Object.fromEntries(columns.map((c) => [c, null])), base: '郑州', category: '汤圆' },
      ];
    else if (call.queryId === 'page.sku-detail.count') rows = [{ total: 25 }];
    else if (call.queryId === 'page.sku-detail.atomic')
      rows = Array.from(
        { length: Math.min(call.values.page_size, 25 - call.values.offset) },
        (_, i) => ({
          ...Object.fromEntries(columns.map((c) => [c, null])),
          base: '郑州',
          sku: String(call.values.offset + i),
          inventory: 0,
          stock_source_rows: 1,
          target_source_rows: 0,
          page_scope_total: 25,
          page_row_present: 1,
        }),
      );
    else throw Error('unexpected full-table read ' + call.queryId);
    return { rows, returnedColumns: columns, rejectedColumns: [], configVersion: 'v1' };
  };
  return { calls, execute };
}
test('SKU paging reads ten database rows, then fresh offset rows using the same snapshot scope', async () => {
  const io = source();
  const first = await readConfiguredStockPage({ base: '郑州' }, { ...io, now });
  assert.equal(first.total, 25);
  assert.equal(first.rows.length, 10);
  const boundary = io.calls.length;
  const second = await readConfiguredStockPage(
    { base: '郑州', page: 2, readContext: first.readContext },
    { ...io, now },
  );
  assert.equal(second.rows.length, 10);
  assert.equal(second.rows[0]['safety_stock.material_code'], '10');
  assert.deepEqual(
    io.calls.slice(boundary).map((c) => c.queryId),
    ['page.sku-detail.atomic'],
  );
  assert.deepEqual(
    io.calls
      .filter((c) => c.queryId === 'page.sku-detail.atomic')
      .map((c) => [c.values.page_size, c.values.offset]),
    [
      [10, 0],
      [10, 10],
    ],
  );
  assert.equal(second.rows[0]['safety_stock.current_inventory'], 0);
});
test('search, risk and sort are sent to SQL before paging; literal wildcard input is escaped', async () => {
  const io = source();
  await readConfiguredStockPage(
    {
      base: '郑州',
      category: '未分类',
      query: 'a%_b',
      risks: ['缺失目标'],
      sort: { key: 'current', direction: 'desc' },
    },
    { ...io, now },
  );
  const values = io.calls.find((c) => c.queryId === 'page.sku-detail.atomic').values;
  assert.equal(values.search_pattern, '%a\\%\\_b%');
  assert.equal(values.category_mode, 'missing');
  assert.equal(values.sort_field, 'inventory');
  assert.equal(values.sort_direction, 'desc');
  assert.deepEqual(values.risks, ['无目标']);
});
test('changed configuration between page turns cannot mix snapshot and page data', async () => {
  const io = source();
  const first = await readConfiguredStockPage({ base: '郑州' }, { ...io, now });
  let count = 0;
  await assert.rejects(
    readConfiguredStockPage(
      { base: '郑州', page: 2, readContext: first.readContext },
      {
        now,
        execute: async (...args) => {
          if (['summary.snapshot', 'summary.bootstrap'].includes(args[1].queryId))
            return io.execute(...args);
          count++;
          return { ...(await io.execute(...args)), configVersion: 'v2' };
        },
      },
    ),
    { code: 'QUERY_CONFIG_CHANGED' },
  );
  assert.equal(count, 1);
});
test('partial pages fail rather than presenting a complete-looking count', async () => {
  const io = source();
  await assert.rejects(
    readConfiguredStockPage(
      { base: '郑州' },
      {
        now,
        execute: async (...args) => {
          const r = await io.execute(...args);
          if (args[1].queryId === 'page.sku-detail.atomic') r.rows.pop();
          return r;
        },
      },
    ),
    { code: 'RESULT_INCOMPLETE' },
  );
});

test('missing batch age facts cannot turn an age risk filter into an empty-success page', async () => {
  const io = source();
  for (const risk of ['预警', '正常'])
    await assert.rejects(
      readConfiguredStockPage({ base: '郑州', tab: '货龄结构', risks: [risk] }, { ...io, now }),
      { code: 'FILTER_SOURCE_UNAVAILABLE' },
    );
  assert.equal(io.calls.length, 0);
});

test('stock date lookup starts before the target calendar resolves', async () => {
  const io = source();
  const calendar = Promise.withResolvers();
  const seen = new Set();
  const read = readConfiguredStockPage(
    { base: '郑州' },
    {
      now,
      execute: async (...args) => {
        const { queryId } = args[1];
        seen.add(queryId);
        if (queryId === 'calendar.target_plan_versions') await calendar.promise;
        return io.execute(...args);
      },
    },
  );
  try {
    await waitFor(
      () => seen.has('calendar.target_plan_versions') && seen.has('source.health-date'),
    );
    assert.ok(!seen.has('page.sku-detail.atomic'));
  } finally {
    calendar.resolve();
    await read;
  }
});

test('base drill requests reuse only date/version metadata within one refresh cycle', async () => {
  const io = source(),
    cycle = new AbortController();
  startConfiguredStockReadCycle?.(cycle.signal);
  try {
    await readConfiguredStockPage({ base: '郑州' }, { ...io, now });
    const n = io.calls.length;
    await readConfiguredStockPage({ base: '华东' }, { ...io, now });
    assert.deepEqual(
      io.calls.slice(n).map((c) => c.queryId),
      ['page.sku-detail.atomic'],
    );
    assert.deepEqual(io.calls.at(-1).values.bases, ['华东']);
    cycle.abort();
    startConfiguredStockReadCycle?.(new AbortController().signal);
    const next = io.calls.length;
    await readConfiguredStockPage({ base: '华东' }, { ...io, now });
    assert.equal(
      io.calls.slice(next).length,
      3,
      'refresh must resolve both metadata sources again',
    );
  } finally {
    startConfiguredStockReadCycle?.();
  }
});

test('landing summary and a later SKU drill share metadata, never their business rows', async () => {
  const io = source();
  startConfiguredStockReadCycle(new AbortController().signal);
  try {
    await readConfiguredStockSummary(undefined, { ...io, now });
    const n = io.calls.length;
    const page = await readConfiguredStockPage({ base: '郑州' }, { ...io, now });
    assert.equal(page.rows.length, 10);
    assert.deepEqual(
      io.calls.slice(n).map((c) => c.queryId),
      ['page.sku-detail.atomic'],
    );
  } finally {
    startConfiguredStockReadCycle();
  }
});

test('base cards and structure use actual shipments from the same stock day when the plan month moves forward', async () => {
  const calls = [];
  const execute = async (_request, call) => {
    const { queryId, values } = call;
    calls.push(call);
    const columns = config.queries[queryId].resultColumns;
    if (queryId === 'summary.bootstrap') {
      const members = config.dailySummary.bundle.members;
      return {
        configVersion: 'v1',
        returnedColumns: columns,
        rows: members.map((member) => ({
          batch_id: 'batch-stock-day',
          business_date: '2026-11-24',
          stock_date: '2026-11-24',
          target_month: '2026-11-01',
          default_inventory_version: '纠偏',
          plan_scope_locked: 0,
          bundle_part: member.part,
          bundle_scope_total: members.length,
          bundle_total: member.part === 'scalar' ? 1 : 0,
          bundle_present: member.part === 'scalar' ? 1 : null,
          [member.columns.day ?? 'v6']: '2026-11-24',
        })),
      };
    }
    const rows = {
      'calendar.target_plan_versions': [
        { month: '2026-12-01', inventory_version: '滚动', usable_plan_rows: 1 },
        { month: '2026-11-01', inventory_version: '纠偏', usable_plan_rows: 1 },
      ],
      'source.health-date': [{ day: '2026-11-24' }],
      'snapshot.source.health-date': [{ day: '2026-11-24' }],
    }[queryId];
    if (rows) return { configVersion: 'v1', returnedColumns: columns, rows };

    const snapshot = queryId.startsWith('snapshot.');
    assert.equal(values.stock_date, '2026-11-24');
    assert.equal(values.month, snapshot ? '2026-11-01' : '2026-12-01');
    assert.equal(values.inventory_version, snapshot ? '纠偏' : '滚动');
    if (snapshot) assert.equal(values.summary_batch_id, 'batch-stock-day');
    assert.deepEqual(values.bases, ['郑州']);
    if (queryId === 'snapshot.base-over60-sku-count')
      return { configVersion: 'v1', returnedColumns: columns, rows: [{ over60_sku_count: 2 }] };
    const row = {
      ...Object.fromEntries(columns.map((key) => [key, null])),
      ...(queryId.includes('structure') ? { level: '汤圆' } : { base: '郑州', category: '汤圆' }),
      ...(snapshot
        ? { inventory: 9900, review_turn_inventory: 120, review_turn_daily: 0 }
        : { inventory: 120, sales_plan_qty: 310 }),
    };
    return { configVersion: 'v1', returnedColumns: columns, rows: [row] };
  };
  const options = { execute, now: new Date('2026-11-24T07:00:00Z') };
  for (const structure of [undefined, { groupBy: 'category' }]) {
    const result = await readConfiguredStockSummary(['郑州'], { ...options, structure });
    assert.equal(result.scope.targetMonth, '2026-12-01');
    assert.equal(result.groups[0].inventory, 120);
    assert.equal(result.groups[0].sales_plan_qty, 310);
    assert.equal(result.groups[0].review_turn_inventory, 120);
    assert.equal(result.groups[0].review_turn_daily, 0);
    assert.equal(result.over60Skus, structure ? null : 2);
  }
  assert.ok(calls.some(({ queryId }) => queryId === 'snapshot.page.dashboard-groups'));
  assert.ok(calls.some(({ queryId }) => queryId === 'snapshot.page.structure-groups'));
});

test('published base plan scope keeps the same-month alternative for cards and structure', async () => {
  const calls = [];
  let bootstrapUnavailable = false;
  const execute = async (_request, call) => {
    const { queryId, values } = call;
    calls.push(queryId);
    const columns = config.queries[queryId].resultColumns;
    if (queryId === 'summary.bootstrap' && bootstrapUnavailable)
      throw Object.assign(Error('汇总查询超时'), { code: 'GEA_SQL_QUERY_TIMEOUT' });
    if (queryId === 'summary.snapshot')
      return {
        configVersion: 'v1',
        returnedColumns: columns,
        rows: [
          {
            batch_id: 'batch-selected-plan',
            business_date: '2026-11-26',
            stock_date: '2026-11-25',
            target_month: '2026-12-01',
            default_inventory_version: '纠偏',
            plan_scope_locked: 1,
          },
        ],
      };
    if (queryId === 'summary.bootstrap') {
      return {
        configVersion: 'v1',
        returnedColumns: columns,
        rows: config.dailySummary.bundle.members.map((member) => ({
          batch_id: 'batch-selected-plan',
          business_date: '2026-11-26',
          stock_date: '2026-11-25',
          target_month: '2026-12-01',
          default_inventory_version: '纠偏',
          plan_scope_locked: 1,
          bundle_part: member.part,
          bundle_scope_total: config.dailySummary.bundle.members.length,
          bundle_total: member.part === 'scalar' ? 1 : 0,
          bundle_present: member.part === 'scalar' ? 1 : null,
          [member.columns.day ?? 'v6']: '2026-11-25',
        })),
      };
    }
    if (queryId === 'snapshot.base-over60-sku-count') {
      assert.equal(values.month, '2026-12-01');
      assert.equal(values.stock_month, '2026-11-01');
      return { configVersion: 'v1', returnedColumns: columns, rows: [{ over60_sku_count: 1 }] };
    }
    assert.ok(queryId.startsWith('snapshot.'), queryId);
    assert.equal(values.summary_batch_id, 'batch-selected-plan');
    assert.equal(values.month, '2026-12-01');
    assert.equal(values.inventory_version, '纠偏');
    assert.equal(values.stock_date, '2026-11-25');
    return {
      configVersion: 'v1',
      returnedColumns: columns,
      rows: [
        {
          ...Object.fromEntries(columns.map((key) => [key, null])),
          ...(queryId.includes('structure')
            ? { level: '汤圆' }
            : { base: '郑州', category: '汤圆' }),
          inventory: 100,
          sales_plan_qty: 310,
          review_turn_daily: 10,
        },
      ],
    };
  };
  for (const structure of [undefined, { groupBy: 'category' }]) {
    const result = await readConfiguredStockSummary(['郑州'], {
      execute,
      now: new Date('2026-11-26T07:00:00Z'),
      structure,
    });
    assert.equal(result.scope.targetMonth, '2026-12-01');
    assert.equal(result.scope.versionLabel, '纠偏');
    assert.equal(result.scope.fallbackUsed, true);
    assert.equal(result.groups[0].inventory, 100);
    assert.equal(result.over60Skus, structure ? null : 1);
  }
  assert.ok(!calls.includes('calendar.target_plan_versions'));
  assert.ok(calls.includes('snapshot.page.dashboard-groups'));
  assert.ok(calls.includes('snapshot.page.structure-groups'));
  assert.ok(!calls.includes('snapshot.source.health-date'));
  bootstrapUnavailable = true;
  calls.length = 0;
  const result = await readConfiguredStockSummary(['郑州'], {
    execute: (...args) => execute(...args),
    now: new Date('2026-11-26T07:00:00Z'),
  });
  assert.equal(result.groups[0].inventory, 100);
  assert.ok(calls.includes('summary.snapshot'));
  assert.ok(!calls.includes('summary.first-screen'));
});

test('base cards, structure and SKU rows share the available rolling plan when month-start demand is missing', async () => {
  const io = source();
  const calls = [];
  const execute = async (request, call) => {
    calls.push(call);
    const columns = config.queries[call.queryId].resultColumns;
    if (call.queryId === 'calendar.target_plan_versions') {
      assert.deepEqual(call.values.plan_months, ['2026-10-01', '2026-11-01']);
      return {
        configVersion: 'v1',
        returnedColumns: columns,
        rows: [
          { month: '2026-11-01', inventory_version: '月初', usable_plan_rows: 0 },
          { month: '2026-11-01', inventory_version: '滚动', usable_plan_rows: 2 },
          { month: '2026-10-01', inventory_version: '纠偏', usable_plan_rows: 4 },
        ],
      };
    }
    if (call.queryId === 'page.structure-groups')
      return {
        configVersion: 'v1',
        returnedColumns: columns,
        rows: [Object.fromEntries(columns.map((key) => [key, key === 'level' ? '郑州' : 1]))],
      };
    return io.execute(request, call);
  };
  const options = { execute, now: new Date('2026-10-24T01:00:00Z') };
  startConfiguredStockReadCycle(new AbortController().signal);
  try {
    const cards = await readConfiguredStockSummary(undefined, options);
    const structure = await readConfiguredStockSummary(undefined, {
      ...options,
      structure: { groupBy: 'base' },
    });
    const page = await readConfiguredStockPage({ base: '郑州' }, options);
    assert.deepEqual(cards.scope, structure.scope);
    assert.equal(cards.scope.versionLabel, '滚动');
    assert.equal(cards.scope.fallbackUsed, true);
    assert.equal(page.readContext.version, '滚动');
    assert.equal(
      calls.filter((call) => call.queryId === 'calendar.target_plan_versions').length,
      1,
    );
    for (const call of calls.filter((call) => call.queryId.startsWith('page.'))) {
      assert.equal(call.values.inventory_version, '滚动');
      assert.equal(call.values.month, '2026-11-01');
      assert.equal(call.values.stock_month, '2026-10-01');
    }
  } finally {
    startConfiguredStockReadCycle();
  }
});

test('cancelling a drill does not cancel another consumer of the refresh metadata', async () => {
  const io = source(),
    cycle = new AbortController(),
    caller = new AbortController();
  startConfiguredStockReadCycle(cycle.signal);
  const release = [];
  const execute = async (...args) => {
    if (['calendar.target_plan_versions', 'source.health-date'].includes(args[1].queryId))
      await new Promise((r) => release.push(r));
    return io.execute(...args);
  };
  try {
    const first = readConfiguredStockPage(
      { base: '郑州' },
      { now, execute, signal: caller.signal },
    );
    const aborted = assert.rejects(first, { name: 'AbortError' });
    await waitFor(() => release.length === 2);
    const second = readConfiguredStockPage({ base: '华东' }, { now, execute });
    caller.abort();
    release.forEach((f) => f());
    await aborted;
    assert.equal((await second).rows.length, 10);
    assert.equal(io.calls.filter((c) => c.queryId === 'source.health-date').length, 1);
    assert.equal(io.calls.filter((c) => c.queryId === 'page.sku-detail.atomic').length, 1);
  } finally {
    cycle.abort();
    startConfiguredStockReadCycle();
  }
});

test('aborted refresh cannot seed its replacement and changed config still rejects a drill', async () => {
  const io = source(),
    cycle = new AbortController();
  startConfiguredStockReadCycle(cycle.signal);
  try {
    await readConfiguredStockPage({ base: '郑州' }, { ...io, now });
    await assert.rejects(
      readConfiguredStockPage(
        { base: '华东' },
        {
          now,
          execute: async (...args) => ({ ...(await io.execute(...args)), configVersion: 'v2' }),
        },
      ),
      { code: 'QUERY_CONFIG_CHANGED' },
    );
    cycle.abort();
    const n = io.calls.length;
    await assert.rejects(readConfiguredStockPage({ base: '华东' }, { ...io, now }), {
      name: 'AbortError',
    });
    assert.equal(io.calls.length, n);
    startConfiguredStockReadCycle(new AbortController().signal);
    await readConfiguredStockPage({ base: '华东' }, { ...io, now });
    assert.equal(io.calls.length - n, 3);
  } finally {
    startConfiguredStockReadCycle();
  }
});

test('base SKU rows publish the actual rolling shipment total and keep a real zero', async () => {
  const io = source();
  const result = await readConfiguredStockPage(
    { base: '郑州' },
    {
      now,
      execute: async (...args) => {
        const result = await io.execute(...args);
        if (args[1].queryId === 'page.sku-detail.atomic')
          result.rows.forEach((row, i) => {
            row.rolling_ship_positive = i === 0 ? 75 : 0;
          });
        return result;
      },
    },
  );
  assert.equal(result.rows[0]['safety_stock.last_30d_shipment_quantity'], 75);
  assert.equal(result.rows[1]['safety_stock.last_30d_shipment_quantity'], 0);
});

test('landing inventory is published while target analysis waits; a failed analysis cannot retract it', async () => {
  const io = source(),
    progress = [];
  let rejectFull;
  const execute = async (request, call) => {
    if (call.queryId === 'page.inventory-groups')
      return {
        configVersion: 'v1',
        rows: [
          { base: '郑州', category: '汤圆', row_count: 1, inventory: 100, inventory_count: 1 },
        ],
      };
    if (call.queryId === 'page.dashboard-groups')
      return new Promise((_, reject) => {
        rejectFull = reject;
      });
    return io.execute(request, call);
  };
  const job = readConfiguredStockSummary(undefined, {
    execute,
    now,
    onInventory: (value) => progress.push(value),
  });
  await waitFor(() => rejectFull && progress.length);
  const early = progress[0];
  rejectFull(Object.assign(Error('analysis failed'), { code: 'GEA_QUERY_FAILED' }));
  await assert.rejects(job, { code: 'GEA_QUERY_FAILED' });
  assert.equal(early?.groups[0].inventory, 100);
  assert.equal(early.day, '2026-10-14');
});

test('a slow optional inventory query cannot hold a successful full dashboard or replace it later', async () => {
  const io = source(),
    progress = [];
  let finish, complete;
  const execute = async (request, call) => {
    if (call.queryId === 'page.inventory-groups')
      return new Promise((resolve) => {
        finish = () =>
          resolve({
            configVersion: 'v1',
            rows: [
              { base: '郑州', category: '汤圆', row_count: 1, inventory: 999, inventory_count: 1 },
            ],
          });
      });
    const result = await io.execute(request, call);
    if (call.queryId === 'page.dashboard-groups')
      Object.assign(result.rows[0], { inventory: 100, target: 80 });
    return result;
  };
  const job = readConfiguredStockSummary(undefined, {
    execute,
    now,
    onInventory: (value) => progress.push(value),
  }).then((value) => {
    complete = value;
    return value;
  });
  await waitFor(() => finish && complete);
  const early = complete;
  finish();
  await job;
  await new Promise(setImmediate);
  assert.equal(early?.groups[0].inventory, 100);
  assert.equal(early.groups[0].target, 80);
  assert.equal(progress.length, 0);
});

test('base inventory and age cards share the batch date without coupling target failures', async () => {
  startConfiguredStockReadCycle(new AbortController().signal);
  const io = source();
  const execute = async (...args) => {
    if (args[1].queryId === 'page.health-groups') {
      const columns = config.queries['page.health-groups'].resultColumns;
      return {
        configVersion: 'v1',
        rows: [
          {
            ...Object.fromEntries(columns.map((key) => [key, null])),
            level: '郑州',
            average_age: 20,
            weighted_age_sum: 200,
            age_weight_qty: 10,
            max_age: 30,
          },
        ],
      };
    }
    return io.execute(...args);
  };
  try {
    const [stock, health] = await Promise.all([
      readConfiguredStockSummary(undefined, { now, execute }),
      readConfiguredHealthSummary(undefined, undefined, { now, execute }),
    ]);
    assert.equal(stock.day, health.snapshotDate);
    assert.equal(io.calls.filter((call) => call.queryId === 'source.health-date').length, 1);
    startConfiguredStockReadCycle(new AbortController().signal);
    const oldMonth = async (...args) =>
      args[1].queryId === 'source.health-date'
        ? { configVersion: 'v1', rows: [{ day: '2026-09-30' }] }
        : execute(...args);
    const [missingStock, validHealth] = await Promise.allSettled([
      readConfiguredStockSummary(undefined, { now, execute: oldMonth }),
      readConfiguredHealthSummary(undefined, undefined, { now, execute: oldMonth }),
    ]);
    assert.equal(missingStock.status, 'rejected');
    assert.equal(missingStock.reason.code, 'INVALID_SOURCE_DATE');
    assert.equal(validHealth.status, 'fulfilled');
    assert.equal(validHealth.value.snapshotDate, '2026-09-30');
  } finally {
    startConfiguredStockReadCycle();
  }
});

test('a selected base retains its final scope while remaining eligible for the daily SKU summary', async () => {
  const io = source();
  await readConfiguredStockPage({ base: '华南' }, { ...io, now });
  const values = io.calls.find((call) => call.queryId === 'page.sku-detail.atomic').values;
  assert.equal(values.bases_enabled, true);
  assert.deepEqual(values.bases, ['华南']);
  assert.deepEqual(values.order_bases, ['华南']);
  const routed = dailySummaryQuery(
    config.queries['page.sku-detail.atomic'],
    {
      kind: 'ready',
      batchId: 'BATCH',
      businessDate: '2026-10-15',
      stockDate: '2026-10-14',
      targetMonth: '2026-10-01',
      defaultInventoryVersion: '月初',
    },
    values,
  );
  assert.equal(routed?.queryId, 'snapshot.page.sku-detail.atomic');
});

test('正式 SAP 清单按实际库存与当日门槛分页，允许新增物料和目标周转缺失项', async () => {
  const calls = [];
  const result = await readTurnoverCandidates(['华东基地', '濮阳'], new AbortController().signal, {
    managed: true,
    now: new Date('2026-12-14T17:00:00Z'),
    execute: async (request, { queryId, values }) => {
      const reply = (rows) => ({
        rows,
        returnedColumns: config.queries[queryId].resultColumns,
        configVersion: 'v1',
      });
      if (queryId === 'summary.snapshot')
        return reply([
          {
            batch_id: 'inventory_20261215094516000000',
            business_date: '2026-12-15',
            stock_date: '2026-12-15',
            target_month: '2026-12-01',
            default_inventory_version: '月初',
            plan_scope_locked: 1,
          },
        ]);
      assert.deepEqual(values.bases, ['华东']);
      assert.equal(values.threshold, 20);
      assert.equal(values.skus, undefined);
      assert.match(request.sql, /m.stock_date = :gea_p3/);
      assert.doesNotMatch(request.sql, /m.sku IN/);
      if (queryId === 'snapshot.turnover-stock.count') return reply([{ total: 202 }]);
      assert.equal(queryId, 'snapshot.turnover-stock');
      calls.push(values.offset);
      return reply(
        Array.from({ length: values.offset === 0 ? 200 : 2 }, (_, index) => {
          const n = values.offset + index;
          return {
            base: '华东',
            sku: String(20000000 + n),
            material_name: '测试',
            category: '面点',
            inventory: n < 200 ? 40 : 30,
            target_daily_demand: 2,
            monthly_demand: 62,
            plan_version: '月初',
            target: n === 200 ? null : 2,
            stock_source_rows: 1,
            target_source_rows: 1,
          };
        }),
      );
    },
  });
  assert.deepEqual(calls, [0, 200]);
  assert.equal(result.rows.length, 201);
  assert.equal(result.rows[0].days, 20);
  assert.equal(result.rows.at(-1).sku, '20000200');
  assert.equal(result.rows.at(-1).targetDays, null);
});

test('基地冻结候选跟随基地库存的发布批次和月初回退版本', async () => {
  const batch = {
    batch_id: 'inventory_20261208094516000000',
    business_date: '2026-12-08',
    stock_date: '2026-12-08',
    target_month: '2026-12-01',
    default_inventory_version: '月初',
    plan_scope_locked: 1,
  };
  const options = {
    now: new Date('2026-12-08T06:00:00Z'),
    execute: async (_request, call) => {
      const { queryId, values } = call;
      const columns = config.queries[queryId].resultColumns;
      const response = (rows) => ({ rows, returnedColumns: columns, configVersion: 'v1' });
      if (queryId === 'summary.snapshot') return response([batch]);
      if (queryId === 'summary.bootstrap') {
        const members = config.dailySummary.bundle.members;
        return response(
          members.map((member) => ({
            ...batch,
            bundle_part: member.part,
            bundle_scope_total: members.length,
            bundle_total: member.part === 'scalar' ? 1 : 0,
            bundle_present: member.part === 'scalar' ? 1 : null,
            [member.columns.day ?? 'v6']: batch.stock_date,
          })),
        );
      }
      assert.equal(values.summary_batch_id, batch.batch_id);
      assert.equal(values.stock_date, batch.stock_date);
      assert.equal(values.month, batch.target_month);
      assert.equal(values.inventory_version, batch.default_inventory_version);
      assert.deepEqual(values.bases, ['华东']);
      if (queryId === 'snapshot.freeze-stock') {
        assert.deepEqual(values.skus, ['10000055']);
        assert.match(_request.sql, /m.sku IN \(:gea_p7\)/);
        assert.match(_request.sql, /LIMIT 200$/);
        return response([
          {
            ...Object.fromEntries(columns.map((key) => [key, null])),
            base: '华东',
            sku: '10000055',
            inventory: 10,
            target_daily_demand: 2,
            monthly_demand: 62,
            plan_version: '月初',
            target: 20,
            target_source_rows: 1,
            stock_source_rows: 1,
          },
        ]);
      }
      if (['snapshot.page.base-stock.count', 'snapshot.turnover-stock.count'].includes(queryId))
        return response([{ total: 1 }]);
      assert.ok(
        [
          'snapshot.turnover-stock',
          'snapshot.page.base-stock',
          'snapshot.page.sku-detail.atomic',
        ].includes(queryId),
        queryId,
      );
      return response([
        {
          ...Object.fromEntries(columns.map((key) => [key, null])),
          base: '华东',
          sku: '10000055',
          effective_version: '月初',
          inventory: 31964,
          daily_demand: 1290.32,
          target_daily_demand: 1290.32,
          monthly_demand: 40000,
          plan_version: '月初',
          target: 15483.87,
          final_target: 15483.87,
          target_source_rows: 1,
          stock_source_rows: 1,
          page_scope_total: 1,
          page_row_present: 1,
        },
      ]);
    },
  };
  const signal = new AbortController().signal;
  startConfiguredStockReadCycle(signal);
  try {
    const page = await readConfiguredStockPage(
      { base: '华东', exactSku: '10000055' },
      { ...options, signal },
    );
    const candidates = await readTurnoverCandidates(['华东基地'], signal, options);
    startConfiguredStockReadCycle(signal);
    const calls = [];
    const catalog = await readTurnoverCandidates(['华东基地'], signal, {
      ...options,
      execute: (request, call) => {
        calls.push(call.queryId);
        return options.execute(request, call);
      },
      skuFilter: ['10000055'],
      includeBelowThreshold: true,
    });
    assert.deepEqual(calls, ['summary.snapshot', 'snapshot.freeze-stock']);
    assert.deepEqual(
      catalog.rows.map((row) => [row.sku, row.days]),
      [['10000055', 5]],
    );
    assert.equal(candidates.date, batch.stock_date);
    assert.equal(candidates.threshold, 20);
    assert.deepEqual(candidates.plan, { month: '2026-12-01', version: '月初' });
    assert.equal(candidates.rows.length, 1);
    assert.equal(candidates.rows[0].target, 15483.87);
    assert.equal(candidates.rows[0].targetDays.toFixed(2), '12.00');
    assert.equal(candidates.rows[0].gap.toFixed(2), '16480.13');
    assert.equal(page.rows[0]['safety_stock.final_target_inventory'], candidates.rows[0].target);
  } finally {
    startConfiguredStockReadCycle();
  }
});

test('冻结清单使用上海业务日期的星期门槛，只缺当前周转不入选，目标为零或空入选', () => {
  assert.deepEqual(
    ['07', '08', '09', '10', '11', '12', '13'].map((day) => freezeThreshold('2026-12-' + day)),
    [21, 20, 19, 25, 24, 23, 22],
  );
  const fact = {
    base: '华东',
    sku: '0012',
    inventory: 240,
    monthly_demand: 310,
    target_daily_demand: 10,
    target: 300,
    effective_version: '滚动',
  };
  const threshold = freezeThreshold('2026-12-11');
  const [row] = turnoverCandidate(fact, threshold, 31);
  assert.equal(row.days, 24);
  assert.equal(row.targetDays, 30);
  assert.equal(row.sku, '0012');
  assert.equal(
    turnoverCandidate({ ...fact, inventory: 239.999, target: 20 }, threshold, 31).length,
    0,
  );
  assert.equal(
    turnoverCandidate(
      {
        ...fact,
        category: '调理肉制品',
        inventory: 200,
        target: 20,
      },
      threshold,
      31,
    ).length,
    0,
  );
  for (const monthly_demand of [null, '', 0, -1]) {
    assert.deepEqual(turnoverCandidate({ ...fact, monthly_demand }, threshold, 31), []);
    assert.equal(turnoverCandidate({ ...fact, monthly_demand }, null, 31)[0].days, null);
    assert.equal(
      turnoverCandidate({ ...fact, target_daily_demand: monthly_demand }, threshold, 31)[0]
        .targetDays,
      null,
    );
  }
  assert.deepEqual(
    turnoverCandidate({ ...fact, inventory: 0, stock_source_rows: 0 }, threshold, 31),
    [],
  );
  assert.equal(
    turnoverCandidate({ ...fact, inventory: 1, target: 0 }, threshold, 31)[0].targetDays,
    0,
  );
  assert.equal(
    turnoverCandidate({ ...fact, inventory: null, target: null }, threshold, 31).length,
    1,
  );
  assert.equal(
    turnoverCandidate(
      { ...fact, inventory: 100, target: 0, target_source_rows: 0 },
      threshold,
      31,
    )[0].targetDays,
    null,
  );
  const [corrected] = turnoverCandidate(
    { ...fact, target: 0, target_source_rows: 1 },
    threshold,
    31,
  );
  assert.equal(corrected.targetDays, 0);
  assert.equal(corrected.gap, 240);
});

test('展望按计划月日均计算，目标仍使用独立日均，星期门槛使用未舍入的天数', () => {
  const east = turnoverCandidate(
    {
      sku: '10000055',
      inventory: 32010,
      monthly_demand: 40000,
      target: 15070.2,
      target_daily_demand: 767.16,
    },
    20,
    31,
  )[0];
  assert.equal(east.demand.toFixed(2), '1290.32');
  assert.equal(east.days.toFixed(2), '24.81');
  assert.equal(east.targetDays.toFixed(2), '19.64');
  const zhengzhou = {
    sku: '10005604',
    inventory: 4724,
    monthly_demand: 8000,
    target: 3096.77,
    target_daily_demand: 514.03,
  };
  assert.equal(turnoverCandidate(zhengzhou, null, 31)[0].days.toFixed(2), '18.31');
  assert.deepEqual(turnoverCandidate(zhengzhou, 20, 31), []);
  assert.deepEqual(
    turnoverCandidate({ ...zhengzhou, inventory: 199.99, monthly_demand: 310 }, 20, 31),
    [],
  );
});

test('候选清单和总数整基地选最新版，剔除范围外物料，保留计划缺失的正常商品', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const fixture = `WITH agents_inv_base_sku_day AS (
SELECT '华东' AS belong_base, x.column1 AS sku,x.column2 AS material_name,x.column3 AS category,
200 AS inventory,7 AS daily_demand,140 AS target,1 AS target_source_rows,1 AS stock_source_rows,
'batch' AS inv_batch_id,'BASE_STOCK:月初' AS inv_variant_id,'2028-01-01' AS month,'2028-01-20' AS stock_date
FROM (VALUES ('A','产品A','面点'),('B','产品B','面点'),('C','产品C','面点'),
('1900','产品','面点'),('D','中试样品','面点'),('E','C出口','面点'),('F','产品','饺鲜说'),('G','满嘴鲜水饺','面点')) AS x
),agents_scm_goods_inventory_turnover_data_m AS (
SELECT '华东' AS belong_base,x.column1 AS material_code,x.column2 AS inventory_version,x.column3 AS start_date,
'2028-01-01' AS year_month,900 AS main_sales_plan_v1,x.column4 AS main_sales_plan_adj,900 AS roll_sales_plan,
0 AS transfer_out_plan_v1,200 AS transfer_out_plan_adj,0 AS transfer_out_plan_roll,
CASE WHEN x.column2='纠偏' THEN 177.42 ELSE 0 END AS final_target_inventory,
CASE WHEN x.column2='纠偏' THEN 16.13 ELSE 0 END AS avg_daily_planned_demand
FROM (VALUES ('A','月初','20271225',0),('B','月初','20271225',0),('B','纠偏','20280116',500),
('A','纠偏','20280118',210),('A','纠偏','20280118',210),('C','纠偏','20280118',211),('A','纠偏','20280121',900)) AS x
), `;
  const run = (suffix) =>
    db.prepare(
      config.queries['snapshot.turnover-stock' + suffix].request.sql.replace(/^WITH\s+/i, fixture),
    );
  const params = {
    gea_p1: '2028-01-01',
    gea_p2: '月初',
    gea_p3: '2028-01-20',
    gea_p5: '华东',
    gea_p6: '2028-01-01',
    gea_p7: 20,
    gea_p8: '2028-01-01',
    gea_p9: '20280120',
    gea_p10: '纠偏',
    gea_p11: '月初',
    gea_p12: 31,
    gea_p90001: 'batch',
  };
  const rows = run('').all({ ...params, gea_p20: 200, gea_p21: 0 });
  assert.deepEqual(
    rows.map((r) => [r.sku, r.plan_version, r.monthly_demand]),
    [
      ['A', '纠偏', 310],
      ['B', '纠偏', null],
    ],
  );
  assert.deepEqual(
    rows.map((r) => [r.sku, r.target, r.target_daily_demand, r.target_source_rows]),
    [
      ['A', 177.42, 16.13, 2],
      ['B', null, null, 0],
    ],
  );
  assert.equal(run('.count').get(params).total, rows.length);
  const withUndated = fixture.replace(
    "('A','纠偏','20280121',900)",
    "('A','纠偏','20280121',900),('B','纠偏',NULL,150),('C','月初',NULL,200)",
  );
  const query = (source) =>
    db
      .prepare(config.queries['snapshot.turnover-stock'].request.sql.replace(/^WITH\s+/i, source))
      .all({ ...params, gea_p20: 200, gea_p21: 0 });
  assert.deepEqual(
    query(fixture.replace('7 AS daily_demand,140 AS target', '0 AS daily_demand,0 AS target')),
    rows,
  );
  for (const [source, expected] of [
    [fixture.replace('200 AS inventory', 'NULL AS inventory'), ['B']],
    [fixture.replace('1 AS stock_source_rows', '0 AS stock_source_rows'), ['B']],
    [fixture.replace('THEN 177.42 ELSE 0', 'THEN 0 ELSE 0'), ['A', 'B', 'C']],
    [
      fixture
        .replace('200 AS transfer_out_plan_adj', '0 AS transfer_out_plan_adj')
        .replace('x.column4 AS main_sales_plan_adj', '0 AS main_sales_plan_adj'),
      ['B'],
    ],
  ]) {
    assert.deepEqual(
      query(source).map((row) => row.sku),
      expected,
    );
    const count = config.queries['snapshot.turnover-stock.count'].request.sql.replace(
      /^WITH\s+/i,
      source,
    );
    assert.equal(db.prepare(count).get(params).total, expected.length);
  }
  const noTarget = query(fixture.replace('THEN 16.13 ELSE 0', 'THEN 0 ELSE 0'));
  assert.deepEqual(
    noTarget.map((r) => r.sku),
    ['A', 'B', 'C'],
  );
  const conflict = query(
    fixture
      .replace("WHEN x.column2='纠偏' THEN 16.13", "WHEN x.column2='纠偏' THEN x.column4")
      .replace("('A','纠偏','20280118',210)", "('A','纠偏','20280118',209)"),
  );
  assert.equal(conflict[0].target_daily_demand, null);
  assert.deepEqual(query(withUndated), rows);
  const single =
    fixture.slice(0, fixture.lastIndexOf('FROM (VALUES')) +
    `FROM (VALUES
  ('A','纠偏','20280118',210),('A','纠偏',NULL,0),('B','纠偏',NULL,100),
  ('B','纠偏',NULL,100),('C','纠偏','',0),('B','月初','20271225',900)) AS x
), `;
  assert.deepEqual(
    query(single).map((r) => [r.sku, r.monthly_demand]),
    [
      ['A', 310],
      ['B', 200],
      ['C', 100],
    ],
  );
  const forecastSql = config.queries['forecast.plan'].request.sql;
  const plan = db.prepare(forecastSql.replace(/^WITH\s+/i, single)).all({
    gea_p1: params.gea_p8,
    gea_p2: '华东',
    gea_p3: params.gea_p9,
    gea_p4: 'B',
    gea_p5: '华东:B',
  });
  assert.equal(plan.find((r) => r.version_name === '纠偏').monthly_demand, 200);
  const missingDemand = single.replace("('B','纠偏',NULL,100)", "('B','纠偏',NULL,90)");
  assert.equal(
    query(missingDemand).some((r) => r.sku === 'B'),
    false,
  );
  const zeroTarget = missingDemand.replace('THEN 177.42 ELSE 0', 'THEN 0 ELSE 0');
  assert.equal(query(zeroTarget).find((r) => r.sku === 'B').monthly_demand, null);
});

test('冻结清单和 SKU 明细共用纠偏日均出库量，按库存日前 30 天核对调拨', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const statement = config.queries['snapshot.freeze-metrics'].request.sql;
  const history = statement.slice(
    statement.indexOf('transfer_history AS ('),
    statement.indexOf('\nSELECT s.base'),
  );
  const calculation = statement.slice(
    statement.indexOf('CASE WHEN s.inventory >= 0'),
    statement.indexOf(' ORDER BY s.base'),
  );
  for (const name of [
    'page.sku-detail',
    'page.sku-detail.atomic',
    'snapshot.page.sku-detail',
    'snapshot.page.sku-detail.atomic',
  ]) {
    const sql = config.queries[name].request.sql;
    const normalized = (text) =>
      text.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
    assert.ok(
      normalized(sql).includes(normalized(history.slice(history.indexOf('outbound AS (')))),
      name,
    );
    assert.ok(
      normalized(sql).includes(
        normalized(calculation.slice(0, calculation.indexOf(' FROM stock_rows'))),
      ),
      name,
    );
  }
  const sql = statement.replace(
    /^WITH /,
    `WITH agents_inv_base_sku_day AS (
 SELECT '华东' AS belong_base, '91000001' AS sku, '纠偏' AS effective_version,5406 AS inventory,1201.2 AS final_target,180.2 AS daily_demand,20 AS target_avg_30d_sale,1 AS stock_source_rows,1 AS target_source_rows,'current' AS inv_batch_id,'BASE_STOCK:纠偏' AS inv_variant_id,'2026-12-01' AS month,'2026-12-17' AS stock_date
 UNION ALL SELECT '华东','91000001','月初',6050,2200,200,20,1,1,'old','BASE_STOCK:月初','2026-12-01','2026-12-16'
 ),agents_scm_stock_detail_d AS (
 SELECT '华东' AS belong_base, '91000001' AS material_code, x.column1 AS the_date, x.column1 AS data_month,
 CASE WHEN x.column1='2026-12-17' THEN 999999 ELSE :qty END AS transfer_out_qty
 FROM (VALUES ${Array.from({ length: 31 }, (_, i) => "('" + new Date(Date.UTC(2026, 10, 17 + i)).toISOString().slice(0, 10) + "')").join(',')}) AS x
 ), `,
  );
  const run = (qty, start = '2026-11-17') =>
    db.prepare(sql).get({
      qty,
      gea_p1: '2026-12-01',
      gea_p2: '纠偏',
      gea_p3: '2026-12-17',
      gea_p4010: start,
      gea_p5: '华东',
      gea_p7: '91000001',
      gea_p8: '华东:91000001',
      gea_p90001: 'current',
    });
  const row = run(0);
  assert.deepEqual(
    [
      row.daily_outbound,
      row.inventory,
      row.final_target,
      row.current_days.toFixed(1),
      row.target_days.toFixed(1),
    ],
    [100.1, 5406, 1201.2, '54.0', '12.0'],
  );
  assert.equal(run(40).daily_outbound, 110.1);
  assert.equal(run(null).current_days, null);
  assert.equal(run(0, '2026-11-18').target_days, null);
});
