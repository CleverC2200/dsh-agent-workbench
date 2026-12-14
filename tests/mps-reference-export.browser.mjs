import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
import { mpsComputePlugin } from '../scripts/mps-compute-build.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';

test('report reference preparation remains cancellable and a fresh export preserves both tables', async (t) => {
  const output = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {createPortal} from 'react-dom';
        import {createWorkflow} from './static/mps/source/workflow-view.js';
        import {buildMpsWorkflow} from './static/mps/source/workflow-inputs.js';
        import {workflowPerformanceInput} from './tests/helpers/mps-workflow-fixture.mjs';
        import {createTablePresentation} from './static/mps/source/table-presentation.js';
        const sample=workflowPerformanceInput(80);
        sample.draft.files={};
        const result=buildMpsWorkflow(sample.draft,sample.relations,sample.shipment,sample.evaluation);
        const View=createWorkflow(React,()=>{}, {createPortal,Dialog:()=>null,Upload:()=>null,downloadCsv(){},downloadAmounts(){}});
        const {Provider}=createTablePresentation(React);
        createRoot(document.getElementById('root')).render(React.createElement(Provider,{draft:sample.draft},React.createElement(View,{
          step:'report',draft:sample.draft,result,relations:sample.relations,shipmentSnapshot:sample.shipment,scopeGeneration:1,update(){},
          evaluation:{draft:sample.draft,result,relations:sample.relations,shipmentSnapshot:sample.shipment,scopeGeneration:1,at:'验收时间'},
        })));
      `,
    },
    plugins: [await mpsComputePlugin()],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: output.outputFiles[0].text });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const downloads = [];
  page.on('download', (download) => downloads.push(download));
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const status = document.querySelector('.mps-export-status');
      if (!status?.textContent.includes('整理需求推导参考')) return;
      observer.disconnect();
      status.querySelector('button').click();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const button = page.getByRole('button', { name: '导出产销存结果', exact: true });
  await button.click();
  await expect(page.locator('.mps-export-status')).toContainText('已取消导出');
  await page.waitForTimeout(300);
  assert.equal(downloads.length, 0);
  const pending = page.waitForEvent('download');
  await button.click();
  const download = await pending;
  const main = await mpsDownloadText(await download.path(), '产销存结果');
  const reference = await mpsDownloadText(await download.path(), '需求推导参考');
  assert.match(main, /产品编码,产品名称/);
  assert.match(main, /,0,产品A,/);
  assert.match(reference, /需求推导产销存参考/);
  assert.match(reference, /全版本汇总，需求推导参考/);
  assert.equal(downloads.length, 1);
  assert.deepEqual(errors, []);
});
