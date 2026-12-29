# HAFlow × 泛微 OA E9 原位嵌入审批副驾 — 阶段 2 详细集成与协议说明书

> **关联实施文档**：[零代码实施操作手册（#301 标准作业）](./E9_ZERO_CODE_IMPLEMENTATION_MANUAL.md) · [试跑一致性与发布质量门禁规范](./E9_WORKBENCH_VALIDATION_AND_RELEASE.md) · [回归测试矩阵](./E9_WORKBENCH_REGRESSION_MATRIX.md)
> **适用对象**：企业 IT / 泛微 Ecology 9（E9）实施顾问 / 私有化部署运维 / HAFlow 二次开发工程师。  
> **状态**：阶段 2 已落地并通过类型检查、生产构建、服务端集成测试（`tests/embed_approval_card.test.ts`）与浏览器端到端实测。本文档所有路径、字段名、协议与安全策略均与仓库真实代码严格对齐。

---

## 一、背景与架构选型（为什么是“HAFlow 嵌入泛微 E9”）

面对**泛微 OA E9** 这类缺乏原生 AI 能力的存量系统（不同于自带 AI 能力的 E10），客户核心诉求是：
1. **不改变员工审批入口**：审批人依然停留在泛微 E9 流程页阅读表单、查看附件、点击提交，天然沿用泛微原有的会签、电子签章、组织流转与审计记录。
2. **零侵入、可灰度、可卸载**：无需修改泛微后台 Java 源码或数据库表结构，通过前端 `Ecode` / 自定义代码块挂载右侧抽屉 iframe，随时可按流程或按部门灰度启停。
3. **极简旁挂部署**：搭配阶段 1 的 `HAFLOW_ENABLED_PACKS=e9-lite`，单容器仅启用 `core` + `pack-approval` + `pack-knowledge`，不强迫客户部署全量任务中枢与 8 大连接器。

### 整体拓扑与三档嵌入梯度

| 嵌入层级 | 形态 | 适用客户 | 最终签批动作归属 | 当前状态 |
| --- | --- | --- | --- | --- |
| **L1 伴生插件端** | 浏览器 MV3 侧边栏插件（`extensions/haflow-bs-copilot/`） | IT 不愿修改泛微表单、老旧多帧系统 | 审批人在泛微原生页面点提交 | 阶段 3 升级直连 `/embed/approval-card` |
| **L2 原位微前端 / iframe** | 去壳轻路由 **`/embed/approval-card`** + `Ecode` 抽屉脚本 | 允许在流程表单挂载 `Ecode` 或自定义 Tab | 副驾生成风险与意见 → 一键回填泛微签批栏 → 人工点提交 | **阶段 2 已完成** |
| **L3 无头协议 API** | 服务端直调 `POST /api/approval-agent/embed-pre-review` | 有自研门户或强管控 IT | 100% 停留在原系统原生界面 | **阶段 2 已完成** |

### 核心文件清单

| 路径 | 职责 |
| --- | --- |
| `server/security/embedPolicy.ts` | 解析 `HAFLOW_EMBED_ALLOWED_ORIGINS`，拒绝通配符 `*` 与非法 URL，生成 `frame-ancestors` CSP 指令 |
| `server/agents/personalApprovalAgent.ts` | `PersonalApprovalAgentService.evaluateExternalItem()`：复用三层审批规则、企业 AI 治理硬护栏与小额上限，支持可选 Fail-Closed AI 语义研判 |
| `server/routes/personalApprovalRoutes.ts` | `POST /api/approval-agent/embed-pre-review`：鉴权、参数校验、只读检索启用中的知识库审查规则（`pack-knowledge` 开启且有 `knowledge:read` 时） |
| `server/app.ts` | 仅对 `/embed` 与 `/embed/*` 路由挂载 `Content-Security-Policy: frame-ancestors ...` 中间件；在 `GET /api/system/capabilities` 暴露 `embed` 策略摘要 |
| `server/runtimeEntry.ts` | 生产模式托管 SPA HTML 时对 `/embed` 与 `/embed/*` 同步附加 `frame-ancestors` 响应头 |
| `src/components/embed/EmbedApprovalCardView.tsx` | 去壳轻路由视图（无 `AppShell` 顶栏/侧边栏，适配 `380–480px` 抽屉宽），实现严格 `postMessage` 校验、内联登录、预审展示、制度依据溯源与一键回填 |
| `src/App.tsx` | `isEmbedApprovalCardRoute()` 命中 `/embed/approval-card` 时直接懒加载 `EmbedApprovalCardView`，不预加载主工作台 chunk 或业务 API |
| `deploy/e9-lite/e9-ecode-snippet.js` | 零依赖、无 `innerHTML` 的泛微 E9 `Ecode` / 流程自定义代码块挂载模板 |
| `deploy/e9-lite/e9-mock-host.html` | 独立泛微 E9 审批表单仿真宿主页，用于本地联调 `postMessage` 握手、推送与意见回填 |
| `deploy/e9-lite/.env.e9-lite.example` | E9 Lite 单容器部署环境变量模板（与 `docker-compose.yml` 1:1 对齐，零硬编码密钥） |
| `deploy/e9-lite/e9-field-probe.js` | 泛微 E9 页面只读字段排查脚本（F12 控制台生成 `CONFIG.SELECTORS`，屏蔽密码/UKey 字段） |
| `deploy/e9-lite/l3-headless-pre-review-example.ts` | L3 无头协议集成模板（服务端预审 + 可选泛微字段回写 / IM Webhook 通知，默认安全预演） |
| `deploy/e9-lite/PILOT_CHECKLIST.md` | 泛微 E9 真实租户与大模型密钥试点联调验收清单（含回滚方案与签收表） |
| `deploy/e9-lite/e9-sso-ticket-bridge.jsp.example` | 泛微 E9 服务端零二次登录 HMAC 断言换票 JSP 参考模板（零硬编码密钥，仅下发 60 秒一次性 `embedTicket`） |
| `deploy/e9-lite/E9_EM7_AND_NGINX_GUIDE.md` | 10 秒应急回滚、灰度放量、EM7 移动端底部抽屉、Nginx HTTPS `/haflow/` 反代与流程跨版本升级手册 |
| `tests/embed_approval_card.test.ts` | 覆盖嵌入白名单解析、CSP 路由隔离、单据预审、制度引用、Fail-Closed AI 与 `pack-approval` 门禁的自动化测试 |

---

## 二、安全与隔离设计

### 2.1 `HAFLOW_EMBED_ALLOWED_ORIGINS` 白名单策略（`server/security/embedPolicy.ts`）

- **配置格式**：逗号分隔的精确 `http://` 或 `https://` Origin（不含路径、查询串、哈希、用户名/密码）。
  ```env
  HAFLOW_EMBED_ALLOWED_ORIGINS=https://oa.corp.internal,http://e9.corp.local:8080
  ```
- **严格 Fail-Closed 校验规则**：
  - 留空时：`configured: false`，`allowedOrigins: []`，`frameAncestorsDirective: "'self'"`（默认仅允许同源嵌入）。
  - 拒绝通配符 `*`、非 `http:`/`https:` 协议（如 `javascript:`）、带路径（`/subpath`）、带查询串（`?a=1`）、带片段（`#x`）或含凭据（`user:pass@host`）的非法项。
  - 被拒绝的 token 不会静默放行，而是如实收集在 `rejectedTokens` 数组中返回于 `GET /api/system/capabilities` 的 `embed.rejectedTokens`，便于部署排查。
  - 合法项自动去重后拼装为：`Content-Security-Policy: frame-ancestors 'self' <origin1> <origin2> ...`。

### 2.2 响应头作用域严格隔离

`Content-Security-Policy: frame-ancestors ...` **仅**在请求路径满足 `req.path === '/embed' || req.path.startsWith('/embed/')` 时下发（覆盖开发模式 Vite 中间件与生产模式 `runtimeEntry.ts` SPA 回退）：
- `GET /embed/approval-card` → 携带 `Content-Security-Policy: frame-ancestors 'self' <allowedOrigins>`
- `GET /`（主工作台） → **不附加** `frame-ancestors`，保持主应用与管理台原有部署兼容性。

### 2.3 `postMessage` 双向来源校验与 DOM 安全

- **嵌入卡片侧（`EmbedApprovalCardView.tsx`）**：
  - 仅信任同源（`window.location.origin`）、`capabilities.embed.allowedOrigins` 白名单内 Origin，或当白名单为空时 URL 显式传入的合法 `parentOrigin` 参数。
  - 监听 `window.addEventListener('message')` 时先校验 `isTrustedHostOrigin(event.origin)`，不符合直接丢弃。
  - 所有回传 `postMessage`（`haflow:embed-ready`、`haflow:fill-opinion`）均传入精确目标 Origin，严禁使用 `'*'`。
  - 所有单据标题、正文、风险标签、制度条款全部走 React 安全文本绑定，零 `dangerouslySetInnerHTML`。
- **泛微 E9 宿主页侧（`deploy/e9-lite/e9-ecode-snippet.js`）**：
  - 仅校验并接受同时满足 `event.origin === new URL(HAFLOW_BASE_URL).origin` **且** `event.source === iframe.contentWindow` 的消息。
  - 所有悬浮按钮、抽屉头部、提示 Toast 均使用 `document.createElement` + `textContent` 创建，零 `innerHTML` 拼接。
  - 写入泛微原生签批意见框时，调用 `HTMLTextAreaElement.prototype.value` 原生 setter 并派发 `input` + `change` 冒泡事件，确保 React 受控输入框也能正确同步状态。

### 2.4 会话与令牌边界

- 前端 Bearer Token 仅存放于模块级内存变量（`memoryAuthToken`），绝不写入 `localStorage` / `sessionStorage`。
- 配合服务端下发的 `HttpOnly` Cookie，在刷新页面或重新打开抽屉时经 `GET /api/auth/session` 无感恢复会话。
- 阶段 3 新增一次性免登票据（`POST /api/auth/embed-ticket` + `POST /api/auth/embed-exchange`）后，企业门户/E9 服务端或伴生插件可免输密码建立受控短期会话。

---

## 三、后端 API 契约

### 3.1 `GET /api/system/capabilities`（公开只读）

返回当前启用能力包与嵌入策略摘要（不泄露任何密钥）：

```json
{
  "profileId": "e9-lite",
  "isLite": true,
  "enabledPacks": ["core", "pack-approval", "pack-knowledge"],
  "disabledPacks": ["pack-tasks", "pack-agents", "pack-aibase"],
  "defaultModule": "approvalagent",
  "unknownTokens": [],
  "embed": {
    "configured": true,
    "allowedOrigins": ["https://oa.corp.internal"],
    "rejectedTokens": [],
    "frameAncestorsDirective": "'self' https://oa.corp.internal"
  }
}
```

### 3.2 `POST /api/approval-agent/embed-pre-review`

- **鉴权**：强制 `requireAuth`（未登录返回 `401`）。
- **能力包门禁**：依赖 `pack-approval`；若当前实例未启用该能力包，返回 `404 { "code": "CAPABILITY_PACK_DISABLED", "pack": "pack-approval" }`。
- **请求体**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `title` | `string` | 是 | 审批单标题；为空返回 `400` |
| `externalId` | `string` | 否 | 外部单据号（如泛微 `requestid`），默认生成 `EXT-<随机8位>` |
| `detailText` / `content` | `string` | 否 | 审批正文摘要、关键条款文本 |
| `sourceSystem` | `string` | 否 | 来源系统标识，默认 `'泛微OA'`（传入 `'weaver_oa_e9'` 可自动归一化映射） |
| `processId` | `string` | 否 | 流程 ID（用于定向匹配 `process_scoped` 规则） |
| `processName` | `string` | 否 | 流程名称 |
| `formName` | `string` | 否 | 表单表名（如 `formtable_main_12`） |
| `applicant` / `ownerName` | `string` | 否 | 发起人姓名 |
| `amountWan` | `number \| null` | 否 | 涉资总额（万元）；未显式传入时服务端自动从标题+正文正则抽取 `extractAmountInWan` |
| `priority` | `'P0' \| 'P1' \| 'P2' \| 'P3'` | 否 | 紧急程度 |
| `evidenceCount` | `number` | 否 | 附件数量（`0` 会触发「未见附件佐证」风险标签） |
| `isOverdue` | `boolean` | 否 | 是否已超期 |
| `formFields` | `object` | 否 | 结构化自定义表单字段（用于 L1 表单谓词匹配） |
| `useAi` | `boolean` | 否 | 是否请求大模型深度研判（默认 `false`，仅走确定性规则引擎；设为 `true` 且未配模型密钥时严格 Fail-Closed 返回 `aiStatus: 'not_configured'`） |

- **响应体**：

```json
{
  "item": {
    "targetKey": "external:weaver_oa:E9-REQ-20261219-0088",
    "targetKind": "workflow_approval",
    "targetId": "E9-REQ-20261219-0088",
    "title": "华东数据中心 UPS 维保合同付款审批",
    "decision": "must_review",
    "engineSource": "rule",
    "matchedRuleId": "...",
    "matchedRuleName": "涉及大额资金/合同/采购/报价条款必须亲审",
    "reason": "命中个人规则「涉及大额资金/合同/采购/报价条款必须亲审」（命中关键词「合同」）。",
    "suggestedNote": "",
    "riskFlags": ["未见附件佐证", "识别金额 18.5 万元"],
    "confidence": 0.92
  },
  "profile": {
    "agentName": "我的审批代理",
    "enabled": true,
    "autoApproveMaxAmountWan": 1,
    "requireEvidenceForAcceptance": true
  },
  "matchedKnowledgeRefs": [
    {
      "id": "...",
      "title": "预付款上限与银行保函硬约束",
      "scenario": "采购合同",
      "severity": "红线必拦",
      "policyRef": "《企业合同法务审查红线与付款底线管理办法（2026版）》第一条",
      "suggestedClause": "..."
    }
  ],
  "aiStatus": "skipped",
  "aiMessage": "",
  "llmConfigured": false
}
```

- **评估优先级链（与站内批量预审完全一致）**：
  1. 个人三层规则引擎（`hard_guardrail` → `process_scoped` → `global_fallback`，同层按 `priority` 升序）。
  2. 企业级 AI 治理硬护栏（`approvalAmountThresholdWan`、`requireHumanApprovalForHighRisk`）：即便个人规则建议放行，触及企业红线仍强制升级为 `must_review`。
  3. 个人小额放行上限（`autoApproveMaxAmountWan`）。
  4. 当 `pack-knowledge` 已启用且当前用户拥有 `knowledge:read` 权限时，只读按关键词与锚点词（合同/采购/付款/报价/预算/印章/授权/赔付/违约/招投标/用印/报销）为启用中的审查规则打分，返回得分 `>= 2` 的前 4 条制度溯源引用。
  5. 当 `useAi: true` 时：未配置 LLM 密钥诚实返回 `aiStatus: 'not_configured'`（不伪造 AI 结论）；已配置则调用 `llm.generateJson` 并按严格 Schema 输出语义研判结果。

---

## 四、`postMessage` 双向通信协议与 URL 参数

### 4.1 时序图

```mermaid
sequenceDiagram
    participant E9 as 泛微 E9 表单页 (e9-ecode-snippet.js)
    participant Card as HAFlow 副驾卡片 (/embed/approval-card)
    participant API as HAFlow 服务端 (/api)

    E9->>Card: 加载 iframe ?parentOrigin=https://oa.corp.internal
    Card->>API: GET /api/system/capabilities + GET /api/auth/session
    Card->>E9: postMessage { type: "haflow:embed-ready", version: "1.0", packEnabled }
    E9->>E9: 校验 event.origin 与 event.source
    E9->>Card: postMessage { type: "haflow:approval-context", payload: {...} }
    Card->>Card: 校验 event.origin 在允许列表内
    Card->>API: POST /api/approval-agent/embed-pre-review (Bearer / Cookie)
    API-->>Card: 返回 decision / riskFlags / matchedKnowledgeRefs / suggestedNote
    Note over Card: 审批人可微调意见或触发「深度 AI 研判」
    Card->>E9: postMessage { type: "haflow:fill-opinion", version: "1.0", payload: { opinion, decision, riskFlags } }
    E9->>E9: 写入 textarea[name="remark"] 并派发 input + change 事件
    Note over E9: 审批人在泛微原生表单核对并人工点击提交
```

### 4.2 消息类型字典

| `type` | 方向 | 关键 `payload` 字段 | 触发时机与行为 |
| --- | --- | --- | --- |
| `haflow:embed-ready` | Card → Host | `{ version: "1.0", packEnabled: boolean }` | 卡片完成启动探测后发出，通知宿主可推送当前单据 |
| `haflow:approval-context` | Host → Card | `{ sourceSystem, externalId, title, processName, processId, formName, applicant, amountWan, priority, evidenceCount, isOverdue, content, formFields }` | 宿主响应握手或用户切换/重读单据时发出；卡片收到后自动触发规则预审 |
| `haflow:fill-opinion` | Card → Host | `{ externalId, decision, opinion, riskFlags, matchedRuleName }` | 用户点击「一键回填到泛微 OA」时发出；宿主写入原生签批意见框，若未定位到输入框则降级复制到剪贴板 |
| `haflow:request-refresh` | Card → Host | 无 | 预留：卡片请求宿主重新采集 DOM 并推送最新单据 |
| `haflow:embed-close` | Card → Host | 无 | 预留：卡片请求宿主收起右侧抽屉 |

### 4.3 `/embed/approval-card` 支持的 URL 查询参数

在不便使用 `postMessage` 的静态链接/自定义 Tab 场景，也支持通过 URL 参数直接预填初始单据：

- `parentOrigin`：宿主页面 Origin（仅在 `HAFLOW_EMBED_ALLOWED_ORIGINS` 未配置时作为显式兜底信任来源）
- `externalId` 或 `requestid`：外部流程请求 ID
- `title`：审批单标题（传入时自动收起手动编辑区，登录后立即执行预审）
- `content` 或 `detailText`：正文摘要
- `sourceSystem`：来源系统名称（默认 `泛微OA`）
- `processId` 或 `workflowid`：流程 ID
- `processName`：流程名称
- `formName`：表单表名
- `applicant` 或 `ownerName`：发起人姓名
- `amountWan`：涉及金额（万元）
- `priority`：`P0` / `P1` / `P2` / `P3`
- `evidenceCount`：附件数（非负整数）
- `isOverdue`：`1` 或 `true`

---

## 五、泛微 OA E9 `Ecode` 部署与字段适配步骤

1. **配置 HAFlow 服务端白名单并启动**
   ```bash
   # docker-compose（deploy/e9-lite/docker-compose.yml）或环境变量注入
   export HAFLOW_ENABLED_PACKS=e9-lite
   export HAFLOW_EMBED_ALLOWED_ORIGINS=https://oa.corp.internal
   cd deploy/e9-lite && docker compose up -d --build
   ```
2. **核对响应头与能力清单**
   ```bash
   # 确认 /embed/approval-card 返回 frame-ancestors
   curl -sI http://127.0.0.1:3000/embed/approval-card | grep -i content-security-policy

   # 确认 /api/system/capabilities 中 embed.configured === true 且 rejectedTokens 为空
   curl -fsS http://127.0.0.1:3000/api/system/capabilities
   ```
3. **定制并粘贴 `deploy/e9-lite/e9-ecode-snippet.js`**
   - 修改顶部 `CONFIG.HAFLOW_BASE_URL` 为 HAFlow 实际 HTTPS 访问地址（无尾部斜杠）。
   - 若泛微 E9 表单采用自定义 `fieldXXXX` ID，按实际情况更新 `CONFIG.SELECTORS`：
     - `requestIdInput`：默认 `'input[name="requestid"], #requestid'`
     - `title`：默认 `'#requestname, input[name="requestname"], .wea-req-workflow-title'`
     - `processName`：默认 `'.wea-req-workflow-name, .workflow-name, #workflowname'`
     - `applicant`：默认 `'[data-field="applicant"], .req-creator, #creatername'`
     - `amount`：默认 `'[data-field="amount"], input[name*="amount"], input[name*="je"], input[data-role="amount"]'`（脚本内自动将含“万”或 `>= 1000` 的元金额折算为万元）
     - `content`：默认 `'[data-field="content"], .req-form-body, #maindata, .wea-req-form-content'`（自动截断至 6000 字符）
     - `remarkTextarea`：默认 `'textarea[name="remark"], #remark, textarea.wea-req-remark-textarea'`
   - 粘贴到泛微 E9「Ecode 开发平台」或指定流程表单的自定义代码块，保存发布即可在右下角看到「AI 审批预审」悬浮按钮。
4. **本地联调仿真**：直接用浏览器打开 `deploy/e9-lite/e9-mock-host.html`（可通过 `?haflow=http://127.0.0.1:3000` 指定 HAFlow 地址），即可测试完整握手、高额合同与常规采购切换、以及意见回填至原生 `textarea[name="remark"]`。

---

## 六、常见排查清单

| 现象 | 常见原因 | 处理方式 |
| --- | --- | --- |
| iframe 显示空白或浏览器报 `Refused to frame` | `HAFLOW_EMBED_ALLOWED_ORIGINS` 未包含泛微 E9 的精确 Origin（含端口/协议） | 检查 `GET /api/system/capabilities` 中 `embed.allowedOrigins` 与 `embed.rejectedTokens`，修正后重启 |
| 卡片停留在「等待泛微 OA 推送当前审批单据上下文」 | 宿主 `HAFLOW_BASE_URL` 端口或协议与 iframe 不一致，导致 `event.origin` 校验拦截 | 核对 `CONFIG.HAFLOW_BASE_URL` 的 `origin` 与 `iframe.src` 完全一致；可在控制台查看是否被跨域策略阻止 |
| 点击「一键回填到泛微 OA」提示未找到意见框 | 泛微定制表单修改了签批 `textarea` 的 `name`/`id` | 在 DevTools 确认签批文本框选择器，更新 `CONFIG.SELECTORS.remarkTextarea` |
| 点击「深度 AI 研判」提示未配置模型 | 服务端未配置 `GEMINI_API_KEY` 或 `LLM_BASE_URL`/`LLM_API_KEY` | 这是如实 Fail-Closed 行为；注入真实模型密钥并重启后即可启用 AI 语义辅审 |
| 提示「能力包未启用（pack-approval）」 | `HAFLOW_ENABLED_PACKS` 未包含 `pack-approval`（如误设为 `knowledge-only`） | 将 `HAFLOW_ENABLED_PACKS` 设为 `e9-lite` 或 `approval-only` 后重启 |

---

## 七、能力边界与后续阶段

- **诚实边界**：阶段 2 **不会**自动替审批人在泛微 OA 内点击“同意/退回”提交，也**不会**直接写入泛微底层数据库；未配置大模型密钥时严禁伪造 AI 结论。
- **阶段 3（已完成）：一次性嵌入免登票据与浏览器伴生插件 v1.5.0**
  - **`POST /api/auth/embed-ticket`**（强制 `requireAuth`，`Cache-Control: no-store`）：基于当前登录会话签发 60 秒单次有效票据（仅允许 `purpose: 'embed_approval_card' | 'copilot_sidepanel'`；若传 `targetOrigin` 须通过 `HAFLOW_EMBED_ALLOWED_ORIGINS` 或同源校验；服务端仅保存 SHA-256 摘要且忽略任何客户端伪造的 `userId`）。
  - **`POST /api/auth/embed-exchange`**（公开接口，`Cache-Control: no-store`）：原子核销票据（校验前即删除，严防重放），校验有效期、`purpose`、绑定来源 `Origin` 及账号活跃状态后签发正式内存 Bearer Token 与 `HttpOnly` 会话 Cookie，返回 `authMethod: 'embed_ticket'`。
  - **去壳卡片免登接入**：`/embed/approval-card` 支持 URL `?ticket=<ticket>`（启动时立刻用 `history.replaceState` 剥离地址栏票据再发起换票）与受信任宿主 `postMessage` `{ type: 'haflow:auth-ticket', payload: { ticket } }`。`deploy/e9-lite/e9-ecode-snippet.js` 已预留 `CONFIG.EMBED_TICKET_PROVIDER` 异步回调钩子。
  - **浏览器伴生插件升级（`extensions/haflow-bs-copilot/` v1.5.0）**：新增默认 **「智能审批副驾」** 页签（一键跨帧提取当前老 OA 单据 → 调 `/api/approval-agent/embed-pre-review` 展示结论、风险标签与制度引用 → 可选「深度 AI 研判」 → 安全回填至当前页面原生意见框，沿用密码/UKey 硬屏蔽与 HITL 拦截），同时保留原 **「跨帧脱水与 HITL」** 页签，并支持一次性票据「换票登录」与「免登打开副驾卡片」。
- **第 2 项（已完成）：预审台账与采纳反馈闭环（ROI 看板）**
  - **持久化台账（`db/migrations/031_embed_prereview_ledger.sql`）**：每次调用 `POST /api/approval-agent/embed-pre-review` 自动写入 `embed_prereview_ledger` 表并返回 `ledgerId`（记录来源系统、外部单号、判定结论、金额、风险标签、制度引用数与建议意见）。
  - **采纳反馈回传（`POST /api/approval-agent/embed-ledger/:id/feedback`）**：`/embed/approval-card` 与伴生插件 `v1.5.0` 在回填/复制时自动比对最终意见与初始建议，区分 `adopted_direct`（直接采纳）、`adopted_edited`（改写后采纳）与 `ignored`（忽略）；服务端强制归属校验（越权返回 `403` 并写只追加审计）。
  - **ROI 聚合与一键沉淀规则**：`GET /api/approval-agent/embed-ledger`（默认仅限本人；企业全局视角角色可切 `?scope=enterprise`）输出高风险拦截数、采纳率及透明公式估算工时（`直接采纳 × 3 分钟 + 改写采纳 × 1.5 分钟`）；`POST /api/approval-agent/embed-ledger/:id/distill-rule` 支持在「我的审批代理 → 副驾预审台账与 ROI」页签一键将改写意见沉淀为 `sourceOrigin: 'distilled'` 个人规则。
- **第 3 项（已完成）：去壳原位合规审查卡片 `/embed/docstudio`**
  - **独立去壳路由（`src/components/embed/EmbedDocStudioCardView.tsx`）**：挂载于 `/embed/docstudio`（受 `HAFLOW_EMBED_ALLOWED_ORIGINS` `frame-ancestors` 严格限定与 `pack-knowledge` 门禁控制），支持 `?ticket=` / `haflow:auth-ticket` 免登换票（`purpose: 'embed_docstudio'`）、`haflow:doc-context` 推送与 `haflow:fill-review-opinion` 回填。
  - **双轨核查机制**：`POST /api/doc-studio/embed-quick-check` 提供无大模型依赖的确定性规则与业务档案别名踩坑速查（支持粘贴条款或 `.docx/.pdf/.txt` 附件上传）；「深度 AI 审查」复用 `POST /api/doc-studio/reviews/run`（未配置大模型密钥时严格 `503 LLM_NOT_CONFIGURED`），支持逐条「采纳改写 / 忽略说明」处置并一键回填汇总意见至宿主 OA。
- **第 4 项（已完成）：双卡协同嵌入升级与端到端回归**
  - **泛微 E9 统一双卡抽屉（`deploy/e9-lite/e9-ecode-snippet.js`）**：同一侧边抽屉支持「审批预审」（`/embed/approval-card`）与「合规审查」（`/embed/docstudio`）一键切换；`CONFIG.EMBED_TICKET_PROVIDER(purpose)` 按当前页签传入 `embed_approval_card` 或 `embed_docstudio`；自动推断场景推送 `haflow:doc-context` 并同时接收 `haflow:fill-opinion` 与 `haflow:fill-review-opinion` 回填至泛微意见框。
  - **仿真宿主页与伴生插件联动**：`deploy/e9-lite/e9-mock-host.html` 新增双卡切换联调页签；`extensions/haflow-bs-copilot/` 新增「免登打开合规审查」按钮（签发 60 秒 `embed_docstudio` 单次票据并带入页面提取的正文摘要）。
  - **Playwright 端到端回归套件（`tests/browser/e9_embed_e2e.spec.ts`）**：自动验证 E9 仿真宿主页握手 → 审批预审与改写意见回填 → 合规速查卡回填 → `副驾预审台账与 ROI` 真实落库闭环，全程零控制台与异常状态码报错。

---

## 八、泛微 E9 零代码实施工作台与单版本薄加载器 `v2.1.0`

面向管理 **300+ 条 OA 流程**的实施场景，系统已升级为「IT 一次标准安装 + 顾问零代码配置」模式：新增第 301 条流程无需修改安装包、无需重新发布 Ecode。当前协议修订号为 **`2026-12-e9-r7`**（`protocolVersion: '2.0'`、`loaderVersion: '2.1.0'`）。

### 8.1 核心变更与边界

- **单版本薄加载器 `v2.1.0`**（`server/connectors/e9LoaderContract.ts`、`deploy/e9-lite/e9-ecode-snippet.js`）：
  - 仅含基础服务地址、协议版本与安全通讯框架，**不内置**任何流程映射、业务规则、密钥或灰度名单，也不做全页 DOM 盲扫。
  - `server/connectors/weaverE9SetupAssistant.ts#generatePrefilledEcodeSnippet` 直接委托 `generateThinE9LoaderScript()` 生成唯一同源版本脚本。
  - 严格只读辅助：仅通过 `WfForm` 接口读取服务端已锁定下发白名单内的字段；SPA 路由切换立即发送 `haflow:context-reset` 清空上下文；只读节点禁止回填；**严禁**调用审批执行、付款、自动提交、退回等任何业务写接口。
  - **权威模型读写（零 DOM 回退）**：仅经 `WfForm.changeFieldValue` 写入当前页签批意见草稿（单次写入调用），并通过有界只读重试（`[0, 100, 250, 450]ms`）经 `WfForm.getFieldValue` 核验全文；**不再**回退到 DOM `<textarea>` 写入或读取，避免表面显示与表单模型脱节。写后若仍无法确认全文，提示人工核对且不自动重写或回滚。
- **`postMessage` v2 最小定位握手与能力协商**（`EmbedApprovalCardView.tsx`、`src/utils/e9Protocol.ts`）：
  - 宿主发送 `haflow:locate-request`（仅含 `workflowId`、`nodeId`、`requestId`、`formId`、`protocolVersion: '2.0'`、`loaderVersion: '2.1.0'`、`protocolRevision: '2026-12-e9-r7'` 与能力列表 `capabilities`）。
  - 必需的 4 项回填能力：`page_state_reread`、`overwrite_baseline_match`、`authoritative_wfform_readback`、`receipt_attempt_binding`。
  - 卡片调用 `POST /api/e9-workbench/runtime/resolve-manifest` 仅查询**已发布锁定**的配置清单、全局停机开关与灰度名单。
  - 卡片回传 `haflow:field-read-plan`，宿主按白名单读回 `haflow:field-values`（含未保存页面值基线 `pageBaseline` / `pageBaselineHash` 及显式 `hidden`/`read_error`/`missing`/`empty`/`value` 状态）。
  - 用户点击回填前，卡片先发 `haflow:reread-page-request` 实时重读页面状态，再调 `POST /api/e9-workbench/runtime/check-backfill` 核验快照；宿主在真正调用 `WfForm.changeFieldValue` 前再同步复核一次页面基线。
- **决策快照 v2、附件内容摘要与精确覆写绑定**（`db/migrations/045_e9_snapshot_v2_and_attempt.sql`、`server/connectors/e9WorkbenchService.ts`）：
  - 预审快照持久化 `snapshot_version = 'v2'`、`snapshot_payload_json`、`adopted_attempt_id` 与 `adopted_opinion_hash`，绑定服务端字段、未保存页面值基线（精确分值规范化）以及当前本人权限下附件的 `contentSha256`、可选 `contentVersion`/`etag`、读取状态与发票分类。
  - 试跑与预审诚实输出附件检查计数：`尝试 X 份，成功读取 Y 份，无权 Z 份，未核验 W 份（已识别发票结构：是/否...）`；隐藏附件保持 0 探测、0 下载。
  - 覆写已有签批原文时，宿主仅在内存签发一次性 `overwriteChallengeId` 与原文 SHA-256 `overwriteBaselineHash`（5 分钟 TTL，取消即销毁，不向日志或后端上传原文），仅当原文逐字完全一致时允许覆写；等长替换、追加、删改或切单均会被拒绝。
  - 采纳台账仅在收到 `verifiedReadBack === true` 且 `attemptId`、`ledgerId`、单据身份与 `opinionHash` 全部匹配的回执后落库（区分 `adopted_direct` / `adopted_edited`）；同一 `(attemptId, opinionHash)` 幂等，异次重复采纳返回 HTTP `409 DUPLICATE_ADOPTION`。写入 E9 草稿成功但回传台账失败时，界面明确提示两者状态差异，不伪造未写入或已入账。
- **第八轮审核加固（证据失权阻断、超上限显式未核验、统一 4000 字上限与台账一致性）**：
  - 通用附件失权/不可读（非发票标签）显式产出 `ATTACHMENT_EVIDENCE_UNVERIFIED`（`status: 'unverified'`），单次探测上限（`12`）或内容核验上限（`6`）以外的附件显式产出 `ATTACHMENT_VERIFICATION_INCOMPLETE`（`status: 'unverified'`），一律阻断 `suggest_approve`；证据失去读取权限不会清除已知风险。
  - 统一前后端与薄加载器意见长度上限 `E9_MAX_OPINION_LENGTH = 4000`，严禁哈希前静默截断，超限在写入 `WfForm` 前与入库前均拒绝并返回 `OPINION_TOO_LONG`。
  - 回填校验期间锁定意见文本框并在每次异步等待后复核 `opinionDraftRef` 与待写文本一致性，不一致即取消回填；自动重新预审统一走 `scheduleAutoReReview` 与在途键去重，单次变更仅创建一条台账记录。
  - 已采纳台账记录禁止改为 `ignored`（HTTP `409 ALREADY_ADOPTED` 且界面禁用「忽略」按钮）；用户修改意见并经权威读回确认后，客户端显式携带 `reviseAfterAdoption: true` 同步更新原台账行并写入只追加审计日志（不新增重复采纳行）。
- **第九轮审核加固（修订序号防乱序覆盖、手动重审重读页面与重复回填幂等）**：
  - 迁移 `db/migrations/046_e9_ledger_adoption_revision.sql` 新增 `adopted_revision`；客户端同步递增发送 `revisionSeq`，服务端通过 SQLite 条件原子更新（`WHERE adopted_revision < ?`）拦截迟到乱序请求并返回 HTTP `409 STALE_REVISION`，杜绝旧意见覆盖最新记录；相同意见文案的重复修订请求保持幂等不递增版本。
  - 点击卡片右上角「重新执行规则预审」或「深度 AI 研判」时，若处于 `v2.1.0` 宿主 iframe 内，先调用 `haflow:reread-page-request` 实时重读当前页面授权字段（超时或读取错误则 Fail-Closed 中止），再按最新值执行预审。
  - 回填成功且经 `WfForm` 回读确认后记录 `lastConfirmedBackfillRef`；相同单据、相同节点、相同页面基线与相同意见再次点击回填时，重读确认页面未变后直接跳过重复 `WfForm` 写入与冗余修订。
- **第十轮审核加固（`adopted_seq` 与业务修订数解耦、实读意见指纹与台账补同步、哈希误报消除）**：
  - 迁移 `db/migrations/047_e9_ledger_adoption_seq.sql` 新增单调操作序号 `adopted_seq`，与业务内容修订计数 `adopted_revision` 彻底分离：用户改回与先前相同的意见时（如「暂缓 → 同意 → 暂缓」），`adopted_revision` 不虚增，但 `adopted_seq` 仍原子递增，确保迟到的中间操作（如 seq=2）仍被 SQLite 条件更新拦截返回 HTTP `409 STALE_REVISION`（附带 `currentAdoptedSeq`）。
  - 薄加载器 `haflow:reread-page-result` 新增仅含状态/长度/SHA-256 指纹的 `commentState`（不上传意见原文、不落日志）；前端重复回填短路移至 `POST /api/e9-workbench/runtime/check-backfill` 通过之后，且强制校验 `commentState.status === 'ok'` 与 `hash` 匹配当前待写意见，彻底覆盖“手工清空/改写签批栏、服务端金额变化、前次台账同步失败”三类场景。
  - 若 `WfForm` 已成功写入并经回读确认、仅台账反馈接口失败，界面展示 **`重试同步台账`** 按钮（以及重复点击回填时自动仅补录台账），绝不重复写入泛微 OA。
  - `server/configAssets/canonicalJson.ts` 收紧数字 PII 边界至 `(?<![0-9A-Za-z])`/`(?![0-9A-Za-z])` 并豁免规范哈希字段（`manifestHash`、`contentHash`、`checksum` 等）下的合法 64 位 SHA-256 十六进制摘要，消除导入导出间歇性误报，同时保留对真实明文手机号、身份证号、银行卡号与统一社会信用代码的拦截。
- **旧版加载器降级与一次性 IT 升级说明**：
  - 未升级至 `v2.1.0`（或缺少上述 4 项必需能力）的旧版宿主（如 `v1`、`062e8ef4`、`3b539cc2`）在发任何写入消息之前即自动降级为**只读建议 + 手动复制**（0 次 `fill-opinion` / `fill-opinion-request`，不记录采纳）。
  - **已上线客户升级路径**：仅需客户 IT 一次性替换 Ecode 中的薄加载器脚本为同源 `deploy/e9-lite/e9-ecode-snippet.js`（`v2.1.0`），无需改动任何已配置流程映射、规则或重做业务培训；新增/调整流程继续保持零代码配置。
  - **回滚与应急路径**：支持全局应急停机开关（Kill-Switch）、单流程停用/回滚与加载器 `ENABLED = false` 10 秒关闭；历史已写入的 `embed_prereview_ledger` 采纳记录**不会**被批量改写或追溯重算。
  - **采纳统计口径**：手动复制仅写剪贴板，不计入自动回填采纳率；仅带权威 `WfForm` 读回校验与 `attemptId`/`opinionHash` 绑定的 v2 回执计入自动采纳。
- **零代码实施工作台与数据库表**（`db/migrations/042_e9_nocode_workbench.sql`、`db/migrations/045_e9_snapshot_v2_and_attempt.sql`、`server/connectors/e9WorkbenchService.ts`、`server/routes/e9WorkbenchRoutes.ts`、`src/components/modules/E9ImplementationWorkbenchPanel.tsx`）：
  - 在「系统管理 → 连接器详情（泛微 OA）→ 实施工作台」提供 4 个顾问向导页签：`体检与盘点`、`分组与字段映射`（含存量映射迁移与回滚）、`规则与试跑`（三层规则编辑 + 3 模式隔离试跑，不写正式台账）、`批次与灰度发布`（冻结批次、幂等键、并发冲突 409、原子发布、按流程/批次停用与回滚）。
  - 全局应急停机开关（Kill-Switch）优先拦截所有运行时 manifest 解析。
- **采纳台账可靠补录与跨单据隔离加固（当前轮）**：
  - **纯内存分域状态机**（`src/utils/e9LedgerSyncState.ts`）：按 `(userId, sourceScope, requestId, ledgerId)` 严格隔离每次经 `WfForm.getFieldValue` 权威回读确认的操作回执（`attemptId`、`revisionSeq`、`opinionHash`、`finalOpinion`、`isRevision`）。`revisionSeq` 仅在权威回读确认后分配，覆写取消、`WfForm` 拒绝写入或回读截断不消耗序号、不覆盖旧待同步记录。
  - **只补录最新确认操作与防串单**：同单多次失败（正序/乱序）点击 `重试同步台账` 仅提交最新确认操作的不可变回执，单飞锁（`inFlightRetry`）防止双击重复发送，旧请求的迟到成功/失败不会覆盖新单据、新预审记录的横幅或弹窗提示。切单后原单据待同步记录独立保留在 `e9-historical-pending-syncs` / `e9-other-bills-pending`（其他单据摘要仅含单据号与条数，绝不透传意见原文）。
  - **「忽略」冻结与状态诚实**：当前预审记录一旦存在已确认或待同步回填（`hasConfirmedOrPendingBackfill`），前端禁用「忽略」按钮并拦截任何 `ignored` 请求，绝不同时显示「已忽略」与「待同步」。
  - **服务端同文回改幂等与冲突校验**（`server/db/database.ts`、`server/agents/personalApprovalAgent.ts`）：`monotonic_seq_only` 同步更新 `adopted_attempt_id`，保障同文提交后丢响应重试返回 **HTTP 200** 幂等（保持原 `adoptedRevision`/`adoptedSeq`/`adoptedAttemptId`）；同一 `attemptId` 携带不同内容或序号返回 **409 `ATTEMPT_CONFLICT`**，不同 `attemptId` 复用当前序号返回 **409 `SEQUENCE_CONFLICT`**，迟到旧序号返回 **409 `STALE_REVISION`**。
  - **恢复边界**：遵循 `RULES.md` §2.1，待同步回执仅驻留 iframe 当前登录会话的模块级内存 `Map` 中，绝不写入 `localStorage` / `sessionStorage` / URL / 日志；支持 SPA 切单、重新预审与组件重挂载内恢复，登出、切换账号或 `401` 会话失效时立即清空（刷新整个 iframe 页面或关闭页签后需人工核对泛微签批栏与 HAFlow 台账）。
  - **加载器文件逐字节一致**：`deploy/e9-lite/e9-ecode-snippet.js` 与 `generateThinE9LoaderScript()` 原样输出保持逐字节一致（单一尾部换行 `\n`）。
- **第十二轮审核加固（预审串单隔离、补录权限复核、乱序提示与回执严格核验）**：
  - **预审异步世代隔离与忽略目标锁定（P0）**：`EmbedApprovalCardView.tsx` 引入 `sessionEpochRef`、`contextEpochRef`、`reviewSeqRef`、`resultRef` 与 `AbortController`；切单、重置上下文、登出或重新预审立即中止在途请求并在 `try`/`catch`/`finally` 写入前复核绑定令牌，旧响应绝不覆盖新单据的页头、决策、草稿、按钮或错误态；「忽略」按钮冻结当前上下文并显式发送 `requestId`。服务端 `recordEmbedFeedback` 对 `weaver_oa_e9` / `v2` 台账的采纳与未采纳 `ignored` 一律强校验非空且匹配 `externalId` 的 `requestId`（缺失或不匹配返回 `400 REQUEST_ID_REQUIRED` / `400 REQUEST_ID_MISMATCH`）。
  - **本人泛微 E9 映射实时复核（P1-A）**：`POST /api/approval-agent/embed-ledger/:id/feedback` 全链路接入 `resolveVerifiedSelfWeaverUserId`（覆盖首次采纳、当前重试、同文再点、历史补录与 `ignored`），并核对预审快照 `snapshotPayloadJson.e9UserId`；映射停用、解绑、共享冲突或身份变更返回 HTTP `403`（`E9_USER_MAPPING_INVALID` / `E9_USER_MAPPING_MISMATCH`；代理安全模式 `X-HAFlow-Proxy-Safe: 1` 下透传为 HTTP `422` 并附 `X-HAFlow-Original-Status: 403`），写入不可篡改拒绝审计且零字段突变；前端标记 `auth_blocked`、停止自动重试，登出/切账号清空。
  - **提示去串扰与 `actionSeq` 排序保护（P1-B）**：移除跨单提示旁路（`fromUserAction`）；`showNotice` 使用单调 `noticeIdRef` 防止旧定时器误清后续同文新提示；`e9LedgerSyncState.ts` 引入独立于 `revisionSeq` 的 `actionSeq`（`beginIgnoreAction` / `applyIgnoredSuccess`），拦截回填确认后迟到的 `ignored` 响应；历史补录仅在当前仍停留对应单据与 `contextEpoch` 时显示显式文案。
  - **回执零回退严格核验（P1-C）**：`apiClient.ts#apiRequest` 支持 `requireJsonBody: true`（对 `204` 或空响应体抛出 `EMPTY_RESPONSE`，保留其余接口合法 `204`）；`verifyAdoptionFeedbackReceipt` 与 `verifyIgnoredFeedbackReceipt` 零回退逐字段核验 `entry.id`、`externalId`、`adoptedAttemptId`、`adoptedSeq`、`adoptedOpinionHash`、`feedbackAction`、`adoptedRevision` 与 `finalOpinion`（以及 `ignored` 的 `id`/`externalId`/`feedbackAction === 'ignored'`）；空响应、HTML 或任一字段不匹配一律经 `applyFeedbackUnverified` 保持 `pending_retry`（`UNVERIFIED_RECEIPT`），绝不假报成功、绝不清待同步记录、绝不重写泛微 `WfForm`。
- **第十三轮审核加固（重审作废旧建议、旧会话迟到 401 隔离、在途回填取消、同单历史错误隔离与历史回执分类校验）**：
  - **重审显式状态与旧建议即刻作废（P0）**：`EmbedApprovalCardView.tsx` 引入显式 `reviewStatus`（`idle | reviewing | ready | failed`）与 `invalidateActiveDecision`；点击手动重审或发起新预审即刻清空 `result`/`resultRef`/`currentLedgerIdRef`/`opinionDraft` 并隐藏/禁用旧建议、`忽略` 与 `一键回填到泛微 OA`；网络失败或超时切入 `e9-review-failed-state`（保留重试按钮，绝不回显过期 `建议通过`），同时将 `e9-historical-pending-syncs` 与 `e9-other-bills-pending` 移出 `{result && ...}` 之外，确保已确认回填的待补录记录在重审中或失败态下仍可见且可重试。
  - **旧会话迟到 `401` 隔离（P1-1）**：`src/services/apiClient.ts` 引入单调 `authSessionGeneration` 并在 `setMemoryAuthToken` 时递增，仅当 `sessionGenAtStart === authSessionGeneration && memoryAuthToken === requestToken` 时才标记 `sessionInvalidated = true`、清空令牌并触发 `notifyUnauthorized`；`EmbedApprovalCardView.tsx` 的 `submitLedgerOp` 与 `reportLedgerFeedback`（覆盖采纳与忽略双路径）均改为先校验会话世代/用户/来源域再处理 `err.sessionInvalidated`，杜绝旧会话迟到 `401` 踢出新会话或清空新会话待补录记录。
  - **重审取消在途回填校验（P1-2）**：`EmbedApprovalCardView.tsx` 新增 `fillOpSeqRef` 与 `cancelInFlightFill`（重审、切单、上下文变更、登出/登录时递增序列并复位 `backfillBusy`），并在 `handleFillToHost` 的 `finally` 块中按 `fillOpSeq` 安全释放按钮状态，消除回填按钮卡死在 `校验并回填中...` 的问题。
  - **同单重审历史补录隔离（P1-3）**：`submitLedgerOp` 冻结发起时的 `reviewSeq`，`isViewingSameBillForHistorical` 同步校验 `reviewSeqRef.current === frozenAction.reviewSeq`，确保同单重新预审出记录 B 后，旧记录 A 的迟到补录失败不再弹窗覆盖 B 的 `已同步台账` 提示（仅在 `e9-historical-pending-syncs` 内保留重试入口并标注历史前缀）。
  - **历史补录采纳分类严格校验（P2）**：`src/utils/e9LedgerSyncState.ts#verifyAdoptionFeedbackReceipt` 支持可选 `op.action` 参数；即使历史补录不再持有当前建议文案（省略 `opts.suggestedNote`），仍强制核验服务端返回 `feedbackAction === op.action`（拦截 `adopted_edited` ↔ `adopted_direct` 错分类回执并保持 `pending_retry`）。
  - **自动化回归与锁文件同步**：新增 `tests/e9_round13_unit.test.ts` 与 `tests/browser/e9_round13_acceptance.spec.ts`（显式覆盖 P0、P1-1 双路径、P1-2、P1-3 与 P2，无重试 3× 重复验证），并通过 `npm install --package-lock-only` 同步 `package-lock.json`（`npm ci --dry-run` 校验通过）。
- **第十四轮加固（回执在重审/切单后的可靠留存、迟到忽略失败去串扰与 npm 11 锁文件兼容）**：
  - **已派发回执跨重审/切单留存（P1）**：`EmbedApprovalCardView.tsx` 新增 `dispatchedAttemptsRef`（30 秒后台回收 TTL）与 `resetSessionFillState`：同会话内的重新预审、切单、字段刷新或 `context-reset` 仅调用 `clearActiveAttempt()` 将前台等待句柄标记 `detached` 并释放按钮状态，不再丢弃已派发给宿主的 `fill-opinion-request` 绑定；有效 `ok: true && verifiedReadBack: true` 回执晚到后仍按冻结会话/单据/台账登记进 `ledgerSyncStore` 并提交 `submitLedgerOp`（若反馈失败则留在 `e9-historical-pending-syncs` 可补录），仅在登出、切账号、会话变化或组件卸载时经 `clearAllDispatchedAttempts()` 彻底销毁；已脱离前台的失败/`OVERWRITE_CONFIRM_REQUIRED` 回执绝不弹出覆盖框或打断新视图（后者自动回发 `haflow:overwrite-cancel`）。
  - **迟到忽略失败不覆盖采纳成功提示（P2）**：`EmbedApprovalCardView.tsx#reportLedgerFeedback` 新增 `isIgnoreActionStillCurrent`，在非法回执与网络/`409` 错误分支中同时复核 `hasConfirmedOrPendingBackfill(curRec)` 与 `curRec.latestActionSeq === ignoreToken.actionSeq`；一旦同记录已发生采纳或更新动作，迟到的 `HTTP 409`、`HTTP 200 {}` 或 `Failed to fetch` 一律静默抑制，不再覆盖「已同步台账」成功提示。
  - **npm 11 干净安装兼容（P2）**：使用 `npm@11` 在隔离临时目录重新生成 `package-lock.json`，补齐跨平台可选依赖记录（311 → 370 条，缺失数 0），通过空 `node_modules` 环境下的 `npm@11 ci --dry-run` 与 `npm@10 ci --dry-run` 双重校验。
  - **自动化回归**：新增 `tests/browser/e9_round14_acceptance.spec.ts`（覆盖覆盖回填+延迟回读+重审、重审后 `503` 历史补录恢复、切单有效回执留存 vs 登出严格丢弃、以及迟到忽略 `409`/`200 {}`/`abort` 三模式不污染提示，3× 无重试全绿）。
- **第十五轮加固（回读跨单身份复核、`dispatchSeq` 派发顺序保护与同意见重复写入去重）**：
  - **回读阶段强校验单据身份（P1-1）**：`server/connectors/e9LoaderContract.ts`（及逐字节同步的 `deploy/e9-lite/e9-ecode-snippet.js`）在 `pollReadBack()` 每次 `check()` 调用 `readAuthoritativeWfComment` 前重读 `readMinimalLocator()`，若 `requestId`、`workflowId`、`formId`、`nodeId`、`isBill` 或 `userId` 任一缺失或变更，立即以原尝试 `receiptBase` 返回 `ok: false, verifiedReadBack: false, code: 'READBACK_CONTEXT_CHANGED'`，杜绝将切单后另一张单据的同文意见误认作原单据回填成功证据。
  - **客户端派发序号 `dispatchSeq` 阻断迟到回执覆盖（P1-2）**：`src/utils/e9LedgerSyncState.ts` 将客户端派发序（`allocateDispatchSeq`、`nextDispatchSeq`、`latestConfirmedDispatchSeq`）与服务端业务修订序号 `revisionSeq` 解耦；取消覆盖/拒写/截断仍不消耗 `revisionSeq` 且不影响「忽略」门禁；迟到的较早派发回执（`dispatchSeq < latestConfirmedDispatchSeq`）在 `registerConfirmedBackfill` 中直接记为 `'superseded'`（`revisionSeq: 0`）且 `EmbedApprovalCardView.tsx` 跳过提交 `submitLedgerOp`，绝不覆盖更新意见或清除较新记录的 `pending_retry` 重试入口。
  - **超时后同意见防重复写入与过期覆盖按钮清理（P2）**：`handleFillToHost` 在发送新 `haflow:fill-opinion-request` 前检索 `dispatchedAttemptsRef` 中同会话/同单/同节点/同台账/同意见哈希/同页面基线且未消费、未过期的在途尝试，命中则直接重绑前台等待定时器（不再发送第二次 `WfForm` 写入或第二次反馈 POST）；派发单次 `overwriteConfirmed=true` 后立即清除 `v2OverwritePrompt`，并在收到同意见迟到确认或台账同步成功时自动取消并移除残留「确认覆盖」按钮。
  - **自动化回归**：新增 `tests/e9_round15_unit.test.ts` 与 `tests/browser/e9_round15_acceptance.spec.ts`（覆盖 P1-1 同文切单与正例对照、P1-2 三种乱序时序、P2 防重复写入与过期覆盖按钮清理，3× 无重试 21/21 全绿）；`tests/e9_round6_acceptance.test.ts` 与 `tests/browser/e9_round14_acceptance.spec.ts` 同步对齐 `verifyReceiptBase` 完整字段及跨单在途回执模拟方式。
- **遗留参考文件定位说明**：
  - `deploy/e9-lite/e9-mock-host.html` 与 `tests/browser/e9_embed_e2e.spec.ts`：沿用旧版 v1 协议（`haflow:approval-context` / `haflow:fill-opinion`）用于历史联调对照；在 v2.1.0 下 `EmbedApprovalCardView.tsx` 已移除 v1 写入旁路，旧宿主仅作只读建议预览，后续需在带 Chromium 的 CI 环境迁移至 v2.1.0 宿主回归。
  - `deploy/e9-lite/e9-field-probe.js`：仅供特殊排查场景可选使用的只读字段诊断工具，常规实施无需顾问打开 F12 执行。
  - `deploy/e9-lite/l3-headless-pre-review-example.ts`：旧版 L3 服务端集成参考样例（默认安全预演），非当前零代码实施工作台必需路径。

---

## R22 工作台草稿并发控制与配置版本一致性契约（`428` / `409`）

为防止多窗口并发保存静默覆盖（P1-01）与过期窗口冻结发布未确认版本（P1-02），以下写接口强制执行服务端乐观锁与版本绑定校验，**不支持 `force: true` 绕过**：

| 接口 | 必填前置条件 | 缺失返回 | 过期/冲突返回 |
| --- | --- | --- | --- |
| `POST /api/e9-workbench/workflows/:workflowId/field-mapping` | `expectedRevision`（首次创建须传 `{ expectAbsent: true }`，更新须带 `mappingVersion` / `mappingContentHash` / `mappingRevisionSeq`） | `428 E9_REVISION_PRECONDITION_REQUIRED` | `409 E9_DRAFT_VERSION_CONFLICT`（附 `changedFields` 与当前最新配置预览） |
| `POST /api/e9-workbench/workflows/:workflowId/rules` | `expectedRevision`（首次创建须传 `{ expectAbsent: true }`，更新须带 `ruleVersion` / `ruleContentHash` / `ruleRevisionSeq`） | `428 E9_REVISION_PRECONDITION_REQUIRED` | `409 E9_DRAFT_VERSION_CONFLICT`（按 `ruleCode` 稳定比对） |
| `POST /api/e9-workbench/templates/apply` | `expectedRevisions`（按 `workflowId` 键映射，首次须传 `{ expectAbsent: true }`） | `428 E9_REVISION_PRECONDITION_REQUIRED` | `409 E9_DRAFT_VERSION_CONFLICT` |
| `PATCH /api/config-assets/:assetId`（`e9.process.*` / `e9.mapping.*` / `e9.rules.*`） | `expectedRevisionSeq` / `expectedContentHash` / `expectedVersion` 至少一项 | `428 E9_REVISION_PRECONDITION_REQUIRED` | `409 CONFIG_VERSION_CONFLICT` |
| `POST /api/e9-workbench/batches/freeze` | `expectedConfigurations[]`，逐流程绑定 `workflowId`、`revisionToken`、`configFingerprint`、`validationRunId`、`testCaseSetFingerprint` | `428 E9_FREEZE_PRECONDITION_REQUIRED` | `409 E9_FREEZE_VERSION_CONFLICT`（即使服务端新版本已通过验收仍阻断，附 `conflictWorkflows`） |
| `POST /api/e9-workbench/batches/:batchId/publish` | `expectedConcurrencyToken`（可选）及冻结时快照一致性校验 | — | `409 BATCH_STALE_CONFLICT` / `409 BATCH_CONCURRENCY_CONFLICT` |

- `GET /api/e9-workbench/workflows/:workflowId/detail` 返回完整 `revision` 对象与 `testCaseSetFingerprint`，前端以 `skipCache: true` 绕过本地缓存与 ETag `304`。
- 验收记录严格绑定 `configFingerprint`、`revisionToken`、`dependencyGraphHash`、`casesHash` 与 `workflowStructureHash`；任一配置、用例、流程结构或共享依赖资产变更均立即置 `validationStale: true` 并拦截冻结发布。
- 冻结批次成功后为不可变快照，内含面向实施顾问的中文 `configSummary`；运行时（含 `dry-run` `targetMode: 'active'`）仅执行已发布锁定快照，不受后续草稿编辑影响。
