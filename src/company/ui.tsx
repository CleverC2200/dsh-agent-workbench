import type { ConnectionReporter } from '../page-connection-log.ts';
import { mountMenuAgentSelection } from './agent-menu-selection.tsx';
import { PageUnsentHistory } from './unsent-history.tsx';
import { createConversationStarter } from './new-conversation.ts';
import {
  createPageSessionNavigation,
  type PageSessionRestore,
} from '../page-session-coordination.ts';
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { SidebarSectionInjected } from '@deepseek-ai/dsh-client-ui-sidebar/client';
import { createScrollHandoff } from '@deepseek-ai/dsh-client-ui-sidebar/src/client/scroll-handoff.ts';
import type { Context } from '@deepseek-ai/cordis';
import {
  IconPanelLeftOutlineRegular,
  IconNewChatOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {
  PropsRuntime,
  PropsRenderSlots,
  PropsRenderFactories,
  SessionProviderComponent,
} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { WorkbenchFramePage } from '../frame.ts';
import type { WorkbenchController } from '../workbench.ts';
import type { BusinessAccount } from './account.ts';
import { MessageCenterButton, SidebarMessages } from './sidebar-messages.tsx';
import { LoginDialog } from './login-dialog.tsx';
import { zh, en, type CopyKey } from './locales.ts';
import { resolveBusinessMenu, localPrototypeMenu } from './navigation.ts';
import { BusinessDomainIcon } from './business-domain-icons.tsx';
import type { BusinessNavigation, BusinessNavigationCatalog } from './business-navigation.ts';
import { AgentWelcome, GeaHomeHero, NavIcon, Chevron } from './formal-components.tsx';
import * as prompts from './conversation-prompts.ts';
import brandLogo from './brand-logo.png';
import css from './shell.css';
import layoutCss from './layout.css';
import loginCss from './login.css';
import passwordLoginCss from './password-login.css';
import qrLoginCss from './qr-login.css';
import staticControlsCss from './formal-static-controls.css';

const INBOX = 'gea-inbox' as MainPanelId;
const agents: Record<string, prompts.ConversationPromptConfig> = {
  'gea-proof': prompts.approvalConversation,
  'gea-regional-plan': prompts.regionalPlanConversation,
  'plan-region-category': prompts.categoryPlanConversation,
  'plan-category-production': prompts.mpsPlanConversation,
  'gea-inbox': prompts.inboxConversation,
  'inventory-dealer': prompts.inventoryConversation,
  'inventory-apsdemand': prompts.demandOpsConversation,
  'inventory-apsdelivery': prompts.deliveryOpsConversation,
  'inventory-aqkc': prompts.safetyStockConversation,
  'inventory-fc': prompts.branchStockConversation,
  'inventory-personal': prompts.inventoryWorkbenchConversation,
  'inventory-qll': prompts.fullChainStockConversation,
  'inventory-apsplan': prompts.supplyCoordinationConversation,
  'inventory-customer': prompts.customerStockConversation,
  'inventory-orderworkbench': prompts.orderManagementConversation,
  'inventory-orderfulfillment': prompts.orderFulfillmentConversation,
};
const unavailableAccount = {
  state: 'unknown',
  scope: null,
  subject: null,
  status: null,
  error: undefined as string | undefined,
};
const noSubscribe = () => () => {};
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    companyWorkbench: CopyKey;
  }
  interface SlotMap {
    'agent-workbench.documents': { kind: 'single'; scope: 'root' };
    'gea.home.personalization': { kind: 'list'; scope: 'root' };
    'gea.account.actions': { kind: 'list'; scope: 'root'; owner: { onSelect: () => void } };
    'agent-workbench.main-session-observer': {
      kind: 'single';
      scope: 'session-maybe';
      owner: { observe: (id: SessionId | undefined) => (() => void) | undefined };
    };
  }
}

export function CompanyWelcome({
  page,
  onFill,
  language = 'zh',
  children,
}: {
  page?: string;
  onFill?: (text: string) => void;
  language?: string;
  children?: React.ReactNode;
}) {
  const agent = page ? (agents[page] ?? prompts.homeConversation) : undefined;
  const copy = language === 'en' ? en : zh;
  return agent ? (
    <AgentWelcome agent={agent} onFill={(prompt) => onFill?.(prompt)}>
      {children}
    </AgentWelcome>
  ) : (
    <GeaHomeHero
      copy={{
        label: copy.geaBusiness,
        eyebrow: copy.homeEyebrow,
        title: copy.homeTitle,
        description: copy.homeDescription,
      }}
    />
  );
}

export function mountCompanyUI(
  ctx: Context,
  workbench: WorkbenchController,
  restorePageSession: PageSessionRestore = async () => {},
  report?: ConnectionReporter,
): void {
  ctx.effect(() => ctx.locale.register('companyWorkbench', { zh, en }));
  const t = ctx.locale.bind('companyWorkbench');
  const conversationStarter = createConversationStarter(ctx, () => workbench.leaveDocument());
  function ConversationCreationWarning() {
    const state = useSyncExternalStore(
      conversationStarter.state.subscribe,
      conversationStarter.state.getSnapshot,
      conversationStarter.state.getSnapshot,
    );
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot().active,
      () => ctx.locale.getSnapshot().active,
    );
    return state.kind === 'failed' ? (
      <div role="alert" className="agent-workbench-ui gea-identity-warning">
        <p>
          {t('newConversationFailed')} {state.message}
        </p>
        <button type="button" onClick={() => conversationStarter.state.set({ kind: 'idle' })}>
          {t('close')}
        </button>
      </div>
    ) : null;
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'gea-conversation-creation-warning',
        locale: 'companyWorkbench',
      },
      ConversationCreationWarning,
    ),
  );
  const SidebarGeometry = React.createContext({ collapsed: false, expand: () => {} });
  ctx.effect(() => {
    const style = document.createElement('style');

    style.dataset.plugin = '@cleverc2200/dsh-agent-workbench';
    style.dataset.companyWorkbench = 'formal-508feea';
    style.textContent =
      staticControlsCss +
      '\n' +
      css +
      '\n' +
      layoutCss +
      '\n' +
      loginCss +
      '\n' +
      passwordLoginCss +
      '\n' +
      qrLoginCss;
    document.head.append(style);
    return () => style.remove();
  });
  let account: BusinessAccount | undefined;
  const welcomeKey = 'gea.welcome.presented';
  let desktopLoginPresented = false;
  try {
    desktopLoginPresented = window.sessionStorage.getItem(welcomeKey) === '1';
  } catch {
    desktopLoginPresented = false;
  }
  let businessNavigation: BusinessNavigation | undefined;
  const navigationListeners = new Set<() => void>();
  const subscribeNavigation = (listener: () => void) => {
    navigationListeners.add(listener);
    return () => {
      navigationListeners.delete(listener);
    };
  };
  ctx.inject(['businessNavigation'], (scope) => {
    businessNavigation = scope.businessNavigation;
    for (const listener of navigationListeners) listener();
    scope.effect(() => () => {
      if (businessNavigation !== scope.businessNavigation) return;
      businessNavigation = undefined;
      for (const listener of navigationListeners) listener();
    });
  });
  let menuPresets: {
    scope: string | null;
    provider: BusinessNavigation | undefined;
    ids: ReadonlySet<string>;
  } = { scope: null, provider: undefined, ids: new Set() };
  const menuListeners = new Set<() => void>();
  mountMenuAgentSelection(
    ctx,
    () => {
      const authority = useSyncExternalStore(
        subscribeAccount,
        () => account,
        () => account,
      );
      const identity = useSyncExternalStore(
        authority?.subscribe ?? noSubscribe,
        authority?.getSnapshot ?? (() => unavailableAccount),
        authority?.getSnapshot ?? (() => unavailableAccount),
      );
      const provider = useSyncExternalStore(
        subscribeNavigation,
        () => businessNavigation,
        () => businessNavigation,
      );
      const menu = useSyncExternalStore(
        (listener) => {
          menuListeners.add(listener);
          return () => {
            menuListeners.delete(listener);
          };
        },
        () => menuPresets,
        () => menuPresets,
      );
      return identity.state === 'confirmed' &&
        !identity.error &&
        identity.status?.authenticated &&
        identity.scope === menu.scope &&
        provider === menu.provider
        ? menu.ids
        : new Set<string>();
    },
    workbench,
  );
  workbench.observeAccount(() => account?.getSnapshot());
  const pageSessions = createPageSessionNavigation({
    workbench,
    restore: restorePageSession,
    report,
    identity: () => account?.getSnapshot(),
  });
  const accountListeners = new Set<() => void>();
  ctx.inject(['businessAccount'], (scope) => {
    account = scope.businessAccount;
    for (const listener of accountListeners) listener();
    scope.effect(() => () => {
      if (account === scope.businessAccount) {
        account = undefined;
        for (const listener of accountListeners) listener();
      }
    });
  });
  const subscribeAccount = (listener: () => void) => {
    accountListeners.add(listener);
    return () => {
      accountListeners.delete(listener);
    };
  };
  ctx.slots.inject('sidebar.session.row.trailing', () =>
    ctx.slots.register(
      { name: 'sidebar.session.row.trailing', id: 'workbench-account' },
      function SessionAccount({ sessionId }) {
        const authority = useSyncExternalStore(subscribeAccount, () => account);
        const identity = useSyncExternalStore(
          authority?.subscribe ?? noSubscribe,
          authority?.getSnapshot ?? (() => unavailableAccount),
        );
        useSyncExternalStore(workbench.subscribe, workbench.getSnapshot);
        return workbench.belongsToOtherAccount(sessionId, identity.subject) ? (
          <span hidden className="gea-other-account-session" />
        ) : null;
      },
    ),
  );
  function IdentityWarning() {
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot().active,
      () => ctx.locale.getSnapshot().active,
    );
    const authority = useSyncExternalStore(
      subscribeAccount,
      () => account,
      () => account,
    );
    const identity = useSyncExternalStore(
      authority?.subscribe ?? noSubscribe,
      authority?.getSnapshot ?? (() => unavailableAccount),
      authority?.getSnapshot ?? (() => unavailableAccount),
    );
    const pending = useRef<AbortController | undefined>(undefined);
    useEffect(() => () => pending.current?.abort(), [authority]);
    const retry = () => {
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      void authority?.refreshIdentity(controller.signal).catch(() => {});
    };
    return identity.error ? (
      <div
        role="alert"
        data-gea-identity-error=""
        className="agent-workbench-ui gea-identity-warning"
      >
        <span>{t('identityObservationFailed')}</span>
        <button type="button" onClick={retry}>
          {t('retry')}
        </button>
      </div>
    ) : null;
  }
  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: 'gea-identity-warning', locale: 'companyWorkbench' },
      IdentityWarning,
    ),
  );
  function Account({
    wide,
    settingsOpen,
    openSettings,
    settingsShortcut,
    renderSlot,
  }: PropsRuntime<'settings.launcher'> & PropsRenderSlots<'gea.account.actions'>) {
    const sidebar = React.useContext(SidebarGeometry);
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot().active,
      () => ctx.locale.getSnapshot().active,
    );
    const authority = useSyncExternalStore(
      subscribeAccount,
      () => account,
      () => account,
    );
    const identity = useSyncExternalStore(
      authority?.subscribe ?? noSubscribe,
      authority?.getSnapshot ?? (() => unavailableAccount),
      authority?.getSnapshot ?? (() => unavailableAccount),
    );
    const authenticated =
      identity.state === 'confirmed' &&
      identity.error === undefined &&
      identity.status?.authenticated === true;
    const user = identity.status?.authenticated ? identity.status.user : null;
    const accountLabel = identity.error
      ? t(identity.status ? 'identityUncertain' : 'identityUnavailable')
      : identity.state !== 'confirmed'
        ? t('identityPending')
        : identity.status?.loginState === 'expired'
          ? t('identityExpired')
          : identity.status?.authenticated
            ? user?.name || t('accountSignedIn')
            : t('signedOut');
    const name = user?.name ?? '',
      avatarUrl = user?.avatar ?? '';
    const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
    useEffect(() => {
      setFailedAvatar(null);
    }, [avatarUrl]);
    const menu = useRef<HTMLDivElement>(null),
      trigger = useRef<HTMLButtonElement>(null);
    const [position, setPosition] = useState<{ left: number; bottom: number } | null>(null);
    const [logoutWarning, setLogoutWarning] = useState(false);
    const [forgetFailed, setForgetFailed] = useState(false);
    const [loginOpen, setLoginOpen] = useState(false);
    useEffect(() => {
      if (
        !desktopLoginPresented &&
        'dshDesktop' in window &&
        identity.state === 'confirmed' &&
        identity.error === undefined &&
        identity.status?.authenticated === false &&
        identity.status.loginState === 'signed-out'
      ) {
        desktopLoginPresented = true;
        try {
          window.sessionStorage.setItem(welcomeKey, '1');
        } catch {
          desktopLoginPresented = true;
        }
        setLoginOpen(true);
      }
    }, [identity]);
    const closeLogin = useCallback(() => {
      setLoginOpen(false);
      trigger.current?.focus();
    }, []);
    useEffect(() => {
      if (loginOpen && (authenticated || !authority)) closeLogin();
    }, [loginOpen, authenticated, authority, closeLogin]);
    const pending = useRef<AbortController | undefined>(undefined);
    const [busy, setBusy] = useState(false),
      [failed, setFailed] = useState(false);
    const close = () => {
      pending.current?.abort();
      setBusy(false);
      setPosition(null);
    };
    useEffect(() => () => pending.current?.abort(), [authority]);
    useEffect(() => {
      if (settingsOpen) close();
    }, [settingsOpen]);
    useEffect(() => {
      if (!position) return;
      menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
      const outside = (event: PointerEvent) => {
        if (
          event.target instanceof Node &&
          !menu.current?.contains(event.target) &&
          !trigger.current?.contains(event.target)
        )
          close();
      };
      const resize = () => close();
      const escape = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          close();
          trigger.current?.focus();
        }
      };
      document.addEventListener('pointerdown', outside);
      document.addEventListener('keydown', escape);
      window.addEventListener('resize', resize);
      window.addEventListener('blur', resize);
      return () => {
        document.removeEventListener('pointerdown', outside);
        document.removeEventListener('keydown', escape);
        window.removeEventListener('resize', resize);
        window.removeEventListener('blur', resize);
      };
    }, [position]);
    const logout = async (forget = false) => {
      if (!authority || busy) return;
      const controller = new AbortController();
      pending.current = controller;
      setBusy(true);
      setFailed(false);
      setLogoutWarning(false);
      try {
        setForgetFailed(false);
        await authority.logout(controller.signal, forget);
        controller.signal.throwIfAborted();
        setPosition(null);
      } catch (error) {
        if (!controller.signal.aborted) {
          const code = error instanceof Error && 'code' in error && error.code;
          const remoteFailed =
            code === 'GEA_LOGOUT_UNCONFIRMED' || code === 'GEA_LOGOUT_BOTH_FAILED';
          const localFailed =
            code === 'GEA_LOGOUT_FORGET_FAILED' || code === 'GEA_LOGOUT_BOTH_FAILED';
          setLogoutWarning(remoteFailed);
          setForgetFailed(localFailed);
          setFailed(!remoteFailed && !localFailed);
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    };
    return (
      <>
        <button
          ref={trigger}
          type="button"
          className="gea-sidebar-tab gea-account-launcher"
          aria-label={t('accountMenu')}
          aria-haspopup="menu"
          aria-expanded={position !== null}
          aria-keyshortcuts={settingsShortcut?.aria}
          onClick={(event) => {
            if (position) {
              close();
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            setPosition({
              left: Math.min(rect.left, window.innerWidth - 212),
              bottom: window.innerHeight - rect.top + 6,
            });
          }}
        >
          <span className="gea-user-avatar" aria-hidden="true">
            {avatarUrl && failedAvatar !== avatarUrl ? (
              <img
                key={avatarUrl}
                src={avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setFailedAvatar(avatarUrl)}
              />
            ) : (
              name.slice(0, 1) || 'G'
            )}
          </span>
          {wide && <span className="gea-account-label">{accountLabel}</span>}
        </button>
        {position &&
          createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label={t('accountMenu')}
              className="gea-account-menu"
              style={position}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') {
                  event.preventDefault();
                  close();
                  trigger.current?.focus();
                }
                if (event.key === 'Tab') close();
                if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                  event.preventDefault();
                  const items = Array.from(
                    menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
                      [],
                  );
                  const index = items.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? items.length - 1
                        : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) %
                          items.length;
                  items[next]?.focus();
                }
              }}
            >
              <button
                type="button"
                role="menuitem"
                className="gea-logout-button"
                onClick={() => {
                  close();
                  openSettings();
                }}
              >
                <NavIcon kind="settings" />
                <span>{t('settings')}</span>
              </button>
              {renderSlot('gea.account.actions', {
                onSelect: () => {
                  close();
                  sidebar.expand();
                },
              })}
              {!authenticated && (
                <button
                  type="button"
                  role="menuitem"
                  className="gea-logout-button"
                  disabled={!authority || identity.state !== 'confirmed' || Boolean(identity.error)}
                  onClick={() => {
                    close();
                    setLogoutWarning(false);
                    setLoginOpen(true);
                  }}
                >
                  {t('signInGea')}
                </button>
              )}
              {name && (
                <div className="gea-logout-control">
                  <button
                    type="button"
                    role="menuitem"
                    className="gea-logout-button"
                    title={t('logout')}
                    aria-label={t('logout')}
                    disabled={busy}
                    onClick={() => void logout()}
                  >
                    <NavIcon kind="logout" />
                    <span>{t(busy ? 'loggingOut' : 'logout')}</span>
                  </button>
                  {'dshDesktop' in window && authority?.manageLoginAccounts && (
                    <button
                      type="button"
                      role="menuitem"
                      className="gea-logout-button"
                      disabled={busy}
                      onClick={() => void logout(true)}
                    >
                      {t('logoutForget')}
                    </button>
                  )}
                  {failed && <span role="alert">{t('logoutFailed')}</span>}
                </div>
              )}
              {forgetFailed && <p role="alert">{t('logoutForgetFailed')}</p>}
              {logoutWarning && <p role="alert">{t('logoutUnconfirmed')}</p>}
            </div>,
            document.body,
          )}
        {loginOpen &&
          authority &&
          !authenticated &&
          createPortal(
            <LoginDialog account={authority} t={t} onClose={closeLogin} />,
            document.body,
          )}
      </>
    );
  }
  function Sidebar({
    collapsed,
    width,
    usePanelInfo,
    useWorkspaces,
    renderSlot,
  }: PropsRuntime<'sidebar'> &
    PropsRenderSlots<
      | 'sidebar.brand.mark'
      | 'sidebar.brand.name'
      | 'sidebar.toggle.badge'
      | 'sidebar.panellist'
      | 'sidebar.workspaces'
      | 'sidebar.settings'
      | 'sidebar.footer.action'
    >) {
    const creation = useSyncExternalStore(
      conversationStarter.state.subscribe,
      conversationStarter.state.getSnapshot,
      conversationStarter.state.getSnapshot,
    );
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot().active,
      () => ctx.locale.getSnapshot().active,
    );
    const darwin =
      typeof document !== 'undefined' && document.documentElement.dataset.platform === 'darwin';
    const sidebarToggle = (
      <button
        type="button"
        className="gea-inbox-quick-action gea-owned-sidebar-toggle"
        aria-label={t(collapsed ? 'openBusinessNavigation' : 'collapseSidebar')}
        onClick={() => ctx.layout.toggleSidebar()}
      >
        <IconPanelLeftOutlineRegular size={16} />
        {collapsed && renderSlot('sidebar.toggle.badge', {})}
      </button>
    );
    const documentState = useSyncExternalStore(
      workbench.subscribe,
      workbench.getSnapshot,
      workbench.getSnapshot,
    );
    const [historyFailed, setHistoryFailed] = useState(false);
    const workspaceState = useWorkspaces((value) => value);
    useEffect(() => {
      if (documentState.historyPage) setHistoryFailed(false);
    }, [documentState.historyPage]);
    const layoutPanel = usePanelInfo((value) => value.activePanelId);
    const activePanel = layoutPanel ?? documentState.selectedDocument?.id;
    const business = Boolean(activePanel && activePanel !== 'gea-api-log');
    const [workspaceScroll] = useState(createScrollHandoff);
    const [drawer, setDrawer] = useState<'function' | 'workspace' | 'none'>('function');
    const previousBusiness = useRef(business);
    useEffect(() => {
      if (business && !previousBusiness.current) setDrawer('function');
      previousBusiness.current = business;
    }, [business]);
    const [sections, setSections] = useState<Record<string, boolean>>({});
    const authority = useSyncExternalStore(
      subscribeAccount,
      () => account,
      () => account,
    );
    const identity = useSyncExternalStore(
      authority?.subscribe ?? noSubscribe,
      authority?.getSnapshot ?? (() => unavailableAccount),
      authority?.getSnapshot ?? (() => unavailableAccount),
    );
    const provider = useSyncExternalStore(
      subscribeNavigation,
      () => businessNavigation,
      () => businessNavigation,
    );
    const scope =
      identity.state === 'confirmed' && !identity.error && identity.status?.authenticated
        ? identity.scope
        : null;
    const [catalogState, setCatalogState] = useState<
      | { kind: 'loading' }
      | {
          kind: 'ready';
          provider: BusinessNavigation;
          scope: string;
          catalog: BusinessNavigationCatalog;
          signal: AbortSignal;
        }
      | { kind: 'failed'; provider: BusinessNavigation; scope: string; message: string }
    >({ kind: 'loading' });
    const [refresh, setRefresh] = useState(0);
    useEffect(() => {
      setCatalogState({ kind: 'loading' });
      if (!provider || !scope) return;
      const controller = new AbortController();
      void provider
        .read(controller.signal)
        .then((catalog) => {
          if (!controller.signal.aborted)
            setCatalogState({ kind: 'ready', provider, scope, catalog, signal: controller.signal });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            setCatalogState({
              kind: 'failed',
              provider,
              scope,
              message: error instanceof Error ? error.message : String(error),
            });
        });
      return () => controller.abort();
    }, [provider, scope, refresh, identity.pagesReady]);
    const catalog =
      catalogState.kind === 'ready' &&
      catalogState.provider === provider &&
      catalogState.scope === scope
        ? catalogState.catalog
        : undefined;
    const catalogFailure =
      catalogState.kind === 'failed' &&
      catalogState.provider === provider &&
      catalogState.scope === scope
        ? catalogState.message
        : null;
    let catalogNotice = '';
    if (identity.error) catalogNotice = t('identityObservationFailed');
    else if (identity.state !== 'confirmed') catalogNotice = t('identityPending');
    else if (!identity.status?.authenticated) catalogNotice = t('businessLoginRequired');
    else if (!provider) catalogNotice = t('businessCatalogUnavailable');
    else if (catalogFailure !== null)
      catalogNotice = `${t('businessCatalogFailed')} ${catalogFailure}`;
    else if (!catalog) catalogNotice = t('businessCatalogLoading');
    else if (catalog.agents.length === 0) catalogNotice = t('businessCatalogEmpty');
    const [entries, setEntries] = useState(() => ctx.slots.entries('main'));
    useEffect(() => {
      const refresh = () => setEntries([...ctx.slots.entries('main')]);
      const offs = [
        ctx.slots.subscribe('main', refresh),
        ctx.slots.subscribe('sidebar.panellist', refresh),
        workbench.subscribe(refresh),
      ];
      return () => offs.forEach((off) => off());
    }, []);
    const available = new Map([
      ...entries
        .filter((entry) => entry.options.key)
        .map(
          (entry) =>
            [entry.options.key!, workbench.label(entry.options.key! as MainPanelId)] as const,
        ),
      ...documentState.pages.map((page) => [page.id, workbench.label(page.id)] as const),
    ]);
    const inboxAvailable = available.has(INBOX);
    const inboxScope = inboxAvailable ? scope : null;
    const testEnvironment =
      identity.state === 'confirmed' && !identity.error && identity.status?.environment === 'test';
    const menu = resolveBusinessMenu(
      catalog,
      available,
      t,
      testEnvironment ? 'test' : 'production',
    );
    if (testEnvironment) menu.push(localPrototypeMenu(available, t));
    const openMenuAgent = (id: string, preset: string) => {
      if (catalogState.kind !== 'ready' || !provider || !scope || !catalog) return;
      void conversationStarter.start(async (navigation) => {
        const signal = AbortSignal.any([navigation, catalogState.signal]);
        const current = await provider.read(signal);
        signal.throwIfAborted();
        const identity = authority?.getSnapshot();
        if (
          identity?.state !== 'confirmed' ||
          identity.error ||
          !identity.status?.authenticated ||
          identity.scope !== scope ||
          businessNavigation !== provider
        )
          return;
        setCatalogState({ ...catalogState, catalog: current });
        if (!current.agents.some((agent) => agent.id === id && agent.conversationPreset === preset))
          throw Error(t('businessAgentUnavailable'));
        await workbench.startAgent(preset, signal);
      });
    };
    const menuPresetIds = new Set<string>();
    for (const group of menu)
      for (const entry of group.entries) {
        if (entry.conversationPreset) menuPresetIds.add(entry.conversationPreset);
        if (!entry.pageId) continue;
        if (entry.pageId === 'gea-proof') menuPresetIds.add('gea-readonly');
        const page = documentState.pages.find((page) => page.id === entry.pageId);
        if (page && 'resourceId' in page && typeof page.resourceId === 'string')
          menuPresetIds.add(page.resourceId);
      }
    useEffect(() => {
      if (
        menuPresets.scope === scope &&
        menuPresets.provider === provider &&
        menuPresets.ids.size === menuPresetIds.size &&
        [...menuPresetIds].every((id) => menuPresets.ids.has(id))
      )
        return;
      menuPresets = { scope, provider, ids: menuPresetIds };
      for (const listener of menuListeners) listener();
    });
    useEffect(
      () => () => {
        menuPresets = { scope: null, provider: undefined, ids: new Set() };
        for (const listener of menuListeners) listener();
      },
      [],
    );
    const expandSidebar = () => {
      if (collapsed) ctx.layout.toggleSidebar();
    };
    useEffect(
      () =>
        workbench.subscribeHistory(() => {
          setDrawer('workspace');
          expandSidebar();
        }),
      [collapsed],
    );
    const toggleDrawer = (name: 'function' | 'workspace') =>
      setDrawer((value) => (value === name ? 'none' : name));
    const panels = ctx.slots
      .entriesOfSlot('sidebar.panellist')
      .slice()
      .sort((a, b) => (a.options.order ?? 0) - (b.options.order ?? 0));
    return (
      <aside
        className="gea-sidebar-owned"
        data-gea-narrow={collapsed || width <= 100 ? '' : undefined}
        data-sidebar-collapsed={collapsed ? '' : undefined}
        aria-label={t('businessNavigation')}
      >
        {darwin && (
          <div className="gea-sidebar-window-row" data-window-drag>
            {sidebarToggle}
          </div>
        )}
        <SidebarGeometry.Provider value={{ collapsed, expand: expandSidebar }}>
          <div className="gea-sidebar-brand-row">
            <div className="gea-sidebar-brand">
              {renderSlot('sidebar.brand.mark', { size: 38 })}
              {!collapsed && renderSlot('sidebar.brand.name', {})}
            </div>
            <MessageCenterButton
              key={inboxScope}
              scope={inboxScope}
              disabled={!inboxAvailable}
              active={activePanel === INBOX}
              open={() => void workbench.open(INBOX)}
              t={t}
            />
            {!darwin && sidebarToggle}
          </div>
        </SidebarGeometry.Provider>
        {!collapsed && (
          <div className="gea-ai-workbench-entry">
            <button
              type="button"
              className="gea-ai-entry-home"
              onClick={() => {
                workbench.leaveDocument();
                ctx.layout.selectPanel(null);
              }}
            >
              <span className="gea-ai-entry-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M12 2C10.8 8.2 8.2 10.8 2 12c6.2 1.2 8.8 3.8 10 10 1.2-6.2 3.8-8.8 10-10-6.2-1.2-8.8-3.8-10-10Z"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="gea-ai-entry-label">{t('workspaceArea')}</span>
            </button>
            <button
              type="button"
              aria-label={t('newConversation')}
              disabled={creation.kind === 'creating'}
              aria-busy={creation.kind === 'creating'}
              onClick={() => void conversationStarter.start()}
            >
              <svg
                className="gea-ai-entry-plus"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M12 4v16M4 12h16"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        )}
        {panels.map(({ options }) => {
          const id = options.id as MainPanelId;
          const label =
            (typeof options.label === 'function' ? options.label() : options.label) ?? id;
          const active = activePanel === id;
          return (
            <button
              key={id}
              type="button"
              className={'gea-sidebar-tab gea-plugin-entry' + (active ? ' is-active' : '')}
              aria-label={label}
              title={collapsed ? label : undefined}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                workbench.leaveDocument();
                ctx.layout.selectPanel(id);
              }}
            >
              {renderSlot('sidebar.panellist', { size: collapsed ? 18 : 16, active }, { only: id })}
              {!collapsed && <span>{label}</span>}
            </button>
          );
        })}
        <div className="gea-sidebar-region" data-gea-drawer={drawer}>
          <div className="gea-sidebar-rail" data-gea-sidebar-rail>
            {(
              [
                [
                  'apps',
                  t('functionArea'),
                  () => {
                    setDrawer('function');
                    expandSidebar();
                  },
                  drawer === 'function',
                ],
                [
                  'folder',
                  t('recentArea'),
                  () => {
                    setDrawer('workspace');
                    expandSidebar();
                  },
                  drawer === 'workspace',
                ],
              ] as const
            ).map(([kind, label, action, selected]) => (
              <button
                key={kind}
                type="button"
                className={'gea-sidebar-rail-item' + (selected ? ' is-active' : '')}
                title={label}
                aria-label={label}
                aria-current={selected ? 'page' : undefined}
                onClick={action}
              >
                <NavIcon kind={kind} />
              </button>
            ))}
          </div>
          <div className="gea-sidebar-drawer gea-drawer-function">
            <button
              type="button"
              className="gea-sidebar-tab"
              aria-expanded={drawer === 'function'}
              aria-controls="gea-panel-function"
              onClick={() => toggleDrawer('function')}
            >
              <span className="gea-drawer-title">{t('functionArea')}</span>
              <Chevron open={drawer === 'function'} />
            </button>
          </div>
          {drawer === 'function' && (
            <div className="gea-sidebar-panel gea-panel-function" id="gea-panel-function">
              <nav className="gea-shell-navigation" aria-label={t('businessNavigation')}>
                <div className="gea-shell-navigation-content">
                  {catalogNotice && (
                    <p role={catalogFailure !== null ? 'alert' : 'status'}>{catalogNotice}</p>
                  )}
                  {provider &&
                    scope &&
                    (catalogFailure !== null || catalog?.agents.length === 0) && (
                      <button
                        type="button"
                        className="gea-shell-nav-child"
                        aria-label={t('businessCatalogRefresh')}
                        onClick={() => {
                          setCatalogState({ kind: 'loading' });
                          setRefresh((value) => value + 1);
                        }}
                      >
                        {t('businessCatalogRefresh')}
                      </button>
                    )}
                  {catalog?.domains.kind === 'unavailable' && (
                    <p role="status">{t('businessClassificationUnavailable')}</p>
                  )}
                  {menu.map((group) => (
                    <div
                      className={'gea-shell-nav-section' + (group.flat ? ' is-flat' : '')}
                      key={group.key}
                      data-gea-menu-group={group.key}
                    >
                      {!group.flat && (
                        <button
                          type="button"
                          className="gea-shell-nav-heading"
                          aria-expanded={sections[group.key] !== false}
                          onClick={() =>
                            setSections((value) => ({
                              ...value,
                              [group.key]: value[group.key] === false,
                            }))
                          }
                        >
                          <BusinessDomainIcon name={group.icon} />
                          <span>{group.title}</span>
                          <Chevron open={sections[group.key] !== false} />
                        </button>
                      )}
                      {(group.flat || sections[group.key] !== false) && (
                        <div className="gea-shell-nav-children">
                          {group.entries.map(
                            ({ id, pageId, conversationPreset, title, disabled, reason }) => (
                              <button
                                key={id}
                                type="button"
                                disabled={
                                  disabled || (!!conversationPreset && creation.kind === 'creating')
                                }
                                title={reason}
                                data-gea-business-entry={pageId ?? id}
                                aria-current={
                                  !disabled && pageId && activePanel === pageId ? 'page' : undefined
                                }
                                className={
                                  'gea-shell-nav-child' +
                                  (!disabled && pageId && activePanel === pageId
                                    ? ' is-active'
                                    : '')
                                }
                                onClick={() => {
                                  if (pageId) void workbench.open(pageId as MainPanelId);
                                  else if (conversationPreset)
                                    openMenuAgent(id, conversationPreset);
                                }}
                              >
                                <span className="gea-shell-label">{title}</span>
                              </button>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </nav>
            </div>
          )}
          <div
            className="gea-workspace-owned"
            ref={workspaceScroll.bindViewportRef}
            id="gea-panel-workspace"
            onFocus={(event) => {
              if (event.target instanceof HTMLInputElement) setDrawer('workspace');
            }}
            data-gea-expanded={drawer === 'workspace'}
          >
            <div hidden={drawer !== 'workspace'}>
              {historyFailed && (
                <p role="alert">
                  {ctx.locale.getSnapshot().active === 'en'
                    ? 'Could not restore the session. Open history to try again.'
                    : '未能恢复会话，请重新打开历史记录后重试。'}
                </p>
              )}
              {workspaceState.phase === 'ready' &&
                documentState.historyPage &&
                documentState.selectedDocument?.id === documentState.historyPage &&
                documentState.selectedDocument.resourceId &&
                documentState.selection?.cwd &&
                workbench.historyHint(
                  documentState.historyPage,
                  documentState.selection.sessionId,
                  identity,
                ) && (
                  <PageUnsentHistory
                    key={JSON.stringify([identity.scope, documentState.selection.sessionId])}
                    eligible={(id, preset) => {
                      const hint = workbench.historyHint(
                        documentState.historyPage!,
                        id,
                        account?.getSnapshot(),
                      );
                      return !!hint && (preset === undefined || hint.preset === preset);
                    }}
                    page={documentState.selectedDocument}
                    cwd={documentState.selection.cwd}
                    sessions={ctx.sessions}
                    selectedSessionId={documentState.selection.sessionId}
                    request={fetch}
                    language={ctx.locale.getSnapshot().active}
                    onChoose={(id, preset, cwd) => {
                      void pageSessions
                        .chooseHistory(documentState.historyPage!, id, { preset, cwd })
                        .catch((error) => {
                          if (
                            error?.name !== 'AbortError' &&
                            account?.getSnapshot().scope === identity.scope
                          )
                            setHistoryFailed(true);
                        });
                    }}
                  />
                )}
            </div>
            {renderSlot(
              'sidebar.workspaces',
              {
                collapsed,
                wide: !collapsed,
                expandSidebar: () => {
                  setDrawer('workspace');
                  expandSidebar();
                },
              },
              { hookContext: workspaceScroll },
            )}
          </div>
          <div className="gea-sidebar-drawer gea-drawer-recent">
            <button
              type="button"
              className="gea-sidebar-tab"
              aria-expanded={drawer === 'workspace'}
              aria-controls="gea-panel-workspace"
              onClick={() => toggleDrawer('workspace')}
            >
              <span className="gea-drawer-title">{t('recentArea')}</span>
            </button>
          </div>
        </div>
        <footer className="gea-sidebar-footer">
          {!collapsed && (
            <SidebarMessages t={t}>
              {renderSlot('sidebar.footer.action', { wide: true })}
            </SidebarMessages>
          )}
          <div className="gea-sidebar-account">
            <SidebarGeometry.Provider value={{ collapsed, expand: expandSidebar }}>
              {renderSlot('sidebar.settings', { wide: !collapsed })}
            </SidebarGeometry.Provider>
          </div>
        </footer>
      </aside>
    );
  }

  function RetainedDocument({
    page,
    sessionId,
    SessionProvider,
    children,
  }: {
    page: WorkbenchFramePage;
    sessionId?: SessionId;
    SessionProvider: SessionProviderComponent;
    children: React.ReactNode;
  }) {
    const [reference, setReference] = useState<SessionReference>();
    useEffect(() => {
      if (!sessionId) {
        setReference(undefined);
        return;
      }
      const owned = ctx.sessions.retain(sessionId, {
        source: 'agentResourceSelection',
        facets: { conversation: true },
      });
      setReference(owned);
      void owned.ready.catch(() => {});
      return () => owned.release();
    }, [page.id, sessionId]);
    const current = reference?.sessionId === sessionId ? reference : undefined;
    return (
      <SessionProvider session={current} empty={() => children}>
        {children}
      </SessionProvider>
    );
  }
  function Documents({
    useSessions,
    useWorkspaces,
    renderFactorySlot,
    renderSlot,
    SessionProvider,
  }: PropsRuntime<'agent-workbench.documents'> &
    PropsRenderFactories &
    PropsRenderSlots<'agent-workbench.main-session-observer'>) {
    useSyncExternalStore(
      (listener) => ctx.locale.subscribe(listener),
      () => ctx.locale.getSnapshot().active,
      () => ctx.locale.getSnapshot().active,
    );
    const catalogue = useSessions((value) => value);
    const documentState = useSyncExternalStore(
      workbench.subscribe,
      workbench.getSnapshot,
      workbench.getSnapshot,
    );
    const [historyError, setHistoryError] = useState('');
    const authority = useSyncExternalStore(
      subscribeAccount,
      () => account,
      () => account,
    );
    const identity = useSyncExternalStore(
      authority?.subscribe ?? noSubscribe,
      authority?.getSnapshot ?? (() => unavailableAccount),
      authority?.getSnapshot ?? (() => unavailableAccount),
    );
    const recovery = workbench.recoveryTarget();
    const workspaces = useWorkspaces((value) => value);
    const workspaceReady = !recovery?.resourceId || workspaces.phase === 'ready';
    const owner =
      recovery && workspaceReady ? workbench.workspaceForSession(recovery.sessionId) : undefined;
    const recoveryKey = recovery
      ? JSON.stringify([
          recovery.page,
          recovery.sessionId,
          recovery.preset,
          recovery.cwd,
          recovery.workspaceId,
          workspaceReady,
          owner,
          recovery.subject,
          recovery.resourceId,
        ])
      : undefined;
    const directoryReady = catalogue.phase === 'ready';
    const savedListed = recovery ? catalogue.ids.includes(recovery.sessionId) : false;
    const savedCwd = recovery ? catalogue.byId[recovery.sessionId]?.cwd : undefined;
    useEffect(() => workbench.reconcileBusinessIdentity(identity), [identity, documentState.pages]);
    useEffect(
      () =>
        workspaceReady ? pageSessions.recover(recovery, catalogue, setHistoryError) : undefined,
      [
        recoveryKey,
        directoryReady,
        savedListed,
        savedCwd,
        identity.state,
        identity.scope,
        identity.subject,
        identity.pagesReady,
        identity.status?.authenticated,
        identity.error,
        authority,
      ],
    );
    const observeMainSession = useCallback(
      (id: SessionId | undefined) => pageSessions.observeMainSession(id, setHistoryError),
      [],
    );
    const documents = documentState.visitedDocuments.map((page) => {
      const savedSessionId = workbench.sessionForPage(page.id)?.sessionId;
      const sessionId =
        savedSessionId && catalogue.byId[savedSessionId] ? savedSessionId : undefined;
      return (
        <div
          key={page.id}
          style={{
            height: '100%',
            minHeight: 0,
            display: documentState.selectedDocument?.id === page.id ? 'flex' : 'none',
            flexDirection: 'column',
          }}
        >
          <RetainedDocument page={page} sessionId={sessionId} SessionProvider={SessionProvider}>
            {renderFactorySlot('agent-workbench.document', {
              page,
              active: documentState.selectedDocument?.id === page.id,
              navigationError:
                documentState.selectedDocument?.id === page.id ? historyError : undefined,
            })}
          </RetainedDocument>
        </div>
      );
    });
    return (
      <>
        {renderSlot('agent-workbench.main-session-observer', { observe: observeMainSession })}
        <div className="gea-workbench-documents" hidden={!documentState.selectedDocument}>
          {documents}
        </div>
        {!documentState.selectedDocument && (historyError || recovery) && (
          <div
            className="gea-workbench-recovery"
            role={historyError || identity.error ? 'alert' : 'status'}
          >
            {historyError ||
              (ctx.locale.getSnapshot().active === 'en' ? en : zh)[
                identity.error ? 'pageRecoveryIdentityUnavailable' : 'pageRecoveryPending'
              ]}
          </div>
        )}
      </>
    );
  }
  const sectionInjection: SidebarSectionInjected = {
    hooks: { sectionScroller: (_props, { useSectionScroller }) => useSectionScroller },
  };
  ctx.slots.inject('sidebar', () =>
    ctx.slots.register(
      {
        name: 'sidebar',
        priority: -20,
        locale: 'companyWorkbench',
        children: {
          'sidebar.brand.mark': { kind: 'single', scope: 'root' },
          'sidebar.brand.name': { kind: 'single', scope: 'root' },
          'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
          'sidebar.panellist': { kind: 'list', scope: 'root' },
          'sidebar.workspaces': {
            kind: 'single',
            scope: 'root',
            inject: sectionInjection,
          },
          'sidebar.settings': { kind: 'single', scope: 'root' },
          'sidebar.footer.action': { kind: 'list', scope: 'root' },
        },
      },
      Sidebar,
    ),
  );
  ctx.slots.inject('settings.launcher', () =>
    ctx.slots.register(
      {
        name: 'settings.launcher',
        priority: -20,
        locale: 'companyWorkbench',
        children: { 'gea.account.actions': { kind: 'list', scope: 'root' } },
      },
      Account,
    ),
  );
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register(
      { name: 'sidebar.brand.mark', priority: -10, locale: 'companyWorkbench' },
      function Brand() {
        const geometry = React.useContext(SidebarGeometry);
        return (
          <span
            className="gea-brand-switch"
            title={t('openBusinessNavigation')}
            onClick={(event) => {
              event.stopPropagation();
              if (geometry.collapsed) geometry.expand();
            }}
          >
            <img className="gea-shell-logo" src={brandLogo} alt="" />
          </span>
        );
      },
    ),
  );
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register(
      { name: 'sidebar.brand.name', priority: -10, locale: 'companyWorkbench' },
      function BrandName() {
        const authority = useSyncExternalStore(
          subscribeAccount,
          () => account,
          () => account,
        );
        const identity = useSyncExternalStore(
          authority?.subscribe ?? noSubscribe,
          authority?.getSnapshot ?? (() => unavailableAccount),
          authority?.getSnapshot ?? (() => unavailableAccount),
        );
        const testEnvironment =
          identity.state === 'confirmed' &&
          !identity.error &&
          identity.status?.authenticated === true &&
          identity.status.environment === 'test';
        return (
          <div className="gea-brand-copy" onClick={(event) => event.stopPropagation()}>
            <span className="gea-brand-title">{t('geaBusiness')}</span>
            <div className="gea-brand-subtitle">
              {t('brandSubtitle')}
              {testEnvironment && (
                <small className="gea-test-environment-badge" title={t('testEnvironment')}>
                  Test
                </small>
              )}
            </div>
          </div>
        );
      },
    ),
  );
  function ShellLeading() {
    const creation = useSyncExternalStore(
      conversationStarter.state.subscribe,
      conversationStarter.state.getSnapshot,
      conversationStarter.state.getSnapshot,
    );
    return (
      <div className="gea-shell-leading">
        <button
          type="button"
          className="gea-inbox-quick-action"
          aria-label={t('openBusinessNavigation')}
          onClick={() => ctx.layout.toggleSidebar()}
        >
          <IconPanelLeftOutlineRegular size={16} />
        </button>
        <button
          type="button"
          className="gea-inbox-quick-action"
          aria-label={t('newConversation')}
          disabled={creation.kind === 'creating'}
          aria-busy={creation.kind === 'creating'}
          onClick={() => void conversationStarter.start()}
        >
          <IconNewChatOutlineRegular size={16} />
        </button>
      </div>
    );
  }
  ctx.slots.inject('shell.leading', () =>
    ctx.slots.register(
      { name: 'shell.leading', priority: -20, locale: 'companyWorkbench' },
      ShellLeading,
    ),
  );
  ctx.slots.inject('conversation.hero.headline', () =>
    ctx.slots.register(
      {
        name: 'conversation.hero.headline',
        id: 'company.welcome',
        priority: -10,
        locale: 'companyWorkbench',
        children: { 'gea.home.personalization': { kind: 'list', scope: 'root' } },
      },
      function Welcome({ renderSlot }: PropsRenderSlots<'gea.home.personalization'>) {
        return (
          <span className="gea-conversation-welcome">
            <span>
              <span>{t('welcomeLead')}</span>
              {t('welcomeMessage')}
              <span>{t('welcomeWork')}</span>
            </span>
            <span>{t('welcomeTagline')}</span>
            {renderSlot('gea.home.personalization', {})}
          </span>
        );
      },
    ),
  );

  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'agent-workbench.documents',
        children: { 'agent-workbench.documents': { kind: 'single', scope: 'root' } },
      },
      ({
        renderSlot,
      }: PropsRuntime<'shell.overlay'> & PropsRenderSlots<'agent-workbench.documents'>) =>
        renderSlot('agent-workbench.documents', {}),
    ),
  );
  ctx.slots.inject('agent-workbench.documents', () =>
    ctx.slots.register(
      {
        name: 'agent-workbench.documents',
        locale: 'companyWorkbench',
        children: {
          'agent-workbench.main-session-observer': { kind: 'single', scope: 'session-maybe' },
        },
      },
      Documents,
    ),
  );
  ctx.slots.inject('agent-workbench.main-session-observer', () =>
    ctx.slots.register(
      { name: 'agent-workbench.main-session-observer' },
      ({ sessionId, observe }: PropsRuntime<'agent-workbench.main-session-observer'>) => {
        useEffect(() => observe(sessionId), [sessionId, observe]);
        return null;
      },
    ),
  );
  ctx.slots.inject('main.conversation', () => {
    const register = () =>
      ctx.slots.register({ name: 'main.conversation', priority: -20 }, () => (
        <div className="gea-workbench-document-viewport" />
      ));
    let dispose: (() => void) | undefined;
    const sync = () => {
      if (workbench.getSnapshot().selectedDocument) dispose ??= register();
      else {
        dispose?.();
        dispose = undefined;
      }
    };
    sync();
    const unsubscribe = workbench.subscribe(sync);
    return () => {
      unsubscribe();
      dispose?.();
    };
  });
}
