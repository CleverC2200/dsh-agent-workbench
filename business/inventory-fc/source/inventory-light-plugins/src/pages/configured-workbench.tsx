import { FcWarehouseTabs } from './fc-warehouse-tabs';
import './fc-navigation.css';
import { mergeFcSummaries } from '../../../../../shared/fc-overview-merge';
import { inventoryCacheTtl } from '../../../../../shared/inventory-cache-policy';
import { resolveFcDataSnapshot } from '../../../../../shared/fc-data-day';
import { InventorySnapshotTime } from '../../../../../shared/inventory-snapshot-time';
import { useQueryIdentity } from '../../../../../shared/use-query-identity';
import { DashboardOverviewSkeleton, WorkbenchLoading } from '../dsh-ui/workbench-loading';
import { agentSqlConfig } from '../../../../../shared/sql-config';
import { useDashboardInsight } from '../../../../../shared/use-dashboard-insight';
import { branchDashboardEvidence } from '../../../../../shared/fc-dashboard-insight';
import {
  formatChainValue as show,
  formatChainValueParts,
} from '../../../../../shared/full-chain-display';
import { readFcWarehouseDirectory, type FcWarehouse } from './fc-warehouse-directory';
import { WarehouseGroupTabs, type FcWarehouseGroup } from './fc/components/warehouse-group-tabs';
import { fcWarehouseOption, presentFcWarehouses } from './fc-warehouse-presentation';
import { refreshConfiguredQueries } from '../../../../../shared/query-cache';
import { inventoryAverageAge } from '../../../../../shared/inventory-age';
import { FcPersistencePanel } from './fc-persistence-panel';
import { readFcActionRows, applyFcPlan, summarizeFcRows } from './fc-workflow';
import { validateFcCycleRules, type FcCycleRule } from '../../../../../shared/fc-cycle-rules';
import {
  FcConfiguredList,
  FcConfirmationDirectory,
  FcWorkflowProvider,
  fcTrialScope,
  useFcWorkflow,
} from './configured-fc-list';
import { configuredCycleState } from '../native/memory-storage';
import { Modal } from '../dsh-ui/controls';
import { WarehouseSelect } from './fc/components/warehouse-select';
import { WorkbenchSearch } from '../../../../../shared/workbench-search';
import { BusinessToolbar } from '../../../../../shared/business-toolbar';
import { LocalQueryForm } from '../../../../../shared/local-query-form';
import { isInventoryTransportFailure } from '../../../../../shared/query-error.js';
import { QueryErrors } from '../../../../../shared/query-errors';
import { useState, useEffect, useRef, useMemo, useId } from 'react';
import config from '../../../../sql.config.json';
import { readConfiguredFacts } from '../../../../../shared/configured-facts';
import { fcCurrentMetric } from '../../../../../shared/fc-current-metrics';
import { currentShortageSum } from '../../../../../shared/current-shortage';
import { fcPlannedReader } from './fc-planned-page';
import { FcCurrentOrders } from './fc-current-orders';
import { originalFcView } from '../../../../../shared/original-business-views';
import {
  ConfiguredFactsPage,
  type ConfiguredListState,
} from '../../../../../shared/configured-facts-page';
import { useConfiguredOverview } from '../../../../../shared/use-configured-overview';
import {
  businessDay,
  fulfillmentPercent,
  knownNumber,
} from '../../../../../shared/configured-overview';
import { updateContext } from '../native/context';
import './fc.css';
import common from '../../../../../shared/restored-workbench.module.css';
const navigationSettleMs = 250;
const tabs = [
  ['replenishment', '补货确认'],
  ['orders', '当前订单'],
  ['structure', '货龄结构'],
  ['plan', '分仓计划'],
  ['base', '基地资源'],
  ['operations', '运营观察'],
];
const views: Record<string, string[]> = {
  replenishment: ['replenishment'],
  orders: ['orders'],
  structure: ['inventory'],
  plan: ['plan'],
  base: ['base-resources'],
  operations: ['cost'],
};
export default function ConfiguredWorkbench() {
  return (
    <FcWorkflowProvider>
      <DailyWorkbench />
    </FcWorkflowProvider>
  );
}
function DailyWorkbench() {
  const identity = useQueryIdentity();
  const [calendarDay, setCalendarDay] = useState(businessDay);
  const [reload, setReload] = useState(0);
  const [warehouseGroup, setWarehouseGroup] = useState<FcWarehouseGroup>('branch');
  const [state, setState] = useState<
    | { kind: 'loading' }
    | {
        kind: 'ready';
        identity: number;
        warehouseGroup: FcWarehouseGroup;
        batchId?: string;
        businessDate: string;
        stockDate: string | null;
        revision: number;
        refreshError?: string;
      }
    | { kind: 'failed'; identity: number; warehouseGroup: FcWarehouseGroup; message: string }
  >({ kind: 'loading' });
  const activeConfig = agentSqlConfig(config);
  useEffect(() => {
    const syncDay = () => setCalendarDay(businessDay());
    window.addEventListener('focus', syncDay);
    document.addEventListener('visibilitychange', syncDay);
    return () => {
      window.removeEventListener('focus', syncDay);
      document.removeEventListener('visibilitychange', syncDay);
    };
  }, []);
  useEffect(() => {
    if (!activeConfig.dailySummary) return;
    const controller = new AbortController();
    void resolveFcDataSnapshot(activeConfig, calendarDay, {
      signal: controller.signal,
      warehouseGroup,
    }).then(
      (snapshot) => {
        if (!controller.signal.aborted)
          setState({ kind: 'ready', identity, warehouseGroup, ...snapshot, revision: reload });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((previous) =>
          previous.kind === 'ready' &&
          previous.identity === identity &&
          previous.warehouseGroup === warehouseGroup &&
          previous.stockDate &&
          isInventoryTransportFailure(error)
            ? { ...previous, refreshError: '刷新暂未成功，继续显示最近一次读取的库存快照。' }
            : {
                kind: 'failed',
                identity,
                warehouseGroup,
                message: error instanceof Error ? error.message : '汇总日期读取失败',
              },
        );
      },
    );
    return () => controller.abort();
  }, [identity, calendarDay, reload, activeConfig, warehouseGroup]);
  const retry = () => {
    refreshConfiguredQueries();
    setReload((n) => n + 1);
  };
  const selected =
    state.kind !== 'loading' &&
    state.identity === identity &&
    state.warehouseGroup === warehouseGroup
      ? state
      : undefined;
  const ready = selected?.kind === 'ready' ? selected : undefined;
  const snapshotError = selected?.kind === 'failed' ? selected.message : undefined;
  return (
    <WorkbenchBody
      date={ready?.businessDate ?? calendarDay}
      ordersAsOf={calendarDay}
      stockDate={ready?.stockDate}
      batchId={ready?.batchId}
      revision={ready?.revision ?? reload}
      refreshError={ready?.refreshError}
      usingPreviousBatch={!!ready?.stockDate && ready.businessDate < calendarDay}
      warehouseGroup={warehouseGroup}
      onWarehouseGroupChange={setWarehouseGroup}
      scopeReady={!!ready || !activeConfig.dailySummary}
      snapshotError={snapshotError}
      onDataRefresh={retry}
    />
  );
}
function WorkbenchBody({
  date,
  ordersAsOf,
  stockDate,
  revision,
  refreshError,
  usingPreviousBatch,
  batchId,
  warehouseGroup,
  onWarehouseGroupChange,
  scopeReady,
  snapshotError,
  onDataRefresh,
}: {
  date: string;
  ordersAsOf: string;
  stockDate?: string | null;
  revision: number;
  refreshError?: string;
  usingPreviousBatch?: boolean;
  batchId?: string;
  warehouseGroup: FcWarehouseGroup;
  onWarehouseGroupChange: (group: FcWarehouseGroup) => void;
  scopeReady: boolean;
  snapshotError?: string;
  onDataRefresh: () => void;
}) {
  const {
    trial,
    setTrial,
    planningPlans,
    setPlanningPlans,
    recordVersion,
    listSearch,
    setListSearch,
  } = useFcWorkflow();
  const readPlannedFacts = useMemo(() => fcPlannedReader(planningPlans), [planningPlans]);
  const warehouseGroupId = useId();
  const groupWarehouses = useRef<Record<FcWarehouseGroup, string>>({
    branch: '',
    base: '',
  });
  const [warehouse, setWarehouse] = useState('');
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>([]);
  const [management, setManagement] = useState<'overview' | 'actions'>('overview');
  const [operationSearch, setOperationSearch] = useState('');
  const listStates = useRef<Record<string, ConfiguredListState>>({});
  const orderStates = useRef<Record<string, { warehouse: string; shortageOnly: boolean }>>({});
  const searches = useRef<Record<string, string>>({});
  const changeWarehouse = (next: string) => {
    if (warehouse === next) return;
    searches.current[warehouse] = listSearch;
    setListSearch(searches.current[next] ?? '');
    groupWarehouses.current[warehouseGroup] = next;
    setWarehouse(next);
  };
  const changeWarehouseGroup = (next: FcWarehouseGroup) => {
    if (next === warehouseGroup) return;
    searches.current[warehouse] = listSearch;
    const selected = groupWarehouses.current[next];
    setListSearch(searches.current[selected] ?? '');
    setWarehouse(selected);
    setWarehouseLoading(true);
    onWarehouseGroupChange(next);
    setOperationSearch('');
    setTrial(null);
  };
  const [warehouses, setWarehouses] = useState<FcWarehouse[]>([]);
  const scopedWarehouses = useMemo(
    () => presentFcWarehouses(warehouses, warehouseGroup),
    [warehouses, warehouseGroup],
  );
  const directoryCache = useRef(new Map<string, { at: number; rows: FcWarehouse[] }>());
  const [warehouseLoading, setWarehouseLoading] = useState(true);
  const hasWarehouseScope =
    warehouseGroup === 'branch' ||
    (!warehouseLoading && scopedWarehouses.some((item) => item.warehouse_code === warehouse));
  const dataReady = scopeReady && hasWarehouseScope;
  const [warehouseRevision, reloadWarehouses] = useState(0);
  const [warehouseError, setWarehouseError] = useState('');
  const [tab, setTab] = useState('replenishment'),
    [cycleDays, setCycleDays] = useState(
      () => configuredCycleState.read() ?? config.replenishmentPolicy.defaultCycleDays,
    ),
    [cycleDraft, setCycleDraft] = useState(String(cycleDays)),
    [cycleOpen, setCycleOpen] = useState(false),
    [cycleWarehouse, setCycleWarehouse] = useState(() => configuredCycleState.warehouse()),
    [cycleRules, setCycleRules] = useState<FcCycleRule[]>(() => configuredCycleState.rules()),
    [ruleDraft, setRuleDraft] = useState<FcCycleRule[]>([]),
    [cycleError, setCycleError] = useState(''),
    [planningError, setPlanningError] = useState('');
  useEffect(() => {
    const plans = planningPlans;
    setTrial(null);
    setPlanningError('');
    if (!dataReady || !plans?.length || !warehouse) return;
    const controller = new AbortController();
    void readFcActionRows(
      {
        config,
        viewId: 'replenishment',
        input: {
          asOf: date,
          filters: warehouse ? { warehouse_code: warehouse } : {},
          cycleDays,
          fcCycleRules: cycleRules,
          fcCycleWarehouse: cycleWarehouse,
        },
      },
      controller.signal,
    )
      .then((rows) => {
        if (!controller.signal.aborted) {
          const calculated = rows.map((row) => applyFcPlan(row, plans, date, cycleDays));
          const key = (row: (typeof calculated)[number]) =>
            `${String(row.warehouse_code).length}:${row.warehouse_code}${row.sku}`;
          setTrial({
            scope: fcTrialScope(date, cycleDays, warehouse),
            plans,
            positivePlanKeys: calculated.filter((row) => Number(row.recommended_qty) > 0).map(key),
            zeroPlanKeys: calculated.filter((row) => !(Number(row.recommended_qty) > 0)).map(key),
            ...summarizeFcRows(calculated),
          });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setPlanningError('重新计算失败，请重新读取计划：' + error.message);
      });
    return () => controller.abort();
  }, [
    date,
    warehouse,
    cycleDays,
    cycleWarehouse,
    JSON.stringify(cycleRules),
    revision,
    planningPlans,
    setTrial,
    dataReady,
    batchId,
  ]);
  useEffect(
    () =>
      configuredCycleState.subscribe(() => {
        setCycleDays(configuredCycleState.read() ?? config.replenishmentPolicy.defaultCycleDays);
        setCycleRules(configuredCycleState.rules());
        setCycleWarehouse(configuredCycleState.warehouse());
      }),
    [],
  );
  useEffect(() => {
    if (!scopeReady) return;
    const key = JSON.stringify([date, batchId, warehouseRevision, warehouseGroup]);
    const cached = directoryCache.current.get(key);
    if (cached && Date.now() - cached.at < inventoryCacheTtl(config.agentId)) {
      setWarehouses(cached.rows);
      setWarehouseLoading(false);
      setWarehouseError('');
      return;
    }
    const task = new AbortController();
    setWarehouseLoading(true);
    setWarehouseError('');
    setWarehouses([]);
    void readFcWarehouseDirectory(config, date, task.signal, undefined, warehouseGroup)
      .then((rows) => {
        if (!task.signal.aborted) {
          if (rows.length) directoryCache.current.set(key, { rows, at: Date.now() });
          else directoryCache.current.delete(key);
          setWarehouses(rows);
        }
      })
      .catch(() => {
        if (!task.signal.aborted) {
          setWarehouses([]);
          setWarehouseError(
            (warehouseGroup === 'base' ? '基地仓' : '分仓') + '列表加载失败，请刷新重试',
          );
        }
      })
      .finally(() => {
        if (!task.signal.aborted) setWarehouseLoading(false);
      });
    return () => task.abort();
  }, [date, batchId, revision, warehouseRevision, warehouseGroup, scopeReady]);
  useEffect(() => {
    const clear = () => {
      directoryCache.current.clear();
      setWarehouse('');
      onWarehouseGroupChange('branch');
      groupWarehouses.current = { branch: '', base: '' };
      setSelectedWarehouses([]);
      setOperationSearch('');
      listStates.current = {};
      orderStates.current = {};
      searches.current = {};
      setWarehouses([]);
      reloadWarehouses((n) => n + 1);
    };
    window.addEventListener('gea-identity-changed', clear);
    return () => window.removeEventListener('gea-identity-changed', clear);
  }, []);
  const selectedDirectory = scopedWarehouses.filter((item) =>
    warehouseGroup === 'base'
      ? item.warehouse_code === warehouse
      : !selectedWarehouses.length || selectedWarehouses.includes(item.warehouse_code),
  );
  useEffect(() => {
    if (
      !scopeReady ||
      warehouseLoading ||
      (warehouseGroup === 'branch' && management !== 'actions')
    )
      return;
    const options = warehouseGroup === 'base' ? scopedWarehouses : selectedDirectory;
    if (!options.some((item) => item.warehouse_code === warehouse)) {
      changeWarehouse(options[0]?.warehouse_code ?? '');
    }
  }, [
    scopeReady,
    warehouseGroup,
    management,
    warehouseLoading,
    scopedWarehouses,
    selectedDirectory,
    warehouse,
  ]);
  const showOverview = dataReady && management === 'overview';
  const showBusinessList =
    dataReady &&
    (management === 'overview' ||
      (!!warehouse && selectedDirectory.some((item) => item.warehouse_code === warehouse)));
  const multiWarehouseCodes =
    warehouseGroup === 'branch' && selectedWarehouses.length > 1 ? selectedWarehouses : undefined;
  const overviewWarehouse =
    warehouseGroup === 'base'
      ? warehouse
      : selectedWarehouses.length === 1
        ? selectedWarehouses[0]
        : '';
  const overviewScope = multiWarehouseCodes?.join(',') || overviewWarehouse;
  const overviewName = overviewScope
    ? selectedDirectory.map((item) => item.warehouse_name ?? item.warehouse_code).join('、') ||
      overviewScope
    : '全部分仓';
  const scopeFilters: Record<string, string> = warehouse ? { warehouse_code: warehouse } : {};
  const { parts, errors, busy } = useConfiguredOverview(
    config,
    date,
    '',
    revision,
    (value) => updateContext('overview', value),
    cycleDays,
    config.overviewViewIds.filter(
      (id) => !['shipments', 'branch-supply', 'branch-supply-current'].includes(id),
    ),
    cycleRules,
    overviewWarehouse,
    cycleWarehouse,
    multiWarehouseCodes,
    showOverview,
    batchId,
    ordersAsOf,
  );
  const order = parts.orders?.summary,
    plan = parts.replenishment?.summary;
  const orderPeriod = parts.orders?.period;
  const trialActive =
    !!overviewWarehouse && trial?.scope === fcTrialScope(date, cycleDays, overviewWarehouse);
  const recommended = trialActive
    ? trial.recommended
    : (knownNumber(plan?.recommended_qty) ?? knownNumber(plan?.known_recommended_qty));
  const missingRecommendations = trialActive
    ? trial.missingCount
    : (knownNumber(plan?.missing_calculation_count) ?? 0);
  const forecastDays = trialActive
    ? trial.forwardTurnover
    : knownNumber(plan?.forecast_turnover_days);
  const targetTurnQty = knownNumber(plan?.target_turn_qty);
  const targetTurnDaily = knownNumber(plan?.target_turn_daily);
  const targetTurnover = trialActive
    ? trial.targetTurnover
    : targetTurnQty !== null && targetTurnDaily !== null && targetTurnDaily > 0
      ? targetTurnQty / targetTurnDaily
      : null;
  const reviewTurnover = knownNumber(plan?.historical_turnover_days);
  const turnoverGap =
    reviewTurnover !== null && targetTurnover !== null ? reviewTurnover - targetTurnover : null;
  const branchStock = parts['branch-stock']?.summary;
  const insightEvidence = branchDashboardEvidence({
    warehouseCode: overviewScope,
    warehouseName: overviewName,
    asOf: date,
    cycleDays,
    parts,
    localPlanTrial: !!trialActive,
    forecastDays,
    recommendedQty: recommended,
    missingCalculationCount: missingRecommendations,
    currentOrderShortageQty: currentShortageSum(parts['current-shortage']?.rows, 'shortage'),
  });
  const modelInsight = useDashboardInsight(
    insightEvidence,
    dataReady && !busy && Object.keys(parts).length > 0,
  );
  const insightAnswer = modelInsight.status === 'ready' ? modelInsight.answer : undefined;
  useEffect(() => {
    updateContext('dashboardAIInsight', {
      scope: overviewScope || '全部分仓',
      status: modelInsight.status,
      source: 'model',
      text: modelInsight.status === 'ready' ? modelInsight.answer : undefined,
    });
  }, [overviewScope, modelInsight.status, insightAnswer]);
  const currentDemand = fcCurrentMetric(parts['current-shortage']?.rows, 'demand');
  const currentAllocated = fcCurrentMetric(parts['current-shortage']?.rows, 'allocated');
  const currentGap = fcCurrentMetric(parts['current-shortage']?.rows, 'shortage');
  const cards = [
    {
      title: '当前库存',
      description:
        '回顾周转用当前库存除以近30日日均发货量。展望周转用可用库存加调拨在途量，除以未来30日日均计划出货量。按同范围合计后计算。',
      value: knownNumber(branchStock?.total_qty),
      unit: '件',
      color: 'blue',
      details: [
        ['回顾周转', reviewTurnover, '天'],
        ['展望周转（含在途）', forecastDays, '天'],
        ['目标周转', targetTurnover, '天'],
        ['天数差额', turnoverGap, '天'],
      ],
    },
    {
      title: '平均货龄',
      description: parts['branch-stock']?.ageBoundaryError
        ? '超龄批次未通过同日核对，暂不展示超过90天的数量'
        : '超龄不含第90天，滞库风险含第60天和全部超龄库存，两项不可相加。',
      value: inventoryAverageAge(branchStock),
      unit: '天',
      color: 'purple',
      details: [
        ['超龄(>90天)库存量', knownNumber(branchStock?.days91_plus_qty), '件'],
        ['滞库(≥60天)风险量', knownNumber(branchStock?.overaged_qty), '件'],
      ],
    },
    {
      title: '订单满足率',
      description: '当月考核订单，按同范围最终需求与缺货量统计。',
      value: fulfillmentPercent(order),
      unit: '%',
      color: 'green',
      details: [
        ['考核需求量', knownNumber(order?.fulfillment_order_quantity), '件'],
        ['满足量', knownNumber(order?.fulfillment_shipped_quantity), '件'],
      ],
    },
    {
      title: '待补货量',
      value: recommended,
      unit: '件',
      color: 'red',
      details: [
        ['调拨备单量', knownNumber(plan?.known_preparing), '件'],
        ['调拨在途量', knownNumber(plan?.known_in_transit), '件'],
      ],
    },
    {
      title: '当前订单',
      value: currentDemand.value,
      partial: currentDemand.partial,
      unit: '件',
      color: 'amber',
      description: '当前未完成客户订单。',
      details: [
        ['缺货量', currentGap.value, '件'],
        ['分仓已占用', currentAllocated.value, '件'],
      ],
    },
  ];
  return (
    <main className={`agent-root fc-redesign ${common.root}`} data-management={management}>
      <div className="agent-shell">
        <BusinessToolbar
          filters={
            <>
              <nav className="fc-management-switch" aria-label="管理视图">
                {(
                  [
                    ['overview', '运营管理'],
                    ['actions', '操作管理'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={management === id}
                    className={management === id ? 'active' : ''}
                    aria-current={management === id ? 'page' : undefined}
                    onClick={() => setManagement(id)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <WarehouseGroupTabs
                value={warehouseGroup}
                onChange={changeWarehouseGroup}
                id={warehouseGroupId}
              />
              <WarehouseSelect
                key={warehouseGroup}
                label={warehouseGroup === 'base' ? '选择基地仓' : '选择分仓'}
                value={warehouseGroup === 'base' ? warehouse : ''}
                values={warehouseGroup === 'branch' ? selectedWarehouses : undefined}
                onValuesChange={(values) => {
                  setSelectedWarehouses(values);
                  if (values.length === 1) changeWarehouse(values[0]);
                }}
                disabled={
                  !scopeReady ||
                  warehouseLoading ||
                  (warehouseGroup === 'base' && !scopedWarehouses.length)
                }
                options={[
                  ...(warehouseGroup === 'branch'
                    ? [{ id: '', name: warehouseLoading ? '分仓加载中…' : '全部分仓' }]
                    : []),
                  ...scopedWarehouses.map(fcWarehouseOption),
                ]}
                onChange={(value) => {
                  changeWarehouse(value);
                  setTrial(null);
                }}
              />
              {warehouseError && <span role="status">{warehouseError}</span>}
              <button
                type="button"
                className="warehouse-cycle-context"
                aria-label="补货周期配置"
                aria-haspopup="dialog"
                onClick={() => {
                  setCycleDraft(String(cycleDays));
                  setRuleDraft(cycleRules);
                  setCycleError('');
                  setCycleOpen(true);
                }}
              >
                补货周期{' '}
                <strong>
                  {cycleDays}天
                  {cycleDays === config.replenishmentPolicy.defaultCycleDays ? '（默认）' : ''}
                </strong>
              </button>
            </>
          }
          actions={
            <LocalQueryForm
              className={common.controls}
              onSubmit={(e) => {
                e.preventDefault();
                onDataRefresh();
              }}
            >
              {stockDate && (
                <span title="库存快照取每日 09:00（北京时间）数据">
                  库存快照：
                  <InventorySnapshotTime day={stockDate} />
                  {usingPreviousBatch ? '（沿用最近完整批次）' : null}
                </span>
              )}
              <button className="secondary-button">刷新</button>
            </LocalQueryForm>
          }
          navigation={
            scopeReady && management === 'actions' && warehouseGroup === 'branch' ? (
              <div className="fc-navigation-stack">
                <FcWarehouseTabs
                  rows={selectedDirectory}
                  value={warehouse}
                  onChange={changeWarehouse}
                  loading={warehouseLoading}
                  all={selectedWarehouses.length === 0}
                />
              </div>
            ) : undefined
          }
        />
        <div
          className="agent-layout without-ai workspace-only"
          role="tabpanel"
          aria-labelledby={`${warehouseGroupId}-${warehouseGroup}`}
        >
          <section className="workspace">
            {!scopeReady &&
              (snapshotError ? (
                <div role="alert">
                  <p>{snapshotError}</p>
                  <button type="button" onClick={onDataRefresh}>
                    重新读取数据
                  </button>
                </div>
              ) : (
                <WorkbenchLoading compact />
              ))}
            {scopeReady &&
              warehouseGroup === 'base' &&
              !warehouseLoading &&
              !warehouseError &&
              !scopedWarehouses.length && <div role="status">当前账号暂无可见基地仓</div>}
            {dataReady && (
              <QueryErrors errors={[...errors, ...(planningError ? [planningError] : [])]} />
            )}
            {refreshError && <div role="status">{refreshError}</div>}
            {dataReady && (
              <FcPersistencePanel
                showControls={false}
                plans={planningPlans}
                days={cycleDays}
                rules={cycleRules}
                cycleWarehouse={cycleWarehouse}
                refreshKey={revision}
                onCycles={(days, rules, warehouse, version) => {
                  configuredCycleState.save(days, rules, warehouse);
                  if (version)
                    recordVersion(warehouse, 'cycles', {
                      revision: version,
                      value: { days, rules },
                    });
                }}
                onPlans={async (plans, signal, version, warehouse) => {
                  signal.throwIfAborted();
                  setPlanningPlans([
                    ...planningPlans.filter((p) => p.warehouseCode !== warehouse),
                    ...plans,
                  ]);
                  if (version && warehouse)
                    recordVersion(warehouse, 'plans', { revision: version, value: { plans } });
                }}
              />
            )}

            {showOverview &&
              (busy && Object.keys(parts).length === 0 ? (
                <DashboardOverviewSkeleton compact />
              ) : (
                <>
                  <div
                    className={`kpi-grid safety-stock-kpis fc-compact-kpis ${common.kpis}`}
                    data-overview-cards="fc"
                    aria-busy={busy}
                  >
                    {cards.map((c) => (
                      <article
                        key={c.title}
                        className={`kpi-card ${c.color}`}
                        title={[
                          c.title === '平均货龄'
                            ? '按有效批次库存数量加权；批次货龄为库存快照日减生产日。最大货龄见货龄结构明细。'
                            : c.description,
                          c.title === '待补货量' && missingRecommendations > 0
                            ? `已忽略 ${missingRecommendations} 项异常或缺失记录。`
                            : null,
                          c.title === '当前订单' && c.partial
                            ? '按有效记录计算，明细中缺失项显示 -。'
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        <details open>
                          <summary>
                            <span className="kpi-title">
                              <span>{c.title}</span>
                            </span>
                            <span className={`kpi-value ${c.color}`}>
                              {formatChainValueParts(c.value, c.unit).value}
                              {formatChainValueParts(c.value, c.unit).unit && (
                                <small>{formatChainValueParts(c.value, c.unit).unit}</small>
                              )}
                            </span>
                          </summary>
                          <dl>
                            {c.details.map(([label, value, unit]) => (
                              <div key={String(label)}>
                                <dt>{label}</dt>
                                <dd>{show(value as number | null, String(unit))}</dd>
                              </div>
                            ))}
                            {c.title === '订单满足率' && order && orderPeriod?.end && (
                              <div>
                                <dt>统计截止</dt>
                                <dd>
                                  <time dateTime={orderPeriod.end}>{orderPeriod.end}</time>
                                </dd>
                              </div>
                            )}
                          </dl>
                        </details>
                      </article>
                    ))}
                  </div>
                  <section
                    className="priority-analysis fc-dashboard-insight"
                    aria-label="AI 洞察"
                    aria-busy={modelInsight.status === 'loading'}
                  >
                    <h3>
                      <span className="analysis-label">AI 洞察</span>
                    </h3>
                    {modelInsight.status === 'ready' ? (
                      <details className="fc-insight-text">
                        <summary title="展开或收起完整洞察">
                          {modelInsight.answer.replace(/\s*\n+\s*/g, ' ')}
                        </summary>
                      </details>
                    ) : (
                      <p role={modelInsight.status === 'error' ? 'status' : undefined}>
                        {modelInsight.status === 'error' ? '-' : 'AI 洞察生成中…'}
                      </p>
                    )}
                  </section>
                </>
              ))}
            {showBusinessList && (
              <section
                className={`fc-list-panel${management === 'overview' ? ' fc-overview-panel' : ''}`}
                aria-label="库存业务列表"
              >
                {management === 'actions' && (
                  <nav className="tabs dealer-style-tabs" aria-label="库存业务页签">
                    {tabs
                      .filter(([id]) => id !== 'operations')
                      .map(([id, label]) => (
                        <button
                          key={id}
                          className={tab === id ? 'active' : ''}
                          aria-current={tab === id ? 'page' : undefined}
                          onClick={() => setTab(id)}
                        >
                          {label}
                        </button>
                      ))}
                    {['replenishment', 'orders', 'structure'].includes(tab) && (
                      <span className="fc-view-path">
                        {tab === 'orders'
                          ? '订单 › SKU'
                          : tab === 'structure'
                            ? 'SKU › 库存批次'
                            : 'SKU › 基地资源'}
                      </span>
                    )}
                  </nav>
                )}
                <div className="business-panel">
                  {management === 'overview' ? (
                    <OriginalOperations
                      ready={!busy}
                      key={overviewScope}
                      warehouse={overviewWarehouse}
                      warehouseCodes={multiWarehouseCodes}
                      config={config}
                      date={date}
                      revision={revision}
                      search={operationSearch}
                      onSearch={setOperationSearch}
                      observations={[
                        {
                          severity: missingRecommendations > 0 ? '中' : '高',
                          title: '按有效周期与计划联动补货',
                          detail: `建议补货 ${show(cards.find((card) => card.title === '待补货量')?.value ?? null, '件')}；待核实 ${missingRecommendations} 项。`,
                          suggestedAction: '核对计划来源、实际补货量和调减原因后确认。',
                        },
                        {
                          severity:
                            (currentShortageSum(parts['current-shortage']?.rows, 'shortage') ?? 0) >
                            0
                              ? '高'
                              : '低',
                          title: '客户订单缺货',
                          detail: `当前客户订单缺货 ${show(currentShortageSum(parts['current-shortage']?.rows, 'shortage'), '件')}。`,
                          suggestedAction: '核对分仓配货及补货。',
                        },
                      ]}
                    />
                  ) : tab === 'orders' ? (
                    <FcCurrentOrders
                      key={warehouse}
                      warehouseCode={warehouse}
                      initialFilter={orderStates.current[warehouse]}
                      rememberFilter={(filter) => {
                        orderStates.current[warehouse] = filter;
                      }}
                      config={config}
                      revision={revision}
                      onRead={(value) => updateContext('data', value)}
                    />
                  ) : (
                    <FcConfirmationDirectory.Provider
                      value={{
                        rows: warehouses,
                        loading: warehouseLoading,
                        error: warehouseError,
                        retry: () => {
                          directoryCache.current.clear();
                          refreshConfiguredQueries();
                          reloadWarehouses((value) => value + 1);
                        },
                      }}
                    >
                      <ConfiguredFactsPage
                        key={[
                          tab,
                          date,
                          warehouse,
                          revision,
                          cycleDays,
                          JSON.stringify(cycleRules),
                          cycleWarehouse,
                        ].join(':')}
                        config={config}
                        embedded
                        scopeFilters={tab === 'base' ? {} : scopeFilters}
                        initialState={
                          tab === 'base'
                            ? undefined
                            : listStates.current[JSON.stringify([warehouse, tab])]
                        }
                        rememberState={
                          tab === 'base'
                            ? undefined
                            : (state) => {
                                listStates.current[JSON.stringify([warehouse, tab])] = state;
                              }
                        }
                        initialFilters={tab === 'base' ? {} : { search: listSearch }}
                        presentation={originalFcView(config, tab, date)}
                        businessList={FcConfiguredList}
                        initialReadDelayMs={tab === 'replenishment' ? navigationSettleMs : 0}
                        readFacts={readPlannedFacts}
                        viewIds={views[tab]}
                        date={date}
                        cycleDays={cycleDays}
                        fcCycleRules={cycleRules}
                        fcCycleWarehouse={cycleWarehouse}
                        onRead={(v) => updateContext('data', v)}
                      />
                    </FcConfirmationDirectory.Provider>
                  )}
                </div>
              </section>
            )}
          </section>
        </div>
      </div>
      <Modal
        visible={cycleOpen}
        title="补货周期配置"
        footer={null}
        onCancel={() => setCycleOpen(false)}
        style={{ width: 'min(850px, calc(100vw - 32px))', background: '#fff' }}
      >
        <LocalQueryForm
          className={`${common.controls} ${common.cycleForm}`}
          onSubmit={(event) => {
            event.preventDefault();
            const days = Number(cycleDraft);
            if (!Number.isInteger(days) || days < 1 || days > 365) return;
            try {
              const rules = validateFcCycleRules(ruleDraft);
              configuredCycleState.save(days, rules);
              setCycleRules(rules);
            } catch (error) {
              setCycleError((error as Error).message);
              return;
            }
            setCycleDays(days);
            setCycleOpen(false);
          }}
        >
          <label>
            补货周期（天）{' '}
            <input
              aria-label="补货周期（天）"
              type="number"
              min={1}
              max={365}
              step={1}
              required
              value={cycleDraft}
              onChange={(event) => setCycleDraft(event.target.value)}
            />
          </label>
          <p>备货天数 {config.replenishmentPolicy.preparationDays} 天</p>
          <p>
            优先级：SKU → 物料组 → 品类 → 分仓 →
            默认。规则仅在当前页面会话生效；对象填写实际编码或分类名称。
          </p>
          {ruleDraft.map((rule, index) => (
            <fieldset key={index}>
              <legend>周期规则 {index + 1}</legend>
              <div className={common.cycleRuleFields}>
                <select
                  aria-label={`规则${index + 1}状态`}
                  value={rule.status ?? 'effective'}
                  onChange={(event) =>
                    setRuleDraft(
                      ruleDraft.map((r, i) =>
                        i === index
                          ? { ...r, status: event.target.value as 'effective' | 'paused' }
                          : r,
                      ),
                    )
                  }
                >
                  <option value="effective">生效</option>
                  <option value="paused">暂停</option>
                </select>

                <WarehouseSelect
                  label={`规则${index + 1}层级`}
                  compact
                  disabled={false}
                  value={rule.level}
                  options={[
                    { id: 'sku', name: 'SKU' },
                    { id: 'material-group', name: '物料组' },
                    { id: 'category', name: '品类' },
                    { id: 'warehouse', name: '分仓' },
                  ]}
                  onChange={(value) =>
                    setRuleDraft(
                      ruleDraft.map((r, i) =>
                        i === index ? { ...r, level: value as FcCycleRule['level'] } : r,
                      ),
                    )
                  }
                />
                <input
                  aria-label={`规则${index + 1}对象`}
                  placeholder="对象编码/分类名称"
                  required
                  maxLength={100}
                  value={rule.object}
                  onChange={(event) =>
                    setRuleDraft(
                      ruleDraft.map((r, i) =>
                        i === index ? { ...r, object: event.target.value } : r,
                      ),
                    )
                  }
                />
                <input
                  aria-label={`规则${index + 1}天数`}
                  type="number"
                  min={1}
                  max={365}
                  required
                  value={rule.days}
                  onChange={(event) =>
                    setRuleDraft(
                      ruleDraft.map((r, i) =>
                        i === index ? { ...r, days: Number(event.target.value) } : r,
                      ),
                    )
                  }
                />
                <label>
                  生效日
                  <BusinessDateInput
                    aria-label={`规则${index + 1}生效日`}
                    avoidTriggerOverlap
                    value={rule.from}
                    onValueChange={(value) =>
                      setRuleDraft(
                        ruleDraft.map((r, i) => (i === index ? { ...r, from: value } : r)),
                      )
                    }
                  />
                </label>
                <label>
                  失效日
                  <BusinessDateInput
                    aria-label={`规则${index + 1}失效日`}
                    avoidTriggerOverlap
                    value={rule.to}
                    onValueChange={(value) =>
                      setRuleDraft(ruleDraft.map((r, i) => (i === index ? { ...r, to: value } : r)))
                    }
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setRuleDraft(ruleDraft.filter((_, i) => i !== index))}
                >
                  删除规则
                </button>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            disabled={ruleDraft.length >= 12}
            onClick={() =>
              setRuleDraft([...ruleDraft, { level: 'sku', object: '', days: 7, from: '', to: '' }])
            }
          >
            添加周期规则
          </button>
          {cycleError && <p role="alert">{cycleError}</p>}

          <div className={common.cycleActions}>
            <button
              type="button"
              onClick={() => {
                setCycleDraft(String(config.replenishmentPolicy.defaultCycleDays));
                setRuleDraft([]);
              }}
            >
              恢复默认
            </button>
            <button type="button" onClick={() => setCycleOpen(false)}>
              取消
            </button>
            <button type="submit">应用</button>
          </div>
        </LocalQueryForm>
      </Modal>
    </main>
  );
}

function OriginalOperations({
  ready,
  config,
  date,
  revision,
  observations,
  warehouse,
  warehouseCodes,
  search,
  onSearch,
}: any) {
  const [{ parts, errors }, setState] = useState<any>({ parts: {}, errors: [] });
  useEffect(() => {
    setState({ parts: {}, errors: [] });
    if (!ready) return;
    const task = new AbortController();
    const timer = setTimeout(() => {
      void Promise.all(
        ['branch-operations', 'warehouse-outbound'].map(async (id) => {
          try {
            const results = await Promise.all(
              (warehouseCodes?.length ? warehouseCodes : [warehouse]).map(async (code: string) => {
                const result = await readConfiguredFacts(
                  config,
                  id,
                  {
                    asOf: date,
                    filters: code
                      ? id === 'branch-operations'
                        ? { warehouse_id: code }
                        : { warehouse_code: code }
                      : {},
                  },
                  { signal: task.signal, summaryOnly: true },
                );
                if (result.summaryError)
                  throw Object.assign(Error(result.summaryError.message), result.summaryError);
                return result;
              }),
            );
            const result =
              results.length === 1
                ? results[0]
                : { summary: mergeFcSummaries(results.map((result) => result.summary ?? {})) };
            if (!task.signal.aborted)
              setState((old: any) => ({ ...old, parts: { ...old.parts, [id]: result } }));
          } catch (error) {
            if (!task.signal.aborted)
              setState((old: any) => ({
                ...old,
                errors: [...old.errors, (error as Error).message],
              }));
          }
        }),
      );
    }, navigationSettleMs);
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [ready, date, revision, warehouse, JSON.stringify(warehouseCodes)]);
  const cost = parts['branch-operations']?.summary;
  useEffect(() => {
    updateContext('branchOperations', {
      scope: { warehouseCode: warehouseCodes?.join(',') || warehouse || '全部分仓', asOf: date },
      inbound: parts['warehouse-outbound']?.summary?.incoming_qty ?? null,
      outbound: parts['warehouse-outbound']?.summary?.outgoing_qty ?? null,
      cost: cost ?? null,
      errors,
      definitions:
        '入出库按实际仓库与业务日期，出库为WMS关单delivery_qty件；费用独立，不以源缺失代零。',
    });
  }, [warehouse, JSON.stringify(warehouseCodes), date, parts, errors]);
  const entries = [
    ...observations,
    {
      severity: '低',
      title: '仓库流量事实',
      detail: `本月入库 ${show(knownNumber(parts['warehouse-outbound']?.summary?.incoming_qty), '件')}，出库 ${show(knownNumber(parts['warehouse-outbound']?.summary?.outgoing_qty), '件')}。`,
      suggestedAction: '结合库存水位和出库节奏持续观察周转变化。',
    },
  ];
  const filtered = entries.filter((item) =>
    `${item.title} ${item.detail} ${item.suggestedAction}`
      .toLowerCase()
      .includes((search ?? '').trim().toLowerCase()),
  );
  const exportOperations = () => {
    const rows = [
      ['级别', '标题', '详情', '建议动作'],
      ...entries.map((item) => [item.severity, item.title, item.detail, item.suggestedAction]),
    ];
    const content = rows
      .map((row) => row.map((value) => '"' + String(value).replaceAll('"', '""') + '"').join(','))
      .join('\r\n');
    const url = URL.createObjectURL(
      new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `分仓-运营观察-${date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <QueryErrors errors={errors} scope="inventory-fc-resources" />
      <LocalQueryForm
        className="panel-actions fc-overview-filters"
        onSubmit={(event) => event.preventDefault()}
      >
        <WorkbenchSearch
          label="运营观察搜索"
          placeholder="搜索 SKU／产品名称"
          value={search ?? ''}
          onChange={onSearch}
        />
        <button type="button" className="secondary-button" onClick={() => onSearch('')}>
          清空筛选
        </button>
        <button type="button" className="secondary-button" onClick={exportOperations}>
          CSV
        </button>
      </LocalQueryForm>
      {warehouse && (
        <p>按实际出库仓库和WMS关单日期统计，发货量以件计，含赠品；费用与考核按所选分仓编码统计。</p>
      )}
      <div className="resource-grid">
        {[
          ['本月入库', knownNumber(parts['warehouse-outbound']?.summary?.incoming_qty), '件'],
          ['本月出库', knownNumber(parts['warehouse-outbound']?.summary?.outgoing_qty), '件'],
          ['本月仓储费', knownNumber(cost?.ccfje), '元'],
          ['本月运输费', knownNumber(cost?.ysfje), '元'],
          ['分仓过仓量', knownNumber(cost?.fc_act_dl_qty), '件'],
        ].map(([label, value, unit]) => (
          <article className="resource-card" key={String(label)}>
            <div>
              <strong
                title={
                  label === '本月出库'
                    ? `按实际出库仓库统计${date.slice(0, 7)}-01至${date}（含当日）的WMS关单发货件数，包含赠品。`
                    : label === '本月入库'
                      ? `按所选分仓统计${date.slice(0, 7)}-01至${date}（含当日）出入库台账交易日期的入库件数，包含台账调整。`
                      : undefined
                }
              >
                {label}
              </strong>
            </div>
            <p>{show(value as number | null, String(unit))}</p>
          </article>
        ))}
      </div>
      {(warehouseCodes?.length ?? Number(Boolean(warehouse))) !== 1 ? (
        <p className="inventory-empty-state" role="status">
          请选择一个分仓查看运营考核。
        </p>
      ) : (
        <div className="resource-grid" aria-label="分仓运营考核">
          {(
            [
              ['jfjsl', '交付及时率'],
              ['llfhl', '冷链符合率'],
              ['zqjfl', '准确交付率'],
              ['kwfhl', '库温符合率'],
              ['hdqrjsl', '回单确认及时率'],
              ['xxdzb', '新鲜度占比'],
            ] as const
          ).map(([field, label]) => (
            <article className="resource-card" key={field}>
              <div>
                <strong>{label}</strong>
              </div>
              <p>
                {knownNumber(cost?.[field]) === null
                  ? '-'
                  : `${((knownNumber(cost[field]) ?? 0) * 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`}
              </p>
            </article>
          ))}
        </div>
      )}
      <div className="observation-list">
        {filtered.map((item) => (
          <article key={item.title}>
            <span className={`severity ${item.severity}`}>{item.severity}</span>
            <div>
              <strong>{item.title}</strong>
              <p>{item.detail}</p>
              <small>建议：{item.suggestedAction}</small>
            </div>
          </article>
        ))}
        {!filtered.length && <p>没有符合当前筛选条件的运营观察。</p>}
      </div>
    </>
  );
}
