import React, { Fragment, useId, useState } from 'react';
import { PlanPagination } from '../shared/plan-pagination.tsx';
import { SalesPlanSearch } from './sales-plan-controls.tsx';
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
  ['库存量（件）', 'inventory_qty', 'quantity'],
  ['可用量（件）', 'available_qty', 'quantity'],
  ['占单量（件）', 'occupied_qty', 'quantity'],
  ['需求（件）', 'current_order_demand', 'quantity'],
  ['调拨在途量（件）', 'open_transfer_reported_qty', 'quantity'],
  ['缺货量（件）', 'current_order_shortage', 'quantity'],
  ['回顾周转（天）', 'historical_turnover_days', 'quantity'],
  ['目标库存（件）', 'target_inventory_qty', 'quantity'],
  ['本月剩余出货计划（件）', 'period_remaining_out', 'quantity'],
  ['近30日日均出货（件）', 'rolling_ship_daily', 'quantity'],
  ['预计月末库存（件）', 'expected_month_end_qty', 'quantity'],
  ['建议补货量（件）', 'recommended_qty', 'quantity'],
  ['补货说明', 'replenishment_note'],
  ['产品大类', 'category'],
  ['物料组', 'material_group'],
  ['展望周转（天）', 'forecast_turnover_days', 'quantity'],
  ['本月出货计划（件）', 'period_current_out', 'quantity'],
  ['本月调拨计划（件）', 'period_current_transfer', 'quantity'],
  ['次月出货计划（件）', 'period_next_out', 'quantity'],
  ['次月调拨计划（件）', 'period_next_transfer', 'quantity'],
  ['补货周期（天）', 'cycle_days', 'quantity'],
  ['计划来源', 'plan_source'],
  ['计算状态', 'calculation_status'],
] satisfies readonly Column[];

const orderColumns = [
  ['订单号', 'order_no'],
  ['下游客户', 'customer_name'],
  ['创建时间', 'created_at'],
  ['需求日期', 'requested_at'],
  ['SKU 个数', 'sku_count', 'quantity'],
  ['需求量（件）', 'demand', 'quantity'],
  ['分仓已占用（件）', 'allocated', 'quantity'],
  ['剩余需求量（件）', 'remaining', 'quantity'],
  ['缺货量（件）', 'shortage', 'quantity'],
  ['状态', 'order_status'],
] satisfies readonly Column[];

const ageColumns = [
  ['产品编码', 'material_code'],
  ['产品名称', 'material_name'],
  ['产品大类', 'product_categ_name'],
  ['产品标签', 'product_tag'],
  ['库存量（件）', 'total_qty', 'quantity'],
  ['平均货龄（天）', 'average_age', 'quantity'],
  ['最大货龄（天）', 'max_age', 'quantity'],
  ['90 天及以上（件）', 'age90_plus', 'quantity'],
  ['风险状态', 'risk_current'],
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
}: {
  detail: DetailFilter;
  onDetailChange: (detail: DetailFilter) => void;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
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
              if (!step) return;
              event.preventDefault();
              const next = tabs[(index + step + tabs.length) % tabs.length][0];
              setManualTab(next);
              onDetailChange('');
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
}: {
  tab: ListTab;
  detail: DetailFilter;
  scope: SalesPlanScope;
  currentOrders: SalesPlanReadState;
}) {
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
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
  const useCurrentOrders =
    section === 'current-orders' && !detail && page === 1 && size === 10 && !search;
  const read = useSalesPlanData(
    section,
    scope,
    {
      page,
      pageSize: size,
      search,
      filter: ['month-shortage', 'month-shortage-sku'].includes(detail) ? '' : detail,
    },
    Boolean(scope.warehouse && !useCurrentOrders),
  );
  const result = useCurrentOrders ? currentOrders : read;
  const data = result.kind === 'ready' ? result.value : undefined;
  const rows = data?.rows ?? [];
  return (
    <>
      <form
        className="sales-plan-controls sales-plan-table-tools"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(draft);
          setExpanded(undefined);
          setPage(1);
        }}
      >
        <SalesPlanSearch
          label="搜索"
          value={draft}
          onChange={setDraft}
          onClear={() => {
            setDraft('');
            setSearch('');
            setPage(1);
          }}
          placeholder={section === 'current-orders' ? '订单号或客户' : '编码或名称'}
        />
        <button className="sales-plan-secondary">查询</button>
        <button
          type="button"
          className="sales-plan-secondary"
          onClick={() => {
            setDraft('');
            setSearch('');
            setPage(1);
            setExpanded(undefined);
          }}
        >
          清空筛选
        </button>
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
        {section === 'replenishment' && (
          <details className="sales-plan-columns">
            <summary>列设置</summary>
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
          canExpand ? 'sales-plan-has-row-actions' : '',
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
              {columns.map(([label, key]) => (
                <th key={key} scope="col" data-column={columnId(key)}>
                  {label}
                </th>
              ))}
              {canExpand && <th scope="col">明细</th>}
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
                    {columns.map((column) => (
                      <td
                        data-column={columnId(column[1])}
                        key={column[1]}
                        title={textCell(row, column)}
                      >
                        {['risk_current', 'order_status'].includes(column[1]) &&
                        textCell(row, column) !== '-' ? (
                          <span className="sales-plan-status" data-risk={textCell(row, column)}>
                            {textCell(row, column)}
                          </span>
                        ) : (
                          textCell(row, column)
                        )}
                      </td>
                    ))}
                    {canExpand && (
                      <td>
                        <button
                          type="button"
                          className="sales-plan-link sales-plan-row-action"
                          disabled={
                            showAge
                              ? !data?.snapshotDate || !row.material_code
                              : !row.order_no || !row.customer_code
                          }
                          aria-expanded={expanded === key}
                          onClick={() => setExpanded(expanded === key ? undefined : key)}
                        >
                          {expanded === key ? '收起' : '展开'}
                        </button>
                      </td>
                    )}
                  </tr>
                  {expanded === key && (
                    <tr>
                      <td colSpan={columns.length + 1}>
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
