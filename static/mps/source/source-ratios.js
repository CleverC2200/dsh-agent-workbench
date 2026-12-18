const groupKey = ({ category, group }) => JSON.stringify([category, group]);
const validShare = (value) => value !== null && value >= 0 && value <= 1;

export function seriesRatios(rows, productsByCode, direct, readShare) {
  const existing = new Set(direct.filter((row) => row.kind !== 'base').map(groupKey));
  const parents = Map.groupBy(
    rows.filter((row) => row.维度类型 === '大类+物料组' && row.物料组名称),
    (row) => row.物料组名称,
  );
  const byCode = Map.groupBy(
    rows.filter((row) => row.维度类型 === '物料组+产品' && row.产品编码),
    (row) => row.产品编码,
  );
  const members = [];
  for (const [code, entries] of byCode) {
    if (entries.length !== 1) continue;
    const [row] = entries;
    const series = row.物料组名称;
    const groups = parents.get(series);
    const products = productsByCode.get(code);
    if (!products?.length || groups?.length !== 1) continue;
    const category = groups[0].大类;
    const group = products[0].物料组;
    if (!category || !group || existing.has(groupKey({ category, group }))) continue;
    if (
      !products.every(
        (product) =>
          product.系列 === series && product.大类 === category && product.物料组 === group,
      )
    )
      continue;
    const parent = readShare(groups[0]);
    const child = readShare(row);
    if (!validShare(parent) || !validShare(child)) continue;
    members.push({ category, group, code, weight: parent * child });
  }
  const ratios = [];
  for (const entries of Map.groupBy(members, groupKey).values()) {
    const { category, group } = entries[0];
    const total = entries.reduce((sum, row) => sum + row.weight, 0);
    if (total > 1 + entries.length * 5e-8) continue;
    ratios.push({ category, group, kind: 'group', share: Math.min(1, total) });
    for (const { code, weight } of entries)
      ratios.push({ category, group, kind: 'sku', code, share: total > 0 ? weight / total : 0 });
  }
  return ratios;
}
