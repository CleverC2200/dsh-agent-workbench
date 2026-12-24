import { displayMonth } from './month-display.js';
import { downloadWorkbook } from './workbook.js';
import { renderTablePagination } from './report-page.js';
import { selectCapacityScope } from 'dsh-agent-manage/mps-compute/capacity-report';
import { useStepViewField } from './step-view-state.js';
import { createCalculationHelp } from './calculation-help.js';
import { odmDemandFooter, odmDemandLabel, odmDemandTotal } from './odm-demand.js';
import {
  capacityBalance,
  capacityBalanceColumn,
  cappedTunnelUtilization,
  capacityPercent,
  capacityWarning,
  capacityMetricCell,
} from './capacity-metrics.js';

export function createCapacityScopeView(react) {
  const h = react.createElement;
  const CalculationHelp = createCalculationHelp(react);
  return function CapacityScopeView({
    plan,
    month,
    filters,
    showOdmDemand,
    isDelisted,
    view,
    active,
    card,
    table,
    numberText,
  }) {
    const [selection, setSelection] = useStepViewField(react, view, 'CapacityScope.selection', {});
    const [level, setLevel] = useStepViewField(react, view, 'CapacityScope.level', 'category');
    const [page, setPage] = useStepViewField(react, view, 'CapacityScope.page', 0);
    const [disclosures, setDisclosures] = useStepViewField(
      react,
      view,
      'CapacityScope.disclosures',
      {},
    );
    const [problemPages, setProblemPages] = useStepViewField(
      react,
      view,
      'CapacityScope.problemPages',
      {},
    );
    const [expandedTunnel, setExpandedTunnel] = useStepViewField(
      react,
      view,
      'CapacityScope.expandedTunnel',
      '',
    );
    const report = plan.capacityReport;
    if (!report?.productDetails) return null;
    const lines = report.lines.filter(
      (row) => row.month === month && (!filters.base || row.base === filters.base),
    );
    const base =
      filters.base || (lines.some((row) => row.base === selection.base) ? selection.base : '');
    const baseLines = lines.filter((row) => !base || row.base === base);
    const workshops = [...new Set(baseLines.map((row) => row.workshop))];
    const workshop = workshops.includes(selection.workshop) ? selection.workshop : undefined;
    const workshopLines = baseLines.filter(
      (row) => workshop === undefined || row.workshop === workshop,
    );
    const resourceId = workshopLines.some((row) => row.resourceId === selection.resourceId)
      ? selection.resourceId
      : '';
    const scope = { month, base, workshop, resourceId, category: filters.category };
    const selected = selectCapacityScope(report, scope, level);
    const odmDemand =
      showOdmDemand && workshop === undefined && !resourceId
        ? odmDemandTotal(report.productDetails, { ...filters, base, month })
        : null;
    const label = [
      base || '全国',
      workshop === '' ? '车间归属待补' : workshop,
      resourceId ? selected.lines[0]?.tunnel || '隧道号待补' : '',
    ]
      .filter((value) => value !== undefined && value !== '')
      .join(' / ');
    const productRows = selected.products.filter(
      (row) =>
        (!filters.category || row.category === filters.category) &&
        (!filters.search || `${row.code} ${row.name}`.includes(filters.search)),
    );
    const pageIndex = Math.min(page, Math.max(0, Math.ceil(productRows.length / 25) - 1));
    const shownProducts = productRows.slice(pageIndex * 25, (pageIndex + 1) * 25);
    const issues = report.hierarchyIssues.filter(
      (row) =>
        !row.reason.startsWith('产线归属待补') &&
        selected.lines.some((line) => line.resourceId === row.resourceId),
    );
    const change = (field, value) => {
      setPage(0);
      setSelection((current) => ({
        ...(field === 'base' ? {} : field === 'workshop' ? { base: current.base } : current),
        [field]: value,
      }));
    };
    const scopeTable = (name, columns, rows, footer, renderDetail) =>
      react.cloneElement(table(name, columns, rows, renderDetail, footer), {
        role: 'region',
        'aria-label': `${name}滚动区`,
        tabIndex: 0,
      });
    const problemTable = (name, columns, rows, render) => {
      const key = JSON.stringify([name, month, base, filters.category, filters.search]);
      const currentPage = Math.min(
        problemPages[key] ?? 0,
        Math.max(0, Math.ceil(rows.length / 25) - 1),
      );
      return h(
        'details',
        {
          className: 'wf-plan-disclosure mps-report-details',
          open: Boolean(disclosures[name]),
          onToggle: (event) => {
            if (event.target === event.currentTarget)
              setDisclosures((value) => ({ ...value, [name]: event.currentTarget.open }));
          },
        },
        h('summary', null, `${name} · ${rows.length}条`),
        disclosures[name] &&
          h(
            react.Fragment,
            null,
            scopeTable(
              name,
              columns,
              rows.slice(currentPage * 25, (currentPage + 1) * 25).map(render),
            ),
            renderTablePagination(h, {
              label: name,
              page: currentPage,
              total: rows.length,
              buttonLabels: [`${name}上一页`, `${name}下一页`],
              onPageChange: (next) => setProblemPages((value) => ({ ...value, [key]: next })),
            }),
          ),
      );
    };
    const selector = (name, value, options, onChange) =>
      h(
        'label',
        null,
        name,
        h(
          'select',
          { 'aria-label': name, value, onChange: (event) => onChange(event.target.value) },
          ...options.map(([value, label]) => h('option', { key: value, value }, label)),
        ),
      );
    const encodedSelector = (name, field, value, values, missing) =>
      selector(
        name,
        value === undefined ? '*' : JSON.stringify(value),
        [['*', '全部'], ...values.map((item) => [JSON.stringify(item), item || missing])],
        (value) => change(field, value === '*' ? undefined : JSON.parse(value)),
      );
    const metric = (value) =>
      value.value === null
        ? `已知${numberText(value.known)}；${value.missing}项待补`
        : numberText(value.value);
    const percent = capacityPercent;
    const capacityCells = (capacity, demand, load) => {
      const balance = capacityBalance(capacity, demand);
      const warning = capacityWarning(load, balance);
      return [
        capacityMetricCell(h, percent(cappedTunnelUtilization(load)), warning),
        capacityMetricCell(h, numberText(balance, false, 2), balance != null && balance < 0),
      ];
    };
    const pairKey = (row) => JSON.stringify([row.base, row.code]);
    const productKey = (row) =>
      JSON.stringify([
        row.category,
        ...(level === 'category' ? [] : [row.group]),
        ...(level === 'sku' ? [row.base, row.code] : []),
      ]);
    const plannedRows = new Map(
      plan.rows.filter((row) => row.month === month).map((row) => [pairKey(row), row]),
    );
    const allocations = Map.groupBy(
      report.allocations.filter((row) => row.month === month),
      (row) => JSON.stringify([row.demandBase, row.code]),
    );
    const related = (row, ids) =>
      row.equipment.some((part) => ids.has(part.resourceId)) ||
      (allocations.get(pairKey(row)) ?? []).some((allocation) => ids.has(allocation.resourceId));
    const resourceIds = selected.lines.map((row) => row.resourceId);
    const ids = new Set(resourceIds);
    const scopeDetails = report.productDetails.filter(
      (row) => row.month === month && !row.odm && related(row, ids),
    );
    const productDetails = Map.groupBy(scopeDetails, productKey);
    const scheduleState = (resourceIds, product) => {
      const ids = new Set(resourceIds);
      const details = (
        product ? (productDetails.get(productKey(product)) ?? []) : scopeDetails
      ).filter((row) => related(row, ids));
      const pending = details.filter(
        (row) => plannedRows.get(pairKey(row))?.scheduledTons == null,
      ).length;
      if (!details.length) return '本月尚未形成排产分配';
      if (pending === details.length) return `尚未形成排产分配，${pending}项待评估`;
      if (pending) return `已取得部分排产分配，${pending}项待评估`;
      const occupied = details.some((row) =>
        (allocations.get(pairKey(row)) ?? []).some(
          (allocation) => ids.has(allocation.resourceId) && allocation.tons > 0,
        ),
      );
      return occupied ? '本轮排产已计算' : '本轮排产已计算，排产占用为0';
    };
    const demandColumns = ['总需求（吨）', '自产需求（吨）', '调拨需求（吨）'];
    const pieceColumns = [
      '总需求（件）',
      '自产需求（件）',
      '调拨需求（件）',
      '月产能（件）',
      '产能结余（件）',
    ];
    const demandCells = (row) => [
      metric(row.demand),
      metric(row.ownDemand),
      metric(row.transferDemand),
    ];
    const pieceCells = (row) => {
      const balance = capacityBalance(row.capacityPieces, row.demandPieces.value);
      return [
        metric(row.demandPieces),
        metric(row.ownPieces),
        metric(row.transferPieces),
        numberText(row.capacityPieces),
        capacityMetricCell(h, numberText(balance), balance != null && balance < 0),
      ];
    };
    const exportMetrics = (row) => ({
      总需求吨数: row.demand.value,
      自产需求吨数: row.ownDemand.value,
      调拨需求吨数: row.transferDemand.value,
      已知总需求吨数: row.demand.known,
      待补需求项数: row.demand.missing,
      月产能吨数: row.capacity,
      隧道利用率: cappedTunnelUtilization(row.load),
      产能结余吨数: capacityBalance(row.capacity, row.demand.value),
      总需求件数: row.demandPieces.value,
      自产需求件数: row.ownPieces.value,
      调拨需求件数: row.transferPieces.value,
      产能件数: row.capacityPieces,
      结余件数: capacityBalance(row.capacityPieces, row.demandPieces.value),
      实际占用吨数: row.scheduledTons,
    });
    const scopeColumns = {
      月份: month,
      设备范围: label,
      产品层级: { category: '大类', group: '物料组', sku: 'SKU' }[level],
    };
    const exportRows = productRows.map((row) => ({
      ...scopeColumns,
      大类: row.category || '大类待补',
      物料组: level === 'category' ? '' : row.group || '物料组待补',
      需求基地: row.base,
      SKU: row.code,
      名称: row.name,
      ...exportMetrics(row),
      排产状态: scheduleState(resourceIds, row),
      范围产能占比: row.occupancy,
      范围月产能吨数: selected.capacity,
    }));
    const equipmentRows = selected.lines.map((row) => ({
      月份: month,
      设备范围: label,
      基地: row.base,
      车间: row.workshop || '车间归属待补',
      隧道号: row.tunnel || '隧道号待补',
      日标准产能吨数: row.dailyTons,
      生产天数: row.days,
      ...exportMetrics(row),
      排产状态: scheduleState([row.resourceId]),
    }));
    const issueRows = issues.map((row) => ({
      基地: row.base,
      名称: row.name,
      问题: row.reason,
      来源: row.sourceTable,
    }));
    const unassignedProducts = selected.unassigned.filter((row) => !isDelisted(row));
    const unassignedRows = report.demandIssues
      .filter(
        (row) =>
          row.kind === '无有效设备关联' &&
          row.month === month &&
          (!base || row.base === base) &&
          !isDelisted(row),
      )
      .map((row) => ({
        月份: row.month,
        基地: row.base,
        SKU: row.code,
        产品名称: row.name,
        问题: row.reason,
        源表: row.sourceTable,
        字段: row.fields,
      }));
    const seriesByTunnel = Map.groupBy(selected.tunnelSeries, (row) => row.resourceId);
    const seriesRows = selected.tunnelSeries.map((row) => ({
      月份: row.month,
      基地: row.base,
      车间: row.workshop || '车间归属待补',
      隧道号: row.tunnel || '隧道号待补',
      源系列: row.series,
      产品编码: row.products.map((product) => product.code).join('；'),
      产品名称: row.products.map((product) => product.name).join('；'),
      分配生产天数: row.days,
      标准日产件数: row.dailyPieces,
      需求件数: row.demandPieces,
      自产需求件数: row.ownPieces.value,
      调拨需求件数: row.transferPieces.value,
      需求吨数: row.demandTons,
      自产需求吨数: row.ownDemand.value,
      调拨需求吨数: row.transferDemand.value,
      月产能吨数: row.capacity,
      结余吨数: capacityBalance(row.capacity, row.demandTons),
      产能件数: row.capacityPieces,
      结余件数: row.balancePieces,
    }));
    const seriesGaps = seriesRows
      .filter((row) => row.结余件数 < 0)
      .map((row) => ({ ...row, 缺口件数: -row.结余件数 }));
    const equipmentColumns = [
      '基地',
      '车间',
      '隧道号',
      '日标准产能（吨/日）',
      '生产天数',
      '月产能（吨）',
      ...demandColumns,
      '隧道利用率',
      capacityBalanceColumn,
      ...pieceColumns,
      '排产占用（吨）',
      '排产状态',
    ];
    const renderSeries = (_, index) => {
      if (selected.lines[index].resourceId !== expandedTunnel) return null;
      const series = seriesByTunnel.get(expandedTunnel);
      if (!series) return null;
      return h(
        'tr',
        { className: 'wf-series-row' },
        h(
          'td',
          { colSpan: equipmentColumns.length },
          scopeTable(
            '隧道系列明细',
            [
              '基地',
              '车间',
              '隧道号',
              '系列',
              '分配生产天数',
              ...pieceColumns,
              ...demandColumns,
              '月产能（吨）',
              capacityBalanceColumn,
            ],
            series.map((row) => [
              row.base,
              row.workshop,
              row.tunnel,
              row.series || '系列待核对',
              row.days == null ? '待补' : row.days.toFixed(1),
              ...pieceCells({
                ...row,
                demandPieces: {
                  value: row.demandPieces,
                  known: row.demandPieces,
                  missing: row.demandPieces == null ? 1 : 0,
                },
              }),
              ...demandCells(row),
              numberText(row.capacity),
              numberText(capacityBalance(row.capacity, row.demandTons)),
            ]),
          ),
        ),
      );
    };
    const exportWorkbook = () =>
      downloadWorkbook(
        `${month}-设备范围与产品占用.xlsx`,
        [
          [
            '产品占用',
            odmDemand
              ? [
                  ...exportRows,
                  {
                    ...scopeColumns,
                    名称: odmDemandLabel,
                    总需求吨数: odmDemand.value,
                    已知总需求吨数: odmDemand.value === null ? odmDemand.known : null,
                    待补需求项数: odmDemand.missing || null,
                  },
                ]
              : exportRows,
          ],
          [
            '设备范围',
            odmDemand
              ? [
                  ...equipmentRows,
                  {
                    月份: month,
                    设备范围: label,
                    基地: odmDemandLabel,
                    总需求吨数: odmDemand.value,
                    已知总需求吨数: odmDemand.value === null ? odmDemand.known : null,
                    待补需求项数: odmDemand.missing || null,
                  },
                ]
              : equipmentRows,
          ],
          ['隧道系列明细', seriesRows],
          ['隧道系列缺口清单', seriesGaps],
          ['设备归属问题', issueRows],
          ['无设备关联需求', unassignedRows],
        ]
          .filter(([, rows]) => rows.length)
          .map(([name, rows]) => ({ name, columns: Object.keys(rows[0]), rows })),
      );
    return card(
      '设备范围与产品占用',
      h(
        react.Fragment,
        null,
        scopeTable(
          '所选设备范围汇总',
          [
            '设备范围',
            '物理隧道数',
            ...demandColumns,
            '日标准产能（吨/日）',
            '月产能（吨）',
            '隧道利用率',
            capacityBalanceColumn,
            ...pieceColumns,
            '排产占用（吨）',
            '排产状态',
          ],
          [
            [
              label,
              selected.lines.length,
              ...demandCells(selected),
              numberText(selected.dailyTons),
              numberText(selected.capacity),
              ...capacityCells(selected.capacity, selected.demand.value, selected.load),
              ...pieceCells(selected),
              numberText(selected.scheduledTons),
              scheduleState(resourceIds),
            ],
          ],
          odmDemandFooter(odmDemand, 2, numberText),
        ),
        scopeTable(
          '设备范围产品占用',
          [
            '大类',
            ...(level === 'category' ? [] : ['物料组', '需求基地', 'SKU', '名称']),
            ...demandColumns,
            '月产能（吨）',
            '隧道利用率',
            capacityBalanceColumn,
            ...pieceColumns,
            '排产占用（吨）',
            '范围产能占比',
            '排产状态',
          ],
          shownProducts.map((row) => [
            row.category || '大类待补',
            ...(level === 'category'
              ? []
              : [row.group || '物料组待补', row.base || '—', row.code || '—', row.name]),
            ...demandCells(row),
            numberText(row.capacity),
            ...capacityCells(row.capacity, row.demand.value, row.load),
            ...pieceCells(row),
            numberText(row.scheduledTons),
            percent(row.occupancy),
            scheduleState(resourceIds, row),
          ]),
          odmDemandFooter(odmDemand, level === 'category' ? 1 : 5, numberText),
        ),
        h(
          'p',
          { className: 'wf-note' },
          '需求先由合格隧道均分，超出产能的部分转给有余量的合格隧道。隧道系列按需求件数和标准日产件数分配，向上取整到半天。产能不足时，需求不足半天的系列列入缺口。吨产能按大类分配，筛选不重新分配。',
        ),
        renderTablePagination(h, {
          label: '所选设备范围产品需求',
          page: pageIndex,
          total: productRows.length,
          onPageChange: setPage,
          buttonLabels: ['上一页产品', '下一页产品'],
        }),
        scopeTable(
          '设备范围明细',
          equipmentColumns,
          selected.lines.map((row, index) => [
            row.base,
            equipmentRows[index].车间,
            seriesByTunnel.has(row.resourceId)
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'wf-series-toggle',
                    'aria-label': row.base + ' ' + row.workshop + ' ' + row.tunnel + ' 系列对比',
                    'aria-expanded': expandedTunnel === row.resourceId,
                    onClick: () =>
                      setExpandedTunnel(expandedTunnel === row.resourceId ? '' : row.resourceId),
                  },
                  (expandedTunnel === row.resourceId ? '▾ ' : '▸ ') + equipmentRows[index].隧道号,
                )
              : equipmentRows[index].隧道号,
            numberText(row.dailyTons),
            row.days ?? '待补',
            numberText(row.capacity),
            ...demandCells(row),
            ...capacityCells(row.capacity, row.demand.value, row.load),
            ...pieceCells(row),
            numberText(row.scheduledTons),
            equipmentRows[index].排产状态,
          ]),
          odmDemandFooter(odmDemand, 6, numberText),
          renderSeries,
        ),
        seriesGaps.length
          ? problemTable(
              '隧道系列缺口清单',
              ['基地', '车间', '隧道号', '系列', '需求（件）', '缺口（件）'],
              seriesGaps,
              (row) => [
                row.基地,
                row.车间,
                row.隧道号,
                row.源系列,
                numberText(row.需求件数),
                numberText(row.缺口件数),
              ],
            )
          : null,
        issues.length
          ? problemTable('设备归属问题', ['基地', '资源', '问题', '来源'], issues, (row) => [
              row.base,
              row.name,
              row.reason,
              row.sourceTable,
            ])
          : null,
        unassignedProducts.length
          ? problemTable(
              '无设备关联需求',
              ['基地', '大类', '物料组', 'SKU', '名称', '需求（吨）'],
              unassignedProducts,
              (row) => [
                row.base,
                row.category,
                row.group,
                row.code,
                row.name,
                numberText(row.demandTons),
              ],
            )
          : null,
      ),
      h(
        react.Fragment,
        null,
        h(
          'div',
          { className: 'dc-toolbar dc-report-filters mps-table-controls' },
          h('span', { className: 'dc-card-note' }, `设备数据月份 ${displayMonth(month)}`),
          selector(
            '设备基地',
            base,
            [
              ...(!filters.base ? [['', '全国']] : []),
              ...[...new Set(lines.map((row) => row.base))].map((base) => [base, base]),
            ],
            (value) => change('base', value),
          ),
          encodedSelector('设备车间', 'workshop', workshop, workshops, '车间归属待补'),
          selector(
            '设备隧道',
            resourceId,
            [
              ['', '全部'],
              ...workshopLines.map((row) => [
                row.resourceId,
                `${row.base} / ${row.workshop || '车间待补'} / ${row.tunnel || row.name}`,
              ]),
            ],
            (value) => change('resourceId', value),
          ),
          selector(
            '产品查看层级',
            level,
            [
              ['category', '大类'],
              ['group', '物料组'],
              ['sku', 'SKU'],
            ],
            (value) => {
              setLevel(value);
              setPage(0);
            },
          ),
        ),
        h(
          'button',
          {
            className: 'mps-download',
            disabled:
              !active ||
              (!exportRows.length &&
                !equipmentRows.length &&
                !issueRows.length &&
                !unassignedRows.length &&
                !odmDemand),
            onClick: exportWorkbook,
          },
          '下载设备范围与产品占用',
        ),
      ),
      h(
        CalculationHelp,
        { title: '设备范围 · 口径说明' },
        h(
          'p',
          null,
          '总需求＝自产需求＋调拨需求。自产供应本基地，调拨按第四步的产品调拨关系归到发出基地，ODM 外部供应单列。',
        ),
        h(
          'p',
          null,
          '隧道利用率＝总需求吨数÷对应月产能，最高显示100%。产能结余＝对应月产能－总需求。系列月产能分别用分配天数乘以标准日产件数和隧道日产吨数。设备月产能吨数仍按可用天数计算。排产占用以本轮实际分配为准。',
        ),
      ),
    );
  };
}
