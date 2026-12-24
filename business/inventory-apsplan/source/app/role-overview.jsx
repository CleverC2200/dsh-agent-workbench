import React from 'react';
import { LayoutGrid, List } from 'lucide-react';
import { notificationState } from './warning-receipt.js';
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
    sent: new Set(
      all
        .filter((r) => r.delivery && notificationState(r.delivery) === '已发送')
        .map((r) => r.delivery?.messageId)
        .filter(Boolean),
    ).size,
  };
}

function Status({ task }) {
  return (
    <span className={'rw-status ' + (task.enabled ? 'rw-on' : '')}>
      {task.enabled ? '已启用' : '已停用'}
    </span>
  );
}
function Open({ v, open }) {
  return (
    <button
      type="button"
      className="rw-link"
      aria-label={'查看' + v.task.recipient.name + '的角色预警详情'}
      aria-haspopup="dialog"
      onClick={() => open(v.task.id)}
    >
      详情 →
    </button>
  );
}
export function ViewSwitch({ list, layout }) {
  return (
    <div className="operations-layout-switch" role="group" aria-label="角色预警展示方式">
      <button type="button" aria-pressed={!list} onClick={() => layout(false)}>
        <LayoutGrid size={15} />
        平铺
      </button>
      <button type="button" aria-pressed={list} onClick={() => layout(true)}>
        <List size={15} />
        列表
      </button>
    </div>
  );
}
function Scope({ v }) {
  return (
    <>
      <small title={v.ranges.join('、')}>{v.scope}</small>
      {v.alert && v.counts && (
        <small className="rl-result" data-state={v.last?.status}>
          {v.alert}
        </small>
      )}
    </>
  );
}
export function RoleCards({ rows, open }) {
  return (
    <div className="rw-grid" role="list" aria-label="角色预警卡片">
      {rows.map((v) => (
        <article key={v.task.id} className="rw-card rd-card" role="listitem">
          <div className="rw-line">
            <h3 data-avatar={v.task.recipient.name.slice(0, 1)}>
              {v.task.recipient.name} <small>· {v.task.recipient.id}</small>
            </h3>
            <Status task={v.task} />
          </div>
          <div className="rw-line">
            <span className="rw-time">{v.frequency}</span>
            <span>
              检测指标 <b>{v.task.metrics.length}</b> 项
            </span>
          </div>
          <div className="rw-line rd-scope">
            <Scope v={v} />
          </div>
          {v.counts ? (
            <div className="rd-counts">
              {risks.map((x) => (
                <span key={x} data-risk={x}>
                  {x}
                  <strong>{v.counts[x] ?? 0}</strong>
                </span>
              ))}
            </div>
          ) : (
            <div className="rd-unavailable" data-state={v.alert}>
              <b>{v.alert}</b>
              {v.last?.status === '失败' && <small>{v.last.result || '本次未取得检测结果'}</small>}
            </div>
          )}
          <div className="rw-line rd-recent">
            <small>最近执行 {v.latest}</small>
            <span>
              飞书已发送 <b>{v.sent}</b> 次
            </span>
          </div>
          <div className="rw-actions rw-cardfoot">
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
      className="rl-scroll"
      role="region"
      tabIndex={0}
      aria-label={actions ? '角色预警任务列表' : '角色预警列表'}
    >
      <table className="rl-table">
        <thead>
          <tr>
            <th scope="col">接收人</th>
            <th scope="col" className="rl-state">
              任务状态
            </th>
            <th scope="col" className="rl-num">
              检测指标
            </th>
            {risks.map((x) => (
              <th key={x} scope="col" className="rl-num">
                <span data-level={x}>{x}</span>
              </th>
            ))}
            <th scope="col">预警时间</th>
            <th scope="col" className="rl-last">
              最近执行
            </th>
            <th scope="col" className="rl-num">
              飞书已发送
            </th>
            <th scope="col" className="rl-action">
              {actions ? '操作' : '详情'}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.task.id}>
              <th scope="row">
                <div className="rl-person">
                  <span className="rl-avatar" aria-hidden="true">
                    {v.task.recipient.name[0]}
                  </span>
                  <div>
                    <b>{v.task.recipient.name}</b>
                    <small>{v.task.recipient.id}</small>
                  </div>
                  <span className="rl-inline">
                    <Status task={v.task} />
                  </span>
                </div>
              </th>
              <td className="rl-state">
                <Status task={v.task} />
              </td>
              <td className="rl-num" title={v.task.metrics.map((m) => m.metricName).join('、')}>
                {v.task.metrics.length} 项<Scope v={v} />
                {!v.counts && (
                  <small className="rl-result" data-state={v.alert}>
                    {v.alert}
                  </small>
                )}
              </td>
              {risks.map((x) => (
                <td key={x} className="rl-num">
                  <strong data-level={v.counts?.[x] ? x : '无'}>{v.counts?.[x] ?? '—'}</strong>
                </td>
              ))}
              <td>
                <span className="rw-time">{v.frequency}</span>
                <small className="rl-inline">最近执行 {v.latest}</small>
              </td>
              <td className="rl-last">{v.latest}</td>
              <td className="rl-num">{v.sent} 次</td>
              <td className="rl-action">
                {actions ? actions(v.task) : <Open v={v} open={open} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
