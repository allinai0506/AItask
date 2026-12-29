# 泛微 E9 试跑一致性、验收用例与发布质量门禁规范

## 1. 一致性核心约束

1. **金额精确整数分值引擎（`e9-eval-v2-fen`）**：
   - `server/agents/weaverE9FormRules.ts` 新增纯十进制字符串移位换算：`convertDecimalTextToFen`、`formatFenToYuan`、`parseAmountToFen`、`convertRawAmountToFen`。
   - 彻底消除 IEEE 754 浮点误差与 `+0.01` 容差（`100000 + 0.01` 严格判定超付 `0.01 元`）；拒绝负数金额与非零分以下精度；显式区分缺失（`undefined`）、合法 `0`（`'0'`）与非法值（`'abc'`）。
2. **模拟试跑口径分离与防重复换算**：
   - 合成样本（`mode: 'synthetic'`）统一按 `inputValueUnitBasis: 'per_field'` 执行：标准元语义字段按元直接换算为分，**不再**按表单映射单位（如 `wan`）重复乘 `10000`；实机只读抽样（`live_e9_readonly`）、脱敏回放（`masked_replay`）与正式 `embed-pre-review` 统一按 `mapped_raw` 执行映射单位换算。
   - 试跑响应返回 `amountReconciliation`（逐字段原始值/口径/是否跳过重复换算/规范化元）与 `contractReconciliation`（三态 `hasContract`、总额/已付/本次/累计/超付/剩余）。
3. **合成样本受控语义字段白名单**：
   - `extractAuthorizedMappedFields` 仅在 `synthetic` 逻辑验证中开启 `allowCanonicalSyntheticKeys: true`（受 `E9_CANONICAL_SYNTHETIC_SEMANTIC_KEYS` 白名单约束）；`live_e9_readonly`、`masked_replay` 与正式预审保持 `false`。
   - 节点级 `hiddenFieldIds` 在所有模式下继续严格剔除。
4. **正式数据就绪度检查（`evaluateProductionDataReadiness`）**：
   - 启用 `PARAM_APPROVAL_THRESHOLD`（报销/付款表单）时必须映射 `amount` 并明确单位（`yuan`/`wan`）。
   - 启用 `PAY_CONTRACT_CAP` 时必须映射 `hasContract`、`contractAmountYuan`、`historicalPaidYuan` 并明确金额字段单位。
   - 启用 `PAY_TYPE_INVOICE` 时必须映射 `paymentType`，并诚实提示运行时附件/税务查验边界。

## 2. 持久化模型与接口（迁移 `049_e9_acceptance_cases_and_gate.sql`）

- `e9_acceptance_cases`：存放自动生成的规则边界用例（`origin = 'auto_template'`，重新生成时仅替换自动项、保留顾问自定义项）与顾问自定义必测用例（`origin = 'consultant'`）。
- `e9_validation_runs`：保存每次服务端运行结果的不可篡改快照与 `config_fingerprint`（绑定流程、表单、字段映射版本/哈希、金额单位、规则版本/哈希、启用用例哈希及 `evaluatorVersion`）。
- 相关 API（`server/routes/e9WorkbenchRoutes.ts`）：
  - `GET /api/e9-workbench/workflows/:workflowId/acceptance-cases`
  - `POST /api/e9-workbench/workflows/:workflowId/acceptance-cases/generate`
  - `POST /api/e9-workbench/workflows/:workflowId/acceptance-cases`
  - `PUT /api/e9-workbench/workflows/:workflowId/acceptance-cases/:caseId`
  - `DELETE /api/e9-workbench/workflows/:workflowId/acceptance-cases/:caseId`
  - `POST /api/e9-workbench/workflows/:workflowId/validation/run`
  - `GET /api/e9-workbench/workflows/:workflowId/validation/latest`

## 3. 服务端不可绕过发布质量门禁

- **冻结与发布双拦截**：`createAndFreezeBatch` 与 `publishBatch`（SQLite 事务内）均调用 `evaluateWorkflowReleaseGate`；未运行验收、指纹失效（修改映射/单位/规则/用例后）、缺少必测用例、任一必测用例失败或正式数据来源缺失，一律返回 HTTP `422 BATCH_HAS_BLOCKERS` 并记录阻断审计。
- **零旁路**：忽略前端传入的 `passed`/`validationStatus`/`forcePublish` 等字段；`POST /api/config-assets/:assetId/publish` 对 `e9.process.*`、`e9.mapping.*`、`e9.rules.*` 直接返回 HTTP `422 E9_PUBLISH_REQUIRES_WORKBENCH_GATE`。
- **回滚与停用永远放行**：`rollbackBatch`、`rollbackWorkflow` 与 `kill-switch` 不受发布门禁阻断。
- **节点可见性选择**：`runWorkflowAcceptanceValidation` 仅对非实机抽样规则逻辑用例选择隐藏映射字段最少的已登记可写审批节点（若所有节点均隐藏该字段则继续剥离并阻断），绝不削弱运行时节点隐藏安全策略。

## 4. 外部环境边界

- 真实客户泛微 E9 实机字段结构、`WfForm` 事件时序、附件下载权限、税务发票真伪查验及 SSO 票据桥接，均属于 **外部环境待验证** 项。
