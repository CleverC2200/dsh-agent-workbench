type SkuDetailSection<Row> = { category?: string; items: readonly Row[] };

export function salesPlanSkuDetailSections<Row>(
  rows: readonly Row[],
  categoryOf: (row: Row) => string,
  correctionQuantityOf?: (row: Row) => string,
): SkuDetailSection<Row>[] {
  if (rows.length === 0) return [];
  if (correctionQuantityOf) {
    const ranked = rows.map((row) => {
      const quantity = correctionQuantityOf(row);
      return { row, quantity: /^[+-]?\d+$/.test(quantity) ? BigInt(quantity) : null };
    });
    ranked.sort((left, right) => {
      if (left.quantity === right.quantity) return 0;
      if (left.quantity === null) return 1;
      if (right.quantity === null) return -1;
      return left.quantity > right.quantity ? -1 : 1;
    });
    const category = categoryOf(rows[0]);
    return [
      {
        category: rows.every((row) => categoryOf(row) === category) ? category : undefined,
        items: ranked.map(({ row }) => row),
      },
    ];
  }
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const category = categoryOf(row);
    const items = groups.get(category);
    if (items) items.push(row);
    else groups.set(category, [row]);
  }
  return [...groups].map(([category, items]) => ({ category, items }));
}
