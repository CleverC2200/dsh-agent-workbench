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
type ReadySnapshot = { date: string; rows: FreezeRow[] };
type FreezeSnapshot =
  | (ReadySnapshot & { kind: 'ready'; batchDay: string; issueCount: number })
  | { kind: 'updating' };
type FreezeItem = { plant: string; sku: string };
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
  unfrozen: '已解冻',
  restricted: '其他状态',
};
const actionLabel: Record<FreezeAction, string> = {
  freeze: '冻结',
  unfreeze: '解冻',
};
const item = (row: FreezeRow) => (row.plant ? { plant: row.plant, sku: row.sku } : undefined);
const keyOf = (value: { plant?: string; sku: string }) => JSON.stringify([value.plant, value.sku]);
const futureDays = (row: FreezeRow, offset: number) =>
  offset === 0 ? row.days : (row.inventory - row.demand * offset) / row.demand;

export function FreezeProducts({
  bases,
  scopeLoading,
  scopeError,
  readRevision,
  operations,
}: {
  bases: string[];
  scopeLoading: boolean;
  scopeError: string | null;
  readRevision: number;
  operations?: FreezeOperations;
}) {
  const [snapshot, setSnapshot] = useState<ReadySnapshot | FreezeSnapshot>();
  const data =
    snapshot && (!('kind' in snapshot) || snapshot.kind === 'ready') ? snapshot : undefined;
  const batch = data && 'batchDay' in data ? data : undefined;
  const [error, setError] = useState('');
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
  useEffect(() => {
    if (!bases.length || writing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await (operations?.load ?? readTurnoverCandidates)(bases, controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setError('');
      } catch (reason) {
        if (controller.signal.aborted) return;
        setSnapshot(undefined);
        setError(reason instanceof Error ? reason.message : '库存明细读取失败');
      }
      if (operations) timer = setTimeout(() => void load(), snapshotPollMs);
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bases, attempt, operations, readRevision, writing]);
  const exactSkus = useMemo(
    () =>
      new Set(
        data?.rows
          .filter((row) => !filters.base || row.base === filters.base)
          .map(({ sku }) => sku),
      ),
    [data, filters.base],
  );
  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (row) =>
          (!filters.base || row.base === filters.base) &&
          (!filters.skus.length ||
            filters.skus.some((sku) =>
              exactSkus.has(sku) ? row.sku === sku : row.sku.includes(sku),
            )) &&
          (!filters.state || row.sapState === filters.state),
      ),
    [data, exactSkus, filters],
  );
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
  const pageNumber = Math.min(page, Math.max(1, Math.ceil(rows.length / size)));
  const reset = () => {
    setBase('');
    setQuery('');
    setSelected([]);
    setState('');
    setFilters(emptyFilters);
    setPage(1);
  };
  const confirm = (action: FreezeAction, items: FreezeItem[]) => {
    if (!operations || !batch || writingRef.current || !items.length) return;
    setPending({ action, items, batchDay: batch.batchDay });
  };
  const apply = async ({ action, items, batchDay }: NonNullable<typeof pending>) => {
    if (!operations || writingRef.current) return;
    if (batch?.batchDay !== batchDay) {
      setFailures(['冻结清单已换批，请按当前清单重新选择。']);
      return;
    }
    writingRef.current = true;
    setWriting(true);
    setNotice('');
    setFailures([]);
    try {
      const receipts = await operations.change({ batchDay, action, items });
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
        {selected.length > 1 && (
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
        {operations ? 'SAP 冻结和解冻记录' : '展望周转 ≥ 14 天的候选产品。SAP 状态待接入。'}
        {!!batch?.issueCount && ` · ${batch.issueCount} 条候选物料处理失败`}
      </p>
      <div role="status">{notice && <p>{notice}</p>}</div>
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
              rows.slice((pageNumber - 1) * size, pageNumber * size).map((row) => (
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
                              height: Math.max(0, (22 * futureDays(row, i)) / row.days) + 'px',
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
                  <td>{row.sapState ? stateLabel[row.sapState] : '待核实'}</td>
                  <td>
                    <button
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
          !rows.length && (
            <p role="status">
              {!bases.length
                ? scopeError || '当前没有已选的可见基地。'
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
