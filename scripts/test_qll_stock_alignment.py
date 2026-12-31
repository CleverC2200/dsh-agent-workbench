import json
import runpy
import sqlite3
import unittest
from pathlib import Path

import sqlglot
from sqlglot import exp
from sqlglot.optimizer.scope import traverse_scope


class StockAlignment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = runpy.run_path(str(Path(__file__).with_name('align-qll-stock.py')))
        cls.config = json.loads(cls.generator['CONFIG'].read_text())
        cls.queries = cls.config['queries']

    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.create_function('CONCAT', -1, lambda *parts: ''.join(parts))

    def prepare(self, key):
        request = self.queries[key]['request']
        tree = sqlglot.parse_one(request['sql'], read='postgres')
        fields = {}
        for scope in traverse_scope(tree):
            for column in scope.columns:
                table = scope.sources.get(column.table)
                if isinstance(table, exp.Table):
                    fields.setdefault(table.name, set()).add(column.name)
        for table, names in fields.items():
            existing = {r[1] for r in self.db.execute(f'PRAGMA table_info({table})')}
            if not existing:
                columns = ','.join(f'"{name}"' for name in sorted(names))
                self.db.execute(f'CREATE TABLE {table} ({columns})')
            else:
                for name in names - existing:
                    self.db.execute(f'ALTER TABLE {table} ADD COLUMN "{name}"')
        for cast in list(tree.find_all(exp.Cast)):
            if cast.args['to'].this == exp.DataType.Type.DATE:
                cast.replace(cast.this.copy())
        params = {k: v[0] if isinstance(v, list) else v for k, v in request['parameters'].items()}
        return tree.sql(dialect='sqlite'), params

    def test_regeneration_and_page_contract(self):
        self.assertEqual(self.config, self.generator['align'](json.loads(json.dumps(self.config))))
        for key, query in self.queries.items():
            if not key.endswith('.atomic'):
                continue
            with self.subTest(key=key):
                tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
                size, = [k for k, v in query['parameterSpec'].items() if v['name'] == 'page_size']
                self.assertEqual(tree.args['limit'].expression.name, size)
                self.assertIsNone(tree.args.get('offset'))

    def test_only_empty_scope_is_removed(self):
        for key in ['snapshot.category-tree.base', 'snapshot.inventory.detail.atomic']:
            sql = self.queries[key]['request']['sql']
            source = next(t for t in sqlglot.parse_one(sql, read='postgres').find_all(exp.Table)
                          if t.name == 'agents_inv_base_sku_day').find_ancestor(exp.Select)
            predicate = next(o for o in source.args['where'].find_all(exp.Or)
                             if {c.name for c in o.find_all(exp.Column)} == {'stock_source_rows', 'target_source_rows'})
            rows = self.db.execute('WITH m(stock_source_rows,target_source_rows) AS (VALUES (0,0),(0,1),(1,0),(1,1),(NULL,NULL)) '
                                   'SELECT COUNT(*) FROM m WHERE ' + predicate.sql(dialect='sqlite'))
            self.assertEqual(rows.fetchone()[0], 3, key)

    def test_snapshot_pages_and_scope_totals_use_pinned_stock_and_lot_age(self):
        key = 'snapshot.branch-health.detail.atomic'
        summary, values = self.prepare('snapshot.branch-health.summary')
        sql, params = self.prepare(key)
        insert = """INSERT INTO agents_inv_branch_sku_day
        (inv_batch_id,inv_variant_id,warehouseid,sku,stock_date,inventory_qty,available_qty,
        occupied_qty,frozen_qty,max_age,age_weight_qty,weighted_age)
        VALUES (?,?,'A030',?,?,57,54,3,0,21,59,1043)"""
        self.db.executemany(insert, [(params['gea_p90001'], 'BRANCH_AGE', str(i), params['gea_p1']) for i in range(87)])
        for batch, variant, day in [('other','BRANCH_AGE',params['gea_p1']),
                                    (params['gea_p90001'],'BRANCH_TREE',params['gea_p1']),
                                    (params['gea_p90001'],'BRANCH_AGE','2000-01-01')]:
            self.db.execute(insert, (batch, variant, 'extra', day))
        def page(size, offset):
            return [dict(r) for r in self.db.execute(sql, dict(params, gea_p18=size, gea_p19=offset))]
        rows = page(100, 0)
        self.assertEqual(len(rows), 87)
        self.assertEqual(rows, page(50, 0) + page(50, 50))
        self.assertEqual(len({r['material_code'] for r in rows}), 87)
        empty, = page(100, 100)
        self.assertEqual(empty['page_scope_total'], 87)
        self.assertIsNone(empty['page_row_present'])
        totals, = self.db.execute(summary, values)
        self.assertEqual(totals['total_qty'], 87 * 57)
        self.assertEqual(totals['pack_unit_qty'], 87 * 3)
        self.assertEqual(totals['age_weight_qty'], 87 * 59)
        self.assertAlmostEqual(totals['weighted_age'], 1043 / 59)
