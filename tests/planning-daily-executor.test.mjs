import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFeishuWarningApp } from '../services/warning-executor/feishu-app.mjs';
import {
  createPlanningDailyReport,
  planningDailyHandler,
} from '../services/warning-executor/planning-daily.mjs';
import { createWarningExecutor } from '../services/warning-executor/server.mjs';

const reportId = 'planning-daily-pilot';
const jobId = 17;
const recipient = { username: 'pilot-user', workNo: '100001', realname: '试点人员' };
const openId = 'ou_planningpilot';
const taskGuid = '00000000-1111-2222-3333-444444444444';

test('GEA 日报调度读取本人任务进度，并在任务重新指派时停止投递', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gea-planning-daily-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const callbacks = [];
  const sent = [];
  const triggerTime = Date.now();
  let assignee = openId;
  let progress = '【个人联调进度】已核对预警，等待最新快照。';
  const transport = async (url, options = {}) => {
    const address = new URL(url);
    switch (address.pathname) {
      case '/login':
        return Response.json({ code: 200 }, { headers: { 'set-cookie': 'xxl=test' } });
      case '/api/registry':
        return Response.json({ code: 200 });
      case '/api/callback':
        callbacks.push(...JSON.parse(options.body));
        return Response.json({ code: 200 });
      case '/oauth/v3/token':
        return Response.json({ code: 0, access_token: 'fixture-token', expires_in: 7200 });
      case '/open-apis/directory/v1/employees/search':
        return Response.json({
          code: 0,
          data: {
            employees: [
              {
                base_info: {
                  employee_id: openId,
                  name: { name: { default_value: recipient.realname } },
                  active_status: 2,
                  is_resigned: false,
                },
                work_info: { job_number: recipient.workNo },
              },
            ],
            page_response: { has_more: false },
          },
        });
      case '/open-apis/task/v2/tasks/' + taskGuid:
        return Response.json({
          code: 0,
          data: {
            task: {
              guid: taskGuid,
              completed_at: '0',
              members: [{ role: 'assignee', type: 'user', id: assignee }],
            },
          },
        });
      case '/open-apis/task/v2/comments':
        assert.equal(address.searchParams.get('resource_id'), taskGuid);
        return Response.json({
          code: 0,
          data: {
            has_more: false,
            items: [
              {
                resource_type: 'task',
                resource_id: taskGuid,
                creator: { type: 'user', id: assignee },
                content: progress,
                updated_at: String(triggerTime),
              },
            ],
          },
        });
      case '/open-apis/im/v1/messages':
        assert.equal(address.searchParams.get('receive_id_type'), 'open_id');
        sent.push(JSON.parse(options.body));
        return Response.json({ code: 0, data: { message_id: 'om_planningreceipt' } });
      case '/joblog/pageList': {
        const requested = Number(options.body.get('jobId'));
        return Response.json({
          data: [101, 102].map((id) => ({
            id,
            jobGroup: 3,
            jobId: requested,
            handleCode: 0,
            triggerTime,
          })),
        });
      }
      case '/jobinfo/pageList':
        assert.equal(options.body.get('executorHandler'), planningDailyHandler);
        return Response.json({
          data: [
            {
              id: jobId,
              jobGroup: 3,
              executorHandler: planningDailyHandler,
              executorParam: reportId,
              glueType: 'BEAN',
            },
          ],
        });
      default:
        throw new Error('unexpected API ' + address.pathname);
    }
  };

  const config = {
    host: '127.0.0.1',
    port: 0,
    environment: 'test',
    geaBase: 'https://gea-test.fixture',
    adminUrl: 'http://xxl.fixture',
    executorUrl: 'http://127.0.0.1:18112',
    appName: 'gea-planning-fixture',
    groupId: 3,
    protocolAuth: 'loopback-log',
    statePath: join(directory, 'jobs.json'),
    feishu: {
      appId: 'cli_aaf07a77f7789bfb',
      appSecret: 'fixture-app',
      receiptDirectory: directory,
    },
    planningDailyReport: {
      jobId,
      reportId,
      recipient,
      taskGuid,
      expiresAt: new Date(triggerTime + 300_000).toISOString(),
      warning: {
        object: '测试品类',
        metric: '订单满足率',
        detectedAt: '2025-07-02T09:00:01+08:00',
        dataAsOf: '2025-07-02T00:00:00+08:00',
        observedPct: 91.724,
        recoveryAbovePct: 95,
        unfilledUnits: 120,
      },
    },
  };
  const report = createPlanningDailyReport(
    config.planningDailyReport,
    createFeishuWarningApp(config.feishu, transport),
  );
  assert.deepEqual(await report.preflight(), {
    recipientVerified: true,
    taskReadVerified: true,
    hasProgress: true,
  });
  assert.equal(sent.length, 0);
  const service = createWarningExecutor(config, transport);
  await service.start();
  t.after(() => service.close());
  const trigger = (logId, executorParams = reportId) =>
    fetch('http://127.0.0.1:' + service.server.address().port + '/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId,
        logId,
        logDateTime: triggerTime,
        executorParams,
        executorHandler: planningDailyHandler,
        glueType: 'BEAN',
      }),
    });

  assert.equal((await trigger(101, 'another-report')).status, 403);
  assert.equal((await trigger(101)).status, 200);
  assert.equal((await trigger(101)).status, 200);
  progress = '【个人联调进度】调度后新增的进度，业务仍待核实。';
  await service.sweep();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].receive_id, openId);
  assert.match(sent[0].uuid, /^[a-f0-9]{32}$/);
  const body = JSON.parse(sent[0].content).elements[0].text.content;
  assert.match(body, /91\.72%/);
  assert.match(body, /调度后新增的进度/);
  assert.match(body, /业务风险待核实/);
  assert.equal(callbacks[0].handleCode, 200);
  assert.match(callbacks[0].handleMsg, /om_planningreceipt/);

  assignee = 'ou_anotheremployee';
  assert.equal((await trigger(102)).status, 200);
  await service.sweep();
  assert.equal(sent.length, 1);
  assert.equal(callbacks[1].handleCode, 500);
  assert.match(callbacks[1].handleMsg, /不一致/);
});
