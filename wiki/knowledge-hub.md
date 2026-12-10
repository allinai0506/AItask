---
title: 企业分类知识文档库（Knowledge Hub）
category: domain
tags: [knowledge, profiles, buckets, rules, templates, rag, confidentiality]
updated: 2026-12-09
---

# 企业分类知识文档库（Knowledge Hub）

企业知识库是合规审查（[[doc-studio]]）与自主智能体（[[goal-agent-and-skills]]）的**结构化事实底座**。服务核心为 `server/knowledge/knowledgeService.ts#KnowledgeHubService`，挂载路由在 `server/routes/knowledgeRoutes.ts#createKnowledgeHubRouter`，前端页面为 `src/components/modules/KnowledgeHubView.tsx`。

## 四大知识资产模型（FACT）

迁移 `014_enterprise_knowledge_hub.sql` 建立了四张核心表，并在 `026_enterprise_rbac_phase3_p2.sql` 为知识文档补齐了 `confidentiality_level` 密级字段：

| 资产类型 | SQLite 表 | 合法枚举 / 分类 | 核心职责 |
| --- | --- | --- | --- |
| 业务档案卡（含别名与避坑） | `knowledge_business_profiles` | `kind`：`客户 / 供应商 / 项目 / 合同 / 公司家底`；状态：`现行有效 / 已停用` | 解决口头简称识别（`resolveAlias`）、历史踩坑提醒（`pitfalls`）与结构化台账字段（`attributes`）；支持 CSV 批量导入（`importProfilesFromCsv`） |
| 四桶知识文档 | `knowledge_documents` | `bucket`：`制度与红线 / 公司家底与业绩 / 优秀范本与片段 / 项目过程文件`；状态：`现行有效 / 已废止`；密级：`public / confidential / top_secret` | 支持直接正文入库或上传 `.docx/.pdf/.txt/.md/.csv`（经 `server/skills/documentParser.ts#parseUploadedDocument` 解析），入库自动切分 `chunks` |
| 自然语言审查规则 | `knowledge_review_rules` | `scenario`：`采购合同 / 销售合同 / EPC工程合同 / 招标文件核查 / 标书合规检查 / 通用文书`；严重度：`红线必拦 / 高风险提示 / 建议优化`；状态：`已启用 / 草稿待审 / 已停用` | 被 [[doc-studio]] 审查引擎消费并回写 `hit_count`；支持从历史批注合同通过 LLM 反推规则草稿（`distillRulesFromText`） |
| 标准文书模板 | `knowledge_doc_templates` | `doc_type`：`投标文件 / 招标文件 / 标准合同 / 项目周报 / 专项汇报`；状态：`现行有效 / 已废止` | 定义 `{{slot}}` 占位骨架与槽位来源（`fact_profile / knowledge_bucket / llm_generate / manual_input`）；支持无 LLM 的槽位预填预览（`previewTemplateSlots`） |

Evidence:
- `db/migrations/014_enterprise_knowledge_hub.sql`、`db/migrations/026_enterprise_rbac_phase3_p2.sql`
- `server/knowledge/knowledgeService.ts#VALID_PROFILE_KINDS / VALID_BUCKETS / VALID_RULE_SCENARIOS / VALID_RULE_SEVERITIES / VALID_TEMPLATE_DOC_TYPES`
- `tests/knowledge_hub.test.ts`

## 文档切分与检索规则（FACT）

1. **三策略自动切分**（`chunkKnowledgeDocument`）：
   - `csv` 格式按首行表头展开为「字段: 值 | ...」行级块（上限 200 块）；
   - 普通正文优先按 Markdown `#` 标题或中文条款号（`第X条/章/节/款`、`一、...`）分段（上限 120 块，单块截断 1500 字）；
   - 无显式标题时按空行合并为 ~650 字段落块。
2. **默认屏蔽废止文档**：`searchKnowledge` 默认 `includeObsolete: false`，且被 `knowledge.search_and_resolve` 技能与 [[doc-studio]] 消费时强制屏蔽 `已废止` 文档，防止过时制度污染审查与生成结果。
3. **无 LLM 纯本地检索**：`searchKnowledge` 使用中文二元组 + 词元切分（`tokenizeQuery`）在档案、文档块与规则上打分，**不依赖大模型即可工作**；仅 `POST /api/knowledge/rules/distill-from-document` 调用 LLM，无密钥时按 Fail-Closed 返回 `503 LLM_NOT_CONFIGURED`。

Evidence:
- `server/knowledge/knowledgeService.ts#chunkKnowledgeDocument / tokenizeQuery / searchKnowledge / distillRulesFromText`
- `server/routes/knowledgeRoutes.ts`（`GET /knowledge/search`、`POST /knowledge/rules/distill-from-document`）

## 权限、密级与 OBO 边界（FACT）

```mermaid
flowchart LR
    Req["请求 GET /knowledge/search?agentId=..."] --> Auth["requireAuth + knowledge:read"]
    Auth --> Scope["resolveEffectiveDataAccess"]
    Auth --> OBO{"是否传 agentId?"}
    OBO -- "是" --> Cap["min(调用人密级, Agent密级上限)"]
    OBO -- "否" --> UserCap["调用人密级上限"]
    Scope --> Filter["canReadKnowledgeDocument<br/>(部门范围 + 密级 + ACL/ABAC + 外协隔离)"]
    Cap --> Filter
    UserCap --> Filter
```

- **权限码**：读取 `knowledge:read`，新建/修改 `knowledge:write`，删除 `knowledge:delete`。
- **部门写边界**：非全企业范围用户只允许写入全企业公共（`departmentId=null`）或本部门归属的知识资产（`validateDeptWriteScope`）。
- **密级防越级**：创建或修改文档时，`security.canMeetConfidentiality` 拦截任何高于调用人自身密级上限的文档密级设置；外部协作成员（`employmentType === 'external'`）在非全企业范围下无法读取公共无部门文档（`canAccessDepartment`）。
- **Agent OBO 封顶**：`GET /api/knowledge/search` 支持可选 `agentId` 查询参数，通过 `security.resolveAgentOboBoundaryForAgentId` 取调用人与 Agent 密级上限的交集作为检索封顶。

Evidence:
- `server/routes/knowledgeRoutes.ts#buildKnowledgeScope`、`POST /knowledge/documents`、`PATCH /knowledge/documents/:id`
- `server/knowledge/knowledgeService.ts#canAccessDepartment / canAccessDocument`
- `tests/enterprise_rbac_phase3_p2.test.ts`

## 与下游域的契约关系（INFERENCE）

- [[doc-studio]] 直接依赖本模块的 `listRules`、`listDocuments(bucket='制度与红线')`、`listProfiles` 与 `previewTemplateSlots`，且在审查命中规则后直接 `UPDATE knowledge_review_rules SET hit_count = hit_count + 1`。
- [[goal-agent-and-skills]] 的内置技能 `knowledge.search_and_resolve` 及自定义技能的 `boundBuckets / boundRuleScenarios / boundProfileKinds / boundTemplateId` 全部以本模块为唯一数据底座。因此修改表结构或枚举值时必须同步核对这两个下游域。

相关页面：[[doc-studio]]、[[goal-agent-and-skills]]、[[auth-rbac-audit]]、[[data-model]]
