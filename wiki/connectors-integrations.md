---
title: 企业连接器、低代码工作流与事务一致性
category: integration
tags: [connectors, webhook, workflow, transaction, idempotency, compensation]
updated: 2026-11-29
---

# 企业连接器、低代码工作流与跨系统事务一致性

## 8 厂商连接器与自定义连接器（FACT）

适配器注册表：`server/connectors/adapters/vendorAdapters.ts`（统一接口 `EnterpriseConnectorAdapter`，见 `adapters/types.ts`）。内置钉钉 / 飞书 / 企业微信 / SAP(SOAP·OData) / 用友(REST) / 金蝶 / 泛微 OA / 腾讯会议 8 类厂商适配器，同时支持管理员通过 `POST /api/connectors` 注册自定义连接器（`sources.is_custom=1`，经 `evaluateOutboundUrlPolicy` 校验 endpoint）并通过 `DELETE /api/connectors/:id` 删除未被引用的自定义连接器（内置连接器不可删除）。所有连接器均支持按 `organization` / `messaging` / `approvals` 三个业务域独立配置启停、同步方向（`inbound` / `outbound` / `bidirectional`）与频率（`sources.domain_sync_json`）。每家出站操作仍分两类：`status_writeback` 与 `reminder_message`，差异在报文格式。

**协议诚实边界（重要）**：金蝶的 `JDBC`、泛微的 `非侵入式 UI 适配` 只是**协议标签**，实际出站都是认证 HTTP/JSON（`X-KDApi-*` / `X-Weaver-*` 头）。金蝶种子 endpoint 是 `jdbc:` 串，但派发遇 `jdbc` 目标直接返回 `external_env_required`（提示配 REST 端点或外部 JDBC 代理）——JDBC 仅用于只读视图轮询的口径描述，回写必须走 HTTP 网关。与 `AGENTS.md` 真坑 7 一致。

Evidence:
- `server/connectors/adapters/vendorAdapters.ts`（各 Adapter 类 + `buildOutboundRequest`）
- `server/connectors/connectorAndWorkflowEngine.ts#dispatchOutbound`
- `server/routes/integrationAndAnalyticsRoutes.ts`（`POST /api/connectors`、`PATCH /api/connectors/:id`、`DELETE /api/connectors/:id`）
- `db/migrations/013_connector_domain_sync.sql`
- `tests/p1_gaps_closure.test.ts`

## 出站三态与 SSRF（FACT）

- 凭据未就绪 → **不发起 HTTP**，返回 `delivered: false, mode: 'external_env_required'`（HTTP 200，非 503——见 [[gotchas]]），同时留 `recordConnectorRun('沙箱验证')` 落盘；`productionVerified` 只有真实 HTTP 成功日志才为 true。
- 出站一律过 `urlPolicy.ts#evaluateOutboundUrlPolicy`：无条件阻断云元数据（169.254.0.0/16 全段、`metadata.google.internal`、阿里云 100.100.100.200 等）；内网地址仅 `CONNECTOR_INTRANET_ALLOWLIST` 白名单放行（支持 CIDR/通配后缀，**通配 `*` 与 `*.*` 永远拒绝**）；仅 http/https。拦截返回 `mode: 'url_blocked'` 并写审计。
- 出站重试：固定 `maxRetries: 2`，指数退避 `min(5000, 100*2^(n-1))`，全局上限 5 次。

Evidence:
- `server/connectors/urlPolicy.ts`（`isCloudMetadataHost / parseIntranetAllowlist / matchAllowlistRule`）
- `server/connectors/mappingAndTransaction.ts`（退避常量）
- `tests/connectors.test.ts`（8 适配器注册、白名单 CIDR、SAP SOAP 校验）

## 入站 Webhook（FACT）

端点 `POST /api/webhooks/:connectorCode` 是唯一无 `requireAuth` 的业务端点，双通道鉴权：带 Bearer 会话需 `connector:manage`；匿名调用**强制 HMAC 验签**（`requireVerifiedSignature=!authCtx`）。8 家验签算法各异（钉钉 HMAC-SHA256(`${ts}\n${secret}`)→Base64 且 **5 分钟防重放窗**；飞书 SHA256(ts+nonce+secret+body)；企微 SHA1(sort(token,ts,nonce,body))；其余 HMAC-SHA256 变体），统一用 `timingSafeEqual` 防时序攻击。严格模式（`CONNECTOR_STRICT_WEBHOOK_SIGNATURE=true` 或 `NODE_ENV=production`——**只认 NODE_ENV，不认 APP_ENV**）下无密钥即拒；开发模式放行但标 `unverified_no_secret` 沙箱态。验签失败 → 401 `WEBHOOK_SIGNATURE_INVALID`。验签依赖 `express.json` 捕获的 `req.rawBody`（跨文件契约，见 [[architecture]]）。

入站事件**没有独立 webhook 事件表**：经 `FieldCollectionSkill.ingestSignal` 实体化为 `signals`；连接器轨迹滚动保留在 `sources.recent_sync_logs_json`（25 条）。

Evidence:
- `server/routes/integrationAndAnalyticsRoutes.ts#createIntegrationAndAnalyticsRouter`（webhook 段）
- `server/connectors/connectorAndWorkflowEngine.ts#ingestWebhook`
- `server/connectors/adapters/vendorAdapters.ts#verifyWebhookSignature`（各厂商）
- `tests/connectors.test.ts`（验签有效/无效/401 用例）

## 低代码工作流引擎（FACT）

- 8 类节点 `WORKFLOW_NODE_TYPES`：trigger / source / mapping / condition / approval / action / exception / target；显式边 `edges_json`（branch: default/true/false/on_error/approved/rejected）。用户不给边时自动生成顺序边 + on_error 边。
- 校验（`workflowValidator.ts#validateWorkflowDefinition`，保存/发布/恢复/运行四路径强制）：唯一 id、合法节点类型、condition 10 运算符、approval 审批角色 ∈ {EXECUTIVE, DEPT_LEAD, INTEGRATION_ADMIN}、target 必须真实 Source、exception 的 `maxRetries` 0~5、至少 1 个 trigger；**DFS 三色法检测控制流环路（不含 on_error 边）**，有环禁保存。
- 执行语义：condition 走 true/false 边（未走分支记"跳过"）；**target 节点 `delivered=false` 时 throw，运行绝不标"成功"**（源码注释为 STRICT 约束）；审批节点把执行上下文序列化进 `workflow_runs.context_json` 后挂起（`等待审批` + pendingNodeId/pendingApprovalId），`POST /api/workflow-runs/:runId/approve` 恢复执行（approved→approved 边、rejected→rejected 边且 finalStatus=已驳回）。
- 补偿：节点失败沿 `on_error` 边找 exception 节点（找不到回退全图任一 exception），`executeRealCompensation` 按 `compensationAction`（rollback_signal / create_risk_alert / rollback_all）执行真实 SQLite 回滚（Signal 置已忽略 + RiskAlert + transaction_journal 补偿流水 TX-COMP-*）。
- **注意双条件解析器**：DAG 执行用 `server/agents/dagConditionParser.ts`（递归下降 AST）；工作流用 `workflowValidator.ts#evaluateConditionConfig`（10 运算符 switch）。两者独立，勿混改。

Evidence:
- `server/connectors/connectorAndWorkflowEngine.ts#executeGraphFromNode / resolveWorkflowApproval / executeRealCompensation / buildSequentialFallbackEdges`
- `server/connectors/workflowValidator.ts`
- `src/types/domain.ts#WORKFLOW_NODE_TYPES / WorkflowEdgeBranch`
- `tests/workflows.test.ts`（6 用例，含 delivered=false 不标成功、真实补偿回滚 Signal）

## 跨系统事务一致性（FACT）

管理器 `server/connectors/mappingAndTransaction.ts#TransactionManager`，两表协作：`idempotency_keys`（幂等+租约）与 `transaction_journal`（事务流水，7 态）。

- **原子租约**：`tryClaimIdempotencyKey` 用 `INSERT OR IGNORE status='IN_PROGRESS'`，`changes===1` 即占位成功；已存在时 COMPLETED → 直接回放 `response_json`（`deduplicated:true`，HTTP 201 首收 vs 200 去重）；IN_PROGRESS 且租约未过期 → 并发拒绝（`IDEMPOTENCY_IN_PROGRESS`）；租约过期或终态 → 条件 UPDATE 接管。进程内另有 `inFlight` Map 同步合并同键并发。租约 TTL 默认 **30 秒**（1~300 钳制），重试前延长；巡检回收过期锁。
- **真实补偿核验**：`validateCompensationResult` 拒绝纯文字补偿——必须 `executed=true` + `verified=true` + 有 actionsTaken + 有 summary；通过后证据存 `compensation_evidence`。补偿失败 → 幂等键 COMPENSATION_FAILED + 高优 RiskAlert（`risk-txcomp-*`）+ 抛错；人工对账 `POST /api/transactions/:id/reconcile-compensation` 可重做并联动缓解告警。补偿成功后同键重推是受支持操作（接管机制允许从终态重入）。
- **一致性巡检**（`checkConsistency`，8 类检查）：过期租约（可自动回收）、补偿失败、未核验补偿、**外部状态错配（事务"已完成"但 externalDelivered=false，高危）**、待外部配置、幂等漂移/孤立锁、孤儿信号（标已转化但任务不存在）、任务日期倒挂。
- 事务状态由 `defaultAssessOutcome` 把 delivered/mode 翻译为 `已完成/待外部配置/失败`——**"待外部配置"不是完成态**，幂等键只锁到 PENDING_CONFIG 可被接管。

Evidence:
- `server/connectors/mappingAndTransaction.ts`（上述全部函数）
- `server/db/database.ts#tryClaimIdempotencyKey` 系列
- `db/migrations/009_transaction_consistency.sql`
- `tests/transaction_consistency.test.ts`（6 用例：并发原子占位、租约接管、指数退避、拒绝文字补偿、诚实状态、僵尸锁巡检）
- `tests/e2e_scenarios.test.ts` Scenario 4

## 字段映射测试台（FACT）

纯函数 `executeFieldMapping(payload, rules)`：required 校验、默认值、枚举表映射+回退、类型转换（string/number/boolean/date/array，boolean 接受 true/1/yes/是）、onError 三策略（fail/skip/default）；`POST /api/connectors/:id/test-mapping` 直接调用。

Evidence: `server/connectors/mappingAndTransaction.ts#executeFieldMapping`、`server/routes/integrationAndAnalyticsRoutes.ts`（test-mapping 路由段）

相关页面：[[risk-monitoring]]（通知三态）、[[architecture]]（rawBody）、[[gotchas]]、[[api-surface]]
