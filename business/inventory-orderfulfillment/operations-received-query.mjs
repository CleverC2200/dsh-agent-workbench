export function documentedReceivedQuery(where, organizations = false) {
  const typedWhere = where.replace(
    /:(base|region|province|sales_group)\b/g,
    (_, name) => `CAST(:${name} AS VARCHAR)`,
  );
  const piece = "e.packingunitmain='CS'";
  const allocation = `CASE WHEN duplicates.duplicate_rows IS NULL AND ${piece} AND NOT (e.pack_unitqty IS NOT NULL AND e.qtyallocated IS NOT NULL AND e.packingunitconvertrate>0 AND ABS(e.pack_unitqty-e.qtyallocated/e.packingunitconvertrate)>0.01) THEN CASE WHEN e.pack_unitqty>=0 THEN e.pack_unitqty WHEN e.packingunitconvertrate>0 AND e.qtyallocated>=0 THEN e.qtyallocated/e.packingunitconvertrate END END`;
  const lines = `SELECT e.cust_order_no,e.cust_code,e.cust_type,e.material_code AS sku,e.belong_base AS base,e.fromorderno,e.fromorderlineno,e.executeorderno,e.plant_flag,e.warehouseid,e.header_addtime,e.region_name,e.province_region_name,e.sales_group_name,
    CASE WHEN ${piece} AND e.adjust_order_qty>=0 THEN e.adjust_order_qty END AS demand,
    CASE WHEN ${piece} AND e.need_qty_origin>=0 THEN e.need_qty_origin END AS backup,
    ${allocation} AS allocated
    FROM agents_scm_execute_detail_hourly_d e LEFT JOIN (SELECT executeorderno,executeorderlineno,COUNT(*) AS duplicate_rows FROM agents_scm_execute_detail_hourly_d GROUP BY executeorderno,executeorderlineno HAVING COUNT(*)>1) duplicates ON duplicates.executeorderno=e.executeorderno AND duplicates.executeorderlineno=e.executeorderlineno WHERE ${typedWhere}`;
  const same = (field) =>
    `CASE WHEN ${field === 'backup' ? 'COUNT(r.backup)>0' : `COUNT(r.${field})=COUNT(*)`} AND COUNT(DISTINCT r.${field})=1 AND (COUNT(*)=1 OR (COUNT(NULLIF(TRIM(r.fromorderno),''))=COUNT(*) AND COUNT(NULLIF(TRIM(r.fromorderlineno),''))=COUNT(*))) THEN MAX(r.${field}) END`;
  const period = (start, end) =>
    `CASE WHEN COUNT(r.header_addtime)<>COUNT(*) THEN NULL WHEN SUM(CASE WHEN r.header_addtime>=CAST(:${start} AS VARCHAR) AND r.header_addtime<CAST(:${end} AS VARCHAR) THEN 1 ELSE 0 END)=COUNT(*) THEN 1 WHEN SUM(CASE WHEN r.header_addtime>=CAST(:${start} AS VARCHAR) AND r.header_addtime<CAST(:${end} AS VARCHAR) THEN 1 ELSE 0 END)=0 THEN 0 END`;
  const parents = `SELECT r.base,r.sku,
CASE WHEN COUNT(r.region_name)=COUNT(*) AND COUNT(DISTINCT r.region_name)=1 THEN MAX(r.region_name) END AS region,CASE WHEN COUNT(r.province_region_name)=COUNT(*) AND COUNT(DISTINCT r.province_region_name)=1 THEN MAX(r.province_region_name) END AS province,CASE WHEN COUNT(r.sales_group_name)=COUNT(*) AND COUNT(DISTINCT r.sales_group_name)=1 THEN MAX(r.sales_group_name) END AS sales_group,
    CASE WHEN COUNT(r.plant_flag)=COUNT(*) AND COUNT(DISTINCT r.plant_flag)=1 AND MAX(r.plant_flag)='工厂' AND r.base IS NOT NULL THEN 'base'
      WHEN COUNT(r.plant_flag)=COUNT(*) AND COUNT(DISTINCT r.plant_flag)=1 AND MAX(r.plant_flag)='分仓' AND COUNT(r.warehouseid)=COUNT(*) AND COUNT(DISTINCT r.warehouseid)=1 THEN 'warehouse' ELSE 'unknown' END AS pool_kind,
    CASE WHEN COUNT(r.plant_flag)=COUNT(*) AND COUNT(DISTINCT r.plant_flag)=1 AND MAX(r.plant_flag)='工厂' THEN r.base
      WHEN COUNT(r.warehouseid)=COUNT(*) AND COUNT(DISTINCT r.warehouseid)=1 THEN MAX(r.warehouseid) END AS pool_code,
    ${same('demand')} AS demand,${same('backup')} AS backup,
    CASE WHEN COUNT(r.allocated)=COUNT(*) THEN SUM(r.allocated) END AS allocated,
    CASE WHEN COUNT(r.executeorderno)=COUNT(*) AND COUNT(DISTINCT r.executeorderno)=1 THEN MAX(r.executeorderno) END AS single_execution,
    ${period('month', 'month_end')} AS natural_period,${period('order_start', 'order_end')} AS order_period,
    CASE WHEN SUM(CASE WHEN r.cust_type IN ('jxs','kajxs','kamd','dc','hwkh') THEN 1 ELSE 0 END)=COUNT(*) THEN 1 WHEN COUNT(r.cust_type)=COUNT(*) AND SUM(CASE WHEN r.cust_type IN ('jxs','kajxs','kamd','dc','hwkh') THEN 1 ELSE 0 END)=0 THEN 0 END AS reporting_type,
    COUNT(*) AS source_rows
    FROM (${lines}) r GROUP BY r.cust_order_no,r.cust_code,r.base,r.sku,r.fromorderno,r.fromorderlineno`;
  const values = `SELECT p.base,p.sku,p.region,p.province,p.sales_group,p.pool_kind,p.pool_code,p.demand,p.backup,p.allocated,p.single_execution,p.natural_period,p.order_period,p.reporting_type,p.source_rows,
    CASE WHEN p.demand IS NOT NULL AND p.allocated IS NOT NULL THEN GREATEST(p.demand-p.allocated,0) END AS raw_demand,
    CASE WHEN p.natural_period=0 THEN 0 WHEN p.natural_period=1 AND p.pool_kind<>'unknown' THEN p.backup END AS natural_ordered,
    CASE WHEN p.order_period=0 OR p.reporting_type=0 THEN 0 WHEN p.order_period=1 AND p.reporting_type=1 AND p.pool_kind<>'unknown' THEN p.backup END AS reporting_ordered
    FROM (${parents}) p`;
  const complete = (field) => `CASE WHEN COUNT(v.${field})=COUNT(*) THEN SUM(v.${field}) END`;
  const dimensions = organizations
    ? ['region', 'province', 'sales_group']
    : ['base', 'sku', 'pool_kind', 'pool_code'];
  return {
    paged: true,
    keys: dimensions,
    columns: [
      ...dimensions,
      'source_rows',
      'source_groups',
      'backup_qty',
      'known_backup_qty',
      'backup_known_groups',
      'raw_demand',
      'known_raw_demand',
      'raw_known_groups',
      'raw_orders',
      'known_raw_orders',
      'natural_ordered',
      'natural_known_ordered',
      'natural_known_groups',
      'natural_groups',
      'reporting_ordered',
      'reporting_known_ordered',
      'reporting_known_groups',
      'reporting_groups',
    ],
    sql: `SELECT ${dimensions.map((name) => 'v.' + name).join(',')},SUM(v.source_rows) AS source_rows,COUNT(*) AS source_groups,
      ${complete('backup')} AS backup_qty,SUM(v.backup) AS known_backup_qty,COUNT(v.backup) AS backup_known_groups,
      ${complete('raw_demand')} AS raw_demand,SUM(v.raw_demand) AS known_raw_demand,COUNT(v.raw_demand) AS raw_known_groups,
      CASE WHEN COUNT(v.raw_demand)=COUNT(*) AND SUM(CASE WHEN v.raw_demand>0 AND v.single_execution IS NULL THEN 1 ELSE 0 END)=0 THEN COUNT(DISTINCT CASE WHEN v.raw_demand>0 THEN v.single_execution END) END AS raw_orders,
      COUNT(DISTINCT CASE WHEN v.raw_demand>0 THEN v.single_execution END) AS known_raw_orders,
      ${complete('natural_ordered')} AS natural_ordered,SUM(v.natural_ordered) AS natural_known_ordered,COUNT(v.natural_ordered) AS natural_known_groups,
      SUM(CASE WHEN v.natural_period=1 THEN 1 ELSE 0 END) AS natural_groups,
      ${complete('reporting_ordered')} AS reporting_ordered,SUM(v.reporting_ordered) AS reporting_known_ordered,COUNT(v.reporting_ordered) AS reporting_known_groups,
      SUM(CASE WHEN v.order_period=1 THEN 1 ELSE 0 END) AS reporting_groups
      FROM (${values}) v GROUP BY ${dimensions.map((name) => 'v.' + name).join(',')}`,
  };
}
