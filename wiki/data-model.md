---
title: 数据模型与持久化
category: infra
tags: [sqlite, schema, migrations, data-origin, backup]
updated: 2026-12-09
---

# 数据模型与持久化

## 存储基座

**FACT**：唯一持久化是 SQLite 文件（`DB_PATH`，默认 `./data/haflow.sqlite`；生产严禁 `:memory:`）。连接 pragma：`journal_mode=WAL`、`foreign_keys=ON`、`synchronous=FULL`、`busy_timeout=5000`、`temp_store=MEMORY`。迁移在启动时按字典序幂等执行 `db/migrations/*.sql`，以 `schema_migrations` 表记账。`HAFlowDatabase` 同时维护内存递增计数器 `mutationVersion` 与 `rbacVersion`，用于驱动 [[architecture]] 中的 `HotReadResponseCache` 自动失效。

Evidence:
- `server/db/database.ts`（pragma、迁移 runner、`mutationVersion` / `rbacVersion`）
- `tests/database_and_deployment.test.ts`（幂等重开不重复迁移/种子）

## 迁移演进导览（001 ~ 026，不复制全字段）

**FACT**（共 26 个有序 SQL 迁移，字段定义以 `db/migrations/*.sql` 与 `src/types/domain.ts` 为准）：

### 核心底座与任务治理（001 ~ 013）
- **001**：核心组织、权限与任务业务表（`schema_migrations`、`organizations`、`departments`、`roles`、`users`、`sessions`、`agents`、`sources`、`projects`、`signals`、`work_items`、`task_dependencies`、`executions`、`evidence`、`approvals`、`discoveries`、`risk_alerts`、`metric_definitions`、`audit_logs`）
- **002 ~ 003**：集成工作流与事务（`workflows`、`workflow_runs`、`idempotency_keys`、`transaction_journal`、工作流显式连线与审批挂起字段）
- **004 ~ 005**：`risk_notifications`（通知防重与三态）、发现实证链与幻觉核验字段
- **006 ~ 007**：认证加固（`is_demo_account`、`must_change_password`、`auth_login_attempts`、会话闲置/吊销）；`audit_logs` 哈希链（`prev_hash/entry_hash`）与 **数据库级禁 UPDATE/DELETE 触发器**
- **008 ~ 009**：执行检查点与步骤调用（`execution_step_invocations`）；跨系统事务租约/退避/补偿核验与幂等锁状态
- **010**：`data_origin` 演示数据隔离（7 张业务表标记 `seed_demo` / `runtime_real`）
- **011 ~ 013**：自定义角色策略（`role_policies`）、`project_members`、`evidence_meta`；`agent_distilled_rules`、`extension_configs`；`sources.domain_sync_json` 与 `sources.is_custom`

### 知识合规、自主智能体、审批代理与原生连接器（014 ~ 021）
- **014**：企业知识库（`knowledge_business_profiles`、`knowledge_documents`、`knowledge_review_rules`、`knowledge_doc_templates`，见 [[knowledge-hub]]）
- **015**：智能合规审查与文书底稿（`doc_compliance_reviews`、`doc_generated_drafts`，见 [[doc-studio]]）
- **016**：目标驱动自主智能体任务记录（`agent_goal_missions`，见 [[goal-agent-and-skills]]）
- **017 ~ 018**：自定义技能工厂与治理策略（`enterprise_custom_skills`、`agent_governance_policies`）、零代码连接器动作模板与技能绑定（`connector_action_templates`、`custom_skill_action_bindings`）
- **019**：腾讯会议真实接入配置表（`tencent_meeting_configs`，见 [[connectors-integrations]]）
- **020**：个人审批代理三表（`personal_approval_profiles`、`personal_approval_rules`、`personal_approval_reviews`，见 [[personal-approval-agent]]）
- **021**：泛微 Ecology 9 原生 RSA 认证配置表（`weaver_oa_configs`，见 [[connectors-integrations]]）

### 企业级 RBAC 三阶段演进（022 ~ 026）
- **022（Phase 1）**：多级部门树（`departments.parent_department_id`）、重建 `role_policies` 支持 6 级数据范围、`user_roles` 多角色关联表
- **023（Phase 2）**：密级分级（`role_policies.max_confidentiality_level`、`work_items.confidentiality_level`、`projects.confidentiality_level`）、限时角色授权（`user_roles.expires_at`）、代理委托表（`permission_delegations`）
- **024（Phase 2 Complete）**：分级子管理员（`delegated_sub_admins`）、资源级 ACL（`resource_access_rules`）、结构化 ABAC（`abac_policies`）、双人复核治理设置与变更单（`rbac_governance_settings`、`permission_change_requests`）、季度权限复核计划与条目（`access_review_campaigns`、`access_review_items`）
- **025（Phase 3 P1）**：兼职部门与汇报线与内外协（`users.secondary_department_ids_json / direct_manager_id / employment_type`）、角色定向部门覆盖（`user_roles.scope_department_ids_json`）、角色/权限互斥规则（`sod_conflict_rules`）
- **026（Phase 3 P2）**：Agent OBO 密级上限与开关（`agents.max_confidentiality_level / enforce_caller_obo`）、知识文档密级（`knowledge_documents.confidentiality_level`）
- **031（嵌入预审台账）**：`embed_prereview_ledger` 记录每次外部/嵌入审批副驾预审快照、采纳反馈（`adopted_direct / adopted_edited / ignored`）、最终意见与沉淀规则关联（见 [[personal-approval-agent]]）
- **045（E9 决策快照 v2 与采纳回执绑定）**：为 `embed_prereview_ledger` 增加 `snapshot_version`、`snapshot_payload_json`、`adopted_attempt_id` 与 `adopted_opinion_hash`，支持未保存页面值基线、附件摘要复核与幂等采纳校验（不回写历史记录）

Evidence:
- `db/migrations/001` ~ `db/migrations/026_enterprise_rbac_phase3_p2.sql`
- `db/migrations/031_embed_prereview_ledger.sql`、`db/migrations/045_e9_snapshot_v2_and_attempt.sql`
- `tests/enterprise_rbac_phase1.test.ts` ~ `tests/enterprise_rbac_phase3_p2.test.ts`

## 需要知道的结构性事实

- **FACT**：`audit_logs` 受 `007` 触发器保护（禁止 UPDATE/DELETE），普通重置严禁删除审计历史（见 [[auth-rbac-audit]]）。
- **FACT**：备份用 `VACUUM INTO` 在线热备（`scripts/db-backup.ts` + `POST /api/admin/db/backup`），恢复前自动建 `pre-restore-*` 安全快照并校验 SHA-256 与 SQLite 完整性（`scripts/db-restore.ts`）。
- **FACT**：非生产环境可通过 `POST /api/admin/deploy-demo-pack`（`server/db/demoPack.ts`）装载行业完整演示数据包，生产环境禁用。

Evidence:
- `scripts/db-backup.ts`、`scripts/db-restore.ts`、`server/db/demoPack.ts`
- `tests/database_and_deployment.test.ts`、`tests/demo_pack.test.ts`

## 已知运维真坑

**FACT**：容器或进程异常中断可能导致 `haflow.sqlite-wal` 与主库失步（报 `database disk image is malformed`）。处置流程：先备份隔离 `data/haflow.sqlite*` 再重启恢复——见 `AGENTS.md` §4.8 与 [[gotchas]]。

相关页面：[[domain-model]]、[[analytics-dashboards]]、[[auth-rbac-audit]]、[[gotchas]]
