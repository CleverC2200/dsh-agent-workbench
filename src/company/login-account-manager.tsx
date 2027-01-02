import React, { useEffect, useRef, useState } from 'react';
import type {
  BusinessAccount,
  BusinessEnvironment,
  LoginAccounts,
  LoginAccountAction,
} from './account.ts';
import type { PasswordLoginCopyKey } from './password-login-form.tsx';

export function LoginAccountManager({
  account,
  environment,
  initial,
  t,
  onClose,
}: {
  account: Pick<BusinessAccount, 'manageLoginAccounts'>;
  environment: BusinessEnvironment;
  initial: LoginAccounts;
  t: (key: PasswordLoginCopyKey) => string;
  onClose: () => void;
}) {
  const [accounts, setAccounts] = useState(initial);
  const [confirmation, setConfirmation] = useState<LoginAccountAction>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const apply = async (action: LoginAccountAction) => {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const result = await account.manageLoginAccounts(action, controller.signal);
      if (!controller.signal.aborted) {
        setAccounts(result);
        setConfirmation(undefined);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <fieldset className="gea-account-manager" disabled={busy}>
      <legend>{t('manageAccounts')}</legend>
      {confirmation ? (
        <>
          <p>
            {confirmation.action === 'shared'
              ? t('sharedConfirm')
              : confirmation.action === 'clear'
                ? t('clearAccountsConfirm')
                : confirmation.action === 'personal'
                  ? t('personalComputer')
                  : (confirmation.action === 'password'
                      ? t('forgetPassword')
                      : t('removeAccount')) +
                    ' · ' +
                    ('username' in confirmation ? confirmation.username : '')}
          </p>
          <button type="button" onClick={() => void apply(confirmation)}>
            {t('confirmAction')}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmation(undefined);
              setFailed(false);
            }}
          >
            {t('cancelAction')}
          </button>
        </>
      ) : (
        <>
          {accounts.shared ? (
            <p>{t('sharedHint')}</p>
          ) : (
            <>
              {accounts.entries.length === 0 && <p>{t('noSavedAccounts')}</p>}
              <ul>
                {accounts.entries.map(({ username, hasPassword }) => (
                  <li key={username}>
                    <strong>{username}</strong>
                    {hasPassword && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmation({ action: 'password', username, environment })
                        }
                      >
                        {t('forgetPassword')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmation({ action: 'remove', username, environment })}
                    >
                      {t('removeAccount')}
                    </button>
                  </li>
                ))}
              </ul>
              {!!accounts.entries.length && (
                <button
                  type="button"
                  onClick={() => setConfirmation({ action: 'clear', environment })}
                >
                  {t('clearAccounts')}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() =>
              setConfirmation({ action: accounts.shared ? 'personal' : 'shared', environment })
            }
          >
            {t(accounts.shared ? 'personalComputer' : 'sharedComputer')}
          </button>
          <button className="gea-login-submit" type="button" onClick={onClose}>
            {t('backToLogin')}
          </button>
        </>
      )}
      {failed && <p role="alert">{t('storageFailed')}</p>}
    </fieldset>
  );
}
