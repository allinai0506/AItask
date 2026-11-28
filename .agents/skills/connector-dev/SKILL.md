---
name: connector-dev
description: 企业连接器适配器、Webhook 加密验签、SSRF 出站策略、低代码流程与跨系统事务补偿规范。在新增或修改连接器、工作流或事务引擎时按需读取。
---

# 企业连接器、低代码流程与跨系统事务规范

## 1. 厂商适配器契约（`server/connectors/adapters/`）
- 新厂商适配器实现 `EnterpriseConnectorAdapter`（`types.ts`）并在 `vendorAdapters.ts` 注册。
- 必须同时提供：
  1. `checkCredentials`：缺失所需环境变量时返回 `ready: false`，出站调用必须 Fail-Closed 返回 `mode: 'external_env_required', delivered: false`；
  2. `verifyWebhookSignature`：使用恒定时间比对（`crypto.timingSafeEqual`）；生产环境或 `CONNECTOR_STRICT_WEBHOOK_SIGNATURE=true` 时，缺密钥或验签失败必须返回 `valid: false`（HTTP `401`）；
  3. `extractExternalPrimaryKey`：保留原始外部业务主键以支持幂等去重；
  4. `buildOutboundRequest` & `parseOutboundResponse`：按厂商业务错误码如实判错（如 HTTP 200 但 `errcode != 0` 仍必须判失败）。
- **诚实边界**：通过 HTTP 网关适配的系统不得在文档中宣称为原生 JDBC 驱动或桌面 RPA 自动化。

## 2. 出站 SSRF 与内网白名单（`server/connectors/urlPolicy.ts`）
- 所有外部 HTTP 请求必须先过出站 URL 策略检查。
- 内网地址仅在命中 `CONNECTOR_INTRANET_ALLOWLIST`（主机名/通配域名/IPv4/CIDR）时放行；云元数据地址 `169.254.169.254` 始终无条件拦截。

## 3. 低代码流程引擎（`connectorAndWorkflowEngine.ts` + `workflowValidator.ts`）
- 仅允许使用标准 8 类节点（`WORKFLOW_NODE_TYPES`）与显式有向边（`edges`），保存/发布前强制校验配置完整性与无环性。
- 条件节点严禁使用 `eval`；审批节点须挂起并校验审批人 RBAC；任一外部写入节点返回 `delivered: false` 时，流程状态严禁标为 `成功`。

## 4. 跨系统事务一致性（`mappingAndTransaction.ts`）
- 执行前必须通过 SQLite 原子占位租约锁定 `idempotencyKey` 防并发重复。
- 重试必须带指数退避与上限（`MAX_ALLOWED_RETRIES`）并持久化中间态。
- 补偿必须执行真实补偿函数并核验结果；拒绝仅写文本日志宣称回滚成功，补偿失败须升级并支持受控人工核销。

## 5. 必跑测试
```bash
npx tsx --test tests/connectors.test.ts tests/workflows.test.ts tests/transaction_consistency.test.ts
```
