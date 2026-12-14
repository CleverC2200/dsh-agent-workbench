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
    { plant: '5001' },
    { plant: 'S101' },
    { sku: '10003243' },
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
