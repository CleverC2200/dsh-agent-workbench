import { LoginAccountManager } from './login-account-manager.tsx';
import React, { useEffect, useId, useRef, useState } from 'react';
import type {
  BusinessAccount,
  BusinessEnvironment,
  LoginAccounts,
  PasswordLoginChallenge,
  PasswordLoginInput,
} from './account.ts';

export type PasswordLoginCopyKey = keyof typeof import('./locales.ts').passwordLoginCopy | 'login';

type Presentation =
  | { state: 'preparing' | 'unavailable' | 'expired' }
  | { state: 'ready' | 'submitting'; challenge: PasswordLoginChallenge };

export function PasswordLoginForm({
  account,
  environment,
  t,
}: {
  account: Pick<
    BusinessAccount,
    'preparePasswordLogin' | 'loginWithPassword' | 'manageLoginAccounts'
  >;
  environment: BusinessEnvironment;
  t: (key: PasswordLoginCopyKey) => string;
}) {
  const [presentation, setPresentation] = useState<Presentation>({ state: 'preparing' });
  const [revision, setRevision] = useState(0);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState('');
  const passwordId = useId();
  const passwordInput = useRef<HTMLInputElement>(null);
  const captchaId = useId();
  const [remember, setRemember] = useState<PasswordLoginInput['remember']>();
  const [accounts, setAccounts] = useState<LoginAccounts>();
  const [managing, setManaging] = useState(false);
  const [skipStorage, setSkipStorage] = useState(false);
  const [manual, setManual] = useState(false);
  const edited = useRef(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<PasswordLoginCopyKey>();
  const pending = useRef<AbortController | undefined>(undefined);
  const expiresAt = useRef(0);
  const busy = presentation.state === 'submitting';
  const challenge = 'challenge' in presentation ? presentation.challenge : undefined;
  const selected = accounts?.entries.find((row) => row.username === username.trim());
  const useSaved =
    !manual &&
    !password &&
    selected?.hasPassword &&
    !selected.paused &&
    challenge?.accounts?.entries.find((row) => row.username === selected.username)?.selection;
  const choose = (value: string) => {
    const next = accounts?.entries.find((row) => row.username === value.trim());
    edited.current = true;
    setUsername(value);
    setPassword('');
    setCaptcha('');
    setVisible(false);
    setManual(false);
    setSkipStorage(false);
    setError(undefined);
    setRemember(
      !accounts || accounts.shared
        ? undefined
        : next?.hasPassword
          ? 'password'
          : next
            ? 'account'
            : 'none',
    );
    if (selected || next || captcha) {
      pending.current?.abort();
      setPresentation({ state: 'preparing' });
      setRevision((current) => current + 1);
    }
  };

  useEffect(() => {
    if (managing) return;
    const controller = new AbortController();
    pending.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    setPresentation({ state: 'preparing' });
    setCaptcha('');
    const prepare = async () => {
      try {
        const challenge = await account.preparePasswordLogin(controller.signal, environment);
        if (controller.signal.aborted) return;
        const saved = challenge.accounts;
        setAccounts(saved);
        if (!saved || saved.shared) {
          setRemember(undefined);
        } else if (!edited.current) {
          const recent = saved.entries[0];
          setUsername(recent?.username ?? '');
          setRemember(recent?.hasPassword ? 'password' : recent ? 'account' : 'none');
        } else {
          setRemember((choice) => choice ?? 'none');
        }
        expiresAt.current = Date.now() + challenge.expiresIn * 1000;
        setPresentation({ state: 'ready', challenge });
        timer = setTimeout(() => {
          if (!controller.signal.aborted)
            setPresentation((current) =>
              current.state === 'ready' ? { state: 'expired' } : current,
            );
        }, challenge.expiresIn * 1000);
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(loginFailure(failure));
          setPresentation({ state: 'unavailable' });
          const local = await account
            .manageLoginAccounts?.({ action: 'list', environment }, controller.signal)
            .catch(() => undefined);
          if (!controller.signal.aborted) setAccounts(local);
        }
      }
    };
    void prepare();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [account, environment, revision, managing]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (presentation.state !== 'ready' || !pending.current || pending.current.signal.aborted)
      return;
    if (Date.now() >= expiresAt.current) {
      setPresentation({ state: 'expired' });
      return;
    }
    const controller = pending.current;
    setError(undefined);
    setPresentation({ state: 'submitting', challenge: presentation.challenge });
    try {
      await account.loginWithPassword(
        {
          challengeId: presentation.challenge.challengeId,
          username,
          ...(useSaved ? { useSavedPassword: true, selection: useSaved } : { password }),
          ...(!skipStorage && remember !== undefined && { remember }),
          captcha,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) setPassword('');
    } catch (failure) {
      if (!controller.signal.aborted) {
        setPassword('');
        setVisible(false);
        const code = failureCode(failure);
        if (code === 'GEA_LOGIN_STORAGE_UNAVAILABLE') setSkipStorage(true);
        if (
          [
            'GEA_LOGIN_ACCOUNT_CHANGED',
            'GEA_LOGIN_STORAGE_UNAVAILABLE',
            'GEA_LOGIN_REJECTED',
            'GEA_LOGIN_SAVED_INVALID',
            'GEA_LOGIN_PASSWORD_CHANGE_REQUIRED',
          ].includes(code)
        ) {
          setManual(true);
          edited.current = true;
        }
        setError(loginFailure(failure));
        setPresentation({ state: 'unavailable' });
        if (!['GEA_LOGIN_RATE_LIMITED', 'GEA_LOGIN_UNAVAILABLE'].includes(code))
          setRevision((value) => value + 1);
      }
    }
  };
  const passwordAction = t(
    useSaved ? 'replacePassword' : visible ? 'hidePassword' : 'showPassword',
  );
  const refresh = () => {
    setError(undefined);
    setRevision((value) => value + 1);
  };
  if (managing && accounts)
    return (
      <div className="gea-password-form">
        <LoginAccountManager
          account={account}
          initial={accounts}
          environment={environment}
          t={t}
          onClose={() => {
            edited.current = false;
            setManual(false);
            setSkipStorage(false);
            setUsername('');
            setAccounts(undefined);
            setRemember(undefined);
            setError(undefined);
            setManaging(false);
          }}
        />
      </div>
    );
  return (
    <form className="gea-password-form" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy}>
        <div className="gea-login-field">
          <div className="gea-username-heading">
            <label htmlFor={passwordId + '-username'}>{t('username')}</label>{' '}
            {accounts && (
              <button
                className="gea-manage-accounts"
                type="button"
                onClick={() => {
                  pending.current?.abort();
                  setPassword('');
                  setVisible(false);
                  setCaptcha('');
                  setPresentation({ state: 'preparing' });
                  setManaging(true);
                }}
              >
                {t('manageAccounts')}
              </button>
            )}
          </div>
          <div className="gea-username-input">
            <input
              id={passwordId + '-username'}
              name="username"
              autoComplete="off"
              required
              maxLength={256}
              value={username}
              onChange={(event) => choose(event.target.value)}
            />
            {!!accounts?.entries.length && (
              <div className="gea-account-picker">
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="1.6" fill="none" />
                </svg>
                <select
                  aria-label={t('savedAccounts')}
                  value={selected?.username ?? ''}
                  onChange={(event) => choose(event.target.value)}
                >
                  <option value="">{t('otherAccount')}</option>
                  {accounts.entries.map((row) => (
                    <option key={row.username} value={row.username}>
                      {row.username}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {selected?.paused && !password && <span>{t('savedPaused')}</span>}
        </div>
        <div className="gea-login-field">
          <label htmlFor={passwordId}>{t('password')}</label>
          <div className="gea-password-input">
            <input
              ref={passwordInput}
              id={passwordId}
              name="password"
              type={visible ? 'text' : 'password'}
              autoComplete={accounts?.shared ? 'off' : 'current-password'}
              required={!useSaved}
              maxLength={4096}
              placeholder={useSaved ? t('savedPassword') : undefined}
              value={password}
              onChange={(event) => {
                edited.current = true;
                setManual(true);
                setPassword(event.target.value);
              }}
            />
            <button
              type="button"
              className="gea-login-icon"
              title={passwordAction}
              aria-label={passwordAction}
              aria-pressed={useSaved ? undefined : visible}
              onClick={() => {
                if (useSaved) {
                  edited.current = true;
                  setManual(true);
                  passwordInput.current?.focus();
                } else setVisible((value) => !value);
              }}
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {useSaved ? (
                  <path d="M6 6l12 12M18 6 6 18" />
                ) : (
                  <>
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                    {visible && <path d="M3 3l18 18" />}
                  </>
                )}
              </svg>
            </button>
          </div>
        </div>
        <div className="gea-login-field">
          <label htmlFor={captchaId}>{t('captcha')}</label>
          <div className="gea-captcha-row">
            <input
              id={captchaId}
              name="captcha"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              pattern="[A-Za-z0-9]{4}"
              maxLength={4}
              value={captcha}
              onChange={(event) => setCaptcha(event.target.value)}
            />
            <button
              type="button"
              className="gea-captcha-image"
              aria-label={t('refreshCaptcha')}
              title={t('refreshCaptcha')}
              disabled={presentation.state === 'preparing'}
              onClick={refresh}
            >
              {challenge ? (
                <img src={challenge.image} alt={t('captcha')} />
              ) : (
                <span role="status">
                  {t(
                    presentation.state === 'expired'
                      ? 'captchaExpired'
                      : presentation.state === 'preparing'
                        ? 'captchaPreparing'
                        : 'captchaUnavailable',
                  )}
                </span>
              )}
            </button>
          </div>
        </div>
        {accounts?.shared && <p>{t('sharedHint')}</p>}
        {skipStorage && <p>{t('skipLoginStorage')}</p>}
        {!skipStorage && remember !== undefined && (
          <div className="gea-login-remember">
            <label>
              <input
                type="checkbox"
                checked={remember !== 'none'}
                onChange={(event) => {
                  edited.current = true;
                  setRemember(event.target.checked ? 'account' : 'none');
                }}
              />
              {t('rememberAccount')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={remember === 'password'}
                onChange={(event) => {
                  edited.current = true;
                  setRemember(event.target.checked ? 'password' : 'account');
                }}
              />
              {t('rememberPassword')}
            </label>
          </div>
        )}
        <button
          type="submit"
          className="gea-login-submit"
          disabled={
            presentation.state !== 'ready' ||
            !username.trim() ||
            (!password && !useSaved) ||
            !/^[A-Za-z0-9]{4}$/.test(captcha)
          }
        >
          {t(busy ? 'signingIn' : 'login')}
        </button>
      </fieldset>
      {error && <p role="alert">{t(error)}</p>}
    </form>
  );
}

function failureCode(failure: unknown): string {
  return failure instanceof Error && 'code' in failure
    ? String(failure.code)
    : failure instanceof Error
      ? failure.message
      : '';
}

function loginFailure(failure: unknown): PasswordLoginCopyKey {
  switch (failureCode(failure)) {
    case 'GEA_LOGIN_CAPTCHA_INVALID':
      return 'captchaInvalid';
    case 'GEA_LOGIN_ACCOUNT_CHANGED':
      return 'accountChanged';
    case 'GEA_LOGIN_SAVED_INVALID':
      return 'savedInvalid';
    case 'GEA_LOGIN_STORAGE_UNAVAILABLE':
      return 'storageFailed';
    case 'GEA_LOGIN_PASSWORD_CHANGE_REQUIRED':
      return 'passwordChangeRequired';
    case 'GEA_LOGIN_REJECTED':
      return 'loginRejected';
    case 'GEA_LOGIN_RATE_LIMITED':
      return 'loginLimited';
    case 'GEA_LOGIN_UNAVAILABLE':
      return 'loginUnavailable';
    case 'GEA_NETWORK_ERROR':
      return 'loginNetworkError';
    case 'GEA_REQUEST_TIMEOUT':
      return 'loginTimeout';
    default:
      return 'loginUnavailable';
  }
}
