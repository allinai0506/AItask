import crypto from 'node:crypto';
import {
  SkillEvalCase,
  SkillEvalCaseResult,
  SkillEvalComparisonSummary,
  SkillEvalExpectedStatus,
  SkillEvalRunMode,
  SkillEvalRunRecord,
  SkillEvalSourceOrigin,
  SkillEvolutionOverview,
  SkillEvolutionRecommendation,
  SkillExecutionTraceRecord,
  SkillTraceFeedbackLabel,
  SkillVersionSnapshot,
  SkillVersionSnapshotData,
  SkillVersionStatus,
} from '../../src/types/domain';
import { EnterpriseSkillRegistry, EnterpriseSkillScope } from '../agents/enterpriseSkills';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import { AuthContext, SecurityService } from '../security/auditAndRbac';
import { PlatformAdminService } from './platformAdminService';

const httpErr = (msg: string, statusCode: number) => Object.assign(new Error(msg), { statusCode });
const makeId = (prefix: string) => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((item) => String(item || '').trim())
        .filter((item) => item.length > 0 && item.length <= 60)
    )
  ).slice(0, 20);
}

function roundRatio(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class SkillEvolutionService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly platformAdmin: PlatformAdminService,
    private readonly skills: EnterpriseSkillRegistry,
    private readonly security: SecurityService
  ) {}

  private requireOrgManage(auth: AuthContext): void {
    if (!auth.permissions.includes('org:manage')) {
      throw httpErr('当前账号缺少 org:manage 权限，无法变更技能版本、评估集或执行回放/回滚', 403);
    }
  }

  private buildSkillScope(auth: AuthContext): EnterpriseSkillScope {
    const effective = this.security.resolveEffectiveDataAccess(auth);
    return {
      isEnterpriseScope: Boolean(effective.isEnterprise),
      userDepartmentId: auth.user.departmentId,
      actorId: auth.user.id,
      actorName: auth.user.name,
      roleCode: auth.role.code,
      maxConfidentialityLevel: effective.maxConfidentialityLevel,
      readableDepartmentIds: Array.from(effective.readDeptIds),
      isExternalContractor: auth.user.employmentType === 'external',
      authContext: auth,
    };
  }

  private resolveCurrentSkillVersion(skillName: string): string {
    const meta = this.skills.getSkillMeta(skillName, { includeDisabled: true });
    if (!meta) return 'unknown';
    if (meta.version) return meta.version;
    return meta.source === 'builtin' ? 'builtin' : 'v1.0';
  }

  // ---- Version Snapshots & Rollback ----

  public snapshotCustomSkill(
    skillId: string,
    options: {
      changeSummary?: string;
      versionOverride?: string;
      actorName: string;
      markActive?: boolean;
    }
  ): SkillVersionSnapshot {
    const skill = this.platformAdmin.getCustomSkillById(skillId);
    if (!skill) throw httpErr('未找到指定自定义业务技能', 404);

    const version = String(options.versionOverride || skill.version || 'v1.0').trim().slice(0, 20) || 'v1.0';
    const markActive = options.markActive !== false;
    const id = makeId('SKV');
    const ts = nowTimestamp();

    const snapshot: SkillVersionSnapshotData = {
      id: skill.id,
      slug: skill.slug,
      skillName: skill.skillName,
      displayName: skill.displayName,
      category: skill.category,
      description: skill.description,
      executionMode: skill.executionMode,
      riskLevel: skill.riskLevel,
      requiresHumanApproval: skill.requiresHumanApproval,
      enabled: skill.enabled,
      inputFields: skill.inputFields,
      boundBuckets: skill.boundBuckets,
      boundRuleScenarios: skill.boundRuleScenarios,
      boundProfileKinds: skill.boundProfileKinds,
      boundTemplateId: skill.boundTemplateId,
      boundActionTemplateIds: skill.boundActionTemplateIds || [],
      boundMcpToolIds: skill.boundMcpToolIds || [],
      includeLedgerContext: skill.includeLedgerContext,
      instructions: skill.instructions,
      outputRequirements: skill.outputRequirements,
      allowedRoleCodes: skill.allowedRoleCodes,
      departmentId: skill.departmentId,
      version,
    };

    if (markActive) {
      this.db.db
        .prepare(`UPDATE custom_skill_versions SET status = 'archived' WHERE skill_id = ? AND status = 'active'`)
        .run(skill.id);
    }

    const status: SkillVersionStatus = markActive ? 'active' : 'draft';
    const changeSummary = String(options.changeSummary || '').trim().slice(0, 300) || `版本快照 ${version}`;

    this.db.db
      .prepare(
        `INSERT INTO custom_skill_versions
         (id, skill_id, skill_name, version, snapshot_json, change_summary, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, skill.id, skill.skillName, version, JSON.stringify(snapshot), changeSummary, status, options.actorName, ts);

    return this.getSkillVersionById(id)!;
  }

  public getSkillVersionById(versionId: string): SkillVersionSnapshot | null {
    const row = this.db.db
      .prepare('SELECT * FROM custom_skill_versions WHERE id = ?')
      .get(versionId) as Record<string, unknown> | undefined;
    return row ? this.mapVersionRow(row) : null;
  }

  public listSkillVersions(skillIdOrName: string): SkillVersionSnapshot[] {
    const rows = this.db.db
      .prepare(
        `SELECT * FROM custom_skill_versions
         WHERE skill_id = ? OR skill_name = ?
         ORDER BY rowid DESC`
      )
      .all(skillIdOrName, skillIdOrName) as Record<string, unknown>[];
    return rows.map((r) => this.mapVersionRow(r));
  }

  public rollbackSkillToVersion(auth: AuthContext, skillId: string, versionId: string) {
    this.requireOrgManage(auth);
    const ver = this.getSkillVersionById(versionId);
    if (!ver || ver.skillId !== skillId) {
      throw httpErr('未找到属于该技能的历史版本快照', 404);
    }
    const snap = ver.snapshot;
    const restored = this.platformAdmin.updateCustomSkill(skillId, {
      displayName: snap.displayName,
      category: snap.category,
      description: snap.description,
      executionMode: snap.executionMode,
      riskLevel: snap.riskLevel,
      requiresHumanApproval: snap.requiresHumanApproval,
      enabled: snap.enabled,
      inputFields: snap.inputFields,
      boundBuckets: snap.boundBuckets,
      boundRuleScenarios: snap.boundRuleScenarios,
      boundProfileKinds: snap.boundProfileKinds,
      boundTemplateId: snap.boundTemplateId,
      boundActionTemplateIds: snap.boundActionTemplateIds,
      boundMcpToolIds: snap.boundMcpToolIds,
      includeLedgerContext: snap.includeLedgerContext,
      instructions: snap.instructions,
      outputRequirements: snap.outputRequirements,
      allowedRoleCodes: snap.allowedRoleCodes,
      departmentId: snap.departmentId,
      version: ver.version,
      actorName: auth.user.name,
    });

    const newSnapshot = this.snapshotCustomSkill(skillId, {
      versionOverride: ver.version,
      changeSummary: `回滚恢复至历史版本 ${ver.version}（快照 ${ver.id}）`,
      actorName: auth.user.name,
      markActive: true,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: skillId,
      action: '回滚自定义企业技能版本',
      result: '成功',
      detail: `${auth.user.name} 将技能「${restored.displayName}」(${restored.skillName}) 回滚至版本 ${ver.version}（来源快照：${ver.id}，新激活快照：${newSnapshot.id}）`,
    });

    return { skill: restored, restoredFromVersion: ver, activeSnapshot: newSnapshot };
  }

  // ---- Execution Traces & Human Feedback ----

  public recordTrace(input: {
    skillName: string;
    skillVersion?: string;
    channel?: string;
    actorId: string;
    actorName: string;
    roleCode?: string;
    input: Record<string, unknown>;
    status: 'succeeded' | 'failed';
    summary: string;
    evidenceCount: number;
    durationMs: number;
  }): SkillExecutionTraceRecord {
    const id = makeId('STR');
    const ts = nowTimestamp();
    const skillName = String(input.skillName || '').trim();
    const skillVersion = String(input.skillVersion || this.resolveCurrentSkillVersion(skillName)).trim().slice(0, 32);
    const channel = String(input.channel || 'runtime').trim().slice(0, 40) || 'runtime';
    const serializedInput = JSON.stringify(input.input || {}).slice(0, 8000);
    const durationMs = Math.max(1, Math.round(Number(input.durationMs || 1)));
    const evidenceCount = Math.max(0, Math.round(Number(input.evidenceCount || 0)));

    this.db.db
      .prepare(
        `INSERT INTO skill_execution_traces
         (id, skill_name, skill_version, channel, actor_id, actor_name, role_code, input_json, status, summary, evidence_count, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        skillName,
        skillVersion,
        channel,
        input.actorId || 'system',
        input.actorName || 'system',
        (input.roleCode || 'MEMBER').toUpperCase(),
        serializedInput,
        input.status,
        String(input.summary || '').slice(0, 2000),
        evidenceCount,
        durationMs,
        ts
      );

    return this.getTraceById(id)!;
  }

  public getTraceById(id: string): SkillExecutionTraceRecord | null {
    const row = this.db.db
      .prepare('SELECT * FROM skill_execution_traces WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapTraceRow(row) : null;
  }

  public listTraces(
    auth: AuthContext,
    options?: {
      skillName?: string;
      status?: 'succeeded' | 'failed';
      feedbackLabel?: SkillTraceFeedbackLabel;
      limit?: number;
    }
  ): SkillExecutionTraceRecord[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (!auth.permissions.includes('org:manage')) {
      clauses.push('actor_id = ?');
      args.push(auth.user.id);
    }
    if (options?.skillName?.trim()) {
      clauses.push('skill_name = ?');
      args.push(options.skillName.trim());
    }
    if (options?.status === 'succeeded' || options?.status === 'failed') {
      clauses.push('status = ?');
      args.push(options.status);
    }
    if (
      options?.feedbackLabel === 'helpful' ||
      options?.feedbackLabel === 'unhelpful' ||
      options?.feedbackLabel === 'corrected'
    ) {
      clauses.push('feedback_label = ?');
      args.push(options.feedbackLabel);
    }
    const limit = Math.min(200, Math.max(1, Math.round(Number(options?.limit || 50))));
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.db
      .prepare(`SELECT * FROM skill_execution_traces ${whereSql} ORDER BY rowid DESC LIMIT ?`)
      .all(...args, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapTraceRow(r));
  }

  public recordTraceFeedback(
    auth: AuthContext,
    traceId: string,
    payload: { label: SkillTraceFeedbackLabel; note?: string }
  ): SkillExecutionTraceRecord {
    const trace = this.getTraceById(traceId);
    if (!trace) throw httpErr('未找到指定的技能执行轨迹', 404);
    if (!auth.permissions.includes('org:manage') && trace.actorId !== auth.user.id) {
      throw httpErr('无权对他人的技能执行轨迹提交反馈', 403);
    }
    const validLabels: SkillTraceFeedbackLabel[] = ['helpful', 'unhelpful', 'corrected'];
    if (!validLabels.includes(payload.label)) {
      throw httpErr('无效的反馈标签，仅支持 helpful / unhelpful / corrected', 400);
    }
    const note = String(payload.note || '').trim().slice(0, 600);
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE skill_execution_traces
         SET feedback_label = ?, feedback_note = ?, feedback_by = ?, feedback_at = ?
         WHERE id = ?`
      )
      .run(payload.label, note, auth.user.name, ts, traceId);

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: trace.skillName,
      action: '提交技能执行反馈',
      result: '成功',
      detail: `${auth.user.name} 对技能 ${trace.skillName} 执行记录 ${traceId} 标记反馈：${payload.label}${note ? `（${note.slice(0, 120)}）` : ''}`,
    });

    return this.getTraceById(traceId)!;
  }

  public promoteTraceToEvalCase(
    auth: AuthContext,
    traceId: string,
    overrides?: {
      title?: string;
      description?: string;
      expectedStatus?: SkillEvalExpectedStatus;
      expectedKeywords?: string[];
      forbiddenKeywords?: string[];
      minEvidenceCount?: number;
    }
  ): SkillEvalCase {
    this.requireOrgManage(auth);
    const trace = this.getTraceById(traceId);
    if (!trace) throw httpErr('未找到指定的技能执行轨迹', 404);

    const origin: SkillEvalSourceOrigin =
      trace.feedbackLabel === 'unhelpful' || trace.feedbackLabel === 'corrected' ? 'feedback' : 'replay';
    const title = String(overrides?.title || `回归用例：${trace.skillName}（${trace.id}）`).trim().slice(0, 120);
    const description =
      String(
        overrides?.description ||
          (trace.feedbackNote ? `来自人工反馈：${trace.feedbackNote}` : `由历史执行记录 ${trace.id} 沉淀的回归测试样本`)
      )
        .trim()
        .slice(0, 500);

    return this.createEvalCase(auth, {
      skillName: trace.skillName,
      title,
      description,
      input: trace.input,
      expectedStatus: overrides?.expectedStatus || trace.status,
      expectedKeywords: overrides?.expectedKeywords || [],
      forbiddenKeywords: overrides?.forbiddenKeywords || [],
      minEvidenceCount: overrides?.minEvidenceCount !== undefined ? overrides.minEvidenceCount : Math.min(trace.evidenceCount, 1),
      sourceOrigin: origin,
      sourceTraceId: trace.id,
      enabled: true,
    });
  }

  // ---- Evaluation Cases CRUD ----

  public listEvalCases(skillName?: string, options?: { enabledOnly?: boolean }): SkillEvalCase[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (skillName?.trim()) {
      clauses.push('skill_name = ?');
      args.push(skillName.trim());
    }
    if (options?.enabledOnly) {
      clauses.push('enabled = 1');
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.db
      .prepare(`SELECT * FROM skill_eval_cases ${whereSql} ORDER BY updated_at DESC, rowid DESC`)
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => this.mapEvalCaseRow(r));
  }

  public getEvalCaseById(id: string): SkillEvalCase | null {
    const row = this.db.db
      .prepare('SELECT * FROM skill_eval_cases WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapEvalCaseRow(row) : null;
  }

  public createEvalCase(
    auth: AuthContext,
    input: {
      skillName: string;
      title: string;
      description?: string;
      input?: Record<string, unknown>;
      expectedStatus?: SkillEvalExpectedStatus;
      expectedKeywords?: string[];
      forbiddenKeywords?: string[];
      minEvidenceCount?: number;
      sourceOrigin?: SkillEvalSourceOrigin;
      sourceTraceId?: string | null;
      enabled?: boolean;
    }
  ): SkillEvalCase {
    this.requireOrgManage(auth);
    const skillName = String(input.skillName || '').trim();
    const title = String(input.title || '').trim();
    if (!skillName) throw httpErr('缺少必填参数 skillName', 400);
    if (title.length < 2 || title.length > 120) throw httpErr('评估用例标题须为 2~120 个字符', 400);
    if (!this.skills.getSkillMeta(skillName, { includeDisabled: true })) {
      throw httpErr(`未找到技能「${skillName}」，无法创建评估用例`, 404);
    }

    const expectedStatus: SkillEvalExpectedStatus = input.expectedStatus === 'failed' ? 'failed' : 'succeeded';
    const minEvidenceCount = Math.max(0, Math.min(100, Math.round(Number(input.minEvidenceCount || 0))));
    const sourceOrigin: SkillEvalSourceOrigin =
      input.sourceOrigin === 'replay' || input.sourceOrigin === 'feedback' ? input.sourceOrigin : 'manual';
    const id = makeId('SEC');
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO skill_eval_cases
         (id, skill_name, title, description, input_json, expected_status, expected_keywords_json, forbidden_keywords_json, min_evidence_count, source_origin, source_trace_id, enabled, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        skillName,
        title,
        String(input.description || '').trim().slice(0, 500),
        JSON.stringify(input.input && typeof input.input === 'object' ? input.input : {}),
        expectedStatus,
        JSON.stringify(sanitizeKeywords(input.expectedKeywords)),
        JSON.stringify(sanitizeKeywords(input.forbiddenKeywords)),
        minEvidenceCount,
        sourceOrigin,
        input.sourceTraceId ? String(input.sourceTraceId).trim() : null,
        input.enabled === false ? 0 : 1,
        auth.user.name,
        ts,
        ts
      );

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: '权限变更',
      entityType: 'System',
      entityId: id,
      action: '新增技能评估用例',
      result: '成功',
      detail: `${auth.user.name} 为技能 ${skillName} 新增评估用例「${title}」（来源：${sourceOrigin}，期望状态：${expectedStatus}）`,
    });

    return this.getEvalCaseById(id)!;
  }

  public updateEvalCase(
    auth: AuthContext,
    id: string,
    patch: Partial<{
      title: string;
      description: string;
      input: Record<string, unknown>;
      expectedStatus: SkillEvalExpectedStatus;
      expectedKeywords: string[];
      forbiddenKeywords: string[];
      minEvidenceCount: number;
      enabled: boolean;
    }>
  ): SkillEvalCase {
    this.requireOrgManage(auth);
    const existing = this.getEvalCaseById(id);
    if (!existing) throw httpErr('未找到指定技能评估用例', 404);

    const title = patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (title.length < 2 || title.length > 120) throw httpErr('评估用例标题须为 2~120 个字符', 400);

    const expectedStatus: SkillEvalExpectedStatus =
      patch.expectedStatus !== undefined
        ? patch.expectedStatus === 'failed'
          ? 'failed'
          : 'succeeded'
        : existing.expectedStatus;
    const minEvidenceCount =
      patch.minEvidenceCount !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(patch.minEvidenceCount || 0))))
        : existing.minEvidenceCount;

    this.db.db
      .prepare(
        `UPDATE skill_eval_cases
         SET title = ?, description = ?, input_json = ?, expected_status = ?, expected_keywords_json = ?, forbidden_keywords_json = ?, min_evidence_count = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        title,
        patch.description !== undefined ? String(patch.description).trim().slice(0, 500) : existing.description,
        JSON.stringify(patch.input && typeof patch.input === 'object' ? patch.input : existing.input),
        expectedStatus,
        JSON.stringify(patch.expectedKeywords !== undefined ? sanitizeKeywords(patch.expectedKeywords) : existing.expectedKeywords),
        JSON.stringify(patch.forbiddenKeywords !== undefined ? sanitizeKeywords(patch.forbiddenKeywords) : existing.forbiddenKeywords),
        minEvidenceCount,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        nowTimestamp(),
        id
      );

    return this.getEvalCaseById(id)!;
  }

  public deleteEvalCase(auth: AuthContext, id: string): { ok: true; id: string } {
    this.requireOrgManage(auth);
    const existing = this.getEvalCaseById(id);
    if (!existing) throw httpErr('未找到指定技能评估用例', 404);
    this.db.db.prepare('DELETE FROM skill_eval_cases WHERE id = ?').run(id);
    return { ok: true, id };
  }

  // ---- Real Evaluation Suite & Regression Comparison ----

  public async runEvalSuite(
    auth: AuthContext,
    params: {
      skillName: string;
      caseIds?: string[];
      baselineRunId?: string;
      minPassRate?: number;
    }
  ): Promise<SkillEvalRunRecord> {
    this.requireOrgManage(auth);
    const skillName = String(params.skillName || '').trim();
    if (!skillName) throw httpErr('缺少必填参数 skillName', 400);
    if (!this.skills.getSkillMeta(skillName, { includeDisabled: true })) {
      throw httpErr(`未找到技能「${skillName}」，无法执行评估`, 404);
    }

    const allCases = this.listEvalCases(skillName, { enabledOnly: true });
    const idFilter =
      Array.isArray(params.caseIds) && params.caseIds.length > 0 ? new Set(params.caseIds.map(String)) : null;
    const cases = idFilter ? allCases.filter((c) => idFilter.has(c.id)) : allCases;
    if (cases.length === 0) {
      throw httpErr(`技能「${skillName}」暂无可执行的启用评估用例`, 400);
    }

    const minPassRate =
      params.minPassRate !== undefined
        ? Math.max(0, Math.min(1, Number(params.minPassRate)))
        : 0.8;
    if (!Number.isFinite(minPassRate)) throw httpErr('minPassRate 须为 0~1 之间的数字', 400);

    const baselineRun = params.baselineRunId
      ? this.getEvalRunById(params.baselineRunId)
      : this.getLatestEvalRun(skillName, 'eval_suite');
    const baselineMap = new Map<string, SkillEvalCaseResult>(
      (baselineRun?.caseResults || []).map((r) => [r.caseId, r])
    );

    const scope = this.buildSkillScope(auth);
    const skillVersion = this.resolveCurrentSkillVersion(skillName);
    const caseResults: SkillEvalCaseResult[] = [];
    const regressionCaseIds: string[] = [];
    const improvementCaseIds: string[] = [];

    for (const c of cases) {
      const started = Date.now();
      const execResult = await this.skills.executeSkill(skillName, c.input, scope, {
        bypassDisabledCheck: true,
        skipTrace: true,
        channel: 'eval_suite',
      });
      const durationMs = Math.max(1, Date.now() - started);
      const haystack = `${execResult.summary}\n${JSON.stringify(execResult.data || {})}`.toLowerCase();

      const missingKeywords = c.expectedKeywords.filter((kw) => !haystack.includes(kw.toLowerCase()));
      const hitForbiddenKeywords = c.forbiddenKeywords.filter((kw) => haystack.includes(kw.toLowerCase()));
      const reasons: string[] = [];

      if (execResult.status !== c.expectedStatus) {
        reasons.push(`执行状态不符（期望 ${c.expectedStatus}，实际 ${execResult.status}）`);
      }
      if (execResult.evidenceCount < c.minEvidenceCount) {
        reasons.push(`证据数不足（要求至少 ${c.minEvidenceCount} 条，实际 ${execResult.evidenceCount} 条）`);
      }
      if (missingKeywords.length > 0) {
        reasons.push(`缺失期望关键词：${missingKeywords.join('、')}`);
      }
      if (hitForbiddenKeywords.length > 0) {
        reasons.push(`命中禁用关键词：${hitForbiddenKeywords.join('、')}`);
      }

      const passed = reasons.length === 0;
      const base = baselineMap.get(c.id);
      let changeType: SkillEvalCaseResult['changeType'] = 'new';
      if (base) {
        if (base.passed && !passed) {
          changeType = 'regression';
          regressionCaseIds.push(c.id);
        } else if (!base.passed && passed) {
          changeType = 'improvement';
          improvementCaseIds.push(c.id);
        } else {
          changeType = 'unchanged';
        }
      }

      caseResults.push({
        caseId: c.id,
        title: c.title,
        sourceOrigin: c.sourceOrigin,
        passed,
        expectedStatus: c.expectedStatus,
        actualStatus: execResult.status,
        expectedKeywords: c.expectedKeywords,
        missingKeywords,
        forbiddenKeywords: c.forbiddenKeywords,
        hitForbiddenKeywords,
        minEvidenceCount: c.minEvidenceCount,
        actualEvidenceCount: execResult.evidenceCount,
        durationMs,
        summary: execResult.summary,
        baselinePassed: base ? base.passed : null,
        baselineStatus: base ? base.actualStatus : null,
        baselineEvidenceCount: base ? base.actualEvidenceCount : null,
        changeType,
        evidenceDelta: base ? execResult.evidenceCount - base.actualEvidenceCount : null,
        reasons,
      });
    }

    const totalCases = caseResults.length;
    const passedCases = caseResults.filter((r) => r.passed).length;
    const failedCases = totalCases - passedCases;
    const passRate = roundRatio(passedCases, totalCases);
    const avgDurationMs = round2(caseResults.reduce((acc, r) => acc + r.durationMs, 0) / totalCases);
    const avgEvidenceCount = round2(caseResults.reduce((acc, r) => acc + r.actualEvidenceCount, 0) / totalCases);
    const passedGate = passRate >= minPassRate && regressionCaseIds.length === 0;

    const comparison: SkillEvalComparisonSummary = {
      baselineRunId: baselineRun?.id || null,
      baselineVersion: baselineRun?.skillVersion || null,
      passRateDelta: baselineRun ? round2(passRate - baselineRun.passRate) : null,
      avgEvidenceDelta: baselineRun ? round2(avgEvidenceCount - baselineRun.avgEvidenceCount) : null,
      avgDurationDeltaMs: baselineRun ? round2(avgDurationMs - baselineRun.avgDurationMs) : null,
      regressionCaseIds,
      improvementCaseIds,
    };

    const run = this.persistEvalRun({
      skillName,
      skillVersion,
      runMode: baselineRun ? 'candidate_compare' : 'eval_suite',
      baselineRunId: baselineRun?.id || null,
      totalCases,
      passedCases,
      failedCases,
      passRate,
      avgDurationMs,
      avgEvidenceCount,
      regressionCount: regressionCaseIds.length,
      improvementCount: improvementCaseIds.length,
      minPassRate,
      passedGate,
      summary: comparison,
      caseResults,
      actorId: auth.user.id,
      actorName: auth.user.name,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: run.id,
      action: '执行技能评估与回归门禁',
      result: passedGate ? '成功' : '拒绝',
      detail: `${auth.user.name} 对技能 ${skillName} (${skillVersion}) 运行 ${totalCases} 条评估用例：通过 ${passedCases} 条（通过率 ${Math.round(passRate * 100)}%），回归 ${regressionCaseIds.length} 条，改善 ${improvementCaseIds.length} 条，门禁结果：${passedGate ? '通过' : '拦截'}`,
    });

    return run;
  }

  // ---- Historical Trace Replay ----

  public async replayHistoricalTraces(
    auth: AuthContext,
    params: {
      skillName: string;
      traceIds?: string[];
      limit?: number;
      minPassRate?: number;
    }
  ): Promise<SkillEvalRunRecord> {
    this.requireOrgManage(auth);
    const skillName = String(params.skillName || '').trim();
    if (!skillName) throw httpErr('缺少必填参数 skillName', 400);
    if (!this.skills.getSkillMeta(skillName, { includeDisabled: true })) {
      throw httpErr(`未找到技能「${skillName}」，无法执行历史回放`, 404);
    }

    const limit = Math.min(50, Math.max(1, Math.round(Number(params.limit || 20))));
    const allTraces = this.listTraces(auth, { skillName, limit: 200 });
    const traceFilter =
      Array.isArray(params.traceIds) && params.traceIds.length > 0 ? new Set(params.traceIds.map(String)) : null;
    const traces = (traceFilter ? allTraces.filter((t) => traceFilter.has(t.id)) : allTraces).slice(0, limit);
    if (traces.length === 0) {
      throw httpErr(`技能「${skillName}」暂无可回放的历史执行轨迹`, 400);
    }

    const minPassRate =
      params.minPassRate !== undefined
        ? Math.max(0, Math.min(1, Number(params.minPassRate)))
        : 0.8;

    const scope = this.buildSkillScope(auth);
    const skillVersion = this.resolveCurrentSkillVersion(skillName);
    const caseResults: SkillEvalCaseResult[] = [];
    const regressionCaseIds: string[] = [];
    const improvementCaseIds: string[] = [];

    for (const tr of traces) {
      const started = Date.now();
      const execResult = await this.skills.executeSkill(skillName, tr.input, scope, {
        bypassDisabledCheck: true,
        skipTrace: true,
        channel: 'historical_replay',
      });
      const durationMs = Math.max(1, Date.now() - started);
      const reasons: string[] = [];
      const expectedStatus = tr.status;
      const evidenceDelta = execResult.evidenceCount - tr.evidenceCount;
      let changeType: SkillEvalCaseResult['changeType'] = 'unchanged';

      if (tr.status === 'succeeded' && execResult.status === 'failed') {
        changeType = 'regression';
        regressionCaseIds.push(tr.id);
        reasons.push(`状态回归：历史成功 → 当前失败`);
      } else if (tr.status === 'failed' && execResult.status === 'succeeded') {
        changeType = 'improvement';
        improvementCaseIds.push(tr.id);
      } else if (tr.status === 'succeeded' && execResult.evidenceCount < tr.evidenceCount) {
        changeType = 'regression';
        regressionCaseIds.push(tr.id);
        reasons.push(`证据数退化：历史 ${tr.evidenceCount} 条 → 当前 ${execResult.evidenceCount} 条`);
      } else if (evidenceDelta > 0) {
        changeType = 'improvement';
        improvementCaseIds.push(tr.id);
      }

      const passed = changeType !== 'regression';
      caseResults.push({
        caseId: tr.id,
        title: `回放轨迹 ${tr.id}（${tr.skillVersion}）`,
        sourceOrigin: 'trace',
        passed,
        expectedStatus,
        actualStatus: execResult.status,
        expectedKeywords: [],
        missingKeywords: [],
        forbiddenKeywords: [],
        hitForbiddenKeywords: [],
        minEvidenceCount: tr.evidenceCount,
        actualEvidenceCount: execResult.evidenceCount,
        durationMs,
        summary: execResult.summary,
        baselinePassed: tr.status === 'succeeded',
        baselineStatus: tr.status,
        baselineEvidenceCount: tr.evidenceCount,
        changeType,
        evidenceDelta,
        reasons,
      });
    }

    const totalCases = caseResults.length;
    const passedCases = caseResults.filter((r) => r.passed).length;
    const failedCases = totalCases - passedCases;
    const passRate = roundRatio(passedCases, totalCases);
    const avgDurationMs = round2(caseResults.reduce((acc, r) => acc + r.durationMs, 0) / totalCases);
    const avgEvidenceCount = round2(caseResults.reduce((acc, r) => acc + r.actualEvidenceCount, 0) / totalCases);
    const passedGate = passRate >= minPassRate && regressionCaseIds.length === 0;
    const baselineAvgEvidence = round2(traces.reduce((acc, t) => acc + t.evidenceCount, 0) / totalCases);
    const baselineAvgDuration = round2(traces.reduce((acc, t) => acc + t.durationMs, 0) / totalCases);

    const run = this.persistEvalRun({
      skillName,
      skillVersion,
      runMode: 'historical_replay',
      baselineRunId: null,
      totalCases,
      passedCases,
      failedCases,
      passRate,
      avgDurationMs,
      avgEvidenceCount,
      regressionCount: regressionCaseIds.length,
      improvementCount: improvementCaseIds.length,
      minPassRate,
      passedGate,
      summary: {
        baselineRunId: null,
        baselineVersion: traces[0]?.skillVersion || null,
        passRateDelta: null,
        avgEvidenceDelta: round2(avgEvidenceCount - baselineAvgEvidence),
        avgDurationDeltaMs: round2(avgDurationMs - baselineAvgDuration),
        regressionCaseIds,
        improvementCaseIds,
      },
      caseResults,
      actorId: auth.user.id,
      actorName: auth.user.name,
    });

    this.security.recordAudit({
      actorType: 'human',
      actorId: auth.user.id,
      actorName: auth.user.name,
      category: 'Agent执行',
      entityType: 'System',
      entityId: run.id,
      action: '执行技能历史轨迹回放',
      result: passedGate ? '成功' : '拒绝',
      detail: `${auth.user.name} 回放技能 ${skillName} (${skillVersion}) 最近 ${totalCases} 条历史执行轨迹：无回归 ${passedCases} 条，回归 ${regressionCaseIds.length} 条，改善 ${improvementCaseIds.length} 条`,
    });

    return run;
  }

  public listEvalRuns(skillName?: string, limit = 30): SkillEvalRunRecord[] {
    const safeLimit = Math.min(100, Math.max(1, Math.round(Number(limit || 30))));
    const rows = skillName?.trim()
      ? (this.db.db
          .prepare('SELECT * FROM skill_eval_runs WHERE skill_name = ? ORDER BY rowid DESC LIMIT ?')
          .all(skillName.trim(), safeLimit) as Record<string, unknown>[])
      : (this.db.db
          .prepare('SELECT * FROM skill_eval_runs ORDER BY rowid DESC LIMIT ?')
          .all(safeLimit) as Record<string, unknown>[]);
    return rows.map((r) => this.mapEvalRunRow(r));
  }

  public getEvalRunById(id: string): SkillEvalRunRecord | null {
    const row = this.db.db
      .prepare('SELECT * FROM skill_eval_runs WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapEvalRunRow(row) : null;
  }

  private getLatestEvalRun(skillName: string, mode?: SkillEvalRunMode): SkillEvalRunRecord | null {
    const row = mode
      ? (this.db.db
          .prepare(
            `SELECT * FROM skill_eval_runs WHERE skill_name = ? AND run_mode IN (?, 'candidate_compare') ORDER BY rowid DESC LIMIT 1`
          )
          .get(skillName, mode) as Record<string, unknown> | undefined)
      : (this.db.db
          .prepare('SELECT * FROM skill_eval_runs WHERE skill_name = ? ORDER BY rowid DESC LIMIT 1')
          .get(skillName) as Record<string, unknown> | undefined);
    return row ? this.mapEvalRunRow(row) : null;
  }

  // ---- Evolution Overview & Recommendations ----

  public getEvolutionOverview(auth: AuthContext, skillName?: string): SkillEvolutionOverview {
    const cleanSkill = skillName?.trim() || null;
    const skillFilter = cleanSkill ? 'WHERE skill_name = ?' : '';
    const args = cleanSkill ? [cleanSkill] : [];

    const versionCount = Number(
      (
        this.db.db
          .prepare(`SELECT COUNT(*) AS cnt FROM custom_skill_versions ${skillFilter}`)
          .get(...args) as { cnt: number }
      ).cnt
    );
    const evalCaseCount = Number(
      (
        this.db.db
          .prepare(`SELECT COUNT(*) AS cnt FROM skill_eval_cases ${skillFilter}`)
          .get(...args) as { cnt: number }
      ).cnt
    );
    const enabledEvalCaseCount = Number(
      (
        this.db.db
          .prepare(
            cleanSkill
              ? 'SELECT COUNT(*) AS cnt FROM skill_eval_cases WHERE skill_name = ? AND enabled = 1'
              : 'SELECT COUNT(*) AS cnt FROM skill_eval_cases WHERE enabled = 1'
          )
          .get(...args) as { cnt: number }
      ).cnt
    );
    const evalRunCount = Number(
      (
        this.db.db
          .prepare(`SELECT COUNT(*) AS cnt FROM skill_eval_runs ${skillFilter}`)
          .get(...args) as { cnt: number }
      ).cnt
    );

    const latestRow = this.db.db
      .prepare(`SELECT * FROM skill_eval_runs ${skillFilter} ORDER BY rowid DESC LIMIT 1`)
      .get(...args) as Record<string, unknown> | undefined;
    const latestEvalRow = this.db.db
      .prepare(
        cleanSkill
          ? `SELECT * FROM skill_eval_runs WHERE skill_name = ? AND run_mode IN ('eval_suite', 'candidate_compare') ORDER BY rowid DESC LIMIT 1`
          : `SELECT * FROM skill_eval_runs WHERE run_mode IN ('eval_suite', 'candidate_compare') ORDER BY rowid DESC LIMIT 1`
      )
      .get(...args) as Record<string, unknown> | undefined;
    const latestRun = latestRow
      ? {
          id: String(latestRow.id),
          skillName: String(latestRow.skill_name),
          skillVersion: String(latestRow.skill_version),
          runMode: String(latestRow.run_mode) as SkillEvalRunMode,
          passRate: Number(latestRow.pass_rate || 0),
          passedGate: Boolean(latestRow.passed_gate),
          regressionCount: Number(latestRow.regression_count || 0),
          createdAt: String(latestRow.created_at),
        }
      : null;
    const gateCheckRun = latestEvalRow
      ? {
          id: String(latestEvalRow.id),
          skillName: String(latestEvalRow.skill_name),
          skillVersion: String(latestEvalRow.skill_version),
          runMode: String(latestEvalRow.run_mode) as SkillEvalRunMode,
          passRate: Number(latestEvalRow.pass_rate || 0),
          passedGate: Boolean(latestEvalRow.passed_gate),
          regressionCount: Number(latestEvalRow.regression_count || 0),
          createdAt: String(latestEvalRow.created_at),
        }
      : latestRun;

    const traces = this.listTraces(auth, { skillName: cleanSkill || undefined, limit: 200 });
    const feedbackCounts = { helpful: 0, unhelpful: 0, corrected: 0, unlabeled: 0 };
    for (const t of traces) {
      if (t.feedbackLabel === 'helpful') feedbackCounts.helpful += 1;
      else if (t.feedbackLabel === 'unhelpful') feedbackCounts.unhelpful += 1;
      else if (t.feedbackLabel === 'corrected') feedbackCounts.corrected += 1;
      else feedbackCounts.unlabeled += 1;
    }

    const promotedTraceIds = new Set(
      (
        this.db.db
          .prepare(`SELECT source_trace_id FROM skill_eval_cases WHERE source_trace_id IS NOT NULL`)
          .all() as Array<{ source_trace_id: string }>
      ).map((r) => r.source_trace_id)
    );
    const pendingPromotionTraceCount = traces.filter(
      (t) => (t.feedbackLabel === 'unhelpful' || t.feedbackLabel === 'corrected') && !promotedTraceIds.has(t.id)
    ).length;

    const recommendations: SkillEvolutionRecommendation[] = [];
    const targetName = cleanSkill || gateCheckRun?.skillName || 'global';
    if (enabledEvalCaseCount === 0) {
      recommendations.push({
        skillName: targetName,
        severity: 'medium',
        code: 'missing_eval_cases',
        title: '尚未沉淀可复用评估用例',
        detail: '当前范围缺少启用的黄金评估样本，无法在修改技能配置或扩大授权前执行回归验证。',
        suggestedAction: '新增人工评估用例，或将历史执行轨迹沉淀为回归测试集。',
      });
    }
    if (gateCheckRun && !gateCheckRun.passedGate) {
      recommendations.push({
        skillName: gateCheckRun.skillName,
        severity: 'high',
        code: 'gate_failed',
        title: `最近一次评估门禁未通过（${Math.round(gateCheckRun.passRate * 100)}%）`,
        detail: `技能 ${gateCheckRun.skillName} (${gateCheckRun.skillVersion}) 在运行 ${gateCheckRun.id} 中未能达到门禁要求。`,
        suggestedAction: '检查失败用例详情，修正指令/绑定或回滚至上一稳定版本。',
      });
    } else if (latestRun && !latestRun.passedGate) {
      recommendations.push({
        skillName: latestRun.skillName,
        severity: 'high',
        code: 'gate_failed',
        title: `最近一次历史回放未通过（${Math.round(latestRun.passRate * 100)}%）`,
        detail: `技能 ${latestRun.skillName} (${latestRun.skillVersion}) 在回放 ${latestRun.id} 中未能达到门禁要求。`,
        suggestedAction: '检查回放回归详情，修正指令/绑定或回滚至上一稳定版本。',
      });
    }
    const maxRegressionRun =
      gateCheckRun && gateCheckRun.regressionCount > 0
        ? gateCheckRun
        : latestRun && latestRun.regressionCount > 0
          ? latestRun
          : null;
    if (maxRegressionRun) {
      recommendations.push({
        skillName: maxRegressionRun.skillName,
        severity: 'high',
        code: 'regressions_detected',
        title: `检测到 ${maxRegressionRun.regressionCount} 条回归退化用例`,
        detail: `与历史基线对比，${maxRegressionRun.skillName} 出现结果或证据量退化。`,
        suggestedAction: '暂停扩大该技能的授权代理范围，优先定位并修复退化样本。',
      });
    }
    if (pendingPromotionTraceCount > 0) {
      recommendations.push({
        skillName: targetName,
        severity: 'medium',
        code: 'unhelpful_feedback',
        title: `有 ${pendingPromotionTraceCount} 条负向/纠偏反馈待沉淀为用例`,
        detail: '这些执行轨迹已被人工标记为 unhelpful 或 corrected，但尚未转为永久回归测试样本。',
        suggestedAction: '调用 promote-eval 将这些反馈轨迹固化到评估集中形成闭环。',
      });
    }

    return {
      skillName: cleanSkill,
      versionCount,
      evalCaseCount,
      enabledEvalCaseCount,
      evalRunCount,
      latestRun,
      traceCount: traces.length,
      feedbackCounts,
      pendingPromotionTraceCount,
      recommendations,
    };
  }

  private persistEvalRun(input: Omit<SkillEvalRunRecord, 'id' | 'createdAt'>): SkillEvalRunRecord {
    const id = makeId('SER');
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT INTO skill_eval_runs
         (id, skill_name, skill_version, run_mode, baseline_run_id, total_cases, passed_cases, failed_cases, pass_rate, avg_duration_ms, avg_evidence_count, regression_count, improvement_count, min_pass_rate, passed_gate, summary_json, case_results_json, actor_id, actor_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.skillName,
        input.skillVersion,
        input.runMode,
        input.baselineRunId,
        input.totalCases,
        input.passedCases,
        input.failedCases,
        input.passRate,
        input.avgDurationMs,
        input.avgEvidenceCount,
        input.regressionCount,
        input.improvementCount,
        input.minPassRate,
        input.passedGate ? 1 : 0,
        JSON.stringify(input.summary),
        JSON.stringify(input.caseResults),
        input.actorId,
        input.actorName,
        ts
      );
    return this.getEvalRunById(id)!;
  }

  private mapVersionRow(r: Record<string, unknown>): SkillVersionSnapshot {
    return {
      id: String(r.id),
      skillId: String(r.skill_id),
      skillName: String(r.skill_name),
      version: String(r.version),
      snapshot: safeJsonParse<SkillVersionSnapshotData>(r.snapshot_json, {} as SkillVersionSnapshotData),
      changeSummary: String(r.change_summary || ''),
      status: (String(r.status || 'active') as SkillVersionStatus),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
    };
  }

  private mapEvalCaseRow(r: Record<string, unknown>): SkillEvalCase {
    return {
      id: String(r.id),
      skillName: String(r.skill_name),
      title: String(r.title),
      description: String(r.description || ''),
      input: safeJsonParse<Record<string, unknown>>(r.input_json, {}),
      expectedStatus: String(r.expected_status) === 'failed' ? 'failed' : 'succeeded',
      expectedKeywords: safeJsonParse<string[]>(r.expected_keywords_json, []),
      forbiddenKeywords: safeJsonParse<string[]>(r.forbidden_keywords_json, []),
      minEvidenceCount: Number(r.min_evidence_count || 0),
      sourceOrigin: (String(r.source_origin || 'manual') as SkillEvalSourceOrigin),
      sourceTraceId: r.source_trace_id ? String(r.source_trace_id) : null,
      enabled: Boolean(r.enabled),
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapEvalRunRow(r: Record<string, unknown>): SkillEvalRunRecord {
    return {
      id: String(r.id),
      skillName: String(r.skill_name),
      skillVersion: String(r.skill_version),
      runMode: String(r.run_mode) as SkillEvalRunMode,
      baselineRunId: r.baseline_run_id ? String(r.baseline_run_id) : null,
      totalCases: Number(r.total_cases || 0),
      passedCases: Number(r.passed_cases || 0),
      failedCases: Number(r.failed_cases || 0),
      passRate: Number(r.pass_rate || 0),
      avgDurationMs: Number(r.avg_duration_ms || 0),
      avgEvidenceCount: Number(r.avg_evidence_count || 0),
      regressionCount: Number(r.regression_count || 0),
      improvementCount: Number(r.improvement_count || 0),
      minPassRate: Number(r.min_pass_rate || 0.8),
      passedGate: Boolean(r.passed_gate),
      summary: safeJsonParse<SkillEvalComparisonSummary>(r.summary_json, {
        baselineRunId: null,
        baselineVersion: null,
        passRateDelta: null,
        avgEvidenceDelta: null,
        avgDurationDeltaMs: null,
        regressionCaseIds: [],
        improvementCaseIds: [],
      }),
      caseResults: safeJsonParse<SkillEvalCaseResult[]>(r.case_results_json, []),
      actorId: String(r.actor_id || ''),
      actorName: String(r.actor_name || ''),
      createdAt: String(r.created_at),
    };
  }

  private mapTraceRow(r: Record<string, unknown>): SkillExecutionTraceRecord {
    const rawLabel = r.feedback_label ? String(r.feedback_label) : null;
    const feedbackLabel: SkillTraceFeedbackLabel | null =
      rawLabel === 'helpful' || rawLabel === 'unhelpful' || rawLabel === 'corrected' ? rawLabel : null;
    return {
      id: String(r.id),
      skillName: String(r.skill_name),
      skillVersion: String(r.skill_version || 'builtin'),
      channel: String(r.channel || 'runtime'),
      actorId: String(r.actor_id || ''),
      actorName: String(r.actor_name || ''),
      roleCode: String(r.role_code || 'MEMBER'),
      input: safeJsonParse<Record<string, unknown>>(r.input_json, {}),
      status: String(r.status) === 'failed' ? 'failed' : 'succeeded',
      summary: String(r.summary || ''),
      evidenceCount: Number(r.evidence_count || 0),
      durationMs: Number(r.duration_ms || 0),
      feedbackLabel,
      feedbackNote: String(r.feedback_note || ''),
      feedbackBy: r.feedback_by ? String(r.feedback_by) : null,
      feedbackAt: r.feedback_at ? String(r.feedback_at) : null,
      createdAt: String(r.created_at),
    };
  }
}
