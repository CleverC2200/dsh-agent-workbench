import test from 'node:test';
import assert from 'node:assert/strict';
import { installDetection } from '../src/detection-backend.mjs';
import { warningOwner } from '../src/warning-ownership.mjs';
import { drainNotifications, enqueueNotification } from '../src/feishu-warning-transport.mjs';
const status = {
  authenticated: true,
  environment: 'test',
  user: { id: 'fixture-user', username: 'fixture', name: '测试设置人', tenantId: '0' },
};
const owners = [
  { type: '品类', scope: '汤圆', name: '测试负责人', employeeNo: '10000001' },
  { type: '品类', scope: '饺子', name: '测试负责人', employeeNo: '10000001' },
];
async function setup(
  t,
  {
    roleAccess,
    registerTool,
    authority,
    roleAnswer,
    roleSend,
    metricSend,
    schedulerReply,
    directoryError = false,
    scopeRows = [{ base: '华东', category: '汤圆' }],
    unavailableEmployee,
    notifyStrategy = 'automatic',
    notifyRecipients = ['self'],
    answerGate,
    answer,
    enabled = true,
    runs = [],
    beforeSave,
    afterSessionCreated,
    beforeModelHeader,
    approvalDenied = false,
    failScheduleStart = () => false,
    metric = '订单满足率',
    initialScope = '品类',
    answerRows = (rows) => rows,
  } = {},
) {
  const previousCwd = process.env.GEA_DETECTION_SESSION_CWD;
  process.env.GEA_DETECTION_SESSION_CWD = process.cwd();
  t.after(() => {
    if (previousCwd === undefined) delete process.env.GEA_DETECTION_SESSION_CWD;
    else process.env.GEA_DETECTION_SESSION_CWD = previousCwd;
  });
  let state = {
    tasks: [
      {
        id: 'task',
        owner: warningOwner(status),
        metric,
        scope: initialScope,
        description: '低于95预警',
        enabled,
        jobId: 42,
        schedule: { frequency: 'daily', time: '09:00' },
        notifyStrategy,
        notifyMode: 'repeat',
        notifyRecipients,
      },
    ],
    runs: structuredClone(runs),
    events: [],
  };
  if (approvalDenied)
    state.tasks.push({
      ...state.tasks[0],
      id: 'other-user-task',
      owner: warningOwner({ ...status, user: { ...status.user, id: 'other-user' } }),
    });
  const calls = [],
    cleanups = [];
  const register = new Map();
  const finished = Promise.withResolvers();
  let revision = 0;
  const rows = ['汤圆', '饺子'].map((objectName) => ({
    scope: '品类',
    objectKey: objectName,
    objectName,
    status: '预警',
    value: 94.9871,
    unit: '%',
    period: '2026-11',
    cutoff: '2026-11-16',
    evidence: 'fixture query result',
    rule: {
      sourceType: 'task',
      taskQuote: '低于95预警',
      healthy: 95,
      healthyOperator: 'gte',
      direction: 'higher',
    },
  }));
  const service = await installDetection(
    {
      get: () => ({
        list: async () => [
          { id: 'gea-html-inventory-apsplan', name: '产销协同Agent' },
          { id: 'gea-html-inventory-qll', name: '全链库存Agent' },
          { id: 'gea-html-inventory-fc', name: '分仓库存Agent' },
          { id: 'gea-html-inventory-aqkc', name: '基地库存Agent' },
        ],
      }),
      effect(fn) {
        const cleanup = fn();
        if (cleanup) cleanups.push(cleanup);
      },
      sessionController: {
        create: async () => {
          if (afterSessionCreated) {
            afterSessionCreated(state);
            revision++;
          }
          return { sessionId: 'fixture-session' };
        },
        prompt: async ({ content }) => calls.push({ path: 'detection-prompt', body: content[0] }),
        async *follow() {
          await answerGate;
          if (beforeModelHeader) {
            beforeModelHeader(state);
            revision++;
            yield {
              type: 'event',
              event: {
                type: 'request/header',
                data: { header: { config: { provider: 'fixture', model: 'test-model' } } },
              },
            };
          }
          yield {
            type: 'event',
            event: {
              type: 'assistant/message',
              data: {
                message: {
                  content: [
                    {
                      type: 'text',
                      text: roleAnswer
                        ? JSON.stringify(await roleAnswer(state))
                        : (answer ?? JSON.stringify({ complete: true, results: answerRows(rows) })),
                    },
                  ],
                },
              },
            },
          };
          yield {
            type: 'event',
            event: { type: 'turn/end', data: { reason: { kind: 'completed' } } },
          };
        },
      },
      connection: {
        fetch: {
          register(route) {
            register.set(route.path, route);
            return () => register.delete(route.path);
          },
        },
        createSharedFetchHandler: () => ({
          fetch: async (request) => {
            const path = new URL(request.url).pathname;
            if (path === '/api/gea-html/identity') {
              calls.push({ path, method: request.method, body: {} });
              assert.equal(request.method, 'GET');
              return Response.json({ status });
            }
            if (path === '/api/gea-proof/status' && approvalDenied) {
              calls.push({
                path: '/ai/gateway/agent/session',
                agentCode: 'sales_forecast',
                body: {},
              });
              return Response.json({ ok: true, value: status });
            }
            const body = await request.json();
            calls.push({ path, body });
            if (
              path.endsWith('/warning/scheduler') &&
              schedulerReply &&
              ['poll', 'complete', 'feishu-status'].includes(body.operation)
            )
              return Response.json({ ok: true, value: schedulerReply(body) });
            if (metricSend && body.operation === 'feishu-send')
              return Response.json({ ok: true, value: await metricSend(body) });
            if (roleAnswer && body.operation === 'feishu-send') {
              assert.equal(state.runs[0].delivery.status, '发送中，待核实');
              return Response.json({
                ok: true,
                value: roleSend?.(body) ?? { ok: true, messageId: 'om_mock' },
              });
            }
            if (path.endsWith('/warning/storage')) {
              if (
                authority &&
                [
                  'warning-access',
                  'warning-measure',
                  'warning-inventory-age',
                  'warning-role-batch',
                ].includes(body.operation)
              )
                return Response.json({ ok: true, value: authority(body) });
              if (body.operation === 'scope-directory')
                return Response.json({
                  ok: true,
                  value: { rows: scopeRows },
                });

              if (body.operation === 'load')
                return Response.json({
                  ok: true,
                  value: { ...structuredClone(state), revision: String(revision) },
                });
              if (body.operation === 'save') {
                if (beforeSave?.(state, body.state)) revision++;
                if (body.expectedRevision !== String(revision))
                  return Response.json(
                    {
                      ok: false,
                      error: { code: 'WARNING_WRITE_CONFLICT', message: '预警已被其他会话修改' },
                    },
                    { status: 409 },
                  );
                state = structuredClone(body.state);
                revision++;
                if (state.runs[0]?.status === '成功') finished.resolve();
                return Response.json({
                  ok: true,
                  value: { saved: true, revision: String(revision) },
                });
              }
              if (body.operation === 'directory-load')
                return directoryError
                  ? Response.json(
                      { ok: false, error: { message: '配置读取失败' } },
                      { status: 503 },
                    )
                  : Response.json({
                      ok: true,
                      value: { directoryId: 'fixture-dir', revision: 3, owners },
                    });
              if (body.operation === 'directory-save')
                return Response.json({
                  ok: true,
                  value: { directoryId: 'fixture-dir', revision: 4, owners: body.owners },
                });
            }
            if (path.endsWith('/warning/scheduler') && body.operation === 'feishu-recipient') {
              if (body.username === unavailableEmployee)
                return Response.json(
                  { ok: false, error: { message: '所选GEA账号不存在、未启用或当前无权查询' } },
                  { status: 403 },
                );
              return Response.json({
                ok: true,
                value: {
                  mapped: true,
                  transport: 'shared-feishu-app',
                  receiveId: body.username === 'self' ? status.user.username : body.username,
                  receiveIdType: 'gea',
                  recipientName: '测试负责人',
                },
              });
            }
            if (path.endsWith('/warning/scheduler') && body.operation === 'xxl') {
              if (body.path === '/jobinfo/stop') return Response.json({ ok: true, value: null });
              if (body.path === '/jobinfo/add') return Response.json({ ok: true, value: 43 });
              if (body.path === '/jobinfo/update') return Response.json({ ok: true, value: null });
              if (body.path === '/jobinfo/start')
                return failScheduleStart()
                  ? Response.json({ ok: false, error: { message: '调度服务暂不可用' } })
                  : Response.json({ ok: true, value: null });
            }
            throw Error('Unexpected request ' + path + ' ' + body.operation);
          },
        }),
      },
    },
    roleAccess,
    registerTool,
  );
  t.after(() => cleanups.reverse().forEach((cleanup) => cleanup()));
  if (!approvalDenied) await service.api({ op: 'list' });
  return {
    service,
    calls,
    state: () => state,
    finished: finished.promise,
    route: register.get('/api/agent-workbench/detection'),
  };
}
test('warning list polling keeps a signed-in account scoped when sales approval is denied', async (t) => {
  const { calls, route } = await setup(t, { approvalDenied: true });
  for (let i = 0; i < 2; i++) {
    const response = await route.fetch(
      new Request('http://host/api/agent-workbench/detection', {
        method: 'POST',
        body: JSON.stringify({ op: 'list' }),
      }),
    );
    assert.equal(response.status, 200);
    const { tasks } = await response.json();
    assert.deepEqual(
      tasks.map(({ id }) => id),
      ['task'],
    );
  }
  assert.deepEqual(
    calls.filter(({ agentCode }) => agentCode === 'sales_forecast'),
    [],
  );
  assert.deepEqual(
    calls.filter(({ path }) => path === '/api/gea-html/identity').map(({ method }) => method),
    ['GET', 'GET'],
  );
});
test('manual retry reuses one original failed recipient batch and leaves other receipts untouched', async (t) => {
  const f = await setup(t);
  const run = await f.service.runTask('task', 'retry-batch');
  for (const event of f.state().events) {
    for (const receiveId of ['already-sent', 'unknown']) {
      enqueueNotification(event, 'new', run.id, {
        transport: 'shared-feishu-app',
        receiveId,
        receiveIdType: 'gea',
        recipientName: receiveId,
      });
    }
  }
  const drain = (send) =>
    drainNotifications({
      state: f.state(),
      save: async () => {},
      locked: (operation) => operation(),
      send,
    });
  await drain(async ({ receiveId }) => {
    if (receiveId === 'already-sent') return { messageId: 'om_original' };
    throw Object.assign(Error('测试发送状态'), { unknown: receiveId === 'unknown' });
  });
  const [failed, sent, ambiguous] = f.state().events[0].notifications;
  const retry = (batchId) => f.service.api({ op: 'retry-notification', runId: run.id, batchId });
  for (const job of [sent, ambiguous]) await assert.rejects(retry(job.batchId), /仅可补发明确失败/);
  const repeated = await Promise.allSettled([retry(failed.batchId), retry(failed.batchId)]);
  assert.deepEqual(
    repeated.map((result) => result.status),
    ['fulfilled', 'rejected'],
  );
  assert.deepEqual(
    f.state().events[0].notifications.map((job) => job.status),
    ['待发送', '已发送', '待核实'],
  );
  const sentBatches = [];
  await drain(async (job) => {
    sentBatches.push({ recipient: job.recipientName, uuid: job.uuid });
    return { messageId: 'om_retry' };
  });
  assert.deepEqual(sentBatches, [{ recipient: '测试负责人', uuid: failed.batchId }]);
  assert.deepEqual(
    f.state().events[0].notifications.map((job) => job.messageId),
    ['om_retry', 'om_original', undefined],
  );
});

test('a failed run gets a terminal receipt even when another session saves concurrently', async (t) => {
  let conflict = false;
  const f = await setup(t, {
    answer: '没有可解析的最终结果',
    beforeSave(current, incoming) {
      if (conflict || incoming.runs[0]?.status !== '失败') return false;
      conflict = true;
      current.tasks[0].description = '其他客户端保存的设置';
      return true;
    },
  });
  await assert.rejects(f.service.runTask('task', 'failed-with-conflict'), /最终回复未返回有效JSON/);
  assert.equal(conflict, true);
  assert.equal(f.state().runs[0].status, '失败');
  assert.equal(f.state().runs[0].result, '问数最终回复未返回有效JSON');
  assert.ok(f.state().runs[0].completedAt);
  assert.equal(f.state().tasks[0].description, '其他客户端保存的设置');
  assert.equal(f.state().events.length, 0);
});

test('a saved terminal receipt is authoritative if the client loses the save acknowledgement', async (t) => {
  let responseLost = false;
  const f = await setup(t, {
    beforeSave(current, incoming) {
      if (responseLost || incoming.runs[0]?.status !== '成功') return false;
      responseLost = true;
      Object.assign(current, structuredClone(incoming));
      return true;
    },
  });
  const receipt = await f.service.runTask('task', 'acknowledgement-lost');
  assert.equal(responseLost, true);
  assert.equal(receipt.status, '成功');
  assert.equal(f.state().runs[0].status, '成功');
  assert.ok(f.state().events.every((event) => event.notifications?.length === 1));
  assert.ok(!f.calls.some((call) => call.body.state?.runs[0]?.status === '失败'));
});

test('a concurrent settings save during Agent session creation does not stop a scheduled detection', async (t) => {
  const f = await setup(t, {
    afterSessionCreated(current) {
      current.tasks[0].description = '其他客户端保存的新设置';
    },
  });

  const receipt = await f.service.runTask('task', 'scheduled-0900');

  assert.equal(receipt.status, '成功');
  assert.equal(receipt.sessionId, 'fixture-session');
  assert.match(receipt.prompt, /低于95预警/);
  assert.equal(f.calls.filter((call) => call.path === 'detection-prompt').length, 1);
  assert.equal(f.state().runs.length, 1);
  assert.equal(f.state().tasks[0].description, '其他客户端保存的新设置');
  assert.ok(f.state().events.every((event) => event.notifications?.length === 1));
});

test('a concurrent settings save while reading the model header does not interrupt detection', async (t) => {
  const f = await setup(t, {
    beforeModelHeader(current) {
      current.tasks[0].description = '另一会话在问数发出后保存';
    },
  });

  const receipt = await f.service.runTask('task', 'scheduled-model-header');

  assert.equal(receipt.status, '成功');
  assert.deepEqual(receipt.actualModel, { provider: 'fixture', model: 'test-model' });
  assert.equal(f.calls.filter((call) => call.path === 'detection-prompt').length, 1);
  assert.equal(f.state().runs.length, 1);
  assert.equal(f.state().tasks[0].description, '另一会话在问数发出后保存');
  assert.equal(f.state().events.length, 2);
  assert.ok(f.state().events.every((event) => event.notifications?.length === 1));
});

test('a concurrent settings save does not fail a completed detection or duplicate notifications', async (t) => {
  const conflicts = new Set();
  const f = await setup(t, {
    beforeSave(current, incoming) {
      const status = incoming.runs[0]?.status;
      if (!['执行中', '成功'].includes(status) || conflicts.has(status)) return false;
      conflicts.add(status);
      current.tasks[0].description = '低于95预警 · 其他客户端保存于' + status;
      return true;
    },
  });
  const receipt = await f.service.runTask('task', 'success-with-conflict');
  assert.deepEqual([...conflicts], ['执行中', '成功']);
  assert.equal(receipt.status, '成功');
  assert.equal(receipt.created, 2);
  assert.equal(f.state().tasks[0].description, '低于95预警 · 其他客户端保存于成功');
  assert.equal(f.state().runs.length, 1);
  assert.equal(f.state().events.length, 2);
  assert.ok(f.state().events.every((event) => event.notifications?.length === 1));
});

test('closing a warning preserves concurrent writes and can be repeated with the original receipt', async (t) => {
  let conflict = false;
  const f = await setup(t, {
    beforeSave(current, incoming) {
      if (conflict || !incoming.events.some((event) => event.eventStatus === '已关闭'))
        return false;
      conflict = true;
      current.tasks[0].description = '其他客户端保存的设置';
      return true;
    },
  });
  await f.service.runTask('task', 'close-with-conflict');
  const id = f.state().events[0].id;
  const close = () => f.service.api({ op: 'close-event', id });
  assert.deepEqual(await close(), { id, status: '已关闭' });
  const closedAt = f.state().events[0].closedAt;
  assert.deepEqual(await close(), { id, status: '已关闭' });
  assert.equal(conflict, true);
  assert.ok(closedAt);
  assert.equal(f.state().events[0].closedAt, closedAt);
  assert.equal(f.state().events[1].eventStatus, '活跃');
  assert.equal(f.state().tasks[0].description, '其他客户端保存的设置');
});

test('批量关闭只写一次，保留检测记录和任务，跳过历史恢复并防止重复提交', async (t) => {
  const f = await setup(t);
  await f.service.runTask('task', 'close-batch');
  const [active, recovered] = f.state().events;
  Object.assign(recovered, { eventStatus: '已恢复', pendingClose: true });
  const historical = { ...recovered, id: 'historical', pendingClose: false };
  f.state().events.push(historical);
  const events = f
    .state()
    .events.map(({ id, eventStatus, lastChecked }) => ({ id, eventStatus, lastChecked }));
  const saved = () => f.calls.filter(({ body }) => body.operation === 'save').length;
  const before = saved();
  const close = (rows) => f.service.api({ op: 'close-events', events: rows });
  await assert.rejects(close([]), /请先选择/);
  await assert.rejects(close([events[0], events[0]]), /选择无效/);
  const receipt = await close(events);
  assert.deepEqual(receipt.closedIds, [active.id, recovered.id]);
  assert.equal(saved(), before + 1);
  for (const original of [active, recovered]) {
    const updated = f.state().events.find((e) => e.id === original.id);
    assert.equal(updated.closedRisk, original.eventStatus);
    assert.equal(updated.closedAt, receipt.closedAt);
    assert.equal(updated.eventStatus, '已关闭');
    assert.equal(updated.pendingClose, false);
    assert.deepEqual(updated.history, original.history);
  }
  assert.equal(f.state().tasks[0].enabled, true);
  assert.equal(f.state().events.find((e) => e.id === historical.id).eventStatus, '已恢复');
  assert.deepEqual((await close(events)).closedIds, []);
  assert.equal(saved(), before + 1);
});

test('批量关闭遇到并发写入时重读，只关闭未更新的预警', async (t) => {
  let conflicted = false;
  const f = await setup(t, {
    beforeSave(current, incoming) {
      if (conflicted || !incoming.events.some((e) => e.eventStatus === '已关闭')) return false;
      conflicted = true;
      current.events[0].lastChecked = '2030-01-01T00:00:00Z';
      return true;
    },
  });
  await f.service.runTask('task', 'batch-conflict');
  const events = f
    .state()
    .events.map(({ id, eventStatus, lastChecked }) => ({ id, eventStatus, lastChecked }));
  const receipt = await f.service.api({ op: 'close-events', events });
  assert.equal(conflicted, true);
  assert.deepEqual(receipt.closedIds, [events[1].id]);
  assert.equal(f.state().events[0].eventStatus, '活跃');
  assert.equal(f.state().events[1].eventStatus, '已关闭');
});

test('an overdue run with no final receipt is shown as pending verification without rewriting history', async (t) => {
  const started = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const f = await setup(t, {
    runs: [
      { id: 'overdue', taskId: 'task', status: '执行中', at: started(15) },
      { id: 'active', taskId: 'task', status: '执行中', at: started(1) },
      { id: 'complete', taskId: 'task', status: '成功', at: started(20) },
    ],
  });
  const { runs } = await f.service.api({ op: 'list' });
  assert.deepEqual(
    runs.map((run) => run.status),
    ['待核实', '执行中', '成功'],
  );
  assert.match(runs[0].result, /超过9分钟.*最终回执/);
  assert.equal(f.state().runs[0].status, '执行中');
  assert.ok(!f.calls.some((call) => call.body.operation === 'save'));
});

test('a failed scheduler activation keeps the saved task disabled and does not start detection', async (t) => {
  let starts = 0;
  const f = await setup(t, { failScheduleStart: () => starts++ === 0 });
  const { id: _id, jobId: _jobId, ...template } = f.state().tasks[0];
  const task = await f.service.api({
    op: 'save',
    task: {
      ...template,
      scope: '基地',
      definedBy: '测试设置人',
      runImmediately: true,
    },
  });
  assert.match(task.scheduleActivationError, /调度服务暂不可用/);
  assert.equal(task.enabled, false);
  assert.equal(f.state().tasks.find(({ id }) => id === task.id).enabled, false);
  assert.equal(f.state().runs.length, 0);
  const activated = await f.service.api({ op: 'toggle', id: task.id });
  assert.equal(activated.enabled, true);
  assert.equal(activated.jobId, task.jobId);
  assert.equal(starts, 2);
  assert.equal(f.calls.filter((call) => call.body.path === '/jobinfo/add').length, 1);
  assert.equal(f.state().runs.length, 0);
});

test('editing an enabled scheduled task saves its new schedule without restarting the job', async (t) => {
  const f = await setup(t);
  const task = f.state().tasks[0];
  const schedule = { frequency: 'weekly', time: '10:12', days: ['1', '3'] };
  const saved = await f.service.api({
    op: 'save',
    task: { ...task, description: '低于96预警', schedule, frequency: '每周 周一、周三 10:12' },
  });
  assert.equal(saved.enabled, true);
  assert.deepEqual(f.state().tasks[0].schedule, schedule);
  assert.equal(f.state().tasks[0].description, '低于96预警');
  const scheduled = f.calls.filter((call) => call.body.operation === 'xxl');
  assert.deepEqual(
    scheduled.map((call) => call.body.path),
    ['/jobinfo/update'],
  );
  assert.equal(scheduled[0].body.data.id, '42');
  assert.equal(scheduled[0].body.data.scheduleConf, '0 12 10 ? * MON,WED');
  assert.equal(f.state().runs.length, 0);
});

test('editing a stopped task saves the new interval and keeps manual execution disabled', async (t) => {
  const f = await setup(t, { enabled: false });
  const task = f.state().tasks[0];
  const schedule = { frequency: 'interval', interval: '3' };
  const saved = await f.service.api({
    op: 'save',
    task: { ...task, schedule, frequency: '每隔 3 小时' },
  });
  assert.equal(saved.enabled, false);
  assert.deepEqual(f.state().tasks[0].schedule, schedule);
  const scheduled = f.calls.filter((call) => call.body.operation === 'xxl');
  assert.deepEqual(
    scheduled.map((call) => call.body.path),
    ['/jobinfo/update'],
  );
  assert.equal(scheduled[0].body.data.scheduleType, 'FIX_RATE');
  assert.equal(scheduled[0].body.data.scheduleConf, '10800');
  await assert.rejects(f.service.api({ op: 'run', id: 'task' }), /已停用/);
  assert.equal(f.state().runs.length, 0);
});

test('run now starts a scheduled task locally once and keeps its schedule intact', async (t) => {
  const answer = Promise.withResolvers();
  t.after(() => answer.resolve());
  const f = await setup(t, { answerGate: answer.promise });
  const originalSchedule = f.state().tasks[0].schedule;
  const receipt = await f.service.api({ op: 'run', id: 'task' });
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.run.status, '执行中');
  assert.equal(f.state().runs[0].id, receipt.run.id);
  await assert.rejects(f.service.api({ op: 'run', id: 'task' }), /上一次检测仍在执行/);
  answer.resolve();
  await f.finished;
  assert.equal(f.state().runs.length, 1);
  assert.equal(f.state().runs[0].status, '成功');
  assert.deepEqual(f.state().tasks[0].schedule, originalSchedule);
  assert.equal(f.state().tasks[0].enabled, true);
  assert.equal(f.calls.filter((call) => call.path === 'detection-prompt').length, 1);
  assert.ok(!f.calls.some((call) => call.body.operation === 'xxl'));
});

test('actual detection orchestration matches configured owners, queues one digest and reuses duplicate run receipts', async (t) => {
  const f = await setup(t);
  const result = await f.service.runTask('task', 'fixture-run');
  assert.equal(result.status, '成功');
  assert.equal(result.notificationRouting.directoryRevision, 3);
  assert.ok(
    result.notificationRouting.matches.every((row) => row.recipients[0].account === '10000001'),
  );
  assert.equal(f.calls.filter((call) => call.body.operation === 'feishu-recipient').length, 1);
  assert.ok(f.calls.every((call) => call.body.username !== 'self'));
  const prompt = f.calls.find((call) => call.path === 'detection-prompt').body.text;
  assert.match(prompt, /total: true/);
  assert.match(prompt, /四舍五入保留 1 位小数/);
  assert.match(prompt, /结构化 value、规则阈值和风险判断使用原始精度/);
  const persisted = f.state();
  assert.ok(persisted.events.every((event) => event.value === 94.9871 && event.level === '预警'));
  const sent = [];
  await drainNotifications({
    state: persisted,
    save: async () => {},
    locked: (fn) => fn(),
    send: async ({ card }) => {
      sent.push(card);
      return { messageId: 'om_fixture' };
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(
    sent[0].elements.at(-1).elements.filter((e) => /\*\*预警\*\*  95\.0%/.test(e.text?.content))
      .length,
    2,
  );
  assert.ok(persisted.events.every((event) => event.notifications[0].status === '已发送'));
  assert.equal((await f.service.runTask('task', 'fixture-run')).id, result.id);
  assert.equal(f.state().runs.length, 1);
});
test('unavailable directory leaves detection successful and records an explicit notification issue without fallback recipients', async (t) => {
  const f = await setup(t, { directoryError: true });
  const result = await f.service.runTask('task', 'directory-unavailable');
  assert.equal(result.status, '成功');
  assert.match(result.notificationIssue, /配置未能读取/);
  assert.equal(f.state().events.length, 2);
  assert.ok(f.state().events.every((event) => !event.notifications?.length));
  assert.equal(f.calls.filter((call) => call.body.operation === 'feishu-recipient').length, 0);
});
test('全品类范围通过同一人员校验后按一条责任关系保存', async (t) => {
  const f = await setup(t);
  const directory = await f.service.api({ op: 'owner-directory' });
  assert.ok(directory.categories.includes('全品类'));
  const rows = [{ ...owners[0], type: '基地×品类', scope: '华东 × 全品类' }];
  const result = await f.service.api({
    op: 'owner-directory-save',
    revision: directory.revision,
    owners: rows,
  });
  assert.deepEqual(result.owners, rows);
  assert.equal(f.calls.filter((call) => call.body.operation === 'feishu-recipient').length, 1);
});

test('saving owners verifies the employee and name through the shared service before any whitelist write', async (t) => {
  const f = await setup(t);
  await f.service.api({ op: 'owner-directory' });
  await assert.rejects(
    f.service.api({
      op: 'owner-directory-save',
      revision: 3,
      owners: [{ ...owners[0], name: '同名错误人员' }],
    }),
    /不匹配/,
  );
  assert.equal(f.calls.filter((call) => call.body.operation === 'directory-save').length, 0);
  await f.service.api({ op: 'owner-directory-save', revision: 3, owners });
  const saves = f.calls.filter((call) => call.body.operation === 'directory-save');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].body.directoryId, 'fixture-dir');
});

test('saving a new owner does not revalidate unchanged unavailable accounts', async (t) => {
  const f = await setup(t, { unavailableEmployee: '10000001' });
  await f.service.api({ op: 'owner-directory' });
  const newOwner = {
    type: '分仓',
    scope: '北京五环分仓',
    name: '测试负责人',
    employeeNo: '10000002',
  };
  const result = await f.service.api({
    op: 'owner-directory-save',
    revision: 3,
    owners: [...owners, newOwner],
  });
  assert.deepEqual(result.owners, [...owners, newOwner]);
  assert.deepEqual(
    f.calls
      .filter((call) => call.body.operation === 'feishu-recipient')
      .map((x) => x.body.username),
    ['10000002'],
  );
  await assert.rejects(
    f.service.api({
      op: 'owner-directory-save',
      revision: 3,
      owners: [...owners, { ...newOwner, employeeNo: '10000001' }],
    }),
    /北京五环分仓.*10000001.*所选GEA账号/,
  );
});

test('combined routing delivers to owners and named recipients, with one digest per recipient', async (t) => {
  const f = await setup(t);
  const task = f.state().tasks[0];
  await f.service.api({
    op: 'save',
    task: {
      ...task,
      notifyStrategy: 'combined',
      notifyRecipients: ['gea:10000001', 'gea:10000002'],
    },
  });
  const start = f.calls.length;
  const result = await f.service.runTask('task', 'combined');
  assert.deepEqual(
    f.calls
      .slice(start)
      .filter(({ body }) => body.operation === 'feishu-recipient')
      .map(({ body }) => body.username)
      .sort(),
    ['10000001', '10000002'],
  );
  assert.equal(result.notificationRouting.strategy, 'combined');
  const state = f.state();
  for (const event of state.events)
    assert.deepEqual(event.notifications.map((job) => job.receiveId).sort(), [
      '10000001',
      '10000002',
    ]);
  const sent = [];
  await drainNotifications({
    state,
    save: async () => {},
    locked: (fn) => fn(),
    send: async (job) => {
      sent.push(job.receiveId);
      return { messageId: 'om_test_' + job.receiveId };
    },
  });
  assert.deepEqual(sent.sort(), ['10000001', '10000002']);
});

test('combined routing retains explicit recipients when the owner directory is unavailable', async (t) => {
  const f = await setup(t, {
    directoryError: true,
    notifyStrategy: 'combined',
    notifyRecipients: ['gea:10000002'],
  });
  const run = await f.service.runTask('task', 'combined-unavailable');
  assert.match(run.notificationIssue, /负责人配置未能读取/);
  assert.ok(
    f
      .state()
      .events.every(
        (event) =>
          event.notifications.length === 1 && event.notifications[0].receiveId === '10000002',
      ),
  );
});

test('branch fill-rate scope is enforced at save and used for each warehouse during detection', async (t) => {
  let validScope = false;
  const metric = '订单满足率（分仓库存）';
  const f = await setup(t, {
    metric,
    initialScope: '基地',
    notifyStrategy: 'off',
    answerRows: (rows) =>
      validScope
        ? rows.map((row, index) => {
            const warehouse = ['济南分仓', '沈阳分仓'][index];
            return { ...row, scope: '分仓', objectKey: warehouse, objectName: warehouse };
          })
        : rows,
  });
  const task = f.state().tasks[0];
  await assert.rejects(f.service.api({ op: 'save', task }), /检测范围可选 品类、分仓/);
  assert.equal(f.calls.filter((call) => call.body?.operation === 'xxl').length, 0);

  await assert.rejects(f.service.runTask(task.id, 'old-task'), /请在检测任务中修改后重新执行/);
  assert.ok(f.calls.every((call) => call.path !== 'detection-prompt'));

  const saved = await f.service.api({
    op: 'save',
    task: { ...task, scope: '分仓', agentPreset: 'gea-html-inventory-apsplan' },
  });
  assert.equal(saved.agentPreset, 'gea-html-inventory-fc');
  assert.equal(saved.scope, '分仓');
  await assert.rejects(f.service.runTask(task.id, 'wrong-result-scope'), /检测颗粒度/);
  const prompt = f.calls.find((call) => call.path === 'detection-prompt').body.text;
  assert.match(prompt, /检测范围：分仓\n/);
  assert.match(prompt, /按有权限查询的分仓逐仓分组/);
  assert.equal(f.state().events.length, 0);

  validScope = true;
  assert.equal((await f.service.runTask(task.id, 'warehouse-results')).status, '成功');
  assert.deepEqual(
    f
      .state()
      .events.map((event) => event.scope)
      .sort(),
    ['沈阳分仓', '济南分仓'],
  );
  assert.ok(f.state().events.every((event) => event.scopeType === '分仓'));
});

test('后台暂停跳过通知，主动恢复只启动一次领取并带原会话回执', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let paused = true;
  let claimed = false;
  const requests = [];
  const { service } = await setup(t, {
    notifyRecipients: [],
    schedulerReply(input) {
      requests.push(input);
      if (input.recheck) {
        paused = false;
        return { resumed: true };
      }
      if (paused) return { paused: true };
      if (input.operation === 'poll' && !claimed) {
        claimed = true;
        return {
          job: { taskId: 'task', logId: 123, runKey: 'xxl-123' },
          receiptSession: 'first-login',
        };
      }
      return { enabled: false, job: null };
    },
  });
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await tick(1000);
  await tick(14000);
  assert.deepEqual(
    requests.map((x) => x.operation),
    ['poll'],
  );
  await service.api({ op: 'list' });
  assert.equal(requests.length, 1);
  await service.api({ op: 'recheck-warning-access' });
  for (let i = 0; i < 50 && requests.filter((x) => x.operation === 'poll').length < 3; i++)
    await tick(0);
  await tick(1000);
  assert.equal(requests.filter((x) => x.operation === 'poll').length, 3);
  const receipts = requests.filter((x) => x.operation === 'complete');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].receiptSession, 'first-login');
  assert.equal(receipts[0].logId, 123);
  assert.equal(receipts[0].code, 200);
  await tick(20 * 60_000 - 1001);
  assert.equal(requests.filter((x) => x.operation === 'poll').length, 3);
  await tick(1);
  assert.equal(requests.filter((x) => x.operation === 'poll').length, 4);
});

test('空队列不查询飞书，有待发送时继续检查，暂停时不发送', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const requests = [];
  const f = await setup(t, {
    schedulerReply(input) {
      requests.push(input.operation);
      return input.operation === 'poll' ? { job: null } : { paused: true };
    },
  });
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await tick(1000);
  assert.deepEqual(requests, ['poll']);
  await f.service.runTask('task', 'one');
  await tick(20 * 60_000 - 1);
  assert.deepEqual(requests, ['poll']);
  await tick(1);
  assert.deepEqual(requests, ['poll', 'poll', 'feishu-status']);
  assert.ok(f.state().events.every((e) => e.notifications[0].status === '待发送'));
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 0);
});

test('重复通知保留旧值并在合并卡片说明截止时间未更新或回退', async (t) => {
  let cutoff = '2026-11-16';
  const f = await setup(t, { answerRows: (rows) => rows.map((row) => ({ ...row, cutoff })) });
  await f.service.runTask('task', 'first');
  await f.service.runTask('task', 'same');
  cutoff = '2026-11-15';
  await f.service.runTask('task', 'older');
  const state = f.state();
  const sent = [];
  await drainNotifications({
    state,
    save: async () => {},
    locked: (fn) => fn(),
    send: async (job) => {
      sent.push(JSON.stringify(job.card));
      return { messageId: 'om_test' };
    },
  });
  assert.equal(sent.length, 3);
  assert.doesNotMatch(sent[0], /沿用上次/);
  assert.match(sent[1], /数据截止时间未变化，沿用上次/);
  assert.match(sent[2], /数据截止时间早于已有记录，沿用上次/);
  assert.ok(state.events.every((e) => e.cutoff.startsWith('2026-11-16')));
});

test('预警轮询网络失败后等满20分钟再重试', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let polls = 0;
  await setup(t, {
    schedulerReply(input) {
      if (input.operation === 'poll') polls++;
      throw Error('offline');
    },
  });
  for (const [ms, expected] of [
    [1000, 1],
    [20 * 60_000 - 1, 1],
    [1, 2],
  ]) {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(polls, expected);
  }
});

test('删除失败记录只影响自己的执行列表，保留任务、预警和调度去重', async (t) => {
  const failed = { id: 'failed', status: '失败', taskId: 'task', runKey: 'first' };
  const f = await setup(t, { runs: [failed] });
  await f.service.runTask('task', 'second');
  const before = structuredClone(f.state());
  const remove = () =>
    f.service.api({ op: 'delete-run', runId: failed.id, owner: { key: 'forged' } });
  await remove();
  const list = await f.service.api({ op: 'list' });
  assert.deepEqual(
    list.runs,
    before.runs.filter((r) => r.id !== failed.id),
  );
  assert.deepEqual(f.state().events, before.events);
  assert.deepEqual(f.state().tasks, before.tasks);
  const deleted = f.state().runs.find((r) => r.id === failed.id);
  assert.ok(Date.parse(deleted.deletedAt));
  await remove();
  assert.equal((await f.service.runTask('task', failed.runKey)).id, failed.id);
  assert.deepEqual((await f.service.api({ op: 'list' })).runs, list.runs);
  assert.equal(f.state().runs.length, before.runs.length);
});

test('已删除任务的历史失败记录可删除，成功、待核实和正在执行的记录不能删', async (t) => {
  const f = await setup(t, {
    runs: ['失败', '成功', '执行中', '待核实'].map((status) => ({
      id: status,
      taskId: 'task',
      status,
      runKey: status,
      notificationIssue: '发送失败',
    })),
  });
  f.state().tasks[0].deletedAt = new Date().toISOString();
  for (const runId of ['执行中', '成功', '待核实']) {
    await assert.rejects(
      f.service.api({ op: 'delete-run', runId, status: '失败' }),
      /只能删除失败/,
    );
  }
  await f.service.api({ op: 'delete-run', runId: '失败' });
  assert.deepEqual(
    (await f.service.api({ op: 'list' })).runs.map((run) => run.id),
    ['成功', '执行中', '待核实'],
  );
});

test('并发写入导致状态变化后重新校验，不覆盖最新回执', async (t) => {
  const f = await setup(t, {
    runs: [{ id: 'failed', taskId: 'task', status: '失败', runKey: 'first' }],
    beforeSave(current, incoming) {
      if (incoming.runs[0].deletedAt && current.runs[0].status === '失败') {
        current.runs[0].status = '成功';
        return true;
      }
    },
  });
  await assert.rejects(f.service.api({ op: 'delete-run', runId: 'failed' }), /只能删除失败/);
  const list = await f.service.api({ op: 'list' });
  assert.equal(list.runs[0].status, '成功');
});

test('上海时间同一时刻的任务只唤醒一次，执行确认后恢复20分钟空闲间隔', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: Date.parse('2026-12-18T08:55:00+08:00'),
  });
  const polls = [],
    receipts = [];
  const f = await setup(t, {
    notifyRecipients: [],
    schedulerReply(input) {
      if (input.operation === 'complete') receipts.push(input);
      if (input.operation === 'poll') {
        polls.push(Date.now());
        if (polls.length === 2)
          return { job: { taskId: 'task', logId: 18, runKey: 'xxl-18' }, receiptSession: 'owner' };
      }
      return { job: null, enabled: false };
    },
  });
  const tick = async (n) => {
    t.mock.timers.tick(n);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await tick(1000);
  await tick(299000);
  assert.equal(polls.length, 1);
  await tick(5000);
  for (let i = 0; i < 20 && polls.length < 3; i++) await tick(0);
  assert.equal(polls.length, 3);
  assert.deepEqual(
    receipts.map((x) => [x.logId, x.code]),
    [[18, 200]],
  );
  assert.equal(f.state().runs.length, 1);
  await tick(20 * 60_000 - 1);
  assert.equal(polls.length, 3);
  await tick(1);
  assert.equal(polls.length, 4);
});

test('手动任务占用领取时段，结束后立即再次领取而不重复手动执行', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const gate = Promise.withResolvers();
  const polls = [];
  const f = await setup(t, {
    answerGate: gate.promise,
    notifyRecipients: [],
    schedulerReply(input) {
      if (input.operation === 'poll') polls.push(input.busy);
      return { job: null, enabled: false };
    },
  });
  await f.service.api({ op: 'run', id: 'task' });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(polls, [true]);
  gate.resolve();
  await f.finished;
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(polls, [true, false]);
  assert.equal(f.state().runs.length, 1);
});

test('缺值列出多个对象并保留失败回执，重领同一调度不重复取数', async (t) => {
  const f = await setup(t, {
    notifyRecipients: [],
    answerRows: (rows) => rows.map((row) => ({ ...row, value: null, evidence: '日均需求为零' })),
  });
  await assert.rejects(
    f.service.runTask('task', 'xxl-missing'),
    /2 个对象.*汤圆.*日均需求为零.*饺子/,
  );
  const receipt = await f.service.runTask('task', 'xxl-missing');
  assert.equal(receipt.status, '失败');
  assert.equal(f.state().runs.length, 1);
  assert.deepEqual(f.state().events, []);
});

test('手动检测取数失败可见明确原因，不产生预警或飞书发送', async (t) => {
  const f = await setup(t, {
    answer: JSON.stringify({ complete: false, error: '当前范围没有已发布的同口径指标' }),
  });
  const { run } = await f.service.api({ op: 'run', id: 'task' });
  for (let i = 0; i < 20 && f.state().runs[0].status === '执行中'; i++)
    await new Promise((resolve) => setImmediate(resolve));
  const saved = (await f.service.api({ op: 'list' })).runs.find((x) => x.id === run.id);
  assert.equal(saved.status, '失败');
  assert.match(saved.result, /没有已发布的同口径指标/);
  assert.ok(saved.completedAt);
  assert.equal(
    f.calls.some((x) => x.body.operation === 'feishu-send'),
    false,
  );
});

test('已删除任务的旧预警保留历史，不再计入活跃、关闭或通知，停用任务不受影响', async (t) => {
  const f = await setup(t);
  await f.service.runTask('task', 'before-delete');
  const { tasks, events } = f.state();
  const [active, recovered] = events;
  Object.assign(recovered, { eventStatus: '已恢复', pendingClose: true });
  events.push({ ...active, id: 'closed', eventStatus: '已关闭', closedAt: active.first });
  tasks[0].enabled = false;
  const list = () => f.service.api({ op: 'list' });
  assert.equal((await list()).events.find((e) => e.id === active.id).eventStatus, '活跃');
  await f.service.api({ op: 'delete', id: 'task' });
  const selected = [{ id: active.id, eventStatus: '活跃', lastChecked: active.lastChecked }];
  const visible = await list();
  assert.equal(visible.tasks.length, 0);
  assert.equal(visible.runs.length, 1);
  assert.equal(visible.events.filter((e) => e.eventStatus === '已归档').length, 2);
  assert.equal(visible.events.find((e) => e.id === 'closed').eventStatus, '已关闭');
  assert.equal(visible.events.find((e) => e.id === recovered.id).archivedFrom, '已恢复');
  assert.equal(active.eventStatus, '活跃');
  assert.equal(active.closedAt, undefined);
  assert.ok(visible.events.every((e) => e.eventStatus !== '已归档' || !e.pendingClose));
  assert.deepEqual((await f.service.api({ op: 'close-events', events: selected })).closedIds, []);
  await assert.rejects(f.service.api({ op: 'close-event', id: active.id }), /已删除/);
  await assert.rejects(f.service.api({ op: 'notify-test', eventId: active.id }), /已删除/);
  await drainNotifications({
    state: f.state(),
    save: async () => {},
    locked: (fn) => fn(),
    send: async () => assert.fail('不应发送已删除任务的历史通知'),
  });
  assert.equal(f.state().events.find((e) => e.id === active.id).notifications[0].status, '已取消');
  assert.equal((await list()).events.filter((e) => e.eventStatus === '已归档').length, 2);
});
const roleDraft = {
  kind: 'role',
  recipient: { name: '测试负责人', id: '10000001' },
  schedule: { frequency: 'daily', time: '09:00' },
  metrics: ['订单满足率', '订单满足率（分仓库存）'].map((metricName) => ({
    metricName,
    dimension: '品类',
    scope: { 品类: '汤圆' },
  })),
};
test('角色配置不能越权、重复建或在缺少证据接口时调度', async (t) => {
  const { service, calls } = await setup(t);
  const save = (task) => service.api({ op: 'save', task });
  await assert.rejects(
    save({ ...roleDraft, metrics: [{ ...roleDraft.metrics[0], scope: { 品类: '未知' } }] }),
    /范围无效/,
  );
  const task = await save(roleDraft);
  assert.equal(task.enabled, false);
  await assert.rejects(save(roleDraft), /已有/);
  await assert.rejects(service.api({ op: 'toggle', id: task.id }), /授权和问数证据/);
  await service.api({ op: 'delete', id: task.id });
  assert.equal((await save(roleDraft)).configVersion, 1);
  assert.equal(
    calls.some((c) => ['xxl', 'feishu-send'].includes(c.body?.operation)),
    false,
  );
});
test('角色任务单批单次分析、验证后先写再发、重复执行不重发、证据缺失不推送', async (t) => {
  let proof;
  const roleAccess = { authorize: async () => true, evidence: async () => proof };
  const roleAnswer = (state) => {
    const run = state.runs[0];
    const metrics = run.metrics.map((m) => ({
      ...m,
      level: '严重',
      objects: [
        {
          objectType: '品类',
          objectId: '汤圆',
          objectName: '汤圆',
          dimensionIds: { 品类: '汤圆' },
          actualValue: 80,
          unit: m.unit,
          targetValue: 95,
          targetOperator: '≥',
          level: '严重',
          dataDate: '2025-01-01',
        },
      ],
    }));
    proof = {
      complete: run.runKey === 'a',
      taskId: run.taskId,
      recipientId: run.recipient.id,
      executionId: run.id,
      metrics: metrics.map((m) => ({ ...m, queryRef: 'mock', rows: m.objects, complete: true })),
    };
    return { taskId: run.taskId, executionId: run.id, status: 'ok', metrics };
  };
  const { service, state, calls } = await setup(t, { roleAccess, roleAnswer });
  const task = await service.api({ op: 'save', task: roleDraft });
  const run = await service.runTask(task.id, 'a');
  assert.equal(run.delivery.messageId, 'om_mock');
  assert.equal(run.roleResult.counts.严重, 2);
  await service.runTask(task.id, 'a');
  assert.equal(calls.filter((c) => c.path === 'detection-prompt').length, 1);
  await assert.rejects(service.runTask(task.id, 'b'), /取数凭证/);
  assert.equal(state().events.length, 0);
  assert.equal(calls.filter((c) => c.body?.operation === 'feishu-send').length, 1);
});

function queriedGap(row) {
  return {
    ...row,
    value: null,
    status: '暂无数据',
    dataStatus: 'queried-null',
    missingReason: '日均需求为零',
    evidence: '已完整查询，分母为零',
  };
}

test('部分缺数继续处理，手动与定时均只推送有效异常，缺数不恢复原事件', async (t) => {
  let mode = 'some';
  const f = await setup(t, {
    answerRows: (rows) => (mode === 'all' ? rows.map(queriedGap) : [queriedGap(rows[0]), rows[1]]),
  });
  const first = await f.service.runTask('task', 'xxl-partial');
  assert.equal(first.status, '部分成功');
  assert.match(first.prompt, /继续检测其他对象/);
  assert.match(first.result, /汤圆.*日均需求为零/);
  assert.equal(first.response.results.length, 2);
  assert.equal(first.created, 1);
  const [event] = f.state().events;
  assert.equal(event.scope, '饺子');
  assert.equal(event.notifications.length, 1);
  assert.equal(f.state().events.length, 1);
  assert.equal((await f.service.runTask('task', 'xxl-partial')).id, first.id);
  mode = 'all';
  const kept = structuredClone(f.state().events);
  const empty = await f.service.runTask('task', 'manual-empty');
  assert.equal(empty.status, '暂无数据');
  assert.equal(empty.recovered, 0);
  assert.deepEqual(f.state().events, kept);
  mode = 'some';
  const next = await f.service.runTask('task', 'manual-partial');
  assert.equal(next.status, '部分成功');
  assert.equal(f.state().events.length, 1);
  assert.equal(f.state().events[0].notifications.length, 2);
});

test('定时检测逐项隔离异常，不覆盖既有预警或影响其他对象推送', async (t) => {
  let bad;
  const f = await setup(t, {
    answerRows: (rows) => (bad ? [bad(rows[0]), rows[1]] : rows),
  });
  await f.service.runTask('task', 'initial');
  const original = structuredClone(f.state().events.find((event) => event.scope === '汤圆'));
  for (const [index, change] of [
    () => null,
    (row) => ({ ...queriedGap(row), dataStatus: null }),
    (row) => ({ ...row, value: 'NaN' }),
    (row) => ({ ...row, value: 101, status: '健康' }),
    (row) => ({ ...row, unit: '件' }),
    (row) => ({ ...row, evidence: ' ' }),
    (row) => ({ ...row, status: '健康' }),
    (row) => ({ ...row, rule: { ...row.rule, taskQuote: '错误规则' } }),
    (row) => ({ ...queriedGap(row), value: 0 }),
    (row) => ({ ...row, dataStatus: 'invalid', missingReason: '排产重复' }),
    (row) => ({ ...row, scope: '基地' }),
  ].entries()) {
    bad = change;
    const key = 'xxl-invalid-' + index;
    const run = await f.service.runTask('task', key);
    assert.equal(run.status, '部分成功');
    assert.equal(run.recovered, 0);
    assert.equal(run.response.results[0].dataStatus, 'invalid');
    assert.ok(run.response.results[0].missingReason);
    assert.deepEqual(
      f.state().events.find((e) => e.scope === '汤圆'),
      original,
    );
    assert.equal(f.state().events.find((e) => e.scope === '饺子').notifications.length, index + 2);
    assert.equal((await f.service.runTask('task', key)).id, run.id);
  }
});

test('重复对象整组跳过，保留独立对象，避免采用冲突中的任何一条', async (t) => {
  const f = await setup(t, {
    answerRows: ([a, b]) => [a, b, { ...a, objectKey: '品类-汤圆', status: '健康', value: 100 }],
  });
  const run = await f.service.runTask('task', 'xxl-duplicate');
  assert.equal(run.status, '部分成功');
  assert.match(run.result, /汤圆.*重复/);
  assert.deepEqual(
    f.state().events.map((event) => event.scope),
    ['饺子'],
  );
  assert.equal(f.state().events[0].notifications.length, 1);
});

test('无法确认全量覆盖或全部对象无效时禁止推送', async (t) => {
  const f = await setup(t, { answerRows: ([a]) => [a, a] });
  await assert.rejects(f.service.runTask('task', 'duplicate-only'), /重复/);
  assert.equal(f.state().events.length, 0);
  const g = await setup(t, {
    answer: JSON.stringify({ complete: false, error: '分页不完整', results: [{}] }),
  });
  await assert.rejects(g.service.runTask('task', 'missing-page'), /分页不完整/);
  assert.equal(g.state().events.length, 0);
});

test('角色任务缺数时只合并有效异常，健康或全空不发，漏返拦截，发送前再核验', async (t) => {
  let proof, mode;
  const roleAccess = {
    authorize: async ({ stage, run }) =>
      stage !== 'send' || (!!run?.roleResult && mode !== 'revoked'),
    evidence: async () => proof,
  };
  const roleAnswer = (state) => {
    const run = state.runs[0];
    const metrics = run.metrics.map((m, i) => {
      const gap = i === 0 || mode === 'empty';
      const level = gap ? '暂无数据' : mode === 'healthy' ? '健康' : '严重';
      return {
        ...m,
        level,
        objects: [
          {
            objectId: '汤圆',
            objectType: '品类',
            objectName: '汤圆',
            dimensionIds: { 品类: '汤圆' },
            actualValue: gap ? null : level === '健康' ? 96 : 80,
            unit: m.unit,
            targetValue: 95,
            targetOperator: '≥',
            level,
            dataDate: '2025-01-01',
            missingReason: gap ? '源数据为空' : null,
          },
        ],
      };
    });
    proof = {
      complete: true,
      taskId: run.taskId,
      executionId: run.id,
      recipientId: run.recipient.id,
      metrics: metrics.map((m) => ({
        ...m,
        queryRef: 'mock',
        rows: structuredClone(m.objects),
        complete: true,
      })),
    };
    if (mode === 'omitted') metrics[0].objects = [];
    if (mode === 'blocked') return { status: 'blocked', issues: ['越权私有数据'] };
    proof.metrics[0].rows[0].privateRaw = '不能下发';
    return { taskId: run.taskId, executionId: run.id, status: 'ok', metrics };
  };
  const deliveries = [];
  const f = await setup(t, {
    roleAccess,
    roleAnswer,
    roleSend(body) {
      deliveries.push(body);
      if (mode === 'unknown') return { ok: false, unknown: true, retryable: true };
      if (mode === 'retry' && deliveries.length === 2)
        return { ok: false, unknown: false, retryable: true };
      return { ok: true, messageId: 'om_' + mode };
    },
  });
  const task = await f.service.api({ op: 'save', task: roleDraft });
  const execute = (key) => {
    mode = key;
    return f.service.runTask(task.id, key);
  };
  const partial = await execute('partial');
  assert.equal(partial.status, '部分成功');
  assert.equal(partial.delivery.status, '已发送');
  assert.match(JSON.stringify(partial.delivery.card), /缺数对象 1 个/);
  assert.match(
    partial.delivery.card.elements.at(-1).elements[0].fields[0].text.content,
    /测试设置人/,
  );
  assert.equal(partial.roleResult.counts.严重, 1);
  assert.doesNotMatch(JSON.stringify(partial.roleResult), /不能下发/);
  assert.equal(partial.roleResult.counts.暂无数据, 1);
  const healthy = await execute('healthy');
  assert.equal(healthy.status, '部分成功');
  assert.equal(healthy.delivery.status, '无需发送');
  const empty = await execute('empty');
  assert.equal(empty.status, '暂无数据');
  assert.equal(empty.delivery.reason, '无有效结果');
  await assert.rejects(execute('omitted'), /取数凭证/);
  assert.equal(f.state().runs[0].status, '待核实');
  await assert.rejects(execute('blocked'), /授权不足/);
  assert.equal(f.state().runs[0].status, '已拦截');
  assert.doesNotMatch(JSON.stringify(f.state().runs[0]), /越权私有数据/);
  const revoked = await execute('revoked');
  assert.equal(revoked.delivery.status, '未发送');
  assert.equal(f.calls.filter((c) => c.body?.operation === 'feishu-send').length, 1);
  const retry = await execute('retry');
  assert.equal(retry.delivery.status, '已发送');
  assert.equal(retry.delivery.attempts.length, 2);
  assert.deepEqual(deliveries[1], deliveries[2]);
  const unknown = await execute('unknown');
  assert.equal(unknown.delivery.status, '发送待核实');
  assert.equal(unknown.delivery.attempts.length, 1);
  await execute('unknown');
  assert.equal(deliveries.length, 4);
});

test('指定接收人重复推送模式不夹带缺数对象的旧异常', async (t) => {
  let gap = false;
  const f = await setup(t, {
    notifyStrategy: 'specified',
    answerRows: (rows) => (gap ? [queriedGap(rows[0]), rows[1]] : rows),
  });
  await f.service.runTask('task', 'before-gap');
  const prior = f.state().events.find((e) => e.scope === '汤圆');
  assert.equal(prior.notifications.length, 1);
  gap = true;
  const run = await f.service.runTask('task', 'after-gap');
  assert.equal(run.status, '部分成功');
  assert.deepEqual(
    f.state().events.find((e) => e.id === prior.id),
    prior,
  );
  assert.equal(f.state().events.find((e) => e.scope === '饺子').notifications.length, 2);
});

test('人员预警结果持久化失败零发送，中断后仅从已保存批次恢复一次', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-12-22T09:10:06+08:00'),
  });
  let proof,
    fail = 'result',
    allowHistory = true;
  const f = await setup(t, {
    schedulerReply: accepting,
    roleAccess: {
      authorize: async ({ stage, task, run }) =>
        stage !== 'history' ||
        (run?.configVersion === task.configVersion && (allowHistory || task.configVersion !== 1)),
      evidence: async () => proof,
    },
    beforeSave(_current, next) {
      const row = next.runs[0];
      if (
        (fail === 'result' && row?.delivery?.status === '待发送') ||
        (fail === 'card' && row?.delivery?.card)
      )
        throw Error('模拟中断');
    },
    roleAnswer(state) {
      const run = state.runs[0];
      const metrics = run.metrics.map((m) => ({
        ...m,
        level: '严重',
        objects: [
          {
            objectType: '品类',
            objectId: '汤圆',
            objectName: '汤圆',
            dimensionIds: { 品类: '汤圆' },
            actualValue: 78,
            unit: m.unit,
            targetValue: 95,
            targetOperator: '≥',
            level: '严重',
            dataDate: '2025-01-01',
          },
        ],
      }));
      proof = {
        complete: true,
        taskId: run.taskId,
        recipientId: run.recipient.id,
        executionId: run.id,
        metrics: metrics.map((m) => ({ ...m, queryRef: 'test', rows: m.objects, complete: true })),
      };
      return { taskId: run.taskId, executionId: run.id, status: 'ok', metrics };
    },
  });
  const task = await f.service.api({ op: 'save', task: roleDraft });
  const execute = (key) => f.service.runTask(task.id, key);
  const sent = () => f.calls.filter((c) => c.body?.operation === 'feishu-send').length;
  await assert.rejects(execute('unsaved'));
  assert.equal(sent(), 0);
  fail = 'card';
  await execute('resume').catch(() => {});
  assert.equal(f.state().runs[0].delivery.status, '待发送');
  assert.equal(sent(), 0);
  fail = null;
  t.mock.timers.tick(1000);
  await untilDelivery(() => f.state().runs[0].delivery.status === '已发送');
  const recovered = await execute('resume');
  assert.equal(recovered.delivery.status, '已发送');
  await execute('resume');
  assert.equal(sent(), 1);
  assert.equal(f.calls.filter((c) => c.path === 'detection-prompt').length, 2);
  const updated = structuredClone(roleDraft);
  updated.metrics[0].scope.品类 = '全部';
  await f.service.api({ op: 'save', task: { ...updated, id: task.id } });
  const second = await execute('updated');
  const values = second.roleResult.metrics.map((m) => m.objects[0].previousValue);
  assert.deepEqual(values, [null, 78]);
  const history = async () =>
    (await f.service.api({ op: 'list' })).runs.find((r) => r.id === recovered.id);
  assert.equal((await history()).metrics[0].scope.品类, '汤圆');
  allowHistory = false;
  assert.equal((await history()).roleResult, undefined);
  assert.equal((await history()).delivery, undefined);
  const masked = (await f.service.api({ op: 'list' })).runs.find((r) => r.id === second.id);
  assert.equal(masked.delivery.card, undefined);
  assert.equal(masked.roleResult.metrics[1].objects[0].previousValue, null);
  assert.equal(masked.roleResult.metrics[1].objects[0].firstTriggeredAt, null);
  assert.equal(masked.roleResult.metrics[1].objects[0].actualValue, 78);
});

test('人员任务拒绝缺键、多键、空范围、重复或错配指标及全局范围，配置和调度不变', async (t) => {
  const f = await setup(t);
  const save = (task) => f.service.api({ op: 'save', task });
  const task = await save(roleDraft);
  const first = roleDraft.metrics[0];
  const before = structuredClone(f.state());
  const offset = f.calls.length;
  for (const invalid of [
    { metrics: [{ ...first, dimension: '品类*基地' }] },
    { metrics: [{ ...first, scope: { 品类: '汤圆', 基地: '华东' } }] },
    { metrics: [{ ...first, scope: { 品类: null } }] },
    { metrics: [first, first] },
    { metrics: [{ ...first, metricId: task.metrics[1].metricId }] },
    { scope: '全部' },
  ])
    await assert.rejects(save({ ...roleDraft, id: task.id, ...invalid }), /范围|指标/);
  assert.deepEqual(f.state(), before);
  assert.equal(
    f.calls
      .slice(offset)
      .some(
        (c) =>
          c.path === 'detection-prompt' ||
          c.body?.operation === 'feishu-send' ||
          c.path?.includes('jobinfo/'),
      ),
    false,
  );
});

test('正式桥接按会话核验证据，缺数继续、异常合并、权限收回后不投递', async (t) => {
  let query,
    allow = true,
    calls = 0,
    forged = false;
  const f = await setup(t, {
    registerTool: (q) => {
      query = q;
    },
    authority: (b) => {
      assert.equal(b.operator, status.user.id);
      assert.equal(b.recipient, roleDraft.recipient.id);
      if (b.operation === 'warning-access') return { allowed: allow };
      calls++;
      const missing = b.metric === '作废率';
      return {
        allowed: allow,
        code: missing ? 'cancellation' : 'fulfillment',
        complete: true,
        queryRef: 'ref',
        start: b.date.slice(0, 8) + '01',
        end: new Date(Date.parse(b.date) - 86400000).toISOString().slice(0, 10),
        rows: [
          {
            labels: ['汤圆'],
            unit: '%',
            target: missing ? '<6%' : '>95%',
            denominator: missing ? 0 : 100,
            value: missing ? null : 83,
            reason: missing ? '分母为0' : null,
          },
        ],
      };
    },
    roleAnswer: async (state) => {
      const id = state.runs[0].id;
      await assert.rejects(query('other', id));
      await assert.rejects(query('fixture-session', id + 'x'));
      const a = await query('fixture-session', id);
      assert.equal(await query('fixture-session', id), a);
      const value = JSON.parse(a);
      if (forged) value.metrics[0].objects[0].actualValue = 86;
      return value;
    },
  });
  const draft = {
    ...roleDraft,
    metrics: [roleDraft.metrics[0], { ...roleDraft.metrics[0], metricName: '作废率' }],
  };
  await assert.rejects(
    f.service.api({
      op: 'save',
      task: { ...roleDraft, metrics: [{ ...roleDraft.metrics[0], metricName: '超时订单数' }] },
    }),
  );
  const task = await f.service.api({ op: 'save', task: draft });
  const run = await f.service.runTask(task.id, 'manual-pair');
  assert.equal(run.status, '部分成功', run.result);
  assert.equal(calls, 2);
  assert.equal(run.delivery.status, '已发送');
  assert.match(run.delivery.card.elements[0].fields[0].text.content, /83%/);
  assert.equal(run.delivery.card.header.template, 'red');
  assert.match(
    run.delivery.card.elements.at(-1).elements[1].text.content,
    /健康 &gt;95%，严重 &lt;90%/,
  );
  assert.match(
    run.delivery.card.elements.at(-1).elements[0].fields[4].text.content,
    /-01 至 .*当月累计/,
  );
  await assert.rejects(query('fixture-session', run.id));
  forged = true;
  await assert.rejects(f.service.runTask(task.id, 'manual-forged'), /待核实/);
  allow = false;
  await assert.rejects(f.service.runTask(task.id, 'manual-denied'), /权限|授权/);
  const list = await f.service.api({ op: 'list' });
  assert.ok(!list.runs.find((r) => r.id === run.id)?.roleResult);
  assert.equal(calls, 4);
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 1);
});

for (const metric of ['60天以上库存占比', '60天以上大日期库存量']) {
  test(metric + '使用受权基地快照，保留缺值并按原始数量判级，不重复写入', async (t) => {
    const rows = [
      { base: '华南', total: 1000000, qty: 19999, share: 0.02 },
      { base: '西南', total: 1000000, qty: 40001, share: 0.04 },
      { base: '郑州', total: 500, qty: 15, share: 0.03 },
      { base: '遂平', total: 0, qty: 0, share: null },
      { base: '华东', total: 100, qty: null, share: null },
    ];
    let count = 0;
    const f = await setup(t, {
      initialScope: '基地',
      metric,
      notifyStrategy: 'specified',
      authority(input) {
        assert.deepEqual(input, { operation: 'warning-inventory-age', operator: status.user.id });
        count++;
        return { date: '2026-12-21', queryRef: 'test', rows };
      },
    });
    const result = await f.service.runTask('task', 'day');
    assert.equal(result.status, '部分成功');
    assert.equal((await f.service.runTask('task', 'day')).id, result.id);
    assert.equal(count, 1);
    assert.equal(f.state().events.length, 2);
    assert.equal(f.state().events.find((e) => e.scope === '西南').level, '严重');
    const event = f.state().events.find((e) => e.scope === '郑州');
    assert.equal(event.level, '预警');
    assert.equal(event.value, metric.endsWith('占比') ? 3 : 15);
    assert.equal(event.notifications.length, 1);
    assert.ok(!f.calls.some((c) => c.path === 'detection-prompt'));
  });
}

test('检测流忽略取消时仍限时回写，迟到的结果不能触发推送或覆盖下一轮', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const gate = Promise.withResolvers();
  const f = await setup(t, { answerGate: gate.promise });
  await f.service.api({ op: 'run', id: 'task' });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(540000);
  await new Promise((resolve) => setImmediate(resolve));
  const failed = f.state().runs[0];
  assert.equal(failed.status, '失败');
  assert.match(failed.result, /超过9分钟/);
  assert.ok(failed.completedAt);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.state().events.length, 0);
  assert.equal((await f.service.runTask('task', 'next-time')).status, '成功');
  assert.equal(f.state().runs[1].status, '失败');
});

test('补记中断回执仅处理本人的超时批次，同一时段不重新派发', async (t) => {
  const overdue = {
    taskId: 'task',
    id: 'old',
    runKey: 'old-slot',
    status: '执行中',
    at: new Date(Date.now() - 660000).toISOString(),
  };
  const f = await setup(t, {
    runs: [
      overdue,
      { ...overdue, id: 'other', taskId: 'other' },
      { ...overdue, id: 'unknown', at: '' },
    ],
  });
  const receipt = await f.service.runTask('task', 'old-slot');
  assert.equal(receipt.status, '待核实');
  assert.ok(receipt.completedAt);
  assert.deepEqual(
    f.state().runs.map((r) => r.status),
    ['待核实', '执行中', '执行中'],
  );
  assert.equal(
    f.calls.some((c) => c.path === 'detection-prompt'),
    false,
  );
  assert.equal(f.state().events.length, 0);
});

async function untilDelivery(check) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(check());
}
const accepting = (input) => (input.operation === 'poll' ? { job: null } : { enabled: true });
test('上一批发出期间完成新批次，两个批次分别合并并回写，读写冲突不重发', async (t) => {
  const gate = Promise.withResolvers();
  const sent = [];
  const conflict = new Set();
  const f = await setup(t, {
    schedulerReply: accepting,
    async metricSend(body) {
      sent.push(body.uuid);
      if (sent.length === 1) await gate.promise;
      return { ok: true, messageId: 'om_' + sent.length };
    },
    beforeSave(current, next) {
      const status = next.events[0]?.notifications?.[0]?.status;
      if (!['发送中', '已发送'].includes(status) || conflict.has(status)) return false;
      current.tasks[0].external = status;
      conflict.add(status);
      return true;
    },
  });
  const run = () => f.service.api({ op: 'run', id: 'task' });
  await run();
  await untilDelivery(() => sent.length === 1);
  await run();
  await untilDelivery(() => f.state().events[0]?.notifications?.length === 2);
  gate.resolve();
  await untilDelivery(() => f.state().events[0].notifications[1]?.status === '已发送');
  assert.equal(sent.length, 2);
  assert.equal(new Set(sent).size, 2);
  assert.equal(f.state().tasks[0].external, '已发送');
  assert.deepEqual([...conflict], ['发送中', '已发送']);
  for (const e of f.state().events)
    assert.deepEqual(
      e.notifications.map((n) => n.messageId),
      ['om_1', 'om_2'],
    );
});
test('手动补发立即投递同一批次，状态未知、已归档及停用都不重发', async (t) => {
  const sent = [];
  const f = await setup(t, {
    schedulerReply: accepting,
    metricSend(body) {
      sent.push(body.uuid);
      return { ok: true, messageId: 'om_recovered' };
    },
  });
  const run = await f.service.runTask('task', 'failed');
  const batchId = 'b'.repeat(32);
  for (const event of f.state().events)
    Object.assign(event.notifications[0], { batchId, status: '发送失败' });
  const retry = () => f.service.api({ op: 'retry-notification', runId: run.id, batchId });
  f.state().events[0].eventStatus = '已归档';
  await assert.rejects(retry(), /仅可补发/);
  f.state().events[0].eventStatus = '活跃';
  f.state().tasks[0].enabled = false;
  await assert.rejects(retry(), /停用/);
  f.state().tasks[0].enabled = true;
  await retry();
  await untilDelivery(() => f.state().events[0].notifications[0].status === '已发送');
  await assert.rejects(retry(), /仅可补发/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0], f.state().events[0].notifications[0].batchId);
});
test('待发送后更换指定人，旧接收人不能继续接收', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = await setup(t, {
    notifyStrategy: 'specified',
    notifyRecipients: ['gea:10000001'],
    schedulerReply: accepting,
  });
  await f.service.runTask('task', 'revoked');
  f.state().tasks[0].notifyRecipients = ['gea:10000002'];
  t.mock.timers.tick(1000);
  await untilDelivery(() => f.state().events[0].notifications[0].status === '发送失败');
  assert.match(f.state().events[0].notifications[0].error, /负责人已变更/);
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 0);
});
test('重启后只读核对历史飞书回执，丢失结果不补派，近期在途不干预', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-12-22T10:00:00+08:00'),
  });
  const stale = new Date(Date.now() - 700_000).toISOString();
  const old = 'a'.repeat(32),
    lost = 'b'.repeat(32),
    fresh = 'c'.repeat(32),
    role = 'd'.repeat(32);
  const queries = [];
  const f = await setup(t, {
    schedulerReply(input) {
      if (input.receiptIds) {
        queries.push(...input.receiptIds);
        return {
          enabled: true,
          receipts: { [old]: { messageId: 'om_original1' }, [role]: { messageId: 'om_role1' } },
        };
      }
      return accepting(input);
    },
  });
  await f.service.runTask('task', 'original');
  const state = f.state();
  for (const [i, event] of state.events.entries())
    Object.assign(event.notifications[0], {
      status: '发送中',
      attemptedAt: stale,
      batchId: i ? lost : old,
    });
  state.events[0].notifications.push({
    ...state.events[0].notifications[0],
    id: 'fresh',
    batchId: fresh,
    attemptedAt: new Date().toISOString(),
  });
  state.runs.push({
    id: 'role-run',
    kind: 'role',
    taskId: 'task',
    at: stale,
    status: '成功',
    delivery: { id: role, status: '发送中，待核实' },
  });
  await f.service.api({ op: 'list' });
  t.mock.timers.tick(1000);
  await untilDelivery(() => f.state().events[0].notifications[0].messageId);
  assert.deepEqual(queries.sort(), [old, lost, role]);
  assert.equal(f.state().events[0].notifications[0].messageId, 'om_original1');
  assert.equal(f.state().events[1].notifications[0].status, '待核实');
  assert.equal(f.state().events[0].notifications[1].status, '发送中');
  assert.equal(f.state().runs.at(-1).delivery.messageId, 'om_role1');
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 0);
});
test('触发时点网络波动一分钟后重试，调度回执复用原登录会话和日志，模型只执行一次', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: Date.parse('2026-12-22T09:00:05+08:00'),
  });
  let polls = 0;
  const receipts = [];
  const f = await setup(t, {
    notifyStrategy: 'off',
    schedulerReply(input) {
      if (input.operation === 'poll') {
        polls++;
        if (polls === 1) throw Error('offline');
        if (polls === 2)
          return { job: { taskId: 'task', logId: 901, runKey: 'xxl-901' }, receiptSession: 'A' };
      }
      if (input.operation === 'complete') {
        receipts.push(input);
        if (receipts.length === 1) throw Error('lost ack');
      }
      return accepting(input);
    },
  });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(60000);
  await untilDelivery(() => receipts.length === 2);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(receipts[0].receiptSession, 'A');
  assert.equal(f.state().runs.length, 1);
});

test('角色检测流中断也在九分钟回写失败，迟到答案无权发送', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const gate = Promise.withResolvers();
  const f = await setup(t, {
    schedulerReply: accepting,
    answerGate: gate.promise,
    roleAccess: {
      authorize: async () => true,
      evidence: async () => assert.fail('迟到结果不再核验'),
    },
    roleAnswer: () => ({ status: 'review' }),
  });
  const task = await f.service.api({ op: 'save', task: roleDraft });
  const running = f.service.runTask(task.id, 'role-timeout');
  const rejected = assert.rejects(running, /超过9分钟/);
  await untilDelivery(() => f.calls.some((c) => c.path === 'detection-prompt'));
  t.mock.timers.tick(540000);
  await rejected;
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.state().runs[0].status, '失败');
  assert.ok(f.state().runs[0].completedAt);
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 0);
});
test('预检短暂不可用时保留待发并重试一次，单人拒收不阻塞其余人', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let checks = 0;
  const deliveries = [];
  const f = await setup(t, {
    notifyStrategy: 'specified',
    notifyRecipients: ['gea:10000001', 'gea:10000002'],
    schedulerReply(input) {
      if (input.operation === 'feishu-status' && ++checks === 1) throw Error('brief outage');
      return accepting(input);
    },
    metricSend(body) {
      deliveries.push(body.username);
      return body.username === '10000001'
        ? { ok: false, unknown: false, error: '接收人不在可用范围' }
        : { ok: true, messageId: 'om_person2' };
    },
  });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  await f.service.api({ op: 'run', id: 'task' });
  await untilDelivery(() => checks === 1);
  assert.equal(deliveries.length, 0);
  t.mock.timers.tick(60000);
  await untilDelivery(() => f.state().events[0].notifications[1].messageId);
  assert.deepEqual(deliveries, ['10000001', '10000002']);
  assert.deepEqual(
    f.state().events[0].notifications.map((n) => n.status),
    ['发送失败', '已发送'],
  );
});

test('定时到点首次空队列后继续领取延迟派发，回执后恢复空闲间隔', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: Date.parse('2026-12-23T08:59:00+08:00'),
  });
  const due = Date.parse('2026-12-23T09:00:00+08:00');
  let offered = false,
    polls = 0;
  const replies = [];
  const f = await setup(t, {
    notifyStrategy: 'off',
    schedulerReply(input) {
      if (input.operation === 'complete') replies.push(input.logId);
      if (input.operation === 'poll') {
        polls++;
        if (!offered && Date.now() >= due + 12000) {
          offered = true;
          return {
            job: { taskId: 'task', logId: 1001, runKey: 'xxl-1001' },
            receiptSession: 'user',
          };
        }
      }
      return { job: null, enabled: false };
    },
  });
  for (const ms of [1000, 64000, 15000]) {
    t.mock.timers.tick(ms);
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual(replies, [1001]);
  const total = polls;
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.equal(polls, total);
  assert.equal(f.state().runs.length, 1);
});

test('空闲轮询断网后修改到午夜，上海时间按新时刻唤醒且保存不执行', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: Date.parse('2026-12-23T23:59:00+08:00'),
  });
  const polls = [];
  const f = await setup(t, {
    notifyStrategy: 'off',
    schedulerReply(input) {
      if (input.operation === 'poll') {
        polls.push(Date.now());
        if (polls.length === 1) throw Error('offline');
      }
      return { job: null, enabled: false };
    },
  });
  t.mock.timers.tick(1000);
  await new Promise((r) => setImmediate(r));
  await f.service.api({
    op: 'save',
    task: {
      ...f.state().tasks[0],
      runImmediately: true,
      schedule: { frequency: 'daily', time: '00:00', timezone: 'Asia/Shanghai' },
      frequency: '每天 00:00',
    },
  });
  const calls = f.calls.filter((x) => x.body.operation === 'xxl');
  assert.deepEqual(
    calls.map((x) => x.body.data.scheduleConf),
    ['0 0 0 * * ?'],
  );
  assert.equal(f.state().runs.length, 0);
  t.mock.timers.tick(64000);
  await new Promise((r) => setImmediate(r));
  assert.equal(polls.at(-1), Date.parse('2026-12-24T00:00:05+08:00'));
});

test('只改时间遇到并发回执，保留回执且不重复修改调度', async (t) => {
  let conflict = true;
  const f = await setup(t, {
    beforeSave(state) {
      if (!conflict) return false;
      conflict = false;
      state.tasks[0].lastRun = '2026-12-23T01:04:00Z';
      state.runs.unshift({ id: 'late', taskId: 'task', status: '成功', runKey: 'xxl-100' });
      return true;
    },
  });
  await f.service.api({
    op: 'save',
    task: {
      ...f.state().tasks[0],
      schedule: { frequency: 'daily', time: '11:27' },
      frequency: '每天 11:27',
    },
  });
  assert.equal(f.state().tasks[0].schedule.time, '11:27');
  assert.equal(f.state().tasks[0].lastRun, '2026-12-23T01:04:00Z');
  assert.deepEqual(
    f.state().runs.map((r) => r.id),
    ['late'],
  );
  assert.equal(f.calls.filter((x) => x.body.operation === 'xxl').length, 1);
});

test('同一分钟分批派发四个任务，重复领取相同日志只算一次', async (t) => {
  const due = Date.parse('2026-12-23T09:00:00+08:00');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: due - 60000 });
  const queue = [
    [0, 30],
    [10, 31],
    [18, 32],
    [30, 32],
    [60, 33],
  ];
  const receipts = [];
  const f = await setup(t, {
    notifyStrategy: 'off',
    schedulerReply(input) {
      if (input.operation === 'complete') receipts.push([input.logId, input.code]);
      if (input.operation === 'poll' && queue.length && Date.now() >= due + 1000 * queue[0][0]) {
        const [, logId] = queue.shift();
        return {
          job: { taskId: logId === 30 ? 'task' : 'task' + logId, logId, runKey: 'xxl-' + logId },
          receiptSession: 'user',
        };
      }
      return { job: null, enabled: false };
    },
  });
  for (const n of [31, 32, 33])
    f.state().tasks.push({ ...structuredClone(f.state().tasks[0]), id: 'task' + n, jobId: n });
  await f.service.api({ op: 'list' });
  for (const ms of [1000, 64000, 15000, 15000, 15000, 15000]) {
    t.mock.timers.tick(ms);
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual(
    receipts,
    [30, 31, 32, 32, 33].map((id) => [id, 200]),
  );
  assert.deepEqual(
    f
      .state()
      .runs.map((r) => r.runKey)
      .sort(),
    ['xxl-30', 'xxl-31', 'xxl-32', 'xxl-33'],
  );
  assert.equal(f.calls.filter((x) => x.body.operation === 'feishu-send').length, 0);
});

test('改时间发生并发配置变更时不覆盖其他会话', async (t) => {
  const f = await setup(t, {
    beforeSave(state) {
      state.tasks[0].enabled = false;
      return true;
    },
  });
  await assert.rejects(
    f.service.api({
      op: 'save',
      task: {
        ...f.state().tasks[0],
        schedule: { frequency: 'daily', time: '11:27' },
        frequency: '每天 11:27',
      },
    }),
    /请刷新并核对/,
  );
  assert.equal(f.state().tasks[0].enabled, false);
  assert.equal(f.state().runs.length, 0);
  assert.equal(f.calls.filter((x) => x.body.operation === 'xxl').length, 1);
});

test('历史范围仅改时间时保留原口径，不允许修改接收人或绕过执行校验', async (t) => {
  const f = await setup(t, {
    metric: '产销进度偏差率',
    initialScope: '品类*基地',
    notifyStrategy: 'combined',
    notifyRecipients: ['gea:10000001'],
  });
  const before = structuredClone(f.state().tasks[0]);
  const change = {
    ...before,
    schedule: { ...before.schedule, time: '10:13' },
    frequency: '每天 10:13',
  };
  for (const other of [
    { description: '替换任务说明' },
    { notifyRecipients: ['gea:10000002'] },
    { scope: '分仓' },
    { id: undefined },
    { schedule: { frequency: 'weekly', days: ['1'], time: '10:13' } },
  ])
    await assert.rejects(f.service.api({ op: 'save', task: { ...change, ...other } }), /检测范围/);
  assert.equal(f.calls.filter((c) => c.body.operation === 'xxl').length, 0);
  await f.service.api({ op: 'save', task: change });
  assert.deepEqual(f.state().tasks[0], change);
  assert.equal(f.calls.filter((c) => c.body.operation === 'xxl').length, 1);
  await assert.rejects(
    f.service.runTask('task', 'legacy'),
    /品类×基地.*生产规划达成率和销售提报达成率.*差值与比值/,
  );
  assert.ok(
    f.calls.every((c) => c.path !== 'detection-prompt' && c.body.operation !== 'feishu-send'),
  );
});

test('XXL-JOB 异常项不阻塞本轮推送和下一次领取，重复领取不重发', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const jobs = [1, 1, 2];
  const receipts = [],
    sent = [];
  let calls = 0;
  const f = await setup(t, {
    schedulerReply(input) {
      if (input.operation === 'poll' && jobs.length) {
        const logId = jobs.shift();
        return {
          job: { taskId: 'task', logId, runKey: 'xxl-' + logId },
          receiptSession: 'fixture',
        };
      }
      if (input.operation === 'complete') receipts.push(input);
      return accepting(input);
    },
    answerRows([a, b]) {
      calls++;
      return [{ ...a, value: null, evidence: '需求分母为零' }, b];
    },
    metricSend(body) {
      sent.push(body);
      return { ok: true, messageId: 'om_test' + sent.length };
    },
  });
  t.mock.timers.tick(1000);
  await untilDelivery(() => f.state().events[0]?.notifications[1]?.messageId);
  assert.equal(calls, 2);
  assert.deepEqual(
    receipts.map((r) => r.code),
    [200, 200, 200],
  );
  assert.ok(receipts.every((r) => r.message.includes('需求分母为零')));
  assert.equal(sent.length, 2);
  assert.ok(
    sent.every(
      (r) => JSON.stringify(r.card).includes('饺子') && !JSON.stringify(r.card).includes('汤圆'),
    ),
  );
  assert.ok(f.state().runs.every((r) => r.status === '部分成功'));
});

test('范围目录独立于历史记录读取，仍按当前登录身份查询', async (t) => {
  const f = await setup(t);
  const begin = f.calls.length;
  assert.deepEqual(
    (await f.service.api({ op: 'scope-options', kind: 'product' })).map((x) => x.type).sort(),
    ['品类', '基地'].sort(),
  );
  const actions = f.calls.slice(begin);
  assert.equal(actions.filter((x) => x.body?.operation === 'scope-directory').length, 1);
  assert.equal(actions.filter((x) => x.body?.operation === 'load').length, 0);
  assert.equal(actions.filter((x) => x.path.endsWith('/identity')).length, 2);
});

test('角色预警待发逾时或已有提交迹象均不可重发，重入与列表状态一致', async (t) => {
  const f = await setup(t, {
    roleAccess: { authorize: async () => true, evidence: async () => ({}) },
  });
  const task = f.state().tasks[0];
  Object.assign(task, { ...roleDraft, configVersion: 1 });
  const time = new Date(Date.now() - 4 * 3600000).toISOString();
  const run = {
    kind: 'role',
    id: 'expired',
    taskId: task.id,
    runKey: 'xxl-405948',
    status: '成功',
    configVersion: 1,
    at: time,
    completedAt: time,
    recipient: task.recipient,
    metrics: task.metrics.map((m) => ({ ...m, dimensions: [m.dimension] })),
    delivery: { id: 'delivery', status: '待发送' },
  };
  f.state().runs.push(run);
  const view = async () =>
    (await f.service.api({ op: 'list' })).runs.find((r) => r.id === run.id).delivery;
  assert.equal((await view()).status, '未发送');
  assert.match((await view()).reason, /超过一小时/);
  assert.equal((await f.service.runTask(task.id, run.runKey)).delivery.status, '未发送');
  assert.equal(f.state().runs[0].delivery.status, '未发送');
  f.state().runs[0].delivery.status = '待发送';
  f.state().runs[0].delivery.attemptedAt = time;
  assert.equal((await view()).status, '待核实');
  await f.service.runTask(task.id, run.runKey);
  assert.equal(f.calls.filter((c) => c.body?.operation === 'feishu-send').length, 0);
});

test('角色预警四项全范围改为工作日 17:12，只更新原调度且不立即发送', async (t) => {
  const { service, calls, state } = await setup(t, {
    roleAccess: { authorize: async () => true, evidence: async () => [] },
    scopeRows: [
      {
        base: '华东',
        category: '汤圆',
        region_id: 'r1',
        region_name: '华东',
        province_id: 'p1',
        province_name: '江苏',
      },
    ],
  });
  const task = {
    ...roleDraft,
    metrics: [
      { metricName: '作废率', dimension: '省区', scope: { 省区: '全部' } },
      { metricName: '改单率', dimension: '省区', scope: { 省区: '全部' } },
      { metricName: '订单满足率', dimension: '品类*基地', scope: { 品类: '全部', 基地: '全部' } },
      { metricName: '准交率', dimension: '基地', scope: { 基地: '全部' } },
    ],
    schedule: { frequency: 'daily', time: '09:18' },
  };
  const original = await service.api({ op: 'save', task });
  const schedule = { frequency: 'workdays', time: '17:12' };
  await assert.rejects(service.api({ op: 'save', task: { ...task, schedule } }), /已有角色预警/);
  const saved = await service.api({ op: 'save', task: { ...task, id: original.id, schedule } });
  assert.equal(saved.id, original.id);
  assert.equal(saved.jobId, original.jobId);
  assert.equal(saved.enabled, true);
  const roles = (await service.api({ op: 'list' })).tasks.filter((t) => t.kind === 'role');
  assert.equal(roles.length, 1);
  assert.deepEqual(roles[0].schedule, schedule);
  assert.deepEqual(
    roles[0].metrics.map((m) => m.scope),
    task.metrics.map((m) => m.scope),
  );
  const scheduled = calls.filter((c) => c.body.operation === 'xxl');
  assert.deepEqual(
    scheduled.map((c) => c.body.path),
    ['/jobinfo/add', '/jobinfo/start', '/jobinfo/update'],
  );
  assert.equal(scheduled.at(-1).body.data.scheduleConf, '0 12 17 ? * MON-FRI');
  assert.equal(state().runs.length, 0);
  assert.ok(!calls.some((c) => c.body.operation === 'feishu-send'));
});

test('新增角色按阈值保存，缺数与完整结果隔离，同批只投递一次，收回权限后不投递或暴露明细', async (t) => {
  let allow = true,
    revokeOnRead = false;
  const batches = [];
  const f = await setup(t, {
    registerTool: () => {},
    roleAnswer: () => assert.fail('受控批次不应由模型转录'),
    authority: (b) => {
      assert.equal(b.operator, status.user.id);
      assert.equal(b.recipient, roleDraft.recipient.id);
      if (b.operation !== 'warning-measure')
        assert.deepEqual(b.items, [
          { row: 46, scope: '基地' },
          { row: 172, scope: '基地' },
          { row: 11, scope: '品类' },
        ]);
      if (b.operation === 'warning-access') {
        assert.equal(b.withOrders, true);
        return { allowed: allow };
      }
      if (b.operation === 'warning-measure') {
        if (revokeOnRead) allow = false;
        return {
          allowed: true,
          code: 'fulfillment',
          complete: true,
          queryRef: 'q4',
          start: b.date.slice(0, 8) + '01',
          end: new Date(Date.parse(b.date) - 86400000).toISOString().slice(0, 10),
          rows: [{ labels: ['汤圆'], value: 99, denominator: 100, unit: '%', target: '>95%' }],
        };
      }
      assert.equal(b.operation, 'warning-role-batch');
      batches.push(b);
      const yesterday = new Date(Date.parse(b.date) - 86400000).toISOString().slice(0, 10);
      return {
        allowed: allow,
        results: [
          {
            scope: '基地',
            code: 'core-v0.6-row-46',
            complete: true,
            queryRef: 'q1',
            start: b.date,
            end: b.date,
            rows: [{ labels: ['华东'], value: -300 }],
          },
          {
            scope: '基地',
            code: 'core-v0.4-row-172',
            complete: false,
            queryRef: 'q2',
            reason: '库存快照不完整',
          },
          {
            scope: '品类',
            code: 'core-v0.6-row-11',
            complete: true,
            queryRef: 'q3',
            start: yesterday,
            end: yesterday,
            rows: [{ labels: ['汤圆'], value: 99 }],
          },
        ],
      };
    },
  });
  const draft = (thresholds) => ({
    ...roleDraft,
    metrics: [
      { metricName: '基地库存差额', dimension: '基地', scope: { 基地: '全部' }, thresholds },
      { metricName: '60天以上库存占比', dimension: '基地', scope: { 基地: '全部' } },
      { metricName: '基地产品新鲜度', dimension: '品类', scope: { 品类: '全部' } },
      roleDraft.metrics[0],
    ],
  });
  const save = (task) => f.service.api({ op: 'save', task });
  await assert.rejects(save(draft()), /阈值/);
  await assert.rejects(save(draft({ warning: 400, severe: 300 })), /严重阈值/);
  const task = await save(draft({ warning: 150, severe: 300 }));
  assert.deepEqual(task.metrics[0].thresholds, { warning: 150, severe: 300 });
  const run = await f.service.runTask(task.id, 'manual-batch');
  assert.equal(run.status, '部分成功', run.result);
  assert.equal(run.delivery.status, '已发送');
  assert.equal(run.roleResult.metrics[0].level, '严重');
  assert.equal(run.roleResult.metrics[1].missingReason, '库存快照不完整');
  assert.match(JSON.stringify(run.delivery.card), /按库存差额绝对值/);
  await f.service.runTask(task.id, 'manual-batch');
  assert.equal(batches.length, 1);
  const edited = await save({ ...draft({ warning: 200, severe: 400 }), id: task.id });
  assert.equal(edited.enabled, true);
  revokeOnRead = true;
  const next = await f.service.runTask(task.id, 'manual-revoked');
  assert.equal(next.roleResult.metrics[0].level, '预警');
  assert.equal(next.roleResult.metrics[0].objects[0].previousValue, null);
  assert.equal(next.delivery.status, '未发送');
  assert.equal(f.calls.filter((c) => c.body.operation === 'feishu-send').length, 1);
  assert.ok(!(await f.service.api({ op: 'list' })).runs.find((r) => r.id === run.id)?.roleResult);
});
