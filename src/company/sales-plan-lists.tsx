import React, { Fragment, useId, useRef, useState } from 'react';
import { PlanPagination } from '../shared/plan-pagination.tsx';
import { useSalesPlanPage } from './sales-plan-pagination.ts';
import { SalesPlanSearch, SalesPlanSelect } from './sales-plan-controls.tsx';
import { downloadSalesPlanCsv } from './sales-plan-csv.ts';
import { SalesPlanReplenishment } from './sales-plan-replenishment.tsx';
import { SalesPlanTaskAction, SalesPlanTaskProvider } from './sales-plan-task.tsx';
import { SalesPlanMetricHelp, type MetricId } from './sales-plan-metric-help.tsx';

export type DetailFilter =
  | ''
  | 'month-shortage-sku'
  | 'month-shortage'
  | 'current-shortage'
  | 'shortage'
  | 'overstock'
  | 'aging';
type AgeRisk = '' | '健康' | '预警' | '严重';
type OrderLine = {
  sku: string;
  product: string;
  demand: number;
  allocated: number;
  shortage: number;
};

const tabs = [
  ['replenishment', '产品补货计划'],
  ['orders', '当前订单'],
  ['age', '货龄结构'],
] as const;
type ListTab = (typeof tabs)[number][0];
const warehouse = '南昌分仓';
const stockDate = '2026-11-06';
const fmt = new Intl.NumberFormat('zh-CN');
const number = (value: number) => fmt.format(value);

const products = [
  {
    sku: '100231',
    name: '黑芝麻汤圆 400g',
    category: '汤圆',
    group: '黑芝麻汤圆',
    tag: '常规',
    batches: [
      [12, 640],
      [37, 108],
      [67, 27],
    ],
    daily: 58.2,
    turnover: 13.3,
  },
  {
    sku: '100258',
    name: '花生汤圆 400g',
    category: '汤圆',
    group: '花生汤圆',
    tag: '常规',
    batches: [
      [14, 214],
      [45, 152],
      [103, 76],
    ],
    daily: 25.6,
    turnover: 17.3,
  },
  {
    sku: '200118',
    name: '猪肉白菜水饺 500g',
    category: '水饺',
    group: '猪肉水饺',
    tag: '常规',
    batches: [
      [11, 320],
      [29, 145],
    ],
    daily: 62.1,
    turnover: 7.5,
  },
  {
    sku: '200162',
    name: '玉米蔬菜水饺 500g',
    category: '水饺',
    group: '蔬菜水饺',
    tag: '常规',
    batches: [
      [19, 155],
      [32, 88],
    ],
    daily: 28.4,
    turnover: 8.6,
  },
  {
    sku: '300094',
    name: '奶香馒头 360g',
    category: '面点',
    group: '馒头',
    tag: '常规',
    batches: [
      [22, 210],
      [75, 9],
    ],
    daily: 21.3,
    turnover: 10.3,
  },
  {
    sku: '300137',
    name: '鲜肉小笼包 400g',
    category: '面点',
    group: '小笼包',
    tag: '常规',
    batches: [
      [9, 160],
      [42, 77],
    ],
    daily: 30.2,
    turnover: 7.8,
  },
];
const ageBands = [
  { label: '0–29 天', includes: (days: number) => days < 30 },
  { label: '30–59 天', includes: (days: number) => days >= 30 && days < 60 },
  { label: '60–89 天', includes: (days: number) => days >= 60 && days < 90 },
  { label: '90 天及以上', includes: (days: number) => days >= 90 },
] as const;

function line(
  product: (typeof products)[number],
  demand: number,
  allocated: number,
  shortage: number,
): OrderLine {
  return { sku: product.sku, product: product.name, demand, allocated, shortage };
}
const orders = [
  {
    id: 'SO-1106-001',
    customer: '示例客户 A',
    date: '2026-11-06',
    lines: [line(products[0], 12, 12, 0)],
  },
  {
    id: 'SO-1106-002',
    customer: '示例客户 B',
    date: '2026-11-06',
    lines: [line(products[2], 50, 42, 8), line(products[4], 22, 18, 0)],
  },
  {
    id: 'SO-1106-003',
    customer: '示例客户 C',
    date: '2026-11-06',
    lines: [line(products[1], 9, 9, 0), line(products[3], 26, 26, 0)],
  },
  {
    id: 'SO-1105-008',
    customer: '示例客户 A',
    date: '2026-11-05',
    lines: [line(products[0], 60, 42, 12), line(products[5], 24, 15, 9)],
  },
  {
    id: 'SO-1105-012',
    customer: '示例客户 D',
    date: '2026-11-05',
    lines: [line(products[4], 20, 20, 0)],
  },
  {
    id: 'SO-1105-014',
    customer: '示例客户 E',
    date: '2026-11-05',
    lines: [line(products[5], 15, 15, 0)],
  },
];
const monthShortages = [
  {
    id: 'SO-1103-004',
    customer: '示例客户 B',
    date: '2026-11-03',
    lines: [line(products[2], 80, 68, 12)],
  },
  {
    id: 'SO-1102-009',
    customer: '示例客户 A',
    date: '2026-11-02',
    lines: [line(products[0], 60, 50, 10), line(products[5], 30, 23, 7)],
  },
];
const orderColumns = [
  '订单号',
  '分仓',
  '下游客户',
  '订单日期',
  'SKU个数',
  '需求量（件）',
  '分仓已占用（件）',
  '剩余需求量（件）',
  '缺货量（件）',
  '状态',
];
const lineColumns = [
  '产品',
  '需求量（件）',
  '分仓已占用（件）',
  '剩余需求量（件）',
  '缺货量（件）',
];
const ageColumns = [
  '风险状态',
  '产品标签',
  '产品编码',
  '产品名称',
  '分仓',
  '产品大类',
  '物料组',
  '库存量（件）',
  '平均货龄（天）',
  '最大货龄（天）',
  ...ageBands.map((band) => band.label + '库存量／占比'),
  '近30日日均出库量',
  '回顾周转天数',
  '处理建议',
  '操作',
];

function total(lines: OrderLine[], key: 'demand' | 'allocated' | 'shortage') {
  return lines.reduce((sum, item) => sum + item[key], 0);
}
function monthShortageRanking() {
  const totals = new Map<string, number>();
  for (const order of monthShortages) {
    for (const { sku, shortage } of order.lines) {
      if (shortage <= 0) continue;
      totals.set(sku, (totals.get(sku) ?? 0) + shortage);
    }
  }
  return new Map([...totals].sort((a, b) => b[1] - a[1]).slice(0, 20));
}
const rankedShortageSkus = monthShortageRanking();
const rankedShortageOrders = monthShortages
  .filter((order) => total(order.lines, 'shortage') > 0)
  .sort((a, b) => total(b.lines, 'shortage') - total(a.lines, 'shortage'))
  .slice(0, 10);
function exportOrders(rows: typeof orders) {
  const header = [
    '订单号',
    '分仓',
    '下游客户',
    '订单日期',
    'SKU',
    '产品名称',
    ...lineColumns.slice(1),
  ];
  const data = rows.flatMap((order) =>
    order.lines.map((item) => [
      order.id,
      warehouse,
      order.customer,
      order.date,
      item.sku,
      item.product,
      item.demand,
      item.allocated,
      item.demand - item.allocated,
      item.shortage,
    ]),
  );
  downloadSalesPlanCsv('分仓订单产品明细-演示.csv', [header, ...data]);
}

function TableHeader({
  columns,
  select,
  help,
}: {
  columns: readonly string[];
  select?: React.ReactNode;
  help?: Readonly<Partial<Record<string, MetricId>>>;
}) {
  return (
    <thead>
      <tr>
        {select && (
          <th scope="col" className="sales-plan-select-cell">
            {select}
          </th>
        )}
        {columns.map((label) => (
          <th scope="col" key={label}>
            {label}
            {help?.[label] && <SalesPlanMetricHelp title={label} ids={[help[label]]} />}
          </th>
        ))}
      </tr>
    </thead>
  );
}

function OrderLines({ order }: { order: (typeof orders)[number] }) {
  const { pageRows, pagination } = useSalesPlanPage(order.lines);
  return (
    <div className="sales-plan-sublist" aria-label={order.id + '订单明细'}>
      <strong>订单明细</strong>
      <table>
        <TableHeader columns={lineColumns} />
        <tbody>
          {pageRows.map((item) => (
            <tr key={item.sku}>
              <th scope="row">
                {item.sku} {item.product}
              </th>
              {[item.demand, item.allocated, item.demand - item.allocated, item.shortage].map(
                (value, index) => (
                  <td key={index}>{number(value)}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <PlanPagination {...pagination} ariaLabel={order.id + '订单明细分页'} />
    </div>
  );
}

function OrdersList({ detail, clearDetail }: { detail: DetailFilter; clearDetail: () => void }) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [shortageOnly, setShortageOnly] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const monthly = detail === 'month-shortage';
  const currentShortage = detail === 'shortage' || detail === 'current-shortage';
  const query = search.trim().toLowerCase();
  const rows = (monthly ? rankedShortageOrders : orders).filter(
    (order) =>
      (!(shortageOnly || currentShortage) || total(order.lines, 'shortage') > 0) &&
      [order.id, order.customer, ...order.lines.flatMap((item) => [item.sku, item.product])].some(
        (text) => text.toLowerCase().includes(query),
      ),
  );
  const selectedRows = rows.filter((order) => selected.has(order.id));
  const { pageRows, pagination } = useSalesPlanPage(
    rows,
    JSON.stringify([detail, query, shortageOnly]),
  );
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const reset = () => {
    setDraft('');
    setSearch('');
    setShortageOnly(false);
    setSelected(new Set());
    clearDetail();
  };
  const choose = (id: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  return (
    <>
      <form
        className="sales-plan-controls sales-plan-detail-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(draft);
          setSelected(new Set());
        }}
      >
        {monthly && <span className="sales-plan-demo">前 10 缺货订单 · 本月</span>}
        {currentShortage && <span className="sales-plan-demo">当前缺货订单</span>}
        <SalesPlanSearch
          label="客户订单号 / 下游客户 / SKU"
          placeholder="订单号、客户或 SKU"
          value={draft}
          onChange={setDraft}
          onClear={() => {
            setDraft('');
            setSearch('');
            setSelected(new Set());
          }}
        />
        <button className="sales-plan-secondary" type="submit">
          查询
        </button>
        <SalesPlanSelect
          label="状态"
          value={shortageOnly || currentShortage || monthly ? '缺口' : '全部'}
          options={[
            ['全部', '全部'],
            ['缺口', '缺口'],
          ]}
          onChange={(value) => {
            setShortageOnly(value === '缺口');
            if ((currentShortage || monthly) && value === '全部') clearDetail();
            setSelected(new Set());
          }}
        />
        <button className="sales-plan-secondary" type="button" onClick={reset}>
          清空筛选
        </button>
      </form>
      <div className="sales-plan-controls sales-plan-detail-toolbar">
        <button
          className="sales-plan-secondary"
          type="button"
          disabled={!rows.length}
          onClick={() => setSelected(new Set(rows.map((order) => order.id)))}
        >
          全选筛选结果
        </button>
        <button
          className="sales-plan-secondary"
          type="button"
          disabled={!selectedRows.length}
          onClick={() => setSelected(new Set())}
        >
          取消选择
        </button>
        <span role="status">已选 {selectedRows.length} 个订单</span>
        <button
          className="sales-plan-secondary"
          type="button"
          disabled={!selectedRows.length}
          onClick={() => exportOrders(selectedRows)}
        >
          导出已选明细
        </button>
        <button
          className="sales-plan-secondary"
          type="button"
          disabled={!rows.length}
          onClick={() => exportOrders(rows)}
        >
          导出全部明细
        </button>
      </div>
      {rows.length ? (
        <div
          className={`sales-plan-table sales-plan-orders-table${monthly ? '' : ' sales-plan-has-row-actions'}`}
          role="region"
          aria-label="订单列表"
          tabIndex={0}
        >
          <table>
            <TableHeader
              columns={monthly ? orderColumns : [...orderColumns, '操作']}
              select={
                <input
                  type="checkbox"
                  aria-label="选择筛选结果"
                  checked={allSelected}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked ? new Set(rows.map((order) => order.id)) : new Set(),
                    )
                  }
                />
              }
            />
            <tbody>
              {pageRows.map((order) => {
                const demand = total(order.lines, 'demand');
                const occupied = total(order.lines, 'allocated');
                const shortage = total(order.lines, 'shortage');
                return (
                  <Fragment key={order.id}>
                    <tr>
                      <td className="sales-plan-select-cell">
                        <input
                          type="checkbox"
                          aria-label={'选择订单 ' + order.id}
                          checked={selected.has(order.id)}
                          onChange={(event) => choose(order.id, event.target.checked)}
                        />
                      </td>
                      <th scope="row">
                        <button
                          className="sales-plan-link"
                          type="button"
                          aria-expanded={expanded === order.id}
                          onClick={() => setExpanded(expanded === order.id ? '' : order.id)}
                        >
                          {expanded === order.id ? '▾' : '▸'} {order.id}
                        </button>
                      </th>
                      <td>{warehouse}</td>
                      <td>{order.customer}</td>
                      <td>{order.date}</td>
                      {[order.lines.length, demand, occupied, demand - occupied, shortage].map(
                        (value, index) => (
                          <td key={index}>{number(value)}</td>
                        ),
                      )}
                      <td>
                        <span className={`sales-plan-status ${shortage ? 'critical' : 'healthy'}`}>
                          {shortage ? '缺口' : '正常'}
                        </span>
                      </td>
                      {!monthly && (
                        <td>
                          <SalesPlanTaskAction
                            source={{
                              id: 'order:' + order.id,
                              facts: [
                                ['分仓', warehouse],
                                ['订单号', order.id],
                                ['下游客户', order.customer],
                                ['缺货量', `${number(shortage)} 件`],
                              ],
                              content: `跟进订单 ${order.id} 的备货和履约情况。`,
                            }}
                          />
                        </td>
                      )}
                    </tr>
                    {expanded === order.id && (
                      <tr>
                        <td colSpan={orderColumns.length + (monthly ? 1 : 2)}>
                          <OrderLines order={order} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sales-plan-detail-empty">当前筛选无匹配订单。</p>
      )}
      <PlanPagination {...pagination} ariaLabel="当前订单分页" />
    </>
  );
}

function ageStatus(batches: number[][]): Exclude<AgeRisk, ''> {
  if (batches.some(([days]) => days >= 90)) return '严重';
  return batches.some(([days]) => days >= 60) ? '预警' : '健康';
}
function BatchLines({
  product,
  batches,
  scope,
}: {
  product: (typeof products)[number];
  batches: number[][];
  scope: string;
}) {
  const { pageRows, pagination } = useSalesPlanPage(batches, scope);
  return (
    <div className="sales-plan-sublist" aria-label={product.sku + '库存批次'}>
      <strong>库存批次明细 · {product.sku}</strong>
      <table>
        <TableHeader columns={['生产日期', '库存量（件）', '可用库存（件）', '货龄（天）']} />
        <tbody>
          {pageRows.map(([days, quantity]) => {
            const date = new Date(Date.parse(stockDate) - days * 86400000)
              .toISOString()
              .slice(0, 10);
            return (
              <tr key={days}>
                <th scope="row">{date}</th>
                <td>{number(quantity)}</td>
                <td>{number(quantity)}</td>
                <td>{days}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <PlanPagination {...pagination} ariaLabel={product.sku + '库存批次分页'} />
    </div>
  );
}

function AgeList({ detail, clearDetail }: { detail: DetailFilter; clearDetail: () => void }) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [risk, setRisk] = useState<AgeRisk>('');
  const [ages, setAges] = useState<string[]>([]);
  const [expanded, setExpanded] = useState('');
  const fromDashboard = detail === 'overstock' ? '严重' : detail === 'aging' ? '预警' : '';
  const selectedRisk = fromDashboard || risk;
  const query = search.trim().toLowerCase();
  const rows = products
    .map((product) => {
      const status = ageStatus(product.batches);
      const batches = product.batches.filter(
        ([days]) =>
          !ages.length ||
          ages.some((age) => (age === '90+' ? days >= 90 : days >= 60 && days < 90)),
      );
      return { product, status, batches };
    })
    .filter(
      ({ product, status, batches }) =>
        batches.length &&
        (!category || product.category === category) &&
        (!selectedRisk || selectedRisk === status) &&
        [product.sku, product.name, product.group].some((value) =>
          value.toLowerCase().includes(query),
        ),
    );
  const ageScope = ages.join(',');
  const { pageRows, pagination } = useSalesPlanPage(
    rows,
    JSON.stringify([detail, query, category, selectedRisk, ageScope]),
  );
  const reset = () => {
    setDraft('');
    setSearch('');
    setCategory('');
    setRisk('');
    setAges([]);
    clearDetail();
  };
  return (
    <>
      <form
        className="sales-plan-controls sales-plan-detail-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(draft);
        }}
      >
        <SalesPlanSearch
          label="SKU / 产品名称"
          placeholder="搜索 SKU 或产品"
          value={draft}
          onChange={setDraft}
          onClear={() => {
            setDraft('');
            setSearch('');
          }}
        />
        <button className="sales-plan-secondary" type="submit">
          查询
        </button>
        <SalesPlanSelect
          label="产品大类"
          value={category}
          options={[
            ['', '全部'],
            ...[...new Set(products.map((product) => product.category))].map(
              (value) => [value, value] as const,
            ),
          ]}
          onChange={setCategory}
        />
        <SalesPlanSelect
          label="风险状态"
          value={selectedRisk}
          options={[
            ['', '全部'],
            ['健康', '健康'],
            ['预警', '预警'],
            ['严重', '严重'],
          ]}
          onChange={(value) => {
            setRisk(value as AgeRisk);
            clearDetail();
          }}
        />
        <button className="sales-plan-secondary" type="button" onClick={reset}>
          清空筛选
        </button>
      </form>
      <div
        className="sales-plan-controls sales-plan-detail-toolbar"
        role="group"
        aria-label="货龄筛选"
      >
        <strong>货龄筛选</strong>
        {[
          ['60-90', '60–89 天'],
          ['90+', '90 天及以上'],
        ].map(([value, label]) => (
          <label key={value}>
            <input
              type="checkbox"
              checked={ages.includes(value)}
              onChange={(event) =>
                setAges((previous) =>
                  event.target.checked
                    ? [...previous, value]
                    : previous.filter((age) => age !== value),
                )
              }
            />
            {label}
          </label>
        ))}
      </div>
      {rows.length ? (
        <div
          className="sales-plan-table sales-plan-age-table sales-plan-has-row-actions"
          role="region"
          aria-label="货龄结构列表"
          tabIndex={0}
        >
          <table>
            <TableHeader
              columns={ageColumns}
              help={{
                '库存量（件）': '42',
                '平均货龄（天）': '50',
                近30日日均出库量: '77',
                回顾周转天数: '47',
              }}
            />
            <tbody>
              {pageRows.map(({ product, status, batches }) => {
                const quantity = batches.reduce((sum, [, qty]) => sum + qty, 0);
                const weighted = batches.reduce((sum, [days, qty]) => sum + days * qty, 0);
                const bucketCells = ageBands.map((band) => {
                  const count = batches.reduce(
                    (sum, [days, qty]) => sum + (band.includes(days) ? qty : 0),
                    0,
                  );
                  return `${number(count)} / ${((count / quantity) * 100).toFixed(1)}%`;
                });
                return (
                  <Fragment key={product.sku}>
                    <tr>
                      <td>
                        <span
                          className={`sales-plan-status ${status === '严重' ? 'critical' : status === '预警' ? 'warning' : 'healthy'}`}
                        >
                          {status}
                        </span>
                      </td>
                      <td>{product.tag}</td>
                      <th scope="row">
                        <button
                          className="sales-plan-link"
                          type="button"
                          aria-expanded={expanded === product.sku}
                          onClick={() => setExpanded(expanded === product.sku ? '' : product.sku)}
                        >
                          {expanded === product.sku ? '▾' : '▸'} {product.sku}
                        </button>
                      </th>
                      <td>{product.name}</td>
                      <td>{warehouse}</td>
                      <td>{product.category}</td>
                      <td>{product.group}</td>
                      <td>{number(quantity)}</td>
                      <td>{(weighted / quantity).toFixed(1)}</td>
                      <td>{Math.max(...batches.map(([days]) => days))}</td>
                      {bucketCells.map((value, index) => (
                        <td key={index}>{value}</td>
                      ))}
                      <td>{product.daily.toFixed(1)}</td>
                      <td>{product.turnover.toFixed(1)}</td>
                      <td>
                        {status === '严重'
                          ? '核对滞库批次并安排消化'
                          : status === '预警'
                            ? '优先消化高货龄批次'
                            : '按先进先出执行'}
                      </td>
                      <td>
                        <SalesPlanTaskAction
                          source={{
                            id: 'age:' + product.sku,
                            facts: [
                              ['分仓', warehouse],
                              ['产品', `${product.sku} · ${product.name}`],
                              ['风险状态', status],
                              ['筛选后库存', `${number(quantity)} 件`],
                              ['筛选后平均货龄', `${(weighted / quantity).toFixed(1)} 天`],
                            ],
                            content: `核对 ${product.name} 的库存批次和货龄，跟进处理。`,
                          }}
                        />
                      </td>
                    </tr>
                    {expanded === product.sku && (
                      <tr>
                        <td colSpan={ageColumns.length}>
                          <BatchLines product={product} batches={batches} scope={ageScope} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sales-plan-detail-empty">当前筛选无匹配库存。</p>
      )}
      <PlanPagination {...pagination} ariaLabel="货龄结构分页" />
    </>
  );
}

export function SalesPlanLists({
  detail,
  queryRevision,
  onDetailChange,
}: {
  detail: DetailFilter;
  queryRevision: number;
  onDetailChange: (value: DetailFilter) => void;
}) {
  const [manualTab, setManualTab] = useState<ListTab>('orders');
  const tab: ListTab =
    detail === 'month-shortage-sku'
      ? 'replenishment'
      : detail
        ? detail === 'overstock' || detail === 'aging'
          ? 'age'
          : 'orders'
        : manualTab;
  const id = useId();
  const tabButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const selectTab = (next: ListTab) => {
    setManualTab(next);
    onDetailChange('');
  };
  const clearDetail = () => selectTab(tab);
  return (
    <section
      id="sales-plan-details"
      className="sales-plan-card sales-plan-detail-panel"
      aria-label="补货、订单与货龄明细"
    >
      <div role="tablist" aria-label="补货、订单与货龄明细" className="sales-plan-detail-tabs">
        {tabs.map(([key, label], index) => (
          <button
            key={key}
            ref={(button) => {
              tabButtons.current[index] = button;
            }}
            type="button"
            role="tab"
            id={id + '-' + key}
            aria-selected={tab === key}
            aria-controls={id + '-panel-' + key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => {
              if (tab !== key) selectTab(key);
            }}
            onKeyDown={(event) => {
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabs.length - 1
                    : event.key === 'ArrowRight'
                      ? (index + 1) % tabs.length
                      : event.key === 'ArrowLeft'
                        ? (index + tabs.length - 1) % tabs.length
                        : -1;
              if (next < 0) return;
              event.preventDefault();
              if (tabs[next][0] !== tab) selectTab(tabs[next][0]);
              tabButtons.current[next]?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <SalesPlanTaskProvider>
        <div
          role="tabpanel"
          id={id + '-panel-replenishment'}
          aria-labelledby={id + '-replenishment'}
          hidden={tab !== 'replenishment'}
        >
          <SalesPlanReplenishment
            products={products}
            warehouse={warehouse}
            shortageRanking={detail === 'month-shortage-sku' ? rankedShortageSkus : undefined}
            queryRevision={queryRevision}
            clearDetail={clearDetail}
          />
        </div>
        <div
          role="tabpanel"
          id={id + '-panel-orders'}
          aria-labelledby={id + '-orders'}
          hidden={tab !== 'orders'}
        >
          <OrdersList
            key={
              detail === 'month-shortage' || detail === 'current-shortage'
                ? queryRevision
                : 'orders'
            }
            detail={detail}
            clearDetail={clearDetail}
          />
        </div>
        <div
          role="tabpanel"
          id={id + '-panel-age'}
          aria-labelledby={id + '-age'}
          hidden={tab !== 'age'}
        >
          <AgeList detail={detail} clearDetail={clearDetail} />
        </div>
      </SalesPlanTaskProvider>
    </section>
  );
}
