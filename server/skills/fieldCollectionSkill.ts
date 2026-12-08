import { Type, Schema } from '@google/genai';
import { Priority, Project, SevenElementsDraft, Signal, SourceSystem, User } from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { SecurityService } from '../security/auditAndRbac';
import { isValidIsoDate, normalizeSevenElementsDraft } from './sevenElements';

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
    suggestedAction: { type: Type.STRING, description: '必须为以下之一: 创建新任务 | 关联已有任务 | 关联已有项目 | 合并重复信息 | 无需处理 | 转交人工判断' },
    duplicateOfSignalId: { type: Type.STRING, nullable: true },
    suggestedTargetWorkItemId: { type: Type.STRING, nullable: true },
    suggestedTargetProjectId: { type: Type.STRING, nullable: true },
    tasks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: '具体可执行的行动项标题（禁止直接照搬整个会议标题）' },
          objective: { type: Type.STRING, description: '该行动项要达成的明确业务目标' },
          ownerId: { type: Type.STRING, description: '仅在文本明确提及责任人并匹配成员列表时填写成员ID（如 usr-chen），否则必须留空字符串 ""，严禁编造' },
          startDate: { type: Type.STRING, description: 'YYYY-MM-DD；若原文给出起止时间范围（如“2026-12-08 至 2026-12-11”）、“即日起/今天开始/明天启动/下周一启动”或明确启动日则换算为 YYYY-MM-DD；若原文完全未提及开始时间则必须留空 ""，严禁编造' },
          dueDate: { type: Type.STRING, description: 'YYYY-MM-DD，仅在文本明确提及截止日期或时间范围结束日时填写，否则留空 ""，严禁编造' },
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

interface RawLLMTask extends Record<string, unknown> {
  title?: string;
  objective?: string;
  ownerId?: string;
  startDate?: string;
  dueDate?: string;
  priority?: Priority;
  acceptanceCriteria?: string;
  projectId?: string | null;
  sourceExcerpt?: string;
}

interface RawLLMExtraction extends Record<string, unknown> {
  intent?: string;
  confidence?: number;
  reasoning?: string;
  suggestedAction?: Signal['aiSuggestedAction'];
  duplicateOfSignalId?: string | null;
  suggestedTargetWorkItemId?: string | null;
  suggestedTargetProjectId?: string | null;
  tasks?: RawLLMTask[];
}

const ALLOWED_ACTIONS: Signal['aiSuggestedAction'][] = ['创建新任务', '关联已有任务', '关联已有项目', '合并重复信息', '无需处理', '转交人工判断'];

export function normalizeExtractedIsoDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (isValidIsoDate(s)) return s;

  // Accept common real formats returned by OpenRouter / Chinese LLMs:
  // "2026-12-8", "2026/12/08", "2026.12.08", "2026年12月8日", "2026-12-08T10:00:00Z", "2026-12-08 09:30"
  const m = s.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:[T\s].*)?$/);
  if (!m) return '';
  const candidate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return isValidIsoDate(candidate) ? candidate : '';
}

const pickStr = (obj: Record<string, unknown>, keys: string[]): string => {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
};

const resolveOwnerId = (rawOwner: string | undefined, users: User[]): string => {
  const trimmed = (rawOwner || '').trim();
  if (!trimmed) return '';
  const activeUsers = users.filter((u) => u.active);
  const exact = activeUsers.find((u) => u.id === trimmed || u.name === trimmed);
  if (exact) return exact.id;
  // Handle annotated names like "陈墨（牵头）" or "usr-chen (陈墨)" without fabricating
  const cleaned = trimmed.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (cleaned) {
    const byClean = activeUsers.find((u) => u.id === cleaned || u.name === cleaned);
    if (byClean) return byClean.id;
  }
  const mentioned = activeUsers.filter((u) => trimmed.includes(u.id) || (u.name.length >= 2 && trimmed.includes(u.name)));
  return mentioned.length === 1 ? mentioned[0].id : '';
};

const resolveProjectId = (rawProjectId: string | null | undefined, projects: Project[]): string | null => {
  const trimmed = (rawProjectId || '').trim();
  if (!trimmed) return null;
  return projects.find((p) => p.id === trimmed || p.code === trimmed || p.name === trimmed)?.id || null;
};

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
    const exactDup = existingSignals.find((s) => s.sourceSystem === params.sourceSystem && s.sourceExternalId === extId);
    if (exactDup) return exactDup;

    const sigId = `SIG-${new Date().getFullYear()}-${String(existingSignals.length + 101).padStart(3, '0')}`;
    const signal: Signal = {
      id: sigId, sourceId: params.sourceId || 'src-manual', sourceSystem: params.sourceSystem, sourceExternalId: extId,
      title: params.title.trim(), rawContent: params.rawContent.trim(), summary: params.rawContent.trim().slice(0, 120),
      receivedAt: ts, relatedUserIds: params.relatedUserIds?.length ? params.relatedUserIds : [params.actorId],
      status: '待 AI 处理', aiRecognizedIntent: '待现场信息采集 Skill 解析', aiConfidence: 0,
      aiReasoning: '信号已进入统一收件箱，等待现场信息采集 Skill 调用大模型提取多任务与七要素。',
      aiSuggestedAction: '创建新任务',
      processingHistory: [{
        id: `ph-${Date.now()}`, timestamp: ts, actor: params.actorName, action: '接入多源工作信号',
        detail: `来源：${params.sourceSystem}（原始编号 ${extId}），保留原始上下文与追溯标识。`,
      }],
    };
    this.db.upsertSignal(signal);
    this.security.recordAudit({
      actorType: 'human', actorId: params.actorId, actorName: params.actorName, category: '系统集成',
      entityType: 'Signal', entityId: sigId, action: '采集多源工作信号', result: '成功',
      detail: `通过 ${params.sourceSystem} 采集信号「${signal.title}」，保留外部 ID ${extId}。`, sourceRef: extId,
    });
    return signal;
  }

  public async analyzeSignalWithLLM(signalId: string, _actorId: string, actorName: string): Promise<{ signal: Signal; analysis: SignalAnalysisResult }> {
    const signals = this.db.getSignals();
    const signal = signals.find((s) => s.id === signalId);
    if (!signal) throw new Error(`未找到信号 ${signalId}`);

    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const workItems = this.db.getWorkItems();

    const llmRes = await this.llm.generateJson<RawLLMExtraction>({
      systemInstruction: `你是企业级任务中枢 HAFlow 的「现场信息采集 Skill Agent」。
你的职责是严格、如实地解析企业原始工作信息（会议纪要、转写、工单、钉钉/飞书/企微/ERP/OA 消息），并提取其中包含的一个或多个候选任务及严格七要素（目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目）。
【铁律】：
1. 当前服务端日期为 ${todayIso()}。所有明确日期与相对时间（如“起止时间：2026-12-08 至 2026-12-11”“即日起”“今天开始”“明天启动”“本周五”“下周三”）必须准确换算为标准 YYYY-MM-DD 并分别填入 startDate 与 dueDate；若原文完全未提及开始时间或截止时间，对应字段必须留空 ""，绝对禁止静默填充或编造！
2. 若原文未明确提到责任人姓名或角色无法唯一匹配以下成员列表，ownerId 必须留空 ""，绝对禁止随机编造责任人！
3. 若原文未明确给出交付物或验收标准，acceptanceCriteria 必须留空 ""，绝对禁止凭空编造！
4. 若原文未明确提及所属项目且无法从项目列表确凿匹配，projectId 必须为 null，绝对禁止随意关联默认项目！
5. 【一文拆多单核心规则】一份会议纪要或长文本通常包含多条不同责任人、不同事项或不同交付物的独立待办（Action Items）。请务必把每一项可执行的待办分别拆分为 tasks 数组中的独立条目（例如 2~10 条），每条必须填写该行动项专属的 title 与 objective，严禁把多个行动项笼统合并为 1 条任务！同时过滤纯寒暄和背景介绍，并为每条任务在 sourceExcerpt 中摘录对应的会议原文短句。
6. 结合现有信号与现有任务判断是否存在重复信息（duplicateOfSignalId）或应关联已有任务/项目（suggestedTargetWorkItemId / suggestedTargetProjectId）。`,
      userPrompt: `【待解析信号】\n信号ID: ${signal.id}\n来源系统: ${signal.sourceSystem}\n原始业务ID: ${signal.sourceExternalId}\n标题: ${signal.title}\n接收时间: ${signal.receivedAt}\n原文内容:\n${signal.rawContent}\n\n【企业成员列表】\n${users.map((u) => `${u.id}:${u.name}(${u.title}, 技能:${(u.skills || []).join('/')})`).join('\n')}\n\n【现有项目列表】\n${projects.map((p) => `${p.id}:${p.name}(目标:${p.objective})`).join('\n')}\n\n【近期已有工作事项（用于关联或查重）】\n${workItems.slice(0, 15).map((w) => `${w.id}:${w.title}[状态:${w.status}, 来源:${w.sourceExternalId}]`).join('\n')}\n\n【近期已有信号（用于重复检测）】\n${signals.filter((s) => s.id !== signalId).slice(0, 12).map((s) => `${s.id}:${s.title}[来源:${s.sourceSystem}/${s.sourceExternalId}]`).join('\n')}`,
      responseSchema: EXTRACTION_SCHEMA,
    });

    const raw = (llmRes.data || {}) as RawLLMExtraction;
    const rawSuggestedAction = (pickStr(raw, ['suggestedAction', 'suggested_action']) || raw.suggestedAction) as Signal['aiSuggestedAction'];
    const suggestedAction = ALLOWED_ACTIONS.includes(rawSuggestedAction) ? rawSuggestedAction : '转交人工判断';
    const rawTasks = Array.isArray(raw.tasks) ? raw.tasks : [];
    const suggestedProjectId = resolveProjectId(
      pickStr(raw, ['suggestedTargetProjectId', 'suggested_target_project_id']) || raw.suggestedTargetProjectId,
      projects
    );

    const normalizedDrafts: SevenElementsDraft[] = rawTasks.map((t) => {
      const rec = (t || {}) as Record<string, unknown>;
      const ownerId = resolveOwnerId(pickStr(rec, ['ownerId', 'owner_id', 'owner', 'ownerName', 'owner_name']), users);
      const startDate = normalizeExtractedIsoDate(
        pickStr(rec, ['startDate', 'start_date', 'startTime', 'start_time', 'beginDate', 'begin_date'])
      );
      const dueDate = normalizeExtractedIsoDate(
        pickStr(rec, ['dueDate', 'due_date', 'endDate', 'end_date', 'deadline'])
      );
      const taskProjectId = resolveProjectId(pickStr(rec, ['projectId', 'project_id']) || suggestedProjectId, projects);
      return normalizeSevenElementsDraft(
        {
          title: pickStr(rec, ['title', 'taskTitle', 'task_title', 'name']) || signal.title,
          objective: pickStr(rec, ['objective', 'goal', 'description', 'summary']),
          ownerId,
          assigneeType: 'human',
          assigneeId: ownerId,
          startDate,
          dueDate,
          priority: pickStr(rec, ['priority', 'level']) as Priority,
          acceptanceCriteria: pickStr(rec, ['acceptanceCriteria', 'acceptance_criteria', 'deliverable', 'criteria']),
          projectId: taskProjectId,
          sourceExcerpt: pickStr(rec, ['sourceExcerpt', 'source_excerpt', 'excerpt', 'quote']),
        },
        { users, projects }
      );
    });

    const primaryDraft = normalizedDrafts[0] || normalizeSevenElementsDraft(
      { title: signal.title, objective: '', ownerId: '', assigneeType: 'human', assigneeId: '', startDate: '', dueDate: '', priority: '' as Priority, acceptanceCriteria: '', projectId: suggestedProjectId },
      { users, projects }
    );

    const ts = nowTimestamp();
    const intentText = pickStr(raw, ['intent', 'summary']) || '已完成多源信息解析';
    const reasoningText = pickStr(raw, ['reasoning', 'reason', 'analysis']);
    const duplicateSignalId = pickStr(raw, ['duplicateOfSignalId', 'duplicate_of_signal_id']) || undefined;
    const targetWorkItemId = pickStr(raw, ['suggestedTargetWorkItemId', 'suggested_target_work_item_id']);

    const updatedSignal: Signal = {
      ...signal, status: '待人工确认', aiRecognizedIntent: intentText,
      aiConfidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0.8)),
      aiReasoning: `${reasoningText}（模型：${llmRes.model}，耗时 ${llmRes.latencyMs}ms）`,
      aiSuggestedAction: suggestedAction, duplicateOfSignalId: duplicateSignalId,
      suggestedTargetWorkItemId: targetWorkItemId && workItems.some((w) => w.id === targetWorkItemId) ? targetWorkItemId : undefined,
      suggestedTargetProjectId: suggestedProjectId || undefined,
      sevenElementsDraft: primaryDraft, extractedDrafts: normalizedDrafts.length > 0 ? normalizedDrafts : [primaryDraft],
      processingHistory: [...signal.processingHistory, {
        id: `ph-${Date.now()}`, timestamp: ts, actor: 'FieldSight · 现场信息采集 Skill Agent',
        action: `真实大模型解析完成（提取 ${normalizedDrafts.length || 1} 项任务草案）`,
        detail: `模型 ${llmRes.model} 识别意图「${raw.intent}」，建议动作：${suggestedAction}；主草案缺失要素：${primaryDraft.missingFields.length > 0 ? primaryDraft.missingFields.join('、') : '无（七要素齐全）'}。`,
      }],
    };

    this.db.upsertSignal(updatedSignal);
    const collectAgent = this.db.getAgents().find((a) => a.id === 'agt-skill-collect');
    if (collectAgent) {
      this.db.upsertAgent({ ...collectAgent, totalExecutions: collectAgent.totalExecutions + 1, successCount: collectAgent.successCount + 1, lastExecutedAt: ts });
    }
    this.security.recordAudit({
      actorType: 'agent', actorId: 'agt-skill-collect', actorName: `FieldSight 采集 Skill (触发人:${actorName})`,
      category: 'Agent执行', entityType: 'Signal', entityId: signalId, action: 'AI 真实解析与七要素提取', result: '成功',
      detail: `使用 ${llmRes.model} 解析 ${signalId}，提取 ${normalizedDrafts.length || 1} 个任务草案，缺失项：${primaryDraft.missingFields.join('、') || '无'}。`,
      sourceRef: signal.sourceExternalId,
    });

    return {
      signal: updatedSignal,
      analysis: {
        intent: updatedSignal.aiRecognizedIntent, confidence: updatedSignal.aiConfidence, reasoning: updatedSignal.aiReasoning,
        suggestedAction, duplicateOfSignalId: updatedSignal.duplicateOfSignalId,
        suggestedTargetWorkItemId: updatedSignal.suggestedTargetWorkItemId, suggestedTargetProjectId: updatedSignal.suggestedTargetProjectId,
        extractedDrafts: updatedSignal.extractedDrafts || [primaryDraft], modelUsed: llmRes.model,
      },
    };
  }
}
