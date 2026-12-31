import { canonicalBaseName } from './relations.js';

export function skuHierarchy(h, { category, group, groupName }) {
  const materialGroup = group ? `${group} · ${groupName || '名称未提供'}` : '物料组未提供';
  return h('span', { className: 'mps-sku-path' }, `${category || '大类未提供'} / ${materialGroup}`);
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
