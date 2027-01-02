import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const { outputFiles } = await build({
  stdin: {
    contents:
      "export { WorkbenchController } from './src/workbench.ts';export { createPageSessionRestorer, createPageSessionNavigation } from './src/page-session-coordination.ts';",
    resolveDir: process.cwd(),
  },
  write: false,
  platform: 'node',
  format: 'cjs',
  bundle: true,
  external: ['react'],
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  compiled,
  compiled.exports,
  createRequire(import.meta.url),
);
const { WorkbenchController, createPageSessionRestorer, createPageSessionNavigation } =
  compiled.exports;
const page = { id: 'orders', kind: 'native', resourceId: 'orders', label: 'Orders' };
const first = 'session-00000000-0000-4000-8000-000000000001';
const second = 'session-00000000-0000-4000-8000-000000000002';
const third = 'session-00000000-0000-4000-8000-000000000003';
const cwd = '/same';
const hint = (sessionId, preset = 'orders') => ({
  sessionId,
  preset,
  cwd,
  ownerScope: 'login-1',
  subject: 'a',
});
const account = {
  state: 'confirmed',
  subject: 'a',
  scope: 'login-1',
  status: { authenticated: true },
  pagesReady: true,
};
function fixture(t) {
  const opened = [];
  let who = account,
    released = 0,
    saved;
  const gate = Promise.withResolvers();
  const workspace = new Map([
    [first, 'one'],
    [second, 'one'],
    [third, 'two'],
  ]);
  const memory = {
    getSnapshot: () => saved,
    set: (next) => {
      saved = structuredClone(next);
    },
  };
  const controller = () => {
    const owner = new WorkbenchController(
      {
        panel() {},
        workspaceForSession: (id) => workspace.get(id),
        document: (id) => opened.push(id),
      },
      memory,
    );
    owner.registerFrame(page);
    t.after(() => owner.dispose());
    return owner;
  };
  const wb = controller();
  const entries = new Map([
    [first, hint(first)],
    [second, hint(second, 'other')],
    [third, hint(third)],
  ]);
  const catalogue = { phase: 'ready', ids: [...entries.keys()], byId: Object.fromEntries(entries) };
  const ctx = {
    sessions: {
      list: { getSnapshot: () => catalogue },
      retain(id) {
        return {
          sessionId: id,
          ready: gate.promise,
          release() {
            released++;
          },
          binding: {
            session: {
              projections: {
                faceOf: () => ({ getSnapshot: () => entries.get(id).preset }),
              },
            },
          },
        };
      },
    },
  };
  const wire = (workbench) => {
    const identity = () => who;
    const restore = createPageSessionRestorer({ ctx, workbench, identity });
    const nav = createPageSessionNavigation({ workbench, identity, restore });
    return { restore, nav };
  };
  const identity = (next) => {
    who = next;
  };
  return {
    controller,
    wb,
    wire,
    opened,
    workspace,
    gate,
    catalogue,
    identity,
    entries,
    released: () => released,
    ...wire(wb),
  };
}
for (const [name, change] of [
  ['account', { subject: 'b', scope: 'login-2' }],
  ['same user signed in again', { scope: 'login-3' }],
  ['uncertain identity', { state: 'unknown' }],
  ['account error', { error: 'expired' }],
  ['no grants', { pagesReady: false }],
  ['logout', { status: { authenticated: false } }],
])
  test('pending restore cannot attach after ' + name, async (t) => {
    const f = fixture(t);
    f.wb.associateSession(page.id, hint(second, 'other'));
    const pending = f.restore(page.id, first, new AbortController().signal, hint(first));
    f.identity({ ...account, ...change });
    f.gate.resolve();
    await assert.rejects(pending, /IDENTITY|ACCOUNT/);
    assert.equal(f.wb.sessionForPage(page.id).sessionId, second);
    assert.equal(f.released(), 1);
    assert.deepEqual(f.opened, []);
  });
test('no navigation until actual preset is confirmed', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.associateSession(page.id, hint(second, 'other'));
  await f.wb.open(page.id);
  f.opened.length = 0;
  f.wb.showHistory(page.id);
  const pending = f.nav.chooseHistory(page.id, first, hint(first));
  assert.deepEqual(f.opened, []);
  f.gate.resolve();
  await pending;
  assert.deepEqual(f.opened, [first]);
  assert.equal(f.released(), 1);
});
test('a moved saved session in the very same directory is rejected', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  await f.wb.open(page.id);
  const owner = f.controller();
  f.workspace.set(first, 'two');
  f.gate.resolve();
  await assert.rejects(
    f.wire(owner).restore(page.id, first, new AbortController().signal, owner.recoveryTarget()),
    /WORKSPACE/,
  );
});
test('scope change drops a consumed history intent', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.showHistory(page.id);
  f.wb.selectHistorySession(page.id, first, hint(first));
  const intent = f.wb.takeHistoryTarget(first);
  f.wb.reconcileBusinessIdentity({ ...account, subject: 'b', scope: 'login-2' });
  assert.equal(intent.signal.aborted, true);
});
test('same preset across workspaces is not reused for a different owner', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.associateSession(page.id, hint(third));
  assert.equal(f.wb.selectionFor(page.id, 'orders', account.scope, cwd, 'one')?.sessionId, first);
  assert.equal(f.wb.selectionFor(page.id, 'orders', account.scope, cwd, 'two')?.sessionId, third);
});

test('account changes before layout effects cannot reopen the old account via menu', async (t) => {
  const f = fixture(t);
  let active = account;
  f.wb.observeAccount(() => active);
  f.wb.associateSession(page.id, hint(first));
  active = { ...account, state: 'unknown' };
  assert.equal(await f.wb.open(page.id), false);
  assert.deepEqual(f.opened, []);
  active = { ...account, subject: 'b', scope: 'login-b' };
  await f.wb.open(page.id);
  assert.deepEqual(f.opened, [undefined]);
  assert.equal(f.wb.sessionForPage(page.id), undefined);
  assert.equal(f.wb.historyHint(page.id, first, active), undefined);
});
test('overlapping choices do not let the slow choice reopen the page', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.associateSession(page.id, hint(second, 'other'));
  f.wb.showHistory(page.id);
  const slow = f.nav.chooseHistory(page.id, first, hint(first));
  f.wb.showHistory(page.id);
  const latest = f.nav.chooseHistory(page.id, second, hint(second, 'other'));
  f.gate.resolve();
  await assert.rejects(slow, { name: 'AbortError' });
  await latest;
  assert.deepEqual(f.opened, [second]);
  assert.equal(f.released(), 2);
});
test('rechecking workspace while waiting prevents a same-path move', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.associateSession(page.id, hint(second, 'other'));
  f.wb.showHistory(page.id);
  const task = f.nav.chooseHistory(page.id, first, hint(first));
  f.workspace.set(first, 'two');
  f.gate.resolve();
  await assert.rejects(task, /WORKSPACE/);
  assert.deepEqual(f.opened, []);
  assert.equal(f.wb.sessionForPage(page.id).sessionId, second);
});
test('a session without an association is not acquired just because cwd and preset match', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.showHistory(page.id);
  await assert.rejects(f.nav.chooseHistory(page.id, second, hint(second, 'other')), /UNVERIFIED/);
  assert.deepEqual(f.opened, []);
});
test('eight reconstructions with scope rotation and two presets preserve IDs without creation', async (t) => {
  const f = fixture(t);
  f.wb.associateSession(page.id, hint(first));
  f.wb.associateSession(page.id, hint(second, 'other'));
  await f.wb.open(page.id);
  f.gate.resolve();
  for (let round = 0; round < 8; round++) {
    const wb = f.controller(),
      { nav } = f.wire(wb);
    const refreshed = { ...account, scope: 'cycle-' + round };
    f.identity(refreshed);
    const before = wb.recoveryTarget();
    const errors = [];
    const stop = nav.recover(before, f.catalogue, (x) => {
      if (x) errors.push(x);
    });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(errors, []);
    assert.equal(wb.sessionForPage(page.id).ownerScope, refreshed.scope);
    assert.equal(f.opened.at(-1), before.sessionId);
    const next = before.sessionId === first ? second : first;
    wb.showHistory(page.id);
    await nav.chooseHistory(page.id, next, f.entries.get(next));
    assert.equal(f.opened.at(-1), next);
    stop();
  }
  assert.equal(f.released(), 16);
  assert.equal(f.opened.length, 17);
});
