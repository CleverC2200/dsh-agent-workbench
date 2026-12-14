import sqlConfiguration from '../../../sql.config.json';
import { createAgentQueries } from '../../../../shared/agent-query';
import { agentSqlConfig } from '../../../../shared/sql-config';
import { forecast, forecastCalendar, productKey } from './turnover-forecast';

export async function readForecast(
  items: Parameters<typeof forecast>[0][],
  start: string,
  stock: string,
  signal: AbortSignal,
) {
  const calendar = forecastCalendar(start);
  const config = agentSqlConfig(sqlConfiguration);
  const client = createAgentQueries(config);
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
  const bases = [...new Set(items.map((r) => r.base))];
  const scope = {
    skus: [...new Set(items.map((r) => r.sku))],
    pairs: items.map(productKey),
  };
  if (items.length > 17 || bases.some((b) => !plants[b])) throw Error('未匹配预测工厂');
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
  if (new Set([plans, production, inbound].map((r) => r.configVersion)).size !== 1)
    throw Error('预测配置已变更');
  return new Map(
    items.map((item) => [
      productKey(item),
      forecast(item, calendar, plans.rows, production.rows, inbound.rows),
    ]),
  );
}
