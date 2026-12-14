import { mkdir, writeFile, copyFile, cp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { publishPlugin, outputPath, syncAgentResources } from './build-output.mjs';
const { values } = parseArgs({ options: { target: { type: 'string' } } });
const target = values.target === 'core' ? 'plugin' : values.target;
if (target && target !== 'plugin') throw Error('Unsupported build target');
(await import('./verify-official-input.mjs')).verifyOfficialInput();
const { holdBuildAdmission } = await import('../../dsh-gea-plugin/scripts/build-admission.mjs');
holdBuildAdmission({ operation: 'build' });
const { build } = await import('esbuild');
execFileSync(process.execPath, ['scripts/generate-plugin-package-version.mjs'], {
  stdio: 'inherit',
});
await publishPlugin(target, async () => {
  await import('./build-static-authors.mjs');

  for (const file of [
    'configured-query-client.mjs',
    'configured-query-client.d.mts',
    'query-scheduler.js',
  ])
    await copyFile(`business/shared/${file}`, outputPath(file));
  await copyFile('business/shared/configured-facts.d.mts', outputPath('configured-facts.d.mts'));
  await build({
    entryPoints: ['business/shared/configured-facts.ts'],
    bundle: true,
    external: ['./configured-query-client.mjs'],
    format: 'esm',
    platform: 'node',
    outfile: outputPath('configured-facts.mjs'),
  });
  await mkdir(outputPath('theme'), { recursive: true });
  await copyFile('theme/tokens.css', outputPath('theme/tokens.css'));
  await copyFile('theme/html-defaults.css', outputPath('theme/html-defaults.css'));
  await syncAgentResources(
    '../dsh-agent-manage/business-resources/category-plan',
    outputPath('static/category'),
  );
  await syncAgentResources(
    '../dsh-agent-manage/business-resources/inventory-mps',
    outputPath('static/mps'),
  );
  await cp(
    '../dsh-agent-manage/business-resources/inventory-mps/SOURCE.json',
    outputPath('static/mps/SOURCE.json'),
  );
  await build({
    entryPoints: ['src/host.ts', 'src/shared/notifications.ts', 'src/sales-plan.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outdir: outputPath(),
    packages: 'external',
  });
  await build({
    entryPoints: [
      'src/page-interaction/client.ts',
      'src/page-interaction/picker.ts',
      'src/page-interaction/reference.ts',
      'src/page-interaction/inject.ts',
      'src/page-interaction/shared/payload-budget.ts',
      'src/page-interaction/page-bridge/client.ts',
      'src/page-interaction/page-bridge/protocol.ts',
    ],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outdir: outputPath('page-interaction'),
    outbase: 'src/page-interaction',
    external: ['react', '@deepseek-ai/dsh-client-store'],
  });
  await build({
    entryPoints: ['src/page-interaction/page.ts'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    outfile: outputPath('page-picker.js'),
  });
  await build({
    entryPoints: ['src/workbench-entry.tsx'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    outfile: outputPath('native.js'),
    loader: { '.css': 'css', '.module.css': 'local-css', '.png': 'dataurl' },
  });
  const workbench = await build({
    plugins: [
      {
        name: 'public-primitives-root',
        setup(builder) {
          builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
            path: '@deepseek-ai/dsh-client-ui-primitives',
            external: true,
          }));
        },
      },
    ],
    jsx: 'automatic',
    entryPoints: ['src/client.ts'],
    bundle: true,
    write: false,
    outfile: 'client.js',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    external: ['react', 'react-dom', '@deepseek-ai/dsh-client-store'],
    loader: { '.module.css': 'local-css', '.css': 'text', '.png': 'dataurl' },
  });
  const workbenchStyles =
    workbench.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? '';
  const workbenchCode = workbench.outputFiles.find((file) => file.path.endsWith('.js')).text;
  await writeFile(
    outputPath('client.js'),
    `window.__ModuleLoader__.load({id:"@cleverc2200/dsh-agent-workbench",factory:(require)=>{var module={exports:{}};var exports=module.exports;const WORKBENCH_MODULE_STYLES=${JSON.stringify(workbenchStyles)};${workbenchCode}\nreturn module.exports;}});\n`,
  );

  execFileSync(
    process.execPath,
    [
      'node_modules/typescript/bin/tsc',
      '-p',
      'tsconfig.official.json',
      '--noEmit',
      'false',
      '--emitDeclarationOnly',
      'true',
      '--outDir',
      outputPath('types'),
    ],
    { stdio: 'inherit' },
  );

  await import('./build-html-sample.mjs');
  await import('./build-customer-prototype.mjs');
  await import('./build-orderworkbench.mjs');
  await import('./build-order-fulfillment.mjs');
  await import('./build-inventory-personal.mjs');
  await import('./build-inventory-qll.mjs');
  await import('./build-inventory-fc.mjs');
  await import('./build-inventory-aqkc.mjs');

  await import('./build-inventory-dealer.mjs');

  await import('./build-aps-metrics.mjs');

  await import('./build-dms-prototype.mjs');
});
