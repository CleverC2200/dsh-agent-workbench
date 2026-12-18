import { readForecast } from '../read-forecast';
import { blocksOrderingByTarget, productKey } from '../turnover-forecast';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { readFreezeMetrics, readTurnoverCandidates, turnoverCandidate } from '../configured-stock';
import { DataPagination } from '../dsh-ui/controls';
import { TableLoadingRows } from '../../../../../shared/table-loading-rows';
import './freeze-products.css';

type Candidate = ReturnType<typeof turnoverCandidate>[number];
type FreezeState = 'frozen' | 'unfrozen';
type FreezeAction = 'freeze' | 'unfreeze';
type FreezeRow = Candidate & {
  plant?: string;
  plants?: PlantStatus[];
  forecast?: Projection extends Map<string, infer V> ? V : never;
  sapState?: FreezeState | 'restricted';
  frozenAt?: string;
};
type ReadySnapshot = {
  date: string;
  rows: FreezeRow[];
  businessDate?: string;
  threshold?: number;
  plan?: { month: string; version: string };
  managed?: true;
  batchId?: string;
  issueCount?: number;
};
type StockItem = { base: string; sku: string };
type PlantStatus =
  | { plant: string; kind: 'confirmed'; code: string; canChange?: true; version?: string }
  | { plant: string; kind: 'unavailable' | 'failed' };
type StatusRow = StockItem & { plants: PlantStatus[] };
export type ReadSapStatus = (items: StockItem[], signal: AbortSignal) => Promise<StatusRow[]>;
type DailyResult =
  | (ReadySnapshot & { kind: 'ready'; batchId: string; revision: string })
  | { kind: 'same' | 'updating' | 'empty' | 'failed' };
export type SapCatalog = ((signal: AbortSignal) => Promise<
  { visible?: boolean } & (
    | { mode: 'turnover'; managed?: true; daily?: true }
    | {
        mode: 'catalog';
        skuFilter?: string[];
        products: (StockItem & { name: string })[];
      }
  )
>) & {
  loadDaily?: (
    bases: string[],
    revision: string | undefined,
    signal: AbortSignal,
  ) => Promise<DailyResult>;
};
export type ChangeSapStatus = (
  action: FreezeAction,
  item: FreezeItem & { base: string },
  signal: AbortSignal,
) => Promise<FreezeReceipt>;
type FreezeSnapshot =
  | (ReadySnapshot & { kind: 'ready'; batchDay: string; issueCount: number })
  | { kind: 'updating' };
type FreezeItem = { plant: string; sku: string; base?: string; version?: string; batchId?: string };
type FreezeReceipt = FreezeItem &
  (
    | { kind: 'updated' | 'unchanged'; code: '' | '04'; frozenAt?: string }
    | { kind: 'blocked'; code: string }
    | { kind: 'failed'; message: string }
  );
export type FreezeOperations = {
  load(bases: string[], signal: AbortSignal): Promise<FreezeSnapshot>;
  change(input: {
    batchDay: string;
    action: FreezeAction;
    items: FreezeItem[];
  }): Promise<FreezeReceipt[]>;
};

type Filters = { base: string; skus: string[]; state: FreezeState | '' };
const emptyFilters: Filters = { base: '', skus: [], state: '' };
const format = (value: number | null) =>
  value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const tokens = (value: string) =>
  value
    .toUpperCase()
    .split(/[、，,\s]+/u)
    .filter(Boolean);
const snapshotPollMs = 30_000;
const statusBatchSize = 10;
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const stateLabel: Record<FreezeState, string> = {
  frozen: '已冻结',
  unfrozen: '未冻结',
};
const actionLabel: Record<FreezeAction, string> = {
  freeze: '冻结',
  unfreeze: '解冻',
};
const item = (row: FreezeRow) => (row.plant ? { plant: row.plant, sku: row.sku } : undefined);
const keyOf = (value: { plant?: string; sku: string }) => JSON.stringify([value.plant, value.sku]);
const stockKey = ({ base, sku }: StockItem) => JSON.stringify([base, sku]);
function sapState(plant: PlantStatus) {
  if (plant.kind !== 'confirmed') return;
  if (plant.code === '') return 'unfrozen';
  if (plant.code === '04') return 'frozen';
}
function matchesStatus(status: StatusRow | undefined, filter: Filters['state']) {
  const plants = status?.plants;
  if (!plants?.length || !plants.every((plant) => sapState(plant) !== undefined)) return false;
  return !filter || plants.some((plant) => sapState(plant) === filter);
}
export function freezeGroups(row: StockItem, plants: PlantStatus[] = []) {
  const groups = new Map<FreezeAction, FreezeItem[]>();
  const seen = new Set<string>();
  for (const plant of plants) {
    if (plant.kind === 'confirmed' && plant.version && plant.code === '04' && !plant.canChange)
      continue;
    if (plant.kind !== 'confirmed' || !plant.canChange || !sapState(plant) || seen.has(plant.plant))
      return [];
    seen.add(plant.plant);
    const action = plant.code === '04' ? 'unfreeze' : 'freeze';
    const items = groups.get(action) ?? [];
    items.push({
      base: row.base,
      sku: row.sku,
      plant: plant.plant,
      ...(plant.version ? { version: plant.version } : {}),
    });
    groups.set(action, items);
  }
  return Array.from(groups, ([action, items]) => ({ action, items }));
}

type Projection = Awaited<ReturnType<typeof readForecast>>;
function useInventoryPage(page?: ReadySnapshot) {
  const [state, setState] = useState<{
    source: ReadySnapshot;
    result?: ReadySnapshot;
    error?: string;
  }>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (!page?.batchId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setState({ source: page, error: '库存指标读取超时' });
    }, 35000);
    readFreezeMetrics(page.rows, controller.signal)
      .then(
        (result) => {
          if (!controller.signal.aborted) setState({ source: page, result });
        },
        () => {
          if (!controller.signal.aborted) setState({ source: page, error: '库存指标读取失败' });
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [page, revision]);
  const active = state?.source === page ? state : undefined;
  return {
    result: active?.result,
    error: active?.error,
    retry: () => {
      setState(undefined);
      retry((n) => n + 1);
    },
  };
}

const daysText = (value: number | null | undefined) => (value == null ? '—' : value.toFixed(1));

function useForecast(data?: ReadySnapshot) {
  const [state, setState] = useState<{
    source: ReadySnapshot;
    result?: Projection;
    error?: string;
  }>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (!data?.businessDate || !data.rows.length) return;
    const controller = new AbortController();
    setState(undefined);
    const limit = setTimeout(() => {
      controller.abort();
      setState({ source: data, error: '预测查询超时' });
    }, 45000);
    readForecast(data.rows, data.businessDate, data.date, controller.signal)
      .then(
        (result) => {
          if (!controller.signal.aborted) setState({ source: data, result });
        },
        () => {
          if (!controller.signal.aborted) setState({ source: data, error: '预测数据读取失败' });
          controller.abort();
        },
      )
      .finally(() => clearTimeout(limit));
    return () => {
      controller.abort();
      clearTimeout(limit);
    };
  }, [data, revision]);
  return {
    state: state?.source === data ? state : undefined,
    retry: () => retry((n) => n + 1),
  };
}
function turnoverIssues(row: Candidate, outbound = false) {
  const reasons: string[] = [];
  if (row.days == null) {
    if (row.inventory == null) reasons.push('缺库存记录');
    if (row.demand == null) reasons.push(outbound ? '缺日均出库数据' : '缺有效需求计划');
    else if (row.demand === 0) reasons.push(outbound ? '日均出库为零' : '日均需求为零');
    if (!reasons.length) reasons.push('当前周转天数缺失');
  }
  if (row.targetDays == null) {
    if (row.target == null) reasons.push('缺目标库存');
    else if (!outbound) reasons.push('目标日均计划量无效');
  }
  return reasons;
}

function ForecastChart({
  row,
  outbound,
  projection,
}: {
  row: FreezeRow;
  outbound: boolean;
  projection: ReturnType<typeof useForecast>;
}) {
  const details = useRef<HTMLDialogElement>(null);
  const title = useId();
  const issues = turnoverIssues(row, outbound);
  const future = projection.state?.result?.get(productKey(row));
  const values = [row.days, ...(future?.slice(0, 3).map((d) => d.days) ?? [null, null, null])];
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const missing = values.every((value) => value == null) && issues.length > 0;
  return (
    <>
      <button
        type="button"
        className="freeze-days"
        aria-haspopup="dialog"
        aria-label={
          row.base +
          ' ' +
          row.sku +
          ' 查看未来10天周转预测' +
          (missing ? '，' + issues.join('、') : '')
        }
        onClick={() => details.current?.showModal()}
      >
        {missing ? (
          <span className="freeze-missing">
            {issues.slice(0, 2).join(' · ')}
            <small>查看明细</small>
          </span>
        ) : (
          ['当前', '未来1天', '未来2天', '未来3天'].map((label, i) => (
            <span key={label}>
              <b>{outbound ? daysText(values[i]) : format(values[i])}</b>
              <i
                aria-hidden="true"
                style={{ height: Math.max(0, (22 * (values[i] ?? 0)) / max) }}
              />
              {label}
            </span>
          ))
        )}
      </button>
      {projection.state?.error && (
        <button type="button" onClick={projection.retry}>
          重试预测
        </button>
      )}
      <dialog className="forecast-dialog" ref={details} aria-labelledby={title}>
        <div className="freeze-dialog-actions">
          <h1 id={title}>
            {row.base} · {row.sku} 周转预测
          </h1>
          <button autoFocus type="button" onClick={() => details.current?.close()}>
            关闭
          </button>
        </div>
        <p>
          {row.name} · 当前库存 {format(row.inventory)} 件 · 当前周转{' '}
          {outbound ? daysText(row.days) : format(row.days)} 天
        </p>
        {issues.length > 0 && <p>无法计算的原因 · {issues.join('、')}</p>}
        {outbound && (
          <p>
            {row.version && '本基地' + row.version + '版 · '}日均出库量 {format(row.demand)}{' '}
            件/天，按日均计划与近30天日均发货（含50%调拨出库）各占一半计算。当前周转和目标天数分别用当前库存和最终目标库存除以日均出库量。
          </p>
        )}
        {!outbound && row.version && row.monthlyDemand != null && (
          <p>
            本基地{row.version}版 · 月度需求加 50% 调拨需求 {format(row.monthlyDemand)} 件 ÷{' '}
            {row.planDays} 天 = 日均需求 {format(row.demand)} 件/天
          </p>
        )}
        {!future ? (
          projection.state?.error ? (
            <p role="alert">
              {projection.state.error}{' '}
              <button type="button" onClick={projection.retry}>
                重试
              </button>
            </p>
          ) : (
            <p role="status">正在读取排产和调拨在途数据…</p>
          )
        ) : (
          <>
            <p>
              {outbound
                ? '每天从结余中扣减本次快照的日均出库量，再用当日预计结余除以该日均出库量计算周转天数。'
                : '每天按当前日均需求量扣减库存，并用预计结余除以该日均需求量计算周转天数。'}
              排产按 SAP 基本完成日计入，调入基地的在途总量仅在第 1 天计入，后续逐日结转。
              {outbound ? '日均出库量' : '日均需求量'}缺失、为零或预计结余为负时不显示周转天数。
            </p>
            <div
              className="forecast-grid"
              role="region"
              aria-label="未来十天预测明细，可横向滚动"
              tabIndex={0}
            >
              <table aria-label="未来十天预测明细">
                <thead>
                  <tr>
                    {[
                      '计算日',
                      '计划版本',
                      '排产（件）',
                      '调入（件）',
                      outbound ? '日均出库量（件/天）' : '日均需求量（件/天）',
                      '预计结余（件）',
                      '周转（天）',
                    ].map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {future.map((d) => (
                    <tr key={d.date}>
                      <th scope="row">{d.date}</th>
                      <td>
                        {d.month.slice(0, 7)} {d.version ?? '缺计划'}
                      </td>
                      {[d.scheduled, d.transit, d.demand, d.balance, d.days].map((x, i) => (
                        <td key={i}>{outbound && i === 4 ? daysText(x) : format(x)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
function SapStatusCell({ status }: { status?: StatusRow }) {
  return status?.plants.map((plant) => {
    const state = sapState(plant);
    return state ? (
      <div key={plant.plant}>
        {plant.plant} {stateLabel[state]}
        {plant.kind === 'confirmed' && plant.version && !plant.canChange ? '（只读）' : ''}
      </div>
    ) : null;
  });
}

export function FreezeProducts({
  bases,
  scopeLoading,
  scopeError,
  readRevision,
  operations,
  readSapStatus,
  sapCatalog,
  changeSapStatus,
}: {
  bases: string[];
  scopeLoading: boolean;
  scopeError: string | null;
  readRevision: number;
  operations?: FreezeOperations;
  readSapStatus?: ReadSapStatus;
  sapCatalog?: SapCatalog;
  changeSapStatus?: ChangeSapStatus;
}) {
  const [snapshot, setSnapshot] = useState<ReadySnapshot | FreezeSnapshot>();
  const data =
    snapshot && (!('kind' in snapshot) || snapshot.kind === 'ready') ? snapshot : undefined;
  const batch = data && 'batchDay' in data ? data : undefined;
  const [error, setError] = useState('');
  const [batchMessage, setBatchMessage] = useState('');
  const [sync, syncNow] = useState(0);
  const [sapRead, setSapRead] = useState<{
    data: ReadySnapshot;
    rows: ReadonlyMap<string, StatusRow>;
    failed?: boolean;
    retry?: StockItem[];
  }>();
  const [attempt, setAttempt] = useState(0);
  const [base, setBase] = useState('');
  const [state, setState] = useState<FreezeState | ''>('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(emptyFilters);
  const [checked, setChecked] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [pending, setPending] = useState<{
    action: FreezeAction;
    items: FreezeItem[];
    batchDay: string;
    source?: ReadySnapshot;
  }>();
  const [writing, setWriting] = useState(false);
  const writingRef = useRef(false);
  const [notice, setNotice] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const dialogTitle = useId();
  const dialogDescription = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const queryId = useId();
  const summaryId = useId();
  useEffect(() => {
    if (pending && !dialog.current?.open) dialog.current?.showModal();
  }, [pending]);
  useEffect(() => {
    setSnapshot(undefined);
    setError('');
  }, [readRevision]);
  const baseKey = JSON.stringify(bases);
  useEffect(() => {
    const scope: string[] = JSON.parse(baseKey);
    if (!scope.length || writing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const startStage = (label: string) => {
      clearTimeout(deadline);
      deadline = setTimeout(() => {
        controller.abort();
        setSnapshot(undefined);
        setBatchMessage('');
        setPending(undefined);
        if (dialog.current?.open) dialog.current.close('cancel');
        setError(label + '读取超时，请重新读取');
      }, 35000);
    };
    let daily = false;
    let revision: string | undefined;
    const load = async () => {
      try {
        let next: ReadySnapshot | FreezeSnapshot;
        if (operations) next = await operations.load(scope, controller.signal);
        else {
          startStage('清单权限');
          const settings = sapCatalog && (await sapCatalog(controller.signal));
          controller.signal.throwIfAborted();
          if (!settings?.visible) throw Error('当前账号无权查看周转天数冻结产品');
          if (settings.mode === 'turnover' && settings.daily) {
            daily = true;
            startStage('冻结清单');
            if (!sapCatalog?.loadDaily) throw Error('请更新公司插件');
            const result = await sapCatalog.loadDaily(scope, revision, controller.signal);
            controller.signal.throwIfAborted();
            if (result.kind === 'same') return;
            setPending(undefined);
            if (dialog.current?.open) dialog.current.close('cancel');
            setChecked([]);
            setError('');
            if (result.kind === 'ready') {
              if (!revision) setPage(1);
              revision = result.revision;
              setBatchMessage('');
              setSnapshot({ ...result, managed: true });
            } else {
              revision = undefined;
              setSnapshot(undefined);
              setBatchMessage(
                result.kind === 'updating'
                  ? '正在核对 SAP 状态，处理完成后自动显示清单。'
                  : result.kind === 'empty'
                    ? '暂无已完成批次。'
                    : '本次批次未完成，操作已暂停，请联系管理员。',
              );
            }
            return;
          }
          startStage('库存汇总批次');
          const stock = await readTurnoverCandidates(scope, controller.signal, {
            onStockRead: () => startStage('冻结产品明细'),
            managed: settings.mode === 'turnover' && settings.managed,
            includeBelowThreshold: settings.mode === 'catalog',
            skuFilter: settings.mode === 'catalog' ? settings.skuFilter : undefined,
          });
          controller.signal.throwIfAborted();
          startStage('授权产品清单');
          const catalog =
            settings?.mode === 'catalog' && sapCatalog
              ? await sapCatalog(controller.signal)
              : undefined;
          if (settings.mode === 'catalog' && (!catalog?.visible || catalog.mode !== 'catalog'))
            throw Error('未取得授权产品清单，请重新查询');
          if (catalog?.mode === 'catalog') {
            const stockByProduct = new Map(stock.rows.map((row) => [stockKey(row), row]));
            next = {
              ...stock,
              managed: true,
              threshold: undefined,
              rows: catalog.products.flatMap((product) => {
                const row = stockByProduct.get(stockKey(product));
                return row ? [{ ...row, name: product.name }] : [];
              }),
            };
          } else
            next =
              settings.mode === 'turnover' && settings.managed
                ? { ...stock, managed: true }
                : stock;
        }
        if (controller.signal.aborted) return;
        if (!operations) setPage(1);
        setSnapshot(next);
        setError('');
      } catch (reason) {
        if (controller.signal.aborted) return;
        revision = undefined;
        setPending(undefined);
        if (dialog.current?.open) dialog.current.close('cancel');
        setBatchMessage('');
        setSnapshot(undefined);
        setError(
          reason instanceof Error && reason.message.trim() ? reason.message : '库存明细读取失败',
        );
      } finally {
        clearTimeout(deadline);
        if (daily && !controller.signal.aborted)
          timer = setTimeout(() => void load(), revision ? snapshotPollMs : 10000);
      }
      if (operations) timer = setTimeout(() => void load(), snapshotPollMs);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(deadline);
      clearTimeout(timer);
    };
  }, [baseKey, attempt, operations, readRevision, sapCatalog, writing, sync]);
  const exactSkus = useMemo(
    () =>
      new Set(
        data?.rows
          .filter((row) => !filters.base || row.base === filters.base)
          .map(({ sku }) => sku),
      ),
    [data, filters.base],
  );
  const matchingRows = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (row) =>
          (!filters.base || row.base === filters.base) &&
          (!filters.skus.length ||
            filters.skus.some((sku) =>
              exactSkus.has(sku) ? row.sku === sku : row.sku.includes(sku),
            )),
      ),
    [data, exactSkus, filters],
  );
  const useLiveStatus = !!readSapStatus && !operations;
  const saved = useMemo<typeof sapRead>(
    () =>
      data?.batchId
        ? {
            data,
            rows: new Map(
              data.rows.map((r) => [
                stockKey(r),
                { base: r.base, sku: r.sku, plants: r.plants ?? [] },
              ]),
            ),
          }
        : undefined,
    [data],
  );
  const statuses = saved ?? (sapRead?.data === data ? sapRead : undefined);
  const candidates = useMemo(
    () => new Map(matchingRows.map((row) => [stockKey(row), row])),
    [matchingRows],
  );
  const { rows, unread, uncertain } = useMemo(() => {
    const unread: StockItem[] = [];
    const uncertain: StockItem[] = [];
    if (!useLiveStatus) {
      const rows = matchingRows.filter(
        (row) =>
          (row.sapState === 'frozen' || row.sapState === 'unfrozen') &&
          (!filters.state || filters.state === row.sapState),
      );
      return { rows, unread, uncertain };
    }
    const rows: FreezeRow[] = [];
    for (const [key, row] of candidates) {
      if (!statuses?.rows.has(key)) unread.push(row);
    }
    for (const [key, status] of statuses?.rows ?? []) {
      const row = candidates.get(key);
      if (!row) continue;
      if (!status.plants.length || status.plants.some((plant) => plant.kind !== 'confirmed'))
        uncertain.push(row);
      else if (matchesStatus(status, filters.state)) rows.push(row);
    }
    return { rows, unread, uncertain };
  }, [candidates, matchingRows, filters.state, useLiveStatus, statuses]);
  const remaining = unread.length > 0;
  const hasNext = rows.length > page * size;
  const retryItems = statuses?.retry;
  const statusPending = (remaining || !!retryItems?.length) && !statuses?.failed && !writing;
  const fillingPage = statusPending && remaining && rows.length < page * size;
  const retryStatus = () => {
    if (!statuses || writing || pending || statusPending) return;
    setChecked([]);
    setSapRead({
      ...statuses,
      failed: false,
      retry: statuses.retry ?? (remaining ? undefined : uncertain),
    });
  };
  const pageNumber = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  const pageRows = useMemo(
    () => rows.slice((pageNumber - 1) * size, pageNumber * size),
    [rows, pageNumber, size],
  );
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [pageNumber, size, filters]);
  const forecastKeys =
    data?.managed && pageRows.length ? JSON.stringify(pageRows.map(stockKey)) : undefined;
  const forecastPage = useMemo(() => {
    if (!data || !forecastKeys) return;
    const keys = new Set<string>(JSON.parse(forecastKeys));
    return { ...data, rows: data.rows.filter((row) => keys.has(stockKey(row))) };
  }, [data, forecastKeys]);
  const [settledPage, setSettledPage] = useState<ReadySnapshot>();
  useEffect(() => {
    if (!fillingPage || !forecastPage) return;
    const timer = setTimeout(() => setSettledPage(forecastPage), 600);
    return () => clearTimeout(timer);
  }, [forecastPage, fillingPage]);
  const metrics = useInventoryPage(forecastPage);
  const outbound = !!data?.batchId;
  const visibleRows = outbound ? (metrics.result?.rows ?? []) : pageRows;
  const metricsLoading = outbound && pageRows.length > 0 && !metrics.result && !metrics.error;
  const projection = useForecast(
    outbound
      ? metrics.result
      : fillingPage && settledPage !== forecastPage
        ? undefined
        : forecastPage,
  );
  useEffect(() => {
    if (!data || data.batchId || !readSapStatus || !statusPending) return;
    const controller = new AbortController();
    const items = (retryItems ?? unread)
      .slice(0, statusBatchSize)
      .map(({ base, sku }) => ({ base, sku }));
    const fail = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      setSapRead({ data, rows: statuses?.rows ?? new Map(), failed: true, retry: retryItems });
    };
    const timeout = setTimeout(fail, 30000);
    const read = async () => {
      try {
        const results = await readSapStatus(items, controller.signal);
        controller.signal.throwIfAborted();
        const received = new Map<string, StatusRow>();
        for (const row of results) {
          const key = stockKey(row);
          if (
            !items.some((item) => stockKey(item) === key) ||
            received.has(key) ||
            !Array.isArray(row.plants)
          )
            throw Error('SAP 状态返回范围异常');
          received.set(key, row);
        }
        const next = new Map(statuses?.rows);
        for (const item of items) {
          const key = stockKey(item);
          next.set(key, received.get(key) ?? { ...item, plants: [] });
        }
        const retry = retryItems?.slice(items.length);
        setSapRead({ data, rows: next, retry: retry?.length ? retry : undefined });
      } catch {
        fail();
      } finally {
        clearTimeout(timeout);
      }
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [data, readSapStatus, statusPending, unread, statuses, retryItems]);
  const skus = [...new Set(tokens(query))];
  const loading =
    metricsLoading || (bases.length ? !data && !error && !batchMessage : scopeLoading);
  const showBatch = Boolean(data?.managed && changeSapStatus && useLiveStatus);
  const skusChanged =
    skus.length !== filters.skus.length || skus.some((sku, i) => sku !== filters.skus[i]);
  const filtersChanged = skusChanged || base !== filters.base || state !== filters.state;
  const batchDisabled = writing || statuses?.failed || filtersChanged || !!retryItems;
  const eligible = new Map<string, ReturnType<typeof freezeGroups>>();
  if (showBatch && !batchDisabled) {
    for (const row of visibleRows) {
      const key = stockKey(row);
      const groups = freezeGroups(row, statuses?.rows.get(key)?.plants);
      if (groups.length) eligible.set(key, groups);
    }
  }
  const selected = checked.filter((key) => eligible.has(key));
  const selectedItems: Record<FreezeAction, FreezeItem[]> = { freeze: [], unfreeze: [] };
  for (const key of selected) {
    for (const group of eligible.get(key) ?? []) selectedItems[group.action].push(...group.items);
  }
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = selected.length > 0 && selected.length < eligible.size;
  }, [selected.length, eligible.size, showBatch]);
  useEffect(() => {
    setChecked([]);
  }, [data, filters, pageNumber, size, filtersChanged, writing]);
  const batchItems = (batch?.rows ?? [])
    .filter(
      (row) =>
        (!filters.base || row.base === filters.base) &&
        filters.skus.includes(row.sku) &&
        row.sapState === 'frozen',
    )
    .flatMap((row) => item(row) ?? []);
  const reset = () => {
    setBase('');
    setQuery('');
    setState('');
    if (filters.skus.length || statuses?.failed || retryItems) setSapRead(undefined);
    setFilters(emptyFilters);
    setPage(1);
  };
  const confirm = (action: FreezeAction, items: FreezeItem[]) => {
    if (writingRef.current || !items.length) return;
    const batchDay = batch?.batchDay ?? (changeSapStatus && data?.date);
    if (batchDay) setPending({ action, items, batchDay, source: data?.managed ? data : undefined });
  };
  const apply = async ({ action, items, batchDay, source }: NonNullable<typeof pending>) => {
    if ((!operations && !changeSapStatus) || writingRef.current) return;
    if ((batch?.batchDay ?? data?.date) !== batchDay || (source && source !== data)) {
      setFailures(['冻结清单已换批，请按当前清单重新选择。']);
      return;
    }
    writingRef.current = true;
    setWriting(true);
    setNotice('');
    setFailures([]);
    try {
      const receipts: FreezeReceipt[] = operations
        ? await operations.change({ batchDay, action, items })
        : [];
      if (!operations) {
        for (let start = 0; start < items.length; start += 4) {
          const results = await Promise.all(
            items
              .slice(start, start + 4)
              .map(async ({ base, plant, sku, version }): Promise<FreezeReceipt> => {
                try {
                  if (!base || !changeSapStatus) throw Error('缺少 SAP 工厂授权');
                  return await changeSapStatus(
                    action,
                    {
                      base,
                      plant,
                      sku,
                      ...(data?.batchId ? { batchId: data.batchId, version } : {}),
                    },
                    AbortSignal.timeout(30000),
                  );
                } catch (error) {
                  return {
                    kind: 'failed',
                    plant,
                    sku,
                    message: error instanceof Error ? error.message : 'SAP 未返回结果',
                  };
                }
              }),
          );
          receipts.push(...results);
        }
        setSapRead(undefined);
        if (data?.batchId) setSnapshot(undefined);
      }
      const byItem = new Map(receipts.map((receipt) => [keyOf(receipt), receipt]));
      const nextFailures = items.flatMap((entry) => {
        const receipt = byItem.get(keyOf(entry));
        if (receipt?.kind === 'updated' || receipt?.kind === 'unchanged') return [];
        const reason =
          receipt?.kind === 'blocked'
            ? `SAP 状态已改为 ${receipt.code}`
            : receipt?.kind === 'failed'
              ? receipt.message
              : '未收到更新回执';
        return [`${entry.plant} / ${entry.sku} · ${reason}`];
      });
      setFailures(nextFailures);
      setNotice(
        `${actionLabel[action]}成功 ${items.length - nextFailures.length} 条，失败 ${nextFailures.length} 条。`,
      );
      setSnapshot((current) =>
        !current || !('batchDay' in current) || current.batchDay !== batchDay
          ? current
          : {
              ...current,
              rows: current.rows.map((row) => {
                const receipt = byItem.get(keyOf(row));
                if (!receipt || receipt.kind === 'failed') return row;
                if (receipt.kind === 'blocked')
                  return {
                    ...row,
                    sapState: 'restricted',
                    frozenAt: undefined,
                  };
                return {
                  ...row,
                  sapState: receipt.code === '04' ? 'frozen' : 'unfrozen',
                  frozenAt: receipt.code === '04' ? (receipt.frozenAt ?? row.frozenAt) : undefined,
                };
              }),
            },
      );
    } catch (reason) {
      setFailures([reason instanceof Error ? reason.message : 'SAP 暂未返回更新结果']);
    } finally {
      writingRef.current = false;
      setWriting(false);
    }
  };
  const search = () => {
    if (data?.batchId) syncNow((n) => n + 1);
    if (!data && !operations) {
      setError('');
      setAttempt((current) => current + 1);
    }
    if (skusChanged || !filtersChanged || statuses?.failed || retryItems) setSapRead(undefined);
    setFilters({ base, skus, state });
    setPage(1);
  };
  if (batchMessage)
    return (
      <section className="freeze-products" aria-label="周转天数冻结产品清单">
        <p role="status">{batchMessage}</p>
      </section>
    );
  return (
    <section className="freeze-products" aria-label="周转天数冻结产品清单">
      <div role="search" aria-label="冻结产品筛选">
        <label>
          基地
          <select name="base" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="">全部基地</option>
            {bases.map((b) => (
              <option key={b} value={b.replace(/基地$/u, '')}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <div className="freeze-sku-search">
          <label htmlFor={queryId}>产品编码</label>
          <input
            id={queryId}
            name="sku"
            onKeyDown={(event) => {
              if (
                event.key !== 'Enter' ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              event.preventDefault();
              search();
            }}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={query}
            placeholder="多个 SKU 用逗号隔开"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <label>
          状态
          <select
            name="status"
            value={state}
            onChange={(event) => {
              const value = event.target.value;
              if (value === '' || value === 'frozen' || value === 'unfrozen') setState(value);
            }}
          >
            <option value="">全部状态</option>
            {Object.entries(stateLabel).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="freeze-search" type="button" onClick={search}>
          查询
        </button>
        <button type="button" onClick={reset}>
          重置
        </button>
        {showBatch &&
          (['freeze', 'unfreeze'] as const).map((action) => (
            <button
              key={action}
              type="button"
              className="freeze-action"
              data-action={action}
              disabled={!selectedItems[action].length}
              onClick={() => confirm(action, selectedItems[action])}
            >
              批量{actionLabel[action]}
            </button>
          ))}
        {filters.skus.length > 1 && !data?.managed && (
          <button
            type="button"
            disabled={!operations || !batchItems.length || writing || filtersChanged}
            onClick={() => confirm('unfreeze', batchItems)}
          >
            批量解冻
          </button>
        )}
      </div>
      {data && (
        <p id={summaryId}>
          {outbound ? (
            <>
              SAP 清单 {data.businessDate ?? data.date}
              {metrics.result && (
                <>
                  {' '}
                  · 库存快照 {metrics.result.date} · 计划 {metrics.result.plan?.month.slice(0, 7)}{' '}
                  {metrics.result.plan?.version}
                </>
              )}
            </>
          ) : (
            <>库存快照 {data.date}</>
          )}
          {!outbound && data.plan && (
            <>
              {' '}
              · 计划 {data.plan.month.slice(0, 7)} {data.plan.version}
            </>
          )}
          {!outbound && data.threshold != null && (
            <>
              {' '}
              · {data.businessDate} 展望周转 ≥ {data.threshold} 天，或目标周转天数为 0 或空。
            </>
          )}
          {!data.managed && (operations ? ' · SAP 冻结和解冻记录' : ' · SAP 状态只读查询')}
          {!!data.batchId && !!data.issueCount && ` · ${data.issueCount} 条工厂物料待核对`}
          {!!batch?.issueCount && ` · ${batch.issueCount} 条候选物料处理失败`}
        </p>
      )}
      <div role="status">
        {metrics.error && (
          <p>
            {metrics.error}{' '}
            <button type="button" onClick={metrics.retry}>
              重试
            </button>
          </p>
        )}
        {notice && <p>{notice}</p>}
        {showBatch && selected.length > 0 && <p>本页已选 {selected.length} 行</p>}
        {statuses?.failed && <p>SAP 状态查询中断，已保留查询结果。</p>}
        {!remaining && !rows.length && uncertain.length > 0 && !statuses?.failed && (
          <p>暂无匹配产品，仍有 {uncertain.length} 条 SAP 状态待核实。</p>
        )}
      </div>
      {failures.length > 0 && (
        <div role="alert">
          <p>状态更新失败</p>
          <ul>
            {failures.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}
      <div
        ref={scroll}
        className="freeze-scroll"
        tabIndex={0}
        role="region"
        aria-label="周转产品明细，可横向滚动"
        aria-busy={loading || fillingPage}
      >
        <table aria-describedby={data ? summaryId : undefined}>
          <thead>
            <tr>
              {[
                '基地',
                'SKU',
                '产品名称',
                outbound ? '当前及预测周转天数' : '基地展望周转天数',
                '目标天数',
                outbound ? '日均出库量（件/天）' : '日均需求量（件/天）',
                '当前库存',
                '目标库存',
                '库存差额',
                '冻结时间',
                '状态',
                '操作',
              ].map((h) => (
                <th key={h} scope="col">
                  {showBatch && h === '基地' ? (
                    <label className="freeze-select">
                      <input
                        ref={selectAll}
                        type="checkbox"
                        className="freeze-check"
                        aria-label="全选本页可操作产品"
                        disabled={!eligible.size}
                        checked={eligible.size > 0 && selected.length === eligible.size}
                        onChange={(event) =>
                          setChecked(event.currentTarget.checked ? [...eligible.keys()] : [])
                        }
                      />
                      {h}
                    </label>
                  ) : h === '当前及预测周转天数' ? (
                    <>
                      {h}
                      <br />
                      <small>当前和预测均按日均出库量计算</small>
                    </>
                  ) : (
                    h
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading || (statusPending && !visibleRows.length) ? (
              <TableLoadingRows columns={12} label="数据更新中，请稍作等待" />
            ) : (
              visibleRows.map((row) => (
                <tr key={row.plant ? keyOf(row) : JSON.stringify([row.base, row.sku])}>
                  <th scope="row">
                    {showBatch ? (
                      <label className="freeze-select">
                        <input
                          className="freeze-check"
                          type="checkbox"
                          aria-label={`选择 ${row.base} ${row.sku}`}
                          disabled={!eligible.has(stockKey(row))}
                          checked={eligible.has(stockKey(row)) && checked.includes(stockKey(row))}
                          onChange={(event) => {
                            const key = stockKey(row);
                            const on = event.currentTarget.checked;
                            setChecked((current) =>
                              on ? [...current, key] : current.filter((value) => value !== key),
                            );
                          }}
                        />
                        {row.base}
                      </label>
                    ) : (
                      row.base
                    )}
                  </th>
                  <td>{row.sku}</td>
                  <td>{row.name || '—'}</td>
                  <td>
                    {data?.managed ? (
                      <ForecastChart row={row} outbound={outbound} projection={projection} />
                    ) : (
                      format(row.days)
                    )}
                  </td>
                  {[row.targetDays, row.demand, row.inventory, row.target, row.gap].map(
                    (value, i) => (
                      <td key={i}>
                        {i === 4 && value != null && value > 0 ? '+' : ''}
                        {outbound && i === 0 ? daysText(value) : format(value)}
                      </td>
                    ),
                  )}
                  <td>{row.frozenAt ? timeFormat.format(new Date(row.frozenAt)) : '—'}</td>
                  <td>
                    {blocksOrderingByTarget(row.targetDays) ? (
                      <div>
                        目标周转天数{row.targetDays === 0 ? '为 0' : '为空'} · 按规则不可下单
                      </div>
                    ) : null}
                    {useLiveStatus ? (
                      <SapStatusCell status={statuses?.rows.get(stockKey(row))} />
                    ) : row.sapState && row.sapState !== 'restricted' ? (
                      stateLabel[row.sapState]
                    ) : (
                      '待核实'
                    )}
                  </td>
                  <td>
                    {data?.managed ? (
                      changeSapStatus &&
                      freezeGroups(row, statuses?.rows.get(stockKey(row))?.plants).map(
                        ({ action, items }) => (
                          <button
                            key={action}
                            data-action={action}
                            className="freeze-action"
                            type="button"
                            disabled={writing || !!retryItems || statuses?.failed || filtersChanged}
                            aria-label={actionLabel[action] + ' ' + row.base + ' ' + row.sku}
                            onClick={() => confirm(action, items)}
                          >
                            {actionLabel[action]}
                          </button>
                        ),
                      )
                    ) : (
                      <button
                        className="freeze-action"
                        data-action={row.sapState === 'frozen' ? 'unfreeze' : 'freeze'}
                        type="button"
                        disabled={
                          !operations ||
                          !row.plant ||
                          !row.sapState ||
                          row.sapState === 'restricted' ||
                          writing
                        }
                        onClick={() => {
                          const target = item(row);
                          if (target)
                            confirm(row.sapState === 'frozen' ? 'unfreeze' : 'freeze', [target]);
                        }}
                      >
                        {row.sapState === 'frozen' ? '解冻' : '冻结'}
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {!loading &&
        (error ? (
          <p role="alert">
            {error}{' '}
            <button
              type="button"
              onClick={() => {
                setError('');
                setAttempt((current) => current + 1);
              }}
            >
              重新读取
            </button>
          </p>
        ) : (
          !rows.length &&
          !remaining &&
          !uncertain.length && (
            <p role="status">
              {!bases.length
                ? scopeError || '当前没有已选的可见基地。'
                : matchingRows.length
                  ? '没有符合 SAP 状态条件的产品。'
                  : '当前范围内没有符合条件的高周转产品。'}
            </p>
          )
        ))}
      {data && (
        <DataPagination
          ariaLabel="周转产品分页"
          pageNumber={pageNumber}
          pageSize={size}
          totalCount={remaining || uncertain.length ? null : rows.length}
          loadedCount={rows.length}
          countSummary={
            remaining || uncertain.length || statuses?.failed ? (
              <div className="freeze-count">
                <span>已匹配 {rows.length} 条</span>
                {statusPending ? (
                  <span>
                    {retryItems
                      ? '重新核对中'
                      : `已核对 ${matchingRows.length - unread.length} / ${matchingRows.length}`}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={writing || !!pending || filtersChanged}
                    onClick={retryStatus}
                  >
                    {statuses?.failed ? '重试查询' : `重试 ${uncertain.length} 条未确认状态`}
                  </button>
                )}
              </div>
            ) : undefined
          }
          hasNext={hasNext}
          pageSizeOptions={[10, 20, 50]}
          onPageChange={setPage}
          onPageSizeChange={(next: number) => {
            setSize(next);
            setPage(1);
          }}
        />
      )}
      <dialog
        ref={dialog}
        aria-labelledby={dialogTitle}
        aria-describedby={dialogDescription}
        onClose={(event) => {
          const confirmed = event.currentTarget.returnValue === 'confirm';
          event.currentTarget.returnValue = '';
          setPending(undefined);
          if (confirmed && pending) void apply(pending);
        }}
      >
        <h1 id={dialogTitle}>确认{pending && actionLabel[pending.action]}</h1>
        {pending && (
          <>
            <p id={dialogDescription}>
              {actionLabel[pending.action]} {pending.items.length} 条工厂物料记录。
            </p>
            <ul className="freeze-confirm-items">
              {pending.items.map((entry) => (
                <li key={keyOf(entry)}>
                  {entry.base} {entry.plant} / {entry.sku}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="freeze-dialog-actions">
          <button autoFocus type="button" onClick={() => dialog.current?.close('cancel')}>
            取消
          </button>
          <button type="button" onClick={() => dialog.current?.close('confirm')}>
            确认
          </button>
        </div>
      </dialog>
    </section>
  );
}
