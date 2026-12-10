---
title: 核心领域模型
category: domain
tags: [domain, entities, relationships, core]
updated: 2026-12-09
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
    Execution -->|steps / invocations| ExecutionStepInvocation
    Execution -->|产生| Evidence
    Evidence -->|related_work_item / project| WorkItem
    Discovery -->|related_signal_ids| Signal
    Discovery -->|approved→create| WorkItem
    Approval -->|work_acceptance / agent_plan / workflow_approval / discovery| WorkItem
    PersonalApprovalProfile -->|rules + pre-review| Approval
    RiskAlert -->|work_item_id| WorkItem
    RiskAlert -->|触发| RiskNotification
    KnowledgeHub -->|rules + docs + profiles + templates| DocStudio
    DocStudio -->|create-todo 过七要素| WorkItem
    GoalAgentMission -->|invoke builtin/custom skills| KnowledgeHub
    GoalAgentMission -->|approved action→create| WorkItem
    CustomSkill -->|bindings| ConnectorActionTemplate
    ConnectorActionTemplate -->|connector_id| Source
    AuditLog -.->|只追加记录所有实体变更| WorkItem
```

（图仅为导航辅助；关系以真实表结构与 Evidence 为准。）

## 核心实体与职责

**FACT**（类型定义在 `src/types/domain.ts`，表结构演进见 [[data-model]]）：

### 1. 任务执行与风控主链

| 实体 | 表 | 一句话职责 |
| --- | --- | --- |
| WorkItem | `work_items` | 系统的核心聚合根：受七要素与状态机门禁保护的工作事项（含 `confidentiality_level` 密级） |
| Project | `projects` | 任务组织容器，支持战略目标、跨部门 `project_members` 与密级标注 |
| Signal | `signals` | 多源原始信号（钉钉/飞书/企微/SAP/用友/金蝶/泛微 OA/腾讯会议/人工等） |
| Discovery | `discoveries` | AI 工作发现建议，人工审批后才可立项/建单 |
| Execution | `executions` | Agent 对 WorkItem 的受控 DAG 执行实例（含步骤调用表 `execution_step_invocations`） |
| Evidence | `evidence` + `evidence_meta` | 可追溯证据链：执行产物、验收记录、合规辅审留档、外部引用 |
| Approval | `approvals` | 四类审批单：`discovery`、`agent_plan`、`work_acceptance`、`workflow_approval` |
| RiskAlert / RiskNotification | `risk_alerts` / `risk_notifications` | 风险巡检告警、处置流水与防重通知回执 |

### 2. 知识合规、自主智能体与个人审批代理

| 实体 | 表 | 一句话职责 |
| --- | --- | --- |
| 知识库四大资产 | `knowledge_business_profiles` / `knowledge_documents` / `knowledge_review_rules` / `knowledge_doc_templates` | 业务档案别名与避坑、四桶分级文档（含密级）、自然语言审查规则、标准填槽文书模板（见 [[knowledge-hub]]） |
| 合规审查与文书底稿 | `doc_compliance_reviews` / `doc_generated_drafts` | 合同/标书审查报告（可转整改 WorkItem）与模板起草底稿（见 [[doc-studio]]） |
| 自主排查任务 | `agent_goal_missions` | 目标驱动多轮调查步骤、证据发现与待人审动作提案（见 [[goal-agent-and-skills]]） |
| 自定义技能与治理策略 | `enterprise_custom_skills` / `agent_governance_policies` / `connector_action_templates` / `custom_skill_action_bindings` | 零代码自定义企业技能、全局急停/角色白名单治理策略、声明式连接器动作模板（见 [[goal-agent-and-skills]]） |
| 个人审批代理 | `personal_approval_profiles` / `personal_approval_rules` / `personal_approval_reviews` | 用户私有审批偏好、三层规则与预审记录（见 [[personal-approval-agent]]） |

### 3. 组织、企业级 RBAC 与企业集成基座

| 实体 | 表 | 一句话职责 |
| --- | --- | --- |
| 组织与多角色授权 | `departments`（多级树）/ `users`（兼职部门/汇报线/内外协）/ `roles` + `role_policies` / `user_roles`（多角色+有效期+定向部门） | 企业组织与授权基座（见 [[auth-rbac-audit]]） |
| 权限治理扩展 | `permission_delegations` / `delegated_sub_admins` / `resource_access_rules` / `abac_policies` / `sod_conflict_rules` / `permission_change_requests` / `access_review_campaigns` + `access_review_items` | 代理授权、子公司子管理员、资源 ACL、ABAC、SoD 互斥、双人复核、JIT 提权、季度复核 |
| Agent 与连接器 | `agents`（含 OBO 密级上限）/ `sources` / `tencent_meeting_configs` / `weaver_oa_configs` / `workflows` / `workflow_runs` / `transaction_journal` / `idempotency_keys` | 虚拟执行者、外部系统集成、原生协议配置与跨系统事务补偿（见 [[connectors-integrations]]） |
| 审计与扩展配置 | `audit_logs` / `agent_distilled_rules` / `extension_configs` | 哈希链只追加审计、纠偏护栏规则、目录同步/网桥扩展配置 |

Evidence:
- `db/migrations/001`~`026`、`src/types/domain.ts`

## 关键关系与隐含知识

- **FACT**：`signals` 表是"关系事实密集表"——同一行同时保存 `converted_work_item_id`、`linked_work_item_id`、`linked_project_id`、`merged_into_signal_id`、`duplicate_of_signal_id` 等外链字段，信号转化历史记录在信号侧而非任务侧。
- **FACT**：WorkItem 的 `subtasks_json` / `comments_json` / `attachments_json` / `evidence_ids_json` 为 JSON 列而非关联表（独立关联表包括 `task_dependencies`、`project_members`、`execution_step_invocations`、`evidence_meta`、`user_roles`、`custom_skill_action_bindings` 等）。
- **FACT**：多个域均以 **WorkItem** 为最终业务落点：除信号转单与 AI 发现外，[[doc-studio]] 的合规整改转单、[[goal-agent-and-skills]] 的批准动作提案都会创建 WorkItem，且**一律经过 [[seven-elements-gate]]**。
- **FACT**：`data_origin`（`seed_demo` | `runtime_real`）横切核心业务表，是看板演示数据隔离的根基（见 [[analytics-dashboards]]）；`confidentiality_level`（`public` | `confidential` | `top_secret`）覆盖 `work_items`、`projects` 与 `knowledge_documents`，配合 `agents.max_confidentiality_level` 构成 OBO 密级边界（见 [[auth-rbac-audit]]）。

Evidence:
- `db/migrations/001_initial_schema.sql`、`010_dashboard_data_provenance.sql`、`023_enterprise_rbac_phase2.sql`、`026_enterprise_rbac_phase3_p2.sql`
- `server/routes/docStudioRoutes.ts`、`server/agents/goalAgentEngine.ts`

**INFERENCE**：WorkItem 是整个系统的核心聚合根，而 Knowledge Hub 是 AI 合规与自主排查的事实底座；修改前者必读 [[work-item-lifecycle]] 与 [[seven-elements-gate]]，修改后者必读 [[knowledge-hub]]、[[doc-studio]] 与 [[goal-agent-and-skills]]。
