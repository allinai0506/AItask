---
title: HAFlow Wiki 索引
category: meta
tags: [index, navigation]
updated: 2026-11-29
---

# HAFlow Wiki 索引

本 Wiki 服务于未来的 AI Coding Agent 与新加入的开发者。规则见 [[WIKI]]；演进日志见 [[log]]。**Wiki 不是事实源**——所有结论的 Evidence 指回真实代码，冲突时以代码为准。

## Start Here（第一次进入本项目）

1. [[system-overview]] — 这个系统是什么、技术栈、诚实边界
2. [[architecture]] — 进程/分层/启动顺序/中间件链
3. [[domain-model]] — 核心业务对象与关系
4. [[work-item-lifecycle]] — 中枢业务对象 WorkItem 的状态机
5. [[seven-elements-gate]] — 全仓库最重要的横切业务规则

## 按意图导航

### 如果我要修改……

| 想做的事 | 先读 |
| --- | --- |
| 任何建单/转单/立项/验收相关 | [[seven-elements-gate]]、[[work-item-lifecycle]] |
| Agent 执行 / DAG / 工具 / 审批 / 重试重规划 | [[agent-execution]] |
| 风险检测 / 催办通知 / 处置动作 | [[risk-monitoring]] |
| AI 工作发现 / 信号聚类 / 反编造 | [[ai-work-discovery]] |
| 连接器 / Webhook / 工作流 / 事务补偿 | [[connectors-integrations]] |
| 登录 / 权限 / 部门隔离 / 审计 | [[auth-rbac-audit]] |
| 表结构 / 迁移 / 备份恢复 | [[data-model]] |
| 看板 / 指标 / 演示数据隔离 | [[analytics-dashboards]] |
| 新增路由 / 改权限 | [[api-surface]]、[[auth-rbac-audit]] |
| 前端状态 / 模块 / 401 处理 | [[frontend]] |
| 加测试 / 跑 CI | [[testing]] |
| 上面没列的常见需求 | [[common-change-paths]]（11 条清单） |

### 如果我想避坑

直接读 [[gotchas]]（26 条已核实的坑 + 文档口径漂移清单）。

## Business Domains（业务域）

- 任务治理：[[work-item-lifecycle]]、[[seven-elements-gate]]、[[domain-model]]
- AI 执行：[[agent-execution]]、[[ai-work-discovery]]
- 风控：[[risk-monitoring]]
- 集成：[[connectors-integrations]]
- 分析：[[analytics-dashboards]]

## Infrastructure（基础设施）

- [[architecture]]、[[data-model]]、[[auth-rbac-audit]]、[[api-surface]]

## Development（开发与运维）

- [[testing]]、[[common-change-paths]]、[[frontend]]、[[gotchas]]

## 外部既有文档（Wiki 之外）

- `AGENTS.md`（仓库导航 + 8 条真坑）→ `RULES.md`（红线）→ `.agents/skills/`（按需技能）
- `docs/ARCHITECTURE.md`、`docs/DEPLOYMENT.md`、`docs/USER_GUIDE.md`、`docs/REQUIREMENTS_MATRIX.md`
- 本 Wiki 与上述文档的口径差异集中在 [[gotchas]]。
