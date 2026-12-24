import { displayMonth } from './month-display.js';
import { historyMonthOffset } from './category-history-periods.js';
import { renderTablePagination } from './report-page.js';
import { matchesCategories } from './category-filter.js';
import { ready } from '../../../business/shared/channel.js';
import { hasMpsSource } from './master-data.js';
import { readSourceTable } from './source-tables.js';

export function createPlanRates(react, { Dialog, table, downloadCsv }) {
  const h = react.createElement;
  const columns = [
    '月份',
    '维度类型',
    '基地',
    '大类',
    '物料组编码',
    '产品编码',
    '产品名称',
    '当前维度计划量',
    '父级计划量',
    '计划占比',
  ];
  return function PlanRates({ draft, update, active, needed, workflow, selectedCategories = [] }) {
    const [preview, setPreview] = react.useState(false);
    const [dimension, setDimension] = react.useState('大类+物料组');
    const [page, setPage] = react.useState(0);
    const section = react.useRef(null);
    const [visible, setVisible] = react.useState(false);
    const controller = react.useRef(null);
    const state = draft.planRatesRead;
    const current = state?.status === 'ready' && state.month === draft.month;
    const rows = current
      ? planRatePreviewRows(workflow).filter((row) =>
          matchesCategories(row['大类'], selectedCategories),
        )
      : [];
    const selected = rows.filter((row) => row['维度类型'] === dimension);
    const pageIndex = Math.min(page, Math.max(0, Math.ceil(selected.length / 25) - 1));
    const busy = state?.status === 'loading';
    const load = async () => {
      controller.current?.abort();
      const stop = new AbortController();
      controller.current = stop;
      update({ planRatesRead: { status: 'loading', month: draft.month } });
      try {
        const result = await readSourceTable('plan-rate', draft.month, stop.signal);
        if (!stop.signal.aborted)
          update({
            planRates: result.rows,
            planRatesRead: { status: 'ready', month: draft.month },
          });
      } catch (error) {
        if (!stop.signal.aborted)
          update({ planRatesRead: { status: 'failed', month: draft.month, error: error.message } });
      }
    };
    const requested = needed || visible;
    react.useEffect(() => {
      if (!active || requested || !section.current) return;
      const observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      });
      observer.observe(section.current);
      return () => observer.disconnect();
    }, [active, requested]);
    react.useEffect(() => {
      let current = true;
      if (active && requested && hasMpsSource())
        ready.then(() => {
          if (
            current &&
            (!controller.current || controller.current.signal.aborted) &&
            (!state || state.month !== draft.month || ['unread', 'loading'].includes(state.status))
          )
            void load();
        });
      return () => {
        current = false;
        controller.current?.abort();
      };
    }, [active, requested, draft.month]);
    const display = (row) => ({
      ...row,
      计划占比:
        row['计划占比'] === ''
          ? ''
          : new Intl.NumberFormat('zh-CN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }).format(Number(row['计划占比']) * 100) + '%',
    });
    return h(
      'section',
      { ref: section, className: 'dc-card dc-parameter', 'aria-label': '销售提报占比' },
      h(
        'div',
        { className: 'dc-card-head' },
        h('h3', {}, '销售提报占比'),
        h(
          'span',
          { className: 'dc-status' },
          busy
            ? '读取中…'
            : current
              ? `${draft.planRates?.length ?? 0} 条源记录 · ${rows.length} 条对应结果`
              : '待同步原值',
        ),
      ),
      h(
        'div',
        { className: 'dc-source-body' },
        h(
          'p',
          {},
          `提报期间为评估月份，同一套提报与历史拆分系数用于${displayMonth(draft.month)}至${displayMonth(historyMonthOffset(draft.month, 2))}。按当前产品明细重新汇总；Top1在物料组和SKU层承接可确认的剩余占比，基地份额缺失时保留缺项。池外记录不混入分母。`,
        ),
        state?.error && h('p', { role: 'alert' }, state.error),
      ),
      h(
        'div',
        { className: 'dc-source-actions' },
        h(
          'button',
          { disabled: !active || !hasMpsSource() || busy, onClick: load },
          '同步销售提报占比',
        ),
        h(
          'button',
          {
            disabled: !rows.length,
            onClick: () => {
              setPreview(true);
              setPage(0);
            },
          },
          '预览',
        ),
      ),
      preview &&
        h(
          Dialog,
          {
            title: '销售提报占比 · 当前物料组核对',
            className: 'dc-source-detail',
            close: () => setPreview(false),
            footer: h(
              'button',
              {
                className: 'mps-download',
                disabled: !rows.length,
                onClick: () => downloadCsv(`销售提报占比-${draft.month}.csv`, columns, rows),
              },
              '下载源值',
            ),
          },
          h(
            'label',
            {},
            '维度',
            h(
              'select',
              {
                'aria-label': '计划占比维度',
                value: dimension,
                onChange: (event) => {
                  setDimension(event.target.value);
                  setPage(0);
                },
              },
              ...['大类+物料组', '物料组+产品', '基地+产品'].map((value) =>
                h('option', { value, key: value }, value),
              ),
            ),
          ),
          table(columns, selected.slice(pageIndex * 25, (pageIndex + 1) * 25).map(display)),
          !selected.length && h('p', {}, '当前月份和维度没有源记录。'),
          renderTablePagination(h, {
            label: '销售提报率',
            page: pageIndex,
            total: selected.length,
            onPageChange: setPage,
          }),
        ),
    );
  };
}

export function planRatePreviewRows(workflow) {
  const rows = new Map();
  for (const row of workflow?.rows ?? []) {
    if (row.month !== workflow.months[0]) continue;
    const layers = row.reportLayers;
    for (const dimension of ['大类+物料组', '物料组+产品', '基地+产品']) {
      const base = dimension === '基地+产品' ? row.base : '';
      const code = dimension === '大类+物料组' ? '' : row.code;
      const key = JSON.stringify([row.month, dimension, row.category, row.group, code, base]);
      rows.set(key, {
        月份: row.month,
        维度类型: dimension,
        基地: base,
        大类: row.category,
        物料组编码: row.group,
        产品编码: code,
        产品名称: code ? row.name : '',
        当前维度计划量:
          dimension === '大类+物料组'
            ? layers.groupQuantity
            : dimension === '物料组+产品'
              ? layers.skuQuantity
              : layers.baseQuantity,
        父级计划量:
          dimension === '大类+物料组'
            ? layers.categoryQuantity
            : dimension === '物料组+产品'
              ? layers.groupQuantity
              : layers.skuQuantity,
        计划占比:
          (dimension === '大类+物料组'
            ? layers.groupShare
            : dimension === '物料组+产品'
              ? layers.skuShare
              : layers.baseShare) ?? '',
      });
    }
  }
  return [...rows.values()];
}
