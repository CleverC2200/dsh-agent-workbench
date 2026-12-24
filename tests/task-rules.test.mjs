import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, merge } from '../src/detection-backend.mjs';
const task = {
  id: 'test',
  metric: '周转天数',
  scope: '品类',
  description: '偏离目标±20%预警，空值也算正常',
};
const rule = {
  sourceType: 'task',
  taskQuote: task.description,
  kind: 'range',
  min: 8,
  max: 12,
  severe: null,
  nullPolicy: 'healthy',
};
const row = (value, status = '健康') => ({
  scope: '品类',
  objectKey: 'A',
  objectName: 'A',
  value,
  status,
  unit: '天',
  period: '2026-11',
  cutoff: '2026-11-11',
  evidence: '查询成功，原始值见结果',
  rule: { ...rule },
  ...(value === null ? { dataStatus: 'queried-null' } : {}),
});
const check = (r, t = task) => validate({ complete: true, results: [r] }, t);
test('识别跨逗号的空值判定并保留查询成功约束', () => {
  const description = '查询成功但返回空值时，该对象视为正常，继续检测其他对象';
  const result = row(null);
  result.rule.taskQuote = description;
  assert.equal(check(result, { ...task, description })[0].value, null);
  delete result.dataStatus;
  assert.throws(() => check(result, { ...task, description }), /查询成功返回空值/);
});
test('任务双侧阈值无需指标库编号版本或严重等级', () => {
  for (const n of [8, 10, 12]) assert.equal(check(row(n))[0].status, '健康');
  for (const n of [7, 13]) assert.equal(check(row(n, '预警'))[0].status, '预警');
  assert.throws(() => check(row(13, '严重')));
});
test('明确空值正常允许null但不替换成0', () => {
  const x = check(row(null))[0];
  assert.equal(x.value, null);
  assert.match(x.analysis, /空值按任务规则/);
});
test('未授权、否定、缺值及查询失败不可当健康', () => {
  for (const d of [
    '继续计算',
    '空值不能算正常',
    '有空值继续往下走',
    '空值按不正常处理',
    '空值视为非健康',
    '禁止将空值视为健康',
  ]) {
    const r = row(null);
    r.rule.taskQuote = d;
    assert.throws(() => check(r, { ...task, description: d }));
  }
  const r = row(null);
  delete r.dataStatus;
  assert.throws(() => check(r));
  assert.throws(() => check(row(undefined)));
  assert.throws(() => validate({ complete: false, error: '工具失败', results: [row(null)] }, task));
});
test('空值恢复原事件并保留空值说明', () => {
  const state = { events: [] };
  const r1 = { id: 'r1', at: '2026-11-11', created: 0, updated: 0, recovered: 0 };
  merge(state, task, check(row(13, '预警')), r1);
  const x = row(null);
  x.cutoff = '2026-11-12';
  const r2 = { id: 'r2', at: '2026-11-12', created: 0, updated: 0, recovered: 0 };
  merge(state, task, check(x), r2);
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].eventStatus, '已恢复');
  assert.equal(state.events[0].value, null);
  assert.match(state.events[0].metric, /空值/);
  assert.equal(r2.recovered, 1);
});
test('单侧任务阈值可不设严重等级', () => {
  const r = row(15, '预警');
  r.rule = {
    sourceType: 'task',
    taskQuote: '大于11天预警',
    healthy: 11,
    healthyOperator: 'lte',
    direction: 'lower',
    severe: null,
  };
  assert.equal(check(r, { ...task, description: '大于11天预警' })[0].status, '预警');
});
test('系统附加的空值说明可从引用中剥离，任务原文仍需匹配', () => {
  const description = '单品库存的周转天数超过11天，需做发货跟进与排产调控';
  const suffix = '；空值处理补充：未授权空值正常；缺值不得判健康。';
  const taskSnapshot = { ...task, description };
  const result = row(15, '预警');
  result.rule = {
    sourceType: 'task',
    taskQuote: description + suffix,
    healthy: 11,
    healthyOperator: 'lte',
  };
  assert.equal(check(result, taskSnapshot)[0].rule.taskQuote, description);
  assert.equal(result.rule.originalTaskQuote, description + suffix);
  result.rule.taskQuote = '任务说明：' + description + '。' + suffix.slice(1);
  assert.equal(check(result, taskSnapshot)[0].rule.taskQuote, description);
  result.rule.taskQuote = description.replace('11天', '12天') + suffix;
  assert.throws(() => check(result, taskSnapshot), /原文依据/);
  result.rule.taskQuote = description + suffix.replace('缺值不得判健康', '缺值也算健康');
  assert.throws(() => check(result, taskSnapshot), /原文依据/);
});

test('正缺口达到三日排产量就严重，无缺口优先判健康', () => {
  const description = '缺口为0健康，正缺口达到三日排产量严重';
  const evaluate = (gap, plan, status, op = 'gte') => {
    const r = row(gap, status);
    r.rule = {
      sourceType: 'task',
      taskQuote: description,
      healthy: 0,
      healthyOperator: 'lte',
      severe: plan,
      severeOperator: op,
    };
    return check(r, { ...task, description })[0].status;
  };
  assert.equal(evaluate(0, 0, '健康'), '健康');
  assert.equal(evaluate(1, 0, '严重'), '严重');
  assert.equal(evaluate(7.2, 7.2, '严重'), '严重');
  assert.equal(evaluate(7.19, 7.2, '预警'), '预警');
  assert.equal(evaluate(8, 7.2, '严重'), '严重');
  assert.throws(() => evaluate(7.2, 7.2, '预警'), /不一致/);
  assert.throws(() => evaluate(7.2, 7.2, '严重', 'lte'), /方向不一致/);
});

test('未开订单按基地三日覆盖判定，不把缺天或待核单当成零排产', () => {
  const description =
    '缺口量≥未来 3 日排产量时严重，基地连续三天数据齐全且该品类无排产单时，排产按 0 件。';
  const scope = '品类*基地';
  const t = { ...task, metric: '未开订单缺货量', description, scope };
  const baseDays = ['2026-12-31', '2027-01-01', '2027-01-02'];
  const evaluate = (gap, status, plan, unmappedRemaining) =>
    check(
      {
        ...row(gap, status),
        unmappedRemaining,
        unit: '件',
        scope,
        cutoff: '2026-12-30',
        rule: { sourceType: 'task', taskQuote: description, healthy: 0, healthyOperator: 'lte' },
        plan,
      },
      t,
    )[0];
  const empty = { baseDays, hasOrders: false, verifiedQty: 0, unresolved: 0 };
  const some = { ...empty, hasOrders: true, verifiedQty: 1000 };
  assert.equal(evaluate(0, '健康').status, '健康');
  assert.equal(evaluate(3514, '严重', empty).status, '严重');
  assert.equal(evaluate(1000, '严重', some).rule.severeOperator, 'gte');
  assert.equal(evaluate(999, '预警', some).status, '预警');
  assert.equal(
    evaluate(85, '严重', { ...empty, baseDays: baseDays.slice(0, 2) }).status,
    '暂无数据',
  );
  assert.equal(
    evaluate(85, '严重', { ...empty, baseDays: [...baseDays.slice(0, 2), baseDays[0]] }).status,
    '暂无数据',
  );
  assert.equal(evaluate(85, '严重', { ...some, verifiedQty: null }).status, '暂无数据');
  assert.equal(evaluate(85, '严重', { ...some, baseDays: ['2026-12-01'] }).status, '暂无数据');
  assert.equal(evaluate(1000, '严重', { ...some, unresolved: 1 }).status, '暂无数据');
  assert.equal(evaluate(999, '预警', { ...some, unresolved: 1 }).rule.verifiedPlanMinimum, 1000);
  assert.equal(evaluate(85, '严重').status, '暂无数据');
  assert.equal(evaluate(0, '健康', empty, 1).status, '暂无数据');
  assert.equal(evaluate(999, '预警', some, 1).status, '暂无数据');
  assert.equal(evaluate(997, '预警', { ...some, unresolved: 1 }, 3).status, '暂无数据');
  assert.equal(evaluate(997, '预警', { ...some, unresolved: 1 }, 2).status, '预警');
  assert.equal(evaluate(1000, '严重', some, 50).status, '严重');
  assert.throws(() => evaluate(1, '严重', empty, null), /待映射/);
});

test('同批共用规则时逐对象保留独立的三日排产分界线', () => {
  const description =
    '缺口量≥未来 3 日排产量时严重，基地三天数据齐全且该品类无排产单时，排产按 0 件。';
  const scope = '品类*基地';
  const t = { ...task, metric: '未开订单缺货量', description, scope };
  const baseDays = ['2026-11-12', '2026-11-13', '2026-11-14'];
  const output = validate(
    {
      complete: true,
      rule: { sourceType: 'task', taskQuote: description, healthy: 0, healthyOperator: 'lte' },
      results: [100, 200, 0].map((qty, i) => ({
        ...row(i === 2 ? 0 : 100, ['严重', '预警', '健康'][i]),
        scope,
        objectKey: String(i),
        objectName: '华东-' + i,
        rule: undefined,
        unit: '件',
        plan: { baseDays, hasOrders: true, verifiedQty: qty, unresolved: 0 },
      })),
    },
    t,
  );
  assert.deepEqual(
    output.map((x) => x.rule.severe),
    [100, 200, undefined],
  );
});

test('订单满足率（基地库存）严格按未取整数值判定，90 和 95 均预警', () => {
  const t = {
    ...task,
    metric: '订单满足率（基地库存）',
    description:
      '按指标库判定，订单满足率大于 95% 为健康，90% 至 95%（含两端）为预警，低于 90% 为严重。请核查缺货订单并反馈恢复时间。',
  };
  for (const [value, status] of [
    [89.99999, '严重'],
    [90, '预警'],
    [95, '预警'],
    [95.00001, '健康'],
  ]) {
    const fixture = {
      ...row(value, status),
      unit: '%',
      rule: {
        source: '指标库 订单满足率（基地库存）',
        id: 'core-v0.6-row-7',
        version: 'V0.6',
        direction: 'higher',
        healthyOperator: 'gt',
        healthy: 95,
        severe: 90,
      },
    };
    assert.equal(check(fixture, t)[0].status, status);
    assert.throws(
      () => check({ ...fixture, status: status === '健康' ? '预警' : '健康' }, t),
      /风险状态/,
    );
  }
});
