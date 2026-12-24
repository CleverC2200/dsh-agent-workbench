import { displayMonth } from './month-display.js';
import { createCalculationHelp } from './calculation-help.js';
import { canonicalBaseName } from './relations.js';
import { previousFiscalYear } from 'dsh-agent-manage/mps-compute/workflow';
import { readFailure } from './mps-read.js';

const formatCount = (count) => count.toLocaleString('zh-CN') + ' 条';
const countRows = (rows, noun = '') =>
  Number.isSafeInteger(rows) ? `${formatCount(rows)}${noun}` : '';

export const isReading = (read) => !read || ['unread', 'loading', 'queued'].includes(read.status);

export function loadingItem(name, read, detail, retry, actionLabel = `重试${name}`) {
  const error = read?.error;
  const issue = error && readFailure(error);
  const status = isReading(read)
    ? read?.status === 'loading'
      ? '读取中'
      : '等待读取'
    : read.status === 'failed'
      ? '读取失败'
      : issue || read.status === 'partial'
        ? '部分可用'
        : read.status === 'missing'
          ? '缺少输入'
          : '已读取';
  return {
    name,
    actionLabel,
    status,
    detail,
    issue,
    pending: isReading(read),
    retry:
      !isReading(read) && (issue || ['missing', 'partial', 'failed'].includes(read.status))
        ? retry
        : undefined,
  };
}

export function demandLoadingItems(draft, shipment, groups, retry) {
  const periods = draft.reportRead?.periods ?? {};
  const report = periods[draft.month] ?? draft.reportRead;
  const local = { status: 'ready' };
  const read = (type) => (draft.files[type] ? local : draft[type + 'Read']);
  const products = draft.productSource.startsWith('business') ? draft.productsRead : local;
  const productMonth = (draft.productReadPeriod ?? draft.productPeriod)?.adoptedMonth;
  const shipState =
    shipment?.status === 'loading' ||
    shipment?.status === 'failed' ||
    shipment?.status === 'partial'
      ? shipment
      : shipment?.status === 'ok' || shipment?.status === 'local-file'
        ? local
        : !draft.productSource.startsWith('business') ||
            draft.shipment?.activeSource === 'local-file'
          ? { status: 'missing' }
          : undefined;
  const productItem = retry.reviewProductPeriod
    ? {
        ...loadingItem(
          '产品清单',
          { status: 'missing' },
          `原采用月 ${displayMonth(productMonth)} 未返回产品，请核对产品统计期后再同步。`,
          retry.reviewProductPeriod,
          '核对产品统计期',
        ),
        showWhilePending: true,
      }
    : loadingItem(
        '产品清单',
        products,
        !isReading(products) && products.status !== 'failed'
          ? [
              displayMonth(productMonth),
              draft.products.length
                ? countRows(draft.products.length, '产品记录')
                : '本期未返回记录',
            ]
              .filter(Boolean)
              .join(' · ')
          : '核对评估月份与产品统计期',
        retry.products,
      );
  return [
    productItem,
    loadingItem(
      '发货快照',
      shipState,
      shipment?.waitingForCoefficients
        ? '库存日报已到，正在读取上月发运系数'
        : shipState?.status === 'missing'
          ? '可在本月预估发货选择统计基月的来源'
          : shipState && !isReading(shipState) && shipState.status !== 'failed'
            ? [shipment?.cutoff, countRows(shipment?.rows?.length, '基地 × SKU')]
                .filter(Boolean)
                .join(' · ')
            : '读取统计基月的库存日报与发运系数',
      retry.shipment,
      shipState?.status === 'missing' ? '选择发货来源' : undefined,
    ),
    loadingItem(
      '销售提报',
      draft.files.report ? local : report,
      !isReading(report) && report.status === 'ready'
        ? `${displayMonth(draft.month)} · ${countRows(report.metadata?.total ?? draft.report.filter((row) => row['月份'] === draft.month).length)}`
        : `先读取 ${displayMonth(draft.month)} 的提报数量`,
      retry.report,
    ),
    loadingItem(
      '年度计划',
      read('annual'),
      draft.files.annual
        ? '本地文件'
        : !isReading(read('annual')) && read('annual').status === 'ready'
          ? countRows(draft.annual.length, '计算范围记录')
          : '读取当前计算所需月份',
      retry.annual,
    ),
    loadingItem(
      '大类历史',
      draft.historicalIndicatorsRead,
      groupDetail(groups.parameters, '核对 4 个历史窗口'),
      retry.parameters,
    ),
    loadingItem(
      '近三月实绩与计划',
      draft.sourceChecksRead,
      groupDetail(groups.basic, '核对 3 个月的实绩与计划量'),
      retry.basic,
    ),
  ];
}

const groupDetail = (progress, fallback) =>
  progress
    ? `${progress.done}/${progress.total} 项已核对${progress.last ? ` · ${progress.last}` : ''}`
    : fallback;

export function missingSourceRows(draft, shipment, history) {
  const issues = [];
  const add = (base, code, reason) =>
    issues.push([base || '基地待核', code || 'SKU待核', reason].join(' · '));
  if (!history) {
    const fields = {
      shipped: '本月已发货',
      prepped: '已备',
      unprepped: '未备',
      daily3: '近三天日均发货',
      open: '月初库存',
      inbound: '本月生产入库',
      remaining: '剩余天数入库',
      average: '近30天日均发货',
      transferIn: '调入',
      transferOut: '调出',
    };
    for (const row of shipment?.rows ?? []) {
      const reasons = (row.missingFields ?? []).map((field) => fields[field] ?? field);
      if (row.duplicateDays > 0) reasons.push('日报日期重复');
      if (row.sourceDateIssue) reasons.push('快照日期异常');
      if (row.forecastIssue) reasons.push(row.forecastIssue);
      if (reasons.length) add(row.base, row.code, reasons.join('、'));
    }
    for (const row of shipment?.sourceRecords ?? []) {
      if (!row.base || !row.code || !row.name || !row.series || !row.group)
        add(row.base, row.code, '来源缺基地、产品编码、名称、系列或物料组');
    }
  } else {
    const fiscal = previousFiscalYear(draft.month);
    const period = draft.historyAnnual?.periods?.find(
      (row) => row.start === fiscal.start && row.end === fiscal.end,
    );
    const available = new Set();
    for (const row of period?.rates ?? []) {
      if (row.历史占比 === '' || row.历史占比 == null) {
        add(row.基地 || row.大类, row.产品编码 || row.物料组名称, row.维度类型 + '占比缺失');
      } else if (row.维度类型 === '基地+产品')
        available.add(JSON.stringify([canonicalBaseName(row.基地), row.产品编码]));
    }
    if (!period?.rateError && period?.rates)
      for (const product of draft.products ?? []) {
        const base = canonicalBaseName(product.基地);
        if (base && product.产品编码 && !available.has(JSON.stringify([base, product.产品编码])))
          add(base, product.产品编码, '未取得有效基地占比');
      }
    for (const row of period?.rows ?? [])
      if (row.数量 === '' || row.数量 == null || !row.基地 || !row.产品编码)
        add(row.基地, row.产品编码, '财年发货数量或业务键缺失');
  }
  return [...new Set(issues)];
}
export function createLoadingProgress(react) {
  const h = react.createElement;
  const Help = createCalculationHelp(react);
  function SourceHelp({ item, draft, shipment }) {
    const history = item.name === '上一财年发运占比';
    const lines = react.useMemo(
      () => missingSourceRows(draft, shipment, history),
      [draft.products, draft.historyAnnual, draft.month, shipment, history],
    );
    const [limit, setLimit] = react.useState(25);
    const title = item.name + '缺失明细与影响';
    return h(
      Help,
      { title, label: title, icon: true, question: true },
      h(
        'p',
        {},
        history
          ? '步骤③使用历史占比拆分需求。缺失时优先使用可用的提报占比，两侧都缺的需求无法分配，影响步骤⑥产能和⑦产销存。'
          : '步骤②发货预估和期末库存可能不完整，影响步骤③大类需求、期初库存及步骤⑥⑦的排产和结存。',
      ),
      item.issue?.text && h('p', {}, item.issue.text),
      h(
        'p',
        {},
        lines.length
          ? '可定位 ' + lines.length + ' 条问题记录'
          : '来源未提供可定位的缺失明细，请重试后核对。',
      ),
      lines.slice(0, limit).map((line) => h('div', { key: line }, line)),
      lines.length > limit &&
        h('button', { type: 'button', onClick: () => setLimit(limit + 25) }, '查看更多'),
    );
  }
  return function LoadingProgress({ primary: items, retrying, connected, draft, shipment }) {
    const pending = items.filter((item) => item.pending).length;
    const unresolved = items.filter(
      (item) => item.issue || ['缺少输入', '部分可用', '读取失败'].includes(item.status),
    );
    const visibleIssues = pending ? unresolved.filter((item) => item.showWhilePending) : unresolved;
    const issues = unresolved.length;
    const summary = !connected
      ? '正在连接页面能力'
      : pending
        ? `${items.length - pending}/${items.length} 项数据已核对`
        : issues
          ? `数据已核对，${issues} 项来源需要处理`
          : '数据已核对';
    return h(
      'section',
      { className: 'dc-card dc-loading', 'aria-label': '数据加载进度' },
      h('strong', {}, pending ? '数据加载进度' : issues ? '数据来源待处理' : '数据核对完成'),
      h('span', { role: 'status' }, summary),
      pending > 0 &&
        h('progress', {
          max: items.length,
          value: items.length - pending,
          'aria-label': '数据核对总进度',
        }),
      visibleIssues.length > 0 &&
        h(
          'ul',
          { className: 'dc-loading-issues', 'aria-label': '待处理来源' },
          visibleIssues.map((item) =>
            h(
              'li',
              { key: item.name },
              h('strong', {}, item.name),
              h(
                'span',
                {},
                ` · ${item.status} · ${item.issue?.text || item.detail || '请检查来源完整性'}`,
              ),
              item.retry && h('button', { type: 'button', onClick: item.retry }, item.actionLabel),
              draft &&
                item.status === '部分可用' &&
                ['发货快照', '上一财年发运占比'].includes(item.name) &&
                h(SourceHelp, { draft, shipment, item }),
            ),
          ),
        ),
      retrying &&
        h('p', { role: 'status', className: 'dc-loading-help' }, '连接暂时不稳定，正在重试。'),
    );
  };
}
