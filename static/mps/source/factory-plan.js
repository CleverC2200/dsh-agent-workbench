import {
  externalDemandGroups,
  externalDemandSheets,
  monthlyExternal,
  oemLabel,
} from './external-demand.js';
const productKey = (r) => JSON.stringify([r.month, r.base, r.code]);
const resourceKey = (r) => JSON.stringify([r.month, r.base, r.resourceId]);
const valid = (v) => Number.isFinite(v) && v >= 0;
const close = (x, y) => Math.abs(x - y) < 1e-7 * Math.max(1, x, y);
const value = (r) =>
  valid(r.mainPlan) && !(r.mainPlan === 0 && r.planMissing?.length) ? r.mainPlan : null;
const missing = '待补';

function add(target, amount) {
  if (amount === null) target.missing++;
  else target.total = (target.total ?? 0) + amount;
}

export function factoryPlan(all, selected, report, master) {
  const sources = new Map(master?.items.map((item) => [item.code, item]));
  const produced = new Set(
    all.filter((r) => r.month === master?.month && r.mainPlan > 0).map((r) => r.code),
  );
  const review = [];
  const byMonth = monthlyExternal(report, all);
  const externalGroups = externalDemandGroups(report, {}, selected);
  const oemRows = new Map(
    externalGroups
      .filter((g) => g.label === oemLabel || g.label === '来源待核')
      .flatMap((group) =>
        group.items.map((item) => [
          JSON.stringify([item.月份, item.需求基地, item.产品编码]),
          item,
        ]),
      ),
  );
  const external = new Map();
  const internal = new Map();
  const national = new Map();
  const lines = Map.groupBy(report?.lines ?? [], resourceKey);
  const segments = Map.groupBy(report?.tunnelSeries ?? [], resourceKey);
  const splits = Map.groupBy(report?.allocations ?? [], productKey);
  const matched = new Set();
  const detail = new Map();
  const assignedDetail = new Map();
  const visible = new Set(selected);
  const byProduct = Map.groupBy(all, productKey);
  const used = new Set();
  for (const r of all) {
    const summary = national.get(r.month) ?? { month: r.month, total: null, missing: 0 };
    national.set(r.month, summary);
    const k = productKey(r);
    const unique = byProduct.get(k).length === 1;
    const source = r.month === master?.month && sources.get(r.code);
    let factory;
    if (source) {
      const oemRow =
        source.kind === 'OEM' && unique && source.bases.includes(r.base) ? oemRows.get(k) : null;
      const issue =
        (oemRow ? oemRow.说明 : source.issue) ||
        (produced.has(r.code)
          ? '已有内部排产，代工拆分待补'
          : !source.bases.includes(r.base)
            ? '当月需求基地未匹配'
            : !unique
              ? '需求记录重复'
              : '');
      if (!issue) factory = source.factory;
      if (visible.has(r))
        review.push({
          month: r.month,
          base: r.base,
          code: r.code,
          kind: source.kind,
          oemRow,
          demand: unique && valid(r.demand) ? r.demand : null,
          issue: issue || (!valid(r.demand) ? '第三步需求待补' : ''),
        });
    }
    const quantity = factory ? (valid(r.demand) ? r.demand : null) : unique ? value(r) : null;
    const totals = factory ? external : internal;
    if (quantity !== null) totals.set(r.month, (totals.get(r.month) ?? 0) + quantity);
    add(summary, quantity);
    const allocations = factory ? [] : (splits.get(k) ?? []);
    const complete =
      quantity !== null &&
      allocations.length > 0 &&
      allocations.every((a) => valid(a.quantity)) &&
      close(
        allocations.reduce((n, a) => n + a.quantity, 0),
        quantity,
      );
    if (complete) matched.add(k);
    if (!visible.has(r)) continue;
    for (const a of allocations) used.add(resourceKey(a));
    for (const allocation of complete ? allocations : [null]) {
      const resources = allocation ? lines.get(resourceKey(allocation)) : null;
      const unit = factory || (resources?.length === 1 && resources[0].workshop) || missing;
      const base = factory ? source.kind : r.base;
      const key = JSON.stringify([r.month, base, unit, r.category, r.series]);
      const item = detail.get(key) ?? {
        month: r.month,
        base,
        factory: unit,
        category: r.category || missing,
        series: r.series || missing,
        total: null,
        missing: 0,
      };
      add(item, allocation ? allocation.quantity : quantity);
      detail.set(key, item);
      if (allocation) assignedDetail.set(allocation, item);
    }
  }
  const assigned = Map.groupBy(report?.allocations ?? [], resourceKey);
  const capacity = [];
  const physical = Map.groupBy(report?.lines ?? [], (x) =>
    JSON.stringify([x.month, x.base, x.workshop, x.tunnel]),
  );
  for (const id of used) {
    const resources = lines.get(id);
    if (resources?.length !== 1) continue;
    const { month, base, workshop, tunnel, resourceId, days } = resources[0];
    const parts = segments.get(id) ?? [];
    const data = assigned.get(id);
    const scheduled = data.every((x) => matched.has(productKey(x)))
      ? data.reduce((sum, x) => sum + x.quantity, 0)
      : null;
    const unique =
      workshop &&
      tunnel &&
      physical.get(JSON.stringify([month, base, workshop, tunnel])).length === 1;
    const daysKnown =
      unique &&
      valid(days) &&
      parts.length &&
      new Set(parts.map((p) => p.series)).size === parts.length &&
      parts.every((p) => valid(p.days)) &&
      parts.reduce((n, p) => n + p.days, 0) <= days + 1e-8;
    const pieces =
      daysKnown && parts.every((p) => valid(p.dailyPieces))
        ? parts.reduce((n, p) => n + p.days * p.dailyPieces, 0)
        : null;
    if (daysKnown && scheduled !== null) {
      const byCode = Map.groupBy(
        parts.flatMap((part) => (part.products ?? []).map((p) => ({ code: p.code, part }))),
        (p) => p.code,
      );
      const groups = Map.groupBy(data, (a) => {
        const matches = byCode.get(a.code);
        return matches?.length === 1 ? matches[0].part : null;
      });
      if (!groups.has(null)) {
        for (const [part, allocations] of groups) {
          const owners = new Set(allocations.map((a) => assignedDetail.get(a)));
          const [owner] = owners;
          if (!owner || owners.size !== 1) continue;
          owner.segments ??= [];
          owner.segments.push({
            resource: id,
            days: part.days,
            daily: part.dailyPieces,
            planned: allocations.reduce((n, a) => n + a.quantity, 0),
          });
        }
      }
    }
    capacity.push({
      month,
      base,
      workshop,
      tunnel,
      resourceId,
      days,
      scheduled,
      pieces,
      margin: pieces !== null && scheduled !== null ? pieces - scheduled : null,
    });
  }
  return {
    byMonth,
    externalGroups,
    national: [...national.values()],
    detail: [...detail.values()],
    capacity,
    internal,
    external,
    review,
    master,
  };
}

function seriesCapacity(row) {
  const parts = row.segments ?? [];
  const complete =
    parts.length &&
    !row.incompleteDays &&
    !row.missing &&
    row.total !== null &&
    close(
      parts.reduce((n, p) => n + p.planned, 0),
      row.total,
    );
  const days =
    complete && new Set(parts.map((p) => p.resource)).size === 1 && parts.every((p) => p.days > 0)
      ? parts.reduce((n, p) => n + p.days, 0)
      : null;
  const daily = days ? row.total / days : missing;
  const single = complete && parts.length === 1 ? parts[0] : null;
  return {
    '每周计划（件）': row.total === null || row.missing ? missing : row.total / 4,
    生产天数: days ?? single?.days ?? missing,
    日均计划: daily,
    第一周日均计划: daily,
    第二周日均计划: daily,
    第三周日均计划: daily,
    第四周日均计划: daily,
    '现有日产能（件）': valid(single?.daily) ? single.daily : missing,
    '月产能弹性（件）':
      complete && parts.every((p) => valid(p.daily))
        ? parts.reduce((n, p) => n + p.daily * p.days, 0) - row.total
        : missing,
  };
}

export function factorySheets({
  national,
  detail,
  capacity,
  internal,
  external,
  review,
  master,
  byMonth,
  externalGroups,
}) {
  const oemFields = (month) => {
    const oem = byMonth.get(month)?.find((group) => group.label === oemLabel);
    return {
      'OEM 需求（件）': oem?.pieces.value ?? missing,
      'OEM 需求（吨）': oem?.tons.value ?? missing,
      '转OEM净需求（件）': oem?.net.value ?? missing,
      '转OEM净需求（吨）': oem?.netTons.value ?? missing,
      'OEM 状态': oem?.status || missing,
    };
  };
  const subtotal = new Map();
  for (const item of detail) {
    for (const factory of [item.factory, null]) {
      const key = JSON.stringify([item.month, item.base, factory]);
      const row = subtotal.get(key) ?? {
        month: item.month,
        base: item.base,
        factory,
        total: null,
        missing: 0,
      };
      if (item.total !== null) add(row, item.total);
      row.missing += item.missing;
      if (item.segments) (row.segments ??= []).push(...item.segments);
      else row.incompleteDays = true;
      subtotal.set(key, row);
    }
  }
  return [
    [
      '全国计划总量',
      national.map((x) => ({
        评估月: x.month,
        '已知计划（件）': x.total ?? missing,
        '内部实际排产（件）': internal.get(x.month) ?? missing,
        'ODM 试算（件）': external.get(x.month) ?? missing,
        ...oemFields(x.month),
        待补记录: x.missing,
        代工依据:
          x.month === master?.month
            ? '调拨快照 ' + (master.period || missing)
            : '当月主数据待补，更新后复算',
      })),
    ],
    [
      '分厂计划明细',
      detail.map((x) => ({
        月份: x.month,
        生产基地: x.base,
        分厂: x.factory,
        大类: x.category,
        产品系列: x.series,
        '月计划（件）': x.total ?? missing,
        待补记录: x.missing,
        ...seriesCapacity(x),
      })),
    ],
    [
      '分厂与基地小计',
      [...subtotal.values()].map((x) => ({
        月份: x.month,
        生产基地: x.base,
        分厂: x.factory ?? '基地合计',
        '月计划（件）': x.total ?? missing,
        待补记录: x.missing,
        ...seriesCapacity(x),
      })),
    ],
    [
      '代工需求核对',
      review.map((x) => ({
        月份: x.month,
        需求基地: x.base,
        产品编码: x.code,
        类型: x.kind,
        '第三步需求（件）': x.demand ?? missing,
        '转OEM净需求（件）': x.oemRow?.转OEM净需求件数 ?? missing,
        '转OEM净需求（吨）': x.oemRow?.转OEM净需求吨数 ?? missing,
        计入代工: x.issue ? '否' : '是',
        核对结果: x.issue || '当月 ODM 与产线匹配',
      })),
    ],
    ...externalDemandSheets(externalGroups).map((sheet) => [sheet.name, sheet.rows]),
    [
      '设备产能参考',
      capacity.map((x) => ({
        月份: x.month,
        生产基地: x.base,
        分厂: x.workshop || missing,
        隧道: x.tunnel || missing,
        隧道可用天数: x.days ?? missing,
        '月产能（件）': x.pieces ?? missing,
        '隧道月计划（件）': x.scheduled ?? missing,
        '月产能弹性（件）': x.margin ?? missing,
      })),
    ],
  ]
    .filter(([, rows]) => rows.length)
    .map(([name, rows]) => ({ name, columns: Object.keys(rows[0]), rows }));
}
