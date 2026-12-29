import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDemandImports,
  createDemandComparison,
  demandImportKey,
  demandImportTargets,
} from '../static/mps/source/demand-comparison.js';
import {
  changeAdjustment,
  decodeLocalDrafts,
  emptyAdjustments,
  encodeLocalDrafts,
} from '../static/mps/source/local-draft.js';
import {
  sameEvaluationDraft,
  evaluationInputs,
  matchesEvaluationInputs,
} from '../static/mps/source/evaluation-storage.js';

const month = '2026-12';
const row = {
  month,
  base: '郑州',
  code: '10006831',
  group: '组',
  category: '汤圆',
  systemDemand: 100,
};
const meta = {
  month,
  base: row.base,
  code: row.code,
  group: row.group,
  category: row.category,
  kind: 'base-sku',
  systemValue: 100,
};
const draft = {
  id: 'local-1',
  name: '第1版',
  month,
  pull: 'monthly',
  files: {},
  adjustments: emptyAdjustments(),
};
const entry = { meta, value: 80, reason: '销售变化' };
const restore = (source, legacy = false) => {
  const saved = encodeLocalDrafts([source], source.id);
  if (legacy) delete saved.drafts[0].demandImportMode;
  return decodeLocalDrafts(
    saved,
    () => ({ files: {} }),
    () => assert.fail('草稿校验失败'),
  ).drafts[0];
};

test('全国数只比较一次，五个基地零值独立保留，不摊差额', () => {
  const rows = ['郑州', '西南', '华东', '华南', '遂平'].map((base, index) => ({
    ...row,
    base,
    systemDemand: index === 0 ? 100 : 0,
  }));
  const imports = [
    { ...row, base: '全国', quantity: 1000 },
    ...rows.map((item) => ({ ...item, quantity: 0 })),
  ];
  const compare = createDemandComparison(imports);
  assert.deepEqual(compare(rows, true), { imported: 1000, deviation: 900, coverage: '' });
  assert.deepEqual(compare(rows, false), { imported: 0, deviation: -100, coverage: '' });
  assert.equal(compare([rows[1]], false).deviation, 0);
  assert.equal(createDemandComparison(imports.slice(0, 1))(rows, false).imported, null);
  assert.equal(createDemandComparison(imports.slice(1))(rows, true).imported, null);
  const over = createDemandComparison([
    { ...row, base: '全国', quantity: 20 },
    { ...row, quantity: 250 },
  ]);
  assert.equal(over(rows, true).imported, 20);
  assert.deepEqual(over(rows, false), { imported: 250, deviation: 150, coverage: '1/5项已导入' });
});

test('缺系统值时不填偏差，跨期、重复与归属冲突不混用', () => {
  const incomplete = [row, { ...row, base: '华东', systemDemand: null }];
  const national = { ...row, base: '全国', quantity: 10 };
  const compare = createDemandComparison([national]);
  assert.equal(compare(incomplete, true).deviation, null);
  assert.equal(compare([{ ...row, month: '2027-01' }], true).imported, null);
  assert.equal(compare([row, { ...row, month: '2027-01' }], true).deviation, -90);
  const targets = demandImportTargets(incomplete);
  assert.equal(targets.get(demandImportKey(national)).systemDemand, null);
  assert.equal(targets.get(demandImportKey(row)).systemDemand, 100);
  assert.equal(demandImportTargets([row, row]).get(demandImportKey(row)), null);
  assert.equal(
    demandImportTargets([row, { ...row, base: '华东', category: '水饺' }]).get(
      demandImportKey(national),
    ),
    null,
  );
});

test('旧草稿只解除有原导入和历史依据的同值修正，保留后续手调与全部历史', () => {
  const old = changeAdjustment(emptyAdjustments(), 'quantities', {
    ...meta,
    quantity: 80,
    reason: entry.reason,
  });
  const imported = {
    ...applyDemandImports(draft, [entry]).demandImports[0],
    at: '2026-12-01T10:00:00.002Z',
  };
  old.quantities[0].at = '2026-12-01T10:00:00.000Z';
  old.history[0].at = '2026-12-01T10:00:00.001Z';
  const original = { ...draft, adjustments: old, demandImports: [imported] };
  const recovered = restore(original, true);
  assert.deepEqual(recovered.adjustments.quantities, []);
  assert.deepEqual(recovered.adjustments.history, old.history);
  assert.deepEqual(recovered.demandImports, [imported]);
  assert.equal(original.adjustments.quantities.length, 1);
  assert.equal(matchesEvaluationInputs(evaluationInputs(original), recovered), false);
  const saved = JSON.parse(evaluationInputs(recovered));
  delete saved.demandImportMode;
  assert.equal(matchesEvaluationInputs(JSON.stringify(saved), recovered), false);
  assert.equal(matchesEvaluationInputs(evaluationInputs(recovered), restore(recovered)), true);
  assert.deepEqual(restore(original).adjustments, old);
  const later = structuredClone(original);
  later.adjustments.quantities[0].at = later.adjustments.history[0].at = '2026-12-01T10:00:00.003Z';
  assert.deepEqual(restore(later, true).adjustments, later.adjustments);
  const manual = structuredClone(original);
  manual.adjustments.quantities[0].quantity = manual.adjustments.history[0].value = 115;
  assert.deepEqual(restore(manual, true).adjustments, manual.adjustments);
  const unknown = structuredClone(original);
  unknown.adjustments.history = [];
  assert.deepEqual(restore(unknown, true).adjustments, unknown.adjustments);
});

test('仅对比的导入不使已保存评估失效，手调即使与导入相同仍保留并触发重新评估', () => {
  const comparison = { ...draft, ...applyDemandImports(draft, [entry]) };
  assert.deepEqual(comparison.adjustments.quantities, []);
  assert.equal(sameEvaluationDraft(draft, comparison), true);
  assert.equal(matchesEvaluationInputs(evaluationInputs(draft), comparison), true);
  const manual = {
    ...comparison,
    adjustments: changeAdjustment(comparison.adjustments, 'quantities', {
      ...meta,
      quantity: 80,
      reason: entry.reason,
    }),
  };
  assert.equal(sameEvaluationDraft(comparison, manual), false);
  assert.equal(matchesEvaluationInputs(evaluationInputs(comparison), manual), false);
  const repeated = { ...manual, ...applyDemandImports(manual, [entry]) };
  assert.equal(restore(repeated).adjustments.quantities[0].quantity, 80);
  assert.deepEqual(
    repeated.adjustments.history.map((item) => item.action),
    ['import', 'set', 'import'],
  );
  assert.equal(repeated.adjustments.history[0].value, 80);
  assert.equal(matchesEvaluationInputs(evaluationInputs(manual), repeated), true);
});

test('需求修正逐行核对范围，区分零值、非零、空值和老品，不替换编码', async () => {
  const { checkDemandImports } = await import('../static/mps/source/demand-adjustment-upload.js');
  const record = (code, quantity, base = '全国') => ({
    基地: base,
    SKU: code,
    月份: month,
    修正数量: quantity,
    调整原因: '',
    说明: '',
  });
  const rows = [
    record(row.code, '5'),
    record('10006956', '0'),
    record('旧', '4', '郑州'),
    record(row.code, '', '郑州'),
    record(row.code, '1'),
  ];
  const checked = checkDemandImports(
    rows,
    [row],
    [{ 基地: '郑州', 产品编码: row.code, 老品编码: '旧' }],
  );
  assert.deepEqual(checked.entries, []);
  assert.deepEqual(
    checked.issues.map((item) => item.行号),
    [3, 4, 5, 6],
  );
  assert.match(checked.issues[0].原因, /当前版本有效范围/);
  assert.match(checked.issues[1].原因, /老品/);
  assert.match(checked.issues[1].原因, /10006831/);
  assert.match(checked.issues[2].原因, /非负/);
  assert.match(checked.issues[3].原因, /重复/);
  assert.match(checked.summary, /零值1.*非零2.*未填1/);
  assert.equal(checkDemandImports([record(row.code, '0')], [row], []).entries[0].value, 0);
});

test('差异数量按合法非零、零、未填和无效独立计数，无效值不计作有效数量', async () => {
  const { checkDemandImports } = await import('../static/mps/source/demand-adjustment-upload.js');
  const quantities = [
    '0',
    '+1.25',
    '',
    '文本',
    '-2',
    '9007199254740992',
    '1e1',
    '=1+2',
    'Infinity',
    '0x0',
  ];
  const records = quantities.map((quantity, index) => ({
    基地: '全国',
    SKU: '池外' + index,
    月份: month,
    修正数量: quantity,
    调整原因: '',
    说明: '',
  }));
  const result = checkDemandImports(records, [row], []);
  assert.match(result.summary, /零值1、非零1、未填1、数量无效7/);
  assert.equal(result.issues.length, 10);
  assert.deepEqual(result.entries, []);
  for (const item of result.issues.slice(3)) assert.match(item.原因, /非负有限数/);
});

test('修正模板使用文本月份和 SKU，Excel 日期、补零编码、数值及带逗号说明均保真', async () => {
  const { demandTemplate } = await import('../static/mps/source/demand-adjustment-upload.js');
  const { runWorkbookTask } = await import('../static/mps/source/workbook-engine.js');
  const XLSX = await import('xlsx-republish');
  const baseRows = [row, { ...row, base: '华东' }];
  const table = demandTemplate(month, [...baseRows, { ...row, month: '2027-01' }]);
  assert.deepEqual(
    table.rows.map((r) => [r.基地, r.SKU, r.月份]),
    ['郑州', '华东', '全国'].map((b) => [b, row.code, month]),
  );
  const bytes = await runWorkbookTask('workbook', [table]);
  const book = XLSX.read(bytes, { type: 'array', cellNF: true });
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.C2.v, '2026-12');
  assert.equal(sheet.C4.z, '@');
  assert.equal(sheet.B2.z, '@');
  const parse = (buffer) =>
    runWorkbookTask('demand', {
      bytes: buffer,
      columns: table.columns,
      limit: 3,
      month: '2026-12',
    });
  const { checkDemandImports } = await import('../static/mps/source/demand-adjustment-upload.js');
  const untouched = await parse(bytes);
  assert.throws(
    () => checkDemandImports(untouched, baseRows, [], { templateMonth: month }),
    /没有需求修正行/,
  );
  assert.equal(checkDemandImports(untouched, baseRows, []).issues.length, 3);
  const edits = untouched.map((r) => ({ ...r }));
  edits[0].修正数量 = '0';
  assert.deepEqual(
    checkDemandImports(edits, baseRows, [], { templateMonth: month }).entries.map((e) => e.value),
    [0],
  );
  edits[1].说明 = '缺数量';
  assert.equal(checkDemandImports(edits, baseRows, [], { templateMonth: month }).issues[0].行号, 3);
  delete sheet.A3;
  delete sheet.B3;
  XLSX.utils.sheet_add_aoa(
    sheet,
    [['全国', '000078', '2026-12', 0, '其他', '数量,核准'], [], ['郑州', 78, 46388, 12.5]],
    { origin: 'A2' },
  );
  sheet.B4.z = '000000';
  sheet.C4.z = 'yyyy-mm';
  const save = () => XLSX.write(book, { type: 'array', bookType: 'xlsx' });
  const records = await parse(save());
  assert.deepEqual(
    records.map((r) => [r.line, r.SKU, r.月份, r.修正数量, r.说明]),
    [
      [2, '000078', '2026-12', '0', '数量,核准'],
      [4, '000078', '2027-01', '12.5', ''],
    ],
  );
  sheet.D4.f = '1+2';
  await assert.rejects(parse(save()), /公式/);
  const zip = XLSX.CFB.read(new Uint8Array(save()), { type: 'array' });
  const entry = XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml');
  const xml = new TextDecoder().decode(entry.content);
  const noCache = xml.replace('<f>1+2</f><v>12.5</v>', '<f>1+2</f><v></v>');
  assert.notEqual(xml, noCache);
  entry.content = new TextEncoder().encode(noCache);
  entry.size = entry.content.length;
  await assert.rejects(parse(XLSX.CFB.write(zip, { type: 'array', fileType: 'zip' })), /公式/);
  delete sheet.D4.f;
  sheet.B4.v = 1234567890123456;
  await assert.rejects(parse(save()), /文本/);
});

test('修正工作簿不丢弃多余工作表、越界记录和表头外数据', async () => {
  const { demandTemplate } = await import('../static/mps/source/demand-adjustment-upload.js');
  const { runWorkbookTask } = await import('../static/mps/source/workbook-engine.js');
  const XLSX = await import('xlsx-republish');
  const { columns } = demandTemplate(month, [row]);
  const parse = (rows, extra = false) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '修正');
    if (extra) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '其他');
    return runWorkbookTask('demand', {
      bytes: XLSX.write(book, { type: 'array', bookType: 'xlsx' }),
      columns,
      limit: 1,
      month,
    });
  };
  const data = ['全国', '0001', month, 1];
  await assert.rejects(parse([columns, data], true), /一张工作表/);
  await assert.rejects(parse([columns, data, data]), /超过1条/);
  await assert.rejects(parse([columns, [...data, '', '', '多余']]), /六列/);
  await assert.rejects(parse([['月份', 'SKU'], data]), /表头/);
  const long = '00001234567890123456';
  assert.equal((await parse([columns, ['全国', long, month, 0]]))[0].SKU, long);
});

test('只跳过本版产品池外的编码，按月分开核对全国、各基地的非零影响', async () => {
  const { checkDemandImports } = await import('../static/mps/source/demand-adjustment-upload.js');
  const products = [
    { 产品编码: row.code, 基地: row.base, 老品编码: '旧' },
    { 产品编码: '不参与', 基地: row.base },
  ];
  const rows = [row, { ...row, base: '华东' }, { ...row, month: '2027-01' }];
  const record = (SKU, 修正数量, 基地 = '全国', 月份 = month) => ({
    基地,
    SKU,
    月份,
    修正数量,
    调整原因: '',
    说明: '',
  });
  const valid = record(row.code, '0');
  const outside = [
    record('旧', '0'),
    record('外甲', '0.1'),
    record('外乙', '0.2'),
    record('外甲', '2', '华东'),
    record('外乙', '8', '郑州'),
    record('外甲', '7', '全国', '2027-01'),
  ];
  const verify = (records) => checkDemandImports(records, rows, products);
  const result = verify([valid, ...outside]);
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].value, 0);
  assert.deepEqual(result.issues, []);
  assert.equal(result.skipped.length, 6);
  assert.match(result.skipped[0].原因, /老品/);
  assert.equal(result.nonzero.length, 5);
  assert.deepEqual(result.impact, [
    '26-12 全国 0.3 件',
    '26-12 华东 2 件',
    '26-12 郑州 8 件',
    '27-1 全国 7 件',
  ]);
  assert.match(verify(outside).summary, /没有可导入的有效行/);
  assert.equal(checkDemandImports([valid, ...outside], rows, []).entries.length, 0);
  const rawMatch = checkDemandImports([valid, ...outside], rows, products, {
    rawProducts: [{ material_code: ' 外乙 ' }],
  });
  assert.equal(rawMatch.entries.length, 0);
  assert.match(rawMatch.summary, /SKU 在产品清单中/);
  for (const bad of [
    record('', '1'),
    record('外', '1', '错基地'),
    record('外', '1', '全国', '2020-01'),
    record('外', '1', '华东', '2027-01'),
    record('外', '-1'),
    record('外', '0.' + '0'.repeat(350) + '1'),
    record('外', ''),
    record('不参与', '1'),
    record(row.code, '1', '错基地'),
    record(row.code, '1', '全国', '2020-01'),
    record('外甲', '0'),
    { ...record('外', '1'), 调整原因: '其他' },
    { ...record('外', '1'), 调整原因: '错' },
  ]) {
    const blocked = verify([valid, ...outside, bad]);
    assert.equal(blocked.entries.length, 0);
    assert.ok(blocked.issues.length);
  }
});
