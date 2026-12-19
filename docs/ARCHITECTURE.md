# HAFlow 企业级 AI 任务调度中枢 — 系统架构设计说明书

> 本文档与当前仓库实际代码保持严格一致，明确区分**已落地可本地实测能力**、**HTTP 网关/Web 边界限制**与**依赖真实企业凭据的外部环境待验证能力**。

---

## 1. 四层技术架构总览（代码映射）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Layer 4 · 多端交互与可视化表现层 (React 19 + TypeScript + Tailwind CSS + Zustand) │
│  ├─ 身份认证门禁：src/components/auth/LoginView.tsx（邮箱/账号 + 密码登录 + 生产认领）│
│  ├─ 多端外框：src/components/layout/AppShell.tsx（PC 桌面 / 移动端 / 工业 PDA Web 端）│
│  └─ 10 大业务模块：DashboardView / InboxView / DiscoveryView / ProjectsView /   │
│     WorkItemsView / AgentsView / RisksView / AnalyticsView / IntegrationsView /│
│     OrganizationView（全量走服务端 API：src/services/apiClient.ts）            │
├──────────────────────────────────────────────────────────────────────────────┤
│ Layer 3 · 智能体执行运行时、DAG 调度与核心 Skill 层                              │
│  ├─ 严格七要素校验：server/skills/sevenElements.ts（跨全部创建/转换/立项入口拦截） │
│  ├─ 现场信息采集 Skill：server/skills/fieldCollectionSkill.ts（会议纪要/多任务抽取）│
│  ├─ 智能责任人匹配：server/skills/assigneeMatcher.ts（5 维量化模型 + 无合适人兜底）│
│  ├─ 任务调度推进 Skill：server/skills/taskSchedulingSkill.ts（LLM 规划 + 重规划） │
│  ├─ 真正 DAG 调度引擎：server/agents/dagScheduler.ts + dagConditionParser.ts     │
│  │   （拓扑成环检测 / prerequisites 依赖 / 串行 / 真并行 / 安全 AST 条件分支）    │
│  ├─ 受控 Agent 执行 Runtime：server/agents/executionRuntime.ts + toolExecutor.ts │
│  │   （工具白名单 / 禁任意 Shell / 高风险审批 / 超时重试 / 持久恢复 / 等待执行器）  │
│  ├─ 7 类自动风控引擎：server/agents/riskMonitor.ts（真实外发状态机 / 防重 / 升级） │
│  ├─ 主动工作发现引擎：server/agents/workDiscoveryEngine.ts（真实库聚类 / 反证 / 门禁）│
│  └─ 统一大模型客户端：server/llm/llmClient.ts（Gemini / OpenAI 兼容，无密钥 503）│
├──────────────────────────────────────────────────────────────────────────────┤
│ Layer 2 · 企业集成、事务一致性、管理分析与安全治理层 (Express)                   │
│  ├─ 主路由与集成分析路由：server/app.ts + server/routes/integrationAndAnalyticsRoutes.ts│
│  ├─ 8 厂商连接器适配层：server/connectors/adapters/vendorAdapters.ts + urlPolicy.ts│
│  │   （加密 Webhook 验签 / 出站 SSRF 与内网白名单 / 无真实凭据诚实报错不伪造）      │
│  ├─ 数据映射与跨系统事务管理：server/connectors/mappingAndTransaction.ts          │
│  │   （并发原子占位租约 / 指数退避重试上限 / 真实核验补偿 / 一致性巡检与核销）      │
│  ├─ 低代码可视化流程引擎：server/connectors/connectorAndWorkflowEngine.ts +       │
│  │   workflowValidator.ts（8 类标准节点 / 显式 edges / 条件分支 / 审批挂起 / 补偿） │
│  ├─ 四大管理看板服务：server/analytics/analyticsService.ts（真实 SQLite + 来源隔离）│
│  └─ 认证、RBAC 与只追加审计：server/security/auditAndRbac.ts + runtimeConfig.ts   │
├──────────────────────────────────────────────────────────────────────────────┤
│ Layer 1 · 关系型持久化与运维层 (Node.js 22 内置 node:sqlite, WAL + 10 迁移)       │
│  ├─ 数据库与备份恢复：server/db/database.ts + scripts/db-backup.ts / db-restore.ts│
│  └─ SQL 迁移：db/migrations/001_initial_schema.sql ~ 010_dashboard_data_provenance.sql│
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 关系型数据库 Schema 与持久化架构

系统基于 Node.js 22 原生 `node:sqlite`，启动时强制配置：
- `PRAGMA journal_mode = WAL`
- `PRAGMA foreign_keys = ON`
- `PRAGMA synchronous = FULL`
- `PRAGMA busy_timeout = 5000`

启动时由 `server/db/database.ts` 按字典序自动幂等执行 `/db/migrations/*.sql` 全部迁移脚本，关键演进如下：

| 迁移版本 | 核心新增表 / 能力 |
| --- | --- |
| `001_initial_schema.sql` | 19 张核心表：`schema_migrations`, `organizations`, `departments`, `roles`, `users`, `sessions`, `agents`, `sources`, `projects`, `signals`, `work_items`, `task_dependencies`, `executions`, `evidence`, `approvals`, `discoveries`, `risk_alerts`, `metric_definitions`, `audit_logs` |
| `002_workflows_and_transactions.sql` | 4 张集成编排与事务表：`workflows`, `workflow_runs`, `idempotency_keys`, `transaction_journal` |
| `003_workflow_edges_and_approvals.sql` | 工作流显式连线（`edges_json`）与审批挂起恢复字段 |
| `004_risk_notifications.sql` | `risk_notifications` 真实通知投递与失败留痕表 |
| `005_discovery_evidence_chain.sql` | AI 工作发现证据链、反证提示与审批关联字段 |
| `006_auth_hardening.sql` | `auth_login_attempts` 登录限流锁定表、独立随机盐密码哈希与会话空闲超时字段 |
| `007_audit_security_append_only.sql` | `audit_logs` 数据库级 `BEFORE UPDATE / BEFORE DELETE` 只追加防篡改触发器与哈希链字段 |
| `008_execution_runtime_persistence.sql` | `execution_step_invocations` 工具调用证据表与 Agent 执行持久化恢复字段 |
| `009_transaction_consistency.sql` | 跨系统幂等并发原子租约、补偿验证与人工核销字段 |
| `010_dashboard_data_provenance.sql` | 业务数据来源标记（`data_origin` / `is_demo`），严格隔离演示种子数据与真实经营数据 |

---

## 3. 核心业务与执行架构

### 3.1 严格任务七要素与状态机门禁
由 `server/skills/sevenElements.ts` 统一在 `POST /api/workitems`、`PATCH /api/workitems/:id`、`POST /api/signals/:id/convert`、`POST /api/projects/:id/workitems`、`POST /api/discoveries/:id/approve-project|approve-task`、`POST /api/workitems/:id/accept` 等全部入口执行校验：
1. **目标（objective）**：非空、≥ 4 字、拒绝 `待定 / TBD / 未知 / 暂定` 等不确定占位词。
2. **责任人（ownerId）**：必须为组织内有效活跃成员 ID，严禁静默填默认责任人。
3. **开始时间（startDate）**：合法 `YYYY-MM-DD`，不硬编码日期。
4. **截止时间（dueDate）**：合法 `YYYY-MM-DD` 且满足 `startDate <= dueDate`。
5. **优先级（priority）**：严格限定 `P0 | P1 | P2 | P3`，严禁静默补默认优先级。
6. **交付标准（acceptanceCriteria）**：必须为可客观验收标准，禁止模糊占位词。
7. **关联项目（projectId）**：必须关联数据库内已存在的有效项目 ID。

信息不完整时，仅允许落入 `待确认` 暂存态，严禁绕过进入 `待开始 / 进行中 / 待验收 / 已完成`；前置 `blocks` 依赖未完成时禁止进入 `进行中`；`待验收 → 已完成` 需具备 `workitem:accept` 权限角色终审。

### 3.2 真正的 DAG 调度与受控 Agent 执行 Runtime
- **职责分离**：
  - **LLM（`taskSchedulingSkill.ts`）**：负责理解任务、生成 DAG 计划与失败后的动态重规划（未配置真实大模型密钥时严格返回 `503 LLM_NOT_CONFIGURED`，不伪造规划）。
  - **DAG 调度器（`dagScheduler.ts` + `dagConditionParser.ts`）**：
    - 校验拓扑合法性（拒绝环路、自环、缺失前置节点与重复 ID）。
    - 严格按 `prerequisites` 拓扑就绪关系调度，而非按数组顺序。
    - `serial` 节点单步串行、`parallel` 节点同批次真正 `Promise.all` 并发执行。
    - `conditional` 节点通过手写递归下降安全 AST 解析器（`dagConditionParser.ts`）求值，严禁 `eval()` / `new Function()`，自动拦截代码注入载荷并对未命中分支级联标记 `已跳过`。
    - 任一节点失败后，自动阻断下游依赖链（标记 `已阻断`）；动态重规划时保留所有已完成节点及其产物，不重复执行；总进度与节点实时状态严格一致。
  - **受控工具执行器（`toolExecutor.ts`）与 Runtime（`executionRuntime.ts`）**：
    - 仅允许白名单工具执行，强制拒绝 `shell / bash / exec / spawn / child_process / eval / raw_sql` 等任意命令工具。
    - 内置 5 个真实只读/受控 SQLite 工具适配器（`db.workitem.inspect`, `db.dependency.audit`, `db.signal.correlate`, `db.workitem.update_subtask`, `db.deliverable.generate`）以及 2 个外部连接器工具适配器（`connector.writeback`, `connector.notify`）。
    - 高风险工具强制挂起等待 `DEPT_LEAD / EXECUTIVE / INTEGRATION_ADMIN` 审批；未配置真实执行器或缺少外部系统凭据时，明确标记为 **`等待执行器`**，绝不伪造耗时、输出或成功状态。
    - 每次执行均落盘 `execution_step_invocations` 与真实 `evidence`，支持超时中止、暂停/恢复、失败重试、人工接管，以及服务重启后的 `recoverPersistedExecutions` 自动恢复。

### 3.3 智能责任人匹配算法
`server/skills/assigneeMatcher.ts` 对组织内活跃成员执行 5 维度 100 分量化计算：技能匹配（35 分）、职责岗位（20 分）、历史履约（15 分）、当前负载与可用工时（20 分）、部门与项目亲和度（10 分）。当最高分 `< 48`、显式所需技能零命中或候选人过载（`≥ 120%`）时，显式返回 `suitable: false`（`无合适人员`），拒绝随机派单。

### 3.4 7 类自动风险监控与主动工作发现
- **风险监控（`server/agents/riskMonitor.ts`）**：自动检测 7 类异常（延期、阻塞、前置依赖未完、执行失败、交付物缺失、验收退回、成员过载），支持防重、升级、重派、Agent 重试与人工接管；外部通知真实调用连接器并写入 `risk_notifications`——未配置凭据明确记录 `待配置连接器`，目标返回业务错误明确记录 `发送失败`，仅真实收到回执才记录 `发送成功`。
- **主动工作发现（`server/agents/workDiscoveryEngine.ts`）**：先从 SQLite 真实数据执行多源关联、重复问题聚类与依赖链图分析，再交由大模型综合并经过防编造门禁（剥离幻觉 ID、拒绝纯编造建议、构建真实 SQLite 证据链与反证提示），立项/转任务必须人工审批并通过严格七要素校验。

---

## 4. 企业集成、低代码流程与跨系统事务一致性

### 4.1 8 厂商连接器适配架构与诚实边界
`server/connectors/adapters/vendorAdapters.ts` 注册了 8 个企业连接器适配器（钉钉、飞书、企业微信、SAP S/4HANA、用友 YonBIP、金蝶云·苍穹、泛微 OA、腾讯会议），统一实现：
- 入站 Webhook 加密验签（生产环境强制开启，缺失密钥或签名错误直接 `401` 拒绝）；
- 外部业务主键保留与幂等防重；
- 出站 SSRF 防护与 `CONNECTOR_INTRANET_ALLOWLIST` 内网白名单（云元数据地址 `169.254.169.254` 无条件拦截）；
- 真实凭证检查：未配置对应环境变量时明确返回 `mode: 'external_env_required', delivered: false`，绝不伪造回写成功。

> **协议落地边界说明（禁止夸大）**：
> - 钉钉、飞书、企业微信、用友、腾讯会议采用标准 HTTP REST / Webhook JSON 通信，SAP 支持 OData / SOAP XML 信封；
> - 金蝶（标注 `JDBC`）与泛微 OA（标注 `非侵入式 UI 适配`）当前通过**认证 HTTP/JSON 网关接口**（`KINGDEE_API_URL`、`WEAVER_OA_URL`）收发报文，**尚未内置原生二进制 JDBC 数据库驱动直连或桌面级 RPA UI 自动化采集引擎**；
> - 全部 8 个连接器均已完成本地契约与模拟网关实测，对接真实企业生产租户属于**外部环境待验证**。

### 4.2 低代码可视化流程引擎
`server/connectors/connectorAndWorkflowEngine.ts` + `server/connectors/workflowValidator.ts` 实现：
- 8 类标准节点（`trigger`, `source`, `mapping`, `condition`, `approval`, `action`, `exception`, `target`）与显式有向边（`edges`：`default / true / false / on_error`），保存/发布前强制校验节点配置完整性与无环性；
- 真实条件分支路由、人工审批节点挂起与权限核验（`/api/workflow-runs/:runId/approve`）、发布/暂停/恢复生命周期；
- 当外部连接器返回 `delivered: false` 时，绝不将流程标记为 `成功`；触发异常时执行真实业务补偿（如回滚 SQLite 中已创建的 Signal 并写 `transaction_journal`）。

### 4.3 跨系统事务一致性管理器
`server/connectors/mappingAndTransaction.ts` 实现：
- 执行前通过 SQLite 原子占位租约锁定 `idempotencyKey`，解决并发重复提交（`Promise.all` 与跨实例竞争）；
- 指数退避重试与强制上限（`MAX_ALLOWED_RETRIES`），中间状态持久化落盘；
- 真实补偿函数执行与结果核验（拒绝仅写一段文字就宣称回滚成功），补偿异常自动升级并支持受控人工核销（`/api/transactions/:id/reconcile-compensation`）；
- 跨系统一致性巡检（`/api/transactions/consistency-check`）自动识别僵尸锁、外部结果不一致、未核验回滚与补偿失败记录。

---

## 5. 四大管理看板与安全治理架构

### 5.1 四大真实数据管理看板
`server/analytics/analyticsService.ts` 提供 4 个独立服务端聚合接口（`/api/dashboards/personal`、`/api/dashboards/department`、`/api/dashboards/strategic`、`/api/dashboards/diagnostics`）：
- 所有指标实时由 SQLite 查询计算并返回透明计算公式（`formulas`）；
- 默认严格排除演示种子数据（`data_origin='demo'`），不拿演示数据冒充真实经营结果；仅非生产环境允许显式勾选演示预览，生产环境强制禁止；
- 严格执行角色与部门级数据隔离（如 `MEMBER` 仅看本人数据、`DEPT_LEAD` 仅看授权部门数据、`EXECUTIVE` 看企业全局）。

### 5.2 认证、RBAC 与只追加审计安全
- **认证加固（`server/security/auditAndRbac.ts`）**：废除无密码下拉登录，强制邮箱/账号 + 密码认证；采用每用户独立随机盐 + `scrypt` 哈希（自动透明迁移旧静态盐哈希）；连续 5 次密码错误自动锁定；Bearer Token 仅在服务端存 SHA-256 哈希、前端仅存内存，支持主动注销、绝对超时、空闲超时与改密全量吊销；生产环境彻底禁用演示账号并支持首次启动一次性高管强密码认领。
- **身份防冒充与跨部门隔离**：服务端严格只信任会话令牌绑定的真实身份，忽略任何客户端伪造的 `X-User-Id` / `X-Role` 请求头或 `body.actorId`；未认证返回 `401`，越权返回 `403` 并落盘审计日志。
- **只追加审计日志**：`audit_logs` 受数据库级 SQLite 触发器与 HTTP 路由双重保护（禁止 `UPDATE` / `DELETE`），按序写入 SHA-256 哈希链并支持完整性校验（`GET /api/audit-logs/integrity`）；普通开发数据库重置保留全部历史审计并追加重置记录；生产环境彻底禁止数据库重置（`403`）。

---

## 6. 模块化能力包裁剪架构（`HAFLOW_ENABLED_PACKS` / E9 智能审批 Lite 版）

### 6.1 架构升级背景
面向**泛微 OA E9** 等缺少原生 AI 能力的老系统客户（而非自带 AI 的 E10），客户通常不希望一次性部署全量任务中枢与所有连接器，而是希望以极简形态旁挂落地「智能审批 + 制度/合规依据」。为此，系统在单体内核之上引入 **Capability Packs（能力包）裁剪层**，做到「一套代码、同一份 SQLite Schema、按环境变量按需启停、后续可无损平滑扩容」。

### 6.2 能力包定义与预设档位（单一事实源：`src/utils/capabilities.ts`）

| 能力包 ID | 是否必选 | 包含模块与核心能力 |
| --- | --- | --- |
| `core` | 必选 | 认证与企微免登、RBAC/部门隔离、只追加审计、统一 LLM 网关、SQLite 热备、`organization`、`admincenter` |
| `pack-approval` | 可选 | 个人审批代理（预审归类 / 批量签批 / 规则编译）、泛微 OA E9 原生 RSA / paService 连接器、`approvalagent` |
| `pack-tasks` | 可选 | 七要素门禁工作台、会议收件箱、项目与任务、风险催办、AI 主动发现、经营报表（`dashboard`/`inbox`/`projects`/`workitems`/`risks`/`discovery`/`analytics`） |
| `pack-knowledge` | 可选 | 分类制度文档库、业务档案、合规审查与 DocStudio 起草（`knowledge`/`docstudio`） |
| `pack-agents` | 可选 | DAG 智能体执行中心、AI 专项排查、企业技能工厂、全量 8 大连接器与低代码工作流（`agents`/`goalagent`/`integrations`） |
| `pack-aibase` | 可选 | 通用企业 AI 底座 M1–M4（统一 AI/MCP 网关、Python 沙箱、语义层、BBox 混合检索、C/S 试点、多租户与老系统 DOM 适配器） |

常用 `HAFLOW_ENABLED_PACKS` 预设：
- 留空 / `full` / `all`：**全量企业版**（默认，100% 向后兼容）
- `e9-lite`（别名 `e9_lite` / `lite`）：**E9 智能审批 Lite 版**（`core,pack-approval,pack-knowledge`，默认落地页 `approvalagent`）
- `approval-only`：**极简审批版**（`core,pack-approval`）
- `knowledge-only`：**知识与文书版**（`core,pack-knowledge`）
- 逗号分隔自定义组合：例如 `core,pack-approval,pack-aibase`（`profileId: 'custom'`）

> **安全 Fail-Closed 约束**：任何未识别的 token 均被安全忽略并如实回显于 `unknownTokens`，绝不静默解锁全量能力包。

### 6.3 服务端与前端双端裁剪机制
1. **服务端门禁（`server/app.ts`）**：
   - `createHAFlowApp({ enabledPacks })` 读取并解析 `HAFLOW_ENABLED_PACKS`，在启动阶段跳过禁用域路由器挂载。
   - `/api` 入口统一挂载能力包门禁中间件：访问禁用能力包接口一律返回 HTTP `404` `{ error, code: 'CAPABILITY_PACK_DISABLED', pack, enabledPacks }`；`GET /.well-known/webmcp.json` 随 `pack-aibase` 受控。
   - 新增公开只读元数据接口 **`GET /api/system/capabilities`**，并在 `GET /api/health` 与 `GET /api/bootstrap` 返回当前能力摘要；`/api/bootstrap` 同时将禁用域集合置空，且在仅开启 `pack-approval`（未开启 `pack-agents`）时将 `sources` 过滤至泛微 OA。
2. **前端动态裁剪（零无效菜单、零 404 预加载）**：
   - `src/store/useAppStore.ts`：启动与刷新时探测 `/system/capabilities` 与 `/bootstrap`，将 `capabilities` 写入全局状态；`navigate()` 与 `setWorkspaceMode()` 自动拦截并重定向禁用模块至 `defaultModule`。
   - `src/App.tsx`：KeepAlive 槽位与 URL `?module=` 参数仅挂载已启用模块。
   - `src/components/layout/AppShell.tsx`：动态过滤 `NAV_GROUPS` / `EXECUTIVE_NAV_GROUPS`（空组自动隐藏）、隐藏无权/禁用的面包屑与「新建任务」按钮，并在 Lite 模式下于 Logo 旁显示紧凑 `Lite` 徽标。
   - `src/utils/modulePreload.ts`：`preloadAllModuleChunks`、`preloadCoreWorkspaceModules` 与 `preloadModule` 按 `enabledPacks` 跳过禁用 chunk 与 API 预加载，避免首屏触发 404。
   - `src/components/modules/SystemAdminConsoleView.tsx`：按能力包裁剪一级域与 AI/集成二级页签，跳过禁用接口请求，并在「平台总览」新增「当前运行能力包与部署模式」状态卡片。

### 6.4 极简部署与演进路线
- **阶段 1（已完成）**：落地 `HAFLOW_ENABLED_PACKS`、`GET /api/system/capabilities`、服务端/前端双端裁剪与单容器部署包 `deploy/e9-lite/`（验证测试见 `tests/capability_packs.test.ts`）。
  - 开发启动：`HAFLOW_ENABLED_PACKS=e9-lite npm run dev`
  - 生产容器：`cd deploy/e9-lite && docker compose up -d --build`
- **阶段 2（已完成）**：落地去壳轻路由 `/embed/approval-card`（`src/components/embed/EmbedApprovalCardView.tsx`）、外部单据预审接口 `POST /api/approval-agent/embed-pre-review`、嵌入来源白名单策略 `server/security/embedPolicy.ts`（仅对 `/embed` 与 `/embed/*` 下发 `Content-Security-Policy: frame-ancestors ...`）、泛微 E9 `Ecode` 挂载模板 `deploy/e9-lite/e9-ecode-snippet.js` 与联调宿主页 `deploy/e9-lite/e9-mock-host.html`（验证测试见 `tests/embed_approval_card.test.ts`）。
- **阶段 3（已完成）**：落地一次性短期嵌入免登票据服务 `server/security/embedTicketService.ts`（`POST /api/auth/embed-ticket` 与 `POST /api/auth/embed-exchange`，SHA-256 摘要索引、60 秒有效、单次原子核销、`targetOrigin` 与 `purpose` 绑定、`Cache-Control: no-store`、审计日志不泄露明文），升级 `/embed/approval-card` 支持 `?ticket=`（立即从地址栏剥离）与 `haflow:auth-ticket` 免登换票，并将浏览器伴生插件 `extensions/haflow-bs-copilot/` 升级至 `v1.5.0`（默认「智能审批副驾」Tab、一键提取当前页、原位预审与跨帧安全意见回填，保留全部 M4 脱水与 HITL 能力）。

