---
title: 常见变更路径
category: dev
tags: [change-paths, checklist, agent-guide]
updated: 2026-12-09
---

# 常见变更路径（Common Change Paths）

给未来 Coding Agent 的清单：改这些需求时通常要动哪些地方、守哪些门禁。每条完成后按 `AGENTS.md`/`RULES.md` 串行跑 `lint → build → test`。

## 1. 新增/修改工作事项状态或状态流转
1. `src/types/domain.ts#WorkItemStatus`
2. `server/agents/executionRuntime.ts#VALID_TRANSITIONS`（白名单矩阵）
3. `server/skills/sevenElements.ts#FORMAL_EXECUTION_STATUSES`（决定七要素门禁覆盖范围）
4. 前端状态标签与视图；测试：`tests/strict_seven_elements.test.ts`、`tests/e2e_scenarios.test.ts`

## 2. 新增会创建 WorkItem/Project 的入口（API / Skill / 审查整改 / 智能体提案）
1. **必须**显式调用 `server/skills/sevenElements.ts#validateSevenElements`（项目走 `validateProjectCreationInput`）——仓库红线
2. 缺项仅可暂存 `待确认`/草稿，严禁静默补默认值
3. 叠加 `requirePermission` + 对象级范围校验 + 写审计 `security.recordAudit`
4. 测试：`tests/strict_seven_elements.test.ts`、`tests/rbac_isolation.test.ts`

## 3. 新增 DAG 工具或企业内置/自定义技能
- **DAG 底层工具**：`server/agents/toolExecutor.ts#registerBuiltInAdapters`，设定 `riskLevel` 与 `requiredPermissions`，同步 `server/skills/taskSchedulingSkill.ts#DEFAULT_WHITELIST_TOOLS_PROMPT`，跑 `tests/agent_execution_runtime.test.ts`。
- **企业技能与治理**：内置技能在 `server/agents/enterpriseSkills.ts#ENTERPRISE_SKILLS_CATALOG`（并通过 `registerOntoToolExecutor` 同步注册进执行引擎）；自定义技能模式在 `server/platform/platformAdminService.ts#VALID_SKILL_EXECUTION_MODES`；务必保持 `evaluateSkillPolicy`（急停/角色白名单）与 OBO 密级封顶生效；跑 `tests/goal_agent.test.ts`、`tests/platform_admin_foundation.test.ts`。

## 4. 修改企业知识库或合规审查 / 文书起草
1. 知识库枚举与切块/检索：`server/knowledge/knowledgeService.ts` + `server/routes/knowledgeRoutes.ts`（同步检查 `confidentialityLevel` 防越级、外协隔离与 OBO 封顶）
2. 下游联动：`server/docstudio/docStudioService.ts`（规则命中 `hit_count`、制度桶抽取、槽位预填）与 `server/agents/enterpriseSkills.ts`（技能绑定字段）
3. 前端字段契约：`src/components/modules/KnowledgeHubView.tsx`、`DocStudioView.tsx`
4. 测试：`tests/knowledge_hub.test.ts`、`tests/doc_studio.test.ts`、`tests/enterprise_rbac_phase3_p2.test.ts`

## 5. 修改个人审批代理规则或批量签批
1. 规则条件/分层：`server/agents/personalApprovalAgent.ts` + `server/agents/approvalProcessCatalog.ts`
2. 必须保留个人归属隔离（越权 403 + `denyWithAudit`）、`batchDecide` 逐项重检真实权限与七要素、以及 `discovery/standalone` 禁止盲批红线
3. 测试：`tests/personal_approval_agent.test.ts`

## 6. 修改条件表达式语法（双解析器并存）
- DAG 执行条件 → `server/agents/dagConditionParser.ts`（手写递归下降 AST）+ `tests/dag_scheduler.test.ts`
- 低代码工作流条件 → `server/connectors/workflowValidator.ts#evaluateConditionConfig`（10 运算符 switch）+ `tests/workflows.test.ts`
- 严禁引入 `eval` / `new Function`（红线 RULES.md 3.4）。

## 7. 新增数据库迁移
1. 新增 `db/migrations/<下个序号>_<名称>.sql`（当前最新 `026`），依赖 `schema_migrations` 幂等记账
2. 若新增核心环境变量 → 同步 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`（三文件被测试强锁定）
3. 若新增写库方法 → 确认是否递增 `db.mutationVersion` / `db.rbacVersion` 以触发 `HotReadResponseCache` 自动失效
4. 若新增种子演示数据 → 打标 `data_origin='seed_demo'`，防止污染真实看板
5. 测试：`tests/database_and_deployment.test.ts`、`tests/performance_and_cache_consistency.test.ts`

## 8. 新增厂商连接器、原生协议或连接器动作模板
1. 适配器在 `server/connectors/adapters/vendorAdapters.ts`；原生专用客户端（如 `weaverOaService.ts`、`tencentMeetingService.ts`）须复用 `evaluateOutboundUrlPolicy` 防 SSRF
2. 零代码动作模板在 `server/platform/connectorActionService.ts`（`write_action` 强制人审，缺凭据 Fail-Closed `external_env_required`）
3. 同步三文件环境变量清单；测试：`tests/connectors.test.ts`、`tests/weaver_oa_real_integration.test.ts`、`tests/tencent_meeting_real_integration.test.ts`、`tests/platform_admin_foundation.test.ts`

## 9. 修改风险巡检/通知或跨系统审批流
- 风险：`server/agents/riskMonitor.ts#scanAndFollowUp / dispatchRiskNotification / executeRiskAction`（保持通知三态与 60 分钟防重），跑 `tests/risk_monitor.test.ts`。
- 审批：四类 `approvals` 分别在 `executionRuntime.ts#approveHighRiskStep`、`integrationAndAnalyticsRoutes.ts`（发现/工作流）、`server/app.ts`（验收）及 `personalApprovalAgent.ts#batchDecide` 触发，改动需同步核对 4 处。

## 10. 修改认证、企微 OAuth、企业级 RBAC 或 OBO/SoD/JIT
1. 核心鉴权与判定：`server/security/auditAndRbac.ts`（`ALL_PERMISSION_ACTIONS`、`resolveEffectiveDataAccess`、`evaluateSodConflicts`、`resolveAgentOboBoundaryForAgentId`、各类 `canRead*/canManage*`）
2. 治理路由：`server/routes/rbacGovernanceRoutes.ts`（子管理员/ACL/ABAC/双人复核/季度复核/SoD/JIT）
3. 修改任何 RBAC 持久化后确保递增 `db.rbacVersion`（失效热读缓存）
4. 测试：`tests/auth_security.test.ts`、`tests/rbac_isolation.test.ts`、`tests/enterprise_rbac_phase1.test.ts` ~ `tests/enterprise_rbac_phase3_p2.test.ts`

## 11. 修改前端模块、菜单模式或缓存刷新
1. 导航枚举与双模式菜单：`src/types/domain.ts#NavModule`、`src/components/layout/AppShell.tsx`、`src/App.tsx`（`KeepAliveModuleSlot`）、`src/utils/modulePreload.ts`
2. 请求与缓存：`src/services/apiClient.ts`（Token 仅存内存；强制刷新按钮传 `skipCache: true`）
3. 全局投影：`src/store/useAppStore.ts#refreshBootstrap` + 服务端 `filterBootstrapForAuth`
4. 测试：`tests/frontend_auth_401.test.ts`、`tests/performance_and_cache_consistency.test.ts`、`npm run test:browser`

Evidence:
- 上述各路径均指向当前仓库真实模块与测试文件（逐项详见对应业务域 Wiki 页）。

相关页面：[[testing]]、[[gotchas]]、[[architecture]]、[[api-surface]]
