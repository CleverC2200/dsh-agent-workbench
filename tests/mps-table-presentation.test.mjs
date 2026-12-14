import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareBusinessRows,
  orderedTableEntries,
  sortBusinessRows,
} from '../static/mps/source/table-presentation.js';

test('批量业务排序保留基地归一、中文顺序、自定义维度和同值原顺序，不改变原记录', () => {
  const rows = [
    { id: 'west', 基地: '西南', 大类: '水饺', 产品编码: 'A' },
    { id: 'tangyuan', 基地: '郑州', 大类: '汤圆', 产品编码: 'A' },
    { id: 'same-first', 基地: '郑州', 大类: '水饺', 产品编码: 'B' },
    { id: 'same-second', 基地: '郑州', 大类: '水饺', 产品编码: 'B' },
    { id: 'zhengzhou', 基地: '郑州', 大类: '水饺', 产品编码: 'A' },
    { id: 'alias', 基地: '郑州基地', 大类: '水饺', 产品编码: 'A' },
    { id: 'unknown', 基地: '其他', 大类: '包子', 产品编码: 'A' },
  ];
  const before = structuredClone(rows);
  assert.deepEqual(
    sortBusinessRows(rows).map((row) => row.id),
    ['zhengzhou', 'alias', 'same-first', 'same-second', 'tangyuan', 'west', 'unknown'],
  );
  assert.deepEqual(
    sortBusinessRows(rows, ['code', 'category', 'base']).map((row) => row.id),
    ['zhengzhou', 'alias', 'west', 'tangyuan', 'unknown', 'same-first', 'same-second'],
  );
  assert.deepEqual(rows, before);
  assert.equal(sortBusinessRows(rows)[0], rows[4]);
  assert.deepEqual(sortBusinessRows(rows), rows.toSorted(compareBusinessRows));
  assert.deepEqual(
    orderedTableEntries(
      ['基地', '大类', '产品编码'],
      [
        ['西南', '水饺', 'A'],
        ['郑州', '汤圆', 'B'],
        ['西南', '全国', ''],
      ],
    ).map((entry) => entry.index),
    [2, 1, 0],
  );
});
