import test from 'node:test';
import assert from 'node:assert/strict';
import { currentApproval, readApprovals } from '../src/workbench/overview/approval.ts';
const plan = { planId: 'p', versionId: 'v', status: 10, planTypeCode: 'Y' };
const event = (actionCode, fromStatus, toStatus) => ({
  planId: 'p',
  versionId: 'v',
  actionCode,
  fromStatus,
  toStatus,
});
const approved = [
  event('SUBMIT', 0, 1),
  event('APPROVE', 1, 2),
  event('APPROVE', 2, 3),
  event('APPROVE', 3, 4),
  event('APPROVE', 4, 5),
  event('DMS_SYNC', 5, 10),
];
const states = (logs, p = plan) => currentApproval(p, logs)?.nodes.map((n) => n.state);
test('log history uses the active revision, with explicit resumption and configured skipped nodes', () => {
  assert.deepEqual(states(approved), Array(4).fill('APPROVED'));
  assert.deepEqual(
    states([
      ...approved.map((l) => ({ ...l, versionId: 'prior' })),
      event('RESUBMIT', 8, 3),
      ...approved.slice(3),
    ]),
    ['RESUMED', 'RESUMED', 'APPROVED', 'APPROVED'],
  );
  assert.deepEqual(
    states([event('SUBMIT', 0, 4), ...approved.slice(4)], { ...plan, planTypeCode: 'FC' }),
    ['SKIPPED', 'SKIPPED', 'SKIPPED', 'APPROVED'],
  );
});
test('incomplete, foreign and contradictory transitions do not imply any approvals', () => {
  for (const events of [
    [],
    approved.slice(1),
    approved.slice(0, -1),
    [...approved.slice(0, 2), ...approved.slice(3)],
    approved.map((e) => ({ ...e, planId: 'other' })),
    approved.map((e) => ({ ...e, versionId: 'past' })),
  ])
    assert.equal(states(events), undefined);
});
test('pending, rejection and unfinished countersignature are not passes', () => {
  assert.deepEqual(
    states([...approved.slice(0, 2), event('APPROVE', 2, 2)], { ...plan, status: 2 }),
    ['APPROVED', 'PENDING', 'NOT_REACHED', 'NOT_REACHED'],
  );
  assert.deepEqual(
    states([...approved.slice(0, 2), event('REJECT', 2, 7)], { ...plan, status: 7 }),
    ['APPROVED', 'REJECTED', 'NOT_REACHED', 'NOT_REACHED'],
  );
});
test('bounded and cancelled reads cannot publish late approvals', async () => {
  let active = 0,
    max = 0;
  const signal = new AbortController();
  const logs = {
    invoke: async () => {
      active++;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return approved;
    },
  };
  const result = await readApprovals(Array(11).fill(plan), logs, signal.signal);
  assert.equal(max, 3);
  assert.equal(
    result.every((p) => p.approvalProgress.state === 'APPROVED'),
    true,
  );
  const late = readApprovals([plan], logs, signal.signal);
  signal.abort();
  await assert.rejects(late, { name: 'AbortError' });
});
