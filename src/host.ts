import { defineTool } from '@deepseek-ai/dsh-tools';
import { installDetection } from './detection-backend.mjs';

import { isAbsolute } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { HtmlPages, type WorkbenchPages } from './html-pages.ts';
export { pluginPackageVersion } from './plugin-package-version.ts';
export const inject = ['connection', 'agents', 'tools', 'sessionController', 'storageDomain'];

export interface Config {
  cwd?: string;

  htmlRoots?: readonly string[];
}

export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  await installDetection(ctx, undefined, (query) =>
    ctx.effect(() =>
      ctx.tools.register(
        defineTool({
          name: 'gea_warning_read',
          description:
            '只读核验当前人员预警批次。仅在人员预警任务中使用，传入本次 executionId，按配置取齐指标与授权对象，返回可复核的原始结果。',
          parameters: { executionId: { type: 'string', required: true } },
          output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
          },
          timeoutMs: 420000,
          isConcurrencySafe: () => false,
          execute: async (args, exec) =>
            query(String(exec.agent?.id ?? ''), String(args.executionId)),
        }),
      ),
    ),
  );

  if (config.cwd !== undefined && (typeof config.cwd !== 'string' || !isAbsolute(config.cwd)))
    throw new Error('agent-workbench: cwd must be absolute');
  const htmlStyles = (
    await Promise.all(
      ['tokens.css', 'html-defaults.css'].map((name) =>
        readFile(new URL(`./theme/${name}`, import.meta.url), 'utf8'),
      ),
    )
  ).join('\n');
  const pages = new HtmlPages(ctx, htmlStyles, () =>
    readFile(new URL('./page-picker.js', import.meta.url), 'utf8'),
  );
  if (config.htmlRoots?.some((root) => typeof root !== 'string' || !isAbsolute(root)))
    throw Error('INVALID_WORKBENCH_HTML_ROOTS');
  await pages.registerHtml([
    fileURLToPath(new URL('./samples/', import.meta.url)),
    ...(config.htmlRoots ?? [
      ...['regional', 'category', 'mps'].map((id) =>
        fileURLToPath(new URL(`./static/${id}/`, import.meta.url)),
      ),
      ...[
        'fc',
        'aqkc',
        'dealer',
        'qll',
        'customer',
        'orderworkbench',
        'orderfulfillment',
        'apsplan',
      ].map((id) => fileURLToPath(new URL(`./business/inventory-${id}/`, import.meta.url))),
    ]),
  ]);
  ctx.provide('workbenchPages', pages);
  const nativeHtml =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GEA</title><link rel="stylesheet" href="/api/agent-workbench/native.css"><link rel="stylesheet" href="/api/agent-workbench/theme.css"><style>html,body,#gea-workbench{height:100%;margin:0}</style></head><body><div id="gea-workbench"></div><script type="module" src="/api/agent-workbench/native.js"></script></body></html>';
  for (const [name, type, content] of [
    ['native', 'text/html; charset=utf-8', () => Promise.resolve(nativeHtml)],
    [
      'native.css',
      'text/css; charset=utf-8',
      () => readFile(new URL('./native.css', import.meta.url), 'utf8'),
    ],
    [
      'native.js',
      'text/javascript; charset=utf-8',
      () => readFile(new URL('./native.js', import.meta.url), 'utf8'),
    ],
  ] as const)
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: '/api/agent-workbench/' + name,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async () =>
          new Response(await content(), {
            headers: {
              'Content-Type': type,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              'Content-Security-Policy': "frame-ancestors 'self'",
            },
          }),
      }),
    );

  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-workbench/theme.css',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () =>
        new Response(await readFile(new URL('./theme/tokens.css', import.meta.url), 'utf8'), {
          headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' },
        }),
    }),
  );
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-workbench/pages',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => Response.json(pages.list(), { headers: { 'Cache-Control': 'no-store' } }),
    }),
  );
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-workbench/html',
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => pages.fetch(request),
    }),
  );
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/agent-workbench/config',
      methods: ['GET'],
      requestBody: 'buffered',

      fetch: async () =>
        Response.json({ cwd: config.cwd }, { headers: { 'Cache-Control': 'no-store' } }),
    }),
  );
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workbenchPages: WorkbenchPages;
  }
}
export type { HtmlPackage, WorkbenchPages } from './html-pages.ts';

export type {
  PageBusinessGrant,
  BusinessPage,
  AuthorizeBusinessPage,
  PageViewGrant,
  AuthorizePageView,
} from './page-runtime.ts';
