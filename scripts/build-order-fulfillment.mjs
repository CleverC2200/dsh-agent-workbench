import { syncAgentResources, outputPath } from './build-output.mjs';

import { build } from 'esbuild';
import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { prepareFulfillmentPresentation } from '../prototypes/inventory-orderfulfillment/prepare-presentation.mjs';
import { buildFulfillmentSalesWindow } from './build-fulfillment-sales-window.mjs';
import { addFulfillmentPacketQueries } from '../business/inventory-orderfulfillment/packet-queries.mjs';
import { deliveryOperationsPlugin } from '../prototypes/inventory-orderfulfillment/delivery-operations-build.mjs';
import { addOperationsQueries } from '../business/inventory-orderfulfillment/operations-queries.mjs';

const root = resolve(import.meta.dirname, '..');
const source = resolve(root, 'prototypes/inventory-orderfulfillment');
const agent = resolve(root, '../dsh-agent-manage/business-resources/inventory-orderfulfillment');
const out = outputPath('business/inventory-orderfulfillment');
const digest = (text) => createHash('sha256').update(text).digest('hex');
const provenance = JSON.parse(await readFile(resolve(source, 'SOURCE.json'), 'utf8'));
const operationsProvenance = JSON.parse(
  await readFile(resolve(source, 'delivery-operations-source.json'), 'utf8'),
);
const operationsSha256 = digest(await readFile(resolve(source, 'delivery-operations.html')));
if (operationsSha256 !== operationsProvenance.files['delivery-operations.html'])
  throw Error('DELIVERY_OPERATIONS_SOURCE_MISMATCH');
let html = (await readFile(resolve(source, 'source.html'), 'utf8')).replace(/\r\n/g, '\n');
if (digest(html) !== provenance.sourceHtmlSha256) throw Error('PROTOTYPE_SOURCE_MISMATCH');
html = (await readFile(resolve(source, 'presentation.html'), 'utf8')).replace(/[ \t]+$/gm, '');
html = prepareFulfillmentPresentation(html);
const sqlConfig =
  JSON.stringify(
    addOperationsQueries(
      addFulfillmentPacketQueries(
        JSON.parse(
          await readFile(
            resolve(root, 'business/inventory-orderfulfillment/sql.config.json'),
            'utf8',
          ),
        ),
      ),
    ),
    null,
    2,
  ) + '\n';
const theme = (await readFile(resolve(root, 'theme/tokens.css'), 'utf8')).replace(/\r\n/g, '\n');
if (digest(theme) !== 'c273a8d8666d1da96d83d4842810d05de5ec8f9de489e95933fdf3aa907a1e18')
  throw Error('PROTOTYPE_THEME_MISMATCH');
const result = await build({
  entryPoints: [resolve(source, 'live-entry.js')],
  write: false,
  bundle: true,
  plugins: [deliveryOperationsPlugin()],
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
});
const state = await readFile(resolve(source, 'live-model.mjs'), 'utf8');
const style = await readFile(resolve(source, 'theme.css'), 'utf8');
if (process.env.FULFILLMENT_SIMULATION_CONFIG) {
  const simulation = JSON.parse(await readFile(process.env.FULFILLMENT_SIMULATION_CONFIG, 'utf8'));
  if (
    simulation.endpoint !== 'http://127.0.0.1:3197/state' ||
    typeof simulation.token !== 'string' ||
    !simulation.runId
  )
    throw Error('SIMULATION_CONFIG_INVALID');
  html = html.replace(
    '</head>',
    `<script type="application/json" id="fulfillment-simulation-config">${JSON.stringify(simulation).replaceAll('<', '\\u003c')}</script></head>`,
  );
}
html = html
  .replace('</head>', () => `<style>${theme}\n${style}</style></head>`)
  .replace(
    '</body>',
    () =>
      `<script>${result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body>`,
  );
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'index.html'), html);
await writeFile(resolve(out, 'sql.config.json'), sqlConfig);
for (const file of ['plugin.json', 'page.json'])
  await cp(resolve(source, file), resolve(out, file));
await syncAgentResources(agent, out);
for (const file of ['agent-prompt.md', 'SOURCE.json', 'README.md'])
  await cp(resolve(agent, file), resolve(out, file), { recursive: true });
await writeFile(
  resolve(out, 'build-inputs.json'),
  JSON.stringify(
    {
      ...provenance,
      sourceConsumerCode: provenance.consumerCode,
      consumerCode: 'order01',
      presentationSha256: digest(await readFile(resolve(source, 'presentation.html'), 'utf8')),
      deliveryOperationsSha256: operationsSha256,
      sharedThemeSha256: digest(theme),
      stateSha256: digest(state),
      sqlConfigSha256: digest(sqlConfig),
      dataMode: 'GEA_GOVERNED_READONLY',
      themeBindingSha256: digest(style),
      channelBundleSha256: digest(result.outputFiles[0].text),
      htmlSha256: digest(html),
    },
    null,
    2,
  ) + '\n',
);
console.log('Built inventory-orderfulfillment governed page from Workbench and Manage');
await buildFulfillmentSalesWindow({ output: resolve(out, 'sales-window') });
