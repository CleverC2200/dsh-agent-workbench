import { sourceDetailConfig } from './fixtures/source-detail-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: ['business/shared/workspace-query.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const { readWorkspaceQuery } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);
const config = sourceDetailConfig(
  JSON.parse(await readFile('business/inventory-apsplan/sql.config.json', 'utf8')),
);
const [name, binding] = Object.entries(config.workspaceBindings).find(
  ([, b]) => b.queryId.includes('sales-accuracy') || b.queryId.includes('sales_accuracy'),
);
assert.ok(binding);

test('large workspace source does not serialize every 200-row gateway page', async () => {
  const q = config.queries[binding.queryId],
    total = 5881;
  let wave = 0,
    pending = [],
    timer,
    calls = 0,
    peak = 0;
  const execute = async (_request, { queryId, values }) => {
    calls++;
    return new Promise((resolve) => {
      pending.push(() =>
        resolve({
          configVersion: 'fixture',
          rows:
            queryId === q.pagination.countQuery
              ? [{ total }]
              : Array.from({ length: Math.min(values.page_size, total - values.offset) }, (_, i) =>
                  Object.fromEntries(
                    q.resultColumns.map((k) => [
                      k,
                      binding.keyFields.includes(k) ? String(values.offset + i) : 1,
                    ]),
                  ),
                ),
        }),
      );
      peak = Math.max(peak, pending.length);
      if (!timer)
        timer = setImmediate(() => {
          const batch = pending;
          pending = [];
          timer = undefined;
          wave++;
          batch.forEach((done) => done());
        });
    });
  };
  const rows = await readWorkspaceQuery(
    config,
    name,
    { start: '2026-10-01', end: '2026-10-19', version: '滚动', order_type: 'M' },
    { execute },
  );
  assert.equal(rows.length, total);
  console.log(
    JSON.stringify({ source: name, rows: rows.length, calls, gatewayRoundtripWaves: wave, peak }),
  );
  assert.ok(wave <= 18, `5881 rows waited for ${wave} sequential roundtrips`);
  assert.ok(peak <= 2, 'inventory collections must share the two transport slots');
});

const { createQueryClient, immutableQueryConfig } =
  await import('../business/shared/configured-query-client.mjs');
test('shared immutable registry isolates author mutations and retains each request contract', async () => {
  const original = {
    queries: {
      fact: {
        parameterSpec: { gea_p1: { name: 'value', type: 'integer' } },
        request: { sql: 'SELECT :gea_p1 AS value', parameters: { gea_p1: 1 } },
      },
    },
  };
  const snapshot = immutableQueryConfig(original);
  original.queries.fact.request.sql = 'changed';
  assert.equal(immutableQueryConfig(snapshot), snapshot);
  assert.throws(() => {
    snapshot.queries.fact.parameterSpec.gea_p1.type = 'string';
  }, TypeError);
  const requests = [];
  const execute = async (request) => {
    requests.push(request);
    return { rows: [{ value: request.parameters.gea_p1 }] };
  };
  const first = createQueryClient(snapshot, execute),
    second = createQueryClient(snapshot, execute);
  assert.equal((await first.read('fact', { value: 3 })).rows[0].value, 3);
  assert.equal((await second.read('fact', { value: 7 })).rows[0].value, 7);
  assert.ok(requests.every((r) => r.sql === 'SELECT :gea_p1 AS value'));
  await assert.rejects(second.read('fact', { value: '7' }), { code: 'PARAMETER_TYPE_MISMATCH' });
});
const registry = {
  queries: {
    list: {
      parameterSpec: {
        gea_p1: { name: 'page_size', type: 'integer', minimum: 1, maximum: 200 },
        gea_p2: { name: 'offset', type: 'integer', minimum: 0 },
      },
      request: { sql: 'SELECT value AS value', parameters: {} },
      pagination: { countQuery: 'count' },
    },
    count: { parameterSpec: {}, request: { sql: 'SELECT COUNT(*) AS total', parameters: {} } },
  },
};
const pageRows = (offset, total = 1001) =>
  Array.from({ length: Math.min(200, total - offset) }, (_, i) => ({ value: offset + i }));

test('visible collections overtake queued background counts and pages without increasing concurrency', async () => {
  const config = structuredClone(registry);
  config.queries.visible = structuredClone(config.queries.list);
  config.queries.visible.pagination.countQuery = 'visibleCount';
  config.queries.visibleCount = structuredClone(config.queries.count);
  const calls = [],
    releases = [];
  let blockers = 0;
  const client = createQueryClient(config, async (_, { queryId }) => {
    calls.push(queryId);
    if (queryId === 'count' && blockers++ < 4)
      return new Promise((resolve) => releases.push(() => resolve({ rows: [{ total: 0 }] })));
    return { rows: queryId.toLowerCase().includes('count') ? [{ total: 0 }] : [] };
  });
  const occupied = Array.from({ length: 4 }, () => client.read('count', {}));
  await new Promise(setImmediate);
  const background = client.readAll(
    'list',
    { page_size: 200, offset: 0 },
    { keyFields: ['value'], priority: -10 },
  );
  const visible = client.readAll(
    'visible',
    { page_size: 200, offset: 0 },
    { keyFields: ['value'], priority: 10 },
  );
  releases[0]();
  await visible;
  assert.equal(calls[4], 'visibleCount');
  releases.slice(1).forEach((release) => release());
  await Promise.all([...occupied, background]);
});

test('concurrent pages preserve row order despite responses arriving in reverse order', async () => {
  let pending = [],
    timer;
  const client = createQueryClient(registry, async (_, o) => {
    if (o.queryId === 'count') return { rows: [{ total: 1001 }] };
    return new Promise((resolve) => {
      pending.push(() => resolve({ rows: pageRows(o.values.offset) }));
      if (!timer)
        timer = setImmediate(() => {
          let batch = pending;
          pending = [];
          timer = undefined;
          batch.reverse().forEach((f) => f());
        });
    });
  });
  const result = await client.readAll(
    'list',
    { page_size: 200, offset: 0 },
    { keyFields: ['value'] },
  );
  assert.deepEqual(
    result.rows.map((r) => r.value),
    Array.from({ length: 1001 }, (_, i) => i),
  );
  assert.deepEqual(
    result.pages.map((p) => p.offset),
    [0, 200, 400, 600, 800, 1000],
  );
});

test('permission rejection cancels its concurrent siblings and does not schedule later pages', async () => {
  const denied = Object.assign(Error('denied'), { code: 'ROW_SCOPE_DENIED' }),
    calls = [],
    cancelled = [];
  const client = createQueryClient(registry, async (_, o) => {
    if (o.queryId === 'count') return { rows: [{ total: 1600 }] };
    const at = o.values.offset;
    calls.push(at);
    if (at === 0) return { rows: pageRows(0, 1600) };
    if (at === 200) throw denied;
    return new Promise((resolve, reject) =>
      o.signal.addEventListener(
        'abort',
        () => {
          cancelled.push(at);
          reject(o.signal.reason);
        },
        { once: true },
      ),
    );
  });
  await assert.rejects(
    client.readAll('list', { page_size: 200, offset: 0 }, { keyFields: ['value'] }),
    (e) => e === denied,
  );
  assert.deepEqual(calls, [0, 200, 400, 600]);
  assert.deepEqual(
    cancelled.sort((a, b) => a - b),
    [400, 600],
  );
});

test('short intermediate pages reject the collection instead of silently skipping rows', async () => {
  const client = createQueryClient(registry, async (_, o) =>
    o.queryId === 'count'
      ? { rows: [{ total: 1001 }] }
      : { rows: pageRows(o.values.offset).slice(0, o.values.offset === 200 ? 199 : 200) },
  );
  await assert.rejects(
    client.readAll('list', { page_size: 200, offset: 0 }, { keyFields: ['value'] }),
    { code: 'RESULT_INCOMPLETE' },
  );
});

test('opt-in partial collections keep validated rows across a failed and a short page', async () => {
  const client = createQueryClient(registry, async (_, { queryId, values }) => {
    if (queryId === 'count') return { rows: [{ total: 601 }] };
    if (values.offset === 200) throw Error('page unavailable');
    const rows = pageRows(values.offset, 601);
    return { rows: values.offset === 400 ? rows.slice(0, 1) : rows };
  });
  const result = await client.readAll(
    'list',
    { page_size: 200, offset: 0 },
    { keyFields: ['value'], allowPartial: true },
  );
  assert.equal(result.partial, true);
  assert.deepEqual(result.rows, [...pageRows(0, 601), { value: 400 }, { value: 600 }]);
});

for (const [agentId, slots] of [
  [undefined, 4],
  ['inventory-orderworkbench', 6],
])
  test(`${agentId ?? 'default'}: cards share ${slots} slots and an aborted queued read is never sent`, async () => {
    const active = new Map(),
      sent = [];
    let peak = 0;
    const client = createQueryClient({ ...registry, agentId }, async (_, o) => {
      const at = o.values.offset;
      sent.push(at);
      return new Promise((resolve) => {
        active.set(at, () => {
          active.delete(at);
          resolve({ rows: [] });
        });
        peak = Math.max(peak, active.size);
      });
    });
    const jobs = Array.from({ length: slots }, (_, i) =>
      client.read('list', { page_size: 10, offset: i }),
    );
    await new Promise(setImmediate);
    assert.equal(active.size, slots);
    const stop = new AbortController();
    const queued = client.read('list', { page_size: 10, offset: slots }, { signal: stop.signal });
    const rejected = assert.rejects(queued, { name: 'AbortError' });
    stop.abort();
    await rejected;
    for (const done of active.values()) done();
    await Promise.all(jobs);
    assert.equal(peak, slots);
    assert.deepEqual(
      sent,
      Array.from({ length: slots }, (_, i) => i),
    );
  });

test('short aggregate result is complete in one statement; full page keeps counted collection checks', async () => {
  for (const total of [0, 42, 200, 201]) {
    const calls = [];
    const client = createQueryClient(registry, async (_, o) => {
      calls.push(o.queryId);
      return {
        configVersion: 'v',
        rows: o.queryId === 'count' ? [{ total }] : pageRows(o.values.offset, total),
      };
    });
    const r = await client.readAll(
      'list',
      { page_size: 200, offset: 0 },
      { keyFields: ['value'], singlePageFirst: true },
    );
    assert.equal(r.total, total);
    assert.equal(r.rows.length, total);
    if (total < 200) {
      assert.deepEqual(calls, ['list']);
      assert.equal(r.consistency, 'single_statement_complete_page');
    } else {
      assert.equal(calls.filter((x) => x === 'count').length, 2);
      assert.equal(r.consistency, 'count_checked_not_atomic_snapshot');
    }
  }
});
test('single statement aggregate retains field permissions, unique keys and max-row checks', async () => {
  for (const [response, code, options] of [
    [{ rows: [{ value: 1 }, { value: 1 }] }, 'UNSTABLE_PAGINATION', {}],
    [{ rows: [{ value: 1 }], rejectedColumns: ['value'] }, 'REQUIRED_COLUMN_UNAVAILABLE', {}],
    [{ rows: [{ value: 1 }, { value: 2 }] }, 'RESULT_TOO_LARGE', { maxRows: 1 }],
    [{ failure: { reasonCode: 'ROW_SCOPE_DENIED' } }, 'ROW_SCOPE_DENIED', {}],
  ]) {
    let calls = 0;
    const c = createQueryClient(registry, async () => {
      calls++;
      return response;
    });
    await assert.rejects(
      c.readAll(
        'list',
        { page_size: 200, offset: 0 },
        { keyFields: ['value'], singlePageFirst: true, ...options },
      ),
      { code },
    );
    assert.equal(calls, 1);
  }
});

test('expanded product stock uses same-statement counts and never downloads the first batch twice', async () => {
  const binding = config.workspaceDrillBindings.product.stock,
    q = config.queries[binding.queryId],
    calls = [];
  const execute = async (_, o) => {
    calls.push(o.queryId);
    if (o.queryId === 'source.stock-date')
      return { configVersion: 'v', rows: [{ day: '2026-10-18' }] };
    if (o.queryId === q.pagination.countQuery)
      return { configVersion: 'v', rows: [{ total: 320 }] };
    return {
      configVersion: 'v',
      rows: Array.from({ length: Math.min(o.values.page_size, 320 - o.values.offset) }, (_, i) => ({
        ...Object.fromEntries(
          q.resultColumns.map((k) => [
            k,
            binding.keyFields.includes(k) ? String(o.values.offset + i) : 1,
          ]),
        ),
        page_scope_total: 320,
        page_row_present: 1,
      })),
    };
  };
  const rows = await readWorkspaceQuery(
    config,
    'stock',
    {
      start: '2026-10-01',
      end: '2026-10-19',
      version: '滚动',
      detailMode: 'product',
      productScope: { mode: 'category', categories: ['汤圆'], items: ['汤圆::汤圆'] },
    },
    { execute },
  );
  assert.equal(rows.length, 320);
  assert.deepEqual(calls, [
    'source.stock-date',
    q.pagination.atomicQuery,
    q.pagination.atomicQuery,
  ]);
});

test('base order helpers return complete base groups in one query without extra counts', async () => {
  const base = sourceDetailConfig(
    JSON.parse(await readFile('business/inventory-aqkc/sql.config.json', 'utf8')),
  );
  const b = base.workspaceBindings['workbench-support-by-base'],
    q = base.queries[b.queryId],
    calls = [];
  const rows = await readWorkspaceQuery(
    base,
    'workbench-support-by-base',
    { start: '2026-10-01', end: '2026-10-19', version: '滚动', order_type: 'M' },
    {
      execute: async (_, o) => {
        calls.push(o.queryId);
        return {
          configVersion: 'v1',
          rows:
            o.queryId === q.pagination.countQuery
              ? [{ total: 5 }]
              : Array.from({ length: 5 }, (_, i) =>
                  Object.fromEntries(q.resultColumns.map((k) => [k, k === 'base' ? String(i) : 1])),
                ),
        };
      },
    },
  );
  assert.equal(rows.length, 5);
  assert.deepEqual(calls, [b.queryId]);
});

for (const agentId of ['inventory-apsplan', 'inventory-aqkc', 'inventory-fc', 'inventory-qll'])
  test(`${agentId}: cards and lists share bounded slots and cancelled queued work is never sent`, async () => {
    const active = new Map(),
      sent = [];
    const slots = 2;
    let startedSlots;
    const firstSlotsStarted = new Promise((resolve) => {
      startedSlots = resolve;
    });
    const client = createQueryClient({ ...registry, agentId }, async (_, o) => {
      sent.push(o.values.offset);
      const result = new Promise((resolve) =>
        active.set(o.values.offset, () => {
          active.delete(o.values.offset);
          resolve({ rows: [] });
        }),
      );
      if (sent.length === slots) startedSlots();
      return result;
    });
    const jobs = Array.from({ length: 4 }, (_, i) =>
      client.read('list', { page_size: 10, offset: i }),
    );
    await firstSlotsStarted;
    const initial = active.size;
    const stop = new AbortController();
    const reject = assert.rejects(
      client.read('list', { page_size: 10, offset: 4 }, { signal: stop.signal }),
      { name: 'AbortError' },
    );
    stop.abort();
    await reject;
    while (sent.length < 4 || active.size) {
      for (const done of active.values()) done();
      await new Promise(setImmediate);
    }
    await Promise.all(jobs);
    assert.equal(initial, slots);
    assert.deepEqual(sent, [0, 1, 2, 3]);
  });

test('FC first-screen queries start by priority without changing submission concurrency', async () => {
  const sent = [],
    releases = [];
  const queries = Object.fromEntries(
    [
      ['heavy', 0],
      ['stock', 40],
      ['fulfillment', 35],
    ].map(([id, priority]) => [id, { ...registry.queries.list, priority, maxConcurrency: 1 }]),
  );
  const client = createQueryClient(
    { ...registry, agentId: 'inventory-fc', queries },
    async (_, o) => {
      sent.push(o.queryId);
      return new Promise((resolve) => releases.push(() => resolve({ rows: [] })));
    },
  );
  const jobs = ['heavy', 'stock', 'fulfillment'].map((id) =>
    client.read(id, { page_size: 10, offset: 0 }),
  );
  for (const expected of ['stock', 'fulfillment', 'heavy']) {
    while (!releases.length) await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(releases.length, 1);
    assert.equal(sent.at(-1), expected);
    releases.shift()();
  }
  await Promise.all(jobs);
  const fc = sourceDetailConfig(
    JSON.parse(await readFile('business/inventory-fc/sql.config.json', 'utf8')),
  );
  assert.equal(fc.queries['replenishment.detail.atomic'].maxConcurrency, 2);
  assert.equal(fc.queries['replenishment-suggestions.detail.atomic'].maxConcurrency, undefined);
});

test('complete stock never waits for slow optional inventory and late partials cannot replace it', async () => {
  const calls = [],
    progress = [];
  let finishQuick, complete;
  const execute = async (_, o) => {
    calls.push(o.queryId);
    if (o.queryId === 'source.stock-date')
      return { configVersion: 'v1', rows: [{ day: '2026-10-22' }] };
    const q = config.queries[o.queryId];
    const row = {
      ...Object.fromEntries(q.resultColumns.map((k) => [k, null])),
      base: '郑州',
      category: '汤圆',
      inventory: 100,
    };
    if (o.queryId === 'overview.inventory')
      return new Promise((resolve) => {
        finishQuick = () => resolve({ configVersion: 'v1', rows: [{ ...row, inventory: 999 }] });
      });
    return { configVersion: 'v1', rows: [row] };
  };
  const job = readWorkspaceQuery(
    config,
    'stock',
    { start: '2026-10-01', end: '2026-10-23', version: '滚动', order_type: 'M', summary: true },
    { execute, onInventory: (rows) => progress.push(rows) },
  ).then((rows) => {
    complete = rows;
    return rows;
  });
  await new Promise(setImmediate);
  const ready = complete?.[0].inventory;
  finishQuick();
  await job;
  await new Promise(setImmediate);
  assert.equal(ready, 100);
  assert.equal(progress.length, 0);
  assert.equal(calls.filter((id) => id === 'source.stock-date').length, 1);
});

test('optional inventory rejection cannot fail the independently authorized full stock result', async () => {
  const progress = [];
  const calls = [];
  const execute = async (_, o) => {
    calls.push(o.queryId);
    if (o.queryId === 'source.stock-date')
      return { configVersion: 'v1', rows: [{ day: '2026-10-22' }] };
    if (o.queryId === 'overview.inventory')
      throw Object.assign(Error('unavailable field'), { code: 'FIELD_NOT_PUBLISHED' });
    await new Promise(setImmediate);
    const q = config.queries[o.queryId];
    return {
      configVersion: 'v1',
      rows: [
        {
          ...Object.fromEntries(q.resultColumns.map((k) => [k, null])),
          base: '郑州',
          category: '汤圆',
          inventory: 100,
        },
      ],
    };
  };
  const rows = await readWorkspaceQuery(
    config,
    'stock',
    { start: '2026-10-01', end: '2026-10-23', version: '滚动', order_type: 'M', summary: true },
    { execute, onInventory: (rows) => progress.push(rows) },
  );
  assert.equal(rows[0].inventory, 100);
  assert.equal(progress.length, 0);
  assert.equal(
    calls.filter((id) => id === 'overview.inventory').length,
    1,
    'denied optional reads must not retry',
  );
});

test('a headline read retries one time on transient gateway errors and never retries permission denial', async () => {
  const input = {
    start: '2026-10-01',
    end: '2026-10-19',
    version: '滚动',
    order_type: 'M',
    summary: true,
    headline: 'sales',
  };
  for (const code of [
    'GEA_SQL_CONNECTION_BUSY',
    'GEA_SQL_QUERY_TIMEOUT',
    'DATA_PERMISSION_DENIED',
  ]) {
    let calls = 0;
    const read = readWorkspaceQuery(config, 'sales-accuracy', input, {
      execute: async (_, { queryId }) => {
        calls++;
        if (calls === 1) throw Object.assign(Error(code), { code });
        const columns = config.queries[queryId].resultColumns;
        return {
          configVersion: 'v1',
          rows: [Object.fromEntries(columns.map((field) => [field, 1]))],
        };
      },
    });
    if (code === 'DATA_PERMISSION_DENIED') {
      await assert.rejects(read, { code });
      assert.equal(calls, 1);
    } else {
      assert.equal((await read).length, 1);
      assert.equal(calls, 2);
    }
  }
});

test('production headline reads the latest stock in one statement and preserves fallback paths', async () => {
  const input = {
    start: '2026-10-01',
    end: '2026-10-23',
    version: '滚动',
    order_type: 'M',
    summary: true,
    headline: 'production',
  };
  for (const outcome of ['ready', 'field-denied', 'no-month-snapshot']) {
    const calls = [],
      progress = [];
    const execute = async (_, { queryId, values }) => {
      calls.push(queryId);
      if (queryId === 'source.stock-date')
        return {
          configVersion: 'v1',
          rows: [{ day: outcome === 'no-month-snapshot' ? null : '2026-10-22' }],
        };
      if (queryId === 'source.previous-stock-date')
        return { configVersion: 'v1', rows: [{ day: '2026-09-30' }] };
      if (queryId === 'overview.stock-with-date') {
        assert.equal(values.stock_date, '2026-10-23');
        if (outcome === 'field-denied')
          throw Object.assign(Error('target field unavailable'), { code: 'FIELD_NOT_PUBLISHED' });
        if (outcome === 'no-month-snapshot') return { configVersion: 'v1', rows: [] };
      } else {
        assert.equal(
          values.stock_date,
          outcome === 'no-month-snapshot' ? '2026-09-30' : '2026-10-22',
        );
      }
      const row = Object.fromEntries(
        config.queries[queryId].resultColumns.map((field) => [field, 0]),
      );
      return {
        configVersion: 'v1',
        rows: [
          {
            ...row,
            base: '郑州',
            category: '汤圆',
            inventory: 100,
            source_date: outcome === 'no-month-snapshot' ? '2026-09-30' : '2026-10-22',
          },
        ],
      };
    };
    const result = readWorkspaceQuery(config, 'stock', input, {
      execute,
      allowPreviousStock: true,
      onInventory: (rows) => progress.push(rows),
    });
    if (outcome === 'field-denied') {
      await assert.rejects(result, { code: 'FIELD_NOT_PUBLISHED' });
      assert.equal(progress[0][0].inventory, 100);
      assert.deepEqual(calls, [
        'overview.stock-with-date',
        'source.stock-date',
        'overview.inventory',
      ]);
    } else {
      const [row] = await result;
      assert.equal(row.inventory, 100);
      if (outcome === 'no-month-snapshot') {
        assert.equal(row.source_date, '2026-09-30');
        assert.deepEqual(calls, [
          'overview.stock-with-date',
          'source.stock-date',
          'source.previous-stock-date',
          'overview.stock',
        ]);
      } else {
        assert.equal(row.source_date, '2026-10-22');
        assert.deepEqual(calls, ['overview.stock-with-date']);
      }
      assert.deepEqual(progress, []);
    }
  }
});
