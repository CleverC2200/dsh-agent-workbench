<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261216-sap-complete-list-w", "date": "2026-12-16", "title": "已确认产品只显示前两页，状态未确认时缺少定向重试", "module": "基地库存", "category": "功能逻辑", "cause": "原始遗漏", "severity": "P2", "status": "已验证待发布"}
-->
# 已确认产品只显示前两页，状态未确认时缺少定向重试

0.1.267。0.1.266 在发现下一页首行后暂停，未翻页时无法得知已匹配总数。现按基地与产品键后台分批核对，保留有效结果并允许重查未知项。base-stock-batch-selection.browser.mjs 覆盖跨基地返回、响应缺项、保留勾选范围及状态重查。服务端未确认的工厂仍不可操作，未执行真实状态变更。
