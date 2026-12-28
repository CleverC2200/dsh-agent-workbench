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

test('the first resource error survives a different retry failure and an automatic recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const logs = [];
  const connection = createBusinessPageConnection((record) => logs.push(structuredClone(record)));
  const responses = [503, 502, 200];
  const fetcher = connection(
    async () => Response.json({ error: 'sensitive body' }, { status: responses.shift() }),
    8000,
    'resources',
  );
  const result = fetcher('/api/agent-manage/resources?cwd=/private/file', {
    signal: new AbortController().signal,
  });
  await settle();
  assert.equal(logs.at(-1)?.steps[0].code, 'HTTP_503');
  t.mock.timers.tick(600);
  await settle();
  t.mock.timers.tick(1200);
  await settle();
  assert.equal((await result).status, 200);
  connection.session.connected('session');
  assert.deepEqual(
    logs.at(-1).steps.map((x) => x.code),
    ['HTTP_503', 'HTTP_502', undefined],
  );
  assert.equal(logs.at(-1).steps.at(-1).result, 'connected');
  assert.equal(new Set(logs.map((r) => r.id)).size, 1);
  assert.doesNotMatch(JSON.stringify(logs), /sensitive|cwd|private/);
});

test('page binding reports only a safe host code and never a response body or scope', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const logs = [];
  const connection = createBusinessPageConnection((record) => logs.push(record), 'inventory-fc');
  let calls = 0;
  const open = connection(async () =>
    ++calls === 1
      ? Response.json(
          { token: 'private' },
          { status: 503, headers: { 'X-Workbench-Connection-Error': 'PAGE_AGENT_NOT_READY' } },
        )
      : Response.json({ owner: 'private' }),
  );
  const done = open('/api/agent-workbench/page', {
    signal: new AbortController().signal,
    body: 'private',
  });
  await settle();
  t.mock.timers.tick(600);
  await done;
  connection.link.connected('bind');
  assert.equal(logs.at(-1).steps[0].code, 'PAGE_AGENT_NOT_READY');
  assert.equal(logs.at(-1).steps[1].result, 'connected');
  connection.link.start('context');
  connection.link.failed(new Error('PRIVATE_TOKEN: sensitive text'));
  assert.equal(logs.at(-1).steps[0].code, 'UNKNOWN_ERROR');
  assert.doesNotMatch(JSON.stringify(logs), /private|sensitive|token/i);
});

test('leaving in backoff closes the original trace without inventing a second error', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const logs = [];
  const connection = createBusinessPageConnection((record) => logs.push(record), 'inventory-qll');
  const controller = new AbortController();
  const done = assert.rejects(
    connection(async () => {
      throw TypeError('Failed to fetch');
    })('/test', { signal: controller.signal }),
  );
  await settle();
  controller.abort();
  connection.cancel();
  await done;
  assert.deepEqual(
    logs.at(-1).steps.map((step) => step.result),
    ['retry', 'cancelled'],
  );
  assert.equal(logs.at(-1).steps[0].code, 'NETWORK_ERROR');
});

test('diagnostic failure cannot block or retry a successful business connection', async () => {
  const connection = createBusinessPageConnection(() => {
    throw Error('diagnostics unavailable');
  });
  let count = 0;
  await connection(async () => {
    count++;
    return Response.json({});
  })('/test', { signal: new AbortController().signal });
  connection.link.connected('bind');
  assert.equal(count, 1);
});

for (const stage of ['context', 'register', 'catalog', 'events'])
  test('only the failed ' + stage + ' stage can confirm automatic recovery', () => {
    const logs = [];
    const connection = createBusinessPageConnection((record) => logs.push(record), 'inventory-fc');
    connection.link.start(stage);
    connection.link.retry(new TypeError('Failed to fetch'), 500);
    connection.link.connected('bind');
    connection.link.confirm(stage === 'catalog' ? 'events' : 'catalog');
    assert.equal(logs.at(-1).steps.length, 1);
    connection.link.confirm(stage);
    assert.deepEqual(
      logs.at(-1).steps.map((step) => step.result),
      ['retry', 'connected'],
    );
  });

test('page diagnostics retain registered causes and HTTP status without leaking details', async () => {
  const { connectionFailure, connectionReasons } = await import('../src/page-connection-log.ts');
  for (const code of [
    'PAGE_AGENT_PRESET_NOT_ALLOWED',
    'PAGE_AGENT_SESSION_MISMATCH',
    'PAGE_METRIC_CONTEXT_TOO_LARGE',
    'INVALID_PAGE_CONTEXT',
    'PAGE_SESSION_CHANGED',
    'GEA_MCP_SESSION_REJECTED',
    'GEA_MCP_SESSION_HTTP_403',
  ]) {
    assert.deepEqual(
      connectionFailure(Object.assign(Error(code + ': private data'), { status: 400 })),
      { code, status: 400 },
    );
  }
  for (const code of Object.keys(connectionReasons).filter((code) => code !== 'UNKNOWN_ERROR')) {
    assert.deepEqual(
      connectionFailure(Object.assign(Error('private data'), { code, status: 400 })),
      { code, status: 400 },
    );
  }
  assert.deepEqual(
    connectionFailure(
      Object.assign(Error('private data'), { code: 'PAGE_PRIVATE_TOKEN', status: 400 }),
    ),
    { code: 'HTTP_400', status: 400 },
  );
});
