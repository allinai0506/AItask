import {
  Approval,
  Evidence,
  Execution,
  ExecutionPlanNode,
  ExecutionStep,
  WorkDiscovery,
  WorkItem,
  WorkItemStatus,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
import { validateSevenElements } from '../skills/sevenElements';
import { DynamicPlanOutput, TaskSchedulingSkill } from '../skills/taskSchedulingSkill';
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

export class ExecutionRuntimeAndMasterAgent {
  private readonly discoveryEngine: WorkDiscoveryEngine;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly schedulingSkill: TaskSchedulingSkill,
    private readonly security: SecurityService,
    discoveryEngine?: WorkDiscoveryEngine
  ) {
    this.discoveryEngine = discoveryEngine || new WorkDiscoveryEngine(db, llm, security);
  }

  public assertStatusTransition(workItem: WorkItem, nextStatus: WorkItemStatus) {
    if (workItem.status === nextStatus) return;
    const allowed = VALID_TRANSITIONS[workItem.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new Error(`非法状态流转：不允许从「${workItem.status}」直接变更为「${nextStatus}」`);
    }

    // Strict 7-element completeness gate before entering formal execution
    if (nextStatus === '进行中' || nextStatus === '待验收') {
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
        throw new Error(
          `七要素不完整，阻断进入「${nextStatus}」状态：缺失[${check.missingFields.join('、') || '无'}]，不确定[${
            check.uncertainFields.join('、') || '无'
          }]，校验错误[${check.validationErrors.join('；') || '无'}]`
        );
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
    const execId = `EX-${Date.now().toString().slice(-6)}`;
    const nodes: ExecutionPlanNode[] = params.plan.planNodes || [];
    if (nodes.length === 0) {
      throw new Error('执行计划不包含任何步骤节点，无法启动执行');
    }

    const steps: ExecutionStep[] = nodes.map((node, idx) => ({
      id: `${execId}-S${idx + 1}`,
      executionId: execId,
      stepOrder: idx + 1,
      title: node.title,
      executionMode: node.executionMode,
      conditionExpr: node.conditionExpr,
      dependsOnStepIds: node.prerequisites,
      status: idx === 0 ? '执行中' : '待执行',
      timestamp: idx === 0 ? ts : '-',
      durationMs: 0,
      logDetail: `目标：${node.objective}｜输入：${node.inputs}｜预期产出：${node.expectedOutputs}`,
      isHighRisk: node.isHighRisk,
    }));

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
      progressPercent: 0,
      currentStepTitle: steps[0].title,
      steps,
      deliverableArtifacts: [],
      retryCount: 0,
      replanCount: 0,
      humanInterventions: [
        {
          id: `hi-${Date.now()}`,
          timestamp: ts,
          userId: params.actorId,
          action: '审核批准动态拆解计划并授权启动',
          note: `已核验 ${nodes.length} 步 DAG 计划并授权 ${agent.name} 执行。`,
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
      detail: `授权 ${agent.name} 按 ${nodes.length} 步动态拆解计划执行 ${wi.id}。`,
    });

    return execution;
  }

  public async advanceExecutionStep(executionId: string, actorId: string, actorName: string): Promise<Execution> {
    const exec = this.db.getExecutions().find((e) => e.id === executionId);
    if (!exec) throw new Error(`未找到执行实例 ${executionId}`);
    if (exec.status !== '执行中') throw new Error(`当前执行状态为「${exec.status}」，无法推进步骤`);

    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    if (!wi) throw new Error(`未找到关联任务 ${exec.workItemId}`);

    const ts = nowTimestamp();
    const steps = exec.steps.map((s) => ({ ...s }));
    const runningIdx = steps.findIndex((s) => s.status === '执行中');
    if (runningIdx !== -1) {
      steps[runningIdx].status = '已完成';
      steps[runningIdx].timestamp = ts;
      steps[runningIdx].durationMs = 850 + runningIdx * 320;
      steps[runningIdx].outputSnippet = `步骤 ${steps[runningIdx].stepOrder} 已完成核验并落盘结构化记录`;
      // Activate next step(s): if next steps are parallel with same prerequisites, mark them running together
      if (runningIdx + 1 < steps.length) {
        steps[runningIdx + 1].status = '执行中';
        steps[runningIdx + 1].timestamp = ts;
        for (let k = runningIdx + 2; k < steps.length; k++) {
          if (steps[k].executionMode === 'parallel' && steps[k].status === '待执行') {
            steps[k].status = '执行中';
            steps[k].timestamp = ts;
          } else {
            break;
          }
        }
      }
    } else {
      const nextPending = steps.findIndex((s) => s.status === '待执行');
      if (nextPending !== -1) {
        steps[nextPending].status = '执行中';
        steps[nextPending].timestamp = ts;
      }
    }

    const doneCount = steps.filter((s) => s.status === '已完成' || s.status === '已跳过').length;
    const allDone = doneCount === steps.length;
    const progressPercent = Math.round((doneCount / Math.max(steps.length, 1)) * 100);
    const activeStep = steps.find((s) => s.status === '执行中');
    const agent = this.db.getAgents().find((a) => a.id === exec.agentId);

    let resultSummary = exec.resultSummary;
    let deliverableArtifacts = exec.deliverableArtifacts || [];

    if (allDone) {
      // Use real LLM to summarize execution outcome if configured; otherwise produce factual step-derived summary without faking AI label
      try {
        if (this.llm.getStatus().configured) {
          const summarized = await this.schedulingSkill.summarizeExecutionOutcome({ ...exec, steps }, wi);
          resultSummary = summarized.resultSummary;
          deliverableArtifacts = summarized.deliverableArtifacts;
        } else {
          resultSummary = `全部 ${steps.length} 个执行步骤已完成（注：服务端未配置大模型密钥，此为基于执行步骤日志的客观汇总）。`;
          deliverableArtifacts = steps.map((s, idx) => ({
            id: `art-${exec.id}-${idx + 1}`,
            title: `${s.title} - 执行记录`,
            format: 'JSON / Log',
            summary: s.outputSnippet || s.logDetail,
          }));
        }
      } catch (err) {
        resultSummary = `全部 ${steps.length} 个执行步骤已完成；LLM 摘要生成失败（${(err as Error).message}），已附原始步骤证据供人工验收。`;
      }

      const evId = `EV-${Date.now().toString().slice(-5)}`;
      const ev: Evidence = {
        id: evId,
        type: '执行产物',
        title: `${agent?.name || 'Agent'} 执行交付产物：${wi.title}`,
        summary: resultSummary || `完成 ${steps.length} 步执行并提交验收`,
        sourceSystem: 'HAFlow Agent',
        sourceExternalId: exec.id,
        createdAt: ts,
        createdBy: agent?.name || 'Agent',
        relatedWorkItemId: wi.id,
        relatedProjectId: wi.projectId || undefined,
      };
      this.db.upsertEvidence(ev);

      const approval: Approval = {
        id: `APR-${Date.now().toString().slice(-5)}`,
        targetType: 'work_acceptance',
        targetId: wi.id,
        title: `验收终审：${wi.title}`,
        requesterType: 'agent',
        requesterId: exec.agentId,
        approverId: wi.ownerId,
        status: '待审批',
        createdAt: ts,
      };
      this.db.upsertApproval(approval);

      this.db.upsertWorkItem({
        ...wi,
        status: '待验收',
        subtasks: wi.subtasks.map((st) => (st.assigneeType === 'agent' ? { ...st, done: true, status: '已完成' } : st)),
        evidenceIds: [...wi.evidenceIds, evId],
        lastUpdatedAt: ts,
      });

      if (agent) {
        this.db.upsertAgent({
          ...agent,
          status: '空闲',
          currentWorkItemId: null,
          successCount: agent.successCount + 1,
          lastExecutedAt: ts,
        });
      }
    }

    const updated: Execution = {
      ...exec,
      status: allDone ? '待验收' : '执行中',
      progressPercent,
      currentStepTitle: allDone ? '全部步骤已完成，等待人工验收' : activeStep?.title || exec.currentStepTitle,
      completedAt: allDone ? ts : undefined,
      steps,
      resultSummary,
      deliverableArtifacts,
    };
    this.db.upsertExecution(updated);

    this.security.recordAudit({
      actorType: 'agent',
      actorId: exec.agentId,
      actorName: `${agent?.name || 'Agent'} (操作触发:${actorName})`,
      category: 'Agent执行',
      entityType: 'Execution',
      entityId: exec.id,
      action: allDone ? '执行完成并提交验收' : '推进执行步骤',
      result: '成功',
      detail: allDone
        ? `任务 ${wi.id} 全部 ${steps.length} 步已完成，状态流转至「待验收」。`
        : `执行进度更新至 ${progressPercent}%，当前步骤：${updated.currentStepTitle}。`,
    });

    return updated;
  }

  public failExecutionStep(executionId: string, reason: string, actorId: string, actorName: string): Execution {
    const exec = this.db.getExecutions().find((e) => e.id === executionId);
    if (!exec) throw new Error(`未找到执行实例 ${executionId}`);
    const wi = this.db.getWorkItems().find((w) => w.id === exec.workItemId);
    const ts = nowTimestamp();

    const steps = exec.steps.map((s) =>
      s.status === '执行中' ? { ...s, status: '失败' as const, timestamp: ts, logDetail: `${s.logDetail}｜异常：${reason}` } : s
    );
    const updated: Execution = {
      ...exec,
      status: '失败',
      failureReason: reason,
      currentStepTitle: `执行异常中断：${reason}`,
      steps,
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
      detail: `执行 ${exec.id} 发生异常：${reason}，已将任务 ${exec.workItemId} 置为阻塞并等待重规划或人工接管。`,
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
    const doneSteps = exec.steps.filter((s) => s.status === '已完成');
    const newSteps: ExecutionStep[] = replan.planNodes.map((n, idx) => ({
      id: `${exec.id}-R${(exec.replanCount || 0) + 1}-${idx + 1}`,
      executionId: exec.id,
      stepOrder: doneSteps.length + idx + 1,
      title: `[重规划] ${n.title}`,
      executionMode: n.executionMode,
      conditionExpr: n.conditionExpr,
      dependsOnStepIds: n.prerequisites,
      status: idx === 0 ? '执行中' : '待执行',
      timestamp: idx === 0 ? ts : '-',
      durationMs: 0,
      logDetail: `恢复目标：${n.objective}｜预期产出：${n.expectedOutputs}`,
      isHighRisk: n.isHighRisk,
    }));

    const combinedSteps = [...doneSteps, ...newSteps];
    const updated: Execution = {
      ...exec,
      status: '执行中',
      planSummary: `[动态重规划 v${(exec.replanCount || 0) + 1}] ${replan.planSummary}`,
      planNodes: replan.planNodes,
      failureReason: undefined,
      replanCount: (exec.replanCount || 0) + 1,
      retryCount: exec.retryCount + 1,
      progressPercent: Math.round((doneSteps.length / Math.max(combinedSteps.length, 1)) * 100),
      currentStepTitle: newSteps[0]?.title || exec.currentStepTitle,
      steps: combinedSteps,
      humanInterventions: [
        ...exec.humanInterventions,
        {
          id: `hi-${Date.now()}`,
          timestamp: ts,
          userId: actorId,
          action: '触发 AI 失败动态重规划',
          note: `基于 ${replan.modelUsed} 生成 ${newSteps.length} 步新路径并恢复执行。`,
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
