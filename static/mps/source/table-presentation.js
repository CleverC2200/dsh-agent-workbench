import { canonicalBaseName, skuTagIndex } from './relations.js';

export const businessCategories = [
  '水饺',
  '汤圆',
  '面点',
  '休闲',
  '饼类',
  '馄饨',
  '蒸煎饺',
  '火锅料',
  '鸡调理',
];
export const businessBases = ['郑州', '西南', '华东', '华南', '遂平'];
const fields = {
  base: ['base', '基地', '目标基地', '源基地', 'target_base', 'belong_base'],
  category: ['category', '大类', '负责品项', '产品分类', 'responsible_item'],
  group: ['group', '物料组', '物料组编码', 'product_item'],
  code: ['code', 'SKU', '产品编码', '物料编码', 'material_code'],
  name: ['name', '产品名称', '物料名称', 'material_name'],
  groupName: ['groupName', '物料组名称', 'product_item_name'],
  month: ['month', '月份', '需求月份'],
};
export const isSkuColumn = (column) => fields.code.includes(column);
export function productColumn(column) {
  if (isSkuColumn(column)) return 'code';
  if (fields.name.includes(column)) return 'name';
}
export function searchProducts(rows, search) {
  const term = search.trim().toLocaleLowerCase();
  if (!term) return rows;
  return rows.filter((row) =>
    [
      value(row, 'code'),
      value(row, 'name'),
      row['源产品名称'],
      row['当前产品编码'],
      row['维度值'],
    ].some((field) =>
      String(field ?? '')
        .toLocaleLowerCase()
        .includes(term),
    ),
  );
}
export function productSearch(h, search, update, label = '搜索产品编码或名称', hint = '') {
  return h(
    'search',
    { className: 'mps-product-search', 'aria-label': label },
    h('input', {
      type: 'search',
      value: search,
      'aria-label': label,
      placeholder: label,
      onChange: (event) => update(event.target.value),
    }),
    search && h('button', { type: 'button', onClick: () => update('') }, '清空搜索'),
    hint && h('span', { role: 'status' }, hint),
  );
}
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const value = (row, field) => {
  for (const name of fields[field]) {
    const result = text(row?.[name]);
    if (result) return result;
  }
  return '';
};
const collator = new Intl.Collator('zh-CN');
const defaultDimensions = ['base', 'category', 'group', 'code', 'month'];
const ranks = {
  base: new Map(businessBases.map((name, index) => [name, index])),
  category: new Map(businessCategories.map((name, index) => [name, index])),
};
const rank = (field, item) => ranks[field]?.get(item) ?? ranks[field]?.size ?? 0;
export function compareBusinessValues(field, left, right) {
  const a = field === 'base' ? canonicalBaseName(left) : left;
  const b = field === 'base' ? canonicalBaseName(right) : right;
  if (a === b) return 0;
  return rank(field, a) - rank(field, b) || collator.compare(a, b);
}
export function compareBusinessRows(left, right, dimensions = defaultDimensions) {
  for (const field of dimensions) {
    const result = compareBusinessValues(field, value(left, field), value(right, field));
    if (result) return result;
  }
  return 0;
}
export function sortBusinessRows(rows, dimensions = defaultDimensions, identity = (row) => row) {
  const entries = rows.map((row) => {
    const source = identity(row);
    return {
      row,
      values: dimensions.map((field) => {
        const item = value(source, field);
        const normalized = field === 'base' ? canonicalBaseName(item) : item;
        return { text: normalized, rank: rank(field, normalized) };
      }),
    };
  });
  entries.sort((left, right) => {
    for (let index = 0; index < dimensions.length; index++) {
      const a = left.values[index];
      const b = right.values[index];
      if (a.text === b.text) continue;
      const result = a.rank - b.rank || collator.compare(a.text, b.text);
      if (result) return result;
    }
    return 0;
  });
  return entries.map((entry) => entry.row);
}
export function orderedTableEntries(columns, rows) {
  const entries = rows.map((row, index) => ({ row, index }));
  if (columns.includes('粒度')) return entries;
  const normalized = (row) =>
    Array.isArray(row)
      ? Object.fromEntries(columns.map((column, index) => [column, row[index]]))
      : row;
  const ordered = sortBusinessRows(entries, defaultDimensions, (entry) => normalized(entry.row));
  const national = [];
  const others = [];
  for (const entry of ordered)
    (['全国', '当前范围合计'].includes(value(normalized(entry.row), 'category'))
      ? national
      : others
    ).push(entry);
  return [...national, ...others];
}
const contexts = new WeakMap();
export function createTablePresentation(react) {
  if (contexts.has(react)) return contexts.get(react);
  const Context = react.createContext(() => '');
  const h = react.createElement;
  function Provider({ draft, relations, children }) {
    const transfers = relations?.sources?.transfers;
    const resolve = react.useMemo(() => {
      const { delistedSources } = skuTagIndex(draft.productRaw, transfers);
      const delisted = (item) =>
        delistedSources.has(
          JSON.stringify([canonicalBaseName(value(item, 'base')), value(item, 'code')]),
        );
      const records = new Map();
      const add = (row) => {
        const code = value(row, 'code');
        if (!code) return;
        if (!records.has(code)) records.set(code, []);
        records.get(code).push(row);
      };
      for (const row of draft.products ?? []) add(row);
      for (const row of draft.productRaw ?? []) add(row);
      return (row, participants) => {
        const code = value(row, 'code');
        const base = value(row, 'base');
        const bases = participants
          ? new Set(participants.map((item) => canonicalBaseName(value(item, 'base'))))
          : base
            ? new Set([canonicalBaseName(base)])
            : null;
        const candidates = (records.get(code) ?? []).filter(
          (item) =>
            !bases || !value(item, 'base') || bases.has(canonicalBaseName(value(item, 'base'))),
        );
        if (!candidates.length) return '';
        if (candidates.some((item) => text(item.transfer_tag) === '新品' && !delisted(item)))
          return '新品';
        if (candidates.some((item) => delisted(item) || text(item.transfer_tag) === '下市'))
          return '下市';
        if (
          [...candidates, row].some((item) =>
            [value(item, 'name'), value(item, 'groupName')].some((name) => name.includes('定制')),
          )
        )
          return '定制';
        return '常规';
      };
    }, [draft.products, draft.productRaw, transfers]);
    return h(Context.Provider, { value: resolve }, children);
  }
  const useSkuLabel = () => react.useContext(Context);
  function Tag({ row, participants }) {
    const resolve = useSkuLabel();
    const label = resolve(row, participants);
    return label ? h('span', { className: 'mps-sku-tag', 'data-label': label }, label) : null;
  }
  function Code({ row, participants }) {
    const code = value(row, 'code');
    return h(
      'span',
      { className: 'mps-sku-identity' },
      h(Tag, { row, participants }),
      h('span', null, code),
    );
  }
  const presentation = { Provider, Tag, Code, useSkuLabel };
  contexts.set(react, presentation);
  return presentation;
}
