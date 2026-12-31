import { odmDemandLabel, odmDemandText } from './odm-demand.js';

export const oemLabel = 'OEM外部需求';
const labels = [odmDemandLabel, oemLabel, '来源待核'];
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

function oemStatus({ rows, pending, pieces, net, marked, source, conflict, evidence, month }) {
  if (rows.length) {
    if (pieces.missing) return pieces.missing === rows.length ? '需求待补' : '部分需求待补';
    if (pieces.value === 0) {
      if (net.known > 0) return '产能口径为零，另有净需求';
      return net.missing ? '产能口径为零，净需求待补' : '本期无量';
    }
    return net.missing ? '有需求，净需求待补' : '有需求，供方待确认';
  }
  if (pending.length) {
    if (conflict) return '来源冲突，见来源待核';
    return pending.every((row) => row.说明 === pending[0].说明)
      ? pending[0].说明
      : '多项来源待核，见下方明细';
  }
  if (!marked) return '该评估缺少 OEM 结果，请重新评估';
  if (source) return '当前筛选未命中 OEM 产品';
  if (evidence?.products > 0) {
    if (month && evidence.catalogMonth !== month) return '未取得当月 OEM 主数据，请核对第四步';
    return '第四步已识别 OEM 候选，本次评估无匹配需求记录';
  }
  return '未识别 OEM 标识，请核对第四步后重新评估';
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
  let conflict = false;
  let marked = Boolean(report?.oemSource);
  let source = false;
  let inScope = false;
  for (const row of report?.productDetails ?? []) {
    if (filters.month && row.month !== filters.month) continue;
    if (row.oemKind) source = true;
    if (Object.hasOwn(row, 'oemRequest')) marked = true;
    if (selected && !selected.has(key(row))) continue;
    if (
      (filters.base && row.base !== filters.base) ||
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
    inScope = true;
    if (!row.odm && !row.oemKind) continue;
    if (row.oemKind === 'pending') conflict = true;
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
  if (!inScope && !visible?.length && !source && !report?.oemSource?.products) return [];
  return groups
    .filter((g) => g.items.length || g.label === oemLabel)
    .map((g) => {
      const metric = (field) =>
        g.items.length ? sum(g.items, field) : { known: 0, value: null, missing: 0 };
      const pieces = metric('需求件数');
      const tons = metric('需求吨数');
      const net = metric('转OEM净需求件数');
      const netTons = metric('转OEM净需求吨数');
      const status =
        g.label === oemLabel
          ? oemStatus({
              rows: g.items,
              pending: groups[2].items,
              pieces,
              net,
              marked,
              source,
              conflict,
              evidence: report?.oemSource,
              month: filters.month,
            })
          : '';
      return { ...g, pieces, tons, net, netTons, status };
    });
}

export function monthlyExternal(report, visible) {
  const byMonth = Map.groupBy(report?.productDetails ?? [], (r) => r.month);
  return new Map(
    [...Map.groupBy(visible, (r) => r.month)].map(([month, rows]) => {
      const groups = externalDemandGroups(
        { ...report, productDetails: byMonth.get(month) ?? [] },
        { month },
        rows,
      );
      return [month, groups];
    }),
  );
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
  const oem = groups.find((group) => group.label === oemLabel);
  const sheets = groups
    .filter((group) => group.items.length)
    .map(({ label, items }) => ({
      name: label + '明细',
      columns: Object.keys(items[0]),
      rows: items,
    }));
  if (oem) {
    const row = {
      需求件数: oem.pieces.value,
      需求吨数: oem.tons.value,
      转OEM净需求件数: oem.net.value,
      转OEM净需求吨数: oem.netTons.value,
      状态: oem.status,
      来源待核记录: groups.find((g) => g.label === labels[2])?.items.length ?? 0,
    };
    sheets.push({ name: 'OEM需求核对', columns: Object.keys(row), rows: [row] });
  }
  return sheets;
}

export function externalScopeTotals(groups) {
  return groups
    .filter((group) => group.items.length)
    .map(({ label, pieces, tons }) => ({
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
    const span = columns[0] === '基地' && columns[1] === '车间' && columns[2] === '隧道号' ? 3 : 1;
    if (!details.length)
      return h(
        'tr',
        null,
        h('th', { scope: 'row', colSpan: span }, group.label),
        h('td', { colSpan: columns.length - span, className: 'wf-oem-status' }, group.status),
      );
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
          { key: i, scope: 'row', colSpan: span },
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
      if (i < span) return null;
      const tonText =
        pieceColumn < 0
          ? text(group.tons) + ' 吨 · ' + text(group.pieces) + ' 件'
          : text(group.tons);
      return h(
        'td',
        { key: i },
        i === tonColumn ? tonText : i === pieceColumn ? text(group.pieces) : null,
        i === tonColumn && group.status && (group.pieces.value === 0 || group.pieces.missing > 0)
          ? h('small', null, ' · ' + group.status)
          : null,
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
          statusOnly: groups.every((group) => !group.items.length),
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
