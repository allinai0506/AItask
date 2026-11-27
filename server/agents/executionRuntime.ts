import crypto from 'node:crypto';
import {
  Approval,
  Evidence,
  Execution,
  ExecutionPlanNode,
  ExecutionStep,
  ToolAdapterSummary,
  WorkDiscovery,
  WorkItem,
  WorkItemStatus,
} from '../../src/types/domain';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import {
  formatSevenElementsError,
  isFormalWorkItemStatus,
  validateSevenElements,
} from '../skills/sevenElements';
import { DynamicPlanOutput, TaskSchedulingSkill } from '../skills/taskSchedulingSkill';
import {
  evaluateDagConditionExpression,
  UnsafeConditionExpressionError,
} from './dagConditionParser';
import {
  computeDagProgress,
  propagateConditionalSkips,
  propagateFailureBlocking,
  selectNextDagReadyBatch,
  unblockRecoveredSteps,
  validateExecutionPlanDag,
  validateExecutionStepsDag,
} from './dagScheduler';
import {
  SandboxedToolExecutor,
  ToolAdapterDefinition,
} from './toolExecutor';
import { WorkDiscoveryEngine } from './workDiscoveryEngine';

const VALID_TRANSITIONS: Record<WorkItemStatus, WorkItemStatus[]> = {
  待确认: ['待开始', '已取消'],
  待开始: ['进行中', '等待协作', '阻塞', '已取消'],
  进行中: ['等待协作', '阻塞', '待验收', '已完成', '已取消'],
  等待协作: ['进行中', '阻塞', '待验收', '已取消'],
  阻塞: ['待开始', '进行中', '等待协作', '已取消'],
  待验收: ['已完成', '进行中', '阻塞'],
  已完成: ['进行中'],
  已取消: ['待确认', '待开始'],
};

/**
 * Deterministic safe condition evaluator for conditional DAG steps.
 * Delegates to the zero-eval recursive-descent AST parser in dagConditionParser.ts.
 */
export function evaluateStepCondition(
  expr: string | undefined,
  steps: ExecutionStep[],
  workItem: WorkItem,
  runtimeState: Record<string, unknown>,
  dependsOnStepIds: string[] = []
): { matched: boolean; reason: string } {
  const res = evaluateDagConditionExpression(expr, steps, workItem, runtimeState, dependsOnStepIds);
  return { matched: res.matched, reason: res.reason };
}

export class ExecutionRuntimeAndMasterAgent {
  private readonly discoveryEngine: WorkDiscoveryEngine;
  public readonly toolExecutor: SandboxedToolExecutor;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly schedulingSkill: TaskSchedulingSkill,
    private readonly security: SecurityService,
    discoveryEngine?: WorkDiscoveryEngine,
    connectorManager?: ConnectorManager
  ) {
    this.discoveryEngine = discoveryEngine || new WorkDiscoveryEngine(db, llm, security);
    this.toolExecutor = new SandboxedToolExecutor(db, security, connectorManager);
  }

  public attachConnectorManager(connectorManager: ConnectorManager) {
    this.toolExecutor.attachConnectorManager(connectorManager);
  }

  public registerToolAdapter(adapter: ToolAdapterDefinition) {
    this.toolExecutor.registerAdapter(adapter);
  }

  public unregisterToolAdapter(name: string): boolean {
    return this.toolExecutor.unregisterAdapter(name);
  }

  public listToolAdapters(): ToolAdapterSummary[] {
    return this.toolExecutor.listAdapters();
  }

  /**
   * Called on service boot / restart to inspect persisted SQLite executions
   * and cleanly recover any execution interrupted mid-flight.
   */
  public recoverPersistedExecutions(): {
    inspectedCount: number;
    recoveredExecutionIds: string[];
    activeExecutionIds: string[];
  } {
    const allExecs = this.db.getExecutions();
    const activeStatuses = new Set<Execution['status']>(['执行中', '已暂停', '待审批', '等待执行器']);
    const activeExecs = allExecs.filter((e) => activeStatuses.has(e.status));
    const recoveredExecutionIds: string[] = [];
    const ts = nowTimestamp();

    for (const exec of activeExecs) {
      const runtimeState = { ...(exec.runtimeState || {}) };
      const inFlightIds = Array.isArray(runtimeState.inFlightStepIds)
        ? (runtimeState.inFlightStepIds as string[])
        : [];
      const hasInFlightSteps = exec.steps.some(
        (s) => s.status === '执行中' && (inFlightIds.includes(s.id) || Boolean(s.startedAt))
      );

      if (hasInFlightSteps) {
        const recoveredSteps = exec.steps.map((s) => {
          if (s.status === '执行中' && (inFlightIds.includes(s.id) || Boolean(s.startedAt))) {
            return {
              ...s,
              status: '待执行' as const,
              logDetail: `${s.logDetail}｜[服务重启恢复 @ ${ts}] 检测到进程中断，已安全回退至待执行队列等待续跑`,
            };
          }
          return s;
        });

        runtimeState.inFlightStepIds = [];
        runtimeState.lastRecoveredAt = ts;

        const progress = computeDagProgress(recoveredSteps);
        const nextReady = selectNextDagReadyBatch(recoveredSteps);
        const nextRecoveredCount = (exec.recoveredCount || 0) + 1;
        const updated: Execution = {
          ...exec,
          progressPercent: progress.progressPercent,
          currentStepTitle: nextReady[0]?.title || exec.currentStepTitle,
          steps: recoveredSteps,
          runtimeState: { ...runtimeState, dagProgress: progress },
          lastHeartbeatAt: ts,
          recoveredCount: nextRecoveredCount,
          humanInterventions: [
            ...exec.humanInterventions,
            {
              id: `hi-rec-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
              timestamp: ts,
              userId: 'system',
              action: '服务重启持久化恢复',
              note: `从 SQLite 恢复执行实例 ${exec.id}，已将中断中的步骤重置为待执行（累计恢复 ${nextRecoveredCount} 次）。`,
            },
          ],
        };
        this.db.upsertExecution(updated);
        recoveredExecutionIds.push(exec.id);

        this.security.recordAudit({
          actorType: 'system',
          actorId: 'system:runtime',
          actorName: 'HAFlow 执行引擎恢复守护',
          category: 'Agent执行',
          entityType: 'Execution',
          entityId: exec.id,
          action: '服务重启后恢复持久化执行实例',
          result: '成功',
          detail: `检测到执行实例 ${exec.id}（任务 ${exec.workItemId}）在重启前存在运行中步骤，已从 SQLite 检查点安全恢复。`,
        });
      }
    }

    return {
      inspectedCount: allExecs.length,
      recoveredExecutionIds,
      activeExecutionIds: activeExecs.map((e) => e.id),
    };
  }

  public assertStatusTransition(workItem: WorkItem, nextStatus: WorkItemStatus) {
    if (workItem.status === nextStatus) return;
    const allowed = VALID_TRANSITIONS[workItem.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new Error(`非法状态流转：不允许从「${workItem.status}」直接变更为「${nextStatus}」`);
    }

    // Strict 7-element completeness gate before entering ANY formal execution status
    if (isFormalWorkItemStatus(nextStatus)) {
      const check = validateSevenElements(
        {
          objective: workItem.objective,
          ownerId: workItem.ownerId,
          startDate: workItem.startDate,
          dueDate: workItem.dueDate,
          priority: workItem.priority,
          acceptanceCriteria: workItem.acceptanceCriteria,
          projectId: workItem.projectId,
        },
        { users: this.db.getUsers(), projects: this.db.getProjects() }
      );
      if (!check.valid) {
        throw new Error(formatSevenElementsError(check, `七要素不完整，阻断进入「${nextStatus}」状态`));
      }
    }

    // Dependency prerequisite gate
    if (nextStatus === '进行中') {
      const deps = this.db.getDependencies().filter((d) => d.toWorkItemId === workItem.id && d.type === 'blocks');
      const allItems = this.db.getWorkItems();
      const unfinished = deps
        .map((d) => allItems.find((w) => w.id === d.fromWorkItemId))
        .filter((w): w is WorkItem => Boolean(w && w.status !== '已完成'));
      if (unfinished.length > 0) {
        throw new Error(
          `前置阻塞依赖未完成：任务 ${unfinished.map((u) => `${u.id}(${u.status})`).join('、')} 尚未完成，不能强行开始执行`
        );
      }
    }
  }

  public startExecution(params: {
    workItemId: string;
    agentId: string;
    plan: DynamicPlanOutput;
    actorId: string;
    actorName: string;
  }): Execution {
    const wi = this.db.getWorkItems().find((w) => w.id === params.workItemId);
    if (!wi) throw new Error(`未找到工作事项 ${params.workItemId}`);
    const agent = this.db.getAgents().find((a) => a.id === params.agentId);
    if (!agent) throw new Error(`未找到 Agent ${params.agentId}`);

    // Enforce 7-element completeness + dependency prerequisites
    this.assertStatusTransition(wi, '进行中');

    const ts = nowTimestamp();
    const execId = `EX-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
    const nodes: ExecutionPlanNode[] = params.plan.planNodes || [];
    if (nodes.length === 0) {
      throw new Error('执行计划不包含任何步骤节点，无法启动执行');
    }

    // Strict DAG topological validation: reject cycles, missing prerequisites, self-loops, duplicate IDs, and unsafe condition expressions
    const dagCheck = validateExecutionPlanDag(nodes);
    if (!dagCheck.valid) {
      throw new Error(`执行计划 DAG 拓扑校验失败：${dagCheck.errors.join('；')}`);
    }

    const steps: ExecutionStep[] = nodes.map((node, idx) => {
      const planNodeId = (node.id || `STEP-${idx + 1}`).trim();
      const toolName = typeof node.toolName === 'string' && node.toolName.trim() ? node.toolName.trim() : undefined;
      const isHighRisk = Boolean(node.isHighRisk) || this.toolExecutor.isHighRiskTool(toolName);
      const requiresApproval = Boolean(node.requiresApproval ?? isHighRisk);
      const topoLevel = dagCheck.levelByNodeId[planNodeId] ?? 0;
      return {
        id: `${execId}-S${idx + 1}`,
        planNodeId,
        executionId: execId,
        stepOrder: idx + 1,
        topoLevel,
        title: node.title,
        executionMode: node.executionMode,
        conditionExpr: node.conditionExpr,
        dependsOnStepIds: Array.isArray(node.prerequisites) ? node.prerequisites : [],
        status: '待执行',
        timestamp: topoLevel === 0 ? ts : '-',
        durationMs: 0,
        logDetail: `目标：${node.objective}｜输入：${node.inputs}｜预期产出：${node.expectedOutputs}`,
        isHighRisk,
        requiresApproval,
        toolName,
        toolInput: {
          objective: node.objective,
          inputs: node.inputs,
          expectedOutputs: node.expectedOutputs,
          ...(node.toolInput && typeof node.toolInput === 'object' ? node.toolInput : {}),
        },
        timeoutMs:
          typeof node.timeoutMs === 'number' && Number.isFinite(node.timeoutMs)
            ? node.timeoutMs
            : undefined,
        attemptCount: 0,
      };
    });

    const initialReady = selectNextDagReadyBatch(steps);
    const initialProgress = computeDagProgress(steps);

    const execution: Execution = {
      id: execId,
      workItemId: wi.id,
      agentId: agent.id,
      status: '执行中',
      planSummary: params.plan.planSummary,
      proposedSubtasks: nodes.map((n) => n.title),
      planNodes: nodes,
      highRiskWarning: params.plan.highRiskWarning,
      approvedBy: params.actorName,
      approvedAt: ts,
      startedAt: ts,
      lastHeartbeatAt: ts,
      recoveredCount: 0,
      progressPercent: initialProgress.progressPercent,
      currentStepTitle: initialReady[0]?.title || steps[0].title,
      steps,
      deliverableArtifacts: [],
      retryCount: 0,
      replanCount: 0,
      runtimeState: {
        stepOutputs: {},
        inFlightStepIds: [],
        topologicalOrder: dagCheck.topologicalOrder,
        entryNodeIds: dagCheck.entryNodeIds,
        dagProgress: initialProgress,
        createdAt: ts,
      },
      humanInterventions: [
        {
          id: `hi-${Date.now()}`,
          timestamp: ts,
          userId: params.actorId,
          action: '审核批准动态拆解计划并授权启动',
          note: `已通过 DAG 拓扑与依赖环校验（${nodes.length} 节点，入口：${dagCheck.entryNodeIds.join('、')}）并授权 ${agent.name} 进入持久化执行队列。`,
        },
      ],
    };

    const generatedSubtasks = nodes.map((node, idx) => ({
      id: `st-${execId}-${idx + 1}`,
      title: node.title,
      objective: node.objective,
      inputs: node.inputs,
      expectedOutputs: node.expectedOutputs,
      startDate: node.startDate,
      dueDate: node.dueDate,
      prerequisites: node.prerequisites,
      acceptanceCriteria: node.acceptanceCriteria,
      executionMode: node.executionMode,
      conditionExpr: node.conditionExpr,
      done: false,
      status: (idx === 0 ? '进行中' : '待开始') as '进行中' | '待开始',
      assigneeType: node.assigneeType,
      assigneeId: node.assigneeId,
    }));

    this.db.upsertExecution(execution);
    this.db.upsertWorkItem({
      ...wi,
      assigneeType: 'agent',
      assigneeId: agent.id,
      status: '进行中',
      subtasks: [...wi.subtasks, ...generatedSubtasks],
      lastUpdatedAt: ts,
    });
    this.db.upsertAgent({
      ...agent,
      status: '运行中',
      currentWorkItemId: wi.id,
      totalExecutions: agent.totalExecutions + 1,
      lastExecutedAt: ts,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '任务派发',
      entityType: 'Execution',
      entityId: execId,
      action: '授权并启动 Agent DAG 执行',
      result: '成功',
      detail: `授权 ${agent.name} 按 ${nodes.length} 步动态拆解计划执行 ${wi.id}（已持久化检查点）。`,
    });

    return execution;
  }

  private selectNextReadyBatch(steps: ExecutionStep[]): ExecutionStep[] {
    return selectNextDagReadyBatch(steps);
  }

  public async advanceExecutionStep(
    executionId: string,
    actorId: string,
    actorName: string,
    actorAuth?: AuthContext
  ): Promise<Execution> {
    const exec = this.db.getExecutions().find((e) => e.id === executionId);
    if (!exec) throw new Error(`未找到执行实例 ${executionId}`);

    if (exec.status === '待审批') {
      throw new Error('当前执行存在待审批的高风险步骤，请先完成人工审批后再继续推进');
    }
    if (exec.status === '等待执行器') {
      throw new Error('当前执行处于「等待执行器」状态，请先配置或注册真实工具执行器并恢复执行');
    }
    if (exec.status === '已暂停') {
      throw new Error('当前执行已暂停，请先点击恢复执行');
    }
    if (exec.status !== '执行中') {
      throw new Error(`当前执行状态为「${exec.status}」，无法推进步骤`);
    }

    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (!wi) throw new Error(`未找到关联任务 ${exec.workItemId}`);

    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);
    const ts = nowTimestamp();
    let steps = exec.steps.map((s) => ({ ...s }));
    const runtimeState: Record<string, unknown> = {
      ...(exec.runtimeState || {}),
      stepOutputs: { ...((exec.runtimeState?.stepOutputs as Record<string, unknown>) || {}) },
    };

    // First cascade any downstream conditional skips whose ALL prerequisites were already skipped
    steps = propagateConditionalSkips(steps, ts).steps;

    const readyBatch = this.selectNextReadyBatch(steps);
    if (readyBatch.length === 0) {
      const progressNow = computeDagProgress(steps);
      if (!progressNow.allTerminalSuccess) {
        if (progressNow.failed > 0 || progressNow.blocked > 0) {
          throw new Error('当前 DAG 存在失败节点及其依赖阻断的下游节点，请先重试或触发 AI 动态重规划');
        }
        throw new Error('当前没有前置依赖已满足的可执行步骤，请检查依赖状态或执行重规划');
      }
    }

    // 1. Evaluate conditional steps & high-risk approval gates before running any tool
    const executableSteps: ExecutionStep[] = [];
    for (const candidate of readyBatch) {
      const idx = steps.findIndex((s) => s.id === candidate.id);
      if (idx === -1) continue;
      const step = steps[idx];

      // Strict idempotency guard: NEVER re-execute a completed, skipped, or blocked node
      if (step.status === '已完成' || step.status === '已跳过' || step.status === '已阻断') {
        continue;
      }

      // 1a. Conditional branch safe AST evaluation (ZERO eval / Function)
      if (step.executionMode === 'conditional' && step.conditionExpr) {
        let cond: { matched: boolean; reason: string };
        try {
          cond = evaluateStepCondition(
            step.conditionExpr,
            steps,
            wi,
            runtimeState,
            step.dependsOnStepIds || []
          );
        } catch (err) {
          const errCode =
            err instanceof UnsafeConditionExpressionError ? err.code : 'UNSAFE_CONDITION_EXPRESSION';
          const errMsg = err instanceof Error ? err.message : '条件表达式解析失败';
          steps[idx] = {
            ...step,
            status: '失败',
            timestamp: ts,
            completedAt: ts,
            errorCode: errCode,
            errorMessage: errMsg,
            outputSnippet: errMsg,
            logDetail: `${step.logDetail}｜[安全条件解析拦截] ${errMsg}`,
          };
          const propagated = propagateFailureBlocking(steps, ts);
          steps = propagated.steps;
          const progress = computeDagProgress(steps);
          const failedExec: Execution = {
            ...exec,
            status: '失败',
            progressPercent: progress.progressPercent,
            failureReason: `[${errCode}] ${errMsg}`,
            currentStepTitle: `条件表达式安全拦截：${step.title}`,
            steps,
            runtimeState: { ...runtimeState, dagProgress: progress },
            lastHeartbeatAt: ts,
          };
          this.db.upsertExecution(failedExec);
          this.db.upsertWorkItem({ ...wi, status: '阻塞', lastUpdatedAt: ts });
          this.security.recordAudit({
            actorType: 'agent',
            actorId: exec.agentId,
            actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
            category: '异常告警',
            entityType: 'Execution',
            entityId: exec.id,
            action: `条件表达式安全拦截 (${errCode})`,
            result: '拒绝',
            detail: `步骤「${step.title}」条件表达式未通过安全解析：${errMsg}，已阻断 ${propagated.newlyBlockedStepIds.length} 个下游依赖节点。`,
          });
          return failedExec;
        }

        if (!cond.matched) {
          steps[idx] = {
            ...step,
            status: '已跳过',
            timestamp: ts,
            completedAt: ts,
            durationMs: 1,
            outputSnippet: `条件分支未满足，已跳过执行：${cond.reason}`,
            logDetail: `${step.logDetail}｜条件评估(${step.conditionExpr})：false（${cond.reason}）`,
          };
          // Cascade-skip downstream nodes whose ALL prerequisites are skipped
          steps = propagateConditionalSkips(steps, ts).steps;
          continue;
        }
        steps[idx] = {
          ...step,
          logDetail: `${step.logDetail}｜条件评估(${step.conditionExpr})：true（${cond.reason}）`,
        };
      }

      // 1b. High-Risk Step Approval Gate
      const needsHighRiskApproval =
        (Boolean(step.isHighRisk) ||
          Boolean(step.requiresApproval) ||
          this.toolExecutor.isHighRiskTool(step.toolName)) &&
        step.approvalStatus !== 'approved';

      if (needsHighRiskApproval) {
        const approvalId =
          step.approvalId || `APR-STEP-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
        const existingApproval = this.db.getApprovals().find((a) => a.id === approvalId);
        if (!existingApproval) {
          const approval: Approval = {
            id: approvalId,
            targetType: 'agent_plan',
            targetId: `${exec.id}:${step.id}`,
            title: `高风险执行步骤审批：${step.title} (${step.toolName || '未绑定工具'})`,
            requesterType: 'agent',
            requesterId: exec.agentId,
            approverId: wi.ownerId,
            status: '待审批',
            createdAt: ts,
          };
          this.db.upsertApproval(approval);
        }

        steps[idx] = {
          ...step,
          status: '待审批',
          timestamp: ts,
          approvalId,
          approvalStatus: 'pending',
          logDetail: `${step.logDetail}｜[高风险审批拦截] 调用高风险步骤/工具（${step.toolName || '未指定'}）前需具备高风险权限的审批人批准（审批单 ${approvalId}）`,
        };

        const progress = computeDagProgress(steps);
        const waitingApprovalExec: Execution = {
          ...exec,
          status: '待审批',
          progressPercent: progress.progressPercent,
          currentStepTitle: `等待高风险步骤审批：${step.title}`,
          steps,
          runtimeState: { ...runtimeState, dagProgress: progress },
          lastHeartbeatAt: ts,
        };
        this.db.upsertExecution(waitingApprovalExec);

        this.security.recordAudit({
          actorType: 'agent',
          actorId: exec.agentId,
          actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
          category: '审批验收',
          entityType: 'Execution',
          entityId: exec.id,
          action: '高风险执行步骤挂起等待人工审批',
          result: '成功',
          detail: `步骤 ${step.id}（${step.title}，工具 ${step.toolName || '未指定'}）触发高风险审批门禁，已生成审批单 ${approvalId}。`,
        });

        return waitingApprovalExec;
      }

      executableSteps.push(steps[idx]);
    }

    // 2. Persist in-flight checkpoint BEFORE calling async tool adapters (enables real crash/restart recovery!)
    if (executableSteps.length > 0) {
      const inFlightIds = executableSteps.map((s) => s.id);
      for (const s of executableSteps) {
        const idx = steps.findIndex((x) => x.id === s.id);
        if (idx !== -1) {
          steps[idx] = {
            ...steps[idx],
            status: '执行中',
            startedAt: ts,
            timestamp: ts,
            attemptCount: (steps[idx].attemptCount || 0) + 1,
          };
        }
      }
      runtimeState.inFlightStepIds = inFlightIds;
      this.db.upsertExecution({
        ...exec,
        steps,
        runtimeState,
        lastHeartbeatAt: ts,
      });

      // 3. Dispatch REAL whitelisted tool adapters (parallel-safe via Promise.all)
      const dispatchResults = await Promise.all(
        executableSteps.map(async (stepObj) => {
          const currentStep = steps.find((s) => s.id === stepObj.id)!;
          const res = await this.toolExecutor.executeStepTool({
            execution: { ...exec, steps, runtimeState },
            workItem: wi,
            step: currentStep,
            actorId,
            actorName,
            actorAuth,
          });
          return { stepId: currentStep.id, res };
        })
      );

      runtimeState.inFlightStepIds = [];
      const doneTs = nowTimestamp();
      let batchWaitingExecutor: { stepTitle: string; reason: string } | null = null;
      let batchFailure: { stepTitle: string; errorCode?: string; reason: string } | null = null;

      for (const { stepId, res } of dispatchResults) {
        const idx = steps.findIndex((s) => s.id === stepId);
        if (idx === -1) continue;
        const step = steps[idx];

        if (res.status === 'succeeded') {
          steps[idx] = {
            ...step,
            status: '已完成',
            timestamp: doneTs,
            completedAt: doneTs,
            durationMs: res.durationMs,
            toolOutput: res.output,
            evidenceId: res.evidenceId,
            outputSnippet: res.summary,
            errorCode: undefined,
            errorMessage: undefined,
            executorStatus: 'ready',
          };
          const outMap = (runtimeState.stepOutputs as Record<string, unknown>) || {};
          outMap[step.planNodeId || step.id] = res.output || { ok: true };
          runtimeState.stepOutputs = outMap;
        } else if (res.status === 'waiting_executor') {
          steps[idx] = {
            ...step,
            status: '等待执行器',
            timestamp: doneTs,
            durationMs: res.durationMs,
            toolOutput: res.output,
            outputSnippet: res.summary,
            errorCode: res.errorCode || 'EXECUTOR_NOT_CONFIGURED',
            errorMessage: res.errorMessage || res.summary,
            executorStatus: res.executorStatus || 'missing_executor',
          };
          batchWaitingExecutor = {
            stepTitle: step.title,
            reason: res.errorMessage || res.summary,
          };
        } else {
          // failed | timeout | blocked_policy | permission_denied
          steps[idx] = {
            ...step,
            status: '失败',
            timestamp: doneTs,
            completedAt: doneTs,
            durationMs: res.durationMs,
            toolOutput: res.output,
            outputSnippet: res.summary,
            errorCode: res.errorCode || 'TOOL_EXECUTION_FAILED',
            errorMessage: res.errorMessage || res.summary,
            executorStatus: res.executorStatus || 'ready',
            logDetail: `${step.logDetail}｜[执行失败 ${res.errorCode || ''}] ${res.errorMessage || res.summary}`,
          };
          batchFailure = {
            stepTitle: step.title,
            errorCode: res.errorCode,
            reason: res.errorMessage || res.summary,
          };
        }
      }

      // Handle real failure / timeout / policy block — propagate transitive dependency blocking!
      if (batchFailure) {
        const propagated = propagateFailureBlocking(steps, doneTs);
        steps = propagated.steps;
        const progress = computeDagProgress(steps);
        const failedExec: Execution = {
          ...exec,
          status: '失败',
          progressPercent: progress.progressPercent,
          failureReason: `[${batchFailure.errorCode || 'ERROR'}] ${batchFailure.reason}`,
          currentStepTitle: `步骤失败：${batchFailure.stepTitle}`,
          steps,
          runtimeState: { ...runtimeState, dagProgress: progress },
          lastHeartbeatAt: doneTs,
        };
        this.db.upsertExecution(failedExec);

        const latestWi = this.db.getWorkItems().find((w) => w.id === wi.id) || wi;
        this.db.upsertWorkItem({ ...latestWi, status: '阻塞', lastUpdatedAt: doneTs });
        if (agent) {
          this.db.upsertAgent({ ...agent, status: '异常', lastExecutedAt: doneTs });
        }

        this.security.recordAudit({
          actorType: 'agent',
          actorId: exec.agentId,
          actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
          category: '异常告警',
          entityType: 'Execution',
          entityId: exec.id,
          action: `步骤执行失败 (${batchFailure.errorCode || 'ERROR'})`,
          result: '失败',
          detail: `步骤「${batchFailure.stepTitle}」真实执行失败：${batchFailure.reason}；已自动阻断 ${propagated.newlyBlockedStepIds.length} 个下游依赖节点并支持重试、动态重规划或人工接管。`,
        });

        return failedExec;
      }

      // Handle honest waiting_executor (NO fake success!)
      if (batchWaitingExecutor) {
        const progress = computeDagProgress(steps);
        const waitingExec: Execution = {
          ...exec,
          status: '等待执行器',
          progressPercent: progress.progressPercent,
          failureReason: batchWaitingExecutor.reason,
          currentStepTitle: `等待执行器：${batchWaitingExecutor.stepTitle}`,
          steps,
          runtimeState: { ...runtimeState, dagProgress: progress },
          lastHeartbeatAt: doneTs,
        };
        this.db.upsertExecution(waitingExec);

        this.security.recordAudit({
          actorType: 'agent',
          actorId: exec.agentId,
          actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
          category: 'Agent执行',
          entityType: 'Execution',
          entityId: exec.id,
          action: '执行挂起等待真实执行器',
          result: '拒绝',
          detail: `步骤「${batchWaitingExecutor.stepTitle}」未配置真实执行器或外部连接器：${batchWaitingExecutor.reason}（严禁伪造完成）。`,
        });

        return waitingExec;
      }
    }

    // 4. Recompute DAG progress & check whether ALL steps genuinely reached terminal success/skip
    const finalTs = nowTimestamp();
    steps = propagateConditionalSkips(steps, finalTs).steps;
    const progressSummary = computeDagProgress(steps);
    const allDone = progressSummary.allTerminalSuccess;
    const progressPercent = progressSummary.progressPercent;
    const nextReady = this.selectNextReadyBatch(steps);
    const latestWi = this.db.getWorkItems().find((w) => w.id === wi.id) || wi;
    runtimeState.dagProgress = progressSummary;

    let resultSummary = exec.resultSummary;
    let deliverableArtifacts = exec.deliverableArtifacts || [];

    if (allDone) {
      const completedWithEvidence = steps.filter((s) => s.status === '已完成');
      try {
        if (this.llm.getStatus().configured) {
          const summarized = await this.schedulingSkill.summarizeExecutionOutcome({ ...exec, steps }, latestWi);
          resultSummary = summarized.resultSummary;
          deliverableArtifacts = summarized.deliverableArtifacts;
        } else {
          resultSummary = `全部 ${steps.length} 个步骤已通过白名单工具真实执行完成（${completedWithEvidence.length} 步产出结构化证据，${
            steps.length - completedWithEvidence.length
          } 步按条件跳过）；服务端未配置大模型密钥，此为基于真实工具调用证据的客观汇总。`;
          deliverableArtifacts = completedWithEvidence.map((s, idx) => ({
            id: `art-${exec.id}-${idx + 1}`,
            title: `${s.title} [${s.toolName || 'tool'}]`,
            format: 'JSON / Evidence',
            summary: `${s.outputSnippet || s.logDetail}${s.evidenceId ? ` (证据 ${s.evidenceId})` : ''}`,
          }));
        }
      } catch (err) {
        resultSummary = `全部 ${steps.length} 个步骤已真实执行完成；LLM 摘要生成失败（${(err as Error).message}），已保留全部步骤工具证据供人工验收。`;
        deliverableArtifacts = completedWithEvidence.map((s, idx) => ({
          id: `art-${exec.id}-${idx + 1}`,
          title: `${s.title} [${s.toolName || 'tool'}]`,
          format: 'JSON / Evidence',
          summary: `${s.outputSnippet || s.logDetail}${s.evidenceId ? ` (证据 ${s.evidenceId})` : ''}`,
        }));
      }

      const evId = `EV-EXEC-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
      const ev: Evidence = {
        id: evId,
        type: '执行产物',
        title: `${agent?.name || 'Agent'} 执行交付产物：${latestWi.title}`,
        summary: resultSummary || `完成 ${steps.length} 步真实工具执行并提交验收`,
        sourceSystem: 'HAFlow Agent',
        sourceExternalId: exec.id,
        createdAt: finalTs,
        createdBy: agent?.name || 'Agent',
        relatedWorkItemId: latestWi.id,
        relatedProjectId: latestWi.projectId || undefined,
      };
      this.db.upsertEvidence(ev);

      const approval: Approval = {
        id: `APR-${Date.now().toString().slice(-5)}-${crypto.randomBytes(2).toString('hex')}`,
        targetType: 'work_acceptance',
        targetId: latestWi.id,
        title: `验收终审：${latestWi.title}`,
        requesterType: 'agent',
        requesterId: exec.agentId,
        approverId: latestWi.ownerId,
        status: '待审批',
        createdAt: finalTs,
      };
      this.db.upsertApproval(approval);

      this.db.upsertWorkItem({
        ...latestWi,
        status: '待验收',
        subtasks: latestWi.subtasks.map((st) =>
          st.assigneeType === 'agent' ? { ...st, done: true, status: '已完成' } : st
        ),
        evidenceIds: latestWi.evidenceIds.includes(evId)
          ? latestWi.evidenceIds
          : [...latestWi.evidenceIds, evId],
        lastUpdatedAt: finalTs,
      });

      if (agent) {
        this.db.upsertAgent({
          ...agent,
          status: '空闲',
          currentWorkItemId: null,
          successCount: agent.successCount + 1,
          lastExecutedAt: finalTs,
        });
      }
    }

    const updated: Execution = {
      ...exec,
      status: allDone ? '待验收' : '执行中',
      progressPercent,
      currentStepTitle: allDone
        ? '全部步骤已真实执行完成，等待人工验收'
        : nextReady[0]?.title || exec.currentStepTitle,
      completedAt: allDone ? finalTs : undefined,
      failureReason: undefined,
      steps,
      resultSummary,
      deliverableArtifacts,
      runtimeState,
      lastHeartbeatAt: finalTs,
    };
    this.db.upsertExecution(updated);

    this.security.recordAudit({
      actorType: 'agent',
      actorId: exec.agentId,
      actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: allDone ? '真实执行完成并提交验收' : '完成工具步骤执行',
      result: '成功',
      detail: allDone
        ? `任务 ${latestWi.id} 全部 ${steps.length} 步已通过授权工具真实执行完毕，状态流转至「待验收」。`
        : `完成 ${executableSteps.map((s) => `${s.title}[${s.toolName}]`).join('、') || '条件评估'}，进度 ${progressPercent}%。`,
    });

    return updated;
  }

  public approveHighRiskStep(params: {
    executionId: string;
    stepId: string;
    approved: boolean;
    comment?: string;
    actorId: string;
    actorName: string;
  }): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === params.executionId);
    if (!exec) throw new Error(`未找到执行实例 ${params.executionId}`);

    const stepIdx = exec.steps.findIndex(
      (s) => s.id === params.stepId || s.planNodeId === params.stepId
    );
    if (stepIdx === -1) throw new Error(`未找到执行步骤 ${params.stepId}`);

    const step = exec.steps[stepIdx];
    if (step.status !== '待审批' && step.approvalStatus !== 'pending') {
      throw new Error(`步骤「${step.title}」当前状态为「${step.status}」，无需审批`);
    }

    const ts = nowTimestamp();
    const note = String(params.comment || (params.approved ? '已核验高风险操作影响并批准执行' : '高风险操作被驳回')).trim();

    if (step.approvalId) {
      const existingAp = this.db.getApprovals().find((a) => a.id === step.approvalId);
      if (existingAp) {
        this.db.upsertApproval({
          ...existingAp,
          status: params.approved ? '已批准' : '已驳回',
          decidedAt: ts,
          comment: note,
        });
      }
    }

    let steps = exec.steps.map((s) => ({ ...s }));
    if (params.approved) {
      steps[stepIdx] = {
        ...step,
        status: '待执行',
        approvalStatus: 'approved',
        approvedBy: params.actorName,
        approvedAt: ts,
        timestamp: ts,
        logDetail: `${step.logDetail}｜[人工审批通过 @ ${ts}] ${params.actorName}：${note}`,
      };
    } else {
      steps[stepIdx] = {
        ...step,
        status: '失败',
        approvalStatus: 'rejected',
        approvedBy: params.actorName,
        approvedAt: ts,
        timestamp: ts,
        errorCode: 'HIGH_RISK_APPROVAL_REJECTED',
        errorMessage: `高风险审批驳回：${note}`,
        logDetail: `${step.logDetail}｜[人工审批驳回 @ ${ts}] ${params.actorName}：${note}`,
      };
      steps = propagateFailureBlocking(steps, ts).steps;
    }

    const progress = computeDagProgress(steps);
    const updated: Execution = {
      ...exec,
      status: params.approved ? '执行中' : '失败',
      progressPercent: progress.progressPercent,
      failureReason: params.approved ? undefined : `高风险步骤「${step.title}」审批被驳回：${note}`,
      currentStepTitle: params.approved ? step.title : `高风险审批驳回：${step.title}`,
      steps,
      runtimeState: { ...(exec.runtimeState || {}), dagProgress: progress },
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        {
          id: `hi-apr-${Date.now()}`,
          timestamp: ts,
          userId: params.actorId,
          action: params.approved ? '批准高风险执行步骤' : '驳回高风险执行步骤',
          note: `步骤 ${step.title}：${note}`,
        },
      ],
    };

    this.db.upsertExecution(updated);

    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (wi && !params.approved) {
      this.db.upsertWorkItem({ ...wi, status: '阻塞', lastUpdatedAt: ts });
    }

    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '审批验收',
      entityType: 'Execution',
      entityId: exec.id,
      action: params.approved ? '批准高风险 Agent 执行步骤' : '驳回高风险 Agent 执行步骤',
      result: params.approved ? '成功' : '拒绝',
      detail: `${params.actorName} 对步骤 ${step.id}（${step.title}，工具 ${step.toolName || '未指定'}）作出「${
        params.approved ? '批准' : '驳回'
      }」决定：${note}`,
    });

    return updated;
  }

  public pauseExecution(params: {
    executionId: string;
    note?: string;
    actorId: string;
    actorName: string;
  }): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === params.executionId);
    if (!exec) throw new Error(`未找到执行实例 ${params.executionId}`);
    const ts = nowTimestamp();
    const note = String(params.note || '人工暂停检查');
    const steps = exec.steps.map((s) => (s.status === '执行中' ? { ...s, status: '已暂停' as const } : s));
    const progress = computeDagProgress(steps);
    const updated: Execution = {
      ...exec,
      status: '已暂停',
      progressPercent: progress.progressPercent,
      steps,
      runtimeState: { ...(exec.runtimeState || {}), dagProgress: progress },
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '暂停执行', note },
      ],
    };
    this.db.upsertExecution(updated);
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: '暂停 Agent 执行',
      result: '成功',
      detail: `${params.actorName} 暂停执行实例 ${exec.id}（任务 ${exec.workItemId}）：${note}`,
    });
    return updated;
  }

  public resumeExecution(params: {
    executionId: string;
    note?: string;
    actorId: string;
    actorName: string;
  }): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === params.executionId);
    if (!exec) throw new Error(`未找到执行实例 ${params.executionId}`);
    if (exec.status !== '已暂停' && exec.status !== '等待执行器') {
      throw new Error(`当前执行状态为「${exec.status}」，仅已暂停或等待执行器状态可恢复执行`);
    }
    const ts = nowTimestamp();
    const note = String(
      params.note || (exec.status === '等待执行器' ? '执行器已就绪，恢复执行队列' : '人工复核后恢复执行')
    );
    const steps = exec.steps.map((s) =>
      s.status === '已暂停' || s.status === '等待执行器'
        ? { ...s, status: '待执行' as const, errorCode: undefined, errorMessage: undefined }
        : s
    );
    const progress = computeDagProgress(steps);
    const nextReady = this.selectNextReadyBatch(steps);
    const updated: Execution = {
      ...exec,
      status: '执行中',
      progressPercent: progress.progressPercent,
      failureReason: undefined,
      currentStepTitle: nextReady[0]?.title || exec.currentStepTitle,
      steps,
      runtimeState: { ...(exec.runtimeState || {}), dagProgress: progress },
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '恢复执行', note },
      ],
    };
    this.db.upsertExecution(updated);
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: '恢复 Agent 执行',
      result: '成功',
      detail: `${params.actorName} 恢复执行实例 ${exec.id}（任务 ${exec.workItemId}）：${note}`,
    });
    return updated;
  }

  public retryExecution(params: {
    executionId: string;
    actorId: string;
    actorName: string;
  }): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === params.executionId);
    if (!exec) throw new Error(`未找到执行实例 ${params.executionId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (!wi) throw new Error(`未找到关联任务 ${exec.workItemId}`);

    const retryCheck = validateSevenElements(
      {
        objective: wi.objective,
        ownerId: wi.ownerId,
        startDate: wi.startDate,
        dueDate: wi.dueDate,
        priority: wi.priority,
        acceptanceCriteria: wi.acceptanceCriteria,
        projectId: wi.projectId,
      },
      { users: this.db.getUsers(), projects: this.db.getProjects() }
    );
    if (!retryCheck.valid) {
      throw new Error(formatSevenElementsError(retryCheck, '任务七要素不完整，禁止重试并进入进行中状态'));
    }

    const ts = nowTimestamp();
    const resetFailedSteps = exec.steps.map((s) =>
      s.status === '失败' || s.status === '等待执行器'
        ? {
            ...s,
            status: '待执行' as const,
            timestamp: ts,
            errorCode: undefined,
            errorMessage: undefined,
          }
        : s
    );
    // Unblock downstream '已阻断' nodes whose failed ancestors are now being retried, while keeping '已完成' immutable
    const steps = unblockRecoveredSteps(resetFailedSteps);
    const progress = computeDagProgress(steps);
    const nextReady = this.selectNextReadyBatch(steps);
    const updated: Execution = {
      ...exec,
      status: '执行中',
      progressPercent: progress.progressPercent,
      retryCount: exec.retryCount + 1,
      failureReason: undefined,
      currentStepTitle: nextReady[0]?.title || exec.currentStepTitle,
      steps,
      runtimeState: { ...(exec.runtimeState || {}), dagProgress: progress },
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        {
          id: `hi-${Date.now()}`,
          timestamp: ts,
          userId: params.actorId,
          action: '触发重试',
          note: `第 ${exec.retryCount + 1} 次重试，已将失败步骤重新入队并解除其下游依赖阻断（已完成步骤保持不变）。`,
        },
      ],
    };
    this.db.upsertExecution(updated);
    this.db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);
    if (agent) {
      this.db.upsertAgent({ ...agent, status: '运行中', currentWorkItemId: wi.id, lastExecutedAt: ts });
    }
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: '重试 Agent 执行',
      result: '成功',
      detail: `${params.actorName} 触发执行实例 ${exec.id} 第 ${updated.retryCount} 次重试。`,
    });
    return updated;
  }

  public takeoverExecution(params: {
    executionId: string;
    newHumanUserId: string;
    note?: string;
    actorId: string;
    actorName: string;
  }): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === params.executionId);
    if (!exec) throw new Error(`未找到执行实例 ${params.executionId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (!wi) throw new Error(`未找到关联任务 ${exec.workItemId}`);
    const targetHuman = this.db.getUsers().find((u) => u.id === params.newHumanUserId && u.active);
    if (!targetHuman) throw new Error('指定的接管人不存在或已停用');

    const takeoverCheck = validateSevenElements(
      {
        objective: wi.objective,
        ownerId: wi.ownerId,
        startDate: wi.startDate,
        dueDate: wi.dueDate,
        priority: wi.priority,
        acceptanceCriteria: wi.acceptanceCriteria,
        projectId: wi.projectId,
      },
      { users: this.db.getUsers(), projects: this.db.getProjects() }
    );
    const note = String(params.note || '由人工接管后续执行');
    const ts = nowTimestamp();
    const updated: Execution = {
      ...exec,
      status: '已人工接管',
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        { id: `hi-${Date.now()}`, timestamp: ts, userId: params.actorId, action: '人工接管', note },
      ],
    };
    this.db.upsertExecution(updated);
    this.db.upsertWorkItem({
      ...wi,
      assigneeType: 'human',
      assigneeId: targetHuman.id,
      status: takeoverCheck.valid ? '进行中' : '待确认',
      lastUpdatedAt: ts,
    });
    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);
    if (agent) this.db.upsertAgent({ ...agent, status: '空闲', currentWorkItemId: null });
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: '人工接管 Agent 执行',
      result: '成功',
      detail: `${params.actorName} 将执行实例 ${exec.id}（任务 ${wi.id}）交由 ${targetHuman.name} 人工接管：${note}`,
    });
    return updated;
  }

  public failExecutionStep(executionId: string, reason: string, actorId: string, actorName: string): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === executionId);
    if (!exec) throw new Error(`未找到执行实例 ${executionId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    const ts = nowTimestamp();

    const readyNow = this.selectNextReadyBatch(exec.steps);
    const targetStepId =
      readyNow[0]?.id ||
      exec.steps.find(
        (s) => s.status === '执行中' || s.status === '待执行' || s.status === '等待执行器' || s.status === '待审批'
      )?.id;

    let steps = exec.steps.map((s) =>
      s.id === targetStepId
        ? {
            ...s,
            status: '失败' as const,
            timestamp: ts,
            errorCode: 'INJECTED_OR_RUNTIME_FAILURE',
            errorMessage: reason,
            logDetail: `${s.logDetail}｜异常：${reason}`,
          }
        : s
    );
    const propagated = propagateFailureBlocking(steps, ts);
    steps = propagated.steps;
    const progress = computeDagProgress(steps);

    const updated: Execution = {
      ...exec,
      status: '失败',
      progressPercent: progress.progressPercent,
      failureReason: reason,
      currentStepTitle: `执行异常中断：${reason}`,
      steps,
      runtimeState: { ...(exec.runtimeState || {}), dagProgress: progress },
      lastHeartbeatAt: ts,
    };
    this.db.upsertExecution(updated);

    if (wi) {
      this.db.upsertWorkItem({ ...wi, status: '阻塞', lastUpdatedAt: ts });
    }
    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);
    if (agent) {
      this.db.upsertAgent({ ...agent, status: '异常', lastExecutedAt: ts });
    }

    this.security.recordAudit({
      actorType: 'system',
      actorId,
      actorName,
      category: '异常告警',
      entityType: 'Execution',
      entityId: exec.id,
      action: '执行步骤失败中断',
      result: '失败',
      detail: `执行 ${exec.id} 发生异常：${reason}，已自动阻断 ${propagated.newlyBlockedStepIds.length} 个下游依赖节点，并将任务 ${exec.workItemId} 置为阻塞。`,
    });

    return updated;
  }

  public async replanExecution(executionId: string, actorId: string, actorName: string): Promise<Execution> {
    const exec = this.db.getExecutions().find((e) => e.id === executionId);
    if (!exec) throw new Error(`未找到执行实例 ${executionId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (!wi) throw new Error(`未找到关联任务 ${exec.workItemId}`);

    const replan = await this.schedulingSkill.replanAfterFailure(
      exec,
      wi,
      exec.failureReason || '前序步骤执行超时或返回异常',
      actorName
    );
    const ts = nowTimestamp();
    const nextVersion = (exec.replanCount || 0) + 1;

    // Strictly preserve ALL completed & skipped steps verbatim — they will NEVER be re-executed!
    const preservedSteps = exec.steps.filter((s) => s.status === '已完成' || s.status === '已跳过');
    const preservedNodeIds = new Set(preservedSteps.map((s) => (s.planNodeId || s.id).trim()));

    // Ensure unique node IDs for newly replanned nodes (never collide with preserved completed nodes)
    const idRemap = new Map<string, string>();
    const rawNewNodes = replan.planNodes || [];
    const seenNewIds = new Set<string>();
    const normalizedNewNodes = rawNewNodes.map((n, idx) => {
      const origId = (n.id || `REPLAN-${nextVersion}-${idx + 1}`).trim();
      let safeId = origId;
      if (preservedNodeIds.has(safeId) || seenNewIds.has(safeId)) {
        safeId = `${origId}-R${nextVersion}-${idx + 1}`;
      }
      idRemap.set(origId, safeId);
      seenNewIds.add(safeId);
      return { ...n, id: safeId };
    });

    const validAllIds = new Set<string>([...preservedNodeIds, ...seenNewIds]);
    const newSteps: ExecutionStep[] = normalizedNewNodes.map((n, idx) => {
      const toolName = typeof n.toolName === 'string' && n.toolName.trim() ? n.toolName.trim() : undefined;
      const isHighRisk = Boolean(n.isHighRisk) || this.toolExecutor.isHighRiskTool(toolName);
      // Remap prerequisites: keep valid references to preserved completed steps or new recovery steps, drop discarded failed IDs
      const remappedPrereqs = (Array.isArray(n.prerequisites) ? n.prerequisites : [])
        .map((dep) => idRemap.get(dep) || dep)
        .filter((dep) => validAllIds.has(dep) && dep !== n.id);
      return {
        id: `${exec.id}-R${nextVersion}-${idx + 1}`,
        planNodeId: n.id,
        executionId: exec.id,
        stepOrder: preservedSteps.length + idx + 1,
        title: `[重规划] ${n.title}`,
        executionMode: n.executionMode,
        conditionExpr: n.conditionExpr,
        dependsOnStepIds: remappedPrereqs,
        status: '待执行',
        timestamp: idx === 0 ? ts : '-',
        durationMs: 0,
        logDetail: `恢复目标：${n.objective}｜预期产出：${n.expectedOutputs}`,
        isHighRisk,
        requiresApproval: Boolean(n.requiresApproval ?? isHighRisk),
        toolName,
        toolInput: {
          objective: n.objective,
          inputs: n.inputs,
          expectedOutputs: n.expectedOutputs,
          ...(n.toolInput && typeof n.toolInput === 'object' ? n.toolInput : {}),
        },
        timeoutMs: n.timeoutMs,
        attemptCount: 0,
      };
    });

    const combinedRaw = [...preservedSteps, ...newSteps];
    const mergedDag = validateExecutionStepsDag(combinedRaw);
    if (!mergedDag.valid) {
      throw new Error(`动态重规划生成的 DAG 拓扑校验失败：${mergedDag.errors.join('；')}`);
    }

    const combinedSteps = combinedRaw.map((s) => ({
      ...s,
      topoLevel: mergedDag.levelByNodeId[(s.planNodeId || s.id).trim()] ?? s.topoLevel ?? 0,
    }));

    const progress = computeDagProgress(combinedSteps);
    const nextReady = this.selectNextReadyBatch(combinedSteps);

    const updated: Execution = {
      ...exec,
      status: '执行中',
      planSummary: `[动态重规划 v${nextVersion}] ${replan.planSummary}`,
      planNodes: normalizedNewNodes,
      failureReason: undefined,
      replanCount: nextVersion,
      retryCount: exec.retryCount + 1,
      progressPercent: progress.progressPercent,
      currentStepTitle: nextReady[0]?.title || newSteps[0]?.title || exec.currentStepTitle,
      steps: combinedSteps,
      runtimeState: {
        ...(exec.runtimeState || {}),
        topologicalOrder: mergedDag.topologicalOrder,
        dagProgress: progress,
      },
      lastHeartbeatAt: ts,
      humanInterventions: [
        ...exec.humanInterventions,
        {
          id: `hi-${Date.now()}`,
          timestamp: ts,
          userId: actorId,
          action: '触发 AI 失败动态重规划',
          note: `保留 ${preservedSteps.length} 个已完成/已跳过节点不重复执行，并基于 ${replan.modelUsed} 接入 ${newSteps.length} 步恢复 DAG。`,
        },
      ],
    };

    this.db.upsertExecution(updated);
    this.db.upsertWorkItem({ ...wi, status: '进行中', lastUpdatedAt: ts });
    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);
    if (agent) {
      this.db.upsertAgent({ ...agent, status: '运行中', currentWorkItemId: wi.id, lastExecutedAt: ts });
    }
    return updated;
  }

  public async synthesizeDiscoveriesWithLLM(actorId: string, actorName: string): Promise<WorkDiscovery[]> {
    const result = await this.discoveryEngine.synthesizeDiscoveriesWithLLM(actorId, actorName);
    return result.created;
  }
}
