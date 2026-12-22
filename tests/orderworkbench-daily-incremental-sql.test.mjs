import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { salesProductsSql } from '../business/inventory-orderworkbench/sales-products.mjs';

const sql = await readFile(
  new URL(
    '../business/inventory-orderworkbench/data-provider/daily-incremental.sql',
    import.meta.url,
  ),
  'utf8',
);

test('all cancellation branches require OMS departure and enforce both cutoffs', () => {
  assert.equal(sql.match(/q\.latestsendcardate IS NOT NULL/g).length, 8);
  assert.equal(sql.match(/q\.cancelled>=q\.locked/g).length, 8);
  assert.equal(sql.match(/cancelled>=locked/g).length, 8);
  assert.match(sql, /CASE WHEN s\.cancelled IS NOT NULL THEN s\.cancelled/);
  assert.match(sql, /cancelled>created \+ INTERVAL '12' HOUR/);
});

test('daily SQL is standalone and reads its existing checkpoint rather than embedding takeover state', () => {
  assert.ok(Buffer.byteLength(sql) < 1000000);
  assert.doesNotMatch(sql, /\$\{|:(?:gea_p\d+|as_of|inventory_end|order_end|relation_end)\b/);
  assert.match(sql, /FROM partitions\(/);
  assert.match(sql, /checkpointFormat.*sql-family-v1/);
  assert.equal(
    /SELECT '(?:cancellation|amendment|fulfillment|inventory)' family,'[^']+' source,'[^']+' (?:role|`role`),\d+ b,'/.test(
      sql,
    ),
    false,
    'No embedded takeover progress rows',
  );
});

test('daily SQL only mutates the result and its own working tables, and publishes deletion markers atomically', () => {
  for (const statement of sql.matchAll(
    /\b(?:INSERT\s+INTO|UPDATE|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|TRUNCATE\s+TABLE)\s+([\w.]+)/gi,
  ))
    assert.match(statement[1], /^ai_db\.(?:order_kpi_result_v1|order_kpi_ds_\w+)$/);
  assert.doesNotMatch(
    sql,
    /(?:TRUNCATE\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?)\s+ai_db\.order_kpi_result_v1\b/i,
  );
  assert.match(sql, /INSERT INTO ai_db\.order_kpi_result_v1[^;]*__DORIS_DELETE_SIGN__/);
  assert.match(sql, /80_publish_guard/);
  assert.match(sql, /82_visible_guard/);
});

test('daily sales dimensions follow the workbench mapping even when only product data changes', () => {
  const dictionary = salesProductsSql.split('  FROM agents_dim_material_prod_sales_info_d')[0];
  const mappings = sql.split(dictionary).length - 1;
  assert.ok(mappings > 0);
  assert.equal(mappings, sql.match(/FROM agents_dim_material_prod_sales_info_d\s+WHERE/g).length);
  assert.doesNotMatch(sql, /material_group|MAX\(pinxiang\)|h\.product_item|MAX\(product_item\)/);
  for (const phase of ['before', 'after'])
    assert.ok(sql.includes(`SELECT '${phase}','agents_dim_material_prod_sales_info_d'`));
  const dirty = sql.split('WITH changed_products AS (')[1].split(';')[0];
  for (const family of [
    'inventory',
    'dictionaries',
    'relations',
    'fulfillment',
    'cancellation',
    'amendment',
    'ontime',
  ])
    assert.ok(
      dirty
        .split('UNION ALL')
        .some(
          (part) => part.includes(`'${family}' family`) && part.includes('FROM changed_products'),
        ),
      family,
    );
});

test('锁单规则变更会刷新日表和小时表的历史作废分桶，前后版本校验一致', () => {
  for (const phase of ['before', 'after'])
    for (const source of ['agents_scm_execute_detail_d', 'agents_scm_execute_detail_hourly_d'])
      assert.ok(sql.includes(`SELECT '${phase}','${source}',CONCAT('v04-departure-7d/',`));
  assert.equal(sql.match(/JSON_ARRAY\('v04-departure-7d',/g).length, 2);
});
