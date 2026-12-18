import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createWorkflow, routes } from './workflow.mjs';

const sample = JSON.parse(await readFile(new URL('./sample.json', import.meta.url)));
const pairs = Object.entries(sample).flatMap(([base, skus]) => skus.map((sku) => ({ base, sku })));
test('工厂范围由基地和品类确定', () => {
  assert.equal(pairs.length, 17);
  assert.deepEqual(routes({ base: '郑州', sku: '99000012', category: '调理肉制品' }), [
    '3001',
    'S101',
  ]);
  assert.deepEqual(routes({ base: '遂平', sku: '99000017' }), ['9001', '5001']);
  assert.throws(() => routes({ base: '未授权', sku: '99000012' }));
});
test(
  '隔离 PostgreSQL 验证日批、回查、再入、权限和手工同步',
  { skip: !process.env.SAP_DAILY_TEST_SOCKET },
  async (t) => {
    const host = process.env.SAP_DAILY_TEST_SOCKET;
    assert.ok(host.startsWith('/'));
    const pool = new pg.Pool({ host, database: 'sap_daily_test' });
    t.after(() => pool.end());
    await pool.query('CREATE SCHEMA IF NOT EXISTS data_service');
    await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    assert.equal(
      (await pool.query('SELECT count(*) AS n FROM data_service.sap_turnover_snapshot')).rows[0].n,
      '0',
    );
    const below = new Set(['99000002', '99000010', '99000013', '99000014', '99000015']);
    const rows = pairs
      .filter((r) => !below.has(r.sku))
      .map((r) => ({ ...r, category: r.sku === '99000012' ? '调理肉制品' : '其他' }));
    const bases = Object.keys(sample);
    const codes = new Map([
      ['3001:99000012', '04'],
      ['S101:99000012', '04'],
      ['5001:99000017', 'Z2'],
      ['8001:99000009', 'Z2'],
    ]);
    const protectedKeys = new Set(codes.keys());
    const writes = [];
    const signal = AbortSignal.timeout(20000);
    let broken = false;
    let day = '2026-12-16',
      failRead = false;
    const flow = createWorkflow({
      pool,
      enabled: true,
      now: () => new Date(day + 'T10:00:00+08:00'),
      read: async (p, s) => {
        if (failRead && s === '99000006') throw Error('断网');
        return codes.get(p + ':' + s) ?? '';
      },
      write: async (p, s, c) => {
        const key = p + ':' + s;
        writes.push(key);
        codes.set(key, c);
        return true;
      },
      load: async () => {
        assert.equal((await flow.list(bases)).kind, 'updating');
        assert.equal((await flow.run('scheduler', signal)).kind, 'updating');
        await assert.rejects(flow.change('user', { action: 'invalid' }, signal));
        if (broken) throw Error('快照不完整');
        return {
          date: day,
          businessDate: day,
          rows:
            day === '2026-12-16'
              ? rows
              : rows.filter((r) =>
                  ['99000003', '99000006', '99000008', '99000005', '99000011'].includes(r.sku),
                ),
        };
      },
      authorize: async (_, items) => new Set(items.map((r) => r.base + ':' + r.sku)),
    });
    assert.equal((await flow.list(bases)).kind, 'empty');
    const today = await flow.run('scheduler', signal);
    assert.deepEqual(
      [today.candidates, today.materials, today.frozen, today.skipped, today.visible],
      [12, 14, 10, 4, 11],
    );
    const list = await flow.list(bases);
    await flow.run('scheduler', signal);
    assert.equal(writes.length, 10);
    assert.equal((await flow.list(bases, list.revision)).kind, 'same');
    const change = (snapshot, sku, action) => {
      const r = snapshot.rows.find((x) => x.sku === sku);
      const { plant, version } = r.plants[0];
      return flow.change(
        'user',
        { plant, version, base: r.base, sku, action, batchId: snapshot.batchId },
        signal,
      );
    };
    await assert.rejects(change(list, '99000012', 'unfreeze'));
    await change(list, '99000001', 'unfreeze');
    await assert.rejects(change(list, '99000001', 'unfreeze'));
    const fresh = await flow.list(['华东']);
    assert.equal(fresh.rows.find((r) => r.sku === '99000001').plants[0].code, '');
    await change(fresh, '99000001', 'freeze');
    day = '2026-12-17';
    broken = true;
    const priorWrites = writes.length;
    await assert.rejects(flow.run('scheduler', signal), /快照不完整/);
    assert.equal(writes.length, priorWrites);
    assert.equal((await flow.list(bases)).batchId, list.batchId);
    broken = false;
    const next = await flow.run('scheduler', signal);
    assert.deepEqual([next.unfrozen, next.frozen], [10, 5]);
    await assert.rejects(change(list, '99000003', 'unfreeze'));
    day = '2026-12-18';
    codes.set('6001:99000003', 'Z2');
    const last = await flow.run('scheduler', signal);
    assert.equal(last.unfrozen, 4);
    assert.equal(codes.get('6001:99000003'), 'Z2');
    assert.ok(writes.every((k) => !protectedKeys.has(k)));
    failRead = true;
    await assert.rejects(change(await flow.list(bases), '99000006', 'unfreeze'));
    const active = await flow.list(bases);
    assert.equal(active.rows.length, 3);
  },
);
