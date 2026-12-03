const views = ['overview', 'base', 'region', 'unopen', 'item', 'shortage', 'warehouse'];
const scopes = {
  'orders.opened.item': ['item'],
  'plan.region': ['region'],
  'orders.received.region': ['region'],
  'orders.pending': ['overview', 'base', 'unopen'],
  'orders.age': ['overview', 'base', 'unopen'],
  'warehouse.stock': ['base', 'warehouse'],
  'warehouse.stage': ['warehouse'],
  'orders.opened.warehouse': ['warehouse'],
};
for (const dataset of [
  'plan.item',
  'plan.sku',
  'sku.attributes',
  'product.attributes',
  'product.master.attributes',
  'supply.oem.stock',
  'orders.shipment.default',
  'supply.pickup',
  'stock.age',
  'product.unit.factors',
  'production.future',
])
  scopes[dataset] = ['item', 'shortage'];
export function operationsViewInvalidations(datasets) {
  if (!datasets?.size) return new Set(views);
  const result = new Set();
  for (const dataset of datasets) {
    if (!scopes[dataset]) return new Set(views);
    for (const view of scopes[dataset]) result.add(view);
  }
  return result;
}
