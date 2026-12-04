import { Schema, Type } from '@google/genai';
import { Execution, ExecutionPlanNode, WorkItem } from '../../src/types/domain';
import { isForbiddenArbitraryCommandTool } from '../agents/toolExecutor';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
import { recommendAssignees } from './assigneeMatcher';
import { validateSevenElements } from './sevenElements';

const DEFAULT_WHITELIST_TOOLS_PROMPT = [
  'db.workitem.inspect (读取并核查任务基线、项目与子任务状态)',
  'db.dependency.audit (审计任务上下游前置依赖与关联风险告警)',
  'db.signal.correlate (检索关联的多源原始信号与外部追踪号)',
  'db.workitem.update_subtask (将子任务执行进度真实落库 SQLite)',
  'db.deliverable.generate (汇总真实步骤输出与证据生成可验收交付物)',
  'connector.writeback (高风险：调用真实外部连接器回写状态，需审批且外部凭据就绪)',
  'connector.notify (高风险：调用真实外部通知连接器发送消息，需审批且外部凭据就绪)',
];

function inferSafeInternalTool(node: ExecutionPlanNode, idx: number, total: number): string {
  const text = `${node.title} ${node.objective} ${node.expectedOutputs}`.toLowerCase();
  if (idx === total - 1 || /验收|归档|交付|报告|汇总|打包/.test(text)) return 'db.deliverable.generate';
  if (/依赖|阻塞|风险|图谱|前置/.test(text)) return 'db.dependency.audit';
  if (/信号|日志|样例|来源|邮件|钉钉|飞书|采集|拉取/.test(text)) return 'db.signal.correlate';
  if (/更新|落库|核对|确认|签字|子任务|压测|重构|执行|复核/.test(text) && idx > 0) return 'db.workitem.update_subtask';
  return 'db.workitem.inspect';
}

export interface DynamicPlanOutput {
  planSummary: string;
  highRiskWarning?: string;
  planNodes: ExecutionPlanNode[];
  proposedSubtasks: string[];
  modelUsed: string;
}

const PLAN_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    planSummary: { type: Type.STRING },
    highRiskWarning: { type: Type.STRING, nullable: true },
    nodes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING }, title: { type: Type.STRING }, objective: { type: Type.STRING },
          inputs: { type: Type.STRING }, expectedOutputs: { type: Type.STRING },
          assigneeType: { type: Type.STRING, description: 'human 或 agent' }, assigneeId: { type: Type.STRING },
          startDate: { type: Type.STRING, description: 'YYYY-MM-DD' }, dueDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
          prerequisites: { type: Type.ARRAY, items: { type: Type.STRING } }, acceptanceCriteria: { type: Type.STRING },
          executionMode: { type: Type.STRING, description: 'serial | parallel | conditional' },
          conditionExpr: { type: Type.STRING, nullable: true }, isHighRisk: { type: Type.BOOLEAN },
          requiresApproval: { type: Type.BOOLEAN, nullable: true },
          toolName: { type: Type.STRING, nullable: true, description: '必须从服务端白名单工具适配器中选择，禁止填写 shell/bash/cmd/exec 等任意命令工具' },
          timeoutMs: { type: Type.NUMBER, nullable: true },
        },
        required: ['id', 'title', 'objective', 'inputs', 'expectedOutputs', 'assigneeType', 'assigneeId', 'startDate', 'dueDate', 'prerequisites', 'acceptanceCriteria', 'executionMode'],
      },
    },
  },
  required: ['planSummary', 'nodes'],
};

interface RawLLMPlan {
  planSummary: string;
  highRiskWarning?: string | null;
  nodes: ExecutionPlanNode[];
}

const SUMMARY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    resultSummary: { type: Type.STRING },
    deliverableArtifacts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: { title: { type: Type.STRING }, format: { type: Type.STRING }, summary: { type: Type.STRING } },
        required: ['title', 'format', 'summary'],
      },
    },
  },
  required: ['resultSummary', 'deliverableArtifacts'],
};

export class TaskSchedulingSkill {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly security: SecurityService
  ) {}

  private assertSevenElements(wi: WorkItem, prefix: string) {
    const check = validateSevenElements(
      { objective: wi.objective, ownerId: wi.ownerId, startDate: wi.startDate, dueDate: wi.dueDate, priority: wi.priority, acceptanceCriteria: wi.acceptanceCriteria, projectId: wi.projectId },
      { users: this.db.getUsers(), projects: this.db.getProjects() }
    );
    if (!check.valid) {
      throw new Error(
        `${prefix}：缺失[${check.missingFields.join('、') || '无'}]，不确定[${check.uncertainFields.join('、') || '无'}]，校验错误[${check.validationErrors.join('；') || '无'}]`
      );
    }
  }

  private normalizePlanNodes(
    rawNodes: ExecutionPlanNode[],
    wi: WorkItem,
    opts: { prefix: string; fallbackHumanId: string; enforceDueGeStart?: boolean; extraInput?: Record<string, unknown> }
  ): ExecutionPlanNode[] {
    const validUserIds = new Set(this.db.getUsers().map((u) => u.id));
    const validAgentIds = new Set(this.db.getAgents().map((a) => a.id));
    return rawNodes.map((n, idx) => {
      const aType: 'human' | 'agent' = n.assigneeType === 'agent' ? 'agent' : 'human';
      let aId = n.assigneeId;
      if (aType === 'agent' && !validAgentIds.has(aId)) aId = 'agt-exec';
      if (aType === 'human' && !validUserIds.has(aId)) aId = opts.fallbackHumanId;

      const sDate = /^\d{4}-\d{2}-\d{2}$/.test(n.startDate) ? n.startDate : wi.startDate;
      const dDate = /^\d{4}-\d{2}-\d{2}$/.test(n.dueDate) && (!opts.enforceDueGeStart || n.dueDate >= sDate) ? n.dueDate : wi.dueDate;
      const rawTool = typeof n.toolName === 'string' ? n.toolName.trim() : '';
      const resolvedTool = rawTool
        ? (isForbiddenArbitraryCommandTool(rawTool) ? rawTool : rawTool)
        : inferSafeInternalTool(n, idx, rawNodes.length);
      const isHighRisk = Boolean(n.isHighRisk) || resolvedTool === 'connector.writeback' || resolvedTool === 'connector.notify';

      return {
        id: n.id || `${opts.prefix}-${idx + 1}`,
        title: n.title, objective: n.objective, inputs: n.inputs, expectedOutputs: n.expectedOutputs,
        assigneeType: aType, assigneeId: aId, startDate: sDate, dueDate: dDate,
        prerequisites: Array.isArray(n.prerequisites) ? n.prerequisites : [],
        acceptanceCriteria: n.acceptanceCriteria,
        executionMode: n.executionMode === 'parallel' || n.executionMode === 'conditional' ? n.executionMode : 'serial',
        conditionExpr: n.conditionExpr || undefined,
        isHighRisk,
        requiresApproval: Boolean(n.requiresApproval ?? isHighRisk),
        toolName: resolvedTool,
        toolInput: {
          workItemId: wi.id, projectId: wi.projectId ?? null, ...(opts.extraInput || {}),
          objective: n.objective, expectedOutputs: n.expectedOutputs,
          ...(n.toolInput && typeof n.toolInput === 'object' ? n.toolInput : {}),
        },
        timeoutMs: typeof n.timeoutMs === 'number' && Number.isFinite(n.timeoutMs) ? Math.min(60_000, Math.max(500, n.timeoutMs)) : 15_000,
      };
    });
  }

  public async generateDynamicPlan(workItemId: string, _actorId: string, actorName: string): Promise<DynamicPlanOutput> {
    const workItems = this.db.getWorkItems();
    const wi = workItems.find((w) => w.id === workItemId);
    if (!wi) throw new Error(`未找到工作事项 ${workItemId}`);
    this.assertSevenElements(wi, '任务七要素不完整，拒绝拆解与正式调度');

    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const departments = this.db.getDepartments();
    const agents = this.db.getAgents();

    const recommendations = recommendAssignees({
      title: wi.title, objective: wi.objective, requiredSkills: wi.requiredSkills,
      departmentId: wi.departmentId, projectId: wi.projectId, estimatedEffortPoints: wi.effortPoints,
      users, departments, projects, workItems,
    });

    const candidateList = recommendations.candidates
      .map((c) => `${c.userId}:${c.userName}(${c.title}, 综合分:${c.totalScore}, 负载:${c.currentLoadPercent}%, 技能:${c.matchedSkills.join('/') || '通用'})`)
      .join('\n');
    const agentList = agents.filter((a) => a.tier === 'specialist').map((a) => `${a.id}:${a.name}(${a.role}, 能力:${a.capabilities.join('/')})`).join('\n');

    const llmRes = await this.llm.generateJson<RawLLMPlan>({
      systemInstruction: `你是企业级任务中枢 HAFlow 的「任务调度推进 Skill Agent」。
请针对给定工作事项，动态生成高质量、可执行的多步骤 DAG 拆解计划（3~5 个子任务节点）。
要求：
1. 必须按实际业务依赖合理编排 executionMode：支持 serial（串行）、parallel（并行，相同前置可同时推进）、conditional（条件分支，填写 conditionExpr）。
2. 每个节点必须完整包含：id(如 STEP-1)、title、objective、inputs、expectedOutputs、assigneeType(human/agent)、assigneeId(仅能从下方提供的候选人ID或Agent ID中选择)、startDate、dueDate（必须落在主任务 ${wi.startDate} ~ ${wi.dueDate} 区间内，且 startDate <= dueDate）、prerequisites(依赖节点id数组)、acceptanceCriteria、isHighRisk、requiresApproval、toolName、timeoutMs。
3. toolName 必须从以下明确授权的服务端白名单工具适配器中选择（严禁使用 shell/bash/cmd/exec/eval 等无约束命令）：
${DEFAULT_WHITELIST_TOOLS_PROMPT.map((t) => `   - ${t}`).join('\n')}
4. 严禁套用空泛模板，所有节点目标、输入、预期产出和验收标准必须紧扣该任务的真实业务上下文。`,
      userPrompt: `【主工作事项】\nID: ${wi.id}\n标题: ${wi.title}\n目标: ${wi.objective}\n描述: ${wi.description}\n优先级: ${wi.priority}\n起止日期: ${wi.startDate} 至 ${wi.dueDate}（今天 ${todayIso()}）\n交付标准: ${wi.acceptanceCriteria}\n所需技能: ${(wi.requiredSkills || []).join('、') || '按上下文判断'}\n\n【算法推荐候选人类成员】\n${candidateList}\n\n【可用专业执行 Agent】\n${agentList}`,
      responseSchema: PLAN_SCHEMA,
    });

    const planNodes = this.normalizePlanNodes(llmRes.data.nodes || [], wi, {
      prefix: 'STEP', fallbackHumanId: recommendations.recommendedUserId || wi.ownerId, enforceDueGeStart: true,
    });

    const skillAgent = agents.find((a) => a.id === 'agt-skill-schedule');
    if (skillAgent) {
      this.db.upsertAgent({ ...skillAgent, totalExecutions: skillAgent.totalExecutions + 1, successCount: skillAgent.successCount + 1, lastExecutedAt: nowTimestamp() });
    }

    this.security.recordAudit({
      actorType: 'agent', actorId: 'agt-skill-schedule', actorName: `FlowPilot 调度 Skill (触发人:${actorName})`,
      category: '任务拆解', entityType: 'WorkItem', entityId: wi.id, action: 'AI 动态 DAG 任务拆解', result: '成功',
      detail: `基于 ${llmRes.model} 为 ${wi.id} 生成 ${planNodes.length} 个动态子任务节点（含串行/并行/条件分支编排）。`,
    });

    return { planSummary: llmRes.data.planSummary, highRiskWarning: llmRes.data.highRiskWarning || undefined, planNodes, proposedSubtasks: planNodes.map((n) => n.title), modelUsed: llmRes.model };
  }

  public async replanAfterFailure(execution: Execution, workItem: WorkItem, failureContext: string, actorName: string): Promise<DynamicPlanOutput> {
    this.assertSevenElements(workItem, `任务 ${workItem.id} 七要素不完整，拒绝重规划并进入执行`);

    const users = this.db.getUsers();
    const agents = this.db.getAgents();
    const failedStepsSummary = execution.steps
      .filter((s) => s.status === '失败' || s.status === '等待执行器')
      .map((s) => `${s.planNodeId || s.id}:${s.title}(工具:${s.toolName || '未绑定'}, 错误码:${s.errorCode || '无'}, 详情:${s.errorMessage || s.logDetail})`)
      .join('；');
    const blockedStepsSummary = execution.steps
      .filter((s) => s.status === '已阻断')
      .map((s) => `${s.planNodeId || s.id}:${s.title}(被[${(s.blockedByStepIds || []).join(',')}]阻断)`)
      .join('；');
    const completedStepsSummary = execution.steps
      .filter((s) => s.status === '已完成')
      .map((s) => `${s.planNodeId || s.id}:${s.title}(证据:${s.evidenceId || '无'})`)
      .join('、');

    const llmRes = await this.llm.generateJson<RawLLMPlan>({
      systemInstruction: `你是 HAFlow「任务调度推进 Skill Agent」，负责执行失败或阻塞后的智能重规划。
请分析失败原因、故障工具、被依赖阻断的下游节点和已完成步骤，输出避开故障点或引入回退校验的恢复执行 DAG（2~4 个恢复节点），支持 serial/parallel/conditional。
严禁重复规划已完成步骤；恢复节点的 prerequisites 可引用已完成节点 ID 或前序恢复节点 ID，严禁出现循环依赖。
每个节点的 toolName 必须从白名单工具适配器中选择：
${DEFAULT_WHITELIST_TOOLS_PROMPT.map((t) => `- ${t}`).join('\n')}`,
      userPrompt: `【失败任务】${workItem.id} - ${workItem.title}\n目标：${workItem.objective}\n起止日期：${workItem.startDate} ~ ${workItem.dueDate}\n原计划摘要：${execution.planSummary}\n失败步骤与原因：${failureContext}${failedStepsSummary ? `\n结构化故障节点：${failedStepsSummary}` : ''}${blockedStepsSummary ? `\n因前置失败被阻断的下游节点：${blockedStepsSummary}` : ''}\n已完成步骤（保留不重复执行）：${completedStepsSummary || '无'}\n可用成员ID：${users.map((u) => `${u.id}(${u.name})`).join(', ')}\n可用Agent：${agents.filter((a) => a.tier === 'specialist').map((a) => `${a.id}(${a.name})`).join(', ')}`,
      responseSchema: PLAN_SCHEMA,
    });

    const planNodes = this.normalizePlanNodes(llmRes.data.nodes || [], workItem, {
      prefix: 'REPLAN', fallbackHumanId: workItem.ownerId, extraInput: { replanFor: failureContext },
    });

    this.security.recordAudit({
      actorType: 'agent', actorId: 'agt-skill-schedule', actorName: `FlowPilot 重规划 (触发人:${actorName})`,
      category: '任务拆解', entityType: 'Execution', entityId: execution.id, action: '执行失败动态重规划', result: '成功',
      detail: `针对失败原因「${failureContext}」，由 ${llmRes.model} 生成 ${planNodes.length} 步恢复计划。`,
    });

    return { planSummary: llmRes.data.planSummary, highRiskWarning: llmRes.data.highRiskWarning || undefined, planNodes, proposedSubtasks: planNodes.map((n) => n.title), modelUsed: llmRes.model };
  }

  public async summarizeExecutionOutcome(execution: Execution, workItem: WorkItem): Promise<{
    resultSummary: string;
    deliverableArtifacts: { id: string; title: string; format: string; summary: string }[];
  }> {
    const llmRes = await this.llm.generateJson<{
      resultSummary: string;
      deliverableArtifacts: { title: string; format: string; summary: string }[];
    }>({
      systemInstruction: '你是 HAFlow 验收 Agent，请根据已完成的工作事项与实际执行步骤日志，生成客观、可审计的执行结果总结及结构化交付物清单（供人类验收）。',
      userPrompt: `任务：${workItem.id} ${workItem.title}\n目标：${workItem.objective}\n交付标准：${workItem.acceptanceCriteria}\n执行步骤记录：\n${execution.steps.map((s) => `- [${s.status}] ${s.title}: ${s.logDetail} ${s.outputSnippet || ''}`).join('\n')}`,
      responseSchema: SUMMARY_SCHEMA,
    });

    return {
      resultSummary: `${llmRes.data.resultSummary}（由 ${llmRes.model} 汇总生成）`,
      deliverableArtifacts: (llmRes.data.deliverableArtifacts || []).map((a, idx) => ({
        id: `art-${execution.id}-${idx + 1}`, title: a.title, format: a.format, summary: a.summary,
      })),
    };
  }
}
