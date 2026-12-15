import type { AgentSqlConfig } from './sql-config';

export async function historicalChainStock(
  config: AgentSqlConfig,
  read: (id: string, values: Record<string, unknown>, options: any) => Promise<any>,
  asOf: string,
  signal: AbortSignal,
) {
  const exactId = 'overview.stock-on-day';
  const fetchRows = (id: string, values: Record<string, unknown>) =>
    read(id, values, {
      signal,
      requiredColumns: config.queries[id].resultColumns,
    });
  const exact = await fetchRows(exactId, { as_of: asOf });
  const checkVersion = (result: any) => {
    if (result.configVersion !== exact.configVersion)
      throw Object.assign(Error('读取期间配置发生变化，请刷新'), {
        code: 'QUERY_CONFIG_CHANGED',
      });
  };
  const layers = [
    { name: '基地', date: 'source.health-date', quantity: 'health.inventory' },
    {
      name: '分仓',
      date: 'source.branch-stock-date',
      quantity: 'branch-health.inventory',
    },
  ];
  const rows = await Promise.all(
    layers.map(async (layer) => {
      const match = exact.rows.find((row: any) => row.location_type === layer.name);
      if (match) return match;
      const latest = await fetchRows(layer.date, { as_of: asOf });
      checkVersion(latest);
      const day = latest.rows[0]?.day?.slice(0, 10);
      if (!day) return;
      const parsed = new Date(day + 'T00:00:00Z');
      if (
        !Number.isFinite(parsed.valueOf()) ||
        parsed.toISOString().slice(0, 10) !== day ||
        day > asOf
      )
        throw Object.assign(Error('库存快照日期无效'), {
          code: 'INVALID_SOURCE_DATE',
        });
      const quantities = await fetchRows(
        layer.quantity,
        layer.name === '分仓' ? { stat_date: day, warehouse_code: '' } : { stat_date: day },
      );
      checkVersion(quantities);
      if (quantities.rows.length !== 1)
        throw Object.assign(Error('库存汇总不完整'), {
          code: 'RESULT_INCOMPLETE',
        });
      return {
        ...quantities.rows[0],
        location_type: layer.name,
        snapshot_date: day,
      };
    }),
  );
  return { ...exact, rows: rows.filter(Boolean) };
}
