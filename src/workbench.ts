import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { PageIdentitySnapshot, WorkbenchFramePage } from './frame.ts';
import { isBusinessViewPage, validHtmlViewState, type HtmlViewState } from './html-view-state.ts';
import { mergeMpsSessionDrafts, type MpsLocalState } from './mps-local-draft.ts';

export interface WorkbenchPage {
  readonly id: MainPanelId;
  readonly label?: string | (() => string);
}
export interface AgentWorkbench {
  register(page: WorkbenchPage): () => void;

  startAgent(preset: string): Promise<void>;
  openAgentSession(session: NativeAgentSession): Promise<void>;

  open(id: MainPanelId): Promise<boolean>;

  registerFrame(page: WorkbenchFramePage): () => void;
}
export interface NativeAgentSession {
  sessionId: string;
  preset: string;
  cwd: string;
  draft: string;
}
export interface DocumentSession {
  readonly sessionId: SessionId;
  readonly preset: string | null;
  readonly ownerScope: string | null;
  readonly cwd?: string;

  readonly workspaceId?: string;
  readonly subject?: string | null;
}
export interface WorkbenchSnapshot {
  readonly historyPage?: MainPanelId;
  readonly pages: readonly WorkbenchPage[];
  readonly visitedDocuments: readonly WorkbenchFramePage[];
  readonly selectedDocument?: WorkbenchFramePage;
  readonly selection?: DocumentSession;

  readonly restoredWithoutSession?: boolean;
}
export interface WorkbenchPorts {
  workspaceForSession?(sessionId: string): string | undefined;
  panel(id: MainPanelId): void;
  startAgent?(preset: string, navigation?: AbortSignal): Promise<void>;
  openAgentSession?(session: NativeAgentSession): Promise<void>;
  hasPanel?(id: MainPanelId): boolean;
  document?(sessionId?: SessionId): void;
}

export interface WorkbenchPresentation {
  version: 2;
  page?: MainPanelId;
  selections: Array<DocumentSession & { page: MainPanelId; active: boolean }>;
  mpsSelections?: Array<[string, string]>;
  views: Array<{ page: MainPanelId; scope: string; state: HtmlViewState }>;
}
export interface WorkbenchPresentationMemory {
  getSnapshot(): unknown;
  set(value: WorkbenchPresentation): void;
}
export const WORKBENCH_PRESENTATION_KEY = 'agent-workbench.presentation.v2';

export function mpsAccountViewKey(page: string, scope: string | undefined): string | undefined {
  if (page !== 'plan-category-production' || !scope?.startsWith('["')) return;
  try {
    const pair: unknown = JSON.parse(scope);
    if (
      Array.isArray(pair) &&
      pair.length === 2 &&
      pair.every((part) => typeof part === 'string' && part.length > 0)
    )
      return JSON.stringify([pair[0]]);
  } catch {
    return undefined;
  }
}

export function mpsViewDrafts(view: HtmlViewState | undefined): MpsLocalState | undefined {
  return view && 'localDrafts' in view ? view.localDrafts : undefined;
}

function presentation(value: unknown): WorkbenchPresentation | undefined {
  const state = value as WorkbenchPresentation | null;
  const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
  if (
    !state ||
    state.version !== 2 ||
    (state.page !== undefined && !text(state.page)) ||
    !Array.isArray(state.selections) ||
    !Array.isArray(state.views)
  )
    return;
  if (
    state.selections.some(
      (item) =>
        !item ||
        !text(item.page) ||
        typeof item.sessionId !== 'string' ||
        !/^session-[0-9a-f-]{36}$/.test(item.sessionId) ||
        (item.preset !== null && !text(item.preset)) ||
        (item.ownerScope !== null && !text(item.ownerScope)) ||
        (item.cwd !== undefined && !text(item.cwd)) ||
        (item.workspaceId !== undefined && !text(item.workspaceId)) ||
        (item.subject !== undefined && item.subject !== null && !text(item.subject)) ||
        typeof item.active !== 'boolean',
    )
  )
    return;
  if (
    state.views.some(
      (item) =>
        !item ||
        !text(item.page) ||
        !text(item.scope) ||
        !validHtmlViewState(item.page, item.state),
    )
  )
    return;
  return state;
}

export class WorkbenchController implements AgentWorkbench {
  private readonly pages = new Map<MainPanelId, WorkbenchPage>();
  private readonly documents = new Map<MainPanelId, WorkbenchFramePage>();
  private readonly associations = new Map<MainPanelId, Map<SessionId, DocumentSession>>();
  private readonly activeSessions = new Map<MainPanelId, SessionId>();
  private rememberedPage: MainPanelId | undefined;
  private readonly mpsSelections = new Map<string, string>();
  private readonly htmlViews = new Map<MainPanelId, Map<string, HtmlViewState>>();
  private selectedDocument: WorkbenchFramePage | undefined;
  private restoredWithoutSession = false;
  private readonly visited = new Set<MainPanelId>();
  private snapshot: WorkbenchSnapshot = { pages: [], visitedDocuments: [] };
  private disposed = false;
  private readonly listeners = new Set<() => void>();
  private readonly historyListeners = new Set<() => void>();
  private historyPage: MainPanelId | undefined;
  private historySelection?: {
    sessionId: SessionId;
    expected: Pick<DocumentSession, 'preset' | 'cwd'>;
  };
  private historyIntent?: { page: MainPanelId | undefined; controller: AbortController };
  constructor(
    private readonly ports: WorkbenchPorts,
    private readonly memory?: WorkbenchPresentationMemory,
  ) {
    const saved = presentation(memory?.getSnapshot());
    if (!saved) return;
    if (Array.isArray(saved.mpsSelections)) {
      for (const item of saved.mpsSelections) {
        if (
          Array.isArray(item) &&
          item.length === 2 &&
          item.every((id) => typeof id === 'string' && id.length)
        )
          this.mpsSelections.set(item[0], item[1]);
      }
    }
    this.rememberedPage = saved.page;
    for (const {
      page,
      active,
      sessionId,
      preset,
      ownerScope,
      cwd,
      subject,
      workspaceId,
    } of saved.selections) {
      let selections = this.associations.get(page);
      if (!selections) {
        selections = new Map();
        this.associations.set(page, selections);
      }
      selections.set(sessionId, {
        ...(workspaceId ? { workspaceId } : {}),
        sessionId,
        preset,
        ownerScope,
        ...(cwd ? { cwd } : {}),
        ...(subject === undefined ? {} : { subject }),
      });
      if (active) this.activeSessions.set(page, sessionId);
    }
    for (const { page, scope, state } of saved.views) {
      let values = this.htmlViews.get(page);
      if (!values) {
        values = new Map();
        this.htmlViews.set(page, values);
      }
      values.set(scope, structuredClone(state));
    }
  }
  register(page: WorkbenchPage): () => void {
    if (this.disposed) throw Error('WORKBENCH_DISPOSED');
    if (this.pages.has(page.id)) throw Error(`Duplicate workbench page: ${page.id}`);
    this.pages.set(page.id, page);
    this.changed();
    return () => {
      if (this.pages.get(page.id) !== page) return;
      if (this.historyIntent?.page === page.id) this.cancelHistory();
      this.pages.delete(page.id);
      this.documents.delete(page.id);
      this.visited.delete(page.id);
      this.associations.delete(page.id);
      this.activeSessions.delete(page.id);
      const localDrafts =
        page.id === 'plan-category-production'
          ? [...(this.htmlViews.get(page.id) ?? [])].flatMap(([scope, view]) => {
              const drafts = mpsViewDrafts(view);
              return drafts ? ([[scope, { version: 1, localDrafts: drafts }]] as const) : [];
            })
          : [];
      if (localDrafts.length) this.htmlViews.set(page.id, new Map(localDrafts));
      else this.htmlViews.delete(page.id);
      if (this.selectedDocument?.id === page.id) {
        this.selectedDocument = undefined;
        this.restoredWithoutSession = false;
      }
      if (this.rememberedPage === page.id) this.rememberedPage = undefined;
      this.changed();
    };
  }
  async startAgent(preset: string, navigation?: AbortSignal): Promise<void> {
    if (this.disposed) throw Error('WORKBENCH_DISPOSED');
    if (!this.ports.startAgent) throw Error('WORKBENCH_AGENT_UNAVAILABLE');
    await this.ports.startAgent(preset, navigation);
  }
  async openAgentSession(session: NativeAgentSession): Promise<void> {
    if (this.disposed) throw Error('WORKBENCH_DISPOSED');
    if (!this.ports.openAgentSession) throw Error('WORKBENCH_AGENT_UNAVAILABLE');
    await this.ports.openAgentSession(session);
  }
  private readAccount?: () => PageIdentitySnapshot | undefined;
  observeAccount(read: () => PageIdentitySnapshot | undefined) {
    this.readAccount = read;
  }
  async open(id: MainPanelId): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.pages.has(id) && !this.ports.hasPanel?.(id))
      throw Error(`Unknown workbench page: ${id}`);
    this.cancelHistory();
    const document = this.documents.get(id);
    if (document) {
      const selection = this.currentSelection(id);
      let destination = selection?.sessionId;
      if (document.resourceId && selection) {
        if (this.readAccount) {
          const identity = this.readAccount();
          if (
            identity?.state !== 'confirmed' ||
            identity.error ||
            !identity.status?.authenticated ||
            identity.pagesReady === false ||
            !identity.subject ||
            !identity.scope
          )
            return false;
          if (identity.subject !== selection.subject) this.reconcileBusinessIdentity(identity);
          if (identity.subject !== selection.subject || identity.scope !== selection.ownerScope)
            destination = undefined;
        }
        if (destination) this.verifyWorkspace(destination, selection.workspaceId);
      }
      this.selectedDocument = document;
      this.restoredWithoutSession = false;
      this.rememberedPage = undefined;
      this.visited.add(id);
      this.changed();
      this.ports.document!(destination);
    } else {
      this.leaveDocument();
      this.ports.panel(id);
    }
    return true;
  }
  registerFrame(page: WorkbenchFramePage): () => void {
    if (!this.ports.document) throw Error('WORKBENCH_DOCUMENT_UNAVAILABLE');
    const unregister = this.register(page);
    this.documents.set(page.id, page);

    if (this.rememberedPage === page.id && !this.associations.has(page.id)) {
      this.selectedDocument = page;
      this.restoredWithoutSession = true;
      this.rememberedPage = undefined;
      this.visited.add(page.id);
    }
    this.changed();
    return unregister;
  }
  associateSession(page: MainPanelId, selection: DocumentSession): void {
    if (!this.documents.has(page)) throw Error(`Unknown workbench Document: ${page}`);
    let selections = this.associations.get(page);
    if (!selections) {
      selections = new Map();
      this.associations.set(page, selections);
    }
    const workspaceId = this.workspaceForSession(selection.sessionId);
    selections.delete(selection.sessionId);
    selections.set(selection.sessionId, workspaceId ? { ...selection, workspaceId } : selection);
    this.activeSessions.set(page, selection.sessionId);
    if (this.selectedDocument?.id === page) this.restoredWithoutSession = false;
    this.changed();
  }

  selectionFor(
    page: MainPanelId,
    preset: string | null,
    ownerScope: string | null,
    cwd?: string,
    workspaceId?: string,
  ): DocumentSession | undefined {
    return [...(this.associations.get(page)?.values() ?? [])]
      .reverse()
      .find(
        (item) =>
          item.preset === preset &&
          item.ownerScope === ownerScope &&
          (cwd === undefined || item.cwd === cwd) &&
          (!workspaceId ||
            !this.ports.workspaceForSession ||
            ((!item.workspaceId || item.workspaceId === workspaceId) &&
              this.workspaceForSession(item.sessionId) === workspaceId)),
      );
  }
  businessResource(page: MainPanelId) {
    return this.documents.get(page)?.resourceId;
  }
  verifyWorkspace(id: SessionId, expected?: string): string | undefined {
    const actual = this.workspaceForSession(id);
    if ((this.ports.workspaceForSession && !actual) || (expected && expected !== actual))
      throw Error('PAGE_SESSION_WORKSPACE_MISMATCH');
    return actual;
  }
  historyHint(page: MainPanelId, id: SessionId, identity?: PageIdentitySnapshot) {
    const current = this.currentSelection(page);
    const saved = this.associations.get(page)?.get(id);
    if (
      !current ||
      !saved ||
      identity?.state !== 'confirmed' ||
      identity.error ||
      !identity.status?.authenticated ||
      identity.pagesReady === false ||
      !identity.scope ||
      !identity.subject ||
      identity.subject !== current.subject ||
      current.ownerScope !== identity.scope ||
      identity.subject !== saved.subject ||
      current.cwd !== saved.cwd
    )
      return;
    const owner = this.workspaceForSession(current.sessionId);
    if (
      this.ports.workspaceForSession &&
      (!owner ||
        (current.workspaceId && current.workspaceId !== owner) ||
        (saved.workspaceId && saved.workspaceId !== owner) ||
        this.workspaceForSession(id) !== owner)
    )
      return;
    return saved;
  }
  belongsToOtherAccount(id: SessionId, subject: string | null | undefined): boolean {
    for (const selections of this.associations.values()) {
      const owner = selections.get(id)?.subject;
      if (owner && owner !== subject) return true;
    }
    return false;
  }
  isBusinessSession(id: SessionId | undefined): boolean {
    if (!id) return false;
    for (const [page, selections] of this.associations) {
      if (!this.documents.get(page)?.resourceId) continue;
      if (selections.has(id)) return true;
    }
    return false;
  }
  sessionForPage(page: MainPanelId): DocumentSession | undefined {
    return this.currentSelection(page);
  }
  private currentSelection(page: MainPanelId): DocumentSession | undefined {
    if (!this.activeSessions.has(page)) return undefined;
    return this.associations.get(page)?.get(this.activeSessions.get(page)!);
  }
  recoveryTarget(): (DocumentSession & { page: MainPanelId; resourceId?: string }) | undefined {
    const page = this.rememberedPage;
    const selection = page && this.documents.has(page) ? this.currentSelection(page) : undefined;
    const resourceId = page && this.documents.get(page)?.resourceId;
    return selection && page
      ? { page, ...selection, ...(resourceId ? { resourceId } : {}) }
      : undefined;
  }
  forgetSession(page: MainPanelId): void {
    this.associations.delete(page);
    this.activeSessions.delete(page);
    this.changed();
  }

  reconcileBusinessIdentity(identity: PageIdentitySnapshot): void {
    const pending = this.historyIntent?.page;
    if (pending && this.businessResource(pending)) {
      const source = this.currentSelection(pending);
      if (
        !source ||
        identity.state !== 'confirmed' ||
        identity.error ||
        !identity.status?.authenticated ||
        identity.pagesReady === false ||
        !identity.subject ||
        identity.subject !== source.subject ||
        identity.scope !== source.ownerScope
      )
        this.cancelHistory();
    }
    if (identity.state !== 'confirmed' || identity.error) return;
    const subject = identity.status?.authenticated ? identity.subject : undefined;
    let changed = false;
    for (const [page, selections] of this.associations) {
      if (!this.documents.get(page)?.resourceId) continue;
      for (const [id, selection] of selections) {
        if (subject && selection.subject === subject) continue;
        const active = this.activeSessions.get(page) === id;
        if (active) this.activeSessions.delete(page);
        if (selection.subject && selection.workspaceId) {
          if (!active && selection.ownerScope === null) continue;
          selections.set(id, { ...selection, ownerScope: null });
        } else selections.delete(id);
        changed = true;
      }
      if (!selections.size) this.associations.delete(page);
    }
    if (changed) this.changed();
  }
  workspaceForSession(id: string): string | undefined {
    return this.ports.workspaceForSession?.(id);
  }
  private mpsWorkspace(account: string, scope: string): string | undefined {
    const workspace = this.workspaceForSession(JSON.parse(scope)[1]);
    return workspace ? JSON.stringify([account, workspace]) : undefined;
  }
  readHtmlViewState(page: string, scope?: string): HtmlViewState | undefined {
    if (!this.documents.has(page as MainPanelId)) return undefined;
    if (isBusinessViewPage(page) && !scope) return undefined;
    const values = this.htmlViews.get(page as MainPanelId);
    const value = values?.get(isBusinessViewPage(page) ? scope! : 'static');
    const account = mpsAccountViewKey(page, scope);
    if (account && values) {
      const localDrafts =
        mpsViewDrafts(values.get(account)) ??
        mergeMpsSessionDrafts(
          [scope!, ...[...values.keys()].reverse().filter((key) => key !== scope)]
            .filter((key) => mpsAccountViewKey(page, key) === account)
            .flatMap((key) => mpsViewDrafts(values.get(key)) ?? []),
        );
      if (localDrafts) {
        const key = this.mpsWorkspace(account, scope!);
        if (!this.ports.workspaceForSession)
          return structuredClone({ ...(value ?? { version: 1 }), localDrafts });
        if (!key) return undefined;
        const selected = this.mpsSelections.get(key);
        const current = localDrafts.drafts.find((draft) => draft.id === selected);
        return structuredClone({
          ...(value ?? { version: 1 }),
          workspaceDraft: current?.id ?? null,
          localDrafts: current ? { ...localDrafts, selected: current.id } : localDrafts,
        });
      }
    }
    return value === undefined ? undefined : structuredClone(value);
  }
  saveHtmlViewState(
    page: string,
    scope: string | undefined,
    value: unknown,
    restoring = false,
  ): void {
    if (this.disposed || !this.documents.has(page as MainPanelId))
      throw Error('HTML_DOCUMENT_UNREGISTERED');
    if (isBusinessViewPage(page) && !scope) throw Error('HTML_VIEW_SCOPE_REQUIRED');
    if (!validHtmlViewState(page, value)) throw Error('INVALID_HTML_VIEW_STATE');
    let values = this.htmlViews.get(page as MainPanelId);
    if (!values) {
      values = new Map();
      this.htmlViews.set(page as MainPanelId, values);
    }
    const account = mpsAccountViewKey(page, scope);
    const previous = account ? new Map(values) : undefined;
    if (account && 'localDrafts' in value && value.localDrafts) {
      const key = this.mpsWorkspace(account, scope!);
      if (this.ports.workspaceForSession && !key) throw Error('MPS_WORKSPACE_UNAVAILABLE');
      if (key && !restoring && value.workspaceDraft !== null)
        this.mpsSelections.set(key, value.localDrafts.selected);
      if (!values.has(account)) {
        for (const [key, state] of values) {
          if (mpsAccountViewKey(page, key) !== account || !('localDrafts' in state)) continue;
          const { localDrafts: _legacy, ...view } = state;
          values.set(key, view);
        }
      }
      const { localDrafts, workspaceDraft: _workspaceDraft, ...view } = value;
      values.set(account, { version: 1, localDrafts: structuredClone(localDrafts) });
      values.set(scope!, structuredClone(view));
    } else {
      values.set(isBusinessViewPage(page) ? scope! : 'static', structuredClone(value));
    }
    try {
      this.persist();
    } catch (error) {
      if (previous) {
        values.clear();
        for (const [key, state] of previous) values.set(key, state);
      }
      throw error;
    }
  }
  leaveDocument(): void {
    this.restoredWithoutSession = false;
    this.cancelHistory();
    this.rememberedPage = undefined;
    if (!this.selectedDocument) {
      this.changed();
      return;
    }
    this.selectedDocument = undefined;
    this.changed();
  }
  getSnapshot = (): WorkbenchSnapshot => this.snapshot;
  label(id: MainPanelId): string {
    const label = this.pages.get(id)?.label;
    return typeof label === 'function' ? label() : (label ?? id);
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  showHistory(page?: MainPanelId): void {
    this.rememberedPage = undefined;
    this.historyIntent?.controller.abort();
    this.historyIntent = { page, controller: new AbortController() };
    this.historySelection = undefined;
    this.historyPage = page;
    this.changed();
    for (const listener of this.historyListeners) listener();
  }

  selectHistorySession(
    page: MainPanelId,
    sessionId: SessionId,
    expected: Pick<DocumentSession, 'preset' | 'cwd'>,
  ): void {
    if (
      this.historyPage !== page ||
      !this.historyIntent ||
      this.historyIntent.controller.signal.aborted
    )
      throw Error('PAGE_HISTORY_CANCELLED');
    this.historySelection = { sessionId, expected };
  }
  takeHistoryTarget(
    sessionId?: SessionId,
  ):
    | { page: MainPanelId; expected?: Pick<DocumentSession, 'preset' | 'cwd'>; signal: AbortSignal }
    | undefined {
    if (!this.historyPage) return undefined;
    const page = this.historyPage,
      selection = this.historySelection,
      controller = this.historyIntent?.controller;
    this.historyPage = undefined;
    this.historySelection = undefined;
    this.changed();
    if (
      !page ||
      !controller ||
      controller.signal.aborted ||
      (selection && selection.sessionId !== sessionId)
    )
      return undefined;
    return {
      page,
      signal: controller.signal,
      ...(selection ? { expected: selection.expected } : {}),
    };
  }

  async completeHistory(target: { page: MainPanelId; signal: AbortSignal }): Promise<boolean> {
    target.signal.throwIfAborted();
    if (this.historyIntent?.controller.signal !== target.signal)
      throw Error('PAGE_HISTORY_CANCELLED');

    this.historyIntent = undefined;
    return this.open(target.page);
  }
  cancelHistory(): void {
    const changed = this.historyPage !== undefined;
    this.historyIntent?.controller.abort();
    this.historyIntent = undefined;
    this.historyPage = undefined;
    this.historySelection = undefined;
    if (changed) this.changed();
  }
  subscribeHistory(listener: () => void): () => void {
    this.historyListeners.add(listener);
    return () => {
      this.historyListeners.delete(listener);
    };
  }
  private changed(): void {
    this.snapshot = {
      ...(this.historyPage ? { historyPage: this.historyPage } : {}),
      pages: [...this.pages.values()],
      visitedDocuments: [...this.visited].map((id) => this.documents.get(id)!),
      selectedDocument: this.selectedDocument,
      ...(this.restoredWithoutSession ? { restoredWithoutSession: true } : {}),
      selection: this.selectedDocument
        ? this.currentSelection(this.selectedDocument.id)
        : undefined,
    };
    if (!this.disposed) this.persist();
    for (const listener of this.listeners) listener();
  }
  private persist(): void {
    this.memory?.set({
      version: 2,
      ...(this.selectedDocument?.id || this.rememberedPage
        ? { page: this.selectedDocument?.id ?? this.rememberedPage }
        : {}),
      selections: [...this.associations].flatMap(([page, values]) =>
        [...values.values()].map((selection) => ({
          page,
          ...selection,
          active: this.activeSessions.get(page) === selection.sessionId,
        })),
      ),
      ...(this.mpsSelections.size ? { mpsSelections: [...this.mpsSelections] } : {}),
      views: [...this.htmlViews].flatMap(([page, values]) =>
        [...values].map(([scope, state]) => ({ page, scope, state })),
      ),
    });
  }
  dispose(): void {
    this.historyIntent?.controller.abort();
    this.historyIntent = undefined;
    this.historyPage = undefined;
    this.historySelection = undefined;
    this.disposed = true;
    this.pages.clear();
    this.documents.clear();
    this.readAccount = undefined;
    this.associations.clear();
    this.activeSessions.clear();
    this.htmlViews.clear();
    this.mpsSelections.clear();
    this.visited.clear();
    this.selectedDocument = undefined;
    this.restoredWithoutSession = false;
    this.rememberedPage = undefined;
    this.changed();
  }
}

export type {
  BusinessNavigation,
  BusinessNavigationAgent,
  BusinessNavigationDomain,
  BusinessNavigationDomains,
  BusinessNavigationCatalog,
} from './company/business-navigation.ts';
