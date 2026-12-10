---
title: 七要素门禁
category: domain
tags: [seven-elements, validation, gate, core-rule]
updated: 2026-12-09
---

# 七要素门禁（全入口横切规则）

七要素是本仓库最核心的业务规则：**目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目**。缺任一项仅允许暂存 `待确认`，严禁静默补默认值或编造——这是 `RULES.md` 与 `AGENTS.md` 列为最高优先级的红线。

## 校验规则（FACT）

`server/skills/sevenElements.ts#validateSevenElements` 对每一要素做三层判定：

1. **缺失** → `missingFields`（中文要素名，如「责任人」）。
2. **不确定占位词** → `uncertainFields`：正则 `(待定|待确认|未知|不确定|TBD|TODO|暂定|未明确|待补充|\?\?)`（大小写不敏感）。
3. **格式/存在性校验** → `validationErrors`：
   - 目标 ≥ 4 字符；交付标准 ≥ 4 字符；
   - 责任人必须是存在且 `active` 的用户（有 users 上下文时）；
   - 日期必须合法 `YYYY-MM-DD`（真实日历校验，拒绝 2026-02-30 这类）；`startDate <= dueDate`；
   - 优先级限定 `P0/P1/P2/P3`；
   - 关联项目必须存在于 projects（有上下文时）。

同类规则还外溢到两个配套校验：`validateWorkItemSubtasks`（子任务标题/执行人/日期）与 `validateProjectCreationInput`（项目创建禁止静默默认填充，错误文案直接写明「禁止静默自动指派」）。

Evidence:
- `server/skills/sevenElements.ts#validateSevenElements` / `#validateWorkItemSubtasks` / `#validateProjectCreationInput` / `#UNCERTAIN_PATTERN`
- `tests/strict_seven_elements.test.ts`（缺失枚举、占位词、日期倒挂、不存在 owner/project）

## 全入口覆盖表（FACT）

| 入口 | 校验函数调用点 |
| --- | --- |
| `POST /api/workitems`（建单） | app 层创建前校验 |
| `PATCH /api/workitems/:id`（编辑） | 进入任何正式状态前阻断、禁止把正式任务七要素抹空 |
| `POST /api/workitems/:id/accept`（验收） | 正式状态转换校验 |
| `POST /api/signals/:id/convert`（信号转单） | 不完整仅 400/暂存 |
| `POST /api/projects` 与 `POST /api/projects/:id/workitems`（项目/项目建单） | `validateProjectCreationInput` + 七要素 |
| `POST /api/discoveries/:id/approve-project|approve-task`（发现立项/转任务） | 禁止补造日期/责任人 |
| Agent 启动执行/重试/接管 | `executionRuntime.assertStatusTransition`、`retryExecution`、`takeoverExecution` |
| AI 动态拆解/重规划 | `taskSchedulingSkill.generateDynamicPlan`、`replanAfterFailure` 入口即校验 |
| 风险处置（人工接管/Agent重试） | `riskMonitor.executeRiskAction` |
| 合规审查转整改待办（`POST /api/doc-studio/reviews/:id/create-todo`） | `docStudioRoutes` 强制 `validateSevenElements`（缺项落 `待确认`） |
| 自主智能体动作提案审批落单（`POST /api/goal-agent/missions/:id/actions/:actionId/decide`） | `goalAgentEngine.decideProposedAction` 强制七要素门禁 |
| 个人审批代理批量验收（`POST /api/approval-agent/batch-decide`） | `personalApprovalAgent.batchDecide` 验收前重验 `validateSevenElements` |

Evidence:
- `server/agents/executionRuntime.ts#assertStatusTransition`
- `server/skills/taskSchedulingSkill.ts#generateDynamicPlan`（开头即 validateSevenElements）
- `server/agents/riskMonitor.ts#executeRiskAction`（人工接管、Agent重试分支）
- `server/routes/docStudioRoutes.ts`、`server/agents/goalAgentEngine.ts#decideProposedAction`、`server/agents/personalApprovalAgent.ts#batchDecide`
- `tests/strict_seven_elements.test.ts`、`tests/doc_studio.test.ts`、`tests/goal_agent.test.ts`、`tests/personal_approval_agent.test.ts`、`tests/mobile_and_pda.test.ts`

**INFERENCE**：七要素的强制点在**服务端**而非前端；前端只是如实展示失败信息。因此新增任何"会产生 WorkItem/Project"的入口（新 API、新 Skill、新导入器）都必须显式调用本模块，否则违反仓库红线。

## 缺项时的合法路径

**FACT**：不完整数据的唯一合法去向是 `待确认` 状态（WorkItem）或草稿（Discovery 的 `suggestedWorkItemDraft` 中 owner/日期/交付标准留空字符串，注释明确写 "Never fabricate"）。`normalizeSevenElementsDraft` 会把不合规优先级规整为空串而非默认值。

Evidence:
- `server/agents/workDiscoveryEngine.ts#synthesizeDiscoveriesWithLLM`（draft 构造处注释）
- `server/skills/sevenElements.ts#normalizeSevenElementsDraft`

相关页面：[[work-item-lifecycle]]、[[ai-work-discovery]]、[[doc-studio]]、[[goal-agent-and-skills]]、[[personal-approval-agent]]、[[gotchas]]
