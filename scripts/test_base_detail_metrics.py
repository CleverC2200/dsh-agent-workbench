"""Exercise the shipped warning and weighted-age expressions with conflicting SKU facts."""
import sqlite3
import unittest
import runpy
from pathlib import Path
from agent_sql import config_for
import sqlglot
from sqlglot import exp


class BaseDetailMetrics(unittest.TestCase):
    def test_shared_page_source_preserves_counts_pages_and_empty_page_marker(self):
        helper = runpy.run_path(str(Path(__file__).with_name('update-base-detail-metrics.py')))['share_page_stock']
        self.db.execute('CREATE TABLE items(sku INTEGER, qty REAL)')
        self.db.executemany('INSERT INTO items VALUES (?,?)', [(n, n*2) for n in range(25)])
        for offset in [0, 10, 20, 30]:
            source = 'SELECT sku AS sku, qty AS qty FROM items WHERE qty >= 0'
            original = f'''SELECT p.sku AS sku,p.qty AS qty,c.total AS page_scope_total,p.present AS page_row_present
                FROM (WITH stock_rows AS ({source}) SELECT COUNT(*) AS total FROM stock_rows AS s) AS c
                LEFT JOIN (WITH stock_rows AS ({source}) SELECT s.sku AS sku,s.qty AS qty,1 AS present
                    FROM stock_rows AS s ORDER BY s.sku LIMIT 10 OFFSET {offset}) AS p ON TRUE ORDER BY p.sku'''
            tree = self.tree_sql(original)
            helper(tree)
            expected = self.db.execute(original).fetchall()
            self.assertEqual(self.db.execute(tree.sql(dialect='sqlite')).fetchall(), expected)
            rendered = tree.sql()
            helper(tree)
            self.assertEqual(tree.sql(), rendered)

    @staticmethod
    def tree_sql(sql):
        return sqlglot.parse_one(sql, read='postgres')

    def setUp(self):
        self.config = config_for('aqkc')
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)

    def tree(self, name):
        return sqlglot.parse_one(self.config['queries'][name]['request']['sql'], read='postgres')

    def test_stock_status_uses_turnover_gap_in_every_page_path(self):
        self.db.execute('CREATE TABLE stock(inventory REAL,final_target REAL,daily_demand REAL)')
        for prefix in ['', 'snapshot.']:
            source = 'm' if prefix else 's'
            for suffix in ['page.sku-detail', 'page.sku-detail.count', 'page.sku-detail.atomic']:
                name = prefix + suffix
                tree = self.tree(name)
                if prefix:
                    self.assertIn('m.stock_source_rows > 0 OR m.target_source_rows > 0', tree.sql(), name)
                scopes = [c for c in tree.find_all(exp.CTE) if c.alias == 'stock_rows']
                self.assertTrue(scopes)
                for scope in scopes:
                    risk = next(e for e in scope.this.expressions if e.alias == 'risk')
                    sql = 'SELECT ' + risk.sql(dialect='sqlite') + ' FROM stock ' + source
                    for inventory, target, demand, expected in [
                        (9, 10, 1, '预警'), (10, 10, 1, '健康'), (11, 10, 1, '健康'),
                        (12, 10, 1, '预警'), (12.1, 10, 1, '严重'),
                        (100, None, 1, '无目标'), (None, 10, 1, '无目标'),
                        (10, 0, 1, '无目标'), (10, 10, 0, '无目标'),
                        (10, 10, None, '无目标'),
                    ]:
                        self.db.execute('DELETE FROM stock')
                        self.db.execute('INSERT INTO stock VALUES (?,?,?)', (inventory, target, demand))
                        self.assertEqual(self.db.execute(sql).fetchone()[0], expected, (name, expected))
                for select in tree.find_all(exp.Select):
                    where = select.args.get('where')
                    if where and 'gea_p3001' in where.sql():
                        self.assertIn('s.risk', where.sql())
                        self.assertNotIn('s.target', where.sql())

    def test_turnover_boundaries_across_first_screen_and_filtered_groups(self):
        self.db.execute('CREATE TABLE sku(inventory REAL, target REAL DEFAULT 500, final_target REAL, risk_target REAL, daily_demand REAL)')
        self.db.executemany('INSERT INTO sku(inventory, final_target, risk_target, daily_demand) VALUES (?,?,?,?)', [
            (qty, target, target, daily) for qty, target, daily in
            [(9,10,1),(11,10,1),(12,10,1),(12.1,10,1),(10,None,1),(10,0,1),(10,10,0),(None,10,1)]])
        for name in ['page.dashboard-groups','page.structure-groups','snapshot.page.dashboard-groups',
                     'snapshot.page.structure-groups','summary.first-screen','summary.bootstrap']:
            with self.subTest(query=name):
                tree = self.tree(name)
                fields = ['low_stock_count','high_stock_count','missing_target_count']
                expressions = [next(e for e in tree.find_all(exp.Alias) if e.alias == field and e.find(exp.Sum)) for field in fields]
                sql = 'SELECT ' + ', '.join(e.sql(dialect='sqlite') for e in expressions) + ' FROM sku g'
                self.assertEqual(tuple(self.db.execute(sql).fetchone()), (2,1,4))

    def test_child_risk_counts_do_not_cancel_and_age_excludes_invalid_or_nonpositive_batches(self):
        self.db.execute('CREATE TABLE inventory_batch_ages (belong_base TEXT, material_code TEXT, material_name TEXT, live_qty REAL, available_qty REAL, pack_unit_qty REAL, age_days REAL)')
        self.db.executemany('INSERT INTO inventory_batch_ages VALUES (?,?,?,?,?,?,?)', [
            ('郑州','S','商品',10,10,0,20), ('郑州','S','商品',30,30,0,80),
            ('郑州','S','商品',100,100,0,None), ('郑州','S','商品',-50,0,0,900),
            ('郑州','S','商品',0,0,0,1000),
        ])
        self.db.execute('CREATE TABLE fixture(inventory REAL,target REAL,final_target REAL GENERATED ALWAYS AS (target) VIRTUAL,risk_target REAL GENERATED ALWAYS AS (target) VIRTUAL,daily_demand REAL,age_weighted_sum REAL,age_qty REAL)')
        self.db.executemany('INSERT INTO fixture VALUES (?,?,?,?,?)', [(10,20,2,200,10),(30,20,2,2400,30),(100,None,2,0,0),(22,20,2,0,0)])
        for name in ['page.dashboard-groups', 'page.structure-groups']:
            tree = self.tree(name)
            batch = next(c.this for c in tree.find_all(exp.CTE) if c.alias == 'base_batch_stock')
            row = self.db.execute(batch.sql(dialect='sqlite')).fetchone()
            fields = dict(zip(batch.named_selects, row))
            self.assertEqual(fields['age_weighted_sum']/fields['age_qty'],65)
            wanted = ['low_stock_count','high_stock_count','missing_target_count','age_weighted_sum','age_qty']
            stats = [e for e in tree.expressions if e.alias in wanted]
            row = self.db.execute('SELECT '+', '.join(e.sql(dialect='sqlite') for e in stats)+' FROM fixture g').fetchone()
            result = dict(zip([e.alias for e in stats], row))
            self.assertEqual([result[k] for k in wanted[:3]], [1,1,1])
            self.assertEqual(result['age_weighted_sum']/result['age_qty'],65)

    def test_stock_age_columns_do_not_leak_into_union_keys_or_historical_order_scopes(self):
        for name in ['page.dashboard-groups','page.structure-groups','page.sku-detail','page.sku-detail.count','page.sku-detail.atomic']:
            tree=self.tree(name)
            for union in tree.find_all(exp.Union):
                self.assertEqual(len(union.left.named_selects),len(union.right.named_selects),name)
            for cte in tree.find_all(exp.CTE):
                if cte.alias in ['inventory_keys','order_rows']:
                    self.assertNotIn('age_weighted_sum',cte.this.named_selects,name)


if __name__ == '__main__':
    unittest.main()
