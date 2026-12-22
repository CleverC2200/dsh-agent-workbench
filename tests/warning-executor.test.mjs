import test from 'node:test';
import assert from 'node:assert/strict';
import { createWarningExecutor } from '../services/warning-executor/server.mjs';

test('XXL-JOB registration, ownership, duplicate triggers and client receipts', async (t) => {
  const startedAt = Date.now();
  let now = startedAt;
  t.mock.method(Date, 'now', () => now);
  const jobs = [],
    callbacks = [],
    registrations = [];
  let identityChecks = 0;
  const json = (body, headers = {}) => Response.json(body, { headers });
  const external = async (url, options = {}) => {
    const path = new URL(url).pathname;
    if (path === '/sys/user/getUserInfo') {
      identityChecks++;
      return json({
        success: true,
        result: { userInfo: { id: options.headers['X-Access-Token'], username: 'test' } },
      });
    }
    if (path === '/ai/gateway/agent/session') {
      const who = options.headers['X-Access-Token'];
      if (who === 'missing') return json({});
      if (['denied', 'failure', 'other-denial'].includes(who))
        return Response.json(
          {
            success: true,
            result: {
              accessDecision: {
                allowed: false,
                code: who === 'other-denial' ? 'OTHER' : 'AGENT_ACCESS_DENIED',
              },
            },
          },
          { status: who === 'failure' ? 503 : 200 },
        );
      return json({ result: { accessDecision: { allowed: true } } });
    }
    if (path === '/login')
      return json({ code: 200 }, { 'set-cookie': 'XXL_JOB_LOGIN_IDENTITY=test; HttpOnly' });
    if (path === '/jobgroup/pageList')
      return json({ data: [{ id: 3, appname: 'gea-warning-executor' }] });
    if (path === '/api/registry') {
      registrations.push(JSON.parse(options.body));
      return json({ code: 200 });
    }
    if (path === '/api/callback') {
      callbacks.push(...JSON.parse(options.body));
      return json({ code: 200 });
    }
    if (path === '/jobinfo/pageList') return json({ recordsFiltered: jobs.length, data: jobs });
    if (path === '/jobinfo/add') {
      const job = Object.fromEntries(options.body);
      job.id = 11;
      jobs.push(job);
      return json({ code: 200, content: 11 });
    }
    if (['/jobinfo/start', '/jobinfo/stop', '/jobinfo/trigger'].includes(path))
      return json({ code: 200 });
    throw Error('unexpected external request ' + path);
  };
  const service = createWarningExecutor(
    {
      port: 0,
      host: '127.0.0.1',
      appName: 'gea-warning-executor',
      adminUrl: 'http://xxl',
      executorUrl: 'http://executor:18112',
      environment: 'production',
      geaBase: 'https://production.gea.fixture',
      username: 'admin',
      password: 'private',
      accessToken: 'xxl-private',
    },
    external,
  );
  try {
    await service.start();
    const url = 'http://127.0.0.1:' + service.server.address().port;
    const request = async (path, body, headers = {}) => {
      const r = await fetch(url + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() };
    };
    const client = (body, who = 'me') =>
      request('/client', body, {
        'X-Access-Token': who,
        'X-Tenant-Id': 't',
        'X-GEA-Environment': 'production',
      });
    assert.equal(
      (
        await request(
          '/client',
          { operation: 'poll' },
          { 'X-Access-Token': 'me', 'X-Tenant-Id': 't', 'X-GEA-Environment': 'test' },
        )
      ).status,
      403,
    );
    assert.equal(identityChecks, 0);
    for (const who of ['denied', 'missing', 'failure', 'other-denial']) {
      const rejected = await client({ operation: 'poll' }, who);
      assert.equal(rejected.status, 403);
      assert.equal(rejected.body.ok, false);
      assert.equal(rejected.body.reason, who === 'denied' ? 'AGENT_ACCESS_DENIED' : undefined);
    }
    const receiptId = 'c'.repeat(32);
    const lookup = await client({ operation: 'feishu-status', receiptIds: [receiptId] });
    assert.equal(lookup.status, 200);
    assert.deepEqual(lookup.body.value.receipts, { [receiptId]: null });
    assert.equal(
      (await client({ operation: 'feishu-status', receiptIds: ['../invalid'] })).status,
      400,
    );
    assert.equal(
      (await client({ operation: 'feishu-status', receiptIds: Array(51).fill(receiptId) })).status,
      400,
    );
    assert.equal(
      (await client({ operation: 'feishu-status', receiptIds: [receiptId] }, 'denied')).status,
      403,
    );
    assert.equal(jobs.length, 0);
    assert.equal(registrations[0].registryKey, 'gea-warning-executor');
    const data = {
      executorParam: JSON.stringify({ taskId: 'monitor-test' }),
      scheduleType: 'CRON',
      scheduleConf: '0 0 9 * * ?',
      jobDesc: '测试',
    };
    assert.equal((await client({ operation: 'xxl', path: '/jobinfo/add', data })).body.value, 11);
    assert.equal((await client({ operation: 'xxl', path: '/jobinfo/add', data })).body.value, 11);
    assert.equal(jobs.length, 1);
    assert.equal(
      (await client({ operation: 'xxl', path: '/jobinfo/start', data: { id: '11' } }, 'other'))
        .status,
      403,
    );
    assert.equal((await request('/run', {})).status, 403);
    const trigger = {
      jobId: 11,
      logId: 100,
      logDateTime: Date.now(),
      executorHandler: 'geaDetectionHandler',
      executorParams: jobs[0].executorParam,
      glueType: 'BEAN',
    };
    assert.equal(
      (await request('/run', trigger, { 'XXL-JOB-ACCESS-TOKEN': 'xxl-private' })).body.code,
      200,
    );
    assert.equal(
      (await request('/run', trigger, { 'XXL-JOB-ACCESS-TOKEN': 'xxl-private' })).body.code,
      200,
    );
    assert.equal(service.stats().jobs, 1);
    assert.equal((await client({ operation: 'poll', busy: false }, 'other')).body.value.job, null);
    assert.equal((await client({ operation: 'poll', busy: true })).body.value.job, null);
    assert.equal(
      (await client({ operation: 'poll', busy: false })).body.value.job.runKey,
      'xxl-100',
    );
    assert.equal((await client({ operation: 'poll', busy: false })).body.value.job, null);
    assert.equal(
      (await client({ operation: 'complete', logId: 100, code: 200, message: '检测完成' }, 'other'))
        .status,
      403,
    );
    assert.equal(
      (await client({ operation: 'complete', logId: 100, code: 200, message: '检测完成' })).body
        .value.accepted,
      true,
    );
    assert.equal(
      (await client({ operation: 'complete', logId: 100, code: 200, message: '检测完成' })).body
        .value.accepted,
      true,
    );
    assert.equal(callbacks.length, 1);
    assert.equal(callbacks[0].logDateTim, trigger.logDateTime);
    assert.equal(callbacks[0].handleCode, 200);
    assert.equal(
      (await client({ operation: 'complete', logId: 100, code: 500, message: '覆盖回执' })).status,
      409,
    );

    for (const [jobId, logId, taskId] of [
      [11, 101, 'monitor-test'],
      [12, 102, 'monitor-branch'],
      [13, 103, 'monitor-offline'],
    ]) {
      const ownerKey = JSON.stringify(['production', 't', logId === 103 ? 'offline' : 'me']);
      const payload = {
        ...trigger,
        jobId,
        logId,
        executorParams: JSON.stringify({ taskId, ownerKey }),
      };
      assert.equal(
        (await request('/run', payload, { 'XXL-JOB-ACCESS-TOKEN': 'xxl-private' })).body.code,
        200,
      );
    }
    now += 20 * 60_000;
    await service.sweep();
    assert.equal(callbacks.length, 1);
    assert.equal((await client({ operation: 'poll', busy: false })).body.value.job?.logId, 101);
    now += 2 * 60_000;
    await client({ operation: 'poll', busy: true });
    await service.sweep();
    assert.deepEqual(
      callbacks.slice(1).map((x) => [x.logId, x.handleCode]),
      [],
    );
    await client({ operation: 'complete', logId: 101, code: 200, message: '同批首项完成' });
    assert.equal((await client({ operation: 'poll', busy: false })).body.value.job?.logId, 102);
    now += 9 * 60_000;
    await service.sweep();
    assert.equal(
      (await client({ operation: 'complete', logId: 102, code: 200, message: '分仓检测完成' })).body
        .value?.accepted,
      true,
    );
    assert.deepEqual(
      callbacks.slice(1).map((x) => [x.logId, x.handleCode]),
      [
        [101, 200],
        [103, 500],
        [102, 200],
      ],
    );
  } finally {
    await service.close();
  }
});

test('warning deployment rejects missing environment and known inverted GEA authorities', () => {
  assert.throws(
    () => createWarningExecutor({ geaBase: 'https://production.fixture' }),
    /WARNING_DEPLOYMENT_ENVIRONMENT_REQUIRED/,
  );
  assert.throws(
    () =>
      createWarningExecutor({
        environment: 'production',
        geaBase: 'https://gea.synear.cn:4443/gea-boot',
      }),
    /WARNING_DEPLOYMENT_ENVIRONMENT_MISMATCH/,
  );
  assert.throws(
    () => createWarningExecutor({ environment: 'test', geaBase: 'https://gea.synear.cn/gea-boot' }),
    /WARNING_DEPLOYMENT_ENVIRONMENT_MISMATCH/,
  );
});

test('tokenless admin accepts only loopback requests matching authenticated scheduler logs', async () => {
  const timestamp = Date.now();
  const params = JSON.stringify({ taskId: 'monitor-local', ownerKey: 'owner' });
  const service = createWarningExecutor(
    {
      port: 0,
      host: '127.0.0.1',
      appName: 'gea-warning-executor',
      groupId: 4,
      adminUrl: 'http://xxl',
      executorUrl: 'http://127.0.0.1:18112',
      username: 'admin',
      password: 'private',
      accessToken: '',
      protocolAuth: 'loopback-log',
      environment: 'production',
      geaBase: 'https://production.gea.fixture',
    },
    async (url) => {
      const path = new URL(url).pathname;
      if (path === '/login')
        return Response.json({ code: 200 }, { headers: { 'set-cookie': 'session=private' } });
      if (path === '/api/registry') return Response.json({ code: 200 });
      if (path === '/jobinfo/pageList')
        return Response.json({
          data: [
            {
              id: 11,
              jobGroup: 4,
              executorHandler: 'geaDetectionHandler',
              executorParam: params,
              glueType: 'BEAN',
            },
          ],
        });
      if (path === '/joblog/pageList')
        return Response.json({
          data: [
            {
              id: 100,
              jobGroup: 4,
              jobId: 11,
              handleCode: 0,
              executorAddress: null,
              executorHandler: null,
              executorParam: null,
              triggerTime: new Date(timestamp).toISOString(),
            },
          ],
        });
      throw Error('unexpected request ' + path);
    },
  );
  try {
    await service.start();
    const endpoint = 'http://127.0.0.1:' + service.server.address().port + '/run';
    const trigger = {
      jobId: 11,
      logId: 100,
      logDateTime: timestamp,
      executorHandler: 'geaDetectionHandler',
      executorParams: params,
      glueType: 'BEAN',
    };
    const request = (body) =>
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal(
      (
        await request({
          ...trigger,
          executorParams: JSON.stringify({ taskId: 'foreign', ownerKey: 'other' }),
        })
      ).status,
      403,
    );
    assert.equal((await request({ ...trigger, logDateTime: timestamp + 1000 })).status, 403);
    assert.equal((await request({ ...trigger, logId: 101 })).status, 403);
    assert.equal((await request(trigger)).status, 200);
    assert.equal(service.stats().jobs, 1);
  } finally {
    await service.close();
  }
});
