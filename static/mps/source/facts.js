import { unpackAtomicPage } from '../../../business/shared/configured-query-client.mjs';
import { historyMonthOffset } from './category-history-periods.js';
import { excludedCategory } from './relations.js';
import { completeHistoryMonths } from 'dsh-agent-manage/mps-compute/history';
import { previousFiscalYear } from 'dsh-agent-manage/mps-compute/workflow';
import { sourceAmount } from './source-money.js';
import { createMpsQueryClient, readFailure, readFailureText } from './mps-read.js';
import { isBusinessDate, isCalendarMonthEnd, mpsBusinessDate } from './business-date.js';
import { exceedsReadSizeLimit } from './read-size-limit.js';

const number = (value) => {
  if (value === null) return '';
  if (
    !['number', 'string'].includes(typeof value) ||
    String(value).trim() === '' ||
    !Number.isFinite(Number(value)) ||
    Math.abs(Number(value)) > Number.MAX_SAFE_INTEGER
  )
    throw Error('事实来源返回了无效数量');
  return Number(value);
};
const text = (value) => {
  if (value === null) return '';
  if (typeof value !== 'string') throw Error('事实来源返回了无效维度');
  return value;
};
const optionalQuantity = (value) =>
  (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
  Number.isFinite(Number(value)) &&
  Math.abs(Number(value)) <= Number.MAX_SAFE_INTEGER
    ? Number(value)
    : null;
const reportQuantityPriority = 2;
const reportAmountPriority = -1;
const historyDetailPriority = 0;
const standardFactPageSize = 200;
const fallbackHistoryPageSize = 500;

export async function readFactMonth(type, month, signal, priority, { catalogMonth = month } = {}) {
  if (!['report', 'history', 'factory-actual', 'plan-quantity'].includes(type))
    throw Error('该事实来源尚未接入');
  return readFacts(
    'facts.' + type,
    {
      month: month + '-01',
      ...(type === 'report' ? { catalog_month: catalogMonth } : {}),
      ...(type === 'factory-actual' ? { next_month: historyMonthOffset(month, 1) + '-01' } : {}),
    },
    signal,
    type,
    month,
    priority,
  );
}
export async function readHistoryAnnual(month, signal) {
  const period = previousFiscalYear(month);
  return readFacts('facts.history-annual', period, signal, 'historyAnnual', undefined, 3);
}
export async function readShipmentHistory(start, end, signal) {
  return readFacts(
    'facts.shipment-history',
    { start, end },
    signal,
    'shipmentHistory',
    undefined,
    3,
  );
}
const dayAfter = (day) =>
  new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
async function readCoefficientPeriods(periods, signal, priority) {
  const element = document.getElementById('agent-sql-config');
  if (!element || dayAfter(periods.elapsed.end) !== periods.remaining.start) return null;
  const config = JSON.parse(element.textContent);
  const id = 'facts.shipment-history.calculation.periods';
  const definition = config.queries[id];
  if (!definition) return null;
  const result = await readShipmentRollup(
    createMpsQueryClient(config),
    id,
    definition,
    {
      start: periods.elapsed.start,
      remainingStart: periods.remaining.start,
      endExclusive: dayAfter(periods.remaining.end),
    },
    signal,
    priority,
  );
  if (!result) return null;
  const split = Map.groupBy(result.rows, (row) => String(row.period_index));
  if ([...split.keys()].some((key) => !['0', '1'].includes(key))) throw Error('发运系数区间无效');
  if (split.size !== 2) return null;
  if (result.partial) return { reason: '上月 BI 区间数据不完整' };
  const project = (key) => split.get(key).map((row) => coefficientRow(row));
  return { elapsed: project('0'), remaining: project('1'), reason: '' };
}
function coefficientRow(row, prefix = '') {
  return {
    基地: text(row[prefix + 'belong_base']),
    产品编码: text(row[prefix + 'material_code']),
    数量: number(row[prefix + 'act_dl_qty_total']),
  };
}
export async function readShipmentCoefficientFacts(periods, signal, priority) {
  if (periods.reason) return { reason: periods.reason };
  try {
    const combined = await readCoefficientPeriods(periods, signal, priority);
    if (combined) return combined;
    const read = ({ start, end }) =>
      readFacts(
        'facts.shipment-history',
        { start, end },
        signal,
        'shipmentHistory',
        undefined,
        priority,
      );
    const [elapsed, remaining] = await Promise.all([
      read(periods.elapsed),
      read(periods.remaining),
    ]);
    if (elapsed.metadata.partial || remaining.metadata.partial)
      return { reason: '上月 BI 区间数据不完整' };
    if (elapsed.metadata.configVersion !== remaining.metadata.configVersion)
      return { reason: '上月 BI 区间数据配置版本不一致' };
    return { elapsed: elapsed.rows, remaining: remaining.rows, reason: '' };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { reason: '上月 BI 发运量读取失败', error: readFailureText(error) };
  }
}
const historyBatchId = 'facts.history.calculation.months';
const historyBatchSize = 6;

function historyBatchMonth(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])-01(?:T00:00:00(?:\.000)?Z?)?$/.test(value)
  )
    throw Error('历史发货月份无效');
  return value.slice(0, 7);
}

function historyBatches(months) {
  const batches = [];
  for (const month of [...months].sort().reverse()) {
    const batch = batches.at(-1);
    if (batch && batch.length < historyBatchSize && historyMonthOffset(month, 1) === batch.at(-1))
      batch.push(month);
    else batches.push([month]);
  }
  return batches;
}

export async function readHistoryBatch(months, signal, priority) {
  const result = new Map();
  if (months.length < 2 || historyBatches(months).length !== 1) return result;
  const element = document.getElementById('agent-sql-config');
  if (!element || !JSON.parse(element.textContent).queries[historyBatchId]) return result;
  const ordered = [...months].sort();
  const next = historyMonthOffset(ordered.at(-1), 1);
  const end = new Date(Date.parse(next + '-01T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  try {
    const { rows, metadata } = await readFacts(
      historyBatchId,
      { start: ordered[0] + '-01', end },
      signal,
      'historyBatch',
      undefined,
      priority,
    );
    const grouped = Map.groupBy(rows, (row) => row['月份']);
    if ([...grouped.keys()].some((month) => !months.includes(month))) return result;
    const warnings = metadata.warnings;
    if (
      metadata.partial
        ? !warnings.length ||
          warnings.some(
            (w) => w.code !== 'METRIC_VALUE_UNAVAILABLE' || w.message !== warnings[0].message,
          )
        : warnings.length
    )
      return result;
    for (const [period, entries] of grouped) {
      const missing = entries.some(
        (row) => row.数量 === '' || row.含赠品数量 === '' || row.不含税收入 === '',
      );
      if (metadata.partial !== missing) continue;
      result.set(period, {
        rows: entries,
        metadata: {
          period,
          partial: metadata.partial,
          warnings: warnings.slice(0, 1),
          total: entries.length,
          configVersion: metadata.configVersion,
        },
      });
    }
  } catch {
    signal?.throwIfAborted();
    return new Map();
  }
  return result;
}

export async function readHistoryWindow(month, signal, samePeriod) {
  const months = completeHistoryMonths(
    month,
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
  );
  const current = mpsBusinessDate().slice(0, 7);
  for (let i = 3; i >= 0; i--) {
    const period = historyMonthOffset(month, -i);
    if (period <= current && !months.includes(period)) months.push(period);
  }
  const readMonths = new Map();
  if (samePeriod && !readMonths.has(samePeriod.metadata.period))
    readMonths.set(samePeriod.metadata.period, samePeriod);
  const pending = historyBatches(months.filter((month) => !readMonths.has(month)));
  const readNextMonths = async () => {
    while (pending.length) {
      signal?.throwIfAborted();
      const batch = pending.shift();
      if (batch.length > 1) {
        const grouped = await readHistoryBatch(batch, signal, historyDetailPriority);
        signal?.throwIfAborted();
        for (const period of batch) {
          if (grouped.has(period)) readMonths.set(period, grouped.get(period));
          else pending.push([period]);
        }
        continue;
      }
      const [period] = batch;
      try {
        readMonths.set(
          period,
          await readFactMonth('history', period, signal, historyDetailPriority),
        );
      } catch (error) {
        if (signal?.aborted) throw error;
        readMonths.set(period, {
          rows: [],
          error: error.message.startsWith('数据读取失败')
            ? `${error.message}；实际原因待核`
            : error.message,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, readNextMonths));
  return { periods: months.map((month) => ({ month, ...readMonths.get(month) })) };
}
function projectReport(result, type, month) {
  return {
    rows: result.rows.map((row) => {
      const base = text(row.belong_base),
        code = text(row.material_code);
      if (type === 'factory-actual')
        return {
          月份: month,
          基地: base,
          产品编码: code,
          产品名称: text(row.material_name),
          大类: text(row.product_categ_name),
          物料组: text(row.material_group_name),
          数量: number(row.factory_qty),
          其中赠品: number(row.gift_qty),
          缺项原因: row.factory_qty === null ? '工厂仓含赠品数量缺失' : '',
        };
      if (type === 'plan-quantity')
        return {
          月份: month,
          基地: base,
          产品编码: code,
          计划数量: number(row.plan_qty_total),
          已知计划数量: number(row.known_plan_qty_total),
          源计划数量: number(row.source_plan_qty_total),
          源记录数: number(row.source_rows),
          缺数量条数: number(row.missing_rows),
          重复键条数: number(row.duplicate_rows),
          源日期开始: text(row.source_date_start),
          源日期结束: text(row.source_date_end),
          缺项原因: [
            ...(Number(row.duplicate_rows) > 0 ? ['计划来源六维业务键重复，未合计有效量'] : []),
            ...(Number(row.missing_rows) > 0 ? ['计划数量缺失，保留已知小计'] : []),
            ...(!code ? ['缺物料编码'] : []),
          ].join('；'),
        };
      const dimensions = {
        产品名称: text(row.material_name),
        大类: text(row.sub_category),
        系列: text(row.series),
        物料组: text(row.product_item),
        物料组名称: text(row.product_item_name),
      };
      return {
        月份: month,
        大区: text(row.region_name),
        基地: base,
        产品编码: code,
        ...dimensions,
        源月初数量: number(row.plannum_total),
        源纠偏数量: number(row.allnum_total),
        月初数量: base && code ? number(row.plannum_total) : '',
        纠偏数量: base && code ? number(row.allnum_total) : '',
      };
    }),
    metadata: {
      period: month,
      ...(type === 'plan-quantity'
        ? { sourceTable: 'ai_db.agents_scm_dws_scm_cust_plan_exe_di', quantityField: 'allnum' }
        : {}),
      partial: false,
      warnings: [],
      total: result.total,
      configVersion: result.configVersion,
    },
  };
}

export async function readReportMonths(months, catalogMonth, signal) {
  const single = () =>
    Promise.allSettled(
      months.map((month) => readFactMonth('report', month, signal, undefined, { catalogMonth })),
    );
  const element = document.getElementById('agent-sql-config');
  if (!element || months.length !== 2 || historyMonthOffset(months[0], 1) !== months[1])
    return single();
  const config = JSON.parse(element.textContent);
  const id = 'facts.report.calculation.months';
  const definition = config.queries[id];
  if (!definition) return single();
  const size = definition.parameterSpec.gea_p98.maximum;
  try {
    const page = await createMpsQueryClient(config).read(
      id,
      {
        month: months[0] + '-01',
        next_month: months[1] + '-01',
        catalog_month: catalogMonth,
        page_size: size,
        offset: 0,
      },
      { signal, priority: reportQuantityPriority, requiredColumns: definition.columns },
    );
    if (
      page.dataStatus === 'partial' ||
      page.warnings?.length ||
      Number(page.rows[0]?.page_scope_total) > size
    )
      return single();
    const { rows } = unpackAtomicPage(page, 1, size);
    const buckets = Map.groupBy(rows, (row) => historyBatchMonth(row.stat_month));
    if ([...buckets.keys()].some((month) => !months.includes(month))) return single();
    const distinct = new Set(
      rows.map((row) => JSON.stringify(definition.grain.map((field) => row[field]))),
    );
    if (distinct.size !== rows.length) return single();
    return months.map((month) => {
      const items = buckets.get(month) ?? [];
      return {
        status: 'fulfilled',
        value: projectReport(
          { rows: items, total: items.length, configVersion: page.configVersion },
          'report',
          month,
        ),
      };
    });
  } catch (error) {
    if (!signal?.aborted && error.name !== 'AbortError' && readFailure(error).kind === 'failed')
      return single();
    return months.map(() => ({ status: 'rejected', reason: error }));
  }
}

export async function readPlanMonths(months, signal, priority) {
  const results = new Map();
  const element = document.getElementById('agent-sql-config');
  if (!element || months.length !== 3 || new Set(months).size !== 3) return results;
  const config = JSON.parse(element.textContent);
  const id = 'facts.plan-quantity.calculation.months';
  const definition = config.queries[id];
  if (!definition) return results;
  const requested = months.map((month) => month.replace('-', ''));
  const size = definition.parameterSpec.gea_p98.maximum;
  try {
    const page = await createMpsQueryClient(config).read(
      id,
      { months: requested, page_size: size, offset: 0 },
      { signal, priority, requiredColumns: definition.columns },
    );
    if (
      page.dataStatus === 'partial' ||
      page.warnings?.length ||
      !page.rows.length ||
      Number(page.rows[0].page_scope_total) > size
    )
      return results;
    const { rows } = unpackAtomicPage(page, 1, size);
    const distinct = new Set(
      rows.map((row) => JSON.stringify(definition.grain.map((field) => row[field]))),
    );
    if (distinct.size !== rows.length) return results;
    const byMonth = Map.groupBy(rows, (row) => String(row.stat_month));
    if ([...byMonth.keys()].some((value) => !requested.includes(value))) return results;
    for (const [index, key] of requested.entries()) {
      const items = byMonth.get(key);
      if (items)
        results.set(
          months[index],
          projectReport(
            { rows: items, total: items.length, configVersion: page.configVersion },
            'plan-quantity',
            months[index],
          ),
        );
    }
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError' || readFailure(error).kind !== 'failed')
      throw error;
    return new Map();
  }
  return results;
}

async function readFacts(id, parameters, signal, type, month, priority) {
  const element = document.getElementById('agent-sql-config');
  if (!element) throw Error('月主计划数据源尚未装载');
  const config = JSON.parse(element.textContent);
  const definition = config.queries[id];
  const client = createMpsQueryClient(config);
  if (type === 'shipmentDate')
    return client.read(id, parameters, { signal, priority, requiredColumns: definition.columns });
  const evaluationMovement = type === 'evaluationMovement';
  if (
    type === 'report' ||
    type === 'factory-actual' ||
    type === 'plan-quantity' ||
    type === 'shipment' ||
    type === 'inventoryTargets' ||
    type === 'evaluationInventory' ||
    evaluationMovement
  ) {
    const readPages = (atomicPages, pageSize) =>
      client.readAll(
        id,
        { ...parameters, page_size: pageSize, offset: 0 },
        {
          signal,
          atomicPages,
          keyFields: definition.grain,
          requiredColumns: evaluationMovement ? definition.grain : definition.columns,
          allowPartial: evaluationMovement || type === 'factory-actual',
          maxRows: 100000,
          priority: priority ?? (type === 'report' ? reportQuantityPriority : undefined),
        },
      );
    const atomic = Boolean(config.queries[definition.pagination?.atomicQuery]);
    const readComplete = (pageSize) =>
      readPages(atomic, pageSize).catch((error) => {
        if (atomic && !signal?.aborted && error.code === 'INVALID_COUNT')
          return readPages(false, pageSize);
        throw error;
      });
    const result =
      type === 'report'
        ? await readComplete(10000).catch((error) => {
            if (signal?.aborted || !exceedsReadSizeLimit(error)) throw error;
            return readComplete(5000);
          })
        : await readComplete(5000);
    if (type === 'factory-actual' && result.partial)
      throw Error('工厂仓发货数据不完整，请重新读取');
    if (
      type === 'shipment' ||
      type === 'inventoryTargets' ||
      type === 'evaluationInventory' ||
      evaluationMovement
    )
      return {
        rows: result.rows,
        metadata: {
          partial: result.partial ?? false,
          warnings: [],
          total: result.total,
          configVersion: result.configVersion,
          ...parameters,
        },
      };
    return projectReport(result, type, month);
  }
  const rollupId = (type === 'historyBatch' ? 'facts.history' : id) + '.calculation.rollup';
  const rollup = config.queries[rollupId];
  if (rollup) {
    const period =
      type === 'history'
        ? { start: month + '-01', endExclusive: historyMonthOffset(month, 1) + '-01' }
        : {
            start: parameters.start,
            endExclusive: dayAfter(parameters.end),
          };
    const grouped = await readShipmentRollup(client, rollupId, rollup, period, signal, priority);
    if (grouped) {
      return projectShipment(
        grouped.rows,
        type,
        parameters,
        month,
        grouped.partial,
        grouped.warnings,
        grouped.configVersion,
      );
    }
  }
  const maximum = definition.parameterSpec.page_size.maximum;
  const sizes = new Set([maximum]);
  if (type !== 'historyBatch') {
    if (['history', 'historyAnnual'].includes(type) && maximum > 2500) sizes.add(2500);
    if (type !== 'shipmentHistory') sizes.add(Math.min(maximum, fallbackHistoryPageSize));
    sizes.add(Math.min(maximum, standardFactPageSize));
  }
  const rows = [],
    warnings = [];
  const seen = new Set();
  let total, version, signature;
  let partial = false;
  const readPages = async (pageSize) => {
    const stop = new AbortController();
    const pageSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const readPage = (offset, pagePriority = priority) =>
      client.read(
        id,
        { ...parameters, page_size: pageSize, offset },
        {
          signal: pageSignal,
          priority: pagePriority,
          requiredColumns: definition.columns,
        },
      );
    const acceptPage = (result, offset) => {
      if (
        result.totalRowCount !== total ||
        result.configVersion !== version ||
        JSON.stringify(result.returnedColumns) !== signature ||
        result.offset !== offset ||
        result.rows.length !== Math.min(pageSize, total - offset) ||
        result.hasMorePages !== offset + result.rows.length < total
      )
        throw Error('事实分页或配置发生变化，未采用不完整结果，请重新同步');
      for (const row of result.rows) {
        const key = JSON.stringify(definition.grain.map((field) => row[field]));
        if (seen.has(key)) throw Error('事实分页出现重复业务键，未采用不完整结果');
        seen.add(key);
        rows.push(row);
      }
      partial ||= result.dataStatus === 'partial';
      warnings.push(...(result.warnings ?? []));
    };
    if (total === undefined) {
      const first = await readPage(0);
      total = first.totalRowCount;
      version = first.configVersion;
      signature = JSON.stringify(first.returnedColumns);
      if (!Number.isSafeInteger(total) || total < 0 || total > 100000)
        throw Error('事实读取范围超过上限或缺少完整计数');
      acceptPage(first, 0);
    }
    let next = rows.length;
    let failure;
    const pages = new Map();
    const remainingPriority = type === 'shipmentHistory' ? Math.min(priority ?? 3, 3) : priority;
    const readRemaining = async () => {
      while (!pageSignal.aborted && next < total) {
        const offset = next;
        next += pageSize;
        try {
          pages.set(offset, await readPage(offset, remainingPriority));
        } catch (error) {
          if (!failure) failure = { error };
          stop.abort(error);
        }
      }
    };
    await Promise.all([readRemaining(), readRemaining()]);
    signal?.throwIfAborted();
    while (pages.has(rows.length)) acceptPage(pages.get(rows.length), rows.length);
    if (failure) throw failure.error;
    pageSignal.throwIfAborted();
  };
  for (const size of sizes) {
    try {
      await readPages(size);
      break;
    } catch (error) {
      if (signal?.aborted || size === Math.min(...sizes) || !exceedsReadSizeLimit(error))
        throw error;
    }
  }
  return projectShipment(
    rows.filter((row) => !excludedCategory(row)),
    type,
    parameters,
    month,
    partial,
    warnings,
    version,
    'agents_scm_cust_deliv_daily_di.',
  );
}

async function readShipmentRollup(client, id, definition, period, signal, priority) {
  const pageSize = definition.parameterSpec.gea_p98.maximum;
  const start = period.start.replaceAll('-', '');
  const end = period.endExclusive.replaceAll('-', '');
  let page;
  try {
    page = await client.read(
      id,
      {
        start,
        end_exclusive: end,
        ...(period.remainingStart
          ? { remaining_start: period.remainingStart.replaceAll('-', '') }
          : {}),
        page_size: pageSize,
        offset: 0,
      },
      { signal, priority, requiredColumns: definition.columns },
    );
  } catch (error) {
    if (signal?.aborted || !exceedsReadSizeLimit(error)) throw error;
    return null;
  }
  if (
    !page.rows.length ||
    Number(page.rows[0].page_scope_total) > pageSize ||
    page.dataStatus === 'partial' ||
    page.warnings?.length
  )
    return null;
  const { rows } = unpackAtomicPage(page, 1, pageSize);
  const seen = new Set();
  const monthly = definition.grain.includes('stat_month');
  let partial = false;
  for (const row of rows) {
    if (
      monthly &&
      (typeof row.stat_month !== 'string' ||
        !/^\d{4}(0[1-9]|1[0-2])$/.test(row.stat_month) ||
        row.stat_month + '01' < start ||
        row.stat_month + '01' >= end)
    )
      throw Error('历史发货月份超出请求范围');
    const key = JSON.stringify(definition.grain.map((field) => row[field]));
    if (seen.has(key)) throw Error('历史发货出现重复业务键，未采用不完整结果');
    seen.add(key);
    if (
      !/^[1-9]\d*$/.test(String(row.record_count)) ||
      !Number.isSafeInteger(Number(row.record_count))
    )
      throw Error('历史发货源记录数无效');
    partial ||=
      row.act_dl_qty_total === null ||
      row.act_dl_qty_all_total === null ||
      row.income_excl_tax_local_total === null;
  }
  return {
    rows,
    configVersion: page.configVersion,
    partial,
    warnings: partial
      ? [
          {
            code: 'METRIC_VALUE_UNAVAILABLE',
            message: '源值缺失、范围内存在多个原值或快照键重复；不可用值不能当作0',
          },
        ]
      : [],
  };
}

function projectShipment(rows, type, parameters, month, partial, warnings, version, prefix = '') {
  const records = rows.map((row) => {
    if (type === 'shipmentHistory') return coefficientRow(row, prefix);
    const value = (name) => row[prefix + name];
    const base = text(value('belong_base'));
    const code = text(value('material_code'));
    return {
      ...(type === 'historyAnnual'
        ? { 期间开始: parameters.start, 期间结束: parameters.end }
        : {
            月份:
              type === 'historyBatch'
                ? prefix
                  ? historyBatchMonth(value('shipment_date.month'))
                  : row.stat_month.slice(0, 4) + '-' + row.stat_month.slice(4)
                : month,
          }),
      基地: base,
      产品编码: code,
      产品名称: text(value('material_name')),
      大类: text(value('product_categ_name')),
      系列: '',
      物料组: text(value('material_group_name')),
      数量: number(value('act_dl_qty_total')),
      含赠品数量: number(value('act_dl_qty_all_total')),
      不含税收入: number(value('income_excl_tax_local_total')),
    };
  });
  return {
    rows: records,
    metadata: {
      ...(type === 'historyAnnual' ? parameters : { period: month }),
      partial,
      warnings,
      total: records.length,
      configVersion: version,
    },
  };
}

export async function readEvaluationInventory(draft, basis, months, signal) {
  const today = mpsBusinessDate();
  const viewDate = draft.shipment?.cutoff;
  const cutoff =
    isBusinessDate(viewDate) && viewDate >= draft.month + '-01' && viewDate < today
      ? viewDate
      : today;
  const cutoffMonth = cutoff.slice(0, 7);
  const lastMonth = months.at(-1);
  const read = (id, parameters, project, type = 'evaluationMovement') =>
    readFacts(id, parameters, signal, type)
      .then((result) => ({ ...result, rows: project(result.rows) }))
      .catch((error) => {
        signal.throwIfAborted();
        return { rows: [], error: error.message };
      });
  const [monthly, physical, transit] = await Promise.all([
    cutoffMonth >= draft.month
      ? read(
          'facts.inventory-movements',
          {
            start_month: draft.month + '-01',
            end_month: (lastMonth < cutoffMonth ? lastMonth : cutoffMonth) + '-01',
            cutoff,
          },
          (rows) =>
            rows.flatMap((row) => {
              const month = row.stock_month?.slice(0, 7);
              const sourceDate = row.source_date;
              if (
                !months.includes(month) ||
                !isBusinessDate(sourceDate) ||
                sourceDate.slice(0, 7) !== month ||
                sourceDate > cutoff
              )
                return [];
              return [
                {
                  month,
                  base: text(row.belong_base ?? null),
                  code: text(row.material_code ?? null),
                  sourceDate,
                  opening: optionalQuantity(row.begin_stock),
                  productionInbound: optionalQuantity(row.production_actual),
                  transferIn: optionalQuantity(row.transfer_in_actual),
                  transferOut: optionalQuantity(row.transfer_out_actual),
                },
              ];
            }),
        )
      : null,
    basis?.sourceKind === 'business' &&
    basis.draftId === draft.id &&
    ['ok', 'partial'].includes(basis.status) &&
    isCalendarMonthEnd(basis.cutoff)
      ? read(
          'facts.opening-physical',
          { cutoff: basis.cutoff },
          (rows) =>
            rows.map((row) => ({
              base: text(row.belong_base),
              code: text(row.material_code),
              opening: row.quantity === null ? null : number(row.quantity),
            })),
          'evaluationInventory',
        ).then((result) => ({ ...result, cutoff: basis.cutoff }))
      : null,
    cutoffMonth >= draft.month
      ? read(
          'facts.inventory-transit',
          {
            start_month: draft.month + '-01',
            cutoff,
            next_day: new Date(Date.parse(cutoff + 'T00:00:00Z') + 86400000)
              .toISOString()
              .slice(0, 10),
          },
          (rows) =>
            rows.flatMap((row) => {
              const month = row.arrival_month;
              const quantity = optionalQuantity(row.quantity);
              const sourceOrders = optionalQuantity(row.source_orders);
              return months.includes(month) &&
                month <= cutoffMonth &&
                quantity > 0 &&
                Number.isSafeInteger(sourceOrders) &&
                sourceOrders > 0
                ? [
                    {
                      month,
                      base: text(row.belong_base),
                      code: text(row.material_code),
                      quantity,
                      sourceOrders,
                    },
                  ]
                : [];
            }),
        )
      : null,
  ]);
  return { cutoff, monthly, physical, transit };
}

export async function readLatestShipmentDate(through, signal, priority) {
  if (!isBusinessDate(through)) throw Error('发货统计截止日期无效');
  const month = through.slice(0, 7);
  const result = await readFacts(
    'facts.shipment-latest',
    { month: month + '-01', month_end: through },
    signal,
    'shipmentDate',
    undefined,
    priority,
  );
  if (result.rows.length !== 1) throw Error('最新发货日期来源未返回唯一结果');
  const date = result.rows[0].latest_date;
  if (date !== null && (!isBusinessDate(date) || !date.startsWith(month + '-') || date > through))
    throw Error('源端最新发货日期无效或不属于当前统计月份');
  return {
    date,
    metadata: { month, configVersion: result.configVersion, readAt: new Date().toISOString() },
  };
}

export async function readShipmentInputs(cutoff, signal, priority) {
  if (!isBusinessDate(cutoff)) throw Error('发货输入须限定有效截止日期');
  const month = cutoff.slice(0, 7);
  const passed = Number(cutoff.slice(8));
  const [year, monthNumber] = month.split('-').map(Number);
  const totalDays = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const recentStart = `${month}-${String(Math.max(1, passed - 2)).padStart(2, '0')}`;
  const sourceDate = (date) =>
    isBusinessDate(date) && date.startsWith(month + '-') && date <= cutoff ? date : null;
  const result = await readFacts(
    'facts.shipment',
    { month: month + '-01', cutoff, recent_start: recentStart },
    signal,
    'shipment',
    undefined,
    priority,
  );
  return {
    ...result,
    metadata: {
      ...result.metadata,
      sourceTable:
        'ai_db.agents_ads_scm_base_sku_daily_plan_detail_d / ai_db.agents_scm_stock_detail_d',
    },
    rows: result.rows.map((row) => {
      const quantities = Object.fromEntries(
        ['shipped', 'prepped', 'unprepped', 'daily3', 'average', 'open', 'inbound'].map((field) => [
          field,
          row[field] === null ? null : number(row[field]),
        ]),
      );
      const transfer = (direction, label) => {
        const date = sourceDate(row[`transfer_${direction}_date`]);
        const value = number(row[`transfer_${direction}_qty`]);
        return {
          label,
          date,
          value,
          source: date
            ? `${date} 日度计划明细${number(row[`transfer_${direction}_adjusted`]) === 1 ? '纠偏计划' : '初版计划'}`
            : `当月截至${cutoff}无有效${label}数量，按0计算`,
          conflictingDays: number(row[`transfer_${direction}_conflicts`]),
        };
      };
      const transferIn = transfer('in', '调入计划');
      const transferOut = transfer('out', '调出计划');
      return {
        month,
        base: text(row.belong_base),
        code: text(row.material_code),
        name: text(row.material_name),
        category: '',
        series: text(row.series),
        group: text(row.product_item),
        ...quantities,
        openingStockDate: sourceDate(row.open_date),
        planConflicts: number(row.plan_conflicts ?? 0),
        monthOrder:
          row.month_order_qty == null
            ? number(row.plan_conflicts ?? 0) > 0
              ? null
              : 0
            : number(row.month_order_qty),
        monthOrderMissing: row.month_order_qty == null,
        rawAverage: row.raw_average === null ? null : number(row.raw_average),
        transferIn: transferIn.value,
        transferOut: transferOut.value,
        transferInSource: transferIn.source,
        transferOutSource: transferOut.source,
        transferInDate: transferIn.date,
        transferOutDate: transferOut.date,
        transferIssues: [transferIn, transferOut].filter((plan) => plan.conflictingDays > 0),
        remaining:
          quantities.inbound == null
            ? null
            : passed <= 1
              ? 0
              : Math.round((quantities.inbound / (passed - 1)) * (totalDays - passed)),
        shipmentMissingAsZero: true,
        sourceDays: number(row.source_days),
        duplicateDays: number(row.duplicate_days),
      };
    }),
  };
}

export async function readInventoryTargets(month, endMonth, signal, priority) {
  const result = await readFacts(
    'inventory-targets.detail',
    { start_month: month, end_month: endMonth },
    signal,
    'inventoryTargets',
    undefined,
    priority,
  );
  return {
    rows: result.rows.map((row) => ({
      month: text(row.target_month),
      base: text(row.belong_base),
      code: text(row.material_code),
      version: text(row.inventory_version),
      finalTarget: row.final_target_inventory === null ? null : number(row.final_target_inventory),
      dailyDemand:
        row.avg_daily_planned_demand === null ? null : number(row.avg_daily_planned_demand),
      finalTurnoverDays:
        row.final_target_turnover_days == null ? null : number(row.final_target_turnover_days),
      turnoverDaysValueCount: number(row.turnover_days_value_count),
      missingTurnoverDaysRows: number(row.missing_turnover_days_rows),
      sourceRows: number(row.source_rows),
      finalTargetValueCount: number(row.final_target_value_count),
      dailyDemandValueCount: number(row.daily_demand_value_count),
      missingTargetRows: number(row.missing_target_rows),
      missingDailyRows: number(row.missing_daily_rows),
      conflictFields: [
        ...(Number(row.final_target_value_count) > 1 ? ['finalTarget'] : []),
        ...(Number(row.daily_demand_value_count) > 1 ? ['dailyDemand'] : []),
        ...(Number(row.turnover_days_value_count) > 1 ? ['finalTurnoverDays'] : []),
      ],
    })),
    metadata: {
      ...result.metadata,
      sourceTable: 'ai_db.agents_scm_goods_inventory_turnover_data_m',
      readAt: new Date().toISOString(),
    },
  };
}

export async function readReportAmounts(month, signal) {
  const metadata = {
    period: month,
    sourceTable: 'ai_db.agents_scm_dws_scm_cust_plan_exe_di',
    originalSource: 'hive.dw.dws_scm_cust_plan_exe',
  };
  const element = document.getElementById('agent-sql-config');
  const config = element ? JSON.parse(element.textContent) : null;
  const definition = config?.queries['facts.report-amounts'];
  if (!definition)
    return {
      ...metadata,
      status: 'unconfigured',
      rows: [],
      error: '提报金额来源尚未配置，月初和最终计划金额待补',
    };
  try {
    const client = createMpsQueryClient(config);
    const result = await client.readAll(
      'facts.report-amounts',
      { month: month + '-01', page_size: 5000, offset: 0 },
      {
        signal,
        keyFields: definition.grain,
        requiredColumns: ['belong_base', 'material_code', 'ycplanamount', 'monthamount'],
        maxRows: 100000,
        priority: reportAmountPriority,
        atomicPages: Boolean(config.queries[definition.pagination?.atomicQuery]),
      },
    );
    return {
      ...metadata,
      status: 'ready',
      configVersion: result.configVersion,
      rows: result.rows.map((row) => ({
        月份: month,
        基地: text(row.belong_base),
        产品编码: text(row.material_code),
        月初计划金额: sourceAmount(row.ycplanamount),
        最终计划金额: sourceAmount(row.monthamount),
        缺项原因: [!row.belong_base ? '缺基地' : '', !row.material_code ? '缺产品编码' : '']
          .filter(Boolean)
          .join('；'),
      })),
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ...metadata, status: 'failed', rows: [], error: error.message };
  }
}
