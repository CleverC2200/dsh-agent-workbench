<!-- collaboration-record
{"kind": "bug", "id": "BUG-20261221-mps-rollover", "date": "2026-12-21", "title": "上月缺产线时下月未承接同版有效预估", "module": "MPS", "status": "已验证待发布", "category": "数据计算", "cause": "原始遗漏", "severity": "待评估"}
-->
# 上月缺产线时下月未承接同版有效预估

评估仅接收统计基月快照，缺少评估当月的预计结存。分开核对两个快照，配套求解仅在没有有效实际期末且仅缺产线时承接有效预估。保留异常及来源，跨年与版本隔离由 mps-workflow-inputs 回归。
