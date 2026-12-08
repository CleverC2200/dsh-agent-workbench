import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { SalesPlanDatePicker } from './sales-plan-date-picker.tsx';

type TaskSource = {
  id: string;
  facts: readonly (readonly [label: string, value: string])[];
  content: string;
};
type Task = { owner: string; due: string; content: string };
const TaskContext = createContext<{
  tasks: Readonly<Partial<Record<string, Task>>>;
  open: (source: TaskSource, target: HTMLButtonElement) => void;
} | null>(null);

export function SalesPlanTaskProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<TaskSource | null>(null);
  const [tasks, setTasks] = useState<Partial<Record<string, Task>>>({});
  const [due, setDue] = useState('');
  const [dateInvalid, setDateInvalid] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const task = active ? tasks[active.id] : undefined;
  useLayoutEffect(() => {
    if (active && !dialog.current?.open) dialog.current?.showModal();
  }, [active]);

  return (
    <TaskContext.Provider
      value={{
        tasks,
        open: (source, target) => {
          origin.current = target;
          setDue('');
          setDateInvalid(false);
          setActive(source);
        },
      }}
    >
      {children}
      <dialog
        ref={dialog}
        className="sales-plan-task-dialog"
        aria-label={task ? '查看任务' : '派发任务'}
        onClose={() => {
          setActive(null);
          origin.current?.focus({ preventScroll: true });
        }}
      >
        {active && (
          <div key={active.id}>
            <h3>{task ? '查看任务' : '派发任务'}</h3>
            <p>演示任务 · 仅记录在当前 Demo 页面</p>
            <dl className="sales-plan-task-facts">
              {active.facts.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {task ? (
              <>
                <dl className="sales-plan-task-facts">
                  <div>
                    <dt>责任人</dt>
                    <dd>{task.owner}</dd>
                  </div>
                  <div>
                    <dt>截止日期</dt>
                    <dd>{task.due}</dd>
                  </div>
                  <div>
                    <dt>任务内容</dt>
                    <dd>{task.content}</dd>
                  </div>
                </dl>
                <div className="sales-plan-task-actions">
                  <button
                    className="sales-plan-secondary"
                    type="button"
                    onClick={() => dialog.current?.close()}
                  >
                    关闭
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  const owner = String(data.get('owner')).trim();
                  const content = String(data.get('content')).trim();
                  if (!owner || !content) {
                    const field = event.currentTarget.elements.namedItem(
                      owner ? 'content' : 'owner',
                    ) as HTMLInputElement | HTMLTextAreaElement | null;
                    field?.setCustomValidity('请填写有效内容。');
                    field?.reportValidity();
                    return;
                  }
                  if (!due) {
                    setDateInvalid(true);
                    event.currentTarget
                      .querySelector<HTMLButtonElement>('.sales-plan-calendar-trigger')
                      ?.focus();
                    return;
                  }
                  setTasks((previous) => ({ ...previous, [active.id]: { owner, due, content } }));
                  dialog.current?.close();
                }}
              >
                <div className="sales-plan-task-fields">
                  <label>
                    责任人 *
                    <input
                      className="sales-plan-field"
                      name="owner"
                      required
                      onInput={(event) => event.currentTarget.setCustomValidity('')}
                    />
                  </label>
                  <SalesPlanDatePicker
                    label="截止日期"
                    value={due}
                    invalid={dateInvalid}
                    onChange={(date) => {
                      setDue(date);
                      setDateInvalid(false);
                    }}
                  />
                  <label>
                    任务内容 *
                    <textarea
                      className="sales-plan-field"
                      name="content"
                      required
                      defaultValue={active.content}
                      onInput={(event) => event.currentTarget.setCustomValidity('')}
                    />
                  </label>
                </div>
                <div className="sales-plan-task-actions">
                  <button
                    className="sales-plan-secondary"
                    type="button"
                    onClick={() => dialog.current?.close()}
                  >
                    取消
                  </button>
                  <button className="sales-plan-primary" type="submit">
                    确认派发
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </dialog>
    </TaskContext.Provider>
  );
}

export function SalesPlanTaskAction({ source }: { source: TaskSource }) {
  const context = useContext(TaskContext);
  if (!context) return null;
  const active = Boolean(context.tasks[source.id]);
  return (
    <div className="sales-plan-row-action">
      <span role="status">
        {active && <span className="sales-plan-status sales-plan-task-active">进行中</span>}
      </span>
      <button
        className="sales-plan-secondary"
        type="button"
        onClick={(event) => context.open(source, event.currentTarget)}
      >
        {active ? '查看任务' : '派发任务'}
      </button>
    </div>
  );
}
