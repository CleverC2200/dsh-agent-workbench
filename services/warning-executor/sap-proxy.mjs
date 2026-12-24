import { createHash, randomUUID } from 'node:crypto';
const principals = new Set([
  'adf61ef5a67e3d8bd1c4b29de671ed820787f0d0c29576715905aa8524f50ed0',
  'f559f3e5546a99c9527c4e07b9420d6f3806de89b23c5b46446da901366729fb',
  '326e1140dcc197592c901241997d222377e4cb9c6f231c18ac207240069ffe55',
  '9523fe80f1ba47c90a5ae7c7ca4d8123bb1f4c10a1df5939b1603c91f69f8622',
  '4c570d362b9d8d7680d7dbecfeaa8e5c6e3eaeb49f443633f48ce6298f32ee25',
  'b481ce2e188bda1a1d1bf5af2eb7b1374f6aa1f9fd8a0db36a4938876d3c99a6',
  '8e93faee56a306f14c5a0ba19afa802770140ceaf4d5b2ff0c3bf7ce9df5abae',
  'ecd0801a626938cfb942d54f1ca2b527edf4ba11582dbfe73d92b7ec79eb21ab',
  '7c0e2f6f3867fa15ef3445f44a024befa3916e93a6e343de4e2b4b781b995119',
  '21f5b9d003165eaab2755bd7444c182ab804b1867f6939cc8e8891457f93ee31',
  'a0aaa390e431e18519d1d67232a0698e3e162763553c30062dcdfe1f29593168',
  '233d16e0900b72eb78754b1ed73a5d6d8407204266f262a660fc6842de0ef7d1',
]);
const bases = new Map([
  ['3001', '郑州'],
  ['6001', '华东'],
  ['7001', '华南'],
  ['8001', '西南'],
  ['9001', '遂平'],
  ['5001', '遂平'],
  ['S101', '郑州'],
]);
const candidatesSql = `WITH plan_dates AS (
 SELECT t.belong_base AS base,t.year_month AS plan_month,t.inventory_version AS version_name,
 t.material_code AS sku, MIN(NULLIF(TRIM(t.start_date),'')) AS first_date,
 MAX(NULLIF(TRIM(t.start_date),'')) AS last_date,
 MAX(CASE WHEN t.start_date <> '' AND t.start_date <= :gea_p9 THEN t.start_date END) AS active_date
 FROM agents_scm_goods_inventory_turnover_data_m AS t
 WHERE t.year_month=:gea_p8 AND t.belong_base IN (:gea_p1) AND t.inventory_version IN (:gea_p10,:gea_p11)
 AND NULLIF(TRIM(t.material_code),'') IS NOT NULL
 GROUP BY t.belong_base,t.year_month,t.inventory_version,t.material_code
), revisions AS (
 SELECT k.base AS base,k.plan_month AS plan_month,k.version_name AS version_name,
 MAX(k.active_date) AS revision,CASE WHEN MIN(k.first_date)=MAX(k.last_date) THEN 1 ELSE 0 END AS single_date
 FROM plan_dates AS k
 GROUP BY k.base,k.plan_month,k.version_name HAVING MAX(k.active_date) IS NOT NULL
), eligible_skus AS (
 SELECT k.base AS base,k.plan_month AS plan_month,k.version_name AS version_name,k.sku AS sku,k.active_date AS active_date
 FROM plan_dates AS k INNER JOIN revisions AS r
 ON k.base=r.base AND k.plan_month=r.plan_month AND k.version_name=r.version_name
 WHERE k.active_date=r.revision OR (k.last_date IS NULL AND r.single_date=1)
), selected_plan AS (
 SELECT r.base AS base,CASE WHEN MAX(CASE WHEN r.version_name=:gea_p10 THEN 1 ELSE 0 END)=1
 THEN :gea_p10 ELSE :gea_p11 END AS plan_version FROM revisions AS r GROUP BY r.base
), inputs AS (
 SELECT k.base AS base,k.sku AS sku,
 CASE WHEN t.inventory_version = '月初' THEN t.main_sales_plan_v1
      WHEN t.inventory_version = '纠偏' THEN t.main_sales_plan_adj
      WHEN t.inventory_version = '滚动' THEN t.roll_sales_plan ELSE NULL END AS sales_plan,
    CASE WHEN t.inventory_version = '月初' THEN t.transfer_out_plan_v1
      WHEN t.inventory_version = '纠偏' THEN t.transfer_out_plan_adj
      WHEN t.inventory_version = '滚动' THEN t.transfer_out_plan_roll ELSE NULL END AS transfer_plan,
    t.final_target_inventory AS target_stock, t.avg_daily_planned_demand AS target_daily
 FROM eligible_skus AS k INNER JOIN selected_plan AS v
 ON k.base=v.base AND k.version_name=v.plan_version AND k.sku IN (:gea_p2)
 INNER JOIN agents_scm_goods_inventory_turnover_data_m AS t
 ON t.belong_base=k.base AND t.year_month=k.plan_month AND t.inventory_version=k.version_name
 AND t.material_code=k.sku AND (t.start_date=k.active_date OR (k.active_date IS NULL AND NULLIF(TRIM(t.start_date),'') IS NULL))
 AND t.year_month=:gea_p8 AND t.belong_base IN (:gea_p1)
), demand_plan AS (
 SELECT i.base AS base,i.sku AS sku, CASE WHEN MIN(COALESCE(i.sales_plan,0))=MAX(COALESCE(i.sales_plan,0))
 AND MIN(COALESCE(i.transfer_plan,0))=MAX(COALESCE(i.transfer_plan,0))
 AND MIN(COALESCE(i.sales_plan,0))>=0 AND MIN(COALESCE(i.transfer_plan,0))>=0
 THEN MAX(COALESCE(i.sales_plan,0)) + 0.5 * MAX(COALESCE(i.transfer_plan,0)) END AS monthly_demand,
 COUNT(*) AS target_source_rows,
 CASE WHEN COUNT(i.target_stock)=COUNT(*) AND MIN(i.target_stock)=MAX(i.target_stock)
 THEN MAX(i.target_stock) END AS target_stock,
 CASE WHEN COUNT(i.target_daily)=COUNT(*) AND MIN(i.target_daily)=MAX(i.target_daily)
 THEN MAX(i.target_daily) END AS target_daily
 FROM inputs AS i GROUP BY i.base,i.sku
), current_batch AS (
SELECT m.inv_batch_id AS batch_id,
  MAX(m.inv_business_date) AS business_date,
  MAX(m.stock_date) AS stock_date,
  MAX(m.month) AS target_month,
  MAX(m.effective_version) AS default_inventory_version, CASE WHEN m.inv_variant_id = '__AQKC_PLAN_READY__' THEN 1 ELSE 0 END AS plan_scope_locked
FROM agents_inv_base_sku_day AS m
WHERE m.inv_variant_id IN ('__AQKC_PLAN_READY__', '__BASE_READY__')
  AND m.inv_rule_version='inventory-daily-v5-20261103'
  AND m.belong_base IS NOT NULL
GROUP BY m.inv_batch_id, m.inv_variant_id
HAVING COUNT(m.stock_date)=COUNT(*)
  AND MIN(m.stock_date)=MAX(m.stock_date)
  AND COUNT(m.month)=COUNT(*)
  AND MIN(m.month)=MAX(m.month)
  AND COUNT(m.inv_business_date)=COUNT(*)
  AND MIN(m.inv_business_date)=MAX(m.inv_business_date)
  AND COUNT(m.effective_version)=COUNT(*)
  AND MIN(m.effective_version)=MAX(m.effective_version)
ORDER BY batch_id DESC, plan_scope_locked DESC LIMIT 1
)
SELECT m.belong_base AS base, m.sku AS sku, m.category AS category
FROM agents_inv_base_sku_day AS m
INNER JOIN current_batch AS b ON m.inv_batch_id = b.batch_id
  AND m.stock_date = b.stock_date AND m.month = b.target_month
  AND m.inv_variant_id = CONCAT('BASE_STOCK:', b.default_inventory_version)
LEFT JOIN demand_plan AS p ON p.base=m.belong_base AND p.sku=m.sku
WHERE b.plan_scope_locked = 1 AND b.business_date <= :gea_p3
  AND m.belong_base IN (:gea_p1) AND m.sku IN (:gea_p2)
 AND (COALESCE(p.target_source_rows,0) = 0
    OR p.target_stock IS NULL OR p.target_stock = 0 OR p.target_daily IS NULL OR p.target_daily <= 0
    OR (m.stock_source_rows > 0 AND p.monthly_demand > 0
      AND CAST(m.inventory AS DECIMAL(38, 1)) * :gea_p12 >= p.monthly_demand * :gea_p7))
  AND TRIM(m.belong_base) NOT IN ('濮阳','濮阳基地')
  AND TRIM(m.sku) NOT LIKE '19%'
  AND TRIM(COALESCE(m.material_name,'')) NOT LIKE 'C%'
  AND COALESCE(m.material_name,'') NOT LIKE '%中试%'
  AND COALESCE(m.material_name,'') NOT LIKE '%饺鲜说%'
  AND COALESCE(m.material_name,'') NOT LIKE '%满嘴鲜%'
  AND TRIM(COALESCE(m.category,'')) NOT IN ('饺鲜说','满嘴鲜')
  AND (m.stock_source_rows > 0 OR m.target_source_rows > 0)
ORDER BY m.belong_base, m.sku LIMIT 200`;
const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
function check(ok) {
  if (!ok) throw Error('SAP 请求未通过校验');
}
export function createSapProxy({ environment, geaBase, sap }, request = fetch) {
  const pending = new Set();
  const checks = new Map();
  async function authenticate(headers) {
    async function get(path, body) {
      const res = await request(geaBase + path, {
        headers: { ...headers, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
      const data = await res.json();
      check(res.ok && data.success === true);
      return data.result;
    }
    const { userInfo: user } = await get('/sys/user/getUserInfo');
    check(user?.status === 1 && typeof user.id === 'string');
    const actor = createHash('sha256')
      .update(JSON.stringify([environment, '0', user.id]))
      .digest('hex');
    check(principals.has(actor));
    const { codeList } = await get('/sys/permission/getPermCode');
    check(Array.isArray(codeList) && codeList.includes('gea:sap:material-status:operate'));
    const session = await get('/ai/gateway/agent/session', {
      agentCode: 'base-safety-stock',
      channel: 'AI_PORTAL',
      requestId: randomUUID(),
      conversationId: randomUUID(),
    });
    check(session?.accessDecision?.allowed === true);
    check(typeof session.delegationToken === 'string' && session.delegationToken.length > 0);
    return { actor, delegationToken: session.delegationToken };
  }
  async function access(req, write) {
    const token = req.headers['x-access-token'];
    check(
      environment === 'production' &&
        geaBase === 'https://gea.synear.cn/gea-boot' &&
        req.headers['x-gea-environment'] === environment &&
        req.headers['x-tenant-id'] === '0' &&
        typeof token === 'string' &&
        token,
    );
    const headers = { 'X-Access-Token': token, 'X-Tenant-Id': '0' };
    if (write) return authenticate(headers);
    if (!checks.has(token))
      checks.set(
        token,
        authenticate(headers).finally(() => checks.delete(token)),
      );
    return checks.get(token);
  }
  async function candidates(session, items) {
    const today = shanghai.format(new Date());
    const date = new Date(today);
    const next = date.getUTCDate() > 20;
    const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (next ? 2 : 1), 0));
    const response = await request(geaBase + '/ai/gateway/sql/execute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Delegation-Token': session.delegationToken,
        'X-Request-Id': randomUUID(),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        sql: candidatesSql,
        parameters: {
          gea_p1: [...new Set(items.map((item) => item.base))],
          gea_p2: [...new Set(items.map((item) => item.sku))],
          gea_p3: today,
          gea_p8: end.toISOString().slice(0, 7) + '-01',
          gea_p9: today.replaceAll('-', ''),
          gea_p10: next ? '月初' : '纠偏',
          gea_p11: next ? '滚动' : '月初',
          gea_p12: end.getUTCDate(),
          gea_p7: [22, 21, 20, 19, 25, 24, 23][new Date(today).getUTCDay()],
        },
        includeTotal: false,
      }),
    });
    const { success, result } = await response.json();
    check(
      response.ok &&
        success === true &&
        result &&
        !result.failure &&
        !result.hasMore &&
        !result.truncated &&
        result.complete !== false &&
        Array.isArray(result.rows) &&
        result.rows.length < 200 &&
        Array.isArray(result.returnedColumns) &&
        Array.isArray(result.rejectedColumns) &&
        ['base', 'sku', 'category'].every(
          (column) =>
            result.returnedColumns.includes(column) && !result.rejectedColumns.includes(column),
        ),
    );
    return result.rows;
  }
  async function checkProduct(session, plant, sku) {
    const base = bases.get(plant);
    if (!session.group || session.group.items.length >= 10) {
      const items = [];
      session.group = { items, rows: Promise.resolve().then(() => candidates(session, items)) };
    }
    session.group.items.push({ base, sku });
    const matches = (await session.group.rows).filter(
      (row) => row.base === base && row.sku === sku,
    );
    check(matches.length === 1);
    if (plant === 'S101') check(['调理肉', '调理肉制品'].includes(matches[0].category?.trim()));
  }
  async function call(plant, sku, target) {
    const sys = plant === 'S101' || plant === '5001' ? 'p99' : 'p01';
    const account = sap?.[sys];
    check(account?.username && account.password && !account.username.includes(':'));
    const method = target === undefined ? 'zmm_material_get_mmsta' : 'zmm_material_change_mmsta';
    const url = 'http://100.100.6.46:38000/synear/sap01/' + method + (sys === 'p99' ? '_p99' : '');
    const res = await request(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(4500),
      headers: {
        'Content-Type': 'application/json',
        Authorization:
          'Basic ' + Buffer.from(account.username + ':' + account.password).toString('base64'),
      },
      body: JSON.stringify({ IV_WERKS: plant, IV_MATNR: sku, IV_MMSTA: target }),
    });
    check(res.ok);
    if (target !== undefined) {
      if (sap.daily) return (await res.json()).EV_SUCCESS === 'S';
      await res.body?.cancel();
      return;
    }
    const data = await res.json();
    check(
      data?.EV_SUCCESS === 'S' &&
        typeof data.EV_MMSTA === 'string' &&
        /^[A-Z0-9]{0,2}$/u.test(data.EV_MMSTA.trim()),
    );
    return data.EV_MMSTA.trim();
  }
  let daily;
  return async (req, input) => {
    const { plant, sku, operation, action } = input;
    const write = operation === 'sap-change';
    let actor;
    let outcome = 'unconfirmed';
    try {
      if (sap?.daily) {
        check(
          [
            'sap-daily-list',
            'sap-daily-change',
            'sap-daily-start',
            'sap-daily-bootstrap',
            'sap-daily-progress',
          ].includes(operation),
        );
        const session = await access(req, true);
        daily ??= import('./sap-daily/service.mjs').then(({ dailyService }) =>
          dailyService({ sap, call, request, geaBase }),
        );
        return await (
          await daily
        )(session, input);
      }
      check(
        bases.has(plant) &&
          typeof sku === 'string' &&
          /^[A-Z0-9_-]{1,40}$/u.test(sku) &&
          Object.keys(input).length === (write ? 4 : 3),
      );
      check(
        write
          ? sap?.changeEnabled === true && ['freeze', 'unfreeze'].includes(action)
          : operation === 'sap-status' && action === undefined,
      );
      const session = await access(req, write);
      actor = session.actor;
      await checkProduct(session, plant, sku);
      const key = plant + ':' + sku;
      check(!pending.has(key));
      if (write) pending.add(key);
      try {
        const code = await call(plant, sku);
        const canChange = sap.changeEnabled === true && (code === '' || code === '04');
        if (!write) return { kind: 'confirmed', plant, sku, code, canChange };
        check(canChange && !req.aborted && !req.socket?.destroyed);
        const target = action === 'freeze' ? '04' : '';
        if (code === target) outcome = 'unchanged';
        else {
          await call(plant, sku, target);
          check((await call(plant, sku)) === target);
          outcome = 'updated';
        }
        return { kind: outcome, plant, sku, code: target };
      } finally {
        if (write) pending.delete(key);
      }
    } catch {
      throw Error('SAP 请求未确认，请核对权限并重新查询状态');
    } finally {
      if (write && actor)
        console.info('SAP', JSON.stringify({ actor, plant, sku, action, outcome }));
    }
  };
}
