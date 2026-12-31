import { productionAttainment } from 'dsh-agent-manage/mps-compute/production-attainment';
import { isBusinessDate, mpsBusinessDate } from './business-date.js';
import { createMpsQueryClient } from './mps-read.js';
import { canonicalBaseName } from './relations.js';

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const quantity = (value) => {
  if (value === null) return null;
  if (typeof value !== 'number' && !/^-?\d+(\.\d+)?$/.test(text(value))) return NaN;
  const number = Number(value);
  return Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : NaN;
};

export function attainmentCutoff(draft, month, snapshot) {
  const date = snapshot?.cutoff;
  const saved = draft.shipment?.calculationCutoff;
  return snapshot?.draftId === draft.id &&
    snapshot.month === draft.month &&
    snapshot.shipmentMonth === month &&
    snapshot.sourceKind === 'business' &&
    ['ok', 'ready', 'partial'].includes(snapshot.status) &&
    (!saved || date === saved) &&
    isBusinessDate(date) &&
    date.startsWith(month + '-') &&
    date <= mpsBusinessDate()
    ? date
    : null;
}

export async function readProductionAttainment(cutoff, signal) {
  const config = JSON.parse(document.getElementById('agent-sql-config').textContent);
  const id = 'facts.production-attainment';
  const definition = config.queries[id];
  const result = await createMpsQueryClient(config, { requireComplete: true }).readAll(
    id,
    {
      month: cutoff.slice(0, 7) + '-01',
      cutoff,
      page_size: definition.parameterSpec.gea_p98.maximum,
      offset: 0,
    },
    {
      signal,
      keyFields: definition.grain,
      requiredColumns: definition.columns,
      maxRows: 100000,
    },
  );
  return result.rows.map((row) => ({
    code: text(row.material_code),
    base: canonicalBaseName(row.belong_base),
    channel: text(row.channel_name),
    name: text(row.material_name),
    sourceDate: text(row.source_date),
    days: quantity(row.source_days),
    records: quantity(row.source_rows),
    inbound: quantity(row.inbound_qty),
    adjusted: quantity(row.adjusted_plan),
    original: quantity(row.original_plan),
  }));
}

export function scopedAttainment(cutoff, rows, products, { base, category, search }) {
  const term = search.trim().toLowerCase();
  if (!base && !category && !term) return productionAttainment(cutoff, rows);
  const matches = new Set();
  for (const product of products) {
    if (category && product['大类'] !== category) continue;
    if (
      term &&
      !['产品编码', '产品名称', '系列', '物料组'].some((field) =>
        text(product[field]).toLowerCase().includes(term),
      )
    )
      continue;
    matches.add(JSON.stringify([product['基地'] || '', product['产品编码']]));
  }
  const filtered = rows.filter((row) => {
    if (base && row.base !== base) return false;
    if (
      !category &&
      (!term || [row.code, row.name].some((value) => value.toLowerCase().includes(term)))
    )
      return true;
    return (
      matches.has(JSON.stringify([row.base, row.code])) ||
      matches.has(JSON.stringify(['', row.code]))
    );
  });
  return productionAttainment(cutoff, filtered);
}
