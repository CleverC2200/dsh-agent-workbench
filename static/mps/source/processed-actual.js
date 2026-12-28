import { isCalendarMonthEnd } from './business-date.js';
import { canonicalBaseName } from './relations.js';

export function factoryShipmentScope(draft, snapshot, month, generation, closed) {
  if (
    !closed ||
    snapshot?.sourceKind !== 'business' ||
    snapshot.draftId !== draft.id ||
    snapshot.month !== draft.month ||
    snapshot.scopeGeneration !== generation ||
    snapshot.shipmentMonth !== month ||
    !snapshot.cutoff?.startsWith(month + '-') ||
    !isCalendarMonthEnd(snapshot.cutoff) ||
    (draft.shipment?.calculationCutoff && draft.shipment.calculationCutoff !== snapshot.cutoff) ||
    !['ok', 'partial'].includes(snapshot.status)
  )
    return null;
  return JSON.stringify([
    draft.id,
    draft.month,
    month,
    generation,
    snapshot.cutoff,
    snapshot.metadata?.configVersion,
  ]);
}

const shipmentKey = (base, code) => JSON.stringify([canonicalBaseName(base), code?.trim()]);
export function factoryShipmentTotals(rows) {
  if (!rows.length) throw Error('工厂仓未返回当月发货记录');
  const byProduct = new Map();
  let national = 0;
  for (const row of rows) {
    const raw = row.factory_qty;
    const units = Math.round(Number(raw) * 1000);
    if (
      !['number', 'string'].includes(typeof raw) ||
      !String(raw).trim() ||
      !Number.isSafeInteger(units)
    )
      throw Error('工厂仓含赠品发货数量不完整');
    national += units;
    const key = shipmentKey(row.belong_base, row.material_code);
    byProduct.set(key, (byProduct.get(key) ?? 0) + units);
  }
  if (!Number.isSafeInteger(national)) throw Error('全国发货数量超出可靠范围');
  return {
    national: national / 1000,
    total(products) {
      const keys = new Set(products.map((row) => shipmentKey(row.base, row.code)));
      let units = 0;
      for (const key of keys) units += byProduct.get(key) ?? 0;
      return units / 1000;
    },
  };
}
