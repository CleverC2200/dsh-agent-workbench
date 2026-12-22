import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { orderWorkbenchSourceConfig } from '../business/inventory-orderworkbench/source-config.mjs';
import {
  drillCustomerColumns,
  drillArrivalColumns,
  drillChangeColumns,
} from '../business/inventory-orderworkbench/queries.mjs';

const config = orderWorkbenchSourceConfig(
  JSON.parse(readFileSync('business/inventory-apsplan/sql.config.json', 'utf8')),
);
const bundle = await build({
  entryPoints: ['prototypes/inventory-orderworkbench/dimension-data.mjs'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const {
  readDrillSource,
  splitDrillPeriods,
  drillMetrics,
  scopeRows,
  detailSeries,
  topMisses,
  geoKey,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);
const spec = { start: '2026-10-01', end: '2026-10-23', inventoryEnd: '2026-10-24', kind: 'month' };
const signal = new AbortController().signal;
const location = { base: '郑州', region: '华中', province: '河南', customer: 'C1' };
const sku = { ...location, sku: 'M1', category: '面点', item: '面点', material_group: '包子' };
const packets = (columns, rows) => [
  {
    packet_index: 0,
    packet_count: rows.length,
    packet_scope_total: rows.length,
    packet_rows: rows.map((r, i) =>
      [i + 1, ...columns.map((k) => r[k])]
        .map((x) => (x == null ? 'N' : 'V' + Buffer.byteLength(String(x)) + ':' + x))
        .join(''),
    ),
  },
];
const query = (metric, execute, province = false) =>
  readDrillSource(spec, metric, province, '郑州基地', signal, { config, execute });
const [amend, cancel, fill, ontime, aged, days] = drillMetrics;
const comparisons = {
  year: { start: '2025-10-01', end: '2025-10-23', inventoryEnd: '2025-10-24' },
  previous: { start: '2026-09-01', end: '2026-09-23', inventoryEnd: '2026-09-24' },
};

test('three-period SQL keeps scope, periods, empty comparisons and inventory boundaries separate', async () => {
  for (const [metric, name] of [
    [amend, 'amendment'],
    [cancel, 'cancellation'],
    [fill, 'orders'],
    [ontime, 'ontime'],
    [aged, 'ages'],
    [days, 'stock'],
  ]) {
    const inventory = metric === aged || metric === days;
    const scope = { kind: 'base', base: '华东' };
    const calls = [];
    const rows = await readDrillSource(spec, metric, false, '', signal, {
      config,
      comparisons,
      scope,
      labels: false,
      execute: async ({ sql, parameters: p }, { queryId }) => {
        calls.push(queryId);
        assert.equal(p.gea_p900, '');
        assert.equal(p.gea_p901, '华东');
        assert.deepEqual(
          [p.gea_p1, p.gea_p2, p.gea_p3, p.gea_p4, p.gea_p5, p.gea_p6],
          [spec, comparisons.year, comparisons.previous].flatMap((range) => [
            range.start,
            inventory ? range.inventoryEnd : range.end,
          ]),
        );
        assert.doesNotMatch(sql, /\b\w+\.\*/);
        const fields =
          metric === ontime
            ? drillArrivalColumns
            : [amend, cancel].includes(metric)
              ? drillChangeColumns
              : [
                  ...config.queries['workbench.' + name].resultColumns,
                  ...(metric === aged ? ['name'] : []),
                  'material_group',
                ];
        return {
          configVersion: 'one',
          rows: packets(
            ['period_index', ...fields],
            [2, 0].map((period_index) => ({
              ...sku,
              period_index,
              base: '华东',
              order_no: 'E1',
              invalid: 0,
              ontime: 1,
            })),
          ),
        };
      },
    });
    assert.deepEqual(calls, ['workbench.drill.' + name + '.periods']);
    const [current, year, previous] = splitDrillPeriods(rows);
    assert.deepEqual([current.length, year.length, previous.length], [1, 0, 1]);
    assert.deepEqual(current, previous);
  }
  assert.throws(() => splitDrillPeriods([{ period_index: 3 }]), /INVALID_DRILL_PERIOD/);
});

test('six drill contracts retain comparison keys, customer labels, selected scope, dates and actual numerators', async () => {
  const calls = [];
  const execute = async ({ parameters: p }, { queryId: id }) => {
    calls.push([id, p]);
    let rows;
    if (id === 'workbench.drill.customers')
      rows = packets(drillCustomerColumns, [
        { ...location, name: '甲商贸', sales_group: '郑州组' },
      ]);
    else if (id.includes('.dimensions.packets')) {
      const kind = id.includes('amendment') ? '2' : '1';
      rows = packets(config.queries[id.slice(0, -8)].resultColumns, [
        {
          ...location,
          kind,
          numerator: kind === '2' ? 3 : 7,
          denominator: 100,
          records: 1,
          invalid: 0,
          change_observations: 1,
          summary: 1,
        },
      ]);
    } else if (id === 'workbench.ontime.geography.summary') {
      const tuple = (order, code) =>
        [order, 'C1', '2026-10-20', '郑州', '面点', '面点', code, '华中', '河南']
          .map((x) => Buffer.byteLength(x) + ':' + x)
          .join('');
      rows = [
        {
          base: '郑州',
          invalid: 0,
          ontime: 0,
          packed_orders: [tuple('A', 'M1'), tuple('A', 'M2')],
        },
        { base: '郑州', invalid: 1, ontime: null, packed_orders: [tuple('B', 'M2')] },
      ];
    } else if (id === 'workbench.agedate') rows = [{ day: '20261023' }];
    else if (id.endsWith('.count')) rows = [{ total: 0 }];
    else {
      const section = id.slice('workbench.drill.'.length);
      rows = packets(
        [
          ...config.queries['workbench.' + section].resultColumns,
          ...(section === 'ages' ? ['name'] : []),
          'material_group',
        ],
        [
          {
            ...sku,
            stock_date: '2026-10-23',
            source_rows: 1,
            plan_month_offset: 0,
            inventory: 50,
            national_inventory: 50,
            sales_plan: 62,
            transfer_plan: 31,
            national_sales_plan: 62,
            base_transfer_plan: 31,
            base_plan_invalid: 0,
            national_stock_records: 1,
            national_plan_records: 1,
            national_stock_invalid: 0,
            national_plan_invalid: 0,
            stock_qty: 100,
            aged_qty: 5,
            snapshot_date: '20261023',
            demand: 100,
            shortage: 10,
            records: 1,
            invalid: 0,
          },
        ],
      );
    }
    return { configVersion: 'drill', rows };
  };
  for (const [metric, value, quantities] of [
    [amend, 3, [100, 3]],
    [cancel, 7, [100, 7]],
    [ontime, 0, [2, 1, 1]],
    [fill, 90, [100, 10]],
    [aged, 5, [100, 5]],
    [days, 20, [50]],
  ]) {
    const rows = await query(metric, execute);
    const [item] = detailSeries([rows, rows, []], metric, { kind: 'base', base: '郑州' });
    assert.ok(Math.abs(item.value - value) < 1e-8, metric);
    assert.deepEqual(item.amounts, quantities);
    assert.equal(item.previous, 0);
    assert.equal(item.year, null);
    assert.equal(item.path.at(-1), [amend, cancel, ontime].includes(metric) ? '郑州组' : '包子');
    assert.equal(item.failed, true);
  }
  assert.ok(calls.every(([, p]) => p.gea_p900 === '郑州'));
  assert.ok(calls.some(([id, p]) => id === 'workbench.drill.stock' && p.gea_p2 === '2026-10-24'));
  assert.ok(calls.some(([id, p]) => id === 'workbench.drill.ages' && p.gea_p1 === '20261023'));
  assert.ok(calls.some(([id, p]) => id.endsWith('.dimensions.packets') && p.gea_p754 === true));
});

test('province SKU drill executes parameterized SQL without duplicating conflicting dictionary rows', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE agents_order_execute_isontime_mi(fromorderno,cust_code,new_material_code,belong_base,new_material_name,need_qty_origin,qtyshipped,executeorderno,fromorderno_month,exp_flag,order_qty_origin,pickup_point_kpi,region_name,province_region_name,product_categ_name DEFAULT '面点',pinxiang DEFAULT '包子');
 INSERT INTO agents_order_execute_isontime_mi(fromorderno,cust_code,new_material_code,belong_base,new_material_name,need_qty_origin,qtyshipped,executeorderno,fromorderno_month,exp_flag,order_qty_origin,pickup_point_kpi,region_name,province_region_name) VALUES
 ('A','C1','M1','郑州','小包子',100,95,'E1','2026-10-05','否',100,'郑州','华中','河南'),
 ('B','C2','M1','郑州','小包子',200,170,'E2','2026-10-05','否',200,'郑州','华中','河南'),
 ('C','C3','M1','郑州','小包子',20,0,'E3','2026-10-05','否',20,'郑州','华北','河南'),
 ('D','C2','M1','华东','小包子',90,0,'E4','2026-10-05','否',90,'华东','华中','河南');
 CREATE TABLE agents_dim_material_prod_sales_info_d(material_code,product_categ,product_categ_name);
 INSERT INTO agents_dim_material_prod_sales_info_d VALUES ('M1','C','销售面点'),('M1','C',' 销售面点 ');
 CREATE TABLE agents_scm_material_in_out_summary_d(material_code,material_group_name);
 INSERT INTO agents_scm_material_in_out_summary_d VALUES('M1','包子'),('M1','馒头');`);
    db.function('GREATEST', (a, b) => Math.max(a, b));
    db.function('LEAST', (a, b) => Math.min(a, b));
    db.function('LENGTH', (v) => BigInt(Buffer.byteLength(v)));
    db.aggregate('ARRAY_AGG', {
      start: '[]',
      step: (s, v) => JSON.stringify([...JSON.parse(s), v]),
    });
    const rows = await query(
      fill,
      async ({ sql, parameters }) => ({
        configVersion: 'local',
        rows: db.prepare(sql).all({ ...parameters, gea_p902: Number(parameters.gea_p902) }),
      }),
      true,
    );
    assert.equal(rows.length, 2);
    const scoped = scopeRows(rows, spec, fill, {
      kind: 'province',
      geographies: new Set([geoKey(location)]),
    });
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].material_group, null);
    const [detail] = detailSeries([scoped, [], []], fill, { kind: 'province' });
    assert.deepEqual(detail.amounts, [300, 35]);
    assert.equal(scoped[0].item, '销售面点');
    assert.equal(detail.path[0], '销售面点');
    const batch = await readDrillSource(spec, fill, true, '郑州基地', signal, {
      config,
      scope: { kind: 'province', geographies: new Set([geoKey(location)]) },
      comparisons,
      execute: async ({ sql, parameters }) => ({
        configVersion: 'local',
        rows: db.prepare(sql).all({ ...parameters, gea_p902: Number(parameters.gea_p902) }),
      }),
    });
    assert.deepEqual(splitDrillPeriods(batch), [scoped, [], []]);
  } finally {
    db.close();
  }
});

test('unique TOP5 uses full quantities across bases, preserves direction and filters unavailable values', () => {
  const rows = Array.from({ length: 18 }, (_, i) => ({
    ...sku,
    sku: 'M' + i,
    demand: 100,
    shortage: i,
    invalid: 0,
    records: 1,
  }));
  rows.push(
    { ...rows[17], base: '华东', demand: 900, shortage: 0 },
    { ...rows[8], sku: null, shortage: 98 },
    { ...rows[7], sku: 'unknown', invalid: 1, shortage: 90 },
  );
  const series = detailSeries([rows, [], []], fill, { kind: 'item' }, true);
  assert.deepEqual(
    topMisses(series).map((r) => r.code),
    ['M16', 'M15', 'M14', 'M13', 'M12'],
  );
  assert.deepEqual(
    topMisses(series.filter((r) => r.code === 'M9' || r.code === 'M1')).map((r) => r.code),
    ['M9'],
  );
  assert.equal(topMisses([{ ...series[11], partial: true }]).length, 0);
  const p = {
    sections: [{ id: 'directors', status: 'ready', rows: [{ ...sku, names: 1, director: '甲' }] }],
  };
  assert.equal(
    scopeRows(rows, p, fill, { kind: 'director', director: '甲', base: '郑州' }).length,
    1,
  );
  assert.equal(
    scopeRows(rows, p, ontime, { kind: 'director', director: '庞丽娟', base: '郑州' }).length,
    rows.length - 1,
  );
});
test('compact on-time drill preserves distinct executions, pending orders and scope isolation', async () => {
  const scope = { kind: 'base', base: '华东' };
  const original = [
    { ...location, base: '华东', order_no: 'A', invalid: 0, ontime: 1, sku: 'M1' },
    { ...location, base: '华东', order_no: 'B', invalid: 0, ontime: 0, sku: 'M2' },
    { ...location, base: '华东', order_no: 'C', invalid: 1, ontime: null, sku: 'M3' },
  ];
  const rows = await readDrillSource(spec, ontime, false, '', signal, {
    config,
    scope,
    labels: false,
    execute: async ({ parameters, sql }, { queryId }) => {
      assert.equal(queryId, 'workbench.drill.ontime');
      assert.equal(parameters.gea_p900, '');
      assert.equal(parameters.gea_p901, '华东');
      assert.doesNotMatch(sql, /ARRAY_AGG\(DISTINCT/);
      return { configVersion: 'local', rows: packets(drillArrivalColumns, original) };
    },
  });
  const previous = [...original, { ...original[0], sku: 'M4' }];
  assert.deepEqual(
    detailSeries([rows, [], []], ontime, scope),
    detailSeries([previous, [], []], ontime, scope),
  );
});
test('truncated packet and cancelled request cannot produce rankings', async () => {
  await assert.rejects(
    query(fill, async () => ({
      configVersion: 'test',
      rows: [{ packet_index: 0, packet_count: 1, packet_scope_total: 2, packet_rows: [] }],
    })),
  );
  const aborted = AbortSignal.abort();
  await assert.rejects(
    readDrillSource(spec, fill, false, '', aborted, {
      config,
      execute: async () => ({ configVersion: 'test', rows: [] }),
    }),
  );
});
