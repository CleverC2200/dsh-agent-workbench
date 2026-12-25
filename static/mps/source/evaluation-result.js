export function evaluationResult({ plan, categoryComputation }) {
  const strings = new Map();
  const missing = new Map();
  const months = new Map();
  const windows = new WeakSet();
  const list = (items) => {
    if (!Array.isArray(items) || !items.every((item) => typeof item === 'string')) return items;
    const key = JSON.stringify(items);
    const known = strings.get(key);
    if (known) return known;
    strings.set(key, items);
    return items;
  };
  const history = (entries) => {
    if (!entries || windows.has(entries)) return;
    windows.add(entries);
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      item.reasons = list(item.reasons);
      const id = JSON.stringify(item);
      const known = months.get(id);
      if (
        known &&
        Object.keys(item).every((k) => Object.hasOwn(known, k) && Object.is(item[k], known[k])) &&
        Object.keys(known).length === Object.keys(item).length
      )
        entries[i] = known;
      else if (!known) months.set(id, item);
    }
  };
  const share = (rows) => {
    for (const row of rows ?? []) {
      history(row.historyAudit?.months);
      if (
        row.missing &&
        Object.values(row.missing).every(
          (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
        )
      ) {
        const key = JSON.stringify(row.missing);
        const known = missing.get(key);
        if (known) row.missing = known;
        else missing.set(key, row.missing);
      }
      for (const field of [
        'reportMissing',
        'planMissing',
        'candidateResources',
        'supplyTags',
        'reportIssueKinds',
        'coefficientFallback',
        'layerMissing',
        'resourceIds',
      ]) {
        if (row[field]) row[field] = list(row[field]);
      }
    }
  };
  share(plan.rows);
  share(plan.capacityReport?.productDetails);
  return { plan, categoryComputation: { festival: categoryComputation?.festival } };
}
