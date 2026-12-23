import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BusinessAccount, BusinessEnvironment } from './account.ts';
import type { CopyKey } from './locales.ts';
import { PasswordLoginForm, type PasswordLoginCopyKey } from './password-login-form.tsx';
import logo from '../workbench/gea-logo.png';

type LoginPresentation =
  | { state: 'preparing' }
  | { state: 'waiting'; image: string }
  | { state: 'expired'; image: string }
  | { state: 'error'; message: string };

type LoginCopyKey =
  | PasswordLoginCopyKey
  | Extract<
      CopyKey,
      | 'close'
      | 'login'
      | 'welcomeLogin'
      | 'qrUnavailable'
      | 'qrPreparing'
      | 'qrExpired'
      | 'qrWaiting'
      | 'qrRefreshHint'
      | 'environment'
      | 'production'
      | 'test'
      | 'refreshQr'
      | 'failure'
    >;

export function LoginDialog({
  account,
  t,
  onClose,
}: {
  account: BusinessAccount;
  t: (key: CopyKey) => string;
  onClose: () => void;
}) {
  const identity = useSyncExternalStore(
    account.subscribe,
    account.getSnapshot,
    account.getSnapshot,
  );
  return <LoginSurface identity={identity} account={account} t={t} onClose={onClose} />;
}

export function LoginSurface({
  account,
  identity,
  t,
  onClose,
}: {
  account: Pick<
    BusinessAccount,
    | 'startLogin'
    | 'pollLogin'
    | 'preparePasswordLogin'
    | 'loginWithPassword'
    | 'manageLoginAccounts'
  >;
  identity: ReturnType<BusinessAccount['getSnapshot']>;
  t: (key: LoginCopyKey) => string;
  onClose?: () => void;
}) {
  const [presentation, setPresentation] = useState<LoginPresentation>({ state: 'preparing' });
  const [revision, setRevision] = useState(0);
  const [method, setMethod] = useState<'qr' | 'password'>('qr');

  const [requestedEnvironment, setRequestedEnvironment] = useState<BusinessEnvironment>();
  const environment = requestedEnvironment ?? identity.status?.environment;
  const environments =
    identity.status?.environments.filter(
      (value): value is BusinessEnvironment => value === 'production' || value === 'test',
    ) ?? [];
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    dialog.current?.focus();
  }, []);
  useEffect(() => {
    if (!environment || method !== 'qr') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setPresentation({ state: 'preparing' });
    const start = async () => {
      try {
        const challenge = await account.startLogin(controller.signal, environment);
        if (controller.signal.aborted) return;
        const expiresAt = Date.now() + challenge.expiresIn * 1000;
        setPresentation({ state: 'waiting', image: challenge.image });
        const poll = async () => {
          if (controller.signal.aborted) return;
          if (Date.now() >= expiresAt) {
            setPresentation({ state: 'expired', image: challenge.image });
            return;
          }
          try {
            const authenticated = await account.pollLogin(challenge.loginId, controller.signal);
            if (controller.signal.aborted) return;
            if (authenticated) {
              timer = setTimeout(
                () => {
                  if (!controller.signal.aborted)
                    setPresentation({ state: 'expired', image: challenge.image });
                },
                Math.max(0, expiresAt - Date.now()),
              );
              return;
            }
            timer = setTimeout(poll, 1000);
          } catch (failure) {
            if (controller.signal.aborted) return;
            if (
              failure instanceof Error &&
              'code' in failure &&
              failure.code === 'GEA_QR_EXPIRED'
            ) {
              setPresentation({ state: 'expired', image: challenge.image });
              return;
            }
            setPresentation({
              state: 'error',
              message: failure instanceof Error ? failure.message : t('failure'),
            });
          }
        };
        timer = setTimeout(poll, 500);
      } catch (failure) {
        if (!controller.signal.aborted)
          setPresentation({
            state: 'error',
            message: failure instanceof Error ? failure.message : t('failure'),
          });
      }
    };
    void start();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [account, environment, revision, method, onClose, t]);
  const image =
    presentation.state === 'waiting' || presentation.state === 'expired'
      ? presentation.image
      : undefined;
  const Container = onClose ? 'div' : 'main';
  return (
    <Container
      className="gea-account-login-backdrop gea-login-page"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section
        ref={onClose ? dialog : undefined}
        tabIndex={onClose ? -1 : undefined}
        role={onClose ? 'dialog' : undefined}
        aria-modal={onClose ? true : undefined}
        aria-label={t('login')}
        className="gea-account-login-dialog gea-login-card"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose?.();
          }
          if (onClose && event.key === 'Tab') {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not(:disabled), input:not(:disabled), select:not(:disabled)',
              ),
            ).filter(
              (control) =>
                !control.closest('fieldset')?.disabled &&
                (!control.matches('input[type=radio]') || control.matches(':checked')),
            );
            const current = controls.indexOf(document.activeElement as HTMLElement);
            const next =
              current < 0
                ? controls.at(event.shiftKey ? -1 : 0)
                : controls[
                    (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length
                  ];
            event.preventDefault();
            next?.focus();
          }
        }}
      >
        {onClose && (
          <button
            type="button"
            className="gea-account-login-close"
            aria-label={t('close')}
            title={t('close')}
            onClick={onClose}
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
              <path
                d="m4 4 8 8M12 4l-8 8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
        <img className="gea-login-logo" src={logo} alt="GEA" width="56" height="56" />
        <h2>{t('welcomeLogin')}</h2>
        <div className="gea-login-methods" role="group" aria-label={t('loginMethod')}>
          <button type="button" aria-pressed={method === 'qr'} onClick={() => setMethod('qr')}>
            {t('scanLogin')}
          </button>
          <button
            type="button"
            aria-pressed={method === 'password'}
            onClick={() => setMethod('password')}
          >
            {t('passwordLogin')}
          </button>
        </div>
        {method === 'password' && environment && (
          <PasswordLoginForm key={environment} account={account} environment={environment} t={t} />
        )}
        {method === 'qr' && (
          <div className="gea-qr-panel">
            <button
              type="button"
              className={`gea-account-login-qr gea-login-qr${presentation.state === 'expired' ? ' is-expired' : ''}`}
              aria-label={t('refreshQr')}
              title={t('refreshQr')}
              aria-busy={presentation.state === 'preparing'}
              disabled={presentation.state === 'preparing'}
              onClick={() => setRevision((value) => value + 1)}
            >
              {image && <img src={image} alt={t('scanLogin')} width="220" height="220" />}
              {presentation.state === 'preparing' && (
                <span className="gea-qr-placeholder" role="status">
                  <span className="gea-wait-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {t('qrPreparing')}
                </span>
              )}
              {(presentation.state === 'expired' || presentation.state === 'error') && (
                <span className="gea-qr-retry" role="status">
                  <strong>
                    {t(presentation.state === 'expired' ? 'qrExpired' : 'qrUnavailable')}
                  </strong>
                  <span>{t('qrRefreshHint')}</span>
                </span>
              )}
            </button>
            {presentation.state === 'error' ? (
              <p role="alert">{presentation.message}</p>
            ) : (
              <p className="gea-login-status" role="status">
                <svg
                  aria-hidden="true"
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M3 12h18" />
                </svg>
                {t('qrWaiting')}
              </p>
            )}
          </div>
        )}
        {environments.length > 1 && (
          <fieldset
            disabled={method === 'qr' && presentation.state === 'preparing'}
            className="gea-environments"
          >
            <legend>{t('environment')}</legend>
            {environments.map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="gea-login-environment"
                  value={value}
                  checked={environment === value}
                  onChange={() => setRequestedEnvironment(value)}
                />
                <span>{t(value === 'production' ? 'production' : 'test')}</span>
              </label>
            ))}
          </fieldset>
        )}
      </section>
    </Container>
  );
}
