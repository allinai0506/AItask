---
title: Agent 执行引擎（DAG 调度与受控运行时）
category: engine
tags: [dag, execution, tool-executor, approval, recovery]
updated: 2026-12-09
---

# Agent 执行引擎（DAG 调度与受控运行时）

三层职责分离：**LLM 只做规划/重规划/总结（`taskSchedulingSkill`）→ DAG 调度器只做拓扑与就绪批次（`dagScheduler`）→ 沙箱工具执行器只做白名单工具真实执行（`toolExecutor`）**。运行时编排类为 `ExecutionRuntimeAndMasterAgent`（`server/agents/executionRuntime.ts`）。

## 执行实例状态机

**FACT**：`Execution.status` 共 8 个取值（`src/types/domain.ts#Execution`）：`执行中`、`已暂停`、`待审批`、`等待执行器`、`待验收`、`已完成`、`失败`、`已人工接管`。

关键转换（全部有代码路径）：
- 启动：`startExecution` → `执行中`（先过 [[work-item-lifecycle]] 的进行中门禁 + DAG 拓扑校验）。
- 高风险步骤 → `待审批`（生成 `APR-STEP-*` 审批单，审批人=任务 owner；批准后步骤回 `待执行`，驳回则步骤 `失败` + 下游级联阻断 + 执行 `失败` + 任务 `阻塞`）。
- 工具未配置/未绑定 → 步骤 `等待执行器`，执行实例整体 `等待执行器`（诚实语义，绝不伪造成功）。
- 步骤失败/超时/策略拦截 → `propagateFailureBlocking` 级联 → 执行 `失败`、任务 `阻塞`、Agent `异常`。
- 全部节点终态成功/跳过 → LLM 摘要（无密钥时降级为基于真实证据的客观汇总）→ 生成执行证据与验收审批单 → 执行 `待验收`、任务 `待验收`。
- **验收终审联动**（`POST /api/workitems/:id/accept`）：批准 → 该任务所有 `待验收` 执行实例置 `已完成`；驳回 → 执行实例回 `已暂停`、任务回退继续执行。
- 暂停/恢复：`已暂停` ⇄ `执行中`；恢复也允许从 `等待执行器` 出发。
- 重试：仅重置 `失败`/`等待执行器` 步骤为 `待执行`，`unblockRecoveredSteps` 解除下游阻断；`已完成` 步骤**严格不可变**、永不重复执行。
- 重规划（`replanExecution`）：保留全部 `已完成`/`已跳过` 节点原样，新恢复节点 ID 冲突时自动重映射（`-R<vN>` 后缀），合并后重新做 DAG 校验。
- 人工接管：执行 `已人工接管`（此状态**不在**重启恢复集合中，语义上视为人工终结）。

Evidence:
- `server/agents/executionRuntime.ts#startExecution / advanceExecutionStep / approveHighRiskStep / pauseExecution / resumeExecution / retryExecution / replanExecution / takeoverExecution`
- `server/app.ts#POST /workitems/:id/accept`（执行实例 `已完成`/`已暂停` 联动）
- `server/agents/dagScheduler.ts#propagateFailureBlocking / unblockRecoveredSteps / propagateConditionalSkips / selectNextDagReadyBatch`
- `tests/agent_execution_runtime.test.ts`（1~6 全覆盖）、`tests/dag_scheduler.test.ts`

## DAG 调度语义

**FACT**：
- 节点模式 `serial`（严格单步）/ `parallel`（同一拓扑层级就绪者**一批 `Promise.all` 真并发**）/ `conditional`（安全 AST 条件）。
- 就绪判定只看 `prerequisites` 是否全部到达 `已完成`/`已跳过`（`areStepPrerequisitesSatisfied`），**绝不按数组顺序**；批次按拓扑深度 `topoLevel` 排序。
- 条件未命中 → 节点 `已跳过`；某节点全部前置都被跳过 → 下游级联跳过（`propagateConditionalSkips`）；join 节点只要有一个 `已完成` 前置仍可执行。
- 条件表达式安全：`dagConditionParser.ts` 手写递归下降 AST（无 `eval`/`new Function`），长度 ≤1000、深度 ≤20、阻断原型链访问/赋值/分号/注入载荷，支持 `&&/||/!`、比较、`in/contains/startsWith`，支持中文 `且/或`；违规直接抛 `UnsafeConditionExpressionError`，节点判失败并级联阻断。
- 进度百分比唯一口径：`(已完成+已跳过)/总数`（`computeDagProgress`），与节点状态严格一致。

Evidence:
- `server/agents/dagScheduler.ts`（上述全部函数与注释）
- `server/agents/dagConditionParser.ts`（头部安全声明 + tokenizer）
- `tests/dag_scheduler.test.ts`（含 `conditionExpr: 'process.exit(1)'` 注入拦截用例）

## 工具白名单（SandboxedToolExecutor）

**FACT**：`toolExecutor.ts#registerBuiltInAdapters` 内置 7 个底层适配器，此外 `server/app.ts` 启动装配时通过 `enterpriseSkills.registerOntoToolExecutor(runtime.toolExecutor)` 将 5 个企业内置技能同步注册入白名单（详见 [[goal-agent-and-skills]]），运行期白名单共 12 项基础工具：

| 工具 | 风险级 | 所需权限 | 行为 |
| --- | --- | --- | --- |
| `db.workitem.inspect` | standard | `workitem:read` | 读任务基线 |
| `db.dependency.audit` | standard | `workitem:read` | 上下游依赖 + 活跃风险 |
| `db.signal.correlate` | standard | `signal:read` | 多源信号关联 |
| `db.workitem.update_subtask` | standard | `workitem:write` | 子任务状态真实落库 |
| `db.deliverable.generate` | standard | `workitem:write` | 汇总证据生成交付包 |
| `connector.writeback` | **high** | `connector:manage` | 外部回写（缺凭据→等待执行器） |
| `connector.notify` | **high** | `connector:manage` | 外部通知（同上） |

- 任意命令工具按正则 `FORBIDDEN_ARBITRARY_COMMAND` 拦截（shell/bash/exec/spawn/child_process/eval/raw_sql 等），注册与派发双层拦截，命中会写审计并落 `blocked_policy`。
- 每次派发先持久化 in-flight 检查点（`runtimeState.inFlightStepIds`），再异步执行工具——这是重启恢复的依据。
- 成功执行会生成 `EV-STEP-*` 证据并挂到任务 `evidence_ids_json`；所有调用（含失败）落 `execution_step_invocations` 表。
- 超时钳制在 50ms~60s（默认 15s），AbortController 中断。

**INFERENCE**：LLM 生成的计划如果填了禁用工具名，调度层**故意保留该名字原样**（不静默替换），让 Runtime 显式拦截并审计（`taskSchedulingSkill.ts#generateDynamicPlan` 中 resolvedTool 的注释），以便留痕。

Evidence:
- `server/agents/toolExecutor.ts`（全部适配器 + `isForbiddenArbitraryCommandTool`）
- `server/skills/taskSchedulingSkill.ts#inferSafeInternalTool`（未填工具时的关键词推断）

## 崩溃恢复

**FACT**：服务启动时 `recoverPersistedExecutions` 扫描 `执行中/已暂停/待审批/等待执行器` 四种活跃执行；有 in-flight 步骤的实例把步骤重置回 `待执行`、`recovered_count++`、写 `humanInterventions` 与审计。

**FACT（重要运维语义）**：**恢复只把中断步骤重新入队，不会自动推进**。服务端没有任何驱动执行的后台定时器（`server/runtimeEntry.ts` 唯一的定时器是 5 分钟风险巡检）；恢复后的执行会一直停在该状态，直到显式调用 `POST /api/executions/:id/advance`（或在前端 `AgentsView.tsx` 点击「推进下一步」触发 `advanceExecutionStep`）。排障时不要误以为重启后任务会自己走完——长时间无进展的恢复任务属于预期行为，不是故障。

Evidence:
- `server/agents/executionRuntime.ts#recoverPersistedExecutions`（仅重置与持久化检查点，无 advance 调用）
- `server/runtimeEntry.ts`（唯一定时器 `riskTimer` = `riskMonitor.scanAndFollowUp`）
- `src/components/modules/AgentsView.tsx`、`src/store/useAppStore.ts#advanceExecutionStep`
- `server/app.ts`（`POST /executions/:id/advance` 路由）
- `db/migrations/008_execution_runtime_persistence.sql`（runtime_state_json / last_heartbeat_at / recovered_count）
- `tests/agent_execution_runtime.test.ts` 用例 6
- `server/runtimeEntry.ts`（启动日志打印 recoveredExecutions 计数）

相关页面：[[work-item-lifecycle]]、[[goal-agent-and-skills]]、[[risk-monitoring]]、[[data-model]]
