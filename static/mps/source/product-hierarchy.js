import { canonicalBaseName } from './relations.js';

export const productColumns = [
  ['category', '产品大类', 84],
  ['group', '物料组编码', 100],
  ['groupName', '物料组名称', 152],
  ['code', '物料编码', 100],
  ['name', 'SAP品名', 192],
];

export const productWidth = productColumns.reduce((sum, [, , width]) => sum + width, 0);

export function productHeaders(h) {
  return productColumns.map(([key, label, width]) =>
    h('th', { key, scope: 'col', className: 'mps-product-field', style: { width } }, label),
  );
}

export function productCells(h, row) {
  return productColumns.map(([key]) => {
    const missing = key === 'groupName' && row?.group ? '名称未提供' : '';
    return h('td', { key, className: 'mps-product-field' }, row?.[key] || missing);
  });
}

export function materialGroupNames(products) {
  const names = new Map();
  const key = (base, category, group) => JSON.stringify([base, category, group]);
  for (const product of products ?? []) {
    const { 基地, 大类, 物料组, 物料组名称 } = product;
    if (!物料组 || !物料组名称) continue;
    for (const base of [canonicalBaseName(基地), null]) {
      const id = key(base, 大类, 物料组);
      if (!names.has(id)) names.set(id, new Set());
      names.get(id).add(物料组名称);
    }
  }
  return ({ base, category, group }) => {
    if (!group) return '';
    const values = base
      ? (names.get(key(canonicalBaseName(base), category, group)) ??
        names.get(key('', category, group)))
      : names.get(key(null, category, group));
    if (!values?.size) return '';
    return values.size === 1 ? values.values().next().value : '名称冲突';
  };
}

export function productTree(open, setOpen, searching) {
  const expanded = (branch, group) =>
    Boolean(searching) || (open.has(branch) && !open.get(branch).has(group));
  const toggle = (branch, group) =>
    setOpen((previous) => {
      const next = new Map(previous);
      if (group === undefined) {
        if (next.has(branch)) next.delete(branch);
        else next.set(branch, new Set());
      } else {
        const collapsed = new Set(next.get(branch));
        if (!collapsed.delete(group)) collapsed.add(group);
        next.set(branch, collapsed);
      }
      return next;
    });
  return { expanded, toggle };
}
