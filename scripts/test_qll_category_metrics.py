"""Exercise the shipped category normalization and grouping against invalid quantities."""
import json
import sqlite3
import unittest
from pathlib import Path
import sqlglot
from sqlglot import exp

ROOT = Path(__file__).resolve().parents[1]

class QllCategoryMetrics(unittest.TestCase):
    def test_plan_availability_keeps_zero_and_requires_consistent_values_per_key(self):
        config = json.loads((ROOT / 'business/inventory-qll/sql.config.json').read_text())
        query = config['queries']['calendar.target_plan_versions']['request']['sql']
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute("""CREATE TABLE agents_scm_goods_inventory_turnover_data_m (
            year_month, inventory_version, belong_base, material_code, avg_daily_planned_demand,
            main_sales_plan_v1, transfer_out_plan_v1, main_sales_plan_adj, transfer_out_plan_adj,
            roll_sales_plan, transfer_out_plan_roll)""")
        records = [
            ('2026-12-01', '月初', '郑州', 'no-plan', None, None, None, None, None, None, None),
            ('2026-12-01', '滚动', '郑州', 'zero', 0, None, None, None, None, None, None),
            ('2026-12-01', '滚动', '郑州', 'zero', 0, None, None, None, None, None, None),
            ('2026-12-01', '滚动', '郑州', 'conflict', 2, None, None, None, None, None, None),
            ('2026-12-01', '滚动', '郑州', 'conflict', 3, None, None, None, None, 30, 0),
            ('2026-12-01', '滚动', '郑州', 'from-component', None, None, None, None, None, 30, 0),
            ('2026-12-01', '滚动', '郑州', 'incomplete', None, None, None, None, None, 30, None),
            ('2026-11-01', '纠偏', '郑州', 'previous', 4, None, None, None, None, None, None),
        ]
        db.executemany('INSERT INTO agents_scm_goods_inventory_turnover_data_m VALUES (?,?,?,?,?,?,?,?,?,?,?)', records)
        rows = db.execute(query, {'gea_p1': '2026-12-01'}).fetchall()
        self.assertEqual(rows, [('2026-12-01', '月初', 0), ('2026-12-01', '滚动', 2)])

    def test_raw_branch_organization_keeps_ninety_day_risk_boundary(self):
        config = json.loads((ROOT / 'business/inventory-qll/sql.config.json').read_text())
        tree = sqlglot.parse_one(config['queries']['branch-structure.groups']['request']['sql'], read='postgres')
        risk = next(e for select in tree.find_all(exp.Select) for e in select.expressions
                    if e.alias_or_name == 'risk_current' and isinstance(e.this, exp.Sum)
                    and any(c.table == 'a' for c in e.find_all(exp.Column)))
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.execute('CREATE TABLE fixture (warehouse_classify, age_days, live_qty)')
        db.executemany('INSERT INTO fixture VALUES (?,?,?)', [('20',70,10),('20',95,5)])
        value = db.execute('SELECT ' + risk.sql(dialect='sqlite') + ' FROM fixture AS a').fetchone()[0]
        self.assertEqual(value, 5)

    def test_branch_organization_uses_physical_stock_for_review_turnover(self):
        config = json.loads((ROOT / 'business/inventory-qll/sql.config.json').read_text())
        query = config['queries']['snapshot.branch-structure.groups']
        tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        columns = sorted({c.name for c in tree.find_all(exp.Column) if c.table in ['m', 'age']})
        db.execute('CREATE TABLE agents_inv_branch_sku_day (' + ','.join('"'+c+'"' for c in columns) + ')')
        rows = []
        for sku, inventory, available, daily in [('a',100,60,10), ('b',40,40,0), ('c',20,-1,20)]:
            common = dict(inv_batch_id='batch', stock_date='2026-11-06', warehouseid='A110',
                          belong_base='郑州', sku=sku, material_name=sku, warehouse_name='沈阳分仓')
            rows += [{**common, 'inv_variant_id':'BRANCH_TREE', 'inventory_qty':inventory+1000,
                      'available_qty':available+1000, 'daily_movement':999},
                     {**common, 'inv_variant_id':'BRANCH_DEFAULT', 'rolling_ship_daily':daily, 'inventory_qty':inventory, 'available_qty':available}]
        db.executemany('INSERT INTO agents_inv_branch_sku_day VALUES (' + ','.join('?' for _ in columns) + ')',
                       [[r.get(c) for c in columns] for r in rows])
        params = dict(query['request']['parameters'])
        params.update(gea_p1='2026-11-06', gea_p2=False, gea_p3='郑州', gea_p4=None,
                      gea_p5=None, gea_p8=None, gea_p9='detail', gea_p10=200, gea_p11=0,
                      gea_p12=None, gea_p13='key', gea_p14='asc', gea_p90001='batch')
        result = [dict(r) for r in db.execute(tree.sql(dialect='sqlite').replace('ARRAY_AGG(', 'JSON_GROUP_ARRAY('), params)]
        self.assertEqual(sum(r['total_qty'] for r in result), 160)
        self.assertEqual([round(r['historical_turnover'], 2) if r['historical_turnover'] is not None else None
                          for r in result], [10, None, 1])

    def read(self, layer, rows, prefix=""):
        config = json.loads((ROOT / 'business/inventory-qll/sql.config.json').read_text())
        query = config['queries'][prefix + 'category-tree.' + layer]
        tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
        normalized = next(c for c in tree.ctes if c.alias == 'normalized')
        columns = sorted({c.name for c in normalized.find_all(exp.Column) if c.table == 'r'})
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.create_function('CONCAT', -1, lambda *parts: ''.join(str(part) for part in parts if part is not None))
        db.execute('CREATE TABLE fixture (' + ','.join('"' + c + '"' for c in columns) + ')')
        db.executemany('INSERT INTO fixture VALUES (' + ','.join('?' for _ in columns) + ')',
                       [[row.get(c) for c in columns] for row in rows])
        tree.args.get('with_', tree.args.get('with')).set('expressions', [
            exp.CTE(this=sqlglot.parse_one('SELECT ' + ','.join('"'+c+'" AS "'+c+'"' for c in columns) + ' FROM fixture'),
                    alias=exp.TableAlias(this=exp.to_identifier('tree_source'))), normalized.copy(), *[c.copy() for c in tree.ctes if c.alias in ("tree_nodes", "tree_size")],
        ])
        params = {**query['request']['parameters'], 'gea_p9100':'category', 'gea_p9101':None,
                  'gea_p9102':None, 'gea_p9103':None, 'gea_p9104':None,'gea_p9105':11,'gea_p9106':0}
        return [dict(r) for r in db.execute(tree.sql(dialect='sqlite').replace('ARRAY_AGG(', 'JSON_GROUP_ARRAY('), params)]

    def test_channel_negative_stock_does_not_cancel_valid_stock_or_targets(self):
        rows = [dict(category='汤圆', inventory=100, sales30=30, analysis_target_inventory=80),
                dict(category='汤圆', inventory=-20, sales30=4, analysis_target_inventory=5),
                dict(category='汤圆', inventory=0, sales30=0, analysis_target_inventory=20),
                dict(category='汤圆', inventory=None, sales30=3, analysis_target_inventory=9)]
        result = self.read('customer', rows)[0]
        self.assertEqual(result['inventory'], 100)
        self.assertEqual(result['missing_inventory'], 2)
        self.assertEqual(result['target'], 100)
        self.assertEqual(result['gap'], 0)
        self.assertEqual(result['turnover_qty'], 100)
        self.assertEqual(result['daily'], 1)

    def test_base_turnover_uses_the_same_plan_as_the_base_workbench(self):
        result = self.read('base', [dict(base='华南',category='汤圆',sku='SKU', inventory=100,
                          daily_demand=20,daily_outbound=16,rolling_ship_positive=300,target=80,gap=20)])[0]
        self.assertEqual(result['turnover_qty'], 100)
        self.assertEqual(result['daily'], 20)
        self.assertEqual(result['target_daily'], 16)
        self.assertEqual(json.loads(result['sku_risks']), ['SKU:3'])

    def test_base_target_turnover_only_uses_inventory_and_target_matched_keys(self):
        result = self.read('base', [dict(base='华南', category='汤圆', sku='ok', inventory=100, target=80, daily_demand=20, daily_outbound=20),
            dict(base='华南', category='汤圆', sku='no-stock', inventory=None, target=500, daily_demand=100),
            dict(base='华南', category='汤圆', sku='no-plan', inventory=200, target=50, daily_demand=None)])[0]
        self.assertEqual((result['turnover_qty'], result['daily']), (100, 20))
        self.assertEqual((result['target_turnover_qty'], result['target_daily']), (80, 20))

    def test_same_inventory_different_denominators_and_missing_outbound(self):
        for source in ['', 'history.', 'snapshot.']:
            base = self.read('base', [dict(base='华东', category='汤圆', sku=str(i), inventory=100,
                            target=100, final_target=100, daily_demand=10, daily_outbound=d)
                            for i, d in enumerate([9, 11, 12, 12.01, 0, None])], source)[0]
            self.assertCountEqual(json.loads(base['sku_risks']), ['0:2','1:3','2:2','3:1','4:4','5:4'])

    def test_snapshot_risk_uses_final_base_target_and_branch_forecast(self):
        base = self.read("base", [dict(base="华东", category="汤圆", sku="a", inventory=130, target=130,
                         final_target=100, daily_demand=10, daily_outbound=10)], "snapshot.")[0]
        self.assertEqual((json.loads(base["sku_risks"]), base["target"], base["gap"]), (["a:1"], 100, 30))
        branch = self.read("branch", [dict(warehouseid="A", product_categ_name="汤圆", material_code=str(i),
                           total_qty=100, daily_movement=10, branch_target_qty=100, branch_target_daily=d)
                           for i, d in enumerate([9, 11, 12, 13, 0, None])], "snapshot.")[0]
        self.assertEqual(branch["risk_size"], 6)
        self.assertCountEqual(json.loads(branch["sku_risks"]), ["0:2", "1:3", "2:2", "3:1", "4:4", "5:4"])

    def test_branch_turnover_uses_branch_scope_and_physical_stock(self):
        result = self.read('branch', [dict(warehouseid='A', product_categ_name='汤圆', material_code='ok', total_qty=100, available_qty=60, daily_movement=10),
            dict(warehouseid='A', product_categ_name='汤圆', material_code='no-demand', total_qty=50, available_qty=40, daily_movement=0),
            dict(warehouseid='A', product_categ_name='汤圆', material_code='negative-available', total_qty=10, available_qty=-5, daily_movement=5),
            dict(warehouseid='A', product_categ_name='汤圆', material_code='shipped-only', total_qty=None, available_qty=None, daily_movement=5),
            dict(warehouseid='A221', product_categ_name='汤圆', material_code='base-warehouse', total_qty=100, available_qty=100, daily_movement=100)])[0]
        self.assertEqual(result['inventory'], 260)
        self.assertEqual((result['turnover_qty'], result['daily']), (160, 20))

    def test_snapshot_branch_movement_matches_the_same_batch_warehouse_and_sku(self):
        config = json.loads((ROOT / 'business/inventory-qll/sql.config.json').read_text())
        query = config['queries']['snapshot.category-tree.branch']
        tree = sqlglot.parse_one(query['request']['sql'], read='postgres')
        facts = next(c.this for c in tree.find_all(exp.CTE) if c.alias == 'batch_facts')
        columns = sorted({c.name for c in facts.find_all(exp.Column) if c.table in ('m','age')})
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE agents_inv_branch_sku_day (' + ','.join('"'+c+'"' for c in columns) + ')')
        rows = [
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_TREE',warehouseid='A',sku='S',inventory_qty=10,daily_movement=999),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_TREE',warehouseid='B',sku='S',inventory_qty=20,daily_movement=999),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_TREE',warehouseid='A',sku='unknown',inventory_qty=5,daily_movement=999),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_DEFAULT',warehouseid='A',sku='S',inventory_qty=7,rolling_ship_daily=2),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_DEFAULT',warehouseid='B',sku='S',inventory_qty=12,rolling_ship_daily=3),
            dict(inv_batch_id='other',inv_variant_id='BRANCH_DEFAULT',warehouseid='A',sku='S',rolling_ship_daily=100),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_DEFAULT',warehouseid='C',sku='S',inventory_qty=4,rolling_ship_daily=100),
            dict(inv_batch_id='batch',inv_variant_id='BRANCH_DEFAULT',warehouseid='A',sku='unknown',inventory_qty=5),
        ]
        db.executemany('INSERT INTO agents_inv_branch_sku_day VALUES ('+','.join('?' for _ in columns)+')',
                       [[('2026-11-04' if c=='stock_date' else row.get(c)) for c in columns] for row in rows])
        params={**query['request']['parameters'],next(k for k,v in query['parameterSpec'].items() if v['name']=='summary_batch_id'):'batch'}
        params[next(k for k,v in query['parameterSpec'].items() if v['name']=='stat_date')]='2026-11-04'
        params={k:(v[0] if isinstance(v,list) and v else v) for k,v in params.items()}
        result=[dict(r) for r in db.execute(facts.sql(dialect='sqlite'),params)]
        self.assertEqual(len(result),4)
        indexed={(r['warehouseid'],r['material_code']):r for r in result}
        self.assertEqual(indexed['A','S']['daily_movement'],2)
        self.assertEqual(indexed['B','S']['daily_movement'],3)
        self.assertIsNone(indexed['A','unknown']['daily_movement'])
        self.assertEqual(sum(r['total_qty'] for r in result),28)
        self.assertIsNone(indexed['C','S']['weighted_age'])

if __name__ == '__main__':
    unittest.main()
