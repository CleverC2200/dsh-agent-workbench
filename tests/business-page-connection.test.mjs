import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createBusinessPageConnection } from '../src/business-page-connection.ts';

test('transient failures back off with bounded jitter then stop across the connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const connection = createBusinessPageConnection();
  const signal = new AbortController().signal;
  let calls = 0;
  const fetcher = connection(async () => {
    calls++;
    throw new TypeError('Failed to fetch');
  });
  const failed = assert.rejects(fetcher('/config', { signal }), /Failed to fetch/);
  await settle();
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  await tick(449);
  assert.equal(calls, 1);
  await tick(102);
  assert.equal(calls, 2);
  await tick(899);
  assert.equal(calls, 2);
  await tick(202);
  await failed;
  await tick(60000);
  assert.equal(calls, 3);
  await assert.rejects(fetcher('/resources', { signal }), /Failed to fetch/);
  assert.equal(calls, 4);
});

test('policy failures, throttling and server-requested pauses never schedule a retry', async () => {
  for (const status of [400, 401, 403, 409, 429, 503]) {
    let calls = 0;
    const fetcher = createBusinessPageConnection()(async () => {
      calls++;
      return new Response(null, { status, headers: status === 503 ? { 'Retry-After': '60' } : {} });
    });
    assert.equal(
      (await fetcher('/resources', { signal: new AbortController().signal })).status,
      status,
    );
    assert.equal(calls, 1);
  }
});
