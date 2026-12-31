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
  const text = card.elements
    .flatMap((e) => (e.tag === 'collapsible_panel' ? e.elements : [e]))
    .flatMap(
      (e) =>
        e.fields?.map((f) => f.text.content.replaceAll('**', '').replace('\n', ' ')) ?? [
          e.text?.content ?? e.elements?.[0].content,
        ],
    )
    .join('\n');
  assert.equal(verified.metrics[0].objects[0].actualValue, actual);
  assert.match(text, /93\.81%/);
  assert.doesNotMatch(text, /93\.809/);
  for (const phrase of [
    '优先核查　品类0',
    '指标1 90%',
    '严重 2 · 预警 2 · 健康 1',
    '执行时间 2026-12-21 09:00:00',
    '缺数对象 1 个',
    '处理建议',
    '2026-12-20',
    '目标 ≥95%',
    'task / run',
  ])
    assert(text.includes(phrase), phrase);
  assert.equal((text.match(/\*\*(严重|预警)\*\*/g) ?? []).length, 5);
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

test('仅一个异常对象时沿用双栏明细，规则和分析只取已核验内容', () => {
  const { input, result, evidence } = fixture([['预警', '健康', '暂无数据']]);
  const metric = evidence.metrics[0];
  metric.periodStart = '2026-12-01';
  metric.triggerRule = '健康 >95%，严重 <90%';
  metric.rows[0].analysis = '有 2 条订单待判定';
  result.metrics[0].objects[0].analysis = '未经核实的归因';
  for (const row of [metric.rows[0], result.metrics[0].objects[0]]) {
    row.actualValue = 93.96;
    row.targetOperator = '>';
  }
  const run = { roleResult: verifyRole(input, result, evidence), recipient: input.recipient };
  compareRoleReadings(run, null);
  const card = roleCard(run, '设置人甲');
  assert.equal(card.header.title.content, '预警检测反馈｜品类0 · 指标0');
  assert.equal(card.header.template, 'orange');
  assert.deepEqual(
    card.elements[0].fields.map((x) => x.text.content),
    ['预警 · 当前值\n**93.96%**', '低于目标\n**1.04 个百分点**'],
  );
  assert.equal(card.elements.at(-1).expanded, false);
  const fields = card.elements.at(-1).elements[0].fields;
  assert.ok(fields.every((f) => f.is_short && f.text.tag === 'lark_md'));
  assert.deepEqual(
    fields.map((f) => f.text.content),
    [
      '**预警设置人**\n设置人甲',
      '**当前指标**\n指标0 93.96%',
      '**风险 / 状态**\n预警 / 活跃',
      '**检测范围**\n品类',
      '**统计期间**\n2026-12-01 至 2026-12-20（当月累计）',
      '**数据截止**\n2026-12-20',
      '**首次触发**\n2026-12-21 09:00:00',
    ],
  );
  const body = card.elements.at(-1).elements[1].text.content;
  assert.match(
    body,
    /触发规则.*健康 &gt;95%，严重 &lt;90%.*变化趋势.*首次.*分析线索 · 待核实.*有 2 条订单待判定/s,
  );
  assert.match(body, /比目标值低 1.04 个百分点/);
  assert.match(JSON.stringify(card), /缺数对象 1 个/);
  assert.doesNotMatch(JSON.stringify(card), /未经核实|undefined|品类1|品类2/);
});
test('同一指标多个异常对象继续合并为一张通知', () => {
  const { input, result, evidence } = fixture([['严重', '预警']]);
  const card = roleCard({ roleResult: verifyRole(input, result, evidence) });
  assert.match(JSON.stringify(card), /品类0.*严重.*品类1.*预警/);
});
test('连续异常保留首次触发，未授权的历史不带入时间或趋势', () => {
  const reading = (time, value) => {
    const { input, result, evidence } = fixture([['预警']]);
    input.executionTime = time;
    result.metrics[0].objects[0].actualValue = evidence.metrics[0].rows[0].actualValue = value;
    return { roleResult: verifyRole(input, result, evidence), recipient: input.recipient };
  };
  const first = reading('2026-12-21T01:00:00Z', 92);
  const next = reading('2026-12-22T01:00:00Z', 93.96);
  compareRoleReadings(first, null);
  compareRoleReadings(next, first);
  const card = roleCard(next);
  assert.match(card.elements.at(-1).elements[0].fields[6].text.content, /2026-12-21 09:00:00/);
  assert.match(
    card.elements.at(-1).elements[1].text.content,
    /92% → 93.96% 较上次上升1.96 个百分点/,
  );
  compareRoleReadings(next, {});
  const restricted = roleCard(next);
  assert.match(restricted.elements.at(-1).elements[0].fields[6].text.content, /未记录/);
  assert.doesNotMatch(JSON.stringify(restricted), /92%|2026-12-21 09:00:00/);
});
