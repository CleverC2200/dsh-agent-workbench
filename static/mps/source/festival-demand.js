import { canonicalBaseName } from './relations.js';
import { createSourceProductMatcher, sourceProductMappings } from './source-projections.js';
import { isBusinessDate } from './business-date.js';

const monthLabel = (value) => {
  const match = typeof value === 'string' && /^(\d{4})-?(0[1-9]|1[0-2])$/.exec(value);
  return match ? `${match[1]}-${match[2]}` : null;
};
const monthOffset = (month, amount) => {
  const start = new Date(month + '-01T00:00:00Z');
  start.setUTCMonth(start.getUTCMonth() + amount);
  return start.toISOString().slice(0, 7);
};
const anchorId = (name, date) => JSON.stringify([name, date]);
const windowKey = ({ start, end }) => JSON.stringify([start, end]);
const monthsFor = (month) => Array.from({ length: 8 }, (_, index) => monthOffset(month, index - 4));
const groupKey = (month, base, category) => JSON.stringify([month, base, category]);
const number = (value) =>
  value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : null;
export const festivalOptionValue = (option) => anchorId(option.name, option.date);

export function festivalMapping(month, basis, rows) {
  const months = monthsFor(month);
  const anchors = new Map();
  for (const row of rows) {
    const mother = monthLabel(row.mother_month);
    const comparison = monthLabel(row.comparison_month);
    const date = row.mother_festival_date;
    const name = typeof row.festival_name === 'string' ? row.festival_name.trim() : '';
    const year = Number(row.festival_year);
    if (
      !months.includes(mother) ||
      !comparison ||
      comparison !== monthLabel(row.stat_month) ||
      !name ||
      !isBusinessDate(date) ||
      !isBusinessDate(row.festival_date) ||
      !isBusinessDate(row.actual_start_date) ||
      !isBusinessDate(row.actual_end_date) ||
      row.actual_start_date > row.actual_end_date ||
      year !== Number(row.festival_date.slice(0, 4))
    )
      continue;
    const difference = Number(date.slice(0, 4)) - year;
    if (difference < 0 || difference > 3 || (!difference && mother >= month)) continue;
    const id = anchorId(name, date);
    if (!anchors.has(id)) anchors.set(id, { name, date, rows: [] });
    anchors.get(id).rows.push({
      mother,
      comparison,
      year,
      difference,
      month: monthOffset(mother, -12 * difference),
      base: canonicalBaseName(row.belong_base ?? ''),
      category: row.dimension_value,
      start: row.actual_start_date,
      end: row.actual_end_date,
    });
  }
  const options = [...anchors.values()]
    .map(({ name, date }) => ({ name, date }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const selected =
    anchors.get(festivalOptionValue(basis)) ??
    (options.length === 1 ? [...anchors.values()][0] : null);
  return { months, options, selected };
}

export function demandBasisLabel(festival, month, category) {
  if (!festival) return '自然月';
  if (['loading', 'choose', 'failed'].includes(festival.status)) return '节日推算待就绪';
  const groups = (festival.coverage ?? []).filter(
    (row) => row.month === month && (!category || row.category === category),
  );
  if (!groups.some((row) => row.used)) return '自然月补齐';
  return groups.some((row) => row.fallback)
    ? `${festival.selected.name} + 自然月补齐`
    : festival.selected.name;
}

export function festivalDemandBasis(draft, calendarHistory) {
  if (!draft.festivalBasis) return { history: calendarHistory };
  const read = draft.festivalHistoryRead;
  const preview = { options: [], selected: null, months: [], windows: [], periods: [] };
  if (read?.month !== draft.month || read.status === 'loading')
    return { history: [], festival: { ...preview, status: 'loading' } };
  if (read.status !== 'ready')
    return {
      history: calendarHistory,
      festival: {
        ...preview,
        status: 'fallback',
        readError: read.error,
        fallbackReason: read.error,
        naturalMonths: monthsFor(draft.month).slice(4),
        actualNaturalMonths: monthsFor(draft.month).slice(0, 4),
      },
    };
  const { months, options, selected } = festivalMapping(
    draft.month,
    draft.festivalBasis,
    read.rows,
  );
  if (options.length && !selected)
    return { history: [], festival: { ...preview, status: 'choose', options } };
  const products = sourceProductMappings(draft.products, draft.productRaw);
  const match = createSourceProductMatcher(products);
  const bases = [
    ...new Map(
      products.map((row) => [
        groupKey('', canonicalBaseName(row['基地']), row['大类']),
        { base: canonicalBaseName(row['基地']), category: row['大类'] },
      ]),
    ).values(),
  ].filter((row) => row.base && row.base !== '全国' && row.category);
  const mapping = Map.groupBy(selected?.rows ?? [], (row) =>
    groupKey(row.month, row.base, row.category),
  );
  const reads = new Map((read.windows ?? []).map((row) => [windowKey(row), row]));
  const quantities = new Map();
  const reasons = new Set();
  const unavailable = new Set();
  const projected = new Map();
  for (const mother of months)
    for (const { base, category } of bases) {
      const keys = [];
      for (let year = 1; year <= 3; year++)
        keys.push(groupKey(monthOffset(mother, -12 * year), base, category));
      if (mother < draft.month) keys.push(groupKey(mother, base, category));
      for (const key of keys) {
        projected.set(key, { mother, base, category });
        const maps = mapping.get(key) ?? [];
        const unique = [...new Map(maps.map((row) => [windowKey(row), row])).values()];
        if (unique.length > 1) {
          unavailable.add(groupKey(mother, '', category));
          reasons.add('同一大类月份的节日日期区间冲突');
        }
        if (unique.length !== 1) continue;
        const window = reads.get(windowKey(unique[0]));
        if (!window || window.error) {
          unavailable.add(groupKey(mother, '', category));
          reasons.add(window?.error || '缺可追溯的基地SKU明细');
          continue;
        }
        if (
          window.rows.some(
            (row) => !row['基地'] || !row['产品编码'] || number(row['数量']) === null,
          )
        ) {
          unavailable.add(groupKey(mother, '', category));
          reasons.add('节日区间发货缺基地、SKU或数量，无法核清覆盖范围');
          continue;
        }
        const scoped = window.rows.filter(
          (row) =>
            canonicalBaseName(row['基地']) === base &&
            match(row['产品编码'], base).category === category,
        );
        quantities.set(key, {
          quantity: scoped.reduce((sum, row) => sum + Number(row['数量']), 0),
          window: unique[0],
        });
      }
    }
  for (const [key, { mother, category }] of projected)
    if (unavailable.has(groupKey(mother, '', category))) quantities.delete(key);
  const calendar = new Map(
    calendarHistory.map((row) => [groupKey(row['月份'], row['基地'], row['维度值']), row]),
  );
  const quantityAt = (month, base, category) =>
    quantities.get(groupKey(month, base, category))?.quantity ??
    number(calendar.get(groupKey(month, base, category))?.['月发货数量']);
  const history = calendarHistory.map((row) => {
    const replacement = quantities.get(groupKey(row['月份'], row['基地'], row['维度值']));
    if (!replacement) return row;
    return {
      ...row,
      月发货数量: replacement.quantity,
      上月发货数量: quantityAt(monthOffset(row['月份'], -1), row['基地'], row['维度值']),
      上年同期发货数量: quantityAt(monthOffset(row['月份'], -12), row['基地'], row['维度值']),
      对照月份: replacement.window.comparison,
      实际开始日期: replacement.window.start,
      实际结束日期: replacement.window.end,
      推算口径: selected.name,
      粒度状态: '唯一',
    };
  });
  const coverage = months.flatMap((month) =>
    [...new Set(bases.map((row) => row.category))].map((category) => {
      const expected = [...projected].filter(
        ([, row]) => row.mother === month && row.category === category,
      );
      const used = expected.filter(([key]) => quantities.has(key));
      return { month, category, used: used.length > 0, fallback: used.length < expected.length };
    }),
  );
  const actual = new Map();
  for (const period of draft.sourceChecks?.periods ?? []) {
    if (period.history.error || period.history.metadata?.partial) continue;
    for (const category of new Set(bases.map((row) => row.category))) {
      const targets = bases.filter((row) => row.category === category);
      if (!targets.some(({ base }) => quantities.has(groupKey(period.month, base, category))))
        continue;
      const rows = period.history.rows;
      if (rows.some((row) => !row['基地'] || !row['产品编码'] || number(row['数量']) === null))
        continue;
      const values = targets.map(
        ({ base }) =>
          quantities.get(groupKey(period.month, base, category))?.quantity ??
          rows
            .filter(
              (row) =>
                canonicalBaseName(row['基地']) === base &&
                match(row['产品编码'], base).category === category,
            )
            .reduce((sum, row) => sum + Number(row['数量']), 0),
      );
      actual.set(
        JSON.stringify([period.month, category]),
        values.reduce((sum, value) => sum + value, 0),
      );
    }
  }
  const periods = coverage
    .filter((row) => row.used)
    .map(({ month, category }) => ({ month, category }));
  const covered = [...new Set(periods.map((row) => row.month))];
  return {
    history,
    actual,
    festival: {
      options,
      selected: selected && { name: selected.name, date: selected.date },
      status: periods.length ? 'ready' : read.rows.length ? 'fallback' : 'outside',
      months: covered,
      periods,
      coverage,
      naturalMonths: months.slice(4).filter((month) => !covered.includes(month)),
      actualNaturalMonths: months.slice(0, 4).filter((month) => !covered.includes(month)),
      fallbackReason:
        [...reasons].join('；') || '节日来源缺可追溯的基地SKU明细，无法确定产品范围归属',
      windows: [
        ...new Map(
          (selected?.rows ?? [])
            .filter((row) => quantities.has(groupKey(row.month, row.base, row.category)))
            .map((row) => [
              JSON.stringify(row),
              {
                month: row.mother,
                comparison: row.comparison,
                year: row.year,
                start: row.start,
                end: row.end,
              },
            ]),
        ).values(),
      ],
    },
  };
}
