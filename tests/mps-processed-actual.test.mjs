import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  factoryShipmentScope,
  factoryShipmentTotals,
} from '../static/mps/source/processed-actual.js';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const draft = { id: 'v2', month: '2026-12' };
const snapshot = {
  draftId: 'v2',
  month: '2026-12',
  shipmentMonth: '2026-11',
  cutoff: '2026-11-30',
  status: 'ok',
  sourceKind: 'business',
  scopeGeneration: 3,
};
test('仅同版同代的已结月业务快照启用日报，月中和本地预测保持原来源', () => {
  const scope = (changes, closed = true) =>
    factoryShipmentScope(draft, { ...snapshot, ...changes }, '2026-11', 3, closed);
  assert.ok(scope({}));
  assert.equal(scope({}, false), null);
  for (const change of [
    { draftId: 'v1' },
    { month: '2027-01' },
    { shipmentMonth: '2026-10' },
    { cutoff: '2026-11-29' },
    { sourceKind: 'local-file' },
    { status: 'loading' },
    { scopeGeneration: 4 },
  ])
    assert.equal(scope(change), null);
});
test('汇总按实际发货日和客户仓别去重，含赠品与负数，筛选后只取池内唯一基地物料', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_cust_deliv_daily_di(act_ship_date TEXT,plant_flag TEXT,cust_code TEXT,belong_base TEXT,material_code TEXT,material_name TEXT,product_categ_name TEXT,material_group_name TEXT,act_dl_qty REAL,act_dl_qty_all REAL);
 CREATE TABLE agents_dim_bas_warehouse_d(cust_code TEXT,warehouse_classify TEXT,active_flag TEXT);
 INSERT INTO agents_dim_bas_warehouse_d VALUES ('I','02','Y'),('I','20','Y'),('F','01','Y'),('C','01','N'),('C','20','Y');
 INSERT INTO agents_scm_cust_deliv_daily_di VALUES
 ('20261031','工厂','C','郑州','A','甲','饺子','G',7,7),
 ('20261101','工厂','C','郑州','A','甲','饺子','G',10,12),
 ('20261130','工厂','C','郑州','A','旧称','饺子','G',-0.213,-0.213),
 ('20261102','工厂','I','郑州','A','甲','饺子','G',31,31),
 ('20261102','工厂','F','郑州','A','甲','饺子','G',31,31),
 ('20261102','分仓','C','郑州','A','甲','饺子','G',31,31),
 ('20261102','工厂转分仓','C','郑州','A','甲','饺子','G',31,31),
 ('20261102','工厂','C','华东','A','甲','饺子','G',9,9),
 ('20261102','工厂',NULL,'郑州','OUT','乙','粽子','G',5,5),
 ('20261201','工厂','C','郑州','A','甲','饺子','G',7,7)`);
  const params = { month: '2026-11-01', next_month: '2026-12-01' };
  const sql = (id) => db.prepare(config.queries[id].request.sql);
  assert.equal(sql('facts.factory-actual.count').get(params).total, 4);
  const data = sql('facts.factory-actual').all({ ...params, gea_p98: 5000, gea_p99: 0 });
  const actual = factoryShipmentTotals(data);
  const id = { base: '郑州', code: 'A' };
  assert.equal(actual.national, 25.787);
  assert.equal(actual.total([id, id]), 11.787);
  assert.equal(actual.total([{ ...id, base: '华东' }]), 9);
  assert.equal(actual.total([{ ...id, code: 'X' }]), 0);
  assert.throws(() => factoryShipmentTotals([]));
  assert.throws(() => factoryShipmentTotals([{ factory_qty: null }]));
});
