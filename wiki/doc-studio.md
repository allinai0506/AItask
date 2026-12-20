---
title: 智能合规审查与文书工作台（Doc Studio）
category: domain
tags: [doc-studio, compliance, drafting, zero-hallucination, seven-elements]
updated: 2026-12-09
---

# 智能合规审查与文书工作台（Doc Studio）

Doc Studio 面向合同/标书的**红线合规审查**与**模板化文书起草**，并将审查检出的风险条款闭环转为受 [[seven-elements-gate]] 约束的整改 WorkItem。服务实现位于 `server/docstudio/docStudioService.ts#DocStudioService`，路由位于 `server/routes/docStudioRoutes.ts#createDocStudioRouter`，前端入口为 `src/components/modules/DocStudioView.tsx`。

## 核心流程与闭环（FACT）

```mermaid
flowchart TD
    KB["知识库<br/>启用规则 + 制度与红线 + 业务档案 + 模板"]
    KB --> Review["POST /doc-studio/reviews/run<br/>合规审查（LLM 必填）"]
    KB --> Draft["POST /doc-studio/drafts/generate<br/>文书起草（直填零幻觉 / AI 辅助）"]
    Draft -- "可选送审 sourceDraftId" --> Review
    Review --> Findings["风险条款列表<br/>待处理 → 已采纳改写 / 已忽略说明"]
    Findings --> Todo["POST /doc-studio/reviews/:id/create-todo"]
    Todo --> Gate{"七要素校验<br/>validateSevenElements"}
    Gate -- "完整" --> Formal["WorkItem（待开始）+ Evidence"]
    Gate -- "缺项" --> Staging["WorkItem（待确认）+ Evidence"]
```

Evidence:
- `server/docstudio/docStudioService.ts#runComplianceReview / generateDraft / updateFindingDisposition / linkWorkItemToReview`
- `server/routes/docStudioRoutes.ts`（`POST /doc-studio/reviews/run`、`POST /doc-studio/reviews/:id/create-todo`、`POST /doc-studio/drafts/generate`）
- `db/migrations/015_smart_doc_studio.sql`（`doc_compliance_reviews`、`doc_generated_drafts`）
- `tests/doc_studio.test.ts`

## 合规审查规则（FACT）

1. **输入解析**：支持粘贴正文（≥20 字）或上传 `.docx/.pdf/.txt` 文件（经 `parseUploadedDocument` 提取正文）。
2. **上下文组装**：
   - 自动匹配当前范围下 `status='已启用'` 且 `scenario` 匹配本次场景或 `'通用文书'` 的审查规则；
   - 自动抽取 `制度与红线` 桶中最多 3 篇现行有效文档的片段；
   - 通过 `detectMentionedProfiles` 扫描正文中出现的客户/供应商/项目/合同档案名称及别名（最多 8 条），将历史避坑提醒（`pitfalls`）注入提示词。
3. **LLM 约束与 Fail-Closed**：审查调用 `llm.generateJson`，无密钥时直接 `503 LLM_NOT_CONFIGURED`，不伪造审查报告。检出条目的 `severity` 限定 `红线必拦 / 高风险提示 / 建议优化`，单次最多保留 20 条；命中规则自动递增 `knowledge_review_rules.hit_count`。
4. **风险级别回退**：若 LLM 未返回合法 `riskLevel`，服务按确定性规则兜底：含 `红线必拦` → `高风险`，含 `高风险提示` → `中风险`，其余有条目 → `低风险`，无条目 → `合规通过`。
5. **条款处置状态**：`待处理` → `已采纳改写` 或 `已忽略说明`（`PATCH /api/doc-studio/reviews/:id/findings/:findingId`）。

Evidence:
- `server/docstudio/docStudioService.ts#detectMentionedProfiles / runComplianceReview / VALID_RISK_LEVELS / VALID_DISPOSITIONS`

## 双模式文书起草（FACT）

`POST /api/doc-studio/drafts/generate` 支持两种生成模式：

- **`zero_hallucination_only`（默认，零幻觉台账直填）**：完全不调用 LLM，仅使用 `knowledge.previewTemplateSlots` 将企业档案卡、现行知识桶数据直填入模板 `{{slot}}` 骨架，适合无密钥环境或对资质/业绩零容错场景。
- **`ai_assisted`（AI 定向起草）**：事实槽位仍以台账为准，仅对 `llm_generate` 类型槽位调用大模型按需求文本起草；无密钥时 Fail-Closed 返回 503。
- **草稿状态流转**：`草稿编辑中`、`已送审`、`已定稿`（`VALID_DRAFT_STATUSES`）。当审查接口传入 `sourceDraftId` 且同部门/全企业权限匹配时，系统自动把对应草稿置为 `已送审` 并回填 `linked_review_id`。

Evidence:
- `server/routes/docStudioRoutes.ts`（`POST /doc-studio/drafts/generate`、`POST /doc-studio/reviews/run` 中 `sourceDraftId` 联动）
- `server/docstudio/docStudioService.ts#generateDraft / VALID_DRAFT_STATUSES`

## 整改转单与七要素强制门禁（FACT）

`POST /api/doc-studio/reviews/:id/create-todo` 将审查报告中的待处理风险条款转为 WorkItem 并同步生成 `AI验收辅审报告` 类型 Evidence：
- 强制调用 `validateSevenElements`，**完整**时落 `待开始`，**缺项**时落 `待确认`（不静默补造责任人、项目或日期），并将 `wiId` 回写至 `doc_compliance_reviews.linked_work_item_id`。
- 权限码：读 `doc:read`，写/审查/起草/转单 `doc:write`，删除 `doc:delete`；跨部门记录一律 403 拦截（`checkScoped`）。

Evidence:
- `server/routes/docStudioRoutes.ts#checkScoped`、`POST /doc-studio/reviews/:id/create-todo`
- `tests/doc_studio.test.ts`

## 去壳原位合规审查卡片（`/embed/docstudio`，FACT）

面向泛微 OA E9 等老系统表单页签/抽屉，新增去壳轻路由 `src/components/embed/EmbedDocStudioCardView.tsx`（挂载于 `/embed/docstudio`，沿用 `HAFLOW_EMBED_ALLOWED_ORIGINS` `frame-ancestors` 隔离与 `pack-knowledge` 门禁）：
- **免登与握手**：`server/security/embedTicketService.ts#EmbedTicketService` 支持 `purpose: 'embed_docstudio'`，返回 `embedUrlPath: '/embed/docstudio'`；卡片启动即剥离 `?ticket=` 并换票，支持受信任 `haflow:doc-context` 推送与 `haflow:fill-review-opinion` 回填。
- **确定性速查（无密钥可用）**：`POST /api/doc-studio/embed-quick-check` 调用 `server/docstudio/docStudioService.ts#runQuickRuleCheck`，仅基于启用中审查规则关键词评分与 `detectMentionedProfiles` 别名避坑提醒输出风险等级，不伪造 AI 结论。
- **深度 AI 审查**：复用 `POST /api/doc-studio/reviews/run` 与 `PATCH /api/doc-studio/reviews/:id/findings/:findingId` 处置回填，未配置大模型密钥严格返回 `503 LLM_NOT_CONFIGURED`。

Evidence:
- `server/docstudio/docStudioService.ts#runQuickRuleCheck`
- `src/components/embed/EmbedDocStudioCardView.tsx`
- `tests/embed_approval_card.test.ts`

相关页面：[[knowledge-hub]]、[[seven-elements-gate]]、[[work-item-lifecycle]]、[[goal-agent-and-skills]]
