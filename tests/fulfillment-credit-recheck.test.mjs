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
async function creditWindow(t, receipt) {
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    url: 'https://local.invalid/gea-boot/ai/order-fulfillment/confirmation/window/task?view=credit',
  });
  const close = dom.window.close.bind(dom.window);
  t.after(close);
  const closes = t.mock.method(dom.window, 'close', () => {});
  const requests = [];
  let state;
  dom.window.OrderShortageEditor = {
    mount: (_, next) => {
      state = next;
    },
  };
  dom.window.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return {
      ok: true,
      json: async () =>
        options?.method === 'POST'
          ? receipt
          : {
              status: 'pending',
              csrf: 'csrf',
              version: 'v1',
              permissions: { canAct: true },
              snapshot: { credit: { status: 'insufficient' } },
              editor: { editable: true },
            },
    };
  };
  dom.window.eval(script);
  await turn();
  return { state: () => state, requests, closes, location: dom.window.location };
}

test('verified and processed credit opens read-only details and closes without resubmitting', async (t) => {
  const { state, requests, closes, location } = await creditWindow(t, {
    ready: true,
    processed: true,
    status: 'resolved',
    version: 'v2',
    credit: { status: 'sufficient' },
  });
  const recheck = state().onCreditRecheck;
  await recheck();
  await recheck();
  assert.equal(requests.length, 2);
  const post = requests[1];
  assert.match(post.url, /\/credit-recheck$/);
  assert.equal(post.options.method, 'POST');
  assert.equal(post.options.headers['X-CSRF-Token'], 'csrf');
  assert.deepEqual(JSON.parse(post.options.body), { expectedVersion: 'v1' });
  assert.equal(state().version, 'v2');
  assert.equal(state().status, 'resolved');
  assert.equal(state().permissions.canAct, false);
  assert.equal(state().editor.editable, false);
  assert.equal(state().view, 'details');
  assert.equal(location.search, '?view=details');
  assert.equal(closes.mock.callCount(), 1);
});

for (const receipt of [
  {},
  { status: 'resolved' },
  { processed: true, status: 'pending' },
  { processed: false, status: 'resolved' },
]) {
  test(
    'ready credit without confirmed processing stays open: ' + JSON.stringify(receipt),
    async (t) => {
      const { state, requests, closes, location } = await creditWindow(t, {
        ready: true,
        version: 'v2',
        ...receipt,
      });
      await assert.rejects(state().onCreditRecheck(), /处理结果尚未确认/);
      assert.equal(requests.length, 2);
      assert.equal(closes.mock.callCount(), 0);
      assert.equal(state().view, 'credit');
      assert.equal(state().status, 'pending');
      assert.equal(location.search, '?view=credit');
    },
  );
}
