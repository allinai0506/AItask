import crypto from 'node:crypto';
import type {
  ApprovalDelegationGrant,
  ApprovalDelegationGrantStatus,
  ApprovalTargetKind,
  DelegatedApprovalActionDecision,
  DelegatedApprovalExecutionRecord,
  DelegatedApprovalExecutionStatus,
  EnterpriseSkillInfo,
  FenceChannel,
  FenceDecisionLogEntry,
  FenceEvaluationResult,
  FenceOutcome,
  FenceTriggeredRule,
} from '../../src/types/domain';
import type { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import type { PlatformAdminService } from '../platform/platformAdminService';
import type { AuthContext, SecurityService } from '../security/auditAndRbac';
import type { EnterpriseSkillRegistry } from './enterpriseSkills';
import { isForbiddenArbitraryCommandTool } from './toolExecutor';

const MAX_GRANT_DAYS = 90;
const VALID_TARGET_KINDS = new Set<ApprovalTargetKind>([
  'work_acceptance',
  'agent_step',
  'workflow_approval',
  'weaver_e9_workflow',
  'discovery',
  'standalone',
]);
const VALID_DECISIONS = new Set<DelegatedApprovalActionDecision>(['approve', 'reject']);

export interface CreateDelegationGrantInput {
  grantName: string;
  agentId?: string;
  allowedTargetKinds: ApprovalTargetKind[];
  allowedSystemKeys?: string[];
  allowedProcessCodes?: string[];
  allowedDecisions?: DelegatedApprovalActionDecision[];
  maxAmountWan: number;
  maxDailyActions?: number;
  maxDailyAmountWan?: number;
  requireEvidenceCount?: number;
  minConfidence?: number;
  requireZeroRiskFlags?: boolean;
  validFrom?: string;
  validUntil: string;
}

export interface FenceEvaluationRequest {
  channel: FenceChannel;
  actorId: string;
  actorName: string;
  roleCode: string;
  actionName: string;
  displayName?: string;
  riskLevel?: 'standard' | 'high' | 'critical';
  accessMode?: 'read' | 'write';
  requiresExternalConnector?: boolean;
  allowedRoleCodes?: string[];
  bypassDisabledCheck?: boolean;
  capabilitySource?: 'builtin' | 'custom';
  // Delegated approval attributes
  grantId?: string | null;
  targetKind?: ApprovalTargetKind;
  targetId?: string;
  systemKey?: string;
  processCode?: string;
  decision?: DelegatedApprovalActionDecision;
  amountWan?: number | null;
  amountRequired?: boolean;
  profileMaxAmountWan?: number | null;
  evidenceCount?: number;
  evidenceRefs?: string[];
  confidence?: number | null;
  riskFlags?: string[];
}

function safeJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function safeJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseIsoMs(raw: string | undefined | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

const httpErr = (msg: string, statusCode: number) =>
  Object.assign(new Error(msg), { statusCode });

/**
 * UnifiedElectronicFence is the single runtime safety & authorization gate
 * shared across UnifiedCapabilityBus, DAG runtime, Goal Agent, MCP RPC, and
 * PersonalApprovalAgent delegated autonomous approvals.
 *
 * Every decision is fail-closed and recorded in append-only `fence_decision_logs`.
 */
export class UnifiedElectronicFence {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly platformAdmin: PlatformAdminService,
    private readonly enterpriseSkills: EnterpriseSkillRegistry,
    private readonly security: SecurityService
  ) {}

  private mapGrantRow(r: Record<string, unknown>): ApprovalDelegationGrant {
    const rawStatus = String(r.status || 'active');
    const status: ApprovalDelegationGrantStatus =
      rawStatus === 'revoked' || rawStatus === 'expired' || rawStatus === 'suspended'
        ? rawStatus
        : 'active';
    const validUntilMs = parseIsoMs(String(r.valid_until || ''));
    const effectiveStatus: ApprovalDelegationGrantStatus =
      status === 'active' && validUntilMs !== null && Date.now() > validUntilMs
        ? 'expired'
        : status;

    return {
      id: String(r.id),
      grantorUserId: String(r.grantor_user_id),
      agentId: String(r.agent_id || 'personal-approval-agent'),
      grantName: String(r.grant_name || ''),
      status: effectiveStatus,
      allowedTargetKinds: safeJsonArray<ApprovalTargetKind>(r.allowed_target_kinds_json, ['work_acceptance']),
      allowedSystemKeys: safeJsonArray<string>(r.allowed_system_keys_json, []),
      allowedProcessCodes: safeJsonArray<string>(r.allowed_process_codes_json, []),
      allowedDecisions: safeJsonArray<DelegatedApprovalActionDecision>(r.allowed_decisions_json, ['approve']),
      maxAmountWan: Number.isFinite(Number(r.max_amount_wan)) ? Number(r.max_amount_wan) : 0,
      maxDailyActions: Math.max(0, Math.round(Number(r.max_daily_actions ?? 20))),
      maxDailyAmountWan: Number.isFinite(Number(r.max_daily_amount_wan)) ? Number(r.max_daily_amount_wan) : 50,
      requireEvidenceCount: Math.max(0, Math.round(Number(r.require_evidence_count ?? 1))),
      minConfidence: Number.isFinite(Number(r.min_confidence)) ? Number(r.min_confidence) : 0.85,
      requireZeroRiskFlags: Number(r.require_zero_risk_flags ?? 1) !== 0,
      validFrom: String(r.valid_from || ''),
      validUntil: String(r.valid_until || ''),
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      revokedBy: r.revoked_by ? String(r.revoked_by) : null,
      revokeReason: r.revoke_reason ? String(r.revoke_reason) : null,
      createdBy: String(r.created_by || ''),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  public getGrantById(id: string): ApprovalDelegationGrant | null {
    const clean = String(id || '').trim();
    if (!clean) return null;
    const row = this.db.db
      .prepare('SELECT * FROM approval_delegation_grants WHERE id = ?')
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapGrantRow(row) : null;
  }

  public listGrants(
    auth: AuthContext,
    options?: { scope?: 'self' | 'enterprise'; status?: ApprovalDelegationGrantStatus }
  ): ApprovalDelegationGrant[] {
    const wantEnterprise = options?.scope === 'enterprise';
    if (wantEnterprise && !this.security.resolveEffectiveDataAccess(auth).isEnterprise) {
      throw httpErr('权限不足：仅全企业视野角色可查看全企业代理授权清单', 403);
    }
    const rows = wantEnterprise
      ? (this.db.db
          .prepare('SELECT * FROM approval_delegation_grants ORDER BY created_at DESC, id DESC')
          .all() as Record<string, unknown>[])
      : (this.db.db
          .prepare(
            'SELECT * FROM approval_delegation_grants WHERE grantor_user_id = ? ORDER BY created_at DESC, id DESC'
          )
          .all(auth.user.id) as Record<string, unknown>[]);
    const mapped = rows.map((r) => this.mapGrantRow(r));
    return options?.status ? mapped.filter((g) => g.status === options.status) : mapped;
  }

  public createGrant(auth: AuthContext, input: CreateDelegationGrantInput): ApprovalDelegationGrant {
    const grantName = String(input.grantName || '').trim();
    if (grantName.length < 2 || grantName.length > 80) {
      throw httpErr('授权书名称须为 2~80 个字符', 400);
    }
    const targetKinds = Array.from(
      new Set((Array.isArray(input.allowedTargetKinds) ? input.allowedTargetKinds : []).filter((k) => VALID_TARGET_KINDS.has(k)))
    );
    if (targetKinds.length === 0) {
      throw httpErr('请至少选择 1 类允许代理审批的事项类型', 400);
    }
    if (targetKinds.includes('agent_step')) {
      throw httpErr('安全红线：禁止对高风险 Agent 执行步骤签发无人值守自动放行授权', 400);
    }
    const decisions = Array.from(
      new Set(
        (Array.isArray(input.allowedDecisions) && input.allowedDecisions.length
          ? input.allowedDecisions
          : (['approve'] as DelegatedApprovalActionDecision[])
        ).filter((d): d is DelegatedApprovalActionDecision => VALID_DECISIONS.has(d))
      )
    );
    if (decisions.length === 0) {
      throw httpErr('请至少选择 1 种允许代理执行的动作（approve / reject）', 400);
    }

    const maxAmountWan = Number(input.maxAmountWan);
    if (!Number.isFinite(maxAmountWan) || maxAmountWan < 0 || maxAmountWan > 100000) {
      throw httpErr('单笔授权金额上限须为 0~100000 万元之间的有效数字', 400);
    }
    const maxDailyActions = Math.round(Number(input.maxDailyActions ?? 20));
    if (!Number.isFinite(maxDailyActions) || maxDailyActions < 1 || maxDailyActions > 200) {
      throw httpErr('每日最多自主审批笔数须为 1~200 之间的整数', 400);
    }
    const maxDailyAmountWan = Number(input.maxDailyAmountWan ?? 50);
    if (!Number.isFinite(maxDailyAmountWan) || maxDailyAmountWan < 0 || maxDailyAmountWan > 500000) {
      throw httpErr('每日累计自主审批金额上限须为有效非负数字（万元）', 400);
    }
    const requireEvidenceCount = Math.max(0, Math.min(10, Math.round(Number(input.requireEvidenceCount ?? 1))));
    const minConfidence = Number(input.minConfidence ?? 0.85);
    if (!Number.isFinite(minConfidence) || minConfidence < 0.5 || minConfidence > 1) {
      throw httpErr('最低置信度阈值须在 0.5 ~ 1.0 之间', 400);
    }

    const nowMs = Date.now();
    const validFromRaw = input.validFrom ? String(input.validFrom).trim() : new Date(nowMs - 60_000).toISOString();
    const validUntilRaw = String(input.validUntil || '').trim();
    const validFromMs = parseIsoMs(validFromRaw);
    const validUntilMs = parseIsoMs(validUntilRaw);
    if (validFromMs === null || validUntilMs === null) {
      throw httpErr('授权有效期 validFrom / validUntil 必须为合法 ISO 时间格式', 400);
    }
    if (validUntilMs <= validFromMs) {
      throw httpErr('授权到期时间必须晚于生效时间', 400);
    }
    if (validUntilMs <= nowMs) {
      throw httpErr('授权到期时间必须晚于当前时间', 400);
    }
    const spanDays = (validUntilMs - validFromMs) / (24 * 60 * 60 * 1000);
    if (spanDays > MAX_GRANT_DAYS) {
      throw httpErr(`单次正式代理授权期限最长不得超过 ${MAX_GRANT_DAYS} 天`, 400);
    }

    const allowedSystemKeys = Array.from(
      new Set((input.allowedSystemKeys || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean))
    );
    const allowedProcessCodes = Array.from(
      new Set((input.allowedProcessCodes || []).map((s) => String(s).trim()).filter(Boolean))
    );

    const id = `ADG-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO approval_delegation_grants (
          id, grantor_user_id, agent_id, grant_name, status,
          allowed_target_kinds_json, allowed_system_keys_json, allowed_process_codes_json, allowed_decisions_json,
          max_amount_wan, max_daily_actions, max_daily_amount_wan,
          require_evidence_count, min_confidence, require_zero_risk_flags,
          valid_from, valid_until, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        auth.user.id,
        String(input.agentId || 'personal-approval-agent').trim() || 'personal-approval-agent',
        grantName,
        JSON.stringify(targetKinds),
        JSON.stringify(allowedSystemKeys),
        JSON.stringify(allowedProcessCodes),
        JSON.stringify(decisions),
        Math.round(maxAmountWan * 100) / 100,
        maxDailyActions,
        Math.round(maxDailyAmountWan * 100) / 100,
        requireEvidenceCount,
        Math.round(minConfidence * 1000) / 1000,
        input.requireZeroRiskFlags === false ? 0 : 1,
        new Date(validFromMs).toISOString(),
        new Date(validUntilMs).toISOString(),
        auth.user.name,
        ts,
        ts
      );

    const created = this.getGrantById(id)!;
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: '签发正式审批代理授权书',
      result: '成功',
      detail: `${auth.user.name} 签发授权「${grantName}」(${id})：范围=[${targetKinds.join(',')}]，单笔上限=${created.maxAmountWan}万，日上限=${created.maxDailyActions}笔/${created.maxDailyAmountWan}万，有效期至 ${created.validUntil}。`,
    });
    return created;
  }

  public revokeGrant(auth: AuthContext, grantId: string, reason?: string): ApprovalDelegationGrant {
    const existing = this.getGrantById(grantId);
    if (!existing) throw httpErr('未找到指定的代理授权书', 404);
    const isOwner = existing.grantorUserId === auth.user.id;
    const isOrgAdmin = this.security.hasPermission(auth, 'org:manage');
    if (!isOwner && !isOrgAdmin) {
      throw httpErr('权限不足：仅授权人本人或组织管理员可吊销代理授权书', 403);
    }
    const ts = nowTimestamp();
    const cleanReason = String(reason || '').trim().slice(0, 300) || (isOwner ? '授权人主动收回授权' : '管理员安全收回授权');
    this.db.db
      .prepare(
        `UPDATE approval_delegation_grants
         SET status = 'revoked', revoked_at = ?, revoked_by = ?, revoke_reason = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(ts, auth.user.name, cleanReason, ts, existing.id);

    const updated = this.getGrantById(existing.id)!;
    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: existing.id,
      action: '吊销正式审批代理授权书',
      result: '成功',
      detail: `${auth.user.name} 吊销授权「${existing.grantName}」(${existing.id})，原因：${cleanReason}。`,
    });
    return updated;
  }

  public getDailyGrantUsage(grantId: string, dateIso?: string): { count: number; amountWan: number } {
    const day = dateIso || todayIso();
    const row = this.db.db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(COALESCE(amount_wan, 0)), 0) AS total_amount
         FROM delegated_approval_executions
         WHERE grant_id = ? AND executed_date = ? AND execution_status = 'executed'`
      )
      .get(grantId, day) as { cnt?: number; total_amount?: number } | undefined;
    return {
      count: Number(row?.cnt || 0),
      amountWan: Math.round(Number(row?.total_amount || 0) * 100) / 100,
    };
  }

  public recordDelegatedExecution(input: {
    grantId: string;
    grantorUserId: string;
    targetKind: ApprovalTargetKind;
    targetId: string;
    decision: DelegatedApprovalActionDecision;
    amountWan?: number | null;
    confidence?: number | null;
    evidenceCount?: number;
    fenceLogId?: string | null;
    executionStatus: DelegatedApprovalExecutionStatus;
    note: string;
    detail?: Record<string, unknown>;
  }): DelegatedApprovalExecutionRecord {
    const id = `DAE-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const executedAt = nowTimestamp();
    const executedDate = todayIso();
    this.db.db
      .prepare(
        `INSERT INTO delegated_approval_executions (
          id, grant_id, grantor_user_id, target_kind, target_id, decision,
          amount_wan, confidence, evidence_count, fence_log_id,
          execution_status, note, detail_json, executed_at, executed_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.grantId,
        input.grantorUserId,
        input.targetKind,
        input.targetId,
        input.decision,
        input.amountWan !== undefined && input.amountWan !== null && Number.isFinite(input.amountWan)
          ? Math.round(input.amountWan * 100) / 100
          : null,
        input.confidence !== undefined && input.confidence !== null && Number.isFinite(input.confidence)
          ? input.confidence
          : null,
        Math.max(0, Math.round(Number(input.evidenceCount || 0))),
        input.fenceLogId || null,
        input.executionStatus,
        String(input.note || '').slice(0, 500),
        JSON.stringify(input.detail || {}),
        executedAt,
        executedDate
      );
    return {
      id,
      grantId: input.grantId,
      grantorUserId: input.grantorUserId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      decision: input.decision,
      amountWan:
        input.amountWan !== undefined && input.amountWan !== null && Number.isFinite(input.amountWan)
          ? Math.round(input.amountWan * 100) / 100
          : null,
      confidence:
        input.confidence !== undefined && input.confidence !== null && Number.isFinite(input.confidence)
          ? input.confidence
          : null,
      evidenceCount: Math.max(0, Math.round(Number(input.evidenceCount || 0))),
      fenceLogId: input.fenceLogId || null,
      executionStatus: input.executionStatus,
      note: String(input.note || '').slice(0, 500),
      detail: input.detail || {},
      executedAt,
      executedDate,
    };
  }

  public getDelegatedExecutions(
    auth: AuthContext,
    options?: { scope?: 'self' | 'enterprise'; grantId?: string; limit?: number }
  ): DelegatedApprovalExecutionRecord[] {
    const wantEnterprise = options?.scope === 'enterprise';
    if (wantEnterprise && !this.security.resolveEffectiveDataAccess(auth).isEnterprise) {
      throw httpErr('权限不足：仅全企业视野角色可查看全企业代理审批执行台账', 403);
    }
    const limit = Math.min(200, Math.max(1, Math.round(Number(options?.limit ?? 50))));
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (!wantEnterprise) {
      clauses.push('grantor_user_id = ?');
      args.push(auth.user.id);
    }
    if (options?.grantId) {
      clauses.push('grant_id = ?');
      args.push(String(options.grantId).trim());
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.db
      .prepare(`SELECT * FROM delegated_approval_executions ${where} ORDER BY executed_at DESC, id DESC LIMIT ?`)
      .all(...args, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      grantId: String(r.grant_id),
      grantorUserId: String(r.grantor_user_id),
      targetKind: String(r.target_kind) as ApprovalTargetKind,
      targetId: String(r.target_id),
      decision: (String(r.decision) === 'reject' ? 'reject' : 'approve') as DelegatedApprovalActionDecision,
      amountWan: r.amount_wan === null || r.amount_wan === undefined ? null : Number(r.amount_wan),
      confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence),
      evidenceCount: Number(r.evidence_count || 0),
      fenceLogId: r.fence_log_id ? String(r.fence_log_id) : null,
      executionStatus: String(r.execution_status) as DelegatedApprovalExecutionStatus,
      note: String(r.note || ''),
      detail: safeJsonObject(r.detail_json),
      executedAt: String(r.executed_at || ''),
      executedDate: String(r.executed_date || ''),
    }));
  }

  public getRecentDecisionLogs(
    auth: AuthContext,
    options?: { scope?: 'self' | 'enterprise'; channel?: FenceChannel; grantId?: string; limit?: number }
  ): FenceDecisionLogEntry[] {
    const wantEnterprise = options?.scope === 'enterprise';
    if (wantEnterprise && !this.security.resolveEffectiveDataAccess(auth).isEnterprise) {
      throw httpErr('权限不足：仅全企业视野角色可查看全企业电子围栏判定日志', 403);
    }
    const limit = Math.min(200, Math.max(1, Math.round(Number(options?.limit ?? 60))));
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (!wantEnterprise) {
      clauses.push('actor_id = ?');
      args.push(auth.user.id);
    }
    if (options?.channel) {
      clauses.push('channel = ?');
      args.push(options.channel);
    }
    if (options?.grantId) {
      clauses.push('grant_id = ?');
      args.push(String(options.grantId).trim());
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.db
      .prepare(`SELECT * FROM fence_decision_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...args, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      channel: String(r.channel) as FenceChannel,
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
      roleCode: String(r.role_code),
      grantId: r.grant_id ? String(r.grant_id) : null,
      actionName: String(r.action_name),
      targetKind: r.target_kind ? String(r.target_kind) : null,
      targetId: r.target_id ? String(r.target_id) : null,
      amountWan: r.amount_wan === null || r.amount_wan === undefined ? null : Number(r.amount_wan),
      outcome: String(r.outcome) as FenceOutcome,
      riskLevel: String(r.risk_level) as 'standard' | 'high' | 'critical',
      triggeredRules: safeJsonArray<FenceTriggeredRule>(r.triggered_rules_json, []),
      evidenceRefs: safeJsonArray<string>(r.evidence_refs_json, []),
      reason: String(r.reason || ''),
      createdAt: String(r.created_at || ''),
    }));
  }

  private persistDecisionLog(
    req: FenceEvaluationRequest,
    outcome: FenceOutcome,
    riskLevel: 'standard' | 'high' | 'critical',
    triggeredRules: FenceTriggeredRule[],
    reason: string,
    grantId: string | null
  ): string {
    const id = `FCL-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    this.db.db
      .prepare(
        `INSERT INTO fence_decision_logs (
          id, channel, actor_id, actor_name, role_code, grant_id,
          action_name, target_kind, target_id, amount_wan,
          outcome, risk_level, triggered_rules_json, evidence_refs_json,
          reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        req.channel,
        req.actorId || 'unknown',
        req.actorName || '未知调用方',
        req.roleCode || 'MEMBER',
        grantId,
        req.actionName || 'unknown',
        req.targetKind || null,
        req.targetId || null,
        req.amountWan !== undefined && req.amountWan !== null && Number.isFinite(req.amountWan)
          ? Math.round(req.amountWan * 100) / 100
          : null,
        outcome,
        riskLevel,
        JSON.stringify(triggeredRules),
        JSON.stringify((req.evidenceRefs || []).slice(0, 20)),
        String(reason || '').slice(0, 500),
        nowTimestamp()
      );
    return id;
  }

  /**
   * Single fail-closed evaluation entrypoint across all HAFlow execution channels.
   * For `delegated_approval`, enforces active user-owned grant, 3-way minimum amount cap,
   * daily action & amount quotas, evidence grounding, confidence threshold, and zero risk flags.
   */
  public evaluate(
    req: FenceEvaluationRequest,
    options?: { recordLog?: boolean }
  ): FenceEvaluationResult {
    const policy = this.platformAdmin.getGovernancePolicy();
    const triggeredRules: FenceTriggeredRule[] = [];
    const riskLevel: 'standard' | 'high' | 'critical' = req.riskLevel || 'standard';
    const actionName = String(req.actionName || '').trim();
    const displayName = req.displayName || actionName;
    // Use explicit mutable box so TS doesn't narrow outcome across addRule closures
    const state: { outcome: FenceOutcome } = { outcome: 'allow' };
    let effectiveMaxAmountWan: number | null = policy.approvalAmountThresholdWan;
    let matchedGrantId: string | null = req.grantId || null;

    const addRule = (ruleCode: string, title: string, effect: FenceOutcome, detail: string) => {
      triggeredRules.push({ ruleCode, title, effect, detail });
      if (effect === 'deny') {
        state.outcome = 'deny';
      } else if (effect === 'require_human' && state.outcome !== 'deny') {
        state.outcome = 'require_human';
      }
    };

    // 1. Forbidden arbitrary command execution (unconditional hard deny)
    if (!actionName || isForbiddenArbitraryCommandTool(actionName)) {
      addRule(
        'FORBIDDEN_ARBITRARY_COMMAND',
        '无约束命令硬拦截',
        'deny',
        `禁止调用无约束命令或空标识能力「${actionName || 'empty'}」`
      );
    }

    // 2. Governance kill-switch & role allowlist (for capability/tool channels)
    if (state.outcome !== 'deny' && !req.bypassDisabledCheck && actionName) {
      const pseudoSkill: EnterpriseSkillInfo = {
        name: actionName,
        displayName,
        category: '企业自定义',
        description: '',
        riskLevel: riskLevel === 'critical' ? 'high' : riskLevel,
        requiresHumanApproval: riskLevel !== 'standard',
        enabled: true,
        allowedRoleCodes: req.allowedRoleCodes?.length ? req.allowedRoleCodes : undefined,
        source: req.capabilitySource === 'custom' ? 'custom' : 'builtin',
      };
      const policyCheck = this.enterpriseSkills.evaluateSkillPolicy(pseudoSkill, req.roleCode);
      if (!policyCheck.allowed) {
        const codeMap: Record<string, string> = {
          global_kill_switch: 'SKILL_DISABLED_OR_FORBIDDEN',
          skill_disabled: 'SKILL_DISABLED_OR_FORBIDDEN',
          skill_role_scope: 'SKILL_ROLE_FORBIDDEN',
          governance_role_allowlist: 'GOVERNANCE_ROLE_ALLOWLIST',
        };
        addRule(
          codeMap[policyCheck.ruleCode || ''] || 'SKILL_DISABLED_OR_FORBIDDEN',
          policyCheck.ruleCode === 'global_kill_switch' ? '全局能力急停熔断' : '角色能力白名单',
          'deny',
          policyCheck.reason || `能力「${displayName}」已被治理策略拦截`
        );
      }
    }

    // 3. Delegated Autonomous Approval Fence (strictly requires formal grant + all ceilings)
    if (state.outcome !== 'deny' && req.channel === 'delegated_approval') {
      const grant = req.grantId ? this.getGrantById(req.grantId) : null;
      if (!grant) {
        addRule(
          'DELEGATION_GRANT_REQUIRED',
          '缺少正式代理授权书',
          'deny',
          '未提供有效的正式审批代理授权书（grantId），严禁无授权自主审批'
        );
      } else {
        matchedGrantId = grant.id;
        if (grant.grantorUserId !== req.actorId) {
          addRule(
            'DELEGATION_GRANT_OWNER_MISMATCH',
            '代理授权归属不匹配',
            'deny',
            '严禁冒用他人签发的审批代理授权书执行自主审批'
          );
        } else if (grant.status !== 'active') {
          addRule(
            'DELEGATION_GRANT_INACTIVE',
            '代理授权已失效或吊销',
            'deny',
            `授权书「${grant.grantName}」当前状态为 ${grant.status}，已按 Fail-Closed 拦截`
          );
        } else {
          const nowMs = Date.now();
          const fromMs = parseIsoMs(grant.validFrom);
          const untilMs = parseIsoMs(grant.validUntil);
          if (fromMs !== null && nowMs < fromMs) {
            addRule(
              'DELEGATION_GRANT_NOT_YET_VALID',
              '代理授权尚未生效',
              'deny',
              `授权书「${grant.grantName}」将于 ${grant.validFrom} 生效`
            );
          } else if (untilMs !== null && nowMs > untilMs) {
            addRule(
              'DELEGATION_GRANT_EXPIRED',
              '代理授权已过期',
              'deny',
              `授权书「${grant.grantName}」已于 ${grant.validUntil} 到期`
            );
          }

          // Target kind allowlist
          if (!req.targetKind || !grant.allowedTargetKinds.includes(req.targetKind)) {
            addRule(
              'DELEGATION_TARGET_KIND_BLOCKED',
              '事项类型不在授权范围内',
              'require_human',
              `事项类型「${req.targetKind || 'unknown'}」未列入授权书允许清单 [${grant.allowedTargetKinds.join(', ')}]`
            );
          }
          if (req.targetKind === 'agent_step') {
            addRule(
              'HIGH_RISK_AGENT_STEP_HUMAN_ONLY',
              '高风险步骤禁自动放行',
              'deny',
              '高风险 Agent 执行步骤一律须由人工亲审放行'
            );
          }

          // Decision allowlist
          if (!req.decision || !grant.allowedDecisions.includes(req.decision)) {
            addRule(
              'DELEGATION_DECISION_BLOCKED',
              '动作不在授权范围内',
              'require_human',
              `动作「${req.decision || 'unknown'}」不在授权书允许动作 [${grant.allowedDecisions.join(', ')}] 内`
            );
          }

          // System key allowlist
          if (grant.allowedSystemKeys.length > 0) {
            const sysKey = String(req.systemKey || '').trim().toLowerCase();
            if (!sysKey || !grant.allowedSystemKeys.includes(sysKey)) {
              addRule(
                'DELEGATION_SYSTEM_BLOCKED',
                '业务系统不在授权范围内',
                'require_human',
                `来源系统「${sysKey || '未指定'}」未列入授权系统 [${grant.allowedSystemKeys.join(', ')}]`
              );
            }
          }

          // Process code allowlist
          if (grant.allowedProcessCodes.length > 0) {
            const procCode = String(req.processCode || '').trim();
            if (!procCode || !grant.allowedProcessCodes.includes(procCode)) {
              addRule(
                'DELEGATION_PROCESS_BLOCKED',
                '流程编码不在授权范围内',
                'require_human',
                `流程编码「${procCode || '未指定'}」未列入授权流程 [${grant.allowedProcessCodes.join(', ')}]`
              );
            }
          }

          // 3-way hard amount ceiling: min(grant, profile, governance policy)
          const caps: number[] = [grant.maxAmountWan, policy.approvalAmountThresholdWan];
          if (req.profileMaxAmountWan !== undefined && req.profileMaxAmountWan !== null && Number.isFinite(req.profileMaxAmountWan)) {
            caps.push(Math.max(0, req.profileMaxAmountWan));
          }
          effectiveMaxAmountWan = Math.round(Math.min(...caps) * 100) / 100;

          const hasAmount = req.amountWan !== undefined && req.amountWan !== null && Number.isFinite(req.amountWan);
          if (req.amountRequired && !hasAmount) {
            addRule(
              'AMOUNT_MISSING_FAIL_CLOSED',
              '金额缺失转人工亲审',
              'require_human',
              '涉及资金/外部审批单据但无法确定可靠金额，按 Fail-Closed 转为人工亲审'
            );
          } else if (hasAmount && Number(req.amountWan) > effectiveMaxAmountWan) {
            addRule(
              'AMOUNT_EXCEEDS_FENCE_CEILING',
              '金额超出三方最低红线',
              'require_human',
              `单据金额 ${Number(req.amountWan)} 万元超出有效上限 ${effectiveMaxAmountWan} 万元（取授权书 ${grant.maxAmountWan}万 / 个人偏好 ${req.profileMaxAmountWan ?? '未设'}万 / 治理红线 ${policy.approvalAmountThresholdWan}万 之最小值）`
            );
          }

          // Daily count & cumulative daily amount quota
          const usage = this.getDailyGrantUsage(grant.id);
          if (usage.count >= grant.maxDailyActions) {
            addRule(
              'DAILY_ACTION_QUOTA_EXCEEDED',
              '每日自主审批笔数已达上限',
              'require_human',
              `授权书今日已自主审批 ${usage.count}/${grant.maxDailyActions} 笔，剩余单据转为人工亲审`
            );
          }
          const deltaAmount = hasAmount ? Math.max(0, Number(req.amountWan)) : 0;
          if (usage.amountWan + deltaAmount > grant.maxDailyAmountWan) {
            addRule(
              'DAILY_AMOUNT_QUOTA_EXCEEDED',
              '每日累计审批金额超出上限',
              'require_human',
              `今日累计 ${usage.amountWan} 万元 + 本笔 ${deltaAmount} 万元超出日上限 ${grant.maxDailyAmountWan} 万元`
            );
          }

          // Evidence grounding gate
          const requiredEv = policy.enforceStrictEvidenceGrounding
            ? Math.max(1, grant.requireEvidenceCount)
            : grant.requireEvidenceCount;
          const actualEv = Math.max(0, Math.round(Number(req.evidenceCount ?? 0)));
          if (actualEv < requiredEv) {
            addRule(
              'EVIDENCE_INSUFFICIENT',
              '佐证证据不足转人工亲审',
              'require_human',
              `当前仅命中 ${actualEv} 条可核验证据，低于要求下限 ${requiredEv} 条`
            );
          }

          // Confidence gate
          const actualConf = req.confidence !== undefined && req.confidence !== null && Number.isFinite(req.confidence)
            ? Number(req.confidence)
            : 0;
          if (actualConf < grant.minConfidence) {
            addRule(
              'CONFIDENCE_BELOW_THRESHOLD',
              '置信度低于授权门槛',
              'require_human',
              `预审置信度 ${actualConf.toFixed(2)} 低于授权书要求 ${grant.minConfidence.toFixed(2)}`
            );
          }

          // Zero risk flags gate
          const flags = Array.isArray(req.riskFlags) ? req.riskFlags.filter(Boolean) : [];
          if (grant.requireZeroRiskFlags && flags.length > 0) {
            addRule(
              'RISK_FLAGS_PRESENT',
              '存在风险标记转人工亲审',
              'require_human',
              `命中风险标记：${flags.join('；')}`
            );
          }

          // External write confirmation notice for high-risk non-weaver write targets
          if (
            policy.requireHumanApprovalForHighRisk &&
            riskLevel === 'critical'
          ) {
            addRule(
              'CRITICAL_RISK_HUMAN_ONLY',
              '关键风险必须人工亲审',
              'require_human',
              '治理策略禁止自主放行关键风险（critical）事项'
            );
          }
        }
      }
    } else if (state.outcome !== 'deny') {
      // Non-delegated capability/MCP/DAG channel amount & write checks
      if (req.amountWan !== undefined && req.amountWan !== null && Number.isFinite(req.amountWan)) {
        if (Number(req.amountWan) >= policy.approvalAmountThresholdWan) {
          addRule(
            'GOVERNANCE_AMOUNT_THRESHOLD',
            '触发企业金额审批红线',
            'require_human',
            `涉及金额 ${Number(req.amountWan)} 万元达到企业审批红线 ${policy.approvalAmountThresholdWan} 万元，须人工审批`
          );
        }
      }
      if (req.accessMode === 'write' && req.requiresExternalConnector && policy.requireHumanApprovalForExternalWrite) {
        addRule(
          'EXTERNAL_WRITE_HUMAN_GATE',
          '外部写入须人工确认',
          'require_human',
          `外部系统写操作「${displayName}」受治理策略保护，须经人工审批或正式代理授权`
        );
      }
    }

    const finalOutcome = state.outcome;
    const reason =
      triggeredRules.length === 0
        ? `已通过统一电子围栏校验（渠道：${req.channel}${matchedGrantId ? `，授权书：${matchedGrantId}` : ''}）`
        : triggeredRules
            .filter((r) => r.effect === finalOutcome)
            .map((r) => r.detail)
            .join('；') || triggeredRules[0].detail;

    const recordLog = options?.recordLog !== false;
    const logId = recordLog
      ? this.persistDecisionLog(req, finalOutcome, riskLevel, triggeredRules, reason, matchedGrantId)
      : null;

    return {
      logId,
      outcome: finalOutcome,
      riskLevel,
      effectiveMaxAmountWan,
      grantId: matchedGrantId,
      reason,
      triggeredRules,
    };
  }
}
