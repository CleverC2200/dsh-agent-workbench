import type { AgentSqlConfig } from './sql-config';
import { inventoryCacheTtl } from './inventory-cache-policy';
import { configuredQueryFreshAfter, configuredQueryIdentity } from './query-cache';

type Plan = { month: string; inventory_version: string };
type SavedPlan = { config: AgentSqlConfig; key: string; expiresAt: number; plan: Plan };
const plans = new WeakMap<object, SavedPlan>();

export function publishedBasePlan(
  config: AgentSqlConfig,
  execution?: object,
  freshAfter = configuredQueryFreshAfter(),
) {
  const scope = execution ?? config;
  const identity = configuredQueryIdentity();
  const keyFor = (batch: string) => JSON.stringify([identity, freshAfter, batch]);
  return {
    get(batch: string) {
      const cached = plans.get(scope);
      if (
        cached?.config === config &&
        cached.key === keyFor(batch) &&
        Date.now() < cached.expiresAt
      )
        return cached.plan;
    },
    remember(batch: string, rows: Record<string, any>[]) {
      const row = rows[0];
      if (
        rows.length !== 1 ||
        !/^20\d{2}-(0[1-9]|1[0-2])-01$/.test(row.month) ||
        !['月初', '纠偏', '滚动'].includes(row.inventory_version)
      )
        return;
      const plan = { month: row.month, inventory_version: row.inventory_version };
      if (identity === configuredQueryIdentity() && freshAfter === configuredQueryFreshAfter())
        plans.set(scope, {
          config,
          key: keyFor(batch),
          expiresAt: Date.now() + inventoryCacheTtl(config.agentId),
          plan,
        });
      return plan;
    },
  };
}
