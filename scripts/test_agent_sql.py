"""No network or credentials: exercise the direct executor's read-only boundary."""
import unittest
import sqlite3
import re
import sqlglot
from sqlglot.optimizer.qualify import qualify
from sqlite_test_dates import sqlite_snapshot_dates
from test_current_shortage_source import SourceFormula
from test_fc_aging_source import BranchAgingSource
from test_fc_import_query_depth import FcImportQueryShape
from test_base_shortage_ranking import BaseShortageRankingTests
from test_batch_age_lists import BatchAgeLists
from test_qll_structure import QllStructureAgeTests
from unittest.mock import patch
from agent_sql import ContractError, bind, inspect, validate_parameters, Executor, direct_preview_document, config_for

class BaseInventoryTurnoverQueryTests(unittest.TestCase):
    def test_transfer_daily_outbound_requires_a_single_verified_plan(self):
        config = config_for('aqkc')
        paired_fields = {'transfer_daily_outbound', 'transfer_outbound_count'}
        query_ids = ('snapshot.page.dashboard-groups', 'snapshot.page.structure-groups',
                     'summary.first-screen', 'summary.bootstrap')
        for query_id in query_ids:
            with self.subTest(query=query_id), sqlite3.connect(':memory:') as db:
                tree = sqlglot.parse_one(config['queries'][query_id]['request']['sql'], read='postgres')
                source_projection = next(
                    expression for selection in tree.find_all(sqlglot.exp.Select)
                    for expression in selection.expressions
                    if expression.alias == 'verified_outbound'
                    and any(column.table == 'm' for column in expression.find_all(sqlglot.exp.Column))
                )
                aggregate = next(selection for selection in tree.find_all(sqlglot.exp.Select)
                                 if paired_fields.issubset(selection.named_selects)
                                 and any(isinstance(expr.this, sqlglot.exp.Sum)
                                         for expr in selection.expressions
                                         if expr.alias in paired_fields))
                aggregates = [expr.sql(dialect='sqlite') for expr in aggregate.expressions
                              if expr.alias in paired_fields]
                db.execute('''CREATE TABLE facts (
                    target_source_rows INTEGER, daily_demand REAL, avg_daily_deliv_qty REAL
                )''')
                db.executemany('INSERT INTO facts VALUES (?, ?, ?)', [
                    (1, 900, 810), (1, 0, 0), (1, 300, 110),
                    (1, None, 370), (2, 200, 200), (0, 1000, 160), (1, 500, None),
                ])
                source = source_projection.sql(dialect='sqlite')
                self.assertEqual(db.execute(
                    f"SELECT {', '.join(aggregates)} FROM ("
                    f"SELECT {source} FROM facts AS m"
                    ") AS g"
                ).fetchone(), (920, 3))

    def test_first_screen_and_filtered_lists_resolve_plan_fields(self):
        config = config_for('aqkc')
        for query_id in ('summary.bootstrap', 'summary.first-screen',
                         'snapshot.page.dashboard-groups', 'snapshot.page.structure-groups',
                         'snapshot.page.sku-detail', 'snapshot.page.sku-detail.atomic'):
            with self.subTest(query=query_id):
                query = sqlglot.parse_one(config['queries'][query_id]['request']['sql'], read='postgres')
                qualify(query, dialect='postgres')

    def test_bootstrap_reads_inventory_and_age_from_the_same_ready_batch(self):
        config = config_for('aqkc')
        sql = config['queries']['summary.bootstrap']['request']['sql']
        tree = sqlglot.parse_one(sql, read='postgres')
        parts = {cte.alias: cte.this.sql(dialect='sqlite') for cte in tree.ctes}
        with sqlite3.connect(':memory:') as db:
            db.create_function('CONCAT', -1, lambda *values: ''.join(values) if None not in values else None)
            db.execute('''CREATE TABLE agents_inv_base_sku_day (
                inv_batch_id TEXT, inv_variant_id TEXT, month TEXT, stock_date TEXT,
                belong_base TEXT, category TEXT, inventory REAL, max_age REAL,
                weighted_age REAL, age_weight_qty REAL, unknown_age_qty REAL
            )''')
            db.executemany('INSERT INTO agents_inv_base_sku_day VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
                ('active', 'BASE_STOCK:纠偏', '2026-12-01', '2026-12-06', '华东', '汤圆', 120, None, None, None, None),
                ('active', 'BASE_STOCK:月初', '2026-12-01', '2026-12-06', '华东', '汤圆', 660, None, None, None, None),
                ('active', 'BASE_STOCK:纠偏', '2026-12-01', '2026-12-05', '华东', '汤圆', 550, None, None, None, None),
                ('other', 'BASE_STOCK:纠偏', '2026-12-01', '2026-12-06', '华东', '汤圆', 990, None, None, None, None),
                ('active', 'BASE_AGE', '2026-12-01', '2026-12-06', '华东', '汤圆', None, 70, 140, 2, 0),
                ('active', 'BASE_AGE', '2026-12-01', '2026-12-08', '华东', '汤圆', None, 85, 170, 2, 0),
                ('other', 'BASE_AGE', '2026-12-01', '2026-12-06', '华东', '汤圆', None, 99, 198, 2, 0),
            ])
            db.execute('''CREATE TABLE selected_daily_batch (
                batch_id TEXT, business_date TEXT, stock_date TEXT,
                target_month TEXT, default_inventory_version TEXT
            )''')
            self.assertEqual(db.execute(parts['b3_c0']).fetchall(), [])
            self.assertEqual(db.execute(parts['b5_c0']).fetchall(), [])
            db.execute("INSERT INTO selected_daily_batch VALUES ('active', '2026-12-07', '2026-12-06', '2026-12-01', '纠偏')")
            self.assertEqual(db.execute(parts['b3_c0']).fetchall(), [('华东', '汤圆', 120)])
            self.assertEqual(db.execute(parts['q1']).fetchone(), ('2026-12-06',))
            self.assertEqual(db.execute(parts['b5_c0']).fetchall(), [('华东', 70, 140, 2, 0)])

    def test_current_orders_use_published_base_sku_facts_at_each_grain(self):
        config = config_for('aqkc')
        query_id = 'snapshot.page.current-orders'
        with sqlite3.connect(':memory:') as db:
            db.execute("""CREATE TABLE agents_inv_base_sku_day (
                inv_batch_id TEXT, inv_variant_id TEXT, stock_date TEXT, belong_base TEXT,
                category TEXT, current_demand REAL, current_allocated REAL, current_shortage REAL
            )""")
            db.executemany('INSERT INTO agents_inv_base_sku_day VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
                ('active', 'BASE_STOCK:', '2026-11-30', '华东', '汤圆', 10, 6, 1),
                ('active', 'BASE_STOCK:', '2026-11-30', '华东', '汤圆', 5, 2, None),
                ('active', 'BASE_STOCK:', '2026-11-30', '华东', '饺子', 0, 0, 0),
                ('active', 'BASE_STOCK:', '2026-11-30', '郑州', '饺子', 12, 7, 3),
                ('active', 'BASE_STOCK:滚动', '2026-11-30', '华东', '汤圆', 99, 99, 99),
                ('previous', 'BASE_STOCK:', '2026-11-29', '华东', '汤圆', 99, 99, 99),
            ])
            db.execute("CREATE TABLE selected_daily_batch AS SELECT 'active' AS batch_id")
            values = {'gea_p90001': 'active', 'gea_p100082': 'active', 'gea_p1': False}
            expected = {
                ('2026-11-30', '华东', None, 15, 8, None),
                ('2026-11-30', '郑州', None, 12, 7, 3),
            }
            for id in (query_id, 'summary.bootstrap', 'summary.first-screen'):
                with self.subTest(query=id):
                    tree = sqlglot.parse_one(config['queries'][id]['request']['sql'], read='postgres')
                    query = tree if id == query_id else next(cte.this for cte in tree.ctes if cte.alias == 'q6')
                    self.assertEqual(set(db.execute(query.sql(dialect='sqlite'), values)), expected)
            sql = config['queries'][query_id]['request']['sql']
            self.assertEqual(set(db.execute(sql, {**values, 'gea_p1': True})), {
                ('2026-11-30', '华东', '汤圆', 15, 8, None),
                ('2026-11-30', '华东', '饺子', 0, 0, 0),
                ('2026-11-30', '郑州', '饺子', 12, 7, 3),
            })

    def test_order_support_uses_assessed_demand_even_when_nothing_shipped(self):
        config = config_for('aqkc')
        with sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE fact (ordered REAL, demand REAL, shortage REAL, shipped REAL, shipped_order_quantity REAL, invalid INTEGER)')
            db.executemany('INSERT INTO fact VALUES (?, ?, ?, ?, ?, ?)', [
                (100, 100, 25, 140, 100, 0),
                (50, 50, 5, 0, 0, 0),
            ])
            for query_id in ('page.workbench-support-by-base', 'snapshot.page.workbench-support-by-base',
                             'summary.bootstrap', 'summary.first-screen'):
                with self.subTest(query=query_id):
                    tree = sqlglot.parse_one(config['queries'][query_id]['request']['sql'], read='postgres')
                    order = next(select for select in tree.find_all(sqlglot.exp.Select)
                                 if any(item.alias == 'domain' and item.this.name == 'order'
                                        for item in select.expressions))
                    measures = [item.sql(dialect='sqlite') for item in order.expressions
                                if item.alias in ('need', 'shortage', 'shipped_order_quantity', 'shipped_quantity')]
                    self.assertEqual(db.execute('SELECT ' + ', '.join(measures) + ' FROM fact').fetchone(),
                                     (150, 30, 100, 140))

class StockObservationRollupTests(unittest.TestCase):
    """An empty matched cohort must not erase sibling cohorts; missing matched values still fail closed."""

    def test_configured_rollups_keep_empty_cohorts_separate_from_missing_values(self):
        config = config_for('apsplan')
        names = [f'covered_{scope}_{measure}' for scope in ['support', 'shippable'] for measure in ['quantity', 'demand']]
        checked = set()
        for query_id, query in config['queries'].items():
            if 'COUNT(g.covered_shippable_quantity)' in query['request']['sql']:
                self.fail('old NULL-poisoning rollup remains in ' + query_id)
            tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
            for select in tree.find_all(sqlglot.exp.Select):
                projections = [e for e in select.expressions if e.alias in names and any(c.table == 'g' for c in e.find_all(sqlglot.exp.Column))]
                if len(projections) != 4:
                    continue
                checked.add(query_id)
                sql = 'SELECT ' + ', '.join(e.sql(dialect='sqlite') for e in projections) + ' FROM fixture AS g'
                with sqlite3.connect(':memory:') as db:
                    db.execute('CREATE TABLE fixture (' + ', '.join(f'covered_{scope}_{field} REAL' for scope in ['support', 'shippable'] for field in ['count', 'quantity', 'demand']) + ')')
                    for scenario, rows, expected in [
                        ('empty sibling', [(3, 30, 3), (0, None, None), (2, 20, 2)], (50, 5, 50, 5)),
                        ('zero stock', [(3, 0, 3), (0, None, None)], (0, 3, 0, 3)),
                        ('no matched records', [(0, None, None)], (0, 0, 0, 0)),
                        ('missing matched quantity', [(3, None, 3), (0, None, None)], (None, 3, None, 3)),
                        ('missing cohort count', [(None, 30, 3)], (None, None, None, None)),
                    ]:
                        with self.subTest(query=query_id, scenario=scenario):
                            db.execute('DELETE FROM fixture')
                            db.executemany('INSERT INTO fixture VALUES (?,?,?,?,?,?)', [row + row for row in rows])
                            self.assertEqual(db.execute(sql).fetchone(), expected)
        self.assertEqual(checked, {
            'drill.organization.shippable',
            'drill.organization.shippable.count',
            'drill.organization.stock',
            'drill.organization.stock.count',
            'drill.product.shippable',
            'drill.product.shippable.count',
            'drill.product.stock',
            'drill.product.stock.atomic',
            'drill.product.stock.count',
            'overview.shippable',
            'overview.shippable.count',
            'overview.current-stock',
            'overview.current-stock.count',
            'overview.stock',
            'overview.stock.count',
            'overview.stock-with-date',
            'overview.stock-with-date.count',
        })

class AccuracyBaseSqlTests(unittest.TestCase):
    """Execute configured aggregates on isolated fixtures; never contact a database."""

    def setUp(self):
        self.config = config_for('apsplan')
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.create_function('CONCAT', -1, lambda *values: ''.join(str(value) for value in values if value is not None))
        self.addCleanup(self.db.close)
        self.db.execute('CREATE TABLE agents_order_execute_isontime_mi (new_material_code TEXT, product_categ_name TEXT, pinxiang TEXT, material_group_name TEXT)')
        self.db.execute('CREATE TABLE agents_scm_material_in_out_summary_d (material_code TEXT, product_categ_name TEXT, material_group_name TEXT)')
        self.db.execute('CREATE TABLE agents_scm_demand_sales_f (source_flag TEXT, stat_month TEXT, belong_name TEXT, product_categ_name TEXT, material_group_name TEXT, material_code TEXT, region_code TEXT, province_region_code TEXT, region_name TEXT, province_region_name TEXT, material_name TEXT, plan_qty_initial REAL, plan_qty_adjusted REAL, order_qty_origin REAL, act_dl_qty REAL)')
        for source in ['基地口径', '销售口径']:
            for base, plan, actual in [('华东', 100, 100), ('郑州', 900, 0)]:
                self.insert(source, base, plan, actual)

    def insert(self, source, base, plan, actual):
        self.db.execute('INSERT INTO agents_scm_demand_sales_f VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                        (source, '2026-10-01', base, '水饺', '饺子', 'SKU1', 'R1', 'P1', '大区', '省区', '商品', plan, plan, actual, actual))

    def read(self, query_id, **values):
        query = self.config['queries'][query_id]
        inputs = {spec['name']: query['request']['parameters'][key] for key, spec in query['parameterSpec'].items()}
        inputs.update(values)
        params = validate_parameters(query, inputs, query_id)
        tree = sqlglot.parse_one(query['request']['sql'], read='postgres')

        for cast in list(tree.find_all(sqlglot.exp.Cast)):
            if cast.args['to'].this == sqlglot.exp.DataType.Type.DATE:
                cast.replace(cast.this.copy())
        sql = tree.sql(dialect='sqlite').replace('ARRAY_AGG(', 'JSON_GROUP_ARRAY(')
        for key, value in list(params.items()):
            if isinstance(value, list):
                names = [key + '_' + str(i) for i in range(len(value))]
                sql = re.sub(':' + key + r'\b', ', '.join(':' + name for name in names), sql)
                params.pop(key)
                params.update(zip(names, value))
        return [dict(row) for row in self.db.execute(sql, params)]

    def test_lantern_accuracy_resolves_missing_categories_without_including_other_products(self):
        self.db.execute("UPDATE agents_scm_demand_sales_f SET material_code = 'L1', product_categ_name = NULL WHERE source_flag = '销售口径' AND belong_name = '华东'")
        self.db.execute("INSERT INTO agents_order_execute_isontime_mi VALUES ('L1', '汤圆', NULL, NULL)")
        self.db.execute("INSERT INTO agents_order_execute_isontime_mi VALUES ('SKU1', '汤圆', NULL, NULL)")
        self.db.execute('CREATE TABLE agents_scm_cust_deliv_daily_di (ship_month TEXT, act_ship_date TEXT, product_categ_name TEXT, region_name TEXT, province_region_name TEXT, act_dl_qty REAL)')
        self.db.executemany('INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?,?,?,?,?,?)', [
            ('202610', '20261001', '汤圆', '大区', '省区', 35),
            ('202610', '20261003', '汤圆', '大区', '省区', 15),
            ('202610', '20261004', '汤圆', '大区', '省区', 900),
            ('202610', '20261002', '饺子', '大区', '省区', 1200),
            ('202610', '20261002', '汤圆', '无计划大区', '省区', 5),
        ])
        values = dict(start_month='2026-10-01', end_month_exclusive='2026-11-01', end_exclusive='20261004')
        rows = self.read('lantern.accuracy', **values)
        self.assertEqual({r['region']: (r['submitted_plan_qty'], r['shipped_qty']) for r in rows},
                         {'大区': (100, 50), '无计划大区': (None, 5)})
        self.assertEqual(self.read('lantern.accuracy.count', **values), [{'total': 2}])

    def test_summary_and_drill_keep_base_without_changing_company_totals(self):
        for section in ['sales-accuracy', 'demand-accuracy']:
            for prefix in ['page.', 'overview.', 'drill.organization.', 'drill.product.']:
                with self.subTest(section=section, prefix=prefix):
                    rows = self.read(prefix + section)
                    self.assertEqual({row['base'] for row in rows}, {'华东', '郑州'})
                    self.assertEqual(sum(row['initial_plan'] for row in rows), 1000)
                    self.assertEqual(sum(row['initial_deviation'] for row in rows), 900)
                    count = self.read(prefix + section + '.count')
                    self.assertEqual(count, [{'total': 2}])
                    self.assertEqual(len(self.read(prefix + section, base_mode='equal', base='华东')), 1)

    def test_missing_accuracy_inputs_are_zero_before_absolute_deviation(self):
        self.db.execute('DELETE FROM agents_scm_demand_sales_f')
        self.insert('销售口径', '华东', 100, None)
        self.insert('销售口径', '郑州', None, 20)
        for prefix in ['page.', 'overview.', 'drill.organization.', 'drill.product.']:
            rows = self.read(prefix + 'demand-accuracy')
            self.assertEqual(sum(r['initial_plan'] for r in rows), 100)
            self.assertEqual(sum(r['adjusted_plan'] for r in rows), 100)
            self.assertEqual(sum(r['actual'] for r in rows), 20)
            self.assertEqual(sum(r['initial_deviation'] for r in rows), 120)
            self.assertEqual(sum(r['adjusted_deviation'] for r in rows), 120)

    def test_group_rate_is_weighted_and_base_options_match_source(self):
        company = self.read('accuracy.summary')[0]
        self.assertAlmostEqual(company['accuracy_rate'], 0.1)
        rows = self.read('accuracy.groups', group_level='base')
        self.assertEqual({row['base']: row['accuracy_rate'] for row in rows}, {'华东': 1, '郑州': 0})
        self.assertEqual(self.read('accuracy.groups_count', group_level='base'), [{'total': 2}])
        self.assertEqual({row['option_value'] for row in self.read('accuracy.options', option_field='base')}, {'华东', '郑州'})
        self.assertEqual(self.read('accuracy.options_count', option_field='base'), [{'total': 2}])

    def test_equal_and_missing_base_are_separate_and_paging_requeries_ten(self):
        self.insert('销售口径', '  ', 20, 20)
        missing = self.read('accuracy.detail', source_flag='销售口径', base_mode='missing')
        self.assertEqual(len(missing), 1)
        self.assertIsNone(missing[0]['base'])
        self.assertEqual(self.read('accuracy.count', source_flag='销售口径', base_mode='equal', base='华东'), [{'total': 1}])
        for n in range(12):
            self.insert('销售口径', '测试基地' + str(n).zfill(2), 1, 1)
        first = self.read('page.sales-accuracy')
        second = self.read('page.sales-accuracy', offset=10)
        self.assertEqual(len(first), 10)
        self.assertEqual(len(second), 5)
        self.assertTrue({row['base'] for row in first}.isdisjoint(row['base'] for row in second))

class BudgetPerformanceSqlTests(unittest.TestCase):
    read = AccuracyBaseSqlTests.read

    def setUp(self):
        self.config = config_for('apsplan')
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.db.execute('CREATE TABLE agents_scm_cust_plan_order_analysis_d (month TEXT, create_date TEXT, cust_code TEXT, material_code TEXT, simulation_need_mny REAL)')
        self.db.execute('CREATE TABLE agents_scm_cust_deliv_daily_di (act_ship_date TEXT, cust_code TEXT, material_code TEXT, income_excl_tax_local REAL)')
        self.db.executemany('INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES (?,?,?,?,?)', [('202610', '2026-10-19', ' A ', 'S1', 100), ('202610', '2026-10-20', 'A', 'S1', 200), ('202610', '2026-10-21', 'A', 'S1', 999)])
        self.db.executemany('INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?,?,?,?)', [('20261018', 'A', 'S1', 30), ('20261019', 'A', 'S1', 50), ('20261021', 'A', 'S1', 999)])

    def test_lantern_budget_excludes_other_products_from_budget_and_income(self):
        self.db.execute('CREATE TABLE agents_order_execute_isontime_mi (new_material_code TEXT, product_categ_name TEXT)')
        self.db.execute('CREATE TABLE agents_scm_material_in_out_summary_d (material_code TEXT, product_categ_name TEXT)')
        self.db.executemany('INSERT INTO agents_order_execute_isontime_mi VALUES (?,?)',
                            [('S1', '汤圆'), ('S1', '汤圆'), ('S2', '水饺')])
        self.db.execute("INSERT INTO agents_scm_material_in_out_summary_d VALUES ('S1', '汤圆')")
        self.db.execute("INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES ('202610','2026-10-20','A','S2',400)")
        self.db.execute("INSERT INTO agents_scm_cust_deliv_daily_di VALUES ('20261019','A','S2',500)")
        row = self.read('lantern.budget')[0]
        self.assertEqual((row['actual'], row['budget'], row['matched_keys']), (80, 200, 1))
        self.assertEqual(self.read('lantern.budget.count'), [{'total': 1}])
        company = self.read('page.budget-performance')[0]
        self.assertEqual((company['actual'], company['budget']), (580, 600))

    def test_lantern_sales_group_skus_use_the_same_province_and_group_as_parent(self):
        self.db.execute('CREATE TABLE agents_order_execute_isontime_mi (new_material_code TEXT, product_categ_name TEXT)')
        self.db.execute('CREATE TABLE agents_scm_material_in_out_summary_d (material_code TEXT, product_categ_name TEXT)')
        self.db.execute("INSERT INTO agents_order_execute_isontime_mi VALUES ('S1','汤圆')")
        for table in ('agents_scm_cust_plan_order_analysis_d', 'agents_scm_cust_deliv_daily_di'):
            for field, value in [('region_name','大区甲'), ('province_region_name','省区乙'),
                                 ('sales_group_code','101'), ('sales_group_name','组丙')]:
                self.db.execute(f"ALTER TABLE {table} ADD COLUMN {field} TEXT DEFAULT '{value}'")
        self.db.execute("""INSERT INTO agents_scm_cust_deliv_daily_di
                        VALUES ('20261019','A','S1',900,'大区甲','省区丁','101','组丙')""")
        roots = self.read('lantern.sales-org-budget')
        self.assertEqual({row['province']: row['actual'] for row in roots},
                         {'省区乙': 80, '省区丁': 900})
        scope = dict(org_region='大区甲', org_province='省区乙', org_sales_group='101')
        sku = self.read('lantern.sales-org-sku-budget', **scope)
        self.assertEqual([(row['sku'], row['actual'], row['budget']) for row in sku],
                         [('S1', 80, 200)])
        self.assertEqual(self.read('lantern.sales-org-sku-budget.count', **scope), [{'total': 1}])
        self.db.executemany("""INSERT INTO agents_scm_cust_plan_order_analysis_d
                             VALUES ('202610','2026-10-20',?,'S1',?,'大区甲','省区乙',?,?)""",
                            [('B', 30, '', '虚拟组一'), ('C', 40, '  ', '虚拟组二')])
        for query in ('lantern.sales-org-budget', 'drill.organization.sales-budget-groups'):
            rows = self.read(query)
            missing = {r['sales_group']: r['budget'] for r in rows if r['sales_group'] != '101'}
            self.assertEqual(missing, {'未编码·虚拟组一': 30, '未编码·虚拟组二': 40})
            self.assertEqual(self.read(query + '.count'), [{'total': len(rows)}])
        scope['org_sales_group'] = '未编码·虚拟组一'
        self.assertEqual([(r['sku'], r['budget']) for r in self.read('lantern.sales-org-sku-budget', **scope)],
                         [('S1', 30)])


    def test_daily_income_does_not_multiply_budget_and_cutoff_excludes_future(self):
        row = self.read('page.budget-performance')[0]
        self.assertEqual((row['matched_budget'], row['matched_income'], row['matched_keys']), (200, 80, 1))
        self.assertEqual((row['budget_date'], row['source_date']), ('2026-10-20', '20261019'))
        self.assertEqual((row['actual'], row['budget']), (80, 200))
        self.assertEqual(self.read('page.budget-performance.count'), [{'total': 1}])
        previous = self.read('page.budget-performance', as_of='2026-10-19', end_exclusive='20261020')[0]
        self.assertEqual(previous['budget'], 100)

    def test_missing_numbers_preserve_known_totals_and_duplicates_remain_diagnosed(self):
        self.db.execute("INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES ('202610','2026-10-20','B','S2',NULL)")
        self.db.execute("INSERT INTO agents_scm_cust_deliv_daily_di VALUES ('20261019','B','S2',NULL)")
        row = self.read('page.budget-performance')[0]
        self.assertEqual((row['actual'], row['budget']), (80, 200))
        self.assertEqual((row['missing_budget_keys'], row['missing_income_records'], row['matched_keys']), (1, 1, 1))
        self.db.execute("INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES ('202610','2026-10-20','A','S1',200)")
        row = self.read('page.budget-performance')[0]
        self.assertEqual(row['matched_keys'], 0)
        self.assertIsNone(row['matched_budget'])

    def test_matching_requires_both_customer_and_sku_and_preserves_returns(self):
        self.db.executemany('INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?,?,?,?)', [('20261019', 'A', 'S1', -5), ('20261019', 'B', 'S1', 300), ('20261019', 'A', 'S2', 400)])
        row = self.read('page.budget-performance')[0]
        self.assertEqual(row['matched_income'], 75)
        self.assertEqual(row['actual'], 775)
        self.assertEqual(row['income_keys'], 3)

    def test_missing_income_and_confirmed_zero_remain_distinct(self):
        self.db.execute('UPDATE agents_scm_cust_deliv_daily_di SET income_excl_tax_local = NULL')
        self.assertIsNone(self.read('page.budget-performance')[0]['actual'])
        self.db.execute("UPDATE agents_scm_cust_deliv_daily_di SET income_excl_tax_local = 0 WHERE act_ship_date = '20261018'")
        self.assertEqual(self.read('page.budget-performance')[0]['actual'], 0)
        self.db.execute('DELETE FROM agents_scm_cust_deliv_daily_di')
        self.assertIsNone(self.read('page.budget-performance')[0]['actual'])
        self.assertEqual(self.read('page.budget-performance.count'), [{'total': 1}])

    def test_default_ten_month_rows_and_offset_requery(self):
        self.db.execute('DELETE FROM agents_scm_cust_plan_order_analysis_d')
        self.db.execute('DELETE FROM agents_scm_cust_deliv_daily_di')
        for month in range(1,13):
            self.db.execute('INSERT INTO agents_scm_cust_plan_order_analysis_d VALUES (?,?,?,?,?)', (f'2026{month:02d}', f'2026-{month:02d}-01', 'A', 'S1', 100))
        values = dict(start_month='202601', end_month_exclusive='202701', as_of='2026-12-31', start='20260101', end_exclusive='20270101')
        first = self.read('page.budget-performance', **values)
        second = self.read('page.budget-performance', **values, offset=10)
        self.assertEqual((len(first), len(second)), (10,2))
        self.assertTrue({r['month'] for r in first}.isdisjoint(r['month'] for r in second))

class BranchOrderCountTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:'); self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.db.execute('CREATE TABLE filtered (from_order TEXT, sku TEXT, category TEXT, shortage REAL, ordered REAL, demand REAL, shipped REAL, shipped_order_quantity REAL, invalid INTEGER, source_occupied REAL)')
        query = config_for('fc')['queries']['orders.summary']['request']['sql']
        self.sql = 'SELECT ' + query.rsplit(' SELECT ', 1)[1]

    def insert(self, order, sku, shortage, invalid=0, shipped=10, category=None):
        self.db.execute('INSERT INTO filtered VALUES (?,?,?,?,?,?,?,?,?,?)', (order, sku, category, shortage, 10, 10, shipped, 10, invalid, 10))

    def result(self):
        return dict(self.db.execute(self.sql).fetchone())

    def test_monthly_counts_are_distinct_and_not_detail_row_counts(self):
        self.insert(' A ', 'S1', 1); self.insert('A', 'S1', 2); self.insert('B', 'S2', 0); self.insert('C', 'S3', 3)
        row = self.result()
        self.assertEqual((row['row_count'], row['from_order_count'], row['affected_from_order_count'], row['shortage_sku_count']), (4,3,2,2))

    def test_fulfillment_includes_zero_shipments_and_does_not_credit_overshipment(self):
        self.insert('A', 'S1', 0, shipped=20)
        self.insert('B', 'S2', 10, shipped=0)
        self.insert('C', 'S3', 10, shipped=0, category='饺鲜说')
        row = self.result()
        self.assertEqual((row['fulfillment_order_quantity'],row['fulfillment_shipped_quantity'],row['fulfillment_rate']),(20,10,0.5))
        self.insert('D', 'S4', None)
        self.assertIsNone(self.result()['fulfillment_rate'])

    def test_missing_identity_or_invalid_shortage_never_becomes_zero_skus(self):
        for sku, shortage, invalid in [(' ', 2, 0), ('S1', None, 0), ('S1', -1, 1), ('S1', 20, 1)]:
            self.db.execute('DELETE FROM filtered'); self.insert(None, sku, shortage, invalid)
            row = self.result()
            self.assertIsNone(row['shortage_sku_count']); self.assertEqual(row['missing_order_identity'], 1)

    def test_known_empty_or_no_shortage_preserves_zero(self):
        self.assertEqual(self.result()['shortage_sku_count'], 0)
        self.insert('A', 'S1', 0)
        self.assertEqual(self.result()['shortage_sku_count'], 0)

class DatedFactoryShipmentTests(unittest.TestCase):
    read = AccuracyBaseSqlTests.read

    def setUp(self):
        self.config = config_for('qll')
        self.db = sqlite3.connect(':memory:'); self.db.row_factory = sqlite3.Row
        self.addCleanup(self.db.close)
        self.db.execute('CREATE TABLE agents_scm_cust_deliv_daily_di (belong_base TEXT,material_code TEXT,material_name TEXT,product_categ_name TEXT,act_ship_date TEXT,act_dl_qty REAL,plant_flag TEXT)')
        self.db.executemany('INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?,?,?,?,?,?,?)', [
            ('华东','S1','商品','品类','20261010',100,'工厂'), ('华东','S1','商品','品类','20261011',-5,'工厂'),
            ('华东','S2','商品2','品类','20260925',20,'工厂'), ('华东','S1','商品','品类','20261021',900,'工厂'),
            ('华东','S1','商品','品类','20261010',700,'分仓'), (None,'S3','商品3','品类','20261010',30,'工厂')])

    def test_month_and_rolling_signed_quantities_do_not_double_count_branch_or_future(self):
        for agent in ['aqkc','fc','qll','apsplan']:
            self.config=config_for(agent); row=self.read('base_shipments.summary')[0]
            self.assertEqual((row['month_ship_positive'],row['month_ship_net'],row['month_ship_negative']), (130,125,5))
            self.assertEqual((row['rolling_ship_positive'],row['rolling_ship_net']), (150,145))
            self.assertEqual(row['unknown_base_records'],1)
            self.assertEqual(self.read('base_shipments.count'),[{'total':3}])

    def test_absent_month_null_amount_zero_and_unknown_base_have_distinct_meanings(self):
        rows=self.read('base_shipments.detail'); bysku={x['sku']:x for x in rows}
        self.assertIsNone(bysku['S2']['month_ship_positive'])
        self.db.execute("INSERT INTO agents_scm_cust_deliv_daily_di VALUES ('华东','S1','商品','品类','20261012',NULL,'工厂')")
        self.assertIsNone(self.read('base_shipments.summary')[0]['month_ship_net'])
        self.db.execute("INSERT INTO agents_scm_cust_deliv_daily_di VALUES ('华东','ZERO','零商品','品类','20261012',0,'工厂')")
        self.assertEqual(self.read('base_shipments.detail',sku='ZERO')[0]['month_ship_positive'],0)

    def test_base_scope_is_explicit_and_ten_row_pages_requery_offset(self):
        filtered=self.read('base_shipments.summary',bases_enabled=True,bases=['华东'])[0]
        self.assertEqual((filtered['month_ship_positive'],filtered['unknown_base_records']), (100,0))
        for n in range(12):
            self.db.execute('INSERT INTO agents_scm_cust_deliv_daily_di VALUES (?,?,?,?,?,?,?)', ('华东',f'X{n:02d}','商品','品类','20261010',1,'工厂'))
        first=self.read('base_shipments.detail');second=self.read('base_shipments.detail',offset=10)
        self.assertEqual((len(first),len(second)),(10,5));self.assertTrue({(x['base'],x['sku']) for x in first}.isdisjoint({(x['base'],x['sku']) for x in second}))

class PartialWarehouseHealthTests(unittest.TestCase):
    def test_known_quantities_do_not_replace_incomplete_totals(self):
        for agent in ['aqkc','fc','qll','apsplan']:
            q=config_for(agent)['queries']['health.summary']['request']['sql']
            sql='SELECT '+q.rsplit(' SELECT ',1)[1]
            columns=sorted(set(re.findall(r'r\.([a-z_]+)',sql)))
            db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
            try:
                db.execute('CREATE TABLE filtered ('+', '.join(k+' REAL' for k in columns)+')')
                for available in [20,None]:
                    values={k:0 for k in columns}; values.update(total_qty=50,available_qty=available,pack_unit_qty=0,freeze_qty=0,source_rows=1)
                    db.execute('INSERT INTO filtered VALUES ('+','.join('?' for _ in columns)+')',[values[k] for k in columns])
                row=dict(db.execute(sql).fetchone())
                self.assertIsNone(row['available_qty']);self.assertEqual(row['known_available_qty'],20);self.assertEqual(row['known_available_qty_count'],1)
                self.assertEqual(row['known_pack_unit_qty'],0);self.assertEqual(row['known_pack_unit_qty_count'],2)
            finally:db.close()

class ReadOnlySqlTests(unittest.TestCase):
    def test_direct_catalog_is_shared_by_pages_and_expires_without_caching_results(self):
        executor = Executor('/unused')
        catalog = {'source': {'code'}}
        with patch.object(executor, 'schema', return_value=catalog) as scan:
            first = executor.query_schema(object())
            second = executor.query_schema(object())
            self.assertEqual(first, second)
            self.assertEqual(scan.call_count, 1)
            with patch('agent_sql.time.monotonic', return_value=10**20):
                executor.query_schema(object())
            self.assertEqual(scan.call_count, 2)

    def test_parsed_syntax_reuse_still_checks_schema_and_parameter_shape_on_every_call(self):
        sql = 'SELECT t.code AS cached_code FROM parser_cache_probe AS t WHERE t.code=:gea_p1'
        with patch('agent_sql.sqlglot.parse', wraps=sqlglot.parse) as parse:
            first = inspect(sql, {'gea_p1': 'A'}, {'parser_cache_probe': {'code'}})
            second = inspect(sql, {'gea_p1': 'B'}, {'parser_cache_probe': {'code'}})
            self.assertIsNot(first, second)
            first.expressions[0].set('alias', sqlglot.exp.to_identifier('changed_by_caller'))
            self.assertEqual(inspect(sql, {'gea_p1': 'C'}, {'parser_cache_probe': {'code'}}).named_selects, ['cached_code'])
            with self.assertRaises(ContractError):
                inspect(sql, {'gea_p1': 'B'}, {'parser_cache_probe': {'other'}})
            with self.assertRaises(ContractError):
                inspect(sql, {'gea_p1': ['B']}, {'parser_cache_probe': {'code'}})
            self.assertEqual(parse.call_count, 1)

    def test_target_month_and_inventory_month_are_separate_only_when_explicitly_configured(self):
        query = config_for('aqkc')['queries']['page.base-stock']
        values = {spec['name']: query['request']['parameters'][key] for key, spec in query['parameterSpec'].items()}
        values.update(month='2026-11-01', stock_month='2026-10-01', stock_date='2026-10-14')
        validate_parameters(query, values)
        values['stock_month'] = '2026-11-01'
        with self.assertRaises(ContractError):
            validate_parameters(query, values)

    def test_loopback_preview_changes_only_meta_network_scope(self):
        document = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; connect-src \'none\'"><script>const original="connect-src \'none\'";</script>'
        preview = direct_preview_document(document)
        self.assertIn("default-src 'none'; connect-src 'self'", preview)
        self.assertIn('const original="connect-src \'none\'"', preview)
        self.assertIn("connect-src 'none'", document)

    def test_values_never_become_sql_text(self):
        value = "x'); DROP TABLE t; --"
        sql, parameters = bind('SELECT t.code AS code FROM source AS t WHERE t.code=:gea_p1', {'gea_p1': value})
        self.assertNotIn(value, sql)
        self.assertEqual(parameters['gea_p1'], value)

    def test_collection_is_bound_and_quoted_placeholders_are_not_rewritten(self):
        sql, values = bind("SELECT ':gea_p1' AS literal FROM source AS t WHERE t.code IN (:gea_p1)", {'gea_p1': ['01', '02']})
        self.assertIn("':gea_p1'", sql)
        self.assertIn('%(gea_p1_0)s, %(gea_p1_1)s', sql)
        self.assertEqual(values, {'gea_p1_0': '01', 'gea_p1_1': '02'})

    def test_no_statement_can_write_or_expand_unknown_resources(self):
        for sql in (
            'DELETE FROM source',
            'SELECT t.code AS code FROM source AS t; DELETE FROM source',
            'WITH changed AS (DELETE FROM source RETURNING code) SELECT changed.code AS code FROM changed AS changed',
            'SELECT t.code AS code FROM private.source AS t',
            'SELECT t.secret AS secret FROM source AS t',
            'SELECT dangerous(t.code) AS value FROM source AS t',
            'SELECT t.* FROM source AS t',
        ):
            with self.subTest(sql=sql), self.assertRaises(ContractError):
                inspect(sql, {}, {'source': {'code'}})

    def test_scope_separator_literal_is_not_a_postgres_cast_or_keyword(self):
        inspect("SELECT CONCAT(t.code, '::RECURSIVE USING') AS code FROM source AS t", {}, {'source': {'code'}})
        with self.assertRaises(ContractError):
            inspect('SELECT t.code::text AS code FROM source AS t', {}, {'source': {'code'}})

    def test_only_published_subset_shape_is_allowed(self):
        tree = inspect('SELECT t.code AS code, COUNT(*) AS total FROM source AS t GROUP BY t.code', {}, {'source': {'code'}})
        self.assertEqual(tree.named_selects, ['code', 'total'])

    def test_parameter_contract_rejects_sql_and_invalid_calendar_dates(self):
        query = {'parameterSpec': {'gea_p1': {'name': 'day', 'type': 'string', 'format': 'YYYY-MM-DD', 'nullable': False}}}
        for values in ({'day': '2026-02-30'}, {'day': '2026-10-15', 'sql': 'SELECT 1'}):
            with self.assertRaises(ContractError):
                validate_parameters(query, values)

    def test_unknown_query_fails_before_connecting(self):
        executor = Executor('/path/that/must/not/be/read')
        with self.assertRaises(ContractError) as error:
            executor.execute('dealer', '__unknown__', {})
        self.assertEqual(error.exception.code, 'QUERY_NOT_REGISTERED')

class FcReplenishmentCoverageTests(unittest.TestCase):
    """Execute the shipped config against independent inventory/plan/shipment grains."""
    def test_confirmation_pages_survive_gateway_default_limit_without_missing_rows(self):
        for index in range(250):
            self.insert('agents_scm_warehouse_transfer_plan_data_d', warehouseid='WH1', material_code=f'PAGE{index:03}', warehouse_month_out_plan=310, warehouse_future30_qty=300, warehouse_transfer_qty=0, transfer_onway_qty=0, transfer_prepare_qty=0, stat_month='202610')
            self.insert('agents_scm_inventory_sku_data_d', warehouseid='WH1', material_code=f'PAGE{index:03}', month_date='20261019', warehouse_classify='20', live_qty=0, available_qty=0, pack_unit_qty=0, freeze_qty=0)
        for query_id in ['replenishment.detail.atomic', 'replenishment-suggestions.detail.atomic']:
            query = self.config['queries'][query_id]
            tree = sqlglot.parse_one(query['request']['sql'], read='postgres')

            def gateway_page(offset):
                limit = tree.args.get('limit')
                bound = query['parameterSpec'][limit.expression.this]['name'] if limit else None
                gateway_size = 200 if bound == 'page_size' else 50
                return self.read(query_id, page_size=200, offset=offset)[:gateway_size]
            first = gateway_page(0)
            self.assertEqual(len(first), 200, query_id)
            total = first[0]['page_scope_total']
            second = gateway_page(200)
            self.assertEqual(len(second), total - 200, query_id)
            self.assertEqual(len({(r['warehouse_code'], r['sku']) for r in first + second}), total)
            self.assertTrue(all(r['page_scope_total'] == total for r in first + second))
            empty = gateway_page(400)
            self.assertEqual(len(empty), 1)
            self.assertEqual(empty[0]['page_scope_total'], total)
            self.assertIn(empty[0]['page_row_present'], (0, None))
            self.assertIsNone(empty[0]['sku'])

    def test_branch_stock_and_snapshot_exclude_base_and_other_warehouse_classes(self):
        for kind, qty in [('01',1000),('02',2000),('03',4000)]:
            self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='OTHER'+kind,warehouse_classify=kind,material_code='S1',live_qty=qty,available_qty=qty,prod_date='2026-01-01')
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261020',warehouseid='BASE-LATER',warehouse_classify='01',material_code='S1',live_qty=10,available_qty=10)
        self.assertEqual(self.read('health.summary')[0]['total_qty'],130)
        self.assertEqual(self.read('replenishment.summary')[0]['inventory_qty'],130)
        snapshot = self.read('source.branch-stock-date')[0]
        self.assertEqual(snapshot['day'], '2026-10-19')
        self.assertEqual(snapshot['total_qty'], 130)

    def test_suggestion_pages_filter_before_count_and_rank_without_scanning_zero_rows(self):
        first = self.read('replenishment-suggestions.detail.atomic',page_size=1,offset=0)
        self.assertEqual((first[0]['sku'],first[0]['recommended_qty'],first[0]['page_scope_total']),('S1',50,1))
        empty = self.read('replenishment-suggestions.detail.atomic',page_size=1,offset=1)
        self.assertEqual((empty[0]['page_scope_total'],empty[0]['page_row_present']),(1,0))
        self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET available_qty=0,live_qty=0 WHERE material_code='S2'")
        self.insert('agents_scm_warehouse_transfer_plan_data_d',warehouseid='WH1',material_code='S2',stat_month='202610',warehouse_month_out_plan=62,warehouse_future30_qty=60,warehouse_transfer_qty=0,transfer_onway_qty=0,transfer_prepare_qty=0)
        page1=self.read('replenishment-suggestions.detail.atomic',page_size=1,offset=0)
        page2=self.read('replenishment-suggestions.detail.atomic',page_size=1,offset=1)
        self.assertEqual([page1[0]['sku'],page2[0]['sku']],['S1','S2'])
        self.assertEqual([page1[0]['recommended_qty'],page2[0]['recommended_qty']],[50,20])
        self.assertEqual([page1[0]['page_scope_total'],page2[0]['page_scope_total']],[2,2])
        self.assertEqual(self.read('replenishment-suggestions.count'),[{'total':2}])

    def setUp(self):
        self.config = config_for('fc')
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        import math
        self.db.create_function('CONCAT', -1, lambda *values: ''.join(str(v) for v in values if v is not None))
        self.db.create_function('CEIL', 1, lambda value: None if value is None else math.ceil(value))
        self.db.create_function('FLOOR', 1, lambda value: None if value is None else math.floor(value))
        tables = {
            'agents_dim_product_list_mi': 'material_code material_name product_item_name',
            'agents_scm_inventory_sku_data_d': 'warehouseid material_code prod_date sap_warehouseid plant quality_batch is_good_prod live_qty available_qty pack_unit_qty freeze_qty warehouse_classify unrestricted_qty month_date warehouse_name belong_base material_name',
            'agents_order_execute_isontime_mi': 'new_material_code new_material_name',
            'agents_scm_warehouse_transfer_plan_data_d': 'warehouseid material_code warehouse_name material_name product_categ_name future30_avg_plan warehouse_month_out_plan warehouse_future30_qty warehouse_transfer_qty transfer_onway_qty transfer_prepare_qty last_month_actual_qty current_day_avg_qty stat_month warehouse_month_transfer_plan',
            'agents_scm_cust_deliv_daily_di': 'warehouse material_code material_name material_group_name product_categ_name act_ship_date act_dl_qty warehouse_classify belong_base',
            'agents_scm_execute_detail_d': 'qtysigned cust_order_no cust_code material_code material_name pickup_point pickup_point_name belong_base bizflowstatus adjust_order_qty qtyordered qtyallocated qtyshipped bizunitconvertrate delivery_qty detailstatus order_close_time wms_close_time canceltime dmscanceltime load_time executeorderno executeorderlineno fromorderno receive_wh warehouseid header_addtime packingunitmain packingunitconvertrate orderstatus order_type prapare_order_status cust_name bdwctime requireddeliverytime',
            'agents_scm_material_in_out_summary_d': 'warehouseid pickup_point material_code material_name material_group_name warehouse_name product_categ_name',
        }
        numeric = set('qtysigned adjust_order_qty qtyordered qtyallocated qtyshipped bizunitconvertrate delivery_qty detailstatus live_qty unrestricted_qty is_overaged overaged_qty total_qty available_qty pack_unit_qty freeze_qty is_low_stock is_high_stock safe_stock_qty target_stock_qty current_stock age_days future30_avg_plan warehouse_month_out_plan warehouse_future30_qty warehouse_transfer_qty transfer_onway_qty transfer_prepare_qty warehouse_month_transfer_plan manual_month_out_plan manual_month_transfer_plan last_month_actual_qty current_day_avg_qty act_dl_qty'.split())
        for name, columns in tables.items():
            self.db.execute('CREATE TABLE '+name+' ('+', '.join(field+(' REAL' if field in numeric else ' TEXT') for field in columns.split())+')')

        self.db.execute("""CREATE VIEW agents_scm_warehouse_total_data_d AS
          SELECT i.warehouseid, i.material_code, MAX(i.warehouse_name) AS warehouse_name,
          MAX(i.material_name) AS material_name,SUM(i.live_qty) AS live_qty,
          SUM(i.available_qty) AS available_qty,SUM(i.pack_unit_qty) AS pack_unit_qty,
          SUM(i.freeze_qty) AS freeze_qty,MAX(p.transfer_prepare_qty+p.transfer_onway_qty) AS warehouse_transfer_qty,
          MAX(p.transfer_onway_qty) AS transfer_onway_qty,MAX(p.transfer_prepare_qty) AS transfer_prepare_qty
          FROM agents_scm_inventory_sku_data_d i
          LEFT JOIN (SELECT warehouseid,material_code,CASE WHEN COUNT(transfer_prepare_qty)=COUNT(*) AND COUNT(DISTINCT transfer_prepare_qty)=1 THEN MAX(transfer_prepare_qty) END AS transfer_prepare_qty,CASE WHEN COUNT(transfer_onway_qty)=COUNT(*) AND COUNT(DISTINCT transfer_onway_qty)=1 THEN MAX(transfer_onway_qty) END AS transfer_onway_qty FROM agents_scm_warehouse_transfer_plan_data_d WHERE stat_month='202610' GROUP BY warehouseid,material_code) p
          ON p.warehouseid=i.warehouseid AND p.material_code=i.material_code
          WHERE i.month_date='20261019' AND i.warehouse_classify='20'
          GROUP BY i.warehouseid,i.material_code""")
        execution_columns=[r[1] for r in self.db.execute('PRAGMA table_info(agents_scm_execute_detail_d)') if r[1] not in ['adjust_order_qty','delivery_qty']]
        self.db.execute("CREATE VIEW agents_dwd_scm_execute_detail_mi AS SELECT "+','.join('e.'+c+' AS '+c for c in execution_columns)+",          'ORG' AS organizationid,'OWNER' AS ownerid,          CASE WHEN NULLIF(e.bdwctime,'') IS NOT NULL OR e.prapare_order_status IN ('备单完成','备单完毕') THEN e.qtyallocated/e.bizunitconvertrate ELSE e.qtyordered/e.bizunitconvertrate END AS adjust_order_qty,          e.qtyallocated/e.bizunitconvertrate AS pack_unitqty,e.qtyshipped/e.bizunitconvertrate AS delivery_qty FROM agents_scm_execute_detail_d e")
        self.db.execute('CREATE TABLE agents_scm_asn_detail_d(warehouseid TEXT,warehouse_name TEXT,warehouse_classify TEXT,source_warehouseid TEXT,asnreference1 TEXT,asnno TEXT,asnlineno TEXT,material_code TEXT,header_addtime TEXT,actualarrivetime TEXT,order_close_time TEXT,asnstatus TEXT,lastreceivingtime TEXT,load_time TEXT,expectedqty REAL,receivedqty REAL,asntype TEXT)')
        self.db.execute('CREATE TABLE agents_scm_execute_detail_hourly_d(qtysigned REAL,header_addtime TEXT,order_close_time TEXT,order_type TEXT,material_name TEXT,wms_close_time TEXT,dmscanceltime TEXT,receive_wh TEXT,warehouseid TEXT,material_code TEXT,executeorderno TEXT,executeorderlineno TEXT,fromorderno TEXT,load_time TEXT,qtyordered REAL,qtyallocated REAL,qtyshipped REAL,bizunitconvertrate REAL,packingunitmain TEXT,packingunitconvertrate REAL,detailstatus INTEGER,orderstatus INTEGER,canceltime TEXT,bizflowstatus TEXT,prapare_order_status TEXT)')

        self.db.execute("INSERT INTO agents_scm_asn_detail_d (warehouseid,warehouse_name,warehouse_classify,source_warehouseid,asnreference1,asnno,asnlineno,material_code,header_addtime,asnstatus,load_time,expectedqty,receivedqty,asntype) VALUES ('WH1','分仓1','20','BASE','OTHER-ORDER','ASN-OTHER','1','S2','2026-10-01','00','2026-10-19',0,0,'TT')")
        self.addCleanup(self.db.close)
        self.insert('agents_scm_warehouse_transfer_plan_data_d', warehouseid='WH1', material_code='S1', warehouse_name='分仓1', material_name='商品1', future30_avg_plan=10, warehouse_month_out_plan=310, warehouse_future30_qty=300, warehouse_transfer_qty=40, transfer_onway_qty=0, transfer_prepare_qty=0, stat_month='202610')
        for sku, stock, available in [('S1',50,25),('S2',80,60)]:
            self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='WH1',warehouse_name='分仓1',belong_base='基地1',material_code=sku,prod_date='2026-09-30',warehouse_classify='20',live_qty=stock,available_qty=available,pack_unit_qty=0,freeze_qty=0)
        for sku, amount in [('S1',30),('S2',60)]:
            self.insert('agents_scm_cust_deliv_daily_di',warehouse='WH1',material_code=sku,material_name='商品'+sku,warehouse_classify='20',act_ship_date='20261010',act_dl_qty=amount)

        self.insert('agents_scm_execute_detail_d',cust_order_no='COMPLETED',material_code='SENT',bizflowstatus='已发货',adjust_order_qty=1,qtyallocated=1,qtyshipped=1)
    def insert(self, table, **values):
        if table == 'agents_scm_execute_detail_d':
            values.setdefault('warehouseid', 'WH1')
            values.setdefault('executeorderno', values.get('cust_order_no'))
            values.setdefault('executeorderlineno', '1')
            values.setdefault('header_addtime', '2026-10-01')
            values.setdefault('qtyordered', values.get('adjust_order_qty'))
            values.setdefault('bizunitconvertrate', 1)
            values.setdefault('qtyshipped', values.get('delivery_qty', 0))
            values.setdefault('delivery_qty', 0)
            values.setdefault('detailstatus', 10)
        self.db.execute('INSERT INTO '+table+' ('+', '.join(values)+') VALUES ('+', '.join('?' for _ in values)+')',list(values.values()))

    def read(self, name, **overrides):
        query = self.config['queries'][name]
        values = {s['name']:query['request']['parameters'][k] for k,s in query['parameterSpec'].items()}
        values.update(stat_date='2026-10-19',as_of='2026-10-20',month='2026-10-01',days_in_month=31,shipment_start='20260921',shipment_month_start='20261001',rolling_start='20260921',shipment_end_exclusive='20261021')
        values.update(overrides)
        values = {s['name']:values[s['name']] for s in query['parameterSpec'].values()}
        params = validate_parameters(query,values,name)
        if anchor := query.get('stockSnapshotAsOfParameter'):
            params[anchor] = values.get('as_of', '2026-10-20')
        schema={r[0]: {c[1] for c in self.db.execute('PRAGMA table_info('+r[0]+')')} for r in self.db.execute("SELECT name FROM sqlite_master WHERE type IN ('table','view')")}
        inspect(query['request']['sql'],params,schema)
        tree = sqlglot.parse_one(sqlite_snapshot_dates(query['request']['sql']),read='postgres')
        for cast in list(tree.find_all(sqlglot.exp.Cast)):
            if cast.args['to'].this == sqlglot.exp.DataType.Type.DATE:
                cast.replace(cast.this.copy())
        sql = tree.sql(dialect='sqlite').replace('ARRAY_AGG(', 'JSON_GROUP_ARRAY(')
        for key, value in list(params.items()):
            if isinstance(value, list):
                names = [key + '_' + str(i) for i in range(len(value))]
                sql = re.sub(':' + key + r'\b', ', '.join(':' + item for item in names), sql)
                params.pop(key)
                params.update(zip(names, value))
        return [dict(row) for row in self.db.execute(sql,params)]

    def test_landing_quantities_and_ages_match_full_health_without_metadata_joins(self):
        full=self.read('health.summary')[0]
        stock=self.read('health.inventory')[0]
        ages=self.read('health.cards')[0]
        for field in ['row_count','total_qty','available_qty','pack_unit_qty','freeze_qty']:
            self.assertEqual(stock[field],full[field],field)
        for field in ['max_age','overaged_qty','stagnant_qty']:
            self.assertEqual(ages[field],full[field],field)

    def test_full_chain_base_and_branch_totals_do_not_share_a_warehouse_pool(self):
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='BASE',warehouse_classify='01',material_code='S1',live_qty=80,available_qty=60,prod_date='2026-01-01')
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='OTHER',warehouse_classify='03',material_code='S1',live_qty=900,available_qty=900,prod_date='2020-01-01')
        self.config=config_for('qll')
        self.assertEqual(self.read('health.summary')[0]['total_qty'],80)
        self.assertEqual(self.read('branch-health.summary')[0]['total_qty'],130)

    def test_customer_orders_feed_replenishment_without_becoming_asn_incoming(self):
        self.insert('agents_scm_execute_detail_d',cust_order_no='DEALER',material_code='S1',pickup_point='P1',bizflowstatus='创建',adjust_order_qty=50,qtyallocated=25)
        self.insert('agents_scm_execute_detail_d',cust_order_no='DEALER-ONLY',material_code='S3',pickup_point='P1',bizflowstatus='创建',adjust_order_qty=12,qtyallocated=2)
        rows=self.read('replenishment.detail.atomic');row=next(r for r in rows if r['sku']=='S1')
        self.assertEqual((row['current_order_demand'],row['current_order_allocated'],row['calculation_order_remaining']),(50,25,25))
        self.assertIn('S3',[r['sku'] for r in rows])
        self.assertEqual(row['in_transit'],0)
        self.assertEqual(self.read('replenishment.count')[0]['total'],3)

    def test_period_plans_use_stat_month_and_published_next_month_quantity(self):
        self.insert('agents_scm_warehouse_transfer_plan_data_d',warehouseid='WH1',material_code='S1',stat_month='202611',warehouse_month_out_plan=600,warehouse_future30_qty=620)
        for query in ['transfer_plan.detail','transfer_plan.detail.atomic']:
            row=self.read(query)[0]
            self.assertEqual((row['stat_month'],row['period_current_out'],row['period_next_out']),('202610',310,300))
            self.assertIsNone(row['period_current_transfer'])
            self.assertIsNone(row['period_next_transfer'])
            november=self.read(query,month='2026-11-01')[0]
            self.assertEqual((november['period_current_out'],november['period_next_out']),(600,620))
        row=next(r for r in self.read('replenishment.detail.atomic') if r['sku']=='S1')
        self.assertEqual((row['period_current_daily'],row['period_next_daily']),(10,10))
        self.assertIsNone(row['expected_month_end_qty'])
        self.assertEqual(self.read('replenishment.summary')[0]['inventory_qty'],130)
        for agent in ['fc','qll']:
            self.config=config_for(agent)
            self.assertEqual(self.read('transfer_plan.count')[0]['total'],1)
            self.assertEqual(self.read('transfer_plan.summary')[0]['month_out_plan'],310)
            self.assertEqual(self.read('transfer_plan.summary',month='2026-11-01')[0]['month_out_plan'],600)

    def test_branch_and_chain_plans_preserve_published_actual_metrics(self):
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET last_month_actual_qty=123,current_day_avg_qty=7')
        for agent in ['fc', 'qll']:
            self.config=config_for(agent)
            for query in ['transfer_plan.detail', 'transfer_plan.detail.atomic', 'replenishment.detail', 'replenishment.detail.atomic']:
                with self.subTest(agent=agent, query=query):
                    row=next(r for r in self.read(query) if r['sku']=='S1')
                    self.assertEqual((row['last_month_actual_qty'],row['current_day_avg_qty']),(123,7))

    def test_calendar_rollover_keeps_current_and_next_plan_months_separate(self):
        for month,current_days,next_days in [('2026-12-01',31,31),('2027-01-01',31,28),('2028-01-01',31,29)]:
            with self.subTest(month=month):
                self.db.execute('DELETE FROM agents_scm_warehouse_transfer_plan_data_d')
                self.insert('agents_scm_warehouse_transfer_plan_data_d',warehouseid='WH1',material_code='S1',stat_month=month.replace('-','')[:6],warehouse_month_out_plan=current_days*10,warehouse_future30_qty=next_days*20)
                row=next(r for r in self.read('replenishment.detail.atomic',month=month,days_in_month=current_days,next_days_in_month=next_days) if r['sku']=='S1')
                self.assertEqual((row['period_current_daily'],row['period_next_daily']),(10,20))
                self.assertIsNone(row['period_current_transfer'])
                self.assertIsNone(row['expected_month_end_qty'])

    def test_null_outbound_plan_keeps_replenishment_unknown(self):
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET warehouse_month_out_plan=NULL,warehouse_future30_qty=NULL')
        row=next(r for r in self.read('replenishment.detail.atomic') if r['sku']=='S1')
        for field in ['period_current_out','period_next_out','period_current_daily','period_next_daily','period_remaining_out','expected_month_end_qty']:
            self.assertIsNone(row[field],field)
        self.assertEqual(row['calculation_status'],'本月计划待核实')
        self.assertEqual(row['inventory_qty'],50)

    def test_all_branch_plan_queries_execute_without_reserved_columns(self):
        for agent in ['fc','qll']:
            self.config=config_for(agent)
            for name,query in self.config['queries'].items():
                if not name.startswith(('transfer_plan.','replenishment.','replenishment-suggestions.')):
                    continue
                with self.subTest(agent=agent,query=name):
                    self.read(name)

    def test_branch_stock_does_not_sum_base_or_unrelated_warehouse_classes(self):
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='WH1',material_code='S1',prod_date='2026-08-30',warehouse_classify='20',live_qty=10,available_qty=5,pack_unit_qty=5,freeze_qty=0)
        for kind in ['01','02','03','04',None]:
            self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='WH1',warehouse_name='分仓1',belong_base='基地1',material_code='S1',prod_date='2026-09-30',warehouse_classify=kind,live_qty=10,available_qty=5)
        rows=self.read('replenishment.detail');by_sku={x['sku']:x for x in rows}
        self.assertEqual(set(by_sku),{'S1','S2'})
        self.assertEqual((by_sku['S1']['inventory_qty'],by_sku['S1']['available_qty']),(60,30))
        self.assertEqual(self.read('health.summary')[0]['total_qty'],140)
        self.assertEqual(self.read('health.summary')[0]['max_age'],50)
        self.assertEqual(self.read('health.summary')[0]['duplicate_keys'],0)

    def test_warehouse_code_filter_and_positive_stock_age_follow_the_calendar(self):
        import datetime
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='BASE2',warehouse_name='分仓2',belong_base='基地2',material_code='B2',prod_date='2024-02-29',warehouse_classify='20',live_qty=10,available_qty=10)
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='BASE2',warehouse_name='分仓2',belong_base='基地2',material_code='B2',prod_date='2020-01-01',warehouse_classify='20',live_qty=0,available_qty=0)
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='BASE2',warehouse_name='分仓2',belong_base='基地2',material_code='FUTURE',prod_date='2026-10-20',warehouse_classify='20',live_qty=1,available_qty=1)
        base=self.read('health.summary',bases_enabled=True,bases=['基地2'])[0]
        branch=self.read('health.summary',warehouse_code_mode='equal',warehouse_code='WH1')[0]
        self.assertEqual(base['total_qty'],11)
        self.assertEqual(base['max_age'],(datetime.date(2026,10,19)-datetime.date(2024,2,29)).days)
        self.assertEqual(branch['total_qty'],130)

        self.assertEqual(base['overaged_qty'],10)
        self.assertEqual(base['stagnant_qty'],10)

    def test_inventory_names_and_base_come_from_snapshot_not_other_business_scopes(self):
        self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET warehouse_name='库存分仓',belong_base='库存基地',material_name='库存商品' WHERE warehouse_classify='20'")
        self.insert('agents_scm_material_in_out_summary_d',warehouseid='WH1',material_code='S1',warehouse_name='历史仓名',material_name='历史商品')
        self.insert('agents_scm_cust_deliv_daily_di',warehouse='WH1',material_code='S1',belong_base='历史基地1')
        self.insert('agents_scm_cust_deliv_daily_di',warehouse='WH1',material_code='S1',belong_base='历史基地2')
        rows=self.read('replenishment.detail')
        self.assertEqual([(r['warehouse_name'],r['material_name']) for r in rows],[('库存分仓','库存商品')]*2)
        self.assertEqual(sum(r['inventory_qty'] for r in rows),130)
        for agent in ['fc','aqkc','qll','apsplan']:
            self.config=config_for(agent)
            rows=self.read('branch-health.detail' if agent=='qll' else 'health.detail',bases_enabled=True,bases=['库存基地'],warehouse_code_mode='equal',warehouse_code='WH1')
            self.assertEqual(len(rows),2,agent)
            self.assertTrue(all(r['belong_base']=='库存基地' and r['warehouse_name']=='库存分仓' and r['material_name']=='库存商品' for r in rows),agent)
            self.assertEqual(sum(r['total_qty'] for r in rows),130,agent)
            self.assertEqual(self.read('branch-health.detail' if agent=='qll' else 'health.detail',bases_enabled=True,bases=['历史基地1']),[],agent)

    def test_aps_branch_list_returns_source_base_and_preserves_stock_totals(self):
        self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET warehouse_name='库存分仓',belong_base='库存基地' WHERE warehouse_classify='20'")
        self.config=config_for('apsplan')
        rows=self.read('page.branch',end_exclusive='2026-10-21')
        self.assertEqual([(r['name'],r['base'],r['inventory']) for r in rows],[('库存分仓','库存基地',130)])

    def test_conflicting_source_names_do_not_duplicate_inventory_or_infer_a_base(self):
        self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET belong_base='基地一' WHERE material_code='S1'")
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='WH1',material_code='S1',warehouse_classify='20',prod_date='2026-09-29',live_qty=10,available_qty=10,belong_base='基地二')
        rows=self.read('health.detail',warehouse_code_mode='equal',warehouse_code='WH1')
        row=next(r for r in rows if r['material_code']=='S1')
        self.assertIsNone(row['belong_base'])
        self.assertEqual(row['total_qty'],60)

    def test_same_warehouse_name_does_not_merge_different_codes(self):
        self.insert('agents_scm_inventory_sku_data_d',month_date='20261019',warehouseid='WH2',warehouse_name='分仓1',belong_base='基地2',material_code='S1',prod_date='2026-09-30',warehouse_classify='03',live_qty=900,available_qty=900)
        for agent in ['fc','aqkc','qll','apsplan']:
            self.config=config_for(agent)
            row=self.read('branch-health.summary' if agent=='qll' else 'health.summary',warehouse_code_mode='equal',warehouse_code='WH1')[0]
            self.assertEqual(row['total_qty'],130,agent)
            self.assertEqual(row['warehouse_count'],1,agent)
            row=self.read('branch-health.summary' if agent=='qll' else 'health.summary',bases_enabled=True,bases=['基地2'])[0]
            self.assertEqual(row['total_qty'],None if agent in ['fc','qll'] else 900,agent)
        self.config=config_for('fc')
        rows=self.read('replenishment.detail',warehouse_code_mode='equal',warehouse_code='WH1')
        self.assertEqual(sum(r['inventory_qty'] for r in rows),130)

    def test_net_demand_does_not_subtract_unbacked_plan_transfers(self):
        self.insert('agents_scm_material_in_out_summary_d',warehouseid='WH1',pickup_point='P1',material_code='S1')
        self.insert('agents_scm_execute_detail_d',cust_order_no='NET',material_code='S1',pickup_point='P1',bizflowstatus='创建',adjust_order_qty=100,qtyallocated=20)
        row=self.read('replenishment.detail')[0]
        self.assertEqual(row['current_order_remaining'],80)
        self.assertEqual(row['recommended_qty'],55)
        self.assertEqual(row['target_inventory_qty'],100)

    def test_cycle_override_and_expired_rule(self):
        params=dict(fc_cycle_0_level='sku',fc_cycle_0_object='S1',fc_cycle_0_days=14,fc_cycle_0_from='2026-10-01',fc_cycle_0_to='2026-10-31')
        row=self.read('replenishment.detail',**params)[0]
        self.assertEqual((row['cycle_days'],row['recommended_qty']),(14,120))
        params['fc_cycle_0_to']='2026-10-19'
        self.assertEqual(self.read('replenishment.detail',**params)[0]['recommended_qty'],50)

    def test_saved_cycle_scope_does_not_apply_to_another_warehouse(self):
        params=dict(fc_cycle_warehouse='OTHER',fc_cycle_0_level='sku',fc_cycle_0_object='S1',fc_cycle_0_days=14,cycle_days=21)
        row=self.read('replenishment.detail',**params)[0]
        self.assertEqual((row['cycle_days'],row['recommended_qty']),(7,50))
        params['fc_cycle_warehouse']='WH1'
        self.assertEqual(self.read('replenishment.detail',**params)[0]['cycle_days'],14)

    def test_forecast_includes_transit_and_keeps_fractional_daily_plan(self):
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET warehouse_month_out_plan=32')
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET transfer_onway_qty=10')
        row=self.read('replenishment.detail',days_remaining_in_month=5)[0]
        self.assertAlmostEqual(row['period_current_daily'],32/31)
        self.assertAlmostEqual(row['daily_plan'],8.4)
        self.assertAlmostEqual(row['forecast_turnover_days'],(row['available_qty']+10)/8.4,places=5)
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET warehouse_month_out_plan=NULL')
        row=self.read('replenishment.detail',days_remaining_in_month=0)[0]
        self.assertEqual(row['daily_plan'],10)
        self.assertEqual(row['recommended_qty'],40)

    def test_stock_only_sku_and_its_names_are_not_lost_to_plan_scope(self):
        self.insert('agents_scm_material_in_out_summary_d',warehouseid='WH1',material_code='S2',material_name='商品S2',material_group_name='物料组')
        rows = self.read('replenishment.detail')
        self.assertEqual([row['sku'] for row in rows],['S1','S2'])
        self.assertEqual(rows[1]['inventory_qty'],80)
        self.assertEqual(rows[1]['plan_present'],0)
        self.assertEqual(rows[1]['rolling_ship_daily'],2)
        self.assertEqual(rows[1]['historical_turnover_days'],40)
        self.assertEqual(self.read('replenishment.count'),[{'total':2}])
        total = self.read('replenishment.summary')[0]
        self.assertEqual((total['row_count'],total['stock_only_count'],total['inventory_qty']),(2,1,130))
        self.assertEqual(total['recommended_qty'],50)
        self.assertEqual(total['missing_calculation_count'],1)
        self.assertEqual(total['plan_calculable_count'],1)

    def test_valid_plan_does_not_require_reserved_unit_version_or_snapshot(self):
        total = self.read('replenishment.summary')[0]
        self.assertEqual((total['inventory_qty'],total['available_qty'],total['rolling_ship_daily']),(130,85,3))
        self.assertEqual((total['plan_calculable_count'],total['recommended_qty'],total['replenishment_sku_count']),(1,50,1))

    def test_stock_only_sku_does_not_use_historical_shipments_as_plan(self):
        self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET available_qty=0,live_qty=0 WHERE material_code='S2'")
        row = next(row for row in self.read('replenishment.detail') if row['sku']=='S2')
        self.assertEqual((row['target_inventory_qty'],row['recommended_qty'],row['urgent']),(None,None,0))
        self.assertEqual(row['calculation_status'],'本月计划待核实')
        total = self.read('replenishment.summary')[0]
        self.assertEqual((total['recommended_qty'],total['replenishment_sku_count']),(50,1))
        self.assertEqual(total['historical_basis_count'],1)

    def test_plan_selects_stat_month_independently_of_stock_snapshot(self):
        self.db.execute("UPDATE agents_scm_warehouse_transfer_plan_data_d SET stat_month='202611'")
        row = self.read('replenishment.detail')[0]
        self.assertEqual(row['plan_calculable'],0)
        self.assertEqual(row['calculation_status'],'本月计划待核实')
        row = self.read('replenishment.detail',month='2026-11-01',days_in_month=30)[0]
        self.assertEqual(row['plan_calculable'],1)

    def test_valid_zero_plan_is_not_replaced_by_historical_demand(self):
        self.db.execute('UPDATE agents_scm_warehouse_transfer_plan_data_d SET warehouse_month_out_plan=0')
        day20 = self.read('replenishment.detail',days_remaining_in_month=11)[0]
        self.assertEqual((day20['plan_calculable'],day20['target_inventory_qty'],day20['recommended_qty']),(1,0,0))
        row = self.read('replenishment.detail',days_remaining_in_month=10)[0]
        self.assertEqual((row['target_inventory_qty'],row['recommended_qty']),(100,50))
        self.assertEqual(row['calculation_status'],'原版净需求补货')

    def test_duplicate_plan_never_multiplies_stock_and_ambiguous_plan_is_not_used(self):
        self.db.execute('INSERT INTO agents_scm_warehouse_transfer_plan_data_d SELECT * FROM agents_scm_warehouse_transfer_plan_data_d')
        total = self.read('replenishment.summary')[0]
        self.assertEqual((total['row_count'],total['inventory_qty'],total['available_qty']),(2,130,85))
        self.assertEqual(total['plan_calculable_count'],0)

    def test_null_shipment_counts_as_zero_without_hiding_the_other_rows(self):
        self.insert('agents_scm_cust_deliv_daily_di',warehouse='WH1',material_code='S1',warehouse_classify='20',act_ship_date='20261010',act_dl_qty=None)
        total = self.read('replenishment.summary')[0]
        self.assertEqual(total['rolling_ship_positive'],90)
        self.assertEqual(total['rolling_ship_daily'],3)

    def test_atomic_pages_keep_total_and_empty_page_without_a_cartesian_duplicate(self):
        first = self.read('replenishment.detail.atomic',page_size=1,offset=0)
        second = self.read('replenishment.detail.atomic',page_size=1,offset=1)
        empty = self.read('replenishment.detail.atomic',page_size=1,offset=2)
        self.assertEqual((first[0]['sku'],second[0]['sku']),('S1','S2'))
        self.assertEqual([row[0]['page_scope_total'] for row in [first,second,empty]],[2,2,2])
        self.assertIsNone(empty[0]['page_row_present'])
        self.assertEqual(self.read('replenishment.count',sku_mode='equal',sku='S2'),[{'total':1}])

    def test_unmapped_warehouse_plan_does_not_enter_verified_branch_cards(self):
        self.insert('agents_scm_warehouse_transfer_plan_data_d', material_code='UNMAPPED', stat_month='202610', transfer_prepare_qty=7)
        rows = self.read('replenishment.detail.atomic')
        self.assertNotIn('UNMAPPED', [row['sku'] for row in rows])
        self.assertEqual(self.read('replenishment.summary')[0]['plan_count'],1)

    def test_product_names_fill_blanks_without_multiplying_stock_or_page_totals(self):
        self.db.execute("UPDATE agents_scm_cust_deliv_daily_di SET material_name=NULL WHERE material_code='S2'")
        before = self.read('replenishment.summary')
        for _ in range(2):
            self.insert('agents_dim_product_list_mi',material_code='S2',material_name='清单商品2',product_item_name='清单物料组')
        self.insert('agents_dim_product_list_mi',material_code='S1',material_name='不应替换原名',product_item_name='其他组')
        rows = self.read('replenishment.detail')
        self.assertEqual((rows[0]['material_name'],rows[1]['material_name'],rows[1]['material_group']),('商品1','清单商品2','清单物料组'))
        self.assertEqual(self.read('replenishment.summary'),before)
        self.assertEqual(self.read('replenishment.count'),[{'total':2}])
        atomic = self.read('replenishment.detail.atomic',page_size=1,offset=1)
        self.assertEqual((atomic[0]['material_name'],atomic[0]['page_scope_total']),('清单商品2',2))
        self.assertEqual(self.read('replenishment.count',search_pattern='%清单商品2%'),[{'total':1}])
        self.assertEqual(self.read('replenishment.detail.atomic',search_pattern='%清单商品2%')[0]['page_scope_total'],1)

    def test_conflicting_product_names_and_groups_are_not_chosen_arbitrarily(self):
        self.db.execute("UPDATE agents_scm_cust_deliv_daily_di SET material_name=NULL WHERE material_code='S2'")
        for suffix in ['甲','乙']:
            self.insert('agents_dim_product_list_mi',material_code='S2',material_name='名称'+suffix,product_item_name='组'+suffix)
        row = self.read('replenishment.detail')[1]
        self.assertIsNone(row['material_name'])
        self.assertIsNone(row['material_group'])
        self.assertEqual(self.read('replenishment.summary')[0]['inventory_qty'],130)

class CustomerAnalysisListTests(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:');self.db.row_factory=sqlite3.Row;self.addCleanup(self.db.close)
        self.fields='cust_code material_code create_date month cust_name material_name simulation_need_mny ship_qty ship_amount unship_qty unship_amount all_qty all_amount budget_rate allnum plannum_rate daily_sales stock_qty in_transit_qty turnover_days target_inventory label_turnover_days avg_stock_age stock_age_turnover_status pre_order_qty'.split()
        text=set('cust_code material_code create_date month cust_name material_name stock_age_turnover_status'.split())
        self.db.execute('CREATE TABLE agents_scm_cust_plan_order_analysis_d ('+','.join(f+(' TEXT' if f in text else ' REAL') for f in self.fields)+')')
        for customer,sku,day,month,stock in [('C1','S1','2026-10-20','202610',5),('C1','S2','2026-10-20','202610',0),('C2','S1','2026-10-20','202610',8),('C1','S1','2026-10-19','202610',99),('C1','S1','2026-09-30','202609',77)]:
            self.db.execute('INSERT INTO agents_scm_cust_plan_order_analysis_d(cust_code,material_code,create_date,month,stock_qty,target_inventory,avg_stock_age) VALUES(?,?,?,?,?,?,?)',(customer,sku,day,month,stock,10,4))

    def read(self,agent,name,**overrides):
        q=config_for(agent)['queries'][name];v={s['name']:q['request']['parameters'][k] for k,s in q['parameterSpec'].items()};v.update(overrides);p=validate_parameters(q,v,name);t=sqlglot.parse_one(q['request']['sql'],read='postgres')
        return [dict(row) for row in self.db.execute(t.sql(dialect='sqlite'),p)]

    def test_month_and_cutoff_select_the_source_day_independently(self):
        for a in ['dealer','qll','apsplan']:
            self.assertEqual(self.read(a,'source.customer-analysis-date',month='202610',as_of='2026-10-19'),[{'day':'2026-10-19'}])
            self.assertEqual(self.read(a,'source.customer-analysis-date',month='202609',as_of='2026-10-20'),[{'day':'2026-09-30'}])

    def test_exact_customer_scope_preserves_zero_and_does_not_add_other_days(self):
        for a in ['dealer','qll','apsplan']:
            rows=self.read(a,'customer_analysis.detail',customer='C1');self.assertEqual([x['stock_qty'] for x in rows],[5,0]);self.assertEqual(self.read(a,'customer_analysis.count',customer='C1'),[{'total':2}])

    def test_duplicate_source_key_does_not_double_stock_or_choose_an_arbitrary_target(self):
        self.db.execute("INSERT INTO agents_scm_cust_plan_order_analysis_d(cust_code,material_code,create_date,month,stock_qty,target_inventory) VALUES('C1','S1','2026-10-20','202610',7,20)")
        row=self.read('dealer','customer_analysis.detail',customer='C1')[0];self.assertEqual(row['source_rows'],2);self.assertIsNone(row['stock_qty']);self.assertIsNone(row['target_inventory'])

    def test_atomic_pages_requery_and_keep_total_on_empty_page(self):
        for a in ['dealer','qll','apsplan']:
            first=self.read(a,'customer_analysis.detail.atomic',customer='C1',page_size=1,offset=0);second=self.read(a,'customer_analysis.detail.atomic',customer='C1',page_size=1,offset=1);empty=self.read(a,'customer_analysis.detail.atomic',customer='C1',page_size=1,offset=2)
            self.assertEqual((first[0]['material_code'],second[0]['material_code']),('S1','S2'));self.assertEqual(empty[0]['page_scope_total'],2);self.assertEqual(empty[0]['page_row_present'],0)

class DealerMatchedAnalysisTests(unittest.TestCase):
    def setUp(self):
        CustomerAnalysisListTests.setUp(self)
        self.db.execute('CREATE TABLE agents_scm_cust_jxc_ai_daliy_d (stat_date TEXT,cust_code TEXT,material_code TEXT,cust_name TEXT,material_name TEXT,product_range_name TEXT,tag TEXT,material_size TEXT,measure_unit TEXT,upload_date_last TEXT,load_time TEXT,region_name TEXT,province_region_name TEXT,stock_qty REAL,pack_unitqty REAL,normal_stock_qty REAL,stock_amt REAL,sales_qty_7days REAL,sales_qty_30days REAL,sales_qty_7days_avg REAL,sales_qty_30days_avg REAL,sales_amt_30days REAL,cif_price REAL,big_final_qty REAL)')
        self.db.execute('CREATE TABLE agents_dim_material_prod_sales_info_d(material_code TEXT,prod_big_cls TEXT,prod_series TEXT,spec TEXT)')
        self.db.execute('CREATE TABLE agents_dim_product_list_mi(material_code TEXT,material_name TEXT,product_item_name TEXT)')
        for sku,qty in [('S1',5),('S2',20),('S3',0)]:self.db.execute('INSERT INTO agents_scm_cust_jxc_ai_daliy_d(stat_date,cust_code,material_code,stock_qty) VALUES(?,?,?,?)',('2026-10-20','C1',sku,qty))

    def read(self,agent,name,**overrides):
        q=config_for(agent)['queries'][name];v={s['name']:q['request']['parameters'][k] for k,s in q['parameterSpec'].items()};v.update(stat_date='2026-10-20');v.update(overrides);params=validate_parameters(q,v,name);t=sqlglot.parse_one(q['request']['sql'],read='postgres')
        for cast in list(t.find_all(sqlglot.exp.Cast)):
            if cast.args['to'].this==sqlglot.exp.DataType.Type.DATE:cast.replace(cast.this.copy())
        return [dict(row) for row in self.db.execute(t.sql(dialect='sqlite'),params)]

    def test_only_same_day_same_key_same_inventory_gets_analysis_reference(self):
        for a in ['dealer','qll']:
            rows=self.read(a,'dealer.stock.detail');self.assertEqual(len(rows),3)
            self.assertEqual((rows[0]['inventory'],rows[0]['analysis_target_inventory'],rows[0]['analysis_avg_stock_age']),(5,10,4))
            self.assertIsNone(rows[1]['analysis_target_inventory']);self.assertIsNone(rows[2]['analysis_target_inventory']);self.assertEqual(rows[2]['inventory'],0)

    def test_duplicate_analysis_and_other_day_never_supply_arbitrary_reference(self):
        self.db.execute("INSERT INTO agents_scm_cust_plan_order_analysis_d(cust_code,material_code,create_date,month,stock_qty,target_inventory) VALUES('C1','S1','2026-10-20','202610',5,999)")
        for a in ['dealer','qll']:
            rows=self.read(a,'dealer.stock.detail.atomic');self.assertEqual(len(rows),3);self.assertIsNone(rows[0]['analysis_target_inventory']);self.assertEqual(rows[0]['page_scope_total'],3)

    def test_duplicate_product_reference_fills_name_without_changing_inventory(self):
        for _ in range(2):
            self.db.execute("INSERT INTO agents_dim_product_list_mi VALUES('S1','清单商品1','清单组')")
        for agent in ['dealer','qll']:
            rows=self.read(agent,'dealer.stock.detail.atomic')
            self.assertEqual(len(rows),3)
            self.assertEqual((rows[0]['material_name'],rows[0]['inventory'],rows[0]['page_scope_total']),('清单商品1',5,3))
            self.assertEqual(sum(row['inventory'] for row in rows),25)

    def test_large_date_source_keeps_valid_rows_without_inventing_expiry_or_targets(self):
        self.db.execute("UPDATE agents_scm_cust_jxc_ai_daliy_d SET big_final_qty=CASE material_code WHEN 'S1' THEN 2 WHEN 'S2' THEN -3 ELSE NULL END")
        for _ in range(2):
            self.db.execute("INSERT INTO agents_scm_cust_jxc_ai_daliy_d(stat_date,cust_code,material_code,stock_qty,big_final_qty) VALUES('2026-10-20','C1','S4',7,4)")
        detail=self.read('dealer','dealer.stock.detail.atomic')
        self.assertEqual([(r['sku'],r['large_date_inventory']) for r in detail],[('S1',2),('S2',None),('S3',None),('S4',None)])
        for name in ['dealer.stock.summary','dealer.stock.customer.atomic','dealer.stock.category.atomic']:
            row=self.read('dealer',name)[0]
            self.assertEqual((row['inventory'],row['large_date_inventory'],row['valid_large_date_inventory']),(25,2,1))
        self.db.execute("UPDATE agents_scm_cust_jxc_ai_daliy_d SET big_final_qty=0 WHERE material_code='S1'")
        row=self.read('dealer','dealer.stock.summary')[0]
        self.assertEqual((row['large_date_inventory'],row['valid_large_date_inventory']),(0,1))
        self.db.execute("UPDATE agents_scm_cust_jxc_ai_daliy_d SET big_final_qty=NULL")
        self.assertIsNone(self.read('dealer','dealer.stock.summary')[0]['large_date_inventory'])

    def test_dealer_category_fills_missing_source_from_unique_product_reference(self):
        self.db.executemany('INSERT INTO agents_dim_material_prod_sales_info_d VALUES(?,?,?,?)', [('S1','汤圆',None,None),('S1','汤圆',None,None),('S2','面点',None,None),('S2','水饺',None,None),('S3','水饺',None,None)])
        self.db.execute("UPDATE agents_scm_cust_jxc_ai_daliy_d SET product_range_name='源品类' WHERE material_code='S3'")
        rows=self.read('dealer','dealer.stock.detail.atomic')
        self.assertEqual([(r['sku'],r['category']) for r in rows],[('S1','汤圆'),('S2',None),('S3','源品类')])
        self.assertEqual(sum(r['inventory'] for r in rows),25)
        filtered=self.read('dealer','dealer.stock.category.atomic',category_mode='equal',category='汤圆')
        self.assertEqual((filtered[0]['category'],filtered[0]['inventory'],filtered[0]['page_scope_total']),('汤圆',5,1))
        self.assertEqual(self.read('dealer','dealer.stock.count',category_mode='equal',category='汤圆')[0]['total'],1)
        self.assertEqual(self.read('dealer','dealer.stock.category.count')[0]['total'],3)

if __name__ == '__main__':
    unittest.main()
