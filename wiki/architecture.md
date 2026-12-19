---
title: 系统架构与运行时
category: overview
tags: [architecture, startup, middleware, cache, lifecycle]
updated: 2026-12-09
---

# 系统架构与运行时

## 分层与目录语义

**FACT**：单进程全栈单体，服务端按职责组织在 `server/` 下：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| 入口与 HTTP 底座 | `server.ts` → `server/runtimeEntry.ts` → `server/app.ts#createHAFlowApp` + `server/http/responseCache.ts` | 开发/生产加载切换、启动安全校验、依赖装配、热读 ETag/gzip 缓存与代理安全错误码转换 |
| 业务 Skill | `server/skills/` | 七要素门禁、动态拆解与选人、消息采集、文档解析（`.docx/.pdf`）、AI 验收辅审（业务 Skill，**非** Coding Agent 技能） |
| Agent 与智能体引擎 | `server/agents/` | DAG 调度、执行 Runtime、沙箱工具执行器、风险监控、AI 工作发现、目标自主智能体（`GoalAgentEngine`）、内置技能注册表（`EnterpriseSkillRegistry`）、个人审批代理（`PersonalApprovalAgentService`） |
| 知识、文书与平台治理 | `server/knowledge/` + `server/docstudio/` + `server/platform/` | 四桶知识库与别名档案、合规审查与零幻觉起草、自定义技能工厂/AI 治理策略、零代码连接器动作模板 |
| 集成、分析与检索 | `server/connectors/` + `server/analytics/` + `server/search/` + `server/routes/` | 8 厂商连接器（含泛微 E9 RSA / 腾讯会议原生协议）、低代码工作流、跨系统事务、经营看板、混合语义检索、7 个模块化 Express 子路由 |
| 安全、数据与 LLM | `server/security/` + `server/db/` + `server/llm/` + `server/demo/` | 认证/企微 OAuth/企业级 RBAC（密级/OBO/ACL/ABAC/SoD/JIT）/哈希链审计、SQLite 封装/迁移/热备/演示包、LLM 客户端 |

Evidence: `server/app.ts#createHAFlowApp`、`docs/ARCHITECTURE.md` §1

## 启动装配顺序（FACT）

`startHAFlowServer`（`server/runtimeEntry.ts`）：

1. `validateRuntimeSecurityConfig`（生产校验失败**拒绝启动**）；生产另校验 `dist/index.html` 存在。
2. `createHAFlowApp`（`server/app.ts`）内按序实例化：
   - `new HAFlowDatabase`（构造函数内完成 PRAGMA → 按序迁移 `001`~`026` → 种子）
   - `SecurityService` → `TransactionManager` → `FieldCollectionSkill` / `TaskSchedulingSkill` / `WorkDiscoveryEngine`
   - `ConnectorManager` → `ExecutionRuntimeAndMasterAgent` → **`recoverPersistedExecutions()`**（在任何路由挂载前完成中断检查点恢复）
   - `AutomatedRiskMonitor` / `WorkflowEngine` / `AnalyticsService`
   - `KnowledgeHubService` → `DocStudioService` → `WeaverOaService` → `ConnectorActionService` → `PlatformAdminService` → `EnterpriseSkillRegistry`（调用 **`registerOntoToolExecutor(runtime.toolExecutor)`** 将 5 个企业内置技能注入执行引擎白名单）
   - `GoalAgentEngine` / `PersonalApprovalAgentService` / `DeliverableAcceptanceReviewer` / `WeComOAuthService`
3. 注册唯一全局前置中间件 `express.json({ limit: '12mb', verify → req.rawBody })`（仅 URL 含 `webhook` 时缓存 `rawBody` 供 HMAC 验签）。
4. 在 `/api` 路由器首层挂载统一响应中间件：**代理安全错误转换**（仅当客户端传 `X-HAFlow-Proxy-Safe-Errors: 1` 时将 403/502/503/504 映射为 422 并在 `X-HAFlow-Original-Status` 保留原状态码）+ **`HotReadResponseCache`**（按 `userId|roleId|originalUrl|mutationVersion|rbacVersion|envSig` 缓存白名单 GET 响应，提供弱 `ETag`、304 与 ≥1KB 预压缩 gzip）。
5. 挂载 `app.ts` 内建路由及 7 个子路由（详见 [[api-surface]]），末尾挂载 `/api` 专属 JSON 404 兜底（`code: 'API_NOT_FOUND'`）与全局错误处理中间件。
6. 回到 `runtimeEntry`：注册 5 分钟风险巡检定时器（`unref()`，异常隔离）→ `http.createServer` → 生产挂 `express.static` + SPA fallback（显式放行 `/api/`），开发挂 Vite middleware → listen `0.0.0.0`。

Evidence:
- `server/runtimeEntry.ts#startHAFlowServer`
- `server/app.ts#createHAFlowApp`
- `server/http/responseCache.ts#HotReadResponseCache`
- `server/agents/enterpriseSkills.ts#registerOntoToolExecutor`

## 中间件链与缓存的隐含知识（FACT）

- **版本驱动自动失效**：`HotReadResponseCache` 监听 `db.mutationVersion` 与 `db.rbacVersion`（外加单用户角色/代理到期时间 `getNextExpiryMsForUser` 与 60s TTL 上限），任意业务写库或权限变更后自动整表清空缓存，避免脏读。
- **全局错误处理器在静态资源之前**：静态阶段抛错不会进入 JSON 错误处理；畸形 JSON 一定被最前置 `express.json` 接住（`entity.parse.failed` → 400）。
- **`/api` 未知路径返回 JSON 404**：`api.use` 末尾已显式返回 `{ error, code: 'API_NOT_FOUND' }`，不会落入前端 SPA HTML。
- **静态托管只存在于 `runtimeEntry`**：直接调用 `createHAFlowApp` 得到的 Express 实例无静态资源托管能力。
- `recoveryReport` 是启动时快照对象，`/health` 与 `/admin/db/status` 引用同一实例。

Evidence:
- `server/http/responseCache.ts#tryServe / storeAndSend / ensureFreshGeneration`
- `server/app.ts`（`api.use` 中间件顺序与 `API_NOT_FOUND` 处理器）
- `tests/performance_and_cache_consistency.test.ts`、`tests/database_and_deployment.test.ts`

## 生命周期与部署形态（FACT）

- **优雅停机**：SIGTERM/SIGINT → 幂等 `gracefulShutdown`：置 `shuttingDown`（健康探针 `/health/live`、`/health/ready`、`/health` 立即返回 503 `draining`）→ 停巡检定时器 → 10s 强杀兜底 → 关 server/vite → `db.close()`（内部先 `wal_checkpoint(TRUNCATE)`）→ exit。请求超时：`keepAliveTimeout=65s` / `headersTimeout=66s`。
- **部署**：CI（`.github/workflows/ci.yml`，Node 22）串行执行 `npm ci → lint(tsc --noEmit) → build(vite + esbuild 双产物) → test`。生产启动 `NODE_ENV=production npm start`（`node server.ts` 加载 `dist/server-runtime.mjs`）。**必须从仓库根目录启动**——迁移 runner 以 `process.cwd()` 定位 `db/migrations`。
- **能力包按需裁剪（`HAFLOW_ENABLED_PACKS`）**：`src/utils/capabilities.ts#resolveEnabledCapabilityPacks` 定义 6 个能力包（`core` 必选、`pack-approval`、`pack-tasks`、`pack-knowledge`、`pack-agents`、`pack-aibase`）及预设档位（`full`、`e9-lite`、`approval-only`、`knowledge-only`）。`createHAFlowApp` 在服务端按配置跳过禁用域路由器挂载并对禁用前缀返回 `404 CAPABILITY_PACK_DISABLED`（未知 token 安全忽略并报告于 `unknownTokens`，绝不静默全开）；前端通过公开接口 `GET /api/system/capabilities` 与 `/api/bootstrap` 同步能力集，动态裁剪导航菜单、预加载与系统管理页签。面向泛微 OA E9 客户的单容器精简部署位于 `deploy/e9-lite/docker-compose.yml`。

Evidence:
- `server/runtimeEntry.ts#gracefulShutdown`
- `src/utils/capabilities.ts#resolveEnabledCapabilityPacks`
- `server/app.ts#createHAFlowApp`
- `deploy/e9-lite/docker-compose.yml`
- `.github/workflows/ci.yml`、`package.json#scripts`、`server/db/database.ts`

相关页面：[[api-surface]]、[[data-model]]、[[frontend]]、[[gotchas]]
