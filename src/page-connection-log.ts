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
  PAGE_AGENT_PRESET_NOT_ALLOWED: '当前对话使用的智能体不适用于此页面',
  PAGE_SESSION_CHANGED: '当前页面关联的对话已变化',
  PAGE_METRIC_CONTEXT_TOO_LARGE: '页面指标快照超过容量上限',
  INVALID_PAGE_CONTEXT: '页面快照格式不符合要求',
  PAGE_REFERENCE_ACCESS_DENIED: '当前对话无权引用此页面',
  PAGE_VIEW_READ_ONLY: '当前页面仅支持读取',
  PAGE_ACCESS_DENIED: '当前账号未获页面授权',
  PAGE_DISCONNECTED: '页面已断开连接',
  PAGE_OPERATION_NOT_ALLOWED: '此页面不允许该操作',
  PAGE_CAPTURE_DENIED: '此页面不允许采集快照',
  PAGE_VERSION_REQUIRED: '需要指定页面版本',
  PAGE_VERSION_UNAVAILABLE: '页面版本已不可用',
  UNSUPPORTED_PAGE_CATALOG_SOURCE: '页面操作目录来源不受支持',
  INVALID_PAGE_DRAFT: '页面草稿格式无效',
  INVALID_PAGE_QUESTION: '页面问题格式无效',
  INVALID_CONVERSATION: '对话标识无效',
  HTML_PAGE_REQUIRED: '该操作需要业务网页',
  HTML_METHOD_NOT_ALLOWED: '业务网页不允许该调用',
  METHOD_NOT_ALLOWED: '调用方式不受支持',
  ACTION_NOT_ALLOWED: '此页面不允许该动作',
  EFFECT_NOT_ALLOWED: '当前业务权限不允许此操作',
  GEA_PLUGIN_CONSUMER_NOT_ALLOWED: '当前插件未登记此业务能力',
  GEA_MCP_SESSION_REJECTED: '网关未接受本次会话',
  GEA_MCP_CONSUMER_REQUIRED: '缺少网关业务身份',
  AGENT_RESOURCE_OWNER_CHANGED: '智能体资源已重新加载',
  INVALID_AGENT_RESOURCE_IDENTITY: '智能体资源标识不匹配',
  INVALID_AGENT_RESOURCE_REFERENCES: '智能体依赖的资源不匹配',
  WORKBENCH_AGENT_UNAVAILABLE: '页面智能体服务不可用',
  PAGE_SESSION_EXPIRED: '页面会话已过期',
  PAGE_SESSION_REJECTED: '页面会话未获批准',
  PAGE_SESSION_NOT_FOUND: '未找到页面会话',
  PAGE_SESSION_MAX_LIFETIME_EXCEEDED: '页面会话已超过最长使用时间',
  SESSION_EXPIRED: '页面会话已过期',
  SESSION_REJECTED: '会话未获批准',
  SESSION_MAX_LIFETIME_EXCEEDED: '会话已超过最长使用时间',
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

function safeConnectionCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (Object.hasOwn(connectionReasons, value) ||
      /^(?:GEA_(?:MCP_SESSION_)?)?HTTP_[45]\d\d$/.test(value))
  );
}

export function connectionReason(code: string) {
  if (/^GEA_MCP_SESSION_HTTP_[45]\d\d$/.test(code)) return '网关会话请求失败';
  if (/^GEA_HTTP_[45]\d\d$/.test(code)) return '业务接口请求失败';
  return Object.hasOwn(connectionReasons, code) ? connectionReasons[code] : undefined;
}

export function connectionErrorCode(error: unknown) {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    safeConnectionCode(error.code) &&
    error.code !== 'UNKNOWN_ERROR'
  )
    return error.code;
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
  return safeConnectionCode(code) ? code : 'UNKNOWN_ERROR';
}

export function connectionMessage(error: unknown) {
  const code = connectionErrorCode(error);
  return code === 'UNKNOWN_ERROR' ? (error instanceof Error ? error.message : String(error)) : code;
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
