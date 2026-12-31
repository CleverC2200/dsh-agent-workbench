import Decimal from 'decimal.js';
import { canonicalBaseName, latestTransferSnapshot } from './relations.js';
import { businessBases as bases } from './table-presentation.js';

const categories = [
  '水饺',
  '蒸煎饺',
  '汤圆',
  '面点',
  '休闲',
  '饼类',
  '馄饨',
  '火锅料',
  '鸡调理',
  '粽子',
];
const unmapped = '#N/A';
const text = (value) => (typeof value === 'string' ? value.trim() : '');
const key = (base, code) => JSON.stringify([canonicalBaseName(base), text(code)]);
const Pieces = Decimal.clone({ precision: 40 });

export function oldCategoryLookup(transfers) {
  const snapshot = latestTransferSnapshot(transfers);
  if (snapshot.rows.length !== transfers.length) throw Error('调拨关系来源日期在读取期间变化');
  const index = new Map();
  for (const row of transfers) {
    if (!text(row.material_code) || !text(row.target_base)) continue;
    const id = key(row.target_base, row.material_code);
    const category = text(row.old_category) || unmapped;
    index.set(id, index.has(id) && index.get(id) !== category ? unmapped : category);
  }
  return {
    period: snapshot.period,
    lookup: (row) => index.get(key(row['基地'], row['产品编码'])) ?? unmapped,
  };
}

function matrixBase(row) {
  const base = canonicalBaseName(row['基地']);
  return base === '濮阳' ? '郑州' : base;
}

export function sourcePieces(rows, column) {
  return rows
    .reduce(
      (sum, row) => (row[column] === '' || row[column] == null ? sum : sum.plus(row[column])),
      new Pieces(0),
    )
    .toNumber();
}

export function sourceMatrixDetails(rows, column, lookup) {
  return {
    name: '矩阵明细',
    columns: ['月份', '基地', '产品编码', '产品名称', '老大类', '汇总基地', '本期件数'],
    rows: rows.map((row) => [
      row['月份'],
      row['基地'],
      row['产品编码'],
      row['产品名称'],
      lookup(row),
      matrixBase(row),
      row[column] === '' || row[column] == null ? '' : Number(row[column]),
    ]),
  };
}

export function sourceMatrix(rows, column, lookup) {
  const grouped = new Map(categories.map((category) => [category, new Map()]));
  const totals = new Map();
  let missing = 0;
  let outside = 0;
  const add = (group, base, value) => {
    group.set(base, (group.get(base) ?? new Pieces(0)).plus(value));
  };
  for (const row of rows) {
    const base = matrixBase(row);
    const value = row[column];
    if (value === '' || value == null) missing++;
    if (!bases.includes(base)) {
      outside++;
      continue;
    }
    const category = lookup(row);
    if (!grouped.has(category)) grouped.set(category, new Map());
    if (value === '' || value == null) continue;
    add(grouped.get(category), base, value);
    add(totals, base, value);
  }
  const line = (label, group) => [
    label,
    ...bases.map((base) => group.get(base)?.toNumber() ?? ''),
    group.size ? [...group.values()].reduce((sum, value) => sum.plus(value)).toNumber() : '',
  ];
  const unknown = grouped.get(unmapped) ?? new Map();
  grouped.delete(unmapped);
  return {
    columns: ['老大类', ...bases, '总计'],
    rows: [
      ...Array.from(grouped, ([category, group]) => line(category, group)),
      line(unmapped, unknown),
      line('总计', totals),
    ],
    missing,
    outside,
  };
}
