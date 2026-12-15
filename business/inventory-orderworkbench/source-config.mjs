import { addWorkbenchSummaryQueries } from './summary-queries.mjs';
import { addWorkbenchQueries } from './queries.mjs';
import { bindPlanPolicy, publishedPlanPolicyQuery } from './plan-policy.mjs';
export function orderWorkbenchSourceConfig(source, includeMaterial = false) {
  const names = ['orders', 'orders-month', 'shippable'];
  const bindings = Object.fromEntries(
    names.map((name) => [name, source.workspaceSummaryBindings[name]]),
  );
  const ids = new Set(['source.stock-date']);
  for (const binding of Object.values(bindings)) {
    ids.add(binding.queryId);
    ids.add(source.queries[binding.queryId].pagination.countQuery);
  }
  const policySource = source.planVersionPolicy
    ? source
    : {
        ...source,
        planVersionPolicy: { queryId: 'workbench.plan-policy' },
        queries: { ...source.queries, 'workbench.plan-policy': publishedPlanPolicyQuery },
      };
  return bindPlanPolicy(
    addWorkbenchSummaryQueries(
      addWorkbenchQueries(
        {
          schemaVersion: source.schemaVersion,
          agentId: 'inventory-orderworkbench',
          label: '订单工作台',
          source: source.source,
          templates: {},
          queries: Object.fromEntries([...ids].map((id) => [id, source.queries[id]])),
          workspaceBindings: bindings,
          workspaceSummaryBindings: bindings,
        },
        includeMaterial,
      ),
      includeMaterial,
    ),
    policySource,
  );
}

export function withOrderStockQueries(config) {
  const order = orderWorkbenchSourceConfig(config, true);
  const id = 'workbench.stock.summary.packets';
  return {
    ...config,
    orderStockShippable: true,
    workspaceSourceOverrides: {
      ...config.workspaceSourceOverrides,
      shippable: {
        ...config.workspaceSourceOverrides?.shippable,
        label: '基地现存库存与计划日均需求',
        note: '沿用订单工作台的现存库存、快照选版和计划日均需求口径。缺有效分母时显示为空。',
      },
    },
    queries: {
      ...config.queries,
      'workbench.stock.summary': order.queries['workbench.stock.summary'],
      [id]: order.queries[id],
      [id + '.count']: order.queries[id + '.count'],
    },
  };
}
