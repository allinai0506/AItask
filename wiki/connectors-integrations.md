---
title: 企业连接器、低代码工作流与事务一致性
category: integration
tags: [connectors, webhook, weaver-oa, tencent-meeting, workflow, transaction, idempotency, compensation]
updated: 2026-12-09
---

# 企业连接器、低代码工作流与跨系统事务一致性

## 8 厂商连接器、自定义连接器与动作模板（FACT）

- **内置与自定义连接器**：适配器注册表在 `server/connectors/adapters/vendorAdapters.ts`（统一接口 `EnterpriseConnectorAdapter`），内置钉钉 / 飞书 / 企业微信 / SAP(SOAP·OData) / 用友(REST) / 金蝶 / 泛微 OA / 腾讯会议 8 类厂商适配器，并支持管理员通过 `POST /api/connectors` 注册自定义连接器（`sources.is_custom=1`，经 `evaluateOutboundUrlPolicy` 校验 endpoint）及删除未被引用的自定义连接器。所有连接器支持按 `organization / messaging / approvals` 三个业务域独立配置启停、同步方向与频率（`sources.domain_sync_json`）。
- **零代码连接器动作模板**（迁移 `018`）：`server/platform/connectorActionService.ts#ConnectorActionService` 允许为任意连接器声明只读查询（`read_query`）或受控写入（`write_action`，默认强制人审）HTTP 模板，并绑定至自定义技能（详见 [[goal-agent-and-skills]]）。
- **协议诚实边界**：
  - **金蝶 ERP**：`JDBC` 仅为只读视图轮询口径标签，实际出站为认证 HTTP/JSON（`X-KDApi-*`）；种子 `jdbc:` endpoint 派发时直接返回 `external_env_required`。
  - **泛微 OA**：除基础适配器（`X-Weaver-*` HTTP 网关）外，已通过迁移 `021` 与 `server/connectors/weaverOaService.ts#WeaverOaService` 实现**泛微 Ecology 9 原生 RSA 认证握手协议**（`/api/ec/dev/auth/regist` + `applytoken`、`RSA/ECB/PKCS1Padding` `encryptWeaverRsa`、`spk`/`cpk`、token 过期自动重登），支持真实拉取 OA 待办（`pullToDoWorkflows`）与查询流程详情（`getWorkflowRequest`），并被 `ConnectorActionService` 复用；但在未配置真实企业 `apiBaseUrl`/`appId` 等凭据时仍严格返回 `external_env_required`（非桌面 RPA）。
  - **腾讯会议**：已通过迁移 `019` 与 `server/connectors/tencentMeetingService.ts#TencentMeetingService` 实现真实 REST API HMAC-SHA256 签名（`computeTencentMeetingRestSignature`）、按会议号拉取转写纪要入库为 Signal（`pullMinutesByMeetingCode`），以及官方录制回调 Webhook 的 SHA1 验签与 AES-256-CBC 解密（`GET/POST /api/webhooks/tencent-meeting`）；未配置 `SecretId/SecretKey/AppId` 时同样严格 Fail-Closed。

Evidence:
- `server/connectors/adapters/vendorAdapters.ts`、`server/connectors/connectorAndWorkflowEngine.ts`
- `server/connectors/weaverOaService.ts`、`db/migrations/021_weaver_oa_config.sql`、`tests/weaver_oa_real_integration.test.ts`
- `server/connectors/tencentMeetingService.ts`、`db/migrations/019_tencent_meeting_config.sql`、`tests/tencent_meeting_real_integration.test.ts`
- `server/platform/connectorActionService.ts`、`db/migrations/018_connector_action_templates.sql`
- `db/migrations/013_connector_domain_sync.sql`、`tests/p1_gaps_closure.test.ts`

## 出站三态与 SSRF 防护（FACT）

- 凭据未就绪 → **不发起 HTTP**，返回 `delivered: false, mode: 'external_env_required'`（HTTP 200，非 503——见 [[gotchas]]），留 `recordConnectorRun('沙箱验证')` 落盘；`productionVerified` 仅在真实 HTTP 成功日志后为 true。
- 出站一律过 `urlPolicy.ts#evaluateOutboundUrlPolicy`：无条件阻断云元数据（169.254.0.0/16、`metadata.google.internal`、阿里云 100.100.100.200 等）；内网地址仅 `CONNECTOR_INTRANET_ALLOWLIST` 白名单放行（支持 CIDR/通配后缀，**通配 `*` 与 `*.*` 永远拒绝**）；仅允许 http/https。拦截返回 `mode: 'url_blocked'` 并写审计。
- 出站重试：固定 `maxRetries: 2`，指数退避 `min(5000, 100*2^(n-1))`，全局上限 5 次。

Evidence:
- `server/connectors/urlPolicy.ts`、`server/connectors/mappingAndTransaction.ts`
- `tests/connectors.test.ts`

## 入站 Webhook（FACT）

- 通用入口 `POST /api/webhooks/:connectorCode` 无 `requireAuth`，双通道鉴权：带 Bearer 会话需 `connector:manage`；匿名调用强制厂商 HMAC/SHA1 验签（钉钉带 **5 分钟防重放窗**），统一 `timingSafeEqual`。严格模式（`CONNECTOR_STRICT_WEBHOOK_SIGNATURE=true` 或 `NODE_ENV=production`——**仅认 `NODE_ENV`，不认 `APP_ENV`**）下无密钥即拒；验签失败返回 401 `WEBHOOK_SIGNATURE_INVALID`。验签依赖 `express.json` 捕获的 `req.rawBody`（见 [[architecture]]）。
- 腾讯会议另提供 `GET /api/webhooks/tencent-meeting` 用于官方回调 URL 握手校验（`verifyWebhookGetHandshake`）。
- 入站事件**没有独立 webhook 事件表**：经 `FieldCollectionSkill.ingestSignal` 实体化为 `signals`；连接器轨迹滚动保留在 `sources.recent_sync_logs_json`（25 条）。

Evidence:
- `server/routes/integrationAndAnalyticsRoutes.ts`（`/webhooks/:connectorCode`、`/webhooks/tencent-meeting`）
- `server/connectors/connectorAndWorkflowEngine.ts#ingestWebhook`、`tests/connectors.test.ts`

## 低代码工作流引擎（FACT）

- 8 类节点 `WORKFLOW_NODE_TYPES`：`trigger / source / mapping / condition / approval / action / exception / target`；显式边 `edges_json`（`default/true/false/on_error/approved/rejected`），未给边时自动生成顺序边 + `on_error` 边。
- 校验（`workflowValidator.ts#validateWorkflowDefinition`，保存/发布/恢复/运行四路径强制）：唯一 id、合法节点类型、condition 10 运算符、approval 审批角色 ∈ `{EXECUTIVE, DEPT_LEAD, INTEGRATION_ADMIN}`、target 必须真实 Source、exception `maxRetries` 0~5、至少 1 个 trigger；**DFS 三色法检测控制流环路（不含 `on_error` 边）**，有环禁保存。
- 执行语义：**target 节点 `delivered=false` 时直接 throw，运行绝不标「成功」**；审批节点把上下文序列化进 `workflow_runs.context_json` 后挂起（`等待审批`），`POST /api/workflow-runs/:runId/approve`（或通过 [[personal-approval-agent]] 批量放行）恢复执行。
- 补偿：节点失败沿 `on_error` 找 exception 节点，`executeRealCompensation` 按 `compensationAction` 执行真实 SQLite 回滚（Signal 置已忽略 + RiskAlert + `transaction_journal` 补偿流水 `TX-COMP-*`）。
- **注意双条件解析器**：DAG 执行用 `server/agents/dagConditionParser.ts`（递归下降 AST）；工作流用 `workflowValidator.ts#evaluateConditionConfig`（10 运算符 switch），两者独立。

Evidence:
- `server/connectors/connectorAndWorkflowEngine.ts#executeGraphFromNode / resolveWorkflowApproval / executeRealCompensation`
- `server/connectors/workflowValidator.ts`、`tests/workflows.test.ts`

## 跨系统事务一致性与字段映射测试台（FACT）

- 管理器 `server/connectors/mappingAndTransaction.ts#TransactionManager`（协作表：`idempotency_keys` + `transaction_journal`）：
  - **原子租约**：`tryClaimIdempotencyKey` 用 `INSERT OR IGNORE status='IN_PROGRESS'` 占位；COMPLETED 回放 `response_json`（`deduplicated:true`）；未过期 IN_PROGRESS 拒绝（`IDEMPOTENCY_IN_PROGRESS`）；租约 TTL 默认 **30 秒**（1~300 钳制），过期可接管。
  - **真实补偿核验**：`validateCompensationResult` 拒绝纯文字补偿，必须 `executed=true` + `verified=true` + 非空 `actionsTaken` + `summary`；人工对账端点 `POST /api/transactions/:id/reconcile-compensation`。
  - **一致性巡检**（`checkConsistency`，8 类检查）：过期租约回收、补偿失败、未核验补偿、外部状态错配、待外部配置、幂等漂移/孤立锁、孤儿信号、任务日期倒挂；`"待外部配置"` 不是完成态。
- **字段映射测试台**：纯函数 `executeFieldMapping(payload, rules)` 支持必填/默认值/枚举/类型转换与 `fail/skip/default` 错误策略（`POST /api/connectors/:id/test-mapping`）。

Evidence:
- `server/connectors/mappingAndTransaction.ts`、`db/migrations/009_transaction_consistency.sql`
- `tests/transaction_consistency.test.ts`、`tests/e2e_scenarios.test.ts` Scenario 4

相关页面：[[goal-agent-and-skills]]、[[risk-monitoring]]、[[architecture]]、[[gotchas]]
