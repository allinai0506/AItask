import { Type, Schema } from '@google/genai';
import {
  Priority,
  Project,
  SevenElementsDraft,
  Signal,
  SourceSystem,
  User,
  WorkItem,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
import { normalizeSevenElementsDraft } from './sevenElements';

export interface SignalAnalysisResult {
  intent: string;
  confidence: number;
  reasoning: string;
  suggestedAction: Signal['aiSuggestedAction'];
  duplicateOfSignalId?: string;
  suggestedTargetWorkItemId?: string;
  suggestedTargetProjectId?: string;
  extractedDrafts: SevenElementsDraft[];
  modelUsed: string;
}

const EXTRACTION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    intent: { type: Type.STRING, description: '识别到的核心工作意图摘要' },
    confidence: { type: Type.NUMBER, description: '0 到 1 之间的置信度' },
    reasoning: { type: Type.STRING, description: '判断依据与上下文关联推理说明' },
    suggestedAction: {
      type: Type.STRING,
      description: '必须为以下之一: 创建新任务 | 关联已有任务 | 关联已有项目 | 合并重复信息 | 无需处理 | 转交人工判断',
    },
    duplicateOfSignalId: { type: Type.STRING, nullable: true },
    suggestedTargetWorkItemId: { type: Type.STRING, nullable: true },
    suggestedTargetProjectId: { type: Type.STRING, nullable: true },
    tasks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          objective: { type: Type.STRING },
          ownerId: { type: Type.STRING, description: '仅在文本明确提及责任人并匹配成员列表时填写，否则必须留空字符串 ""，严禁编造' },
          startDate: { type: Type.STRING, description: 'YYYY-MM-DD，仅在文本明确给出或推断出确定开始日时填写，否则留空 ""' },
          dueDate: { type: Type.STRING, description: 'YYYY-MM-DD，仅在文本明确提及截止日期时填写，否则留空 ""，严禁编造' },
          priority: { type: Type.STRING, description: '仅在文本明确体现优先级或紧急程度时填 P0 | P1 | P2 | P3，否则留空 ""，严禁随意默认' },
          acceptanceCriteria: { type: Type.STRING, description: '仅从原文提取明确的交付/验收标准，原文未提及则留空 ""，严禁编造' },
          projectId: { type: Type.STRING, nullable: true, description: '仅在与现有项目列表明确匹配时填项目ID，严禁随意关联默认项目，否则必须为 null' },
          sourceExcerpt: { type: Type.STRING, description: '该条任务对应的会议纪要/原文关键短句摘录（不超过120字），便于人工核对溯源' },
        },
        required: ['title', 'objective', 'ownerId', 'startDate', 'dueDate', 'priority', 'acceptanceCriteria', 'sourceExcerpt'],
      },
    },
  },
  required: ['intent', 'confidence', 'reasoning', 'suggestedAction', 'tasks'],
};

interface RawLLMExtraction {
  intent: string;
  confidence: number;
  reasoning: string;
  suggestedAction: Signal['aiSuggestedAction'];
  duplicateOfSignalId?: string | null;
  suggestedTargetWorkItemId?: string | null;
  suggestedTargetProjectId?: string | null;
  tasks: {
    title: string;
    objective: string;
    ownerId: string;
    startDate: string;
    dueDate: string;
    priority: Priority;
    acceptanceCriteria: string;
    projectId?: string | null;
    sourceExcerpt?: string;
  }[];
}

export class FieldCollectionSkill {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly security: SecurityService
  ) {}

  public ingestSignal(params: {
    sourceSystem: SourceSystem;
    sourceId?: string;
    sourceExternalId?: string;
    title: string;
    rawContent: string;
    actorId: string;
    actorName: string;
    relatedUserIds?: string[];
  }): Signal {
    const ts = nowTimestamp();
    const existingSignals = this.db.getSignals();
    const extId = params.sourceExternalId || `EXT-${Date.now().toString().slice(-6)}`;

    // Exact external-ID idempotent duplicate check
    const exactDup = existingSignals.find(
      (s) => s.sourceSystem === params.sourceSystem && s.sourceExternalId === extId
    );
    if (exactDup) {
      return exactDup;
    }

    const sigId = `SIG-${new Date().getFullYear()}-${String(existingSignals.length + 101).padStart(3, '0')}`;
    const signal: Signal = {
      id: sigId,
      sourceId: params.sourceId || 'src-manual',
      sourceSystem: params.sourceSystem,
      sourceExternalId: extId,
      title: params.title.trim(),
      rawContent: params.rawContent.trim(),
      summary: params.rawContent.trim().slice(0, 120),
      receivedAt: ts,
      relatedUserIds: params.relatedUserIds?.length ? params.relatedUserIds : [params.actorId],
      status: '待 AI 处理',
      aiRecognizedIntent: '待现场信息采集 Skill 解析',
      aiConfidence: 0,
      aiReasoning: '信号已进入统一收件箱，等待现场信息采集 Skill 调用大模型提取多任务与七要素。',
      aiSuggestedAction: '创建新任务',
      processingHistory: [
        {
          id: `ph-${Date.now()}`,
          timestamp: ts,
          actor: params.actorName,
          action: '接入多源工作信号',
          detail: `来源：${params.sourceSystem}（原始编号 ${extId}），保留原始上下文与追溯标识。`,
        },
      ],
    };

    this.db.upsertSignal(signal);
    this.security.recordAudit({
      actorType: 'human',
      actorId: params.actorId,
      actorName: params.actorName,
      category: '系统集成',
      entityType: 'Signal',
      entityId: sigId,
      action: '采集多源工作信号',
      result: '成功',
      detail: `通过 ${params.sourceSystem} 采集信号「${signal.title}」，保留外部 ID ${extId}。`,
      sourceRef: extId,
    });
    return signal;
  }

  public async analyzeSignalWithLLM(signalId: string, actorId: string, actorName: string): Promise<{
    signal: Signal;
    analysis: SignalAnalysisResult;
  }> {
    const signals = this.db.getSignals();
    const signal = signals.find((s) => s.id === signalId);
    if (!signal) {
      throw new Error(`未找到信号 ${signalId}`);
    }

    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const workItems = this.db.getWorkItems();

    const userContext = users
      .map((u) => `${u.id}:${u.name}(${u.title}, 技能:${(u.skills || []).join('/')})`)
      .join('\n');
    const projectContext = projects
      .map((p) => `${p.id}:${p.name}(目标:${p.objective})`)
      .join('\n');
    const recentWorkContext = workItems
      .slice(0, 15)
      .map((w) => `${w.id}:${w.title}[状态:${w.status}, 来源:${w.sourceExternalId}]`)
      .join('\n');
    const recentSignalContext = signals
      .filter((s) => s.id !== signalId)
      .slice(0, 12)
      .map((s) => `${s.id}:${s.title}[来源:${s.sourceSystem}/${s.sourceExternalId}]`)
      .join('\n');

    const systemInstruction = `你是企业级任务中枢 HAFlow 的「现场信息采集 Skill Agent」。
你的职责是严格、如实地解析企业原始工作信息（会议纪要、转写、工单、钉钉/飞书/企微/ERP/OA 消息），并提取其中包含的一个或多个候选任务及严格七要素（目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目）。
【铁律】：
1. 当前服务端日期为 ${todayIso()}。所有相对时间（如“明天”“本周五”“下周三”）可基于当前日期换算为 YYYY-MM-DD；若原文完全未提日期，startDate 或 dueDate 必须留空 ""，绝对禁止静默填充或编造！
2. 若原文未明确提到责任人姓名或角色无法唯一匹配以下成员列表，ownerId 必须留空 ""，绝对禁止随机编造责任人！
3. 若原文未明确给出交付物或验收标准，acceptanceCriteria 必须留空 ""，绝对禁止凭空编造！
4. 若原文未明确提及所属项目且无法从项目列表确凿匹配，projectId 必须为 null，绝对禁止随意关联默认项目！
5. 【一文拆多单核心规则】一份会议纪要或长文本通常包含多条不同责任人、不同事项或不同交付物的独立待办（Action Items）。请务必把每一项可执行的待办分别拆分为 tasks 数组中的独立条目（例如 2~10 条），严禁把多个行动项笼统合并为 1 条任务！同时过滤纯寒暄和背景介绍，并为每条任务在 sourceExcerpt 中摘录对应的会议原文短句。
6. 结合现有信号与现有任务判断是否存在重复信息（duplicateOfSignalId）或应关联已有任务/项目（suggestedTargetWorkItemId / suggestedTargetProjectId）。`;

    const userPrompt = `【待解析信号】
信号ID: ${signal.id}
来源系统: ${signal.sourceSystem}
原始业务ID: ${signal.sourceExternalId}
标题: ${signal.title}
接收时间: ${signal.receivedAt}
原文内容:
${signal.rawContent}

【企业成员列表】
${userContext}

【现有项目列表】
${projectContext}

【近期已有工作事项（用于关联或查重）】
${recentWorkContext}

【近期已有信号（用于重复检测）】
${recentSignalContext}`;

    const llmRes = await this.llm.generateJson<RawLLMExtraction>({
      systemInstruction,
      userPrompt,
      responseSchema: EXTRACTION_SCHEMA,
    });

    const raw = llmRes.data;
    const allowedActions: Signal['aiSuggestedAction'][] = [
      '创建新任务',
      '关联已有任务',
      '关联已有项目',
      '合并重复信息',
      '无需处理',
      '转交人工判断',
    ];
    const suggestedAction = allowedActions.includes(raw.suggestedAction)
      ? raw.suggestedAction
      : '转交人工判断';

    const normalizedDrafts: SevenElementsDraft[] = (raw.tasks || []).map((t) =>
      normalizeSevenElementsDraft(
        {
          title: t.title || signal.title,
          objective: t.objective || '',
          ownerId: resolveOwnerId(t.ownerId, users),
          assigneeType: 'human',
          assigneeId: resolveOwnerId(t.ownerId, users),
          startDate: t.startDate || '',
          dueDate: t.dueDate || '',
          priority: (t.priority || '') as Priority,
          acceptanceCriteria: t.acceptanceCriteria || '',
          projectId: resolveProjectId(t.projectId || raw.suggestedTargetProjectId, projects),
          sourceExcerpt: t.sourceExcerpt || '',
        },
        { users, projects }
      )
    );

    const primaryDraft =
      normalizedDrafts[0] ||
      normalizeSevenElementsDraft(
        {
          title: signal.title,
          objective: '',
          ownerId: '',
          assigneeType: 'human',
          assigneeId: '',
          startDate: '',
          dueDate: '',
          priority: '' as Priority,
          acceptanceCriteria: '',
          projectId: resolveProjectId(raw.suggestedTargetProjectId, projects),
        },
        { users, projects }
      );

    const ts = nowTimestamp();
    const updatedSignal: Signal = {
      ...signal,
      status: '待人工确认',
      aiRecognizedIntent: raw.intent || '已完成多源信息解析',
      aiConfidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0.8)),
      aiReasoning: `${raw.reasoning || ''}（模型：${llmRes.model}，耗时 ${llmRes.latencyMs}ms）`,
      aiSuggestedAction: suggestedAction,
      duplicateOfSignalId: raw.duplicateOfSignalId || undefined,
      suggestedTargetWorkItemId:
        raw.suggestedTargetWorkItemId && workItems.some((w) => w.id === raw.suggestedTargetWorkItemId)
          ? raw.suggestedTargetWorkItemId
          : undefined,
      suggestedTargetProjectId: resolveProjectId(raw.suggestedTargetProjectId, projects) || undefined,
      sevenElementsDraft: primaryDraft,
      extractedDrafts: normalizedDrafts.length > 0 ? normalizedDrafts : [primaryDraft],
      processingHistory: [
        ...signal.processingHistory,
        {
          id: `ph-${Date.now()}`,
          timestamp: ts,
          actor: 'FieldSight · 现场信息采集 Skill Agent',
          action: `真实大模型解析完成（提取 ${normalizedDrafts.length || 1} 项任务草案）`,
          detail: `模型 ${llmRes.model} 识别意图「${raw.intent}」，建议动作：${suggestedAction}；主草案缺失要素：${
            primaryDraft.missingFields.length > 0 ? primaryDraft.missingFields.join('、') : '无（七要素齐全）'
          }。`,
        },
      ],
    };

    this.db.upsertSignal(updatedSignal);
    // Update agent telemetry
    const collectAgent = this.db.getAgents().find((a) => a.id === 'agt-skill-collect');
    if (collectAgent) {
      this.db.upsertAgent({
        ...collectAgent,
        totalExecutions: collectAgent.totalExecutions + 1,
        successCount: collectAgent.successCount + 1,
        lastExecutedAt: ts,
      });
    }

    this.security.recordAudit({
      actorType: 'agent',
      actorId: 'agt-skill-collect',
      actorName: `FieldSight 采集 Skill (触发人:${actorName})`,
      category: 'Agent执行',
      entityType: 'Signal',
      entityId: signalId,
      action: 'AI 真实解析与七要素提取',
      result: '成功',
      detail: `使用 ${llmRes.model} 解析 ${signalId}，提取 ${normalizedDrafts.length || 1} 个任务草案，缺失项：${
        primaryDraft.missingFields.join('、') || '无'
      }。`,
      sourceRef: signal.sourceExternalId,
    });

    return {
      signal: updatedSignal,
      analysis: {
        intent: updatedSignal.aiRecognizedIntent,
        confidence: updatedSignal.aiConfidence,
        reasoning: updatedSignal.aiReasoning,
        suggestedAction,
        duplicateOfSignalId: updatedSignal.duplicateOfSignalId,
        suggestedTargetWorkItemId: updatedSignal.suggestedTargetWorkItemId,
        suggestedTargetProjectId: updatedSignal.suggestedTargetProjectId,
        extractedDrafts: updatedSignal.extractedDrafts || [primaryDraft],
        modelUsed: llmRes.model,
      },
    };
  }
}

function resolveOwnerId(rawOwner: string | undefined, users: User[]): string {
  if (!rawOwner) return '';
  const trimmed = rawOwner.trim();
  const byId = users.find((u) => u.id === trimmed && u.active);
  if (byId) return byId.id;
  const byName = users.find((u) => u.name === trimmed && u.active);
  if (byName) return byName.id;
  return '';
}

function resolveProjectId(rawProjectId: string | null | undefined, projects: Project[]): string | null {
  if (!rawProjectId) return null;
  const trimmed = rawProjectId.trim();
  const found = projects.find((p) => p.id === trimmed || p.code === trimmed || p.name === trimmed);
  return found ? found.id : null;
}
