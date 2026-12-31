import { z } from 'zod';

const text = z.string().max(10000);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const numeric = z.number().finite();
const quantity = numeric.nonnegative();
const sourceRow = z.partialRecord(
  z.enum([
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
  ]),
  z.union([text, numeric]),
);
export const mpsProductRowLimit = 10000;
export const mpsDemandImportLimit = mpsProductRowLimit * 4 * 2;
export const mpsQuantityAdjustmentLimit = 10000 + mpsProductRowLimit * 4;
export const mpsAdjustmentHistoryLimit = 10000 + mpsProductRowLimit * 4 * 2;
const input = z.strictObject({ file: text, rows: z.array(sourceRow).max(mpsProductRowLimit) });
const audit = {
  systemValue: numeric.nullable(),
  reason: z.string().trim().min(1).max(1000),
  at: z.iso.datetime(),
};
const categoryAdjustment = z.strictObject({ month, category: text, quantity, ...audit });
const shareAdjustment = z.strictObject({ rowId: text, share: quantity.max(1), ...audit });
const quantityIdentity = { month, category: text, group: text, quantity, ...audit };
const quantityAdjustment = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('category-total'),
    remark: text.optional(),
    month,
    category: text,
    base: text.optional(),
    quantity,
    ...audit,
  }),
  z.strictObject({ kind: z.literal('group-total'), ...quantityIdentity, base: text.optional() }),
  z.strictObject({ kind: z.literal('group'), ...quantityIdentity }),
  z.strictObject({ kind: z.literal('sku'), ...quantityIdentity, code: text }),
  z.strictObject({ kind: z.literal('national-sku'), ...quantityIdentity, code: text }),
  z.strictObject({ kind: z.literal('base-sku'), ...quantityIdentity, code: text, base: text }),
]);
const adjustmentHistory = z.strictObject({
  kind: z.enum(['categoryDemand', 'shares', 'quantities']),
  key: text,
  action: z.enum(['set', 'undo', 'archive', 'import']),
  archivedAt: z.iso.datetime().optional(),
  remark: text.optional(),
  value: numeric.nullable(),
  ...audit,
});
const list = <T extends z.ZodType>(item: T) => z.array(item).max(10000);
const keyedNumbers = z.record(z.string().max(10000), numeric.nullable());
const shipmentEdits = z.strictObject({
  values: z
    .record(
      text,
      z.strictObject({
        value: numeric,
        source: text,
        previous: numeric.nullable(),
        target: numeric.optional(),
        weightTotal: numeric.optional(),
      }),
    )
    .optional(),
  remaining: z.record(text, z.strictObject({ values: keyedNumbers, source: text })).optional(),
});
const shipmentSourceEdits = z.strictObject({
  'local-file': shipmentEdits.optional(),
  business: shipmentEdits.optional(),
});
const shipment = z.strictObject({
  forecasts: z.record(text, quantity.max(Number.MAX_SAFE_INTEGER)).optional(),
  transferPlans: list(
    z.strictObject({
      month,
      base: z.enum(['西南', '郑州', '遂平', '华东', '华南']),
      code: text.min(1),
      inbound: quantity.int().max(Number.MAX_SAFE_INTEGER).nullable(),
      outbound: quantity.int().max(Number.MAX_SAFE_INTEGER).nullable(),
    }),
  )
    .refine(
      (plans) =>
        new Set(plans.map((plan) => JSON.stringify([plan.month, plan.base, plan.code]))).size ===
        plans.length,
    )
    .optional(),
  ...shipmentEdits.shape,
  sourceEdits: shipmentSourceEdits.optional(),
  editsByCutoff: z.record(z.iso.date(), shipmentSourceEdits).optional(),
  cutoff: text.optional(),
  calculationCutoff: z.iso.date().optional(),
  file: text.optional(),
  activeSource: z.enum(['local-file', 'business']).optional(),
  rows: list(
    z.strictObject({
      month,
      base: text,
      code: text,
      name: text,
      category: text,
      series: text,
      group: text,
      monthOrder: numeric.nullable().optional(),
      shipped: numeric.nullable(),
      prepped: numeric.nullable(),
      unprepped: numeric.nullable(),
      daily3: numeric.nullable(),
      average: quantity.nullable().optional(),
      open: numeric.nullable(),
      inbound: numeric.nullable(),
      remaining: numeric.nullable(),
    }),
  ).optional(),
});
export const mpsLocalDraftSchema = z.strictObject({
  id: text,
  name: text,
  month,
  productMonth: month.optional(),
  productPeriod: z
    .strictObject({ targetMonth: month, adoptedMonth: month.nullable() })
    .refine((period) => period.adoptedMonth === null || period.adoptedMonth <= period.targetMonth)
    .nullable()
    .optional(),
  pull: z.enum(['monthly', 'adjust', 'correction']),
  festivalBasis: z
    .union([z.strictObject({}), z.strictObject({ name: text.min(1), date: z.iso.date() })])
    .optional(),
  inputs: z.strictObject({
    products: input.optional(),
    annual: input.optional(),
    report: input.optional(),
    forecast: input.optional(),
    history: input.optional(),
  }),
  demandImportMode: z.literal('comparison').optional(),
  demandImports: z
    .array(
      z.strictObject({
        month,
        base: text,
        code: text,
        category: text,
        group: text,
        quantity,
        at: z.iso.datetime(),
      }),
    )
    .max(mpsDemandImportLimit)
    .optional(),
  adjustments: z.strictObject({
    categoryDemand: list(categoryAdjustment),
    shares: list(shareAdjustment),
    quantities: z.array(quantityAdjustment).max(mpsQuantityAdjustmentLimit).default([]),
    history: z.array(adjustmentHistory).max(mpsAdjustmentHistoryLimit),
  }),
  constraints: z
    .strictObject({
      targetVersion: z.enum(['auto', '纠偏', '月初', '滚动']).optional(),
      safetyDays: list(z.strictObject({ base: text, days: quantity.nullable() })),
      turnoverDays: list(
        z.strictObject({ base: text, code: text, days: quantity.nullable() }),
      ).optional(),
      rules: z.strictObject({
        history: list(
          z.strictObject({ at: z.iso.datetime(), ruleId: text, description: text, action: text }),
        ).optional(),
        local: list(
          z.strictObject({
            description: text,
            target: text,
            strength: text,
            until: text,
            id: text.optional(),
            category: text.optional(),
            source: text.optional(),
            base: text.optional(),
            code: text.optional(),
            productCategory: text.optional(),
            observations: list(
              z.strictObject({ month, value: numeric.nullable(), source: text }),
            ).optional(),
            from: text.optional(),
            enabled: z.boolean().optional(),
            accepted: z.boolean().optional(),
            effect: z
              .discriminatedUnion('kind', [
                z.strictObject({ kind: z.literal('resource-unavailable'), resourceId: text }),
                z.strictObject({ kind: z.literal('self-only') }),
                ...(
                  [
                    'inventory-days',
                    'production-days',
                    'transfer-limit',
                    'cost-limit',
                    'lead-days',
                  ] as const
                ).map((kind) =>
                  z.strictObject({ kind: z.literal(kind), value: quantity.nullable() }),
                ),
              ])
              .optional(),
          }),
        ),
      }),
    })
    .optional(),
  productionDays: list(
    z.strictObject({ base: text, month: text, days: quantity.nullable() }),
  ).optional(),
  unitWeights: list(
    z.strictObject({
      base: text,
      code: text,
      tonsPerPiece: quantity.nullable(),
      channels: text.optional(),
      source: z.strictObject({ configVersion: text, readAt: z.iso.datetime() }).optional(),
    }),
  ).optional(),
  resources: list(
    z.strictObject({
      id: text,
      base: text,
      kind: z.enum(['tunnel', 'forming']),
      name: text,
      dailyTons: quantity.nullable(),
      workshop: text.optional(),
      tunnel: text.optional(),
      productionLines: list(text).optional(),
    }),
  ).optional(),
  resourceAssignments: list(
    z.strictObject({
      month: text,
      base: text,
      code: text,
      resourceId: text,
      share: quantity.nullable(),
    }),
  ).optional(),
  inventoryMovements: list(
    z.strictObject({
      month,
      base: text.min(1),
      code: text.min(1),
      productionInbound: quantity.nullable(),
      inTransitInbound: quantity.nullable(),
      transferIn: quantity.nullable(),
      transferOut: quantity.nullable(),
      source: text.trim().min(1),
      reason: text.trim().min(1),
      at: z.iso.datetime(),
    }),
  )
    .refine(
      (rows) =>
        new Set(rows.map((row) => JSON.stringify([row.month, row.base, row.code]))).size ===
        rows.length,
    )
    .optional(),
  shipment: shipment.optional(),
});
export const mpsLocalStateSchema = z
  .strictObject({
    format: z.literal(1),
    selected: text,
    drafts: z.array(mpsLocalDraftSchema).min(1),
  })
  .refine(
    (state) =>
      new Set(state.drafts.map((draft) => draft.id)).size === state.drafts.length &&
      state.drafts.some((draft) => draft.id === state.selected),
  );
export type MpsLocalState = z.infer<typeof mpsLocalStateSchema>;

export function nextMpsDraftId(ids: ReadonlySet<string>): string {
  let number = ids.size + 1;
  while (ids.has(`local-${number}`)) number++;
  return `local-${number}`;
}

export function mergeMpsSessionDrafts(states: MpsLocalState[]): MpsLocalState | undefined {
  const [primary, ...others] = states;
  if (!primary || !others.length) return primary;
  const reserved = new Set(states.flatMap((state) => state.drafts.map((draft) => draft.id)));
  const drafts = [...primary.drafts];
  const versions = new Map(drafts.map((draft) => [draft.id, new Set([JSON.stringify(draft)])]));
  for (const state of others) {
    for (const draft of state.drafts) {
      const saved = versions.get(draft.id);
      const content = JSON.stringify(draft);
      if (saved?.has(content)) continue;
      if (!saved) {
        versions.set(draft.id, new Set([content]));
        drafts.push(draft);
        continue;
      }
      saved.add(content);
      const id = nextMpsDraftId(reserved);
      reserved.add(id);
      drafts.push({ ...draft, id });
    }
  }
  return { ...primary, drafts };
}

export function reconcileMpsDrafts(
  before: MpsLocalState | undefined,
  current: MpsLocalState,
  incoming: MpsLocalState,
): MpsLocalState {
  const known = new Map(before?.drafts.map((draft) => [draft.id, draft]));
  const received = new Map(incoming.drafts.map((draft) => [draft.id, draft]));
  const drafts = new Map(current.drafts.map((draft) => [draft.id, draft]));
  const reserved = new Set([...drafts.keys(), ...received.keys(), ...known.keys()]);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let selected = incoming.selected;
  for (const [id, old] of known) {
    if (!received.has(id) && same(old, drafts.get(id))) drafts.delete(id);
  }
  for (const [id, draft] of received) {
    const old = known.get(id);
    const saved = drafts.get(id);
    if (same(draft, saved) || same(draft, old)) continue;
    if (same(old, saved)) {
      drafts.set(id, draft);
    } else {
      const copy = nextMpsDraftId(reserved);
      reserved.add(copy);
      drafts.set(copy, { ...draft, id: copy, name: draft.name.slice(0, 9980) + '（冲突副本）' });
      if (id === selected) selected = copy;
    }
  }
  if (!drafts.has(selected)) throw Error('MPS_SELECTION_CHANGED');
  return { format: 1, selected, drafts: [...drafts.values()] };
}
