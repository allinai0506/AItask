---
title: 四大管理看板与数据来源隔离
category: integration
tags: [analytics, dashboards, provenance, data-origin]
updated: 2026-11-29
---

# 四大管理看板与数据来源隔离

## 看板清单与权限（FACT）

服务 `server/analytics/analyticsService.ts`，路由挂载在 `server/routes/integrationAndAnalyticsRoutes.ts`：

| 看板 | 端点 | 权限 |
| --- | --- | --- |
| 员工个人看板（含 AI 个人价值台账） | `GET /api/dashboards/personal`、`POST /api/analytics/personal-summary` | `analytics:self`（读他人数据需 `canReadPersonalData`） |
| 部门管理看板 | `GET /api/dashboards/department` | `analytics:department`（非高管越部门 403） |
| 企业战略看板 | `GET /api/dashboards/strategic` | `analytics:enterprise` |
| 组织价值诊断看板 | `GET /api/dashboards/diagnostics`（与 `GET /analytics/diagnostics` 同一实现，重复入口） | `analytics:self` |

Evidence:
- `server/routes/integrationAndAnalyticsRoutes.ts`（dashboards/analytics 段）
- `tests/dashboards_and_metrics.test.ts` 用例 3、`tests/iteration_four_pillars.test.ts` 用例 3

## 演示数据隔离（FACT，红线级）

- 7 张业务表带 `data_origin`（`seed_demo` | `runtime_real`，迁移 010 回填已知种子 ID）；种子写入时统一打 `seed_demo` 标记。
- 看板默认只统计 `runtime_real`，绝不把演示种子当真实经营结果展示；生产环境（`NODE_ENV=production`）禁止开启演示预览。
- `metric_definitions` 表存指标公式（`formula` 字段），看板响应携带公式透明度信息（`MetricFormulaTransparency`）。

Evidence:
- `db/migrations/010_dashboard_data_provenance.sql`
- `server/db/seedBootstrap.ts`（`dataOrigin:'seed_demo'` 统一打标，database.ts `seedDatabase`）
- `tests/dashboards_and_metrics.test.ts` 用例 1/2（默认隔离 + 生产禁演示预览）
- `src/types/domain.ts#MetricFormulaTransparency / DashboardDataProvenance`

## 数据口径（FACT）

- 指标实时取自 SQLite（经 `HAFlowDatabase` reader），非前端计算汇总；工作负载计算复用 `src/utils/metrics.ts#getUserWorkload`（同一函数被 [[risk-monitoring]] 的过载检测使用——口径单源）。
- AI 个人总结（`personal-summary`）走 LLM，未配置密钥时 503 fail-closed；**LLM 调用失败时没有降级路径**——`AnalyticsService.generatePersonalSummaryWithLLM` 直接 `await llm.generateJson` 且无 catch，错误经路由 `handleRouteError` 原样返回（未配置=503、供应商故障=错误响应）。注意这与 Agent 执行摘要的降级模式**不同**（执行摘要在 `executionRuntime` 内有 try/catch 与基于真实证据的客观回退），不要把两者混淆或据此设计依赖"降级摘要"的消费方。

Evidence:
- `src/utils/metrics.ts#getUserWorkload`
- `server/analytics/analyticsService.ts#generatePersonalSummaryWithLLM`（直 await 无 catch）
- `server/routes/integrationAndAnalyticsRoutes.ts`（personal-summary 段，catch → `handleRouteError`）
- `tests/e2e_scenarios.test.ts` Scenario 5

**UNKNOWN**：`analyticsService.ts` 内部各指标的确切计算公式细节未逐一核对（页面有意不复制易漂移的公式清单，需要时以 `metric_definitions` 表与 `analyticsService.ts` 为准）。
