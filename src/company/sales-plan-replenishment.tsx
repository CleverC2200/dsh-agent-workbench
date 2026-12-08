import React, { useLayoutEffect, useRef, useState } from 'react';
import { PlanPagination } from '../shared/plan-pagination.tsx';
import { useSalesPlanPage } from './sales-plan-pagination.ts';
import { downloadSalesPlanCsv } from './sales-plan-csv.ts';
import { SalesPlanSearch } from './sales-plan-controls.tsx';
import { SalesPlanTaskAction } from './sales-plan-task.tsx';
import { SalesPlanMetricHelp, type MetricId } from './sales-plan-metric-help.tsx';

type Product = {
  sku: string;
  name: string;
  category: string;
  group: string;
  batches: readonly (readonly number[])[];
  daily: number;
  turnover: number;
};
type Preset = '全部' | '紧急 SKU' | '低于建议';

const columns = [
  ['sku', '产品编码'],
  ['name', '产品名称'],
  ['inventory', '现存量'],
  ['available', '可用量'],
  ['occupied', '占单量'],
  ['demand', '需求量'],
  ['transfer', '调拨量'],
  ['warehouse', '分仓'],
  ['shortage', '缺货量'],
  ['reviewTurnover', '回顾周转天数'],
  ['targetInventory', '目标库存'],
  ['remainingOutbound', '本月剩余出货计划'],
  ['daily', '30日日均'],
  ['monthEnd', '预计月末库存'],
  ['remainingTransfer', '本月剩余调拨计划'],
  ['suggested', '建议补货量（件）'],
  ['category', '产品大类'],
  ['materialGroup', '物料组'],
  ['forecastTurnover', '展望周转天数'],
  ['monthOutbound', '本月出货计划'],
  ['monthDailyPlan', '本月计划日均出货'],
  ['monthShipped', '本月已发货量'],
  ['monthTransfer', '本月调拨计划'],
  ['transferred', '已调拨'],
  ['monthTransferReceived', '本月调拨入库'],
  ['transferPreparing', '当前调拨备单'],
  ['transferInTransit', '当前调拨在途'],
  ['nextOutbound', '次月出货计划'],
  ['nextDailyPlan', '次月计划日均出货'],
  ['nextTransfer', '次月调拨计划'],
  ['forecastDaily', '展望30日日均出货'],
  ['cycle', '补货周期(天)'],
  ['coverage', '目标覆盖天数'],
  ['targetGap', '安全库存差异量'],
  ['urgent', '紧急SKU'],
  ['source', '取数来源'],
  ['calculationStatus', '计算状态'],
  ['previousMonthOutbound', '上月实际出库量'],
  ['currentDailyOutbound', '本月日均出库量'],
] as const;

type Column = (typeof columns)[number][0];
const columnHelp: Partial<Record<Column, MetricId>> = {
  inventory: '42',
  available: '43',
  occupied: '44',
  transfer: '72',
  reviewTurnover: '47',
  targetInventory: '99',
  remainingOutbound: '69',
  daily: '77',
  monthEnd: '67',
  remainingTransfer: '68',
  suggested: '66',
  forecastTurnover: '115',
  monthOutbound: '63',
  monthDailyPlan: '71',
  monthTransfer: '64',
  transferInTransit: '73',
};
type Cell = number | string | null;
type Plan = Partial<Record<Exclude<Column, 'urgent'>, Cell>> & {
  sku: string;
  name: string;
  inventory: number;
  remainingOutbound: number;
  daily: number;
  monthEnd: number | null;
  remainingTransfer: number | null;
  suggested: number;
  confirmed: number;
  urgent: boolean;
};
const demoPlans: Record<
  string,
  {
    remainingOutbound: number;
    monthEnd: number | null;
    remainingTransfer: number | null;
    suggested: number;
    confirmed: number;
    urgent: boolean;
  }
> = {
  '100231': {
    remainingOutbound: 1606,
    monthEnd: 128,
    remainingTransfer: 441,
    suggested: 518,
    confirmed: 320,
    urgent: true,
  },
  '100258': {
    remainingOutbound: 937,
    monthEnd: 90,
    remainingTransfer: 215,
    suggested: 302,
    confirmed: 140,
    urgent: false,
  },
  '200118': {
    remainingOutbound: 696,
    monthEnd: 106,
    remainingTransfer: 184,
    suggested: 225,
    confirmed: 100,
    urgent: true,
  },
  '200162': {
    remainingOutbound: 618,
    monthEnd: 122,
    remainingTransfer: 502,
    suggested: 200,
    confirmed: 200,
    urgent: false,
  },
  '300094': {
    remainingOutbound: 437,
    monthEnd: null,
    remainingTransfer: null,
    suggested: 141,
    confirmed: 0,
    urgent: false,
  },
  '300137': {
    remainingOutbound: 335,
    monthEnd: 151,
    remainingTransfer: 251,
    suggested: 108,
    confirmed: 108,
    urgent: false,
  },
};
const presets = ['紧急 SKU', '低于建议', '全部'] as const;
const quantity = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function display(value: Cell) {
  return typeof value === 'number' ? quantity.format(value) : (value ?? '—');
}
function planRows(products: readonly Product[], warehouse: string): Plan[] {
  return products.flatMap(({ sku, name, batches, daily, category, group, turnover }) => {
    const plan = demoPlans[sku];
    if (!plan) return [];
    return [
      {
        sku,
        name,
        inventory: batches.reduce((sum, batch) => sum + batch[1], 0),
        daily,
        category,
        materialGroup: group,
        reviewTurnover: turnover,
        warehouse,
        source: '演示数据',
        ...plan,
      },
    ];
  });
}
function cell(row: Plan, key: Column): Cell {
  return key === 'urgent' ? (row.urgent ? '是' : '否') : (row[key] ?? null);
}
function compare(a: Cell, b: Cell, direction: number) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return (
    direction *
    (typeof a === 'number' && typeof b === 'number'
      ? a - b
      : String(a).localeCompare(String(b), 'zh-CN'))
  );
}

export function SalesPlanReplenishment({
  products,
  warehouse,
  shortageRanking,
  queryRevision,
  clearDetail,
}: {
  products: readonly Product[];
  warehouse: string;
  shortageRanking?: ReadonlyMap<string, number>;
  queryRevision: number;
  clearDetail: () => void;
}) {
  const [preset, setPreset] = useState<Preset>('全部');
  const [needsOnly, setNeedsOnly] = useState(false);
  const [activeOnly, setActiveOnly] = useState(false);
  const [warehouseDraft, setWarehouseDraft] = useState('');
  const [productDraft, setProductDraft] = useState('');
  const [filter, setFilter] = useState({ warehouse: '', product: '' });
  const [sort, setSort] = useState<{ column: Column; direction: number }>({
    column: 'suggested',
    direction: -1,
  });
  const [hiddenColumns, setHiddenColumns] = useState<ReadonlySet<Column>>(() => new Set());
  const visibleColumns = columns.filter(([key]) => !hiddenColumns.has(key));
  const columnDialog = useRef<HTMLDialogElement>(null);
  const tableRegion = useRef<HTMLDivElement>(null);
  const skuHeading = useRef<HTMLTableCellElement>(null);
  const activeQuery = shortageRanking ? queryRevision : null;
  useLayoutEffect(() => {
    if (activeQuery === null) {
      setSort((previous) =>
        previous.column === 'shortage' ? { column: 'suggested', direction: -1 } : previous,
      );
      return;
    }
    setPreset('全部');
    setNeedsOnly(false);
    setActiveOnly(false);
    setWarehouseDraft('');
    setProductDraft('');
    setFilter({ warehouse: '', product: '' });
    setSort({ column: 'shortage', direction: -1 });
    tableRegion.current?.scrollTo({ left: 0 });
  }, [activeQuery]);
  const warehouseMatches = warehouse.includes(filter.warehouse.trim());
  const query = filter.product.trim().toLowerCase();
  const rows = planRows(products, warehouse)
    .filter(
      (row) =>
        warehouseMatches &&
        (!shortageRanking || shortageRanking.has(row.sku)) &&
        [row.sku, row.name].some((value) => value.toLowerCase().includes(query)) &&
        (preset !== '紧急 SKU' || row.urgent) &&
        (preset !== '低于建议' || row.confirmed < row.suggested) &&
        (!needsOnly || row.suggested > 0) &&
        (!activeOnly ||
          row.inventory > 0 ||
          row.remainingOutbound > 0 ||
          row.daily > 0 ||
          (row.remainingTransfer ?? 0) > 0),
    )
    .map((row) =>
      shortageRanking ? { ...row, shortage: shortageRanking.get(row.sku) ?? null } : row,
    )
    .sort((a, b) => compare(cell(a, sort.column), cell(b, sort.column), sort.direction));
  const { pageRows, pagination } = useSalesPlanPage(
    rows,
    JSON.stringify([
      activeQuery,
      warehouse,
      filter.warehouse.trim(),
      query,
      preset,
      needsOnly,
      activeOnly,
      sort,
    ]),
  );
  const hasRows = rows.length > 0;
  useLayoutEffect(() => {
    const heading = skuHeading.current;
    const region = tableRegion.current;
    if (!heading || !region) return;
    const syncWidth = () => {
      const { width } = heading.getBoundingClientRect();
      if (width > 0) region.style.setProperty('--sales-plan-sku-width', `${width}px`);
    };
    syncWidth();
    const observer = new ResizeObserver(syncWidth);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [hasRows]);

  const reset = () => {
    setPreset('全部');
    setNeedsOnly(false);
    setActiveOnly(false);
    setWarehouseDraft('');
    setProductDraft('');
    setFilter({ warehouse: '', product: '' });
    if (shortageRanking) clearDetail();
  };
  return (
    <>
      <div
        className="sales-plan-controls sales-plan-detail-toolbar"
        role="group"
        aria-label="补货范围"
      >
        {shortageRanking && <span className="sales-plan-demo">前 20 缺货 SKU · 本月</span>}
        {presets.map((value) => (
          <button
            className="sales-plan-secondary sales-plan-quick-filter"
            type="button"
            key={value}
            aria-pressed={preset === value}
            title={value === '低于建议' ? '已确认补货量低于建议补货量' : undefined}
            onClick={() => setPreset(value)}
          >
            {value}
          </button>
        ))}
        <label>
          <input
            type="checkbox"
            checked={needsOnly}
            onChange={(event) => setNeedsOnly(event.target.checked)}
          />
          需补货
        </label>
        <label>
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(event) => setActiveOnly(event.target.checked)}
          />
          有业务
        </label>
      </div>
      <form
        className="sales-plan-controls sales-plan-detail-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setFilter({ warehouse: warehouseDraft, product: productDraft });
        }}
      >
        <SalesPlanSearch
          label="分仓"
          placeholder="搜索分仓名称"
          value={warehouseDraft}
          onChange={setWarehouseDraft}
          onClear={() => {
            setWarehouseDraft('');
            setFilter((previous) => ({ ...previous, warehouse: '' }));
          }}
        />
        <SalesPlanSearch
          label="SKU / 产品名称"
          placeholder="搜索 SKU 或产品"
          value={productDraft}
          onChange={setProductDraft}
          onClear={() => {
            setProductDraft('');
            setFilter((previous) => ({ ...previous, product: '' }));
          }}
        />
        <button className="sales-plan-secondary" type="submit">
          查询
        </button>
        <button className="sales-plan-secondary" type="button" onClick={reset}>
          清空筛选
        </button>
        <button
          className="sales-plan-secondary"
          type="button"
          disabled={!rows.length}
          onClick={() =>
            downloadSalesPlanCsv('产品补货计划-演示.csv', [
              columns.map(([, label]) => label),
              ...rows.map((row) => columns.map(([key]) => cell(row, key) ?? '')),
            ])
          }
        >
          导出 CSV
        </button>
        <button
          className="sales-plan-secondary"
          type="button"
          onClick={() => columnDialog.current?.showModal()}
        >
          列设置（{visibleColumns.length} / {columns.length}）
        </button>
      </form>
      {rows.length ? (
        <div
          ref={tableRegion}
          className="sales-plan-table sales-plan-replenishment-table"
          role="region"
          aria-label="产品补货计划列表"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {visibleColumns.map(([key, label]) => (
                  <th
                    ref={key === 'sku' ? skuHeading : undefined}
                    scope="col"
                    key={key}
                    data-column={key}
                    aria-sort={
                      key === sort.column
                        ? sort.direction === 1
                          ? 'ascending'
                          : 'descending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      className="sales-plan-sort-button"
                      onClick={() =>
                        setSort((previous) => ({
                          column: key,
                          direction:
                            previous.column === key
                              ? -previous.direction
                              : key === 'sku' || key === 'name'
                                ? 1
                                : -1,
                        }))
                      }
                    >
                      {label}{' '}
                      <span aria-hidden="true">
                        {key === sort.column ? (sort.direction === 1 ? '↑' : '↓') : '↕'}
                      </span>
                    </button>
                    {columnHelp[key] && (
                      <SalesPlanMetricHelp title={label} ids={[columnHelp[key]]} />
                    )}
                  </th>
                ))}
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row) => (
                <tr key={row.sku}>
                  <th scope="row" data-column="sku">
                    {row.sku}
                  </th>
                  {visibleColumns.slice(1).map(([key]) => (
                    <td key={key} data-column={key} title={key === 'name' ? row.name : undefined}>
                      {key === 'suggested' ? (
                        <strong>{display(cell(row, key))}</strong>
                      ) : (
                        display(cell(row, key))
                      )}
                    </td>
                  ))}
                  <td>
                    <SalesPlanTaskAction
                      source={{
                        id: 'replenishment:' + row.sku,
                        facts: [
                          ['分仓', warehouse],
                          ['产品', `${row.sku} · ${row.name}`],
                          ['现库存', `${display(row.inventory)} 件`],
                          ['建议补货量', `${display(row.suggested)} 件`],
                        ],
                        content: `核对 ${row.name} 的补货计划，建议补货 ${display(row.suggested)} 件。`,
                      }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sales-plan-detail-empty">当前筛选无匹配产品。</p>
      )}
      <PlanPagination {...pagination} ariaLabel="产品补货计划分页" />
      <dialog ref={columnDialog} className="sales-plan-task-dialog" aria-label="补货计划列设置">
        <h3>列设置</h3>
        <p>选择表格中显示的字段。</p>
        <div className="sales-plan-column-options">
          {columns.map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={!hiddenColumns.has(key)}
                disabled={key === 'sku'}
                onChange={(event) => {
                  const visible = event.target.checked;
                  setHiddenColumns((previous) => {
                    const next = new Set(previous);
                    if (visible) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                  if (!visible && sort.column === key) setSort({ column: 'sku', direction: 1 });
                }}
              />
              {label}
            </label>
          ))}
        </div>
        <div className="sales-plan-task-actions">
          <button
            className="sales-plan-secondary"
            type="button"
            onClick={() => setHiddenColumns(new Set())}
          >
            显示全部
          </button>
          <button
            className="sales-plan-primary"
            type="button"
            onClick={() => columnDialog.current?.close()}
          >
            完成
          </button>
        </div>
      </dialog>
    </>
  );
}
