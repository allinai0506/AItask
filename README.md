# HAFlow — AI Native 企业任务中枢产品原型 V1.0

面向企业级场景的可交互「AI Native 企业任务中枢」产品原型，用于验证以下完整闭环：

**企业信息接入 → AI 理解与提取 → 工作发现 → 任务组织 → 智能调度 → 人与 Agent 协作执行 → 结果验收 → 工作价值分析**

---

## 一、运行方式

```bash
npm install
npm run dev
```

默认运行在 `http://localhost:3000`。所有交互数据通过 Zustand + `localStorage`（key: `haflow-enterprise-hub-v1`）自动持久化，刷新页面后修改与状态均会保留；可通过左侧边栏底部「重置数据」随时恢复初始演示数据集。

---

## 二、统一数据模型（16 核心实体）

定义位于 `src/types/domain.ts`，严格区分原始信号、正式任务、项目、Agent 执行批次、证据与审计事件：

1. **Organization**：企业主体与 Q4 战略目标。
2. **Department**：6 大业务部门（总经理办公室、产品部、研发部、销售部、财务部、运营部）。
3. **Role**：企业高管、部门负责人、核心执行成员、系统集成管理员（含高风险 Agent 授权边界）。
4. **User**：12 名模拟企业成员及周容量点数（用于复杂度加权负载核算）。
5. **Agent**：7 类协同角色（信息采集、任务分析、任务拆解、调度、执行、跟进、验收）。
6. **Source**：8 类企业连接器（钉钉、企业微信、OA、ERP、CRM、邮件、GitHub、腾讯会议）及字段映射规则。
7. **Signal**：统一收件箱中的原始业务信号，严格保留 `sourceSystem` 与 `sourceExternalId`，不直接等同于正式任务。
8. **WorkItem**：正式工作事项，包含标题、描述、来源与原业务 ID、目标、负责人、执行者（人/Agent）、起止时间、优先级、交付标准、所属项目、8 种工作状态、子任务、评论、附件与证据索引。
9. **Project**：多工作事项组织载体，关联战略目标、成员、风险摘要与交付成果。
10. **TaskDependency**：前置阻塞（`blocks`）与关联（`relates_to`）依赖关系。
11. **Execution**：Agent 对 WorkItem 的受控执行实例，包含拆解计划、高风险授权记录、交付产物与人工干预记录。
12. **ExecutionStep**：执行过程的可观察步骤、耗时与结构化日志输出。
13. **Evidence**：支持判断与终审验收的客观证据（原始信号、会议纪要、执行产物、验收记录、系统日志）。
14. **Approval**：人工授权与终审记录（AI 发现立项、Agent 高风险计划、交付验收）。
15. **AuditEvent (Event)**：系统状态变更不可变审计轨迹。
16. **MetricDefinition (Metric)**：公开计算口径与使用边界声明的指标定义。

---

## 三、页面与模块结构

- `src/components/layout/AppShell.tsx`：桌面端优先的企业侧边栏导航、面包屑顶栏、角色视角切换与全局新建任务入口。
- `src/components/modules/DashboardView.tsx`：个人工作台 / 部门工作台 / 企业管理驾驶舱（统一数据模型实时聚合）。
- `src/components/modules/InboxView.tsx`：统一收件箱，支持 7 种状态筛选、原始报文查看、AI 七要素提取核验及 6 种标准处置方式。
- `src/components/modules/DiscoveryView.tsx`：AI 主动工作发现中心，展示问题、证据链、判断理由、反证提示与立项审批。
- `src/components/modules/ProjectsView.tsx`：项目管理（列表 / 看板 / 时间线视图）与项目详情（任务、依赖、执行、交付物、证据）。
- `src/components/modules/WorkItemsView.tsx`：任务管理与全属性详情页（编辑、子任务、依赖、Agent 编排执行、交付物验收、审计日志）。
- `src/components/modules/AgentsView.tsx`：7 类 Agent 角色目录、8 步编排流程规范与交互式调度台。
- `src/components/modules/RisksView.tsx`：执行跟踪表与 7 类风险处置中心（催办、重分配、重试、暂停、人工接管、补齐标准）。
- `src/components/modules/AnalyticsView.tsx`：个人 / 部门 / 企业三层结果与价值分析，区分工作投入、执行过程、交付结果与业务价值。
- `src/components/modules/IntegrationsView.tsx`：8 大企业连接器状态监控、模拟增量同步写入 Inbox、配置编辑与统一字段映射表。
- `src/components/modules/OrganizationView.tsx`：企业组织架构、员工负载下钻、角色权限矩阵与 Agent 归属边界。

---

## 四、五条核心交互流程验证路径

1. **流程 A（会议纪要转任务）**：进入「统一收件箱」→ 打开 `SIG-2026-091`（腾讯会议周会纪要）→ 查看 AI 提取的七要素与缺失提醒 → 补齐截止时间与交付标准 → 点击「确认创建正式任务」→ 进入新任务详情页并在右侧属性栏关联项目 `PRJ-101`。
2. **流程 B（AI 主动发现工作）**：进入「AI 工作发现」→ 打开 `DISC-301` → 核验 5 条跨系统信号来源、判断理由与华北区反对证据 → 点击「批准创建项目并生成子任务」→ 跳转至新建项目 `PRJ-105` 查看自动生成的 3 项子任务与依赖链路。
3. **流程 C（Agent 执行任务）**：进入任务详情（如 `WI-1003`）→ 点击「选择 Agent 拆解并执行」→ 检查拆解步骤与高风险只读授权提示 → 点击「确认执行计划并授权启动」→ 实时观察步骤推进与日志产出（可暂停/人工接管）→ 自动进入「待验收」后填写验收意见并「验收通过」更新为「已完成」。
4. **流程 D（任务延期处理）**：进入「执行跟踪与风险」→ 选择延期风险 `RISK-401`（`WI-1004`）或失败风险 `RISK-402`（`WI-1007`）→ 查看根因与 AI 建议 → 执行「人工催办」「重新分配」「Agent 重试」或「人工接管」→ 核对下方处置记录与任务状态同步更新。
5. **流程 E（企业管理分析）**：进入「工作台 → 部门工作台」或「结果与价值分析」→ 查看公开口径的任务完成率、延期率、成员加权负载与项目进度 → 点击成员或部门行下钻至过滤后的任务列表 → 进入任务详情核查完整执行证据链。

---

## 五、已知限制与下一阶段工程化建议

### 当前原型边界（有意限制）
- 使用本地模拟数据与 `localStorage` 持久化，未接入真实企业 SaaS 凭证与生产数据库。
- `src/runtime/haflowRuntime.ts` 与 `src/runtime/connectorRegistry.ts` 为确定性本地模拟器，未调用真实 LLM 或外部 Webhook。

### 下一阶段接入 HAFlow Runtime 与企业工程化建议
1. **替换 Runtime Adapter**：将 `HAFlowRuntimeAdapter` 替换为服务端异步任务队列（Temporal / LangGraph + 策略引擎），执行过程通过 SSE/WebSocket 推送 `ExecutionStep`。
2. **建设独立 Connector 网关**：基于 `EnterpriseConnectorAdapter` 落地 OAuth2 / Webhook 验签 / 死信重试与幂等去重，坚持「外部业务主键不可覆盖」原则。
3. **落地关系型主数据 + 审计事件流**：将 16 个核心实体持久化至 PostgreSQL，并对 `Approval` 与 `AuditEvent` 启用只追加（Append-Only）合规审计表。
4. **细粒度 RBAC 与高风险策略引擎**：在后端校验高风险写操作（如 ERP 回写、财务签章、大客户外发）的人工双签策略，杜绝 Agent 越权执行。
