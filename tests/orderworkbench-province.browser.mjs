import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from './helpers/prepared-assets.mjs';
import { chromium, expect } from '@playwright/test';
import { read, CFB } from 'xlsx-republish';

async function provinceRecovery(t, reasonFailures) {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1050 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const html = await readFile('lib/business/inventory-orderworkbench/index.html', 'utf8');
  const config = JSON.parse(
    await readFile('lib/business/inventory-orderworkbench/sql.config.json', 'utf8'),
  );
  await page.addInitScript(() => {
    const NativeDate = Date;
    window.Date = class extends NativeDate {
      constructor(...args) {
        super(...(args.length ? args : ['2026-10-23T00:00:00Z']));
      }
      static now() {
        return NativeDate.parse('2026-10-23T00:00:00Z');
      }
    };
  });
  await page.route('https://province.workbench.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: html }),
  );
  await page.goto('https://province.workbench.test/');
  await page.evaluate(
    ({ config, reasonFailures }) => {
      const channel = new MessageChannel();
      window.provinceReads = 0;
      window.reasonReads = 0;
      const reasonRetry = new Promise((resolve) => {
        window.releaseReasonRetry = resolve;
      });
      window.deliveryReads = [];
      window.drillReads = [];
      window.changeDrillReads = [];
      window.failOrders = reasonFailures === 2;
      window.reasonFailuresRemaining = reasonFailures;
      window.savedWrites = 0;
      window.countFailure = true;
      window.fixtureEdits = {
        imports: [
          {
            batch: {
              batchId: 'title-regression',
              unmet: [
                {
                  key: 'base-test',
                  dimension: 'base',
                  entity: '郑州',
                  base: '郑州',
                  reason: '待核验',
                  measure: '待制定改善措施',
                },
              ],
            },
          },
        ],
      };
      window.fixtureEditVersion = 0;
      channel.port1.onmessage = async ({ data }) => {
        if (data.type !== 'request') return;
        let result = { ok: true };
        if (data.method === 'draft') window.drillDraft = data.parameters.text;
        if (data.method === 'workspace') {
          if (data.parameters.operation !== 'load') window.savedWrites++;
          if (data.parameters.operation === 'save-edits') {
            window.fixtureEdits = data.parameters.report.edits;
            result = {
              saved: true,
              requestId: data.parameters.requestId,
              version: ++window.fixtureEditVersion,
            };
          } else
            result = {
              version: 0,
              editVersion: window.fixtureEditVersion,
              report: { edits: window.fixtureEdits },
              scope: { key: 'province-fixture-scope', base: '' },
            };
        }
        if (data.method === 'sql') {
          const id = data.parameters.queryId,
            parameters = data.parameters.parameters;
          let rows = [];
          if (id === 'workbench.period-snapshots')
            rows = [
              Object.fromEntries(
                Array.from({ length: 6 }, (_, i) => [
                  ['stock_' + i, null],
                  ['age_' + i, null],
                ]).flat(),
              ),
            ];
          else if (
            id.endsWith('.dimensions.packets') ||
            /^workbench\.drill\.(customers|cancellation|amendment)(\.periods)?$/.test(id)
          ) {
            const labels = id === 'workbench.drill.customers';
            if (!labels) window.changeDrillReads.push(parameters);
            if (window.failDrill && !labels) {
              window.failDrill = false;
              channel.port1.postMessage({
                type: 'response',
                id: data.id,
                result: {
                  success: false,
                  failure: { reasonCode: 'QUERY_FAILED', message: 'fixture drill failure' },
                },
              });
              return;
            }
            const columns = labels
              ? ['base', 'region', 'province', 'customer', 'name', 'sales_group']
              : id.endsWith('.dimensions.packets')
                ? config.queries[id.slice(0, -8)].resultColumns
                : ['customer', ...config.queries['workbench.changes'].resultColumns];
            const record = {
              base: '郑州',
              region: '华中',
              province: '湖南',
              customer: 'C11',
              name: '示例客户',
              sales_group: '长沙组',
              kind: id.includes('amendment') ? '2' : '1',
              denominator: 100,
              numerator: 3,
              invalid: 0,
              records: 1,
              change_observations: 1,
              summary: 1,
            };
            const encode = (v) =>
              v == null ? 'N' : 'V' + new TextEncoder().encode(String(v)).length + ':' + v;
            const batch = id.endsWith('.periods');
            const packet_rows = (batch ? [0, 1, 2] : [0]).map((i) =>
              [i + 1, ...(batch ? [i] : []), ...columns.map((k) => record[k])].map(encode).join(''),
            );
            rows = [
              {
                packet_index: 0,
                packet_count: packet_rows.length,
                packet_scope_total: packet_rows.length,
                packet_rows,
              },
            ];
          } else if (
            id === 'workbench.drill.province' ||
            id === 'workbench.drill.province.periods'
          ) {
            window.drillReads.push(parameters);
            if (parameters.start !== '2026-10-01' && !window.comparisonsReleased) {
              await new Promise((resolve) => (window.drillWaiters ??= []).push(resolve));
            }
            const columns = [
              ...config.queries['workbench.orders'].resultColumns,
              'region',
              'province',
              'material_group',
            ];
            const records = Array.from({ length: 13 }, (_, i) => ({
              base: '郑州',
              region: '华中',
              province: i === 12 ? '湖北' : '湖南',
              item: '面点',
              category: '面点',
              material_group: i < 6 ? '包子' : '馒头',
              sku: 'SKU' + i,
              name: '产品' + i,
              demand: 100,
              shortage: i,
              records: 1,
              invalid: 0,
              sample_demand: 100,
              sample_shortage: i,
              sample_records: 1,
            }));
            const encode = (v) =>
              v == null ? 'N' : 'V' + new TextEncoder().encode(String(v)).length + ':' + v;
            const batch = id.endsWith('.periods');
            const packet_rows = (batch ? [0, 1, 2] : [0]).flatMap((p) =>
              records.map((r, i) =>
                [p * records.length + i + 1, ...(batch ? [p] : []), ...columns.map((k) => r[k])]
                  .map(encode)
                  .join(''),
              ),
            );
            rows = [
              {
                packet_index: 0,
                packet_count: packet_rows.length,
                packet_scope_total: packet_rows.length + (batch && reasonFailures === 2 ? 1 : 0),
                packet_rows,
              },
            ];
          } else if (id.endsWith('.count')) rows = [{ total: 0 }];
          else if (
            id === 'workbench.province.orders.periods' ||
            id === 'workbench.province.ontime.periods'
          ) {
            window.deliveryReads.push([id, parameters]);
            const orders = id === 'workbench.province.orders.periods';
            if (orders && window.failOrders) {
              window.failOrders = false;
              channel.port1.postMessage({
                type: 'response',
                id: data.id,
                result: {
                  success: false,
                  failure: { reasonCode: 'QUERY_FAILED', message: 'fixture orders failure' },
                },
              });
              return;
            }
            const records = [
              parameters.start,
              parameters.year_start,
              parameters.previous_start,
            ].flatMap((start, i) => {
              const current = start === '2026-10-01';
              const year = start === '2025-10-01';
              if (!orders)
                return [
                  [i, '华中', '河南', 2, current ? 4 : year ? 3 : 2, current ? 1 : 0],
                  [i, '华中', '湖南', current ? 120 : 100, current ? 120 : 100, 0],
                ];
              const demand = current ? 10000 : year ? 8000 : 9000;
              const shortage = current ? 400 : year ? 480 : 450;
              const gap = current ? 180 : year ? 200 : 150;
              return [
                [i, '华中', '湖北', demand, shortage, demand, shortage, 1, 1, 0],
                [i, '华中', '湖南', 6000, gap, 6000, gap, 1, 1, 0],
              ];
            });
            const encode = (value) =>
              'V' + new TextEncoder().encode(String(value)).length + ':' + value;
            rows = [
              {
                packet_index: 0,
                packet_count: records.length,
                packet_scope_total: records.length,
                packet_rows: records.map((row, i) => [i + 1, ...row].map(encode).join('')),
              },
            ];
          } else if (id === 'workbench.province.cancellation.reasons') {
            window.reasonReads++;
            if (reasonFailures === 2 && window.reasonReads === 2) await reasonRetry;
            if (window.reasonFailuresRemaining-- > 0) {
              channel.port1.postMessage({
                type: 'response',
                id: data.id,
                result: {
                  success: false,
                  failure: {
                    reasonCode: 'GEA_SQL_UNAVAILABLE',
                    message: 'transient reason failure',
                  },
                },
              });
              return;
            }
            rows = ['河南', '湖南', ...Array.from({ length: 18 }, (_, i) => '测试省区' + i)].map(
              (province) => ({
                province,
                region: '华中',
                reason: '系统·车型·交期',
                cancel_qty: province === '河南' ? 10 : 5,
              }),
            );
          } else if (id === 'workbench.province.amendment.orders') {
            window.provinceReads++;
            if (window.countFailure) {
              channel.port1.postMessage({
                type: 'response',
                id: data.id,
                result: {
                  success: false,
                  failure: { reasonCode: 'QUERY_FAILED', message: 'fixture count failure' },
                },
              });
              return;
            }
            rows = [
              { region: '华中', province: '河南', changed_orders: 2 },
              { region: '华中', province: '湖南', changed_orders: 1 },
            ];
          } else if (
            id.includes('changes.') &&
            id.includes('periods.summary') &&
            !id.includes('partition1')
          ) {
            const kind = id.includes('amendment') ? '2' : '1';
            const columns = ['period_index', ...config.queries['workbench.changes'].resultColumns];
            const records = [];
            for (let i = 0; i < 6; i++)
              if (parameters['period_' + i + '_enabled']) {
                for (const province of [
                  '河南',
                  '湖南',
                  ...Array.from({ length: 18 }, (_, i) => '测试省区' + i),
                ]) {
                  const numerator = kind === '1' ? (province === '河南' ? 10 : 5) : 3;
                  records.push({
                    ...Object.fromEntries(columns.map((key) => [key, null])),
                    period_index: i,
                    base: '郑州',
                    kind,
                    region: '华中',
                    province,
                    numerator,
                    denominator: 100,
                    sample_numerator: numerator,
                    sample_denominator: 100,
                    sample_records: 1,
                    records: 1,
                    invalid: 0,
                    unknown_quantity: 0,
                  });
                }
              }
            const encode = (value) =>
              value === null
                ? 'N'
                : 'V' + new TextEncoder().encode(String(value)).length + ':' + value;
            if (records.length)
              rows = [
                {
                  packet_index: 0,
                  packet_count: records.length,
                  packet_scope_total: records.length,
                  packet_rows: records.map((row, i) =>
                    [i + 1, ...columns.map((key) => row[key])].map(encode).join(''),
                  ),
                },
              ];
          }
          result = { rows, configVersion: 'province-fixture-v1' };
        }
        channel.port1.postMessage({ type: 'response', id: data.id, result });
      };
      window.fixturePort = channel.port1;
      window.postMessage(
        {
          protocol: 'gea-html-v2',
          type: 'connect',
          context: { session: 'province-fixture', plugin: 'inventory-orderworkbench' },
        },
        location.origin,
        [channel.port2],
      );
    },
    { config, reasonFailures },
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => performance.getEntriesByName('dashboard:order-workbench:complete').length,
      ),
    )
    .toBe(1);
  assert.equal(await page.evaluate(() => window.provinceReads), 0);
  assert.equal(await page.evaluate(() => window.reasonReads), 0);
  assert.equal(await page.evaluate(() => window.deliveryReads.length), 0);
  const tab = page.getByRole('tab', { name: '省区维度达成分析', exact: true });
  await tab.click();
  const panel = page.locator('#wbDimensionPanel');
  await expect(panel.locator('table')).toHaveCount(6);
  const summary = panel.locator('table').first();
  await expect(panel.locator('.wb-performance-period h3').first()).toHaveText('省区达成汇总');
  await expect(summary.locator('thead th')).toHaveText([
    '省区',
    '订单满足率',
    '同比',
    '环比',
    '准交率',
    '环比',
    '改单率',
    '同比',
    '环比',
    '作废率',
    '同比',
    '环比',
  ]);
  await expect(summary.locator('thead [data-frozen-column]')).toHaveCount(1);
  await expect(panel.locator('table').nth(1).locator('thead [data-frozen-column]')).toHaveCount(2);
  const orders = panel.locator('table').nth(3);
  const ontime = panel.locator('table').nth(4);
  await expect(orders.locator('thead th')).toHaveText([
    '省区',
    '所属大区',
    '订单满足率',
    '同比',
    '环比',
    '下单量（件）',
    '同比',
    '环比',
    '缺货量（件）',
    '同比',
    '环比',
  ]);
  await expect(ontime.locator('thead th')).toHaveText([
    '省区',
    '所属大区',
    '准交率',
    '同比',
    '环比',
    '订单张数',
    '环比',
  ]);
  await expect(ontime.locator('tbody tr').first().locator('td')).toHaveText([
    '河南',
    '华中',
    '●50.00%',
    '-16.67%',
    '-50.00%',
    '4',
    '+100.00%',
  ]);
  await expect(ontime.locator('tbody tr').last().locator('td').nth(4)).toHaveText('+0.00%');
  if (reasonFailures === 2) {
    await expect(orders.locator('tbody td')).toHaveText('本期数据读取失败。');
    await panel.locator('#wd-province').fill('湖南');
    await expect(
      summary.locator('tbody tr').filter({ hasText: '湖南' }).locator('td').nth(1),
    ).toHaveText('—');
    await panel.locator('#wd-province').fill('');
    await panel.getByRole('button', { name: '重新读取失败数据' }).click();
  }
  await expect(orders.locator('tbody tr').first().locator('td')).toHaveText([
    '湖北',
    '华中',
    '96.00%',
    '+2.00%',
    '+1.00%',
    '10,000',
    '+25.00%',
    '+11.11%',
    '400',
    '-16.67%',
    '-11.11%',
  ]);
  await expect(summary.locator('tbody tr')).toHaveCount(10);
  const pager = panel.locator('.wd-page').first();
  await expect(pager).toContainText('共 21 条');
  await expect(pager).toContainText('共 3 页');
  const sizes = pager.getByRole('button', { name: '每页条数' });
  const dimensions = (locator) =>
    locator.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return [b.width, b.height, getComputedStyle(el).borderRadius];
    });
  assert.deepEqual(await dimensions(sizes), [120, 32, '8px']);
  await sizes.click();
  const sizeMenu = page.getByRole('listbox', { name: '每页条数' });
  assert.deepEqual(await dimensions(sizeMenu), [120, 148, '12px']);
  await expect(sizeMenu.getByRole('option')).toHaveText([
    '10 条/页',
    '20 条/页',
    '50 条/页',
    '100 条/页',
  ]);
  await expect(sizeMenu.locator('[aria-selected=true]')).toHaveText('10 条/页');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(summary.locator('tbody tr')).toHaveCount(20);
  await expect(pager).toContainText('共 2 页');
  await expect(panel.locator('.wd-page').nth(1).locator('.wd-size')).toHaveText('10 条/页');
  await sizes.click();
  await sizeMenu.getByRole('option', { name: '10 条/页', exact: true }).click();
  await pager.locator('[aria-current]').click();
  const entry = pager.getByLabel('输入页码');
  await entry.fill('4');
  await entry.press('Enter');
  await expect(pager.getByRole('alert')).toHaveText('请输入 1–3 页');
  await entry.fill('2');
  await entry.press('Enter');
  await expect(pager.locator('[aria-current]')).toHaveText('2');
  await expect(pager.locator('[aria-current]')).not.toBeFocused();
  await pager.getByLabel('上一页').click();
  await pager.getByLabel('第 3 页').click();
  await expect(summary.locator('tbody tr')).toHaveCount(1);
  await expect(panel.locator('.wd-page').nth(1).locator('[aria-current]')).toHaveText('1');
  const province = panel.getByRole('combobox', { name: '省区', exact: true });
  await expect(page.locator('.wb-dimension-toolbar')).toHaveCSS('height', '58px');
  await expect(summary.locator('thead tr').first()).toHaveCSS('height', '40px');
  await expect(summary.locator('tbody tr').first()).toHaveCSS('height', '39px');
  assert.deepEqual(await dimensions(panel.locator('.wd-combo').first()), [189, 36, '8px']);
  assert.deepEqual(await dimensions(panel.getByLabel('定位表格')), [191, 34, '7px']);
  await province.click();
  await expect(province).toHaveAttribute('aria-expanded', 'true');
  const choices = page.getByRole('listbox', { name: '省区', exact: true });
  await expect(choices.locator('[aria-selected=true]')).toHaveText('全部省区');
  await province.fill('测试省区1');
  await expect(choices.getByRole('option', { name: '测试省区10', exact: true })).toHaveCount(1);
  if (reasonFailures === 2) {
    await page.evaluate(() => window.releaseReasonRetry());
    await expect(panel.getByRole('button', { name: '重新读取作废原因' })).toBeVisible();
    await expect(province).toBeFocused();
    await expect(province).toHaveValue('测试省区1');
    await expect(province).toHaveAttribute('aria-expanded', 'true');
  }
  await choices.getByRole('option', { name: '测试省区1', exact: true }).click();
  await expect(summary.locator('tbody tr')).toHaveCount(1);
  await expect(summary.locator('tbody tr td').first()).toHaveText('测试省区1');
  await province.click();
  await expect(choices.locator('[aria-selected=true]')).toHaveText('测试省区1');
  await province.press('Escape');
  await expect(choices).toHaveCount(0);
  await panel.getByRole('button', { name: '重置', exact: true }).click();
  await panel.getByLabel('定位表格').click();
  await expect(page.getByRole('listbox', { name: '定位表格' }).getByRole('option')).toHaveCount(6);
  await page.keyboard.press('Escape');
  await panel.locator('#wd-region').fill('华中');
  await panel.locator('#wd-province').fill('湖南');
  await expect(panel.locator('tbody tr')).toHaveCount(6);
  await expect(pager.locator('[aria-current]')).toHaveText('1');
  await expect(summary.locator('tbody tr').filter({ hasText: '湖南' }).locator('td')).toHaveText([
    '湖南',
    '97.00%',
    '+0.33%',
    '-0.50%',
    '100.00%',
    '+0.00%',
    '●3.00%',
    '+0.00%',
    '+0.00%',
    '5.00%',
    '+0.00%',
    '+0.00%',
  ]);
  assert.deepEqual(await page.evaluate(() => window.drillReads), []);
  await summary.getByRole('button', { name: /本期订单满足率/ }).click();
  const dialog = page.locator('.wd-dialog');
  await expect(dialog.locator('tbody tr')).toHaveCount(10);
  assert.equal((await dialog.boundingBox()).width, 1060);
  assert.deepEqual(await dimensions(dialog.locator('.wd-search')), [232, 36, '10px']);
  await expect(dialog.locator('select,datalist')).toHaveCount(0);
  await expect(dialog.locator('.wd-page')).toContainText('共 12 条');
  if (reasonFailures === 2) {
    await page.waitForFunction(() => window.drillWaiters?.length === 2);
    await expect(dialog.locator('tbody tr').first().locator('td').last()).toHaveText('加载中');
    await expect(dialog.locator('.wd-export')).toBeDisabled();
  }
  const params = await page.evaluate(() => window.drillReads);
  assert.ok(
    params.every((p) => p.drill_area && p.drill_region === '华中' && p.drill_province === '湖南'),
  );
  await dialog.getByLabel('下一页').click();
  await expect(dialog.locator('tbody tr')).toHaveCount(2);
  await page.evaluate(() => {
    window.comparisonsReleased = true;
    window.drillWaiters?.forEach((done) => done());
  });
  await expect(dialog.locator('.wd-export')).toBeEnabled();
  await expect(dialog.locator('tbody tr')).toHaveCount(2);
  await expect(dialog.locator('tbody tr').first().locator('td').last()).toHaveText('↓ 0.00');
  await dialog.getByRole('button', { name: '每页条数' }).click();
  await expect(dialog.getByRole('listbox', { name: '每页条数' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  const category = dialog.getByRole('combobox', { name: '品类' });
  await category.click();
  await category.press('ArrowDown');
  await category.press('Enter');
  await expect(category).toHaveValue('面点');
  const material = dialog.getByRole('combobox', { name: '物料组' });
  await material.fill('不存在的组');
  await expect(dialog.getByText('暂无匹配选项')).toBeVisible();
  await expect(dialog.locator('.wd-export')).toBeDisabled();
  await material.press('Escape');
  await expect(dialog).toBeVisible();
  await category.fill('面');
  await expect(material).toHaveValue('');
  await dialog.locator('.wd-search input').fill('产品0');
  await expect(dialog.locator('tbody tr')).toHaveCount(1);
  await dialog.getByLabel('清空搜索').click();
  await expect(dialog.locator('tbody tr')).toHaveCount(10);
  await dialog.getByRole('button', { name: '重置' }).click();
  await dialog.locator('#wd-filter-1').fill('包子');
  await expect(dialog.locator('tbody tr')).toHaveCount(6);
  await dialog.locator('[data-sort]').first().click();
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (blob) => {
          window.detailWorkbook = [...new Uint8Array(await blob.arrayBuffer())];
        },
        close: async () => {},
      }),
    });
  });
  await dialog.getByRole('button', { name: '导出明细' }).click();
  await page.waitForFunction(() => window.detailWorkbook);
  const detailFile = read(await page.evaluate(() => window.detailWorkbook), { type: 'array' });
  const sheet = detailFile.Sheets[detailFile.SheetNames[0]];
  assert.equal(sheet.C4.v, '包子');
  assert.ok(sheet.A9 && !sheet.A10);
  await dialog.getByLabel('关闭').click();
  await summary.getByRole('button', { name: /本期改单率/ }).click();
  await expect(dialog.locator('tbody tr')).toContainText('长沙组');
  await expect(dialog.locator('tbody tr')).toContainText('示例客户');
  assert.equal((await dialog.boundingBox()).width, 1136);
  assert.deepEqual(await dimensions(dialog.locator('.wd-search')), [176, 36, '10px']);
  assert.deepEqual(await dimensions(dialog.locator('.wd-combo').first()), [155, 36, '10px']);
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 720, height: 720 });
  const reset = await panel.locator('.wd-reset').boundingBox();
  const locate = await panel.locator('.wd-jump').boundingBox();
  assert.ok(locate.y >= reset.y + reset.height);
  await expect(dialog).toHaveCSS('padding-left', '24px');
  await expect(dialog.locator('h2')).toHaveCSS('font-size', '18px');
  await expect(dialog.locator('.wd-filters')).toHaveCSS('height', '80px');
  assert.deepEqual(await dimensions(dialog.locator('.wd-search')), [160, 36, '10px']);
  await page.setViewportSize(desktop);
  await dialog.getByLabel('搜索客户名称或编码').fill('C11');
  await expect(dialog.getByLabel('清空搜索')).toBeVisible();
  await dialog.getByLabel('清空搜索').click();
  await expect(dialog.getByRole('combobox')).toHaveCount(3);
  await dialog.getByRole('combobox', { name: '销售组' }).click();
  await expect(dialog.getByRole('option', { name: '长沙组' })).toBeVisible();
  await dialog.getByRole('option', { name: '长沙组' }).click();
  await expect(dialog.locator('tbody tr')).toHaveClass('wd-match');
  await dialog.getByRole('combobox', { name: '销售组' }).click();
  await expect(dialog.getByRole('option', { selected: true })).toHaveText('长沙组');
  await dialog.getByRole('option', { name: '全部销售组' }).click();
  await expect(dialog.getByRole('combobox', { name: '销售组' })).toHaveValue('');
  await dialog.getByLabel('关闭').click();
  await page.locator('#wbDimensionAnalysis').click();
  await expect(dialog.locator('[data-rank]')).toHaveCount(5);
  await expect(dialog).toHaveCSS('width', '1110px');
  await expect(dialog.locator('.wd-summary b')).toHaveText(['达成概览', '下钻发现']);
  await expect(dialog.locator('.wd-action b')).toHaveText(['优先关注', '原因待核实', '改善建议']);
  await expect(dialog.locator('.wd-period')).toContainText('至');
  await expect(dialog.locator('tbody tr').first()).toHaveCSS('height', '44px');
  await expect(dialog.locator('.wd-tabs [aria-pressed=true]')).toHaveCSS('height', '50px');
  await dialog.getByLabel('分析周期').click();
  await expect(dialog.getByRole('listbox', { name: '分析周期' }).getByRole('option')).toHaveText([
    '本期月累计',
    '本周',
  ]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-rank]').first()).toContainText('SKU11');
  await dialog.locator('[data-rank]').first().click();
  await expect(dialog.locator('tbody tr')).toHaveCount(1);
  await dialog.getByRole('button', { name: '返回分析' }).click();
  await dialog.getByRole('button', { name: /AI 分析当前指标/ }).click();
  await page.waitForFunction(() => window.drillDraft);
  const prompt = await page.evaluate(() => window.drillDraft);
  assert.match(prompt, /"周期":"\d{4}-\d{2}-\d{2} 至 \d{4}-\d{2}-\d{2}"/);
  assert.match(prompt, /TOP5/);
  assert.match(prompt, /SKU11/);
  assert.doesNotMatch(prompt, /SKU12/);
  assert.equal(await page.evaluate(() => window.drillReads.length), reasonFailures === 2 ? 4 : 1);
  await page.evaluate(() => (window.drillDraft = ''));
  await panel.locator('[data-wb-unmet-ai="province"]').click();
  await page.waitForFunction(() => window.drillDraft);
  const combined = await page.evaluate(() => window.drillDraft);
  assert.match(combined, /示例客户/);
  assert.match(combined, /SKU11/);
  assert.doesNotMatch(combined, /SKU12/);
  await page.evaluate(() => {
    window.failDrill = true;
    window.changeDrillReads = [];
  });
  const weekly = panel
    .locator('table')
    .nth(1)
    .getByRole('button', { name: /本周作废率/ });
  await weekly.click();
  await dialog.getByRole('button', { name: '重新读取' }).click();
  await expect(dialog.locator('tbody tr')).toContainText('长沙组');
  await expect(dialog.locator('thead')).toContainText('周同比');
  await expect(dialog.locator('.wd-export')).toBeEnabled();
  const changes = await page.evaluate(() => window.changeDrillReads);
  assert.equal(changes.length, 2);
  assert.equal(changes[1].start, '2026-10-19');
  assert.equal(changes[1].previous_start, '2026-10-12');
  assert.equal(changes[1].year_start, '2025-10-20');
  await dialog.getByLabel('关闭').click();
  await panel.locator('.wd-filters .wd-reset').click();
  const deliveryReads = await page.evaluate(() => window.deliveryReads);
  assert.equal(deliveryReads.length, reasonFailures === 2 ? 3 : 2);
  assert.equal(
    deliveryReads.filter(([id]) => id === 'workbench.province.ontime.periods').length,
    1,
  );
  for (const [id, parameters] of deliveryReads) {
    assert.match(id, /^workbench\.province\.(orders|ontime)\.periods$/);
    assert.deepEqual(parameters, {
      start: '2026-10-01',
      end_exclusive: '2026-10-23',
      report_base: '',
      year_start: '2025-10-01',
      year_end: '2025-10-23',
      previous_start: '2026-09-01',
      previous_end: '2026-09-23',
    });
  }
  await expect(panel.getByRole('heading', { name: '省区作废率' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '省区改单率' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '省区改单和作废综合排名' })).toBeVisible();
  await expect(panel.locator('table').nth(1).locator('tbody tr')).toHaveCount(10);
  await expect(panel.locator('.wd-page').nth(1)).toContainText('共 20 条');
  if (reasonFailures === 2) {
    await expect(panel.getByRole('button', { name: '重新读取作废原因' })).toBeVisible();
    const region = panel.getByRole('combobox', { name: '所属大区' });
    await region.click();
    await expect(region).toHaveAttribute('aria-expanded', 'true');
    await region.press('Escape');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(panel.getByRole('button', { name: '重新读取作废原因' })).toHaveCount(0);
    await expect(region).toBeFocused();
    await expect(region).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(
    panel.locator('table').nth(1).locator('tbody tr').filter({ hasText: '河南' }).first(),
  ).toContainText('10.00%');
  await expect(
    panel.locator('table').nth(5).locator('tbody tr').filter({ hasText: '河南' }).first(),
  ).toContainText('13.00%');
  await expect(panel.locator('table').nth(5).locator('tbody tr')).toHaveCount(10);
  await expect(panel.locator('.wd-page').nth(5)).toContainText('共 20 条');
  await expect(
    panel
      .locator('table')
      .nth(1)
      .locator('tbody tr')
      .filter({ hasText: '河南' })
      .locator('td')
      .nth(7),
  ).toHaveText('100.00%');
  assert.equal(await page.evaluate(() => window.reasonReads), reasonFailures + 1);
  await expect(panel.getByRole('button', { name: '重新读取作废原因' })).toHaveCount(0);
  await expect(panel.locator('.wb-province-scroll')).toHaveCount(0);
  for (const wrap of await panel.locator('.wb-performance-table-wrap').all()) {
    assert.ok(await wrap.evaluate((element) => element.scrollHeight <= element.clientHeight + 1));
  }
  const retry = panel.getByRole('button', { name: '重新读取改单笔数' });
  await expect(retry).toBeVisible();
  await page.evaluate(() => {
    window.countFailure = false;
  });
  await retry.click();
  await panel.locator('#wd-province').fill('河南');
  await expect(
    panel
      .locator('table')
      .nth(2)
      .locator('tbody tr')
      .filter({ hasText: '河南' })
      .first()
      .locator('td')
      .nth(6),
  ).toHaveText('2');
  const reads = await page.evaluate(() => window.provinceReads);
  await page.getByRole('tab', { name: '基地维度达成分析', exact: true }).click();
  await tab.click();
  assert.equal(await page.evaluate(() => window.provinceReads), reads);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gea-session-changing'));
    window.dispatchEvent(new Event('gea-session-changed'));
  });
  await panel.locator('#wd-province').fill('河南');
  await expect(
    panel
      .locator('table')
      .nth(2)
      .locator('tbody tr')
      .filter({ hasText: '河南' })
      .first()
      .locator('td')
      .nth(6),
  ).toHaveText('2');
  assert.equal(await page.evaluate(() => window.provinceReads), reads);
  await panel.locator('.wd-filters .wd-reset').click();
  await expect(panel.locator('table').nth(1).locator('thead tr')).toHaveCount(1);
  await expect(panel.locator('table').nth(5).locator('thead tr')).toHaveCount(2);
  assert.deepEqual(await page.evaluate(() => window.deliveryReads), deliveryReads);
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (blob) => {
          window.exported = [...new Uint8Array(await blob.arrayBuffer())];
        },
        close: async () => {},
      }),
    });
  });
  await page.locator('#wbDimensionDownload').click();
  await page.waitForFunction(() => window.exported);
  const bytes = await page.evaluate(() => window.exported);
  const book = read(bytes, { type: 'array' });
  assert.deepEqual(book.SheetNames, [
    '省区达成汇总',
    '省区作废率',
    '省区改单率',
    '省区订单满足率',
    '省区准交率',
    '省区改单和作废综合排名',
  ]);
  const overview = book.Sheets['省区达成汇总'];
  assert.equal(overview.A3.v, '省区');
  assert.equal(overview.L3.v, '环比');
  assert.equal(overview.M3, undefined);
  const zip = CFB.read(bytes, { type: 'array' });
  const sheetXML = (i) =>
    new TextDecoder().decode(
      zip.FileIndex[zip.FullPaths.findIndex((path) => path.endsWith('/sheet' + i + '.xml'))]
        .content,
    );
  assert.match(sheetXML(1), /xSplit="1" ySplit="3" topLeftCell="B4"/);
  assert.match(sheetXML(2), /xSplit="2" ySplit="3" topLeftCell="C4"/);
  assert.equal(book.Sheets['省区订单满足率'].D4.v, '+2.00%');
  assert.equal(book.Sheets['省区订单满足率'].E4.v, '+1.00%');
  assert.equal(book.Sheets['省区订单满足率'].K4.v, '-11.11%');
  assert.equal(book.Sheets['省区准交率'].D4.v, '-16.67%');
  assert.equal(book.Sheets['省区准交率'].E4.v, '-50.00%');
  assert.equal(book.Sheets['省区准交率'].F4.v, '4');
  await tab.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: '品项维度达成分析', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(tab).toBeFocused();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 1000, height: 1000 });
  const frozen = await panel
    .locator('.wb-performance-table-wrap')
    .nth(3)
    .evaluate((wrap) => {
      const columns = [...wrap.querySelectorAll('thead [data-frozen-column]')];
      const left = () => columns.map((cell) => cell.getBoundingClientRect().left);
      const before = left();
      wrap.scrollLeft = 100;
      const result = { before, after: left(), scroll: wrap.scrollLeft };
      wrap.scrollLeft = 0;
      return result;
    });
  assert.ok(frozen.scroll > 0);
  assert.equal(frozen.before.length, 2);
  assert.deepEqual(frozen.after, frozen.before);
  assert.equal(frozen.after[1] - frozen.after[0], 160);
  assert.equal(await page.evaluate(() => window.savedWrites), 0);
  await expect(
    panel.getByRole('heading', { name: '省区未达成项：原因分析与改善措施' }),
  ).toBeVisible();
  await panel.locator('[data-wb-add-unmet="province"]').click();
  await expect(page.locator('#wbUnmetEntity option').filter({ hasText: '湖北' })).toHaveCount(1);
  const option = await page.locator('#wbUnmetEntity option').nth(1).getAttribute('value');
  await page.locator('#wbUnmetEntity').selectOption(option);
  await page.locator('#wbUnmetTitleInput').fill('省区联调');
  await page.locator('#wbUnmetReasonInput').fill('待核验');
  await page.locator('#wbUnmetMeasureInput').fill('待制定改善措施');
  await page.locator('#wbUnmetAddSubmit').click();
  await expect(panel.locator('[data-wb-unmet-card]')).toContainText('省区联调');
  await panel.locator('[data-wb-edit-unmet]').click();
  await expect(page.locator('#wbUnmetAddTitle')).toHaveText('编辑省区未达成项');
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: '基地维度达成分析', exact: true }).click();
  await tab.click();
  await expect(panel.locator('[data-wb-unmet-card]')).toContainText('省区联调');
  await page.getByRole('tab', { name: '基地维度达成分析', exact: true }).click();
  const importedCard = panel.locator('[data-wb-unmet-card]').filter({ hasText: '郑州' });
  await importedCard.locator('[data-wb-edit-unmet]').click();
  await page.locator('#wbUnmetTitleInput').fill('货龄改善跟进');
  await page.locator('#wbUnmetAddSubmit').click();
  await expect(importedCard).toContainText('郑州基地｜货龄改善跟进');
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixtureEdits.overrides?.some(
          ([key, value]) => key.includes(':import:') && value.title === '货龄改善跟进',
        ),
      ),
    )
    .toBe(true);
  await importedCard.locator('[data-wb-edit-unmet]').click();
  await expect(page.locator('#wbUnmetTitleInput')).toHaveValue('货龄改善跟进');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('gea-session-changing'));
    window.dispatchEvent(new Event('gea-session-changed'));
  });
  await expect(panel.locator('[data-wb-unmet-card]').filter({ hasText: '郑州' })).toContainText(
    '郑州基地｜货龄改善跟进',
  );
  await tab.click();
  await page.locator('#periodPickerTrigger').click();
  await page.locator('[data-period-month="2026-09"]').click();
  await expect(orders.locator('tbody td').nth(5)).toHaveText('9,000');
  await expect(ontime.locator('tbody td').nth(5)).toHaveText('2');
  await page.locator('#periodPickerTrigger').click();
  await page.locator('[data-period-month="2026-10"]').click();
  await page.locator('#periodPickerTrigger').click();
  await page.locator('[data-period-week="2026-10-19"]').click();
  await expect(orders.locator('tbody td').nth(5)).toHaveText('10,000');
  await expect(ontime.locator('tbody td').nth(5)).toHaveText('4');
  assert.deepEqual(errors, []);
  if (process.env.PROVINCE_PREVIEW_SCREENSHOT) {
    await page.setViewportSize({ width: 1680, height: 1150 });
    const sections = panel.locator('.wb-performance-period');
    await sections
      .nth(3)
      .evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const first = await sections.nth(3).boundingBox();
    const last = await sections.nth(4).boundingBox();
    await page.screenshot({
      path: process.env.PROVINCE_PREVIEW_SCREENSHOT,
      clip: {
        x: first.x - 12,
        y: first.y - 2,
        width: first.width + 24,
        height: last.y + last.height - first.y + 14,
      },
    });
  }
}

for (const failures of [1, 2])
  test(`province tab recovers ${failures} transient failures and retains table behavior`, (t) =>
    provinceRecovery(t, failures));
