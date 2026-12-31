import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from './helpers/prepared-assets.mjs';
import { chromium, expect } from '@playwright/test';
import { configuredPageHtml, configuredWire } from './fixtures/configured-page.mjs';

const orderStockQuery = 'workbench.stock.summary.packets';

async function orderStockPacket(facts) {
  const config = JSON.parse(
    await readFile('lib/business/inventory-apsplan/sql.config.json', 'utf8'),
  );
  const columns = config.queries['workbench.stock.summary'].resultColumns;
  const scalar = (value) => {
    if (value == null) return 'N';
    const text = String(value);
    return `V${Buffer.byteLength(text)}:${text}`;
  };
  const members = facts.map(({ base, category, quantity, demand }, index) => {
    const row = {
      base,
      category,
      item: category,
      sku: String(index + 1),
      stock_date: '2026-10-19',
      plan_month_offset: 0,
      source_rows: 1,
      inventory: quantity,
      sales_plan: demand * 31,
      transfer_plan: 0,
      invalid: 0,
      national_inventory: quantity,
      national_sales_plan: demand * 31,
      national_stock_records: 1,
      national_plan_records: 1,
      national_stock_invalid: 0,
      national_plan_invalid: 0,
      base_transfer_plan: 0,
      base_plan_invalid: 0,
    };
    return [index + 1, ...columns.map((field) => row[field])].map(scalar).join('');
  });
  return [
    {
      packet_index: 0,
      packet_count: members.length,
      packet_scope_total: members.length,
      packet_rows: members,
    },
  ];
}

async function selectProductionDimension(frame, name) {
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  const tab = frame.getByRole('tab', { name, exact: true });

  await tab.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await tab.click();
}

async function openCompanySku(frame, layer = '基地', organization = '华东') {
  await frame.getByRole('button', { name: '汤圆', exact: true }).click();
  await frame.getByRole('button', { name: layer, exact: true }).click();
  await frame.getByRole('button', { name: organization, exact: true }).click();
  const path = `汤圆 › ${layer} › ${organization}`;
  return {
    rows: frame.locator(`tr[data-sku-scope="${path}"]`),
    filters: frame
      .getByRole('textbox', { name: 'SKU 编码或名称' })
      .locator('xpath=ancestor::form[1]'),
    pager: frame.getByLabel(path + ' SKU 明细分页', { exact: true }),
  };
}
test('QLL SKU 明细默认十条并按页读取，翻页不重复加载汇总', async (t) => {
  const { frame, calls } = await mount(t, 'qll', 1280);
  const leaf = await openCompanySku(frame);
  await expect(leaf.rows).toHaveCount(10);
  const reads = () =>
    calls.filter((q) => q.queryId === 'category-tree.base' && q.parameters.level === 'sku');
  assert.equal(reads().length, 1);
  assert.equal(reads()[0].parameters.page_size, 11);
  await leaf.pager.getByRole('button', { name: '下一页' }).click();
  await expect(leaf.rows).toHaveCount(2);
  assert.equal(reads().at(-1).parameters.offset, 10);
  await expect(leaf.pager.getByRole('button', { name: '下一页' })).toBeDisabled();
  await leaf.pager.getByRole('button', { name: '上一页' }).click();
  await expect(leaf.rows).toHaveCount(10);
  assert.equal(reads().length, 3);
  assert.equal(reads().at(-1).parameters.offset, 0);
  assert.equal(
    calls.filter((q) => q.queryId === 'category-tree.base' && q.parameters.level === 'category')
      .length,
    1,
  );
});
test('QLL SKU 查询按钮与筛选输入框等高', async (t) => {
  const { frame } = await mount(t, 'qll', 1280);
  await expect(frame.getByRole('textbox', { name: 'SKU 编码或名称' })).toHaveCount(0);
  const leaf = await openCompanySku(frame);
  const heights = await Promise.all(
    [
      leaf.filters.getByRole('textbox', { name: 'SKU 编码或名称' }),
      leaf.filters.getByRole('button', { name: '查询', exact: true }),
      leaf.filters.getByRole('button', { name: '重置' }),
    ].map(async (locator) => (await locator.boundingBox())?.height),
  );
  assert.ok(heights.every(Number.isFinite));
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, `按钮与输入框高度应一致：${heights}`);
});
test('QLL 只保留品类与组织结构，不加载已移除的趋势与缺口', async (t) => {
  const { frame, calls } = await mount(t, 'qll', 1280);
  await expect(frame.getByRole('button', { name: '汤圆', exact: true })).toBeVisible();
  await expect(frame.getByRole('tab')).toHaveText(['品类结构', '组织结构']);
  await expect(frame.getByRole('region', { name: '全链库存趋势与缺口' })).toHaveCount(0);
  assert.equal(
    calls.some((q) => q.queryId.startsWith('stock_history.')),
    false,
  );
});
test('QLL 分仓组织列表只在成功返回零条时显示空提示', async (t) => {
  const pending = Promise.withResolvers();
  t.after(pending.resolve);
  let outcome = 'empty';
  const { frame } = await mount(t, 'qll', 1280, async (query, result) => {
    if (query.queryId !== 'category-tree.branch' || query.parameters.level !== 'organization')
      return result;
    await pending.promise;
    if (outcome === 'failure') throw new Error('QUERY_FAILED');
    if (outcome === 'empty') return { ...result, rows: [] };
    return { ...result, rows: [{ ...result.rows[0], node_name: '济南分仓' }] };
  });
  await frame.getByRole('tab', { name: '组织结构' }).click();
  const list = frame.getByRole('region', { name: '库存结构表格，可横向滚动' });
  const empty = list.getByText('暂无符合条件的数据', { exact: true });
  await expect(list.getByRole('status', { name: '组织明细加载中' }).first()).toBeVisible();
  await expect(empty).toHaveCount(0);
  pending.resolve();
  await expect(empty).toBeVisible();
  outcome = 'failure';
  await frame.getByRole('textbox', { name: '检索 SKU' }).fill('1000');
  await frame.getByRole('button', { name: '查询', exact: true }).click();
  await expect(list.getByRole('alert')).toBeVisible();
  await expect(empty).toHaveCount(0);
  outcome = 'available';
  await list.getByRole('button', { name: '重试' }).click();
  await expect(list.locator('tbody')).toContainText('济南分仓');
  await expect(list.getByRole('alert')).toHaveCount(0);
  await expect(empty).toHaveCount(0);
});
const styles = (
  await Promise.all(['theme/tokens.css', 'theme/html-defaults.css'].map((p) => readFile(p, 'utf8')))
).join('\n');
async function mount(t, id, width, override, insight, restoredState = { version: 1 }) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } }),
    errors = [],
    calls = [],
    insightCalls = [],
    diagnostics = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    if (message.type() === 'warning') diagnostics.push(message.text());
  });
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:00Z'));
  const html = await configuredPageHtml(id),
    wire = await configuredWire(id);
  await page.exposeFunction('queryLayoutFixture', async (message) => {
    if (message.method === 'sql') {
      calls.push(message.parameters);
      const result = wire(message.parameters);
      if (id === 'apsplan' && message.parameters.queryId === 'overview.inventory-batch')
        result.rows = [
          {
            batch_id: 'inventory_1019',
            business_date: '2026-10-19',
            stock_date: '2026-10-19',
            target_month: '2026-10-01',
            default_inventory_version: '纠偏',
            plan_scope_locked: 1,
          },
        ];
      return override ? override(message.parameters, result) : result;
    }
    if (message.method === 'insight') {
      insightCalls.push(message.parameters);
      return insight
        ? insight(message.parameters)
        : { answer: '总量：测试库存。\n结构分析：测试结构。\n建议：核实数据【待人工确认】。' };
    }
    if (message.method === 'access') return { principalId: 'layout-user', consumerCode: id };
    if (message.method === 'context') return { ok: true };
    throw Error('Unexpected layout request: ' + message.method);
  });
  await page.route('http://agent-layout.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body:
        new URL(route.request().url()).pathname === '/page'
          ? html.replace('</head>', `<style>${styles}</style></head>`)
          : `<!doctype html><html><body style="margin:0"><iframe title="业务插件" src="/page" style="display:block;width:100%;height:100vh;border:0"></iframe><script>
 const frame=document.querySelector('iframe');window.addEventListener('message',event=>{if(event.data?.protocol==='gea-html-v2'&&event.data.type==='ready'){const pair=new MessageChannel();pair.port1.onmessage=async({data:message})=>{if(message.type==='request'){try{pair.port1.postMessage({type:'response',id:message.id,result:await window.queryLayoutFixture(message)});}catch(error){pair.port1.postMessage({type:'response',id:message.id,error:error.message});}}if(message.type==='theme:subscribe')pair.port1.postMessage({type:'theme',version:'1.1.1',context:{session:'layout-session',plugin:'inventory-${id}'},colorScheme:'light',fontSize:14,tokens:{}});};frame.contentWindow.postMessage({protocol:'gea-html-v2',type:'connect',context:{session:'layout-session',plugin:'inventory-${id}'}},'*',[pair.port2]);}if(event.data?.protocol==='dsh-workbench-view-v1'&&event.data.type==='ready')frame.contentWindow.postMessage({protocol:'dsh-workbench-view-v1',type:'restore',page:event.data.page,version:1,channel:'layout-view',generation:1,state:${JSON.stringify(restoredState)}},'*');});</script></body></html>`,
    }),
  );
  await page.goto('http://agent-layout.test/');
  const frame = page.frameLocator('iframe');
  return { page, frame, errors, calls, insightCalls, diagnostics };
}
function mountCurrentMonthly(t, id, width, override) {
  return mount(t, id, width, override, undefined, {
    version: 1,
    boardDateMode: 'manual',
    intelligentDateMode: 'manual',
    selectedYearKey: '2026',
    selectedMonthKey: '10',
    selectedDay: 20,
    intelligentYearKey: '2026',
    intelligentMonthKey: '10',
    intelligentDay: 20,
  });
}
test('QLL counts one inventory snapshot once across base and warehouse dimensions', async (t) => {
  const { frame, errors, calls } = await mount(t, 'qll', 1280, (query, result) => {
    if (['health.cards', 'health.inventory'].includes(query.queryId))
      Object.assign(result.rows[0], { total_qty: 60, available_qty: 50 });
    if (['branch-health.cards', 'branch-health.inventory'].includes(query.queryId))
      Object.assign(result.rows[0], { total_qty: 100, available_qty: 40 });
    if (query.queryId === 'overview.quick-stock')
      result.rows.forEach((row) =>
        Object.assign(
          row,
          row.location_type === '基地'
            ? { total_qty: 60, available_qty: 50 }
            : { total_qty: 100, available_qty: 40 },
        ),
      );
    return result;
  });
  const inventoryCard = frame.locator('[data-overview-cards="qll"]').locator('button').first();
  await expect(inventoryCard.locator('strong').first()).toHaveText(/160\s*件/);
  for (const call of calls.filter((c) => c.queryId.startsWith('health.'))) {
    assert.equal('warehouse_type' in call.parameters, false);
  }
  assert.deepEqual(errors, []);
});
test('APS source limitations do not masquerade as query failures', async (t) => {
  const { frame, calls, errors } = await mount(t, 'apsplan', 1280);
  await expect.poll(() => calls.length).toBeGreaterThan(10);
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  await expect(frame.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('APS mounts only the selected analysis cards and detail lists', async (t) => {
  const { frame, errors } = await mount(t, 'apsplan', 1280);
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await expect(
    frame.locator(
      '#category-operations, #base-dashboard, #base, #cross-analysis, #sales-region-dashboard',
    ),
  ).toHaveCount(0);
  await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
  await expect(frame.locator('#category-operations')).toBeVisible();
  await expect(
    frame.locator('#base-dashboard, #base, #cross-analysis, #sales-region-dashboard'),
  ).toHaveCount(0);
  await frame
    .locator('.analysis-workspace')
    .evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
  await selectProductionDimension(frame, '基地维度');
  await expect(frame.locator('#base-dashboard')).toBeVisible();
  await expect(frame.locator('#base')).toBeVisible();
  await expect(frame.locator('#category-operations, #cross-analysis')).toHaveCount(0);
  await frame
    .locator('.analysis-workspace')
    .evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
  await selectProductionDimension(frame, '交叉分析');
  await expect(frame.locator('#cross-analysis')).toBeVisible();
  await expect(frame.locator('#base-dashboard, #base')).toHaveCount(0);
  assert.deepEqual(errors, []);
});

for (const width of [1280, 900, 760]) {
  test(`APS cross matrices retain returned groups, quantity formulas and heatmap layout at ${width}px`, async (t) => {
    const categories = ['汤圆', '面点', '饺子', '馄饨', '休闲', '饼类', '粽子', '调理肉制品'];
    const { frame, errors } = await mount(t, 'apsplan', width, async (query, result) => {
      if (query.queryId === orderStockQuery) {
        const facts = ['华东', '华南', '西南'].flatMap((base) =>
          categories.map((category) => ({
            base,
            category,
            quantity: base === '华东' && category === '面点' ? 200 : 100,
            demand: base === '华南' && category === '粽子' ? 0 : 10,
          })),
        );
        return { ...result, rows: await orderStockPacket(facts) };
      }
      if (
        [
          'overview.current-stock',
          'overview.stock',
          'overview.stock-with-date',
          'page.stock-overview',
          'drill.organization.stock',
          'drill.product.stock',
        ].includes(query.queryId)
      ) {
        return {
          ...result,
          rows: ['华东', '华南', '西南'].flatMap((base) =>
            categories.map((category) => ({
              ...result.rows[0],
              base,
              category,
              inventory: 300,
              available: base === '华东' && category === '面点' ? 200 : 100,
              demand: base === '华南' && category === '粽子' ? 0 : 10,
              records: 2,
              invalid: 1,
            })),
          ),
        };
      }
      if (/^(overview|page|drill\.organization|drill\.product)\.production$/.test(query.queryId)) {
        return {
          ...result,
          rows: [
            ['华东', '汤圆', 90],
            ['华东', '面点', 100],
            ['华南', '汤圆', 97],
          ].map(([base, category, actual]) => ({
            ...result.rows[0],
            base,
            category,
            planned: 100,
            actual,
            records: 2,
            invalid: 1,
            source_basis: 'MES_QUANTITY',
          })),
        };
      }
      return result;
    });
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
    await selectProductionDimension(frame, '交叉分析');
    const cross = frame.locator('#cross-analysis');
    const cell = (scope) => cross.locator(`.matrix-row button[title^="${scope} ·"]`);
    await cross
      .locator('.cross-tabs')
      .getByRole('button', { name: '可发货天数', exact: true })
      .click();
    await expect(cross.locator('.matrix-row > button:not(:disabled)')).toHaveCount(23);
    await expect(cell('华东 × 汤圆')).toHaveText('10.0天');
    await expect(cell('华东 × 面点')).toHaveClass('heat-critical');
    await expect(cell('华南 × 粽子')).toBeDisabled();
    await expect(cell('华南 × 粽子')).toHaveText('-');
    await expect(cross.locator('.matrix-header > span')).toHaveCount(9);
    await expect(cross.locator('.matrix-format-note')).not.toContainText('剔除大日期');
    const grid = await cross
      .locator('.matrix-row')
      .nth(1)
      .evaluate((row) => ({
        display: getComputedStyle(row).display,
        columns: getComputedStyle(row).gridTemplateColumns.split(' ').length,
      }));
    assert.deepEqual(grid, { display: 'grid', columns: 9 });
    for (const metric of ['可发货天数', '日排产计划达成率', '库存量']) {
      await cross.locator('.cross-tabs').getByRole('button', { name: metric, exact: true }).click();
      await expect(cross.locator('.matrix-row')).toHaveCount(4);
      await expect(cross.locator('.matrix-note p')).toContainText(metric);
      if (metric === '日排产计划达成率') {
        await expect(cross.locator('.matrix-row > button:not(:disabled)')).toHaveCount(3);
        await expect(cell('华东 × 汤圆')).toHaveText('90.00%');
        await expect(cell('华东 × 汤圆')).toHaveClass('heat-critical');
        await expect(cell('华南 × 汤圆')).toHaveClass('heat-watch');
        await expect(cell('华东 × 面点')).toHaveClass('heat-good');
      }
      if (metric === '库存量') {
        await expect(cross.locator('.matrix-row > button:not(:disabled)')).toHaveCount(24);
        await expect(cell('华东 × 汤圆')).toHaveText('0.03万件');
        await expect(cell('华东 × 汤圆')).toHaveClass('matrix-observation');
        await expect(cross.locator('.matrix .heat-good, .matrix .heat-critical')).toHaveCount(0);
        await expect(cross.locator('.matrix-note')).toContainText('无目标观察指标');
        await expect(cross.locator('.matrix-inventory-list [role="columnheader"]')).toHaveCount(5);
        await expect(cross.locator('.matrix-inventory-list')).not.toContainText('任务派发');
      }
      const fits = await cross.evaluate((section) => {
        const pane = section.getBoundingClientRect();
        const matrix = section.querySelector('.matrix').getBoundingClientRect();
        const note = section.querySelector('.matrix-note').getBoundingClientRect();
        return (
          matrix.left >= pane.left - 1 &&
          matrix.right <= pane.right + 1 &&
          note.right <= pane.right + 1
        );
      });
      assert.equal(fits, true);
      if (process.env.AGENT_LAYOUT_EVIDENCE) {
        await mkdir(process.env.AGENT_LAYOUT_EVIDENCE, { recursive: true });
        await cross
          .locator('.matrix-layout')
          .evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await cross.locator('.matrix-layout').screenshot({
          path: `${process.env.AGENT_LAYOUT_EVIDENCE}/aps-cross-${metric}-${width}.png`,
        });
      }
    }
    assert.deepEqual(errors, []);
  });
}

test('APS demand attainment fills after matching plan data arrives', async (t) => {
  const { frame, errors } = await mountCurrentMonthly(t, 'apsplan', 1280, (query, result) => {
    if (/^(overview|page|drill\.organization|drill\.product)\.demand-accuracy$/.test(query.queryId))
      return {
        ...result,
        rows: [
          {
            ...result.rows[0],
            month: '202610',
            base: '华东',
            initial_plan: 100,
            adjusted_plan: 0,
            actual: 21,
            records: 1,
            missing_actual: 0,
            invalid: 0,
          },
        ],
      };
    if (/^(overview|page|drill\.organization|drill\.product)\.plans-source$/.test(query.queryId))
      return {
        ...result,
        rows: [
          {
            ...result.rows[0],
            month: '202610',
            base: '华东',
            demand_initial_plan: 100,
            demand_adjusted_plan: 80,
            records: 1,
          },
        ],
      };
    return result;
  });
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
  const row = frame
    .locator('.overview-list-row.active-period-list')
    .filter({ has: frame.locator('strong').filter({ hasText: /^需求预测达成率$/ }) });
  await expect(row.locator('b')).toHaveText('26.25%');
  await expect(row).not.toContainText('无数据');
  assert.deepEqual(errors, []);
});

test('APS demand accuracy retains the initial-stage explanation without replacing the composite', async (t) => {
  for (const width of [1280, 760]) {
    await t.test(`${width}px`, async (t) => {
      const { frame, errors } = await mountCurrentMonthly(t, 'apsplan', width, (query, result) => {
        if (
          !/^(overview|page|drill\.organization|drill\.product)\.demand-accuracy$/.test(
            query.queryId,
          )
        )
          return result;
        return {
          ...result,
          rows: [
            {
              ...result.rows[0],
              month: '202610',
              base: '华东',
              initial_plan: 100,
              initial_deviation: 55.17,
              adjusted_plan: 0,
              adjusted_deviation: 21,
              actual: 21,
              records: 1,
              missing_actual: 0,
              invalid: 0,
            },
          ],
        };
      });
      await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
      await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
      await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
      const card = frame.locator('.period-kpi-card').filter({
        has: frame.locator('.kpi-name > span').filter({ hasText: /^需求预测准确率$/ }),
      });
      const explanation = card.locator('.kpi-source-note');
      await expect(explanation).toContainText('月初阶段准确率 44.83%');
      await expect(explanation).toContainText('纠偏计划合计为0');
      await expect(explanation).toContainText('暂不能计算两阶段综合准确率');
      await expect(card.locator('.kpi-value')).toHaveText('-');
      await expect(card.locator('.achievement-status')).toHaveText('计算依据不足');
      await expect(card.locator('.kpi-foot')).toContainText('差距 -');
      const fits = await explanation.evaluate((node) => {
        const note = node.getBoundingClientRect();
        const card = node.closest('article').getBoundingClientRect();
        return note.left >= card.left && note.right <= card.right && note.bottom <= card.bottom;
      });
      assert.equal(fits, true);
      assert.deepEqual(errors, []);
    });
  }
});

test('APS demand accuracy omits the stage explanation after completion or a failed read', async (t) => {
  for (const state of ['complete', 'failed']) {
    await t.test(state, async (t) => {
      const { frame, errors } = await mountCurrentMonthly(t, 'apsplan', 1280, (query, result) => {
        if (
          !/^(overview|page|drill\.organization|drill\.product)\.demand-accuracy$/.test(
            query.queryId,
          )
        )
          return result;
        if (state === 'failed') throw Error('GEA_DATA_PERMISSION_DENIED');
        return {
          ...result,
          rows: [
            {
              ...result.rows[0],
              month: '202610',
              base: '华东',
              initial_plan: 100,
              initial_deviation: 0,
              adjusted_plan: 100,
              adjusted_deviation: 0,
              actual: 100,
              records: 1,
              missing_actual: 0,
              invalid: 0,
            },
          ],
        };
      });
      await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
      await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
      await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
      const card = frame.locator('.period-kpi-card').filter({
        has: frame.locator('.kpi-name > span').filter({ hasText: /^需求预测准确率$/ }),
      });
      await expect(card.locator('.achievement-status')).toHaveText(
        state === 'complete' ? '达标' : '读取失败',
      );
      await expect(card.locator('.kpi-source-note')).toHaveCount(0);
      await expect(card.locator('.kpi-value')).toHaveText(state === 'complete' ? '100.00%' : '-');
      assert.deepEqual(errors, []);
    });
  }
});

test('APS monthly comparisons distinguish unavailable cutoff from empty history', async (t) => {
  const { frame, errors } = await mount(t, 'apsplan', 1280, (query, result) => {
    if (
      /^(page|overview|drill\.organization|drill\.product)\.production$/.test(query.queryId) &&
      query.parameters.start !== '20261001'
    )
      return { ...result, rows: [] };
    return result;
  });
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
  const rows = frame
    .locator('.overview-list-row.active-period-list')
    .filter({ has: frame.locator('strong') });
  const demand = rows.filter({
    has: frame.locator('strong').filter({ hasText: /^需求预测达成率$/ }),
  });
  const production = rows.filter({
    has: frame.locator('strong').filter({ hasText: /^日排产计划达成率$/ }),
  });
  await expect(demand).toContainText('暂无同期口径');
  await expect(production).toContainText('暂无同期数据');
  assert.deepEqual(errors, []);
});

test('APS query diagnostics stay in logs while other sources finish', async (t) => {
  const { frame, calls, errors, diagnostics } = await mount(t, 'apsplan', 1280, (query, result) => {
    if (query.queryId === 'overview.inventory-batch')
      return { failure: { reasonCode: 'NO_RETURN_COLUMN_ALLOWED', message: '库存读取权限不足' } };
    return result;
  });
  await expect.poll(() => calls.length).toBeGreaterThan(10);
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  await expect(frame.getByRole('alert')).toHaveCount(0);
  await expect(frame.locator('body')).not.toContainText('NO_RETURN_COLUMN_ALLOWED');
  await expect
    .poll(() => diagnostics.some((message) => message.includes('NO_RETURN_COLUMN_ALLOWED')))
    .toBe(true);
  assert.deepEqual(errors, []);
});
for (const id of ['fc', 'qll', 'dealer', 'aqkc', 'apsplan'])
  test(`${id}: original business structure remains usable at desktop and narrow widths`, async (t) => {
    const { page, frame, errors } = await mount(t, id, 1280);
    const root = frame.locator(id === 'apsplan' ? '#root' : '#app');
    await expect(root).not.toBeEmpty();
    if (id === 'fc') await frame.getByRole('button', { name: '操作管理', exact: true }).click();
    const marker = {
      fc: '补货确认',
      qll: '品类结构',
      dealer: '客户库存',
      aqkc: '基地结构',
      apsplan: '智能工作台',
    }[id];
    await expect(
      root
        .getByRole(['aqkc', 'qll'].includes(id) ? 'tab' : 'button', { name: marker, exact: true })
        .first(),
    ).toBeVisible({
      timeout: 15000,
    });
    if (id === 'apsplan' || id === 'aqkc') {
      const summary = frame.locator('summary').filter({ hasText: '业务明细' });
      await expect(summary).toHaveCount(0);
    }
    if (id === 'qll') assert.doesNotMatch(await root.innerText(), /万箱|箱\/天/);
    else if (id === 'apsplan')
      await expect(root.locator('[data-context-id="intelligent-metric-库存量"]')).not.toContainText(
        '万箱',
      );
    else assert.doesNotMatch(await root.innerText(), /万件|件\/天/);
    for (const width of [1280, 560]) {
      await page.setViewportSize({ width, height: 900 });
      const sizes = await root.evaluate((el) => ({
        width: el.getBoundingClientRect().width,
        scroll: document.documentElement.scrollWidth,
        viewport: innerWidth,
      }));
      assert.ok(
        sizes.scroll <= sizes.viewport + 2,
        `${id}: page overflow ${JSON.stringify(sizes)}`,
      );
      const target = process.env.AGENT_LAYOUT_EVIDENCE;
      if (target) {
        await mkdir(target, { recursive: true });
        await page.screenshot({ path: target + '/' + id + '-' + width + '.png' });
      }
    }
    assert.deepEqual(errors, []);
  });
for (const id of ['fc', 'qll', 'dealer', 'aqkc', 'apsplan'])
  test(`${id}: shared header aligns filters and refresh across pane widths`, async (t) => {
    const { page, frame, errors } = await mount(t, id, 1280);
    const header = frame.locator('[data-business-toolbar]');
    await expect(header).toBeVisible();
    assert.equal(
      await header.evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(255, 255, 255)',
      `${id}: shared header surface`,
    );
    const refresh = header
      .locator('[data-business-toolbar-actions]')
      .getByRole('button', { name: /刷新/ });
    await expect(refresh).toBeVisible();
    for (const width of [1280, 768, 560, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const boxes = await header.evaluate((el) => {
        const rect = (node) => {
          const r = node.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, height: r.height };
        };
        return {
          header: rect(el),
          row: rect(el.querySelector('[data-business-toolbar-row]')),
          rowOverflow:
            el.querySelector('[data-business-toolbar-row]').scrollWidth -
            el.querySelector('[data-business-toolbar-row]').clientWidth,
          filters: rect(el.querySelector('[data-business-toolbar-filters]')),
          actions: rect(el.querySelector('[data-business-toolbar-actions]')),
          scroll: document.documentElement.scrollWidth,
          viewport: innerWidth,
        };
      });
      assert.ok(boxes.scroll <= boxes.viewport + 2, `${id}@${width}: page overflows`);
      if (id === 'fc') {
        assert.equal(Math.round(boxes.row.height), 56);
        assert.ok(Math.abs(boxes.filters.left - boxes.row.left - 12) <= 1);
        assert.ok(
          Math.abs(
            boxes.filters.top +
              boxes.filters.height / 2 -
              boxes.actions.top -
              boxes.actions.height / 2,
          ) <= 2,
        );
        assert.ok(boxes.actions.right <= boxes.row.right + boxes.rowOverflow + 1);
        if (width === 1280) assert.equal(boxes.rowOverflow, 0);
        if (width === 320) assert.ok(boxes.rowOverflow > 0);
      } else {
        assert.ok(
          Math.abs(boxes.filters.left - boxes.row.left - 16) <= 1,
          `${id}@${width}: filter alignment`,
        );
        assert.ok(
          Math.abs(boxes.row.right - boxes.actions.right - 16) <= 1,
          `${id}@${width}: action alignment`,
        );
        if (width === 1280)
          assert.equal(Math.round(boxes.row.height), 56, `${id}: primary toolbar height`);
      }
      const button = await refresh.boundingBox();
      assert.ok(
        button && Math.abs(button.height - 36) <= 1,
        `${id}@${width}: refresh control height`,
      );
      if (process.env.AGENT_TOOLBAR_EVIDENCE) {
        await mkdir(process.env.AGENT_TOOLBAR_EVIDENCE, { recursive: true });
        await page.screenshot({ path: `${process.env.AGENT_TOOLBAR_EVIDENCE}/${id}-${width}.png` });
      }
    }
    assert.deepEqual(errors, []);
  });
test('APS top month selector applies the original period and keeps its menu within a narrow pane', async (t) => {
  const { frame, calls, errors } = await mount(t, 'apsplan', 390);
  const picker = frame.locator('[data-business-toolbar] button.date-picker-button');
  await picker.click();
  const menu = frame.getByRole('menu', { name: '统计日期筛选', exact: true });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  assert.ok(
    box && box.x >= 0 && box.x + box.width <= 391,
    `APS date menu clipped: ${JSON.stringify(box)}`,
  );
  assert.ok(box.width <= 264, 'period picker must stay compact');
  const grid = await menu.locator('.date-picker-month').evaluate((el) => ({
    columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
    children: [...el.children].map((child) => {
      const r = child.getBoundingClientRect();
      return { width: r.width, height: r.height };
    }),
  }));
  assert.equal(grid.columns, 4);
  assert.ok(grid.children.every((cell) => cell.width <= 60 && cell.height === 34));
  const before = calls.length;
  await menu
    .locator('.date-picker-month')
    .getByRole('button', { name: '9月', exact: true })
    .click();
  await expect(picker).toContainText('2026年9月');
  await expect
    .poll(() =>
      calls
        .slice(before)
        .some(
          (query) =>
            query.parameters.as_of?.startsWith('2026-09') ||
            query.parameters.start?.startsWith('2026-09') ||
            query.parameters.start_month === '202609',
        ),
    )
    .toBe(true);
  assert.deepEqual(errors, []);
});
test('fc: current order card uses its own demand, allocation and three-stage gap', async (t) => {
  const { frame, calls, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (['health.cards', 'health.inventory'].includes(query.queryId))
      result.rows[0].pack_unit_qty = 86814.2;
    if (query.queryId === 'orders.summary') result.rows[0].shortage = 16163;
    if (query.queryId === 'current-shortage.overview')
      Object.assign(result.rows[0], { demand: 450, allocated: 50, shortage: 3 });
    return result;
  });
  const card = frame.locator('.kpi-card').filter({ hasText: '当前订单' });
  await expect(card.locator('.kpi-value')).toHaveText('450件');
  await expect(card.locator('dl')).toContainText('缺货量3件');
  await expect(card.locator('dl')).toContainText('分仓已占用50件');
  assert.doesNotMatch(await card.innerText(), /16,163|86,814|本月/);
  assert.equal(calls.filter((q) => q.queryId === 'current-shortage.overview').length, 1);
  assert.deepEqual(errors, []);
});
test('fc: denied current orders remain unknown without substituting monthly shortage', async (t) => {
  const { frame, calls, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (query.queryId === 'current-shortage.overview')
      return { failure: { reasonCode: 'ROW_SCOPE_DENIED', message: '当前范围无权限' } };
    if (query.queryId === 'orders.summary') result.rows[0].shortage = 16163;
    return result;
  });
  const card = frame.locator('.kpi-card').filter({ hasText: '当前订单' });
  await expect(card.locator('.kpi-value')).toHaveText('-');
  await expect(card.locator('dd')).toHaveText(['-', '-']);
  assert.doesNotMatch(await card.innerText(), /16,163|本月/);
  await expect(frame.getByRole('alert')).toHaveCount(0);
  assert.equal(calls.filter((q) => q.queryId === 'current-shortage.overview').length, 1);
  assert.deepEqual(errors, []);
});
test('dealer top date refresh preserves the selected customer scope', async (t) => {
  const { frame, calls, errors } = await mount(t, 'dealer', 390);
  const header = frame.locator('[data-business-toolbar]');
  const menu = header.locator('details').first();
  await menu.locator('summary').click();
  await menu.getByRole('textbox', { name: '客户编码', exact: true }).fill('customer-A');
  await menu.getByRole('button', { name: '查询 / 刷新', exact: true }).click();
  await expect(menu.locator('summary')).toContainText('customer-A');
  await header.getByLabel('读取时点').fill('2026-10-18');
  const before = calls.length;
  await header
    .locator('[data-business-toolbar-actions]')
    .getByRole('button', { name: '查询 / 刷新', exact: true })
    .click();
  await expect
    .poll(
      () =>
        calls
          .slice(before)
          .some(
            (query) =>
              query.queryId === 'source.dealer-stock-date' &&
              query.parameters.as_of === '2026-10-18',
          ) &&
        calls
          .slice(before)
          .some(
            (query) =>
              query.queryId.startsWith('dealer.stock.customer') &&
              query.parameters.customer === 'customer-A',
          ),
    )
    .toBe(true);
  assert.deepEqual(errors, []);
});
test('qll original current-order card retains new base snapshot quantities without monthly substitutes', async (t) => {
  const { frame, calls, errors } = await mount(t, 'qll', 1280, (query, result) => {
    if (['source.stock-date', 'source.health-date'].includes(query.queryId))
      result.rows[0].day = '2026-10-19';
    if (query.queryId === 'current-shortage.summary')
      result.rows.forEach((row) =>
        Object.assign(row, { demand: row.location_type === '基地' ? 1049341 : 100000 }),
      );
    if (query.queryId === 'inventory.summary')
      Object.assign(result.rows[0], {
        known_open_orders: 1049341,
        known_open_orders_count: 3500,
        known_allocated: 261249,
        known_allocated_count: 3500,
        order_snapshot_count: 3500,
      });
    return result;
  });
  const card = frame
    .getByRole('button')
    .filter({ has: frame.getByText('当前订单', { exact: true }) });
  await expect(card).toContainText('114.93万件');
  await expect(card).toContainText('基地缺货量');
  await expect(card).toContainText('分仓缺货量');
  assert.doesNotMatch(await card.innerText(), /本月订单|范围|快照|源记录/);
  assert.equal(
    calls.some((query) => query.queryId.startsWith('inventory.detail')),
    false,
  );
  assert.deepEqual(errors, []);
});
test('QLL branch turnover uses the standalone workbench matched summary and keeps the Chinese date display', async (t) => {
  const { frame, calls, errors } = await mount(t, 'qll', 1280, (query, result) => {
    if (query.queryId === 'branch-turnover.cards')
      Object.assign(result.rows[0], {
        historical_turnover_days: 12.5,
        matched_turnover_inventory: 5000,
        turnover_count: 30,
        rolling_ship_daily: 400,
      });
    if (query.queryId === 'base_shipments.summary')
      Object.assign(result.rows[0], { rolling_ship_positive: 1339.2, rolling_missing_qty: 0 });
    return result;
  });
  const card = frame
    .getByRole('button')
    .filter({ has: frame.getByText('库存周转', { exact: true }) });
  await expect
    .poll(() => calls.filter((query) => query.queryId === 'branch-turnover.cards').length)
    .toBe(1);
  await expect(card.getByText('分仓周转', { exact: true }).locator('..')).toContainText('12.50天');
  await expect(frame.getByLabel('读取时点')).toHaveValue('2026-10-20');
  await expect(frame.getByText('2026年10月20日', { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});
test('QLL cards show batch-weighted average ages and independent current gaps, including zero', async (t) => {
  const { frame, errors } = await mount(t, 'qll', 1280, (query, result) => {
    if (query.queryId === 'health.cards')
      Object.assign(result.rows[0], {
        base_max_age: 405,
        max_age: 405,
        weighted_age_sum: 10000,
        age_weight_qty: 1000,
      });
    if (query.queryId === 'branch-health.cards')
      Object.assign(result.rows[0], { max_age: 381, weighted_age_sum: 5000, age_weight_qty: 100 });
    if (query.queryId.startsWith('batch-age.'))
      Object.assign(result.rows[0], { average_age: 13.636, max_age: 1033 });
    if (query.queryId === 'current-shortage.summary')
      result.rows.forEach((row) =>
        Object.assign(row, { shortage: row.location_type === '分仓' ? 0 : 12345 }),
      );
    return result;
  });
  const age = frame
    .getByRole('button')
    .filter({ has: frame.getByText('平均货龄', { exact: true }) });
  await expect(age.locator('strong').first()).toHaveText('13.64天');
  await expect(age).not.toContainText('405');
  await expect(age).toContainText('基地货龄10.00天');
  await expect(age).toContainText('分仓货龄50.00天');
  const orders = frame
    .getByRole('button')
    .filter({ has: frame.getByText('当前订单', { exact: true }) });
  await expect(orders).toContainText('基地缺货量1.23万件');
  await expect(orders).toContainText('分仓缺货量0件');
  await expect(frame.getByRole('tab', { name: '库存库龄', exact: true })).toHaveCount(0);
  assert.deepEqual(errors, []);
});
test('QLL changing the date stays local until submit, then reads the new date', async (t) => {
  const { frame, calls, errors } = await mount(t, 'qll', 560);
  await expect(
    frame.locator('div[aria-busy]').filter({ has: frame.getByText('当前库存', { exact: true }) }),
  ).toHaveAttribute('aria-busy', 'false');
  const before = calls.length;
  await frame.getByLabel('读取时点').fill('2026-10-18');
  await expect(frame.getByText('2026年10月18日', { exact: true })).toBeVisible();
  assert.equal(calls.length, before);
  await frame.getByRole('button', { name: '查询 / 刷新', exact: true }).click();
  await expect
    .poll(() =>
      calls
        .slice(before)
        .some(
          (query) =>
            query.queryId === 'overview.quick-stock' && query.parameters.as_of === '2026-10-18',
        ),
    )
    .toBe(true);
  assert.deepEqual(errors, []);
});
test('FC reads the latest data without a date selector and retains explicit refresh', async (t) => {
  const { frame, calls, errors } = await mount(t, 'fc', 560);
  await expect(frame.getByLabel('读取时点')).toHaveCount(0);
  await expect(frame.getByRole('button', { name: /^选择日期：/ })).toHaveCount(0);
  const refresh = frame.getByRole('button', { name: '刷新', exact: true });
  await expect(refresh).toBeEnabled();
  await expect
    .poll(() => calls.some((query) => query.queryId === 'source.branch-stock-date'))
    .toBe(true);
  const before = calls.length;
  await refresh.click();
  await expect
    .poll(() => calls.slice(before).some((query) => query.queryId === 'source.branch-stock-date'))
    .toBe(true);
  assert.deepEqual(errors, []);
});
for (const [quantity, count, display] of [
  [1033547, 190, '103.35万件'],
  [0, 201, '0件'],
  [null, 0, '-'],
])
  test(`AQKC current unshipped card retains its scope and null/zero distinction: ${display}`, async (t) => {
    const { frame, errors, calls } = await mount(t, 'aqkc', 1280, (query, result) => {
      if (query.queryId === 'calendar.target_versions')
        result.rows = [{ month: '2026-10-01', inventory_version: '月初' }];
      if (['source.stock-date', 'source.health-date'].includes(query.queryId))
        result.rows[0].day = '2026-10-19';
      if (query.queryId === 'snapshot.page.current-orders')
        Object.assign(result.rows[0], {
          demand: quantity,
          allocated: 50,
          shortage: quantity === null ? null : 12,
        });
      if (query.queryId === 'page.dashboard-groups')
        Object.assign(result.rows[0], {
          ordered_valid: quantity,
          ordered_valid_count: count,
          allocated_valid: 50,
          allocated_valid_count: 201,
        });
      return result;
    });
    const card = frame
      .locator('article')
      .filter({ has: frame.getByText('当前订单', { exact: true }) });
    await expect(card.locator('strong')).toHaveText(display);
    if (quantity !== null) await expect(card).toContainText('50件');
    assert.doesNotMatch(await card.innerText(), /快照|范围|SKU/);
    await expect(card.locator('dl div').filter({ hasText: '缺货量' }).locator('dd')).toHaveText(
      quantity === null ? '-' : '12件',
    );
    await expect
      .poll(() => calls.filter((q) => q.queryId === 'page.inventory-groups').length)
      .toBe(1);
    assert.equal(calls.filter((q) => q.queryId === 'page.dashboard-groups').length, 1);
    assert.deepEqual(errors, []);
  });
test('dealer reuses original tabs, table and pagination while ten-row paging stays server-driven', async (t) => {
  const { frame, calls } = await mount(t, 'dealer', 1280);
  await frame.getByRole('tab', { name: 'SKU库存', exact: true }).click();
  await expect(frame.locator('tbody tr')).toHaveCount(10);
  const offset = () =>
    calls.filter((c) => c.queryId.startsWith('dealer.stock.detail')).at(-1)?.parameters.offset;
  assert.equal(offset(), 0);
  await expect(frame.getByRole('tablist')).toHaveCount(1);
  await expect(frame.getByRole('tab', { name: 'SKU库存', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(frame.locator('summary').filter({ hasText: '显示列' })).toHaveCount(0);
  assert.equal(
    await frame.locator('thead tr').evaluate((el) => Math.round(el.getBoundingClientRect().height)),
    38,
  );
  await expect(frame.getByRole('button', { name: '每页条数' })).toContainText('10 条/页');
  await frame.getByRole('button', { name: '下一页', exact: true }).click();
  await expect.poll(offset).toBe(10);
  assert.equal(
    calls.filter((c) => c.queryId.startsWith('dealer.stock.detail')).at(-1).parameters.page_size,
    10,
  );
});
test('APS budget uses full independent totals despite missing source values', async (t) => {
  const { frame, errors, calls } = await mount(t, 'apsplan', 1280, (query, result) => {
    if (query.queryId === 'page.budget-performance') {
      if (query.parameters.start_month !== '202610') result.rows = [];
      else
        Object.assign(result.rows[0], {
          source_basis: 'MONTHLY_BUDGET_UNTAXED_INCOME',
          month: '202610',
          actual: 350,
          budget: 500,
          records: 281915,
          invalid: 7798,
          budget_keys: 217790,
          income_keys: 64125,
          missing_budget_keys: 5257,
          missing_income_records: 2541,
          matched_keys: 59175,
          matched_budget: '283504525.0000',
          matched_income: '319689755.49',
          budget_date: '2026-10-20',
          source_date: '20261019',
          base: null,
          category: null,
          region: null,
          province: null,
          sales_group: null,
        });
    }
    return result;
  });
  await frame.getByRole('button', { name: '智能工作台', exact: true }).click();
  const card = frame.locator('[data-context-id="intelligent-metric-销售预算达成率"]');
  await expect(card).toContainText('70.00');
  assert.doesNotMatch(await card.innerText(), /匹配范围|仅作观察|已覆盖/);
  assert.equal(
    calls.filter(
      (query) =>
        query.queryId === 'page.budget-performance' && query.parameters.start_month === '202610',
    ).length,
    1,
  );
  assert.deepEqual(errors, []);
  if (process.env.AGENT_LAYOUT_EVIDENCE) {
    await mkdir(process.env.AGENT_LAYOUT_EVIDENCE, { recursive: true });
    await card.screenshot({
      path: process.env.AGENT_LAYOUT_EVIDENCE + '/aps-budget-matched-scope.png',
    });
  }
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  const overview = frame
    .locator('article.period-kpi-card')
    .filter({ has: frame.locator('.kpi-name > span').filter({ hasText: /^销售预算达成率$/ }) });
  await expect(overview.locator('.kpi-value strong')).toHaveText('70.00');
  assert.doesNotMatch(await overview.innerText(), /匹配范围|仅作观察|[-—]%/);
});
for (const [actual, valid, expected] of [
  [9809, 2694, '98.09'],
  [0, 2694, '0.00'],
  [null, 0, '-'],
])
  test(`APS production headline retains independent totals with missing values: ${expected}`, async (t) => {
    const { frame, errors } = await mount(t, 'apsplan', 1280, (query, result) => {
      if (/^(page|overview|drill\.organization|drill\.product)\.production$/.test(query.queryId)) {
        result.rows =
          query.parameters.start === '20261001'
            ? [
                {
                  ...result.rows[0],
                  base: '华东',
                  source_basis: 'MES_QUANTITY',
                  source_date: '20261019',
                  records: 2696,
                  invalid: 2696 - valid,
                  valid_records: valid,
                  planned: valid ? 10000 : null,
                  actual,
                  known_planned: valid ? 10000 : null,
                  known_actual: actual,
                },
              ]
            : [];
      }
      if (['page.demand-accuracy', 'overview.demand-accuracy'].includes(query.queryId))
        result.rows = [
          {
            ...result.rows[0],
            month: '202610',
            base: '华东',
            initial_plan: 100,
            adjusted_plan: 0,
            actual: 50,
            missing_actual: 0,
            invalid: 0,
            initial_deviation: 50,
            adjusted_deviation: 50,
          },
        ];
      return result;
    });
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    const card = frame
      .locator('article.period-kpi-card')
      .filter({ has: frame.locator('.kpi-name > span').filter({ hasText: /^日排产计划达成率$/ }) });
    await expect(card.locator('.kpi-value strong')).toHaveText(expected);
    assert.doesNotMatch(await card.innerText(), /有效范围|仅作观察/);
    assert.doesNotMatch(await card.locator('.kpi-comparison-grid').innerText(), /[-—]%/);
    const demand = frame
      .locator('article.period-kpi-card')
      .filter({ has: frame.locator('.kpi-name > span').filter({ hasText: /^需求预测达成率$/ }) });
    await expect(demand.locator('.kpi-value strong')).toHaveText('-');
    await expect(demand.locator('.kpi-value > span')).toHaveCount(0);
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
    await expect(card.locator('.kpi-value strong')).toHaveText(expected);
    assert.deepEqual(errors, []);
  });
for (const [quantity, demand, expected] of [
  [100, 10, '10.0'],
  [0, 10, '0.0'],
  [100, 0, '-'],
])
  test(`APS production shippable card uses order stock and preserves zero denominator: ${expected}`, async (t) => {
    const { frame, errors } = await mount(t, 'apsplan', 1280, async (query, result) => {
      if (query.queryId === orderStockQuery)
        return {
          ...result,
          rows: await orderStockPacket([{ base: '华东', category: '汤圆', quantity, demand }]),
        };
      if (
        [
          'overview.current-stock',
          'overview.stock',
          'overview.stock-with-date',
          'page.stock-overview',
          'drill.organization.stock',
          'drill.product.stock',
        ].includes(query.queryId)
      )
        Object.assign(result.rows[0], {
          records: 10,
          available: quantity,
          demand,
          invalid: 5,
          missing_demand: 5,
          covered_shippable_count: 5,
          covered_shippable_quantity: quantity,
          covered_shippable_demand: demand,
          source_date: '2026-10-19',
        });
      return result;
    });
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
    const card = frame
      .locator('article.period-kpi-card')
      .filter({ has: frame.locator('.kpi-name > span').filter({ hasText: /^可发货天数$/ }) });
    await expect(card.locator('.kpi-value strong')).toHaveText(expected);
    await expect(card.locator('.kpi-period-label')).toContainText('快照指标');
    assert.doesNotMatch(await card.locator('.achievement-status').innerText(), /同范围|仅作观察/);
    assert.doesNotMatch(await card.innerText(), /仅作观察/);
    if (!demand) await expect(card.locator('.kpi-value > span')).toHaveCount(0);
    assert.deepEqual(errors, []);
  });
test('FC current-order card preserves a verified zero independently of monthly quantities', async (t) => {
  const { frame, calls, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (query.queryId === 'orders.summary')
      Object.assign(result.rows[0], { ordered: 172005, shortage: 15675 });
    if (query.queryId === 'current-shortage.overview')
      Object.assign(result.rows[0], { demand: 0, allocated: 0, remaining: 0, shortage: 0 });
    return result;
  });
  const card = frame
    .locator('article.kpi-card')
    .filter({ has: frame.getByText('当前订单', { exact: true }) });
  await expect(card.locator('.kpi-value')).toHaveText('0件');
  await expect(card.locator('dt')).toHaveText(['缺货量', '分仓已占用']);
  await expect(card.locator('dd')).toHaveText(['0件', '0件']);
  assert.equal(calls.filter((q) => q.queryId === 'current-shortage.overview').length, 1);
  assert.deepEqual(errors, []);
});
for (const id of ['aqkc', 'qll', 'fc', 'apsplan'])
  test(`${id}: source diagnostics and extra source tabs stay outside the original business UI`, async (t) => {
    const { frame, calls, errors } = await mount(t, id, 1280);
    await expect(frame.locator('summary').filter({ hasText: '业务明细' })).toHaveCount(0);
    for (const title of [
      '基地实际发货',
      '客户计划分析来源',
      '基地产销日记录',
      '分仓运营与费用',
      '分仓库存与补货测算',
    ])
      await expect(frame.getByRole('button', { name: title, exact: true })).toHaveCount(0);
    assert.equal(
      calls.some((query) => query.queryId === 'base_shipments.detail'),
      false,
    );
    assert.deepEqual(errors, []);
  });

for (const deniedBudget of [false, true])
  test(`APS sales view keeps cards, list and analysis consistent with zero-fill; denied budget=${deniedBudget}`, async (t) => {
    const { frame, errors, calls } = await mountCurrentMonthly(
      t,
      'apsplan',
      1280,
      (query, result) => {
        if (
          ['page.budget-performance', 'drill.organization.sales-budget-groups'].includes(
            query.queryId,
          )
        ) {
          if (deniedBudget)
            return {
              failure: {
                reasonCode: 'RESOURCE_NOT_IN_DATASET',
                stage: 'BIND',
                message: 'budget resource not in dataset',
              },
            };
          result.rows =
            query.parameters.start_month === '202610'
              ? [
                  {
                    ...result.rows[0],
                    source_basis: 'MONTHLY_BUDGET_UNTAXED_INCOME',
                    month: '202610',
                    actual: 50,
                    budget: 100,
                    invalid: 2,
                    base: null,
                    category: null,
                    region: query.queryId.startsWith('drill.') ? '华北' : null,
                    province: null,
                    sales_group: null,
                  },
                ]
              : [];
        }
        if (/^(page|overview|drill\.organization)\.sales-accuracy(-groups)?$/.test(query.queryId)) {
          result.rows =
            query.parameters.start_month === '2026-10-01'
              ? [
                  {
                    ...result.rows[0],
                    month: '202610',
                    initial_plan: 100,
                    adjusted_plan: 100,
                    initial_deviation: 25,
                    adjusted_deviation: 25,
                    actual: 75,
                    shipped_qty: 75,
                    region: query.queryId.startsWith('drill.') ? '华北' : null,
                    invalid: 2,
                    missing_actual: 1,
                  },
                ]
              : [];
        }
        return result;
      },
    );
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '销售视角', exact: true }).click();
    const card = (name) =>
      frame.locator('article.period-kpi-card').filter({
        has: frame.locator('.kpi-name > span').filter({ hasText: new RegExp(`^${name}$`) }),
      });
    const row = (name) =>
      frame
        .locator('#overview-detail-list .overview-list-row')
        .filter({ has: frame.locator('strong').filter({ hasText: new RegExp(`^${name}$`) }) });
    await expect(card('销售提报准确率').locator('.kpi-value strong')).toHaveText('75.00');
    await expect(row('销售提报准确率')).toContainText('75.00%');
    assert.ok(
      calls.some(
        (query) =>
          query.queryId === 'overview.sales-accuracy' &&
          query.parameters.source_flag === '销售口径',
      ),
    );
    await expect(card('销售预算达成率').locator('.kpi-value strong')).toHaveText(
      deniedBudget ? '-' : '50.00',
    );
    await expect(row('销售预算达成率').locator('b')).toHaveText(deniedBudget ? '—' : '50.00%');
    const analysis = frame.locator('[data-context-id="summary"]');
    await expect(analysis.locator('.score strong')).toHaveText('1');
    await expect(analysis.locator('.score > span')).toHaveText(deniedBudget ? '/1' : '/2');
    assert.doesNotMatch(await analysis.innerText(), /尚无可核实/);
    if (deniedBudget) {
      await expect(card('销售预算达成率').locator('.achievement-status')).toHaveText('读取失败');
      await expect(row('销售预算达成率').locator('.status-neutral')).toHaveText('读取失败');
      const budgetCalls = calls.filter((query) => query.queryId === 'page.budget-performance');

      assert.ok(budgetCalls.length <= 2);
      assert.ok(budgetCalls.every((query) => query.parameters.start_month === '202610'));
    }
    assert.doesNotMatch(await frame.locator('#overview-detail-list').innerText(), /[-—]%/);
    assert.deepEqual(errors, []);
  });

test('APS cards and list share the fallback snapshot, latest monthly forecasts and annual budget gaps', async (t) => {
  const { frame, calls, errors } = await mount(t, 'apsplan', 760, (query, result) => {
    const { queryId, parameters } = query;
    if (queryId === 'overview.inventory-batch')
      Object.assign(result.rows[0], {
        batch_id: 'inventory_0930',
        stock_date: '2026-09-30',
      });
    if (queryId === 'source.stock-date')
      result.rows = [{ day: parameters.as_of === '2026-10-19' ? null : parameters.as_of }];
    if (queryId === 'source.previous-stock-date') result.rows = [{ day: '2026-09-30' }];
    if (/^(overview|page)\.(current-stock|stock|inventory|stock-overview)$/.test(queryId))
      Object.assign(result.rows[0], {
        inventory: 123400,
        target: 150000,
        missing_target: 0,
        source_date: parameters.stock_date,
      });
    if (/^overview\.(sales|demand)-accuracy$/.test(queryId)) {
      result.rows = [
        {
          ...result.rows[0],
          month: '202610',
          base: '华东',
          initial_plan: 100,
          adjusted_plan: 100,
          initial_deviation: 25,
          adjusted_deviation: 25,
          actual: queryId.includes('sales') ? 75 : 60,
        },
      ];
    }
    if (queryId === 'page.budget-performance' && parameters.start_month === '202601')
      result.rows = Array.from({ length: 10 }, (_, i) => ({
        ...result.rows[0],
        month: '2026' + String(i + 1).padStart(2, '0'),
        actual: i === 8 ? 0 : i === 9 ? null : 80,
        budget: i < 4 ? 0 : 100,
        source_basis: 'MONTHLY_BUDGET_UNTAXED_INCOME',
      }));
    return result;
  });
  const intelligentStock = frame.locator('[data-context-id="intelligent-metric-库存量"]');
  await expect(intelligentStock).toContainText('上一快照 · 截至2026-09-30');
  await expect(intelligentStock.locator('.kpi-value strong')).toHaveText('12.34');
  await expect(intelligentStock.locator('.kpi-foot')).toContainText('目标 15.00万件');
  await expect(intelligentStock.locator('.kpi-foot')).toContainText('差额 -2.66万件');
  await expect(frame.locator('[data-context-id="intelligent-daily-briefing"]')).toContainText(
    '沿用 2026-09-30 快照',
  );
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await frame.getByRole('tab', { name: '月度视角', exact: true }).click();
  const card = (name) =>
    frame.locator('article.period-kpi-card').filter({
      has: frame.locator('.kpi-name > span').filter({ hasText: new RegExp(`^${name}$`) }),
    });
  const row = (name) =>
    frame.locator('#overview-detail-list .overview-list-row').filter({
      has: frame.locator('strong').filter({ hasText: new RegExp(`^${name}$`) }),
    });
  for (const [name, amount, unit] of [
    ['库存量', '12.34', '万件'],
    ['销售提报达成率', '75.00', '%'],
    ['需求预测达成率', '60.00', '%'],
  ]) {
    await expect(card(name).locator('.kpi-value strong')).toHaveText(amount);
    await expect(row(name)).toContainText(amount + unit);
  }
  await expect(card('库存量')).toContainText('上一快照 · 截至2026-09-30');
  await expect(row('库存量')).toContainText('上一快照 · 截至2026-09-30');
  await expect(row('库存量')).toContainText('15.00万件');
  await expect(row('库存量')).toContainText('观察项');
  await expect(card('库存量')).toContainText('差额 -2.66万件');
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'overview.current-stock' &&
        parameters.summary_batch_id === 'inventory_0930' &&
        parameters.stock_month === '2026-09-01' &&
        parameters.stock_date === '2026-09-30' &&
        parameters.month === '2026-10-01' &&
        parameters.inventory_version === '纠偏',
    ),
  );
  await frame.getByRole('tab', { name: '年度视角', exact: true }).click();
  const gap = '缺有效预算月份：1月、2月、3月、4月';
  await expect(card('销售预算达成率')).toContainText(gap);
  await expect(row('销售预算达成率')).toContainText(gap);
  await expect(card('销售预算达成率').locator('.kpi-value strong')).toHaveText('64.00');
  await expect(row('销售预算达成率')).toContainText('64.00%');
  await expect(row('销售预算达成率')).toContainText('缺销售实绩月份：10月');
  const cardNote = card('销售预算达成率').getByText(gap);
  await expect(cardNote).toBeVisible();
  assert.ok(await cardNote.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
  assert.deepEqual(errors, []);
});

test('dealer original customer menu applies the new query scope and closes after selection', async (t) => {
  const { frame, calls, errors } = await mount(t, 'dealer', 1280);
  const menu = frame.locator('header details').first();
  await menu.locator('summary').click();
  await menu.getByRole('textbox', { name: '客户编码', exact: true }).fill('customer-A');
  await menu.getByRole('button', { name: '查询 / 刷新', exact: true }).click();
  await expect(menu.locator('summary')).toContainText('客户 customer-A');
  assert.equal(await menu.evaluate((el) => el.open), false);
  await expect
    .poll(() =>
      calls.some(
        (q) =>
          q.queryId.startsWith('dealer.stock.customer') && q.parameters.customer === 'customer-A',
      ),
    )
    .toBe(true);
  assert.deepEqual(errors, []);
});

test('QLL 品类逐层展开到基地和 SKU，初始不请求 SKU 明细', async (t) => {
  const { frame, errors, calls } = await mount(t, 'qll', 1280);
  await expect(frame.getByRole('button', { name: '汤圆', exact: true })).toBeVisible();
  assert.equal(
    calls.some((q) => q.parameters.level === 'sku'),
    false,
  );
  const leaf = await openCompanySku(frame);
  await expect(leaf.rows.first()).toContainText('sku-A-000 测试商品');
  assert.equal(
    calls.filter((q) => q.parameters.level === 'sku').at(-1).parameters.parent_organization,
    '华东',
  );
  assert.deepEqual(errors, []);
});

for (const id of ['qll', 'dealer'])
  test(`${id}: Chinese calendar stays inside narrow panes and only applies on refresh`, async (t) => {
    const { page, frame, calls, errors } = await mount(t, id, 390);
    const header = frame.locator('[data-business-toolbar]');
    const input = header.getByLabel('读取时点');
    const trigger = header.getByRole('button', { name: /^选择日期：/ });
    await expect(trigger).toBeVisible();
    await expect.poll(() => calls.length).toBeGreaterThan(2);
    await expect(frame.locator('main[aria-busy="true"]')).toHaveCount(0);
    const before = calls.length;
    await trigger.click();
    const calendar = frame.getByRole('dialog', { name: '选择日期', exact: true });
    await expect(calendar).toContainText('2026年10月');
    await expect(calendar.getByRole('button', { name: '今天', exact: true })).toBeVisible();
    await expect(calendar.getByRole('button', { name: '清空', exact: true })).toBeVisible();
    assert.doesNotMatch(await calendar.innerText(), /October|Clear|Today/);
    await expect(calendar.getByRole('button', { name: '下个月', exact: true })).toBeDisabled();
    await expect(
      calendar.getByRole('button', { name: '2026年10月21日', exact: true }),
    ).toBeDisabled();
    for (const width of [1280, 560, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await trigger.click();
      if (!(await calendar.isVisible())) await trigger.click();
      const box = await calendar.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, `calendar clipped at ${width}`);
    }
    await calendar.getByRole('button', { name: '2026年10月18日', exact: true }).click();
    await expect(input).toHaveValue('2026-10-18');
    await expect(calendar).toHaveCount(0);
    assert.equal(
      calls.slice(before).some((q) => q.parameters.as_of === '2026-10-18'),
      false,
      'choosing a date must not apply the draft',
    );
    await header
      .locator('[data-business-toolbar-actions]')
      .getByRole('button', { name: /刷新/ })
      .click();
    await expect
      .poll(() => calls.slice(before).some((q) => q.parameters.as_of === '2026-10-18'))
      .toBe(true);
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(calendar).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await calendar.getByRole('button', { name: '上个月', exact: true }).click();
    await expect(calendar).toContainText('2026年9月');
    await calendar.getByRole('button', { name: '今天', exact: true }).click();
    await expect(input).toHaveValue('2026-10-20');
    await trigger.click();
    await calendar.getByRole('button', { name: '清空', exact: true }).click();
    await expect(input).toHaveValue('');
    const clearedCalls = calls.length;
    await header
      .locator('[data-business-toolbar-actions]')
      .getByRole('button', { name: /刷新/ })
      .click();
    assert.equal(calls.length, clearedCalls, 'required empty date blocks refresh');
    await expect(calendar).toBeVisible();
    assert.deepEqual(errors, []);
  });

for (const id of ['aqkc', 'fc', 'qll', 'dealer'])
  test(`${id}: source warnings retain diagnostics without a partial-data banner`, async (t) => {
    const { frame, errors, diagnostics } = await mount(t, id, 1280);
    const root = frame.locator('#app');
    await expect(root).not.toBeEmpty();
    await root.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('gea-query-warning', {
          detail: { message: '缺少批次货龄与生产日期，无法计算完整货龄分桶和未来推演。' },
        }),
      ),
    );
    await expect
      .poll(() => diagnostics.some((message) => message.includes('缺少批次货龄')))
      .toBe(true);
    await expect(root).not.toContainText('缺少批次货龄与生产日期');
    await expect(root).not.toContainText('部分数据暂不可用');
    await expect(root).not.toContainText('缺失项不代表零值');
    assert.deepEqual(errors, []);
  });

test('FC cycle dialog applies one setting to its card and fresh ten-row pages', async (t) => {
  const { frame, calls, errors, page } = await mount(t, 'fc', 390, (query, result) => {
    if (['replenishment.summary', 'replenishment.overview'].includes(query.queryId))
      Object.assign(result.rows[0], {
        recommended_qty: 10 * (query.parameters.cycle_days + 3) - 20,
      });
    return result;
  });
  const trigger = frame.getByRole('button', { name: '补货周期配置', exact: true });
  const card = frame.locator('.kpi-card').filter({ hasText: '待补货量' });
  await expect(card.locator('.kpi-value')).toHaveText('80件');
  await expect(trigger).toContainText('7天（默认）');
  await trigger.click();
  const modal = frame.getByRole('dialog', { name: '补货周期配置', exact: true });
  const input = modal.getByRole('spinbutton', { name: '补货周期（天）', exact: true });
  await input.fill('14');
  await modal.getByRole('button', { name: '取消', exact: true }).click();
  await expect(trigger).toContainText('7天（默认）');
  await trigger.click();
  await input.fill('0');
  await modal.getByRole('button', { name: '应用', exact: true }).click();
  await expect(modal).toBeVisible();
  await expect(trigger).toContainText('7天（默认）');
  await input.fill('14');
  const before = calls.length;
  await modal.getByRole('button', { name: '应用', exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(trigger).toContainText('14天');
  await expect(card.locator('.kpi-value')).toHaveText('150件');
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await expect
    .poll(() =>
      calls
        .slice(before)
        .some(
          (query) =>
            query.queryId === 'replenishment.detail.atomic' &&
            query.parameters.cycle_days === 14 &&
            query.parameters.page_size === 10 &&
            query.parameters.offset === 0,
        ),
    )
    .toBe(true);
  await frame.getByRole('button', { name: '运营管理', exact: true }).click();
  await trigger.click();
  await modal.getByRole('button', { name: '恢复默认', exact: true }).click();
  await expect(input).toHaveValue('7');
  await modal.getByRole('button', { name: '应用', exact: true }).click();
  await expect(card.locator('.kpi-value')).toHaveText('80件');
  await page.setViewportSize({ width: 320, height: 900 });
  await trigger.click();
  const box = await modal.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('APS intelligent core cards use one compact row on desktop and adapt to split panes', async (t) => {
  const { page, frame, errors } = await mount(t, 'apsplan', 922);
  const grid = frame.locator('.intelligent-core-metric-group .scope-kpi-count-4');
  await expect(grid.locator('.period-kpi-card')).toHaveCount(4);
  for (const [width, columns] of [
    [1280, 4],
    [922, 4],
    [800, 4],
    [768, 4],
    [560, 2],
    [480, 2],
    [390, 1],
    [320, 1],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await grid.evaluate((el) => ({
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      viewport: innerWidth,
      scroll: document.documentElement.scrollWidth,
      cards: [...el.children].map((card) => {
        const r = card.getBoundingClientRect();
        return {
          top: r.top,
          left: r.left,
          right: r.right,
          height: r.height,
          width: r.width,
          scroll: card.scrollWidth,
        };
      }),
    }));
    assert.equal(layout.columns, columns, `column count at ${width}`);
    assert.ok(layout.scroll <= layout.viewport + 2, `page overflow at ${width}`);
    assert.ok(
      layout.cards.every(
        (card) => card.left >= 0 && card.right <= width + 1 && card.scroll <= card.width + 2,
      ),
      `card content clips at ${width}`,
    );
    if (columns === 4) {
      assert.equal(new Set(layout.cards.map((card) => Math.round(card.top))).size, 1);
      assert.ok(
        layout.cards.every((card) => card.height <= 210),
        'core cards must be compact',
      );
    }
    if (process.env.AGENT_COMPACT_EVIDENCE) {
      await mkdir(process.env.AGENT_COMPACT_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.AGENT_COMPACT_EVIDENCE}/aps-${width}.png` });
    }
  }
  assert.deepEqual(errors, []);
});

test('QLL overview fits five compact cards in a wide row and adapts without clipping', async (t) => {
  const { page, frame, errors } = await mount(t, 'qll', 922);
  const grid = frame.locator('[data-overview-cards="qll"]');
  await expect(grid.getByRole('button')).toHaveCount(5);
  await expect(grid.locator('dl:visible')).toHaveCount(5);
  await expect(grid.locator('dl').first().locator('dt')).toHaveText(['基地库存', '分仓当前库存']);
  assert.deepEqual(
    await grid
      .locator('dl')
      .evaluateAll((items) => items.map((item) => item.querySelectorAll('dt').length)),
    [2, 2, 2, 2, 2],
  );
  for (const [width, columns] of [
    [1280, 5],
    [1000, 5],
    [922, 5],
    [880, 5],
    [800, 5],
    [768, 3],
    [640, 3],
    [560, 3],
    [480, 2],
    [400, 2],
    [390, 2],
    [320, 1],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await grid.evaluate((el) => ({
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      scroll: document.documentElement.scrollWidth,
      cards: [...el.children].map((card) => {
        const r = card.getBoundingClientRect();
        return {
          top: r.top,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          scroll: card.scrollWidth,
        };
      }),
    }));
    assert.equal(layout.columns, columns, `QLL column count at ${width}`);
    assert.ok(layout.scroll <= width + 2, `QLL page overflow at ${width}`);
    assert.ok(
      layout.cards.every(
        (card) => card.left >= 0 && card.right <= width + 1 && card.scroll <= card.width + 2,
      ),
      `QLL card clips at ${width}`,
    );
    assert.ok(
      layout.cards.every((card) => Math.abs(card.height - layout.cards[0].height) < 1),
      `QLL cards too tall at ${width}`,
    );
    if (columns === 5)
      assert.equal(new Set(layout.cards.map((card) => Math.round(card.top))).size, 1);
    if (process.env.AGENT_COMPACT_EVIDENCE) {
      await mkdir(process.env.AGENT_COMPACT_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.AGENT_COMPACT_EVIDENCE}/qll-${width}.png` });
    }
  }
  assert.deepEqual(errors, []);
});

test('AQKC overview fits five compact cards in a wide row and adapts without clipping', async (t) => {
  const { page, frame, errors } = await mount(t, 'aqkc', 922, (query, result) => {
    if (query.queryId === 'calendar.target_versions')
      return {
        ...result,
        rows: [{ month: '2026-10-01', inventory_version: '月初', source_rows: 1 }],
      };
    if (['page.dashboard-groups', 'page.inventory-groups'].includes(query.queryId))
      return {
        ...result,
        rows: [
          {
            ...result.rows[0],
            base: '华东',
            category: '汤圆',
            row_count: 7101,
            inventory: 4397000,
            inventory_count: 7101,
            target: 1499.36,
            target_count: 2125,
            gap: 4259600,
            gap_count: 2125,
          },
        ],
      };
    return result;
  });
  const grid = frame.locator('[data-overview-cards="aqkc"]');
  await expect(grid.locator('article')).toHaveCount(5);
  const basis = grid
    .locator('article')
    .filter({ has: frame.getByText('当前库存', { exact: true }) })
    .locator('details');
  await expect(basis.locator('p')).not.toBeVisible();
  await basis.locator('summary').click();
  await expect(basis.locator('p')).toBeVisible();
  await expect(basis).toContainText('月初');
  await expect(basis).toContainText('目标覆盖');
  await expect(basis).toContainText('2125/7101');
  await expect(basis).toContainText('库存差额为当前库存合计减目标库存合计，包含零值');
  await expect(grid.locator('article').first()).toContainText('1,499件');
  await expect(grid.locator('article').first()).toContainText('439.55万件');
  if (process.env.AGENT_COMPACT_EVIDENCE) {
    await mkdir(process.env.AGENT_COMPACT_EVIDENCE, { recursive: true });
    await page.screenshot({ path: `${process.env.AGENT_COMPACT_EVIDENCE}/aqkc-basis-open.png` });
  }
  await basis.locator('summary').click();
  await page.mouse.move(0, 0);
  await expect
    .poll(() =>
      grid
        .locator('article')
        .first()
        .evaluate((el) => getComputedStyle(el).transform),
    )
    .toBe('none');
  for (const [width, columns] of [
    [1280, 5],
    [1000, 5],
    [922, 5],
    [880, 5],
    [800, 5],
    [768, 3],
    [640, 3],
    [560, 3],
    [480, 2],
    [400, 2],
    [390, 2],
    [320, 1],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await grid.evaluate((el) => ({
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      scroll: document.documentElement.scrollWidth,
      cards: [...el.children].map((card) => {
        const r = card.getBoundingClientRect();
        return {
          top: r.top,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          scroll: card.scrollWidth,
        };
      }),
    }));
    assert.equal(layout.columns, columns, `AQKC column count at ${width}`);
    assert.ok(layout.scroll <= width + 2, `AQKC page overflow at ${width}`);
    assert.ok(
      layout.cards.every(
        (card) => card.left >= 0 && card.right <= width + 1 && card.scroll <= card.width + 2,
      ),
      `AQKC card clips at ${width}`,
    );
    assert.ok(
      layout.cards.every((card) => Math.abs(card.height - layout.cards[0].height) < 1),
      `AQKC cards too tall at ${width}`,
    );
    if (columns === 5)
      assert.equal(new Set(layout.cards.map((card) => Math.round(card.top))).size, 1);
    if (process.env.AGENT_COMPACT_EVIDENCE) {
      await mkdir(process.env.AGENT_COMPACT_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.AGENT_COMPACT_EVIDENCE}/aqkc-${width}.png` });
    }
  }
  assert.deepEqual(errors, []);
});

function fcWorkflowRows(query, result) {
  const detail =
    /^(?:replenishment(?:-confirmation)?\.detail|branch-plan\.detail|transfer_plan\.(?:detail|template))(?:\.atomic)?$/.test(
      query.queryId,
    );
  const values = (index) => ({
    warehouse_code: '001',
    warehouse_name: '上海分仓',
    sku: `sku-A-${String(index).padStart(3, '0')}`,
    material_name: '测试商品',
    page_scope_total: 21,
    page_row_present: 1,
    total: 21,
    row_count: 21,
    inventory_qty: 25,
    available_qty: 20,
    open_transfer_reported_qty: 0,
    recommended_qty: query.queryId.endsWith('.summary') ? 105 : 5,
    month_out_plan: 31,
    period_current_out: 31,
    period_next_out: 31,
    period_current_transfer: 62,
    period_next_transfer: 62,
    period_current_source: '分仓同步表',
    period_next_source: '分仓同步表',
    period_plan_status: '已同步',
    source_rows: 1,
    current_order_remaining: 0,
    calculation_order_remaining: 0,
    warehouse_month_transfer_plan: 62,
    plan_month: '2026-10-01',
    month_ship_positive: 10,
    forecast_turnover_days: 20,
    calculation_daily: 1,
    day: query.parameters.as_of ?? '2026-10-19',
  });
  const source =
    result.rows[0] ?? Object.fromEntries(result.returnedColumns.map((column) => [column, null]));
  const rows = detail
    ? Array.from(
        { length: Math.min(query.parameters.page_size, 21 - query.parameters.offset) },
        (_, index) => {
          const known = values(query.parameters.offset + index);
          return Object.fromEntries(
            Object.entries(source).map(([key, value]) => [
              key,
              Object.hasOwn(known, key) ? known[key] : value,
            ]),
          );
        },
      )
    : result.rows.map((row) => {
        const known = values(0);
        return Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            Object.hasOwn(known, key) ? known[key] : value,
          ]),
        );
      });
  return { ...result, rows };
}

test('FC replenishment loading preserves headers and animates only the table body', async (t) => {
  const { frame } = await mount(t, 'fc', 1280, (query, result) => {
    if (query.queryId === 'replenishment.detail.atomic') return new Promise(() => {});
    return fcWorkflowRows(query, result);
  });
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const loading = frame.getByRole('status', { name: '补货确认加载中' });
  await expect(loading).toBeVisible();
  const table = loading.locator('xpath=ancestor::table[1]');
  await expect(table.locator('thead')).toBeVisible();
  await expect(table.locator('tbody tr[aria-hidden=true]:has([data-skeleton-bar])')).toHaveCount(3);
  await expect(table.locator('tbody [role=status]')).toHaveCount(1);
});

test('FC restored quantity draft survives server paging and submits a real workbook', async (t) => {
  const { frame, page, calls, errors } = await mount(t, 'fc', 1280, fcWorkflowRows);
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const list = frame.getByRole('region', { name: '补货确认', exact: true });
  await expect(list.locator('tbody tr')).toHaveCount(10);
  assert.equal(
    calls.find((query) => query.queryId === 'replenishment.detail.atomic').parameters.page_size,
    10,
  );
  await list.getByRole('spinbutton', { name: 'sku-A-000实际补货量', exact: true }).fill('13');
  const reason = list.getByRole('textbox', { name: 'sku-A-000调整原因', exact: true });
  await reason.focus();
  await expect(reason).toHaveCSS('outline-style', 'none');
  await reason.fill('补充订单');
  await list.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(
    list.getByRole('spinbutton', { name: 'sku-A-010实际补货量', exact: true }),
  ).toBeVisible();
  assert.ok(
    calls.some(
      (query) => query.queryId === 'replenishment.detail.atomic' && query.parameters.offset === 10,
    ),
  );
  await list.getByRole('button', { name: '上一页', exact: true }).click();
  await expect(
    list.getByRole('spinbutton', { name: 'sku-A-000实际补货量', exact: true }),
  ).toHaveValue('13');
  await list.getByRole('button', { name: '草稿（1）', exact: true }).click();
  const draft = frame.getByRole('dialog', { name: '补货草稿', exact: true });
  await expect(draft.getByRole('spinbutton')).toHaveValue('13');
  await draft.getByRole('button', { name: '取消', exact: true }).click();
  await list.getByRole('button', { name: '提交', exact: true }).click();
  const confirmation = frame.getByRole('dialog', { name: '确认补货订单', exact: true });
  await expect(confirmation.getByLabel('导出补货分仓')).toHaveValue('001');
  await expect(confirmation).toContainText('21个SKU');
  const fields = confirmation.locator('.fc-dms-fields');
  await expect(fields).toHaveCSS('display', 'grid');
  await expect(fields.getByLabel('收货地址编码')).toHaveCSS('height', '36px');
  await expect(confirmation.locator('.fc-workflow-actions')).toHaveCSS('border-top-style', 'solid');
  const downloaded = page.waitForEvent('download');
  await confirmation.getByRole('button', { name: '仅导出Excel', exact: true }).click();
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /DMS补货.*\.xlsx$/);
  const { unzipWorkbook } =
    await import('../business/inventory-fc/source/inventory-light-plugins/src/dsh-ui/workbook.ts');
  const content = await unzipWorkbook(new Uint8Array(await readFile(await file.path())).buffer);
  const sheet = new TextDecoder().decode(content.get('xl/worksheets/sheet1.xml'));
  assert.equal((sheet.match(/<row /g) ?? []).length, 22);
  assert.match(sheet, /商品编码/);
  assert.match(sheet, /数量/);
  assert.doesNotMatch(sheet, /分仓编码/);
  assert.match(sheet, /<v>13<\/v>/);
  await expect(list.getByRole('button', { name: '草稿（0）', exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test('FC restores real plan template, validates warehouse scope and applies an import trial', async (t) => {
  const { frame, page, errors, calls } = await mount(t, 'fc', 1280, (query, result) => {
    const scoped = fcWorkflowRows(query, result);
    if (query.queryId === 'replenishment.detail.atomic')
      for (const row of scoped.rows) row.current_order_shortage = 0;
    return scoped;
  });
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await frame.getByRole('button', { name: '分仓计划', exact: true }).click();
  const list = frame.getByRole('region', { name: '分仓计划', exact: true });
  await expect(list.locator('tbody tr')).toHaveCount(10);
  await list.getByRole('button', { name: '下载模板', exact: true }).click();
  const template = frame.getByRole('dialog', { name: '下载分仓计划模板', exact: true });
  await template.getByRole('button', { name: '模板计划月份', exact: true }).click();
  await template.getByRole('option', { name: '2026年10月', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await template.getByRole('button', { name: '下载模板', exact: true }).click();
  const file = await downloaded;
  const { workbookBytes, unzipWorkbook } =
    await import('../business/inventory-fc/source/inventory-light-plugins/src/dsh-ui/workbook.ts');
  const content = await unzipWorkbook(new Uint8Array(await readFile(await file.path())).buffer);
  const sheet = new TextDecoder().decode(content.get('xl/worksheets/sheet1.xml'));
  assert.ok(
    calls.some(
      (call) =>
        call.queryId === 'transfer_plan.template.atomic' && call.parameters.page_size === 200,
    ),
  );
  assert.match(sheet, /仓库编号/);
  assert.match(sheet, />001</, 'warehouse leading zeros must survive the template');
  assert.equal(
    (sheet.match(/<row /g) ?? []).length,
    22,
    'download must include all 21 filtered rows',
  );
  const headers = [
    '仓库编号',
    '仓库名称',
    '月份',
    'SKU编码',
    '产品名称',
    '本月出货计划',
    '本月调拨计划',
  ];
  const upload = list.getByLabel('导入分仓计划Excel');
  await upload.setInputFiles({
    name: '错误分仓.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(
      workbookBytes([headers, ['999', '未知仓', '2026-10', 'sku-A-000', '测试商品', 310, 620]]),
    ),
  });
  const preview = frame.getByRole('dialog', { name: 'Excel 导入校验与预览', exact: true });
  await expect(preview.getByRole('alert')).toContainText('不在当前有权限的分仓计划范围内');
  await expect(preview.getByRole('button', { name: '确认导入并重算', exact: true })).toBeDisabled();
  await preview.getByRole('button', { name: '取消', exact: true }).click();
  await upload.setInputFiles({
    name: '分仓计划.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(
      workbookBytes([headers, ['001', '上海分仓', '2026-10', 'sku-A-000', '测试商品', 310, 620]]),
    ),
  });
  await expect(preview).toContainText('310');
  await preview.getByRole('button', { name: '确认导入并重算', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(list.locator('tbody tr').first()).toContainText('310');
  await expect(list.locator('tbody tr').first()).toContainText('620');
  const picker = frame.getByRole('button', { name: '选择分仓' });
  await picker.click();
  await frame.getByRole('option', { name: /上海分仓/ }).click();
  await page.keyboard.press('Escape');
  await frame.getByRole('button', { name: '运营管理', exact: true }).click();
  const card = frame
    .locator('[data-overview-cards="fc"] article')
    .filter({ has: frame.getByText('待补货量', { exact: true }) });
  await expect(card.locator('.kpi-value')).toHaveText('75件');
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await frame.getByRole('button', { name: '补货确认', exact: true }).click();
  await expect(
    frame.getByRole('spinbutton', { name: 'sku-A-000实际补货量', exact: true }),
  ).toHaveValue('75');
  await frame.getByRole('checkbox', { name: '需补货', exact: true }).uncheck();
  await expect(
    frame.getByRole('spinbutton', { name: 'sku-A-001实际补货量', exact: true }),
  ).toBeEditable();
  assert.deepEqual(errors, []);
});

test('FC overview fits five compact cards in a wide row and adapts without clipping', async (t) => {
  const { page, frame, errors } = await mount(t, 'fc', 922, fcWorkflowRows);
  const grid = frame.locator('[data-overview-cards="fc"]');
  await expect(grid.locator('article')).toHaveCount(5);
  const stock = grid.locator('article').first();
  await expect(stock.locator('dl')).toBeVisible();
  await stock.locator('summary').press('Enter');
  await expect(stock.locator('dl')).toBeHidden();
  await stock.locator('summary').press('Enter');
  for (const [width, columns] of [
    [1280, 5],
    [1000, 5],
    [922, 5],
    [880, 5],
    [800, 3],
    [768, 3],
    [640, 3],
    [560, 2],
    [480, 2],
    [400, 2],
    [390, 2],
    [320, 1],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await grid.evaluate((el) => ({
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      scroll: document.documentElement.scrollWidth,
      cards: [...el.children].map((card) => {
        const r = card.getBoundingClientRect();
        return {
          top: r.top,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          scroll: card.scrollWidth,
        };
      }),
    }));
    assert.equal(layout.columns, columns, `FC column count at ${width}`);
    assert.ok(layout.scroll <= width + 2, `FC page overflow at ${width}`);
    assert.ok(
      layout.cards.every(
        (card) => card.left >= 0 && card.right <= width + 1 && card.scroll <= card.width + 2,
      ),
      `FC card clips at ${width}`,
    );
    assert.ok(
      layout.cards.every((card) =>
        layout.cards
          .filter((other) => Math.abs(other.top - card.top) < 1)
          .every((other) => Math.abs(other.height - card.height) < 1),
      ),
      `FC card heights differ at ${width}: ${layout.cards.map((card) => card.height).join(', ')}`,
    );
    if (width === 1280) {
      const toolbar = await frame.locator('[data-business-toolbar]').boundingBox();
      const insight = frame.getByRole('region', { name: 'AI 洞察', exact: true });
      const strip = await insight.boundingBox();
      const card = layout.cards[0];
      assert.ok(card.height >= 128 && card.top - toolbar.y - toolbar.height >= 18);
      assert.ok(strip.height >= 60 && strip.y - card.top - card.height >= 18);
      assert.ok(Math.abs(strip.x - card.left) <= 1);
      const rootSize = await grid.evaluate((el) =>
        parseFloat(getComputedStyle(el.ownerDocument.documentElement).fontSize),
      );
      const mainSize = await stock
        .locator('.kpi-value')
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      assert.ok(
        Math.abs(mainSize - rootSize * 2.333) < 0.1,
        'primary value follows the configured text scale',
      );
      assert.ok(
        await stock
          .locator('.kpi-value small')
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize) >= 12),
      );
      const answer = insight.locator('summary');
      await answer.press('Enter');
      await expect(insight.locator('details')).toHaveAttribute('open', '');
      await answer.press('Enter');
    }
    if (columns === 5)
      assert.equal(new Set(layout.cards.map((card) => Math.round(card.top))).size, 1);
    if (process.env.AGENT_COMPACT_EVIDENCE) {
      await mkdir(process.env.AGENT_COMPACT_EVIDENCE, { recursive: true });
      await page.screenshot({ path: `${process.env.AGENT_COMPACT_EVIDENCE}/fc-${width}.png` });
    }
  }
  assert.deepEqual(errors, []);
});

test('FC refused export reads never download a partial file or retry authorization', async (t) => {
  let rejectExport = false;
  let denied = 0;
  const { frame, page, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (rejectExport && query.queryId === 'replenishment.detail.atomic') {
      denied++;
      return { failure: { reasonCode: 'NO_RETURN_COLUMN_ALLOWED', message: '当前无导出字段权限' } };
    }
    return fcWorkflowRows(query, result);
  });
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  let downloads = 0;
  page.on('download', () => downloads++);
  const list = frame.getByRole('region', { name: '补货确认', exact: true });
  await expect(list.locator('tbody tr')).toHaveCount(10);
  rejectExport = true;
  await list.getByRole('button', { name: 'CSV', exact: true }).click();
  await expect(frame.locator('.fc-workflow-notice')).toContainText('当前无导出字段权限');
  assert.equal(downloads, 0);
  assert.equal(denied, 1);
  assert.deepEqual(errors, []);
});

test('FC DMS export keeps warehouses separate and preserves another warehouse draft', async (t) => {
  const { frame, page, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (query.queryId === 'branch-warehouse.directory.count')
      return { ...result, rows: [{ total: 2 }] };
    if (query.queryId === 'branch-warehouse.directory')
      return {
        ...result,
        rows: [
          { warehouse_code: '001', warehouse_name: '上海分仓', base: '华东' },
          { warehouse_code: '002', warehouse_name: '北京分仓', base: '华东' },
        ],
      };
    const secondWarehouse = query.parameters.warehouse_code === '002';
    const scopedQuery =
      secondWarehouse && /^replenishment(?:-confirmation)?\.detail/.test(query.queryId)
        ? { ...query, parameters: { ...query.parameters, offset: query.parameters.offset + 10 } }
        : query;
    const value = fcWorkflowRows(scopedQuery, result);
    if (/^replenishment(?:-confirmation)?\.detail/.test(query.queryId))
      value.rows = value.rows.map((row) => {
        const second = Number(String(row.sku).slice(-3)) >= 10;
        return {
          ...row,
          warehouse_code: second ? '002' : '001',
          warehouse_name: second ? '北京分仓' : '上海分仓',
        };
      });
    if (
      /^replenishment(?:-confirmation)?\.detail/.test(query.queryId) &&
      query.parameters.warehouse_code
    ) {
      const total = query.parameters.warehouse_code === '001' ? 10 : 11;
      value.rows = value.rows
        .filter((row) => row.warehouse_code === query.parameters.warehouse_code)
        .map((row) => ({ ...row, page_scope_total: total, total, row_count: total }));
    }
    return value;
  });
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const list = frame.getByRole('region', { name: '补货确认', exact: true });
  await expect(list.locator('tbody tr')).toHaveCount(10);
  await list.getByRole('spinbutton', { name: 'sku-A-000实际补货量', exact: true }).fill('13');
  const warehouses = frame.getByRole('navigation', { name: '操作分仓' });
  await warehouses.getByRole('button', { name: /北京分仓/ }).click();
  await list.getByRole('spinbutton', { name: 'sku-A-010实际补货量', exact: true }).fill('17');
  await warehouses.getByRole('button', { name: /上海分仓/ }).click();
  await expect(
    list.getByRole('spinbutton', { name: 'sku-A-000实际补货量', exact: true }),
  ).toHaveValue('13');
  await list.getByRole('button', { name: '提交', exact: true }).click();
  const confirmation = frame.getByRole('dialog', { name: '确认补货订单', exact: true });
  await expect(confirmation.getByLabel('导出补货分仓')).toHaveValue('001');
  await expect(confirmation.getByLabel('导出补货分仓').locator('option')).toHaveText([
    '请选择分仓',
    '上海分仓（001）',
  ]);
  await expect(confirmation).toContainText('10个SKU');
  const downloaded = page.waitForEvent('download');
  await confirmation.getByRole('button', { name: '仅导出Excel', exact: true }).click();
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /DMS补货-上海分仓/);
  const { unzipWorkbook } =
    await import('../business/inventory-fc/source/inventory-light-plugins/src/dsh-ui/workbook.ts');
  const content = await unzipWorkbook(new Uint8Array(await readFile(await file.path())).buffer);
  const sheet = new TextDecoder().decode(content.get('xl/worksheets/sheet1.xml'));
  assert.equal((sheet.match(/<row /g) ?? []).length, 11);
  assert.doesNotMatch(sheet, /sku-A-010/);
  await warehouses.getByRole('button', { name: /北京分仓/ }).click();
  await expect(list.getByRole('button', { name: '草稿（1）', exact: true })).toBeVisible();
  await list.getByRole('button', { name: '草稿（1）', exact: true }).click();
  await expect(
    frame.getByRole('dialog', { name: '补货草稿', exact: true }).getByRole('spinbutton'),
  ).toHaveValue('17');
  assert.deepEqual(errors, []);
});

test('FC list filters align compact white controls, retain actions and adapt to narrow panes', async (t) => {
  const { page, frame, calls, errors } = await mount(t, 'fc', 1280, fcWorkflowRows);
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const toolbar = frame.locator('[data-business-filters="fc"]');
  await expect(toolbar).toBeVisible();
  for (const tab of ['补货确认', '分仓计划']) {
    await frame.getByRole('button', { name: tab, exact: true }).first().click();
    for (const width of [1280, 922, 768, 560, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await toolbar.evaluate((el) => {
        const box = (node) => {
          const r = node.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            height: r.height,
            background: getComputedStyle(node).backgroundColor,
          };
        };
        return {
          controls: [
            ...el.querySelectorAll(
              ':scope > .fc-search-control, :scope > button, :scope > details > summary',
            ),
          ].map(box),
          fields: [...el.querySelectorAll(':scope > .fc-search-control')].map(box),
          toolbar: box(el),
          scroll: document.documentElement.scrollWidth,
        };
      });
      assert.ok(layout.fields.length > 0, 'search fields are present');
      assert.ok(layout.scroll <= width + 2, `${tab}: horizontal overflow at ${width}`);
      assert.ok(
        layout.controls.every((control) => Math.abs(control.height - 36) <= 1),
        `${tab}: unequal control heights at ${width}: ${JSON.stringify(layout.controls)}`,
      );
      assert.ok(
        layout.controls.every((control) => control.left >= 0 && control.right <= width + 1),
        `${tab}: filter/action clips at ${width}`,
      );
      assert.ok(
        layout.fields.every((control) => control.background === 'rgb(255, 255, 255)'),
        'inputs use a white surface',
      );
      if (width >= 1280) {
        assert.ok(
          layout.controls.every((control) => Math.abs(control.top - layout.controls[0].top) <= 1),
          'desktop filters and column settings remain on the same row',
        );
        assert.ok(
          layout.fields.every(
            (control) =>
              control.right - control.left >= 80 && control.right - control.left <= width / 2,
          ),
          `desktop fields shrink while keeping usable input width: ${JSON.stringify(layout.fields)}`,
        );
      }
      const columns = toolbar.locator('summary[aria-label="列设置"]');
      await columns.click();
      const menu = await toolbar.locator('details > div').boundingBox();
      assert.ok(
        menu && menu.x >= 0 && menu.x + menu.width <= width + 1,
        `column menu clips at ${width}`,
      );
      await columns.click();
      if (process.env.AGENT_FILTER_EVIDENCE && tab === '补货确认') {
        await mkdir(process.env.AGENT_FILTER_EVIDENCE, { recursive: true });
        await toolbar.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${process.env.AGENT_FILTER_EVIDENCE}/fc-filters-${width}.png`,
        });
      }
    }
  }
  await frame.getByRole('button', { name: '补货确认', exact: true }).click();
  await expect(
    frame.getByRole('region', { name: '补货确认', exact: true }).locator('tbody tr'),
  ).toHaveCount(10);
  const before = calls.length;
  await toolbar.getByRole('searchbox', { name: 'SKU／产品名称', exact: true }).fill('sku-A-000');
  assert.equal(calls.length, before, 'typing does not query');
  await toolbar.getByRole('button', { name: '查询', exact: true }).click();
  await expect
    .poll(() =>
      calls.some(
        (query) =>
          query.queryId === 'replenishment.detail.atomic' &&
          query.parameters.warehouse_code === '001' &&
          query.parameters.search_pattern === '%sku-A-000%',
      ),
    )
    .toBe(true);
  await expect(toolbar.getByRole('button', { name: '草稿（0）', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: '提交', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'CSV', exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

for (const [inventory, inTransit, stockDays] of [
  [12060, 2412, 18],
  [0, 0, 0],
  [null, null, null],
])
  test(`QLL channel switch exposes customer summary and ten-row customer paging: ${inventory}`, async (t) => {
    const { page, frame, calls, errors } = await mount(t, 'qll', 1280, (query, result) => {
      if (query.queryId === 'dealer.stock.summary')
        Object.assign(result.rows[0], {
          inventory,
          in_transit: inTransit,
          cover_days: stockDays,
          onhand_days: stockDays,
          onhand_cover_inventory: inventory,
          onhand_cover_sales30:
            stockDays === null ? null : stockDays > 0 ? (inventory * 30) / stockDays : 0,
          valid_onhand_cover: stockDays === null ? 0 : 1,
          total_inventory: inventory === null || inTransit === null ? null : inventory + inTransit,
          cover_inventory: inventory === null || inTransit === null ? null : inventory + inTransit,
          cover_sales30:
            stockDays === null
              ? null
              : stockDays > 0
                ? ((inventory + inTransit) * 30) / stockDays
                : 0,
          valid_cover: stockDays === null ? 0 : 1,
        });
      return result;
    });
    const grid = frame.locator('[data-overview-cards="qll"]');
    const stock = grid
      .getByRole('button')
      .filter({ has: frame.getByText('当前库存', { exact: true }) });
    const turnover = grid
      .getByRole('button')
      .filter({ has: frame.getByText('库存周转', { exact: true }) });
    await expect(stock.getByText('客户在仓', { exact: true })).toHaveCount(0);
    await expect(stock).toContainText('5,580');
    assert.equal(
      calls.filter((q) => q.queryId === 'dealer.stock.summary').length,
      0,
      'disabled channel does not load the customer summary',
    );
    await frame.getByRole('checkbox', { name: '含渠道', exact: true }).check();
    await expect
      .poll(() => calls.filter((q) => q.queryId === 'dealer.stock.summary').length)
      .toBe(1);
    const summaryReads = 1;
    const value = (card, label) =>
      card
        .locator('dl > div')
        .filter({ has: frame.getByText(label, { exact: true }) })
        .locator('dd');
    await expect(value(stock, '客户在仓')).toHaveText(
      inventory === null ? '-' : inventory === 0 ? '0箱' : '1.21万箱',
    );
    await expect(value(stock, '客户在途')).toHaveText(
      inTransit === null ? '-' : inTransit === 0 ? '0箱' : '2,412箱',
    );
    await expect(value(turnover, '客户库存支撑')).toHaveText(
      stockDays === null ? '-' : stockDays === 0 ? '0.00天' : '18.00天',
    );
    await expect(stock.locator('strong').last()).toHaveText('1.12万件');
    const customerLayer = await openCompanySku(frame, '渠道', '河南省区');
    await expect(customerLayer.rows).toHaveCount(10);
    await expect(customerLayer.rows.first()).toContainText('测试商品');
    const before = calls.length;
    await customerLayer.pager.getByRole('button', { name: '下一页', exact: true }).click();
    await expect
      .poll(() =>
        calls
          .slice(before)
          .some(
            (q) =>
              q.queryId === 'category-tree.customer' &&
              q.parameters.level === 'sku' &&
              q.parameters.offset === 10 &&
              q.parameters.page_size === 11,
          ),
      )
      .toBe(true);
    assert.equal(
      calls.filter((q) => q.queryId === 'dealer.stock.summary').length,
      summaryReads,
      'customer pagination reuses the loaded SQL summary',
    );
    for (const width of [1280, 560, 480, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await grid.evaluate((el) => ({
        viewport: innerWidth,
        scroll: document.documentElement.scrollWidth,
        cards: [...el.children].map((card) => ({
          width: card.clientWidth,
          scroll: card.scrollWidth,
          height: card.getBoundingClientRect().height,
        })),
      }));
      assert.ok(layout.scroll <= layout.viewport + 2, `channel page overflow at ${width}`);
      assert.ok(
        layout.cards.every((c) => c.scroll <= c.width + 2 && c.height <= 180),
        `channel card overflow at ${width}`,
      );
    }
    await frame.getByRole('checkbox', { name: '含渠道', exact: true }).uncheck();
    await expect(stock.getByText('客户在仓', { exact: true })).toHaveCount(0);
    await expect(frame.getByRole('button', { name: '渠道', exact: true })).toHaveCount(0);
    assert.deepEqual(errors, []);
  });

test('FC actual quantity can clear zero, type a replacement and retain decimal drafts', async (t) => {
  const { frame, errors } = await mount(t, 'fc', 1280, (query, result) => {
    result = fcWorkflowRows(query, result);
    if (query.queryId.startsWith('replenishment.'))
      for (const row of result.rows) {
        row.recommended_qty = 0;
      }
    return result;
  });
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const input = frame.getByRole('spinbutton', { name: /实际补货量/ }).first();
  await expect(input).toHaveValue('0');
  await input.focus();
  await input.press('End');

  await input.press('Backspace');
  await expect(input).toHaveValue('');
  await input.pressSequentially('100');
  await expect(input).toHaveValue('100');
  await input.blur();
  await expect(input).toHaveValue('100');
  await input.fill('12.5');
  await input.blur();
  await expect(input).toHaveValue('12.5');
  await input.fill('');
  await expect(input).toHaveValue('');
  await input.focus();
  await input.blur();
  await expect(input).toHaveValue('');
  await input.fill('0');
  await input.blur();
  await expect(input).toHaveValue('0');
  assert.deepEqual(errors, []);
});

test('FC weighted age stays compact and maximum age is available in details', async (t) => {
  const { frame, errors } = await mount(t, 'fc', 1280, (query, result) => {
    if (query.queryId === 'health.cards')
      Object.assign(result.rows[0], {
        weighted_age_sum: 11023,
        age_weight_qty: 1000,
        average_age: 11.023,
        max_age: 1033,
      });
    if (query.queryId.startsWith('batch-age.'))
      Object.assign(result.rows[0], {
        average_age: 11.023,
        max_age: 1033,
      });
    return result;
  });
  const card = frame
    .locator('[data-overview-cards="fc"]')
    .locator('article')
    .filter({
      has: frame.getByText('平均货龄', { exact: true }),
    });
  await expect(card).toContainText('11.02');
  await expect(card).not.toContainText('1,033');
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await frame.getByRole('button', { name: '货龄结构', exact: true }).click();
  await expect(
    frame.getByRole('columnheader', { name: '最大货龄（天）', exact: true }),
  ).toBeVisible();
  await expect(frame.getByRole('cell', { name: /^1,033(?:\.0+)?$/, exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test('base card weights base groups by inventory instead of averaging their ages', async (t) => {
  const { frame, errors } = await mount(t, 'aqkc', 1280, (query, result) => {
    if (query.queryId === 'page.health-groups')
      result.rows = [
        {
          level: '郑州',
          average_age: 10,
          weighted_age_sum: 9000,
          age_weight_qty: 900,
          unknown_age_qty: 0,
          max_age: 1033,
          row_count: 2,
          age_valid_count: 2,
        },
        {
          level: '遂平',
          average_age: 50,
          weighted_age_sum: 5000,
          age_weight_qty: 100,
          unknown_age_qty: 0,
          max_age: 365,
          row_count: 2,
          age_valid_count: 2,
        },
      ];
    return result;
  });
  const card = frame
    .locator('[data-overview-cards="aqkc"]')
    .locator('article')
    .filter({
      has: frame.getByText('平均货龄', { exact: true }),
    });
  await expect(card).toContainText('14.0天');
  await expect(card).not.toContainText('1033');
  assert.deepEqual(errors, []);
});

test('base batch-only inventory reconciles and age drill keeps the same fields across base, category and SKU', async (t) => {
  const view = await mount(t, 'aqkc', 1280, (query, result) => {
    if (query.queryId === 'calendar.target_versions')
      result.rows = [{ month: '2026-10-01', inventory_version: '月初' }];
    if (['source.stock-date', 'source.health-date'].includes(query.queryId))
      result.rows[0].day = '2026-10-19';
    if (['page.dashboard-groups', 'page.inventory-groups'].includes(query.queryId))
      Object.assign(result.rows[0], {
        base: '濮阳',
        category: '调理肉制品',
        inventory: 4277,
        inventory_count: 14,
        inventory_complete: 4277,
        row_count: 14,
        target: null,
        target_count: 0,
        target_complete: null,
        gap: null,
        gap_count: 0,
      });
    if (query.queryId === 'page.health-groups')
      Object.assign(result.rows[0], {
        level: '濮阳',
        weighted_age_sum: 1658912,
        age_weight_qty: 9974,
        average_age: 1658912 / 9974,
        max_age: 290,
        row_count: 14,
        age_valid_count: 14,
      });
    if (query.queryId === 'snapshot.page.current-orders')
      Object.assign(result.rows[0], {
        base: '濮阳',
        demand: 25765,
        allocated: 0,
        shortage: 24734,
      });
    if (['batch-age.groups', 'batch-age.atomic'].includes(query.queryId))
      Object.assign(result.rows[0], {
        level: query.parameters.group_level === 'category' ? '调理肉制品' : '濮阳',
        belong_base: '濮阳',
        material_code: query.parameters.group_level === 'sku' ? '100001' : null,
        material_name: query.parameters.group_level === 'sku' ? '测试商品' : null,
        total_qty: 4277,
        average_age: 1658912 / 9974,
        max_age: 290,
        age_weight_qty: 9974,
        age_valid_count: 14,
        unknown_age_qty: 0,
        negative_qty: -5697,
        age0_30: 4277,
        age31_40: 0,
        age41_60: 0,
        age60_plus: 5697,
        future7: 0,
        future14: 0,
        daily_movement: 0,
        sku_count: 14,
      });
    return result;
  });
  const { frame, page, calls, insightCalls, errors } = view;
  const card = frame.locator('[data-overview-cards="aqkc"] article');
  await expect(
    card.filter({ has: frame.getByText('当前库存', { exact: true }) }).locator('strong'),
  ).toHaveText('4,277件');
  await expect(
    card.filter({ has: frame.getByText('当前订单', { exact: true }) }).locator('strong'),
  ).toHaveText('2.58万件');
  await expect.poll(() => insightCalls.length).toBeGreaterThan(0);
  const evidence = insightCalls.at(-1).evidence.evidence;
  assert.equal(evidence.metrics.current, 4277);
  assert.equal(evidence.metrics.target, null);
  assert.ok(evidence.missing.includes('部分SKU无目标记录'));
  const base = frame.getByRole('row').filter({ has: frame.getByText('濮阳', { exact: true }) });
  await expect(base).toContainText('4,277');
  await expect(base).toContainText('166.3天');
  await frame.getByRole('tab', { name: '货龄结构', exact: true }).click();
  await expect(frame.getByRole('columnheader', { name: '负库存调整', exact: true })).toHaveCount(0);
  await expect(frame.getByRole('columnheader', { name: '未计龄库存', exact: true })).toHaveCount(0);
  const age = frame.getByRole('row').filter({ has: frame.getByText('濮阳', { exact: true }) });
  await expect(age).toContainText('4,277 / 42.9%');
  await expect(age).toContainText('5,697 / 57.1%');
  await expect(age).not.toContainText('-5,697');
  const panel = frame.getByRole('tabpanel');
  const rootHeaders = await panel.locator('table').first().locator('thead th').allTextContents();
  await panel.getByRole('button', { name: '濮阳，查看详情', exact: true }).click();
  const categoryButton = panel.getByRole('button', {
    name: '调理肉制品，查看 SKU 详情',
    exact: true,
  });
  await expect(categoryButton).toBeVisible();
  const categoryTable = categoryButton.locator('xpath=ancestor::table[1]');
  assert.deepEqual(
    (await categoryTable.locator('thead th').allTextContents()).slice(1),
    rootHeaders.slice(1),
  );
  await categoryButton.click();
  const sku = panel.getByRole('region', { name: '濮阳调理肉制品 SKU 明细', exact: true });
  await expect(sku.getByText('100001 测试商品', { exact: true })).toBeVisible();
  const skuHeaders = await sku.locator('thead th').allTextContents();
  assert.deepEqual(
    skuHeaders.slice(1).map((s) => s.replace(/[↕↑↓]/g, '').trim()),
    rootHeaders.slice(1),
  );
  await expect(panel.getByRole('columnheader', { name: '负库存调整', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('columnheader', { name: '未计龄库存', exact: true })).toHaveCount(0);
  const reads = calls.filter((c) => c.queryId === 'batch-age.atomic');
  assert.ok(reads.some((c) => c.parameters.group_level === 'base'));
  assert.ok(
    reads.some(
      (c) => c.parameters.group_level === 'category' && c.parameters.bases.join(',') === '濮阳',
    ),
  );
  assert.ok(
    reads.some(
      (c) =>
        c.parameters.group_level === 'sku' &&
        c.parameters.bases.join(',') === '濮阳' &&
        c.parameters.category === '调理肉制品',
    ),
  );
  await mkdir('.scratch', { recursive: true });
  await page.screenshot({ path: '.scratch/base-age-drilldown.png', fullPage: true });
  await categoryButton.click();
  await expect(sku).toHaveCount(0);
  await panel.getByRole('button', { name: '濮阳，查看详情', exact: true }).click();
  await expect(categoryButton).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('基地库存品类结构沿用产销存报表顺序和原品类下钻', async (t) => {
  const reportOrder = ['汤圆', '饺子', '面点', '休闲', '馄饨', '预制食材', '火锅料', '粽子'];
  const fixtureOrder = ['未分类', ...reportOrder.toReversed(), '调理肉制品'];
  const { frame, calls, errors } = await mount(t, 'aqkc', 1280, (query, result) => {
    if (query.queryId === 'calendar.target_versions')
      result.rows = [{ month: '2026-10-01', inventory_version: '月初' }];
    if (['source.stock-date', 'source.health-date'].includes(query.queryId))
      result.rows[0].day = '2026-10-19';
    if (query.queryId === 'page.structure-groups') {
      const levels = query.parameters.group_level === 'category' ? fixtureOrder : ['郑州'];
      result.rows = levels.map((level, index) => ({
        ...result.rows[0],
        level,
        inventory: 100 - index,
        inventory_count: 1,
        target: 0,
        target_count: 1,
        row_count: 1,
      }));
    }
    return result;
  });
  await frame.getByRole('tab', { name: '品类结构', exact: true }).click();
  const tab = frame.getByRole('tabpanel', { name: '品类结构' });
  const categoryButtons = tab.getByRole('button', { name: /，查看详情$/ });
  await expect(categoryButtons).toHaveText([...reportOrder, '未分类', '调理肉制品']);
  const dumplings = tab.getByRole('button', { name: '饺子，查看详情', exact: true });
  await dumplings.focus();
  await dumplings.press('Enter');
  await expect(tab.getByRole('button', { name: '郑州，查看 SKU 详情', exact: true })).toBeVisible();
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'page.structure-groups' &&
        parameters.group_level === 'base' &&
        parameters.structure_category === '饺子',
    ),
  );
  assert.deepEqual(errors, []);
});

test('inventory status and order shortages coexist; SKU risk menu retains selections', async (t) => {
  const { frame, calls, errors } = await mount(t, 'aqkc', 1280, (query, result) => {
    if (query.queryId === 'calendar.target_versions')
      result.rows = [{ month: '2026-10-01', inventory_version: '月初' }];
    if (['source.stock-date', 'source.health-date'].includes(query.queryId))
      result.rows[0].day = '2026-10-19';
    if (
      ['page.dashboard-groups', 'page.inventory-groups', 'page.structure-groups'].includes(
        query.queryId,
      )
    )
      Object.assign(result.rows[0], {
        base: '郑州',
        category: '水饺',
        level: '水饺',
        row_count: 1,
        sku_count: 1,
        inventory: 100,
        inventory_count: 1,
        inventory_complete: 100,
        target: 10,
        target_count: 1,
        target_complete: 10,
        gap_count: 1,
        gap: 90,
        age_weighted_sum: 2600,
        age_qty: 40,
        low_stock_count: 0,
        high_stock_count: 1,
        missing_target_count: 0,
      });
    if (query.queryId === 'snapshot.page.current-orders')
      Object.assign(result.rows[0], {
        base: '郑州',
        category: '水饺',
        demand: 300,
        allocated: 17,
        remaining: 283,
        available: 100,
        shortage: 183,
        invalid: 0,
      });
    if (query.queryId === 'page.sku-detail.atomic')
      Object.assign(result.rows[0], {
        base: '郑州',
        sku: '100001',
        material_name: '测试商品',
        category: '水饺',
        inventory: 100,
        target: 10,
        final_target: 10,
        daily_demand: 5,
        target_source_rows: 1,
        stock_source_rows: 1,
        risk: '严重',
        current_demand: 300,
        current_allocated: 17,
        current_shortage: 183,
        age_weighted_sum: 2600,
        age_qty: 40,
      });
    return result;
  });
  const base = frame.getByRole('button', { name: '郑州，查看详情', exact: true });
  for (const value of ['300', '183', '17'])
    await expect(
      base.locator('xpath=ancestor::tr[1]').getByRole('cell', { name: value, exact: true }),
    ).toHaveCount(1);
  await expect(base.locator('xpath=ancestor::tr[1]')).toContainText('严重 100%');
  await expect(base.locator('xpath=ancestor::tr[1]')).toContainText('65.0天');
  await base.click();
  const category = frame.getByRole('button', { name: '水饺，查看 SKU 详情', exact: true });
  for (const value of ['300', '183', '17'])
    await expect(
      category.locator('xpath=ancestor::tr[1]').getByRole('cell', { name: value, exact: true }),
    ).toHaveCount(1);
  await expect(category.locator('xpath=ancestor::tr[1]')).toContainText('严重 100%');
  await expect(category.locator('xpath=ancestor::tr[1]')).toContainText('65.0天');
  await category.click();
  const sku = frame.getByRole('region', { name: '郑州水饺 SKU 明细', exact: true });
  const row = sku.getByRole('row').filter({ hasText: '100001 测试商品' });
  for (const value of ['300', '183', '17'])
    await expect(row.getByRole('cell', { name: value, exact: true })).toHaveCount(1);
  await expect(row).toContainText('严重');
  await expect(row).toContainText('65.0天');
  const trigger = sku.getByRole('button', { name: '库存风险', exact: true });
  await trigger.click();
  const menu = frame.getByRole('menu', { name: '库存风险多选' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: '无目标', exact: true }).click();
  await expect(menu).toBeVisible();
  await sku.getByPlaceholder('编码或名称').click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await expect(
    frame.getByRole('menuitemcheckbox', { name: '无目标', exact: true }),
  ).toHaveAttribute('aria-checked', 'true');
  await trigger.press('Escape');
  await expect(menu).toHaveCount(0);
  assert.ok(
    calls.some(
      (call) =>
        call.queryId === 'page.sku-detail.atomic' && call.parameters.risks.includes('无目标'),
    ),
  );
  assert.deepEqual(
    calls
      .filter((call) => call.queryId === 'snapshot.page.current-orders')
      .map((call) => call.parameters.group_category),
    [false, true],
  );
  assert.ok(!calls.some((call) => call.queryId === 'current-shortage.skus'));
  assert.deepEqual(errors, []);
});

test('base daily report uses an accessible floating base selector', async (t) => {
  const { frame, errors } = await mount(t, 'aqkc', 1280);
  await frame.getByRole('button', { name: '查看日报' }).click();
  const trigger = frame.getByRole('button', { name: '切换日报基地' });
  await expect(trigger).toBeEnabled();
  await trigger.click();
  const menu = frame.getByRole('listbox', { name: '日报基地' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('option', { name: '暂无可见基地' })).toHaveCount(0);
  await expect(menu.getByRole('option', { name: '华东基地' })).toBeVisible();
  await menu.getByRole('option', { name: '华东基地' }).click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toContainText('华东基地');
  await trigger.click();
  await menu.getByRole('option', { name: '华东基地' }).press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(frame.getByRole('dialog')).toBeVisible();
  assert.deepEqual(errors, []);
});

test('base dashboard model insight does not block metrics and renders model text as plain paragraphs', async (t) => {
  let finish;
  const waiting = new Promise((resolve) => {
    finish = resolve;
  });
  let evidence;
  const { frame, errors } = await mount(t, 'aqkc', 1280, undefined, (input) => {
    evidence = input.evidence;
    return waiting;
  });
  await expect(frame.locator('[data-overview-cards="aqkc"]')).toBeVisible();
  const panel = frame.getByRole('region', { name: 'AI 洞察', exact: true });
  await expect(panel).toContainText('正在生成 AI 洞察');
  await expect.poll(() => !!evidence?.cards?.length).toBe(true);
  assert.equal(evidence.evidence?.text, undefined);
  finish({
    answer:
      '总量：现库存100件。\n结构分析：目标缺失。\n建议：核实目标【待人工确认】。<script>alert(1)</script>',
  });
  await expect(panel).toContainText('总量：现库存100件');
  await expect(panel.locator('script')).toHaveCount(0);
  await expect(panel.locator('p')).toHaveCount(3);
  assert.deepEqual(errors, []);
});

test('base dashboard model failure leaves cards and detail rows visible', async (t) => {
  const { frame, errors } = await mount(t, 'aqkc', 1280, undefined, () => {
    throw Error('MODEL_UNAVAILABLE');
  });
  const panel = frame.getByRole('region', { name: 'AI 洞察', exact: true });
  await expect(panel.locator('p')).toHaveText('-');
  await expect(panel).not.toContainText('暂不可用');
  await expect(frame.locator('[data-overview-cards="aqkc"]')).toBeVisible();
  await expect(frame.locator('tbody tr').first()).toBeVisible();
  assert.deepEqual(errors, []);
});

test('APS workspace tabs switch and align with the toolbar edge without a return button', async (t) => {
  const { frame, errors } = await mount(t, 'apsplan', 1280);
  const intelligent = frame.getByRole('button', { name: '智能工作台', exact: true });
  const board = frame.getByRole('button', { name: '产销协同看板', exact: true });
  await expect(intelligent).toBeVisible();
  await expect(board).toBeVisible();
  await board.click();
  await expect(board).toHaveAttribute('aria-current', 'page');
  await expect(frame.getByRole('button', { name: '返回智能工作台', exact: true })).toHaveCount(0);
  const difference = await board.evaluate((element) =>
    Math.abs(
      element.getBoundingClientRect().bottom -
        element.closest('[data-business-toolbar]').getBoundingClientRect().bottom,
    ),
  );
  assert.ok(difference <= 2, `selected tab does not meet toolbar: ${difference}`);
  await intelligent.click();
  await expect(intelligent).toHaveAttribute('aria-current', 'page');
  assert.deepEqual(errors, []);
});

test('汤圆看板沿用经营简报底色，按实际分仓和客户逐级下钻', async (t) => {
  const { page, frame, calls, errors } = await mount(
    t,
    'apsplan',
    1280,
    ({ queryId, parameters }, result) => {
      if (queryId === 'lantern.stock-dates')
        result.rows = ['base', 'branch', 'all'].map((scope) => ({
          scope,
          day: parameters.end_day,
        }));
      if (queryId === 'lantern.customer-date') result.rows = [{ day: parameters.end_day }];
      if (queryId === 'lantern.warehouse-inventory')
        Object.assign(result.rows[0], { base: 'W01', warehouse_name: '北方分仓', sku: null });
      if (queryId === 'lantern.customer-inventory') {
        if (parameters.offset === 50) {
          result.rows = [
            {
              ...Object.fromEntries(result.returnedColumns.map((column) => [column, null])),
              customer_code: 'C51',
              customer_name: '第二页客户',
              category: '汤圆',
              inventory: 100,
            },
          ];
          return result;
        }
        Object.assign(result.rows[0], {
          customer_code: 'C01',
          customer_name: '测试客户甲',
          sku: parameters.sku_detail ? 'sku-A-000' : null,
          item: parameters.sku_detail ? '系列甲' : null,
          material: parameters.sku_detail ? '物料组甲' : null,
        });
        if (!parameters.customer_pattern && !parameters.customer_code) {
          result.rows.push({
            ...result.rows[0],
            customer_code: 'C02',
            customer_name: '测试客户乙',
          });
          for (let index = 3; index <= 51; index += 1) {
            result.rows.push({
              ...result.rows[0],
              customer_code: `C${index}`,
              customer_name: `测试客户 ${index}`,
            });
          }
        }
      }
      if (queryId === 'lantern.product-directory')
        Object.assign(result.rows[0], {
          sku: 'sku-A-000',
          category: '汤圆',
          product_class: '基础汤圆',
          item: '系列甲',
          material: '物料组甲',
        });
      return result;
    },
  );
  const briefing = frame.locator('.intelligent-workspace-page > .intelligent-hero');
  const background = await briefing.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  const hostBody = frame.locator('body');
  const useDarkTheme = (dark) =>
    hostBody.evaluate((element, enabled) => {
      element.toggleAttribute('data-ds-dark-theme', enabled);
    }, dark);
  await useDarkTheme(true);
  const darkBackground = await briefing.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  assert.notEqual(darkBackground, background);
  await useDarkTheme(false);

  await frame.getByRole('button', { name: '汤圆订制看板' }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  await dashboard.getByRole('tab', { name: '生产供应链', exact: true }).click();
  const insight = dashboard.getByRole('region', { name: '汤圆指标分析' });
  await expect(insight).toHaveCSS('background-color', background);
  await useDarkTheme(true);
  await expect(insight).toHaveCSS('background-color', darkBackground);
  await useDarkTheme(false);
  await page.setViewportSize({ width: 560, height: 900 });
  await dashboard.getByRole('tab', { name: '库存', exact: true }).click();
  await dashboard.getByRole('tab', { name: '分仓库存', exact: true }).click();
  await dashboard.getByRole('tab', { name: '分仓维度', exact: true }).click();
  await expect(dashboard.getByRole('columnheader', { name: '分仓', exact: true })).toBeVisible();
  await expect(dashboard.getByRole('row', { name: /北方分仓/ })).toContainText('W01');
  await expect(dashboard.getByRole('tab', { name: '基地维度', exact: true })).toHaveCount(0);

  await dashboard.getByRole('tab', { name: '客户库存', exact: true }).click();
  const classification = dashboard.getByRole('button', { name: /汤圆分类/ });
  await expect(classification).toBeEnabled();
  await classification.scrollIntoViewIfNeeded();
  await classification.click();
  await frame.getByRole('option', { name: '基础汤圆', exact: true }).click();
  await expect
    .poll(() =>
      calls.some(
        ({ queryId, parameters }) =>
          queryId === 'lantern.customer-inventory' &&
          parameters.filter_skus &&
          parameters.selected_skus.includes('sku-A-000') &&
          !parameters.sku_detail,
      ),
    )
    .toBe(true);
  await classification.click();
  await frame.getByRole('option', { name: '全部汤圆分类', exact: true }).click();
  const customer = dashboard.getByRole('searchbox', { name: '客户', exact: true });
  assert.equal(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'lantern.customer-inventory' && parameters.sku_detail,
    ),
    false,
  );
  await expect(dashboard.getByRole('columnheader', { name: '客户', exact: true })).toBeVisible();
  await expect(dashboard.getByRole('row', { name: /测试客户乙/ })).toBeVisible();
  const pagination = dashboard.getByRole('navigation', { name: '客户列表分页' });
  await pagination.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(dashboard.getByRole('row', { name: /第二页客户/ })).toBeVisible();
  await expect(pagination.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
  await pagination.getByRole('button', { name: '上一页', exact: true }).click();
  await expect(dashboard.getByRole('row', { name: /测试客户乙/ })).toBeVisible();
  await customer.fill('C01');
  await expect(dashboard.getByRole('row', { name: /测试客户乙/ })).toHaveCount(0);
  const customerRow = dashboard.getByRole('button', { name: '展开测试客户甲', exact: true });
  await customerRow.focus();
  await customerRow.press('Enter');
  await expect(
    dashboard.getByRole('button', { name: '折叠测试客户甲', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await dashboard.getByRole('button', { name: '展开汤圆', exact: true }).click();
  await expect(dashboard.getByRole('row', { name: /基础汤圆/ })).toBeVisible();
  await expect(dashboard.getByRole('row', { name: /测试客户甲/ })).toBeVisible();
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'lantern.customer-inventory' && parameters.customer_pattern === '%c01%',
    ),
  );
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'lantern.customer-inventory' &&
        parameters.customer_code === 'C01' &&
        parameters.sku_detail,
    ),
  );
  assert.deepEqual(errors, []);
});

test('APS 汤圆未开订单暂时超时会重试，刷新失败保留同范围快照，权限拒绝清除结果', async (t) => {
  let response = 'retry';
  let dateReads = 0;
  let orderReads = 0;
  const budgetReady = Promise.withResolvers();
  const snapshotReady = Promise.withResolvers();
  t.after(budgetReady.resolve);
  t.after(snapshotReady.resolve);
  const { page, frame, calls, errors } = await mount(t, 'apsplan', 1280, ({ queryId }, result) => {
    if ((queryId === 'lantern.budget' || queryId === 'lantern.accuracy') && response === 'retry')
      return budgetReady.promise.then(() => result);
    if (queryId === 'lantern.open-orders-stock-date') {
      dateReads++;
      if (response === 'denied')
        return { failure: { code: 'GEA_SQL_PERMISSION_DENIED', message: '当前账号暂无数据权限' } };
      if (response === 'unavailable' || (response === 'retry' && dateReads === 1))
        return { failure: { code: 'GEA_SQL_QUERY_TIMEOUT', message: 'GEA SQL 查询超时' } };
      Object.assign(result.rows[0], { day: '20261020' });
      if (response === 'retry') return snapshotReady.promise.then(() => result);
    }
    if (queryId === 'lantern.open-orders') {
      orderReads++;
      if (response === 'retry' && orderReads === 1)
        return { failure: { code: 'GEA_SQL_QUERY_TIMEOUT', message: 'GEA SQL 查询超时' } };
      Object.assign(result.rows[0], {
        source_date: '2026-10-20',
        open_qty: response === 'updated' ? 35000 : 12000,
        shortage_qty: response === 'updated' ? 4000 : 2000,
        invalid: 0,
      });
    }
    return result;
  });
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  const quantity = dashboard.locator('[data-metric="未开订单量"]');
  const shortage = dashboard.locator('[data-metric="未开订单缺货量"]');
  const refresh = dashboard.getByRole('button', { name: '刷新', exact: true });
  await expect.poll(() => dateReads).toBe(2);
  assert.ok(calls.every(({ queryId }) => !queryId.startsWith('lantern.sales-org-')));
  snapshotReady.resolve();
  await expect(quantity).toContainText('1.20');
  await expect(shortage).toContainText('0.20');
  await expect(dashboard.locator('[data-metric="销售预算达成率"]')).toContainText('读取中');
  budgetReady.resolve();
  assert.equal(dateReads, 2);
  assert.equal(orderReads, 2);
  assert.equal(
    calls.find(({ queryId }) => queryId === 'lantern.open-orders').parameters.stock_snapshot,
    '20261020',
  );

  response = 'unavailable';
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:01Z'));
  await refresh.click();
  await expect.poll(() => dateReads).toBe(4);
  await expect(dashboard.locator('.lantern-content')).toHaveAttribute('aria-busy', 'false');
  await expect(quantity).toContainText('上次快照');
  await expect(quantity).toContainText('1.20');
  await expect(shortage).toContainText('0.20');
  assert.equal(orderReads, 2);

  response = 'updated';
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:02Z'));
  await refresh.click();
  await expect(quantity).toContainText('3.50');
  await expect(shortage).toContainText('0.40');
  await expect(quantity).not.toContainText('上次快照');

  response = 'denied';
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:03Z'));
  await refresh.click();
  await expect(quantity).toContainText('查询失败');
  await expect(shortage).toContainText('查询失败');
  await expect(quantity).not.toContainText('3.50');
  assert.equal(dateReads, 6);
  assert.equal(orderReads, 3);
  assert.deepEqual(errors, []);
});

test('APS 汤圆订制看板独立取数，确认切换后才加载下一模块', async (t) => {
  const { frame, calls, errors } = await mount(
    t,
    'apsplan',
    768,
    ({ queryId, parameters }, result) => {
      if (queryId === 'lantern.budget' || queryId === 'lantern.sales-org-budget')
        Object.assign(result.rows[0], {
          month: '202610',
          actual: 80000,
          budget: 100000,
          region: '华东经销大区',
          province: '上海',
          sales_group: '625',
        });
      if (queryId === 'lantern.accuracy')
        Object.assign(result.rows[0], {
          month: '2026-10-01',
          initial_plan: 200,
          initial_deviation: 50,
          adjusted_plan: 100,
          adjusted_deviation: 10,
          shipped_qty: 80,
          submitted_plan_qty: 100,
          missing_ship_plan: 0,
        });
      if (queryId === 'lantern.open-orders-stock-date')
        Object.assign(result.rows[0], { day: '20261019' });
      if (queryId === 'lantern.open-orders')
        Object.assign(result.rows[0], { open_qty: 12000, shortage_qty: 2000, invalid: 0 });
      if (queryId === 'lantern.planning')
        Object.assign(result.rows[0], { inbound_qty: 90, adjusted_plan_qty: 100, invalid: 0 });
      if (queryId === 'lantern.production')
        Object.assign(result.rows[0], {
          planned: 200,
          actual: parameters.start === '20261001' ? 180 : 170,
          known_planned: 200,
          known_actual: 180,
          records: 1,
          valid_records: 1,
          invalid: 0,
          source_date: '20261019',
          source_basis: 'MES_QUANTITY',
        });
      if (queryId === 'lantern.production' && parameters.product_category === null)
        result.rows.push({
          ...result.rows[0],
          category: '饺子',
          sku: null,
          actual: 50,
          known_actual: 50,
        });
      if (queryId === 'lantern.product-directory')
        Object.assign(result.rows[0], {
          sku: 'sku-A-000',
          category: '汤圆',
          material_name: '测试黑芝麻汤圆',
          product_class: '基础汤圆',
          item: '系列甲',
          material: '物料组甲',
        });
      if (queryId === 'lantern.fulfillment')
        Object.assign(result.rows[0], {
          sku: parameters.sku_detail ? 'sku-A-000' : null,
          demand: 100,
          shortage: 12,
          shipped: 88,
          records: 1,
          invalid: 0,
        });
      if (queryId === 'lantern.stock-dates')
        result.rows = [
          { scope: 'base', day: '20261019' },
          { scope: 'branch', day: '20261018' },
          { scope: 'all', day: '20261018' },
        ];
      return result;
    },
  );
  const workspace = frame.getByRole('navigation', { name: '产销工作区' });
  const lantern = workspace.getByRole('button', { name: '汤圆订制看板', exact: true });
  const dashboard = frame.locator('.lantern-dashboard');
  const tabs = dashboard.getByRole('tablist', { name: '看板模块' });
  const sales = tabs.getByRole('tab', { name: '销售', exact: true });
  const production = tabs.getByRole('tab', { name: '生产供应链', exact: true });
  await expect(lantern).toBeVisible();
  assert.equal(
    calls.some(({ queryId }) => queryId.startsWith('lantern.')),
    false,
  );
  await lantern.click();
  await expect(lantern).toHaveAttribute('aria-current', 'page');
  await expect(dashboard.getByText('数据范围 2026-10-01 至 2026-10-19')).toBeVisible();
  await expect(dashboard.locator('[data-metric="销售提报准确率"]')).toHaveCount(0);
  await expect(dashboard.locator('[data-metric="作废率"]')).toHaveCount(0);
  await expect(dashboard.getByRole('tab', { name: '作废率', exact: true })).toHaveCount(0);
  assert.equal(
    calls.some(({ queryId }) => queryId.includes('cancellation')),
    false,
  );
  await dashboard.getByRole('tab', { name: '销售预算达成率', exact: true }).click();
  const budgetRow = dashboard
    .getByRole('table', { name: '销售组织明细' })
    .getByRole('row', { name: /华东经销大区/ });
  await expect(budgetRow).toContainText('80.00%');
  await expect(dashboard.locator('[data-metric="销售提报达成率"]')).toContainText('80.00');
  await expect(dashboard.locator('[data-metric="未开订单量"]')).toContainText('1.20');
  await expect(dashboard.locator('[data-metric="未开订单缺货量"]')).toContainText('0.20');
  assert.equal(
    calls.some(({ queryId }) => queryId === 'lantern.ontime'),
    false,
  );
  await sales.press('ArrowRight');
  await expect(production).toBeFocused();
  await expect(sales).toHaveAttribute('aria-selected', 'true');
  assert.equal(
    calls.some(({ queryId }) => queryId === 'lantern.production'),
    false,
  );
  await production.press('Enter');
  await expect(production).toHaveAttribute('aria-selected', 'true');
  await expect(dashboard.locator('[data-metric="日排产计划达成率"]')).toContainText('90.00');
  await expect(dashboard.locator('[data-metric="生产规划达成率"]')).toContainText('90.00');
  assert.equal(
    calls.find(({ queryId }) => queryId === 'lantern.production').parameters.end_exclusive,
    '20261020',
  );
  await expect(dashboard.getByRole('row', { name: /饺子/ })).toHaveCount(0);
  await expect(dashboard.getByRole('row', { name: /汤圆/ }).first()).toContainText('90.00%');
  await dashboard.getByRole('tab', { name: '基地维度', exact: true }).click();
  await expect(dashboard.getByRole('row', { name: /华东/ })).toContainText('90.00%');
  await dashboard.getByRole('button', { name: '展开华东', exact: true }).click();
  await expect(dashboard.getByRole('button', { name: '折叠华东', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(
    dashboard.locator('.lantern-sales-detail-table tr[data-depth="1"]').first(),
  ).toContainText('汤圆');
  await dashboard.getByRole('tab', { name: '品类维度', exact: true }).click();
  const skuBox = dashboard.getByRole('searchbox', { name: 'SKU', exact: true });
  await skuBox.fill('sku-A-000');
  const skuRow = dashboard.getByRole('row', { name: /sku-A-000/ });
  await expect(skuRow).toContainText('88.00%');
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'lantern.fulfillment' &&
        parameters.sku_detail &&
        parameters.sku_pattern === '%sku-a-000%',
    ),
  );
  await skuBox.fill('黑芝麻');
  await expect(skuRow).toContainText('测试黑芝麻汤圆');
  await expect
    .poll(() =>
      calls.some(
        ({ queryId, parameters }) =>
          queryId === 'lantern.fulfillment' &&
          parameters.sku_detail &&
          parameters.sku_pattern === null,
      ),
    )
    .toBe(true);
  const inventory = tabs.getByRole('tab', { name: '库存', exact: true });
  await inventory.click();
  await expect(dashboard.locator('[data-metric="库存量"]')).toContainText('2.41');
  for (const queryId of ['lantern.stock-base', 'lantern.stock-branch']) {
    const lookup = calls.find(
      (call) => call.queryId === queryId && call.parameters.product_category === '汤圆',
    );
    assert.equal(lookup.parameters.stat_date, '2026-10-18');
  }
  for (const queryId of [
    'lantern.budget',
    'lantern.accuracy',
    'lantern.amendment',
    'lantern.open-orders',
  ]) {
    assert.equal(
      calls.find((call) => call.queryId === queryId).parameters.product_category,
      '汤圆',
    );
  }
  const stockDateRead = calls.findIndex(
    ({ queryId }) => queryId === 'lantern.open-orders-stock-date',
  );
  const openOrdersRead = calls.findIndex(({ queryId }) => queryId === 'lantern.open-orders');
  assert(stockDateRead >= 0 && stockDateRead < openOrdersRead);
  assert.equal(calls[openOrdersRead].parameters.stock_snapshot, '20261019');
  const initialProductionCalls = () =>
    calls.filter(
      ({ queryId, parameters }) =>
        queryId === 'lantern.production' &&
        parameters.start === '20261001' &&
        parameters.product_category === '汤圆' &&
        !parameters.sku_detail,
    ).length;
  await production.click();
  await expect(dashboard.locator('[data-metric="日排产计划达成率"]')).toContainText('90.00');
  assert.equal(initialProductionCalls(), 1);
  await dashboard.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(dashboard.locator('[data-metric="日排产计划达成率"]')).toContainText('90.00');
  assert.equal(initialProductionCalls(), 2);
  const meter = dashboard.locator('[data-metric="日排产计划达成率"]');
  await meter.getByRole('button').click();
  const trend = dashboard.getByRole('region', { name: '日排产计划达成率趋势', exact: true });
  await expect(trend.getByRole('columnheader', { name: '2026-09' })).toBeVisible();
  await expect(meter).toContainText('上月同期');
  await expect(meter).toContainText('+5.00pp');
  await trend.getByRole('button', { name: '关闭趋势' }).click();
  await dashboard.getByRole('tab', { name: '日度视角', exact: true }).click();
  await dashboard.getByRole('button', { name: '统计日期 2026年10月19日', exact: true }).click();
  await dashboard.getByRole('button', { name: '2026年10月18日', exact: true }).click();
  await expect(dashboard.getByText('数据范围 2026-10-18')).toBeVisible();
  await expect(meter).toContainText('85.00');
  assert.ok(
    calls.some(
      ({ queryId, parameters }) =>
        queryId === 'lantern.production' &&
        parameters.start === '20261018' &&
        parameters.end_exclusive === '20261019',
    ),
  );
  await workspace.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await expect(dashboard).toHaveCount(0);
  await lantern.click();
  await expect(dashboard).toBeVisible();
  await dashboard.evaluate((element) => {
    element.ownerDocument.defaultView.dispatchEvent(new Event('gea-identity-changed'));
  });
  await expect(dashboard).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test('APS 汤圆趋势按当前时间粒度读取，分指标向前补齐历史', async (t) => {
  const { frame, calls, errors } = await mount(
    t,
    'apsplan',
    768,
    ({ queryId, parameters }, result) => {
      if (queryId !== 'lantern.production') return result;
      if (parameters.start === '20260901' && parameters.end_exclusive === '20261001') {
        result.rows = [];
        return result;
      }
      Object.assign(result.rows[0], {
        planned: 200,
        actual: 180,
        known_planned: 200,
        known_actual: 180,
        records: 1,
        valid_records: 1,
        invalid: 0,
        source_basis: 'MES_QUANTITY',
      });
      return result;
    },
  );
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  await dashboard.getByRole('tab', { name: '生产供应链', exact: true }).click();
  const card = dashboard.getByRole('button', { name: '日排产计划达成率趋势', exact: true });
  const trend = dashboard.getByRole('region', { name: '日排产计划达成率趋势', exact: true });
  const labels = trend.getByRole('columnheader');
  const values = trend.getByRole('cell');
  const load = trend.getByRole('button', { name: '加载更早数据', exact: true });
  const currentReads = () => calls.filter(({ queryId }) => queryId === 'lantern.production');
  const hasRead = (start, end, category) =>
    currentReads().some(
      ({ parameters }) =>
        parameters.start === start &&
        parameters.end_exclusive === end &&
        parameters.product_category === category,
    );
  const expectations = [
    ['月度视角', '2026-05', '2026-10', '20260501', '20260601', 6],
    ['年度视角', '2024年', '2026年', '20240101', '20250101', 3],
    ['周度视角', '2026-09-14 至 2026-09-20', '2026-10-19', '20260928', '20261005', 6],
    ['日度视角', '2026-10-14', '2026-10-19', '20261014', '20261015', 6],
  ];
  for (const [name, first, last, start, end, count] of expectations) {
    await dashboard.getByRole('tab', { name, exact: true }).click();
    assert.equal(hasRead(start, end, '汤圆'), false);
    await card.press('Enter');
    await expect(load).toBeEnabled();
    await expect(labels).toHaveCount(count);
    await expect(labels.first()).toHaveText(first);
    await expect(labels.last()).toHaveText(last);
    assert.equal(hasRead(start, end, '汤圆'), true);
    if (name === '月度视角') {
      await expect(values.nth(4)).toHaveText('—');
      assert.equal((await trend.locator('polyline').getAttribute('points')).split(' ').length, 4);
      assert.equal(hasRead('20260401', '20260501', '汤圆'), false);
      await load.press('Enter');
      await expect(load).toBeFocused();
      await expect(load).toBeEnabled();
      await expect(labels).toHaveCount(12);
      await expect(labels.first()).toHaveText('2025-11');
      await expect(labels.last()).toHaveText('2026-10');
      assert.equal(hasRead('20260401', '20260501', '汤圆'), true);
    }
    await trend.getByRole('button', { name: '关闭趋势' }).click();
    await expect(card).toBeFocused();
  }
  await dashboard.getByRole('tab', { name: '月度视角', exact: true }).click();
  await dashboard.getByRole('tab', { name: '日排产计划达成率', exact: true }).click();
  await expect(
    dashboard.getByRole('button', { name: '查看日排产计划达成率趋势', exact: true }),
  ).toHaveCount(0);
  await card.press('Enter');
  await expect(load).toBeEnabled();
  await expect(labels).toHaveCount(6);
  await expect(values.last()).toHaveText('90.00%');
  await expect(trend.locator('.lantern-trend-goal')).toHaveText('目标 > 99%');
  await expect(trend.locator('.lantern-trend-missing')).toHaveText('暂无数据');
  assert.equal(hasRead('20260501', '20260601', '汤圆'), true);
  await load.click();
  await expect(load).toBeEnabled();
  await expect(labels).toHaveCount(12);
  assert.equal(hasRead('20260401', '20260501', '汤圆'), true);
  await dashboard.getByRole('button', { name: '统计日期 2026年10月', exact: true }).click();
  const august = dashboard.getByRole('button', { name: '8月', exact: true });
  await august.click();
  await august.press('Escape');
  await expect(load).toBeEnabled();
  await expect(labels).toHaveCount(6);
  await expect(labels.first()).toHaveText('2026-03');
  await expect(labels.last()).toHaveText('2026-08');
  await load.press('Escape');
  await expect(card).toBeFocused();
  assert.deepEqual(errors, []);
});

test('APS 汤圆销售预算和提报在同一份清单显示组织和商品数据', async (t) => {
  const { frame, calls, errors } = await mount(t, 'apsplan', 1280, ({ queryId }, result) => {
    if (
      ['lantern.budget', 'lantern.sales-org-budget', 'lantern.sales-org-sku-budget'].includes(
        queryId,
      )
    )
      Object.assign(result.rows[0], {
        month: '202610',
        region: '华东经销大区',
        actual: 80000,
        budget: 100000,
        province: '上海',
        sales_group: 'G01',
        sales_group_name: '上海组',
        sku: 'TY01',
        category: '汤圆',
      });
    if (
      ['lantern.accuracy', 'lantern.sales-org-accuracy', 'lantern.sales-org-sku-accuracy'].includes(
        queryId,
      )
    )
      Object.assign(result.rows[0], {
        month: '2026-10-01',
        region: '华东经销大区',
        province: '上海',
        sales_group: 'G01',
        sales_group_name: '上海组',
        sku: 'TY01',
        category: '汤圆',
        shipped_qty: 90,
        submitted_plan_qty: 100,
        missing_ship_plan: 0,
      });
    if (queryId === 'lantern.product-directory')
      Object.assign(result.rows[0], {
        sku: 'TY01',
        product_class: '基础',
        material_name: '汤圆甲',
      });
    return result;
  });
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  const organizationTable = dashboard.getByRole('table', { name: '销售组织明细' });
  const overview = organizationTable.getByRole('row', { name: /华东经销大区/ });
  await expect(overview).toContainText('80.00%');
  await expect(overview).toContainText('90.00%');
  const regionRows = organizationTable.locator('tr[data-depth="0"] th');
  const regions = await regionRows.allTextContents();
  await expect(dashboard.locator('[data-metric="销售预算达成率"]')).toContainText(
    '上月同期 80.00%',
  );
  await expect(dashboard.locator('[data-metric="未开订单量"]')).toContainText(
    '未开订单来源仅提供当前快照',
  );
  for (const [title, value] of [
    ['销售预算达成率', '80.00%'],
    ['销售提报达成率', '90.00%'],
  ]) {
    await dashboard.getByRole('tab', { name: title, exact: true }).click();
    await expect(dashboard.getByRole('tablist', { name: '清单维度' })).toHaveCount(0);
    await expect(regionRows).toHaveText(regions);
    const organization = dashboard.getByRole('table', { name: '销售组织明细' });
    await organization
      .locator('tbody tr')
      .first()
      .getByRole('button', { name: /^展开/ })
      .click();
    await expect(organization.getByRole('row', { name: /上海/ })).toContainText(value);
    await organization.getByRole('button', { name: '展开上海', exact: true }).click();
    await organization.getByRole('button', { name: '展开上海组', exact: true }).click();
    await organization.getByRole('button', { name: '展开基础', exact: true }).click();
    await expect(organization.getByRole('row', { name: /TY01/ })).toContainText(value);
    await expect(organization.getByRole('button', { name: '折叠上海组' })).toHaveCount(1);
    const search = organization.getByRole('searchbox', { name: 'SKU', exact: true });
    await search.fill('没有这个汤圆');
    await expect(organization.getByText('未找到匹配的商品。')).toBeVisible();
    await search.fill('TY01');
    await expect(organization.getByRole('row', { name: /TY01/ })).toContainText(value);
  }
  assert.ok(calls.some(({ queryId }) => queryId === 'lantern.sales-org-budget'));
  assert.deepEqual(errors, []);
});

test('汤圆基地下钻加载提示跟随品类，收起或切换基地不遗留占位', async (t) => {
  const detail = Promise.withResolvers();
  t.after(() => detail.resolve());
  const { frame, errors } = await mount(t, 'apsplan', 1440, async (query, result) => {
    if (query.queryId === 'lantern.production') {
      if (query.parameters.sku_detail) await detail.promise;
      result.rows = ['华南', '郑州'].map((base) => ({
        ...result.rows[0],
        base,
        category: '汤圆',
        planned: 100,
        actual: 90,
        known_planned: 100,
        known_actual: 90,
        records: 1,
        valid_records: 1,
        invalid: 0,
        source_basis: 'MES_QUANTITY',
        source_date: '20261018',
      }));
    }
    if (query.queryId === 'lantern.product-directory')
      Object.assign(result.rows[0], {
        category: '汤圆',
        sku: 'sku-A-000',
        product_class: '基础',
        item: '系列甲',
        material: '物料组甲',
      });
    if (query.queryId === 'lantern.fulfillment' && query.parameters.sku_detail)
      Object.assign(result.rows[0], {
        base: '郑州',
        category: '汤圆',
        sku: 'sku-A-000',
        demand: 100,
        shortage: 12,
      });
    return result;
  });
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  await dashboard.getByRole('tab', { name: '生产供应链', exact: true }).click();
  await dashboard.getByRole('tab', { name: '基地维度', exact: true }).click();
  const list = dashboard.getByRole('table', { name: '指标总览商品明细' });
  const toggle = (name) => list.getByRole('button', { name, exact: true });
  const status = list.getByRole('status', { name: '商品明细加载中' });
  await toggle('展开华南').click();
  await toggle('展开汤圆').press('Enter');
  await expect(status).toBeVisible();
  const branch = list.locator('tr[data-depth="1"] + tr');
  await expect(branch).toContainText('商品明细加载中');
  await expect(list.locator('tr[aria-busy="true"]')).toContainText('汤圆');
  await expect(list.locator('tr[aria-hidden="true"] [data-skeleton-bar]').first()).toBeVisible();
  await expect(toggle('折叠汤圆')).toBeFocused();
  await toggle('折叠汤圆').press('Enter');
  await expect(status).toHaveCount(0);
  await toggle('展开汤圆').press('Enter');
  await expect(status).toBeVisible();
  await toggle('展开郑州').click();
  await expect(status).toHaveCount(0);
  await toggle('展开汤圆').click();
  await expect(branch).toContainText('商品明细加载中');
  await expect(list.getByRole('row', { name: /基础/ })).toContainText('88.00%');
  await expect(status).toBeVisible();
  await expect(list.locator('[data-skeleton-bar]')).toHaveCount(0);
  detail.resolve();
  await expect(status).toHaveCount(0);
  await expect(list.locator('[aria-busy=true]')).toHaveCount(0);
  await expect(toggle('折叠郑州')).toBeVisible();
  await expect(toggle('展开华南')).toBeVisible();
  assert.deepEqual(errors, []);
});

test('APS 汤圆生产供应链骨架加载后按层展开，同屏保留父行', async (t) => {
  const initial = Promise.withResolvers();
  const detail = Promise.withResolvers();
  t.after(() => {
    initial.resolve();
    detail.resolve();
  });
  const { frame, calls, page, errors } = await mount(t, 'apsplan', 1280, async (query, result) => {
    if (query.queryId === 'lantern.production') {
      await (query.parameters.sku_detail ? detail.promise : initial.promise);
      Object.assign(result.rows[0], {
        planned: 100,
        actual: 90,
        known_planned: 100,
        known_actual: 90,
        records: 1,
        valid_records: 1,
        invalid: 0,
        source_basis: 'MES_QUANTITY',
        source_date: '20261018',
      });
    }
    if (query.queryId === 'lantern.product-directory')
      Object.assign(result.rows[0], {
        sku: 'sku-A-000',
        category: '汤圆',
        product_class: '基础',
        item: '系列甲',
        material: '物料组甲',
      });
    if (query.queryId === 'lantern.fulfillment' && query.parameters.sku_detail)
      Object.assign(result.rows[0], {
        sku: 'sku-A-000',
        category: '汤圆',
        demand: 100,
        shortage: 12,
      });
    return result;
  });
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  await dashboard.getByRole('tab', { name: '生产供应链', exact: true }).click();
  await expect(dashboard.getByRole('status', { name: '工作台加载中' })).toBeVisible();
  const list = dashboard.getByRole('table', { name: '指标总览商品明细' });
  await expect(list.getByRole('status', { name: '商品明细加载中' })).toBeVisible();
  await expect(list.getByText('暂无', { exact: false })).toHaveCount(0);
  initial.resolve();

  const cards = dashboard.locator('[data-module="production"] .lantern-metric');
  await expect(cards).toHaveCount(3);
  const productionCard = dashboard.locator('[data-metric="日排产计划达成率"]');
  await expect(productionCard.locator('.lantern-period')).toContainText('累计指标');
  await expect(productionCard.locator('time')).toHaveAttribute('datetime', '2026-10-18');
  await expect(dashboard.locator('.lantern-selected-range')).toContainText('2026-10-19');
  const summary = list.getByRole('row', { name: /^汇总/ });
  await expect(summary).toContainText('90.00');
  await expect(summary.locator('time')).toHaveAttribute('datetime', '2026-10-18');
  const tops = await cards.evaluateAll((items) =>
    items.map((item) => Math.round(item.getBoundingClientRect().top)),
  );
  assert.equal(new Set(tops).size, 1);
  await expect(dashboard.getByRole('region', { name: '汤圆指标分析' })).toContainText('AI 洞察');
  await expect(dashboard.getByRole('button', { name: /^品类/ })).toHaveCount(0);
  await expect(dashboard.getByRole('search', { name: '商品筛选' })).toContainText('汤圆');

  await list.getByRole('button', { name: '展开汤圆', exact: true }).click();
  await expect(list.getByRole('status', { name: '商品明细加载中' })).toBeVisible();
  await expect(list.getByRole('button', { name: '折叠汤圆', exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  detail.resolve();
  for (const parent of ['基础', '系列甲', '物料组甲']) {
    await list.getByRole('button', { name: `展开${parent}`, exact: true }).press('Enter');
    await expect(list.getByRole('button', { name: `折叠${parent}`, exact: true })).toBeVisible();
  }
  const sku = list.getByRole('row', { name: /sku-A-000/ });
  await expect(sku).toBeVisible();
  await expect(sku.locator('time')).toHaveAttribute('datetime', '2026-10-18');
  await expect(list.getByRole('button', { name: '折叠汤圆', exact: true })).toBeVisible();
  await list.getByRole('button', { name: '折叠汤圆', exact: true }).press('Enter');
  await expect(list.getByRole('row', { name: /sku-A-000/ })).toHaveCount(0);
  await expect(list.getByRole('button', { name: '展开汤圆', exact: true })).toBeFocused();
  assert.equal(
    calls.filter(
      ({ queryId, parameters }) => queryId === 'lantern.production' && parameters.sku_detail,
    ).length,
    1,
  );
  assert.ok(
    calls
      .filter(({ queryId }) => queryId === 'lantern.production')
      .every(({ parameters }) => parameters.product_category === '汤圆'),
  );
  await page.setViewportSize({ width: 390, height: 850 });
  await expect(dashboard.getByRole('searchbox', { name: 'SKU', exact: true })).toBeVisible();
  await expect
    .poll(
      async () =>
        new Set(
          await cards.evaluateAll((items) =>
            items.map((item) => Math.round(item.getBoundingClientRect().top)),
          ),
        ).size,
    )
    .toBe(3);
  assert.deepEqual(errors, []);
});

for (const width of [1280, 390])
  test(`APS board sticky rows remain usable at ${width}px`, async (t) => {
    const { frame, errors } = await mount(t, 'apsplan', width);
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    const offsets = await frame.locator('.analysis-workspace').evaluate((element) => {
      const tabs = element.querySelector(':scope > .scope-tabs');
      const period = element.querySelector(':scope > .secondary-analysis-toolbar');
      return {
        tabs: parseFloat(getComputedStyle(tabs).top),
        period: parseFloat(getComputedStyle(period).top),
        toolbar: document.querySelector('[data-business-toolbar]').getBoundingClientRect().height,
        tabsPosition: getComputedStyle(tabs).position,
        periodPosition: getComputedStyle(period).position,
      };
    });
    assert.ok(Math.abs(offsets.tabs - offsets.toolbar) <= 1, JSON.stringify(offsets));
    assert.ok(Math.abs(offsets.period - offsets.toolbar - 48) <= 1, JSON.stringify(offsets));
    assert.equal(offsets.tabsPosition, 'sticky');
    assert.equal(offsets.periodPosition, 'sticky');
    await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
    await frame
      .locator('.analysis-workspace')
      .evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const geometry = await frame.locator('html').evaluate(() => {
      const toolbar = document.querySelector('[data-business-toolbar]').getBoundingClientRect();
      const tabs = document
        .querySelector('.analysis-workspace > .scope-tabs')
        .getBoundingClientRect();
      return { toolbarBottom: toolbar.bottom, tabsTop: tabs.top, scroll: window.scrollY };
    });
    assert.ok(geometry.scroll > 0, 'page actually scrolled');
    assert.ok(
      geometry.tabsTop >= geometry.toolbarBottom - 1,
      `sticky rows overlap: ${JSON.stringify(geometry)}`,
    );
    await frame.getByRole('tab', { name: '销售视角' }).click();
    await expect(frame.getByRole('tab', { name: '销售视角' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    assert.deepEqual(errors, []);
  });

test('FC model insight stays independent of cards, tabs and list paging', async (t) => {
  let finish;
  const { frame, insightCalls, errors } = await mount(
    t,
    'fc',
    1280,
    fcWorkflowRows,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const insight = frame.getByRole('region', { name: 'AI 洞察', exact: true });
  await expect(insight).toContainText('AI 洞察生成中');
  await expect.poll(() => typeof finish).toBe('function');
  const evidence = insightCalls.at(-1).evidence;
  assert.equal(evidence.scope.warehouseCode, '全部分仓');
  assert.equal(evidence.rankings.complete, false);
  assert.equal(evidence.aging.days91PlusQty, null);
  const before = insightCalls.length;
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  const list = frame.getByRole('region', { name: '补货确认', exact: true });
  await expect(list.locator('tbody tr')).toHaveCount(10);
  await list.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(
    list.getByRole('spinbutton', { name: 'sku-A-010实际补货量', exact: true }),
  ).toBeVisible();
  await frame.getByRole('button', { name: '分仓计划', exact: true }).click();
  await expect(
    frame.getByRole('region', { name: '分仓计划', exact: true }).locator('tbody tr'),
  ).toHaveCount(10);
  assert.equal(insightCalls.length, before);
  await frame.getByRole('button', { name: '运营管理', exact: true }).click();
  finish({
    answer: '整体库存处于已核实范围。\n当前只确认分仓结构。建议今日复核缺口【待人工确认】。',
  });
  await expect(insight.locator('summary')).toHaveText(
    '整体库存处于已核实范围。 当前只确认分仓结构。建议今日复核缺口【待人工确认】。',
  );
  await expect(insight.getByText('经营洞察', { exact: true })).toHaveCount(0);
  await expect(insight.locator('summary')).toHaveCSS('white-space', 'nowrap');
  await insight.locator('summary').press('Enter');
  await expect(insight.locator('summary')).toHaveCSS('white-space', 'normal');
  assert.deepEqual(errors, []);
});

test('FC model failure leaves stock cards and ten-row list available', async (t) => {
  const { frame, errors } = await mount(t, 'fc', 1280, fcWorkflowRows, async () => {
    throw Error('MODEL_UNAVAILABLE');
  });
  await expect(frame.getByRole('region', { name: 'AI 洞察', exact: true }).locator('p')).toHaveText(
    '-',
  );
  await expect(frame.locator('[data-overview-cards="fc"] article')).toHaveCount(5);
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await expect(
    frame.getByRole('region', { name: '补货确认', exact: true }).locator('tbody tr'),
  ).toHaveCount(10);
  assert.deepEqual(errors, []);
});

test('FC current orders loading preserves headers and animates only the table body', async (t) => {
  const { frame } = await mount(t, 'fc', 1280, (query, result) =>
    query.queryId === 'branch-current-orders.page' ? new Promise(() => {}) : result,
  );
  await frame.getByRole('button', { name: '操作管理', exact: true }).click();
  await frame
    .getByRole('navigation', { name: '库存业务页签' })
    .getByRole('button', { name: '当前订单', exact: true })
    .click();
  const loading = frame.getByRole('status', { name: '当前订单加载中' });
  await expect(loading).toBeVisible();
  const table = loading.locator('xpath=ancestor::table[1]');
  await expect(table.locator('thead')).toBeVisible();
  await expect(table.locator('tbody tr[aria-hidden=true]:has([data-skeleton-bar])')).toHaveCount(3);
  await expect(table.locator('tbody [role=status]')).toHaveCount(1);
});

test('QLL category loading stays square within its panel', async (t) => {
  const { frame } = await mount(t, 'qll', 1280, (query, result) =>
    query.queryId.startsWith('category-tree.') ? new Promise(() => {}) : result,
  );
  const loading = frame.getByRole('status', { name: '品类结构加载中' });
  await expect(loading).toBeVisible();
  await expect(loading).toHaveCSS('border-radius', '0px');
  await expect(loading).toHaveCSS('border-top-width', '0px');
});

test('dealer inventory tabs preserve headers and animate only the table body', async (t) => {
  const { frame } = await mount(t, 'dealer', 1280, (query, result) =>
    query.queryId.startsWith('dealer.stock.') &&
    (query.queryId.endsWith('.atomic') || query.queryId.endsWith('.count'))
      ? new Promise(() => {})
      : result,
  );
  for (const tab of ['客户库存', '品类库存', 'SKU库存', '缺货库存', '临期库存']) {
    await frame.getByRole('tab', { name: tab, exact: true }).click();
    const loading = frame.getByRole('status', { name: '表格加载中' });
    await expect(loading).toBeVisible();
    const table = loading.locator('xpath=ancestor::table[1]');
    await expect(table.locator('thead')).toBeVisible();
    await expect(table.locator('tbody tr[aria-hidden=true]:has([data-skeleton-bar])')).toHaveCount(
      3,
    );
    await expect(table.locator('tbody [role=status]')).toHaveCount(1);
  }
});

for (const [view, label] of [
  ['年度视角', '2026年'],
  ['月度视角', '2026年10月'],
  ['周度视角', /2026年10月.*W43/],
  ['日度视角', '2026年10月19日'],
])
  test(`APS intelligent workspace stays monthly independently of board: ${view}`, async (t) => {
    const { frame, errors, calls } = await mount(t, 'apsplan', 1280);
    const picker = frame.locator('[data-business-toolbar] .date-picker-button');
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await frame.getByRole('tab', { name: view, exact: true }).click();
    await expect(picker).toHaveText(label);
    await frame.getByRole('button', { name: '智能工作台', exact: true }).click();
    await expect(picker).toHaveText('2026年10月');
    await expect(frame.locator('.intelligent-section-heading').first()).toContainText('月度视角');
    await picker.click();
    const menu = frame.getByRole('menu', { name: '统计日期筛选' });
    await expect(menu.locator('.date-picker-day, .date-picker-week')).toHaveCount(0);
    await menu
      .locator('.date-picker-month')
      .getByRole('button', { name: '9月', exact: true })
      .click();
    await picker.click();
    await expect(picker).toHaveText('2026年9月');
    await expect
      .poll(() =>
        calls.some(
          (q) =>
            q.queryId === 'overview.production' &&
            q.parameters.start === '20260901' &&
            q.parameters.end_exclusive === '20260920',
        ),
      )
      .toBe(true);
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await expect(picker).toHaveText(label);
    await expect(frame.getByRole('tab', { name: view, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await frame.getByRole('button', { name: '智能工作台', exact: true }).click();
    await expect(picker).toHaveText('2026年9月');
    assert.deepEqual(errors, []);
  });

test('APS list expansion keeps loaded rows and collapse does not reread the workspace', async (t) => {
  let hold = false;
  const pending = [];
  t.after(() => pending.splice(0).forEach((resolve) => resolve()));
  const { frame, calls, errors } = await mount(t, 'apsplan', 1280, async (query, result) => {
    if (hold) await new Promise((resolve) => pending.push(resolve));
    if (query.queryId.endsWith('.production'))
      result.rows.forEach((row) =>
        Object.assign(row, {
          planned: 100,
          actual: 98,
          valid_records: 1,
          records: 1,
          source_basis: 'MES_QUANTITY',
        }),
      );
    if (query.parameters.product_categories_enabled)
      result.rows.forEach((row) => {
        row.item = '测试品项';
      });
    return result;
  });
  await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
  await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  const table = frame.locator('#category-operations .category-drill-table');
  const row = table.locator('.category-level').filter({ hasText: '汤圆' });
  await expect(row).toHaveCount(1);
  await frame.getByRole('tab', { name: '品类维度', exact: true }).click();
  await expect
    .poll(() => calls.some((query) => query.queryId === 'drill.product.production'))
    .toBe(true);
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  const before = await row.textContent();
  const count = calls.length;
  const budgets = () => calls.filter((q) => q.queryId === 'page.budget-performance').length;
  const initialBudgets = budgets();
  hold = true;
  await row.locator('.category-drill-toggle').click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(row).toHaveText(before);
  await expect(table.getByRole('status')).toHaveText('汤圆品项加载中');
  await expect(
    frame
      .locator('article.period-kpi-card')
      .filter({ hasText: '日排产计划达成率' })
      .locator('.kpi-value strong'),
  ).not.toHaveText('-');
  hold = false;
  pending.splice(0).forEach((resolve) => resolve());
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  assert.ok(calls.length > count, 'new branch still reads its own detail');
  assert.equal(budgets(), initialBudgets, 'branch expansion must not reread unrelated budget data');
  await expect(table.locator('.item-level').filter({ hasText: '测试品项' })).toBeVisible();
  const loadedCount = calls.length;
  await row.locator('.category-drill-toggle').click();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.locator('.category-drill-toggle').click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  assert.equal(calls.length, loadedCount, 'collapse/reopen must reuse the loaded branch');
  await frame.locator('body').evaluate(() => window.dispatchEvent(new Event('gea-page-refresh')));
  await expect.poll(budgets).toBeGreaterThan(initialBudgets);
  await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
  const beforeSession = budgets();
  hold = true;
  await frame
    .locator('body')
    .evaluate(() => window.dispatchEvent(new Event('gea-session-changing')));
  await expect(row).toHaveCount(0);
  await frame
    .locator('body')
    .evaluate(() => window.dispatchEvent(new Event('gea-session-changed')));
  await expect(row).toHaveCount(0);
  hold = false;
  pending.splice(0).forEach((resolve) => resolve());
  await expect(row).toHaveCount(1);
  await expect.poll(budgets).toBeGreaterThan(beforeSession);
  assert.deepEqual(errors, []);
});

for (const dimension of ['品类维度', '基地维度'])
  for (const width of [1280, 760])
    test(`APS drill skeleton covers category and material loading: ${dimension} ${width}px`, async (t) => {
      let hold = false;
      let holdComparison = false;
      const pending = [];
      t.after(() => pending.splice(0).forEach((resolve) => resolve()));
      const { page, frame, errors } = await mount(t, 'apsplan', width, async (query, result) => {
        if (
          hold ||
          (holdComparison &&
            query.queryId === 'drill.product.production' &&
            query.parameters.start !== '20261001')
        )
          await new Promise((resolve) => pending.push(resolve));
        result.rows.forEach((row) => {
          if (
            row.category &&
            (width === 1280 ||
              query.parameters.product_categories?.some(
                (value) => value === '汤圆' || value.endsWith('::汤圆'),
              ))
          )
            row.item = '测试品项';
          if (query.queryId === 'drill.product.production')
            Object.assign(row, {
              planned: 100,
              actual: 98,
              known_planned: 100,
              known_actual: 98,
              valid_records: 1,
              records: 1,
              invalid: 0,
              source_basis: 'MES_QUANTITY',
            });
          if (query.parameters.product_items_enabled) row.material = '测试物料组';
        });
        return result;
      });
      await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
      await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
      await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
      if (dimension === '基地维度') await selectProductionDimension(frame, dimension);
      await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
      const base = dimension === '基地维度';
      if (width === 1280)
        await frame
          .locator(base ? '#base' : '#category-operations')
          .getByRole('tab', { name: '日排产计划达成率', exact: true })
          .click();
      const table = frame.locator(
        base ? '#base .base-drill-table' : '#category-operations .category-drill-table',
      );
      const category = table
        .locator(base ? '.base-category-level' : '.category-level')
        .filter({ hasText: '汤圆' })
        .first();
      hold = true;
      await category.locator('.category-drill-toggle').click();
      const hasItems = width === 1280;
      const itemsLoading = table.getByRole('status', {
        name: hasItems ? '汤圆品项：其余指标读取中' : '汤圆品项加载中',
        exact: true,
      });
      if (hasItems) await expect(itemsLoading).toHaveCount(0);
      else await expect(itemsLoading).toBeVisible();
      await expect(category).toHaveAttribute('aria-busy', 'true');
      if (hasItems)
        await expect(category.locator('.category-drill-toggle svg')).toHaveCSS(
          'animation-duration',
          '1s',
        );
      else
        await expect(
          itemsLoading.locator('.category-drill-row').first().locator(':scope > span'),
        ).toHaveCount(await table.locator('.category-drill-head > *').count());
      const bar = hasItems
        ? category.locator('.category-drill-toggle svg')
        : itemsLoading.locator('[data-skeleton-bar]').first();
      await expect(bar).not.toHaveCSS('animation-name', 'none');
      await expect(bar).toHaveCSS('animation-duration', hasItems ? '1s' : '1.4s');
      await category.locator('.category-drill-toggle').click();
      await expect(itemsLoading).toHaveCount(0);
      await category.locator('.category-drill-toggle').click();
      if (hasItems) await expect(itemsLoading).toHaveCount(0);
      else await expect(itemsLoading).toBeVisible();
      hold = false;
      pending.splice(0).forEach((resolve) => resolve());
      await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
      await expect(itemsLoading).toHaveCount(0);
      const item = table
        .locator(base ? '.base-item-level' : '.item-level')
        .filter({ hasText: '测试品项' })
        .first();
      holdComparison = true;
      await item.locator('.category-drill-toggle').click();
      const materialLoading = table.getByRole('status', {
        name: '测试品项物料组：其余指标读取中',
        exact: true,
      });
      await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
      if (width === 760) {
        await expect(materialLoading).toHaveCount(0);
        holdComparison = false;
        pending.splice(0).forEach((resolve) => resolve());
        assert.deepEqual(errors, []);
        return;
      }
      await expect(materialLoading).toHaveCount(0);
      await expect(table.getByText('其余指标读取中', { exact: true })).toHaveCount(0);
      await expect(item.locator('.category-drill-toggle svg')).toHaveCSS(
        'animation-duration',
        '1s',
      );
      await expect(
        table.locator('.material-level').filter({ hasText: '测试物料组' }).first(),
      ).toBeVisible();
      await expect(
        table.locator('.material-level').filter({ hasText: '测试物料组' }).first(),
      ).toContainText('98.00%');
      await expect(item).toHaveAttribute('aria-busy', 'true');
      await expect(item.locator('.category-drill-toggle')).toBeFocused();
      const tabs = frame.locator(base ? '#base' : '#category-operations');
      await tabs.getByRole('tab', { name: '订单缺货量', exact: true }).click();
      await expect(materialLoading).toHaveCount(0);
      await expect(item).not.toHaveAttribute('aria-busy', 'true');
      await tabs.getByRole('tab', { name: '日排产计划达成率', exact: true }).click();
      await expect(materialLoading).toHaveCount(0);
      await expect(item).toHaveAttribute('aria-busy', 'true');
      if (process.env.AGENT_LAYOUT_EVIDENCE) {
        await mkdir(process.env.AGENT_LAYOUT_EVIDENCE, { recursive: true });
        await table.screenshot({
          path: process.env.AGENT_LAYOUT_EVIDENCE + `/aps-drill-loading-${dimension}-${width}.png`,
        });
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(item.locator('.category-drill-toggle svg')).toHaveCSS('animation-name', 'none');
      holdComparison = false;
      pending.splice(0).forEach((resolve) => resolve());
      await expect(materialLoading).toHaveCount(0);
      await expect(
        table.locator('.material-level').filter({ hasText: '测试物料组' }).first(),
      ).toBeVisible();
      assert.deepEqual(errors, []);
    });

for (const outcome of ['empty', 'failed'])
  test(`APS branch skeleton exits after ${outcome} detail response`, async (t) => {
    let hold = false;
    const pending = [];
    t.after(() => pending.splice(0).forEach((resolve) => resolve()));
    const { frame, errors } = await mount(t, 'apsplan', 1280, async (query, result) => {
      if (query.parameters.product_items_enabled) {
        if (hold) await new Promise((resolve) => pending.push(resolve));
        if (outcome === 'failed') throw Error('GEA_DATA_PERMISSION_DENIED');
        return { ...result, rows: [] };
      }
      result.rows.forEach((row) => {
        if (row.category) row.item = '测试品项';
      });
      return result;
    });
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
    const table = frame.locator('#category-operations .category-drill-table');
    await table
      .locator('.category-level')
      .filter({ hasText: '汤圆' })
      .locator('.category-drill-toggle')
      .click();
    await expect(table.getByRole('status')).toHaveCount(0);
    const item = table.locator('.item-level').filter({ hasText: '测试品项' }).first();
    hold = true;
    await item.locator('.category-drill-toggle').click();
    const loading = table.getByRole('status', { name: '测试品项物料组加载中', exact: true });
    await expect(loading).toBeVisible();
    hold = false;
    pending.splice(0).forEach((resolve) => resolve());
    await expect(loading).toHaveCount(0);
    await expect(item).not.toHaveAttribute('aria-busy', 'true');
    assert.deepEqual(errors, []);
  });

for (const width of [1280, 760])
  test(`APS material pagination uses shared footer inside the real board at ${width}px`, async (t) => {
    const { frame, errors } = await mount(t, 'apsplan', width, async (query, result) => {
      result.rows.forEach((row) => {
        if (row.category) row.item = '测试品项';
      });
      if (query.parameters.product_items_enabled)
        result.rows = result.rows.flatMap((row) =>
          Array.from({ length: 21 }, (_, index) => ({
            ...row,
            material: `测试物料组${String(index + 1).padStart(2, '0')}`,
          })),
        );
      return result;
    });
    await frame.getByRole('button', { name: '产销协同看板', exact: true }).click();
    await frame.getByRole('tab', { name: '生产视角', exact: true }).click();
    await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
    const table = frame.locator('#category-operations .category-drill-table');
    await table
      .locator('.category-level')
      .filter({ hasText: '汤圆' })
      .locator('.category-drill-toggle')
      .click();
    await expect(frame.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
    await table
      .locator('.item-level')
      .filter({ hasText: '测试品项' })
      .locator('.category-drill-toggle')
      .first()
      .click();
    const pager = table.getByRole('navigation', { name: '物料组分页' });
    await expect(pager).toBeVisible();
    await expect(table.locator('.material-level')).toHaveCount(10);
    await expect(pager.getByText('共 21 条')).toHaveCSS('font-size', '12px');
    await expect(pager.getByRole('button', { name: '下一页' })).toHaveCSS('height', '32px');
    await table.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    await expect
      .poll(() =>
        pager.evaluate((el) => {
          const outer = el.closest('.category-drill-table').getBoundingClientRect();
          return [...el.querySelectorAll('button')].every((button) => {
            const b = button.getBoundingClientRect();
            return b.left >= outer.left && b.right <= outer.right;
          });
        }),
      )
      .toBe(true);
    await pager.getByRole('button', { name: '下一页' }).click();
    await expect(table.locator('.material-level').first()).toContainText('测试物料组11');
    if (process.env.AGENT_LAYOUT_EVIDENCE) {
      await mkdir(process.env.AGENT_LAYOUT_EVIDENCE, { recursive: true });
      await pager.screenshot({
        path: process.env.AGENT_LAYOUT_EVIDENCE + `/board-pagination-${width}.png`,
      });
    }
    assert.deepEqual(errors, []);
  });

test('APS 汤圆生产规划按基地选版，展开和切换时保留正确维度', async (t) => {
  const { frame, errors } = await mount(t, 'apsplan', 1280, ({ queryId }, result) => {
    if (queryId === 'lantern.planning') {
      const common = { ...result.rows[0], month: '202610', category: '汤圆', invalid: 0 };
      result.rows = [
        {
          ...common,
          base: '华东',
          item: '甲',
          inbound_qty: 25,
          adjusted_plan_qty: 50,
          initial_plan_qty: 100,
          use_adjusted: 1,
        },
        {
          ...common,
          base: '华东',
          item: '乙',
          inbound_qty: 5,
          adjusted_plan_qty: 0,
          initial_plan_qty: 50,
          use_adjusted: 1,
        },
        {
          ...common,
          base: '郑州',
          item: '甲',
          inbound_qty: 10,
          adjusted_plan_qty: 0,
          initial_plan_qty: 150,
          use_adjusted: 0,
        },
      ];
    }
    return result;
  });
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dash = frame.locator('.lantern-dashboard');
  const tab = (name) => dash.getByRole('tab', { name, exact: true }).click();
  await tab('生产供应链');
  await expect(dash.locator('[data-metric="生产规划达成率"]')).toContainText('20.00');
  await tab('基地维度');
  await tab('生产规划达成率');
  const table = dash.locator('.lantern-sales-detail-table');
  await expect(table.getByRole('row', { name: /华东/ })).toContainText('60.00%');
  await expect(table.getByRole('row', { name: /华东/ })).toContainText('纠偏');
  await expect(table.getByRole('row', { name: /郑州/ })).toContainText('月初');
  await table.getByRole('button', { name: '展开郑州', exact: true }).click();
  await expect(table.locator('tr[data-depth="1"]').first()).toContainText('6.67%');
  await expect(table.getByRole('button', { name: '展开华东', exact: true })).toBeVisible();
  await tab('品类维度');
  await expect(table.getByRole('row', { name: /^汇总/ })).toContainText('20.00');
  assert.deepEqual(errors, []);
});

test('汤圆生产供应链的分析按钮在展开和收起时都贴齐卡片右侧', async (t) => {
  const { frame, page, errors } = await mount(t, 'apsplan', 1440);
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  await frame.getByRole('tab', { name: '生产供应链', exact: true }).click();
  const panel = frame.getByRole('region', { name: '汤圆指标分析' });
  const toggle = panel.getByRole('button');
  for (const width of [1440, 760, 320, 280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const expanded of ['true', 'false']) {
      await expect(toggle).toHaveAttribute('aria-expanded', expanded);
      const [card, title, button] = await Promise.all([
        panel.boundingBox(),
        panel.getByRole('heading').boundingBox(),
        toggle.boundingBox(),
      ]);
      const right = card.x + card.width - button.x - button.width;
      assert.ok(Math.abs(right - (title.x - card.x)) <= 1, `右边距 ${right}px，视口 ${width}px`);
      assert.ok(title.x + title.width <= button.x);
      assert.ok(Math.abs(title.y + title.height / 2 - button.y - button.height / 2) <= 1);
      await toggle.press('Enter');
      await expect(toggle).toBeFocused();
    }
  }
  assert.deepEqual(errors, []);
});

test('汤圆洞察等数据就绪再生成，保留并列、汇总和覆盖范围，展开不重复请求', async (t) => {
  const province = Promise.withResolvers();
  const summary = Promise.withResolvers();
  t.after(() => {
    province.resolve();
    summary.resolve();
  });
  const { frame, page, calls, insightCalls, errors } = await mount(
    t,
    'apsplan',
    1280,
    async ({ queryId }, result) => {
      if (queryId === 'lantern.budget')
        Object.assign(result.rows[0], { month: '202610', actual: 80000, budget: 100000 });
      if (queryId === 'lantern.province-budget') {
        await province.promise;
        result.rows = ['甲省区', '乙省区', '丙省区'].map((name, index) => ({
          ...result.rows[0],
          month: '202610',
          province: name,
          actual: index === 2 ? 100 : 50,
          budget: 100,
        }));
      }
      if (queryId === 'lantern.accuracy')
        Object.assign(result.rows[0], {
          province: '甲省区',
          shipped_qty: 0,
          submitted_plan_qty: 100,
          missing_ship_plan: 0,
        });
      if (queryId === 'lantern.amendment')
        Object.assign(result.rows[0], {
          province: '贵阳分仓',
          numerator: 4,
          denominator: 100,
          invalid: 0,
          unknown_quantity: 0,
        });
      if (queryId === 'lantern.open-orders-stock-date')
        Object.assign(result.rows[0], { day: '20261019' });
      if (queryId === 'lantern.open-orders')
        Object.assign(result.rows[0], { open_qty: 12000, shortage_qty: 2000, invalid: 0 });
      return result;
    },
    async () => {
      await summary.promise;
      return { answer: '**综合小结**\n先核对两个预算达成率并列最低的省区。' };
    },
  );
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const panel = frame.getByRole('region', { name: '汤圆指标分析' });
  const toggle = panel.getByRole('button');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toContainText('正在读取指标');
  await expect(panel).not.toContainText('暂无');
  assert.equal(insightCalls.length, 0);
  province.resolve();
  await expect.poll(() => insightCalls.length).toBe(1);
  const evidence = insightCalls[0].evidence;
  const budget = evidence.rankings.find((entry) => entry.name === '销售预算达成率');
  assert.equal(budget.coverage, 3);
  assert.equal(budget.value, '50.00%');
  assert.match(budget.area, /甲省区/);
  assert.match(budget.area, /乙省区/);
  assert.equal(evidence.totals.find((entry) => entry.name === '销售预算达成率').value, '80.00%');
  assert.equal(evidence.totals.find((entry) => entry.name === '未开订单量').value, '1.20万件');
  assert.equal(
    evidence.rankings.some((entry) => entry.name.startsWith('未开订单')),
    false,
  );
  await expect(panel).toContainText('正在生成');
  await expect(panel).toContainText('0.00%');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  summary.resolve();
  await toggle.click();
  await expect(panel).toContainText('先核对两个预算达成率并列最低的省区。');
  await expect(panel).not.toContainText('**');
  await expect(panel).not.toContainText('仅1条');
  await page.setViewportSize({ width: 412, height: 900 });
  await expect.poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  assert.equal(insightCalls.length, 1);
  assert.equal(calls.filter(({ queryId }) => queryId === 'lantern.province-budget').length, 1);
  assert.deepEqual(errors, []);
});

test('汤圆分析切换模块忽略迟到的销售小结，生产部分失败仍展示有效指标', async (t) => {
  const late = Promise.withResolvers();
  t.after(() => late.resolve());
  const { frame, insightCalls, errors } = await mount(
    t,
    'apsplan',
    1280,
    ({ queryId }, result) => {
      if (queryId === 'lantern.budget')
        Object.assign(result.rows[0], { month: '202610', actual: 80000, budget: 100000 });
      if (queryId === 'lantern.production')
        return { failure: { code: 'GEA_SQL_PERMISSION_DENIED', message: '当前账号暂无数据权限' } };
      if (queryId === 'lantern.planning')
        result.rows = ['华东', '华南'].map((base, index) => ({
          ...result.rows[0],
          base,
          adjusted_plan_qty: 100,
          use_adjusted: 1,
          inbound_qty: index ? 110 : 90,
          invalid: 0,
        }));
      return result;
    },
    async ({ evidence }) => {
      if (evidence.module === 'sales') {
        await late.promise;
        return { answer: '旧销售小结' };
      }
      return { answer: '两基地规划达成率偏离幅度相同。' };
    },
  );
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  await expect.poll(() => insightCalls.length).toBe(1);
  const dashboard = frame.locator('.lantern-dashboard');
  await dashboard.getByRole('tab', { name: '生产供应链', exact: true }).click();
  const panel = dashboard.getByRole('region', { name: '汤圆指标分析' });
  await expect(panel).toContainText('两基地规划达成率偏离幅度相同。');
  late.resolve();
  await expect(panel).toContainText('读取失败');
  await expect(panel).toContainText('90.00%');
  await expect(panel).toContainText('110.00%');
  await expect(panel).not.toContainText('旧销售小结');
  assert.deepEqual(
    insightCalls.map(({ evidence }) => evidence.module),
    ['sales', 'production'],
  );
  assert.deepEqual(errors, []);
});

test('汤圆洞察全部缺数不发起分析，刷新后只用新数据且忽略旧模板', async (t) => {
  let available = false;
  const { frame, page, insightCalls, errors } = await mount(
    t,
    'apsplan',
    1280,
    ({ queryId }, result) => {
      if (!queryId.startsWith('lantern.')) return result;
      if (available && queryId === 'lantern.province-budget') {
        Object.assign(result.rows[0], {
          month: '202610',
          province: '甲省区',
          budget: 100,
          actual: 75,
        });
        return result;
      }
      return { ...result, rows: [] };
    },
    async () => ({ answer: '**总量** 总量无法核对 **结构分析** 仅有1条记录' }),
  );
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const dashboard = frame.locator('.lantern-dashboard');
  const panel = dashboard.getByRole('region', { name: '汤圆指标分析' });
  await expect(panel).toContainText('当前没有可用于分析的指标');
  assert.equal(insightCalls.length, 0);
  available = true;
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:01Z'));
  await dashboard.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(panel).toContainText('综合小结暂不可用');
  await expect(panel).toContainText('75.00%');
  await expect(panel).not.toContainText('结构分析');
  assert.equal(insightCalls.length, 1);
  assert.deepEqual(errors, []);
});

test('汤圆销售提报按同期截止日下钻，保留零值并可查看未匹配销售组', async (t) => {
  const { frame, errors, calls } = await mount(
    t,
    'apsplan',
    1280,
    ({ queryId, parameters }, result) => {
      if (queryId === 'lantern.sales-org-accuracy.count')
        return { ...result, rows: [{ total: 3 }] };
      if (queryId === 'lantern.product-directory')
        return {
          ...result,
          rows: [
            { ...result.rows[0], sku: 'TY01', product_class: '基础', material_name: '汤圆甲' },
          ],
        };
      if (
        ![
          'lantern.accuracy',
          'lantern.sales-org-accuracy',
          'lantern.sales-org-sku-accuracy',
        ].includes(queryId)
      )
        return result;
      const row = {
        ...result.rows[0],
        month: parameters.start_month,
        region: '华东经销大区',
        province: '上海',
        sales_group: 'G01',
        sales_group_name: '上海组',
        sku: 'TY01',
        category: '汤圆',
        shipped_qty: { '2026-09-01': 30, '2025-10-01': 74 }[parameters.start_month] ?? 99,
        submitted_plan_qty: 100,
        missing_ship_plan: 0,
      };
      if (queryId !== 'lantern.sales-org-accuracy') return { ...result, rows: [row] };
      return {
        ...result,
        rows: [
          row,
          { ...row, sales_group: 'G02', sales_group_name: '零发货组', shipped_qty: 0 },
          {
            ...row,
            sales_group: '未编码·虚拟销售组10',
            sales_group_name: '虚拟销售组10',
            shipped_qty: null,
            missing_ship_plan: 0,
          },
        ],
      };
    },
  );
  await frame.getByRole('button', { name: '汤圆订制看板', exact: true }).click();
  const d = frame.locator('.lantern-dashboard');
  const table = d.getByRole('table', { name: '销售组织明细' });
  await d.getByRole('tab', { name: '销售提报达成率', exact: true }).click();
  for (const label of ['华东经销大区', '上海', '上海组', '基础'])
    await table.getByRole('button', { name: '展开' + label, exact: true }).click({ timeout: 5000 });
  const sku = table.getByRole('row', { name: /TY01/ });
  for (const value of ['99.00%', '30.00%', '74.00%']) await expect(sku).toContainText(value);
  const ends = calls
    .filter((c) => c.queryId === 'lantern.sales-org-sku-accuracy')
    .map((c) => c.parameters.end_exclusive);
  assert.ok(ends.includes('20260920') && ends.includes('20251020'), JSON.stringify(ends));
  await expect(table.getByRole('row', { name: /零发货组/ })).toContainText('0.00%');
  await expect(table).not.toContainText('虚拟销售组10');
  await d.getByRole('checkbox', { name: '显示无数据行' }).check();
  await expect(table.getByRole('row', { name: /虚拟销售组10/ })).toContainText('未匹配销售组');
  assert.deepEqual(errors, []);
});
