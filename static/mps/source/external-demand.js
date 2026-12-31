import { odmDemandLabel, odmDemandText } from './odm-demand.js';

const labels = [odmDemandLabel, 'OEM外部需求', '来源待核'];
const key = (row) => JSON.stringify([row.month, row.base, row.code]);

function sum(rows, field) {
  let known = 0;
  let missing = 0;
  for (const row of rows) {
    if (Number.isFinite(row[field])) known += row[field];
    else missing++;
  }
  return { known, missing, value: missing ? null : known };
}

export function externalDemandGroups(report, filters = {}, visible) {
  const selected = visible && new Set(visible.map(key));
  const lines = new Map(
    (report?.lines ?? []).map((row) => [
      row.resourceId,
      [row.base, row.workshop, row.tunnel].filter(Boolean).join(' / '),
    ]),
  );
  const groups = labels.map((label) => ({ label, items: [] }));
  for (const row of report?.productDetails ?? []) {
    if (!row.odm && !row.oemKind) continue;
    if (selected && !selected.has(key(row))) continue;
    if (
      (filters.base && row.base !== filters.base) ||
      (filters.month && row.month !== filters.month) ||
      (filters.category && row.category !== filters.category) ||
      (filters.search &&
        ![row.code, row.name, row.series, row.group].some((value) =>
          value?.includes(filters.search),
        )) ||
      (filters.onlyMissing &&
        !row.planMissing?.length &&
        !(row.unfulfilled > 0) &&
        !row.reportIssueKinds?.length &&
        !row.oemReason)
    )
      continue;
    const pending = row.oemKind === 'pending' || row.oemReason;
    const group = groups[pending ? 2 : row.odm ? 0 : 1];
    const pieces = row.odm ? row.demand : row.oemDemand;
    const tons = row.odm ? row.demandTons : row.oemDemandTons;
    const tunnels = [
      ...new Set((row.equipment ?? []).map((a) => lines.get(a.resourceId)).filter(Boolean)),
    ].join('、');
    group.items.push({
      产品编码: row.code,
      产品名称: row.name,
      需求件数: pieces,
      需求吨数: tons,
      月份: row.month,
      需求基地: row.base,
      供给方式: group.label,
      大类: row.category,
      系列: row.series,
      关联自产隧道: tunnels,
      待核原需求件数: pending ? row.demand : null,
      转OEM净需求件数: row.oemRequest ?? null,
      转OEM净需求吨数: row.oemRequestTons ?? null,
      说明:
        row.oemReason ||
        (pieces == null
          ? '需求或产能待补'
          : tons == null
            ? '件吨系数待补'
            : row.odm
              ? 'ODM需求，默认到货另列'
              : row.oemKind === 'dual'
                ? '自产能力分配后的剩余需求，供方待核'
                : 'OEM需求，供方待核'),
    });
  }
  return groups
    .filter((g) => g.items.length)
    .map((g) => ({ ...g, pieces: sum(g.items, '需求件数'), tons: sum(g.items, '需求吨数') }));
}

export function externalDemandIndex(groups) {
  const index = new Map();
  for (const group of groups) {
    if (group.label === labels[2]) continue;
    for (const row of group.items) {
      index.set(
        JSON.stringify([row.月份, row.需求基地, row.产品编码]),
        group.label === odmDemandLabel
          ? { ODM需求件数: row.需求件数, ODM需求吨数: row.需求吨数 }
          : {
              OEM需求件数: row.需求件数,
              OEM需求吨数: row.需求吨数,
              转OEM净需求件数: row.转OEM净需求件数,
              转OEM净需求吨数: row.转OEM净需求吨数,
            },
      );
    }
  }
  return (row) => index.get(key(row));
}

export function externalDemandSheets(groups) {
  return groups.map(({ label, items }) => ({
    name: label + '明细',
    columns: Object.keys(items[0]),
    rows: items,
  }));
}

export function externalScopeTotals(groups) {
  return groups.map(({ label, pieces, tons }) => ({
    名称: label,
    总需求件数: pieces.value,
    总需求吨数: tons.value,
    已知总需求吨数: tons.value === null ? tons.known : null,
    待补需求项数: tons.missing || null,
  }));
}

export function createExternalDemand(react) {
  const h = react.createElement;
  function Rows({ group, columns, tonColumn, numberText }) {
    const [open, setOpen] = react.useState(false);
    const pieceColumn = columns.findIndex((c) =>
      ['总需求（件）', '总需求件数', '需求件数'].includes(c),
    );
    const text = (metric) => odmDemandText(metric, (n) => numberText(n, false, 4));
    const details = group.items;
    const fields = Object.keys(details[0]).filter((field) => {
      if (field === '供给方式') return false;
      if (field === '待核原需求件数') return group.label === labels[2];
      if (field.startsWith('转OEM') || field === '关联自产隧道') return group.label === labels[1];
      return true;
    });
    const cell = (item, field) => {
      const value = item[field];
      if (value == null) return ['需求件数', '需求吨数'].includes(field) ? '待补' : '—';
      return typeof value === 'number' ? numberText(value, false, 4) : value;
    };
    const cells = columns.map((_, i) => {
      if (i === 0)
        return h(
          'th',
          { key: i, scope: 'row' },
          h(
            'button',
            {
              type: 'button',
              className: 'wf-external-toggle',
              'aria-expanded': open,
              onClick: () => setOpen(!open),
            },
            group.label,
          ),
        );
      const tonText =
        pieceColumn < 0
          ? text(group.tons) + ' 吨 · ' + text(group.pieces) + ' 件'
          : text(group.tons);
      return h(
        'td',
        { key: i },
        i === tonColumn ? tonText : i === pieceColumn ? text(group.pieces) : null,
      );
    });
    return h(
      react.Fragment,
      null,
      h('tr', null, cells),
      open &&
        h(
          'tr',
          { className: 'wf-series-row' },
          h(
            'td',
            { colSpan: columns.length },
            h(
              'div',
              {
                role: 'region',
                tabIndex: 0,
                'aria-label': group.label + '明细滚动区',
                className: 'wf-external-scroll',
              },
              h(
                'table',
                { 'aria-label': group.label + '明细' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    fields.map((field) => h('th', { key: field, scope: 'col' }, field)),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  details.map((item) =>
                    h(
                      'tr',
                      { key: JSON.stringify([item.月份, item.需求基地, item.产品编码]) },
                      fields.map((field) => h('td', { key: field }, cell(item, field))),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
    );
  }
  function footer(groups, tonColumn, numberText) {
    return groups.length
      ? {
          render: (columns) =>
            groups.map((group) =>
              h(Rows, { key: group.label, group, columns, tonColumn, numberText }),
            ),
        }
      : null;
  }
  function summary(groups, table, numberText) {
    return groups.length
      ? table(
          '外部供应需求',
          ['供给方式', '需求件数', '需求吨数'],
          [],
          undefined,
          footer(groups, 2, numberText),
        )
      : null;
  }
  return { footer, summary };
}
