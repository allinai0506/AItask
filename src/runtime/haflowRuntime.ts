import { Agent, Execution, ExecutionStep, SevenElementsDraft, Signal, WorkItem } from '../types/domain';

export interface HAFlowRuntimeAdapter {
  analyzeSignal(signal: Signal): {
    intent: string;
    confidence: number;
    reasoning: string;
    suggestedAction: Signal['aiSuggestedAction'];
    draft: SevenElementsDraft;
  };
  generateExecutionPlan(workItem: WorkItem, agent: Agent): {
    planSummary: string;
    proposedSubtasks: string[];
    highRiskWarning?: string;
    steps: Omit<ExecutionStep, 'executionId'>[];
    deliverablePreview: { title: string; format: string; summary: string }[];
  };
}

export const simulatedHAFlowRuntime: HAFlowRuntimeAdapter = {
  analyzeSignal(signal: Signal) {
    const lower = `${signal.title} ${signal.rawContent}`;
    const isFinance = lower.includes('对账') || lower.includes('发票') || lower.includes('回款');
    const isDev = lower.includes('接口') || lower.includes('API') || lower.includes('PR') || lower.includes('超时') || lower.includes('日志');

    const ownerId = isDev ? 'usr-chen' : isFinance ? 'usr-wu' : 'usr-lin';
    const assigneeId = isDev ? 'agt-exec' : 'usr-lin';
    const assigneeType = isDev ? 'agent' : 'human';

    return {
      intent: isDev
        ? '系统能力补齐与合规/接口排查诉求'
        : isFinance
          ? '财务对账与客户账期协同诉求'
          : '业务需求澄清与跨部门协同任务',
      confidence: 0.89,
      reasoning: `基于来源 [${signal.sourceSystem} · ${signal.sourceExternalId}] 的上下文语义分析，已识别明确业务诉求与责任归属部门，建议核验交付标准与截止日期后转化为正式 WorkItem。`,
      suggestedAction: '创建新任务',
      draft: {
        title: signal.title.replace(/^\[.*?\]\s*/, '').slice(0, 42),
        objective: `解决「${signal.title}」中提出的核心业务问题，并输出可验证的交付结果。`,
        ownerId,
        assigneeType,
        assigneeId,
        dueDate: '2026-12-01',
        priority: lower.includes('紧急') || lower.includes('超时') || lower.includes('阻塞') ? 'P0' : 'P1',
        acceptanceCriteria: '',
        missingFields: ['交付标准'],
      },
    };
  },

  generateExecutionPlan(workItem: WorkItem, agent: Agent) {
    const planSummary = `${agent.name}（${agent.role}）将围绕目标「${workItem.objective}」，拉取原始来源 ${workItem.sourceSystem} (${workItem.sourceExternalId}) 上下文，执行结构化拆解、自动化校验并生成可验收交付物。`;

    const proposedSubtasks = [
      `拉取并核验 ${workItem.sourceSystem} 原始上下文与关联业务单据`,
      `对照交付标准执行自动化分析与异常项比对`,
      `生成结构化交付报告并附可追溯证据链`,
    ];

    const isHighRisk =
      workItem.priority === 'P0' ||
      workItem.sourceSystem === 'ERP' ||
      workItem.title.includes('ERP') ||
      workItem.title.includes('合同') ||
      workItem.title.includes('权限');

    const highRiskWarning = isHighRisk
      ? '该执行计划涉及核心业务系统（ERP/财务/P0级事项）数据校验与变更建议。依据企业授权策略，Agent 仅执行只读采集与方案生成，任何写回操作须人工确认审批。'
      : undefined;

    const now = Date.now();
    const steps: Omit<ExecutionStep, 'executionId'>[] = [
      {
        id: `stp-${now}-1`,
        stepOrder: 1,
        title: '上下文采集与来源追溯',
        status: '待执行',
        timestamp: '',
        durationMs: 920,
        logDetail: `已连接来源索引 ${workItem.sourceSystem} (${workItem.sourceExternalId})，读取关联单据与历史评论共 6 条。`,
        outputSnippet: `来源校验通过 · 业务主键 ${workItem.sourceExternalId} · 关联负责人已确认`,
      },
      {
        id: `stp-${now}-2`,
        stepOrder: 2,
        title: '任务语义拆解与依赖检查',
        status: '待执行',
        timestamp: '',
        durationMs: 1340,
        logDetail: `对照任务七要素拆解出 ${proposedSubtasks.length} 个执行子步骤，检查前置依赖与交付条件。`,
        outputSnippet: `前置依赖与交付标准核验完毕 · 置信度 93%`,
      },
      {
        id: `stp-${now}-3`,
        stepOrder: 3,
        title: '规则引擎执行与数据比对',
        status: '待执行',
        timestamp: '',
        durationMs: 1850,
        logDetail: `执行自动化比对脚本与跨系统一致性检测，定位 3 处关键差异项并生成修复建议清单。`,
        outputSnippet: `扫描记录 428 条 · 发现异常 3 处 · 覆盖率 100%`,
        isHighRisk,
      },
      {
        id: `stp-${now}-4`,
        stepOrder: 4,
        title: '交付物封装与证据归档',
        status: '待执行',
        timestamp: '',
        durationMs: 780,
        logDetail: `已按交付标准封装结构化报告与明细表格，挂接至 WorkItem 证据链并提交待人工验收。`,
        outputSnippet: `交付物 2 份已生成 · 状态流转至「待验收」`,
      },
    ];

    const deliverablePreview = [
      {
        title: `${workItem.id}_执行分析与交付报告.md`,
        format: 'Markdown / 结构化摘要',
        summary: `完整覆盖「${workItem.title}」的核验结论、异常定位、处置建议与回溯证据。`,
      },
      {
        title: `${workItem.id}_跨系统比对明细表.csv`,
        format: 'CSV 数据附件',
        summary: `保留原始来源业务 ID（${workItem.sourceExternalId}）与逐项比对状态，供人工验收复核。`,
      },
    ];

    return {
      planSummary,
      proposedSubtasks,
      highRiskWarning,
      steps,
      deliverablePreview,
    };
  },
};

export function createExecutionFromPlan(
  workItem: WorkItem,
  agent: Agent,
  plan: ReturnType<HAFlowRuntimeAdapter['generateExecutionPlan']>,
  approvedBy: string
): Execution {
  const execId = `EXEC-${Math.floor(4000 + Math.random() * 5000)}`;
  const nowStr = new Date().toISOString().slice(0, 16).replace('T', ' ');
  return {
    id: execId,
    workItemId: workItem.id,
    agentId: agent.id,
    status: '执行中',
    planSummary: plan.planSummary,
    proposedSubtasks: plan.proposedSubtasks,
    highRiskWarning: plan.highRiskWarning,
    approvedBy,
    approvedAt: nowStr,
    startedAt: nowStr,
    progressPercent: 10,
    currentStepTitle: plan.steps[0]?.title || '初始化执行环境',
    steps: plan.steps.map((s) => ({ ...s, executionId: execId })),
    deliverableArtifacts: plan.deliverablePreview.map((d, idx) => ({
      id: `art-${execId}-${idx + 1}`,
      ...d,
    })),
    retryCount: 0,
    humanInterventions: [],
  };
}
