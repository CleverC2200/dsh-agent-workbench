import test from 'node:test';
import assert from 'node:assert/strict';
import { batchesFor, overview } from '../business/inventory-apsplan/source/app/warning-batches.js';
const at = '2026-12-24 10:30:00',
  now = Date.parse('2026-12-24T10:40:00+08:00');
const run = { taskId: 't1', id: '1', name: '订单满足率', status: '成功', at };
const task = { id: 't1', enabled: true };
const batchId = 'a'.repeat(32);
const job = { runId: '1', receiveId: 'u1', recipientName: '甲', status: '发送失败', batchId };
const summary = (rows, settings = {}) =>
  overview(rows, { kind: '全部类型', days: 1, status: 0, query: '', ...settings }, now);
const group = (jobs, t = task, eventStatus = '活跃') =>
  batchesFor([run], [{ monitorId: task.id, notifications: jobs, eventStatus }], [t]);
test('按上海计划日期取今天、近7天和近30天，保留零应发检测', () => {
  const dates = [
    '2026-12-23T15:59:59Z',
    '2026-12-23T16:00:00Z',
    '2026-12-18',
    '2026-12-17',
    '2026-11-25',
    '2026-11-24',
  ];
  const rows = batchesFor(
    dates.map((plannedAt, id) => ({ ...run, id, plannedAt })),
    [],
    [],
  );
  for (const [days, n] of [
    [1, 1],
    [7, 3],
    [30, 5],
  ])
    assert.equal(summary(rows, { days }).rows.length, n);
  assert.equal(summary(rows).rate, '—');
});
test('状态筛选保留混合批次，按接收人搜索只计相关投递，测试与取消不计', () => {
  const rows = group([
    job,
    job,
    {
      ...job,
      batchId: 'b',
      recipientName: '乙',
      receiveId: 'u2',
      status: '已发送',
      messageId: 'om_1',
    },
    { ...job, batchId: 'c', kind: 'test' },
    { ...job, batchId: 'd', status: '已取消' },
  ]);
  const result = summary(rows, { status: 2 });
  assert.deepEqual(result.counts, [1, 1, 0, 0]);
  assert.equal(result.rows[0].jobs.length, 2);
  assert.equal(result.rate, '50.0%');
  assert.deepEqual(summary(rows, { query: '乙' }).counts, [1, 0, 0, 0]);
  assert.equal(summary(rows, { status: 4 }).rows.length, 0);
});
test('批量发送前按接收渠道合并，同收件人不同凭据保持独立', () => {
  const pending = { ...job, id: 'a', batchId: null, status: '待发送' };
  assert.deepEqual(
    summary(
      group([
        pending,
        { ...pending, id: 'b' },
        { ...pending, id: 'c', credentialProfile: 'other' },
      ]),
    ).counts,
    [0, 0, 0, 2],
  );
});
test('回执不明确、配置停用或事件已关闭时不能重试', () => {
  const allow = (...args) => !!group(...args)[0].jobs[0].retryable;
  assert.ok(allow([job]));
  assert.ok(!allow([job], { ...task, enabled: false }));
  assert.ok(!allow([job], task, '已关闭'));
  assert.ok(!allow([{ ...job, messageId: 'om_1' }]));
  assert.deepEqual(
    summary(
      group([{ ...job, status: '已发送', transport: 'shared-feishu-app', messageId: 'invalid' }]),
    ).counts,
    [0, 0, 1, 0],
  );
});
test('角色汇总按卡片计一次，失败检测不增加应发', () => {
  const role = {
    ...run,
    kind: 'role',
    recipient: { name: '乙', id: 'u2' },
    delivery: { status: '已发送', messageId: 'om_sent' },
    metrics: [{ metricName: '甲' }, { metricName: '乙' }],
  };
  const rows = batchesFor([role, { ...role, id: '2', status: '失败' }], [], [task]);
  assert.deepEqual(summary(rows).counts, [1, 0, 0, 0]);
  assert.equal(summary(rows, { kind: '指标预警' }).rows.length, 0);
});

test('角色预警超时未发保留在应发和失败中，不允许直接补发', () => {
  const rows = batchesFor(
    [
      {
        ...run,
        kind: 'role',
        delivery: {
          id: 'expired',
          status: '未发送',
          reason: '待发超过一小时，请重新检测以免推送过期数据',
        },
      },
    ],
    [],
    [task],
  );
  assert.deepEqual(summary(rows).counts, [0, 1, 0, 0]);
  assert.equal(rows[0].jobs[0].retryable, false);
});
