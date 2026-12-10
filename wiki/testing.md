---
title: 测试体系与验证语义
category: dev
tags: [testing, ci, playwright, invariants]
updated: 2026-12-09
---

# 测试体系与验证语义

## 双层测试结构（FACT）

- **服务端与核心逻辑测试**：位于 `tests/*.test.ts`（含 `tests/wiki_lint.test.ts` 自动校验 Wiki 完整性），采用 Node.js 内置测试运行器（`npm test` = `tsx --test tests/*.test.ts`）；CI（`.github/workflows/ci.yml`）串行执行 `lint → wiki:lint --check-diff → build → test → test:browser`。测试直接运行在真实临时 SQLite 与真实 HTTP 栈之上。
- **真实浏览器 E2E 测试**：位于 `tests/browser/business.spec.ts`，配置在 `playwright.config.ts`，通过 `npm run test:browser` 运行（默认不包含在 `npm test` 单元测试通配中）。

Evidence: `package.json#scripts`、`.github/workflows/ci.yml`、`playwright.config.ts`

## 按业务域分组的测试地图（FACT）

| 子系统 / 域 | 代表测试文件（完整目录见 `tests/`） | 固化的核心不变量 |
| --- | --- | --- |
| 任务治理与七要素 | `strict_seven_elements.test.ts`、`workitem_id_regression.test.ts`、`field_collection_dates.test.ts`、`deliverable_acceptance_race.test.ts` | 七要素全入口阻断、UUID 编号删除不复用、日期解析、交付物验收并发竞态 |
| 执行引擎、DAG 与发现 | `agent_execution_runtime.test.ts`、`dag_scheduler.test.ts`、`work_discovery.test.ts` | DAG 拓扑与真并发、条件注入拦截、禁 shell 工具、等待执行器不伪造、重启恢复、发现幻觉 ID 剥离 |
| 知识库与合规文书 | `knowledge_hub.test.ts`、`doc_studio.test.ts` | 四桶切分与废止屏蔽、别名识别、CSV 导入、AI 规则反推 503、合规审查转整改过七要素、零幻觉直填 |
| 自主智能体与平台治理 | `goal_agent.test.ts`、`platform_admin_foundation.test.ts` | 多轮自主排查 503、自定义技能工厂与沙箱试跑、AI 治理熔断/白名单/策略模拟、零代码动作模板防 SSRF 与写入人审 |
| 个人审批代理 | `personal_approval_agent.test.ts` | 私有规则隔离 403、三层规则优先级、试跑、大白话编译、批量签批重检权限与禁止盲批立项 |
| 风险、看板与检索 | `risk_monitor.test.ts`、`dashboards_and_metrics.test.ts`、`p2_final_closure.test.ts`、`p2_persistence_and_search.test.ts`、`demo_pack.test.ts` | 风险检测与三态防重通知、`data_origin` 隔离、周期筛选与趋势、混合语义检索、演示包切换 |
| 连接器、原生协议与事务 | `connectors.test.ts`、`workflows.test.ts`、`transaction_consistency.test.ts`、`p1_gaps_closure.test.ts`、`weaver_oa_real_integration.test.ts`、`tencent_meeting_real_integration.test.ts` | 8 厂商+自定义连接器、泛微 E9 RSA 握手、腾讯会议 HMAC/AES、工作流真补偿、幂等租约与一致性巡检 |
| 认证、企业级 RBAC 与审计 | `auth_security.test.ts`、`audit_security.test.ts`、`rbac_isolation.test.ts`、`wecom_oauth.test.ts`、`release_rbac_upgrade.test.ts`、`enterprise_rbac_phase1.test.ts` ~ `enterprise_rbac_phase3_p2.test.ts` | scrypt/锁定/hf1 会话水合、企微 OAuth、只追加审计触发器、6 级数据域、密级/ACL/ABAC/SoD/双人复核/JIT/Agent OBO |
| 性能、缓存、部署、Wiki 与前端 | `database_and_deployment.test.ts`、`performance_and_cache_consistency.test.ts`、`performance_invariants.test.ts`、`wiki_lint.test.ts`、`frontend_auth_401.test.ts`、`mobile_and_pda.test.ts`、`e2e_scenarios.test.ts`、`bug_regressions_property.test.ts`、`tooltip_glossary.test.ts`、`unit.test.ts`、`tests/browser/business.spec.ts` | WAL/热备/三文件 env 锁定、HotReadResponseCache 与 ETag 一致性、Wiki 链接/符号反向核验、401 `sessionEpoch`、PDA 闭环、属性回归、浏览器端到端 |

**INFERENCE**：本仓库的关键业务语义与诚实边界高度固化在测试里。修改行为前先读对应域测试；若改动破坏了诚实语义/权限隔离测试，几乎总是代码越线而非测试过时。

## 本地验证命令（FACT）

```bash
npm run lint                       # tsc --noEmit
npm run wiki:lint -- --check-diff  # Wiki 完整性、代码符号反向核验与变更同步提醒
npm run build                      # 必须先于 test（esbuild 重写 dist/server-runtime.mjs 会与部署测试冲突）
npm test                           # 全部服务端/集成测试（含 wiki_lint.test.ts）
```

三者必须**串行**执行，严禁并发运行 `build` 与 `test`（见 `AGENTS.md` §4.1）。

Evidence: `AGENTS.md` §4.1、`package.json#scripts`、`tests/database_and_deployment.test.ts`

相关页面：[[architecture]]、[[common-change-paths]]、[[gotchas]]
