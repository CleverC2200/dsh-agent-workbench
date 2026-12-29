# Workbench 页面与桥合同

飞书订单履约卡片和独立订单窗口的展示归 Workbench，后端只提供受控数据、服务端链接和业务权限。该功能的独立产物、同源托管及版本更新见[订单履约展示资源](fulfillment-presentation.md)；不扩大其他业务页或客户端发布范围。

Workbench 在本仓固定的官方 DSH 输入上提供公司品牌、账户投影、业务分组导航、欢迎区与公共工具栏，并承载原生页面、HTML 与包内资源桥。官方 `ui-layout`、工作区浏览器、设置、原生 Conversation、主题和字号保留各自归属。Workbench 不替换 root 或 layout，不创建业务登录状态；打开不关联资源的纯静态页面不会创建 Session、改写 preset 或发送模型请求。资源关联业务页在真实身份已认证且原资源确实可用时，会为页面自动准备一次真实官方 Session；这一步不发送模型请求，也不代表获得业务权限。

## 页面接入

原生页面注册官方 `main` keyed slot，再登记标题元数据。注册事实决定页面是否可打开；业务菜单从 GEA 提供的 `businessNavigation.read(signal)` 读取当前身份的 market 清单。`register` 只补充标题，不建立第二份安装或授权清单。

目录合同在 [business-navigation.ts](../src/company/business-navigation.ts)，由 `client` 和 `workbench` 导出。GEA 负责请求、解码和当前身份校验；Workbench 按 Agent 编码使用 [现有页面绑定与桌面展示配置](../src/company/navigation.ts)，再沿原受控打开路径进入页面。已知应用沿用桌面端原分组、图标、短名称和顺序，market 清单决定业务入口是否出现。`workbench` 编码不生成业务菜单，AI工作台统一使用顶部原有入口，空分组不显示。新增应用保留字典分组与图标，未知业务域进入其他业务；字典不可用时，未配置的应用按 market 原顺序平铺。页面绑定必须与现有 Consumer 编码一致，不能按名称把尚未接入的 Agent 指向另一个 Consumer 或本地模拟页面。空结果不能确定原因，目录显示不授予业务执行权限。

已绑定业务页面的菜单始终优先打开页面，页面暂不可用时保留禁用提示。没有页面绑定时，若 GEA Host 为当前授权项提供唯一可用的 `conversationPreset`，点击后重新核对目录，再通过 `startAgent` 在当前工作区新建对应预设的对话。此操作不改默认预设，不发送消息，不覆盖原会话的草稿。纯对话应用沿用业务域分类，同名桌面分组共用一个入口。既无页面绑定又无可用预设时，生产环境隐藏该项，测试环境保留禁用提示。

未登录、provider 缺失或读取失败不补回静态业务清单。正常目录不显示常驻刷新按钮，仅读取失败或空目录时提供重试。身份变化撤销旧目录并取消读取，目录重试不删除 Core 会话、草稿或页面关联。Core 的新会话、工作区、历史、设置和通用插件入口常驻。GEA 身份投影确认当前为测试环境且无观测错误时，才显示本地原型区，包含明确声明为 mock 的品类、区域及已装载的 DMS 演示；产能评估保留待设计禁用占位。生产环境或环境尚未确认时隐藏本地原型区。订单工作台沿已声明的 `order` Consumer 进入业务菜单，不作为本地模拟入口。隐藏页面继续服从原发现过滤。

`agentWorkbench.openAgentSession({sessionId,preset,cwd,draft})` 打开由资源 owner 已创建的原生 Session。Workbench 核实际预设与工作目录，再通过官方草稿入口插入目标说明并导航；已有草稿冲突时拒绝替换。Manage 的 Skill 编辑使用此入口。Session 创建、文件权限和应用目标由 Manage/官方 Host 负责，设置 modal 由其 section 的官方 close 动作关闭。

```ts
const disposePage = ctx.slots.register({ name: 'main', key: panelId }, Page);
const disposeTitle = ctx.agentWorkbench.register({ id: panelId, label: () => title });
await ctx.agentWorkbench.open(panelId);
// 卸载时释放 disposePage 和 disposeTitle。
```

原生业务文档通过 `ctx.agentWorkbench.registerFrame({id, label, src, kind: 'native', resourceId})` 贡献，由 Workbench 持有页面选择、frame 与桥的呈现生命周期。普通聊天沿用官方首页与标题栏，公司品牌通过公开 `conversation.hero.brand.mark` 贡献。Document 在公开 `shell.overlay` 的自有 `agent-workbench.documents` Session-optional 席位常驻，业务选择时通过自己的 `main.conversation` 占位与 CSS anchor 定位；Core 的 activePanelId 保持 null；关联主 Session 只沿 uiWorkspace.openSession 选择，不另注册同 ID 的 main panel。Inbox 原 React 页面通过同一入口的 `{id, label, kind: 'local', body: InboxPage, resourceId: 'gea-readonly'}` 共享对话呈现；它不创建 iframe 或页面业务 grant，列表权限、通知回执和取消仍沿原协议。包内 HTML 由 Workbench Host 配置 `htmlRoots` 登记。表格样板固定登记；省略 `htmlRoots` 时使用 [Host 中的默认根](../src/host.ts)。显式配置只装载所列根；撤回来源时从配置排除该根，其它页面与用户 Session 保留。已有 profile 的配置调整是安装前的独立操作，不使用运行时旧配置回退。启动仅登记轻量声明，选页才读取原 HTML，不进入 GEA client bundle。它读取 `plugin.json` 的页面元数据、检查路径归属，并在被选用时读取 `index.html`；不读取提示词、Skill 或业务认证。`workbenchPages.packages()` 提供已登记的原声明供 GEA 检查 Consumer 等业务约定；GEA 不再控制 HTML 根配置或扫描 HTML 正文。

Host 公开认证 Fetch：

- `GET /api/agent-workbench/pages`：页面元数据，不返回正文或本地路径。
- `GET /api/agent-workbench/html?id=<pageId>&page=<view>`：安全 HTML 呈现；响应禁止缓存和外部网络。
- `GET /api/agent-workbench/theme.css`：插件共享视觉资源。
- `GET /api/agent-workbench/config`：可选的绝对工作区路径，供明确资源与会话动作使用。

页面可见和资源存在均不授予 GEA Consumer 权限。受控业务桥及资源进入原生会话是独立动作，由 Manage/GEA 接线；静态呈现不等待它们。宿主持久会话和浏览器中的旧数据不清空、不迁移、不解析为新的运行时兼容层。

业务页面接入资源后，已有历史 Session 继续展示其原 Agent 组合与草稿。点击“新建对话”时，仍有效的页面解释者可以沿用；旧 Session 的 Core 预设不属于当前已安装启用的页面解释者时，新会话选用该页面声明的资源。旧 Core 预设不会被当作 Manage 资源 ID，也不会自动将新 Prompt 应用到旧会话。

## 按行为读取

| 修改范围                                         | 权威入口                                |
| ------------------------------------------------ | --------------------------------------- |
| 页面通道、动作、取消、回执、草稿插入与引用预算   | [页面能力与受控桥](page-interaction.md) |
| 呈现记忆、历史恢复、解释者地址与 Session sidecar | [恢复合同](presentation-recovery.md)    |
| 作者模块、固定资源摘要与生成页边界               | [HTML 作者源](html-authoring.md)        |
| 资源来源、真实读取或模拟范围、未完成业务验收     | [业务页面导航](business-pages.md)       |
| 共享主题、字号和样式归属                         | [共享视觉资源](../theme/README.md)      |
| 工具链、固定官方输入、构建与定向检查             | [本地开发](local-development.md)        |

## 官方呈现与 Native 文档

Documents 容器使用 root 席位；主会话变化由独立的 `session-maybe` 观察席位交给既有恢复协调处理。每个已访问 Document 通过公开 `retain` 引用和 `SessionProvider` 绑定自身关联的真实 Core Session，普通菜单切换和返回首页只隐藏页面，不因其他页面成为主会话而重挂自身 DOM 或 iframe。隐藏时 `active=false`，停止当前业务能力与页面捕获；呈现引用不保留 GEA page grant 或在途执行。页面自身关联替换、身份撤销、页面注销或 UI 卸载会释放引用；自身 Session 切换仍遵守 Core 的重挂语义，冷恢复继续核对实际 Session 与身份，不以 DOM 保留代替恢复。CSS anchor 只引用 Workbench 自己的占位，窗口控制区使用 Core 公开的 `--dsh-frame-leading-clearance` 保留点击空间，不读取壳层私有 DOM 或复制栏宽状态。

[cordis.patch.yml](../cordis.patch.yml) 插入本插件并禁用默认 `ui-sidebar`；Workbench 贡献公开侧栏席位，继续消费官方工作区浏览器与设置。官方 `ui-layout` 和 `ui-conversation` 服务与 Factory 保持启用。macOS 品牌行位于独立窗口控制行下方；两种侧栏状态使用官方公共图标，收起后整列退出布局。

Workbench 持有 Native 审批文档、Inbox、ApiLog、桌面导航、HTML 页与页面引用的呈现生命周期。Native 构建输出为 `lib/native.js` 与 `lib/native.css`；认证 Fetch 入口为 `/api/agent-workbench/native`。`registerFrame` 的 `src` 贡献 URL 文档，`body` 贡献本地 React 页面，`resourceId` 指向 Manage 的原资源。业务 grant 的使用和释放见页面桥合同。

## 账户环境与登录

扫码与账号密码共用登录卡片。只有多个可选环境时显示切换控件。点击图形验证码或飞书二维码即可刷新，键盘可通过 Enter 或空格刷新。二维码过期或获取失败时在原位置显示重试入口。桌面 Host 支持记忆时，账号可从已保存列表选择或完整输入，首次默认不勾选记住选项。用户换账号时清空上次手输密码、可见状态与验证码，按当前账号显示独立偏好。复用时密码框保持空值，仅显示「已保存密码」。眼睛仅展示本次手输的密码。记住密码同时记住账号，选择只在登录成功后生效，刷新验证码保留本次输入和选择。

「管理本机账号」可离线忘记密码、移除单个账号、清空当前环境或切换共用电脑模式。涉及清除的动作显示范围并二次确认。共用模式不展示或保存账号、密码。普通退出保留本机记忆，「退出并忘记此账号」另清除当前账号。两个登录入口都以 GEA Host 确认的身份为准。

账户登录页从同一 Host 投影读取当前环境与已配置环境列表。正式/测试控件只保存本次扫码的目标选择，`startLogin(signal, environment)` 由 GEA Host 切换环境、撤销旧身份与二维码并生成新挑战。切换、刷新和关闭取消原请求，迟到二维码不得覆盖新选择；登录成功仍等待无错误的 confirmed Host 身份，Workbench 不保存凭据或独立登录标志。

## 普通安装的工作区

普通 bundle 不把 App 的启动目录当作业务工作区。Host 的 `cwd` 配置可省略；显式配置仍须是绝对路径。资源动作优先复用 Core 传入的当前 Session 工作区，再使用显式配置。资源面板有当前 Session 工作区时，显示该目录并禁用“选择工作区”，资源清单和新聊天沿用该目录。没有当前工作区时，用户可选择目录，资源清单和新聊天使用所选目录。当前工作区和显式配置均缺失时，用户点击选择工作区或新建页面 Session 后调用官方 `uiWorkspace.pickDirectory()`；取消不会创建或切换 Session。资源列表初次加载不会自动弹出目录选择器。

接口日志、重放与批量调试的样本、取消及测试入口见[接口调试](api-log-debugging.md)。

## 设置中的接口日志

`sales-plan` 的 `correctionAccess` 和 `correctionAdjustments` 保留为旧 Host 的兼容导出，函数行为沿固定已接收来源 `52337d4737f1f6405a6fe08e45bb4cea4134bcfb` 不变。当前页面仍沿既有共用审批流程，不调用兼容导出来恢复旧 UI；兼容导出不授予写权限，GEA 仍核身份、角色、快照与服务端契约。该兼容面避免无关页面因旧 Host 的命名导入在装载/编译阶段整体失败。

`settings.section/gea-api-log` 复用 `LogPage` 与 `ApiLogCenter`，导航标签为 GEA 接口日志，位于插件管理之前。设置关闭动作由容器传入；原业务页的关闭仍返回业务工作台。同一身份投影控制是否挂载日志中心，切换账号或环境沿原 scope 重新挂载。进入页面不执行重发或清空，日志后端和业务授权继续归 GEA。

“GEA 接口日志 → 页面连接”按连接 ID 展示记录。工作区、智能体资源、会话建立与恢复、页面授权、HTML 握手和对话通道统一从公共层记录。每次重试与结束都上报同一连接已发生的全部步骤，因此第一次上报丢失时，恢复记录仍能说明首次失败原因。手动重连使用新的连接 ID。业务页无需自行接入或记录请求内容。

“只看发生过失败的连接”保留已恢复的记录。可按页面名称、错误码或连接 ID 搜索，展开查看重试等待时间、HTTP 状态与结果。“复制诊断”仅复制这一条记录。首次失败仅展示获准的错误码和固定说明，未知异常不展示原文。记录保存在本次登录的 Host 进程中，清空接口日志时一并清空。

配置化 HTML 在注入大体积 SQL JSON 前声明 UTF-8，确保无显式响应字符集的加载方式也能完整保留中文 SQL 文本、筛选值及枚举。配置仍在作者脚本前装载，保留 JSON 的 HTML 转义与原权限校验。

公司欢迎区通过 Core 的 `conversation.hero.content` 插槽贡献，文案与样式由 Workbench 维护。侧栏复用原生 `sidebar.workspaces`，通过 `heading` 和 `expanded` 显示单一“工作台”入口；收起列表不卸载浏览器。该组合需要提供上述 UI 接口的公司 Core，确切输入由同组 GEA 的 Core 清单与 CI 策略登记。

## 分仓 DMS 提交

分仓补货确认框支持客户、收货地址与提货点编码输入，暂存成功后展示 DMS 回执；原 Excel 导出保留。`PageBusinessGrant.branchDms` 是 Host 按部署用户映射显式提供的可选专用操作，页面 owner 失效即取消，不扩大通用 HTML action 权限。其他页面缺少 grant 时拒绝 `branch-dms`。登录凭据和提交持久回执归 GEA Host；页面只接收订单号或经 Host 校验的短时免登跳转地址。完整配置与联调缺口见 [GEA 分仓 DMS 对接 PR](https://github.com/CleverC2200/dsh-gea-plugin/pull/214)。

### 看板模型洞察

已授权页面可通过 `insight` 操作调用可选 `PageBusinessGrant.insight`。Workbench 核页面 owner 与 view 权限并传递页面、请求和身份的取消信号；GEA grant 决定可用页面、固定提示词、实际 Consumer 和模型路由。页面只提供当前证据与刷新时间，不指定模型、提示词、凭据或 Consumer。结果是只读展示文本，不发送对话消息，不创建任务，也不修改业务状态。

## 页面请求归属

Native 销售页面的业务请求携带既有页面 owner。GEA Host 通过 `workbenchPages.requestContext(owner)` 取得真实 Session 与页面/身份失效信号，再归集请求材料；客户端自报 Session 不授予归属或权限。页面关闭或身份失效后，该 owner 失效。HTML 页面的业务回调沿其已授权 Session 采集，不使用激活窗口推测归属。

## 工作台推荐问法

推荐问法使用页面提供的显示文本，点击只调用当前会话的草稿输入动作。页面适配器负责提供当前可见对象；审批勾选后只提供所选对象，提报按当前客户、月份和商品提供。加载、失败、空列表或身份未就绪时提供 `null`，清空推荐。名称、字段标签和 `display` 与页面复用同一格式化结果，生成器不接收原始数值，也不重新计算。

新增 Agent 时，在 [quick-question-policies.json](../src/company/quick-question-policies.json) 登记规则，页面按 [QuickQuestionSnapshot](../src/company/quick-questions.ts) 提供事实。规则仅拼接对象名、字段标签和显示文本；字段缺失时跳过，最终不足三条则隐藏。HTML 页面沿既有 `context` 请求的 `quickQuestions` 字段发布；Native 页面沿同源的 `workbench-quick-questions-v1` 消息发布，带当前 owner、Session 和递增 sequence。接收端只接受当前 iframe 的有效归属，切换会话后清空。

销售审批页已接入真实组件。销售提报规则与 HTML 通道已有覆盖，实际提报页入口尚待确认，当前不视为提报端运行验收通过。
