---
title: 目标驱动自主智能体、技能工厂与 AI 治理
category: engine
tags: [goal-agent, skills, governance, action-templates, obo, fail-closed]
updated: 2026-12-09
---

# 目标驱动自主智能体、技能工厂与 AI 治理

本域包含三层紧耦合能力：**自主排查引擎（`GoalAgentEngine`）**、**内置+自定义企业技能注册表（`EnterpriseSkillRegistry` + `PlatformAdminService`）**、以及**零代码连接器动作模板与 AI 治理熔断策略（`ConnectorActionService` + `AgentGovernancePolicy`）**。

注意与 [[agent-execution]] 的职责区分：`ExecutionRuntimeAndMasterAgent` 负责**既定 WorkItem 的受控 DAG 步骤执行**；`GoalAgentEngine` 负责**给定高层经营目标的多轮自主调查、证据汇总与高风险动作提案**，且在 `server/app.ts` 启动装配时，5 个内置企业技能也会经 `enterpriseSkills.registerOntoToolExecutor(runtime.toolExecutor)` 同步注册进执行引擎的沙箱白名单。

## 架构与执行闭环（FACT）

```mermaid
flowchart TD
    Goal["用户输入目标 POST /goal-agent/missions/run"] --> OBO["OBO 权限交集<br/>callerClearance ∩ agentMaxConfidentiality"]
    OBO --> Loop["多轮自主规划循环<br/>轮次受 maxAutonomousRounds / maxSkillsPerMission 限制"]
    Loop --> Policy["evaluateSkillPolicy<br/>全局急停 / 启用态 / 角色白名单"]
    Policy --> Skill["EnterpriseSkillRegistry#executeSkill"]
    Skill --> Builtin["5 个内置技能<br/>知识检索/跨系统对账/合规审查/零幻觉起草/整改提案"]
    Skill --> Custom["自定义技能 custom.*<br/>5 种执行模式 + 绑定动作模板"]
    Custom --> ConnAct["ConnectorActionService#executeActionTemplate<br/>只读直连 / 写入阻断待批 / 缺凭据 Fail-Closed"]
    Loop --> Mission["落库 agent_goal_missions<br/>证据 findings + 待批 proposedActions"]
    Mission --> Decide["人工审批 POST /goal-agent/missions/:id/actions/:actionId/decide"]
    Decide --> RealAct["建整改任务（过七要素门禁）或发外部催办"]
```

Evidence:
- `server/agents/goalAgentEngine.ts#GoalAgentEngine`
- `server/agents/enterpriseSkills.ts#EnterpriseSkillRegistry / ENTERPRISE_SKILLS_CATALOG / registerOntoToolExecutor`
- `server/platform/platformAdminService.ts#PlatformAdminService`
- `server/platform/connectorActionService.ts#ConnectorActionService`
- `server/routes/goalAgentRoutes.ts`、`server/routes/platformAdminRoutes.ts`
- `db/migrations/016_goal_agent_missions.sql`、`017_platform_admin_foundation.sql`、`018_connector_action_templates.sql`

## 内置技能与自定义技能工厂（FACT）

1. **5 个内置企业技能**（`ENTERPRISE_SKILLS_CATALOG`）：
   - `enterprise.cross_system_reconcile`（跨系统采购与项目异常对账，standard）
   - `knowledge.search_and_resolve`（企业知识库与别名档案核验，standard）
   - `doc.compliance_review`（合同与标书红线合规审查，standard）
   - `doc.zero_hallucination_draft`（零幻觉台账直填文书起草，standard）
   - `action.propose_rectification`（高风险整改与催办动作提案，**high / 必须人审**）
2. **自定义技能工厂（`enterprise_custom_skills`）**：需 `org:manage` 权限创建/修改/删除，统一以 `custom.<slug>` 命名，支持 5 种执行模式（`VALID_SKILL_EXECUTION_MODES`）：
   - `knowledge_evidence_check`（知识与台账证据核验）
   - `llm_grounded_analysis`（基于企业证据的 LLM 深度分析）
   - `template_drafting`（绑定文书模板起草）
   - `proposed_action_guard`（强制高风险 + 强制 `requiresHumanApproval=true` 的动作提案守卫）
   - `connector_action_query`（通过 `custom_skill_action_bindings` 绑定零代码连接器查询/动作模板）
3. **沙箱试运行**：`POST /api/admin/platform/skills/test` 允许管理员以 `bypassDisabledCheck: true` 沙箱测试单个技能并写入审计日志。

Evidence:
- `server/agents/enterpriseSkills.ts#ENTERPRISE_SKILLS_CATALOG / listSkills / executeSkill`
- `server/platform/platformAdminService.ts#VALID_SKILL_EXECUTION_MODES / createCustomSkill / updateCustomSkill`
- `server/routes/platformAdminRoutes.ts`
- `tests/goal_agent.test.ts`、`tests/platform_admin_foundation.test.ts`

## AI 治理策略与策略模拟器（FACT）

`agent_governance_policies`（单例 `id='default'`）为所有自主智能体提供服务端强约束，任何绕过前端的调用均在后端拦截：

- **轮次与步数上限**：`maxAutonomousRounds`（1~5，默认 3）、`maxSkillsPerMission`（1~8，默认 5）。
- **审批与真实性红线**：`requireHumanApprovalForHighRisk`、`requireHumanApprovalForExternalWrite`、`enforceStrictEvidenceGrounding`、`enforceSevenElementsGate`（库表恒定开启）、`approvalAmountThresholdWan`（默认 50 万元）。
- **四级技能拦截判定**（`EnterpriseSkillRegistry#evaluateSkillPolicy`）：
  1. `global_kill_switch`：技能位于 `disabledSkillNames` 全局急停名单；
  2. `skill_disabled`：自定义技能本身 `enabled=false`；
  3. `skill_role_scope`：非 `EXECUTIVE` 角色不在技能自身 `allowedRoleCodes` 内；
  4. `governance_role_allowlist`：非 `EXECUTIVE` 角色受限于治理策略中的 `roleSkillAllowlist`。
- **治理驾驶舱与模拟器**：`GET /api/admin/platform/governance/dashboard` 聚合规则与待批提案；`POST /api/admin/platform/governance/simulate` 支持在修改策略前按「角色 + 技能 + 金额 + 动作类型」做只读模拟判定。

Evidence:
- `server/platform/platformAdminService.ts#getGovernancePolicy / updateGovernancePolicy / getGovernanceDashboard / simulateGovernanceDecision`
- `server/agents/enterpriseSkills.ts#evaluateSkillPolicy`
- `server/routes/platformAdminRoutes.ts`（`/admin/platform/governance*`）

## 零代码连接器动作模板（FACT）

迁移 `018_connector_action_templates.sql` 引入 `connector_action_templates` 与 `custom_skill_action_bindings`，由 `ConnectorActionService` 实现：
- 支持声明式配置 HTTP 路径模板、查询参数、Body 模板、响应提取路径（`responseExtractPaths`）及认证模式（Bearer/Header/Query/**泛微 Ecology 9 原生 RSA 认证**——复用注入的 `weaverOaService`）。
- 支持一键安装预置模板（`/admin/platform/action-templates/presets`）。
- **严格 Fail-Closed 与防 SSRF**：写操作模板（`actionKind='write_action'`）在未获显式人工批准时返回阻断，绝不越权执行；外部凭据环境变量缺失或出站 URL 未通过 `urlPolicy` 校验时返回 `delivered: false` 并明示缺失项。

Evidence:
- `server/platform/connectorActionService.ts#listPresetCatalog / installPresetTemplates / executeActionTemplate`
- `server/app.ts`（`new ConnectorActionService(db, { fetchImpl, weaverOaService })`）
- `tests/platform_admin_foundation.test.ts`

## OBO 密级封顶与动作提案审批（FACT）

- `POST /api/goal-agent/missions/run` 通过 `security.resolveAgentOboBoundaryForAgentId(req.auth!, agentId)` 计算有效密级 `callerClearance ∩ agentMaxConfidentiality`，传入 `GoalAgentEngine#runMission` 并记入审计日志。
- `GoalAgentEngine` 运行需要配置 LLM，无密钥时 Fail-Closed（503）；生成的 `proposedActions` 绝不自动落单或外发，必须由人工调用 `POST /api/goal-agent/missions/:id/actions/:actionId/decide` 批准或驳回，其中建单动作严格执行 [[seven-elements-gate]]，外部催办按连接器真实状态返回。

Evidence:
- `server/routes/goalAgentRoutes.ts`（`POST /goal-agent/missions/run`、`POST /goal-agent/missions/:id/actions/:actionId/decide`）
- `server/agents/goalAgentEngine.ts#runMission / decideProposedAction`
- `tests/goal_agent.test.ts`、`tests/enterprise_rbac_phase3_p2.test.ts`

相关页面：[[agent-execution]]、[[knowledge-hub]]、[[connectors-integrations]]、[[auth-rbac-audit]]
