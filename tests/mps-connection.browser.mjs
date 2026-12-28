import { openMpsProductDetails } from './helpers/mps-page.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { authorPage } from './helpers/author-page.mjs';
const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
async function fixture(t, { failEvents = false, sql } = {}) {
  const page = await authorPage(t, { mpsConfig: config, mpsResource: true });
  page.setDefaultTimeout(5000);
  const calls = [];
  const contexts = [];
  await page.route('**/api/agent-workbench/config', (route) =>
    route.fulfill({ json: { cwd: '/fixture-author-workspace' } }),
  );
  await page.route('**/api/agent-manage/resources?*', (route) =>
    route.fulfill({
      json: [{ id: 'inventory-mps', kind: 'prompt', installed: true, enabled: true }],
    }),
  );
  await page.route('**/api/agent-manage/resources/select', (route) =>
    route.fulfill({ json: { preset: 'inventory-mps' } }),
  );
  await page.route('**/api/agent-workbench/page', async (route) => {
    const input = route.request().postDataJSON();
    calls.push(input);
    if (input.operation === 'context') contexts.push(input.parameters);
    if (input.operation === 'events' && failEvents)
      return route.fulfill({ status: 400, json: { error: 'PAGE_SESSION_EXPIRED' } });
    if (input.operation === 'sql') {
      const { queryId } = input.parameters;
      const response = await sql?.(input.parameters);
      if (typeof response === 'string')
        return route.fulfill({ status: 400, json: { error: response } });
      const rows =
        response ??
        (queryId === 'products.period'
          ? [{ month: null }]
          : queryId.endsWith('.count')
            ? [{ total: 0 }]
            : []);
      return route.fulfill({
        json: {
          rows,
          returnedColumns: config.queries[queryId].columns,
          configVersion: 'v1',
          totalRowCount: queryId.endsWith('.count') ? rows[0].total : rows.length,
          offset: 0,
          hasMorePages: false,
          dataStatus: 'ok',
          warnings: [],
        },
      });
    }
    await route.fulfill({
      json:
        input.operation === 'open'
          ? { owner: 'fixture-owner', binding: { surface: 'mps', tool: 'mps_page' } }
          : input.operation === 'events' || input.operation === 'catalog'
            ? []
            : {},
    });
  });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: '需求确认', exact: true })).toBeVisible();
  return {
    page,
    frame,
    calls,
    contexts,
    recover: () => {
      failEvents = false;
    },
  };
}

test('MPS首次自动连接，切换步骤持续发布上下文并保留原草稿', { timeout: 30000 }, async (t) => {
  const { page, frame, calls, contexts } = await fixture(t);
  await expect.poll(() => calls.some((call) => call.operation === 'open')).toBe(true);
  await expect
    .poll(() => contexts.some((context) => context.parts?.navigation?.tab === 'check'))
    .toBe(true);
  await expect(frame.locator('.author-questions')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Core草稿接口fixture' })).toHaveValue(
    '历史草稿，请保留。',
  );
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await expect.poll(() => contexts.at(-1)?.parts?.navigation?.tab).toBe('ship');
  assert.equal(await page.evaluate(() => window.corePrompts.length), 0);
});

test('MPS页面能力断开显示中文原因及重连入口', { timeout: 30000 }, async (t) => {
  const { page, calls, contexts, recover } = await fixture(t, { failEvents: true });
  await expect(page.getByRole('alert').filter({ hasText: '页面连接已失效' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'pageReconnect', exact: true })).toBeEnabled();
  recover();
  await page.getByRole('button', { name: 'pageReconnect', exact: true }).click();
  await expect.poll(() => calls.filter((call) => call.operation === 'open').length).toBe(2);
  await expect
    .poll(() => contexts.some((context) => context.parts?.navigation?.tab === 'check'))
    .toBe(true);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Core草稿接口fixture' })).toHaveValue(
    '历史草稿，请保留。',
  );
});

test('MPS查询拒绝后结束加载，重试空集与读取失败分别显示', { timeout: 30000 }, async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  let denied = true;
  const { frame } = await fixture(t, {
    sql: async ({ queryId }) => {
      if (queryId !== 'products.period') return;
      await gate.promise;
      return denied ? 'DATA_PERMISSION_DENIED' : undefined;
    },
  });
  const products = await openMpsProductDetails(frame);
  await expect(products.getByRole('button', { name: '同步中…', exact: true })).toBeDisabled();
  gate.resolve();
  await expect(products.getByRole('alert')).toHaveText('当前账号暂无数据权限');
  await expect(products.getByRole('button', { name: '同步产品', exact: true })).toBeEnabled();
  denied = false;
  await products.getByRole('button', { name: '同步产品', exact: true }).click();
  await expect(products.getByRole('alert')).toHaveCount(0);
  await expect(products.getByRole('button', { name: '同步产品', exact: true })).toBeEnabled();
  await expect(products.getByText('0 个产品', { exact: true })).toBeVisible();
});

test('需求确认等待真实来源，网络波动时只自动重试失败的查询', async (t) => {
  const firstProduct = Promise.withResolvers();
  const recoveredProduct = Promise.withResolvers();
  t.after(() => {
    firstProduct.resolve();
    recoveredProduct.resolve();
  });
  let productAttempts = 0;
  const { frame } = await fixture(t, {
    sql: async ({ queryId }) => {
      if (queryId !== 'products.period') return;
      if (++productAttempts === 1) {
        await firstProduct.promise;
        return 'GEA_SQL_QUERY_TIMEOUT';
      }
      await recoveredProduct.promise;
    },
  });
  const progress = frame.getByRole('region', { name: '数据加载进度' });
  await expect(progress.getByRole('progressbar')).toBeVisible({ timeout: 2000 });
  await expect(progress.getByRole('status').first()).toContainText('项数据已核对');
  await expect(
    frame.getByRole('region', { name: '大类预估需求数量' }).getByRole('table'),
  ).toHaveCount(0);
  await expect.poll(() => productAttempts).toBe(1);
  await frame
    .getByLabel('评估版本选择')
    .evaluate((element) => element.dispatchEvent(new Event('change', { bubbles: true })));
  firstProduct.resolve();
  await expect(progress.getByText('连接暂时不稳定，正在重试。')).toBeVisible();
  await expect.poll(() => productAttempts).toBe(2);
  recoveredProduct.resolve();
  await expect(progress.getByRole('status').first()).toContainText('数据已核对');
  await expect(progress.getByRole('progressbar')).toHaveCount(0);
  await expect(progress.getByRole('status').first()).toHaveText('数据已核对，1 项来源需要处理');
  await expect(progress.getByText('数据来源待处理', { exact: true })).toBeVisible();
  await expect(progress.getByRole('listitem')).toHaveCount(1);
  await expect(progress.getByRole('listitem')).toContainText('发货快照');
  await expect(
    (await openMpsProductDetails(frame)).getByText('0 个产品', { exact: true }),
  ).toBeVisible();
  await expect(progress.getByText('连接暂时不稳定，正在重试。')).toHaveCount(0);
  assert.equal(productAttempts, 2);
});

test('两次超时后停止自动重试，用户可单独恢复产品清单', async (t) => {
  let attempts = 0;
  let reachable = false;
  const { frame } = await fixture(t, {
    sql: async ({ queryId }) => {
      if (queryId !== 'products.period') return;
      attempts++;
      if (!reachable) return 'GEA_SQL_QUERY_TIMEOUT';
    },
  });
  const progress = frame.getByRole('region', { name: '数据加载进度' });
  await expect(progress.getByRole('status').first()).toContainText('项来源需要处理');
  const retry = progress.getByRole('button', { name: '重试产品清单', exact: true });
  await expect(progress.getByRole('listitem').filter({ hasText: '产品清单' })).toContainText(
    '读取失败',
  );
  await expect(progress.getByRole('listitem').filter({ hasText: '产品清单' })).toContainText(
    '连接暂时不稳定',
  );
  await expect(retry).toBeEnabled();
  assert.equal(attempts, 2);
  await expect(frame.getByRole('region', { name: '大类预估需求数量' })).toContainText(
    '需求暂不可计算',
  );
  reachable = true;
  await retry.click();
  await expect.poll(() => attempts).toBe(3);
  const products = await openMpsProductDetails(frame);
  await expect(products.getByRole('alert')).toHaveCount(0);
  await expect(frame.getByRole('region', { name: '产品明细' })).toContainText('0 个产品');
});

test('其他业务页的快捷问题继续转入草稿', { timeout: 30000 }, async (t) => {
  const page = await authorPage(t);
  await page.evaluate(() => window.openAuthor('category', 1200));
  const frame = page.frameLocator('iframe');
  await expect
    .poll(() => frame.locator('body').evaluate(() => window.dshPageInteraction?.available()))
    .toBe(true);
  await frame.locator('.author-questions summary').press('Enter');
  await frame.locator('.author-question-list button').first().press('Enter');
  await expect.poll(() => page.evaluate(() => window.persisted)).toBe(1);
  await expect(frame.locator('.author-quote-status')).toContainText('已转入当前对话草稿');
  assert.match(await page.evaluate(() => window.peerDraft), /^历史草稿，请保留。引用：/);
  assert.equal(await page.evaluate(() => window.corePrompts.length), 0);
});

test('上一财年发运占比失败后可从待处理来源重试并采用新结果', async (t) => {
  let attempts = 0;
  const { frame } = await fixture(t, {
    sql: async ({ queryId }) => {
      if (queryId === 'facts.history-annual' && ++attempts <= 2) return 'GEA_SQL_QUERY_TIMEOUT';
    },
  });
  const progress = frame.getByRole('region', { name: '数据加载进度' });
  const item = progress.getByRole('listitem').filter({ hasText: '上一财年发运占比' });
  await expect(item).toContainText('读取失败');
  assert.equal(attempts, 2);
  await item.getByRole('button', { name: '重试上一财年发运占比', exact: true }).click();
  await expect.poll(() => attempts).toBe(3);
  await expect(item).toHaveCount(0);
});

for (const rejected of ['facts.plan-quantity.count', 'facts.plan-quantity.calculation.atomic'])
  test(`工厂仓实绩服务暂不可用只补读一次，数据库拒绝计划量时保留原错误 ${rejected}`, async (t) => {
    let month;
    let actualAttempts = 0;
    let plans = 0;
    const { frame } = await fixture(t, {
      sql: async ({ queryId, parameters }) => {
        if (queryId === rejected) month ??= parameters.month;
        if (queryId === 'facts.factory-actual.count') {
          month ??= parameters.month;
          if (parameters.month === month) return [{ total: 1 }];
        }
        if (
          !month ||
          parameters.month !== month ||
          !['facts.factory-actual', rejected].includes(queryId)
        )
          return;
        if (queryId === 'facts.factory-actual') {
          if (++actualAttempts === 1) return 'CUBE_UNAVAILABLE';
          return [
            {
              belong_base: '郑州',
              material_code: 'A',
              material_name: '产品A',
              product_categ_name: '水饺',
              material_group_name: '组',
              factory_qty: 100,
              gift_qty: 0,
            },
          ];
        } else {
          plans++;
          return 'DATABASE_QUERY_REJECTED';
        }
      },
    });
    const progress = frame.getByRole('region', { name: '数据加载进度' });
    await expect(progress.getByRole('button', { name: '重试近三月实绩与计划' })).toBeEnabled();
    assert.equal(actualAttempts, 2);
    assert.equal(plans, 1);
  });
