import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeOptions, regionalDeliveries } from '../src/warning-scopes.mjs';
import { validateOwnerDirectory } from '../src/warning-owner-directory.mjs';
import { matchWarningOwners } from '../src/warning-recipient-routing.mjs';
test('省区按上级和稳定编码校验，缺编码不按同名兜底', () => {
  const row = { region_id: 'r', region_name: '华东', province_id: 'p', province_name: '江苏' };
  const options = scopeOptions('region', [row, row]);
  assert.equal(options.length, 2);
  assert.throws(() => scopeOptions('region', [row, { ...row, region_id: 'x' }]), /多种归属/);
  const owners = validateOwnerDirectory(
    [{ type: '省区', objectKey: 'p', scope: '华东 / 江苏', name: '测试', employeeNo: '123456' }],
    options,
  );
  assert.throws(() => validateOwnerDirectory(owners, []));
  assert.equal(matchWarningOwners('省区', '江苏', owners, 'p').length, 1);
  for (const key of [undefined, '', 'r'])
    assert.deepEqual(matchWarningOwners('省区', '江苏', owners, key), []);
});
test('同一接收人合并来源，按对象裁剪，撤权或授权接口不可用时不入队', async () => {
  const person = { receiveId: 'a', recipientName: '甲' };
  const rows = [
    { objectKey: 'p', objectName: '江苏' },
    { objectKey: 'q', objectName: '浙江' },
  ];
  const check = (auth) =>
    regionalDeliveries({ scope: '省区' }, 'run', rows, new Map([['p', [person]]]), [person], auth);
  const batch = await check(async ({ objectKey }) => objectKey === 'p');
  assert.deepEqual(batch.eligible.get('p'), [person]);
  assert.deepEqual(batch.matches[0].recipients[0].sources, ['负责人', '指定']);
  assert.deepEqual(batch.eligible.get('q'), []);
  for (const auth of [
    undefined,
    async () => false,
    async () => {
      throw Error();
    },
  ]) {
    const denied = await check(auth);
    assert.equal(denied.issues.length, 2);
    assert.deepEqual(denied.eligible.get('p'), []);
  }
  assert.equal(batch.eligible.get('p').length, 1);
});

import { validBinding } from '../src/warning-scopes.mjs';
test('只接受本人有效的 GEA 飞书绑定，不能使用同名的其他工号', () => {
  const config = {
    mapped: true,
    enabled: true,
    receiveId: '10001',
    recipientName: '测试人员',
    receiveIdType: 'gea',
    transport: 'shared-feishu-app',
  };
  assert.equal(validBinding(config, '10001'), true);
  for (const changed of [
    { mapped: false },
    { enabled: false },
    { receiveId: '10002' },
    { receiveIdType: 'open_id' },
    { transport: 'personal' },
    { recipientName: ' ' },
  ])
    assert.equal(validBinding({ ...config, ...changed }, '10001'), false);
});
test('区分接收权限未接入、已拒绝和服务错误', async () => {
  const person = { receiveId: '10', recipientName: '乙' };
  for (const [auth, issue] of [
    [undefined, /尚未接入/],
    [async () => false, /未通过/],
    [
      async () => {
        throw Error();
      },
      /不可用/,
    ],
  ]) {
    const result = await regionalDeliveries(
      { scope: '大区' },
      'r',
      [{ objectKey: 'a', objectName: '甲' }],
      null,
      [person],
      auth,
    );
    assert.match(result.issues[0], issue);
    assert.deepEqual(result.eligible.get('a'), []);
  }
});

import { verifyRegionalBatch } from '../src/warning-scopes.mjs';
test('发卡前逐对象重查，组织变化、人员错配、任一对象撤权都不能发出旧汇总', async () => {
  const task = { scope: '省区', id: 'task', metric: '指标' };
  const job = { receiveId: '1', runId: 'run' };
  const options = ['江苏', '浙江'].map((id) => ({
    id,
    type: '省区',
    label: id,
    name: '华东 / ' + id,
  }));
  const entries = options.map((o) => ({
    event: {
      monitorId: task.id,
      metricName: '指标',
      scopeType: o.type,
      scope: o.label,
      objectKey: o.id,
    },
  }));
  const owners = options.map((o) => ({
    type: o.type,
    objectKey: o.id,
    employeeNo: '1',
    scope: o.name,
    name: '甲',
  }));
  const verify = (rows, auth, explicit = false) =>
    verifyRegionalBatch(task, job, entries, { recipientName: '甲' }, options, rows, explicit, auth);
  await verify(owners, async () => true);
  await assert.rejects(
    verify(owners, async ({ objectKey }) => objectKey === '江苏'),
    /权限/,
  );
  await assert.rejects(verify([], undefined, true), /权限/);
  await assert.rejects(
    verify(
      owners.map((o) => ({ ...o, name: '乙' })),
      async () => true,
    ),
    /关系/,
  );
  options[1].name = '其他 / 浙江';
  await assert.rejects(
    verify(owners, async () => true),
    /关系/,
  );
  await assert.rejects(
    verify([], async () => true),
    /关系/,
  );
});
