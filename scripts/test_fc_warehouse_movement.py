import json,re,sqlite3,unittest
from pathlib import Path
from sqlite_test_dates import sqlite_snapshot_dates
ROOT=Path(__file__).resolve().parents[1]
class Movement(unittest.TestCase):
 def setUp(self):
  c=json.loads((ROOT/'business/inventory-fc/sql.config.json').read_text())
  self.sql=sqlite_snapshot_dates(c['queries']['warehouse-outbound.summary']['request']['sql'])
  self.sql=re.sub(r'CAST\((:gea_p\d+) AS DATE\)',r'\1',self.sql)
  self.db=sqlite3.connect(':memory:');self.db.row_factory=sqlite3.Row
  self.db.executescript('''CREATE TABLE agents_scm_inventory_sku_data_d(month_date TEXT,warehouse_classify TEXT,warehouseid TEXT);
  CREATE TABLE agents_scm_execute_detail_d(warehouseid TEXT,executeorderno TEXT,executeorderlineno TEXT,material_code TEXT,delivery_qty REAL,wms_close_time TEXT,load_time TEXT);
  CREATE TABLE agents_scm_material_in_out_summary_d(warehouseid TEXT,warehouse_classify TEXT,transactiontime TEXT,in_qty REAL);
  INSERT INTO agents_scm_inventory_sku_data_d VALUES('20261030','20','Y204'),('20261030','20','A030'),('20261030','20','A020'),('20261030','02','A170'),('20261030','02','N436'),('20261030','01','BASE');
  INSERT INTO agents_scm_execute_detail_d VALUES('Y204','EXCLUDED','1','SKU',1000,'2026-10-20','2026-10-30'),('A030','O1','1','SKU',9,'2026-10-20','2026-10-30'),('A020','O2','1','SKU',20,'2026-10-20','2026-10-30'),('A170','O5','1','SKU',42,'2026-10-20','2026-10-30'),('N436','O3','1','SKU',30,'2026-10-20','2026-10-30'),('BASE','O4','1','SKU',400,'2026-10-20','2026-10-30');
  INSERT INTO agents_scm_material_in_out_summary_d VALUES('Y204','20','2026-10-01',1000),('A030','20','2026-10-01',10),('A030','20','2026-10-30',5),('A030','20','2026-09-30',1000),('A030','20','2026-10-31',2000),('A020','20','2026-10-10',20),('A170','02','2026-10-10',52),('N436','02','2026-10-10',30),('BASE','01','2026-10-10',400);
  ''')
 def read(self,warehouse,as_of='2026-10-30'):
  return dict(self.db.execute(self.sql,{'gea_p1':'2026-10-01','gea_p2':'2026-10-31','gea_p3':as_of,'gea_p4':warehouse}).fetchone())
 def test_selected_month_and_warehouse(self):
  r=self.read('A030');self.assertEqual(r['incoming_qty'],15);self.assertEqual(r['outgoing_qty'],9);self.assertEqual(r['incoming_source_rows'],2)
 def test_all_branches_exclude_n436_and_y204(self):
  r=self.read(None);self.assertEqual(r['incoming_qty'],35);self.assertEqual(r['outgoing_qty'],29)
 def test_missing_snapshot_falls_back_within_the_recent_window(self):
  self.db.execute("UPDATE agents_scm_inventory_sku_data_d SET month_date='20261024'")
  self.db.execute("INSERT INTO agents_scm_inventory_sku_data_d VALUES('20261031','20','FUTURE')")
  self.assertEqual(self.read('A030')['outgoing_qty'],9)
  self.assertIsNone(self.read('A030',as_of='2026-10-31')['outgoing_qty'])
 def test_unknown_incoming_cannot_hide_valid_wms_outgoing(self):
  self.db.execute("INSERT INTO agents_scm_material_in_out_summary_d VALUES('A030','20','2026-10-20',NULL)")
  r=self.read('A030');self.assertIsNone(r['incoming_qty']);self.assertEqual(r['outgoing_qty'],9);self.assertEqual(r['incoming_missing_quantity_count'],1)
 def test_missing_outgoing_cannot_hide_valid_incoming(self):
  self.db.execute("UPDATE agents_scm_execute_detail_d SET delivery_qty=NULL WHERE warehouseid='A030'")
  r=self.read('A030');self.assertIsNone(r['outgoing_qty']);self.assertEqual(r['incoming_qty'],15)
 def test_no_outgoing_still_retains_incoming_and_adjustments(self):
  self.db.execute("DELETE FROM agents_scm_execute_detail_d WHERE warehouseid='A030'")
  self.db.execute("INSERT INTO agents_scm_material_in_out_summary_d VALUES('A030','20','2026-10-20',-2)")
  r=self.read('A030');self.assertIsNone(r['outgoing_qty']);self.assertEqual(r['incoming_qty'],13);self.assertGreater(r['row_count'],0)
 def test_published_directory_matches_actual_warehouse_in_selected_batch(self):
  queries=json.loads((ROOT/'business/inventory-fc/sql.config.json').read_text())['queries']
  self.db.execute("CREATE TABLE agents_inv_branch_sku_day(inv_batch_id TEXT,inv_business_date TEXT,inv_variant_id TEXT,warehouseid TEXT)")
  normal='BRANCH_WAREHOUSE_DIRECTORY'
  base='WAREHOUSE_BASE:BRANCH_WAREHOUSE_DIRECTORY'
  self.db.executemany("INSERT INTO agents_inv_branch_sku_day VALUES(?,?,?,?)",[
   ('current','2026-10-30',normal,code) for code in ('A030','A020','A020','Y204','A540')
  ]+[('current','2026-10-30',base,code) for code in ('Y204','N436','A221','A170')]
    +[('previous','2026-10-30',normal,'BASE'),('current','2026-10-29',normal,'BASE')])
  for warehouse in (None,'A030','A020','Y204','N436','A221','A170'):
   with self.subTest(warehouse=warehouse):
    prefix='base-warehouse.' if warehouse in ('Y204','N436','A221','A170') else ''
    source=queries[prefix+'warehouse-outbound.summary']
    snapshot=queries[source['summaryRoute']['queryId']]
    args={'gea_p1':'2026-10-01','gea_p2':'2026-10-31','gea_p3':'2026-10-30','gea_p4':warehouse,'gea_p90001':'current'}
    def read(query):
     sql=re.sub(r'CAST\((:gea_p\d+) AS DATE\)',r'\1',sqlite_snapshot_dates(query['request']['sql']))
     return dict(self.db.execute(sql,args).fetchone())
    self.assertEqual(read(snapshot),read(source))
    self.assertNotIn('agents_scm_inventory_sku_data_d',snapshot['request']['sql'])
if __name__=='__main__':unittest.main()
