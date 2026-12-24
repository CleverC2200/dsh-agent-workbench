# GEA 预警执行器

XXL-JOB 负责定时调度，已登录的 GEA 客户端执行原有 Agent 检测逻辑。关闭客户端后不执行 Agent；超过等待时限向调度中心返回失败，不伪造成功。

同一账号的任务可以排队等待。客户端持续在线时，单条任务最多排队 60 分钟；客户端启动后首次领取，空闲时每 20 分钟查询一次，有积压则逐条执行并回执。客户端未连接满 30 分钟时返回领取超时。检测执行的 10 分钟回执时限从客户端领取时起算。调度中心分别记录领取超时、排队超时和执行超时。

`server.mjs` 使用 Node.js 22 或更新版本的标准库，无数据库驱动。任务、执行记录、预警及观测的读写统一由 GEA Host 调用 `PG-Warning` 数据源的 `/ai/sql/execute` 白名单接口。服务只保存调度队列及回执；业务状态不在此服务另建一份。

服务配置通过 `GEA_WARNING_EXECUTOR_CONFIG` 指向服务器上的私有 JSON 文件，包含 `adminUrl`、`username`、`password`、`accessToken`、`geaBase`、`appName`、`executorUrl`、`host`、`port`、`statePath`。配置及运行队列不能进入插件包、Git 或日志。`statePath` 用于重启后恢复调度交接记录，稳定 `runKey` 防止重复检测。

升级此版本前，部署 owner 必须为私有配置补齐 `environment`，取 production 或 test，并核对其 `geaBase` 与实际部署归属；缺少环境或已知正测倒置会在启动前拒绝。Host 的 `warningSchedulerEnvironments` 登记对应客户端目标，客户端请求必须携带相同的 `X-GEA-Environment`，后端在访问身份上游和调度任务前拒绝冲突。原 production 的 ownerKey 格式保持不变，历史队列与 XXL 参数保留；未知归属记录不自动重新标记或迁移。`/health` 报告配置的身份环境和身份上游 origin，仅用于对账，不宣称数据库归属已经验收。

部署时仅监听 loopback，XXL-JOB 与执行器位于同一服务器；客户端通过现有可信 HTTPS 入口 `https://gea.synear.cn:4443/gea-warning/client` 访问。此路径代理到执行器 `/client`，不向外代理 `/run` 等 XXL-JOB 协议接口。每个客户端请求由 GEA 登录身份及 APS 授权核验，服务端绑定任务归属，不接受页面传入的所有者、执行器分组或 Handler。XXL-JOB 配有协议 accessToken 时按原值核验。当前调度中心的该配置为空，执行器显式使用 `protocolAuth: loopback-log`，仅接受本机请求；`/run` 还通过调度中心的已认证管理接口核对日志编号、任务、Handler、参数、地址和时间，不回退为任意请求放行。

`GET /health` 为运行状态；`POST /client` 仅支持任务所属账号的调度管理、领取及回执。操作路径固定，任务编号和日志编号去重，执行结果确认后不得改写。

本地验证：`node --test tests/warning-executor.test.mjs tests/detection-whitelist.test.mjs`。真实部署仍需核验调度中心注册、登录客户端执行和白名单写入回读。

## 飞书应用与接收人

预警默认通过同一服务查询接收人和发送通知，不再要求每台客户端准备 Python、个人飞书 token 或人员映射文件。服务端私有配置新增 `feishu.appId`、`feishu.appSecret`、`feishu.receiptDirectory`，指定应用为“思念GEA-测试”（`cli_aaf07a77f7789bfb`）。Secret 只保留在服务配置，文件权限为 `0600`；代码、安装包、频道及日志中不保存凭据。`receiptDirectory` 应位于既有可写状态目录下，与调度队列一并持久保留。

客户端沿现有 HTTPS `/gea-warning/client` 调用 `feishu-status`、`feishu-recipient` 和 `feishu-send`。服务校验 GEA 登录态与 APS 授权后，从同租户人员目录读取所选账号，以飞书通讯录的工号精确匹配在职、激活的应用内身份；不使用登录用户信息接口代替所选接收人。姓名只用于缩小搜索范围，同名、冻结、离职或分页不完整时拒绝选择。接口仅返回 GEA 账号和展示名称，不返回飞书 token、Secret 或接收人的 Open ID。

发送前还校验调度任务属于当前用户。稳定通知 UUID、服务端发送意图及消息回执共同防重：成功回读原回执；发送超时或回执损坏时保留待核实状态，不自动重发。选择人员的验证不发送消息。历史通知记录继续保留原发送方式，不将其他应用下的 Open ID 当成本应用接收人。

部署更新应备份原服务代码和配置，保留状态目录，更新源码后只重启该执行器。校验 `/health`、当前账号授权、接收人查询与调度注册；不得重启 GEA、XXL-JOB 或其他业务服务。

## 个人计划日报试点

计划日报使用独立的 `geaPlanningDailyReportHandler`。在相同执行器分组登记专用 XXL-JOB 任务，选择 BEAN，任务参数使用私有配置的 `reportId`。维护人预先以本人登录 GEA，用 `feishu-recipient` 的 `self` 核验本人映射。服务根据私有配置的任务编号、报告标识、工号和飞书任务 GUID 执行，触发请求不能指定收件人或任务数据。试点安排一次有效触发，验收后停用 XXL-JOB 任务。超过配置期限时执行失败。

私有配置增加 `planningDailyReport`，含 `jobId`（XXL-JOB 数字编号）、`reportId`、`recipient`（GEA 的 `username`、`workNo`、`realname`）、`taskGuid`、带时区的 `expiresAt`、`warning`（`object`、`metric`、`detectedAt`、`dataAsOf`、`observedPct`、`recoveryAbovePct`、`unfilledUnits`）。试点的预警项取已核对的 GEA 历史快照，并在日报标明数据截点。未配置时报表 Handler 拒绝执行，原检测任务保留原有配置。

发送应用需有指定飞书任务的访问权及任务和评论读取权限。运行时查询同工号的收件人，只接收本人为唯一执行人的任务和本人以「【个人联调进度】」开头的评论。飞书完成状态不推断业务风险已解除。收件人或任务关系不匹配、权限不足、读取回执不完整时结束执行并回报失败。同一报告、同一上海业务日期复用通知键，发送结果不明时不自动重发。XXL-JOB 回执记录真实消息编号或失败原因，送达另在本人私聊核对。

任务建为停用状态后，在执行器部署目录使用同一份私有配置执行只读检查。检查读取实际飞书任务及评论，仅输出核验结果，不输出任务内容或凭据，也不发送消息。

```sh
node --input-type=module <<'JS'
import { readFile } from 'node:fs/promises';
import { createFeishuWarningApp } from './feishu-app.mjs';
import { createPlanningDailyReport } from './planning-daily.mjs';

const config = JSON.parse(await readFile(process.env.GEA_WARNING_EXECUTOR_CONFIG || '/run/warning/config.json', 'utf8'));
const report = createPlanningDailyReport(config.planningDailyReport, createFeishuWarningApp(config.feishu));
if (!report) throw new Error('个人日报未配置');
console.log(JSON.stringify(await report.preflight()));
JS
```

## 试点预警入账与任务进度

`planningSync` 为可选私有配置。启用前先部署支持 `planningCapture` 的 Workbench Host，再在执行器配置试点多维表格的 `baseToken` 和 `riskTableId`。不配置时，原来预警、回执和推送流程按既有逻辑运行。

- `capture` 仅配置已核对的 GEA 任务归属 `ownerKey` 和试点任务编号数组 `taskIds`。GEA 定时检测落库成功后，客户端把本轮首次产生的预警实例放入既有 XXL-JOB 回执。执行器把副本保存在现有持久队列中，向指定风险表写入。写入失败时记录独立报错并重试，不重跑检测或原通知。同一实例按源编号与飞书幂等键去重，已存在的风险单不自动覆盖。失败积压当前最多保留七天，已同步或无积压的执行记录沿用一天保留。
- `progress` 可配置一个已核验的个人台账任务。字段为 `tableId`、`recordId`、`taskNumber`、原生飞书 `taskGuid` 和 `recipient`（GEA `username`、`workNo`、`realname`）。执行器每分钟核对飞书目录、原生任务唯一执行人与台账记录。本人进度评论同步到台账，任务完成后进入待复核，业务恢复仍需单独确认。
- 飞书应用必须能读写指定多维表格，并能读取绑定的原生任务和评论。生产验收需用服务的应用身份核验权限。个人授权读写仅用于试点联调。入账与进度同步不发送 IM 消息；催办由飞书工作流基于试点记录和明确的个人接收人执行。

## 基地库存 SAP 代理

仅在正式环境 /client 受理 sap-status 和 sap-change。私有配置 sap.p01 和 sap.p99 各含 username 与 password，sap.changeEnabled 仅在显式为 true 时开放手工操作。配置不入库。仅限原五个账号。查询和操作均通过本人 GEA 授权核对最新有效库存批次的基地和 SKU，按上海时间周一至周日分别取 21、20、19、25、24、23、22 天，最终目标周转天数为 0 或空也入选。S101 仅匹配郑州调理肉，5001 仅匹配遂平。读取失败或权限不足时禁止操作。每次变更重新检查登录、权限、基地库存授权和当前状态。仅空状态和 04 允许切换，变更后重新查询。结果不确定时人工核对，禁止自动重试。服务为单实例，不能水平扩容后沿用进程内互斥。发布验收只读，模拟变更使用隔离的测试替身。

## 基地周转日批

预警代理使用受保护的 sap.daily 配置时，停用逐条 sap-status 和旧 sap-change。未配置时仍为原路径。新 Host、工作台与预警服务须配套切换。升级前结束旧请求并确保所有预警实例使用相同配置和同一 PostgreSQL 主库，连接须支持会话级 advisory lock。不要使用事务池复用该连接。

1. 在 Workbench 已准备好的开发环境运行 node services/warning-executor/sap-daily/build.mjs。将 sap-daily 服务源、dist/source.mjs、package.json 与锁文件随预警服务交付。在该子目录运行 npm ci --omit=dev --ignore-scripts。触发脚本只在本机使用。
2. 由库管理员在正式库的 data_service 下执行 schema.sql。运行账号仅需该表的 SELECT、INSERT、UPDATE 和相应 schema 使用权。生产连接、身份与密码保留在预警服务受保护配置中。sap.daily.database 使用 pg 连接选项，至少指定 host、database、user，优先使用校验服务端证书的加密连接，限受保护的内网部署。sap.daily.operator 是唯一日批执行账号的身份摘要。新增手工操作员时，保持该值不变。sap.changeEnabled 控制写入，sap.daily.automatic 只允许显式 true 启动日批。默认保留关闭。
3. 本机 Codex 任务使用上海时区 10 点的 trigger.mjs --daily，读取当前 GEA 登录态，提交一次并轮询摘要。服务检查身份、权限、环境及时间。任务启动后由服务完成处理，客户端不持有数据库和 SAP 口令。设备离线、登录失效或服务未受理时不得自行补发写请求。
4. 仅使用上海当日已就绪且锁定计划的汇总。1–20 日取当月纠偏、月初，21 日起取次月月初、滚动，按基地整体选版。先取五基地产品全集，再用页面的 snapshot.freeze-metrics 分别用当前库存除以日均需求计划量、最终目标库存除以日均出库量计算周转。未来十天沿用同一批次日均需求计划量，调入在途仅在首日计入。周一到周日门槛依次为 21、20、19、25、24、23、22 天，当前周转达到门槛，或最终目标周转天数为 0 或空时入选。仅当前周转缺失且目标周转非零时不入选。查询漏行、批次变化、基地缺失或混版时在 SAP 操作前中止，保留上一批清单。旧批次仅清理 owned 且回查仍为 04 的记录。当日逐工厂处理，变更需要 SAP 成功回执与状态复查，其他来源 04 不接管。相同日期成功不重跑。未确认工厂不展示，预测取数失败单列，批次中断不开放半成品。中断后需根据工厂、SKU、批次、SAP 记录和服务日志人工核实，不可直接清空或回退控制行。
5. 列表与手工操作在预警服务校验操作员名单、GEA 操作权限、Agent 准入和服务端 sap.daily.scopes 中按身份摘要配置的基地范围。增减人员时同步核对 GEA 操作员角色、Host 的 sap-production-catalog.ts、服务的 sap-proxy.mjs 和 sap.daily.scopes。每个账号只配置获批的基地，基地内不按品类限制，原工厂路由和只读保护仍然生效。清单直读 data_service.sap_turnover_snapshot，不走 GEA SQL。首次由执行账号调用 sap-daily-bootstrap，仅允许空表，仅读取 SAP，所有既有 04 均为只读。手工操作提交批次和行版本，服务锁定工厂物料、再核对状态并回写。列表刷新周期 30 秒，锁定页 10 秒复查。上线前需要在受控环境验证数据库权限、端到端身份、SAP 返回字段和代理超时。停用时先暂停本机任务并关闭 automatic，核实在途批次及自有冻结，保留数据库记录。

独立测试使用空白本地 PostgreSQL 库 sap_daily_test，设置 SAP_DAILY_TEST_SOCKET 为专用 Unix socket 目录并运行 node --test workflow.test.mjs。测试使用模拟 SAP，不向真实接口写入。
