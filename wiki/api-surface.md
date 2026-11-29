---
title: API 边界导览
category: dev
tags: [api, routes, permissions]
updated: 2026-11-29
---

# API 边界导览

> 本页刻意**不复制完整 API 清单**（易漂移）。逐条路由以 `server/app.ts` 与 `server/routes/integrationAndAnalyticsRoutes.ts` 为唯一事实源；本页只给出地图与横切语义。

## 路由组织（FACT）

- 主路由直接写在 `server/app.ts`（健康、管理端 DB、认证/RBAC、bootstrap/审计、任务/依赖/交付物、项目、信号、执行）。
- 集成与分析子路由集中在 `server/routes/integrationAndAnalyticsRoutes.ts`（风险、连接器、webhook、工作流、事务、看板、发现、人岗推荐），以 `createIntegrationAndAnalyticsRouter` 挂载到 `/api`。
- 错误语义统一走 `handleRouteError`（子路由）/ 全局错误中间件（app.ts）：`LLMConfigurationError`→503、消息含 `AUDIT_APPEND_ONLY`→403、`WebhookSignatureError`→401 等。

## 功能分组（FACT）

1. **健康**：`/api/health/live`、`/api/health/ready`、`/api/health`（无认证）。
2. **管理端 DB**：`/api/admin/db/status|backup|verify-backup`、`/api/admin/reset`（`org:manage`；生产重置 403）。
3. **认证/RBAC**：`/api/auth/*`（status/login/logout/change-password/claim-admin/me/directory/rbac-matrix）、`/api/rbac/roles*`、`/api/users/:id/role`（`org:manage`）。
4. **全量状态/审计**：`GET /api/bootstrap`（角色+部门过滤后的初始状态投影）、`/api/audit-logs*`（`audit:read`；写方法 405）。
5. **任务**：`/api/workitems*`（CRUD、recommend-assignees、plan、deliverables、ai-acceptance-review、accept）、`/api/dependencies*`、`/api/documents/parse`。
6. **项目**：`/api/projects*`（CRUD、members、eligible-members、status）。
7. **信号**：`/api/signals/ingest|upload-minutes|:id/analyze|convert|link-workitem|link-project|merge|ignore|transfer`。
8. **执行**：`/api/executions*`（start/advance/approve-step/fail/replan/pause/resume/retry/takeover、tools、invocations）。
9. **风险**：`/api/risks/scan`（`risk:scan`）、`/api/risks/:id/action`（`risk:manage`）、`/api/risks/notifications`。
10. **集成**：`/api/connectors/*`（catalog/diagnostics/test-mapping/writeback/send-message）、`POST /api/webhooks/:connectorCode`（**无 requireAuth**，双通道鉴权，见 [[connectors-integrations]]）。
11. **工作流/事务**：`/api/workflows*`、`/api/workflow-runs/:runId/approve`、`/api/transactions*`（consistency-check、reconcile-compensation）。
12. **看板/发现**：`/api/dashboards/*`、`/api/analytics/*`、`/api/discoveries/*`（analysis/synthesize/approve-project/approve-task/link-existing/ignore）、`/api/assignees/recommend`。

Evidence:
- `server/app.ts`（2680 行全部 app.get/post/patch/delete）
- `server/routes/integrationAndAnalyticsRoutes.ts`

## 横切语义（FACT，写新端点必读）

- 除健康探针、login/claim-admin/status、webhook 外，所有端点强制 `requireAuth`；多数再叠加 `requirePermission`（权限 29 项清单见 [[auth-rbac-audit]]）+ 对象级 `canRead*/canManage*` 校验。
- **仅 requireAuth 无权限动作、靠对象级校验的宽松端点**：`/documents/parse`、`/workitems/:id/ai-acceptance-review`、`/auth/directory`、`/bootstrap`、项目成员三端点、`/connectors/catalog`。新增端点应避免模仿这个模式，除非确有对象级校验兜底。
- 越权（403）本身写审计；请求体上限 12mb；幂等键可经 `Idempotency-Key` 头传入连接器出站端点。

**INFERENCE**：改任何路由的权限或新增路由，都会同时影响 `tests/rbac_isolation.test.ts` 与 `tests/e2e_scenarios.test.ts` Scenario 6 的断言面——先读这两个测试。
