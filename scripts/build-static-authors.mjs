import { companyBudgetSummary } from './mps-budget-summary.mjs';
import { readFile, writeFile, cp, mkdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileHtmlAuthor } from './html-author.mjs';
import { verifyFixedAuthoredData } from './static-author-provenance.mjs';
import { syncAgentResources, outputPath } from './build-output.mjs';
import { mpsComputePlugin } from './mps-compute-build.mjs';
import { maxHtmlBytes } from '../src/html-document.ts';
const questionStyles = await readFile(
  new URL('../business/shared/author-questions.css', import.meta.url),
  'utf8',
);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const outputs = pathToFileURL(outputPath('static') + '/');
await mkdir(outputs, { recursive: true });
await cp(new URL('../static/', import.meta.url), outputs, {
  recursive: true,
  filter: (source) => !['source', 'index.html'].includes(basename(source)),
});
const mpsConfig = JSON.parse(
  await readFile(new URL('../static/mps/sql.config.json', import.meta.url), 'utf8'),
);
const apsConfig = JSON.parse(
  await readFile(new URL('../business/inventory-apsplan/sql.config.json', import.meta.url), 'utf8'),
);
const companyBudget = apsConfig.queries['page.budget-performance'];
mpsConfig.queries['page.budget-performance'] = companyBudget;
mpsConfig.queries['budget-company.calculation.summary'] = companyBudgetSummary(companyBudget);
mpsConfig.budgetMissingValuePolicy = apsConfig.missingValuePolicy;
await writeFile(new URL('mps/sql.config.json', outputs), JSON.stringify(mpsConfig, null, 2) + '\n');
for (const page of ['category', 'mps']) {
  const root = new URL(`../static/${page}/source/`, import.meta.url);
  const source = JSON.parse(await readFile(new URL('SOURCE.json', root), 'utf8'));
  const files = Object.fromEntries(
    await Promise.all(
      ['vendor.js', 'data.js', 'app.js', 'vendor.css', 'layout.css', 'shell.html'].map(
        async (file) => [file, await readFile(new URL(file, root), 'utf8')],
      ),
    ),
  );
  for (const [file, digest] of Object.entries(source.fixed)) {
    if (hash(files[file]) !== digest) throw Error(`STATIC_FIXED_RESOURCE_CHANGED: ${page}/${file}`);
  }
  verifyFixedAuthoredData(page, files, source);
  const author = await build({
    stdin: {
      contents: files['data.js'] + '\n' + files['app.js'],
      resolveDir: fileURLToPath(root),
      sourcefile: `${page}-author.js`,
    },
    plugins: page === 'mps' ? [await mpsComputePlugin()] : [],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    legalComments: 'inline',
    minifyWhitespace: page === 'mps',
  });
  const mpsStyles =
    page === 'mps'
      ? (
          await Promise.all(
            [
              new URL('../theme/tokens.css', import.meta.url),
              new URL('demand-confirmation.css', root),
              new URL('workflow.css', root),
            ].map((file) => readFile(file, 'utf8')),
          )
        ).join('\n')
      : '';
  const script = files['vendor.js'] + '\n' + author.outputFiles[0].text;
  const html = files['shell.html']
    .replace('__WORKBENCH_AUTHOR_SCRIPT__', () => script.replace(/<\/script/gi, '<\\/script'))
    .replace(
      '__WORKBENCH_AUTHOR_STYLES__',
      () =>
        files['vendor.css'] + '\n' + files['layout.css'] + '\n' + questionStyles + '\n' + mpsStyles,
    );
  const bytes = Buffer.byteLength(html);
  if (bytes > maxHtmlBytes) throw Error(`HTML_TOO_LARGE: ${page} (${bytes} > ${maxHtmlBytes})`);
  await writeFile(new URL(`${page}/index.html`, outputs), html);
}
const regionalSource = new URL('../static/regional/source/index.html', import.meta.url);
await writeFile(
  new URL('regional/index.html', outputs),
  await compileHtmlAuthor(
    await readFile(regionalSource, 'utf8'),
    fileURLToPath(new URL('../static/regional/source/', import.meta.url)),
  ),
);

await syncAgentResources(
  new URL('../../dsh-agent-manage/business-resources/plan-regional/', import.meta.url),
  new URL('regional/', outputs),
);
