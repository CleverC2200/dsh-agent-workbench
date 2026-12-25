import React, { Fragment, useId, useState, useEffect, useRef } from 'react';
import { ApsTaskDraft, parseApsDraft } from '../client/task-inbox.tsx';
import { PlanPagination } from '../shared/plan-pagination.tsx';
import { useOrderSelection, orderKey } from './sales-plan-order-selection.ts';
import { SalesPlanSearch, SalesPlanSelect } from './sales-plan-controls.tsx';
import { downloadSalesPlanCsv } from './sales-plan-csv.ts';
import {
  readSalesPages,
  salesDisplay,
  salesNumber,
  useSalesPlanData,
  type SalesPlanReadState,
  type SalesPlanRow,
  type SalesPlanScope,
} from './sales-plan-data.ts';

import { SalesPlanMetricHelp, type MetricId } from './sales-plan-metric-help.tsx';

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
  ['现存量', 'inventory_qty', 'quantity'],
  ['可用量', 'available_qty', 'quantity'],
  ['占单量', 'occupied_qty', 'quantity'],
  ['需求量', 'current_order_demand', 'quantity'],
  ['调拨量', 'open_transfer_reported_qty', 'quantity'],
  ['分仓', 'warehouse_name'],
  ['缺货量', 'current_order_shortage', 'quantity'],
  ['回顾周转天数', 'historical_turnover_days', 'quantity'],
  ['目标库存', 'target_inventory_qty', 'quantity'],
  ['本月剩余出货计划', 'period_remaining_out', 'quantity'],
  ['30日日均', 'rolling_ship_daily', 'quantity'],
  ['预计月末库存', 'expected_month_end_qty', 'quantity'],
  ['本月剩余调拨计划', 'remaining_transfer_qty', 'quantity'],
  ['建议补货量（件）', 'recommended_qty', 'quantity'],
  ['产品大类', 'category'],
  ['物料组', 'material_group'],
  ['展望周转天数', 'forecast_turnover_days', 'quantity'],
  ['本月出货计划', 'period_current_out', 'quantity'],
  ['本月计划日均出货', 'period_current_daily', 'quantity'],
  ['本月已发货量', 'month_ship_positive', 'quantity'],
  ['本月调拨计划', 'period_current_transfer', 'quantity'],
  ['已调拨', 'transferred_qty', 'quantity'],
  ['本月调拨入库', 'transfer_received_qty', 'quantity'],
  ['当前调拨备单', 'preparing', 'quantity'],
  ['当前调拨在途', 'in_transit', 'quantity'],
  ['次月出货计划', 'period_next_out', 'quantity'],
  ['次月计划日均出货', 'period_next_daily', 'quantity'],
  ['次月调拨计划', 'period_next_transfer', 'quantity'],
  ['展望30日日均出货', 'daily_plan', 'quantity'],
  ['补货周期(天)', 'cycle_days', 'quantity'],
  ['目标覆盖天数', 'safety_days', 'quantity'],
  ['安全库存差异量', 'target_gap_qty', 'quantity'],
  ['紧急SKU', 'urgent'],
  ['取数来源', 'plan_source'],
  ['计算状态', 'calculation_status'],
  ['上月实际出库量', 'last_month_actual_qty', 'quantity'],
  ['本月日均出库量', 'current_day_avg_qty', 'quantity'],
] satisfies readonly Column[];

const orderColumns = [
  ['订单号', 'order_no'],
  ['分仓', 'warehouse_name'],
  ['下游客户', 'customer_name'],
  ['订单日期', 'created_at'],
  ['SKU个数', 'sku_count', 'quantity'],
  ['需求量（件）', 'demand', 'quantity'],
  ['分仓已占用（件）', 'allocated', 'quantity'],
  ['剩余需求量（件）', 'remaining', 'quantity'],
  ['缺货量（件）', 'shortage', 'quantity'],
  ['状态', 'order_status'],
] satisfies readonly Column[];

const ageColumns = [
  ['风险状态', 'warning'],
  ['产品标签', 'product_tag'],
  ['产品编码', 'material_code'],
  ['产品名称', 'material_name'],
  ['分仓', 'warehouse_name'],
  ['产品大类', 'product_categ_name'],
  ['物料组', 'material_group_name'],
  ['库存量（件）', 'batch_stock', 'quantity'],
  ['平均货龄（天）', 'average_age', 'quantity'],
  ['最大货龄（天）', 'max_age', 'quantity'],
  ['0–29 天库存量／占比', 'age0_30', 'ratio'],
  ['30–59 天库存量／占比', 'age31_60', 'ratio'],
  ['60–89 天库存量／占比', 'age60_89', 'ratio'],
  ['90 天及以上库存量／占比', 'age90_plus', 'ratio'],
  ['近30日日均出库量', 'daily_movement', 'quantity'],
  ['回顾周转天数', 'historical_turnover', 'quantity'],
  ['处理建议', 'age_advice'],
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

const helpByField: Record<string, MetricId> = {
  inventory_qty: '42',
  available_qty: '43',
  occupied_qty: '44',
  open_transfer_reported_qty: '72',
  historical_turnover_days: '47',
  target_inventory_qty: '99',
  period_remaining_out: '69',
  rolling_ship_daily: '77',
  expected_month_end_qty: '67',
  remaining_transfer_qty: '68',
  recommended_qty: '66',
  forecast_turnover_days: '115',
  period_current_out: '63',
  period_current_daily: '71',
  period_current_transfer: '64',
  in_transit: '73',
  batch_stock: '42',
  average_age: '50',
  historical_turnover: '47',
};

const collator = new Intl.Collator('zh-CN', { numeric: true });
type Sort = { key: string; direction: 'ascending' | 'descending' };
const initialSort: Sort = { key: 'recommended_qty', direction: 'descending' };

function batchStock(row: SalesPlanRow) {
  const known = salesNumber(row.age_weight_qty);
  const unknown = salesNumber(row.unknown_age_qty);
  return known !== null && unknown !== null && known >= 0 && unknown >= 0 ? known + unknown : null;
}

function fieldValue(row: SalesPlanRow, key: string) {
  if (key === 'batch_stock') return batchStock(row);
  if (key === 'product_tag') {
    if (!Object.hasOwn(row, key)) return '未返回标签';
    return String(row.product_tag ?? '').trim() || '暂无标签';
  }
  if (key === 'age_advice') {
    switch (row.warning) {
      case '滞库':
      case '严重':
        return '核对滞库批次并安排消化';
      case '预警':
        return '优先消化高货龄批次';
      case '健康':
      case '正常':
        return '按先进先出执行';
      case '货龄待核实':
        return '核对批次生产日期';
      default:
        return null;
    }
  }
  if (key === 'urgent') {
    const shortage = salesNumber(row.current_order_shortage);
    return shortage === null || shortage < 0 ? null : Number(shortage > 0);
  }
  if (key !== 'remaining_transfer_qty') return row[key];
  const planned = salesNumber(row.period_current_transfer);
  const transferred = salesNumber(row.transferred_qty);
  return planned === 0
    ? 0
    : planned === null || transferred === null
      ? null
      : Math.max(0, planned - transferred);
}

function sortedRows(rows: SalesPlanRow[], [, key, format]: Column, direction: Sort['direction']) {
  const value = (row: SalesPlanRow) => {
    const v = fieldValue(row, key);
    return format === 'quantity' ? salesNumber(v) : String(v ?? '').trim() || null;
  };
  return [...rows].sort((a, b) => {
    const av = value(a),
      bv = value(b);
    if (av === null || bv === null) return Number(av === null) - Number(bv === null);
    const cmp =
      typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : collator.compare(String(av), String(bv));
    return (
      (direction === 'descending' ? -cmp : cmp) || collator.compare(String(a.sku), String(b.sku))
    );
  });
}

function rowNote(row: SalesPlanRow, key: string) {
  if (key === 'period_current_transfer' && salesNumber(row.period_current_transfer) === null) {
    if (row.period_plan_status === '同月计划冲突') return '同月计划冲突';
    if (row.period_current_source && row.period_current_source !== '计划未就绪')
      return '调拨计划量缺失';
    return '未查到有效调拨计划';
  }
  if (key !== 'recommended_qty' || salesNumber(row.recommended_qty) !== 0) return;
  const short = salesNumber(row.current_order_shortage),
    transfer = salesNumber(row.open_transfer_reported_qty);
  if (short === null || short <= 0) return;
  return transfer !== null && transfer >= short
    ? '缺货 ' +
        salesDisplay(short, ' 件') +
        '，调拨中 ' +
        salesDisplay(transfer, ' 件') +
        ' 已覆盖，请核对到货日'
    : '缺货未确认覆盖，请核实调拨与库存';
}

function textCell(row: SalesPlanRow, [, key, format]: Column) {
  if (key === 'urgent') {
    const flag = fieldValue(row, key);
    return flag === 1 ? '是' : flag === 0 ? '否' : '—';
  }
  const value = fieldValue(row, key);
  if (format === 'ratio') {
    const stock = batchStock(row),
      qty = salesNumber(value);
    return (
      salesDisplay(qty) +
      ' / ' +
      (qty !== null && qty >= 0 && stock !== null && stock > 0 && qty <= stock
        ? ((qty * 100) / stock).toFixed(1) + '%'
        : '—')
    );
  }
  if (format === 'quantity') return salesNumber(value) === null ? '—' : salesDisplay(value);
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
      <table aria-label={order ? '订单明细' : '库存批次明细'}>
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
  warehouseName,
}: {
  detail: DetailFilter;
  onDetailChange: (detail: DetailFilter) => void;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
  categories: string[];
  warehouseName: string;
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
    <section id="sales-plan-details" className="sales-plan-card sales-plan-detail-panel">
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
          warehouseName={warehouseName}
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
  warehouseName,
}: {
  tab: ListTab;
  detail: DetailFilter;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
  categories: string[];
  warehouseName: string;
}) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [task, setTask] = useState<ReturnType<typeof parseApsDraft>>();
  const [expanded, setExpanded] = useState<string>();
  const columnDialog = useRef<HTMLDialogElement>(null);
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
        warehouse_name: 'warehouse',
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
  const [warehouseDraft, setWarehouseDraft] = useState('');
  const [warehouseQuery, setWarehouseQuery] = useState('');
  const [sort, setSort] = useState(initialSort);
  const [sorted, setSorted] = useState<{ rows: SalesPlanRow[]; snapshot?: string | null }>();
  const all = sorted?.rows;
  const [reading, setReading] = useState(false);
  const [issue, setIssue] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const restockFilters = {
    neededOnly: needed || undefined,
    businessOnly: business || undefined,
  };
  const unmatched =
    restock &&
    !!warehouseQuery &&
    !warehouseName.includes(warehouseQuery) &&
    !scope.warehouse?.includes(warehouseQuery);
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
      ...(restock ? restockFilters : {}),
    },
    Boolean(scope.warehouse && !useCurrentOrders && !all && !unmatched),
  );
  const result: SalesPlanReadState = sorted
    ? {
        kind: 'ready',
        value: {
          rows: sorted.rows.slice((page - 1) * size, page * size),
          snapshotDate: sorted.snapshot,
          total: sorted.rows.length,
        },
      }
    : useCurrentOrders
      ? currentOrders
      : read;
  const data = result.kind === 'ready' ? result.value : undefined;
  const rows = data?.rows ?? [];
  const stopRead = () => {
    request.current?.abort();
    request.current = null;
    setReading(false);
    setIssue('');
  };
  async function readRestock(column?: Column) {
    if (request.current || !data) return;
    const controller = new AbortController();
    request.current = controller;
    setReading(true);
    setIssue('');
    try {
      const complete =
        all ??
        (data.total === data.rows.length
          ? data.rows
          : await readSalesPages(
              scope,
              'replenishment',
              { search, filter, ...restockFilters },
              controller.signal,
              data?.total ?? undefined,
              data?.snapshotDate,
            ));
      controller.signal.throwIfAborted();
      if (!column) {
        downloadSalesPlanCsv('销售计划工作台-补货计划.csv', [
          columns.map(([name]) => name),
          ...complete.map((row) => columns.map((col) => textCell(row, col))),
        ]);
        return;
      }
      const direction =
        sort.key === column[1] && sort.direction === 'descending' ? 'ascending' : 'descending';
      setSorted({
        rows: sortedRows(complete, column, direction),
        snapshot: data?.snapshotDate,
      });
      setSort({ key: column[1], direction });
      setPage(1);
    } catch (e) {
      if (!controller.signal.aborted) setIssue(e instanceof Error ? e.message : '读取补货数据失败');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setReading(false);
      }
    }
  }
  const { selection, toggle, run, clear, progress, error, cancel } = useOrderSelection(
    scope,
    search,
    filter,
    data?.total,
  );
  const selectable = orders ? rows.filter((row) => row.customer_code && row.order_no) : [];
  const count = selectable.filter((row) => selection.has(orderKey(row))).length;
  const restart = () => {
    stopRead();
    setSorted(undefined);
    setSort(initialSort);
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
      {restock && (
        <div
          className="sales-plan-controls sales-plan-detail-toolbar"
          role="group"
          aria-label="补货筛选"
        >
          {[
            ['shortage', '紧急 SKU'],
            ['below', '低于建议'],
            ['', '全部'],
          ].map(([v, title]) => (
            <button
              type="button"
              key={title}
              className="sales-plan-secondary sales-plan-quick-filter"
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
      <form
        className="sales-plan-controls sales-plan-detail-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setWarehouseQuery(warehouseDraft.trim());
          setSearch(draft.trim());
          restart();
        }}
      >
        {restock && (
          <SalesPlanSearch
            label="分仓"
            value={warehouseDraft}
            onChange={setWarehouseDraft}
            onClear={() => {
              setWarehouseDraft('');
              setWarehouseQuery('');
              restart();
            }}
            placeholder="搜索分仓名称"
          />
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
          placeholder={section === 'current-orders' ? '订单号、客户或 SKU' : '搜索 SKU 或产品'}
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
            setWarehouseQuery('');
            setWarehouseDraft('');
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
        {restock && (
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!rows.length || reading}
            onClick={() => void readRestock()}
          >
            导出 CSV
          </button>
        )}
        {!orders && !restock && (
          <button
            type="button"
            className="sales-plan-secondary"
            disabled={!rows.length}
            onClick={() =>
              downloadSalesPlanCsv('销售计划工作台-当前页.csv', [
                columns.map(([name]) => name),
                ...rows.map((row) => columns.map((col) => textCell(row, col))),
              ])
            }
          >
            导出当前页 CSV
          </button>
        )}
        {section === 'replenishment' && (
          <>
            <button
              className="sales-plan-secondary"
              type="button"
              aria-haspopup="dialog"
              onClick={() => columnDialog.current?.showModal()}
            >
              列设置（{columns.length} / {restockColumns.length}）
            </button>
            <dialog
              className="sales-plan-task-dialog"
              aria-label="补货计划列设置"
              ref={columnDialog}
            >
              <h3>列设置</h3>
              <p>选择表格中显示的字段。</p>
              <div className="sales-plan-column-options">
                {restockColumns.map(([label, key]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      disabled={key === 'sku'}
                      checked={!hidden.includes(key)}
                      onChange={({ target }) =>
                        setHidden((values) =>
                          target.checked
                            ? values.filter((value) => value !== key)
                            : [...values, key],
                        )
                      }
                    />{' '}
                    {label}
                  </label>
                ))}
              </div>
              <div className="sales-plan-task-actions">
                <button
                  type="button"
                  className="sales-plan-secondary"
                  onClick={() => setHidden([])}
                >
                  显示全部
                </button>
                <button
                  type="button"
                  className="sales-plan-primary"
                  onClick={() => columnDialog.current?.close()}
                >
                  完成
                </button>
              </div>
            </dialog>
          </>
        )}
      </form>
      {reading && (
        <div className="sales-plan-controls sales-plan-detail-toolbar">
          <span role="status">正在读取筛选范围内的补货计划…</span>
          <button type="button" className="sales-plan-link" onClick={stopRead}>
            取消读取
          </button>
        </div>
      )}
      {issue && <p role="alert">{issue}</p>}
      {showAge && (
        <div
          className="sales-plan-controls sales-plan-detail-toolbar"
          role="group"
          aria-label="货龄筛选"
        >
          <strong>货龄筛选</strong>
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
        </div>
      )}
      {orders && (
        <div className="sales-plan-controls sales-plan-detail-toolbar">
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
        aria-busy={reading || result.kind === 'loading'}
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
              {columns.map((column) => {
                const [label, key] = column;
                const active = restock && sort.key === key;
                const id = (restock || showAge) && helpByField[key];
                return (
                  <th
                    key={key}
                    scope="col"
                    data-column={columnId(key)}
                    aria-sort={active ? sort.direction : undefined}
                  >
                    {restock ? (
                      <button
                        className="sales-plan-sort-button"
                        type="button"
                        disabled={reading || !rows.length}
                        onClick={() => void readRestock(column)}
                      >
                        {label}{' '}
                        <span aria-hidden="true">
                          {active ? (sort.direction === 'ascending' ? '↑' : '↓') : '↕'}
                        </span>
                      </button>
                    ) : (
                      label
                    )}
                    {id && <SalesPlanMetricHelp title={label} ids={[id]} />}
                    {showAge && key === 'daily_movement' && (
                      <SalesPlanMetricHelp
                        title={label}
                        ids={[]}
                        explanation="按分仓和产品统计近 30 日的日均出库量，单位为件。"
                      />
                    )}
                  </th>
                );
              })}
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
                    {columns.map((column) => {
                      const note = restock && rowNote(row, column[1]);
                      return (
                        <td
                          data-column={columnId(column[1])}
                          key={column[1]}
                          title={
                            restock &&
                            [
                              'transfer_received_qty',
                              'transferred_qty',
                              'remaining_transfer_qty',
                            ].includes(column[1]) &&
                            fieldValue(row, column[1]) == null
                              ? '当前数据源未返回该产品的调拨实绩'
                              : textCell(row, column)
                          }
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
                          {['warning', 'order_status'].includes(column[1]) &&
                          textCell(row, column) !== '-' ? (
                            <span className="sales-plan-status" data-risk={textCell(row, column)}>
                              {textCell(row, column)}
                            </span>
                          ) : (
                            <span>
                              {textCell(row, column)}
                              {note && <small className="sp-cell-note">{note}</small>}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    {(canExpand || restock) && (
                      <td>
                        <button
                          type="button"
                          className="sales-plan-secondary sales-plan-row-action"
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
              (unmatched
                ? '当前所选分仓与搜索条件不符'
                : result.kind === 'idle'
                  ? '请选择分仓'
                  : rows.length
                    ? showAge
                      ? '货龄表的库存量和分段占比按同日批次库存计算，含货龄未确认的库存。'
                      : ''
                    : '暂无符合条件的数据'))}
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
