---
title: 个人审批代理（Personal Approval Agent）
category: domain
tags: [approval-agent, rules, pre-review, batch-decide, governance]
updated: 2026-12-09
---

# 个人审批代理（Personal Approval Agent）

个人审批代理是面向每位登录用户的**私有审批偏好规则引擎与批量签批工作台**：先按分层规则与可选 AI 辅审对本人待审批事项做预审分流（建议通过 / 建议退回 / 必须亲审），再由用户显式勾选执行真实批量签批。核心服务位于 `server/agents/personalApprovalAgent.ts#PersonalApprovalAgentService`，路由位于 `server/routes/personalApprovalRoutes.ts#createPersonalApprovalRouter`，前端位于 `src/components/modules/PersonalApprovalAgentView.tsx` 与 `PersonalApprovalAgentPanel.tsx`。

## 数据模型与个人隔离（FACT）

迁移 `020_personal_approval_agent.sql` 建立三张表：
- `personal_approval_profiles`：以 `user_id` 为主键，保存个人代理名称、自主模式、大白话审批偏好（`plain_language_preferences`）、兜底结论（`fallback_decision`）、小额放行上限（`auto_approve_max_amount_wan`）、验收必须有佐证开关及默认批示文案。首次访问自动初始化默认配置与 6 条内置起始规则（`buildStarterRules`）。
- `personal_approval_rules`：用户私有规则列表，支持 `manual / ai_compiled / distilled` 三种来源。
- `personal_approval_reviews`：预审命中快照记录。

**FACT（严格归属隔离）**：所有接口仅绑定 `req.auth!` 本人；修改或删除他人规则时抛出「权限不足」，路由层经 `security.denyWithAudit` 返回 403 并写入审计日志。

Evidence:
- `db/migrations/020_personal_approval_agent.sql`
- `server/agents/personalApprovalAgent.ts#getOrInitProfileAndRules / buildStarterRules / updateRule / deleteRule`
- `server/routes/personalApprovalRoutes.ts#handleRuleOwnershipError`
- `tests/personal_approval_agent.test.ts`

## 三层规则优先级与结构化条件（FACT）

规则匹配不依赖随意顺序，而是按 `resolveRuleTier` 划分三层优先级（同层再按 `priority` 升序）：

1. **`hard_guardrail`（硬性红线护栏）**：优先拦截高风险项（如 `agent_step`、`discovery`、`P0`、敏感资金关键词或超额金额），强制判 `must_review`。
2. **`process_scoped`（系统/流程级定向规则）**：绑定具体来源系统（`sourceSystems`）、流程 ID/名称（`processIds / processNames`）及表单字段谓词（`fieldPredicates`，支持 `number/enum/boolean/text` 比较算子与 `all/any` 逻辑，元数据来自 `server/agents/approvalProcessCatalog.ts`）。
3. **`global_fallback`（全局兜底规则）**：通用常规放行/退回规则。

**FACT（无触发条件拦截）**：`hasEffectiveRuleTrigger` 拒绝创建没有任何有效条件的“无脑通配规则”；规则支持上线前只读沙箱试跑（`POST /api/approval-agent/rules/dry-run`），也支持通过 LLM 将大白话偏好编译为结构化规则草稿（`POST /api/approval-agent/compile-preference`，无密钥时 Fail-Closed 503）。

Evidence:
- `server/agents/personalApprovalAgent.ts#resolveRuleTier / hasEffectiveRuleTrigger / normalizeRuleConditions / dryRunRule / compilePreferencesToRules / extractAmountInWan`
- `server/agents/approvalProcessCatalog.ts`

## 预审分流与批量签批红线（FACT）

```mermaid
flowchart LR
    Pending["本人名下待审批队列<br/>work_acceptance / agent_step / workflow_approval / discovery / standalone"]
    Pending --> Pre["POST /approval-agent/pre-review<br/>规则引擎确定性评估 + 可选 useAi"]
    Pre --> Bucket["分流结论<br/>suggest_approve / suggest_reject / must_review"]
    Bucket --> User["人类显式勾选确认"]
    User --> Batch["POST /approval-agent/batch-decide<br/>单次最多 50 项"]
    Batch --> WA["work_acceptance<br/>查 workitem:accept + 七要素 + 事务落库"]
    Batch --> AS["agent_step<br/>查 agent:execute_high_risk + approveHighRiskStep"]
    Batch --> WF["workflow_approval<br/>查 workflow:approve + resolveWorkflowApproval"]
    Batch --> Block["discovery / standalone<br/>显式拒绝盲批，要求进详情核验"]
```

- **默认不自动执行**：`runPreReview` 只做预审建议，不改动任何业务审批状态；仅当用户主动发起 `POST /api/approval-agent/batch-decide`（单次上限 50 项）才执行真实签批。
- **逐项重检真实权限与门禁**：`batchDecide` 内部不信任预审结果，对每一项重新执行 RBAC 校验与业务红线：
  - `work_acceptance`：重验 `workitem:accept`、`canAcceptWorkItem`、[[seven-elements-gate]]、状态机合法性，并在 SQLite 事务中原子写入验收 Evidence、更新 WorkItem 与待审批单、写审计；
  - `agent_step`：重验 `agent:execute_high_risk` 与 `canControlExecution`，委托 `runtime.approveHighRiskStep`；
  - `workflow_approval`：重验 `workflow:approve`，委托 `workflowEngine.resolveWorkflowApproval`；
  - `discovery` 与 `standalone`：**硬性禁止批量盲批**，明确返回错误要求进入详情页逐项核验。
- **只读预审缓存例外**：`src/services/apiClient.ts#isReadOnlyPreReviewPost` 仅对 `POST /approval-agent/pre-review` 且 `{ useAi: false, persistHits: false }` 的纯只读预审启用 45 秒前端短期缓存，避免切换页签重复计算。

Evidence:
- `server/agents/personalApprovalAgent.ts#runPreReview / batchDecide / evaluateExternalItem`
- `server/routes/personalApprovalRoutes.ts#createPersonalApprovalRouter`
- `server/security/embedPolicy.ts#resolveEmbedSecurityPolicy / isEmbedOriginAllowed`
- `src/services/apiClient.ts#isReadOnlyPreReviewPost`
- `tests/personal_approval_agent.test.ts`
- `tests/embed_approval_card.test.ts`

## 嵌入式原位审批副驾（泛微 E9 阶段 2，FACT）

除站内批量队列外，个人审批代理支持为外部老 OA（如泛微 Ecology 9）提供单据级原位预审副驾：
- **单据预审接口**：`POST /api/approval-agent/embed-pre-review`（强制 `requireAuth`，受 `pack-approval` 能力包门禁控制）调用 `evaluateExternalItem`，复用三层规则匹配、企业 AI 治理硬护栏与小额上限；启用 `pack-knowledge` 且具备 `knowledge:read` 时只读检索最多 4 条启用中的制度审查规则作为 `matchedKnowledgeRefs` 溯源依据；传入 `useAi: true` 且未配置大模型时严格 Fail-Closed 返回 `aiStatus: 'not_configured'`。
- **嵌入来源安全策略**：`server/security/embedPolicy.ts#resolveEmbedSecurityPolicy` 解析 `HAFLOW_EMBED_ALLOWED_ORIGINS`（拒绝 `*` 通配符与非法协议，默认仅 `'self'`），并在 `/embed` 与 `/embed/*` 路由上限定下发 `Content-Security-Policy: frame-ancestors ...`，不影响主站 `/` 嵌入兼容性。
- **去壳轻路由与 E9 挂载模板**：`src/components/embed/EmbedApprovalCardView.tsx` 挂载于 `/embed/approval-card`（不加载 `AppShell` 与主工作台），配合 `deploy/e9-lite/e9-ecode-snippet.js`（薄加载器 `v2.1.0`）通过严格校验 `event.origin` 的 `postMessage` 协议完成握手（`haflow:embed-ready` / `haflow:locate-request`）、能力协商（缺失 4 项必需能力即降级只读建议与手动复制，移除 v1 写入旁路）与经权威 `WfForm` 读回核验的意见回填。
- **一次性免登票据与伴生插件 v1.5.0（阶段 3）**：`server/security/embedTicketService.ts#EmbedTicketService` 提供 60 秒单次原子核销票据（`POST /api/auth/embed-ticket` 与 `POST /api/auth/embed-exchange`，SHA-256 索引、绑定 `purpose` 与可选 `targetOrigin`）；`/embed/approval-card` 支持 `?ticket=`（立即剥离地址栏）与 `haflow:auth-ticket` 免登换票；`extensions/haflow-bs-copilot/` 升级至 `v1.5.0` 新增「智能审批副驾」页签并保留全部 M4 多帧脱水与 HITL 能力。详细集成规范见 `docs/E9_EMBED_INTEGRATION_GUIDE.md`。
- **预审台账与采纳反馈闭环（ROI 看板）**：迁移 `031_embed_prereview_ledger.sql` 建立 `embed_prereview_ledger` 表，迁移 `045_e9_snapshot_v2_and_attempt.sql` 扩展 `snapshot_version`、`snapshot_payload_json`、`adopted_attempt_id` 与 `adopted_opinion_hash`，迁移 `046_e9_ledger_adoption_revision.sql` 新增业务修订次数 `adopted_revision`，迁移 `047_e9_ledger_adoption_seq.sql` 新增独立单调操作序号 `adopted_seq`；`evaluateExternalItem` 每次落库并返回 `ledgerId`；`POST /api/approval-agent/embed-ledger/:id/feedback` 记录 `adopted_direct / adopted_edited / ignored` 与 `finalOpinion`（严格归属本人，越权 403 + 审计；统一上限 `E9_MAX_OPINION_LENGTH = 4000`，严禁静默截断，超限 `400 OPINION_TOO_LONG`；显式 `verifiedReadBack: false` 一律 HTTP `400 WRITE_NOT_VERIFIED`；`v2` 快照行强制校验 `verifiedReadBack === true`、`attemptId`、`requestId` 与 `opinionHash`，同次或同文幂等、异次默认 `409 DUPLICATE_ADOPTION`，仅显式 `reviseAfterAdoption: true` 时经 SQLite 条件原子更新 `updateEmbedPreReviewFeedbackAtomic` 修订原行并写只追加审计日志，改回同文不增 `adopted_revision` 但经 `monotonic_seq_only` 原子推进 `adopted_seq` 并同步更新 `adopted_attempt_id`，使同文丢响应重试返回 **200 幂等**；同 `attemptId` 冲突返 `409 ATTEMPT_CONFLICT`、异 `attemptId` 复用当前序号返 `409 SEQUENCE_CONFLICT`、乱序迟到请求返回 `409 STALE_REVISION`；已采纳记录禁改 `ignored` 返回 `409 ALREADY_ADOPTED`；手动复制不记采纳，历史记录不追溯改写）；前端通过纯内存分域状态机 `src/utils/e9LedgerSyncState.ts` 按 `(userId, sourceScope, requestId, ledgerId)` 隔离不可变回执与单飞重试（`重试同步台账` / `补录此历史记录`），`WfForm` 回读成功但反馈失败时冻结「忽略」按钮并保留原 `ledgerId` 补录（仅驻留同一 iframe 登录会话内存，登出/切账号/`401` 清空，绝不落 `localStorage`/`sessionStorage`/URL）；`GET /api/approval-agent/embed-ledger` 聚合真实 ROI 指标（高风险拦截、采纳率及透明启发式公式 `直接采纳 × 3 分钟 + 改写采纳 × 1.5 分钟`，非企业视角禁查 `?scope=enterprise`）；`POST /api/approval-agent/embed-ledger/:id/distill-rule` 支持在 `src/components/modules/EmbedPreReviewLedgerPanel.tsx` 一键沉淀 `distilled` 个人规则。
- **第十二轮加固（预审串单、补录权限、乱序提示与回执核验）**：服务端 `recordEmbedFeedback` 对 `weaver_oa_e9` / `v2` 严格执行本人 E9 映射与快照 `e9UserId` 校验（失权/停用/共享/变更返回 `403 E9_USER_MAPPING_INVALID` / `E9_USER_MAPPING_MISMATCH` 并写只追加拒绝审计，代理安全模式下透传 `422` + `X-HAFlow-Original-Status: 403`）及采纳/未采纳 `ignored` 双路径 `requestId` 强绑定（`400 REQUEST_ID_REQUIRED` / `REQUEST_ID_MISMATCH`）；前端 `EmbedApprovalCardView.tsx` 增加 `sessionEpochRef`、`contextEpochRef`、`reviewSeqRef` 与 `AbortController` 杜绝旧预审覆盖新单据，移除 `fromUserAction` 跨单提示泄漏，使用单调 `noticeIdRef` 保护同文新提示定时器；`e9LedgerSyncState.ts` 新增 `actionSeq`（`beginIgnoreAction` / `applyIgnoredSuccess`）与零回退严格回执核验（`verifyAdoptionFeedbackReceipt` / `verifyIgnoredFeedbackReceipt` / `applyFeedbackUnverified`），配合 `apiClient.ts#apiRequest` 的 `requireJsonBody: true` 拦截 `204`、空对象、HTML 及任一字段不匹配回执并保持 `pending_retry`。
- **第十三轮加固（重审作废旧建议、旧会话 401 隔离、在途回填取消、同单历史隔离与分类核验）**：`EmbedApprovalCardView.tsx` 新增 `reviewStatus`（`idle | reviewing | ready | failed`）与 `invalidateActiveDecision`，重审在途或失败立即隐藏/禁用旧 `建议通过`、`忽略` 与回填按钮，同时将 `e9-historical-pending-syncs` 与 `e9-other-bills-pending` 保持在 `{result && ...}` 之外确保已确认待补录记录仍可重试；`src/services/apiClient.ts` 引入 `authSessionGeneration`，配合 `submitLedgerOp`/`reportLedgerFeedback` 先判会话归属再判 `sessionInvalidated`，阻断旧会话迟到 `401` 登出新会话或清空待补录记录；`fillOpSeqRef` + `cancelInFlightFill` 防止重审打断 `check-backfill` 后回填按钮卡死；`isViewingSameBillForHistorical` 绑定 `reviewSeq`，防止同单旧记录迟到失败提示干扰新记录 `已同步台账`；`verifyAdoptionFeedbackReceipt` 在缺少 `opts.suggestedNote` 的历史补录场景下仍强校验 `feedbackAction === op.action`。
- **第十四轮加固（已派发回执留存与迟到忽略失败抑制）**：`EmbedApprovalCardView.tsx` 新增 `dispatchedAttemptsRef`（30 秒后台 TTL）与 `resetSessionFillState`，确保同会话重审/切单/字段刷新仅将前台尝试标为 `detached` 而不丢弃已派发回执（有效回执晚到仍自动补入原台账或暴露历史补录入口，登出/切账号/卸载则严格清空）；`reportLedgerFeedback` 新增 `isIgnoreActionStillCurrent`，拦截被采纳或新 `actionSeq` 取代后的迟到 `忽略` 失败（`409`/`200 {}`/`Failed to fetch`），杜绝覆盖采纳成功提示。
- **第十五轮加固（回读身份复核、`dispatchSeq` 派发顺序保护与同意见去重）**：`e9LoaderContract.ts`（及逐字节同步的 `e9-ecode-snippet.js`）在 `pollReadBack()` 回读前重查 `readMinimalLocator()`，单据/流程/表单/节点/账号变更即返回 `READBACK_CONTEXT_CHANGED` 拒绝把另一张单据的同文意见当成成功证据；`e9LedgerSyncState.ts` 新增客户端 `allocateDispatchSeq` 与 `latestConfirmedDispatchSeq` 守卫，迟到旧派发回执直接记 `'superseded'`（不消耗 `revisionSeq`、不覆盖较新意见、不抹掉 `pending_retry` 按钮）；`EmbedApprovalCardView.tsx` 在 5 秒超时后重点击同意见时直接重绑未消费在途尝试（零重复写入与 POST），并在派发单次覆盖确认及同意见成功同步时立即清理过期「确认覆盖」按钮。
- **第十六轮加固（ABA 防吞单、身份消失拦截、30 秒 GC 解锁、字体离线化与 `/e9-forms` v2.1.0 演示协议）**：`e9LedgerSyncState.ts#canReattachDispatchedAttempt` 仅在候选尝试仍为最新派发且 `nowMs < expiresAt` 时允许重绑（`EmbedApprovalCardView.tsx` 同时以 `localDispatchSeqRef` 兜底空 `ledgerId` 场景），杜绝 `同意 → 暂缓付款 → 同意` 吞掉第三次写入；`e9LoaderContract.ts` 与 `deploy/e9-lite/e9-ecode-snippet.js` 拦截 `userId`/`isBill` 消失为空返回 `READBACK_CONTEXT_CHANGED`；`gcTimerId` 到期若仍为前台等待则清除 `activeAttemptRef` 并释放按钮禁用态；全站移除外部 Google Fonts 引用改用本地系统字体栈；`/e9-forms` 升级为 `v2.1.0` 薄加载器协议演示宿主（仅非生产环境隔离接口，保留旧版 v1 只读降级机制）。

Evidence:
- `db/migrations/031_embed_prereview_ledger.sql`、`db/migrations/045_e9_snapshot_v2_and_attempt.sql`、`db/migrations/046_e9_ledger_adoption_revision.sql`、`db/migrations/047_e9_ledger_adoption_seq.sql`
- `server/agents/personalApprovalAgent.ts#recordEmbedFeedback / getEmbedLedgerAndStats / distillRuleFromEmbedLedger`
- `src/components/modules/EmbedPreReviewLedgerPanel.tsx`、`src/components/embed/WeaverE9FormPreviewView.tsx`、`src/utils/e9Protocol.ts`、`src/utils/e9LedgerSyncState.ts#allocateDispatchSeq / canReattachDispatchedAttempt / verifyAdoptionFeedbackReceipt / verifyIgnoredFeedbackReceipt`、`src/services/apiClient.ts#setMemoryAuthToken / apiRequest`
- `tests/e9_ledger_sync_state.test.ts`、`tests/e9_round12_server_and_receipts.test.ts`、`tests/e9_round13_unit.test.ts`、`tests/e9_round15_unit.test.ts`、`tests/e9_round16_unit.test.ts`、`tests/browser/e9_ledger_sync_reliability.spec.ts`、`tests/browser/e9_round12_n_matrix.spec.ts`、`tests/browser/e9_round13_acceptance.spec.ts`、`tests/browser/e9_round14_acceptance.spec.ts`、`tests/browser/e9_round15_acceptance.spec.ts`、`tests/browser/e9_round16_acceptance.spec.ts`、`tests/browser/weaver_e9_forms.spec.ts`、`tests/browser/payment_readonly_card.spec.ts`

相关页面：[[work-item-lifecycle]]、[[agent-execution]]、[[connectors-integrations]]、[[auth-rbac-audit]]

