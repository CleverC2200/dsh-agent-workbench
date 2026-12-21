import { useDashboardInsight } from '../../../../../shared/use-dashboard-insight';
import {
  chainDashboardEvidence,
  chainStockMetrics,
  chainFulfillmentMetrics,
} from '../../../../../shared/qll-dashboard-insight';
import { inventoryAverageAge, companyAverageAge } from '../../../../../shared/inventory-age';
import { InventorySnapshotTime } from '../../../../../shared/inventory-snapshot-time';
import { BusinessToolbar } from '../../../../../shared/business-toolbar';
import { LocalQueryForm } from '../../../../../shared/local-query-form';
import { sqlQueryError } from '../../../../../shared/query-error.js';
import { QueryErrors } from '../../../../../shared/query-errors';
import { BusinessDateInput } from '../../../../../shared/business-date-input';
import React, { useState, useEffect } from 'react';
import { createPageViewState, usePageViewField } from '../../../../../shared/view-state.js';
import { CategoryHierarchy, BaseHierarchy } from './qll/components/category-hierarchy';
import config from '../../../../sql.config.json';
import { DashboardOverviewSkeleton } from '../dsh-ui/workbench-loading';
import { Tabs } from '../dsh-ui/controls';
import { KpiCard } from './qll';
import { useConfiguredOverview } from '../../../../../shared/use-configured-overview';
import { currentShortageSum } from '../../../../../shared/current-shortage';
import {
  businessDay,
  fulfillmentPercent,
  knownNumber,
} from '../../../../../shared/configured-overview';
import { updateContext } from '../native/context';
import styles from './qll/components/full-chain-workbench.module.css';
import common from '../../../../../shared/restored-workbench.module.css';
const tabs = [
  ['category', '品类结构'],
  ['structure', '组织结构'],
];
const viewState = createPageViewState('inventory-qll');
export default function ConfiguredWorkbench() {
  const [channel, setChannel] = usePageViewField(
    React,
    viewState,
    'scope',
    false,
    (value) => (value ? 'all-channel' : 'company'),
    (value) => value === 'all-channel',
  );
  const [savedTab, setTab] = usePageViewField(React, viewState, 'tab', 'category'),
    [date, setDate] = usePageViewField(React, viewState, 'asOf', businessDay),
    [draft, setDraft] = useState(businessDay),
    [revision, refresh] = useState(0);
  const tab = savedTab === 'structure' ? 'structure' : 'category';
  useEffect(() => {
    if (savedTab !== tab) setTab(tab);
  }, [savedTab, tab, setTab]);
  useEffect(() => setDraft(date), [date]);
  const overviewViews = React.useMemo(
    () =>
      config.overviewViewIds.filter(
        (id) => id !== 'orders' && (channel || id !== 'channel-overview'),
      ),
    [channel],
  );
  const { parts, errors, busy } = useConfiguredOverview(
    config,
    date,
    '',
    revision,
    (v) => updateContext('overview', v),
    undefined,
    overviewViews,
  );
  const partErrors = Object.values(parts) as {
    error?: string;
    errorCode?: string;
  }[];
  const readStatus = [
    ...new Set(
      errors.map((message: string) => {
        const code = partErrors.find((part) => part.error === message)?.errorCode;
        return sqlQueryError({ code, message }).message;
      }),
    ),
  ].join('。');
  const baseStockDate: string | undefined = parts.health?.snapshotDate;
  const branchStockDate: string | undefined = parts['branch-stock']?.snapshotDate;
  const stockSnapshots =
    baseStockDate && baseStockDate === branchStockDate
      ? [{ label: '库存快照', day: baseStockDate }]
      : [
          { label: '基地库存快照', day: baseStockDate },
          { label: '分仓库存快照', day: branchStockDate },
        ];
  const stockReadDate = parts.health?.readDate ?? parts['branch-stock']?.readDate;
  const usingPreviousBatch = typeof stockReadDate === 'string' && stockReadDate < date;
  const branch = parts['branch-stock']?.summary;
  const customer = parts['channel-overview']?.summary;
  const baseQty = knownNumber(parts.health?.summary?.total_qty),
    branchAvailable = knownNumber(branch?.available_qty);
  const stockMetrics = chainStockMetrics(parts);
  const { company: companyQty, baseTurnover, branchTurnover } = stockMetrics;
  const workspace: any = {
    scope: channel ? 'all-channel' : 'company',
    customerObservationRisks: [],
    structure: [
      {
        layer: 'base',
        currentQty: baseQty,
        availableQty: knownNumber(parts.health?.summary?.available_qty),
      },
      {
        layer: 'branch',
        currentQty: knownNumber(branch?.total_qty),
        availableQty: branchAvailable,
      },
    ],
    aging: { over30ByLayer: {} },
    agingDetails: [],
    layerMetrics: {
      base: {
        turnoverDays: baseTurnover,
        averageAgeDays: inventoryAverageAge(parts.health?.summary),
      },
      branch: {
        turnoverDays: branchTurnover,
        averageAgeDays: inventoryAverageAge(branch),
      },
    },
    fulfillment: {
      factory: {
        rate: fulfillmentPercent(parts['factory-overview']?.summary),
        shippedQty: knownNumber(parts['factory-overview']?.summary?.fulfillment_shipped_quantity),
      },
      branch: {
        rate: fulfillmentPercent(parts['branch-overview']?.summary),
        shippedQty: knownNumber(parts['branch-overview']?.summary?.fulfillment_shipped_quantity),
      },
    },
    orderExecution: {
      currentOrderQty: currentShortageSum(parts['current-shortage']?.rows, 'demand'),
      currentBaseOrderQty: currentShortageSum(parts['current-shortage']?.rows, 'demand', '基地'),
      currentBranchOrderQty: currentShortageSum(parts['current-shortage']?.rows, 'demand', '分仓'),
      currentBaseShortageQty: currentShortageSum(
        parts['current-shortage']?.rows,
        'shortage',
        '基地',
      ),
      currentBranchShortageQty: currentShortageSum(
        parts['current-shortage']?.rows,
        'shortage',
        '分仓',
      ),
    },
    kpis: {
      inventoryLevel: {
        current: stockMetrics.inventory,
        companyCurrent: companyQty,
        planCustomerTotal: channel ? knownNumber(customer?.inventory) : null,
        planCustomerDate: parts['channel-overview']?.snapshotDate,
        unit: '件',
      },
      turnover: {
        current: stockMetrics.turnover,
        unit: '天',
        explanation:
          '按基地计划周转、分仓回顾周转的同范围库存和日均量合并计算。客户库存支撑天数分列。',
      },
      aging: {
        current: companyAverageAge(parts.health, parts['branch-stock']),
        unit: '天',
        explanation:
          '同一快照日的基地、分仓批次按库存数量加权；批次货龄为快照日减生产日。最大货龄见库存库龄明细。',
      },
      fulfillment: { current: chainFulfillmentMetrics(parts).rate, unit: '%' },
      orderGap: {
        current: currentShortageSum(parts['current-shortage']?.rows, 'demand'),
        unit: '件',
        explanation: '基地与分仓当前未完成客户订单。',
      },
    },
  };
  const evidence = chainDashboardEvidence(parts, date, channel);
  const modelInsight = useDashboardInsight(evidence, !busy && Object.keys(parts).length > 0);
  const insightAnswer = modelInsight.status === 'ready' ? modelInsight.answer : undefined;
  useEffect(() => {
    updateContext('chainInsight', {
      status: modelInsight.status,
      evidence: !busy ? evidence : null,
      answer: insightAnswer,
    });
  }, [modelInsight.status, insightAnswer, JSON.stringify(evidence), busy]);
  return (
    <main className={`${styles.shell} ${common.root}`}>
      <div className={styles.workspacePanels}>
        <section className={styles.workbench}>
          <BusinessToolbar
            filters={
              <>
                <label className={styles.channelSwitch}>
                  <input
                    type="checkbox"
                    aria-label="含渠道"
                    checked={channel}
                    onChange={(e) => {
                      setChannel(e.target.checked);
                    }}
                    title="含渠道时库存纳入客户在仓；客户使用所选日期之前最近快照，快照日期单独列示"
                  />
                  <span aria-hidden="true" />
                  含渠道
                </label>
                {(baseStockDate || branchStockDate) && (
                  <div
                    className={styles.stockSnapshots}
                    role="status"
                    title="库存快照取每日 09:00（北京时间）数据"
                  >
                    {stockSnapshots.map(({ label, day }) =>
                      day ? (
                        <span key={label}>
                          {label}：<InventorySnapshotTime day={day} />
                        </span>
                      ) : null,
                    )}
                    {usingPreviousBatch && <span>（沿用最近完整批次）</span>}
                  </div>
                )}
              </>
            }
            actions={
              <LocalQueryForm
                className={common.controls}
                onSubmit={(e) => {
                  e.preventDefault();
                  setDate(draft);
                  refresh((n) => n + 1);
                }}
              >
                <BusinessDateInput
                  aria-label="读取时点"
                  required
                  max={businessDay()}
                  value={draft}
                  onValueChange={setDraft}
                />
                <button>查询 / 刷新</button>
              </LocalQueryForm>
            }
          />
          <div className={styles.boardScroll}>
            <QueryErrors errors={errors} />
            {readStatus && <div role="status">{readStatus}</div>}
            {busy && Object.keys(parts).length === 0 ? (
              <DashboardOverviewSkeleton compact />
            ) : (
              <>
                <div
                  className={`${styles.kpiGrid} ${styles.compactKpiGrid} ${common.kpis}`}
                  data-overview-cards="qll"
                  aria-busy={busy}
                >
                  {(
                    ['inventoryLevel', 'turnover', 'aging', 'fulfillment', 'orderGap'] as const
                  ).map((key) => (
                    <KpiCard
                      key={key}
                      metricKey={key}
                      metric={workspace.kpis[key]}
                      workspace={workspace}
                      channelSnapshot={{
                        inventory: knownNumber(customer?.inventory),
                        inTransit: knownNumber(customer?.in_transit),
                        stockDays: knownNumber(customer?.onhand_days),
                        date: parts['channel-overview']?.snapshotDate,
                      }}
                      onOpen={() => setTab('structure')}
                    />
                  ))}
                </div>
                <section
                  className={styles.aiInsight}
                  aria-label="AI 洞察"
                  aria-busy={modelInsight.status === 'loading'}
                >
                  <div className={styles.aiInsightHeading}>
                    <span className={styles.aiInsightIcon} aria-hidden="true" />
                    <strong>AI 洞察</strong>
                  </div>
                  <p>
                    {modelInsight.status === 'ready'
                      ? modelInsight.answer
                      : modelInsight.status === 'error'
                        ? '-'
                        : '正在分析当前库存…'}
                  </p>
                </section>
              </>
            )}
            <section className={styles.detailCard}>
              <Tabs activeTab={tab} onChange={setTab}>
                {tabs.map(([id, label]) => (
                  <Tabs.TabPane key={id} title={label} />
                ))}
              </Tabs>
              {tab === 'category' ? (
                <CategoryHierarchy
                  key={[date, revision].join(':')}
                  date={date}
                  channel={channel}
                  shareOverviewPlan={overviewViews.includes('base')}
                />
              ) : (
                <BaseHierarchy key={[date, revision].join(':')} date={date} channel={channel} />
              )}
            </section>
          </div>
        </section>
      </div>
    </main>
  );
}
