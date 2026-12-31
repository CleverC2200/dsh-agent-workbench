import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import React from 'react';

const require = createRequire(import.meta.url);
const bundle = await build({
  alias: {
    '@deepseek-ai/dsh-client-ui-primitives':
      '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
    '@deepseek-ai/dsh-client-ui-primitives/client':
      '@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts',
  },
  entryPoints: ['src/client.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom'],
  loader: { '.css': 'text', '.module.css': 'text', '.png': 'dataurl' },
});
const module = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(
  module,
  module.exports,
  require,
);
const { apply } = module.exports;
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function fixture(t, { menu, cwd, configCwd, language = 'zh', picked = '/workspace/B' } = {}) {
  const dom = new JSDOM('<main id="root"></main>', { url: 'https://host.example/workbench' });
  const saved = [
    'window',
    'document',
    'Node',
    'HTMLElement',
    'fetch',
    'IS_REACT_ACT_ENVIRONMENT',
  ].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const lists = [],
    selections = [],
    sessions = [],
    opened = [];
  let pickerCalls = 0;
  const request = async (url, options) => {
    const path = new URL(url, 'https://host.example');
    if (path.pathname === '/api/agent-workbench/pages') return Response.json([]);
    if (path.pathname === '/api/agent-workbench/config') return Response.json({ cwd: configCwd });
    if (path.pathname === '/api/agent-manage/resources') {
      lists.push(path.searchParams.get('cwd'));
      return Response.json([
        { id: 'prompt:fixture', label: 'Fixture', kind: 'prompt', enabled: true },
      ]);
    }
    if (path.pathname === '/api/agent-manage/resources/select') {
      selections.push(JSON.parse(options.body));
      return Response.json({ preset: 'fixture-preset' });
    }
    throw Error('Unexpected resource request: ' + url);
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    HTMLElement: dom.window.HTMLElement,
    fetch: request,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const cleanups = [],
    slots = new Map(),
    locales = new Map();
  const selectedPresets = new Map();
  const sessionCatalogue = {
    phase: 'ready',
    ids: cwd ? ['current'] : [],
    byId: cwd
      ? { current: { id: 'current', cwd, retainedBy: { mainView: 1 }, draft: 'keep my draft' } }
      : {},
  };
  const workspaceCatalogue = {
    phase: 'ready',
    archivedSessionIds: [],
    items: cwd
      ? [
          {
            workspaceId: 'current-workspace',
            path: cwd,
            sessionIds: ['current'],
            createdAt: '2026-01-01',
          },
        ]
      : [],
  };
  let navigation = new AbortController();
  const ctx = {
    ...menu,
    locale: {
      register: (name, copy) => {
        locales.set(name, copy);
        return () => {};
      },
      bind: (name) => (key) => locales.get(name)?.[language]?.[key] ?? key,
      getSnapshot: () => ({ active: language }),
      subscribe: () => () => {},
    },
    effect: (fn) => {
      const off = fn();
      if (typeof off === 'function') cleanups.push(off);
    },
    provide: (name, value) => {
      ctx[name] = value;
    },
    get: () => undefined,
    inject: (names, fn) => {
      if (names.every((name) => ctx[name])) fn(ctx);
    },
    on: () => () => {},
    layout: {
      selectPanel() {},
      beginNavigation() {
        navigation.abort();
        navigation = new AbortController();
        return navigation.signal;
      },
    },
    slots: {
      entries: () => [],
      entriesOfSlot: () => [],
      subscribe: () => () => {},
      registerFactory: () => () => {},
      register: (options, component) => {
        slots.set(options.id ?? options.key ?? options.name, component);
        return () => {};
      },
      inject: (_name, fn) => {
        const off = fn();
        if (typeof off === 'function') cleanups.push(off);
      },
    },
    remote: {},
    'remote.session': {},
    workspaces: {
      list: { getSnapshot: () => workspaceCatalogue },
      create: async ({ path }) => {
        const existing = workspaceCatalogue.items.find((row) => row.path === path);
        if (existing) return existing;
        const workspaceId = 'workspace-' + workspaceCatalogue.items.length;
        workspaceCatalogue.items.push({
          workspaceId,
          path,
          sessionIds: [],
          createdAt: '2026-11-05',
        });
        return { workspaceId, path };
      },
    },
    sessions: {
      list: { getSnapshot: () => sessionCatalogue },
      create: async ({ workspaceId }) => {
        const id = 'created-' + sessions.length;
        const session = {
          cwd: workspaceCatalogue.items.find((row) => row.workspaceId === workspaceId).path,
        };
        sessions.push(session);
        sessionCatalogue.ids.push(id);
        sessionCatalogue.byId[id] = { ...session, id, updatedAt: sessions.length, retainedBy: {} };
        workspaceCatalogue.items.find((row) => row.workspaceId === workspaceId).sessionIds.push(id);
        return id;
      },
      retain: (sessionId) => ({
        sessionId,
        ready: Promise.resolve(),
        release() {},
        binding: {
          session: {
            projections: {
              faceOf: () => ({
                getSnapshot: () => selectedPresets.get(sessionId) ?? 'fixture-preset',
              }),
            },
          },
        },
      }),
    },
    conversation: {},
    uiConversation: { userText: { register: () => () => {} } },
    uiWorkspace: {
      pickDirectory: async () => {
        pickerCalls++;
        return picked;
      },
      openSession: (id) => opened.push(id),
    },
  };
  ctx.remote.session = {
    create: async ({ workspaceId, agentPreset }) => {
      const sessionId = await ctx.sessions.create({ workspaceId });
      selectedPresets.set(sessionId, agentPreset);
      return { ok: true, value: { sessionId, agentPreset } };
    },
  };
  const errors = [],
    originalError = console.error;
  console.error = (...args) => errors.push(args);
  apply(ctx);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await React.act(() => root.unmount());
    cleanups.reverse().forEach((off) => off());
    console.error = originalError;
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  await React.act(async () =>
    root.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(slots.get('gea-workspace-directory-prompt')),
        menu &&
          React.createElement(slots.get('sidebar'), {
            collapsed: false,
            width: 280,
            usePanelInfo: (select) => select({ activePanelId: null }),
            useWorkspaces: (select) => select(workspaceCatalogue),
            renderSlot: () => null,
          }),
        menu && React.createElement(slots.get('gea-conversation-creation-warning')),
      ),
    ),
  );
  return {
    ctx,
    sessionCatalogue,
    workspaceCatalogue,
    selectedPresets,
    lists,
    selections,
    sessions,
    opened,
    errors,
    pickerCalls: () => pickerCalls,
    chooseDirectory: async () => {
      await React.act(settle);
      const dialog = document.querySelector('[role="dialog"]');
      assert.ok(dialog, 'explain directory selection before opening the system picker');
      assert.equal(pickerCalls, 0);
      await React.act(() => dialog.querySelector('[data-modal-autofocus]').click());
    },
    text: () => dom.window.document.body.textContent,
  };
}

test('switching Agents reuses the last selected Core workspace after leaving the main Conversation', async (t) => {
  const h = await fixture(t);
  const first = h.ctx.agentWorkbench.startAgent('agent-A');
  await h.chooseDirectory();
  await first;
  const original = structuredClone(h.sessionCatalogue.byId['created-0']);
  const second = h.ctx.agentWorkbench.startAgent('agent-B');
  void second.catch(() => {});
  await React.act(settle);
  assert.equal(
    document.querySelector('[role="dialog"]'),
    null,
    'Agent B must reuse Agent A workspace without asking again',
  );
  await second;
  assert.deepEqual(h.sessions, [{ cwd: '/workspace/B' }, { cwd: '/workspace/B' }]);
  assert.deepEqual(
    [...h.selectedPresets],
    [
      ['created-0', 'agent-A'],
      ['created-1', 'agent-B'],
    ],
  );
  assert.deepEqual(h.opened, ['created-0', 'created-1']);
  assert.equal(h.pickerCalls(), 1);
  assert.deepEqual(h.sessionCatalogue.byId['created-0'], original);
});

test('Agent start chooses recent session activity over workspace creation order without a main Conversation', async (t) => {
  const h = await fixture(t);
  h.workspaceCatalogue.items.push(
    {
      workspaceId: 'older',
      path: '/active/project',
      sessionIds: ['active'],
      createdAt: '2026-01-01',
    },
    { workspaceId: 'newer', path: '/new/project', sessionIds: [], createdAt: '2026-01-02' },
  );
  h.sessionCatalogue.byId.active = {
    id: 'active',
    cwd: '/active/project',
    updatedAt: Date.parse('2026-11-05'),
    retainedBy: {},
    draft: 'keep',
  };
  const original = structuredClone(h.sessionCatalogue.byId.active);
  const starting = h.ctx.agentWorkbench.startAgent('agent-B');
  void starting.catch(() => {});
  await React.act(settle);
  assert.equal(
    document.querySelector('[role="dialog"]'),
    null,
    'recent Core workspace must suppress the directory prompt',
  );
  await starting;
  assert.deepEqual(h.sessions, [{ cwd: '/active/project' }]);
  assert.equal(h.pickerCalls(), 0);
  assert.deepEqual(h.sessionCatalogue.byId.active, original);
});

test('switching Agents preserves the current workspace even when another workspace was used more recently', async (t) => {
  const h = await fixture(t, { cwd: '/current/project' });
  h.workspaceCatalogue.items.push({
    workspaceId: 'recent',
    path: '/recent/project',
    sessionIds: ['recent'],
    createdAt: '2026-11-05',
  });
  h.sessionCatalogue.byId.recent = {
    id: 'recent',
    cwd: '/recent/project',
    updatedAt: Date.parse('2026-11-05'),
    retainedBy: {},
  };
  const original = structuredClone(h.sessionCatalogue.byId.current);
  await h.ctx.agentWorkbench.startAgent('agent-A');
  await h.ctx.agentWorkbench.startAgent('agent-B');
  assert.deepEqual(h.sessions, [{ cwd: '/current/project' }, { cwd: '/current/project' }]);
  assert.equal(h.pickerCalls(), 0);
  assert.deepEqual(h.sessionCatalogue.byId.current, original);
});

test(
  'Agent configuration starts the chosen preset in a fresh native Conversation with the current Workspace',
  { timeout: 10000 },
  async (t) => {
    const h = await fixture(t, { cwd: '/workspace/A', configCwd: '/configured/unused' });
    const original = structuredClone(h.sessionCatalogue.byId.current);
    h.ctx.agentWorkbench.registerFrame({ id: 'agent-config', kind: 'native', render() {} });
    await h.ctx.agentWorkbench.open('agent-config');
    await h.ctx.agentWorkbench.startAgent('personal-agent');
    assert.deepEqual(h.sessions, [{ cwd: '/workspace/A' }]);
    assert.deepEqual([...h.selectedPresets], [['created-0', 'personal-agent']]);
    assert.deepEqual(h.opened, ['created-0']);
    assert.equal(h.pickerCalls(), 0);
    assert.equal(h.ctx.agentWorkbench.getSnapshot().selectedDocument, undefined);
    assert.deepEqual(h.sessionCatalogue.byId.current, original);
  },
);

for (const configCwd of ['/configured/project', undefined]) {
  test(
    `Agent start uses ${configCwd ? 'the configured Workspace' : 'the user-selected directory'} without a current Conversation`,
    { timeout: 10000 },
    async (t) => {
      const h = await fixture(t, { configCwd });
      const starting = h.ctx.agentWorkbench.startAgent('personal-agent');
      if (!configCwd) await h.chooseDirectory();
      await starting;
      assert.deepEqual(h.sessions, [{ cwd: configCwd ?? '/workspace/B' }]);
      assert.deepEqual([...h.selectedPresets], [['created-0', 'personal-agent']]);
      assert.deepEqual(h.opened, ['created-0']);
      assert.equal(h.pickerCalls(), configCwd ? 0 : 1);
    },
  );
}

test(
  'cancelling Agent start directory selection retains the configuration page and creates no Conversation',
  { timeout: 10000 },
  async (t) => {
    const h = await fixture(t, { picked: null });
    h.ctx.agentWorkbench.registerFrame({ id: 'agent-config', kind: 'native', render() {} });
    await h.ctx.agentWorkbench.open('agent-config');
    const starting = h.ctx.agentWorkbench.startAgent('personal-agent');
    const rejected = assert.rejects(starting, /WORKBENCH_WORKSPACE_REQUIRED/);
    await h.chooseDirectory();
    await rejected;
    assert.deepEqual(h.sessions, []);
    assert.deepEqual([...h.selectedPresets], []);
    assert.deepEqual(h.opened, []);
    assert.equal(h.ctx.agentWorkbench.getSnapshot().selectedDocument.id, 'agent-config');
  },
);

test(
  'a late Agent directory choice after navigation cannot create or select a Conversation',
  { timeout: 10000 },
  async (t) => {
    const choice = Promise.withResolvers();
    const h = await fixture(t, { picked: choice.promise });
    const starting = h.ctx.agentWorkbench.startAgent('personal-agent');
    await h.chooseDirectory();
    await settle();
    h.ctx.layout.beginNavigation();
    choice.resolve('/late/project');
    await assert.rejects(starting, { name: 'AbortError' });
    assert.deepEqual(h.sessions, []);
    assert.deepEqual([...h.selectedPresets], []);
    assert.deepEqual(h.opened, []);
  },
);

async function menuFixture(t) {
  let identity = {
    state: 'confirmed',
    scope: 'scope-one',
    subject: 'user',
    status: { environment: 'production', authenticated: true, user: null },
  };
  const listeners = new Set();
  const catalog = {
    agents: [
      {
        id: 'market-id',
        agentCode: 'future-consumer',
        agentName: '分析助手',
        businessDomain: 'planning',
        conversationPreset: 'registered-preset',
      },
    ],
    domains: {
      kind: 'available',
      items: [{ value: 'planning', text: '计划管理', description: null }],
    },
  };
  const navigation = { read: async () => catalog };
  const h = await fixture(t, {
    cwd: '/workspace/A',
    menu: {
      businessNavigation: navigation,
      businessAccount: {
        getSnapshot: () => identity,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  });
  const button = () => document.querySelector('[data-gea-business-entry="market-id"]');
  assert.equal(button()?.textContent, '分析助手');
  return {
    ...h,
    button,
    catalog,
    navigation,
    logout: () => {
      identity = { ...identity, scope: null, status: { ...identity.status, authenticated: false } };
      for (const listener of listeners) listener();
    },
  };
}

test('a chat-only menu entry opens its registered preset once and preserves the previous draft', async (t) => {
  const h = await menuFixture(t);
  const original = structuredClone(h.sessionCatalogue.byId.current);
  const fresh = Promise.withResolvers();
  h.navigation.read = () => fresh.promise;
  await React.act(async () => {
    h.button().click();
    h.button().click();
  });
  assert.equal(h.button().disabled, true);
  assert.deepEqual(h.sessions, []);
  await React.act(async () => {
    fresh.resolve(h.catalog);
    await settle();
  });
  assert.deepEqual(h.sessions, [{ cwd: '/workspace/A' }]);
  assert.deepEqual([...h.selectedPresets], [['created-0', 'registered-preset']]);
  assert.deepEqual(h.opened, ['created-0']);
  assert.deepEqual(h.sessionCatalogue.byId.current, original);
  assert.deepEqual(h.errors, []);
});

test('a withdrawn market entry cannot start the previous preset', async (t) => {
  const h = await menuFixture(t);
  h.navigation.read = async () => ({ ...h.catalog, agents: [] });
  await React.act(async () => h.button().click());
  assert.equal(h.button(), null);
  assert.deepEqual(h.sessions, []);
  assert.match(h.text(), /权限或预设已变化/);
});

test('logout while creating a business chat never opens the late session', async (t) => {
  const h = await menuFixture(t);
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const create = h.ctx.remote.session.create;
  h.ctx.remote.session.create = async (options) => {
    started.resolve();
    await pending.promise;
    return create(options);
  };
  await React.act(async () => {
    h.button().click();
    await started.promise;
  });
  await React.act(async () => h.logout());
  await React.act(async () => pending.resolve());
  assert.deepEqual(h.opened, []);
  assert.equal(h.button(), null);
  assert.equal(h.sessionCatalogue.byId.current.draft, 'keep my draft');
});

test('a later navigation cancels a menu reread without creating or opening a session', async (t) => {
  const h = await menuFixture(t);
  const fresh = Promise.withResolvers();
  h.navigation.read = () => fresh.promise;
  await React.act(async () => h.button().click());
  await React.act(async () => {
    h.ctx.layout.beginNavigation();
    fresh.resolve(h.catalog);
    await settle();
  });
  assert.deepEqual(h.sessions, []);
  assert.deepEqual(h.opened, []);
  assert.equal(h.button().disabled, false);
  assert.equal(h.sessionCatalogue.byId.current.draft, 'keep my draft');
});

test('a different preset returned by Core never takes over the previous chat', async (t) => {
  const h = await menuFixture(t);
  const create = h.ctx.remote.session.create;
  h.ctx.remote.session.create = (options) => create({ ...options, agentPreset: 'other' });
  await React.act(async () => h.button().click());
  assert.deepEqual(h.sessions, [{ cwd: '/workspace/A' }]);
  assert.deepEqual(h.opened, []);
  assert.equal(h.sessionCatalogue.byId.current.draft, 'keep my draft');
});
