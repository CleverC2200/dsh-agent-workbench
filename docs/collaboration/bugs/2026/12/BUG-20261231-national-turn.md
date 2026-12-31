<!-- collaboration-record
{"kind":"bug","id":"BUG-20261231-national-turn","date":"2026-12-31","title":"全国周转使用了发货流水日均量","module":"基地库存","status":"已验证待发布","category":"功能逻辑","cause":"原始遗漏","severity":"P2"}
-->

# 全国周转使用了发货流水日均量

全国回顾和目标周转误用近30天正向流水。改取同月同版目标库存表的日均发货量。库存独立汇总，缺失发货数据时保留空值。
