import { captureFrame } from './page-interaction/frame-capture.ts';
import { openBranchDms } from './html-dms-navigation.ts';
import type {
  PageExecutionConnection,
  WorkbenchPageExecution,
  WorkbenchFramePage,
} from './frame.ts';
import { startPageBridgeClient } from './page-interaction/page-bridge/client.ts';
import { fulfillmentSimulationRequest } from './fulfillment-simulation-transport.ts';
import { searchWarningPeople } from './warning-people-request.ts';

export interface HtmlViewConnection {
  page: WorkbenchFramePage;
  channelId: string;
  prepareSapSession?: () => void;
  read: (method: string, parameters: unknown, signal: AbortSignal) => Promise<unknown>;
}
function pageRead(method: string, parameters: any) {
  if (method === 'sql' || method === 'access' || method === 'sap-freeze-status') return true;
  if (method === 'branch-storage') return parameters?.operation === 'load';
  if (method === 'branch-dms') return parameters?.operation === 'resolve-target';
  return (
    method === 'workspace' &&
    [
      'load',
      'settings_get',
      'capabilities',
      'participants',
      'status',
      'lookup',
      'lookup_batch',
    ].includes(parameters?.operation)
  );
}
export function connectHtmlFrame(
  frame: HTMLIFrameElement,
  initial: PageExecutionConnection | HtmlViewConnection,
  execution: WorkbenchPageExecution,
  theme: () => {
    active: { colorScheme: string; tokens: Record<string, string> };
    fontSizes: { text: number };
  },
  signal: AbortSignal,
  failed: (error: unknown, stage?: 'events' | 'catalog' | 'register' | 'context') => void,
  onConnected?: () => void,
  onConversation?: () => void,
  onQuickQuestions?: (snapshot: unknown) => void,
  onTaskDraft?: (draft: unknown) => void,
) {
  const view = 'channelId' in initial ? initial : undefined;
  const page = initial.page;
  const invocations = new Set<string>();
  const registrations = new Map<string, { name: string; description: string }>();
  let observation: unknown;
  let agent:
    | {
        connection: PageExecutionConnection;
        signal: AbortSignal;
        stop: () => void;
        questions?: (value: unknown) => void;
      }
    | undefined;
  const requireAgent = () => {
    if (!agent || agent.signal.aborted) throw Error('请先连接页面对话，再执行此操作。');
    return agent;
  };
  const lifetime = new AbortController();
  const channel = new MessageChannel();
  const tasks = new Map<string, AbortController>();
  const applies = new Map<string, (result: { applied: boolean; error?: string }) => void>();
  let connected = false,
    themeRequested = false;
  let elements: unknown[] | null = null;
  const context = {
    plugin: page.pluginId,
    session: 'channelId' in initial ? initial.channelId : initial.sessionId,
  };
  const alive = () => !lifetime.signal.aborted && !signal.aborted;
  const call = (method: string, parameters: unknown, requestSignal = lifetime.signal) => {
    if (view && pageRead(method, parameters))
      return view.read(
        method,
        parameters,
        AbortSignal.any([signal, lifetime.signal, requestSignal]),
      );
    const current = requireAgent();
    return execution.call(
      current.connection,
      method,
      parameters,
      AbortSignal.any([signal, lifetime.signal, current.signal, requestSignal]),
    );
  };
  let sapReady: Promise<void> | undefined;
  const attached = new EventTarget();
  const waitForSapSession = () => {
    if (!sapReady) {
      sapReady = new Promise<void>((resolve, reject) => {
        const waiting = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(12000)]);
        const finish = () => {
          attached.removeEventListener('attached', finish);
          waiting.removeEventListener('abort', finish);
          if (agent && !agent.signal.aborted && !waiting.aborted) resolve();
          else reject(Error('基地库存会话未就绪，本次未提交 SAP。请重新连接页面后重试。'));
        };
        attached.addEventListener('attached', finish);
        waiting.addEventListener('abort', finish, { once: true });
        view?.prepareSapSession?.();
      }).finally(() => {
        sapReady = undefined;
      });
    }
    return sapReady;
  };
  const sendTheme = () => {
    if (!alive() || !connected || !themeRequested) return;
    const snapshot = theme();
    channel.port1.postMessage({
      type: 'theme',
      context,
      version: '1.1.1',
      colorScheme: snapshot.active.colorScheme,
      fontSize: snapshot.fontSizes.text,
      tokens: snapshot.active.tokens,
    });
  };
  const handshake = view
    ? setTimeout(() => {
        if (!alive() || connected) return;
        failed(Error('PAGE_HANDSHAKE_TIMEOUT'));
        dispose();
      }, 8000)
    : undefined;
  const ready = (event: MessageEvent) => {
    if (
      !alive() ||
      event.source !== frame.contentWindow ||
      event.data?.protocol !== 'gea-html-v2' ||
      event.data.type !== 'ready' ||
      connected
    )
      return;
    clearTimeout(handshake);
    connected = true;
    if (view) onConnected?.();
    frame.contentWindow?.postMessage({ protocol: 'gea-html-v2', type: 'connect', context }, '*', [
      channel.port2,
    ]);
  };
  window.addEventListener('message', ready);
  const attach = (
    connection: PageExecutionConnection,
    ownerSignal: AbortSignal,
    onFailure: (error: unknown, stage?: 'events' | 'catalog' | 'register' | 'context') => void,
    questions?: (snapshot: unknown) => void,
    confirm?: (stage: 'events' | 'catalog' | 'register' | 'context') => void,
  ) => {
    agent?.stop();
    ownerSignal.throwIfAborted();
    lifetime.signal.throwIfAborted();
    const controller = new AbortController();
    const running = AbortSignal.any([controller.signal, ownerSignal, lifetime.signal, signal]);
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const request = (method: string, parameters: unknown) =>
      execution.call(
        connection,
        method,
        parameters,
        AbortSignal.any([running, AbortSignal.timeout(15000)]),
      );
    const fail = (failure: unknown, stage: 'events' | 'catalog' | 'register' | 'context') => {
      if (running.aborted) return;
      stop();
      onFailure(failure, stage);
    };
    const pageBridge = startPageBridgeClient({
      endpoint: 'page-bridge',
      request: async (_endpoint, payload) => {
        const response = await request('page-bridge', payload);
        if (!running.aborted) confirm?.('catalog');
        return response;
      },
      closeOnDispose: false,
      onError: (error) => fail(error, 'catalog'),
      sessionId: connection.sessionId,
      capture: (captureSignal) => captureFrame(frame, connection.owner, captureSignal),
      catalog: () => (elements === null ? null : { elements }),
      apply: (args, meta, applySignal) =>
        new Promise((resolve) => {
          const settle = (result: { applied: boolean; error?: string }) => {
            applies.delete(meta.toolCallId);
            applySignal.removeEventListener('abort', cancel);
            resolve(result);
          };
          const cancel = () => {
            channel.port1.postMessage({
              type: 'cancel',
              session: context.session,
              toolCallId: meta.toolCallId,
            });
            settle({ applied: false, error: 'PAGE_ACTION_CANCELLED' });
          };
          applies.set(meta.toolCallId, settle);
          if (!alive() || applySignal.aborted) return cancel();
          applySignal.addEventListener('abort', cancel, { once: true });
          channel.port1.postMessage({
            type: 'apply',
            session: context.session,
            toolCallId: meta.toolCallId,
            toolCallName: meta.toolCallName,
            args,
          });
        }),
    });
    const poll = async () => {
      try {
        const events = await request('events', undefined);
        if (running.aborted) return;
        confirm?.('events');
        for (const event of events) {
          if (event.type === 'invoke') invocations.add(event.id);
          if (event.type === 'cancel') invocations.delete(event.id);
          channel.port1.postMessage(view ? { ...event, session: context.session } : event);
        }
        pollTimer = setTimeout(poll, 1000);
      } catch (error) {
        fail(error, 'events');
      }
    };
    function stop() {
      if (controller.signal.aborted) return;
      controller.abort();
      ownerSignal.removeEventListener('abort', stop);
      if (pollTimer) clearTimeout(pollTimer);
      pageBridge();
      for (const id of invocations)
        channel.port1.postMessage({ type: 'cancel', id, session: context.session });
      invocations.clear();
      if (agent?.connection === connection) agent = undefined;
    }
    agent = { connection, signal: running, stop, questions };
    attached.dispatchEvent(new Event('attached'));
    ownerSignal.addEventListener('abort', stop, { once: true });
    let syncing: 'register' | 'context' = 'register';
    void (async () => {
      for (const item of registrations.values()) {
        running.throwIfAborted();
        await request('register', item);
      }
      if (!running.aborted && registrations.size) confirm?.('register');
      if (observation !== undefined) {
        running.throwIfAborted();
        syncing = 'context';
        await request('context', observation);
        if (!running.aborted) confirm?.('context');
        if (!running.aborted)
          questions?.((observation as { quickQuestions?: unknown } | null)?.quickQuestions ?? null);
      }
      if (!running.aborted) void poll();
    })().catch((error) => fail(error, syncing));
    return stop;
  };
  channel.port1.onmessage = async (event) => {
    if (!alive()) return;
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    try {
      if (
        [
          'request',
          'register',
          'invoked',
          'catalog',
          'applied',
          'cancel',
          'theme:subscribe',
        ].includes(message.type) &&
        message.session !== context.session
      )
        throw Error('PAGE_SESSION_CHANGED');
      if (message.type === 'theme:subscribe') {
        if (!view && !themeRequested) onConnected?.();
        themeRequested = true;
        sendTheme();
        return;
      }
      if (message.type === 'catalog') {
        elements =
          Array.isArray(message.elements) && message.elements.length ? message.elements : null;
        return;
      }
      if (message.type === 'applied') {
        applies.get(message.toolCallId)?.({
          applied: message.applied === true,
          ...(typeof message.error === 'string' ? { error: message.error } : {}),
        });
        return;
      }
      if (message.type === 'cancel') {
        tasks.get(message.id)?.abort();
        return;
      }
      if (message.type === 'register') {
        if (!['refresh', 'filter', 'draft'].includes(message.name))
          throw Error('ACTION_NOT_ALLOWED');
        const registration = { name: message.name, description: message.description };
        registrations.set(message.name, registration);
        if (agent) await call('register', registration);
        return;
      }
      if (message.type === 'invoked') {
        if (invocations.delete(message.id)) await call('reply', message);
        return;
      }
      if (message.type !== 'request' || typeof message.id !== 'string') return;
      const task = new AbortController();
      tasks.set(message.id, task);
      let unbind = () => {};
      try {
        const read =
          view &&
          (pageRead(message.method, message.parameters) ||
            message.method === 'context' ||
            (message.method === 'detection' &&
              ['list', 'scope-options'].includes(message.parameters?.op)));
        if (
          view?.prepareSapSession &&
          page.id === 'inventory-aqkc' &&
          message.method === 'sap-freeze-change' &&
          (!agent || agent.signal.aborted)
        ) {
          await waitForSapSession();
          task.signal.throwIfAborted();
          if (!alive()) return;
        }
        const owner = read ? undefined : requireAgent();
        const cancel = () => {
          if (task.signal.aborted) return;
          task.abort();
          if (alive())
            channel.port1.postMessage({
              type: 'response',
              id: message.id,
              error: '对话已断开，请先核对操作结果。',
            });
        };
        owner?.signal.addEventListener('abort', cancel, { once: true });
        unbind = () => owner?.signal.removeEventListener('abort', cancel);
        let result: unknown;
        if (message.method === 'draft') {
          const input = message.parameters;
          if (
            !input ||
            Object.keys(input).some((key) => key !== 'text') ||
            typeof input.text !== 'string' ||
            !input.text.trim() ||
            input.text.length > 10000
          )
            throw Error('INVALID_PAGE_DRAFT');
          await execution.draft(
            requireAgent().connection,
            input.text,
            AbortSignal.any([signal, lifetime.signal, task.signal]),
          );
          result = { drafted: true };
        } else if (message.method === 'branch-dms-open') {
          result = await openBranchDms(
            page.id,
            message.parameters,
            () => call('branch-dms', { operation: 'login' }, task.signal),
            () => alive() && !task.signal.aborted,
            (url) => {
              window.open(url, '_blank', 'noopener,noreferrer');
            },
          );
        } else if (message.method === 'conversation') {
          const text = message.parameters?.text;
          if (
            typeof text !== 'string' ||
            !text.trim() ||
            text.length > 10000 ||
            JSON.stringify(message.parameters?.context ?? {}).length > 100000
          )
            throw Error('INVALID_PAGE_QUESTION');
          if (message.parameters?.context !== undefined)
            await call('context', message.parameters.context, task.signal);
          if (!alive() || task.signal.aborted) return;
          await execution.prompt(
            requireAgent().connection,
            text,
            AbortSignal.any([signal, lifetime.signal, task.signal]),
          );
          if (alive() && !task.signal.aborted) onConversation?.();
          result = { sent: true };
        } else if (message.method === 'aps-task-draft') {
          if (page.id !== 'inventory-apsplan' || !onTaskDraft || !alive())
            throw Error('TASK_DRAFT_NOT_ALLOWED');
          onTaskDraft(message.parameters);
          result = { opened: true };
        } else if (message.method === 'detection') {
          if (page.id !== 'inventory-apsplan') throw Error('DETECTION_PAGE_NOT_ALLOWED');
          const body = message.parameters;
          const op = body?.op;
          if (op === 'people') {
            result = await searchWarningPeople(body, task.signal);
          } else {
            const response = await fetch('/api/agent-workbench/detection', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              signal: task.signal,
            });
            result = await response.json();
            if (!response.ok)
              throw Error((result as { error?: string }).error || 'DETECTION_REQUEST_FAILED');
          }
        } else if (message.method === 'fulfillment-simulation') {
          result = await fulfillmentSimulationRequest(
            page.id,
            message.parameters,
            AbortSignal.any([signal, lifetime.signal, task.signal]),
          );
        } else if (
          [
            'sql',
            'workspace',
            'access',
            'context',
            'branch-dms',
            'sap-freeze-status',
            'sap-freeze-change',
            'insight',
            'branch-storage',
          ].includes(message.method)
        ) {
          if (message.method === 'context') {
            if (
              message.parameters !== null &&
              (!message.parameters ||
                typeof message.parameters !== 'object' ||
                Array.isArray(message.parameters))
            )
              throw Error('INVALID_PAGE_CONTEXT');
            if (JSON.stringify(message.parameters).length > 100000)
              throw Error('PAGE_CONTEXT_TOO_LARGE');
            observation = message.parameters;
            agent?.questions?.(message.parameters?.quickQuestions ?? null);
            result = agent
              ? await call('context', message.parameters, task.signal)
              : { received: true };
          } else result = await call(message.method, message.parameters, task.signal);
        } else throw Error('HTML_METHOD_NOT_ALLOWED');
        if (alive() && !task.signal.aborted)
          channel.port1.postMessage({ type: 'response', id: message.id, result });
      } catch (error) {
        if (!task.signal.aborted) throw error;
      } finally {
        tasks.delete(message.id);
        unbind();
      }
    } catch (error) {
      if (alive())
        channel.port1.postMessage({
          type: 'response',
          id: message.id,
          error: error instanceof Error ? error.message : String(error),
        });
    }
  };
  channel.port1.start();
  frame.contentWindow?.postMessage({ protocol: 'gea-html-v2', type: 'request-ready' }, '*');
  const dispose = () => {
    if (lifetime.signal.aborted) return;
    clearTimeout(handshake);
    lifetime.abort();
    signal.removeEventListener('abort', dispose);
    agent?.stop();
    for (const task of tasks.values()) task.abort();
    tasks.clear();
    for (const settle of Array.from(applies.values()))
      settle({ applied: false, error: 'PAGE_ACTION_CANCELLED' });
    channel.port1.postMessage({ type: 'context', context: null });
    window.removeEventListener('message', ready);
    channel.port1.close();
    channel.port2.close();
  };
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) dispose();
  else if ('sessionId' in initial)
    attach(
      initial,
      signal,
      (error, stage) => {
        failed(error, stage);
        dispose();
      },
      onQuickQuestions,
    );

  return Object.assign(dispose, { sendTheme, attach });
}
