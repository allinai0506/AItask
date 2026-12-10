---
title: 个人审批代理（Personal Approval Agent）
category: domain
tags: [approval-agent, rules, pre-review, batch-decide, governance]
updated: 2026-12-09
---

# 个人审批代理（Personal Approval Agent）

个人审批代理是面向每位登录用户的**私有审批偏好规则引擎与批量签批工作台**：先按分层规则与可选 AI 辅审对本人待审批事项做预审分流（建议通过 / 建议退回 / 必须亲审），再由用户显式勾选执行真实批量签批。核心服务位于 `server/agents/personalApprovalAgent.ts#PersonalApprovalAgentService`，路由位于 `server/routes/personalApprovalRoutes.ts#createPersonalApprovalRouter`，前端位于 `src/components/modules/PersonalApprovalAgentView.tsx` 与 `PersonalApprovalAgentPanel.tsx`。

## 数据模型与个人隔离（FACT）

迁移 `020_personal_approval_agent.sql` 建立三张表：
- `personal_approval_profiles`：以 `user_id` 为主键，保存个人代理名称、自主模式、大白话审批偏好（`plain_language_preferences`）、兜底结论（`fallback_decision`）、小额放行上限（`auto_approve_max_amount_wan`）、验收必须有佐证开关及默认批示文案。首次访问自动初始化默认配置与 6 条内置起始规则（`buildStarterRules`）。
- `personal_approval_rules`：用户私有规则列表，支持 `manual / ai_compiled / distilled` 三种来源。
- `personal_approval_reviews`：预审命中快照记录。

**FACT（严格归属隔离）**：所有接口仅绑定 `req.auth!` 本人；修改或删除他人规则时抛出「权限不足」，路由层经 `security.denyWithAudit` 返回 403 并写入审计日志。

Evidence:
- `db/migrations/020_personal_approval_agent.sql`
- `server/agents/personalApprovalAgent.ts#getOrInitProfileAndRules / buildStarterRules / updateRule / deleteRule`
- `server/routes/personalApprovalRoutes.ts#handleRuleOwnershipError`
- `tests/personal_approval_agent.test.ts`

## 三层规则优先级与结构化条件（FACT）

规则匹配不依赖随意顺序，而是按 `resolveRuleTier` 划分三层优先级（同层再按 `priority` 升序）：

1. **`hard_guardrail`（硬性红线护栏）**：优先拦截高风险项（如 `agent_step`、`discovery`、`P0`、敏感资金关键词或超额金额），强制判 `must_review`。
2. **`process_scoped`（系统/流程级定向规则）**：绑定具体来源系统（`sourceSystems`）、流程 ID/名称（`processIds / processNames`）及表单字段谓词（`fieldPredicates`，支持 `number/enum/boolean/text` 比较算子与 `all/any` 逻辑，元数据来自 `server/agents/approvalProcessCatalog.ts`）。
3. **`global_fallback`（全局兜底规则）**：通用常规放行/退回规则。

**FACT（无触发条件拦截）**：`hasEffectiveRuleTrigger` 拒绝创建没有任何有效条件的“无脑通配规则”；规则支持上线前只读沙箱试跑（`POST /api/approval-agent/rules/dry-run`），也支持通过 LLM 将大白话偏好编译为结构化规则草稿（`POST /api/approval-agent/compile-preference`，无密钥时 Fail-Closed 503）。

Evidence:
- `server/agents/personalApprovalAgent.ts#resolveRuleTier / hasEffectiveRuleTrigger / normalizeRuleConditions / dryRunRule / compilePreferencesToRules / extractAmountInWan`
- `server/agents/approvalProcessCatalog.ts`

## 预审分流与批量签批红线（FACT）

```mermaid
flowchart LR
    Pending["本人名下待审批队列<br/>work_acceptance / agent_step / workflow_approval / discovery / standalone"]
    Pending --> Pre["POST /approval-agent/pre-review<br/>规则引擎确定性评估 + 可选 useAi"]
    Pre --> Bucket["分流结论<br/>suggest_approve / suggest_reject / must_review"]
    Bucket --> User["人类显式勾选确认"]
    User --> Batch["POST /approval-agent/batch-decide<br/>单次最多 50 项"]
    Batch --> WA["work_acceptance<br/>查 workitem:accept + 七要素 + 事务落库"]
    Batch --> AS["agent_step<br/>查 agent:execute_high_risk + approveHighRiskStep"]
    Batch --> WF["workflow_approval<br/>查 workflow:approve + resolveWorkflowApproval"]
    Batch --> Block["discovery / standalone<br/>显式拒绝盲批，要求进详情核验"]
```

- **默认不自动执行**：`runPreReview` 只做预审建议，不改动任何业务审批状态；仅当用户主动发起 `POST /api/approval-agent/batch-decide`（单次上限 50 项）才执行真实签批。
- **逐项重检真实权限与门禁**：`batchDecide` 内部不信任预审结果，对每一项重新执行 RBAC 校验与业务红线：
  - `work_acceptance`：重验 `workitem:accept`、`canAcceptWorkItem`、[[seven-elements-gate]]、状态机合法性，并在 SQLite 事务中原子写入验收 Evidence、更新 WorkItem 与待审批单、写审计；
  - `agent_step`：重验 `agent:execute_high_risk` 与 `canControlExecution`，委托 `runtime.approveHighRiskStep`；
  - `workflow_approval`：重验 `workflow:approve`，委托 `workflowEngine.resolveWorkflowApproval`；
  - `discovery` 与 `standalone`：**硬性禁止批量盲批**，明确返回错误要求进入详情页逐项核验。
- **只读预审缓存例外**：`src/services/apiClient.ts#isReadOnlyPreReviewPost` 仅对 `POST /approval-agent/pre-review` 且 `{ useAi: false, persistHits: false }` 的纯只读预审启用 45 秒前端短期缓存，避免切换页签重复计算。

Evidence:
- `server/agents/personalApprovalAgent.ts#runPreReview / batchDecide`
- `src/services/apiClient.ts#isReadOnlyPreReviewPost`
- `tests/personal_approval_agent.test.ts`

相关页面：[[work-item-lifecycle]]、[[agent-execution]]、[[connectors-integrations]]、[[auth-rbac-audit]]
