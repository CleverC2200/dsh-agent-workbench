import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

function load(entry) {
  const output = buildSync({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  }).outputFiles[0].text;
  const module = { exports: {} };
  new Function('module', 'exports', output)(module, module.exports);
  return module.exports;
}

const { workbenchSql } = load(
  '../business/inventory-aqkc/source/aqkc/web/src/lib/workbench-sql.ts',
);
const { dailyReportSql } = load(
  '../business/inventory-aqkc/source/aqkc/web/src/lib/daily-report-sql.ts',
);

test('all base-stock queries exclude warehouses classified as branches', () => {
  for (const query of [
    workbenchSql.supportByBase(60),
    workbenchSql.ageStructure(60),
    workbenchSql.currentOrders,
    workbenchSql.currentOrderSkus,
    dailyReportSql.age,
  ]) {
    assert.match(query.sql, /branch_warehouses AS/i, query.name);
    assert.match(query.sql, /warehouse_classify\s*=\s*'20'/i, query.name);
    assert.match(query.sql, /branch\.warehouseid IS NULL/i, query.name);
  }
});

test('header over-age inventory and age tab use strictly more than 60 days', () => {
  assert.match(workbenchSql.supportByBase(60).sql, /productage > 60 THEN qty/i);
  assert.match(workbenchSql.ageStructure(60).sql, /age\.productage > 60 THEN age\.qty/i);
});

test('daily report survives unavailable aging only with a complete visible inventory snapshot', () => {
  const { buildDailyReport } = load(
    '../business/inventory-aqkc/source/aqkc/web/src/lib/daily-report.ts',
  );
  const stock = {
    base: '华东',
    material: 'A',
    inventory: 125,
    stockSourceRows: 1,
    name: 'A',
    category: '汤圆',
    target: 90,
    demand: 8,
    shipment30: 60,
    snapshot: '2026-12-01',
  };
  const planOnly = { ...stock, material: 'B', inventory: null, stockSourceRows: 0 };
  const input = {
    stock: [],
    age: [],
    pending: [],
    fulfillment: [],
    pendingSnapshot: '',
    failedSources: ['age'],
    targetMonth: '2026年12月',
    targetVersion: '滚动',
    targetRule: '',
    generatedAt: '2026-12-02T04:00:00Z',
    selectedBases: ['华东'],
  };
  const report = buildDailyReport({
    ...input,
    stock: [stock, planOnly, { ...stock, base: '华南', inventory: 900 }],
  });
  assert.equal(report.empty, false);
  assert.equal(report.metrics.find((metric) => metric.label === '当前库存').value, 125);
  assert.equal(report.ageInventory, null);
  assert.equal(
    report.sources.find((source) => source.label === '库存货龄').status,
    '读取失败，数据不足',
  );
  assert.equal(buildDailyReport({ ...input, stock: [planOnly] }).empty, true);
  assert.equal(
    buildDailyReport({ ...input, stock: [stock, { ...planOnly, stockSourceRows: 1 }] }).empty,
    true,
  );
  assert.equal(buildDailyReport({ ...input, stock: [{ ...stock, inventory: 0 }] }).empty, false);
});
