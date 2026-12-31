import { displayMonth } from './month-display.js';
import Decimal from 'decimal.js';
import { displayAmount, displayAmountPair } from './amount-display.js';

export function createAmountReconciliation(react, { downloadCsv }) {
  const h = react.createElement;
  return function AmountReconciliation({ previewing, amounts, moneyUnit, card, table }) {
    const columns = [
      '月份',
      '范围 / 大类',
      '月初计划金额',
      '最终计划金额',
      '生成需求金额',
      '差额',
      '覆盖情况',
    ];
    const exportMoney = (amount) =>
      amount == null
        ? ''
        : new Decimal(amount).div(10000).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    const money = (amount) => displayAmount(amount, moneyUnit);
    const value = (amount, known) =>
      amount != null ? money(amount) : known != null ? money(known) + '（已知小计）' : '待补';
    const coverage = (row, format, unit) => {
      if (!row.missingDemand) return row.coverage;
      const known = row.unmatchedFinal.knownAmount;
      const breakdown = [
        row.missingBase ? '缺基地' + row.missingBase + '条' : '',
        '最终金额为零' + row.zeroFinal + '条',
        '非零' + (row.missingDemand - row.zeroFinal - row.unmatchedFinal.missing) + '条',
        row.unmatchedFinal.missing ? '金额缺失' + row.unmatchedFinal.missing + '条' : '',
        known != null ? '已知小计' + format(known) + unit : '',
      ];
      return row.coverage + '。未匹配明细中' + breakdown.filter(Boolean).join('，') + '。';
    };
    const exported = amounts.rows.map((row) => ({
      月份: row.month,
      金额单位: '万元',
      '范围 / 大类': row.category,
      月初计划金额: exportMoney(row.initial.amount ?? row.initial.knownAmount),
      最终计划金额: exportMoney(row.final.amount ?? row.final.knownAmount),
      生成需求金额: exportMoney(row.generatedAmount ?? row.generatedKnown),
      差额: exportMoney(row.difference),
      覆盖情况: coverage(row, exportMoney, '万元'),
      月初金额完整性: row.initial.amount !== null ? '完整' : '待补或已知小计',
      最终金额完整性: row.final.amount !== null ? '完整' : '待补或已知小计',
      生成金额完整性:
        row.generatedAmount === null ? '待补或已知小计' : row.estimated ? '完整（含估算）' : '完整',
      产品池覆盖: amounts.poolComplete ? '全国' : '范围内，全国覆盖未证明',
      提报金额来源状态:
        {
          ready: '已读取',
          loading: '读取中',
          failed: '读取失败',
          unconfigured: '未配置',
          unread: '未读取',
        }[amounts.status] ?? '未读取',
      来源说明: amounts.sourceError,
      未归属当前范围源金额条数: amounts.excluded.count,
      未归属月初金额已知小计: exportMoney(amounts.excluded.initial),
      未归属最终金额已知小计: exportMoney(amounts.excluded.final),
    }));
    return card(
      '需求金额对比',
      h(
        react.Fragment,
        null,
        h('p', { className: 'wf-note' }, `${displayMonth(amounts.month)} · 单位：${moneyUnit}。`),
        amounts.rows[0].missingDemand > 0 &&
          h(
            'p',
            { className: 'wf-note' },
            '计价项数按有效需求统计。源金额需按同月、同基地和当前 SKU 匹配需求，即使金额为零，未匹配也会使差额待补。',
          ),
        amounts.sourceError &&
          h('p', { role: 'status', className: 'wf-note' }, amounts.sourceError),
        amounts.excluded.count > 0 &&
          h(
            'p',
            { className: 'wf-note' },
            `${amounts.excluded.count}条源金额无法归属当前筛选范围，未计入对比。月初、最终已知小计分别为${displayAmountPair(amounts.excluded.initial, amounts.excluded.final, moneyUnit)}。`,
          ),
        table(
          '需求金额对比',
          columns,
          amounts.rows.map((row) => [
            row.month,
            row.category,
            value(row.initial.amount, row.initial.knownAmount),
            value(row.final.amount, row.final.knownAmount),
            value(row.generatedAmount, row.generatedKnown),
            money(row.difference),
            coverage(row, money, moneyUnit),
          ]),
        ),
      ),
      h(
        react.Fragment,
        null,
        amounts.issues.length > 0 &&
          h(
            'button',
            {
              className: 'mps-download',
              disabled: previewing,
              onClick: () =>
                downloadCsv(
                  amounts.month + '-金额待补明细.csv',
                  Object.keys(amounts.issues[0]),
                  amounts.issues,
                ),
            },
            '下载待补明细',
          ),
        h(
          'button',
          {
            className: 'mps-download',
            disabled: previewing,
            onClick: () =>
              downloadCsv(
                `${amounts.month}-需求金额对比.csv`,
                [
                  ...columns,
                  ...Object.keys(exported[0]).filter((column) => !columns.includes(column)),
                ],
                exported,
              ),
          },
          '下载金额对比',
        ),
      ),
    );
  };
}
