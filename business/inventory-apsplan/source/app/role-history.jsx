import { Picker } from './warning-picker.jsx';
import { notificationState } from './warning-receipt.js';
import {
  warningText,
  warningPresentation,
  warningTimestamp,
} from '../../../shared/warning-format.mjs';
import './role-warning.css';
import React, { useState, useRef, useEffect } from 'react';
import { feishuReceiptHint } from './warning-receipt.js';
import { warningTime } from './warning-time.js';
import { risks } from './role-overview.jsx';
const date = (run) =>
  warningTime(run.delivery.sentAt || run.delivery.attempts?.at(-1)?.at || run.at);
const value = (o) =>
  Number.isFinite(o?.actualValue) ? Number(o.actualValue.toFixed(2)) + (o.unit || '') : '—';
export function Trend({ points, index, onPick }) {
  const offset = Math.floor(index / 12) * 12;
  const slice = points.slice(offset, offset + 12).reverse();
  const vals = slice.map((p) => p.item?.actualValue).filter(Number.isFinite);
  if (!vals.length) return <div className="rw-empty">这些执行记录没有可绘制的数值。</div>;
  const min = Math.min(...vals),
    max = Math.max(...vals),
    mid = (min + max) / 2,
    half = (max - min || Math.max(1, Math.abs(min) * 0.02)) / 2;
  const unit = slice.find((p) => Number.isFinite(p.item?.actualValue)).item.unit || '';
  const x = (i) => (slice.length === 1 ? 290 : 72 + (448 * i) / (slice.length - 1));
  const y = (v) => 70 - (46 * (v - mid)) / half;
  return (
    <svg
      className="rw-plot"
      viewBox="0 0 550 149"
      role="img"
      aria-label="按执行顺序展示指标值，可从下方记录选择执行时间"
    >
      {[mid + half, mid, mid - half].map((v, k) => (
        <g key={k}>
          <text x="62" y={y(v) + 4} textAnchor="end">
            {Number(v.toPrecision(5))}
            {unit}
          </text>
          <path d={'M72 ' + y(v) + 'H520'} stroke="#e3e6ea" strokeDasharray="4 4" />
        </g>
      ))}
      {slice.map(({ run, item }, i) => {
        const prev = slice[i - 1]?.item;
        const selected = offset + slice.length - 1 - i;
        return (
          <g
            key={run.id}
            data-risk={item?.level}
            onClick={() => onPick(selected)}
            style={{ cursor: 'pointer' }}
          >
            <title>
              {warningTime(run.at)} · {value(item)} · {item?.level || run.status}
            </title>
            <rect x={x(i) - 17} y="6" width="34" height="117" fill="transparent" />
            {Number.isFinite(item?.actualValue) && (
              <>
                {Number.isFinite(prev?.actualValue) && prev.unit === item.unit && (
                  <line
                    x1={x(i - 1)}
                    x2={x(i)}
                    y1={y(prev.actualValue)}
                    y2={y(item.actualValue)}
                    pointerEvents="none"
                    stroke="#586fa3"
                    strokeWidth="2.4"
                  />
                )}
                {index === selected && (
                  <path d={'M' + x(i) + ' 14V122'} stroke="#bcc4cf" strokeDasharray="3 3" />
                )}
                <circle
                  cx={x(i)}
                  cy={y(item.actualValue)}
                  r={index === selected ? 6 : 4.5}
                  stroke="white"
                  strokeWidth="1.5"
                  fill="var(--risk)"
                />
              </>
            )}
            {(i === 0 ||
              i === slice.length - 1 ||
              (slice.length >= 5 && i === Math.floor(slice.length / 2))) && (
              <text
                x={x(i)}
                y="141"
                textAnchor={i === slice.length - 1 && i !== 0 ? 'end' : 'middle'}
              >
                {warningTime(run.at).slice(5, 16)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
function Badge({ level }) {
  return (
    <span className="rd-badge" data-risk={level}>
      {level}
    </span>
  );
}
function Card({ run }) {
  const [full, toggle] = useState(false);
  const { roleResult: result, delivery: d } = run;
  const metrics = result?.metrics ?? [];
  const exceptions = ['严重', '预警'].flatMap((level) => metrics.filter((m) => m.level === level));
  const counts = result?.counts;
  const priority = exceptions[0];
  const total = exceptions.flatMap((m) =>
    m.objects.filter((o) => risks.slice(1).includes(o.level)),
  ).length;
  return (
    <article className="fs-alert">
      <header data-risk={priority?.level || '预警'}>
        <b>{d.card?.header?.title?.content}</b>
        <span>{warningTime(run.at)} 执行 · 上海时间</span>
      </header>
      <div className="fs-content">
        {priority && counts ? (
          <>
            <div>
              {run.recipient?.name}，请优先核查
              <strong>
                {priority.objects.find((o) => o.level === priority.level)?.objectName}的
                {priority.metricName}
              </strong>
              。
            </div>
            <div className="fs-counts">
              检测 {metrics.length} 项
              {['严重', '预警', '健康', '暂无数据'].map((k) =>
                k === '暂无数据' && !counts[k] ? null : (
                  <span className="rd-badge" data-risk={k} key={k}>
                    {k} {counts[k] ?? 0}
                  </span>
                ),
              )}
            </div>
            {exceptions.slice(0, 3).map((m) => {
              const o = m.objects.find((o) => o.level === m.level);
              return (
                o && (
                  <div className="fs-item" key={m.metricName}>
                    <div>
                      <Badge level={o.level} />
                      <b>{m.metricName}</b>
                      <strong>{value(o)}</strong>
                    </div>
                    <small>
                      {o.objectName} · {goal(o)} {o.change}
                    </small>
                  </div>
                )
              );
            })}
            {total > 3 && <small>另有 {total - 3} 条异常明细</small>}
            {result.suggestion && (
              <div className="fs-tip">
                <b>建议先查</b>
                {result.suggestion}
              </div>
            )}
            <button
              className="rw-btn rw-primary"
              aria-expanded={full}
              onClick={() => toggle(!full)}
            >
              {full ? '收起本次详情' : '查看本次详情'}
            </button>
            {full && (
              <div className="fs-all">
                {metrics.map((m) => (
                  <div key={m.metricName}>
                    <b>
                      {m.metricName} · {m.level}
                    </b>
                    <p>{m.missingReason}</p>
                    {m.objects.map((o) => (
                      <p key={o.objectId}>
                        {o.objectName}　{value(o)}　{o.level}　{o.dataDate}　
                        {o.analysis || o.missingReason}
                      </p>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <span className="fs-footer">
              数据截至{' '}
              {[
                ...new Set(
                  metrics.flatMap((m) => m.objects.map((o) => o.dataDate)).filter(Boolean),
                ),
              ].join('、') || '—'}
            </span>
          </>
        ) : (
          d.card?.elements?.map((e, i) => <p key={i}>{e.text?.content}</p>)
        )}
      </div>
    </article>
  );
}
function Messages({ history, metric }) {
  const sent = history.filter(
    (r) => r.delivery.messageId && notificationState(r.delivery) === '已发送',
  );
  const failed = history.filter((r) => ['发送失败', '未发送'].includes(r.delivery.status));
  const pending = history.filter((r) => notificationState(r.delivery)?.includes('待核实'));
  return (
    <section className="rd-messages">
      <div className="rd-summary">
        <div>
          飞书已发送<strong>{new Set(sent.map((r) => r.delivery.messageId)).size} 次</strong>
        </div>
        <div>
          发送失败<strong>{failed.length} 次</strong>
        </div>
        {!metric && (
          <div>
            待核实<strong>{pending.length} 次</strong>
          </div>
        )}
        <div>
          {metric ? '最近发送' : '最近成功发送'}
          <strong>{sent.map(date).sort().at(-1) || '—'}</strong>
        </div>
      </div>
      <small>
        {metric ? metric + '　' : '仅统计该角色任务发给当前接收人的消息。'}
        按成功回执去重，时间为上海时间。{sent.length > 0 && feishuReceiptHint}
      </small>
      <div className="rm-log">
        <div className="rm-head">
          {['发送时间', '接收人', '消息内容', '发送状态'].map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        {!history.length && <p>暂无消息记录</p>}
        {history.map((run, i) => {
          const d = run.delivery,
            status = notificationState(d),
            text =
              d.card?.elements?.[0]?.text?.content ||
              d.card?.header?.title?.content ||
              d.content ||
              d.reason ||
              d.error ||
              '未留存消息正文';
          return (
            <details key={d.id || i}>
              <summary>
                <span>{date(run)}</span>
                <span>{run.recipient?.name || d.recipientName || '—'}</span>
                <span className="rm-line">
                  <span>{text.split('\n')[0]}</span>
                  <em />
                </span>
                <Badge level={status === '未发送' ? '发送失败' : status} />
              </summary>
              <div className="rm-full">
                {metric || !d.card ? text : <Card run={run} />}
                {Array.isArray(d.attempts) && (
                  <div className="rm-attempts">
                    <b>投递记录 · 共 {d.attempts.length} 次尝试</b>
                    {d.attempts.map((a, k) => (
                      <div key={k}>
                        <span>{warningTime(a.at)}</span>
                        <Badge level={a.status} />
                        <span>{a.reason || a.messageId}</span>
                      </div>
                    ))}
                  </div>
                )}
                <small>
                  接收账号 {run.recipient?.id || d.receiveId || '—'}　消息回执 {d.messageId || '—'}
                </small>
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}
function Detail({ title, count, history, metric, close, children, footer }) {
  const ref = useRef(null),
    id = React.useId();
  const [mail, set] = useState(false);
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="rw-popup"
      aria-labelledby={id}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="rw-bar">
        <h2 id={id}>{title}</h2>
        <button className="rw-link" onClick={close} aria-label="关闭详情">
          ×
        </button>
      </div>
      <div className="rw-body rd-detail">
        <div className="rw-tabs rd-tabs" role="tablist" aria-label="预警详情">
          {['指标详情', '消息记录'].map((x, i) => (
            <button
              id={id + 'tab' + i}
              key={x}
              role="tab"
              aria-selected={mail === !!i}
              tabIndex={mail === !!i ? 0 : -1}
              aria-controls={id + 'panel' + i}
              onClick={() => set(!!i)}
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                e.preventDefault();
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i;
                set(!!next);
                e.currentTarget.parentElement.children[next].focus();
              }}
            >
              {x}
              <span>{i ? history.length : count}</span>
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={id + 'panel0'}
          aria-labelledby={id + 'tab0'}
          hidden={mail}
          className="rd-main"
        >
          {children}
        </div>
        <div role="tabpanel" id={id + 'panel1'} aria-labelledby={id + 'tab1'} hidden={!mail}>
          {mail && <Messages history={history} metric={metric} />}
        </div>
        <small className="rd-source">
          {metric
            ? '仅展示当前预警的检测和通知记录。'
            : '本页展示当前角色任务的授权执行记录和消息回执。'}
        </small>
      </div>
      {footer}
    </dialog>
  );
}
function goal(o) {
  return (
    o?.goal ||
    (o?.targetValue != null
      ? '健康目标 ' +
        (o.targetOperator || '') +
        (Array.isArray(o.targetValue) ? o.targetValue.join('～') : o.targetValue) +
        (o.unit || '')
      : '')
  );
}
function Chart({ name, points, object, fallback }) {
  const [index, inspect] = useState(0);
  const { run, item, metric } = points[index] || points[0] || {};
  const level = item?.level || metric?.level || run?.status || '待执行';
  const report = item?.analysis || item?.missingReason || metric?.missingReason || run?.result;
  return (
    <div className="rd-main">
      <div className="rw-line">
        <b>{name}</b>
        <Badge level={level} />
      </div>
      <div className="rd-pick">检测对象{object}</div>
      <div className="rw-line">
        <b>逐次执行趋势</b>
        <small>共 {points.length} 次执行 · 上海时间</small>
      </div>
      {!run && <p>{fallback || '暂无可追溯的检测历史。'}</p>}
      {run && (
        <div className="rd-chart">
          <div className="rw-line">
            <span>
              <strong data-check>{value(item)}</strong>
              <Badge level={level} />
            </span>
            <span>{goal(item)}</span>
          </div>
          <small>
            {warningTime(run.at)} 执行　数据截至 {item?.dataDate || '—'}
          </small>
          <p className="rd-analysis">
            {item?.change} {report}
          </p>
          {metric?.outsideDirectory > 0 && (
            <p>{metric.outsideDirectory} 个分组不在当前授权组织目录内，未参与判定和推送。</p>
          )}
          {!!metric?.unassigned?.length && <p>{metric.unassigned.join('、')}</p>}
          <Trend
            points={points.map((p) =>
              !item?.unit || p.item?.unit === item.unit ? p : { run: p.run },
            )}
            index={index}
            onPick={inspect}
          />
        </div>
      )}
      <div className="rw-line">
        <b>执行记录</b>
        <small>点击记录查看该次结果{points.length > 12 ? ' · 每组展示 12 次' : ''}</small>
      </div>
      <div className="rd-history">
        {points.map(({ run: r, item: o, metric: m }, i) => (
          <button key={r.id} aria-pressed={index === i} onClick={() => inspect(i)}>
            <span>{warningTime(r.at)}</span>
            <b>{value(o)}</b>
            <Badge level={o?.level || m?.level || r.status} />
          </button>
        ))}
      </div>
    </div>
  );
}
function ObjectView({ runs, name }) {
  const [object, choose] = useState('');
  const rows = runs.map((run) => ({
    run,
    metric: ['失败', '待核实', '执行中'].includes(run.status)
      ? undefined
      : run.roleResult?.metrics?.find((m) => m.metricName === name),
  }));
  const objects = new Map();
  for (const { metric } of rows)
    for (const o of metric?.objects ?? []) if (!objects.has(o.objectId)) objects.set(o.objectId, o);
  const selected = objects.has(object) ? object : objects.keys().next().value;
  const unit = objects.get(selected)?.unit;
  const points = rows.map(({ run, metric }) => ({
    run,
    metric,
    item: metric?.objects?.find((o) => o.objectId === selected && o.unit === unit),
  }));
  const format = (o) => (o ? [o.objectType, o.objectName].filter(Boolean).join(' · ') : '暂无数据');
  return (
    <Chart
      key={selected}
      points={points}
      name={name}
      object={
        objects.size > 1 ? (
          <Picker label="检测对象" value={selected} onChange={(e) => choose(e.target.value)}>
            {[...objects].map(([id, o]) => (
              <option key={id} value={id}>
                {format(o) + ' · ' + o.level}
              </option>
            ))}
          </Picker>
        ) : (
          <span className="rd-object">{format(objects.get(selected))}</span>
        )
      }
    />
  );
}
export function RoleHistory({ task, runs, all, last, scope, close }) {
  const [name, pick] = useState(''),
    [filter, set] = useState('');
  const history = [
    ...new Map(
      all
        .filter(
          (r) =>
            r.delivery &&
            [
              '已发送',
              '未发送',
              '发送待核实',
              '发送中，待核实',
              '发送失败',
              '待核实',
              '发送中',
              '待发送',
            ].includes(r.delivery.status),
        )
        .map((r) => [r.delivery.id || r.delivery.messageId || r.id, r]),
    ).values(),
  ];
  const metrics = task.metrics.map((m) => ({
    ...m,
    summary: ['失败', '待核实'].includes(last?.status)
      ? undefined
      : last?.roleResult?.metrics?.find((x) => x.metricName === m.metricName),
  }));
  const matches = (k) => metrics.filter((m) => !k || m.summary?.level === k);
  const visible = matches(filter),
    active = visible.find((m) => m.metricName === name) ?? visible[0];
  return (
    <Detail
      title={'角色预警详情 · ' + task.recipient.name + '（' + task.recipient.id + '）'}
      count={metrics.length}
      history={history}
      close={close}
    >
      <small>检测范围　{scope}</small>
      <div className="rw-actions rd-filters">
        {['', ...risks, '暂无数据'].map((k) => (
          <button key={k} className="rw-filter" aria-pressed={filter === k} onClick={() => set(k)}>
            {k || '全部'} {matches(k).length}
          </button>
        ))}
      </div>
      <div className="rd-columns">
        <div className="rd-list">
          {visible.map((m) => (
            <button
              key={m.metricName}
              aria-pressed={m === active}
              onClick={() => pick(m.metricName)}
            >
              <span className="rw-line">
                <b>{m.metricName}</b>
                <Badge
                  level={
                    m.summary?.level ||
                    (last?.status === '失败' ? '检测失败' : last?.status) ||
                    '待执行'
                  }
                />
              </span>
              <small>
                {Object.entries(m.labels ?? m.scope)
                  .map(([k, v]) => (v === '全部' ? '全部' + k : k + ' · ' + v))
                  .join(' × ')}
              </small>
              <small>
                {m.summary?.objects?.length ?? 0} 个对象 ·{' '}
                {last ? warningTime(last.at).slice(5, 16) : '尚未执行'}
              </small>
            </button>
          ))}
        </div>
        {active ? (
          <ObjectView key={active.metricName} name={active.metricName} runs={runs} />
        ) : (
          <p>没有匹配指标</p>
        )}
      </div>
      <small>按当前配置最近一次执行结果统计，同一指标取最高有效风险。失败或缺值时趋势断开。</small>
    </Detail>
  );
}
export function MetricHistory({ event, context, close, onAnalyze, onCloseEvent }) {
  const item = warningPresentation(event),
    task = item.task;
  const [busy, pending] = useState(false),
    [notice, tell] = useState('');
  const name = item.metricName || item.metric || task?.metric || '—';
  const history = [...(item.history || [])].sort(
    (a, b) => warningTimestamp(b.at) - warningTimestamp(a.at),
  );
  const points = history.map((h, i) => {
    const match = String(warningText(h.value) ?? '')
      .trim()
      .match(/^(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([^\d]*)$/);
    const unit = match?.[2] || h.unit || item.unit || '';
    const actualValue =
      !match || /失败|待核实|暂无数据|缺数/.test(h.status)
        ? null
        : Number(match[1].replaceAll(',', ''));
    return {
      run: { id: i, at: h.at, status: h.status, result: h.result },
      item: {
        actualValue,
        unit,
        level: h.status,
        analysis: h.analysis || (!i && item.diagnosis) || h.result,
        goal: h.target || item.target,
        dataDate: warningTime(
          warningPresentation(h).cutoffNote || h.cutoff || (!i && context?.cutoff),
          '—',
        ),
      },
    };
  });
  const messages = (item.notifications || [])
    .map((d) => ({ at: d.attemptedAt || d.at, delivery: d }))
    .sort(
      (a, b) =>
        warningTimestamp(b.delivery.sentAt || b.at) - warningTimestamp(a.delivery.sentAt || a.at),
    );
  async function finish() {
    if (busy) return;
    pending(true);
    tell('正在关闭预警…');
    try {
      await onCloseEvent();
      close();
    } catch (e) {
      tell(e.message || '关闭失败，请稍后重试');
      pending(false);
    }
  }
  return (
    <Detail
      title={'指标预警详情 · ' + name}
      count={1}
      history={messages}
      metric={name + ' · ' + item.scope}
      close={close}
      footer={
        <div className="rw-foot">
          {onCloseEvent && (
            <>
              <span role="status">{notice}</span>
              <button className="rw-btn" disabled={busy} onClick={finish}>
                关闭预警
              </button>
            </>
          )}
          <button className="rw-btn" onClick={close}>
            关闭
          </button>
          <button
            className="rw-btn rw-primary"
            onClick={() => {
              close();
              onAnalyze();
            }}
          >
            AI 分析
          </button>
        </div>
      }
    >
      <div className="rd-columns">
        <div className="rd-list">
          <div className="rd-event">
            <span className="rw-line">
              <b>{name}</b>
              <Badge level={item.level || '预警'} />
            </span>
            <small>
              {item.scope} · {item.metricName ? warningText(item.metric) : item.value || '—'} ·{' '}
              {item.eventStatus}
            </small>
          </div>
          <dl className="rd-facts">
            {[
              ['触发依据', item.range],
              ['与目标差距', item.gap],
              ['首次触发', warningTime(item.first)],
              ['累计触发', item.hits ?? item.checkCount],
              ['来源检测任务', [task?.name, task?.scope].filter(Boolean).join(' · ') || '—'],
            ].map(([k, v]) => (
              <React.Fragment key={k}>
                <dt>{k}</dt>
                <dd>{warningText(v) ?? '—'}</dd>
              </React.Fragment>
            ))}
          </dl>
        </div>
        <Chart
          name={name}
          fallback={item.diagnosis}
          points={points}
          object={
            <span className="rd-object">
              {[task?.scope || item.scopeType, item.scope].filter(Boolean).join(' · ')}
            </span>
          }
        />
      </div>
    </Detail>
  );
}
