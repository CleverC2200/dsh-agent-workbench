import sqlite3
import unittest

from agent_sql import config_for
import sqlglot


class LanternStockPages(unittest.TestCase):
    def setUp(self):
        self.queries = config_for('apsplan')['queries']
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE agents_scm_inventory_sku_data_d (
                warehouseid TEXT, warehouse_classify TEXT, warehouse_name TEXT, belong_base TEXT,
                material_code TEXT, month_date TEXT, prod_date TEXT, live_qty REAL,
                available_qty REAL, pack_unit_qty REAL, freeze_qty REAL
            );
            CREATE TABLE agents_order_execute_isontime_mi (
                new_material_code TEXT, product_categ_name TEXT, material_group_name TEXT, pinxiang TEXT
            );
            CREATE TABLE agents_scm_material_in_out_summary_d (
                material_code TEXT, product_categ_name TEXT, material_group_name TEXT
            );
            CREATE TABLE agents_dim_product_list_mi (material_code TEXT, material_name TEXT);
            INSERT INTO agents_order_execute_isontime_mi VALUES ('S1','汤圆','组一','基础');
            INSERT INTO agents_scm_material_in_out_summary_d VALUES ('S2','汤圆','组二');
            INSERT INTO agents_dim_product_list_mi VALUES ('S2','测试商品');
        """)
        for warehouse, kind in [('B1','01'), ('B2','02'), ('A030','20'), ('N436','33'), ('C','40')]:
            self.db.executemany("""
                INSERT INTO agents_scm_inventory_sku_data_d
                (warehouseid,warehouse_classify,belong_base,month_date,material_code,prod_date,live_qty)
                VALUES (?,?,'华东','20261224',?,?,?)
            """, [(warehouse, kind, sku, date, qty) for sku, date, qty in [
                ('S1','2026-10-25',10), ('S1','2026-10-25',-2),
                ('S1',None,5), ('S2','bad',0), ('S3',None,None)
            ]])

    def read(self, name, values):
        query = self.queries[name]
        params = {k: values.get(v['name'], query['request']['parameters'][k])
                  for k, v in query['parameterSpec'].items()}
        tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
        return [dict(row) for row in self.db.execute(tree.sql(dialect='sqlite'), params)]

    def test_counts_and_atomic_pages_match_ordered_stock_rows(self):
        for source in ['stock-base', 'stock-branch', 'warehouse-inventory']:
            key = 'lantern.' + source
            paging = self.queries[key]['pagination']
            for detail, pattern, expected in [(True, None, 2), (False, None, 1),
                                               (True, '%测试%', 1), (True, '%空结果%', 0)]:
                with self.subTest(source=source, detail=detail, search=pattern):
                    values = dict(stat_date='2026-12-24', product_category='汤圆',
                                  sku_detail=detail, group_detail=detail, product_pattern=pattern)
                    rows = self.read(key, values)
                    self.assertEqual(len(rows), expected * (2 if source == 'warehouse-inventory' else 1))
                    self.assertEqual(self.read(paging['countQuery'], values), [{'total': len(rows)}])
                    if 'atomicQuery' not in paging:
                        continue
                    for i in range(len(rows) + 1):
                        page, = self.read(paging['atomicQuery'], dict(values, page_size=1, offset=i))
                        self.assertEqual(page.pop('page_scope_total'), len(rows))
                        self.assertEqual(page.pop('page_row_present'), 1 if i < len(rows) else None)
                        if i < len(rows):
                            self.assertEqual(page, rows[i])
