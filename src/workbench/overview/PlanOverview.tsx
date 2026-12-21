import React, { useEffect, useMemo, useState, useRef } from 'react';
import type { GeaSalesPlanPeriod, GeaSalesPlanListItem as Plan } from '../original/contracts.ts';
import { SALES_PLAN_ROLES, type SalesPlanRole } from '../original/salesPlanWorkflow.ts';
import {
  chooseInitialSalesPlanPeriod,
  formatExactDecimal,
  multiplyExactDecimals,
  salesPlanPeriodMonths,
} from '../original/workbenches/regionalApproval/regionalApprovalQueryModel.ts';
import { salesPlanVarianceClass } from '../original/workbenches/regionalApproval/models/salesPlanVarianceModel.ts';
import { monthlyPeriods, monthlyPlans, type OverviewReader } from './read.ts';
import {
  approval,
  customers,
  monthlyDocuments,
  type AuthorizedDealers,
  dimensions,
  groupItems,
  progress,
  stages,
  stageItems,
  totals,
  type Customer,
  type Dimension,
  type Item,
} from './model.ts';
import { readApprovals } from './approval.ts';
import styles from './PlanOverview.module.css';

const pending = '待核实';
const pageSize = 20;
const percent = (value?: number) =>
  value == null || !Number.isFinite(value) ? pending : (value * 100).toFixed(1) + '%';
function format(value?: string, unit = '元') {
  if (value == null) return '—';
  const rounded = multiplyExactDecimals(value, '1', unit === '元' ? 2 : 3);
  if (rounded == null) return '—';
  const display = unit === '元' ? rounded.replace(/\.00$/, '') : rounded.replace(/\.?0+$/, '');
  return formatExactDecimal(display) + unit;
}

function Meter({ value }: { value?: number }) {
  return (
    <div className={styles.meter}>
      {percent(value)}
      {value != null && Number.isFinite(value) && (
        <progress max={1} value={Math.min(1, Math.max(0, value))} />
      )}
    </div>
  );
}

function CustomerRow({ item }: { item: Item }) {
  const { customer, status } = item;
  const { amount, target } = totals([item]);
  const ratio =
    target != null && Number(target) > 0 && amount != null
      ? Number(amount) / Number(target)
      : undefined;
  return (
    <tr>
      <td>
        <strong>{customer.name}</strong>{' '}
        <span className={styles.badge} data-status={status}>
          {status}
        </span>
        <small>
          {customer.id} · {Object.values(customer.path).join(' / ')}
        </small>
      </td>
      <td
        title={
          target != null
            ? customer.plans[0]?.targetAmount != null
              ? '月单目标'
              : '客户月度目标'
            : customer.targetIssue === 'UNAVAILABLE'
              ? '月度目标暂不可用'
              : customer.targetIssue === 'INVALID'
                ? '目标金额或组织信息异常，未计入汇总'
                : '未取得当月目标'
        }
      >
        {target == null && (customer.targetIssue || customer.plans.length)
          ? pending
          : format(target)}
      </td>
      <td>{format(amount)}</td>
      <td>{amount == null ? '—' : <Meter value={ratio} />}</td>
      <td>
        {customer.plans
          .map((p) => p.returnReason)
          .filter(Boolean)
          .join(' / ') || '—'}
      </td>
    </tr>
  );
}

type Group = ReturnType<typeof groupItems>[number];
const nextDimension = {
  base: 'area',
  area: 'province',
  province: 'region',
  region: 'customer',
} as const;
const customerColumns = ['组织名称', '月度目标', '月计划', '月提报达成', '退回原因'];

function groupStatus(g: ReturnType<typeof progress>, submit: boolean) {
  if (g.rate == null) return pending;
  if (g.rate === 1) return submit ? '已全部提报' : '已完成';
  if (g.pending > 0) return submit ? '有未提报' : '有待审';
  return '未完成';
}

function GroupRow({
  group,
  depth = 0,
  submit,
  filter,
}: {
  group: Group;
  depth?: number;
  submit: boolean;
  filter: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const documents = Boolean(group.members[0]?.customer.documentId);
  const { amount, target, targetCount } = totals(group.members);
  const next = nextDimension[group.dimension];
  const children = useMemo(() => {
    if (!expanded) return [];
    if (next === 'customer')
      return group.members.filter(
        (item) => filter === '全部' || groupStatus(progress([item], submit), submit) === filter,
      );
    return groupItems(group.members, next, submit).filter(
      (child) => filter === '全部' || groupStatus(child, submit) === filter,
    );
  }, [expanded, group.members, next, filter, submit]);
  return (
    <>
      <tr className={styles.group} data-dimension={group.dimension} data-expanded={expanded}>
        <td style={{ paddingInlineStart: 14 + depth * 20 }}>
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            aria-label={`${expanded ? '收起' : '展开'} ${group.name} ${dimensions[next]}`}
          >
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path
                d="M4 2.5 7.5 6 4 9.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {group.name}
          </button>
          {depth === 0 && group.parent && <small>{group.parent}</small>}
        </td>
        <td>{group.total}</td>
        <td>{documents && submit ? '—' : group.uncertain ? pending : group.done}</td>
        <td>{documents && submit ? '—' : group.uncertain ? pending : group.pending}</td>
        <td>{documents ? '—' : <Meter value={group.rate} />}</td>
        <td
          title={
            target != null
              ? `本组 ${targetCount} / ${group.total} ${documents ? '笔月单' : '家'}有目标`
              : undefined
          }
        >
          {format(target)}
        </td>
        <td>{format(amount)}</td>
      </tr>
      {expanded &&
        (next === 'customer' ? (
          <tr className={styles.detail}>
            <td colSpan={7}>
              <div className={styles.customers}>
                <table aria-label={group.name + '客户明细'}>
                  <thead>
                    <tr>
                      {customerColumns.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {children.map(
                      (item) =>
                        'customer' in item && (
                          <CustomerRow
                            key={item.customer.documentId ?? item.customer.id}
                            item={item}
                          />
                        ),
                    )}
                  </tbody>
                </table>
              </div>
            </td>
          </tr>
        ) : (
          children.map(
            (child) =>
              'members' in child && (
                <GroupRow
                  key={child.id}
                  group={child}
                  depth={depth + 1}
                  submit={submit}
                  filter={filter}
                />
              ),
          )
        ))}
    </>
  );
}

type View = { dim: Dimension; filter: string; query: string; page: number };
const initialView = (dim: Dimension): View => ({ dim, filter: '全部', query: '', page: 1 });

type Scope = 'checking' | 'unavailable' | 'verified';
type ApprovalState = 'loading' | 'ready' | 'failed';

function OverviewTable({
  rows,
  scope,
  approvals,
}: {
  rows: Customer[];
  scope: Scope;
  approvals: ApprovalState;
}) {
  const documents = scope !== 'verified';
  const [stage, setStage] = useState<SalesPlanRole>('customer');
  const [view, setView] = useState(() => initialView('customer'));
  const { dim, query } = view;
  const submit = stage === 'customer';
  const changeDimension = (next: Dimension) => {
    if (next !== dim) setView(initialView(next));
  };
  const changeStage = (role: SalesPlanRole) => {
    if (role === stage) return;
    setStage(role);
    setView({ ...view, filter: '全部', page: 1 });
  };
  const nodes = useMemo(
    () =>
      SALES_PLAN_ROLES.map((role) => {
        const items = stageItems(rows, role);
        return { role, items, ...progress(items, role === 'customer') };
      }),
    [rows],
  );
  const members = nodes.find((node) => node.role === stage)!.items;
  const groups = useMemo(
    () => (dim === 'customer' ? undefined : groupItems(members, dim, submit)),
    [members, dim, submit],
  );
  const resumed =
    stage === 'customer' ? 0 : rows.filter((row) => approval(row, stage) === '重提免审').length;
  const kpi = useMemo(() => totals(nodes[0].items), [nodes]);
  const term = query.trim().toLocaleLowerCase();
  const counts = new Map<string, number>();
  const add = (value: string) => counts.set(value, (counts.get(value) ?? 0) + 1);
  if (groups) {
    if (!documents || !submit) groups.forEach((g) => add(groupStatus(g, submit)));
  } else members.forEach((item) => add(item.status));
  const filter = counts.has(view.filter) ? view.filter : '全部';
  const matches = (status: string, text: string) =>
    (filter === '全部' || filter === status) && text.toLocaleLowerCase().includes(term);
  const result = groups
    ? groups.filter((g) => matches(groupStatus(g, submit), g.parent + ' ' + g.name))
    : members.filter(({ status, customer: c }) =>
        matches(status, [c.name, c.id, ...Object.values(c.path)].join(' ')),
      );
  const pageCount = Math.max(1, Math.ceil(result.length / pageSize));
  const page = Math.min(view.page, pageCount);
  const columns = groups
    ? [
        '组织名称',
        ...(documents
          ? [
              '月单数',
              submit ? '已提报' : '已通过',
              submit ? '未提报' : '待审',
              submit ? '提报率' : '节点进度',
            ]
          : submit
            ? ['有效经销商', '已提报', '未提报', '提报率']
            : ['应审客户', '已通过', '待审', '节点进度']),
        '月度目标',
        '月计划',
      ]
    : customerColumns;
  return (
    <>
      <nav className={styles.nodes} aria-label="审批节点">
        {nodes.map(({ role, done, total, rate, uncertain }, i) => (
          <button key={role} aria-pressed={stage === role} onClick={() => changeStage(role)}>
            <span>{i + 1}</span>
            <div>
              {stages[role]}
              <small>
                {role !== 'customer' && uncertain ? (
                  approvals === 'loading' ? (
                    '核对中'
                  ) : (
                    pending
                  )
                ) : documents ? (
                  role === 'customer' ? (
                    '可见月单 ' + total + ' 笔'
                  ) : (
                    '月单已通过 ' + done + ' 笔'
                  )
                ) : (
                  <>
                    {role === 'customer' ? '已提' : '已通过'} {total && !uncertain ? done : '—'} /{' '}
                    {!total ? '—' : total} 家 · {percent(rate)}
                  </>
                )}
              </small>
            </div>
          </button>
        ))}
      </nav>
      {!submit && approvals === 'failed' && (
        <span role="alert">审批记录读取不完整，请重新打开概览。</span>
      )}
      <section className={styles.metrics} aria-label="计划概览">
        <div
          title={
            documents
              ? '按当月权限内全部可见月单汇总，差额为计划金额减目标金额。'
              : `当月 ${kpi.targetCount} 家取得目标，${rows.length - kpi.targetCount} 家未计入。已有月单优先使用单据目标。`
          }
        >
          目标金额
          {kpi.target != null &&
            (documents ? `（${rows.length} 笔月单）` : `（${kpi.targetCount}/${rows.length} 家）`)}
          {kpi.target != null ? (
            <em>{format(kpi.target)}</em>
          ) : (
            <span>{kpi.planCount === 0 ? '—' : pending}</span>
          )}
        </div>
        <div>
          计划金额<em>{format(kpi.amount)}</em>
        </div>
        <div>
          {!documents && kpi.targetCount < rows.length
            ? '差额（计划 − 已知目标）'
            : '差额（计划 − 目标）'}
          <em className={salesPlanVarianceClass(kpi.difference, styles.positive, styles.negative)}>
            {format(kpi.difference)}
          </em>
        </div>
        <div>
          计划销量<em>{format(kpi.qty, '件')}</em>
        </div>
      </section>
      <section className={styles.list} aria-label="客户清单">
        <div className={styles.toolbar}>
          <div className={styles.dimensions}>
            {(Object.keys(dimensions) as Dimension[]).map((key) => (
              <button key={key} aria-pressed={dim === key} onClick={() => changeDimension(key)}>
                按{dimensions[key]}
              </button>
            ))}
          </div>
          <div className={styles.filters}>
            {Array.from(new Map([['全部', groups?.length ?? members.length], ...counts])).map(
              ([name, count]) => (
                <button
                  key={name}
                  aria-pressed={filter === name}
                  onClick={() => {
                    setView({ ...view, filter: name, page: 1 });
                  }}
                >
                  {name} <b>{count}</b>
                </button>
              ),
            )}
            {resumed > 0 && (
              <span role="note">
                重提免审 {resumed} {documents ? '笔' : '家'}
              </span>
            )}
          </div>
          <input
            type="search"
            placeholder="搜索组织名称"
            aria-label="搜索组织名称"
            value={query}
            onChange={(e) => {
              setView({ ...view, query: e.target.value, page: 1 });
            }}
          />
        </div>
        <div className={styles.scroll} key={JSON.stringify([stage, dim, page, filter, query])}>
          <table>
            <thead>
              <tr>
                {columns.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result
                .slice((page - 1) * pageSize, page * pageSize)
                .map((row) =>
                  'members' in row ? (
                    <GroupRow key={row.id} group={row} submit={submit} filter={filter} />
                  ) : (
                    <CustomerRow key={row.customer.documentId ?? row.customer.id} item={row} />
                  ),
                )}
            </tbody>
          </table>
          {!result.length && <div className={styles.empty}>当前范围内没有可显示的记录</div>}
        </div>
        <footer>
          <span>
            共 {result.length} 条 · 每页 {pageSize} 条
            {documents && (
              <span role="status">
                {scope === 'checking'
                  ? ' · 按可见月单汇总，正在核对客户目录'
                  : ' · 按可见月单汇总，客户状态未核实'}
              </span>
            )}
          </span>
          <button
            className={styles.push}
            disabled={page <= 1}
            onClick={() => setView({ ...view, page: page - 1 })}
          >
            上一页
          </button>
          {page} / {pageCount}
          <button disabled={page >= pageCount} onClick={() => setView({ ...view, page: page + 1 })}>
            下一页
          </button>
        </footer>
      </section>
    </>
  );
}

function Month({
  reader,
  periods,
  month,
}: {
  reader: OverviewReader;
  periods: GeaSalesPlanPeriod[];
  month: string;
}) {
  const [plans, setPlans] = useState<Plan[]>();
  const [directory, setDirectory] = useState<AuthorizedDealers | null>();
  const [failed, setFailed] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalState>('loading');
  const [reviewed, setReviewed] = useState<Plan[]>();
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setPlans(undefined);
    setFailed(false);
    setDirectory(undefined);
    setReviewed(undefined);
    setApprovals('loading');
    void monthlyPlans(reader, periods, month, signal)
      .then((value) => {
        if (!signal.aborted) setPlans(value);
      })
      .catch(() => {
        if (signal.aborted) return;
        setFailed(true);
        request.abort();
      });
    const directoryRead = reader.authorizedDealers;
    if (!directoryRead) setDirectory(null);
    else
      void directoryRead(month, signal)
        .then((value) => {
          if (signal.aborted) return;
          customers(month, [], value);
          setDirectory(value);
        })
        .catch((error) => {
          if (signal.aborted) return;
          if (
            /^(STALE_|LOGIN_REQUIRED|GEA_IDENTITY_MISMATCH)/.test(
              error?.code ?? error?.message ?? '',
            )
          ) {
            setFailed(true);
            request.abort();
          } else setDirectory(null);
        });
    return () => request.abort();
  }, [reader, periods, month]);

  const rows = useMemo(() => {
    const current = reviewed ?? plans;
    if (!current) return;
    return directory ? customers(month, current, directory) : monthlyDocuments(current);
  }, [reviewed, plans, month, directory]);
  const visible = useRef(new Set<string>());
  useEffect(() => {
    visible.current = new Set(
      rows?.flatMap((row) => (row.plans.length === 1 ? [row.plans[0].planId] : [])),
    );
  }, [rows]);
  useEffect(() => {
    if (!plans || failed) return;
    const request = new AbortController();
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void readApprovals(plans, reader.logs, request.signal, (id) => visible.current.has(id))
          .then((value) => {
            if (request.signal.aborted) return;
            setReviewed(value);
            setApprovals('ready');
          })
          .catch(() => {
            if (request.signal.aborted) return;
            request.abort();
            setApprovals('failed');
          });
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      request.abort();
    };
  }, [reader, plans, failed]);
  if (failed) return <p role="alert">月单读取失败或权限已变化，请返回销售计划后重试。</p>;
  if (!rows) return <p role="status">正在读取月度计划…</p>;
  return (
    <OverviewTable
      rows={rows}
      scope={directory ? 'verified' : directory === null ? 'unavailable' : 'checking'}
      approvals={approvals}
    />
  );
}

export function PlanOverview({
  reader,
  initialMonth,
  close,
}: {
  reader: OverviewReader;
  initialMonth?: string;
  close: () => void;
}) {
  const [periods, setPeriods] = useState<GeaSalesPlanPeriod[]>();
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(initialMonth);
  useEffect(() => {
    const request = new AbortController();
    setPeriods(undefined);
    setFailed(false);
    void monthlyPeriods(reader, request.signal)
      .then((value) => {
        if (!request.signal.aborted) setPeriods(value);
      })
      .catch(() => {
        if (!request.signal.aborted) {
          setFailed(true);
          request.abort();
        }
      });
    return () => request.abort();
  }, [reader]);
  const months = salesPlanPeriodMonths(periods ?? []);
  const month =
    selected && months.includes(selected)
      ? selected
      : chooseInitialSalesPlanPeriod(periods ?? [])?.periodMonth;
  return (
    <main className={styles.page} aria-label="计划概览">
      <header>
        <button onClick={close}>‹ 销售计划</button>
        <h1>计划概览</h1>
        {month && (
          <label className={styles.push}>
            计划月份{' '}
            <select value={month} onChange={(e) => setSelected(e.target.value)}>
              {months.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        )}
      </header>
      {failed ? (
        <p role="alert">计划月份读取失败，请返回销售计划后重试。</p>
      ) : !periods ? (
        <p role="status">正在读取计划月份…</p>
      ) : !month ? (
        <p>暂无可见月度计划，权限内经销商总数待核实。</p>
      ) : (
        <Month key={month} reader={reader} periods={periods} month={month} />
      )}
    </main>
  );
}
