import { createHash, randomUUID } from 'node:crypto';
const principals = new Set([
  'adf61ef5a67e3d8bd1c4b29de671ed820787f0d0c29576715905aa8524f50ed0',
  'f559f3e5546a99c9527c4e07b9420d6f3806de89b23c5b46446da901366729fb',
  '326e1140dcc197592c901241997d222377e4cb9c6f231c18ac207240069ffe55',
  '9523fe80f1ba47c90a5ae7c7ca4d8123bb1f4c10a1df5939b1603c91f69f8622',
  '4c570d362b9d8d7680d7dbecfeaa8e5c6e3eaeb49f443633f48ce6298f32ee25',
]);
const materials = new Map([
  ['3001', ['10006994', '10006467', '10007158', '10006286', '10005626', '10005604']],
  ['6001', ['10000055', '10004808', '10007122', '10004807']],
  ['7001', ['10007061']],
  ['8001', ['10004431', '10002805', '10004999', '10004157', '10005664']],
  ['9001', ['10003243']],
  ['5001', ['10003243']],
  ['S101', ['10006994', '10007158']],
]);
function check(ok) {
  if (!ok) throw Error('SAP 请求未通过校验');
}
export function createSapProxy({ environment, geaBase, sap }, request = fetch) {
  const pending = new Set();
  const checks = new Map();
  async function authenticate(headers) {
    async function get(path, body) {
      const res = await request(geaBase + path, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      const data = await res.json();
      check(res.ok && data.success === true);
      return data.result;
    }
    const { userInfo: user } = await get('/sys/user/getUserInfo');
    check(user?.status === 1 && typeof user.id === 'string');
    const actor = createHash('sha256')
      .update(JSON.stringify([environment, '0', user.id]))
      .digest('hex');
    check(principals.has(actor));
    const { codeList } = await get('/sys/permission/getPermCode');
    check(Array.isArray(codeList) && codeList.includes('gea:sap:material-status:operate'));
    const session = await get('/ai/gateway/agent/session', {
      agentCode: 'base-safety-stock',
      channel: 'AI_PORTAL',
      requestId: randomUUID(),
      conversationId: randomUUID(),
    });
    check(session?.accessDecision?.allowed === true);
    return actor;
  }
  async function access(req, write) {
    const token = req.headers['x-access-token'];
    check(
      environment === 'production' &&
        geaBase === 'https://gea.synear.cn/gea-boot' &&
        req.headers['x-gea-environment'] === environment &&
        req.headers['x-tenant-id'] === '0' &&
        typeof token === 'string' &&
        token,
    );
    const headers = { 'X-Access-Token': token, 'X-Tenant-Id': '0' };
    if (write) return authenticate(headers);
    if (!checks.has(token))
      checks.set(
        token,
        authenticate(headers).finally(() => checks.delete(token)),
      );
    return checks.get(token);
  }
  async function call(plant, sku, target) {
    const sys = plant === 'S101' || plant === '5001' ? 'p99' : 'p01';
    const account = sap?.[sys];
    check(account?.username && account.password && !account.username.includes(':'));
    const method = target === undefined ? 'zmm_material_get_mmsta' : 'zmm_material_change_mmsta';
    const url = 'http://100.100.6.46:38000/synear/sap01/' + method + (sys === 'p99' ? '_p99' : '');
    const res = await request(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: {
        'Content-Type': 'application/json',
        Authorization:
          'Basic ' + Buffer.from(account.username + ':' + account.password).toString('base64'),
      },
      body: JSON.stringify({ IV_WERKS: plant, IV_MATNR: sku, IV_MMSTA: target }),
    });
    check(res.ok);
    if (target !== undefined) {
      await res.body?.cancel();
      return;
    }
    const data = await res.json();
    check(
      data?.EV_SUCCESS === 'S' &&
        typeof data.EV_MMSTA === 'string' &&
        /^[A-Z0-9]{0,2}$/u.test(data.EV_MMSTA.trim()),
    );
    return data.EV_MMSTA.trim();
  }
  return async (req, input) => {
    const { plant, sku, operation, action } = input;
    const write = operation === 'sap-change';
    let actor;
    let outcome = 'unconfirmed';
    try {
      check(materials.get(plant)?.includes(sku) && Object.keys(input).length === (write ? 4 : 3));
      check(
        write
          ? sap?.changeEnabled === true && ['freeze', 'unfreeze'].includes(action)
          : operation === 'sap-status' && action === undefined,
      );
      actor = await access(req, write);
      const key = plant + ':' + sku;
      check(!pending.has(key));
      if (write) pending.add(key);
      try {
        const code = await call(plant, sku);
        const canChange = sap.changeEnabled === true && (code === '' || code === '04');
        if (!write) return { kind: 'confirmed', plant, sku, code, canChange };
        check(canChange && !req.aborted && !req.socket?.destroyed);
        const target = action === 'freeze' ? '04' : '';
        if (code === target) outcome = 'unchanged';
        else {
          await call(plant, sku, target);
          check((await call(plant, sku)) === target);
          outcome = 'updated';
        }
        return { kind: outcome, plant, sku, code: target };
      } finally {
        if (write) pending.delete(key);
      }
    } catch {
      throw Error('SAP 请求未确认，请核对权限并重新查询状态');
    } finally {
      if (write && actor)
        console.info('SAP', JSON.stringify({ actor, plant, sku, action, outcome }));
    }
  };
}
