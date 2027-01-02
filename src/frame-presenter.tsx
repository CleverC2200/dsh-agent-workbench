import {
  connectionErrorCode,
  connectionMessage,
  connectionReason,
  type ConnectionReporter,
} from './page-connection-log.ts';
import type { ConnectionStage } from './workbench/api-log-contract.ts';
import { temporaryConnectionFailure } from './business-page-connection.ts';
import { ApsTaskDraft, parseApsDraft } from './client/task-inbox.tsx';
import { insertPageFeedbackDraft } from './page-feedback-draft.ts';
import { createPageRequest } from './page-request.ts';
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Context } from '@deepseek-ai/cordis';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {
  FactoryComponentPropsOf,
  FactoryLocalComponentPropsOf,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type { WorkbenchController } from './workbench.ts';
import type { NativeResourceSelection } from './resource-selection.ts';
import {
  createPageSessionRestorer,
  usePageSessionCoordination,
  type PageSessionRestore,
} from './page-session-coordination.ts';
import type {
  PageExecutionConnection,
  WorkbenchFramePage,
  WorkbenchPageExecution,
} from './frame.ts';
import { connectHtmlFrame } from './html-bridge.ts';
import { installPageInteraction } from './page-interaction/client.ts';
import { CompanyWelcome } from './company/ui.tsx';
import { QuickQuestions, QuickQuestionsContext } from './company/quick-questions-view.tsx';
import {
  quickQuestionMessageSchema,
  quickQuestionSnapshotSchema,
  type QuickQuestionSnapshot,
} from './company/quick-questions.ts';
import { ConversationToolbar } from './company/formal-components.tsx';
import layoutCss from './frame-presenter.css';
import { connectHtmlViewState } from './html-view-channel.ts';
import { isBusinessViewPage } from './html-view-state.ts';

function InterpreterSelect({
  value,
  options,
  disabled,
  label,
  onChange,
}: {
  value: string;
  options: { id: string; label: string }[];
  disabled: boolean;
  label: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (open)
      root.current
        ?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')
        ?.focus();
  }, [open]);
  return (
    <div
      ref={root}
      className="gea-interpreter-select"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false);
          root.current?.querySelector('button')?.focus();
        }
      }}
    >
      <button
        type="button"
        className="gea-conversation-toolbar-tool"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span>{options.find((option) => option.id === value)?.label ?? label}</span>
        <svg className="gea-interpreter-chevron" aria-hidden="true" viewBox="0 0 16 16" fill="none">
          <path
            d="m4 6 4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <div
        hidden={!open}
        className="gea-interpreter-options"
        role="listbox"
        aria-label={label}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'),
          );
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : Math.max(
                    0,
                    Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)),
                  );
          buttons[next]?.focus();
        }}
      >
        {options.map((option) => (
          <button
            type="button"
            role="option"
            data-value={option.id}
            key={option.id}
            aria-selected={option.id === value}
            onClick={() => {
              setOpen(false);
              onChange(option.id);
              root.current?.querySelector('button')?.focus();
            }}
          >
            {option.label}
            <span aria-hidden="true">{option.id === value ? '✓' : ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotFactoryMap {
    'agent-workbench.document': {
      scope: 'session-maybe';
      props: { page: WorkbenchFramePage; active: boolean; navigationError?: string };
      children: { 'agent-workbench.conversation': { kind: 'single'; scope: 'session-maybe' } };
    };
  }
  interface SlotMap {
    'agent-workbench.conversation': {
      kind: 'single';
      scope: 'session-maybe';
      owner: { page: string };
    };
  }
}
const MIN_SPLIT_CONVERSATION_WIDTH = 300;
const noSubscribe = () => () => {};
const emptyGuide: readonly import('@deepseek-ai/dsh-client-ui-sidebar-right/client').SidebarRightGuideBox[] =
  [];
const inventoryAgentPages = new Set([
  'gea-proof',
  'inventory-qll',
  'inventory-fc',
  'inventory-aqkc',
  'inventory-dealer',
  'inventory-apsplan',
  'plan-category-production',
]);

export type FrameCopyKey =
  | 'viewUnavailable'
  | 'reconnectConversation'
  | 'conversationDisconnected'
  | 'restorePageAgent'
  | 'pageAgentMismatch'
  | 'pageReconnect'
  | 'pageReconnecting'
  | 'pageReconnected'
  | 'pageConnect'
  | 'pageNewChat'
  | 'pageAssistantTitle'
  | 'pageHistory'
  | 'pageWorking'
  | 'pageChanged'
  | 'pageHint'
  | 'pageWait'
  | 'pageLogin'
  | 'pageSessionUnavailable'
  | 'pageStaticHint'
  | 'pageCreating'
  | 'pageInterpreter'
  | 'pageIdentityFailed';
export function mountFramePresentation(
  ctx: Context,
  resources: () => NativeResourceSelection | undefined,
  t: (key: FrameCopyKey) => string,
  workbench: WorkbenchController,
  report?: ConnectionReporter,
): PageSessionRestore {
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.plugin = '@cleverc2200/dsh-agent-workbench';
    style.dataset.workbenchDocument = 'layout';
    style.textContent = layoutCss;
    document.head.append(style);
    return () => style.remove();
  });

  const splitWidth = createSnapshotStore<number>(MIN_SPLIT_CONVERSATION_WIDTH);
  let execution: WorkbenchPageExecution | undefined;
  const backendListeners = new Set<() => void>();
  ctx.inject(
    ['businessAccount', 'remote', 'remote.session', 'sessions', 'conversation'],
    (scope) => {
      const owned = createExecution(scope, scope.businessAccount);
      execution = owned;
      for (const changed of backendListeners) changed();
      scope.effect(() => () => {
        if (execution === owned) {
          execution = undefined;
          for (const changed of backendListeners) changed();
        }
      });
    },
  );
  const interaction = installPageInteraction(ctx);
  const pageViews = new Map<MainPanelId, 'center' | 'split' | 'chat'>();
  let tools: Pick<Context, 'sidebarRight' | 'sidebarRightTabs'> | undefined;
  const toolListeners = new Set<() => void>();
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    tools = scope;
    for (const notify of toolListeners) notify();
    scope.effect(() => () => {
      if (tools === scope) {
        tools = undefined;
        for (const notify of toolListeners) notify();
      }
    });
  });
  function Document({
    page,
    active,
    navigationError,
    sessionId,
    useSessions,
    useSession,
    useProjection,
    inputActions,
    renderSlot,
  }: FactoryComponentPropsOf<'agent-workbench.document'> &
    PropsRenderSlots<'agent-workbench.conversation'>) {
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot(),
    );
    const currentExecution = useSyncExternalStore(
      (listener) => {
        backendListeners.add(listener);
        return () => {
          backendListeners.delete(listener);
        };
      },
      () => execution,
    );
    const frame = useRef<HTMLIFrameElement>(null);
    const [quickQuestions, setQuickQuestions] = useState<{
      scope: string | null;
      sessionId: string;
      snapshot: QuickQuestionSnapshot | null;
    } | null>(null);
    const documentElement = useRef<HTMLElement>(null);
    const [taskDraft, setTaskDraft] = useState<ReturnType<typeof parseApsDraft>>();
    const [pageModalOpen, setPageModalOpen] = useState(false);
    useEffect(() => {
      const receiveModalState = (event: MessageEvent) => {
        if (
          page.id !== 'inventory-apsplan' ||
          event.source !== frame.current?.contentWindow ||
          event.data?.protocol !== 'gea-page-modal-v1' ||
          typeof event.data.open !== 'boolean'
        )
          return;
        setPageModalOpen(event.data.open);
      };
      window.addEventListener('message', receiveModalState);
      return () => window.removeEventListener('message', receiveModalState);
    }, [page.id]);
    const preferredWidth = useSyncExternalStore(splitWidth.subscribe, splitWidth.getSnapshot);
    const [space, setSpace] = useState({ viewport: window.innerWidth, document: 0 });
    const maximumWidth = Math.max(
      MIN_SPLIT_CONVERSATION_WIDTH,
      Math.min(space.viewport * 0.7, space.document ? space.document - 400 : Infinity),
    );
    const clampConversationWidth = (width: number) =>
      Math.min(maximumWidth, Math.max(MIN_SPLIT_CONVERSATION_WIDTH, Math.round(width)));
    const conversationWidth = clampConversationWidth(preferredWidth);
    const drag = useRef<{ pointer: number; x: number; width: number } | undefined>(undefined);
    const syncToolPresentation = useRef<(() => void) | undefined>(undefined);
    useLayoutEffect(() => {
      if (!active) drag.current = undefined;
    }, [active]);
    useLayoutEffect(() => {
      const target = documentElement.current!;
      const measure = () => {
        const width = target.getBoundingClientRect().width;
        setSpace({ viewport: window.innerWidth, document: width });
        syncToolPresentation.current?.();
      };
      measure();
      window.addEventListener('resize', measure);
      const observer =
        typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
      observer?.observe(target);
      return () => {
        window.removeEventListener('resize', measure);
        observer?.disconnect();
      };
    }, []);
    const resizeConversation = (x: number) => {
      const current = drag.current;
      if (!current) return;
      splitWidth.set(clampConversationWidth(current.width + current.x - x));
    };
    const [loaded, setLoaded] = useState(0);
    const [reopen, resumeConnection] = useState(0);
    const [connectionAttempt, setConnectionAttempt] = useState(0);
    const [connectionState, setConnectionState] = useState<
      'idle' | 'connecting' | 'connected' | 'failed'
    >('idle');
    const [reconnectNotice, setReconnectNotice] = useState(false);
    useEffect(() => {
      if (!connectionAttempt || connectionState !== 'connected') {
        setReconnectNotice(false);
        return;
      }
      setReconnectNotice(true);
      const timer = window.setTimeout(() => setReconnectNotice(false), 3000);
      return () => window.clearTimeout(timer);
    }, [connectionAttempt, connectionState]);
    const [view, setView] = useState<'center' | 'split' | 'chat'>(
      () => pageViews.get(page.id) ?? 'split',
    );
    const titleless = inventoryAgentPages.has(page.id);
    const [pageToolbarAvailable, setPageToolbarAvailable] = useState<string>();
    const customToolbar = page.kind === 'local' && page.chromeToolbar;
    const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
    const sharedToolbar =
      [
        'gea-proof',
        'inventory-fc',
        'inventory-qll',
        'inventory-aqkc',
        'inventory-dealer',
        'inventory-apsplan',
        'plan-category-production',
      ].includes(page.id) &&
      view === 'center' &&
      space.document >=
        ([
          'inventory-aqkc',
          'inventory-qll',
          'inventory-fc',
          'inventory-apsplan',
          'plan-category-production',
        ].includes(page.id)
          ? 800
          : page.id === 'inventory-dealer'
            ? 920
            : 960) &&
      (!['inventory-apsplan', 'plan-category-production'].includes(page.id) ||
        pageToolbarAvailable === page.id) &&
      (page.id !== 'plan-category-production' || connectionState !== 'failed');
    const session = useSession((value) => value);
    const currentPreset = useProjection('agentPreset');
    const currentCwd = useSessions((value) => (sessionId ? value.byId[sessionId]?.cwd : undefined));
    const {
      identity,
      identityReady,
      selection,
      busy,
      error: connectionError,
      setError,
      interpreters,
      selectInterpreter,
      newConversation,
      connectionRetry,
      pageLink,
      reconnectConversation,
      associateCurrent,
    } = usePageSessionCoordination({
      ctx,
      workbench,
      page,
      active,
      sessionId,
      sessionOpen: session?.openState === 'open',
      currentPreset,
      currentCwd,
      currentExecution,
      resources,
      report,
      t,
    });
    const associated =
      active &&
      selection?.sessionId === sessionId &&
      selection !== undefined &&
      (!page.resourceId || (selection.ownerScope === identity.scope && identityReady));
    const incompatiblePreset = Boolean(
      associated &&
      page.resourceId &&
      session?.openState === 'open' &&
      currentPreset !== undefined &&
      currentPreset !== page.resourceId &&
      (currentPreset === null ||
        (interpreters.length > 0 && !interpreters.some((row) => row.id === currentPreset))),
    );
    useEffect(() => {
      if (!incompatiblePreset || !connectionRetry) return;
      connectionRetry.link.start('bind');
      connectionRetry.link.failed(Error('PAGE_AGENT_PRESET_NOT_ALLOWED'));
    }, [incompatiblePreset, connectionRetry, sessionId, currentPreset]);
    const error =
      incompatiblePreset && !connectionError ? 'PAGE_AGENT_PRESET_NOT_ALLOWED' : connectionError;
    const errorCode = error ? connectionErrorCode(Error(error)) : 'UNKNOWN_ERROR';
    const failureReason =
      errorCode === 'UNKNOWN_ERROR'
        ? undefined
        : ctx.locale.getSnapshot().active.startsWith('zh')
          ? connectionReason(errorCode)
          : undefined;
    const presetError =
      errorCode === 'PAGE_AGENT_PRESET_NOT_ALLOWED' ||
      errorCode === 'PAGE_AGENT_SESSION_MISMATCH' ||
      errorCode === 'PAGE_SESSION_PRESET_UNAVAILABLE';
    const presetFailure = Boolean(connectionRetry && (incompatiblePreset || presetError));
    const pageError =
      page.id === 'plan-category-production' && error && !/[\u4e00-\u9fff]/.test(error)
        ? /SESSION_(?:EXPIRED|REJECTED|NOT_FOUND|MAX_LIFETIME_EXCEEDED)/.test(error)
          ? '页面连接已失效，请重新连接页面能力。'
          : /(?:PERMISSION|ACCESS_DENIED|NOT_ALLOWED)/.test(error)
            ? '当前账号暂时无法连接此页面，请核对登录与页面权限后重试。'
            : '页面连接失败，请重新连接页面能力；若仍失败，请核对登录状态。'
        : error;
    const standaloneView = page.kind === 'html' && page.independentView === true;
    const [viewAttempt, retryView] = useState(0);
    const [viewError, setViewError] = useState('');
    const [pageView, setPageView] = useState<{
      owner: string;
      scope: string;
      loaded: number;
      bridge: ReturnType<typeof connectHtmlFrame>;
      signal: AbortSignal;
    }>();
    const viewBinding = useRef<{ owner: string; session: string } | undefined>(undefined);
    const changedSession = Boolean(
      associated &&
      pageView &&
      viewBinding.current?.owner === pageView.owner &&
      viewBinding.current.session !== sessionId,
    );
    useEffect(() => {
      if (changedSession) retryView((value) => value + 1);
    }, [changedSession]);
    const currentView =
      standaloneView &&
      pageView &&
      !changedSession &&
      !pageView.signal.aborted &&
      pageView.loaded === loaded &&
      pageView.scope === identity.scope
        ? pageView
        : undefined;
    const frameKey =
      page.id === 'plan-category-production' && !standaloneView
        ? JSON.stringify([identity.scope, connectionAttempt])
        : page.resourceId && identityReady
          ? (identity.scope ?? undefined)
          : undefined;
    const mpsWorkspace = useSyncExternalStore(
      (listener) =>
        page.id === 'plan-category-production' ? ctx.workspaces.list.subscribe(listener) : () => {},
      () => {
        if (page.id !== 'plan-category-production' || !sessionId) return undefined;
        return workbench.workspaceForSession(sessionId);
      },
    );
    const viewScope =
      isBusinessViewPage(page.id) &&
      identity.subject &&
      identityReady &&
      (page.id !== 'plan-category-production' || mpsWorkspace) &&
      (standaloneView || (associated && sessionId))
        ? JSON.stringify([
            identity.subject,
            sessionId && (associated || page.id === 'plan-category-production')
              ? sessionId
              : 'page',
          ])
        : undefined;
    useEffect(() => {
      if (
        !active ||
        page.kind !== 'html' ||
        !frame.current ||
        (isBusinessViewPage(page.id) && !viewScope)
      )
        return;
      const controller = new AbortController();
      const stop = connectHtmlViewState(
        frame.current,
        page.id,
        viewScope,
        workbench,
        controller.signal,
      );
      return () => {
        controller.abort();
        stop();
      };
    }, [active, page, viewScope, workbench, connectionAttempt, mpsWorkspace]);
    const restoreView = useRef<'center' | 'split' | 'chat' | undefined>(undefined);
    const currentTools = useSyncExternalStore(
      (listener) => {
        toolListeners.add(listener);
        return () => {
          toolListeners.delete(listener);
        };
      },
      () => tools,
    );
    const guide = useSyncExternalStore(
      currentTools ? (listener) => currentTools.sidebarRightTabs.subscribe(listener) : noSubscribe,
      () => currentTools?.sidebarRightTabs.guide() ?? emptyGuide,
    );
    const [toolsExpanded, setToolsExpanded] = useState(
      () => currentTools?.sidebarRight.isExpanded() ?? false,
    );
    const changeView = (next: 'center' | 'split' | 'chat') => {
      restoreView.current = undefined;
      if (currentTools?.sidebarRight.isExpanded()) {
        currentTools.sidebarRight.toggleExpanded();
        setToolsExpanded(false);
      }
      pageViews.set(page.id, next);
      setView(next);
    };
    const openTool = (kind: string) => {
      if (!associated || !currentTools?.sidebarRightTabs.get(kind)) return;
      try {
        if (!currentTools.sidebarRight.isExpanded()) restoreView.current = view;
        currentTools.sidebarRight.openTab(kind);
        setToolsExpanded(currentTools.sidebarRight.isExpanded());
        setView('center');
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    };
    const closeTools = () => {
      if (currentTools?.sidebarRight.isExpanded()) currentTools.sidebarRight.toggleExpanded();
      setToolsExpanded(false);
      setView(restoreView.current ?? pageViews.get(page.id) ?? 'split');
      restoreView.current = undefined;
    };
    syncToolPresentation.current = () => {
      if (!associated) return;
      const expanded = currentTools?.sidebarRight.isExpanded() ?? false;
      setToolsExpanded(expanded);
      if (expanded && view !== 'center') {
        restoreView.current ??= view;
        setView('center');
      } else if (!expanded && restoreView.current) {
        setView(restoreView.current);
        restoreView.current = undefined;
      }
    };
    useLayoutEffect(() => {
      syncToolPresentation.current?.();
    }, [associated, currentTools]);
    const connectionTransition = useRef<Promise<void>>(Promise.resolve());
    const title = typeof page.label === 'function' ? page.label() : (page.label ?? page.id);
    const src = typeof page.src === 'function' ? page.src() : page.src;
    useEffect(() => {
      if (page.id !== 'inventory-customer' || !loaded) return;
      const failure = (standaloneView ? viewError : error) || navigationError || identity.error;
      frame.current?.contentWindow?.postMessage(
        {
          protocol: 'customer-inventory-status',
          failed: Boolean(failure),
          error: failure || '',
        },
        '*',
      );
    }, [page.id, loaded, error, viewError, standaloneView, navigationError, identity.error]);
    useEffect(() => {
      const send = () =>
        frame.current?.contentWindow?.postMessage(
          { protocol: 'gea-toolbar-layout', shared: sharedToolbar },
          '*',
        );
      const ready = (event: MessageEvent) => {
        if (
          event.source === frame.current?.contentWindow &&
          event.data?.protocol === 'gea-toolbar-layout-ready'
        ) {
          setPageToolbarAvailable(page.id);
          send();
        } else if (
          event.source === frame.current?.contentWindow &&
          event.data?.protocol === 'gea-toolbar-layout-gone'
        ) {
          setPageToolbarAvailable(undefined);
        }
      };
      window.addEventListener('message', ready);
      if (loaded) send();
      return () => window.removeEventListener('message', ready);
    }, [loaded, sharedToolbar, page.id]);
    const Body = page.kind === 'local' ? page.body : undefined;
    const visibleReceipt = useSyncExternalStore(
      page.visibleRequest?.subscribe ?? noSubscribe,
      page.visibleRequest?.getSnapshot ?? (() => undefined),
    );
    const sendTheme = () => {
      const theme = ctx.theme.getTheme();
      frame.current?.contentWindow?.postMessage(
        {
          protocol: 'agent-workbench-theme',
          dark: theme.active.colorScheme === 'dark',
          fontSize: theme.fontSizes.text,
        },
        '*',
      );
    };
    useEffect(() => {
      const off = ctx.on('theme/change', sendTheme);
      return () => {
        off();
      };
    }, []);
    useEffect(() => {
      const ready = (event: MessageEvent) => {
        if (
          event.source === frame.current?.contentWindow &&
          event.data?.protocol === 'agent-workbench-theme'
        )
          sendTheme();
      };
      window.addEventListener('message', ready);
      return () => window.removeEventListener('message', ready);
    }, []);
    useEffect(() => {
      if (!active || page.kind !== 'native' || !frame.current) return;
      frame.current.contentWindow?.postMessage(
        { type: 'gea:identity-snapshot', snapshot: identity },
        window.location.origin,
      );
    }, [active, identity, loaded, page]);
    useEffect(() => {
      if (active && loaded && identityReady) page.onVisible?.(visibleReceipt);
    }, [active, loaded, identityReady, page, visibleReceipt]);
    const prepareSapSession = useRef<() => void>(() => {});
    prepareSapSession.current = () => {
      if (!active || !identityReady || busy || connectionState === 'connecting') return;
      if (associated && session?.openState === 'open') reconnectConversation();
      else if (page.resourceId) void selectInterpreter(page.resourceId);
    };
    const retryTransport = useRef(connectionRetry);
    retryTransport.current = connectionRetry;
    useEffect(() => {
      const target = frame.current;
      const scope = identity.scope;
      if (
        !active ||
        !loaded ||
        !standaloneView ||
        !target ||
        !currentExecution ||
        !scope ||
        !identityReady
      )
        return;
      const controller = new AbortController();
      const signal = controller.signal;
      const request = createPageRequest();
      const transport = retryTransport.current;
      const open = createPageRequest(transport?.(fetch, 75000, 'open-view'));
      let close = () => {};
      let dispose = () => {};
      setViewError('');
      const failed = (cause: unknown) => {
        if (!signal.aborted) {
          transport?.view.failed(cause);
          setViewError(cause instanceof Error ? cause.message : String(cause));
        }
      };
      void open('open-view', { pageId: page.id, scope }, signal)
        .then(({ owner }) => {
          if (typeof owner !== 'string' || !owner) throw Error('PAGE_VIEW_UNAVAILABLE');
          close = () => {
            void request('close-view', { owner }, AbortSignal.timeout(5000)).catch(() => {});
          };
          if (signal.aborted) {
            close();
            return;
          }
          transport?.view.start('handshake');
          const bridge = connectHtmlFrame(
            target,
            {
              page,
              channelId: 'view-' + crypto.randomUUID(),
              prepareSapSession: () => prepareSapSession.current(),
              read: (method, parameters, current) =>
                request('read-view', { owner, method, parameters }, current),
            },
            currentExecution,
            () => ctx.theme.getTheme(),
            signal,
            failed,
            () => transport?.view.connected('handshake'),
            () => changeView('split'),
            undefined,
            (value) => {
              const draft = parseApsDraft(value);
              setTaskDraft((current) => current ?? draft);
            },
          );
          const off = ctx.on('theme/change', () => bridge.sendTheme());
          dispose = () => {
            off();
            bridge();
          };
          setPageView({ scope, owner, loaded, bridge, signal });
        })
        .catch(failed);
      return () => {
        controller.abort();
        dispose();
        close();
        setPageView(undefined);
      };
    }, [
      active,
      loaded,
      page,
      standaloneView,
      currentExecution,
      identity.scope,
      identityReady,
      viewAttempt,
    ]);
    useEffect(() => {
      if (
        incompatiblePreset ||
        (standaloneView && !currentView) ||
        !associated ||
        session?.openState !== 'open' ||
        !loaded ||
        !frame.current ||
        !currentExecution ||
        !inputActions ||
        !page.resourceId
      )
        return;
      const controller = new AbortController();
      let connection: PageExecutionConnection | undefined;
      let closing: Promise<void> | undefined;
      const closeConnection = () => {
        if (connection && !closing) closing = currentExecution.close(connection).catch(() => {});
        return closing;
      };
      let reference: SessionReference | undefined;
      let disposeBridge = () => {},
        disposeQuestions = () => {},
        disposeReference = () => {},
        disposeTheme = () => {};
      const target = frame.current;
      setQuickQuestions(null);
      const alive = () =>
        !controller.signal.aborted &&
        selection.ownerScope === currentExecution.identity.getSnapshot().scope;
      const publishQuickQuestions = (snapshot: QuickQuestionSnapshot | null) => {
        if (alive())
          setQuickQuestions({
            scope: selection.ownerScope,
            sessionId: selection.sessionId,
            snapshot,
          });
      };
      let interrupted = false;
      const failed = (failure: unknown, stage: ConnectionStage = 'bridge') => {
        if (interrupted || !alive()) return;
        connectionRetry?.link.start(stage);
        interrupted = true;
        void closeConnection();
        disposeReference();
        disposeReference = () => {};
        setQuickQuestions(null);
        const stop = () => {
          if (!alive()) return;
          connectionRetry?.link.failed(failure);
          setError(connectionMessage(failure));
          setConnectionState('failed');
        };
        if (
          !connectionRetry ||
          !temporaryConnectionFailure(failure) ||
          (page.kind === 'html' && !currentView)
        )
          return stop();
        setConnectionState('connecting');
        void connectionRetry.backoff(controller.signal, failure).then((allowed) => {
          if (!alive()) return;
          if (allowed) resumeConnection((value) => value + 1);
          else stop();
        }, stop);
      };
      setConnectionState('connecting');
      const setup = connectionTransition.current.then(async () => {
        controller.signal.throwIfAborted();
        connectionRetry?.link.start('retain');
        reference = ctx.sessions.retain(selection!.sessionId, {
          source: 'agentResourceSelection',
          signal: controller.signal,
        });
        await reference.ready;
        controller.signal.throwIfAborted();
        if (currentView)
          viewBinding.current = { owner: currentView.owner, session: reference.sessionId };
        connectionRetry?.link.start('open');
        connection = await currentExecution.open(
          page,
          reference.sessionId,
          page.resourceId!,
          controller.signal,
          connectionRetry?.(fetch),
          currentView?.owner,
        );
        if (!alive()) {
          await closeConnection();
          return;
        }
        if (page.kind === 'html') {
          const questions = (snapshot: unknown) => {
            if (!alive()) return;
            const parsed = quickQuestionSnapshotSchema.safeParse(snapshot);
            publishQuickQuestions(parsed.success ? parsed.data : null);
          };
          if (currentView) {
            disposeBridge = currentView.bridge.attach(
              connection,
              controller.signal,
              failed,
              questions,
              connectionRetry?.link.confirm,
            );
            setConnectionState('connected');
          } else {
            const bridge = connectHtmlFrame(
              target,
              connection,
              currentExecution,
              () => ctx.theme.getTheme(),
              controller.signal,
              failed,
              () => {
                if (alive()) setConnectionState('connected');
              },
              () => {
                if (alive()) changeView('split');
              },
              questions,
              (value) => {
                if (!alive()) throw Error('PAGE_DISCONNECTED');
                const draft = parseApsDraft(value);
                setTaskDraft((current) => current ?? draft);
              },
            );
            disposeBridge = bridge;
            const off = ctx.on('theme/change', () => bridge.sendTheme());
            disposeTheme = () => {
              off();
            };
          }
        } else {
          let sequence = -1;
          const receiveQuestions = (event: MessageEvent<unknown>) => {
            if (
              !alive() ||
              event.source !== target.contentWindow ||
              event.origin !== window.location.origin
            )
              return;
            if (
              event.data &&
              typeof event.data === 'object' &&
              'type' in event.data &&
              (event.data.type === 'workbench:disconnected' ||
                event.data.type === 'workbench:connected') &&
              'owner' in event.data &&
              'sessionId' in event.data &&
              connection &&
              event.data.owner === connection.owner &&
              event.data.sessionId === connection.sessionId
            ) {
              if (event.data.type === 'workbench:connected') {
                if (!interrupted)
                  connectionRetry?.link.confirm(
                    'stage' in event.data && event.data.stage === 'context' ? 'context' : 'catalog',
                  );
                return;
              }
              const code =
                'code' in event.data && typeof event.data.code === 'string'
                  ? connectionErrorCode(Error(event.data.code))
                  : 'PAGE_CONNECTION_LOST';
              const stage =
                'stage' in event.data &&
                (event.data.stage === 'catalog' || event.data.stage === 'context')
                  ? event.data.stage
                  : 'bridge';
              failed(
                Object.assign(Error(code), {
                  temporaryConnection: 'temporary' in event.data && event.data.temporary === true,
                  status: 'status' in event.data ? event.data.status : undefined,
                }),
                stage,
              );
              return;
            }
            const parsed = quickQuestionMessageSchema.safeParse(event.data);
            if (
              !parsed.success ||
              parsed.data.owner !== connection?.owner ||
              parsed.data.sessionId !== connection.sessionId ||
              parsed.data.sequence <= sequence
            )
              return;
            sequence = parsed.data.sequence;
            publishQuickQuestions(parsed.data.snapshot);
          };
          window.addEventListener('message', receiveQuestions);
          disposeQuestions = () => window.removeEventListener('message', receiveQuestions);
          target.contentWindow?.postMessage(
            { type: 'workbench:session', sessionId: selection!.sessionId, owner: connection.owner },
            window.location.origin,
          );
          if (connectionRetry) setConnectionState('connected');
        }
        connectionRetry?.link.start('bind');
        disposeReference = interaction.bindFrame({
          mode: 'business',
          frame: target,
          reference: reference!,
          page: title,
          inputActions,
          surface: connection.binding.surface,
          tool: connection.binding.tool,
          owner: connection.owner,
        });
        connectionRetry?.link.connected('bind');
        setError('');
      });
      connectionTransition.current = setup.catch((failure) => {
        if (alive()) {
          connectionRetry?.link.failed(failure);
          setError(connectionMessage(failure));
          setConnectionState('failed');
          void closeConnection();
        }
      });
      return () => {
        controller.abort();
        setTaskDraft(undefined);
        setQuickQuestions(null);
        disposeQuestions();
        disposeTheme();
        disposeReference();
        disposeBridge();
        if (page.kind === 'native')
          target.contentWindow?.postMessage(
            { type: 'workbench:session', sessionId: null },
            window.location.origin,
          );
        connectionTransition.current = setup
          .catch(() => {})
          .then(async () => {
            try {
              await closeConnection();
            } finally {
              reference?.release();
              reference = undefined;
            }
          })
          .catch(() => {});
      };
    }, [
      associated,
      incompatiblePreset,
      selection,
      connectionRetry,
      currentView,
      reopen,
      standaloneView,
      session?.openState,
      loaded,
      currentExecution,
      inputActions,
      page,
      title,
    ]);
    useEffect(() => {
      if (
        page.resourceId ||
        !associated ||
        session?.openState !== 'open' ||
        !inputActions ||
        !loaded ||
        !frame.current
      )
        return;
      const controller = new AbortController();
      pageLink?.start('retain');
      const reference = ctx.sessions.retain(selection!.sessionId, {
        source: 'agentResourceSelection',
        signal: controller.signal,
      });
      let unbind = () => {};
      void reference.ready
        .then(() => {
          controller.signal.throwIfAborted();
          pageLink?.start('bind');
          unbind = interaction.bindFrame({
            mode: 'quote',
            frame: frame.current!,
            reference,
            page: title,
            inputActions,
            isCurrentSession: () =>
              ctx.sessions.retainInfo(reference.sessionId).getSnapshot().retainedBy.mainView !==
              undefined,
          });
          pageLink?.connected('bind');
        })
        .catch((failure) => {
          if (!controller.signal.aborted) {
            pageLink?.failed(failure);
            setError(failure instanceof Error ? failure.message : String(failure));
          }
        });
      return () => {
        controller.abort();
        unbind();
        reference.release();
      };
    }, [
      page.resourceId,
      associated,
      session?.openState,
      selection,
      inputActions,
      loaded,
      title,
      pageLink,
    ]);
    const conversationDisconnected =
      connectionRetry &&
      error &&
      (!associated || connectionState === 'failed') &&
      (page.id !== 'plan-category-production' || standaloneView || !associated);
    const toolbar = (
      <div className="gea-page-toolbar-seat">
        <ConversationToolbar
          view={view}
          viewDisabled={pageModalOpen}
          onViewChange={changeView}
          onHistory={() => workbench.showHistory(page.id)}
          onNewConversation={() => void newConversation()}
          onAssociateCurrent={!page.resourceId ? associateCurrent : undefined}
          associateDisabled={
            !sessionId || session?.openState !== 'open' || currentPreset === undefined
          }
          error={
            presetFailure ||
            conversationDisconnected ||
            (page.id === 'plan-category-production' && connectionState === 'failed')
              ? ''
              : pageError || navigationError || ''
          }
          tools={associated ? guide : emptyGuide}
          onOpenTool={openTool}
          onCloseTools={closeTools}
          toolsExpanded={toolsExpanded}
        >
          {standaloneView && viewError && (
            <>
              <span role="alert" className="gea-conversation-toolbar-error" title={viewError}>
                {t('viewUnavailable')}
              </span>
              <button
                type="button"
                className="gea-conversation-toolbar-action gea-conversation-toolbar-reconnect"
                onClick={() => {
                  setViewError('');
                  retryView((value) => value + 1);
                  reconnectConversation();
                }}
              >
                {t('pageReconnect')}
              </button>
            </>
          )}
          {!viewError && presetFailure && (
            <>
              <span className="gea-conversation-toolbar-error" role="alert" title={errorCode}>
                {t('pageAgentMismatch')}
                {connectionError &&
                  !presetError &&
                  ' ' + (failureReason ?? t('conversationDisconnected'))}
              </span>
              <button
                type="button"
                className="gea-conversation-toolbar-action gea-conversation-toolbar-reconnect"
                aria-label={t('restorePageAgent')}
                disabled={busy || !identityReady}
                onClick={() => void newConversation()}
              >
                {t('restorePageAgent')}
              </button>
            </>
          )}
          {!viewError && !presetFailure && conversationDisconnected && (
            <>
              <span className="gea-conversation-toolbar-error" role="alert" title={errorCode}>
                {failureReason ?? t('conversationDisconnected')}
              </span>
              <button
                type="button"
                className="gea-conversation-toolbar-action gea-conversation-toolbar-reconnect"
                title={t('reconnectConversation')}
                disabled={busy}
                onClick={reconnectConversation}
              >
                {t('reconnectConversation')}
              </button>
            </>
          )}
          {!presetFailure &&
            !standaloneView &&
            page.id === 'plan-category-production' &&
            page.kind === 'html' &&
            page.resourceId && (
              <>
                {(connectionState === 'failed' ||
                  (connectionAttempt > 0 && connectionState === 'connecting')) && (
                  <button
                    type="button"
                    className="gea-conversation-toolbar-action gea-conversation-toolbar-reconnect"
                    aria-label={t('pageReconnect')}
                    title={t('pageReconnect')}
                    disabled={
                      busy || !associated || !identityReady || connectionState === 'connecting'
                    }
                    onClick={() => {
                      setError('');
                      setConnectionState('connecting');
                      setConnectionAttempt((attempt) => attempt + 1);
                    }}
                  >
                    {t(connectionState === 'connecting' ? 'pageReconnecting' : 'pageReconnect')}
                  </button>
                )}
                {reconnectNotice && (
                  <span className="gea-conversation-toolbar-status" role="status">
                    {t('pageReconnected')}
                  </span>
                )}
                {connectionState === 'failed' && error && (
                  <span className="gea-conversation-toolbar-error" role="alert">
                    {pageError}
                  </span>
                )}
              </>
            )}
          {page.id !== 'inventory-fc' && identityReady && interpreters.length > 1 && (
            <InterpreterSelect
              label={t('pageInterpreter')}
              disabled={busy}
              value={currentPreset ?? selection?.preset ?? page.resourceId ?? ''}
              options={interpreters}
              onChange={(value) => void selectInterpreter(value)}
            />
          )}
        </ConversationToolbar>
      </div>
    );
    const chrome = (
      <header
        className={
          'agent-workbench-document-chrome' +
          (titleless ? ' agent-workbench-document-chrome-tools' : '') +
          (customToolbar ? ' agent-workbench-document-chrome-custom' : '') +
          (sharedToolbar ? ' agent-workbench-document-chrome-shared' : '')
        }
        data-workbench-view={view}
        data-workbench-window-chrome
        data-window-drag
        aria-label={titleless ? '会话操作栏' : '工作台标题栏'}
      >
        {customToolbar ? (
          <div className="agent-workbench-document-custom-toolbar" ref={setToolbarHost} />
        ) : (
          !titleless && <span className="agent-workbench-document-title">{title}</span>
        )}
        {toolbar}
      </header>
    );
    return (
      <section
        ref={documentElement}
        className="agent-workbench-document"
        style={{ '--workbench-ai-width': conversationWidth + 'px' } as React.CSSProperties}
      >
        {taskDraft && page.id === 'inventory-apsplan' && (
          <ApsTaskDraft draft={taskDraft} onClose={() => setTaskDraft(undefined)} />
        )}
        {(!titleless || view === 'center') && chrome}
        {page.resourceId && identity.error !== undefined && (
          <p className="agent-workbench-page-status" role="alert" title={identity.error}>
            {t('pageIdentityFailed')}
          </p>
        )}
        <div className={'agent-workbench-document-body view-' + view}>
          <div className="agent-workbench-business" hidden={view === 'chat'}>
            {Body ? (
              <div className="agent-workbench-html">
                <Body toolbarHost={toolbarHost} />
              </div>
            ) : page.resourceId &&
              (identity.pagesReady === false || (identity.state === 'unknown' && loaded === 0)) ? (
              <div className="agent-workbench-page-status" role="status">
                {t('pageWait')}
              </div>
            ) : (
              <iframe
                key={frameKey}
                ref={frame}
                title={title}
                src={src}
                {...(page.kind === 'html'
                  ? {
                      sandbox:
                        page.id === 'inventory-orderworkbench'
                          ? 'allow-scripts allow-downloads allow-popups'
                          : 'allow-scripts allow-downloads',
                    }
                  : {})}
                className="agent-workbench-html"
                onLoad={() => {
                  setPageModalOpen(false);
                  setLoaded((value) => value + 1);
                  sendTheme();
                }}
              />
            )}
          </div>
          <div
            role="separator"
            aria-label="调整业务与AI栏宽"
            aria-orientation="vertical"
            className="agent-workbench-column-handle"
            hidden={view !== 'split'}
            onPointerDown={(event) => {
              if (event.button !== 0 || space.viewport <= 1200 || drag.current) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = {
                pointer: event.pointerId,
                x: event.clientX,
                width: conversationWidth,
              };
            }}
            onPointerMove={(event) => {
              if (drag.current?.pointer === event.pointerId) resizeConversation(event.clientX);
            }}
            onPointerUp={(event) => {
              if (drag.current?.pointer !== event.pointerId) return;
              resizeConversation(event.clientX);
              drag.current = undefined;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => {
              drag.current = undefined;
            }}
            onLostPointerCapture={() => {
              drag.current = undefined;
            }}
          />
          <aside
            className="agent-workbench-native-conversation"
            aria-label="AI对话"
            hidden={view === 'center'}
          >
            {titleless && view !== 'center' && chrome}
            {associated && session?.openState === 'open' ? (
              <QuickQuestionsContext.Provider
                value={
                  active &&
                  identityReady &&
                  connectionState !== 'failed' &&
                  quickQuestions?.scope === identity.scope &&
                  quickQuestions?.scope === selection?.ownerScope &&
                  quickQuestions?.sessionId === selection?.sessionId
                    ? (quickQuestions?.snapshot ?? null)
                    : null
                }
              >
                {renderSlot('agent-workbench.conversation', { page: page.id })}
              </QuickQuestionsContext.Provider>
            ) : (
              <p className="agent-workbench-page-status" role={error ? 'alert' : 'status'}>
                {(presetFailure && t('pageAgentMismatch')) ||
                  pageError ||
                  navigationError ||
                  (associated ? session?.openError?.message : undefined) ||
                  t(
                    associated
                      ? 'pageWorking'
                      : !page.resourceId
                        ? busy
                          ? 'pageCreating'
                          : 'pageStaticHint'
                        : !currentExecution || identity.state === 'unknown'
                          ? 'pageWait'
                          : !identity.status?.authenticated
                            ? 'pageLogin'
                            : !resources() || !page.resourceId
                              ? 'pageWait'
                              : busy
                                ? 'pageWorking'
                                : 'pageHint',
                  )}
              </p>
            )}
          </aside>
        </div>
      </section>
    );
  }
  ctx.effect(() =>
    ctx.slots.registerFactory(
      {
        name: 'agent-workbench.document',
        scope: 'session-maybe',
        children: { 'agent-workbench.conversation': { kind: 'single', scope: 'session-maybe' } },
      },
      Document,
    ),
  );
  ctx.slots.inject('agent-workbench.conversation', () =>
    ctx.slots.register(
      { name: 'agent-workbench.conversation' },
      ({
        page,
        renderFactorySlot,
      }: PropsRuntime<'agent-workbench.conversation'> & PropsRenderFactories) => {
        const language = ctx.locale.getSnapshot().active;
        const positions = useMemo(
          () => ({
            views: function BusinessViews({
              useSession,
              inputActions,
              renderSlot,
            }: FactoryLocalComponentPropsOf<'conversation.content', 'views'>) {
              const blank = useSession(
                (session) => session.blank && !session.running && !session.promptAttempted,
              );
              return (
                <>
                  {blank ? (
                    <CompanyWelcome
                      page={page}
                      language={language}
                      onFill={(text) => inputActions?.setDraft(text)}
                    >
                      <QuickQuestions onFill={(text) => inputActions?.setDraft(text)} />
                    </CompanyWelcome>
                  ) : (
                    <QuickQuestions onFill={(text) => inputActions?.setDraft(text)} />
                  )}
                  {renderSlot('conversation.session', {})}
                </>
              );
            },
          }),
          [page, language],
        );
        return (
          <div className="workbench-page-conversation">
            {renderFactorySlot(
              'conversation.content',
              {
                variant: 'embedded',
                phase: 'active',
                hero: false,
                onWorkspaceSelected: (workspaceId) => ctx.uiWorkspace.openWorkspace(workspaceId),
              },
              { slots: positions },
            )}
          </div>
        );
      },
    ),
  );
  return createPageSessionRestorer({
    ctx,
    workbench,
    identity: () => execution?.identity.getSnapshot(),
    report,
  });
}

function createExecution(
  ctx: Context,
  account: import('./company/account.ts').BusinessAccount,
): WorkbenchPageExecution {
  const request = createPageRequest();
  return {
    identity: account,
    async open(page, sessionId, resourceId, signal, fetcher, viewOwner) {
      const openRequest = fetcher ? createPageRequest(fetcher) : request;
      const result = await openRequest(
        'open',
        { pageId: page.id, sessionId, resourceId, viewOwner },
        signal,
      );
      return { page, sessionId, resourceId, owner: result.owner, binding: result.binding };
    },
    call: (connection, operation, parameters, signal) =>
      request(
        operation === 'page-bridge' ? 'catalog' : operation,
        { owner: connection.owner, parameters },
        signal,
      ),
    close: async (connection) => {
      await request('close', { owner: connection.owner }, AbortSignal.timeout(5000));
    },
    draft: (connection, text, signal) =>
      insertPageFeedbackDraft(ctx, connection.sessionId, text, signal),
    prompt: async (connection, text, signal) => {
      signal.throwIfAborted();
      const result = await ctx.remote.session.prompt(
        {
          sessionId: connection.sessionId as any,
          requestId: crypto.randomUUID() as any,
          mode: 'queue',
          content: [{ type: 'text', text }],
        },
        signal,
      );
      signal.throwIfAborted();
      if (!result.ok) throw Error(result.error.message);
    },
  };
}
