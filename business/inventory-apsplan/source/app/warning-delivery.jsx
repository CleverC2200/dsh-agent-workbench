import React, { useRef, useState, useMemo, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { ChartNoAxesColumn, Check, TriangleAlert, Bell, Clock, Search } from 'lucide-react';
import { batchesFor, overview, outcomes } from './warning-batches.js';
import { warningTime } from './warning-time.js';
import './warning-delivery.css';

const initial = { days: 1, kind: '全部类型', query: '', status: 0 };
const labels = ['应发消息', ...outcomes];
const icons = [ChartNoAxesColumn, Check, TriangleAlert, Bell, Clock];
const tones = ['ok', 'bad', 'wait', 'blue'];
function Pill({ index, n }) {
  return (
    <span className={'pill ' + tones[index]}>
      {outcomes[index]} {n}
    </span>
  );
}
function Result({ run }) {
  return (
    <span
      className={'pill ' + (run.status === '成功' ? 'ok' : run.status === '失败' ? 'bad' : 'wait')}
    >
      {['成功', '失败'].includes(run.status) ? '检测' : ''}
      {run.status}
    </span>
  );
}
function Fields({ rows }) {
  return (
    <dl>
      {rows.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}
function Dialog({ title, sub, close, children, actions }) {
  const ref = useRef();
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="delivery-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <header>
        <div>
          <h2 id="delivery-title">{title}</h2>
          <p>{sub}</p>
        </div>
        <button aria-label="关闭" onClick={close}>
          ×
        </button>
      </header>
      <div className="body">{children}</div>
      <footer>{actions || <button onClick={close}>关闭</button>}</footer>
    </dialog>
  );
}
const who = (j) =>
  [j.recipientName, j.receiveIdType === 'open_id' ? null : j.receiveId]
    .filter(Boolean)
    .join(' · ') || '未留存接收人';
const reason = (j) =>
  j.error ||
  j.reason ||
  [
    '飞书成功回执 ' + j.messageId,
    '最终失败 · 待修复后处理',
    '未确认是否送达，暂停重发',
    '等待回执',
  ][j.outcome];
function Board({
  logs,
  events,
  tasks,
  api,
  header,
  closeBoard,
  canWrite,
  result,
  context,
  remove,
  refresh,
  notice,
  error,
  deleting,
  locate,
  prefs,
}) {
  const [filters, set] = useState(initial),
    [view, show] = useState({}),
    [message, tell] = useState(''),
    [busy, pending] = useState(false),
    [push, check] = useState(true);
  const [size, resize] = useState(10),
    [requested, go] = useState(1);
  const searchId = React.useId();
  const deleteButton = useRef(null);
  const patch = (x) => {
    go(1);
    set({ ...filters, ...x });
  };
  const batches = useMemo(() => batchesFor(logs, events, tasks), [logs, events, tasks]);
  const now = Date.now();
  const { counts, rate, notified, rows } = overview(batches, filters, now);
  const pages = Math.ceil(rows.length / size);
  const current = Math.max(1, Math.min(requested, pages));
  const at = (current - 1) * size;
  const totals = [counts.reduce((a, b) => a + b, 0), ...counts];
  const hints = [
    '按投递编号去重',
    '已确认成功率 ' + rate,
    '通知设置人 ' + notified + ' 条',
    '先核对回执',
    '含等待重试',
  ];
  const open = (page, b, j) => {
    show({ page, id: b?.run.id, job: j?.id });
    tell('');
  };
  const close = () => show({});
  const b = batches.find((x) => x.run.id === view.id),
    j = b?.jobs.find((x) => x.id === view.job);
  const page = view.page;
  useEffect(() => {
    if (view.id && !b) {
      show({});
      header.parentElement?.querySelector('.table-wrap')?.focus({ preventScroll: true });
    }
  }, [view.id, b]);
  useEffect(() => {
    if (error && !deleting) deleteButton.current?.focus({ preventScroll: true });
  }, [error, deleting]);
  async function action(op) {
    if (busy) return;
    pending(true);
    tell('');
    try {
      if (op === 'retry')
        await api({ op: 'retry-notification', runId: b.run.id, batchId: j.batchId });
      if (op === 'save') {
        await api({ op: 'save-failure-preferences', feishu: push });
        close();
      }
      await refresh();
      tell(
        op === 'save'
          ? '已保存后续失败通知设置'
          : op === 'retry'
            ? '已提交重试，请核对原投递记录。'
            : '已重新读取发送记录，请以最新回执为准。',
      );
    } catch (e) {
      tell(e.message);
    } finally {
      pending(false);
    }
  }
  const details = b && [
    ['预警名称', b.name],
    ['检测对象', b.scope],
    ['检测结果', <Result run={b.run} />],
    ['预警设置人', b.owner],
  ];
  const msg = message && <span role="status">{message}</span>;
  const deliveryLink = (batch, job) =>
    job.setterNotice?.sentAt && (
      <button className="text" onClick={() => open('notice', batch, job)}>
        查看通知
      </button>
    );
  return (
    <div className="wd">
      {createPortal(
        <div className="wd actions">
          <button
            onClick={() => {
              check(prefs?.feishu ?? true);
              open('prefs');
            }}
          >
            失败通知设置
          </button>
          <button onClick={closeBoard}>返回智能工作台</button>
        </div>,
        header,
      )}
      {error && !page ? <p role="alert">{error}</p> : notice && <p role="status">{notice}</p>}
      {!page && msg}
      <div className="heading">
        <div>
          <h2>预警发送概况</h2>
          <p>
            我设置的预警　·　飞书　·　按计划发送时间统计　·　截至 {warningTime(now).slice(0, 16)}
          </p>
        </div>
        <div className="actions">
          <select
            aria-label="统计期间"
            value={filters.days}
            onChange={(e) => patch({ days: +e.target.value })}
          >
            {[1, 7, 30].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? '今日' : '近 ' + n + ' 天'}
              </option>
            ))}
          </select>
          <select
            aria-label="类型"
            value={filters.kind}
            onChange={(e) => patch({ kind: e.target.value })}
          >
            {['全部类型', '指标预警', '角色预警'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <label className="search" htmlFor={searchId}>
            <Search />
            <input
              id={searchId}
              type="search"
              aria-label="搜预警、人员或批次"
              placeholder="搜预警、人员或批次"
              value={filters.query}
              onChange={(e) => patch({ query: e.target.value })}
            />
          </label>
          <button className="text" onClick={() => patch(initial)}>
            重置
          </button>
        </div>
      </div>
      <div className="cards">
        {labels.map((label, i) => {
          const Icon = icons[i],
            color = ['', 'green', 'red', '', ''][i];
          return (
            <button
              key={label}
              className={i === filters.status ? 'active' : ''}
              aria-pressed={i === filters.status}
              onClick={() => patch({ status: i })}
            >
              <span className="label">
                {label}
                <span className={color}>
                  <Icon />
                </span>
              </span>
              <strong className={color}>{totals[i]}</strong>
              <small>{hints[i]}</small>
            </button>
          );
        })}
      </div>
      <div className="between" style={{ marginBottom: 10 }}>
        <div className="flex">
          <h3>执行记录</h3>
          <span className="muted">
            {filters.status
              ? '含「' + labels[filters.status] + '」的批次'
              : '共 ' + rows.length + ' 个批次'}
          </span>
        </div>
        <button className="text" onClick={() => open('formula')}>
          查看统计口径
        </button>
      </div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="执行记录表格">
        <table>
          <thead>
            <tr>
              {[
                '预警 / 批次',
                '检测对象',
                '执行时间',
                '检测结果',
                '应发',
                '发送结果',
                '设置人通知',
                '操作',
              ].map((x) => (
                <th scope="col" key={x}>
                  {x}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(at, at + size).map((row) => {
              const { run, jobs } = row;
              return (
                <tr key={run.id}>
                  <td>
                    {run.kind !== 'role' && tasks.some((t) => t.id === run.taskId) ? (
                      <button className="wd-locate" onClick={() => locate(run.taskId)}>
                        {row.name}
                      </button>
                    ) : (
                      <b>{row.name}</b>
                    )}
                    <small>
                      {row.type} · B{run.id}
                    </small>
                  </td>
                  <td>{row.scope}</td>
                  <td>{warningTime(run.at).slice(5, 16)}</td>
                  <td>
                    <Result run={run} />
                  </td>
                  <td>{jobs.length}</td>
                  <td>
                    {jobs.length
                      ? row.totals.map((n, i) => (n ? <Pill key={i} index={i} n={n} /> : null))
                      : '—'}
                  </td>
                  <td>
                    {deliveryLink(row, jobs.find((x) => x.setterNotice?.sentAt) || {}) || '—'}
                  </td>
                  <td>
                    <button className="text" onClick={() => open('batch', row)}>
                      详情
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <div className="empty">没有匹配的执行记录。</div>}
      </div>
      {pages > 0 && (
        <div className="pager between">
          <span>共 {rows.length} 条</span>
          <div className="flex">
            每页条数
            <select
              aria-label="每页条数"
              value={size}
              onChange={(e) => {
                resize(+e.target.value);
                go(1);
              }}
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n} 条/页
                </option>
              ))}
            </select>
            <button disabled={current === 1} onClick={() => go(current - 1)}>
              上一页
            </button>
            {Array.from({ length: pages }, (_, i) => i + 1)
              .filter((n) => n === 1 || n === pages || Math.abs(n - current) <= 2)
              .map((n) => (
                <button
                  key={n}
                  aria-current={current === n ? 'page' : undefined}
                  onClick={() => go(n)}
                >
                  {n}
                </button>
              ))}
            <button disabled={current === pages} onClick={() => go(current + 1)}>
              下一页
            </button>
            共 {pages} 页
          </div>
        </div>
      )}
      <div className="endline">
        已确认成功率 = 发送成功 ÷（发送成功 +
        最终失败）。成功仅表示收到渠道回执，不代表已读。点击统计卡片筛选明细。
      </div>
      {page === 'formula' && (
        <Dialog
          title="统计口径"
          sub="以投递编号归并发送尝试"
          close={close}
          actions={<button onClick={close}>知道了</button>}
        >
          <p>同一批次给两人发送，各计一条。同一接收人的多指标合并卡计一条。重试不增加应发数。</p>
          <p>
            应发消息 = 发送成功 + 最终失败 + 待核实 +
            发送中。仅有明确成功回执才计成功。已确认成功率仅使用成功和最终失败，分母为零显示 —。
          </p>
          <p>未触发、跳过、取消、测试消息、检测失败、截止提醒和设置人通知不计入预警应发量。</p>
          <p>历史记录缺少计划发送时间时，按投递创建时间或执行时间统计。</p>
        </Dialog>
      )}
      {page === 'prefs' && (
        <Dialog
          title="失败通知设置"
          sub="适用于我设置的指标预警和角色预警"
          close={close}
          actions={
            <>
              <button onClick={close}>取消</button>
              <button
                className="primary"
                disabled={!prefs || busy || !canWrite}
                onClick={() => action('save')}
              >
                保存设置
              </button>
            </>
          }
        >
          <Fields
            rows={[
              ['通知对象', prefs?.name || '当前设置人'],
              ['通知时机', '明确未送达且不再自动重试时'],
              ['站内消息', prefs?.inbox ? <span className="pill ok">始终开启</span> : '暂未接入'],
            ]}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={push}
              disabled={!prefs || !canWrite}
              onChange={(e) => check(e.target.checked)}
            />
            同时通过飞书提醒我
          </label>
          <div className="note">
            同一批次多名接收人失败时合并通知。待核实只提示核查，不判定为失败。飞书不可用时保留站内通知。
          </div>
          <small>
            {prefs ? '保存后仅对后续预警生效，历史通知不变。' : '当前服务未提供失败通知设置。'}
          </small>
          {msg}
        </Dialog>
      )}
      {b && page === 'batch' && (
        <Dialog title="执行详情" sub={'执行批次 B' + b.run.id + '　·　' + b.type} close={close}>
          <Fields rows={details} />
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button
              className="text"
              data-result={b.run.id}
              onClick={() => {
                close();
                result(b.run);
              }}
            >
              查看执行结果
            </button>
            {(b.run.context || b.run.prompt) && (
              <button
                className="text"
                onClick={() => {
                  close();
                  context(b.run);
                }}
              >
                查看完整上下文
              </button>
            )}
            {b.run.kind !== 'role' && tasks.some((t) => t.id === b.run.taskId) && (
              <button
                className="text"
                onClick={() => {
                  close();
                  locate(b.run.taskId);
                }}
              >
                定位任务
              </button>
            )}
            {canWrite && b.run.status === '失败' && (
              <button
                ref={deleteButton}
                data-remove-failure
                disabled={!!deleting}
                className="text"
                onClick={() => {
                  if (!deleting) remove(b.run);
                }}
              >
                {deleting ? '正在删除…' : '删除失败记录'}
              </button>
            )}
          </div>
          <div className="between">
            <h3>发送明细</h3>
            <span className="muted">应发 {b.jobs.length} 条</span>
          </div>
          {!b.jobs.length && (
            <p>
              {b.run.notificationIssue ||
                b.run.delivery?.reason ||
                b.run.notificationStatus ||
                b.run.result ||
                '无需发送'}
            </p>
          )}
          {b.jobs.map((job) => (
            <div className="note" key={job.id}>
              <div className="between">
                <b>{who(job)}</b>
                <Pill index={job.outcome} />
              </div>
              <p>
                {warningTime(job.at)}　·　投递 D{job.id}
              </p>
              <p>{reason(job)}</p>
              <div className="actions">
                <button className="text" onClick={() => open('delivery', b, job)}>
                  发送详情
                </button>
                {deliveryLink(b, job)}
              </div>
            </div>
          ))}
        </Dialog>
      )}
      {j && page === 'delivery' && (
        <Dialog
          title="发送详情"
          sub={'投递 D' + j.id + '　·　执行批次 B' + b.run.id}
          close={close}
          actions={
            <>
              {deliveryLink(b, j)}
              <button onClick={() => open('batch', b)}>返回执行详情</button>
              {canWrite && j.retryable && (
                <button className="primary" onClick={() => open('retry', b, j)}>
                  修复后重试
                </button>
              )}
              {j.outcome === 2 && (
                <button disabled={busy} className="primary" onClick={() => action('verify')}>
                  核对回执
                </button>
              )}
            </>
          }
        >
          <Fields
            rows={[
              ...details,
              ['接收人', who(j)],
              ['计划发送', warningTime(j.at)],
              ['发送状态', <Pill index={j.outcome} />],
            ]}
          />
          {[1, 2].includes(j.outcome) && (
            <div className={'note ' + (j.outcome === 1 ? 'danger' : 'warn')}>
              <b>{reason(j)}</b>
              <br />
              {j.outcome === 1 ? '请检查接收人和发送配置。' : '请先核对原回执，确认前暂停重发。'}
            </div>
          )}
          <h3>投递记录</h3>
          <div className="timeline">
            <div>
              计划发送　{warningTime(j.at)}　·　批次 B{b.run.id}
            </div>
            {(Array.isArray(j.attempts) ? j.attempts : []).map((a, i) => (
              <div key={i}>
                {warningTime(a.at)}　{a.status}
              </div>
            ))}
            <div className="last">
              {warningTime(j.sentAt || j.attemptedAt, '')} {reason(j)}
            </div>
          </div>
          {msg}
        </Dialog>
      )}
      {j && page === 'retry' && (
        <Dialog
          title="确认重试"
          sub={'D' + j.id}
          close={close}
          actions={
            <>
              <button onClick={() => open('delivery', b, j)}>取消</button>
              <button
                className="primary"
                disabled={busy || !canWrite || !j.retryable}
                onClick={async () => {
                  await action('retry');
                  show({ ...view, page: 'delivery' });
                }}
              >
                确认重试
              </button>
            </>
          }
        >
          <p>
            确认原问题已修复、接收人仍有权限且原投递明确失败后，仅向原接收人重试一次。保留失败历史，成功后按原编号更新。
          </p>
        </Dialog>
      )}
      {j?.setterNotice && page === 'notice' && (
        <Dialog
          title="设置人通知"
          sub={'收件人　' + b.owner}
          close={close}
          actions={
            <>
              <button onClick={close}>关闭</button>
              <button className="primary" onClick={() => open('delivery', b, j)}>
                查看发送详情
              </button>
            </>
          }
        >
          <div className="message">
            <h3>预警发送失败 · {b.name}</h3>
            <div className="inner">
              <p>原预警未能发送给 {who(j)}，请检查配置。</p>
              <Fields
                rows={[
                  ['预警类型', b.type],
                  ['发送时间', warningTime(j.at)],
                  ['失败原因', j.setterNotice.reason],
                  ['处理建议', j.setterNotice.fix],
                  ['投递编号', 'D' + j.id + '　·　B' + b.run.id],
                ]}
              />
            </div>
          </div>
          <div className="note">{j.setterNotice.status}</div>
        </Dialog>
      )}
    </div>
  );
}
export function mountDelivery(main) {
  main.replaceChildren();
  const root = createRoot(main);
  return { update: (props) => root.render(<Board {...props} />), destroy: () => root.unmount() };
}
