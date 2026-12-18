import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

test('report deletions confirm and persist inside the production iframe sandbox', async (t) => {
  const source = await readFile('prototypes/inventory-orderworkbench/entry.js', 'utf8');
  const bundle = await build({
    stdin: {
      contents:
        source +
        `
        window.deleteTest = {
          async prepare(edits) {
            await persistence.open({kind:'month',start:'2026-11-01',end:'2026-12-01'},new AbortController().signal);
            reportLoaded = true;
            restoreReportEdits(edits);
            renderWorkbenchReferenceLinks();
            renderWorkbenchDimensions();
          },
          edits: () => structuredClone(reportEdits()),
          render: () => renderImportedImprovements(),
          changePeriod: () => { selectedWeek = '2000-01-03'; },
          openDirector: (mode='week', key='') => {
            periodMode=mode;
            workbenchPerformance['director-performance'].monthly.rows=[['月度总监','郑州']];
            workbenchPerformance['director-performance'].weekly.rows=[['刘成胜','郑州'],['庞丽娟','郑州'],['刘成胜','华南'],['全国合计',''],['归属待补全','郑州']];
            openWorkbenchUnmetAdd('director',null,key);
          },
        };
      `,
      sourcefile: 'entry.js',
      resolveDir: resolve('prototypes/inventory-orderworkbench'),
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    define: { ORDER_WORKBENCH_METRIC_VERSION: '0' },
    plugins: [
      {
        name: 'isolated-workspace',
        setup(api) {
          api.onResolve({ filter: /(?:^|\/)channel\.js$/ }, () => ({
            path: 'channel',
            namespace: 'test',
          }));
          api.onResolve({ filter: /(?:^|\/)live-source\.js$/ }, () => ({
            path: 'live',
            namespace: 'test',
          }));
          api.onLoad({ filter: /.*/, namespace: 'test' }, ({ path }) => ({
            contents:
              path === 'channel'
                ? `export const ready=new Promise(()=>{});export const call=(method,request)=>window.testWorkspace(method,request);export const ask=async()=>{};export const draft=async()=>{};export const currentSessionId=()=> 'delete-test';export const reportElements=()=>()=>{};`
                : `export const loadWorkbenchFacts=async()=>{};export const loadWorkbenchSkuPage=async()=>{};export const loadWorkbenchProvinceOrderCounts=async()=>{};export const loadWorkbenchProvinceCancellationReasons=async()=>{};export const loadWorkbenchProvinceMetric=async()=>{};`,
          }));
        },
      },
    ],
  });
  const setup = `
    window.writes=[];window.savedEdits=null;window.loadedEdits={};
    window.testWorkspace=async(method,request)=>{
      if(request.operation==='load')return {version:0,editVersion:0,report:{edits:window.loadedEdits},scope:{key:'test-only'}};
      window.writes.push(structuredClone(request));window.savedEdits=structuredClone(request.report.edits);
      return {saved:true,requestId:request.requestId,version:request.expectedVersion+1};
    };
  `;
  const html = (await readFile('prototypes/inventory-orderworkbench/index.html', 'utf8'))
    .replace('__SHARED_THEME_RESOURCE__', await readFile('theme/tokens.css', 'utf8'))
    .replace(
      '__ORDER_THEME__',
      await readFile('prototypes/inventory-orderworkbench/theme.css', 'utf8'),
    )
    .replace(
      '__ORDER_ENTRY__',
      (setup + bundle.outputFiles[0].text).replace(/<\/script/gi, '<\\/script'),
    );
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(5000);
  await page.route('https://workbench.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
  );
  await page.goto('https://workbench.test/');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let nativeDialogs = 0;
  page.on('dialog', async (dialog) => {
    nativeDialogs++;
    await dialog.dismiss();
  });
  const initial = {
    improvements: [
      [
        [
          { text: '手工措施', className: '' },
          { text: '改善内容', className: '' },
          { text: '对应问题', className: '' },
        ],
      ],
    ],
    imports: [
      {
        batch: {
          batchId: 'fixture',
          summary: {},
          unmet: [],
          short: [{ key: 'short', direction: '导入短期', measure: '短期措施', issue: '问题' }],
          long: [{ key: 'long', mechanism: '导入长期', content: '长期机制', goal: '目标' }],
        },
      },
    ],
    references: [{ id: 'ref', name: '参考资料', url: 'https://example.com/' }],
    directors: [
      {
        id: 'note',
        director: '刘成胜',
        base: '郑州',
        title: '总监备注',
        reason: '原因',
        measure: '措施',
      },
    ],
    unmet: [
      {
        id: 'test',
        key: 'base:test',
        kind: 'base',
        entity: '郑州',
        title: '基地问题',
        reason: '原因',
        measure: '措施',
      },
    ],
  };
  async function mount(edits) {
    await page.setContent(
      '<iframe sandbox="allow-scripts allow-downloads allow-popups" style="width:100%;height:950px"></iframe>',
    );
    await page.locator('iframe').evaluate((el, value) => {
      el.srcdoc = value;
    }, html);
    await page.waitForFunction(() => document.querySelector('iframe').srcdoc.length > 0);
    const frame = page.frames().find((frame) => frame !== page.mainFrame());
    await frame.waitForFunction(() => window.deleteTest);
    await frame.evaluate(async (edits) => {
      window.loadedEdits = edits;
      await window.deleteTest.prepare(edits);
    }, edits);
    return frame;
  }
  for (const [label, selector, removed] of [
    [
      'manual improvement',
      '.wb-improvement-table tr:not([data-import-row]) [data-wb-improvement-delete]',
      (edits) => edits.improvements[0].length === 0,
    ],
    [
      'imported short',
      '[data-import-row="import-fixture-short-short"] [data-wb-improvement-delete]',
      (edits) => edits.importOverrides['import-fixture-short-short'] === null,
    ],
    [
      'imported long',
      '[data-import-row="import-fixture-long-long"] [data-wb-improvement-delete]',
      (edits) => edits.importOverrides['import-fixture-long-long'] === null,
    ],
    ['reference', '[data-wb-delete-reference="ref"]', (edits) => edits.references.length === 0],
    [
      'director note',
      '[data-wb-delete-director-note="note"]',
      (edits) => edits.directors.length === 0,
    ],
    [
      'unmet',
      '[data-wb-delete-unmet="base%3Aadded%3Atest"]',
      (edits) => edits.deleted.includes('base:added:test'),
    ],
  ])
    await t.test(label, async () => {
      let frame = await mount(initial);
      if (label === 'director note')
        await frame.locator('[data-wb-dimension-tab="director-performance"]').click();
      const button = frame.locator(selector).first();
      await button.click();
      assert.equal(await frame.locator('#wbUnmetDeleteOverlay').evaluate((el) => el.hidden), false);
      assert.equal(await frame.evaluate(() => window.writes.length), 0);
      await frame.locator('#wbUnmetDeleteCancel').click();
      assert.equal(await button.count(), 1);
      await button.click();
      await frame.locator('#wbUnmetDeleteConfirm').click();
      await frame.waitForFunction(() => window.savedEdits);
      const saved = await frame.evaluate(() => window.savedEdits);
      assert.ok(removed(saved));
      assert.equal(await button.count(), 0);
      frame = await mount(saved);
      if (label === 'director note')
        await frame.locator('[data-wb-dimension-tab="director-performance"]').click();
      assert.equal(await frame.locator(selector).count(), 0);
    });
  await t.test('Escape, close and period changes never confirm a pending deletion', async () => {
    const frame = await mount(initial);
    for (const action of ['escape', 'close', 'period']) {
      await frame.locator('[data-wb-delete-reference="ref"]').click();
      if (action === 'escape') await frame.locator('#wbUnmetDeleteCancel').press('Escape');
      if (action === 'close') await frame.locator('#wbUnmetDeleteClose').click();
      if (action === 'period') {
        await frame.evaluate(() => window.deleteTest.changePeriod());
        await frame.locator('#wbUnmetDeleteConfirm').click();
      }
      assert.equal(await frame.locator('[data-wb-delete-reference="ref"]').count(), 1);
      assert.equal(await frame.evaluate(() => window.writes.length), 0);
    }
  });
  await t.test(
    'director options come from the selected period even without existing unmet items',
    async () => {
      let frame = await mount({ unmet: [] });
      await frame.evaluate(() => window.deleteTest.openDirector());
      const options = await frame.locator('#wbUnmetEntity option').allTextContents();
      assert.deepEqual(options, ['请选择应责总监', '刘成胜', '庞丽娟']);
      await frame.locator('#wbUnmetEntity').selectOption('刘成胜');
      await frame.locator('#wbUnmetTitleInput').fill('满足率未达成');
      await frame.locator('#wbUnmetReasonInput').fill('原因');
      await frame.locator('#wbUnmetMeasureInput').fill('跟进措施');
      await frame.locator('#wbUnmetAddSubmit').click();
      await frame.waitForFunction(() => window.savedEdits);
      const saved = await frame.evaluate(() => window.savedEdits);
      assert.equal(saved.unmet[0].entity, '刘成胜');
      frame = await mount(saved);
      await frame.evaluate(
        (id) => window.deleteTest.openDirector('week', 'director:added:' + id),
        saved.unmet[0].id,
      );
      assert.equal(await frame.locator('#wbUnmetEntity').evaluate((el) => el.value), '刘成胜');
      await frame.locator('#wbUnmetAddCancel').click();
      await frame.evaluate(() => window.deleteTest.openDirector('month'));
      assert.deepEqual(await frame.locator('#wbUnmetEntity option').allTextContents(), [
        '请选择应责总监',
        '月度总监',
      ]);
    },
  );
  assert.equal(nativeDialogs, 0);
  assert.deepEqual(errors, []);
});
