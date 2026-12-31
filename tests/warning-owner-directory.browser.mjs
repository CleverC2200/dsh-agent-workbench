import test from 'node:test';
import assert from 'node:assert/strict';
import { supportedRoleMetrics } from '../src/role-gea.mjs';
import { build } from 'esbuild';
import {
  branchOwners,
  ownerCategories,
  warningOwnerDirectory,
} from '../src/warning-recipient-routing.mjs';
import { chromium, expect } from '@playwright/test';
const bundle = await build({
  stdin: {
    contents:
      "import {openAlertManagement} from './business/inventory-apsplan/source/app/monitor-management.js';import './business/inventory-apsplan/source/app/monitor-management.css';window.openManagement=(create=false)=>openAlertManagement([],()=>{},create);",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  outfile: 'page.js',
  plugins: [
    {
      name: 'isolated-owner-api',
      setup(api) {
        api.onResolve({ filter: /\/shared\/channel\.js$/ }, () => ({
          path: 'channel',
          namespace: 'fixture',
        }));
        api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents:
            'export const call=(method,input)=>window.detection(input);export const ask=async()=>{};',
        }));
      },
    },
  ],
});
async function setup(t, width = 1280, { sandboxed = false, roleMetrics } = {}) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  let page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.route('http://owner.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>',
    }),
  );
  await page.goto('http://owner.test/');
  if (sandboxed) {
    const attached = page.waitForEvent('framenavigated', (frame) => !!frame.parentFrame());
    await page.setContent(
      '<iframe title="负责人" sandbox="allow-scripts allow-downloads" src="http://owner.test/frame" style="width:100%;height:850px"></iframe>',
    );
    page = await attached;
  }
  await page.evaluate((supported) => {
    window.calls = [];
    window.owners = [];
    window.revision = 0;
    window.allowWrite = true;
    window.detection = async (input) => {
      window.calls.push(input);
      if (input.op === 'recheck-warning-access') return { paused: !window.granted };
      if (input.op === 'list')
        return {
          roleMetrics: supported,
          tasks: window.savedTask ? [window.savedTask] : [],
          runs: [],
          events: [],
          capabilities: { write: window.allowWrite, reason: window.allowWrite ? '' : '仅可读取' },
        };
      if (input.op === 'owner-directory')
        return {
          regions: [
            { type: '大区', id: 'r1', name: '华东' },
            { type: '大区', id: 'r2', name: '华南' },
            { type: '省区', id: 'p1', label: '江苏', parent: 'r1', name: '华东 / 江苏' },
            { type: '省区', id: 'p2', label: '广东', parent: 'r2', name: '华南 / 广东' },
          ],
          owners: window.owners,
          revision: window.revision,
          defaults: window.packageOwners,
          branches: window.branches,
          categories: window.categories,
        };
      if (input.op === 'owner-directory-save') {
        if (window.saveError) throw Error(window.saveError);
        if (input.revision !== window.revision) throw Error('已被其他窗口修改');
        window.owners = input.owners;
        window.revision++;
        return { owners: window.owners, revision: window.revision, defaults: window.packageOwners };
      }
      if (input.op === 'scope-options')
        return [
          { type: '大区', id: 'r1', name: '华东' },
          { type: '省区', id: 'p1', label: '江苏', parent: 'r1', name: '华东 / 江苏' },
          { type: '分仓', name: '杭州分仓', id: 'HZ' },
          { type: '基地', name: '华东', id: '华东' },
          { type: '品类', name: '汤圆', id: '汤圆' },
        ];
      if (input.op === 'agents')
        return [
          { id: 'gea-html-inventory-apsplan', name: '产销协同Agent' },
          { id: 'gea-html-inventory-qll', name: '全链库存Agent' },
          { id: 'gea-html-inventory-aqkc', name: '基地库存Agent' },
          { id: 'gea-html-inventory-fc', name: '分仓库存Agent' },
          { id: 'gea-html-inventory-orderworkbench', name: '订单工作台 Agent' },
        ];
      if (input.op === 'feishu-status') return { enabled: true };
      if (input.op === 'people' && input.keyword.startsWith('测试负责人'))
        return {
          people: [
            {
              username: input.keyword.endsWith('乙') ? '10000002' : '10000001',
              realname: input.keyword,
            },
          ],
          hasMore: false,
        };
      if (input.op === 'people')
        return { people: [{ username: '10008732', realname: '张慧丽' }], hasMore: false };
      if (input.op === 'recipient-check') return { mapped: true };
      if (input.op === 'save') {
        window.savedTask = {
          ...input.task,
          id: 'task',
          name: input.task.metric + '检测',
          enabled: true,
        };
        return window.savedTask;
      }
      throw Error('unhandled ' + input.op);
    };
  }, roleMetrics);
  await page.evaluate((categories) => (window.categories = categories), ownerCategories);
  await page.evaluate((branches) => (window.branches = branches), Object.keys(branchOwners));
  if (bundle.outputFiles.find((file) => file.path.endsWith('.css')))
    await page.addStyleTag({
      content: bundle.outputFiles.find((file) => file.path.endsWith('.css')).text,
    });
  await page.addScriptTag({
    content: bundle.outputFiles.find((file) => file.path.endsWith('.js')).text,
  });
  await page.evaluate(() => window.openManagement());
  return page;
}
async function choose(page, label, name) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page
    .getByRole('listbox', { name: label, exact: true })
    .getByRole('option', { name, exact: true })
    .press('Enter');
}
test('分仓负责人表单显示并保存对应仓名', async (t) => {
  const page = await setup(t, 1280, { sandboxed: true });
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  await choose(page, '责任类型', '分仓');
  await expect(page.getByRole('button', { name: '基地', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '品类', exact: true })).toBeHidden();
  const branch = page.getByRole('button', { name: '分仓', exact: true });
  await expect(branch).toBeVisible();
  await branch.click();
  const options = page.getByRole('listbox', { name: '分仓', exact: true });
  await expect(options.getByRole('option', { name: '成都分仓', exact: true })).toBeVisible();
  await expect(options.getByRole('option', { name: '郑州DC仓', exact: true })).toBeVisible();
  await options.getByRole('option', { name: '郑州配送中心', exact: true }).press('Enter');
  await page.getByLabel('责任人姓名').fill('测试负责人');
  await page.getByRole('button', { name: /测试负责人 · 10000001/ }).click();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('tbody')).toContainText('郑州配送中心');
  const owners = await page.evaluate(() => window.owners);
  assert.deepEqual(owners, [
    { type: '分仓', scope: '郑州配送中心', name: '测试负责人', employeeNo: '10000001' },
  ]);
});

test('owner directory CRUD retains form on server error, validates fields and reloads persisted cross scope', async (t) => {
  const page = await setup(t);
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  await expect(page.getByRole('heading', { name: '新增责任关系' })).toBeFocused();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  assert.equal(
    (await page.evaluate(() => window.calls.filter((call) => call.op === 'owner-directory-save')))
      .length,
    0,
  );
  await choose(page, '责任类型', '基地×品类');
  await choose(page, '基地', '遂平');
  await choose(page, '品类', '饺子');
  await page.getByLabel('责任人姓名').fill('测试负责人');
  await page.getByRole('button', { name: /测试负责人 · 10000001/ }).click();
  await page.evaluate(() => (window.saveError = '工号与飞书姓名不匹配'));
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.getByRole('status')).toContainText('工号与飞书姓名不匹配');
  await expect(page.getByLabel('责任人姓名')).toHaveValue('测试负责人');
  await page.evaluate(() => (window.saveError = ''));
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('tbody')).toContainText('遂平 × 饺子');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('tbody')).toContainText('测试负责人');
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await choose(page, '责任类型', '品类');
  await expect(page.getByRole('button', { name: '基地', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  assert.equal((await page.evaluate(() => window.owners))[0].type, '品类');
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(page.locator('[data-count]')).toContainText('共 0 条');
});
test('read only directory cannot mutate and narrow layout remains within the panel', async (t) => {
  const page = await setup(t, 600);
  await page.locator('[data-close]').click();
  await page.evaluate(() => {
    window.allowWrite = false;
    return window.openManagement();
  });
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await expect(page.getByRole('button', { name: '新增责任人' })).toBeDisabled();
  const fits = await page
    .locator('.am-owner-view')
    .evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  assert.equal(fits, true);
});
test('automatic notification strategy hides manual picker and round trips through task save', async (t) => {
  const page = await setup(t);
  await page.getByRole('button', { name: '新增检测' }).click();
  const automatic = page.getByRole('checkbox', { name: '对应责任人' });
  const specified = page.getByRole('checkbox', { name: '指定接收人' });
  await automatic.check();
  await expect(page.locator('[data-routing-help]')).toBeVisible();
  await expect(page.locator('[data-recipient-picker]')).toBeVisible();
  await specified.uncheck();
  await expect(page.locator('[data-recipient-picker]')).toBeHidden();
  await automatic.uncheck();
  await expect(page.locator('[data-routing-help]')).toBeHidden();
  await automatic.check();
  await page.locator('select[name=metric]').selectOption({ index: 1 }, { force: true });
  await page.locator('select[name=scope]').selectOption('品类', { force: true });
  await page.locator('textarea[name=description]').fill('低于95时预警');
  await page.getByRole('button', { name: '保存检测任务', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.calls.filter((call) => call.op === 'save').length))
    .toBe(1);
  const saved = await page.evaluate(() => window.calls.find((call) => call.op === 'save').task);
  assert.equal(saved.notifyStrategy, 'automatic');
  assert.deepEqual(saved.notifyRecipients, []);
});

test('owner form validates and saves by click and Enter inside the production opaque sandbox', async (t) => {
  const page = await setup(t, 1280, { sandboxed: true });
  assert.equal(await page.evaluate(() => self.origin), 'null');
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  await page.getByLabel('责任人姓名').fill('测试负责人');
  await page.getByRole('button', { name: /测试负责人 · 10000001/ }).click();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('[data-count]')).toContainText('共 1 条');
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await page.getByLabel('责任人姓名').fill('未选择');
  await page.getByRole('button', { name: '保存责任关系' }).click();
  assert.equal(await page.evaluate(() => window.revision), 1);
  await expect(page.getByLabel('责任人姓名')).toBeFocused();
  await page.getByLabel('责任人姓名').fill('测试负责人乙');
  await page.getByRole('button', { name: /测试负责人乙 · 10000002/ }).click();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('tbody')).toContainText('10000002');
  assert.equal(await page.evaluate(() => window.revision), 2);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('tbody')).toContainText('10000002');
  assert.equal(await page.evaluate(() => self.origin), 'null');
});

test('mixed recipients survive tab changes, save and reopening the task', async (t) => {
  const page = await setup(t);
  await page.getByRole('button', { name: '新增检测' }).click();
  await page.locator('select[name=metric]').selectOption({ index: 1 }, { force: true });
  await page.locator('select[name=scope]').selectOption('基地', { force: true });
  await page.locator('textarea[name=description]').fill('库存不足时通知');
  const automatic = page.getByRole('checkbox', { name: '对应责任人' });
  const specified = page.getByRole('checkbox', { name: '指定接收人' });
  await automatic.check();
  await expect(specified).toBeChecked();
  await page.getByLabel('飞书接收人', { exact: true }).fill('张慧丽');
  await page.getByRole('button', { name: /张慧丽 · 10008732/ }).click();
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('tab', { name: '指标预警' }).click();
  await expect(automatic).toBeChecked();
  await expect(page.getByRole('button', { name: '移除接收人 张慧丽' })).toBeVisible();
  await page.getByRole('button', { name: '保存检测任务', exact: true }).click();
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await expect(automatic).toBeChecked();
  await expect(specified).toBeChecked();
  await expect(page.getByRole('button', { name: '移除接收人 张慧丽' })).toBeVisible();
  const saved = await page.evaluate(() => window.savedTask);
  assert.equal(saved.notifyStrategy, 'combined');
  assert.deepEqual(saved.notifyRecipients, ['gea:10008732']);
});
test('supplementing built-in owners preserves existing assignments and supports both Zhengzhou owners', async (t) => {
  const page = await setup(t);
  await page.evaluate((defaults) => {
    window.packageOwners = defaults;
    window.revision = 1;
    window.owners = [
      { type: '基地', scope: '郑州', name: '自定义人员', employeeNo: '10000009' },
      defaults[4],
    ];
  }, warningOwnerDirectory());
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '补充内置负责人' }).click();
  await expect(page.locator('[data-count]')).toContainText('共 44 条');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await choose(page, '责任类型', '分仓');
  await expect(page.locator('tbody tr')).toHaveCount(28);
  await choose(page, '责任类型', '基地');
  await page.getByRole('searchbox').fill('郑州');
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.locator('tbody')).toContainText('张慧丽');
  await expect(page.getByRole('button', { name: '补充内置负责人' })).toBeHidden();
});

test('沙箱内筛选后删除责任关系，取消和 Esc 不写入，失败可重试', async (t) => {
  const frame = await setup(t, 640, { sandboxed: true });
  const owners = [
    { type: '基地', scope: '郑州', name: '测试甲', employeeNo: '12345' },
    { type: '基地', scope: '遂平', name: '测试乙', employeeNo: '23456' },
  ];
  await frame.evaluate((rows) => {
    window.owners = rows;
  }, owners);
  await frame.getByRole('tab', { name: '通知负责人' }).click();
  await frame.locator('[data-search]').fill('遂平');
  const remove = frame.getByRole('button', { name: '删除', exact: true });
  const modal = frame.getByRole('dialog', { name: '删除责任关系' });
  const confirm = modal.getByRole('button', { name: '确认删除' });
  await remove.click();
  await expect(modal).toContainText('遂平 · 测试乙', { timeout: 2000 });
  const cancel = modal.getByRole('button', { name: '取消' });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(remove).toBeFocused();
  await remove.click();
  await cancel.press('Escape');
  await expect(modal).toBeHidden();
  await expect(remove).toBeVisible();
  assert.equal(
    await frame.evaluate(() => window.calls.filter((c) => c.op === 'owner-directory-save').length),
    0,
  );
  await frame.evaluate(() => {
    window.saveError = '版本冲突，请刷新';
  });
  await remove.click();
  await confirm.click();
  await expect(frame.locator('[data-status]')).toContainText('版本冲突');
  assert.deepEqual(await frame.evaluate(() => window.owners), owners);
  await frame.evaluate(() => {
    window.saveError = '';
  });
  await remove.click();
  await confirm.click();
  await expect(frame.locator('[data-count]')).toContainText('共 1 条');
  assert.deepEqual(await frame.evaluate(() => window.owners), owners.slice(0, 1));
  assert.equal(await frame.evaluate(() => window.revision), 1);
});

test('预警管理只在打开和主动刷新时核验，普通切换不核验', async (t) => {
  const page = await setup(t, 1280, { sandboxed: true });
  const status = page.locator('[data-access-status]');
  await expect(status).toContainText('已暂停');
  await page.getByRole('tab', { name: '执行记录' }).click();
  const count = () =>
    page.evaluate(() => window.calls.filter((x) => x.op === 'recheck-warning-access').length);
  assert.equal(await count(), 1);
  await page.evaluate(() => {
    window.granted = true;
  });
  await page.getByRole('button', { name: '刷新预警' }).click();
  await expect(status).toHaveText('已刷新');
  assert.equal(await count(), 2);
});

test('窄屏下按姓名区分同名人员，回填工号并保存基地全品类，编辑可切换到品类', async (t) => {
  const page = await setup(t, 600, { sandboxed: true });
  await page.evaluate(() => {
    const original = window.detection;
    window.detection = async (input) => {
      if (input.op !== 'people') return original(input);
      window.calls.push(input);
      return {
        people: [
          { username: '10000001', realname: '李琳', orgCodeTxt: '一部' },
          { username: '10000002', realname: '李琳', orgCodeTxt: '二部' },
        ],
        hasMore: false,
      };
    };
  });
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  await choose(page, '责任类型', '基地×品类');
  await choose(page, '品类', '全品类');
  const name = page.getByLabel('责任人姓名');
  await expect(page.locator('input[name=employeeNo]')).toHaveCount(0);
  await name.fill('琳');
  const first = page.getByRole('button', { name: '李琳 · 10000001 · 一部' });
  await expect(first).toBeVisible();
  await name.press('Enter');
  await expect(first).toBeFocused();
  await first.press('Tab');
  await page.getByRole('button', { name: '李琳 · 10000002 · 二部' }).press('Enter');
  await expect(name).toHaveValue('李琳');
  await expect(first).toBeHidden();
  assert.deepEqual(await page.evaluate(() => window.owners), []);
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('tbody')).toContainText('华东 × 全品类');
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await expect(page.locator('#am-owner-category')).toHaveValue('全品类');
  await choose(page, '责任类型', '品类');
  await name.fill('0000');
  await expect(first).toBeVisible();
  await first.click();
  await page.getByRole('button', { name: '保存责任关系' }).click();
  assert.deepEqual(await page.evaluate(() => window.owners), [
    { type: '品类', scope: '全品类', name: '李琳', employeeNo: '10000001' },
  ]);
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter((c) => c.op === 'people').map((c) => c.keyword)),
    ['琳', '0000'],
  );
});

test('人员搜索忽略过期响应，支持翻页、取消和无匹配时禁止保存', async (t) => {
  const page = await setup(t);
  await page.evaluate(() => {
    const original = window.detection;
    window.detection = async (input) => {
      if (input.op !== 'people') return original(input);
      if (input.keyword === '旧')
        return new Promise((resolve) => {
          window.old = () => resolve({ people: [{ username: '10000000', realname: '旧结果' }] });
        });
      if (input.keyword === '张' && input.pageNo === 1)
        return { people: [{ username: '10000001', realname: '张三' }], hasMore: true };
      if (input.keyword === '张') return original(input);
      return { people: [], hasMore: false };
    };
  });
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  const name = page.getByLabel('责任人姓名');
  await name.fill('旧');
  await page.waitForFunction(() => !!window.old);
  await name.fill('张');
  await expect(page.getByRole('button', { name: '张三 · 10000001' })).toBeVisible();
  await page.evaluate(() => window.old());
  await page.getByRole('button', { name: '加载更多' }).click();
  await expect(page.getByRole('button', { name: '张慧丽 · 10008732' })).toBeVisible();
  await expect(page.locator('[data-people-results]')).not.toContainText('旧结果');
  await name.press('Escape');
  await expect(page.locator('[data-people-menu]')).toBeHidden();
  await name.fill('手填姓名');
  await expect(page.locator('[data-people-status]')).toContainText('没有匹配');
  await expect(page.getByLabel('工号')).toHaveCount(0);
  await page.getByRole('button', { name: '保存责任关系' }).click();
  await expect(page.locator('.am-owner-form [data-status]')).toContainText(
    '请从搜索结果中选择责任人',
  );
  assert.equal(await page.evaluate(() => window.revision), 0);
});
test('角色预警区分未接入的指标和无标准维度的指标', async (t) => {
  const page = await setup(t, 980, { roleMetrics: ['作废率', '产能利用率'] });
  await page.getByRole('tab', { name: '角色预警' }).click();
  await page.getByRole('button', { name: '新增角色预警' }).click();
  await expect(page.getByText(/已选 0 · 可选 1 \//)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '作废率', exact: true })).toBeEnabled();
  for (const [name, reason] of [
    ['订单满足率（基地库存）', '暂未接入该指标取数核验'],
    ['超时订单数', '指标库未配置可执行的预警和严重判定规则'],
    ['基地展望周转天数（产销协同工作台）', '该项重复，请选择基地展望周转天数'],
    ['产能利用率', '未维护标准化维度'],
  ]) {
    const checkbox = page.getByRole('checkbox', { name, exact: true });
    await expect(checkbox).toBeDisabled();
    await expect(checkbox).toHaveAccessibleDescription(reason);
    const info = page.getByRole('button', { name: '查看' + name + '的预警信息', exact: true });
    await expect(info).toHaveAccessibleDescription(reason);
    await info.click();
    await expect(page.locator('.rw-popup .rw-body>p')).toHaveText(reason);
    await page.keyboard.press('Escape');
  }
});

test('角色预警按人配置，组合维度回显，切换仅看已选不丢范围', async (t) => {
  const page = await setup(t, 980, { sandboxed: true });
  page.page().setDefaultTimeout(4500);
  await page.getByRole('tab', { name: '角色预警' }).click();
  await page.getByRole('button', { name: '新增角色预警' }).click();
  await page.getByLabel('姓名或 GEA 账号').fill('张');
  await page.getByRole('button', { name: /张慧丽/ }).click();
  await page.getByLabel('查找指标').fill('订单满足率');
  await page.getByRole('checkbox', { name: '订单满足率', exact: true }).check();
  await chooseRole(page, '预警维度', '品类×基地');
  await chooseRole(page, '品类', '汤圆');
  await chooseRole(page, '基地', '华东');
  await page.getByRole('button', { name: '仅看已选' }).click();
  await page.getByRole('button', { name: '保存任务' }).click();
  await expect(page.locator('.rl-table tbody tr')).toContainText('华东');
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.op === 'save').length), 1);
  assert.deepEqual(await page.evaluate(() => window.savedTask.metrics[0].scope), {
    品类: '汤圆',
    基地: '华东',
  });
  await page.getByRole('button', { name: '修改' }).click();
  await expect(page.locator('.role-line select').nth(1)).toHaveValue('汤圆');
  await page.getByRole('button', { name: '保存任务' }).press('Enter');
  await expect(page.locator('.rl-table tbody tr')).toContainText('华东');
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.op === 'save').length), 2);
});
test('省区只能在选定的大区下选择，切换大区时清空', async (t) => {
  const page = await setup(t);
  page.setDefaultTimeout(4000);
  await page.getByRole('tab', { name: '通知负责人' }).click();
  await page.getByRole('button', { name: '新增责任人' }).click();
  await choose(page, '责任类型', '省区');
  const province = page.locator('select[name=province]');
  await expect(province).toBeDisabled();
  await choose(page, '所属大区', '华东');
  await choose(page, '省区', '江苏');
  await choose(page, '所属大区', '华南');
  await expect(province).toHaveValue('');
  await expect(province.locator('option')).toHaveText(['请选择省区', '广东']);
});

test('只有一个维度时固定展示，允许选具体分仓，移除后重新勾选重置范围', async (t) => {
  const page = await setup(t, 520);
  page.setDefaultTimeout(4500);
  await page.getByRole('tab', { name: '角色预警' }).click();
  await page.getByRole('button', { name: '新增角色预警' }).click();
  await page.getByLabel('查找指标').fill('分仓仓储费');
  const item = page.getByRole('checkbox', { name: '分仓仓储费', exact: true });
  await item.check();
  const row = page.locator('.role-line');
  await expect(row).toContainText('维度 · 分仓');
  const select = row.locator('select');
  await expect(select).toHaveCount(1);
  await chooseRole(page, '分仓', '杭州分仓');
  await expect(page.locator('.rm-empty')).toHaveCount(0);
  await item.uncheck();
  await expect(page.locator('.rm-empty')).toBeVisible();
  await item.check();
  await expect(select).toHaveValue('全部');
});

async function chooseRole(page, label, name) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.getByRole('option', { name, exact: true }).click();
}
for (const width of [1366, 412])
  test('角色任务四项范围保存及重新编辑 ' + width, async (t) => {
    const page = await setup(t, width);
    await page.setViewportSize({ width, height: 1120 });
    page.setDefaultTimeout(3600);
    const click = (name) => page.getByRole('button', { name }).click();
    await page.getByRole('tab', { name: '角色预警' }).click();
    await click('新增角色预警');
    await page.getByLabel('姓名或 GEA 账号').fill('张');
    await click(/张慧丽/);
    const spec = [
      ['订单满足率', '品类*基地', '汤圆', '华东'],
      ['作废率', '省区', 'p1'],
      ['准交率', '大区', 'r1'],
      ['改单率', '品类', '全部'],
    ];
    const row = (name) =>
      page
        .locator('.role-line')
        .filter({ has: page.getByText(name, { exact: true }) })
        .locator('select');
    for (const [name, ...vs] of spec) {
      await page.getByLabel('查找指标').fill(name);
      await page.getByRole('checkbox', { name, exact: true }).check();
      for (const [i, v] of vs.entries()) {
        const picker = row(name).nth(i).locator('..');
        await picker.getByRole('button').click();
        await picker
          .getByRole('option', {
            name:
              { '品类*基地': '品类×基地', p1: '华东 / 江苏', r1: '华东', 全部: '全部品类' }[v] || v,
            exact: true,
          })
          .click();
      }
    }
    await page.getByLabel('查找指标').fill('');
    await page.getByRole('button', { name: '仅看已选' }).click();
    await expect(page.locator('.role-line')).toHaveCount(4);
    const ranges = page.locator('.role-line .rm-values .wp-trigger > span');
    await expect(ranges).toHaveCount(5);
    assert.deepEqual(
      await ranges.evaluateAll((nodes) =>
        nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
      ),
      [],
    );
    await click('保存任务');
    await expect(page.locator('.rl-table tbody .rl-num small[title]')).toHaveAttribute(
      'title',
      /华东/,
    );
    assert.equal(await page.evaluate(() => window.savedTask.metrics.length), 4);
    await page.evaluate(() => {
      const detection = window.detection;
      window.mode = 'error';
      window.detection = async (input) => {
        if (input.op === 'scope-options' && input.kind === 'region') {
          if (window.mode === 'error') throw Error('目录请求失败');
          if (window.mode === 'empty') return [];
        }
        return detection(input);
      };
    });
    await click('修改');
    const retry = page.getByRole('button', { name: '重新加载检测范围' });
    await expect(page.getByRole('status').filter({ hasText: '目录加载失败' })).toBeVisible();
    await expect(row('作废率').nth(1)).toBeDisabled();
    await expect(row('订单满足率').nth(2)).toBeEnabled();
    await expect(page.getByRole('button', { name: '保存任务' })).toBeDisabled();
    await page.evaluate(() => (window.mode = 'empty'));
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: '暂无授权对象' })).toBeVisible();
    await expect(page.getByRole('button', { name: '保存任务' })).toBeDisabled();
    await page.evaluate(() => (window.mode = 'ok'));
    await retry.click();
    await expect(page.getByRole('button', { name: '保存任务' })).toBeEnabled();
    for (const [name, ...vs] of spec)
      for (const [i, v] of vs.entries()) await expect(row(name).nth(i)).toHaveValue(v);
  });

test('新增检测先选类型，取消返回首页，管理页内直接进入对应表单', async (t) => {
  const page = await setup(t, 410);
  page.setDefaultTimeout(3500);
  await page.locator('[data-close]').click();
  const open = () =>
    page.evaluate(() => {
      void window.openManagement(true);
    });
  await page.addStyleTag({ content: '* { margin: 0; }' });
  await open();
  const box = await page.locator('.am-create-choice').boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(box.x * 2 + box.width - viewport.width) <= 1);
  assert.ok(Math.abs(box.y * 2 + box.height - viewport.height) <= 1);
  await expect(page.locator('.am-mask')).toHaveCount(0);
  await expect(page.locator('[data-create-metric]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.am-create-choice')).toHaveCount(0);
  for (const [choice, tab, form] of [
    ['role', '角色预警', '.rw-form'],
    ['metric', '指标预警', '.am-editing'],
  ]) {
    await open();
    await page.locator('[data-create-' + choice + ']').click();
    await expect(page.getByRole('tab', { name: tab, selected: true })).toBeVisible();
    await expect(page.locator(form)).toBeVisible();
    await page.locator('[data-close]').click();
  }
});

test('角色预警首屏显示设置指引，时间预览跟随频次切换', async (t) => {
  const page = await setup(t, 1366);
  await page.getByRole('tab', { name: '角色预警' }).click();
  await page.getByRole('button', { name: '新增角色预警' }).click();
  await expect(page.getByRole('heading', { name: '新增角色预警' })).toBeFocused();
  await expect(page.getByText(/每次执行按接收人汇总异常/)).toBeVisible();
  await expect(page.getByText(/勾选上方指标后/)).toBeVisible();
  const output = page.locator('.rw-schedule output');
  await expect(output).toBeVisible();
  await expect(output).toHaveText('每天 09:00 · 上海时区');
  await chooseRole(page, '小时', '11');
  await chooseRole(page, '分钟', '35');

  await chooseRole(page, '执行频次', '工作日（周一至周五）');
  await expect(output).toHaveText('周一至周五 11:35 · 上海时区');
  await chooseRole(page, '执行频次', '每周');
  await page.getByLabel('周一', { exact: true }).uncheck();
  await expect(output).toHaveText('请选择执行日');
  await page.getByLabel('周三', { exact: true }).check();
  await expect(output).toHaveText('每周 周三 11:35 · 上海时区');
  await chooseRole(page, '执行频次', '每月');
  await page.getByLabel('每月几日').fill('12');
  await expect(output).toHaveText('每月 12 日 11:35 · 上海时区');
  await chooseRole(page, '执行频次', '间隔执行');
  await page.getByLabel('间隔小时').fill('3');
  await expect(output).toHaveText('每隔 3 小时 · 上海时区');
});
const roleAxes = [
  ['作废率', '省区'],
  ['改单率', '省区'],
  ['订单满足率', '品类*基地'],
  ['准交率', '基地'],
];
async function openRoleForm(t, width = 980, existing = false) {
  const frame = await setup(t, width, {
    sandboxed: true,
    roleMetrics: [...roleAxes.map(([name]) => name), '订单满足率（订单工作台）'],
  });
  frame.page().setDefaultTimeout(5500);
  if (existing) {
    await frame.evaluate((axes) => {
      window.savedTask = {
        kind: 'role',
        recipient: { id: '10008732', name: '张慧丽' },
        id: 'role-id',
        enabled: true,
        name: '角色任务',
        schedule: { frequency: 'daily', time: '09:18' },
        metrics: axes.map(([metricName, name]) => {
          const dimensions = name.split('*');
          return {
            metricName,
            dimensions,
            scope: Object.fromEntries(dimensions.map((d) => [d, '全部'])),
          };
        }),
      };
      document.querySelector('[data-close]').click();
      return window.openManagement();
    }, roleAxes);
  }
  await frame.getByRole('tab', { name: '角色预警' }).click();
  return frame;
}
async function chooseRoleTime(frame) {
  await chooseRole(frame, '执行频次', '工作日（周一至周五）');
  await chooseRole(frame, '小时', '17');
  await chooseRole(frame, '分钟', '12');
  await expect(frame.locator('.rw-schedule output')).toHaveText('周一至周五 17:12 · 上海时区');
}
async function chooseFour(frame) {
  for (const [metric, dimension] of roleAxes) {
    await frame.getByLabel('查找指标').fill(metric);
    await frame.getByRole('checkbox', { name: metric, exact: true }).check();
    const row = frame.locator('.role-line').filter({ hasText: metric });
    await row.getByRole('button', { name: '预警维度' }).click();
    await row.getByRole('option', { name: dimension.replace('*', '×'), exact: true }).click();
  }
  await frame.getByLabel('查找指标').fill('');
  await frame.getByRole('button', { name: '仅看已选' }).click();
}
test('工作日四项范围在未选择和重复接收人时定位原因，显式修改原任务后只保存一次', async (t) => {
  const frame = await openRoleForm(t, 820, true);
  const button = (name) => frame.getByRole('button', { name });
  const person = frame.getByLabel('姓名或 GEA 账号');
  const save = button('保存任务');
  const footer = frame.locator('.rw-foot');
  await button('新增角色预警').click();
  await chooseFour(frame);
  await chooseRoleTime(frame);
  await person.fill('张');
  await save.click();
  await expect(footer).toContainText('从搜索结果中选择接收人');
  await expect(person).toBeFocused();
  await button(/张慧丽/).click();
  await expect(footer).toContainText('已有角色预警');
  await save.click();
  await expect(button(/去编辑/)).toBeFocused();
  assert.equal(await frame.evaluate(() => window.calls.filter((c) => c.op === 'save').length), 0);
  await button(/去编辑/).click();
  await expect(frame.locator('.rw-schedule output')).toContainText('09:18');
  await chooseRoleTime(frame);
  await save.click();
  await expect(frame.locator('.rl-table tbody tr')).toContainText('17:12');
  const saves = await frame.evaluate(() => window.calls.filter((c) => c.op === 'save'));
  assert.equal(saves.length, 1);
  assert.equal(saves[0].task.id, 'role-id');
  assert.equal(saves[0].task.schedule.time, '17:12');
  assert.equal(saves[0].task.schedule.frequency, 'workdays');
  assert.deepEqual(
    saves[0].task.metrics,
    roleAxes.map(([metricName, dimension]) => ({
      metricName,
      dimension,
      scope: Object.fromEntries(dimension.split('*').map((d) => [d, '全部'])),
    })),
  );
});
test('角色预警逐项定位缺失维度、执行日，保存中防重，服务错误保留输入并可重试', async (t) => {
  const frame = await openRoleForm(t, 412);
  const button = (name) => frame.getByRole('button', { name, exact: true });
  const save = button('保存任务');
  const footer = frame.locator('.rw-foot');
  await frame.getByRole('button', { name: /新增角色预警/ }).click();
  await frame.getByLabel('姓名或 GEA 账号').fill('张');
  await frame.getByRole('button', { name: /张慧丽/ }).click();
  await save.click();
  await expect(footer).toContainText('至少勾选');
  await frame.getByRole('checkbox', { name: '作废率', exact: true }).check();
  await save.press('Enter');
  await expect(footer).toContainText('作废率');
  await expect(button('预警维度')).toBeFocused();
  await chooseRole(frame, '预警维度', '省区');
  await chooseRole(frame, '执行频次', '每周');
  await frame.getByLabel('周一', { exact: true }).uncheck();
  await save.click();
  await expect(footer).toContainText('请选择执行日');
  await expect(frame.getByLabel('周一', { exact: true })).toBeFocused();
  await chooseRoleTime(frame);
  await frame.evaluate(() => {
    const original = window.detection;
    window.detection = async (input) => {
      if (input.op !== 'save') return original(input);
      window.saveAttempts = (window.saveAttempts ?? 0) + 1;
      if (window.saveAttempts === 1)
        await new Promise((_, reject) => {
          window.failSave = () => reject(Error('授权已变更，请刷新'));
        });
      return original(input);
    };
  });
  await save.click();
  await expect(footer.getByRole('button', { name: /保存中/ })).toBeDisabled();
  await frame.evaluate(() => {
    document
      .querySelector('.rw-form')
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    window.failSave();
  });
  await expect(footer).toContainText('授权已变更，请刷新');
  await expect(footer).toBeInViewport();
  await expect(frame.locator('.rw-schedule output')).toContainText('17:12');
  assert.equal(await frame.evaluate(() => window.saveAttempts), 1);
  await save.click();
  await expect(frame.locator('.rl-table tbody tr')).toContainText('17:12');
  assert.equal(await frame.evaluate(() => window.saveAttempts), 2);
});
test('角色预警保存成功后回读失败，保留任务和回执，无需再新增', async (t) => {
  const frame = await openRoleForm(t);
  const button = (name) => frame.getByRole('button', { name });
  await button('新增角色预警').click();
  await frame.getByLabel('姓名或 GEA 账号').fill('张');
  await button(/张慧丽/).click();
  await chooseFour(frame);
  await chooseRoleTime(frame);
  await frame.evaluate(() => {
    const send = window.detection;
    window.detection = async (input) => {
      if (input.op === 'list' && window.savedTask) throw Error('服务繁忙');
      return send(input);
    };
  });
  await button('保存任务').click();
  await expect(frame.locator('.rw-notice')).toContainText('任务已保存，列表刷新失败');
  await expect(frame.locator('.rl-table tbody tr')).toContainText('17:12');
  await button('修改').click();
  await expect(frame.locator('.rw-foot')).not.toContainText('刷新失败');
  await expect(frame.locator('.role-line')).toHaveCount(4);
  await frame.getByRole('button', { name: '移除' }).first().click();
  await expect(frame.locator('.role-line')).toHaveCount(3);
  await button('取消').click();
  await button('修改').click();
  await expect(frame.locator('.role-line')).toHaveCount(4);
  assert.equal(await frame.evaluate(() => window.calls.filter((c) => c.op === 'save').length), 1);
});
test('角色范围按目录独立加载，新增或重试基地时保留省区选择且仍能操作', async (t) => {
  const f = await openRoleForm(t);
  await f.getByRole('button', { name: '新增角色预警' }).click();
  await f.getByRole('checkbox', { name: '作废率', exact: true }).check();
  await chooseRole(f, '预警维度', '省区');
  await chooseRole(f, '省区', '华东 / 江苏');
  await f.evaluate(() => {
    const api = window.detection;
    window.detection = async (input) => {
      if (input.op === 'scope-options' && input.kind === 'product' && !window.productStarted) {
        window.productStarted = true;
        return new Promise((_, reject) => {
          window.failProduct = () => reject(Error('加载失败'));
        });
      }
      return api(input);
    };
  });
  await f.getByRole('checkbox', { name: '准交率', exact: true }).check();
  const row = f.locator('.role-line').filter({ hasText: '准交率' });
  await row.getByRole('button', { name: '预警维度' }).click();
  await row.getByRole('option', { name: '基地', exact: true }).click();
  const region = f.getByRole('button', { name: '省区', exact: true });
  await expect(row.locator('.rm-values button')).toBeDisabled();
  await expect(region).toHaveText('华东 / 江苏');
  await chooseRole(f, '省区', '全部省区');
  await f.evaluate(() => window.failProduct());
  await expect(f.locator('.rw-foot')).toContainText('基地目录加载失败');
  await f.getByRole('button', { name: '重新加载检测范围' }).click();
  await expect(row.locator('.rm-values button')).toBeEnabled();
  await expect(region).toHaveText('全部省区');
  assert.equal(
    await f.evaluate(
      () => window.calls.filter((c) => c.op === 'scope-options' && c.kind === 'region').length,
    ),
    1,
  );
});

for (const width of [980, 412])
  test(
    '角色预警正式目录可选 38 项，按来源限制维度，阈值校验后保存、修改回显 ' + width,
    async (t) => {
      const frame = await setup(t, width, { sandboxed: true, roleMetrics: supportedRoleMetrics });
      frame.page().setDefaultTimeout(5000);
      await frame.getByRole('tab', { name: '角色预警' }).click();
      await frame.getByRole('button', { name: '新增角色预警' }).click();
      await expect(frame.getByText('已选 0 · 可选 38 / 163')).toBeVisible();
      const boxes = frame.locator('.role-catalog input[type=checkbox]:enabled');
      await expect(boxes).toHaveCount(38);
      assert.deepEqual(
        (await frame.locator('.role-catalog input:enabled + span').allTextContents()).sort(),
        supportedRoleMetrics.toSorted(),
      );
      await frame.getByLabel('姓名或 GEA 账号').fill('张');
      await frame.getByRole('button', { name: /张慧丽/ }).click();
      const choose = async (name) => {
        const box = frame.getByRole('checkbox', { name, exact: true });
        await box.press('Space');
        await expect(box).toBeChecked();
      };
      await choose('基地产品新鲜度');
      await expect(frame.locator('.rm-fixed')).toContainText('品类');
      await choose('基地库存差额');
      await chooseRole(frame, '预警维度', '品类×基地');
      const save = frame.getByRole('button', { name: '保存任务' });
      const limits = frame.getByRole('group', { name: '基地库存差额阈值' });
      const warning = limits.getByRole('spinbutton', { name: /预警/ });
      const severe = limits.getByRole('spinbutton', { name: /严重/ });
      await expect(warning).toHaveAttribute('aria-invalid', 'false');
      assert.ok(await limits.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await expect(warning).toHaveAccessibleDescription(/绝对值/);
      await save.click();
      await expect(warning).toBeFocused();
      await expect(warning).toHaveAccessibleDescription(/请填写预警阈值/);
      await warning.fill('100');
      await severe.fill('99');
      await save.click();
      await expect(severe).toBeFocused();
      await expect(severe).toHaveAttribute('aria-invalid', 'true');
      assert.equal(
        await frame.evaluate(() => window.calls.filter((x) => x.op === 'save').length),
        0,
      );
      await severe.fill('200');
      await save.click();
      await frame.getByRole('button', { name: '修改' }).click();
      await expect(warning).toHaveValue('100');
      await expect(severe).toHaveValue('200');
      assert.deepEqual(await frame.evaluate(() => window.savedTask.metrics[1].thresholds), {
        warning: 100,
        severe: 200,
      });
    },
  );
