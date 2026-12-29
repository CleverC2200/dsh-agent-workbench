import { renderTablePagination } from './report-page.js';
import {
  sortBusinessRows,
  createTablePresentation,
  isSkuColumn,
  productColumn,
} from './table-presentation.js';
import { matchesCategories } from './category-filter.js';
import { call, ready } from '../../../business/shared/channel.js';
import { sourceNames } from './master-data.js';
import { readRelations } from './relations.js';
import { createProductNameLookup, createProductScopeMatcher } from './source-projections.js';
import { navigateTabs } from './tab-navigation.js';

const groups = [
  {
    key: 'sku',
    name: '单品与候选隧道',
    source: `${sourceNames.products}、${sourceNames.sku_capacity}`,
  },
  { key: 'lines', name: '隧道与源系列', source: sourceNames.tunnels },
  { key: 'transfers', name: '基地与调拨', source: '调拨方向、产品清单' },
];
const display = (value) =>
  value === null || value === undefined || value === '' ? '—' : String(value);
const status = (row) => [...row.missing, ...(row.pending ?? [])].join('、') || '无缺项';
const columns = {
  sku: [
    '产品编码',
    '产品名称',
    '产品系列',
    '产品分类',
    '源物料名称',
    '源基地',
    '车间',
    '隧道号',
    '隧道吨位/吨',
    '隧道类型',
    '源系列',
    '组合系列',
    '源生产品类',
    '组合标准日产/件',
    '组合标准日产/吨',
    '源记录数',
    '更新时间',
    '生产单位与车间匹配',
    '物理资源键',
    '候选物理资源',
    '核对状态',
  ],
  lines: [
    '源基地',
    '生产单位',
    '隧道号',
    '隧道吨位',
    '隧道类型',
    '源生产品类',
    '源系列',
    '组合标准日产/件',
    '组合标准日产/吨',
    '源记录数',
    '更新时间',
    '核对状态',
  ],
  transfers: [
    '源统计期',
    '物料编码',
    '物料名称',
    '源物料名称',
    '源系列',
    '目标基地',
    '调拨品标签',
    '调拨方向',
    '源SAP品类',
    '源老大类',
    '源生产品类',
    '核对状态',
  ],
};
function cells(kind, row, productName) {
  const source = row.source ?? row.capacity ?? {},
    product = row.product ?? {};
  if (kind === 'sku')
    return [
      product.material_code ?? source.material_code,
      productName(product.material_code ?? source.material_code),
      product.series,
      product.responsible_item,
      source.material_name,
      source.belong_base,
      source.workshop,
      source.tunnel_no,
      source.tunnel_tonnage,
      source.tunnel_type,
      source.series,
      source.combined_series,
      source.production_category,
      source.standard_daily_output_pc,
      source.standard_daily_output_ton,
      source.source_rows,
      source.update_time,
      {
        matched: '唯一对应',
        multiple: '多匹配待核',
        unmatched: '未匹配',
        'missing-key': '业务键缺失',
      }[row.tunnelMatch?.status] ?? '无候选来源',
      row.tunnelMatch?.resourceKey,
      row.tunnelMatch?.candidateResourceKeys?.join('；'),
      status(row),
    ];
  if (kind === 'lines')
    return [
      source.belong_base,
      source.production_unit,
      source.tunnel_no,
      source.tunnel_tonnage,
      source.tunnel_type,
      source.production_category,
      source.series,
      source.standard_daily_output_pc,
      source.standard_daily_output_ton,
      source.source_rows,
      source.update_time,
      status(row),
    ];
  return [
    source.stat_period,
    source.material_code,
    productName(source.material_code),
    source.material_name,
    source.series,
    source.target_base,
    source.transfer_tag,
    source.transfer_direction,
    source.sap_category,
    source.old_category,
    source.production_category,
    status(row),
  ];
}
export function createRelations(react, useMpsPart, { downloadCsv }) {
  const h = react.createElement;
  return function Relations({
    scope,
    onResult,
    active = true,
    enabled = true,
    refresh = 0,
    openSource,
    selectedCategories = [],
    products = [],
  }) {
    const [kind, setKind] = react.useState('sku');
    const [search, setSearch] = react.useState('');
    const [onlyMissing, setOnlyMissing] = react.useState(false);
    const [page, setPage] = react.useState(0);
    const [loaded, setLoaded] = react.useState({});
    const scopeKey = JSON.stringify([
      scope?.id,
      scope?.month,
      scope?.generation,
      scope?.catalogMonth,
    ]);
    const state = loaded.scopeKey === scopeKey ? loaded : { busy: true };
    react.useEffect(() => {
      onResult?.({ ...state, scopeKey });
    }, [loaded, scopeKey, onResult]);
    react.useEffect(() => {
      if (!scope?.month || !enabled) return;
      const controller = new AbortController();
      setLoaded({ scopeKey, busy: true });
      const invalidate = () => {
        controller.abort();
        setLoaded({ scopeKey, error: '读取范围已变更，请重新打开当前步骤' });
      };
      const events = ['gea-session-changing', 'gea-identity-changed', 'pagehide'];
      events.forEach((event) => window.addEventListener(event, invalidate));
      void (async () => {
        await ready;
        controller.signal.throwIfAborted();
        const element = document.getElementById('agent-sql-config');
        if (!element) throw Error('月主计划数据源尚未装载，请重新打开页面');
        return readRelations(
          JSON.parse(element.textContent),
          (_request, options) =>
            call(
              'sql',
              { queryId: options.queryId, parameters: options.values },
              { signal: options.signal },
            ),
          scope.month,
          controller.signal,
          scope.catalogMonth,
        );
      })().then(
        (result) => {
          if (!controller.signal.aborted) setLoaded({ ...result, scopeKey });
        },
        (error) => {
          if (!controller.signal.aborted) {
            setLoaded({ scopeKey, error: error.message });
            controller.abort();
          }
        },
      );
      return () => {
        controller.abort();
        events.forEach((event) => window.removeEventListener(event, invalidate));
      };
    }, [scopeKey, refresh, enabled]);
    const productName = react.useMemo(
      () =>
        createProductNameLookup(state.sources?.products, [
          { rows: state.sources?.sku_capacity, label: sourceNames.sku_capacity },
          { rows: state.sources?.transfers, label: '调拨方向' },
        ]),
      [state.sources],
    );
    const scoped = react.useMemo(() => {
      if (!state.records) return null;
      const demandProducts = products.filter((row) =>
        matchesCategories(row['大类'], selectedCategories),
      );
      const inScope = createProductScopeMatcher(demandProducts);
      const codes = new Set(demandProducts.map((row) => row['产品编码']).filter(Boolean));
      const sku = state.records.sku.filter((row) => {
        const code = row.product?.material_code ?? row.capacity?.material_code;
        return (
          codes.has(code) && (!row.product?.target_base || inScope(row.product.target_base, code))
        );
      });
      const lineKeys = new Set();
      const tunnelsByBase = new Map();
      for (const row of sku) {
        if (row.tunnelMatch?.resourceKey) lineKeys.add(row.tunnelMatch.resourceKey);
        const base = row.capacity?.belong_base;
        const workshop = row.capacity?.workshop;
        if (!tunnelsByBase.has(base)) tunnelsByBase.set(base, new Map());
        const tunnels = tunnelsByBase.get(base);
        if (!tunnels.has(workshop)) tunnels.set(workshop, new Set());
        tunnels.get(workshop).add(row.capacity?.tunnel_no);
      }
      const lines = state.records.lines.filter(
        ({ source, tunnelMatch }) =>
          lineKeys.has(tunnelMatch?.resourceKey) ||
          tunnelsByBase
            .get(source?.belong_base)
            ?.get(source?.production_unit)
            ?.has(source?.tunnel_no),
      );
      const transfers = state.records.transfers.filter(
        ({ source }) =>
          inScope(source?.target_base, source?.material_code) && codes.has(source?.material_code),
      );
      return { sku, lines, transfers };
    }, [state.records, products, selectedCategories]);
    const identity = (row) => ({
      ...row.product,
      base:
        row.capacity?.belong_base ??
        row.product?.target_base ??
        row.source?.target_base ??
        row.source?.belong_base,
      code: row.product?.material_code ?? row.capacity?.material_code ?? row.source?.material_code,
    });
    const records = react.useMemo(
      () => sortBusinessRows(scoped?.[kind] ?? [], undefined, identity),
      [scoped, kind],
    );
    const filtered = react.useMemo(
      () =>
        records.filter(
          (row) =>
            (!onlyMissing || row.missing.length > 0 || row.pending?.length > 0) &&
            (!search ||
              cells(kind, row, productName).some((value) => display(value).includes(search))),
        ),
      [records, kind, onlyMissing, search, productName],
    );
    const pageIndex = Math.min(page, Math.max(0, Math.ceil(filtered.length / 25) - 1));
    const visible = filtered.slice(pageIndex * 25, (pageIndex + 1) * 25);
    const selected = groups.find((group) => group.key === kind);
    useMpsPart(
      react,
      'masterdata',
      {
        evaluation: scope,
        status: state.busy ? 'loading' : state.error ? 'failed' : 'loaded',
        error: state.error,
        sources: groups.map((group) => ({
          source: group.source,
          records: state.records?.[group.key].length ?? null,
        })),
        source: selected.source,
        configVersion: state.configVersion,
        filter: { search, onlyMissing, kind },
        total: records.length,
        filteredTotal: filtered.length,
        page: pageIndex + 1,
        rows: visible,
      },
      '主数据对应关系',
      active,
    );
    return h(
      'section',
      { className: 'mps-relations', 'aria-label': '主数据关系核对' },
      h(
        'div',
        {
          className: 'ap-grid-3 mps-relation-groups',
          role: 'tablist',
          'aria-label': '关系分组',
          onKeyDown: navigateTabs,
        },
        groups.map((group) => {
          const rows = scoped?.[group.key];
          const missing = rows?.filter((row) => row.missing.length || row.pending?.length).length;
          return h(
            'button',
            {
              key: group.key,
              role: 'tab',
              tabIndex: kind === group.key ? 0 : -1,
              type: 'button',
              className: 'ap-board-card ap-source-card',
              'aria-selected': kind === group.key,
              onClick: () => {
                setKind(group.key);
                setPage(0);
              },
            },
            h(
              'span',
              { className: 'ap-card-head' },
              h('strong', null, group.name),
              h('span', null, rows ? `${rows.length}条` : state.error ? '读取失败' : '读取中'),
            ),
            h(
              'span',
              { className: 'ap-card-body' },
              h('span', null, group.source),
              h('span', null, rows ? `缺项或待确认 ${missing}条` : '—'),
            ),
          );
        }),
      ),
      h(
        'section',
        { className: 'ap-board-card', 'aria-label': selected.name },
        h(
          'div',
          { className: 'dc-card-head mps-report-heading mps-table-heading' },
          h('h3', null, selected.name),
          h(
            'div',
            { className: 'dc-toolbar dc-report-filters mps-relations-tools' },
            h('input', {
              type: 'search',
              'aria-label': '搜索关系记录',
              placeholder: '搜索编码、名称、源字段',
              value: search,
              onChange: (event) => {
                setSearch(event.target.value);
                setPage(0);
              },
            }),
            h(
              'label',
              null,
              h('input', {
                type: 'checkbox',
                checked: onlyMissing,
                onChange: (event) => {
                  setOnlyMissing(event.target.checked);
                  setPage(0);
                },
              }),
              '仅缺项或待确认',
            ),
          ),
          openSource && h('button', { type: 'button', onClick: openSource }, '查看源表'),
          h(
            'button',
            {
              className: 'mps-download',
              disabled: state.busy || Boolean(state.error) || !filtered.length,
              onClick: () =>
                downloadCsv(
                  `${scope.month}-${selected.name}-完整来源.csv`,
                  ['评估版本', ...columns[kind]],
                  filtered.map((row) => ({
                    评估版本: scope.name,
                    ...Object.fromEntries(
                      columns[kind].map((column, index) => [
                        column,
                        cells(kind, row, productName)[index],
                      ]),
                    ),
                  })),
                ),
            },
            '下载完整关系明细',
          ),
        ),

        state.error
          ? h('div', { className: 'ap-card-body', role: 'alert' }, state.error)
          : state.busy
            ? h('div', { className: 'ap-card-body', role: 'status' }, '正在完整读取关系源记录…')
            : h(
                react.Fragment,
                null,
                h(
                  'div',
                  {
                    className: 'ap-table-wrap',
                    tabIndex: 0,
                    role: 'region',
                    'aria-label': `${selected.name}滚动区域`,
                  },
                  h(
                    'table',
                    { className: 'ap-table mps-relations-table' },
                    h(
                      'thead',
                      null,
                      h(
                        'tr',
                        null,
                        columns[kind].map((column) =>
                          h(
                            'th',
                            { key: column, scope: 'col', 'data-product': productColumn(column) },
                            column,
                          ),
                        ),
                      ),
                    ),
                    h(
                      'tbody',
                      null,
                      visible.map((row, index) =>
                        h(
                          'tr',
                          { key: pageIndex * 25 + index },
                          cells(kind, row, productName).map((value, cell) =>
                            h(
                              'td',
                              { key: cell, 'data-product': productColumn(columns[kind][cell]) },
                              isSkuColumn(columns[kind][cell]) && value
                                ? h(createTablePresentation(react).Code, { row: identity(row) })
                                : columns[kind][cell].startsWith('组合标准日产') &&
                                    value !== '' &&
                                    value != null &&
                                    Number.isFinite(Number(value))
                                  ? new Intl.NumberFormat('zh-CN', {
                                      maximumFractionDigits: 0,
                                    }).format(value)
                                  : display(value),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                !filtered.length &&
                  h(
                    'p',
                    { className: 'ap-card-body', role: 'status' },
                    records.length ? '没有符合筛选的关系记录' : '源数据为空',
                  ),
                renderTablePagination(h, {
                  label: selected.name,
                  page: pageIndex,
                  total: filtered.length,
                  onPageChange: setPage,
                }),
              ),
      ),
    );
  };
}
