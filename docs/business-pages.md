# 业务页面导航

修改某个页面时读取下列入口，再核本票 checkout 的声明、实际源码和候选构建输入。表中只导航来源；当前运行模式不从旧验收或页面名称推断。业务 Prompt、Skill 和能力由相邻 Manage 源维护，`lib` 中是构建装配副本。真实身份、Consumer、权限和受控执行由 GEA Host 决定。

| 页面         | 来源与特有约束                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 原销售审批   | [页面与业务合同](../src/workbench/original/README.md)，[迁入来源](../src/workbench/original/SOURCE.md)                                        |
| 分仓库存     | [固定迁入来源与两种版本基线](../business/inventory-fc/SOURCE.md)                                                                              |
| 基地库存     | [迁入来源与原库存计算](../business/inventory-aqkc/SOURCE.md)                                                                                  |
| 经销商库存   | [当前范围及未完成验收](../business/inventory-dealer/README.md)，[来源和完整分页](../business/inventory-dealer/SOURCE.md)                      |
| 全链分布     | [公司只读来源、历史范围与未完成验收](../business/inventory-qll/SOURCE.md)                                                                     |
| 个人库存     | [独立 Consumer、隐藏入口和反馈边界](../business/inventory-personal/SOURCE.md)                                                                 |
| APS 产销协同 | [真实生成链、显式 mock 构建与遗留验收](../business/inventory-apsplan/SOURCE.md)                                                               |
| 客户库存     | [固定 HTML 来源和受控读取范围](../prototypes/inventory-customer/SOURCE.md)                                                                    |
| 订单工作台   | [页面与效果声明](../prototypes/inventory-orderworkbench/page.json)、[指标合同](order-workbench-metrics.md)与[分组能力](order-kpi-grouping.md) |
| 订单履约     | [当前读取入口与来源](../prototypes/inventory-orderfulfillment/README.md)、[数据接入与未完成验收](order-fulfillment-data.md)                   |
| DMS          | [来源、内存模拟和真实写入边界](../prototypes/dms/README.md)                                                                                   |

## 区域、品类与 MPS 页面

客户库存右侧 Agent 使用 Manage 提供的完整提示词、页面证据桥接 Skill 和五个专项 Skill：库存诊断、缺货补货、高库存控补、货龄风险、库存变化。Workbench 的 plugin.json 按 Prompt 中的顺序登记全部六个 Skill 文件；构建仍从 Manage 复制资源，不在本仓重复维护业务原文。此次资源接入不新增页面数据源、写操作或权限。

客户库存由 Workbench 保留原展示并通过 GEA 受控 SQL 读取最新客户库存快照；Manage 声明其 Prompt、Skill、表和 `governed-sql-read` 能力，身份、凭据、行列权限仍归 GEA Host。订单页面的当前效果与输入读取上表合同、同组 Manage 的 capability 声明及 GEA 授权实现；固定 SOURCE.json 和原型参考只说明来源，不能据此将当前页面认定为模拟。资源选用关联实际 Core Session，不自行创建 Session；能力声明不证明某个安装版本已启用或验收通过。

区域计划复用静态作者页与 `plan-regional` 资源。模块、模拟日期、提报维度、节奏草稿和未保存节奏编辑按实际 Session 恢复，重新派生模拟上下文。品类计划复用静态作者页、`category-plan` Prompt、Skill 和空 MCP 声明；指标、事件、建议和任务由作者状态发布为模拟快照。临时模拟任务不落库。

MPS 页面 `plan-category-production` 接收 `inventory-mps` 资源，构建从相邻 Manage 装配。当前事实、七步评估和缺失规则的边界见[页面上下文](../static/mps/source/context.js)，本地草稿按[呈现恢复合同](presentation-recovery.md)处理，业务来源重新读取。CSV 下载和本地恢复不等于正式业务保存；正式保存、提交和结转仍保留未完成验收，实际客户端与业务结果须由对应输入的回执证明。

打开 MPS 和新建评估版本时，按 MPS 业务日期预选评估月份。1 至 15 日预选当月，16 日至月末预选下月。页头仍可切换到其他可用月份及已保存的版本。

修改 MPS 的折叠区、表格工具栏或说明入口时，读 [MPS 桌面页面设计](mps-ui-design.md)。

页侧恢复合同见[呈现恢复](presentation-recovery.md)，view 动作的影响范围与授权见[页面桥](page-interaction.md)。

## 验收边界

来源迁入、类型或 fixture 通过、普通包接收、Native 显示、真实数据、模型问答和正式业务写入各有自己的证据。各来源文件中记录的失败、未知与未完成条件继续有效，需以对应提交、输入、环境与时间的回执关闭。没有当前运行回执时，不将源码接线写成已经验收。
