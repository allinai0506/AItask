import crypto from 'node:crypto';
import { Schema, Type } from '@google/genai';
import {
  ApprovalTargetKind,
  PersonalApprovalBatchDecideItemInput,
  PersonalApprovalBatchDecideResult,
  PersonalApprovalDecision,
  PersonalApprovalPreReviewItem,
  PersonalApprovalPreReviewResponse,
  PersonalApprovalProfile,
  PersonalApprovalRule,
  PersonalApprovalRuleConditions,
  PersonalApprovalRuleDraft,
  Priority,
  WorkItem,
  WorkItemStatus,
} from '../../src/types/domain';
import { WorkflowEngine } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient, LLMConfigurationError } from '../llm/llmClient';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { formatSevenElementsError, validateSevenElements } from '../skills/sevenElements';
import { ExecutionRuntimeAndMasterAgent } from './executionRuntime';

const VALID_DECISIONS = new Set<PersonalApprovalDecision>([
  'suggest_approve',
  'suggest_reject',
  'must_review',
]);

const VALID_KINDS = new Set<ApprovalTargetKind>([
  'work_acceptance',
  'agent_step',
  'workflow_approval',
  'discovery',
  'standalone',
]);

const VALID_PRIORITIES = new Set<Priority>(['P0', 'P1', 'P2', 'P3']);

interface PendingApprovalCandidate {
  targetKey: string;
  targetKind: ApprovalTargetKind;
  targetId: string;
  stepId?: string;
  title: string;
  subtitle: string;
  detailText: string;
  sourceSystem: string;
  ownerName: string;
  projectName: string;
  dateLabel: string;
  priority?: Priority;
  evidenceCount: number;
  isOverdue: boolean;
  canDirectDecide: boolean;
  extractedAmountWan: number | null;
}

/**
 * Extracts monetary amount in 万元 (ten-thousand CNY) from Chinese/English approval text.
 * Supports patterns like: "12.5万元", "8万", "¥120,000", "RMB 35000元", "50,000元".
 */
export function extractAmountInWan(text: string): number | null {
  if (!text) return null;
  let maxWan: number | null = null;

  const wanRegex = /(\d+(?:,\d{3})*(?:\.\d+)?)\s*万(?:元|块|rmb|cny)?/gi;
  for (const m of text.matchAll(wanRegex)) {
    const val = Number(String(m[1]).replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) {
      maxWan = maxWan === null ? val : Math.max(maxWan, val);
    }
  }

  const yuanRegex = /(?:¥|￥|RMB\s*|CNY\s*)(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*万)|(\d+(?:,\d{3})*(?:\.\d+)?)\s*元(?!\/)/gi;
  for (const m of text.matchAll(yuanRegex)) {
    const raw = m[1] || m[2];
    if (!raw) continue;
    const val = Number(String(raw).replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 100) {
      const wan = Math.round((val / 10000) * 1000) / 1000;
      maxWan = maxWan === null ? wan : Math.max(maxWan, wan);
    }
  }

  return maxWan;
}

function sanitizeStringArray(input: unknown, maxItems = 20, maxLen = 40): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    const s = String(item ?? '').trim();
    if (!s || s.length > maxLen) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeRuleConditions(raw: unknown): PersonalApprovalRuleConditions {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const approvalKinds = sanitizeStringArray(obj.approvalKinds, 10, 32).filter((k): k is ApprovalTargetKind =>
    VALID_KINDS.has(k as ApprovalTargetKind)
  );
  const sourceSystems = sanitizeStringArray(obj.sourceSystems, 15, 40);
  const priorities = sanitizeStringArray(obj.priorities, 5, 10).filter((p): p is Priority =>
    VALID_PRIORITIES.has(p as Priority)
  );
  const titleKeywords = sanitizeStringArray(obj.titleKeywords, 20, 40);
  const excludeKeywords = sanitizeStringArray(obj.excludeKeywords, 20, 40);

  const amountMinWan =
    obj.amountMinWan !== null && obj.amountMinWan !== undefined && obj.amountMinWan !== ''
      ? Number(obj.amountMinWan)
      : null;
  const amountMaxWan =
    obj.amountMaxWan !== null && obj.amountMaxWan !== undefined && obj.amountMaxWan !== ''
      ? Number(obj.amountMaxWan)
      : null;

  const conditions: PersonalApprovalRuleConditions = {};
  if (approvalKinds.length > 0) conditions.approvalKinds = approvalKinds;
  if (sourceSystems.length > 0) conditions.sourceSystems = sourceSystems;
  if (priorities.length > 0) conditions.priorities = priorities;
  if (titleKeywords.length > 0) conditions.titleKeywords = titleKeywords;
  if (excludeKeywords.length > 0) conditions.excludeKeywords = excludeKeywords;
  if (amountMinWan !== null && Number.isFinite(amountMinWan) && amountMinWan >= 0) {
    conditions.amountMinWan = amountMinWan;
  }
  if (amountMaxWan !== null && Number.isFinite(amountMaxWan) && amountMaxWan >= 0) {
    conditions.amountMaxWan = amountMaxWan;
  }
  if (typeof obj.requireEvidence === 'boolean') {
    conditions.requireEvidence = obj.requireEvidence;
  }
  if (typeof obj.missingEvidenceOnly === 'boolean') {
    conditions.missingEvidenceOnly = obj.missingEvidenceOnly;
  }
  if (typeof obj.overdueOnly === 'boolean') {
    conditions.overdueOnly = obj.overdueOnly;
  }
  return conditions;
}

function buildStarterRules(userId: string): PersonalApprovalRule[] {
  const ts = nowTimestamp();
  return [
    {
      id: `par-${userId}-highrisk`,
      userId,
      name: '高风险外呼放行、立项与 P0 紧急项必须亲审',
      description: '涉及外部系统写操作、战略立项评估或 P0 紧急事项，始终留给我亲自把关',
      enabled: true,
      priority: 10,
      decision: 'must_review',
      conditions: {
        approvalKinds: ['agent_step', 'discovery'],
      },
      suggestedNote: '',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: `par-${userId}-p0-guard`,
      userId,
      name: 'P0 最高优先级事项必须亲审',
      description: '凡标记为 P0 的关键事项无论来源，均需由我亲自核验',
      enabled: true,
      priority: 15,
      decision: 'must_review',
      conditions: {
        priorities: ['P0'],
      },
      suggestedNote: '',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: `par-${userId}-no-evidence`,
      userId,
      name: '缺少交付佐证材料的验收申请建议退回',
      description: '成果验收类审批若未提交任何交付佐证材料，建议直接退回责任人补齐材料后再提',
      enabled: true,
      priority: 20,
      decision: 'suggest_reject',
      conditions: {
        approvalKinds: ['work_acceptance'],
        missingEvidenceOnly: true,
      },
      suggestedNote: '未见交付成果佐证材料，请补充验收附件或关键产出说明后重新提报',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: `par-${userId}-money-guard`,
      userId,
      name: '涉及大额资金/合同/采购/报价条款必须亲审',
      description: '标题或内容出现合同、付款、采购、预算、报价、赔付等敏感词或金额 ≥ 10 万元，必须亲自审阅',
      enabled: true,
      priority: 30,
      decision: 'must_review',
      conditions: {
        titleKeywords: ['合同', '付款', '采购', '预算', '报价', '赔付', '结算'],
      },
      suggestedNote: '',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: `par-${userId}-routine-accept`,
      userId,
      name: '常规成果验收且已提交佐证材料建议通过',
      description: 'P1/P2/P3 级成果验收，已上传佐证且不含敏感资金关键词，符合我的审批习惯，建议快速通过',
      enabled: true,
      priority: 60,
      decision: 'suggest_approve',
      conditions: {
        approvalKinds: ['work_acceptance'],
        priorities: ['P1', 'P2', 'P3'],
        requireEvidence: true,
        excludeKeywords: ['合同', '付款', '采购', '预算', '报价', '赔付', '解约'],
      },
      suggestedNote: '已核验交付佐证材料齐全，符合验收标准，批准通过',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
    {
      id: `par-${userId}-routine-workflow`,
      userId,
      name: '常规跨系统协同流程审批建议放行',
      description: '标准跨系统业务流程放行节点，不含资金或删除类敏感词时建议批量放行',
      enabled: true,
      priority: 70,
      decision: 'suggest_approve',
      conditions: {
        approvalKinds: ['workflow_approval'],
        excludeKeywords: ['付款', '退款', '删除', '解约', '合同'],
      },
      suggestedNote: '常规跨系统协同节点符合放行标准，同意继续流转',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'default_template',
      createdAt: ts,
      updatedAt: ts,
    },
  ];
}

const COMPILE_RULES_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING, description: '对领导大白话偏好的精炼概括' },
    rules: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          priority: { type: Type.NUMBER },
          decision: {
            type: Type.STRING,
            description: '必须为 suggest_approve | suggest_reject | must_review 之一',
          },
          suggestedNote: { type: Type.STRING },
          approvalKinds: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          sourceSystems: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          priorities: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          titleKeywords: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          excludeKeywords: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          amountMinWan: { type: Type.NUMBER, nullable: true },
          amountMaxWan: { type: Type.NUMBER, nullable: true },
          requireEvidence: { type: Type.BOOLEAN, nullable: true },
          missingEvidenceOnly: { type: Type.BOOLEAN, nullable: true },
          overdueOnly: { type: Type.BOOLEAN, nullable: true },
        },
        required: ['name', 'description', 'priority', 'decision', 'suggestedNote'],
      },
    },
  },
  required: ['summary', 'rules'],
};

const LLM_PRE_REVIEW_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    evaluations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          targetKey: { type: Type.STRING },
          decision: {
            type: Type.STRING,
            description: '必须为 suggest_approve | suggest_reject | must_review 之一',
          },
          reason: { type: Type.STRING },
          suggestedNote: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
        },
        required: ['targetKey', 'decision', 'reason', 'suggestedNote', 'confidence'],
      },
    },
  },
  required: ['evaluations'],
};

export class PersonalApprovalAgentService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly security: SecurityService,
    private readonly runtime: ExecutionRuntimeAndMasterAgent,
    private readonly workflowEngine: WorkflowEngine
  ) {}

  public getOrInitProfileAndRules(auth: AuthContext): {
    profile: PersonalApprovalProfile;
    rules: PersonalApprovalRule[];
  } {
    const userId = auth.user.id;
    let profile = this.db.getPersonalApprovalProfile(userId);
    if (!profile) {
      profile = this.db.upsertPersonalApprovalProfile({
        userId,
        enabled: true,
        agentName: `${auth.user.name}的审批代理`,
        autonomyMode: 'batch_confirm',
        plainLanguagePreferences:
          '1. 常规验收若已上传交付佐证且不涉及合同、付款、采购预算，可以归入「建议通过」方便我一键批量批复；\n2. 没附任何交付佐证材料的验收申请直接归入「建议退回」；\n3. 涉及大额资金（超过 5 万元）、外部系统写操作、P0 紧急项和战略立项的，一律放进「必须亲审」留给我亲自把关。',
        fallbackDecision: 'must_review',
        autoApproveMaxAmountWan: 5,
        requireEvidenceForAcceptance: true,
        defaultApproveNote: '已按个人审批标准复核通过',
        defaultRejectNote: '材料或条件暂未满足审批要求，请补充完善后重新提报',
        updatedAt: nowTimestamp(),
      });
    }

    let rules = this.db.getPersonalApprovalRules(userId);
    if (rules.length === 0) {
      const starters = buildStarterRules(userId);
      for (const r of starters) {
        this.db.upsertPersonalApprovalRule(r);
      }
      rules = this.db.getPersonalApprovalRules(userId);
    }

    return { profile, rules };
  }

  public updateProfile(
    auth: AuthContext,
    patch: Partial<Omit<PersonalApprovalProfile, 'userId' | 'updatedAt'>>
  ): PersonalApprovalProfile {
    const { profile: current } = this.getOrInitProfileAndRules(auth);
    const agentName =
      patch.agentName !== undefined ? String(patch.agentName).trim().slice(0, 40) : current.agentName;
    if (!agentName) {
      throw new Error('审批代理名称不能为空');
    }
    const maxAmount =
      patch.autoApproveMaxAmountWan !== undefined
        ? Number(patch.autoApproveMaxAmountWan)
        : current.autoApproveMaxAmountWan;
    if (!Number.isFinite(maxAmount) || maxAmount < 0 || maxAmount > 100000) {
      throw new Error('个人免亲审金额上限须在 0 ~ 100000 万元之间');
    }

    const nextFallback: PersonalApprovalDecision =
      patch.fallbackDecision && VALID_DECISIONS.has(patch.fallbackDecision)
        ? patch.fallbackDecision
        : current.fallbackDecision;

    const updated = this.db.upsertPersonalApprovalProfile({
      userId: auth.user.id,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      agentName,
      autonomyMode:
        patch.autonomyMode === 'suggest_only' || patch.autonomyMode === 'batch_confirm'
          ? patch.autonomyMode
          : current.autonomyMode,
      plainLanguagePreferences:
        patch.plainLanguagePreferences !== undefined
          ? String(patch.plainLanguagePreferences).trim().slice(0, 3000)
          : current.plainLanguagePreferences,
      fallbackDecision: nextFallback,
      autoApproveMaxAmountWan: Math.round(maxAmount * 100) / 100,
      requireEvidenceForAcceptance:
        patch.requireEvidenceForAcceptance !== undefined
          ? Boolean(patch.requireEvidenceForAcceptance)
          : current.requireEvidenceForAcceptance,
      defaultApproveNote:
        patch.defaultApproveNote !== undefined
          ? String(patch.defaultApproveNote).trim().slice(0, 200) || current.defaultApproveNote
          : current.defaultApproveNote,
      defaultRejectNote:
        patch.defaultRejectNote !== undefined
          ? String(patch.defaultRejectNote).trim().slice(0, 200) || current.defaultRejectNote
          : current.defaultRejectNote,
      updatedAt: nowTimestamp(),
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: `approval-agent:${auth.user.id}`,
      action: '更新个人审批代理偏好配置',
      result: '成功',
      detail: `${auth.user.name} 更新个人审批代理「${updated.agentName}」（启用=${updated.enabled}，模式=${updated.autonomyMode}，免亲审金额上限=${updated.autoApproveMaxAmountWan}万元，兜底=${updated.fallbackDecision}）。`,
    });

    return updated;
  }

  public createRule(
    auth: AuthContext,
    input: {
      name: string;
      description?: string;
      enabled?: boolean;
      priority?: number;
      decision: PersonalApprovalDecision;
      conditions: PersonalApprovalRuleConditions;
      suggestedNote?: string;
      sourceOrigin?: PersonalApprovalRule['sourceOrigin'];
    }
  ): PersonalApprovalRule {
    this.getOrInitProfileAndRules(auth);
    const name = String(input.name || '').trim();
    if (!name || name.length > 80) {
      throw new Error('规则名称不能为空且不超过 80 字');
    }
    if (!VALID_DECISIONS.has(input.decision)) {
      throw new Error('规则判定必须为 suggest_approve、suggest_reject 或 must_review');
    }
    const priority = Math.min(999, Math.max(1, Math.round(Number(input.priority ?? 50))));
    const conditions = normalizeRuleConditions(input.conditions);
    const hasAnyCondition = Object.keys(conditions).length > 0;
    if (!hasAnyCondition) {
      throw new Error('请至少配置 1 项触发条件（如审批类型、优先级、关键词、来源系统、金额区间或佐证要求）');
    }

    const ts = nowTimestamp();
    const rule: PersonalApprovalRule = {
      id: `par-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
      userId: auth.user.id,
      name,
      description: String(input.description || '').trim().slice(0, 300),
      enabled: input.enabled !== false,
      priority,
      decision: input.decision,
      conditions,
      suggestedNote: String(input.suggestedNote || '').trim().slice(0, 200),
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: input.sourceOrigin || 'manual',
      createdAt: ts,
      updatedAt: ts,
    };

    const saved = this.db.upsertPersonalApprovalRule(rule);
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: saved.id,
      action: saved.sourceOrigin === 'distilled' ? '从审批批复一键沉淀个人审批规则' : '新增个人审批规则',
      result: '成功',
      detail: `${auth.user.name} 新增规则「${saved.name}」（优先级 ${saved.priority}，判定 ${saved.decision}，来源 ${saved.sourceOrigin}）。`,
    });
    return saved;
  }

  public updateRule(
    auth: AuthContext,
    ruleId: string,
    patch: Partial<{
      name: string;
      description: string;
      enabled: boolean;
      priority: number;
      decision: PersonalApprovalDecision;
      conditions: PersonalApprovalRuleConditions;
      suggestedNote: string;
    }>
  ): PersonalApprovalRule {
    const existing = this.db.getPersonalApprovalRuleById(ruleId);
    if (!existing) {
      throw new Error('未找到指定的个人审批规则');
    }
    if (existing.userId !== auth.user.id) {
      throw new Error('权限不足：仅可管理本人名下的个人审批规则');
    }

    const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!name || name.length > 80) {
      throw new Error('规则名称不能为空且不超过 80 字');
    }
    const decision = patch.decision ?? existing.decision;
    if (!VALID_DECISIONS.has(decision)) {
      throw new Error('无效的规则判定类型');
    }
    const priority =
      patch.priority !== undefined
        ? Math.min(999, Math.max(1, Math.round(Number(patch.priority))))
        : existing.priority;
    const conditions =
      patch.conditions !== undefined ? normalizeRuleConditions(patch.conditions) : existing.conditions;
    if (Object.keys(conditions).length === 0) {
      throw new Error('规则至少需保留 1 项触发条件');
    }

    const saved = this.db.upsertPersonalApprovalRule({
      ...existing,
      name,
      description:
        patch.description !== undefined
          ? String(patch.description).trim().slice(0, 300)
          : existing.description,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
      priority,
      decision,
      conditions,
      suggestedNote:
        patch.suggestedNote !== undefined
          ? String(patch.suggestedNote).trim().slice(0, 200)
          : existing.suggestedNote,
      updatedAt: nowTimestamp(),
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: saved.id,
      action: '更新个人审批规则',
      result: '成功',
      detail: `${auth.user.name} 更新规则「${saved.name}」（启用=${saved.enabled}，优先级=${saved.priority}，判定=${saved.decision}）。`,
    });

    return saved;
  }

  public deleteRule(auth: AuthContext, ruleId: string): void {
    const existing = this.db.getPersonalApprovalRuleById(ruleId);
    if (!existing) {
      throw new Error('未找到指定的个人审批规则');
    }
    if (existing.userId !== auth.user.id) {
      throw new Error('权限不足：仅可删除本人名下的个人审批规则');
    }
    this.db.deletePersonalApprovalRule(ruleId);
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: existing.id,
      action: '删除个人审批规则',
      result: '成功',
      detail: `${auth.user.name} 删除个人审批规则「${existing.name}」。`,
    });
  }

  /**
   * Uses real EnterpriseLLMClient to compile natural-language approval preferences into structured rule drafts.
   * Strictly Fail-Closed: throws LLMConfigurationError (HTTP 503) when LLM is not configured.
   */
  public async compilePreferencesToRules(
    auth: AuthContext,
    plainText: string
  ): Promise<{ summary: string; drafts: PersonalApprovalRuleDraft[]; modelUsed: string }> {
    const text = String(plainText || '').trim();
    if (text.length < 4) {
      throw new Error('请先输入你的大白话审批习惯说明（至少 4 个字）');
    }
    if (!this.llm.getStatus().configured) {
      throw new LLMConfigurationError(
        '服务端尚未配置真实大模型密钥（GEMINI_API_KEY 或私有模型），无法执行 AI 规则编译；你仍可直接手动新建结构化审批规则。'
      );
    }

    const result = await this.llm.generateJson<{
      summary: string;
      rules: Array<{
        name: string;
        description: string;
        priority: number;
        decision: string;
        suggestedNote: string;
        approvalKinds?: string[];
        sourceSystems?: string[];
        priorities?: string[];
        titleKeywords?: string[];
        excludeKeywords?: string[];
        amountMinWan?: number | null;
        amountMaxWan?: number | null;
        requireEvidence?: boolean | null;
        missingEvidenceOnly?: boolean | null;
        overdueOnly?: boolean | null;
      }>;
    }>({
      systemInstruction:
        '你是企业高管审批策略编译专家。请把领导口述的「大白话审批习惯」严格拆解为可执行的结构化审批规则数组。' +
        '每条规则必须有明确的 decision（只能是 suggest_approve / suggest_reject / must_review 之一）和至少一项结构化条件。' +
        'approvalKinds 仅限：work_acceptance（成果验收）、agent_step（高风险执行放行）、workflow_approval（跨系统流程审批）、discovery（立项评估）。' +
        'priorities 仅限：P0、P1、P2、P3。风险拦截/亲审规则的 priority 数值应更小（如 10~35），常规建议通过规则 priority 应更大（如 55~80）。',
      userPrompt: `请将以下高管审批习惯编译为结构化审批规则草案：\n\n${text}`,
      responseSchema: COMPILE_RULES_SCHEMA,
    });

    const rawRules = Array.isArray(result.data?.rules) ? result.data.rules : [];
    const drafts: PersonalApprovalRuleDraft[] = rawRules
      .map((r, idx): PersonalApprovalRuleDraft | null => {
        if (!r || typeof r !== 'object') return null;
        const decision: PersonalApprovalDecision = VALID_DECISIONS.has(r.decision as PersonalApprovalDecision)
          ? (r.decision as PersonalApprovalDecision)
          : 'must_review';
        const conditions = normalizeRuleConditions({
          approvalKinds: r.approvalKinds,
          sourceSystems: r.sourceSystems,
          priorities: r.priorities,
          titleKeywords: r.titleKeywords,
          excludeKeywords: r.excludeKeywords,
          amountMinWan: r.amountMinWan,
          amountMaxWan: r.amountMaxWan,
          requireEvidence: r.requireEvidence,
          missingEvidenceOnly: r.missingEvidenceOnly,
          overdueOnly: r.overdueOnly,
        });
        if (Object.keys(conditions).length === 0) return null;
        return {
          name: String(r.name || `编译规则 ${idx + 1}`).trim().slice(0, 80),
          description: String(r.description || '').trim().slice(0, 300),
          priority: Math.min(999, Math.max(1, Math.round(Number(r.priority) || (idx + 1) * 15))),
          decision,
          conditions,
          suggestedNote: String(r.suggestedNote || '').trim().slice(0, 200),
        };
      })
      .filter((d): d is PersonalApprovalRuleDraft => d !== null);

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '审批验收',
      entityType: 'System',
      entityId: `approval-agent:${auth.user.id}`,
      action: 'AI 解析大白话审批习惯为规则草案',
      result: '成功',
      detail: `${auth.user.name} 使用模型 ${result.model} 解析个人偏好，产出 ${drafts.length} 条待确认规则草案。`,
    });

    return {
      summary: String(result.data?.summary || '已完成个人审批偏好结构化拆解'),
      drafts,
      modelUsed: result.model,
    };
  }

  /**
   * Collects all pending approvals visible & authorized for this user.
   */
  private collectPendingCandidates(auth: AuthContext): PendingApprovalCandidate[] {
    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const workItems = this.db.getWorkItems().filter((w) => this.security.canReadWorkItem(auth, w));
    const workItemById = new Map(workItems.map((w) => [w.id, w]));
    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const allEvidence = this.db.getEvidence();
    const evidenceByWiId = new Map<string, number>();
    for (const ev of allEvidence) {
      if (ev.relatedWorkItemId) {
        evidenceByWiId.set(ev.relatedWorkItemId, (evidenceByWiId.get(ev.relatedWorkItemId) || 0) + 1);
      }
    }

    const today = todayIso();
    const canApproveWork = this.security.hasPermission(auth, 'workitem:accept');
    const canApproveHighRisk = this.security.hasPermission(auth, 'agent:execute_high_risk');
    const canApproveWorkflow = this.security.hasPermission(auth, 'workflow:approve');

    const seenKeys = new Set<string>();
    const list: PendingApprovalCandidate[] = [];

    // 1. WorkItem acceptance approvals
    for (const wi of workItems) {
      if (wi.status !== '待验收') continue;
      const targetKey = `work_acceptance:${wi.id}`;
      seenKeys.add(targetKey);
      const evCount = Math.max(wi.evidenceIds?.length || 0, evidenceByWiId.get(wi.id) || 0);
      const isOverdue = Boolean(wi.dueDate && wi.dueDate < today);
      const detailText = [wi.title, wi.objective, wi.acceptanceCriteria].filter(Boolean).join('\n');
      list.push({
        targetKey,
        targetKind: 'work_acceptance',
        targetId: wi.id,
        title: wi.title,
        subtitle: wi.acceptanceCriteria || wi.objective || '已完成并提交交付成果，等待最终验收确认',
        detailText,
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: wi.ownerId ? userNameById.get(wi.ownerId) || '未指定' : '未指定',
        projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '待验收',
        priority: wi.priority,
        evidenceCount: evCount,
        isOverdue,
        canDirectDecide: canApproveWork && this.security.canAcceptWorkItem(auth, wi),
        extractedAmountWan: extractAmountInWan(detailText),
      });
    }

    // 2. High-risk agent execution steps awaiting sign-off
    const executions = this.db.getExecutions();
    for (const ex of executions) {
      const parentWi = workItemById.get(ex.workItemId);
      if (!parentWi) continue;
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        const targetKey = `agent_step:${ex.id}:${st.id}`;
        seenKeys.add(targetKey);
        const detailText = [parentWi.title, st.title, st.logDetail || ''].filter(Boolean).join('\n');
        list.push({
          targetKey,
          targetKind: 'agent_step',
          targetId: ex.id,
          stepId: st.id,
          title: `${parentWi.title} — ${st.title}`,
          subtitle: st.logDetail || '涉及关键外部系统写操作，需审批确认后继续自动推进',
          detailText,
          sourceSystem: parentWi.sourceSystem || '自动流程',
          ownerName: parentWi.ownerId ? userNameById.get(parentWi.ownerId) || '系统协作' : '系统协作',
          projectName: parentWi.projectId ? projectNameById.get(parentWi.projectId) || '' : '',
          dateLabel: st.timestamp ? st.timestamp.slice(5, 16) : '待审批',
          priority: parentWi.priority,
          evidenceCount: parentWi.evidenceIds?.length || 0,
          isOverdue: Boolean(parentWi.dueDate && parentWi.dueDate < today),
          canDirectDecide: canApproveHighRisk && this.security.canControlExecution(auth, parentWi),
          extractedAmountWan: extractAmountInWan(detailText),
        });
      }
    }

    // 3. Cross-system workflow runs waiting for approval
    if (this.security.hasPermission(auth, 'workflow:read') || canApproveWorkflow) {
      const workflows = this.db.getWorkflows();
      const wfById = new Map(workflows.map((w) => [w.id, w]));
      for (const run of this.db.getWorkflowRuns()) {
        if (run.status !== '等待审批') continue;
        const targetKey = `workflow_approval:${run.id}`;
        seenKeys.add(targetKey);
        const wf = wfById.get(run.workflowId);
        const title = wf?.name || run.workflowName || '跨系统审批流程';
        const detailText = `${title}\n${wf?.description || ''}`;
        list.push({
          targetKey,
          targetKind: 'workflow_approval',
          targetId: run.id,
          title,
          subtitle: wf?.description || '跨系统流程已抵达管理审批节点，批准后将自动触发下游流转',
          detailText,
          sourceSystem: '跨系统流程',
          ownerName: '流程触发',
          projectName: '',
          dateLabel: run.startedAt ? run.startedAt.slice(5, 16) : '待审批',
          evidenceCount: 1,
          isOverdue: false,
          canDirectDecide: canApproveWorkflow,
          extractedAmountWan: extractAmountInWan(detailText),
        });
      }
    }

    // 4. Strategic discoveries awaiting evaluation
    if (this.security.hasPermission(auth, 'discovery:read')) {
      for (const d of this.db.getDiscoveries()) {
        if (d.status !== '待评估') continue;
        const targetKey = `discovery:${d.id}`;
        seenKeys.add(targetKey);
        const detailText = `${d.title}\n${d.problemSummary}`;
        list.push({
          targetKey,
          targetKind: 'discovery',
          targetId: d.id,
          title: d.title,
          subtitle: d.problemSummary,
          detailText,
          sourceSystem: '智能洞察',
          ownerName: '待定负责人',
          projectName: '',
          dateLabel: d.createdAt ? d.createdAt.slice(5, 16) : '待评估',
          evidenceCount: d.relatedSignalIds?.length || 0,
          isOverdue: false,
          canDirectDecide: false,
          extractedAmountWan: extractAmountInWan(detailText),
        });
      }
    }

    // 5. Remaining standalone approvals
    for (const ap of this.db.getApprovals()) {
      if (ap.status !== '待审批') continue;
      const key = `${ap.targetType}:${ap.targetId}`;
      if (seenKeys.has(key)) continue;
      const targetKey = `standalone:${ap.id}`;
      list.push({
        targetKey,
        targetKind: 'standalone',
        targetId: ap.id,
        title: ap.title,
        subtitle: '等待管理层核验并确认',
        detailText: ap.title,
        sourceSystem: '审批中心',
        ownerName: '待审批',
        projectName: '',
        dateLabel: ap.createdAt ? ap.createdAt.slice(5, 16) : '待审批',
        evidenceCount: 0,
        isOverdue: false,
        canDirectDecide: false,
        extractedAmountWan: extractAmountInWan(ap.title),
      });
    }

    return list;
  }

  private matchesRule(
    candidate: PendingApprovalCandidate,
    rule: PersonalApprovalRule
  ): { matched: boolean; matchedReasons: string[] } {
    const c = rule.conditions || {};
    const reasons: string[] = [];
    const haystack = `${candidate.title}\n${candidate.subtitle}\n${candidate.detailText}`.toLowerCase();

    if (c.approvalKinds && c.approvalKinds.length > 0) {
      if (!c.approvalKinds.includes(candidate.targetKind)) return { matched: false, matchedReasons: [] };
      reasons.push(`审批类型命中`);
    }

    if (c.sourceSystems && c.sourceSystems.length > 0) {
      const hitSrc = c.sourceSystems.some(
        (s) => candidate.sourceSystem.toLowerCase().includes(s.toLowerCase())
      );
      if (!hitSrc) return { matched: false, matchedReasons: [] };
      reasons.push(`来源「${candidate.sourceSystem}」匹配`);
    }

    if (c.priorities && c.priorities.length > 0) {
      if (!candidate.priority || !c.priorities.includes(candidate.priority)) {
        return { matched: false, matchedReasons: [] };
      }
      reasons.push(`优先级 ${candidate.priority} 匹配`);
    }

    if (c.titleKeywords && c.titleKeywords.length > 0) {
      const hitKw = c.titleKeywords.find((kw) => haystack.includes(kw.toLowerCase()));
      if (!hitKw) return { matched: false, matchedReasons: [] };
      reasons.push(`命中关键词「${hitKw}」`);
    }

    if (c.excludeKeywords && c.excludeKeywords.length > 0) {
      const hitEx = c.excludeKeywords.find((kw) => haystack.includes(kw.toLowerCase()));
      if (hitEx) return { matched: false, matchedReasons: [] };
      reasons.push(`已排除敏感词`);
    }

    if (c.amountMinWan !== null && c.amountMinWan !== undefined) {
      if (candidate.extractedAmountWan === null || candidate.extractedAmountWan < c.amountMinWan) {
        return { matched: false, matchedReasons: [] };
      }
      reasons.push(`识别金额 ${candidate.extractedAmountWan} 万元 ≥ ${c.amountMinWan} 万元`);
    }

    if (c.amountMaxWan !== null && c.amountMaxWan !== undefined) {
      if (candidate.extractedAmountWan !== null && candidate.extractedAmountWan > c.amountMaxWan) {
        return { matched: false, matchedReasons: [] };
      }
      reasons.push(
        candidate.extractedAmountWan !== null
          ? `金额 ${candidate.extractedAmountWan} 万元 ≤ ${c.amountMaxWan} 万元`
          : `未超 ${c.amountMaxWan} 万元限额`
      );
    }

    if (c.missingEvidenceOnly === true) {
      if (candidate.evidenceCount > 0) return { matched: false, matchedReasons: [] };
      reasons.push(`未提交交付佐证材料`);
    }

    if (c.requireEvidence === true) {
      if (candidate.evidenceCount <= 0) return { matched: false, matchedReasons: [] };
      reasons.push(`已附 ${candidate.evidenceCount} 份佐证材料`);
    }

    if (c.overdueOnly === true) {
      if (!candidate.isOverdue) return { matched: false, matchedReasons: [] };
      reasons.push(`事项已超期`);
    }

    return { matched: reasons.length > 0, matchedReasons: reasons };
  }

  /**
   * Evaluates all pending approvals against the user's personal rules + optional real LLM preferences.
   */
  public async runPreReview(
    auth: AuthContext,
    options?: { useAi?: boolean; persistHits?: boolean }
  ): Promise<PersonalApprovalPreReviewResponse> {
    const { profile, rules } = this.getOrInitProfileAndRules(auth);
    const candidates = this.collectPendingCandidates(auth);
    const activeRules = profile.enabled
      ? rules.filter((r) => r.enabled).toSorted((a, b) => a.priority - b.priority)
      : [];
    const now = nowTimestamp();
    const shouldPersistHits = options?.persistHits !== false;

    const evaluatedMap = new Map<string, PersonalApprovalPreReviewItem>();
    const unmatchedForAi: PendingApprovalCandidate[] = [];
    let ruleMatchedCount = 0;

    for (const cand of candidates) {
      const riskFlags: string[] = [];
      if (cand.priority === 'P0') riskFlags.push('P0紧急');
      if (cand.targetKind === 'agent_step') riskFlags.push('外部系统写操作');
      if (cand.targetKind === 'discovery') riskFlags.push('立项需七要素');
      if (cand.targetKind === 'work_acceptance' && cand.evidenceCount === 0) {
        riskFlags.push('缺交付佐证');
      }
      if (cand.isOverdue) riskFlags.push('已超期');
      if (cand.extractedAmountWan !== null) {
        riskFlags.push(`识别金额 ${cand.extractedAmountWan} 万元`);
      }

      let matchedRule: PersonalApprovalRule | null = null;
      let matchedReasons: string[] = [];
      for (const rule of activeRules) {
        const res = this.matchesRule(cand, rule);
        if (res.matched) {
          matchedRule = rule;
          matchedReasons = res.matchedReasons;
          break;
        }
      }

      if (matchedRule) {
        ruleMatchedCount++;
        if (shouldPersistHits) {
          this.db.incrementPersonalApprovalRuleHit(matchedRule.id, now);
        }

        let finalDecision = matchedRule.decision;
        let reasonText = `命中个人规则「${matchedRule.name}」（${matchedReasons.join('，')}）。`;

        // Personal safety guardrails on suggest_approve
        if (
          finalDecision === 'suggest_approve' &&
          cand.extractedAmountWan !== null &&
          cand.extractedAmountWan > profile.autoApproveMaxAmountWan
        ) {
          finalDecision = 'must_review';
          reasonText = `虽命中「${matchedRule.name}」，但识别金额 ${cand.extractedAmountWan} 万元超过您的个人免亲审上限（${profile.autoApproveMaxAmountWan} 万元），已自动升级为「必须亲审」。`;
          riskFlags.push('超个人金额上限');
        } else if (
          finalDecision === 'suggest_approve' &&
          profile.requireEvidenceForAcceptance &&
          cand.targetKind === 'work_acceptance' &&
          cand.evidenceCount === 0
        ) {
          finalDecision = 'suggest_reject';
          reasonText = `您开启了「成果验收必须附佐证」底线开关，该项尚未提交佐证材料，已自动转为「建议退回」。`;
        } else if (finalDecision === 'suggest_approve' && !cand.canDirectDecide) {
          finalDecision = 'must_review';
          reasonText = `${reasonText} 但该类型审批需进入业务详情补齐要素或核验权限，已归入「必须亲审」。`;
        }

        const suggestedNote =
          matchedRule.suggestedNote ||
          (finalDecision === 'suggest_approve'
            ? profile.defaultApproveNote
            : finalDecision === 'suggest_reject'
              ? profile.defaultRejectNote
              : '');

        evaluatedMap.set(cand.targetKey, {
          targetKey: cand.targetKey,
          targetKind: cand.targetKind,
          targetId: cand.targetId,
          stepId: cand.stepId,
          title: cand.title,
          subtitle: cand.subtitle,
          sourceSystem: cand.sourceSystem,
          ownerName: cand.ownerName,
          projectName: cand.projectName,
          dateLabel: cand.dateLabel,
          priority: cand.priority,
          evidenceCount: cand.evidenceCount,
          canDirectDecide: cand.canDirectDecide,
          decision: finalDecision,
          engineSource: 'rule',
          matchedRuleId: matchedRule.id,
          matchedRuleName: matchedRule.name,
          reason: reasonText,
          suggestedNote,
          confidence: 0.96,
          riskFlags,
          extractedAmountWan: cand.extractedAmountWan,
          reviewedAt: now,
        });
      } else {
        unmatchedForAi.push(cand);
        const fallbackDecision: PersonalApprovalDecision =
          !cand.canDirectDecide && profile.fallbackDecision === 'suggest_approve'
            ? 'must_review'
            : profile.fallbackDecision;
        evaluatedMap.set(cand.targetKey, {
          targetKey: cand.targetKey,
          targetKind: cand.targetKind,
          targetId: cand.targetId,
          stepId: cand.stepId,
          title: cand.title,
          subtitle: cand.subtitle,
          sourceSystem: cand.sourceSystem,
          ownerName: cand.ownerName,
          projectName: cand.projectName,
          dateLabel: cand.dateLabel,
          priority: cand.priority,
          evidenceCount: cand.evidenceCount,
          canDirectDecide: cand.canDirectDecide,
          decision: fallbackDecision,
          engineSource: 'fallback',
          matchedRuleId: null,
          matchedRuleName: null,
          reason: profile.enabled
            ? '未命中已启用的个人结构化规则，按兜底策略处理（可在批复后一键沉淀为新规则）。'
            : '个人审批代理当前处于暂停状态，所有事项均保留为您亲自审阅。',
          suggestedNote:
            fallbackDecision === 'suggest_approve'
              ? profile.defaultApproveNote
              : fallbackDecision === 'suggest_reject'
                ? profile.defaultRejectNote
                : '',
          confidence: 0.7,
          riskFlags,
          extractedAmountWan: cand.extractedAmountWan,
          reviewedAt: now,
        });
      }
    }

    // Optional Real LLM Preference Pre-Review on unmatched items
    let aiEvaluatedCount = 0;
    let aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed' = 'skipped';
    let aiMessage = '本次仅执行确定性个人规则引擎预审';

    if (options?.useAi && profile.enabled) {
      if (!this.llm.getStatus().configured) {
        aiStatus = 'not_configured';
        aiMessage =
          '服务端未配置大模型密钥，已严格保持 Fail-Closed，仅使用确定性规则库完成预审（绝不伪造 AI 意见）。';
      } else if (unmatchedForAi.length === 0) {
        aiStatus = 'completed';
        aiMessage = '全部待审批事项已由您的确定性规则库精准命中，无需消耗额外 AI 研判。';
      } else if (!profile.plainLanguagePreferences.trim()) {
        aiStatus = 'skipped';
        aiMessage = '您尚未填写大白话审批偏好，未触发 AI 语义补充预审。';
      } else {
        try {
          const llmRes = await this.llm.generateJson<{
            evaluations: Array<{
              targetKey: string;
              decision: string;
              reason: string;
              suggestedNote: string;
              confidence: number;
            }>;
          }>({
            systemInstruction:
              '你是企业领导的专属个人审批代理。请严格按照领导写下的「个人大白话审批习惯」和金额/佐证底线，' +
              '对以下未命中硬规则的待审批事项逐条给出预审分类（suggest_approve / suggest_reject / must_review）、中文理由和建议批示意见。' +
              '原则：宁可保守归入 must_review，也绝不把高风险或信息不全的事项误判为 suggest_approve。',
            userPrompt: JSON.stringify(
              {
                leaderPreferences: profile.plainLanguagePreferences,
                autoApproveMaxAmountWan: profile.autoApproveMaxAmountWan,
                requireEvidenceForAcceptance: profile.requireEvidenceForAcceptance,
                pendingItems: unmatchedForAi.slice(0, 20).map((c) => ({
                  targetKey: c.targetKey,
                  targetKind: c.targetKind,
                  title: c.title,
                  subtitle: c.subtitle,
                  sourceSystem: c.sourceSystem,
                  priority: c.priority || '未标注',
                  evidenceCount: c.evidenceCount,
                  isOverdue: c.isOverdue,
                  extractedAmountWan: c.extractedAmountWan,
                  canDirectDecide: c.canDirectDecide,
                })),
              },
              null,
              2
            ),
            responseSchema: LLM_PRE_REVIEW_SCHEMA,
          });

          for (const ev of llmRes.data.evaluations || []) {
            const existing = evaluatedMap.get(ev.targetKey);
            if (!existing) continue;
            let dec: PersonalApprovalDecision = VALID_DECISIONS.has(ev.decision as PersonalApprovalDecision)
              ? (ev.decision as PersonalApprovalDecision)
              : 'must_review';
            if (dec === 'suggest_approve' && !existing.canDirectDecide) {
              dec = 'must_review';
            }
            if (
              dec === 'suggest_approve' &&
              existing.extractedAmountWan !== null &&
              existing.extractedAmountWan > profile.autoApproveMaxAmountWan
            ) {
              dec = 'must_review';
            }
            evaluatedMap.set(ev.targetKey, {
              ...existing,
              decision: dec,
              engineSource: 'llm_preference',
              reason: `[AI 语义预审 · ${llmRes.model}] ${String(ev.reason || '').trim()}`,
              suggestedNote:
                String(ev.suggestedNote || '').trim() ||
                (dec === 'suggest_approve'
                  ? profile.defaultApproveNote
                  : dec === 'suggest_reject'
                    ? profile.defaultRejectNote
                    : ''),
              confidence: Math.min(0.99, Math.max(0.5, Number(ev.confidence) || 0.82)),
            });
            aiEvaluatedCount++;
          }
          aiStatus = 'completed';
          aiMessage = `已联合模型 ${llmRes.model} 对 ${aiEvaluatedCount} 项未命中硬规则的事项完成语义预审。`;
        } catch (err) {
          aiStatus = 'failed';
          aiMessage = `AI 语义补充预审调用失败（${err instanceof Error ? err.message : String(err)}），已自动保留确定性规则库结果。`;
        }
      }
    }

    const items = Array.from(evaluatedMap.values());
    this.db.savePersonalApprovalReviews(
      auth.user.id,
      items.map((i) => ({
        targetKey: i.targetKey,
        targetKind: i.targetKind,
        targetId: i.targetId,
        decision: i.decision,
        engineSource: i.engineSource,
        matchedRuleId: i.matchedRuleId,
        matchedRuleName: i.matchedRuleName,
        reason: i.reason,
        suggestedNote: i.suggestedNote,
        confidence: i.confidence,
        riskFlags: i.riskFlags,
        extractedAmountWan: i.extractedAmountWan,
        reviewedAt: i.reviewedAt,
      }))
    );

    const refreshedRules = this.db.getPersonalApprovalRules(auth.user.id);
    const suggestApproveCount = items.filter((i) => i.decision === 'suggest_approve').length;
    const suggestRejectCount = items.filter((i) => i.decision === 'suggest_reject').length;
    const mustReviewCount = items.filter((i) => i.decision === 'must_review').length;

    return {
      profile,
      rules: refreshedRules,
      summary: {
        totalPending: items.length,
        suggestApproveCount,
        suggestRejectCount,
        mustReviewCount,
        ruleMatchedCount,
        aiEvaluatedCount,
        aiStatus,
        aiMessage,
        reviewedAt: now,
      },
      items,
    };
  }

  /**
   * Executes real batch approval or rejection across authorized pending targets,
   * reusing all server-side RBAC, data-scope, seven-elements, and immutable audit controls.
   */
  public async batchDecide(
    auth: AuthContext,
    params: {
      action: 'approve' | 'reject';
      items: PersonalApprovalBatchDecideItemInput[];
      noteOverride?: string;
    }
  ): Promise<PersonalApprovalBatchDecideResult> {
    if (params.action !== 'approve' && params.action !== 'reject') {
      throw new Error('批量操作类型必须为 approve 或 reject');
    }
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw new Error('请至少勾选 1 项待审批事项');
    }
    if (params.items.length > 50) {
      throw new Error('单次批量签批最多支持 50 项');
    }

    const { profile } = this.getOrInitProfileAndRules(auth);
    const approved = params.action === 'approve';
    const defaultNote = approved ? profile.defaultApproveNote : profile.defaultRejectNote;
    const globalNote = String(params.noteOverride || '').trim();
    const results: PersonalApprovalBatchDecideResult['results'] = [];

    for (const item of params.items) {
      const kind = item.targetKind;
      const targetId = String(item.targetId || '').trim();
      const stepId = item.stepId ? String(item.stepId).trim() : undefined;
      const targetKey =
        kind === 'agent_step' && stepId ? `${kind}:${targetId}:${stepId}` : `${kind}:${targetId}`;
      const note = String(item.note || '').trim() || globalNote || defaultNote;

      try {
        if (kind === 'work_acceptance') {
          if (!this.security.hasPermission(auth, 'workitem:accept')) {
            throw new Error('权限不足：当前角色缺少 workitem:accept 验收权限');
          }
          const wi = this.db.getWorkItems().find((w) => w.id === targetId);
          if (!wi) throw new Error('未找到对应工作事项');
          if (!this.security.canAcceptWorkItem(auth, wi)) {
            throw new Error('数据权限不足：无权验收该部门或项目的工作事项');
          }
          if (wi.status !== '待验收') {
            throw new Error(`当前状态为「${wi.status}」，已非待验收状态`);
          }
          const acceptCheck = validateSevenElements(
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
          if (!acceptCheck.valid) {
            throw new Error(formatSevenElementsError(acceptCheck, '任务七要素不完整，拒绝流转'));
          }
          const newStatus: WorkItemStatus = approved ? '已完成' : '进行中';
          this.runtime.assertStatusTransition(wi, newStatus);
          const ts = nowTimestamp();
          const evId = `EV-${300 + this.db.getEvidence().length + 1}`;
          this.db.upsertEvidence({
            id: evId,
            type: '验收记录',
            title: approved ? `审批代理批量验收通过：${wi.id}` : `审批代理批量验收退回：${wi.id}`,
            summary: note,
            sourceSystem: '人工提交',
            sourceExternalId: `BATCH-ACCEPT-${wi.id}`,
            createdAt: ts,
            createdBy: auth.user.name,
            relatedWorkItemId: wi.id,
          });
          const updated: WorkItem = {
            ...wi,
            status: newStatus,
            completedAt: approved ? todayIso() : undefined,
            acceptanceNote: note,
            acceptedBy: approved ? auth.user.name : undefined,
            acceptedAt: approved ? ts : undefined,
            evidenceIds: [...wi.evidenceIds, evId],
            lastUpdatedAt: ts,
          };
          this.db.upsertWorkItem(updated);
          for (const ap of this.db.getApprovals()) {
            if (ap.targetId === wi.id && ap.status === '待审批') {
              this.db.upsertApproval({
                ...ap,
                status: approved ? '已批准' : '已驳回',
                decidedAt: ts,
                comment: note,
              });
            }
          }
          this.security.recordAudit({
            actorType: 'human',
            actorId: auth.user.id,
            actorName: auth.user.name,
            category: '审批验收',
            entityType: 'WorkItem',
            entityId: wi.id,
            action: approved ? '通过个人审批代理批量验收通过' : '通过个人审批代理批量验收退回',
            result: '成功',
            detail: `${auth.user.name} 经「${profile.agentName}」批量${approved ? '批准通过' : '退回修改'}任务「${wi.title}」，批示：${note}`,
          });
          results.push({
            targetKey,
            targetKind: kind,
            targetId,
            ok: true,
            message: approved ? '已验收通过' : '已退回修改',
          });
        } else if (kind === 'agent_step') {
          if (!this.security.hasPermission(auth, 'agent:execute_high_risk')) {
            throw new Error('权限不足：当前角色缺少高风险步骤放行权限');
          }
          if (!stepId) throw new Error('缺少执行步骤编号 stepId');
          const ex = this.db.getExecutions().find((e) => e.id === targetId);
          if (!ex) throw new Error('未找到执行实例');
          const wi = this.db.getWorkItems().find((w) => w.id === ex.workItemId);
          if (!wi || !this.security.canControlExecution(auth, wi)) {
            throw new Error('权限不足：无权审批该执行实例的高风险步骤');
          }
          this.runtime.approveHighRiskStep({
            executionId: targetId,
            stepId,
            approved,
            comment: note,
            actorId: auth.user.id,
            actorName: auth.user.name,
          });
          results.push({
            targetKey,
            targetKind: kind,
            targetId,
            ok: true,
            message: approved ? '已批准放行执行' : '已驳回执行申请',
          });
        } else if (kind === 'workflow_approval') {
          if (!this.security.hasPermission(auth, 'workflow:approve')) {
            throw new Error('权限不足：当前角色缺少跨系统流程审批权限');
          }
          await this.workflowEngine.resolveWorkflowApproval({
            runId: targetId,
            approved,
            comment: note,
            actorId: auth.user.id,
            actorName: auth.user.name,
            actorRoleCode: auth.role.code,
          });
          results.push({
            targetKey,
            targetKind: kind,
            targetId,
            ok: true,
            message: approved ? '已放行跨系统流程' : '已驳回并终止流程',
          });
        } else {
          throw new Error('该类型审批（立项/独立审批）需进入详情页逐项核验，不支持盲批');
        }
      } catch (err) {
        results.push({
          targetKey,
          targetKind: kind,
          targetId,
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const succeededCount = results.filter((r) => r.ok).length;
    const failedCount = results.length - succeededCount;

    return {
      action: params.action,
      totalRequested: results.length,
      succeededCount,
      failedCount,
      results,
    };
  }
}
