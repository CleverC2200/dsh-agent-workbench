export function documentedItemOpeningQuery(scope) {
  const sales = "e.cust_type IN ('jxs','kajxs','kamd','dc','hwkh','nbkh')";
  const executions = `SELECT e.executeorderno,
    CASE WHEN COUNT(e.belong_base)=COUNT(*) AND COUNT(DISTINCT e.belong_base)=1 THEN MAX(e.belong_base) END AS base,
    CASE WHEN COUNT(NULLIF(TRIM(e.product_item),''))=COUNT(*) AND COUNT(DISTINCT NULLIF(TRIM(e.product_item),''))=1 THEN MAX(NULLIF(TRIM(e.product_item),'')) END AS item,
    CASE WHEN SUM(CASE WHEN ${sales} THEN 1 ELSE 0 END)=COUNT(*) THEN 'sales' WHEN SUM(CASE WHEN e.cust_type='nbkhwl' THEN 1 ELSE 0 END)=COUNT(*) THEN 'transfer' END AS flow,
    CASE WHEN SUM(CASE WHEN ${scope} THEN 1 ELSE 0 END)=COUNT(*) THEN 1 ELSE 0 END AS eligible_all
    FROM agents_scm_execute_detail_hourly_d e GROUP BY e.executeorderno HAVING SUM(CASE WHEN ${scope} THEN 1 ELSE 0 END)>0`;
  const openings = `SELECT t.executeorderno,t.odo_order_no,
    CASE WHEN COUNT(t.odo_pack_unitqty_convert)=COUNT(*) AND COUNT(DISTINCT t.odo_pack_unitqty_convert)=1 AND MIN(t.odo_pack_unitqty_convert)>=0 THEN MAX(t.odo_pack_unitqty_convert) END AS quantity,
    CASE WHEN COUNT(t.ready_finish_time)=COUNT(*) AND COUNT(DISTINCT t.ready_finish_time)=1 THEN MAX(t.ready_finish_time) END AS finished_at
    FROM agents_scm_order_trace_final_di t GROUP BY t.executeorderno,t.odo_order_no`;
  return {
    keys: ['base', 'item', 'flow'],
    columns: [
      'base',
      'item',
      'flow',
      'quantity',
      'known_quantity',
      'source_groups',
      'known_groups',
    ],
    sql: `SELECT s.base,s.item,s.flow,
      CASE WHEN COUNT(o.quantity)=COUNT(*) AND COUNT(o.finished_at)=COUNT(*) AND MIN(s.eligible_all)=1 THEN SUM(o.quantity) END AS quantity,
      SUM(CASE WHEN o.finished_at IS NOT NULL AND s.eligible_all=1 THEN o.quantity END) AS known_quantity,
      COUNT(*) AS source_groups,
      SUM(CASE WHEN o.quantity IS NOT NULL AND o.finished_at IS NOT NULL AND s.eligible_all=1 THEN 1 ELSE 0 END) AS known_groups
      FROM (${executions}) s LEFT JOIN (${openings}) o ON s.executeorderno=o.executeorderno
      WHERE o.finished_at IS NULL OR (o.finished_at>=:month AND o.finished_at<:month_end)
      GROUP BY s.base,s.item,s.flow`,
  };
}
