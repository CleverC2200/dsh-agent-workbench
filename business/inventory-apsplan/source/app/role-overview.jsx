import React from 'react';
import { LayoutGrid, List, ArrowRight } from 'lucide-react';
import { warningTime } from './warning-time.js';

export const risks = ['健康', '预警', '严重'];
export function viewOf(task, history) {
  const all = history
    .filter(
      (r) =>
        r.kind === 'role' &&
        r.taskId === task.id &&
        String(r.recipient?.id) === String(task.recipient.id),
    )
    .sort((a, b) => b.at.localeCompare(a.at));
  const runs = all.filter((r) => r.configVersion === task.configVersion);
  const last = runs.find((r) => r.status !== '执行中');
  const result =
    last?.status === '失败' || last?.status === '待核实' ? undefined : last?.roleResult;
  const counts = result?.counts;
  const gaps = result?.objectGaps;
  const missing = counts?.['暂无数据'] ?? 0;
  const state = last?.status === '失败' ? '检测失败' : last?.status || runs[0]?.status || '待执行';
  const alert =
    runs[0]?.status === '执行中'
      ? '执行中'
      : !counts
        ? state
        : gaps
          ? '缺数 ' + gaps + ' 个对象'
          : last?.recovered?.length
            ? last.recovered.length + ' 个对象已恢复'
            : '';
  const labels = task.metrics.flatMap((m) =>
    Object.entries(m.labels ?? m.scope).map(([k, v]) => (v === '全部' ? '全部' + k : v)),
  );
  const scope =
    task.metrics.length === 1
      ? labels.join(' × ')
      : [...new Set(task.metrics.map((m) => Object.keys(m.scope).join('×')))].join(' / ') +
        ' · 分项设置';
  return {
    task,
    runs,
    all,
    counts,
    alert: [alert, missing ? '暂无数据 ' + missing + ' 项' : ''].filter(Boolean).join(' · '),
    scope,
    ranges: task.metrics.map(
      (m) => m.metricName + ' · ' + Object.values(m.labels ?? m.scope).join(' × '),
    ),
    last,
    latest: runs[0] ? warningTime(runs[0].at).slice(5, 16) : '—',
    sent: new Set(all.map((r) => r.delivery?.messageId).filter(Boolean)).size,
  };
}
function Person({ task }) {
  return (
    <span className="rw-user">
      <i aria-hidden="true">{task.recipient.name.slice(0, 1)}</i>
      <span>
        <strong>{task.recipient.name}</strong>
        <small>{task.recipient.id}</small>
      </span>
    </span>
  );
}
function Status({ task }) {
  return (
    <span className="rw-badge" data-tone={task.enabled ? '健康' : ''}>
      {task.enabled ? '已启用' : '已停用'}
    </span>
  );
}
function Open({ v, open }) {
  return (
    <button
      type="button"
      className="rw-link"
      aria-haspopup="dialog"
      onClick={() => open(v.task.id)}
    >
      详情 <ArrowRight size={15} aria-hidden="true" />
    </button>
  );
}
export function ViewSwitch({ list, layout }) {
  return (
    <div className="rw-view">
      <button aria-pressed={!list} onClick={() => layout(false)}>
        <LayoutGrid size={15} />
        平铺
      </button>
      <button aria-pressed={list} onClick={() => layout(true)}>
        <List size={15} />
        列表
      </button>
    </div>
  );
}
export function RoleCards({ rows, open }) {
  return (
    <div className="role-grid">
      {rows.map((v) => (
        <article key={v.task.id} className="rw-card">
          <div>
            <Person task={v.task} />
            <Status task={v.task} />
          </div>
          <div>
            <span>{v.frequency}</span>
            <span>
              检测指标 <b>{v.task.metrics.length}</b> 项
            </span>
          </div>
          <div>
            <span>{v.scope}</span>
            <span data-tone={v.counts ? '预警' : '严重'}>{v.alert}</span>
          </div>
          {v.counts ? (
            <section className="rw-counts">
              {risks.map((x) => (
                <span key={x} data-tone={x}>
                  {x}
                  <b>{v.counts[x] ?? 0}</b>
                </span>
              ))}
            </section>
          ) : (
            <section className="rw-pending" data-tone={v.alert === '检测失败' ? '严重' : ''}>
              <b>{v.alert}</b>
              {v.last?.status === '失败' && <small>{v.last.result || '本次未取得检测结果'}</small>}
            </section>
          )}
          <div>
            <span>最近执行 {v.latest}</span>
            <span>
              飞书已发送 <b>{v.sent}</b> 次
            </span>
          </div>
          <div>
            <Open v={v} open={open} />
          </div>
        </article>
      ))}
    </div>
  );
}
export function RoleTable({ rows, open, actions }) {
  return (
    <div
      className="rw-scroll"
      role="region"
      tabIndex={0}
      aria-label={actions ? '角色预警任务' : '角色预警列表'}
    >
      <table className="rw-table">
        <thead>
          <tr>
            <th>接收人</th>
            {!actions && <th>任务状态</th>}
            <th>检测指标</th>
            {risks.map((x) => (
              <th key={x} data-tone={x}>
                ● {x}
              </th>
            ))}
            <th>预警时间</th>
            {!actions && <th>最近执行</th>}
            <th>飞书已发送</th>
            <th>{actions ? '操作' : '详情'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.task.id}>
              <td>
                <div className="rw-between">
                  <Person task={v.task} />
                  {actions && <Status task={v.task} />}
                </div>
              </td>
              {!actions && (
                <td>
                  <Status task={v.task} />
                </td>
              )}
              <td>
                <article>
                  {v.task.metrics.length} 项
                  {actions ? (
                    <details className="rw-ranges">
                      <summary>{v.scope}</summary>
                      {v.ranges.map((r, i) => (
                        <small key={i}>{r}</small>
                      ))}
                    </details>
                  ) : (
                    <small>{v.scope}</small>
                  )}
                  <small data-tone={v.counts ? '预警' : '严重'}>{v.alert}</small>
                </article>
              </td>
              {risks.map((x) => (
                <td key={x} data-tone={v.counts?.[x] ? x : ''}>
                  <b>{v.counts?.[x] ?? '—'}</b>
                </td>
              ))}
              <td>
                {v.frequency}
                {actions && <small>最近执行 {v.latest}</small>}
              </td>
              {!actions && <td>{v.latest}</td>}
              <td>{v.sent} 次</td>
              <td>{actions ? actions(v.task) : <Open v={v} open={open} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
