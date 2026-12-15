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
  children,
}: {
  title: string;
  value: unknown;
  unit: string;
  help: readonly MetricId[];
  children?: React.ReactNode;
}) {
  const present = salesNumber(value) !== null;
  return (
    <article className="sales-plan-metric">
      <h3 className="sales-plan-metric-caption">
        {title} <SalesPlanMetricHelp title={title} ids={help} />
      </h3>
      <p className="sales-plan-value">
        {salesDisplay(value)}
        {present && <span>{unit}</span>}
      </p>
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
        进度 {salesDisplay(progress, '%')}{' '}
        <SalesPlanMetricHelp title={title + '进度'} ids={[progressHelp]} />
      </p>
    </>
  );
}

function TurnoverCategories({ scope }: { scope: SalesPlanScope }) {
  const [open, setOpen] = useState(false);
  const result = useSalesPlanData(
    'turnover-categories',
    scope,
    {},
    open && Boolean(scope.warehouse),
  );
  const rows = dataOf(result)?.rows ?? [];
  return (
    <details
      className="sales-plan-turnover-categories"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>按品类查看周转天数</summary>
      {result.kind === 'loading' && <p role="status">正在读取品类周转…</p>}
      {result.kind === 'failed' && <p role="status">{result.message}</p>}
      {rows.length > 0 && (
        <div className="sales-plan-table">
          <table>
            <thead>
              <tr>
                <th scope="col">品类</th>
                <th scope="col">回顾</th>
                <th scope="col">展望</th>
                <th scope="col">目标</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={String(row.category)}>
                  <th scope="row">{row.category}</th>
                  <td>{salesDisplay(row.review, ' 天')}</td>
                  <td>{salesDisplay(row.forecast, ' 天')}</td>
                  <td>{salesDisplay(salesRatio(row.targetInventory, row.targetDaily), ' 天')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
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
  const operations = hasOperations ? planData : dataOf(costsRead);
  const costs = operations?.summary;
  const prior = operations?.priorSummary;
  const orders = hasPeriodOrders
    ? { summary: currentData?.periodOrderSummary, period: currentData?.period }
    : dataOf(ordersRead);
  const current = currentData?.summary;
  const demand = salesNumber(orders?.summary?.fulfillment_order_quantity);
  const filled = salesNumber(orders?.summary?.fulfillment_shipped_quantity);
  const fulfillment = [
    {
      title: '本月考核订单满足率',
      rate: rate(orders?.summary?.fulfillment_rate),
      values: [
        ['考核需求量', demand],
        ['满足量', filled],
        ['考核缺货量', demand === null || filled === null ? null : demand - filled],
      ],
      links: [
        ['前20缺货 SKU', 'month-shortage-sku'],
        ['前10缺货订单', 'month-shortage'],
      ],
    },
    {
      title: '当前订单占用率',
      rate: rate(salesRatio(current?.scope_allocated, current?.scope_demand)),
      values: [
        ['当前需求量', current?.scope_demand],
        ['分仓已占用', current?.scope_allocated],
        ['当前缺货量', current?.scope_shortage],
      ],
      links: [['当前缺货订单', 'current-shortage']],
    },
  ] as const;
  const risks = [
    {
      id: 'shortage',
      title: '紧急补货预警',
      detail: '建议补货量',
      total: urgentCount ?? dataOf(urgentRead)?.total,
      quantity:
        urgentCount === null
          ? dataOf(urgentRead)?.tableSummary?.recommended_qty
          : stockPlan?.urgent_replenishment_qty,
    },
    {
      id: 'overstock',
      title: '滞库风险预警',
      detail: '滞库 SKU 库存量',
      total: stock?.summary?.overstock_count,
      quantity: stock?.summary?.overstock_qty,
    },
    {
      id: 'aging',
      title: '大日期产品追踪',
      detail: '90 天及以上库存量',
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
        <p className="sales-plan-refresh" role="status">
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
            <Heading id="sales-plan-overview" title="分仓库存概览" detail={snapshotLabel} />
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
                    <span>调拨在途 {salesDisplay(stockPlan?.in_transit, ' 件')}</span>
                  </p>
                </Measure>
                <Measure title="本月出库量" value={movement?.outgoing_qty} unit="件" help={['88']}>
                  <FlowProgress
                    title="分仓月度出货计划"
                    value={movement?.outgoing_qty}
                    plan={plan?.period_current_out}
                    help="63"
                    progressHelp="outProgress"
                  />
                </Measure>
                <Measure title="本月入库量" value={movement?.incoming_qty} unit="件" help={['87']}>
                  <FlowProgress
                    title="分仓月度调拨计划"
                    value={movement?.incoming_qty}
                    plan={plan?.period_current_transfer}
                    help="64"
                    progressHelp="inProgress"
                  />
                </Measure>
                <Measure
                  title="平均货龄天数"
                  value={stock?.summary?.average_age}
                  unit="天"
                  help={['50']}
                />
              </div>
              <div className="sales-plan-turnover">
                <Measure
                  title="分仓回顾周转天数"
                  value={stockPlan?.historical_turnover_days}
                  unit="天"
                  help={['47']}
                />
                <Measure
                  title="分仓展望周转天数"
                  value={stockPlan?.forecast_turnover_days}
                  unit="天"
                  help={['115']}
                />
                <Measure
                  title="分仓目标周转天数"
                  value={salesRatio(stockPlan?.target_turn_qty, stockPlan?.target_turn_daily)}
                  unit="天"
                  help={['102']}
                />
                {selected && <TurnoverCategories key={selected[0] + day} scope={scope} />}
              </div>
            </div>
          </section>
          <section aria-labelledby="sales-plan-operations">
            <Heading id="sales-plan-operations" title="运营数据" detail={day.slice(0, 7)} />
            <div className="sales-plan-card sales-plan-operations">
              <div className="sales-plan-costs">
                <div>
                  分仓仓储费 <SalesPlanMetricHelp title="分仓仓储费" ids={['89']} />
                  <strong>{salesDisplay(costs?.ccfje, ' 元')}</strong>
                </div>
                <div>
                  分仓运输费 <SalesPlanMetricHelp title="分仓运输费" ids={['90']} />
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
              detail={orders?.period?.end ? '考核统计截止 ' + orders.period.end : undefined}
              help={['8']}
            />
            <div className="sales-plan-card sales-plan-fulfillment">
              {fulfillment.map((item) => (
                <article key={item.title} className="sales-plan-order">
                  <h3>{item.title}</h3>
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
              detail="本月与去年同月"
              help={['91']}
            />
            <div className="sales-plan-card sales-plan-warehouse">
              <dl>
                <div>
                  <dt>本月过仓量</dt>
                  <dd>{salesDisplay(costs?.fc_act_dl_qty, ' 件')}</dd>
                </div>
                <div>
                  <dt>去年同月过仓量</dt>
                  <dd>{salesDisplay(prior?.fc_act_dl_qty, ' 件')}</dd>
                </div>
                <div>
                  <dt>过仓占比</dt>
                  <dd>-</dd>
                </div>
              </dl>
              <p className="sales-plan-note">过仓占比和按客户明细暂无可用来源。</p>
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
                  data-tone="warning"
                  key={item.id}
                  onClick={() => filterDetail(detail === item.id ? '' : item.id)}
                  aria-pressed={detail === item.id}
                >
                  <strong>{item.title}</strong>
                  <span className="sales-plan-risk-number">{salesDisplay(item.total, ' SKU')}</span>
                  <span className="sales-plan-note">
                    {item.detail} <strong>{salesDisplay(item.quantity, ' 件')}</strong>
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
        <SalesPlanLists
          detail={detail}
          onDetailChange={setDetail}
          scope={detailScope}
          currentOrders={currentRead}
        />
      </SalesPlanMetricHelpProvider>
    </main>
  );
}
