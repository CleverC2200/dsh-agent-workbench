import { fiscalBases, fiscalReference } from 'dsh-agent-manage/mps-compute/fiscal-reference';
import { mpsBusinessDate } from './business-date.js';
import { historyMonthOffset } from './category-history-periods.js';
import { createMpsQueryClient, readFailure } from './mps-read.js';
import { canonicalBaseName } from './relations.js';
import { downloadWorkbook } from './workbook.js';

const columns = [
  '基地',
  '品类',
  '项目',
  '财年',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '合计',
  '7-8月',
  '7-9月',
  '7-10月',
  '7-11月',
  '7-12月',
  '7-1月',
  '7-2月',
  '7-3月',
  '7-4月',
  '7-5月',
  '7-10月',
  '11-2月',
  '3-6月',
];

function shipment(row) {
  const { stat_month, fiscal_year, belong_base, dimension_type, category, quantity } = row;
  if (typeof stat_month !== 'string' || !/^\d{4}(0[1-9]|1[0-2])$/.test(stat_month))
    throw Error('历史发货月份无效');
  const year = Number(stat_month.slice(0, 4)) - Number(stat_month.slice(4) < '07');
  if (fiscal_year !== String(year).slice(-2) + '财年') throw Error(stat_month + ' 财年不匹配');
  if (belong_base !== null && typeof belong_base !== 'string') throw Error('历史发货基地无效');
  if (
    (typeof quantity !== 'number' && typeof quantity !== 'string') ||
    !/^-?\d+(\.\d{1,6})?$/.test(String(quantity))
  )
    throw Error(stat_month + ' 发货量缺失、重复或冲突，请核对月表');
  const common = {
    month: stat_month.slice(0, 4) + '-' + stat_month.slice(4),
    base: canonicalBaseName(belong_base),
    quantity: Number(quantity),
  };
  if (dimension_type === '基地+产品') return { ...common, kind: 'products' };
  if (dimension_type !== '基地+大类' || typeof category !== 'string' || !category.trim())
    throw Error(stat_month + ' 原生大类缺失');
  return { ...common, kind: 'category', category: category.trim() };
}

export function fiscalTables(source, before) {
  const months = [];
  for (let month = '2022-04'; month < before; month = historyMonthOffset(month, 1))
    months.push(month);
  const { rows, audit } = fiscalReference(months, source.map(shipment));
  const last = months.at(-1);
  return [
    {
      name: '财年参考',
      columns,
      rows: rows.map(({ base, category, metric, year, values }) => [
        base,
        category,
        metric,
        String(year).slice(-2) + '财年',
        ...values,
      ]),
      frozenColumns: 4,
      percentageRows: rows.flatMap((row, i) => (row.metric === '发货' ? [] : [i])),
    },
    {
      name: '月度对账',
      columns: ['月份', '全部产品', '五基地合计', '未归属五基地', ...fiscalBases, '核对结果'],
      widths: { 核对结果: 65 },
      rows: audit.map(({ month, national, assigned, unassigned, baseTotals, negative }) => [
        month,
        national,
        assigned,
        unassigned,
        ...baseTotals,
        national === null
          ? '无记录'
          : [
              '产品与大类一致',
              month < '2022-07' && '早期覆盖待核',
              baseTotals.includes(null) && '部分基地无记录',
              ...negative,
              unassigned && '含未归属量',
            ]
              .filter(Boolean)
              .join('，'),
      ]),
    },
    {
      name: '取数说明',
      columns: ['项目', '说明'],
      widths: { 说明: 85 },
      rows: [
        ['覆盖范围', '2022-04 至 ' + last + '，取已过自然月，未核财务关账。'],
        ['历史归类', '按月表原生大类统计当年全部产品，不按当前产品清单筛选。'],
        ['归类缺口', '缺少历史负责品项档案，无法从原生大类拆出蒸煎饺、鸡调理。'],
        ['发货', '按原单位保留月表净量。2022年4至6月覆盖可能不完整。'],
        ['全国', '包含空基地及五基地以外的发货，差额不分摊。'],
        ['同比', '本期合计 ÷ 上年同期合计 − 1。'],
        ['环比', '当月 ÷ 上月。7月接上财年6月，仅列单月。'],
        ['单月占比', '全国当月或区间 ÷ 同品类全国全年，缺全年数据留空。'],
        ['基地占比', '基地当月或区间 ÷ 同品类同期全国。'],
        ['负数', '负发货量保留原符号并列入月度对账。负分母按有符号数计算，解读时请复核。'],
        ['缺数', '真实零保留。缺月及受影响的合计留空，零分母显示短横线。'],
      ],
    },
  ];
}

export function downloadFiscalReference(signal) {
  const before = mpsBusinessDate().slice(0, 7);
  const config = document.getElementById('agent-sql-config')?.textContent;
  return downloadWorkbook(
    '财年参考数据-截至' + historyMonthOffset(before, -1) + '.xlsx',
    async ({ signal, onProgress }) => {
      onProgress('正在核对历年全部产品与月表大类');
      const source = config && JSON.parse(config);
      const queryId = 'fiscal-reference.detail';
      const query = source?.queries[queryId];
      if (!query) throw Error('尚未加载财年发货查询，请刷新页面');
      const client = createMpsQueryClient(source, { requireComplete: true });
      const result = await client
        .readAll(
          queryId,
          { before_month: before.replace('-', ''), page_size: 5000, offset: 0 },
          { signal, keyFields: query.grain, requiredColumns: query.columns, priority: -1 },
        )
        .catch((error) => {
          signal.throwIfAborted();
          throw Error(readFailure(error).text, { cause: error });
        });
      signal.throwIfAborted();
      return fiscalTables(result.rows, before);
    },
    { signal, valid: () => document.getElementById('agent-sql-config')?.textContent === config },
  );
}
