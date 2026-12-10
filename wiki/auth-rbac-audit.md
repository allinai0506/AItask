---
title: 认证、RBAC 与只追加审计
category: infra
tags: [auth, rbac, audit, security, session]
updated: 2026-12-09
---

# 认证、RBAC 与只追加审计

## 认证（FACT）

- **密码**：每用户独立 16 字节随机盐 + `scrypt`，存 `scrypt$salt$hash`；旧静态盐（`haflow-v2-enterprise`）哈希在登录成功时**透明迁移**为新格式并写审计。
- **失败锁定**：按「输入标识符小写」计数（非用户 id），15 分钟窗口内 5 次失败锁定 15 分钟，持久化在 `auth_login_attempts` 表；锁定返回 429 `AUTH_LOCKED`。已知弱点：知道他人邮箱即可触发其锁定窗口（见 [[gotchas]]）。
- **会话**：签发 `hf1.<payload>.<hmac>` 服务端 HMAC-SHA256 签名令牌（优先使用 `SESSION_SECRET`，其次由 `ADMIN_INITIAL_PASSWORD` 派生，兜底进程随机 32 字节密钥）；登录与企微换票同时通过 `Set-Cookie` 下发 `HttpOnly` Cookie（`haflow_session`，HTTPS 代理下附带 `Secure; SameSite=None; Partitioned`），前端刷新通过 `GET /api/auth/session` 自动恢复内存令牌（依然不写 `localStorage`/`sessionStorage`）。库中仅存 SHA-256 哈希（`sessions.token_hash` 为 PRIMARY KEY）；绝对超时 `SESSION_TTL_MINUTES`（默认 480），空闲超时 `SESSION_IDLE_MINUTES`（默认 120，滑动窗口，touch 有 60 秒节流）。在 Cloud Run 等无持久盘容器冷启动导致 `sessions` 表为空时，合法未过期签名令牌会自动回填 `sessions` 并恢复登录态。
- **注销/改密/过期**：统一写 `sessions.revoked_at` 墓碑标记（禁止已注销或超时令牌被签名逻辑重新水合），并清除 `haflow_session` Cookie；改密保留当前会话、吊销其余全部。
- **生产防护**：演示账号禁用（403 `DEMO_ACCOUNT_DISABLED_IN_PRODUCTION`）、弱密码黑名单拦截（403 `WEAK_PASSWORD_BLOCKED`）、`ADMIN_INITIAL_PASSWORD` ≥12 位强校验 + 一次性 `claim-admin` 认领路径（仅 usr-shen、仅首次）。
- **企业微信 OAuth2 扫码登录**：服务端实现 `GET /api/auth/wecom/url` → `open.work.weixin.qq.com/wwopen/sso/qrConnect` → `GET /api/auth/wecom/callback`（调用 `qyapi.weixin.qq.com` `gettoken` + `auth/getuserinfo` + `user/get`）→ 匹配本地启用员工 → 签发 60 秒一次性 `exchangeCode`（绝不通过 `postMessage` 明文传递 Bearer Token）→ `POST /api/auth/wecom/exchange` 换取真实服务端会话并写只追加审计；未配 `WECOM_CORP_ID`/`WECOM_AGENT_ID`/`WECOM_AGENT_SECRET` 时严格 Fail-Closed 返回 503。

Evidence:
- `server/security/auditAndRbac.ts#login / createSessionForUser / resolveSession / logout / changePassword / claimProductionAdmin`
- `server/security/wecomOAuth.ts#WeComOAuthService`
- `server/db/seedBootstrap.ts#hashPasswordWithSalt / hashLegacyPassword`
- `db/migrations/006_auth_hardening.sql`
- `tests/auth_security.test.ts`（用例 1~7）、`tests/wecom_oauth.test.ts`

## 身份边界（结构性忽略）

**FACT + 关键红线**：服务端**不存在**任何读取 `X-User-Id`/`X-Role`/`body.actorId` 的代码路径——防冒充不是靠拦截代码，而是靠「所有路由强制 `requireAuth` + actor 一律取 `req.auth.user`」这一**缺省安全**约定（由 `tests/auth_security.test.ts` 用例 7 固化）。**新增路由若直接信任 body.actorId 将绕过该保证**。

Evidence:
- `server/security/auditAndRbac.ts#requireAuth`（支持 `Authorization: Bearer` 与 `haflow_session` HttpOnly Cookie，Cookie 写请求强制同源 `Origin` / `X-Requested-With` CSRF 校验）
- `tests/auth_security.test.ts` 用例 7~8（伪造头/actorId 全部落真实身份审计；冷启动恢复与 Cookie CSRF 校验）

## RBAC（FACT）

- 4 个系统预置角色：`EXECUTIVE` / `DEPT_LEAD` / `INTEGRATION_ADMIN` / `MEMBER`；权限动作清单由 `ALL_PERMISSION_ACTIONS` 定义（当前 **38 项**，涵盖原 29 项 + 三员分立 `role:manage` + 敏感字段 `field:sensitive_read` + 数据导出 `data:export` + 知识库 `knowledge:read/write/delete` + 智能文档 `doc:read/write/delete`）。内置角色与自定义角色在数据库中的权限修改均**实时生效**（`resolvePermissionsForRole` 优先读取库中白名单权限，无有效项时才回退种子矩阵；`EXECUTIVE` 锁定保留 `org:manage` 与 `role:manage`）。
- **一人多角色（迁移 022 `user_roles`）**：单成员可同时绑定多个角色（`PATCH /api/users/:id/roles`），主角色同步冗余在 `users.role_id` 保持向后兼容；鉴权与行级数据范围按所拥全部角色**取并集**计算。
- **6 档企业级数据可见范围 + 多级部门树（迁移 022）**：`departments.parent_department_id` 支持无限级部门树（写入防自环/祖先环，删除防误删含子部门父节点）；`role_policies.data_scope` 升级为 6 档标准企业范围：`enterprise`（全企业）、`dept_and_sub`（本部门及全部下级子部门）、`department`（仅直属本部门）、`custom_departments`（自定义指定多部门 `custom_department_ids_json`）、`project`（严格仅参与项目 + 本人，不泄露同部门同事任务）、`self`（严格仅本人，彻底隔离同部门数据），并保留兼容档 `self_department` / `integration`。
- **三员分立（SoD）**：`role:manage`（角色定义与成员角色变更，安全保密员）与 `org:manage`（部门/成员组织属性/平台参数，系统管理员）、`audit:read`（只追加审计，安全审计员）彻底拆分；`PATCH /api/users/:id` 仅在变更角色时强制校验 `role:manage`。
- 路由门禁两层：`requireAuth` + `requirePermission(x)`（无权限 → 403 `FORBIDDEN` 且**拒绝本身写审计**）；再叠加对象级 `canRead*/canModify*/canManage*` 判定（统一经 `resolveEffectiveDataAccess` 计算，不再硬编码 `role.code === 'EXECUTIVE'`）。
- **跨部门隔离是应用层 JS 过滤，不是 SQL WHERE**：所有 DB reader 全表读取，隔离发生在 `filterBootstrapForAuth`（/bootstrap 的 17 类集合）与 `canReadWorkItem` 等函数。若"优化"成 SQL 层过滤必须同步迁移全部 can* 判定。
- 角色与成员保护：权限经 `VALID_PERMISSION_SET` 白名单过滤；系统角色禁删、有成员绑定 409；调整角色需保留至少一名在职 `EXECUTIVE`。项目级跨部门授权用 `project_members`（project_admin/editor/viewer）。
- **Phase 2 完整企业权限治理（迁移 023/024）**：支持数据密级分级（`public`/`confidential`/`top_secret`）与字段脱敏（`field:sensitive_read`）、临时角色有效期（`user_roles.expires_at`）、单跳请假代理委托（`permission_delegations`，自动剔除三员治理权限且密级封顶机密）、子公司分级子管理员（`delegated_sub_admins`）、单条资源 ACL 白/黑名单与 ABAC 规则（`resource_access_rules` / `abac_policies`）、高危权限双人复核审批流（`permission_change_requests`，强制四眼原则禁止自批）及季度权限复核一键回收（`access_review_campaigns`）。
- **Phase 3 优先一（迁移 025）**：
  - **角色互斥规则（SoD 硬拦截）**：`sod_conflict_rules` 内置三员互斥（`org:manage` ⊥ `role:manage` ⊥ `audit:read`）并支持自定义 `role_pair` / `permission_pair`，在建人、改角、权限变更单、代理委托全入口返回 `409 SOD_CONFLICT` 并记审计。
  - **组织增强 + 外包隔离 + JML 一键清权**：`users` 扩展 `secondary_department_ids_json`、`direct_manager_id`（防环校验）与 `employment_type`（`internal`/`external`；外包协作者在通讯录、任务与全局知识库强制隔离）；`GET /api/users/:id/derived-access` 预览衍生权限，`PATCH /api/users/:id` 支持 `cleanupDerivedAccess` 调岗/离职一键清权。
  - **按人绑定角色作用域（Scoped Role Binding）**：`user_roles.scope_department_ids_json` 允许同一角色授给不同人时各自独立绑定管辖部门子树，彻底避免角色爆炸。
- **Phase 3 优先二（迁移 026）**：
  - **AI 智能体 OBO 权限继承与密级封顶**：`agents.max_confidentiality_level`（默认 `confidential`）与 `agents.enforce_caller_obo`（默认 `1`），`knowledge_documents.confidentiality_level`（默认 `public`）；`SecurityService.resolveAgentOboBoundaryForAgentId` 实时计算 `有效权限 = 调用人有效权限 ∩ 智能体密级上限`，在 `POST /api/executions/start`（403 `FORBIDDEN` 并写入只追加审计）、`EnterpriseSkillRegistry`、`GoalAgentEngine` 及 `GET /api/knowledge/search?agentId=...` 全面硬拦截。
  - **业务侧 JIT 一键自助提权 + 动态防泄密水印**：`POST /api/rbac/jit-requests` 允许任意登录员工按单条资源或非治理业务角色发起 24h/72h/7d 限时提权（自动禁申 `EXECUTIVE` 与三员角色、叠加 SoD 校验，直连双人复核审批流，到期自动回收）；前端敏感治理/知识/分析视图挂载动态 SVG 防泄密水印，CSV/JSON 导出统一附带溯源防泄密水印头。

Evidence:
- `server/security/auditAndRbac.ts#ALL_PERMISSION_ACTIONS / resolvePermissionsForRole / resolveRolesForUser / resolveEffectiveDataAccess / evaluateSodConflicts / resolveAgentOboBoundaryForAgentId / filterBootstrapForAuth`
- `server/routes/rbacGovernanceRoutes.ts`（`/rbac/sod-rules`、`/rbac/jit-requests`、`/rbac/change-requests`、`/rbac/sub-admins`、`/rbac/resource-acls`、`/rbac/abac-policies`、`/rbac/access-reviews`）
- `server/knowledge/knowledgeService.ts` & `server/routes/knowledgeRoutes.ts` & `server/agents/enterpriseSkills.ts` & `server/app.ts`（`/agents/:id/obo-boundary`、`/agents/:id/security-policy`、`/executions/start`）
- `db/migrations/011_rbac_custom_roles_project_members_and_evidence_meta.sql`、`022_enterprise_rbac_phase1.sql`、`023_enterprise_rbac_phase2.sql`、`024_enterprise_rbac_phase2_complete.sql`、`025_enterprise_rbac_phase3_p1.sql`、`026_enterprise_rbac_phase3_p2.sql`
- `tests/rbac_isolation.test.ts`、`tests/enterprise_rbac_phase1.test.ts`、`tests/enterprise_rbac_phase2.test.ts`、`tests/enterprise_rbac_phase2_complete.test.ts`、`tests/enterprise_rbac_phase3_p1.test.ts`、`tests/enterprise_rbac_phase3_p2.test.ts`

## 只追加审计（FACT，三层防篡改）

1. **数据库层**：`audit_logs` 上 `BEFORE UPDATE/DELETE` 触发器 `RAISE(ABORT)`（迁移 007）——物理禁改禁删。
2. **路由层**：`PUT/PATCH/DELETE /audit-logs*` 一律 405 `AUDIT_APPEND_ONLY`，且篡改企图本身会写一条新审计（审计系统以只追加方式记录对它自己的攻击）。
3. **哈希链**：每行 `entry_hash = SHA-256(各字段|prev_hash)`，链根 `GENESIS`，prevHash 取"最后一条有哈希的行"（按 rowid）；`verifyAuditLogIntegrity` 校验触发器存在 + 逐行重算。**链序按 rowid（插入序），展示按 timestamp DESC**——同秒多条时两者不同。007 之前的遗留行无哈希、校验时跳过，`chainedCount < totalCount` 是合法状态。
4. **重置保护**：`resetToSeedData` 的删除清单明确不含 `audit_logs`（返回 `preservedAuditCount`）；生产重置被路由与 DB 双重 403。

Evidence:
- `db/migrations/007_audit_security_append_only.sql`
- `server/db/database.ts#computeAuditEntryHash / insertAuditLog / verifyAuditLogIntegrity / resetToSeedData`
- `server/app.ts#blockAuditMutation`
- `tests/audit_security.test.ts`（4 用例）

## 生产安全校验（FACT）

`validateRuntimeSecurityConfig` 在启动时强制：11 个密钥环境变量不得为占位符（`my_*/change_me/placeholder/...` 正则）、禁止 `:memory:`、`ADMIN_INITIAL_PASSWORD` ≥12 位且非弱密码；失败**拒绝启动**。注意有两套弱密码黑名单不完全重合（`KNOWN_WEAK_PASSWORDS` vs `WEAK_PRODUCTION_PASSWORDS`），见 [[gotchas]]。

Evidence:
- `server/security/runtimeConfig.ts#validateRuntimeSecurityConfig / isPlaceholderSecretValue / readConfiguredSecret`
- `server/runtimeEntry.ts#startHAFlowServer`（启动安全校验段）
- `tests/database_and_deployment.test.ts` 用例 4

## 隐含知识

- `sessions` 表完全不经 `database.ts` 封装——`SecurityService` 直接 `db.prepare` 穿透操作 `sessions` 与 `auth_login_attempts`（隐藏耦合点）。演示重置不清理 `sessions`（重置后登录态保留）。
- `sessions.revoked_at` 用于记录主动注销、改密吊销与超时失效墓碑，防止已失效的签名令牌被无状态恢复。
- 权限即时生效：`resolveSession` 每请求重载 user/role 并重算权限。

Evidence:
- `server/security/auditAndRbac.ts#login/logout/revokeAllSessionsForUser/resolveSession`（内部直连 SQL）
- `server/db/database.ts#resetToSeedData`（表清单）

相关页面：[[architecture]]、[[data-model]]、[[gotchas]]
