import { useEffect, useId, useMemo, useState } from 'react';
import { readTurnoverCandidates, turnoverCandidate } from '../configured-stock';
import { DataPagination } from '../dsh-ui/controls';
import { TableLoadingRows } from '../../../../../shared/table-loading-rows';
import './freeze-products.css';

type Candidate = ReturnType<typeof turnoverCandidate>[number];
type Filters = { base: string; skus: string[] };
const emptyFilters: Filters = { base: '', skus: [] };
const format = (value: number | null) =>
  value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const tokens = (value: string) => value.split(/[、，,\s]+/u).filter(Boolean);

export function FreezeProducts({
  bases,
  scopeLoading,
  scopeError,
}: {
  bases: string[];
  scopeLoading: boolean;
  scopeError: string | null;
}) {
  const [data, setData] = useState<{ date: string; rows: Candidate[] }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [base, setBase] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [filters, setFilters] = useState(emptyFilters);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const suggestionsId = useId();
  useEffect(() => {
    if (!bases.length) return;
    const controller = new AbortController();
    setError('');
    setData(undefined);
    readTurnoverCandidates(bases, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(String(reason?.message ?? '库存明细读取失败'));
      });
    return () => controller.abort();
  }, [bases, attempt]);
  const rows = useMemo(
    () =>
      (data?.rows ?? []).filter(
        (row) =>
          (!filters.base || row.base === filters.base) &&
          (!filters.skus.length || filters.skus.some((sku) => row.sku.includes(sku))),
      ),
    [data, filters],
  );
  const suggestions = useMemo(
    () =>
      [
        ...new Set(
          (data?.rows ?? [])
            .filter(
              (row) =>
                (!base || row.base === base) &&
                row.sku.includes(query.trim()) &&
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
  const reset = () => {
    setBase('');
    setQuery('');
    setSelected([]);
    setFilters(emptyFilters);
    setPage(1);
  };
  return (
    <section className="freeze-products" aria-label="周转天数冻结产品清单">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setFilters({ base, skus: choose(tokens(query)) });
          setPage(1);
        }}
      >
        <label>
          基地
          <select aria-label="基地" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="">全部基地</option>
            {bases.map((b) => (
              <option key={b} value={b.replace(/基地$/u, '')}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <label>
          产品编码
          <input
            list={suggestionsId}
            value={query}
            placeholder="支持输入多个 SKU 或以、隔开输入"
            onChange={(e) => {
              const value = e.target.value;
              if (suggestions.includes(value) || /[、，,\s]$/u.test(value)) choose(tokens(value));
              else setQuery(value);
            }}
          />
        </label>
        <datalist id={suggestionsId}>
          {suggestions.map((sku) => (
            <option key={sku} value={sku} />
          ))}
        </datalist>
        <label>
          状态
          <select aria-label="状态" disabled title="SAP 状态待接入">
            <option>全部状态</option>
          </select>
        </label>
        <button type="submit">查询</button>
        <button type="button" onClick={reset}>
          重置
        </button>
        {selected.length > 1 && (
          <button type="button" disabled>
            批量解冻
          </button>
        )}
      </form>
      {selected.length > 0 && (
        <div className="freeze-chips">
          {selected.map((sku) => (
            <button
              key={sku}
              aria-label={'移除 ' + sku}
              onClick={() => setSelected(selected.filter((value) => value !== sku))}
            >
              {sku} ×
            </button>
          ))}
        </div>
      )}
      <p>
        {data && <>库存快照 {data.date} · </>}展望周转 ≥ 14 天的候选产品。冻结时间和状态待 SAP
        接入。
      </p>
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
              <TableLoadingRows columns={12} label="正在读取高周转产品" />
            ) : (
              rows.slice((page - 1) * size, page * size).map((row) => (
                <tr key={JSON.stringify([row.base, row.sku])}>
                  <th scope="row">{row.base}</th>
                  <td>{row.sku}</td>
                  <td>{row.name || '—'}</td>
                  <td>
                    <div className="freeze-days">
                      {['当前', '未来1天', '未来2天', '未来3天'].map((label, i) => (
                        <span key={label}>
                          <b>{format(row.days - i)}</b>
                          <i
                            aria-hidden="true"
                            style={{ height: (22 * (row.days - i)) / row.days + 'px' }}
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
                  <td>—</td>
                  <td>待核实</td>
                  <td>
                    <button disabled title="SAP 状态待接入">
                      冻结操作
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
            {error} <button onClick={() => setAttempt(attempt + 1)}>重新读取</button>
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
          pageNumber={page}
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
    </section>
  );
}
