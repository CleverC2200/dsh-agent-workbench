<!-- collaboration-record
{"kind":"bug","id":"BUG-20261218-mps-ratio","date":"2026-12-18","title":"数仓以科学计数法返回占比时整页读取失败","module":"MPS","category":"数据计算","cause":"原始遗漏","severity":"待评估","status":"已修复待验证"}
-->
# 数仓以科学计数法返回占比时整页读取失败

#572 合版回放发现，十进制占比经连接器序列化为 0E-12 或 1.00000E-7 时，普通十进制文本校验会拒绝整批。按源字段小数位数还原计划和历史占比。保留空值、非法值拦截与数量校验。回归见 mps-source-tables.test.mjs 和 mps-history-v5.browser.mjs。原机是否收到这种形式仍待验证。
