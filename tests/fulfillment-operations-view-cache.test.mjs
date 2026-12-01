import test from 'node:test';
import assert from 'node:assert/strict';
import { operationsViewInvalidations } from '../prototypes/inventory-orderfulfillment/operations-view-cache.mjs';
test('warehouse history and item details invalidate their dependent views without discarding unchanged overview tables', () => {
  assert.deepEqual(
    [...operationsViewInvalidations(new Set(['warehouse.stock', 'orders.opened.warehouse']))],
    ['base', 'warehouse'],
  );
  assert.deepEqual(
    [...operationsViewInvalidations(new Set(['production.future', 'product.attributes']))],
    ['item', 'shortage'],
  );
  assert.deepEqual([...operationsViewInvalidations(new Set(['plan.region']))], ['region']);
});
test('shared facts, node changes, unknown dependencies and time refresh invalidate every view', () => {
  for (const changes of [
    undefined,
    new Set(),
    new Set(['orders.facts']),
    new Set(['plan.nodes']),
    new Set(['new.dataset']),
  ])
    assert.equal(operationsViewInvalidations(changes).size, 7);
});
