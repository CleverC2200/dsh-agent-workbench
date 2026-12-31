const clean = (value) => (typeof value === 'string' ? value.trim() : '');

export function oemSeries(row) {
  const series = clean(row.series).normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  return series.startsWith('自产+OEM')
    ? 'dual'
    : series.startsWith('OEM')
      ? 'oem'
      : series
        ? 'other'
        : null;
}

export function oemCapacity(row) {
  return (
    clean(row.belong_base) === 'OEM' ||
    clean(row.workshop ?? row.production_unit) === 'OEM代工' ||
    clean(row.tunnel_no) === 'OEM' ||
    clean(row.production_category) === 'OEM'
  );
}

export function resolveOemSources(snapshot, capacities, odmCodes) {
  const kinds = new Map();
  function record(row, kind) {
    const code = clean(row.material_code);
    if (!code) return;
    if (!kinds.has(code)) kinds.set(code, new Set());
    kinds.get(code).add(kind);
  }
  for (const row of snapshot.rows) {
    const kind = oemSeries(row);
    if (kind) record(row, kind);
  }
  for (const row of capacities) {
    if (oemCapacity(row)) record(row, 'capacity');
  }
  const internal = new Set(
    capacities.filter((row) => !oemCapacity(row)).map((row) => clean(row.material_code)),
  );
  return [...kinds].flatMap(([code, labels]) => {
    if (labels.size === 1 && labels.has('other')) return [];
    const pending = (reason) => [{ code, kind: 'pending', reason }];
    if (odmCodes.has(code)) return pending('OEM与ODM标识重叠');
    if (labels.has('other') || (labels.has('dual') && labels.has('oem')))
      return pending('同一SKU的供给系列不一致');
    if (labels.has('oem') && internal.has(code))
      return pending('OEM系列另有自产隧道，未标明自产+OEM');
    return [{ code, kind: labels.has('dual') || internal.has(code) ? 'dual' : 'oem' }];
  });
}
