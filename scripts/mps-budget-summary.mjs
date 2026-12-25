export function companyBudgetSummary(companyBudget) {
  const [companyTotals, matching] = companyBudget.request.sql.split(', matched_totals AS (');
  if (!matching || !companyTotals.includes('income_totals AS ('))
    throw Error('MPS_BUDGET_TOTALS_CONTRACT_CHANGED');
  return {
    title: '全国销售月度预算及未税实绩',
    grain: companyBudget.grain,
    parameterSpec: companyBudget.parameterSpec,
    resultColumns: [
      'source_basis',
      'month',
      'budget',
      'actual',
      'budget_keys',
      'income_keys',
      'missing_budget_keys',
      'missing_income_records',
    ],
    request: {
      sql: `${companyTotals}, totals AS (
      SELECT b.month AS month, b.budget AS budget, NULL AS actual,
             b.budget_keys AS budget_keys, 0 AS income_keys,
             b.missing_budget_keys AS missing_budget_keys, 0 AS missing_income_records
      FROM budget_totals AS b
      UNION ALL
      SELECT i.month AS month, NULL AS budget, i.actual AS actual,
             0 AS budget_keys, i.income_keys AS income_keys,
             0 AS missing_budget_keys, i.missing_income_records AS missing_income_records
      FROM income_totals AS i
    )
    SELECT 'MONTHLY_BUDGET_UNTAXED_INCOME' AS source_basis, t.month AS month,
           COALESCE(MAX(t.budget),0) AS budget, MAX(t.actual) AS actual,
           MAX(t.budget_keys) AS budget_keys, MAX(t.income_keys) AS income_keys,
           MAX(t.missing_budget_keys) AS missing_budget_keys,
           MAX(t.missing_income_records) AS missing_income_records
    FROM totals AS t GROUP BY t.month ORDER BY t.month
    LIMIT :gea_p1001 OFFSET :gea_p1002`,
    },
  };
}
