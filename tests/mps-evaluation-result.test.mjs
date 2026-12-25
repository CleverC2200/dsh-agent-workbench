import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluationResult } from '../static/mps/source/evaluation-result.js';

test('评估快照复用同一轮相同的月份和缺项，不合并空值、零值和不同调整', () => {
  const row = (quantity, id) => ({
    id,
    missing: { openingInventory: [], demand: ['缺需求'] },
    reportMissing: ['缺需求'],
    historyAudit: { months: [{ month: '2026-11', quantity, reasons: ['待核'] }] },
    candidateResources: ['A', 'B'],
  });
  const sample = () => ({
    plan: {
      rows: [row(0, 'A'), row(null, 'B'), row(-0, 'C'), row(undefined, 'D')],
      capacityReport: {
        productDetails: [{ ...row(0, 'A'), equipment: [{ line: 'L1', days: 0.5 }] }],
      },
      transfers: [],
      resourceSchedules: [],
    },
    categoryComputation: { festival: { status: 'ready', offset: 0 } },
  });
  const input = sample();
  const expected = structuredClone(input);
  const snapshot = evaluationResult(input);
  assert.deepEqual(structuredClone(snapshot), expected);
  const [a, b, c, d] = snapshot.plan.rows;
  const detail = snapshot.plan.capacityReport.productDetails[0];
  assert.equal(a.historyAudit.months[0], detail.historyAudit.months[0]);
  assert.notEqual(a.historyAudit.months[0], c.historyAudit.months[0]);
  assert.notEqual(b.historyAudit.months[0], d.historyAudit.months[0]);
  assert.equal(a.missing, b.missing);
  assert.equal(a.candidateResources, detail.candidateResources);
  assert.notEqual(a.missing, evaluationResult(sample()).plan.rows[0].missing);
});
