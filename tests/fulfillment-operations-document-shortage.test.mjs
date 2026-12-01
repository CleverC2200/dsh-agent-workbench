import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDocumentedPendingShortages } from '../prototypes/inventory-orderfulfillment/operations-document-shortage.mjs';
test('warehouse history uses dated outbound events and leaves missing dates unknown rather than inventing zero shipments', () => {
  const data = { sku: [], warehouse: [{ base: '郑州', code: 'W1', total: {} }], liveCharts: [] };
  const cache = new Map([
    [
      'orders.opened.warehouse',
      {
        rows: [
          { base: '郑州', warehouse: 'W1', day: '2026-11-30', known_quantity: 7, known_groups: 1 },
          { base: '郑州', warehouse: 'W1', day: '2026-11-29', known_quantity: 0, known_groups: 1 },
          { base: '郑州', warehouse: 'W1', day: null, known_quantity: null, known_groups: 0 },
        ],
      },
    ],
  ]);
  bindDocumentedPendingShortages(data, cache, '2026-11-30');
  assert.equal(data.warehouse[0].total.todayOpen, 7);
  assert.equal(data.warehouse[0].total.t1, 0);
  assert.ok(Number.isNaN(data.warehouse[0].total.t2));
  assert.equal(data.warehouse[0].documentedOpeningHistory.complete, false);
  assert.ok(data.liveCharts.includes('wd_trend'));
});
const now = Date.parse('2026-11-30T12:00:00+08:00');
const group = (id, quantity, deadline) => ({
  quantity: { sku: 'S1', base: '郑州', raw_short_qty: quantity },
  source: [
    {
      executeorderno: id,
      prapare_order_status: '备单中',
      plant_flag: '工厂',
      warehouseid: 'W1',
      lastbillingdate: deadline,
    },
  ],
});
const cache = new Map([
  [
    'stock.sku',
    {
      rows: [
        { base: '郑州', sku: 'S1', source_rows: 1, available_qty: 5, stock_date: '2026-11-29' },
      ],
    },
  ],
]);
test('document rows 25 through 30 subtract a shared inventory pool once and distinguish current time from the whole day and future five days', () => {
  const data = {
    sku: [{ pickup: '郑州', code: 'S1' }],
    documentedPendingGroups: [
      group('E1', 4, '2026-11-29 10:00:00'),
      group('E2', 3, '2026-11-30 18:00:00'),
      group('E3', 2, '2026-12-02 12:00:00'),
    ],
  };
  bindDocumentedPendingShortages(data, cache, '2026-11-30', now);
  assert.equal(data.sku[0].lackNow, 0);
  assert.equal(data.sku[0].lackToday, -2);
  assert.equal(data.sku[0].lack5d, -4);
  assert.equal(data.sku[0].lackAll, -4);
  assert.equal(data.sku[0].lackOrdersToday, 2);
  assert.equal(data.sku[0].lackOrders5d, 3);
});
test('missing deadlines block dated deficits without hiding known all-pending demand, and missing stock never becomes zero', () => {
  const data = {
    sku: [
      { pickup: '郑州', code: 'S1' },
      { pickup: '郑州', code: 'NO-STOCK' },
    ],
    documentedPendingGroups: [group('E1', 10, null)],
  };
  bindDocumentedPendingShortages(data, cache, '2026-11-30', now);
  assert.ok(Number.isNaN(data.sku[0].lackNow));
  assert.ok(Number.isNaN(data.sku[0].lackToday));
  assert.equal(data.sku[0].lackAll, -5);
  assert.ok(Number.isNaN(data.sku[1].lackAll));
});
test('branch demand uses its exact warehouse pool and does not consume the producing base inventory again', () => {
  const entry = group('E1', 10, '2026-11-29 10:00:00');
  entry.source[0].plant_flag = '分仓';
  const data = {
    sku: [
      { pickup: '郑州', code: 'S1' },
      {
        pickup: '分仓〔W1〕',
        code: 'S1',
        supplyEntityKind: 'warehouse',
        supplyWarehouseCode: 'W1',
      },
    ],
    documentedPendingGroups: [entry],
  };
  const rows = new Map([
    ...cache,
    [
      'supply.branch',
      { rows: [{ warehouse_code: 'W1', sku: 'S1', source_rows: 1, available: 3 }] },
    ],
  ]);
  bindDocumentedPendingShortages(data, rows, '2026-11-30', now);
  assert.ok(Number.isNaN(data.sku[0].lackNow));
  assert.equal(data.sku[1].lackNow, -7);
});

test('unobserved opening quantities remain unknown while a verified zero remains zero', () => {
  for (const [known, quantity] of [
    [0, null],
    [1, 0],
  ]) {
    const data = { baseProgress: [{ base: '合计', planEval: 100 }], sku: [] };
    const input = new Map([
      [
        'orders.opened',
        {
          rows: [
            {
              base: '郑州',
              quantity: null,
              known_quantity: quantity,
              source_groups: 1,
              known_groups: known,
            },
          ],
        },
      ],
    ]);
    bindDocumentedPendingShortages(data, input, '2026-12-01', now);
    assert.ok(Number.isNaN(data.baseProgress[0].natOpen));
    if (known) assert.equal(data.baseProgress[0].natOpenKnown, 0);
    else assert.ok(Number.isNaN(data.baseProgress[0].natOpenKnown));
  }
});
test('sales group aliases follow governed metrics instead of retaining legacy plan shipment values', () => {
  const region = {
    region: '大区',
    province: '省区',
    salesGroup: '销售组',
    orderTotal: 12,
    natShip: NaN,
    ship: 999,
    open: 999,
    unopened: 4,
  };
  const data = { sku: [], baseProgress: [], areaProgress: [region], documentedPendingGroups: [] };
  bindDocumentedPendingShortages(data, new Map(), '2026-12-01', now);
  assert.equal(region.order, 12);
  assert.ok(Number.isNaN(region.ship));
  assert.ok(!Number.isFinite(region.open));
  assert.equal(region.unopen, 4);
});
test('shipment subtotals do not invent zero when no source event is covered', () => {
  const data = {
    sku: [{ pickup: '郑州', code: 'S1' }],
    baseProgress: [{ base: '郑州', planEval: 100 }],
  };
  const cache = new Map([
    [
      'orders.shipment',
      {
        rows: [
          {
            base: '郑州',
            sku: 'S1',
            pool_kind: 'base',
            pool_code: '郑州',
            monthly: null,
            monthly_known: null,
            monthly_coverage: 0,
            recent: null,
            recent_known: null,
            recent_coverage: 0,
            source_groups: 2,
          },
        ],
      },
    ],
  ]);
  bindDocumentedPendingShortages(data, cache, '2026-12-01', now);
  assert.ok(Number.isNaN(data.baseProgress[0].natShipKnown));
  assert.ok(Number.isNaN(data.sku[0].avgShipRecentKnown));
});
test('received orders keep partial numerators out of rates and distinguish all received demand from pending-only demand', () => {
  const rows = new Map([
    ...cache,
    [
      'orders.received',
      {
        rows: [
          {
            base: '郑州',
            sku: 'S1',
            pool_kind: 'base',
            pool_code: '郑州',
            backup_qty: 20,
            known_backup_qty: 20,
            raw_demand: 12,
            raw_orders: 2,
            natural_ordered: null,
            natural_known_ordered: 15,
            reporting_ordered: 10,
            reporting_known_ordered: 10,
            source_groups: 3,
            natural_known_groups: 2,
            reporting_known_groups: 3,
          },
        ],
      },
    ],
    [
      'orders.opened',
      {
        rows: [
          { base: '郑州', quantity: null, known_quantity: 9, source_groups: 2, known_groups: 1 },
        ],
      },
    ],
  ]);
  const data = {
    baseProgress: [{ base: '合计', planEval: 100 }],
    sku: [{ pickup: '郑州', code: 'S1' }],
    documentedPendingGroups: [group('E1', 4, '2026-11-29 10:00:00')],
  };
  bindDocumentedPendingShortages(data, rows, '2026-11-30', now);
  assert.equal(data.baseProgress[0].orderTotal, 10);
  assert.equal(data.baseProgress[0].orderProg, 0.1);
  assert.ok(Number.isNaN(data.baseProgress[0].natOrderProg));
  assert.equal(data.baseProgress[0].naturalOrderedKnown, 15);
  assert.ok(Number.isNaN(data.baseProgress[0].natOpenProg));
  assert.equal(data.baseProgress[0].natOpenKnown, 9);
  assert.equal(data.sku[0].cumOrder, 20);
  assert.equal(data.sku[0].allOrderLack, -7);
  assert.equal(data.sku[0].lackAll, 0);
});

test('daily demand uses whole Shanghai days and adjusted demand while shortage uses unoccupied demand', () => {
  const entry = group('E1', 3, '2026-12-01 00:00:00');
  entry.quantity.adjusted_qty = 8;
  entry.source[0].cust_type = 'jxs';
  const current = group('E2', 2, '2026-11-30 23:59:59');
  current.quantity.adjusted_qty = 5;
  current.source[0].cust_type = 'nbkhwl';
  const data = { sku: [{ pickup: '郑州', code: 'S1' }], documentedPendingGroups: [entry, current] };
  bindDocumentedPendingShortages(data, cache, '2026-11-30', now);
  assert.equal(data.sku[0].demandToday, 5);
  assert.equal(data.sku[0].d1, 8);
  assert.equal(data.sku[0].d2, 0);
  assert.equal(data.sku[0].unopenDc, 5);
  assert.equal(data.sku[0].unopenSales, 0);
  assert.equal(data.sku[0].lackToday, 0);
});

test('thirty-day shipment averages use converted pieces and retain unknown default-pickup attribution', () => {
  const rows = new Map([
    ...cache,
    [
      'orders.shipment',
      {
        rows: [
          {
            base: '郑州',
            sku: 'S1',
            pool_kind: 'base',
            pool_code: '郑州',
            monthly: null,
            monthly_known: 9,
            monthly_coverage: 1,
            recent: 9,
            recent_known: 9,
            recent_coverage: 2,
            source_groups: 2,
          },
        ],
      },
    ],
    ['supply.pickup', { rows: [{ warehouse: 'W1', pickup: 'P1' }] }],
    [
      'stock.controls',
      { rows: [{ base: '郑州', warehouse: 'W1', warehouse_class: '01', sku: 'S1' }] },
    ],
    [
      'orders.shipment.default',
      {
        rows: [
          { sku: 'S1', pickup: 'P1', recent: 6, recent_known: 6, recent_coverage: 1 },
          { sku: 'S1', pickup: null, recent: null, recent_known: 1, recent_coverage: 1 },
        ],
      },
    ],
  ]);
  const data = {
    baseProgress: [{ base: '合计', planEval: 100 }],
    sku: [{ pickup: '郑州', code: 'S1' }],
  };
  bindDocumentedPendingShortages(data, rows, '2026-11-30', now);
  assert.equal(data.sku[0].avgShip30, 0.3);
  assert.equal(data.sku[0].avgShipDefaultKnown, 0.2);
  assert.ok(Number.isNaN(data.sku[0].avgShipDefault));
  assert.ok(Number.isNaN(data.baseProgress[0].natShipProg));
  assert.equal(data.baseProgress[0].natShipKnown, 9);
});
