import { syncAgentResources, outputPath, reuseInventoryPages } from './build-output.mjs';

import { build } from 'esbuild';
import { readFile, writeFile, mkdir, cp, glob, realpath } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { sqlConfigPlugin } from './sql-config-build.mjs';
const root = resolve(import.meta.dirname, '..');

async function assembleInventoryAgentResources(id) {
  const author = resolve(root, `../dsh-agent-manage/business-resources/inventory-${id}`);
  const output = outputPath(`business/inventory-${id}`);
  await mkdir(output, { recursive: true });
  await syncAgentResources(author, output);
}

const digest = (value) => createHash('sha256').update(value).digest('hex');

async function pageKey(id) {
  const hashes = [];
  for (const [cwd, paths] of [
    [
      root,
      [
        'package-lock.json',
        'tsconfig.json',
        'scripts/build-output.mjs',
        'scripts/build-inventory*.mjs',
        'scripts/sql-config-build.mjs',
        'theme/tokens.css',
        'business/shared/**/*',
        'src/shared/**/*',
        'business/inventory-' + id + '/**/*',
      ],
    ],
    [resolve(root, '../dsh-agent-manage'), ['package.json', 'src/inventory-compute/**/*']],
  ]) {
    for await (const file of glob(paths, {
      cwd,
      withFileTypes: true,
      exclude: ['**/node_modules/**'],
    })) {
      if (!file.isFile()) continue;
      const path = resolve(file.parentPath, file.name);
      hashes.push([relative(root, path), digest(await readFile(path))]);
    }
  }
  return digest(JSON.stringify([process.version, process.env.NODE_ENV, hashes.sort()]));
}

async function reusePage(id, key, out) {
  const previous = resolve(root, 'lib/business/inventory-' + id);
  try {
    const receipt = await readFile(resolve(previous, 'build-inputs.json'), 'utf8');
    const record = JSON.parse(receipt);
    if (
      record?.pageKey !== key ||
      !record.inputs ||
      record.inputsSha256 !== digest(JSON.stringify(record.inputs))
    )
      return false;
    for (const [input, hash] of Object.entries(record.inputs ?? {})) {
      if (!input.startsWith('../inventory-')) continue;
      const path = resolve(root, 'business/inventory-' + id, input);
      if (
        !relative(resolve(root, 'business'), path).startsWith('inventory-') ||
        (await realpath(path)) !== path ||
        digest(await readFile(path)) !== hash
      )
        return false;
    }
    const html = await readFile(resolve(previous, 'index.html'));
    if (record.htmlSha256 !== digest(html)) return false;
    await mkdir(out, { recursive: true });
    await writeFile(resolve(out, 'index.html'), html);
    await writeFile(resolve(out, 'build-inputs.json'), receipt);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
    throw error;
  }
}

export async function buildInventory(id, sourceCommit) {
  const resource = resolve(root, `business/inventory-${id}`);
  const source = resolve(resource, 'source');
  const ui = resolve(source, 'inventory-light-plugins');
  const manifest = JSON.parse(await readFile(resolve(resource, 'plugin.json'), 'utf8'));
  const computeRoot = resolve(root, '../dsh-agent-manage');
  const out = outputPath(`business/inventory-${id}`);
  async function copyResources() {
    await mkdir(out, { recursive: true });
    for (const file of [
      'plugin.json',
      'page.json',
      ...(manifest.sqlConfig ? [manifest.sqlConfig] : []),
      ...(['aqkc', 'fc'].includes(id) ? ['insight-prompt.md'] : []),
    ])
      await cp(resolve(resource, file), resolve(out, file));
    await assembleInventoryAgentResources(id);
    if (id === 'qll')
      await cp(
        resolve(computeRoot, 'business-resources/inventory-qll/skills/qll/insight-rules.md'),
        resolve(out, 'insight-prompt.md'),
      );
  }
  const key = ['fc', 'aqkc'].includes(id) ? await pageKey(id) : null;
  if (key && reuseInventoryPages && (await reusePage(id, key, out))) {
    await copyResources();
    console.log('Reused verified inventory-' + id + ' page');
    return;
  }
  let computeExport;
  const resolver = createRequire(resolve(root, 'package.json'));
  const result = await build({
    entryPoints: [
      resolve(ui, id === 'personal' ? 'src/personal/entry.tsx' : 'src/native/entry.tsx'),
    ],
    outfile: `inventory-${id}.js`,
    bundle: true,
    write: false,
    minify: true,
    metafile: true,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    target: ['chrome110', 'safari16'],
    loader: { '.module.css': 'local-css' },
    define: {
      PLUGIN_ID: JSON.stringify(id),
      PLUGIN_TITLE: JSON.stringify(manifest.name),
      DSH_COLUMNAR_SQL: 'false',
      DSH_GOVERNED_SQL: 'false',
      'process.env': JSON.stringify({
        NEXT_PUBLIC_APP_MODE: 'gea',
        WORKBENCH_SQL_MODE: 'gea',
      }),
    },
    plugins: [
      sqlConfigPlugin({ inlineTemplates: id === 'personal' }),
      {
        name: 'inventory-browser',
        setup(api) {
          if (id === 'personal')
            api.onResolve(
              {
                filter:
                  /(^|\/)(data|database|business-database|gea-sql|planning-store|workbench-sql-client|workbench-sql-executor|gea-sql-client)(\.ts)?$/,
              },
              (a) => {
                if (/inventory-(aqkc|fc)\/source\//.test(a.importer.replaceAll('\\', '/')))
                  return { path: resolve(ui, 'src/personal/sql-data.ts') };
              },
            );
          api.onResolve({ filter: /^dsh-agent-manage\/inventory-compute\/[a-z-]+$/ }, async (a) => {
            computeExport ??= JSON.parse(
              await readFile(resolve(computeRoot, 'package.json'), 'utf8'),
            ).exports['./inventory-compute/*'];
            if (computeExport?.source !== './src/inventory-compute/*.ts')
              throw Error('MANAGE_COMPUTE_PUBLIC_EXPORT_MISMATCH');
            return {
              path: resolve(
                computeRoot,
                computeExport.source.replace('*', a.path.split('/').at(-1)),
              ),
            };
          });
          api.onResolve(
            { filter: /^react(?:\/|$)|^react-dom(?:\/|$)|^clsx$|^zod(?:\/|$)/ },
            (a) => ({
              path: resolver.resolve(a.path),
            }),
          );
          api.onResolve({ filter: /^@business-page$/ }, () => ({
            path: resolve(ui, id === 'dealer' ? 'src/native/dealer.tsx' : `src/pages/${id}.tsx`),
          }));
          api.onResolve({ filter: /^@business-style$/ }, () => ({
            path: resolve(ui, 'src/dsh-ui/base.css'),
          }));
          api.onResolve({ filter: /^\.\.?\/engine$/ }, () => ({
            path: resolve(ui, `src/${id}-engine.ts`),
          }));
          api.onResolve(
            {
              filter:
                /(^|\/)(database|business-database|gea-sql|planning-store|workbench-sql-client|workbench-sql-executor|gea-sql-client|dealer-direct-sql-client)(\.ts)?$/,
            },
            () => ({ path: resolve(ui, 'src/data.ts') }),
          );
          api.onResolve({ filter: /^node:crypto$/ }, () => ({
            path: resolve(root, 'business/shared/browser-crypto.ts'),
          }));
          api.onResolve({ filter: /^node:(fs|path)$/ }, () => ({
            path: resolve(ui, 'src/no-server.ts'),
          }));
          api.onResolve({ filter: /^server-only$/ }, () => ({
            path: 'empty',
            namespace: 'empty',
          }));
          api.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({
            contents: 'export {};',
          }));
          api.onResolve({ filter: /^@\// }, (a) =>
            api.resolve(
              resolve(
                source,
                id === 'personal' && a.importer.replaceAll('\\', '/').includes('/inventory-aqkc/')
                  ? '../../inventory-aqkc/source/aqkc/web/src'
                  : id === 'personal' && a.importer.replaceAll('\\', '/').includes('/inventory-fc/')
                    ? '../../inventory-fc/source/fc/src'
                    : id === 'fc'
                      ? 'fc/src'
                      : id === 'qll'
                        ? 'qll/src'
                        : `${id}/web/src`,
                a.path.slice(2),
              ),
              {
                kind: a.kind,
                resolveDir: source,
              },
            ),
          );
        },
      },
    ],
  });
  if (
    Object.keys(result.metafile.inputs).some((p) =>
      /node_modules\/(pg|next|fastify|express)\//.test(p),
    )
  )
    throw Error('SERVER_DEPENDENCY_IN_PAGE');
  const code = result.outputFiles
    .find((f) => f.path.endsWith('.js'))
    .text.replace(/^[ \t]+$/gm, '');
  const styles = result.outputFiles
    .filter((f) => f.path.endsWith('.css'))
    .map((f) => f.text)
    .join('\n');
  const theme = await readFile(resolve(root, 'theme/tokens.css'), 'utf8');
  const adapter = await readFile(resolve(resource, 'theme.css'), 'utf8');
  await copyResources();
  await writeFile(
    resolve(out, 'index.html'),
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      manifest.name +
      (id === 'qll'
        ? "</title><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'\"><style>"
        : '</title><style>') +
      styles +
      '\n' +
      theme +
      '\n' +
      adapter +
      '</style><body><main id="app"></main><script>' +
      code.replace(/<\/script/gi, '<\\/script') +
      '</script></body></html>',
  );
  const inputs = {};
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.includes('node_modules/')) continue;
    const path = resolve(input);
    if (
      !path.startsWith(resolve(root, 'business') + '/') &&
      !path.startsWith(resolve(computeRoot, 'src/inventory-compute') + '/')
    )
      continue;
    inputs[
      path.startsWith(resource + '/')
        ? path.slice(resource.length + 1)
        : path.startsWith(computeRoot + '/')
          ? '../dsh-agent-manage/' + path.slice(computeRoot.length + 1)
          : relative(resource, path)
    ] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  }
  if (['aqkc', 'fc'].includes(id))
    inputs['insight-prompt.md'] = createHash('sha256')
      .update(await readFile(resolve(resource, 'insight-prompt.md')))
      .digest('hex');
  if (id === 'qll')
    inputs['../dsh-agent-manage/business-resources/inventory-qll/skills/qll/insight-rules.md'] =
      createHash('sha256')
        .update(
          await readFile(
            resolve(computeRoot, 'business-resources/inventory-qll/skills/qll/insight-rules.md'),
          ),
        )
        .digest('hex');
  if (computeExport)
    inputs['../dsh-agent-manage/package.json'] = createHash('sha256')
      .update(await readFile(resolve(computeRoot, 'package.json')))
      .digest('hex');
  await writeFile(
    resolve(out, 'build-inputs.json'),
    JSON.stringify(
      {
        sourceCommit,
        ...(key
          ? {
              pageKey: key,
              inputsSha256: digest(JSON.stringify(inputs)),
              htmlSha256: digest(await readFile(resolve(out, 'index.html'))),
            }
          : {}),
        ...(computeExport
          ? {
              computeOwner: 'dsh-agent-manage',
              computePublicExport: './inventory-compute/*',
            }
          : {}),
        inputs,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`Built inventory-${id} from Workbench source and Manage resources`);
}
