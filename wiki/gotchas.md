---
title: 真坑与易误解点
category: meta
tags: [gotchas, pitfalls, doc-drift]
updated: 2026-11-29
---

# 真坑与易误解点

这里只收**不读很多代码不会发现**、或**文档与代码口径不一致**的知识。仓库通用红线（并发跑 build/test、环境变量三文件锁定、审计只追加等 8 条）见根目录 `AGENTS.md` §4，此处不重复，只补充代码调查新发现的坑。

## 口径漂移类（文档 ≠ 代码，以代码为准）

1. **"7 类风险"是分组口径，不是代码事实**：`RiskType` 枚举 11 值，巡检实际检测 10 类；`长时间无进展` 有枚举无检测逻辑。改风险相关代码或文档时先对齐两套口径。详见 [[risk-monitoring]]。
   Evidence: `src/types/domain.ts#RiskType`、`server/agents/riskMonitor.ts#scanAndFollowUp`
2. **迁移数量写死在文档与测试名里**：`docs/ARCHITECTURE.md` 写"10 迁移"、`tests/database_and_deployment.test.ts` 用例名写 "all 10 migrations"，但断言实际动态读取迁移目录（`migrationFiles.length`），目前已 11 个迁移。新增迁移不会破坏测试，但会继续扩大文案漂移。
   Evidence: `tests/database_and_deployment.test.ts`（用例名 "all 10 migrations" vs 断言 `migrationFiles.length` 动态读取）
3. **AGENTS.md 说"后端核心目录 server/skills/（业务 Skill，非 Agent 提示词技能）"**——容易误读：`server/skills/` 里的 `TaskSchedulingSkill` 等确实是"调用 LLM 的业务技能"，而 `.agents/skills/` 是给 Coding Agent 用的操作手册，两者完全不同层面。
   Evidence: `server/skills/taskSchedulingSkill.ts` vs `.agents/skills/*/SKILL.md`

## 状态与恢复类

4. **`已人工接管` 是执行终态但不进恢复集合**：`recoverPersistedExecutions` 只恢复 `执行中/已暂停/待审批/等待执行器`；被接管的执行重启后不会被唤醒，这是有意设计（人工接管即人工终结），但排障时容易误判为"丢了状态"。
   Evidence: `server/agents/executionRuntime.ts#recoverPersistedExecutions`（activeStatuses）
5. **重试与重规划都递增 retryCount**：`replanExecution` 内部 `retryCount + 1` 且 `replanCount + 1`，两个计数语义不同（重试次数含重规划触发）。
   Evidence: `server/agents/executionRuntime.ts#replanExecution`
6. **LLM 生成的禁用工具名被"故意保留"**：计划里填了 `shell` 等禁用名不会被清洗掉，而是原样传给 Runtime 显式拦截并写审计——这是留痕设计，不是漏洞；但读代码时容易以为漏了过滤。
   Evidence: `server/skills/taskSchedulingSkill.ts#generateDynamicPlan`（resolvedTool 注释）、`server/agents/toolExecutor.ts#executeStepTool`（步骤 1 拦截）

## 数据与一致性类

7. **种子演示数据的 ID 集合硬编码在迁移 010 里**：`PRJ-101~104`、`WI-1001~1014` 等被回填为 `seed_demo`。若新增种子数据而忘记扩展该列表，新种子会以 `runtime_real` 身份混入看板（违反演示隔离红线）。新增种子必须同步迁移回填或让 seedBootstrap 正确打标。
   Evidence: `db/migrations/010_dashboard_data_provenance.sql`（UPDATE ... WHERE id IN (...)）
8. **WorkItem 大量业务数据在 JSON 列**（subtasks/comments/attachments/evidence_ids），没有独立表；做统计或关联查询时不能假设可以 JOIN。
   Evidence: `db/migrations/001_initial_schema.sql`（work_items 定义）
9. **信号转化历史存在信号侧**：`converted_work_item_id`、`linked_work_item_id`、`merged_into_signal_id` 等字段都在 `signals` 表上，任务表上只有 `source_signal_id` 单向引用。
   Evidence: `db/migrations/001_initial_schema.sql`（signals 表）
10. **SQLite WAL 失步有真实事故档案**：`data/corrupted-20261128/` 是被隔离的坏库现场，证实 AGENTS.md 真坑 8 不是理论风险。处置见 [[data-model]]。

## 测试与验证类

11. **验证语义主要写在测试里**：例如"只有 delivered=true 才能记发送成功"、"计划禁用工具必须被拦截并审计"、"并发下幂等键原子占位"等关键不变量首先由 `tests/risk_monitor.test.ts`、`agent_execution_runtime.test.ts`、`transaction_consistency.test.ts` 固化。改行为前先读对应测试。
   Evidence: `tests/` 目录（18 个测试文件，见 [[testing]]）

## 连接器与集成类

12. **连接器缺凭据返回 HTTP 200 而非 503**：README 的"能力边界声明"笼统写"未配置凭据时明确返回 503"，实际只有 LLM 未配置才是 503；连接器出站返回 **HTTP 200 + `delivered:false` + `mode:'external_env_required'`**。消费方判断成败必须看 payload 而非状态码。
    Evidence: `server/connectors/connectorAndWorkflowEngine.ts#dispatchOutbound`、`server/llm/llmClient.ts#LLMConfigurationError`
13. **金蝶 JDBC / 泛微 RPA 是协议标签**：实际出站全是认证 HTTP/JSON；`jdbc:` 目标直接返回 `external_env_required`。见 [[connectors-integrations]]。
    Evidence: `server/connectors/adapters/vendorAdapters.ts`
14. **webhook 是唯一无 requireAuth 的业务端点**，鉴权在 `ingestWebhook` 内部双通道（会话需 `connector:manage`，匿名强制 HMAC 验签）；验签依赖 `express.json` 的 `req.rawBody` 捕获——改 body 解析中间件会破坏验签。
    Evidence: `server/routes/integrationAndAnalyticsRoutes.ts`（webhook 路由段）、`server/app.ts#createHAFlowApp`（express.json verify）
15. **只有钉钉验签有 5 分钟防重放窗**，其余 7 家没有等价时间窗校验。
    Evidence: `server/connectors/adapters/vendorAdapters.ts`（各 verifyWebhookSignature）
16. **不存在 `webhook_events`/`integrations` 表**：入站事件实体是 `signals`，连接器轨迹滚动在 `sources.recent_sync_logs_json`（25 条）。
    Evidence: `db/migrations/*.sql`、`server/connectors/connectorAndWorkflowEngine.ts#recordConnectorRun`

## 认证与会话类

17. **防伪造身份头是"结构性忽略"**：服务端没有任何读取 `X-User-Id`/`X-Role`/`body.actorId` 的代码；安全性依赖"全部路由 requireAuth + actor 取 req.auth"的约定。新增路由直接信 body.actorId 会绕过它。
    Evidence: `server/security/auditAndRbac.ts#requireAuth`、`tests/auth_security.test.ts` 用例 7
18. **演示重置不清 sessions**：`resetToSeedData` 删除清单不含 `sessions`（重置后登录态保留）；且 `sessions`/`auth_login_attempts` 由 SecurityService 直连 SQL 操作，不经 database.ts 封装。
    Evidence: `server/db/database.ts#resetToSeedData`（删除表清单）、`server/security/auditAndRbac.ts#login/resolveSession`（直连 SQL）
19. **登录锁定按输入标识符计数**（含不存在的邮箱）：知道他人邮箱可触发其 15 分钟锁定窗口（潜在骚扰面）。
    Evidence: `server/security/auditAndRbac.ts`（attempt key `id:${normalizedId.toLowerCase()}`）
20. **两套弱密码黑名单不完全重合**：`KNOWN_WEAK_PASSWORDS`（登录拦截+改密校验）与 `WEAK_PRODUCTION_PASSWORDS`（仅 ADMIN_INITIAL_PASSWORD）交集不全，如 `admin@123` 能过前者过不了后者。
    Evidence: `server/security/auditAndRbac.ts#KNOWN_WEAK_PASSWORDS`、`server/security/runtimeConfig.ts#WEAK_PRODUCTION_PASSWORDS`
21. **种子生产判定有 APP_ENV 盲区**：`buildEnrichedUsers` 只认 `NODE_ENV=production`，不认 `APP_ENV`；只设 APP_ENV 时种子会带演示密码哈希（运行时登录仍会被兜底拦截）。
    Evidence: `server/db/seedBootstrap.ts#buildEnrichedUsers` vs `server/security/runtimeConfig.ts#isProductionMode`

## 数据写入类

22. **任务编号不再依赖现存行数；其他计数型编号和覆盖写入仍需留意**：人工建单、信号转单、发现转单和项目子任务用 `newWorkItemId()` 生成 `WI-` UUID，存量 ID 不变。部分证据仍按当前条数生成编号，勿把这种模式用于可删除实体。`upsertWorkItem` 是全行替换，必须传完整对象；证据和项目成员使用 `ON CONFLICT DO UPDATE`。
    Evidence: `server/db/workItemIdentity.ts`、`server/app.ts`（建单与证据创建）、`server/db/database.ts`（writer 层）、`tests/workitem_id_regression.test.ts`
23. **`deleteWorkItem` 是手工级联**：连带删 `task_dependencies` 与 `risk_alerts`，但不删 executions/evidence（孤儿执行记录残留）。
    Evidence: `server/db/database.ts#deleteWorkItem`
24. **审计哈希链序 = rowid 插入序**，展示按 timestamp DESC；007 之前遗留行无哈希、校验跳过（`chainedCount < totalCount` 是合法状态）。
    Evidence: `server/db/database.ts#verifyAuditLogIntegrity`
25. **迁移 runner 依赖 cwd**：从非仓库根目录启动会静默跳过全部迁移。
    Evidence: `server/db/database.ts#runMigrations`（`process.cwd()`）
26. **Webhook 严格验签判定只认 NODE_ENV**：`strictSignatureMode()` 仅检查 `CONNECTOR_STRICT_WEBHOOK_SIGNATURE==='true' || NODE_ENV==='production'`，不认 `APP_ENV`——与全局 `isProductionMode()`（双变量）语义不一致；只设 `APP_ENV=production` 时 webhook 不进入严格验签模式。
    Evidence: `server/connectors/adapters/vendorAdapters.ts#strictSignatureMode` vs `server/security/runtimeConfig.ts#isProductionMode`

## UNKNOWN（暂无法从代码确认）

- `长时间无进展` 风险类型为何保留枚举但未实现巡检（可能是规划中能力）。
- 原型面板（SSO 目录同步、语义搜索、ASR、PDA 扫码等）与后端的接通程度（commit 0e621eb 标注为 prototype UI，未逐一核对）。
- `analyticsService.ts` 内各指标公式细节（以 `metric_definitions` 表与源码为准，见 [[analytics-dashboards]]）。
