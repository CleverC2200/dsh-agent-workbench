import { createSapProxy } from './sap-proxy.mjs';
import { createFeishuWarningApp } from './feishu-app.mjs';
import { createPlanningDailyReport, planningDailyHandler } from './planning-daily.mjs';
import { createPlanningSync, validatePlanningEvents } from './planning-sync.mjs';
import { createServer } from 'node:http';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const RECEIPT_TIMEOUT_MS = 10 * 60_000;
const CLIENT_OFFLINE_TIMEOUT_MS = 30 * 60_000;
const QUEUE_TIMEOUT_MS = 60 * 60_000;

const digest = (value) => createHash('sha256').update(String(value)).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));
const decode = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};
const invalid = (message, status = 400) => {
  throw Object.assign(Error(message), { status });
};
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export function createWarningExecutor(config, fetchImpl = fetch) {
  const environment = config.environment;
  if (!['production', 'test'].includes(environment))
    throw Error('WARNING_DEPLOYMENT_ENVIRONMENT_REQUIRED');
  const gea = new URL(config.geaBase);
  if (
    (gea.protocol !== 'https:' &&
      !(gea.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(gea.hostname))) ||
    gea.username ||
    gea.password ||
    gea.search ||
    gea.hash
  )
    throw Error('WARNING_DEPLOYMENT_GEA_INVALID');
  const geaBase = gea.href.replace(/\/$/, '');
  if (
    (environment === 'production' && geaBase === 'https://gea.synear.cn:4443/gea-boot') ||
    (environment === 'test' && geaBase === 'https://gea.synear.cn/gea-boot')
  )
    throw Error('WARNING_DEPLOYMENT_ENVIRONMENT_MISMATCH');
  const feishu = createFeishuWarningApp(config.feishu, fetchImpl);
  const planningDaily = createPlanningDailyReport(config.planningDailyReport, feishu);
  if (config.planningSync?.capture && !config.statePath)
    throw Error('GEA 预警入账需要持久执行队列');
  const planningSync = createPlanningSync(config.planningSync, feishu);
  let cookie = '',
    groupId = config.groupId;
  const identities = new Map(),
    work = new Map(),
    clients = new Map(),
    finishing = new Map();
  const now = () => Date.now();
  function expiration(job, at) {
    if (job.claimed) {
      return at - (job.claimedAt ?? job.received) >= RECEIPT_TIMEOUT_MS
        ? '检测领取后执行超时'
        : null;
    }
    if (at - Math.max(job.received, clients.get(job.ownerKey) ?? 0) >= CLIENT_OFFLINE_TIMEOUT_MS)
      return '预警设置人的 GEA 客户端未连接，等待领取超时';
    return at - job.received >= QUEUE_TIMEOUT_MS ? '检测任务排队超时，客户端未领取' : null;
  }
  let diskWrites = Promise.resolve();
  function persist() {
    if (!config.statePath) return Promise.resolve();
    const snapshot = JSON.stringify([...work.entries()]);
    const pending = diskWrites.then(async () => {
      await writeFile(config.statePath + '.tmp', snapshot, { mode: 0o600 });
      await rename(config.statePath + '.tmp', config.statePath);
    });
    diskWrites = pending.catch(() => {});
    return pending;
  }
  const reply = (res, body, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  async function admin(path, data, refreshed = false) {
    if (!cookie) {
      const r = await fetchImpl(config.adminUrl + '/login', {
        method: 'POST',
        body: new URLSearchParams({ userName: config.username, password: config.password }),
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      const result = await r.json();
      if (result.code !== 200) invalid('调度中心登录失败', 503);
      cookie = (r.headers.get('set-cookie') || '').split(';')[0];
      if (!cookie) invalid('调度中心未返回会话', 503);
    }
    const r = await fetchImpl(config.adminUrl + path, {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams(data),
      signal: AbortSignal.timeout(15000),
      redirect: 'manual',
    });
    if (r.status === 302 || !r.headers.get('content-type')?.includes('json')) {
      cookie = '';
      if (
        !refreshed &&
        ['/jobinfo/pageList', '/jobgroup/pageList', '/joblog/pageList'].includes(path) &&
        (r.status === 302 || r.headers.get('content-type')?.includes('text/html'))
      )
        return admin(path, data, true);
      invalid('调度中心会话失效，请重试', 503);
    }
    const body = await r.json();
    if (!r.ok || (body.code !== undefined && body.code !== 200))
      invalid(body.msg || '调度中心请求失败', 503);
    return body.content ?? body;
  }
  async function rpc(path, body) {
    const r = await fetchImpl(config.adminUrl + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'XXL-JOB-ACCESS-TOKEN': config.accessToken },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    const result = await r.json();
    if (!r.ok || result.code !== 200) invalid('调度中心执行协议请求失败', 503);
    return result;
  }
  async function ensureGroup() {
    if (groupId) return groupId;
    const list = await admin('/jobgroup/pageList', {
      start: '0',
      length: '1000',
      appname: config.appName,
      title: '',
    });
    let matches = (list.data || []).filter((x) => x.appname === config.appName);
    if (!matches.length) {
      await admin('/jobgroup/save', {
        appname: config.appName,
        title: 'GEA产销预警执行器',
        addressType: '0',
        addressList: '',
      });
      const again = await admin('/jobgroup/pageList', {
        start: '0',
        length: '1000',
        appname: config.appName,
        title: '',
      });
      matches = (again.data || []).filter((x) => x.appname === config.appName);
    }
    if (matches.length !== 1) invalid('预警执行器分组不唯一', 503);
    groupId = matches[0].id;
    return groupId;
  }
  async function verifyLocalScheduler(req, input) {
    if (config.accessToken) {
      if (!same(req.headers['xxl-job-access-token'] || '', config.accessToken))
        invalid('执行器认证失败', 403);
      return;
    }

    if (
      config.protocolAuth !== 'loopback-log' ||
      config.host !== '127.0.0.1' ||
      !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    )
      invalid('执行器认证失败', 403);
    if (req.url !== '/run') return;
    if (!Number.isSafeInteger(input.jobId) || !Number.isSafeInteger(input.logId))
      invalid('执行请求无效', 403);
    const logs = await admin('/joblog/pageList', {
      start: '0',
      length: '100',
      jobGroup: String(await ensureGroup()),
      jobId: String(input.jobId),
      logStatus: '-1',
      filterTime: '',
    });
    const log = logs.data?.find((item) => item.id === input.logId);
    const definitions = await admin('/jobinfo/pageList', {
      start: '0',
      length: '1000',
      jobGroup: String(groupId),
      triggerStatus: '-1',
      jobDesc: '',
      executorHandler: input.executorHandler,
      author: '',
    });
    const task = definitions.data?.find((item) => item.id === input.jobId);

    if (
      !log ||
      log.jobGroup !== groupId ||
      log.jobId !== input.jobId ||
      log.handleCode !== 0 ||
      !task ||
      task.jobGroup !== groupId ||
      task.executorHandler !== input.executorHandler ||
      task.executorParam !== input.executorParams ||
      task.glueType !== input.glueType ||
      !Number.isSafeInteger(input.logDateTime) ||
      !Number.isFinite(new Date(log.triggerTime).getTime()) ||
      Math.abs(new Date(log.triggerTime).getTime() - input.logDateTime) >= 1000
    )
      invalid('执行请求与调度中心记录不一致', 403);
  }
  async function identity(req) {
    if (req.headers['x-gea-environment'] !== environment)
      invalid('预警部署环境与客户端身份环境不一致', 403);
    const token = req.headers['x-access-token'],
      tenant = req.headers['x-tenant-id'];
    if (typeof token !== 'string' || !token || typeof tenant !== 'string' || !tenant)
      invalid('请登录GEA', 401);
    const key = digest(token + '\n' + tenant).toString('hex');
    const prior = identities.get(key);
    if (prior && prior.until > now()) return prior.owner;
    const headers = { 'X-Access-Token': token, 'X-Tenant-Id': tenant };
    const r = await fetchImpl(geaBase + '/sys/user/getUserInfo', {
      headers,
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    const body = await r.json(),
      user = body.result?.userInfo;
    if (!r.ok || body.success !== true || !user?.id || !user?.username)
      invalid('GEA登录身份核对失败', 401);
    const session = await fetchImpl(geaBase + '/ai/gateway/agent/session', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentCode: 'aps',
        channel: 'AI_PORTAL',
        requestId: randomUUID(),
        conversationId: randomUUID(),
      }),
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    const access = await session.json();
    const decision = access?.result?.accessDecision;
    if (
      session.ok &&
      access?.success !== false &&
      decision?.allowed === false &&
      decision.code === 'AGENT_ACCESS_DENIED'
    )
      throw Object.assign(Error('无权访问产销协同Agent'), { status: 403, apsDenied: true });
    if (!session.ok || access?.success === false || decision?.allowed !== true)
      invalid('无权访问产销协同Agent', 403);
    const owner = {
      key: JSON.stringify([environment, tenant, String(user.id)]),
      username: user.username,
    };
    identities.set(key, { owner, until: now() + 15000 });
    if (identities.size > 1000) identities.delete(identities.keys().next().value);
    return owner;
  }
  async function ownedJobs(owner) {
    const list = await admin('/jobinfo/pageList', {
      jobGroup: String(await ensureGroup()),
      triggerStatus: '-1',
      start: '0',
      length: '1000',
      jobDesc: '',
      executorHandler: 'geaDetectionHandler',
      author: '',
    });
    if (Number(list.recordsFiltered) > 1000) invalid('检测任务超出管理读取上限', 503);
    return (list.data || []).filter((job) => decode(job.executorParam)?.ownerKey === owner.key);
  }
  async function finish(job, code, message) {
    const pending = finishing.get(job.logId);
    if (pending) await pending;
    message = String(message).slice(0, 2000);
    if (job.finished) {
      if (job.code !== code || job.message !== message) invalid('执行回执已确认，不能覆盖', 409);
      return;
    }
    const result = (async () => {
      await rpc('callback', [
        {
          logId: job.logId,
          logDateTim: job.logDateTime,
          handleCode: code,
          handleMsg: message,
        },
      ]);
      job.finished = true;
      job.code = code;
      job.message = message;
      job.finishedAt = now();
      await persist();
    })();
    finishing.set(job.logId, result);
    try {
      await result;
    } finally {
      finishing.delete(job.logId);
    }
  }
  async function recipient(req, username) {
    if (!id(username)) invalid('飞书接收人账号无效');
    const response = await fetchImpl(
      geaBase +
        '/sys/user/queryUserComponentData?' +
        new URLSearchParams({ username, pageNo: '1', pageSize: '20' }),
      {
        headers: {
          'X-Access-Token': req.headers['x-access-token'],
          'X-Tenant-Id': req.headers['x-tenant-id'],
        },
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      },
    );
    const body = await response.json();
    if (!response.ok || body.success !== true || !Array.isArray(body.result?.records))
      invalid('GEA接收人目录查询失败', 403);
    const people = body.result.records.filter(
      (p) => p.username === username && [1, '1'].includes(p.status),
    );
    if (people.length !== 1) invalid('所选GEA账号不存在、未启用或当前无权查询', 403);
    return people[0];
  }
  const sapProxy = createSapProxy({ environment, geaBase, sap: config.sap }, fetchImpl);
  async function client(req, input) {
    if (
      [
        'sap-status',
        'sap-change',
        'sap-daily-list',
        'sap-daily-change',
        'sap-daily-start',
        'sap-daily-bootstrap',
        'sap-daily-progress',
      ].includes(input.operation)
    )
      return sapProxy(req, input);
    const owner = await identity(req);
    if (input.operation === 'feishu-status') {
      const status = { enabled: feishu.configured(), appId: feishu.appId };
      if (input.receiptIds !== undefined) {
        if (
          !Array.isArray(input.receiptIds) ||
          input.receiptIds.length > 50 ||
          !input.receiptIds.every((id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))
        )
          invalid('预警回执编号无效');
        status.receipts = Object.fromEntries(
          await Promise.all(
            [...new Set(input.receiptIds)].map(async (id) => [
              id,
              await feishu.receipt(owner.key, id),
            ]),
          ),
        );
      }
      return status;
    }
    if (input.operation === 'feishu-recipient') {
      const username = input.username === 'self' ? owner.username : input.username;
      const person = await recipient(req, username);
      const mapped = await feishu.resolveEmployee(person);
      return {
        mapped: true,
        transport: 'shared-feishu-app',
        appId: feishu.appId,
        credentialProfile: 'shared-feishu-app:' + feishu.appId,
        receiveId: username,
        receiveIdType: 'gea',
        recipientName: mapped.name,
        enabled: true,
      };
    }
    if (input.operation === 'feishu-send') {
      if (
        !id(input.taskId) ||
        !/^[a-f0-9]{32}$/.test(input.uuid || '') ||
        !input.card ||
        typeof input.card !== 'object' ||
        JSON.stringify(input.card).length > 100000
      )
        invalid('飞书预警通知参数无效');
      let jobs;
      try {
        jobs = await ownedJobs(owner);
      } catch {
        return {
          ok: false,
          unknown: false,
          error: '无法向调度中心核对任务归属，未提交飞书，请稍后重试',
        };
      }
      if (!jobs.some((j) => decode(j.executorParam)?.taskId === input.taskId))
        invalid('预警任务不属于当前用户', 403);
      try {
        return await feishu.send({
          ownerKey: owner.key,
          person: await recipient(req, input.username),
          uuid: input.uuid,
          card: input.card,
        });
      } catch (error) {
        return { ok: false, error: error.message, unknown: error.unknown === true };
      }
    }
    if (input.operation === 'poll') {
      const at = now();
      clients.set(owner.key, at);
      if (input.busy) return { job: null };
      const job = [...work.values()].find(
        (x) =>
          x.executorHandler !== planningDailyHandler &&
          x.ownerKey === owner.key &&
          !x.claimed &&
          !x.finished &&
          !finishing.has(x.logId) &&
          !expiration(x, at),
      );
      if (!job) return { job: null };
      job.claimed = true;
      job.claimedAt = at;
      await persist();
      return {
        job: {
          logId: job.logId,
          taskId: job.taskId,
          runKey: 'xxl-' + job.logId,
          ...(planningSync?.accepts(job) ? { planningCapture: true } : {}),
        },
      };
    }
    if (input.operation === 'complete') {
      const job = work.get(String(input.logId));
      if (!job || job.ownerKey !== owner.key) invalid('执行记录不属于当前用户', 403);
      if (![200, 500].includes(input.code) || typeof input.message !== 'string')
        invalid('执行回执无效');
      if (input.code === 200 && !job.finished && !job.planning && planningSync?.accepts(job)) {
        try {
          const events = validatePlanningEvents(input.planningWarnings);
          job.planning = { events, position: 0, nextAt: now() };
        } catch (error) {
          job.planning = { events: [], position: 0, nextAt: now(), error: error.message };
        }
        await persist();
      }
      await finish(job, input.code, input.message);
      return { accepted: true };
    }
    if (input.operation !== 'xxl') invalid('不支持的调度操作');
    const allowed = [
      '/jobinfo/add',
      '/jobinfo/update',
      '/jobinfo/start',
      '/jobinfo/stop',
      '/jobinfo/trigger',
    ];
    if (!allowed.includes(input.path) || !input.data || typeof input.data !== 'object')
      invalid('不支持的调度操作');
    const jobs = await ownedJobs(owner);
    if (input.path === '/jobinfo/add' || input.path === '/jobinfo/update') {
      const taskId = decode(input.data.executorParam)?.taskId;
      if (!id(taskId)) invalid('检测任务标识无效');
      const existing = jobs.filter((job) => decode(job.executorParam)?.taskId === taskId);
      if (existing.length > 1) invalid('同一检测任务关联多个调度任务', 409);
      if (input.path === '/jobinfo/add' && existing.length) return existing[0].id;
      if (
        input.path === '/jobinfo/update' &&
        !jobs.some(
          (job) =>
            String(job.id) === String(input.data.id) &&
            decode(job.executorParam)?.taskId === taskId,
        )
      )
        invalid('调度任务不属于当前用户', 403);
      const value = input.data;
      if (
        !['CRON', 'FIX_RATE'].includes(value.scheduleType) ||
        typeof value.scheduleConf !== 'string' ||
        value.scheduleConf.length > 100 ||
        typeof value.jobDesc !== 'string' ||
        value.jobDesc.length > 200
      )
        invalid('调度任务参数无效');
      return admin(input.path, {
        jobGroup: String(groupId),
        jobDesc: value.jobDesc,
        author: 'GEA',
        scheduleType: value.scheduleType,
        scheduleConf: value.scheduleConf,
        misfireStrategy: 'DO_NOTHING',
        executorRouteStrategy: 'FIRST',
        executorHandler: 'geaDetectionHandler',
        executorParam: JSON.stringify({ taskId, ownerKey: owner.key }),
        executorBlockStrategy: 'DISCARD_LATER',
        executorTimeout: '600',
        executorFailRetryCount: '0',
        glueType: 'BEAN',
        alarmEmail: '',
        childJobId: '',
        ...(input.path === '/jobinfo/update' ? { id: String(value.id) } : {}),
      });
    }
    const job = jobs.find((job) => String(job.id) === String(input.data.id));
    if (!job) invalid('调度任务不属于当前用户', 403);
    if (input.path === '/jobinfo/trigger' && now() - (clients.get(owner.key) || 0) > 15000)
      invalid('GEA客户端尚未连接', 409);
    return admin(input.path, {
      id: String(job.id),
      ...(input.path === '/jobinfo/trigger'
        ? { executorParam: job.executorParam, addressList: '' }
        : {}),
    });
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health')
        return reply(res, {
          ok: true,
          service: 'gea-warning-executor',
          version: '20261116.1',
          groupId,
          environment,
          identityOrigin: gea.origin,
        });
      if (req.method !== 'POST') invalid('请求方法不支持', 405);
      let data = '';
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 262144) invalid('请求过大', 413);
      }
      const input = decode(data);
      if (!input || typeof input !== 'object') invalid('请求格式无效');
      if (req.url === '/client') return reply(res, { ok: true, value: await client(req, input) });
      await verifyLocalScheduler(req, input);
      if (req.url === '/beat') return reply(res, { code: 200 });
      if (req.url === '/idleBeat')
        return reply(res, {
          code: [...work.values()].some((x) => x.jobId === input.jobId && !x.finished) ? 500 : 200,
          msg: '任务正在执行',
        });
      if (req.url === '/run') {
        const isPlanningDaily = input.executorHandler === planningDailyHandler;
        if (
          (!isPlanningDaily && input.executorHandler !== 'geaDetectionHandler') ||
          input.glueType !== 'BEAN' ||
          !Number.isSafeInteger(input.logId) ||
          !Number.isSafeInteger(input.logDateTime)
        )
          invalid('执行请求无效');
        if (isPlanningDaily && !planningDaily?.matches(input))
          invalid('GEA 个人日报未注册或配置不一致', 403);
        const param = isPlanningDaily
          ? { taskId: input.executorParams, ownerKey: planningDaily.binding }
          : decode(input.executorParams);
        if (!id(param?.taskId) || typeof param.ownerKey !== 'string' || param.ownerKey.length > 512)
          invalid('执行参数无效');
        const key = String(input.logId);
        if (work.has(key)) return reply(res, { code: 200 });
        if (
          [...work.values()].some(
            (x) => x.taskId === param.taskId && x.ownerKey === param.ownerKey && !x.finished,
          )
        )
          return reply(res, {
            code: 500,
            msg: isPlanningDaily ? '上次日报尚未结束' : '上次检测尚未结束',
          });
        work.set(key, {
          ...input,
          taskId: param.taskId,
          ownerKey: param.ownerKey,
          claimed: false,
          finished: false,
          received: now(),
        });
        await persist();
        return reply(res, { code: 200 });
      }
      if (req.url === '/kill') {
        const active = [...work.values()].find((x) => x.jobId === input.jobId && !x.finished);
        if (active) invalid('执行中任务不强制中断，请等待执行超时', 409);
        return reply(res, { code: 200 });
      }
      if (req.url === '/log') {
        const job = work.get(String(input.logId));
        return reply(res, {
          code: 200,
          content: {
            fromLineNum: 1,
            toLineNum: 1,
            logContent:
              (job?.message
                ? job.message + (job.planning?.error ? '；台账同步：' + job.planning.error : '')
                : '') ||
              (job?.executorHandler === planningDailyHandler
                ? 'GEA 日报正在处理'
                : job?.claimed
                  ? 'GEA客户端正在执行检测'
                  : '等待预警设置人的GEA客户端连接'),
            isEnd: Boolean(job?.finished),
          },
        });
      }
      invalid('接口不存在', 404);
    } catch (error) {
      reply(
        res,
        {
          ok: false,
          code: 500,
          error: error.message,
          ...(error.apsDenied === true ? { reason: 'AGENT_ACCESS_DENIED' } : {}),
        },
        error.status || 503,
      );
    }
  });
  let registering = false;
  async function heartbeat() {
    if (registering) return;
    registering = true;
    try {
      await ensureGroup();
      await rpc('registry', {
        registryGroup: 'EXECUTOR',
        registryKey: config.appName,
        registryValue: config.executorUrl,
      });
    } finally {
      registering = false;
    }
  }
  let sweeping;
  let nextProgressAt = 0;
  let progressError;
  function sweep() {
    sweeping ??= (async () => {
      for (const [key, job] of work) {
        if (!job.finished && !finishing.has(job.logId)) {
          if (job.executorHandler === planningDailyHandler) {
            if (!job.dailyResult) {
              try {
                if (!planningDaily?.matches(job) || job.ownerKey !== planningDaily.binding)
                  invalid('GEA 日报绑定已失效');
                const receipt = await planningDaily.run(job.logDateTime);
                job.dailyResult = { code: 200, message: 'GEA 个人日报已发送 ' + receipt.messageId };
              } catch (error) {
                job.dailyResult = { code: 500, message: String(error.message).slice(0, 500) };
              }
              await persist();
            }
            await finish(job, job.dailyResult.code, job.dailyResult.message);
          } else {
            const message = expiration(job, now());
            if (message) await finish(job, 500, message);
          }
        }
        const batch = job.planning;
        if (
          job.finished &&
          job.code === 200 &&
          batch?.position < batch?.events.length &&
          batch.nextAt <= now() &&
          planningSync?.accepts(job)
        ) {
          try {
            await planningSync.ingest(batch.events[batch.position]);
            batch.position++;
            delete batch.error;
          } catch (error) {
            batch.error = String(error.message).slice(0, 180);
            batch.nextAt = now() + 60000;
          }
          await persist();
        }
        const retention = batch?.position < batch?.events.length ? 604800000 : 86400000;
        if (job.finished && now() - job.finishedAt > retention) work.delete(key);
      }
      if (planningSync && now() >= nextProgressAt) {
        nextProgressAt = now() + 60000;
        try {
          await planningSync.syncProgress();
          progressError = undefined;
        } catch (error) {
          const message = String(error.message).slice(0, 180);
          if (message !== progressError) console.warn('GEA 台账任务同步：' + message);
          progressError = message;
        }
      }
    })().finally(() => {
      sweeping = undefined;
    });
    return sweeping;
  }
  const intervals = [];
  return {
    server,
    heartbeat,
    sweep,
    async start() {
      if (config.statePath) {
        try {
          for (const [key, job] of JSON.parse(await readFile(config.statePath, 'utf8'))) {
            if (
              typeof key !== 'string' ||
              !id(job.taskId) ||
              typeof job.ownerKey !== 'string' ||
              !Number.isSafeInteger(job.logId)
            )
              throw Error('执行器恢复记录格式无效');
            work.set(key, { ...job, claimed: false });
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      await new Promise((resolve) => server.listen(config.port, config.host || '0.0.0.0', resolve));
      await heartbeat();
      intervals.push(
        setInterval(() => void heartbeat().catch(() => {}), 30000),
        setInterval(() => void sweep().catch(() => {}), 15000),
      );
    },
    async close() {
      intervals.forEach(clearInterval);
      await sweeping?.catch(() => {});
      await diskWrites;
      await new Promise((resolve) => server.close(resolve));
    },
    stats: () => ({ jobs: work.size, clients: clients.size }),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(
    await readFile(process.env.GEA_WARNING_EXECUTOR_CONFIG || '/run/warning/config.json', 'utf8'),
  );
  const executor = createWarningExecutor(config);
  await executor.start();
  process.on('SIGTERM', () => void executor.close().then(() => process.exit(0)));
  console.log('GEA warning executor started');
}
