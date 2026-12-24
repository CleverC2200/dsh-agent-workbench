import { mpsLocalStateSchema } from '../../../src/mps-local-draft.ts';

export const adjustmentReasons = [
  '销售变化',
  '促销活动',
  '库存调整',
  '供应变化',
  '数据纠错',
  '其他',
];

export const emptyAdjustments = () => ({
  categoryDemand: [],
  shares: [],
  quantities: [],
  history: [],
});
const sources = ['products', 'annual', 'report', 'forecast', 'history'];
const columns = [
  '月份',
  '基地',
  '产品编码',
  '产品名称',
  '大类',
  '系列',
  '物料组',
  '物料组名称',
  '老品编码',
  '老品名称',
  '数量',
  '月初数量',
  '纠偏数量',
];
const fields = (row, names) =>
  Object.fromEntries(
    names.filter((name) => row[name] !== undefined).map((name) => [name, row[name]]),
  );
export function encodeLocalDrafts(drafts, selected) {
  return mpsLocalStateSchema.parse({
    format: 1,
    selected,
    drafts: drafts.map((draft) => ({
      id: draft.id,
      name: draft.name,
      month: draft.month,
      pull: draft.pull,
      ...fields(draft, ['festivalBasis', 'productMonth', 'productPeriod', 'demandImports']),
      ...(draft.demandImports?.length ? { demandImportMode: 'comparison' } : {}),
      inputs: Object.fromEntries(
        sources.flatMap((source) => {
          const local =
            source === 'products'
              ? ['local-file', 'local-edited'].includes(draft.productSource)
              : draft[source + 'Source'] === 'local-file';
          return local
            ? [
                [
                  source,
                  {
                    file: draft.files[source] ?? '本地维护',
                    rows: draft[source].map((row) => fields(row, columns)),
                  },
                ],
              ]
            : [];
        }),
      ),
      adjustments: draft.adjustments ?? emptyAdjustments(),
      ...(draft.constraints
        ? {
            constraints: {
              ...(draft.constraints.targetVersion
                ? { targetVersion: draft.constraints.targetVersion }
                : {}),
              safetyDays: draft.constraints.safetyDays ?? [],
              ...(draft.constraints.turnoverDays
                ? { turnoverDays: draft.constraints.turnoverDays }
                : {}),
              rules: {
                ...structuredClone(draft.constraints.rules ?? { local: [] }),
              },
            },
          }
        : {}),
      ...fields(draft, [
        'productionDays',
        'unitWeights',
        'resources',
        'resourceAssignments',
        'inventoryMovements',
      ]),
      ...(draft.shipment
        ? {
            shipment: {
              ...fields(draft.shipment, [
                'cutoff',
                'calculationCutoff',
                'activeSource',
                'values',
                'remaining',
                'transferPlans',
                'forecasts',
                'editsByCutoff',
              ]),
              ...(draft.shipment.sourceEdits
                ? {
                    sourceEdits: Object.fromEntries(
                      ['local-file', 'business'].flatMap((source) =>
                        draft.shipment.sourceEdits[source]
                          ? [
                              [
                                source,
                                fields(draft.shipment.sourceEdits[source], ['values', 'remaining']),
                              ],
                            ]
                          : [],
                      ),
                    ),
                  }
                : {}),
              ...(draft.shipment.rows ? fields(draft.shipment, ['rows', 'file']) : {}),
            },
          }
        : {}),
    })),
  });
}
function separateImportedQuantities(draft) {
  if (!draft.demandImports?.length || !draft.adjustments.quantities.length) return;
  const { quantities, history } = draft.adjustments;
  const latest = new Map();
  const comparisons = new Set();
  for (const item of history) {
    if (item.kind !== 'quantities') continue;
    if (item.action === 'import') comparisons.add(item.key);
    latest.set(item.key, item);
  }
  const imports = new Map(
    draft.demandImports.map((item) => [quantityAdjustmentKey({ ...item, kind: 'base-sku' }), item]),
  );
  draft.adjustments.quantities = quantities.filter((item) => {
    const key = quantityAdjustmentKey(item);
    const imported = imports.get(key);
    const event = latest.get(key);
    if (!imported || comparisons.has(key) || event?.action !== 'set') return true;
    return (
      item.quantity !== imported.quantity ||
      event.value !== item.quantity ||
      item.reason !== event.reason ||
      item.at > imported.at ||
      event.at > imported.at
    );
  });
}

export function decodeLocalDrafts(value, makeDraft, fallback) {
  const result = mpsLocalStateSchema.safeParse(value);
  if (!result.success) return fallback();
  return {
    selected: result.data.selected,
    drafts: result.data.drafts.map(({ inputs, demandImportMode, ...saved }) => {
      const draft = { ...makeDraft(saved.id, saved.month), ...saved };
      if (demandImportMode !== 'comparison') separateImportedQuantities(draft);
      for (const [source, input] of Object.entries(inputs)) {
        draft[source] = input.rows;
        draft.files[source] = input.file;
        draft[source === 'products' ? 'productSource' : source + 'Source'] = 'local-file';
        draft[source + 'Read'] = { status: 'ready' };
      }
      return draft;
    }),
  };
}
export const quantityAdjustmentKey = (entry) =>
  JSON.stringify([
    entry.month,
    entry.category,
    entry.group,
    entry.kind,
    entry.code ?? '',
    entry.base ?? '',
  ]);
export const isLegacyQuantityAdjustment = (entry) => entry.kind === 'group' || entry.kind === 'sku';

export const matchesQuantityAdjustment = (row, entry) =>
  !isLegacyQuantityAdjustment(entry) &&
  row.month === entry.month &&
  row.category === entry.category &&
  (entry.group === undefined || row.group === entry.group) &&
  (entry.base === undefined || row.base === entry.base) &&
  (['base-sku', 'national-sku'].includes(entry.kind) ? row.code === entry.code : !row.delisted);

export function changeAdjustment(adjustments, kind, input, undo = false) {
  return changeAdjustments(adjustments, kind, [{ input, undo }]);
}

export function changeAdjustments(adjustments, kind, changes) {
  const state = adjustments ?? emptyAdjustments();
  const keyOf = kind === 'quantities' ? quantityAdjustmentKey : (entry) => entry.rowId;
  const values = new Map((state[kind] ?? []).map((entry) => [keyOf(entry), entry]));
  const history = [];
  const changedKeys = new Set();
  for (const { input, undo = false } of changes) {
    if (
      kind !== 'shares' &&
      (kind !== 'quantities' ||
        !['base-sku', 'national-sku', 'category-total', 'group-total'].includes(input.kind))
    )
      throw Error('需求调整范围无效。');
    const key = keyOf(input);
    const previous = values.get(key);
    if (undo && !previous) continue;
    const entry = undo
      ? previous
      : {
          ...input,
          reason: String(input.reason ?? '').trim(),
          at: new Date().toISOString(),
        };
    const value = kind === 'shares' ? entry.share : entry.quantity;
    if (
      !undo &&
      (!entry.reason || !Number.isFinite(value) || value < 0 || (kind === 'shares' && value > 1))
    )
      throw Error('调整值须为非负有限数，占比不得超过1，并填写调整原因。');
    changedKeys.add(key);
    values.delete(key);
    if (!undo) values.set(key, entry);
    history.push({
      kind,
      key,
      action: undo ? 'undo' : 'set',
      systemValue: entry.systemValue ?? null,
      value: undo ? (input.effectiveValue ?? null) : value,
      reason: undo && kind === 'quantities' ? input.reason?.trim() || entry.reason : entry.reason,
      ...(entry.remark !== undefined ? { remark: entry.remark } : {}),
      at: new Date().toISOString(),
    });
  }
  return history.length
    ? {
        ...state,
        [kind]: [
          ...(state[kind] ?? []).filter((entry) => !changedKeys.has(keyOf(entry))),
          ...[...values].filter(([key]) => changedKeys.has(key)).map(([, entry]) => entry),
        ],
        history: [...state.history, ...history],
      }
    : state;
}

export function archiveUpperAdjustments(adjustments) {
  const state = adjustments ?? emptyAdjustments();
  const upper = [
    ...state.categoryDemand.map((entry) => ({ kind: 'categoryDemand', entry })),
    ...state.quantities
      .filter(isLegacyQuantityAdjustment)
      .map((entry) => ({ kind: 'quantities', entry })),
  ];
  if (!upper.length) return state;
  return {
    ...state,
    categoryDemand: [],
    quantities: state.quantities.filter((entry) => !isLegacyQuantityAdjustment(entry)),
    history: [
      ...state.history,
      ...upper.map(({ kind, entry }) => ({
        kind,
        key:
          kind === 'categoryDemand'
            ? JSON.stringify([entry.month, entry.category])
            : quantityAdjustmentKey(entry),
        action: 'archive',
        systemValue: entry.systemValue ?? null,
        value: entry.quantity,
        reason: entry.reason,
        at: entry.at,
        archivedAt: new Date().toISOString(),
      })),
    ],
  };
}
