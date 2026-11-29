# HAFlow AI 任务中枢 — 需求实现追踪矩阵 (RTM)

> **文档核对基准**：与当前仓库实际代码、`/db/migrations/*.sql` 迁移及 `npm test`（`tests/*.test.ts`）全量实测通过结果严格同步。  
> **状态分类定义（严格遵守）**：
> - **`已完成`**：前后端与持久化代码完整落地，且已有真实执行的自动化测试验证通过（必须同时给出代码证据与测试证据）。
> - **`已完成（外部环境待验证）`**：服务端架构、协议/SDK 接入、安全校验、失败降级（Fail-Closed，绝不伪造成功）及本地契约/沙箱自动化测试均已完成，但**最终真实生产联调依赖外部真实企业凭据/密钥或外部系统租户**，需在外部环境注入凭据后完成实网验证。
> - **`部分完成`**：核心主链路或框架已实现并通过测试，但部分高级子能力受限于技术边界尚未原生落地（下表已如实列出未实现边界，严禁将 HTTP 网关或 Web 模拟冒充为原生生产能力）。
> - **`未完成`**：尚未实现。

---

## 一、全量需求实现与验收追踪矩阵

| 需求编号 | 需求模块 | 核心需求描述 | 实现状态 | 外部凭据标记 | 代码证据（实际文件路径） | 自动化测试证据（实际执行通过） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| REQ-001 | 四层全栈架构与服务端化 | Node.js 22 + Express + 内置 `node:sqlite` + React 19 四层架构，全面替代浏览器 `localStorage` 伪状态 | **已完成** | — | `server.ts`, `server/runtimeEntry.ts`, `server/app.ts`, `server/routes/integrationAndAnalyticsRoutes.ts`, `src/services/apiClient.ts`, `src/store/useAppStore.ts` | `tests/e2e_scenarios.test.ts` (Scenario 1~7), `tests/database_and_deployment.test.ts` (Test 6) |
| REQ-002 | SQLite 持久化、迁移与热备恢复 | WAL / `foreign_keys=ON` / `synchronous=FULL`、`/db/migrations/*.sql` 幂等 SQL 迁移（含 `012` 治理规则与非敏感扩展配置持久化）、重启持久化、`VACUUM INTO` 在线热备份（SHA-256 校验）与灾难恢复 | **已完成** | — | `server/db/database.ts`, `db/migrations/*.sql`, `scripts/db-backup.ts`, `scripts/db-restore.ts` | `tests/database_and_deployment.test.ts` (Test 1, 2, 3, 6), `tests/e2e_scenarios.test.ts` (Scenario 7), `tests/p2_persistence_and_search.test.ts` (Test 1, 2, 4) |
| REQ-003 | 密码认证、会话安全与防身份冒充 | 独立随机盐 `scrypt` 哈希、旧哈希透明迁移、5 次失败锁定、Token 吊销/绝对与空闲超时、生产禁用演示账号与一次性高管认领、拦截伪造 `X-User-Id`/`X-Role`/`actorId` | **已完成** | — | `server/security/auditAndRbac.ts`, `server/security/runtimeConfig.ts`, `db/migrations/006_auth_hardening.sql`, `src/components/auth/LoginView.tsx` | `tests/auth_security.test.ts` (Test 1~7) |
| REQ-004 | 服务端 RBAC 与跨部门数据隔离 | `EXECUTIVE` / `DEPT_LEAD` / `INTEGRATION_ADMIN` / `MEMBER` 强制中间件校验，跨部门读/写/执行控制/集成/审计/全局混合检索严格隔离并返回 `403` 并留痕 | **已完成** | — | `server/security/auditAndRbac.ts`, `server/search/hybridSearch.ts`, `server/app.ts`, `server/routes/integrationAndAnalyticsRoutes.ts` | `tests/rbac_isolation.test.ts` (Test 1~7), `tests/e2e_scenarios.test.ts` (Scenario 6), `tests/dashboards_and_metrics.test.ts` (Test 3), `tests/p2_persistence_and_search.test.ts` (Test 1~4) |
| REQ-005 | 只追加审计日志与重置保护 | 数据库触发器 + HTTP 层双重拦截 `UPDATE`/`DELETE`、`audit_logs` 哈希链在线核验与防公式注入 CSV/JSON 导出、开发重置保留全量审计历史、生产环境禁止重置（`403`）、关键操作全量记账 | **已完成** | — | `db/migrations/007_audit_security_append_only.sql`, `server/db/database.ts`, `server/security/auditAndRbac.ts`, `server/app.ts`, `src/utils/exportData.ts` | `tests/audit_security.test.ts` (4/4), `tests/database_and_deployment.test.ts` (Test 2), `tests/p2_persistence_and_search.test.ts` (Test 1, 5) |
| REQ-006 | 严格任务七要素与全入口门禁 | 目标/责任人/开始时间/截止时间/优先级/交付标准/关联项目统一校验，拦截缺失、不确定占位词与日期倒置，禁止静默补齐，不完整仅可暂存 `待确认` | **已完成** | — | `server/skills/sevenElements.ts`, `server/app.ts`, `server/routes/integrationAndAnalyticsRoutes.ts`, `src/components/shared/CreateWorkItemModal.tsx`, `src/components/modules/InboxView.tsx` | `tests/unit.test.ts` (Strict Seven Elements 4/4), `tests/strict_seven_elements.test.ts` (Test 1~5), `tests/e2e_scenarios.test.ts` (Scenario 1) |
| REQ-007 | 真实大模型客户端与防伪造降级 | 集成 `@google/genai`（默认 `gemini-4-hydrogen`）并支持 `LLM_PROVIDER=openai_compatible` 私有网关切换；未配置密钥时严格返回 `503 LLM_NOT_CONFIGURED`，严禁伪造 AI 结果 | **已完成** | **外部环境待验证**（实网模型推理需配置 `GEMINI_API_KEY` 或 `LLM_BASE_URL`） | `server/llm/llmClient.ts`, `server/skills/fieldCollectionSkill.ts`, `server/skills/taskSchedulingSkill.ts`, `server/agents/workDiscoveryEngine.ts` | `tests/e2e_scenarios.test.ts` (Scenario 7 fail-closed 503), `tests/work_discovery.test.ts` (Test 4 fail-closed 503) |
| REQ-008 | 现场信息采集 Skill 与多任务抽取 | 会议纪要文件上传/转写文本接入、人工录入、多任务结构化抽取、查重关联、原始外部 ID 保留与证据归档 | **已完成** | **外部环境待验证**（LLM 在线抽取需模型密钥；腾讯会议云端回调需腾讯会议凭据） | `server/skills/fieldCollectionSkill.ts`, `server/app.ts`, `src/components/modules/InboxView.tsx` | `tests/e2e_scenarios.test.ts` (Scenario 1), `tests/strict_seven_elements.test.ts` (Test 3) |
| REQ-009 | 智能责任人匹配算法 | 5 维度 100 分量化模型（技能/岗位/历史履约/负载与工时/部门项目亲和度），不满足技能或过载时显式返回 `suitable=false`（无合适人员），拒绝随机派单 | **已完成** | — | `server/skills/assigneeMatcher.ts`, `server/app.ts`, `server/routes/integrationAndAnalyticsRoutes.ts` | `tests/unit.test.ts` (Smart Assignee Matching 2/2), `tests/e2e_scenarios.test.ts` (Scenario 2) |
| REQ-010 | 真正 DAG 调度引擎与安全条件分支 | 拓扑环路校验、`prerequisites` 依赖调度、`serial` 串行、`parallel` 真并发、`conditional` 无 `eval` 安全 AST 解析与注入拦截、失败下游阻断（`已阻断`）、重规划保留已完成节点、进度与状态严格一致 | **已完成** | — | `server/agents/dagScheduler.ts`, `server/agents/dagConditionParser.ts`, `server/skills/taskSchedulingSkill.ts` | `tests/dag_scheduler.test.ts` (Test 1~4), `tests/e2e_scenarios.test.ts` (Scenario 2, 3) |
| REQ-011 | 真正 Agent 自主执行 Runtime 与受控工具白名单 | 白名单工具适配器执行真实操作、禁任意 Shell/CLI 命令、高风险步骤审批拦截、未配置执行器明确标记 `等待执行器`（不伪造成功）、超时/暂停/恢复/重试/重规划/人工接管、落盘调用证据与服务重启恢复 | **已完成** | **外部环境待验证**（内置 5 个 SQLite 工具已本地实测通过；`connector.writeback` / `connector.notify` 实网调用依赖外部系统凭据） | `server/agents/executionRuntime.ts`, `server/agents/toolExecutor.ts`, `db/migrations/008_execution_runtime_persistence.sql`, `src/components/modules/AgentsView.tsx` | `tests/agent_execution_runtime.test.ts` (Test 1~6), `tests/e2e_scenarios.test.ts` (Scenario 2, 3) |
| REQ-012 | 7 类自动风险监控与真实通知闭环 | 自动扫描 7 类异常（延期/阻塞/前置依赖/执行失败/交付物缺失/验收退回/成员过载）、防重与升级、催办真实调用连接器并诚实区分 `待配置连接器`/`发送失败`/`发送成功`、重派/重试/人工接管与 RBAC 保护 | **已完成** | **外部环境待验证**（真实钉钉/飞书/企微群消息推送需真实外部凭据；本地 HTTP 网关实测已通过） | `server/agents/riskMonitor.ts`, `db/migrations/004_risk_notifications.sql`, `server/routes/integrationAndAnalyticsRoutes.ts`, `src/components/modules/RisksView.tsx` | `tests/risk_monitor.test.ts` (Test 1~4), `tests/e2e_scenarios.test.ts` (Scenario 3) |
| REQ-013 | AI 主动工作发现与反证治理 | 基于真实 SQLite 数据执行多源关联、重复问题与依赖链分析；大模型综合后经防编造门禁（剥离幻觉 ID、拒绝纯编造、构建真实证据链与反证提示）；立项/转任务必须人工审批且受七要素约束 | **已完成** | **外部环境待验证**（在线 LLM 综合需真实模型密钥；图分析、防编造门禁与审批落库已实测） | `server/agents/workDiscoveryEngine.ts`, `db/migrations/005_discovery_evidence_chain.sql`, `server/routes/integrationAndAnalyticsRoutes.ts`, `src/components/modules/DiscoveryView.tsx` | `tests/work_discovery.test.ts` (Test 1~4) |
| REQ-014 | 8 大企业连接器适配与多协议接入 | 已实现钉钉/飞书/企微/SAP/用友/金蝶/泛微 OA/腾讯会议 8 适配器：入站加密验签、外键保留幂等去重、出站 SSRF 与内网白名单、JSON/SAP SOAP XML 协议报文、缺凭据诚实报错不伪造；**边界**：金蝶与泛微 OA 当前走认证 HTTP 网关，未内置原生二进制 JDBC 驱动直连与桌面 RPA 非侵入式 UI 自动化采集 | **部分完成** | **外部环境待验证**（全部 8 外部系统真实租户联调需真实企业凭据与网络可达环境） | `server/connectors/adapters/types.ts`, `server/connectors/adapters/vendorAdapters.ts`, `server/connectors/urlPolicy.ts`, `server/connectors/connectorAndWorkflowEngine.ts`, `src/components/modules/IntegrationsView.tsx` | `tests/connectors.test.ts` (5/5), `tests/e2e_scenarios.test.ts` (Scenario 4) |
| REQ-015 | 数据映射与转换引擎 | 嵌套路径提取、类型转换（date/number/array/boolean）、默认值、必填校验、枚举映射与在线映射测试台 | **已完成** | — | `server/connectors/mappingAndTransaction.ts`, `server/routes/integrationAndAnalyticsRoutes.ts`, `src/components/modules/IntegrationsView.tsx` | `tests/unit.test.ts` (Data Mapping 2/2) |
| REQ-016 | 低代码可视化流程编排引擎 | 8 类标准节点（`trigger`/`source`/`mapping`/`condition`/`approval`/`action`/`exception`/`target`）与显式 `edges`、成环与配置校验、真实条件分支、审批挂起与 RBAC 决策、发布/暂停/恢复、外部未投递不标成功、真实业务补偿回滚 | **已完成** | **外部环境待验证**（流程中连接真实企业外部写入节点需真实租户凭据） | `server/connectors/connectorAndWorkflowEngine.ts`, `server/connectors/workflowValidator.ts`, `db/migrations/002_workflows_and_transactions.sql`, `003_workflow_edges_and_approvals.sql`, `src/components/modules/IntegrationsView.tsx` | `tests/workflows.test.ts` (Test 1~6), `tests/unit.test.ts` (Canonical Workflow Validation 2/2), `tests/e2e_scenarios.test.ts` (Scenario 4) |
| REQ-017 | 跨系统事务一致性与真实补偿 | 执行前 SQLite 原子占位租约防并发重复、指数退避与重试上限、状态持久化、真实核验补偿（拒绝仅写文字宣称回滚）、补偿失败升级与人工核销、全库一致性巡检 | **已完成** | **外部环境待验证**（对接真实外部系统的分布式补偿回写需真实外部系统凭据） | `server/connectors/mappingAndTransaction.ts`, `db/migrations/009_transaction_consistency.sql`, `server/routes/integrationAndAnalyticsRoutes.ts` | `tests/transaction_consistency.test.ts` (6/6), `tests/unit.test.ts` (Transaction Idempotency & Compensation 2/2) |
| REQ-018 | 四大管理看板与 AI 个人价值台账 | 员工个人看板、部门管理看板、企业战略看板（含战略偏离任务）、组织价值诊断看板；全部指标实时取自 SQLite、公式公开透明、严格 RBAC 隔离、默认隔离演示数据且生产禁用演示预览，支持溯源口径 CSV/JSON 报表导出 | **已完成** | **外部环境待验证**（AI 个人周期工作总结在线生成依赖真实模型密钥） | `server/analytics/analyticsService.ts`, `db/migrations/010_dashboard_data_provenance.sql`, `src/components/modules/DashboardView.tsx`, `src/components/modules/AnalyticsView.tsx`, `src/utils/exportData.ts` | `tests/dashboards_and_metrics.test.ts` (Test 1~4), `tests/e2e_scenarios.test.ts` (Scenario 5), `tests/p2_persistence_and_search.test.ts` (Test 5) |
| REQ-019 | 多端响应与工业 PDA 现场适配 | 已实现 Web 端 PC / 移动端 / 工业 PDA 高对比现场终端（异常快报、开工/阻塞/完工提验、评论、个人看板、RBAC/七要素约束、实时 SQLite 同步）；**边界**：未实现原生 iOS/Android App 或 PDA 硬件扫码头/NFC SDK | **部分完成** | — | `src/components/layout/AppShell.tsx`, `src/components/modules/DashboardView.tsx`, `src/components/modules/WorkItemsView.tsx` | `tests/mobile_and_pda.test.ts` (Test 1~4) |
| REQ-020 | 自动化测试与 GitHub Actions CI | `tests/*.test.ts` 全量自动化测试覆盖（含 P2 持久化、RBAC 混合检索、项目编辑与安全导出套件），配置 Node.js 22 CI（`npm ci` / `npm run lint` / `npm run build` / `npm test`） | **已完成** | — | `.github/workflows/ci.yml`, `package.json`, `package-lock.json`, `tests/*.test.ts` | `npm run lint`、`npm run build`、`npm test`（全量实测通过） |
| REQ-021 | 生产部署运维与文档同步 | 统一 `.env.example` / `README.md` / `docs/DEPLOYMENT.md` 环境变量名、生产强校验启动脚本、`/api/health/live|ready` 探针、优雅停机与 5 份同步文档 | **已完成** | — | `server.ts`, `server/security/runtimeConfig.ts`, `.env.example`, `README.md`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/USER_GUIDE.md`, `docs/REQUIREMENTS_MATRIX.md` | `tests/database_and_deployment.test.ts` (Test 4, 5, 6, 7) |
| REQ-022 | 企业级统一身份认证（企业微信 OAuth2 / OIDC / SAML / LDAP / 钉钉飞书免登） | 已打通真实企业微信 OAuth2 扫码登录（`GET /api/auth/wecom/url` → `open.work.weixin.qq.com` → `/api/auth/wecom/callback` 调 `qyapi.weixin.qq.com` 验签 → 一次性 `exchangeCode` 换取服务端会话并留痕审计）；**边界**：钉钉/飞书免登、OIDC/SAML/LDAP 与 MFA 仍待外部 IdP 接入 | **部分完成** | **外部环境待验证**（企业微信真实扫码需配置 `WECOM_CORP_ID`、`WECOM_AGENT_ID`、`WECOM_AGENT_SECRET` 与回调域） | `server/security/wecomOAuth.ts`, `server/security/auditAndRbac.ts`, `server/app.ts`, `src/components/auth/LoginView.tsx` | `tests/wecom_oauth.test.ts` (Test 1~2) |

---

## 二、外部环境待验证清单（依赖真实企业凭据）

以下能力均已在代码中完成真实协议适配、加密校验、防伪造拦截与本地自动化测试，但**在未注入真实企业密钥/网络环境前不得宣称已在真实外部系统生产验证通过**：

1. **云端 / 私有化大模型在线推理**（`GEMINI_API_KEY` 或 `LLM_PROVIDER=openai_compatible` + `LLM_BASE_URL` + `LLM_API_KEY`）：
   - 影响功能：会议纪要多任务 AI 抽取、AI 主动工作发现综合、DAG 动态规划与失败重规划、AI 个人/部门/企业周期总结。
   - 当前保障：无密钥时全部严格返回 `503 LLM_NOT_CONFIGURED`，不伪造输出。
2. **企业微信 OAuth2 扫码登录与 8 大企业外部系统真实租户联调**：
   - 企业微信 OAuth2 登录（`WECOM_CORP_ID`, `WECOM_AGENT_ID`, `WECOM_AGENT_SECRET`）及钉钉（`DINGTALK_*`）、飞书（`FEISHU_*`）、企业微信消息（`WECOM_*`）、SAP S/4HANA（`SAP_*`）、用友 YonBIP（`YONYOU_*`）、金蝶云·苍穹（`KINGDEE_*`）、泛微 OA（`WEAVER_*`）、腾讯会议（`TENCENT_MEETING_*`）。
   - 当前保障：未配置凭据时企微 OAuth 返回 `503 WECOM_OAUTH_NOT_CONFIGURED`，连接器统一返回 `mode: 'external_env_required', delivered: false`；内网连接器出站受 `CONNECTOR_INTRANET_ALLOWLIST` 管控且无条件阻断云元数据地址；生产环境入站 Webhook 强制校验加密签名。
3. **自动风控真实 IM 群催办与 Agent 外部工具执行**：
   - 影响功能：`riskMonitor` 自动催办通知（`risk_notifications`）、`toolExecutor` 中的 `connector.writeback` / `connector.notify`。
   - 当前保障：未配置凭据时分别诚实标记为 `待配置连接器` 与 `等待执行器`，绝不伪造发送成功或执行成功。

---

## 三、明确未实现或仅部分实现的边界声明

为避免把模拟能力、HTTP 网关替代方案或 Web 响应式视图写成生产级原生能力，特此明确列出边界：
1. **原生 JDBC 数据库直连与桌面 RPA 非侵入式 UI 自动化**：金蝶与泛微 OA 适配器当前通过认证 HTTP/JSON 网关收发报文（`PARTIAL / 部分完成`），不包含原生 Java/JDBC 驱动直连，也不包含无头浏览器或桌面 RPA UI 控件录制执行引擎。
2. **原生移动端 / 工业 PDA 硬件能力**：当前移动端与工业 PDA 为响应式 Web 界面（`PARTIAL / 部分完成`），不包含原生 iOS/Android App 离线包或工业 PDA 物理扫码头/NFC 硬件驱动接入。
3. **企业 IdP 单点登录与多因子认证**：企业微信 OAuth2 扫码登录已打通真实协议链路；钉钉/飞书真实免登、OIDC / SAML / LDAP 与 MFA 尚未接入外部 IdP（`部分完成`）。
4. **多实例高可用集群数据库**：当前基于单机 `node:sqlite` + WAL 持久化与热备恢复，未引入 PostgreSQL 或分布式锁集群（符合当前阶段不引入额外基础设施的架构约束）。
