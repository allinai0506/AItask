---
title: 系统概览
category: overview
tags: [overview, haflow, stack, boundary]
updated: 2026-11-29
---

# 系统概览

## HAFlow 是什么

**FACT**：HAFlow 是一个 AI Native 企业任务中枢——它不替代企业现有 IM/OA/ERP 系统，而是作为跨系统的统一调度与治理中枢，把散落在钉钉、飞书、企业微信、SAP、用友、金蝶、泛微 OA、腾讯会议等渠道的工作信号，闭环转化为可核验、可追踪、可复盘的组织交付结果。

主张的主链路：**多源信息接入 → 严格七要素核验 → AI 主动工作发现 → 项目与任务治理 → DAG 调度与受控工具执行 → 风险监控 → 跨系统事务一致性 → 人工终审验收 → 四大真实数据看板**。

Evidence:
- `README.md`（项目背景与链路表述）
- `docs/ARCHITECTURE.md`（四层架构总览）
- `metadata.json`（产品定位）

## 技术栈与运行形态

**FACT**：
- 全栈单体：一个 Node.js 进程同时承载 Express API 与前端（生产托管 `dist/` 静态资源，开发内嵌 Vite middleware）。
- 后端 Node.js 22 + Express 4 + TypeScript，开发期 `tsx` 直跑，生产 `esbuild` 打包为 `dist/server-runtime.mjs`。
- 持久化只有一个 SQLite 文件（`node:sqlite`，WAL + `foreign_keys=ON` + `synchronous=FULL`），无外部数据库依赖。
- 前端 React 19 + Vite + Tailwind v4 + Zustand，无路由库（模块切换在应用状态内完成）。
- 测试用 Node.js 内置 runner（`tsx --test tests/*.test.ts`），CI 串行执行 `lint → build → test`。

Evidence:
- `package.json#scripts`
- `server.ts#loadRuntimeEntry`（生产加载 dist 产物、开发走 tsx）
- `server/runtimeEntry.ts#startHAFlowServer`（生产静态托管 / 开发 Vite middleware）
- `tests/database_and_deployment.test.ts`（WAL pragma 与迁移幂等）

## 系统边界（诚实声明）

**FACT**：系统有一套强制的"诚实边界"语义，贯穿所有 AI 与外部集成能力——**无凭据时绝不伪造成功**：
- 大模型未配置：AI 接口一律 `503 LLM_NOT_CONFIGURED`。
- 连接器缺凭据：返回 `delivered: false, mode: 'external_env_required'`。
- Agent 步骤无执行器：状态标 `等待执行器`，不标成功。
- 风险通知：只有外部系统确认回执才记 `发送成功`，否则 `待配置连接器` / `发送失败`。
- 看板：演示种子数据带 `data_origin='seed_demo'` 标记，与真实经营数据隔离。

Evidence:
- `server/llm/llmClient.ts#LLMConfigurationError`（statusCode=503）
- `server/agents/toolExecutor.ts#executeStepTool`（waiting_executor 分支）
- `server/agents/riskMonitor.ts#dispatchRiskNotification`
- `db/migrations/010_dashboard_data_provenance.sql`
- `RULES.md`（诚实 Fail-Closed 红线）

**INFERENCE**："诚实边界"不是文档口号而是代码强制行为，相关断言分布在至少 8 个测试文件中（如 `e2e_scenarios.test.ts` Scenario 7、`risk_monitor.test.ts`、`workflows.test.ts`、`agent_execution_runtime.test.ts`），修改任何 fail-closed 语义前应先读这些测试。

## 与既有文档的关系

`README.md` / `docs/*.md` 表述与代码总体一致，但存在少量口径漂移，已在 [[gotchas]] 记录（例如"7 类风险"的宣传口径与实际检测数量、迁移数量在文档/测试名中写死为 10 而实际已增至 11）。规则层入口：`AGENTS.md`（导航+真坑）→ `RULES.md`（红线）→ `.agents/skills/`（按需技能）。
