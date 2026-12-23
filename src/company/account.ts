export type BusinessEnvironment = 'production' | 'test';

export type LoginAccounts = {
  shared: boolean;
  entries: { username: string; hasPassword: boolean; paused: boolean; selection?: string }[];
};
export type LoginAccountAction = { environment: BusinessEnvironment } & (
  | { action: 'list' | 'shared' | 'personal' | 'clear' }
  | { action: 'remove' | 'password'; username: string }
);

export type PasswordLoginChallenge = {
  challengeId: string;
  image: string;
  expiresIn: number;
  accounts?: LoginAccounts;
};
export type PasswordLoginInput = {
  challengeId: string;
  username: string;
  captcha: string;
  remember?: 'none' | 'account' | 'password';
} & (
  | { password: string; useSavedPassword?: never; selection?: never }
  | { useSavedPassword: true; selection: string; password?: never }
);

export interface BusinessAccount {
  getSnapshot(): Readonly<{
    state: string;
    pagesReady?: boolean;
    scope: string | null;
    subject?: string | null;
    status: Readonly<{
      environment: BusinessEnvironment;
      environments: readonly string[];
      authenticated: boolean;
      loginState?: string;
      user: { name?: string; avatar?: string } | null;
    }> | null;
    error?: string;
  }>;
  refreshIdentity(signal?: AbortSignal): Promise<string | null>;
  subscribe(listener: () => void): () => void;
  startLogin(
    signal: AbortSignal,
    environment: BusinessEnvironment,
  ): Promise<{ loginId: string; image: string; expiresIn: number }>;
  pollLogin(loginId: string, signal: AbortSignal): Promise<boolean>;
  preparePasswordLogin(
    signal: AbortSignal,
    environment: BusinessEnvironment,
  ): Promise<PasswordLoginChallenge>;
  loginWithPassword(input: PasswordLoginInput, signal: AbortSignal): Promise<void>;
  manageLoginAccounts(input: LoginAccountAction, signal: AbortSignal): Promise<LoginAccounts>;
  logout(signal: AbortSignal, forget?: boolean): Promise<void>;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    businessAccount: BusinessAccount;
  }
}
