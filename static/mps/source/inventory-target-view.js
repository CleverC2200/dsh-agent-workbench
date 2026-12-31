import { displayMonth } from './month-display.js';
import { createProductNameLookup } from './source-projections.js';
import { createCalculationHelp } from './calculation-help.js';
import { downloadWorkbook } from './workbook.js';
import { renderTablePagination } from './report-page.js';
import { compareBusinessRows, compareBusinessValues } from './table-presentation.js';
import { matchesCategories } from './category-filter.js';
import { useStepViewField } from './step-view-state.js';
import {
  inventoryVersionOrder,
  selectedInventoryMonth,
  selectedInventoryBusinessDate,
} from './inventory-selection.js';

const number = (value, decimals = 4) =>
  value == null
    ? '—'
    : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: decimals }).format(value);
export const turnoverDaysSources = {
  'target-turnover-days': '源最终目标周转天数',
  'manual-turnover-days': '人工补充目标周转天数',
  'missing-turnover-days-zero': '缺输入，默认0天',
  'base-policy': '基地安全天数策略',
  rule: '库存下限规则',
  missing: '缺输入',
};
export const inventoryDependencyColumns = [
  '评估月',
  '安全天数来源月',
  '安全天数来源版本',
  '依赖需求月',
  '下月有效需求',
  '推导状态',
  '需求依赖说明',
];
export function inventoryDependencyFields(row) {
  return {
    评估月: row.month,
    安全天数来源月: row.turnoverPolicy.sourceMonths.join('、'),
    安全天数来源版本: row.turnoverPolicy.sourceVersion,
    依赖需求月: row.nextMonth,
    下月有效需求: row.nextMonthDemand,
    推导状态: row.targetInventory === null ? '缺推导依赖' : '可计算',
    需求依赖说明:
      row.safetyDays === 0
        ? `${row.safetyDaysSource === 'missing-turnover-days-zero' ? '缺周转天数按0天计算' : '有效安全天数为0'}，无需下月需求`
        : `${displayMonth(row.nextMonth)}有效需求`,
  };
}
export function createInventoryTargetPanel(react, { NumberInput }) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  return function InventoryTargetPanel({
    view,
    draft,
    batch,
    result,
    selectedCategories = [],
    update,
    sync,
    busy,
    table,
    card,
  }) {
    const [month, setMonth] = useStepViewField(
      react,
      view,
      'InventoryTargetPanel.month',
      draft.month,
    );
    const [base, setBase] = useStepViewField(react, view, 'InventoryTargetPanel.base', '');
    const [search, setSearch] = useStepViewField(react, view, 'InventoryTargetPanel.search', '');
    const [supplementPage, setSupplementPage] = useStepViewField(
      react,
      view,
      'InventoryTargetPanel.supplementPage',
      0,
    );
    const productName = react.useMemo(
      () => createProductNameLookup(draft.products),
      [draft.products],
    );
    const scopedRows = result.rows
      .filter((row) => matchesCategories(row.category, selectedCategories))
      .sort(compareBusinessRows);
    const version = draft.constraints?.targetVersion ?? 'auto';
    const sourceMonth = selectedInventoryMonth(draft);
    const businessDate = selectedInventoryBusinessDate(draft);
    const versionOrder = inventoryVersionOrder(sourceMonth, businessDate);
    const read = draft.inventoryTargetsRead;
    const reading = busy || read?.status === 'loading';
    const failed = read?.status === 'failed';
    const sourceActions = h(
      'div',
      { className: 'wf-card-actions' },
      h(
        'label',
        null,
        '源库存版本 ',
        h(
          'select',
          {
            'aria-label': '目标库存版本',
            disabled: !batch.active,
            value: version,
            onChange: (event) => {
              update({
                constraints: {
                  ...draft.constraints,
                  safetyDays: draft.constraints?.safetyDays ?? [],
                  rules: draft.constraints?.rules ?? { local: [] },
                  targetVersion: event.target.value,
                },
              });
            },
          },
          [
            ['auto', `自动：${versionOrder.join(' → ')}`],
            ['纠偏', '纠偏版'],
            ['月初', '月初版'],
            ['滚动', '滚动版'],
          ].map(([value, title]) => h('option', { key: value, value }, title)),
        ),
      ),
      h(
        'button',
        { onClick: sync, disabled: reading || batch.active },
        reading ? '读取目标库存中…' : '同步目标库存',
      ),
    );
    if (reading || (!read && draft.productSource === 'business')) {
      return card(
        '目标周转天数待补',
        h(
          'div',
          { className: 'wf-target-status', role: 'status' },
          h('strong', null, reading ? '正在读取目标库存' : '尚未读取目标库存'),
        ),
        sourceActions,
      );
    }
    const policyByProduct = new Map(
      scopedRows.map((row) => [JSON.stringify([row.base, row.code]), row.turnoverPolicy]),
    );
    const sourceVersions = [
      ...new Set(
        scopedRows
          .filter((row) => row.turnoverPolicy.sourceDays !== null)
          .map((row) => row.turnoverPolicy.sourceVersion),
      ),
    ];
    const bases = [...new Set(scopedRows.map((row) => row.base))].sort((left, right) =>
      compareBusinessValues('base', left, right),
    );
    const rows = scopedRows.filter(
      (row) =>
        row.month === month &&
        (!base || row.base === base) &&
        (!search || [row.code, row.name].some((value) => value?.includes(search))),
    );
    const change = (setter) => (event) => {
      setter(event.target.value);
      setSupplementPage(0);
    };
    const supplementKey = (row) => JSON.stringify([row.base, row.code]);
    const supplements = new Map(
      (draft.constraints?.turnoverDays ?? []).map((row) => [supplementKey(row), row]),
    );
    const pending = [
      ...new Map(scopedRows.map((row) => [supplementKey(row), row])).values(),
    ].filter(
      (row) =>
        row.turnoverPolicy.sourceDays === null &&
        (!base || row.base === base) &&
        (!search || [row.code, row.name].some((value) => value?.includes(search))),
    );
    const supplementIndex = Math.min(
      supplementPage,
      Math.max(0, Math.ceil(pending.length / 25) - 1),
    );
    const supplementRows = pending
      .slice(supplementIndex * 25, (supplementIndex + 1) * 25)
      .map((row) => [
        row.base,
        row.code,
        row.name,
        h(NumberInput, {
          batch,
          key: `${draft.id}-${supplementKey(row)}`,
          label: `${row.base} ${row.code} 补充目标周转天数`,
          value: supplements.get(supplementKey(row))?.days,
          commit: (text) =>
            update({
              constraints: {
                ...draft.constraints,
                safetyDays: draft.constraints?.safetyDays ?? [],
                rules: draft.constraints?.rules ?? { local: [] },
                turnoverDays: [
                  ...(draft.constraints?.turnoverDays ?? []).filter(
                    (item) => supplementKey(item) !== supplementKey(row),
                  ),
                  { base: row.base, code: row.code, days: text === '' ? null : text },
                ],
              },
            }),
        }),
        number(row.safetyDays),
        turnoverDaysSources[row.safetyDaysSource],
        row.category,
        row.group,
        h(
          'details',
          { className: 'wf-target-reason' },
          h('summary', null, '来源待补'),
          h('p', null, row.turnoverPolicy.missing.join('；')),
        ),
      ]);
    const detailColumns = [
      '评估版本',
      '月份',
      '基地',
      '产品编码',
      '产品名称',
      '有效周转天数',
      '天数来源',
      '周转天数来源月',
      '周转天数来源版本',
      '目标期末库存',
      '下月需求（件）',
      '核对事项',
    ];
    const summaryColumns = [
      '评估版本',
      '月份',
      '基地',
      '目标库存已知小计（件）',
      '待补目标库存SKU数',
      '缺下月需求单品',
      '周转计算目标库存（件）',
      '周转计算下月日均需求（件）',
      '库存周转天数',
      '周转计算范围',
    ];
    const sourceColumns = [
      '评估版本',
      '来源月',
      '基地',
      '产品编码',
      '产品名称',
      '来源版本',
      '源最终目标库存',
      '源日均计划需求',
      '源最终目标周转天数',
      '是否采用周转天数',
      '源冲突字段',
    ];
    const summarizeTargets = () =>
      bases.flatMap((base) =>
        result.months.slice(0, 3).map((month) => {
          const group = scopedRows.filter((row) => row.base === base && row.month === month);
          const demand = group.filter((row) => row.nextMonthDemand !== null);
          const targets = group.filter((row) => row.targetInventory !== null);
          const calculable = group.filter(
            (row) =>
              row.targetInventory !== null && row.nextMonthDemand !== null && row.nextMonthDays > 0,
          );
          const target = calculable.reduce((sum, row) => sum + row.targetInventory, 0);
          const dailyDemand = calculable.reduce(
            (sum, row) => sum + row.nextMonthDemand / row.nextMonthDays,
            0,
          );
          const turnover = !calculable.length
            ? '不可算：缺计算依据'
            : dailyDemand === 0
              ? '不可算：下月日均需求为0'
              : number(target / dailyDemand, 2);
          const calculationScope =
            calculable.length === group.length
              ? `完整范围 ${group.length} SKU`
              : `已知范围 ${calculable.length}/${group.length} SKU`;
          return {
            评估版本: draft.name,
            月份: month,
            基地: base,
            '目标库存已知小计（件）': targets.length
              ? targets.reduce((sum, row) => sum + row.targetInventory, 0)
              : null,
            缺下月需求单品: group.length - demand.length,
            待补目标库存SKU数: group.length - targets.length,
            '周转计算目标库存（件）': calculable.length ? target : null,
            '周转计算下月日均需求（件）': calculable.length ? dailyDemand : null,
            库存周转天数: turnover,
            周转计算范围: calculationScope,
          };
        }),
      );
    const sourceRows = (read?.status === 'ready' ? (draft.inventoryTargets ?? []) : []).filter(
      (row) =>
        !selectedCategories.length || policyByProduct.has(JSON.stringify([row.base, row.code])),
    );
    const downloadTargets = () =>
      downloadWorkbook(
        `${draft.month}-目标库存.xlsx`,
        [
          {
            name: '当前筛选',
            columns: detailColumns,
            rows: rows.map((row) => ({
              评估版本: draft.name,
              月份: row.month,
              基地: row.base,
              产品编码: row.code,
              产品名称: row.name,
              有效周转天数: row.safetyDays,
              天数来源: turnoverDaysSources[row.safetyDaysSource],
              周转天数来源月: row.turnoverPolicy.sourceMonths.join('、'),
              周转天数来源版本: row.turnoverPolicy.sourceVersion,
              目标期末库存: row.targetInventory,
              '下月需求（件）': row.nextMonthDemand,
              核对事项: (row.safetyDays === null ||
              row.safetyDaysSource === 'missing-turnover-days-zero'
                ? row.turnoverPolicy.missing.join('；') || '周转天数待补'
                : row.targetInventory === null
                  ? row.missing.targetInventory?.join('；') || '目标库存待补'
                  : row.turnoverPolicy.fallbackReason
              )?.replaceAll('，请核对或人工补充', ''),
            })),
          },
          { name: '三个月库存汇总', columns: summaryColumns, rows: summarizeTargets() },
          {
            name: '目标源记录',
            columns: sourceColumns,
            rows: sourceRows.map((row) => {
              const policy = policyByProduct.get(JSON.stringify([row.base, row.code]));
              const adopted =
                row.month === sourceMonth &&
                policy?.sourceDays != null &&
                policy.sourceVersion === row.version;
              return {
                评估版本: draft.name,
                来源月: row.month,
                基地: row.base,
                产品编码: row.code,
                产品名称: productName(row.code),
                来源版本: row.version,
                源最终目标库存: row.finalTarget,
                源日均计划需求: row.dailyDemand,
                源最终目标周转天数: row.finalTurnoverDays,
                是否采用周转天数: adopted ? '是' : '否',
                源冲突字段: row.conflictFields?.join('；'),
              };
            }),
          },
        ].filter(({ rows }) => rows.length),
      );
    return card(
      '目标周转天数待补',
      h(
        react.Fragment,
        null,
        failed &&
          h(
            'div',
            { className: 'wf-target-status', role: 'alert', 'data-state': 'error' },
            h('strong', null, '目标库存读取失败'),
            read.error && h('p', null, read.error),
          ),
        table(
          '目标周转天数待补',
          [
            '基地',
            '产品编码',
            '产品名称',
            '人工补充天数',
            '有效天数',
            '天数来源',
            '大类',
            '物料组',
            '待补原因',
          ],
          supplementRows,
        ),
        pending.length > 25 &&
          renderTablePagination(h, {
            label: '待补天数',
            page: supplementIndex,
            total: pending.length,
            onPageChange: setSupplementPage,
            buttonLabels: ['上一页待补天数', '下一页待补天数'],
          }),
      ),
      h(
        react.Fragment,
        null,
        h(
          'div',
          { className: 'dc-toolbar dc-report-filters mps-table-controls' },
          h(
            'label',
            null,
            '月份 ',
            h(
              'select',
              { 'aria-label': '目标明细月份', value: month, onChange: change(setMonth) },
              result.months
                .slice(0, 3)
                .map((month) => h('option', { key: month, value: month }, displayMonth(month))),
            ),
          ),
          h(
            'label',
            null,
            '基地 ',
            h(
              'select',
              { 'aria-label': '目标明细基地', value: base, onChange: change(setBase) },
              [['', '全部基地'], ...bases.map((base) => [base, base])].map(([value, name]) =>
                h('option', { key: value, value }, name),
              ),
            ),
          ),
          h('input', {
            'aria-label': '搜索目标单品',
            placeholder: '搜索物料编码或名称',
            value: search,
            onChange: change(setSearch),
          }),
        ),
        h(
          'div',
          { className: 'mps-report-actions' },
          sourceActions,
          h(
            'button',
            {
              className: 'mps-download',
              disabled: batch.hasChanges || (!scopedRows.length && !sourceRows.length),
              onClick: downloadTargets,
            },
            '下载目标库存',
          ),
        ),
      ),
      h(
        react.Fragment,
        null,
        h(
          CalculationHelp,
          { title: '目标库存 · 口径说明' },
          h(
            'p',
            null,
            `业务日期${businessDate}，安全天数来源月${displayMonth(sourceMonth)} · 采用版本 ${sourceVersions.join('、') || '待同步'}`,
          ),
          h('p', null, '来源无记录或天数为空时按 0 天计算，可在待补清单补充。'),
        ),
        batch.active && pending.length > 0 && h('p', null, '填 0 表示零周转天数。'),
      ),
    );
  };
}
