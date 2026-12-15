import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDocumentedItemOpenings } from '../prototypes/inventory-orderfulfillment/operations-item-data.mjs';

test('item openings retain confirmed subtotals without converting incomplete events or transfers into complete sales progress', () => {
  const data = { dailyItem: [] };
  const cache = new Map([
    [
      'orders.opened.item',
      {
        rows: [
          {
            item: '水饺',
            flow: 'sales',
            quantity: null,
            known_quantity: 20,
            known_groups: 2,
            source_groups: 3,
          },
          {
            item: '水饺',
            flow: 'transfer',
            quantity: 99,
            known_quantity: 99,
            known_groups: 1,
            source_groups: 1,
          },
          {
            item: '汤圆',
            flow: 'sales',
            quantity: 0,
            known_quantity: 0,
            known_groups: 1,
            source_groups: 1,
          },
          {
            item: null,
            flow: 'sales',
            quantity: 5,
            known_quantity: 5,
            known_groups: 1,
            source_groups: 1,
          },
        ],
      },
    ],
  ]);
  bindDocumentedItemOpenings(data, cache, '2026-12-03');
  assert.equal(data.itemOpenings.水饺.knownQuantity, 20);
  assert.equal(data.itemOpenings.水饺.unresolvedGroups, 1);
  assert.ok(Number.isNaN(data.itemOpenings.水饺.quantity));
  assert.equal(data.itemOpenings.汤圆.knownQuantity, 0);
  assert.ok(Number.isNaN(data.itemOpenings.汤圆.quantity));
  assert.ok(Number.isNaN(data.itemOpenings.休闲.knownQuantity));
  assert.equal(data.dailyItem.find((row) => row.metric === '应报单进度').vals[0], 6 / 31);
});

test('complete item openings remain exact while missing input and repeated projections do not invent or retain old events', () => {
  const data = { dailyItem: [] };
  bindDocumentedItemOpenings(
    data,
    new Map([
      [
        'orders.opened.item',
        {
          rows: [
            {
              item: '水饺',
              flow: 'sales',
              quantity: 12,
              known_quantity: 12,
              known_groups: 1,
              source_groups: 1,
            },
          ],
        },
      ],
    ]),
    '2026-12-03',
  );
  assert.equal(data.dailyItem.find((row) => row.metric === '累计开单量').vals[1], 12);
  bindDocumentedItemOpenings(data, new Map(), '2026-12-03');
  assert.equal(data.dailyItem.filter((row) => row.metric === '应报单进度').length, 1);
  assert.equal(
    data.dailyItem.some((row) => row.metric === '累计开单量'),
    false,
  );
  assert.deepEqual(data.itemOpenings, {});
});
