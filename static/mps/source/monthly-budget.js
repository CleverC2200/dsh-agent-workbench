import { cancelOnSourceReset, createMpsQueryClient, readFailure } from './mps-read.js';
import { useStepViewField } from './step-view-state.js';

const companyFields = [
  'source_basis',
  'month',
  'budget',
  'actual',
  'budget_keys',
  'income_keys',
  'missing_budget_keys',
  'missing_income_records',
];
const skuFields = [
  'category',
  'material_group',
  'budget',
  'actual',
  'budget_keys',
  'income_rows',
  'missing_budget_keys',
  'missing_income_records',
];
const status = (status) => ({ status });
const numeric = (value) =>
  value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

function calculate(row, policy, emptyIncomeIsZero = false) {
  const budget =
    Number(row?.budget_keys) > 0 && (policy === 'zero' || numeric(row.missing_budget_keys) === 0)
      ? numeric(row.budget)
      : null;
  const incomeRows = Number(row?.income_rows ?? row?.income_keys);
  const actual =
    incomeRows > 0 && (policy === 'zero' || numeric(row.missing_income_records) === 0)
      ? numeric(row.actual)
      : budget !== null && incomeRows === 0 && emptyIncomeIsZero
        ? 0
        : null;
  return { budget, actual, rate: budget > 0 && actual !== null ? actual / budget : null };
}

function rollup(rows, policy, emptyIncomeIsZero) {
  const sum = (field) => rows.reduce((total, row) => total + (numeric(row[field]) ?? 0), 0);
  return calculate(
    {
      budget: sum('budget'),
      actual: rows.some((row) => numeric(row.actual) !== null) ? sum('actual') : null,
      budget_keys: sum('budget_keys'),
      income_rows: sum('income_rows'),
      missing_budget_keys: sum('missing_budget_keys'),
      missing_income_records: sum('missing_income_records'),
    },
    policy,
    emptyIncomeIsZero,
  );
}

export const budgetGroupKey = (category, group) => JSON.stringify([category, group]);

export function monthlyBudgetBreakdown(details, company) {
  const rows = details?.rows ?? [];
  const policy = details?.policy;
  const emptyIncomeIsZero = policy === 'zero' && company?.actual != null;
  const grouped = (rows, key) =>
    new Map(
      [...Map.groupBy(rows, key)].map(([key, group]) => [
        key,
        rollup(group, policy, emptyIncomeIsZero),
      ]),
    );
  const classified = rows.filter((row) => row.category);
  return {
    categories: grouped(classified, (row) => row.category),
    groups: grouped(
      classified.filter((row) => row.material_group),
      (row) => budgetGroupKey(row.category, row.material_group),
    ),
    skus: new Map(
      rows
        .filter((row) => row.sku)
        .map((row) => [
          row.sku,
          {
            category: row.category,
            group: row.material_group,
            ...calculate(row, policy, emptyIncomeIsZero),
          },
        ]),
    ),
    unclassified: rollup(
      rows.filter((row) => !row.category),
      policy,
      false,
    ),
  };
}

export function monthlyBudgetScope(draft, month, catalogMonth, generation) {
  return JSON.stringify([draft.id, draft.month, month, catalogMonth, generation]);
}
export function useMonthlyBudgetRead(react, view, active, scope, month, catalogMonth) {
  const [attempt] = useStepViewField(react, view, 'salesBudgetAttempt', 0);
  react.useEffect(() => {
    if (!active) return;
    const stored = view.get().salesBudgetRead;
    const current = stored?.scope === scope ? stored : null;
    if (current?.company.status === 'ready' && current.details.status === 'ready') return;
    const controller = new AbortController();
    const stop = cancelOnSourceReset(() => controller.abort());
    const next = {
      scope,
      company: current?.company.status === 'ready' ? current.company : status('loading'),
      details: current?.details.status === 'ready' ? current.details : status('loading'),
    };
    view.update({ salesBudgetRead: next });
    const update = (part, result) => {
      const state = view.get().salesBudgetRead;
      if (!controller.signal.aborted && state?.scope === scope)
        view.update({ salesBudgetRead: { ...state, [part]: result } });
    };
    const read = async () => {
      const element = document.getElementById('agent-sql-config');
      if (!element) throw Error('本地页面未配置销售预算来源。');
      const config = JSON.parse(element.textContent);
      const client = createMpsQueryClient(config);
      const policy = config.budgetMissingValuePolicy;
      const end = new Date(`${month}-01T00:00:00Z`);
      end.setUTCMonth(end.getUTCMonth() + 1);
      const compact = month.replace('-', '');
      const period = {
        start_month: compact,
        as_of: new Date(end.valueOf() - 86400000).toISOString().slice(0, 10),
        start: compact + '01',
        end_exclusive: end.toISOString().slice(0, 10).replaceAll('-', ''),
      };
      const { signal } = controller;
      const readPart = (part, load) =>
        load().then(
          (result) => update(part, { status: 'ready', ...result }),
          (error) => update(part, { status: 'error', error: readFailure(error).text }),
        );
      if (next.company.status === 'loading')
        void readPart('company', async () => {
          const { rows } = await client.read(
            config.queries['budget-company.calculation.summary']
              ? 'budget-company.calculation.summary'
              : 'page.budget-performance',
            {
              ...period,
              end_month_exclusive: period.end_exclusive.slice(0, 6),
              page_size: 1,
              offset: 0,
            },
            { signal, priority: 5, requiredColumns: companyFields },
          );
          const row =
            rows.length === 1 &&
            rows[0].month === compact &&
            rows[0].source_basis === 'MONTHLY_BUDGET_UNTAXED_INCOME'
              ? rows[0]
              : null;
          return {
            ...calculate(row, policy),
            issues: [
              [row?.missing_budget_keys, '预算'],
              [row?.missing_income_records, '实绩'],
            ]
              .filter(([count]) => Number(count) > 0)
              .map(([count, name]) => `${name}原始字段缺${count}项`)
              .join('，'),
          };
        });
      if (next.details.status === 'loading')
        void readPart('details', async () => {
          const { rows } = await client.readAll(
            'budget-skus.detail',
            { ...period, catalog_month: catalogMonth, page_size: 5000, offset: 0 },
            {
              signal,
              keyFields: ['sku'],
              requiredColumns: skuFields,
              maxRows: 50000,
              singlePageFirst: true,
            },
          );
          return { rows, policy };
        });
    };
    void read().catch((error) => {
      for (const part of ['company', 'details'])
        if (next[part].status === 'loading')
          update(part, { status: 'error', error: error.message });
    });
    return stop;
  }, [active, view, scope, attempt, month, catalogMonth]);
}
export function useMonthlyBudget(react, view, scope) {
  const [stored] = useStepViewField(react, view, 'salesBudgetRead', null);
  const [, setAttempt] = useStepViewField(react, view, 'salesBudgetAttempt', 0);
  const current = stored?.scope === scope ? stored : null;
  return {
    company: current?.company,
    details: current?.details,
    retry: () => setAttempt((value) => value + 1),
  };
}
