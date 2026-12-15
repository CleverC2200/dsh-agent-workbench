export function documentedShipmentQuery(where, defaults = false) {
  const piece = (alias) =>
    `CASE WHEN ${alias}.packingunitmain='CS' AND ${alias}.packingunitconvertrate>0 AND ${alias}.qtyshipped>=0 THEN ${alias}.qtyshipped/${alias}.packingunitconvertrate END`;
  const total = `SELECT a.executeorderno,CASE WHEN COUNT(${piece('a')})=COUNT(*) THEN SUM(${piece('a')}) END AS quantity FROM agents_scm_execute_detail_hourly_d a WHERE a.detailstatus=10 AND a.is_stat='1' GROUP BY a.executeorderno`;
  const header = `SELECT t.executeorderno,t.odo_order_no,CASE WHEN COUNT(t.delivery_order_no)=COUNT(*) AND COUNT(DISTINCT t.delivery_order_no)=1 THEN MAX(t.delivery_order_no) END AS delivery_order_no,CASE WHEN COUNT(t.odo_pack_unitqty_convert)=COUNT(*) AND COUNT(DISTINCT t.odo_pack_unitqty_convert)=1 THEN MAX(t.odo_pack_unitqty_convert) END AS quantity FROM agents_scm_order_trace_final_di t GROUP BY t.executeorderno,t.odo_order_no`;
  const dates = `SELECT delivery_order_no,CASE WHEN COUNT(act_ship_date)=COUNT(*) THEN MIN(act_ship_date) END AS first_day,CASE WHEN COUNT(act_ship_date)=COUNT(*) THEN MAX(act_ship_date) END AS last_day FROM agents_sales_deliv_flow_m GROUP BY delivery_order_no`;
  const events = `SELECT h.executeorderno,CASE WHEN COUNT(h.quantity)=COUNT(*) AND COUNT(f.first_day)=COUNT(*) AND COUNT(f.last_day)=COUNT(*) THEN SUM(h.quantity) END AS quantity,MIN(f.first_day) AS first_day,MAX(f.last_day) AS last_day FROM (${header}) h LEFT JOIN (${dates}) f ON f.delivery_order_no=h.delivery_order_no GROUP BY h.executeorderno`;
  const customers = `SELECT cust_code,CASE WHEN COUNT(pickup_point_code)=COUNT(*) AND COUNT(DISTINCT pickup_point_code)=1 THEN MAX(pickup_point_code) END AS pickup FROM agents_dim_dealer_data_d GROUP BY cust_code`;
  const dimensions = defaults ? ['sku', 'pickup'] : ['base', 'sku', 'pool_kind', 'pool_code'];
  const grain = defaults
    ? 'e.material_code,c.pickup'
    : 'e.belong_base,e.material_code,e.plant_flag,e.warehouseid';
  const selected = defaults
    ? 'e.material_code AS sku,c.pickup'
    : "e.belong_base AS base,e.material_code AS sku,CASE e.plant_flag WHEN '工厂' THEN 'base' WHEN '分仓' THEN 'warehouse' ELSE 'unknown' END AS pool_kind,CASE e.plant_flag WHEN '工厂' THEN e.belong_base WHEN '分仓' THEN e.warehouseid END AS pool_code";
  const quantities = `SELECT e.executeorderno,${selected},CASE WHEN COUNT(${piece('e')})=COUNT(*) THEN SUM(${piece('e')}) END AS quantity FROM agents_scm_execute_detail_hourly_d e ${defaults ? `LEFT JOIN (${customers}) c ON c.cust_code=e.cust_code` : ''} WHERE ${where} GROUP BY e.executeorderno,${grain}`;
  const period = (start, end) =>
    `CASE WHEN q.quantity=0 THEN 0 WHEN q.quantity IS NULL OR x.quantity IS NULL OR t.quantity IS NULL OR ABS(x.quantity-t.quantity)>0.01 THEN NULL WHEN t.first_day>=:${start} AND t.last_day<:${end} THEN q.quantity WHEN t.last_day<:${start} OR t.first_day>=:${end} THEN 0 END`;
  const values = `SELECT ${dimensions.map((name) => 'q.' + name).join(',')},${period('month', 'month_end')} AS monthly,${period('recent_start', 'recent_end')} AS recent FROM (${quantities}) q LEFT JOIN (${total}) x ON x.executeorderno=q.executeorderno LEFT JOIN (${events}) t ON t.executeorderno=q.executeorderno`;
  const measures = ['monthly', 'recent'];
  return {
    keys: dimensions,
    columns: [
      ...dimensions,
      'source_groups',
      ...measures.flatMap((name) => [name, name + '_known', name + '_coverage']),
    ],
    sql: `SELECT ${dimensions.map((name) => 'v.' + name).join(',')},COUNT(*) AS source_groups,${measures.map((name) => `CASE WHEN COUNT(v.${name})=COUNT(*) THEN SUM(v.${name}) END AS ${name},SUM(v.${name}) AS ${name}_known,COUNT(v.${name}) AS ${name}_coverage`).join(',')} FROM (${values}) v GROUP BY ${dimensions.map((name) => 'v.' + name).join(',')}`,
  };
}
