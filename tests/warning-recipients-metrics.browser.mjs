import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

const output = await build({
  stdin: {
    contents:
      "import {openAlertManagement} from './business/inventory-apsplan/source/app/monitor-management.js';import {openWarningDetail} from './business/inventory-apsplan/source/app/warning-detail.js';import './business/inventory-apsplan/source/app/monitor-management.css';window.openWarning=async(startNew=true)=>{const pending=openAlertManagement([],()=>{},startNew);if(startNew)document.querySelector('[data-create-metric]').click();await pending};window.openWarningDetail=openWarningDetail;",
    resolveDir: process.cwd(),
    loader: 'js',
  },
  bundle: true,
  write: false,
  outfile: 'page.js',
  format: 'iife',
  jsx: 'automatic',
  alias: {
    react: resolve('business/inventory-apsplan/source/node_modules/react'),
    'react-dom': resolve('business/inventory-apsplan/source/node_modules/react-dom'),
  },
  platform: 'browser',
  plugins: [
    {
      name: 'owned-warning-fixture',
      setup(api) {
        api.onResolve({ filter: /shared\/channel\.js$/ }, () => ({
          path: 'channel',
          namespace: 'fixture',
        }));
        api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          resolveDir: process.cwd(),
          contents: `
      export const ask=async()=>{};
      export async function call(method,input){
        window.calls.push({method,input});
        if(input.op==='recheck-warning-access') return {paused:false};
        if(input.op==='list'){
          if(window.failRefresh)throw Error('暂时无法刷新列表');
          return{tasks:window.warningTasks,runs:window.warningRuns,events:[]};
        }
        if(input.op==='save'){
          await new Promise(resolve=>window.finishSave=resolve);
          if(window.saveError)throw Error(window.saveError);
          const existing=window.warningTasks.find(task=>task.id===input.task.id);
          const saved={...existing,...input.task};
          window.warningTasks=[saved];
          return saved;
        }
        if(input.op==='toggle'){
          if(window.toggleError)throw Error(window.toggleError);
          const task=window.warningTasks.find(task=>task.id===input.id);
          task.enabled=!task.enabled;
          return task;
        }
        if(input.op==='delete-run'){
          await new Promise(resolve=>window.finishDelete=resolve);
          if(window.deleteError)throw Error(window.deleteError);
          window.warningRuns=window.warningRuns.filter(run=>run.id!==input.runId);
          return {id:input.runId,deletedAt:new Date().toISOString()};
        }
        if(input.op==='delete'){
          await new Promise(resolve=>window.finishDelete=resolve);
          if(window.deleteError)throw Error(window.deleteError);
          const deleted=window.warningTasks.find(task=>task.id===input.id);
          window.warningTasks=window.warningTasks.filter(task=>task.id!==input.id);
          return deleted;
        }
        if(input.op==='run'){
          const task=window.warningTasks.find(task=>task.id===input.id);
          const run={id:'run-manual',runKey:'manual-test',taskId:task.id,name:task.metric+'检测',at:new Date().toISOString(),status:'执行中'};
          window.warningRuns.unshift(run);
          return{accepted:true,run};
        }
        if(input.op==='agents')return[{id:'gea-html-inventory-apsplan',name:'产销协同Agent'},{id:'gea-html-inventory-qll',name:'全链库存Agent'},{id:'gea-html-inventory-aqkc',name:'基地库存Agent'},{id:'gea-html-inventory-fc',name:'分仓库存Agent'}];
        if(input.op==='metric')throw Error('Fixed metric definitions must not require a backend request');
        if(input.op==='people')return{people:[{username:'10008447',realname:'刘壮壮',orgCodeTxt:'产品生成数智化组'}],hasMore:false};
        if(input.op==='recipient-check')return{mapped:true};
        throw Error('Unexpected fixture operation '+input.op);
      }`,
        }));
      },
    },
  ],
});
async function warningPage(t, tasks = [], { sandboxed = false } = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  let page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.route('http://warning-fixture.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><div id="root"></div>',
    }),
  );
  await page.goto('http://warning-fixture.test/');
  if (sandboxed) {
    const attached = page.waitForEvent('framenavigated', (frame) => !!frame.parentFrame());
    await page.setContent(
      '<iframe title="预警" sandbox="allow-scripts allow-downloads" src="http://warning-fixture.test/frame" style="width:100%;height:950px"></iframe>',
    );
    page = await attached;
  }
  await page.evaluate((tasks) => {
    window.calls = [];
    window.warningTasks = tasks;
    window.warningRuns = [];
  }, tasks);
  await page.addStyleTag({
    content: output.outputFiles.find((file) => file.path.endsWith('.css')).text,
  });
  await page.addScriptTag({
    content: output.outputFiles.find((file) => file.path.endsWith('.js')).text,
  });
  return page;
}

test('closing a warning announces the saved outcome and leaves the drawer open for a retry', async (t) => {
  const page = await warningPage(t);
  await page.evaluate(() => {
    window.openWarningDetail(
      { scope: '遂平', metric: '生产计划达成率', eventStatus: '活跃' },
      { period: '2026-12', cutoff: '2026-12-08' },
      () => {},
      () =>
        new Promise((resolve, reject) => {
          window.finishClosing = (message) => (message ? reject(new Error(message)) : resolve());
        }),
    );
  });
  const drawer = page.getByRole('dialog', { name: '预警详情' });
  const close = drawer.getByRole('button', { name: '关闭预警', exact: true });
  await close.click();
  await expect(drawer.getByRole('status')).toHaveText('正在关闭预警…');
  await expect(close).toBeDisabled();
  await page.evaluate(() => window.finishClosing('预警已经更新，请重试'));
  await expect(drawer.getByRole('status')).toHaveText('预警已经更新，请重试');
  await expect(close).toBeEnabled();
  await close.click();
  await page.evaluate(() => window.finishClosing());
  await expect(drawer).toHaveCount(0);
});

test('the trend shows the five newest checks in order with Shanghai timestamps and reveals earlier checks', async (t) => {
  const page = await warningPage(t);
  await page.evaluate(() => {
    const history = [6, 1, 5, 2, 7, 3, 4].map((day) => ({
      at: '2026-12-0' + day + 'T02:03:04.123Z',
      cutoff: '2026-12-0' + day,
      value: day + '%',
      status: '预警',
    }));
    window.openWarningDetail(
      { scope: '遂平', metric: '生产计划达成率', eventStatus: '活跃', history },
      { period: '2026-12', cutoff: '2026-12-07' },
      () => {},
    );
  });
  const points = page.locator('.wd-records circle');
  await expect(points).toHaveCount(7);
  await points.last().click();
  await expect(page.locator('[data-check]')).toHaveText('1%');
  await page.getByRole('button', { name: '2026-12-07 10:03:04' }).click();
  await expect(page.locator('[data-check]')).toHaveText('7%');
  await page.getByRole('button', { name: /消息记录/ }).click();
  await expect(page.locator('.wd-content')).toBeHidden();
  await page.getByRole('button', { name: /指标详情/ }).click();
  const trends = page.locator('.wd-trend > div:visible');
  await expect(trends).toHaveCount(5);
  await expect(trends.first()).toContainText('2026-12-03 10:03:04');
  await expect(trends.last()).toContainText('2026-12-07 10:03:04');
  await page.getByText('查看更早的 2 条趋势').click();
  await expect(trends).toHaveCount(7);
  await expect(page.locator('.wd-old-trend .wd-trend')).toContainText('2026-12-01 10:03:04');
  await expect(page.locator('.wd-table tbody tr').last()).toContainText('2026-12-07 10:03:04');
});

test('sandboxed task deletion confirms safely and reports the backend outcome', async (t) => {
  const frame = await warningPage(
    t,
    [
      {
        id: 'scheduled-delete',
        metric: '当前库存',
        scope: '品类',
        description: '检查库存',
        enabled: true,
        frequency: '每天 09:00',
      },
    ],
    { sandboxed: true },
  );
  await frame.page().setViewportSize({ width: 540, height: 900 });
  await frame.evaluate(() => {
    window.warningRuns = [
      {
        id: 'previous-run',
        taskId: 'scheduled-delete',
        name: '历史库存检测',
        at: '2026-11-20T01:00:00Z',
        status: '成功',
      },
    ];
    return window.openWarning(false);
  });
  const deletes = () =>
    frame.evaluate(() =>
      window.calls.filter(({ input }) => input.op === 'delete').map(({ input }) => input.id),
    );
  const button = frame.getByRole('button', { name: '删除', exact: true });
  const dialog = frame.getByRole('dialog', { name: '删除检测任务' });
  const confirm = dialog.getByRole('button', { name: '确认删除' });
  const cancel = dialog.getByRole('button', { name: '取消' });

  await button.click();
  await expect(dialog).toBeVisible({ timeout: 3000 });
  await expect(dialog).toContainText('当前库存 · 品类');
  await expect(cancel).toBeFocused();
  await frame.page().keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  assert.deepEqual(await deletes(), []);

  await button.click();
  await cancel.click();
  await expect(dialog).toBeHidden();
  assert.deepEqual(await deletes(), []);

  await frame.evaluate(() => {
    window.deleteError = '检测正在执行，请执行结束后再删除';
  });
  await button.click();
  await confirm.click();
  await expect(frame.getByRole('button', { name: '正在删除…', exact: true })).toBeDisabled();
  await frame.evaluate(() => window.finishDelete());
  await expect(frame.getByRole('alert')).toContainText('检测正在执行，请执行结束后再删除');
  await expect(button).toBeEnabled();
  assert.deepEqual(await deletes(), ['scheduled-delete']);

  await frame.evaluate(() => {
    window.deleteError = '';
    window.failRefresh = true;
  });
  await button.click();
  await confirm.click();
  await expect(frame.getByRole('button', { name: '正在删除…', exact: true })).toBeDisabled();
  await frame.evaluate(() => window.finishDelete());
  await expect(frame.getByRole('status')).toContainText('检测任务已删除');
  await expect(button).toHaveCount(0);
  assert.deepEqual(await deletes(), ['scheduled-delete', 'scheduled-delete']);
  await frame.getByRole('tab', { name: '执行记录' }).click();
  await expect(frame.getByText('历史库存检测', { exact: true })).toBeVisible();
});

test('scheduled task edits report progress, retain inputs on error, and acknowledge a saved change without a list refresh', async (t) => {
  const page = await warningPage(
    t,
    [
      {
        id: 'scheduled',
        metric: '当前库存',
        scope: '品类',
        description: '检查库存',
        enabled: true,
        notifyStrategy: 'off',
        frequency: '每天 09:00',
        schedule: { frequency: 'daily', time: '09:00' },
        agentPreset: 'gea-html-inventory-apsplan',
      },
    ],
    { sandboxed: true },
  );
  await page.evaluate(() => window.openWarning(false));
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '执行数字人' })).toHaveValue('全链库存Agent');
  await page.getByLabel('任务说明').fill('核实库存超标');
  await page.getByRole('button', { name: '执行小时' }).click();
  await page.getByRole('option', { name: '10', exact: true }).press('Enter');
  await page.getByRole('button', { name: '执行分钟' }).click();
  await page.getByRole('option', { name: '17', exact: true }).press('Enter');
  await expect(page.locator('[data-preview]')).toHaveText('每天 10:17 · 上海时区');
  assert.equal(
    await page.evaluate(() => window.calls.some(({ input }) => ['save', 'run'].includes(input.op))),
    false,
  );
  await page.getByRole('tab', { name: '执行记录' }).click();
  await page.getByRole('tab', { name: '指标预警' }).click();
  await expect(page.getByLabel('任务说明')).toHaveValue('核实库存超标');
  await page.evaluate(() => (window.saveError = '调度配置暂不可用'));
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  await page.evaluate(() => window.finishSave());
  await expect(page.getByRole('alert')).toHaveText('调度配置暂不可用');
  await expect(page.getByLabel('任务说明')).toHaveValue('核实库存超标');
  await page.evaluate(() => {
    window.saveError = '';
    window.failRefresh = true;
  });
  await page.getByRole('button', { name: '保存修改' }).press('Enter');
  await expect(page.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  await page.evaluate(() => window.finishSave());
  await expect(page.getByRole('status')).toContainText('检测任务已更新');
  await expect(page.getByText('核实库存超标', { exact: true })).toBeVisible();
  await expect(page.getByText('每天 10:17')).toBeVisible();
  const payloads = await page.evaluate(() =>
    window.calls.filter(({ input }) => input.op === 'save').map(({ input }) => input.task),
  );
  assert.equal(payloads.length, 2);
  assert.ok(
    payloads.every(
      (task) => task.schedule.timezone === 'Asia/Shanghai' && task.runImmediately === false,
    ),
  );
  assert.deepEqual(
    payloads.map(({ schedule }) => schedule.time),
    ['10:17', '10:17'],
  );
});

test('run now shows a new execution record immediately for an enabled scheduled task', async (t) => {
  const page = await warningPage(
    t,
    [
      {
        id: 'scheduled',
        metric: '当前库存',
        scope: '品类',
        description: '检查库存',
        enabled: true,
        frequency: '每天 09:00',
        schedule: { frequency: 'daily', time: '09:00' },
      },
    ],
    { sandboxed: true },
  );
  await page.evaluate(() => window.openWarning(false));
  await page.getByRole('button', { name: '立即执行' }).click();
  await expect(page.getByRole('tab', { name: '执行记录' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('status')).toContainText('本次检测已启动');
  await expect(page.getByRole('row', { name: /当前库存检测.*执行中/ })).toBeVisible();
  const calls = await page.evaluate(() => window.calls.filter(({ input }) => input.op === 'run'));
  assert.equal(calls.length, 1);
  await page.getByRole('tab', { name: '指标预警' }).click();
  await expect(page.getByText('每天 09:00')).toBeVisible();
  await expect(page.getByText(/最近执行.*手动执行中/)).toBeVisible();
  await expect(page.getByRole('button', { name: '执行中', exact: true })).toBeDisabled();
  await page.evaluate(() =>
    Object.assign(window.warningRuns[0], { status: '失败', result: '日均需求为零' }),
  );
  await page.getByRole('button', { name: '刷新预警' }).click();
  await expect(page.getByRole('status')).toContainText('日均需求为零');
  await expect(page.getByText(/最近执行.*手动失败/)).toBeVisible();
  await expect(page.getByRole('button', { name: '立即执行' })).toBeEnabled();
});
test('定时失败与待核实可在检测任务查看本次原因，不触发重跑', async (t) => {
  const frame = await warningPage(
    t,
    [
      { id: 'progress', metric: '产销进度偏差率', enabled: true, frequency: '每天 09:00' },
      { id: 'stock', metric: '基地展望周转天数', enabled: true, frequency: '每天 09:00' },
    ],
    { sandboxed: true },
  );
  await frame.evaluate(() => {
    window.warningRuns = [
      {
        id: 'old',
        taskId: 'stock',
        at: '2026-12-17T01:00:00Z',
        status: '失败',
        result: '历史原因',
      },
      {
        id: 'late',
        taskId: 'stock',
        at: '2026-12-18T01:36:02Z',
        runKey: 'xxl-2',
        status: '待核实',
        result: '检测已超过9分钟，尚未收到最终回执。',
      },
      {
        id: 'failed',
        taskId: 'progress',
        at: '2026-12-18T01:43:41Z',
        runKey: 'xxl-1',
        status: '失败',
        result: '缺少同口径的计划数据',
      },
    ];
    return window.openWarning(false);
  });
  for (const [name, reason] of [
    ['查看失败原因 · 产销进度偏差率', '缺少同口径的计划数据'],
    ['查看待核实说明 · 基地展望周转天数', '尚未收到最终回执'],
  ]) {
    const button = frame.getByRole('button', { name });
    await button.press('Enter', { timeout: 2500 });
    const result = frame.getByRole('dialog', { name: '执行结果' });
    await expect(result).toContainText(reason);
    await expect(result.getByRole('button', { name: '关闭执行结果' })).toBeFocused();
    await frame.page().keyboard.press('Escape');
    await expect(button).toBeFocused();
  }
  assert.equal(
    await frame.evaluate(() => window.calls.some(({ input }) => input.op === 'run')),
    false,
  );
});
test('the warning dialog shows the registered gap definition and selects the verified named recipient', async (t) => {
  const page = await warningPage(t);
  await page.evaluate(() => window.openWarning());
  await page.getByRole('button', { name: '选择指标', exact: true }).click();
  await page.getByRole('searchbox', { name: '搜索指标' }).fill('分仓库存差额');
  await page.getByRole('option', { name: '分仓库存差额', exact: true }).click();
  const info = page.locator('[data-metric-info]');
  await expect(info).toContainText('指标库口径');
  await expect(info).toContainText('A540');
  await expect(info).toContainText('未提供明确任务规则');
  await expect(info).not.toContainText('未匹配到同名指标');
  await info.locator('summary').click();
  await expect(info).toContainText('保留正负');
  const input = page.getByPlaceholder(/姓名|工号|账号/);
  await input.fill('刘壮壮');
  await page.getByRole('button', { name: '刘壮壮 · 10008447 · 产品生成数智化组' }).click();
  await expect(page.getByRole('button', { name: '移除接收人 刘壮壮' })).toBeVisible();
  await page.getByLabel('任务说明').fill('核实分仓差额');
  await page.getByRole('button', { name: '执行小时' }).click();
  await page.getByRole('option', { name: '10', exact: true }).click();
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await expect(page.getByLabel('任务说明')).toBeHidden();
  await page.getByRole('tab', { name: '通知负责人' }).press('ArrowLeft');
  await expect(page.getByRole('tab', { name: '执行记录' })).toBeFocused();
  await page.getByRole('tab', { name: '执行记录' }).press('ArrowLeft');
  await page.getByRole('tab', { name: '角色预警' }).press('ArrowLeft');
  await expect(page.getByLabel('任务说明')).toHaveValue('核实分仓差额');
  await expect(page.getByRole('button', { name: '执行小时' })).toHaveText('10');
  await expect(page.getByRole('button', { name: '移除接收人 刘壮壮' })).toBeVisible();
  await expect(page.getByRole('button', { name: '选择指标', exact: true })).toHaveText(
    '分仓库存差额',
  );
  assert.equal(
    await page.evaluate(() => window.calls.filter((x) => x.input.op === 'save').length),
    0,
  );
  const chosen = await page
    .locator('[data-recipient-picker] input[type=hidden]')
    .evaluateAll((xs) => xs.map((x) => x.value));
  assert.ok(chosen.includes('gea:10008447'));
  assert.equal(
    (await page.evaluate(() => window.calls)).filter((x) => x.input.op === 'recipient-check')
      .length,
    1,
  );
  assert.equal(
    (await page.evaluate(() => window.calls)).filter((x) => x.input.op === 'metric').length,
    0,
  );
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: /新增检测/ }).click();
  await expect(page.getByLabel('任务说明')).toHaveValue('');
  await expect(page.getByRole('button', { name: '移除接收人 刘壮壮' })).toHaveCount(0);
});

test('the existing current-stock task displays its fixed V0.6 definition while metadata queries are unavailable', async (t) => {
  const page = await warningPage(t, [
    {
      id: 'existing-current-stock',
      metric: '当前库存',
      scope: '品类',
      description: '检查库存',
      enabled: true,
      notifyMode: 'repeat',
      schedule: { frequency: 'daily', time: '09:00' },
      agentPreset: 'gea-html-inventory-apsplan',
    },
  ]);
  await page.evaluate(() => window.openWarning(false));
  await page.getByRole('button', { name: '修改', exact: true }).click();
  const info = page.locator('[data-metric-info]');
  await expect(info).toContainText('V0.6');
  await expect(info).toContainText('不含客户/渠道库存');
  await expect(info).toContainText('全链路库存工作台');
  await expect(info).not.toContainText('待核实');
  await expect(info).not.toContainText('请先明确业务模块');
  assert.equal(await page.locator('select[name=metric]').inputValue(), '当前库存');
  assert.equal(
    (await page.evaluate(() => window.calls)).filter((x) => x.input.op === 'metric').length,
    0,
  );
  await expect(page.locator('.am-editing > .am-mode-note')).toContainText(
    '展示和执行使用同一份配置',
  );
});

test('selecting the base-stock metric immediately shows its workbook exclusions without another choice', async (t) => {
  const page = await warningPage(t);
  await page.evaluate(() => window.openWarning());
  await page.getByRole('button', { name: '选择指标', exact: true }).click();
  await page.getByRole('searchbox', { name: '搜索指标' }).fill('当前库存');
  await page.getByRole('option', { name: '当前库存（基地库存）', exact: true }).click();
  const info = page.locator('[data-metric-info]');
  await expect(info).toContainText('基地库存');
  await expect(info).toContainText('OEM成品仓');
  await expect(info).toContainText('19开头');
  await expect(info).not.toContainText('待核实');
  await info.locator('summary').click();
  await expect(info).toContainText('第 157 行');
});

test('two empty browser profiles show all fixed definitions without network or machine configuration', async (t) => {
  const results = [];
  for (let profile = 0; profile < 2; profile++) {
    const page = await warningPage(t);
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    await page.route('**/*', (route) => route.abort());
    await page.evaluate(() => window.openWarning());
    const definitions = await page.evaluate(() => {
      const select = document.querySelector('select[name=metric]');
      return [...select.options]
        .filter((option) => option.value)
        .map((option) => {
          select.value = option.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return {
            name: option.value,
            text: document.querySelector('[data-metric-info]').textContent,
          };
        });
    });
    assert.equal(definitions.length, 163);
    for (const definition of definitions) {
      assert.match(
        definition.text,
        ['60天以上库存占比', '60天以上大日期库存量'].includes(definition.name)
          ? /指标库口径V0\.4/
          : /指标库口径V0\.6/,
        definition.name,
      );
      assert.doesNotMatch(definition.text, /待核实|请先明确业务模块|未登记此指标/, definition.name);
    }
    assert.equal(
      (await page.evaluate(() => window.calls)).filter((call) => call.input.op === 'metric').length,
      0,
    );
    results.push(definitions);
  }
  assert.deepEqual(results[0], results[1]);
});

test('warning tasks and paginated runs stay newest first after a refresh', async (t) => {
  const page = await warningPage(t, [
    { id: 'legacy', metric: '旧任务' },
    { id: 'executed', metric: '已执行', lastRun: '2026-12-01T01:00:00Z' },
    { id: 'new', metric: '新建任务', createdAt: '2026-12-04T08:00:00+08:00' },
  ]);
  await page.clock.install();
  await page.evaluate(() => {
    window.warningRuns = [
      { id: 'undated', name: '未知时间', at: 'invalid' },
      ...Array.from({ length: 11 }, (_, hour) => ({
        id: 'run-' + hour,
        taskId: 'executed',
        name: '记录' + hour,
        at: new Date(Date.UTC(2026, 11, 3, hour)).toISOString(),
      })),
    ];
  });
  await page.evaluate(() => window.openWarning(false));
  const taskNames = page.locator('.am-task-table tbody td:first-child');
  await expect(taskNames).toHaveText([/^新建任务/, /^已执行/, /^旧任务/]);
  await page.getByRole('tab', { name: '执行记录' }).click();
  const names = page.locator('.am-run-table tbody td:nth-child(2)');
  await expect(names).toHaveText(Array.from({ length: 10 }, (_, i) => '记录' + (10 - i)));
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(names).toHaveText(['记录0', '未知时间']);
  await page.evaluate(() => {
    window.warningRuns.reverse();
    window.warningRuns.push({
      id: 'later',
      taskId: 'executed',
      name: '最新执行',
      at: '2026-12-04T09:00:00+08:00',
    });
  });
  await page.clock.runFor(5100);
  await expect(names).toHaveText(['记录1', '记录0', '未知时间']);
  await page.getByRole('button', { name: '上一页' }).click();
  await expect(names.first()).toHaveText('最新执行');
  await page.getByRole('tab', { name: '指标预警' }).click();
  await expect(taskNames).toHaveText([/^已执行/, /^新建任务/, /^旧任务/]);
});

test('changing the selected metric shows its detection dimensions and saves only the current scope', async (t) => {
  const page = await warningPage(t, [], { sandboxed: true });
  await page.evaluate(() => window.openWarning());
  const scope = page.getByRole('button', { name: '检测范围' });
  const selectMetric = async (name) => {
    await page.getByRole('button', { name: '选择指标', exact: true }).click();
    await page.getByRole('searchbox', { name: '搜索指标' }).fill(name);
    await page.getByRole('option', { name, exact: true }).press('Enter');
  };
  await expect(scope).toBeDisabled();
  await selectMetric('订单满足率（基地库存）');
  await scope.press('ArrowDown');
  await expect(page.getByRole('option', { name: '分仓', exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: '基地', exact: true }).press('Enter');
  await expect(scope).toHaveText('基地');

  await selectMetric('订单满足率（分仓库存）');
  await expect(scope).toHaveText('请选择范围');
  await scope.press('ArrowDown');
  await expect(page.getByRole('listbox', { name: '检测范围' }).getByRole('option')).toHaveText([
    '品类',
    '分仓',
  ]);
  await page.getByRole('option', { name: '分仓', exact: true }).press('Enter');
  await expect(page.getByText('按当前账号可查询的分仓逐仓检测。')).toBeVisible();
  await selectMetric('订单满足率（基地库存）');
  await expect(scope).toHaveText('请选择范围');
  await expect(page.getByText('原范围与此指标不匹配，请重新选择。')).toBeVisible();
  await selectMetric('基地产品新鲜度');
  await expect(scope).toBeDisabled();
  await expect(page.getByText('未维护标准化维度')).toBeVisible();
  await selectMetric('订单满足率');
  await scope.press('ArrowDown');
  await expect(page.getByRole('option', { name: '分仓', exact: true })).toHaveCount(0);
  await scope.press('Escape');
  await selectMetric('订单满足率（分仓库存）');
  await scope.press('ArrowDown');
  await page.getByRole('option', { name: '分仓', exact: true }).press('Enter');
  await page.getByLabel('指定接收人').uncheck();
  await page.getByLabel('任务说明').fill('逐仓检查订单满足率');
  const save = page.getByRole('button', { name: '保存检测任务', exact: true });
  await save.click();
  await expect(page.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  const saved = await page.evaluate(
    () => window.calls.find(({ input }) => input.op === 'save').input.task,
  );
  assert.equal(saved.scope, '分仓');
  assert.equal(saved.metric, '订单满足率（分仓库存）');
  assert.equal(saved.agentPreset, 'gea-html-inventory-fc');
  await expect(page.locator('[data-agent-name]')).toHaveAttribute('readonly', '');
  await page.evaluate(() => window.finishSave());
});

test('a duplicate new-task draft does not intercept editing the task linked from an execution record', async (t) => {
  const page = await warningPage(
    t,
    [
      {
        id: 'target-turnover',
        metric: '基地目标周转天数',
        scope: '品类*基地',
        description: '既有检测规则',
        schedule: { frequency: 'daily', time: '09:00' },
        notifyStrategy: 'off',
        enabled: true,
        agentPreset: 'gea-html-inventory-apsplan',
      },
    ],
    { sandboxed: true },
  );
  await page.evaluate(() => {
    window.warningRuns = [
      {
        id: 'run-turnover',
        taskId: 'target-turnover',
        name: '基地目标周转天数检测',
        at: '2026-12-08T01:00:00Z',
        status: '成功',
      },
    ];
    return window.openWarning();
  });
  const editors = page.getByRole('tabpanel', { name: '指标预警' });
  const description = editors.getByLabel('任务说明');
  await editors.getByRole('button', { name: '选择指标' }).click();
  await editors.getByRole('searchbox', { name: '搜索指标' }).fill('基地目标周转天数');
  await editors.getByRole('option', { name: '基地目标周转天数', exact: true }).click();
  await editors.getByRole('button', { name: '检测范围' }).click();
  await editors.getByRole('option', { name: '品类×基地', exact: true }).click();
  await description.fill('尚未保存的新增草稿');
  await editors.getByLabel('保存后立即执行一次').check();
  await editors.getByRole('button', { name: '保存检测任务', exact: true }).click();
  await expect(editors.getByRole('alert')).toContainText('已有启用的检测任务');

  await page.getByRole('tab', { name: '执行记录' }).click();
  await page.getByRole('button', { name: '基地目标周转天数检测' }).press('Enter');
  await page
    .getByRole('row', { name: /既有检测规则/ })
    .getByRole('button', { name: '修改', exact: true })
    .press('Enter');
  const heading = editors.getByRole('heading', { name: '修改检测任务' });
  await expect(heading).toBeFocused({ timeout: 2000 });
  await expect(description).toHaveValue('既有检测规则');
  await expect(editors.getByLabel('保存后立即执行一次')).toHaveCount(0);
  await description.fill('更新后的检测规则');
  await editors.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(editors.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  const saves = await page.evaluate(() =>
    window.calls.filter(({ input }) => input.op === 'save').map(({ input }) => input.task),
  );
  assert.deepEqual(
    saves.map(({ id, runImmediately, description }) => [id, runImmediately, description]),
    [['target-turnover', false, '更新后的检测规则']],
  );
  await page.evaluate(() => window.finishSave());
  await expect(page.getByRole('status')).toContainText('检测任务已更新');

  await page.getByRole('button', { name: '继续新增' }).click();
  await expect(description).toHaveValue('尚未保存的新增草稿');
  await expect(editors.getByLabel('保存后立即执行一次')).toBeChecked();
  await editors.getByRole('button', { name: '修改已有任务' }).press('Enter');
  await expect(heading).toBeFocused();
  await expect(description).toHaveValue('更新后的检测规则');
  assert.equal(
    await page.evaluate(() => window.calls.filter(({ input }) => input.op === 'save').length),
    1,
  );
});

test('a duplicate first reported by the server leads to the newly listed task', async (t) => {
  const page = await warningPage(t);
  await page.setViewportSize({ width: 540, height: 900 });
  await page.evaluate(() => window.openWarning());
  await page.getByRole('button', { name: '选择指标' }).click();
  await page.getByRole('searchbox', { name: '搜索指标' }).fill('分仓仓储费');
  await page.getByRole('option', { name: '分仓仓储费', exact: true }).click();
  await expect(page.getByRole('button', { name: '检测范围', exact: true })).toHaveCount(0);
  await expect(page.locator('select[name=scope]')).toHaveValue('分仓');
  await page.getByLabel('任务说明').fill('新增时还没有此任务');
  await page.getByRole('button', { name: '保存检测任务', exact: true }).click();
  await expect(page.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  await page.evaluate(() => {
    window.warningTasks.push({
      id: 'saved-by-another-window',
      metric: '分仓仓储费',
      scope: '分仓',
      description: '另一窗口已保存的任务',
      enabled: true,
      agentPreset: 'gea-html-inventory-apsplan',
    });
    window.saveError = '已有相同指标与检测范围的启用任务';
    window.finishSave();
  });
  await expect(page.getByRole('alert')).toBeFocused();
  await page.getByRole('button', { name: '修改已有任务' }).click();
  await expect(page.getByRole('heading', { name: '修改检测任务' })).toBeFocused();
  await expect(page.getByRole('form', { name: '修改检测任务' }).getByLabel('任务说明')).toHaveValue(
    '另一窗口已保存的任务',
  );
});

test('沙箱内启停失败可见，重试后状态可往返切换', async (t) => {
  const frame = await warningPage(
    t,
    [
      {
        id: 'toggle-test',
        metric: '当前库存',
        scope: '品类',
        description: '检查库存',
        enabled: true,
        frequency: '每天 09:00',
      },
    ],
    { sandboxed: true },
  );
  await frame.evaluate(() => {
    window.toggleError = '未能更新任务';
    return window.openWarning(false);
  });
  const stop = frame.getByRole('button', { name: '停用', exact: true });
  await stop.click();
  await expect(frame.getByRole('alert')).toContainText('未能更新任务', { timeout: 2000 });
  await frame.evaluate(() => {
    window.toggleError = '';
  });
  await stop.click();
  await frame.getByRole('button', { name: '启用', exact: true }).click();
  await expect(stop).toBeEnabled();
  await expect(frame.getByRole('alert')).toHaveCount(0);
});

test('执行记录在沙箱内只提供失败记录删除，支持取消、重试及末页回退', async (t) => {
  const frame = await warningPage(t, [], { sandboxed: true });
  await frame.evaluate(() => {
    window.warningRuns = Array.from({ length: 11 }, (_, i) => ({
      id: 'log-' + i,
      taskId: 'old',
      name: '历史检测' + i,
      at: new Date(Date.UTC(2026, 11, 11 - i, 1)).toISOString(),
      status: i === 10 ? '失败' : i === 1 ? '执行中' : i === 2 ? '待核实' : '成功',
      notificationIssue: '发送失败',
    }));
    return window.openWarning(false);
  });
  const logs = frame.getByRole('tab', { name: '执行记录' });
  const button = frame.getByRole('button', { name: '删除失败记录' });
  const dialog = frame.getByRole('dialog', { name: '删除失败记录' });
  const confirm = dialog.getByRole('button', { name: '确认删除' });
  const next = frame.getByRole('button', { name: '下一页' });
  await logs.click();
  await expect(button).toHaveCount(0);
  await next.click();
  await expect(button).toBeInViewport();
  await frame.page().setViewportSize({ width: 540, height: 900 });
  await expect(button).toBeInViewport();
  await button.click();
  await expect(dialog).toContainText('历史检测10');
  await expect(dialog).toContainText('2026-12-01 09:00:00');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await frame.page().keyboard.press('Escape');
  await expect(button).toBeFocused();
  const deletes = () =>
    frame.evaluate(() =>
      window.calls.map((c) => c.input).filter((input) => input.op.startsWith('delete')),
    );
  assert.deepEqual(await deletes(), []);
  await frame.evaluate(() => {
    window.deleteError = '写入异常';
  });
  await button.click();
  await confirm.click();
  await expect(frame.getByRole('button', { name: '正在删除…' })).toBeDisabled();
  await frame.evaluate(() => window.finishDelete());
  await expect(frame.getByRole('alert')).toContainText('写入异常');
  await expect(button).toBeFocused();
  await frame.evaluate(() => {
    window.deleteError = '';
  });
  await button.click();
  await confirm.click();
  await expect(frame.getByRole('button', { name: '正在删除…' })).toBeDisabled();
  await frame.evaluate(() => window.finishDelete());
  await expect(frame.getByRole('status')).toContainText('已删除这条失败记录');
  await expect(button).toHaveCount(0);
  await expect(frame.locator('.am-run-table tbody tr')).toHaveCount(10);
  await expect(frame.locator('.am-run-table')).toBeFocused();
  assert.deepEqual(await deletes(), Array(2).fill({ op: 'delete-run', runId: 'log-10' }));
  await frame.page().keyboard.press('Escape');
  await frame.evaluate(() => window.openWarning(false));
  await logs.click();
  await expect(frame.locator('.am-run-table tbody tr')).toHaveCount(10);
  await expect(next).toBeDisabled();
});

test('旧任务仅剩一个不同的可选范围时，改时间不自动替换原检测范围', async (t) => {
  const page = await warningPage(t, [
    {
      id: 'legacy',
      metric: '产销进度偏差率',
      scope: '品类*基地',
      description: '原检测说明',
      enabled: true,
      notifyStrategy: 'combined',
      notifyRecipients: ['gea:10008447'],
      notifyMode: 'repeat',
      frequency: '每天 09:00',
      schedule: { frequency: 'daily', time: '09:00' },
      agentPreset: 'gea-html-inventory-apsplan',
    },
  ]);
  await page.evaluate(() => window.openWarning(false));
  await page.getByRole('button', { name: '修改', exact: true }).click();
  const scope = page.getByRole('button', { name: '检测范围', exact: true });
  await expect(scope).toHaveText(/品类×基地/);
  await expect(page.locator('[data-scope-status]')).toContainText('原范围暂不能执行');
  await expect(page.locator('[data-scope-status]')).toContainText('生产规划达成率和销售提报达成率');
  await page.getByRole('button', { name: '执行分钟' }).click();
  await page.getByRole('option', { name: '23', exact: true }).press('Enter');
  await page.getByLabel('任务说明').fill('修改说明');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByRole('alert')).toContainText('仅可调整时间');
  await expect(scope).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('任务说明').fill('原检测说明');
  await page.getByRole('button', { name: '保存修改' }).click();
  await expect(page.getByRole('button', { name: '正在保存…' })).toBeDisabled();
  await page.evaluate(() => window.finishSave());
  await expect(page.getByRole('status')).toContainText('原范围暂不能执行');
  const payloads = await page.evaluate(() =>
    window.calls.filter((x) => x.input.op === 'save').map((x) => x.input.task),
  );
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].notifyStrategy, 'combined');
  assert.deepEqual(payloads[0].notifyRecipients, ['gea:10008447']);
  assert.equal(payloads[0].scope, '品类*基地');
  assert.equal(payloads[0].schedule.time, '09:23');
});
