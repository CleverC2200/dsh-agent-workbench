import { monthlyExternal, oemLabel } from './external-demand.js';
import { odmDemandText } from './odm-demand.js';
import { displayMonth } from './month-display.js';
import { cappedTunnelUtilization, capacityPercent, capacityWarning } from './capacity-metrics.js';

const styles = `
.mps-board {
  --line:var(--dc-border,#dce2e9);
  --soft:var(--workbench-subtle,#f5f7fa);
  --quiet:var(--dc-muted,#536070);
  --gap:#b4382c;
  --met:#15766f;
  container-type:inline-size;
  color:var(--dc-text,#1c2634);
  font-size:13px;
  line-height:1.6;
  font-variant-numeric:tabular-nums;
  overflow-wrap:anywhere;
}
.mps-board section {
  min-width:0;
  padding:14px 16px;
  border:1px solid var(--line);
  background:var(--workbench-surface,#fff);
  border-radius:12px;
  margin-bottom:16px;
}
.mps-board .board-pair {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.mps-board .board-caption {margin:0 0 10px;color:var(--quiet);font-size:12px}
.mps-board h3 {margin:0 0 10px;font-size:15px;line-height:1.5}
.mps-board h4 {margin:0 0 6px;font-size:13px}
.mps-board .board-scroll + h4 {margin-top:14px}
.mps-board small {font-size:12px;color:var(--quiet)}
.mps-board .board-month {display:grid;grid-template-columns:5em minmax(80px,1fr) minmax(8em,auto) 18em;align-items:center;gap:10px;margin:8px 0;text-align:right}
.mps-board .board-month b:first-child {text-align:left}
.mps-board .board-month strong {font-size:17px}
.mps-board .board-track {background:var(--soft);height:14px;border-radius:3px;overflow:hidden}
.mps-board .board-track span {display:block;height:100%}
.mps-board .board-demand {background:#c4dad9}
.mps-board .board-met {background:var(--met)}
.mps-board .board-gap {color:var(--gap);font-weight:650}
.mps-board .board-dist {max-height:270px;overflow:auto}
.mps-board summary {padding:7px 0;cursor:pointer;border-bottom:1px solid var(--line)}
.mps-board summary:hover {background:var(--soft)}
.mps-board summary .board-value {float:right;margin-left:6px}
.mps-board summary .board-scale {display:block;margin:5px 0 0 14px;height:5px;background:var(--soft);border-radius:2px}
.mps-board summary .board-scale i {display:block;height:100%;background:var(--gap);border-radius:inherit}
.mps-board .board-dist > details > summary {color:var(--dc-text,#1c2634)}
.mps-board summary::after {content:"";display:block;clear:both}
.mps-board .board-scroll {max-height:400px;overflow:auto}
.mps-board table {width:100%;min-width:0;border-collapse:separate;border-spacing:0;font-size:12px}
.mps-board table :is(td,th):nth-child(n) {min-width:0;max-width:none;height:auto;text-align:right;padding:6px 9px;border-bottom:1px solid var(--line);white-space:nowrap;line-height:1.6}
.mps-board table :is(td,th):first-child {text-align:left;position:sticky;left:0;background:var(--workbench-surface,#fff)}
.mps-board table thead th:nth-child(n) {position:sticky;top:0;background:var(--soft);z-index:1}
.mps-board table thead th:first-child {z-index:2}
.mps-board tr[data-highlight] > :nth-child(n) {font-weight:650;background:var(--soft)}
.mps-board td[data-warning] {color:var(--gap);background:#fff0ee;font-weight:650}
.mps-board :focus-visible {outline:2px solid var(--met);outline-offset:-2px}
@container (width < 900px) {
  .mps-board .board-pair {grid-template-columns:minmax(0,1fr);gap:0}
  .mps-board .board-dist {margin-bottom:12px}
}
@container (width < 650px) {
  .mps-board .board-month {grid-template-columns:4em 1fr auto;gap:4px}
  .mps-board .board-month small {grid-column:1/-1}
}
`;

const inventory = [
  ['期初库存', 'openingInventory'],
  ['内部实际排产量', 'mainPlan'],
  ['ODM 默认计划到货', 'odmArrival'],
  ['调入', 'transferIn'],
  ['调出', 'transferOut'],
  ['需求数量', 'demand'],
  ['未满足供应量', 'unfulfilled'],
  ['实际期末库存', 'closingInventory'],
  ['目标期末库存', 'targetInventory'],
];

function reportScope(filters) {
  return [
    filters.month || '全部月份',
    filters.base || '全部基地',
    filters.category || '全部大类',
    filters.search && '搜索「' + filters.search + '」',
    filters.onlyMissing && '仅看异常',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function createReportDashboard(react, balanceSummary) {
  const h = react.createElement;
  const table = (name, columns, rows) =>
    h(
      'div',
      { className: 'board-scroll', role: 'region', 'aria-label': name + '滚动区域', tabIndex: 0 },
      h(
        'table',
        { 'aria-label': name },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            columns.map((label, i) => h('th', { scope: 'col', key: i }, label)),
          ),
        ),
        h('tbody', null, rows),
      ),
    );
  const cells = (key, values, warn = false, highlight = false) =>
    h(
      'tr',
      { key, 'data-highlight': highlight || undefined },
      values.map((value, i) =>
        h(
          i ? 'td' : 'th',
          {
            key: i,
            scope: i ? undefined : 'row',
            'data-warning': (warn && (i === 3 || i === 4)) || undefined,
          },
          value,
        ),
      ),
    );
  return function ReportDashboard({ boardRef, numberText, sections, ...scope }) {
    const { demandRows, reportRows, filters, plan } = scope;
    const metric = (rows, field) => {
      const { value, missing } = balanceSummary(rows, field);
      return value == null ? '待补' : numberText(value) + (missing ? '*' : '');
    };
    const months = [...Map.groupBy(reportRows, (row) => row.month)].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const externalMonths = react.useMemo(
      () => monthlyExternal(plan.capacityReport, demandRows),
      [plan, demandRows],
    );
    const externalValue = (metric) => odmDemandText(metric, (value) => numberText(value, false, 4));
    const demands = Map.groupBy(demandRows, (row) => row.month);
    const balanceValue = ([month, rows], field) =>
      metric(
        field === 'mainPlan' || field === 'transferOut' ? rows : (demands.get(month) ?? []),
        field,
      );
    const max = Math.max(
      1,
      ...months.map(([month]) => balanceSummary(demands.get(month) ?? [], 'demand').value ?? 0),
    );
    const demandBar = ([month]) => {
      const rows = demands.get(month) ?? [];
      const need = balanceSummary(rows, 'demand').value;
      const met = balanceSummary(rows, 'fulfilledDemand').value;
      return h(
        'div',
        { className: 'board-month', key: month },
        h('b', null, displayMonth(month)),
        h(
          'div',
          { className: 'board-track', 'aria-hidden': true },
          h(
            'span',
            {
              className: 'board-demand',
              style: { width: (100 * Math.max(0, need ?? 0)) / max + '%' },
            },
            h('span', {
              className: 'board-met',
              style: {
                width:
                  need > 0 ? Math.max(0, Math.min(100, (100 * (met ?? 0)) / need)) + '%' : '0%',
              },
            }),
          ),
        ),
        h('strong', null, rows.length ? metric(rows, 'demand') : '仅承接生产'),
        rows.length > 0 &&
          h(
            'small',
            null,
            '已满足 ',
            metric(rows, 'fulfilledDemand'),
            ' · ',
            h(
              'span',
              {
                className: balanceSummary(rows, 'unfulfilled').value > 0 ? 'board-gap' : undefined,
              },
              '供应缺口 ',
              metric(rows, 'unfulfilled'),
            ),
          ),
      );
    };
    const distribution = (field, label, other, otherLabel) => {
      const groups = [...Map.groupBy(demandRows, (row) => row[field] || '待补')];
      const gap = (rows) => balanceSummary(rows, 'unfulfilled');
      const largest = Math.max(1, ...groups.map(([, rows]) => gap(rows).value ?? 0));
      groups.sort((a, b) => (gap(b[1]).value ?? -1) - (gap(a[1]).value ?? -1));
      return h(
        'div',
        null,
        h('h4', null, '按' + label + ' · 缺口 / 占需求比例'),
        h(
          'div',
          { className: 'board-dist' },
          groups.map(([name, rows]) => {
            const need = balanceSummary(rows, 'demand');
            const missing = gap(rows);
            const ratio =
              need.value > 0 && !need.missing && !missing.missing
                ? capacityPercent(missing.value / need.value)
                : '—';
            const details = [
              ...Map.groupBy(rows, (row) => JSON.stringify([row.month, row[other]])),
            ];
            return h(
              'details',
              { key: name },
              h(
                'summary',
                null,
                h(
                  'span',
                  { className: missing.value > 0 ? 'board-value board-gap' : 'board-value' },
                  metric(rows, 'unfulfilled'),
                  ' / ',
                  ratio,
                ),
                name,
                h(
                  'span',
                  { className: 'board-scale', 'aria-hidden': true },
                  h('i', { style: { width: (100 * (missing.value ?? 0)) / largest + '%' } }),
                ),
              ),
              table(
                name + '按' + otherLabel + '拆分',
                ['月份', otherLabel, '需求', '已满足', '供应缺口'],
                details.map(([id, items]) =>
                  cells(id, [
                    displayMonth(items[0].month),
                    items[0][other] || '待补',
                    ...['demand', 'fulfilledDemand', 'unfulfilled'].map((key) =>
                      metric(items, key),
                    ),
                  ]),
                ),
              ),
            );
          }),
        ),
      );
    };
    const capacity = plan.capacityReport;
    const periods = new Set(months.map(([month]) => month));
    const inScope = (row) => (!filters.base || filters.base === row.base) && periods.has(row.month);
    const detailed = filters.search || filters.onlyMissing;
    const totals = filters.category || detailed ? [] : (capacity?.totals ?? []).filter(inScope);
    const groups = detailed
      ? []
      : (capacity?.rccp ?? [])
          .filter((row) => inScope(row) && (!filters.category || filters.category === row.category))
          .sort((a, b) => (a.margin ?? Infinity) - (b.margin ?? Infinity));
    const tons = (value) => (value == null ? '待补' : numberText(value, false, 2));
    const capacityTable = (rows, byCategory) =>
      table(
        byCategory ? '大类产能结余' : '基地隧道利用率',
        [
          '月份',
          byCategory ? '基地 · 大类' : '基地',
          '需求',
          '隧道利用率',
          '结余',
          '月产能',
          ...(byCategory ? ['缺口', '无归属需求'] : []),
        ],
        rows.map((row, i) =>
          cells(
            i,
            [
              displayMonth(row.month),
              byCategory ? row.base + ' · ' + row.category : row.base,
              tons(row.demand.value),
              capacityPercent(cappedTunnelUtilization(row.load)),
              tons(row.margin),
              tons(row.capacity),
              ...(byCategory ? [tons(row.gap), tons(row.unassigned?.value)] : []),
            ],
            capacityWarning(row.load, row.margin),
          ),
        ),
      );
    return h(
      'div',
      { className: 'mps-board', ref: boardRef },
      h('style', null, styles),
      h(
        'p',
        { className: 'board-caption' },
        reportScope(filters),
        ' · ',
        reportRows.length,
        ' 条记录',
      ),
      !months.length
        ? h('section', null, '当前筛选没有计划明细。', sections?.gapDetail?.(scope))
        : h(
            react.Fragment,
            null,
            h(
              'section',
              { 'aria-label': '需求与满足' },
              h('h3', null, '需求与满足 · 件'),
              months.map(demandBar),
              h(
                'small',
                null,
                '浅色条为需求，深色为已满足需求。供应缺口按所需生产量核算，含补库存需求。* 表示已知小计。',
              ),
              sections?.achievement?.(scope),
            ),
            h(
              'section',
              { 'aria-label': '缺口分布总览' },
              h('h3', null, '缺口分布 · 件'),
              demandRows.length
                ? h(
                    'div',
                    { className: 'board-pair' },
                    distribution('base', '基地', 'category', '大类'),
                    distribution('category', '大类', 'base', '基地'),
                  )
                : '仅有调拨承接生产记录',
              demandRows.length > 0 &&
                h('small', null, '展开查看分月明细。红条表示缺口件数，各列按本列最大值比较。'),
              sections?.gapDetail?.(scope),
            ),
            h(
              'div',
              { className: 'board-pair' },
              h(
                'section',
                { 'aria-label': '产销存平衡' },
                h('h3', null, '产销存平衡 · 件'),
                table(
                  '月度产销存平衡',
                  ['项目', ...months.map(([month]) => displayMonth(month))],
                  [
                    ...inventory.map(([title, field]) =>
                      cells(
                        field,
                        [title, ...months.map((group) => balanceValue(group, field))],
                        false,
                        field === 'closingInventory' || field === 'targetInventory',
                      ),
                    ),
                    ...(sections?.balanceRows?.(scope, months) ?? []),
                  ],
                ),
              ),
              h(
                'section',
                { 'aria-label': '产能与缺口' },
                h('h3', null, '产能与缺口 · 吨'),
                detailed
                  ? '单品检索或仅看异常时无法拆分共享产能，清除对应筛选后查看。'
                  : !totals.length && !groups.length
                    ? '当前范围暂无产能评估数据。'
                    : h(
                        react.Fragment,
                        null,
                        totals.length > 0 && capacityTable(totals, false),
                        groups.length > 0 && h('h4', null, '大类产能结余'),
                        groups.length > 0 && capacityTable(groups, true),
                        h(
                          'small',
                          null,
                          '隧道利用率最高显示 100%。大类需求仅含本基地可排部分，共用产能不可跨大类相加。',
                        ),
                      ),
              ),
            ),
            h(
              'section',
              { 'aria-label': '外供需求与转单' },
              h('h3', null, '外供需求与转单'),
              table(
                '外供需求与转单',
                [
                  '月份',
                  '供给方式',
                  '需求件数',
                  '需求吨数',
                  '转 OEM 净需求件数',
                  '转 OEM 净需求吨数',
                  '状态',
                ],
                months.flatMap(([month]) =>
                  (externalMonths.get(month) ?? []).map((group) =>
                    cells(month + group.label, [
                      displayMonth(month),
                      group.label,
                      externalValue(group.pieces),
                      externalValue(group.tons),
                      group.label === oemLabel ? externalValue(group.net) : '—',
                      group.label === oemLabel ? externalValue(group.netTons) : '—',
                      group.status || (group.label === '来源待核' ? '不计入外供' : '默认到货另列'),
                    ]),
                  ),
                ),
              ),
              h(
                'small',
                null,
                '转 OEM 净需求含库存和调拨影响，未确认到货前保留在缺口内，不与需求或缺口相加。',
              ),
            ),
            sections?.factoryPlan?.(scope),
            sections?.externalSupply?.(scope),
          ),
    );
  };
}
