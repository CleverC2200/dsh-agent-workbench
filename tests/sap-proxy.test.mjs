import test from 'node:test';
import assert from 'node:assert/strict';
import { createSapProxy } from '../services/warning-executor/sap-proxy.mjs';

test('SAP proxy refuses unknown operators, materials, action injection and disabled changes', async () => {
  const paths = [];
  const proxy = createSapProxy(
    { environment: 'production', geaBase: 'https://gea.synear.cn/gea-boot', sap: {} },
    async (url) => {
      paths.push(url);
      return Response.json({ success: true, result: { userInfo: { id: 'unknown', status: 1 } } });
    },
  );
  const req = {
    headers: { 'x-gea-environment': 'production', 'x-tenant-id': '0', 'x-access-token': 'test' },
  };
  const item = { operation: 'sap-status', plant: '6001', sku: '10000055' };
  for (const patch of [
    { plant: 'M099' },
    { sku: ' ' },
    { sku: ['10003243'] },
    { action: 'freeze' },
    { operation: 'sap-change', action: 'unfreeze' },
    { url: 'bad' },
  ]) {
    await assert.rejects(proxy(req, { ...item, ...patch }), /未确认/u);
  }
  assert.deepEqual(paths, []);
  await assert.rejects(proxy(req, item), /未确认/u);
  assert.deepEqual(paths, ['https://gea.synear.cn/gea-boot/sys/user/getUserInfo']);
});

test('SAP 代理按本人库存授权校验动态物料、工厂与调理肉，拒绝越权及不完整查询', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const source = await readFile(
    new URL('../services/warning-executor/sap-proxy.mjs', import.meta.url),
    'utf8',
  );
  const actor = createHash('sha256')
    .update(JSON.stringify(['production', '0', 'test-member']))
    .digest('hex');
  const fixture = source.replace(/[a-f0-9]{64}/u, actor);
  const { createSapProxy: create } = await import(
    'data:text/javascript;base64,' + Buffer.from(fixture).toString('base64')
  );
  const geaBase = 'https://gea.synear.cn/gea-boot';
  const account = { username: 'fixture', password: 'fixture' };
  const headers = {
    'x-gea-environment': 'production',
    'x-tenant-id': '0',
    'x-access-token': 'test',
  };
  const stock = { base: '郑州', sku: '20000001', category: '面点' };
  const result = {
    rows: [stock],
    returnedColumns: ['base', 'sku', 'category'],
    rejectedColumns: [],
  };
  const receipts = [];
  const proxy = create(
    {
      environment: 'production',
      geaBase,
      sap: { changeEnabled: true, p01: account, p99: account },
    },
    async (url, options) => {
      const ok = (value) => Response.json({ success: true, result: value });
      if (url === geaBase + '/sys/user/getUserInfo')
        return ok({ userInfo: { id: 'test-member', status: 1 } });
      if (url === geaBase + '/sys/permission/getPermCode')
        return ok({ codeList: ['gea:sap:material-status:operate'] });
      if (url === geaBase + '/ai/gateway/agent/session')
        return ok({ accessDecision: { allowed: true }, delegationToken: 'delegated' });
      if (url === geaBase + '/ai/gateway/sql/execute') {
        assert.equal(options.headers['X-Delegation-Token'], 'delegated');
        const { sql, parameters } = JSON.parse(options.body);
        assert.match(sql, /m.sku IN \(:gea_p2\)/);
        assert.equal(parameters.gea_p2[0], stock.sku);
        return ok(result);
      }
      assert.match(url, /zmm_material_get_mmsta(_p99)?$/);
      receipts.push(JSON.parse(options.body).IV_WERKS);
      return Response.json({ EV_SUCCESS: 'S', EV_MMSTA: '' });
    },
  );
  const read = (plant) => proxy({ headers }, { operation: 'sap-status', plant, sku: stock.sku });
  assert.equal((await read('3001')).canChange, true);
  await assert.rejects(read('6001'), /未确认/u);
  await assert.rejects(read('S101'), /未确认/u);
  stock.category = '调理肉制品';
  assert.equal((await read('S101')).canChange, true);
  result.rejectedColumns = ['category'];
  await assert.rejects(read('3001'), /未确认/u);
  result.rejectedColumns = [];
  result.rows = [];
  await assert.rejects(read('3001'), /未确认/u);
  result.rows = [stock, stock];
  await assert.rejects(read('3001'), /未确认/u);
  assert.deepEqual(receipts, ['3001', 'S101']);
});
