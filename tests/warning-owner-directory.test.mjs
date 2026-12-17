import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOwnerDirectory } from '../src/warning-owner-directory.mjs';
import {
  matchWarningOwners,
  resolveWarningRoutes,
  warningOwnerDirectory,
} from '../src/warning-recipient-routing.mjs';

test('清单维护校验与组合专属优先', () => {
  const defaults = validateOwnerDirectory(warningOwnerDirectory());
  assert.equal(defaults.filter((row) => row.type === '品类').length, 9);
  assert.equal(defaults.filter((row) => row.type === '基地').length, 6);
  assert.deepEqual(matchWarningOwners('基地', '郑州基地', defaults), [
    'gea:10000667',
    'gea:10008732',
  ]);
  const namesByEmployee = new Map(defaults.map((row) => [row.employeeNo, row.name]));
  assert.equal(namesByEmployee.get('10000292'), '费惠琴');
  assert.equal(namesByEmployee.get('10000875'), '佘云锋');
  const owners = [
    { type: '基地', scope: '遂平', name: '测试一', employeeNo: '10000001' },
    { type: '品类', scope: '面点', name: '测试一', employeeNo: '10000001' },
  ];
  owners.push({ type: '基地×品类', scope: '遂平 × 饺子', name: '刘壮壮', employeeNo: '10008447' });
  assert.equal(validateOwnerDirectory(owners).length, 3);
  assert.deepEqual(matchWarningOwners('品类*基地', '遂平-水饺（A01）', owners), ['gea:10008447']);
  assert.deepEqual(matchWarningOwners('品类*基地', '遂平 × 面点', owners), ['gea:10000001']);
  assert.deepEqual(matchWarningOwners('基地', '华东', []), []);
  assert.throws(() => validateOwnerDirectory([...owners, owners[0]]), /重复/);
  assert.throws(() => validateOwnerDirectory([{ ...owners[0], employeeNo: 'bad' }]), /有效/);
  assert.throws(() => validateOwnerDirectory([{ ...owners[0], scope: '未知' }]), /有效/);
});

test('routes warehouse results by known warehouse identity and permits owner setup for uncovered branches', async () => {
  const defaults = warningOwnerDirectory();
  const names = [
    ['N416', '武汉配送中心'],
    ['N417', '郑州配送中心'],
    ['N436', '郑州DC仓'],
    ['A170', '成都分仓'],
    ['ALL-BRANCH-SUM', '分仓整体（15个分仓合计）'],
  ];
  const rows = names.map(([objectKey, objectName]) => ({ objectKey, objectName, status: '预警' }));
  const route = (directory) =>
    resolveWarningRoutes(rows, '分仓', async (account) => ({ receiveId: account }), directory);
  const baseline = await route(defaults);
  assert.deepEqual(
    baseline.routes.get('N416')?.map((x) => x.receiveId),
    ['gea:10000902'],
  );
  assert.deepEqual(
    baseline.routes.get('N436')?.map((x) => x.receiveId),
    ['gea:10003107'],
  );
  assert.equal(baseline.routes.has('N417'), false);
  const extended = validateOwnerDirectory([
    ...defaults,
    { type: '分仓', scope: '郑州配送中心', name: '测试负责人一', employeeNo: '10000001' },
    { type: '分仓', scope: '成都分仓', name: '测试负责人二', employeeNo: '10000002' },
  ]);
  const { routes } = await route(extended);
  assert.deepEqual(
    routes.get('N417')?.map((x) => x.receiveId),
    ['gea:10000001'],
  );
  assert.deepEqual(
    routes.get('A170')?.map((x) => x.receiveId),
    ['gea:10000002'],
  );
  assert.equal(routes.has('ALL-BRANCH-SUM'), false);
});

test('分仓负责人按对应仓匹配并保留同仓多位负责人', () => {
  const defaults = validateOwnerDirectory(warningOwnerDirectory());
  const branches = defaults.filter((row) => row.type === '分仓');
  assert.equal(branches.length, 28);
  assert.equal(new Set(branches.map((row) => row.scope)).size, 16);
  assert.deepEqual(matchWarningOwners('分仓', '沈阳分仓（A020）', defaults), [
    'gea:10000419',
    'gea:10000274',
  ]);
  assert.deepEqual(matchWarningOwners('分仓', 'Y204', defaults), ['gea:10000280', 'gea:10000430']);
  assert.deepEqual(matchWarningOwners('分仓', '郑州dc仓', defaults), ['gea:10003107']);
  assert.deepEqual(matchWarningOwners('分仓', '郑州', defaults), []);
  assert.throws(() => validateOwnerDirectory([{ ...branches[0], scope: '未知分仓' }]), /有效/);
});

test('全品类与单品类同时匹配，按工号去重，组合负责人仍优先且不跨基地', () => {
  const directory = validateOwnerDirectory([
    { type: '品类', scope: '全品类', name: '甲', employeeNo: '10001' },
    { type: '品类', scope: '饺子', name: '甲', employeeNo: '10001' },
    { type: '品类', scope: '饺子', name: '乙', employeeNo: '10002' },
    { type: '基地×品类', scope: '华东 × 全品类', name: '丙', employeeNo: '10003' },
    { type: '基地×品类', scope: '华东 × 饺子', name: '丙', employeeNo: '10003' },
    { type: '基地×品类', scope: '华东 × 饺子', name: '丁', employeeNo: '10004' },
  ]);
  assert.deepEqual(matchWarningOwners('品类', '水饺', directory), ['gea:10001', 'gea:10002']);
  assert.deepEqual(matchWarningOwners('品类', '火锅料', directory), ['gea:10001']);
  assert.deepEqual(matchWarningOwners('基地×品类', '华东 × 水饺', directory), [
    'gea:10003',
    'gea:10004',
  ]);
  assert.deepEqual(matchWarningOwners('品类×基地', '面点-华东基地', directory), ['gea:10003']);
  assert.deepEqual(matchWarningOwners('基地×品类', '郑州-面点', directory), ['gea:10001']);
  for (const [scope, name] of [
    ['基地', '华东'],
    ['分仓', '成都分仓'],
    ['品类', '未知'],
    ['基地×品类', '华东-未知'],
    ['基地×品类', '未知-饺子'],
  ]) {
    assert.deepEqual(matchWarningOwners(scope, name, directory), []);
  }
});
