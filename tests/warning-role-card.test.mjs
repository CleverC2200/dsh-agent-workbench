import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyRole, roleCard, compareRoleReadings } from '../src/role-warning.mjs';

function fixture(levels) {
  const metrics = levels.map((_, i) => ({
    metricId: String(i),
    metricName: '指标' + i,
    scope: { 品类: '全部' },
    dimensions: ['品类'],
    unit: '%',
    ruleVersion: '1',
  }));
  const execution = { executionId: 'run', taskId: 'task' };
  const input = {
    ...execution,
    executionTime: '2026-12-21T09:00:00+08:00',
    metrics,
    recipient: { id: '1', name: '收件人' },
  };
  const result = {
    ...execution,
    status: 'ok',
    metrics: metrics.map((m, i) => ({
      ...m,
      level: levels[i][0],
      objects: levels[i].map((level, n) => ({
        objectId: String(n + 1),
        objectName: '品类' + n,
        objectType: '品类',
        level,
        dimensionIds: { 品类: String(n + 1) },
        unit: '%',
        actualValue: level === '暂无数据' ? null : 90,
        missingReason: level === '暂无数据' ? '数据未同步' : null,
        targetValue: 95,
        targetOperator: '≥',
        dataDate: '2026-12-20',
      })),
    })),
  };
  const evidence = {
    ...execution,
    recipientId: '1',
    complete: true,
    metrics: result.metrics.map((m) => ({
      ...m,
      queryRef: 'query',
      complete: true,
      rows: structuredClone(m.objects),
    })),
  };
  return { input, result, evidence };
}
test('角色卡按指标最高等级计数，按对象计算缺口和剩余数', () => {
  const { input, result, evidence } = fixture([
    ['预警', '暂无数据'],
    ['严重', '严重'],
    ['预警'],
    ['严重'],
    ['健康'],
  ]);
  const actual = 93.80969875091844;
  result.metrics[0].objects[0].actualValue = actual;
  evidence.metrics[0].rows[0].actualValue = actual;
  const verified = verifyRole(input, result, evidence);
  assert.equal(verified.status, '部分成功');
  const card = roleCard({
    roleResult: verified,
    taskId: 'task',
    id: 'run',
    recipient: input.recipient,
  });
  assert.equal(card.header.title.content, '产销协同预警 · 4 项指标异常');
  const text = card.elements[0].text.content;
  assert.equal(verified.metrics[0].objects[0].actualValue, actual);
  assert.match(text, /93\.81%/);
  assert.doesNotMatch(text, /93\.809/);
  for (const phrase of [
    '收件人，请优先核查品类0的指标1',
    '严重 2 · 预警 2 · 健康 1',
    '执行时间 2026-12-21 09:00:00',
    '缺数对象 1 个',
    '另有 2 条异常明细',
    '2026-12-20',
    '目标 ≥95%',
    'task / run',
  ])
    assert(text.includes(phrase), phrase);
  assert(!text.includes('指标2'));
  assert(!text.includes('暂无数据 0'));
});
test('健康和全部缺数均不构建消息，凭证空白和无效日期不参与判断', () => {
  for (const level of ['健康', '暂无数据']) {
    const { input, result, evidence } = fixture([[level]]);
    const r = verifyRole(input, result, evidence);
    assert.equal(r.status, level === '健康' ? '成功' : level);
    assert.throws(() => roleCard({ roleResult: r }), /取数凭证/);
  }
  const { input, result, evidence } = fixture([['严重']]);
  evidence.metrics[0].queryRef = ' ';
  assert.throws(() => verifyRole(input, result, evidence), /取数凭证/);
  evidence.metrics[0].queryRef = 'query';
  evidence.metrics[0].rows[0].dataDate = result.metrics[0].objects[0].dataDate = '2026-02-30';
  assert.throws(() => verifyRole(input, result, evidence), /取数凭证/);
});
test('人员预警只采用凭证中的缺数原因，缺少凭证时不接受模型自报', () => {
  const { input, result, evidence } = fixture([['严重', '暂无数据'], ['健康']]);
  result.metrics[0].objects[1].missingReason = '编造原因';
  const receipt = verifyRole(input, result, evidence);
  assert.equal(receipt.metrics[0].objects[1].missingReason, '数据未同步');
  delete evidence.metrics[0].rows[1].missingReason;
  assert.throws(() => verifyRole(input, result, evidence), /取数凭证/);
});
test('单指标未命中授权对象要有凭证和原因，仍按其他指标异常发送', () => {
  const { input, result, evidence } = fixture([['严重'], ['暂无数据']]);
  const m = result.metrics[1],
    proof = evidence.metrics[1];
  m.objects = [];
  m.missingReason = '未命中对象';
  proof.rows = [];
  assert.throws(() => verifyRole(input, result, evidence), /取数凭证/);
  proof.missingReason = m.missingReason;
  const receipt = verifyRole(input, result, evidence);
  assert.equal(receipt.status, '部分成功');
  assert.equal(receipt.counts.暂无数据, 1);
  assert.equal(receipt.abnormal, 1);
});

test('只比较相邻且口径相同的有效结果，缺数不算恢复且下次不跨缺口计算', () => {
  const reading = (level) => {
    const { input, result, evidence } = fixture([[level]]);
    return { roleResult: verifyRole(input, result, evidence), recipient: input.recipient };
  };
  const first = reading('严重'),
    healthy = reading('健康'),
    gap = reading('暂无数据');
  const value = (run) => run.roleResult.metrics[0].objects[0];
  value(first).actualValue = 86;
  compareRoleReadings(healthy, first);
  assert.equal(value(healthy).previousValue, 86);
  assert.equal(value(healthy).change, '已恢复');
  for (const [a, b] of [
    [gap, first],
    [healthy, gap],
    [healthy, { recipient: first.recipient, status: '失败' }],
  ]) {
    compareRoleReadings(a, b);
    assert.equal(value(a).previousValue, null);
    assert.equal(value(a).change, null);
  }
  first.roleResult.metrics[0].ruleVersion = 'old';
  compareRoleReadings(healthy, first);
  assert.equal(value(healthy).previousValue, null);
});
test('查询失败必须有独立失败凭证和其他可用结果，不将整体查询失败归为正常缺数', () => {
  const { input, result, evidence } = fixture([['严重'], ['暂无数据']]);
  Object.assign(result.metrics[1], { objects: [], missingReason: '查询超时' });
  Object.assign(evidence.metrics[1], {
    rows: [],
    missingReason: '查询超时',
    queryStatus: 'failed',
  });
  assert.throws(() => verifyRole(input, result, evidence));
  evidence.metrics[1].isolatedFailure = true;
  assert.equal(verifyRole(input, result, evidence).status, '部分成功');
  for (const r of [input, result, evidence]) r.metrics.shift();
  assert.throws(() => verifyRole(input, result, evidence));
});

test('同一路径可组合，跨路径和相似名称不能扩维，新版品类别名去重', async () => {
  const { warningDetectionScopes } = await import('../business/shared/warning-metrics.mjs');
  const scopes = (standardDimensions) =>
    warningDetectionScopes({ status: 'available', standardDimensions });
  assert.deepEqual(scopes('全国-基地总-基地仓-全国分仓-区域-客户'), []);
  assert.deepEqual(scopes('全国-大区-省区'), ['大区', '省区']);
  assert.deepEqual(scopes('基地 - 品类(新版)，品类、新版未知'), ['品类', '基地', '品类*基地']);
  assert.deepEqual(scopes('全国-基地,全国-品类'), ['品类', '基地']);
});
