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

const snapshot = '2026-11-06';
const turnoverCategories = [
  { name: '汤圆', review: 11.8, forecast: 9.8, target: 9.0 },
  { name: '水饺', review: 9.7, forecast: 8.7, target: 8.5 },
  { name: '面点', review: 8.8, forecast: 8.3, target: 9.5 },
] as const;
type TurnoverKind = 'review' | 'forecast' | 'target';

const riskCards = [
  {
    id: 'shortage',
    title: '紧急补货预警',
    tone: 'critical',
    status: '严重',
    count: 52,
    detail: '补货指导量',
    volume: '1,409',
  },
  {
    id: 'overstock',
    title: '滞库风险预警',
    tone: 'warning',
    status: '预警',
    count: 64,
    detail: '滞销库存量',
    volume: '972',
  },
  {
    id: 'aging',
    title: '大日期产品追踪',
    tone: 'warning',
    status: '预警',
    count: 1,
    detail: '超期库存量',
    volume: '9',
  },
] as const;
const score = [
  ['分仓交付及时率', '91%', 'healthy', '92'],
  ['分仓准确交付率', '100%', 'healthy', '94'],
  ['分仓回单确认及时率', '100%', 'healthy', '96'],
  ['分仓库温符合率', '0%', 'critical', '95'],
  ['分仓冷链符合率', '100%', 'healthy', '93'],
  ['分仓新鲜度占比', '0%', 'critical', '97'],
] as const;
const passWarehouse = [
  ['当前月度百分比', '100%'],
  ['当前累计百分比', '99.7%'],
  ['同期月度百分比', '99%'],
  ['同期累计百分比', '93.1%'],
];
const fulfilled = [
  {
    title: '已开订单订单满足率',
    rate: '98.42',
    tone: 'brand',
    values: [
      ['下单量', '1,847'],
      ['发货量', '1,818'],
      ['缺货量', '29'],
    ],
    links: [
      ['前20缺货 SKU', 'month-shortage-sku'],
      ['前10缺货订单', 'month-shortage'],
    ],
  },
  {
    title: '未开订单订单满足率',
    rate: '63.17',
    tone: 'warning',
    values: [
      ['下单量', '1,499'],
      ['备货量', '947'],
      ['缺货量', '552'],
    ],
    links: [['当前缺货订单', 'current-shortage']],
  },
] as const;

function Heading({
  id,
  title,
  detail,
  help,
}: {
  id: string;
  title: string;
  detail: string;
  help?: readonly MetricId[];
}) {
  return (
    <header className="sales-plan-heading">
      <h2 id={id} className="sales-plan-metric-caption">
        {title}
        {help && <SalesPlanMetricHelp title={title} ids={help} />}
      </h2>
      <p>{detail}</p>
    </header>
  );
}

function MonthlyPlanMetric({ title, id }: { title: string; id: MetricId }) {
  return (
    <dl className="sales-plan-monthly-plan">
      <dt>
        {title}
        <SalesPlanMetricHelp title={title} ids={[id]} />
      </dt>
      <dd aria-label="暂无计划数据" title="暂无计划数据">
        —
      </dd>
    </dl>
  );
}

function TurnoverCategoryChart({ kind, label }: { kind: TurnoverKind; label: string }) {
  const points = turnoverCategories.map(({ name, ...values }) => ({
    name,
    value: values[kind],
    label: `${name} ${values[kind].toFixed(1)} 天`,
  }));
  return (
    <div
      className="sales-plan-turnover-chart"
      data-kind={kind}
      role="img"
      aria-label={`${label}，按品类，${points.map((point) => point.label).join('，')}`}
    >
      <div className="sales-plan-turnover-bars">
        {points.map(({ name, value, label: title }) => (
          <div
            className="sales-plan-turnover-bar"
            key={name}
            title={title}
            style={{ height: `${(value / 14) * 100}%` }}
          >
            <span>{value.toFixed(1)}</span>
          </div>
        ))}
      </div>
      <div className="sales-plan-turnover-axis" aria-hidden="true">
        {points.map(({ name }) => (
          <span key={name}>{name}</span>
        ))}
      </div>
    </div>
  );
}
export function SalesPlanDashboard({
  openSalesPlan,
  toolbarHost,
}: {
  openSalesPlan?: () => void;
  toolbarHost?: HTMLElement | null;
}) {
  const [days, setDays] = useState('7');
  const [growth, setGrowth] = useState('10');
  const [date, setDate] = useState(snapshot);
  const [detail, setDetail] = useState<DetailFilter>('');
  const [queryRevision, setQueryRevision] = useState(0);
  const [refreshNotice, setRefreshNotice] = useState('');
  const [showWarehouse, setShowWarehouse] = useState(false);
  const filterDetail = (value: DetailFilter) => {
    setDetail(value);
    setQueryRevision((previous) => previous + 1);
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
          setRefreshNotice(
            `已刷新演示看板，补货周期 ${days} 天，月度增长率 ${growth}%，查询日期 ${date}。指标仍使用 2026.11.06 演示快照。`,
          );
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
        <label className="sales-plan-filter">
          月度增长率
          <input
            className="sales-plan-field sales-plan-growth"
            type="number"
            min="-100"
            max="1000"
            value={growth}
            onChange={(event) => setGrowth(event.target.value)}
            required
          />
          <span>%</span>
        </label>
        <SalesPlanSelect label="分仓" value="南昌分仓" options={[['南昌分仓', '南昌分仓']]} />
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
  return (
    <main className="sales-plan-dashboard" aria-label="销售计划工作台">
      <style>{styles}</style>
      <SalesPlanMetricHelpProvider>
        {toolbarHost ? createPortal(toolbar, toolbarHost) : toolbar}
        {refreshNotice && (
          <p className="sales-plan-refresh" role="status">
            {refreshNotice}
          </p>
        )}

        <div className="sales-plan-top">
          <section aria-labelledby="sales-plan-overview">
            <Heading
              id="sales-plan-overview"
              title="分仓库存概览"
              detail="每 2 小时更新 · 本月 · 数量单位为箱"
            />
            <div className="sales-plan-card sales-plan-metrics">
              <div className="sales-plan-inventory-volume">
                <article className="sales-plan-metric">
                  <h3 className="sales-plan-metric-caption">
                    当前库存 <SalesPlanMetricHelp title="当前库存" ids={['42', '43', '73']} />
                  </h3>
                  <p className="sales-plan-value">
                    0.3<span>万箱</span>
                  </p>
                  <p className="sales-plan-note sales-plan-inventory-note">
                    <span>可用库存 0.2 万箱</span>
                    <span>调拨在途量 0 万箱</span>
                  </p>
                </article>
                <article className="sales-plan-metric">
                  <h3 className="sales-plan-metric-caption">
                    出库量 <SalesPlanMetricHelp title="出库量" ids={['88']} />
                  </h3>
                  <p className="sales-plan-value">
                    1,818<span>箱</span>
                  </p>
                  <MonthlyPlanMetric title="分仓月度出货计划" id="63" />
                  <progress value="20.15" max="100" aria-label="出库进度" />
                  <p className="sales-plan-note">
                    出库进度 20.15% <SalesPlanMetricHelp title="出库进度" ids={['outProgress']} />
                  </p>
                </article>
                <article className="sales-plan-metric">
                  <h3 className="sales-plan-metric-caption">
                    入库量 <SalesPlanMetricHelp title="入库量" ids={['87']} />
                  </h3>
                  <p className="sales-plan-value">
                    1,878<span>箱</span>
                  </p>
                  <MonthlyPlanMetric title="分仓月度调拨计划" id="64" />
                  <progress value="19.96" max="100" aria-label="入库进度" />
                  <p className="sales-plan-note">
                    入库进度 19.96% <SalesPlanMetricHelp title="入库进度" ids={['inProgress']} />
                  </p>
                </article>
                <article className="sales-plan-metric">
                  <h3 className="sales-plan-metric-caption">
                    平均货龄天数 <SalesPlanMetricHelp title="平均货龄天数" ids={['50']} />
                  </h3>
                  <p className="sales-plan-value">
                    24.6<span>天</span>
                  </p>
                  <p className="sales-plan-note">库存快照截至 11.06</p>
                </article>
              </div>
              <div className="sales-plan-turnover">
                <article className="sales-plan-metric">
                  <div className="sales-plan-turnover-reading">
                    <h3 className="sales-plan-metric-caption">
                      分仓回顾周转天数 <SalesPlanMetricHelp title="分仓回顾周转天数" ids={['47']} />
                    </h3>
                    <p className="sales-plan-value sales-plan-positive">
                      10.1<span>天</span>
                    </p>
                  </div>
                  <TurnoverCategoryChart kind="review" label="分仓回顾周转天数" />
                </article>
                <article className="sales-plan-metric">
                  <div className="sales-plan-turnover-reading">
                    <h3 className="sales-plan-metric-caption">
                      分仓展望周转天数{' '}
                      <SalesPlanMetricHelp title="分仓展望周转天数" ids={['115']} />
                    </h3>
                    <p className="sales-plan-value sales-plan-positive">
                      8.93<span>天</span>
                    </p>
                  </div>
                  <TurnoverCategoryChart kind="forecast" label="分仓展望周转天数" />
                </article>
                <article className="sales-plan-metric sales-plan-turnover-target">
                  <div className="sales-plan-turnover-reading">
                    <h3 className="sales-plan-metric-caption">
                      分仓目标周转天数{' '}
                      <SalesPlanMetricHelp title="分仓目标周转天数" ids={['102']} />
                    </h3>
                    <p className="sales-plan-value">
                      9.0<span>天</span>
                    </p>
                    <p className="sales-plan-note">演示目标</p>
                  </div>
                  <TurnoverCategoryChart kind="target" label="分仓目标周转天数" />
                </article>
              </div>
            </div>
          </section>
          <section aria-labelledby="sales-plan-operations">
            <Heading id="sales-plan-operations" title="运营数据" detail="每 12 小时更新 · 本月" />
            <div className="sales-plan-card sales-plan-operations">
              <div className="sales-plan-costs">
                <div>
                  <span className="sales-plan-metric-caption">
                    分仓仓储费 <SalesPlanMetricHelp title="分仓仓储费" ids={['89']} />
                  </span>
                  <strong>¥ 1,906</strong>
                </div>
                <div>
                  <span className="sales-plan-metric-caption">
                    分仓运输费 <SalesPlanMetricHelp title="分仓运输费" ids={['90']} />
                  </span>
                  <strong>¥ 7,046</strong>
                </div>
              </div>
              <div className="sales-plan-score">
                <h3>考核指标</h3>
                <dl>
                  {score.map(([label, value, tone, help]) => (
                    <div key={label}>
                      <dt className="sales-plan-metric-caption">
                        {label}
                        <SalesPlanMetricHelp title={label} ids={[help]} />
                      </dt>
                      <dd data-tone={tone}>{value}</dd>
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
              detail="每 2 小时更新 · 订单量单位为箱"
              help={['8', 'unopenedOrder']}
            />
            <div className="sales-plan-card sales-plan-fulfillment">
              {fulfilled.map((item) => (
                <article key={item.title} className="sales-plan-order">
                  <h3 className="sales-plan-metric-caption">
                    {item.title}
                    <SalesPlanMetricHelp
                      title={item.title}
                      ids={
                        item.tone === 'brand'
                          ? ['8', 'openedDemand', 'openedShip', 'openedGap']
                          : ['unopenedOrder', 'unopenedGap']
                      }
                    />
                  </h3>
                  <div className="sales-plan-order-body">
                    <div
                      className="sales-plan-ring"
                      style={{
                        background:
                          item.tone === 'brand'
                            ? `conic-gradient(var(--sales-ring-fill) ${item.rate}%, var(--sales-ring-track) 0)`
                            : `conic-gradient(var(--sales-warning-ring-fill) ${item.rate}%, var(--sales-warning-ring-track) 0)`,
                      }}
                    >
                      <div>
                        <strong>
                          {item.rate}
                          <span>%</span>
                        </strong>
                      </div>
                    </div>
                    <dl>
                      {item.values.map(([label, value]) => (
                        <div key={label}>
                          <dt>{label}</dt>
                          <dd>{value}</dd>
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
              detail="南昌分仓 · 当前与同期"
              help={['passMonthly', 'passCumulative', '91']}
            />
            <div className="sales-plan-card sales-plan-warehouse">
              <dl>
                {passWarehouse.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <button
                className="sales-plan-link"
                type="button"
                aria-expanded={showWarehouse}
                onClick={() => setShowWarehouse(!showWarehouse)}
              >
                分仓客户过仓明细 {showWarehouse ? '▴' : '→'}
              </button>
              {showWarehouse && (
                <ul className="sales-plan-customer-list" aria-label="分仓客户过仓明细样例">
                  <li>
                    <span>示例客户 A</span>
                    <strong>100%</strong>
                  </li>
                  <li>
                    <span>示例客户 B</span>
                    <strong>98.7%</strong>
                  </li>
                </ul>
              )}
            </div>
          </section>

          <section aria-labelledby="sales-plan-risk">
            <Heading
              id="sales-plan-risk"
              title="风险预警中心"
              detail="库存快照截至 11.06 · 点击查看明细样例"
              help={['urgent', '66', 'overstock', '117', '119']}
            />
            <div className="sales-plan-risks">
              {riskCards.map((item) => (
                <button
                  type="button"
                  className="sales-plan-card sales-plan-risk"
                  data-tone={item.tone}
                  key={item.id}
                  onClick={() => filterDetail(detail === item.id ? '' : item.id)}
                  aria-pressed={detail === item.id}
                >
                  <span className={`sales-plan-status ${item.tone}`}>{item.status}</span>
                  <strong>{item.title}</strong>
                  <span className="sales-plan-risk-number">
                    {item.count}
                    <small> SKU</small>
                  </span>
                  <span className="sales-plan-note">
                    {item.detail} <strong>{item.volume}</strong>
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>

        <SalesPlanLists detail={detail} queryRevision={queryRevision} onDetailChange={setDetail} />
      </SalesPlanMetricHelpProvider>
    </main>
  );
}
