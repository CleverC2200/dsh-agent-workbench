import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capturedSnapshot,
  historicalSnapshot,
  readSnapshot,
  snapshotRequest,
} from '../src/page-interaction/snapshot.ts';
import { createPageBridge } from '../src/page-bridge/host.ts';
import { CAPTURE_REQUEST } from '../src/page-interaction/page-bridge/protocol.ts';

function reader(data, store) {
  const messages = [];
  const access = {
    exec: {
      signal: new AbortController().signal,
      callId: 'fixture',
      agent: { session: { header: { id: 'session-1' }, deriveMessages: () => messages } },
    },
    check: () => {},
    store: () => store,
  };
  const read = async (options = {}) => {
    const response = await readSnapshot(data, snapshotRequest(options), access);
    assert.ok(response.length <= 6000);
    messages.push({ role: 'tool', content: [{ type: 'text', text: response }] });
    return JSON.parse(response);
  };
  return { read, messages, access };
}
const current = (tables = [], text = '标题') =>
  capturedSnapshot(
    JSON.stringify({ capturedAt: new Date().toISOString(), tables, pagination: [], text }),
    '页面',
    'owner',
  );
const table = {
  label: 'A',
  columns: ['商品', '库存'],
  rows: [
    ['带有换行\n和引号"', '0'],
    ['002', ''],
  ],
};

test('repeated reads are compact only while the same summary is visible', async () => {
  for (const data of [
    current([table]),
    historicalSnapshot(
      { page: '页', text: '短文', capturedAt: 'then', targets: [] },
      'R111111111111',
    ),
  ]) {
    const { read, messages } = reader(data);
    const first = await read();
    const same = await read();
    assert.equal(same.unchanged, true);
    assert.equal((await read(JSON.parse(same.reload.args.parameters))).revision, first.revision);
    messages.length = 0;
    assert.equal((await read()).unchanged, undefined);
  }
});

test('one oversized cell offers narrower columns and never produces half a row', async () => {
  const { read } = reader(current([table, { ...table, rows: [['长'.repeat(9000), '0']] }]));
  const directory = await read({ mode: 'rows' });
  assert.deepEqual(
    directory.tables.map((item) => item.rowCount),
    [2, 1],
  );
  assert.equal(directory.rows, undefined);
  assert.equal(directory.readRows, undefined);
  assert.deepEqual(
    (await read(JSON.parse(directory.tables[0].readRows.args.parameters))).rows,
    table.rows,
  );
  const wide = await read({ mode: 'rows', table: 2 });
  assert.equal(wide.error, 'PAGE_ROW_TOO_WIDE');
  assert.equal(JSON.parse(wide.fileRead.args.parameters).table, 2);
  assert.deepEqual((await read({ mode: 'rows', table: 2, columns: [2] })).rows, [['0']]);
  assert.equal((await read({ mode: 'file' })).error, 'SPILL_UNAVAILABLE');
  await assert.rejects(read({ mode: 'rows', table: 3 }), /PAGE_TABLE_NOT_FOUND/);
  await assert.rejects(read({ mode: 'rows', table: 1, columns: [3] }), /PAGE_COLUMN_NOT_FOUND/);
});

test('text continuation preserves Unicode and legacy truncated input cannot become a complete file', async () => {
  const raw = '库存😀\n"\\'.repeat(2400);
  const { read } = reader(current([], raw));
  let next = { mode: 'text' },
    text = '';
  while (next) {
    const page = await read(next);
    assert.ok(page.text.isWellFormed());
    text += page.text;
    next = page.nextRead && JSON.parse(page.nextRead.args.parameters);
  }
  assert.equal(text, raw);
  const old = reader(
    historicalSnapshot(
      { page: '旧', text: raw.slice(0, 6000), truncated: true, capturedAt: 'old', targets: [] },
      'R000000000000',
    ),
  );
  assert.equal((await old.read()).fileRead, undefined);
  await assert.rejects(old.read({ mode: 'file' }), /PAGE_REFERENCE_TRUNCATED/);
});

test('a cancelled or retried capture does not revive a result or enlarge normal receipts', () => {
  const bridge = createPageBridge();
  const send = (toolCallId) =>
    bridge.pull('s', [{ id: 'r', role: 'tool', toolCallId, content: 'a'.repeat(9000) }]);
  const id = bridge.enqueue('s', { toolCallName: CAPTURE_REQUEST, args: {} });
  send(id);
  assert.ok(bridge.take('s', id));
  send(id);
  assert.equal(bridge.take('s', id), undefined);
  const cancelled = bridge.enqueue('s', { toolCallName: CAPTURE_REQUEST, args: {} });
  bridge.cancel('s', cancelled);
  send(cancelled);
  assert.equal(bridge.take('s', cancelled), undefined);
  const action = bridge.enqueue('s', { toolCallName: 'apply', args: {} });
  assert.throws(() => send(action), /INVALID_PAGE_BRIDGE_MESSAGE/);
});

test('revocation before a DSH write resolves withholds the file receipt', async () => {
  const pending = Promise.withResolvers();
  const { read, access } = reader(current([table]), { saveText: () => pending.promise });
  const result = read({ mode: 'file' });
  access.check = () => {
    throw Error('PAGE_CAPTURE_DENIED');
  };
  pending.resolve({ locator: 'inaccessible' });
  await assert.rejects(result, /PAGE_CAPTURE_DENIED/);
});

test('rereading a selected row preserves the original receipt even when it remains visible', async () => {
  const row = historicalSnapshot(
    { kind: 'row', page: '分仓库存', text: '实际补货量：11', targets: [], capturedAt: 'then' },
    'R111111111111',
  );
  const { read } = reader(row);
  const first = await read();
  assert.equal(first.text, '实际补货量：11');
  assert.deepEqual(await read(), first);
});
