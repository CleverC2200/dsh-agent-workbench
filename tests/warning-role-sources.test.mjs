import test from 'node:test';
import assert from 'node:assert/strict';
import { warningMetricInfo } from '../business/shared/warning-metrics.mjs';
import { additionalRoleMetrics, roleProfile, roleScopes } from '../business/shared/role-rules.mjs';
import { roleMetrics, roleInput, verifyRole, roleCard } from '../src/role-warning.mjs';
import { judgeRole, rolePeriod } from '../src/role-judgement.mjs';
import { createGeaRoleAccess, supportedRoleMetrics } from '../src/role-gea.mjs';

const members = additionalRoleMetrics.map(warningMetricInfo);
const meta = (row) => members.find((m) => roleProfile(m).row === row);
const scopes = async () => ({
  rows: [
    {
      category: '汤圆',
      base: '华东',
      region_id: 'R',
      region_name: '华东大区',
      province_id: 'P',
      province_name: '江苏',
      branch_id: 'A3',
      branch_name: '南京分仓',
    },
  ],
});
const labels = { 品类: '汤圆', 基地: '华东', 大区: '华东大区', 省区: '江苏', 分仓: 'A3' };
const draft = (m, axis) => ({
  metricName: m.selectionName,
  dimension: axis,
  scope: Object.fromEntries(axis.split('*').map((d) => [d, '全部'])),
  ...(roleProfile(m).custom ? { thresholds: { warning: 2, severe: 4 } } : {}),
});
const check = (row, v, expected, extra = {}, axis = '品类', date = '2026-12-21') => {
  const m = meta(row);
  const result = judgeRole(
    { ...m, dimensions: [axis], thresholds: { warning: 2, severe: 4 } },
    { value: v, ...extra },
    date,
  );
  assert.equal(result.level, expected, row + ' · ' + v);
};
test('边界按原值判定，区分周转、差额、库存量、动态时间与非百分比单位', () => {
  for (const [row, low, high] of [
    [6, 90, 95],
    [7, 90, 95],
    [8, 90, 95],
    [12, 95, 99],
    [13, 75, 80],
    [14, 90, 92],
    [15, 65, 70],
  ]) {
    check(row, low, [6, 7, 8].includes(row) ? '预警' : '严重');
    check(row, high, '预警');
    check(row, high + 0.001, '健康');
  }
  check(11, 96, '预警');
  check(11, 98, '健康');
  for (const row of [18, 19]) {
    for (const [x, y] of [
      [45, '严重'],
      [47, '预警'],
      [47.01, '健康'],
    ])
      check(row, x, y, {}, '品类', '2026-02-15');
  }
  for (const [r, w, s] of [
    [21, 33, 104],
    [26, 60, 90],
    [50, 30, 60],
    [161, 30, 60],
  ]) {
    check(r, w - 1, '健康');
    check(r, w, '预警');
    check(r, s, '严重');
  }
  check(21, 103, '预警');
  check(50, 60, '预警', {}, '分仓');
  for (const r of [23, 30]) {
    check(r, 60, '预警');
    check(r, 100, '健康');
    check(r, 59, '严重');
  }
  check(24, 30, '预警', { change: -50, idleDays: 1 });
  check(24, 0, '严重', { idleDays: 15 });
  check(24, 0, '预警', { idleDays: 7 });
  check(24, 10, '暂无数据', { idleDays: 1 });
  for (const r of [33, 38]) {
    check(r, 0, '健康');
    check(r, 10, '预警');
    check(r, 10.01, '严重');
  }
  for (const r of [46, 105, 106]) {
    check(r, -2, '预警');
    check(r, -4, '严重');
    check(r, 1.99, '健康');
  }
  for (const [v, r] of [
    [9, '预警'],
    [10, '健康'],
    [11, '健康'],
    [12, '预警'],
    [12.01, '严重'],
  ])
    check(48, v, r, { total: 10 });
  check(48, 1, '暂无数据', { total: 0 });
  for (const r of [51, 52, 59]) {
    check(r, 0, '健康');
    check(r, 2, '预警');
    check(r, 4, '严重');
  }
  check(56, 0, '健康', { total: 0 });
  check(56, 1, '预警', { total: 2 });
  check(56, 2, '严重', { total: 2 });
  check(56, 2, '暂无数据');
  check(56, 1, '严重', { total: 0 });
  for (const r of [57, 58]) {
    check(r, -3, '健康');
    check(r, 3, '健康');
    check(r, -3.01, '预警');
    check(r, 4, '预警');
  }
  check(130, -10, '健康');
  check(130, 20, '严重');
  check(130, -11, '预警');
  check(156, 97, '健康');
  check(156, 103.1, '预警');
  check(156, 110.1, '严重');
  for (const r of [172, 173]) {
    check(r, 2, '预警', { total: 100 });
    check(r, 4, '预警', { total: 100 });
    check(r, 4.01, '严重', { total: 100 });
  }
  check(173, 0, '暂无数据', { total: 0 });
});
test('禁止给固定规则改阈值，也不能用空值、负数、倒置、非整数个数和超过百分之百的阈值启用', async () => {
  for (const [r, thresholds] of [
    [12, { warning: 1, severe: 2 }],
    [46, undefined],
    [51, { warning: '', severe: 2 }],
    [46, { warning: -2, severe: 3 }],
    [46, { warning: 4, severe: 4 }],
    [52, { warning: 33, severe: 101 }],
    [59, { warning: 1.1, severe: 3 }],
  ]) {
    await assert.rejects(
      roleMetrics([{ ...draft(meta(r), '品类'), thresholds }], scopes),
      /阈值|固定规则/,
    );
  }
  await assert.rejects(roleMetrics([draft(meta(11), '分仓')], scopes), /维度/);
});
test('33 项新增指标的全部 80 个维度逐个保存、授权、取数、核对证据，分仓按编码匹配', async () => {
  assert.equal(supportedRoleMetrics.length, 38);
  let count = 0;
  for (const m of members) {
    for (const axis of roleScopes(m)) {
      count++;
      const profile = roleProfile(m);
      const owner = { id: 'a', key: 'k' },
        recipient = { name: '测试', id: 'b' };
      const metrics = await roleMetrics([draft(m, axis)], scopes);
      const task = { id: 't', owner, recipient, metrics };
      const run = { id: 's', sessionId: 'unique', at: '2026-12-20T17:00:00Z', runKey: 'daily' };
      const [start, end] = rolePeriod(profile, '2026-12-21');
      const access = createGeaRoleAccess({
        scopes,
        authority: async (input) => {
          assert.deepEqual(input.items, [{ row: profile.row, scope: axis }]);
          if (input.operation === 'warning-access') return { allowed: true };
          assert.equal(input.operation, 'warning-role-batch');
          return {
            allowed: true,
            results: [
              {
                code: m.recordId,
                scope: axis,
                queryRef: 'q',
                start,
                end,
                complete: true,
                rows: [
                  {
                    labels: axis.split('*').map((d) => labels[d]),
                    value: 5,
                    total: 100,
                    change: -35,
                    idleDays: 1,
                  },
                ],
              },
            ],
          };
        },
      });
      assert.equal(await access.authorize({ owner, task }), true);
      access.bind(task, run, new AbortController().signal);
      const result = JSON.parse(await access.query('unique', 's'));
      const proof = await access.evidence({ sessionId: 'unique', executionId: 's' });
      const reading = verifyRole(roleInput(task, run), result, proof);
      assert.equal(reading.status, '成功', m.selectionName);
      if (axis === '分仓') assert.equal(reading.metrics[0].objects[0].objectName, '南京分仓');
      if (reading.abnormal) assert.ok(roleCard({ roleResult: reading }).elements.length);
      access.release('unique');
    }
  }
  assert.equal(count, 80);
});
test('跨月首日不倒置经销商累计指标和昨日快照，闰年滚动 30 天保留真实跨度', () => {
  assert.deepEqual(rolePeriod(roleProfile(meta(23)), '2027-01-01'), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(rolePeriod(roleProfile(meta(173)), '2027-01-01'), ['2026-12-31', '2026-12-31']);
  assert.deepEqual(rolePeriod(roleProfile(meta(24)), '2024-03-01'), ['2024-01-31', '2024-02-29']);
});
test('跨月混合任务按来源隔离。没有完整业务日、无目录交集时，库存快照仍可预警', async () => {
  const owner = { id: 'operator', key: 'k' },
    recipient = { name: '测试', id: 'b' };
  const metrics = await roleMetrics(
    [
      draft(meta(46), '基地'),
      draft(meta(172), '基地'),
      { metricName: '作废率', dimension: '品类', scope: { 品类: '全部' } },
    ],
    scopes,
  );
  const task = { id: 'role', owner, recipient, metrics };
  const run = { id: 's', sessionId: 'first', at: '2026-12-31T17:00:00Z', runKey: 'daily' };
  const access = createGeaRoleAccess({
    scopes,
    authority: async (input) => {
      if (input.operation === 'warning-access') return { allowed: input.withOrders };
      if (input.operation === 'warning-measure')
        return {
          allowed: true,
          complete: false,
          scope: '品类',
          code: 'cancellation',
          reason: '本月暂无已截止的完整业务日',
          queryRef: 'empty',
        };
      return {
        allowed: true,
        results: [
          {
            scope: '基地',
            queryRef: 'q',
            code: meta(46).recordId,
            complete: true,
            start: input.date,
            end: input.date,
            rows: [{ labels: ['目录外'], value: 1000 }],
          },
          {
            scope: '基地',
            queryRef: 'q2',
            code: meta(172).recordId,
            complete: true,
            start: '2026-12-31',
            end: '2026-12-31',
            rows: [{ labels: ['华东'], value: 5 }],
          },
        ],
      };
    },
  });
  assert.equal(await access.authorize({ owner, task }), true);
  access.bind(task, run, new AbortController().signal);
  const result = JSON.parse(await access.query('first', 's'));
  const proof = await access.evidence({ sessionId: 'first', executionId: 's' });
  const reading = verifyRole(roleInput(task, run), result, proof);
  assert.equal(reading.status, '部分成功');
  assert.equal(reading.outsideDirectory, 1);
  assert.deepEqual(
    reading.metrics.map((m) => m.level),
    ['暂无数据', '严重', '暂无数据'],
  );
  assert.equal(reading.abnormal, 1);
  assert.doesNotMatch(JSON.stringify(roleCard({ roleResult: reading })), /目录外/);
  access.release('first');
});
