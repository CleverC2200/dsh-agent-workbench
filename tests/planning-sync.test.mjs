import assert from 'node:assert/strict';
import test from 'node:test';
import { planningWarningEvents } from '../src/planning-warning-events.mjs';
import {
  createPlanningSync,
  validatePlanningEvents,
} from '../services/warning-executor/planning-sync.mjs';

const event = {
  id: 'alert-16c45c18-3d08-4d24-8a18-31eafe36aa62',
  first: '2025-07-02T02:00:00Z',
  cutoff: '2025-07-02 00:00',
  scope: '试点品类',
  scopeType: '品类',
  metricName: '订单满足率',
  level: '预警',
  value: 91.72,
  range: '>95%',
  unit: '%',
};
const capture = { ownerKey: 'pilot-owner', taskIds: ['pilot-task'] };

test('only persisted warnings first seen in the successful run are included', () => {
  const current = {
    ...event,
    monitorId: 'pilot-task',
    history: [{ runId: 'run-new' }],
    diagnosis: 'private',
  };
  const existing = { ...current, history: [{ runId: 'run-old' }, { runId: 'run-new' }] };
  const other = { ...current, monitorId: 'other-task' };
  assert.deepEqual(
    planningWarningEvents([current, existing, other], 'pilot-task', {
      id: 'run-new',
      status: '成功',
    }),
    [event],
  );
  assert.deepEqual(
    planningWarningEvents([current], 'pilot-task', { id: 'run-new', status: '失败' }),
    [],
  );
  assert.throws(() => validatePlanningEvents([event, event]), /批次无效/);
});

test('Base intake retries with the same token and preserves an existing risk', async () => {
  const tokens = [];
  let row;
  const app = {
    async planningBaseRequest(_method, path, body) {
      if (path.includes('/search')) return { items: row ? [row] : [], has_more: false };
      tokens.push(path.split('client_token=')[1]);
      if (tokens.length === 1) throw Error('temporary rejection');
      row = { record_id: 'recPilotRisk', fields: body.fields };
      return { record: row };
    },
  };
  const sync = createPlanningSync(
    { baseToken: 'pilot', riskTableId: 'tblPilotRisk', capture },
    app,
  );
  assert.equal(sync.accepts({ ownerKey: 'other', taskId: 'pilot-task' }), false);
  assert.equal(sync.accepts({ ownerKey: 'pilot-owner', taskId: 'pilot-task' }), true);
  await assert.rejects(sync.ingest(event), /temporary rejection/);
  assert.equal(await sync.ingest(event), 'recPilotRisk');
  row.fields['业务状态'] = '持续';
  assert.equal(await sync.ingest(event), 'recPilotRisk');
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0], tokens[1]);
  assert.match(tokens[0], /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(row.fields['业务状态'], '持续');
});

test('task progress is synced for the one configured assignee without closing the risk', async () => {
  const owner = { username: 'pilot-owner', realname: '试点人', workNo: '10001' };
  const task = { guid: 'pilot-guid', completed_at: '0' };
  const row = {
    record_id: 'recPilotTask',
    fields: {
      任务编号: 'pilot-task-number',
      演示数据: true,
      执行人: [{ id: 'ouPilot' }],
      任务状态: '待接单',
    },
  };
  const writes = [];
  const app = {
    resolveEmployee: async () => ({ name: owner.realname, openId: 'ouPilot' }),
    readPlanningTask: async () => ({
      task,
      latest: { content: '已有处理进度', updated_at: '1796788000000' },
    }),
    async planningBaseRequest(method, _path, body) {
      if (method === 'POST') return { items: [row], has_more: false };
      writes.push(body.fields);
      Object.assign(row.fields, body.fields);
    },
  };
  const sync = createPlanningSync(
    {
      baseToken: 'pilot',
      riskTableId: 'tblPilotRisk',
      progress: {
        tableId: 'tblPilotTasks',
        recordId: 'recPilotTask',
        taskNumber: 'pilot-task-number',
        taskGuid: task.guid,
        recipient: owner,
      },
    },
    app,
  );
  await sync.syncProgress();
  await sync.syncProgress();
  task.completed_at = '1796788100000';
  await sync.syncProgress();
  assert.deepEqual(writes, [
    { 任务状态: '处理中', 进度反馈: '已有处理进度', 进度更新时间: 1796788000000 },
    { 任务状态: '待复核' },
  ]);
  row.fields['执行人'][0].id = 'other';
  await assert.rejects(sync.syncProgress(), /指定执行人不一致/);
});
