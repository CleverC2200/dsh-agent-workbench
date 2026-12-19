import { connectionReasons } from '../page-connection-log.ts';
import React, { useState } from 'react';
import { Copy, Search } from '@icon-park/react';
import type { ConnectionRecord, ConnectionStage } from './api-log-contract.ts';

const stages: Record<ConnectionStage, string> = {
  workspace: '打开工作区',
  resources: '读取智能体资源',
  select: '选择智能体',
  create: '创建会话',
  session: '打开会话',
  restore: '恢复会话',
  retain: '等待会话就绪',
  open: '申请页面绑定',
  bind: '绑定页面对话',
  'open-view': '打开业务视图',
  handshake: '页面握手',
  events: '接收页面事件',
  catalog: '同步页面操作',
  context: '同步可见数据',
  register: '注册页面操作',
  bridge: '维持连接',
};
const triggers = { open: '自动连接', manual: '手动重连', restore: '恢复会话' };
const time = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
function describe(record: ConnectionRecord) {
  const first = record.steps.find((step) => step.code);
  const last = record.steps.at(-1)!;
  const retries = record.steps.filter(
    (step, index) =>
      step.result === 'retry' &&
      record.steps[index + 1] &&
      record.steps[index + 1].result !== 'cancelled',
  ).length;
  const outcome =
    last.result === 'connected'
      ? first
        ? '已自动恢复'
        : '已连接'
      : last.result === 'retry'
        ? '重试中'
        : last.result === 'cancelled'
          ? '已取消'
          : '连接失败';
  return { first, last, retries, outcome };
}
export function ConnectionLogPanel({
  records,
  label,
  controls,
  copy,
}: {
  records: readonly ConnectionRecord[];
  label: (page: string) => string;
  controls: React.ReactNode;
  copy: (value: unknown) => void;
}) {
  const [query, setQuery] = useState('');
  const [abnormal, setAbnormal] = useState(false);
  const visible = records.filter((record) => {
    const { first, outcome } = describe(record);
    return (
      (!abnormal || first) &&
      [
        label(record.page),
        record.page,
        record.id,
        outcome,
        triggers[record.trigger],
        ...record.steps.flatMap((step) => [
          stages[step.stage],
          step.code && connectionReasons[step.code],
          step.code,
          step.status,
        ]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    );
  });
  return (
    <>
      <header className="gea-api-log-header" aria-label="页面连接工具栏">
        <div className="gea-api-log-actions">
          <div className="gea-api-search">
            <label>
              <Search size={16} />
              <input
                aria-label="搜索页面连接"
                placeholder="页面、阶段、错误码、连接 ID"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <button
            type="button"
            aria-pressed={abnormal}
            className={abnormal ? 'is-active' : ''}
            onClick={() => setAbnormal((value) => !value)}
          >
            只看发生过失败的连接
          </button>
          {controls}
        </div>
      </header>
      <div className="gea-connections">
        <div className="gea-connections-heading">
          <strong>页面连接 · {visible.length} 条</strong>
          <span>自动恢复后仍保留首次失败原因。展开记录可查看每次重试。</span>
        </div>
        {!visible.length && (
          <div className="gea-api-empty">
            <strong>{records.length ? '没有匹配的连接' : '暂无连接记录'}</strong>
          </div>
        )}
        {visible.map((record) => {
          const { first, last, retries, outcome } = describe(record);
          return (
            <details key={record.id} className="gea-connection">
              <summary>
                <time>{time.format(record.startedAt)}</time>
                <strong>{label(record.page)}</strong>
                <span
                  className={
                    'gea-api-outcome ' +
                    (last.result === 'connected'
                      ? 'is-success'
                      : last.result === 'failed'
                        ? 'is-error'
                        : 'is-pending')
                  }
                >
                  {outcome}
                </span>
                <span>
                  {first ? (
                    <>
                      首次失败 · {stages[first.stage]} ·{' '}
                      {first.code && connectionReasons[first.code] && (
                        <>{connectionReasons[first.code]} · </>
                      )}
                      <code>{first.code}</code>
                    </>
                  ) : (
                    stages[last.stage]
                  )}
                </span>
                <span>
                  重试 {retries} 次 · {Math.max(0, last.at - record.startedAt)} ms
                </span>
              </summary>
              <div className="gea-connection-details">
                <div className="gea-api-code-heading">
                  <span>
                    {triggers[record.trigger]} · {record.page} · 连接 ID {record.id}
                  </span>
                  <button type="button" onClick={() => copy(record)}>
                    <Copy size={14} /> 复制诊断
                  </button>
                </div>
                <ol>
                  {record.steps.map((step, index) => (
                    <li key={index}>
                      <time>{time.format(step.at)}</time> · {stages[step.stage]} ·{' '}
                      {step.result === 'connected'
                        ? '成功'
                        : step.result === 'cancelled'
                          ? '停止等待'
                          : '失败'}
                      {step.code && (
                        <>
                          {' '}
                          · <code>{step.code}</code>
                        </>
                      )}
                      {step.status && <> · HTTP {step.status}</>}
                      {step.delayMs !== undefined && <> · 等待 {step.delayMs} ms 后重试</>}
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}
