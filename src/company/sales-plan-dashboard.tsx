import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './sales-plan-dashboard.css';
import { SalesPlanSelect } from './sales-plan-controls.tsx';
import { SalesPlanDatePicker } from './sales-plan-date-picker.tsx';
import { SalesPlanLists, type DetailFilter } from './sales-plan-lists.tsx';
import {
  SalesPlanMetricHelp,
  SalesPlanMetricHelpProvider,
  type MetricId,
} from './sales-plan-metric-help.tsx';
import {
  salesDisplay,
  salesNumber,
  salesPlanToday,
  salesRatio,
  useSalesPlanData,
  type SalesPlanScope,
} from './sales-plan-data.ts';

const score = [
  ['分仓交付及时率', 'jfjsl', '92'],
  ['分仓准确交付率', 'zqjfl', '94'],
  ['分仓回单确认及时率', 'hdqrjsl', '96'],
  ['分仓库温符合率', 'kwfhl', '95'],
  ['分仓冷链符合率', 'llfhl', '93'],
  ['分仓新鲜度占比', 'xxdzb', '97'],
] as const;

function dataOf(result: ReturnType<typeof useSalesPlanData>) {
  return result.kind === 'ready' ? result.value : undefined;
}

function rate(value: unknown) {
  const number = salesNumber(value);
  return number === null ? null : number * 100;
}

function scoreRate(value: unknown) {
  if (typeof value === 'string' && value.trim().endsWith('%'))
    return salesDisplay(value.trim().slice(0, -1), '%');
  return salesDisplay(rate(value), '%');
}

function Heading({
  id,
  title,
  detail,
  help,
}: {
  id: string;
  title: string;
  detail?: string;
  help?: readonly MetricId[];
}) {
  return (
    <header className="sales-plan-heading">
      <h2 id={id} className="sales-plan-metric-caption">
        {title} {help && <SalesPlanMetricHelp title={title} ids={help} />}
      </h2>
      {detail && <p>{detail}</p>}
    </header>
  );
}

function Measure({
  title,
  value,
  unit,
  help,
  turnover,
  children,
}: {
  title: string;
  value: unknown;
  unit: string;
  help: readonly MetricId[];
  turnover?: boolean;
  children?: React.ReactNode;
}) {
  const present = salesNumber(value) !== null;
  const reading = (
    <>
      <h3 className="sales-plan-metric-caption">
        {title} <SalesPlanMetricHelp title={title} ids={help} />
      </h3>
      <p className="sales-plan-value">
        {salesDisplay(value)}
        {present && <span>{unit}</span>}
      </p>
    </>
  );
  return (
    <article className="sales-plan-metric">
      {turnover ? <div className="sales-plan-turnover-reading">{reading}</div> : reading}
      {children}
    </article>
  );
}

function FlowProgress({
  title,
  value,
  plan,
  help,
  progressHelp,
}: {
  title: string;
  value: unknown;
  plan: unknown;
  help: MetricId;
  progressHelp: MetricId;
}) {
  const progress = rate(salesRatio(value, plan));
  return (
    <>
      <dl className="sales-plan-monthly-plan">
        <dt>
          {title} <SalesPlanMetricHelp title={title} ids={[help]} />
        </dt>
        <dd>{salesDisplay(plan, ' 件')}</dd>
      </dl>
      {progress !== null && (
        <progress
          value={Math.max(0, Math.min(100, progress))}
          max="100"
          aria-label={title + '进度'}
        />
      )}
      <p className="sales-plan-note">
        {progressHelp === 'outProgress' ? '出库' : '入库'}进度 {salesDisplay(progress, '%')}{' '}
        <SalesPlanMetricHelp title={title + '进度'} ids={[progressHelp]} />
      </p>
    </>
  );
}

function CategoryBars({
  result,
  field,
}: {
  result: ReturnType<typeof useSalesPlanData>;
  field: 'review' | 'forecast' | 'target';
}) {
  if (result.kind === 'failed') return <p role="status">{result.message}</p>;
  const rows = (dataOf(result)?.rows ?? []).map((r) => ({
    category: String(r.category),
    days: field === 'target' ? salesRatio(r.targetInventory, r.targetDaily) : salesNumber(r[field]),
  }));
  if (!rows.length)
    return <small>{result.kind === 'loading' ? '读取品类中…' : '暂无品类数据'}</small>;
  const max = Math.max(1, ...rows.map((r) => r.days ?? 0));
  return (
    <ul className="sales-plan-bars" data-kind={field} aria-label="各品类周转天数">
      {rows.map((r) => (
        <li key={r.category} title={r.category + ' · ' + salesDisplay(r.days, ' 天')}>
          <span className="sp-bar-height">
            <span>{salesDisplay(r.days)}</span>
            <i
              aria-hidden="true"
              style={{ height: (Math.max(0, r.days ?? 0) / max) * 62 + 'px' }}
            />
          </span>
          <span>{r.category}</span>
        </li>
      ))}
    </ul>
  );
}

export function SalesPlanDashboard({
  openSalesPlan,
  toolbarHost,
}: {
  openSalesPlan?: () => void;
  toolbarHost?: HTMLElement | null;
}) {
  const [date, setDate] = useState(salesPlanToday);
  const [day, setDay] = useState(date);
  const [days, setDays] = useState('7');
  const [cycleDays, setCycleDays] = useState(7);
  const [warehouse, setWarehouse] = useState('');
  const [freshAfter, setFreshAfter] = useState<number>();
  const [detailVersion, showDetail] = useState(0);
  const [detail, setDetail] = useState<DetailFilter>('');
  const warehouses = useSalesPlanData('warehouses', { asOf: day, cycleDays: 7 }, {}, true);
  const options = (dataOf(warehouses)?.rows ?? []).flatMap((row) =>
    typeof row.warehouse_code === 'string'
      ? [[row.warehouse_code, String(row.warehouse_name ?? row.warehouse_code)] as const]
      : [],
  );
  const selected =
    options.find(([code]) => code === warehouse) ??
    options.find(([code]) => code === 'A030') ??
    options[0];
  const scope: SalesPlanScope = { asOf: day, cycleDays, warehouse: selected?.[0], freshAfter };

  const stockRead = useSalesPlanData('stock-overview', scope);
  const categoryRead = useSalesPlanData('turnover-categories', scope, {}, Boolean(selected));
  const planRead = useSalesPlanData('plan', scope);
  const stock = dataOf(stockRead);
  const hasTurnover = (salesNumber(stock?.summary?.turnover_row_count) ?? 0) > 0;
  const stockPlanRead = useSalesPlanData(
    'stock-plan',
    scope,
    {},
    Boolean(
      selected &&
      !hasTurnover &&
      (cycleDays !== 7 ||
        day !== salesPlanToday() ||
        stockRead.kind === 'failed' ||
        stockRead.kind === 'ready'),
    ),
  );
  const planData = dataOf(planRead);
  const hasMovement = planData?.movementSummary !== undefined;
  const movementRead = useSalesPlanData(
    'warehouse-outbound',
    scope,
    {},
    Boolean(
      selected &&
      !hasMovement &&
      (day !== salesPlanToday() || planRead.kind === 'ready' || planRead.kind === 'failed'),
    ),
  );
  const hasOperations = planData?.priorSummary !== undefined;
  const costsRead = useSalesPlanData(
    'operations',
    scope,
    {},
    Boolean(
      selected && !hasOperations && (planRead.kind === 'ready' || planRead.kind === 'failed'),
    ),
  );
  const currentRead = useSalesPlanData('current-orders', scope);
  const currentData = dataOf(currentRead);
  const hasPeriodOrders = currentData?.periodOrderSummary !== undefined;
  const ordersRead = useSalesPlanData(
    'orders',
    scope,
    {},
    Boolean(
      selected &&
      !hasPeriodOrders &&
      (day !== salesPlanToday() || currentRead.kind === 'ready' || currentRead.kind === 'failed'),
    ),
  );
  const stockPlan = hasTurnover ? stock?.summary : dataOf(stockPlanRead)?.summary;
  const urgentCount = salesNumber(stockPlan?.urgent_replenishment_count);
  const urgentRead = useSalesPlanData(
    'urgent-overview',
    scope,
    {},
    Boolean(
      selected &&
      (cycleDays !== 7 ||
        stockPlanRead.kind === 'failed' ||
        (stockPlanRead.kind === 'ready' && urgentCount === null)),
    ),
  );

  const movement = hasMovement ? planData?.movementSummary : dataOf(movementRead)?.summary;
  const plan = planData?.tableSummary;
  const planCount = salesNumber(plan?.plan_row_count ?? plan?.row_count);
  const transferPlan = planCount === 0 ? null : salesNumber(plan?.period_current_transfer);
  const planNotice =
    planRead.kind === 'failed'
      ? '读取失败，无法核实计划和进度'
      : planRead.kind !== 'ready'
        ? ''
        : planCount === 0
          ? '未查到本月计划，正式调拨计划同步后刷新即可查看入库进度。'
          : transferPlan === null
            ? planCount !== null && planCount > 0
              ? '本月有 ' +
                planCount +
                ' 条计划记录，正式调拨计划量缺失或不完整，补齐后刷新即可显示入库进度。'
              : '未返回调拨计划，暂无法核实同步状态'
            : transferPlan <= 0
              ? transferPlan === 0
                ? '调拨计划为 0，无法计算进度'
                : '调拨计划量异常，无法计算进度'
              : salesNumber(movement?.incoming_qty) === null && movementRead.kind !== 'loading'
                ? '缺少入库量，无法计算进度'
                : '';
  const operations = hasOperations ? planData : dataOf(costsRead);
  const costs = operations?.summary;
  const prior = operations?.priorSummary;
  const orders = hasPeriodOrders
    ? { summary: currentData?.periodOrderSummary, period: currentData?.period }
    : dataOf(ordersRead);
  const current = currentData?.summary;
  const demand = salesNumber(orders?.summary?.fulfillment_order_quantity);
  const filled = salesNumber(orders?.summary?.fulfillment_shipped_quantity);
  const openDemand = salesNumber(current?.scope_demand);
  const openShortage = salesNumber(current?.scope_shortage);
  const covered =
    openDemand !== null && openShortage !== null && openShortage >= 0 && openShortage <= openDemand
      ? openDemand - openShortage
      : null;
  const fulfillment = [
    {
      title: '已开订单满足率',
      explanation:
        '本月考核订单按件数计算，满足率为 1 − 考核缺货量 ÷ 下单量。发货量取实际发货，超发不抵消其他明细的缺货。',
      ids: ['8', 'openedDemand', 'openedShip'],
      rate: rate(orders?.summary?.fulfillment_rate),
      values: [
        ['下单量', demand],
        ['发货量', orders?.summary?.shipped],
        [
          '缺货量',
          demand === null || filled === null || filled < 0 || filled > demand
            ? null
            : demand - filled,
        ],
      ],
      links: [
        ['前20缺货 SKU', 'month-shortage-sku'],
        ['前10缺货订单', 'month-shortage'],
      ],
    },
    {
      title: '未开订单满足率',
      explanation:
        '未开订单按当前未完成订单统计。下单量取需求量，备货量为下单量减逐行核定的缺货量，包括分仓已占用和库存可覆盖量，不代表实际已完成备货。满足率为备货量 ÷ 下单量。',
      ids: ['unopenedGap'],
      rate: rate(salesRatio(covered, openDemand)),
      values: [
        ['下单量', openDemand],
        ['备货量', covered],
        ['缺货量', openShortage],
      ],
      links: [['当前缺货订单', 'current-shortage']],
    },
  ] as const;
  const risks = [
    {
      id: 'shortage',
      title: '紧急补货预警',
      detail: '补货指导量',
      total: urgentCount ?? dataOf(urgentRead)?.total,
      quantity:
        urgentCount === null
          ? dataOf(urgentRead)?.tableSummary?.recommended_qty
          : stockPlan?.urgent_replenishment_qty,
    },
    {
      id: 'overstock',
      title: '滞库风险预警',
      detail: '滞销库存量',
      total: stock?.summary?.overstock_count,
      quantity: stock?.summary?.overstock_qty,
    },
    {
      id: 'aging',
      title: '大日期产品追踪',
      detail: '超期库存量',
      total: stock?.summary?.aging_count,
      quantity: stock?.summary?.aging_qty,
    },
  ] as const;
  const reads = [
    ['分仓', warehouses],
    ['库存快照', stockRead],
    ['入出库', movementRead],
    ['周转', stockPlanRead],
    ['月度计划', planRead],
    ['运营考核', costsRead],
    ['考核订单', ordersRead],
    ['当前订单', currentRead],
    ['紧急补货', urgentRead],
  ] as const;
  const busy = reads.some(([, result]) => result.kind === 'loading');

  const filterDetail = (value: DetailFilter) => {
    showDetail((v) => v + 1);
    setDetail(value);
    requestAnimationFrame(() =>
      document.getElementById('sales-plan-details')?.scrollIntoView({ block: 'start' }),
    );
  };
  const toolbar = (
    <div className="sales-plan-toolbar" role="region" aria-label="销售计划筛选">
      <form
        className="sales-plan-controls"
        onSubmit={(event) => {
          event.preventDefault();
          setDay(date);
          setCycleDays(Number(days));
          setFreshAfter(Date.now());
        }}
      >
        <SalesPlanSelect
          label="补货周期"
          value={days}
          options={[
            ['7', '7天'],
            ['14', '14天'],
            ['30', '30天'],
          ]}
          onChange={setDays}
        />
        <SalesPlanSelect
          label="分仓"
          value={selected?.[0] ?? ''}
          options={options}
          onChange={(code) => {
            setWarehouse(code);
            setDetail('');
          }}
          disabled={!options.length}
        />
        <SalesPlanDatePicker label="日期" value={date} onChange={setDate} toolbar />
        <button className="sales-plan-secondary" type="submit">
          刷新
        </button>
      </form>
      {openSalesPlan && (
        <button className="sales-plan-primary" type="button" onClick={openSalesPlan}>
          进入销售计划 →
        </button>
      )}
    </div>
  );
  const snapshotLabel = stock?.snapshotDate ? '库存快照 ' + stock.snapshotDate : '库存快照待查询';
  const detailScope =
    stock?.snapshotDate && (detail === 'aging' || detail === 'overstock')
      ? { ...scope, asOf: stock.snapshotDate }
      : scope;
  return (
    <main className="sales-plan-dashboard" aria-label="销售计划工作台">
      <style>{styles}</style>
      <SalesPlanMetricHelpProvider>
        {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
        <p
          className={busy || !selected ? 'sales-plan-refresh' : 'sales-plan-readout'}
          role="status"
        >
          {busy
            ? '正在读取 ' + (selected?.[1] ?? '分仓数据') + '…'
            : selected
              ? selected[1] + ' · ' + day
              : '暂无可见分仓'}
        </p>
        {reads.flatMap(([name, result]) =>
          result.kind === 'failed'
            ? [
                <p key={name} className="sales-plan-note">
                  {name}读取失败 · {result.message}
                </p>,
              ]
            : [],
        )}
        <div className="sales-plan-top" aria-busy={busy}>
          <section aria-labelledby="sales-plan-overview">
            <Heading
              id="sales-plan-overview"
              title="分仓库存概览"
              detail={snapshotLabel + ' · 本月 · 每日 09:00 快照，09:45 调度'}
            />
            <div className="sales-plan-card sales-plan-metrics">
              <div className="sales-plan-inventory-volume">
                <Measure
                  title="当前库存"
                  value={stock?.summary?.total_qty}
                  unit="件"
                  help={['42', '43', '73']}
                >
                  <p className="sales-plan-note sales-plan-inventory-note">
                    <span>可用库存 {salesDisplay(stock?.summary?.available_qty, ' 件')}</span>
                    <span>调拨在途量 {salesDisplay(stockPlan?.in_transit, ' 件')}</span>
                  </p>
                </Measure>
                <Measure title="出库量" value={movement?.outgoing_qty} unit="件" help={['88']}>
                  <FlowProgress
                    title="分仓月度出货计划"
                    value={movement?.outgoing_qty}
                    plan={planCount === 0 ? null : plan?.period_current_out}
                    help="63"
                    progressHelp="outProgress"
                  />
                </Measure>
                <Measure title="入库量" value={movement?.incoming_qty} unit="件" help={['87']}>
                  <FlowProgress
                    title="分仓月度调拨计划"
                    value={movement?.incoming_qty}
                    plan={transferPlan}
                    help="64"
                    progressHelp="inProgress"
                  />
                  {planNotice && (
                    <small className="sales-plan-note" role="status">
                      {planNotice}
                    </small>
                  )}
                </Measure>
                <Measure
                  title="平均货龄天数"
                  value={stock?.summary?.average_age}
                  unit="天"
                  help={['50']}
                >
                  <span className="sales-plan-note">{snapshotLabel}</span>
                </Measure>
              </div>
              <div className="sales-plan-turnover">
                <Measure
                  turnover
                  title="分仓回顾周转天数"
                  value={stockPlan?.historical_turnover_days}
                  unit="天"
                  help={['47']}
                >
                  <CategoryBars field="review" result={categoryRead} />
                </Measure>
                <Measure
                  turnover
                  title="分仓展望周转天数"
                  value={stockPlan?.forecast_turnover_days}
                  unit="天"
                  help={['115']}
                >
                  <CategoryBars field="forecast" result={categoryRead} />
                </Measure>
                <Measure
                  turnover
                  title="分仓目标周转天数"
                  value={salesRatio(stockPlan?.target_turn_qty, stockPlan?.target_turn_daily)}
                  unit="天"
                  help={['102']}
                >
                  <CategoryBars field="target" result={categoryRead} />
                </Measure>
              </div>
            </div>
          </section>
          <section aria-labelledby="sales-plan-operations">
            <Heading
              id="sales-plan-operations"
              title="运营数据"
              detail={day.slice(0, 7) + ' · 每日 07:40–19:40 每小时调度'}
            />
            <div className="sales-plan-card sales-plan-operations">
              <div className="sales-plan-costs">
                <div>
                  <div className="sales-plan-metric-caption">
                    分仓仓储费 <SalesPlanMetricHelp title="分仓仓储费" ids={['89']} />
                  </div>
                  <strong>{salesDisplay(costs?.ccfje, ' 元')}</strong>
                </div>
                <div>
                  <div className="sales-plan-metric-caption">
                    分仓运输费 <SalesPlanMetricHelp title="分仓运输费" ids={['90']} />
                  </div>
                  <strong>{salesDisplay(costs?.ysfje, ' 元')}</strong>
                </div>
              </div>
              <div className="sales-plan-score">
                <h3>考核指标</h3>
                <dl>
                  {score.map(([label, field, help]) => (
                    <div key={field}>
                      <dt className="sales-plan-metric-caption">
                        {label} <SalesPlanMetricHelp title={label} ids={[help]} />
                      </dt>
                      <dd>{scoreRate(costs?.[field])}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          </section>
        </div>
        <div className="sales-plan-analysis">
          <section aria-labelledby="sales-plan-fulfillment">
            <Heading
              id="sales-plan-fulfillment"
              title="订单满足率"
              detail={
                (orders?.period?.end ? '考核截至 ' + orders.period.end + ' · ' : '') +
                (hasPeriodOrders ? '已开每日 09:45 调度，未开按查询日读取' : '按查询日期读取') +
                ' · 单位为件'
              }
              help={['8']}
            />
            <div className="sales-plan-card sales-plan-fulfillment">
              {fulfillment.map((item) => (
                <article key={item.title} className="sales-plan-order">
                  <h3>
                    {item.title}{' '}
                    <SalesPlanMetricHelp
                      title={item.title}
                      ids={item.ids}
                      explanation={item.explanation}
                    />
                  </h3>

                  <div className="sales-plan-order-body">
                    <div
                      className="sales-plan-ring"
                      style={{
                        background:
                          item.rate === null
                            ? 'var(--sales-ring-track)'
                            : 'conic-gradient(var(--sales-ring-fill) ' +
                              Math.max(0, Math.min(100, item.rate)) +
                              '%, var(--sales-ring-track) 0)',
                      }}
                    >
                      <div>
                        <strong>{salesDisplay(item.rate, '%')}</strong>
                      </div>
                    </div>
                    <dl>
                      {item.values.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{salesDisplay(value, ' 件')}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <div className="sales-plan-links">
                    {item.links.map(([label, key]) => (
                      <button key={key} type="button" onClick={() => filterDetail(key)}>
                        {label} →
                      </button>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </section>
          <section aria-labelledby="sales-plan-warehouse">
            <Heading
              id="sales-plan-warehouse"
              title="分仓过仓信息"
              detail={(selected?.[1] ?? '分仓') + ' · 当前与同期'}
              help={['91', 'passMonthly', 'passCumulative']}
            />
            <div className="sales-plan-card sales-plan-warehouse">
              <dl>
                {['当前月度百分比', '当前累计百分比', '同期月度百分比', '同期累计百分比'].map(
                  (label) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>—</dd>
                    </div>
                  ),
                )}
                <div>
                  <dt>本月过仓量</dt>
                  <dd>{salesDisplay(costs?.fc_act_dl_qty, ' 件')}</dd>
                </div>
                <div>
                  <dt>去年同月过仓量</dt>
                  <dd>{salesDisplay(prior?.fc_act_dl_qty, ' 件')}</dd>
                </div>
              </dl>
              <p className="sales-plan-note">
                分仓与经销省区的归属未确认，无法核定发货总量，暂不能计算占比。
              </p>
              <details>
                <summary>
                  分仓客户过仓明细 <span aria-hidden="true">→</span>
                  <span aria-hidden="true">▴</span>
                </summary>
                <p className="sales-plan-note">当前仅有分仓月度汇总，客户过仓明细尚未接入。</p>
              </details>
            </div>
          </section>
          <section aria-labelledby="sales-plan-risk">
            <Heading
              id="sales-plan-risk"
              title="风险预警中心"
              detail={snapshotLabel}
              help={['urgent', '66', 'overstock', '117', '119']}
            />
            {stock?.message && <p className="sales-plan-note">{stock.message}</p>}
            <div className="sales-plan-risks">
              {risks.map((item) => (
                <button
                  type="button"
                  className="sales-plan-card sales-plan-risk"
                  data-tone={item.id === 'shortage' ? 'critical' : 'warning'}
                  key={item.id}
                  onClick={() => filterDetail(detail === item.id ? '' : item.id)}
                  aria-pressed={detail === item.id}
                >
                  <span
                    className={
                      'sales-plan-status ' + (item.id === 'shortage' ? 'critical' : 'warning')
                    }
                  >
                    {item.id === 'shortage' ? '严重' : '预警'}
                  </span>
                  <strong>{item.title}</strong>
                  <span className="sales-plan-risk-number">
                    {salesDisplay(item.total)} <small>SKU</small>
                  </span>
                  <span className="sales-plan-note">
                    {item.detail} {salesDisplay(item.quantity, ' 件')}
                    {item.id === 'shortage' &&
                      (salesNumber(item.total) ?? 0) > 0 &&
                      salesNumber(item.quantity) === 0 && (
                        <small>建议新增为 0，点击核对缺口与调拨中量</small>
                      )}
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
        <SalesPlanLists
          warehouseName={selected?.[1] ?? ''}
          key={detailVersion}
          categories={
            categoryRead.kind === 'ready'
              ? [
                  ...new Set(
                    categoryRead.value.rows
                      .map((row) => String(row.category ?? ''))
                      .filter(Boolean),
                  ),
                ]
              : []
          }
          detail={detail}
          onDetailChange={setDetail}
          scope={detailScope}
          currentOrders={currentRead}
        />
      </SalesPlanMetricHelpProvider>
    </main>
  );
}
