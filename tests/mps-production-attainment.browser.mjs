import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';
import {
  shipmentSourceResponse,
  shipmentSourceRow,
  syncShipmentSource,
} from './helpers/mps-shipment-source.mjs';
import { workflowStep } from './helpers/mps-edit.mjs';
import { checkMpsReportHeading } from './helpers/mps-report-heading.mjs';
import { makeRequest } from '../business/shared/configured-query-client.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const id = 'facts.production-attainment';
const cutoff = '2026-12-23';

test('第七步无需运行评估，展开才读统计基月，跨页重排并拦截不完整日报', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(
    'CREATE TABLE agents_scm_stock_detail_d(data_month TEXT,the_date TEXT,belong_base TEXT,material_code TEXT,material_name TEXT,channel_name TEXT,produce_in_qty REAL,produce_plan_adj REAL,produce_plan REAL)',
  );
  const insert = db.prepare('INSERT INTO agents_scm_stock_detail_d VALUES (?,?,?,?,?,?,?,?,?)');
  for (let day = 1; day <= 24; day++) {
    const date = `2026-12-${String(day).padStart(2, '0')}`;
    for (let index = 1; index <= 22; index++) {
      const code = 'P' + String(index).padStart(2, '0');
      insert.run(
        '2026-12-01',
        date,
        '郑州',
        code,
        '产品' + code,
        '直营',
        day === 24 ? 9999 : index,
        day === 23 ? 930 : 999,
        999,
      );
    }
    insert.run(
      '2026-12-01',
      date,
      '郑州',
      'A',
      '产品甲',
      '直营',
      day === 23 ? -2 : 0,
      day === 23 ? null : 0,
      620,
    );
    insert.run('2026-12-01', date, '华东', 'B', '产品乙', '直营', 1, 0, 1000);
  }
  config.queries[id].parameterSpec.gea_p98.maximum = 10;
  let mode = 'ok';
  const blocked = Promise.withResolvers();
  let arrived = false;
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      const { queryId, parameters } = query;
      const shipment = shipmentSourceResponse(config, query, [shipmentSourceRow()], cutoff);
      if (shipment) return shipment;
      const result = {
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'test',
        rows: queryId.endsWith('.count') ? [{ total: 0 }] : [],
      };
      if (!queryId.startsWith(id)) return result;
      assert.equal(parameters.month, '2026-12-01');
      assert.equal(parameters.cutoff, cutoff);
      const request = makeRequest(config, queryId, parameters);
      result.rows = db.prepare(request.sql).all(request.parameters);
      if (queryId === id && parameters.offset === 10) {
        if (mode === 'late') {
          arrived = true;
          return blocked.promise.then(() => result);
        }
        if (mode === 'short') result.rows.pop();
        if (mode === 'partial') result.dataStatus = 'partial';
        if (mode === 'warning') result.warnings = ['缺列'];
        if (mode === 'mixed') result.configVersion = 'other';
        if (mode === 'denied') return { success: false, error: { code: 'ACCESS_DENIED' } };
      }
      return result;
    },
    { time: '2026-12-24T12:00:00+08:00' },
  );
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame.getByRole('dialog').getByLabel('评估月份', { exact: true }).fill('2027-01');
  await frame.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
    name: '产品.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '基地,产品编码,产品名称,大类,系列,物料组,老品编码,老品名称\n郑州,A,产品甲,点心,甲,组,,\n华东,B,产品乙,汤圆,乙,组,,',
    ),
  });
  await expect(frame.getByRole('region', { name: '产品明细', exact: true })).toContainText(
    '产品甲',
  );
  await syncShipmentSource(frame, cutoff);
  await workflowStep(frame, '产销存报告');
  const report = frame.locator('details.wf-attainment');
  const summary = report.locator('summary');
  await expect(summary).toBeVisible();
  assert.equal(calls.filter((q) => q.queryId.startsWith(id)).length, 0);
  await summary.press('Enter');
  const table = report.getByRole('table', { name: '进度欠量 TOP20' });
  await expect(report).toContainText('截至 2026-12-23');
  await expect(table.locator('tbody tr')).toHaveCount(20);
  await expect(table.locator('tbody tr').first()).toContainText('P01667');
  await expect(report.locator('dd').last()).toHaveText('23');
  await page.setViewportSize({ width: 1920, height: 1260 });
  for (const width of [1550, 755, 440]) {
    await page.evaluate((width) => {
      document.getElementById('root').style.width = width + 300 + 'px';
    }, width);
    await expect
      .poll(() => page.locator('iframe').evaluate((node) => node.clientWidth))
      .toBe(width);
    await report.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    assert.ok(await report.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    if (width === 440) {
      const wrap = report.getByRole('region', { name: '进度欠量 TOP20 明细' });
      await wrap.scrollIntoViewIfNeeded();
      await wrap.evaluate((node) => {
        node.scrollLeft = node.scrollWidth;
        node.scrollTop = node.scrollHeight;
      });
      await expect(table.getByRole('rowheader', { name: 'P19', exact: true })).toBeInViewport();
      await expect(table.getByRole('columnheader', { name: 'SKU 编码' })).toBeInViewport();
      await wrap.evaluate((node) => node.scrollTo(0, 0));
    }
    if (process.env.MPS_ATTAINMENT_EVIDENCE)
      await report.screenshot({
        path: `${process.env.MPS_ATTAINMENT_EVIDENCE}/report-${width}.png`,
      });
  }
  await checkMpsReportHeading(page, {
    title: summary,
    controls: [report.getByRole('button', { name: '重新读取' })],
    table: report.locator('dl'),
    report,
  });
  const base = frame.getByLabel('基地筛选', { exact: true });
  await base.selectOption('华东');
  await expect(report).toContainText('当前范围计划为零');
  await expect(table).toHaveCount(0);
  await base.selectOption('');
  await expect(table.locator('tbody tr')).toHaveCount(20);
  const search = frame.getByLabel('搜索当前步骤', { exact: true });
  await search.fill('产品甲');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table.locator('tbody tr')).toContainText('原计划');
  await expect(report.locator('dd').nth(3)).toHaveText('462');
  await expect(report.locator('dd').nth(5)).toHaveText('-2');
  await search.fill('');
  assert.deepEqual(
    calls
      .filter((q) => q.queryId === id)
      .map((q) => q.parameters.offset)
      .sort((a, b) => a - b),
    [0, 10, 20],
  );
  const reload = report.getByRole('button', { name: /重新读取|重试/ });
  for (mode of ['short', 'partial', 'warning', 'mixed', 'denied']) {
    await reload.click();
    await expect(report.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(report).toContainText(mode === 'denied' ? '权限' : '暂不汇总');
    await expect(table).toHaveCount(0);
  }
  mode = 'ok';
  await reload.click();
  await expect(table).toBeVisible();
  db.exec(
    "UPDATE agents_scm_stock_detail_d SET produce_in_qty=NULL WHERE material_code='P02' AND the_date='2026-12-02'",
  );
  await reload.click();
  await expect(report).toContainText('生产入库缺失');
  await expect(table).toHaveCount(0);
  db.exec(
    "UPDATE agents_scm_stock_detail_d SET produce_in_qty=2 WHERE material_code='P02' AND the_date='2026-12-02'",
  );
  for (const [change, issue] of [
    [
      "DELETE FROM agents_scm_stock_detail_d WHERE material_code='A' AND the_date='2026-12-23'",
      '缺日或截止日不一致',
    ],
    [
      "INSERT INTO agents_scm_stock_detail_d SELECT * FROM agents_scm_stock_detail_d WHERE material_code='A' AND the_date='2026-12-23'",
      '日报重复',
    ],
    [
      "UPDATE agents_scm_stock_detail_d SET produce_plan=NULL WHERE material_code='A' AND the_date='2026-12-23'",
      '生产计划缺失',
    ],
    [
      "UPDATE agents_scm_stock_detail_d SET produce_plan_adj='bad' WHERE material_code='P01' AND the_date='2026-12-23'",
      '生产计划缺失或无效',
    ],
  ]) {
    db.exec('SAVEPOINT source_check');
    db.exec(change);
    await reload.click();
    await expect(report).toContainText(issue);
    await expect(table).toHaveCount(0);
    db.exec('ROLLBACK TO source_check');
    db.exec('RELEASE source_check');
  }
  mode = 'late';
  await reload.click();
  await expect.poll(() => arrived).toBe(true);
  const versions = frame.getByLabel('评估版本选择', { exact: true });
  const before = await versions.inputValue();
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog');
  await dialog.getByLabel('评估月份', { exact: true }).fill('2027-01');
  await dialog.getByLabel('版本名称', { exact: true }).fill('切换版本核对');
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await expect(versions).not.toHaveValue(before);
  blocked.resolve();
  await workflowStep(frame, '产销存报告');
  await expect(summary).toBeVisible();
  await expect(report.locator('dd')).toHaveCount(0);
  await expect(table).toHaveCount(0);
});
