import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
import { displayMonth } from '../static/mps/source/month-display.js';
import { replayPoolProjection } from './helpers/mps-pool-replay.mjs';

function expectedFactoryProjection(draft) {
  const sourceChecks = structuredClone(draft.sourceChecks);
  for (const period of sourceChecks.periods) {
    for (const row of period.history.rows) {
      row['其中赠品'] = Number((row['含赠品数量'] - row['数量']).toFixed(3));
      row['数量'] = row['含赠品数量'];
    }
  }
  return replayPoolProjection({ ...draft, sourceChecks }, { current: true });
}

const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
function sourceFixture(periods, products = []) {
  return ({ queryId, parameters }) => {
    if (['products.detail', 'products.count'].includes(queryId)) {
      const offset = parameters.offset ?? 0;
      return {
        rows: queryId.endsWith('.count')
          ? [{ total: products.length }]
          : products.slice(offset, offset + parameters.page_size),
        returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
        configVersion: 'pool-filter-fixture',
        totalRowCount: products.length,
        offset,
        hasMorePages: offset + parameters.page_size < products.length,
      };
    }
    const period = periods.find((row) => row.month === parameters.month?.slice(0, 7));
    const history = queryId.startsWith('facts.factory-actual');
    const plan = queryId.startsWith('facts.plan-quantity');
    const records = history
      ? (period?.history.rows ?? [])
      : plan
        ? (period?.report.rows ?? [])
        : [];
    const rows = records.map((row) => ({
      ...Object.fromEntries(config.queries[queryId].columns.map((field) => [field, null])),
      ...(history
        ? Object.fromEntries(
            Object.entries({
              belong_base: row['基地'],
              material_code: row['产品编码'],
              material_name: row['产品名称'],
              product_categ_name: row['大类'],
              material_group_name: row['物料组'],
              factory_qty: row['含赠品数量'] ?? row['数量'],
              gift_qty:
                row['含赠品数量'] == null
                  ? 0
                  : Number((row['含赠品数量'] - row['数量']).toFixed(3)),
            }).map(([field, value]) => [field, value === '' ? null : (value ?? null)]),
          )
        : {
            belong_base: row['基地'],
            material_code: row['产品编码'],
            plan_qty_total: row['计划数量'],
            known_plan_qty_total: row['已知计划数量'] ?? row['计划数量'],
            source_plan_qty_total: row['源计划数量'] ?? row['计划数量'],
            source_rows: row['源记录数'] ?? 1,
            missing_rows: row['缺数量条数'] ?? 0,
            duplicate_rows: row['重复键条数'] ?? 0,
            source_date_start: row['源日期开始'] ?? null,
            source_date_end: row['源日期结束'] ?? null,
          }),
    }));
    const offset = parameters.offset ?? 0;
    return {
      rows: queryId.endsWith('.count')
        ? [{ total: rows.length }]
        : rows.slice(offset, offset + (parameters.page_size ?? 200)),
      returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
      configVersion: 'pool-filter-fixture',
      totalRowCount: rows.length,
      offset,
      hasMorePages: offset + (parameters.page_size ?? 200) < rows.length,
    };
  };
}
async function openChecks(t, products, periods, rawProducts) {
  const result = await mpsPage(t, config, sourceFixture(periods, rawProducts), {
    time: '2026-11-15T12:00:00+08:00',
  });
  const { frame } = result;
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame.getByRole('dialog').getByLabel('评估月份', { exact: true }).fill('2026-11');
  await frame.getByRole('button', { name: '创建本地版本', exact: true }).click();
  if (!rawProducts)
    await frame.getByLabel('选择产品关系CSV或Excel', { exact: true }).setInputFiles({
      name: '池外核对产品.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: XLSX.write(
        { SheetNames: ['产品'], Sheets: { 产品: XLSX.utils.json_to_sheet(products) } },
        { type: 'buffer', bookType: 'xlsx' },
      ),
    });
  const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
  await expect(section.getByRole('button', { name: '下载源值核对', exact: true })).toBeEnabled();
  return { ...result, section };
}
async function downloadRows(page, button, sheet) {
  const pending = page.waitForEvent('download');
  await button.click();
  const csv = await mpsDownloadText(await (await pending).path(), sheet);
  const book = XLSX.read(csv, { type: 'string', raw: true });
  return XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' });
}

test('来源核对保留池外非零BI和计划量，池外老品不归入当前产品', async (t) => {
  const { page, frame, section } = await openChecks(
    t,
    [
      {
        基地: '郑州',
        产品编码: 'A',
        产品名称: '新品',
        大类: '汤圆',
        系列: '系列',
        物料组: 'G',
        老品编码: 'OLD',
        老品名称: '老品',
      },
    ],
    [
      {
        month: '2026-07',
        history: {
          rows: [
            { 基地: '郑州', 产品编码: 'A', 产品名称: '来源旧称', 数量: 0 },
            { 基地: '郑州', 产品编码: 'OLD', 数量: 3 },
            { 基地: '郑州', 产品编码: 'OUT', 产品名称: '源池外产品', 数量: -2418 },
            { 基地: '郑州', 产品编码: 'ZERO', 数量: 0 },
          ],
        },
        report: {
          rows: [
            { 基地: '郑州', 产品编码: 'OUTP', 计划数量: 9 },
            { 基地: '郑州', 产品编码: 'ZERO', 计划数量: 0 },
            { 基地: '郑州', 产品编码: 'OLD', 计划数量: 7 },
          ],
        },
      },
    ],
  );
  const pool = section.getByRole('button', { name: '下载源值核对', exact: true });
  await expect(pool).toBeEnabled();
  const rows = await downloadRows(page, pool, '池外待补');
  assert.equal(rows.length, 4);
  assert.equal(rows.find((row) => row['产品编码'] === 'OUT')['数量'], '-2418');
  assert.equal(rows.find((row) => row['产品编码'] === 'OUTP')['计划数量'], '9');
  await section.getByRole('button', { name: '查看明细（4条异常）', exact: true }).click();
  const preview = frame.getByRole('dialog', { name: '基础核对异常与来源明细', exact: true });
  await expect(preview.locator('tbody tr')).toHaveCount(5);
  await expect(preview).toContainText('-2418');
  await expect(preview.getByRole('row').filter({ hasText: 'OUTP' })).toContainText('9');
  await preview.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  const all = await downloadRows(
    page,
    section.getByRole('button', { name: '下载源值核对', exact: true }),
    '来源明细',
  );
  assert.equal(all.length, 5);
  assert.equal(all.find((row) => row['产品编码'] === 'A')['产品名称'], '新品');
  assert.equal(all.find((row) => row['产品编码'] === 'A')['源产品名称'], '来源旧称');
  assert.equal(all.find((row) => row['产品编码'] === 'OUT')['产品名称'], '源池外产品（来源：BI）');
  assert.equal(
    all.find((row) => row['产品编码'] === 'OLD')['产品名称'],
    '老品（来源：产品关系替换品）',
  );
  const old = all.filter((row) => row['产品编码'] === 'OLD');
  assert.equal(old.length, 2);
  assert(old.every((row) => row['当前产品编码'] === '' && row['原因'] === '不在当前产品池'));
  assert.equal(old.find((row) => row['来源'] === 'BI')['数量'], '3');
  assert.equal(old.find((row) => row['来源'] === '计划量')['计划数量'], '7');
});

test(
  '留存底稿按当前产品SQL契约读取1217产品，分页与两表下载保留357条池外含赠品数据',
  {
    skip: !process.env.MPS_POOL_REPLAY_INPUT && '设置MPS_POOL_REPLAY_INPUT以只读回放留存底稿',
  },
  async (t) => {
    const { draft } = JSON.parse(await readFile(process.env.MPS_POOL_REPLAY_INPUT, 'utf8'));
    const before = JSON.stringify(draft);
    const expected = expectedFactoryProjection(draft);
    assert.equal(expected.products.length, 1217);
    assert.equal(expected.excluded.length, 357);
    assert.equal(expected.details.length, 16428);
    assert.equal(draft.productRaw.filter((row) => row.responsible_item === '粽子').length, 69);
    const rawProducts = draft.productRaw
      .filter((row) => row.responsible_item?.trim() !== '粽子')
      .map((row) => ({
        ...Object.fromEntries(
          config.queries['products.detail'].columns.map((field) => [field, null]),
        ),
        ...row,
        stat_period: row.stat_period ?? draft.month,
        target_base: row.target_base ?? '',
      }));
    const { page, frame, section } = await openChecks(
      t,
      draft.products,
      draft.sourceChecks.periods,
      rawProducts,
    );
    await expect(frame.getByText('1217 个产品', { exact: true })).toBeVisible();
    const pool = section.getByRole('button', { name: '下载源值核对', exact: true });
    await expect(pool).toBeEnabled({ timeout: 20000 });
    await section.getByRole('button', { name: '查看明细（357条异常）', exact: true }).click();
    const preview = frame.getByRole('dialog', { name: '基础核对异常与来源明细', exact: true });
    await expect(preview.getByRole('navigation', { name: '异常与来源明细分页' })).toContainText(
      '共16428条',
    );
    await expect(preview.locator('tbody tr')).toHaveCount(25);
    const previewKeys = () =>
      preview
        .locator('tbody tr')
        .evaluateAll((rows) =>
          rows.map((row) =>
            JSON.stringify(
              [...row.cells]
                .slice(0, 4)
                .map((cell) => (cell.textContent === '-' ? '' : cell.textContent)),
            ),
          ),
        );
    const keys = new Set(
      expected.excluded.map((row) =>
        JSON.stringify([displayMonth(row['月份']), row['来源'], row['基地'], row['产品编码']]),
      ),
    );
    const firstPage = await previewKeys();
    assert(firstPage.every((key) => keys.has(key)));
    await preview.getByRole('button', { name: '下一页来源明细', exact: true }).click();
    await expect(preview.getByRole('navigation', { name: '异常与来源明细分页' })).toContainText(
      '第2/658页',
    );
    await expect(preview.locator('tbody tr')).toHaveCount(25);
    const secondPage = await previewKeys();
    assert(secondPage.every((key) => keys.has(key)));
    assert.notDeepEqual(secondPage, firstPage);
    await expect(preview).toContainText('-2418');
    if (process.env.MPS_POOL_SCREENSHOT)
      await page.screenshot({ path: process.env.MPS_POOL_SCREENSHOT, fullPage: true });
    await preview.getByRole('button', { name: '关闭弹窗', exact: true }).click();
    const rows = await downloadRows(page, pool, '池外待补');
    const actual = rows.filter((row) => row['来源'] === 'BI');
    const plan = rows.filter((row) => row['来源'] === '计划量');
    assert.equal(rows.length, 357);
    assert.equal(actual.length, 65);
    assert.equal(plan.length, 292);
    assert.equal(actual.find((row) => row['数量'] === '-2418')['产品编码'], '10006933');
    assert(plan.every((row) => row['计划数量'] !== '' && Number(row['计划数量']) !== 0));
    assert.equal(new Set(rows.map((row) => row['产品编码'])).size, 117);
    const details = await downloadRows(
      page,
      section.getByRole('button', { name: '下载源值核对', exact: true }),
      '来源明细',
    );
    assert.equal(details.length, 16428);
    assert.equal(details.filter((row) => row['原因'] === '不在当前产品池').length, 357);
    assertReplayValues(rows, expected.excluded);
    assertReplayValues(details, expected.details);
    assert.equal(
      details.filter((row) => row['数量'] === '0' || row['计划数量'] === '0').length,
      1499,
    );
    assert(details.filter((row) => row['来源'] === 'BI').every((row) => row['计划数量'] === ''));
    assert(details.filter((row) => row['来源'] === '计划量').every((row) => row['数量'] === ''));
    assert.equal(JSON.stringify(draft), before);
  },
);

function assertReplayValues(actual, expected) {
  const columns = [
    '月份',
    '来源',
    '基地',
    '产品编码',
    '当前产品编码',
    '数量',
    '其中赠品',
    '计划数量',
    '已知计划数量',
    '源计划数量',
    '源记录数',
    '缺数量条数',
    '重复键条数',
    '源日期开始',
    '源日期结束',
  ];
  assert.deepEqual(Object.keys(actual[0]), [
    '月份',
    '来源',
    '基地',
    '产品编码',
    '当前产品编码',
    '产品名称',
    '源产品名称',
    '大类',
    '系列',
    '物料组',
    '源大类',
    '源系列',
    '数量',
    '其中赠品',
    '计划数量',
    '已知计划数量',
    '源计划数量',
    '源记录数',
    '缺数量条数',
    '重复键条数',
    '源日期开始',
    '源日期结束',
    '原因',
  ]);
  const values = (rows) =>
    rows.map((row) => JSON.stringify(columns.map((field) => String(row[field] ?? '')))).sort();
  assert.deepEqual(values(actual), values(expected));
}

test(
  '留存1286产品关系经草稿恢复，来源核对仍遵循当前排除粽子规则且原量不变',
  { skip: !process.env.MPS_POOL_REPLAY_INPUT && '设置MPS_POOL_REPLAY_INPUT以只读回放留存底稿' },
  async (t) => {
    const { draft } = JSON.parse(await readFile(process.env.MPS_POOL_REPLAY_INPUT, 'utf8'));
    const expected = expectedFactoryProjection(draft);
    const { page, frame } = await mpsPage(t, config, sourceFixture(draft.sourceChecks.periods), {
      time: '2026-11-15T12:00:00+08:00',
    });
    await page.evaluate(
      async (draft) =>
        window.openAuthor('mps', 1200, {
          version: 1,
          localDrafts: {
            format: 1,
            selected: draft.id,
            drafts: [
              {
                id: draft.id,
                name: draft.name,
                month: draft.month,
                pull: draft.pull,
                inputs: { products: { rows: draft.products, file: '留存产品关系' } },
                adjustments: { categoryDemand: [], shares: [], quantities: [], history: [] },
              },
            ],
          },
        }),
      draft,
    );
    const section = frame.getByRole('region', { name: '大类基础指标源值核对', exact: true });
    await expect(
      section.getByRole('button', { name: '查看明细（357条异常）', exact: true }),
    ).toBeEnabled();
    assert.equal(draft.products.length, 1286);
    assert.equal(expected.products.length, 1217);
    await expect(frame.getByText('1217 个产品', { exact: true })).toBeVisible();
    const saved = await page.evaluate(
      (id) =>
        window.readView().localDrafts.drafts.find((row) => row.id === id).inputs.products.rows,
      draft.id,
    );
    assert.deepEqual(saved, draft.products);
    const button = section.getByRole('button', { name: '下载源值核对', exact: true });
    assertReplayValues(await downloadRows(page, button, '池外待补'), expected.excluded);
    assertReplayValues(await downloadRows(page, button, '来源明细'), expected.details);
  },
);
