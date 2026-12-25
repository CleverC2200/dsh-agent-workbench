import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from './helpers/prepared-assets.mjs';
import { DatabaseSync } from 'node:sqlite';
import { build } from '../business/inventory-apsplan/source/tests/data/public-build.mjs';
const output = await build({
  entryPoints: ['app/data/metrics.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { deriveMetrics } = await import(
  'data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64')
);

const config = JSON.parse(await readFile('lib/static/mps/sql.config.json', 'utf8'));
const aps = JSON.parse(await readFile('business/inventory-apsplan/sql.config.json', 'utf8'));

test('installed MPS uses the canonical bounded company budget query without APS identity', () => {
  assert.equal(config.agentId, 'inventory-mps');
  assert.equal(config.budgetMissingValuePolicy, aps.missingValuePolicy);
  assert.deepEqual(
    config.queries['page.budget-performance'],
    aps.queries['page.budget-performance'],
  );
  assert.equal(config.queries['page.budget-performance.count'], undefined);
});

test('company budget and income aggregate independently across unmatched customers and use the last same-month snapshot', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_cust_plan_order_analysis_d(month TEXT,create_date TEXT,cust_code TEXT,material_code TEXT,simulation_need_mny REAL);
    CREATE TABLE agents_scm_cust_deliv_daily_di(act_ship_date TEXT,cust_code TEXT,material_code TEXT,income_excl_tax_local REAL);
    INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES
    ('202611','2026-11-01','C1','A',999),('202611','2026-11-30','C1','A',100),('202611','2026-11-30','C2','B',200),
    ('202611','2026-12-01','C1','A',9999);
    INSERT INTO agents_scm_cust_deliv_daily_di VALUES
    ('20261101','C1','A',60),('20261130','C1','A',20),('20261130','C3','C',70),('20261201','C1','A',9999);`);
  const query = config.queries['page.budget-performance'];
  assert.ok(query);
  const row = db.prepare(query.request.sql).get({
    gea_p1: '202611',
    gea_p2: '202612',
    gea_p3: '2026-11-30',
    gea_p4: '20261101',
    gea_p5: '20261201',
    gea_p1001: 1,
    gea_p1002: 0,
  });
  assert.equal(row.budget, 300);
  assert.equal(row.actual, 150);
  assert.equal(row.matched_budget, 100);
  assert.equal(row.matched_income, 80);
});

test('SKU budget and income reconcile to the company query and use one contemporaneous product classification', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_cust_plan_order_analysis_d(month TEXT,create_date TEXT,cust_code TEXT,material_code TEXT,simulation_need_mny REAL);
    CREATE TABLE agents_scm_cust_deliv_daily_di(act_ship_date TEXT,cust_code TEXT,material_code TEXT,income_excl_tax_local REAL);
    CREATE TABLE agents_dim_product_list_mi(stat_period TEXT,material_code TEXT,responsible_item TEXT,product_item TEXT,sub_category TEXT,series TEXT);
    INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES
    ('202611','2026-11-01','C1','A',999),('202611','2026-11-30','C1','A',100),('202611','2026-11-30','C2','A',200),
    ('202611','2026-11-30','C1','B',30),('202611','2026-11-30','C1','B',30),
    ('202611','2026-11-30','C1',' D ',50),('202611','2026-11-30','C1',NULL,75),('202611','2026-12-01','C1','A',9999);
    INSERT INTO agents_scm_cust_deliv_daily_di VALUES
    ('20261101','C1','A',60),('20261130','C1','A',10),('20261130','C2','A',NULL),
    ('20261130','C3','C',90),('20261130','C1',NULL,40),('20261201','C1','A',9999);
    INSERT INTO agents_dim_product_list_mi(stat_period,material_code,responsible_item,product_item) VALUES
    ('2026-10-01','A','上一月','OLD'),('2026/12/01','A','水饺','G'),('2026-12-30','A','水饺','G'),
    ('2027-01-01','A','未来分类','NEW'),('2026-12-01','D','粽子','D'),('2026/10/01','B','汤圆','B'),
    ('2026-12-01','C','点心','C'),('2026/12/02','C','汤圆','C');`);
  const scope = { gea_p1: '202611', gea_p3: '2026-11-30', gea_p4: '20261101', gea_p5: '20261201' };
  const rows = db.prepare(config.queries['budget-skus.detail'].request.sql).all({
    ...scope,
    gea_p6: '2026-12',
    gea_p98: 20,
    gea_p99: 0,
  });
  const company = db.prepare(config.queries['page.budget-performance'].request.sql).get({
    ...scope,
    gea_p2: '202612',
    gea_p1001: 1,
    gea_p1002: 0,
  });
  assert.equal(
    db.prepare(config.queries['budget-skus.count'].request.sql).get(scope).total,
    rows.length,
  );
  for (const field of [
    'budget',
    'actual',
    'budget_keys',
    'missing_budget_keys',
    'missing_income_records',
  ])
    assert.equal(
      rows.reduce((sum, row) => sum + (row[field] ?? 0), 0),
      company[field],
      field,
    );
  assert.deepEqual(
    rows.map(({ sku, category, material_group, budget, actual, income_rows }) => [
      sku,
      category,
      material_group,
      budget,
      actual,
      income_rows,
    ]),
    [
      ['', null, null, 75, 40, 1],
      ['A', '水饺', 'G', 300, 70, 3],
      ['B', null, null, 0, null, 0],
      ['C', null, 'C', null, 90, 1],
      ['D', null, null, 50, null, 0],
    ],
  );
});

test('APS company monthly metric keeps nonempty aggregate subtotals despite missing source fields', () => {
  const row = {
    source_basis: 'MONTHLY_BUDGET_UNTAXED_INCOME',
    month: '202611',
    budget: 300,
    actual: 150,
    missing_budget_keys: 1,
    missing_income_records: 2,
    invalid: 3,
    matched_budget: 100,
    matched_income: 80,
  };
  assert.equal(aps.missingValuePolicy, 'zero');
  const metrics = deriveMetrics({
    start: '2026-11-01',
    end: '2026-11-30',
    granularity: 'month',
    missingValuePolicy: aps.missingValuePolicy,
    sections: ['finance', 'sales-budget'].map((id) => ({ id, status: 'ready', rows: [row] })),
  });
  assert.equal(metrics['销售预算达成率'].value, 50);
});

test('全国快速预算逐列等于产销协同口径，保留单侧月份、真实零、异常与缺失', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_cust_plan_order_analysis_d(month TEXT,create_date TEXT,cust_code TEXT,material_code TEXT,simulation_need_mny REAL);
 CREATE TABLE agents_scm_cust_deliv_daily_di(act_ship_date TEXT,cust_code TEXT,material_code TEXT,income_excl_tax_local REAL);
 INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES
 ('202611','2026-11-01','C1','A',999),('202611','2026-11-30','C1','A',-11.25),('202611','2026-11-30','C2','A',0),
 ('202611','2026-11-30','C3','B',7),('202611','2026-11-30','C3','B',7),('202611','2026-11-30','D',NULL,NULL),
 ('202612','2026-12-31','A','B',0);
 INSERT INTO agents_scm_cust_deliv_daily_di VALUES
 ('20261101','C1','A',12.45),('20261102','C1','A',NULL),('20261103',NULL,'B',3.125),
 ('20270102','C3','B',NULL),('20270201','C1','A',0);`);
  const projected = config.queries['budget-company.calculation.summary'];
  const actual = db.prepare(projected.request.sql);
  const original = db.prepare(aps.queries['page.budget-performance'].request.sql);
  for (const [m, next] of [
    ['202611', '202612'],
    ['202612', '202701'],
    ['202701', '202702'],
    ['202702', '202703'],
    ['202703', '202704'],
    ['202611', '202704'],
  ]) {
    const params = {
      gea_p1: m,
      gea_p2: next,
      gea_p3: '2027-03-31',
      gea_p4: m + '01',
      gea_p5: next + '01',
      gea_p1001: 20,
      gea_p1002: 0,
    };
    assert.deepEqual(
      actual.all(params).map((row) => ({ ...row })),
      original
        .all(params)
        .map((row) => Object.fromEntries(projected.resultColumns.map((k) => [k, row[k]]))),
    );
  }
});
