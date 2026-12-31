import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from './helpers/prepared-assets.mjs';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod } from './helpers/mps-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import { authorPage } from './helpers/author-page.mjs';
const config = JSON.parse(await readFile('lib/static/mps/sql.config.json', 'utf8'));
const budgetTime = { time: '2026-12-04T12:00:00+08:00' };
function mpsPage(t, source, execute) {
  return mpsPageWithExactProductPeriod(t, source, execute, budgetTime);
}
function fixture({ queryId, parameters }) {
  const query = config.queries[queryId];
  const row =
    queryId === 'page.budget-performance'
      ? {
          source_basis: 'MONTHLY_BUDGET_UNTAXED_INCOME',
          month: parameters.start_month,
          budget: 300,
          actual: 150,
          budget_keys: 2,
          income_keys: 2,
          missing_budget_keys: 0,
          missing_income_records: 0,
          invalid: 0,
          matched_budget: 100,
          matched_income: 80,
        }
      : null;
  return {
    rows: row ? [row] : queryId.endsWith('.count') ? [{ total: 0 }] : [],
    returnedColumns: query.resultColumns ?? query.columns,
    configVersion: 'budget-fixture',
  };
}
async function openProcess(frame, month = '2026-12') {
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
}
test('third step shows full-company monthly budget once in both national tables and exports it', async (t) => {
  const { page, frame, calls } = await mpsPage(t, config, fixture);
  await openProcess(frame);
  const summary = frame.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(summary.getByRole('columnheader', { name: /销售月度预算达成率/ })).toBeVisible();
  const card = frame.getByRole('region', { name: '大类需求总表', exact: true });
  const help = card.getByRole('button', { name: '预算口径与来源', exact: true });
  const panel = card.getByRole('region', { name: '预算口径与来源', exact: true });
  await expect(panel).toBeHidden();
  await help.press('Enter');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('未税实绩除以预算');
  await expect(panel).toContainText('26-12 产品清单');
  const detail = calls.find((row) => row.queryId === 'budget-skus.detail');
  assert.equal(detail.parameters.catalog_month, '2026-12');
  assert.equal(detail.parameters.start_month, '202611');
  await help.press('Escape');
  await expect(panel).toBeHidden();
  await expect(summary).toContainText('销售月度预算（元）');
  await expect(summary).toContainText('300.00');
  await expect(summary).toContainText('50.00%');
  await expect(frame.getByRole('table', { name: '加工后的需求明细', exact: true })).toContainText(
    '50.00%',
  );
  const request = calls.filter((row) => row.queryId === 'page.budget-performance');
  assert.equal(request.length, 1);
  assert.deepEqual(request[0].parameters, {
    start_month: '202611',
    end_month_exclusive: '202612',
    as_of: '2026-11-30',
    start: '20261101',
    end_exclusive: '20261201',
    page_size: 1,
    offset: 0,
  });
  const pending = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载大类需求总表', exact: true }).click();
  const csv = await mpsDownloadText(await (await pending).path());
  assert.match(csv, /销售月度预算（万元）/);
  assert.match(csv, /0.03/);
  assert.match(csv, /50.00%/);
  await frame.locator('.ap-page-tab').filter({ hasText: '本月预估发货' }).click();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求加工与收敛' }).click();
  await expect(summary).toContainText('50.00%');
  assert.equal(calls.filter((row) => row.queryId === 'page.budget-performance').length, 1);
});

test('zero budget and missing company dimensions stay distinct from a denied read', async (t) => {
  let state = 'zero';
  const { frame, calls } = await mpsPage(t, config, (request) => {
    if (request.queryId !== 'page.budget-performance') return fixture(request);
    if (state === 'denied')
      return { failure: { reasonCode: 'RESOURCE_NOT_IN_DATASET', message: 'not granted to MPS' } };
    const response = fixture(request);
    Object.assign(
      response.rows[0],
      state === 'zero' ? { budget: 0 } : { budget: 0, budget_keys: 0 },
    );
    return response;
  });
  await openProcess(frame);
  await expect(frame.getByText('预算为0，达成率不可算。', { exact: false })).toBeVisible();
  await expect(frame.getByRole('table', { name: '大类需求总表', exact: true })).not.toContainText(
    'Infinity',
  );
  state = 'missing';
  await openProcess(frame, '2027-01');
  await expect(frame.getByText('预算缺失，达成率不可算。', { exact: false })).toBeVisible();
  state = 'denied';
  await openProcess(frame, '2027-02');
  await expect(
    frame.getByText('所需数据源尚未启用或发布，请联系管理员核对。', { exact: false }),
  ).toBeVisible();
  assert.equal(calls.filter((row) => row.queryId === 'page.budget-performance').length, 3);
});

test('a late previous-version budget cannot populate the newly selected month', async (t) => {
  let release;
  const { frame, calls } = await mpsPage(t, config, (request) => {
    if (
      request.queryId === 'page.budget-performance' &&
      request.parameters.start_month === '202611'
    )
      return new Promise((resolve) => {
        release = () => resolve(fixture(request));
      });
    const response = fixture(request);
    if (request.queryId === 'page.budget-performance')
      Object.assign(response.rows[0], { budget: 800, actual: 200 });
    return response;
  });
  await openProcess(frame);
  await expect
    .poll(() => calls.some((row) => row.queryId === 'page.budget-performance'))
    .toBe(true);
  const loading = frame
    .getByRole('table', { name: '大类需求总表', exact: true })
    .locator('tbody tr')
    .first();
  await expect(loading.locator('td').filter({ hasText: '读取中…' })).not.toHaveCount(0);
  await openProcess(frame, '2027-01');
  const summary = frame.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(summary).toContainText('25.00%');
  release();
  await expect(summary).not.toContainText('50.00%');
  await expect(summary).toContainText('800.00');
});

test('预算明细全部无法归类时说明评估采用月，保留全国金额', async (t) => {
  const { frame } = await mpsPage(t, config, (request) => {
    const response = fixture(request);
    if (request.queryId === 'budget-skus.detail')
      response.rows = [
        {
          sku: 'A',
          category: null,
          material_group: null,
          budget: 300,
          actual: 150,
          income_rows: 1,
          budget_keys: 1,
          missing_budget_keys: 0,
          missing_income_records: 0,
        },
      ];
    return response;
  });
  await openProcess(frame);
  const card = frame.getByRole('region', { name: '大类需求总表', exact: true });
  await expect(card).toContainText('按 26-12 产品清单未能匹配任何大类');
  await expect(card).toContainText('未归类的预算300.00元、实绩150.00元计入全国合计');
  await expect(card.getByRole('table')).toContainText('50.00%');
});

test('monthly budget fills the national category, material group and SKU rows while bases stay blank', async (t) => {
  const { page, frame } = await mpsPage(t, config, (request) => {
    const response = fixture(request);
    if (request.queryId === 'page.budget-performance') response.rows[0].budget = 350;
    if (request.queryId === 'budget-skus.detail')
      response.rows = [
        {
          sku: 'A',
          category: '汤圆',
          material_group: 'G',
          budget: 100,
          actual: 150,
          income_rows: 3,
        },
        {
          sku: 'B',
          category: '汤圆',
          material_group: 'G',
          budget: 200,
          actual: null,
          income_rows: 0,
        },
        {
          sku: 'OUT',
          category: null,
          material_group: null,
          budget: 50,
          actual: null,
          income_rows: 0,
        },
      ].map((row) => ({
        ...row,
        budget_keys: 1,
        missing_budget_keys: 0,
        missing_income_records: 0,
      }));
    if (request.queryId === 'products.count') response.rows = [{ total: 2 }];
    if (request.queryId === 'products.detail')
      response.rows = ['A', 'B'].map((sku) => ({
        ...Object.fromEntries(
          config.queries['products.detail'].columns.map((column) => [column, null]),
        ),
        stat_period: request.parameters.month,
        target_base: '郑州',
        material_code: sku,
        material_name: `汤圆产品${sku}`,
        responsible_item: '汤圆',
        series: '系列',
        product_item: 'G',
        source_rows: 1,
      }));
    return response;
  });
  await openProcess(frame);
  const summary = frame.getByRole('table', { name: '大类需求总表', exact: true });
  const detail = frame.getByRole('table', { name: '加工后的需求明细', exact: true });
  const budgets = (row) => row.locator('td, th').nth(1);
  const rates = (row) => row.locator('td, th').nth(2);
  const row = (table, label) => table.locator('tbody tr').filter({ hasText: label });
  await expect(budgets(row(summary, /^全国/))).toHaveText('350.00');
  await expect(rates(row(summary, /^全国/))).toHaveText('42.86%');
  await expect(budgets(row(summary, /^汤圆/))).toHaveText('300.00');
  await expect(rates(row(summary, /^汤圆/))).toHaveText('50.00%');
  await expect(frame.getByText('未归类的预算50.00元计入全国合计', { exact: false })).toBeVisible();
  await detail.getByRole('button', { name: '全国', exact: true }).click();
  const nationalCategory = detail.getByRole('button', { name: '全国 大类 · 汤圆', exact: true });
  await expect(budgets(nationalCategory.locator('xpath=ancestor::tr'))).toHaveText('300.00');
  await nationalCategory.click();
  const group = detail.getByRole('button', { name: '全国 物料组 · G', exact: true });
  await expect(rates(group.locator('xpath=ancestor::tr'))).toHaveText('50.00%');
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(budgets(row(detail, 'SKU · A 汤圆产品A'))).toHaveText('100.00');
  await expect(rates(row(detail, 'SKU · A 汤圆产品A'))).toHaveText('150.00%');
  await expect(budgets(row(detail, 'SKU · B 汤圆产品B'))).toHaveText('200.00');
  await expect(rates(row(detail, 'SKU · B 汤圆产品B'))).toHaveText('0.00%');
  const base = detail.getByRole('button', { name: '基地 · 郑州', exact: true });
  await expect(budgets(base.locator('xpath=ancestor::tr'))).toHaveText('');
  await base.click();
  await detail.getByRole('button', { name: '郑州 大类 · 汤圆', exact: true }).click();
  const repeatedSku = row(detail, 'SKU · A 汤圆产品A');
  await expect(repeatedSku).toHaveCount(2);
  await expect(budgets(repeatedSku.last())).toHaveText('');
  await expect(rates(repeatedSku.last())).toHaveText('');
  const pending = page.waitForEvent('download');
  await frame.getByRole('button', { name: '下载大类需求总表', exact: true }).click();
  assert.match(await mpsDownloadText(await (await pending).path()), /汤圆,0.03,50.00%/);
});

test('partial source fields preserve the APS company subtotal rate and show its limitation', async (t) => {
  const { frame } = await mpsPage(t, config, (request) => {
    const result = fixture(request);
    if (request.queryId === 'page.budget-performance')
      Object.assign(result.rows[0], {
        missing_budget_keys: 1,
        missing_income_records: 2,
        invalid: 3,
      });
    return result;
  });
  await openProcess(frame);
  await expect(frame.getByRole('table', { name: '大类需求总表', exact: true })).toContainText(
    '50.00%',
  );
  const notice = frame.getByText(/预算原始字段缺1项，实绩原始字段缺2项/);
  await expect(notice).toContainText('产销协同的全公司本币汇总金额');
  await expect(notice).not.toContainText('完整未税实绩');
});

test('a local page without SQL configuration keeps the third step readable and reports an unavailable budget', async (t) => {
  const page = await authorPage(t, budgetTime);
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await openProcess(frame);
  await expect(frame.getByRole('table', { name: '大类需求总表', exact: true })).toBeVisible();
  await expect(frame.getByText('本地页面未配置销售预算来源。', { exact: false })).toBeVisible();
});

test('预算列与达成率标注发货月份并以万元展示', async (t) => {
  const { frame } = await mpsPage(t, config, (request) => {
    const response = fixture(request);
    if (request.queryId === 'page.budget-performance')
      Object.assign(response.rows[0], { budget: 3000000, actual: 1500000 });
    return response;
  });
  await openProcess(frame);
  const table = frame.getByRole('table', { name: '大类需求总表', exact: true });
  await expect(
    table.getByRole('columnheader', { name: '26-11 销售月度预算（万元）', exact: true }),
  ).toBeVisible();
  await expect(
    table.getByRole('columnheader', { name: '26-11 销售月度预算达成率', exact: true }),
  ).toBeVisible();
  await expect(table).toContainText('300.00');
  await expect(table).not.toContainText('3,000,000');
});
