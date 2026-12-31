import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { mpsPageWithExactProductPeriod as mpsPage } from './helpers/mps-page.mjs';
import { mpsDownloadText } from './helpers/mps-download.mjs';
const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const row = (kind, values) => ({
  ...Object.fromEntries(config.queries[kind + '.detail'].columns.map((c) => [c, null])),
  source_rows: 1,
  ...values,
});
function fixture(records, options = {}) {
  return ({ queryId, parameters }) => {
    const kind = queryId.split('.')[0];
    if (kind === 'products' && options.forecastProducts) {
      const products = options.forecastProducts.map((code) =>
        row(kind, {
          stat_period: parameters.month,
          target_base: '基地甲',
          material_code: code,
          material_name: '产品甲',
          responsible_item: '汤圆',
          series: '系列甲',
          product_item: '组甲',
          product_item_name: '组名甲',
        }),
      );
      return {
        rows: queryId.endsWith('.count') ? [{ total: products.length }] : products,
        returnedColumns: config.queries[queryId].columns,
        configVersion: 'v1',
        totalRowCount: products.length,
        offset: parameters.offset ?? 0,
        hasMorePages: false,
      };
    }
    if (!['forecast', 'delivery'].includes(kind))
      return {
        rows: queryId.endsWith('.count') ? [{ total: 0 }] : [],
        returnedColumns: config.queries[queryId].columns ?? ['total'],
        configVersion: 'v1',
        totalRowCount: 0,
        offset: parameters.offset ?? 0,
        hasMorePages: false,
      };
    if (options.deny?.(kind)) throw Error('AGENT_ACCESS_DENIED');
    const period = parameters.months[0];
    const values = records(kind, period).map((row) => ({
      ...row,
      stat_month:
        kind === 'forecast'
          ? `${period.slice(0, 4)}/${Number(period.slice(5))}`
          : period.replace('-', ''),
    }));
    return {
      rows: queryId.endsWith('.count')
        ? [{ total: values.length }]
        : values.slice(
            parameters.offset,
            parameters.offset + (options.truncated ? 1 : parameters.page_size),
          ),
      returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
      configVersion: 'v1',
    };
  };
}
async function december(frame) {
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  await frame.getByRole('dialog').getByLabel('评估月份', { exact: true }).fill('2026-12');
  await frame.getByRole('button', { name: '创建本地版本', exact: true }).click();
}
const source = (kind, month) =>
  kind === 'forecast'
    ? [
        row(kind, {
          stat_month: month,
          belong_base: '基地甲',
          material_code: '001',
          material_name: '产品甲',
          current_month_forecast_qty: 0,
          next_month_forecast_qty: 12.5,
        }),
      ]
    : [
        row(kind, {
          stat_month: month,
          dimension_type: '业务大类值',
          belong_base: '基地甲',
          dimension_value: '汤圆',
          dimension_act_dl_qty: '12.000000',
          fiscal_year: '2026/27',
          national_dimension_fiscal_act_dl_qty: '1000.000000',
          dimension_act_dl_qty_rate: '0.012000000000',
          year_on_year_rate: '-0.125000000000',
        }),
        row(kind, {
          stat_month: month,
          dimension_type: '业务产品值',
          belong_base: '基地甲',
          dimension_value: '001',
          product_name: '产品甲',
          dimension_act_dl_qty: '12.000000',
          national_dimension_fiscal_act_dl_qty: '800.000000',
          dimension_act_dl_qty_rate: '0.015000000000',
        }),
      ];
test('one forecast batch drives two selectable target months and delivery source ratios remain separate', async (t) => {
  const { page, frame, calls, contexts } = await mpsPage(
    t,
    config,
    fixture(source, { forecastProducts: ['001'] }),
    { time: '2026-11-15T12:00:00+08:00' },
  );
  await december(frame);
  const forecast = frame.getByRole('region', {
    name: '模型预测',
    exact: true,
  });
  await expect(forecast.getByText('业务来源', { exact: true })).toBeVisible();
  const forecastPeriod = forecast.locator('.dc-card-head').getByLabel('预测期间', { exact: true });
  await expect(forecastPeriod).toBeVisible();
  await forecast.getByRole('button', { name: '口径说明', exact: true }).click();
  await expect(forecast).toContainText('数量合计0件');
  await forecastPeriod.selectOption('2');
  await expect(forecastPeriod.locator('option:checked')).toHaveText('27-1');
  await expect(forecast).toContainText('数量合计12.5件');
  await forecast.getByRole('button', { name: '预览当前明细' }).click();
  await forecast.getByRole('button', { name: '基地 1', exact: true }).click();
  const preview = frame.getByRole('dialog');
  await expect(preview.locator('th')).toHaveText(['名称', '数量合计（件）']);
  await expect(preview.locator('tbody tr').first().locator('td').nth(1)).toHaveText('12.5');
  await expect(preview).not.toContainText('公式');
  await preview.getByRole('button', { name: '关闭弹窗' }).click();
  const download = page.waitForEvent('download');
  await forecast.getByRole('button', { name: /^下载(销售提报|模型预测|历史同期发货)$/ }).click();
  const csv = await mpsDownloadText(await (await download).path());
  assert.match(csv, /预测批次,源批次月份,源当月预测数量,源下一月预测数量,源记录数,读取状态/);
  assert(csv.includes('2026-12,2026/12,0,12.5,1,ready'));
  await expect
    .poll(() => contexts.at(-1)?.parts?.check?.sourceSummaries?.forecast?.missingReasons)
    .toEqual([]);
  const [headers, ...records] = csv
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(','));
  assert.equal(headers.filter((name) => name === '缺项原因').length, 1);
  const next = records.find((record) => record[headers.indexOf('月份')] === '2027-01');
  assert(next);
  assert.equal(next[headers.indexOf('产品编码')], '001');
  assert.equal(next[headers.indexOf('数量')], '12.5');
  assert.equal(next[headers.indexOf('预测批次')], '2026-12');
  const allDownload = page.waitForEvent('download');
  await forecast
    .getByRole('button', { name: /^下载(销售提报|模型预测|历史同期发货)$/, exact: true })
    .click();
  const allCsv = await mpsDownloadText(await (await allDownload).path(), '全部已读明细');
  assert(allCsv.includes('汤圆'));
  assert(allCsv.includes('2026-12,基地甲,001'));
  assert(allCsv.includes('2027-01,基地甲,001'));
  const delivery = frame.getByRole('region', {
    name: '基地多维发货指标',
    exact: true,
  });
  await delivery.locator('details > summary').click();
  await expect(delivery).toContainText('1.20%');
  await expect(delivery).toContainText('-12.50%');
  await delivery.getByLabel('发货指标维度').selectOption('业务产品值');
  await expect(delivery.locator('tbody tr')).toHaveCount(1);
  await expect(delivery).toContainText('1.50%');
  await expect(delivery).not.toContainText('1.20%');
  const checked = calls.filter(
    (c) => c.queryId === 'forecast.detail' && c.parameters.months.includes('2026-12'),
  );
  assert.equal(checked.length, 1);
  assert(checked[0].parameters.months.includes('2026/12'));
  assert(
    calls.some((c) => c.queryId === 'delivery.detail' && c.parameters.months.includes('202612')),
  );
  assert(
    !calls.some((c) => c.queryId === 'forecast.detail' && c.parameters.months.includes('2027-01')),
  );
  await page.locator('iframe').evaluate((el) => {
    el.style.width = '600px';
  });
  await expect
    .poll(() =>
      delivery.evaluate(
        (el) =>
          el.ownerDocument.documentElement.scrollWidth <=
          el.ownerDocument.defaultView.innerWidth + 1,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      delivery.locator('.dc-table-scroll').evaluate((el) => el.scrollWidth > el.clientWidth),
    )
    .toBe(true);
});
test('all group forecast pages are loaded, grouped source counts retain valid quantities, and a refresh failure invalidates the aggregate', async (t) => {
  let deny = false;
  const { frame, calls } = await mpsPage(
    t,
    config,
    fixture(
      (kind, month) =>
        kind === 'delivery'
          ? []
          : Array.from({ length: 201 }, (_, i) =>
              row(kind, {
                stat_month: month,
                belong_base: '基地甲',
                material_code: String(i).padStart(4, '0'),
                current_month_forecast_qty: 1,
                next_month_forecast_qty: 2,
                source_rows: i === 200 ? 2 : 1,
              }),
            ),
      {
        forecastProducts: Array.from({ length: 201 }, (_, index) => String(index).padStart(4, '0')),
        deny: (kind) => deny && kind === 'forecast',
      },
    ),
  );
  const forecast = frame.getByRole('region', {
    name: '模型预测',
    exact: true,
  });
  await expect(forecast.getByText('业务来源', { exact: true })).toBeVisible();
  await forecast.getByRole('button', { name: '口径说明', exact: true }).click();
  await expect(forecast).toContainText('当前期间201条，数量合计201件，缺失数量0条');
  assert(calls.some((c) => c.queryId === 'forecast.detail' && c.parameters.page_size === 5000));
  deny = true;
  await forecast.getByRole('button', { name: '同步', exact: true }).click();
  await expect(forecast.getByRole('alert')).toContainText('当前账号暂无数据权限');
  await expect(forecast).toContainText('当前读取未成功');
  await expect(forecast).toContainText('数量合计未提供');
});
test('a late delivery period cannot overwrite the newly selected month', async (t) => {
  let release;
  let blocked = false;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const execute = fixture(source);
  const { frame } = await mpsPage(t, config, async (q) => {
    if (q.queryId === 'delivery.detail' && q.parameters.months[0] === '2026-08') {
      blocked = true;
      await pending;
    }
    return execute(q);
  });
  t.after(() => release());
  const delivery = frame.getByRole('region', {
    name: '基地多维发货指标',
    exact: true,
  });
  await delivery.locator('details > summary').click();
  await expect(delivery.locator('tbody tr').first()).toBeVisible();
  await delivery.getByLabel('发货指标月份').fill('2026-08');
  await expect.poll(() => blocked).toBe(true);
  await delivery.getByLabel('发货指标月份').fill('2026-09');
  await expect(delivery.locator('tbody')).toContainText('26-9');
  release();
  await expect(delivery.getByLabel('发货指标月份')).toHaveValue('2026-09');
  await expect(delivery.locator('tbody')).toContainText('26-9');
  await expect(delivery.locator('tbody')).not.toContainText('26-8');
});

test('forecast context reports unread business data and preserves a local file without claiming a missing table', async (t) => {
  const { frame, contexts } = await mpsPage(
    t,
    config,
    fixture(source, { deny: (kind) => kind === 'forecast' }),
    { time: '2026-11-15T12:00:00+08:00' },
  );
  await december(frame);
  const forecast = frame.getByRole('region', {
    name: '模型预测',
    exact: true,
  });
  await expect(forecast.getByRole('alert')).toContainText('当前账号暂无数据权限');
  await expect
    .poll(() => contexts.at(-1)?.parts?.check?.sourceSummaries?.forecast?.businessSource)
    .toBe('not-read');
  await frame.getByLabel('选择模型预测CSV', { exact: true }).setInputFiles({
    name: '预测核对.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '月份,基地,产品编码,产品名称,大类,系列,物料组,数量\n2026-12,基地甲,001,产品甲,汤圆,系列甲,组甲,7',
    ),
  });
  await expect(forecast.getByText('本地文件', { exact: true })).toBeVisible();
  await expect
    .poll(() => contexts.at(-1)?.parts?.check?.sourceSummaries?.forecast?.localFile)
    .toBe('预测核对.csv');
  assert.equal(contexts.at(-1).parts.check.sourceSummaries.forecast.businessSource, 'not-read');
  assert(
    !contexts.some(
      (context) =>
        context.parts?.check?.sourceSummaries?.forecast?.businessSource === 'table-not-built',
    ),
  );
});

test('delivery indicators start collapsed and paginate ten rows without changing raw ratios or exports', async (t) => {
  const { page, frame } = await mpsPage(
    t,
    config,
    fixture((kind, month) =>
      kind === 'forecast'
        ? []
        : Array.from({ length: 31 }, (_, index) =>
            row(kind, {
              stat_month: month,
              dimension_type: '基地+大类',
              dimension_value: `类别${index}`,
              dimension_act_dl_qty:
                index === 0
                  ? '0'
                  : index === 2
                    ? '9007199254740992.5'
                    : index === 3
                      ? '-12.5'
                      : '12.5',
              dimension_act_dl_qty_rate: '0.012000000000',
            }),
          ),
    ),
  );
  const section = frame.getByRole('region', { name: '基地多维发货指标', exact: true });
  await expect(section.locator('details')).not.toHaveAttribute('open', '');
  await expect(section.locator('table')).toBeHidden();
  await expect(section.getByRole('button', { name: '下载当前指标' })).toBeHidden();
  await section.locator('details > summary').click();
  await expect(section.locator('tbody tr')).toHaveCount(10);
  await expect(section.locator('tbody tr').first().locator('td').nth(3)).toHaveText('-');
  await expect(section.locator('tbody tr').first().locator('td').nth(6)).toHaveText('0');
  await expect(section.locator('tbody tr').nth(1).locator('td').nth(6)).toHaveText('13');
  await expect(section.locator('tbody tr').nth(2).locator('td').nth(6)).toHaveText(
    '9007199254740993',
  );
  await expect(section.locator('tbody tr').nth(3).locator('td').nth(6)).toHaveText('-13');
  await expect(section).toContainText('1.20%');
  await section.getByLabel('每页发货指标条数').selectOption('25');
  await expect(section.locator('tbody tr')).toHaveCount(25);
  await section.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(section.locator('tbody tr')).toHaveCount(6);
  await section.getByLabel('每页发货指标条数').selectOption('50');
  await expect(section.locator('tbody tr')).toHaveCount(31);
  const download = page.waitForEvent('download');
  await section.getByRole('button', { name: '下载当前指标', exact: true }).click();
  const csv = await mpsDownloadText(await (await download).path());
  assert(csv.includes('12.5'));
  assert(csv.includes('9007199254740992.5'));
  assert(csv.includes('0.012000000000'));
});
