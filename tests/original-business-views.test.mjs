import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
const compiled = await build({
  stdin: {
    contents:
      "export * from './business/shared/original-business-views.ts';export * from './business/inventory-fc/source/fc/src/lib/replenishment-columns.ts';",
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const views = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);
const config = async (id) =>
  JSON.parse(await readFile(`business/inventory-${id}/sql.config.json`, 'utf8'));
test('FC replenishment prioritizes requested stock and order columns while retaining all original metrics', async () => {
  const c = await config('fc');
  const leading = ['产品编码', '产品名称', '现存量', '可用量', '占单量', '需求量', '调拨量'];
  const originalLabels = Object.values(views.REPLENISHMENT_COLUMNS).map(
    (label) =>
      ({
        现库存: '现存量',
        可用库存: '可用量',
        备单中量: '需求量',
        调拨中: '调拨量',
        本月调拨未发: '当前调拨备单',
        本月调拨在途: '当前调拨在途',
        安全库存天数: '目标覆盖天数',
        展望周转天数: '展望周转天数（含在途）',
        安全库存差异量: '库存差额',
        计划来源: '取数来源',
      })[label] ?? label,
  );
  assert.deepEqual(
    views
      .originalFcView(c, 'replenishment')
      .columns.map((c) => c.label)
      .filter((label) => !['上月实际出库量', '本月日均出库量', '分仓', '分仓编码'].includes(label)),
    [...leading, ...originalLabels.filter((label) => !leading.includes(label))],
  );
  const labels = views.originalFcView(c, 'replenishment').columns.map((column) => column.label);
  assert.deepEqual(labels.slice(-2), ['上月实际出库量', '本月日均出库量']);
});
test('QLL organization labels base age and turnover, with pieces for company stock and boxes for dealer stock', async () => {
  const c = await config('qll');
  assert.equal(views.originalQllView(c, 'category').columns[0].valueField, 'category');
  assert.equal(views.originalQllView(c, 'structure').columns[0].valueField, 'base');
  const original = await readFile(
    'business/inventory-qll/source/inventory-light-plugins/src/pages/qll/components/reference-structure.tsx',
    'utf8',
  );
  const labels = [...original.matchAll(/title: '([^']+)'/g)]
    .map((m) => m[1])
    .filter((v) => !v.startsWith('渠道日快照库存') && v !== '分仓库存（件）')
    .map(
      (label) =>
        ({ '大日期库存（件）': '基地大日期库存（件）', '目标周转（天）': '基地目标周转（天）' })[
          label
        ] ?? label,
    );
  assert.deepEqual(
    views.originalQllView(c, 'structure').columns.map((c) => c.label),
    ['组织 / 品类 / SKU', ...labels],
  );
  for (const channel of [false, true]) {
    for (const [layer, own, other] of [
      ['base', 'base_inventory', 'branch_inventory'],
      ['branch', 'branch_inventory', 'base_inventory'],
    ]) {
      const { columns } = views.originalQllLayerView(c, layer, channel);
      assert.ok(columns.some((column) => column.field === own && column.valueField));
      assert.ok(!columns.some((column) => column.field === other));
    }
  }
  assert.equal(
    views
      .originalQllLayerView(c, 'customer', true)
      .columns.some((c) => c.label === '渠道日快照库存（箱）'),
    true,
  );
});
test('presentation selection never changes SQL, parameters, permissions or source columns', async () => {
  for (const id of ['fc', 'qll', 'dealer']) {
    const c = await config(id),
      before = structuredClone(c);
    const list =
      id === 'fc'
        ? ['replenishment', 'orders', 'structure', 'plan', 'base']
        : id === 'qll'
          ? ['category', 'structure', 'aging', 'shortage']
          : [
              'customer-stock',
              'category-stock',
              'sku-stock',
              'shortage-stock',
              'expiry',
              'catalog',
              'policies',
            ];
    for (const tab of list) {
      const p =
        id === 'fc'
          ? views.originalFcView(c, tab)
          : id === 'qll'
            ? views.originalQllView(c, tab)
            : views.originalDealerView(c, tab);
      assert.equal(
        new Set(p.columns.map((c) => c.field)).size,
        p.columns.length,
        `${id}/${tab}: duplicate display column`,
      );
      assert.ok(
        p.columns.every((c) => c.label && c.label !== '-'),
        `${id}/${tab}: original label missing`,
      );
    }
    assert.deepEqual(c, before);
  }
});

test('branch tables and CSV retain warehouse names while warehouse codes remain query identity', async () => {
  const c = await config('fc');
  for (const tab of ['replenishment', 'structure', 'plan']) {
    const column = views.originalFcView(c, tab).columns.find((c) => c.field === 'warehouse_name');
    assert.ok(column, tab + ': warehouse identity missing');
    assert.equal(column.label, '分仓');
    const codeField = tab === 'structure' ? 'warehouseid' : 'warehouse_code';
    assert.equal(
      views.originalFcView(c, tab).columns.some((column) => column.field === codeField),
      false,
    );
    const source = c.sourceViews.views.find(
      (view) => view.id === (tab === 'structure' ? 'inventory' : tab),
    );
    assert.ok(
      c.queries[source.queryId].resultColumns.includes(codeField),
      tab + ': query lost warehouse identity',
    );
  }
});
