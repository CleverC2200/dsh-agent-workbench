import { mpsLocalDraftSchema } from '../../../src/mps-local-draft.ts';
import { emptyAdjustments, quantityAdjustmentKey } from './local-draft.js';

export const demandImportKey = ({ month, base, code }) => JSON.stringify([month, base, code]);

export function demandImportTargets(rows) {
  const targets = new Map();
  const national = new Map();
  for (const row of rows) {
    const key = demandImportKey(row);
    const { month, code, group, category, systemDemand } = row;
    const totalKey = demandImportKey({ month, code, base: '全国' });
    const duplicate = targets.has(key) || row.base === '全国';
    targets.set(key, duplicate ? null : row);
    if (duplicate) {
      national.set(totalKey, null);
    } else if (!national.has(totalKey)) {
      national.set(totalKey, { month, code, group, category, systemDemand, base: '全国' });
    } else {
      const total = national.get(totalKey);
      if (!total || row.group !== total.group || row.category !== total.category)
        national.set(totalKey, null);
      else
        total.systemDemand =
          total.systemDemand == null || row.systemDemand == null
            ? null
            : total.systemDemand + row.systemDemand;
    }
  }
  for (const [key, row] of national) targets.set(key, row);
  return targets;
}

export function applyDemandImports(draft, entries) {
  const imports = new Map((draft.demandImports ?? []).map((row) => [demandImportKey(row), row]));
  const adjustments = draft.adjustments ?? emptyAdjustments();
  const history = [...adjustments.history];
  const at = new Date().toISOString();
  for (const { meta, value, reason } of entries) {
    const { month, base, code, category, group, systemValue } = meta;
    imports.set(demandImportKey(meta), { month, base, code, category, group, quantity: value, at });
    history.push({
      kind: 'quantities',
      action: 'import',
      key: quantityAdjustmentKey(meta),
      systemValue: systemValue ?? null,
      value,
      reason: reason || '仅作对比',
      at,
    });
  }
  const demandImports = [...imports.values()];
  if (!mpsLocalDraftSchema.shape.demandImports.safeParse(demandImports).success)
    throw Error('导入记录超出本地草稿可保存范围，未应用本次导入。');
  const next = { ...adjustments, history };
  if (!mpsLocalDraftSchema.shape.adjustments.safeParse(next).success)
    throw Error('完整历史超出本地草稿可保存范围，未应用本次导入。');
  return { demandImports, adjustments: next };
}

export function createDemandComparison(imports = []) {
  const quantities = new Map(imports.map((row) => [demandImportKey(row), row.quantity]));
  return (rows, national) => {
    if (!quantities.size || !rows.length) return { imported: null, deviation: null, coverage: '' };
    let count = 0;
    let imported = 0;
    let deviation = null;
    const groups = national
      ? Map.groupBy(rows, ({ month, code }) => demandImportKey({ month, code, base: '全国' }))
      : null;
    const compare = (row, system) => {
      const quantity = quantities.get(demandImportKey(row));
      if (quantity == null) return;
      count++;
      imported += quantity;
      if (system != null) deviation = (deviation ?? 0) + quantity - system;
    };
    if (groups) {
      for (const items of groups.values()) {
        const system = items.every((row) => row.systemDemand != null)
          ? items.reduce((sum, row) => sum + row.systemDemand, 0)
          : null;
        compare({ month: items[0].month, base: '全国', code: items[0].code }, system);
      }
    } else {
      for (const row of rows) compare(row, row.systemDemand);
    }
    const size = groups?.size ?? rows.length;
    return {
      imported: count ? imported : null,
      deviation,
      coverage: count && count < size ? `${count}/${size}项已导入` : '',
    };
  };
}
