import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
const ui = resolve('business/inventory-apsplan/source');
const bundle = await build({
  stdin: {
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import {WarningViews} from './business/inventory-apsplan/source/app/warning-views';import {openAlertManagement} from './business/inventory-apsplan/source/app/monitor-management.js';import './business/inventory-apsplan/source/app/monitor-management.css';import Home from './business/inventory-apsplan/source/app/workbench-app';window.openManagement=(startNew=false)=>openAlertManagement(window.fixture.events,()=>{},startNew);createRoot(document.getElementById('root')).render(window.testHome?<Home initialWorkspace="intelligent" embedMode liveData/>:<WarningViews items={window.fixture.events} openCount={1} onDetail={()=>{}}/>);`,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  outfile: 'page.js',
  jsx: 'automatic',
  define: { APS_MOCK: 'false' },
  tsconfig: resolve(ui, 'tsconfig.json'),
  alias: {
    react: resolve(ui, 'node_modules/react'),
    'react-dom': resolve(ui, 'node_modules/react-dom'),
  },
  plugins: [
    {
      name: 'isolated-detection-api',
      setup(api) {
        api.onResolve({ filter: /^dsh-agent-manage\/aps-compute\/[a-z-]+$/ }, ({ path }) => ({
          path: resolve('../dsh-agent-manage/src/aps-compute', path.split('/').at(-1) + '.ts'),
        }));
        api.onResolve({ filter: /\/data\/use-workspace$/ }, ({ path }) => ({
          path,
          namespace: 'workspace-fixture',
        }));
        api.onLoad({ filter: /.*/, namespace: 'workspace-fixture' }, () => ({
          contents: `export function useWorkspace(){return {data:{start:'2026-11-01',end:'2026-11-11',granularity:'month',sections:[],readAt:'2026-11-11',limitations:[]},previous:null,annual:null,busy:false,comparisonBusy:false,error:''};}`,
        }));
        api.onResolve({ filter: /\/agent-query$/ }, ({ path }) => ({
          path,
          namespace: 'calendar-fixture',
        }));
        api.onLoad({ filter: /.*/, namespace: 'calendar-fixture' }, () => ({
          contents: `export function createAgentQueries(){return{read:async()=>({rows:[{day:'20261111'}]})}};`,
        }));

        api.onResolve({ filter: /\/shared\/channel\.js$/ }, ({ path }) => ({
          path,
          namespace: 'detection-fixture',
        }));
        api.onLoad({ filter: /.*/, namespace: 'detection-fixture' }, () => ({
          contents: `export const call=async(method,input)=>{window.calls.push({method,input});if(window.pendingDetection)return new Promise(resolve=>window.pendingReads.push(resolve));if(window.backendUnavailable)throw Error('预警后台尚未配置');if(input?.op==='close-events'&&window.closeBatch)return window.closeBatch(input);if(input?.op==='retry-notification'&&window.retryNotification)return window.retryNotification(input);return window.fixture};export const ask=async()=>{};export const draft=async()=>{};export const publish=async()=>{};export const action=()=>()=>{};export const reportElements=()=>()=>{};export const ready=Promise.resolve();`,
        }));
      },
    },
  ],
});
test('预警筛选、检测任务操作列及执行记录在桌面和窄屏可操作', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('http://alert.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.calls = [];
    window.fixture = {
      tasks: [
        {
          id: 'task-1',
          metric: '订单满足率',
          scope: '品类',
          frequency: '每天09:00',
          description: '低于95%时预警',
          definedBy: '测试设置人',
          enabled: true,
        },
      ],
      runs: [
        {
          id: 'run-1',
          at: '2026-11-12T01:00:00Z',
          name: '订单满足率检测',
          status: '成功',
          created: 1,
          result: '新增1，更新0，恢复0，数据未更新0',
        },
      ],
      events: [
        {
          id: 'event-1',
          scope: '汤圆',
          metric: '订单满足率 86.04百分比',
          metricName: '订单满足率',
          value: 86.04,
          unit: '百分比',
          target: '95百分比',
          level: '预警',
          eventStatus: '活跃',
          first: '2026-12-09T07:53:42.010Z',
          period: '2026-11',
          cutoff: '2026-11-11',
          range: '健康>95%',
        },
        {
          id: 'event-2',
          scope: '饺子',
          metric: '订单满足率 98%',
          eventStatus: '已关闭',
          closedAt: '2026-11-11T01:00:00Z',
        },
      ],
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await expect(page.getByText('汤圆', { exact: true })).toBeVisible();
  await expect(page.getByText('86.04%', { exact: true })).toBeVisible();
  await expect(page.getByText('目标 95%', { exact: true })).toBeVisible();
  await expect(page.getByText('首次触发 2026-12-09 15:53:42')).toBeVisible();
  await page.locator('.warning-status-filter summary').click();
  await page.getByRole('button', { name: '已关闭（含历史恢复）', exact: true }).click();
  await expect(page.getByText('饺子', { exact: true })).toBeVisible();
  await expect(page.getByText('汤圆', { exact: true })).toHaveCount(0);
  await page.locator('.warning-status-filter summary').click();
  await page.getByRole('button', { name: '全部状态', exact: true }).click();
  await expect(page.getByText('汤圆', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '列表', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: '预警状态', exact: true })).toBeVisible();

  await expect(page.locator('.warning-view-table')).toContainText('86.04%');
  await expect(page.locator('.warning-view-table')).toContainText('2026-12-09 15:53:42');
  await page.evaluate(() => window.openManagement());
  const dialog = page.getByRole('dialog', { name: '预警管理' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '测试设置人', exact: true })).toBeVisible();
  const alignment = await dialog.locator('table').evaluate((table) => {
    const head = table.querySelector('thead th:last-child').getBoundingClientRect(),
      cell = table.querySelector('tbody td:last-child').getBoundingClientRect();
    return {
      head: head.x,
      cell: cell.x,
      display: getComputedStyle(table.querySelector('tbody td:last-child')).display,
    };
  });
  assert.equal(alignment.display, 'table-cell');
  assert.ok(Math.abs(alignment.head - alignment.cell) < 2);
  await dialog.getByRole('tab', { name: '执行记录' }).click();
  await expect(dialog.getByText('新建预警卡片 1 条', { exact: true })).toBeVisible();
  await dialog.getByRole('tab', { name: '指标预警' }).click();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(dialog.getByRole('button', { name: '修改', exact: true })).toBeAttached();
  await mkdir('.runtime/alert-client-evidence', { recursive: true });
  await page.screenshot({
    path: '.runtime/alert-client-evidence/management-narrow.png',
    fullPage: true,
  });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => {
    window.backendUnavailable = true;
    window.alert = () => {};
    return window.openManagement();
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('预警后台尚未配置');
  await expect(dialog.getByRole('button', { name: '重新连接', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('执行记录可以在表格顶部横向滚动，分页保持在可视区域', async (t) => {
  const browser = await chromium.launch({
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 560 } });
  await page.route('http://alert.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.calls = [];
    window.fixture = {
      events: [],
      tasks: [],
      runs: Array.from({ length: 11 }, (_, index) => ({
        id: 'run-' + index,
        at: '2026-11-23T01:00:00Z',
        name: '测试记录 ' + (index + 1),
        status: '成功',
        actualModel: { model: '测试模型', provider: '测试服务' },
      })),
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => window.openManagement());
  const dialog = page.getByRole('dialog', { name: '预警管理' });
  await dialog.getByRole('tab', { name: '执行记录' }).click();
  const table = dialog.locator('.am-run-table');
  const next = dialog.getByRole('button', { name: '下一页' });

  for (const width of [1280, 700]) {
    await page.setViewportSize({ width, height: 560 });
    const layout = await table.evaluate((scrollport) => {
      const bounds = scrollport.getBoundingClientRect();
      const panel = scrollport.closest('.am-panel').getBoundingClientRect();
      const lastRow = scrollport.querySelector('tbody tr:last-child').getBoundingClientRect();
      const styles = getComputedStyle(scrollport);
      return {
        bottom: bounds.bottom,
        visibleBottom: Math.min(panel.bottom, innerHeight),
        lastRowBottom: lastRow.bottom,
        scrollbarHeight:
          scrollport.offsetHeight -
          scrollport.clientHeight -
          parseFloat(styles.borderTopWidth) -
          parseFloat(styles.borderBottomWidth),
        scrollTop: scrollport.scrollTop,
      };
    });
    assert.ok(layout.bottom <= layout.visibleBottom);
    assert.ok(layout.lastRowBottom > layout.bottom);
    assert.ok(layout.scrollbarHeight > 0, JSON.stringify(layout));
    assert.equal(layout.scrollTop, 0);
    await expect(next).toBeInViewport();
    const pager = dialog.getByRole('navigation', { name: '执行记录分页' });
    await expect(pager).toHaveCSS('column-gap', '8px');
    const current = pager.locator('[aria-current="page"]');
    await expect(current).toHaveCSS('height', '32px');
    await expect(current).toHaveCSS('width', '32px');
    await expect(next).toHaveCSS('border-top-width', '1px');
    await expect(next).toHaveCSS('border-radius', '8px');
  }

  const thumb = await table.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const styles = getComputedStyle(el);
    const bottom = parseFloat(styles.borderBottomWidth);
    const top = parseFloat(styles.borderTopWidth);
    return {
      x: bounds.left + 32,
      y: bounds.bottom - bottom - (el.offsetHeight - el.clientHeight - top - bottom) / 2,
    };
  });
  await page.mouse.move(thumb.x, thumb.y);
  await page.mouse.down();
  await page.mouse.move(thumb.x + 90, thumb.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  const previousLeft = await table.evaluate(async (el) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    el.scrollTo({ left: 160, top: 120, behavior: 'instant' });
    return el.scrollLeft;
  });
  await next.click();
  await expect(table.getByText('测试记录 11', { exact: true })).toBeVisible();
  assert.deepEqual(await table.evaluate((el) => [el.scrollLeft, el.scrollTop]), [previousLeft, 0]);
  await expect(dialog.getByRole('button', { name: '上一页' })).toBeInViewport();
  await table.focus();
  await table.press('ArrowRight');
  await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(previousLeft);
  await dialog.getByRole('button', { name: '当前第 2 页，点击输入页码' }).click();
  const jump = dialog.getByRole('textbox', { name: '输入页码' });
  await expect(jump).toHaveCSS('width', '36px');
  await jump.fill('1');
  await jump.press('Enter');
  await expect(table.getByText('测试记录 1', { exact: true })).toBeVisible();
  const size = dialog.getByRole('button', { name: '每页条数' });
  await expect(size).toHaveCSS('height', '36px');
  await size.focus();
  await size.press('ArrowDown');
  const option = dialog.getByRole('option', { name: '20 条/页' });
  await expect(option).toHaveCSS('border-top-width', '0px');
  await table.evaluate((el) => el.scrollBy({ left: 30, behavior: 'instant' }));
  await option.click();
  await expect(next).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '上一页' })).toBeDisabled();
  await expect(dialog.getByText('共 1 页', { exact: true })).toBeVisible();
  await table.evaluate((el) => el.scrollTo({ left: 0, top: 0, behavior: 'instant' }));
  await page.setViewportSize({ width: 1280, height: 850 });
  await mkdir('.runtime/alert-client-evidence', { recursive: true });
  await dialog.screenshot({ path: '.runtime/alert-client-evidence/run-pagination.png' });
});

test('后台不可用时正式智能工作台保留原入口且不显示模拟建议', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://alert.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.testHome = true;
    window.calls = [];
    window.backendUnavailable = true;
    window.fixture = { events: [] };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await expect(page.getByRole('button', { name: '预警管理', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: '动作完成不等于问题解决', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '进入管理后台', exact: false })).toBeVisible();
  await expect(page.getByText('模拟示例', { exact: false })).toHaveCount(0);
  assert.equal(
    await page.evaluate(() => window.calls.filter((c) => c.method === 'detection').length),
    1,
  );
});

test('执行记录按任务 ID 切换并定位到正确的检测任务行', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 650 } });
  await page.route('http://alert.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.calls = [];
    const at = '2026-11-23T01:00:00Z';
    window.fixture = {
      events: [],
      tasks: Array.from({ length: 24 }, (_, i) => ({
        id: 'task-' + i,
        metric: '当前库存（基地库存）',
        scope: '基地',
        description: '任务配置 ' + i,
        enabled: true,
      })),
      runs: [
        { id: 'r-current', taskId: 'task-23', name: '执行时的任务标题', at, status: '成功' },
        { id: 'r-deleted', taskId: 'deleted', name: '已删除的历史任务', at, status: '成功' },
        { id: 'r-unlinked', name: '未关联的历史任务', at, status: '成功' },
      ],
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => window.openManagement());
  const dialog = page.getByRole('dialog', { name: '预警管理' });
  const tasks = dialog.getByRole('tab', { name: '指标预警' });
  const runs = dialog.getByRole('tab', { name: '执行记录' });
  const link = dialog.getByRole('button', { name: '执行时的任务标题' });
  const row = dialog.getByRole('row').filter({ hasText: '任务配置 23' });
  const indicator = row.getByRole('cell').first();

  await runs.click();
  for (const name of ['已删除的历史任务', '未关联的历史任务']) {
    await expect(dialog.getByRole('cell', { name, exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await link.click();
  await expect(tasks).toHaveAttribute('aria-selected', 'true');
  await expect(indicator).toBeInViewport();
  await expect(indicator).toBeFocused();
  await expect(row).toHaveClass('am-located-task');
  await expect(dialog.locator('.am-located-task')).toHaveCount(1);

  await page.setViewportSize({ width: 640, height: 570 });
  await runs.click();
  await link.focus();
  await link.press('Enter');
  await expect(dialog.getByRole('tabpanel', { name: '指标预警' })).toBeVisible();
  await expect(indicator).toBeInViewport();
  await expect(indicator).toBeFocused();
  const calls = await page.evaluate(() => window.calls.map(({ input }) => input?.op));
  assert.equal(calls.filter((op) => op === 'recheck-warning-access').length, 1);
  const reads = calls.filter((op) => op !== 'recheck-warning-access');
  assert.ok(reads.length > 0 && reads.every((op) => op === 'list'));
});

test('执行记录区分检测与发送，详情仅允许补发明确失败的通知', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 700, height: 560 } });
  await page.clock.install();
  await page.route('http://alert.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    const delivery = (runId, recipientName, status = '已发送', kind = 'new') => ({
      runId,
      recipientName,
      status,
      kind,
    });
    window.calls = [];
    const failedBatch = 'f'.repeat(32);
    window.retryNotification = ({ runId, batchId }) => {
      const job = window.fixture.events[0].notifications.find(
        (entry) => entry.runId === runId && entry.batchId === batchId,
      );
      job.status = '待发送';
      return { status: job.status };
    };
    window.fixture = {
      tasks: [{ id: 'task', metric: '订单满足率' }],
      runs: [
        {
          id: 'sent',
          taskId: 'task',
          name: '本次检测',
          at: '2026-11-23T01:00:00Z',
          status: '成功',
          result: '新增2，更新0，恢复0，数据未更新0',
        },
        { id: 'old', name: '健康检测', at: '2026-11-22T01:00:00Z', status: '成功', created: 0 },
      ],
      events: [
        {
          notifications: [
            delivery('sent', '王一'),
            delivery('sent', '许<测试>'),
            delivery('sent', '陈三', '待发送'),
            {
              ...delivery('sent', '发送失败人', '发送失败'),
              batchId: failedBatch,
              error: '账号不可用',
            },
            { ...delivery('sent', '待核实人', '待核实'), batchId: 'e'.repeat(32) },
            delivery('sent', '联调接收人', '已发送', 'test'),
            delivery('sent', null),
            { ...delivery('sent', '没有回执人'), transport: 'shared-feishu-app' },
          ],
        },
        { notifications: [delivery('sent', '王一'), delivery('other', '另一轮接收人')] },
      ],
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => window.openManagement());
  const dialog = page.getByRole('dialog', { name: '预警管理' });
  await dialog.getByRole('tab', { name: '执行记录' }).click();
  const table = dialog.getByRole('table');
  const headers = table.getByRole('columnheader');
  assert.deepEqual((await headers.allTextContents()).slice(5, 8), [
    '检测状态',
    '发送对象',
    'AI上下文',
  ]);
  const sent = table.getByRole('row', { name: /本次检测/ });
  const healthy = table.getByRole('row', { name: /健康检测/ });
  const recipients = sent.locator('.am-run-recipients');
  await recipients.scrollIntoViewIfNeeded();
  await expect(recipients).toBeInViewport();
  await expect(recipients).toContainText('王一、许<测试>');
  await expect(recipients).toContainText('发送失败 · 待核实 · 待发送');
  await expect(recipients).not.toContainText('联调接收人');
  await expect(recipients).not.toContainText('没有回执人');
  await expect(healthy.getByRole('cell', { name: '成功', exact: true })).toHaveCount(1);
  await expect(healthy.getByRole('cell', { name: '-', exact: true })).toHaveCount(1);
  await page.evaluate(() => {
    window.fixture.events[0].notifications[2].status = '已发送';
  });
  await page.clock.fastForward(6000);
  await expect(recipients).toContainText('王一、许<测试>、陈三');
  await sent.getByRole('button', { name: '查看', exact: true }).click();
  const result = page.getByRole('dialog', { name: '执行结果' });
  await expect(result.getByText('账号不可用', { exact: false })).toBeVisible();
  await expect(result.getByRole('button', { name: /补发/ })).toHaveCount(1);
  const retry = result.getByRole('button', { name: '补发给发送失败人' });
  await retry.focus();
  await retry.press('Enter');
  await expect(result.getByRole('status')).toHaveText('已加入补发队列');
  await expect(result.getByRole('button', { name: /补发/ })).toHaveCount(0);
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter(({ input }) => input?.op === 'retry-notification')
        .map(({ input }) => input),
    ),
    [{ op: 'retry-notification', runId: 'sent', batchId: 'f'.repeat(32) }],
  );
  await page.evaluate(() => {
    const job = window.fixture.events[0].notifications.find(
      (entry) => entry.batchId === 'f'.repeat(32),
    );
    Object.assign(job, {
      transport: 'shared-feishu-app',
      status: '已发送',
      messageId: 'om_retried',
      error: undefined,
    });
  });
  await page.clock.fastForward(6000);
  await expect(result.getByText('回执 om_retried', { exact: false })).toBeVisible();
  await expect(result.getByRole('status')).toHaveText('补发已获飞书回执');
  await expect(result).toContainText('尚未确认已读');
  await expect(result).toContainText('思念GEA-测试');
  await expect(result.getByText('待核实人 · 待核实')).toBeVisible();
  await expect(result.getByText('没有回执人 · 待核实')).toBeVisible();
  await expect(recipients).toContainText('发送失败人');
});

test('两个正式入口在后台未配置时立即显示可重试窗口，不依赖浏览器提示框', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('http://alert.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.testHome = true;
    window.calls = [];
    window.backendUnavailable = true;
    window.fixture = { events: [], tasks: [], runs: [] };
    window.alert = () => {};
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  for (const name of ['预警管理', '＋ 新增检测']) {
    await page.getByRole('button', { name, exact: true }).click();
    if (name === '＋ 新增检测') await page.locator('[data-create-role]').click();
    const dialog = page.getByRole('dialog', { name: '预警管理', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText('预警后台尚未配置');
    await expect(dialog.getByRole('button', { name: '重新连接', exact: true })).toBeVisible();
    await expect(dialog.locator('[data-new]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});

test('后台等待时可关闭，重复点击不叠窗，重新连接后进入原新增流程', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('http://alert.test/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  );
  await page.goto('http://alert.test/');
  await page.evaluate(() => {
    window.calls = [];
    window.pendingReads = [];
    window.pendingDetection = true;
    window.fixture = { events: [], tasks: [], runs: [] };
    window.alert = () => {};
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => {
    void window.openManagement();
    void window.openManagement();
  });
  const dialog = page.getByRole('dialog', { name: '预警管理', exact: true });
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByRole('status')).toContainText('正在连接预警后台');
  assert.equal(await page.evaluate(() => window.pendingReads.length), 1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => {
    window.pendingDetection = false;
    window.pendingReads[0](window.fixture);
  });
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => {
    window.backendUnavailable = true;
    void window.openManagement(true);
  });
  await page.locator('[data-create-metric]').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await page.evaluate(() => {
    window.backendUnavailable = false;
  });
  await dialog.getByRole('button', { name: '重新连接', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: '指标预警', selected: true })).toBeVisible();
  await expect(dialog.locator('.am-form')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '选择指标', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('预警批量关闭可跨页、切换视图、取消和重试，历史记录不可选', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  host.setDefaultTimeout(5000);
  const attached = host.waitForEvent('frameattached');
  await host.setContent(
    '<iframe sandbox="allow-scripts allow-downloads" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="<!doctype html><html class=aps-plugin-host lang=zh-CN><body><div id=root></div></body></html>"></iframe>',
  );
  const page = await attached;
  await page.waitForSelector('#root', { state: 'attached' });
  await page.evaluate(() => {
    window.testHome = true;
    window.calls = [];
    const events = Array.from({ length: 16 }, (_, i) => ({
      id: 'alert-' + i,
      metric: '订单满足率 92%',
      metricName: '订单满足率（分仓库存）',
      scope: '分仓' + i,
      value: 92,
      unit: '%',
      target: '95%',
      first: '2026-12-09T07:53:42.010Z',
      lastChecked: '2026-12-10T07:53:42.010Z',
      eventStatus: i < 13 ? '活跃' : i === 15 ? '已关闭' : '已恢复',
      pendingClose: i <= 13,
    }));
    window.fixture = { events, tasks: [], runs: [] };
    window.closeBatch = async ({ events: rows }) => {
      if (!window.allowClose) throw Error('模拟写入失败');
      const closedIds = rows.map((row) => row.id).slice(1);
      for (const event of events) if (closedIds.includes(event.id)) event.eventStatus = '已关闭';
      return { closedIds, closedAt: '2026-12-17T02:00:00Z' };
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  for (const path of [
    resolve(ui, 'reference/provided-board.css'),
    resolve(ui, 'app/data/plugin-host.css'),
    resolve('theme/tokens.css'),
    resolve(ui, '../theme.css'),
  ])
    await page.addStyleTag({ path });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  const panel = page.locator('.warning-views').first();
  const all = panel.getByRole('checkbox', { name: '全选本页' });
  const boxes = panel.getByRole('checkbox', { name: /选择 分仓/ });
  const batch = panel.getByRole('button', { name: /批量关闭/ });
  const modal = panel.getByRole('dialog');
  const requests = () =>
    page.evaluate(() =>
      window.calls.filter((c) => c.input?.op === 'close-events').map((c) => c.input.events),
    );
  const filter = async (name) => {
    await panel.locator('.warning-status-filter summary').click();
    await panel.getByRole('button', { name, exact: true }).click();
  };
  await expect(boxes).toHaveCount(12);
  await expect(batch).toBeDisabled();
  await boxes.first().focus();
  await host.keyboard.press('Space');
  assert.equal(await all.evaluate((node) => node.indeterminate), true);
  await panel.getByRole('button', { name: '列表', exact: true }).click();
  await expect(boxes.first()).toBeChecked();
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(boxes).toHaveCount(1);
  await all.check();
  await expect(batch).toContainText('2');
  await batch.click();
  await expect(modal.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(modal.getByRole('listitem')).toHaveCount(2);
  await host.keyboard.press('Escape');
  await expect(modal).not.toBeVisible();
  await expect(batch).toBeFocused();
  await filter('全部状态');
  await expect(batch).toBeDisabled();
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(boxes).toHaveCount(2);
  await panel.getByRole('button', { name: /全选筛选结果/ }).click();
  await expect(batch).toContainText('14');
  await batch.click();
  await modal.getByRole('button', { name: '取消' }).click();
  assert.deepEqual(await requests(), []);
  await panel.getByRole('button', { name: '清空选择' }).click();
  await expect(batch).toBeDisabled();
  await filter('异常中');
  await panel.getByRole('button', { name: '平铺', exact: true }).click();
  await all.check();
  await panel.getByRole('button', { name: /全选筛选结果/ }).click();
  await expect(batch).toContainText('13');
  await mkdir('.runtime/alert-client-evidence', { recursive: true });
  for (const width of [1280, 420]) {
    await host.setViewportSize({ width, height: 900 });
    const bar = panel.locator('.warning-batch-bar');
    await boxes
      .last()
      .evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(batch).toBeInViewport();
    assert.equal(
      await bar.evaluate(
        (n) => n.scrollWidth <= n.clientWidth && n.getBoundingClientRect().right <= innerWidth,
      ),
      true,
    );
    await host.screenshot({ path: '.runtime/alert-client-evidence/batch-' + width + '.png' });
    await panel
      .locator('.warning-views-toolbar')
      .evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await host.screenshot({ path: '.runtime/alert-client-evidence/selection-' + width + '.png' });
    await batch.click();
    await expect(modal).toBeVisible();
    assert.equal(
      await modal.evaluate(
        (n) => n.scrollWidth <= n.clientWidth && n.getBoundingClientRect().right <= innerWidth,
      ),
      true,
    );
    await modal.screenshot({ path: '.runtime/alert-client-evidence/close-' + width + '.png' });
    if (width === 1280) await host.keyboard.press('Escape');
  }
  const confirm = modal.getByRole('button', { name: '确认关闭' });
  await confirm.click();
  await expect(panel).toContainText('模拟写入失败');
  await expect(batch).toContainText('13');
  await page.evaluate(() => {
    window.allowClose = true;
  });
  await batch.click();
  await confirm.click();
  await expect(panel).toContainText('已关闭 12 条预警，另有 1 条已更新');
  await expect(boxes).toHaveCount(1);
  await expect(batch).toBeDisabled();
  const writes = await requests();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(
    writes[0].map((row) => row.id),
    Array.from({ length: 13 }, (_, i) => 'alert-' + i),
  );
  await filter('已恢复待关闭');
  await expect(boxes).toHaveCount(1);
  await all.check();
  await batch.click();
  await page.evaluate(() => {
    window.fixture.events[13].lastChecked = '2026-12-17T02:30:00Z';
    window.dispatchEvent(new Event('gea-detection-updated'));
  });
  await expect(batch).toBeDisabled();
  await confirm.click();
  await expect(panel).toContainText('所选预警已有更新');
  assert.equal((await requests()).length, 2);
  await filter('已关闭（含历史恢复）');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await expect(batch).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.events.push({
      ...window.fixture.events[0],
      id: 'old-alert',
      scope: '已删任务历史分仓',
      eventStatus: '已归档',
      pendingClose: false,
    });
    window.dispatchEvent(new Event('gea-detection-updated'));
  });
  await filter('已归档');
  await expect(panel).toContainText('已删任务历史分仓');
  await expect(panel).toContainText('已归档 · 任务已删除');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await expect(batch).toHaveCount(0);
  await filter('异常中');
  await expect(boxes).toHaveCount(1);
  await expect(panel).not.toContainText('已删任务历史分仓');
});

test('执行记录按人员筛选，缺数不计入异常，角色消息及缺数原因可以核对', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const host = await browser.newPage({ viewport: { width: 520, height: 710 } });
  host.setDefaultTimeout(5000);
  const attached = host.waitForEvent('frameattached');
  await host.setContent(
    '<iframe sandbox="allow-scripts allow-downloads" style="position:fixed;inset:0;width:100%;height:100%;border:0" srcdoc="<!doctype html><html class=aps-plugin-host lang=zh-CN><body><div id=root></div></body></html>"></iframe>',
  );
  const page = await attached;
  await page.waitForSelector('#root', { state: 'attached' });
  await page.evaluate(() => {
    window.calls = [];
    const gap = {
      objectName: '西南',
      objectKey: 'x',
      status: '暂无数据',
      value: null,
      unit: '天',
      missingReason: '日均需求为零',
      evidence: '分母为零',
    };
    const base = { at: '2026-11-24T01:00:00Z', status: '部分成功', result: '部分缺数' };
    window.fixture = {
      tasks: [],
      events: [],
      runs: [
        {
          ...base,
          id: 'regular',
          name: '周转天数检测',
          response: {
            results: [
              gap,
              { ...gap, objectKey: 'y', objectName: '郑州', status: '预警', value: 12 },
            ],
          },
        },
        {
          ...base,
          id: 'role-479',
          taskId: 'task-5',
          name: '小林的角色预警',
          kind: 'role',
          recipient: { name: '小林', id: '204' },
          delivery: { status: '已发送', messageId: 'om_mock' },
          roleResult: {
            metrics: [
              {
                metricName: '展望周转',
                unassigned: ['未分配品类'],
                outsideDirectory: 2,
                level: '暂无数据',
                objects: [{ ...gap, actualValue: null, level: '暂无数据' }],
              },
              {
                metricName: '订单满足率',
                level: '预警',
                objects: [
                  { objectName: '饺子', actualValue: 93.96024787216199, unit: '%', level: '预警' },
                ],
              },
            ],
          },
        },
      ],
    };
  });
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text });
  await page.evaluate(() => window.openManagement());
  const panel = page.getByRole('dialog', { name: '预警管理' });
  await panel.getByRole('tab', { name: '执行记录' }).click();
  const result = page.getByRole('dialog', { name: '执行结果' });
  await panel
    .getByRole('row', { name: /周转天数检测/ })
    .getByRole('button', { name: '查看', exact: true })
    .click();
  await expect(result).toContainText('异常 1 个，健康 0 个，暂无数据 1 个');
  await expect(result).toContainText('日均需求为零');
  await expect(result).not.toContainText('检测值 0天');
  await host.keyboard.press('Escape');
  await panel.getByRole('button', { name: '人员预警', exact: true }).click();
  await panel.getByLabel('搜索接收人').fill('204');
  await panel.getByRole('button', { name: '筛选记录' }).click();
  await expect(panel.getByRole('row', { name: /周转天数检测/ })).toHaveCount(0);
  const role = panel.getByRole('row', { name: /小林.*204.*展望周转/ });
  await expect(role).toContainText('已发送');
  for (const [input, count] of [
    ['其他批次', 0],
    ['展望周转', 1],
    ['role-479', 1],
    ['task-5 / role-479', 1],
  ]) {
    await panel.getByLabel('搜索接收人').fill(input);
    await panel.getByRole('button', { name: '筛选记录' }).press('Enter');
    await expect(role).toHaveCount(count);
  }
  await role.getByRole('button', { name: '详情', exact: true }).click();
  await expect(result).toContainText('展望周转');
  await expect(result).toContainText('未分配品类');
  await expect(result).toContainText('授权组织目录外 2 组');
  await expect(result).toContainText('role-479');
  await expect(result).toContainText('检测值 93.96%');
  await expect(result).toContainText('日均需求为零');
  await expect(result).toContainText('已发送');
});
