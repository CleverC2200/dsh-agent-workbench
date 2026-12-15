import { beginAdjustment, saveAdjustment, workflowStep } from './helpers/mps-edit.mjs';
import { seedUnitWeights } from './helpers/mps-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
test('第5步移除件吨系数区块，历史人工系数在配置修改与恢复后保留', async (t) => {
  const { page, frame } = await mpsPage(t, config, ({ queryId, parameters }) => {
    const rows = queryId.startsWith('products.')
      ? [
          {
            ...Object.fromEntries(
              config.queries['products.detail'].columns.map((key) => [key, null]),
            ),
            stat_period: parameters.month,
            material_code: '10002234',
            material_name: '产品',
            target_base: '郑州',
            responsible_item: '水饺',
            source_rows: 1,
            net_weight: '7.68000000',
            weight_unit: 'KG',
            measure_unit: 'ST',
          },
        ]
      : [];
    const count = queryId.endsWith('.count');
    return {
      rows: count ? [{ total: rows.length }] : rows,
      returnedColumns: config.queries[queryId].columns,
      rejectedColumns: [],
      configVersion: 'product-weight',
      totalRowCount: rows.length,
      offset: parameters.offset ?? 0,
      hasMorePages: false,
    };
  });
  await workflowStep(frame, '约束与配置');
  await seedUnitWeights(frame, [
    {
      base: '郑州',
      code: '10002234',
      tonsPerPiece: 0.009,
      channels: '经销商',
      source: { configVersion: '历史版本', readAt: '2026-12-01T00:00:00.000Z' },
    },
  ]);
  await workflowStep(frame, '约束与配置');
  const view = frame.getByRole('region', { name: '约束与配置', exact: true });
  await beginAdjustment(frame);
  await view.locator('summary').filter({ hasText: '高级配置：' }).click();
  await expect(view.getByRole('table', { name: '件吨系数', exact: true })).toHaveCount(0);
  await expect(view.getByRole('button', { name: '读取件吨系数', exact: true })).toHaveCount(0);
  await expect(view.getByLabel('郑州 10002234 件吨系数', { exact: true })).toHaveCount(0);
  const days = view.locator('input[aria-label$="生产天数"]').first();
  await days.fill('20');
  await days.blur();
  await saveAdjustment(frame);
  const selectedWeights = () =>
    page.evaluate(() => {
      const state = window.readView().localDrafts;
      return state.drafts.find((draft) => draft.id === state.selected).unitWeights;
    });
  assert.deepEqual(await selectedWeights(), [
    {
      base: '郑州',
      code: '10002234',
      tonsPerPiece: 0.009,
      channels: '经销商',
      source: { configVersion: '历史版本', readAt: '2026-12-01T00:00:00.000Z' },
    },
  ]);
  const reloaded = page.waitForEvent('framenavigated', {
    predicate: (frame) => frame.parentFrame() !== null,
  });
  await page.locator('iframe').evaluate((element) => element.setAttribute('src', element.src));
  await reloaded;
  await workflowStep(frame, '约束与配置');
  assert.deepEqual(await selectedWeights(), [
    {
      base: '郑州',
      code: '10002234',
      tonsPerPiece: 0.009,
      channels: '经销商',
      source: { configVersion: '历史版本', readAt: '2026-12-01T00:00:00.000Z' },
    },
  ]);
});
