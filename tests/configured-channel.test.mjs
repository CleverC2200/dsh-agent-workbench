import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
async function waitFor(condition) {
  const deadline = Date.now() + 5000;
  while (!condition() && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(condition(), 'the channel must reach the expected state before the deadline');
}
for (const agent of ['fc', 'aqkc', 'qll', 'dealer', 'apsplan'])
  test(
    agent +
      ': configured page uses owned channel with ten-row fresh queries, cancellation and identity withdrawal',
    async (t) => {
      const config = JSON.parse(
        await readFile('business/inventory-' + agent + '/sql.config.json', 'utf8'),
      );
      const saved = {
        window: globalThis.window,
        document: globalThis.document,
        fetch: globalThis.fetch,
      };
      const listeners = new Map(),
        sent = [],
        events = [];
      const parent = { postMessage() {} };
      globalThis.window = {
        parent,
        addEventListener: (n, f) => listeners.set(n, f),
        dispatchEvent: (e) => events.push(e.type),
      };
      globalThis.document = {
        referrer: 'https://host.example/workbench',
        getElementById: (id) =>
          id === 'agent-sql-config' ? { textContent: JSON.stringify(config) } : null,
      };
      globalThis.fetch = () => {
        throw Error('configured pages must not fetch a direct database endpoint');
      };
      t.after(() => {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete globalThis[k];
          else globalThis[k] = v;
        }
      });
      const built = await build({
        stdin: {
          contents:
            "export {createAgentQueries} from './business/shared/agent-query.ts'; export {usesConfiguredSql} from './business/shared/sql-config.ts';",
          resolveDir: process.cwd(),
        },
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
      });
      const mod = await import(
        'data:text/javascript;base64,' +
          Buffer.from(built.outputFiles[0].text).toString('base64') +
          '#' +
          agent
      );
      assert.equal(mod.usesConfiguredSql(), true);
      const client = mod.createAgentQueries(config);
      const [id, q] = Object.entries(config.queries).find(([, q]) => q.pagination?.countQuery);
      const values = Object.fromEntries(
        Object.entries(q.parameterSpec).map(([k, s]) => [s.name, q.request.parameters[k]]),
      );
      values.page_size = 10;
      values.offset = 0;
      const port = {
        onmessage: null,
        start() {},
        close() {},
        postMessage(m) {
          if (
            m.type === 'request' &&
            ['summary.snapshot', 'summary.bootstrap'].includes(m.parameters.queryId)
          ) {
            queueMicrotask(() =>
              port.onmessage({ data: { type: 'response', id: m.id, result: { rows: [] } } }),
            );
          } else sent.push(m);
        },
      };
      const first = client.read(id, values);
      await waitFor(() => listeners.has('message'));
      assert.ok(listeners.has('message'));
      listeners.get('message')({
        source: parent,
        origin: 'https://host.example',
        data: {
          protocol: 'gea-html-v2',
          type: 'connect',
          context: { plugin: config.agentId, session: 'owned' },
        },
        ports: [port],
      });
      async function request(n) {
        await waitFor(() => sent.filter((m) => m.type === 'request').length >= n);
        const all = sent.filter((m) => m.type === 'request');
        assert.equal(all.length, n);
        return all.at(-1);
      }
      const r1 = await request(1);
      assert.deepEqual(r1.parameters, { queryId: id, parameters: values, freshAfter: 0 });
      assert.equal(r1.session, 'owned');
      port.onmessage({ data: { type: 'response', id: r1.id, result: { rows: [{ fixture: 1 }] } } });
      assert.deepEqual((await first).rows, [{ fixture: 1 }]);
      const second = mod
        .createAgentQueries(config, undefined, { freshAfter: 123 })
        .read(id, { ...values, offset: 10 });
      const r2 = await request(2);
      assert.equal(r2.parameters.parameters.offset, 10);
      assert.equal(r2.parameters.freshAfter, 123);
      assert.equal(r2.parameters.parameters.page_size, 10);
      port.onmessage({ data: { type: 'response', id: r2.id, result: { rows: [{ fixture: 2 }] } } });
      assert.deepEqual((await second).rows, [{ fixture: 2 }]);
      const abort = new AbortController();
      const pending = client.read(id, values, { signal: abort.signal });
      const rejected = assert.rejects(pending, { name: 'AbortError' });
      const r3 = await request(3);
      assert.equal(
        r3.parameters.freshAfter,
        0,
        'export freshness does not invalidate other page queries',
      );
      abort.abort();
      await rejected;
      assert.ok(sent.some((m) => m.type === 'cancel' && m.id === r3.id));
      const stale = client.read(id, values);
      const staleRejected = assert.rejects(stale, /身份已变化/);
      const r4 = await request(4);
      port.onmessage({ data: { type: 'identity-changed' } });
      await staleRejected;
      port.onmessage({
        data: { type: 'response', id: r4.id, result: { rows: [{ fixture: 'late' }] } },
      });
      await assert.rejects(client.read(id, values), /页面能力尚未连接/);
      assert.equal(sent.filter((m) => m.type === 'request').length, 4);
      assert.ok(events.includes('gea-identity-changed'));
    },
  );

test('structured permission and publication failures remain distinct from an empty dataset', async () => {
  const { sqlQueryError } = await import('../business/shared/query-error.js');
  assert.equal(
    sqlQueryError({
      errorCode: 'AI_GATEWAY_DATA_PERMISSION_DENIED',
      failure: { reasonCode: 'NO_RETURN_COLUMN_ALLOWED' },
    }).message,
    '当前账号暂无数据权限',
  );
  assert.match(
    sqlQueryError({ failure: { reasonCode: 'FIELD_NOT_PUBLISHED' } }).message,
    /尚未发布或授权/,
  );
});

test('an authorization rewrite identifies an explicitly disabled tenant dataset without misclassifying other failures', async () => {
  const { sqlQueryError } = await import('../business/shared/query-error.js');
  const cause = Error(
    'AUTHORIZATION_REWRITE：数据表不在当前租户启用数据集范围内 SELECT secret_table token=private',
  );
  const unavailable = sqlQueryError(cause);
  assert.match(unavailable.message, /当前租户尚未启用此数据集，请联系管理员启用/);
  assert.doesNotMatch(unavailable.message, /secret_table|private|SELECT/);
  assert.equal(unavailable.cause, cause);
  assert.match(
    sqlQueryError(Error('AUTHORIZATION_REWRITE unknown SQL failure')).message,
    /数据读取失败/,
  );
  assert.equal(
    sqlQueryError(Error('ACCESS_DENIED AUTHORIZATION_REWRITE 数据表不在当前租户启用数据集范围内'))
      .message,
    '当前账号暂无数据权限',
  );
});

test('pool waits and row scope denials have distinct user messages', async () => {
  const { sqlQueryError } = await import('../business/shared/query-error.js');
  assert.match(sqlQueryError({ code: 'GEA_SQL_CONNECTION_BUSY' }).message, /连接暂时繁忙/);
  assert.equal(
    sqlQueryError({ failure: { reasonCode: 'ROW_SCOPE_DENIED' } }).message,
    '当前账号暂无数据权限',
  );
});
