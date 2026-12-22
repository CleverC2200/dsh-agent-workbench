import test from 'node:test';
import assert from 'node:assert/strict';
import { createWarningExecutor } from '../services/warning-executor/server.mjs';

test('shared application verifies a selected GEA employee without returning app credentials or using the authorizing user as recipient', async () => {
  const calls = [];
  const fetcher = async (url, options = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, body: options.body });
    if (u.pathname === '/sys/user/getUserInfo')
      return Response.json({
        success: true,
        result: { userInfo: { id: 'owner', username: 'other' } },
      });
    if (u.pathname === '/ai/gateway/agent/session')
      return Response.json({ result: { accessDecision: { allowed: true } } });
    if (u.pathname === '/sys/user/queryUserComponentData')
      return Response.json({
        success: true,
        result: {
          records: [{ username: '10008447', workNo: '10008447', realname: '刘壮壮', status: 1 }],
        },
      });
    if (u.pathname === '/oauth/v3/token')
      return Response.json({ code: 0, access_token: 'private-tenant-token', expires_in: 7200 });
    if (u.pathname === '/open-apis/directory/v1/employees/search')
      return Response.json({
        code: 0,
        data: {
          employees: [
            {
              base_info: {
                employee_id: 'ou_selected',
                name: { name: { default_value: '刘壮壮' } },
                active_status: 2,
                is_resigned: false,
              },
              work_info: { job_number: '10008447' },
            },
          ],
          page_response: { has_more: false },
        },
      });
    throw Error('Unexpected service request ' + u.pathname);
  };
  const executor = createWarningExecutor(
    {
      environment: 'production',
      geaBase: 'https://gea/',
      feishu: { appId: 'cli_aaf07a77f7789bfb', appSecret: 'private-app-secret' },
    },
    fetcher,
  );
  await new Promise((r) => executor.server.listen(0, '127.0.0.1', r));
  try {
    const response = await fetch('http://127.0.0.1:' + executor.server.address().port + '/client', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Access-Token': 'owner-token',
        'X-GEA-Environment': 'production',
        'X-Tenant-Id': '0',
      },
      body: JSON.stringify({ operation: 'feishu-recipient', username: '10008447' }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.value.mapped, true);
    assert.equal(body.value.recipientName, '刘壮壮');
    assert.equal(body.value.receiveId, '10008447');
    assert.equal(body.value.receiveIdType, 'gea');
    assert.doesNotMatch(JSON.stringify(body), /private-|ou_selected/);
    assert.equal(calls.filter((x) => x.path.includes('employees/search')).length, 1);
    assert.equal(calls.filter((x) => x.path.includes('/im/')).length, 0);
  } finally {
    await executor.close();
  }
});

const person = { username: '10008447', workNo: '10008447', realname: '刘壮壮' };
const employee = (patch = {}) => ({
  base_info: {
    employee_id: 'ou_selected',
    name: { name: { default_value: '刘壮壮' } },
    active_status: 2,
    is_resigned: false,
  },
  work_info: { job_number: '10008447' },
  ...patch,
});
function providerTransport({ rows = [employee()], hasMore = false, send } = {}) {
  const calls = [];
  return {
    calls,
    fetch: async (url, options = {}) => {
      const path = new URL(url).pathname;
      calls.push({ path, options });
      if (path.endsWith('/oauth/v3/token'))
        return Response.json({ code: 0, access_token: 'private-token', expires_in: 7200 });
      if (path.endsWith('/employees/search'))
        return Response.json({
          code: 0,
          data: { employees: rows, page_response: { has_more: hasMore, page_token: 'repeat' } },
        });
      if (path.endsWith('/im/v1/messages'))
        return send
          ? send(options)
          : Response.json({ code: 0, data: { message_id: 'om_receipt' } });
      throw Error('Unexpected path ' + path);
    },
  };
}
test('recipient resolution requires an exact employee number and active account, even for identical names', async () => {
  const { createFeishuWarningApp } = await import('../services/warning-executor/feishu-app.mjs');
  for (const rows of [
    [employee({ work_info: { job_number: 'someone-else' } })],
    [employee({ base_info: { employee_id: 'ou_selected', active_status: 3, is_resigned: false } })],
    [
      employee(),
      employee({ base_info: { employee_id: 'ou_other', active_status: 2, is_resigned: false } }),
    ],
  ]) {
    const fixture = providerTransport({ rows });
    const app = createFeishuWarningApp(
      { appId: 'cli_aaf07a77f7789bfb', appSecret: 'private' },
      fixture.fetch,
    );
    await assert.rejects(app.resolveEmployee(person));
    assert.equal(
      fixture.calls.some((x) => x.path.includes('user_info') || x.path.includes('/im/')),
      false,
    );
  }
});
test('incomplete repeated directory pages never produce a verified recipient', async () => {
  const { createFeishuWarningApp } = await import('../services/warning-executor/feishu-app.mjs');
  const fixture = providerTransport({ hasMore: true });
  const app = createFeishuWarningApp(
    { appId: 'cli_aaf07a77f7789bfb', appSecret: 'private' },
    fixture.fetch,
  );
  await assert.rejects(app.resolveEmployee(person), /分页不完整/);
});
test('delivery receipts survive a new provider instance and never send the same notice twice', async (t) => {
  const { createFeishuWarningApp } = await import('../services/warning-executor/feishu-app.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'warning-feishu-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = providerTransport();
  const config = {
    appId: 'cli_aaf07a77f7789bfb',
    appSecret: 'private',
    receiptDirectory: directory,
  };
  const input = {
    ownerKey: 'owner',
    person,
    uuid: 'a'.repeat(32),
    card: { header: { title: { tag: 'plain_text', content: 'Test' } } },
  };
  const first = await createFeishuWarningApp(config, fixture.fetch).send(input);
  assert.deepEqual(await createFeishuWarningApp(config, fixture.fetch).send(input), first);
  const sent = fixture.calls.filter((x) => x.path.endsWith('/im/v1/messages'));
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0].options.body).receive_id, 'ou_selected');
});
test('a lost send response stays unknown and is not resent after restart', async (t) => {
  const { createFeishuWarningApp } = await import('../services/warning-executor/feishu-app.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'warning-feishu-unknown-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = providerTransport({
    send: () => {
      throw Error('Lost response');
    },
  });
  const config = {
    appId: 'cli_aaf07a77f7789bfb',
    appSecret: 'private',
    receiptDirectory: directory,
  };
  const input = {
    ownerKey: 'owner',
    person,
    uuid: 'b'.repeat(32),
    card: { header: { title: { tag: 'plain_text', content: 'Test' } } },
  };
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      createFeishuWarningApp(config, fixture.fetch).send(input),
      (e) => e.unknown === true,
    );
  assert.equal(fixture.calls.filter((x) => x.path.endsWith('/im/v1/messages')).length, 1);
});

async function isolatedApp(t, send) {
  const { createFeishuWarningApp } = await import('../services/warning-executor/feishu-app.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const receiptDirectory = await mkdtemp(join(tmpdir(), 'warning-ack-'));
  t.after(() => rm(receiptDirectory, { recursive: true, force: true }));
  const fixture = providerTransport({ send });
  const config = { appId: 'cli_aaf07a77f7789bfb', appSecret: 'mock', receiptDirectory };
  const provider = () => createFeishuWarningApp(config, fixture.fetch);
  const notice = { ownerKey: 'owner', person, uuid: 'c'.repeat(32), card: { title: 'mock' } };
  return {
    provider,
    notice,
    calls: fixture.calls,
    submissions: () =>
      fixture.calls
        .filter((c) => c.path.endsWith('/im/v1/messages'))
        .map((c) => JSON.parse(c.options.body)),
  };
}
const ack = () => Response.json({ code: 0, data: { message_id: 'om_test1' } });
test('明确拒绝使用旧凭证后换取新凭证，同一消息只重试一次，重启可核回执且隔离设置人', async (t) => {
  let count = 0;
  const f = await isolatedApp(t, () =>
    ++count === 1 ? Response.json({ code: 99991663 }, { status: 401 }) : ack(),
  );
  const app = f.provider();
  assert.equal((await app.send(f.notice)).messageId, 'om_test1');
  assert.equal(f.calls.filter((c) => c.path === '/oauth/v3/token').length, 2);
  assert.equal(count, 2);
  assert.deepEqual(f.submissions()[0], f.submissions()[1]);
  const recorded = f.calls.length;
  assert.equal((await f.provider().receipt('owner', f.notice.uuid)).messageId, 'om_test1');
  assert.equal(await f.provider().receipt('another', f.notice.uuid), null);
  assert.equal(f.calls.length, recorded);
});
test('飞书机器人可用范围拒绝可明确补发，内容变化被阻止，成功后不可重复投递', async (t) => {
  let count = 0;
  const f = await isolatedApp(t, () =>
    ++count === 1 ? Response.json({ code: 230013 }, { status: 400 }) : ack(),
  );
  await assert.rejects(
    f.provider().send(f.notice),
    (e) => e.unknown === false && /可用范围/.test(e.message),
  );
  await assert.rejects(
    f.provider().send({ ...f.notice, card: { title: 'changed' } }),
    /内容已变化/,
  );
  assert.equal(count, 1);
  const app = f.provider();
  const sent = await Promise.allSettled([app.send(f.notice), app.send(f.notice)]);
  assert.ok(sent.some((s) => s.value?.messageId === 'om_test1'));
  await f.provider().send(f.notice);
  assert.equal(count, 2);
  assert.deepEqual(f.submissions()[0], f.submissions()[1]);
});
test('限流只按短等待窗口重试，长等待不在请求内连续提交', async (t) => {
  let count = 0;
  const limited = (seconds) =>
    Response.json(
      { code: 99991400 },
      { status: 429, headers: { 'x-ogw-ratelimit-reset': seconds } },
    );
  const f = await isolatedApp(t, () => (++count === 1 ? limited('1') : ack()));
  assert.equal((await f.provider().send(f.notice)).messageId, 'om_test1');
  assert.equal(count, 2);
  assert.deepEqual(f.submissions()[0], f.submissions()[1]);
  const g = await isolatedApp(t, () => limited('52'));
  await assert.rejects(
    g.provider().send(g.notice),
    (e) => e.unknown === false && /频率受限/.test(e.message),
  );
  assert.equal(g.submissions().length, 1);
});
test('服务端故障、矛盾结果和消息正在发送都按未知处理，不二次提交', async (t) => {
  for (const response of [
    () => Response.json({ code: 230013 }, { status: 503 }),
    () => Response.json({ code: 230020, data: { message_id: 'om_some' } }, { status: 400 }),
    () => Response.json({ code: 230049 }, { status: 400 }),
    () => Response.json({ code: 0, data: {} }),
  ]) {
    const f = await isolatedApp(t, response);
    for (let i = 0; i < 2; i++)
      await assert.rejects(f.provider().send(f.notice), (e) => e.unknown === true);
    assert.equal(f.submissions().length, 1);
  }
});

test('执行器仅对会话失效的只读任务查询重登，回执按原设置人隔离，无法确认归属时零发送', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const receiptDirectory = await mkdtemp(join(tmpdir(), 'executor-im-'));
  t.after(() => rm(receiptDirectory, { recursive: true, force: true }));
  const provider = providerTransport();
  let logins = 0,
    lookups = 0,
    outage = false;
  const service = createWarningExecutor(
    {
      environment: 'production',
      geaBase: 'https://gea/',
      adminUrl: 'https://scheduler',
      appName: 'warning',
      feishu: { appId: 'cli_aaf07a77f7789bfb', appSecret: 'mock', receiptDirectory },
    },
    async (url, options) => {
      const path = new URL(url).pathname;
      if (path === '/sys/user/getUserInfo')
        return Response.json({
          success: true,
          result: { userInfo: { id: options.headers['X-Access-Token'], username: 'user' } },
        });
      if (path === '/ai/gateway/agent/session')
        return Response.json({ result: { accessDecision: { allowed: true } } });
      if (path === '/sys/user/queryUserComponentData')
        return Response.json({ success: true, result: { records: [{ ...person, status: 1 }] } });
      if (path === '/login')
        return Response.json({ code: 200 }, { headers: { 'set-cookie': 'session=' + ++logins } });
      if (path === '/jobgroup/pageList')
        return Response.json({ data: [{ id: 3, appname: 'warning' }] });
      if (path === '/jobinfo/pageList') {
        if (++lookups === 1 || outage) return new Response(null, { status: 302 });
        return Response.json({
          recordsFiltered: 1,
          data: [
            {
              executorParam: JSON.stringify({
                taskId: 'monitor-test',
                ownerKey: JSON.stringify(['production', 't', 'owner']),
              }),
            },
          ],
        });
      }
      return provider.fetch(url, options);
    },
  );
  await new Promise((resolve) => service.server.listen(0, '127.0.0.1', resolve));
  t.after(() => service.close());
  const call = async (body, owner = 'owner') => {
    const response = await fetch('http://127.0.0.1:' + service.server.address().port + '/client', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Access-Token': owner,
        'X-Tenant-Id': 't',
        'X-GEA-Environment': 'production',
      },
      body: JSON.stringify(body),
    });
    return response.json();
  };
  const uuid = 'e'.repeat(32);
  const input = {
    operation: 'feishu-send',
    taskId: 'monitor-test',
    username: person.username,
    uuid,
    card: { title: 'test' },
  };
  const status = { operation: 'feishu-status', receiptIds: [uuid] };
  assert.equal((await call(input)).value.messageId, 'om_receipt');
  assert.equal(logins, 2);
  assert.equal((await call(status)).value.receipts[uuid].messageId, 'om_receipt');
  assert.equal((await call(status, 'another')).value.receipts[uuid], null);
  assert.equal((await call(input, 'another')).ok, false);
  outage = true;
  const denied = (await call({ ...input, uuid: 'a'.repeat(32) })).value;
  assert.equal(denied.ok, false);
  assert.equal(denied.unknown, false);
  assert.equal(logins, 3);
  assert.equal(provider.calls.filter((c) => c.path.endsWith('/im/v1/messages')).length, 1);
});
