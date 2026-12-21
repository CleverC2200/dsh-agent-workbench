import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { monthlyPeriods, monthlyPlans } from '../src/workbench/overview/read.ts';

const bundle = await build({
  entryPoints: ['src/workbench/overview/model.ts'],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
});
const { customers, stageItems, progress, groupItems, totals } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const month = '2027-01';
const dealer = (n) => ({
  dealerCode: 'D' + n,
  dealerStatus: n === 2 ? '解冻' : '启用',
  dealerName: '客户' + n,
  areaCode: n < 3 ? 'A' : 'B',
  areaName: n < 3 ? '东部' : '西部',
  provinceName: '同名省区',
  orgName: '同名区域',
  baseName: n < 3 ? '甲' : '乙',
});
const plan = (n, status = 10, type = 'Y') => ({
  ...dealer(n),
  status,
  planTypeCode: type,
  planId: 'P' + n,
  versionId: 'v' + n,
  approvalProgress:
    type === '?'
      ? undefined
      : {
          versionId: 'v' + n,
          state: status === 6 ? 'REJECTED' : status === 5 || status === 10 ? 'APPROVED' : 'PENDING',
          nodes: ['REGION', 'PROVINCE', 'AREA', 'CATEGORY']
            .map((role, i) => ({
              code: role + '_APPROVAL',
              state:
                status === 6
                  ? i === 0
                    ? 'REJECTED'
                    : 'NOT_REACHED'
                  : status > i + 1
                    ? 'APPROVED'
                    : status === i + 1
                      ? 'PENDING'
                      : 'NOT_REACHED',
            }))
            .filter((_, i) => type !== 'FC' || i === 3),
        },
  periodId: 'period',
  orderType: 'M',
  currentAmount: '0.1',
  targetAmount: '0.2',
  currentQty: '0',
});
const directory = { month, total: 5, dealers: [1, 2, 3, 4, 5].map(dealer) };
test('authorized dealers include missing and draft customers and exclude unlisted plans', () => {
  const rows = customers(month, [plan(1, 4), plan(3, 0), plan(8)], directory);
  assert.deepEqual(
    rows.map((x) => x.id),
    ['D1', 'D2', 'D3', 'D4', 'D5'],
  );
  const items = stageItems(rows, 'customer');
  assert.equal(totals(items).amount, '0.2');
  assert.deepEqual(
    items.map((x) => x.status),
    ['未提报', '未提报', '未提报', '未提报', '待品类计划审批'],
  );
  assert.deepEqual(progress(items, true), {
    total: 5,
    uncertain: false,
    pending: 4,
    done: 1,
    rate: 0.2,
  });
  for (const dim of ['base', 'area', 'province', 'region']) {
    const groups = groupItems(items, dim, true);
    assert.deepEqual(
      groups.map((g) => g.rate),
      [0, 0.5],
    );
    assert.deepEqual(
      groups[0].members.map((x) => x.customer.id),
      ['D3', 'D4', 'D5'],
    );
  }
  assert.throws(() => customers('2027-02', [], directory));
  assert.throws(() => customers(month, [], { month, total: 2, dealers: [dealer(1), dealer(1)] }));
});
test('the same monthly records produce different rates only within each complete dealer scope', () => {
  const plans = [plan(1), plan(2, 4), plan(4), plan(9)];
  const authorized = (ids) => ({ month, total: ids.length, dealers: ids.map(dealer) });
  const read = (ids) => customers(month, plans, authorized(ids));
  const rate = (ids) => progress(stageItems(read(ids), 'customer'), true).rate;
  assert.equal(rate([1, 2, 3, 4, 5]), 3 / 5);
  assert.equal(rate([1, 2]), 1);
  assert.equal(rate([3, 4, 5]), 1 / 3);
  assert.equal(rate([3, 5]), 0);
  assert.equal(rate([]), undefined);
  for (const stage of ['customer', 'region', 'province', 'area', 'category']) {
    const items = stageItems(read([3, 4, 5]), stage);
    assert.ok(items.every((item) => item.customer.path.area === '西部'));
    assert.equal(totals(items).amount, '0.1');
  }
  assert.throws(
    () => customers(month, plans, { ...directory, total: 6 }),
    /INCOMPLETE_DEALER_SCOPE/,
  );
});
test('instance nodes exclude skipped stages and never pass unknown or returned plans', () => {
  const rows = customers(
    month,
    [
      plan(1, 1),
      plan(2, 2),
      plan(3, 3),
      plan(4, 4, 'FC'),
      plan(5, 10),
      plan(6, 6),
      plan(7, 5),
      plan(8, 10, '?'),
    ],
    { month, total: 8, dealers: [1, 2, 3, 4, 5, 6, 7, 8].map(dealer) },
  );
  for (const [role, id] of [
    ['region', 'D1'],
    ['province', 'D2'],
    ['area', 'D3'],
    ['category', 'D4'],
  ]) {
    const items = stageItems(rows, role);
    assert.equal(items[0].customer.id, id);
    assert.equal(items[0].status, '待审');
    assert.equal(
      items.find((x) => x.customer.id === 'D6').status,
      role === 'region' ? '已退回' : '未到达',
    );
    assert.equal(items.find((x) => x.customer.id === 'D8').status, '待核实');
    assert.equal(progress(items, false).rate, undefined);
    if (role !== 'category') assert.ok(!items.some((x) => x.customer.id === 'D4'));
  }
  assert.equal(stageItems(rows, 'category').filter((x) => x.status === '未到达').length, 4);
});
test('missing dealer directory, multiple plans, incomplete amounts and empty results have no invented rates', () => {
  assert.throws(() => customers(month, [plan(1)]), /INCOMPLETE_DEALER_SCOPE/);
  for (const dealerStatus of ['关户', '冻结', null, undefined]) {
    assert.throws(
      () =>
        customers(month, [plan(1)], { month, total: 1, dealers: [{ ...dealer(1), dealerStatus }] }),
      /DEALER_STATUS/,
    );
  }
  const items = stageItems(customers(month, [plan(1), plan(2, 0)], directory), 'customer');
  assert.equal(items[0].status, '未提报');
  assert.equal(progress(items, true).rate, 0.2);
  assert.equal(totals(items).amount, '0.2');
  assert.equal(totals(items).qty, '0');
  for (const plans of [
    [],
    [plan(1), { ...plan(1), planId: 'other' }],
    [{ ...plan(1), currentAmount: null }],
  ]) {
    const items = stageItems(
      customers(month, plans, {
        month,
        total: plans.length ? 1 : 0,
        dealers: plans.length ? [dealer(1)] : [],
      }),
      'customer',
    );
    assert.equal(totals(items).amount, undefined);
    assert.equal(progress(items, true).rate, plans.length === 1 ? 1 : undefined);
  }
  assert.throws(() => customers(month, [{ ...plan(1), dealerCode: null }], directory));
});
test('monthly reads use only multiple pages of periods and report lists, rejecting incomplete, mixed or stale results', async () => {
  const signal = new AbortController().signal;
  const period = { periodMonth: month, periodId: 'period', planTypeCode: 'Y' };
  const page = (current, record) => ({ total: 2, pages: 2, size: 1, current, records: [record] });
  const reader = {
    periods: {
      invoke: async (q) => {
        assert.equal(q.periodsOnly, true);
        assert.equal(q.planType, 'MONTHLY');
        return page(
          q.pageNo,
          q.pageNo === 1 ? period : { ...period, periodMonth: '2026-12', periodId: 'old' },
        );
      },
    },
    list: {
      invoke: async (q) => {
        assert.deepEqual(Object.keys(q).sort(), [
          'forReport',
          'orderType',
          'pageNo',
          'pageSize',
          'periodId',
          'signal',
        ]);
        assert.equal(q.forReport, true);
        assert.equal(Object.hasOwn(q, "includeApprovalProgress"), false);
        assert.equal(q.orderType, 'M');
        assert.equal(q.periodId, 'period');
        return page(q.pageNo, plan(q.pageNo));
      },
    },
  };
  const periods = await monthlyPeriods(reader, signal);
  assert.equal(periods.length, 2);
  assert.equal((await monthlyPlans(reader, periods, month, signal)).length, 2);
  for (const bad of [
    page(2, plan(1)),
    page(2, plan(2, 1, 'DC')),
    { ...page(2, plan(2)), records: [] },
    { ...page(2, plan(2)), total: 3 },
    page(2, { ...plan(2), orderType: 'Z' }),
  ]) {
    await assert.rejects(
      monthlyPlans(
        { list: { invoke: async (q) => (q.pageNo === 1 ? page(1, plan(1)) : bad) } },
        periods,
        month,
        signal,
      ),
    );
  }
  await assert.rejects(monthlyPlans(reader, periods, month, AbortSignal.abort()), {
    name: 'AbortError',
  });
});

test('the authorized directory determines organization even across conflicting plans', () => {
  const rows = customers(month, [plan(1), { ...plan(4), dealerCode: 'D1' }], {
    month,
    total: 1,
    dealers: [dealer(1)],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].path.area, '东部');
  assert.equal(stageItems(rows, 'customer')[0].status, '多单待核实');
  assert.equal(totals(stageItems(rows, 'customer')).amount, undefined);
});

test('approval progress belongs to the effective version, never to status order or old records', () => {
  const plans = [plan(1), plan(2), plan(3), plan(4, 1), plan(5)];
  plans[0].approvalProgress = undefined;
  plans[1].approvalProgress.versionId = 'outdated';
  plans[2].approvalProgress.nodes[0].state = 'RESUMED';
  plans[3].approvalProgress.nodes = plans[3].approvalProgress.nodes.slice(2);
  plans[3].approvalProgress.nodes[0].state = 'PENDING';
  plans[4].approvalProgress.nodes[0].state = 'SKIPPED';
  const customersNow = customers(month, plans, directory);
  assert.deepEqual(
    stageItems(customersNow, 'region').map((i) => i.status),
    ['待核实', '待核实'],
  );
  assert.equal(stageItems(customersNow, 'area')[0].status, '待审');
  assert.equal(stageItems(customersNow, 'customer')[0].status, '待大区审批');
  assert.equal(progress(stageItems(customersNow, 'region'), false).rate, undefined);
});
test('approval groups prioritize pending volume and returned revisions are not pending approvals', () => {
  const rows = customers(
    month,
    [plan(1, 1), plan(2, 6), plan(3, 1), plan(4, 1), plan(5)],
    directory,
  );
  const grouped = groupItems(stageItems(rows, 'region'), 'base', false);
  assert.deepEqual(
    grouped.map((g) => g.pending),
    [2, 1],
  );
  const returned = plan(1, 7);
  returned.approvalProgress.state = 'PENDING';
  returned.approvalProgress.nodes[0].state = 'PENDING';
  returned.approvalProgress.nodes[1].state = 'RETURNED';
  const revision = customers(month, [returned], directory);
  assert.equal(stageItems(revision, 'region')[0].status, '退回待修改');
  assert.equal(stageItems(revision, 'province')[0].status, '已退回');
});

test('targets and variance use only authorized monthly documents, even with dealers lacking plans', () => {
  const rows = customers(
    month,
    [
      { ...plan(1), targetAmount: '100.10', currentAmount: '97.31' },
      { ...plan(2), targetAmount: '0.20', currentAmount: '0.10' },
      plan(8),
    ],
    directory,
  );
  const items = stageItems(rows, 'customer');
  assert.deepEqual(totals(items), {
    planCount: 2,
    targetCount: 2,
    target: '100.30',
    amount: '97.41',
    difference: '-2.89',
    qty: '0',
  });
  assert.equal(progress(items, true).pending, 3);
  for (const dim of ['base', 'area', 'province', 'region']) {
    const groups = groupItems(items, dim, true);
    const empty = totals(groups.find((g) => g.done === 0).members);
    assert.equal(empty.planCount, 0);
    assert.equal(empty.target, undefined);
    assert.equal(empty.difference, undefined);
    assert.deepEqual(totals(groups.find((g) => g.done === 2).members), totals(items));
  }
});
test('missing and duplicate targets never produce a partial variance, while a real zero remains valid', () => {
  const summary = (plans) => totals(stageItems(customers(month, plans, directory), 'customer'));
  for (const input of [undefined, null, '', 'bad']) {
    const value = summary([plan(1), { ...plan(2), targetAmount: input }]);
    assert.equal(value.target, undefined);
    assert.equal(value.difference, undefined);
    assert.equal(value.amount, '0.2');
  }
  const duplicate = summary([plan(1), { ...plan(1), planId: 'other' }, plan(2)]);
  assert.equal(duplicate.target, undefined);
  assert.equal(duplicate.difference, undefined);
  assert.equal(summary([{ ...plan(1), currentAmount: null }]).difference, undefined);
  const zero = summary([{ ...plan(1), targetAmount: 0, currentAmount: '1.00' }]);
  assert.equal(zero.target, '0');
  assert.equal(zero.difference, '1.00');
  const precise = summary([
    { ...plan(1), targetAmount: '9007199254740993.13', currentAmount: '9007199254740993.14' },
  ]);
  assert.equal(precise.difference, '0.01');
  assert.equal(summary([plan(1), { ...plan(2), currentAmount: '0.3' }]).difference, '0.0');
});

test('monthly targets cover eligible dealers without plans and never replace or duplicate document targets', () => {
  const dealers = [1, 2, 3, 4, 5].map((n) => ({
    ...dealer(n),
    monthlyTargetAmount: ['999.00', '0.00', '125.93', null, null][n - 1],
    targetIssue: n === 5 ? 'INVALID' : null,
  }));
  const rows = customers(month, [plan(1), plan(8)], { month, total: 5, dealers });
  const items = stageItems(rows, 'customer');
  assert.equal(totals(items).targetCount, 3);
  assert.equal(totals(items).target, '126.13');
  assert.equal(totals(items).difference, '-126.03');
  assert.equal(progress(items, true).pending, 4);
  const byId = (id) => totals(items.filter((item) => item.customer.id === id));
  assert.equal(byId('D2').target, '0.00');
  assert.equal(byId('D3').amount, undefined);
  assert.equal(byId('D4').target, undefined);
  assert.equal(byId('D5').target, undefined);
  for (const dimension of ['base', 'area', 'province', 'region']) {
    const groups = groupItems(items, dimension, true);
    const missing = totals(groups.find((g) => g.done === 0).members);
    assert.equal(missing.target, '125.93');
    assert.equal(missing.amount, undefined);
    assert.equal(missing.difference, undefined);
  }
  assert.equal(
    totals(
      stageItems(
        customers(month, [{ ...plan(1), targetAmount: 0 }], { month, total: 5, dealers }),
        'customer',
      ),
    ).target,
    '125.93',
  );
  assert.equal(
    totals(
      stageItems(
        customers(month, [{ ...plan(1), targetAmount: null }], { month, total: 5, dealers }),
        'customer',
      ),
    ).target,
    '1124.93',
  );
});
