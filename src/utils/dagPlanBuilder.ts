import type { DynamicPlanDraft } from '../store/useAppStore';
import type { ExecutionPlanNode, Priority, Project, SevenElementsDraft, User, WorkItem } from '../types/domain';
import { addDaysStr, getTodayStr } from './metrics';

export interface DagToolOption {
  name: string;
  label: string;
  riskLevel: 'standard' | 'high';
  requiresExternalConnector: boolean;
}

export const WHITELISTED_DAG_TOOLS: DagToolOption[] = [
  {
    name: 'db.workitem.inspect',
    label: '工作事项数据库核查器（内置 SQLite）',
    riskLevel: 'standard',
    requiresExternalConnector: false,
  },
  {
    name: 'db.dependency.audit',
    label: '前置依赖与风险图谱审计器（内置 SQLite）',
    riskLevel: 'standard',
    requiresExternalConnector: false,
  },
  {
    name: 'db.signal.correlate',
    label: '多源信号关联检索器（内置 SQLite）',
    riskLevel: 'standard',
    requiresExternalConnector: false,
  },
  {
    name: 'db.workitem.update_subtask',
    label: '子任务状态落库更新器（内置 SQLite）',
    riskLevel: 'standard',
    requiresExternalConnector: false,
  },
  {
    name: 'db.deliverable.generate',
    label: '交付物证据归档生成器（内置 SQLite）',
    riskLevel: 'standard',
    requiresExternalConnector: false,
  },
  {
    name: 'connector.writeback',
    label: '外部系统状态回写器（高风险 · 需外部凭据）',
    riskLevel: 'high',
    requiresExternalConnector: true,
  },
  {
    name: 'connector.notify',
    label: '外部消息通知发送器（高风险 · 需外部凭据）',
    riskLevel: 'high',
    requiresExternalConnector: true,
  },
];

/**
 * Constructs an editable, DAG-valid execution plan backed strictly by registered
 * built-in SQLite tool adapters so users can run a full end-to-end Agent execution
 * loop even when no external LLM API key is configured.
 */
export function buildStandardManualDagPlan(workItem: WorkItem, agentId: string): DynamicPlanDraft {
  const start = workItem.startDate || getTodayStr();
  const due = workItem.dueDate || addDaysStr(3);
  const targetAgent = agentId || 'agt-exec';

  const planNodes: ExecutionPlanNode[] = [
    {
      id: 'N1',
      title: `核查「${workItem.title.slice(0, 18)}」基线上下文与七要素`,
      objective: '读取数据库中的任务目标、责任人、子任务与已有证据基线',
      inputs: `工作事项 ${workItem.id}`,
      expectedOutputs: '任务基线核查记录与结构化证据',
      assigneeType: 'agent',
      assigneeId: targetAgent,
      startDate: start,
      dueDate: due,
      prerequisites: [],
      acceptanceCriteria: '成功核查任务记录并归档基线证据',
      executionMode: 'serial',
      toolName: 'db.workitem.inspect',
    },
    {
      id: 'N2',
      title: '并行审计上下游阻塞依赖与活跃风险',
      objective: '检索任务依赖图谱与关联风控告警，确认是否存在前置阻塞',
      inputs: 'N1 基线核查结果',
      expectedOutputs: '依赖图谱与风险审计证据',
      assigneeType: 'agent',
      assigneeId: targetAgent,
      startDate: start,
      dueDate: due,
      prerequisites: ['N1'],
      acceptanceCriteria: '完成上下游依赖及活跃风险核验',
      executionMode: 'parallel',
      toolName: 'db.dependency.audit',
    },
    {
      id: 'N3',
      title: '并行关联多源收件箱信号与原始外部单号',
      objective: '聚合任务及项目关联的会议纪要/工单信号，建立完整溯源链',
      inputs: 'N1 基线核查结果',
      expectedOutputs: '多源信号溯源清单证据',
      assigneeType: 'agent',
      assigneeId: targetAgent,
      startDate: start,
      dueDate: due,
      prerequisites: ['N1'],
      acceptanceCriteria: '完成多源信号归集并留痕',
      executionMode: 'parallel',
      toolName: 'db.signal.correlate',
    },
    {
      id: 'N4',
      title: '汇总执行证据并生成可验收交付包',
      objective: '汇集全部真实步骤产物与验收标准，提请人工终审验收',
      inputs: 'N2 依赖审计证据、N3 信号溯源证据',
      expectedOutputs: '可审计交付物归档清单',
      assigneeType: 'agent',
      assigneeId: targetAgent,
      startDate: start,
      dueDate: due,
      prerequisites: ['N2', 'N3'],
      acceptanceCriteria: workItem.acceptanceCriteria || '完成交付包归档并转入待验收',
      executionMode: 'serial',
      toolName: 'db.deliverable.generate',
    },
  ];

  return {
    planSummary: `人工编排标准白名单 DAG 计划（含 1 个起始核查节点 + 2 个并行审计/关联节点 + 1 个汇总交付节点），全部绑定服务端内置 SQLite 安全工具适配器。`,
    planNodes,
    proposedSubtasks: planNodes.map((n) => n.title),
    modelUsed: 'manual-dag-builder (内置白名单工具)',
  };
}

export function createManualDagNode(
  nextIndex: number,
  workItem: WorkItem,
  agentId: string,
  prevNodeId?: string
): ExecutionPlanNode {
  const start = workItem.startDate || getTodayStr();
  const due = workItem.dueDate || addDaysStr(3);
  return {
    id: `N${nextIndex}`,
    title: `自定义执行步骤 #${nextIndex}`,
    objective: `推进 ${workItem.id} 阶段性交付`,
    inputs: prevNodeId ? `前置节点 ${prevNodeId} 输出` : `任务 ${workItem.id} 上下文`,
    expectedOutputs: '真实工具调用输出与归档证据',
    assigneeType: 'agent',
    assigneeId: agentId || 'agt-exec',
    startDate: start,
    dueDate: due,
    prerequisites: prevNodeId ? [prevNodeId] : [],
    acceptanceCriteria: '工具执行成功并写入证据链',
    executionMode: 'serial',
    toolName: 'db.workitem.update_subtask',
  };
}

/**
 * Deterministic client-side helper to split numbered meeting action items into
 * editable 7-element drafts when LLM_API_KEY is not configured.
 * Strictly follows RULES.md: NEVER fabricates unmentioned owner, dates, priority, or project.
 */
export function extractDraftsByLocalRules(
  rawContent: string,
  fallbackTitle: string,
  users: User[],
  projects: Project[]
): SevenElementsDraft[] {
  const lines = rawContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Match numbered action items like "1. ..." or "1、" or speaker action lines
  const candidateLines: string[] = [];
  for (const line of lines) {
    if (/^\d+[.、)）]\s*/.test(line)) {
      candidateLines.push(line.replace(/^\d+[.、)）]\s*/, '').trim());
    } else if (/^\[?\d{2}:\d{2}\]?\s*[^：:]+[：:]/.test(line) && /(负责|完成|牵头|梳理|改造|验收|处理)/.test(line)) {
      candidateLines.push(line.replace(/^\[?\d{2}:\d{2}\]?\s*/, '').trim());
    }
  }

  const segments = candidateLines.length > 0 ? candidateLines : [rawContent.trim() || fallbackTitle];

  return segments.slice(0, 15).map((seg, idx) => {
    const matchedUser = users.find((u) => seg.includes(u.name));
    const matchedProject = projects.find(
      (p) => seg.toUpperCase().includes(p.code.toUpperCase()) || seg.includes(p.id) || seg.includes(p.name)
    );
    const priorityMatch = seg.match(/\b(P[0-3])\b/i);
    const explicitStartMatch = seg.match(/(?:开始时间|起始日期|自)\s*[：:为]?\s*(20\d{2}-\d{2}-\d{2})/);
    const explicitDueMatch = seg.match(/(?:截止时间|截止日期|于|在)\s*[：:为]?\s*(20\d{2}-\d{2}-\d{2})\s*(?:前|截止|完成)?/);
    const dateMatches = (seg.match(/\b20\d{2}-\d{2}-\d{2}\b/g) || []).slice().sort();
    const startDate =
      explicitStartMatch?.[1] || (dateMatches.length >= 2 ? dateMatches[0] : '') || '';
    const dueDate =
      explicitDueMatch?.[1] && explicitDueMatch[1] !== startDate
        ? explicitDueMatch[1]
        : (dateMatches.length >= 2 ? dateMatches[dateMatches.length - 1] : dateMatches[0]) || '';

    const criteriaMatch = seg.match(/(?:交付标准|验收标准)(?:为|就定为|是|：|:)\s*([^，。；;\n]+)/);
    const acceptanceCriteria = criteriaMatch ? criteriaMatch[1].trim() : '';

    const cleanTitle =
      seg.length > 36 ? `${seg.slice(0, 36).replace(/[，。；;：:]+$/, '')}` : seg || `${fallbackTitle} #${idx + 1}`;
    const priority = (priorityMatch ? priorityMatch[1].toUpperCase() : '') as Priority;
    const ownerId = matchedUser?.id || '';
    const projectId = matchedProject?.id || null;

    const missingFields: string[] = [];
    if (!seg.trim()) missingFields.push('目标');
    if (!ownerId) missingFields.push('责任人');
    if (!startDate) missingFields.push('开始时间');
    if (!dueDate) missingFields.push('截止时间');
    if (!priority) missingFields.push('优先级');
    if (!acceptanceCriteria) missingFields.push('交付标准');
    if (!projectId) missingFields.push('关联项目');

    return {
      title: cleanTitle,
      objective: seg,
      ownerId,
      assigneeType: 'human',
      assigneeId: ownerId,
      startDate,
      dueDate,
      priority,
      acceptanceCriteria,
      projectId,
      sourceExcerpt: seg.slice(0, 120),
      missingFields,
    };
  });
}
