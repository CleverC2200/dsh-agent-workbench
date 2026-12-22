import React, { useState, useRef, useEffect } from 'react';
import { feishuReceiptHint } from './warning-receipt.js';
import { warningTime } from './warning-time.js';
import { risks } from './role-overview.jsx';
const date = (run) =>
  warningTime(run.delivery.sentAt || run.delivery.attempts?.at(-1)?.at || run.at);
const value = (o) =>
  Number.isFinite(o?.actualValue) ? Number(o.actualValue.toFixed(2)) + (o.unit || '') : '—';
function Messages({ history }) {
  const sent = history.filter((r) => r.delivery.messageId);
  const failed = history.filter(
    (r) => r.delivery.status === '未发送' && r.delivery.attempts?.some((a) => a.submitted),
  );
  const pending = history.filter(
    (r) => !r.delivery.messageId && r.delivery.status.includes('待核实'),
  );
  return (
    <>
      <div className="rw-delivery">
        {[
          ['飞书已发送', sent.length + ' 次'],
          ['发送失败', failed.length + ' 次'],
          ['待核实', pending.length + ' 次'],
          ['最近成功发送', sent.map(date).sort().at(-1) || '—'],
        ].map(([label, n]) => (
          <span key={label}>
            {label}
            <b>{n}</b>
          </span>
        ))}
      </div>
      <p>按成功回执去重，时间为上海时间。{sent.length > 0 && feishuReceiptHint}</p>
      <div className="rw-receipt">
        <b>发送时间</b>
        <b>接收人</b>
        <b>消息内容</b>
        <b>发送状态</b>
      </div>
      {!history.length && <p>暂无消息记录</p>}
      {history.map(({ delivery: d, ...run }) => (
        <details key={run.id}>
          <summary className="rw-receipt">
            <span>{date({ ...run, delivery: d })}</span>
            <span>{run.recipient?.name}</span>
            <span>
              {d.card.elements?.[0]?.text?.content?.split('\n')[0] || d.card.header?.title?.content}
            </span>
            <span data-tone={d.messageId ? '健康' : '预警'}>{d.status}</span>
          </summary>
          <div className="rw-snapshot">
            <div>
              <strong>{d.card.header?.title?.content}</strong>
              {d.card.elements?.map((e, i) => (
                <p key={i}>{e.text?.content}</p>
              ))}
            </div>
            <b>投递记录 · 共 {d.attempts?.length || 0} 次尝试</b>
            {d.attempts?.map((a, i) => (
              <p key={i}>
                {warningTime(a.at)}　{a.status} {a.reason} {a.messageId}
              </p>
            ))}
            <small>
              接收账号 {run.recipient?.id || '—'}　消息回执 {d.messageId || '—'}
            </small>
          </div>
        </details>
      ))}
    </>
  );
}
export function Trend({ points, index, onPick }) {
  const vals = points.map((p) => p.item?.actualValue).filter(Number.isFinite);
  if (!vals.length) return null;
  const min = Math.min(...vals),
    max = Math.max(...vals);
  const x = (i) => (points.length === 1 ? 290 : 542 - (474 * i) / (points.length - 1));
  const y = (v) => (max === min ? 66 : 118 - (102 * (v - min)) / (max - min));
  return (
    <svg
      className="rw-plot"
      viewBox="0 0 560 151"
      role="img"
      aria-label="执行趋势，逐次值见下方记录"
    >
      {(max === min ? [min] : [min, (min + max) / 2, max]).map((v) => (
        <g key={v}>
          <text x="2" y={y(v) + 4}>
            {Number(v.toFixed(2))}
          </text>
          <path d={'M68 ' + y(v) + 'h474'} stroke="#d5dce5" strokeDasharray="4 4" />
        </g>
      ))}
      {points.map(({ run, item }, i) => {
        const prev = points[i - 1]?.item;
        return (
          Number.isFinite(item?.actualValue) && (
            <g key={run.id} data-tone={item.level}>
              {Number.isFinite(prev?.actualValue) && prev.unit === item.unit && (
                <line
                  x1={x(i - 1)}
                  x2={x(i)}
                  y1={y(prev.actualValue)}
                  y2={y(item.actualValue)}
                  stroke="#7089b1"
                  strokeWidth="2"
                />
              )}
              <circle
                cx={x(i)}
                cy={y(item.actualValue)}
                r={index === i ? 6 : 4}
                stroke="white"
                fill="currentColor"
                onClick={() => onPick(i)}
              >
                <title>
                  {warningTime(run.at)} · {value(item)}
                </title>
              </circle>
            </g>
          )
        );
      })}
      <text x="64" y="144">
        {warningTime(points.at(-1).run.at).slice(5, 16)}
      </text>
      {points.length > 1 && (
        <text textAnchor="end" x="548" y="144">
          {warningTime(points[0].run.at).slice(5, 16)}
        </text>
      )}
    </svg>
  );
}
function ObjectView({ runs, name }) {
  const [object, choose] = useState(''),
    [index, inspect] = useState(0);
  const rows = runs.map((run) => ({
    run,
    metric: ['失败', '待核实', '执行中'].includes(run.status)
      ? undefined
      : run.roleResult?.metrics.find((m) => m.metricName === name),
  }));
  const objects = new Map();
  for (const { metric } of rows)
    for (const o of metric?.objects ?? []) if (!objects.has(o.objectId)) objects.set(o.objectId, o);
  const selected = objects.has(object) ? object : objects.keys().next().value;
  const unit = objects.get(selected)?.unit;
  const points = rows.map(({ run, metric }) => ({
    run,
    metric,
    item: metric?.objects.find((o) => o.objectId === selected && o.unit === unit),
  }));
  const { item, run: current, metric } = points[index] ?? points[0] ?? {};
  const report = item?.analysis || item?.missingReason || metric?.missingReason || current?.result;
  return (
    <div className="rw-object">
      <div className="rw-between">
        <strong>{name}</strong>
        <span className="rw-badge" data-tone={item?.level}>
          {item?.level ?? current?.status ?? '待执行'}
        </span>
      </div>
      {objects.size > 1 ? (
        <label>
          检测对象
          <select
            value={selected}
            onChange={(e) => {
              choose(e.target.value);
              inspect(0);
            }}
          >
            {[...objects].map(([id, o]) => (
              <option key={id} value={id}>
                {o.objectType} · {o.objectName} · {o.level}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>{objects.get(selected)?.objectName || '暂无数据'}</p>
      )}
      {current && (
        <>
          <b>逐次执行趋势</b>
          <div className="rw-chart">
            <strong>{value(item)}</strong>{' '}
            {item?.targetValue != null && (
              <span>
                目标 {item.targetOperator}
                {item.targetValue}
                {item.unit}
              </span>
            )}
            <p>
              {warningTime(current.at)} 执行　数据截至 {item?.dataDate || '—'}
            </p>
            {item?.change}{' '}
            {Number.isFinite(item?.previousValue) &&
              ' · 上次 ' + value({ ...item, actualValue: item.previousValue })}
            <p>{report}</p>
            <Trend points={points} index={index} onPick={inspect} />
          </div>
          <div className="rw-between">
            <b>执行记录</b>
            <small>点击记录查看该次结果</small>
          </div>
        </>
      )}
      {points.map(({ run, item: o, metric: m }, i) => (
        <details
          key={run.id}
          onToggle={(e) => {
            if (e.currentTarget.open) inspect(i);
          }}
        >
          <summary aria-current={i === index}>
            <span>{warningTime(run.at)}</span>
            <b>{value(o)}</b>
            <span className="rw-badge" data-tone={o?.level}>
              {o?.level || run.status}
            </span>
          </summary>
          {m?.outsideDirectory > 0 && (
            <p>{m.outsideDirectory} 个分组不在当前授权组织目录内，未参与判定和推送。</p>
          )}
          {m?.unassigned?.length > 0 && <p>{m.unassigned.join('、')}</p>}
          <p>
            {o?.analysis || o?.missingReason || m?.missingReason || run.result}　
            {run.delivery?.status} {run.delivery?.reason}
          </p>
        </details>
      ))}
    </div>
  );
}
export function RoleHistory({ task, runs, all, last, scope, close }) {
  const dialog = useRef(null);
  const [name, pick] = useState(''),
    [messages, show] = useState(false),
    [filter, set] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  const byId = new Map();
  for (const r of all) {
    const d = r.delivery;
    if (!d?.card || !['已发送', '未发送', '发送待核实', '发送中，待核实'].includes(d.status))
      continue;
    const key = d.messageId || d.id || r.id;
    if (!byId.has(key)) byId.set(key, r);
  }
  const metrics = task.metrics.map((m) => ({
    ...m,
    summary: ['失败', '待核实'].includes(last?.status)
      ? undefined
      : last?.roleResult?.metrics.find((x) => x.metricName === m.metricName),
  }));
  const matches = (k) => metrics.filter((m) => !k || m.summary?.level === k);
  const visible = matches(filter);
  const active = visible.find((m) => m.metricName === name) ?? visible[0];
  return (
    <dialog
      className="rw-details role-config"
      aria-labelledby="rw-title"
      ref={dialog}
      onClose={close}
    >
      <div className="rw-between">
        <h3 id="rw-title">
          角色预警详情 · {task.recipient.name}（{task.recipient.id}）
        </h3>
        <button aria-label="关闭详情" onClick={() => dialog.current.close()}>
          ×
        </button>
      </div>
      <div className="role-switch">
        <button aria-pressed={!messages} onClick={() => show(false)}>
          指标详情 <b>{metrics.length}</b>
        </button>
        <button aria-pressed={messages} onClick={() => show(true)}>
          消息记录 <b>{byId.size}</b>
        </button>
      </div>
      {messages ? (
        <Messages history={[...byId.values()]} />
      ) : (
        <>
          <p>检测范围　{scope}</p>
          <div className="rw-pills">
            {['', ...risks, '暂无数据'].map((k) => (
              <button key={k} aria-pressed={filter === k} onClick={() => set(k)}>
                {k || '全部'} {matches(k).length}
              </button>
            ))}
          </div>
          <div className="rw-body">
            <div>
              {visible.map((m) => (
                <button
                  key={m.metricName}
                  aria-pressed={active === m}
                  onClick={() => pick(m.metricName)}
                >
                  <span className="rw-between">
                    <strong>{m.metricName}</strong>
                    <span className="rw-badge" data-tone={m.summary?.level}>
                      {m.summary?.level || last?.status || '待执行'}
                    </span>
                  </span>
                  <small>
                    {Object.entries(m.labels ?? m.scope)
                      .map(([k, v]) => k + ' · ' + v)
                      .join(' × ')}
                  </small>
                  <small>
                    {m.summary?.objects.length ?? 0} 个对象 ·{' '}
                    {last ? warningTime(last.at) : '尚未执行'}
                  </small>
                </button>
              ))}
            </div>
            {active ? (
              <ObjectView key={active.metricName} runs={runs} name={active.metricName} />
            ) : (
              <p>没有匹配指标</p>
            )}
          </div>
          <p>按当前配置最近一次执行结果统计，同一指标取最高有效风险。失败或缺值时趋势断开。</p>
        </>
      )}
    </dialog>
  );
}
