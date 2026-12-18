import { warningTime } from './warning-time.js';
import { warningMetricValue, warningText } from '../../../shared/warning-format.mjs';
import { PlanPagination } from '../../../shared/plan-pagination';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, LayoutGrid, List } from 'lucide-react';
import './warning-views.css';

export type WarningEvent = {
  id: string;
  scope: string;
  metric: string;
  metricName?: string;
  value?: number | null;
  unit?: string;
  target?: string;
  level?: string;
  eventStatus?: string;
  pendingClose?: boolean;
  first?: string;
  closedAt?: string;
  recoveredAt?: string;
  lastChecked?: string;
  gap?: string;
  period?: string;
  cutoff?: string;
  range?: string;
  evidence?: string;
};

const statusOptions = [
  ['all', '全部状态'],
  ['active', '异常中'],
  ['recovered', '已恢复待关闭'],
  ['closed', '已关闭（含历史恢复）'],
  ['archived', '已归档'],
] as const;

function warningStatus(item: WarningEvent) {
  if (item.eventStatus === '已归档') return 'archived';
  if (item.eventStatus === '已恢复' && item.pendingClose) return 'recovered';
  if (item.eventStatus === '已关闭' || item.eventStatus === '已恢复') return 'closed';
  return 'active';
}

function WarningBadge({ item }: { item: WarningEvent }) {
  const status = warningStatus(item);
  if (status === 'archived')
    return (
      <span className="warning-view-badge" data-tone="neutral">
        已归档 · 任务已删除
      </span>
    );
  const recovered = status === 'recovered';
  const closed = status === 'closed';
  return (
    <span
      className="warning-view-badge"
      data-tone={
        closed ? 'neutral' : recovered ? 'healthy' : item.level === '严重' ? 'severe' : 'warning'
      }
    >
      {closed
        ? item.eventStatus === '已恢复'
          ? '已恢复 · 历史'
          : '已关闭'
        : recovered
          ? '已恢复 · 待关闭'
          : `活跃 · ${item.level || '预警'}`}
    </span>
  );
}

type View = 'tiles' | 'list';

export function OperationsViewSwitch({
  label,
  view,
  onChange,
}: {
  label: string;
  view: View;
  onChange: (view: View) => void;
}) {
  return (
    <div className="operations-layout-switch" role="group" aria-label={label}>
      <button type="button" aria-pressed={view === 'tiles'} onClick={() => onChange('tiles')}>
        <LayoutGrid aria-hidden="true" />
        平铺
      </button>
      <button type="button" aria-pressed={view === 'list'} onClick={() => onChange('list')}>
        <List aria-hidden="true" />
        列表
      </button>
    </div>
  );
}

function selectionKey(item: WarningEvent) {
  return JSON.stringify([item.id, item.eventStatus, item.lastChecked]);
}

function WarningCheck({
  label,
  checked,
  mixed = false,
  disabled,
  onChange,
  children,
}: {
  label?: string;
  checked: boolean;
  mixed?: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children?: string;
}) {
  const id = useId();
  return (
    <label className="warning-check" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        ref={(node) => {
          if (node) node.indeterminate = mixed;
        }}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      {children}
    </label>
  );
}

export function WarningViews({
  items,
  openCount,
  onCloseBatch,
  onDetail,
}: {
  items: WarningEvent[];
  openCount: number;
  onCloseBatch?: (items: WarningEvent[]) => Promise<number>;
  onDetail: (item: WarningEvent) => void;
}) {
  const [view, setView] = useState<'tiles' | 'list'>('tiles');
  const [pageSize, setPageSize] = useState(12);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('active');
  const filteredItems =
    filter === 'all' ? items : items.filter((item) => warningStatus(item) === filter);
  const pageCount = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleItems = filteredItems.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const [selection, setSelection] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [snapshot, setSnapshot] = useState<WarningEvent[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (snapshot.length) dialog.current?.showModal();
  }, [snapshot]);
  const selectable = (item: WarningEvent) =>
    Boolean(onCloseBatch && (item.eventStatus === '活跃' || warningStatus(item) === 'recovered'));
  const eligible = filteredItems.filter(selectable);
  const pageItems = visibleItems.filter(selectable);
  const selected = (item: WarningEvent) => selectable(item) && selection.has(selectionKey(item));
  const chosen = eligible.filter(selected);
  const pageSelected = pageItems.filter(selected).length;
  const toggle = (rows: WarningEvent[], checked: boolean) => {
    const next = new Set(chosen.map(selectionKey));
    for (const row of rows) {
      if (checked) next.add(selectionKey(row));
      else next.delete(selectionKey(row));
    }
    setSelection(next);
    setMessage('');
  };
  const check = (item: WarningEvent) =>
    selectable(item) && (
      <WarningCheck
        label={`选择 ${item.scope} · ${item.metricName || warningText(item.metric)}`}
        checked={selected(item)}
        disabled={busy}
        onChange={(checked) => toggle([item], checked)}
      />
    );
  const confirmClose = async () => {
    if (!onCloseBatch || busy || !snapshot.length) return;
    const current = new Set(chosen.map(selectionKey));
    if (snapshot.some((row) => !current.has(selectionKey(row)))) {
      setMessage('所选预警已有更新，请重新核对后再关闭。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const count = await onCloseBatch(snapshot);
      const skipped = snapshot.length - count;
      setSelection(new Set());
      setMessage(
        `已关闭 ${count} 条预警${skipped ? `，另有 ${skipped} 条已更新，请重新核对` : ''}。`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? `批量关闭未确认，${error.message}`
          : '批量关闭未确认，请刷新后核对。',
      );
    } finally {
      setBusy(false);
    }
  };
  const detail = (item: WarningEvent) => (
    <button
      type="button"
      className="warning-view-detail"
      aria-haspopup="dialog"
      aria-label={`查看预警详情：${item.metricName || warningText(item.metric)} · ${item.scope}`}
      disabled={busy}
      onClick={() => onDetail(item)}
    >
      详情 <ArrowRight aria-hidden="true" />
    </button>
  );

  return (
    <div className="warning-views">
      <div className="warning-views-toolbar">
        <span aria-live="polite">
          {filter === 'all'
            ? `共 ${items.length} 条 · 未关闭 ${openCount} 条`
            : `筛选结果 ${filteredItems.length} 条 · 全部 ${items.length} 条`}
        </span>
        <div className="warning-views-controls">
          <span>状态</span>
          <details
            className="warning-status-filter"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                event.currentTarget.open = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !event.currentTarget.open) return;
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }}
          >
            <summary
              aria-label={`预警状态：${statusOptions.find(([value]) => value === filter)?.[1]}`}
            >
              {statusOptions.find(([value]) => value === filter)?.[1]}{' '}
              <ChevronDown aria-hidden="true" />
            </summary>
            <div className="warning-status-options" role="group" aria-label="预警状态选项">
              {statusOptions.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={(event) => {
                    if (value !== filter) {
                      setSelection(new Set());
                      setMessage('');
                    }
                    setFilter(value);
                    setPage(0);
                    const menu = event.currentTarget.closest('details');
                    if (menu) {
                      menu.open = false;
                      menu.querySelector('summary')?.focus();
                    }
                  }}
                >
                  {label}
                  {filter === value && <Check aria-hidden="true" />}
                </button>
              ))}
            </div>
          </details>
          <OperationsViewSwitch label="预警展示方式" view={view} onChange={setView} />
        </div>
      </div>
      <div className="warning-batch-header">
        {(eligible.length > 0 || busy) && (
          <fieldset className="warning-batch-bar" aria-label="选择并关闭预警">
            <WarningCheck
              checked={pageSelected > 0 && pageSelected === pageItems.length}
              mixed={pageSelected > 0 && pageSelected < pageItems.length}
              disabled={busy || !pageItems.length}
              onChange={(checked) => toggle(pageItems, checked)}
            >
              全选本页
            </WarningCheck>
            {eligible.length > pageItems.length && chosen.length < eligible.length && (
              <button
                type="button"
                className="warning-view-detail"
                disabled={busy}
                onClick={() => toggle(eligible, true)}
              >
                全选筛选结果（{eligible.length} 条可关闭）
              </button>
            )}
            {chosen.length > 0 && (
              <button
                type="button"
                className="warning-view-detail"
                disabled={busy}
                onClick={() => toggle(chosen, false)}
              >
                清空选择
              </button>
            )}
            <button
              type="button"
              className="warning-batch-primary"
              aria-haspopup="dialog"
              disabled={busy || !chosen.length}
              onClick={() => setSnapshot(chosen)}
            >
              {busy ? '正在关闭…' : chosen.length ? `批量关闭（${chosen.length}）` : '批量关闭'}
            </button>
          </fieldset>
        )}
        <div role="status" className="warning-batch-result">
          {message}
        </div>
      </div>
      <dialog
        ref={dialog}
        className="warning-batch-dialog"
        aria-labelledby={titleId}
        onClose={() => setSnapshot([])}
      >
        <h1 id={titleId}>确认关闭这 {snapshot.length} 条预警？</h1>
        <p>关闭后可在“已关闭”中查看记录，后续检测仍会正常执行。</p>
        <ul>
          {snapshot.map((item) => (
            <li key={item.id}>
              {item.scope} · {item.metricName && `${item.metricName} · `}
              {warningMetricValue(item)}
            </li>
          ))}
        </ul>
        <div className="warning-batch-actions">
          <button type="button" autoFocus value="cancel" onClick={() => dialog.current?.close()}>
            取消
          </button>
          <button
            type="button"
            className="warning-batch-primary"
            onClick={() => {
              dialog.current?.close();
              void confirmClose();
            }}
            disabled={!onCloseBatch || busy}
          >
            确认关闭
          </button>
        </div>
      </dialog>
      {!filteredItems.length ? (
        <div className="warning-empty-state">
          <strong>{items.length ? '该状态下暂无预警' : '暂无预警记录'}</strong>
          <p>{items.length ? '切换状态可查看其他记录。' : '检测发现异常后将在此展示。'}</p>
        </div>
      ) : view === 'tiles' ? (
        <div className="warning-tiles" aria-label="预警卡片">
          {visibleItems.map((item) => (
            <article
              key={item.id}
              className="warning-tile"
              data-selected={selected(item)}
              data-context-id={`intelligent-warning-${item.id}`}
              data-context-scope="事件预警"
              data-context-label={`${item.scope} · ${warningText(item.metric)}`}
              data-context-summary={item.gap}
            >
              <div className="warning-tile-heading">
                <div>
                  <strong>{item.metricName || warningText(item.metric)}</strong>
                  <small>{item.scope}</small>
                </div>
                <WarningBadge item={item} />
              </div>
              <div className="warning-tile-value">{warningMetricValue(item)}</div>
              <small>
                {item.target
                  ? `目标 ${warningText(item.target)}`
                  : warningText(item.gap) || '暂无目标值'}
              </small>
              {item.first && <small>首次触发 {warningTime(item.first)}</small>}
              <footer>
                {check(item)}
                {detail(item)}
              </footer>
            </article>
          ))}
        </div>
      ) : (
        <div className="warning-view-table-wrap" role="region" aria-label="预警列表" tabIndex={0}>
          <table className="warning-view-table">
            <thead>
              <tr>
                {eligible.length > 0 && (
                  <th scope="col" className="warning-select-col">
                    选择
                  </th>
                )}
                <th scope="col">指标 / 对象</th>
                <th scope="col">当前值</th>
                <th scope="col">预警状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                <tr key={item.id} data-selected={selected(item)}>
                  {eligible.length > 0 && <td className="warning-select-col">{check(item)}</td>}
                  <th scope="row">
                    {item.metricName || warningText(item.metric)}
                    <small>
                      {item.scope}
                      {item.first ? ` · ${warningTime(item.first)}` : ''}
                    </small>
                  </th>
                  <td>
                    <strong>{warningMetricValue(item)}</strong>
                    <small>
                      {item.target
                        ? `目标 ${warningText(item.target)}`
                        : warningText(item.gap) || '—'}
                    </small>
                  </td>
                  <td>
                    <WarningBadge item={item} />
                  </td>
                  <td>{detail(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {filteredItems.length > 0 && (
        <PlanPagination
          ariaLabel="预警分页"
          totalCount={filteredItems.length}
          page={currentPage + 1}
          pageSize={pageSize}
          loading={false}
          onPageChange={(n) => setPage(n - 1)}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPage(0);
          }}
        />
      )}
    </div>
  );
}
