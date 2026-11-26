# HAFlow AI 任务中枢 — 需求实现追踪矩阵 (RTM)

> **基线文档**：《带AI功能的任务管理工具.docx》（完整产品方案）  
> **审计基线项目**：`ai-work-core` / HAFlow 原型 V1.0  
> **状态分类定义**：
> - `已实现并通过测试`：完整后端+前端+数据库实现，且自动化测试通过
> - `已实现但外部环境尚未验证`：架构、协议适配器、字段映射、异常补偿与本地/沙箱测试已完成，缺少真实外部系统账号/密钥待生产环境配置验证
> - `尚未实现`：未完成开发
> - `已知问题`：存在明确限制或待处理缺陷

---

## 一、现有原型全面审计摘要

1. **前端架构**：React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Zustand，包含 10 个核心视图模块及 16 个核心业务实体模型，设计规范统一。
2. **后端与持久化缺陷**：此前完全运行于浏览器 `localStorage`，无 Node/Express 服务端、无关系型数据库及 SQL 迁移脚本、无服务端会话与 RBAC 拦截。
3. **任务七要素与硬编码缺陷**：`SevenElementsDraft` 缺失 `startDate` 与 `projectId`；多处硬编码 `startDate: '2026-11-25'` 与 `TODAY_STR = '2026-11-25'`。
4. **AI 能力缺陷**：`haflowRuntime.ts` 仅含固定规则模板与固定 3 条子任务；`WorkDiscovery` 仅依赖静态种子；未接入真实大模型 API。
5. **调度与匹配缺陷**：无真实智能责任人匹配算法，无动态 DAG（串行/并行/条件分支）任务拆解与失败重规划，无自动化风险检测与催办闭环。
6. **集成与低代码缺陷**：连接器缺少飞书、SAP、用友、金蝶，无统一多协议适配器架构（REST/WebService/JDBC/UI/Webhook），无可视化低代码流程编排器，无独立字段映射与转换引擎，无跨系统幂等与补偿事务机制。
7. **治理与多端缺陷**：权限仅前端视角切换，无服务端 403 拦截与全量 10 类审计日志；看板仅 3 视图，缺组织价值诊断看板、AI 个人工作总结与 PC/移动端/工业 PDA 适配。

---

## 二、需求实现追踪矩阵

| 需求编号 | 需求模块 | 核心需求描述 | 原型现状与缺陷 | 改造/新增模块 | 数据表 | API 端点 | Agent / Skill | 测试用例 | 验收状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| REQ-001 | 架构总览 | 四层企业级架构（接入适配/Agent引擎/数据中台/应用呈现） | 仅纯前端 SPA，缺后端三层 | `server.ts`, `server/*`, `db/migrations/*` | 全量表 | `/api/*` | Master + Skills | `T-ARCH-01` | 开发中 |
| REQ-002 | 数据持久化 | 服务端真实关系型 SQL 数据库 + SQL 迁移，废弃 localStorage 主存储 | 依赖浏览器 `localStorage` | `server/db/database.ts`, `db/migrations/001~002.sql` | 18 张表 | `/api/bootstrap` | — | `T-DB-01` | 开发中 |
| REQ-003 | AI 模型接入 | 真实大模型调用（`@google/genai` `gemini-4-hydrogen`），支持私有化/OpenAI兼容切换，严禁伪造AI | 仅本地模板函数 | `server/llm/llmClient.ts` | `audit_logs` | `/api/system/llm-status` | 全量 Agent | `T-LLM-01` | 开发中 |
| REQ-004 | 任务七要素 | 严格七要素：目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目；缺失/不确定校验、日期逻辑校验、禁止编造、不完整禁止进入正式执行 | 缺开始时间/关联项目；硬编码 `2026-11-25` | `server/skills/sevenElements.ts`, `InboxView`, `WorkItemsView` | `signals`, `work_items` | `POST /api/workitems`, `POST /api/signals/:id/convert` | 现场信息采集 Skill | `T-SE-01~04`, `E2E-01` | 开发中 |
| REQ-005 | 现场信息采集 Skill | 支持腾讯会议纪要、线下会议文件上传、工单/外部待办、人工录入等多源采集 | 仅静态种子+简单人工表单 | `server/skills/fieldCollectionSkill.ts`, `InboxView` | `signals`, `evidence` | `POST /api/signals/ingest`, `POST /api/signals/upload-minutes` | 现场信息采集 Skill | `E2E-01` | 开发中 |
| REQ-006 | 多任务提取与查重 | 真实 LLM 一次会议纪要/多源文本提取多条任务、识别重复与关联项目/任务、保留原始来源 ID | 仅单信号规则匹配 | `server/skills/fieldCollectionSkill.ts` | `signals` | `POST /api/signals/:id/analyze`, `POST /api/signals/extract-batch` | 现场信息采集 Skill | `E2E-01` | 开发中 |
| REQ-007 | 全局调度主 Agent | Master Agent 统筹理解、调用核心 Skill、编排 7 类专业 Agent、状态流转与风险干预 | 无 Master 编排层 | `server/agents/masterAgent.ts`, `AgentsView` | `agents`, `executions` | `POST /api/agents/master/orchestrate` | Master Agent | `E2E-02` | 开发中 |
| REQ-008 | 任务调度推进 Skill - 动态拆解 | 真实 LLM 动态任务拆解，支持串行、并行、条件分支、前置依赖与子任务9属性，支持人工修改确认 | 固定 3 子任务模板 | `server/skills/taskSchedulingSkill.ts` | `execution_plans`, `work_items` | `POST /api/workitems/:id/plan` | 任务调度推进 Skill | `E2E-02` | 开发中 |
| REQ-009 | 智能责任人匹配算法 | 多维量化评分（能力/职责/技能/历史绩效/负载/工时/部门/项目）；返回候选排序及理由；无合适人选明确告知不乱派 | 无匹配算法 | `server/skills/assigneeMatcher.ts` | `users`, `work_items`, `projects` | `POST /api/workitems/:id/recommend-assignees` | 调度 Agent / 推进 Skill | `T-MATCH-01~03`, `E2E-02` | 开发中 |
| REQ-010 | 可观测执行与人类干预 | 步骤级执行追踪、暂停/恢复/重试/人工接管、失败自动 LLM 重规划、产物收集、人工验收与 AI 执行总结 | 静态 4 步推进，无重规划与真实总结 | `server/agents/executionRuntime.ts` | `executions`, `execution_steps`, `evidence`, `approvals` | `POST /api/executions/*` | 执行 Agent / 验收 Agent | `E2E-02`, `E2E-03` | 开发中 |
| REQ-011 | 自动化跟进与风险闭环 | 后台/触发式风险扫描 7 类异常（延期/阻塞/失败/前置未完/缺交付物/退回/过载）→ 自动催办/升级/重派/重规划/连接器通知并留痕 | 仅静态种子 RiskAlert | `server/agents/riskMonitor.ts`, `RisksView` | `risk_alerts`, `audit_logs`, `connector_runs` | `POST /api/risks/scan`, `POST /api/risks/:id/action` | 跟进 Agent / 推进 Skill | `E2E-03` | 开发中 |
| REQ-012 | AI 主动工作发现 | 基于真实库内信号与任务，由 LLM 主动聚类重复问题/潜在专项/跨部门依赖并给出反证提示 | 静态种子 `SEED_DISCOVERIES` | `server/agents/masterAgent.ts`, `DiscoveryView` | `discoveries` | `POST /api/discoveries/synthesize`, `POST /api/discoveries/:id/approve` | Master + 分析 Agent | `T-DISC-01` | 开发中 |
| REQ-013 | 统一连接器与主流适配器 | 支持 REST/WebService/JDBC/非侵入式UI/Webhook/文件上传；内置钉钉/飞书/企微/SAP/用友/金蝶/泛微OA，支持双向同步与状态回写，如实标注外部凭据依赖 | 缺飞书/SAP/金蝶，仅模拟同步 | `server/connectors/adapters.ts`, `IntegrationsView` | `sources`, `connector_runs` | `/api/connectors/*`, `/api/webhooks/:code` | 信息采集 Agent | `E2E-04` | 开发中 |
| REQ-014 | 数据映射与转换引擎 | 源字段→目标字段、类型转换、默认值、必填校验、枚举映射、异常报告与在线测试台 | 仅静态表格展示 | `server/connectors/mappingEngine.ts` | `sources` | `POST /api/connectors/:id/test-mapping` | — | `T-MAP-01~03`, `E2E-04` | 开发中 |
| REQ-015 | 可视化低代码流程编排 | 节点配置（触发器/源系统/字段映射/条件分支/审批/动作/异常处理/目标系统），保存、发布、运行、查看日志 | 未实现 | `server/workflows/workflowEngine.ts`, `IntegrationsView` | `workflows`, `workflow_runs` | `/api/workflows/*` | — | `E2E-04` | 开发中 |
| REQ-016 | 跨系统事务一致性 | 幂等键防重、退避重试、事务日志、失败补偿/回滚、一致性巡检 | 未实现 | `server/connectors/transactionManager.ts` | `idempotency_keys`, `transaction_journal` | `/api/transactions/*` | — | `T-TX-01~02`, `E2E-04` | 开发中 |
| REQ-017 | 4 大管理看板与 AI 个人总结 | 员工个人看板（含AI个人工作总结与价值台账）、部门管理看板、企业战略看板（含战略偏离任务）、组织价值诊断看板（透明公式+下钻） | 仅 3 视图，缺诊断看板与AI总结 | `server/analytics/analyticsService.ts`, `DashboardView`, `AnalyticsView` | 全量业务表 | `/api/analytics/*`, `POST /api/analytics/personal-summary` | Master + 验收 Agent | `E2E-05` | 开发中 |
| REQ-018 | 服务端 RBAC 权限治理 | 真实登录会话（内存 Bearer Token）、角色/部门/项目/岗位与操作权限校验，未授权严格返回 401/403 | 仅前端下拉切换无拦截 | `server/security/rbac.ts`, `OrganizationView`, `AppShell` | `users`, `roles`, `sessions` | `/api/auth/login`, 全量鉴权中间件 | — | `E2E-06` | 开发中 |
| REQ-019 | 全链路服务端审计日志 | 覆盖 10 类操作（创建/编辑/拆解/派发/执行/催办/审批/集成/权限/异常），记录操作人、时间、对象、动作、结果 | 仅前端部分事件 | `server/security/audit.ts`, `OrganizationView` | `audit_logs` | `GET /api/audit-logs` | — | `E2E-06`, `E2E-07` | 开发中 |
| REQ-020 | 多端响应与工业 PDA 适配 | 支持 PC 端、移动端自适应及工业 PDA 现场作业高对比大触控模式，数据实时共享 | 仅基础桌面/移动响应 | `AppShell.tsx`, `DashboardView.tsx`, `WorkItemsView.tsx` | — | — | — | `T-UI-01` | 开发中 |
| REQ-021 | 私有化部署与交付文档 | 提供架构文档、私有化部署与运维手册、用户操作手册、环境变量与模型切换说明 | 仅基础 README | `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/USER_GUIDE.md`, `.env.example` | — | — | — | 文档审查 | 开发中 |
