export type BusinessEnvironment = 'production' | 'test';

export type PasswordLoginChallenge = {
  challengeId: string;
  image: string;
  expiresIn: number;
  remembered?: { username?: string; hasPassword: boolean };
};
export type PasswordLoginInput = {
  challengeId: string;
  username: string;
  captcha: string;
  remember?: 'none' | 'account' | 'password';
} & ({ password: string; useSavedPassword?: never } | { useSavedPassword: true; password?: never });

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
  logout(signal: AbortSignal): Promise<void>;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    businessAccount: BusinessAccount;
  }
}
