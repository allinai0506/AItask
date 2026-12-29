import crypto from 'node:crypto';
import { Schema, Type } from '@google/genai';
import {
  ApprovalFieldOperator, ApprovalFieldPredicate, ApprovalFieldType, ApprovalRuleTier,
  ApprovalSystemCatalogEntry, ApprovalTargetKind,
  DelegatedApprovalActionDecision, DelegatedApprovalRunItemResult, DelegatedApprovalRunResult,
  EmbedPreReviewFeedbackAction,
  EmbedPreReviewLedgerEntry, EmbedPreReviewLedgerResponse, EmbedPreReviewRoiStats,
  PersonalApprovalBatchDecideItemInput, PersonalApprovalBatchDecideResult, PersonalApprovalDecision,
  PersonalApprovalDryRunResult, PersonalApprovalPreReviewItem, PersonalApprovalPreReviewResponse,
  PersonalApprovalProfile, PersonalApprovalRule, PersonalApprovalRuleConditions,
  PersonalApprovalRuleDraft, PaymentEvidenceInputItem, PaymentEvidenceReadStatus,
  PaymentEvidenceStatus, PaymentPreReviewEvidenceView, PaymentPreReviewResult,
  Priority, WorkItem, WorkItemStatus,
} from '../../src/types/domain';
import { WorkflowEngine } from '../connectors/connectorAndWorkflowEngine';
import type { WeaverOaService } from '../connectors/weaverOaService';
import { HAFlowDatabase } from '../db/database';
import { E9_MAX_OPINION_LENGTH, computeSha256Hex, normalizeOpinionText } from '../connectors/e9LoaderContract';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient, LLMConfigurationError } from '../llm/llmClient';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { PlatformAdminService } from '../platform/platformAdminService';
import { formatSevenElementsError, validateSevenElements } from '../skills/sevenElements';
import {
  buildApprovalProcessCatalog,
  canonicalizeSystemKey,
  evaluateFieldPredicate,
  extractStructuredFormFields,
  inferCandidateProcess,
  VALID_FIELD_OPERATORS,
} from './approvalProcessCatalog';
import { ExecutionRuntimeAndMasterAgent } from './executionRuntime';
import type { UnifiedElectronicFence } from './unifiedElectronicFence';

const VALID_DECISIONS = new Set<PersonalApprovalDecision>(['suggest_approve', 'suggest_reject', 'must_review']);
const VALID_KINDS = new Set<ApprovalTargetKind>(['work_acceptance', 'agent_step', 'workflow_approval', 'discovery', 'standalone']);
const VALID_PRIORITIES = new Set<Priority>(['P0', 'P1', 'P2', 'P3']);
const VALID_TIERS = new Set<ApprovalRuleTier>(['hard_guardrail', 'process_scoped', 'global_fallback']);
const VALID_FIELD_TYPES = new Set<ApprovalFieldType>(['number', 'enum', 'boolean', 'text']);

interface PendingApprovalCandidate {
  targetKey: string; targetKind: ApprovalTargetKind; targetId: string; stepId?: string;
  title: string; subtitle: string; detailText: string; sourceSystem: string;
  canonicalSystem: string; processId?: string; processName?: string; formName?: string;
  formFields: Record<string, string | number | boolean | null>;
  ownerName: string; projectName: string; dateLabel: string; priority?: Priority;
  evidenceCount: number; isOverdue: boolean; canDirectDecide: boolean; extractedAmountWan: number | null;
}

export function extractAmountInWan(text: string): number | null {
  if (!text) return null;
  let maxWan: number | null = null;
  for (const m of text.matchAll(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*万(?:元|块|rmb|cny)?/gi)) {
    const val = Number(String(m[1]).replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) maxWan = maxWan === null ? val : Math.max(maxWan, val);
  }
  for (const m of text.matchAll(/(?:¥|￥|RMB\s*|CNY\s*)(\d+(?:,\d{3})*(?:\.\d+)?)(?!\s*万)|(\d+(?:,\d{3})*(?:\.\d+)?)\s*元(?!\/)/gi)) {
    const raw = m[1] || m[2];
    if (!raw) continue;
    const val = Number(String(raw).replace(/,/g, ''));
    if (Number.isFinite(val) && val >= 100) {
      const wan = Math.round((val / 10000) * 10000) / 10000;
      maxWan = maxWan === null ? wan : Math.max(maxWan, wan);
    }
  }
  return maxWan;
}

const VALID_EVIDENCE_STATUSES = new Set<PaymentEvidenceStatus>([
  'available',
  'missing',
  'unreadable',
  'unauthorized',
  'unknown',
]);

const VALID_EVIDENCE_READ_STATUSES = new Set<PaymentEvidenceReadStatus>([
  'ok',
  'failed',
  'unauthorized',
  'unknown',
]);

function sanitizeSafeAuthorizedUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  // Reject control characters and backslashes that could bypass protocol checks
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return null;
  // Allow same-origin absolute path starting with single '/' (never protocol-relative '//')
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function formatPaymentAmount(amountYuan: number | null, amountWan: number | null): PaymentPreReviewResult['amount'] {
  if (amountYuan !== null && Number.isFinite(amountYuan) && amountYuan >= 0) {
    const yuan = Math.round(amountYuan * 100) / 100;
    const wan = Number((yuan / 10000).toFixed(4));
    return {
      yuan,
      wan,
      display: `${yuan.toLocaleString('zh-CN')} 元（${wan} 万元）`,
    };
  }
  if (amountWan !== null && Number.isFinite(amountWan) && amountWan >= 0) {
    const wan = Number(amountWan.toFixed(4));
    const yuan = Math.round(wan * 10000 * 100) / 100;
    return {
      yuan,
      wan,
      display: `${yuan.toLocaleString('zh-CN')} 元（${wan} 万元）`,
    };
  }
  return { yuan: null, wan: null, display: '未提供可信金额' };
}

function sanitizeStringArray(input: unknown, maxItems = 20, maxLen = 40): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    const s = String(item ?? '').trim();
    if (!s || s.length > maxLen || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeFieldPredicates(input: unknown): ApprovalFieldPredicate[] {
  if (!Array.isArray(input)) return [];
  const out: ApprovalFieldPredicate[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const fieldKey = String(obj.fieldKey || '').trim().slice(0, 64);
    const operator = String(obj.operator || '').trim() as ApprovalFieldOperator;
    if (!fieldKey || !VALID_FIELD_OPERATORS.has(operator)) continue;
    const fieldLabel = typeof obj.fieldLabel === 'string' ? obj.fieldLabel.trim().slice(0, 48) : undefined;
    const fieldType = VALID_FIELD_TYPES.has(obj.fieldType as ApprovalFieldType)
      ? (obj.fieldType as ApprovalFieldType)
      : undefined;

    let value: ApprovalFieldPredicate['value'];
    if (operator === 'is_true' || operator === 'is_false') {
      value = operator === 'is_true';
    } else if (operator === 'gt' || operator === 'gte' || operator === 'lt' || operator === 'lte') {
      const n = Number(obj.value);
      if (!Number.isFinite(n)) continue;
      value = n;
    } else if (operator === 'in' || operator === 'not_in') {
      const arr = Array.isArray(obj.value)
        ? sanitizeStringArray(obj.value, 15, 48)
        : sanitizeStringArray(String(obj.value ?? '').split(/[,，、;]+/), 15, 48);
      if (arr.length === 0) continue;
      value = arr;
    } else {
      const s = String(obj.value ?? '').trim().slice(0, 80);
      if (!s) continue;
      value = s;
    }

    out.push({ fieldKey, ...(fieldLabel ? { fieldLabel } : {}), ...(fieldType ? { fieldType } : {}), operator, value });
    if (out.length >= 12) break;
  }
  return out;
}

export function hasEffectiveRuleTrigger(c: PersonalApprovalRuleConditions): boolean {
  return Boolean(
    (c.approvalKinds && c.approvalKinds.length > 0) ||
    (c.sourceSystems && c.sourceSystems.length > 0) ||
    (c.processIds && c.processIds.length > 0) ||
    (c.processNames && c.processNames.length > 0) ||
    (c.fieldPredicates && c.fieldPredicates.length > 0) ||
    (c.priorities && c.priorities.length > 0) ||
    (c.titleKeywords && c.titleKeywords.length > 0) ||
    (c.excludeKeywords && c.excludeKeywords.length > 0) ||
    c.amountMinWan != null ||
    c.amountMaxWan != null ||
    c.requireEvidence === true ||
    c.missingEvidenceOnly === true ||
    c.overdueOnly === true
  );
}

export function resolveRuleTier(rule: Pick<PersonalApprovalRule, 'decision' | 'priority' | 'conditions'>): ApprovalRuleTier {
  const explicit = rule.conditions?.ruleTier;
  if (explicit && VALID_TIERS.has(explicit)) return explicit;
  if (
    (rule.conditions?.processIds && rule.conditions.processIds.length > 0) ||
    (rule.conditions?.processNames && rule.conditions.processNames.length > 0) ||
    (rule.conditions?.sourceSystems && rule.conditions.sourceSystems.length > 0)
  ) {
    return 'process_scoped';
  }
  if (rule.decision === 'must_review' && rule.priority <= 20) return 'hard_guardrail';
  return 'global_fallback';
}

function tierRank(tier: ApprovalRuleTier): number {
  return tier === 'hard_guardrail' ? 0 : tier === 'process_scoped' ? 1 : 2;
}

export function normalizeRuleConditions(raw: unknown): PersonalApprovalRuleConditions {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const ruleTier = VALID_TIERS.has(obj.ruleTier as ApprovalRuleTier) ? (obj.ruleTier as ApprovalRuleTier) : undefined;
  const approvalKinds = sanitizeStringArray(obj.approvalKinds, 10, 32).filter((k): k is ApprovalTargetKind => VALID_KINDS.has(k as ApprovalTargetKind));
  const sourceSystems = sanitizeStringArray(obj.sourceSystems, 15, 40);
  const processIds = sanitizeStringArray(obj.processIds, 20, 80);
  const processNames = sanitizeStringArray(obj.processNames, 20, 60);
  const formName = typeof obj.formName === 'string' ? obj.formName.trim().slice(0, 60) : '';
  const fieldLogic = obj.fieldLogic === 'any' ? 'any' : obj.fieldLogic === 'all' ? 'all' : undefined;
  const fieldPredicates = sanitizeFieldPredicates(obj.fieldPredicates);
  const priorities = sanitizeStringArray(obj.priorities, 5, 10).filter((p): p is Priority => VALID_PRIORITIES.has(p as Priority));
  const titleKeywords = sanitizeStringArray(obj.titleKeywords, 20, 40);
  const excludeKeywords = sanitizeStringArray(obj.excludeKeywords, 20, 40);
  const numOrNull = (v: unknown) => (v !== null && v !== undefined && v !== '' ? Number(v) : null);
  const amountMinWan = numOrNull(obj.amountMinWan);
  const amountMaxWan = numOrNull(obj.amountMaxWan);
  const conditions: PersonalApprovalRuleConditions = {};
  if (ruleTier) conditions.ruleTier = ruleTier;
  if (approvalKinds.length > 0) conditions.approvalKinds = approvalKinds;
  if (sourceSystems.length > 0) conditions.sourceSystems = sourceSystems;
  if (processIds.length > 0) conditions.processIds = processIds;
  if (processNames.length > 0) conditions.processNames = processNames;
  if (formName) conditions.formName = formName;
  if (fieldPredicates.length > 0) {
    conditions.fieldPredicates = fieldPredicates;
    conditions.fieldLogic = fieldLogic || 'all';
  }
  if (priorities.length > 0) conditions.priorities = priorities;
  if (titleKeywords.length > 0) conditions.titleKeywords = titleKeywords;
  if (excludeKeywords.length > 0) conditions.excludeKeywords = excludeKeywords;
  if (amountMinWan !== null && Number.isFinite(amountMinWan) && amountMinWan >= 0) conditions.amountMinWan = amountMinWan;
  if (amountMaxWan !== null && Number.isFinite(amountMaxWan) && amountMaxWan >= 0) conditions.amountMaxWan = amountMaxWan;
  if (typeof obj.requireEvidence === 'boolean') conditions.requireEvidence = obj.requireEvidence;
  if (typeof obj.missingEvidenceOnly === 'boolean') conditions.missingEvidenceOnly = obj.missingEvidenceOnly;
  if (typeof obj.overdueOnly === 'boolean') conditions.overdueOnly = obj.overdueOnly;
  return conditions;
}

function buildStarterRules(userId: string): PersonalApprovalRule[] {
  const ts = nowTimestamp();
  const defs: Array<[string, string, string, number, PersonalApprovalDecision, PersonalApprovalRuleConditions, string]> = [
    ['highrisk', '高风险外呼放行、立项与 P0 紧急项必须亲审', '涉及外部系统写操作、战略立项评估或 P0 紧急事项，始终留给我亲自把关', 10, 'must_review', { approvalKinds: ['agent_step', 'discovery'] }, ''],
    ['p0-guard', 'P0 最高优先级事项必须亲审', '凡标记为 P0 的关键事项无论来源，均需由我亲自核验', 15, 'must_review', { priorities: ['P0'] }, ''],
    ['no-evidence', '缺少交付佐证材料的验收申请建议退回', '成果验收类审批若未提交任何交付佐证材料，建议直接退回责任人补齐材料后再提', 20, 'suggest_reject', { approvalKinds: ['work_acceptance'], missingEvidenceOnly: true }, '未见交付成果佐证材料，请补充验收附件或关键产出说明后重新提报'],
    ['money-guard', '涉及大额资金/合同/采购/报价条款必须亲审', '标题或内容出现合同、付款、采购、预算、报价、赔付等敏感词或金额 ≥ 10 万元，必须亲自审阅', 30, 'must_review', { titleKeywords: ['合同', '付款', '采购', '预算', '报价', '赔付', '结算'] }, ''],
    ['routine-accept', '常规成果验收且已提交佐证材料建议通过', 'P1/P2/P3 级成果验收，已上传佐证且不含敏感资金关键词，符合我的审批习惯，建议快速通过', 60, 'suggest_approve', { approvalKinds: ['work_acceptance'], priorities: ['P1', 'P2', 'P3'], requireEvidence: true, excludeKeywords: ['合同', '付款', '采购', '预算', '报价', '赔付', '解约'] }, '已核验交付佐证材料齐全，符合验收标准，批准通过'],
    ['routine-workflow', '常规跨系统协同流程审批建议放行', '标准跨系统业务流程放行节点，不含资金或删除类敏感词时建议批量放行', 70, 'suggest_approve', { approvalKinds: ['workflow_approval'], excludeKeywords: ['付款', '退款', '删除', '解约', '合同'] }, '常规跨系统协同节点符合放行标准，同意继续流转'],
  ];
  return defs.map(([suffix, name, description, priority, decision, conditions, suggestedNote]) => ({
    id: `par-${userId}-${suffix}`, userId, name, description, enabled: true, priority, decision, conditions,
    suggestedNote, hitCount: 0, lastHitAt: null, sourceOrigin: 'default_template', createdAt: ts, updatedAt: ts,
  }));
}

const STR_ARR: Schema = { type: Type.ARRAY, items: { type: Type.STRING } };
const COMPILE_RULES_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING, description: '对领导大白话偏好的精炼概括' },
    rules: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING }, description: { type: Type.STRING }, priority: { type: Type.NUMBER },
          decision: { type: Type.STRING, description: '必须为 suggest_approve | suggest_reject | must_review 之一' },
          suggestedNote: { type: Type.STRING },
          ruleTier: { type: Type.STRING, description: 'hard_guardrail | process_scoped | global_fallback' },
          approvalKinds: STR_ARR, sourceSystems: STR_ARR, processIds: STR_ARR, processNames: STR_ARR,
          fieldLogic: { type: Type.STRING, description: 'all 或 any' },
          fieldPredicates: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                fieldKey: { type: Type.STRING },
                fieldLabel: { type: Type.STRING },
                operator: { type: Type.STRING },
                value: { type: Type.STRING },
              },
              required: ['fieldKey', 'operator'],
            },
          },
          priorities: STR_ARR, titleKeywords: STR_ARR, excludeKeywords: STR_ARR,
          amountMinWan: { type: Type.NUMBER, nullable: true }, amountMaxWan: { type: Type.NUMBER, nullable: true },
          requireEvidence: { type: Type.BOOLEAN, nullable: true }, missingEvidenceOnly: { type: Type.BOOLEAN, nullable: true },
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
          decision: { type: Type.STRING, description: '必须为 suggest_approve | suggest_reject | must_review 之一' },
          reason: { type: Type.STRING }, suggestedNote: { type: Type.STRING }, confidence: { type: Type.NUMBER },
        },
        required: ['targetKey', 'decision', 'reason', 'suggestedNote', 'confidence'],
      },
    },
  },
  required: ['evaluations'],
};

export class PersonalApprovalAgentService {
  private readOnlyPreReviewCache = new Map<string, { mv: number; rv: number; today: string; value: PersonalApprovalPreReviewResponse }>();
  private electronicFence?: UnifiedElectronicFence;
  private weaverOaService?: WeaverOaService;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly security: SecurityService,
    private readonly runtime: ExecutionRuntimeAndMasterAgent,
    private readonly workflowEngine: WorkflowEngine,
    private readonly platformAdmin?: PlatformAdminService
  ) {}

  public attachElectronicFence(fence: UnifiedElectronicFence) {
    this.electronicFence = fence;
  }

  public attachWeaverOaService(weaverOa: WeaverOaService) {
    this.weaverOaService = weaverOa;
  }

  private auditApproval(auth: AuthContext, entityType: 'System' | 'WorkItem', entityId: string, action: string, detail: string) {
    this.security.recordAudit({
      actorType: 'human', actorId: auth.user.id, actorName: auth.user.name,
      category: '审批验收', entityType, entityId, action, result: '成功', detail,
    });
  }

  public getOrInitProfileAndRules(auth: AuthContext): { profile: PersonalApprovalProfile; rules: PersonalApprovalRule[] } {
    const userId = auth.user.id;
    let profile = this.db.getPersonalApprovalProfile(userId);
    let rules = this.db.getPersonalApprovalRules(userId);
    if (!profile || rules.length === 0) {
      this.db.runInTransaction(() => {
        if (!profile) {
          profile = this.db.upsertPersonalApprovalProfile({
            userId, enabled: true, agentName: `${auth.user.name}的审批代理`, autonomyMode: 'batch_confirm',
            plainLanguagePreferences: '1. 常规验收若已上传交付佐证且不涉及合同、付款、采购预算，可以归入「建议通过」方便我一键批量批复；\n2. 没附任何交付佐证材料的验收申请直接归入「建议退回」；\n3. 涉及大额资金（超过 5 万元）、外部系统写操作、P0 紧急项和战略立项的，一律放进「必须亲审」留给我亲自把关。',
            fallbackDecision: 'must_review', autoApproveMaxAmountWan: 5, requireEvidenceForAcceptance: true,
            defaultApproveNote: '已按个人审批标准复核通过',
            defaultRejectNote: '材料或条件暂未满足审批要求，请补充完善后重新提报',
            updatedAt: nowTimestamp(),
          });
        }
        if (rules.length === 0) {
          for (const r of buildStarterRules(userId)) this.db.upsertPersonalApprovalRule(r);
        }
      });
      rules = this.db.getPersonalApprovalRules(userId);
    }
    return { profile: profile!, rules };
  }

  public updateProfile(auth: AuthContext, patch: Partial<Omit<PersonalApprovalProfile, 'userId' | 'updatedAt'>>): PersonalApprovalProfile {
    const { profile: current } = this.getOrInitProfileAndRules(auth);
    const agentName = patch.agentName !== undefined ? String(patch.agentName).trim().slice(0, 40) : current.agentName;
    if (!agentName) throw new Error('审批代理名称不能为空');
    const maxAmount = patch.autoApproveMaxAmountWan !== undefined ? Number(patch.autoApproveMaxAmountWan) : current.autoApproveMaxAmountWan;
    if (!Number.isFinite(maxAmount) || maxAmount < 0 || maxAmount > 100000) throw new Error('个人免亲审金额上限须在 0 ~ 100000 万元之间');
    const updated = this.db.upsertPersonalApprovalProfile({
      userId: auth.user.id,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      agentName,
      autonomyMode:
        patch.autonomyMode === 'suggest_only' ||
        patch.autonomyMode === 'batch_confirm' ||
        patch.autonomyMode === 'delegated_auto'
          ? patch.autonomyMode
          : current.autonomyMode,
      plainLanguagePreferences: patch.plainLanguagePreferences !== undefined ? String(patch.plainLanguagePreferences).trim().slice(0, 3000) : current.plainLanguagePreferences,
      fallbackDecision: patch.fallbackDecision && VALID_DECISIONS.has(patch.fallbackDecision) ? patch.fallbackDecision : current.fallbackDecision,
      autoApproveMaxAmountWan: Math.round(maxAmount * 100) / 100,
      requireEvidenceForAcceptance: patch.requireEvidenceForAcceptance !== undefined ? Boolean(patch.requireEvidenceForAcceptance) : current.requireEvidenceForAcceptance,
      defaultApproveNote: patch.defaultApproveNote !== undefined ? String(patch.defaultApproveNote).trim().slice(0, 200) || current.defaultApproveNote : current.defaultApproveNote,
      defaultRejectNote: patch.defaultRejectNote !== undefined ? String(patch.defaultRejectNote).trim().slice(0, 200) || current.defaultRejectNote : current.defaultRejectNote,
      updatedAt: nowTimestamp(),
    });
    this.auditApproval(auth, 'System', `approval-agent:${auth.user.id}`, '更新个人审批代理偏好配置', `${auth.user.name} 更新个人审批代理「${updated.agentName}」（启用=${updated.enabled}，模式=${updated.autonomyMode}，免亲审金额上限=${updated.autoApproveMaxAmountWan}万元，兜底=${updated.fallbackDecision}）。`);
    return updated;
  }

  public createRule(auth: AuthContext, input: {
    name: string; description?: string; enabled?: boolean; priority?: number; decision: PersonalApprovalDecision;
    conditions: PersonalApprovalRuleConditions; suggestedNote?: string; sourceOrigin?: PersonalApprovalRule['sourceOrigin'];
  }): PersonalApprovalRule {
    this.getOrInitProfileAndRules(auth);
    const name = String(input.name || '').trim();
    if (!name || name.length > 80) throw new Error('规则名称不能为空且不超过 80 字');
    if (!VALID_DECISIONS.has(input.decision)) throw new Error('规则判定必须为 suggest_approve、suggest_reject 或 must_review');
    const conditions = normalizeRuleConditions(input.conditions);
    if (!hasEffectiveRuleTrigger(conditions)) throw new Error('请至少配置 1 项触发条件（如关联业务系统、业务流程、表单字段条件、优先级、关键词、金额区间或佐证要求）');
    const ts = nowTimestamp();
    const saved = this.db.upsertPersonalApprovalRule({
      id: `par-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
      userId: auth.user.id, name, description: String(input.description || '').trim().slice(0, 300),
      enabled: input.enabled !== false, priority: Math.min(999, Math.max(1, Math.round(Number(input.priority ?? 50)))),
      decision: input.decision, conditions, suggestedNote: String(input.suggestedNote || '').trim().slice(0, 200),
      hitCount: 0, lastHitAt: null, sourceOrigin: input.sourceOrigin || 'manual', createdAt: ts, updatedAt: ts,
    });
    this.auditApproval(auth, 'System', saved.id, saved.sourceOrigin === 'distilled' ? '从审批批复一键沉淀个人审批规则' : '新增个人审批规则', `${auth.user.name} 新增规则「${saved.name}」（优先级 ${saved.priority}，判定 ${saved.decision}，来源 ${saved.sourceOrigin}）。`);
    return saved;
  }

  public updateRule(auth: AuthContext, ruleId: string, patch: Partial<{
    name: string; description: string; enabled: boolean; priority: number; decision: PersonalApprovalDecision;
    conditions: PersonalApprovalRuleConditions; suggestedNote: string;
  }>): PersonalApprovalRule {
    const existing = this.db.getPersonalApprovalRuleById(ruleId);
    if (!existing) throw new Error('未找到指定的个人审批规则');
    if (existing.userId !== auth.user.id) throw new Error('权限不足：仅可管理本人名下的个人审批规则');
    const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!name || name.length > 80) throw new Error('规则名称不能为空且不超过 80 字');
    const decision = patch.decision ?? existing.decision;
    if (!VALID_DECISIONS.has(decision)) throw new Error('无效的规则判定类型');
    const conditions = patch.conditions !== undefined ? normalizeRuleConditions(patch.conditions) : existing.conditions;
    if (!hasEffectiveRuleTrigger(conditions)) throw new Error('规则至少需保留 1 项触发条件');
    const saved = this.db.upsertPersonalApprovalRule({
      ...existing, name, decision, conditions,
      priority: patch.priority !== undefined ? Math.min(999, Math.max(1, Math.round(Number(patch.priority)))) : existing.priority,
      description: patch.description !== undefined ? String(patch.description).trim().slice(0, 300) : existing.description,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
      suggestedNote: patch.suggestedNote !== undefined ? String(patch.suggestedNote).trim().slice(0, 200) : existing.suggestedNote,
      updatedAt: nowTimestamp(),
    });
    this.auditApproval(auth, 'System', saved.id, '更新个人审批规则', `${auth.user.name} 更新规则「${saved.name}」（启用=${saved.enabled}，优先级=${saved.priority}，判定=${saved.decision}）。`);
    return saved;
  }

  public deleteRule(auth: AuthContext, ruleId: string): void {
    const existing = this.db.getPersonalApprovalRuleById(ruleId);
    if (!existing) throw new Error('未找到指定的个人审批规则');
    if (existing.userId !== auth.user.id) throw new Error('权限不足：仅可删除本人名下的个人审批规则');
    this.db.deletePersonalApprovalRule(ruleId);
    this.auditApproval(auth, 'System', existing.id, '删除个人审批规则', `${auth.user.name} 删除个人审批规则「${existing.name}」。`);
  }

  public getProcessCatalog(_auth: AuthContext): { systems: ApprovalSystemCatalogEntry[] } {
    return { systems: buildApprovalProcessCatalog(this.db) };
  }

  public dryRunRule(
    auth: AuthContext,
    input: {
      id?: string;
      name?: string;
      priority?: number;
      decision: PersonalApprovalDecision;
      conditions: PersonalApprovalRuleConditions;
    }
  ): PersonalApprovalDryRunResult {
    const { rules } = this.getOrInitProfileAndRules(auth);
    const decision: PersonalApprovalDecision = VALID_DECISIONS.has(input.decision) ? input.decision : 'must_review';
    const conditions = normalizeRuleConditions(input.conditions);
    const priority = Math.min(999, Math.max(1, Math.round(Number(input.priority ?? 30))));
    const draftRule: PersonalApprovalRule = {
      id: input.id || '__draft__',
      userId: auth.user.id,
      name: String(input.name || '待保存规则').trim() || '待保存规则',
      description: '',
      enabled: true,
      priority,
      decision,
      conditions,
      suggestedNote: '',
      hitCount: 0,
      lastHitAt: null,
      sourceOrigin: 'manual',
      createdAt: '',
      updatedAt: '',
    };

    const candidates = this.collectPendingCandidates(auth);
    if (!hasEffectiveRuleTrigger(conditions)) {
      return { totalCandidates: candidates.length, matchedCount: 0, matchedItems: [], conflicts: [] };
    }

    const otherEnabledRules = rules
      .filter((r) => r.enabled && r.id !== draftRule.id)
      .toSorted((a, b) => tierRank(resolveRuleTier(a)) - tierRank(resolveRuleTier(b)) || a.priority - b.priority);
    const compiledOthers = otherEnabledRules.map((r) => this.compileRule(r));
    const compiledDraft = this.compileRule(draftRule);
    const draftTierRank = tierRank(resolveRuleTier(draftRule));

    const matchedItems: PersonalApprovalDryRunResult['matchedItems'] = [];
    for (const cand of candidates) {
      const haystackLower = `${cand.title}\n${cand.subtitle}\n${cand.detailText}`.toLowerCase();
      const sourceSystemLower = cand.sourceSystem.toLowerCase();
      const draftMatch = this.matchesCompiledRule(cand, haystackLower, sourceSystemLower, compiledDraft);
      if (!draftMatch.matched) continue;

      let currentMatched: PersonalApprovalRule | null = null;
      for (const cr of compiledOthers) {
        if (this.matchesCompiledRule(cand, haystackLower, sourceSystemLower, cr).matched) {
          currentMatched = cr.rule;
          break;
        }
      }
      const existingWins =
        currentMatched &&
        (tierRank(resolveRuleTier(currentMatched)) < draftTierRank ||
          (tierRank(resolveRuleTier(currentMatched)) === draftTierRank && currentMatched.priority < draftRule.priority));

      matchedItems.push({
        targetKey: cand.targetKey,
        title: cand.title,
        sourceSystem: cand.sourceSystem,
        processName: cand.processName,
        currentDecision: currentMatched ? currentMatched.decision : 'must_review',
        currentMatchedRuleName: currentMatched ? currentMatched.name : null,
        wouldBecomeDecision: existingWins ? currentMatched!.decision : draftRule.decision,
        matchedReasons: draftMatch.matchedReasons,
        overriddenByExistingHigherRule: existingWins ? currentMatched!.name : null,
      });
    }

    // Conflict & shadowing checks against existing enabled rules
    const conflicts: PersonalApprovalDryRunResult['conflicts'] = [];
    const draftSystems = new Set((conditions.sourceSystems || []).map((s) => canonicalizeSystemKey(s)));
    const draftProcesses = new Set([...(conditions.processIds || []), ...(conditions.processNames || [])]);

    for (const existing of otherEnabledRules) {
      const exSystems = new Set((existing.conditions.sourceSystems || []).map((s) => canonicalizeSystemKey(s)));
      const exProcesses = new Set([...(existing.conditions.processIds || []), ...(existing.conditions.processNames || [])]);
      const sameSystem =
        draftSystems.size > 0 && exSystems.size > 0 && Array.from(draftSystems).some((s) => exSystems.has(s));
      const sameProcess =
        draftProcesses.size > 0 && exProcesses.size > 0 && Array.from(draftProcesses).some((p) => exProcesses.has(p));

      if (sameSystem && sameProcess) {
        const exRank = tierRank(resolveRuleTier(existing));
        if (existing.decision !== draftRule.decision) {
          conflicts.push({
            severity: 'warning',
            existingRuleId: existing.id,
            existingRuleName: existing.name,
            message:
              exRank < draftTierRank || (exRank === draftTierRank && existing.priority <= draftRule.priority)
                ? `同一系统与流程下，已有更高优先级规则「${existing.name}」（判定：${existing.decision}），可能会优先拦截并遮蔽本规则。`
                : `同一系统与流程下，本规则与「${existing.name}」判定方向相反，请确认字段条件与优先级顺序。`,
          });
        } else if (
          (!existing.conditions.fieldPredicates || existing.conditions.fieldPredicates.length === 0) &&
          (exRank < draftTierRank || (exRank === draftTierRank && existing.priority < draftRule.priority))
        ) {
          conflicts.push({
            severity: 'info',
            existingRuleId: existing.id,
            existingRuleName: existing.name,
            message: `已有无字段限制的同流程规则「${existing.name}」优先级更高，如需让本字段微调规则优先生效，请将本规则优先级调小。`,
          });
        }
      }
    }

    return {
      totalCandidates: candidates.length,
      matchedCount: matchedItems.length,
      matchedItems: matchedItems.slice(0, 12),
      conflicts: conflicts.slice(0, 6),
    };
  }

  public async compilePreferencesToRules(auth: AuthContext, plainText: string): Promise<{ summary: string; drafts: PersonalApprovalRuleDraft[]; modelUsed: string }> {
    const text = String(plainText || '').trim();
    if (text.length < 4) throw new Error('请先输入你的大白话审批习惯说明（至少 4 个字）');
    if (!this.llm.getStatus().configured) {
      throw new LLMConfigurationError('服务端尚未配置真实大模型密钥（OpenRouter / 私有模型 / GEMINI_API_KEY），无法执行 AI 规则编译；你仍可直接手动新建结构化审批规则。');
    }
    const catalogSummary = buildApprovalProcessCatalog(this.db)
      .map((sys) => `${sys.systemKey}: ${sys.processes.map((p) => `${p.processName}[id=${p.id}, fields=${p.fields.map((f) => `${f.key}(${f.label})`).join('/')}]`).join('; ')}`)
      .join('\n');

    const result = await this.llm.generateJson<{ summary: string; rules: Array<Record<string, unknown>> }>({
      systemInstruction: [
        '你是企业高管审批策略编译专家。请把领导口述的「大白话审批习惯」严格拆解为「系统 → 流程 → 字段条件」三级结构化审批规则数组。',
        '每条规则必须有明确的 decision（只能是 suggest_approve / suggest_reject / must_review 之一）、ruleTier（hard_guardrail 全局硬红线 / process_scoped 系统流程专属 / global_fallback 全局通用）和至少一项结构化条件。',
        '凡涉及具体业务系统或具体流程（如泛微OA新建合同审批、费用报销审批、SAP采购订单释放等），必须优先填入 sourceSystems + processIds + processNames + fieldPredicates，而不是只堆砌模糊关键词。',
        'approvalKinds 仅限：work_acceptance、agent_step、workflow_approval、discovery。priorities 仅限：P0、P1、P2、P3。',
        '可用系统与流程字段目录：',
        catalogSummary,
      ].join('\n'),
      userPrompt: `请将以下高管审批习惯编译为结构化审批规则草案：\n\n${text}`,
      responseSchema: COMPILE_RULES_SCHEMA,
    });
    const drafts: PersonalApprovalRuleDraft[] = (Array.isArray(result.data?.rules) ? result.data.rules : [])
      .map((r, idx): PersonalApprovalRuleDraft | null => {
        if (!r || typeof r !== 'object') return null;
        const decision: PersonalApprovalDecision = VALID_DECISIONS.has(r.decision as PersonalApprovalDecision) ? (r.decision as PersonalApprovalDecision) : 'must_review';
        const conditions = normalizeRuleConditions(r);
        if (!hasEffectiveRuleTrigger(conditions)) return null;
        return {
          name: String(r.name || `编译规则 ${idx + 1}`).trim().slice(0, 80),
          description: String(r.description || '').trim().slice(0, 300),
          priority: Math.min(999, Math.max(1, Math.round(Number(r.priority) || (idx + 1) * 15))),
          decision, conditions, suggestedNote: String(r.suggestedNote || '').trim().slice(0, 200),
        };
      })
      .filter((d): d is PersonalApprovalRuleDraft => d !== null);
    this.auditApproval(auth, 'System', `approval-agent:${auth.user.id}`, 'AI 解析大白话审批习惯为规则草案', `${auth.user.name} 使用模型 ${result.model} 解析个人偏好，产出 ${drafts.length} 条待确认规则草案。`);
    return { summary: String(result.data?.summary || '已完成个人审批偏好结构化拆解'), drafts, modelUsed: result.model };
  }

  private collectPendingCandidates(auth: AuthContext): PendingApprovalCandidate[] {
    const catalog = buildApprovalProcessCatalog(this.db);
    const workItems = this.db.getWorkItems().filter((w) => this.security.canReadWorkItem(auth, w));
    const workItemById = new Map(workItems.map((w) => [w.id, w]));
    const userNameById = new Map(this.db.getUsers().map((u) => [u.id, u.name]));
    const deptNameById = new Map(this.db.getDepartments().map((d) => [d.id, d.name]));
    const projectNameById = new Map(this.db.getProjects().map((p) => [p.id, p.name]));
    const evidenceByWiId = new Map<string, number>();
    for (const ev of this.db.getEvidence()) {
      if (ev.relatedWorkItemId) evidenceByWiId.set(ev.relatedWorkItemId, (evidenceByWiId.get(ev.relatedWorkItemId) || 0) + 1);
    }
    const today = todayIso();
    const canApproveWork = this.security.hasPermission(auth, 'workitem:accept');
    const canApproveHighRisk = this.security.hasPermission(auth, 'agent:execute_high_risk');
    const canApproveWorkflow = this.security.hasPermission(auth, 'workflow:approve');
    const seenKeys = new Set<string>();
    const list: PendingApprovalCandidate[] = [];

    const enrichCandidate = (
      raw: Omit<PendingApprovalCandidate, 'canonicalSystem' | 'processId' | 'processName' | 'formName' | 'formFields'>,
      extra?: { workflowId?: string; workflowName?: string; payloadFields?: Record<string, unknown> }
    ): PendingApprovalCandidate => {
      const canonicalSystem = canonicalizeSystemKey(raw.sourceSystem);
      const proc = inferCandidateProcess({
        catalog,
        sourceSystem: raw.sourceSystem,
        targetKind: raw.targetKind,
        title: raw.title,
        detailText: raw.detailText,
        workflowId: extra?.workflowId,
        workflowName: extra?.workflowName,
      });
      const formFields = extractStructuredFormFields({
        detailText: raw.detailText,
        sourceSystem: raw.sourceSystem,
        targetKind: raw.targetKind,
        priority: raw.priority,
        ownerName: raw.ownerName,
        evidenceCount: raw.evidenceCount,
        isOverdue: raw.isOverdue,
        extractedAmountWan: raw.extractedAmountWan,
        payloadFields: extra?.payloadFields,
        processSchema: proc,
      });
      return {
        ...raw,
        canonicalSystem,
        processId: proc?.id || extra?.workflowId,
        processName: proc?.processName || extra?.workflowName,
        formName: proc?.formName,
        formFields,
      };
    };

    for (const wi of workItems) {
      if (wi.status !== '待验收') continue;
      const targetKey = `work_acceptance:${wi.id}`;
      seenKeys.add(targetKey);
      const detailText = [wi.title, wi.description, wi.objective, wi.acceptanceCriteria].filter(Boolean).join('\n');
      const ownerName = wi.ownerId ? userNameById.get(wi.ownerId) || '未指定' : '未指定';
      const deptName = wi.departmentId ? deptNameById.get(wi.departmentId) || '' : '';
      list.push(
        enrichCandidate(
          {
            targetKey, targetKind: 'work_acceptance', targetId: wi.id, title: wi.title,
            subtitle: wi.acceptanceCriteria || wi.objective || '已完成并提交交付成果，等待最终验收确认',
            detailText, sourceSystem: wi.sourceSystem || '内部任务',
            ownerName, projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
            dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '待验收', priority: wi.priority,
            evidenceCount: Math.max(wi.evidenceIds?.length || 0, evidenceByWiId.get(wi.id) || 0),
            isOverdue: Boolean(wi.dueDate && wi.dueDate < today),
            canDirectDecide: canApproveWork && this.security.canAcceptWorkItem(auth, wi),
            extractedAmountWan: extractAmountInWan(detailText),
          },
          { payloadFields: deptName ? { department: deptName } : undefined }
        )
      );
    }

    for (const ex of this.db.getExecutions()) {
      const parentWi = workItemById.get(ex.workItemId);
      if (!parentWi) continue;
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        const targetKey = `agent_step:${ex.id}:${st.id}`;
        seenKeys.add(targetKey);
        const detailText = [parentWi.title, st.title, st.logDetail || ''].filter(Boolean).join('\n');
        list.push(
          enrichCandidate({
            targetKey, targetKind: 'agent_step', targetId: ex.id, stepId: st.id,
            title: `${parentWi.title} — ${st.title}`,
            subtitle: st.logDetail || '涉及关键外部系统写操作，需审批确认后继续自动推进',
            detailText, sourceSystem: parentWi.sourceSystem || '自动流程',
            ownerName: parentWi.ownerId ? userNameById.get(parentWi.ownerId) || '系统协作' : '系统协作',
            projectName: parentWi.projectId ? projectNameById.get(parentWi.projectId) || '' : '',
            dateLabel: st.timestamp ? st.timestamp.slice(5, 16) : '待审批', priority: parentWi.priority,
            evidenceCount: parentWi.evidenceIds?.length || 0,
            isOverdue: Boolean(parentWi.dueDate && parentWi.dueDate < today),
            canDirectDecide: canApproveHighRisk && this.security.canControlExecution(auth, parentWi),
            extractedAmountWan: extractAmountInWan(detailText),
          })
        );
      }
    }

    if (this.security.hasPermission(auth, 'workflow:read') || canApproveWorkflow) {
      const wfById = new Map(this.db.getWorkflows().map((w) => [w.id, w]));
      const srcById = new Map(this.db.getSources().map((s) => [s.id, s]));
      for (const run of this.db.getWorkflowRuns()) {
        if (run.status !== '等待审批') continue;
        const targetKey = `workflow_approval:${run.id}`;
        seenKeys.add(targetKey);
        const wf = wfById.get(run.workflowId);
        const title = wf?.name || run.workflowName || '跨系统审批流程';
        const src = wf?.sourceConnectorId ? srcById.get(wf.sourceConnectorId) : undefined;
        const sourceSystem = src?.name || wf?.sourceConnectorId || '跨系统流程';
        const payloadObj = run.inputPayload && typeof run.inputPayload === 'object' ? (run.inputPayload as Record<string, unknown>) : {};
        const payloadLines = Object.entries(payloadObj)
          .filter(([, v]) => v !== null && v !== undefined && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
          .map(([k, v]) => `${k}：${v}`);
        const detailText = [title, wf?.description || '', ...payloadLines].filter(Boolean).join('\n');
        const payloadAmountRaw = payloadObj.amount_wan ?? payloadObj.amountWan ?? payloadObj.amount;
        const payloadAmount = payloadAmountRaw !== undefined && Number.isFinite(Number(payloadAmountRaw)) ? Number(payloadAmountRaw) : null;
        list.push(
          enrichCandidate(
            {
              targetKey, targetKind: 'workflow_approval', targetId: run.id, title,
              subtitle: wf?.description || '跨系统流程已抵达管理审批节点，批准后将自动触发下游流转',
              detailText, sourceSystem, ownerName: '流程触发', projectName: '',
              dateLabel: run.startedAt ? run.startedAt.slice(5, 16) : '待审批',
              evidenceCount: 1, isOverdue: false, canDirectDecide: canApproveWorkflow,
              extractedAmountWan: payloadAmount ?? extractAmountInWan(detailText),
            },
            { workflowId: run.workflowId, workflowName: title, payloadFields: payloadObj }
          )
        );
      }
    }

    if (this.security.hasPermission(auth, 'discovery:read')) {
      for (const d of this.db.getDiscoveries()) {
        if (d.status !== '待评估') continue;
        const targetKey = `discovery:${d.id}`;
        seenKeys.add(targetKey);
        const detailText = `${d.title}\n${d.problemSummary}`;
        list.push(
          enrichCandidate({
            targetKey, targetKind: 'discovery', targetId: d.id, title: d.title, subtitle: d.problemSummary,
            detailText, sourceSystem: '智能洞察', ownerName: '待定负责人', projectName: '',
            dateLabel: d.createdAt ? d.createdAt.slice(5, 16) : '待评估',
            evidenceCount: d.relatedSignalIds?.length || 0, isOverdue: false, canDirectDecide: false,
            extractedAmountWan: extractAmountInWan(detailText),
          })
        );
      }
    }

    for (const ap of this.db.getApprovals()) {
      if (ap.status !== '待审批' || seenKeys.has(`${ap.targetType}:${ap.targetId}`)) continue;
      list.push(
        enrichCandidate({
          targetKey: `standalone:${ap.id}`, targetKind: 'standalone', targetId: ap.id, title: ap.title,
          subtitle: '等待管理层核验并确认', detailText: ap.title, sourceSystem: '审批中心', ownerName: '待审批',
          projectName: '', dateLabel: ap.createdAt ? ap.createdAt.slice(5, 16) : '待审批',
          evidenceCount: 0, isOverdue: false, canDirectDecide: false, extractedAmountWan: extractAmountInWan(ap.title),
        })
      );
    }
    return list;
  }

  private compileRule(rule: PersonalApprovalRule) {
    const c = rule.conditions || {};
    return {
      rule,
      approvalKindSet: c.approvalKinds?.length ? new Set(c.approvalKinds) : null,
      sourceSystemsLower: c.sourceSystems?.length ? c.sourceSystems.map((s) => s.toLowerCase()) : null,
      sourceSystemsCanonical: c.sourceSystems?.length ? new Set(c.sourceSystems.map((s) => canonicalizeSystemKey(s))) : null,
      processIdsLower: c.processIds?.length ? new Set(c.processIds.map((p) => p.toLowerCase())) : null,
      processNamesLower: c.processNames?.length ? c.processNames.map((p) => p.toLowerCase()) : null,
      fieldLogic: c.fieldLogic === 'any' ? 'any' : 'all',
      fieldPredicates: c.fieldPredicates?.length ? c.fieldPredicates : null,
      prioritySet: c.priorities?.length ? new Set(c.priorities) : null,
      titleKeywordsPairs: c.titleKeywords?.length ? c.titleKeywords.map((kw) => ({ raw: kw, lower: kw.toLowerCase() })) : null,
      excludeKeywordsLower: c.excludeKeywords?.length ? c.excludeKeywords.map((kw) => kw.toLowerCase()) : null,
      amountMinWan: c.amountMinWan,
      amountMaxWan: c.amountMaxWan,
      missingEvidenceOnly: c.missingEvidenceOnly === true,
      requireEvidence: c.requireEvidence === true,
      overdueOnly: c.overdueOnly === true,
    };
  }

  private matchesCompiledRule(
    cand: PendingApprovalCandidate,
    haystackLower: string,
    sourceSystemLower: string,
    cr: ReturnType<PersonalApprovalAgentService['compileRule']>
  ): { matched: boolean; matchedReasons: string[] } {
    const reasons: string[] = [];
    const fail = { matched: false, matchedReasons: [] as string[] };

    if (cr.approvalKindSet) {
      if (!cr.approvalKindSet.has(cand.targetKind)) return fail;
      reasons.push('审批类型命中');
    }
    if (cr.sourceSystemsLower && cr.sourceSystemsCanonical) {
      const sysMatched =
        cr.sourceSystemsCanonical.has(cand.canonicalSystem) ||
        cr.sourceSystemsLower.some((s) => sourceSystemLower.includes(s));
      if (!sysMatched) return fail;
      reasons.push(`系统「${cand.canonicalSystem}」匹配`);
    }
    if (cr.processIdsLower || cr.processNamesLower) {
      const candProcIdLower = (cand.processId || '').toLowerCase();
      const candProcNameLower = (cand.processName || '').toLowerCase();
      const idHit = Boolean(cr.processIdsLower && candProcIdLower && cr.processIdsLower.has(candProcIdLower));
      const nameHit = Boolean(
        cr.processNamesLower &&
          candProcNameLower &&
          cr.processNamesLower.some((pn) => candProcNameLower === pn || candProcNameLower.includes(pn) || pn.includes(candProcNameLower))
      );
      if (!idHit && !nameHit) return fail;
      reasons.push(`流程「${cand.processName || cand.processId}」匹配`);
    }
    if (cr.fieldPredicates) {
      const evals = cr.fieldPredicates.map((p) => evaluateFieldPredicate(p, cand.formFields));
      if (cr.fieldLogic === 'any') {
        const hit = evals.filter((e) => e.matched);
        if (hit.length === 0) return fail;
        reasons.push(...hit.map((h) => h.reason));
      } else {
        if (!evals.every((e) => e.matched)) return fail;
        reasons.push(...evals.map((e) => e.reason));
      }
    }
    if (cr.prioritySet) {
      if (!cand.priority || !cr.prioritySet.has(cand.priority)) return fail;
      reasons.push(`优先级 ${cand.priority} 匹配`);
    }
    if (cr.titleKeywordsPairs) {
      const hitKw = cr.titleKeywordsPairs.find((kw) => haystackLower.includes(kw.lower));
      if (!hitKw) return fail;
      reasons.push(`命中关键词「${hitKw.raw}」`);
    }
    if (cr.excludeKeywordsLower) {
      if (cr.excludeKeywordsLower.some((kw) => haystackLower.includes(kw))) return fail;
      reasons.push('已排除敏感词');
    }
    if (cr.amountMinWan !== null && cr.amountMinWan !== undefined) {
      if (cand.extractedAmountWan === null || cand.extractedAmountWan < cr.amountMinWan) return fail;
      reasons.push(`识别金额 ${cand.extractedAmountWan} 万元 ≥ ${cr.amountMinWan} 万元`);
    }
    if (cr.amountMaxWan !== null && cr.amountMaxWan !== undefined) {
      if (cand.extractedAmountWan !== null && cand.extractedAmountWan > cr.amountMaxWan) return fail;
      reasons.push(cand.extractedAmountWan !== null ? `金额 ${cand.extractedAmountWan} 万元 ≤ ${cr.amountMaxWan} 万元` : `未超 ${cr.amountMaxWan} 万元限额`);
    }
    if (cr.missingEvidenceOnly) {
      if (cand.evidenceCount > 0) return fail;
      reasons.push('未提交交付佐证材料');
    }
    if (cr.requireEvidence) {
      if (cand.evidenceCount <= 0) return fail;
      reasons.push(`已附 ${cand.evidenceCount} 份佐证材料`);
    }
    if (cr.overdueOnly) {
      if (!cand.isOverdue) return fail;
      reasons.push('事项已超期');
    }
    return { matched: reasons.length > 0, matchedReasons: reasons };
  }

  public async runPreReview(auth: AuthContext, options?: { useAi?: boolean; persistHits?: boolean }): Promise<PersonalApprovalPreReviewResponse> {
    const shouldPersistHits = options?.persistHits !== false;
    const useAi = Boolean(options?.useAi);
    const isPureReadOnly = !shouldPersistHits && !useAi;
    const today = todayIso();

    if (isPureReadOnly) {
      const cacheKey = `${auth.user.id}:${auth.role.id}`;
      const hit = this.readOnlyPreReviewCache.get(cacheKey);
      if (hit && hit.mv === this.db.mutationVersion && hit.rv === this.db.rbacVersion && hit.today === today) {
        return hit.value;
      }
    }

    const { profile, rules } = this.getOrInitProfileAndRules(auth);
    const governancePolicy = this.platformAdmin?.getGovernancePolicy();
    const candidates = this.collectPendingCandidates(auth);
    const compiledActiveRules = profile.enabled
      ? rules
          .filter((r) => r.enabled)
          .toSorted((a, b) => tierRank(resolveRuleTier(a)) - tierRank(resolveRuleTier(b)) || a.priority - b.priority)
          .map((r) => this.compileRule(r))
      : [];
    const now = nowTimestamp();
    const evaluatedMap = new Map<string, PersonalApprovalPreReviewItem>();
    const unmatchedForAi: PendingApprovalCandidate[] = [];
    const unmatchedByKey = new Map<string, PendingApprovalCandidate>();
    const hitCountsByRuleId = new Map<string, number>();
    let ruleMatchedCount = 0;

    const noteFor = (d: PersonalApprovalDecision, custom?: string) =>
      custom || (d === 'suggest_approve' ? profile.defaultApproveNote : d === 'suggest_reject' ? profile.defaultRejectNote : '');

    const applyEnterpriseGovernanceGuard = (
      decision: PersonalApprovalDecision,
      cand: PendingApprovalCandidate,
      riskFlags: string[],
      reason: string
    ): { decision: PersonalApprovalDecision; reason: string } => {
      if (!governancePolicy || decision !== 'suggest_approve') return { decision, reason };
      if (
        cand.extractedAmountWan !== null &&
        (governancePolicy.approvalAmountThresholdWan === 0 || cand.extractedAmountWan >= governancePolicy.approvalAmountThresholdWan)
      ) {
        if (!riskFlags.includes('超企业治理金额红线')) riskFlags.push('超企业治理金额红线');
        return {
          decision: 'must_review',
          reason: `触发企业 AI 治理硬红线：识别金额 ${cand.extractedAmountWan} 万元达到企业人审门槛（${governancePolicy.approvalAmountThresholdWan} 万元），已强制升级为「必须亲审」（个人规则不可绕过）。`,
        };
      }
      if (governancePolicy.requireHumanApprovalForExternalWrite && cand.targetKind === 'agent_step') {
        if (!riskFlags.includes('企业治理外部写入拦截')) riskFlags.push('企业治理外部写入拦截');
        return {
          decision: 'must_review',
          reason: '触发企业 AI 治理硬红线：外部系统写操作已开启强制人工放行，已升级为「必须亲审」。',
        };
      }
      if (governancePolicy.requireHumanApprovalForHighRisk && (cand.priority === 'P0' || cand.targetKind === 'discovery')) {
        if (!riskFlags.includes('企业治理高风险拦截')) riskFlags.push('企业治理高风险拦截');
        return {
          decision: 'must_review',
          reason: '触发企业 AI 治理硬红线：P0 紧急事项或战略立项属于高风险动作，必须由人工亲自审阅。',
        };
      }
      return { decision, reason };
    };

    for (const cand of candidates) {
      const riskFlags: string[] = [];
      if (cand.priority === 'P0') riskFlags.push('P0紧急');
      if (cand.targetKind === 'agent_step') riskFlags.push('外部系统写操作');
      if (cand.targetKind === 'discovery') riskFlags.push('立项需七要素');
      if (cand.targetKind === 'work_acceptance' && cand.evidenceCount === 0) riskFlags.push('缺交付佐证');
      if (cand.isOverdue) riskFlags.push('已超期');
      if (cand.extractedAmountWan !== null) riskFlags.push(`识别金额 ${cand.extractedAmountWan} 万元`);

      const base = {
        targetKey: cand.targetKey, targetKind: cand.targetKind, targetId: cand.targetId, stepId: cand.stepId,
        title: cand.title, subtitle: cand.subtitle, sourceSystem: cand.sourceSystem,
        processId: cand.processId, processName: cand.processName, formName: cand.formName, formFields: cand.formFields,
        ownerName: cand.ownerName, projectName: cand.projectName, dateLabel: cand.dateLabel, priority: cand.priority,
        evidenceCount: cand.evidenceCount, canDirectDecide: cand.canDirectDecide, riskFlags,
        extractedAmountWan: cand.extractedAmountWan, reviewedAt: now,
      };

      const haystackLower = `${cand.title}\n${cand.subtitle}\n${cand.detailText}`.toLowerCase();
      const sourceSystemLower = cand.sourceSystem.toLowerCase();
      let matchedRule: PersonalApprovalRule | null = null;
      let matchedReasons: string[] = [];
      for (const cr of compiledActiveRules) {
        const res = this.matchesCompiledRule(cand, haystackLower, sourceSystemLower, cr);
        if (res.matched) { matchedRule = cr.rule; matchedReasons = res.matchedReasons; break; }
      }

      if (matchedRule) {
        ruleMatchedCount++;
        if (shouldPersistHits) {
          hitCountsByRuleId.set(matchedRule.id, (hitCountsByRuleId.get(matchedRule.id) || 0) + 1);
        }
        let finalDecision = matchedRule.decision;
        let reasonText = `命中个人规则「${matchedRule.name}」（${matchedReasons.join('，')}）。`;
        const govGuarded = applyEnterpriseGovernanceGuard(finalDecision, cand, riskFlags, reasonText);
        finalDecision = govGuarded.decision;
        reasonText = govGuarded.reason;
        if (finalDecision === 'suggest_approve' && cand.extractedAmountWan !== null && cand.extractedAmountWan > profile.autoApproveMaxAmountWan) {
          finalDecision = 'must_review';
          reasonText = `虽命中「${matchedRule.name}」，但识别金额 ${cand.extractedAmountWan} 万元超过您的个人免亲审上限（${profile.autoApproveMaxAmountWan} 万元），已自动升级为「必须亲审」。`;
          riskFlags.push('超个人金额上限');
        } else if (finalDecision === 'suggest_approve' && profile.requireEvidenceForAcceptance && cand.targetKind === 'work_acceptance' && cand.evidenceCount === 0) {
          finalDecision = 'suggest_reject';
          reasonText = '您开启了「成果验收必须附佐证」底线开关，该项尚未提交佐证材料，已自动转为「建议退回」。';
        } else if (finalDecision === 'suggest_approve' && !cand.canDirectDecide) {
          finalDecision = 'must_review';
          reasonText = `${reasonText} 但该类型审批需进入业务详情补齐要素或核验权限，已归入「必须亲审」。`;
        }
        evaluatedMap.set(cand.targetKey, {
          ...base, decision: finalDecision, engineSource: 'rule', matchedRuleId: matchedRule.id,
          matchedRuleName: matchedRule.name, reason: reasonText, suggestedNote: noteFor(finalDecision, matchedRule.suggestedNote), confidence: 0.96,
        });
      } else {
        unmatchedForAi.push(cand);
        unmatchedByKey.set(cand.targetKey, cand);
        let fallbackDecision: PersonalApprovalDecision = !cand.canDirectDecide && profile.fallbackDecision === 'suggest_approve' ? 'must_review' : profile.fallbackDecision;
        let fallbackReason = profile.enabled ? '未命中已启用的个人结构化规则，按兜底策略处理（可在批复后一键沉淀为新规则）。' : '个人审批代理当前处于暂停状态，所有事项均保留为您亲自审阅。';
        const govGuarded = applyEnterpriseGovernanceGuard(fallbackDecision, cand, riskFlags, fallbackReason);
        fallbackDecision = govGuarded.decision;
        fallbackReason = govGuarded.reason;
        evaluatedMap.set(cand.targetKey, {
          ...base, decision: fallbackDecision, engineSource: 'fallback', matchedRuleId: null, matchedRuleName: null,
          reason: fallbackReason,
          suggestedNote: noteFor(fallbackDecision), confidence: 0.7,
        });
      }
    }

    let aiEvaluatedCount = 0;
    let aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed' = 'skipped';
    let aiMessage = '本次仅执行确定性个人规则引擎预审';

    if (useAi && profile.enabled) {
      if (!this.llm.getStatus().configured) {
        aiStatus = 'not_configured';
        aiMessage = '服务端未配置大模型密钥，已严格保持 Fail-Closed，仅使用确定性规则库完成预审（绝不伪造 AI 意见）。';
      } else if (unmatchedForAi.length === 0) {
        aiStatus = 'completed';
        aiMessage = '全部待审批事项已由您的确定性规则库精准命中，无需消耗额外 AI 研判。';
      } else if (!profile.plainLanguagePreferences.trim()) {
        aiStatus = 'skipped';
        aiMessage = '您尚未填写大白话审批偏好，未触发 AI 语义补充预审。';
      } else {
        try {
          const llmRes = await this.llm.generateJson<{
            evaluations: Array<{ targetKey: string; decision: string; reason: string; suggestedNote: string; confidence: number }>;
          }>({
            systemInstruction:
              '你是企业领导的专属个人审批代理。请严格按照领导写下的「个人大白话审批习惯」和金额/佐证底线，对以下未命中硬规则的待审批事项逐条给出预审分类（suggest_approve / suggest_reject / must_review）、中文理由和建议批示意见。原则：宁可保守归入 must_review，也绝不把高风险或信息不全的事项误判为 suggest_approve。',
            userPrompt: JSON.stringify({
              leaderPreferences: profile.plainLanguagePreferences,
              autoApproveMaxAmountWan: profile.autoApproveMaxAmountWan,
              requireEvidenceForAcceptance: profile.requireEvidenceForAcceptance,
              pendingItems: unmatchedForAi.slice(0, 20).map((c) => ({
                targetKey: c.targetKey, targetKind: c.targetKind, title: c.title, subtitle: c.subtitle,
                sourceSystem: c.sourceSystem, priority: c.priority || '未标注', evidenceCount: c.evidenceCount,
                isOverdue: c.isOverdue, extractedAmountWan: c.extractedAmountWan, canDirectDecide: c.canDirectDecide,
              })),
            }, null, 2),
            responseSchema: LLM_PRE_REVIEW_SCHEMA,
          });
          for (const ev of llmRes.data.evaluations || []) {
            const existing = evaluatedMap.get(ev.targetKey);
            if (!existing) continue;
            let dec: PersonalApprovalDecision = VALID_DECISIONS.has(ev.decision as PersonalApprovalDecision) ? (ev.decision as PersonalApprovalDecision) : 'must_review';
            let llmReason = `[AI 语义预审 · ${llmRes.model}] ${String(ev.reason || '').trim()}`;
            if (dec === 'suggest_approve' && (!existing.canDirectDecide || (existing.extractedAmountWan !== null && existing.extractedAmountWan > profile.autoApproveMaxAmountWan))) {
              dec = 'must_review';
            }
            const candRef = unmatchedByKey.get(ev.targetKey);
            if (candRef) {
              const govGuarded = applyEnterpriseGovernanceGuard(dec, candRef, existing.riskFlags, llmReason);
              dec = govGuarded.decision;
              llmReason = govGuarded.reason;
            }
            evaluatedMap.set(ev.targetKey, {
              ...existing, decision: dec, engineSource: 'llm_preference',
              reason: llmReason,
              suggestedNote: noteFor(dec, String(ev.suggestedNote || '').trim()),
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
    if (shouldPersistHits || useAi) {
      this.db.runInTransaction(() => {
        if (shouldPersistHits && hitCountsByRuleId.size > 0) {
          this.db.batchIncrementPersonalApprovalRuleHits(hitCountsByRuleId, now);
        }
        this.db.savePersonalApprovalReviews(auth.user.id, items.map((i) => ({
          targetKey: i.targetKey, targetKind: i.targetKind, targetId: i.targetId, decision: i.decision,
          engineSource: i.engineSource, matchedRuleId: i.matchedRuleId, matchedRuleName: i.matchedRuleName,
          reason: i.reason, suggestedNote: i.suggestedNote, confidence: i.confidence,
          riskFlags: i.riskFlags, extractedAmountWan: i.extractedAmountWan, reviewedAt: i.reviewedAt,
        })));
      });
    }

    let suggestApproveCount = 0;
    let suggestRejectCount = 0;
    let mustReviewCount = 0;
    for (const i of items) {
      if (i.decision === 'suggest_approve') suggestApproveCount += 1;
      else if (i.decision === 'suggest_reject') suggestRejectCount += 1;
      else mustReviewCount += 1;
    }

    const response: PersonalApprovalPreReviewResponse = {
      profile,
      rules: shouldPersistHits && hitCountsByRuleId.size > 0 ? this.db.getPersonalApprovalRules(auth.user.id) : rules,
      summary: {
        totalPending: items.length,
        suggestApproveCount,
        suggestRejectCount,
        mustReviewCount,
        ruleMatchedCount, aiEvaluatedCount, aiStatus, aiMessage, reviewedAt: now,
      },
      items,
    };

    if (isPureReadOnly) {
      if (this.readOnlyPreReviewCache.size >= 64) {
        const oldest = this.readOnlyPreReviewCache.keys().next().value;
        if (oldest !== undefined) this.readOnlyPreReviewCache.delete(oldest);
      }
      this.readOnlyPreReviewCache.set(`${auth.user.id}:${auth.role.id}`, {
        mv: this.db.mutationVersion,
        rv: this.db.rbacVersion,
        today,
        value: response,
      });
    }

    return response;
  }

  public async evaluateExternalItem(
    auth: AuthContext,
    input: {
      externalId?: string;
      title: string;
      detailText?: string;
      content?: string;
      sourceSystem?: string;
      processId?: string;
      processName?: string;
      formName?: string;
      applicant?: string;
      ownerName?: string;
      amountWan?: number | null;
      amountYuan?: number | null;
      priority?: Priority;
      evidenceCount?: number;
      evidenceStatus?: PaymentEvidenceStatus;
      evidenceItems?: PaymentEvidenceInputItem[];
      contactOwner?: string;
      returnUrl?: string;
      oaStatus?: string;
      paymentReviewMode?: boolean;
      isOverdue?: boolean;
      formFields?: Record<string, unknown>;
      useAi?: boolean;
      persistLedger?: boolean;
      ledgerKind?: 'official' | 'demo';
      snapshotHash?: string;
      snapshotVersion?: string;
      snapshotPayloadJson?: string;
      deterministicGuard?: {
        forceMustReview?: boolean;
        reason?: string;
        riskFlags?: string[];
        suggestedNote?: string;
      };
    },
    knowledgeRefs?: Array<{
      id: string;
      title: string;
      scenario: string;
      severity: string;
      policyRef: string;
      suggestedClause: string;
      updatedAt?: string;
    }>
  ): Promise<{
    ledgerId: string;
    snapshotHash?: string;
    snapshotVersion?: string;
    item: PersonalApprovalPreReviewItem;
    profile: Pick<PersonalApprovalProfile, 'agentName' | 'enabled' | 'autoApproveMaxAmountWan' | 'requireEvidenceForAcceptance'>;
    matchedKnowledgeRefs: Array<{
      id: string;
      title: string;
      scenario: string;
      severity: string;
      policyRef: string;
      suggestedClause: string;
      updatedAt?: string;
    }>;
    paymentPreReview?: PaymentPreReviewResult;
    aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed';
    aiMessage: string;
    llmConfigured: boolean;
  }> {
    const title = String(input.title || '').trim();
    if (!title) {
      throw new Error('缺少审批单标题（title）');
    }
    const rawDetail = String(input.detailText ?? input.content ?? '').trim();
    const detailText = [title, rawDetail].filter(Boolean).join('\n');
    const sourceSystem = String(input.sourceSystem || '泛微OA').trim().slice(0, 40) || '泛微OA';
    const externalId = String(input.externalId || `EXT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`).trim().slice(0, 80);
    const ownerName = String(input.applicant || input.ownerName || '外部流程发起人').trim().slice(0, 48);
    const priority: Priority | undefined = input.priority && VALID_PRIORITIES.has(input.priority) ? input.priority : undefined;
    const evidenceCount = Number.isFinite(Number(input.evidenceCount)) ? Math.max(0, Math.floor(Number(input.evidenceCount))) : 0;
    const isOverdue = Boolean(input.isOverdue);

    const rawProcessId = typeof input.processId === 'string' ? input.processId.trim() : '';
    const rawProcessName = typeof input.processName === 'string' ? input.processName.trim() : '';
    const rawFormName = typeof input.formName === 'string' ? input.formName.trim() : '';
    const isPaymentMode =
      Boolean(input.paymentReviewMode) ||
      rawProcessName.includes('费用款项支付') ||
      rawFormName.includes('费用款项支付');
    const processIdTrusted = Boolean(rawProcessId);

    const explicitAmountYuan =
      input.amountYuan !== null && input.amountYuan !== undefined && Number.isFinite(Number(input.amountYuan)) && Number(input.amountYuan) >= 0
        ? Math.round(Number(input.amountYuan) * 100) / 100
        : null;
    const explicitAmountWan =
      explicitAmountYuan !== null
        ? Number((explicitAmountYuan / 10000).toFixed(4))
        : input.amountWan !== null && input.amountWan !== undefined && Number.isFinite(Number(input.amountWan)) && Number(input.amountWan) >= 0
          ? Number(Number(input.amountWan).toFixed(4))
          : null;
    const extractedAmountWan = explicitAmountWan ?? extractAmountInWan(detailText);

    const rawEvidenceStatus = typeof input.evidenceStatus === 'string' ? input.evidenceStatus.trim() : '';
    const explicitEvidenceStatus: PaymentEvidenceStatus = VALID_EVIDENCE_STATUSES.has(rawEvidenceStatus as PaymentEvidenceStatus)
      ? (rawEvidenceStatus as PaymentEvidenceStatus)
      : 'unknown';

    const payloadFields = input.formFields && typeof input.formFields === 'object' ? input.formFields : undefined;
    const catalog = buildApprovalProcessCatalog(this.db);
    const canonicalSystem = canonicalizeSystemKey(sourceSystem);
    // Fail-Closed for payment mode: never infer or substitute a same-name process when trusted processId is absent
    const proc =
      isPaymentMode && !processIdTrusted
        ? undefined
        : inferCandidateProcess({
            catalog,
            sourceSystem,
            targetKind: 'workflow_approval',
            title,
            detailText,
            workflowId: rawProcessId || undefined,
            workflowName: isPaymentMode ? undefined : rawProcessName || undefined,
          });
    const formFields = extractStructuredFormFields({
      detailText,
      sourceSystem,
      targetKind: 'workflow_approval',
      priority,
      ownerName,
      evidenceCount,
      isOverdue,
      extractedAmountWan,
      payloadFields,
      processSchema: proc,
    });

    const cand: PendingApprovalCandidate = {
      targetKey: `external:${canonicalSystem}:${externalId}`,
      targetKind: 'workflow_approval',
      targetId: externalId,
      title,
      subtitle: rawDetail.slice(0, 180) || `${sourceSystem} 审批单据（点击核验风险与建议意见）`,
      detailText,
      sourceSystem,
      canonicalSystem,
      processId: rawProcessId || (isPaymentMode ? undefined : proc?.id),
      processName: rawProcessName || (isPaymentMode ? undefined : proc?.processName),
      formName: rawFormName || (isPaymentMode ? undefined : proc?.formName),
      formFields,
      ownerName,
      projectName: '',
      dateLabel: nowTimestamp().slice(5, 16),
      priority,
      evidenceCount,
      isOverdue,
      canDirectDecide: !isPaymentMode,
      extractedAmountWan,
    };

    const { profile, rules } = this.getOrInitProfileAndRules(auth);
    const governancePolicy = this.platformAdmin?.getGovernancePolicy();
    const compiledActiveRules = profile.enabled
      ? rules
          .filter((r) => r.enabled)
          .toSorted((a, b) => tierRank(resolveRuleTier(a)) - tierRank(resolveRuleTier(b)) || a.priority - b.priority)
          .map((r) => this.compileRule(r))
      : [];
    const now = nowTimestamp();
    const riskFlags: string[] = [];
    if (cand.priority === 'P0') riskFlags.push('P0紧急');
    if (cand.isOverdue) riskFlags.push('已超期');
    // Only flag missing evidence when NOT in ambiguous/unverified payment mode
    if (!isPaymentMode && cand.evidenceCount === 0 && explicitEvidenceStatus === 'unknown') {
      riskFlags.push('未见附件佐证');
    } else if (explicitEvidenceStatus === 'missing') {
      riskFlags.push('确认缺件');
    } else if (explicitEvidenceStatus === 'unreadable' || explicitEvidenceStatus === 'unauthorized') {
      riskFlags.push('附件未核验');
    }
    if (cand.extractedAmountWan !== null) riskFlags.push(`识别金额 ${cand.extractedAmountWan} 万元`);

    const noteFor = (d: PersonalApprovalDecision, custom?: string) =>
      custom || (d === 'suggest_approve' ? profile.defaultApproveNote : d === 'suggest_reject' ? profile.defaultRejectNote : '');

    const applyGovernanceGuard = (
      decision: PersonalApprovalDecision,
      reason: string
    ): { decision: PersonalApprovalDecision; reason: string } => {
      if (!governancePolicy || decision !== 'suggest_approve') return { decision, reason };
      if (
        cand.extractedAmountWan !== null &&
        (governancePolicy.approvalAmountThresholdWan === 0 || cand.extractedAmountWan >= governancePolicy.approvalAmountThresholdWan)
      ) {
        if (!riskFlags.includes('超企业治理金额红线')) riskFlags.push('超企业治理金额红线');
        return {
          decision: 'must_review',
          reason: `触发企业 AI 治理硬红线：金额 ${cand.extractedAmountWan} 万元达到企业人审门槛（${governancePolicy.approvalAmountThresholdWan} 万元），已强制升级为「必须亲审」。`,
        };
      }
      if (governancePolicy.requireHumanApprovalForHighRisk && cand.priority === 'P0') {
        if (!riskFlags.includes('企业治理高风险拦截')) riskFlags.push('企业治理高风险拦截');
        return {
          decision: 'must_review',
          reason: '触发企业 AI 治理硬红线：P0 紧急单据必须由人工亲自审阅。',
        };
      }
      return { decision, reason };
    };

    const haystackLower = `${cand.title}\n${cand.subtitle}\n${cand.detailText}`.toLowerCase();
    const sourceSystemLower = cand.sourceSystem.toLowerCase();
    let matchedRule: PersonalApprovalRule | null = null;
    let matchedReasons: string[] = [];
    // Fail-Closed: in payment mode without a trusted processId, do NOT match rules by same-name/keyword fallback
    if (!(isPaymentMode && !processIdTrusted)) {
      for (const cr of compiledActiveRules) {
        const res = this.matchesCompiledRule(cand, haystackLower, sourceSystemLower, cr);
        if (res.matched) {
          matchedRule = cr.rule;
          matchedReasons = res.matchedReasons;
          break;
        }
      }
    }

    let item: PersonalApprovalPreReviewItem;
    if (matchedRule) {
      let finalDecision = matchedRule.decision;
      let reasonText = `命中个人规则「${matchedRule.name}」（${matchedReasons.join('，')}）。`;
      const govGuarded = applyGovernanceGuard(finalDecision, reasonText);
      finalDecision = govGuarded.decision;
      reasonText = govGuarded.reason;
      if (finalDecision === 'suggest_approve' && cand.extractedAmountWan !== null && cand.extractedAmountWan > profile.autoApproveMaxAmountWan) {
        finalDecision = 'must_review';
        reasonText = `虽命中「${matchedRule.name}」，但识别金额 ${cand.extractedAmountWan} 万元超过您的个人免亲审上限（${profile.autoApproveMaxAmountWan} 万元），已自动升级为「必须亲审」。`;
        if (!riskFlags.includes('超个人金额上限')) riskFlags.push('超个人金额上限');
      }
      item = {
        targetKey: cand.targetKey,
        targetKind: cand.targetKind,
        targetId: cand.targetId,
        title: cand.title,
        subtitle: cand.subtitle,
        sourceSystem: cand.sourceSystem,
        processId: cand.processId,
        processName: cand.processName,
        formName: cand.formName,
        formFields: cand.formFields,
        ownerName: cand.ownerName,
        projectName: cand.projectName,
        dateLabel: cand.dateLabel,
        priority: cand.priority,
        evidenceCount: cand.evidenceCount,
        canDirectDecide: true,
        riskFlags,
        extractedAmountWan: cand.extractedAmountWan,
        reviewedAt: now,
        decision: finalDecision,
        engineSource: 'rule',
        matchedRuleId: matchedRule.id,
        matchedRuleName: matchedRule.name,
        reason: reasonText,
        suggestedNote: noteFor(finalDecision, matchedRule.suggestedNote),
        confidence: 0.96,
      };
    } else {
      let fallbackDecision: PersonalApprovalDecision = profile.fallbackDecision;
      let fallbackReason = profile.enabled
        ? '未命中已启用的个人结构化规则，按兜底策略处理（可在原系统中人工复核或点击深度 AI 研判）。'
        : '个人审批代理当前处于暂停状态，保留为您亲自审阅。';
      const govGuarded = applyGovernanceGuard(fallbackDecision, fallbackReason);
      fallbackDecision = govGuarded.decision;
      fallbackReason = govGuarded.reason;
      item = {
        targetKey: cand.targetKey,
        targetKind: cand.targetKind,
        targetId: cand.targetId,
        title: cand.title,
        subtitle: cand.subtitle,
        sourceSystem: cand.sourceSystem,
        processId: cand.processId,
        processName: cand.processName,
        formName: cand.formName,
        formFields: cand.formFields,
        ownerName: cand.ownerName,
        projectName: cand.projectName,
        dateLabel: cand.dateLabel,
        priority: cand.priority,
        evidenceCount: cand.evidenceCount,
        canDirectDecide: true,
        riskFlags,
        extractedAmountWan: cand.extractedAmountWan,
        reviewedAt: now,
        decision: fallbackDecision,
        engineSource: 'fallback',
        matchedRuleId: null,
        matchedRuleName: null,
        reason: fallbackReason,
        suggestedNote: noteFor(fallbackDecision),
        confidence: 0.7,
      };
    }

    const llmConfigured = this.llm.getStatus().configured;
    let aiStatus: 'completed' | 'skipped' | 'not_configured' | 'failed' = 'skipped';
    let aiMessage = '已完成确定性规则引擎预审';

    if (input.useAi) {
      if (!llmConfigured) {
        aiStatus = 'not_configured';
        aiMessage = '服务端未配置大模型密钥，已严格保持 Fail-Closed，仅展示确定性规则与制度依据结果。';
      } else {
        try {
          const llmRes = await this.llm.generateJson<{
            evaluations: Array<{ targetKey: string; decision: string; reason: string; suggestedNote: string; confidence: number }>;
          }>({
            systemInstruction:
              '你是嵌在泛微 OA E9 审批单旁的智能审批副驾。请结合领导偏好、风险标识与命中的企业制度规则，给出审慎预审分类（suggest_approve / suggest_reject / must_review）、简洁中文依据与可直接回填进 OA 意见框的专业审批意见。原则：宁可保守归入 must_review，绝不放行高风险或要素不全单据。',
            userPrompt: JSON.stringify(
              {
                leaderPreferences: profile.plainLanguagePreferences || '未填写额外偏好，请遵循风控保守原则。',
                autoApproveMaxAmountWan: profile.autoApproveMaxAmountWan,
                enterpriseRuleRefs: (knowledgeRefs || []).slice(0, 5),
                item: {
                  targetKey: item.targetKey,
                  sourceSystem: item.sourceSystem,
                  processName: item.processName,
                  title: item.title,
                  detailText: detailText.slice(0, 3000),
                  applicant: item.ownerName,
                  extractedAmountWan: item.extractedAmountWan,
                  evidenceCount: item.evidenceCount,
                  isOverdue: cand.isOverdue,
                  priority: item.priority || '未标注',
                  formFields: item.formFields,
                  currentRuleDecision: item.decision,
                  currentRuleReason: item.reason,
                },
              },
              null,
              2
            ),
            responseSchema: LLM_PRE_REVIEW_SCHEMA,
          });
          const ev = (llmRes.data.evaluations || []).find((x) => x.targetKey === item.targetKey) || llmRes.data.evaluations?.[0];
          if (ev) {
            let dec: PersonalApprovalDecision = VALID_DECISIONS.has(ev.decision as PersonalApprovalDecision)
              ? (ev.decision as PersonalApprovalDecision)
              : 'must_review';
            let llmReason = `[AI 深度预审 · ${llmRes.model}] ${String(ev.reason || '').trim()}`;
            if (dec === 'suggest_approve' && item.extractedAmountWan !== null && item.extractedAmountWan > profile.autoApproveMaxAmountWan) {
              dec = 'must_review';
            }
            const govGuarded = applyGovernanceGuard(dec, llmReason);
            dec = govGuarded.decision;
            llmReason = govGuarded.reason;
            item = {
              ...item,
              decision: dec,
              engineSource: 'llm_preference',
              reason: llmReason,
              suggestedNote: noteFor(dec, String(ev.suggestedNote || '').trim()),
              confidence: Math.min(0.99, Math.max(0.5, Number(ev.confidence) || 0.84)),
            };
          }
          aiStatus = 'completed';
          aiMessage = `已联合模型 ${llmRes.model} 完成该审批单深度语义预审。`;
        } catch (err) {
          aiStatus = 'failed';
          aiMessage = `AI 深度预审调用失败（${err instanceof Error ? err.message : String(err)}），已保留确定性规则预审结果。`;
        }
      }
    }

    let paymentPreReview: PaymentPreReviewResult | undefined;
    if (isPaymentMode) {
      const amount = formatPaymentAmount(explicitAmountYuan, cand.extractedAmountWan);
      const safeReturnUrl = sanitizeSafeAuthorizedUrl(input.returnUrl);
      const confirmedOwnerName =
        typeof input.contactOwner === 'string' && input.contactOwner.trim()
          ? input.contactOwner.trim().slice(0, 48)
          : null;
      const oaStatus =
        typeof input.oaStatus === 'string' && input.oaStatus.trim()
          ? input.oaStatus.trim().slice(0, 80)
          : '未提供 OA 状态（预审未改动原单状态）';

      const normalizedEvidenceItems: PaymentPreReviewEvidenceView[] = Array.isArray(input.evidenceItems)
        ? input.evidenceItems
            .filter((ev) => ev && typeof ev === 'object' && String(ev.name || '').trim())
            .slice(0, 20)
            .map((ev, idx) => {
              const name = String(ev.name).trim().slice(0, 120);
              const category = typeof ev.category === 'string' && ev.category.trim() ? ev.category.trim().slice(0, 40) : null;
              const rawStatus = typeof ev.readStatus === 'string' ? ev.readStatus.trim() : '';
              let readStatus: PaymentEvidenceReadStatus = VALID_EVIDENCE_READ_STATUSES.has(rawStatus as PaymentEvidenceReadStatus)
                ? (rawStatus as PaymentEvidenceReadStatus)
                : ev.authorized === false
                  ? 'unauthorized'
                  : 'unknown';
              if (ev.authorized === false && readStatus === 'ok') {
                readStatus = 'unauthorized';
              }
              const candidateUrl = sanitizeSafeAuthorizedUrl(ev.url);
              if (readStatus === 'unauthorized') {
                return { id: String(ev.id || `ev-${idx + 1}`), name, category, readStatus, safeUrl: null, unavailableReason: '无权读取该原件链接' };
              }
              if (readStatus === 'failed') {
                return { id: String(ev.id || `ev-${idx + 1}`), name, category, readStatus, safeUrl: null, unavailableReason: '附件读取失败，暂时无法打开原件' };
              }
              if (readStatus === 'ok') {
                return {
                  id: String(ev.id || `ev-${idx + 1}`),
                  name,
                  category,
                  readStatus,
                  safeUrl: candidateUrl,
                  unavailableReason: candidateUrl ? null : '未提供可用的授权原件链接',
                };
              }
              return { id: String(ev.id || `ev-${idx + 1}`), name, category, readStatus: 'unknown', safeUrl: null, unavailableReason: '附件读取状态未核验' };
            })
        : [];

      const hasFailedOrUnauthorizedItem = normalizedEvidenceItems.some(
        (ev) => ev.readStatus === 'failed' || ev.readStatus === 'unauthorized'
      );
      const hasReadableAcceptanceProof = normalizedEvidenceItems.some(
        (ev) =>
          ev.readStatus === 'ok' &&
          Boolean(ev.safeUrl) &&
          ((ev.category || '').includes('验收') || ev.name.includes('验收'))
      );
      const allProvidedItemsReadable =
        normalizedEvidenceItems.length > 0 &&
        normalizedEvidenceItems.every((ev) => ev.readStatus === 'ok');

      // Derive rule & real version strictly from persisted rule/config metadata (never invent v1.0)
      const firstKnowledgeRef = (knowledgeRefs || [])[0];
      let ruleId: string | null = null;
      let ruleName: string | null = null;
      let ruleVersion: string | null = null;
      let ruleSource: string | null = null;
      let policyRef: string | null = null;

      if (processIdTrusted) {
        const matchedRuleTargetsPaymentOrAcceptance =
          matchedRule &&
          (matchedRule.name.includes('验收') ||
            (Array.isArray(matchedRule.conditions.processIds) &&
              matchedRule.conditions.processIds.includes(rawProcessId)));

        if (matchedRuleTargetsPaymentOrAcceptance && matchedRule) {
          ruleId = matchedRule.id;
          ruleName = matchedRule.name;
          ruleVersion = matchedRule.updatedAt ? `更新于 ${matchedRule.updatedAt.slice(0, 10)}` : null;
          ruleSource = '个人审批规则';
        } else if (profile.requireEvidenceForAcceptance) {
          ruleId = 'profile:require_evidence_for_acceptance';
          ruleName = '验收证明为必需';
          ruleVersion = profile.updatedAt ? `配置更新于 ${profile.updatedAt.slice(0, 10)}` : null;
          ruleSource = '个人预审配置';
          policyRef = '个人预审风控开关（requireEvidenceForAcceptance）';
        } else if (matchedRule) {
          ruleId = matchedRule.id;
          ruleName = matchedRule.name;
          ruleVersion = matchedRule.updatedAt ? `更新于 ${matchedRule.updatedAt.slice(0, 10)}` : null;
          ruleSource = '个人审批规则';
        } else if (firstKnowledgeRef) {
          ruleId = firstKnowledgeRef.id;
          ruleName = firstKnowledgeRef.title;
          ruleVersion = firstKnowledgeRef.updatedAt ? `更新于 ${firstKnowledgeRef.updatedAt.slice(0, 10)}` : null;
          ruleSource = '企业制度规则';
          policyRef = firstKnowledgeRef.policyRef || null;
        }
      }

      const effectiveEvidenceStatus: PaymentEvidenceStatus =
        explicitEvidenceStatus === 'unreadable' || normalizedEvidenceItems.some((ev) => ev.readStatus === 'failed')
          ? 'unreadable'
          : explicitEvidenceStatus === 'unauthorized' || normalizedEvidenceItems.some((ev) => ev.readStatus === 'unauthorized')
            ? 'unauthorized'
            : explicitEvidenceStatus === 'missing'
              ? 'missing'
              : explicitEvidenceStatus === 'available' || (allProvidedItemsReadable && hasReadableAcceptanceProof)
                ? 'available'
                : 'unknown';

      let verdict: PaymentPreReviewResult['verdict'] = 'unverified';
      let verdictLabel = '未核验';
      let verdictReason = '未核验，需人工确认。';
      let unverifiedReason: string | null = null;
      let missingItems: string[] = [];
      let actionText = '请返回原单人工核验。';

      if (!processIdTrusted) {
        verdict = 'unverified';
        verdictLabel = '未核验';
        verdictReason = '缺少可信流程 ID，未套用同名流程规则，需人工确认。';
        unverifiedReason = '未收到可信流程 ID（processId），系统已按 Fail-Closed 跳过同名流程匹配。';
        actionText = '请在原单据中确认可信流程 ID 后再核验，或由审批人按制度人工复核。';
        item = {
          ...item,
          decision: 'must_review',
          engineSource: 'fallback',
          matchedRuleId: null,
          matchedRuleName: null,
          reason: verdictReason,
          suggestedNote: '',
        };
      } else if (hasFailedOrUnauthorizedItem || effectiveEvidenceStatus === 'unreadable' || effectiveEvidenceStatus === 'unauthorized') {
        verdict = 'unverified';
        verdictLabel = '未核验';
        verdictReason = '附件读取失败或无权读取，未将其视作缺件，也不建议通过。';
        unverifiedReason =
          effectiveEvidenceStatus === 'unauthorized'
            ? '当前账号无权读取附件原件，无法确认材料是否齐全。'
            : '附件读取失败，无法确认材料是否齐全。';
        actionText = '请联系原单据管理员核查附件读取权限或接口故障后再重新核验；当前不建议通过。';
        item = {
          ...item,
          decision: 'must_review',
          reason: verdictReason,
          suggestedNote: '',
        };
      } else if (effectiveEvidenceStatus === 'missing') {
        verdict = 'missing_material';
        const requiresAcceptance =
          !ruleName || ruleName.includes('验收') || Boolean(profile.requireEvidenceForAcceptance);
        verdictLabel = requiresAcceptance ? '待补验收证明' : '待补材料';
        missingItems = [requiresAcceptance ? '验收证明' : '必需附件材料'];
        verdictReason = `已确认缺少必需材料：${missingItems.join('、')}，当前暂不能付款。`;
        actionText = `请补充「${missingItems.join('、')}」原件后重新核验，当前暂不能付款。`;
        item = {
          ...item,
          decision: 'must_review',
          reason: verdictReason,
          suggestedNote: '',
        };
      } else if (effectiveEvidenceStatus === 'available') {
        if (ruleName) {
          verdict = 'rule_passed';
          verdictLabel = '规则核验通过';
          verdictReason = `「${ruleName}」规则核验通过，所需原件已核验可读。此结果仅为只读预审，不代表已审批或已付款。`;
          actionText = '规则核验通过；请返回原单复核业务内容后，在泛微 OA 内自行作出审批决策。';
        } else {
          verdict = 'unverified';
          verdictLabel = '未核验';
          verdictReason = '未命中可用付款规则，需人工确认。';
          unverifiedReason = '当前流程下未找到已启用的付款核验规则。';
          actionText = '请返回原单由审批人按公司财务制度人工核验。';
        }
      } else {
        verdict = 'unverified';
        verdictLabel = '未核验';
        verdictReason = '未核验，需人工确认：上游未提供可信附件核验状态，未按附件数量推断缺件。';
        unverifiedReason = '上游未返回可信附件状态（未将空值或附件数量 0 视作缺件）。';
        actionText = '请返回原单人工核对验收证明等原件是否存在且可读。';
        item = {
          ...item,
          decision: 'must_review',
          reason: verdictReason,
          suggestedNote: '',
        };
      }

      paymentPreReview = {
        cardMode: 'payment_readonly',
        readOnly: true,
        processIdTrusted,
        verdict,
        verdictLabel,
        reason: verdictReason,
        amount,
        oaStatus,
        basis: {
          ruleId,
          ruleName,
          ruleVersion,
          ruleSource,
          policyRef,
          evidenceStatus: effectiveEvidenceStatus,
          evidenceItems: normalizedEvidenceItems,
          unverifiedReason,
        },
        nextStep: {
          actionText,
          missingItems,
          confirmedOwnerName,
          ownerNote: confirmedOwnerName ? null : '现有数据未确认具体责任人，请返回原单查看发起人或财务经办。',
          returnUrl: safeReturnUrl,
          returnUrlNote: safeReturnUrl ? null : '未提供可用的原单授权链接，请在泛微 OA 待办列表中按单号查找。',
        },
      };
    }

    // Unified final decision guard (P0-1): MUST execute BEFORE ledger persistence so card,
    // opinion draft, reason, ledger, backfill content, and downstream learning share ONE decision.
    if (input.deterministicGuard?.forceMustReview && item.decision !== 'suggest_reject') {
      const mergedRiskFlags = Array.from(
        new Set([...(item.riskFlags || []), ...(input.deterministicGuard.riskFlags || [])].filter(Boolean))
      );
      const guardReason =
        input.deterministicGuard.reason ||
        '存在未通过的确定性规则核验或数据一致性风险，已按安全护栏升级为「必须亲审」。';
      const guardNote =
        typeof input.deterministicGuard.suggestedNote === 'string'
          ? input.deterministicGuard.suggestedNote
          : '';
      item = {
        ...item,
        decision: 'must_review',
        reason: guardReason,
        suggestedNote: guardNote,
        riskFlags: mergedRiskFlags,
      };
    }

    const shouldPersistLedger = input.persistLedger !== false;
    const ledgerKind = input.ledgerKind === 'demo' ? 'demo' : 'official';
    const ledgerPrefix = ledgerKind === 'demo' ? 'edl' : 'epl';
    const ledgerId = shouldPersistLedger
      ? `${ledgerPrefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
      : `dry-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const ledgerTs = nowTimestamp();
    if (shouldPersistLedger) {
      this.db.insertEmbedPreReviewLedger(
        {
          id: ledgerId,
          userId: auth.user.id,
          sourceSystem: item.sourceSystem,
          externalId,
          title: item.title.slice(0, 200),
          processType: String(item.processName || input.formName || '').trim().slice(0, 100),
          amountWan: item.extractedAmountWan,
          decision: item.decision,
          confidence: item.confidence,
          riskFlags: item.riskFlags || [],
          matchedRuleIds: item.matchedRuleId ? [item.matchedRuleId] : [],
          knowledgeRefsCount: (knowledgeRefs || []).length,
          suggestedNote: String(item.suggestedNote || '').slice(0, E9_MAX_OPINION_LENGTH),
          reason: String(item.reason || '').slice(0, E9_MAX_OPINION_LENGTH),
          feedbackAction: null,
          finalOpinion: null,
          feedbackAt: null,
          distilledRuleId: null,
          snapshotHash: input.snapshotHash || '',
          snapshotVersion: input.snapshotVersion || '',
          snapshotPayloadJson: input.snapshotPayloadJson || '',
          adoptedAttemptId: null,
          adoptedOpinionHash: null,
          adoptedRevision: 0,
          adoptedSeq: 0,
          createdAt: ledgerTs,
          updatedAt: ledgerTs,
        },
        ledgerKind
      );
    }

    return {
      ledgerId,
      ...(input.snapshotHash ? { snapshotHash: input.snapshotHash } : {}),
      ...(input.snapshotVersion ? { snapshotVersion: input.snapshotVersion } : {}),
      item,
      profile: {
        agentName: profile.agentName,
        enabled: profile.enabled,
        autoApproveMaxAmountWan: profile.autoApproveMaxAmountWan,
        requireEvidenceForAcceptance: profile.requireEvidenceForAcceptance,
      },
      matchedKnowledgeRefs: knowledgeRefs || [],
      ...(paymentPreReview ? { paymentPreReview } : {}),
      aiStatus,
      aiMessage,
      llmConfigured,
    };
  }

  public recordEmbedFeedback(
    auth: AuthContext,
    ledgerId: string,
    input: {
      action: string;
      finalOpinion?: string | null;
      verifiedReadBack?: unknown;
      attemptId?: string;
      opinionHash?: string;
      requestId?: string;
      reviseAfterAdoption?: boolean;
      revisionSeq?: number;
      expectedRevision?: number;
      ledgerKind?: 'official' | 'demo';
      verifyWeaverUser?: (auth: AuthContext) => {
        ok: boolean;
        e9UserId?: string;
        e9UserName?: string;
        reason?: string;
      };
    }
  ): EmbedPreReviewLedgerEntry {
    const ledgerKind = input.ledgerKind === 'demo' ? 'demo' : 'official';
    const existing = this.db.getEmbedPreReviewLedgerById(ledgerId, ledgerKind);
    if (!existing) {
      throw new Error('NOT_FOUND:未找到指定的外部预审台账记录');
    }
    if (existing.userId !== auth.user.id) {
      throw new Error('权限不足：仅可提交本人名下预审台账的采纳反馈');
    }
    const action = String(input.action || '').trim();
    if (action !== 'adopted_direct' && action !== 'adopted_edited' && action !== 'ignored') {
      throw new Error('反馈类型必须为 adopted_direct、adopted_edited 或 ignored');
    }
    const isAdoption = action === 'adopted_direct' || action === 'adopted_edited';
    const isWeaverE9StrictLedger =
      existing.snapshotVersion === 'v2' ||
      String(existing.sourceSystem || '').trim().toLowerCase() === 'weaver_oa_e9';

    // P1-A: Every official E9 ledger feedback (first adoption, retry, same-text re-click, historical backfill, and ignored)
    // MUST pass active unique 1:1 self Weaver E9 user mapping verification AND match snapshot e9UserId if recorded.
    // The isolated 'demo' table (e9_demo_prereview_ledger) never touches real E9 records and is disabled in production.
    if (ledgerKind !== 'demo' && isWeaverE9StrictLedger && input.verifyWeaverUser) {
      const identity = input.verifyWeaverUser(auth);
      if (!identity.ok || !identity.e9UserId || !String(identity.e9UserId).trim()) {
        const reason = identity.reason || '当前登录账号的泛微 E9 人员身份映射无效或已停用，禁止提交或补录台账反馈。';
        throw Object.assign(new Error(reason), {
          statusCode: 403,
          code: 'E9_USER_MAPPING_INVALID',
          auditDenialAction: '泛微 E9 映射失效阻断预审台账反馈',
          auditDenialDetail: `${auth.user.name} 尝试提交泛微 E9 预审台账 ${ledgerId}（#${existing.externalId || '-'}）的 ${action} 反馈被拒绝：${reason}`,
        });
      }
      const currentE9UserId = String(identity.e9UserId).trim();
      if (existing.snapshotPayloadJson) {
        try {
          const parsedSnap = JSON.parse(existing.snapshotPayloadJson) as { e9UserId?: unknown };
          const snapE9UserId = typeof parsedSnap?.e9UserId === 'string' ? parsedSnap.e9UserId.trim() : '';
          if (snapE9UserId && snapE9UserId !== currentE9UserId) {
            const msg = `当前绑定的泛微 E9 账号（${currentE9UserId}）与预审快照记录的 E9 身份（${snapE9UserId}）不一致，已阻断反馈同步。`;
            throw Object.assign(new Error(msg), {
              statusCode: 403,
              code: 'E9_USER_MAPPING_MISMATCH',
              auditDenialAction: '泛微 E9 身份变更阻断预审台账反馈',
              auditDenialDetail: `${auth.user.name} 尝试提交泛微 E9 预审台账 ${ledgerId}（#${existing.externalId || '-'}）的 ${action} 反馈被拒绝：${msg}`,
            });
          }
        } catch (parseErr) {
          if (parseErr && typeof parseErr === 'object' && 'statusCode' in parseErr) {
            throw parseErr;
          }
        }
      }
    }
    const currentRevision = Number.isFinite(Number(existing.adoptedRevision)) ? Number(existing.adoptedRevision) : 0;
    const currentSeq = Number.isFinite(Number(existing.adoptedSeq)) ? Number(existing.adoptedSeq) : 0;
    const wasAlreadyAdopted =
      currentRevision > 0 ||
      currentSeq > 0 ||
      existing.feedbackAction === 'adopted_direct' ||
      existing.feedbackAction === 'adopted_edited';

    // Validate optional revisionSeq / expectedRevision strictly
    const hasRevisionSeq = input.revisionSeq !== undefined && input.revisionSeq !== null;
    let revisionSeq: number | undefined;
    if (hasRevisionSeq) {
      if (!Number.isInteger(input.revisionSeq) || Number(input.revisionSeq) < 1 || Number(input.revisionSeq) > 1_000_000) {
        throw Object.assign(new Error('修订序号（revisionSeq）必须为正整数'), {
          statusCode: 400,
          code: 'INVALID_REVISION_SEQ',
        });
      }
      revisionSeq = Number(input.revisionSeq);
    }
    const hasExpectedRevision = input.expectedRevision !== undefined && input.expectedRevision !== null;
    let expectedRevision: number | undefined;
    if (hasExpectedRevision) {
      if (!Number.isInteger(input.expectedRevision) || Number(input.expectedRevision) < 0 || Number(input.expectedRevision) > 1_000_000) {
        throw Object.assign(new Error('期望修订版本（expectedRevision）必须为非负整数'), {
          statusCode: 400,
          code: 'INVALID_EXPECTED_REVISION',
        });
      }
      expectedRevision = Number(input.expectedRevision);
    }

    // Ledger-2: Already-adopted record can NEVER be downgraded to 'ignored'.
    if (!isAdoption && wasAlreadyAdopted) {
      throw Object.assign(new Error('该预审记录已完成有效回填采纳，不能变更为「忽略」'), {
        statusCode: 409,
        code: 'ALREADY_ADOPTED',
      });
    }

    // P0 (#4): E9 strict feedback (both adoption and unadopted ignored) MUST supply requestId matching ledger externalId.
    const providedRequestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (isWeaverE9StrictLedger && (isAdoption || !wasAlreadyAdopted)) {
      if (!providedRequestId) {
        throw Object.assign(new Error('泛微 E9 预审反馈缺少单据编号（requestId），已拒绝记录'), {
          statusCode: 400,
          code: 'REQUEST_ID_REQUIRED',
        });
      }
      if (existing.externalId && providedRequestId !== existing.externalId) {
        throw Object.assign(new Error('泛微 E9 反馈单据 ID 与预审台账不一致，已拒绝记录'), {
          statusCode: 400,
          code: 'REQUEST_ID_MISMATCH',
        });
      }
    }

    if (isAdoption && input.verifiedReadBack === false) {
      throw Object.assign(new Error('未完成 WfForm 回读确认，禁止计为采纳'), {
        statusCode: 400,
        code: 'WRITE_NOT_VERIFIED',
      });
    }

    // Ledger-3: NEVER silently truncate finalOpinion before hashing! Enforce explicit unified cap.
    const finalOpinionNormalized = input.finalOpinion !== undefined && input.finalOpinion !== null
      ? normalizeOpinionText(input.finalOpinion)
      : '';
    if (finalOpinionNormalized.length > E9_MAX_OPINION_LENGTH) {
      throw Object.assign(new Error(`审批意见长度（${finalOpinionNormalized.length} 字）超过上限 ${E9_MAX_OPINION_LENGTH} 字，已拒绝截断保存`), {
        statusCode: 400,
        code: 'OPINION_TOO_LONG',
      });
    }
    const finalOpinion = finalOpinionNormalized ? finalOpinionNormalized : null;

    let adoptedAttemptId: string | null = null;
    let adoptedOpinionHash: string | null = null;
    let effectiveAction: EmbedPreReviewFeedbackAction = action;
    let isAuditedRevision = false;
    let isSeqOnlyAdvance = false;

    const buildStaleRevisionError = (latest: EmbedPreReviewLedgerEntry) =>
      Object.assign(
        new Error(
          `该采纳反馈版本已过期（当前已处理至操作序号 ${latest.adoptedSeq ?? 0}，业务修订第 ${latest.adoptedRevision ?? 0} 版），已拒绝用旧意见覆盖最新记录`
        ),
        {
          statusCode: 409,
          code: 'STALE_REVISION',
          currentAdoptedRevision: latest.adoptedRevision ?? 0,
          currentAdoptedSeq: latest.adoptedSeq ?? 0,
          currentAttemptId: latest.adoptedAttemptId ?? null,
          currentOpinionHash: latest.adoptedOpinionHash ?? null,
        }
      );

    if (isAdoption && existing.snapshotVersion === 'v2') {
      if (input.verifiedReadBack !== true) {
        throw Object.assign(new Error('缺少宿主 WfForm 权威回读确认（verifiedReadBack: true），禁止计为采纳'), {
          statusCode: 400,
          code: 'WRITE_NOT_VERIFIED',
        });
      }
      const attemptId = String(input.attemptId || '').trim();
      if (!attemptId || attemptId.length < 4 || attemptId.length > 128) {
        throw Object.assign(new Error('缺少有效的回填尝试编号（attemptId），禁止计为采纳'), {
          statusCode: 400,
          code: 'ATTEMPT_ID_REQUIRED',
        });
      }
      if (input.requestId && existing.externalId && String(input.requestId).trim() !== existing.externalId) {
        throw Object.assign(new Error('采纳回执单据 ID 与台账不一致，已拒绝记录'), {
          statusCode: 400,
          code: 'REQUEST_ID_MISMATCH',
        });
      }
      if (!finalOpinion) {
        throw Object.assign(new Error('采纳反馈缺少实际写入意见全文（finalOpinion）'), {
          statusCode: 400,
          code: 'FINAL_OPINION_REQUIRED',
        });
      }
      const computedOpinionHash = computeSha256Hex(finalOpinion);
      if (input.opinionHash && String(input.opinionHash).trim() !== computedOpinionHash) {
        throw Object.assign(new Error('采纳意见指纹（opinionHash）与全文不一致，已拒绝记录'), {
          statusCode: 400,
          code: 'OPINION_HASH_MISMATCH',
        });
      }
      // Idempotency / conflict / out-of-order stale rejection / duplicate adoption / explicit post-adoption revision
      if (wasAlreadyAdopted) {
        if (existing.adoptedAttemptId === attemptId) {
          if (existing.adoptedOpinionHash !== computedOpinionHash) {
            throw Object.assign(new Error('同一尝试编号（attemptId）已绑定不同审批意见，已拒绝冲突提交'), {
              statusCode: 409,
              code: 'ATTEMPT_CONFLICT',
              currentAdoptedRevision: currentRevision,
              currentAdoptedSeq: currentSeq,
              currentAttemptId: existing.adoptedAttemptId ?? null,
              currentOpinionHash: existing.adoptedOpinionHash ?? null,
            });
          }
          if (revisionSeq !== undefined && currentSeq > 0 && revisionSeq !== currentSeq) {
            throw Object.assign(new Error('同一尝试编号（attemptId）携带了不同的操作序号，已拒绝冲突提交'), {
              statusCode: 409,
              code: 'ATTEMPT_CONFLICT',
              currentAdoptedRevision: currentRevision,
              currentAdoptedSeq: currentSeq,
              currentAttemptId: existing.adoptedAttemptId ?? null,
              currentOpinionHash: existing.adoptedOpinionHash ?? null,
            });
          }
          return existing;
        } else {
          // Different attemptId reusing the exact same current operation sequence MUST be rejected explicitly!
          if (revisionSeq !== undefined && currentSeq > 0 && revisionSeq === currentSeq) {
            throw Object.assign(
              new Error(`操作序号 ${revisionSeq} 已被其他已确认操作占用，已拒绝冲突提交`),
              {
                statusCode: 409,
                code: 'SEQUENCE_CONFLICT',
                currentAdoptedRevision: currentRevision,
                currentAdoptedSeq: currentSeq,
                currentAttemptId: existing.adoptedAttemptId ?? null,
                currentOpinionHash: existing.adoptedOpinionHash ?? null,
              }
            );
          }
          // Out-of-order delayed revision arriving after a newer operation sequence MUST be rejected strictly!
          if (revisionSeq !== undefined && revisionSeq < currentSeq) {
            throw buildStaleRevisionError(existing);
          }
          if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
            throw buildStaleRevisionError(existing);
          }
          if (input.reviseAfterAdoption !== true) {
            throw Object.assign(new Error('该预审记录已完成一次有效采纳，禁止重复计数或覆盖'), {
              statusCode: 409,
              code: 'DUPLICATE_ADOPTION',
            });
          }
          // Reverting/repeating identical opinion text does NOT bump business revision count,
          // BUT MUST advance adopted_seq AND associate the latest attemptId atomically so retries succeed idempotently!
          if (existing.adoptedOpinionHash && existing.adoptedOpinionHash === computedOpinionHash) {
            if (revisionSeq === undefined) {
              return existing;
            }
            isSeqOnlyAdvance = true;
          } else {
            isAuditedRevision = true;
          }
        }
      }
      // Derive honest classification from exact normalized text vs suggested note
      const normSuggested = normalizeOpinionText(existing.suggestedNote || '');
      effectiveAction = normSuggested && finalOpinion === normSuggested ? 'adopted_direct' : 'adopted_edited';
      adoptedAttemptId = attemptId;
      adoptedOpinionHash = computedOpinionHash;
    }

    const ts = nowTimestamp();
    const atomicMode = !isAdoption
      ? 'ignore_if_unadopted'
      : isSeqOnlyAdvance
        ? 'monotonic_seq_only'
        : revisionSeq !== undefined
          ? 'monotonic_revision'
          : wasAlreadyAdopted
            ? 'cas_increment'
            : 'first_adoption';

    const updateRes = this.db.updateEmbedPreReviewFeedbackAtomic({
      id: ledgerId,
      userId: auth.user.id,
      feedbackAction: effectiveAction,
      finalOpinion,
      feedbackAt: ts,
      updatedAt: ts,
      adoptedAttemptId,
      adoptedOpinionHash,
      mode: atomicMode,
      nextSeq: revisionSeq,
      expectedRevision: expectedRevision ?? currentRevision,
      tableKind: ledgerKind,
    });

    if (!updateRes.entry) {
      throw new Error('NOT_FOUND:预审台账更新失败');
    }
    if (!updateRes.updated) {
      const latest = updateRes.entry;
      if (isAdoption && adoptedAttemptId && adoptedOpinionHash) {
        if (latest.adoptedAttemptId === adoptedAttemptId) {
          if (
            latest.adoptedOpinionHash !== adoptedOpinionHash ||
            (revisionSeq !== undefined && (latest.adoptedSeq ?? 0) > 0 && revisionSeq !== (latest.adoptedSeq ?? 0))
          ) {
            throw Object.assign(new Error('同一尝试编号（attemptId）已绑定不同意见或序号，已拒绝冲突提交'), {
              statusCode: 409,
              code: 'ATTEMPT_CONFLICT',
              currentAdoptedRevision: latest.adoptedRevision ?? 0,
              currentAdoptedSeq: latest.adoptedSeq ?? 0,
              currentAttemptId: latest.adoptedAttemptId ?? null,
              currentOpinionHash: latest.adoptedOpinionHash ?? null,
            });
          }
          return latest;
        }
        if (revisionSeq !== undefined && (latest.adoptedSeq ?? 0) > 0 && revisionSeq === (latest.adoptedSeq ?? 0)) {
          throw Object.assign(new Error(`操作序号 ${revisionSeq} 已被其他已确认操作占用，已拒绝冲突提交`), {
            statusCode: 409,
            code: 'SEQUENCE_CONFLICT',
            currentAdoptedRevision: latest.adoptedRevision ?? 0,
            currentAdoptedSeq: latest.adoptedSeq ?? 0,
            currentAttemptId: latest.adoptedAttemptId ?? null,
            currentOpinionHash: latest.adoptedOpinionHash ?? null,
          });
        }
        if (revisionSeq !== undefined && revisionSeq < (latest.adoptedSeq ?? 0)) {
          throw buildStaleRevisionError(latest);
        }
        if (input.reviseAfterAdoption !== true && ((latest.adoptedRevision ?? 0) > 0 || (latest.adoptedSeq ?? 0) > 0)) {
          throw Object.assign(new Error('该预审记录已完成一次有效采纳，禁止重复计数或覆盖'), {
            statusCode: 409,
            code: 'DUPLICATE_ADOPTION',
          });
        }
        throw buildStaleRevisionError(latest);
      }
      if (
        !isAdoption &&
        ((latest.adoptedRevision ?? 0) > 0 ||
          (latest.adoptedSeq ?? 0) > 0 ||
          latest.feedbackAction === 'adopted_direct' ||
          latest.feedbackAction === 'adopted_edited')
      ) {
        throw Object.assign(new Error('该预审记录已完成有效回填采纳，不能变更为「忽略」'), {
          statusCode: 409,
          code: 'ALREADY_ADOPTED',
        });
      }
      throw buildStaleRevisionError(latest);
    }

    const updated = updateRes.entry;
    if (!isSeqOnlyAdvance) {
      this.auditApproval(
        auth,
        'System',
        ledgerId,
        isAuditedRevision ? '修订外部预审采纳意见' : '记录外部预审采纳反馈',
        isAuditedRevision
          ? `${auth.user.name} 修订外部预审台账 ${ledgerId}（${existing.externalId}）采纳意见：${existing.feedbackAction} -> ${effectiveAction}（rev=${currentRevision} -> ${updated.adoptedRevision ?? 0}，seq=${currentSeq} -> ${updated.adoptedSeq ?? 0}，prevAttemptId=${existing.adoptedAttemptId || '-'} -> attemptId=${adoptedAttemptId}，prevHash=${(existing.adoptedOpinionHash || '').slice(0, 12)} -> hash=${(adoptedOpinionHash || '').slice(0, 12)}，原意见「${(existing.finalOpinion || '').slice(0, 60)}」-> 新意见「${(finalOpinion || '').slice(0, 60)}」）。`
          : `${auth.user.name} 对外部预审台账 ${ledgerId}（${existing.externalId}）反馈：${effectiveAction}${updated.adoptedRevision ? `（rev=${updated.adoptedRevision}, seq=${updated.adoptedSeq ?? 0}）` : ''}${adoptedAttemptId ? `（attemptId=${adoptedAttemptId}）` : ''}。`
      );
    } else {
      this.auditApproval(
        auth,
        'System',
        ledgerId,
        '确认外部预审操作序号',
        `${auth.user.name} 再次确认外部预审台账 ${ledgerId}（${existing.externalId}）同文意见：seq=${currentSeq} -> ${updated.adoptedSeq ?? 0}，业务修订次数保持 rev=${updated.adoptedRevision ?? 0}（attemptId=${adoptedAttemptId}）。`
      );
    }
    return updated;
  }

  public getEmbedLedgerAndStats(
    auth: AuthContext,
    opts: {
      scope?: 'self' | 'enterprise';
      decision?: PersonalApprovalDecision;
      feedbackAction?: EmbedPreReviewFeedbackAction | 'pending';
      limit?: number;
      ledgerKind?: 'official' | 'demo';
    } = {}
  ): EmbedPreReviewLedgerResponse {
    const ledgerKind = opts.ledgerKind === 'demo' ? 'demo' : 'official';
    const canViewEnterprise =
      ledgerKind === 'official' && this.security.resolveEffectiveDataAccess(auth).isEnterprise;
    const requestedScope = opts.scope === 'enterprise' ? 'enterprise' : 'self';
    if (requestedScope === 'enterprise' && !canViewEnterprise) {
      throw new Error('权限不足：仅企业全局视角角色可查看全企业预审 ROI 汇总');
    }
    const scope: 'self' | 'enterprise' = requestedScope;
    const userIdFilter = scope === 'enterprise' ? undefined : auth.user.id;

    // Aggregate ROI stats across all records in scope (up to 2000 recent entries)
    const allInScope = this.db.listEmbedPreReviewLedger({ userId: userIdFilter, limit: 2000, tableKind: ledgerKind });
    const filtered = this.db.listEmbedPreReviewLedger({
      userId: userIdFilter,
      decision: opts.decision,
      feedbackAction: opts.feedbackAction,
      limit: Math.min(500, Math.max(1, Math.floor(opts.limit ?? 100))),
      tableKind: ledgerKind,
    });

    const directAdoptMinutes = 3;
    const editedAdoptMinutes = 1.5;
    let highRiskCount = 0;
    let mustReviewCount = 0;
    let suggestRejectCount = 0;
    let suggestApproveCount = 0;
    let adoptedDirectCount = 0;
    let adoptedEditedCount = 0;
    let ignoredCount = 0;
    let distilledCount = 0;
    const sourceMap = new Map<string, number>();

    for (const row of allInScope) {
      if (row.decision === 'must_review') mustReviewCount += 1;
      else if (row.decision === 'suggest_reject') suggestRejectCount += 1;
      else suggestApproveCount += 1;
      if (row.decision === 'must_review' || row.decision === 'suggest_reject' || row.riskFlags.length > 0) {
        highRiskCount += 1;
      }
      if (row.feedbackAction === 'adopted_direct') adoptedDirectCount += 1;
      else if (row.feedbackAction === 'adopted_edited') adoptedEditedCount += 1;
      else if (row.feedbackAction === 'ignored') ignoredCount += 1;
      if (row.distilledRuleId) distilledCount += 1;
      sourceMap.set(row.sourceSystem, (sourceMap.get(row.sourceSystem) || 0) + 1);
    }

    const feedbackCount = adoptedDirectCount + adoptedEditedCount + ignoredCount;
    const pendingFeedbackCount = Math.max(0, allInScope.length - feedbackCount);
    const adoptionRate =
      feedbackCount > 0 ? Number((((adoptedDirectCount + adoptedEditedCount) / feedbackCount) * 100).toFixed(1)) : 0;
    const estimatedMinutesSaved = Number(
      (adoptedDirectCount * directAdoptMinutes + adoptedEditedCount * editedAdoptMinutes).toFixed(1)
    );

    const stats: EmbedPreReviewRoiStats = {
      scope,
      totalCount: allInScope.length,
      highRiskCount,
      mustReviewCount,
      suggestRejectCount,
      suggestApproveCount,
      adoptedDirectCount,
      adoptedEditedCount,
      ignoredCount,
      pendingFeedbackCount,
      feedbackCount,
      adoptionRate,
      distilledCount,
      directAdoptMinutes,
      editedAdoptMinutes,
      estimatedMinutesSaved,
      formulaLabel: `估算公式：直接采纳 × ${directAdoptMinutes} 分钟 + 改写采纳 × ${editedAdoptMinutes} 分钟（仅基于真实台账记录计算，供 ROI 参考）`,
      bySource: Array.from(sourceMap.entries())
        .map(([sourceSystem, count]) => ({ sourceSystem, count }))
        .sort((a, b) => b.count - a.count),
    };

    return {
      scope,
      canViewEnterprise,
      stats,
      entries: filtered,
    };
  }

  public distillRuleFromEmbedLedger(
    auth: AuthContext,
    ledgerId: string,
    input: {
      name?: string;
      description?: string;
      priority?: number;
      decision?: PersonalApprovalDecision;
      conditions?: PersonalApprovalRuleConditions;
      suggestedNote?: string;
    }
  ): { rule: PersonalApprovalRule; entry: EmbedPreReviewLedgerEntry } {
    const existing = this.db.getEmbedPreReviewLedgerById(ledgerId);
    if (!existing) {
      throw new Error('NOT_FOUND:未找到指定的外部预审台账记录');
    }
    if (existing.userId !== auth.user.id) {
      throw new Error('权限不足：仅可从本人名下的预审台账沉淀规则');
    }

    const defaultNote = (existing.finalOpinion || existing.suggestedNote || '').trim().slice(0, 200);
    const defaultName = `${existing.sourceSystem} · ${existing.processType || existing.title}`.slice(0, 72);
    const rawConditions: PersonalApprovalRuleConditions = input.conditions && Object.keys(input.conditions).length > 0
      ? input.conditions
      : {
          sourceSystems: [existing.sourceSystem],
          ...(existing.processType ? { keywords: [existing.processType.slice(0, 20)] } : {}),
        };

    const rule = this.createRule(auth, {
      name: String(input.name || defaultName).trim().slice(0, 80),
      description: String(
        input.description ??
          `沉淀自副驾预审台账 ${existing.id}（外部单号：${existing.externalId || '未标注'}）`
      ).trim().slice(0, 300),
      enabled: true,
      priority: input.priority !== undefined ? Number(input.priority) : 25,
      decision: input.decision && VALID_DECISIONS.has(input.decision) ? input.decision : existing.decision,
      conditions: rawConditions,
      suggestedNote: String(input.suggestedNote ?? defaultNote).trim().slice(0, 200),
      sourceOrigin: 'distilled',
    });

    const updated = this.db.markEmbedPreReviewDistilled({
      id: ledgerId,
      ruleId: rule.id,
      updatedAt: nowTimestamp(),
    });

    return {
      rule,
      entry: updated || { ...existing, distilledRuleId: rule.id },
    };
  }

  public async batchDecide(auth: AuthContext, params: {
    action: 'approve' | 'reject'; items: PersonalApprovalBatchDecideItemInput[]; noteOverride?: string;
  }): Promise<PersonalApprovalBatchDecideResult> {
    if (params.action !== 'approve' && params.action !== 'reject') throw new Error('批量操作类型必须为 approve 或 reject');
    if (!Array.isArray(params.items) || params.items.length === 0) throw new Error('请至少勾选 1 项待审批事项');
    if (params.items.length > 50) throw new Error('单次批量签批最多支持 50 项');

    const { profile } = this.getOrInitProfileAndRules(auth);
    const approved = params.action === 'approve';
    const fallbackNote = String(params.noteOverride || '').trim() || (approved ? profile.defaultApproveNote : profile.defaultRejectNote);
    const results: PersonalApprovalBatchDecideResult['results'] = [];

    // Pre-load & index snapshots once instead of N+1 DB full-table queries inside the loop
    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const workItemById = new Map(this.db.getWorkItems().map((w) => [w.id, w]));
    const executionById = new Map(this.db.getExecutions().map((e) => [e.id, e]));
    const pendingApprovalsByTarget = new Map<string, ReturnType<HAFlowDatabase['getApprovals']>>();
    for (const ap of this.db.getApprovals()) {
      if (ap.status !== '待审批') continue;
      let bucket = pendingApprovalsByTarget.get(ap.targetId);
      if (!bucket) { bucket = []; pendingApprovalsByTarget.set(ap.targetId, bucket); }
      bucket.push(ap);
    }
    let nextEvSeq = 300 + this.db.getEvidence().length;

    for (const item of params.items) {
      const kind = item.targetKind;
      const targetId = String(item.targetId || '').trim();
      const stepId = item.stepId ? String(item.stepId).trim() : undefined;
      const targetKey = kind === 'agent_step' && stepId ? `${kind}:${targetId}:${stepId}` : `${kind}:${targetId}`;
      const note = String(item.note || '').trim() || fallbackNote;
      try {
        if (kind === 'work_acceptance') {
          if (!this.security.hasPermission(auth, 'workitem:accept')) throw new Error('权限不足：当前角色缺少 workitem:accept 验收权限');
          const wi = workItemById.get(targetId);
          if (!wi) throw new Error('未找到对应工作事项');
          if (!this.security.canAcceptWorkItem(auth, wi)) throw new Error('数据权限不足：无权验收该部门或项目的工作事项');
          if (wi.status !== '待验收') throw new Error(`当前状态为「${wi.status}」，已非待验收状态`);
          const acceptCheck = validateSevenElements(wi, { users, projects });
          if (!acceptCheck.valid) throw new Error(formatSevenElementsError(acceptCheck, '任务七要素不完整，拒绝流转'));
          const newStatus: WorkItemStatus = approved ? '已完成' : '进行中';
          this.runtime.assertStatusTransition(wi, newStatus);
          const ts = nowTimestamp();
          const evId = `EV-${++nextEvSeq}`;
          const updated: WorkItem = {
            ...wi, status: newStatus, completedAt: approved ? todayIso() : undefined, acceptanceNote: note,
            acceptedBy: approved ? auth.user.name : undefined, acceptedAt: approved ? ts : undefined,
            evidenceIds: [...wi.evidenceIds, evId], lastUpdatedAt: ts,
          };
          const pendingAps = pendingApprovalsByTarget.get(wi.id) || [];
          this.db.runInTransaction(() => {
            this.db.upsertEvidence({
              id: evId, type: '验收记录', title: approved ? `审批代理批量验收通过：${wi.id}` : `审批代理批量验收退回：${wi.id}`,
              summary: note, sourceSystem: '人工提交', sourceExternalId: `BATCH-ACCEPT-${wi.id}`,
              createdAt: ts, createdBy: auth.user.name, relatedWorkItemId: wi.id,
            });
            this.db.upsertWorkItem(updated);
            for (const ap of pendingAps) {
              this.db.upsertApproval({ ...ap, status: approved ? '已批准' : '已驳回', decidedAt: ts, comment: note });
            }
            this.auditApproval(auth, 'WorkItem', wi.id, approved ? '通过个人审批代理批量验收通过' : '通过个人审批代理批量验收退回', `${auth.user.name} 经「${profile.agentName}」批量${approved ? '批准通过' : '退回修改'}任务「${wi.title}」，批示：${note}`);
          });
          workItemById.set(wi.id, updated);
          pendingApprovalsByTarget.delete(wi.id);
          results.push({ targetKey, targetKind: kind, targetId, ok: true, message: approved ? '已验收通过' : '已退回修改' });
        } else if (kind === 'agent_step') {
          if (!this.security.hasPermission(auth, 'agent:execute_high_risk')) throw new Error('权限不足：当前角色缺少高风险步骤放行权限');
          if (!stepId) throw new Error('缺少执行步骤编号 stepId');
          const ex = executionById.get(targetId);
          if (!ex) throw new Error('未找到执行实例');
          const wi = workItemById.get(ex.workItemId);
          if (!wi || !this.security.canControlExecution(auth, wi)) throw new Error('权限不足：无权审批该执行实例的高风险步骤');
          this.runtime.approveHighRiskStep({ executionId: targetId, stepId, approved, comment: note, actorId: auth.user.id, actorName: auth.user.name });
          results.push({ targetKey, targetKind: kind, targetId, ok: true, message: approved ? '已批准放行执行' : '已驳回执行申请' });
        } else if (kind === 'workflow_approval') {
          if (!this.security.hasPermission(auth, 'workflow:approve')) throw new Error('权限不足：当前角色缺少跨系统流程审批权限');
          await this.workflowEngine.resolveWorkflowApproval({ runId: targetId, approved, comment: note, actorId: auth.user.id, actorName: auth.user.name, actorRoleCode: auth.role.code });
          results.push({ targetKey, targetKind: kind, targetId, ok: true, message: approved ? '已放行跨系统流程' : '已驳回并终止流程' });
        } else {
          throw new Error('该类型审批（立项/独立审批）需进入详情页逐项核验，不支持盲批');
        }
      } catch (err) {
        results.push({ targetKey, targetKind: kind, targetId, ok: false, message: err instanceof Error ? err.message : String(err) });
      }
    }

    const succeededCount = results.filter((r) => r.ok).length;
    return { action: params.action, totalRequested: results.length, succeededCount, failedCount: results.length - succeededCount, results };
  }

  /**
   * Executes bounded, formally authorized delegated approvals strictly inside
   * UnifiedElectronicFence (3-way amount ceiling, daily quotas, evidence grounding,
   * confidence threshold, zero risk flags, time window, and owner match).
   */
  public async executeDelegatedApprovals(
    auth: AuthContext,
    params: {
      grantId: string;
      items: Array<{
        targetKind: ApprovalTargetKind;
        targetId: string;
        decision: DelegatedApprovalActionDecision;
        systemKey?: string;
        processCode?: string;
        amountWan?: number | null;
        confidence?: number | null;
        evidenceCount?: number;
        evidenceRefs?: string[];
        riskFlags?: string[];
        note?: string;
      }>;
    }
  ): Promise<DelegatedApprovalRunResult> {
    if (!this.electronicFence) {
      throw new Error('电子围栏服务未就绪，已按 Fail-Closed 拒绝执行授权代理审批');
    }
    const { profile } = this.getOrInitProfileAndRules(auth);
    if (!profile.enabled) {
      throw new Error('个人审批代理已停用，无法执行授权代理审批');
    }
    if (profile.autonomyMode !== 'delegated_auto') {
      throw new Error(`当前审批代理模式为「${profile.autonomyMode}」，必须显式切换为「delegated_auto」后方可启用授权代理审批`);
    }
    const grantId = String(params.grantId || '').trim();
    if (!grantId) {
      throw new Error('缺少正式代理授权书编号 grantId，严禁无授权自主审批');
    }
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw new Error('请至少提供 1 项待评估审批事项');
    }
    if (params.items.length > 50) {
      throw new Error('单次授权代理审批最多处理 50 项');
    }

    const users = this.db.getUsers();
    const projects = this.db.getProjects();
    const workItemById = new Map(this.db.getWorkItems().map((w) => [w.id, w]));
    const pendingApprovalsByTarget = new Map<string, ReturnType<HAFlowDatabase['getApprovals']>>();
    for (const ap of this.db.getApprovals()) {
      if (ap.status !== '待审批') continue;
      let bucket = pendingApprovalsByTarget.get(ap.targetId);
      if (!bucket) { bucket = []; pendingApprovalsByTarget.set(ap.targetId, bucket); }
      bucket.push(ap);
    }
    let nextEvSeq = 500 + this.db.getEvidence().length;

    const results: DelegatedApprovalRunItemResult[] = [];
    for (const item of params.items) {
      const kind = item.targetKind;
      const targetId = String(item.targetId || '').trim();
      const decision: DelegatedApprovalActionDecision = item.decision === 'reject' ? 'reject' : 'approve';
      const approved = decision === 'approve';
      const targetKey = `${kind}:${targetId}`;
      const note =
        String(item.note || '').trim() ||
        (approved ? `${profile.defaultApproveNote}（授权代理 ${grantId}）` : `${profile.defaultRejectNote}（授权代理 ${grantId}）`);

      // Derive authoritative amount & evidence count from DB when target is internal work item
      let effectiveAmountWan: number | null =
        item.amountWan !== undefined && item.amountWan !== null && Number.isFinite(Number(item.amountWan))
          ? Number(item.amountWan)
          : null;
      let effectiveEvidenceCount = Math.max(0, Math.round(Number(item.evidenceCount ?? 0)));
      const effectiveEvidenceRefs = Array.isArray(item.evidenceRefs) ? [...item.evidenceRefs] : [];
      const riskFlags = Array.isArray(item.riskFlags) ? [...item.riskFlags] : [];
      const wi = kind === 'work_acceptance' ? workItemById.get(targetId) : undefined;
      if (wi) {
        if (effectiveAmountWan === null) {
          effectiveAmountWan = extractAmountInWan(`${wi.title} ${wi.objective} ${wi.acceptanceCriteria}`);
        }
        effectiveEvidenceCount = Math.max(effectiveEvidenceCount, (wi.evidenceIds || []).length);
        if (effectiveEvidenceRefs.length === 0 && (wi.evidenceIds || []).length > 0) {
          effectiveEvidenceRefs.push(...wi.evidenceIds.slice(0, 10));
        }
      }
      const isFinancialTarget =
        kind === 'weaver_e9_workflow' ||
        (wi ? /合同|付款|支付|采购|预算|报价|发票|报销/.test(`${wi.title} ${wi.objective}`) : false);

      const fenceRes = this.electronicFence.evaluate({
        channel: 'delegated_approval',
        actorId: auth.user.id,
        actorName: auth.user.name,
        roleCode: auth.role.code,
        actionName: `delegated_approval.${kind}.${decision}`,
        displayName: `授权代理${approved ? '通过' : '驳回'} (${kind})`,
        riskLevel: kind === 'agent_step' ? 'critical' : kind === 'weaver_e9_workflow' ? 'high' : 'standard',
        accessMode: 'write',
        requiresExternalConnector: kind === 'weaver_e9_workflow',
        grantId,
        targetKind: kind,
        targetId,
        systemKey: item.systemKey || (kind === 'weaver_e9_workflow' ? 'weaver_e9' : 'haflow'),
        processCode: item.processCode,
        decision,
        amountWan: effectiveAmountWan,
        amountRequired: isFinancialTarget,
        profileMaxAmountWan: profile.autoApproveMaxAmountWan,
        evidenceCount: effectiveEvidenceCount,
        evidenceRefs: effectiveEvidenceRefs,
        confidence: item.confidence !== undefined && item.confidence !== null ? Number(item.confidence) : 0,
        riskFlags,
      });

      if (fenceRes.outcome !== 'allow') {
        this.electronicFence.recordDelegatedExecution({
          grantId,
          grantorUserId: auth.user.id,
          targetKind: kind,
          targetId,
          decision,
          amountWan: effectiveAmountWan,
          confidence: item.confidence ?? null,
          evidenceCount: effectiveEvidenceCount,
          fenceLogId: fenceRes.logId,
          executionStatus: 'blocked_fence',
          note: fenceRes.reason,
          detail: { outcome: fenceRes.outcome, triggeredRules: fenceRes.triggeredRules },
        });
        results.push({
          targetKey,
          targetKind: kind,
          targetId,
          decision,
          executionStatus: 'blocked_fence',
          ok: false,
          grantId: fenceRes.grantId,
          fenceLogId: fenceRes.logId,
          fenceOutcome: fenceRes.outcome,
          reason: fenceRes.reason,
          triggeredRules: fenceRes.triggeredRules,
        });
        continue;
      }

      try {
        if (kind === 'work_acceptance') {
          if (!this.security.hasPermission(auth, 'workitem:accept')) {
            throw new Error('权限不足：授权人本人缺少 workitem:accept 验收权限');
          }
          if (!wi) throw new Error('未找到对应工作事项');
          if (!this.security.canAcceptWorkItem(auth, wi)) {
            throw new Error('数据权限不足：授权人无权验收该部门或项目的工作事项');
          }
          if (wi.status !== '待验收') {
            throw new Error(`当前状态为「${wi.status}」，已非待验收状态`);
          }
          const acceptCheck = validateSevenElements(wi, { users, projects });
          if (!acceptCheck.valid) {
            throw new Error(formatSevenElementsError(acceptCheck, '任务七要素不完整，拒绝流转'));
          }
          const newStatus: WorkItemStatus = approved ? '已完成' : '进行中';
          this.runtime.assertStatusTransition(wi, newStatus);
          const ts = nowTimestamp();
          const evId = `EV-DA-${++nextEvSeq}`;
          const updated: WorkItem = {
            ...wi,
            status: newStatus,
            completedAt: approved ? todayIso() : undefined,
            acceptanceNote: note,
            acceptedBy: approved ? `${profile.agentName}（代 ${auth.user.name}）` : undefined,
            acceptedAt: approved ? ts : undefined,
            evidenceIds: [...wi.evidenceIds, evId],
            lastUpdatedAt: ts,
          };
          const pendingAps = pendingApprovalsByTarget.get(wi.id) || [];
          this.db.runInTransaction(() => {
            this.db.upsertEvidence({
              id: evId,
              type: '验收记录',
              title: approved ? `授权代理自动验收通过：${wi.id}` : `授权代理自动验收退回：${wi.id}`,
              summary: `${note}｜授权书：${grantId}｜围栏凭证：${fenceRes.logId}`,
              sourceSystem: 'HAFlow Agent',
              sourceExternalId: `DELEGATED-${grantId}-${wi.id}`,
              createdAt: ts,
              createdBy: `${profile.agentName}（代 ${auth.user.name}）`,
              relatedWorkItemId: wi.id,
            });
            this.db.upsertWorkItem(updated);
            for (const ap of pendingAps) {
              this.db.upsertApproval({
                ...ap,
                status: approved ? '已批准' : '已驳回',
                decidedAt: ts,
                comment: note,
              });
            }
            this.security.recordAudit({
              actorType: 'agent',
              actorId: `personal-approval-agent:${auth.user.id}`,
              actorName: `${profile.agentName}（代 ${auth.user.name}）`,
              category: '审批验收',
              entityType: 'WorkItem',
              entityId: wi.id,
              action: approved ? '授权代理自动验收通过' : '授权代理自动验收退回',
              result: '成功',
              detail: `grantId=${grantId}，fenceLogId=${fenceRes.logId}，任务「${wi.title}」，批示：${note}`,
            });
          });
          workItemById.set(wi.id, updated);
          pendingApprovalsByTarget.delete(wi.id);
          this.electronicFence.recordDelegatedExecution({
            grantId,
            grantorUserId: auth.user.id,
            targetKind: kind,
            targetId,
            decision,
            amountWan: effectiveAmountWan,
            confidence: item.confidence ?? null,
            evidenceCount: effectiveEvidenceCount,
            fenceLogId: fenceRes.logId,
            executionStatus: 'executed',
            note,
            detail: { evidenceId: evId, newStatus },
          });
          results.push({
            targetKey, targetKind: kind, targetId, decision, executionStatus: 'executed',
            ok: true, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
            reason: approved ? '已通过电子围栏并由授权代理完成验收通过' : '已通过电子围栏并由授权代理退回修改',
          });
        } else if (kind === 'workflow_approval') {
          if (!this.security.hasPermission(auth, 'workflow:approve')) {
            throw new Error('权限不足：授权人本人缺少 workflow:approve 流程审批权限');
          }
          await this.workflowEngine.resolveWorkflowApproval({
            runId: targetId,
            approved,
            comment: `${note} [grantId=${grantId}, fenceLogId=${fenceRes.logId}]`,
            actorId: auth.user.id,
            actorName: `${profile.agentName}（代 ${auth.user.name}）`,
            actorRoleCode: auth.role.code,
          });
          this.electronicFence.recordDelegatedExecution({
            grantId,
            grantorUserId: auth.user.id,
            targetKind: kind,
            targetId,
            decision,
            amountWan: effectiveAmountWan,
            confidence: item.confidence ?? null,
            evidenceCount: effectiveEvidenceCount,
            fenceLogId: fenceRes.logId,
            executionStatus: 'executed',
            note,
            detail: { workflowRunId: targetId },
          });
          results.push({
            targetKey, targetKind: kind, targetId, decision, executionStatus: 'executed',
            ok: true, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
            reason: approved ? '已通过电子围栏并放行跨系统流程' : '已通过电子围栏并驳回跨系统流程',
          });
        } else if (kind === 'weaver_e9_workflow') {
          if (!this.weaverOaService) {
            this.electronicFence.recordDelegatedExecution({
              grantId, grantorUserId: auth.user.id, targetKind: kind, targetId, decision,
              amountWan: effectiveAmountWan, confidence: item.confidence ?? null,
              evidenceCount: effectiveEvidenceCount, fenceLogId: fenceRes.logId,
              executionStatus: 'external_env_required', note: '泛微 E9 连接器未挂载（external_env_required）',
            });
            results.push({
              targetKey, targetKind: kind, targetId, decision, executionStatus: 'external_env_required',
              ok: false, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
              reason: '已通过电子围栏，但泛微 E9 连接器尚未配置（external_env_required，绝不伪造审批成功）',
            });
            continue;
          }
          if (!fenceRes.logId) {
            this.electronicFence.recordDelegatedExecution({
              grantId, grantorUserId: auth.user.id, targetKind: kind, targetId, decision,
              amountWan: effectiveAmountWan, confidence: item.confidence ?? null,
              evidenceCount: effectiveEvidenceCount, fenceLogId: null,
              executionStatus: 'blocked_fence', note: '缺少持久化电子围栏决策日志 ID，Fail-Closed 拒绝执行泛微 E9 回写',
            });
            results.push({
              targetKey, targetKind: kind, targetId, decision, executionStatus: 'blocked_fence',
              ok: false, grantId, fenceLogId: null, fenceOutcome: 'deny',
              reason: '安全门禁拦截：缺少持久化电子围栏决策日志 ID，已拒绝执行泛微 E9 回写',
            });
            continue;
          }
          const oaRes = await this.weaverOaService.executeControlledWorkflowAction({
            action: approved ? 'submit' : 'reject',
            requestId: targetId,
            remark: note,
            humanConfirmed: false,
            delegation: {
              delegatedApproved: true,
              grantId,
              fenceLogId: fenceRes.logId,
              grantorUserId: auth.user.id,
            },
            actorId: auth.user.id,
            actorName: auth.user.name,
          });
          if (oaRes.ok) {
            this.electronicFence.recordDelegatedExecution({
              grantId, grantorUserId: auth.user.id, targetKind: kind, targetId, decision,
              amountWan: effectiveAmountWan, confidence: item.confidence ?? null,
              evidenceCount: effectiveEvidenceCount, fenceLogId: fenceRes.logId,
              executionStatus: 'executed', note,
              detail: { mode: oaRes.mode, httpStatus: oaRes.httpStatus, latencyMs: oaRes.latencyMs },
            });
            results.push({
              targetKey, targetKind: kind, targetId, decision, executionStatus: 'executed',
              ok: true, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
              reason: `已通过电子围栏并实时回写泛微 E9（${approved ? '提交通过' : '退回'}，HTTP ${oaRes.httpStatus || 200}）`,
            });
          } else {
            const isEnvMissing = oaRes.mode === 'external_env_required';
            const execStatus = isEnvMissing ? 'external_env_required' : 'failed';
            const reason = oaRes.errorMessage || (isEnvMissing ? '泛微 E9 外部凭据未配置（external_env_required）' : '泛微 E9 回写失败');
            this.electronicFence.recordDelegatedExecution({
              grantId, grantorUserId: auth.user.id, targetKind: kind, targetId, decision,
              amountWan: effectiveAmountWan, confidence: item.confidence ?? null,
              evidenceCount: effectiveEvidenceCount, fenceLogId: fenceRes.logId,
              executionStatus: execStatus, note: reason,
              detail: { mode: oaRes.mode, httpStatus: oaRes.httpStatus },
            });
            results.push({
              targetKey, targetKind: kind, targetId, decision, executionStatus: execStatus,
              ok: false, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
              reason,
            });
          }
        } else {
          throw new Error(`事项类型「${kind}」暂不支持授权代理自动执行`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.electronicFence.recordDelegatedExecution({
          grantId, grantorUserId: auth.user.id, targetKind: kind, targetId, decision,
          amountWan: effectiveAmountWan, confidence: item.confidence ?? null,
          evidenceCount: effectiveEvidenceCount, fenceLogId: fenceRes.logId,
          executionStatus: 'failed', note: msg,
        });
        results.push({
          targetKey, targetKind: kind, targetId, decision, executionStatus: 'failed',
          ok: false, grantId, fenceLogId: fenceRes.logId, fenceOutcome: 'allow',
          reason: msg,
        });
      }
    }

    return {
      grantId,
      totalRequested: results.length,
      executedCount: results.filter((r) => r.executionStatus === 'executed').length,
      externalEnvRequiredCount: results.filter((r) => r.executionStatus === 'external_env_required').length,
      blockedFenceCount: results.filter((r) => r.executionStatus === 'blocked_fence').length,
      failedCount: results.filter((r) => r.executionStatus === 'failed').length,
      results,
    };
  }
}
