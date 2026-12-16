<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261216-sap-daily-snapshot-w", "date": "2026-12-16", "title": "多端逐条查询导致周转清单数量不一致", "module": "基地库存", "category": "功能逻辑", "cause": "原始遗漏", "severity": "P2", "status": "已验证待发布"}
-->
# 多端逐条查询导致周转清单数量不一致

0.1.268。原列表受各客户端逐工厂取数耗时和状态请求失败影响。改为服务端集中生成并保存已确认的状态，客户端读取同一批次。隔离 PostgreSQL 测试覆盖锁定、幂等、外部冻结保护及手工回写。
