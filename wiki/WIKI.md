---
title: Wiki 维护规则
category: meta
tags: [wiki, rules, maintenance]
updated: 2026-12-09
---

# HAFlow Wiki 维护规则（wiki/WIKI.md）

本 Wiki 是**代码与 Agent Context 之间的知识层**，不是代码替代品。最终事实永远来自代码；Wiki 保存的是"已被理解过一次"的持久化理解。

## 1. 文件组织与命名

- 位置：仓库根 `wiki/`，一个主题一个文件，slug 用 kebab-case（如 `work-item-lifecycle.md`）。
- 每页使用 frontmatter：`title` / `category` / `tags` / `updated`（YYYY-MM-DD）。
- category 取值：`overview` | `domain` | `engine` | `integration` | `infra` | `dev` | `meta`。
- 页面正文用中文陈述事实；代码符号、路径、错误码保留原文。

## 2. 知识分级（禁止混用）

- **FACT**：代码直接证明。必须有 Evidence。
- **INFERENCE**：由多个代码事实推导。须写明推导依据，禁止伪装成 FACT。
- **UNKNOWN**：当前仓库无法确认。允许留空，禁止为了完整而编造。

## 3. Evidence 规范

重要结论必须可追溯到真实代码。Evidence 引用**文件路径 + 符号名/表名/测试名**，不写行号（行号漂移快）：

```
Evidence:
- `server/agents/executionRuntime.ts#VALID_TRANSITIONS`
- `work_items.status`
- `tests/strict_seven_elements.test.ts`
```

动态信息（API 全清单、字段全集、枚举全集、依赖版本）不复制进 Wiki，引用真实来源即可；除非数量本身有业务含义（如"七要素=7"）。

## 4. Wiki Link

页面间用 `[[slug]]` 链接（如「进入正式状态前受 [[seven-elements-gate]] 约束」）。新增页面必须至少被一个已有页面链接，或在 `index.md` 挂载。

## 5. 修改代码后如何同步 Wiki

代码变更触及以下主题时，必须判断 `Does this change invalidate any Wiki knowledge?`，会失效则同步修改对应页面并 bump `updated`：

| 变更主题 | 必查页面 |
| --- | --- |
| 工作事项状态机 / 七要素规则 | [[work-item-lifecycle]]、[[seven-elements-gate]] |
| DAG 调度 / 工具白名单 / 执行审批 / 恢复 | [[agent-execution]] |
| 自主智能体 / 技能工厂 / AI 治理 / 连接器动作模板 | [[goal-agent-and-skills]] |
| 企业知识库（档案/四桶文档/审查规则/模板） | [[knowledge-hub]] |
| 智能合规审查 / 文书底稿 / 整改转单 | [[doc-studio]] |
| 个人审批代理 / 预审规则 / 批量签批 | [[personal-approval-agent]] |
| 风险类型 / 通知三态 / 处置动作 | [[risk-monitoring]] |
| 发现流水线 / 反编造门禁 | [[ai-work-discovery]] |
| 表结构 / 迁移 / data_origin | [[data-model]] |
| 认证 / 企微 OAuth / RBAC / 密级 / OBO / SoD / JIT / 审计 | [[auth-rbac-audit]] |
| 连接器 / 泛微 RSA / 腾讯会议 / 工作流引擎 / 事务一致性 | [[connectors-integrations]] |
| 看板指标 / AI 复盘 / 演示隔离 | [[analytics-dashboards]] |
| 路由 / 中间件 / 热读缓存 / 启动顺序 | [[architecture]]、[[api-surface]] |
| 前端模块 / 菜单模式 / KeepAlive / 缓存 / 401 | [[frontend]] |

普通 typo、注释、格式化、局部重构**不需要**机械更新 Wiki。

## 6. 冲突与过期处理

- **文档 ≠ 代码**：以代码为准，并在 [[gotchas]] 记录不一致（如 README 宣称"7 类风险"而代码检测更多）。
- 过期内容：直接修正；无法确认新事实时，降级为 UNKNOWN 并注明"待核验"。
- 页面间冲突：以 Evidence 更强的一方为准，另一方补链接说明。

## 7. 变更日志

每次内容级修改在 [[log]] 追加一段（append-only）：`## [YYYY-MM-DD] update | <主题>` + 一句为什么改。不写详细 diff。

## 8. Wiki Lint（自动化硬门禁）

已通过 `scripts/wiki-lint.ts`、`tests/wiki_lint.test.ts` 与 `.github/workflows/ci.yml` 实现自动校验（`npm run wiki:lint -- --check-diff` 及 `npm test` 均自动执行）：

1. `index.md` 每个链接 ↔ 实际文件一一对应；Orphan 检查确保每页均可从 `index.md` 到达。
2. 正文 `[[slug]]` 均有目标页面；YAML frontmatter 完整合法。
3. 重要判断均有 `Evidence:`，且反向核验全部引用文件路径与 `#Symbol` 真实存在于仓库代码。
4. 对照 `git diff` 检查核心业务域代码变更是否同步更新对应 Wiki 页与 `wiki/log.md`（CI 输出告警，传入 `--strict-diff` 可转为阻断）。
5. 无 Contradictions / Duplicate Knowledge / Stale Knowledge；非日志单页超过 250 行时自动告警提醒拆分。
