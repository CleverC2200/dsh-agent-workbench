import { createAgentQueries } from '../../business/shared/agent-query.ts';
import { unpackRowPackets } from '../../business/shared/row-packets.mjs';
import { workbenchPeriodPacketSize } from '../../business/inventory-orderworkbench/period-summary-contract.mjs';
import {
  drillCustomerColumns,
  drillCustomerKeys,
  drillChangeColumns,
  drillArrivalColumns,
  workbenchQueries,
} from '../../business/inventory-orderworkbench/queries.mjs';
import { normalizeWorkbenchBase } from '../../business/inventory-orderworkbench/base-scope.mjs';
import { defaultConfig, loadWorkbenchReport } from './report-source.js';
import { metricSpecs } from './metric-definitions.mjs';
import { metricSection, changeKinds } from './metric-sections.mjs';
import {
  dayOffset,
  computeWorkbenchMetrics,
  metricPeriodEnd,
  stockComponents,
} from './metric-model.mjs';
import { metricSnapshot } from './metric-components.mjs';
import {
  directorNames,
  directorMetricUsesBase,
  workbenchBaseIncluded,
} from './live-presentation.mjs';
import { metricLimits, metricTarget, workbenchMetricState } from './performance-rules.mjs';

export const drillMetrics = [
  '改单率',
  '作废率',
  '订单满足率',
  '准交率',
  '货龄（>60天库存占比）',
  '周转天数',
];
export const displayMetric = (name) =>
  name === drillMetrics[4] ? '60天以上货龄占比' : name === '周转天数' ? '可发货天数' : name;
export const isProduct = (metric) =>
  ['orders', 'ages', 'stock'].includes(metricSpecs[metric].section);
export const clean = (value) => String(value ?? '').trim();
const identity = (row, fields) => JSON.stringify(fields.map((field) => clean(row[field])));
const customerKey = (row) => identity(row, drillCustomerKeys);
export const geoKey = (row) => identity(row, ['province', 'region']);
const unique = (rows, key) => {
  const values = new Set(rows.map((row) => clean(row[key])).filter(Boolean));
  return values.size === 1 ? [...values][0] : '';
};
export const metricOrder = (metric) => (metricLimits[metric]?.direction === 'higher' ? 1 : -1);
const keysFor = (metric) => (isProduct(metric) ? ['sku'] : ['region', 'province', 'customer']);

export function drillFilter(scope) {
  const key = scope?.geographies?.size === 1 ? [...scope.geographies][0] : null;
  const [province, region] = key ? JSON.parse(key) : ['', ''];
  return {
    drill_base: normalizeWorkbenchBase(scope?.base ?? ''),
    drill_area: key !== null,
    drill_province: province,
    drill_region: region,
  };
}

async function customerRows(read, metric, values, filter, prefix) {
  const arrival = metric === '准交率';
  const name = arrival ? 'ontime' : metric === '改单率' ? 'amendment' : 'cancellation';
  const packets = await read('workbench.drill.' + name, { ...values, ...filter });
  const rows = unpackRowPackets(
    packets,
    [...prefix, ...(arrival ? drillArrivalColumns : drillChangeColumns)],
    [...prefix, ...(arrival ? drillArrivalColumns : drillCustomerKeys)],
    100000,
    workbenchPeriodPacketSize,
  );
  if (!arrival) return rows;
  return rows.map(({ ontime, invalid, ...fields }) => ({
    ...fields,
    invalid: Number(invalid),
    ontime: ontime === null || ontime === '' ? null : Number(ontime),
  }));
}

export async function readDrillSource(spec, metric, province, base, signal, options = {}) {
  const config = options.config ?? defaultConfig;
  const client = createAgentQueries(config, options.execute);
  const id = metricSpecs[metric].section;
  const filter = drillFilter(options.scope);
  const end = metricPeriodEnd(spec, metric);
  if (spec.start >= end) return [];
  const { year, previous } = options.comparisons ?? {};
  const batch = year && previous;
  const prefix = batch ? ['period_index'] : [];
  const values = {
    start: spec.start,
    end_exclusive: end,
    report_base: normalizeWorkbenchBase(base),
  };
  const read = async (queryId, params = values) => {
    if (batch && queryId !== 'workbench.drill.customers') {
      queryId += '.periods';
      params = {
        ...params,
        year_start: year.start,
        year_end: metricPeriodEnd(year, metric),
        previous_start: previous.start,
        previous_end: metricPeriodEnd(previous, metric),
      };
    }
    const result = await client.read(queryId, params, {
      signal,
      priority: 20,
      requiredColumns: config.queries[queryId].resultColumns,
    });
    signal.throwIfAborted();
    return result.rows;
  };
  if (isProduct(metric)) {
    const scoped = province && id === 'orders';
    const extra = scoped ? ['region', 'province'] : [];
    let params = values;
    if (id === 'ages' && !batch) {
      const dates = await read('workbench.agedate', {
        ...values,
        start: values.start.replaceAll('-', ''),
        end_exclusive: end.replaceAll('-', ''),
      });
      if (dates.length !== 1) throw Error('库存快照日期结果不完整');
      const day = dates[0].day;
      if (day == null) return [];
      if (!/^\d{8}$/.test(day)) throw Error('库存快照日期无效');
      const snapshot = day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6, 8);
      params = {
        report_base: values.report_base,
        start: day,
        snapshot,
        mapping_start: snapshot.slice(0, 7) + '-01',
        mapping_end: dayOffset(snapshot, 1),
      };
    }
    const packets = await read('workbench.drill.' + (scoped ? 'province' : id), {
      ...params,
      ...(scoped ? filter : { drill_base: filter.drill_base }),
    });
    const def = workbenchQueries[id];
    return unpackRowPackets(
      packets,
      [...prefix, ...def.columns, ...extra, ...(id === 'ages' ? ['name'] : []), 'material_group'],
      [...prefix, ...def.keys, ...extra],
      100000,
      workbenchPeriodPacketSize,
    );
  }
  const compact = options.scope && !(options.scope.director && id === 'ontime');
  const labelRead =
    options.labels === false ? null : read('workbench.drill.customers').catch(() => null);
  const report = compact
    ? null
    : await loadWorkbenchReport(spec.start, spec.end, signal, {
        config,
        execute: options.execute,
        base: values.report_base,
        singlePeriod: spec,
        sections: [id],
        metadata: false,
        summary: true,
        periodQueries: false,
        groupedChanges: true,
        groupDimensions: ['base', 'customer'],
        geographyOntime: true,
        changeKinds: changeKinds[metric] ? [changeKinds[metric]] : undefined,
      });
  const part = compact
    ? { status: 'ready', rows: await customerRows(read, metric, values, filter, prefix) }
    : metricSection(report.periods.month, id, metric);
  if (part?.status !== 'ready') throw Error(part?.code || '明细查询失败');
  if (!part.rows.length || options.labels === false) return part.rows;
  const labels = new Map();
  try {
    const packets = await labelRead;
    if (!packets) throw Error('CUSTOMER_LABELS_UNAVAILABLE');
    for (const r of unpackRowPackets(
      packets,
      drillCustomerColumns,
      drillCustomerKeys,
      100000,
      workbenchPeriodPacketSize,
    )) {
      const key = customerKey(r);
      labels.set(key, labels.has(key) ? null : r);
    }
  } catch {
    signal.throwIfAborted();
    return part.rows.map((row) => ({ ...row, labelsUnavailable: true }));
  }
  return part.rows.map((row) => {
    if (batch && row.period_index !== '0') return row;
    const label = labels.get(customerKey(row));
    return { ...row, name: label?.name, sales_group: label?.sales_group };
  });
}

export function splitDrillPeriods(rows) {
  const result = [[], [], []];
  for (const { period_index, ...row } of rows) {
    if (!/^[012]$/.test(period_index)) throw Error('INVALID_DRILL_PERIOD');
    result[Number(period_index)].push(row);
  }
  return result;
}

export function scopeRows(rows, period, metric, scope) {
  const { kind, base, item, director, geographies } = scope;
  const owners = new Map(),
    names = new Map();
  if (director && !directorMetricUsesBase(metric, director, base)) {
    const part = metricSection(period, 'directors');
    if (part?.status !== 'ready') throw Error('当前周期总监归属数据暂不可用');
    for (const r of part.rows) {
      const key = JSON.stringify([r.base, r.base === '郑州' ? r.sku : '']);
      if (!owners.has(key)) owners.set(key, []);
      owners.get(key).push(r);
    }
  }
  return rows.filter((r) => {
    if (base && normalizeWorkbenchBase(clean(r.base)) !== normalizeWorkbenchBase(base))
      return false;
    if (['base', 'director'].includes(kind) && !workbenchBaseIncluded(r.base)) return false;
    if (item && (clean(r.item) || '未映射') !== item) return false;
    if (geographies && !geographies.has(geoKey(r))) return false;
    if (!director || directorMetricUsesBase(metric, director, base)) return true;
    const key = JSON.stringify([r.base, r.base === '郑州' ? r.sku : '']);
    if (!names.has(key)) names.set(key, directorNames(owners, r));
    return names.get(key).includes(director);
  });
}

function snapshot(rows, metric, base, scope) {
  const id = metricSpecs[metric].section;
  const period = { sections: [{ id, status: 'ready', rows }] };
  period.metrics = computeWorkbenchMetrics(period, undefined, { turnoverScope: scope });
  const result = metricSnapshot(period, metric, { base, turnoverScope: scope });
  let { value, denominator, numerator, pending, late, sample, provisional } = result;
  if (id === 'stock' && numerator == null)
    numerator = stockComponents(rows, scope, { allowZeroDenominator: true })?.numerator ?? null;
  const amounts =
    id === 'orders'
      ? [
          denominator,
          Number.isFinite(denominator) && Number.isFinite(numerator)
            ? denominator - numerator
            : null,
        ]
      : id === 'ontime'
        ? [denominator, late, pending]
        : id === 'stock'
          ? [numerator]
          : [denominator, numerator];
  return {
    value,
    amounts,
    partial: Boolean(provisional || (sample && id !== 'ontime')),
    pending,
    reason: result.missingReason || result.coverageNote,
  };
}
export function scopeValue(rows, metric, scope) {
  return snapshot(
    rows,
    metric,
    scope.base || '',
    scope.kind === 'item' ? 'item' : scope.kind === 'province' ? 'national' : 'base',
  ).value;
}
export function groupDetails(rows, metric, scope, rank = false) {
  const fields = keysFor(metric),
    product = isProduct(metric);
  const rankFields = product ? ['sku'] : ['customer'];
  const buckets = new Map();
  for (const row of rows) {
    const key = identity(row, rank ? rankFields : ['base', ...fields]);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  const result = new Map();
  for (const [key, members] of buckets) {
    const row = members[0],
      base = clean(row.base),
      code = clean(product ? row.sku : row.customer);
    const name = unique(members, 'name');
    const subject = [name, code].filter(Boolean).join(' · ') || '编码待补全';
    const path = product
      ? [unique(members, 'category'), unique(members, 'material_group')]
      : [unique(members, 'region'), unique(members, 'province'), unique(members, 'sales_group')];
    const targetBase = rank ? scope.base || '' : base;
    const turnover = rank && scope.kind === 'item' ? 'item' : 'base';
    const current = snapshot(members, metric, targetBase, turnover);
    const target = metricTarget(metric, targetBase);
    const bound = metricLimits[metric]?.healthy ?? Number.parseFloat(target.match(/[\d.]+/)[0]);
    result.set(key, {
      key,
      rankKey: identity(row, rankFields),
      base,
      code,
      subject,
      path: path.map((v) => v || '待补全'),
      ...current,
      target,
      failed:
        Number.isFinite(current.value) &&
        workbenchMetricState(metric, current.value, targetBase) !== '健康',
      gap: Number.isFinite(current.value) ? current.value - bound : null,
    });
  }
  return result;
}
export function detailSeries(periodRows, metric, scope, rank = false) {
  const [current, previous, year] = periodRows.map((rows) =>
    groupDetails(rows, metric, scope, rank),
  );
  const compare = (row, other) =>
    Number.isFinite(row.value) && Number.isFinite(other?.value) ? row.value - other.value : null;
  return [...current.values()].map((row) => ({
    ...row,
    previous: compare(row, previous.get(row.key)),
    year: compare(row, year.get(row.key)),
    previousPartial: row.partial || previous.get(row.key)?.partial,
    yearPartial: row.partial || year.get(row.key)?.partial,
  }));
}
export const impactValue = (row) => row.amounts[1] ?? row.amounts[0];
export function topMisses(rows) {
  return rows
    .filter((r) => r.failed && r.code && !r.partial)
    .sort(
      (a, b) =>
        Math.abs(b.gap) - Math.abs(a.gap) ||
        impactValue(b) - impactValue(a) ||
        a.key.localeCompare(b.key, 'zh'),
    )
    .slice(0, 5);
}
