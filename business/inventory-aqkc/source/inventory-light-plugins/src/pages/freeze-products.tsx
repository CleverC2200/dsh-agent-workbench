import { readForecast } from '../read-forecast';
import { productKey } from '../turnover-forecast';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { readTurnoverCandidates, turnoverCandidate } from '../configured-stock';
import { DataPagination } from '../dsh-ui/controls';
import { TableLoadingRows } from '../../../../../shared/table-loading-rows';
import './freeze-products.css';

type Candidate = ReturnType<typeof turnoverCandidate>[number];
type FreezeState = 'frozen' | 'unfrozen' | 'restricted';
type FreezeAction = 'freeze' | 'unfreeze';
type FreezeRow = Candidate & {
  plant?: string;
  sapState?: FreezeState;
  frozenAt?: string;
};
type ReadySnapshot = {
  date: string;
  rows: FreezeRow[];
  businessDate?: string;
  threshold?: number;
  plan?: { month: string; version: string };
  managed?: true;
};
type StockItem = { base: string; sku: string };
type PlantStatus =
  | { plant: string; kind: 'confirmed'; code: string; canChange?: true }
  | { plant: string; kind: 'unavailable' | 'failed' };
type StatusRow = StockItem & { plants: PlantStatus[] };
export type ReadSapStatus = (items: StockItem[], signal: AbortSignal) => Promise<StatusRow[]>;
export type SapCatalog = (signal: AbortSignal) => Promise<
  { visible?: boolean } & (
    | { mode: 'turnover'; managed?: true }
    | {
        mode: 'catalog';
        skuFilter?: string[];
        products: (StockItem & { name: string })[];
      }
  )
>;
export type ChangeSapStatus = (
  action: FreezeAction,
  item: FreezeItem & { base: string },
  signal: AbortSignal,
) => Promise<FreezeReceipt>;
type FreezeSnapshot =
  | (ReadySnapshot & { kind: 'ready'; batchDay: string; issueCount: number })
  | { kind: 'updating' };
type FreezeItem = { plant: string; sku: string; base?: string };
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
const maxStatusFilterRows = 20;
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
  restricted: '其他状态',
};
const actionLabel: Record<FreezeAction, string> = {
  freeze: '冻结',
  unfreeze: '解冻',
};
const item = (row: FreezeRow) => (row.plant ? { plant: row.plant, sku: row.sku } : undefined);
const keyOf = (value: { plant?: string; sku: string }) => JSON.stringify([value.plant, value.sku]);
const stockKey = ({ base, sku }: StockItem) => JSON.stringify([base, sku]);
const sapState = (code: string): FreezeState =>
  code === '04' ? 'frozen' : code === '' ? 'unfrozen' : 'restricted';
export function freezeGroups(row: StockItem, plants: PlantStatus[] = []) {
  const groups = new Map<FreezeAction, FreezeItem[]>();
  const seen = new Set<string>();
  for (const plant of plants) {
    if (
      plant.kind !== 'confirmed' ||
      !plant.canChange ||
      (plant.code !== '' && plant.code !== '04') ||
      seen.has(plant.plant)
    )
      return [];
    seen.add(plant.plant);
    const action = plant.code === '04' ? 'unfreeze' : 'freeze';
    const items = groups.get(action) ?? [];
    items.push({ base: row.base, sku: row.sku, plant: plant.plant });
    groups.set(action, items);
  }
  return Array.from(groups, ([action, items]) => ({ action, items }));
}

type Projection = Awaited<ReturnType<typeof readForecast>>;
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
function turnoverIssues(row: Candidate) {
  const reasons: string[] = [];
  if (row.days == null) {
    if (row.inventory == null) reasons.push('缺库存记录');
    if (row.demand == null) reasons.push('缺有效需求计划');
    else if (row.demand === 0) reasons.push('日均需求为零');
    if (!reasons.length) reasons.push('当前周转天数缺失');
  }
  if (row.targetDays == null) {
    reasons.push(row.target == null ? '缺目标库存' : '目标日均计划量无效');
  }
  return reasons;
}

function ForecastChart({
  row,
  projection,
}: {
  row: FreezeRow;
  projection: ReturnType<typeof useForecast>;
}) {
  const details = useRef<HTMLDialogElement>(null);
  const title = useId();
  const issues = turnoverIssues(row);
  const future = projection.state?.result?.get(productKey(row));
  const values = [row.days, ...(future?.slice(0, 3).map((d) => d.days) ?? [null, null, null])];
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  return (
    <>
      <button
        type="button"
        className="freeze-days"
        aria-haspopup="dialog"
        aria-label={row.base + ' ' + row.sku + ' 查看未来10天周转预测'}
        onClick={() => details.current?.showModal()}
      >
        {['当前', '未来1天', '未来2天', '未来3天'].map((label, i) => (
          <span key={label}>
            <b>{format(values[i])}</b>
            <i aria-hidden="true" style={{ height: Math.max(0, (22 * (values[i] ?? 0)) / max) }} />
            {label}
          </span>
        ))}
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
          {row.name} · 当前库存 {format(row.inventory)} 件 · 当前周转 {format(row.days)} 天
        </p>
        {issues.length > 0 && <p>无法计算的原因 · {issues.join('、')}</p>}
        {row.version && row.monthlyDemand != null && (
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
            <p role="status">正在读取计划、排产和调拨在途数据…</p>
          )
        ) : (
          <>
            <p>
              当前和预测的日均需求均按（月度需求计划量 + 调拨需求计划量 × 50%）÷
              计划月自然天数计算。按 SAP 基本完成日计排产，现有调入基地的在途总量仅在第 1
              天计入，后续逐日结转。缺少计划、日均计划量为零或净库存为负时不显示周转天数。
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
                      '日均计划（件）',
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
                        <td key={i}>{format(x)}</td>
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
function SapStatusCell({ status, failed }: { status?: StatusRow; failed?: boolean }) {
  if (!status) return failed ? '查询失败' : '查询中';
  if (!status.plants.length) return '无可核实工厂';
  return status.plants.map((plant) => (
    <div key={plant.plant}>
      {plant.plant}{' '}
      {plant.kind === 'confirmed'
        ? plant.code && plant.code !== '04'
          ? `其他状态（${plant.code}）`
          : stateLabel[sapState(plant.code)]
        : plant.kind === 'unavailable'
          ? '查询服务未配置'
          : '查询失败'}
    </div>
  ));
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
  const [sapRead, setSapRead] = useState<{
    data: ReadySnapshot;
    rows: ReadonlyMap<string, StatusRow>;
    failed?: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  const [base, setBase] = useState('');
  const [state, setState] = useState<FreezeState | ''>('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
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
  const suggestionsId = useId();
  const queryId = useId();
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
        setError(label + '读取超时，请重新读取');
      }, 35000);
    };
    const load = async () => {
      try {
        let next: ReadySnapshot | FreezeSnapshot;
        if (operations) next = await operations.load(scope, controller.signal);
        else {
          startStage('清单权限');
          const settings = sapCatalog && (await sapCatalog(controller.signal));
          controller.signal.throwIfAborted();
          if (!settings?.visible) throw Error('当前账号无权查看周转天数冻结产品');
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
        setSnapshot(next);
        setError('');
      } catch (reason) {
        if (controller.signal.aborted) return;
        setSnapshot(undefined);
        setError(
          reason instanceof Error && reason.message.trim() ? reason.message : '库存明细读取失败',
        );
      } finally {
        clearTimeout(deadline);
      }
      if (operations) timer = setTimeout(() => void load(), snapshotPollMs);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(deadline);
      clearTimeout(timer);
    };
  }, [baseKey, attempt, operations, readRevision, sapCatalog, writing]);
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
  const statuses = sapRead?.data === data ? sapRead : undefined;
  const statusScopeTooBroad =
    useLiveStatus && !!filters.state && matchingRows.length > maxStatusFilterRows;
  const rows = useMemo(
    () =>
      !filters.state || statusScopeTooBroad
        ? matchingRows
        : matchingRows.filter((row) =>
            useLiveStatus
              ? statuses?.rows
                  .get(stockKey(row))
                  ?.plants.some(
                    (plant) => plant.kind === 'confirmed' && sapState(plant.code) === filters.state,
                  )
              : row.sapState === filters.state,
          ),
    [matchingRows, filters.state, useLiveStatus, statuses, statusScopeTooBroad],
  );
  const pageNumber = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  const visibleRows = useMemo(
    () => rows.slice((pageNumber - 1) * size, pageNumber * size),
    [rows, pageNumber, size],
  );
  const forecastPage = useMemo(
    () => (data?.managed ? { ...data, rows: visibleRows } : undefined),
    [data, visibleRows],
  );
  const projection = useForecast(forecastPage);
  const requestedStatuses = filters.state && !statusScopeTooBroad ? matchingRows : visibleRows;
  const statusPending =
    useLiveStatus &&
    !statuses?.failed &&
    requestedStatuses.some((row) => !statuses?.rows.has(stockKey(row)));
  const latestStatus = useRef(sapRead);
  useEffect(() => {
    latestStatus.current = sapRead;
  }, [sapRead]);
  useEffect(() => {
    if (!data || !readSapStatus || operations || !requestedStatuses.length) return;
    const snapshot = data;
    const query = readSapStatus;
    const controller = new AbortController();
    const cache = latestStatus.current;
    const cached = cache?.data === snapshot ? cache.rows : undefined;
    const missing = requestedStatuses.filter((row) => !cached?.has(stockKey(row)));
    setSapRead((current) => ({
      data,
      rows: current?.data === data ? current.rows : new Map(),
    }));
    const fail = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      setSapRead((current) => ({
        data: snapshot,
        rows: current?.data === snapshot ? current.rows : new Map(),
        failed: true,
      }));
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        for (let offset = 0; offset < missing.length; offset += 10) {
          const items = missing.slice(offset, offset + 10).map(({ base, sku }) => ({ base, sku }));
          timeout = setTimeout(fail, 30000);
          const results = await query(items, controller.signal);
          clearTimeout(timeout);
          if (!items.every((item) => results.some((row) => stockKey(row) === stockKey(item))))
            throw Error('SAP 状态返回不完整');
          controller.signal.throwIfAborted();
          setSapRead((current) => ({
            data: snapshot,
            rows: new Map([
              ...(current?.data === snapshot ? current.rows : []),
              ...results.map((row) => [stockKey(row), row] as const),
            ]),
          }));
        }
      } catch {
        fail();
      } finally {
        clearTimeout(timeout);
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [data, readSapStatus, operations, requestedStatuses]);
  const suggestions = useMemo(
    () =>
      [
        ...new Set(
          (data?.rows ?? [])
            .filter(
              (row) =>
                (!base || row.base === base) &&
                row.sku.includes(query.trim().toUpperCase()) &&
                !selected.includes(row.sku),
            )
            .map((row) => row.sku),
        ),
      ].slice(0, 30),
    [data, base, query, selected],
  );
  const choose = (values: string[]) => {
    const next = [...new Set([...selected, ...values])];
    setSelected(next);
    setQuery('');
    return next;
  };
  const loading = bases.length ? !data && !error : scopeLoading;
  const showBatch = Boolean(
    data?.managed && changeSapStatus && useLiveStatus && filters.skus.length > 1,
  );
  const filtersChanged =
    base !== filters.base ||
    state !== filters.state ||
    !!query.trim() ||
    selected.length !== filters.skus.length ||
    selected.some((sku, i) => sku !== filters.skus[i]);
  const batchDisabled = writing || statusPending || statuses?.failed || filtersChanged;
  const eligible = new Map<string, FreezeItem[]>();
  if (showBatch && !batchDisabled) {
    for (const row of visibleRows) {
      if (!filters.skus.includes(row.sku)) continue;
      const key = stockKey(row);
      const group = freezeGroups(row, statuses?.rows.get(key)?.plants).find(
        (group) => group.action === 'unfreeze',
      );
      if (group) eligible.set(key, group.items);
    }
  }
  const checkedItems = checked.flatMap((key) => eligible.get(key) ?? []);
  useEffect(() => {
    setChecked([]);
  }, [data, filters, pageNumber, size, filtersChanged, writing]);
  const batchItems = (batch?.rows ?? [])
    .filter(
      (row) =>
        (!base || row.base === base) && selected.includes(row.sku) && row.sapState === 'frozen',
    )
    .flatMap((row) => item(row) ?? []);
  const reset = () => {
    setBase('');
    setQuery('');
    setSelected([]);
    setState('');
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
      const receipts = operations
        ? await operations.change({ batchDay, action, items })
        : await Promise.all(
            items.map(async ({ base, plant, sku }): Promise<FreezeReceipt> => {
              try {
                if (!base || !changeSapStatus) throw Error('缺少 SAP 工厂授权');
                return await changeSapStatus(
                  action,
                  { base, plant, sku },
                  AbortSignal.timeout(20000),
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
      if (!operations) setSapRead(undefined);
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
    if (!data && !operations) {
      setError('');
      setAttempt((current) => current + 1);
    }
    setSapRead(undefined);
    setFilters({ base, skus: choose(tokens(query)), state });
    setPage(1);
  };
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
          <span className="freeze-sku-input">
            <input
              id={queryId}
              name="sku"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  search();
                }
              }}
              autoCapitalize="none"
              spellCheck={false}
              list={suggestionsId}
              value={query}
              placeholder="多个 SKU 用逗号隔开"
              onChange={(e) => {
                const value = e.target.value;
                if (suggestions.includes(value) || /[、，,\s]$/u.test(value)) choose(tokens(value));
                else setQuery(value);
              }}
            />
          </span>
        </div>
        <datalist id={suggestionsId}>
          {suggestions.map((sku) => (
            <option key={sku} value={sku} />
          ))}
        </datalist>
        <label>
          状态
          <select
            name="status"
            value={state}
            onChange={(event) => {
              const value = event.target.value;
              if (
                value === '' ||
                value === 'frozen' ||
                value === 'unfrozen' ||
                value === 'restricted'
              )
                setState(value);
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
        {showBatch && (
          <button
            type="button"
            className="freeze-action"
            data-action="unfreeze"
            disabled={!checkedItems.length}
            onClick={() => confirm('unfreeze', checkedItems)}
          >
            批量解冻
          </button>
        )}
        {selected.length > 1 && !data?.managed && (
          <button
            type="button"
            disabled={!operations || !batchItems.length || writing}
            onClick={() => confirm('unfreeze', batchItems)}
          >
            批量解冻
          </button>
        )}
      </div>
      {selected.length > 0 && (
        <div className="freeze-chips">
          {selected.map((sku) => (
            <button
              key={sku}
              type="button"
              aria-label={'移除 ' + sku}
              onClick={() => setSelected(selected.filter((value) => value !== sku))}
            >
              {sku} ×
            </button>
          ))}
        </div>
      )}
      <p>
        {data && <>库存快照 {data.date} · </>}
        {data?.plan && (
          <>
            计划 {data.plan.month.slice(0, 7)} {data.plan.version} ·{' '}
          </>
        )}
        {data?.threshold != null && (
          <>
            {data.businessDate} 展望周转 ≥ {data.threshold} 天，含周转缺失项。{' '}
          </>
        )}
        {data?.managed
          ? '显示当前账号可查询的 SAP 产品清单。'
          : operations
            ? 'SAP 冻结和解冻记录'
            : 'SAP 状态只读查询。'}
        {!!batch?.issueCount && ` · ${batch.issueCount} 条候选物料处理失败`}
      </p>
      <div role="status">
        {notice && <p>{notice}</p>}
        {statusScopeTooBroad && (
          <p>请缩小范围至 {maxStatusFilterRows} 条以内，再按 SAP 状态筛选。</p>
        )}
        {showBatch && (
          <p>
            {filtersChanged
              ? '筛选条件已变化，请重新查询。'
              : '仅可勾选本页精确匹配且有权解冻的已冻结产品，翻页或重新查询将清空勾选。'}
          </p>
        )}
        {statuses?.failed && <p>SAP 状态查询失败，可重新点击查询。</p>}
        {filters.state &&
          !statusScopeTooBroad &&
          !statusPending &&
          requestedStatuses.some((row) => {
            const plants = statuses?.rows.get(stockKey(row))?.plants;
            return !plants?.length || plants.some((plant) => plant.kind !== 'confirmed');
          }) &&
          useLiveStatus && <p>部分 SAP 状态无法确认，筛选结果仅含已确认的匹配项。</p>}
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
        className="freeze-scroll"
        tabIndex={0}
        role="region"
        aria-label="周转产品明细，可横向滚动"
        aria-busy={loading || statusPending}
      >
        <table>
          <thead>
            <tr>
              {[
                '基地',
                'SKU',
                '产品名称',
                '基地展望周转天数',
                '目标天数',
                '日均需求量（件/天）',
                '当前库存',
                '目标库存',
                '库存差额',
                '冻结时间',
                '状态',
                '操作',
              ].map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <TableLoadingRows columns={12} label="数据更新中，请稍作等待" />
            ) : (
              visibleRows.map((row) => (
                <tr key={row.plant ? keyOf(row) : JSON.stringify([row.base, row.sku])}>
                  <th scope="row">
                    {showBatch && (
                      <input
                        className="freeze-check"
                        type="checkbox"
                        aria-label={`选择解冻 ${row.base} ${row.sku}`}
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
                    )}
                    {row.base}
                  </th>
                  <td>{row.sku}</td>
                  <td>{row.name || '—'}</td>
                  <td>
                    {data?.managed ? (
                      <ForecastChart row={row} projection={projection} />
                    ) : (
                      format(row.days)
                    )}
                  </td>
                  {[row.targetDays, row.demand, row.inventory, row.target, row.gap].map(
                    (value, i) => (
                      <td key={i}>
                        {i === 4 && value != null && value > 0 ? '+' : ''}
                        {format(value)}
                      </td>
                    ),
                  )}
                  <td>{row.frozenAt ? timeFormat.format(new Date(row.frozenAt)) : '—'}</td>
                  <td>
                    {row.days == null || row.targetDays == null ? (
                      <div>{turnoverIssues(row)[0]} · 按规则不可下单</div>
                    ) : null}
                    {useLiveStatus ? (
                      <SapStatusCell
                        status={statuses?.rows.get(stockKey(row))}
                        failed={statuses?.failed}
                      />
                    ) : row.sapState ? (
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
                            disabled={writing}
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
          !statusPending && (
            <p role="status">
              {!bases.length
                ? scopeError || '当前没有已选的可见基地。'
                : data?.managed
                  ? '当前范围内没有可查询的 SAP 产品。'
                  : '当前范围内没有符合条件的高周转产品。'}
            </p>
          )
        ))}
      {data && (
        <DataPagination
          ariaLabel="周转产品分页"
          pageNumber={pageNumber}
          pageSize={size}
          totalCount={rows.length}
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
