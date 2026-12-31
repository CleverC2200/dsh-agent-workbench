import { Picker } from './warning-picker.jsx';
import { Search, Info } from 'lucide-react';
import { RoleCards, RoleTable, viewOf, ViewSwitch } from './role-overview.jsx';
import { monitorScheduleLabel } from './role-schedule.js';
import { RoleHistory } from './role-history.jsx';
import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  warningMetricNames,
  warningMetricInfo,
  warningDetectionScopes,
  warningScopeError,
} from '../../../shared/warning-metrics.mjs';
import { checkThresholds, roleScopes, roleProfile } from '../../../shared/role-rules.mjs';
import './role-warning.css';

const catalog = warningMetricNames.map(warningMetricInfo);
const kinds = { 基地: 'product', 品类: 'product', 大区: 'region', 省区: 'region', 分仓: 'branch' };
const metricRow = (name, dimension, saved) => ({
  metricName: name,
  dimension,
  ...(saved?.thresholds ? { thresholds: saved.thresholds } : {}),
  scope: Object.fromEntries(
    dimension
      .split('*')
      .filter(Boolean)
      .map((d) => [d, saved ? (saved.scope?.[d] ?? '') : '全部']),
  ),
});

function Person({ api, recipient, select, disabled, field, errorId }) {
  const [checking, setChecking] = useState(false);
  const [keyword, set] = useState(''),
    [people, list] = useState([]),
    [error, notice] = useState(''),
    [page, go] = useState(1),
    [more, next] = useState(false);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      if (!keyword.trim()) return;
      notice('正在搜索接收人…');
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
    <>
      <div className="rw-line">
        <h3>接收人</h3>
        <small>同一接收人只能设置一次，停用后仍保留</small>
      </div>
      {recipient ? (
        <div className="rw-line">
          <strong>
            {recipient.name} · {recipient.id}
          </strong>
          {!disabled && (
            <button type="button" className="rw-link" onClick={() => select(null)}>
              更换
            </button>
          )}
        </div>
      ) : (
        <>
          <label className="rw-person-search rw-search" htmlFor={field}>
            <Search />
            <span className="rw-hidden">姓名或 GEA 账号</span>
            <input
              id={field}
              type="search"
              readOnly={checking}
              aria-invalid={!!errorId}
              aria-describedby={errorId}
              required
              autoComplete="off"
              placeholder="搜索姓名或 GEA 账号"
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
          <div className="rw-people">
            {people.map((p) => (
              <button
                className="rw-btn"
                key={p.username}
                disabled={checking}
                type="button"
                onClick={async () => {
                  setChecking(true);
                  notice('正在核对飞书账号…');
                  try {
                    if (!(await api({ op: 'recipient-check', username: p.username })).mapped)
                      throw Error('该账号未绑定飞书');
                    select({ id: p.username, name: p.realname });
                    set('');
                    list([]);
                    notice('');
                  } catch (e) {
                    notice(e.message);
                  } finally {
                    setChecking(false);
                  }
                }}
              >
                {p.realname} · {p.username} · {p.orgCodeTxt}
              </button>
            ))}
          </div>
          {more && (
            <button type="button" disabled={checking} onClick={() => go(page + 1)}>
              加载更多
            </button>
          )}
        </>
      )}
      <div className="rw-line">
        <span role="status">{error}</span>
      </div>
    </>
  );
}
function useScopeOptions(api, kind, needed, refresh) {
  const [options, fill] = useState();
  useEffect(() => {
    fill(undefined);
    if (!needed) return;
    let active = true;
    api({ op: 'scope-options', kind })
      .then((items) => {
        if (active) fill(Array.isArray(items) ? items : null);
      })
      .catch(() => {
        if (active) fill(null);
      });
    return () => {
      active = false;
    };
  }, [api, kind, needed, refresh]);
  return options;
}

function RoleForm({
  api,
  supported,
  task,
  tasks,
  label,
  cancel,
  edit,
  submit,
  busy,
  reason,
  message,
}) {
  const field = React.useId();
  const title = React.useRef(null);
  const [info, describe] = useState(null);
  const [attempted, setAttempted] = useState(false);
  const popup = React.useRef(null);
  useEffect(() => {
    if (info) popup.current.showModal();
  }, [info]);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const [person, choose] = useState(task?.recipient),
    [keyword, search] = useState(''),
    [selected, only] = useState(false);
  const [rows, set] = useState(
    () =>
      task?.metrics.map((m) =>
        metricRow(m.metricName, m.dimensions?.join('*') ?? m.dimension ?? '', m),
      ) ?? [],
  );
  const [schedule, change] = useState(
    task?.schedule ?? { frequency: 'daily', time: '09:00', days: ['1'], monthday: 1, interval: 1 },
  );
  const [refresh, reload] = useState({});
  const dimensions = [...new Set(rows.flatMap((row) => Object.keys(row.scope)))];
  const needed = new Set(dimensions.map((d) => kinds[d]));
  const options = {
    region: useScopeOptions(api, 'region', needed.has('region'), refresh.region),
    product: useScopeOptions(api, 'product', needed.has('product'), refresh.product),
    branch: useScopeOptions(api, 'branch', needed.has('branch'), refresh.branch),
  };
  const failed = dimensions.filter((d) => options[kinds[d]] === null);
  const loading = dimensions.some((d) => options[kinds[d]] === undefined);
  const empty = dimensions.filter(
    (d) => options[kinds[d]] && !options[kinds[d]].some((o) => o.type === d),
  );
  function retryScopes() {
    const next = { ...refresh };
    for (const kind of new Set([...failed, ...empty].map((d) => kinds[d])))
      next[kind] = (next[kind] ?? 0) + 1;
    reload(next);
  }
  const scopesFor = (m) =>
    supported && !supported.includes(m.selectionName)
      ? []
      : supported
        ? roleScopes(m)
        : warningDetectionScopes(m);
  const unavailableReason = (metric) => {
    if (!roleScopes(metric).length) return warningScopeError(metric, '');
    if (scopesFor(metric).length) return '';
    if (metric.recordId === 'core-v0.6-row-158') return '该项重复，请选择基地展望周转天数';
    if (!roleProfile(metric) && metric.rulesStatus === 'unconfigured')
      return '指标库未配置可执行的预警和严重判定规则';
    return '暂未接入该指标取数核验';
  };
  const availableCount = catalog.filter((metric) => scopesFor(metric).length).length;
  const matches = catalog.filter(
    (m) =>
      (!selected || rows.some((x) => x.metricName === m.selectionName)) &&
      m.selectionName.includes(keyword.trim()),
  );
  const duplicate =
    person &&
    tasks.find(
      (t) => !t.deletedAt && String(t.recipient.id) === String(person.id) && task?.id !== t.id,
    );
  const update = (value) => change({ ...schedule, ...value });
  const scheduleHint =
    schedule.frequency === 'weekly' && !schedule.days?.length
      ? '请选择执行日'
      : schedule.frequency === 'monthly' &&
          !(
            Number.isInteger(+schedule.monthday) &&
            +schedule.monthday >= 1 &&
            +schedule.monthday <= 28
          )
        ? '请选择 1 至 28 日'
        : schedule.frequency === 'interval' &&
            !(
              Number.isInteger(+schedule.interval) &&
              +schedule.interval >= 1 &&
              +schedule.interval <= 23
            )
          ? '请输入 1 至 23 的整数小时'
          : '';
  const preview = (
    <output className="rw-preview">{scheduleHint || label(schedule) + ' · 上海时区'}</output>
  );
  const feedbackId = field + '-feedback';
  const directoryError = [
    failed.length ? failed.join('、') + '目录加载失败，请重新加载' : '',
    empty.length ? empty.join('、') + '暂无授权对象，请核对权限' : '',
  ]
    .filter(Boolean)
    .join('。');
  function firstIssue() {
    if (!person) return { id: field + '-person', text: '请从搜索结果中选择接收人' };
    if (duplicate)
      return { id: field + '-existing', text: '该接收人已有角色预警，请修改原任务或更换接收人' };
    if (!rows.length) return { id: field, text: '请至少勾选一项检测指标' };
    for (const { metricName: name, dimension, scope, thresholds } of rows) {
      const axes = scopesFor(warningMetricInfo(name));
      if (!axes.length)
        return { id: field + name + '-remove', text: name + '暂不支持角色预警，请移除该指标' };
      if (!axes.includes(dimension))
        return { id: field + name + 'axis', text: '请为' + name + '选择预警维度' };
      const limits = checkThresholds(warningMetricInfo(name), thresholds);
      if (limits.error) return { id: field + name + limits.key, text: name + ' · ' + limits.error };
      for (const d of dimension.split('*')) {
        const allowed = options[kinds[d]];
        if (allowed === undefined) return { text: '正在加载' + d + '范围，请稍候' };
        if (!allowed) return { text: directoryError };
        if (scope[d] !== '全部' && !allowed.some((o) => o.type === d && o.id === scope[d]))
          return { id: field + name + d, text: name + '的' + d + '范围已失效，请重新选择' };
      }
    }
    if (scheduleHint) return { id: field + '-schedule', text: scheduleHint };
  }
  const issue = firstIssue();
  const feedback = busy
    ? message || '正在保存角色预警…'
    : directoryError || ((attempted || duplicate) && issue?.text) || message;
  const errorFor = (id) =>
    attempted && !directoryError && issue?.id === id ? feedbackId : undefined;
  const save = (event) => {
    event.preventDefault();
    if (busy || directoryError) return;
    const form = event.currentTarget.form ?? event.currentTarget;
    setAttempted(true);
    if (issue) {
      const control = issue.id && form.elements.namedItem(issue.id);
      if (control) {
        control.focus({ preventScroll: true });
        control.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      return;
    }
    if (!form.reportValidity()) return;
    submit({
      kind: 'role',
      id: task?.id,
      recipient: person,
      metrics: rows.map((row) =>
        row.thresholds
          ? {
              ...row,
              thresholds: checkThresholds(warningMetricInfo(row.metricName), row.thresholds).value,
            }
          : row,
      ),
      schedule,
      frequency: label(schedule),
    });
  };
  return (
    <form className="rw-form rw-inline" aria-label="角色预警配置" noValidate onSubmit={save}>
      <h3 className="rw-title" tabIndex={-1} ref={title}>
        {task ? '修改' : '新增'}角色预警
      </h3>
      <p className="am-mode-note">
        选择接收人，为各项指标设置预警维度和范围，再设置统一执行时间。每次执行按接收人汇总异常。
      </p>
      <div className="rw-body">
        <Person
          api={api}
          disabled={!!task}
          field={field + '-person'}
          errorId={errorFor(field + '-person')}
          recipient={person}
          select={choose}
        />
        {duplicate && (
          <button
            type="button"
            className="rw-link"
            id={field + '-existing'}
            aria-describedby={feedbackId}
            onClick={() => edit(duplicate)}
          >
            该接收人已有预警，去编辑
          </button>
        )}
        <div className="rw-line">
          <h3>
            检测指标{' '}
            <small>
              已选 {rows.length} · 可选 {availableCount} / {catalog.length}
            </small>
          </h3>
          <div className="rw-actions">
            <button
              type="button"
              className="rw-filter rw-only"
              aria-pressed={selected}
              onClick={() => only(!selected)}
            >
              仅看已选
            </button>
            <label className="rw-search" htmlFor={field}>
              <Search />
              <input
                id={field}
                aria-label="查找指标"
                aria-describedby={errorFor(field)}
                type="search"
                placeholder="搜索指标名称"
                value={keyword}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          </div>
        </div>
        <section className="role-catalog rw-options" role="group" aria-label="检测指标">
          {!matches.length && (
            <p role="status">{selected && !rows.length ? '还没有选择指标' : '没有匹配的指标'}</p>
          )}
          {matches.map((m) => {
            const name = m.selectionName;
            const checked = rows.some((x) => x.metricName === name);

            const scopes = scopesFor(m);
            const hint = !checked && !scopes.length ? unavailableReason(m) : '';
            const hintId = hint ? field + '-' + m.recordId : undefined;
            return (
              <div key={m.recordId} className="rw-option">
                {hint && (
                  <span hidden id={hintId}>
                    {hint}
                  </span>
                )}
                <label title={hint || undefined}>
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-describedby={hintId}
                    disabled={!checked && !scopes.length}
                    onChange={(e) =>
                      set(
                        e.target.checked
                          ? [...rows, metricRow(name, scopes.length === 1 ? scopes[0] : '')]
                          : rows.filter((x) => x.metricName !== name),
                      )
                    }
                  />
                  <span>{name}</span>
                </label>
                <button
                  type="button"
                  className="rw-info"
                  title="查看指标预警信息"
                  aria-label={'查看' + name + '的预警信息'}
                  aria-describedby={hintId}
                  aria-haspopup="dialog"
                  onClick={() => describe(m)}
                >
                  <Info size={16} />
                </button>
              </div>
            );
          })}
        </section>
        <dialog
          ref={popup}
          className="rw-popup"
          aria-label="指标预警信息"
          onClose={() => describe(null)}
        >
          {info && (
            <>
              <div className="rw-bar">
                <h2>{info.selectionName}</h2>
                <button
                  type="button"
                  className="rw-link"
                  aria-label="关闭"
                  onClick={() => popup.current.close()}
                >
                  ×
                </button>
              </div>
              <div className="rw-body">
                {!scopesFor(info).length && <p>{unavailableReason(info)}</p>}
                {[
                  ['指标定义', info.definition],
                  ['计算公式', roleProfile(info)?.formula ?? info.formula],
                  ['预警维度', roleScopes(info).join('、')],
                  ['指标度量规则', roleProfile(info)?.rule ?? info.measureRules],
                  ['排除规则', info.exclusions],
                  ['来源', info.source],
                ].map(([k, v]) =>
                  v ? (
                    <div key={k}>
                      <h3>{k}</h3>
                      <p>{v}</p>
                    </div>
                  ) : null,
                )}
              </div>
            </>
          )}
        </dialog>
        <section className="rw-scope rm-config" aria-label="按指标设置预警维度">
          <div className="rw-line">
            <h3>预警维度与范围</h3>
            <small>每项指标单独设置，全部仅限已授权对象</small>
          </div>
          {loading && !attempted && <div role="status">正在加载检测范围…</div>}
          <div className={rows.length ? 'rm-config-table' : ''}>
            {!rows.length ? (
              <p className="rm-empty" role="status">
                勾选上方指标后，可在这里分别设置预警维度和检测范围。
              </p>
            ) : (
              <div className="rm-config-row rm-config-head">
                <b>检测指标</b>
                <b>预警维度</b>
                <b>检测范围</b>
                <b>操作</b>
              </div>
            )}
            {rows.map((row) => {
              const name = row.metricName;
              const replace = (m) => set(rows.map((x) => (x === row ? m : x)));
              const meta = warningMetricInfo(name);
              const scopes = scopesFor(meta);
              const profile = roleProfile(meta);
              return (
                <div key={name} className="role-line rm-config-row">
                  <b>{name}</b>
                  <div className="rm-axis">
                    {scopes.length === 1 && row.dimension === scopes[0] ? (
                      <span className="rm-fixed">维度 · {row.dimension.replace('*', '×')}</span>
                    ) : !scopes.length ? (
                      <span>当前指标没有可核验的取数范围，请移除后重新选择</span>
                    ) : (
                      <label htmlFor={field + name + 'axis'}>
                        <span className="rw-hidden">维度</span>
                        <Picker
                          id={field + name + 'axis'}
                          label="预警维度"
                          aria-describedby={errorFor(field + name + 'axis')}
                          aria-invalid={!!errorFor(field + name + 'axis')}
                          value={scopes.includes(row.dimension) ? row.dimension : ''}
                          onChange={(e) => replace({ ...row, ...metricRow(name, e.target.value) })}
                        >
                          <option value="">请选择维度</option>
                          {scopes.map((s) => (
                            <option key={s} value={s}>
                              {s.replace('*', '×')}
                            </option>
                          ))}
                        </Picker>
                      </label>
                    )}
                    {row.dimension && scopes.length > 0 && !scopes.includes(row.dimension) && (
                      <small>原维度已失效，请重新选择</small>
                    )}
                  </div>
                  <div className="rm-values">
                    {scopes.includes(row.dimension) &&
                      Object.entries(row.scope).map(([d, v]) => {
                        const allowed = options[kinds[d]]?.filter((o) => o.type === d);
                        return (
                          <label key={d} htmlFor={field + name + d}>
                            <span className="rw-hidden">{d}</span>
                            <Picker
                              id={field + name + d}
                              label={d}
                              aria-describedby={errorFor(field + name + d)}
                              aria-invalid={!!errorFor(field + name + d)}
                              value={v}
                              disabled={!allowed?.length}
                              onChange={(e) =>
                                replace({ ...row, scope: { ...row.scope, [d]: e.target.value } })
                              }
                            >
                              <option value="全部">
                                {allowed?.length
                                  ? '全部' + d
                                  : options[kinds[d]] === null
                                    ? '目录加载失败'
                                    : allowed
                                      ? '暂无授权对象'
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
                            </Picker>
                          </label>
                        );
                      })}
                  </div>
                  <button
                    id={field + name + '-remove'}
                    className="rm-remove"
                    type="button"
                    onClick={() => set(rows.filter((x) => x !== row))}
                  >
                    移除
                  </button>
                  {profile?.custom && (
                    <fieldset className="rw-limits">
                      <legend className="rw-hidden">{name}阈值</legend>
                      <span id={field + name + '-hint'}>
                        {profile.absolute ? '按差额绝对值' : '按实际值'}，达到即触发，严重阈值须更高
                      </span>
                      {['warning', 'severe'].map((key) => {
                        const id = field + name + key;
                        const error = errorFor(id);
                        return (
                          <label key={key} htmlFor={id}>
                            {key === 'warning' ? '预警' : '严重'} ≥
                            <input
                              id={id}
                              name={id}
                              type="number"
                              min={profile.custom === '个' ? 1 : 0}
                              max={profile.custom === '%' ? 100 : undefined}
                              step={profile.custom === '个' ? 1 : 'any'}
                              required
                              inputMode={profile.custom === '个' ? 'numeric' : 'decimal'}
                              aria-invalid={!!error}
                              aria-describedby={[field + name + '-hint', error]
                                .filter(Boolean)
                                .join(' ')}
                              value={row.thresholds?.[key] ?? ''}
                              onChange={(e) =>
                                replace({
                                  ...row,
                                  thresholds: { ...row.thresholds, [key]: e.target.value },
                                })
                              }
                            />
                            {profile.custom}
                          </label>
                        );
                      })}
                    </fieldset>
                  )}
                </div>
              );
            })}
          </div>
        </section>
        <section className="rw-schedule">
          <h3>角色预警时间</h3>
          <div className="am-form">
            <label htmlFor={field + 'freq'}>
              执行频次
              <Picker
                id={field + 'freq'}
                label="执行频次"
                value={schedule.frequency}
                onChange={(e) => update({ frequency: e.target.value })}
              >
                {Object.entries({
                  daily: '每天',
                  workdays: '工作日（周一至周五）',
                  weekly: '每周',
                  monthly: '每月',
                  interval: '间隔执行',
                }).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Picker>
            </label>
            <div className="am-schedule">
              {schedule.frequency === 'weekly' && (
                <div className="rw-weekdays" role="group" aria-label="每周执行日">
                  {[1, 2, 3, 4, 5, 6, 7].map((i) => (
                    <label key={i}>
                      <input
                        type="checkbox"
                        id={i === 1 ? field + '-schedule' : undefined}
                        aria-describedby={errorFor(field + '-schedule')}
                        aria-invalid={!!errorFor(field + '-schedule')}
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
                </div>
              )}
              {schedule.frequency === 'monthly' && (
                <label>
                  每月几日
                  <input
                    required
                    type="number"
                    min="1"
                    max="28"
                    id={field + '-schedule'}
                    aria-describedby={errorFor(field + '-schedule')}
                    aria-invalid={!!errorFor(field + '-schedule')}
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
                    id={field + '-schedule'}
                    aria-describedby={errorFor(field + '-schedule')}
                    aria-invalid={!!errorFor(field + '-schedule')}
                    value={schedule.interval ?? ''}
                    onChange={(e) => update({ interval: e.target.value })}
                  />
                </label>
              ) : (
                <div className="am-time-row">
                  <span className="am-field-label">执行时间</span>
                  <div className="am-time-fields">
                    {['小时', '分钟'].map((unit, i) => (
                      <React.Fragment key={unit}>
                        {i === 1 && <span>:</span>}
                        <label htmlFor={field + unit}>
                          {unit}
                          <Picker
                            id={field + unit}
                            aria-label={unit}
                            value={(schedule.time || '09:00').split(':')[i]}
                            onChange={(e) => {
                              const time = (schedule.time || '09:00').split(':');
                              time[i] = e.target.value;
                              update({ time: time.join(':') });
                            }}
                          >
                            {Array.from({ length: i ? 60 : 24 }, (_, n) =>
                              String(n).padStart(2, '0'),
                            ).map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </Picker>
                        </label>
                      </React.Fragment>
                    ))}
                    <small>上海时间</small>
                  </div>
                  {preview}
                </div>
              )}
              {schedule.frequency === 'interval' && preview}
            </div>
          </div>
        </section>
      </div>
      <footer className="rw-foot">
        <span className="rw-feedback" id={feedbackId} role="status" aria-atomic="true">
          {feedback}
        </span>
        {directoryError && (
          <button
            type="button"
            className="rw-link"
            aria-describedby={feedbackId}
            onClick={retryScopes}
          >
            重新加载检测范围
          </button>
        )}
        <button className="rw-btn" type="button" disabled={busy} onClick={cancel}>
          取消
        </button>
        <button
          type="submit"
          className="rw-btn rw-primary"
          disabled={busy || !!directoryError}
          aria-describedby={feedback ? feedbackId : undefined}
          onClick={save}
        >
          {busy ? '保存中…' : reason ? '保存为停用配置' : '保存任务'}
        </button>
      </footer>
    </form>
  );
}

function Manager({
  api,
  tasks: initial,
  runs: initialRuns,
  onChange,
  label,
  canWrite,
  confirmDelete,
  reason,
  supported,
  create,
}) {
  const field = React.useId();
  const [tasks, set] = useState(initial),
    [runs, refresh] = useState(initialRuns),
    [filter, filterBy] = useState('全部'),
    [task, setTask] = useState(create ? null : undefined),
    [keyword, search] = useState(''),
    [message, notice] = useState(''),
    [busy, pending] = useState(false);
  function edit(value) {
    notice('');
    setTask(value);
  }
  async function act(request) {
    if (busy) return;
    pending(true);
    notice('');
    try {
      const result = request.op === 'list' ? null : await api(request);
      if (request.op === 'save') notice('已保存，正在刷新任务列表…');
      let state;
      try {
        state = await api({ op: 'list' });
      } catch (error) {
        if (request.op !== 'save' || !result?.id) throw error;
        const updated = request.task.id
          ? tasks.map((t) => (t.id === result.id ? result : t))
          : [result, ...tasks];
        set(updated);
        onChange(updated);
        edit(undefined);
        notice('任务已保存，列表刷新失败，请点击刷新核对。' + (error.message || ''));
        window.dispatchEvent(new Event('gea-detection-updated'));
        return;
      }
      const roles = state.tasks.filter((t) => t.kind === 'role');
      set(roles);
      refresh(state.runs ?? []);
      onChange(roles, state);
      edit(undefined);
      notice(
        request.op === 'run'
          ? '已提交检测'
          : result?.scheduleActivationError || (result ? '配置已更新' : '已刷新'),
      );
      window.dispatchEvent(new Event('gea-detection-updated'));
    } catch (e) {
      notice(e.message || '操作未完成，请刷新后核对任务状态');
    } finally {
      pending(false);
    }
  }
  const rows = tasks
    .filter(
      (t) =>
        (filter === '全部' || t.enabled === (filter === '已启用')) &&
        [t.recipient.name, t.recipient.id, ...t.metrics.map((m) => m.metricName)].some((v) =>
          v.includes(keyword.trim()),
        ),
    )
    .map((t) => ({ ...viewOf(t, runs), frequency: label(t.schedule) }));
  return (
    <div className="rw rw-manage">
      {reason && <p>{reason}</p>}
      {task !== undefined ? (
        <RoleForm
          key={task?.id ?? 'new'}
          {...{ api, task, tasks, label, edit, busy, reason, supported, message }}
          cancel={() => edit(undefined)}
          submit={(value) => act({ op: 'save', task: value })}
        />
      ) : (
        <>
          <div className="rw-line rw-tools">
            <h3>角色预警任务</h3>
            <div className="rw-actions">
              <button className="rw-btn" disabled={busy} onClick={() => act({ op: 'list' })}>
                刷新
              </button>
              <button
                className="rw-btn rw-primary"
                disabled={!canWrite || busy}
                onClick={() => edit(null)}
              >
                ＋ 新增角色预警
              </button>
            </div>
          </div>
          {message && (
            <p className="rw-notice" role="status">
              {message}
            </p>
          )}
          <search className="rw-line">
            <div className="rw-actions">
              {['全部', '已启用', '已停用'].map((x) => (
                <button
                  className="rw-filter"
                  key={x}
                  aria-pressed={filter === x}
                  onClick={() => filterBy(x)}
                >
                  {x}
                </button>
              ))}
            </div>
            <label className="rw-search" htmlFor={field}>
              <Search />
              <input
                id={field}
                type="search"
                value={keyword}
                placeholder="搜索接收人或指标"
                aria-label="接收人或检测指标"
                onChange={(e) => search(e.target.value)}
              />
            </label>
          </search>
          {rows.length ? (
            <RoleTable
              rows={rows}
              actions={(t) => (
                <div className="rl-buttons am-actions">
                  <button data-edit={t.id} disabled={!canWrite || busy} onClick={() => edit(t)}>
                    修改
                  </button>
                  <button
                    data-toggle={t.id}
                    disabled={!canWrite || busy || (!t.enabled && !!reason)}
                    onClick={() => act({ op: 'toggle', id: t.id })}
                  >
                    {t.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    data-run={t.id}
                    disabled={!canWrite || busy || !t.enabled || !!reason}
                    onClick={() => act({ op: 'run', id: t.id, requestKey: crypto.randomUUID() })}
                  >
                    立即执行
                  </button>
                  <button
                    data-delete={t.id}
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
                </div>
              )}
            />
          ) : (
            <p>{tasks.length ? '没有匹配的角色预警' : '尚未配置角色预警'}</p>
          )}
        </>
      )}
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
export function RolePanel({ state, children, count }) {
  const [role, toggle] = useState(false),
    [list, layout] = useState(false),
    [detail, open] = useState('');
  const rows = (state.tasks ?? [])
    .filter((t) => t.kind === 'role')
    .map((t) => ({
      ...viewOf(t, state.runs ?? []),
      frequency: t.frequency || monitorScheduleLabel(t.schedule),
    }));
  const selected = rows.find((x) => x.task.id === detail);
  return (
    <>
      <div className="rw">
        <div className="rw-tabs" role="tablist" aria-label="预警分类">
          {['指标预警', '角色预警'].map((x, i) => (
            <button
              type="button"
              key={x}
              role="tab"
              id={'rw-tab-' + i}
              aria-controls={'rw-panel-' + i}
              aria-selected={Number(role) === i}
              tabIndex={Number(role) === i ? 0 : -1}
              onClick={() => toggle(!!i)}
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                e.preventDefault();
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i;
                toggle(!!next);
                e.currentTarget.parentElement.children[next].focus();
              }}
            >
              {x}
              <span>{i ? rows.length : count}</span>
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id="rw-panel-0" aria-labelledby="rw-tab-0" hidden={role}>
        {!role && children}
      </div>
      <div className="rw" role="tabpanel" id="rw-panel-1" aria-labelledby="rw-tab-1" hidden={!role}>
        {role && (
          <>
            <div className="rw-line rl-view">
              <span>共 {rows.length} 位接收人</span>
              <ViewSwitch list={list} layout={layout} />
            </div>
            {!rows.length ? (
              <p>尚未配置角色预警，请在预警管理中添加。</p>
            ) : list ? (
              <RoleTable rows={rows} open={open} />
            ) : (
              <RoleCards rows={rows} open={open} />
            )}
            {selected && (
              <RoleHistory key={selected.task.configVersion} {...selected} close={() => open('')} />
            )}
          </>
        )}
      </div>
    </>
  );
}
