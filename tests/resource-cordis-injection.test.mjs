import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as cordis from '../../../official-latest-standard/vendor/cordis/lib/index.js';
import * as store from '../../../official-latest-standard/packages/client/store/lib/index.js';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
const { Context } = cordis;

const modules = new Map([
  ['@deepseek-ai/cordis', cordis],
  ['@deepseek-ai/dsh-client-store', store],
]);
const loader = {
  load: ({ id, factory }) =>
    modules.set(
      id,
      factory((name) => {
        const found = modules.get(name.replace(/\/client$/, ''));
        if (!found) throw Error(`Missing official client fixture dependency: ${name}`);
        return found;
      }),
    ),
};
for (const packageName of ['gateway', 'workspace-controller']) {
  runInNewContext(
    await readFile(
      new URL(
        `../../../official-latest-standard/packages/api/${packageName}/lib/${packageName === 'gateway' ? 'client.browser.js' : 'client.js'}`,
        import.meta.url,
      ),
      'utf8',
    ),
    {
      window: { __ModuleLoader__: loader },
      AbortController,
      AbortSignal,
      console,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      URL,
      TextEncoder,
      TextDecoder,
    },
  );
}
const { ClientWorkspaceModel, WorkspaceController } = modules.get(
  '@deepseek-ai/dsh-api-workspace-controller',
);
const { outputFiles } = await build({
  entryPoints: ['src/resource-selection.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { mountNativeResourceSelection, selectResource } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);

test('actual Cordis client injection admits every native resource service and releases the adapter with its fiber', async () => {
  const ctx = new Context();
  const operations = [];
  let native;
  let workspaces;
  let released = false;
  let catalog = {};
  const sessionScope = new Context();
  sessionScope.on('slash/input-insert-text', (request) => {
    operations.push(['draft', request.text]);
    return true;
  });
  const session = {
    create: async (options) => {
      assert.equal(workspaces.list.getSnapshot().items[0].workspaceId, options.workspaceId);
      operations.push(['create', options]);
      return { ok: true, value: { sessionId: 'new-session', agentPreset: options.agentPreset } };
    },
  };
  const provider = await ctx.plugin({
    name: 'native-client-dependencies',
    apply: (ctx) => {
      ctx.provide('remote', { session });
      ctx.provide('remote.session', session);
      const model = new ClientWorkspaceModel({
        create: async ({ path }) => {
          operations.push(['workspace', path]);
          return {
            ok: true,
            value: {
              workspace: {
                workspaceId: 'workspace-owned',
                path,
                title: 'Owned',
                sessionIds: [],
                createdAt: '2026-10-04T00:00:00Z',
                updatedAt: '2026-10-04T00:00:00Z',
              },
            },
          };
        },
      });
      model.replaceBaseline({
        items: [],
        environments: [],
        archivedSessionIds: [],
        pinnedSessionIds: [],
      });
      workspaces = new WorkspaceController(ctx, model);
      ctx.provide('sessions', {
        list: { getSnapshot: () => ({ byId: catalog }) },
        refresh: async () => {
          operations.push(['refresh']);
          catalog = { 'new-session': { cwd: '/isolated/workspace' } };
        },
        retain: (id) => ({
          sessionId: id,
          binding: {
            ctx: sessionScope,
            session: { projections: { faceOf: () => ({ getSnapshot: () => 'original' }) } },
          },
          ready: Promise.resolve({ ctx: sessionScope }),
          release: () => {
            released = true;
          },
        }),
      });
      ctx.provide('conversation', {
        input: { for: () => ({ state: { getSnapshot: () => ({ draft: '', draftRev: 0 }) } }) },
      });
      ctx.provide('uiWorkspace', {
        pickDirectory: async () => '/picked/official-workspace',
        openSession: (id) => {
          assert.equal(
            released,
            false,
            'the actual borrowed scope survives until native main navigation',
          );
          operations.push(['open', id]);
        },
      });
    },
  });
  const fiber = mountNativeResourceSelection(ctx, (value) => {
    native = value;
  });
  await fiber;
  assert.ok(native);
  native.fetch = async (path) =>
    Response.json(
      path.endsWith('/config')
        ? { cwd: '/isolated/workspace' }
        : { preset: 'original', skill: 'existing' },
    );
  assert.equal(await native.pickDirectory(), '/picked/official-workspace');
  await selectResource(native, 'skill:existing', new AbortController().signal, undefined, () => {
    assert.equal(
      released,
      false,
      'association is published while the original draft scope is retained',
    );
  });
  assert.equal(
    released,
    true,
    'the selection reference releases after the native main owner is established',
  );
  assert.deepEqual(operations, [
    ['workspace', '/isolated/workspace'],
    ['create', { workspaceId: 'workspace-owned', agentPreset: 'original' }],
    ['refresh'],
    ['draft', '/existing '],
    ['open', 'new-session'],
  ]);
  await fiber.dispose();
  assert.equal(native, undefined);
  await provider.dispose();
  await sessionScope.fiber.dispose();
  await ctx.fiber.dispose();
});
