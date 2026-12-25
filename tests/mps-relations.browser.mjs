import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { expect } from '@playwright/test';
import * as XLSX from 'xlsx-republish';
import { authorPage } from './helpers/author-page.mjs';
import { openMpsCategoryFilter } from './helpers/mps-page.mjs';
const config = JSON.parse(await readFile('static/mps/sql.config.json', 'utf8'));
const rows = {
  products: [
    ...Array.from({ length: 26 }, (_, index) => ({
      material_code: `P${String(index).padStart(3, '0')}`,
      target_base: '四川',
      material_name: `源产品${index}`,
      series: '产品系列',
      responsible_item: '汤圆',
    })),
    { material_code: '', material_name: '同名空码', series: null, responsible_item: null },
  ],
  sku_capacity: [
    {
      material_code: 'P000',
      material_name: '产线候选甲',
      belong_base: '四川',
      workshop: '生产单位甲',
      tunnel_no: '1#',
      tunnel_tonnage: 12.5,
      tunnel_type: '双螺旋',
      series: '源系列甲',
      combined_series: '组合甲乙',
      production_category: '产线生产品类',
      standard_daily_output_pc: 50,
      standard_daily_output_ton: 0,
      source_rows: 2,
    },
    {
      material_code: 'P000',
      material_name: '产线候选乙',
      belong_base: '四川',
      workshop: '车间乙',
      tunnel_no: '1#',
      series: '源系列乙',
      combined_series: '组合甲乙',
      production_category: '产线生产品类',
      standard_daily_output_pc: 50,
    },
    {
      material_code: 'P001',
      material_name: '已匹配候选隧道',
      belong_base: '四川',
      workshop: '生产单位甲',
      tunnel_no: '1#',
      series: '源系列甲',
      combined_series: '组合甲乙',
      production_category: '源品类',
      standard_daily_output_pc: 80,
      source_rows: 1,
    },
    { material_code: null, material_name: '同名空码' },
  ],
  tunnels: [
    {
      belong_base: '四川',
      production_unit: '生产单位甲',
      source_rows: 39,
      tunnel_no: '1#',
      series: '隧道源系列',
      production_category: '源品类',
      standard_daily_output_pc: 80,
    },
  ],
};
function fixture({ queryId, parameters, sourcePeriod = '2026-10' }) {
  const kind = queryId.split('.')[0];
  const records =
    kind === 'transfers'
      ? [
          {
            stat_period: sourcePeriod,
            material_code: 'P000',
            material_name: '源产品0',
            series: '调拨源系列',
            target_base: '四川',
            transfer_tag: '自产',
            transfer_direction: null,
            sap_category: 'SAP品类',
            old_category: '老大类',
            production_category: '调拨生产品类',
          },
        ]
      : (rows[kind] ?? []);
  const result =
    queryId === 'products.period'
      ? [{ month: parameters.month }]
      : queryId.endsWith('.count')
        ? [{ total: records.length }]
        : records.slice(parameters.offset, parameters.offset + parameters.page_size).map((row) => ({
            ...Object.fromEntries(config.queries[queryId].columns.map((column) => [column, null])),
            ...row,
            ...(queryId.endsWith('.calculation.atomic')
              ? { page_scope_total: records.length, page_row_present: 1 }
              : {}),
            ...(kind === 'products' ? { stat_period: parameters.month } : {}),
          }));
  return {
    rows: result,
    returnedColumns: queryId.endsWith('.count') ? ['total'] : config.queries[queryId].columns,
    rejectedColumns: [],
    configVersion: 'fixture-v1',
  };
}
async function relations(t, execute = fixture) {
  const page = await authorPage(t, { mpsConfig: config });
  const calls = [],
    contexts = [];
  await page.exposeFunction('mpsRelationQuery', async (message) => {
    if (message.method === 'context') contexts.push(message.parameters);
    if (message.method !== 'sql') return {};
    calls.push(message.parameters);
    return execute(message.parameters);
  });
  await page.evaluate(() => {
    window.addEventListener('message', (event) => {
      if (event.data?.protocol !== 'gea-html-v2' || event.data.type !== 'ready') return;
      const pair = new MessageChannel();
      pair.port1.onmessage = async ({ data }) => {
        if (data.type !== 'request') return;
        try {
          pair.port1.postMessage({
            type: 'response',
            id: data.id,
            result: await window.mpsRelationQuery(data),
          });
        } catch (error) {
          pair.port1.postMessage({ type: 'response', id: data.id, error: error.message });
        }
      };
      event.source.postMessage(
        {
          protocol: 'gea-html-v2',
          type: 'connect',
          context: { session: 'fixture-mps-session', plugin: 'inventory-mps' },
        },
        '*',
        [pair.port2],
      );
    });
  });
  await page.evaluate(() => window.openAuthor('mps', 1200));
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: '需求确认', exact: true })).toBeVisible();
  await version(frame, '2026-10');
  await frame.locator('.ap-page-tab').filter({ hasText: '主数据对应关系' }).click();
  return {
    page,
    frame,
    calls,
    contexts,
    view: frame.getByRole('region', { name: '主数据关系核对', exact: true }),
  };
}
async function version(frame, month) {
  await frame
    .locator('body')
    .page()
    .clock.setFixedTime(new Date(`${month}-15T12:00:00+08:00`));
  await frame.getByRole('button', { name: '新建评估版本', exact: true }).click();
  const dialog = frame.getByRole('dialog', { name: '新建评估版本', exact: true });
  await dialog.getByLabel('评估月份', { exact: true }).fill(month);
  await dialog.getByRole('button', { name: '创建本地版本', exact: true }).click();
}
test('fourth MPS step uses exact-code source relations, paginates the full set and keeps unconfirmed source labels', async (t) => {
  const { page, frame, view, contexts } = await relations(t);
  await expect(view).toContainText('共27条');
  const firstTab = view.getByRole('tab', { name: /单品与候选隧道/ });
  await firstTab.focus();
  await firstTab.press('ArrowRight');
  await expect(view.getByRole('tab', { name: /隧道与源系列/ })).toBeFocused();
  await expect(view.getByRole('tab', { name: /隧道与源系列/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await view.getByRole('tab', { name: /隧道与源系列/ }).press('End');
  await expect(view.getByRole('tab', { name: /基地与调拨/ })).toBeFocused();
  await view.getByRole('tab', { name: /基地与调拨/ }).press('Home');
  await expect(firstTab).toBeFocused();
  if (process.env.MPS_RELATIONS_EVIDENCE) {
    await mkdir(process.env.MPS_RELATIONS_EVIDENCE, { recursive: true });
    for (const width of [1280, 680, 520]) {
      await page.locator('#root').evaluate((root, width) => {
        root.style.width = `${width + 300}px`;
      }, width);
      await expect
        .poll(() => frame.locator('html').evaluate((element) => element.clientWidth))
        .toBe(width);
      await frame.locator('.ap-board-body').evaluate((element) => element.scrollTo(0, 0));
      await page.screenshot({
        path: `${process.env.MPS_RELATIONS_EVIDENCE}/relations-${width}.png`,
      });
      await frame.getByRole('button', { name: '页面说明', exact: true }).click();
      await page.screenshot({
        path: `${process.env.MPS_RELATIONS_EVIDENCE}/relations-help-${width}.png`,
      });
      await frame.getByRole('button', { name: '页面说明', exact: true }).click();
    }
    await page.locator('#root').evaluate((root) => {
      root.style.width = '1500px';
    });
  }
  await expect(view.locator('tbody tr')).toHaveCount(25);
  await expect(view.locator('tbody tr').nth(0)).toContainText('产线候选甲');
  await expect(view.locator('tbody tr').nth(1)).toContainText('产线候选乙');
  await expect(view.locator('tbody tr').nth(0)).toContainText('产品系列');
  await expect(view.locator('tbody tr').nth(0)).toContainText('源系列甲');
  await expect(view.getByRole('columnheader', { name: '隧道吨位/吨', exact: true })).toBeVisible();
  await expect(view.getByRole('columnheader', { name: '隧道类型', exact: true })).toBeVisible();
  await expect(view.locator('tbody tr').nth(0)).toContainText('12.5');
  await expect(view.locator('tbody tr').nth(0)).toContainText('双螺旋');
  await expect(view.locator('tbody tr').nth(0).locator('td').nth(14)).toHaveText('0');
  await expect(view.getByRole('tab', { name: /单品与候选隧道/ })).toContainText(
    '缺项或待确认 26条',
  );
  const matched = view.locator('tbody tr').filter({ hasText: '已匹配候选隧道' });
  await expect(matched).toContainText('无缺项');
  const onlyMissing = view.getByRole('checkbox', { name: '仅缺项或待确认' });
  await onlyMissing.check();
  await expect(matched).toHaveCount(0);
  await onlyMissing.uncheck();
  const waiting = page.waitForEvent('download', { timeout: 10000 });
  await view.getByRole('button', { name: '下载完整关系明细', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await waiting).createReadStream()) chunks.push(chunk);
  const book = XLSX.read(Buffer.concat(chunks), { type: 'buffer', raw: true });
  const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(exported.length, 27);
  const candidate = exported.find((row) => row['源物料名称'] === '产线候选甲');
  assert.equal(candidate['隧道吨位/吨'], 12.5);
  assert.equal(candidate['隧道类型'], '双螺旋');
  assert.equal(candidate['组合标准日产/件'], 50);
  assert.equal(candidate['组合标准日产/吨'], 0);
  assert.match(candidate['核对状态'], /来源业务字段重复/);
  assert.doesNotMatch(candidate['核对状态'], /标准日产件数冲突/);
  assert.doesNotMatch(candidate['核对状态'], /独立产线|产线归属/);
  assert.equal(exported.find((row) => row['产品编码'] === 'P001')['核对状态'], '无缺项');
  await view.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(view.locator('tbody tr')).toHaveCount(2);
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('同名空码');
  await expect(view.getByText('同名空码', { exact: true })).toHaveCount(0);
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('');
  await view.getByRole('tab', { name: /隧道与源系列/ }).click();
  await expect(view.locator('tbody tr')).toContainText('生产单位甲');
  await expect(view.getByRole('columnheader', { name: '源记录数', exact: true })).toBeVisible();
  await expect(view.locator('tbody tr').locator('td').nth(9)).toHaveText('39');
  await expect(view.locator('tbody tr')).toContainText('四川');
  await expect(view.locator('tbody tr')).toContainText('来源业务字段重复');
  await expect(view.locator('tbody tr')).not.toContainText('产线归属待补');
  await expect(view.locator('tbody tr')).not.toContainText('西南');
  await view.getByRole('tab', { name: /基地与调拨/ }).click();
  await expect(view.locator('tbody tr')).toContainText('2026-10');
  await expect(view.locator('tbody tr')).toContainText('自产');
  await expect(view.locator('tbody tr')).toContainText('调拨方向待确认');
  await expect(view.locator('tbody tr')).not.toContainText('缺调拨方向');
  await expect
    .poll(() =>
      contexts.some((context) => context.parts?.masterdata?.source === '调拨方向、产品清单'),
    )
    .toBe(true);
  assert(
    contexts
      .filter((context) => context.parts?.masterdata)
      .every((context) => context.parts.masterdata.rows.length <= 25),
  );
  await view.getByRole('tab', { name: /单品与候选隧道/ }).click();
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '汤圆', exact: true }).check();
  await frame.locator('.ap-page-tab').filter({ hasText: '主数据对应关系' }).click();
  await expect(view).toContainText('共27条');
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('同名空码');
  await expect(view.getByText('同名空码', { exact: true })).toHaveCount(0);
});
test('fourth MPS step clears records on failed refresh and discards a late result after version change', async (t) => {
  let denied = false,
    hold = false,
    sourcePeriod = '2026-10',
    release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const { view, frame, calls } = await relations(t, async (query) => {
    const result = fixture({ ...query, sourcePeriod });
    if (query.queryId === 'transfers.calculation.atomic') {
      if (denied) throw Error('AGENT_ACCESS_DENIED');
      if (hold && sourcePeriod === '2026-10') await pending;
    }
    return result;
  });
  await expect(view).toContainText('共27条');
  const refresh = frame.locator('.dc-page-head').getByRole('button', { name: '刷新', exact: true });
  denied = true;
  await refresh.click();
  await expect(view.getByRole('alert')).toHaveText('当前账号暂无数据权限');
  await expect(view.locator('tbody tr')).toHaveCount(0);
  denied = false;
  hold = true;
  const before = calls.filter((query) => query.queryId === 'transfers.calculation.atomic').length;
  await refresh.click();
  await expect
    .poll(() => calls.filter((query) => query.queryId === 'transfers.calculation.atomic').length)
    .toBeGreaterThan(before);
  await frame.locator('.ap-page-tab').filter({ hasText: '需求确认' }).click();
  await version(frame, '2026-11');
  sourcePeriod = '2026-11';
  await frame.locator('.ap-page-tab').filter({ hasText: '主数据对应关系' }).click();
  await view.getByRole('tab', { name: /基地与调拨/ }).click();
  await expect(view.locator('tbody tr')).toContainText('2026-11');
  release();
  await expect(view.locator('tbody tr')).not.toContainText('2026-10');
});

test('source series and category gaps stay visible and filterable with a complete product match', async (t) => {
  const { view } = await relations(t, (query) => {
    const result = fixture(query);
    if (query.queryId === 'sku_capacity.calculation.atomic')
      Object.assign(result.rows[0], {
        series: null,
        combined_series: '',
        production_category: null,
        standard_daily_output_pc: 0,
      });
    if (query.queryId === 'transfers.calculation.atomic')
      Object.assign(result.rows[0], {
        sap_category: null,
        old_category: '',
        production_category: null,
        transfer_direction: '四川至广州',
      });
    return result;
  });
  await expect(view).toContainText('共27条');
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('P000');
  await expect(view.locator('tbody tr')).toHaveCount(2);
  await expect(view.getByRole('columnheader', { name: '源生产品类', exact: true })).toBeVisible();
  await view.getByRole('checkbox', { name: '仅缺项或待确认' }).check();
  await expect(view.locator('tbody tr')).toHaveCount(2);
  const candidate = view.locator('tbody tr').filter({ hasText: '缺候选隧道源系列' });
  await expect(candidate).toContainText('产品系列');
  await expect(candidate).toContainText('汤圆');
  await expect(candidate).toContainText('缺候选隧道源系列、缺组合系列、缺候选隧道生产品类');
  await expect(candidate.locator('td').nth(13)).toHaveText('0');
  await view.getByRole('tab', { name: /基地与调拨/ }).click();
  await expect(view.locator('tbody tr')).toHaveCount(1);
  for (const name of ['源SAP品类', '源老大类', '源生产品类'])
    await expect(view.getByRole('columnheader', { name, exact: true })).toBeVisible();
  await expect(view.locator('tbody tr')).toContainText('缺SAP品类、缺老大类、缺调拨生产品类');
  await expect(view.locator('tbody tr')).not.toContainText('调拨方向待确认');
});

test('selected demand categories retain a candidate tunnel in another production base', async (t) => {
  const { frame, view } = await relations(t, (query) => {
    const result = fixture(query);
    if (query.queryId === 'sku_capacity.calculation.atomic')
      Object.assign(result.rows[2], {
        belong_base: '广州',
        workshop: '广州一厂',
        tunnel_no: 'G1#',
        series: '外基地候选系列',
      });
    if (query.queryId === 'tunnels.calculation.atomic')
      Object.assign(result.rows[0], {
        belong_base: '广州',
        production_unit: '广州一厂',
        tunnel_no: 'G1#',
        series: '外基地来源系列',
      });
    return result;
  });
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '汤圆', exact: true }).check();
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('P001');
  await expect(view.locator('tbody tr')).toContainText('外基地候选系列');
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('');
  await view.getByRole('tab', { name: /隧道与源系列/ }).click();
  await expect(view.locator('tbody tr')).toContainText('外基地来源系列');
});

test('relation names prefer exact-code master data and label candidate fallback in the table and export', async (t) => {
  const { page, view } = await relations(t, (query) => {
    const result = fixture(query);
    if (query.queryId === 'products.calculation.atomic') result.rows[1].material_name = '';
    return result;
  });
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('P001');
  const record = view.locator('tbody tr');
  await expect(record.locator('td').nth(1)).toHaveText('已匹配候选隧道（来源：SKU隧道产能）');
  const pending = page.waitForEvent('download');
  await view.getByRole('button', { name: '下载完整关系明细', exact: true }).click();
  const chunks = [];
  for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
  const book = XLSX.read(Buffer.concat(chunks), { type: 'buffer', raw: true });
  const exported = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(exported[0]['产品名称'], '已匹配候选隧道（来源：SKU隧道产能）');
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('P000');
  await expect(view.locator('tbody tr').first().locator('td').nth(1)).toHaveText('源产品0');
  await view.getByRole('tab', { name: /基地与调拨/ }).click();
  await expect(view.locator('tbody tr').locator('td').nth(2)).toHaveText('源产品0');
});

test('selected pool codes retain missing product records and exclude unrelated candidates', async (t) => {
  let missing = false;
  const { frame, view } = await relations(t, (query) => {
    const result = fixture(query);
    if (query.queryId === 'products.calculation.atomic' && missing)
      Object.assign(result.rows[1], { material_code: 'UNRELATED', responsible_item: '饺子' });
    return result;
  });
  await expect(view).toContainText('共27条');
  missing = true;
  await frame.locator('.dc-page-head').getByRole('button', { name: '刷新', exact: true }).click();
  const filter = await openMpsCategoryFilter(frame);
  await filter.getByRole('checkbox', { name: '汤圆', exact: true }).check();
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('P001');
  await expect(view.locator('tbody tr')).toContainText('无产品记录');
  await expect(view.locator('tbody tr').locator('td').nth(1)).toHaveText(
    '已匹配候选隧道（来源：SKU隧道产能）',
  );
  await view.getByRole('searchbox', { name: '搜索关系记录' }).fill('UNRELATED');
  await expect(view.locator('tbody tr')).toHaveCount(0);
});
