---
title: 核心领域模型
category: domain
tags: [domain, entities, relationships, core]
updated: 2026-11-29
---

# 核心领域模型

## 实体关系图

```mermaid
graph TD
    Signal -->|converted/linked| WorkItem
    Signal -->|merged_into| Signal
    Project -->|owner/member| User
    WorkItem -->|project_id| Project
    WorkItem -->|owner_id / assignee_id| User
    WorkItem -->|department_id| Department
    WorkItem <-->|task_dependencies blocks/relates| WorkItem
    Execution -->|work_item_id| WorkItem
    Execution -->|agent_id| Agent
    Execution -->|steps / step invocations| ExecutionStepInvocation
    Execution -->|产生| Evidence
    Evidence -->|related_work_item / project / discovery| WorkItem
    Discovery -->|related_signal_ids| Signal
    Discovery -->|created_work_item / created_project| WorkItem
    Approval -->|target_type: discovery / agent_plan / work_acceptance| Discovery
    RiskAlert -->|work_item_id| WorkItem
    RiskAlert -->|触发| RiskNotification
    AuditLog -.->|记录所有实体变更| Domain
```

（图仅为导航辅助；关系以 Evidence 为准，不含图中未标注意义。）

## 核心实体与职责

**FACT**（全部来自 `db/migrations/001_initial_schema.sql` 及后续迁移，类型定义在 `src/types/domain.ts`）：

| 实体 | 表 | 一句话职责 |
| --- | --- | --- |
| WorkItem | `work_items` | 系统的中枢业务对象：一条需要被完成并验收的工作 |
| Project | `projects` | 任务的组织容器，带战略目标 `strategic_goal_id`；可由发现立项产生（`origin_discovery_id`） |
| Signal | `signals` | 多源原始信号的入库记录（钉钉/飞书/SAP/会议纪要/人工提交等 15 种 `SourceSystem`），是任务与发现的原料 |
| Discovery | `discoveries` | AI 工作发现的产出建议，必须人工审批后才可立项/建单 |
| Execution | `executions` | Agent 对一个 WorkItem 的一次 DAG 执行实例（含 steps、runtime_state、恢复计数） |
| Evidence | `evidence` | 可追溯证据链：执行产物、验收记录、外部引用统一挂靠 |
| Approval | `approvals` | 四类审批：发现立项（`discovery`）、高风险步骤（`agent_plan`）、验收终审（`work_acceptance`）、工作流挂起（`workflow_approval`） |
| RiskAlert | `risk_alerts` | 风险巡检产出，带处置动作流水 `actions_taken_json` |
| User / Department / Role | `users` / `departments` / `roles` | 组织结构与 RBAC 基座 |
| Agent | `agents` | 可被派工的执行者（虚拟 Agent 实体，非 LLM 会话） |
| Source | `sources` | 外部企业系统连接器注册表（8 厂商） |
| AuditLog | `audit_logs` | 只追加审计（见 [[auth-rbac-audit]]） |

## 关键关系与隐含知识

- **FACT**：`signals` 表是"关系事实密集表"——同一行上同时存在 `converted_work_item_id`、`linked_work_item_id`、`linked_project_id`、`merged_into_signal_id`、`duplicate_of_signal_id` 等外链字段，信号→任务/项目的转化历史全部记录在信号侧而非任务侧；做信号去重或转化逻辑时必须同时考虑这些字段。
  Evidence: `db/migrations/001_initial_schema.sql`（signals 表）、`server/agents/toolExecutor.ts`（`db.signal.correlate` 适配器同时按这些字段检索）
- **FACT**：WorkItem 的 `subtasks_json` / `comments_json` / `attachments_json` / `evidence_ids_json` 是 JSON 列而非关联表（仅 `task_dependencies`、`project_members`、`execution_step_invocations`、`evidence_meta` 是独立表）。判断"某数据是否需要 JOIN 查询"时注意这一分层。
  Evidence: `db/migrations/001_initial_schema.sql`、`011_rbac_custom_roles_project_members_and_evidence_meta.sql`
- **FACT**：一个 WorkItem 可多次执行（多条 `executions` 行），但 `agents.current_work_item_id` 只反映 Agent 当前占用；Agent 状态机为 空闲/运行中/异常 等，由执行 Runtime 维护。
  Evidence: `server/agents/executionRuntime.ts#startExecution`（upsertAgent 置运行中）、`#advanceExecutionStep`（完成置空闲/失败置异常）
- **FACT**：`data_origin`（`seed_demo` | `runtime_real`）横切 7 张业务表，是看板演示隔离的依据，见 [[analytics-dashboards]]。
  Evidence: `db/migrations/010_dashboard_data_provenance.sql`

## 领域枚举速览（仅列有业务语义的，全集见 `src/types/domain.ts`）

- `WorkItemStatus`（8 值）与 `ExecutionStepStatus`（9 值）是两条独立状态机，分别见 [[work-item-lifecycle]] 与 [[agent-execution]]。
- `RiskType` 枚举 11 个值；`WORKFLOW_NODE_TYPES` 8 种低代码节点（见 [[connectors-integrations]]）。
- `DataOrigin`：`seed_demo | runtime_real`。

**INFERENCE**：WorkItem 是核心聚合根——七要素校验、状态机门禁、依赖阻塞、执行、风险、验收全部围绕它；改动 WorkItem 语义前必读 [[work-item-lifecycle]] 与 [[seven-elements-gate]]。
