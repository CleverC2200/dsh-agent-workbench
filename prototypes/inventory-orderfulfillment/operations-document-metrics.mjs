import { lineQuantities, shanghaiTime } from './order-metrics.mjs';
export function documentedNextDeadline(entries, now) {
  let next = Infinity;
  for (const entry of entries ?? [])
    for (const row of entry.source) {
      const deadline = shanghaiTime(row.lastbillingdate);
      if (deadline !== null && deadline >= now) next = Math.min(next, deadline + 1);
    }
  return next;
}
export function documentedDeadlineSummary(entries, now) {
  let overdue = 0,
    notDue = 0,
    known = 0,
    unknown = 0;
  for (const entry of entries) {
    const times = entry.source.map((row) => shanghaiTime(row.lastbillingdate));
    const value = entry.quantity.adjusted_qty;
    const quantity = value === null || value === undefined || value === '' ? NaN : Number(value);
    if (
      entry.scopeKnown === false ||
      !times.length ||
      times.some((time) => time === null) ||
      !Number.isFinite(quantity) ||
      (times.some((time) => time < now) && !times.every((time) => time < now))
    ) {
      unknown++;
      continue;
    }
    known++;
    if (times.every((time) => time < now)) overdue += quantity;
    else notDue += quantity;
  }
  return {
    overdue: unknown ? NaN : overdue,
    notDue: unknown ? NaN : notDue,
    overdueKnown: known ? overdue : NaN,
    notDueKnown: known ? notDue : NaN,
    deadlineCoverage: { known, unknown, total: entries.length },
  };
}
function monthParts(month) {
  const match = /^(\d{4})-(\d{2})(?:-01)?$/.exec(String(month));
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return null;
  const year = Number(match[1]),
    index = Number(match[2]) - 1;
  return { year, index, days: new Date(Date.UTC(year, index + 1, 0)).getUTCDate() };
}
const dayText = (value) => new Date(value).toISOString().slice(0, 10);
export function documentedDailyDemand(monthlyPlan, today) {
  const month = monthParts(String(today).slice(0, 7)),
    day = Number(String(today).slice(8, 10));
  if (
    monthlyPlan == null ||
    monthlyPlan === '' ||
    !Number.isFinite(Number(monthlyPlan)) ||
    Number(monthlyPlan) < 0 ||
    !month ||
    !/^\d{4}-\d{2}-\d{2}$/.test(String(today)) ||
    day < 1 ||
    day > month.days
  )
    return NaN;
  return (
    (Number(monthlyPlan) * (day <= 10 ? 0.25 : day <= 20 ? 0.35 : 0.4)) /
    (day <= 20 ? 10 : month.days - 20)
  );
}
export function documentedAssessmentSelection(nodes, today) {
  const month = monthParts(String(today).slice(0, 7)),
    day = Number(String(today).slice(8, 10));
  if (!month || !/^\d{4}-\d{2}-\d{2}$/.test(String(today)) || day < 1 || day > month.days)
    return null;
  const cutoffs = [];
  for (const series of ['<=初版', '<=纠偏', '<=滚动']) {
    const rows = nodes.filter((row) => row.product_item === '节点' && row.series === series);
    const value = Number(rows[0]?.series_sort);
    if (rows.length !== 1 || !Number.isSafeInteger(value) || value < 1 || value > 31) return null;
    cutoffs.push(value);
  }
  if (!(cutoffs[0] < cutoffs[1] && cutoffs[1] < cutoffs[2])) return null;
  const index = cutoffs.findIndex((cutoff) => day <= cutoff),
    next = index === -1;
  return {
    version: next ? 'next_initial' : ['initial', 'adjusted', 'rolling'][index],
    month: dayText(Date.UTC(month.year, month.index + (next ? 1 : 0), 1)),
    cutoffs,
  };
}
export function documentedAssessmentQuantity(stock, selection) {
  if (!selection || Number(stock.source_rows) !== 1) return NaN;
  const fields = {
    initial: ['main_plan_initial', 'bp_plan_initial', 'transfer_plan_initial'],
    adjusted: ['main_plan_adjusted', 'bp_plan_adjusted', 'transfer_plan_adjusted'],
    rolling: ['rolling_sales_plan', 'rolling_transfer_plan'],
    next_initial: ['next_sales_plan', 'next_transfer_plan'],
  }[selection.version];
  const values = fields?.map((field) => stock[field]);
  return values?.every(
    (value) =>
      value !== null &&
      value !== undefined &&
      value !== '' &&
      Number.isFinite(Number(value)) &&
      Number(value) >= 0,
  )
    ? values.reduce((sum, value) => sum + Number(value), 0)
    : NaN;
}
export function documentedOrderMonthWindow(month) {
  const parts = monthParts(month);
  if (!parts) return null;
  return {
    start: dayText(Date.UTC(parts.year, parts.index, 1) - 3 * 86400000),
    endExclusive: dayText(Date.UTC(parts.year, parts.index + 1, 1) - 3 * 86400000),
  };
}
export function documentedActiveOrderMonth(today, month) {
  const parts = monthParts(String(today).slice(0, 7));
  const day = Number(String(today).slice(8, 10));
  if (
    !parts ||
    !monthParts(month) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(String(today)) ||
    day < 1 ||
    day > parts.days
  )
    return null;
  return String(month).slice(0, 7) === String(today).slice(0, 7) && day >= parts.days - 2
    ? dayText(Date.UTC(parts.year, parts.index + 1, 1))
    : String(month).slice(0, 7) + '-01';
}
export function documentedMonthlyOrderShould(today, month) {
  const parts = monthParts(String(today).slice(0, 7));
  const day = Number(String(today).slice(8, 10));
  if (
    !parts ||
    !/^\d{4}-\d{2}-\d{2}$/.test(String(today)) ||
    day < 1 ||
    day > parts.days ||
    !monthParts(month)
  )
    return NaN;
  if (String(month).slice(0, 7) !== String(today).slice(0, 7)) return 1;
  return day >= parts.days - 2
    ? (day - (parts.days - 3)) / new Date(Date.UTC(parts.year, parts.index + 2, 0)).getUTCDate()
    : (day + 3) / parts.days;
}
export function documentedNaturalShould(today) {
  const parts = monthParts(String(today).slice(0, 7));
  const day = Number(String(today).slice(8, 10));
  if (!parts || !/^\d{4}-\d{2}-\d{2}$/.test(String(today)) || day < 1 || day > parts.days)
    return { order: NaN, open: NaN, ship: NaN };
  const yesterday = new Date(Date.UTC(parts.year, parts.index, day) - 86400000).getUTCDate();
  return { order: day / parts.days, open: (day - 1) / parts.days, ship: yesterday / parts.days };
}
export function documentedOrderEligible(row) {
  return (
    !['安全库存', '调账订单'].includes(row.timeout_name) &&
    row.prapare_order_status !== '作废' &&
    ![1, 2].includes(Number(row.is_virtual)) &&
    row.is_short_transfer !== '短拨' &&
    !String(row.order_type_name ?? '').includes('短拨') &&
    row.plant_flag !== '外协'
  );
}
export function reconcileDocumentedDemand(quantities, facts) {
  const key = (row) =>
    JSON.stringify([row.cust_order_no, row.cust_code, row.material_code, row.belong_base]);
  const sources = new Map();
  for (const row of facts) {
    const id = key(row);
    if (!sources.has(id)) sources.set(id, []);
    sources.get(id).push(row);
  }
  for (const quantity of quantities) {
    const rows =
      sources.get(
        JSON.stringify([quantity.order_no, quantity.customer_code, quantity.sku, quantity.base]),
      ) ?? [];
    if (!rows.length || rows.some((row) => !documentedOrderEligible(row))) continue;
    const lines = new Map();
    if (rows.length > 1 && rows.some((row) => !row.fromorderno || !row.fromorderlineno)) continue;
    for (const row of rows) {
      const id =
        rows.length === 1 ? 'single' : JSON.stringify([row.fromorderno, row.fromorderlineno]);
      if (!lines.has(id)) lines.set(id, []);
      lines.get(id).push(lineQuantities(row));
    }
    const demands = [...lines.values()].map((group) =>
      group.every((row) => row.adjusted !== null && row.adjusted >= 0) &&
      new Set(group.map((row) => row.adjusted)).size === 1
        ? group[0].adjusted
        : null,
    );
    const allocation = rows.map((row) => lineQuantities(row).allocated);
    if (
      demands.some((value) => value === null) ||
      allocation.some((value) => value === null || value < 0)
    )
      continue;
    quantity.adjusted_qty = demands.reduce((sum, value) => sum + value, 0);
    quantity.allocated_qty = allocation.reduce((sum, value) => sum + value, 0);
    quantity.raw_short_qty = Math.max(quantity.adjusted_qty - quantity.allocated_qty, 0);
    quantity.allocation_rate =
      quantity.adjusted_qty > 0
        ? (100 * (quantity.adjusted_qty - quantity.raw_short_qty)) / quantity.adjusted_qty
        : null;
  }
}
export const documentedCauseNames = {
  lackFactor: ['缺货'],
  salesFactor: [
    '客户原因等待拼车订单',
    '客户要求延迟',
    '客户要求作废订单',
    '无额度',
    '客户库位紧张',
    '集中报单',
    '价格异常',
  ],
  ctrlOpen: ['集中报单下内控开单', '月结/库存盘点'],
  normalOrder: ['正常订单', '档期囤货订单', '未到交期开单时间', '其它'],
};
export function documentedCauseQuantity(quantities, sourceFor, field) {
  const names = documentedCauseNames[field];
  if (!names) return NaN;
  let sum = 0;
  for (const quantity of quantities) {
    const source = sourceFor(quantity).filter((row) => row.prapare_order_status === '备单中');
    if (!source.length) return NaN;
    const flags = source.map((row) => names.includes(row.timeout_name));
    if (flags.some(Boolean) && !flags.every(Boolean)) return NaN;
    if (!flags.every(Boolean)) continue;
    if (quantity.adjusted_qty === null || !Number.isFinite(Number(quantity.adjusted_qty)))
      return NaN;
    sum += Number(quantity.adjusted_qty);
  }
  return sum;
}
export function documentedPendingWindows(quantities, sourceFor, today, now) {
  const day = Date.parse(today + 'T00:00:00+08:00');
  const limits = { now, day: day + 86400000 - 1, five: day + 6 * 86400000 - 1, all: Infinity };
  const output = {};
  for (const [name, limit] of Object.entries(limits)) {
    let demand = 0,
      known = 0,
      unknown = 0;
    const executions = new Set();
    let unknownCounts = false;
    for (const quantity of quantities) {
      const source = sourceFor(quantity).filter((row) => row.prapare_order_status === '备单中');
      if (!source.length) {
        unknown++;
        continue;
      }
      const deadlines = source.map((row) => shanghaiTime(row.lastbillingdate));
      if (
        name !== 'all' &&
        (!source.length ||
          deadlines.some((value) => value === null) ||
          (deadlines.some((value) => value <= limit) &&
            !deadlines.every((value) => value <= limit)))
      ) {
        unknown++;
        continue;
      }
      if (name !== 'all' && !deadlines.every((value) => value <= limit)) continue;
      if (quantity.raw_short_qty === null || !Number.isFinite(Number(quantity.raw_short_qty))) {
        unknown++;
        continue;
      }
      known++;
      demand += Number(quantity.raw_short_qty);
      if (Number(quantity.raw_short_qty) > 0) {
        const ids = new Set(source.map((row) => row.executeorderno));
        if (ids.size !== 1 || ids.has(null) || ids.has(undefined) || ids.has(''))
          unknownCounts = true;
        else for (const id of ids) executions.add(id);
      }
    }
    output[name] = {
      demand: unknown ? NaN : demand,
      knownDemand: demand,
      known,
      unknown,
      orders: unknown || unknownCounts ? NaN : executions.size,
      knownOrders: executions.size,
    };
  }
  return output;
}
