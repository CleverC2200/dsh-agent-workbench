import { capturePage } from '../page-interaction/capture.ts';
import { connectionFailure } from '../page-connection-log.ts';
import { temporaryConnectionFailure } from '../business-page-connection.ts';
import { createPageRequest } from '../page-request.ts';
import {
  RegionalApprovalResubmitDialog,
  type SalesPlanSubmissionItem,
  type SalesPlanSubmissionOutcome,
} from './original/workbenches/regionalApproval/RegionalApprovalResubmitDialog.tsx';
import { createWorkflowPeriodLoader } from './workflow-loader.ts';
import '@arco-design/web-react/dist/css/arco.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button } from '@arco-design/web-react';
import i18next from 'i18next';
import {
  RegionalApprovalWorkbench,
  WorkbenchSessionProvider,
  BackendHttpError,
  type WorkbenchHost,
  type RegionalApprovalWorkbenchContext,
} from './original/index.ts';
import { WorkbenchHostProvider } from './original/bridge.ts';
import commonEn from './original/en-US.json' with { type: 'json' };
import commonZh from './original/zh-CN.json' with { type: 'json' };

import { salesPlanStagesForRoles } from './original/workbenches/regionalApproval/models/salesPlanAccessModel.ts';
import type { NativeBusinessStatus as Status } from './business-contract.ts';
import type { CopyKey } from '../client/locales.ts';
import './workbench.css';
import '../company/password-login.css';
import '../company/qr-login.css';
import { LoginSurface } from '../company/login-dialog.tsx';
import { mountPicker } from '../page-interaction/picker.ts';
import { ApiLogCenter } from './api-log-center.tsx';
import './api-log.css';
import type { PageElement } from '../page-bridge/catalog.ts';
import { workbenchCatalog } from '../shared/workbench-actions.ts';
import {
  startPageBridgeClient,
  type PageBridgeApplyResult,
} from '../page-interaction/page-bridge/client.ts';

type Translate = (key: CopyKey) => string;
type VisibleWorkbenchContext = {
  format: 'gea-workbench-visible-v1';
  sequence: number;
  view: 'regional-approval';
  quickQuestions: RegionalApprovalWorkbenchContext['quickQuestions'];
  scope: {
    month: string;
    planType: string;
    approvalStage: string;
    dimension: string | null;
  };
  visibleRows: Array<Record<string, string | number | null>>;
  selectedPlanIds: string[];
  expandedPlanIds: string[];
  expandedFields: Array<{
    id: string;
    label: string;
    value: string;
    editable: boolean;
  }>;
  pagination: { page: number; pageSize: number; total: number };
  evidence: {
    source: 'gea-user-session';
    completeness: 'paged-queue';
    queryState: 'success';
    dataVersion: string;
  };
};

function visibleWorkbenchContext(
  context: RegionalApprovalWorkbenchContext,
  sequence: number,
): VisibleWorkbenchContext | undefined {
  if (
    context.evidence.source !== 'gea-user-session' ||
    context.evidence.completeness !== 'paged-queue' ||
    context.evidence.queryState !== 'success'
  )
    return undefined;
  const rows = context.visibleEntities
    .filter((entity) => entity.source === 'gea')
    .map((entity) => ({
      planId: entity.id,
      organization: entity.organizationKey,
      planTypeCode: entity.planTypeCode ?? null,
      approvalState: String(entity.approvalState),
      status: entity.status ?? null,
      versionId: entity.versionId ?? null,
      seq: entity.seq ?? null,
      dealerCode: entity.dealerCode ?? null,
      orgCode: entity.orgCode ?? null,
      provinceCode: entity.provinceCode ?? null,
      areaCode: entity.areaCode ?? null,
      currentQty: entity.currentQty ?? null,
      currentAmount: entity.currentAmount ?? null,
      targetAmount: entity.targetAmount ?? null,
      skuCount: entity.skuCount ?? null,
      submitter: entity.submitter ?? null,
      returnReason: entity.returnReason ?? null,
    }));
  return {
    format: 'gea-workbench-visible-v1',
    sequence,
    view: 'regional-approval',
    quickQuestions: context.quickQuestions,
    scope: {
      month: context.scope.month,
      planType: context.scope.planType,
      approvalStage: context.scope.approvalStage,
      dimension: context.scope.dimension ?? null,
    },
    visibleRows: rows,
    selectedPlanIds: [
      ...new Set(
        context.selectedEntities
          .filter((entity) => entity.source === 'gea')
          .map((entity) => entity.id),
      ),
    ].sort(),
    expandedPlanIds: [...new Set(context.expandedPlanIds ?? [])].sort(),
    expandedFields: (context.expandedFields ?? []).slice(0, 120),
    pagination: context.pagination,
    evidence: {
      source: 'gea-user-session',
      completeness: 'paged-queue',
      queryState: 'success',
      dataVersion: context.evidence.dataVersion,
    },
  };
}
const locale = i18next.createInstance();
const language = (
  new URLSearchParams(window.location.search).get('locale') ?? navigator.language
).startsWith('zh')
  ? 'zh-CN'
  : 'en-US';
void locale.init({
  lng: language,
  fallbackLng: 'en-US',
  initImmediate: false,
  resources: {
    'zh-CN': { translation: { common: commonZh } },
    'en-US': { translation: { common: commonEn } },
  },
  interpolation: { escapeValue: false },
});

const requestPage = createPageRequest();
async function pageRpc<T>(operation: string, payload: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  return requestPage(operation, payload, signal ? AbortSignal.any([signal, timeout]) : timeout);
}
const writeUnavailable = '对话尚未连接，请重新连接后再操作。';
let requestOwner: string | undefined;
async function readProgressiveResult<T>(
  response: Response,
  onPlanPage: (page: T) => void,
): Promise<unknown> {
  if (!response.body) throw Error('GEA_LIST_RESPONSE_INCOMPLETE');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: unknown;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const lines = (buffer + decoder.decode(next.value, { stream: true })).split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const frame = JSON.parse(line);
        if ('page' in frame) onPlanPage(frame.page);
        else result = frame;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (buffer || decoder.decode() || result === undefined)
    throw Error('GEA_LIST_RESPONSE_INCOMPLETE');
  return result;
}
async function rpc<T>(
  endpoint: string,
  payload: object = {},
  signal?: AbortSignal,
  {
    detailLoadId,
    onPlanPage,
    startupScope,
    reusePeriodIndex,
    priority,
  }: {
    detailLoadId?: string;
    onPlanPage?: (page: T) => void;
    startupScope?: string;
    reusePeriodIndex?: boolean;
    priority?: RequestPriority;
  } = {},
): Promise<T> {
  const owned =
    /^(workbench\/query|workflow\/config|sales-plan\/|approval\/roles|model\/advice)/.test(
      endpoint,
    );
  signal?.throwIfAborted();
  const owner = owned && !startupScope ? requestOwner : undefined;
  if (owned && !owner && !startupScope) throw Error(writeUnavailable);
  const response = await fetch('/api/gea-proof/' + endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(onPlanPage ? { Accept: 'application/x-ndjson' } : {}),
      ...(owner ? { 'X-Workbench-Page-Owner': owner } : {}),
      ...(startupScope ? { 'X-GEA-Sales-Plan-Scope': startupScope } : {}),
      ...(reusePeriodIndex ? { 'X-GEA-Sales-Plan-Period-Index': 'reuse' } : {}),
      ...(detailLoadId ? { 'X-Sales-Plan-Detail-Load': detailLoadId } : {}),
    },
    body: JSON.stringify(payload),
    signal,
    priority,
  });
  const result: {
    ok?: boolean;
    value: T;
    error?: { code?: string; message?: string; details?: unknown };
  } =
    onPlanPage && response.headers.get('Content-Type') === 'application/x-ndjson'
      ? ((await readProgressiveResult(response, onPlanPage)) as typeof result)
      : await response.json();
  if (!response.ok || result.ok !== true) {
    const code = result.error?.code ?? 'GEA_REQUEST_FAILED';
    const upstreamStatus = /^GEA_HTTP_([45]\d{2})$/.exec(code)?.[1];
    const status =
      code === 'LOGIN_REQUIRED'
        ? 401
        : upstreamStatus
          ? Number(upstreamStatus)
          : response.ok
            ? 502
            : response.status;
    throw new BackendHttpError({
      method: 'POST',
      path: endpoint,
      status,
      body: {
        code: endpoint === 'workflow/config' ? 'GEA_WORKFLOW_LOAD_FAILED' : code,
        error: result.error?.message ?? code,
        details: result.error?.details,
      },
    });
  }
  return result.value;
}
function query<T>(
  kind: string,
  input: { signal?: AbortSignal; priority?: 'low' } = {},
  options?: { onPlanPage?: (page: T) => void; startupScope?: string; reusePeriodIndex?: boolean },
): Promise<T> {
  const { signal, priority, ...fields } = input;
  return rpc<T>('workbench/query', { kind, query: fields }, signal, { ...options, priority });
}
const loadWorkflowAndPeriods = createWorkflowPeriodLoader((signal, startupScope) =>
  rpc('workflow/config', {}, signal, { startupScope }),
);
function salesPlanClient(
  startupScope?: string,
  detailScope?: string,
  dealerScope?: string,
): WorkbenchHost['salesPlan'] {
  const detailOptions = { startupScope: detailScope };
  return {
    authorizedDealers: dealerScope
      ? (month, signal) =>
          rpc('workbench/query', { kind: 'authorizedDealers', query: { month } }, signal, {
            startupScope: dealerScope,
          })
      : undefined,
    periods: {
      invoke: ({ periodsOnly, forceRefresh, signal, ...input } = {}) =>
        periodsOnly
          ? query('periods', { ...input, signal }, { startupScope })
          : loadWorkflowAndPeriods(
              (signal) =>
                query(
                  'periods',
                  { ...input, signal },
                  { startupScope, reusePeriodIndex: Boolean(startupScope && !forceRefresh) },
                ),
              signal,
              startupScope,
            ),
    },
    list: {
      invoke: ({ forReport, ...input } = {}, onPlanPage) =>
        forReport
          ? query('reportList', input, detailOptions)
          : query('list', input, { onPlanPage, startupScope }),
    },
    draft: {
      invoke: ({ signal, detailLoadId, priority, ...input }) =>
        rpc('sales-plan/draft', input, signal, {
          detailLoadId,
          priority,
          startupScope: input.draft === undefined ? detailScope : undefined,
        }),
    },
    detail: { invoke: (input) => query('detail', input, detailOptions) },
    versions: { invoke: (input) => query('versions', input, detailOptions) },
    logs: { invoke: (input) => query('logs', input, detailOptions) },
    versionSkus: { invoke: (input) => query('versionSkus', input, detailOptions) },
    skuReview: {
      invoke: ({ signal, detailLoadId, ...query }) =>
        rpc('workbench/query', { kind: 'skuReview', query }, signal, {
          ...detailOptions,
          detailLoadId,
          priority: 'high',
        }),
    },
    skuQuotes: {
      invoke: ({ signal, ...query }) =>
        rpc('workbench/query', { kind: 'skuQuotes', query }, signal, detailOptions),
    },
    reportBatch: { invoke: (input) => query('reportBatch', input, detailOptions) },
    compare: { invoke: (input) => query('compare', input, detailOptions) },
    action: { invoke: (input) => rpc('sales-plan/action', input) },
    submit: { invoke: (input) => rpc('sales-plan/submit', input) },
    approvalRoles: { invoke: (input) => rpc('approval/roles', {}, input?.signal, detailOptions) },
  };
}
export const workbenchHost: WorkbenchHost = {
  salesPlan: salesPlanClient(),
  modelInference: {
    invoke: ({ signal, ...input }) => rpc('model/advice', input, signal),
  },
};
function createResubmitClient(salesPlan: WorkbenchHost['salesPlan']) {
  return {
    ...salesPlan,
    currentUser: {
      invoke: async () => {
        const state = await rpc<Status>('status');
        if (!state.user) throw new Error('LOGIN_REQUIRED');
        return { id: state.user.id, username: state.user.username };
      },
    },
  };
}

const nativeLogin = {
  manageLoginAccounts: (
    input: import('../company/account.ts').LoginAccountAction,
    signal: AbortSignal,
  ) => rpc<import('../company/account.ts').LoginAccounts>('login/password/accounts', input, signal),
  preparePasswordLogin: (signal: AbortSignal, environment: Status['environment']) =>
    rpc<import('../company/account.ts').PasswordLoginChallenge>(
      'login/password/prepare',
      { environment },
      signal,
    ),
  loginWithPassword: async (
    input: import('../company/account.ts').PasswordLoginInput,
    signal: AbortSignal,
  ) => {
    await rpc('login/password', input, signal);
  },
  startLogin: (signal: AbortSignal, environment: Status['environment']) =>
    rpc<{ image: string; loginId: string; expiresIn: number }>(
      'login/start',
      { environment },
      signal,
    ),
  pollLogin: async (loginId: string, signal: AbortSignal) => {
    const result = await rpc<{ status: string }>('login/poll', { loginId }, signal);
    if (result.status === 'expired')
      throw Object.assign(Error('二维码已过期，请重新登录。'), { code: 'GEA_QR_EXPIRED' });
    return result.status === 'authenticated';
  },
};

function requestErrorMessage(error: unknown, t: Translate): string {
  if (error instanceof BackendHttpError) {
    if (error.code === 'GEA_REQUEST_TIMEOUT') return t('requestTimeout');
    if (error.code === 'GEA_NETWORK_ERROR') return t('networkError');
    if (error.code === 'SNAPSHOT_TOO_LARGE') return t('analysisTooLarge');
    if (error.status === 401) return t('loginExpired');
    if (error.status === 403) return t('forbidden');
    if (error.code.startsWith('STALE_')) return t('stale');
  }
  return t('retry');
}

export function WorkbenchPage({ t }: { t: Translate }) {
  const [businessStatus, setBusinessStatus] = useState<{
    scope: string | null;
    value: Omit<Status, 'authenticated' | 'loginState' | 'user' | 'environment' | 'pageScope'>;
  }>();
  const setStatus = (value: Status) => {
    const {
      authenticated: _authenticated,
      loginState: _loginState,
      user: _user,
      environment: _environment,
      pageScope,
      ...business
    } = value;
    setBusinessStatus({ scope: pageScope, value: business });
  };
  const [identity, setIdentity] = useState<{
    state: 'unknown' | 'confirmed' | 'error';
    scope: string | null;
    status: Status | null;
  }>();
  const status: Status | undefined =
    identity?.state === 'confirmed' && identity.status && businessStatus?.scope === identity.scope
      ? {
          ...businessStatus.value,
          pageScope: identity.scope,
          environment: identity.status.environment,
          authenticated: identity.status.authenticated,
          loginState: identity.status.loginState,
          user: identity.status.user,
        }
      : undefined;
  const startupScope =
    status?.authenticated && status.salesPlanStartupReads
      ? (status.pageScope ?? undefined)
      : undefined;
  const detailScope = status?.salesPlanDetailReads ? startupScope : undefined;
  const dealerScope = status?.salesPlanDealerReads ? startupScope : undefined;
  const salesPlanHost = useMemo(
    () => ({
      ...workbenchHost,
      salesPlan: salesPlanClient(startupScope, detailScope, dealerScope),
    }),
    [startupScope, detailScope, dealerScope],
  );
  const resubmitClient = useMemo(
    () => createResubmitClient(salesPlanHost.salesPlan),
    [salesPlanHost],
  );
  const directApiLog = new URLSearchParams(window.location.search).get('view') === 'api-log';
  const [apiLogOpen, setApiLogOpen] = useState(directApiLog);
  const [submissionOutcomes, setSubmissionOutcomes] =
    useState<readonly SalesPlanSubmissionOutcome[]>();
  const [submissionRefreshRequest, setSubmissionRefreshRequest] = useState<readonly string[]>();
  const [resubmit, setResubmit] = useState<{
    items: readonly SalesPlanSubmissionItem[];
    visible: boolean;
    pending: boolean;
    pendingMessage?: string;
  }>();
  const updateResubmitPending = useCallback((pending: boolean, pendingMessage: string) => {
    setResubmit((current) =>
      current && (current.pending !== pending || current.pendingMessage !== pendingMessage)
        ? { ...current, pending, pendingMessage }
        : current,
    );
  }, []);
  useEffect(() => {
    setResubmit(undefined);
    setSubmissionOutcomes(undefined);
    setSubmissionRefreshRequest(undefined);
    if (!directApiLog) setApiLogOpen(false);
  }, [
    directApiLog,
    status?.environment,
    status?.user?.id,
    status?.user?.tenantId,
    status?.pageScope,
  ]);
  const [statusError, setError] = useState('');
  const writeLifetime = useRef<AbortController | undefined>(undefined);
  const [pageConnection, setPageConnection] = useState<{
    sessionId: string;
    owner: string;
    writeSignal: AbortSignal;
  } | null>(null);
  const disconnect = useCallback(
    (failure: unknown, stage: 'context' | 'catalog') => {
      if (!pageConnection || requestOwner !== pageConnection.owner) return;
      writeLifetime.current?.abort();
      requestOwner = undefined;
      setPageConnection(null);
      window.parent.postMessage(
        {
          type: 'workbench:disconnected',
          stage,
          ...connectionFailure(failure),
          owner: pageConnection.owner,
          sessionId: pageConnection.sessionId,
          temporary: temporaryConnectionFailure(failure),
        },
        window.location.origin,
      );
    },
    [pageConnection],
  );
  const sessionId = pageConnection?.sessionId ?? null;
  const owner = pageConnection?.owner;
  const confirmedContextOwner = useRef<string | undefined>(undefined);
  const writeUnavailableReason = sessionId ? undefined : writeUnavailable;
  useEffect(() => {
    if (!businessStatus) return;
    window.parent.postMessage(
      {
        type: 'gea:identity',
      },
      window.location.origin,
    );
  }, [businessStatus]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin === window.location.origin &&
        event.source === window.parent &&
        event.data?.type === 'gea:identity-snapshot'
      ) {
        const next = event.data.snapshot;
        if (next?.state === 'confirmed' || next?.state === 'unknown' || next?.state === 'error')
          setIdentity(next);
        return;
      }
      if (
        event.origin !== window.location.origin ||
        event.source !== window.parent ||
        event.data?.type !== 'workbench:session'
      )
        return;
      const value = event.data.sessionId;
      if (value === null) {
        writeLifetime.current?.abort();
        requestOwner = undefined;
        setPageConnection(null);
      } else if (
        typeof value === 'string' &&
        /^session-[0-9a-f-]{36}$/.test(value) &&
        typeof event.data.owner === 'string'
      ) {
        if (requestOwner === event.data.owner) return;
        writeLifetime.current?.abort();
        writeLifetime.current = new AbortController();
        requestOwner = event.data.owner;
        setPageConnection({
          sessionId: value,
          owner: event.data.owner,
          writeSignal: writeLifetime.current.signal,
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      writeLifetime.current?.abort();
      requestOwner = undefined;
    };
  }, []);
  const contextSequence = useRef(0);
  const questionSequence = useRef(0);
  const contextRef = useRef('');
  const [pageSnapshot, setPageSnapshot] = useState<{
    sequence: number;
    context: VisibleWorkbenchContext | undefined;
  }>();
  const conversationContext = pageSnapshot?.context;
  const [workbenchToolCall, setWorkbenchToolCall] = useState<{
    owner: string;
    toolCallId: string;
    command: Record<string, unknown>;
  }>();

  const catalogElements = useRef<PageElement[]>([]);
  const quotedContext = useRef(conversationContext);
  quotedContext.current = conversationContext;
  useEffect(() => {
    if (!status?.authenticated || apiLogOpen) return;
    return mountPicker({
      describe: (_element, reference) => ({
        ...reference,
        scope: quotedContext.current
          ? `月份 ${quotedContext.current.scope.month} · 计划类型 ${quotedContext.current.scope.planType} · 审批阶段 ${quotedContext.current.scope.approvalStage} · 维度 ${quotedContext.current.scope.dimension ?? '当前页'}`
          : '',
      }),
    });
  }, [status?.authenticated, apiLogOpen]);

  const pendingToolResult = useRef<
    | {
        toolCallId: string;
        resolve: (result: PageBridgeApplyResult) => void;
      }
    | undefined
  >(undefined);
  const onContextChange = useCallback((context: RegionalApprovalWorkbenchContext) => {
    const nextSequence = contextSequence.current + 1;
    const nextContext = visibleWorkbenchContext(context, nextSequence);
    const nextKey = nextContext ? JSON.stringify({ ...nextContext, sequence: 0 }) : '';
    if (nextKey !== contextRef.current) {
      contextRef.current = nextKey;
      contextSequence.current = nextSequence;
      setPageSnapshot({ sequence: nextSequence, context: nextContext });
    }
  }, []);
  useEffect(() => {
    if (!sessionId) return;
    window.parent.postMessage(
      {
        protocol: 'workbench-quick-questions-v1',
        owner,
        sessionId,
        sequence: ++questionSequence.current,
        snapshot:
          status?.authenticated && !apiLogOpen
            ? (conversationContext?.quickQuestions ?? null)
            : null,
      },
      window.location.origin,
    );
  }, [conversationContext, sessionId, owner, status?.authenticated, apiLogOpen]);
  useEffect(() => {
    if (!sessionId) return;
    if (!pageSnapshot) return;
    const { quickQuestions: _quickQuestions, ...snapshot } = pageSnapshot.context ?? {};
    const available = pageSnapshot.context && JSON.stringify(snapshot).length <= 100000;
    const parameters = available
      ? snapshot
      : { format: 'gea-workbench-unavailable-v1', sequence: pageSnapshot.sequence };
    let controller = new AbortController();
    const sync = () => {
      controller.abort();
      controller = new AbortController();
      const request = controller;
      void pageRpc('context', { owner, parameters }, request.signal)
        .then(() => {
          if (
            request.signal.aborted ||
            !owner ||
            requestOwner !== owner ||
            confirmedContextOwner.current === owner
          )
            return;
          confirmedContextOwner.current = owner;
          window.parent.postMessage(
            { type: 'workbench:connected', stage: 'context', owner, sessionId },
            window.location.origin,
          );
        })
        .catch((error) => {
          if (request.signal.aborted) return;
          if (
            error instanceof Error &&
            [
              'INVALID_WORKBENCH_CONTEXT',
              'INVALID_PAYLOAD',
              'INVALID_QUERY',
              'INVALID_SELECTION',
            ].includes(error.message)
          ) {
            clearInterval(heartbeat);
            return;
          }
          disconnect(error, 'context');
        });
    };
    sync();

    const heartbeat = available ? setInterval(sync, 15_000) : undefined;
    return () => {
      clearInterval(heartbeat);
      controller.abort();
    };
  }, [pageSnapshot, sessionId, owner, disconnect]);
  useEffect(() => {
    if (!sessionId || !owner) return;

    let confirmed = false;
    return startPageBridgeClient({
      endpoint: 'catalog',
      onError: (error) => disconnect(error, 'catalog'),
      closeOnDispose: false,
      request: async <T,>(endpoint: string, payload: object) => {
        const result = await pageRpc<T>(endpoint, { owner, parameters: payload });
        if (!confirmed && requestOwner === owner) {
          confirmed = true;
          window.parent.postMessage(
            { type: 'workbench:connected', stage: 'catalog', owner, sessionId },
            window.location.origin,
          );
        }
        return result;
      },
      sessionId,
      capture: () => capturePage(document.body),
      apply: (args, meta, signal) =>
        new Promise<PageBridgeApplyResult>((resolve) => {
          const cancel = () => {
            if (pendingToolResult.current?.toolCallId !== meta.toolCallId) return;
            pendingToolResult.current = undefined;
            setWorkbenchToolCall(undefined);
          };
          signal.addEventListener('abort', cancel, { once: true });
          pendingToolResult.current = {
            toolCallId: meta.toolCallId,
            resolve: (result) => {
              signal.removeEventListener('abort', cancel);
              resolve(result);
            },
          };
          setWorkbenchToolCall({
            owner,
            toolCallId: meta.toolCallId,
            command: (args ?? {}) as Record<string, unknown>,
          });
        }),

      catalog: () => workbenchCatalog(catalogElements.current),
    });
  }, [sessionId, owner, disconnect]);

  useEffect(() => {
    if (!sessionId) return;
    return () => {
      void pageRpc('close', { owner }).catch(() => {});
    };
  }, [sessionId, owner]);
  useEffect(() => {
    if (identity?.state !== 'confirmed') return;
    const controller = new AbortController();
    void rpc<Status>('status', {}, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setStatus(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(requestErrorMessage(error, t));
      });
    return () => {
      controller.abort();
    };
  }, [identity?.state, identity?.scope]);

  if (!status)
    return (
      <main className="gea-workbench-boot" aria-busy="true" aria-label={t('loading')}>
        {statusError && <p role="alert">{statusError}</p>}
        <span className="gea-wait-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </main>
    );
  if (!status.authenticated)
    return <LoginSurface identity={identity!} account={nativeLogin} t={t} />;
  return (
    <div className="gea-workbench-document">
      {apiLogOpen ? (
        <ApiLogCenter
          key={status.pageScope ?? 'unconfirmed'}
          environment={status.environment}
          request={rpc}
          onClose={() => setApiLogOpen(false)}
        />
      ) : (
        <section className="gea-center-surface" aria-label="插件内容">
          <WorkbenchSessionProvider
            value={{
              conversationId: sessionId,
              writeUnavailableReason,
              writeSignal: pageConnection?.writeSignal,
            }}
          >
            <div className="gea-original-workbench">
              {resubmit?.pending && !resubmit.visible && (
                <Alert
                  type="warning"
                  style={{ flexShrink: 0 }}
                  content={resubmit.pendingMessage}
                  action={
                    <Button
                      onClick={() =>
                        setResubmit((current) =>
                          current ? { ...current, visible: true } : current,
                        )
                      }
                    >
                      {locale.t('common.assistantSurface.regionalApproval.liveSubmit.resume')}
                    </Button>
                  }
                />
              )}
              <WorkbenchHostProvider value={salesPlanHost}>
                <RegionalApprovalWorkbench
                  submissionOutcomes={submissionOutcomes}
                  submissionPending={Boolean(resubmit?.pending)}
                  submissionRefreshRequest={submissionRefreshRequest}
                  stateScope={`gea-dsh:${status.environment}:${status.user?.tenantId}:${status.user?.id}`}
                  t={locale.t.bind(locale)}
                  onContextChange={onContextChange}
                  currentUserId={status.user?.id}
                  approvalStages={salesPlanStagesForRoles(status.roles)}
                  liveActionsEnabled={true}
                  onSubmitBatch={(items) =>
                    setResubmit((current) =>
                      current?.pending
                        ? { ...current, visible: true }
                        : { items, visible: true, pending: false },
                    )
                  }
                  automaticAnalysisEnabled={true}
                  onCatalogChange={(elements) => {
                    catalogElements.current = elements;
                  }}
                  toolCall={workbenchToolCall?.owner === owner ? workbenchToolCall : undefined}
                  onToolResult={(toolCallId, applied, error) => {
                    const pending = pendingToolResult.current;
                    if (!pending || pending.toolCallId !== toolCallId) return;
                    pendingToolResult.current = undefined;
                    setWorkbenchToolCall(undefined);
                    pending.resolve({ applied, error });
                  }}
                />
              </WorkbenchHostProvider>
            </div>
          </WorkbenchSessionProvider>
        </section>
      )}
      {resubmit && (
        <RegionalApprovalResubmitDialog
          key={resubmit.items.map((item) => item.versionId).join(':')}
          {...resubmit}
          visible={resubmit.visible && !apiLogOpen}
          onPendingChange={updateResubmitPending}
          client={resubmitClient}
          writeSignal={pageConnection?.writeSignal}
          writeUnavailableReason={writeUnavailableReason}
          connected={status?.resubmitConnected === true}
          unavailableReason={status?.resubmitUnavailableReason}
          t={locale.t.bind(locale)}
          onClose={(pending) =>
            setResubmit((current) =>
              pending && current ? { ...current, pending, visible: false } : undefined,
            )
          }
          onCompleted={setSubmissionOutcomes}
          onRefresh={(planIds) => {
            setResubmit(undefined);
            setSubmissionRefreshRequest(planIds);
          }}
        />
      )}
    </div>
  );
}
