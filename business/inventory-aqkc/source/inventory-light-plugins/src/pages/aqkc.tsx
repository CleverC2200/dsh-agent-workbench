import { isInventoryTransportFailure } from '../../../../../shared/query-error.js';
import { InventoryListHeading } from '../../../../../shared/inventory-list-heading';
import { TableLoadingRows } from '../../../../../shared/table-loading-rows';
import { formatInventoryMetricTextParts } from '../../../../../shared/full-chain-display';
import { QueryErrors } from '../../../../../shared/query-errors';
import { watchInventoryBatch } from '../../../../../shared/inventory-freshness';
import sqlConfiguration from '../../../../sql.config.json';
import { InventorySnapshotTime } from '../../../../../shared/inventory-snapshot-time';
import { BusinessToolbar } from '../../../../../shared/business-toolbar';
import { useDashboardInsight } from '../../../../../shared/use-dashboard-insight';
import { usesConfiguredSql } from '../../../../../shared/sql-config';
import {
  FreezeProducts,
  type ChangeSapStatus,
  type FreezeOperations,
  type ReadSapStatus,
  type SapCatalog,
} from './freeze-products';
import { stockPageSortFields } from '../configured-stock';
import type { DashboardPendingRead } from '../../../aqkc/web/src/lib/cube-dashboard.ts';
import { currentOrderMetricScopes } from '../../../aqkc/web/src/lib/workbench-current-order.ts';
import { createPageViewState } from '../../../../../shared/view-state.js';
const aqkcView = createPageViewState('inventory-aqkc');
import { DashboardOverviewSkeleton, DashboardTableSkeleton } from '../dsh-ui/workbench-loading';
import { queryErrorText } from '../query-error.js';
import { usePageFilter } from '../native/page-filter.tsx';

import { DailyReportButton } from './aqkc/components/analytics/daily-report-dialog.tsx';

import { ask as askDsh, reportElements, call } from '../channel.js';

import {
  updateContext,
  removeContextPart,
  pageContext as reportContext,
} from '../native/context.ts';

import {
  defaultSkuRisks,
  skuDetailPage,
  type SkuSort,
} from '../../../aqkc/web/src/lib/workbench-sku-filter.ts';

import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import { createPortal } from 'react-dom';
import { Button, Dropdown, Menu } from '../dsh-ui/controls';

import { IconDown } from '../dsh-ui/icons';

import { createRuntimeId } from '../../../aqkc/web/src/lib/runtime-id.ts';

import { FloatingTableScrollbar } from './aqkc/components/ui/floating-table-scrollbar.tsx';

import { DataPagination } from '../dsh-ui/controls';

import { withAppBasePath } from '../../../aqkc/web/src/lib/app-base-path.ts';

import {
  dashboardTabFetchGroup,
  dashboardTabResultNames,
  type DashboardTabName,
} from '../../../aqkc/web/src/lib/dashboard-tab-request-plan.ts';

import { sanitizeUserVisibleCopy } from '../../../aqkc/web/src/lib/user-visible-copy.js';

import {
  baseCategoryDetailState,
  categoryBaseDetailState,
} from '../../../aqkc/web/src/lib/workbench-drill-state.ts';

import {
  loadInitialDashboardPayload,
  loadSelectedDashboardPayload,
} from '../../../aqkc/web/src/lib/workbench-client-data.ts';

import {
  ALL_VISIBLE_BASES,
  workbenchBasePaths,
  selectedWorkbenchPaths,
  toggleWorkbenchPath,
} from '../../../aqkc/web/src/lib/workbench-base-selection.ts';

import { normalizeWorkspaceState } from './aqkc/components/analytics/workspace-normalizer.ts';

import type { WorkspaceState } from './aqkc/components/analytics/workspace-store.ts';

import styles from './aqkc/components/inventory-operations-workbench.module.css';

type BoardTabName = '基地结构' | DashboardTabName | '周转天数冻结产品';
const isDrillTab = (tab: BoardTabName): tab is DashboardTabName =>
  tab === '品类结构' || tab === '货龄结构';

type RoleKey = 'platform' | 'base' | 'supply';

type DashboardTabTable = {
  columns: { key: string; label: string }[];
  rows: Record<string, string | number>[];
  notice?: string;
};

type DashboardTabs = Record<DashboardTabName, DashboardTabTable>;

type ExpandedBaseDetail = {
  base: string;
  tab: DashboardTabName;
  table: DashboardTabTable | null;
  loading: boolean;
  error: string | null;
};

type ExpandedCategoryDetail = {
  category: string;
  table: DashboardTabTable | null;
  loading: boolean;
  error: string | null;
};

type ExpandedSkuDetail = {
  focusMaterial?: string;
  base: string;
  category: string;
  tab: DashboardTabName;
  table: DashboardTabTable | null;
  loading: boolean;
  error: string | null;
};

function moveTabFocus<T extends string>(
  event: KeyboardEvent<HTMLButtonElement>,
  tabs: readonly T[],
  current: T,
  onSelect: (tab: T) => void,
) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const currentIndex = Math.max(0, tabs.indexOf(current));
  const offset = event.key === 'ArrowLeft' ? -1 : 1;
  const nextTab = tabs[(currentIndex + offset + tabs.length) % tabs.length];
  const tabList = event.currentTarget.parentElement;
  onSelect(nextTab);
  window.requestAnimationFrame(() => {
    tabList?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  });
}

const allBoardTabs: BoardTabName[] = ['基地结构', '品类结构', '货龄结构', '周转天数冻结产品'];

const reportCategoryOrder = ['汤圆', '水饺', '面点', '休闲', '馄饨', '预制食材', '火锅料', '粽子'];
const reportCategoryRanks = new Map(reportCategoryOrder.map((name, index) => [name, index]));

function reportCategoryRank(level: DashboardTabTable['rows'][number]['level']) {
  const category = String(level ?? '').trim();
  return (
    reportCategoryRanks.get(category === '饺子' ? '水饺' : category) ?? reportCategoryOrder.length
  );
}

const FEATURED_INVENTORY_REPORT_PROMPT = '生成全国库存分析报告';
function readFailureText(value: unknown) {
  return (
    <>
      <QueryErrors errors={[queryErrorText(value)]} scope="inventory-aqkc-detail" />
      暂无数据。
    </>
  );
}

const roleConfig: Record<RoleKey, { name: string; quick: string[] }> = {
  platform: {
    name: '基地安全库存 Agent',
    quick: [
      FEATURED_INVENTORY_REPORT_PROMPT,
      '全国哪些基地库存高于目标？',
      '华东基地库存差额是多少？',
      '哪些SKU货龄风险最高？',
      '近30日周转最慢的品类有哪些？',
      '目前有哪些大库存需要处理？',
    ],
  },
  base: {
    name: '基地计划员',
    quick: [
      '郑州基地哪些SKU库存高于目标？',
      '郑州基地有哪些缺货风险？',
      '哪些品类货龄风险最高？',
      '近30日周转最慢的SKU有哪些？',
      '郑州基地目标库存差额是多少？',
      '帮我生成郑州基地库存日报',
    ],
  },
  supply: {
    name: '执行协同人员',
    quick: [
      '目前有哪些待反馈的协同事项？',
      '哪些协同事项已经逾期？',
      '哪些大库存事项需要优先处理？',
      '本周有哪些事项即将到期？',
      '帮我汇总当前协同进度',
      '输出待处理协同事项清单',
    ],
  },
};

export function InventoryOperationsWorkbench({
  readRevision = 0,
  freezeOperations,
  readSapStatus,
  sapCatalog,
  changeSapStatus,
}: {
  readRevision?: number;
  freezeOperations?: FreezeOperations;
  readSapStatus?: ReadSapStatus;
  sapCatalog?: SapCatalog;
  changeSapStatus?: ChangeSapStatus;
} = {}) {
  const restoredView = useRef<Record<string, unknown> | null>(null);
  const restorePhase = useRef(0);
  const [selectedBoardTab, setActiveBoardTab] = useState<BoardTabName>('基地结构');
  const [grant, setGrant] = useState<{ catalog: SapCatalog; revision: number } | null>(null);
  useEffect(() => {
    if (!sapCatalog || freezeOperations) return;
    const controller = new AbortController();
    const check = async () => {
      try {
        const result = await sapCatalog(controller.signal);
        if (controller.signal.aborted) return;
        if (result.visible === true) {
          setGrant({ catalog: sapCatalog, revision: readRevision });
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      setGrant(null);
      setActiveBoardTab((current) => (current === '周转天数冻结产品' ? '基地结构' : current));
    };
    void check();
    return () => controller.abort();
  }, [sapCatalog, freezeOperations, readRevision]);
  const canViewFreeze = Boolean(
    freezeOperations || (grant && grant.catalog === sapCatalog && grant.revision === readRevision),
  );
  const boardTabs = useMemo(
    () => (canViewFreeze ? allBoardTabs : allBoardTabs.filter((tab) => tab !== '周转天数冻结产品')),
    [canViewFreeze],
  );
  const activeBoardTab = boardTabs.includes(selectedBoardTab) ? selectedBoardTab : '基地结构';
  const role: RoleKey = 'platform';
  const [pathSelection, setPathSelection] = useState<string[] | null>(null);
  const [expandedBaseDetail, setExpandedBaseDetail] = useState<ExpandedBaseDetail | null>(null);
  const [expandedCategoryDetail, setExpandedCategoryDetail] =
    useState<ExpandedCategoryDetail | null>(null);
  const [expandedSkuDetail, setExpandedSkuDetail] = useState<ExpandedSkuDetail | null>(null);
  const [dashboardWorkspace, setDashboardWorkspaceState] = useState<WorkspaceState | null>(null);
  const [scopedOverview, setScopedOverview] = useState<{
    key: string;
    workspace: WorkspaceState | null;
    error: string | null;
  } | null>(null);
  const [stockRevision, refreshStock] = useState(0);
  const [refreshWarning, setRefreshWarning] = useState('');
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardPending, setDashboardPending] = useState<DashboardPendingRead | null>('overview');
  const [scopedPending, setScopedPending] = useState<{
    key: string;
    read: DashboardPendingRead;
  } | null>(null);
  const [dashboardTabs, setDashboardTabs] = useState<Partial<DashboardTabs> | null>(null);
  const [dashboardTabsError, setDashboardTabsError] = useState<string | null>(null);
  const [dashboardTabsLoading, setDashboardTabsLoading] = useState<DashboardTabName | null>(null);
  const boardRef = useRef<HTMLElement>(null);
  const dashboardTabRequestsRef = useRef(new Map<string, Promise<void>>());
  const dashboardTabControllersRef = useRef(new Map<string, AbortController>());
  const dashboardTabLoadedGroupsRef = useRef(new Set<string>());
  const dashboardTabInteractiveGroupsRef = useRef(new Set<string>());
  const baseDetailRequestRef = useRef(0);
  const categoryDetailRequestRef = useRef(0);
  const hierarchySkuRequestRef = useRef(0);
  const _activeRole = roleConfig[role];

  const basePaths = useMemo(
    () => workbenchBasePaths(dashboardWorkspace?.table.rows ?? []),
    [dashboardWorkspace],
  );
  const paths = useMemo(
    () => selectedWorkbenchPaths(basePaths, pathSelection),
    [basePaths, pathSelection],
  );
  const closeDetails = () => {
    restoredView.current = null;
    baseDetailRequestRef.current += 1;
    categoryDetailRequestRef.current += 1;
    hierarchySkuRequestRef.current += 1;
    setExpandedBaseDetail(null);
    setExpandedCategoryDetail(null);
    setExpandedSkuDetail(null);
    removeContextPart('stockDetail');
  };
  const selectPaths = (selection: string[]) => {
    restoredView.current = null;
    closeDetails();
    for (const requestKey of dashboardTabLoadedGroupsRef.current) {
      if (requestKey.startsWith('safety-stock:'))
        dashboardTabLoadedGroupsRef.current.delete(requestKey);
    }
    for (const [requestKey, controller] of dashboardTabControllersRef.current) {
      if (!requestKey.startsWith('safety-stock:')) continue;
      controller.abort();
      dashboardTabControllersRef.current.delete(requestKey);
      dashboardTabRequestsRef.current.delete(requestKey);
      dashboardTabInteractiveGroupsRef.current.delete(requestKey);
    }
    setDashboardTabs((current) => {
      if (!current) return current;
      const { 品类结构: _removedCategory, ...remaining } = current;
      return remaining;
    });
    setScopedOverview(null);
    setPathSelection(selection);
  };
  usePageFilter(
    {
      allowedFields: ['bases', 'tab'],
      loading: dashboardLoading,
      bases: basePaths,
      selectedBases: paths,
      tabs: boardTabs,
      tab: activeBoardTab,
    },
    (args) => {
      if (args.bases !== undefined) selectPaths(args.bases);
      else closeDetails();
      if (args.tab !== undefined) setActiveBoardTab(args.tab);
    },
  );
  const realBoardTable = dashboardWorkspace
    ? {
        columns: dashboardWorkspace.table.columns,
        headers: dashboardWorkspace.table.columns.map((column) => column.label),
        rows: dashboardWorkspace.table.rows.map((row) => ({
          id: String(row.level ?? row.base ?? row.name ?? JSON.stringify(row)),
          cells: dashboardWorkspace.table.columns.map((column) => String(row[column.key] ?? '-')),
          tone: String(row.warningTone ?? 'neutral'),
          metrics: row,
        })),
      }
    : null;
  const activeTabTable = isDrillTab(activeBoardTab) ? dashboardTabs?.[activeBoardTab] : null;
  const activeTable =
    activeBoardTab === '基地结构'
      ? realBoardTable
      : activeTabTable
        ? {
            columns: activeTabTable.columns,
            headers: activeTabTable.columns.map((column) => column.label),
            rows: (activeBoardTab === '品类结构'
              ? activeTabTable.rows
                  .slice()
                  .sort((a, b) => reportCategoryRank(a.level) - reportCategoryRank(b.level))
              : activeTabTable.rows
            ).map((row, index) => ({
              id: String(row.level ?? index),
              cells: activeTabTable.columns.map((column) => String(row[column.key] ?? '-')),
              tone: 'neutral',
              metrics: row,
            })),
          }
        : null;
  const activeTabLoading = isDrillTab(activeBoardTab) && dashboardTabsLoading === activeBoardTab;
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const previous = dashboardWorkspace;
    setDashboardLoading(previous === null);
    setDashboardPending('overview');
    setDashboardError(null);
    setRefreshWarning('');
    dashboardTabControllersRef.current.forEach((tabController) => tabController.abort());
    dashboardTabControllersRef.current.clear();
    dashboardTabRequestsRef.current.clear();
    setDashboardTabs(null);
    const progress = (event: Event) => {
      if (!active || controller.signal.aborted || !(event instanceof CustomEvent)) return;
      const onlyOver60 = event.detail?.pending === 'over60-skus';
      if (event.detail?.bases !== undefined || (previous && !onlyOver60)) return;
      const workspace = normalizeWorkspaceState(event.detail?.workspace);
      if (workspace) {
        setDashboardWorkspaceState(workspace);
        setDashboardLoading(false);
        if (onlyOver60) setDashboardPending('over60-skus');
      }
    };
    window.addEventListener('aqkc-dashboard-progress', progress);
    call('access', {}, { signal: controller.signal })
      .then(() => {
        if (!active || controller.signal.aborted) return null;
        return loadInitialDashboardPayload(controller.signal);
      })
      .then((payload) => {
        if (!active || controller.signal.aborted) return;
        const workspace = normalizeWorkspaceState(payload?.workspace);
        if (!workspace) throw new Error('数据暂时无法展示，请刷新后重试。');
        setDashboardWorkspaceState(workspace);
        setDashboardError(null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (previous && isInventoryTransportFailure(error)) {
          setRefreshWarning('刷新暂未成功，继续显示上一次读取的库存快照。');
          return;
        }
        setDashboardWorkspaceState(null);
        setScopedOverview(null);
        setDashboardError(
          sanitizeUserVisibleCopy(
            error instanceof Error ? error.message : '库存数据加载失败，请稍后重试。',
          ),
        );
      })
      .finally(() => {
        if (active) {
          setDashboardLoading(false);
          setDashboardPending(null);
        }
      });
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener('aqkc-dashboard-progress', progress);
    };
  }, [readRevision, stockRevision]);
  const loadDashboardTab = useCallback(
    (requestedTab: DashboardTabName, interactive: boolean) => {
      if (!paths.length) return Promise.resolve();
      const group = dashboardTabFetchGroup(requestedTab);
      const baseScope =
        requestedTab === '品类结构'
          ? paths.map((path) => path.replace(/基地$/u, '')).join(',')
          : '';
      const requestKey = `${group}:${baseScope || 'all'}`;
      if (dashboardTabLoadedGroupsRef.current.has(requestKey)) return Promise.resolve();

      if (interactive) {
        dashboardTabInteractiveGroupsRef.current.add(requestKey);
        setDashboardTabsLoading(requestedTab);
        setDashboardTabsError(null);
      }

      const pendingRequest = dashboardTabRequestsRef.current.get(requestKey);
      if (pendingRequest) return pendingRequest;

      const controller = new AbortController();
      dashboardTabControllersRef.current.set(requestKey, controller);
      const query = new URLSearchParams({ tab: requestedTab });
      if (baseScope) query.set('base', baseScope);
      const request = fetch(withAppBasePath(`/api/inventory/dashboard-tabs?${query.toString()}`), {
        signal: controller.signal,
        headers: { 'X-Client-Request-Id': createRuntimeId('workbench-tabs') },
      })
        .then(async (response) => {
          const payload = (await response.json().catch(() => null)) as {
            tabs?: Partial<DashboardTabs>;
            error?: unknown;
          } | null;
          controller.signal.throwIfAborted();
          const nextTabs: Partial<DashboardTabs> = {};
          for (const tabName of dashboardTabResultNames(requestedTab)) {
            const table = payload?.tabs?.[tabName];
            if (table) nextTabs[tabName] = table;
          }
          if (!response.ok || !nextTabs[requestedTab]) {
            throw new Error(
              sanitizeUserVisibleCopy(
                typeof payload?.error === 'string' ? payload.error : '页面加载失败，请稍后重试。',
              ),
            );
          }
          setDashboardTabs((current) => ({ ...current, ...nextTabs }));
          dashboardTabLoadedGroupsRef.current.add(requestKey);
          setDashboardTabsError(null);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (dashboardTabInteractiveGroupsRef.current.has(requestKey)) {
            setDashboardTabsError(
              sanitizeUserVisibleCopy(
                error instanceof Error ? error.message : '页面加载失败，请稍后重试。',
              ),
            );
          }
        })
        .finally(() => {
          if (dashboardTabControllersRef.current.get(requestKey) !== controller) return;
          dashboardTabRequestsRef.current.delete(requestKey);
          dashboardTabControllersRef.current.delete(requestKey);
          dashboardTabInteractiveGroupsRef.current.delete(requestKey);
          if (!controller.signal.aborted) {
            setDashboardTabsLoading((current) =>
              current && dashboardTabFetchGroup(current) === group ? null : current,
            );
          }
        });
      dashboardTabRequestsRef.current.set(requestKey, request);
      return request;
    },
    [paths],
  );
  useEffect(() => {
    if (!isDrillTab(activeBoardTab) || dashboardTabs?.[activeBoardTab]) return;
    void loadDashboardTab(activeBoardTab, true);
  }, [activeBoardTab, dashboardTabs, loadDashboardTab]);
  useEffect(
    () => () => {
      for (const controller of dashboardTabControllersRef.current.values()) controller.abort();
      dashboardTabControllersRef.current.clear();
      dashboardTabRequestsRef.current.clear();
    },
    [],
  );
  const toggleBaseDetail = useCallback(
    async (base: string, tab: DashboardTabName, forceOpen = false) => {
      if (!forceOpen) restoredView.current = null;
      categoryDetailRequestRef.current += 1;
      hierarchySkuRequestRef.current += 1;
      setExpandedCategoryDetail(null);
      setExpandedSkuDetail(null);
      if (!forceOpen && expandedBaseDetail?.base === base && expandedBaseDetail.tab === tab) {
        baseDetailRequestRef.current += 1;
        setExpandedBaseDetail(null);
        return;
      }
      const requestSequence = ++baseDetailRequestRef.current;
      setExpandedBaseDetail({
        base,
        tab,
        table: null,
        loading: true,
        error: null,
      });
      try {
        const response = await fetch(
          withAppBasePath(
            `/api/inventory/dashboard-tabs?base=${encodeURIComponent(base)}&tab=${encodeURIComponent(tab)}`,
          ),
          {
            headers: { 'X-Client-Request-Id': createRuntimeId('base-detail') },
          },
        );
        const payload = (await response.json().catch(() => null)) as {
          tabs?: Partial<DashboardTabs>;
          error?: unknown;
        } | null;
        if (requestSequence !== baseDetailRequestRef.current) return;
        if (!response.ok) {
          throw new Error(
            sanitizeUserVisibleCopy(
              typeof payload?.error === 'string' ? payload.error : '详细数据加载失败，请稍后重试。',
            ),
          );
        }
        setExpandedBaseDetail({
          base,
          tab,
          table: payload?.tabs?.[tab] ?? null,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (requestSequence !== baseDetailRequestRef.current) return;
        setExpandedBaseDetail({
          base,
          tab,
          table: null,
          loading: false,
          error: sanitizeUserVisibleCopy(
            error instanceof Error ? error.message : '详细数据加载失败，请稍后重试。',
          ),
        });
      }
    },
    [expandedBaseDetail?.base, expandedBaseDetail?.tab],
  );
  const toggleCategoryDetail = useCallback(
    async (category: string, restoring = false) => {
      if (!restoring) restoredView.current = null;
      baseDetailRequestRef.current += 1;
      hierarchySkuRequestRef.current += 1;
      setExpandedBaseDetail(null);
      setExpandedSkuDetail(null);
      if (expandedCategoryDetail?.category === category) {
        categoryDetailRequestRef.current += 1;
        setExpandedCategoryDetail(null);
        return;
      }
      const requestSequence = ++categoryDetailRequestRef.current;
      setExpandedCategoryDetail({
        category,
        table: null,
        loading: true,
        error: null,
      });
      try {
        const query = new URLSearchParams({
          category,
          tab: '品类结构',
          level: 'base',
        });
        if (paths.length > 0) {
          query.set('base', paths.map((path) => path.replace(/基地$/u, '')).join(','));
        }
        const response = await fetch(
          withAppBasePath(`/api/inventory/dashboard-tabs?${query.toString()}`),
          {
            headers: {
              'X-Client-Request-Id': createRuntimeId('category-detail'),
            },
          },
        );
        const payload = (await response.json().catch(() => null)) as {
          tabs?: Partial<DashboardTabs>;
          error?: unknown;
        } | null;
        if (requestSequence !== categoryDetailRequestRef.current) return;
        if (!response.ok) {
          throw new Error(
            sanitizeUserVisibleCopy(
              typeof payload?.error === 'string'
                ? payload.error
                : '基地库存数据暂不可用，请稍后重试。',
            ),
          );
        }
        setExpandedCategoryDetail({
          category,
          table: payload?.tabs?.['品类结构'] ?? null,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (requestSequence !== categoryDetailRequestRef.current) return;
        setExpandedCategoryDetail({
          category,
          table: null,
          loading: false,
          error: sanitizeUserVisibleCopy(
            error instanceof Error ? error.message : '基地库存数据暂不可用，请稍后重试。',
          ),
        });
      }
    },
    [expandedCategoryDetail?.category, paths],
  );
  const toggleHierarchySkuDetail = useCallback(
    async (
      tab: DashboardTabName,
      base: string,
      category: string,
      focusMaterial?: string,
      restoring = false,
    ) => {
      if (!restoring) restoredView.current = null;
      const matchesCurrent =
        expandedSkuDetail?.tab === tab &&
        expandedSkuDetail.base === base &&
        expandedSkuDetail.category === category;
      if (matchesCurrent && !focusMaterial) {
        hierarchySkuRequestRef.current += 1;
        setExpandedSkuDetail(null);
        return;
      }
      const requestSequence = ++hierarchySkuRequestRef.current;
      if (usesConfiguredSql()) {
        setExpandedSkuDetail({
          focusMaterial,
          base,
          category,
          tab,
          table: null,
          loading: false,
          error: null,
        });
        return;
      }
      setExpandedSkuDetail({
        focusMaterial,
        base,
        category,
        tab,
        table: null,
        loading: true,
        error: null,
      });
      try {
        const response = await fetch(
          withAppBasePath(
            `/api/inventory/dashboard-tabs?base=${encodeURIComponent(base)}&category=${encodeURIComponent(category)}&tab=${encodeURIComponent(tab)}`,
          ),
          {
            headers: {
              'X-Client-Request-Id': createRuntimeId('hierarchy-sku-detail'),
            },
          },
        );
        const payload = (await response.json().catch(() => null)) as {
          tabs?: Partial<DashboardTabs>;
          error?: unknown;
        } | null;
        if (requestSequence !== hierarchySkuRequestRef.current) return;
        if (!response.ok) {
          throw new Error(
            sanitizeUserVisibleCopy(
              typeof payload?.error === 'string' ? payload.error : 'SKU 数据暂不可用，请稍后重试。',
            ),
          );
        }
        setExpandedSkuDetail({
          focusMaterial,
          base,
          category,
          tab,
          table: payload?.tabs?.[tab] ?? null,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (requestSequence !== hierarchySkuRequestRef.current) return;
        setExpandedSkuDetail({
          focusMaterial,
          base,
          category,
          tab,
          table: null,
          loading: false,
          error: sanitizeUserVisibleCopy(
            error instanceof Error ? error.message : 'SKU 数据暂不可用，请稍后重试。',
          ),
        });
      }
    },
    [expandedSkuDetail?.base, expandedSkuDetail?.category, expandedSkuDetail?.tab],
  );
  const togglePath = (path: string) => {
    selectPaths(toggleWorkbenchPath(basePaths, paths, path));
    setActiveBoardTab('基地结构');
  };
  useEffect(() => {
    const apply = (value: Record<string, unknown>) => {
      if (!Object.hasOwn(value, 'activeBoardTab')) return;
      closeDetails();
      setActiveBoardTab(
        allBoardTabs.includes(value.activeBoardTab as BoardTabName)
          ? (value.activeBoardTab as BoardTabName)
          : '基地结构',
      );
      setPathSelection(
        Array.isArray(value.pathSelection)
          ? value.pathSelection.filter((path): path is string => typeof path === 'string')
          : null,
      );
      restoredView.current = value;
      restorePhase.current = 0;
    };
    const stop = aqkcView.subscribe(apply);
    apply(aqkcView.get());
    return () => {
      stop();
    };
  }, []);
  useEffect(() => {
    const intent = restoredView.current;
    if (!intent || dashboardLoading || !dashboardWorkspace) return;
    const base = typeof intent.expandedBaseId === 'string' ? intent.expandedBaseId : undefined;
    const category =
      typeof intent.expandedCategoryId === 'string' ? intent.expandedCategoryId : undefined;
    const tab: DashboardTabName = intent.detailTab === '货龄结构' ? '货龄结构' : '品类结构';
    const baseVisible = !!base && basePaths.some((path) => path === base || path === base + '基地');
    if (restorePhase.current === 0) {
      if (activeBoardTab === '品类结构' && category) {
        const table = dashboardTabs?.品类结构;
        if (!table) return;
        if (!table.rows.some((row) => String(row.level ?? '') === category)) {
          restoredView.current = null;
          return;
        }
        restorePhase.current = 1;
        void toggleCategoryDetail(category, true);
        return;
      }
      if (baseVisible) {
        restorePhase.current = 1;
        void toggleBaseDetail(base!, tab, true);
        return;
      }
      restoredView.current = null;
      return;
    }
    if (restorePhase.current === 1) {
      const parentDetail =
        activeBoardTab === '品类结构' ? expandedCategoryDetail : expandedBaseDetail;
      if (parentDetail?.error) {
        restoredView.current = null;
        return;
      }
      if (!intent.skuExpanded) {
        restoredView.current = null;
        return;
      }
      const table =
        activeBoardTab === '品类结构' ? expandedCategoryDetail?.table : expandedBaseDetail?.table;
      if (!table) return;
      const childVisible =
        activeBoardTab === '品类结构'
          ? baseVisible && table.rows.some((row) => String(row.level ?? '') === base)
          : !!category && table.rows.some((row) => String(row.level ?? '') === category);
      if (!childVisible || !base || !category) {
        restoredView.current = null;
        return;
      }
      restorePhase.current = 2;
      void toggleHierarchySkuDetail(tab, base, category, undefined, true);
      return;
    }
    if (restorePhase.current === 2 && expandedSkuDetail?.error) {
      restoredView.current = null;
      return;
    }
    if (restorePhase.current === 2 && expandedSkuDetail?.table) {
      const focus = typeof intent.expandedSkuId === 'string' ? intent.expandedSkuId : undefined;
      if (
        focus &&
        expandedSkuDetail.table.rows.some(
          (row) => String(row.level ?? row.materialCode ?? row.sku ?? '').split(/\s/)[0] === focus,
        )
      )
        setExpandedSkuDetail((current) => (current ? { ...current, focusMaterial: focus } : null));
      restoredView.current = null;
    }
  }, [
    dashboardLoading,
    dashboardWorkspace,
    dashboardTabs,
    basePaths,
    activeBoardTab,
    expandedBaseDetail,
    expandedCategoryDetail,
    expandedSkuDetail,
    toggleBaseDetail,
    toggleCategoryDetail,
    toggleHierarchySkuDetail,
  ]);
  useEffect(() => {
    if (restoredView.current) return;
    aqkcView.update({
      activeBoardTab,
      pathSelection,
      expandedBaseId: expandedBaseDetail?.base ?? expandedSkuDetail?.base ?? null,
      expandedCategoryId: expandedCategoryDetail?.category ?? expandedSkuDetail?.category ?? null,
      expandedSkuId: expandedSkuDetail?.focusMaterial ?? null,
      skuExpanded: !!expandedSkuDetail,
      detailTab: expandedSkuDetail?.tab ?? expandedBaseDetail?.tab ?? '品类结构',
    });
  }, [
    activeBoardTab,
    pathSelection,
    expandedBaseDetail?.base,
    expandedBaseDetail?.tab,
    expandedCategoryDetail?.category,
    expandedSkuDetail?.base,
    expandedSkuDetail?.category,
    expandedSkuDetail?.tab,
    expandedSkuDetail?.focusMaterial,
  ]);
  const allBasesSelected = basePaths.length > 0 && paths.length === basePaths.length;
  const selectedPathKeys = allBasesSelected ? [ALL_VISIBLE_BASES, ...paths] : paths;
  const pathTitle = dashboardLoading
    ? '基地加载中'
    : basePaths.length === 0
      ? '暂无可见基地'
      : paths.length === 0
        ? '未选择基地'
        : paths.length === 1
          ? paths[0]
          : allBasesSelected
            ? '全部可见基地'
            : `${paths.length}个基地`;
  const overviewKey = paths.join(',');
  const hasDashboardWorkspace = dashboardWorkspace !== null;
  const overviewWorkspace = allBasesSelected
    ? dashboardWorkspace
    : scopedOverview?.key === overviewKey
      ? scopedOverview.workspace
      : null;
  const overviewError =
    !allBasesSelected && scopedOverview?.key === overviewKey ? scopedOverview.error : null;
  const overviewLoading = paths.length > 0 && !overviewWorkspace && !overviewError;
  const pendingOverviewRead = allBasesSelected
    ? dashboardPending
    : scopedPending?.key === overviewKey
      ? scopedPending.read
      : null;
  const overviewPending = pendingOverviewRead !== null;
  const overviewMetricsPending = pendingOverviewRead === 'overview';
  const over60Pending = pendingOverviewRead === 'over60-skus';
  const baseStructurePending = dashboardPending === 'overview';
  const overviewReadErrors = overviewWorkspace?.workbench?.readErrors;
  const overviewReadFailure = overviewReadErrors?.length
    ? `${[...new Set(overviewReadErrors.map((error) => error.split('：', 1)[0]))].join('、')}读取失败，请点击「刷新数据」重试。`
    : null;
  const modelInsight = useDashboardInsight(
    {
      scope: overviewKey,

      evidence: overviewWorkspace?.workbench?.inventoryInsight
        ? { ...overviewWorkspace.workbench.inventoryInsight, text: undefined }
        : null,
      cards: overviewWorkspace?.workbench?.cards,
      rows: overviewWorkspace?.table.rows,
      currentOrders: overviewWorkspace?.workbench?.currentOrders,
      orderMetricScopes: currentOrderMetricScopes,
      version: overviewWorkspace?.versionSummary,
    },
    !!overviewWorkspace &&
      paths.length > 0 &&
      !dashboardLoading &&
      !overviewPending &&
      !overviewLoading &&
      !overviewError &&
      !dashboardError &&
      !overviewReadFailure,
  );
  const insightAnswer = modelInsight.status === 'ready' ? modelInsight.answer : undefined;
  useEffect(() => {
    updateContext('dashboardAIInsight', {
      scope: overviewKey,
      status: modelInsight.status,
      text: insightAnswer,
      source: 'model',
    });
  }, [overviewKey, modelInsight.status, insightAnswer]);
  useEffect(() => {
    const tabError = isDrillTab(activeBoardTab) && !activeTabTable ? dashboardTabsError : null;
    const tabPending =
      paths.length > 0 &&
      isDrillTab(activeBoardTab) &&
      (!activeTabTable || activeTabLoading) &&
      !tabError;
    const state =
      dashboardLoading || overviewLoading || overviewPending || tabPending
        ? 'loading'
        : dashboardError || overviewError || overviewReadFailure || tabError
          ? 'error'
          : overviewWorkspace
            ? 'ready'
            : 'empty';
    updateContext('queryState', {
      state,
      scope: overviewKey,
      message:
        dashboardError ??
        overviewError ??
        overviewReadFailure ??
        tabError ??
        (state === 'loading'
          ? '正在查询基地库存'
          : state === 'empty'
            ? '当前范围没有可显示数据'
            : undefined),
    });
    updateContext('stockOverview', {
      scope: overviewKey,
      state,
      kpis: state === 'ready' ? overviewWorkspace?.kpis : undefined,
      rows: state === 'ready' ? overviewWorkspace?.table.rows : undefined,
      cards: state === 'ready' ? overviewWorkspace?.workbench?.cards : undefined,
      currentOrders: state === 'ready' ? overviewWorkspace?.workbench?.currentOrders : undefined,
      orderMetricScopes: state === 'ready' ? currentOrderMetricScopes : undefined,
      version: state === 'ready' ? overviewWorkspace?.versionSummary : undefined,
      sources:
        state === 'ready' ? overviewWorkspace?.workbench?.inventoryInsight?.sources : undefined,
      comparisonBasis:
        state === 'ready'
          ? '卡片、基地行与问数沿用上述目标月份、版本、库存快照及基地范围。库存差额仅汇总库存与目标均有效的基地SKU；目标缺失不作零，真实零目标保留。全范围库存减已知目标是另一口径，不能替代卡片差额。'
          : undefined,
    });
    updateContext('inventoryInsight', {
      scope: overviewKey,
      status: state,
      analysis: state === 'ready' ? overviewWorkspace?.workbench?.overallAnalysis : undefined,
      evidence: state === 'ready' ? overviewWorkspace?.workbench?.inventoryInsight : undefined,
    });
    return reportElements(
      'stock',
      state === 'ready' && activeBoardTab === '基地结构'
        ? (overviewWorkspace?.table.rows ?? []).map((row, index) => ({
            id: `stock:${row.level ?? row.base ?? index}`,
            role: 'row',
            label: String(row.level ?? row.base ?? index),
            value: `当前库存：${row.current ?? '-'}；目标库存：${row.target ?? '-'}`,
          }))
        : [],
      undefined,
    );
  }, [
    dashboardLoading,
    dashboardError,
    overviewKey,
    overviewWorkspace,
    overviewLoading,
    overviewPending,
    overviewError,
    overviewReadFailure,
    activeBoardTab,
    activeTabTable,
    activeTabLoading,
    dashboardTabsError,
  ]);
  useEffect(() => {
    if (!hasDashboardWorkspace || allBasesSelected || !overviewKey) return;
    const controller = new AbortController();
    const previous = scopedOverview?.key === overviewKey ? scopedOverview.workspace : null;
    setScopedPending({ key: overviewKey, read: 'overview' });
    const selectedPaths = overviewKey.split(',');
    const selectedBases = selectedPaths.map((path) => path.replace(/基地$/u, '')).sort();
    let active = true;
    const progress = (event: Event) => {
      if (!active || controller.signal.aborted || !(event instanceof CustomEvent)) return;
      const bases = event.detail?.bases;
      if (
        !Array.isArray(bases) ||
        JSON.stringify([...bases].sort()) !== JSON.stringify(selectedBases)
      )
        return;
      const onlyOver60 = event.detail?.pending === 'over60-skus';
      const workspace = normalizeWorkspaceState(event.detail?.workspace);
      if (workspace && (!previous || onlyOver60)) {
        setScopedOverview({ key: overviewKey, workspace, error: null });
        if (onlyOver60) setScopedPending({ key: overviewKey, read: 'over60-skus' });
      }
    };
    window.addEventListener('aqkc-dashboard-progress', progress);
    loadSelectedDashboardPayload(selectedPaths, controller.signal)
      .then((payload) => {
        if (!active) return;
        const workspace = normalizeWorkspaceState(payload.workspace);
        if (!workspace) throw new Error('所选基地指标暂时无法展示，请重试。');
        setScopedOverview({ key: overviewKey, workspace, error: null });
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (previous && isInventoryTransportFailure(error)) {
          setRefreshWarning('刷新暂未成功，继续显示上一次读取的库存快照。');
          return;
        }
        setScopedOverview({
          key: overviewKey,
          workspace: null,
          error: sanitizeUserVisibleCopy(
            error instanceof Error ? error.message : '所选基地指标加载失败，请重试。',
          ),
        });
      })
      .finally(() => {
        if (active) setScopedPending((pending) => (pending?.key === overviewKey ? null : pending));
      });
    return () => {
      active = false;
      controller.abort();
      setScopedPending((pending) => (pending?.key === overviewKey ? null : pending));
      window.removeEventListener('aqkc-dashboard-progress', progress);
    };
  }, [allBasesSelected, hasDashboardWorkspace, overviewKey, readRevision, stockRevision]);
  const stockSnapshots =
    overviewWorkspace?.workbench?.inventoryInsight?.sources?.inventorySnapshots ?? [];
  const displayedDay = stockSnapshots.length === 1 ? stockSnapshots[0] : '';
  useEffect(() => {
    if (dashboardLoading || overviewLoading || refreshWarning || dashboardError || overviewError)
      return;
    return watchInventoryBatch(sqlConfiguration, 'summary.snapshot', displayedDay, () => {
      window.dispatchEvent(new Event('light-refresh'));
      refreshStock((n) => n + 1);
    });
  }, [
    displayedDay,
    dashboardLoading,
    overviewLoading,
    refreshWarning,
    dashboardError,
    overviewError,
  ]);
  return (
    <div className={styles.shell}>
      <section ref={boardRef} className={styles.boardPanel} aria-label="业务看板">
        <BusinessToolbar
          filters={
            <>
              <Dropdown
                trigger="click"
                position="bl"
                droplist={
                  <Menu
                    className={styles.objectMenu}
                    selectedKeys={selectedPathKeys}
                    onClickMenuItem={(key) => togglePath(String(key))}
                  >
                    {[ALL_VISIBLE_BASES, ...basePaths].map((path) => {
                      const checked = selectedPathKeys.includes(path);
                      return (
                        <Menu.Item key={path}>
                          <span className={styles.objectOption}>
                            <span
                              className={`${styles.objectCheckbox} ${checked ? styles.objectCheckboxChecked : ''}`}
                              aria-hidden="true"
                            >
                              {checked ? '✓' : ''}
                            </span>
                            {path === ALL_VISIBLE_BASES ? '全部可见基地' : path}
                          </span>
                        </Menu.Item>
                      );
                    })}
                  </Menu>
                }
              >
                <Button
                  size="small"
                  disabled={dashboardLoading || basePaths.length === 0}
                  className={styles.objectSelect}
                  aria-label={`切换当前对象，当前为${pathTitle}`}
                >
                  <span>{pathTitle}</span>
                  <IconDown />
                </Button>
              </Dropdown>
              {overviewWorkspace &&
              !dashboardLoading &&
              !overviewLoading &&
              !dashboardError &&
              !overviewError ? (
                <div
                  className={styles.sourceScope}
                  aria-label="当前库存数据口径"
                  title={overviewWorkspace.versionSummary.planScope}
                >
                  <span>目标月份：{overviewWorkspace.versionSummary.targetMonth}</span>
                  <span>版本：{overviewWorkspace.versionSummary.currentVersion}</span>
                  <span title="库存快照取每日 09:00（北京时间）数据">
                    库存快照：
                    {stockSnapshots.length
                      ? stockSnapshots.map((day, index) => (
                          <Fragment key={day}>
                            {index > 0 && '、'}
                            <InventorySnapshotTime day={day} />
                          </Fragment>
                        ))
                      : '未返回'}
                  </span>
                </div>
              ) : undefined}
            </>
          }
          actions={
            <>
              <DailyReportButton
                bases={basePaths.map((base) => base.replace(/基地$/u, ''))}
                initialBase={paths[0]?.replace(/基地$/u, '')}
                onBoard={(risk, base) => {
                  if (base && basePaths.includes(`${base}基地`)) selectPaths([`${base}基地`]);
                  else closeDetails();
                  setActiveBoardTab(risk?.module === 'age' ? '货龄结构' : '基地结构');
                  if (!risk) return;
                  const tab = risk.module === 'age' ? '货龄结构' : '品类结构';
                  void toggleBaseDetail(risk.base, tab, true);
                  if (risk.category)
                    void toggleHierarchySkuDetail(tab, risk.base, risk.category, risk.material);
                }}
                onAsk={(question) => {
                  void askDsh(question, reportContext()).catch((error) =>
                    window.dispatchEvent(
                      new CustomEvent('gea-query-warning', {
                        detail: { message: error.message },
                      }),
                    ),
                  );
                }}
              />
              <Button
                size="small"
                onClick={() => window.dispatchEvent(new Event('gea-page-refresh'))}
                aria-label="刷新库存数据"
              >
                刷新数据
              </Button>
            </>
          }
        />
        <div id="inventory-board-content" className={styles.boardScroll}>
          <FloatingTableScrollbar />
          {refreshWarning && <div role="status">{refreshWarning}</div>}
          <>
            {dashboardLoading || overviewLoading ? (
              <DashboardOverviewSkeleton compact />
            ) : dashboardError || overviewError ? (
              <DataState>
                <QueryErrors
                  errors={[queryErrorText(dashboardError ?? overviewError)]}
                  scope="inventory-aqkc-overview"
                />
                基地库存读取失败，请点击「刷新数据」重试。
              </DataState>
            ) : !paths.length ? (
              <DataState>
                {basePaths.length ? '请选择基地查看指标。' : '暂无可见基地指标。'}
              </DataState>
            ) : overviewWorkspace ? (
              <>
                <div
                  className={styles.kpiGrid}
                  data-overview-cards="aqkc"
                  aria-busy={overviewMetricsPending}
                >
                  {(
                    overviewWorkspace.workbench?.cards ??
                    overviewWorkspace.kpis.map((item) => ({
                      title: item.label,
                      value: item.value,
                      tone: item.tone === 'negative' ? ('red' as const) : ('neutral' as const),
                      helpers: [{ label: '变化', value: item.delta }],
                    }))
                  ).map((card) => (
                    <Kpi
                      key={card.title}
                      title={card.title}
                      value={overviewMetricsPending && card.value === '-' ? '加载中' : card.value}
                      tone={card.tone}
                      helpers={card.helpers.map((item) => ({
                        ...item,
                        value:
                          item.value === '-' &&
                          (overviewMetricsPending || (over60Pending && item.label === '超龄SKU'))
                            ? '加载中'
                            : item.value,
                      }))}
                      coverage={
                        (card.title === '当前库存' || card.title === '周转天数') &&
                        'coverage' in card &&
                        typeof card.coverage === 'string'
                          ? card.coverage
                          : undefined
                      }
                    />
                  ))}
                </div>
                <QueryErrors errors={overviewReadErrors ?? []} scope="inventory-aqkc-overview" />
                {overviewReadFailure && !overviewPending ? (
                  <p role="status">{overviewReadFailure}</p>
                ) : null}
                <section className={styles.summaryBox} aria-label="AI 洞察">
                  <div className={styles.insightHeading}>
                    <span aria-hidden="true">✦</span>
                    <strong>AI 洞察</strong>
                    <small>库存经营分析</small>
                  </div>
                  <div
                    className={styles.insightSummary}
                    aria-live="polite"
                    aria-busy={modelInsight.status === 'loading'}
                  >
                    {overviewPending ? (
                      <p>库存指标加载完成后生成洞察。</p>
                    ) : overviewReadFailure ? (
                      <p>请刷新数据后查看洞察。</p>
                    ) : modelInsight.status === 'loading' ? (
                      <p>正在生成 AI 洞察…</p>
                    ) : modelInsight.status === 'error' ? (
                      <p>-</p>
                    ) : (
                      insightAnswer
                        ?.split(/\n+/)
                        .filter(Boolean)
                        .map((line, index) => <p key={index}>{line}</p>)
                    )}
                  </div>
                </section>
              </>
            ) : null}
            <div className={styles.boardTabs} role="tablist" aria-label="查看方式">
              {boardTabs.map((tab) => (
                <button
                  type="button"
                  id={`inventory-tab-${tab}`}
                  role="tab"
                  aria-selected={activeBoardTab === tab}
                  tabIndex={activeBoardTab === tab ? 0 : -1}
                  aria-controls="inventory-table-content"
                  aria-busy={tab !== '基地结构' && dashboardTabsLoading === tab}
                  onPointerEnter={() => {
                    if (isDrillTab(tab)) void loadDashboardTab(tab, false);
                  }}
                  onFocus={() => {
                    if (isDrillTab(tab)) void loadDashboardTab(tab, false);
                  }}
                  onKeyDown={(event) =>
                    moveTabFocus(event, boardTabs, activeBoardTab, (nextTab) => {
                      restoredView.current = null;
                      baseDetailRequestRef.current += 1;
                      categoryDetailRequestRef.current += 1;
                      hierarchySkuRequestRef.current += 1;
                      setActiveBoardTab(nextTab);
                      setExpandedBaseDetail(null);
                      setExpandedCategoryDetail(null);
                      setExpandedSkuDetail(null);
                    })
                  }
                  onClick={() => {
                    if (activeBoardTab === tab) return;
                    restoredView.current = null;
                    baseDetailRequestRef.current += 1;
                    categoryDetailRequestRef.current += 1;
                    hierarchySkuRequestRef.current += 1;
                    setActiveBoardTab(tab);
                    setExpandedBaseDetail(null);
                    setExpandedCategoryDetail(null);
                    setExpandedSkuDetail(null);
                  }}
                  className={activeBoardTab === tab ? styles.activeBoardTab : ''}
                  key={tab}
                >
                  {tab}
                </button>
              ))}
            </div>
            <div
              id="inventory-table-content"
              role="tabpanel"
              aria-labelledby={`inventory-tab-${activeBoardTab}`}
              aria-busy={
                activeTabLoading || (activeBoardTab === '基地结构' && baseStructurePending)
              }
            >
              {activeBoardTab === '周转天数冻结产品' ? (
                <FreezeProducts
                  key={JSON.stringify(paths)}
                  bases={paths}
                  scopeLoading={baseStructurePending}
                  scopeError={dashboardError}
                  readRevision={readRevision}
                  operations={freezeOperations}
                  readSapStatus={readSapStatus}
                  sapCatalog={sapCatalog}
                  changeSapStatus={changeSapStatus}
                />
              ) : (
                <>
                  <InventoryListHeading
                    title={activeBoardTab}
                    count={activeTable?.rows.length}
                    path={
                      activeBoardTab === '品类结构'
                        ? '品类 › 基地 › SKU'
                        : activeBoardTab === '基地结构'
                          ? '基地 › 品类 › SKU'
                          : undefined
                    }
                  />
                  {activeTable && (activeBoardTab === '基地结构' || activeTable.rows.length > 0) ? (
                    <div className={styles.tableCard}>
                      <table>
                        <thead>
                          <tr>
                            {activeTable.headers.map((header) => (
                              <th scope="col" key={header}>
                                {header}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {activeTable.rows
                            .filter(
                              (row) =>
                                paths.length > 0 &&
                                (activeBoardTab === '品类结构' ||
                                  paths.some((path) => row.cells[0] === path.replace('基地', ''))),
                            )
                            .map((row) => (
                              <Fragment key={row.id}>
                                <BoardRow
                                  row={
                                    activeBoardTab === '基地结构' && baseStructurePending
                                      ? row.cells.map((value) => (value === '-' ? '加载中' : value))
                                      : row.cells
                                  }
                                  tone={row.tone}
                                  metrics={row.metrics}
                                  expanded={
                                    activeBoardTab === '品类结构'
                                      ? expandedCategoryDetail?.category === row.cells[0]
                                      : expandedBaseDetail?.base === row.cells[0]
                                  }
                                  onSelect={
                                    activeBoardTab === '基地结构'
                                      ? () => void toggleBaseDetail(row.cells[0], '品类结构')
                                      : activeBoardTab === '品类结构'
                                        ? () => void toggleCategoryDetail(row.cells[0])
                                        : () => void toggleBaseDetail(row.cells[0], '货龄结构')
                                  }
                                />
                                {activeBoardTab === '基地结构' &&
                                expandedBaseDetail?.base === row.cells[0] &&
                                expandedBaseDetail.tab === '品类结构' ? (
                                  <BaseCategoryDetail
                                    base={expandedBaseDetail.base}
                                    table={expandedBaseDetail.table}
                                    loading={expandedBaseDetail.loading}
                                    error={expandedBaseDetail.error}
                                    colSpan={activeTable.headers.length}
                                    parentColumns={activeTable.columns}
                                    onSelectCategory={(category) =>
                                      void toggleHierarchySkuDetail(
                                        '品类结构',
                                        row.cells[0],
                                        category,
                                      )
                                    }
                                    skuDetail={
                                      expandedSkuDetail?.base === row.cells[0] &&
                                      expandedSkuDetail.tab === '品类结构'
                                        ? expandedSkuDetail
                                        : null
                                    }
                                  />
                                ) : null}
                                {activeBoardTab === '品类结构' &&
                                expandedCategoryDetail?.category === row.cells[0] ? (
                                  <CategoryBaseDetail
                                    category={expandedCategoryDetail.category}
                                    table={expandedCategoryDetail.table}
                                    loading={expandedCategoryDetail.loading}
                                    error={expandedCategoryDetail.error}
                                    colSpan={activeTable.headers.length}
                                    parentColumns={activeTable.columns}
                                    onSelectBase={(base) =>
                                      void toggleHierarchySkuDetail('品类结构', base, row.cells[0])
                                    }
                                    skuDetail={
                                      expandedSkuDetail?.category === row.cells[0] &&
                                      expandedSkuDetail.tab === '品类结构'
                                        ? expandedSkuDetail
                                        : null
                                    }
                                  />
                                ) : null}
                                {activeBoardTab === '货龄结构' &&
                                expandedBaseDetail?.base === row.cells[0] &&
                                expandedBaseDetail.tab === '货龄结构' ? (
                                  <BaseCategoryDetail
                                    base={expandedBaseDetail.base}
                                    table={expandedBaseDetail.table}
                                    loading={expandedBaseDetail.loading}
                                    error={expandedBaseDetail.error}
                                    colSpan={activeTable.headers.length}
                                    parentColumns={activeTable.columns}
                                    onSelectCategory={(category) =>
                                      void toggleHierarchySkuDetail(
                                        '货龄结构',
                                        row.cells[0],
                                        category,
                                      )
                                    }
                                    skuDetail={
                                      expandedSkuDetail?.base === row.cells[0] &&
                                      expandedSkuDetail.tab === '货龄结构'
                                        ? expandedSkuDetail
                                        : null
                                    }
                                  />
                                ) : null}
                              </Fragment>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  ) : activeBoardTab === '基地结构' ? (
                    dashboardLoading ? (
                      <DashboardTableSkeleton label="基地结构加载中" />
                    ) : (
                      <DataState>
                        {dashboardError ? readFailureText(dashboardError) : '暂无基地结构数据。'}
                      </DataState>
                    )
                  ) : activeTabLoading ? (
                    <DashboardTableSkeleton label={`${activeBoardTab}加载中`} />
                  ) : dashboardTabsError ? (
                    <DataState>{readFailureText(dashboardTabsError)}</DataState>
                  ) : activeTabTable?.notice ? (
                    <DataState>{sanitizeUserVisibleCopy(activeTabTable.notice)}</DataState>
                  ) : (
                    <DataState>暂无数据。</DataState>
                  )}
                </>
              )}
            </div>
          </>
        </div>
      </section>
    </div>
  );
}

function Kpi({
  title,
  tone,
  value,
  helpers,
  coverage,
}: {
  title: string;
  tone: 'neutral' | 'red';
  value: string;
  helpers: { label: string; value: string }[];
  coverage?: string;
}) {
  const formatted = formatInventoryMetricTextParts(title, value);
  const formattedHelpers = helpers.map((item) => {
    const display = formatInventoryMetricTextParts(item.label, item.value);
    return { ...item, value: display.value + display.unit };
  });
  return (
    <article className={styles.kpiCard}>
      <div>
        <span>{title}</span>
        {coverage ? (
          <details className={styles.kpiCoverage}>
            <summary className={`${styles.statusPill} ${styles.green}`}>口径说明</summary>
            <p>{coverage}</p>
          </details>
        ) : (
          <b className={`${styles.statusPill} ${tone === 'red' ? styles.red : styles.green}`}>
            {tone === 'red' ? '需关注' : '当前值'}
          </b>
        )}
      </div>
      <strong
        title={
          title === '基地未备单量'
            ? '日库存快照未备单量的非负有值范围；不含已备单占用，不代表全部当前待发订单'
            : title === '平均货龄'
              ? '按有效批次库存数量加权；批次货龄为库存快照日减生产日。最大货龄见货龄结构明细。'
              : title === '当前订单'
                ? currentOrderMetricScopes.orderQuantity
                : title === '订单满足率'
                  ? '当月考核订单的满足率，按 1 减逐行缺货量合计除以最终需求量合计计算'
                  : undefined
        }
        className={`${styles.kpiValue} ${tone === 'red' ? styles.toneRed : ''}`}
      >
        {formatted.value}
        {formatted.unit ? <small className={styles.kpiUnit}>{formatted.unit}</small> : null}
      </strong>
      <dl>
        {formattedHelpers.slice(0, 2).map((item) => (
          <div key={item.label}>
            <dt>{item.label}</dt>
            <dd
              aria-busy={item.value === '加载中' || undefined}
              title={
                title === '当前订单'
                  ? item.label.includes('占用')
                    ? currentOrderMetricScopes.allocatedQuantity
                    : '同一批未发货完成订单逐订单SKU计算还需满足量，在基地SKU层减一次可用库存并截零，再汇总缺货件数'
                  : title === '基地未备单量'
                    ? item.label === '当前待发总量'
                      ? '当前待发全部阶段尚缺等价来源；不能由快照未备单和占用简单相加'
                      : '日库存快照已备单占用量，仅展示非负有值范围'
                    : title === '订单满足率'
                      ? item.label === '发货量'
                        ? '同一已发货订单池的实际发货总量；满足率分子逐行按订货量封顶后合计'
                        : '当月实际发货量大于0的订单行对应的原订货量，为满足率分母'
                      : undefined
              }
            >
              {item.value.endsWith('（部分）') ? (
                <>
                  <span className={styles.kpiHelperNumber}>{item.value.slice(0, -4)}</span>
                  <small className={styles.kpiHelperNote}>部分数据</small>
                </>
              ) : (
                item.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </article>
  );
}

function boardWarningTone(label: string | undefined, rowTone: string) {
  switch (label) {
    case '缺货':
    case '严重':
    case '红色':
      return 'red';
    case '库存偏低':
    case '库存偏高':
    case '库存低于目标':
    case '库存高于目标':
    case '滞库':
    case '预警':
    case '橙色':
      return 'amber';
    case '无目标':
    case '缺失目标':
      return 'gray';
    case '正常':
    case '健康':
    case '绿色':
      return 'green';
    default:
      if (rowTone === 'red') return 'red';
      if (rowTone === 'amber' || rowTone === 'orange' || label?.startsWith('数据缺失'))
        return 'amber';
      return 'gray';
  }
}

const inventoryStatuses = [
  { key: 'stockNormal', label: '健康', color: '#63aa79' },
  { key: 'stockLow', label: '预警', color: '#d39d35' },
  { key: 'stockHigh', label: '严重', color: '#cf404a' },
  { key: 'stockNoTarget', label: '无目标', color: '#d9dee6' },
];

function InventoryStatusCell({
  row,
  fallback,
}: {
  row: Record<string, string | number>;
  fallback?: ReactNode;
}) {
  const counts = inventoryStatuses.map((status) => ({ ...status, count: Number(row[status.key]) }));
  const total = counts.reduce((sum, status) => sum + status.count, 0);
  if (!Number.isFinite(total) || total <= 0 || counts.some((status) => status.count < 0))
    return <>{fallback ?? '-'}</>;
  const visible = counts.filter((status) => status.count > 0);
  return (
    <div className={styles.stockStatus}>
      <div className={styles.stockStatusBar} aria-hidden="true">
        {visible.map(({ key, count, color }) => (
          <span key={key} style={{ flexGrow: count, backgroundColor: color }} />
        ))}
      </div>
      <div className={styles.stockStatusLabels}>
        {visible.map(({ key, label, count, color }) => (
          <span key={key} title={`${label} ${count} / ${total} 个 SKU`}>
            <i style={{ backgroundColor: color }} aria-hidden="true" />
            {label}{' '}
            {`${((count / total) * 100).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`}
          </span>
        ))}
      </div>
    </div>
  );
}

function BoardRow({
  row,
  tone: rowTone,
  expanded,
  child = false,
  metrics,
  onSelect,
}: {
  row: string[];
  tone: string;
  expanded?: boolean;
  child?: boolean;
  metrics: Record<string, string | number>;
  onSelect?: () => void;
}) {
  const tone = boardWarningTone(row[1], rowTone);
  return (
    <tr
      className={[onSelect && styles.dataRow, child && styles.childRow].filter(Boolean).join(' ')}
      onClick={onSelect}
    >
      {row.map((value, index) => (
        <td
          key={`${row[0]}-${index}`}
          className={
            value.startsWith('+')
              ? styles.negative
              : value.startsWith('-')
                ? styles.positive
                : index === 1 && value === '红色'
                  ? styles.negative
                  : ''
          }
        >
          {index === 0 ? (
            onSelect ? (
              <button
                type="button"
                className={styles.rowAction}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect();
                }}
                aria-expanded={expanded}
                aria-label={child ? `${value}，查看 SKU 详情` : `${value}，查看详情`}
              >
                <span aria-hidden="true" className={styles.disclosureArrow} />
                {value}
              </button>
            ) : (
              <strong>{value}</strong>
            )
          ) : index === 1 ? (
            <InventoryStatusCell
              row={metrics}
              fallback={
                <>
                  {value && value !== '-' && (
                    <span className={`${styles.dot} ${styles[tone]}`} aria-hidden="true" />
                  )}
                  {value}
                </>
              }
            />
          ) : (
            value
          )}
        </td>
      ))}
    </tr>
  );
}

function SkuRiskFilter({
  age,
  risks,
  onChange,
}: {
  age: boolean;
  risks: string[];
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 220, maxHeight: 280 });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const options = age
    ? ['预警', '正常']
    : [...(usesConfiguredSql() ? [] : ['缺货']), '预警', '严重', '无目标', '健康'];
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(Math.max(200, rect.width), window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const desired = (options.length + 1) * 34 + 10;
      const up = below < desired && above > below;
      const maxHeight = Math.max(80, Math.min(280, up ? above : below));
      setPosition({
        left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)),
        top: up ? Math.max(8, rect.top - 7 - Math.min(desired, maxHeight)) : rect.bottom + 7,
        width,
        maxHeight,
      });
    };
    const outside = (event: PointerEvent) => {
      if (
        !trigger.current?.contains(event.target as Node) &&
        !menu.current?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    place();
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [open, age]);
  const choose = (risk: string) => {
    if (!risk) {
      onChange([]);
      if (age) {
        setOpen(false);
        trigger.current?.focus();
      }
    } else if (age) {
      onChange([risk]);
      setOpen(false);
      trigger.current?.focus();
    } else
      onChange(risks.includes(risk) ? risks.filter((value) => value !== risk) : [...risks, risk]);
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.skuRiskTrigger}
        aria-label={age ? '货龄风险' : '库存风险'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <span>风险：{risks.length ? risks.join('、') : '全部'}</span>
        <IconDown />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={age ? '货龄风险筛选' : '库存风险多选'}
            className={styles.skuRiskPopup}
            style={position}
            onKeyDown={(event) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const items = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
              );
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? items.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }}
          >
            {['', ...options].map((risk) => {
              const selected = risk ? risks.includes(risk) : risks.length === 0;
              return (
                <button
                  key={risk || 'all'}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={selected}
                  onClick={() => choose(risk)}
                >
                  <span>{risk || '全部'}</span>
                  <span aria-hidden="true">{selected ? '✓' : ''}</span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}

function InlineSkuDetail({ detail, colSpan }: { detail: ExpandedSkuDetail; colSpan: number }) {
  const age = detail.tab === '货龄结构';
  const remote = usesConfiguredSql();
  const initialRisks = remote ? (age ? [] : ['预警', '严重']) : defaultSkuRisks(age);
  const [risks, setRisks] = useState<string[]>(() => (detail.focusMaterial ? [] : initialRisks));
  const [query, setQuery] = useState(detail.focusMaterial ?? '');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState<SkuSort>();
  const changeRisks = (values: string[]) => {
    setRisks(values);
    setPage(1);
  };
  const [remotePage, setRemotePage] = useState<any>(null);
  const skuTableRef = useRef<HTMLDivElement>(null);
  const previousTableHeight = useRef(0);
  const paginationScope = JSON.stringify([
    detail.base,
    detail.category,
    detail.tab,
    query,
    risks,
    pageSize,
  ]);
  const [remoteTotal, setRemoteTotal] = useState<{ scope: string; count: number } | null>(null);
  const remoteContext = useRef<any>(undefined);
  const [remoteLoading, setRemoteLoading] = useState(remote);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    setRemoteLoading(true);
    setRemoteError(null);
    setRemotePage((prior: any) =>
      prior ? { table: { columns: prior.table?.columns, rows: [] } } : null,
    );

    const timer = setTimeout(
      () => {
        void fetch(withAppBasePath('/api/inventory/sku-page'), {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            readContext: remoteContext.current,
            base: detail.base,
            category: detail.category,
            tab: detail.tab,
            query,
            risks,
            page,
            pageSize,
            sort,
          }),
        })
          .then(async (response) => {
            const value = await response.json();
            if (!response.ok)
              throw Object.assign(Error(value.message || value.error || 'SKU读取失败'), value);
            return value;
          })
          .then((value) => {
            if (!controller.signal.aborted) {
              remoteContext.current = value.readContext;
              setRemotePage(value);
              setRemoteTotal({ scope: paginationScope, count: value.total });
            }
          })
          .catch((error) => {
            if (!controller.signal.aborted) {
              if (error.code === 'QUERY_CONFIG_CHANGED') remoteContext.current = undefined;
              setRemoteError(error.code ? `${error.message}（${error.code}）` : error.message);
            }
          })
          .finally(() => {
            if (!controller.signal.aborted) setRemoteLoading(false);
          });
      },
      query ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [remote, paginationScope, page, sort?.key, sort?.direction]);
  const total = remoteTotal?.scope === paginationScope ? remoteTotal.count : null;
  const table = remote ? remotePage?.table : detail.table;
  const loading = remote ? remoteLoading : detail.loading;
  const error = remote ? remoteError : detail.error;
  const result = remote
    ? {
        rows: table?.rows ?? [],
        total: total ?? 0,
        page,
        pageSize,
        pages: Math.max(1, Math.ceil((total ?? 0) / pageSize)),
      }
    : skuDetailPage(detail.table?.rows ?? [], risks, query, page, pageSize, sort);
  useEffect(() => {
    const group = 'sku-detail';
    const ready = !loading && !error;
    updateContext('stockDetail', {
      base: detail.base,
      category: detail.category,
      tab: detail.tab,
      state: loading ? 'loading' : error ? 'error' : 'ready',
      error,
      query,
      risks,
      page,
      pageSize,
      sort,
      result: ready ? result : undefined,
    });
    const unregister = reportElements(
      group,
      ready
        ? [
            {
              id: `${group}:search`,
              role: 'field',
              label: '物料搜索',
              value: query,
              editable: true,
            },
            ...result.rows.map((row, index) => ({
              id: `${group}:${detail.base}:${String(row.level ?? row.materialCode ?? row.sku ?? index).split(/\s/)[0]}`,
              role: 'row',
              label: String(row.level ?? row.materialCode ?? row.sku ?? index).slice(0, 200),
              value: `当前库存：${row.current ?? '-'}；目标库存：${row.target ?? '-'}`,
            })),
          ]
        : [],
      (args: any) => {
        if (
          args.target !== `${group}:search` ||
          args.kind !== 'setValue' ||
          typeof args.value !== 'string' ||
          args.value.length > 100
        )
          throw Error('不支持的明细操作');
        setQuery(args.value);
        setPage(1);
      },
    );
    return () => {
      unregister();
      removeContextPart('stockDetail');
    };
  }, [detail, query, risks, page, pageSize, sort, remotePage, loading, error]);
  if (loading && !remote) {
    return <TableLoadingRows columns={colSpan} depth={2} label="正在加载 SKU 数据…" />;
  }
  if (error && !remote) {
    return (
      <tr className={styles.skuExpandedRow}>
        <td colSpan={colSpan}>
          <div className={styles.inlineDetailState} role="status">
            {readFailureText(error)}
          </div>
        </td>
      </tr>
    );
  }
  const columns = table?.columns?.filter((column) => age || column.key !== 'skuCount') ?? [];
  return (
    <tr className={styles.skuExpandedRow}>
      <td colSpan={colSpan}>
        <section
          className={styles.skuDetailSection}
          aria-label={`${detail.base}${detail.category} SKU 明细`}
        >
          <div className={styles.skuFilters} aria-label="SKU 明细筛选">
            {(!age || !remote) && <SkuRiskFilter age={age} risks={risks} onChange={changeRisks} />}
            <label>
              SKU
              <input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
                placeholder="编码或名称"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                changeRisks(initialRisks);
                setQuery('');
                setSort(undefined);
              }}
            >
              重置
            </button>
            <span className={styles.skuScope} title={`${detail.base} / ${detail.category}`}>
              {detail.base} / {detail.category} · SKU 明细
            </span>
          </div>
          {result.rows.length || (loading && columns.length > 0) ? (
            <div
              ref={skuTableRef}
              tabIndex={0}
              role="region"
              aria-label={detail.base + ' ' + detail.category + ' SKU 明细，可横向滚动'}
              className={`${styles.inlineDetailTable} ${styles.skuPagedTable}`}
            >
              <table>
                <thead>
                  <tr>
                    {columns.map((column) => {
                      const numeric =
                        !['level', 'risk', 'warning'].includes(column.key) &&
                        (!remote || !!stockPageSortFields[column.key]);
                      const direction =
                        numeric && sort && sort.key === column.key ? sort.direction : undefined;
                      return (
                        <th
                          scope="col"
                          key={column.key}
                          aria-sort={
                            direction === 'asc'
                              ? 'ascending'
                              : direction === 'desc'
                                ? 'descending'
                                : undefined
                          }
                        >
                          {numeric ? (
                            <button
                              type="button"
                              className={styles.rowAction}
                              aria-description="可排序"
                              onClick={() => {
                                setSort({
                                  key: column.key,
                                  direction: direction === 'asc' ? 'desc' : 'asc',
                                });
                                setPage(1);
                              }}
                            >
                              {column.label}{' '}
                              <span aria-hidden="true">
                                {direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}
                              </span>
                            </button>
                          ) : column.key === 'level' ? (
                            'SKU'
                          ) : (
                            column.label
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <TableLoadingRows columns={columns.length} label="正在加载 SKU 数据…" />
                  ) : (
                    result.rows.map((row, index) => (
                      <tr key={`${String(row.level ?? 'sku')}-${index}`}>
                        {columns.map((column) => (
                          <td key={column.key}>{String(row[column.key] ?? '-')}</td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : loading ? (
            <div style={{ minHeight: previousTableHeight.current }}>
              <DashboardTableSkeleton embedded label="正在加载 SKU 数据…" />
            </div>
          ) : (
            <div className={styles.inlineDetailState} role="status">
              {error ? readFailureText(error) : table?.notice || '没有符合当前筛选条件的 SKU。'}
            </div>
          )}
          {(remote ? total !== null : !loading && !error) && (
            <DataPagination
              disabled={loading}
              ariaLabel="SKU 明细分页"
              itemLabel="SKU"
              itemUnit="个"
              pageNumber={result.page}
              pageSize={result.pageSize}
              pageSizeOptions={[10, 20, 50]}
              totalCount={result.total}
              statusLabel={`第 ${result.page} / ${result.pages} 页，共 ${result.total} 个 SKU`}
              onPageChange={(next) => {
                previousTableHeight.current = skuTableRef.current?.offsetHeight ?? 0;
                setPage(next);
              }}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          )}
        </section>
      </td>
    </tr>
  );
}

function BaseCategoryDetail({
  parentColumns,
  base,
  table,
  loading,
  error,
  colSpan,
  onSelectCategory,
  skuDetail,
}: {
  parentColumns: DashboardTabTable['columns'];
  base: string;
  table: DashboardTabTable | null;
  loading: boolean;
  error: string | null;
  colSpan: number;
  onSelectCategory: (category: string) => void;
  skuDetail: ExpandedSkuDetail | null;
}) {
  const state = baseCategoryDetailState({ base, table, loading, error });
  if (state.kind === 'loading')
    return <TableLoadingRows columns={colSpan} depth={1} label={state.message} />;
  if (state.kind !== 'ready') {
    return (
      <tr className={styles.expandedRow}>
        <td colSpan={colSpan}>
          <div className={styles.inlineDetailState} role="status">
            {state.kind === 'error' ? readFailureText(state.message) : state.message}
          </div>
        </td>
      </tr>
    );
  }
  return state.table.rows.map((row) => {
    const category = String(row.level ?? '');
    const expanded = skuDetail?.category === category;
    return (
      <Fragment key={category}>
        <BoardRow
          child
          expanded={expanded}
          tone={String(row.warningTone ?? 'neutral')}
          metrics={row}
          row={parentColumns.map(({ key }) => String(row[key] ?? '-'))}
          onSelect={() => onSelectCategory(category)}
        />
        {expanded && skuDetail && (
          <InlineSkuDetail
            key={skuDetail.focusMaterial ?? category}
            detail={skuDetail}
            colSpan={colSpan}
          />
        )}
      </Fragment>
    );
  });
}

function CategoryBaseDetail({
  category,
  table,
  loading,
  error,
  colSpan,
  parentColumns,
  onSelectBase,
  skuDetail,
}: {
  category: string;
  table: DashboardTabTable | null;
  loading: boolean;
  error: string | null;
  colSpan: number;
  parentColumns: DashboardTabTable['columns'];
  onSelectBase: (base: string) => void;
  skuDetail: ExpandedSkuDetail | null;
}) {
  const state = categoryBaseDetailState({ category, table, loading, error });
  if (state.kind === 'loading')
    return <TableLoadingRows columns={colSpan} depth={1} label={state.message} />;
  if (state.kind !== 'ready') {
    return (
      <tr className={styles.expandedRow}>
        <td colSpan={colSpan}>
          <div className={styles.inlineDetailState} role="status">
            {state.kind === 'error' ? readFailureText(state.message) : state.message}
          </div>
        </td>
      </tr>
    );
  }
  return state.table.rows.map((row) => {
    const base = String(row.level ?? '');
    const expanded = skuDetail?.base === base;
    return (
      <Fragment key={base}>
        <BoardRow
          child
          expanded={expanded}
          tone={String(row.warningTone ?? 'neutral')}
          metrics={row}
          row={parentColumns.map(({ key }) => String(row[key] ?? '-'))}
          onSelect={() => onSelectBase(base)}
        />
        {expanded && skuDetail && (
          <InlineSkuDetail
            key={skuDetail.focusMaterial ?? base}
            detail={skuDetail}
            colSpan={colSpan}
          />
        )}
      </Fragment>
    );
  });
}

function DataState({ children }: { children?: ReactNode }) {
  return <div className={styles.dataState}>{children}</div>;
}
export default InventoryOperationsWorkbench;
