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
| 部门管理看板（含部门 AI 运营复盘） | `GET /api/dashboards/department`、`POST /api/analytics/scope-report` (`scope=department`) | `analytics:department`（非高管越部门 403） |
| 企业战略看板（含企业 AI 战略复盘） | `GET /api/dashboards/strategic`、`POST /api/analytics/scope-report` (`scope=enterprise`) | `analytics:enterprise` |
| 瓶颈与组织诊断看板 | `GET /api/dashboards/diagnostics`（与 `GET /analytics/diagnostics` 同一实现，重复入口） | `analytics:self` |

- 四大看板与诊断接口均支持周期筛选参数 `period=all|week|month|quarter|custom`（`custom` 时校验 `startDate`/`endDate` ISO 日期且 `startDate <= endDate`，非法返回 400），响应携带 `periodFilter` 与 6 桶真实 SQLite 聚合 `completionTrend` 序列供前端图表展示。

Evidence:
- `server/routes/integrationAndAnalyticsRoutes.ts`（dashboards/analytics 与 `scope-report` 段）
- `server/analytics/analyticsService.ts#resolvePeriodFilter / buildCompletionTrend / generateScopeReportWithLLM`
- `tests/dashboards_and_metrics.test.ts` 用例 3、`tests/iteration_four_pillars.test.ts` 用例 3、`tests/p2_final_closure.test.ts`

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
- AI 个人总结（`personal-summary`）与部门/企业 AI 经营复盘（`scope-report`）均走 LLM，未配置密钥时严格 503 fail-closed；**LLM 调用失败时没有降级路径**——`AnalyticsService.generatePersonalSummaryWithLLM` 与 `generateScopeReportWithLLM` 直接 `await llm.generateJson` 且无 catch，错误经路由 `handleRouteError` 原样返回（未配置=503、供应商故障=错误响应）。前端 Markdown 周报复制/导出仅使用实时 SQLite 客观数据，不冒充 AI 文本。

Evidence:
- `src/utils/metrics.ts#getUserWorkload`
- `server/analytics/analyticsService.ts#generatePersonalSummaryWithLLM / generateScopeReportWithLLM`（直 await 无 catch）
- `server/routes/integrationAndAnalyticsRoutes.ts`（personal-summary 与 scope-report 段，catch → `handleRouteError`）
- `tests/e2e_scenarios.test.ts` Scenario 5、`tests/p2_final_closure.test.ts` 用例 2

**UNKNOWN**：`analyticsService.ts` 内部各指标的确切计算公式细节未逐一核对（页面有意不复制易漂移的公式清单，需要时以 `metric_definitions` 表与 `analyticsService.ts` 为准）。
