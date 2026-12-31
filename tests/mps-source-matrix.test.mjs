import test from 'node:test';
import assert from 'node:assert/strict';
import { oldCategoryLookup, sourceMatrix } from '../static/mps/source/source-matrix.js';

const snapshot = (target_base, material_code, old_category) => ({
  stat_period: '2026-11',
  target_base,
  material_code,
  old_category,
});
const detail = (基地, 产品编码, 数量) => ({ 基地, 产品编码, 数量, 大类: '新大类' });

test('老大类按基地和物料编码唯一匹配，重复映射不放大，冲突、空值、未知留在 #N/A', () => {
  const { lookup } = oldCategoryLookup([
    snapshot('四川基地', '001', '水饺'),
    snapshot('西南', '001', '水饺'),
    snapshot('郑州', '001', '蒸煎饺'),
    snapshot('郑州', '002', '休闲'),
    snapshot('郑州', '002', '面点'),
    snapshot('湖州', '003', ''),
    snapshot('广州', '004', '鸡调理'),
    snapshot('遂平', '005', '粽子'),
    snapshot('濮阳', '006', '火锅料'),
  ]);
  const rows = [
    detail('西南', '001', 0.1),
    detail('四川', '001', 0.2),
    detail('郑州', '001', -2),
    detail('郑州', '002', 5),
    detail('华东', '003', 0),
    detail('华南', '004', null),
    detail('遂平', '005', '13'),
    detail('濮阳', '006', 7),
    detail('华东', '001', 9),
    detail('郑州', '1', ''),
    detail('华南', 'X', 4),
  ];
  const matrix = sourceMatrix(rows, '数量', lookup);
  assert.deepEqual(matrix.columns, ['老大类', '郑州', '西南', '华东', '华南', '遂平', '总计']);
  assert.equal(matrix.missing, 2);
  assert.equal(matrix.outside, 0);
  assert.deepEqual(matrix.rows[0], ['水饺', '', 0.3, '', '', '', 0.3]);
  assert.deepEqual(matrix.rows[1], ['蒸煎饺', -2, '', '', '', '', -2]);
  assert.deepEqual(matrix.rows.at(-3), ['粽子', '', '', '', '', 13, 13]);
  assert.deepEqual(matrix.rows.at(-2), ['#N/A', 5, '', 9, 4, '', 18]);
  assert.deepEqual(matrix.rows.at(-1), ['总计', 10, 0.3, 9, 4, 13, 36.3]);
  for (const row of matrix.rows)
    assert.equal(
      row.slice(1, -1).reduce((a, b) => a + Number(b), 0),
      Number(row.at(-1)),
    );
});

test('无明细和缺量留空，真零显示 0，未知基地不伪造五基地归属，跨期快照拒绝混用', () => {
  const { lookup } = oldCategoryLookup([]);
  for (const rows of [[], [detail('郑州', 'A', '')]])
    assert(
      sourceMatrix(rows, '数量', lookup).rows.every((row) =>
        row.slice(1).every((cell) => cell === ''),
      ),
    );
  assert.deepEqual(sourceMatrix([detail('郑州', 'A', 0)], '数量', lookup).rows.at(-1), [
    '总计',
    0,
    '',
    '',
    '',
    '',
    0,
  ]);
  assert.equal(sourceMatrix([detail('未记录', 'A', 7)], '数量', lookup).outside, 1);
  assert.throws(
    () =>
      oldCategoryLookup([
        snapshot('郑州', '001', '面点'),
        { ...snapshot('郑州', '001', '面点'), stat_period: '2026-12' },
      ]),
    /变化/,
  );
});
