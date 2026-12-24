# 页面能力与受控桥

## 官方对话呈现

公司自有主壳通过公开 `conversation.content` 的 `embedded` 呈现消费原生会话。已有 Session 的首页欢迎和工作区/Agent控件位于 Factory 的 `views` 内容流，同时保留官方 `conversation.session` 与 resident composer；提示词与 Skill 资源清单位于工作台目录，不能作为首页宽度控件挤走输入区。无 Session 时的冷启动控件保留在独立可收缩滚动容器，官方惯有输入仍呈现。工作区切换沿 Factory 的 `selectWorkspace`，保留官方草稿转移行为，不复制私有主壳样式或扫描宿主 DOM。

## 资源选用与页面会话

资源关联业务页按 Manage 的 stable resource id 选原资源，新建并借用真实官方 SessionReference。只有身份已认证、原资源实际已安装并启用时，页面才自动准备一次会话；失败不随重渲染自动重试。“新建对话”沿同一个公开资源动作开始新的页面会话。资源选择器在真实借用引用仍存活时完成 Skill 草稿、取消检查与页面 UI 关联回调，再正常打开主 Session，最后释放借用引用。Document 通过 session-maybe 工厂继承真正主 scope，消费 conversation.content；不另建 embedded SessionProvider 或当前 Session 权威。历史入口等待实际 Session 并读取公开 agentPreset 投影，页面动作按原 Host 独立校验。未声明资源的静态原型无这项前置；用户可从其历史入口明确关联一个既有 Core Session，读取实际 preset 投影（包括明确的 null），不选用资源、不调用业务 grant，也不要求 GEA 登录。

重启、身份变化和历史关联按[恢复合同](presentation-recovery.md)办理。FC 只有取得页面端口提供的真实 Host Session 后才启动读取；未连接时只呈现等待状态。

## 页面树与工具栏

曾访问的 Document 正文在同一个主 Conversation 呈现内保留稳定页面树；切页时取消准备与页面桥，只有当前页面渲染 Conversation。三模式与宽度记忆沿正式规则，草稿由 Core 保存。外部 main panel 会卸载这一主呈现；登记 HTML 页面通过 `dsh-workbench-view-v1` 向同一个 WorkbenchController 传递版本 1 的明确 UI 字段。该页侧协议版本与[浏览器呈现记忆的版本 2](presentation-recovery.md)分别演进。表格样板按 page ID 分区，无认证或 Session 前置；登记业务页面按唯一 GEA scope 与实际 Core Session 分区。Frame 在离页、重载、换 scope 和注销时释放通道；旧代际与旧窗口不能回写。页面重新取得可见对象后再核展开 ID，不恢复服务结果、身份、grant 或 busy，也不重放业务保存。

既有 toolbar 使用 sidebarRightTabs.guide/get/subscribe 展示真实 Native tab 入口，经 sidebarRight.openTab 在 Core 唯一原生工具 seat 打开。自己开工具暂用原 center 模式，自己关闭恢复原模式；明确选择三模式优先并关闭工具。已有 Document ResizeObserver 仅在尺寸变化时刷新公开 isExpanded()，不以 DOM 猜状态，也不轮询。未造成尺寸变化的外部工具开合缺少公开展开订阅，仍待上游 interface 和 Native 证据；该入口不代替上游 Header utilities 或 bottom toggle。

## grant 与引用生命周期

GEA 的 `businessAccount` 提供唯一身份只读投影；GEA 业务 adapter 经 `workbenchPages.registerBusinessPage(page, authorize)` 提供实际业务 grant，凭据与权限仍由 GEA 管控。Workbench 的 PageRuntime 持有受控 open/call/close、HTML MessageChannel、owned lease 的使用/关闭、self-report/catalog/apply/cancel、主题及页面引用，提示词提交沿官方 Session API。端口、引用代际和请求都在页面释放/身份变化时撤旧，旧结果不恢复。Native 审批文档保留原呈现与规则，不强制使用 HTML lease。

HTML 的 context、动作登记、lease 续期、待执行队列、回执与取消由 [html-sessions](../src/html-sessions.ts) 集中维护，PageRuntime 只调用其操作接口，不持有可变会话 record。Native 的 context 继续交给业务 grant 的观察回调，不进入 HTML 动作队列。

订单工作台同步上下文时，将当前指标口径集中保存在 evidence.metricContracts，不在每个比较期重复长公式。六张卡片及各期的分子、分母、待判定、样本、缺值原因、周期和数据时间保持原值；上下文超过页侧预算时，仅维度表及人工内容转为明确标记的摘要，更多分组通过当前口径的 gea_order_kpi groups 读取。页面操作目录仍从完整本地快照登记，不使用摘要代替行或任务。Host 的大小限制和错误提示不放宽，身份切换继续撤销旧同步。

HTML待执行动作携带其owned lease对应的真实`session`。页面端在调用已登记handler前校验该Session，缺失或不同Session不执行；不能通过放松页面校验来修复动作超时。动作完成仍由原lease及请求ID关联回执，身份变化/关闭仍取消旧动作。

公共页面选择与引用实现位于 [src/page-interaction](../src/page-interaction)，公开导出查 package.json。React Grab 仍仅用于用户明确的内容选择；没有 shell DOM 扫描或旧主会话接线。构建把 picker 内嵌脚本置于 lib/page-picker.js，实际 HTML 读取时才注入。FC/AQKC 初始化在无连接时显示明确等待/失败，不伪造数据；连接后执行原查询和计算。

## 载荷与取消

模型载荷的 focus 过滤只筛记录数组；标识/标量列表保留状态并遵守条目上限。省略计数是不同数组条目的合计，不是业务行数或未展开行数。FC 页面正文明确超龄、滞库和订单字段的名称，缺失订单量不以库存风险量替代。

页面请求取消消息携带该请求原先绑定的Session，abort和timeout都撤销对应Host请求。URL HTML frame保持不允许same-origin的sandbox；内容引用按该frame的opaque origin判定，同时保留window/channel、Host generation、owned lease和输入revision校验。页面会话准备的 busy 属于当前请求 controller；离页或身份变化立即释放它，旧请求完成不能清除新请求的busy。

## 草稿插入与引用预算

页面快捷问题和保留未发文字使用页侧 `quotePage({label,text}, signal)`。picker 提供 `window.dshPageInteraction.quote()/available()`，沿当前 quote 的 channel、pending、cancel 和 reference parser 接线。

插入使用当前 Main 公开 InputActions 的 captureInsertion/insertText，草稿持久生命周期仍由 Core 持有。alpha.1 提供 persistDraft 时显式发布；rc.2 由官方编辑器将文本发布给已绑定的 Core 草稿 writer。Workbench 不另存草稿。明确问题将捕获 selection 复制为插入点，保 draftRev 和原选中文字，不 setDraft、自动 prompt 或创建 Session。未关联、取消、切换或 CAS 冲突均保留页面文字；成功回执后只清仍相同的保留文本。

显式转入预算为 6000 个 UTF-16 代码单元，即 JS 字符串长度，不是字节或模型 token。仅用 trim 判断非空，预算检查完整 raw 字符串；正文不 trim 或 slice，保首行缩进与边界换行。超预算拒绝。关联业务会话的选区单独保存，读取时才控制模型可见长度。

页面桥 `draft` 方法只接收 `{text}`，通过当前已授权连接的真实Session追加未发送纯文字。Core公开 `slash/input-insert-text` 事件校验编辑revision并持久化语义草稿，已有文字与引用保留。忙态、取消或编辑变化拒绝插入。`conversation` 仍会发送模型Task，本批个人反馈按钮只调用 `draft`。

订单工作台指标卡的显式点击使用 `conversation` 向该页面关联的 Session 发送明细请求，携带本期、本周实际边界、当前指标口径和来源状态，路由 `operations-order-kpi-details` 生成对应表格。发送成功后展示页面与对话分栏；仅插入草稿的其他按钮仍使用 `draft`，不因此自动发送。

## 当前视图与固定引用

有业务授权的 HTML 与 Native 页面共用 `gea_page(action=snapshot)`。不带版本时，通过现有页面桥向活动页面请求新采集，不查询业务接口。页面上报的 `context` 摘要和用户选择时冻结的 `page_reference_read(id)` 均不能代替新采集。快照属于当前页面连接，关闭、换绑、撤权后失效。普通静态页仍只提供显式草稿转入。

两个读取入口共用 JSON 字符串参数 `parameters`。默认摘要带覆盖范围、采集时间、版本与按需读取入口。表格来自当前渲染的 HTML 表格或 ARIA 表格，公共分页器提供页码、每页条数和已知总数。表格仅保留显示文本，合并单元格标记 merged。未渲染的分页、虚拟行和后台明细不在数据集内。无授权、加载中、超时或过大时应报告失败，不能把旧引用当作实时结果。

| 需要 | 参数与返回 |
|---|---|
| 看当前页 | `{}` 或 `{"ifRevision":"上次版本"}`。摘要仍在对话且内容未变时返回 unchanged。用 reload 重新展示 |
| 看部分列 | `{"mode":"rows","table":1,"columns":[1,3],"offset":0,"limit":20}`。按完整行返回，用 nextRead 原样续读。版本已被更新时拒绝混读 |
| 看正文 | `{"mode":"text"}`。实时视图正文不重复表格。历史引用只含用户选取范围 |
| 批量处理 | 按 fileRead 请求 `mode=file`。由 DSH spillStore 写入当前会话的 JSON 文件，程序使用 artifact 的定位和读取说明。文件保留由 Core 管理。服务不可用时按返回入口分段读 |

模型的每次结果保留 6000 个 UTF-16 代码单元上限。实时回执沿页面请求限制，对编码后的快照另限 400000 个代码单元。普通工具回执仍为 4096。固定引用的正文和结构化表格各限 2000000，超限拒绝保存。旧引用的 truncated 标记保留且禁止当成完整文件。业务数据仅为证据，工具不会自动导出、提交或刷新。

## 工具回执

`startPageBridgeClient` 在宿主请求成功后移除本批回执。请求未到 Host，或 Host 已接受但响应丢失时，下一轮重发相同回执。客户端按工具调用 ID 防止重复执行，Host 忽略已完成调用的重复回执。离页或换 Session 时释放旧客户端，取消在途应用并停止旧回执重试；新客户端只向新 Session 交付自己的回执。

已有测试入口为 [page-bridge-client.test.mjs](../tests/page-bridge-client.test.mjs)，覆盖传输失败、重复回执、取消与 Session 换绑。测试内容不代表本轮已运行或真实业务验收。

## 视图动作

可见目录中的 UI 视图控件明确声明 `effect: "view"`，例如区域页的模块、提报维度和模拟日期。`gea_plugin_page_apply` 仍核对当前 owner、可编辑性和 grant 的实际影响范围，并沿同一取消、限流和回执流程执行。未声明影响等级的字段继续按 `draft` 判断；只读 mock 不因此获得草稿、提交、审批、SQL或工作区写权限。

HTML 页面存活轮询在 owner 与 lease 校验通过后调用可选的 `PageBusinessGrant.heartbeat`，由业务 grant 核对当前身份及页面归属并续期页面身份。轮询不重新发布业务观察内容。关闭、换绑或撤销身份后的旧 owner 不能续期。
