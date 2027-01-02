import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({
  entryPoints: ['src/workbench.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const { WorkbenchController } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);
const page = 'plan-category-production';
const subject = 'fixture/tenant/employee';
const scope = (id, account = subject) => JSON.stringify([account, id]);
const sessions = new Map([
  ['a', 'workspace-A'],
  ['a2', 'workspace-A'],
  ['b', 'workspace-B'],
]);
const draft = (id, qty) => ({
  id,
  name: id,
  month: '2026-12',
  pull: 'monthly',
  inputs: {},
  adjustments: {
    categoryDemand: [
      {
        month: '2026-12',
        category: 'A',
        quantity: qty,
        systemValue: 100,
        reason: 'fixture',
        at: '2026-12-10T00:00:00.000Z',
      },
    ],
    shares: [],
    history: [],
  },
});
const state = (id, qty = 101) => ({
  version: 1,
  localDrafts: { format: 1, selected: id, drafts: [draft('local-1', qty), draft('local-2', 217)] },
});
function fixture() {
  const memory = {
    getSnapshot() {
      return this.saved;
    },
    set(s) {
      this.saved = structuredClone(s);
    },
  };
  const open = () => {
    const w = new WorkbenchController(
      { panel() {}, document() {}, workspaceForSession: (id) => sessions.get(id) },
      memory,
    );
    w.registerFrame({ id: page, kind: 'html', src: '/mps' });
    return w;
  };
  return { open, memory };
}
test('same subject across workspaces and cold restart', () => {
  const { open } = fixture(),
    w = open();
  w.saveHtmlViewState(page, scope('a'), state('local-1'));
  w.saveHtmlViewState(page, scope('b'), state('local-2'));
  const cold = open();
  for (const id of ['a', 'a2', 'b'])
    assert.equal(
      cold.readHtmlViewState(page, scope(id)).localDrafts.selected,
      id === 'b' ? 'local-2' : 'local-1',
    );
  assert.equal(cold.readHtmlViewState(page, scope('a', 'fixture/tenant/other')), undefined);
  cold.saveHtmlViewState(page, scope('b'), state('local-1', 149));
  assert.equal(
    open().readHtmlViewState(page, scope('a')).localDrafts.drafts[0].adjustments.categoryDemand[0]
      .quantity,
    149,
  );
});

import { reconcileMpsDrafts } from '../src/mps-local-draft.ts';
test('an unseen workspace has no adopted draft and can still pick a shared copy', () => {
  const { open } = fixture(),
    w = open();
  w.saveHtmlViewState(page, scope('a'), state('local-1'));
  const blank = w.readHtmlViewState(page, scope('b'));
  assert.equal(blank.workspaceDraft, null);
  assert.equal(blank.localDrafts.drafts.length, 2);
  w.saveHtmlViewState(page, scope('b'), blank, true);
  w.saveHtmlViewState(page, scope('b'), blank);
  assert.equal(open().readHtmlViewState(page, scope('b')).workspaceDraft, null);
  w.saveHtmlViewState(page, scope('b'), state('local-2'));
  assert.equal(open().readHtmlViewState(page, scope('b')).workspaceDraft, 'local-2');
});
test('unresolved session never adopts or replaces an account draft', () => {
  const { open } = fixture(),
    w = open();
  w.saveHtmlViewState(page, scope('a'), state('local-1'));
  assert.equal(w.readHtmlViewState(page, scope('unknown')), undefined);
  assert.throws(
    () => w.saveHtmlViewState(page, scope('unknown'), state('local-2')),
    /MPS_WORKSPACE_UNAVAILABLE/,
  );
  for (const subject of ['fixture/another/employee', 'other/tenant/employee'])
    assert.equal(open().readHtmlViewState(page, scope('a', subject)), undefined);
});
test('late edit keeps both versions and a different unchanged row never reverts', () => {
  const a = state('local-1').localDrafts,
    b = state('local-1', 300).localDrafts,
    c = state('local-1', 400).localDrafts;
  b.drafts[1].name = 'revised';
  const final = reconcileMpsDrafts(a, b, c);
  assert.equal(final.drafts[1].name, 'revised');
  assert.equal(final.selected, 'local-3');
  assert.deepEqual(
    final.drafts.map((d) => d.adjustments.categoryDemand[0].quantity),
    [300, 217, 400],
  );
  assert.equal(reconcileMpsDrafts(a, b, b).drafts.length, 2);
});
test('a late delete never removes another edit', () => {
  const a = state('local-1').localDrafts,
    b = state('local-2', 333).localDrafts,
    c = state('local-2').localDrafts;
  c.drafts.shift();
  assert.equal(reconcileMpsDrafts(a, b, c).drafts.length, 2);
  assert.equal(reconcileMpsDrafts(a, a, c).drafts.length, 1);
});
