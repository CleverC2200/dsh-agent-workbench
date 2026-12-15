import test from 'node:test';
import assert from 'node:assert/strict';
import {
  documentedDailyDemand,
  documentedActiveOrderMonth,
  documentedOrderMonthWindow,
  documentedMonthlyOrderShould,
  documentedNaturalShould,
  documentedAssessmentSelection,
  documentedAssessmentQuantity,
  documentedOrderEligible,
  reconcileDocumentedDemand,
  documentedDeadlineSummary,
  documentedNextDeadline,
} from '../prototypes/inventory-orderfulfillment/operations-document-metrics.mjs';
test('cached projections refresh at the next Shanghai deadline rather than using unchanged plan nodes to hide time changes', () => {
  const now = Date.parse('2026-12-01T10:00:00+08:00');
  const entries = [
    {
      source: [
        { lastbillingdate: '2026-12-01 09:59:59' },
        { lastbillingdate: null },
        { lastbillingdate: '2026-12-01 10:00:01' },
      ],
    },
  ];
  assert.equal(documentedNextDeadline(entries, now), now + 1001);
  assert.equal(documentedNextDeadline(entries, now + 1002), Infinity);
});
test('deadline summaries retain known overdue amounts and keep mixed deadlines or organizations unresolved', () => {
  const make = (qty, times, scopeKnown = true) => ({
    quantity: { adjusted_qty: qty },
    source: times.map((lastbillingdate) => ({ lastbillingdate })),
    scopeKnown,
  });
  const result = documentedDeadlineSummary(
    [
      make(10, ['2026-11-30 09:00:00']),
      make(5, ['2026-12-02 09:00:00']),
      make(9, [null]),
      make(8, ['2026-11-30 09:00:00'], false),
      make(6, ['2026-11-30 09:00:00', '2026-12-02 09:00:00']),
    ],
    Date.parse('2026-12-01T10:00:00+08:00'),
  );
  assert.ok(Number.isNaN(result.overdue));
  assert.equal(result.overdueKnown, 10);
  assert.equal(result.notDueKnown, 5);
  assert.deepEqual(result.deadlineCoverage, { known: 2, unknown: 3, total: 5 });
});

test('confirmed virtual flag keeps null and zero but excludes only one and two', () => {
  for (const flag of [null, undefined, '', 0, '0', 3])
    assert.equal(documentedOrderEligible({ is_virtual: flag }), true);
  for (const flag of [1, 2, '1', '2'])
    assert.equal(documentedOrderEligible({ is_virtual: flag }), false);
  assert.equal(documentedOrderEligible({ is_short_transfer: '短拨' }), false);
});
test('logical demand sums distinct original source lines once and sums allocations across split executions', () => {
  const row = {
    cust_order_no: 'O1',
    cust_code: 'C1',
    material_code: 'S1',
    belong_base: '郑州',
    fromorderno: 'SOURCE1',
    fromorderlineno: '1',
    packingunitmain: 'CS',
    packingunitconvertrate: 10,
    adjust_order_qty: 10,
    pack_unitqty: 2,
    qtyallocated: 20,
  };
  const quantity = { order_no: 'O1', customer_code: 'C1', sku: 'S1', base: '郑州' };
  reconcileDocumentedDemand(
    [quantity],
    [
      row,
      { ...row, pack_unitqty: 3, qtyallocated: 30 },
      { ...row, fromorderlineno: '2', adjust_order_qty: 4, pack_unitqty: 1, qtyallocated: 10 },
    ],
  );
  assert.equal(quantity.adjusted_qty, 14);
  assert.equal(quantity.allocated_qty, 6);
  assert.equal(quantity.raw_short_qty, 8);
  const ambiguous = {
    order_no: 'O1',
    customer_code: 'C1',
    sku: 'S1',
    base: '郑州',
    adjusted_qty: null,
  };
  reconcileDocumentedDemand([ambiguous], [row, { ...row, adjust_order_qty: 11 }]);
  assert.equal(ambiguous.adjusted_qty, null);
});
test('confirmed row 49 uses 25%, 35%, 40% with ten-day first periods and the actual final period length', () => {
  assert.equal(documentedDailyDemand(1000, '2026-11-10'), 25);
  assert.equal(documentedDailyDemand(1000, '2026-11-11'), 35);
  assert.equal(documentedDailyDemand(1100, '2026-12-21'), 40);
  assert.equal(documentedDailyDemand(900, '2028-02-29'), 40);
  assert.equal(documentedDailyDemand(800, '2027-02-28'), 40);
  assert.equal(documentedDailyDemand(0, '2026-11-30'), 0);
  assert.ok(Number.isNaN(documentedDailyDemand(null, '2026-11-30')));
});
test('current order month advances on the final three days while an explicitly selected historical month retains its window', () => {
  assert.equal(documentedActiveOrderMonth('2026-11-27', '2026-11-01'), '2026-11-01');
  assert.equal(documentedActiveOrderMonth('2026-11-28', '2026-11-01'), '2026-12-01');
  assert.equal(documentedActiveOrderMonth('2026-12-31', '2026-12-01'), '2027-01-01');
  assert.equal(documentedActiveOrderMonth('2028-02-27', '2028-02-01'), '2028-03-01');
  assert.equal(documentedActiveOrderMonth('2026-11-30', '2026-10-01'), '2026-10-01');
  assert.deepEqual(
    documentedOrderMonthWindow(documentedActiveOrderMonth('2026-11-30', '2026-11-01')),
    { start: '2026-11-28', endExclusive: '2026-12-29' },
  );
});
test('document row 3 reads the dictionary node values and moves to next-month initial after the rolling boundary', () => {
  const nodes = [
    ['<=初版', 16],
    ['<=纠偏', 21],
    ['<=滚动', 28],
  ].map(([series, series_sort]) => ({ product_item: '节点', series, series_sort }));
  assert.equal(documentedAssessmentSelection(nodes, '2026-11-16').version, 'initial');
  assert.equal(documentedAssessmentSelection(nodes, '2026-11-17').version, 'adjusted');
  assert.equal(documentedAssessmentSelection(nodes, '2026-11-22').version, 'rolling');
  assert.deepEqual(documentedAssessmentSelection(nodes, '2026-12-30'), {
    version: 'next_initial',
    month: '2027-01-01',
    cutoffs: [16, 21, 28],
  });
  const moved = nodes.map((row) => ({ ...row, series_sort: Number(row.series_sort) + 1 }));
  assert.equal(documentedAssessmentSelection(moved, '2026-11-17').version, 'initial');
  assert.equal(documentedAssessmentSelection([...nodes, nodes[0]], '2026-11-30'), null);
  assert.equal(documentedAssessmentSelection(nodes.slice(1), '2026-11-30'), null);
  assert.equal(
    documentedAssessmentQuantity(
      { source_rows: 1, next_sales_plan: 100, next_transfer_plan: 20 },
      documentedAssessmentSelection(nodes, '2026-11-30'),
    ),
    120,
  );
  assert.ok(
    Number.isNaN(
      documentedAssessmentQuantity(
        { source_rows: 1, next_sales_plan: 100, next_transfer_plan: null },
        documentedAssessmentSelection(nodes, '2026-11-30'),
      ),
    ),
  );
  assert.ok(
    Number.isNaN(
      documentedAssessmentQuantity(
        { source_rows: 2, next_sales_plan: 100, next_transfer_plan: 20 },
        documentedAssessmentSelection(nodes, '2026-11-30'),
      ),
    ),
  );
});
test('document row 4 assigns exactly the final three calendar days to the following order month', () => {
  assert.deepEqual(documentedOrderMonthWindow('2026-11-01'), {
    start: '2026-10-29',
    endExclusive: '2026-11-28',
  });
  assert.deepEqual(documentedOrderMonthWindow('2027-01-01'), {
    start: '2026-12-29',
    endExclusive: '2027-01-29',
  });
  assert.deepEqual(documentedOrderMonthWindow('2028-03-01'), {
    start: '2028-02-27',
    endExclusive: '2028-03-29',
  });
  assert.equal(documentedOrderMonthWindow('2026-13'), null);
});
test('document rows 8, 11 and 14 keep their distinct calendar formulas at month boundaries', () => {
  assert.deepEqual(documentedNaturalShould('2026-11-30'), {
    order: 1,
    open: 29 / 30,
    ship: 29 / 30,
  });
  assert.deepEqual(documentedNaturalShould('2026-12-01'), {
    order: 1 / 31,
    open: 0,
    ship: 30 / 31,
  });
  assert.deepEqual(documentedNaturalShould('2028-02-29'), {
    order: 1,
    open: 28 / 29,
    ship: 28 / 29,
  });
  assert.ok(Object.values(documentedNaturalShould('2026-02-30')).every(Number.isNaN));
});
test('document row 5 uses the following month day count during the final three days without a fixed cutoff day', () => {
  assert.equal(documentedMonthlyOrderShould('2026-11-27', '2026-11-01'), 1);
  assert.equal(documentedMonthlyOrderShould('2026-11-28', '2026-11-01'), 1 / 31);
  assert.equal(documentedMonthlyOrderShould('2026-11-30', '2026-11-01'), 3 / 31);
  assert.equal(documentedMonthlyOrderShould('2026-12-31', '2026-12-01'), 3 / 31);
  assert.equal(documentedMonthlyOrderShould('2028-02-29', '2028-02-01'), 3 / 31);
  assert.equal(documentedMonthlyOrderShould('2026-11-30', '2026-10-01'), 1);
  assert.ok(Number.isNaN(documentedMonthlyOrderShould('2026-02-30', '2026-02-01')));
});
