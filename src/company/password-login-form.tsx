import React, { useEffect, useId, useRef, useState } from 'react';
import type {
  BusinessAccount,
  BusinessEnvironment,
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
  account: Pick<BusinessAccount, 'preparePasswordLogin' | 'loginWithPassword'>;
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
  const [savedAccount, setSavedAccount] = useState<string>();
  const edited = useRef(false);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState<PasswordLoginCopyKey>();
  const pending = useRef<AbortController>();
  const expiresAt = useRef(0);
  const busy = presentation.state === 'submitting';
  const challenge = 'challenge' in presentation ? presentation.challenge : undefined;
  const useSaved =
    !!savedAccount &&
    savedAccount === username &&
    challenge?.remembered?.username === username &&
    challenge.remembered.hasPassword;

  useEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    setPresentation({ state: 'preparing' });
    setCaptcha('');
    const prepare = async () => {
      try {
        const challenge = await account.preparePasswordLogin(controller.signal, environment);
        if (controller.signal.aborted) return;
        const saved = challenge.remembered;
        if (!saved) {
          setRemember(undefined);
          setSavedAccount(undefined);
        } else if (!edited.current) {
          setUsername(saved.username ?? '');
          setSavedAccount(saved.hasPassword ? saved.username : undefined);
          setRemember(saved.hasPassword ? 'password' : saved.username ? 'account' : 'none');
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
        }
      }
    };
    void prepare();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [account, environment, revision]);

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
          ...(useSaved ? { useSavedPassword: true } : { password }),
          ...(remember !== undefined && { remember }),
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
        if (code !== 'GEA_LOGIN_CAPTCHA_INVALID') {
          setSavedAccount(undefined);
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
  return (
    <form className="gea-password-form" onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy}>
        <label className="gea-login-field">
          {t('username')}
          <input
            name="username"
            autoComplete="username"
            required
            maxLength={256}
            value={username}
            onChange={(event) => {
              edited.current = true;
              setUsername(event.target.value);
              setSavedAccount(undefined);
              if (remember === 'password' && savedAccount) setRemember('none');
            }}
          />
        </label>
        <div className="gea-login-field">
          <label htmlFor={passwordId}>{t('password')}</label>
          <div className="gea-password-input">
            <input
              ref={passwordInput}
              id={passwordId}
              name="password"
              type={visible ? 'text' : 'password'}
              autoComplete="current-password"
              required={!useSaved}
              maxLength={4096}
              placeholder={useSaved ? t('savedPassword') : undefined}
              value={password}
              onChange={(event) => {
                edited.current = true;
                setSavedAccount(undefined);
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
                  setSavedAccount(undefined);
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
              <svg
                width="17"
                height="17"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M20 10a8 8 0 1 0-.7 6M20 4v6h-6" />
              </svg>
            </button>
          </div>
        </div>
        {remember !== undefined && (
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
    case 'GEA_LOGIN_SAVED_INVALID':
      return 'savedInvalid';
    case 'GEA_LOGIN_STORAGE_UNAVAILABLE':
      return 'storageFailed';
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
