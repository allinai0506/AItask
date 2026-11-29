---
title: 工作事项生命周期与状态机
category: domain
tags: [workitem, state-machine, lifecycle, seven-elements]
updated: 2026-11-29
---

# 工作事项生命周期与状态机

## 状态集合

**FACT**：`WorkItemStatus` 共 8 个状态（`src/types/domain.ts`）：`待确认`、`待开始`、`进行中`、`等待协作`、`阻塞`、`待验收`、`已完成`、`已取消`。

其中 `待确认` 是七要素不完整时的唯一合法暂存态；其余 6 个执行态（`待开始`～`已完成`，即 `FORMAL_EXECUTION_STATUSES`）被视为"正式状态"。

## 状态机白名单

```mermaid
stateDiagram-v2
    待确认 --> 待开始
    待确认 --> 已取消
    待开始 --> 进行中
    待开始 --> 等待协作
    待开始 --> 阻塞
    待开始 --> 已取消
    进行中 --> 等待协作
    进行中 --> 阻塞
    进行中 --> 待验收
    进行中 --> 已完成
    进行中 --> 已取消
    等待协作 --> 进行中
    等待协作 --> 阻塞
    等待协作 --> 待验收
    等待协作 --> 已取消
    阻塞 --> 待开始
    阻塞 --> 进行中
    阻塞 --> 等待协作
    阻塞 --> 已取消
    待验收 --> 已完成
    待验收 --> 进行中
    待验收 --> 阻塞
    已完成 --> 进行中
    已取消 --> 待确认
    已取消 --> 待开始
```

**FACT**：状态流转不是自由字符串赋值，而是服务端白名单 `VALID_TRANSITIONS`，非法流转直接抛错「非法状态流转」。两个例外方向值得注意：`已完成 → 进行中` 允许重开；`待验收` 不允许直接跳到 `已完成` 以外的执行态（只能回 `进行中`/`阻塞` 或完成）。

Evidence:
- `server/agents/executionRuntime.ts#VALID_TRANSITIONS`
- `server/agents/executionRuntime.ts#assertStatusTransition`
- `src/types/domain.ts#WorkItemStatus`

## 流转前置门禁（按目标状态）

**FACT**：
1. 进入**任何正式状态**前强制 [[seven-elements-gate]] 校验，不完整直接抛错。
2. 进入 `进行中` 前，`task_dependencies` 中所有 `type='blocks'` 指向本任务且上游未 `已完成` 的依赖会阻断流转（「前置阻塞依赖未完成」）。
3. Agent 启动执行（`startExecution`）内部也会先调 `assertStatusTransition(wi, '进行中')`，因此执行与状态机共享同一门禁。
4. 重试（`retryExecution`）与人工接管（`takeoverExecution`）同样先跑七要素校验；接管后七要素仍不完整的任务落回 `待确认`。

Evidence:
- `server/agents/executionRuntime.ts#assertStatusTransition`（七要素门禁 + 依赖门禁）
- `server/agents/executionRuntime.ts#retryExecution` / `#takeoverExecution`
- `server/agents/riskMonitor.ts#executeRiskAction`（人工接管/Agent重试分支同样校验）
- `tests/strict_seven_elements.test.ts`、`tests/e2e_scenarios.test.ts` Scenario 2

## 验收终审

**FACT**：Agent 执行全部节点成功后，WorkItem 进入 `待验收` 并自动生成 `work_acceptance` 类型 Approval（审批人=任务 owner）；人类审批通过后转 `已完成`。验收需 `workitem:accept` 权限（RBAC 见 [[auth-rbac-audit]]）。

Evidence:
- `server/agents/executionRuntime.ts#advanceExecutionStep`（allDone 分支：EV-EXEC 证据 + APR 验收审批单 + 置待验收）
- `tests/e2e_scenarios.test.ts` Scenario 2
- `docs/ARCHITECTURE.md` §3.1

## 入口清单（谁会改变 WorkItem 状态）

**FACT**：创建/修改入口全部经过七要素（详见 [[seven-elements-gate]] 的入口表）。执行侧入口：`executionRuntime.startExecution / retryExecution / takeoverExecution`；风控侧入口：`riskMonitor.executeRiskAction`（重新分配/人工接管/Agent重试）；Webhook/低代码工作流只产生 Signal/外部回写，不直接改 WorkItem 状态。
