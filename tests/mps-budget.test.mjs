import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
