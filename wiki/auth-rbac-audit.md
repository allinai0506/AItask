---
title: 认证、RBAC 与只追加审计
category: infra
tags: [auth, rbac, audit, security, session]
updated: 2026-11-29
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

- 4 个系统预置角色：`EXECUTIVE` / `DEPT_LEAD` / `INTEGRATION_ADMIN` / `MEMBER`；权限 **37 项**（`PermissionAction`，涵盖原 29 项 + 三员分立 `role:manage` + 数据导出 `data:export` + 知识库 `knowledge:read/write/delete` + 智能文档 `doc:read/write/delete`）。内置角色与自定义角色在数据库中的权限修改均**实时生效**（`resolvePermissionsForRole` 优先读取库中白名单权限，无有效项时才回退种子矩阵；`EXECUTIVE` 锁定保留 `org:manage` 与 `role:manage`）。
- **一人多角色（迁移 022 `user_roles`）**：单成员可同时绑定多个角色（`PATCH /api/users/:id/roles`），主角色同步冗余在 `users.role_id` 保持向后兼容；鉴权与行级数据范围按所拥全部角色**取并集**计算。
- **6 档企业级数据可见范围 + 多级部门树（迁移 022）**：`departments.parent_department_id` 支持无限级部门树（写入防自环/祖先环，删除防误删含子部门父节点）；`role_policies.data_scope` 升级为 6 档标准企业范围：`enterprise`（全企业）、`dept_and_sub`（本部门及全部下级子部门）、`department`（仅直属本部门）、`custom_departments`（自定义指定多部门 `custom_department_ids_json`）、`project`（严格仅参与项目 + 本人，不泄露同部门同事任务）、`self`（严格仅本人，彻底隔离同部门数据），并保留兼容档 `self_department` / `integration`。
- **三员分立（SoD）**：`role:manage`（角色定义与成员角色变更，安全保密员）与 `org:manage`（部门/成员组织属性/平台参数，系统管理员）、`audit:read`（只追加审计，安全审计员）彻底拆分；`PATCH /api/users/:id` 仅在变更角色时强制校验 `role:manage`。
- 路由门禁两层：`requireAuth` + `requirePermission(x)`（无权限 → 403 `FORBIDDEN` 且**拒绝本身写审计**）；再叠加对象级 `canRead*/canModify*/canManage*` 判定（统一经 `resolveEffectiveDataAccess` 计算，不再硬编码 `role.code === 'EXECUTIVE'`）。
- **跨部门隔离是应用层 JS 过滤，不是 SQL WHERE**：所有 DB reader 全表读取，隔离发生在 `filterBootstrapForAuth`（/bootstrap 的 17 类集合）与 `canReadWorkItem` 等函数。若"优化"成 SQL 层过滤必须同步迁移全部 can* 判定。
- 角色与成员保护：权限经 `VALID_PERMISSION_SET` 白名单过滤；系统角色禁删、有成员绑定 409；调整角色需保留至少一名在职 `EXECUTIVE`。项目级跨部门授权用 `project_members`（project_admin/editor/viewer）。

Evidence:
- `server/security/auditAndRbac.ts#ALL_PERMISSION_ACTIONS / resolvePermissionsForRole / resolveRolesForUser / resolveEffectiveDataAccess / filterBootstrapForAuth`
- `db/migrations/011_rbac_custom_roles_project_members_and_evidence_meta.sql`、`db/migrations/022_enterprise_rbac_phase1.sql`
- `tests/rbac_isolation.test.ts`（7 用例）、`tests/iteration_four_pillars.test.ts` 用例 3、`tests/enterprise_rbac_phase1.test.ts`（7 用例）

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
