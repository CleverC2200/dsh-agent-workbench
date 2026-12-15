import {
  documentedPendingWindows,
  documentedDailyDemand,
  documentedActiveOrderMonth,
  documentedOrderMonthWindow,
  documentedDeadlineSummary,
} from './operations-document-metrics.mjs';
import { shanghaiTime } from './order-metrics.mjs';
const key = (...values) => JSON.stringify(values);
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const number = (value) =>
  value === null || value === undefined || value === '' ? NaN : Number(value);
const skuPool = (sku) =>
  key(
    sku.supplyEntityKind === 'warehouse' ? 'warehouse' : 'base',
    sku.supplyEntityKind === 'warehouse' ? sku.supplyWarehouseCode : sku.pickup,
    sku.code,
  );
function index(rows, getKey) {
  const map = new Map();
  for (const row of rows) {
    const id = getKey(row);
    if (!id) continue;
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(row);
  }
  return map;
}
function entryPool(entry) {
  const kinds = new Set(entry.source.map((row) => row.plant_flag)),
    warehouses = new Set(entry.source.map((row) => row.warehouseid));
  if (kinds.size === 1 && kinds.has('工厂') && entry.quantity.base)
    return key('base', escape(entry.quantity.base), escape(entry.quantity.sku));
  if (
    kinds.size === 1 &&
    kinds.has('分仓') &&
    warehouses.size === 1 &&
    [...warehouses].every((value) => value != null && value !== '')
  )
    return key('warehouse', escape([...warehouses][0]), escape(entry.quantity.sku));
  return null;
}
export function bindDocumentedPendingShortages(data, cache, today, now = Date.now(), template) {
  bindReceivedOrders(data, cache, template, today);
  bindShipmentWindows(data, cache);
  bindWarehouseHistory(data, cache, today);
  for (const sku of data.sku ?? []) {
    const sales = number(sku.planSalesMonth),
      transfer = number(sku.planDcMonth);
    sku.avgDemand =
      Number.isFinite(sales) && Number.isFinite(transfer)
        ? documentedDailyDemand(sales + transfer, today)
        : NaN;
  }
  const controls = cache.get('stock.controls')?.rows;
  const baseControls = index(
    (controls ?? []).filter((row) => row.warehouse_class === '01'),
    (row) => key('base', escape(row.base), escape(row.sku)),
  );
  const warehouseControls = index(controls ?? [], (row) =>
    key('warehouse', escape(row.warehouse), escape(row.sku)),
  );
  if (controls)
    for (const sku of data.sku ?? []) {
      const rows =
        (sku.supplyEntityKind === 'warehouse' ? warehouseControls : baseControls).get(
          skuPool(sku),
        ) ?? [];
      sku.nonRestrictedStock =
        rows.length && rows.every((row) => Number.isFinite(number(row.unrestricted)))
          ? rows.reduce((sum, row) => sum + number(row.unrestricted), 0)
          : NaN;
      sku.frozenOnlyKnown =
        rows.length && rows.every((row) => Number.isFinite(number(row.frozen_known)))
          ? rows.reduce((sum, row) => sum + number(row.frozen_known), 0)
          : NaN;
      sku.inventoryControlCoverage = {
        qualityKnown: rows.reduce((sum, row) => sum + number(row.quality_known), 0),
        rows: rows.reduce((sum, row) => sum + number(row.source_rows), 0),
      };
    }
  const opened = cache.get('orders.opened')?.rows;
  if (opened)
    for (const base of data.baseProgress ?? []) {
      const rows = opened.filter(
        (row) => base.base === '合计' || escape(row.base || '归属未知') === base.base,
      );
      base.natOpen = rows.every((row) => Number.isFinite(number(row.quantity)))
        ? rows.reduce((sum, row) => sum + number(row.quantity), 0)
        : NaN;
      base.natOpenKnown = rows.some((row) => number(row.known_groups) > 0)
        ? rows.reduce((sum, row) => sum + (number(row.known_quantity) || 0), 0)
        : NaN;
      base.natOpenProg = base.planEval > 0 ? base.natOpen / base.planEval : NaN;
      base.documentedOpeningCoverage = {
        groups: rows.reduce((sum, row) => sum + number(row.source_groups), 0),
        known: rows.reduce((sum, row) => sum + number(row.known_groups), 0),
      };
    }
  if (!Array.isArray(data.documentedPendingGroups)) return;
  bindDemandDays(data, today);
  if (controls) bindWaitingTransfers(data, controls);
  for (const base of data.baseProgress ?? []) {
    const groups = data.documentedPendingGroups.filter(
      (entry) => base.base === '合计' || escape(entry.quantity.base || '归属未知') === base.base,
    );
    Object.assign(base, documentedDeadlineSummary(groups, now));
  }
  const pendingByOrganization = new Map();
  for (const entry of data.documentedPendingGroups) {
    const organizations = new Set(
      entry.source.map((row) =>
        key(
          escape(row.region_name),
          escape(row.province_region_name),
          escape(row.sales_group_name),
        ),
      ),
    );
    for (const organization of organizations) {
      if (!pendingByOrganization.has(organization)) pendingByOrganization.set(organization, []);
      pendingByOrganization
        .get(organization)
        .push({ ...entry, scopeKnown: organizations.size === 1 });
    }
  }
  for (const region of data.areaProgress ?? []) {
    const entries =
      pendingByOrganization.get(key(region.region, region.province, region.salesGroup)) ?? [];
    Object.assign(region, documentedDeadlineSummary(entries, now));
    Object.assign(region, {
      order: region.orderTotal,
      open: region.natOpen,
      ship: region.natShip,
      shipProg: region.natShipProg,
      unopen: region.unopened,
    });
  }
  const pools = new Map();
  const addPool = (id, stock) => {
    if (!pools.has(id)) pools.set(id, []);
    pools.get(id).push(stock);
  };
  for (const row of cache.get('stock.sku')?.rows ?? [])
    addPool(key('base', escape(row.base), escape(row.sku)), {
      available: Number(row.source_rows) === 1 ? number(row.available_qty) : NaN,
      date: row.stock_date,
    });
  for (const row of cache.get('supply.branch')?.rows ?? [])
    addPool(key('warehouse', escape(row.warehouse_code), escape(row.sku)), {
      available: Number(row.source_rows) === 1 ? number(row.available) : NaN,
      date: null,
    });
  const groups = new Map();
  let unresolved = 0;
  for (const entry of data.documentedPendingGroups) {
    const source = entry.source,
      kinds = new Set(source.map((row) => row.plant_flag)),
      warehouses = new Set(source.map((row) => row.warehouseid));
    let id;
    if (kinds.size === 1 && kinds.has('工厂') && entry.quantity.base)
      id = key('base', escape(entry.quantity.base), escape(entry.quantity.sku));
    else if (
      kinds.size === 1 &&
      kinds.has('分仓') &&
      warehouses.size === 1 &&
      !warehouses.has(null) &&
      !warehouses.has(undefined) &&
      !warehouses.has('')
    )
      id = key('warehouse', escape([...warehouses][0]), escape(entry.quantity.sku));
    if (!id) {
      unresolved++;
      continue;
    }
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  let valued = 0;
  for (const sku of data.sku) {
    for (const field of [
      'lackNow',
      'lackToday',
      'lack5d',
      'lackAll',
      'lackOrdersToday',
      'lackOrders5d',
      'lackOrdersAll',
    ])
      sku[field] = NaN;
    const id =
      sku.supplyEntityKind === 'warehouse'
        ? key('warehouse', sku.supplyWarehouseCode, sku.code)
        : key('base', sku.pickup, sku.code);
    const entries = groups.get(id),
      stock = pools.get(id);
    if (!entries?.length || stock?.length !== 1 || !Number.isFinite(stock[0].available)) continue;
    const byQuantity = new Map(entries.map((entry) => [entry.quantity, entry.source]));
    const windows = documentedPendingWindows(
      entries.map((entry) => entry.quantity),
      (quantity) => byQuantity.get(quantity),
      today,
      now,
    );
    for (const [window, field] of [
      ['now', 'lackNow'],
      ['day', 'lackToday'],
      ['five', 'lack5d'],
      ['all', 'lackAll'],
    ])
      sku[field] = Number.isFinite(windows[window].demand)
        ? Math.min(stock[0].available - windows[window].demand, 0)
        : NaN;
    sku.lackOrdersToday = windows.day.orders;
    sku.lackOrders5d = windows.five.orders;
    sku.lackOrdersAll = windows.all.orders;
    sku.documentedShortage = {
      available: stock[0].available,
      stockDate: stock[0].date,
      asOf: new Date(now).toISOString(),
      windows,
    };
    if (Number.isFinite(sku.lackNow)) valued++;
  }
  data.documentedShortage = {
    asOf: new Date(now).toISOString(),
    date: today,
    unresolvedGroups: unresolved,
    pools: groups.size,
    valuedPools: valued,
  };
  if (data.sku.some((sku) => sku.lackNow < 0)) {
    data.liveCharts ??= [];
    if (!data.liveCharts.includes('c_short_top')) data.liveCharts.push('c_short_top');
  }
}

function bindWarehouseHistory(data, cache, today) {
  const rows = cache.get('orders.opened.warehouse')?.rows;
  if (!rows) return;
  const grouped = index(rows, (row) =>
    key(escape(row.base), escape(row.warehouse), String(row.day ?? '').slice(0, 10)),
  );
  const start = Date.parse(today + 'T00:00:00Z');
  let warehouses = 0;
  for (const warehouse of data.warehouse ?? []) {
    let knownDates = 0;
    for (let offset = 0; offset <= 10; offset++) {
      const day = new Date(start - offset * 86400000).toISOString().slice(0, 10);
      const matched = grouped.get(key(warehouse.base, warehouse.code, day)) ?? [];
      const quantity = matched.length === 1 ? number(matched[0].known_quantity) : NaN;
      const known = matched.length === 1 ? number(matched[0].known_groups) : NaN;
      const value = known > 0 && Number.isFinite(quantity) ? quantity : NaN;
      warehouse.total[offset === 0 ? 'todayOpen' : 't' + offset] = value;
      if (Number.isFinite(value)) knownDates++;
    }
    warehouse.documentedOpeningHistory = { knownDates, totalDates: 11, complete: false };
    if (knownDates) warehouses++;
  }
  if (warehouses) {
    data.liveCharts ??= [];
    if (!data.liveCharts.includes('wd_trend')) data.liveCharts.push('wd_trend');
  }
}

function bindShipmentWindows(data, cache) {
  const shipments = cache.get('orders.shipment')?.rows;
  if (!shipments) return;
  const sum = (rows, field) =>
    rows.every((row) => Number.isFinite(number(row[field])))
      ? rows.reduce((total, row) => total + number(row[field]), 0)
      : NaN;
  const known = (rows, field, coverage) => {
    const selected = rows.filter(
      (row) => number(row[coverage]) > 0 && Number.isFinite(number(row[field])),
    );
    return selected.length ? selected.reduce((total, row) => total + number(row[field]), 0) : NaN;
  };
  for (const base of data.baseProgress ?? []) {
    const rows = shipments.filter(
      (row) => base.base === '合计' || escape(row.base || '归属未知') === base.base,
    );
    base.natShip = sum(rows, 'monthly');
    base.natShipKnown = known(rows, 'monthly_known', 'monthly_coverage');
    base.natShipProg = base.planEval > 0 ? base.natShip / base.planEval : NaN;
    base.documentedShipmentCoverage = {
      known: sum(rows, 'monthly_coverage'),
      total: sum(rows, 'source_groups'),
    };
  }
  const physical = index(shipments, (row) =>
    key(row.pool_kind, escape(row.pool_code), escape(row.sku)),
  );
  const pickupByWarehouse = new Map(
    (cache.get('supply.pickup')?.rows ?? []).map((row) => [String(row.warehouse), row.pickup]),
  );
  const destinations = new Map();
  for (const row of cache.get('stock.controls')?.rows ?? []) {
    const pickup = pickupByWarehouse.get(String(row.warehouse));
    if (!pickup) continue;
    const id = key(escape(pickup), escape(row.sku));
    if (!destinations.has(id)) destinations.set(id, new Set());
    const pool =
      row.warehouse_class === '01'
        ? key('base', escape(row.base), escape(row.sku))
        : row.warehouse_class === '20'
          ? key('warehouse', escape(row.warehouse), escape(row.sku))
          : null;
    destinations.get(id).add(pool);
  }
  const defaults = new Map(),
    unknownDefaultSkus = new Set();
  for (const row of cache.get('orders.shipment.default')?.rows ?? []) {
    const candidates = destinations.get(key(escape(row.pickup), escape(row.sku)));
    if (candidates?.size !== 1 || candidates.has(null)) {
      if (number(row.recent) !== 0) unknownDefaultSkus.add(escape(row.sku));
      continue;
    }
    const id = [...candidates][0];
    if (!defaults.has(id)) defaults.set(id, []);
    defaults.get(id).push(row);
  }
  for (const sku of data.sku ?? []) {
    const rows = physical.get(skuPool(sku)) ?? [];
    sku.avgShip30 = sum(rows, 'recent') / 30;
    sku.avgShipRecentKnown = known(rows, 'recent_known', 'recent_coverage') / 30;
    sku.shipmentAverageCoverage = {
      known: sum(rows, 'recent_coverage'),
      total: sum(rows, 'source_groups'),
    };
    const byDefault = defaults.get(skuPool(sku));
    sku.avgShipDefault =
      byDefault && !unknownDefaultSkus.has(sku.code) ? sum(byDefault, 'recent') / 30 : NaN;
    sku.avgShipDefaultKnown = byDefault
      ? known(byDefault, 'recent_known', 'recent_coverage') / 30
      : NaN;
  }
}

function bindWaitingTransfers(data, controls) {
  const warehouses = index(controls, (row) => key(row.warehouse, escape(row.sku)));
  const totals = new Map(),
    unknownSkus = new Set();
  let unresolved = 0;
  for (const entry of data.documentedPendingGroups) {
    const flags = entry.source.map((row) =>
      row.cust_type == null ? null : row.cust_type === 'nbkhwl',
    );
    if (flags.every((flag) => flag === false)) continue;
    const receivers = new Set(entry.source.map((row) => row.receive_wh));
    const rows =
      receivers.size === 1
        ? (warehouses.get(key([...receivers][0], escape(entry.quantity.sku))) ?? [])
        : [];
    const ids = new Set(
      rows.map((row) =>
        row.warehouse_class === '01'
          ? key('base', escape(row.base), escape(row.sku))
          : row.warehouse_class === '20'
            ? key('warehouse', escape(row.warehouse), escape(row.sku))
            : null,
      ),
    );
    const quantity = number(entry.quantity.adjusted_qty);
    if (
      !flags.every((flag) => flag === true) ||
      receivers.has(null) ||
      receivers.has(undefined) ||
      receivers.has('') ||
      ids.size !== 1 ||
      ids.has(null) ||
      !Number.isFinite(quantity)
    ) {
      unresolved++;
      unknownSkus.add(escape(entry.quantity.sku));
      continue;
    }
    const id = [...ids][0];
    totals.set(id, (totals.get(id) ?? 0) + quantity);
  }
  for (const sku of data.sku ?? [])
    sku.waitDc = unknownSkus.has(sku.code) ? NaN : (totals.get(skuPool(sku)) ?? 0);
  data.documentedWaitingTransfers = { unresolvedGroups: unresolved, mappedPools: totals.size };
}

function bindDemandDays(data, today) {
  const start = Date.parse(today + 'T00:00:00+08:00');
  const pendingByPool = index(data.documentedPendingGroups, entryPool),
    openedByPool = index(data.documentedOpenedGroups ?? [], entryPool);
  const sum = (entries, field, predicate) => {
    let total = 0;
    for (const entry of entries) {
      const flags = entry.source.map(predicate);
      if (flags.some((flag) => flag === null) || (flags.some(Boolean) && !flags.every(Boolean)))
        return NaN;
      if (!flags.every(Boolean)) continue;
      const value = number(entry.quantity[field]);
      if (!Number.isFinite(value)) return NaN;
      total += value;
    }
    return total;
  };
  const sales = (row) =>
    row.cust_type == null
      ? null
      : ['jxs', 'kajxs', 'kamd', 'dc', 'hwkh', 'nbkh'].includes(row.cust_type);
  const transfer = (row) => (row.cust_type == null ? null : row.cust_type === 'nbkhwl');
  const openedState = (row) =>
    ['已开未派', '已派未到', '装车中', '备单完毕', '提货中'].includes(row.prapare_order_status)
      ? true
      : null;
  const dated = (predicate) => (row) => {
    const time = shanghaiTime(row.lastbillingdate);
    return time === null ? null : predicate(time);
  };
  for (const sku of data.sku ?? []) {
    const pending = pendingByPool.get(skuPool(sku)) ?? [];
    const opened = openedByPool.get(skuPool(sku)) ?? [];
    const current = dated((time) => time < start + 86400000);
    sku.unopenSales = sum(pending, 'adjusted_qty', (row) => {
      const date = current(row),
        type = sales(row);
      return date === null || type === null ? null : date && type;
    });
    sku.unopenDc = sum(pending, 'adjusted_qty', (row) => {
      const date = current(row),
        type = transfer(row);
      return date === null || type === null ? null : date && type;
    });
    sku.openUnship = sum(opened, 'allocated_qty', openedState);
    sku.openUnshipSales = sum(opened, 'allocated_qty', (row) =>
      openedState(row) === null ? null : sales(row),
    );
    sku.openUnshipDc = sum(opened, 'allocated_qty', (row) =>
      openedState(row) === null ? null : transfer(row),
    );
    sku.demandToday = sum(pending, 'adjusted_qty', current);
    for (let offset = 1; offset <= 4; offset++)
      sku['d' + offset] = sum(
        pending,
        'adjusted_qty',
        dated(
          (time) => time >= start + offset * 86400000 && time < start + (offset + 1) * 86400000,
        ),
      );
    sku.d5p = sum(
      pending,
      'adjusted_qty',
      dated((time) => time >= start + 5 * 86400000),
    );
  }
}

function bindReceivedOrders(data, cache, template, today) {
  const received = cache.get('orders.received')?.rows;
  if (!received) return;
  const reportingPeriod = documentedOrderMonthWindow(
    documentedActiveOrderMonth(today, today.slice(0, 7) + '-01'),
  );
  const receivedByPool = index(received, (row) =>
    key(row.pool_kind, escape(row.pool_code), escape(row.sku)),
  );
  if (template) {
    const existing = new Set((data.sku ?? []).map(skuPool));
    for (const row of received) {
      if (!row.sku || !row.pool_code || !['base', 'warehouse'].includes(row.pool_kind)) continue;
      const id = key(row.pool_kind, escape(row.pool_code), escape(row.sku));
      if (existing.has(id)) continue;
      const sku = Object.assign(template('sku'), {
        pickup:
          row.pool_kind === 'base'
            ? escape(row.pool_code)
            : '仓点〔' + escape(row.pool_code) + '〕',
        code: escape(row.sku),
        name: escape(row.sku),
      });
      if (row.pool_kind === 'warehouse')
        Object.assign(sku, {
          supplyEntityKind: 'warehouse',
          supplyWarehouseCode: escape(row.pool_code),
          supplyBase: escape(row.base),
        });
      data.sku.push(sku);
      existing.add(id);
    }
  }
  const sum = (rows, field) =>
    rows.every((row) => Number.isFinite(number(row[field])))
      ? rows.reduce((total, row) => total + number(row[field]), 0)
      : NaN;
  const knownSum = (rows, field, coverage) => {
    let total = 0,
      known = 0;
    for (const row of rows) {
      const count = number(row[coverage]);
      if (!Number.isSafeInteger(count) || count < 0) return NaN;
      if (count === 0) continue;
      const value = number(row[field]);
      if (!Number.isFinite(value)) return NaN;
      known += count;
      total += value;
    }
    return known ? total : NaN;
  };
  const regional = cache.get('orders.received.region')?.rows;
  if (regional)
    for (const region of data.areaProgress ?? []) {
      const rows = regional.filter(
        (row) =>
          escape(row.region) === region.region &&
          escape(row.province) === region.province &&
          escape(row.sales_group) === region.salesGroup,
      );
      region.orderTotal = sum(rows, 'reporting_ordered');
      region.orderedKnown = knownSum(rows, 'reporting_known_ordered', 'reporting_known_groups');
      region.natOrder = sum(rows, 'natural_ordered');
      region.naturalOrderedKnown = knownSum(rows, 'natural_known_ordered', 'natural_known_groups');
      region.orderCovered = sum(rows, 'reporting_known_groups');
      region.orderSourceRows = sum(rows, 'source_groups');
      region.orderProg = NaN;
      region.natOrderProg = NaN;
      region.natShip = NaN;
      region.natShipProg = NaN;
      region.documentedOrderCoverage = {
        groups: region.orderSourceRows,
        reportingKnown: region.orderCovered,
      };
    }
  for (const base of data.baseProgress ?? []) {
    const rows = received.filter(
      (row) => base.base === '合计' || escape(row.base || '归属未知') === base.base,
    );
    base.orderTotal = sum(rows, 'reporting_ordered');
    base.reportingOrderedKnown = knownSum(
      rows,
      'reporting_known_ordered',
      'reporting_known_groups',
    );
    base.orderedKnown = base.reportingOrderedKnown;
    base.orderSourceRows = sum(rows, 'source_groups');
    base.orderCovered = sum(rows, 'reporting_known_groups');
    base.natOrder = sum(rows, 'natural_ordered');
    base.naturalOrderedKnown = knownSum(rows, 'natural_known_ordered', 'natural_known_groups');
    base.orderProg = base.planEval > 0 ? base.orderTotal / base.planEval : NaN;
    base.natOrderProg = base.planEval > 0 ? base.natOrder / base.planEval : NaN;
    base.documentedOrderCoverage = {
      reportingPeriod,
      groups: sum(rows, 'source_groups'),
      naturalKnown: sum(rows, 'natural_known_groups'),
      reportingKnown: sum(rows, 'reporting_known_groups'),
    };
    base.legacyPlanShipment = base.natShip;
    base.natShip = NaN;
    base.natShipProg = NaN;
  }
  const pools = new Map();
  const add = (id, value) => {
    if (!pools.has(id)) pools.set(id, []);
    pools.get(id).push(value);
  };
  for (const row of cache.get('stock.sku')?.rows ?? [])
    add(
      key('base', escape(row.base), escape(row.sku)),
      Number(row.source_rows) === 1 ? number(row.available_qty) : NaN,
    );
  for (const row of cache.get('supply.branch')?.rows ?? [])
    add(
      key('warehouse', escape(row.warehouse_code), escape(row.sku)),
      Number(row.source_rows) === 1 ? number(row.available) : NaN,
    );
  for (const sku of data.sku ?? []) {
    const kind = sku.supplyEntityKind === 'warehouse' ? 'warehouse' : 'base';
    const code = kind === 'warehouse' ? sku.supplyWarehouseCode : sku.pickup;
    const rows = receivedByPool.get(key(kind, code, sku.code)) ?? [];
    const availability = pools.get(key(kind, code, sku.code));
    sku.cumOrder = sum(rows, 'backup_qty');
    sku.cumOrderKnown = knownSum(rows, 'known_backup_qty', 'backup_known_groups');
    const demand = sum(rows, 'raw_demand');
    sku.allOrderLack =
      availability?.length === 1 && Number.isFinite(availability[0]) && Number.isFinite(demand)
        ? Math.min(availability[0] - demand, 0)
        : NaN;
    sku.allOrderUnprepared =
      rows.length === 1 ? number(rows[0].raw_orders) : rows.length === 0 ? 0 : NaN;
    sku.documentedReceived = {
      groups: sum(rows, 'source_groups'),
      rawKnown: sum(rows, 'raw_known_groups'),
      demand,
    };
  }
}
