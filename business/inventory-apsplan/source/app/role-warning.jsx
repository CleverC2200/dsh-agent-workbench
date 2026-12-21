import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  warningMetricNames,
  warningMetricInfo,
  warningDetectionScopes,
  warningScopeError,
} from '../../../shared/warning-metrics.mjs';
import { warningTime } from './warning-time.js';
import './role-warning.css';

const catalog = warningMetricNames.map(warningMetricInfo);
const kinds = { 基地: 'product', 品类: 'product', 大区: 'region', 省区: 'region', 分仓: 'branch' };
const scopeText = (m) =>
  Object.entries(m.labels ?? m.scope)
    .map(([d, label]) => d + ' · ' + label)
    .join(' × ');
const metricRow = (name, dimension) => ({
  metricName: name,
  dimension,
  scope: Object.fromEntries(
    dimension
      .split('*')
      .filter(Boolean)
      .map((d) => [d, '全部']),
  ),
});

function Person({ api, recipient, select, disabled }) {
  const [keyword, set] = useState(''),
    [people, list] = useState([]),
    [error, notice] = useState(''),
    [page, go] = useState(1),
    [more, next] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      if (!keyword.trim()) return;
      try {
        const data = await api({
          op: 'people',
          keyword: keyword.trim(),
          pageNo: page,
          pageSize: 10,
        });
        if (active) {
          list((old) => (page === 1 ? data.people : [...old, ...data.people]));
          next(data.hasMore);
          notice(data.people.length ? '' : '没有匹配人员');
        }
      } catch (e) {
        if (active) notice(e.message);
      }
    }, 270);
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [api, keyword, page]);
  return (
    <fieldset>
      <legend>接收人</legend>
      {recipient ? (
        <>
          <strong>
            {recipient.name} · {recipient.id}
          </strong>
          {!disabled && (
            <button type="button" onClick={() => select(null)}>
              重新选择
            </button>
          )}
        </>
      ) : (
        <>
          <label>
            姓名或 GEA 账号
            <input
              type="search"
              value={keyword}
              onChange={(e) => {
                set(e.target.value);
                go(1);
                list([]);
                next(false);
                notice('');
              }}
            />
          </label>
          {people.map((p) => (
            <button
              key={p.username}
              type="button"
              onClick={async () => {
                try {
                  if (!(await api({ op: 'recipient-check', username: p.username })).mapped)
                    throw Error('该账号未绑定飞书');
                  select({ id: p.username, name: p.realname });
                  set('');
                  list([]);
                  notice('');
                } catch (e) {
                  notice(e.message);
                }
              }}
            >
              {p.realname} · {p.username} · {p.orgCodeTxt}
            </button>
          ))}
          {more && (
            <button type="button" onClick={() => go(page + 1)}>
              加载更多
            </button>
          )}
        </>
      )}
      <span role="status">{error}</span>
    </fieldset>
  );
}
function RoleForm({ api, supported, task, tasks, label, cancel, edit, submit, busy, reason }) {
  const [person, choose] = useState(task?.recipient),
    [keyword, search] = useState(''),
    [selected, only] = useState(false);
  const [rows, set] = useState(
    task?.metrics
      .map((m) => metricRow(m.metricName, m.dimensions?.join('*') ?? m.dimension))
      .map((m, i) => ({ ...m, scope: task.metrics[i].scope })) ?? [],
  );
  const [schedule, change] = useState(
    task?.schedule ?? { frequency: 'daily', time: '09:00', days: ['1'], monthday: 1, interval: 1 },
  );
  const [options, fill] = useState({});
  const needed = [...new Set(rows.flatMap((m) => Object.keys(m.scope).map((d) => kinds[d])))]
    .sort()
    .join(',');
  useEffect(() => {
    let active = true;
    for (const kind of needed.split(',').filter(Boolean))
      api({ op: 'scope-options', kind })
        .then((items) => {
          if (active) fill((v) => ({ ...v, [kind]: items }));
        })
        .catch(() => {
          if (active) fill((v) => ({ ...v, [kind]: [] }));
        });
    return () => {
      active = false;
    };
  }, [needed, api]);
  const scopesFor = (m) =>
    supported && !supported.includes(m.selectionName) ? [] : warningDetectionScopes(m);
  const duplicate = person && tasks.find((t) => t.recipient.id === person.id && task?.id !== t.id);
  const update = (value) => change({ ...schedule, ...value });
  return (
    <form
      aria-label="角色预警配置"
      onSubmit={(e) => {
        e.preventDefault();
        submit({
          kind: 'role',
          id: task?.id,
          recipient: person,
          metrics: rows,
          schedule,
          frequency: label(schedule),
        });
      }}
    >
      <h3>{task ? '修改' : '新增'}角色预警</h3>
      <Person api={api} disabled={!!task} recipient={person} select={choose} />
      {duplicate && (
        <button type="button" onClick={() => edit(duplicate)}>
          该接收人已有预警，去编辑
        </button>
      )}
      <fieldset>
        <legend>检测指标 · 已选 {rows.length}</legend>
        {supported && (
          <small>仅可选择已接入取数核验的指标。保存时校验接收人的 GEA 数据权限。</small>
        )}
        <search>
          <label>
            查找指标
            <input type="search" value={keyword} onChange={(e) => search(e.target.value)} />
          </label>
          <label>
            <input type="checkbox" checked={selected} onChange={(e) => only(e.target.checked)} />
            仅看已选
          </label>
        </search>
        <section className="role-catalog">
          {catalog.map((m) => {
            const name = m.selectionName;
            const checked = rows.some((x) => x.metricName === name);

            if ((selected && !checked) || !name.includes(keyword.trim())) return null;
            const scopes = scopesFor(m);
            return (
              <div key={m.recordId}>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && !scopes.length}
                    onChange={(e) =>
                      set(
                        e.target.checked
                          ? [...rows, metricRow(name, scopes.length === 1 ? scopes[0] : '')]
                          : rows.filter((x) => x.metricName !== name),
                      )
                    }
                  />
                  {name}
                </label>
                {!scopes.length && (
                  <small>
                    {warningDetectionScopes(m).length
                      ? '暂未接入该指标取数核验'
                      : warningScopeError(m, '')}
                  </small>
                )}
                <details>
                  <summary>指标说明</summary>
                  {[m.definition, m.formula, m.measureRules, m.exclusions, m.source]
                    .filter(Boolean)
                    .map((x, i) => (
                      <p key={i}>{x}</p>
                    ))}
                </details>
              </div>
            );
          })}
        </section>
      </fieldset>
      {rows.length > 0 && (
        <fieldset>
          <legend>预警维度与范围</legend>
          {rows.map((row) => {
            const name = row.metricName;
            const replace = (m) => set(rows.map((x) => (x === row ? m : x)));
            const scopes = scopesFor(warningMetricInfo(name));
            return (
              <div key={name} className="role-line">
                <strong>{name}</strong>
                {scopes.length === 1 && row.dimension === scopes[0] ? (
                  <span>维度 · {row.dimension.replace('*', '×')}</span>
                ) : !scopes.length ? (
                  <span>当前指标没有可核验的取数范围，请移除后重新选择</span>
                ) : (
                  <label>
                    维度
                    <select
                      required
                      value={scopes.includes(row.dimension) ? row.dimension : ''}
                      onChange={(e) => replace(metricRow(name, e.target.value))}
                    >
                      <option value="">请选择维度</option>
                      {scopes.map((s) => (
                        <option key={s} value={s}>
                          {s.replace('*', '×')}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {row.dimension && scopes.length > 0 && !scopes.includes(row.dimension) && (
                  <small>原维度已失效，请重新选择</small>
                )}
                {scopes.includes(row.dimension) &&
                  Object.entries(row.scope).map(([d, v]) => {
                    const allowed = options[kinds[d]]?.filter((o) => o.type === d);
                    return (
                      <label key={d}>
                        {d}
                        <select
                          value={v}
                          disabled={!allowed?.length}
                          onChange={(e) =>
                            replace({ ...row, scope: { ...row.scope, [d]: e.target.value } })
                          }
                        >
                          <option value="全部">
                            {allowed?.length
                              ? '全部授权对象'
                              : allowed
                                ? '暂无授权对象或目录不可用'
                                : '正在加载'}
                          </option>
                          {v !== '全部' && !allowed?.some((o) => o.id === v) && (
                            <option value={v} disabled>
                              原范围待核实
                            </option>
                          )}
                          {allowed?.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                <button type="button" onClick={() => set(rows.filter((x) => x !== row))}>
                  移除
                </button>
              </div>
            );
          })}
        </fieldset>
      )}
      <fieldset>
        <legend>预警时间 · 上海时间</legend>
        <label>
          频次
          <select
            value={schedule.frequency}
            onChange={(e) => update({ frequency: e.target.value })}
          >
            {Object.entries({
              daily: '每天',
              workdays: '工作日',
              weekly: '每周',
              monthly: '每月',
              interval: '间隔',
            }).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {schedule.frequency === 'weekly' &&
          [1, 2, 3, 4, 5, 6, 7].map((i) => (
            <label key={i}>
              <input
                type="checkbox"
                checked={schedule.days?.includes(String(i)) ?? false}
                onChange={(e) =>
                  update({
                    days: e.target.checked
                      ? [...(schedule.days ?? []), String(i)]
                      : schedule.days.filter((x) => x !== String(i)),
                  })
                }
              />
              周{'一二三四五六日'[i - 1]}
            </label>
          ))}
        {schedule.frequency === 'monthly' && (
          <label>
            每月几日
            <input
              required
              type="number"
              min="1"
              max="28"
              value={schedule.monthday ?? ''}
              onChange={(e) => update({ monthday: e.target.value })}
            />
          </label>
        )}
        {schedule.frequency === 'interval' ? (
          <label>
            间隔小时
            <input
              required
              type="number"
              min="1"
              max="23"
              value={schedule.interval ?? ''}
              onChange={(e) => update({ interval: e.target.value })}
            />
          </label>
        ) : (
          <label>
            时间
            <input
              required
              type="time"
              value={schedule.time}
              onChange={(e) => update({ time: e.target.value })}
            />
          </label>
        )}
        <output>{label(schedule)}</output>
      </fieldset>
      <button type="button" disabled={busy} onClick={cancel}>
        取消
      </button>
      <button
        type="submit"
        disabled={
          busy ||
          !!duplicate ||
          !person ||
          !rows.length ||
          rows.some(
            (row) =>
              !scopesFor(warningMetricInfo(row.metricName)).includes(row.dimension) ||
              Object.entries(row.scope).some(
                ([d, v]) =>
                  !options[kinds[d]]?.some((o) => o.type === d && (v === '全部' || v === o.id)),
              ),
          )
        }
      >
        {reason ? '保存为停用配置' : '保存角色预警'}
      </button>
    </form>
  );
}

function Manager({
  api,
  tasks: initial,
  onChange,
  label,
  canWrite,
  confirmDelete,
  reason,
  supported,
  create,
}) {
  const [tasks, set] = useState(initial),
    [task, edit] = useState(create ? null : undefined),
    [keyword, search] = useState(''),
    [message, notice] = useState(''),
    [busy, pending] = useState(false);
  async function act(request) {
    if (busy) return;
    pending(true);
    notice('');
    try {
      const result = await api(request);
      const state = await api({ op: 'list' });
      const roles = state.tasks.filter((t) => t.kind === 'role');
      set(roles);
      onChange(roles);
      edit(undefined);
      notice(request.op === 'run' ? '已提交检测' : result.scheduleActivationError || '配置已更新');
      window.dispatchEvent(new Event('gea-detection-updated'));
    } catch (e) {
      notice(e.message);
    } finally {
      pending(false);
    }
  }
  return (
    <div className="role-config">
      {reason && <p>{reason}</p>}
      {task !== undefined ? (
        <RoleForm
          key={task?.id ?? 'new'}
          {...{ api, task, tasks, label, edit, busy, reason, supported }}
          cancel={() => {
            edit(undefined);
            notice('');
          }}
          submit={(value) => act({ op: 'save', task: value })}
        />
      ) : (
        <>
          <search>
            <label>
              接收人或检测指标
              <input type="search" value={keyword} onChange={(e) => search(e.target.value)} />
            </label>
            <button disabled={!canWrite || busy} onClick={() => edit(null)}>
              ＋ 新增角色预警
            </button>
          </search>
          {tasks
            .filter((t) =>
              [t.recipient.name, t.recipient.id, ...t.metrics.map((m) => m.metricName)].some((v) =>
                v.includes(keyword.trim()),
              ),
            )
            .map((t) => (
              <article key={t.id}>
                <strong>
                  {t.recipient.name} · {t.recipient.id}
                </strong>
                　{t.enabled ? '已启用' : '已停用'}　{label(t.schedule)}
                <p>{t.metrics.map((m) => m.metricName + '（' + scopeText(m) + '）').join('、')}</p>
                <button disabled={!canWrite || busy} onClick={() => edit(t)}>
                  修改
                </button>
                <button
                  disabled={!canWrite || busy || (!t.enabled && !!reason)}
                  onClick={() => act({ op: 'toggle', id: t.id })}
                >
                  {t.enabled ? '停用' : '启用'}
                </button>
                <button
                  disabled={!canWrite || busy || !t.enabled || !!reason}
                  onClick={() => act({ op: 'run', id: t.id, requestKey: crypto.randomUUID() })}
                >
                  立即执行
                </button>
                <button
                  disabled={!canWrite || busy}
                  onClick={() =>
                    confirmDelete(
                      '删除角色预警',
                      '确认删除 ' + t.recipient.name + ' 的角色任务？执行记录将保留。',
                      () => act({ op: 'delete', id: t.id }),
                    )
                  }
                >
                  删除
                </button>
              </article>
            ))}
          {!tasks.length && <p>尚未配置角色预警</p>}
        </>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
export function mountRoles(main, props) {
  const host = document.createElement('section');
  main.replaceChildren(host);
  const root = createRoot(host);
  root.render(<Manager {...props} />);
  return () => root.unmount();
}
function RoleHistory({ task, runs }) {
  const [name, pick] = useState(task.metrics[0].metricName),
    [object, choose] = useState(''),
    [messages, show] = useState(false),
    [filter, set] = useState('');
  const rows = runs.map((run) => ({
    run,
    metric: run.roleResult?.metrics.find((m) => m.metricName === name),
  }));
  const objects = new Map(
    rows.flatMap(({ metric }) => metric?.objects.map((o) => [o.objectId, o.objectName]) ?? []),
  );
  const selected = objects.has(object) ? object : objects.keys().next().value;
  const points = rows.map(({ run, metric }) => ({
    run,
    item: metric?.objects.find((o) => o.objectId === selected),
    metric,
  }));
  const messagesById = new Map();
  for (const run of runs) {
    const d = run.delivery;
    if (!d || !d.card || !['已发送', '未发送', '发送待核实', '发送中，待核实'].includes(d.status))
      continue;
    const key = d.messageId || d.id;
    if (!messagesById.has(key)) messagesById.set(key, run);
  }
  const history = [...messagesById.values()];
  const sent = history.filter((r) => r.delivery.messageId);
  const failed = history.filter(
    (r) => r.delivery.status === '未发送' && r.delivery.attempts?.some((a) => a.submitted),
  );
  const vals = points.map((p) => p.item?.actualValue).filter(Number.isFinite);
  const min = Math.min(...vals),
    max = Math.max(...vals);
  const last = runs.find((r) => r.status !== '执行中');
  return (
    <section>
      <button aria-pressed={!messages} onClick={() => show(false)}>
        指标详情
      </button>
      <button aria-pressed={messages} onClick={() => show(true)}>
        消息记录（{history.length}）
      </button>
      {messages ? (
        <>
          <p>
            成功 {sent.length} 次 · 失败 {failed.length} 次 · 最近成功{' '}
            {sent.length
              ? warningTime(
                  sent
                    .map((r) => r.delivery.sentAt)
                    .sort()
                    .at(-1),
                )
              : '—'}
          </p>
          {history.map((r) => (
            <details key={r.id}>
              <summary>
                {warningTime(r.delivery.sentAt || r.delivery.attempts?.at(-1)?.at || r.at)} ·{' '}
                {r.recipient?.name} · {r.delivery.status} ·{' '}
                {r.delivery.card?.header?.title?.content}
              </summary>
              <p>{r.delivery.card?.elements?.[0]?.text?.content}</p>
              {r.delivery.attempts?.map((a, i) => (
                <p key={i}>
                  {warningTime(a.at)} · {a.status} {a.reason} {a.messageId}
                </p>
              ))}
            </details>
          ))}
        </>
      ) : (
        <>
          <label>
            风险
            <select
              value={filter}
              onChange={(e) => {
                const v = e.target.value;
                set(v);
                pick(
                  task.metrics.find(
                    (m) =>
                      !v ||
                      last?.roleResult?.metrics.some(
                        (o) => o.metricName === m.metricName && o.level === v,
                      ),
                  )?.metricName ?? '',
                );
                choose('');
              }}
            >
              {['', '严重', '预警', '健康', '暂无数据'].map((x) => (
                <option key={x} value={x}>
                  {x || '全部'}
                </option>
              ))}
            </select>
          </label>
          {task.metrics.map((m) => {
            const level = last?.roleResult?.metrics.find(
              (o) => o.metricName === m.metricName,
            )?.level;
            return (
              (!filter || level === filter) && (
                <button
                  key={m.metricId}
                  aria-pressed={m.metricName === name}
                  onClick={() => {
                    pick(m.metricName);
                    choose('');
                  }}
                >
                  {m.metricName} · {scopeText(m)} {level}
                </button>
              )
            );
          })}
          <p>
            {!name ? (
              '没有匹配指标'
            ) : objects.size > 1 ? (
              <label>
                检测对象
                <select value={selected} onChange={(e) => choose(e.target.value)}>
                  {[...objects].map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              objects.get(selected) || '暂无数据'
            )}
          </p>
          {name && vals.length > 0 && (
            <svg viewBox="0 0 500 110" aria-label="执行趋势，逐次值见下方记录" role="img">
              {points.map(({ run, item }, i) => {
                const x = (n) => 490 - (480 * n) / Math.max(1, points.length - 1),
                  y = (v) => (max === min ? 55 : 100 - (90 * (v - min)) / (max - min));
                const previous = points[i - 1]?.item;
                return (
                  Number.isFinite(item?.actualValue) && (
                    <g key={run.id} stroke="currentColor">
                      {Number.isFinite(previous?.actualValue) && previous.unit === item.unit && (
                        <line
                          x1={x(i - 1)}
                          x2={x(i)}
                          y1={y(previous.actualValue)}
                          y2={y(item.actualValue)}
                        />
                      )}
                      <circle
                        cx={x(i)}
                        cy={y(item.actualValue)}
                        r="4"
                        onClick={() => {
                          const d = document.getElementById('role-' + run.id);
                          if (d) {
                            d.open = true;
                            d.focus();
                          }
                        }}
                      />
                    </g>
                  )
                );
              })}
            </svg>
          )}
          {name &&
            points.map(({ run, item, metric }) => (
              <details key={run.id} id={'role-' + run.id} tabIndex={-1}>
                <summary>
                  {warningTime(run.at)} · {run.status} ·{' '}
                  {item?.actualValue == null ? '—' : item.actualValue + item.unit} {item?.level}
                </summary>
                {metric?.outsideDirectory > 0 && (
                  <p>
                    有 {metric.outsideDirectory} 个分组不在当前授权组织目录内，未参与判定和推送。
                  </p>
                )}
                {metric?.unassigned?.length > 0 && <p>{metric.unassigned.join('、')}</p>}
                {item?.change && (
                  <p>
                    {item.change}
                    {Number.isFinite(item.previousValue)
                      ? ' · 上次 ' + item.previousValue + item.unit
                      : ''}
                  </p>
                )}
                {item && (
                  <p>
                    目标 {item.targetOperator}
                    {String(item.targetValue ?? '—')} · 截至 {item.dataDate || '—'}
                  </p>
                )}
                <p>
                  {item?.analysis || item?.missingReason || metric?.missingReason || run.result}{' '}
                  {run.delivery?.status} {run.delivery?.reason}
                </p>
              </details>
            ))}
        </>
      )}
    </section>
  );
}
export function RolePanel({ state, children }) {
  const [role, toggle] = useState(false),
    [list, layout] = useState(false),
    [detail, open] = useState('');
  const tasks = state.tasks?.filter((t) => t.kind === 'role') ?? [];
  return (
    <>
      <div className="role-switch">
        <button aria-pressed={!role} onClick={() => toggle(false)}>
          指标预警
        </button>
        <button aria-pressed={role} onClick={() => toggle(true)}>
          角色预警（{tasks.length}）
        </button>
      </div>
      {!role ? (
        children
      ) : (
        <div className="role-config">
          <button aria-pressed={!list} onClick={() => layout(false)}>
            平铺
          </button>
          <button aria-pressed={list} onClick={() => layout(true)}>
            列表
          </button>
          {!tasks.length && <p>尚未配置角色预警，请在预警管理中添加。</p>}
          <div className={list ? '' : 'role-grid'}>
            {tasks.map((t) => {
              const all = state.runs
                .filter((r) => r.taskId === t.id && r.kind === 'role')
                .sort((a, b) => b.at.localeCompare(a.at));
              const runs = all.filter((r) => r.configVersion === t.configVersion);
              const last = runs.find((r) => r.status !== '执行中');
              const counts = last?.roleResult?.counts;
              return (
                <article key={t.id}>
                  <strong>{t.recipient.name}</strong> · {t.enabled ? '已启用' : '已停用'} ·{' '}
                  {t.frequency}
                  <p>
                    {t.metrics.length} 项指标 · {t.metrics.map(scopeText).join('、')}
                  </p>
                  <p>
                    {counts
                      ? Object.entries(counts)
                          .map(([key, n]) => key + ' ' + n)
                          .join(' · ')
                      : last?.status === '失败'
                        ? '检测失败'
                        : (last?.status ?? runs[0]?.status ?? '待执行')}
                  </p>
                  <p>
                    {runs[0]?.status === '执行中' && last ? '执行中 · ' : ''}
                    {last?.roleResult?.objectGaps
                      ? '缺数对象 ' + last.roleResult.objectGaps + ' 个 · '
                      : ''}
                    最近执行 {runs.length ? warningTime(runs[0].at) : '—'} · 飞书发送{' '}
                    {new Set(all.map((r) => r.delivery?.messageId).filter(Boolean)).size} 次
                  </p>
                  <button
                    aria-expanded={detail === t.id}
                    onClick={() => open(detail === t.id ? '' : t.id)}
                  >
                    {detail === t.id ? '收起' : '详情'}
                  </button>
                  {detail === t.id && <RoleHistory key={t.configVersion} task={t} runs={runs} />}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
