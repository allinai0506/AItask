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

## 泛微 E9 零代码实施工作台、薄加载器 v2.1.0 与身份/附件加固（FACT）

- **数据模型与服务**（迁移 `db/migrations/042_e9_nocode_workbench.sql`、`db/migrations/045_e9_snapshot_v2_and_attempt.sql`）：新增 `e9_global_control`（全局应急停机开关）、`e9_capability_diagnostics`、`e9_inventory_scan_checkpoints`、`e9_workflow_inventory`、`e9_workflow_active_bindings`、`e9_workflow_batches`、`e9_legacy_mapping_migrations` 与 `e9_dry_run_records`；`045` 为 `embed_prereview_ledger` 增加 `snapshot_version`、`snapshot_payload_json`、`adopted_attempt_id` 与 `adopted_opinion_hash`。核心服务 `server/connectors/e9WorkbenchService.ts#E9WorkbenchService` 与路由 `server/routes/e9WorkbenchRoutes.ts#createE9WorkbenchRouter` 严格分离配置管理权限（`org:manage`/`connector:manage`）与普通业务访问权限。
- **单版本薄加载器 v2.1.0 与 `postMessage` v2 最小定位握手**：`server/connectors/e9LoaderContract.ts#generateThinE9LoaderScript` 是唯一脚本生成源（`weaverE9SetupAssistant.ts#generatePrefilledEcodeSnippet` 直接委托），`deploy/e9-lite/e9-ecode-snippet.js` 与之同步。加载器不内置映射、规则、密钥或灰度名单，不做全页 DOM 盲扫，仅经 `WfForm` 读取锁定白名单字段；SPA 路由切换发 `haflow:context-reset`，只读节点禁回填，已有意见覆写需用户确认，零业务写接口调用。`EmbedApprovalCardView.tsx` 与 `src/utils/e9Protocol.ts` 执行 `protocolVersion: '2.0'`、`protocolRevision: '2026-12-e9-r7'` 能力协商（必需 `page_state_reread`、`overwrite_baseline_match`、`authoritative_wfform_readback`、`receipt_attempt_binding`）；旧版或缺失能力宿主自动降级为只读建议与手动复制，已移除 v1 写入旁路。
- **身份、附件与规则硬边界**：
  - `resolveVerifiedSelfWeaverUserId` 与 `WeaverOaService.resolveEffectiveWeaverUserId` 强校验 1:1 唯一本人映射，拒绝多人共享同一泛微账号；相关路由不再透传客户端伪造的 `userId`。
  - `WeaverOaService.downloadAttachment` 与 `documentParser` 统一 8MB（`MAX_DOCUMENT_BYTES`）上限，下载链接附加 `f_weaver_belongto_userid`，出站遵循 `redirect: 'manual'`；`hasVerifiedInvoiceFromAttachments` 拒绝把普通合同附件计为已验发票。
  - `server/agents/weaverE9FormRules.ts` 中 `PAY_CONTRACT_CAP` 缺历史已付金额时返回 `unverified`（不再默 0）；`PAY_TYPE_INVOICE` 仅认 `hasVerifiedInvoice === true`；`evaluateConfiguredRuleBundle` 按 `hard_guardrail > workflow_node > global_fallback` 执行且禁止 `eval`。
  - `personalApprovalRoutes.ts` 移除默认 `formId` 静默回退（返回 `reuseRecommendation`，仅显式 `legacyMode: true` 走 `legacy_form_fallback`），隔离试跑仅写 `e9_dry_run_records`。
  - **审核整改闭环（统一评估、零代码与 Fail-Closed）**：正式预审（`POST /api/approval-agent/embed-pre-review`）存在已发布锁定绑定时直接经 `E9WorkbenchService.evaluateWithRuleBundle` 执行 `e9_workflow_active_bindings` 不可变快照（与 `dry-run` `targetMode: 'active'` 同源），绑定为阻断/停机/灰度排除时严格 Fail-Closed，并一律忽略客户端自报的 `hasVerifiedInvoice: true`；`POST /api/e9-workbench/inventory/discover` 无凭据返回 `external_env_required` 且手工导入永不标记 `hasAuthoritativeBaseline: true`；`live_e9_readonly` 试跑无凭据返回 HTTP 503 `EXTERNAL_ENV_REQUIRED`；`resolveRuntimeManifest` 对无本人映射返回 `bindingMode: 'blocked'`、对未登记/缺失节点标 `unregistered_readonly`（禁回填）、剔除 `hidden` 字段；编辑已发布资产自动创建 patch 草稿版本（`v1.0.1`），`E9ImplementationWorkbenchPanel.tsx` 全量移除双重 `JSON.stringify` 并接入组织通讯录灰度点选、7 类模板库与结构化规则构建器。
  - **第二轮审核加固（单位换算、节点隐藏、灰度回退与附件直验）**：v2 `haflow:field-values` 不再把原始表单数字直塞 `amountYuan`，`evaluateWithRuleBundle` 优先采用锁定映射的单位换算字段（`wan` × 10000，出现单位告警时置 `null` Fail-Closed）并同步回 `personalApprovalRoutes.ts`；`resolveVerifiedSelfWeaverUserId` 排除已停用（`active === false`）映射且 `embed-pre-review` 实时拉取强制要求本人唯一有效映射；`resolveRuntimeManifest` 与正式预审双层剔除节点级 `hiddenFieldIds`；灰度升级未命中白名单且存在 `prior_binding_json` 时保留上一稳定绑定版本（仅首次灰度无历史绑定时返 `gray_excluded`）；`freezeBatch`/`publishBatch` 对停用流程、阻断漂移及映射/规则/流程校验未通过项逐流程阻断（HTTP 422）；`live_e9_readonly` 试跑完全隔离实时字段（不与 `input.rawFields` 合并）；`discoverAuthorizedWorkflows` 分页扫描待办（最多 20 页 × 50 条）并尽力补齐前 10 条表单结构（诚实标为非权威全量清单）；7 类模板具备差异化领域规则并支持界面多选批量应用；正式预审直连 `verifyAttachmentBufferOrLive` + 三态 `resolveVerifiedInvoiceStatus`（不可读/超时/无权/扫描无 OCR 等诚实保持 `unverified`）。
  - **第三轮审核加固（可信发票核验、试跑/预审统一字段鉴权与映射、过期批次 409 与 300+ 增量发现）**：新增 `analyzeInvoiceAuthenticity` 严格按正文结构化发票要素验真（拒绝合同/协议或“须出具增值税发票”等关键词条款，文件名与字段标签仅作候选分类；无法确认凭证类型统一保持 `unverified`）；新增共享 `extractAuthorizedMappedFields` 同时收口正式预审与隔离试跑（剔除节点隐藏字段与未授权未映射字段于评估、返回与 `e9_dry_run_records` 持久化之前，并统一执行物理字段→语义键映射以保障试跑与预审结论一致）；`publishBatch` 在 SQLite 事务内比对冻结基线 `prior_bindings_snapshot_json` 与资产哈希，若目标流程已被发布新版本或修改则返回 HTTP `409 BATCH_STALE_CONFLICT`（禁止旧冻结批次覆盖新版本，恢复旧版本须走显式回滚）；`discoverAuthorizedWorkflows` 跨 `todo`/`handled`/`done`/`my`/`forwarded` 增量补齐字段结构（跳过已获取字段流程，并发 8、单次上限 350，诚实区分实例可见范围与全库定义），并支持工作台纯中文下拉零技术 ID 配置第 301 条流程。
  - **第七轮审核加固（决策快照 v2、附件内容摘要复核、权威 `WfForm` 读回与精确覆写绑定）**：预审落库 `snapshot_version = 'v2'` 绑定服务端字段、未保存页面值基线 `pageBaselineHash`（精确分值规范化）以及授权附件 `contentSha256`、可选 `contentVersion`/`etag`（由 `WeaverOaService.downloadAttachment` 读取响应头透传）、状态与发票分类；回填及覆写前卡片先发 `haflow:reread-page-request`，`checkBackfillPermission` 校验 `pageBaselineHash`（缺失/变更/不可读均拦截）并在当前本人权限下重跑附件核验（隐藏附件 0 探测、0 下载；区分 `ATTACHMENT_ACCESS_LOST` 与 `ATTACHMENT_EVIDENCE_CHANGED`），宿主在调用 `WfForm.changeFieldValue` 前同步复核一次页面基线；薄加载器彻底移除 DOM textarea 写入与读回回退，单次 `WfForm.changeFieldValue` 后仅以 `[0, 100, 250, 450]ms` 有界只读重试 `WfForm.getFieldValue`；覆写原文仅在宿主内存签发 5 分钟一次性 `overwriteChallengeId` + SHA-256 `overwriteBaselineHash`（拒绝等长替换/追加/删除/切单，取消即销毁）；`recordEmbedFeedback` 对 v2 行强制校验 `verifiedReadBack === true`、`attemptId`、`requestId` 与 `opinionHash`（同次幂等、异次 `409 DUPLICATE_ADOPTION`），显式 `verifiedReadBack: false` 一律 HTTP `400 WRITE_NOT_VERIFIED`；试跑摘要诚实输出 `尝试/成功读取/无权/未核验` 计数。
  - **第八轮审核加固（通用附件失权/超限阻断、统一 4000 字上限与去重）**：`buildInvoiceEvidenceFindings` 与 `collectAuthorizedAttachmentEvidence` 对非发票标签但不可读/失权的可见附件产出 `ATTACHMENT_EVIDENCE_UNVERIFIED`，对超出探测上限（`12`）或内容核验上限（`6`）的附件显式标记 `ATTACHMENT_VERIFICATION_INCOMPLETE`（`status: 'unverified'`），一律阻断 `suggest_approve`；前后端与加载器统一 `E9_MAX_OPINION_LENGTH = 4000`（严禁截断后算哈希，超限返回 `OPINION_TOO_LONG`）；`EmbedApprovalCardView.tsx` 在回填校验期间禁用文本框并双次复核 `opinionDraftRef`，且以 `scheduleAutoReReview` 与 `inFlightReviewKeyRef` 消除双次自动预审。
  - **第九轮审核加固（修订序号原子控制、手动重审重读页面与重复回填幂等）**：迁移 `db/migrations/046_e9_ledger_adoption_revision.sql` 为台账增加 `adopted_revision`，`updateEmbedPreReviewFeedbackAtomic` 以单调条件 SQL 拦截乱序迟到反馈（HTTP `409 STALE_REVISION`）；`EmbedApprovalCardView.tsx` 手动重审与 AI 研判经 `handleManualReReview` 实时重读当前页面授权字段（Fail-Closed 中止超时/报错）；同单据同页面基线同意见的重复点击通过 `lastConfirmedBackfillRef` 跳过冗余 `WfForm` 写入与修订；更新 `tests/browser/e9_embed_e2e.spec.ts` 对齐旧版 v1 只读降级行为。
  - **第十轮审核加固（`adopted_seq` 解耦、`commentState` 实读指纹、独立台账补同步与扫描器哈希边界）**：迁移 `db/migrations/047_e9_ledger_adoption_seq.sql` 分离 `adopted_seq`（操作顺序）与 `adopted_revision`（业务修订数），改回同文仍经 `monotonic_seq_only` 推进序号并拦截迟到中间请求（HTTP `409 STALE_REVISION` 含 `currentAdoptedSeq`）；薄加载器 `haflow:reread-page-result` 附带无原文 `commentState` 指纹，`EmbedApprovalCardView.tsx` 将重复回填短路移至 `check-backfill` 通过后并强校验 `commentState.hash` 与台账同步状态；`server/configAssets/canonicalJson.ts` 收紧数字 PII 边界并豁免规范 64 位 SHA-256 哈希字段。
  - **采纳台账可靠补录与跨单据隔离加固**：`src/utils/e9LedgerSyncState.ts` 按 `(userId, sourceScope, requestId, ledgerId)` 管理纯内存不可变回执（仅在 `WfForm` 回读确认后分配 `revisionSeq`、支持单飞重试与「忽略」冻结，登出/切账号/`401` 清空，绝不落 `localStorage`/`sessionStorage`/URL）；`updateEmbedPreReviewFeedbackAtomic` 的 `monotonic_seq_only` 同步更新 `adopted_attempt_id` 使同文丢响应重试返回 `200` 幂等，`recordEmbedFeedback` 强制返回 `409 ATTEMPT_CONFLICT` 与 `409 SEQUENCE_CONFLICT`；`deploy/e9-lite/e9-ecode-snippet.js` 与 `generateThinE9LoaderScript()` 原样输出逐字节一致（单一尾部换行 `\n`）。
  - **第十二轮审核加固（快照 `e9UserId` 绑定、补录权限复核、异步世代隔离与回执严格核验）**：`computeE9DecisionSnapshotV2` 在 `embed-pre-review` 与 `check-backfill` 双端同步纳入当前 `e9UserId`，`recordEmbedFeedback` 在 `weaver_oa_e9` / `v2` 全路径强制复核 `resolveVerifiedSelfWeaverUserId` 与 `requestId` 绑定（失权/变更返回 `403` 与拒绝审计，零突变）；前端 `EmbedApprovalCardView.tsx` 引入世代令牌与 `AbortController` 隔离开旧预审响应并清理跨单提示，配合 `e9LedgerSyncState.ts` 的 `actionSeq` 与零回退回执校验拦截空包/HTML/错字段回执。
  - **第十三轮审核加固（重审状态作废、旧会话 `401` 隔离、在途回填取消、同单历史隔离与分类核验）**：`EmbedApprovalCardView.tsx` 以显式 `reviewStatus`（`idle | reviewing | ready | failed`）与 `invalidateActiveDecision` 在重审在途或失败时作废旧建议并保留待补录历史列表可见可重试；`src/services/apiClient.ts` 以 `authSessionGeneration` 拦截旧会话迟到 `401` 登出新会话；`fillOpSeqRef` + `cancelInFlightFill` 避免打断 `check-backfill` 后卡死；`isViewingSameBillForHistorical` 叠加 `reviewSeq` 阻断同单旧记录迟到失败提示串扰；`verifyAdoptionFeedbackReceipt` 无条件核验 `op.action`（覆盖历史补录缺省 `suggestedNote` 场景）；并同步 `package-lock.json` 通过 `npm ci --dry-run`。
  - **第十四轮审核加固（已派发回执留存、迟到忽略失败抑制与 `npm 11` 锁文件完整化）**：`EmbedApprovalCardView.tsx` 通过 `dispatchedAttemptsRef`（30s TTL）保留同会话重审/切单期间的已派发 `fill-opinion-request` 绑定，仅在登出/切账号/卸载清空，避免延迟 `WfForm` 回读回执被丢弃；`reportLedgerFeedback` 新增 `isIgnoreActionStillCurrent` 抑制被采纳取代后的迟到 `忽略` 错误提示；`package-lock.json` 由 `npm@11` 重新生成（370 条记录、0 缺失），通过 `npm@11` 与 `npm@10` 干净 `ci --dry-run`。
  - **第十五轮审核加固（回读跨单身份复核、`dispatchSeq` 派发顺序保护与同意见去重）**：`e9LoaderContract.ts`（同步 `deploy/e9-lite/e9-ecode-snippet.js`）在 `pollReadBack()` 回读前重读 `readMinimalLocator()`，单据/流程/表单/节点/账号变化即返 `READBACK_CONTEXT_CHANGED` 拒绝跨单同文误认；`e9LedgerSyncState.ts` 新增客户端 `allocateDispatchSeq` / `latestConfirmedDispatchSeq` 阻止迟到旧派发回执覆盖较新意见或清除较新 `pending_retry`；`EmbedApprovalCardView.tsx` 重绑未消费同意见在途尝试防重复写入与 POST，并在单次覆盖派发及同意见同步后立即清理残留「确认覆盖」按钮。
  - **第十六轮加固与内网/演示体验闭环**：`e9LoaderContract.ts`（逐字节同步 `deploy/e9-lite/e9-ecode-snippet.js`）收紧 `pollReadBack()` 对 `userId` / `isBill` 消失为空的 `READBACK_CONTEXT_CHANGED` 拦截；`e9LedgerSyncState.ts#canReattachDispatchedAttempt` 与 `EmbedApprovalCardView.tsx` 仅允许重绑最新未过期（严格 `< expiresAt`）的在途派发（阻断 `同意 → 暂缓付款 → 同意` ABA 吞单）；`gcTimerId` 到期时若前台仍绑定该尝试则主动解锁按钮并提示一次；移除 `index.html` 外部 Google Fonts 依赖改用本地系统字体栈（消除内网离线 `ERR_EMPTY_RESPONSE`）；`/e9-forms`（`WeaverE9FormPreviewView.tsx`）升级为 `v2.1.0` 薄加载器协议演示宿主，配合仅限非生产环境、白名单流程（`wf_employee_expense_e9` / `wf_expense_pay_e9`）的 `POST /api/demo/e9-forms/resolve-manifest` 与 `POST /api/demo/e9-forms/check-backfill` 完整演练回填与覆盖校验（真实 E9 生产路由与旧版 v1 只读降级机制保持不变）。
  - **`/e9-forms` 隔离演示台账闭环（修复回填后仍可点忽略与旧源码字符串断言）**：新增迁移 `db/migrations/048_e9_demo_prereview_ledger.sql`（独立表 `e9_demo_prereview_ledger`，镜像 `embed_prereview_ledger` 全量 v2 字段）；`server/db/database.ts` 通过严格白名单 `resolveEmbedLedgerTable` 复用全部插入/查询/原子更新/列表逻辑，`server/agents/personalApprovalAgent.ts` 通过 `ledgerKind: 'demo'` 复用 `evaluateExternalItem`、`recordEmbedFeedback` 与 `getEmbedLedgerAndStats`（仅对隔离演示表跳过真实泛微 E9 `verifyWeaverUser` 映射检查，正式表 `embed_prereview_ledger` 仍强制核验 1:1 映射且零演示脏数据）；`server/app.ts` 挂接仅限非生产环境（`403 DEMO_DISABLED_IN_PRODUCTION`）的 `POST /api/demo/e9-forms/pre-review`、`POST /api/demo/e9-forms/ledger/:id/feedback` 与 `GET /api/demo/e9-forms/ledger`；`EmbedApprovalCardView.tsx` 保留 `curLedgerId = frozenFill.ledgerId`（演示记录使用 `edl-` 前缀路由至隔离演示接口）并由 `WeaverE9FormPreviewView.tsx` 回传 `ledgerId`，使回填、覆盖修订、忽略禁用（`409 ALREADY_ADOPTED`）与统计与正式 E9 完全一致；同步放宽 `tests/e9_round10_acceptance.test.ts` 对动态 `checkUrl` 调用的源码断言。
  - **试跑一致性与服务端发布质量门禁（`e9-eval-v2-fen`）**：新增迁移 `db/migrations/049_e9_acceptance_cases_and_gate.sql`（`e9_acceptance_cases`、`e9_validation_runs`）；`server/agents/weaverE9FormRules.ts` 引入纯十进制整数分值换算（`convertDecimalTextToFen`、`parseAmountToFen`、`convertRawAmountToFen`、`formatFenToYuan`），消除 IEEE 754 浮点误差与 `+0.01` 容差并严格区分显式 `0` / 缺失 / 非法值及三态 `hasContract`；`server/connectors/e9WorkbenchService.ts` 对 `synthetic` 试跑采用 `inputValueUnitBasis: 'per_field'` 与 `E9_CANONICAL_SYNTHETIC_SEMANTIC_KEYS` 白名单（禁止对标准元样本按 `wan` 重复换算，实机/正式预审仍严格 `mapped_raw` 且剔除节点隐藏字段），在 `evaluateProductionDataReadiness`、`generateAcceptanceCasesFromRules`、`runWorkflowAcceptanceValidation`（对非实机规则用例选择隐藏映射字段最少的可写审批节点）与 `evaluateWorkflowReleaseGate` 中实现配置指纹绑定强校验，于 `publishBatch` 事务内拦截并支持 `configAssetRoutes.ts` 禁止对 `e9.process.*` / `e9.mapping.*` / `e9.rules.*` 资产直发（HTTP `422 E9_PUBLISH_REQUIRES_WORKBENCH_GATE`），回滚与紧急停用不受门禁阻断。
  - **第十七轮发布门禁完整性修复（有效预期、规则语义覆盖与原子冻结阻断）**：新增纯逻辑模块 `server/connectors/e9AcceptanceGate.ts`（`validateAcceptanceCaseExpectation`、`buildRuleScenarioSpecs`、`evaluateRuleCoverage`、`computeRuleBasisHash`）：前后端全入口拒绝空预期（`NO_EFFECTIVE_EXPECTATION`）、非法数值（`INVALID_EXPECTATION`）、未知规则码（`UNKNOWN_EXPECTED_RULE`）与冲突断言（`CONFLICTING_EXPECTATIONS`），同时保留合法 `0` 元与 `0` 超付；历史空预期脏数据在 `validation/run` 中强制失败（彻底移除 `无显式预期 → passed`）；按语义槽位校验阈值（4 项）、合同（9 项）、发票（5 项）与报销超标（2 项）覆盖完整性，未知/自定义不可推导规则诚实标为 `not_derivable` 并阻断；`generateAcceptanceCasesFromRules` 严格幂等且支持 `mode: 'fill_missing'`；`createAndFreezeBatch` 先全量预校验全部目标流程，任一流程未通过即原子返回 HTTP `422 BATCH_FREEZE_BLOCKED`（零 `frozen` 批次写入、零依赖资产提前发布），`publishBatch` 继续以 `422 BATCH_HAS_BLOCKERS` 阻断历史异常冻结批次（`blocked > 0`），回滚/停用/急停保持畅通；修复 `E9ImplementationWorkbenchPanel.tsx` Tab 1/Tab 3 JSX 嵌套错误、补充规则覆盖状态面板与「一键补齐缺失用例」、标注历史异常冻结批次并修正批次勾选标签对已回滚流程的状态展示（不再误显 `线上 v1.0.0`）。配套操作手册与 156 项回归矩阵见 `docs/E9_ZERO_CODE_IMPLEMENTATION_MANUAL.md` 与 `docs/E9_WORKBENCH_REGRESSION_MATRIX.md`。

Evidence:
- `db/migrations/042_e9_nocode_workbench.sql`、`db/migrations/045_e9_snapshot_v2_and_attempt.sql`、`db/migrations/046_e9_ledger_adoption_revision.sql`、`db/migrations/047_e9_ledger_adoption_seq.sql`、`db/migrations/048_e9_demo_prereview_ledger.sql`、`db/migrations/049_e9_acceptance_cases_and_gate.sql`、`server/connectors/e9LoaderContract.ts`、`server/connectors/e9AcceptanceGate.ts`、`server/connectors/e9WorkbenchService.ts#computeE9DecisionSnapshotV2 / resolveVerifiedSelfWeaverUserId / evaluateWorkflowReleaseGate / evaluateProductionDataReadiness`、`server/agents/weaverE9FormRules.ts#convertDecimalTextToFen / parseAmountToFen`、`server/routes/e9WorkbenchRoutes.ts`、`server/routes/configAssetRoutes.ts`、`src/utils/e9Protocol.ts`、`src/utils/e9LedgerSyncState.ts#canReattachDispatchedAttempt`
- `src/components/modules/E9ImplementationWorkbenchPanel.tsx`、`src/components/embed/EmbedApprovalCardView.tsx`、`src/components/embed/WeaverE9FormPreviewView.tsx`、`deploy/e9-lite/e9-ecode-snippet.js`
- `tests/e9_round17_gate_and_coverage.test.ts`、`tests/e9_trial_consistency_and_gate.test.ts`、`tests/e9_workbench_tdd.test.ts`、`tests/e9_workbench_acceptance.test.ts`、`tests/e9_round5_acceptance.test.ts`、`tests/e9_round7_acceptance.test.ts`、`tests/e9_round8_acceptance.test.ts`、`tests/e9_round9_acceptance.test.ts`、`tests/e9_round10_acceptance.test.ts`、`tests/e9_round12_server_and_receipts.test.ts`、`tests/e9_round13_unit.test.ts`、`tests/e9_round15_unit.test.ts`、`tests/e9_round16_unit.test.ts`、`tests/e9_ledger_sync_state.test.ts`、`tests/browser/e9_zero_code_301_acceptance.spec.ts`、`tests/browser/e9_workbench_e2e.spec.ts`、`tests/browser/e9_ledger_sync_reliability.spec.ts`、`tests/browser/e9_round12_n_matrix.spec.ts`、`tests/browser/e9_round13_acceptance.spec.ts`、`tests/browser/e9_round14_acceptance.spec.ts`、`tests/browser/e9_round15_acceptance.spec.ts`、`tests/browser/e9_round16_acceptance.spec.ts`、`tests/browser/weaver_e9_forms.spec.ts`、`tests/browser/payment_readonly_card.spec.ts`

相关页面：[[goal-agent-and-skills]]、[[risk-monitoring]]、[[architecture]]、[[gotchas]]

