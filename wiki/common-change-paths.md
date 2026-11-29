---
title: 常见变更路径
category: dev
tags: [change-paths, checklist, agent-guide]
updated: 2026-11-29
---

# 常见变更路径（Common Change Paths）

给未来 Coding Agent 的清单：改这些需求时通常要动哪些地方、守哪些门禁。每条完成后按 `AGENTS.md`/`RULES.md` 串行跑 `lint → build → test`。

## 1. 新增/修改工作事项状态或状态流转

1. `src/types/domain.ts#WorkItemStatus`（枚举）
2. `server/agents/executionRuntime.ts#VALID_TRANSITIONS`（白名单矩阵——新状态必须接入）
3. `server/skills/sevenElements.ts#FORMAL_EXECUTION_STATUSES`（是否算"正式状态"，决定七要素门禁是否覆盖）
4. 前端展示 `src/components/shared/StatusLabels.tsx` 与相关视图
5. 测试：`tests/strict_seven_elements.test.ts`、`tests/e2e_scenarios.test.ts`

Evidence: `server/agents/executionRuntime.ts`、`src/types/domain.ts`

## 2. 新增会创建 WorkItem/Project 的入口（新 API、新 Skill、新导入器）

1. **必须**显式调用 `server/skills/sevenElements.ts#validateSevenElements`（项目走 `validateProjectCreationInput`）——这是仓库红线（AGENTS.md 真坑 6）
2. 缺项只能落 `待确认`/草稿，禁止补默认值
3. 路由加 `requirePermission` + 对象级 `canCreateWorkItemInScope` 等校验（见 [[api-surface]] 横切语义）
4. 写审计 `security.recordAudit`
5. 测试：`tests/strict_seven_elements.test.ts`、`tests/rbac_isolation.test.ts`

## 3. 新增 DAG 工具（工具白名单）

1. `server/agents/toolExecutor.ts#registerBuiltInAdapters` 或运行时 `registerAdapter`（注册器自带禁用名拦截）
2. 设定 `riskLevel`（`high` 会自动触发审批门禁）与 `requiredPermissions`
3. 如需 LLM 在计划中选用 → 同步 `server/skills/taskSchedulingSkill.ts#DEFAULT_WHITELIST_TOOLS_PROMPT`
4. 测试：`tests/agent_execution_runtime.test.ts` 用例 1/3/4

Evidence: `server/agents/toolExecutor.ts`、`server/skills/taskSchedulingSkill.ts`

## 4. 修改条件表达式语法

先确认改的是哪一个解析器（**双解析器并存**）：
- DAG 执行条件 → `server/agents/dagConditionParser.ts`（递归下降 AST；安全声明在文件头）+ `tests/dag_scheduler.test.ts`
- 低代码工作流条件 → `server/connectors/workflowValidator.ts#evaluateConditionConfig`（10 运算符）+ `tests/workflows.test.ts`
两者零 `eval` 红线同源（RULES.md 3.4），任何一侧引入动态执行都是红线违规。

## 5. 新增数据库迁移

1. 新文件 `db/migrations/<序号>_<名称>.sql`（字典序即执行序；幂等靠 `schema_migrations` 记账，**不要**假设 `IF NOT EXISTS` 已足够）
2. 若新增核心环境变量 → 同步 `.env.example`、`README.md`、`docs/DEPLOYMENT.md`（三文件被测试锁定，见 AGENTS.md 真坑 2）
3. 若新增种子数据 → 检查迁移 010 的 `seed_demo` 回填 ID 列表是否需要扩展（否则演示数据混入看板，见 [[gotchas]] #7）
4. 同步更新 `docs/ARCHITECTURE.md` 迁移表（注意现有文案写死"10 迁移"已漂移）
5. 测试：`tests/database_and_deployment.test.ts`

Evidence: `server/db/database.ts#runMigrations`、`db/migrations/010_dashboard_data_provenance.sql`

## 6. 新增厂商连接器或修改出站协议

1. `server/connectors/adapters/vendorAdapters.ts` 新适配器（checkCredentials/verifyWebhookSignature/buildOutboundRequest/parseOutboundResponse 五件套）
2. `server/connectors/adapters/types.ts` 接口约束
3. 环境变量三件套同步（`.env.example`/README/DEPLOYMENT）
4. 出站必须过 `urlPolicy.ts`（禁止绕过 SSRF 校验）；未配置凭据必须 `external_env_required`
5. 测试：`tests/connectors.test.ts`（"8 required enterprise vendor adapters" 断言会变为 9，需同步）

## 7. 修改风险巡检/通知

1. 检测逻辑 `server/agents/riskMonitor.ts#scanAndFollowUp`；类型 `src/types/domain.ts#RiskType`
2. 通知三态语义（只有 delivered=true 才"发送成功"）在 `dispatchRiskNotification`——不可放松
3. 防重键/冷却窗口参数（默认 60min）
4. 文档口径注意：README 宣称"7 类"与代码 10 类检测并存（见 [[risk-monitoring]]）
5. 测试：`tests/risk_monitor.test.ts`

## 8. 修改审批流（高风险步骤 / 发现 / 验收 / 工作流）

四类审批共用 `approvals` 表（`targetType` 区分：`agent_plan` / `discovery` / `work_acceptance` / `workflow_approval`）：
1. `server/agents/executionRuntime.ts#approveHighRiskStep`（高风险步骤）
2. `server/routes/integrationAndAnalyticsRoutes.ts`（发现审批 approve-project/approve-task、工作流审批 workflow-runs/:runId/approve）
3. `server/app.ts`（验收 accept）
4. 权限：`agent:execute_high_risk` / `discovery:approve` / `workitem:accept` / `workflow:approve`（角色矩阵在 `server/security/auditAndRbac.ts#RBAC_POLICY_MATRIX`）

## 9. 修改认证/会话/RBAC

1. `server/security/auditAndRbac.ts`（login/resolveSession/requirePermission/can* 判定）
2. 跨部门隔离是**应用层过滤**——改过滤位置必须同步全部 14 个 can* 函数（见 [[auth-rbac-audit]]）
3. 角色相关表迁移 011（role_policies/project_members）
4. 测试：`tests/auth_security.test.ts`、`tests/rbac_isolation.test.ts`、`tests/frontend_auth_401.test.ts`

## 10. 修改前端数据流

1. `src/store/useAppStore.ts`（mutation 后调 `refreshBootstrap()` 的模式）
2. Token 只存内存（`src/services/apiClient.ts`）——引入持久化存储违反红线 RULES.md 2.1
3. 401/sessionEpoch 语义有专门测试（`tests/frontend_auth_401.test.ts`）
4. 后端对应投影在 `filterBootstrapForAuth`——前端加字段通常要同时改服务端 bootstrap 过滤

## 11. 修改健康探针/运维脚本

1. `server/app.ts`（/health/*）与 `server/runtimeEntry.ts`（探针 draining 状态）
2. 备份恢复 `scripts/db-backup.ts` / `scripts/db-restore.ts` + `HAFlowDatabase.createBackup/restoreFromBackup`
3. 测试：`tests/database_and_deployment.test.ts` 用例 3/5

相关页面：[[testing]]、[[gotchas]]、[[architecture]]
