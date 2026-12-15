import { festivalMapping } from './festival-demand.js';
import { readSourceTable } from './source-tables.js';
import { readShipmentHistory } from './facts.js';
import { mpsBusinessDate } from './business-date.js';
import { readFailureText } from './mps-read.js';

const windowKey = ({ start, end }) => JSON.stringify([start, end]);

export async function readFestivalHistory(month, basis, signal) {
  const source = await readSourceTable('festival-history', month, signal);
  const { selected } = festivalMapping(month, basis, source.rows);
  const windows = [...new Map((selected?.rows ?? []).map((row) => [windowKey(row), row])).values()];
  const reads = [];
  for (let offset = 0; offset < windows.length; offset += 4) {
    reads.push(
      ...(await Promise.all(
        windows.slice(offset, offset + 4).map(async ({ start, end }) => {
          try {
            if (end > mpsBusinessDate()) return { start, end, error: '节日实际区间尚未结束' };
            const result = await readShipmentHistory(start, end, signal);
            return {
              start,
              end,
              ...result,
              ...(result.metadata.partial ? { error: '节日区间发货读取不完整' } : {}),
              ...(result.metadata.configVersion !== source.metadata.configVersion
                ? { error: '节日映射与区间发货配置版本不一致' }
                : {}),
            };
          } catch (error) {
            signal.throwIfAborted();
            return { start, end, error: readFailureText(error) };
          }
        }),
      )),
    );
  }
  return { month, status: 'ready', rows: source.rows, windows: reads };
}
