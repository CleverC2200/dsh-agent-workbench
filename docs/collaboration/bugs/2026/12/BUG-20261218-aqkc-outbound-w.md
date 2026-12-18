<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261218-aqkc-outbound-w", "date": "2026-12-18", "title": "周转预测切换分母导致首日跳变", "module": "基地库存", "category": "数据计算", "cause": "原始遗漏", "severity": "P2", "status": "已验证待发布"}
-->
# 周转预测切换分母导致首日跳变

0.1.275。当前周转改用日均出库量后，预测仍单独按日均计划量扣减和折算。现复用库存快照出库量，覆盖跨月、计划切换日及缺值场景。
