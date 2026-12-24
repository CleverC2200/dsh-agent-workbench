import test from 'node:test';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';
const bundle = await build({
  stdin: {
    contents: `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {RolePanel} from './app/role-warning.jsx';
 window.mount=(state)=>createRoot(document.getElementById('root')).render(<RolePanel count={0} state={state}/>);
 `,
    loader: 'jsx',
    resolveDir: process.cwd() + '/business/inventory-apsplan/source',
  },
  bundle: true,
  write: false,
  outfile: 'page.js',
});
test('角色卡片和列表共享对象历史，按次切换并展开本人消息', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(3500);
  await page.setContent('<!doctype html><html lang="zh-CN"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => {
    const task = {
      id: 't',
      kind: 'role',
      recipient: { name: '接收人甲', id: '10001' },
      enabled: true,
      configVersion: 2,
      frequency: '每天 09:00',
      metrics: [
        { metricName: '订单满足率', scope: { 基地: '全部' } },
        { metricName: '作废率', scope: { 基地: '华东' } },
      ],
    };
    const runs = [1, 2, 3].map((i) => ({
      id: 'r' + i,
      kind: 'role',
      configVersion: 2,
      recipient: task.recipient,
      taskId: 't',
      status: '成功',
      at: '2026-12-2' + i + ' 09:00:00',
      roleResult: {
        counts: { 健康: 1, 严重: 1, 预警: 0 },
        metrics: task.metrics.map((m, k) => ({
          ...m,
          level: k ? '健康' : '严重',
          objects: (k ? ['华东'] : ['华东', '郑州']).map((objectName, n) => ({
            objectName,
            objectId: objectName,
            objectType: '基地',
            unit: '%',
            actualValue: k ? 0 : 80 + n + i,
            level: k ? '健康' : '严重',
            analysis: '示例分析' + objectName,
            dataDate: '2026-12-2' + i,
          })),
        })),
      },
      delivery: {
        id: 'd' + i,
        status: '已发送',
        messageId: 'om_' + i,
        card: { header: { title: { content: '汇总预警' } } },
      },
    }));
    for (let i = 1; i <= 10; i++)
      runs.push({
        ...runs[0],
        id: 'earlier' + i,
        at: '2026-12-' + (10 + i) + ' 09:00:00',
        delivery: undefined,
      });
    window.mount({ tasks: [task], runs });
  });
  await page.getByRole('tab', { name: /指标预警/ }).press('ArrowRight');
  await page.getByRole('button', { name: '列表' }).click();
  await expect(page.locator('table tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: '平铺' }).click();
  await page.locator('.rd-card').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-check]')).toHaveText('83%');
  await dialog.getByRole('button', { name: '检测对象' }).click();
  await page.getByRole('option', { name: /郑州/ }).click();
  await expect(dialog.locator('[data-check]')).toHaveText('84%');
  await expect(dialog.locator('.rd-chart circle')).toHaveCount(12);
  await dialog.locator('.rd-history button').last().click();
  await expect(dialog.locator('.rd-chart circle')).toHaveCount(1);
  await expect(dialog.locator('[data-check]')).toHaveText('82%');
  await dialog.getByRole('button', { name: /作废率/ }).click();
  await expect(dialog.getByRole('button', { name: '检测对象' })).toHaveCount(0);
  await dialog.getByRole('tab', { name: /消息记录/ }).click();
  await dialog.locator('summary').first().click();
  await expect(dialog.locator('details[open]')).toContainText('om_3');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
