"""Keep base detail warning/filter and batch age statistics in the same SQL scope."""
import json
import re
from pathlib import Path

import sqlglot
from sqlglot import exp

WITH_KEY = 'with_' if 'with_' in exp.Select.arg_types else 'with'
FROM_KEY = 'from_' if 'from_' in exp.Select.arg_types else 'from'

ROOT = Path(__file__).resolve().parents[1]
PATH = ROOT / 'business/inventory-aqkc/sql.config.json'

def parse(sql):
    return sqlglot.parse_one(sql, read='postgres')

def render(tree):
    for substring in list(tree.find_all(exp.Substring)):
        substring.replace(exp.Anonymous(this='SUBSTRING', expressions=[
            substring.this.copy(), substring.args['start'].copy(), substring.args['length'].copy()]))
    return re.sub(r'%\((gea_p\d+)\)s', r':\1', tree.sql(dialect='postgres'))

def add(select, expression):
    value = parse(expression)
    if value.alias not in select.named_selects:
        select.select(value, append=True, copy=False)

def age_statistics(tree):
    for cte in tree.find_all(exp.CTE):
        if cte.alias == 'base_batch_stock':
            add(cte.this, 'SUM(CASE WHEN a.age_days IS NOT NULL AND a.live_qty > 0 THEN a.live_qty * a.age_days ELSE 0 END) AS age_weighted_sum')
            add(cte.this, 'SUM(CASE WHEN a.age_days IS NOT NULL AND a.live_qty > 0 THEN a.live_qty ELSE 0 END) AS age_qty')
    sources = {'base_batch_stock': 'b', 'stock_source': 's', 'aligned': 'a',
               'business_rows': 'r', 'filtered': 'r', 'stock_rows': 's', 'sku_rows': 'r'}
    for select in tree.find_all(exp.Select):
        owner = select.find_ancestor(exp.CTE)
        if owner and owner.alias == 'inventory_keys':
            continue
        if not {'inventory', 'current_stock'}.intersection(select.named_selects):
            continue
        source = select.args.get(FROM_KEY)
        if not source or not isinstance(source.this, exp.Table):
            continue
        table = source.this.name

        if table == 'inventory_keys':
            alias = 's'
        elif table in sources:
            alias = sources[table]
        else:
            continue
        if 'total' in select.named_selects:
            continue
        for field in ['age_weighted_sum', 'age_qty']:
            add(select, f'{alias}.{field} AS {field}')

def share_page_stock(tree):
    """Let count and displayed rows reuse the identical classified SKU source."""
    root_with = tree.args.get(WITH_KEY)
    if root_with and any(cte.alias == 'stock_rows' for cte in root_with.expressions):
        return
    count = tree.args[FROM_KEY].this.this
    page = tree.args['joins'][0].this.this
    count_with, page_with = count.args.get(WITH_KEY), page.args.get(WITH_KEY)
    if not count_with or not page_with or len(count_with.expressions) != 1:
        return
    shared = count_with.expressions[0]
    matching = [cte for cte in page_with.expressions if cte.alias == 'stock_rows']
    if shared.alias != 'stock_rows' or len(matching) != 1 or shared.this != matching[0].this:
        return
    count.set(WITH_KEY, None)
    remaining = [cte for cte in page_with.expressions if cte.alias != 'stock_rows']
    if remaining:
        page_with.set('expressions', remaining)
    else:
        page.set(WITH_KEY, None)
    tree.set(WITH_KEY, exp.With(expressions=[*(root_with.expressions if root_with else []), shared.copy()]))

def update(config):
    source = (ROOT / 'business/inventory-aqkc/current-orders-source.sql').read_text().strip().rstrip(';')
    pending = parse(f"""WITH detail_shortage_source AS ({source}),
        detail_order_presence AS (SELECT COUNT(*) AS source_order_count FROM (SELECT 1 AS present FROM agents_scm_execute_detail_d AS probe_order LIMIT 1) AS order_probe),
        detail_pending AS (
          SELECT d.belong_base AS base, d.material_code AS sku,
            CASE WHEN COUNT(d.demand_qty)=COUNT(*) THEN SUM(d.demand_qty) END AS demand,
            CASE WHEN COUNT(d.allocated_qty)=COUNT(*) THEN SUM(d.allocated_qty) END AS allocated,
            CASE WHEN SUM(d.invalid_sku)=0 THEN SUM(d.shortage_qty) END AS shortage,
            SUM(d.invalid_sku) AS invalid
          FROM detail_shortage_source AS d WHERE d.location_type='基地'
          GROUP BY d.belong_base,d.material_code)
        SELECT 1 AS marker""").args[WITH_KEY].expressions
    risk = """CASE WHEN s.inventory >= 0 AND s.final_target > 0 AND s.daily_demand > 0 AND s.daily_outbound > 0 THEN
        CASE WHEN s.inventory * s.daily_outbound * 10 > s.final_target * s.daily_demand * 12 THEN '严重'
             WHEN s.inventory * s.daily_outbound * 10 <= s.final_target * s.daily_demand * 9 OR s.inventory * s.daily_outbound * 10 > s.final_target * s.daily_demand * 11 THEN '预警'
             ELSE '健康' END ELSE '无目标' END"""

    for name in ['page.sku-detail', 'page.sku-detail.count', 'page.sku-detail.atomic']:
        query = config['queries'][name]
        if ':gea_p90300' in source:
            query['stockSnapshotAsOfParameter'] = 'gea_p90300'
        tree = parse(query['request']['sql'])
        age_statistics(tree)

        for cte in tree.find_all(exp.CTE):
            if cte.alias == 'detail_shortage_source':
                cte.set('this', parse(source))
            if cte.alias == 'detail_pending':
                cte.set('this', pending[-1].this.copy())
        for cte in list(tree.find_all(exp.CTE)):
            if cte.alias != 'stock_rows' or 'current_shortage' in cte.this.named_selects:
                continue
            original = cte.this.copy()
            fields = [f's.{f} AS {f}' for f in original.named_selects if f != 'risk']
            fields.append(f'{risk} AS risk')
            for field in ['demand', 'allocated', 'shortage']:
                fields.append(f'CASE WHEN p.source_order_count > 0 AND COALESCE(o.invalid,0)=0 THEN COALESCE(o.{field},0) END AS current_{field}')
            wrapped = parse('SELECT '+', '.join(fields)+' FROM ('+render(original)+') AS s LEFT JOIN detail_pending AS o ON o.base=s.base AND o.sku=s.sku CROSS JOIN detail_order_presence AS p')
            wrapped.set(WITH_KEY, exp.With(expressions=[c.copy() for c in pending]))
            cte.set('this', wrapped)
        for cte in tree.find_all(exp.CTE):
            if cte.alias in ('stock_inputs', 'stock_rows') and 'detail_pending' in [t.name for t in cte.this.find_all(exp.Table)]:
                for expression in list(cte.this.expressions):
                    if expression.alias in ['current_demand', 'current_allocated']:
                        field = expression.alias.removeprefix('current_')
                        expression.replace(parse(f'CASE WHEN p.source_order_count > 0 THEN CASE WHEN o.sku IS NULL THEN 0 ELSE o.{field} END END AS current_{field}'))

        for cte in list(tree.find_all(exp.CTE)):
            if cte.alias == 'inventory_keys' and 'detail_pending' not in render(cte.this):
                original = cte.this.copy()
                cte.set('this', parse('SELECT k.base AS base,k.sku AS sku FROM ('+render(original)+') AS k UNION ALL SELECT o.base AS base,o.sku AS sku FROM detail_pending AS o LEFT JOIN ('+render(original)+') AS k ON k.base=o.base AND k.sku=o.sku WHERE k.sku IS NULL AND o.sku IS NOT NULL'))
        for select in tree.find_all(exp.Select):
            source_from = select.args.get(FROM_KEY)
            if not source_from or not isinstance(source_from.this, exp.Table):
                continue
            table = source_from.this.name
            if table == 'stock_rows':

                where = select.args.get('where')
                if where:
                    for case in list(where.find_all(exp.Case)):
                        if any(c.name == 'target' for c in case.find_all(exp.Column)):
                            case.replace(exp.column('risk', table='s'))
            if table in ['stock_rows', 'sku_rows'] and 'inventory' in select.named_selects and 'total' not in select.named_selects:
                alias = source_from.this.alias_or_name
                for field in ['current_demand', 'current_allocated', 'current_shortage']:
                    add(select, f'{alias}.{field} AS {field}')
        if name.endswith('.atomic'):
            for field in ['age_weighted_sum', 'age_qty', 'current_demand', 'current_allocated', 'current_shortage']:
                add(tree, f'p.{field} AS {field}')
            share_page_stock(tree)
        query['request']['sql'] = render(tree)
        query['resultColumns'] = tree.named_selects
        spec = query['parameterSpec']['gea_p3001']

        query['request']['sql'] = query['request']['sql'].replace("'缺失目标'", "'无目标'")
        if 'enum' in spec:
            spec['enum'] = list(dict.fromkeys(['无目标' if v == '缺失目标' else v for v in spec['enum']]))
    for name in ['page.dashboard-groups', 'page.structure-groups']:
        query = config['queries'][name]
        tree = parse(query['request']['sql'])

        where = tree.args.get('where')
        if name == 'page.structure-groups' and where:
            for comparison in list(where.find_all(exp.NEQ)):
                if any(value.this == '饺鲜说' for value in comparison.find_all(exp.Literal)):
                    comparison.replace(exp.true())
        age_statistics(tree)
        add(tree, 'SUM(g.age_weighted_sum) AS age_weighted_sum')
        add(tree, 'SUM(g.age_qty) AS age_qty')
        target = 'g.risk_target' if name == 'page.dashboard-groups' else 'g.final_target'
        available = f'g.risk_inventory >= 0 AND {target} > 0 AND g.daily_demand > 0 AND g.verified_outbound > 0'
        actual = 'g.risk_inventory * g.verified_outbound * 10'
        planned = f'{target} * g.daily_demand'
        for field, test in [
            ('low_stock_count', f'{available} AND ({actual} <= {planned} * 9 OR ({actual} > {planned} * 11 AND {actual} <= {planned} * 12))'),
            ('high_stock_count', f'{available} AND {actual} > {planned} * 12'),
            ('missing_target_count', available),
        ]:
            yes, no = (0, 1) if field == 'missing_target_count' else (1, 0)
            value = parse(f'SUM(CASE WHEN {test} THEN {yes} ELSE {no} END) AS {field}')
            if field in tree.named_selects:
                next(e for e in tree.expressions if e.alias == field).replace(value)
            else:
                tree.select(value, append=True, copy=False)
        query['request']['sql'] = render(tree)
        query['resultColumns'] = tree.named_selects
    return config

if __name__ == '__main__':
    PATH.write_text(json.dumps(update(json.loads(PATH.read_text())), ensure_ascii=False, indent=2)+'\n')
