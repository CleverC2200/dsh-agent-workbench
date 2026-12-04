import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOwnerDirectory } from '../src/warning-owner-directory.mjs';
import { matchWarningOwners, warningOwnerDirectory } from '../src/warning-recipient-routing.mjs';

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
