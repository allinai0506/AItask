---
title: 系统架构与运行时
category: overview
tags: [architecture, startup, middleware, lifecycle]
updated: 2026-11-29
---

# 系统架构与运行时

## 分层与目录语义

**FACT**：单进程全栈单体，服务端分五层（`server/`）：

| 层 | 目录 | 职责 |
| --- | --- | --- |
| 入口 | `server.ts` → `server/runtimeEntry.ts` → `server/app.ts#createHAFlowApp` | 加载方式切换 / 安全校验 / 装配 |
| 业务 Skill | `server/skills/` | 七要素、调度规划、采集、验收等（调用 LLM 的业务技能，**非** Coding Agent 技能） |
| Agent 引擎 | `server/agents/` | DAG 调度、执行 Runtime、工具沙箱、风险监控、工作发现 |
| 集成层 | `server/connectors/` + `server/routes/` | 8 厂商适配、低代码工作流、事务一致性、集成/看板路由 |
| 安全与数据 | `server/security/` + `server/db/` + `server/llm/` | 认证/RBAC/审计、SQLite 封装/种子/备份、LLM 客户端 |

Evidence: `docs/ARCHITECTURE.md` §1（四层图）、`server/app.ts#createHAFlowApp`

## 启动装配顺序（FACT）

`startHAFlowServer`（`server/runtimeEntry.ts`）：

1. `validateRuntimeSecurityConfig`（生产校验失败**拒绝启动**）；生产另校验 `dist/index.html` 存在。
2. `createHAFlowApp`（`server/app.ts`）内按序：`new HAFlowDatabase`（构造函数内完成 PRAGMA → 迁移 → 种子）→ `SecurityService` → `TransactionManager` → Skills → `ConnectorManager` → `ExecutionRuntimeAndMasterAgent` → **`recoverPersistedExecutions()`**（在任何路由挂载前）→ `AutomatedRiskMonitor` / `WorkflowEngine` / `AnalyticsService` / `DeliverableAcceptanceReviewer`。
3. 注册唯一全局前置中间件 `express.json({limit:'12mb', verify→req.rawBody})`（rawBody 供 Webhook HMAC 验签，见 [[connectors-integrations]]）。
4. 注册 `/api` 路由（app.ts 内直接注册 + `createIntegrationAndAnalyticsRouter` 挂载集成/看板/发现子路由）→ 全局错误处理中间件。
5. 回到 runtimeEntry：注册 5 分钟风险巡检定时器（`unref()`，异常隔离）→ `http.createServer` → 生产挂 `express.static` + SPA fallback（显式放行 `/api/`），开发挂 Vite middleware → listen 0.0.0.0。

Evidence:
- `server/runtimeEntry.ts#startHAFlowServer`、`server/app.ts#createHAFlowApp`
- `server/agents/executionRuntime.ts#recoverPersistedExecutions`

## 中间件链的隐含知识（FACT）

- 全局错误处理器注册在静态资源/SPA fallback **之前**：静态阶段抛错不会进入 JSON 错误处理；畸形 JSON 一定被最前置的 `express.json` 接住（`entity.parse.failed` → 400）。
- `/api` 下未知路径无专门 404 兜底，会落到 Express 默认 404（SPA fallback 对 `/api/` 前缀 `next()` 放行）。
- **静态托管只存在于 runtimeEntry**：直接调用 `createHAFlowApp` 得到的 app 没有静态托管能力（README 的表述容易让人以为在 server.ts/app.ts 里）。
- `recoveryReport` 是启动时快照对象，`/health` 与 `/admin/db/status` 引用同一实例，不随运行期变化。

Evidence: `server/app.ts`（中间件与错误处理注册顺序）、`server/runtimeEntry.ts#startHAFlowServer`（静态/SPA 分支）、`tests/database_and_deployment.test.ts` 用例 5

## 生命周期（FACT）

- 停机：SIGTERM/SIGINT → 幂等 `gracefulShutdown`：置 `shuttingDown`（健康探针立即切 draining 503）→ 停巡检定时器 → 10s 强杀兜底 → 关 server/vite → `db.close()`（内部先 `wal_checkpoint(TRUNCATE)`）→ exit。`unhandledRejection` 仅记录；`uncaughtException` 走优雅停机退出码 1。
- 请求超时调优：`keepAliveTimeout=65s` / `headersTimeout=66s`。

Evidence: `server/runtimeEntry.ts#gracefulShutdown`（126-138 行信号注册）

## 部署形态

**FACT**：CI（`.github/workflows/ci.yml`，Node 22）串行执行 `npm ci → lint(tsc --noEmit) → build(vite + esbuild 双产物) → test`。生产启动 `NODE_ENV=production npm start`（node server.ts 加载 `dist/server-runtime.mjs`）。**必须从仓库根目录启动**——迁移 runner 以 `process.cwd()` 定位 `db/migrations`，否则静默跳过迁移（见 [[gotchas]]）。

Evidence:
- `.github/workflows/ci.yml`
- `package.json#scripts`
- `server/db/database.ts#runMigrations`
