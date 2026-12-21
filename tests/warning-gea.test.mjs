import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeaRoleAccess } from '../src/role-gea.mjs';
import { roleMetrics, roleInput, verifyRole, roleCard } from '../src/role-warning.mjs';
const org = { region_id: 'A', region_name: '华东', province_id: 'JS', province_name: '江苏' };
const fact = (label, value) => ({
  labels: [label],
  value,
  target: '<6%',
  unit: '%',
  denominator: value === null ? 0 : 100,
  reason: value === null ? '分母为零' : null,
});
async function fixture(
  rows,
  { directory = [org], dimension = '省区', id = '全部', end = '2026-12-20' } = {},
) {
  const scopes = async () => ({ rows: directory });
  const grants = [];
  const provider = createGeaRoleAccess({
    scopes,
    authority: async (input) => {
      if (input.operation === 'warning-access') {
        grants.push(input);
        return { allowed: true };
      }
      return {
        allowed: true,
        code: 'cancellation',
        queryRef: 'q',
        start: '2026-12-01',
        end,
        complete: true,
        rows,
      };
    },
  });
  const owner = { key: 'setting', id: 'a' },
    recipient = { id: 'b', name: '周经理' };
  const metrics = await roleMetrics(
    [{ metricName: '作废率', dimension, scope: { [dimension]: id } }],
    scopes,
  );
  const task = { owner, recipient, id: 't', metrics };
  const run = { id: 'execution', at: '2026-12-21T01:10:00Z', runKey: 'daily', sessionId: 's' };
  provider.bind(task, run, new AbortController().signal);
  async function read() {
    const result = JSON.parse(await provider.query('s', 'execution'));
    const proof = await provider.evidence({ sessionId: 's', executionId: run.id });
    return verifyRole(roleInput(task, run), result, proof);
  }
  return { read, provider, task, owner, grants };
}
test('全部省区仅包含授权目录内的同级对象，保留缺数与排除计数，不泄露目录外数据', async () => {
  const f = await fixture([fact('江苏', 12), fact('江苏分仓', 95), fact('浙江', null)], {
    directory: [org, { ...org, province_id: 'ZJ', province_name: '浙江' }],
  });
  const r = await f.read();
  assert.equal(r.status, '部分成功');
  assert.equal(r.outsideDirectory, 1);
  assert.equal(r.objectGaps, 1);
  assert.deepEqual(
    r.metrics[0].objects.map((o) => o.objectId),
    ['JS', 'ZJ'],
  );
  assert.doesNotMatch(JSON.stringify(r), /江苏分仓/);
  assert.doesNotMatch(JSON.stringify(roleCard({ roleResult: r })), /江苏分仓/);
});
test('无编码、同名多编码、全无交集、重复对象及统计期错位均不能确认为成功', async () => {
  for (const [rows, opts] of [
    [[fact(null, 1)]],
    [[fact('江苏', 1)], { directory: [org, { ...org, province_id: 'JS2' }] }],
    [[fact('江苏分仓', 1)]],
    [[fact('江苏', 3), fact('江苏', 4)]],
    [[fact('江苏', 5)], { end: '2026-12-19' }],
  ]) {
    const f = await fixture(rows, opts);
    await assert.rejects(f.read(), { code: 'ROLE_REVIEW' });
  }
});
test('分母为零且未分配品类仍记录原因，不伪造对象 ID，也不丢失其余异常', async () => {
  const f = await fixture([fact(null, null), fact('汤圆', 11), fact('饺子', 0)], {
    dimension: '品类',
    directory: [{ category: '汤圆' }],
  });
  const result = await f.read();
  assert.equal(result.objectGaps, 1);
  assert.equal(result.metrics[0].unassigned.length, 1);
  assert.equal(result.metrics[0].objects.length, 2);
  assert.equal(result.metrics[0].level, '严重');
  assert.equal(result.metrics[0].objects[1].level, '健康');
});
test('同一次列表按接收人复用授权，下一次列表和发送重新核验，省区不升级到大区', async () => {
  const { provider, owner, task, grants } = await fixture([]);
  const historyCache = new Map();
  for (const cache of [historyCache, historyCache, new Map(), undefined])
    assert.equal(await provider.authorize({ owner, task, historyCache: cache }), true);
  assert.equal(grants.length, 3);
  const delivery = {
    task: { owner, metric: '作废率', scope: '省区' },
    recipient: { receiveId: 'b', recipientName: '周经理' },
    objectKey: 'JS',
    objectName: '江苏',
  };
  assert.equal(await provider.authorizeObject({ ...delivery, objectKey: 'A' }), false);
  assert.equal(await provider.authorizeObject({ ...delivery, objectName: '其他' }), false);
  assert.equal(await provider.authorizeObject(delivery), true);
  assert.equal(grants.length, 4);
});
