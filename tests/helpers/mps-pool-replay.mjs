import assert from 'node:assert/strict';

export function replayPoolProjection(draft, { current = false } = {}) {
  const products = draft.products.filter((row) => !current || row['大类'] !== '粽子');
  const codes = new Set(products.map((row) => row['产品编码']));
  const excluded = [];
  const included = [];
  for (const period of draft.sourceChecks.periods) {
    assert(!period.history.error && !period.report.error);
    for (const [source, rows] of [
      ['BI', period.history.rows],
      ['计划量', period.report.rows],
    ]) {
      for (const row of rows) {
        assert(!row['缺项原因']);
        const inPool = codes.has(row['产品编码']);
        const quantity = source === 'BI' ? row['数量'] : row['源计划数量'];
        if (!inPool && (quantity == null || quantity === '' || Number(quantity) === 0)) continue;
        const detail = {
          ...row,
          月份: period.month,
          来源: source,
          当前产品编码: inPool ? row['产品编码'] : '',
        };
        (inPool ? included : excluded).push(detail);
      }
    }
  }
  return { products, excluded, details: [...included, ...excluded] };
}
