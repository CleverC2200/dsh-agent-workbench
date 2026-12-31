import { historyMonthOffset } from './category-history-periods.js';

const percent = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const pieces = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const label = '目标期末库存占比';

export function targetInventoryRatio(month, rows) {
  const nextMonth = historyMonthOffset(month, 1);
  let target = 0;
  let demand = 0;
  let missingTargets = 0;
  let missingDemand = 0;
  let unpairedTarget = false;
  for (const row of rows) {
    const hasTarget = Number.isFinite(row.targetInventory);
    if (hasTarget) target += row.targetInventory;
    else missingTargets++;
    if (row.nextMonth === nextMonth && Number.isFinite(row.nextMonthDemand)) {
      demand += row.nextMonthDemand;
    } else {
      missingDemand++;
      if (hasTarget) unpairedTarget = true;
    }
  }
  const partial = missingTargets > 0 || missingDemand > 0;
  let text;
  if (missingDemand === rows.length || unpairedTarget || (missingDemand > 0 && demand === 0))
    text = '下月需求待补';
  else if (demand === 0) text = '下月需求为零';
  else if (missingTargets === rows.length) text = '目标库存待补';
  else text = percent.format(target / demand) + (partial ? '*' : '');
  return {
    month,
    nextMonth,
    target: missingTargets === rows.length ? null : target,
    demand: missingDemand === rows.length ? null : demand,
    missingTargets,
    missingDemand,
    text,
  };
}

export const ratioColumns = ['下月需求月份', '下月有效需求', '下月需求待补数', '目标期末库存占比'];

export function ratioFields(month, rows) {
  const result = targetInventoryRatio(month, rows);
  return {
    下月需求月份: result.nextMonth,
    下月有效需求: result.demand,
    下月需求待补数: result.missingDemand,
    目标期末库存占比: result.text,
  };
}

const subtotal = (value, missing) =>
  value === null ? '待补' : missing ? pieces.format(value) + '*' : value;

export function targetInventorySheet(months) {
  const columns = ['项目', ...months.map((item) => item.month).sort()];
  const line = (name, read) => ({
    项目: name,
    ...Object.fromEntries(months.map((item) => [item.month, read(item)])),
  });
  return {
    name: '产销存平衡',
    columns,
    rows: [
      line('目标期末库存（件）', (item) => subtotal(item.target, item.missingTargets)),
      line(label, (item) => item.text),
      line('下月需求月份', (item) => item.nextMonth),
      line('下月有效需求（件）', (item) => subtotal(item.demand, item.missingDemand)),
    ],
  };
}

export function createTargetInventoryBalanceRows(h) {
  return ({ demandRows }, months) => {
    const byMonth = Map.groupBy(demandRows, (row) => row.month);
    return [
      h(
        'tr',
        { key: 'targetInventoryRatio' },
        h('th', { scope: 'row' }, label),
        months.map(([month]) => {
          const result = targetInventoryRatio(month, byMonth.get(month) ?? []);
          const demand = subtotal(result.demand, result.missingDemand);
          const title = `目标期末库存 ÷ ${result.nextMonth} 有效需求（件） ${demand}`;
          return h(
            'td',
            { key: month, title, 'aria-label': `${result.text}，${title}` },
            result.text,
          );
        }),
      ),
    ];
  };
}

export function renderTargetInventory(h, sheet) {
  return h(
    'div',
    {
      className: 'dc-table-scroll wf-target-inventory',
      tabIndex: 0,
      role: 'region',
      'aria-label': '目标期末库存占比核对',
    },
    h(
      'table',
      { 'aria-label': sheet.name },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          sheet.columns.map((column) => h('th', { key: column, scope: 'col' }, column)),
        ),
      ),
      h(
        'tbody',
        null,
        sheet.rows.map((row) =>
          h(
            'tr',
            { key: row.项目 },
            h('th', { scope: 'row' }, row.项目),
            sheet.columns
              .slice(1)
              .map((month) =>
                h(
                  'td',
                  { key: month },
                  typeof row[month] === 'number' ? pieces.format(row[month]) : row[month],
                ),
              ),
          ),
        ),
      ),
    ),
    h(
      'div',
      { className: 'dc-card-foot' },
      '目标期末库存占比 = 目标期末库存 ÷ 下月有效需求。按未舍入数量计算，* 表示已知小计。',
    ),
  );
}
