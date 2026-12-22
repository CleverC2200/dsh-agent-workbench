import React, { Fragment, useId, useState } from 'react';
import { ApsTaskDraft, parseApsDraft } from '../client/task-inbox.tsx';
import { PlanPagination } from '../shared/plan-pagination.tsx';
import { useOrderSelection, orderKey } from './sales-plan-order-selection.ts';
import { SalesPlanSearch, SalesPlanSelect } from './sales-plan-controls.tsx';
import { downloadSalesPlanCsv } from './sales-plan-csv.ts';
import {
  salesDisplay,
  salesNumber,
  useSalesPlanData,
  type SalesPlanReadState,
  type SalesPlanRow,
  type SalesPlanScope,
} from './sales-plan-data.ts';

export type DetailFilter =
  | ''
  | 'month-shortage-sku'
  | 'month-shortage'
  | 'current-shortage'
  | 'shortage'
  | 'overstock'
  | 'aging';

type Column = readonly [label: string, key: string, format?: 'quantity' | 'ratio'];
const tabs = [
  ['replenishment', '产品补货计划'],
  ['current-orders', '当前订单'],
  ['age', '货龄结构'],
] as const;
type ListTab = (typeof tabs)[number][0];

const restockColumns = [
  ['产品编码', 'sku'],
  ['产品名称', 'material_name'],
  ['现存量（件）', 'inventory_qty', 'quantity'],
  ['可用量（件）', 'available_qty', 'quantity'],
  ['占单量（件）', 'occupied_qty', 'quantity'],
  ['需求（件）', 'current_order_demand', 'quantity'],
  ['调拨在途量（件）', 'open_transfer_reported_qty', 'quantity'],
  ['分仓', 'warehouse_name'],
  ['缺货量（件）', 'current_order_shortage', 'quantity'],
  ['回顾周转（天）', 'historical_turnover_days', 'quantity'],
  ['目标库存（件）', 'target_inventory_qty', 'quantity'],
  ['本月剩余出货计划（件）', 'period_remaining_out', 'quantity'],
  ['近30日日均出货（件）', 'rolling_ship_daily', 'quantity'],
  ['预计月末库存（件）', 'expected_month_end_qty', 'quantity'],
  ['本月剩余调拨计划（件）', 'remaining_transfer_qty', 'quantity'],
  ['建议补货量（件）', 'recommended_qty', 'quantity'],
  ['补货说明', 'replenishment_note'],
  ['产品大类', 'category'],
  ['物料组', 'material_group'],
  ['展望周转（天）', 'forecast_turnover_days', 'quantity'],
  ['本月出货计划（件）', 'period_current_out', 'quantity'],
  ['本月计划日均出货（件）', 'period_current_daily', 'quantity'],
  ['本月已发货量（件）', 'month_ship_positive', 'quantity'],
  ['本月调拨计划（件）', 'period_current_transfer', 'quantity'],
  ['已调拨（件）', 'transferred_qty', 'quantity'],
  ['当前调拨备单（件）', 'preparing', 'quantity'],
  ['当前调拨在途（件）', 'in_transit', 'quantity'],
  ['次月出货计划（件）', 'period_next_out', 'quantity'],
  ['次月计划日均出货（件）', 'period_next_daily', 'quantity'],
  ['次月调拨计划（件）', 'period_next_transfer', 'quantity'],
  ['补货周期（天）', 'cycle_days', 'quantity'],
  ['目标覆盖天数', 'safety_days', 'quantity'],
  ['安全库存差异量（件）', 'target_gap_qty', 'quantity'],
  ['紧急 SKU', 'urgent'],
  ['取数来源', 'plan_source'],
  ['计算状态', 'calculation_status'],
  ['上月实际出库量（件）', 'last_month_actual_qty', 'quantity'],
  ['本月日均出库量（件）', 'current_day_avg_qty', 'quantity'],
] satisfies readonly Column[];

const orderColumns = [
  ['订单号', 'order_no'],
  ['分仓', 'warehouse_name'],
  ['下游客户', 'customer_name'],
  ['订单日期', 'created_at'],
  ['需求日期', 'requested_at'],
  ['SKU 个数', 'sku_count', 'quantity'],
  ['需求量（件）', 'demand', 'quantity'],
  ['分仓已占用（件）', 'allocated', 'quantity'],
  ['剩余需求量（件）', 'remaining', 'quantity'],
  ['缺货量（件）', 'shortage', 'quantity'],
  ['状态', 'order_status'],
] satisfies readonly Column[];

const ageColumns = [
  ['风险状态', 'risk_current'],
  ['产品标签', 'product_tag'],
  ['产品编码', 'material_code'],
  ['产品名称', 'material_name'],
  ['分仓', 'warehouse_name'],
  ['产品大类', 'product_categ_name'],
  ['物料组', 'material_group_name'],
  ['库存量（件）', 'total_qty', 'quantity'],
  ['平均货龄（天）', 'average_age', 'quantity'],
  ['最大货龄（天）', 'max_age', 'quantity'],
  ['0–29 天库存量／占比', 'age0_30', 'ratio'],
  ['30–59 天库存量／占比', 'age31_60', 'ratio'],
  ['60–89 天库存量／占比', 'age60_89', 'ratio'],
  ['90 天及以上库存量／占比', 'age90_plus', 'ratio'],
  ['近30日日均出库量', 'daily_movement', 'quantity'],
  ['回顾周转天数', 'historical_turnover', 'quantity'],
  ['处理建议', 'warning'],
] satisfies readonly Column[];

const rankedOrders = [
  ['订单号', 'code'],
  ['客户', 'name'],
  ['缺货量（件）', 'shortage', 'quantity'],
] satisfies readonly Column[];
const rankedSkus = [
  ['产品编码', 'code'],
  ['产品名称', 'name'],
  ['缺货量（件）', 'shortage', 'quantity'],
] satisfies readonly Column[];

const lineColumns = [
  ['产品编码', 'sku'],
  ['产品名称', 'material_name'],
  ['需求量（件）', 'demand', 'quantity'],
  ['分仓已占用（件）', 'allocated', 'quantity'],
  ['剩余需求量（件）', 'remaining', 'quantity'],
  ['缺货量（件）', 'shortage', 'quantity'],
] satisfies readonly Column[];
const batchColumns = [
  ['生产日期', 'production_date'],
  ['库存（件）', 'quantity', 'quantity'],
  ['可用库存（件）', 'available_qty', 'quantity'],
] satisfies readonly Column[];

function textCell(row: SalesPlanRow, [, key, format]: Column) {
  if (key === 'urgent') {
    const flag = salesNumber(row.urgent);
    return flag === 1 ? '是' : flag === 0 ? '否' : '—';
  }
  if (key === 'remaining_transfer_qty') {
    const planned = salesNumber(row.period_current_transfer);
    const transferred = salesNumber(row.transferred_qty);
    return salesDisplay(
      planned === 0
        ? 0
        : planned === null || transferred === null
          ? null
          : Math.max(0, planned - transferred),
    );
  }
  if (key === 'replenishment_note') {
    const short = salesNumber(row.current_order_shortage),
      suggested = salesNumber(row.recommended_qty),
      transfer = salesNumber(row.open_transfer_reported_qty);
    if (short === null || suggested === null) return '数据待核实';
    if (short <= 0 || suggested !== 0) return '—';
    return transfer !== null && transfer >= short
      ? '调拨中 ' + salesDisplay(transfer, ' 件') + '，数量覆盖当前缺货，请核对到货日'
      : '当前有缺货，净需求未建议增加补货，请核实计划与库存';
  }
  const value = row[key];
  if (format === 'ratio') {
    const stock = salesNumber(row.total_qty),
      qty = salesNumber(value);
    return (
      salesDisplay(qty) +
      ' / ' +
      (qty !== null && stock !== null && stock > 0 ? ((qty * 100) / stock).toFixed(1) + '%' : '—')
    );
  }
  if (format === 'quantity') return salesDisplay(value);
  return value == null || value === '' ? '-' : String(value);
}

function RowDetails({
  kind,
  row,
  scope,
}: {
  kind: 'current-lines' | 'age-batches';
  row: SalesPlanRow;
  scope: SalesPlanScope;
}) {
  const [page, setPage] = useState(1);
  const order = kind === 'current-lines';
  const result = useSalesPlanData(kind, scope, {
    page,
    orderNo: String((order ? row.order_no : row.material_code) ?? ''),
    ...(order ? { customerCode: String(row.customer_code ?? '') } : {}),
  });
  const columns: readonly Column[] = order ? lineColumns : batchColumns;
  const entries = result.kind === 'ready' ? result.value.rows : [];
  return (
    <div className="sales-plan-sublist">
      <strong>{order ? '订单明细' : '库存批次明细'}</strong>
      <table>
        <thead>
          <tr>
            {columns.map(([label]) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr key={index}>
              {columns.map((column) => (
                <td key={column[1]}>{textCell(entry, column)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p role="status">
        {result.kind === 'failed'
          ? result.message
          : result.kind === 'loading'
            ? '正在读取明细…'
            : !entries.length
              ? '暂无明细'
              : ''}
      </p>
      {result.kind === 'ready' && (result.value.total ?? 0) > 10 && (
        <PlanPagination
          ariaLabel="明细分页"
          totalCount={result.value.total ?? undefined}
          page={page}
          pageSize={10}
          loading={false}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}

export function SalesPlanLists({
  detail,
  onDetailChange,
  scope,
  currentOrders,
  categories,
}: {
  detail: DetailFilter;
  onDetailChange: (detail: DetailFilter) => void;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
  categories: string[];
}) {
  const [manualTab, setManualTab] = useState<ListTab>('current-orders');
  const defaultTab =
    detail === 'shortage'
      ? 'replenishment'
      : detail === 'overstock' || detail === 'aging'
        ? 'age'
        : detail
          ? 'current-orders'
          : manualTab;
  const id = useId();
  return (
    <section id="sales-plan-details" className="sales-plan-card">
      <nav className="sales-plan-detail-tabs" role="tablist" aria-label="业务明细">
        {tabs.map(([tab, label], index) => (
          <button
            key={tab}
            type="button"
            aria-selected={tab === defaultTab}
            role="tab"
            id={id + tab}
            aria-controls={id + 'panel'}
            tabIndex={tab === defaultTab ? 0 : -1}
            onClick={() => {
              setManualTab(tab);
              onDetailChange('');
            }}
            onKeyDown={(event) => {
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (!step && event.key !== 'Home' && event.key !== 'End') return;
              event.preventDefault();
              const next =
                tabs[
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? tabs.length - 1
                      : (index + step + tabs.length) % tabs.length
                ][0];
              document.getElementById(id + next)?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div role="tabpanel" id={id + 'panel'} aria-labelledby={id + defaultTab}>
        <SalesPlanTable
          key={JSON.stringify([scope, defaultTab, detail])}
          tab={defaultTab}
          detail={detail}
          scope={scope}
          currentOrders={currentOrders}
          categories={categories}
        />
      </div>
    </section>
  );
}

function SalesPlanTable({
  tab,
  detail,
  scope,
  currentOrders,
  categories,
}: {
  tab: ListTab;
  detail: DetailFilter;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
  categories: string[];
}) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [task, setTask] = useState<ReturnType<typeof parseApsDraft>>();
  const [expanded, setExpanded] = useState<string>();
  const [hidden, setHidden] = useState<string[]>([]);
  const section = detail === 'month-shortage' || detail === 'month-shortage-sku' ? detail : tab;
  const tabsColumns: Record<typeof section, readonly Column[]> = {
    replenishment: restockColumns,
    'current-orders': orderColumns,
    age: ageColumns,
    'month-shortage': rankedOrders,
    'month-shortage-sku': rankedSkus,
  };
  const columns = tabsColumns[section].filter(([, key]) => !hidden.includes(key));
  const columnId = (key: string) =>
    (
      ({
        material_name: 'name',
        material_code: 'sku',
        material_group: 'materialGroup',
        plan_source: 'source',
        calculation_status: 'calculationStatus',
      }) as Record<string, string>
    )[key] ?? key;
  const canExpand = section === 'current-orders' || section === 'age';
  const showAge = section === 'age';
  const orders = section === 'current-orders';
  const restock = section === 'replenishment';
  const [filter, setFilter] = useState<string>(detail.startsWith('month-') ? '' : detail);
  const [category, setCategory] = useState('');
  const [band, setBand] = useState(detail === 'aging' ? '90+' : '');
  const [risk, setRisk] = useState(detail === 'overstock' ? '滞库' : '');
  const [needed, setNeeded] = useState(false),
    [business, setBusiness] = useState(false);
  const useCurrentOrders =
    section === 'current-orders' && !filter && page === 1 && size === 10 && !search;
  const read = useSalesPlanData(
    section,
    scope,
    {
      page,
      pageSize: size,
      search,
      filter,
      ...(showAge
        ? {
            ageBand: band || undefined,
            ageRisk: risk || undefined,
            category: category || undefined,
          }
        : {}),
      ...(restock ? { neededOnly: needed || undefined, businessOnly: business || undefined } : {}),
    },
    Boolean(scope.warehouse && !useCurrentOrders),
  );
  const result = useCurrentOrders ? currentOrders : read;
  const data = result.kind === 'ready' ? result.value : undefined;
  const rows = data?.rows ?? [];
  const { selection, toggle, run, clear, progress, error, cancel } = useOrderSelection(
    scope,
    search,
    filter,
    data?.total,
  );
  const selectable = orders ? rows.filter((row) => row.customer_code && row.order_no) : [];
  const count = selectable.filter((row) => selection.has(orderKey(row))).length;
  const restart = () => {
    setPage(1);
    setExpanded(undefined);
    clear();
  };
  const changeAge = (nextBand: string, nextRisk: string) => {
    setBand(nextBand);
    setRisk(nextRisk);
    setFilter('');
    restart();
  };
  const option = (x: string): [string, string] => [x, x];

  return (
    <>
      {task && <ApsTaskDraft draft={task} onClose={() => setTask(undefined)} />}
      <form
        className="sales-plan-controls sales-plan-table-tools"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(draft.trim());
          restart();
        }}
      >
        {restock && (
          <div className="sp-restock-options" role="group" aria-label="补货筛选">
            <div className="sp-options">
              {[
                ['shortage', '紧急 SKU'],
                ['below', '低于建议'],
                ['', '全部'],
              ].map(([v, title]) => (
                <button
                  type="button"
                  key={title}
                  disabled={v === 'below'}
                  title={v === 'below' ? '分仓尚未提供已确认补货量，暂无法比较' : undefined}
                  aria-pressed={filter === v}
                  onClick={() => {
                    setFilter(v);
                    restart();
                  }}
                >
                  {title}
                </button>
              ))}
            </div>
            <label>
              <input
                type="checkbox"
                checked={needed}
                onChange={(e) => {
                  setNeeded(e.target.checked);
                  restart();
                }}
              />
              需补货
            </label>
            <label>
              <input
                type="checkbox"
                checked={business}
                onChange={(e) => {
                  setBusiness(e.target.checked);
                  restart();
                }}
              />
              有业务
            </label>
          </div>
        )}
        <SalesPlanSearch
          label={
            orders ? '客户订单号 / 下游客户 / SKU' : restock || showAge ? 'SKU / 产品名称' : '搜索'
          }
          value={draft}
          onChange={setDraft}
          onClear={() => {
            setDraft('');
            setSearch('');
            restart();
          }}
          placeholder={section === 'current-orders' ? '订单号、客户或 SKU' : '编码或名称'}
        />
        <button className="sales-plan-secondary">查询</button>
        {orders && (
          <SalesPlanSelect
            label="状态"
            value={filter}
            options={[
              ['', '全部'],
              ['current-shortage', '缺口'],
            ]}
            onChange={(v) => {
              setFilter(v);
              restart();
            }}
          />
        )}
        {showAge && (
          <>
            <SalesPlanSelect
              label="产品大类"
              value={category}
              options={[['', '全部'], ...categories.map(option)]}
              onChange={(v) => {
                setCategory(v);
                restart();
              }}
            />
            <SalesPlanSelect
              label="风险状态"
              value={risk}
              options={[
                ['', '全部'],
                ...['预警', '滞库', '正常', '货龄待核实', '无库存'].map(option),
              ]}
              onChange={(v) => changeAge(band, v)}
            />
          </>
        )}
        <button
          type="button"
          className="sales-plan-secondary"
          onClick={() => {
            setDraft('');
            setSearch('');
            restart();
            setCategory('');
            setRisk('');
            setBand('');
            setFilter('');
            setNeeded(false);
            setBusiness(false);
          }}
        >
          清空筛选
        </button>
        {!orders && (
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!rows.length}
            onClick={() =>
              downloadSalesPlanCsv('销售计划工作台-当前页.csv', [
                columns.map(([label]) => label),
                ...rows.map((row) => columns.map((column) => textCell(row, column))),
              ])
            }
          >
            导出当前页 CSV
          </button>
        )}
        {section === 'replenishment' && (
          <details className="sales-plan-columns">
            <summary>
              列设置（{columns.length} / {restockColumns.length}）
            </summary>
            {restockColumns.slice(2).map(([label, key]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={!hidden.includes(key)}
                  onChange={({ target }) =>
                    setHidden((values) =>
                      target.checked ? values.filter((value) => value !== key) : [...values, key],
                    )
                  }
                />{' '}
                {label}
              </label>
            ))}
          </details>
        )}
      </form>
      {showAge && (
        <fieldset className="sp-bulk">
          <legend>货龄筛选</legend>
          {[
            ['60-90', '60–89 天'],
            ['90+', '90 天及以上'],
          ].map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={band.split(',').includes(key)}
                onChange={(e) =>
                  changeAge(
                    ['60-90', '90+']
                      .filter((k) => (k === key ? e.target.checked : band.split(',').includes(k)))
                      .join(','),
                    risk,
                  )
                }
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {orders && (
        <div className="sp-bulk">
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!rows.length || !!progress}
            onClick={() => void run('select')}
          >
            全选筛选结果
          </button>
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!selection.size || !!progress}
            onClick={clear}
          >
            取消选择
          </button>
          <span role="status">已选 {selection.size} 个订单</span>
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!selection.size || !!progress}
            onClick={() => void run('selected')}
          >
            导出已选明细
          </button>
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!rows.length || !!progress}
            onClick={() => void run('all')}
          >
            导出全部明细
          </button>
          {progress && (
            <>
              <span role="status">{progress}</span>
              <button type="button" className="sales-plan-link" onClick={cancel}>
                取消读取
              </button>
            </>
          )}
          {error && <span role="alert">{error}</span>}
        </div>
      )}
      <div
        className={[
          'sales-plan-table',
          section === 'replenishment'
            ? 'sales-plan-replenishment-table'
            : showAge
              ? 'sales-plan-age-table'
              : section === 'current-orders'
                ? 'sales-plan-orders-table'
                : '',
          canExpand || restock ? 'sales-plan-has-row-actions' : '',
        ].join(' ')}
        role="region"
        aria-label={
          (tabs.find(([id]) => id === section)?.[1] ??
            (section === 'month-shortage' ? '本月缺货订单' : '本月缺货产品')) + '明细表'
        }
        aria-busy={result.kind === 'loading'}
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              {orders && (
                <th scope="col" className="sales-plan-select-cell">
                  <input
                    type="checkbox"
                    ref={(el) => {
                      if (el) el.indeterminate = count > 0 && count < selectable.length;
                    }}
                    checked={!!count && count === selectable.length}
                    disabled={!selectable.length || !!progress}
                    aria-label="全选本页订单"
                    onChange={(e) => toggle(selectable, e.target.checked)}
                  />
                </th>
              )}
              {columns.map(([label, key]) => (
                <th key={key} scope="col" data-column={columnId(key)}>
                  {label}
                </th>
              ))}
              {(canExpand || restock) && <th scope="col">操作</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const key =
                String(row.order_no ?? row.material_code ?? row.sku ?? row.code ?? index) +
                ':' +
                index;
              return (
                <Fragment key={key}>
                  <tr>
                    {orders && (
                      <td className="sales-plan-select-cell">
                        <input
                          type="checkbox"
                          checked={selection.has(orderKey(row))}
                          disabled={!row.order_no || !row.customer_code || !!progress}
                          aria-label={'选择订单 ' + row.order_no + ' ' + row.customer_name}
                          onChange={(e) => toggle([row], e.target.checked)}
                        />
                      </td>
                    )}
                    {columns.map((column) => (
                      <td
                        data-column={columnId(column[1])}
                        key={column[1]}
                        title={textCell(row, column)}
                      >
                        {((orders && column[1] === 'order_no') ||
                          (showAge && column[1] === 'material_code')) && (
                          <button
                            type="button"
                            className="sp-row-disclosure"
                            aria-label={expanded === key ? '收起' : '展开'}
                            disabled={
                              showAge
                                ? !data?.snapshotDate || !row.material_code
                                : !row.order_no || !row.customer_code
                            }
                            aria-expanded={expanded === key}
                            onClick={() => setExpanded(expanded === key ? undefined : key)}
                          >
                            <span aria-hidden="true">{expanded === key ? '▾' : '▸'}</span>
                          </button>
                        )}
                        {['risk_current', 'order_status'].includes(column[1]) &&
                        textCell(row, column) !== '-' ? (
                          <span className="sales-plan-status" data-risk={textCell(row, column)}>
                            {textCell(row, column)}
                          </span>
                        ) : (
                          <span>{textCell(row, column)}</span>
                        )}
                      </td>
                    ))}
                    {(canExpand || restock) && (
                      <td>
                        <button
                          type="button"
                          className="sales-plan-link sales-plan-row-action"
                          disabled={
                            !(orders ? row.order_no : showAge ? row.material_code : row.sku)
                          }
                          onClick={() => {
                            const subject = orders
                              ? [row.order_no, row.customer_name]
                              : [showAge ? row.material_code : row.sku, row.material_name];
                            setTask(
                              parseApsDraft({
                                scope: [row.warehouse_name || scope.warehouse, ...subject]
                                  .filter(Boolean)
                                  .join(' · ')
                                  .slice(0, 500),
                                period: scope.asOf,
                                cutoff: data?.snapshotDate ?? scope.asOf,
                                metrics: orders
                                  ? ['订单缺货量', '剩余需求量']
                                  : showAge
                                    ? ['货龄结构', '平均货龄', '90 天及以上库存量']
                                    : ['建议补货量', '当前缺货量', '目标库存'],
                              }),
                            );
                          }}
                        >
                          派发任务
                        </button>
                      </td>
                    )}
                  </tr>
                  {expanded === key && (
                    <tr>
                      <td colSpan={columns.length + (orders ? 2 : 1)}>
                        <RowDetails
                          kind={showAge ? 'age-batches' : 'current-lines'}
                          row={row}
                          scope={
                            showAge && data?.snapshotDate
                              ? { ...scope, asOf: data.snapshotDate }
                              : scope
                          }
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="sales-plan-note" role="status">
        {result.kind === 'loading'
          ? '正在读取明细…'
          : result.kind === 'failed'
            ? result.message
            : (data?.message ??
              (result.kind === 'idle' ? '请选择分仓' : rows.length ? '' : '暂无符合条件的数据'))}
      </p>
      {data && (
        <PlanPagination
          ariaLabel="销售计划明细分页"
          page={page}
          pageSize={size}
          totalCount={data.total ?? undefined}
          pageSizeOptions={[10, 20, 50]}
          maxPageSize={50}
          loading={false}
          onPageChange={(next) => {
            setExpanded(undefined);
            setPage(next);
          }}
          onPageSizeChange={(next) => {
            setExpanded(undefined);
            setSize(next);
            setPage(1);
          }}
        />
      )}
    </>
  );
}
