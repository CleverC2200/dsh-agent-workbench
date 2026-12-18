import { expect } from '@playwright/test';
export async function seedLeafQuantities(frame, rows) {
  const page = frame.locator('body').page();
  await page.evaluate(async (rows) => {
    const seed = structuredClone(window.readView());
    const state = seed.localDrafts;
    const draft = state.drafts.find((row) => row.id === state.selected);
    if (!draft) throw Error('Selected MPS fixture draft is missing');
    const key = (row) =>
      JSON.stringify([row.month, row.category, row.group, row.kind, row.code, row.base]);
    const entries = rows.map((row) => {
      if (
        !row.base ||
        !row.code ||
        !row.month ||
        !row.category ||
        !row.group ||
        !('systemValue' in row)
      )
        throw Error(
          'Leaf fixture requires base, SKU, month, category, group and explicit systemValue',
        );
      return {
        kind: 'base-sku',
        reason: '显式叶子输入夹具',
        at: '2026-11-16T00:00:00.000Z',
        ...row,
      };
    });
    const keys = new Set(entries.map(key));
    draft.adjustments.quantities = [
      ...draft.adjustments.quantities.filter((row) => !keys.has(key(row))),
      ...entries,
    ];
    await window.openAuthor('mps', 1200, seed);
  }, rows);
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toBeVisible();
}

export async function seedNoExistingMovements(frame, rows) {
  const page = frame.locator('body').page();
  await page.evaluate(async (rows) => {
    const seed = structuredClone(window.readView());
    const state = seed.localDrafts;
    const draft = state.drafts.find((row) => row.id === state.selected);
    draft.inventoryMovements = rows.map((row) => ({
      ...row,
      productionInbound: 0,
      inTransitInbound: 0,
      transferIn: 0,
      transferOut: 0,
      source: '既有计划核对夹具',
      reason: '明确确认当前期间无既有库存变动',
      at: '2026-11-17T00:00:00.000Z',
    }));
    await window.openAuthor('mps', 1200, seed);
  }, rows);
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toBeVisible();
}

export async function seedUnitWeights(frame, rows) {
  const page = frame.locator('body').page();
  await expect
    .poll(() =>
      page.evaluate((rows) => {
        const state = window.readView()?.localDrafts;
        const draft = state?.drafts.find((draft) => draft.id === state.selected);
        const products = draft?.inputs.products?.rows;
        return (
          Boolean(draft) &&
          (!products ||
            rows.every((row) =>
              products.some(
                (product) => product['基地'] === row.base && product['产品编码'] === row.code,
              ),
            ))
        );
      }, rows),
    )
    .toBe(true);
  await page.evaluate(async (rows) => {
    const seed = structuredClone(window.readView());
    const state = seed.localDrafts;
    const draft = state.drafts.find((row) => row.id === state.selected);
    draft.unitWeights = rows;
    await window.openAuthor('mps', 1200, seed);
  }, rows);
  await expect(frame.getByLabel('评估月份选择', { exact: true })).toBeVisible();
}

export function fiscalRates(config, { queryId, parameters }, category, base, groups) {
  const rows = [];
  const add = (dimension_type, dimension_rate, values) =>
    rows.push({
      ...Object.fromEntries(
        config.queries['history-rate.detail'].columns.map((key) => [key, null]),
      ),
      dimension_type,
      dimension_rate,
      source_rows: 1,
      fiscal_year: parameters.fiscal_year,
      ...values,
    });
  for (const [material_group_name, share, products, groupCategory = category] of groups) {
    add('大类+物料组', share, { category_name: groupCategory, material_group_name });
    for (const [material_code, rate, bases = [[base, 1]]] of products) {
      add('物料组+产品', rate, { material_code, material_group_name });
      for (const [belong_base, part] of bases)
        add('基地+产品', part, { material_code, belong_base });
    }
  }
  const count = queryId.endsWith('.count');
  return {
    rows: count ? [{ total: rows.length }] : rows,
    returnedColumns: count ? ['total'] : config.queries[queryId].columns,
    configVersion: 'fiscal-rate-fixture',
  };
}
