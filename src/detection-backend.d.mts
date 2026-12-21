import type { Context } from '@deepseek-ai/cordis';
export function installDetection(
  ctx: Context,
  access?: unknown,
  register?: (query: (session: string, execution: string) => Promise<string>) => void,
): Promise<unknown>;
