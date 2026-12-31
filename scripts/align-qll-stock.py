import copy
import json
import re
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1] / 'business/inventory-qll/sql.config.json'
SOURCE = '(m.stock_source_rows > 0 OR m.target_source_rows > 0)'
DATE = '(m.stock_date = CAST(:gea_p3 AS TEXT))'
BRANCH = """WITH inventory_batch_totals AS (
SELECT CAST(m.stock_date AS DATE) AS stat_date, m.warehouseid AS warehouseid,
m.sku AS material_code, m.warehouse_name AS warehouse_name, m.belong_base AS belong_base,
m.material_name AS material_name, m.inventory_qty AS total_qty, m.available_qty AS available_qty,
m.occupied_qty AS pack_unit_qty, m.frozen_qty AS freeze_qty, m.max_age AS age_days,
m.overaged_qty AS overaged_qty, m.stagnant_qty AS stagnant_qty
FROM agents_inv_branch_sku_day AS m
WHERE m.inv_batch_id = :gea_p90001 AND m.inv_variant_id = 'BRANCH_AGE'
AND CAST(m.stock_date AS DATE) = CAST(:gea_p1 AS DATE)
), """


def branch_snapshot(key, definition, batch):
    query = copy.deepcopy(definition)
    query.pop('summaryRoute', None)
    request = query['request']
    sql = request['sql']
    if sql.count('inventory_batch_names AS (') != 1 or 'inventory_batch_dates AS (' not in sql:
        raise ValueError(key)
    sql = BRANCH + sql[sql.index('inventory_batch_names AS ('):]
    if key == 'branch-health.summary':
        markers = {
            'm.max_age AS age_days,': 'm',
            'a.age_days AS age_days,': 'a',
            'END AS age_days,': 't',
            'r.age_days AS age_days,': 'r',
        }
        for marker, alias in markers.items():
            if sql.count(marker) != 1:
                raise ValueError((key, marker))
            fields = []
            for field in ('age_weight_qty', 'weighted_age'):
                value = f'{alias}.{field}'
                if alias == 't':
                    value = f'CASE WHEN COUNT(*) = 1 THEN MAX({value}) END'
                fields.append(f'{value} AS {field},')
            sql = sql.replace(marker, ' '.join([marker, *fields]))
        totals = {
            'SUM(CASE WHEN r.age_days >= 0 AND r.total_qty >= 0 THEN r.total_qty ELSE NULL END) AS age_weight_qty':
                'SUM(r.age_weight_qty) AS age_weight_qty',
            'NULL AS weighted_age,':
                'SUM(r.weighted_age) * 1.0 / NULLIF(SUM(r.age_weight_qty), 0) AS weighted_age,',
        }
        for original, replacement in totals.items():
            if sql.count(original) != 1:
                raise ValueError((key, original))
            sql = sql.replace(original, replacement)
    request['sql'] = sql
    request['parameters']['gea_p90001'] = batch['request']['parameters']['gea_p90001']
    query['parameterSpec']['gea_p90001'] = copy.deepcopy(batch['parameterSpec']['gea_p90001'])
    query['title'] = definition['title'] + '（日汇总）'
    query['notes'] = '同一生效批次、快照日、分仓和 SKU。现存、可用、备单占用和冻结取分仓日汇总，批次货龄与超龄量独立保留。'
    for field in ('atomicQuery', 'countQuery'):
        if field in query.get('pagination', {}):
            query['pagination'][field] = 'snapshot.' + query['pagination'][field]
    return query


def align(config):
    queries = config['queries']
    for key, definition in list(queries.items()):
        if key.startswith('branch-health.') and key not in ('branch-health.cards', 'branch-health.inventory'):
            identifier = 'snapshot.' + key
            queries[identifier] = branch_snapshot(key, definition, queries['snapshot.branch-health.cards'])
            definition['summaryRoute'] = {'queryId': identifier, 'kind': 'stock'}
    for key, definition in queries.items():
        request = definition['request']
        sql = request['sql']
        if key.startswith('snapshot.inventory.') or key == 'snapshot.category-tree.base':
            if not sql.count(DATE) or sql.count(DATE) != sql.count("CONCAT('BASE_STOCK:'"):
                raise ValueError(key)
            sql = sql.replace(DATE + ' AND ' + SOURCE, DATE).replace(DATE, DATE + ' AND ' + SOURCE)
        if key.endswith('.atomic'):
            size, = [name for name, spec in definition['parameterSpec'].items() if spec['name'] == 'page_size']
            limit = 'LIMIT :' + size
            if not sql.rstrip().endswith(limit):
                if not re.search(limit + r'\s+OFFSET\b', sql) or 'page_scope_total' not in sql:
                    raise ValueError(key)
                sql = sql.rstrip() + ' ' + limit
        request['sql'] = sql
    view = next(v for v in config['sourceViews']['views'] if v['id'] == 'branch-stock')
    view['description'] = '按快照日期、分仓和 SKU 读取。匹配已完成的日汇总时，现存、可用、备单占用和冻结与分仓卡片同源。无匹配日汇总时使用对应日期的批次记录。货龄按批次计算，最大库龄不代表平均货龄。'
    return config


if __name__ == '__main__':
    CONFIG.write_text(json.dumps(align(json.loads(CONFIG.read_text())), ensure_ascii=False, indent=2) + '\n')
