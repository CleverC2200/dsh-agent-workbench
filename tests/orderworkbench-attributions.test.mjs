import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  workbenchQueries,
  addWorkbenchQueries,
} from '../business/inventory-orderworkbench/queries.mjs';
import {
  applyPeriodAttributions,
  collectDirectorMembers,
} from '../prototypes/inventory-orderworkbench/period-attributions.mjs';

test('directors ignore business dates while item attribution stays period-scoped and ambiguous mappings remain unknown', () => {
  const db = new DatabaseSync(':memory:');
  db.aggregate('ARRAY_AGG', {
    start: () => '[]',
    step: (state, value) => JSON.stringify([...JSON.parse(state), value]),
  });
  try {
    for (const table of ['agents_scm_execute_detail_d', 'agents_scm_execute_detail_hourly_d'])
      db.exec(
        `CREATE TABLE ${table}(belong_base,material_code,director,product_item,header_addtime)`,
      );
    db.exec(`CREATE TABLE agents_dim_material_prod_sales_info_d(material_code,product_categ,product_categ_name,material_group,material_group_name);
      INSERT INTO agents_dim_material_prod_sales_info_d VALUES
        ('A','C1','销售休闲','1','组A'),('B','C2','水饺','2','组B'),('B','C2','汤圆','2','组B'),
        ('C','C3','面点','3','组C'),('D','C4','馄饨','4','组D'),('E','C5','粽子','5','组E');
      CREATE TABLE agents_scm_stock_detail_d(belong_base,material_code,product_item,the_date);
      CREATE TABLE agents_order_execute_isontime_mi(belong_base,new_material_code,pinxiang,fromorderno_month);
      INSERT INTO agents_scm_execute_detail_d VALUES
        ('华东','A','旧负责人','水饺','2026-09-10'),
        ('华东','A','新负责人','休闲','2026-10-10'),
        ('华东','B','甲','水饺','2026-10-10'),
        ('华南','A','南方负责人','汤圆','2026-10-10'),
        ('郑州','10007240','刘成胜','预制食材','2026-10-20');
      INSERT INTO agents_scm_execute_detail_hourly_d VALUES
        ('华东','B','乙','汤圆','2026-10-11'),
        ('华东','C','小时负责人','面点','2026-10-11');
      INSERT INTO agents_scm_stock_detail_d VALUES ('华东','D','馄饨','2026-10-01'),
        ('郑州','10007240','预制食材','2026-11-12');
      INSERT INTO agents_order_execute_isontime_mi VALUES ('华东','E','粽子','2026-10-02');
      ALTER TABLE agents_scm_execute_detail_d ADD COLUMN order_close_time;
      ALTER TABLE agents_scm_execute_detail_d ADD COLUMN executeorderno;
      ALTER TABLE agents_scm_execute_detail_d ADD COLUMN cust_code;
      CREATE TABLE agents_scm_order_trace_final_di(executeorderno,cust_code,lastshipmenttime,update_time,load_time);`);
    const sql = workbenchQueries.directors.sql;
    const read = (start, end) => db.prepare(sql).all({ gea_p1: start, gea_p2: end });
    const current = read('2026-10-01', '2026-11-01');
    const historical = read('2026-09-01', '2026-10-01');
    const memberships = db
      .prepare(workbenchQueries.directorMembers.sql)
      .all({ gea_p900: '', gea_p1: '2026-10-01', gea_p2: '2026-11-01' });
    const collected = collectDirectorMembers(memberships);
    const scalars = (rows) =>
      rows
        .map((row) =>
          JSON.stringify(
            ['base', 'sku', 'director', 'names', 'item', 'items'].map((key) => row[key]),
          ),
        )
        .sort();
    assert.deepEqual(scalars(collected), scalars(current));
    assert.deepEqual(
      collected.find((row) => row.base === '华东' && row.sku === 'B').directors.sort(),
      ['乙', '甲', '小时负责人', '新负责人', '旧负责人'].sort(),
    );
    assert.equal(historical.find((r) => r.sku === 'A').names, 5);
    assert.equal(current.find((r) => r.base === '华东' && r.sku === 'A').names, 5);
    assert.equal(
      read('2026-11-01', '2026-12-01').find((r) => r.base === '郑州' && r.sku === '10007240')
        .director,
      '刘成胜',
    );
    assert.equal(
      read('2027-01-01', '2027-02-01').find((r) => r.base === '郑州' && r.sku === '10007240')
        .director,
      '刘成胜',
    );
    assert.equal(current.find((r) => r.sku === 'B').names, 5);
    assert.equal(current.find((r) => r.sku === 'B').item, null);
    const sections = [
      {
        id: 'ages',
        rows: ['A', 'B', 'C', 'D', 'E', 'missing'].map((sku) => ({
          base: '华东',
          sku,
          item: null,
          stock_qty: 10,
          aged_qty: 2,
        })),
      },
    ];
    const quantities = sections[0].rows.map((r) => [r.stock_qty, r.aged_qty]);
    applyPeriodAttributions(sections, current);
    assert.deepEqual(
      sections[0].rows.map((r) => r.item),
      ['销售休闲', null, '面点', '馄饨', '粽子', null],
    );
    assert.deepEqual(
      sections[0].rows.map((r) => r.names),
      [5, 5, 5, 5, 5, 0],
    );
    assert.deepEqual(
      sections[0].rows.map((r) => [r.stock_qty, r.aged_qty]),
      quantities,
    );
    const previous = [
      {
        id: 'ages',
        rows: [
          { base: '华东', sku: 'A' },
          { base: '华东', sku: 'C' },
        ],
      },
    ];
    applyPeriodAttributions(previous, historical);
    assert.equal(previous[0].rows[0].names, 5);
    assert.equal(previous[0].rows[1].director, null);
    const globalItems = db
      .prepare(workbenchQueries.items.sql)
      .all({ gea_p1: '2026-10-01', gea_p2: '2026-11-01' });
    const crossBase = [
      {
        id: 'ages',
        rows: [
          { base: '华南', sku: 'D' },
          { base: '华南', sku: 'B' },
        ],
      },
    ];
    applyPeriodAttributions(crossBase, current, globalItems);
    assert.equal(crossBase[0].rows[0].item, '馄饨');
    assert.equal(crossBase[0].rows[0].director, null);
    assert.equal(crossBase[0].rows[1].item, null);
    const historicalItems = db
      .prepare(workbenchQueries.items.sql)
      .all({ gea_p1: '2026-09-01', gea_p2: '2026-10-01' });
    applyPeriodAttributions(previous, historical, historicalItems);
    assert.equal(previous[0].rows[1].item, null);
    const config = addWorkbenchQueries({ queries: {} });
    const scoped = config.queries['workbench.directors'].request.sql;
    const rows = db.prepare(scoped).all({
      gea_p1: '2026-10-01',
      gea_p2: '2026-11-01',
      gea_p900: '华东',
      gea_p1001: 200,
      gea_p1002: 0,
    });
    assert.ok(rows.every((r) => r.base === '华东'));
    const scopedItems = db.prepare(config.queries['workbench.items'].request.sql).all({
      gea_p1: '2026-10-01',
      gea_p2: '2026-11-01',
      gea_p900: '华南',
      gea_p1001: 200,
      gea_p1002: 0,
    });
    assert.ok(!scopedItems.some((r) => r.sku === 'D'));
  } finally {
    db.close();
  }
});
