---
title: 前端架构
category: dev
tags: [frontend, react, zustand, session]
updated: 2026-11-29
---

# 前端架构

## 结构（FACT）

- 入口 `src/main.tsx` → `src/App.tsx`：会话门禁组件——无会话渲染 `LoginView`，有会话渲染 `AppShell` 包裹 `renderModule()`；模块切换是 `activeModule`（`NavModule` 10 值）驱动的 switch，**无路由库、无 URL 路由**。
- 10 个业务模块视图在 `src/components/modules/`：Dashboard、Inbox、Discovery、Projects、WorkItems、Agents、Risks、Analytics、Integrations、Organization；另有 `WorkflowCanvas`（可视化流程画布，节点位置持久化到 SQLite）与若干原型面板（`DirectorySyncAndSsoPanel`、`BridgeAndStoragePanel`、`GlobalSemanticSearchModal`、`AgentRulesLearningPanel`——为 UI 原型性质，见下"UNKNOWN"）。
- 状态集中在 `src/store/useAppStore.ts`（Zustand 单 store）。

Evidence:
- `src/App.tsx#renderModule`（switch）
- `src/types/domain.ts#NavModule`
- `tests/iteration_four_pillars.test.ts` 用例 5（WorkflowCanvas 位置持久化）

## 数据流（FACT）

- 所有业务数据经 `src/services/apiClient.ts#apiRequest` 调用 `/api/*`，Bearer Token **仅存内存**（`memoryAuthToken`，模块级变量），绝不写 localStorage/sessionStorage（安全红线 2.1）。
- 核心刷新模式是**"变更后全量 bootstrap"**：store 中几乎所有 mutation 动作成功后调用 `refreshBootstrap()` 拉取 `/bootstrap` 全量状态（按角色/部门过滤后的服务端投影），而非增量 patch。
- 401 处理有防陈旧机制：`sessionEpoch` 单调递增计数器 + token 比对，保证 401 后在途的 `refreshBootstrap` 不会把旧数据写回 store，也不会用旧 token 的 401 登出已重新登录的新会话；非会话类 401（Webhook 签名错误、改密旧密码错误）不会触发登出。
- 多端：`ViewportMode = 'pc' | 'mobile' | 'pda'`，PDA 工业端走同一 Web 响应式界面（高对比），无原生 SDK（协议边界见 `AGENTS.md` §7）。

Evidence:
- `src/services/apiClient.ts`（token 内存存储、sessionInvalidated 判定、stale token 比对）
- `src/store/useAppStore.ts#refreshBootstrap`、`#sessionEpoch`（session epoch 注释）
- `tests/frontend_auth_401.test.ts`（4 个用例逐一固化上述 401 语义）

## 易误解点

- **FACT**：`src/data/seed*.ts` 虽在 `src/` 下，但**不是前端 mock**——它们是服务端种子数据源，由 `server/db/seedBootstrap.ts` 导入并写入 SQLite；前端不引用。目录位置有误导性。
  Evidence: `server/db/seedBootstrap.ts` 顶部 import
- **FACT**：前端对"成功/失败"必须如实展示后端的 fail-closed 语义（`503`/`待配置连接器`/`等待执行器`），不允许前端美化（RULES.md 前端红线 3）。

## UNKNOWN

- `DirectorySyncAndSsoPanel`、`GlobalSemanticSearchModal`、`AgentRulesLearningPanel`、`BridgeAndStoragePanel` 等原型面板与后端的接通程度（最近一次 commit 0e621eb 标注为 "frontend prototype UI"），未逐一核对其是否调用真实 API。
