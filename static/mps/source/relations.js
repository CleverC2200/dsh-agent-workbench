import { createQueryClient } from '../../../business/shared/configured-query-client.mjs';

export function excludedCategory(row) {
  return [
    row.responsible_item,
    row.production_category,
    row.product_categ_name,
    row.category_name,
    row.sub_category,
    row.category,
    row.series,
    row['大类'],
    row['系列'],
    row['源大类'],
  ].some((value) => value?.trim?.() === '粽子');
}

export function latestTransferSnapshot(rows) {
  const periods = [...new Set(rows.map((row) => row.stat_period))];
  if (
    periods.some((period) => {
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return false;
      if (typeof period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(period)) return true;
      const date = new Date(period + 'T00:00:00Z');
      return !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== period;
    })
  )
    throw Error('调拨关系来源日期无效');
  const period = rows.reduce(
    (latest, row) => (row.stat_period > latest ? row.stat_period : latest),
    '',
  );
  return { period, rows: rows.filter((row) => row.stat_period === period) };
}

export async function readRelations(config, execute, month, signal, catalogMonth = month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw Error('评估月份无效');
  const configSignature = JSON.stringify(config);
  const query = createQueryClient(config, execute);
  const kinds = ['products', 'sku_capacity', 'tunnels', 'transfers'];
  const results = await Promise.all(
    kinds.map((kind) => {
      const definition = config.queries[kind + '.detail'];
      return query.readAll(
        kind + '.detail',
        {
          ...(kind === 'products' ? { month: catalogMonth } : {}),
          page_size: 5000,
          offset: 0,
        },
        {
          signal,
          keyFields: definition.grain,
          requiredColumns: definition.columns,
          maxRows: 10000,
        },
      );
    }),
  );
  if (results.some((result) => result.configVersion !== results[0].configVersion))
    throw Error('数据源配置版本不一致，请重新读取');
  const excluded = new Set(
    results.flatMap(({ rows }) =>
      rows
        .filter(excludedCategory)
        .map((row) => row.material_code)
        .filter(Boolean),
    ),
  );
  const sources = Object.fromEntries(
    kinds.map((kind, index) => [
      kind,
      results[index].rows.filter(
        (row) => !excludedCategory(row) && !excluded.has(row.material_code),
      ),
    ]),
  );
  const transferSnapshot = latestTransferSnapshot(sources.transfers);
  if (transferSnapshot.rows.length !== sources.transfers.length)
    throw Error('调拨关系来源日期在读取期间变化，请重新读取');
  return {
    sources,
    configSignature,
    records: relationRecords(sources, month),
    configVersion: results[0].configVersion,
    transferSourcePeriod: transferSnapshot.period,
  };
}

export async function readPlanRelations(config, execute, months, signal, catalogMonth = months[0]) {
  return readRelations(config, execute, months[0], signal, catalogMonth);
}

const emptySourceField = (value) => value == null || (typeof value === 'string' && !value.trim());
const capacityMissing = (source) => [
  ...(emptySourceField(source.series) ? ['缺候选隧道源系列'] : []),
  ...(emptySourceField(source.combined_series) ? ['缺组合系列'] : []),
  ...(emptySourceField(source.production_category) ? ['缺候选隧道生产品类'] : []),
];

const text = (value) => (typeof value === 'string' ? value.trim() : '');
export function canonicalBaseName(value) {
  const name = text(value).replace(/基地$/, '');
  return { 四川: '西南', 广州: '华南', 湖州: '华东' }[name] ?? name;
}
export function skuTagIndex(products, transfers) {
  const delistedSources = new Map();
  const newProducts = new Set();
  const key = (row) =>
    JSON.stringify([canonicalBaseName(row.target_base), text(row.material_code)]);
  function apply(rows, source) {
    const tagged = rows.filter((row) => text(row.transfer_tag));
    for (const [id, group] of Map.groupBy(tagged, key)) {
      const tags = group.map((row) => text(row.transfer_tag));
      if (tags.includes('新品')) newProducts.add(id);
      if (tags.every((tag) => tag === '下市品' || tag === '预下市(处理库存)'))
        delistedSources.set(id, source);
      else delistedSources.delete(id);
    }
  }
  apply(products ?? [], 'ai_db.agents_dim_product_list_mi');
  apply(latestTransferSnapshot(transfers ?? []).rows, 'ai_db.agents_dim_transfer_direction_mi');
  return { delistedSources, newProducts };
}

export const physicalTunnelKey = (base, unit, tunnel) => JSON.stringify([base, unit, tunnel]);
export function tunnelCapacityConflicts(tunnels, skus) {
  const values = (rows, field) => [
    ...new Set(
      rows
        .map((row) => row[field])
        .filter(
          (value) => value != null && String(value).trim() !== '' && Number.isFinite(Number(value)),
        )
        .map(Number),
    ),
  ];
  const conflicts = (source, sku, field, label) => {
    const sourceValues = values(source, field),
      skuValues = values(sku, field);
    return new Set([...sourceValues, ...skuValues]).size > 1
      ? [{ field, sourceValues, skuValues, reason: `两表同物理隧道${label}冲突，待核` }]
      : [];
  };
  return [
    ...conflicts(tunnels, skus, 'standard_daily_output_ton', '标准日产吨数'),
    ...[...new Set(tunnels.map((row) => text(row.series)))].flatMap((series) =>
      conflicts(
        tunnels.filter((row) => text(row.series) === series),
        skus.filter(
          (row) =>
            text(row.series) === series ||
            (!text(row.series) && new Set(tunnels.map((item) => text(item.series))).size === 1),
        ),
        'standard_daily_output_pc',
        `源系列${series}标准日产件数`,
      ),
    ),
  ];
}
export function matchTunnelCapacity(capacity, tunnels) {
  const base = text(capacity.belong_base),
    unit = text(capacity.workshop),
    tunnel = text(capacity.tunnel_no);
  const candidates = tunnels.filter(
    (row) => text(row.belong_base) === base && text(row.tunnel_no) === tunnel,
  );
  const sources = candidates.filter((row) => text(row.production_unit) === unit);
  const candidateKeys = [
    ...new Set(
      candidates.map((row) =>
        physicalTunnelKey(text(row.belong_base), text(row.production_unit), text(row.tunnel_no)),
      ),
    ),
  ];
  const status =
    !base || !unit || !tunnel
      ? 'missing-key'
      : sources.length
        ? 'matched'
        : candidateKeys.length > 1
          ? 'multiple'
          : 'unmatched';
  return {
    status,
    sourceIndexes: status === 'matched' ? sources.map((row) => tunnels.indexOf(row)) : [],
    candidateResourceKeys: candidateKeys,
    conflicts: status === 'matched' ? tunnelCapacityConflicts(sources, [capacity]) : [],
    resourceKey: status === 'matched' ? physicalTunnelKey(base, unit, tunnel) : null,
    missing:
      status === 'matched'
        ? []
        : [
            status === 'missing-key'
              ? '缺基地、车间或隧道号，未建立产能关系'
              : status === 'multiple'
                ? '生产单位与车间未匹配，同基地隧道存在多个候选生产单位'
                : '生产单位与车间未匹配',
          ],
  };
}
const repeated = (source) =>
  Number(source.source_rows) > 1 ? ['来源业务字段重复，保留重复条数'] : [];

export function relationRecords(sources, month) {
  const byCode = new Map();
  sources.sku_capacity.forEach((row) => {
    if (typeof row.material_code !== 'string' || !row.material_code.trim()) return;
    const rows = byCode.get(row.material_code) ?? [];
    rows.push(row);
    byCode.set(row.material_code, rows);
  });
  const used = new Set(),
    sku = [];
  for (const product of sources.products) {
    const missing = [];
    if (!product.material_code?.trim()) missing.push('缺产品编码');
    if (!product.series?.trim()) missing.push('缺产品系列');
    if (!text(product.responsible_item)) missing.push('缺产品分类');
    const matches = byCode.get(product.material_code) ?? [];
    if (!matches.length) {
      sku.push({ month, product, capacity: null, missing: [...missing, '无候选隧道记录'] });
      continue;
    }
    for (const capacity of matches) {
      used.add(capacity);
      const tunnelMatch = matchTunnelCapacity(capacity, sources.tunnels);
      sku.push({
        month,
        product,
        capacity,
        tunnelMatch,
        missing: [
          ...missing,
          ...capacityMissing(capacity),
          ...repeated(capacity),
          ...tunnelMatch.missing,
          ...tunnelMatch.conflicts.map((row) => row.reason),
        ],
      });
    }
  }
  for (const capacity of sources.sku_capacity) {
    if (used.has(capacity)) continue;
    const tunnelMatch = matchTunnelCapacity(capacity, sources.tunnels);
    sku.push({
      month,
      product: null,
      capacity,
      tunnelMatch,
      missing: [
        ...(!capacity.material_code?.trim() ? ['缺候选隧道物料编码'] : []),
        '无产品记录',
        ...capacityMissing(capacity),
        ...repeated(capacity),
        ...tunnelMatch.missing,
        ...tunnelMatch.conflicts.map((row) => row.reason),
      ],
    });
  }
  const productCodes = new Set(
    sources.products.map((row) => row.material_code).filter((code) => code?.trim()),
  );
  const lines = sources.tunnels.map((source) => ({
    month,
    source,
    missing: [
      ...([source.belong_base, source.production_unit, source.tunnel_no].some(emptySourceField)
        ? ['缺基地、生产单位或隧道号']
        : []),
      ...(!source.series?.trim() ? ['缺源系列'] : []),
      ...(!source.production_category?.trim() ? ['缺生产品类'] : []),
      ...repeated(source),
    ],
  }));
  const transfers = latestTransferSnapshot(sources.transfers).rows.map((source) => {
    return {
      month,
      source,
      missing: [
        ...(!source.material_code?.trim() ? ['缺调拨物料编码'] : []),
        ...(!productCodes.has(source.material_code) ? ['无产品记录'] : []),
        ...(!source.series?.trim() ? ['缺源系列'] : []),
        ...(!source.target_base?.trim() ? ['缺目标基地'] : []),
        ...(emptySourceField(source.sap_category) ? ['缺SAP品类'] : []),
        ...(emptySourceField(source.old_category) ? ['缺老大类'] : []),
        ...(emptySourceField(source.production_category) ? ['缺调拨生产品类'] : []),
      ],
      pending: !source.transfer_direction?.trim() ? ['调拨方向待确认'] : [],
    };
  });
  return { sku, lines, transfers };
}
