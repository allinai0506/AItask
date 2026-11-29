---
title: AI 主动工作发现
category: engine
tags: [discovery, signals, anti-fabrication, llm]
updated: 2026-11-29
---

# AI 主动工作发现（Work Discovery）

引擎：`server/agents/workDiscoveryEngine.ts#WorkDiscoveryEngine`。设计原则：**先用真实 SQLite 数据做确定性分析，再让 LLM 综合，最后逐条反查数据库防编造**。人工审批通过前不会创建任何 Project/WorkItem。

## 流水线（FACT）

1. **确定性图分析**（`analyzeRealDatabase`，纯函数无 LLM）：
   - 分词：领域关键词表（`DOMAIN_KEY_TERMS`，约 50 个业务词）+ 拉丁数字标识符 + 中文 2~4 字片段（停用词过滤）；
   - 信号聚类：Jaccard ≥ 0.28 或共享词 ≥ 2 或指向同一任务/同一外部 ID 即连边，BFS 求连通分量 → `重复问题聚簇`；
   - 跨源关联：簇内 `sourceSystems` ≥ 2 或单任务挂多源信号 → `multiSourceCorrelations`；
   - 依赖链：沿 `task_dependencies` 边 BFS 下游，根任务逾期/阻塞/失败或下游 ≥ 2 时产出 `DependencyRiskChain`。
   - 全程按调用者 `AuthContext` 做数据范围过滤（EXECUTIVE 全量，其余走 `canRead*`）。
2. **LLM 综合**（`synthesizeDiscoveriesWithLLM`）：把分析事实 + 信号/任务/依赖清单喂给 LLM，系统提示词明确五条铁律（ID 必须来自提供的列表、禁止编造数字、必须给反证、库内无新发现就返回空数组、只能建议不能假定已创建）。输出受 `DISCOVERY_LLM_SCHEMA` 约束。
3. **反编造门禁**：返回的每个 `relatedSignalIds/WorkItemIds/DependencyIds` 逐一对照 SQLite 主键，未命中的剥离并计入 `strippedHallucinatedIds`（写入 `fact_verification_json`）；核验后真实记录总数 < 2 的建议**整条拒绝入库**（`rejectedHallucinations`）。
4. **去重**：标题精确匹配或"已核验实体签名"（排序后的信号+任务 ID 串）与既有发现相同则跳过。
5. **反证评估**（`evaluateDatabaseCounterEvidence`，纯库内事实）：关联任务已完成/待验收、信号已被处置、同项目存在健康对照样本、单来源边界提示，四类真实反证自动拼入 `counterEvidenceDetail`。
6. **落库与审批**：发现存 `待评估` 状态；`suggestedWorkItemDraft` 只继承无歧义的 projectId/departmentId，**ownerId/startDate/dueDate/acceptanceCriteria 一律留空**（注释 "Never fabricate"）；同时生成 `APR-DISC-*` 人工审批单（审批人 = 有 `canApproveDiscovery` 权限角色者）。审批通过后立项/建单仍要走 [[seven-elements-gate]]。

Evidence:
- `server/agents/workDiscoveryEngine.ts`（上述全部函数；铁律见 `synthesizeDiscoveriesWithLLM` 的 systemInstruction）
- `db/migrations/005_discovery_evidence_chain.sql`（evidence_chain_json / fact_verification_json）
- `tests/work_discovery.test.ts`（用例 1~4：真实聚类、幻觉剥离、审批 RBAC、503 fail-closed）

## LLM 未配置时

**FACT**：`llm.generateJson` 直接抛 `LLMConfigurationError`（503），不会产出任何发现；确定性图分析仍可独立调用（`analyzeRealDatabase` 为 public 纯函数）。

Evidence:
- `server/llm/llmClient.ts#generateJson`
- `tests/work_discovery.test.ts` 用例 4

## 发现类别与建议动作

**FACT**：`category` 限 5 值（潜在专项项目/重复问题聚簇/关联需求发现/未解决问题识别/依赖与阻塞风险），LLM 给出非法值时按依赖/信号数量推断回退；`suggestedActionType` 限 3 值（创建项目/创建任务/关联现有工作）。

Evidence:
- `server/agents/workDiscoveryEngine.ts#VALID_CATEGORIES / VALID_ACTION_TYPES` 及回退逻辑

相关页面：[[domain-model]]、[[seven-elements-gate]]、[[agent-execution]]
