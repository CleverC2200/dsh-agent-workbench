import test from 'node:test';
import assert from 'node:assert/strict';
import {
  warningCard,
  enqueueChanges,
  drainNotifications,
} from '../src/feishu-warning-transport.mjs';
function display(card) {
  const panel = card.elements.find((e) => e.tag === 'collapsible_panel');
  assert.equal(panel.expanded, false);
  const divs = panel.elements
    .filter((e) => e.tag === 'div' && e.text?.tag !== 'plain_text')
    .map(
      (e) => e.text?.content ?? e.fields.map((f) => f.text.content.replace('\n', ' ')).join('\n'),
    );
  const breakAt = Math.max(
    0,
    panel.elements.findIndex((e) => e.tag === 'hr'),
  );
  return [
    [card.header.title.content, card.elements[1].text.content, ...divs.slice(0, breakAt)].join(
      '\n',
    ),
    ...divs.slice(breakAt),
  ].join('\n\n');
}
const recipient = {
  transport: 'shared-feishu-app',
  receiveId: '10000001',
  receiveIdType: 'gea',
  recipientName: '测试负责人',
};
function fixture(count = 40, taskId = 'task', runId = 'run', overrides = [], description = '') {
  const state = {
    events: Array.from({ length: count }, (_, i) => ({
      id: taskId + '-' + i,
      objectKey: String(i),
      scope: '对象' + i,
      monitorId: taskId,
      eventStatus: '活跃',
      metricName: '指标',
      level: i % 2 ? '预警' : '严重',
      metric: '指标 94%',
      value: 94,
      unit: '%',
      scopeType: '品类',
      period: '2026-11',
      history: [{ runId, status: '预警' }],
      ...overrides[i],
    })),
  };
  enqueueChanges(state, new Map(), { id: runId, taskId }, recipient, {
    notifyMode: 'repeat',
    definedBy: '测试设置人',
    description,
  });
  let serial = Promise.resolve();
  const locked = (fn) => {
    const next = serial.then(fn);
    serial = next.catch(() => {});
    return next;
  };
  return { state, locked, save: async () => {} };
}
test('digest shows shared fields above the list and keeps each value and risk with its object', async () => {
  const options = fixture(3, 'task', 'run', [
    { scope: '遂平基地', value: 13.7841, unit: '天' },
    { scope: '郑州基地', value: 12.8994, unit: '天' },
    { scope: '西南基地', value: 19.2029, unit: '天' },
  ]);
  let content;
  options.send = async ({ card }) => {
    content = display(card);
    return { messageId: 'om_digest' };
  };
  await drainNotifications(options);
  const [summary, ...objects] = content.split('\n\n');
  assert.match(summary, /汇总｜指标 · 3 项[\s\S]*\*\*预警设置人\*\* 测试设置人/);
  assert.match(summary, /\*\*检测范围\*\* 品类\n\*\*统计期间\*\* 2026-11/);
  assert.equal(objects.length, 3);
  assert.match(objects[0], /遂平基地\*\*\n\*\*严重\*\*  13\.8天/);
  assert.match(objects[1], /西南基地\*\*\n\*\*严重\*\*  19\.2天/);
  assert.match(objects[2], /郑州基地\*\*\n\*\*预警\*\*  12\.9天/);
  assert.match(summary, /处理建议/);
  assert.doesNotMatch(objects.join('\n'), /预警设置人|检测范围|统计期间| · 指标/);
});
test('single and merged alerts round business decimals in new and queued notices', async () => {
  const longDays = '11.5381113890';
  const evidence = `基地当前库存 119134 件 ÷ 基地月度需求计划日均需求量 10325.26 件/天 = ${longDays} 天（2026-12、当月月初版）；任务阈值 11 天。`;
  const description = '缺货率达到 5.256% 时核对，口径 V0.6，版本 12.123。';
  const warning = {
    metricName: '基地展望周转天数',
    value: Number(longDays),
    unit: '天',
    evidence,
    range: '正常 ≤ 11.255 天，严重 ≥ 18 天。',
    trend: '11.234 天 → 11.5381113890 天',
    diagnosis: '差额 -1,234.56 件，变化 +1.278pp。日期 2026.12.11，SKU 1000.123。',
  };
  for (const count of [1, 2]) {
    const options = fixture(count, 'task', 'run', Array(count).fill(warning), description);
    const [first] = options.state.events;
    const stored = first.notifications[0];
    const details = stored.card.elements.at(-1).elements[1].text;
    assert.match(details.content, /10325\.3 件\/天 ≈ 11\.5 天/);
    assert.match(details.content, /11\.2 天 → 11\.5 天/);
    assert.match(details.content, /达到 5\.3%/);
    details.content = details.content
      .replace(/10325\.3 件\/天 ≈ 11\.5 天/, `10325.26 件/天 = ${longDays} 天`)
      .replace('达到 5.3%', '达到 5.256%')
      .replace('≤ 11.3 天', '≤ 11.255 天')
      .replace('-1,234.6 件', '-1,234.56 件');
    stored.digestDetail.evidence = evidence;
    stored.digestDetail.task = description;
    stored.digestDetail.rule = warning.range;
    stored.digestDetail.analysis = warning.diagnosis;
    const cards = [];
    options.send = async ({ card }) => {
      cards.push(JSON.stringify(card));
      return { messageId: 'om_turnover' };
    };
    await drainNotifications(options);
    assert.equal(cards.length, 1);
    assert.match(
      cards[0],
      /119134 件 ÷ 基地月度需求计划日均需求量 10325\.3 件\/天 ≈ 11\.5 天（2026-12、当月月初版）；任务阈值 11 天/,
    );
    assert.match(cards[0], /5\.3% 时核对，口径 V0\.6，版本 12\.123/);
    assert.match(cards[0], /≤ 11\.3 天，严重 ≥ 18 天/);
    assert.match(cards[0], /-1,234\.6 件，变化 \+1\.3pp。日期 2026\.12\.11，SKU 1000\.123/);
    assert.match(cards[0], /11\.5天/);
    assert.doesNotMatch(cards[0], /11\.5381113890/);
    assert.equal(first.evidence, evidence);
    assert.equal(first.value, Number(longDays));
    assert.equal(first.diagnosis, warning.diagnosis);
  }
});
test('values and periods that differ remain with their own object, even if a subset matches', async () => {
  const options = fixture(3, 'task', 'run', [
    {},
    {},
    { period: '2026-12', scopeType: '基地', metricName: '可发货天数', value: 4, unit: '天' },
  ]);
  let content;
  options.send = async ({ card }) => {
    content = display(card);
    return { messageId: 'om_digest' };
  };
  await drainNotifications(options);
  const [summary, ...objects] = content.split('\n\n');
  assert.doesNotMatch(summary, /统计期间|检测范围|\*\*指标\*\*/);
  assert.match(objects[0], /指标 94\.0%.*品类.*2026-11/);
  assert.match(objects[2], /指标 94\.0%.*品类.*2026-11/);
  assert.match(objects[1], /可发货天数 4\.0天.*基地.*2026-12/);
});
test('forty warning objects for one recipient produce exactly one bounded digest and share the receipt', async () => {
  const options = fixture();
  const sent = [];
  options.send = async (job) => {
    sent.push(job);
    return { messageId: 'om_digest' };
  };
  await Promise.all([drainNotifications(options), drainNotifications(options)]);
  await drainNotifications(options);
  assert.equal(sent.length, 1);
  assert.match(sent[0].card.header.title.content, /40 项/);
  assert.match(JSON.stringify(sent[0].card), /严重 20 项.*预警 20 项/);
  assert.match(JSON.stringify(sent[0].card), /另有 10 条异常明细/);
  assert.ok(Buffer.byteLength(JSON.stringify({ content: JSON.stringify(sent[0].card) })) < 24000);
  assert.ok(
    options.state.events.every((event) => event.notifications[0].messageId === 'om_digest'),
  );
  assert.equal(
    new Set(options.state.events.map((event) => event.notifications[0].batchId)).size,
    1,
  );
});
test('different recipients, tasks, runs and credentials never share a notification', async () => {
  const options = fixture(2);
  const extra = fixture(2, 'other-task');
  options.state.events.push(...extra.state.events);
  enqueueChanges(
    options.state,
    new Map(),
    { id: 'second-run', taskId: 'task' },
    [recipient, { ...recipient, receiveId: '10000002' }],
    {},
  );
  const sent = [];
  options.send = async (job) => {
    sent.push(job);
    return { messageId: 'om_' + sent.length };
  };
  await drainNotifications(options);
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map((job) => job.uuid)).size, 4);
  assert.deepEqual(sent.map((job) => job.taskId).sort(), ['other-task', 'task', 'task', 'task']);
});
test('unknown whole-batch result is recorded per warning and never retried automatically', async () => {
  const options = fixture(25);
  let sent = 0;
  options.send = async () => {
    sent++;
    throw Object.assign(Error('timeout'), { unknown: true });
  };
  await drainNotifications(options);
  await drainNotifications(options);
  assert.equal(sent, 1);
  assert.ok(options.state.events.every((event) => event.notifications[0].status === '待核实'));
});
test('claim persistence failure stops sending, and closed or merged events are excluded', async () => {
  const options = fixture(3);
  let sent = 0;
  options.state.events[0].eventStatus = '已关闭';
  options.state.events[1].eventStatus = '已合并';
  options.send = async () => {
    sent++;
    return { messageId: 'om_one' };
  };
  await drainNotifications(options);
  assert.equal(sent, 1);
  assert.equal(options.state.events[0].notifications[0].status, '已取消');
  assert.equal(options.state.events[1].notifications[0].status, '已取消');
  const failed = fixture(2);
  failed.save = async () => {
    throw Error('write denied');
  };
  failed.send = options.send;
  await assert.rejects(drainNotifications(failed), /write denied/);
  assert.equal(sent, 1);
});
test('automatic routing skips missing observations and deduplicates recipient identities', () => {
  const { state } = fixture(2);
  state.events.forEach((event) => (event.notifications = []));
  state.events[0].history = [];
  const routes = new Map([
    ['0', [recipient]],
    ['1', [recipient]],
  ]);
  enqueueChanges(state, new Map(), { id: 'run', taskId: 'task' }, routes, {});
  enqueueChanges(state, new Map(), { id: 'run', taskId: 'task' }, routes, {});
  assert.equal(state.events[0].notifications.length, 0);
  assert.equal(state.events[1].notifications.length, 1);
});

test('merged warehouse warning carries task requirements and the analysis captured for that run', async () => {
  const options = fixture(
    2,
    'task',
    'run',
    [
      {
        scope: '济南分仓',
        evidence: '最终需求 1,972 件，缺货 493 件。',
        diagnosis: '补货已全部签收。核查缺货 SKU 的可用库存和订单时点。',
        cutoff: '2026-12-09',
        range: '健康 ≥95%，严重 <90%',
      },
      {
        scope: '昆明分仓',
        evidence: '最终需求 910 件，缺货 119 件。',
        diagnosis: '调拨明细暂不可用。核对在途到货是否能覆盖缺口。',
        cutoff: '2026-12-09',
        range: '健康 ≥95%，严重 <90%',
      },
    ],
    '满足率低于95%，关于调拨进度及库存管控结构。',
  );
  options.state.events[0].diagnosis = '另一轮检测的分析';
  const cards = [];
  options.send = async ({ card }) => {
    cards.push(card);
    return { messageId: 'om_digest' };
  };
  await drainNotifications(options);
  assert.equal(cards.length, 1);
  const content = display(cards[0]);
  const [summary, jinan, kunming] = content.split('\n\n');
  assert.match(summary, /满足率低于95%，关于调拨进度及库存管控结构/);
  assert.match(summary, /健康 ≥95%，严重 &lt;90%/);
  assert.match(summary, /数据截止.*2026-12-09/);
  assert.match(jinan, /缺货 493 件/);
  assert.match(jinan, /核查缺货 SKU 的可用库存和订单时点/);
  assert.match(kunming, /缺货 119 件/);
  assert.match(kunming, /调拨明细暂不可用/);
  assert.doesNotMatch(content, /另一轮检测的分析/);
});

test('恢复卡片区分跨月首次触发与本轮期间，统一北京时间及百分号', () => {
  const card = warningCard(
    {
      scope: '济南',
      metricName: '作废率',
      value: 2.3,
      unit: '百分比',
      eventStatus: '已恢复',
      level: '健康',
      first: '2026-11-30T07:53:42.010Z',
      history: [{ period: '2026-11' }],
      period: '2026-12',
      cutoff: '2026-12-14',
      trend: '7.2百分比 → 2.3百分比',
    },
    'feedback',
  );
  const body = JSON.stringify(card);
  assert.match(card.header.title.content, /预警已恢复/);
  assert.match(body, /7.2% → 2.3%/);
  assert.match(body, /2026-11-30 15:53:42（当时统计期间 2026-11）/);
  assert.doesNotMatch(body, /百分比|T07:|分析与处置建议/);
});

test('历史恢复事件统一统计日期、趋势和证据，保留原始审计值', () => {
  const original = {
    scope: '西南',
    metricName: '作废率',
    value: 2.3,
    unit: '百分比',
    level: '健康',
    eventStatus: '已恢复',
    period: '2026-12-01 至 2026-12-15（左闭右开，实际含 12-01 至 12-14）',
    cutoffNote: '2026-12-15 00:00',
    first: '2026-11-30 12:00:00',
    history: [{ period: '2026-11' }],
    trend: '7.2% → 7.2%',
    diagnosis:
      '勾稽通过。896 条明细未确认、覆盖率 92.9% 为五个基地最低。暂算=false；recordId core-v0.6-row-2',
    evidence:
      'V0.6 口径；结果表版本 145656960853753；scope_base=西南，dataStatus=ok；有效 12,000 条。',
  };
  const body = JSON.stringify(warningCard(Object.freeze(original), 'feedback'));
  assert.match(body, /预警已恢复/);
  assert.match(body, /7.2% → 2.3%/);
  assert.match(body, /2026-12-01 至 2026-12-14/);
  assert.match(body, /当时统计期间 2026-11/);
  assert.match(body, /896 条明细未确认、覆盖率 92.9%.*勾稽通过/);
  assert.match(body, /有效 12,000 条/);
  assert.doesNotMatch(body, /左闭右开|12-15|暂算|recordId|scope_base|dataStatus|V0.6|结果表版本/);
  assert.match(
    JSON.stringify(warningCard({ ...original, cutoffNote: '2026-12-15 09:00' }, 'feedback')),
    /12-15 09:00/,
  );
});

test('group compound warning rows without changing delivery membership or evidence', async () => {
  const options = fixture(
    3,
    'task',
    'run',
    ['华东/调理肉制品', '遂平-汤圆', '华东基地 × 饼类'].map((scope, i) => ({
      scope,
      scopeType: '品类*基地',
      value: [11.7, 11.9, 15.1][i],
      unit: '天',
      evidence: '依据' + i,
    })),
  );
  let content;
  options.send = async ({ card }) => {
    content = display(card);
    return { messageId: 'om_group' };
  };
  await drainNotifications(options);
  const [, east, suiping] = content.split('\n\n');
  assert.match(
    east,
    /华东基地[\s\S]*调理肉制品.*11\.7天[\s\S]*依据0[\s\S]*饼类.*15\.1天[\s\S]*依据2/,
  );
  assert.match(suiping, /遂平基地[\s\S]*汤圆.*11\.9天[\s\S]*依据1/);
  assert.doesNotMatch(east, /汤圆/);
  assert.deepEqual(
    options.state.events.map((e) => e.id),
    ['task-0', 'task-1', 'task-2'],
  );
});

test('分仓在品类前后都按仓汇总，保留对象和正确数值', async () => {
  const opts = fixture(
    3,
    'task',
    'run',
    ['汤圆 / 南昌分仓', '济南分仓 × 饼类', '南昌分仓 · 水饺'].map((scope, i) => ({
      scope,
      scopeType: i ? '分仓×品类' : '品类×分仓',
      value: 91 + i,
    })),
  );
  let card;
  opts.send = async (job) => {
    card = job.card;
    return { messageId: 'om_warehouse' };
  };
  await drainNotifications(opts);
  const [, nanchang, jinan] = display(card).split('\n\n');
  assert.match(nanchang, /南昌分仓.*汤圆.*91\.0%.*水饺.*93\.0%/s);
  assert.match(jinan, /济南分仓.*饼类.*92\.0%/s);
});

test('单项首屏只保留风险数值、偏差、处置和时间，货龄数量与占比均建议临期优先', () => {
  for (const metricName of ['60天以上库存占比', '60天以上大日期库存量']) {
    const percent = metricName.endsWith('占比');
    const card = warningCard(
      {
        metricName,
        scope: '西南基地',
        level: '严重',
        eventStatus: '活跃',
        rule: { direction: 'lower', healthy: percent ? 2 : 10000.2, severe: percent ? 4 : 20000.4 },
        value: percent ? 6 : 30000,
        unit: percent ? '%' : '件',
        cutoff: '2026-12-31',
        evidence: '可追溯依据',
        diagnosis: '核实到期日',
      },
      'feedback',
      '设置人甲',
    );
    const body = JSON.stringify(card.elements.slice(0, -1));
    assert.match(
      body,
      percent ? /6%.*高于严重线.*2 个百分点/ : /30,000 件.*高于严重线.*9,999.6 件/,
    );
    assert.match(body, /临期批次.*2026-12-31/);
    assert.doesNotMatch(body, /补货|可追溯依据|设置人甲|触发规则|核实到期日/);
    const more = card.elements.at(-1);
    assert.equal(more.tag, 'collapsible_panel');
    assert.equal(more.expanded, false);
    assert.match(JSON.stringify(more), /设置人甲.*可追溯依据.*核实到期日/);
  }
});

async function previewDigest(opts) {
  const cards = [];
  await drainNotifications({
    ...opts,
    send: async ({ card }) => {
      cards.push(card);
      return { messageId: 'om_preview' };
    },
  });
  assert.equal(cards.length, 1);
  return cards[0];
}

test('汇总按严重程度及本批次同口径偏差排序，五组以外的明细仍可展开', async () => {
  const rows = [
    '汤圆 × 华南',
    '汤圆 × 郑州',
    '馄饨 × 华南',
    '汤圆 × 华东',
    '汤圆 × 济南',
    '汤圆 × 西南',
    '汤圆 × 遂平',
  ].map((scope, i) => ({
    scope,
    scopeType: '品类×基地',
    level: i === 6 ? '严重' : '预警',
    value: [94, 93, 91.1, 92, 94, 90.9, 89.9][i],
    metricName: '订单满足率',
    rule: { direction: 'higher', healthy: 95, severe: 90 },
    evidence: '批次依据' + i,
  }));
  const opts = fixture(rows.length, 'task', 'run', rows);
  opts.state.events[6].value = 99;
  opts.state.events[6].scope = '后续批次';
  const card = await previewDigest(opts);
  const shown = JSON.stringify(card.elements.slice(0, -1));
  assert.match(
    card.elements[0].text.content,
    /优先核查.*遂平基地.*汤圆.*89.9%.*低于严重线 0.1 个百分点/s,
  );
  assert.match(
    shown,
    /6 个基地.*严重 1 项.*预警 6 项.*西南基地.*华南基地.*馄饨.*91.1% 等 2 项.*其余 1 组/,
  );
  assert.doesNotMatch(shown, /后续批次|已恢复 0|批次依据|执行编号/);
  assert.equal((JSON.stringify(card.elements.at(-1)).match(/批次依据/g) ?? []).length, 7);
});

test('分仓不同期间不按数值混排，旧队列保留原始明细，恢复不再建议补货', async () => {
  const rows = ['南昌分仓', '济南分仓'].map((scope, i) => ({
    scope,
    scopeType: '分仓',
    metricName: '订单满足率',
    period: '2026-0' + (i + 1),
    value: i ? 91 : 94,
    level: '预警',
    rule: { direction: 'higher', healthy: 95, severe: 90 },
  }));
  const mixed = await previewDigest(fixture(2, 'task', 'run', rows));
  assert.match(mixed.elements[0].text.content, /南昌分仓/);
  const opts = fixture(
    2,
    'task',
    'run',
    rows.map((row) => ({
      ...row,
      eventStatus: '已恢复',
      pendingClose: true,
      level: '健康',
      value: 99,
    })),
  );
  for (const e of opts.state.events) {
    const job = e.notifications[0];
    job.card.elements = job.card.elements.at(-1).elements;
    delete job.digestDetail.focus;
  }
  const old = await previewDigest(opts);
  assert.match(old.elements[0].text.content, /已恢复.*南昌分仓.*99.0%/s);
  assert.doesNotMatch(JSON.stringify(old.elements.slice(0, -1)), /补货|优先核查|低于|高于/);
  assert.match(display(old), /南昌分仓.*2026-01.*济南分仓.*2026-02/s);
});
