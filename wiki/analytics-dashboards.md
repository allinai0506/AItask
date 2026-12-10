---
title: 四大管理看板与数据来源隔离
category: integration
tags: [analytics, dashboards, provenance, data-origin, ai-report]
updated: 2026-12-09
---

# 四大管理看板与数据来源隔离

## 看板清单、AI 复盘与权限（FACT）

服务 `server/analytics/analyticsService.ts#AnalyticsService`，路由挂载在 `server/routes/integrationAndAnalyticsRoutes.ts`：

| 看板 / 报告 | 端点 | 权限与范围约束 |
| --- | --- | --- |
| 员工个人看板与 AI 个人价值总结 | `GET /api/dashboards/personal`、`POST /api/analytics/personal-summary` | `analytics:self`（查看他人需通过 `canReadPersonalData`） |
| 部门管理看板与部门 AI 运营复盘 | `GET /api/dashboards/department`、`POST /api/analytics/scope-report` (`scope=department`) | `analytics:department`（非全企业范围不可跨部门） |
| 企业战略看板与企业 AI 战略复盘 | `GET /api/dashboards/strategic`、`POST /api/analytics/scope-report` (`scope=enterprise`) | `analytics:enterprise` |
| 瓶颈与组织诊断看板 | `GET /api/dashboards/diagnostics`（与 `GET /api/analytics/diagnostics` 为同一 handler） | `analytics:self` |
| 光伏专项经营周报洞察 | `POST /api/analytics/solar-weekly-insight` | `requireAuth`（面向工商业光伏演示/经营场景，调用 LLM） |

- 四大看板与诊断接口均支持周期筛选 `period=all|week|month|quarter|custom`（`custom` 时校验 ISO 日期且 `startDate <= endDate`，非法返回 400），响应携带 `periodFilter` 与 6 桶真实 SQLite 聚合 `completionTrend` 序列。
- 前端 `AnalyticsView.tsx` 在手动「强制刷新」时必须传 `skipCache: true` 绕过前端 GET 缓存，并内置可折叠指标口径透明面板与 Markdown 复盘导出。

Evidence:
- `server/routes/integrationAndAnalyticsRoutes.ts`（`/dashboards/*`、`/analytics/*`）
- `server/analytics/analyticsService.ts#resolvePeriodFilter / buildCompletionTrend / generatePersonalSummaryWithLLM / generateScopeReportWithLLM`
- `src/components/modules/AnalyticsView.tsx`
- `tests/dashboards_and_metrics.test.ts`、`tests/p2_final_closure.test.ts`

## 演示数据隔离（FACT，红线级）

- 7 张业务表带 `data_origin`（`seed_demo` | `runtime_real`，迁移 010 回填已知种子 ID）；种子与一键演示包写入均统一打 `seed_demo` 标记。
- 看板默认只统计 `runtime_real`，绝不把演示种子当真实经营结果展示；生产环境（`NODE_ENV=production` / `APP_ENV=production`）禁止开启演示预览（`includeDemoPreview` 被服务端强制忽略/拦截）。
- 非生产环境支持通过 `POST /api/admin/deploy-demo-pack` 切换通用企业演示包（`enterprise_general`）或工商业光伏演示包（`solar_pv_ci`）。

Evidence:
- `db/migrations/010_dashboard_data_provenance.sql`
- `server/db/seedBootstrap.ts`、`server/db/demoPack.ts`、`server/db/solarDemoPackData.ts`
- `tests/dashboards_and_metrics.test.ts`、`tests/demo_pack.test.ts`

## 数据口径与公式透明度（FACT）

- 指标实时取自 SQLite（经 `HAFlowDatabase` reader），非前端虚构；工作负载计算复用 `src/utils/metrics.ts#getUserWorkload`（同一函数被 [[risk-monitoring]] 的过载检测共用——口径单源）。
- `AnalyticsService` 在看板响应的 `formulas` 数组（`MetricFormulaTransparency[]`）中实时输出各核心指标的中文名称、公式表达式、分子/分母与当前计算值，并与 `metric_definitions` 表对齐（不在此页复制易漂移的全量公式清单，具体以 `analyticsService.ts` 源码为准）。
- **AI 总结无静默降级**：`generatePersonalSummaryWithLLM` 与 `generateScopeReportWithLLM` 直接 `await llm.generateJson` 无 catch 降级——未配置 LLM 密钥一律 `503 LLM_NOT_CONFIGURED`，上游故障原样透传错误，绝不冒充 AI 文本。

Evidence:
- `src/utils/metrics.ts#getUserWorkload`
- `server/analytics/analyticsService.ts#getPersonalDashboard / getDepartmentDashboard / getStrategicDashboard / getDiagnosticsDashboard`
- `tests/e2e_scenarios.test.ts` Scenario 5、`tests/p2_final_closure.test.ts`

相关页面：[[data-model]]、[[risk-monitoring]]、[[frontend]]
