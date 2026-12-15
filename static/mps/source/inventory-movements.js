export const inventoryMovementFields = [
  ['productionInbound', '既有生产入库'],
  ['inTransitInbound', '既有在途入库'],
  ['transferIn', '既有调入'],
  ['transferOut', '既有调出'],
];

const quantity = (value) => {
  if (
    typeof value !== 'number' &&
    !(typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()))
  )
    return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= Number.MAX_SAFE_INTEGER ? parsed : null;
};

export function resolveInventoryMovement(row, manual) {
  const values = {};
  const sources = [];
  const missingFields = [];
  const defaultedFields = [];
  for (const [field] of inventoryMovementFields) {
    const override = quantity(manual?.[field]);
    const automatic = quantity(row.sourceValues?.[field]);
    const defaultToZero = row.defaultMissingToZero && !row.unavailableFields?.includes(field);
    values[field] = row.future ? 0 : (override ?? automatic ?? (defaultToZero ? 0 : null));
    if (row.future) continue;
    if (override !== null) sources.push(manual.source || '人工值');
    else if (automatic !== null) sources.push(row.fieldSources?.[field] || '已读取来源');
    else {
      missingFields.push(field);
      if (defaultToZero) defaultedFields.push(field);
    }
  }
  return {
    ...row,
    ...values,
    missingFields,
    defaultedFields,
    source: row.future ? '评估月份尚未开始' : [...new Set(sources)].join('；'),
  };
}

export function inventoryMovementStatus(row) {
  if (row.future) return '尚未开始，四项为0，无需确认';
  if (!row.missingFields.length) return '已取得来源或人工确认';
  const labels = inventoryMovementFields
    .filter(([field]) => row.missingFields.includes(field))
    .map(([, label]) => label)
    .join('、');
  const defaulted = row.defaultedFields.length;
  return `缺${labels}；${defaulted === row.missingFields.length ? '评估暂按0计，可人工确认' : defaulted ? '部分按0计，其余待确认' : '待确认'}`;
}
