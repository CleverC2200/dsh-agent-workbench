import { provinceCancellationReasonsSql } from './province-cancellation-reasons.mjs';
import { rowPacketSql } from '../shared/row-packets.mjs';
import {
  provinceColumns,
  provinceKeys,
  workbenchPeriodPacketSize,
} from './period-summary-contract.mjs';
import {
  baseChangesSql,
  baseCancellationChangesSql,
  baseAmendmentChangesSql,
  customersSql,
  ordersSql,
  provinceOrdersSql,
  provinceOntimeSql,
  fulfillmentGroupSql,
  ontimeSql,
  ontimeAgentSummarySql,
  ontimeAgentDetailsSql,
} from './document-queries.mjs';
import { ontimeMetricContract } from './ontime-queries.mjs';
import { workbenchBaseSql } from './base-scope.mjs';
import { cancellationPartitionSql } from './cancellation-partitions.mjs';
import {
  amendmentMetricContract,
  amendmentReductionSql,
  skuAmendmentEventsSql,
  provinceAmendmentOrderCountSql,
} from './sku-amendments.mjs';
import { missingPlanPolicySql, selectedPlanSql } from './plan-policy.mjs';

const attributionSources = `SELECT belong_base,material_code,director,product_item,header_addtime AS attribution_date FROM agents_scm_execute_detail_d
          WHERE header_addtime>=:gea_p1 AND header_addtime<:gea_p2
        UNION ALL SELECT d.belong_base,d.material_code,d.director,d.product_item,d.order_close_time AS attribution_date
          FROM agents_scm_execute_detail_d d
          WHERE d.order_close_time>=:gea_p1 AND d.order_close_time<:gea_p2
        UNION ALL SELECT belong_base,material_code,director,product_item,header_addtime AS attribution_date FROM agents_scm_execute_detail_hourly_d
          WHERE header_addtime>=:gea_p1 AND header_addtime<:gea_p2
        UNION ALL SELECT belong_base,material_code,NULL AS director,product_item,the_date AS attribution_date FROM agents_scm_stock_detail_d
          WHERE the_date>=:gea_p1 AND the_date<:gea_p2
        UNION ALL SELECT belong_base,new_material_code AS material_code,NULL AS director,pinxiang AS product_item,fromorderno_month AS attribution_date FROM agents_order_execute_isontime_mi
          WHERE fromorderno_month>=:gea_p1 AND fromorderno_month<:gea_p2`;

const directorSku = (base, sku) => `CASE WHEN ${base}='郑州' THEN ${sku} ELSE '' END`;
const directorSources = ['agents_scm_execute_detail_d', 'agents_scm_execute_detail_hourly_d']
  .flatMap((table) => [
    `SELECT DISTINCT belong_base,material_code,NULLIF(TRIM(director),'') AS director
      FROM ${table} WHERE belong_base='郑州' AND NULLIF(TRIM(director),'') IS NOT NULL`,
    `SELECT DISTINCT belong_base,'' AS material_code,NULLIF(TRIM(director),'') AS director
      FROM ${table} WHERE belong_base<>'郑州' AND NULLIF(TRIM(director),'') IS NOT NULL`,
  ])
  .join(' UNION ');
const directorAttributions = `SELECT DISTINCT d.belong_base,d.material_code,g.director,d.product_item
  FROM (${attributionSources}) d LEFT JOIN (${directorSources}) g
    ON g.belong_base=d.belong_base AND g.material_code=${directorSku('d.belong_base', 'd.material_code')}
  UNION SELECT belong_base,material_code,director,NULL AS product_item FROM (${directorSources}) global_directors`;

const dictionary = `SELECT material_code AS sku,
  CASE WHEN COUNT(DISTINCT product_categ_name)=1 THEN MAX(product_categ_name) END AS category,
  CASE WHEN COUNT(DISTINCT material_group_name)=1 THEN MAX(material_group_name) END AS item
  FROM agents_scm_material_in_out_summary_d GROUP BY material_code`;

const stockProjection = (
  includeMaterial = false,
) => `SELECT COALESCE(s.belong_base,b.belong_base) AS base,COALESCE(s.material_code,b.material_code) AS sku,
      d.category,${includeMaterial ? 'd.item AS material,' : ''}COALESCE(s.item,b.item) AS item,COALESCE(s.name,b.name) AS name,
      COALESCE(b.stock_date,s.stock_date) AS stock_date,s.plan_month_offset,s.source_rows,b.available,b.inventory,b.aged,s.sales_plan,s.transfer_plan,
      NULL AS daily_demand,
      b.inventory AS national_inventory,s.sales_plan AS national_sales_plan,
      CASE WHEN b.stock_date IS NOT NULL THEN 1 ELSE 0 END AS national_stock_records,
      CASE WHEN s.source_rows IS NOT NULL THEN 1 ELSE 0 END AS national_plan_records,
      COALESCE(b.invalid,0) AS national_stock_invalid,
      CASE WHEN s.source_rows>1 THEN 1 ELSE COALESCE(s.sales_invalid,0) END AS national_plan_invalid,
      s.transfer_plan AS base_transfer_plan,
      CASE WHEN s.source_rows>1 THEN 1 ELSE COALESCE(s.sales_invalid,0)+COALESCE(s.transfer_invalid,0) END AS base_plan_invalid,
      CASE WHEN b.inventory IS NULL OR b.invalid>0 OR s.source_rows IS NULL OR s.sales_invalid>0 OR s.transfer_invalid>0 THEN 1 ELSE 0 END AS invalid
`;

const salesPlan = selectedPlanSql(
  'main_sales_plan_v1',
  'main_sales_plan_adj',
  'roll_sales_plan',
  'next_month_sales_plan',
);
const transferPlan = selectedPlanSql(
  'transfer_out_plan_v1',
  'transfer_out_plan_adj',
  'transfer_out_plan_roll',
  'next_month_out_plan',
);
const stockPlans = `SELECT belong_base,material_code,MAX(product_item) AS item,MAX(material_name) AS name,
        COUNT(*) AS source_rows,CAST(MAX(the_date) AS CHAR) AS stock_date,
        MAX(${selectedPlanSql('0', '0', '1', '1')}) AS plan_month_offset,
        SUM(CASE WHEN (${salesPlan}) IS NULL OR (${salesPlan})<0 THEN 1 ELSE 0 END) AS sales_invalid,
        SUM(CASE WHEN (${transferPlan}) IS NULL OR (${transferPlan})<0 THEN 1 ELSE 0 END) AS transfer_invalid,
        SUM(${salesPlan}) AS sales_plan,
        SUM(${transferPlan}) AS transfer_plan
        FROM agents_scm_stock_detail_d CROSS JOIN (${missingPlanPolicySql}) plan_policy
        WHERE the_date=(SELECT MAX(the_date) FROM agents_scm_stock_detail_d WHERE the_date>=:gea_p1 AND the_date<:gea_p2)
        GROUP BY belong_base,material_code`;

const stockBatches = `SELECT belong_base,material_code,MAX(material_name) AS name,NULL AS item,
        CONCAT(SUBSTRING(MAX(month_date),1,4),'-',SUBSTRING(MAX(month_date),5,2),'-',SUBSTRING(MAX(month_date),7,2)) AS stock_date,
        CASE WHEN COUNT(*)=1 THEN MAX(available_qty) END AS available,
        CASE WHEN COUNT(*)=1 THEN MAX(live_qty) END AS inventory,
        CASE WHEN COUNT(*)=1 THEN MAX(aged_qty) END AS aged,
        CASE WHEN COUNT(*)<>1 OR COUNT(live_qty)<>COUNT(*) THEN 1 ELSE 0 END AS invalid
        FROM (SELECT belong_base,material_code,material_name,
          REPLACE(CAST(the_date AS CHAR),'-','') AS month_date,
          available_stock AS available_qty,current_stock AS live_qty,current_stock_60 AS aged_qty
          FROM agents_scm_stock_detail_d) production_sales
        WHERE month_date=REPLACE(CAST((SELECT MAX(the_date) FROM agents_scm_stock_detail_d WHERE the_date>=:gea_p1 AND the_date<:gea_p2) AS CHAR),'-','')
        GROUP BY belong_base,material_code`;
const stockJoin = (inventoryOnly = false, scoped = false, includeMaterial = false) =>
  stockProjection(includeMaterial) +
  (inventoryOnly
    ? ` FROM stock_batches b LEFT JOIN stock_plans s`
    : ` FROM stock_plans s LEFT JOIN stock_batches b`) +
  ` ON (b.belong_base=s.belong_base OR (b.belong_base IS NULL AND s.belong_base IS NULL)) AND b.material_code=s.material_code
      LEFT JOIN stock_dictionary d ON d.sku=COALESCE(s.material_code,b.material_code)` +
  (scoped
    ? ` WHERE (:gea_p900='' OR ${workbenchBaseSql('COALESCE(s.belong_base,b.belong_base)')}=:gea_p900)` +
      (inventoryOnly ? ' AND s.source_rows IS NULL' : '')
    : inventoryOnly
      ? ' WHERE s.source_rows IS NULL'
      : '');

const ageBase = workbenchBaseSql('b.belong_base');

export const workbenchQueries = {
  'ontime.agent.summary': {
    scoped: true,
    metricContract: ontimeMetricContract,
    columns: ['numerator', 'denominator', 'known', 'pending', 'late'],
    sql: ontimeAgentSummarySql,
  },
  'ontime.agent.details': {
    scoped: true,
    metricContract: ontimeMetricContract,
    keys: ['order_no'],
    columns: ['order_no', 'customer', 'arrival_date', 'ontime', 'invalid'],
    sql: ontimeAgentDetailsSql,
  },
  'amendment.summary': {
    scoped: true,
    metricContract: amendmentMetricContract,
    columns: ['numerator', 'denominator', 'records', 'invalid', 'change_observations'],
    sql: `SELECT CASE WHEN SUM(invalid_change)=0 THEN SUM(change_numerator) END AS numerator,
      CASE WHEN SUM(invalid_denominator)=0 THEN SUM(change_denominator) END AS denominator,
      COUNT(*) AS records,SUM(invalid_change) AS invalid,SUM(change_observed) AS change_observations
      FROM (${skuAmendmentEventsSql()}) approved_events`,
  },
  'amendment.details': {
    scoped: true,
    metricContract: amendmentMetricContract,
    keys: ['executeorderno', 'cust_code', 'material_code', 'effective_qty', 'change_order_qty'],
    columns: [
      'executeorderno',
      'cust_order_no',
      'cust_code',
      'cust_name',
      'material_code',
      'header_addtime',
      'shipped_at',
      'pickup_point',
      'change_order_qty',
      'dms_last_update_qty',
      'need_qty_origin',
      'effective_qty',
      'changed_quantity',
    ],
    sql: `SELECT executeorderno,cust_order_no,cust_code,cust_name,material_code,header_addtime,shipped_at,pickup_point,change_order_qty,dms_last_update_qty,need_qty_origin,effective_qty,
      ${amendmentReductionSql()} AS changed_quantity
      FROM (${skuAmendmentEventsSql({ stage: 'lines' })}) approved_lines`,
  },
  orders: {
    keys: ['base', 'category', 'item', 'sku'],
    columns: [
      'base',
      'category',
      'item',
      'sku',
      'name',
      'demand',
      'shortage',
      'sample_demand',
      'sample_shortage',
      'sample_records',
      'records',
      'invalid',
      'missing_ship_date',
      'unmatched_order',
      'missing_trace',
      'missing_ship_time',
    ],
    sql: ordersSql,
    scoped: true,
  },
  ontime: {
    keys: ['order_no', 'customer'],
    columns: ['order_no', 'customer', 'ontime', 'arrival_date', 'invalid', 'members'],
    sql: ontimeSql,
    scoped: true,
  },
  changes: {
    keys: ['kind', 'region', 'province', 'base'],
    columns: [
      'kind',
      'region',
      'province',
      'numerator',
      'denominator',
      'records',
      'invalid',
      'sample_numerator',
      'sample_denominator',
      'sample_records',
      'unknown_quantity',
      'base',
      'change_observations',
    ],
    sql: baseChangesSql,
    scoped: true,
  },
  customers: {
    keys: ['region', 'province', 'customer'],
    columns: [
      'region',
      'province',
      'customer',
      'name',
      'numerator',
      'denominator',
      'records',
      'invalid',
      'unknown_quantity',
      'change_observations',
    ],
    sql: customersSql,
    scoped: true,
  },
  stock: {
    keys: ['base', 'sku'],
    columns: [
      'base',
      'sku',
      'category',
      'item',
      'name',
      'stock_date',
      'plan_month_offset',
      'source_rows',
      'available',
      'inventory',
      'aged',
      'sales_plan',
      'transfer_plan',
      'daily_demand',
      'invalid',
      'national_inventory',
      'national_sales_plan',
      'national_stock_records',
      'national_plan_records',
      'national_stock_invalid',
      'national_plan_invalid',
      'base_transfer_plan',
      'base_plan_invalid',
    ],
    sql:
      `WITH stock_plans AS (${stockPlans}), stock_batches AS (${stockBatches}),
      stock_dictionary AS (${dictionary}) ` +
      stockJoin() +
      ' UNION ALL ' +
      stockJoin(true),
  },
  ageDate: {
    scoped: true,
    columns: ['day'],
    sql: `SELECT REPLACE(CAST(MAX(b.the_date) AS CHAR),'-','') AS day FROM agents_scm_stock_detail_d b
      WHERE (:gea_p900='' OR ${ageBase}=:gea_p900)
        AND REPLACE(CAST(b.the_date AS CHAR),'-','')>=:gea_p1
        AND REPLACE(CAST(b.the_date AS CHAR),'-','')<:gea_p2`,
  },
  ages: {
    scoped: true,
    keys: ['base', 'sku'],
    columns: [
      'base',
      'sku',
      'category',
      'item',
      'snapshot_date',
      'stock_qty',
      'aged_qty',
      'records',
      'excluded',
      'invalid',
    ],
    sql: `SELECT ${ageBase} AS base,b.material_code AS sku,MAX(d.category) AS category,
        CASE WHEN MAX(s.names)>1 THEN NULL ELSE COALESCE(MAX(s.item),MAX(m.item)) END AS item,
      MAX(b.dt) AS snapshot_date,
      SUM(b.inv_qty) AS stock_qty,
      SUM(b.current_stock_60) AS aged_qty,
      COUNT(*) AS records,SUM(CASE WHEN b.inv_qty=0 THEN 1 ELSE 0 END) AS excluded,
      SUM(b.source_invalid) AS invalid
      FROM (SELECT belong_base,material_code,REPLACE(CAST(the_date AS CHAR),'-','') AS dt,
        CASE WHEN COUNT(*)=1 THEN MAX(current_stock) END AS inv_qty,
        CASE WHEN COUNT(*)=1 THEN MAX(current_stock_60) END AS current_stock_60,
        CASE WHEN COUNT(*)<>1 OR COUNT(current_stock)<>COUNT(*) OR COUNT(current_stock_60)<>COUNT(*) THEN 1 ELSE 0 END AS source_invalid
        FROM agents_scm_stock_detail_d GROUP BY belong_base,material_code,the_date) b
      LEFT JOIN (${dictionary}) d ON d.sku=b.material_code
      LEFT JOIN (SELECT material_code AS sku,
        COUNT(DISTINCT NULLIF(TRIM(product_item),'')) AS names,
        CASE WHEN COUNT(DISTINCT NULLIF(TRIM(product_item),''))=1 THEN MAX(NULLIF(TRIM(product_item),'')) END AS item
        FROM agents_scm_stock_detail_d WHERE the_date=:gea_p4 GROUP BY material_code) s ON s.sku=b.material_code
      LEFT JOIN (SELECT new_material_code AS sku,
        CASE WHEN COUNT(DISTINCT NULLIF(TRIM(pinxiang),''))=1 THEN MAX(NULLIF(TRIM(pinxiang),'')) END AS item
        FROM agents_order_execute_isontime_mi WHERE fromorderno_month>=:gea_p5 AND fromorderno_month<:gea_p6
        GROUP BY new_material_code) m ON m.sku=b.material_code
      WHERE (:gea_p900='' OR ${ageBase}=:gea_p900) AND b.dt=:gea_p1
      GROUP BY ${ageBase},b.material_code`,
    omitEnd: true,
    extra: {
      gea_p4: {
        name: 'snapshot',
        type: 'string',
        required: true,
        format: 'YYYY-MM-DD',
      },
      gea_p5: {
        name: 'mapping_start',
        type: 'string',
        required: true,
        format: 'YYYY-MM-DD',
      },
      gea_p6: {
        name: 'mapping_end',
        type: 'string',
        required: true,
        format: 'YYYY-MM-DD',
      },
    },
  },
  directors: {
    keys: ['base', 'sku'],
    columns: [
      'base',
      'sku',
      'director',
      'names',
      'item',
      'items',
      'directors',
      'director_encoding',
    ],
    sql: `SELECT d.belong_base AS base,d.material_code AS sku,
      MIN(NULLIF(TRIM(d.director),'')) AS director,
      COUNT(DISTINCT NULLIF(TRIM(d.director),'')) AS names,
      ARRAY_AGG(CASE WHEN d.director IS NULL THEN 'N' ELSE CONCAT('V',CAST(LENGTH(d.director) AS VARCHAR),':',d.director) END) AS directors,
      'nullable-utf8-v1' AS director_encoding,
      CASE WHEN COUNT(DISTINCT NULLIF(TRIM(d.product_item),''))=1 THEN MAX(NULLIF(TRIM(d.product_item),'')) END AS item,
      COUNT(DISTINCT NULLIF(TRIM(d.product_item),'')) AS items
      FROM (SELECT DISTINCT d.belong_base,d.material_code,
        NULLIF(TRIM(d.director),'') AS director,NULLIF(TRIM(d.product_item),'') AS product_item
        FROM (${directorAttributions}) d
        WHERE NULLIF(TRIM(d.belong_base),'') IS NOT NULL AND NULLIF(TRIM(d.material_code),'') IS NOT NULL
      ) d
      GROUP BY d.belong_base,d.material_code`,
  },
  directorMembers: {
    scoped: true,
    keys: ['base', 'sku', 'director_value', 'item_value'],
    columns: ['base', 'sku', 'director', 'director_value', 'item_value'],
    sql: `SELECT base,sku,MIN(director_value) OVER (PARTITION BY base,sku) AS director,
      director_value,item_value FROM (
        SELECT DISTINCT d.belong_base AS base,d.material_code AS sku,
          NULLIF(TRIM(d.director),'') AS director_value,NULLIF(TRIM(d.product_item),'') AS item_value
        FROM (${directorAttributions}) d
        WHERE (:gea_p900='' OR d.belong_base=:gea_p900)
          AND NULLIF(TRIM(d.belong_base),'') IS NOT NULL AND NULLIF(TRIM(d.material_code),'') IS NOT NULL
      ) members`,
  },
  items: {
    keys: ['sku'],
    columns: ['sku', 'item', 'names'],
    sql: `SELECT d.material_code AS sku,
      CASE WHEN COUNT(DISTINCT NULLIF(TRIM(d.product_item),''))=1 THEN MAX(NULLIF(TRIM(d.product_item),'')) END AS item,
      COUNT(DISTINCT NULLIF(TRIM(d.product_item),'')) AS names
      FROM (${attributionSources}) d WHERE NULLIF(TRIM(d.material_code),'') IS NOT NULL
        AND d.attribution_date>=:gea_p1 AND d.attribution_date<:gea_p2
      GROUP BY d.material_code`,
  },
  customerManagers: {
    keys: ['customer'],
    columns: ['customer', 'manager', 'names'],
    sql: `SELECT cust_code AS customer,MIN(NULLIF(sales_person,'')) AS manager,
      COUNT(DISTINCT NULLIF(sales_person,'')) AS names FROM agents_scm_execute_detail_d
      WHERE header_addtime>=:gea_p1 AND header_addtime<:gea_p2 GROUP BY cust_code`,
  },
};

export function addWorkbenchQueries(config, includeMaterial = false) {
  const provincePeriods = (sql, columns) => ({
    scoped: true,
    columns: ['packet_index', 'packet_count', 'packet_scope_total', 'packet_rows'],
    sql: rowPacketSql(sql, columns, provinceKeys, workbenchPeriodPacketSize),
    extra: {
      gea_p3: { name: 'year_start', type: 'string', required: true, format: 'YYYY-MM-DD' },
      gea_p4: { name: 'year_end', type: 'string', required: true, format: 'YYYY-MM-DD' },
      gea_p5: { name: 'previous_start', type: 'string', required: true, format: 'YYYY-MM-DD' },
      gea_p6: { name: 'previous_end', type: 'string', required: true, format: 'YYYY-MM-DD' },
    },
  });
  const definitions = {
    ...workbenchQueries,
    'province.orders.periods': provincePeriods(provinceOrdersSql, provinceColumns.orders),
    'province.ontime.periods': provincePeriods(provinceOntimeSql, provinceColumns.ontime),
    'province.cancellation.reasons': {
      scoped: true,
      keys: ['region', 'province', 'reason'],
      columns: ['region', 'province', 'reason', 'cancel_qty'],
      sql: provinceCancellationReasonsSql(),
    },
    'province.amendment.orders': {
      scoped: true,
      keys: ['region', 'province'],
      columns: ['region', 'province', 'changed_orders'],
      sql: provinceAmendmentOrderCountSql(),
    },
    'orders.customers': {
      ...workbenchQueries.orders,
      keys: [...workbenchQueries.orders.keys, 'customer', 'region', 'province'],
      columns: [...workbenchQueries.orders.columns, 'customer', 'region', 'province'],
      sql: fulfillmentGroupSql(true),
    },
    'changes.cancellation': {
      ...workbenchQueries.changes,
      sql: baseCancellationChangesSql,
    },
    'changes.amendment': {
      ...workbenchQueries.changes,
      sql: baseAmendmentChangesSql,
    },
    ...Object.fromEntries(
      [0, 1].map((partition) => [
        'changes.cancellation.partition' + partition,
        {
          ...workbenchQueries.changes,
          sql: cancellationPartitionSql(baseCancellationChangesSql, partition),
        },
      ]),
    ),
  };
  for (const [name, original] of Object.entries(definitions)) {
    const definition = { ...original };
    const alias =
      name === 'stock'
        ? 's.'
        : name === 'ages'
          ? 'b.'
          : ['directors', 'items'].includes(name)
            ? 'd.'
            : '';
    if (name === 'stock' && includeMaterial)
      definition.columns = [...definition.columns, 'material'];
    if (name === 'stock')
      definition.sql = definition.sql
        .replace(stockJoin(), stockJoin(false, true, includeMaterial))
        .replace(stockJoin(true), stockJoin(true, true, includeMaterial));
    else if (!definition.scoped)
      definition.sql = definition.sql.replace(
        name === 'stock'
          ? 'WHERE s.the_date='
          : ['directors', 'items'].includes(name)
            ? 'WHERE NULLIF(TRIM(d.'
            : 'WHERE ',
        "WHERE (:gea_p900 = '' OR " +
          alias +
          'belong_base = :gea_p900) AND ' +
          (name === 'stock'
            ? 's.the_date='
            : ['directors', 'items'].includes(name)
              ? 'NULLIF(TRIM(d.'
              : ''),
      );
    if (name === 'stock')
      definition.sql = `SELECT ${definition.columns.join(',')} FROM (${definition.sql}) stock_scope`;
    const id = 'workbench.' + name.toLowerCase();
    const parameterSpec = {
      gea_p900: { name: 'report_base', type: 'string', required: false },
      gea_p1: { name: 'start', type: 'string', required: true },
      ...(definition.omitEnd
        ? {}
        : {
            gea_p2: { name: 'end_exclusive', type: 'string', required: true },
          }),
      ...definition.extra,
    };
    const make = (sql, spec, columns) => ({
      ...(definition.metricContract ? { metricContract: definition.metricContract } : {}),
      title: '订单工作台：' + name,
      parameterSpec: spec,
      request: {
        sql,
        parameters: Object.fromEntries(Object.keys(spec).map((key) => [key, null])),
        includeTotal: false,
      },
      resultColumns: columns,
    });
    if (!definition.keys) {
      config.queries[id] = make(definition.sql, parameterSpec, definition.columns);
      continue;
    }
    const countId = id + '.count';
    config.queries[countId] = make(
      'SELECT COUNT(*) AS total FROM (' + definition.sql + ') counted',
      parameterSpec,
      ['total'],
    );
    const pageSpec = {
      ...parameterSpec,
      gea_p1001: {
        name: 'page_size',
        type: 'integer',
        required: true,
        minimum: 1,
        maximum: 200,
      },
      gea_p1002: {
        name: 'offset',
        type: 'integer',
        required: true,
        minimum: 0,
      },
    };
    config.queries[id] = {
      ...make(
        definition.sql +
          ' ORDER BY ' +
          definition.keys.join(',') +
          ' LIMIT :gea_p1001 OFFSET :gea_p1002',
        pageSpec,
        definition.columns,
      ),
      pagination: { countQuery: countId },
    };
    if (/^changes\.cancellation\.partition[01]$/.test(name)) {
      const initialId = id + '.initial';
      config.queries[initialId] = make(
        config.queries[id].request.sql,
        pageSpec,
        definition.columns,
      );
      config.queries[id].pagination.initialQuery = initialId;
    }
  }
  return config;
}

export const workbenchQueryParts = {
  attributionSources,
  directorSources,
  directorSku,
  dictionary,
  stockPlans,
  stockBatches,
  stockJoin,
  ageBase,
};
