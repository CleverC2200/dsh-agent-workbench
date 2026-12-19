import type {
  ConnectionRecord,
  ConnectionStage,
  ConnectionStep,
} from './workbench/api-log-contract.ts';

export type ConnectionSink = (record: ConnectionRecord) => void;
export type ConnectionReporter = (scope: string, record: ConnectionRecord) => void;

export const connectionReasons: Readonly<Record<string, string>> = {
  WORKBENCH_WORKSPACE_REQUIRED: '未选择工作区',
  WORKBENCH_WORKSPACE_UNAVAILABLE: '工作区不可用',
  RESOURCE_LIST_UNAVAILABLE: '无法读取智能体资源列表',
  RESOURCE_SELECTION_FAILED: '无法选择页面智能体',
  RESOURCE_DRAFT_CHANGED: '原会话草稿已变化',
  AGENT_RESOURCE_DISABLED_OR_MISSING: '智能体资源未启用或不存在',
  PAGE_SESSION_UNAVAILABLE: '会话当前不可用',
  PAGE_SESSION_PRESET_UNAVAILABLE: '会话缺少指定的智能体预设',
  PAGE_SESSION_RECOVERY_MISMATCH: '恢复的会话与预设或目录不匹配',
  PAGE_SESSION_IDENTITY_MISMATCH: '会话与当前登录身份不匹配',
  PAGE_SESSION_WORKSPACE_MISMATCH: '会话工作区不匹配',
  PAGE_AGENT_NOT_READY: '智能体尚未就绪',
  PAGE_AGENT_SESSION_MISMATCH: '智能体与页面会话不匹配',
  PAGE_AGENT_MISSING: '缺少有效会话',
  PAGE_RESOURCE_NOT_ALLOWED: '页面未获该资源授权',
  PAGE_CHANGED: '当前页面或身份已变化',
  PAGE_VIEW_MISMATCH: '读取授权不属于当前页面',
  PAGE_VIEW_SESSION_MISMATCH: '读取授权绑定了其他会话',
  PAGE_VIEW_RELEASED: '业务视图授权已释放',
  PAGE_VIEW_UNAVAILABLE: '未取得业务视图授权',
  PAGE_VIEW_NOT_ALLOWED: '页面没有独立读取授权',
  PAGE_HANDSHAKE_TIMEOUT: '页面未在规定时间内响应握手',
  PAGE_CONNECTION_LOST: '页面连接已中断',
  PAGE_REQUEST_FAILED: '页面请求未成功',
  PAGE_OWNER_RELEASED: '页面对话绑定已释放',
  PAGE_IDENTITY_CHANGED: '登录身份已变化',
  PAGE_REFERENCE_LOGIN_REQUIRED: '页面引用需要重新登录',
  BUSINESS_PAGE_RELEASED: '业务页面已释放',
  GEA_AGENT_RESOURCE_MISSING: '智能体资源不存在',
  GEA_AGENT_RESOURCE_UNAVAILABLE: '智能体资源不可用',
  GEA_CAPABILITY_DISABLED: '当前业务能力已停用',
  GEA_CAPABILITY_MOCK_ONLY: '当前能力只提供模拟数据',
  GEA_CAPABILITY_EFFECT_NOT_ALLOWED: '当前能力不允许此操作',
  GEA_AGENT_RESOURCE_DISABLED: '智能体资源已停用',
  GEA_IDENTITY_INCOMPLETE: '登录身份信息不完整',
  AGENT_ACCESS_DENIED: '当前账号未获智能体授权',
  LOGIN_REQUIRED: '需要登录',
  PAGE_CONTEXT_TOO_LARGE: '页面快照超过容量上限',
  INVALID_WORKBENCH_CONTEXT: '页面可见数据校验未通过',
  INVALID_PAYLOAD: '请求字段校验未通过',
  INVALID_QUERY: '查询参数校验未通过',
  INVALID_SELECTION: '选择项校验未通过',
  PAGE_CATALOG_OWNER_MISMATCH: '页面操作目录与当前会话不匹配',
  PAGE_INTERPRETER_UNAVAILABLE: '所选智能体不可用',
  NETWORK_ERROR: '连接请求未能送达或未收到响应',
  TIMEOUT: '连接等待超时',
  SESSION_NOT_FOUND: '未找到原会话',
  UNKNOWN_ERROR: '未识别的连接错误',
};

export function connectionErrorCode(error: unknown) {
  if (!(error instanceof Error)) return 'UNKNOWN_ERROR';
  if (error.name === 'TimeoutError') return 'TIMEOUT';
  if (
    error instanceof TypeError &&
    /failed to fetch|networkerror|network request failed|fetch failed/i.test(error.message)
  )
    return 'NETWORK_ERROR';
  if (/^(Session unavailable:|session ".+" not found)/i.test(error.message))
    return 'SESSION_NOT_FOUND';
  const code = error.message.split(':', 1)[0];
  return Object.hasOwn(connectionReasons, code) || /^HTTP_[45]\d\d$/.test(code)
    ? code
    : 'UNKNOWN_ERROR';
}

export function connectionFailure(error: unknown) {
  const status = error instanceof Error && 'status' in error ? error.status : undefined;
  const code = connectionErrorCode(error);
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 400 || status > 599)
    return { code };
  return { code: code === 'UNKNOWN_ERROR' ? 'HTTP_' + status : code, status };
}

export function createConnectionTrace(
  report?: ConnectionSink,
  page = 'business',
  trigger: ConnectionRecord['trigger'] = 'open',
) {
  let current: ConnectionRecord | undefined;
  let stage: ConnectionStage = 'session';
  const start = (next: ConnectionStage) => {
    stage = next;
    if (report && !current && typeof globalThis.crypto?.randomUUID === 'function')
      current = { id: crypto.randomUUID(), page, trigger, startedAt: Date.now(), steps: [] };
  };
  const pending = new Set<ConnectionStage>();
  const record = (step: Omit<ConnectionStep, 'at' | 'stage'>) => {
    if (!report) return;
    start(stage);
    if (!current) return;
    const next = { ...current, steps: [...current.steps, { stage, at: Date.now(), ...step }] };
    current = step.result === 'retry' ? next : undefined;
    pending.clear();
    try {
      report(next);
    } catch {}
  };
  return {
    start,
    confirm(stage: ConnectionStage) {
      if (!pending.delete(stage) || pending.size) return;
      start(stage);
      record({ result: 'connected' });
    },
    retry(error: unknown, delayMs: number) {
      record({ result: 'retry', ...connectionFailure(error), delayMs: Math.round(delayMs) });
    },
    failed(error: unknown) {
      record({ result: 'failed', ...connectionFailure(error) });
    },
    connected(next: ConnectionStage) {
      if (next === 'bind' && current) {
        for (const { stage } of current.steps) {
          if (stage === 'bridge') pending.add('catalog');
          if (
            stage === 'events' ||
            stage === 'catalog' ||
            stage === 'register' ||
            stage === 'context'
          )
            pending.add(stage);
        }
        if (pending.size) return;
      }
      start(next);
      record({ result: 'connected' });
    },
    cancel() {
      pending.clear();
      if (current?.steps.length) record({ result: 'cancelled' });
      current = undefined;
    },
  };
}

export const reportPageConnection: ConnectionReporter = (scope, record) => {
  void fetch('/api/gea-proof/api-log/connection', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scope, record }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
};
