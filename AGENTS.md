# AGENTS.md — HAFlow 仓库导航地图

> 本文件仅作 AI 上下文索引目录（Table of Contents），不承载详尽规范；修改代码前请按需跳转至对应事实来源（Source of Truth）。

## 1. 必读红线与工程纪律
- **强制开发流程与红线**：`RULES.md`（Everything Claude Code 四阶段 `plan → tdd → code-review → refactor-clean`、前后端禁忌、安全红线）
- **项目背景与快速上手**：`README.md`
- **系统架构与模块职责**：`docs/ARCHITECTURE.md`
- **需求验收与能力边界**：`docs/REQUIREMENTS_MATRIX.md`（区分 `已完成` / `部分完成` / `未完成` / `外部环境待验证`）
- **部署、密钥与备份运维**：`docs/DEPLOYMENT.md` & `.env.example`
- **角色与端到端操作说明**：`docs/USER_GUIDE.md`

## 2. 服务端事实来源（`server/` + `server.ts`）
- **启动与运行入口**：`server.ts`（开发 Vite 中间件 / 生产托管 `dist/`）、`server/runtimeEntry.ts`
- **主路由与集成分析路由**：`server/app.ts`、`server/routes/integrationAndAnalyticsRoutes.ts`
- **数据库与迁移引擎**：`server/db/database.ts`、`server/db/seedBootstrap.ts`、`db/migrations/001_initial_schema.sql` ~ `010_dashboard_data_provenance.sql`
- **备份与灾难恢复脚本**：`scripts/db-backup.ts`、`scripts/db-restore.ts`
- **认证、RBAC 与只追加审计**：`server/security/auditAndRbac.ts`、`server/security/runtimeConfig.ts`
- **统一大模型网关**：`server/llm/llmClient.ts`（Gemini / OpenAI 兼容，无密钥严格返回 `503`）
- **核心业务 Skill**：
  - 严格七要素校验：`server/skills/sevenElements.ts`
  - 现场信息采集与多任务抽取：`server/skills/fieldCollectionSkill.ts`
  - 5 维智能责任人匹配：`server/skills/assigneeMatcher.ts`
  - 任务调度规划与动态重规划：`server/skills/taskSchedulingSkill.ts`
- **DAG 调度与受控 Agent 执行 Runtime**：
  - 真正 DAG 调度器与无 `eval` 条件解析：`server/agents/dagScheduler.ts`、`server/agents/dagConditionParser.ts`
  - 执行状态机与持久化恢复：`server/agents/executionRuntime.ts`
  - 白名单工具执行器：`server/agents/toolExecutor.ts`
  - 7 类风险监控与真实通知：`server/agents/riskMonitor.ts`
  - AI 主动工作发现与反证门禁：`server/agents/workDiscoveryEngine.ts`
- **企业连接器、低代码流与跨系统事务**：
  - 8 厂商适配器与出站安全策略：`server/connectors/adapters/vendorAdapters.ts`、`server/connectors/adapters/types.ts`、`server/connectors/urlPolicy.ts`
  - 低代码流程引擎与校验器：`server/connectors/connectorAndWorkflowEngine.ts`、`server/connectors/workflowValidator.ts`
  - 字段映射、并发原子幂等与真实补偿：`server/connectors/mappingAndTransaction.ts`
- **四大真实数据管理看板**：`server/analytics/analyticsService.ts`

## 3. 前端事实来源（`src/`）
- **应用入口与状态/API 层**：`src/App.tsx`、`src/store/useAppStore.ts`、`src/services/apiClient.ts`、`src/types/domain.ts`
- **认证与多端外框**：`src/components/auth/LoginView.tsx`、`src/components/layout/AppShell.tsx`（PC / 移动端 / 工业 PDA）
- **10 大业务模块**：`src/components/modules/`（`DashboardView`, `InboxView`, `DiscoveryView`, `ProjectsView`, `WorkItemsView`, `AgentsView`, `RisksView`, `AnalyticsView`, `IntegrationsView`, `OrganizationView`）
- **共享组件与种子数据**：`src/components/shared/`、`src/data/seed*.ts`（开发测试专用，生产禁用）

## 4. 自动化测试与 CI 指针（`tests/` + `.github/`）
- **CI 流水线（Node.js 22）**：`.github/workflows/ci.yml`
- **核心与端到端**：`tests/unit.test.ts`、`tests/e2e_scenarios.test.ts`
- **安全、隔离与审计**：`tests/auth_security.test.ts`、`tests/rbac_isolation.test.ts`、`tests/audit_security.test.ts`
- **七要素、DAG 与 Agent Runtime**：`tests/strict_seven_elements.test.ts`、`tests/dag_scheduler.test.ts`、`tests/agent_execution_runtime.test.ts`
- **风控、发现与连接器/流程/事务**：`tests/risk_monitor.test.ts`、`tests/work_discovery.test.ts`、`tests/connectors.test.ts`、`tests/workflows.test.ts`、`tests/transaction_consistency.test.ts`
- **看板、部署持久化与移动/PDA**：`tests/dashboards_and_metrics.test.ts`、`tests/database_and_deployment.test.ts`、`tests/mobile_and_pda.test.ts`

## 5. 常用验证命令
```bash
npm ci              # 按锁文件安装依赖
npm run dev         # 开发模式（端口 3000）
npm run lint        # TypeScript 严格类型检查（tsc --noEmit）
npm run build       # 构建 dist/ 与 dist/server-runtime.mjs
npm test            # 执行全部 16 个测试文件（21 套件 / 91 用例）
npm run db:backup   # SQLite 在线热备份（VACUUM INTO + SHA-256）
```

## 6. 最高优先级不变量（修改代码前必核）
1. 任何改动必须先遵循 `RULES.md` 的四阶段流程（`plan → tdd → code-review → refactor-clean`）。
2. 所有环境变量名变更须同步 `.env.example`、`README.md` 与 `docs/DEPLOYMENT.md`（由 `tests/database_and_deployment.test.ts` 自动校验）。
3. 严禁把依赖真实企业凭据或未原生实现的能力写成已生产验证（详见 `docs/REQUIREMENTS_MATRIX.md`）。
4. 每次提交前必须确保 `npm run lint`、`npm run build`、`npm test` 全部真实执行并通过。
