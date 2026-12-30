import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';

const root = 'business/inventory-apsplan';
const { queries } = JSON.parse(await readFile(root + '/sql.config.json', 'utf8'));
const manage = resolve('../dsh-agent-manage');
const manifest = JSON.parse(await readFile(resolve(manage, 'package.json'), 'utf8'));
const metrics = manifest.exports['./aps-compute/*'].source.replace('*', 'metrics');
const bundled = await build({
  entryPoints: [root + '/source/app/lantern/lantern-data.ts'],
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
  alias: { 'dsh-agent-manage/aps-compute/metrics': resolve(manage, metrics) },
});
const { readLanternFacts } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

async function stock(
  total,
  { scope = 'base', level = 1, sku = '', warehouseCode, warehouseView = false, fault } = {},
) {
  const calls = [];
  const facts = await readLanternFacts({
    module: 'inventory',
    period: { view: 'month', range: { from: '2026-12-01', to: '2026-12-24' } },
    signal: new AbortController().signal,
    inventoryScope: scope,
    product: { level, sku, group: '', classification: '', series: '', category: '汤圆' },
    warehouseView,
    warehouseCode,
    execute: async (_, { queryId, values }) => {
      const returnedColumns = queries[queryId].resultColumns;
      const response = { returnedColumns, rejectedColumns: [], configVersion: 'fixture' };
      if (queryId === 'lantern.stock-dates')
        return { ...response, rows: [{ scope, day: '20261224' }] };
      if (queryId === 'lantern.product-directory') return { ...response, rows: [] };
      const { offset, page_size: size } = values;
      calls.push([queryId, offset]);
      const row = (i) =>
        Object.fromEntries(
          returnedColumns
            .map((k) => [k, null])
            .concat([
              ['base', '华东'],
              ['sku', String(i)],
              ['category', '汤圆'],
              ['inventory', i],
            ]),
        );
      const rows = Array.from({ length: Math.min(size, total - offset) }, (_, i) =>
        row(offset + i),
      );
      if (queryId.endsWith('.atomic')) {
        for (const r of rows) Object.assign(r, { page_scope_total: total, page_row_present: 1 });
        if (!rows.length) rows.push({ ...row(0), page_scope_total: 0, page_row_present: null });
      }
      if (offset && fault) fault(rows, response);
      return { ...response, rows };
    },
  });
  return { result: facts[scope], calls };
}

test('汤圆基地明细同页计数保留空页、整页和末页，首屏不重复取数', async () => {
  for (const n of [0, 199, 200, 201, 401]) {
    const { result, calls } = await stock(n);
    assert.equal(result.status, 'ready', result.reason);
    assert.deepEqual(
      result.rows.map((r) => r.inventory),
      Array.from({ length: n }, (_, i) => i),
    );
    assert.ok(result.rows.every((r) => !('page_scope_total' in r) && !('page_row_present' in r)));
    assert.deepEqual(
      calls,
      Array.from({ length: Math.max(1, Math.ceil(n / 200)) }, (_, i) => [
        'lantern.stock-base.atomic',
        i * 200,
      ]),
    );
  }
});

test('汤圆按仓明细同页计数，单仓、搜索、汇总和分仓按基地展示保留试读', async () => {
  for (const [options, id] of [
    [{ scope: 'branch', warehouseView: true }, 'warehouse-inventory.atomic'],
    [{ scope: 'branch', warehouseView: true, warehouseCode: 'A030' }, 'warehouse-inventory'],
    [{ sku: '10000034' }, 'stock-base'],
    [{ level: 0 }, 'stock-base'],
    [{ scope: 'branch' }, 'stock-branch'],
  ]) {
    const { result, calls } = await stock(1, options);
    assert.equal(result.status, 'ready', result.reason);
    assert.deepEqual(calls, [['lantern.' + id, 0]]);
  }
});

test('汤圆库存遇到总数漂移、业务键重复、版本或字段权限变化时不会展示部分结果', async () => {
  for (const fault of [
    (rows) => {
      rows[0].page_scope_total++;
    },
    (rows) => {
      rows[0].sku = '0';
    },
    (_, res) => {
      res.configVersion = 'changed';
    },
    (_, res) => {
      res.rejectedColumns = ['inventory'];
    },
  ]) {
    const { result } = await stock(201, { fault });
    assert.equal(result.status, 'failed');
    assert.equal(result.rows, undefined);
  }
});
