---
title: 前端架构
category: dev
tags: [frontend, react, zustand, keep-alive, cache, session]
updated: 2026-12-09
---

# 前端架构

## 结构与双模式工作台（FACT）

- 入口 `src/main.tsx` → `src/App.tsx`：会话门禁组件——当路径匹配去壳嵌入轻路由 `/embed/approval-card`（`isEmbedApprovalCardRoute`）时，直接懒加载渲染 `src/components/embed/EmbedApprovalCardView.tsx`（不加载 `AppShell`、`LoginView` 或主工作台预请求）；其余路径无会话渲染 `LoginView`，有会话渲染 `AppShell` 与 `SecurityWatermarkOverlay`，由 Zustand 中 `activeModule`（`NavModule` 共 **15 个枚举值**）控制视图。
- **15 个模块与 KeepAlive 渲染**：`App.tsx` 不再用销毁重建式 `switch`，而是通过 `KeepAliveModuleSlot` + `ModuleVisibilityProvider`（`src/utils/moduleVisibility.tsx`）对访问过的模块做 CSS `hidden` 保活，避免切换菜单丢失表单/筛选状态，并支持按菜单悬停预加载（`src/utils/modulePreload.ts`）。
- **双工作台模式**（`AppShell.tsx`）：支持 `workspaceMode = 'executive' | 'full'` 切换。高管精简模式聚焦 5 个核心入口（今日工作台、合规审查与文书、分类知识文档库、AI 专项排查、经营复盘与报表）；完整模式按「工作与消息入口 / 任务执行与风控 / 报表与系统治理」分组展示全部业务模块，并已统一双模式菜单命名、移除与 `systemAdmin` 内部标签页重复的独立后台入口（`integrations`、`organization` 已收口进 `SystemAdminConsoleView` 内嵌页签，但仍保留 `NavModule` 以便深链跳转）。
- **能力包动态裁剪**（`HAFLOW_ENABLED_PACKS`）：`useAppStore` 在 `checkAuthStatus` 与 `refreshBootstrap` 中同步 `GET /api/system/capabilities`；`App.tsx` KeepAlive 槽位、`AppShell.tsx` 导航与顶部「新建任务」按钮、`modulePreload.ts` 预加载及 `SystemAdminConsoleView.tsx` 页签与总览卡片均按 `enabledPacks` 动态裁剪，在 `e9-lite` 模式下自动以 `approvalagent` 为默认落地页且零 404 预请求。

Evidence:
- `src/App.tsx`（`KeepAliveModuleSlot`、`SecurityWatermarkOverlay`、`isEmbedApprovalCardRoute`）
- `src/components/embed/EmbedApprovalCardView.tsx`
- `src/components/layout/AppShell.tsx`（`EXECUTIVE_NAV_GROUPS`、`NAV_GROUPS`、`workspaceMode`）
- `src/utils/capabilities.ts#resolveEnabledCapabilityPacks`
- `src/types/domain.ts#NavModule`、`src/utils/modulePreload.ts`

## 数据流、前端缓存与 401/会话恢复（FACT）

- **内存 Token + HttpOnly Cookie 刷新恢复**：Bearer Token 仅存模块级内存变量 `memoryAuthToken`（`src/services/apiClient.ts`），绝不写入 `localStorage`/`sessionStorage`（红线 RULES.md 2.1）；刷新页面时通过 `GET /api/auth/session`（携带服务端下发的 `HttpOnly` Cookie）无感恢复内存 Token。
- **客户端缓存与服务端 ETag 协同**（`src/services/apiClient.ts`）：
  - 对白名单 GET（TTL 60s）及只读预审 `POST /approval-agent/pre-review`（`useAi:false, persistHits:false`，TTL 45s）做按 Token 隔离的内存缓存与并发去重（`inFlightRequests`），提供 `peekApiCache` 0ms 首屏直出；
  - 结合 `If-None-Match` / `304` 复用 `etagCache`；
  - 任何写操作自动递增 `cacheGeneration` 并清空 `responseCache`；页面强制刷新时须传 `{ skipCache: true }`。
  - 请求默认携带 `X-Requested-With: HAFlow`（Cookie 写请求 CSRF 校验）与 `X-HAFlow-Proxy-Safe-Errors: 1`。
- **刷新模式与 401 防陈旧**：核心业务 store（`src/store/useAppStore.ts`）采用变更后 `refreshBootstrap()` 投影刷新；通过 `sessionEpoch` 单调计数 + token 比对防止陈旧响应覆盖或误登出新会话；非会话类 401（Webhook 验签/旧密码错）不触发登出。
- **多端响应**：`ViewportMode = 'pc' | 'mobile' | 'pda'`，PDA 为 Web 响应式高对比界面，无原生硬件 SDK。

Evidence:
- `src/services/apiClient.ts`（`peekApiCache`、`apiRequest`、`invalidateApiCache`、`isSessionUnauthorizedError`）
- `src/store/useAppStore.ts#refreshBootstrap / sessionEpoch`
- `tests/frontend_auth_401.test.ts`、`tests/performance_and_cache_consistency.test.ts`

## 已核实的辅助面板真实接通状态（FACT，替换早期 UNKNOWN）

早期 Wiki 曾将 4 个辅助面板标为"原型未核对"，经代码逐一核实如下：
1. **`GlobalSemanticSearchModal`（`src/components/shared/GlobalSemanticSearchModal.tsx`，`⌘K` 面板）**：**真实接入后端** `GET /api/search`（`server/search/hybridSearch.ts`，基于词元与 7 组概念簇的本地混合检索，含权限过滤），最近访问记录存 `localStorage`。
2. **`AgentRulesLearningPanel`（`src/components/modules/AgentRulesLearningPanel.tsx`）**：**真实落库**到 `agent_distilled_rules`（迁移 012），支持发布/停用/删除与一键提炼；样本池将实时证据/事件/驳回审批与 2 条内置 `BASELINE_SAMPLES` 合并展示。
3. **`DirectorySyncAndSsoPanel`（`src/components/modules/DirectorySyncAndSsoPanel.tsx`）**：**配置与增量落库均为真实 SQLite 写入**（`extension_configs` + 真实写入部门/用户并写审计），但差异预览列表在无外部通讯录实时凭据时展示组件内静态 `SAMPLE_DIFFS`。
4. **`BridgeAndStoragePanel`（`src/components/modules/BridgeAndStoragePanel.tsx`）**：DB 状态（`/admin/db/status`）、在线热备（`/admin/db/backup`）、网桥参数保存（`extension_configs`）与推送采样信号均为真实后端调用；仅「校验索引」按钮当前为纯前端 toast 提示。

Evidence:
- `src/components/shared/GlobalSemanticSearchModal.tsx`、`server/search/hybridSearch.ts`
- `src/components/modules/AgentRulesLearningPanel.tsx`、`DirectorySyncAndSsoPanel.tsx`、`BridgeAndStoragePanel.tsx`
- `db/migrations/012_governance_configs_and_distilled_rules.sql`、`tests/p2_persistence_and_search.test.ts`

## 易误解点（FACT）

- `src/data/seed*.ts` 虽位于 `src/` 下，但**不是前端 mock**——它们是服务端种子数据源，由 `server/db/seedBootstrap.ts` 导入并写入 SQLite；前端不引用。
- 前端对后端 Fail-Closed 语义（`503` / `待配置连接器` / `等待执行器`）必须如实展示，禁止美化为成功。

Evidence: `server/db/seedBootstrap.ts`、`RULES.md`

相关页面：[[api-surface]]、[[auth-rbac-audit]]、[[analytics-dashboards]]、[[gotchas]]
