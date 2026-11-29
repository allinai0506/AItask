---
title: 风险监控与通知闭环
category: engine
tags: [risk, monitoring, notification, escalation]
updated: 2026-11-29
---

# 风险监控与通知闭环

引擎：`server/agents/riskMonitor.ts#AutomatedRiskMonitor`。后台巡检由 `server/runtimeEntry.ts` 每 5 分钟触发一次（`scanAndFollowUp({ autoRemind: true })`，异常被隔离不影响主服务）；也可由 API 手动触发。

## 风险类型：宣传口径与代码事实

**FACT**：`RiskType` 枚举（`src/types/domain.ts`）共 **11** 个值。`scanAndFollowUp` 的巡检逻辑实际检测 **10** 类：`已经延期`、`即将延期`、`前置条件未满足`、`依赖任务阻塞`、`执行失败`、`交付物缺失`、`验收被退回`、`缺少负责人`、`缺少交付标准`、`成员负载异常`（`长时间无进展` 枚举存在但巡检代码未产出）。

**FACT**：README/docs 宣称"7 类风险"是把上述检查按语义分组（延期、阻塞、前置未完、执行失败、交付物缺失、验收退回、成员过载）的口径；`risk_monitor.test.ts` 用例 1 断言的也是这 7 组。修改巡检或文档时注意两套口径并存。

Evidence:
- `server/agents/riskMonitor.ts#scanAndFollowUp`（注释编号 1~7 的检查块）
- `src/types/domain.ts#RiskType`
- `tests/risk_monitor.test.ts` 用例 1

## 检测规则要点

- 延期：`dueDate < today` → `已经延期`；`dueDate <= today+2天` → `即将延期`（严重度随 P0/P1 提升）。
- 阻塞：`task_dependencies` 中 `type='blocks'` 且上游未完成 → `前置条件未满足`；任务状态 `阻塞` → `依赖任务阻塞`（两者独立检测）。
- 执行失败：存在 `status='失败'` 的 Execution。
- 交付物缺失：`待验收` 且 `evidenceIds` 与 `attachments` 均为空。
- 验收退回：存在 `work_acceptance` 类型且 `已驳回` 的 Approval，或标题含「退回/驳回」的验收记录证据。
- 成员过载：`getUserWorkload` ≥100% 挂到其名下未完成人类任务上，≥120% 为高危。

## 通知三态与防重

**FACT**：通知投递状态 `deliveryStatus` 只有四个合法值：`发送成功`（**仅当外部系统确认回执 delivered=true**）、`待配置连接器`（凭据未配置）、`发送失败`、`已跳过(防重)`。通知渠道从 `src-dingtalk`/`src-feishu`/`src-wecom` 中解析就绪连接器。防重两层：冷却窗口（默认 60 分钟，按 `risk_id+action_type+recipient_id+sent_at_ms` 查 `risk_notifications` 表）+ 幂等键 `risk-notify:{risk}:{action}:{recipient}:{windowBucket}`。

**FACT**：自动升级规则——`severity=高`，或 `已经延期` 且已催办过一次 → 向升级对象（部门经理，若与 owner 相同则 EXECUTIVE 角色用户）发 `升级通知`。

Evidence:
- `server/agents/riskMonitor.ts#dispatchRiskNotification / resolveNotificationConnector / resolveEscalationRecipient`
- `db/migrations/004_risk_notifications.sql`（防重索引）
- `tests/risk_monitor.test.ts` 用例 2/3

## 处置动作（executeRiskAction）

**FACT**：支持 `催办`、`升级通知`、`重新分配`（自动调用 `recommendAssignees`，给过载成员减负时会排除其本人且要求候选负载<100%）、`补齐标准`（≥4 字且无占位词）、`人工接管`（任务转人类、执行置 `已人工接管`，七要素不完整则任务落 `待确认`）、`Agent重试`（失败步骤重置执行）、`暂停执行`。对象级授权：需 `risk:manage` 权限且 `canManageDepartment`（或 EXECUTIVE）。

Evidence:
- `server/agents/riskMonitor.ts#executeRiskAction`
- `tests/risk_monitor.test.ts` 用例 4（重派/接管）

相关页面：[[agent-execution]]、[[connectors-integrations]]、[[auth-rbac-audit]]
