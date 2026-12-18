<!-- collaboration-record
{"kind": "change", "id": "CHANGE-20261216-sap-daily-snapshot-w", "date": "2026-12-16", "title": "周转产品清单改用 PostgreSQL 日批快照", "module": "基地库存", "status": "待发布"}
-->
# 周转产品清单改用 PostgreSQL 日批快照

0.1.268。基地周转产品从预警服务读取已完成的 PostgreSQL 日批清单。批次处理时锁定清单，按工厂和产品回查确认并同步手工操作。其他来源的冻结只读。
