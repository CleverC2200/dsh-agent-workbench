import { factoryPlan, factorySheets } from './factory-plan.js';
import { displayMonth } from './month-display.js';
import { downloadWorkbook } from './workbook.js';

export function renderFactoryReport(
  react,
  {
    plan,
    physicalRows,
    reportRows,
    month,
    active,
    table,
    card,
    external,
    paginate,
    disclosure,
    numberText,
  },
) {
  const h = react.createElement;
  const result = factoryPlan(physicalRows, reportRows, plan.capacityReport, plan.factoryMaster);
  const sheets = factorySheets(result);
  const show = (name, key) => {
    const sheet = sheets.find((item) => item.name === name);
    if (!sheet) return h('p', { className: 'wf-note' }, '当前范围没有可核对的记录。');
    const render = (row) =>
      sheet.columns.map((field) => {
        const value = row[field];
        if (field === '月份' || field === '评估月') return displayMonth(value);
        if (!Number.isFinite(value)) return value;
        const shown = numberText(value, false, 2);
        return row.待补记录 && field.endsWith('（件）') ? shown + ' *' : shown;
      });
    return key
      ? paginate(name, sheet.columns, sheet.rows, key, render)
      : table(name, sheet.columns, sheet.rows.map(render));
  };
  const note = (text) => h('p', { className: 'wf-note' }, text);
  const heading = (label) =>
    h('div', { className: 'dc-card-head mps-report-heading' }, h('h3', null, label));
  return card(
    '分厂计划',
    h(
      react.Fragment,
      null,
      heading('全国计划总量'),
      show('全国计划总量'),
      note(
        '全国已知计划为内部实际排产与已匹配的 ODM 需求之和。调拨、默认到货和待核代工需求不另加。* 表示有缺项。',
      ),
      !plan.factoryMaster && note('缺少同月主数据，请在第四步更新后重新评估。'),
      heading('外供需求 · 当前筛选'),
      external.summary(result.externalGroups, table, numberText) ?? note('当前范围没有外供记录。'),
      note(
        'OEM 需求按产能分配，转 OEM 净需求已考虑库存和调拨。供方未确认前不计入全国已知计划，缺口仍保留。',
      ),
      heading('分厂明细'),
      note(
        '分厂取生产单位。代工按需求基地筛选。月计划均分四周。月日均和各周日均＝月计划÷按实际需求分配的生产天数。代工缺天数、天数为零或跨隧道无法合并时，日均待补。',
      ),
      show('分厂计划明细', 'factoryRows'),
      disclosure('分厂与基地小计', null, () => show('分厂与基地小计', 'factoryTotals')),
      disclosure('代工需求核对', result.review.length, () => show('代工需求核对', 'factoryReview')),
      disclosure('设备产能参考', result.capacity.length, () =>
        h(
          react.Fragment,
          null,
          note(
            '同一系列涉及多条隧道时，日产能和天数不相加。下表列出所选产品涉及的整条隧道。各系列日产能乘以分配天数后相加，再减去整条隧道的月计划，得到月产能弹性。',
          ),
          show('设备产能参考', 'factoryCapacity'),
        ),
      ),
    ),
    h(
      'button',
      {
        className: 'mps-download',
        type: 'button',
        disabled: !active || !sheets.length,
        onClick: () => downloadWorkbook(month + '-分厂计划.xlsx', sheets),
      },
      '下载分厂计划',
    ),
  );
}
