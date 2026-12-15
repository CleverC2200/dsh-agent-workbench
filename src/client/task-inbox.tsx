import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { createPortal } from 'react-dom';
import { requestTaskService } from './task-service.ts';
import { searchWarningPeople } from '../warning-people-request.ts';
import taskStyles from './task-inbox.css';
import { TaskDuePicker } from './task-due-picker.tsx';

const states = ['待派发', '进行中', '待验收', '已完成', '已取消'] as const;
const nativeStatusOptions = ['', '待办理', '进行中', '已完成'].map((value) => ({
  value,
  label: value || '所有状态',
}));
const scopes = { mine: '我的待办', sent: '我派发的', review: '待我验收', history: '我已办理' };
const statusOptions = ['', ...states].map((value) => ({ value, label: value || '所有状态' }));
const historyStatusOptions = statusOptions.filter(
  ({ value }) => value !== '待派发' && value !== '待验收',
);
const actionLabels = {
  start: '开始办理',
  restore_review: '重提验收',
  progress: '保存进展',
  submit: '提交验收',
  delegate: '继续指派',
  assign: '调整派发',
  withdraw: '撤回验收',
  accept: '确认完成',
  complete: '办结任务',
  advance: '提交下一环节',
  return: '退回处理',
  cancel: '取消任务',
} as const;
type TaskAction = keyof typeof actionLabels;

function TaskSelect<Value extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<React.CSSProperties>();
  const expanded = Boolean(position);
  const close = (restoreFocus = false) => {
    setPosition(undefined);
    if (restoreFocus) trigger.current?.focus();
  };
  const open = () => {
    if (!trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const gap = 7;
    const inset = 8;
    const desiredHeight = options.length * 34 + 12;
    const below = window.innerHeight - rect.bottom - gap - inset;
    const above = rect.top - gap - inset;
    const upward = below < desiredHeight && above > below;
    setPosition({
      left: Math.max(inset, Math.min(rect.left, window.innerWidth - rect.width - inset)),
      width: rect.width,
      maxHeight: Math.min(desiredHeight, upward ? above : below),
      ...(upward ? { bottom: window.innerHeight - rect.top + gap } : { top: rect.bottom + gap }),
    });
  };

  useLayoutEffect(() => {
    if (expanded) menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    const cancelOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !menu.current?.contains(target))
        setPosition(undefined);
    };
    const cancelOnMove = (event: Event) => {
      if (event.target !== menu.current) setPosition(undefined);
    };
    document.addEventListener('pointerdown', cancelOutside);
    window.addEventListener('resize', cancelOnMove);
    window.addEventListener('scroll', cancelOnMove, true);
    return () => {
      document.removeEventListener('pointerdown', cancelOutside);
      window.removeEventListener('resize', cancelOnMove);
      window.removeEventListener('scroll', cancelOnMove, true);
    };
  }, [expanded]);

  return (
    <div className="gea-task-filter-label">
      <span id={id + '-label'}>{label}</span>
      <button
        ref={trigger}
        className="gea-task-status-trigger"
        type="button"
        disabled={disabled}
        aria-labelledby={id + '-label ' + id + '-value'}
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        onClick={() => (expanded ? close() : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open();
          }
        }}
      >
        <span id={id + '-value'}>{options.find((option) => option.value === value)?.label}</span>
        <span className="gea-task-status-chevron" aria-hidden="true" />
      </button>
      {expanded &&
        createPortal(
          <div
            id={id}
            ref={menu}
            className="gea-task-status-menu"
            role="listbox"
            aria-labelledby={id + '-label'}
            style={position}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Tab') {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                }
                close(true);
                return;
              }
              if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const options = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'),
              );
              const current = options.findIndex((option) => option === document.activeElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? options.length - 1
                    : Math.max(
                        0,
                        Math.min(
                          options.length - 1,
                          current + (event.key === 'ArrowDown' ? 1 : -1),
                        ),
                      );
              options[next]?.focus();
            }}
          >
            {options.map((option) => (
              <button
                type="button"
                key={option.value}
                role="option"
                aria-selected={option.value === value}
                tabIndex={-1}
                onClick={() => {
                  close(true);
                  onChange(option.value);
                }}
              >
                {option.label}
                <span className="gea-task-status-check" aria-hidden="true">
                  {option.value === value ? '✓' : ''}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

type Task = {
  id: string;
  task_name: string;
  status: (typeof states)[number] | '待办理';
  owner: string | null;
  dispatcher: string | null;
  due_date: string | null;
  overdue?: boolean;
  actions?: TaskAction[];
};
type TaskPage = {
  rows: Task[];
  page: number;
  total_rows: number;
  total_pages: number;
  native?: boolean;
  can_create?: boolean;
};
type TaskDetail = Task & {
  version: number;
  reviewer?: string | null;
  native?: boolean;
  current_node?: string;
  progress?: string | number;
  has_next_reviewer?: boolean;
  next_assignee?: 'optional' | 'required';
  rework_reason?: string;
  instruction: string;
  issue_id: string | null;
  dispatch_source?: {
    scope_type: string;
    scope: string;
    metric: string;
    period: string;
    statistic_type: string;
    cutoff: string;
    risk: string;
  };
  timeline: { action: string; actor: string; note: string; evidence: string; created_at: string }[];
};
type View = {
  query: { scope: string; q: string; status: string; overdue: string; page: number };
  id?: string;
  title?: string;
};
type Result = { view: View; page?: TaskPage; detail?: TaskDetail; error?: string };

const noteLabels: Record<TaskAction, string> = {
  start: '办理说明',
  restore_review: '重办修改说明',
  progress: '处理进展',
  submit: '实际处置结果',
  delegate: '指派说明',
  assign: '调整说明',
  withdraw: '撤回说明',
  accept: '验收意见',
  complete: '办理结果',
  advance: '交接说明',
  return: '退回原因与整改要求',
  cancel: '取消原因',
};
const successMessages: Record<TaskAction, string> = {
  start: '已开始办理。',
  restore_review: '已重提给原退回人。',
  progress: '进展已保存。',
  submit: '已提交验收。',
  delegate: '已指派给新负责人。',
  assign: '派发已调整。',
  withdraw: '已撤回验收。',
  accept: '任务已完成。',
  complete: '任务已办结。',
  advance: '已提交下一环节。',
  return: '已退回处理。',
  cancel: '任务已取消。',
};
const confirmations: Partial<Record<TaskAction, string>> = {
  accept: '确认通过验收？',
  complete: '确认办结任务？',
  return: '确认退回给负责人继续处理？',
  withdraw: '确认撤回验收？已提交的内容会保留在办理记录中。',
  cancel: '确认取消这条任务？',
};
type DirectoryPerson = Awaited<ReturnType<typeof searchWarningPeople>>['people'][number] & {
  member_id?: string;
};
type DirectorySearch = { people: DirectoryPerson[]; hasMore: boolean };
type ActionDraft = {
  note: string;
  evidence: string;
  person?: DirectoryPerson;
  instruction: string;
  dueDate: string;
  progress?: string;
};

function TaskAssignee({
  value,
  disabled,
  onChange,
  label = '新负责人',
  nativeRequest,
  optional = false,
}: {
  value?: DirectoryPerson;
  disabled: boolean;
  onChange: (person?: DirectoryPerson) => void;
  label?: string;
  nativeRequest?: typeof requestTaskService;
  optional?: boolean;
}) {
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<DirectorySearch>();
  const [error, setError] = useState('');
  const search = keyword.trim();
  useEffect(() => {
    if (!search || value) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const pending = nativeRequest
        ? nativeRequest<DirectorySearch>('assignees', { q: search }, controller.signal)
        : searchWarningPeople({ op: 'people', keyword: search, pageSize: 10 }, controller.signal);
      void pending.then(
        (result) => {
          if (!controller.signal.aborted) setResults(result);
        },
        () => {
          if (!controller.signal.aborted) setError('人员查询失败，请修改关键词后重试。');
        },
      );
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [nativeRequest, search, value]);

  return (
    <div className="gea-task-person">
      {value ? (
        <div className="gea-task-person-selected">
          <span>
            负责人　{value.realname || value.username}（{value.username}）
          </span>
          <button type="button" disabled={disabled} onClick={() => onChange(undefined)}>
            更换
          </button>
        </div>
      ) : (
        <>
          <label>
            {label} {optional ? '（选填）' : '*'}
            <input
              placeholder="输入姓名或 GEA 账号"
              maxLength={nativeRequest ? 64 : 80}
              disabled={disabled}
              aria-required={!optional}
              value={keyword}
              onChange={(event) => {
                if (event.target.value.trim() !== search) {
                  setError('');
                  setResults(undefined);
                }
                setKeyword(event.target.value);
              }}
            />
          </label>
          {search &&
            (error ? (
              <p role="alert" className="gea-task-handling-error">
                {error}
              </p>
            ) : !results ? (
              <p role="status">正在搜索人员…</p>
            ) : results.people.length ? (
              <ul aria-label="人员搜索结果">
                {results.people.map((person) => (
                  <li key={person.username}>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        setKeyword('');
                        setResults(undefined);
                        onChange(person);
                      }}
                    >
                      <strong>{person.realname || person.username}</strong>
                      <span>
                        {[person.username, person.orgCodeTxt].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p role="status">未找到匹配人员。</p>
            ))}
          {results?.hasMore && <p>可输入完整姓名或账号缩小范围。</p>}
        </>
      )}
    </div>
  );
}

const draftSchema = z.object({
  scope: z.string().trim().min(1).max(500),
  metrics: z.array(z.string().trim().min(1).max(80)).max(20),
  period: z.string().max(120),
  cutoff: z.string().max(120),
});
type Draft = z.infer<typeof draftSchema>;
export const parseApsDraft = (value: unknown) => draftSchema.parse(value);

export function ApsTaskDraft({
  draft,
  onClose,
  request = requestTaskService,
}: {
  draft: Draft;
  onClose: () => void;
  request?: typeof requestTaskService;
}) {
  const [created, setCreated] = useState(false);
  useEffect(() => {
    if (!created) return;
    const timer = window.setTimeout(onClose, 3500);
    return () => window.clearTimeout(timer);
  }, [created, onClose]);
  return createPortal(
    <section className="gea-task-inbox aps-dispatch" aria-label="产销协同任务">
      <style>{taskStyles}</style>
      {created ? (
        <div role="status">派发成功，可在处置待办的“我派发的”查看。</div>
      ) : (
        <CreateTask
          draft={draft}
          native
          request={request}
          onClose={onClose}
          onCreated={() => setCreated(true)}
        />
      )}
    </section>,
    document.body,
  );
}

function CreateTask({
  draft,
  request,
  native,
  onClose,
  onCreated,
}: {
  draft?: Draft;
  request: typeof requestTaskService;
  native: boolean;
  onClose: () => void;
  onCreated: (id: string, title: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [editedTitle, setEditedTitle] = useState<string>();
  const [metric, setMetric] = useState(draft?.metrics[0] ?? '指标核查');
  const [due, setDue] = useState('');
  const [person, setPerson] = useState<DirectoryPerson>();
  const [nodes, setNodes] = useState<{ key: string; name: string; person?: DirectoryPerson }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resultUnknown, setResultUnknown] = useState(false);
  const pending = useRef(false);
  const key = useRef(crypto.randomUUID());
  const editNode = (key: string, changes: { name?: string; person?: DirectoryPerson }) =>
    setNodes((current) =>
      current.map((node) => (node.key === key ? { ...node, ...changes } : node)),
    );
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="gea-task-create"
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending.current) onClose();
      }}
    >
      <form
        aria-labelledby={heading}
        className="gea-task-handling"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || resultUnknown) return;
          const data = new FormData(event.currentTarget);
          const title = String(data.get('title')).trim();
          const instruction = String(data.get('instruction')).trim();
          if (!title || !instruction) return setError('请填写任务名称和办理要求。');
          if (nodes.length ? nodes.some((node) => !node.name.trim() || !node.person) : !person)
            return setError(nodes.length ? '请填写每个环节名称并选择处理人。' : '请选择负责人。');
          if (!due) return setError('请选择截止日期。');
          pending.current = true;
          setBusy(true);
          setError('');
          try {
            const result = await request<{ id: string }>('dispatch', {
              title,
              instruction,
              ...(nodes.length
                ? {
                    nodes: nodes.map((node) => ({
                      name: node.name.trim(),
                      owner_username: node.person?.username,
                    })),
                  }
                : { owner_username: person?.username }),
              due_date: due,
              request_key: key.current,
            });
            onCreated(result.id, title);
          } catch (e) {
            const code = e instanceof Error ? e.message : '';
            if (
              native &&
              ![
                'AGED_TASK_HTTP_400',
                'AGED_TASK_HTTP_401',
                'AGED_TASK_HTTP_403',
                'AGED_TASK_HTTP_422',
                'AGED_TASK_NOT_CONFIGURED',
                'LOGIN_REQUIRED',
              ].includes(code)
            )
              setResultUnknown(true);
            setError(
              code === 'AGED_TASK_HTTP_403'
                ? '当前账号没有创建任务权限。'
                : code === 'AGED_TASK_HTTP_400' || code === 'AGED_TASK_HTTP_422'
                  ? '请检查任务字段和负责人后重试。'
                  : '创建结果尚未确认，请先在“我派发的”核对任务。',
            );
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        <h3 id={heading}>{draft ? '派发任务 · ' + draft.scope : '新建任务'}</h3>
        {draft && (
          <>
            <p>
              {draft.period} · 数据截止 {draft.cutoff}
            </p>
            <fieldset className="aps-dispatch-metric" disabled={busy}>
              <legend>异常指标</legend>
              {(draft.metrics.length ? draft.metrics : ['指标核查']).map((name) => (
                <button
                  type="button"
                  key={name}
                  aria-pressed={name === metric}
                  onClick={() => setMetric(name)}
                >
                  {name}
                </button>
              ))}
            </fieldset>
          </>
        )}
        <label>
          任务名称 *
          <input
            value={editedTitle ?? (draft ? (draft.scope + ' · ' + metric).slice(0, 160) : '')}
            onChange={(event) => setEditedTitle(event.target.value)}
            name="title"
            autoFocus
            required
            maxLength={160}
            disabled={busy}
          />
        </label>
        <label>
          办理要求 *
          <textarea
            name="instruction"
            defaultValue={
              draft
                ? `请核查${draft.scope}的异常指标，反馈原因并落实纠偏措施。（${draft.period}，数据截止${draft.cutoff}）`
                : undefined
            }
            rows={3}
            required
            maxLength={2000}
            disabled={busy}
          />
        </label>
        {native && (
          <label className="gea-task-sequence-toggle">
            <input
              type="checkbox"
              checked={nodes.length > 0}
              disabled={busy}
              onChange={(event) =>
                setNodes(
                  event.target.checked
                    ? [
                        { key: crypto.randomUUID(), name: '办理' },
                        { key: crypto.randomUUID(), name: '验收' },
                      ]
                    : [],
                )
              }
            />
            逐级办理与验收
          </label>
        )}
        {nodes.length ? (
          <>
            {nodes.map((node, index) => (
              <fieldset className="gea-task-sequence-stage" key={node.key}>
                <legend>第 {index + 1} 环节</legend>
                <label>
                  环节名称 *
                  <input
                    required
                    maxLength={64}
                    disabled={busy}
                    value={node.name}
                    onChange={(event) => editNode(node.key, { name: event.target.value })}
                  />
                </label>
                <TaskAssignee
                  label={'第 ' + (index + 1) + ' 环节处理人'}
                  value={node.person}
                  disabled={busy}
                  nativeRequest={request}
                  onChange={(selected) => editNode(node.key, { person: selected })}
                />
                {nodes.length > 2 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setNodes((current) => current.filter((item) => item.key !== node.key))
                    }
                  >
                    移除第 {index + 1} 环节
                  </button>
                )}
              </fieldset>
            ))}
            <button
              type="button"
              disabled={busy || nodes.length >= 20}
              onClick={() =>
                setNodes((current) => [...current, { key: crypto.randomUUID(), name: '' }])
              }
            >
              添加环节
            </button>
          </>
        ) : (
          <TaskAssignee
            label="负责人"
            value={person}
            disabled={busy}
            onChange={setPerson}
            nativeRequest={native ? request : undefined}
          />
        )}
        <TaskDuePicker
          minimum={new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(
            new Date(),
          )}
          value={due}
          onChange={setDue}
          disabled={busy}
        />
        {error && (
          <p role="alert" className="gea-task-handling-error">
            {error}
          </p>
        )}
        <div className="gea-task-handling-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" disabled={busy || resultUnknown} className="gea-task-primary">
            {busy ? '正在创建…' : draft ? '确认派发' : '创建任务'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function TaskHandling({
  detail,
  request,
  onRefresh,
}: {
  detail: TaskDetail;
  request: typeof requestTaskService;
  onRefresh: (detail: TaskDetail) => void;
}) {
  const [selected, setSelected] = useState<TaskAction>();
  const [drafts, setDrafts] = useState<Partial<Record<TaskAction, ActionDraft>>>({});
  const [busy, setBusy] = useState(false);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const pending = useRef(false);
  const id = useId();
  const actions = detail.actions ?? [];
  const action = selected && actions.includes(selected) ? selected : actions[0];
  const submitted = detail.timeline.find((entry) => entry.action === '提交验收');
  const nextAssignee = (action === 'advance' || action === 'accept') && detail.next_assignee;
  const assignee = action === 'assign' || action === 'delegate' || nextAssignee;
  const evidenceField = !detail.native && (action === 'progress' || action === 'submit');
  const noteRequired = detail.native
    ? action === 'progress' ||
      action === 'restore_review' ||
      action === 'return' ||
      action === 'cancel'
    : action !== 'accept' && action !== 'withdraw';
  const draft: ActionDraft = (action && drafts[action]) || {
    note: action === 'submit' ? submitted?.note || '' : '',
    evidence: action === 'submit' ? submitted?.evidence || '' : '',
    dueDate: detail.due_date || '',
    instruction: detail.instruction || '',
  };
  const labelFor = (value: TaskAction) =>
    value === 'accept' && detail.has_next_reviewer
      ? '本级验收通过'
      : value === 'accept' && detail.native
        ? '最终验收通过'
        : actionLabels[value];

  function edit(values: Partial<ActionDraft>) {
    if (!action) return;
    setDrafts((previous) => ({ ...previous, [action]: { ...draft, ...values } }));
    setConfirm(false);
  }

  async function refresh() {
    try {
      onRefresh(await request<TaskDetail>('detail', { id: detail.id }));
      setRefreshNeeded(false);
    } catch {
      setRefreshNeeded(true);
      setError('无法加载最新办理记录，请重新读取。');
    }
  }

  async function run(save: boolean) {
    if (pending.current) return;
    setError('');
    if (save) {
      if (!action) return;
      if (assignee && nextAssignee !== 'optional' && !draft.person)
        return setError('请从 GEA 人员目录选择新负责人。');
      if (action === 'assign' && (!draft.instruction.trim() || !draft.dueDate))
        return setError('请填写处理要求和截止日期。');
      if (noteRequired && !draft.note.trim()) return setError('请填写' + noteLabels[action] + '。');
      if (
        action === 'progress' &&
        draft.progress &&
        !/^(?:[0-9]|[1-9][0-9]|100)$/.test(draft.progress)
      )
        return setError('进度须为 0 至 100 的整数。');
      if (action === 'submit' && evidenceField && !draft.evidence.trim())
        return setError('提交验收前请填写处置凭据。');
      if (confirmations[action] && !confirm) {
        setConfirm(true);
        return;
      }
    }
    pending.current = true;
    setBusy(true);
    try {
      if (save && action) {
        await request('action', {
          id: detail.id,
          action,
          version: detail.version,
          note: draft.note,
          evidence: draft.evidence,
          ...(detail.native && action === 'progress' && draft.progress
            ? { progress: Number(draft.progress) }
            : {}),
          ...(assignee && draft.person
            ? detail.native && draft.person.member_id
              ? { assignee_id: draft.person.member_id }
              : { owner_username: draft.person.username }
            : {}),
          ...(action === 'assign'
            ? { instruction: draft.instruction, due_date: draft.dueDate }
            : {}),
        });
        setSuccess(
          action === 'accept' && detail.has_next_reviewer
            ? '本级验收通过，已提交上一级。'
            : successMessages[action],
        );
        setDrafts({});
        setSelected(undefined);
      }
      await refresh();
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : '';
      if (code === 'AGED_TASK_HTTP_422') {
        setError('所选 GEA 账号无效或已停用，请更换负责人。');
      } else if (code === 'AGED_TASK_HTTP_400') {
        setError('请检查办理内容。继续指派时，请选择尚未参与此任务的人员。');
      } else {
        setRefreshNeeded(true);
        setError(
          code === 'AGED_TASK_HTTP_409'
            ? '任务已更新。请读取最新记录后再操作，已填写内容会保留。'
            : '暂时无法确认办理结果。请先读取最新记录，核对后再操作。',
        );
      }
    } finally {
      pending.current = false;
      setBusy(false);
      setConfirm(false);
    }
  }

  if (!action && !submitted && !success && !error) return null;
  return (
    <section className="gea-task-handling" aria-labelledby={id + '-heading'} aria-busy={busy}>
      <h3 id={id + '-heading'}>{action ? '办理任务' : '处置结果'}</h3>
      {submitted && (
        <div className="gea-task-submission">
          <strong>
            最近提交 · {submitted.actor} · {submitted.created_at}
          </strong>
          <p>{submitted.note}</p>
          {submitted.evidence && <p>处置凭据　{submitted.evidence}</p>}
        </div>
      )}
      {action && (
        <>
          <div className="gea-task-operation">
            <TaskSelect
              label="办理操作"
              options={actions.map((value) => ({ value, label: labelFor(value) }))}
              value={action}
              disabled={busy || refreshNeeded}
              onChange={(value) => {
                setSelected(value);
                setError('');
                setConfirm(false);
              }}
            />
          </div>
          {assignee && (
            <TaskAssignee
              key={action}
              value={draft.person}
              nativeRequest={detail.native ? request : undefined}
              optional={nextAssignee === 'optional'}
              disabled={busy || refreshNeeded}
              onChange={(person) => edit({ person })}
            />
          )}
          {action === 'assign' && (
            <>
              <label>
                处理要求 *
                <textarea
                  rows={3}
                  maxLength={5000}
                  disabled={busy}
                  aria-required="true"
                  value={draft.instruction}
                  onChange={(event) => edit({ instruction: event.target.value })}
                />
              </label>
              <label>
                截止日期 *
                <input
                  type="date"
                  disabled={busy}
                  aria-required="true"
                  value={draft.dueDate}
                  onChange={(event) => edit({ dueDate: event.target.value })}
                />
              </label>
            </>
          )}
          <label>
            {noteLabels[action]}
            {noteRequired ? ' *' : '（选填）'}
            <textarea
              rows={3}
              maxLength={detail.native ? 2000 : 5000}
              disabled={busy}
              aria-required={noteRequired}
              value={draft.note}
              onChange={(event) => edit({ note: event.target.value })}
            />
          </label>
          {detail.native && action === 'progress' && (
            <label>
              进度百分比（选填）
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={draft.progress ?? ''}
                disabled={busy}
                onChange={(event) => edit({ progress: event.target.value })}
              />
            </label>
          )}
          {evidenceField && (
            <label>
              处置凭据{action === 'submit' ? ' *' : '（选填）'}
              <textarea
                rows={2}
                placeholder="填写处置单号、记录位置或链接"
                maxLength={5000}
                disabled={busy}
                aria-required={action === 'submit'}
                value={draft.evidence}
                onChange={(event) => edit({ evidence: event.target.value })}
              />
            </label>
          )}
        </>
      )}
      {success && (
        <p className="gea-task-handling-success" role="status">
          {success}
        </p>
      )}
      {error && (
        <p className="gea-task-handling-error" role="alert">
          {error}
        </p>
      )}
      {confirm && action && (
        <p role="status">
          {action === 'accept' && detail.has_next_reviewer
            ? '确认通过本级验收并提交上一级？'
            : confirmations[action]}
        </p>
      )}
      {(action || refreshNeeded) && (
        <div className="gea-task-handling-actions">
          {refreshNeeded ? (
            <button type="button" disabled={busy} onClick={() => void run(false)}>
              读取最新记录
            </button>
          ) : (
            action && (
              <>
                {confirm && (
                  <button type="button" onClick={() => setConfirm(false)}>
                    返回编辑
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  className={
                    ['return', 'withdraw', 'cancel'].includes(action)
                      ? 'gea-task-danger'
                      : 'gea-task-primary'
                  }
                  onClick={() => void run(true)}
                >
                  {confirm ? '确认操作' : labelFor(action)}
                </button>
              </>
            )
          )}
        </div>
      )}
    </section>
  );
}

function taskError(reason: unknown) {
  switch (reason instanceof Error ? reason.message : '') {
    case 'LOGIN_REQUIRED':
    case 'AGED_TASK_HTTP_401':
      return '请登录 GEA 后查询待办。';
    case 'AGED_TASK_HTTP_403':
      return '当前账号没有待办访问权限。';
    case 'AGED_TASK_HTTP_404':
      return '任务不存在或当前账号无权查看。';
    case 'AGED_TASK_NOT_CONFIGURED':
      return '当前环境尚未配置待办服务。';
    case 'AGED_TASK_HTTP_503':
      return '待办服务暂不可用，请稍后重试。';
    default:
      return '待办查询失败，请重试。';
  }
}

export function TaskInbox({
  request = requestTaskService,
  allTasks = false,
}: { request?: typeof requestTaskService; allTasks?: boolean } = {}) {
  const [view, setView] = useState<View>({
    query: { scope: allTasks ? 'all' : 'mine', q: '', status: '', overdue: '', page: 1 },
  });
  const [keyword, setKeyword] = useState('');
  const [result, setResult] = useState<Result>();
  const [native, setNative] = useState(false);
  const [creating, setCreating] = useState(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const refreshCurrent = useRef<(() => void) | undefined>(undefined);
  const current = result?.view === view ? result : undefined;
  const query = (values: Partial<View['query']>) =>
    setView({ query: { ...view.query, page: 1, ...values } });

  const openTask = (task: Task, page: number) =>
    setView({ query: { ...view.query, page }, id: task.id, title: task.task_name || task.id });

  useEffect(() => {
    if (view.id) detailHeading.current?.focus();
  }, [view.id]);

  useEffect(() => {
    let controller: AbortController | undefined;
    function load(background = false) {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const pending: Promise<Result> = view.id
        ? request<TaskDetail>('detail', { id: view.id }, signal).then((detail) => ({
            view,
            detail,
          }))
        : request<TaskPage>('list', view.query, signal).then((page) => ({ view, page }));
      void pending.then(
        (next) => {
          if (signal.aborted) return;
          if (next.page) {
            setNative(Boolean(next.page.native));
            if (next.page.native && view.query.scope === 'review') {
              setView({ query: { ...view.query, scope: 'mine', page: 1 } });
              return;
            }
          }
          setResult((previous) =>
            previous?.view === view &&
            previous.detail &&
            next.detail &&
            previous.detail.version >= next.detail.version
              ? previous
              : next,
          );
        },
        (reason) => {
          if (signal.aborted) return;
          const denied =
            reason instanceof Error &&
            [
              'LOGIN_REQUIRED',
              'AGED_TASK_HTTP_401',
              'AGED_TASK_HTTP_403',
              'AGED_TASK_HTTP_404',
            ].includes(reason.message);
          setResult((previous) =>
            background && !denied && previous?.view === view
              ? previous
              : { view, error: taskError(reason) },
          );
        },
      );
    }
    const refreshVisible = () => {
      if (document.visibilityState !== 'hidden') load(true);
    };
    refreshCurrent.current = () => load(true);
    load();
    const timer = window.setInterval(refreshVisible, 30_000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      controller?.abort();
      refreshCurrent.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [view, request]);

  const detail = current?.detail;
  const page = current?.page;
  const labelFor = (task: Task) =>
    task.actions?.includes('progress')
      ? '更新进展'
      : task.actions?.includes('accept')
        ? '验收任务'
        : task.actions?.length
          ? '办理任务'
          : '查看详情';
  return (
    <section className="gea-task-inbox" aria-label="处置待办">
      <style>{taskStyles}</style>
      {creating && (
        <CreateTask
          request={request}
          native={native}
          onClose={() => setCreating(false)}
          onCreated={(id, title) => {
            setCreating(false);
            setKeyword('');
            setView({
              id,
              title,
              query: { scope: 'sent', q: '', status: '', overdue: '', page: 1 },
            });
          }}
        />
      )}
      {view.id ? (
        <header className="gea-task-detail-heading">
          <div className="gea-task-detail-title">
            <h2 ref={detailHeading} tabIndex={-1}>
              {detail?.task_name || view.title || '待办详情'}
            </h2>
            {detail && (
              <span className="gea-task-status" data-status={detail.status}>
                {detail.status}
              </span>
            )}
          </div>
          <div className="gea-task-detail-actions">
            <button type="button" onClick={() => refreshCurrent.current?.()}>
              刷新详情
            </button>
            <button type="button" onClick={() => setView({ query: view.query })}>
              返回待办列表
            </button>
          </div>
        </header>
      ) : (
        <header className="gea-task-heading">
          {allTasks ? (
            <h2 className="gea-task-list-title">全部待办</h2>
          ) : (
            <div className="gea-task-list-actions">
              <div className="gea-task-scopes" role="group" aria-label="处理范围">
                {Object.entries(scopes)
                  .filter(([value]) => (native ? value !== 'review' : value !== 'history'))
                  .map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={view.query.scope === value}
                      onClick={() =>
                        query(
                          value === 'history' || view.query.scope === 'history'
                            ? { scope: value, status: '', overdue: '' }
                            : { scope: value },
                        )
                      }
                    >
                      {label}
                    </button>
                  ))}
              </div>
              {native && page && page.can_create !== false && (
                <button
                  type="button"
                  className="gea-task-primary"
                  onClick={() => setCreating(true)}
                >
                  新建任务
                </button>
              )}
            </div>
          )}
          <form
            className="gea-task-filters"
            onSubmit={(event) => {
              event.preventDefault();
              query({ q: keyword.trim() });
            }}
          >
            <TaskSelect
              label="状态"
              options={
                native
                  ? nativeStatusOptions
                  : view.query.scope === 'history'
                    ? historyStatusOptions
                    : statusOptions
              }
              value={view.query.status}
              onChange={(status) => query({ status })}
            />
            {view.query.scope !== 'history' && (
              <label className="gea-task-filter-label gea-task-overdue-filter">
                <input
                  type="checkbox"
                  checked={view.query.overdue === '1'}
                  onChange={(event) => query({ overdue: event.target.checked ? '1' : '' })}
                />
                仅逾期
              </label>
            )}
            <div className="gea-task-search">
              <span className="gea-task-search-icon" aria-hidden="true" />
              <input
                type="search"
                aria-label="关键词"
                maxLength={native ? 160 : 200}
                value={keyword}
                placeholder="搜索待办"
                onChange={(event) => {
                  setKeyword(event.target.value);
                  if (!event.target.value && view.query.q) query({ q: '' });
                }}
              />
              {keyword && (
                <button
                  className="gea-task-search-clear"
                  type="button"
                  aria-label="清空关键词"
                  onClick={(event) => {
                    event.currentTarget.parentElement?.querySelector('input')?.focus();
                    setKeyword('');
                    query({ q: '' });
                  }}
                >
                  ×
                </button>
              )}
            </div>
            <button className="gea-task-primary" type="submit">
              查询
            </button>
            {(keyword || view.query.status || view.query.overdue) && (
              <button
                type="button"
                onClick={() => {
                  setKeyword('');
                  query({ q: '', status: '', overdue: '' });
                }}
              >
                清空条件
              </button>
            )}
            {page && (
              <span className="gea-task-count">
                共 <strong>{page.total_rows}</strong> 条
              </span>
            )}
          </form>
        </header>
      )}
      <div className="gea-task-results" aria-busy={!current}>
        {!current && (
          <div className="gea-task-feedback" role="status">
            <span>{view.id ? '正在读取任务详情…' : '正在查询待办…'}</span>
            <span className="gea-task-skeleton" aria-hidden="true" />
          </div>
        )}
        {current?.error && (
          <div className="gea-task-feedback" role="alert">
            <span>{current.error}</span>
            <button type="button" onClick={() => setView({ ...view })}>
              重试
            </button>
          </div>
        )}
        {page &&
          (page.rows.length ? (
            <>
              <div className="gea-task-table">
                <table>
                  <thead>
                    <tr>
                      <th>任务名称</th>
                      <th>负责人</th>
                      <th>派发人</th>
                      <th>截止日期</th>
                      <th>状态</th>
                      <th scope="col" className="gea-task-row-action">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.rows.map((task) => (
                      <tr key={task.id}>
                        <td>
                          <button
                            type="button"
                            className="gea-task-title-button"
                            onClick={() => openTask(task, page.page)}
                          >
                            {task.task_name || task.id}
                          </button>
                        </td>
                        <td>{task.owner || '—'}</td>
                        <td>{task.dispatcher || '—'}</td>
                        <td>{task.due_date || '—'}</td>
                        <td>
                          <span className="gea-task-status" data-status={task.status}>
                            {task.status}
                          </span>
                          {task.overdue ? <span className="gea-task-overdue"> 已逾期</span> : null}
                        </td>
                        <td className="gea-task-row-action">
                          <button
                            type="button"
                            className="gea-task-detail-button"
                            aria-label={`${labelFor(task)}：${task.task_name || task.id}`}
                            onClick={() => openTask(task, page.page)}
                          >
                            {labelFor(task)}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="gea-task-pagination">
                <span>
                  共 {page.total_rows} 条 · 第 {page.page} / {page.total_pages} 页
                </span>
                <button
                  type="button"
                  disabled={page.page <= 1}
                  onClick={() => query({ page: page.page - 1 })}
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={page.page >= page.total_pages}
                  onClick={() => query({ page: page.page + 1 })}
                >
                  下一页
                </button>
              </div>
            </>
          ) : (
            <p className="gea-task-feedback gea-task-empty" role="status">
              {view.query.q || view.query.status || view.query.overdue
                ? '当前筛选没有匹配的待办。'
                : '当前范围暂无待办。'}
            </p>
          ))}
        {detail && (
          <article className="gea-task-detail">
            <dl className="gea-task-facts">
              <div>
                <dt>负责人</dt>
                <dd>{detail.owner || '—'}</dd>
              </div>
              <div>
                <dt>派发人</dt>
                <dd>{detail.dispatcher || '—'}</dd>
              </div>
              <div>
                <dt>截止日期</dt>
                <dd>{detail.due_date || '—'}</dd>
              </div>
              {detail.reviewer && (
                <div>
                  <dt>当前验收人</dt>
                  <dd>{detail.reviewer}</dd>
                </div>
              )}
              {detail.current_node && (
                <div>
                  <dt>当前环节</dt>
                  <dd>{detail.current_node}</dd>
                </div>
              )}
              {detail.rework_reason && (
                <div>
                  <dt>退回原因</dt>
                  <dd>{detail.rework_reason}</dd>
                </div>
              )}
              {(typeof detail.progress === 'number' || typeof detail.progress === 'string') && (
                <div>
                  <dt>进度</dt>
                  <dd>{detail.progress}</dd>
                </div>
              )}
            </dl>
            <div className="gea-task-reference">
              <span>
                任务编号 <span>{detail.id}</span>
              </span>
              {detail.issue_id && (
                <span>
                  来源问题 <span>{detail.issue_id}</span>
                </span>
              )}
            </div>
            <section className="gea-task-requirements">
              <h3>处理要求</h3>
              <p>{detail.instruction || '—'}</p>
            </section>
            {detail.dispatch_source && (
              <details className="gea-task-source">
                <summary>来源 · 产销协同看板</summary>
                <dl className="gea-task-facts">
                  <div>
                    <dt>分析对象</dt>
                    <dd>{detail.dispatch_source.scope}</dd>
                  </div>
                  <div>
                    <dt>来源维度</dt>
                    <dd>{detail.dispatch_source.scope_type}</dd>
                  </div>
                  <div>
                    <dt>指标</dt>
                    <dd>{detail.dispatch_source.metric}</dd>
                  </div>
                  <div>
                    <dt>分析周期</dt>
                    <dd>{detail.dispatch_source.period}</dd>
                  </div>
                  <div>
                    <dt>统计口径</dt>
                    <dd>{detail.dispatch_source.statistic_type}</dd>
                  </div>
                  <div>
                    <dt>数据截止</dt>
                    <dd>{detail.dispatch_source.cutoff}</dd>
                  </div>
                  <div>
                    <dt>风险状态</dt>
                    <dd>
                      <span className="gea-task-risk" data-risk={detail.dispatch_source.risk}>
                        {detail.dispatch_source.risk}
                      </span>
                    </dd>
                  </div>
                </dl>
              </details>
            )}
            <TaskHandling
              key={detail.id}
              detail={detail}
              request={request}
              onRefresh={(updated) =>
                setResult((previous) =>
                  previous?.view === view &&
                  (!previous.detail || updated.version >= previous.detail.version)
                    ? { view, detail: updated }
                    : previous,
                )
              }
            />
            <section className="gea-task-history">
              <h3>
                办理记录 <span>{detail.timeline.length} 条</span>
              </h3>
              {detail.timeline.length ? (
                <ol className="gea-task-timeline">
                  {detail.timeline.map((event, index) => (
                    <li key={index}>
                      <div className="gea-task-event-heading">
                        <strong>{event.action}</strong>
                        <span>{event.actor}</span>
                        <time dateTime={event.created_at.replace(' ', 'T')}>
                          {event.created_at}
                        </time>
                      </div>
                      {event.note && <p>{event.note}</p>}
                      {event.evidence &&
                        !(
                          ['自行创建', '派发任务'].includes(event.action) &&
                          event.evidence.startsWith('gea-task-source:')
                        ) && (
                          <p className="gea-task-event-evidence">
                            <span>处置凭据</span>
                            {event.evidence}
                          </p>
                        )}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="gea-task-reference">暂无办理记录。</p>
              )}
            </section>
          </article>
        )}
      </div>
    </section>
  );
}
