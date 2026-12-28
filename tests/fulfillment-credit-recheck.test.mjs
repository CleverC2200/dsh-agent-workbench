import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

const source = new URL('../prototypes/inventory-orderfulfillment/sales-window/', import.meta.url);
const html = await readFile(new URL('window.html', source), 'utf8');
const editor = await readFile(new URL('order-editor.js', source), 'utf8');
const script = await readFile(new URL('window.js', source), 'utf8');
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
function mount(overrides = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  dom.window.eval(editor);
  dom.window.OrderShortageEditor.mount(dom.window.document, {
    status: 'pending',
    permissions: { canAct: true },
    editor: { editable: true },
    view: 'credit',
    snapshot: {
      credit: { status: 'insufficient', shortfall: 10 },
      satisfactionRate: 100,
      lines: [],
    },
    ...overrides,
  });
  return dom;
}
test('credit recheck allows one active request and displays the actual failure safely', async () => {
  let calls = 0,
    reject;
  const dom = mount({
    onCreditRecheck: () => {
      calls++;
      return new Promise((_, no) => {
        reject = no;
      });
    },
  });
  try {
    const button = dom.window.document.querySelector('.editor-primary');
    button.click();
    button.click();
    assert.equal(calls, 1);
    assert.equal(dom.window.document.querySelector('.editor-primary').disabled, true);
    reject(Error('信贷查询超时 <img src=x>'));
    await turn();
    assert.match(dom.window.document.getElementById('orderEditor').textContent, /信贷查询超时/);
    assert.equal(dom.window.document.querySelector('.editor-credit-panel img'), null);
    assert.equal(dom.window.document.querySelector('.editor-primary').disabled, false);
  } finally {
    dom.window.close();
  }
});
test('read-only, completed and preview tasks cannot recheck credit', () => {
  for (const overrides of [
    { permissions: { canAct: false } },
    { status: 'resolved' },
    { previewOnly: true },
  ]) {
    const dom = mount({
      onCreditRecheck: () => assert.fail('must not query'),
      ...overrides,
    });
    try {
      const button = dom.window.document.querySelector('.editor-primary');
      if (button) assert.equal(button.disabled, true);
    } finally {
      dom.window.close();
    }
  }
});
test('successful credit returns to order processing while unavailable credit keeps the recheck panel', () => {
  for (const status of ['sufficient', 'unavailable']) {
    const dom = mount({
      view: 'process',
      snapshot: { credit: { status }, satisfactionRate: 100, lines: [] },
    });
    try {
      assert.equal(
        dom.window.document.getElementById('orderEditor').dataset.page,
        status === 'sufficient' ? 'order' : 'credit',
      );
    } finally {
      dom.window.close();
    }
  }
});
for (const [outcome, receipt] of [
  ['processed', { processed: true, status: 'resolved' }],
  ['missing processing confirmation', { status: 'resolved' }],
  ['unresolved task', { processed: true, status: 'pending' }],
]) {
  test(
    'credit recheck posts the current version with CSRF and verifies the receipt: ' + outcome,
    async (t) => {
      const dom = new JSDOM(html, {
        runScripts: 'outside-only',
        url: 'https://local.invalid/gea-boot/ai/order-fulfillment/confirmation/window/task?view=credit',
      });
      const close = dom.window.close.bind(dom.window);
      t.after(close);
      const closed = t.mock.method(dom.window, 'close', () => {});
      let captured;
      const calls = [];
      const data = {
        status: 'pending',
        csrf: 'csrf',
        version: 'v1',
        permissions: { canAct: true },
        snapshot: {},
        editor: {},
      };
      dom.window.OrderShortageEditor = {
        mount: (_, state) => {
          captured = state;
        },
      };
      dom.window.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        return {
          ok: true,
          json: async () =>
            options?.method === 'POST' ? { ready: true, version: 'v2', ...receipt } : data,
        };
      };
      dom.window.eval(script);
      await turn();
      await turn();
      assert.equal(typeof captured.onCreditRecheck, 'function');
      if (outcome === 'processed') {
        await captured.onCreditRecheck();
        assert.equal(captured.status, 'resolved');
        assert.equal(captured.view, 'details');
        assert.equal(captured.version, 'v2');
        assert.equal(captured.permissions.canAct, false);
        assert.equal(captured.editor.editable, false);
        assert.equal(closed.mock.callCount(), 1);
      } else {
        await assert.rejects(captured.onCreditRecheck(), /处理结果尚未确认/);
        assert.equal(captured.view, 'credit');
        assert.equal(captured.status, 'pending');
        assert.equal(closed.mock.callCount(), 0);
      }
      assert.equal(calls.length, 2);
      const post = calls[1];
      assert.equal(post.options.method, 'POST');
      assert.match(post.url, /\/credit-recheck$/);
      assert.equal(post.options.headers['X-CSRF-Token'], 'csrf');
      assert.deepEqual(JSON.parse(post.options.body), { expectedVersion: 'v1' });
    },
  );
}
