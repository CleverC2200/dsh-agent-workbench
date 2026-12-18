<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261218-mps-adopted", "date": "2026-12-18", "title": "旧评估清单为空仍提示目标月无记录", "module": "MPS", "status": "已修复待验证", "category": "界面", "cause": "原始遗漏", "severity": "待评估"}
-->
# 旧评估清单为空仍提示目标月无记录

旧评估采用历史月份，来源移除该月后未重新查询目标月。#572 将空结果提示定位到产品统计期，保留用户控制。用 mps-product-list-fallback.browser.mjs 验证重开、主动同步及原有锁月。
