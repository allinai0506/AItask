---
title: API 边界导览
category: dev
tags: [api, routes, permissions, cache]
updated: 2026-12-09
---

# API 边界导览

> 本页刻意**不复制完整 API 清单**（易漂移）。逐条路由以 `server/app.ts` 与 `server/routes/*.ts` 7 个模块化子路由为唯一事实源；本页只给出地图与横切语义。

## 路由组织（FACT）

服务端 `/api` 路由器由主文件与 **7 个模块化子路由** 组成：

| 文件 | 挂载函数 | 覆盖业务域 |
| --- | --- | --- |
| `server/app.ts` | 主路由直接定义 | 健康探针、管理端 DB 备份/演示包/重置、认证/会话/企微 OAuth、用户与角色基础管理、`/bootstrap`、全局检索 `/search`、审计日志、任务/依赖/交付物/验收、项目/成员、信号、执行引擎 |
| `server/routes/integrationAndAnalyticsRoutes.ts` | `createIntegrationAndAnalyticsRouter` | 风险巡检/通知、8 厂商+自定义连接器、**腾讯会议与泛微 OA 原生配置/拉取**、Webhook、低代码工作流、跨系统事务、四大看板与 AI 复盘/光伏周报洞察、AI 主动发现、人岗推荐 |
| `server/routes/knowledgeRoutes.ts` | `createKnowledgeHubRouter` | 知识库总览、带 OBO 密级封顶的检索、业务档案与 CSV 导入/别名识别、四桶文档、自然语言审查规则与 AI 反推、文书模板与槽位预览 |
| `server/routes/docStudioRoutes.ts` | `createDocStudioRouter` | 合规审查运行/条款处置/转整改待办（过七要素）、双模式文书底稿生成/编辑/删除 |
| `server/routes/goalAgentRoutes.ts` | `createGoalAgentRouter` | 自主排查可用技能目录、多轮自主排查发起（含 OBO 交集）、待批动作提案审批/驳回、记录删除 |
| `server/routes/platformAdminRoutes.ts` | `createPlatformAdminRouter` | 平台总览、自定义技能工厂 CRUD 与沙箱试跑、AI 治理策略/驾驶舱/策略模拟、零代码连接器动作模板 CRUD/预置导入/联调 |
| `server/routes/personalApprovalRoutes.ts` | `createPersonalApprovalRouter` | 个人审批画像与三层规则 CRUD、流程目录、规则试跑、自然语言编译、预审分流、批量签批、规则沉淀 |
| `server/routes/rbacGovernanceRoutes.ts` | `createRbacGovernanceRouter` | 子公司分级子管理员、资源级 ACL、ABAC 策略、双人复核治理设置与变更单审批、季度权限复核与一键回收、SoD 互斥规则、业务侧 JIT 临时提权 |

Evidence:
- `server/app.ts#createHAFlowApp`（7 个 `api.use(create*Router(...))` 挂载点与末尾 `API_NOT_FOUND` 404 处理器）
- `server/routes/*.ts`

## 横切中间件与错误语义（FACT，写新端点必读）

- **统一鉴权与权限**：除健康探针（`/health*`）、认证入口（`login/claim-admin/status/session/wecom`）与 Webhook（`/webhooks/:connectorCode`、`/webhooks/tencent-meeting`）外，全部端点强制 `requireAuth`，并按业务动作叠加 `requirePermission`（动作枚举以 `server/security/auditAndRbac.ts#ALL_PERMISSION_ACTIONS` 为准，见 [[auth-rbac-audit]]）与对象级 `canRead* / canManage*` / 密级校验。
- **宽松鉴权端点提醒**：少数端点仅挂 `requireAuth` 并依赖对象级校验或角色作用域过滤（如 `/documents/parse`、`/workitems/:id/ai-acceptance-review`、`/auth/directory`、`/bootstrap`、`/search`、`/connectors/catalog`、`/approval-agent/*`）。新增端点应优先声明显式 `requirePermission`。
- **代理安全状态码翻译**：当客户端传入 `X-HAFlow-Proxy-Safe-Errors: 1`（`src/services/apiClient.ts` 默认携带）时，`/api` 中间件会把 403/502/503/504 转换为 HTTP 422 并在响应头 `X-HAFlow-Original-Status` 保留原始状态码，避免上游代理吞掉 JSON 错误体。
- **服务端热读缓存**：白名单 GET 路径由 `server/http/responseCache.ts#HotReadResponseCache` 提供按用户+角色+库版本（`mutationVersion`/`rbacVersion`）隔离的弱 ETag、304 与预压缩 gzip；写操作后版本递增自动整表失效。
- **能力包开关与裁剪门禁**：`GET /api/system/capabilities`（公开只读元数据，含 `embed` 白名单摘要）与 `GET /api/health` 暴露当前 `HAFLOW_ENABLED_PACKS` 解析结果（`profileId`/`enabledPacks`/`disabledPacks`/`defaultModule`/`unknownTokens`）。未启用能力包对应的路由在 `/api` 入口门禁拦截并返回 HTTP `404`（`code: 'CAPABILITY_PACK_DISABLED'`），且 `/.well-known/webmcp.json` 随 `pack-aibase` 开关受控。
- **嵌入路由 CSP 隔离与免登票据**：`server/security/embedPolicy.ts#resolveEmbedSecurityPolicy` 解析 `HAFLOW_EMBED_ALLOWED_ORIGINS`（禁通配符 `*`，默认 `'self'`）；仅 `/embed` 与 `/embed/*` 响应下发 `Content-Security-Policy: frame-ancestors ...`，主应用 `/` 不受影响；外部单据预审走 `POST /api/approval-agent/embed-pre-review`（强制 `requireAuth`）；原位合规速查走 `POST /api/doc-studio/embed-quick-check`（`/embed/docstudio`，受 `pack-knowledge` 与 `doc:read` 控制）；预审台账/ROI 与采纳反馈闭环走 `GET /api/approval-agent/embed-ledger`、`POST /api/approval-agent/embed-ledger/:id/feedback` 与 `POST /api/approval-agent/embed-ledger/:id/distill-rule`（严格归属本人，越权 403 + 审计）；一次性短期免登票据走 `POST /api/auth/embed-ticket` 与 `POST /api/auth/embed-exchange`（`server/security/embedTicketService.ts#EmbedTicketService`，60 秒单次核销，支持 `embed_approval_card / embed_docstudio / copilot_sidepanel`）。
- **统一错误处理**：`handleRouteError` 与全局错误处理把 `LLMConfigurationError` → 503、`AUDIT_APPEND_ONLY` → 403、`WebhookSignatureError` → 401；越权 403 写入只追加审计；请求体上限 12MB；未知 `/api/*` 路径返回 JSON 404（`code: 'API_NOT_FOUND'`）。

Evidence:
- `server/app.ts`（`api.use` 响应包装、错误处理、`CAPABILITY_PACK_DISABLED`、`API_NOT_FOUND`）
- `server/security/embedPolicy.ts#resolveEmbedSecurityPolicy`
- `server/security/embedTicketService.ts#EmbedTicketService`
- `src/utils/capabilities.ts#resolveEnabledCapabilityPacks`
- `server/http/responseCache.ts#EXACT_CACHEABLE_PATHS / PREFIX_CACHEABLE_PATHS`
- `server/routes/integrationAndAnalyticsRoutes.ts#handleRouteError`

**INFERENCE**：新增或修改任何业务路由的权限，需同步关注 `tests/rbac_isolation.test.ts`、`tests/enterprise_rbac_phase*.test.ts` 与 `tests/performance_and_cache_consistency.test.ts` 的断言面。

相关页面：[[architecture]]、[[auth-rbac-audit]]、[[frontend]]
