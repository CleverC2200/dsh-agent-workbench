import { productSearch, searchProducts } from './table-presentation.js';
import { displayMonth } from './month-display.js';
import { downloadWorkbook } from './workbook.js';
import { renderTablePagination } from './report-page.js';
import { categoryHistoryMonths, historyComparisonMonths } from './category-history-periods.js';
import { matchesCategories, createDimensionCategoryMatcher } from './category-filter.js';
import { previousFiscalYear } from 'dsh-agent-manage/mps-compute/workflow';
import { buildCategoryDemand } from './category-demand.js';
import { festivalDemandBasis } from './festival-demand.js';
import { ready } from '../../../business/shared/channel.js';
import { createPlanRates } from './plan-rate-view.js';
import { hasMpsSource } from './master-data.js';
import { readFactMonth, readPlanMonths, readHistoryAnnual, readHistoryWindow } from './facts.js';
import { createCategoryHistoryReader, readSourceTable } from './source-tables.js';
import { buildMpsWorkflow } from './workflow-inputs.js';
import {
  createProductNameLookup,
  sourceCheckRows,
  sourceProductMappings,
} from './source-projections.js';
import { createGrowthAnomalyReport, growthSourceAnomalies } from './growth-anomaly-report.js';
import { cancelOnSourceReset, readFailureText } from './mps-read.js';

const coefficientFormat = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

const monthOffset = (month, offset) => {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
};
const demandSourcePriority = 3;
const shareInputs = [
  'id',
  'name',
  'month',
  'pull',
  'products',
  'productsRead',
  'productsError',
  'productSource',
  'productRaw',
  'report',
  'reportRead',
  'reportSource',
  'reportError',
  'planRates',
  'planRatesRead',
  'planRatesSource',
  'planRatesError',
  'historyWindow',
  'historyWindowRead',
  'historyAnnual',
  'historyAnnualRead',
  'historyAnnualSource',
  'historyAnnualError',
];
const historyReadState = (month, entries) => ({
  status: entries.some((entry) => entry.error)
    ? 'failed'
    : entries.some((entry) => entry.metadata?.partial)
      ? 'partial'
      : 'ready',
  month,
  error: entries
    .filter((entry) => entry.error)
    .map((entry) => `${entry.month || `${entry.start}至${entry.end}`}：${entry.error}`)
    .join('；'),
});
const integer = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const fraction = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const number = (value) => (value == null || value === '' ? '-' : integer.format(value));
const pieces = (value) =>
  value == null ? '-' : value.toLocaleString('zh-CN', { maximumFractionDigits: 3 });
const percent = (value) =>
  value == null || value === '' ? '-' : fraction.format(Number(value) * 100) + '%';

export function createSourceInputs(react, { Dialog, table, downloadCsv, useMpsPart }) {
  const h = react.createElement;
  const periodHeader = (period, label) => h(react.Fragment, null, period, h('br'), label);
  const PlanRates = createPlanRates(react, { Dialog, table, downloadCsv });
  const GrowthAnomalyReport = createGrowthAnomalyReport(react, { table, downloadCsv });
  return function SourceInputs({
    kind,
    draft,
    update,
    relations,
    categorySources,
    calculated,
    samePeriodHistory,
    readAnnualPool,
    active,
    historyWindowActive = false,
    planRatesNeeded = false,
    contextActive = active,
    onProgress,
    retry = 0,
    selectedCategories = [],
  }) {
    const endMonth = calculated.endMonth;
    const endMonthLabel = displayMonth(endMonth);
    const recentPeriodLabel = `${displayMonth(calculated.recent[0])}–${endMonthLabel}`;
    const [preview, setPreview] = react.useState(null);
    const [productQuery, setProductQuery] = react.useState('');
    const [historyPreviewMonth, setHistoryPreviewMonth] = react.useState(null);
    const readWindow = historyWindowActive || historyPreviewMonth === draft.month;
    const [page, setPage] = react.useState(0);
    const [showExcluded, setShowExcluded] = react.useState(false);
    const [showLayers, setShowLayers] = react.useState(false);
    const [dimension, setDimension] = react.useState('基地+大类');
    const [base, setBase] = react.useState('');
    const controller = react.useRef(null);
    const appliedRetry = react.useRef(retry);
    const [historyReadAttempt, retryHistoryDetails] = react.useReducer((attempt) => attempt + 1, 0);
    const recentDemandRead = draft.sourceChecksRead;
    const recentDemandSettled =
      recentDemandRead?.month === draft.month &&
      ['ready', 'failed'].includes(recentDemandRead.status);
    const type = kind === 'parameters' ? 'historicalIndicators' : 'sourceChecks';
    const state = draft[type + 'Read'];
    const busy = state?.status === 'loading';
    const current = state?.status === 'ready' && state.month === draft.month;
    react.useEffect(() => {
      if (!active) {
        controller.current?.abort();
        const pendingAnnual =
          kind === 'parameters' && draft.historyAnnualRead?.status === 'loading';
        if (state?.status === 'loading' || pendingAnnual) {
          const unread = { status: 'unread', month: draft.month };
          update({
            ...(state?.status === 'loading' ? { [type + 'Read']: unread } : {}),
            ...(pendingAnnual ? { historyAnnualRead: unread } : {}),
          });
        }
      }
      return cancelOnSourceReset(() => controller.current?.abort());
    }, [active]);
    const load = async (refresh = false, retryFailed = false) => {
      controller.current?.abort();
      const stop = new AbortController();
      controller.current = stop;
      const previous = retryFailed && state?.month === draft.month ? draft[type] : null;
      const readAnnual =
        kind === 'parameters' && (!previous || draft.historyAnnualRead?.status !== 'ready');
      const progressTotal = kind === 'parameters' ? 4 : calculated.recent.length * 2;
      let progressDone = 0;
      onProgress?.({ total: progressTotal, done: progressDone });
      update({
        [type + 'Read']: { status: 'loading', month: draft.month },
        ...(readAnnual
          ? {
              historyAnnualRead: { status: 'loading', month: draft.month },
            }
          : {}),
      });
      const read = async (operation) => {
        try {
          return await operation();
        } catch (error) {
          if (stop.signal.aborted) throw error;
          return { rows: [], error: readFailureText(error) };
        }
      };
      const readPart = async (label, operation, cached) => {
        const result = cached && !cached.error ? cached : await read(operation);
        if (!stop.signal.aborted) {
          const suffix = result.error
            ? '读取失败'
            : result.rows.length.toLocaleString('zh-CN') + ' 条';
          onProgress?.({
            total: progressTotal,
            done: ++progressDone,
            last: `${label} · ${suffix}`,
          });
        }
        return result;
      };
      if (readAnnual) {
        retryHistoryDetails();
        void Promise.all([
          read(() => readHistoryAnnual(draft.month, stop.signal)),
          read(() => readSourceTable('history-rate', draft.month, stop.signal, undefined, 2)),
        ])
          .then(([annual, rates]) => {
            if (stop.signal.aborted) return;
            const periods = [
              {
                ...previousFiscalYear(draft.month),
                ...annual,
                rates: rates.rows,
                rateError: rates.error,
              },
            ];
            update({
              historyAnnual: { periods },
              historyAnnualRead:
                annual.error && !rates.rows.length
                  ? historyReadState(draft.month, periods)
                  : annual.error ||
                      rates.error ||
                      (!rates.rows.length && annual.rows.length) ||
                      rates.rows.some((row) => row.历史占比 === '')
                    ? {
                        status: 'partial',
                        month: draft.month,
                        error:
                          annual.error ||
                          rates.error ||
                          (!rates.rows.length ? '历史占比表未返回记录' : '历史占比表存在空值'),
                      }
                    : historyReadState(draft.month, periods),
            });
          })
          .catch((error) => {
            if (!stop.signal.aborted)
              update({
                historyAnnualRead: {
                  status: 'failed',
                  month: draft.month,
                  error: readFailureText(error),
                },
              });
          });
      }
      const readHistoryPeriod = async (year, readHistory) => {
        stop.signal.throwIfAborted();
        const month = monthOffset(draft.month, -12 * year);
        const requestedMonths =
          year === 4 ? historyComparisonMonths(month) : categoryHistoryMonths(month);
        return {
          month,
          metadata: { requestedMonths },
          ...(await readPart(
            `${month} 历史窗口`,
            () => readHistory(month, requestedMonths),
            previous?.periods?.find((entry) => entry.month === month),
          )),
        };
      };
      const readHistoryIndicators = async () => {
        const readHistory = createCategoryHistoryReader(stop.signal, demandSourcePriority);
        const [periods, annual] = await Promise.all([
          Promise.all([4, 3, 2, 1].map((year) => readHistoryPeriod(year, readHistory))),
          previous?.annual && !previous.annual.error
            ? previous.annual
            : read(() => readAnnualPool(refresh)),
        ]);
        return { periods: periods.reverse(), annual };
      };
      try {
        const plans =
          kind === 'basic' && !previous
            ? readPlanMonths(calculated.recent, stop.signal, demandSourcePriority)
            : null;
        const result =
          kind === 'parameters'
            ? await readHistoryIndicators()
            : {
                periods: await Promise.all(
                  calculated.recent.map(async (month) => {
                    const cached = previous?.periods?.find((entry) => entry.month === month);
                    const [history, report] = await Promise.all([
                      readPart(
                        `${month} 实绩`,
                        () =>
                          readFactMonth('factory-actual', month, stop.signal, demandSourcePriority),
                        cached?.history,
                      ),
                      readPart(
                        `${month} 计划量`,
                        async () =>
                          (await plans)?.get(month) ??
                          readFactMonth('plan-quantity', month, stop.signal, demandSourcePriority),
                        cached?.report,
                      ),
                    ]);
                    return { month, history, report };
                  }),
                ),
              };
        const errors = result.periods.flatMap((period) =>
          kind === 'parameters'
            ? period.error
              ? [`${period.month}：${period.error}`]
              : []
            : [
                ...(period.history.error ? [`${period.month} BI：${period.history.error}`] : []),
                ...(period.report.error ? [`${period.month} 计划量：${period.report.error}`] : []),
              ],
        );
        if (result.annual?.error) errors.push(`年度产品池：${result.annual.error}`);
        if (!stop.signal.aborted)
          update({
            [type]:
              kind === 'parameters' ? { periods: result.periods, annual: result.annual } : result,
            [type + 'Read']: { status: 'ready', month: draft.month, error: errors.join('；') },
          });
      } catch (error) {
        if (!stop.signal.aborted)
          update({
            [type + 'Read']: {
              status: 'failed',
              month: draft.month,
              error: readFailureText(error),
            },
          });
      }
    };
    react.useEffect(() => {
      let current = true;
      if (active && hasMpsSource())
        ready.then(() => {
          if (current) {
            const retryFailed = appliedRetry.current !== retry;
            appliedRetry.current = retry;
            void load(false, retryFailed);
          }
        });
      return () => {
        current = false;
        controller.current?.abort();
      };
    }, [active, draft.month, retry]);
    react.useEffect(() => {
      if (
        !active ||
        !readWindow ||
        kind !== 'parameters' ||
        !historyReadAttempt ||
        !recentDemandSettled
      )
        return;
      const stop = new AbortController();
      update({ historyWindowRead: { status: 'loading', month: draft.month } });
      void readHistoryWindow(draft.month, stop.signal, samePeriodHistory)
        .then((historyWindow) => {
          if (!stop.signal.aborted)
            update({
              historyWindow,
              historyWindowRead: historyReadState(draft.month, historyWindow.periods),
            });
        })
        .catch((error) => {
          if (!stop.signal.aborted)
            update({
              historyWindowRead: { status: 'failed', month: draft.month, error: error.message },
            });
        });
      return cancelOnSourceReset(() => stop.abort());
    }, [active, readWindow, kind, draft.month, historyReadAttempt, recentDemandSettled]);
    const isShare = preview === '去年发运占比' || preview === '销售提报占比';
    const sharesVisible =
      kind === 'parameters' &&
      contextActive &&
      (isShare ||
        draft.historyAnnualRead?.status !== 'loading' ||
        draft.planRatesRead?.status === 'ready');
    const workflow = react.useMemo(
      () =>
        sharesVisible
          ? buildMpsWorkflow(
              Object.fromEntries(shareInputs.map((field) => [field, draft[field]])),
              relations,
              null,
            )
          : null,
      [sharesVisible, relations, ...shareInputs.map((field) => draft[field])],
    );
    const shares =
      workflow?.rows.filter(
        (row) =>
          row.month === draft.month &&
          row.code &&
          matchesCategories(row.category, selectedCategories),
      ) ?? [];
    const fullChecks = react.useMemo(
      () =>
        sourceCheckRows(
          current && kind === 'basic' ? draft.sourceChecks : null,
          ['loading', 'failed'].includes(draft.productsRead?.status)
            ? []
            : sourceProductMappings(draft.products, draft.productRaw),
        ),
      [
        current,
        draft.sourceChecks,
        draft.products,
        draft.productRaw,
        draft.productsRead,
        draft.pull,
        kind,
      ],
    );
    const checks = {
      ...fullChecks,
      rows: fullChecks.rows.filter((row) => matchesCategories(row.category, selectedCategories)),
      categories: fullChecks.categories.filter((category) =>
        matchesCategories(category, selectedCategories),
      ),
      details: fullChecks.details.filter(
        (row) =>
          (!row['产品编码'] && (row['原因'] || '').startsWith('读取失败：')) ||
          matchesCategories(row['大类'] || row['源分类'] || row['源大类'], selectedCategories),
      ),
      excluded: fullChecks.excluded.filter((row) =>
        matchesCategories(row['大类'] || row['源大类'], selectedCategories),
      ),
    };
    react.useEffect(() => setPage(0), [selectedCategories]);
    const basicAnomalies = checks.details.filter((row) => row['原因'] || row['缺项原因']);
    const basicDetails = [
      ...basicAnomalies,
      ...checks.details.filter((row) => !row['原因'] && !row['缺项原因']),
    ];
    const calendarHistorical = current && kind === 'parameters' ? categorySources.history : [];
    const historical =
      kind === 'parameters'
        ? festivalDemandBasis(draft, calendarHistorical).history
        : calendarHistorical;
    const matchesDimension = react.useMemo(
      () => createDimensionCategoryMatcher(draft.products, selectedCategories),
      [draft.products, selectedCategories],
    );
    const comparisonMonths = new Set(
      calculated.historical.flatMap((row) => row.years.map((year) => year.month)),
    );
    const productName = react.useMemo(
      () => createProductNameLookup(draft.products),
      [draft.products],
    );
    const historicalRows = historical
      .filter(
        (row) =>
          comparisonMonths.has(row['月份']) &&
          (!dimension || row['维度类型'] === dimension) &&
          (!base || row['基地'] === base) &&
          matchesDimension(row),
      )
      .map((row) => ({
        ...row,
        产品名称: row['维度类型']?.endsWith('产品')
          ? productName(row['维度值']) ||
            (row['产品名称'] ? `${row['产品名称']}（来源：历史发货）` : '')
          : '',
      }));
    const growthAnomalies =
      kind === 'parameters'
        ? [
            ...calculated.growthAnomalies.filter((row) =>
              matchesCategories(row.category, selectedCategories),
            ),
            ...growthSourceAnomalies(historical.filter(matchesDimension)),
          ]
        : [];
    const metric =
      preview === '三年环比'
        ? {
            field: 'mom',
            label: '环比系数',
            summary: '三年环比系数',
            denominator: 'priorMonthQuantity',
            period: -1,
          }
        : preview === '三年该月占比'
          ? {
              field: 'share',
              label: '月占比',
              summary: '三年月占比',
              denominator: 'annualQuantity',
            }
          : {
              field: 'yoy',
              label: '同比系数',
              summary: '同比系数',
              denominator: 'priorYearQuantity',
              period: -12,
            };
    const scoped = react.useMemo(
      () =>
        base || dimension !== '基地+大类'
          ? buildCategoryDemand(
              draft,
              undefined,
              (row) =>
                (!dimension || row['维度类型'] === dimension) && (!base || row['基地'] === base),
              categorySources,
            )
          : calculated,
      [draft, calculated, dimension, base, categorySources],
    );
    const comparisonColumns = [
      '大类',
      '目标月份',
      '分子年月',
      ...(draft.festivalBasis ? ['节日对照区间'] : []),
      metric.field === 'share' ? '分母期间' : '分母年月',
      '分子数量',
      '分母数量',
      metric.label,
      '参与平均',
      '排除原因',
    ];
    const visibleHistorical = (
      contextActive && kind === 'parameters' ? scoped.historical : []
    ).filter((row) => matchesCategories(row.category, selectedCategories));
    const comparisonRows = visibleHistorical.flatMap((row) =>
      (row.years ?? []).map((year) => {
        const denominator = year[metric.denominator];
        const ratio =
          metric.field === 'yoy'
            ? year.ratio
            : metric.field === 'mom'
              ? year.mom
              : year.quantity !== null &&
                  denominator !== null &&
                  denominator > 0 &&
                  Number.isFinite(year.quantity / denominator) &&
                  Math.abs(year.quantity / denominator) <= Number.MAX_SAFE_INTEGER
                ? year.quantity / denominator
                : null;
        const reasons =
          metric.field === 'yoy'
            ? year.excludedReasons
            : metric.field === 'mom' && ratio !== null && ratio !== year.quantity / denominator
              ? ['已采用替代值，详见同比环比异常报告']
              : [
                  ...(year.quantity === null ? ['分子数量缺失或无效'] : []),
                  ...(denominator === null
                    ? ['分母数量缺失或无效']
                    : denominator <= 0
                      ? ['分母数量为0或负数']
                      : []),
                  ...(ratio === null && year.quantity !== null && denominator > 0
                    ? ['比值超出有效范围']
                    : []),
                ];
        const source = historicalRows.find(
          (entry) =>
            entry['月份'] === year.month && entry['维度值'] === row.category && entry['对照月份'],
        );
        return {
          大类: row.category,
          目标月份: row.month,
          分子年月: source?.['对照月份'] ?? year.numeratorMonth,
          节日对照区间: source
            ? `${source['推算口径']} ${source['实际开始日期']}至${source['实际结束日期']}`
            : draft.festivalBasis
              ? '自然月'
              : '',
          [metric.field === 'share' ? '分母期间' : '分母年月']:
            metric.field === 'share'
              ? [
                  ...new Set(
                    historicalRows
                      .filter(
                        (source) =>
                          source['月份'] === year.month && source['维度值'] === row.category,
                      )
                      .map((source) => source['财年'])
                      .filter(Boolean),
                  ),
                ].join('、') || '财年缺失'
              : source?.[metric.field === 'mom' ? '上月月份' : '上年同期月份'] ||
                monthOffset(year.month, metric.period),
          分子数量: year.quantity ?? '',
          分母数量: denominator ?? '',
          [metric.label]: ratio ?? '',
          参与平均: ratio !== null ? '是' : '否',
          排除原因: reasons.join('；'),
        };
      }),
    );
    const previewCoefficients = (rows, column) =>
      metric.field === 'mom'
        ? rows.map((row) =>
            Number.isFinite(row[column])
              ? { ...row, [column]: coefficientFormat.format(row[column]) }
              : row,
          )
        : rows;
    const summaryColumns = [
      '大类',
      '目标月份',
      metric.summary,
      metric.field === 'yoy' ? '同比有效年份' : '有效年份',
      '有效组数',
    ];
    const summaryRows = visibleHistorical.map((row) => {
      const valid = comparisonRows.filter(
        (year) =>
          year.大类 === row.category && year.目标月份 === row.month && year.参与平均 === '是',
      );
      return {
        大类: row.category,
        目标月份: row.month,
        [metric.summary]: row[metric.field] ?? '',
        [metric.field === 'yoy' ? '同比有效年份' : '有效年份']: valid.length
          ? `${valid.map((year) => year.分子年月.slice(0, 4)).join('、')}（${valid.length}年）`
          : '无有效年份',
        有效组数: `${valid.length}/3组${valid.length === 3 ? ' · 三年齐备' : ' · 未齐备'}`,
      };
    });
    const historicalColumns = [
      '月份',
      '维度类型',
      '基地',
      '维度值',
      '产品名称',
      '月发货数量',
      ...(metric.field === 'yoy'
        ? ['上年同期月份', '上年同期发货数量', '同比增长率']
        : metric.field === 'mom'
          ? ['上月月份', '上月发货数量', '环比增长率']
          : ['财年', '全国维度财年发货数量', '月发货占财年比例']),
      '粒度状态',
    ];
    const shareRows = (isShare && !showExcluded ? shares : []).map((row) => ({
      大类: row.category,
      基地: row.base,
      产品编码: row.code,
      产品名称: row.name,
      物料组编码: row.group,
      提报期间: row.month,
      历史期间: `${previousFiscalYear(row.month).start}至${previousFiscalYear(row.month).end}`,
      提报数量: row.reportQuantity,
      上一财年发货数量: row.historyQuantity,
      提报大类数量: row.reportLayers.categoryQuantity,
      提报物料组数量: row.reportLayers.groupQuantity,
      提报全国SKU数量: row.reportLayers.skuQuantity,
      提报物料组占比: percent(row.reportLayers.groupShare),
      提报产品占比: percent(row.reportLayers.skuShare),
      提报基地占比: percent(row.reportLayers.baseShare),
      历史大类数量: row.historyLayers.categoryQuantity,
      历史物料组数量: row.historyLayers.groupQuantity,
      历史全国SKU数量: row.historyLayers.skuQuantity,
      历史物料组占比: percent(row.historyLayers.groupShare),
      历史产品占比: percent(row.historyLayers.skuShare),
      历史基地占比: percent(row.historyLayers.baseShare),
      提报占比: percent(row.reportShare),
      原始历史占比: percent(row.rawHistoryLayers?.product),
      原始历史基地占比: percent(row.rawHistoryLayers?.baseShare),
      历史占比: percent(row.historyShare),
      占比处理: row.delisted
        ? '下市品归零'
        : row.historyAudit.shareZeroed
          ? '近三个完整月零发货归零'
          : row.coefficientFallback.join('；') || '按来源占比',
      核对状态:
        [...new Set([...row.missing.reportShare, ...row.missing.historyShare])].join('；') ||
        '已计算',
    }));
    const shareColumns = [
      '大类',
      '基地',
      '产品编码',
      '产品名称',
      '物料组编码',
      '提报期间',
      '历史期间',
      '提报数量',
      '上一财年发货数量',
      '提报占比',
      '原始历史占比',
      '原始历史基地占比',
      '历史占比',
      '占比处理',
      '提报大类数量',
      '提报物料组数量',
      '提报全国SKU数量',
      '提报物料组占比',
      '提报产品占比',
      '提报基地占比',
      '历史大类数量',
      '历史物料组数量',
      '历史全国SKU数量',
      '历史物料组占比',
      '历史产品占比',
      '历史基地占比',
      '核对状态',
    ];
    const excludedRows = (isShare && showExcluded ? (workflow?.excludedSources ?? []) : [])
      .filter(
        (row) => row.month === draft.month && matchesCategories(row.category, selectedCategories),
      )
      .map((row) => ({
        来源: row.source === 'report' ? '销售提报' : '上一财年发货',
        基地: row.base,
        产品编码: row.code,
        产品名称:
          row.name ||
          [
            ...new Set(
              [
                ...(draft.report ?? []),
                ...(draft.history ?? []),
                ...(draft.historyAnnual?.periods ?? []).flatMap((period) => period.rows ?? []),
              ]
                .filter(
                  (item) =>
                    item['产品编码'] === row.code && (!item['基地'] || item['基地'] === row.base),
                )
                .map((item) => item['产品名称'])
                .filter(Boolean),
            ),
          ].join('；'),
        数量: row.quantity,
        原分类: row.category ?? '',
        未对应原因: row.reason,
      }));
    const previewRows = isShare ? (showExcluded ? excludedRows : shareRows) : historicalRows;
    const previewColumns = isShare
      ? showExcluded
        ? ['来源', '基地', '产品编码', '产品名称', '数量', '原分类', '未对应原因']
        : showLayers
          ? shareColumns
          : [
              '大类',
              '基地',
              '产品编码',
              '物料组编码',
              '产品名称',
              '提报数量',
              '上一财年发货数量',
              '提报占比',
              '原始历史占比',
              '原始历史基地占比',
              '历史占比',
              '占比处理',
              '核对状态',
            ]
      : [
          ...historicalColumns,
          ...(draft.festivalBasis ? ['推算口径', '对照月份', '实际开始日期', '实际结束日期'] : []),
        ];
    const basic = preview === '基础核对异常与来源明细';
    const matches = searchProducts(basic ? basicDetails : previewRows, productQuery);
    const pageIndex = Math.min(page, Math.max(0, Math.ceil(matches.length / 25) - 1));
    const matchedPage = matches.slice(pageIndex * 25, (pageIndex + 1) * 25);
    const filter = productSearch(
      h,
      productQuery,
      (text) => {
        setProductQuery(text);
        setPage(0);
      },
      '搜索明细编码或名称',
      productQuery ? '匹配 ' + matches.length + ' 条，仅筛选明细显示' : '',
    );
    const closePreview = () => {
      setProductQuery('');
      setPreview(null);
    };
    const allCategories = !selectedCategories.length;
    const factoryMonths = checks.factoryActuals.filter((row) =>
      calculated.recent.includes(row.month),
    );
    const factoryMonth = factoryMonths.find((row) => row.month === endMonth);
    const factoryTotal =
      factoryMonths.length === 3 && factoryMonths.every((row) => row.national != null)
        ? factoryMonths.reduce((sum, row) => sum + row.national, 0)
        : null;
    const totals = (category, side) => {
      const rows = checks.rows.filter(
        (row) => row.category === category && calculated.recent.includes(row.month),
      );
      const amount = rows.map((row) => row[side]);
      const complete = rows.length === 3 && amount.every((row) => row.quantity !== null);
      const known = amount.filter((row) => row.knownQuantity !== null);
      const sum = known.reduce((value, row) => value + row.knownQuantity, 0);
      const safe = Number.isFinite(sum) && Math.abs(sum) <= Number.MAX_SAFE_INTEGER;
      return {
        quantity: complete && safe ? sum : null,
        display: !safe
          ? '超出可靠范围'
          : known.length
            ? (side === 'actual' ? pieces(sum) : number(sum)) + (complete ? '' : '（已知小计）')
            : '-',
      };
    };
    const basicRows = checks.categories.map((category) => {
      const actual = totals(category, 'actual'),
        plan = totals(category, 'plan');
      const rows = checks.rows.filter(
        (row) => row.category === category && calculated.recent.includes(row.month),
      );
      const latest = rows.find((row) => row.month === endMonth);
      const basis = calculated.bases.find((row) => row.category === category);
      const issues = rows.flatMap((row) =>
        row.issues.map((issue) => `${displayMonth(row.month)} ${issue}`),
      );
      for (const month of calculated.recent)
        if (!rows.some((row) => row.month === month))
          issues.push(`${displayMonth(month)} 尚未读取核对源值`);
      return {
        大类或源分类: category,
        基期实绩:
          latest?.actual.knownQuantity == null
            ? '-'
            : pieces(latest.actual.knownQuantity) +
              (latest.actual.quantity === null ? '（已知小计）' : ''),
        三月实绩: actual.display,
        三月计划量: plan.display,
        三月占比合计: percent(basis?.recentShare),
        全年预估: number(basis?.annualEstimate),
        达成率: percent(basis?.achievementRate),
        核对说明: issues.join('；'),
      };
    });
    if (basicRows.length || (allCategories && factoryMonth)) {
      const bases = checks.categories.map((category) =>
        calculated.bases.find((basis) => basis.category === category),
      );
      const sumValues = (values) => {
        if (!values.length || values.some((value) => value == null)) return null;
        const total = values.reduce((total, value) => total + value, 0);
        return Number.isFinite(total) && Math.abs(total) <= Number.MAX_SAFE_INTEGER ? total : null;
      };
      const sum = (field) => sumValues(bases.map((basis) => basis?.[field]));
      const selectedActual = (months) =>
        sumValues(
          months.flatMap((month) =>
            checks.categories.map(
              (category) =>
                checks.rows.find((row) => row.month === month && row.category === category)?.actual
                  .quantity,
            ),
          ),
        );
      const actual = sum('actual');
      const plan = sum('plan');
      const annual = sum('annualEstimate');
      basicRows.unshift({
        大类或源分类: allCategories ? '全国' : '所选大类合计',
        基期实绩: pieces(allCategories ? factoryMonth?.national : selectedActual([endMonth])),
        三月实绩: pieces(allCategories ? factoryTotal : selectedActual(calculated.recent)),
        三月计划量: number(plan),
        三月占比合计: percent(actual !== null && annual > 0 ? actual / annual : null),
        全年预估: number(annual),
        达成率: percent(actual !== null && plan > 0 ? actual / plan : null),
        核对说明: [
          ...new Set(basicRows.flatMap((row) => (row.核对说明 ? [row.核对说明] : []))),
        ].join('；'),
      });
    }
    const showCheckIssues = basicRows.some((row) => row.核对说明);
    useMpsPart(
      react,
      'source-inputs-' + kind,
      {
        evaluationMonth: draft.month,
        read: state ?? null,
        purpose: 'confirmed category demand and source inputs',
        factors:
          kind === 'parameters'
            ? calculated.historical.map(
                ({ category, month, yoy, yoyYears, yoyValidCount, yoyComplete, mom, share }) => ({
                  category,
                  month,
                  yoy,
                  yoyYears,
                  yoyValidCount,
                  yoyComplete,
                  mom,
                  share,
                }),
              )
            : undefined,
        months:
          kind === 'basic'
            ? checks.months
            : (draft.historicalIndicators?.periods.map((row) => row.month) ?? []),
        rows:
          kind === 'basic' ? basicRows : previewRows.slice(pageIndex * 25, (pageIndex + 1) * 25),
        total: kind === 'basic' ? basicRows.length : previewRows.length,
      },
      kind === 'basic' ? '大类基础源值核对' : '派生指标源值核对',
      contextActive,
    );
    if (kind === 'basic')
      return h(
        'section',
        {
          className: 'dc-card dc-results',
          'aria-label': '大类基础指标源值核对',
        },
        h(
          'div',
          { className: 'dc-card-head mps-report-heading mps-table-heading' },
          h('h3', {}, '大类基础指标 · 源值核对'),
          h(
            'span',
            { className: 'mps-report-period' },
            `${displayMonth(calculated.recent[0])} 至 ${endMonthLabel}`,
          ),
          h(
            'div',
            { className: 'mps-report-actions' },
            h(
              'button',
              { disabled: !active || !hasMpsSource() || busy, onClick: load },
              busy ? '读取中…' : '读取三月源值',
            ),
            h(
              'button',
              {
                disabled: !current,
                onClick: () => {
                  setPreview('基础核对异常与来源明细');
                  setPage(0);
                },
              },
              `查看明细（${basicAnomalies.length}条异常）`,
            ),
            h(
              'button',
              {
                className: 'mps-download',
                disabled: !current || (!checks.rows.length && !checks.details.length),
                onClick: () => {
                  const detailColumns = [
                    '月份',
                    '来源',
                    '基地',
                    '产品编码',
                    '当前产品编码',
                    '产品名称',
                    '源产品名称',
                    '大类',
                    '系列',
                    '物料组',
                    '源大类',
                    '源系列',
                    '数量',
                    '其中赠品',
                    '计划数量',
                    '已知计划数量',
                    '源计划数量',
                    '源记录数',
                    '缺数量条数',
                    '重复键条数',
                    '源日期开始',
                    '源日期结束',
                    '原因',
                  ];
                  const withReason = (row) => ({
                    ...row,
                    原因: [...new Set([row['原因'], row['缺项原因']].filter(Boolean))].join('；'),
                  });
                  return downloadWorkbook(
                    `大类基础源值核对-${calculated.recent[0]}至${endMonth}.xlsx`,
                    [
                      {
                        name: '月度核对',
                        columns: [
                          '评估版本',
                          '评估月份',
                          '源月份',
                          '源分类',
                          'BI源数量',
                          '计划源数量',
                          'BI已知小计',
                          '计划已知小计',
                          '核对比值',
                        ],
                        rows: checks.rows.map((row) => ({
                          评估版本: draft.name,
                          评估月份: draft.month,
                          源月份: row.month,
                          源分类: row.category,
                          BI源数量: row.actual.quantity,
                          计划源数量: row.plan.quantity,
                          BI已知小计:
                            row.actual.quantity === null ? row.actual.knownQuantity : null,
                          计划已知小计: row.plan.quantity === null ? row.plan.knownQuantity : null,
                          核对比值: row.ratio,
                        })),
                      },
                      {
                        name: '全国工厂仓',
                        columns: [
                          '评估版本',
                          '评估月份',
                          '源月份',
                          '全国发货（含赠品）',
                          '其中赠品',
                          '池内发货',
                          '池外发货',
                        ],
                        rows: allCategories
                          ? factoryMonths.map((row) => ({
                              评估版本: draft.name,
                              评估月份: draft.month,
                              源月份: row.month,
                              '全国发货（含赠品）': row.national,
                              其中赠品: row.gifts,
                              池内发货: row.inPool,
                              池外发货: row.outside,
                            }))
                          : [],
                      },
                      {
                        name: '来源明细',
                        columns: detailColumns,
                        rows: checks.details.map(withReason),
                      },
                      {
                        name: '池外待补',
                        columns: detailColumns,
                        rows: checks.excluded.map(withReason),
                      },
                    ].filter(({ rows }) => rows.length),
                  );
                },
              },
              '下载源值核对',
            ),
          ),
        ),
        factoryMonth &&
          h(
            'div',
            { className: 'dc-source-body' },
            h(
              'p',
              {},
              allCategories
                ? `全国按工厂仓实际发货日统计，含赠品和池外产品。大类和测算仅用有效产品池。${endMonthLabel} 全国含赠品 ${pieces(factoryMonth.gifts)} 件，池内 ${pieces(factoryMonth.inPool)} 件，池外 ${pieces(factoryMonth.outside)} 件。`
                : '当前仅显示所选大类的池内工厂仓发货量（含赠品）。选择全部大类可核对全国及池外发货。',
            ),
          ),
        (state?.error || draft.historyAnnualRead?.error) &&
          h(
            'div',
            { className: 'dc-source-body' },
            state?.error && h('p', { role: 'alert' }, state.error),
            draft.historyAnnualRead?.error &&
              h('p', { role: 'alert' }, draft.historyAnnualRead.error),
          ),
        table(
          [
            '大类或源分类',
            '基期实绩',
            '三月实绩',
            '三月计划量',
            '三月占比合计',
            '全年预估',
            '达成率',
            ...(showCheckIssues ? ['核对说明'] : []),
          ],
          basicRows,
          {
            基期实绩: periodHeader(endMonthLabel, '发货'),
            三月实绩: periodHeader(recentPeriodLabel, '发货合计'),
            三月计划量: periodHeader(recentPeriodLabel, '计划量'),
            三月占比合计: periodHeader(recentPeriodLabel, '历史发货占比合计'),
          },
        ),
        preview &&
          h(
            Dialog,
            {
              title: preview,
              close: closePreview,
              className: 'dc-source-detail',
            },
            h(
              'p',
              null,
              `核对期间 ${displayMonth(calculated.recent[0])}至${endMonthLabel} · 异常${basicAnomalies.length}条`,
            ),
            filter,
            table(
              [
                '月份',
                '来源',
                '基地',
                '产品编码',
                '当前产品编码',
                '产品名称',
                '源产品名称',
                '大类',
                '数量',
                '其中赠品',
                '计划数量',
                '已知计划数量',
                '源记录数',
                '缺数量条数',
                '重复键条数',
                '原因',
              ],
              matchedPage,
            ),
            renderTablePagination(h, {
              label: '异常与来源明细',
              page: pageIndex,
              total: matches.length,
              onPageChange: setPage,
              buttonLabels: ['上一页来源明细', '下一页来源明细'],
            }),
          ),
      );
    return h(
      react.Fragment,
      {},
      h(
        'div',
        { className: 'dc-parameter-grid', role: 'region', 'aria-label': '系统派生口径参数' },
        ...['三年同比', '三年环比', '三年该月占比', '去年发运占比', '销售提报占比'].map(
          (name, index) => {
            if (index === 4)
              return h(PlanRates, {
                key: name,
                draft,
                update,
                active,
                needed: planRatesNeeded,
                workflow,
                selectedCategories,
              });
            const field = index === 3 ? 'historyShare' : 'reportShare';
            const available = shares.filter((row) => row[field] !== null).length;
            return h(
              'section',
              { className: 'dc-card dc-parameter', key: name },
              h(
                'div',
                { className: 'dc-card-head' },
                h('h3', {}, name),
                h(
                  'span',
                  { className: 'dc-status' },
                  index < 3
                    ? current
                      ? index === 0
                        ? `${state.error ? '部分原值已读取 · ' : ''}${calculated.historical.filter((row) => row.yoy !== null).length} / ${calculated.historical.length} 项可计算`
                        : state.error
                          ? '部分原值已读取'
                          : '原值已读取'
                      : '待同步原值'
                    : draft.historyAnnualRead?.status === 'loading'
                      ? '全年历史读取中…'
                      : `${available} / ${shares.length} 条可计算`,
                ),
              ),
              h(
                'div',
                { className: 'dc-source-body' },
                h(
                  'p',
                  {},
                  index < 3
                    ? index === 0
                      ? '最近三年逐年汇总同大类数量后计算同比系数，按有效年份等权平均。缺年、零分母或无效年度跳过；全部不可用时留空，实际年份见预览。'
                      : index === 1
                        ? '逐年月发货数量÷上月发货数量，对三个完整年份的环比系数等权平均。异常环比按倍率1试算，原始值见异常报告。'
                        : '逐年月发货数量÷同财年入池基地SKU完整月明细合计，对三个完整年份的月占比等权平均。'
                    : `${previousFiscalYear(draft.month).start}至${previousFiscalYear(draft.month).end}财年占比取自 agents_scm_dimension_rate_mi，按物料组、产品、基地三层连乘。原始发货数量供核对。`,
                ),
              ),
              h(
                'div',
                { className: 'dc-source-actions' },
                h(
                  'button',
                  {
                    disabled: !active || !hasMpsSource() || busy,
                    onClick: () => load(true, Boolean(state?.error)),
                    'aria-label': `读取${name}源值`,
                  },
                  busy ? '读取中…' : index < 3 ? '同步历史源值' : '同步全年历史占比',
                ),
                h(
                  'button',
                  {
                    onClick: () => {
                      if (name === '去年发运占比') setHistoryPreviewMonth(draft.month);
                      setPreview(name);
                      setShowExcluded(false);
                      setShowLayers(false);
                      setPage(0);
                    },
                  },
                  '预览',
                ),
              ),
            );
          },
        ),
      ),
      h(GrowthAnomalyReport, { draft, anomalies: growthAnomalies }),
      state?.error && h('p', { role: 'alert' }, state.error),
      draft.historyAnnualRead?.error && h('p', { role: 'alert' }, draft.historyAnnualRead.error),
      preview &&
        h(
          Dialog,
          {
            title: preview + ' · 源值核对',
            className: !isShare || showLayers || showExcluded ? 'dc-source-detail' : undefined,
            close: closePreview,
            footer: h(
              'button',
              {
                className: 'mps-download',
                disabled:
                  !previewRows.length &&
                  (isShare || (!summaryRows.length && !comparisonRows.length)),
                onClick: () =>
                  downloadWorkbook(
                    `${preview}-源值核对.xlsx`,
                    [
                      {
                        name: '来源明细',
                        columns: isShare && !showExcluded ? shareColumns : previewColumns,
                        rows:
                          isShare && !showExcluded
                            ? shareRows.map((row, index) => ({
                                ...row,
                                提报占比: shares[index].reportShare ?? '',
                                原始历史占比: shares[index].rawHistoryLayers?.product ?? '',
                                原始历史基地占比: shares[index].rawHistoryLayers?.baseShare ?? '',
                                历史占比: shares[index].historyShare ?? '',
                                提报物料组占比: shares[index].reportLayers.groupShare ?? '',
                                提报产品占比: shares[index].reportLayers.skuShare ?? '',
                                提报基地占比: shares[index].reportLayers.baseShare ?? '',
                                历史物料组占比: shares[index].historyLayers.groupShare ?? '',
                                历史产品占比: shares[index].historyLayers.skuShare ?? '',
                                历史基地占比: shares[index].historyLayers.baseShare ?? '',
                              }))
                            : previewRows,
                      },
                      ...(!isShare
                        ? [
                            { name: '指标结果', columns: summaryColumns, rows: summaryRows },
                            {
                              name: '分子分母',
                              columns: comparisonColumns,
                              rows: comparisonRows,
                            },
                          ]
                        : []),
                    ].filter(({ rows }) => rows.length),
                  ),
              },
              '下载源值',
            ),
          },
          h(
            'p',
            { className: 'dc-muted' },
            isShare
              ? `销售提报期间${displayMonth(draft.month)}，取allnum；历史期间${previousFiscalYear(draft.month).start}至${previousFiscalYear(draft.month).end}。与第三步共用财年占比表，原始历史占比为三个层级占比的乘积，历史占比为应用归零规则后的结果。`
              : preview === '三年同比'
                ? '同比系数按最近三年中的有效年份等权平均，实际参与年份逐项列明。'
                : metric.field === 'mom'
                  ? '三年环比系数为各年月发货数量÷上月发货数量，再对三个完整年份等权平均。分母无效或三年未齐备时留空。'
                  : '三年月占比为各年月发货数量÷同财年入池基地SKU完整月明细合计，再对三个完整年份等权平均。分母无效或三年未齐备时留空。',
          ),
          isShare &&
            h(
              'div',
              { className: 'dc-toolbar' },
              h(
                'button',
                {
                  onClick: () => {
                    setShowExcluded(false);
                    setShowLayers(false);
                    setPage(0);
                  },
                },
                '占比明细',
              ),
              h(
                'button',
                {
                  onClick: () => {
                    setShowExcluded(false);
                    setShowLayers(true);
                    setPage(0);
                  },
                },
                '三层分子分母',
              ),
              h(
                'button',
                {
                  onClick: () => {
                    setShowExcluded(true);
                    setPage(0);
                  },
                },
                `未对应记录（${excludedRows.length}）`,
              ),
            ),
          !isShare &&
            h(
              'div',
              { className: 'dc-toolbar' },
              h(
                'label',
                {},
                '维度',
                h(
                  'select',
                  {
                    'aria-label': '历史指标维度',
                    value: dimension,
                    onChange: (event) => {
                      setDimension(event.target.value);
                      setPage(0);
                    },
                  },
                  ['基地+大类'].map((value) => h('option', { value, key: value }, value)),
                ),
              ),
              h(
                'label',
                {},
                '基地',
                h(
                  'select',
                  {
                    'aria-label': '历史指标基地',
                    value: base,
                    onChange: (event) => {
                      setBase(event.target.value);
                      setPage(0);
                    },
                  },
                  h('option', { value: '' }, '全部源基地'),
                  ...[...new Set(historical.map((row) => row['基地']).filter(Boolean))].map(
                    (value) => h('option', { value, key: value }, value),
                  ),
                ),
              ),
            ),
          !isShare && table(summaryColumns, previewCoefficients(summaryRows, metric.summary)),
          !isShare && table(comparisonColumns, previewCoefficients(comparisonRows, metric.label)),
          filter,
          table(previewColumns, matchedPage),
          !previewRows.length &&
            h(
              'p',
              {},
              isShare
                ? '尚无当前版本的基地SKU计算行。'
                : current
                  ? '当前筛选没有可用源记录，请查看读取状态或更换筛选。'
                  : '尚未读取当前评估月的三年源记录，请先同步历史源值。',
            ),
          renderTablePagination(h, {
            label: preview,
            page: pageIndex,
            total: matches.length,
            onPageChange: setPage,
          }),
        ),
    );
  };
}
