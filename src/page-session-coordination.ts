import {
  connectionMessage,
  createConnectionTrace,
  type ConnectionReporter,
} from './page-connection-log.ts';
import { createBusinessPageConnection } from './business-page-connection.ts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client';
import type { DocumentSession, WorkbenchController } from './workbench.ts';
import type { PageIdentitySnapshot, WorkbenchFramePage, WorkbenchPageExecution } from './frame.ts';
import {
  resourceWorkspace,
  selectResource,
  type NativeResourceSelection,
  type ResourceSummary,
} from './resource-selection.ts';
import { withReadyPageSession } from './page-session-core.ts';

const unknownIdentity: PageIdentitySnapshot = { state: 'unknown', scope: null, status: null };
const noSubscribe = () => () => {};
type PageSessionCopy = (key: 'pageWait' | 'pageLogin' | 'pageChanged') => string;
export type PageSessionRestore = (
  page: MainPanelId,
  sessionId: SessionId,
  signal: AbortSignal,
  expected?: Pick<DocumentSession, 'preset' | 'cwd' | 'subject'>,
) => Promise<void>;

export function usePageSessionCoordination({
  ctx,
  workbench,
  page,
  active,
  sessionId,
  sessionOpen,
  currentPreset,
  currentCwd,
  currentExecution,
  resources,
  report,
  t,
}: {
  ctx: Context;
  workbench: WorkbenchController;
  page: WorkbenchFramePage;
  active: boolean;
  sessionId?: SessionId;
  sessionOpen: boolean;
  currentPreset: string | null | undefined;
  currentCwd?: string;
  currentExecution?: WorkbenchPageExecution;
  resources: () => NativeResourceSelection | undefined;
  report?: ConnectionReporter;
  t: PageSessionCopy;
}) {
  const identity = useSyncExternalStore(
    currentExecution?.identity.subscribe ?? noSubscribe,
    currentExecution?.identity.getSnapshot ?? (() => unknownIdentity),
  );
  const identityReady =
    identity.state === 'confirmed' &&
    identity.pagesReady !== false &&
    identity.error === undefined &&
    identity.status?.authenticated === true;
  const documentState = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot);
  const selection =
    documentState.selectedDocument?.id === page.id ? documentState.selection : undefined;
  const restoredWithoutSession =
    documentState.selectedDocument?.id === page.id && documentState.restoredWithoutSession === true;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [interpreters, setInterpreters] = useState<ResourceSummary[]>([]);
  const resourceRows = useRef<ResourceSummary[]>([]);
  const resourceRowsOwner = useRef<{
    pageId: MainPanelId;
    resourceId: string;
    scope: string;
    execution: WorkbenchPageExecution;
    host: NativeResourceSelection;
  }>();
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const manual = useRef(false);
  const connection = useMemo(() => {
    const scope = identity.scope;
    if (!active || !identityReady) return;
    return createBusinessPageConnection(
      report && scope ? (record) => report(scope, record) : undefined,
      page.id,
      manual.current ? 'manual' : 'open',
    );
  }, [active, page.id, page.resourceId, identityReady, identity.scope, reconnectAttempt, report]);
  const connectionRetry = page.resourceId ? connection : undefined;
  useEffect(() => {
    manual.current = false;
    return () => connection?.cancel();
  }, [connection]);
  useEffect(() => () => connection?.link.cancel(), [connection, selection?.sessionId]);
  const rawHost = resources();
  const resourceHost = useMemo(() => {
    if (!connectionRetry || !rawHost) return rawHost;
    const trace = connectionRetry.session;
    return {
      ...rawHost,
      fetch: (url, init) => {
        if ((init?.method ?? 'GET') === 'GET')
          return connectionRetry(
            rawHost.fetch,
            8000,
            String(url).startsWith('/api/agent-manage/resources?') ? 'resources' : 'workspace',
          )(url, init);
        trace.start('select');
        return rawHost.fetch(url, init);
      },
      workspace: (path) => {
        trace.start('workspace');
        return rawHost.workspace(path);
      },
      create: (options) => {
        trace.start('create');
        return rawHost.create(options);
      },
      open: (...args) => {
        trace.start('session');
        return rawHost.open(...args);
      },
    } satisfies NativeResourceSelection;
  }, [rawHost, connectionRetry]);
  const pending = useRef<{ controller: AbortController; scope: string | null }>();
  const preparationOwner = useRef<string>();
  const preparation = useRef<AbortController>();
  const cancelSelection = () => {
    const flight = pending.current;
    if (!flight) return;
    flight.controller.abort();
    if (pending.current === flight) {
      pending.current = undefined;
      setBusy(false);
    }
  };
  const runSelection = async (
    ownerSignal: AbortSignal | undefined,
    select: (signal: AbortSignal) => Promise<void>,
  ) => {
    pending.current?.controller.abort();
    const controller = new AbortController();
    const flight = { controller, scope: page.resourceId ? identity.scope : null };
    pending.current = flight;
    setBusy(true);
    setError('');
    const signal = ownerSignal
      ? AbortSignal.any([controller.signal, ownerSignal])
      : controller.signal;
    try {
      await select(signal);
      if (!signal.aborted) connection?.session.connected('session');
    } catch (failure: unknown) {
      if (!signal.aborted) {
        connection?.session.failed(failure);
        setError(connectionMessage(failure));
      }
    } finally {
      if (pending.current === flight) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  };
  const associate = (
    selected: Pick<DocumentSession, 'sessionId' | 'preset' | 'cwd'> & {
      interpreters?: readonly string[];
    },
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    if (
      workbench.getSnapshot().selectedDocument?.id !== page.id ||
      (page.resourceId && identity.scope !== currentExecution?.identity.getSnapshot().scope)
    )
      throw Error(t('pageChanged'));
    const { interpreters: choices, ...projection } = selected;
    if (choices && projection.preset === page.resourceId)
      setInterpreters(
        resourceRows.current.filter(
          (row) =>
            choices.includes(row.id) && row.kind === 'prompt' && row.installed && row.enabled,
        ),
      );
    workbench.associateSession(page.id, {
      ...projection,
      ownerScope: identity.scope,
      ...(identity.subject ? { subject: identity.subject } : {}),
    });
  };
  useEffect(
    () => () => {
      cancelSelection();
      preparation.current?.abort();
    },
    [active],
  );
  useEffect(() => {
    workbench.reconcileBusinessIdentity(identity);
    const flight = pending.current;
    if (page.resourceId && flight && (flight.scope !== identity.scope || !identityReady)) {
      cancelSelection();
    }
    if (
      selection &&
      page.resourceId &&
      identity.state === 'confirmed' &&
      !identity.error &&
      (!identity.status?.authenticated ||
        !identity.subject ||
        identity.subject !== selection.subject)
    ) {
      setError(t('pageChanged'));
    }
  }, [
    identity.scope,
    identity.subject,
    identity.state,
    identity.error,
    identity.status?.authenticated,
    identityReady,
    selection,
  ]);
  const connect = async (
    cwd?: string,
    ownerSignal?: AbortSignal,
    interpreterId: string | null | undefined = page.resourceId,
    reuse = true,
  ) => {
    if (!ownerSignal) preparation.current?.abort();
    const host = resourceHost;
    if (!host || !currentExecution || !page.resourceId) {
      setError(t('pageWait'));
      return;
    }
    if (!identityReady) {
      setError(identity.error ?? t('pageLogin'));
      return;
    }
    await runSelection(ownerSignal, async (signal) => {
      const requested = await resourceWorkspace(host, signal, cwd ?? selection?.cwd ?? currentCwd);
      const workspace = await host.workspace(requested);
      const directory = workspace.path;
      signal.throwIfAborted();
      let cached = reuse
        ? workbench.selectionFor(page.id, interpreterId ?? null, identity.scope, directory)
        : undefined;

      if (
        !cached &&
        reuse &&
        selection &&
        identity.subject &&
        selection.subject === identity.subject &&
        selection.preset === (interpreterId ?? null) &&
        selection.cwd === directory
      )
        cached = selection;
      if (cached)
        await host.open(cached.sessionId, undefined, signal, (selected) => {
          if (selected.cwd !== directory) throw Error('PAGE_SESSION_RECOVERY_MISMATCH');
          if (selected.preset !== cached.preset) throw Error('PAGE_SESSION_PRESET_UNAVAILABLE');
          associate(selected, signal);
        });
      else {
        if (
          interpreterId !== page.resourceId &&
          !interpreters.some((row) => row.id === interpreterId)
        )
          throw Error('PAGE_INTERPRETER_UNAVAILABLE');
        await selectResource(host, interpreterId!, signal, workspace, (selected) =>
          associate(selected, signal),
        );
      }
    });
  };
  const newPlainConversation = async () => {
    const host = resources();
    if (!host) {
      setError(t('pageWait'));
      return;
    }
    await runSelection(undefined, async (signal) => {
      connection?.session.start('workspace');
      const cwd = await resourceWorkspace(host, signal, selection?.cwd ?? currentCwd);
      const { workspaceId } = await host.workspace(cwd);
      signal.throwIfAborted();
      connection?.session.start('create');
      const id = await host.create({ workspaceId });
      signal.throwIfAborted();
      connection?.session.start('session');
      await host.open(id, undefined, signal, (selected) => associate(selected, signal));
    });
  };
  const associateCurrent = () => {
    if (!sessionId || !sessionOpen || currentPreset === undefined) return;
    connection?.session.connected('session');
    workbench.associateSession(page.id, {
      sessionId,
      preset: currentPreset,
      ownerScope: identity.scope,
      subject: identity.subject,
      cwd: ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd,
    });
    setError('');
  };
  useEffect(() => {
    const host = resourceHost;
    if (
      !active ||
      !host ||
      !currentExecution ||
      !page.resourceId ||
      !identity.scope ||
      !identityReady
    )
      return;
    const catalogOwner = resourceRowsOwner.current;
    if (
      selection &&
      catalogOwner?.scope === identity.scope &&
      catalogOwner.pageId === page.id &&
      catalogOwner.resourceId === page.resourceId &&
      catalogOwner.execution === currentExecution &&
      catalogOwner.host === rawHost
    )
      return;
    setInterpreters([]);
    resourceRows.current = [];
    resourceRowsOwner.current = undefined;
    const owner = identity.scope + '\0' + page.resourceId;

    const prepare =
      ((!selection && !restoredWithoutSession) ||
        (selection &&
          selection.ownerScope !== identity.scope &&
          selection.subject === identity.subject)) &&
      preparationOwner.current !== owner;
    if (prepare) preparationOwner.current = owner;
    const controller = new AbortController();
    preparation.current = controller;
    void (async () => {
      const cwd = await resourceWorkspace(
        { ...host, pickDirectory: prepare ? host.pickDirectory : undefined },
        controller.signal,
        selection?.cwd ?? currentCwd,
      );
      const response = await host.fetch(
        '/api/agent-manage/resources?' + new URLSearchParams({ cwd }),
        { signal: controller.signal, cache: 'no-store' },
      );
      if (!response.ok)
        throw Object.assign(Error('RESOURCE_LIST_UNAVAILABLE'), { status: response.status });
      const rows = (await response.json()) as ResourceSummary[];
      controller.signal.throwIfAborted();
      resourceRows.current = rows;
      resourceRowsOwner.current = {
        pageId: page.id,
        resourceId: page.resourceId!,
        scope: identity.scope!,
        execution: currentExecution,
        host: rawHost ?? host,
      };
      const resource = rows.find((row) => row.id === page.resourceId);
      const allowed = resource?.interpreters ?? [page.resourceId];
      setInterpreters(
        rows.filter(
          (row) =>
            allowed.includes(row.id) && row.kind === 'prompt' && row.installed && row.enabled,
        ),
      );
      if (prepare && resource?.installed && resource.enabled)
        await connect(cwd, controller.signal, selection ? selection.preset : page.resourceId);
      else if (!resource?.installed || !resource.enabled)
        connection?.session.failed(Error('AGENT_RESOURCE_DISABLED_OR_MISSING'));
      else connection?.session.connected('resources');
    })().catch((failure) => {
      if (!controller.signal.aborted) {
        connection?.session.failed(failure);
        setError(connectionMessage(failure));
      }
    });
    return () => {
      controller.abort();
      if (preparation.current === controller) preparation.current = undefined;
      if (preparationOwner.current === owner) preparationOwner.current = undefined;
    };
  }, [
    active,
    identity.scope,
    identityReady,
    currentExecution,
    resourceHost,
    rawHost,
    page.id,
    page.resourceId,
    restoredWithoutSession,
    currentCwd,
  ]);
  return {
    identity,
    identityReady,
    selection,
    busy,
    error,
    setError,
    interpreters,
    associateCurrent,
    selectInterpreter: (id: string) => {
      if (!interpreters.some((row) => row.id === id)) return Promise.resolve();
      return connect(undefined, undefined, id);
    },
    connectionRetry,
    pageLink: connection?.link,
    reconnectConversation: () => {
      setError('');
      manual.current = true;
      setReconnectAttempt((value) => value + 1);
    },
    newConversation: () => {
      if (!active || pending.current) return;
      workbench.cancelHistory();
      return page.resourceId
        ? connect(undefined, undefined, page.resourceId, false)
        : newPlainConversation();
    },
  };
}

export function createPageSessionRestorer({
  ctx,
  workbench,
  identity,
  report,
}: {
  report?: ConnectionReporter;
  ctx: Pick<Context, 'sessions'>;
  workbench: WorkbenchController;
  identity: () => PageIdentitySnapshot | undefined;
}): PageSessionRestore {
  return async (page, id, signal, expected) => {
    const scope = identity()?.scope;
    const trace = createConnectionTrace(
      report && scope ? (record) => report(scope, record) : undefined,
      page,
      'restore',
    );
    trace.start('restore');
    try {
      await withReadyPageSession(
        ctx,
        id,
        signal,
        ({ projection }) => {
          const account = identity();
          if (expected?.subject && account?.subject !== expected.subject)
            throw Error('PAGE_SESSION_IDENTITY_MISMATCH');
          workbench.associateSession(page, {
            ...projection,
            ownerScope: account?.scope ?? null,
            ...(account?.subject ? { subject: account.subject } : {}),
          });
        },
        expected,
      );
      if (!signal.aborted) trace.connected('restore');
    } catch (failure) {
      if (!signal.aborted) trace.failed(failure);
      throw failure;
    }
  };
}

export function createPageSessionNavigation({
  workbench,
  restore,
  identity,
  openSession,
  report,
}: {
  report?: ConnectionReporter;
  workbench: WorkbenchController;
  restore: PageSessionRestore;
  identity: () => PageIdentitySnapshot | undefined;
  openSession: (id: SessionId) => void;
}) {
  let mainObservation: { sessionId?: SessionId; hasObservedSession: boolean } | undefined;

  return {
    chooseHistory(
      page: MainPanelId,
      id: SessionId,
      expected: Pick<DocumentSession, 'preset' | 'cwd'>,
    ) {
      workbench.selectHistorySession(page, id, expected);
      openSession(id);
    },
    recover(
      recovery: ReturnType<WorkbenchController['recoveryTarget']>,
      catalogue: SessionListState,
      reportError: (message: string) => void,
    ): (() => void) | undefined {
      if (!recovery || catalogue.phase !== 'ready') return;
      const unavailable = (message: string) => {
        const account = identity();
        if (
          report &&
          account?.scope &&
          account.status?.authenticated &&
          (!recovery.subject || recovery.subject === account.subject)
        ) {
          const trace = createConnectionTrace(
            (record) => report(account.scope!, record),
            recovery.page,
            'restore',
          );
          trace.start('restore');
          trace.failed(Error(message));
        }
        reportError(message);
      };
      const saved = catalogue.byId[recovery.sessionId];
      if (!catalogue.ids.includes(recovery.sessionId) || !saved) {
        unavailable(`Session unavailable: ${recovery.sessionId}`);
        return;
      }
      if (recovery.cwd && saved.cwd !== recovery.cwd) {
        unavailable('PAGE_SESSION_WORKSPACE_MISMATCH');
        return;
      }
      if (recovery.resourceId) {
        const account = identity();
        if (account?.state !== 'confirmed' || account.error || account.pagesReady === false) return;
        if (
          !account.status?.authenticated ||
          !recovery.subject ||
          account.subject !== recovery.subject
        ) {
          workbench.forgetSession(recovery.page);
          workbench.leaveDocument();
          return;
        }
      }
      const controller = new AbortController();
      reportError('');
      void restore(recovery.page, recovery.sessionId, controller.signal, recovery)
        .then(() => {
          controller.signal.throwIfAborted();
          if (recovery.resourceId && identity()?.subject !== recovery.subject)
            throw Error('PAGE_IDENTITY_CHANGED');
          return workbench.open(recovery.page);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            reportError(error instanceof Error ? error.message : String(error));
        });
      return () => controller.abort();
    },
    observeMainSession(
      sessionId: SessionId | undefined,
      reportError: (message: string) => void,
    ): (() => void) | undefined {
      const previous = mainObservation;
      const changed = previous !== undefined && previous.sessionId !== sessionId;
      const firstSession = !!sessionId && !previous?.hasObservedSession;
      mainObservation = {
        sessionId,
        hasObservedSession: !!sessionId || previous?.hasObservedSession === true,
      };
      if (!sessionId) {
        if (changed) workbench.leaveDocument();
        return;
      }
      if (changed && !workbench.recoveryTarget()) reportError('');
      const target = workbench.takeHistoryTarget(sessionId);
      if (!target) {
        const state = workbench.getSnapshot();
        const keepsPresentationOnStartup =
          state.restoredWithoutSession ||
          (state.selectedDocument?.kind === 'native' && state.selectedDocument.resourceId);
        if (
          (state.selection && state.selection.sessionId !== sessionId) ||
          (changed &&
            state.selectedDocument &&
            !state.selection &&
            !(firstSession && keepsPresentationOnStartup))
        )
          workbench.leaveDocument();
        return;
      }
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, target.signal]);
      void restore(target.page, sessionId, signal, target.expected)
        .then(() => {
          signal.throwIfAborted();
          return workbench.completeHistory(target);
        })
        .catch((error: unknown) => {
          if (!signal.aborted) reportError(error instanceof Error ? error.message : String(error));
        });
      return () => controller.abort();
    },
  };
}
