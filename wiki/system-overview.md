---
title: 系统概览
category: overview
tags: [overview, haflow, stack, boundary]
updated: 2026-12-09
---

# 系统概览

## HAFlow 是什么

**FACT**：HAFlow 是一个 AI Native 企业任务中枢——它不替代企业现有 IM/OA/ERP 系统，而是作为跨系统的统一调度、知识合规与治理中枢，把散落在钉钉、飞书、企业微信、SAP、用友、金蝶、泛微 OA、腾讯会议等渠道的工作信号与企业知识资产，闭环转化为可核验、可追踪、可复盘的组织交付结果。

系统覆盖两条互相耦合的业务主链：
1. **任务执行与治理主链**：多源信息接入 → 严格七要素核验（[[seven-elements-gate]]）→ AI 主动工作发现（[[ai-work-discovery]]）→ 项目与任务治理（[[work-item-lifecycle]]）→ DAG 调度与受控工具执行（[[agent-execution]]）→ 风险监控（[[risk-monitoring]]）→ 跨系统事务一致性（[[connectors-integrations]]）→ 人工终审验收与个人审批代理（[[personal-approval-agent]]）→ 经营复盘与四大真实数据看板（[[analytics-dashboards]]）。
2. **知识合规与自主智能体主链**：企业分类知识库（[[knowledge-hub]]）→ 合同/标书合规审查与零幻觉文书起草（[[doc-studio]]）→ 目标驱动自主排查、技能工厂、零代码连接器动作模板与 AI 治理熔断（[[goal-agent-and-skills]]），所有高风险落单动作均回流至七要素与人工审批闭环。

Evidence:
- `README.md`、`docs/ARCHITECTURE.md`、`metadata.json`
- `server/app.ts#createHAFlowApp`（装配的全部业务引擎与 7 个子路由模块）

## 技术栈与运行形态

**FACT**：
- 全栈单体：一个 Node.js 进程同时承载 Express API 与前端（生产托管 `dist/` 静态资源，开发内嵌 Vite middleware）。
- 后端 Node.js 22 + Express 4 + TypeScript，开发期 `tsx` 直跑，生产 `esbuild` 打包为 `dist/server-runtime.mjs`。
- 持久化只有一个 SQLite 文件（`node:sqlite`，WAL + `foreign_keys=ON` + `synchronous=FULL`），无外部数据库依赖；当前已演进至 `026` 号迁移（见 [[data-model]]）。
- 前端 React 19 + Vite + Tailwind v4 + Zustand，无路由库（15 个业务模块通过应用状态与 KeepAlive 槽位切换，提供高管工作台/完整工作台双模式，见 [[frontend]]）。
- 服务端与前端均有读缓存/ETag 协同（`HotReadResponseCache` + `apiClient` TTL/ETag），以及基于混合词元/概念簇的全局检索（`server/search/hybridSearch.ts`）。
- 测试分两层：Node.js 内置测试运行器（`tsx --test tests/*.test.ts`）+ Playwright 真实浏览器端到端套件（`tests/browser/`，见 [[testing]]）；CI 串行执行 `lint → build → test`。

Evidence:
- `package.json#scripts`
- `server.ts#loadRuntimeEntry`、`server/runtimeEntry.ts#startHAFlowServer`
- `server/http/responseCache.ts#HotReadResponseCache`
- `tests/database_and_deployment.test.ts`、`playwright.config.ts`

## 系统边界（诚实声明）

**FACT**：系统有一套强制的"诚实边界"语义，贯穿所有 AI 与外部集成能力——**无凭据时绝不伪造成功**：
- 大模型未配置：所有依赖 LLM 的接口一律 `503 LLM_NOT_CONFIGURED`；但知识检索、零幻觉模板直填、个人审批规则确定性预审等非 LLM 路径可独立工作。
- 连接器缺凭据：返回 `delivered: false, mode: 'external_env_required'`；泛微 Ecology 9 与腾讯会议均已实现真实协议签名/加密客户端，但在缺失企业凭据时仍严格返回 `external_env_required`。
- Agent 步骤无执行器：状态标 `等待执行器`，不标成功。
- 风险通知：只有外部系统确认回执才记 `发送成功`，否则 `待配置连接器` / `发送失败`。
- 看板：演示种子数据带 `data_origin='seed_demo'` 标记，与真实经营数据隔离。

Evidence:
- `server/llm/llmClient.ts#LLMConfigurationError`（statusCode=503）
- `server/agents/toolExecutor.ts#executeStepTool`（waiting_executor 分支）
- `server/agents/riskMonitor.ts#dispatchRiskNotification`
- `server/connectors/weaverOaService.ts`、`server/connectors/tencentMeetingService.ts`
- `db/migrations/010_dashboard_data_provenance.sql`、`RULES.md`

**INFERENCE**："诚实边界"不是文档口号而是代码强制行为，相关断言遍布核心测试集（如 `e2e_scenarios.test.ts`、`risk_monitor.test.ts`、`workflows.test.ts`、`agent_execution_runtime.test.ts`、`goal_agent.test.ts`、`weaver_oa_real_integration.test.ts`、`tencent_meeting_real_integration.test.ts`），修改任何 fail-closed 语义前应先读这些测试。

## 与既有文档的关系

`README.md` / `docs/*.md` 表述与代码总体一致，但存在口径滞后与漂移，已在 [[gotchas]] 集中登记（例如"7 类风险"宣传口径与实际检测数量、部分旧文档仍沿用早期迁移数量或泛微旧版接入描述）。规则层入口：`AGENTS.md`（导航+真坑）→ `RULES.md`（红线）→ `.agents/skills/`（按需技能）。
