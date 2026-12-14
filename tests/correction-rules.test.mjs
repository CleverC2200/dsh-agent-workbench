import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { correctedProgress } from './src/workbench/original/workbenches/regionalApproval/regionalApprovalQueryModel.ts';
      export * from './src/workbench/original/workbenches/regionalApproval/models/salesPlanCorrectionModel.ts';
      export * from './src/workbench/original/workbenches/regionalApproval/models/salesPlanPreviousAdjustmentModel.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const {
  correctedProgress,
  currentCorrectionPlan,
  correctionDecision,
  correctionLine,
  correctionConfirmedQuantity,
  previousAdjustmentRole,
  previousSkuAdjustments,
  previousAdjustmentTotals,
} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);

test('correction uses a fixed monthly baseline and absolute node decisions including explicit zero', () => {
  const sku = {
    qty: '30',
    amt: '70.37',
    price: '2.3456',
    adjAddQty: '2',
    adjCutQty: '0',
    regionAdjAddQty: '8',
    regionAdjCutQty: '0',
    regionConfirmedQty: '38',
  };
  assert.equal(correctionDecision(sku, 2, 'Y'), '8');
  assert.equal(
    correctionDecision({ ...sku, provinceAdjAddQty: '0', provinceAdjCutQty: '0' }, 2, 'Y'),
    '0',
  );
  assert.deepEqual(correctionLine(sku, '-3'), {
    baseQty: '30',
    qty: '27',
    amount: '63.33',
    delta: '-3',
    deltaAmount: '-7.04',
    addQty: '0',
    cutQty: '3',
    addAmount: '0.00',
    cutAmount: '7.04',
    participates: true,
  });
  assert.throws(() => correctionLine(sku, '-31'));
  assert.equal(correctionLine({ qty: '0', price: '1', amt: '0' }, '0').participates, false);
  assert.equal(correctionLine(sku, '-30').participates, true);
});

test('纠偏确认量继承上游追加追减，但本节点显式确认量和零值优先', () => {
  const sku = { qty: '100', price: '8', adjAddQty: '2', adjCutQty: '0' };
  assert.equal(correctionConfirmedQuantity(sku, 1, 'Y', 'region'), '102');
  assert.equal(
    correctionConfirmedQuantity({ ...sku, regionAdjAddQty: '0' }, 1, 'Y', 'region'),
    '102',
  );
  assert.equal(
    correctionConfirmedQuantity({ ...sku, regionConfirmedQty: '0.000' }, 1, 'Y', 'region'),
    '0',
  );
  assert.equal(
    correctionConfirmedQuantity({ ...sku, regionConfirmedQty: '108.000' }, 2, 'Y', 'province'),
    '108',
  );
  assert.equal(
    correctionConfirmedQuantity({ ...sku, provinceConfirmedQty: '90.000' }, 1, 'Y', 'region'),
    '102',
  );
});

test('重提版本使用承接的审批路径，只计算该版本上一节点的 SKU 数量', () => {
  const row = { planId: 'p', versionId: 'p-2', status: 10 };
  const logs = [
    { planId: 'p', versionId: 'p-1', actionCode: 'APPROVE', fromStatus: 1, toStatus: 3 },
    { planId: 'p', versionId: 'p-2', actionCode: 'RESUBMIT', fromStatus: 8, toStatus: 3 },
    { planId: 'p', versionId: 'p-2', actionCode: 'APPROVE', fromStatus: 3, toStatus: 5 },
  ];
  assert.equal(previousAdjustmentRole(row, 'category', logs), 'province');
  assert.equal(previousAdjustmentRole(row, 'province', logs), 'customer');
  assert.equal(previousAdjustmentRole(row, 'area', logs), undefined);

  const sku = { skuCode: 'a', productCategName: '水饺', qty: '10', adjAddQty: '6', adjCutQty: '2' };
  const customer = previousSkuAdjustments([sku], 'customer');
  assert.equal(customer.get('a').delta, '4');
  assert.equal(previousSkuAdjustments([sku], 'province').get('a').delta, undefined);
  assert.deepEqual(
    previousAdjustmentTotals(
      ['5.125', '-2.25', '0', undefined].map((delta) => ({ delta, price: '1' })),
    ),
    {
      addAmount: '5.13',
      cutAmount: '2.25',
      add: '5.125',
      cut: '2.25',
    },
  );
});

test('纠偏按发货金额除以实时计划，退回和无确认值均不取兜底金额', () => {
  const row = { shipAmount: '527300', corrPlanAmount: '1323500' };
  const calculate = (changes = {}) => correctedProgress({ ...row, ...changes }, false, true);
  assert.equal(calculate().percent.toFixed(1), '39.8');
  assert.equal(calculate({ shipAmount: '0' }).percent, 0);
  assert.equal(calculate({ shipAmount: null }).reason, 'missingShipAmount');
  assert.equal(calculate({ corrPlanAmount: null }).reason, 'missingPlanAmount');
  assert.equal(calculate({ corrPlanAmount: '0.00' }).reason, 'zeroPlanAmount');
  assert.equal(correctedProgress(row, true, true).reason, 'returnedPlan');
  assert.equal(correctedProgress(row, false, false).reason, 'missingConfirmation');
});

test('退回到各审批节点按当前版本接收量固定期初，零和空值分开', () => {
  for (const [status, role] of [
    [7, 'region'],
    [8, 'province'],
    [9, 'area'],
  ]) {
    const row = { planId: 'p', versionId: 'v', status, skuCount: 1, planTypeCode: 'Y' };
    const logs = [{ ...row, actionCode: 'REJECT', toStatus: status }];
    const receiver = previousAdjustmentRole(row, role, logs);
    assert.equal(receiver, role);
    const sku = {
      skuCode: 'a',
      versionId: 'v',
      qty: '100',
      corrBaseQty: '10',
      price: '2.345',
      productCategName: '水饺',
      [role + 'ConfirmedQty']: '0',
    };
    const opening = previousSkuAdjustments([sku], receiver, true);
    const edited = currentCorrectionPlan(row, [sku], role, { a: '11' });
    assert.equal(edited.preview, true);
    assert.equal(edited.amount, '25.80');
    assert.deepEqual(previousAdjustmentTotals(edited.lines), {
      add: '1',
      cut: '0',
      addAmount: '2.35',
      cutAmount: '0.00',
    });
    assert.deepEqual(previousAdjustmentTotals(opening.values()), {
      add: '0',
      cut: '10',
      addAmount: '0.00',
      cutAmount: '23.45',
    });
    for (const value of [null, undefined, '']) {
      const missing = previousSkuAdjustments(
        [{ ...sku, [role + 'ConfirmedQty']: value }],
        receiver,
        true,
      );
      assert.equal(previousAdjustmentTotals(missing.values()), undefined);
    }
    assert.equal(currentCorrectionPlan(row, [{ ...sku, versionId: 'old' }], role), undefined);
  }
});

test('保存价和新增核价逐项到分，跨客户同编码不冲抵，未编辑无预览', () => {
  const row = { versionId: 'v', status: 2, skuCount: 1, planTypeCode: 'Y' };
  const sku = {
    skuCode: 'a',
    versionId: 'v',
    qty: '10',
    corrBaseQty: '10',
    regionConfirmedQty: '11',
    price: '1.005',
    regionAdjAddAmount: '999',
    productCategName: '水饺',
  };
  const saved = currentCorrectionPlan(row, [sku], 'province');
  assert.equal(saved.preview, false);
  assert.equal(currentCorrectionPlan(row, [sku], 'province', {}, null), undefined);
  const edited = currentCorrectionPlan(row, [sku], 'province', { a: '9' }, [
    { skuCode: 'b', qty: '1', price: '1.005', productCategName: '水饺' },
  ]);
  assert.equal(edited.preview, true);
  assert.equal(edited.amount, '10.06');
  assert.deepEqual(previousAdjustmentTotals([...saved.lines, ...edited.lines]), {
    add: '2',
    cut: '1',
    addAmount: '2.02',
    cutAmount: '1.01',
  });
});
