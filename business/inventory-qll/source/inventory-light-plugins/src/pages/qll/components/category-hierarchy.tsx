import { InventoryListHeading } from '../../../../../../../shared/inventory-list-heading';
import { TableLoadingRows } from '../../../../../../../shared/table-loading-rows';
import { LocalQueryForm } from '../../../../../../../shared/local-query-form';
import { PlanPagination } from '../../../../../../../shared/plan-pagination';
import { formatChainValue } from '../../../../../../../shared/full-chain-display';
import { formatFactValue } from '../../../../../../../shared/fact-display';
import React, { useEffect, useMemo, useState } from 'react';
import {
  categorySummary,
  categoryTreeReader,
  layerLabels,
  treeNumber,
  treeRatio,
  treeRisks,
  turnoverLevels,
  turnoverRanks,
  type ChainLayer,
  type TreeRow,
} from '../../../../../../../shared/qll-category-tree';
import { ownContextPart } from '../../../native/context';
import config from '../../../../../../sql.config.json';
import css from './category-hierarchy.module.css';
import { WarehouseSelect } from '../../../../../../../inventory-fc/source/inventory-light-plugins/src/pages/fc/components/warehouse-select';

type Page = {
  rows: TreeRow[];
  hasNext: boolean;
  totalCount?: number;
  snapshot?: string;
};
type Read = ReturnType<typeof categoryTreeReader>;
const show = (value: unknown) =>
  treeNumber(value)?.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) ?? '-';
type TurnoverRanks = ReturnType<typeof turnoverRanks>;
function RiskDistribution({ ranks, leaf }: { ranks: TurnoverRanks; leaf: boolean }) {
  if (!ranks?.size) return <span>待核实</span>;
  if (leaf && ranks.size === 1) {
    const rank = ranks.values().next().value!;
    return (
      <span className={css.level} data-rank={rank}>
        {turnoverLevels[rank]}
      </span>
    );
  }
  const counts = [0, 0, 0, 0, 0];
  for (const value of ranks.values()) counts[value]++;
  const groups = [3, 2, 1, 4].map((i) => ({
    i,
    name: turnoverLevels[i],
    count: counts[i],
    percent: (counts[i] * 100) / ranks.size,
  }));
  return (
    <div className={css.distribution} aria-label={`共 ${ranks.size} 个 SKU`} role="group">
      <div aria-hidden="true">
        {groups.map((g) => (
          <i key={g.i} data-rank={g.i} style={{ width: g.percent + '%' }} />
        ))}
      </div>
      {groups.map((g) => (
        <span key={g.i} data-rank={g.i} title={g.count + ' / ' + ranks.size + ' 个 SKU'}>
          {g.name} {Number(g.percent.toFixed(1))}%
        </span>
      ))}
    </div>
  );
}
function Quantity({
  value,
  unit = '件',
  hidden,
}: {
  value: unknown;
  unit?: '件' | '箱';
  hidden?: boolean;
}) {
  if (hidden) return <td />;
  const n = treeNumber(value);
  return (
    <td title={n === null ? undefined : formatFactValue(value, 'decimal') + unit}>
      {unit === '箱' ? (n === null ? '-' : show(n) + '箱') : formatChainValue(n, '件')}
    </td>
  );
}
function Values({
  leaf = false,
  row,
  ranks,
  layer,
  tableLayer,
  channel,
}: {
  leaf?: boolean;
  ranks?: TurnoverRanks;
  row: TreeRow;
  layer?: ChainLayer;
  tableLayer?: ChainLayer;
  channel: boolean;
}) {
  const date = row.source_date
    ? row.latest_date && row.latest_date !== row.source_date
      ? `${row.source_date}～${row.latest_date}`
      : row.source_date
    : '-';
  const currentDays = treeRatio(row.turnover_qty, row.daily);
  const targetDays = treeRatio(row.target_turnover_qty, row.target_daily);
  const ratio = treeRatio(currentDays, targetDays);
  return (
    <>
      <td>
        {layer === 'customer' ? (
          (treeRisks[Number(row.risk_rank)] ?? '-')
        ) : (
          <RiskDistribution
            leaf={leaf}
            ranks={ranks === undefined ? turnoverRanks([row]) : ranks}
          />
        )}
      </td>
      <td>{show(currentDays)}</td>
      <td>{show(targetDays)}</td>
      <td className={css.ratio}>{ratio === null ? '—' : show(ratio * 100) + '%'}</td>
      <Quantity value={layer === 'customer' ? 0 : row.inventory} />
      <Quantity
        hidden={Boolean(layer && layer !== 'base')}
        value={layer ? row.inventory : row.base_inventory}
      />
      <Quantity
        hidden={Boolean(layer && layer !== 'branch')}
        value={layer ? row.inventory : row.branch_inventory}
      />
      {channel && (
        <Quantity
          unit="箱"
          value={layer ? (layer === 'customer' ? row.inventory : null) : row.customer_inventory}
        />
      )}
      <Quantity hidden={layer === 'customer'} value={row.gap} />
      {tableLayer !== 'base' && (
        <Quantity
          hidden={Boolean(layer && layer !== 'branch')}
          value={layer ? row.gap : row.branch_gap}
        />
      )}
      <td>{show(treeRatio(row.age_sum, row.age_qty))}</td>
      {(!tableLayer || tableLayer === 'base') && (
        <Quantity
          hidden={Boolean(layer && layer !== 'base')}
          value={layer ? row.overaged : row.base_overaged}
        />
      )}
      {(!tableLayer || tableLayer === 'branch') && (
        <Quantity
          hidden={Boolean(layer && layer !== 'branch')}
          value={layer ? row.overaged : row.branch_overaged}
        />
      )}
      <td>{date}</td>
    </>
  );
}
function Table({
  channel,
  layer,
  organizationFirst = false,
  children,
}: {
  organizationFirst?: boolean;
  channel: boolean;
  layer?: ChainLayer;
  children: React.ReactNode;
}) {
  return (
    <div className={css.scroll} role="region" aria-label="库存结构表格，可横向滚动" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {[
              organizationFirst ? '组织 / 品类 / SKU' : '品类 / 层级 / 组织 / SKU',
              ...metricLabels(channel, layer),
            ].map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
function metricLabels(channel: boolean, layer?: ChainLayer) {
  return [
    '风险状态',
    '展望周转（天）',
    '目标周转（天）',
    '周转比',
    '公司实物库存（件）',
    '基地库存（件）',
    '分仓库存（件）',
    ...(channel ? ['渠道库存（箱）'] : []),
    '公司目标差额（件）',
    ...(layer === 'base' ? [] : ['分仓目标差额（件）']),
    '平均货龄（天）',
    ...(!layer || layer === 'base' ? ['基地大日期库存（>60天）'] : []),
    ...(!layer || layer === 'branch' ? ['分仓大日期库存（>90天）'] : []),
    '数据日期',
  ];
}
function columnCount(channel: boolean, layer?: ChainLayer) {
  return 1 + metricLabels(channel, layer).length;
}

function DetailControls({ columns, children }: { columns: number; children: React.ReactNode }) {
  return (
    <tr className={css.controlsRow}>
      <td colSpan={columns}>
        <div className={css.controls}>{children}</div>
      </td>
    </tr>
  );
}

function ExpandRow({
  label,
  row,
  layer,
  tableLayer,
  depth = 0,
  channel,
  children,
}: {
  depth?: number;
  label: string;
  row: TreeRow;
  layer?: ChainLayer;
  tableLayer?: ChainLayer;
  channel: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ranks = useMemo(
    () => (layer === 'customer' ? null : turnoverRanks(row.riskSources ?? [row])),
    [row, layer],
  );
  return (
    <>
      <tr data-depth={depth}>
        <td style={{ paddingInlineStart: 12 + depth * 16 }}>
          <button className={css.expand} aria-expanded={open} onClick={() => setOpen(!open)}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            {label}
          </button>
          {ranks?.size ? <small className={css.count}>{ranks.size} 个 SKU</small> : null}
        </td>
        <Values ranks={ranks} row={row} layer={layer} tableLayer={tableLayer} channel={channel} />
      </tr>
      {open && children}
    </>
  );
}
type TreeFilters = {
  category: string;
  layer: string;
  organizationSearch: string;
  search: string;
};
const emptyFilters: TreeFilters = {
  category: '',
  layer: '',
  organizationSearch: '',
  search: '',
};
const baseFilters = config.sourceViews.views.find((view) => view.id === 'organization')?.filters;
const baseOptions = (name: string): string[] =>
  (baseFilters?.find((field) => field.name === name) as { selectOptions?: string[] } | undefined)
    ?.selectOptions ?? [];

function TreeFilterForm({
  base,
  channel,
  categories,
  date,
  apply,
}: {
  base?: boolean;
  channel: boolean;
  categories: string[];
  date: string;
  apply: (value: TreeFilters) => void;
}) {
  const [draft, setDraft] = useState(emptyFilters);
  const read = useMemo(() => categoryTreeReader(config), []);
  const [request, loadOptions] = useState(0);
  const [organizations, setOrganizations] = useState<
    { id: string; name: string; layer: ChainLayer }[]
  >([]);
  const [directoryStatus, setDirectoryStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    setDirectoryStatus('loading');
    const layers = (Object.keys(layerLabels) as ChainLayer[]).filter(
      (layer) => channel || layer !== 'customer',
    );
    Promise.allSettled(
      layers.map(async (layer) => {
        const options: typeof organizations = [];
        let snapshot: string | undefined;
        for (let page = 1; ; page++) {
          const response = await read(
            layer,
            { date, snapshot, level: 'organization', page, pageSize: 100 },
            controller.signal,
          );
          snapshot = response.snapshot;
          options.push(
            ...response.rows.map((row) => ({
              id: row.node_key,
              name: row.node_name,
              layer,
            })),
          );
          if (!response.hasNext) return options;
        }
      }),
    )
      .then((groups) => {
        if (!controller.signal.aborted) {
          setOrganizations(
            groups.flatMap((group) => (group.status === 'fulfilled' ? group.value : [])),
          );
          setDirectoryStatus(
            groups.some((group) => group.status === 'rejected') ? 'error' : 'ready',
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDirectoryStatus('error');
      });
    return () => controller.abort();
  }, [request, read, date, channel]);
  function select(key: keyof TreeFilters, label: string, options: { id: string; name: string }[]) {
    return (
      <label>
        {label}
        <WarehouseSelect
          compact
          disabled={false}
          label={label}
          value={draft[key]}
          options={[{ id: '', name: '全部' }, ...options]}
          onChange={(value) =>
            setDraft({
              ...draft,
              ...(key === 'layer' ? { organizationSearch: '' } : {}),
              [key]: value,
            })
          }
        />
      </label>
    );
  }
  const entries = (items: string[]) => items.map((name) => ({ id: name, name }));
  return (
    <LocalQueryForm
      className={css.filters}
      onSubmit={(event) => {
        event.preventDefault();
        apply({
          ...draft,
          search: draft.search.trim(),
          organizationSearch: draft.organizationSearch.trim(),
        });
      }}
    >
      {select('category', '品类', entries(categories))}
      {
        <>
          <label>
            组织
            <WarehouseSelect
              compact
              label="组织"
              disabled={false}
              onOpen={() => {
                if (!request || directoryStatus === 'error') loadOptions((n) => n + 1);
              }}
              value={
                draft.organizationSearch
                  ? JSON.stringify([draft.layer, draft.organizationSearch])
                  : ''
              }
              options={[
                { id: '', name: '全部' },
                ...organizations

                  .map((o) => ({
                    id: JSON.stringify([o.layer, o.id]),
                    name: o.name === o.id ? o.name : o.name + '（' + o.id + '）',
                  })),
              ]}
              onChange={(value) => {
                const [layer, organizationSearch] = value ? JSON.parse(value) : ['', ''];
                setDraft({ ...draft, layer, organizationSearch });
              }}
            />
          </label>
          {directoryStatus === 'loading' && <span role="status">正在读取组织</span>}
          {directoryStatus === 'error' && (
            <span role="alert">部分组织读取失败，可重新打开下拉框重试。</span>
          )}
        </>
      }
      <label>
        SKU
        <input
          aria-label="检索 SKU"
          placeholder="搜索 SKU 编码或名称"
          value={draft.search}
          onChange={(e) => setDraft({ ...draft, search: e.target.value })}
        />
      </label>
      <button type="submit">查询</button>
      <button
        type="button"
        onClick={() => {
          setDraft(emptyFilters);
          apply(emptyFilters);
        }}
      >
        清空筛选
      </button>
      <span className={css.path}>
        {base ? '层级 › 组织 › 品类 › SKU' : '品类 › 层级 › 组织 › SKU'}
      </span>
    </LocalQueryForm>
  );
}
export function BaseHierarchy({ date, channel }: { date: string; channel: boolean }) {
  const read = useMemo(() => categoryTreeReader(config), []);
  const [filters, setFilters] = useState(emptyFilters);
  return (
    <div className={css.root} aria-label="基地组织结构">
      <TreeFilterForm
        date={date}
        base
        channel={channel}
        categories={baseOptions('category')}
        apply={setFilters}
      />
      <Table channel={channel} organizationFirst>
        {(['base', 'branch', ...(channel ? ['customer'] : [])] as ChainLayer[])
          .filter((layer) => !filters.layer || layer === filters.layer)
          .map((layer) => (
            <React.Fragment key={layer}>
              <tr>
                <th colSpan={columnCount(channel)} scope="rowgroup">
                  {layerLabels[layer]}
                </th>
              </tr>
              <Children
                key={JSON.stringify(filters)}
                depth={0}
                read={read}
                date={date}
                layer={layer}
                level="organization"
                organizationFirst
                category={filters.category || undefined}
                organization={filters.organizationSearch || undefined}
                channel={channel}
                filters={filters}
              />
            </React.Fragment>
          ))}
      </Table>
    </div>
  );
}
function Children({
  depth,
  tableLayer,
  read,
  date,
  snapshot,
  layer,
  category,
  organization,
  channel,
  level = organization !== undefined ? 'sku' : 'organization',
  organizationFirst = false,
  filters = emptyFilters,
}: {
  depth: number;
  tableLayer?: ChainLayer;
  read: Read;
  date: string;
  snapshot?: string;
  layer: ChainLayer;
  category?: string;
  level?: 'category' | 'organization' | 'sku';
  organizationFirst?: boolean;
  filters?: TreeFilters;
  organization?: string;
  channel: boolean;
}) {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(''),
    [draft, setDraft] = useState(''),
    [risk, setRisk] = useState(''),
    [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Page | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(true);
  const leaf = level === 'sku';
  const [pageSize, setPageSize] = useState(10);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    void read(
      layer,
      {
        date,
        snapshot,
        level,
        pageSize,

        category,
        organization: organization ?? (filters.organizationSearch || undefined),
        page,
        search: search || filters.search,
        risk,
      },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setResult(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [
    read,
    date,
    snapshot,
    layer,
    category,
    organization,
    page,
    pageSize,
    level,
    filters,
    search,
    risk,
    retry,
  ]);
  useEffect(
    () =>
      result && !busy && !error
        ? ownContextPart('detail', {
            kind: 'category-tree',
            layer,
            category,
            organization,
            page,
            search,
            risk,
            ...result,
            coverage: '当前展开范围分页，不能替代全量汇总',
          })
        : undefined,
    [result, layer, category, organization, page, search, risk, busy, error],
  );
  const columns = columnCount(channel, tableLayer);
  const detailTitle = leaf ? 'SKU 明细' : level === 'organization' ? '组织明细' : '品类明细';
  const path = (
    organizationFirst
      ? [layerLabels[layer], organization, category]
      : [category, layerLabels[layer], organization]
  )
    .filter(Boolean)
    .join(' › ');
  return (
    <>
      {depth > 0 && (
        <DetailControls columns={columns}>
          {depth > 0 && (
            <InventoryListHeading title={detailTitle} count={result?.totalCount} path={path} />
          )}
          {leaf && !filters.search && (
            <LocalQueryForm
              className={css.filters}
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(draft);
                setPage(1);
              }}
            >
              <label>
                状态
                <WarehouseSelect
                  compact
                  disabled={false}
                  label="状态快捷筛选"
                  value={risk}
                  options={(layer === 'customer' ? treeRisks : turnoverLevels).map((label, i) => ({
                    name: label,
                    id: i ? String(i) : '',
                  }))}
                  onChange={(value: string) => {
                    setRisk(value);
                    setPage(1);
                  }}
                />
              </label>
              <label>
                SKU
                <input
                  aria-label="SKU 编码或名称"
                  placeholder="编码或名称"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
              </label>
              <button>查询</button>
              <button
                type="button"
                onClick={() => {
                  setDraft('');
                  setSearch('');
                  setRisk('');
                  setPage(1);
                }}
              >
                重置
              </button>
            </LocalQueryForm>
          )}
        </DetailControls>
      )}
      {error && (
        <DetailControls columns={columns}>
          <p role="alert">
            {error} <button onClick={() => setRetry(retry + 1)}>重试</button>
          </p>
        </DetailControls>
      )}
      {(busy || result) && (
        <>
          {!error && (
            <>
              {busy ? (
                <TableLoadingRows columns={columns} depth={depth} label={detailTitle + '加载中'} />
              ) : (
                result?.rows.map((row) =>
                  leaf ? (
                    <tr key={row.node_key} data-depth={depth} data-sku-scope={path}>
                      <td style={{ paddingInlineStart: 12 + depth * 16 }}>
                        <span className={css.product} title={row.node_name}>
                          {row.node_key} {row.node_name !== row.node_key ? row.node_name : ''}
                        </span>
                      </td>
                      <Values
                        leaf
                        row={row}
                        layer={layer}
                        tableLayer={tableLayer}
                        channel={channel}
                      />
                    </tr>
                  ) : (
                    <ExpandRow
                      depth={depth}
                      key={row.node_key}
                      label={row.node_name}
                      row={row}
                      layer={layer}
                      tableLayer={tableLayer}
                      channel={channel}
                    >
                      <Children
                        depth={depth + 1}
                        tableLayer={tableLayer}
                        read={read}
                        date={date}
                        snapshot={result?.snapshot}
                        category={level === 'category' ? row.node_key : category}
                        organization={level === 'organization' ? row.node_key : organization}
                        level={organizationFirst && level === 'organization' ? 'category' : 'sku'}
                        organizationFirst={organizationFirst}
                        filters={filters}
                        layer={layer}
                        channel={channel}
                      />
                    </ExpandRow>
                  ),
                )
              )}
            </>
          )}
          {!busy && !error && !result?.rows.length && (
            <DetailControls columns={columns}>
              <p role="status">暂无符合条件的数据</p>
            </DetailControls>
          )}
          {result && (
            <DetailControls columns={columns}>
              <PlanPagination
                ariaLabel={path + ' ' + detailTitle + '分页'}
                page={page}
                hasNext={result.hasNext}
                totalCount={result.totalCount}
                pageSize={pageSize}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
                loading={busy}
                onPageChange={setPage}
              />
            </DetailControls>
          )}
        </>
      )}
    </>
  );
}
function LayerCatalog({
  layer,
  read,
  date,
  onResult,
  onPending,
  filters,
}: {
  layer: ChainLayer;
  read: Read;
  date: string;
  onResult: (layer: ChainLayer, value: Page) => void;
  filters: TreeFilters;
  onPending: (layer: ChainLayer, pending: boolean) => void;
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(true),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    onPending(layer, true);
    setError('');
    void (async () => {
      const rows: TreeRow[] = [];
      let snapshot: string | undefined;
      for (let page = 1; ; page++) {
        const value = await read(
          layer,
          {
            date,
            level: 'category',
            page,
            snapshot,
            category: filters.category || undefined,
            search: filters.search,
            organization: filters.organizationSearch || undefined,
          },
          controller.signal,
        );
        snapshot = value.snapshot;
        rows.push(...value.rows);
        if (!value.hasNext) {
          if (!controller.signal.aborted) onResult(layer, { rows, snapshot, hasNext: false });
          break;
        }
      }
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBusy(false);
          onPending(layer, false);
        }
      });
    return () => controller.abort();
  }, [read, date, layer, retry, onResult, onPending, filters]);
  return busy ? null : error ? (
    <p role="alert">
      {layerLabels[layer]}：{error} <button onClick={() => setRetry(retry + 1)}>重试</button>
    </p>
  ) : null;
}
export function CategoryHierarchy({
  date,
  channel,
  shareOverviewPlan = false,
}: {
  date: string;
  channel: boolean;
  shareOverviewPlan?: boolean;
}) {
  const [filters, setFilters] = useState(emptyFilters);
  const [options, setOptions] = useState<string[]>(baseOptions('category'));
  return (
    <div className={css.root}>
      <TreeFilterForm date={date} categories={options} channel={channel} apply={setFilters} />
      <CategoryResults
        key={JSON.stringify(filters)}
        date={date}
        channel={channel}
        filters={filters}
        shareOverviewPlan={shareOverviewPlan}
        onCategories={setOptions}
      />
    </div>
  );
}
function CategoryResults({
  date,
  channel,
  filters,
  onCategories,
  shareOverviewPlan,
}: {
  date: string;
  channel: boolean;
  filters: TreeFilters;
  shareOverviewPlan: boolean;
  onCategories: (values: string[]) => void;
}) {
  const read = useMemo(
    () => categoryTreeReader(config, undefined, shareOverviewPlan),
    [shareOverviewPlan],
  );
  const [catalog, setCatalog] = useState<Partial<Record<ChainLayer, Page>>>({}),
    [page, setPage] = useState(1);
  const [pending, setPending] = useState<Partial<Record<ChainLayer, boolean>>>({
    base: true,
    branch: true,
    customer: true,
  });
  const onPending = React.useCallback(
    (layer: ChainLayer, value: boolean) => setPending((old) => ({ ...old, [layer]: value })),
    [],
  );
  const receive = React.useCallback(
    (layer: ChainLayer, value: Page) => setCatalog((old) => ({ ...old, [layer]: value })),
    [],
  );
  const [pageSize, setPageSize] = useState(10);
  const available: ChainLayer[] = channel ? ['base', 'branch', 'customer'] : ['base', 'branch'];
  const layers = available.filter(
    (layer) => !available.includes(filters.layer as ChainLayer) || layer === filters.layer,
  );
  const tableLayer = layers.length === 1 ? layers[0] : undefined;
  const active = Object.fromEntries(
    layers.filter((l) => catalog[l]).map((l) => [l, catalog[l]!.rows]),
  );
  const categories = [
    ...new Set(Object.values(active).flatMap((rows) => rows.map((r) => r.node_key))),
  ].sort();
  useEffect(() => {
    if (!Object.values(filters).some(Boolean) && layers.every((layer) => catalog[layer]))
      onCategories(categories);
  }, [catalog, filters, channel, onCategories]);
  return (
    <div className={css.root} aria-label="品类结构四层下钻">
      {layers
        .filter((layer) => !catalog[layer])
        .map((layer) => (
          <LayerCatalog
            key={layer}
            layer={layer}
            read={read}
            date={date}
            onResult={receive}
            filters={filters}
            onPending={onPending}
          />
        ))}
      <Table channel={channel} layer={tableLayer}>
        {!layers.some((layer) => catalog[layer]) && layers.some((layer) => pending[layer]) && (
          <TableLoadingRows columns={columnCount(channel, tableLayer)} label="品类结构加载中" />
        )}
        {categories.slice((page - 1) * pageSize, page * pageSize).map((category) => (
          <ExpandRow
            key={category}
            label={category}
            row={
              (layers.length === 1
                ? active[layers[0]]?.find((row) => row.node_key === category)
                : undefined) ?? categorySummary(category, active)
            }
            layer={tableLayer}
            tableLayer={tableLayer}
            channel={channel}
          >
            {layers.map((layer) => {
              const row = catalog[layer]?.rows.find((r) => r.node_key === category);
              return row ? (
                <ExpandRow
                  depth={1}
                  key={layer}
                  label={layerLabels[layer]}
                  row={row}
                  layer={layer}
                  tableLayer={tableLayer}
                  channel={channel}
                >
                  <Children
                    depth={2}
                    tableLayer={tableLayer}
                    read={read}
                    date={date}
                    snapshot={catalog[layer]?.snapshot}
                    filters={filters}
                    category={category}
                    layer={layer}
                    channel={channel}
                  />
                </ExpandRow>
              ) : (
                <tr key={layer}>
                  <td>{layerLabels[layer]}</td>
                  <td colSpan={columnCount(channel, tableLayer) - 1}>
                    {catalog[layer] ? '该品类无数据' : '该层数据尚未取得'}
                  </td>
                </tr>
              );
            })}
          </ExpandRow>
        ))}
      </Table>
      {layers.every((l) => catalog[l]) && categories.length === 0 && (
        <p role="status">暂无符合条件的数据</p>
      )}
      {layers.some((l) => catalog[l]) && (
        <PlanPagination
          ariaLabel="品类分页"
          page={page}
          totalCount={categories.length}
          pageSize={pageSize}
          loading={false}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
        />
      )}
    </div>
  );
}
