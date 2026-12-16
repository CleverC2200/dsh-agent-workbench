import sqlConfiguration from '../../../sql.config.json';
import { createAgentQueries } from '../../../../shared/agent-query';
import { agentSqlConfig } from '../../../../shared/sql-config';
import { forecast, forecastCalendar, productKey } from './turnover-forecast';

export async function readForecast(
  items: Parameters<typeof forecast>[0][],
  start: string,
  stock: string,
  signal: AbortSignal,
  execute?: Parameters<typeof createAgentQueries>[1],
) {
  const calendar = forecastCalendar(start);
  const config = agentSqlConfig(sqlConfiguration);
  const client = createAgentQueries(config, execute, { individualReads: !!execute });
  const read = async (id: string, values: Record<string, unknown>) => {
    const result = await client.read(id, values, {
      signal,
      requiredColumns: config.queries[id].resultColumns,
    });
    if (result.rows.length >= 200) throw Error('预测数据不完整');
    return result;
  };
  const plants: Record<string, string[]> = {
    郑州: ['3001'],
    华东: ['6001'],
    华南: ['7001'],
    西南: ['8001'],
    遂平: ['5001', '9001'],
  };
  const result = new Map<string, ReturnType<typeof forecast>>();
  const versions = new Set<string>();
  for (let offset = 0; offset < items.length; offset += 10) {
    signal.throwIfAborted();
    const batch = items.slice(offset, offset + 10);
    const bases = [...new Set(batch.map((r) => r.base))];
    const scope = {
      skus: [...new Set(batch.map((r) => r.sku))],
      pairs: batch.map(productKey),
    };
    if (bases.some((b) => !plants[b])) throw Error('未匹配预测工厂');
    const [plans, production, inbound] = await Promise.all([
      read('forecast.plan', {
        ...scope,
        months: [...new Set(calendar.map((d) => d.month))],
        bases,
        as_of: start.replaceAll('-', ''),
      }),
      read('forecast.production', {
        ...scope,
        plants: bases.flatMap((b) => plants[b]),
        days: calendar.map((d) => d.date.replaceAll('-', '')),
      }),
      read('forecast.inbound', {
        ...scope,
        stock_day: stock.replaceAll('-', ''),
      }),
    ]);
    for (const part of [plans, production, inbound]) versions.add(part.configVersion);
    if (versions.size !== 1) throw Error('预测配置已变更');
    for (const item of batch)
      result.set(
        productKey(item),
        forecast(item, calendar, plans.rows, production.rows, inbound.rows),
      );
  }
  return result;
}
