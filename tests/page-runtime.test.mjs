import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { temporaryReferenceStorage } from './helpers/reference-storage.mjs';
import { configuredPageHtml, configuredWire } from './fixtures/configured-page.mjs';
import { personalFixtureHtml } from './fixtures/personal-page-html.mjs';
const core = resolve('../../official-latest-standard'),
  official = (path) => pathToFileURL(resolve(core, path)).href;
const { Context, Service } = await import(official('vendor/cordis/lib/index.js'));
const { default: Tools } = await import(official('packages/core/tools/lib/index.js'));
const { default: SystemPrompt } = await import(
  official('packages/core/system-prompt/lib/index.js')
);
const { default: Agents } = await import(official('packages/core/agent/lib/index.js'));
const { default: Llm } = await import(official('packages/llm/llm/lib/index.js'));
const { default: Sessions } = await import(official('packages/core/session-store/lib/index.js'));
const { default: Loop } = await import(official('packages/core/agent-loop/lib/index.js'));
const { MemorySessionDataService } = await import(
  official('packages/test-support/agent-loop-testkit/lib/index.js')
);
const { SessionId } = await import(official('packages/core/session/lib/index.js'));
const { default: Projections } = await import(
  official('packages/session/session-projection/lib/index.js')
);
const { default: Query } = await import(
  official('packages/session-query/session-query/lib/index.js')
);
const { default: Typert } = await import(official('packages/typert/registry/lib/index.js'));
const { default: SessionController } = await import(
  official('packages/api/session-controller/lib/index.js')
);
await mkdir('.scratch', { recursive: true });
const result = await build({
  entryPoints: ['src/html-pages.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [
    {
      name: 'official-tools',
      setup(builder) {
        builder.onResolve({ filter: /^@deepseek-ai\/dsh-tools$/ }, () => ({
          path: official('packages/core/tools/lib/index.js'),
          external: true,
        }));
      },
    },
  ],
});
await writeFile('.scratch/page-runtime.mjs', result.outputFiles[0].text);
const { HtmlPages } = await import(pathToFileURL(resolve('.scratch/page-runtime.mjs')).href);
async function mount(t, kind = 'html', viewOnly = false, enabled = true) {
  const ctx = new Context(),
    routes = new Map();
  const { root } = await temporaryReferenceStorage(t, ctx);
  const { LocalSpillStore } = await import(official('packages/spill/spill-local/lib/index.js'));
  await ctx.plugin(LocalSpillStore, { root, cleanupPeriodDays: 0 });
  ctx.provide('connection', {
    fetch: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
  });
  await ctx.plugin(MemorySessionDataService);
  await ctx.plugin(Llm, {});
  await ctx.plugin(SystemPrompt, {});
  await ctx.plugin(Typert);
  await ctx.plugin(Sessions);
  await ctx.plugin(Projections);
  await new Query(ctx)[Service.init]();
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: async () => {},
  });
  ctx.provide('fileUploads', {
    registerAgentResolver: () => () => {},
    resolve: () => undefined,
    bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }),
    retirePrompt() {},
  });
  await ctx.plugin(Tools);
  await ctx.plugin(await import(official('packages/core/tool-registry-native/lib/index.js')));
  await ctx.plugin(Agents);
  await ctx.plugin(Loop, { agents: [] });
  await new SessionController(ctx, {})[Service.init]();
  const registerSession = async (id) => {
    const { agent } = await ctx.agents.create({
      sessionId: id,
      agentOptions: { provider: 'fixture', model: 'fixture-model' },
    });
    return agent;
  };
  const id = SessionId('session-11111111-1111-4111-8111-111111111111');
  const agent = await registerSession(id);
  let pages;
  await ctx.plugin(
    Object.assign(
      (inner) => {
        pages = new HtmlPages(inner, '', async () => '<picker-fixture>');
      },
      { inject: ['connection', 'tools', 'agents'] },
    ),
  );
  const identity = new AbortController();
  const observations = [];
  let releases = 0;
  let referenceScope = 'fixture-principal';
  const grant = {
    signal: identity.signal,
    get referenceScope() {
      return referenceScope;
    },
    access: { mode: 'test' },
    observe: (context) => observations.push(context),
    allowsEffect: (effect) => enabled && (effect === 'view' || (!viewOnly && effect === 'draft')),
    release: () => {
      releases++;
    },
    readSql: async () => ({ rows: [[7]] }),
  };
  pages.registerBusinessPage(
    {
      id: kind === 'html' ? 'inventory-test' : 'gea-proof',
      pluginId: 'inventory-test',
      label: 'Test',
      kind,
      resourceId: 'test-resource',
      catalog: {
        surface: kind === 'html' ? 'gea-html-inventory-test' : 'gea-workbench',
        tool: kind === 'html' ? 'gea_plugin_page_apply' : 'gea_workbench_apply',
      },
    },
    async () => grant,
  );
  const call = async (operation, input = {}) => {
    const response = await routes.get('/api/agent-workbench/page').fetch(
      new Request('https://local/api/agent-workbench/page', {
        method: 'POST',
        body: JSON.stringify({ operation, ...input }),
      }),
    );
    return { status: response.status, value: await response.json() };
  };
  t.after(() => ctx.fiber.dispose());
  const open = (input = {}) =>
    call('open', {
      pageId: kind === 'html' ? 'inventory-test' : 'gea-proof',
      sessionId: id,
      resourceId: 'test-resource',
      ...input,
    });
  const execute = (name, args, signal = new AbortController().signal) =>
    ctx.tools
      .execute({
        calls: [
          { type: 'tool-call', id: crypto.randomUUID(), name, arguments: JSON.stringify(args) },
        ],
        agent,
        signal,
      })
      .then((batch) => batch.results[0].result);
  const reference = async (input) => {
    const binding = await routes.get('/api/page-interaction/binding').fetch();
    const { generation } = await binding.json();
    const response = await routes.get('/api/page-interaction/reference').fetch(
      new Request('https://local/api/page-interaction/reference', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: id,
          page: 'Original page',
          label: 'Chosen',
          text: 'chosen original content',
          targets: [],
          capturedAt: 'fixture',
          generation,
          ...input,
        }),
      }),
    );
    return { status: response.status, value: await response.json() };
  };
  const readReference = async (referenceId, sessionId = id) => {
    const response = await routes.get('/api/page-interaction/reference/read').fetch(
      new Request('https://local/api/page-interaction/reference/read', {
        method: 'POST',
        body: JSON.stringify({ sessionId, id: referenceId }),
      }),
    );
    return { status: response.status, value: await response.json() };
  };
  return {
    pages,
    call,
    grant,
    open,
    identity,
    observations,
    id,
    releases: () => releases,
    execute,
    reference,
    readReference,
    registerSession,
    generation: async () =>
      (await (await routes.get('/api/page-interaction/binding').fetch()).json()).generation,
    changeReferenceScope: (value) => {
      referenceScope = value;
    },
  };
}
const readDealerMock = await configuredWire('dealer');

test('page card facts keep their complete order and units even when detail compression has an unrelated focus', async (t) => {
  const h = await mount(t);
  h.pages.registerBusinessPage(
    {
      id: 'inventory-customer',
      pluginId: 'inventory-customer',
      label: '客户库存',
      kind: 'html',
      resourceId: 'test-resource',
      catalog: { surface: 'gea-html-inventory-customer', tool: 'gea_plugin_page_apply' },
    },
    async () => h.grant,
  );
  const {
    value: { owner },
  } = await h.open({ pageId: 'inventory-customer' });
  const metrics = Array.from({ length: 6 }, (_, i) => ({
    key: String(i),
    label: '指标' + i,
    value: i === 5 ? null : i + 0.125,
    unit: i === 1 ? '箱' : '%',
    coveredCount: 7,
    missingCount: 3,
    definition: ['该指标的完整口径说明'],
    sourceNotes: ['当前取数是上游汇总字段；上游业务公式未独立复算。'],
  }));
  const contract = { source: 'current-page', ruleRevision: '434' };
  const response = await h.call('context', {
    owner,
    parameters: {
      metrics,
      metricContract: contract,
      filters: { date: '2026-11-02' },
      rows: Array.from({ length: 200 }, (_, i) => ({ name: '客户' + i, details: 'x'.repeat(200) })),
    },
  });
  assert.equal(response.status, 200);
  for (const focus of [undefined, '前三张 卡片']) {
    const result = JSON.parse(
      (await h.execute('gea_page', { action: 'context', ...(focus ? { focus } : {}) })).value,
    );
    assert.deepEqual(
      result.context.metrics.map((m) => [m.label, m.value, m.unit]),
      metrics.map((m) => [m.label, m.value, m.unit]),
    );
    assert.deepEqual(result.context.metricContract, contract);
    assert.equal(result.context.metrics[0].coveredCount, 7);
    assert.equal(result.context.metrics[0].missingCount, 3);
    assert.deepEqual(
      result.context.metrics.map((m) => m.definition),
      metrics.map((m) => m.definition),
    );
    assert.deepEqual(
      result.context.metrics.map((m) => m.sourceNotes),
      metrics.map((m) => m.sourceNotes),
    );
  }
});

test('order evidence retains the latest period and all numerical components through compression', async (t) => {
  const h = await mount(t);
  h.pages.registerBusinessPage(
    {
      id: 'inventory-orderworkbench',
      pluginId: 'inventory-orderworkbench',
      label: '订单工作台',
      kind: 'html',
      resourceId: 'test-resource',
      catalog: {
        surface: 'gea-html-inventory-orderworkbench',
        tool: 'gea_plugin_page_apply',
      },
    },
    async () => h.grant,
  );
  const {
    value: { owner },
  } = await h.open({ pageId: 'inventory-orderworkbench' });
  for (const start of ['2026-11-16', '2026-11-09']) {
    const current = {
      value: 3.81,
      numerator: 161453,
      denominator: 4232553,
      pending: 3046,
      pendingUnit: '条候选商品明细',
      scope: '可判定样本，非全量',
    };
    await h.call('context', {
      owner,
      parameters: {
        period: { week: start },
        metrics: [{ key: '作废率', value: '3.81%' }],
        evidence: {
          selected: 'week',
          readAt: start,
          periods: {
            week: {
              start,
              endExclusive: start === '2026-11-09' ? '2026-11-16' : '2026-11-19',
              metrics: {
                作废率: current,
                周转天数: { value: 14.6, pending: null },
              },
            },
          },
        },
        rows: Array.from({ length: 200 }, () => ({ text: 'x'.repeat(300) })),
      },
    });
    const result = JSON.parse(
      (await h.execute('gea_page', { action: 'context', focus: '卡片' })).value,
    );
    assert.equal(result.context.period.week, start);
    assert.equal(result.context.evidence.periods.week.start, start);
    assert.deepEqual(result.context.evidence.periods.week.metrics.作废率, current);
    assert.equal(result.context.evidence.periods.week.metrics.周转天数.pending, null);
  }
});

async function authorCatalog(t, id) {
  const dom = new JSDOM(
    id === 'personal' ? await personalFixtureHtml() : await configuredPageHtml(id),
    {
      url: 'https://host.example/' + id,
      referrer: 'https://host.example/',
      runScripts: 'outside-only',
      pretendToBeVisual: true,
    },
  );
  t.after(() => dom.window.close());
  Object.assign(dom.window, {
    AbortController,
    AbortSignal,
    TextEncoder,
    TextDecoder,
    structuredClone,
  });
  dom.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get() {
      return this.textContent;
    },
  });
  dom.window.fetch = () => {
    throw Error('Unexpected real I/O');
  };
  const messages = [];
  dom.window.parent.postMessage = (message) => messages.push(message);
  const port = {
    start() {},
    close() {},
    async postMessage(message) {
      messages.push(message);
      if (message.type === 'request') {
        const result =
          id === 'dealer' && message.method === 'sql'
            ? await readDealerMock(message.parameters)
            : { accepted: true };
        queueMicrotask(() =>
          port.onmessage?.({ data: { type: 'response', id: message.id, result } }),
        );
      }
    },
  };
  for (const script of dom.window.document.querySelectorAll(
    'script:not([type="application/json"])',
  ))
    dom.window.eval(script.textContent);
  dom.window.dispatchEvent(
    new dom.window.MessageEvent('message', {
      source: dom.window.parent,
      origin: 'https://host.example',
      ports: [port],
      data: {
        protocol: 'gea-html-v2',
        type: 'connect',
        context: { session: 'catalog-fixture', plugin: 'inventory-' + id },
      },
    }),
  );
  if (id === 'personal') {
    for (
      let i = 0;
      i < 100 &&
      !messages.some((m) => m.protocol === 'dsh-workbench-view-v1' && m.type === 'ready');
      i++
    )
      await new Promise((done) => setTimeout(done, 10));
    dom.window.dispatchEvent(
      new dom.window.MessageEvent('message', {
        source: dom.window.parent,
        origin: 'https://host.example',
        data: {
          protocol: 'dsh-workbench-view-v1',
          type: 'restore',
          page: 'inventory-personal',
          version: 1,
          channel: 'catalog-view',
          generation: 1,
          state: { version: 1 },
        },
      }),
    );
  }
  let catalog;
  for (let i = 0; i < 100; i++) {
    catalog = messages.filter((m) => m.type === 'catalog').at(-1);
    if (
      catalog?.elements?.some((e) =>
        id === 'dealer'
          ? e.id === 'filter:customer' && e.editable
          : e.id.startsWith('personal:risk:'),
      )
    )
      break;
    await new Promise((done) => setTimeout(done, 10));
  }
  return { dom, catalog, messages };
}
test('the real dealer author catalog accepts its empty all-customers option through the real page route and registry', async (t) => {
  const { catalog } = await authorCatalog(t, 'dealer');
  const filter = catalog?.elements?.find((e) => e.id === 'filter:customer');
  assert.equal(filter?.value, '');
  assert.equal(filter.editable, true);
  assert.equal(
    filter.options,
    undefined,
    'current customer-code input is free text, not a stale customer list',
  );
  const h = await mount(t),
    {
      value: { owner },
    } = await h.open();
  const send = (elements) =>
    h.call('catalog', {
      owner,
      parameters: { catalog: { elements }, pageSource: 'self-report', toolMessages: [] },
    });
  const accepted = await send(JSON.parse(JSON.stringify(catalog.elements)));
  assert.equal(accepted.status, 200, JSON.stringify(accepted.value));
  const strictInvalid = [
    { ...filter, id: '' },
    { ...filter, label: '' },
    { ...filter, actions: [''] },
    { ...filter, members: [''] },
    { ...filter, value: 42 },
    { ...filter, value: 'x'.repeat(201) },
    { ...filter, options: [42] },
    { ...filter, options: ['x'.repeat(121)] },
    { ...filter, options: Array(25).fill('a') },
  ];
  for (const invalid of strictInvalid) {
    const rejected = await send([invalid]);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.value.error, 'INVALID_PAGE_CATALOG');
  }
  assert.equal(
    (await send(JSON.parse(JSON.stringify(catalog.elements)))).status,
    200,
    'strict invalid declarations do not break the valid current author',
  );
});
test('personal actual risk rows use legal matching catalog and DOM targets while original business keys stay intact', async (t) => {
  const { dom, catalog, messages } = await authorCatalog(t, 'personal');
  const context = messages.filter((m) => m.method === 'context').at(-1).parameters;
  const risk = context.parts.personalWorkbench.risks.find(
    (r) => r.id === '["郑州","AGE","60天以上库存"]',
  );
  assert.ok(risk, 'the original business risk key is preserved');
  const target = 'personal:risk:' + createHash('sha256').update(risk.id).digest('hex');
  assert.ok(catalog.elements.some((e) => e.id === target));
  assert.ok(
    dom.window.document.querySelector(`[data-page-target="${target}"]`),
    'the visible row targets exactly the published element',
  );
  const h = await mount(t),
    {
      value: { owner },
    } = await h.open();
  const response = await h.call('catalog', {
    owner,
    parameters: {
      catalog: { elements: JSON.parse(JSON.stringify(catalog.elements)) },
      pageSource: 'self-report',
      toolMessages: [],
    },
  });
  assert.equal(response.status, 200, JSON.stringify(response.value));
});
test('HTML keeps self-reported actions and AG-UI as two real channels on one exact owner', async (t) => {
  const h = await mount(t);
  const {
    value: { owner },
  } = await h.open();
  assert.equal((await h.call('access', { owner })).value.mode, 'test');
  await h.call('context', { owner, parameters: { rows: [{ id: 'A' }] } });
  assert.match((await h.execute('gea_page', { action: 'context' })).value, /"id":"A"/);
  await h.call('register', { owner, parameters: { name: 'refresh', description: 'Refresh' } });
  const invoked = h.execute('gea_page', { action: 'refresh' });
  await new Promise((r) => setTimeout(r, 10));
  const events = (await h.call('events', { owner })).value;
  assert.equal(events[0].name, 'refresh');
  await h.call('reply', { owner, parameters: { id: events[0].id, result: { refreshed: true } } });
  assert.match((await invoked).value, /refreshed/);
  const catalog = {
    elements: [{ id: 'filters', role: 'control', label: 'Filters', actions: ['reset'] }],
  };
  await h.call('catalog', {
    owner,
    parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
  });
  const action = h.execute('gea_plugin_page_apply', {
    kind: 'invoke',
    target: 'filters',
    action: 'reset',
    reason: 'reset',
  });
  await new Promise((r) => setTimeout(r, 10));
  const queued = (
    await h.call('catalog', {
      owner,
      parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
    })
  ).value.events;
  assert.ok(queued.length > 0);
  const toolCallId = queued[0].toolCallId;
  await h.call('catalog', {
    owner,
    parameters: {
      catalog,
      pageSource: 'self-report',
      toolMessages: [
        {
          id: 'result',
          role: 'tool',
          toolCallId,
          content: JSON.stringify({ toolCallId, applied: true }),
        },
      ],
    },
  });
  assert.match((await action).value, /"applied":true/);
});
test('replacement releases old owner and delayed close cannot revoke the new page', async (t) => {
  const h = await mount(t, 'native');
  const old = (await h.open()).value.owner;
  const current = (await h.open()).value.owner;
  assert.equal(h.releases(), 1);
  await h.call('close', { owner: old });
  assert.equal((await h.call('access', { owner: current })).status, 200);
  h.identity.abort();
  assert.equal((await h.call('access', { owner: current })).value.error, 'PAGE_OWNER_RELEASED');
  assert.equal(h.releases(), 2);
});
test('identity revocation cancels a page action and prevents late replies from reviving its owner', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  await h.call('register', { owner, parameters: { name: 'filter', description: 'Filter' } });
  const pending = h.execute('gea_page', { action: 'filter' });
  await new Promise((r) => setTimeout(r, 10));
  const events = (await h.call('events', { owner })).value;
  h.identity.abort();
  assert.equal((await pending).isError, true);
  assert.equal(
    (await h.call('reply', { owner, parameters: { id: events[0].id, result: 'late' } })).status,
    400,
  );
});
test('a legacy text success or mismatched JSON receipt never proves a page action applied', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  const catalog = {
    elements: [{ id: 'filters', role: 'control', label: 'Filters', actions: ['reset'] }],
  };
  await h.call('catalog', {
    owner,
    parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
  });
  for (const content of ['success', JSON.stringify({ toolCallId: 'forged', applied: true })]) {
    const pending = h.execute('gea_plugin_page_apply', {
      kind: 'invoke',
      target: 'filters',
      action: 'reset',
      reason: 'reset',
    });
    await new Promise((r) => setTimeout(r, 10));
    const events = (
      await h.call('catalog', {
        owner,
        parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
      })
    ).value.events;
    const toolCallId = events[0].toolCallId;
    await h.call('catalog', {
      owner,
      parameters: {
        catalog,
        pageSource: 'self-report',
        toolMessages: [{ id: 'receipt', role: 'tool', toolCallId, content }],
      },
    });
    assert.equal(JSON.parse((await pending).value).applied, false);
  }
});
test('references are bound to their exact owner and cannot claim a Native surface or another Session', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  const wrong = await h.reference({ owner, surface: 'gea-workbench' });
  assert.equal(wrong.status, 400);
  const valid = await h.reference({ owner, surface: 'gea-html-inventory-test' });
  assert.equal(valid.status, 200);
  assert.match(
    (await h.execute('page_reference_read', { id: valid.value.id })).value,
    /chosen original content/,
  );
  await h.call('close', { owner });
  assert.match(
    (await h.execute('page_reference_read', { id: valid.value.id })).value,
    /REFERENCE_UNAVAILABLE/,
  );
  assert.equal((await h.reference({ owner, surface: 'gea-html-inventory-test' })).status, 400);
});

test('closing one Session preserves another page cached binding, while identity revocation rejects both', async (t) => {
  const h = await mount(t);
  const other = SessionId('session-22222222-2222-4222-8222-222222222222');
  await h.registerSession(other);
  const ownerA = (await h.open()).value.owner;
  const ownerB = (await h.open({ sessionId: other })).value.owner;
  const generation = await h.generation();
  const captureB = () =>
    h.reference({
      owner: ownerB,
      sessionId: other,
      surface: 'gea-html-inventory-test',
      generation,
    });
  assert.equal((await captureB()).status, 200);
  await h.call('close', { owner: ownerA });
  const kept = await captureB();
  assert.equal(
    kept.status,
    200,
    'B must keep capturing with its existing client binding after A closes',
  );
  assert.equal((await h.readReference(kept.value.id, other)).status, 200);
  assert.equal(
    (await h.reference({ owner: ownerA, surface: 'gea-html-inventory-test', generation })).status,
    400,
  );
  h.identity.abort();
  assert.equal((await captureB()).status, 400);
  assert.equal((await h.readReference(kept.value.id, other)).status, 403);
});

test('a saved reference survives normal page reopen but requires its current view grant and original principal', async (t) => {
  const h = await mount(t),
    owner = (await h.open()).value.owner;
  const receipt = (await h.reference({ owner, surface: 'gea-html-inventory-test' })).value;
  assert.equal((await h.readReference(receipt.id)).value.text, 'chosen original content');
  assert.equal((await h.readReference(receipt.id, 'session-other')).status, 404);
  await h.call('close', { owner });
  assert.equal((await h.readReference(receipt.id)).status, 403);
  await h.open();
  assert.equal((await h.readReference(receipt.id)).value.text, 'chosen original content');
  h.changeReferenceScope('different-environment-tenant-user');
  assert.equal((await h.readReference(receipt.id)).status, 403);
  h.changeReferenceScope('fixture-principal');
  h.identity.abort();
  assert.equal((await h.readReference(receipt.id)).status, 403);
});

test('invalid context is rejected without replacing the current HTML observation', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  await h.call('context', { owner, parameters: { warehouse: 'A' } });
  const invalid = await h.call('context', { owner });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.value.error, 'INVALID_PAGE_CONTEXT');
  assert.equal(
    JSON.parse((await h.execute('gea_page', { action: 'context' })).value).context.warehouse,
    'A',
  );
});

test('Native observations reach their business grant without acquiring an HTML action channel', async (t) => {
  const h = await mount(t, 'native');
  const owner = (await h.open()).value.owner;
  assert.equal((await h.call('context', { owner, parameters: { warehouse: 'A' } })).status, 200);
  assert.deepEqual(h.observations, [{ warehouse: 'A' }]);
  assert.equal(
    (await h.call('register', { owner, parameters: { name: 'refresh' } })).value.error,
    'ACTION_NOT_ALLOWED',
  );
  assert.equal((await h.call('events', { owner })).value.error, 'HTML_PAGE_REQUIRED');
});

test('active HTML page requests renew its idle lease while an idle page expires', async (t) => {
  const h = await mount(t);
  const originalNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  t.after(() => {
    Date.now = originalNow;
  });
  const owner = (await h.open()).value.owner;
  now += 299000;
  assert.equal((await h.call('events', { owner })).status, 200);
  now += 299000;
  assert.equal((await h.call('events', { owner })).status, 200);
  now += 300001;
  assert.equal((await h.call('events', { owner })).value.error, 'PAGE_LEASE_EXPIRED');
});

for (const scenario of ['page left untouched', 'user answering a pending question']) {
  test(`${scenario} keeps page observations readable after fifteen minutes of polling`, async (t) => {
    const h = await mount(t);
    const originalNow = Date.now;
    let now = originalNow(),
      lastActivity = now;
    Date.now = () => now;
    t.after(() => {
      Date.now = originalNow;
    });
    h.grant.heartbeat = () => {
      lastActivity = Date.now();
    };
    const owner = (await h.open()).value.owner;
    await h.call('context', {
      owner,
      parameters: { page: 'MPS', parts: { check: { productCount: 1286 } } },
    });
    const initial = await h.execute('gea_page', { action: 'context' });
    assert.equal(JSON.parse(initial.value).context.parts.check.productCount, 1286);
    const answer = Promise.withResolvers();
    const afterAnswer =
      scenario === 'user answering a pending question'
        ? answer.promise.then(() => h.execute('gea_page', { action: 'context' }))
        : undefined;
    for (let minute = 0; minute < 15; minute++) {
      now += 60000;
      assert.equal((await h.call('events', { owner })).status, 200);
      assert.equal(lastActivity, now, 'the live owner must renew its business page identity');
    }
    if (scenario === 'user answering a pending question') {
      answer.resolve('continue reading this page');
    }
    const result = afterAnswer
      ? await afterAnswer
      : await h.execute('gea_page', { action: 'context' });
    assert.equal(JSON.parse(result.value).unchanged, true);
    assert.equal(h.observations.length, 1, 'polling must not republish old business observations');
    await h.call('context', {
      owner,
      parameters: { page: 'MPS', parts: { check: { productCount: 1287 } } },
    });
    const updated = await h.execute('gea_page', { action: 'context' });
    assert.equal(JSON.parse(updated.value).context.parts.check.productCount, 1287);
    await h.call('close', { owner });
    now += 60000;
    assert.equal((await h.call('events', { owner })).value.error, 'PAGE_OWNER_RELEASED');
    assert.equal(lastActivity, now - 60000, 'a released owner cannot renew its identity');
  });
}

test('a missing page is reported and a different resource or Session cannot acquire its owner', async (t) => {
  const h = await mount(t);
  assert.match((await h.execute('gea_page', { action: 'context' })).value, /不在业务工作台/);
  assert.equal(
    JSON.parse((await h.execute('gea_page', { action: 'context' })).value).code,
    'PAGE_NOT_IN_WORKBENCH',
  );
  assert.equal(
    (await h.open({ resourceId: 'unrelated-plugin' })).value.error,
    'PAGE_RESOURCE_NOT_ALLOWED',
  );
  assert.match(
    (await h.open({ sessionId: 'session-22222222-2222-4222-8222-222222222222' })).value.error,
    /session .* not found/,
  );
  const owner = (await h.open()).value.owner;
  assert.equal((await h.call('access', { owner })).status, 200);
  await h.call('close', { owner });
  assert.equal((await h.call('access', { owner })).value.error, 'PAGE_OWNER_RELEASED');
  assert.equal(
    JSON.parse((await h.execute('gea_page', { action: 'context' })).value).code,
    'PAGE_NOT_IN_WORKBENCH',
  );
});

test('correlated HTML replies resolve only the matching action and cancellation removes queued work', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  await h.call('register', { owner, parameters: { name: 'filter', description: 'Filter' } });
  const pending = h.execute('gea_page', {
    action: 'filter',
    parameters: JSON.stringify({ warehouseId: 'A' }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  const [event] = (await h.call('events', { owner })).value;
  assert.match(event.session, /^session-/);
  assert.equal(event.session, h.id);
  assert.deepEqual(event.arguments, { warehouseId: 'A' });
  let settled = false;
  pending.then(() => {
    settled = true;
  });
  await h.call('reply', { owner, parameters: { id: 'unrelated', result: { status: 'wrong' } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  await h.call('reply', { owner, parameters: { id: event.id, result: { status: 'filtered' } } });
  assert.deepEqual(JSON.parse((await pending).value), { status: 'filtered' });
  const abort = new AbortController();
  const cancelled = h.execute('gea_page', { action: 'filter' }, abort.signal);
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort();
  assert.equal((await cancelled).isError, true);
  assert.deepEqual((await h.call('events', { owner })).value, []);
});

test('an HTML action timeout clears undelivered work', async (t) => {
  const h = await mount(t);
  const owner = (await h.open()).value.owner;
  await h.call('register', { owner, parameters: { name: 'refresh', description: 'Refresh' } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = h.execute('gea_page', { action: 'refresh' });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(55000);
  assert.match(JSON.stringify(await pending), /PAGE_ACTION_TIMEOUT/);
  assert.deepEqual((await h.call('events', { owner })).value, []);
});

test('the original regional view-only grant allows its visible module filter through the official page tool', async (t) => {
  const h = await mount(t, 'html', true);
  const {
    value: { owner },
  } = await h.open();
  const catalog = {
    elements: [
      {
        id: 'filter:module',
        role: 'field',
        label: '工作台模块',
        value: 'overview',
        options: ['overview', 'follow', 'category', 'review', 'analysis'],
        editable: true,
        effect: 'view',
      },
    ],
  };
  await h.call('catalog', {
    owner,
    parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
  });
  const action = h.execute('gea_plugin_page_apply', {
    kind: 'setValue',
    target: 'filter:module',
    value: 'follow',
    reason: '查看模拟提报跟催',
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const events = (
    await h.call('catalog', {
      owner,
      parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
    })
  ).value.events;
  if (events.length) {
    const toolCallId = events[0].toolCallId;
    await h.call('catalog', {
      owner,
      parameters: {
        catalog,
        pageSource: 'self-report',
        toolMessages: [
          {
            id: 'regional-view-receipt',
            role: 'tool',
            toolCallId,
            content: JSON.stringify({ toolCallId, applied: true }),
          },
        ],
      },
    });
  }
  assert.match((await action).value, /"applied":true/);
  const protectedCatalog = {
    elements: [
      { id: 'field:draft', role: 'field', label: '普通草稿', editable: true },
      { id: 'field:readonly', role: 'field', label: '只读', effect: 'view' },
      {
        id: 'action:submit',
        role: 'control',
        label: '提交',
        actions: ['invoke'],
        effect: 'submit',
      },
      {
        id: 'action:approve',
        role: 'control',
        label: '审批',
        actions: ['invoke'],
        effect: 'approve',
      },
    ],
  };
  await h.call('catalog', {
    owner,
    parameters: { catalog: protectedCatalog, pageSource: 'self-report', toolMessages: [] },
  });
  for (const [args, error] of [
    [{ kind: 'setValue', target: 'field:draft', value: 'draft' }, 'DATA_ACTION_NOT_ALLOWED'],
    [{ kind: 'setValue', target: 'field:readonly', value: 'readonly' }, 'ELEMENT_NOT_EDITABLE'],
    [
      { kind: 'invoke', target: 'action:submit', action: 'invoke', confirm: true },
      'EFFECT_NOT_ALLOWED',
    ],
    [
      { kind: 'invoke', target: 'action:approve', action: 'invoke', confirm: true },
      'EFFECT_NOT_ALLOWED',
    ],
  ])
    assert.equal(JSON.parse((await h.execute('gea_plugin_page_apply', args)).value).error, error);
  const queued = (
    await h.call('catalog', {
      owner,
      parameters: { catalog: protectedCatalog, pageSource: 'self-report', toolMessages: [] },
    })
  ).value.events;
  assert.deepEqual(queued, []);
});

test('explicit view filters keep the existing public cancellation, rate limit and owner release protections', async (t) => {
  const h = await mount(t, 'html', true),
    owner = (await h.open()).value.owner;
  const catalog = {
    elements: [
      { id: 'filter:module', role: 'field', label: '工作台模块', editable: true, effect: 'view' },
    ],
  };
  await h.call('catalog', {
    owner,
    parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
  });
  for (let index = 0; index < 30; index++) {
    const abort = new AbortController();
    const pending = h.execute(
      'gea_plugin_page_apply',
      { kind: 'setValue', target: 'filter:module', value: 'follow' },
      abort.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    abort.abort();
    assert.equal((await pending).isError, true);
  }
  const limited = JSON.parse(
    (
      await h.execute('gea_plugin_page_apply', {
        kind: 'setValue',
        target: 'filter:module',
        value: 'follow',
      })
    ).value,
  );
  assert.equal(limited.error, 'DRAFT_RATE_LIMITED');
  const events = (
    await h.call('catalog', {
      owner,
      parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
    })
  ).value.events;
  assert.deepEqual(events, []);
  await h.call('close', { owner });
  const unavailable = await h.execute('gea_plugin_page_apply', {
    kind: 'setValue',
    target: 'filter:module',
    value: 'follow',
  });
  assert.equal(unavailable.isError, true);
  assert.equal(
    (
      await h.call('catalog', {
        owner,
        parameters: { catalog, pageSource: 'self-report', toolMessages: [] },
      })
    ).status,
    400,
  );
});

test('disabled capability keeps its static owner but rejects page actions and reference capture', async (t) => {
  const h = await mount(t, 'html', true, false);
  const opened = await h.open();
  assert.equal(opened.status, 200);
  const owner = opened.value.owner;
  assert.match(
    JSON.stringify(await h.execute('gea_page', { action: 'context' })),
    /EFFECT_NOT_ALLOWED/,
  );
  assert.match(
    JSON.stringify(await h.execute('gea_page', { action: 'refresh' })),
    /EFFECT_NOT_ALLOWED/,
  );
  const receipt = await h.reference({ owner, surface: 'gea-html-inventory-test' });
  assert.equal(receipt.status, 400);
  assert.match(receipt.value.error, /PAGE_REFERENCE_ACCESS_DENIED/);
});

test('page insight requires an owned view grant and rejects released owners', async (t) => {
  const f = await mount(t);
  const { value: opened } = await f.open();
  const input = { owner: opened.owner, parameters: { evidence: { current: 100 } } };
  assert.notEqual((await f.call('insight', input)).status, 200);
  f.grant.insight = async (data, signal) => {
    signal.throwIfAborted();
    return { answer: String(data.evidence.current) };
  };
  assert.deepEqual((await f.call('insight', input)).value, { answer: '100' });
  await f.call('close', { owner: opened.owner });
  assert.notEqual((await f.call('insight', input)).status, 200);
});

for (const kind of ['html', 'native'])
  test(
    kind + ' snapshots separate fresh captures, historical selections and DSH files',
    async (t) => {
      const h = await mount(t, kind);
      const owner = (await h.open()).value.owner;
      const table = {
        label: '清单',
        columns: ['编号', '名称', '库存'],
        rows: Array.from({ length: 50 }, (_, i) => [
          String(i + 1).padStart(8, '0'),
          '汤圆'.repeat(80),
          i === 27 ? '' : String(i),
        ]),
      };
      const historical = {
        owner,
        surface: kind === 'html' ? 'gea-html-inventory-test' : 'gea-workbench',
        kind: 'table',
        table,
        text: '原始'.repeat(5000),
      };
      const id = (await h.reference(historical)).value.id;
      const read = async (name, args) => {
        const res = await h.execute(name, args);
        assert.equal(typeof res.value, 'string', JSON.stringify(res).slice(0, 300));
        assert.ok(res.value.length <= 6000);
        return JSON.parse(res.value);
      };
      const follow = ({ tool, args }) => read(tool, args);
      const ref = await read('page_reference_read', { id });
      assert.equal(ref.source, 'USER_PAGE_REFERENCE');
      assert.equal(ref.tables[0].rowCount, 50);
      const file = await follow(ref.fileRead);
      const stored = JSON.parse(await readFile(file.artifact.locator, 'utf8'));
      assert.deepEqual(stored.tables, [table]);
      assert.equal(stored.tables[0].rows[27][2], '');
      let next = ref.readRows;
      const all = [];
      while (next) {
        const page = await follow(next);
        all.push(...page.rows);
        next = page.nextRead;
      }
      assert.deepEqual(all, table.rows);
      const current = async (rows, params = {}) => {
        const pending = read('gea_page', {
          action: 'snapshot',
          parameters: JSON.stringify(params),
        });
        const poll = async (toolMessages = []) =>
          h.call('catalog', {
            owner,
            parameters: { catalog: null, pageSource: 'self-report', toolMessages },
          });
        let event;
        for (let i = 0; i < 100 && !event; i++) {
          await new Promise((r) => setTimeout(r, 5));
          event = (await poll()).value.events[0];
        }
        assert.equal(event.toolCallName, 'workbench.capture');
        const content = JSON.stringify({
          text: '当前页',
          capturedAt: new Date().toISOString(),
          pagination: [],
          tables: [{ ...table, rows }],
        });
        const receipt = await poll([
          { id: 'snapshot', role: 'tool', toolCallId: event.toolCallId, content },
        ]);
        assert.equal(receipt.status, 200);
        return pending;
      };
      const first = await current(table.rows.slice(0, 10));
      assert.equal(first.tables[0].rowCount, 10);
      const full = await current(table.rows, { ifRevision: first.revision });
      assert.equal(full.tables[0].rowCount, 50);
      assert.equal(full.source, 'CURRENT_PAGE');
      const same = await current(table.rows, { ifRevision: full.revision });
      assert.equal(same.unchanged, true);
      const selected = await read('gea_page', {
        action: 'snapshot',
        parameters: JSON.stringify({
          revision: full.revision,
          mode: 'rows',
          columns: [1, 3],
          offset: 27,
          limit: 1,
        }),
      });
      assert.deepEqual(selected.rows, [['00000028', '']]);
      const live = await follow(full.fileRead);
      assert.deepEqual(JSON.parse(await readFile(live.artifact.locator, 'utf8')).tables, [table]);
      const changed = structuredClone(table.rows);
      changed[49][2] = 'changed';
      const newer = await current(changed, { ifRevision: full.revision });
      assert.notEqual(newer.revision, full.revision);
      const stale = await h.execute(full.readRows.tool, full.readRows.args);
      assert.equal(stale.isError, true);
      const original = await read('page_reference_read', {
        id,
        parameters: JSON.stringify({ mode: 'rows', offset: 49 }),
      });
      assert.equal(original.rows[0][2], '49');
      h.changeReferenceScope('other');
      assert.equal((await follow(ref.fileRead)).error, 'REFERENCE_UNAVAILABLE');
      assert.equal((await h.execute(newer.fileRead.tool, newer.fileRead.args)).isError, true);
    },
  );
