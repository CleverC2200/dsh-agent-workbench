import assert from 'node:assert/strict';
import test from 'node:test';
import { materialGroupNames, productTree } from '../static/mps/source/product-hierarchy.js';

test('相同物料组编码按大类和基地取名，全国存在冲突时不任选一个名称', () => {
  const lookup = materialGroupNames([
    { 基地: '郑州基地', 大类: '汤圆', 物料组: '001', 物料组名称: '黑芝麻' },
    { 基地: '华东', 大类: '汤圆', 物料组: '001', 物料组名称: '花生' },
    { 基地: '', 大类: '水饺', 物料组: '001', 物料组名称: '白菜' },
  ]);
  const row = { category: '汤圆', group: '001' };
  assert.equal(lookup(row), '名称冲突');
  assert.equal(lookup({ ...row, base: '郑州' }), '黑芝麻');
  assert.equal(lookup({ ...row, base: '华南' }), '');
  assert.equal(lookup({ ...row, base: '华南', category: '水饺' }), '白菜');
  assert.equal(lookup({ ...row, group: '01' }), '');
});

test('大类重开取消本分支的折叠，切换筛选与搜索不改动其他分支', () => {
  let state = new Map();
  const tree = (search = '') =>
    productTree(
      state,
      (update) => {
        state = update(state);
      },
      search,
    );
  const national = '全国汤圆';
  const base = '郑州汤圆';
  tree().toggle(national);
  tree().toggle(base);
  tree().toggle(national, '001');
  assert.equal(tree().expanded(base, '001'), true);
  assert.equal(tree().expanded(national, '001'), false);
  assert.equal(tree('产品').expanded(national, '001'), true);
  assert.equal(tree().expanded(national, '001'), false);
  assert.equal(tree().expanded(national, '筛选新出现的组'), true);
  tree().toggle(base, '001');
  tree().toggle(national);
  assert.equal(tree().expanded(national, '002'), false);
  tree().toggle(national);
  assert.equal(tree().expanded(national, '001'), true);
  assert.equal(tree().expanded(base, '001'), false);
});
