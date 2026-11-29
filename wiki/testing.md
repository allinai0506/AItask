---
title: 测试体系与验证语义
category: dev
tags: [testing, ci, invariants]
updated: 2026-11-29
---

# 测试体系与验证语义

## 结构（FACT）

- 18 个测试文件（`tests/*.test.ts`），Node.js 内置 runner：`npm test` = `tsx --test tests/*.test.ts`；CI 串行执行 `lint → build → test`（`.github/workflows/ci.yml`）。
- 测试直接对真实 SQLite（临时目录）与真实 HTTP 栈（`node server.ts` 拉起）断言，大量端到端场景。

Evidence: `package.json#scripts.test`、`.github/workflows/ci.yml`

## 文件地图（按被验证的子系统）

| 测试文件 | 固化的不变量 |
| --- | --- |
| `strict_seven_elements.test.ts` | 七要素全入口阻断（建单/编辑/验收/转单/项目/发现审批） |
| `agent_execution_runtime.test.ts` | DAG 真执行、等待执行器不伪造、禁 shell 工具、高风险 403、超时、重启恢复 |
| `dag_scheduler.test.ts` | 拓扑校验（环/自环/未知依赖）、真并发批次、条件注入拦截、级联阻断 |
| `risk_monitor.test.ts` | 7 组风险检测、三态通知、防重、重派/接管 |
| `work_discovery.test.ts` | 真实聚类、幻觉 ID 剥离、审批 RBAC、LLM 503 |
| `workflows.test.ts` | 节点校验、条件分支、审批挂起、delivered=false 不标成功、真实补偿、发布生命周期 |
| `transaction_consistency.test.ts` | 幂等原子占位、租约接管、指数退避、拒绝文字补偿、一致性巡检 |
| `connectors.test.ts` | 8 适配器注册、内网白名单、8 家验签、webhook 401 |
| `auth_security.test.ts` | 盐+scrypt、锁定 5 次、注销吊销、生产禁演示账号、防伪造身份头 |
| `audit_security.test.ts` | 触发器只追加、重置保留审计、生产禁重置、审计含 actor |
| `rbac_isolation.test.ts` | 权限矩阵、bootstrap 过滤、跨部门阻断、执行控制 RBAC |
| `dashboards_and_metrics.test.ts` / `iteration_four_pillars.test.ts` | data_origin 隔离、生产禁演示预览、公式精确性、自定义角色、项目成员 ACL、画布持久化 |
| `database_and_deployment.test.ts` | WAL pragma、迁移幂等、VACUUM INTO 备份、生产密钥校验、健康探针、生产启动、环境变量三文件一致 |
| `e2e_scenarios.test.ts` | 7 个端到端场景（纪要→任务、匹配→DAG→验收、失败→风控→重规划、webhook→补偿、看板、RBAC、LLM fail-closed） |
| `mobile_and_pda.test.ts` | PDA 上报/开工/阻塞/提验/审批闭环 + 七要素与隔离 |
| `frontend_auth_401.test.ts` | 前端 401/sessionEpoch 语义（store 级测试） |
| `unit.test.ts` | 映射/幂等等单元 |

**INFERENCE**：本仓库的关键业务语义**大部分先在测试里固化**（许多规则先有测试断言后有文档表述）。修改行为前先读对应测试文件；反之，若你的改动让某个"诚实语义"测试失败，几乎总是代码错了而不是测试错了。

## 本地验证命令（FACT）

```bash
npm run lint    # tsc --noEmit
npm run build   # 必须先于 test（esbuild 产物与部署测试冲突，见 AGENTS.md 真坑 1）
npm test
```

三者必须**串行**执行。测试名称中的计数（如 "all 10 migrations"）可能漂移，断言本身多为动态读取。

Evidence: `AGENTS.md` §4.1、`tests/database_and_deployment.test.ts`
