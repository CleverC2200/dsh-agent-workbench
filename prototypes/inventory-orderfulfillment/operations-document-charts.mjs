import { bucketOrderAges } from './operations-model.mjs';
export function documentedChartAxes(option) {
  if (!Array.isArray(option.yAxis) || option.yAxis.length < 2) return option;
  const axes = option.yAxis.map((axis, index) => {
    if (index === 0 || axis.axisLabel?.formatter !== '{value}%') return axis;
    const values = (option.series ?? [])
      .filter((series) => series.yAxisIndex === index)
      .flatMap((series) => series.data ?? [])
      .map((point) => (point && typeof point === 'object' ? point.value : point))
      .filter(Number.isFinite);
    return { ...axis, min: 0, max: Math.max(100, Math.ceil(Math.max(0, ...values) / 20) * 20) };
  });
  return {
    ...option,
    yAxis: axes,
    grid: {
      ...option.grid,
      containLabel: true,
      right: Math.max(Number(option.grid?.right) || 0, 50),
    },
    series: option.series?.map((series) =>
      series.markLine
        ? {
            ...series,
            markLine: {
              ...series.markLine,
              label: { ...series.markLine.label, position: 'insideEndTop' },
              data: series.markLine.data?.map((line) => ({
                ...line,
                label: { ...line.label, position: 'insideEndTop' },
              })),
            },
          }
        : series,
    ),
  };
}
export function documentedRateGroups(rows, field) {
  const keys = ['rate95', 'rate90_95', 'rate80_90', 'rate70_80', 'rateBelow70', 'unallocated'];
  const groups = new Map();
  for (const row of rows) {
    const label =
      typeof field === 'function'
        ? field(row)
        : field === 'date'
          ? row.date?.slice(0, 7)
          : row[field];
    if (!label) continue;
    if (!groups.has(label))
      groups.set(label, {
        label,
        known: 0,
        unknown: 0,
        counts: Object.fromEntries(keys.map((key) => [key, 0])),
        quantities: Object.fromEntries(keys.map((key) => [key, 0])),
      });
    const group = groups.get(label),
      quantity = row['合计']?.qty,
      allocated = row['合计']?.occupied;
    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      !Number.isFinite(allocated) ||
      allocated < 0
    ) {
      group.unknown++;
      continue;
    }
    const rate = allocated / quantity;
    const band =
      rate === 0
        ? 'unallocated'
        : rate >= 0.95
          ? 'rate95'
          : rate >= 0.9
            ? 'rate90_95'
            : rate >= 0.8
              ? 'rate80_90'
              : rate >= 0.7
                ? 'rate70_80'
                : 'rateBelow70';
    group.counts[band]++;
    group.quantities[band] += quantity;
    group.known++;
  }
  return [...groups.values()].filter((row) => row.known > 0).sort((a, b) => b.known - a.known);
}
export function documentedItemRateGroups(rows) {
  const keys = ['rate95', 'rate90_95', 'rate80_90', 'rate70_80', 'rateBelow70', 'unallocated'];
  return ['水饺', '汤圆', '馄饨', '面点', '预制食材', '火锅料', '休闲', '粽子']
    .map((item) => {
      const counts = Object.fromEntries(keys.map((key) => [key, 0]));
      let known = 0,
        unknown = 0;
      for (const row of rows) {
        const itemQuantity = row[item]?.qty;
        if (
          row.itemClassificationComplete !== true ||
          !Number.isFinite(itemQuantity) ||
          itemQuantity < 0
        ) {
          unknown++;
          continue;
        }
        if (itemQuantity === 0) continue;
        const quantity = row['合计']?.qty,
          occupied = row['合计']?.occupied;
        if (
          !Number.isFinite(quantity) ||
          quantity <= 0 ||
          !Number.isFinite(occupied) ||
          occupied < 0 ||
          itemQuantity > quantity + 1e-6
        ) {
          unknown++;
          continue;
        }
        const rate = occupied / quantity;
        const band =
          rate === 0
            ? 'unallocated'
            : rate >= 0.95
              ? 'rate95'
              : rate >= 0.9
                ? 'rate90_95'
                : rate >= 0.8
                  ? 'rate80_90'
                  : rate >= 0.7
                    ? 'rate70_80'
                    : 'rateBelow70';
        counts[band]++;
        known++;
      }
      return { item, known, unknown, counts };
    })
    .filter((row) => row.known > 0)
    .sort((a, b) => b.known - a.known);
}

export function documentedRegionalCausePie(rows, level, region, province) {
  const selected = rows.filter(
    (row) => (!region || row.region === region) && (level < 2 || row.province === province),
  );
  if (!selected.length) return null;
  const fields = ['lackFactor', 'salesFactor', 'ctrlOpen', 'normalOrder'];
  if (
    selected.some(
      (row) =>
        ![row.unopened, ...fields.map((key) => row[key])].every(
          (value) => Number.isFinite(value) && value >= 0,
        ),
    )
  )
    return null;
  const values = fields.map((key) => selected.reduce((sum, row) => sum + row[key], 0)),
    total = selected.reduce((sum, row) => sum + row.unopened, 0);
  return total > 0 && Math.abs(values.reduce((a, b) => a + b, 0) - total) < 1e-6 ? values : null;
}

export function documentedPendingAgeChart(rows, today) {
  const groups = bucketOrderAges(
    rows.map((row) => ({ created_at: row.date, need_billing_at: null, orders: 1 })),
    today,
  );
  const unknown = groups.find((row) => row.age_band === '创建时间未知')?.orders ?? 0;
  const known = rows.length - unknown;
  return {
    known,
    unknown,
    total: rows.length,
    values: ['0–2天', '3–5天', '6–9天', '10天及以上'].map((band) =>
      known ? (groups.find((row) => row.age_band === band)?.orders ?? 0) : NaN,
    ),
  };
}

export function documentedRegionalCauseUnits(rows, level, region, province) {
  const selected = rows.filter(
    (row) => (!region || row.region === region) && (level < 2 || row.province === province),
  );
  const field = level === 0 ? 'region' : level === 1 ? 'province' : 'salesGroup';
  const groups = new Map();
  for (const row of selected) {
    if (!row[field]) continue;
    if (!groups.has(row[field])) groups.set(row[field], []);
    groups.get(row[field]).push(row);
  }
  const sum = (items, key) =>
    items.every((row) => Number.isFinite(row[key]) && row[key] >= 0)
      ? items.reduce((total, row) => total + row[key], 0)
      : NaN;
  return [...groups]
    .map(([key, items]) => ({
      key,
      total: sum(items, 'unopened'),
      causes: Object.fromEntries(
        [
          ['缺货', 'lackFactor'],
          ['销售', 'salesFactor'],
          ['管控', 'ctrlOpen'],
          ['正常', 'normalOrder'],
        ].map(([label, field]) => [label, sum(items, field)]),
      ),
    }))
    .filter(
      (row) =>
        Number.isFinite(row.total) &&
        row.total > 0 &&
        Object.values(row.causes).every(Number.isFinite) &&
        Math.abs(Object.values(row.causes).reduce((a, b) => a + b, 0) - row.total) < 1e-6,
    )
    .sort((a, b) => b.total - a.total)
    .slice(0, level === 2 ? 12 : 10);
}

export function documentedProgressSeries(labels, series, data) {
  const fields = {
    下单量: ['orderTotal', 'orderedKnown', 'orderCovered', 'orderSourceRows'],
    开单量: ['natOpen', 'natOpenKnown', 'documentedOpeningCoverage'],
    发货量: ['natShip', 'natShipKnown', 'documentedShipmentCoverage'],
    未到交期未开: ['notDue', 'notDueKnown', 'deadlineCoverage'],
    超期未开: ['overdue', 'overdueKnown', 'deadlineCoverage'],
    待发货量: ['pendingShip', 'pendingShipKnown', 'pendingShipCovered', 'pendingShipSourceRows'],
  };
  const bases = new Map((data.baseProgress ?? []).map((row) => [row.base, row]));
  const overall = bases.get('合计');
  return series.map((item) => {
    const mapping = fields[item.name];
    if (!mapping) {
      if (item.name !== '发货进度' || !Number.isFinite(overall?.natShipShould)) return item;
      const target = Number((overall.natShipShould * 100).toFixed(1));
      return {
        ...item,
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            {
              yAxis: target,
              label: { formatter: '应达' + target + '%' },
              lineStyle: { type: 'dashed' },
            },
          ],
        },
      };
    }
    return {
      ...item,
      data: item.data.map((value, index) => {
        const row = bases.get(labels[index]);
        if (!row || Number.isFinite(row[mapping[0]]) || !Number.isFinite(row[mapping[1]]))
          return value;
        const coverage = row[mapping[2]];
        const known = typeof coverage === 'object' ? coverage?.known : coverage;
        const total =
          typeof coverage === 'object' ? (coverage?.groups ?? coverage?.total) : row[mapping[3]];
        return {
          value: Math.round(row[mapping[1]]),
          sourceScope: '已知小计；覆盖 ' + (known ?? '—') + '/' + (total ?? '—') + ' 组',
        };
      }),
    };
  });
}

export function documentedAchievementSeries(labels, series, data) {
  const fields = {
    报单达成率: ['natOrderProg', 'natOrderShould'],
    开单达成率: ['natOpenProg', 'natOpenShould'],
    发货达成率: ['natShipProg', 'natShipShould'],
  };
  const bases = new Map((data.baseProgress ?? []).map((row) => [row.base, row]));
  return series.map((item) => ({
    ...item,
    data: labels.map((label) => {
      const row = bases.get(label),
        mapping = fields[item.name];
      if (!row || !mapping) return NaN;
      const actual = row[mapping[0]],
        expected = row[mapping[1]];
      return Number.isFinite(actual) && Number.isFinite(expected) && expected > 0
        ? Number(((100 * actual) / expected).toFixed(1))
        : NaN;
    }),
  }));
}
