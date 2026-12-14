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
  catalogMode?: true;
};
type StockItem = { base: string; sku: string };
type PlantStatus =
  | { plant: string; kind: 'confirmed'; code: string; canChange?: true }
  | { plant: string; kind: 'unavailable' | 'failed' };
type StatusRow = StockItem & { plants: PlantStatus[] };
export type ReadSapStatus = (items: StockItem[], signal: AbortSignal) => Promise<StatusRow[]>;
export type SapCatalog = (
  signal: AbortSignal,
) => Promise<
  { visible?: boolean } & (
    | { mode: 'turnover' }
    | { mode: 'catalog'; skuFilter?: string[]; products: (StockItem & { name: string })[] }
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

const futureDays = (row: FreezeRow, offset: number) =>
  row.days == null ? null : row.days - offset;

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
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [pending, setPending] = useState<{
    action: FreezeAction;
    items: FreezeItem[];
    batchDay: string;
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
              catalogMode: true,
              rows: catalog.products.flatMap((product) => {
                const row = stockByProduct.get(stockKey(product));
                return row ? [{ ...row, name: product.name }] : [];
              }),
            };
          } else next = stock;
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
    setSapRead((current) => ({ data, rows: current?.data === data ? current.rows : new Map() }));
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
    if (batchDay) setPending({ action, items, batchDay });
  };
  const apply = async ({ action, items, batchDay }: NonNullable<typeof pending>) => {
    if ((!operations && !changeSapStatus) || writingRef.current) return;
    if ((batch?.batchDay ?? data?.date) !== batchDay) {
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
  return (
    <section className="freeze-products" aria-label="周转天数冻结产品清单">
      <form
        role="search"
        aria-label="冻结产品筛选"
        onSubmit={(event) => {
          event.preventDefault();
          if (!data && !operations) {
            setError('');
            setAttempt((current) => current + 1);
          }
          setSapRead(undefined);
          setFilters({ base, skus: choose(tokens(query)), state });
          setPage(1);
        }}
      >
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
            autoCapitalize="none"
            spellCheck={false}
            list={suggestionsId}
            value={query}
            placeholder="支持输入多个sku或以、隔开输入"
            onChange={(e) => {
              const value = e.target.value;
              if (suggestions.includes(value) || /[、，,\s]$/u.test(value)) choose(tokens(value));
              else setQuery(value);
            }}
          />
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
        <button type="submit">查询</button>
        <button type="button" onClick={reset}>
          重置
        </button>
        {selected.length > 1 && !data?.catalogMode && (
          <button
            type="button"
            disabled={!operations || !batchItems.length || writing}
            onClick={() => confirm('unfreeze', batchItems)}
          >
            批量解冻
          </button>
        )}
      </form>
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
        {data?.threshold != null && !data.catalogMode && (
          <>
            {data.businessDate} 展望周转 ≥ {data.threshold} 天，含周转缺失项。{' '}
          </>
        )}
        {data?.catalogMode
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
        {statusPending && (
          <p>
            <progress aria-label="正在查询 SAP 状态" /> 正在查询 SAP 状态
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
        aria-busy={loading}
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
                  <th scope="row">{row.base}</th>
                  <td>{row.sku}</td>
                  <td>{row.name || '—'}</td>
                  <td>
                    <div className="freeze-days">
                      {['当前', '未来1天', '未来2天', '未来3天'].map((label, i) => (
                        <span key={label}>
                          <b>{format(futureDays(row, i))}</b>
                          <i
                            aria-hidden="true"
                            style={{
                              height:
                                row.days && row.days > 0
                                  ? Math.max(0, (22 * (futureDays(row, i) ?? 0)) / row.days)
                                  : 0,
                            }}
                          />
                          {label}
                        </span>
                      ))}
                    </div>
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
                      <div>周转天数缺失 · 按规则不可下单</div>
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
                    {data?.catalogMode ? (
                      changeSapStatus &&
                      freezeGroups(row, statuses?.rows.get(stockKey(row))?.plants).map(
                        ({ action, items }) => (
                          <button
                            key={action}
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
                : data?.catalogMode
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
                  {entry.plant} / {entry.sku}
                </li>
              ))}
            </ul>
          </>
        )}
        <form method="dialog">
          <button autoFocus value="cancel">
            取消
          </button>
          <button value="confirm">确认</button>
        </form>
      </dialog>
    </section>
  );
}
