<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261216-sap-auto-page-w", "date": "2026-12-16", "title": "受限产品较多时周转清单提前停止翻页", "module": "基地库存", "category": "功能逻辑", "cause": "原始遗漏", "severity": "P2", "status": "已验证待发布"}
-->
# 受限产品较多时周转清单提前停止翻页

0.1.266。原版 0.1.265 限制每次只检查一页加一批候选，过滤后不足以判断下一页。现按实际匹配行自动续查，新搜索取消旧请求。base-stock-batch-selection.browser.mjs 覆盖连续受限、跨批翻页、迟到响应及勾选隔离。未执行真实状态变更。
