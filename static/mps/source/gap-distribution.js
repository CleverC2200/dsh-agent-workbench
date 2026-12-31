import { createCalculationHelp } from './calculation-help.js';
import { useStepViewField } from './step-view-state.js';
import { capacityPercent } from './capacity-metrics.js';
import { renderTablePagination } from './report-page.js';
import { compareBusinessValues } from './table-presentation.js';

const baseGroup = (row) => (row.base === '濮阳' ? '郑州' : row.base);
const categoryGroup = (row) => row.category || '未归类';
const available = Number.isFinite;
const rate = ({ demand, unfulfilled }) =>
  demand > 0 && available(unfulfilled) ? capacityPercent(unfulfilled / demand) : '—';

export function gapSummary(rows) {
  let demand = null;
  let unfulfilled = null;
  let missing = 0;
  for (const row of rows) {
    if (available(row.demand)) demand = (demand ?? 0) + row.demand;
    if (available(row.unfulfilled)) unfulfilled = (unfulfilled ?? 0) + row.unfulfilled;
    if (!available(row.demand) || !available(row.unfulfilled)) missing++;
  }
  return { demand, unfulfilled, missing };
}

export function gapDistribution(rows, month) {
  const selected = rows.filter((row) => row.month === month);
  const groups = (field, read) =>
    [...Map.groupBy(selected, read)]
      .sort(([a], [b]) => compareBusinessValues(field, a, b))
      .map(([key, items]) => ({
        key,
        label:
          field === 'base' && key === '郑州' && items.some((row) => row.base === '濮阳')
            ? '郑州（含濮阳）'
            : key,
        rows: items,
        ...gapSummary(items),
      }));
  return {
    base: groups('base', baseGroup),
    category: groups('category', categoryGroup),
    total: selected.length ? gapSummary(selected) : null,
  };
}

export function createGapDistribution(react) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  function Details({ group, table, quantity }) {
    const [page, setPage] = react.useState(0);
    const [size, setSize] = react.useState(25);
    const label = '缺口明细';
    const current = Math.min(page, Math.ceil(group.rows.length / size) - 1);
    return h(
      react.Fragment,
      null,
      table(
        label,
        [
          '基地',
          '产品编码',
          '未满足供应量（件）',
          '未满足率',
          '需求（件）',
          '需求已满足量（件）',
          '大类',
          '产品名称',
        ],
        group.rows
          .slice(current * size, (current + 1) * size)
          .map((row) => [
            row.base,
            row.code,
            quantity(row.unfulfilled),
            rate(row),
            quantity(row.demand),
            quantity(row.fulfilledDemand),
            categoryGroup(row),
            row.name,
          ]),
      ),
      renderTablePagination(h, {
        label,
        page: current,
        total: group.rows.length,
        rowsPerPage: size,
        onPageChange: setPage,
        pageSizeLabel: '缺口明细每页条数',
        onPageSizeChange: (next) => {
          setSize(next);
          setPage(0);
        },
      }),
    );
  }
  return function GapDistribution({ rows, months, filters, card, table, numberText, view }) {
    const [chosenMonth, chooseMonth] = useStepViewField(react, view, 'GapDistribution.month', '');
    const [selection, select] = react.useState(null);
    const opener = react.useRef(null);
    const heading = react.useRef(null);
    const month = filters.month || (months.includes(chosenMonth) ? chosenMonth : months[0]);
    const data = react.useMemo(() => gapDistribution(rows, month), [rows, month]);
    const group = selection && data[selection.field].find((entry) => entry.key === selection.key);
    const summary = selection ? group : data.total;
    const quantity = (value) => (available(value) ? numberText(value) : '待补');
    react.useLayoutEffect(() => {
      if (!selection && opener.current) {
        (opener.current.isConnected ? opener.current : heading.current).focus();
        opener.current = null;
      }
    }, [selection]);
    const distribution = (field, title) => {
      const maximum = Math.max(1, ...data[field].map((entry) => entry.demand ?? 0));
      return h(
        'div',
        null,
        h('h4', null, title),
        data[field].map(({ key, label, demand, unfulfilled, missing }) =>
          h(
            'button',
            {
              key,
              type: 'button',
              className: 'wf-gap-row',
              'aria-label': label + '，' + title + '查看缺口明细',
              'aria-description': `需求 ${quantity(demand)}，未满足 ${quantity(unfulfilled)}，未满足率 ${rate({ demand, unfulfilled })}${missing ? '，含待补' : ''}`,
              onClick: (event) => {
                opener.current = event.currentTarget;
                select({ field, key, label });
              },
            },
            h('span', null, label),
            h(
              'span',
              { className: 'wf-gap-track', 'aria-hidden': true },
              demand > 0 &&
                available(unfulfilled) &&
                h(
                  'span',
                  { style: { inlineSize: (100 * demand) / maximum + '%' } },
                  h('span', {
                    style: { inlineSize: 100 * Math.min(1, unfulfilled / demand) + '%' },
                  }),
                ),
            ),
            h(
              'span',
              null,
              h('strong', null, quantity(unfulfilled), missing ? '*' : ''),
              h('span', null, rate({ demand, unfulfilled })),
            ),
            h('span', { 'aria-hidden': true }, '›'),
          ),
        ),
      );
    };
    const scope =
      selection?.field === 'category'
        ? (filters.base || '全国') + ' · ' + selection.label
        : (group?.label ?? selection?.label);
    return card(
      '缺口分布',
      h(
        react.Fragment,
        null,
        h(
          'div',
          { className: 'wf-gap-summary', ref: heading, tabIndex: -1 },
          selection &&
            h(
              'button',
              { type: 'button', autoFocus: true, onClick: () => select(null) },
              '返回缺口分布',
            ),
          h('strong', null, selection ? scope : '产销存口径（件）'),
          summary &&
            h(
              react.Fragment,
              null,
              h('span', null, '需求 ', quantity(summary.demand)),
              h('span', null, '未满足 ', quantity(summary.unfulfilled)),
              h('span', null, '未满足率 ', rate(summary)),
              summary.missing > 0 &&
                h('span', null, '* 含 ', summary.missing, ' 条待补，仅汇总已知值'),
            ),
        ),
        !summary &&
          h(
            'p',
            { className: 'wf-note', role: 'status' },
            '当前月份和筛选条件下暂无' + (scope || '') + '需求明细。',
          ),
        h(
          'div',
          { hidden: !!selection || !summary },
          h(
            'div',
            { className: 'wf-gap-columns' },
            distribution('base', '按基地'),
            distribution('category', '按大类'),
          ),
          h(
            'div',
            { className: 'wf-gap-legend' },
            h('span', null, '已满足'),
            h('span', null, '未满足'),
            '右侧为未满足件数和占需求比例，点行查看明细。',
          ),
        ),
        group && h(Details, { key: month, group, table, quantity }),
      ),
      filters.month
        ? h('span', null, month)
        : h(
            'div',
            { role: 'group', 'aria-label': '缺口分布月份', className: 'wf-gap-months' },
            months.map((item) =>
              h(
                'button',
                {
                  key: item,
                  type: 'button',
                  'aria-pressed': month === item,
                  onClick: () => chooseMonth(item),
                },
                item,
              ),
            ),
          ),
      h(
        CalculationHelp,
        { title: '缺口分布口径' },
        h(
          'p',
          null,
          '按需求基地汇总当月产销存件数，郑州含濮阳。条长表示需求量，红色表示未满足供应量，深色表示需求扣减缺口后的剩余部分。',
        ),
        h(
          'p',
          null,
          '未满足供应量包含补库存的缺口，可能超过需求。图条最多显示到 100%，数字保留实际比例。明细的需求已满足量取评估结果。',
        ),
        h('p', null, '缺项标为待补，合计只累加已知值。需求为零或缺少总量时不显示比例。'),
      ),
    );
  };
}
