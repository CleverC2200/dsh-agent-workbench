import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';
import { workflowStep } from './helpers/mps-edit.mjs';
import { shipmentSourceResponse, shipmentSourceRow } from './helpers/mps-shipment-source.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));

test('步骤三已结月全国含池外，产品行和筛选用池内，读失败不冒用第二步数量，重试后导出一致', async (t) => {
  let partial = true;
  const { page, frame, calls } = await mpsPage(
    t,
    config,
    (query) => {
      const { queryId: id, parameters } = query;
      const delivery = shipmentSourceResponse(
        config,
        query,
        [shipmentSourceRow({ shipped: 555 })],
        parameters.month === '2026-11-01' ? '2026-11-30' : '2026-12-10',
      );
      if (delivery) return delivery;
      const factory = id.startsWith('facts.factory-actual');
      const records = factory
        ? [
            { belong_base: '郑州', material_code: 'A', factory_qty: 100.787, gift_qty: 1 },
            { belong_base: '郑州', material_code: 'OUT', factory_qty: 9, gift_qty: 0 },
          ]
        : id.startsWith('products.')
          ? [
              {
                stat_period: parameters.month,
                target_base: '郑州',
                material_code: 'A',
                material_name: '产品甲',
                responsible_item: '水饺',
                product_item: '组',
                product_item_name: '组',
                series: '系列',
                source_rows: 1,
              },
            ]
          : [];
      const columns = config.queries[id].columns ?? ['total'];
      return {
        rows: id.endsWith('.count')
          ? [{ total: records.length }]
          : records.map((row) => ({
              ...Object.fromEntries(columns.map((c) => [c, null])),
              ...row,
            })),
        returnedColumns: columns,
        rejectedColumns: [],
        configVersion: 'fixture',
        totalRowCount: records.length,
        offset: 0,
        hasMorePages: false,
        dataStatus: partial && id === 'facts.factory-actual' ? 'partial' : 'ok',
      };
    },
    { time: '2026-12-10T12:00:00+08:00' },
  );
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toHaveValue('2026-12');
  await workflowStep(frame, '需求加工与收敛');
  const section = frame.getByRole('region', { name: '大类需求总表', exact: true });
  const total = section.locator('tbody tr').first().locator('td');
  await expect(section.getByRole('button', { name: '重试工厂仓实绩' })).toBeVisible();
  await expect(total.nth(3)).toHaveText('—');
  partial = false;
  await section.getByRole('button', { name: '重试工厂仓实绩' }).click();
  await expect(total.nth(3)).toHaveText('109.787');
  await expect(section.locator('tbody tr').nth(1).locator('td').nth(3)).toHaveText('100.787');
  assert(
    calls.some(
      (q) =>
        q.queryId === 'facts.factory-actual' &&
        q.parameters.month === '2026-11-01' &&
        q.parameters.next_month === '2026-12-01',
    ),
  );
  const download = page.waitForEvent('download');
  await section.getByRole('button', { name: '下载大类需求总表' }).click();
  const csv = await mpsDownloadText(await (await download).path());
  assert.match(csv, /全国,.*109\.787/);
  assert.match(csv, /水饺,.*100\.787/);
  await frame.getByLabel('搜索当前步骤', { exact: true }).fill('产品甲');
  await expect(total.first()).toHaveText('当前范围合计');
  await expect(total.nth(3)).toHaveText('100.787');
  await frame.getByLabel('搜索当前步骤', { exact: true }).fill('');
  await expect(total.nth(3)).toHaveText('109.787');
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame.getByRole('dialog').getByLabel('评估月份', { exact: true }).fill('2027-01');
  await frame.getByRole('button', { name: '创建本地版本', exact: true }).click();
  await workflowStep(frame, '需求加工与收敛');
  await expect(section).not.toContainText('109.787');
  assert(
    !calls.some((q) => q.queryId === 'facts.factory-actual' && q.parameters.month === '2026-12-01'),
  );
});
