import { createCalculationHelp } from './calculation-help.js';
import { cancelOnSourceReset, readFailure } from './mps-read.js';
import {
  attainmentCutoff,
  readProductionAttainment,
  scopedAttainment,
} from './production-attainment.js';
import { useStepViewField } from './step-view-state.js';

const amount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2 });
const points = new Intl.NumberFormat('zh-CN', {
  signDisplay: 'exceptZero',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const qty = (value) => (value === null ? '—' : amount.format(value));
const rate = (value) => (value === null ? '无计划' : percent.format(value));
const gap = (value) => (value === null ? '—' : points.format(value));

export function createProductionAttainmentReport(react) {
  const h = react.createElement;
  const Help = createCalculationHelp(react);
  const status = (message) => h('p', { className: 'wf-empty', role: 'status' }, message);
  function Results({ report }) {
    if (report.kind === 'empty') return status('当前范围没有生产日报记录。');
    if (report.kind === 'incomplete')
      return status(
        `${report.issues.length} 条明细待核，暂不汇总或排名。${report.issues.slice(0, 3).join('、')}`,
      );
    const { total, progress, top } = report;
    const metrics = [
      ['达成率', rate(total.attainment)],
      ['时间进度', rate(progress)],
      ['差距（百分点）', gap(total.points)],
      ['进度欠量', qty(total.deficit)],
      ['选用计划', qty(total.plan)],
      ['生产入库月累计', qty(total.inbound)],
      ['其中无计划入库', qty(total.unplanned)],
    ];
    return h(
      react.Fragment,
      null,
      h(
        'dl',
        { className: 'wf-attainment-totals' },
        metrics.map(([title, value]) =>
          h('div', { key: title }, h('dt', null, title), h('dd', null, value)),
        ),
      ),
      top.length
        ? h(
            'div',
            {
              className: 'wf-table-scroll',
              role: 'region',
              tabIndex: 0,
              'aria-label': '进度欠量 TOP20 明细',
            },
            h(
              'table',
              { 'aria-label': '进度欠量 TOP20' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  [
                    '排名',
                    'SKU 编码',
                    '进度欠量',
                    '达成率',
                    '差距（百分点）',
                    '选用计划',
                    '生产入库月累计',
                    '计划来源',
                    '品名',
                  ].map((label) => h('th', { key: label, scope: 'col' }, label)),
                ),
              ),
              h(
                'tbody',
                null,
                top.map((row, index) =>
                  h(
                    'tr',
                    { key: row.code },
                    h('td', null, index + 1),
                    h('th', { scope: 'row' }, row.code),
                    h('td', null, qty(row.deficit)),
                    h('td', null, rate(row.attainment)),
                    h('td', null, gap(row.points)),
                    h('td', null, qty(row.plan)),
                    h('td', null, qty(row.inbound)),
                    h(
                      'td',
                      null,
                      row.originalRows
                        ? row.adjustedRows
                          ? `纠偏 + 原计划 ${row.originalRows} 条`
                          : '原计划'
                        : '纠偏版',
                    ),
                    h('td', null, row.name || '—'),
                  ),
                ),
              ),
            ),
          )
        : status(
            total.plan
              ? '当前范围没有进度欠量。'
              : '当前范围计划为零，入库单列，不计算达成率或排名。',
          ),
    );
  }

  function Snapshot({ cutoff, products, filters }) {
    const [attempt, retry] = react.useReducer((value) => value + 1, 0);
    const [data, setData] = react.useState(null);
    react.useEffect(() => {
      const controller = new AbortController();
      const { signal } = controller;
      const stop = cancelOnSourceReset(() => controller.abort());
      const clear = () => setData({ error: '来源已切换，请重新读取。' });
      signal.addEventListener('abort', clear);
      readProductionAttainment(cutoff, signal).then(
        (rows) => {
          if (!signal.aborted) setData({ rows });
        },
        (error) => {
          if (!signal.aborted)
            setData({
              error: [
                'RESULT_INCOMPLETE',
                'UNSTABLE_PAGINATION',
                'SOURCE_CHANGED',
                'QUERY_CONFIG_CHANGED',
              ].includes(error.code)
                ? '来源不完整或读取期间发生变化，暂不汇总或排名。'
                : readFailure(error).text,
            });
        },
      );
      return () => {
        signal.removeEventListener('abort', clear);
        stop();
      };
    }, [attempt, cutoff]);
    const report = react.useMemo(
      () => data?.rows && scopedAttainment(cutoff, data.rows, products, filters),
      [data, cutoff, products, filters.base, filters.category, filters.search],
    );
    return h(
      react.Fragment,
      null,
      h(
        'div',
        { className: 'dc-toolbar mps-disclosure-toolbar' },
        h(
          Help,
          { title: '本月计划达成口径' },
          h(
            'p',
            null,
            '用库存日报按《全国基地产销存》口径试算。统计基月和截止日跟随第二步计算快照，按自然日含当天计算时间进度。',
          ),
          h(
            'p',
            null,
            '按基地、SKU 和渠道取截止日纠偏计划，缺失时取原生产计划。达成率为生产入库月累计除以选用计划。零计划入库计入合计。',
          ),
          h(
            'p',
            null,
            '进度欠量为选用计划乘时间进度减入库，最低为零。合计按净额计算。按编码合并后取欠量最大的 20 个 SKU。',
          ),
          h(
            'p',
            null,
            '仅跟随基地、大类和搜索筛选。大类按当前产品映射。库存日报与 BI 的同日明细仍待核对。',
          ),
        ),
        h('span', null, `截至 ${cutoff} · ${filters.base || '全部可见基地'} · 件`),
        h(
          'button',
          {
            type: 'button',
            disabled: !data,
            onClick: () => {
              setData(null);
              retry();
            },
          },
          data?.error ? '重试' : '重新读取',
        ),
      ),
      !data
        ? status('正在读取本月生产计划和入库…')
        : data.error
          ? status(data.error)
          : h(Results, { report }),
    );
  }

  return function ProductionAttainmentReport({
    draft,
    month,
    snapshot,
    products,
    filters,
    view,
    active,
  }) {
    const [open, setOpen] = useStepViewField(react, view, 'productionAttainmentOpen', false);
    const cutoff = attainmentCutoff(draft, month, snapshot);
    return h(
      'details',
      {
        className: 'wf-disclosure mps-report-details wf-attainment',
        open,
        onToggle: (event) => {
          if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
        },
      },
      h(
        'summary',
        null,
        '本月计划达成情况 · 进度欠量 TOP20',
        h('span', { className: 'dc-count' }, '试算'),
      ),
      open &&
        active &&
        (cutoff
          ? h(Snapshot, { key: cutoff, cutoff, products, filters })
          : status(`请先在第二步取得 ${month} 统计基月的业务截止日。`)),
    );
  };
}
