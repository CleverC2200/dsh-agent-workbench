import test from 'node:test';
import assert from 'node:assert/strict';
import { createOperationsLoader } from '../prototypes/inventory-orderfulfillment/operations-loader.mjs';
const tick = () => new Promise((resolve) => setImmediate(resolve));
test('a slow plan does not block independent datasets and the latest view takes priority over queued background reads', async () => {
  const cache = new Map(),
    jobs = new Map(),
    starts = [];
  const loader = createOperationsLoader({
    cache,
    changed() {},
    status() {},
    read: (name) => {
      starts.push(name);
      return new Promise((resolve) => jobs.set(name, resolve));
    },
  });
  const old = loader.load(['old-active', 'old-queued']);
  await tick();
  assert.deepEqual(starts, ['plan.base', 'old-active']);
  const latest = loader.load(['visible']);
  jobs.get('old-active')({ rows: [] });
  await tick();
  assert.equal(starts.at(-1), 'visible');
  assert.ok(!jobs.has('old-queued'));
  jobs.get('visible')({ rows: [] });
  jobs.get('plan.base')({ rows: [] });
  await tick();
  jobs.get('old-queued')({ rows: [] });
  await Promise.all([old, latest]);
});
test('node refresh checks current values without recalculation for identical rows and invalidates stale values on failure', async () => {
  const cache = new Map([
      ['plan.base', { rows: [] }],
      ['plan.nodes', { rows: [{ series_sort: 16 }] }],
    ]),
    changes = [];
  let value = 16,
    fail = false;
  const loader = createOperationsLoader({
    cache,
    changed: (name) => changes.push(name),
    status() {},
    unchanged: (_name, previous, result) =>
      previous && JSON.stringify(previous.rows) === JSON.stringify(result.rows),
    read: async () => {
      if (fail) throw Error('PERMISSION_DENIED');
      return { rows: [{ series_sort: value }] };
    },
  });
  await loader.load(['plan.nodes'], { refresh: ['plan.nodes'] });
  assert.equal(changes.length, 0);
  value = 18;
  await loader.load(['plan.nodes'], { refresh: ['plan.nodes'] });
  assert.deepEqual(changes, ['plan.nodes']);
  fail = true;
  await loader.load(['plan.nodes'], { refresh: ['plan.nodes'] });
  assert.ok(!cache.has('plan.nodes'));
  assert.equal(changes.length, 2);
});
test('temporary SQL unavailability retries once while permission failures remain explicit', async () => {
  const calls = new Map(),
    cache = new Map(),
    statuses = [];
  const loader = createOperationsLoader({
    cache,
    changed() {},
    status: (value) => statuses.push(value),
    read: async (name) => {
      calls.set(name, (calls.get(name) ?? 0) + 1);
      if (name === 'transient' && calls.get(name) === 1) throw Error('GEA_SQL_UNAVAILABLE');
      if (name === 'denied') throw Error('PERMISSION_DENIED');
      if (name === 'unavailable') throw Error('GEA_SQL_UNAVAILABLE');
      return { rows: [] };
    },
  });
  await loader.load(['transient', 'denied', 'unavailable']);
  assert.equal(calls.get('transient'), 2);
  assert.equal(calls.get('denied'), 1);
  assert.equal(calls.get('unavailable'), 2);
  assert.ok(cache.has('transient'));
  assert.ok(!cache.has('denied'));
  assert.match(statuses.at(-1), /部分数据未读取/);
});
test('loading shares in-flight datasets, bounds parallel work and reuses completed reads across tabs', async () => {
  const cache = new Map(),
    jobs = new Map(),
    starts = [],
    statuses = [];
  let active = 0,
    maximum = 0,
    changes = 0;
  const loader = createOperationsLoader({
    cache,
    changed: () => changes++,
    status: (value) => statuses.push(value),
    read(name) {
      starts.push(name);
      active++;
      maximum = Math.max(active, maximum);
      return new Promise((resolve) =>
        jobs.set(name, () => {
          active--;
          resolve({ rows: [name] });
        }),
      );
    },
  });
  const first = loader.load(['stock', 'facts']);
  const second = loader.load(['facts', 'age']);
  await tick();
  assert.deepEqual(starts, ['plan.base', 'stock']);
  jobs.get('plan.base')();
  await tick();
  assert.equal(active, 2);
  jobs.get('stock')();
  await tick();
  jobs.get('facts')();
  await tick();
  jobs.get('age')();
  await Promise.all([first, second]);
  assert.equal(maximum, 2);
  assert.equal(starts.filter((name) => name === 'facts').length, 1);
  assert.equal(changes, 4);
  assert.equal(statuses.filter((value) => value === '已读取当前用户授权数据').length, 1);
  await loader.load(['facts', 'age']);
  assert.equal(starts.length, 4);
});
test('identity reset prevents late results and queued work from entering the new cache', async () => {
  const cache = new Map(),
    jobs = new Map(),
    statuses = [];
  let changes = 0;
  const loader = createOperationsLoader({
    cache,
    status: (value) => statuses.push(value),
    changed: () => changes++,
    read: (name) => new Promise((resolve) => jobs.set(name, resolve)),
  });
  const loading = loader.load(['old', 'queued', 'queued2']);
  await tick();
  jobs.get('plan.base')({ rows: [] });
  await tick();
  loader.reset();
  cache.clear();
  jobs.get('old')({ rows: ['private'] });
  jobs.get('queued')({ rows: ['private'] });
  await loading;
  assert.equal(cache.size, 0);
  assert.equal(changes, 1);
  assert.equal(jobs.has('queued2'), false);
  assert.equal(statuses.includes('已读取当前用户授权数据'), false);
});
