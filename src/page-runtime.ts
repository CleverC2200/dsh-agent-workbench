import { capturedSnapshot, readSnapshot, snapshotRequest } from './page-interaction/snapshot.ts';
import { CAPTURE_REQUEST } from './page-interaction/page-bridge/protocol.ts';
import { randomUUID } from 'node:crypto';
import { assertPageRequestSize } from './order-report-request-limit.ts';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createPageBridge } from './page-bridge/host.ts';
import { createPageToolRegistry } from './page-bridge/registry.ts';
import { createHtmlSessions } from './html-sessions.ts';
import { htmlPageCatalog } from './html-page-catalog.ts';
import { apply as applyReferences } from './page-interaction/host.ts';
import type { PageElementEffect } from './page-bridge/catalog.ts';
import {
  MODEL_PAYLOAD_BUDGET,
  compressForModel,
} from './page-interaction/shared/payload-budget.ts';

function compressPageContext(
  result: unknown,
  options: { focus?: string; pageId?: string },
): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const value = result as Record<string, unknown>;
  const contextBudget =
    options.pageId === 'inventory-orderworkbench' ? 32000 : MODEL_PAYLOAD_BUDGET;
  const source = value.context as
    | (Record<string, unknown> & { parts?: Record<string, unknown> })
    | null;

  const preserveMetrics = [
    'inventory-customer',
    'inventory-orderfulfillment',
    'inventory-orderworkbench',
  ].includes(options.pageId ?? '');
  const metrics =
    preserveMetrics && Array.isArray(source?.metrics)
      ? source.metrics.map((metric: Record<string, unknown>) =>
          Object.fromEntries(
            [
              'key',
              'label',
              'value',
              'display',
              'unit',
              'coveredCount',
              'missingCount',
              'status',
              'target',
              'coverageNote',
              'missingReason',
              'definition',
              'sourceNotes',
            ]
              .filter((key) => metric?.[key] !== undefined)
              .map((key) => [key, metric[key]]),
          ),
        )
      : undefined;
  const cardFacts = metrics
    ? {
        metrics,
        ...(options.pageId === 'inventory-orderworkbench' && source?.evidence
          ? { period: source.period, evidence: orderMetricEvidence(source.evidence) }
          : {}),
        ...(source?.metricContract ? { metricContract: source.metricContract } : {}),
        ...(source?.metricSemantics ? { metricSemantics: source.metricSemantics } : {}),
      }
    : undefined;
  if (cardFacts && Buffer.byteLength(JSON.stringify(cardFacts), 'utf8') > contextBudget - 1000)
    throw Error('PAGE_METRIC_CONTEXT_TOO_LARGE');

  const controls =
    source?.parts?.pageFilters === undefined
      ? undefined
      : compressForModel(source.parts.pageFilters, { budgetBytes: 2000 });
  const insight = source?.parts?.inventoryInsight as
    | { evidence?: Record<string, unknown> }
    | undefined;
  const evidence = insight?.evidence;
  const riskFacts =
    evidence && typeof evidence === 'object' && !Array.isArray(evidence)
      ? compressForModel({ ...evidence, top: undefined }, { budgetBytes: 4000 })
      : undefined;
  const contextual =
    controls || riskFacts
      ? {
          ...source,
          parts: {
            ...source?.parts,
            ...(controls ? { pageFilters: undefined } : {}),
            ...(riskFacts
              ? { inventoryInsight: { ...insight, evidence: { top: evidence?.top } } }
              : {}),
          },
        }
      : (value.context ?? null);
  const payload =
    cardFacts && contextual && typeof contextual === 'object'
      ? {
          ...contextual,
          metrics: undefined,
          metricContract: undefined,
          metricSemantics: undefined,
          metricDefinitions: source?.metrics,
        }
      : contextual;
  const metadataBytes = [controls, riskFacts].reduce(
    (total, item) => total + (item ? Buffer.byteLength(item.json, 'utf8') + 100 : 0),
    cardFacts ? Buffer.byteLength(JSON.stringify(cardFacts), 'utf8') + 100 : 0,
  );
  const compressed = compressForModel(payload, {
    budgetBytes: contextBudget - metadataBytes,
    ...(options.focus === undefined ? {} : { focus: options.focus }),
  });
  let context: unknown = value.context ?? null;
  try {
    context = JSON.parse(compressed.json);
  } catch {}
  if (
    (controls || riskFacts) &&
    context &&
    typeof context === 'object' &&
    !Array.isArray(context)
  ) {
    const record = context as Record<string, unknown>;
    const parts = { ...(record.parts as Record<string, unknown>) };
    if (controls) parts.pageFilters = JSON.parse(controls.json);
    if (riskFacts) {
      const narrowed = parts.inventoryInsight as typeof insight;
      parts.inventoryInsight = {
        ...narrowed,
        evidence: { ...narrowed?.evidence, ...JSON.parse(riskFacts.json) },
      };
    }
    context = { ...record, parts };
  }
  if (cardFacts && context && typeof context === 'object' && !Array.isArray(context))
    context = { ...cardFacts, ...context, ...cardFacts };
  const actions = Array.isArray(value.actions) ? value.actions : [];
  return {
    ...value,
    context,
    ...(actions.length > 10 ? { actions: actions.slice(0, 10), actionsTotal: actions.length } : {}),
    ...(compressed.compressed || controls?.compressed || riskFacts?.compressed
      ? {
          contextNote: [compressed.note, controls?.note, riskFacts?.note]
            .filter(Boolean)
            .join('；'),
          contextOmitted: compressed.omitted + (controls?.omitted ?? 0) + (riskFacts?.omitted ?? 0),
        }
      : {}),
  };
}

function orderMetricEvidence(value: any) {
  const keys = [
    'value',
    'numerator',
    'denominator',
    'pending',
    'unit',
    'quantityUnit',
    'pendingUnit',
    'scope',
    'sample',
    'missingReason',
    'countMeaning',
  ];
  return {
    source: value.source,
    readAt: value.readAt,
    selected: value.selected,
    metricCalculationVersion: value.metricCalculationVersion,
    base: value.base,
    complete: value.complete,
    periods: Object.fromEntries(
      Object.entries(value.periods ?? {}).map(([name, raw]) => {
        const period = raw as any;
        return [
          name,
          {
            start: period.start,
            endExclusive: period.endExclusive,
            inventoryEndExclusive: period.inventoryEndExclusive,
            sourceDates: period.sourceDates,
            metrics: Object.fromEntries(
              Object.entries(period.metrics ?? {}).map(([metric, raw]) => {
                const current = raw as any;
                return [
                  metric,
                  Object.fromEntries(
                    keys
                      .filter((key) => current[key] !== undefined)
                      .map((key) => [
                        key,
                        key === 'sample' && current.sample
                          ? {
                              known: current.sample.known,
                              total: current.sample.total,
                              unit: current.sample.unit,
                              coverage: current.sample.coverage,
                            }
                          : current[key],
                      ]),
                  ),
                ];
              }),
            ),
          },
        ];
      }),
    ),
  };
}

export interface PageBusinessGrant {
  readonly signal: AbortSignal;

  readonly referenceScope: string;
  readonly access: unknown;

  branchStorage?(input: any, signal: AbortSignal): Promise<unknown>;
  branchDms?(input: any, signal: AbortSignal): Promise<unknown>;
  sapFreezeStatus?(input: unknown, signal: AbortSignal): Promise<unknown>;
  changeSapFreezeStatus?(input: unknown, signal: AbortSignal): Promise<unknown>;
  readSql?(input: any, signal: AbortSignal): Promise<unknown>;

  insight?(input: unknown, signal: AbortSignal): Promise<unknown>;
  workspace?(input: any, signal: AbortSignal): Promise<unknown>;
  heartbeat?(): void;
  observe?(context: Record<string, unknown>): void;
  snapshot?(): { sequence: number; state: unknown } | undefined;
  allowsEffect(effect: PageElementEffect | 'view'): boolean;
  release(): void;
}
export interface BusinessPage {
  id: string;
  kind: 'native' | 'html';
  label: string;
  resourceId: string;
  pluginId?: string;
  catalog: { surface: string; tool: string };
}
export interface PageViewGrant {
  readonly signal: AbortSignal;
  readonly referenceScope: string;
  read(method: string, parameters: unknown, signal: AbortSignal): Promise<unknown>;
}
export type AuthorizePageView = (scope: string, signal: AbortSignal) => Promise<PageViewGrant>;
export type AuthorizeBusinessPage = (
  sessionId: string,
  resourceId: string,
  signal: AbortSignal,
  view?: PageViewGrant,
) => Promise<PageBusinessGrant>;
type OwnedPage = {
  token: string;
  page: BusinessPage;
  session: string;
  grant: PageBusinessGrant;
  controller: AbortController;
  htmlLease?: string;
  lastContext?: string;
  capture?: { value: ReturnType<typeof capturedSnapshot>; principal: string };
  off: () => void;
};

export class PageRuntime {
  private readonly declarations = new Map<
    string,
    { page: BusinessPage; authorize: AuthorizeBusinessPage; view?: AuthorizePageView }
  >();
  private readonly views = new Map<
    string,
    { page: BusinessPage; grant: PageViewGrant; session?: string; close(): void }
  >();
  private readonly owners = new Map<string, OwnedPage>();
  private readonly opening = new Map<string, AbortController>();
  private readonly bridge = createPageBridge();
  private readonly html = createHtmlSessions();
  private readonly tools;
  constructor(private readonly ctx: Context) {
    this.tools = createPageToolRegistry(ctx, this.bridge, {
      ownerScope: (session) => {
        const owner = this.ownerFor(session);
        if (
          !owner ||
          owner.controller.signal.aborted ||
          owner.grant.signal.aborted ||
          !owner.grant.referenceScope ||
          !owner.grant.allowsEffect('view')
        )
          return;
        return JSON.stringify([owner.page.id, owner.grant.referenceScope]);
      },
      stateSnapshot: (session) => this.ownerFor(session)?.grant.snapshot?.(),
      allowsEffect: (_surface, effect, session) =>
        this.ownerFor(session)?.grant.allowsEffect(effect) === true,
      allowsDataAction: (_surface, session) =>
        this.ownerFor(session)?.grant.allowsEffect('draft') === true,
      denyGlobalToolsInWorkbench: [
        'mcp__browser__browser_find',
        'mcp__browser__browser_evaluate',
        'mcp__browser__browser_navigate',
        'mcp__browser__browser_snapshot',
      ],
    });
    applyReferences(ctx, {
      authorize: (input) => {
        const value = input as { sessionId: string; owner: string; surface: string; tool?: string };
        const owned = this.assert(value.owner);
        if (!owned.grant.allowsEffect('view')) throw Error('PAGE_REFERENCE_ACCESS_DENIED');
        const { surface, tool } = owned.page.catalog;
        if (
          owned.session !== value.sessionId ||
          value.surface !== surface ||
          (value.tool !== undefined && value.tool !== tool)
        )
          throw Error('PAGE_REFERENCE_ACCESS_DENIED');
        return owned.grant.referenceScope;
      },
      authorizeRead: (snapshot) => {
        const owner = this.ownerFor(snapshot.sessionId);
        if (
          !owner ||
          owner.controller.signal.aborted ||
          owner.grant.signal.aborted ||
          !owner.grant.allowsEffect('view') ||
          owner.grant.referenceScope !== snapshot.principal ||
          owner.page.catalog.surface !== snapshot.surface ||
          (snapshot.tool !== undefined && snapshot.tool !== owner.page.catalog.tool)
        )
          throw Error('PAGE_REFERENCE_ACCESS_DENIED');
      },
    });
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: '/api/agent-workbench/page',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => this.fetchOperation(request),
      }),
    );
    ctx.effect(() =>
      ctx.on('agent/disposed', ({ agent }) => {
        this.opening.get(agent.id)?.abort();
        for (const owner of Array.from(this.owners.values()))
          if (owner.session === agent.id) this.close(owner.token);
      }),
    );
    ctx.effect(() => () => {
      for (const owner of Array.from(this.owners.values())) this.close(owner.token);
      for (const transition of this.opening.values()) transition.abort();
      this.opening.clear();
      for (const view of this.views.values()) view.close();
      this.tools.shutdown();
      this.bridge.resetAll();
      this.html.clear();
    });
    ctx.inject(['tools'], (scope) =>
      scope.effect(() =>
        scope.tools.register(
          defineTool({
            name: 'gea_page',
            description:
              '当前页用 snapshot 实时采集，不触发刷新。context 仅为最近上报摘要。批量任务用 snapshot 的 mode=file。refresh/filter/draft 仅限已声明动作。',
            parameters: {
              action: {
                type: 'string',
                required: true,
                enum: ['snapshot', 'context', 'refresh', 'filter', 'draft'],
              },
              focus: { type: 'string' },
              parameters: {
                type: 'string',
                description:
                  'JSON。snapshot 省略参数即可读到每表行数、分页和列名。mode=rows|text|file，table为表号，columns为列号数组，编号从1起，offset从0起。revision固定续读，ifRevision比对当前摘要，reload=true重显。',
              },
            },
            output: {
              schema: { type: 'string' },
              render: (_args, value) => [{ type: 'text', text: value }],
            },
            isConcurrencySafe: () => false,
            timeoutMs: 35000,
            execute: async (args, exec) => {
              const owner = this.ownerFor(exec.agent?.id ?? '');
              if (owner && args.action === 'snapshot') {
                const parameters = snapshotRequest(JSON.parse(String(args.parameters ?? '{}')));
                if (parameters.offset && !parameters.revision)
                  throw Error('PAGE_VERSION_REQUIRED: 续读请使用返回的revision');
                const scope = owner.grant.referenceScope;
                const signal = AbortSignal.any([
                  exec.signal,
                  owner.controller.signal,
                  owner.grant.signal,
                ]);
                const check = () => {
                  signal.throwIfAborted();
                  if (
                    this.assert(owner.token) !== owner ||
                    !owner.grant.allowsEffect('view') ||
                    scope !== owner.grant.referenceScope
                  )
                    throw Error('PAGE_CAPTURE_DENIED');
                };
                check();
                if (!parameters.revision) {
                  const id = this.bridge.enqueue(owner.session, {
                    toolCallName: CAPTURE_REQUEST,
                    args: {},
                  });
                  const reply = await this.bridge.wait(owner.session, id, 12000, 75, signal);
                  check();
                  if (!reply || reply.error)
                    return JSON.stringify({
                      source: 'CURRENT_PAGE',
                      availability: 'unavailable',
                      code:
                        reply?.error === 'PAGE_CAPTURE_TOO_LARGE'
                          ? reply.error
                          : 'PAGE_CAPTURE_NOT_READY',
                      note: '本次未取得当前视图，不能用历史引用代替。',
                    });
                  owner.capture = {
                    value: capturedSnapshot(reply.content, owner.page.label, owner.token),
                    principal: scope,
                  };
                }
                if (!owner.capture || owner.capture.principal !== scope)
                  throw Error('PAGE_VERSION_UNAVAILABLE');
                return readSnapshot(owner.capture.value, parameters, {
                  exec,
                  check,
                  store: () => this.ctx.get('spillStore'),
                });
              }
              if (!owner || !owner.htmlLease)
                return JSON.stringify({
                  source: 'GEA_PAGE',
                  availability: 'not-in-workbench',
                  code: 'PAGE_NOT_IN_WORKBENCH',
                  action: args.action,
                  message: '当前对话不在业务工作台，无法读取或操作页面；请先打开对应业务页面。',
                });
              if (!owner.grant.allowsEffect(args.action === 'draft' ? 'draft' : 'view'))
                throw Error('EFFECT_NOT_ALLOWED');
              const parameters = args.parameters ? JSON.parse(String(args.parameters)) : {};
              const result = await this.html.invoke(
                owner.page.id,
                owner.session,
                String(args.action),
                parameters,
                AbortSignal.any([exec.signal, owner.controller.signal, owner.grant.signal]),
              );
              if (args.action !== 'context') return JSON.stringify(result);
              const focus =
                typeof args.focus === 'string'
                  ? args.focus
                  : typeof parameters?.focus === 'string'
                    ? parameters.focus
                    : undefined;
              const payload = JSON.stringify(
                compressPageContext(result, {
                  pageId: owner.page.id,
                  ...(focus === undefined ? {} : { focus }),
                }),
              );
              if (owner.lastContext === payload)
                return JSON.stringify({
                  source: 'GEA_PAGE',
                  availability: 'unchanged',
                  page: owner.page.label,
                  unchanged: true,
                });
              owner.lastContext = payload;
              return payload;
            },
          }),
        ),
      ),
    );
  }
  registerBusinessPage(
    page: BusinessPage,
    authorize: AuthorizeBusinessPage,
    view?: AuthorizePageView,
  ): () => void {
    if (this.declarations.has(page.id)) throw Error('BUSINESS_PAGE_ALREADY_REGISTERED');
    const declaration = { page, authorize, view };
    this.declarations.set(page.id, declaration);
    return () => {
      if (this.declarations.get(page.id) !== declaration) return;
      this.declarations.delete(page.id);
      for (const view of this.views.values()) if (view.page === page) view.close();
      for (const owner of Array.from(this.owners.values()))
        if (owner.page.id === page.id) this.close(owner.token);
    };
  }
  private async openView(pageId: string, scope: unknown, signal: AbortSignal) {
    const declaration = this.declarations.get(pageId);
    if (
      !declaration?.view ||
      declaration.page.kind !== 'html' ||
      typeof scope !== 'string' ||
      !scope
    )
      throw Error('PAGE_VIEW_NOT_ALLOWED');
    const grant = await declaration.view(scope, signal);
    signal.throwIfAborted();
    grant.signal.throwIfAborted();
    if (this.declarations.get(pageId) !== declaration) throw Error('BUSINESS_PAGE_RELEASED');
    const owner = randomUUID();
    const controller = new AbortController();
    const close = () => {
      this.views.delete(owner);
      grant.signal.removeEventListener('abort', close);
      controller.abort();
    };
    this.views.set(owner, {
      page: declaration.page,
      grant: { ...grant, signal: AbortSignal.any([grant.signal, controller.signal]) },
      close,
    });
    grant.signal.addEventListener('abort', close, { once: true });
    return { owner };
  }
  private viewFor(token: unknown) {
    const view = typeof token === 'string' ? this.views.get(token) : undefined;
    if (!view || view.grant.signal.aborted) throw Error('PAGE_VIEW_RELEASED');
    return view;
  }
  requestContext(token: string): { sessionId: string; signal: AbortSignal } {
    const owner = this.assert(token);
    return {
      sessionId: owner.session,
      signal: AbortSignal.any([owner.controller.signal, owner.grant.signal]),
    };
  }
  private ownerFor(session: string) {
    return Array.from(this.owners.values()).find((owner) => owner.session === session);
  }
  private assert(token: unknown): OwnedPage {
    const owner = typeof token === 'string' ? this.owners.get(token) : undefined;
    if (!owner || owner.controller.signal.aborted || owner.grant.signal.aborted)
      throw Error('PAGE_OWNER_RELEASED');
    return owner;
  }
  private close(token: string): void {
    const owner = this.owners.get(token);
    if (!owner) return;
    this.owners.delete(token);
    owner.off();
    owner.controller.abort();
    this.tools.dispose(owner.session);
    this.bridge.reset(owner.session);
    if (owner.htmlLease) this.html.close(owner.htmlLease);

    owner.grant.release();
  }
  private async open(
    pageId: string,
    sessionId: string,
    resourceId: string,
    signal: AbortSignal,
    viewToken?: unknown,
  ) {
    const declaration = this.declarations.get(pageId);
    if (!declaration || resourceId !== declaration.page.resourceId)
      throw Error('PAGE_RESOURCE_NOT_ALLOWED');
    if (!/^session-[0-9a-f-]{36}$/.test(sessionId)) throw Error('PAGE_AGENT_MISSING');
    const view = viewToken === undefined ? undefined : this.viewFor(viewToken);
    if (view && view.page !== declaration.page) throw Error('PAGE_VIEW_MISMATCH');
    if (view) {
      if (view.session && view.session !== sessionId) throw Error('PAGE_VIEW_SESSION_MISMATCH');
      view.session = sessionId;
      signal = AbortSignal.any([signal, view.grant.signal]);
    }
    this.opening.get(sessionId)?.abort();
    const transition = new AbortController();
    this.opening.set(sessionId, transition);
    for (const old of Array.from(this.owners.values()))
      if (old.session === sessionId) this.close(old.token);
    signal = AbortSignal.any([signal, transition.signal]);
    let grant: PageBusinessGrant;
    try {
      signal.throwIfAborted();
      const resolved = await this.ctx.sessionController.resolveAgent(sessionId as SessionId);
      signal.throwIfAborted();
      if (this.declarations.get(pageId) !== declaration) throw Error('BUSINESS_PAGE_RELEASED');
      if ('error' in resolved) throw resolved.error;
      grant = await declaration.authorize(sessionId, resourceId, signal, view?.grant);
    } finally {
      if (this.opening.get(sessionId) === transition) this.opening.delete(sessionId);
    }

    try {
      signal.throwIfAborted();
      grant.signal.throwIfAborted();
      if (view && view.grant.referenceScope !== grant.referenceScope)
        throw Error('PAGE_VIEW_MISMATCH');
      if (this.declarations.get(pageId) !== declaration) throw Error('BUSINESS_PAGE_RELEASED');
    } catch (error) {
      grant.release();
      throw error;
    }
    for (const old of Array.from(this.owners.values()))
      if (old.session === sessionId) this.close(old.token);
    const token = randomUUID(),
      controller = new AbortController();
    const owner: OwnedPage = {
      token,
      page: declaration.page,
      session: sessionId,
      grant,
      controller,
      off: () => {},
    };
    if (owner.page.kind === 'html')
      owner.htmlLease = this.html.open(owner.page.id, sessionId, token);
    this.owners.set(token, owner);
    const revoke = () => this.close(token);
    grant.signal.addEventListener('abort', revoke, { once: true });
    owner.off = () => grant.signal.removeEventListener('abort', revoke);
    if (grant.signal.aborted) {
      this.close(token);
      throw Error('PAGE_IDENTITY_CHANGED');
    }
    return { owner: token, binding: owner.page.catalog };
  }
  private async fetchOperation(request: Request): Promise<Response> {
    try {
      const input = await request.json();
      assertPageRequestSize(input, () => this.assert(input.owner));
      if (input.operation === 'open-view')
        return Response.json(await this.openView(input.pageId, input.scope, request.signal));
      if (input.operation === 'close-view') {
        this.views.get(input.owner)?.close();
        return Response.json({ closed: true });
      }
      if (input.operation === 'read-view') {
        const { grant } = this.viewFor(input.owner);
        const signal = AbortSignal.any([request.signal, grant.signal]);
        signal.throwIfAborted();
        const value = await grant.read(input.method, input.parameters, signal);
        signal.throwIfAborted();
        return Response.json(value, { headers: { 'cache-control': 'no-store' } });
      }
      if (input.operation === 'open')
        return Response.json(
          await this.open(
            input.pageId,
            input.sessionId,
            input.resourceId,
            request.signal,
            input.viewOwner,
          ),
        );
      if (input.operation === 'close') {
        if (typeof input.owner === 'string') this.close(input.owner);
        return Response.json({ closed: true });
      }
      const owner = this.assert(input.owner),
        signal = AbortSignal.any([request.signal, owner.controller.signal, owner.grant.signal]);
      let value: unknown;
      switch (input.operation) {
        case 'access':
          value = owner.grant.access;
          break;
        case 'sql':
          if (!owner.grant.readSql) throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.readSql(input.parameters, signal);
          break;
        case 'insight':
          if (!owner.grant.insight || !owner.grant.allowsEffect('view'))
            throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.insight(input.parameters, signal);
          break;
        case 'branch-storage':
          if (!owner.grant.branchStorage) throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.branchStorage(input.parameters, signal);
          break;
        case 'sap-freeze-status':
          if (!owner.grant.sapFreezeStatus || !owner.grant.allowsEffect('view'))
            throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.sapFreezeStatus(input.parameters, signal);
          break;
        case 'sap-freeze-change':
          if (!owner.grant.changeSapFreezeStatus || !owner.grant.allowsEffect('view'))
            throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.changeSapFreezeStatus(input.parameters, signal);
          break;
        case 'branch-dms':
          if (!owner.grant.branchDms) throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.branchDms(input.parameters, signal);
          break;
        case 'workspace':
          if (!owner.grant.workspace) throw Error('METHOD_NOT_ALLOWED');
          value = await owner.grant.workspace(input.parameters, signal);
          break;
        case 'context': {
          if (
            input.parameters !== null &&
            (!input.parameters ||
              typeof input.parameters !== 'object' ||
              Array.isArray(input.parameters))
          )
            throw Error('INVALID_PAGE_CONTEXT');
          if (JSON.stringify(input.parameters).length > 100000)
            throw Error('PAGE_CONTEXT_TOO_LARGE');
          if (owner.htmlLease) this.html.syncContext(owner.htmlLease, input.parameters);
          if (input.parameters !== null) owner.grant.observe?.(input.parameters);
          value = { synced: true };
          break;
        }
        case 'register': {
          if (!owner.htmlLease) throw Error('ACTION_NOT_ALLOWED');
          this.html.registerAction(
            owner.htmlLease,
            input.parameters?.name,
            input.parameters?.description,
          );
          value = { registered: true };
          break;
        }
        case 'events':
          if (!owner.htmlLease) throw Error('HTML_PAGE_REQUIRED');
          value = this.html.consume(owner.htmlLease);
          owner.grant.heartbeat?.();
          break;
        case 'reply':
          if (!owner.htmlLease) throw Error('HTML_PAGE_REQUIRED');
          this.html.reply(owner.htmlLease, input.parameters);
          value = { received: true };
          break;
        case 'catalog': {
          const parameters = input.parameters;
          if (parameters?.pageSource !== 'self-report')
            throw Error('UNSUPPORTED_PAGE_CATALOG_SOURCE');
          const catalog =
            owner.page.kind === 'html'
              ? htmlPageCatalog({
                  ...owner.page.catalog,
                  label: owner.page.label,
                  elements: parameters.catalog?.elements,
                })
              : parameters.catalog;
          if (catalog !== null && catalog !== undefined) {
            const { surface, tool } = owner.page.catalog;
            if (catalog.surface !== surface || catalog.tool !== tool)
              throw Error('PAGE_CATALOG_OWNER_MISMATCH');
          }
          this.tools.declare(owner.session, catalog);
          value = { events: this.bridge.pull(owner.session, parameters.toolMessages) };
          break;
        }
        default:
          throw Error('PAGE_OPERATION_NOT_ALLOWED');
      }
      signal.throwIfAborted();
      return Response.json(value, { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Response.json(
        { error: message },
        {
          status: message === 'PAGE_AGENT_NOT_READY' ? 503 : 400,
          headers: {
            'cache-control': 'no-store',
            ...(message === 'PAGE_AGENT_NOT_READY'
              ? { 'X-Workbench-Connection-Error': message }
              : {}),
          },
        },
      );
    }
  }
}
