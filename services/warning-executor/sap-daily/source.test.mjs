import { test } from 'node:test';
import assert from 'node:assert/strict';
import './build.mjs';
const { loadSource } = await import('./dist/source.mjs');
function run(fault = '', day = '2026-12-18') {
  const next = day.endsWith('21');
  const version = next ? '月初' : '纠偏';
  const meta = {
    batch_id: 'inventory_20261218090000000000',
    business_date: day,
    stock_date: day,
    target_month: next ? '2027-01-01' : '2026-12-01',
    default_inventory_version: version,
    plan_scope_locked: 1,
  };
  const products = ['华东', '华南', '西南', '遂平', '郑州', '华东', '华东'].map((base, i) => ({
    base,
    sku: String(99000001 + i),
    material_name: '测试',
    category: '汤圆',
  }));
  const facts = products.map(({ base, sku }, i) => ({
    base,
    sku,
    effective_version: i === 1 ? (next ? '滚动' : '月初') : version,
    inventory: 240,
    final_target: 120,
    daily_outbound: 10,
    current_days: 24,
    target_days: 12,
  }));
  facts[5].current_days = 23.99999;
  facts[6].target_days = null;
  if (fault === 'boundary') {
    Object.assign(facts[5], { inventory: null, current_days: null });
    Object.assign(facts[6], { inventory: 10, current_days: 1, final_target: 0, target_days: 0 });
  } else if (fault === 'both-null') {
    Object.assign(facts[6], { inventory: null, current_days: null, final_target: null });
  }
  if (fault === 'mix') facts[5].effective_version = '月初';
  if (fault === 'missing-outbound') facts[5].daily_outbound = null;
  if (fault === 'zero-outbound')
    Object.assign(facts[5], { daily_outbound: 0, current_days: null, target_days: null });
  if (fault === 'missing') facts.pop();
  if (fault === 'stale') meta.stock_date = '2026-12-16';
  let reads = 0;
  return loadSource(
    async ({ sql }) => {
      let rows;
      if (sql.includes('daily_outbound')) rows = facts;
      else if (sql.includes('AS production_day'))
        rows = [{ base: '华东', sku: '99000001', production_day: '20261219', qty: 20 }];
      else if (sql.includes('FROM lines AS t')) rows = [{ base: '华东', sku: '99000001', qty: 50 }];
      else if (sql.includes('bundle_part')) rows = [{ ...meta, bundle_part: '0' }];
      else if (sql.includes('plan_scope_locked')) {
        reads++;
        rows = [
          fault === 'replace' && reads > 1
            ? { ...meta, batch_id: 'inventory_20261218095500000000' }
            : meta,
        ];
      } else if (sql.startsWith('SELECT COUNT(*) AS total')) rows = [{ total: products.length }];
      else if (sql.includes('m.material_name AS material_name')) rows = products;
      else throw Error(sql.slice(0, 100));
      return { rows, returnedColumns: Object.keys(rows[0]), rejectedColumns: [] };
    },
    new Date(day + 'T10:00:00+08:00'),
    AbortSignal.timeout(5000),
  );
}
test('按页面出库口径比较未舍入周转，等于周五门槛和目标周转缺失均入选', async () => {
  const data = await run();
  assert.equal(data.threshold, 24);
  assert.equal(data.rows.length, 6);
  assert.equal(data.rows[0].demand, 10);
  assert.equal(data.rows[0].days, 24);
  assert.equal(data.rows.at(-1).targetDays, null);
  assert.equal(
    data.rows.some((row) => row.sku === '99000006'),
    false,
  );
});
test('日批只缺当前周转时排除，目标为零或两项都为空时入选', async () => {
  const data = await run('boundary');
  assert.equal(
    data.rows.some((row) => row.sku === '99000006'),
    false,
  );
  assert.equal(data.rows.find((row) => row.sku === '99000007')?.targetDays, 0);
  const missing = await run('both-null');
  assert.equal(missing.rows.find((row) => row.sku === '99000007')?.days, null);
});
test('21日起选次月，跨年允许不同基地分别取月初和滚动', async () => {
  const data = await run('', '2026-12-21');
  assert.equal(data.plan.month, '2027-01-01');
  assert.equal(data.threshold, 21);
  assert.equal(data.rows.length, 7);
});
test('已选版却缺上游出库量时中止，明确为零时按目标周转为空处理', async () => {
  await assert.rejects(run('missing-outbound'), /缺上游日均出库量/);
  const data = await run('zero-outbound');
  assert.equal(data.rows.find((row) => row.sku === '99000006')?.demand, 0);
});
test('陈旧快照、同基地混版、明细漏行、读取期间切换批次均中止', async () => {
  await assert.rejects(run('stale'), /未就绪/);
  await assert.rejects(run('mix'), /基地计划版本异常/);
  await assert.rejects(run('missing'), /未完整返回/);
  await assert.rejects(run('replace'), /批次已变化/);
});

test('日批明细从已选快照取出库量，仅补读排产和在途', async () => {
  const data = await run();
  const projections = await data.forecast(data.rows);
  const first = projections.get('华东:99000001');
  assert.deepEqual(
    first.slice(0, 3).map((d) => d.days),
    [28, 29, 28],
  );
  assert.ok(first.every((d) => d.demand === 10 && d.version === '纠偏'));
  assert.equal(projections.get('华南:99000002')[0].days, 23);
});
