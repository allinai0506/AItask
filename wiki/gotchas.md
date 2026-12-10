---
title: 真坑与易误解点
category: meta
tags: [gotchas, pitfalls, doc-drift]
updated: 2026-12-09
---

# 真坑与易误解点

这里只收**不读很多代码不会发现**、或**文档与代码口径不一致**的知识。仓库通用红线（并发跑 build/test、环境变量三文件锁定、审计只追加等 8 条）见根目录 `AGENTS.md` §4，此处不重复，只补充代码调查核实的坑。

## 口径漂移类（文档 ≠ 代码，以代码为准）

1. **"7 类风险"是分组口径，不是代码事实**：`RiskType` 枚举 11 值，巡检实际检测 10 类；`长时间无进展` 有枚举无检测逻辑。改风险相关代码或文档时先对齐两套口径。详见 [[risk-monitoring]]。
   Evidence: `src/types/domain.ts#RiskType`、`server/agents/riskMonitor.ts#scanAndFollowUp`
2. **部分旧文档与测试标题写死早期迁移数**：部分旧文档/用例名仍写 "10 migrations"，但断言实际动态读取迁移目录，当前仓库已演进至 **26 个迁移（001~026）**。切勿按旧文档数字判断表结构。
   Evidence: `db/migrations/001`~`026_enterprise_rbac_phase3_p2.sql`、`tests/database_and_deployment.test.ts`
3. **两套“Skill”完全不同层面**：`server/skills/` 是调用 LLM/解析文档的业务代码服务；`server/agents/enterpriseSkills.ts` + `enterprise_custom_skills` 是供自主智能体调用的企业业务技能池；而 `.agents/skills/` 是给 Coding Agent 读的操作手册。
   Evidence: `server/skills/`、`server/agents/enterpriseSkills.ts`、`.agents/skills/*/SKILL.md`
4. **泛微 OA 已升级为原生 Ecology 9 RSA 协议客户端**：早期文档与 `AGENTS.md` 真坑 7 仍笼统表述"泛微当前为认证 HTTP 网关"，实际上除基础适配器外，迁移 021 + `WeaverOaService` 已实现官方 E9 RSA 握手（`regist` + `applytoken`、`RSA/ECB/PKCS1Padding`）与真实待办拉取，但仍属于非桌面 RPA 的 HTTP 协议集成且无企业凭据时严格 Fail-Closed。
   Evidence: `server/connectors/weaverOaService.ts#encryptWeaverRsa / buildAuthenticatedHeaders`、`tests/weaver_oa_real_integration.test.ts`

## 状态与恢复类

5. **`已人工接管` 是执行终态但不进恢复集合**：`recoverPersistedExecutions` 只恢复 `执行中/已暂停/待审批/等待执行器`；且恢复**只把中断步骤重置入队、不会自动推进**（服务端无执行推进定时器）。详见 [[agent-execution]]。
   Evidence: `server/agents/executionRuntime.ts#recoverPersistedExecutions`、`server/runtimeEntry.ts`
6. **重试与重规划都递增 `retryCount`**：`replanExecution` 内部同时递增 `retryCount` 与 `replanCount`，两项计数并非互斥。
   Evidence: `server/agents/executionRuntime.ts#replanExecution`
7. **LLM 生成的禁用工具名被"故意保留"**：计划里填了 `shell` 等禁用名不会被清洗掉，而是原样传给 Runtime 显式拦截并写审计——这是留痕设计，不是漏洞。
   Evidence: `server/skills/taskSchedulingSkill.ts#generateDynamicPlan`、`server/agents/toolExecutor.ts#executeStepTool`

## 数据、缓存与一致性类

8. **种子演示数据的 ID 集合硬编码在迁移 010 里**：新增种子若不显式打标 `data_origin='seed_demo'` 会以 `runtime_real` 混入真实看板（违反演示隔离红线）。
   Evidence: `db/migrations/010_dashboard_data_provenance.sql`、`server/db/seedBootstrap.ts`
9. **WorkItem 大量业务数据在 JSON 列**（subtasks/comments/attachments/evidence_ids），无独立子表；不能假设可直接 SQL JOIN。
   Evidence: `db/migrations/001_initial_schema.sql`
10. **信号转化历史存在信号侧**：`converted_work_item_id`、`linked_work_item_id`、`merged_into_signal_id` 都在 `signals` 表，任务表只有单向 `source_signal_id`。
    Evidence: `db/migrations/001_initial_schema.sql`
11. **SQLite WAL 失步有真实事故档案**：`data/corrupted-20261128/` 证实 `AGENTS.md` 真坑 8 不是理论风险；处置先备份隔离 `data/haflow.sqlite*` 再重启恢复。
    Evidence: `AGENTS.md` §4.8、`data/corrupted-20261128/`
12. **双层读缓存与强制刷新契约**：后端有 `HotReadResponseCache`（靠 `db.mutationVersion` / `db.rbacVersion` 失效），前端 `apiClient.ts` 有 60s GET TTL 缓存。新增写库方法若漏增 `mutationVersion`/`rbacVersion` 会导致热读返回陈旧数据；前端"刷新"按钮若未传 `skipCache: true` 会命中 60s 本地缓存看似无响应。
    Evidence: `server/http/responseCache.ts`、`src/services/apiClient.ts`、`tests/performance_and_cache_consistency.test.ts`
13. **任务 ID 已改为 UUID，勿再用行数推算编号**：手工建单、信号转单、发现转单和项目子任务均使用 `newWorkItemId()` 生成 `WI-` UUID，存量 ID 不变；`upsertWorkItem` 仍是全行替换，调用时必须传完整对象。
    Evidence: `server/db/workItemIdentity.ts`、`tests/workitem_id_regression.test.ts`
14. **`deleteWorkItem` 是手工级联**：连带删 `task_dependencies` 与 `risk_alerts`，但不删 `executions`/`evidence`（可能残留孤儿执行记录）。
    Evidence: `server/db/database.ts#deleteWorkItem`
15. **审计哈希链序 = rowid 插入序**：展示按 timestamp DESC；007 之前遗留行无哈希会被跳过（`chainedCount < totalCount` 合法）。
    Evidence: `server/db/database.ts#verifyAuditLogIntegrity`
16. **迁移 runner 依赖 `process.cwd()`**：从非仓库根目录启动会静默跳过全部迁移。
    Evidence: `server/db/database.ts`

## 连接器与集成类

17. **连接器缺凭据返回 HTTP 200 而非 503**：只有 LLM 未配置才是 503；连接器出站返回 **HTTP 200 + `delivered:false` + `mode:'external_env_required'`**。
    Evidence: `server/connectors/connectorAndWorkflowEngine.ts#dispatchOutbound`、`server/llm/llmClient.ts#LLMConfigurationError`
18. **代理安全错误码转换头**：当请求带 `X-HAFlow-Proxy-Safe-Errors: 1`（前端 `apiClient` 默认开启）时，后端把 403/502/503/504 改写为 **422** 并在 `X-HAFlow-Original-Status` 保留真实状态码。排查网络面板看到 422 时务必先看该响应头，不要误判为参数校验错。
    Evidence: `server/app.ts`（`api.use` 响应包装）、`src/services/apiClient.ts`
19. **Webhook 是唯一无 `requireAuth` 的业务端点**，且验签依赖 `express.json` 的 `req.rawBody`；**只有钉钉验签有 5 分钟防重放窗**；**严格验签模式只认 `NODE_ENV=production`，不认 `APP_ENV`**；入站无独立 webhook 表，落地为 `signals`。
    Evidence: `server/connectors/adapters/vendorAdapters.ts#strictSignatureMode / verifyWebhookSignature`、`server/app.ts`

## 认证、权限与智能体护栏类

20. **防伪造身份头是"结构性忽略"**：服务端无读取 `X-User-Id`/`X-Role`/`body.actorId` 的代码，安全性依赖新路由坚持使用 `req.auth`。
    Evidence: `server/security/auditAndRbac.ts#requireAuth`、`tests/auth_security.test.ts`
21. **演示重置不清 `sessions`**：`resetToSeedData` 保留会话（重置后不断登）；且 `sessions`/`auth_login_attempts` 由 `SecurityService` 直连 SQL 操作。
    Evidence: `server/db/database.ts#resetToSeedData`、`server/security/auditAndRbac.ts`
22. **登录锁定按输入标识符计数** + **两套弱密码黑名单不完全重合** + **种子生产判定 `buildEnrichedUsers` 只认 `NODE_ENV` 不认 `APP_ENV`**。
    Evidence: `server/security/auditAndRbac.ts#KNOWN_WEAK_PASSWORDS`、`server/security/runtimeConfig.ts#WEAK_PRODUCTION_PASSWORDS`、`server/db/seedBootstrap.ts#buildEnrichedUsers`
23. **前端与后端权限变更契约**：双人复核（Four-Eyes）在 `rbacGovernanceRoutes.ts` 严格拦截"自申自批"，JIT 提权硬拦截申请高管与三员治理角色；个人审批代理 `batchDecide` 硬拦截 `discovery`/`standalone` 盲批。
    Evidence: `server/routes/rbacGovernanceRoutes.ts`（`/rbac/change-requests/:id/review`、`/rbac/jit-requests`）、`server/agents/personalApprovalAgent.ts#batchDecide`
24. **Agent OBO 密级取交集而非并集**：调用高密级 Agent 不会帮低密级员工提权，反之高管调用低密级 Agent 也会受 Agent 自身 `max_confidentiality_level` 封顶（`callerClearance ∩ agentMaxConfidentiality`）。
    Evidence: `server/routes/goalAgentRoutes.ts`、`server/routes/knowledgeRoutes.ts#buildKnowledgeScope`、`tests/enterprise_rbac_phase3_p2.test.ts`
25. **验证语义主要固化在测试里**：当前 `tests/` 下共 43 个服务端测试文件 + `tests/browser/` Playwright 套件，修改行为前先读对应域测试。见 [[testing]]。
    Evidence: `tests/*.test.ts`、`tests/browser/business.spec.ts`

## UNKNOWN（当前仓库无法确认）

- `长时间无进展` 风险类型为何保留枚举但未实现巡检逻辑（可能为规划中能力）。
- `BridgeAndStoragePanel` 中的「校验索引」按钮目前仅弹出前端 toast，尚无法确认后续是否计划接入后端 FTS 重建端点。
