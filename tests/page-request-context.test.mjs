import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const { outputFiles } = await build({
  entryPoints: ['src/page-runtime.ts'],
  bundle: true,
  packages: 'external',
  write: false,
  platform: 'node',
  format: 'cjs',
});
const module = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(
  createRequire(import.meta.url),
  module,
  module.exports,
);
const { PageRuntime } = module.exports;
test('page request context uses the existing owner and stops with page or identity release', async () => {
  const routes = new Map(),
    disposers = [],
    identity = new AbortController();
  const ctx = {
    agents: { list: () => [] },
    tools: { guard: () => () => {} },
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    sessionController: { resolveAgent: async (id) => ({ agent: { id } }) },
    effect: (action) => {
      const dispose = action();
      if (typeof dispose === 'function') disposers.push(dispose);
    },
    on: () => () => {},
    inject: () => () => {},
  };
  const pages = new PageRuntime(ctx);
  pages.registerBusinessPage(
    {
      id: 'sales',
      kind: 'native',
      label: 'Sales',
      resourceId: 'sales',
      catalog: { surface: 'sales' },
    },
    async () => ({
      signal: identity.signal,
      referenceScope: 'test-user',
      access: {},
      allowsEffect: () => true,
      release: () => {},
    }),
  );
  for (const [reason, status] of [
    ['PAGE_AGENT_NOT_READY', 503],
    ['PAGE_AGENT_SESSION_MISMATCH', 400],
    ['PAGE_AGENT_PRESET_NOT_ALLOWED', 400],
    ['PAGE_REFERENCE_LOGIN_REQUIRED', 400],
  ]) {
    pages.registerBusinessPage(
      {
        id: reason,
        kind: 'native',
        label: 'Sales',
        resourceId: 'sales',
        catalog: { surface: reason },
      },
      async () => {
        throw Error(reason);
      },
    );
    const response = await routes.get('/api/agent-workbench/page').fetch(
      new Request('http://local/page', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'open',
          pageId: reason,
          resourceId: 'sales',
          sessionId: 'session-10000000-0000-4000-8000-000000000001',
        }),
      }),
    );
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: reason });
  }
  const call = async (value) => {
    const res = await routes
      .get('/api/agent-workbench/page')
      .fetch(new Request('http://local/page', { method: 'POST', body: JSON.stringify(value) }));
    return res.json();
  };
  const one = 'session-10000000-0000-4000-8000-000000000001',
    two = 'session-10000000-0000-4000-8000-000000000002';
  const first = await call({
    operation: 'open',
    pageId: 'sales',
    resourceId: 'sales',
    sessionId: one,
  });
  const second = await call({
    operation: 'open',
    pageId: 'sales',
    resourceId: 'sales',
    sessionId: two,
  });
  assert.equal(pages.requestContext(first.owner).sessionId, one);
  assert.equal(pages.requestContext(second.owner).sessionId, two);
  assert.throws(() => pages.requestContext(two), /PAGE_OWNER_RELEASED/);
  const signal = pages.requestContext(first.owner).signal;
  await call({ operation: 'close', owner: first.owner });
  assert.equal(signal.aborted, true);
  assert.throws(() => pages.requestContext(first.owner), /PAGE_OWNER_RELEASED/);
  const remaining = pages.requestContext(second.owner).signal;
  identity.abort();
  assert.equal(remaining.aborted, true);
  assert.throws(() => pages.requestContext(second.owner), /PAGE_OWNER_RELEASED/);
  for (const dispose of disposers.reverse()) dispose();
});

test('read handles cannot act as chat owners, bind another page or return data after closure', async () => {
  const identity = new AbortController();
  let route;
  const ctx = {
    agents: { list: () => [] },
    tools: { guard: () => () => {} },
    connection: {
      fetch: {
        register(r) {
          route = r;
          return () => {};
        },
      },
    },
    effect: (fn) => fn(),
    on: () => () => {},
    inject: () => () => {},
    sessionController: {
      resolveAgent: () => {
        throw Error('UNEXPECTED_AGENT');
      },
    },
  };
  const pages = new PageRuntime(ctx);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const remove = pages.registerBusinessPage(
    { id: 'first', kind: 'html', resourceId: 'one' },
    () => {
      throw Error('UNEXPECTED_CHAT');
    },
    async (scope) => {
      assert.equal(scope, 'active');
      return {
        signal: identity.signal,
        referenceScope: 'user',
        read: async (method, parameters, signal) => {
          if (method === 'access') return { trusted: true };
          started.resolve(signal);
          await gate.promise;
          return { rows: [1] };
        },
      };
    },
  );
  pages.registerBusinessPage({ id: 'second', kind: 'html', resourceId: 'two' }, () => {
    throw Error('UNEXPECTED_CHAT');
  });
  const invoke = async (operation, input) => {
    const result = await route.fetch(
      new Request('https://host/page', {
        method: 'POST',
        body: JSON.stringify({ operation, ...input }),
      }),
    );
    return result.json();
  };
  const open = () => invoke('open-view', { pageId: 'first', scope: 'active' });
  const { owner } = await open();
  assert.ok(owner);
  assert.throws(() => pages.requestContext(owner), /PAGE_OWNER_RELEASED/);
  assert.equal((await invoke('access', { owner })).error, 'PAGE_OWNER_RELEASED');
  assert.equal(
    (
      await invoke('open', {
        viewOwner: owner,
        pageId: 'second',
        resourceId: 'two',
        sessionId: 'session-10000000-0000-4000-8000-000000000003',
      })
    ).error,
    'PAGE_VIEW_MISMATCH',
  );
  assert.deepEqual(await invoke('read-view', { owner, method: 'access' }), { trusted: true });
  const attach = (sessionId) =>
    invoke('open', { pageId: 'first', viewOwner: owner, resourceId: 'one', sessionId });
  assert.equal(
    (await attach('session-10000000-0000-4000-8000-000000000003')).error,
    'UNEXPECTED_AGENT',
  );
  assert.equal(
    (await attach('session-10000000-0000-4000-8000-000000000004')).error,
    'PAGE_VIEW_SESSION_MISMATCH',
  );
  const late = invoke('read-view', { owner, method: 'sql' });
  const active = await started.promise;
  await invoke('close-view', { owner });
  assert.ok(active.aborted);
  gate.resolve();
  assert.ok((await late).error);
  const next = await open();
  identity.abort();
  assert.equal(
    (await invoke('read-view', { ...next, method: 'access' })).error,
    'PAGE_VIEW_RELEASED',
  );
  remove();
  assert.equal((await open()).error, 'PAGE_VIEW_NOT_ALLOWED');
});
