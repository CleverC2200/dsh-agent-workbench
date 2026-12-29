import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
function checkCountedPage(db, id, parameters, expected, total) {
  const sql = config.queries[config.queries[id].pagination.atomicQuery].request.sql;
  const page = db.prepare(sql).all(parameters);
  assert.equal(page.length, expected.length || 1);
  assert.ok(
    page.every(
      (row) =>
        row.page_scope_total === total && row.page_row_present === (expected.length ? 1 : null),
    ),
  );
  assert.deepEqual(
    page
      .filter((row) => row.page_row_present)
      .map(({ page_scope_total: _total, page_row_present: _present, ...rest }) => rest),
    expected.map((row) => ({ ...row })),
  );
}
const dailyPlanTable = `CREATE TABLE agents_ads_scm_base_sku_daily_plan_detail_d (
  belong_base TEXT, material_code TEXT, the_date TEXT, in_qty REAL, ship_qty REAL, stock_available_qty REAL,
  need_qty_origin REAL, pack_unitqty REAL, un_packingunitqty REAL, act_dl_qty_30days REAL,
  transfer_in_plan_v1 REAL, transfer_in_plan_adj REAL, transfer_out_plan_v1 REAL, transfer_out_plan_adj REAL
)`;

test('财年占比按财年和三种维度筛选，分页保留原始小数、零和空值', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE agents_scm_dimension_rate_mi (dimension_type TEXT, fiscal_year TEXT, belong_base TEXT, category_name TEXT, material_group_name TEXT, material_code TEXT, product_name TEXT, dimension_act_dl_qty REAL, parent_act_dl_qty REAL, dimension_rate REAL)',
  );
  const insert = db.prepare(
    'INSERT INTO agents_scm_dimension_rate_mi (dimension_type, fiscal_year, dimension_rate) VALUES (?, ?, ?)',
  );
  for (const row of [
    ['基地+产品', '25财年', 0.0319571],
    ['基地+产品', '25财年', 0.0319571],
    ['物料组+产品', '25财年', null],
    ['大类+物料组', '25财年', 0],
    ['基地+产品', '24财年', 1],
    ['其他', '25财年', 1],
  ])
    insert.run(...row);
  const params = { fiscal_year: '25财年' };
  assert.equal(db.prepare(config.queries['history-rate.count'].request.sql).get(params).total, 3);
  const query = db.prepare(config.queries['history-rate.detail'].request.sql);
  const rows = [0, 2].flatMap((offset) => query.all({ ...params, gea_p98: 2, gea_p99: offset }));
  assert.equal(rows.length, 3);
  const base = rows.find((row) => row.dimension_type === '基地+产品');
  assert.equal(base.dimension_rate, 0.0319571);
  assert.equal(base.source_rows, 2);
  assert.equal(rows.find((row) => row.dimension_type === '大类+物料组').dimension_rate, 0);
  assert.equal(rows.find((row) => row.dimension_type === '物料组+产品').dimension_rate, null);
});

test('SKU单价按唯一原价分页，重复日报快照不增加count且真实两价和NULL保留', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE agents_scm_cust_jxc_ai_daliy_d (material_code TEXT, cif_price TEXT)');
  const insert = db.prepare('INSERT INTO agents_scm_cust_jxc_ai_daliy_d VALUES (?, ?)');
  for (const row of [
    ['A', '12.345600'],
    ['A', '12.345600'],
    ['B', null],
    ['B', null],
    ['C', '2.00'],
    ['C', '3.00'],
    ['C', '2.00'],
    ['D', '0'],
  ])
    insert.run(...row);
  assert.equal(db.prepare(config.queries['products.prices.count'].request.sql).get().total, 5);
  const query = db.prepare(config.queries['products.prices'].request.sql);
  const pages = [0, 2, 4].map((offset) => query.all({ gea_p98: 2, gea_p99: offset }));
  pages.forEach((page, i) =>
    checkCountedPage(db, 'products.prices', { gea_p98: 2, gea_p99: i * 2 }, page, 5),
  );
  checkCountedPage(db, 'products.prices', { gea_p98: 2, gea_p99: 6 }, [], 5);
  assert.deepEqual(
    pages.map((page) => page.length),
    [2, 2, 1],
  );
  assert.deepEqual(
    pages.flat().map(({ material_code, cif_price }) => [material_code, cif_price]),
    [
      ['A', '12.345600'],
      ['B', null],
      ['C', '2.00'],
      ['C', '3.00'],
      ['D', '0'],
    ],
  );
});

test('latest shipment date is scoped to the statistical month and excludes misdated or other-month rows', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE agents_scm_stock_detail_d (data_month TEXT, the_date TEXT)');
  const insert = db.prepare('INSERT INTO agents_scm_stock_detail_d VALUES (?, ?)');
  for (const [month, date] of [
    ['2026-10-01', '2026-10-22'],
    ['2026-10-01', '2026-10-31'],
    ['2026-10-01', '2026-11-09'],
    ['2026-11-01', '2026-11-08'],
    ['2026-12-01', null],
  ])
    insert.run(month, date);
  const query = db.prepare(config.queries['facts.shipment-latest'].request.sql);
  assert.equal(
    query.get({ month: '2026-10-01', month_end: '2026-10-31' }).latest_date,
    '2026-10-31',
  );
  assert.equal(
    query.get({ month: '2026-11-01', month_end: '2026-11-30' }).latest_date,
    '2026-11-08',
  );
  assert.equal(query.get({ month: '2026-12-01', month_end: '2026-12-31' }).latest_date, null);
});

test('评估库存变动按截止日累计实绩，保留缺天和缺字段时的已知量', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_stock_detail_d (
    data_month TEXT, belong_base TEXT, material_code TEXT, the_date TEXT, begin_stock REAL,
    produce_in_qty REAL, transfer_in_qty_no_direct REAL, transfer_out_qty REAL
  )`);
  const insert = db.prepare(
    'INSERT INTO agents_scm_stock_detail_d VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const row of [
    ['2026-11-01', '郑州', 'A', '2026-11-01', 20, 10, 4, null],
    ['2026-11-01', '郑州', 'A', '2026-11-03', 20, -3, null, 5],
    ['2026-11-01', '郑州', 'A', '2026-11-04', 20, 90, 90, 90],
    ['2026-11-01', '郑州', 'A', '2026-11-04', 20, 90, 90, 90],
    ['2026-11-01', '郑州', 'A', '2026-11-05', 20, 500, 500, 500],
    ['2026-11-01', '郑州', 'B', '2026-11-04', 0, null, 0, 0],
    ['2026-11-01', '郑州', 'C', '2026-12-01', 50, 8, 9, 10],
    ['2026-12-01', '郑州', 'A', '2026-12-01', 50, 8, 9, 10],
  ])
    insert.run(...row);
  const scope = { start_month: '2026-11-01', end_month: '2026-12-01', cutoff: '2026-11-04' };
  const sql = (id) => db.prepare(config.queries[id].request.sql);
  assert.equal(sql('facts.inventory-movements.count').get(scope).total, 2);
  const read = (offset) =>
    sql('facts.inventory-movements').get({
      ...scope,
      gea_p98: 1,
      gea_p99: offset,
    });
  assert.deepEqual(
    { ...read(0) },
    {
      stock_month: '2026-11-01',
      belong_base: '郑州',
      material_code: 'A',
      source_date: '2026-11-03',
      begin_stock: null,
      production_actual: 7,
      transfer_in_actual: 4,
      transfer_out_actual: 5,
    },
  );
  assert.deepEqual(
    { ...read(1) },
    {
      stock_month: '2026-11-01',
      belong_base: '郑州',
      material_code: 'B',
      source_date: '2026-11-04',
      begin_stock: 0,
      production_actual: null,
      transfer_in_actual: 0,
      transfer_out_actual: 0,
    },
  );
  assert.equal(
    sql('facts.inventory-movements.count').get({ ...scope, cutoff: '2026-12-01' }).total,
    3,
  );
});

test('计划量按实证月份和六维来源键读取 allnum，缺量和重复分开，日期跨自然月不丢量', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agents_scm_dws_scm_cust_plan_exe_di (
    stat_date TEXT, stat_month TEXT, material_code TEXT, cust_code TEXT,
    belong_base TEXT, warehouse_group_type TEXT, allnum REAL, act_dl_qty REAL
  )`);
  const insert = db.prepare(
    'INSERT INTO agents_scm_dws_scm_cust_plan_exe_di VALUES (?,?,?,?,?,?,?,?)',
  );
  for (const [date, sku, customer, plan] of [
    ['20260928', 'A', 'C1', 100],
    ['20261103', 'A', 'C2', 25],
    ['20261001', 'B', 'C1', 20],
    ['20261002', 'B', 'C2', null],
    ['20261001', 'C', 'C1', 2],
    ['20261001', 'C', 'C1', 3],
    ['20261001', 'D', 'C1', 0],
  ])
    insert.run(date, '202610', sku, customer, '基地甲', 'FACTORY_WH', plan, 9999);
  insert.run('20261001', '202609', 'A', 'C1', '基地甲', 'FACTORY_WH', 1000, 9999);
  const query = db.prepare(config.queries['facts.plan-quantity'].request.sql);
  const rows = [
    ...query.all({ month: '2026-10-01', gea_p98: 2, gea_p99: 0 }),
    ...query.all({ month: '2026-10-01', gea_p98: 2, gea_p99: 2 }),
  ];
  assert.deepEqual(
    rows.map(({ plan_qty_total }) => plan_qty_total),
    [125, null, null, 0],
  );
  const atomic = db.prepare(
    config.queries[config.queries['facts.plan-quantity'].pagination.atomicQuery].request.sql,
  );
  const counted = [0, 2].flatMap((gea_p99) =>
    atomic.all({ month: '2026-10-01', gea_p98: 2, gea_p99 }),
  );
  assert.deepEqual(
    counted.map((row) => ({ ...row })),
    rows.map((row) => ({ ...row, page_scope_total: 4, page_row_present: 1 })),
  );
  const range = db.prepare(
    config.queries['facts.plan-quantity.calculation.months'].request.sql.replace(
      ':gea_p1',
      ':m1,:m2,:m3',
    ),
  );
  const combined = range.all({
    m1: '202609',
    m2: '202610',
    m3: '202611',
    gea_p98: 20000,
    gea_p99: 0,
  });
  assert.equal(combined.length, 5);
  assert.equal(combined[0].plan_qty_total, 1000);
  assert.deepEqual(
    combined.slice(1).map((r) => ({ ...r })),
    rows.map((r) => ({ ...r, stat_month: '202610', page_scope_total: 5, page_row_present: 1 })),
  );
  assert.equal(rows[0].source_date_start, '20260928');
  assert.equal(rows[0].source_date_end, '20261103');
  assert.equal(rows[1].known_plan_qty_total, 20);
  assert.equal(rows[1].missing_rows, 1);
  assert.equal(rows[2].duplicate_rows, 2);
  assert.equal(rows[2].source_plan_qty_total, 5);
  assert.equal(
    db.prepare(config.queries['facts.plan-quantity.count'].request.sql).get({ month: '2026-10-01' })
      .total,
    4,
  );
});

test('发货和入库累计日度计划明细，库存日报保留近三天日均与退市日均，缺期初可用库存时保留待补', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(dailyPlanTable);
  db.exec(`CREATE TABLE agents_scm_stock_detail_d (
    data_month TEXT, belong_base TEXT, material_code TEXT, the_date TEXT,
    material_name TEXT, series TEXT, product_item TEXT,
    total_sales_qty REAL, allocated_qty REAL, ordered_qty REAL,
    begin_stock REAL, produce_in_qty REAL, avg_30d_send REAL, avg_30d_sale REAL, month_order_qty REAL
  )`);
  const insert = db.prepare(
    'INSERT INTO agents_scm_stock_detail_d (data_month, belong_base, material_code, the_date, material_name, series, product_item, total_sales_qty, allocated_qty, ordered_qty, begin_stock, produce_in_qty, avg_30d_send, avg_30d_sale) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (let day = 1; day <= 23; day++) {
    const date = `2026-09-${String(day).padStart(2, '0')}`;
    insert.run(
      '2026-09-01',
      '郑州',
      'A',
      date,
      '产品A',
      '系列',
      '汤圆',
      day === 22 ? 20 : 10,
      day === 22 ? 10 : 999,
      day === 22 ? 30 : 999,
      100,
      day === 22 ? 210 : day === 3 ? -5 : 2,
      day === 22 ? 7.25 : 999,
      888,
    );
    insert.run(
      '2026-09-01',
      '郑州',
      'B',
      date,
      '产品B',
      '系列',
      '汤圆',
      0,
      0,
      day === 22 ? null : 0,
      0,
      day === 2 ? null : 0,
      day === 22 ? 0 : 999,
      888,
    );
  }
  insert.run(
    '2026-09-01',
    '郑州',
    'C',
    '2026-09-01',
    '产品C',
    '系列',
    '汤圆',
    5,
    1,
    2,
    10,
    3,
    null,
    888,
  );
  insert.run(
    '2026-09-01',
    '郑州',
    'C',
    '2026-09-01',
    '产品冲突',
    '系列',
    '汤圆',
    5,
    1,
    2,
    10,
    3,
    null,
    888,
  );
  for (const field of [
    'transfer_in_plan_v1',
    'transfer_in_plan_adj',
    'transfer_out_plan_v1',
    'transfer_out_plan_adj',
  ])
    db.exec(`ALTER TABLE agents_scm_stock_detail_d ADD COLUMN ${field} REAL`);
  const query = db.prepare(config.queries['facts.shipment'].request.sql);
  const parameters = {
    month: '2026-09-01',
    cutoff: '2026-09-22',
    recent_start: '2026-09-20',
    gea_p98: 2,
    gea_p99: 0,
  };
  const rows = [...query.all(parameters), ...query.all({ ...parameters, gea_p99: 2 })];
  const counted = db.prepare(config.queries['facts.shipment.calculation.atomic'].request.sql);
  const countedRows = [...counted.all(parameters), ...counted.all({ ...parameters, gea_p99: 2 })];
  assert.deepEqual(
    countedRows.map((row) => ({ ...row })),
    rows.map((row) => ({ ...row, page_scope_total: 3, page_row_present: 1 })),
  );
  assert.equal(
    db
      .prepare(config.queries['facts.shipment.count'].request.sql)
      .get({ month: parameters.month, cutoff: parameters.cutoff }).total,
    3,
  );
  assert.deepEqual(
    rows.map(
      ({
        material_code,
        shipped,
        prepped,
        unprepped,
        daily3,
        average,
        open,
        inbound,
        duplicate_days,
      }) => [
        material_code,
        shipped,
        prepped,
        unprepped,
        daily3,
        average,
        open,
        inbound,
        duplicate_days,
      ],
    ),
    [
      ['A', 0, 0, 0, 40 / 3, 0, null, 0, 0],
      ['B', 0, 0, 0, 0, 0, null, 0, 0],
      ['C', 0, 0, 0, null, 0, null, 0, 1],
    ],
  );
  assert.equal(rows[2].material_name, null);
  assert.deepEqual(
    rows.map((row) => row.raw_average),
    [7.25, 0, null],
  );
  db.exec(
    "UPDATE agents_scm_stock_detail_d SET avg_30d_send = NULL WHERE material_code = 'B' AND the_date = '2026-09-22'",
  );
  const missingAverage = query.all(parameters).find((row) => row.material_code === 'B');
  assert.equal(missingAverage.average, 0);
  assert.equal(missingAverage.raw_average, null);
  const early = query.all({ ...parameters, cutoff: '2026-09-02', recent_start: '2026-09-01' });
  assert.equal(early[0].daily3, 20 / 3);
  assert.equal(early[0].inbound, 0);
  assert.equal(early[1].inbound, 0);
  db.exec("UPDATE agents_scm_stock_detail_d SET produce_in_qty = 0 WHERE material_code = 'B'");
  assert.equal(query.all(parameters)[1].inbound, 0);
  const daily = db.prepare(
    'INSERT INTO agents_ads_scm_base_sku_daily_plan_detail_d (belong_base, material_code, the_date, in_qty, ship_qty) VALUES (?,?,?,?,?)',
  );
  for (let day = 1; day <= 23; day++) {
    const date = `2026-09-${String(day).padStart(2, '0')}`;
    const shipped = { 3: -7, 22: 40, 23: 999 }[day] ?? 3;
    daily.run('郑州', 'A', date, day === 22 ? 220 : day === 3 ? -10 : 2, shipped);
    daily.run('郑州', 'B', date, day === 2 ? null : 10, day === 2 ? null : 0);
  }
  daily.run('郑州', 'A', '2026-08-31', 100, 999);
  daily.run('郑州', 'C', '2026-09-01', 10, 15);
  daily.run('郑州', 'NEW', '2026-09-22', 999, 450);
  assert.equal(
    db
      .prepare(config.queries['facts.shipment.count'].request.sql)
      .get({ month: parameters.month, cutoff: parameters.cutoff }).total,
    4,
  );
  assert.equal(query.all(parameters)[0].inbound, 250);
  assert.equal(query.all(parameters)[0].shipped, 93);
  assert.equal(query.all(parameters)[1].inbound, 210);
  assert.equal(query.all(parameters)[1].shipped, null);
  const [duplicateStock, withoutStock] = query.all({ ...parameters, gea_p99: 2 });
  assert.equal(duplicateStock.inbound, 10);
  assert.equal(duplicateStock.shipped, 15);
  assert.equal(withoutStock.shipped, 450);
  assert.equal(withoutStock.source_days, 0);
  assert.equal(withoutStock.inbound, 999);
  assert.equal(withoutStock.transfer_in_date, null);
  assert.equal(withoutStock.transfer_out_date, null);
  assert.equal(query.all({ ...parameters, gea_p99: 4 }).length, 0);
  db.exec(
    "UPDATE agents_scm_stock_detail_d SET total_sales_qty = NULL WHERE material_code = 'A' AND the_date = '2026-09-20'",
  );
  assert.equal(query.all(parameters)[0].shipped, 93);
  assert.equal(query.all(parameters)[0].daily3, 10);
});

test('reported quantities retain partial NULL independently and preserve real zero through named SQL paging', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE agents_sales_plan_demand_m (
      stat_month TEXT, cust_code TEXT, belong_base TEXT, material_code TEXT,
      plannum REAL, allnum REAL
    );
    CREATE TABLE agents_dim_cust_sales_material_scope_detail_d (
      cust_code TEXT, material_code TEXT, region_name TEXT
    );
    CREATE TABLE agents_dim_product_list_mi (
      stat_period TEXT,
      material_code TEXT, material_name TEXT, sub_category TEXT, responsible_item TEXT, series TEXT,
      product_item TEXT, product_item_name TEXT
    );
  `);
  const insert = db.prepare('INSERT INTO agents_sales_plan_demand_m VALUES (?, ?, ?, ?, ?, ?)');
  for (const [code, plan, correction] of [
    ['A', 100, 20],
    ['A', null, 30],
    ['B', 0, 0],
    ['B', 0, 0],
    ['C', 0, 10],
    ['C', null, null],
    ['D', 4, null],
    ['D', 6, 5],
  ])
    insert.run('2026-10-01', 'customer', '基地甲', code, plan, correction);
  db.exec(
    "INSERT INTO agents_dim_product_list_mi VALUES ('2026/10/01','A','当月产品','旧大类','汤圆','甲系列','G','甲组'), ('2026/10/01','B','排除品','粽子','粽子','粽子','Z','粽子'), ('2026-11','A','未来产品','旧大类','水饺','甲系列','G','甲组')",
  );
  const query = db.prepare(config.queries['facts.report'].request.sql);
  const first = query.all({ month: '2026-10-01', gea_p6: '2026-10', gea_p98: 2, gea_p99: 0 });
  const second = query.all({ month: '2026-10-01', gea_p6: '2026-10', gea_p98: 2, gea_p99: 2 });
  const atomic = db.prepare(
    config.queries[config.queries['facts.report'].pagination.atomicQuery].request.sql,
  );
  const counted = [0, 2].flatMap((gea_p99) =>
    atomic.all({ month: '2026-10-01', gea_p6: '2026-10', gea_p98: 2, gea_p99 }),
  );
  assert.deepEqual(
    counted.map((row) => ({ ...row })),
    [...first, ...second].map((row) => ({ ...row, page_scope_total: 4, page_row_present: 1 })),
  );
  insert.run('2026-11-01', 'customer', '基地甲', 'A', 72, 0);
  insert.run('2026-11-01', 'customer', '基地甲', 'B', null, 10);
  const dual = db.prepare(config.queries['facts.report.calculation.months'].request.sql);
  const both = {
    month: '2026-10-01',
    gea_p7: '2026-11-01',
    gea_p6: '2026-10',
    gea_p98: 10000,
    gea_p99: 0,
  };
  const merged = dual.all(both);
  const { gea_p7: following, ...scope } = both;
  for (const month of [scope.month, following]) {
    const matches = merged.filter((r) => r.stat_month === month);
    assert.deepEqual(
      matches.map(({ stat_month: _m, ...r }) => ({ ...r, page_scope_total: matches.length })),
      atomic.all({ ...scope, month }).map((r) => ({ ...r })),
    );
  }
  assert.deepEqual(
    dual
      .all({ ...both, month: '2026-12-01', gea_p7: '2027-01-01' })
      .map((r) => [r.page_scope_total, r.page_row_present]),
    [[0, null]],
  );
  const empty = atomic.all({ month: '2026-12-01', gea_p6: '2026-10', gea_p98: 10000, gea_p99: 0 });
  assert.equal(empty.length, 1);
  assert.equal(empty[0].page_scope_total, 0);
  assert.equal(empty[0].page_row_present, null);
  const trailing = atomic.get({ month: '2026-10-01', gea_p6: '2026-10', gea_p98: 2, gea_p99: 4 });
  assert.equal(trailing.page_scope_total, 4);
  assert.equal(trailing.page_row_present, null);
  assert.equal([...first, ...second].find((row) => row.material_code === 'A').sub_category, '汤圆');
  assert.equal([...first, ...second].find((row) => row.material_code === 'B').sub_category, '粽子');
  assert.equal(
    db.prepare(config.queries['facts.report.count'].request.sql).get({ month: '2026-10-01' }).total,
    4,
  );
  assert.deepEqual(
    [...first, ...second].map(({ material_code, plannum_total, allnum_total }) => [
      material_code,
      plannum_total,
      allnum_total,
    ]),
    [
      ['A', null, 50],
      ['B', 0, 0],
      ['C', null, null],
      ['D', 10, null],
    ],
  );
});

test('inventory target SQL preserves all keys, reduces agreeing repeats and isolates conflicting facts without summing versions', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE agents_scm_goods_inventory_turnover_data_m(year_month TEXT, belong_base TEXT, material_code TEXT, inventory_version TEXT, final_target_inventory REAL, avg_daily_planned_demand REAL, final_target_turnover_days REAL)',
  );
  const insert = db.prepare(
    'INSERT INTO agents_scm_goods_inventory_turnover_data_m VALUES(?,?,?,?,?,?,?)',
  );
  for (const row of [
    ['2026-11-01', '郑州', 'A', '纠偏', 100, 10],
    ['2026-11-01', '郑州', 'A', '月初', 500, 20],
    ['2026-12-01', '郑州', 'A', '滚动', 200, 10],
    ['2026-11-01', '华南', 'A', '纠偏', 0, 10],
    ['2026-11-01', '郑州', 'B', '纠偏', 100, 0],
    ['2026-11-01', '郑州', 'C', '纠偏', 80, 10],
    ['2026-11-01', '郑州', 'C', '纠偏', 80, 10],
    ['2026-11-01', '郑州', 'D', '纠偏', 80, 10],
    ['2026-11-01', '郑州', 'D', '纠偏', 90, 10],
    ['2026-10-01', '郑州', 'A', '纠偏', 9999, 10],
  ])
    insert.run(...row, row[2] === 'B' ? 0 : 27);
  const params = { start_month: '2026-11', end_month: '2027-01' };
  const rows = db
    .prepare(config.queries['inventory-targets.detail'].request.sql)
    .all({ ...params, gea_p98: 200, gea_p99: 0 });
  assert.equal(rows.length, 7);
  assert.equal(rows.find((row) => row.material_code === 'C').final_target_turnover_days, 27);
  assert.equal(rows.find((row) => row.material_code === 'B').final_target_turnover_days, 0);
  assert.equal(rows.find((row) => row.material_code === 'C').turnover_days_value_count, 1);
  db.prepare(
    "UPDATE agents_scm_goods_inventory_turnover_data_m SET final_target_turnover_days=30 WHERE material_code='D' AND final_target_inventory=90",
  ).run();
  const conflict = db
    .prepare(config.queries['inventory-targets.detail'].request.sql)
    .all({ ...params, gea_p98: 200, gea_p99: 0 })
    .find((row) => row.material_code === 'D');
  assert.equal(conflict.final_target_turnover_days, null);
  assert.equal(conflict.turnover_days_value_count, 2);
  assert.equal(rows.find((row) => row.material_code === 'C').source_rows, 2);
  assert.equal(rows.find((row) => row.material_code === 'C').final_target_inventory, 80);
  assert.equal(rows.find((row) => row.material_code === 'D').final_target_inventory, null);
  assert.equal(rows.find((row) => row.material_code === 'D').final_target_value_count, 2);
  assert.equal(rows.find((row) => row.material_code === 'D').missing_target_rows, 0);
  assert.equal(rows.find((row) => row.material_code === 'B').daily_demand_value_count, 1);
  assert.equal(
    rows.filter((row) => row.belong_base === '郑州' && row.material_code === 'A').length,
    3,
  );
  assert.equal(
    db.prepare(config.queries['inventory-targets.count'].request.sql).get(params).total,
    7,
  );
});

test('同步提报表按月汇总两项源金额，产品资料重复不参与金额SQL且空值不变零', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE agents_scm_dws_scm_cust_plan_exe_di (stat_month TEXT, belong_base TEXT, material_code TEXT, ycplanamount NUMERIC, monthamount NUMERIC)',
  );
  const insert = db.prepare('INSERT INTO agents_scm_dws_scm_cust_plan_exe_di VALUES (?,?,?,?,?)');
  for (const row of [
    ['202611', '华东', 'A', 12.5, 20],
    ['202611', '华东', 'A', -0.5, 2.25],
    ['202611', '华东', 'B', null, 0],
    ['202610', '华东', 'A', 9999, 9999],
  ])
    insert.run(...row);
  const query = db.prepare(config.queries['facts.report-amounts'].request.sql);
  const first = query.all({ month: '2026-11-01', gea_p98: 1, gea_p99: 0 });
  const second = query.all({ month: '2026-11-01', gea_p98: 1, gea_p99: 1 });
  for (const [index, page] of [first, second].entries())
    checkCountedPage(
      db,
      'facts.report-amounts',
      { month: '2026-11-01', gea_p98: 1, gea_p99: index },
      page,
      2,
    );
  checkCountedPage(
    db,
    'facts.report-amounts',
    { month: '2026-12-01', gea_p98: 1, gea_p99: 0 },
    [],
    0,
  );
  assert.deepEqual(
    [...first, ...second].map((row) => [row.material_code, row.ycplanamount, row.monthamount]),
    [
      ['A', '12.0', '22.25'],
      ['B', null, '0'],
    ],
  );
});

test('期初可用库存按基地和产品取同月最近有效日，忽略冲突和未来值，保留零值', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(dailyPlanTable);
  db.exec(`CREATE TABLE agents_scm_stock_detail_d (
    data_month TEXT, belong_base TEXT, material_code TEXT, the_date TEXT,
    material_name TEXT, series TEXT, product_item TEXT, total_sales_qty REAL, allocated_qty REAL,
    ordered_qty REAL, begin_stock REAL, avg_30d_send REAL, month_order_qty REAL
  )`);
  db.exec(
    "INSERT INTO agents_scm_stock_detail_d(data_month, belong_base, material_code, the_date, begin_stock) VALUES ('2026-11-01','郑州','A','2026-11-25',900), ('2026-11-01','郑州','D','2026-11-25',100)",
  );
  const insert = db.prepare(
    'INSERT INTO agents_ads_scm_base_sku_daily_plan_detail_d(belong_base, material_code, the_date, stock_available_qty) VALUES (?, ?, ?, ?)',
  );
  for (const [base, code, date, open] of [
    ['郑州', 'A', '2026-11-07', 40],
    ['郑州', 'A', '2026-11-17', 20],
    ['郑州', 'A', '2026-11-17', 30],
    ['郑州', 'A', '2026-11-25', null],
    ['郑州', 'A', '2026-11-26', 999],
    ['郑州', 'A', '2026-10-31', 999],
    ['郑州', 'B', '2026-11-22', 0],
    ['郑州', 'C', '2026-11-04', 50],
    ['郑州', 'C', '2026-11-25', 60],
    ['郑州', 'C', '2026-11-25', 60],
    ['郑州', 'D', '2026-11-25', null],
    ['西南', 'A', '2026-11-25', 80],
  ])
    insert.run(base, code, date, open);
  const rows = db.prepare(config.queries['facts.shipment'].request.sql).all({
    month: '2026-11-01',
    cutoff: '2026-11-25',
    recent_start: '2026-11-23',
    gea_p98: 100,
    gea_p99: 0,
  });
  checkCountedPage(
    db,
    'facts.shipment',
    {
      month: '2026-11-01',
      cutoff: '2026-11-25',
      recent_start: '2026-11-23',
      gea_p98: 100,
      gea_p99: 0,
    },
    rows,
    5,
  );
  const read = (base, code) => {
    const row = rows.find((r) => r.belong_base === base && r.material_code === code);
    return [row.open, row.open_date];
  };
  assert.deepEqual(read('郑州', 'A'), [40, '2026-11-07']);
  assert.deepEqual(read('郑州', 'B'), [0, '2026-11-22']);
  assert.deepEqual(read('郑州', 'C'), [60, '2026-11-25']);
  assert.deepEqual(read('郑州', 'D'), [null, null]);
  assert.deepEqual(read('西南', 'A'), [80, '2026-11-25']);
});

test('四列按基地、SKU 逐列取同月最近有效值，保留真实零和冲突，隔离退市日均', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(dailyPlanTable);
  db.exec(
    `CREATE TABLE agents_scm_stock_detail_d(data_month TEXT, belong_base TEXT, material_code TEXT,the_date TEXT,material_name TEXT,series TEXT,product_item TEXT,total_sales_qty REAL,allocated_qty REAL,ordered_qty REAL,begin_stock REAL,produce_in_qty REAL,avg_30d_send REAL,month_order_qty REAL,transfer_in_plan_v1 REAL,transfer_in_plan_adj REAL,transfer_out_plan_v1 REAL,transfer_out_plan_adj REAL)`,
  );
  const stock = db.prepare(
    'INSERT INTO agents_scm_stock_detail_d(data_month,belong_base,material_code,the_date,month_order_qty,allocated_qty,ordered_qty,avg_30d_send) VALUES (?,?,?,?,900,901,902,903)',
  );
  const plan = db.prepare(
    'INSERT INTO agents_ads_scm_base_sku_daily_plan_detail_d(belong_base,material_code,the_date,need_qty_origin,pack_unitqty,un_packingunitqty,act_dl_qty_30days) VALUES (?,?,?,?,?,?,?)',
  );
  stock.run('2026-11-01', '西南', 'A', '2026-11-24');
  stock.run('2026-11-01', '西南', 'B', '2026-11-23');
  plan.run('西南', 'A', '2026-10-31', 888, 888, 888, 888);
  plan.run('西南', 'A', '2026-11-10', 11, 12, 13, 14);
  plan.run('西南', 'A', '2026-11-23', 111, 12, null, 4.125);
  plan.run('西南', 'A', '2026-11-24', 0, null, 0, null);
  plan.run('西南', 'A', '2026-11-25', 999, 999, 999, 999);
  plan.run('西南', 'B', '2026-11-12', 11, 2, 3, 0);
  plan.run('郑州', 'A', '2026-11-22', 12.3456, 0, 7, 9);
  plan.run('郑州', 'C', '2026-11-21', 4, 4, 4, 4);
  plan.run('郑州', 'C', '2026-11-22', 5, 4, 3, 4);
  plan.run('郑州', 'C', '2026-11-22', 6, 4, 3, 5);
  plan.run('郑州', 'D', '2026-11-22', null, null, null, null);
  const parameters = {
    month: '2026-11-01',
    cutoff: '2026-11-24',
    recent_start: '2026-11-22',
    gea_p98: 100,
    gea_p99: 0,
  };
  const rows = db.prepare(config.queries['facts.shipment'].request.sql).all(parameters);
  checkCountedPage(db, 'facts.shipment', parameters, rows, 5);
  assert.deepEqual(
    rows.map((r) => [
      r.belong_base,
      r.material_code,
      r.month_order_qty,
      r.prepped,
      r.unprepped,
      r.average,
      r.raw_average,
      r.plan_conflicts,
    ]),
    [
      ['西南', 'A', 0, 12, 0, 4.125, 903, 0],
      ['西南', 'B', 11, 2, 3, 0, null, 0],
      ['郑州', 'A', 12.3456, 0, 7, 9, null, 0],
      ['郑州', 'C', null, 4, 3, null, null, 2],
      ['郑州', 'D', null, 0, 0, 0, null, 0],
    ],
  );
});

test('历史发货按实际发货日过滤，跨月、分维度、财年和发运系数分别保留缺值与零', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE agents_scm_cust_deliv_daily_di (act_ship_date TEXT,belong_base TEXT,material_code TEXT,material_name TEXT,product_categ_name TEXT,material_group_name TEXT,act_dl_qty REAL,act_dl_qty_all REAL,income_excl_tax_local REAL)',
  );
  const put = db.prepare(
    'INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [day, name, quantity, gifts, income] of [
    ['20251130', 'A', 99, 101, 1000],
    ['20251201', 'A', 5, 6, 2.25],
    ['20251231', 'A', 0, 1, null],
    ['20251231', 'B', 1, null, 0],
    ['20260101', 'A', null, 0, 2],
    ['20260201', 'A', 99, 101, 1000],
  ])
    put.run(day, '甲', '01', name, '水饺', '组', quantity, gifts, income);
  const read = (kind, limit = 20, offset = 0) =>
    db
      .prepare(config.queries['facts.' + kind + '.calculation.rollup'].request.sql)
      .all({ gea_p1: '20251201', gea_p2: '20260201', gea_p98: limit, gea_p99: offset });
  const periods = db.prepare(
    config.queries['facts.shipment-history.calculation.periods'].request.sql,
  );
  const single = db.prepare(
    config.queries['facts.shipment-history.calculation.rollup'].request.sql,
  );
  for (const split of ['20251231', '20260101']) {
    const values = { gea_p1: '20251201', gea_p2: '20260201', gea_p98: 20000, gea_p99: 0 };
    const both = periods.all({ ...values, gea_p3: split });
    for (const [index, part] of [{ gea_p2: split }, { gea_p1: split }].entries()) {
      const rows = both.filter((row) => row.period_index === index);
      assert.deepEqual(
        rows.map(({ period_index: _period, ...row }) => ({
          ...row,
          page_scope_total: rows.length,
        })),
        single.all({ ...values, ...part }).map((row) => ({ ...row })),
      );
    }
  }
  const monthly = [...read('history', 2), ...read('history', 2, 2)];
  assert.deepEqual(
    monthly.map((r) => [
      r.stat_month,
      r.material_name,
      r.act_dl_qty_total,
      r.act_dl_qty_all_total,
      r.income_excl_tax_local_total,
      r.record_count,
      r.page_scope_total,
    ]),
    [
      ['202512', 'A', 5, 7, null, 2, 3],
      ['202512', 'B', 1, null, 0, 1, 3],
      ['202601', 'A', null, 0, 2, 1, 3],
    ],
  );
  assert.deepEqual(
    read('history-annual').map((r) => [
      r.material_name,
      r.act_dl_qty_total,
      r.act_dl_qty_all_total,
      r.income_excl_tax_local_total,
    ]),
    [
      ['A', null, 7, null],
      ['B', 1, null, 0],
    ],
  );
  assert.deepEqual(
    read('shipment-history').map((r) => [r.material_code, r.act_dl_qty_total, r.record_count]),
    [['01', null, 4]],
  );
});

test('发货、库存及年度来源的同页计数不改变业务字段、筛选、聚合和排序', () => {
  for (const id of [
    'facts.shipment',
    'facts.inventory-transit',
    'annual.capacity.detail',
    'inventory-targets.detail',
    'facts.inventory-movements',
    'facts.opening-physical',
    'annual-pool.calculation.detail',
  ]) {
    const original = config.queries[id];
    const page = config.queries[original.pagination.atomicQuery];
    assert.deepEqual(page.parameterSpec, original.parameterSpec);
    assert.deepEqual(page.grain, original.grain);
    assert.deepEqual(page.columns, [...original.columns, 'page_scope_total', 'page_row_present']);
    assert.equal(
      page.request.sql.replace(', COUNT(*) OVER() AS page_scope_total, 1 AS page_row_present', ''),
      original.request.sql,
    );
  }
});

test('工厂仓实绩按实际发货月含赠品，排除内部收货客户，保留池外、退货与缺量', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE agents_dim_bas_warehouse_d (cust_code TEXT, active_flag TEXT, warehouse_classify TEXT);
    INSERT INTO agents_dim_bas_warehouse_d VALUES
      ('internal','Y','02'),('internal','Y','02'),('internal','Y','20'),('move','Y','01'),
      ('external','Y','20'),('external','Y','20'),('external','N','02'),('','Y','01');
    CREATE TABLE agents_scm_cust_deliv_daily_di (act_ship_date TEXT,order_month TEXT,plant_flag TEXT,
      cust_code TEXT,material_code TEXT,act_dl_qty REAL,act_dl_qty_all REAL,belong_base TEXT DEFAULT '郑州',
      material_name TEXT, product_categ_name TEXT, material_group_name TEXT);
    INSERT INTO agents_scm_cust_deliv_daily_di
      (act_ship_date,order_month,plant_flag,cust_code,material_code,act_dl_qty,act_dl_qty_all) VALUES
      ('20261031','2026-11','工厂','external','A',300,300),
      ('20261101','2026-10','工厂','external','A',10,12),
      ('20261130','2026-12','工厂','external','A',-0.213,-0.213),
      ('20261201','2026-11','工厂','external','A',400,400),
      ('20261106','2026-11','工厂','internal','A',300,300),
      ('20261106','2026-11','工厂','move','A',300,300),
      ('20261106','2026-11','分仓','external','A',300,300),
      ('20261106','2026-11','工厂转分仓','external','A',300,300),
      ('20261106','2026-11','工厂',NULL,'OUT',95,95),
      ('20261106','2026-11','工厂','','B',8,8),
      ('20261106','2026-11','工厂','','B',2,NULL);
    UPDATE agents_scm_cust_deliv_daily_di SET product_categ_name='粽子' WHERE material_code='OUT';
  `);
  const params = { month: '2026-11-01', next_month: '2026-12-01' };
  const sql = (id) => db.prepare(config.queries[id].request.sql);
  assert.equal(sql('facts.factory-actual.count').get(params).total, 3);
  const detail = sql('facts.factory-actual');
  const rows = detail.all({ ...params, gea_p98: 2, gea_p99: 0 });
  assert.deepEqual(
    rows.map((r) => [r.material_code, r.factory_qty, r.gift_qty]),
    [
      ['A', 11.787, 2],
      ['B', null, null],
    ],
  );
  assert.equal(detail.get({ ...params, gea_p98: 2, gea_p99: 2 }).factory_qty, 95);
});
