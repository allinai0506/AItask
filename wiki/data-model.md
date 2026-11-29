---
title: 数据模型与持久化
category: infra
tags: [sqlite, schema, migrations, data-origin, backup]
updated: 2026-11-29
---

# 数据模型与持久化

## 存储基座

**FACT**：唯一持久化是 SQLite 文件（`DB_PATH`，默认 `./data/haflow.sqlite`；生产严禁 `:memory:`）。连接 pragma：`journal_mode=WAL`、`foreign_keys=ON`、`synchronous=FULL`、`busy_timeout=5000`、`temp_store=MEMORY`。迁移在启动时按字典序幂等执行 `db/migrations/*.sql`，以 `schema_migrations` 表记账。

Evidence:
- `server/db/database.ts`（pragma 与迁移 runner，`applyMigrations` 读取 `db/migrations` 目录）
- `tests/database_and_deployment.test.ts` 用例 1/2（幂等重开不重复迁移/种子）
- `docs/ARCHITECTURE.md` §2

## 表分类导览（不复制全字段，字段见 SQL 与 `src/types/domain.ts`）

**FACT**（13 个迁移的演进脉络）：
- **001 核心组织与业务**：`schema_migrations`、`organizations`、`departments`、`roles`、`users`、`sessions`、`agents`、`sources`、`projects`、`signals`、`work_items`、`task_dependencies`、`executions`、`evidence`、`approvals`、`discoveries`、`risk_alerts`、`metric_definitions`、`audit_logs`
- **002 集成与事务**：`workflows`、`workflow_runs`、`idempotency_keys`、`transaction_journal`
- **003** 工作流显式连线（`edges_json`）与审批挂起恢复字段（`pending_node_id` 等）
- **004** `risk_notifications`（通知防重与三态留痕）
- **005** 发现实证链字段（`evidence_chain_json`、`fact_verification_json` 等）
- **006** 认证加固：`users.is_demo_account/must_change_password`、会话 `last_active_at/revoked_at`、`auth_login_attempts`（锁定持久化）
- **007** `audit_logs.prev_hash/entry_hash` + 禁 UPDATE/DELETE 触发器
- **008** 执行持久化：`executions.runtime_state_json/last_heartbeat_at/recovered_count` + `execution_step_invocations`
- **009** 事务一致性：租约（`lease_expires_at`）、退避累计（`backoff_ms_total`）、补偿核验字段、`idempotency_keys.status/locked_at`
- **010** 数据来源标记：7 张业务表加 `data_origin`，并回填已知种子 ID 为 `seed_demo`
- **011** 自定义 RBAC（`role_policies.data_scope`）、跨部门项目成员（`project_members`）、证据元数据（`evidence_meta`）
- **012** 经验规则与扩展面板配置持久化：`agent_distilled_rules`、`extension_configs`
- **013** 连接器分业务域同步策略与自定义连接器：`sources.domain_sync_json`、`sources.is_custom`

Evidence:
- `db/migrations/001~013*.sql`
- `docs/ARCHITECTURE.md` §2 迁移表

## 需要知道的结构性事实

- **FACT**：WorkItem 的子任务/评论/附件/证据 ID 是 JSON 列；独立关联表只有 `task_dependencies`、`project_members`、`execution_step_invocations`、`evidence_meta`。
- **FACT**：`data_origin` 是演示隔离的根基（见 [[analytics-dashboards]]）；010 还用硬编码种子 ID 列表回填，说明种子 ID 集合是跨迁移维护的约定。
- **FACT**：`audit_logs` 是数据库级只追加（触发器 RAISE ABORT），且普通重置必须保留审计历史（见 [[auth-rbac-audit]]）。
- **FACT**：`risk_notifications` 的防重索引在 `(risk_id, action_type, recipient_id, sent_at_ms)`。
- **FACT**：备份用 `VACUUM INTO` 在线热备（`scripts/db-backup.ts` + `POST /api/admin/db/backup`），恢复前自动建 `pre-restore-*` 安全快照并做 SHA-256 与完整性校验（`scripts/db-restore.ts`）。

Evidence:
- `db/migrations/010_dashboard_data_provenance.sql`
- `scripts/db-backup.ts` / `scripts/db-restore.ts`
- `tests/database_and_deployment.test.ts` 用例 3

## 已知运维真坑

**FACT**：异常中断可能造成 `haflow.sqlite-wal` 与主库失步（报 `database disk image is malformed`）。仓库内留有真实事故现场 `data/corrupted-20261128/`（隔离的坏库副本）。处置流程：先备份隔离 `data/haflow.sqlite*` 再重启恢复——见 `AGENTS.md` 真坑 8 与 [[gotchas]]。

Evidence:
- `AGENTS.md` §4.8
- `data/corrupted-20261128/`（实际存在于工作区）

相关页面：[[domain-model]]、[[analytics-dashboards]]、[[auth-rbac-audit]]
