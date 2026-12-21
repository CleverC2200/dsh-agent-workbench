import { mergeCancellationPartitions } from './change-partitions.mjs';
import { changesSection } from './metric-sections.mjs';
import { orderMetricGroups } from './metric-groups.mjs';
import { readWithTransientRetry } from './query-retry.mjs';
import { applyPeriodAttributions, collectDirectorMembers } from './period-attributions.mjs';
import { createAgentQueries } from '../../business/shared/agent-query.ts';
import { workbenchQueries } from '../../business/inventory-orderworkbench/queries.mjs';
import { normalizeWorkbenchBase } from '../../business/inventory-orderworkbench/base-scope.mjs';
import { decodeScalarArray, unpackRowPackets } from '../../business/shared/row-packets.mjs';
import {
  provinceColumns,
  provinceKeys,
  provinceMonths,
  workbenchPeriodPacketSize,
  workbenchDirectorPeriodColumns,
} from '../../business/inventory-orderworkbench/period-summary-contract.mjs';
import {
  computeWorkbenchMetrics,
  dayOffset,
  reportPeriods,
  metricCalculationVersion,
} from './metric-model.mjs';

export const defaultConfig =
  typeof ORDER_WORKBENCH_APS_CONFIG === 'undefined' ? null : ORDER_WORKBENCH_APS_CONFIG;
const numbers = new Set([
  'demand',
  'shortage',
  'sample_demand',
  'sample_shortage',
  'sample_records',
  'change_observations',
  'sample_numerator',
  'sample_denominator',
  'records',
  'invalid',
  'ontime',
  'judged',
  'unjudged',
  'invalid_judgment',
  'numerator',
  'denominator',
  'source_rows',
  'available',
  'inventory',
  'aged',
  'sales_plan',
  'transfer_plan',
  'daily_demand',
  'missing_ship_date',
  'unmatched_order',
  'missing_trace',
  'missing_ship_time',
  'stock_qty',
  'aged_qty',
  'excluded',
  'names',
  'items',
]);

export function decodeWorkbenchTuple(value, count) {
  const bytes = new TextEncoder().encode(String(value)),
    tuple = [];
  let cursor = 0;
  for (let field = 0; field < count; field++) {
    const colon = bytes.indexOf(58, cursor);
    const raw = new TextDecoder().decode(bytes.slice(cursor, colon));
    if (colon < cursor || !/^\d+$/.test(raw) || Number(raw) > bytes.length - colon - 1) return null;
    const length = Number(raw);
    tuple.push(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.slice(colon + 1, colon + 1 + length)),
    );
    cursor = colon + 1 + length;
  }
  return cursor === bytes.length ? tuple : null;
}
export async function loadWorkbenchReport(start, end, signal, options = {}) {
  const config = options.config ?? defaultConfig;
  if (!config) throw Error('ORDER_METRIC_CONFIG_REQUIRED');
  const client = createAgentQueries(config, options.execute);
  const specs = options.singlePeriod
    ? { selected: 'month', month: options.singlePeriod }
    : reportPeriods(start, end, options.now);
  const primaryNames = ['month', 'week'].filter((name) => specs[name]);
  const sectionIds = options.sections ?? [
    'orders',
    'ontime',
    'changes',
    'stock',
    'ages',
    'directors',
  ];
  const base = normalizeWorkbenchBase(options.base ?? '');
  const turnoverScope = options.turnoverScope ?? (base ? 'base' : 'national');
  const calculate = (period) => computeWorkbenchMetrics(period, undefined, { turnoverScope });
  const restoredPeriod = (spec) =>
    options.summary &&
    (options.seedFacts ?? [])
      .flatMap((facts) =>
        facts.metricCalculationVersion === metricCalculationVersion &&
        facts.sqlSummary === true &&
        facts.attributionVersion === 2 &&
        (facts.base ?? '') === base
          ? Object.values(facts.periods ?? {})
          : [],
      )
      .find(
        (period) =>
          period.start === spec.start &&
          period.end === spec.end &&
          period.kind === spec.kind &&
          (period.inventoryEnd ?? period.end) === (spec.inventoryEnd ?? spec.end),
      );
  const ontimeWindows = Object.entries(specs)
    .filter(([name]) => name !== 'selected')
    .map(([, spec]) => ({
      ...spec,
      enabled:
        spec.start < spec.end &&
        !restoredPeriod(spec)?.sections?.some(
          (part) => part.id === 'ontime' && part.status === 'ready',
        ),
    }));
  let ontimePeriods;
  const periodWindows = Object.entries(specs)
    .filter(([name]) => name !== 'selected')
    .map(([, spec]) => spec);
  const needs = (spec, id) =>
    spec.start < (['stock', 'ages'].includes(id) ? spec.inventoryEnd ?? spec.end : spec.end) &&
    !restoredPeriod(spec)?.sections?.some(
      (part) =>
        part.id === id && part.status === 'ready' && !Object.keys(part.metricFailures ?? {}).length,
    );
  const periodParameters = (id) => {
    const first = periodWindows.find((spec) => needs(spec, id)) ?? specs.month;
    const values = {
      start: first.start,
      end_exclusive: first.end,
      period_start: first.start,
      period_end: first.end,
      owner_start: first.start,
      owner_end: first.end,
      report_base: base,
      page_size: 200,
      offset: 0,
    };
    for (const [index, spec] of periodWindows.entries()) {
      values[`period_${index}_start`] = spec.start;
      values[`period_${index}_end`] = spec.end;
      values[`period_${index}_inventory_end`] = spec.inventoryEnd ?? spec.end;
      values[`period_${index}_director_start`] = dayOffset(spec.end, -1).slice(0, 7) + '-01';
      values[`period_${index}_enabled`] =
        id === 'snapshots' ? needs(spec, 'stock') || needs(spec, 'ages') : needs(spec, id);
      for (const suffix of ['stock_date', 'age_day', 'age_date', 'mapping_start', 'mapping_end'])
        values[`period_${index}_${suffix}`] = null;
    }
    return values;
  };
  let snapshots;
  const readSnapshots = (priority) =>
    (snapshots ??= client
      .read('workbench.period-snapshots', periodParameters('snapshots'), {
        signal,
        priority,
        requiredColumns: periodWindows.flatMap((_, index) => ['stock_' + index, 'age_' + index]),
      })
      .then((result) => {
        if (result.rows.length !== 1)
          throw Object.assign(Error('库存快照结果不完整'), {
            code: 'INVALID_SNAPSHOT',
          });
        for (const [key, value] of Object.entries(result.rows[0]))
          if (
            (key.startsWith('stock_') && value !== null && !/^\d{4}-\d{2}-\d{2}$/.test(value)) ||
            (key.startsWith('age_') && value !== null && !/^\d{8}$/.test(value))
          )
            throw Object.assign(Error('库存快照日期无效'), {
              code: 'INVALID_SNAPSHOT',
            });
        return result.rows[0];
      }));
  const periodReads = new Map();
  const readPeriodSummary = async (name, values, priority) => {
    if (!periodReads.has(name))
      periodReads.set(
        name,
        (async () => {
          const sourceName = name.startsWith('changes.') ? 'changes' : name;
          const parameters = periodParameters(sourceName);
          if (['stock', 'ages'].includes(name)) {
            const days = await readSnapshots(priority);
            for (let index = 0; index < periodWindows.length; index++) {
              const day = days['age_' + index];
              const iso = day ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` : null;
              parameters[`period_${index}_stock_date`] = days['stock_' + index];
              parameters[`period_${index}_age_day`] = day;
              parameters[`period_${index}_age_date`] = iso;
              parameters[`period_${index}_mapping_start`] = iso ? iso.slice(0, 7) + '-01' : null;
              parameters[`period_${index}_mapping_end`] = iso ? dayOffset(iso, 1) : null;
            }
          }
          const loadPackets = (queryId) =>
            (name.startsWith('changes.') ? readWithTransientRetry : (read) => read())(
              () =>
                client.readAll(queryId, parameters, {
                  signal,
                  priority,
                  singlePageFirst: true,
                  keyFields: name === 'orders' ? ['section_id', 'packet_index'] : ['packet_index'],
                  requiredColumns: [
                    ...(name === 'orders' ? ['section_id'] : []),
                    'packet_index',
                    'packet_count',
                    'packet_scope_total',
                    'packet_rows',
                  ],
                }),
              signal,
            );
          if (
            name === 'changes.cancellation' &&
            config.queries['workbench.changes.cancellation.partition0.periods.summary']
          ) {
            const results = await Promise.all(
              [0, 1].map((partition) =>
                loadPackets(`workbench.${name}.partition${partition}.periods.summary`),
              ),
            );
            if (results[0].configVersion !== results[1].configVersion)
              throw Error('QUERY_CONFIG_CHANGED');
            const columns = ['period_index', ...config.queries['workbench.changes'].resultColumns];
            const partitions = results.map((result) =>
              unpackRowPackets(
                result.rows,
                columns,
                ['period_index', ...workbenchQueries.changes.keys],
                100000,
                workbenchPeriodPacketSize,
              ),
            );
            return {
              ...results[0],
              directors: [],
              rows: mergeCancellationPartitions(partitions),
            };
          }
          const result = await loadPackets(`workbench.${name}.periods.summary`);
          if (
            name === 'orders' &&
            result.rows.some((row) => ![0, 1].includes(Number(row.section_id)))
          )
            throw Object.assign(Error('指标与归属分组不完整'), {
              code: 'INVALID_PERIOD_PACKETS',
            });
          const directors =
            name === 'orders'
              ? unpackRowPackets(
                  result.rows.filter((row) => Number(row.section_id) === 1),
                  workbenchDirectorPeriodColumns,
                  ['period_index', 'base', 'sku', 'director_value', 'item_value'],
                  100000,
                  workbenchPeriodPacketSize,
                )
              : [];
          return {
            ...result,
            directors,
            rows: unpackRowPackets(
              name === 'orders'
                ? result.rows.filter((row) => Number(row.section_id) === 0)
                : result.rows,
              [
                'period_index',
                ...config.queries[
                  name.startsWith('changes') ? 'workbench.changes' : `workbench.${name}.summary`
                ].resultColumns,
              ],
              name.startsWith('changes')
                ? ['period_index', ...workbenchQueries.changes.keys]
                : ['period_index', 'base', 'category', 'item', 'director', 'names', 'sku'],
              100000,
              workbenchPeriodPacketSize,
            ),
          };
        })(),
      );
    const sourceName = name.startsWith('changes.') ? 'changes' : name;
    const result = await periodReads.get(name);
    const index = periodWindows.findIndex(
      (spec) =>
        needs(spec, sourceName) &&
        spec.start === (values.period_start ?? values.start) &&
        spec.end === (values.period_end ?? values.end_exclusive),
    );
    if (
      index < 0 ||
      result.rows.some(
        (row) =>
          !Number.isInteger(Number(row.period_index)) ||
          !periodWindows[Number(row.period_index)] ||
          !needs(periodWindows[Number(row.period_index)], sourceName),
      )
    )
      throw Object.assign(Error('统计周期分组不完整'), {
        code: 'INVALID_PERIOD_PACKETS',
      });
    return {
      ...result,
      rows: result.rows
        .filter((row) => Number(row.period_index) === index)
        .map(({ period_index: _period, ...row }) =>
          name === 'stock'
            ? row
            : name.startsWith('changes')
              ? {
                  ...row,
                  unknown_quantity:
                    row.unknown_quantity === null ? null : Number(row.unknown_quantity),
                }
              : {
                  ...row,
                  summary: Number(row.summary),
                  ...(name === 'ages' ? { active_records: Number(row.active_records) } : {}),
                },
        ),
    };
  };
  const readOntimePeriods = async (values, priority) => {
    if (!ontimePeriods) {
      const parameters = { ...values, report_base: base, page_size: 200, offset: 0 };
      for (const [index, window] of ontimeWindows.entries()) {
        parameters[`period_${index}_start`] = window.start;
        parameters[`period_${index}_end`] = window.end;
        parameters[`period_${index}_enabled`] = window.enabled;
      }
      ontimePeriods = client.readAll('workbench.ontime.periods.summary', parameters, {
        signal,
        priority,
        singlePageFirst: true,
        keyFields: ['period_index', 'base', 'invalid', 'ontime'],
        requiredColumns: ['period_index', 'base', 'invalid', 'ontime', 'packed_orders'],
      });
    }
    const result = await ontimePeriods;
    const index = ontimeWindows.findIndex(
      (window) =>
        window.enabled && window.start === values.start && window.end === values.end_exclusive,
    );
    if (
      index < 0 ||
      result.rows.some(
        (row) =>
          !Number.isInteger(Number(row.period_index)) ||
          !ontimeWindows[Number(row.period_index)]?.enabled,
      )
    )
      throw Object.assign(Error('准交统计周期不完整'), {
        code: 'INVALID_PERIOD_PACKETS',
      });
    return {
      ...result,
      rows: result.rows.filter((row) => Number(row.period_index) === index),
    };
  };
  const reads = new Map();
  const read = async (name, values, priority = 0) => {
    signal?.throwIfAborted();
    const key = JSON.stringify([
      name,
      Object.entries(values).sort(([a], [b]) => a.localeCompare(b)),
    ]);
    if (!reads.has(key)) {
      const pending = (
        options.retryTransient !== false &&
        name.startsWith('changes.') &&
        name !== 'changes.cancellation' &&
        !options.periodQueries
          ? readWithTransientRetry(() => readSource(name, values, priority), signal)
          : readSource(name, values, priority)
      ).catch((error) => {
        reads.delete(key);
        throw error;
      });
      reads.set(key, pending);
    }
    const rows = await reads.get(key);
    signal?.throwIfAborted();
    return structuredClone(rows);
  };
  const readSource = async (name, values, priority) => {
    signal?.throwIfAborted();
    if (
      name === 'changes.cancellation' &&
      !options.groupedChanges &&
      !options.periodQueries &&
      config.queries['workbench.changes.cancellation.partition0']
    )
      return mergeCancellationPartitions(
        await Promise.all(
          [0, 1].map((partition) => read(name + '.partition' + partition, values, priority)),
        ),
      );
    if (
      name === 'directors' &&
      options.summary &&
      options.periodQueries &&
      periodReads.has('orders')
    ) {
      const index = periodWindows.findIndex(
        (spec) =>
          needs(spec, 'orders') &&
          dayOffset(spec.end, -1).slice(0, 7) + '-01' === values.start &&
          spec.end === values.end_exclusive,
      );
      if (index >= 0) {
        const result = await periodReads.get('orders');
        return collectDirectorMembers(
          result.directors
            .filter((row) => Number(row.period_index) === index)
            .map(({ period_index: _period, ...row }) => row),
        );
      }
    }
    if (name === 'ageDate' && options.summary && options.periodQueries) {
      const index = periodWindows.findIndex(
        (spec) =>
          spec.start.replaceAll('-', '') === values.start &&
          (spec.inventoryEnd ?? spec.end).replaceAll('-', '') === values.end_exclusive,
      );
      if (index < 0) throw Error('INVALID_SNAPSHOT_PERIOD');
      return [{ day: (await readSnapshots(priority))['age_' + index] }];
    }
    const dimensionChanges =
      options.groupedChanges &&
      name.startsWith('changes.') &&
      (options.groupDimensions ?? []).some((key) => !['base', 'item'].includes(key));
    const baseOnlyCancellation =
      options.groupedChanges &&
      name === 'changes.cancellation' &&
      options.groupDimensions?.length === 1 &&
      options.groupDimensions[0] === 'base' &&
      config.queries['workbench.changes.cancellation.base-groups'];
    const customerOrders = name === 'orders' && options.customerGroups;
    const originalDefinition =
        workbenchQueries[name] ??
        (name.startsWith('changes.') ? workbenchQueries.changes : undefined),
      definition = customerOrders
        ? {
            ...originalDefinition,
            keys: [...originalDefinition.keys, 'customer', 'region', 'province'],
            columns: [...originalDefinition.columns, 'customer', 'region', 'province'],
          }
        : originalDefinition,
      logicalId =
        'workbench.' +
        name.toLowerCase() +
        (name === 'ontime' && options.geographyOntime ? '.geography' : '') +
        (customerOrders ? '.customers' : '') +
        (options.summary && ['orders', 'stock', 'ages', 'ontime'].includes(name)
          ? '.summary'
          : '') +
        (options.groupedChanges && name.startsWith('changes.')
          ? baseOnlyCancellation
            ? '.base-groups'
            : dimensionChanges
              ? '.dimensions'
              : '.groups'
          : '');
    const summarized = logicalId.endsWith('.summary');
    const packeted =
      dimensionChanges ||
      (summarized && name === 'stock') ||
      (options.summary && ['directors', 'customers', 'customerManagers'].includes(name));
    const id = logicalId + (packeted ? '.packets' : '');
    if (summarized || (options.groupedChanges && name.startsWith('changes.')))
      values = {
        ...values,
        period_start: values.period_start ?? values.start,
        period_end: values.period_end ?? values.end_exclusive,
        owner_start: values.period_start ?? values.start,
        owner_end: values.period_end ?? values.end_exclusive,
        ...(dimensionChanges
          ? Object.fromEntries(
              ['item', 'category', 'director', 'sku', 'customer'].map((field) => [
                'group_' + field,
                options.groupDimensions.includes(field),
              ]),
            )
          : {}),
      };
    const periodSummary =
      options.periodQueries &&
      options.summary &&
      (['orders', 'stock', 'ages', 'changes'].includes(name) || name.startsWith('changes.'));
    const result = periodSummary
      ? await readPeriodSummary(name, values, priority)
      : name === 'ontime' && options.periodQueries && options.summary
        ? await readOntimePeriods(values, priority)
        : definition.keys
          ? await client.readAll(
              id,
              {
                ...values,
                report_base: base,
                page_size: 200,
                offset: 0,
              },
              {
                signal,
                priority,
                keyFields: packeted
                  ? ['packet_index']
                  : options.groupedChanges && name.startsWith('changes.')
                    ? dimensionChanges
                      ? [
                          'base',
                          'item',
                          'category',
                          'director',
                          'sku',
                          'customer',
                          'names',
                          'kind',
                          'region',
                          'province',
                        ]
                      : baseOnlyCancellation
                        ? ['base', 'kind', 'region', 'province']
                        : ['base', 'item', 'kind', 'region', 'province']
                    : summarized
                      ? name === 'ontime'
                        ? ['base', 'invalid', 'ontime']
                        : [
                            'base',
                            'category',
                            'item',
                            'director',
                            'names',
                            'sku',
                            ...(customerOrders ? ['customer', 'region', 'province'] : []),
                          ]
                      : definition.keys,
                requiredColumns:
                  packeted || summarized || (options.groupedChanges && name.startsWith('changes.'))
                    ? config.queries[id].resultColumns
                    : definition.columns,
                singlePageFirst: true,
              },
            )
          : await client.read(
              id,
              { ...values, report_base: base },
              { signal, priority, requiredColumns: definition.columns },
            );
    const sourceRows =
      packeted && !periodSummary
        ? unpackRowPackets(
            result.rows,
            config.queries[name === 'directors' ? 'workbench.directormembers' : logicalId]
              .resultColumns,
            name === 'directors'
              ? ['base', 'sku', 'director_value', 'item_value']
              : dimensionChanges
                ? [
                    'base',
                    'item',
                    'category',
                    'director',
                    'sku',
                    'customer',
                    'names',
                    'kind',
                    'region',
                    'province',
                  ]
                : name === 'stock'
                  ? ['base', 'category', 'item', 'director', 'names', 'sku', ...(config.queries[logicalId].resultColumns.includes('material') ? ['material'] : [])]
                  : definition.keys,
          )
        : result.rows;
    const rows =
      name === 'ontime' && summarized
        ? sourceRows.flatMap((row) => {
            const packed =
              typeof row.packed_orders === 'string'
                ? JSON.parse(row.packed_orders)
                : row.packed_orders;
            if (!Array.isArray(packed))
              throw Object.assign(Error('准交订单分组不完整'), {
                code: 'INVALID_ORDER_PACKETS',
              });
            return packed.map((order) => {
              const tuple = decodeWorkbenchTuple(order, options.geographyOntime ? 9 : 7);
              if (!tuple)
                throw Object.assign(Error('准交订单分组字段不完整'), {
                  code: 'INVALID_ORDER_PACKETS',
                });
              const [order_no, customer, arrival_date] = tuple;
              const member = tuple.slice(3, 7);
              return {
                order_no,
                customer,
                arrival_date,
                invalid: row.invalid,
                ontime: row.ontime,
                members: [member],
                ...(options.geographyOntime
                  ? { region: tuple[7] || null, province: tuple[8] || null }
                  : {}),
              };
            });
          })
        : sourceRows;
    const normalized = rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          numbers.has(key) &&
          typeof value === 'string' &&
          value.trim() !== '' &&
          Number.isFinite(Number(value))
            ? Number(value)
            : value,
        ]),
      ),
    );
    if (name === 'directors' && packeted) return collectDirectorMembers(normalized);
    if (name === 'directors')
      return normalized.map((row) =>
        row.director_encoding === 'nullable-utf8-v1'
          ? { ...row, directors: decodeScalarArray(row.directors) }
          : row,
      );
    if (name !== 'ontime') return normalized;
    return normalized.flatMap((row) => {
      let members;
      try {
        members = Array.isArray(row.members) ? row.members : JSON.parse(row.members);
      } catch {
        throw Object.assign(Error('准交订单维度不完整'), {
          code: 'INVALID_ORDER_DIMENSIONS',
        });
      }
      if (Array.isArray(members))
        members = members.map((member) => {
          if (Array.isArray(member)) return member;
          return decodeWorkbenchTuple(member, 4);
        });
      if (
        !Array.isArray(members) ||
        !members.length ||
        members.some((tuple) => !Array.isArray(tuple) || tuple.length !== 4)
      )
        throw Object.assign(Error('准交订单维度不完整'), {
          code: 'INVALID_ORDER_DIMENSIONS',
        });
      const { members: _members, ...order } = row;
      return members.map(([base, category, item, sku]) => ({
        ...order,
        base,
        category,
        item,
        sku,
      }));
    });
  };
  const section = async (id, action) => {
    try {
      const result = await action();
      return { id, status: 'ready', ...(Array.isArray(result) ? { rows: result } : result) };
    } catch (error) {
      signal?.throwIfAborted();
      return {
        id,
        status: 'error',
        rows: [],
        code: error.code ?? 'QUERY_FAILED',
        detail: typeof error.message === 'string' ? error.message.slice(0, 800) : '',
        rejectedColumns: error.rejectedColumns ?? error.failure?.rejectedColumns ?? [],
      };
    }
  };

  const batchSnapshots = new Map();
  const readBatchSnapshot = async (values, priority) => {
    signal?.throwIfAborted();
    const key = JSON.stringify(values);
    if (!batchSnapshots.has(key)) {
      const pending = read('ages', values, priority).catch((error) => {
        batchSnapshots.delete(key);
        throw error;
      });
      batchSnapshots.set(key, pending);
    }
    const rows = await batchSnapshots.get(key);
    signal?.throwIfAborted();
    return structuredClone(rows);
  };
  const load = async (spec, name) => {
    const values = { start: spec.start, end_exclusive: spec.end };
    const priority = name === 'month' ? 30 : name === 'week' ? 20 : -10;
    if (spec.start >= spec.end && spec.start >= (spec.inventoryEnd ?? spec.end))
      return {
        ...spec,
        sections: [],
        metrics: calculate({ ...spec, sections: [] }),
      };
    const restored = restoredPeriod(spec);
    const pending = sectionIds.map(
      (id) =>
        restored?.sections?.find(
          (part) =>
            part.id === id &&
            part.status === 'ready' &&
            !Object.keys(part.metricFailures ?? {}).length,
        ) ?? { id, status: 'loading', rows: [] },
    );
    const update = () => {
      periods[name] = {
        ...spec,
        sections: [...pending],
        metrics: calculate({ ...spec, sections: pending }),
      };
      progress();
    };
    if (pending.some((part) => part.status === 'ready')) update();
    const [sections, attribution, sharedItems] = await Promise.all([
      Promise.all(
        sectionIds.map((id) =>
          (async () => {
            if (spec.start >= spec.end && !['stock', 'ages'].includes(id))
              return { id, status: 'ready', rows: [] };
            const cached = pending.find((part) => part.id === id && part.status === 'ready');
            if (cached) return cached;
            if (
              id === 'changes' &&
              config.queries['workbench.changes.amendment'] &&
              config.queries['workbench.changes.cancellation']
            ) {
              const branches = [
                ['1', 'cancellation'],
                ['2', 'amendment'],
              ].filter(([kind]) => !options.changeKinds || options.changeKinds.includes(kind));
              const parts = branches.map(([kind]) => ({
                id: kind,
                status: 'loading',
                rows: [],
              }));
              await Promise.all(
                branches.map(async ([kind, source], index) => {
                  parts[index] = await section(kind, () =>
                    read('changes.' + source, values, priority + (source === 'amendment' ? 1 : 0)),
                  );
                  pending[pending.findIndex((item) => item.id === id)] = changesSection(parts);
                  update();
                }),
              );
              return changesSection(parts);
            }
            return section(id, async () => {
              if (id === 'directors')
                return read(
                  id,
                  {
                    start: dayOffset(spec.end, -1).slice(0, 7) + '-01',
                    end_exclusive: spec.end,
                  },
                  priority,
                );
              if (id === 'stock')
                return read(
                  id,
                  {
                    ...values,
                    end_exclusive: spec.inventoryEnd ?? spec.end,
                    ...(options.summary ? { period_start: spec.start, period_end: spec.end } : {}),
                  },
                  priority,
                );
              if (id !== 'ages') return read(id, values, priority);
              const dates = await read(
                'ageDate',
                {
                  start: spec.start.replaceAll('-', ''),
                  end_exclusive: (spec.inventoryEnd ?? spec.end).replaceAll('-', ''),
                },
                priority,
              );
              const raw = dates[0]?.day;
              if (!raw) return [];
              if (!/^\d{8}$/.test(raw))
                throw Object.assign(Error('快照日期无效'), {
                  code: 'INVALID_SNAPSHOT',
                });
              const snapshot = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
              return readBatchSnapshot(
                {
                  start: raw,
                  snapshot,
                  mapping_start: snapshot.slice(0, 7) + '-01',
                  mapping_end: dayOffset(snapshot, 1),
                  ...(options.summary ? { period_start: spec.start, period_end: spec.end } : {}),
                },
                priority,
              );
            });
          })().then((part) => {
            pending[pending.findIndex((item) => item.id === id)] = part;
            update();
            return part;
          }),
        ),
      ),
      options.summary ? null : section('directors', () => read('directors', values)),
      options.summary ? null : section('items', () => read('items', values)),
    ]);
    if (!options.summary) applyPeriodAttributions(sections, attribution.rows, sharedItems.rows);
    return { ...spec, sections, metrics: calculate({ ...spec, sections }) };
  };
  const periods = {};
  const selected = specs.selected;
  const metadata = Object.fromEntries(
    ['directors', 'customers', 'customerManagers'].map((id) => [
      id,
      { id, status: 'loading', rows: [] },
    ]),
  );
  const restoredMetadata =
    options.summary &&
    (options.seedFacts ?? []).find(
      (facts) =>
        facts.metricCalculationVersion === metricCalculationVersion &&
        facts.sqlSummary === true &&
        facts.attributionVersion === 2 &&
        (facts.base ?? '') === base &&
        facts.start === start &&
        facts.end === end,
    );
  const snapshot = (complete = false) => ({
    base,
    turnoverScope,
    metricCalculationVersion,
    displayMode: 'governed-live',
    start,
    end,
    selected,
    periods: { ...periods },
    ...metadata,
    complete,
    sqlSummary: options.summary === true,
    attributionVersion: 2,
    pendingPeriods: Object.keys(specs).filter((name) => name !== 'selected' && !periods[name]),
    pendingSources: Object.keys(metadata).filter((name) => metadata[name].status === 'loading'),
    readAt: new Date().toISOString(),
    source: 'gea-governed-sql',
    metricRegister: 'https://klvcodtump.feishu.cn/docx/S7zwdltIaoKfZ0x8oqHcStqQnGg',
  });
  const progress = () => {
    signal?.throwIfAborted();
    if (periods.month || periods[selected]) options.onProgress?.(snapshot());
  };
  const primary = Promise.all(
    primaryNames.map(async (name) => {
      periods[name] = await load(specs[name], name);
      progress();
    }),
  );
  if (!options.periodQueries) await primary;
  signal?.throwIfAborted();
  const entries = Object.entries(specs).filter(
    ([name]) => name !== 'selected' && !['month', 'week'].includes(name),
  );
  const values = {
    start: specs[selected].start,
    end_exclusive: specs[selected].end,
  };
  const loadMetadata = async () =>
    Promise.all(
      ['directors', 'customers', 'customerManagers'].map(async (id) => {
        if (options.metadata === false) {
          metadata[id] = { id, status: 'ready', rows: [] };
          return;
        }
        if (id === 'directors') await primary;
        const range = id === 'directors' ? specs.month : specs[selected];
        metadata[id] =
          restoredMetadata?.[id]?.status === 'ready'
            ? restoredMetadata[id]
            : id === 'directors'
              ? (periods.month.sections.find((part) => part.id === 'directors') ?? {
                  id,
                  status: 'ready',
                  rows: [],
                })
              : await section(id, () =>
                  range.start >= range.end
                    ? []
                    : read(
                        id,
                        id === 'directors'
                          ? {
                              start: specs.month.start,
                              end_exclusive: specs.month.end,
                            }
                          : values,
                      ),
                );
        progress();
      }),
    );
  await Promise.all([
    primary,
    loadMetadata(),
    ...entries.map(async ([name, spec]) => {
      periods[name] = await load(spec, name);
      progress();
    }),
  ]);
  signal?.throwIfAborted();
  return snapshot(true);
}
export async function loadWorkbenchProvinceMetric(id, periods, signal, base = '', options = {}) {
  const config = options.config ?? defaultConfig;
  if (!config) throw Error('ORDER_METRIC_CONFIG_REQUIRED');
  if (id !== 'orders' && id !== 'ontime') throw Error('INVALID_PROVINCE_METRIC');
  const results = Object.fromEntries(provinceMonths.map(name => [name, { status: 'ready', rows: [] }]));
  const { month, yearMonth, previousMonth } = periods;
  if (month.start >= month.end) return results;
  const queryId = 'workbench.province.' + id + '.periods';
  const scope = normalizeWorkbenchBase(base);
  const result = await createAgentQueries(config, options.execute).read(queryId, {
    report_base: scope, start: month.start, end_exclusive: month.end,
    year_start: yearMonth.start, year_end: yearMonth.end,
    previous_start: previousMonth.start, previous_end: previousMonth.end,
  }, { signal, priority: 20, requiredColumns: config.queries[queryId].resultColumns });
  const columns = provinceColumns[id];
  const rows = unpackRowPackets(result.rows, columns, provinceKeys, 100000, workbenchPeriodPacketSize);
  for (const row of rows) {
    const period = provinceMonths[row.period_index];
    if (!Object.hasOwn(results, period)) throw Error('INVALID_PROVINCE_PERIOD');
    for (const field of columns.slice(provinceKeys.length)) {
      if (row[field] === null || row[field].trim() === '') {
        if (id === 'orders' && ['demand', 'shortage'].includes(field)) continue;
        throw Error('INVALID_PROVINCE_QUANTITY');
      }
      row[field] = Number(row[field]);
      if (!Number.isFinite(row[field])) throw Error('INVALID_PROVINCE_QUANTITY');
    }
    if (id === 'orders') {
      results[period].rows.push(row);
    } else {
      const { region, province, numerator, denominator, pending } = row;
      if (![numerator, denominator, pending].every(Number.isSafeInteger) ||
          denominator < 1 || numerator < 0 || pending < 0 || numerator + pending > denominator)
        throw Error('INVALID_PROVINCE_EXECUTIONS');
      const value = pending ? (100 * numerator) / denominator : (numerator / denominator) * 100;
      results[period].rows.push({ province, region, current: { numerator, denominator, pending, value } });
    }
  }
  if (id === 'orders') {
    for (const name of provinceMonths) {
      const period = { ...periods[name], sections: [{ id, ...results[name] }] };
      results[name].rows = orderMetricGroups(period, '订单满足率', {
        base: scope, dimensions: ['province', 'region'],
      }).rows;
    }
  }
  return results;
}

export async function loadWorkbenchProvinceOrderCounts(start, end, signal, base = '', options = {}) {
  const config = options.config ?? defaultConfig;
  if (!config) throw Error('ORDER_METRIC_CONFIG_REQUIRED');
  if (start >= end) return { status: 'ready', rows: [] };
  const client = createAgentQueries(config, options.execute);
  const result = await client.readAll('workbench.province.amendment.orders', {
    start,
    end_exclusive: end,
    report_base: normalizeWorkbenchBase(base),
    page_size: 200,
    offset: 0,
  }, {
    signal,
    priority: 20,
    keyFields: ['region', 'province'],
    requiredColumns: ['region', 'province', 'changed_orders'],
    singlePageFirst: true,
  });
  if (result.rows.some((row) => row.changed_orders == null || row.changed_orders === '' || !Number.isSafeInteger(Number(row.changed_orders)) || Number(row.changed_orders) < 0)) throw Error('INVALID_PROVINCE_ORDER_COUNT');
  return { status: 'ready', rows: result.rows, start, end, configVersion: result.configVersion };
}

export async function loadWorkbenchProvinceCancellationReasons(start, end, signal, base = '', options = {}) {
  const config = options.config ?? defaultConfig;
  if (!config) throw Error('ORDER_METRIC_CONFIG_REQUIRED');
  if (start >= end) return { status: 'ready', rows: [] };
  const client = createAgentQueries(config, options.execute);
  const result = await readWithTransientRetry(() => client.readAll('workbench.province.cancellation.reasons', {
    start,
    end_exclusive: end,
    report_base: normalizeWorkbenchBase(base),
    page_size: 200,
    offset: 0,
  }, {
    signal,
    priority: 20,
    keyFields: ['region', 'province', 'reason'],
    requiredColumns: ['region', 'province', 'reason', 'cancel_qty'],
    singlePageFirst: true,
  }), signal);
  if (result.rows.some(row => !Number.isFinite(Number(row.cancel_qty)) || Number(row.cancel_qty) < 0 || row.cancel_qty === null)) throw Error('INVALID_PROVINCE_REASON_QUANTITY');
  return { status: 'ready', rows: result.rows, start, end, configVersion: result.configVersion };
}

export async function loadWorkbenchSkuPage(
  start,
  end,
  category,
  page,
  signal,
  base = '',
  options = {},
) {
  base = normalizeWorkbenchBase(base);
  const config = options.config ?? defaultConfig;
  if (!config) throw Error('ORDER_METRIC_CONFIG_REQUIRED');
  const client = createAgentQueries(config, options.execute);
  const periods = reportPeriods(start, end, options.now);
  const dates = await client.read(
    'workbench.agedate',
    {
      start: start.replaceAll('-', ''),
      end_exclusive: (periods[periods.selected].inventoryEnd ?? end).replaceAll('-', ''),
      report_base: base,
    },
    { signal, priority: 20, requiredColumns: ['day'] },
  );
  const raw = dates.rows[0]?.day ?? '';
  if (raw && !/^\d{8}$/.test(raw)) throw Error('INVALID_SNAPSHOT');
  const snapshot = raw ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : start;
  const values = {
    start,
    end_exclusive: end,
    inventory_end_exclusive: periods[periods.selected].inventoryEnd ?? end,
    report_base: base,
    period_start: start,
    period_end: end,
    owner_start: start,
    owner_end: end,
    batch_start: raw || '00000000',
    snapshot,
    mapping_start: snapshot.slice(0, 7) + '-01',
    mapping_end: dayOffset(snapshot, 1),
    category,
    page_size: 20,
    offset: page * 20,
    sku_page_size: 20,
    sku_offset: page * 20,
  };
  const pick = (id, input = values) =>
    Object.fromEntries(
      Object.values(config.queries[id].parameterSpec).map((spec) => [spec.name, input[spec.name]]),
    );
  const [keys, count] = await Promise.all([
    client.read('workbench.sku.keys', pick('workbench.sku.keys'), {
      signal,
      priority: 20,
      requiredColumns: ['base', 'sku'],
    }),
    client.read('workbench.sku.keys.count', pick('workbench.sku.keys.count'), {
      signal,
      priority: 20,
      requiredColumns: ['total'],
    }),
  ]);
  const total = Number(count.rows[0]?.total);
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    keys.rows.length !== Math.max(0, Math.min(20, total - page * 20)) ||
    keys.configVersion !== count.configVersion
  )
    throw Error('SKU_PAGE_INCOMPLETE');
  if (dates.configVersion !== keys.configVersion) throw Error('QUERY_CONFIG_CHANGED');
  const sections = await Promise.all(
    ['orders', 'stock', 'ages'].map(async (id) => {
      const result = await client.readAll(
        'workbench.' + id + '.page',
        pick('workbench.' + id + '.page', {
          ...values,
          page_size: 200,
          offset: 0,
        }),
        {
          signal,
          priority: 20,
          keyFields: workbenchQueries[id].keys,
          requiredColumns: workbenchQueries[id].columns,
          singlePageFirst: true,
        },
      );
      if (result.configVersion !== keys.configVersion) throw Error('QUERY_CONFIG_CHANGED');
      return { id, status: 'ready', rows: result.rows };
    }),
  );
  const period = { ...periods[periods.selected], sections };
  period.metrics = computeWorkbenchMetrics(period);
  return { period, keys: keys.rows, total, page, size: 20 };
}
