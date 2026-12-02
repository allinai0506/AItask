import crypto from 'node:crypto';
import {
  AgentGovernancePolicy,
  CustomSkillExecutionMode,
  CustomSkillInputField,
  EnterpriseCustomSkill,
  KnowledgeBucket,
  KnowledgeProfileKind,
  KnowledgeRuleScenario,
  PlatformAdminOverview,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
import {
  KnowledgeHubService,
  VALID_BUCKETS,
  VALID_PROFILE_KINDS,
  VALID_RULE_SCENARIOS,
} from '../knowledge/knowledgeService';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { ConnectorActionService } from './connectorActionService';

export const VALID_SKILL_EXECUTION_MODES: CustomSkillExecutionMode[] = [
  'knowledge_evidence_check',
  'llm_grounded_analysis',
  'template_drafting',
  'proposed_action_guard',
  'connector_action_query',
];

export const VALID_SKILL_CATEGORIES: EnterpriseCustomSkill['category'][] = [
  '企业自定义',
  '知识与档案',
  '跨系统核对',
  '合规与文书',
  '受控动作',
];

const SLUG_PATTERN = /^[a-z][a-z0-9_]{2,40}$/;

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export interface UpsertCustomSkillInput {
  slug?: string;
  displayName: string;
  category?: EnterpriseCustomSkill['category'];
  description: string;
  executionMode: CustomSkillExecutionMode;
  riskLevel?: 'standard' | 'high';
  requiresHumanApproval?: boolean;
  enabled?: boolean;
  inputFields?: CustomSkillInputField[];
  boundBuckets?: KnowledgeBucket[];
  boundRuleScenarios?: KnowledgeRuleScenario[];
  boundProfileKinds?: KnowledgeProfileKind[];
  boundTemplateId?: string | null;
  boundActionTemplateIds?: string[];
  includeLedgerContext?: boolean;
  instructions?: string;
  outputRequirements?: string;
  allowedRoleCodes?: string[];
  departmentId?: string | null;
  version?: string;
  actorName: string;
}

export class PlatformAdminService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly knowledge: KnowledgeHubService,
    private readonly llm: EnterpriseLLMClient,
    private readonly connectorActions?: ConnectorActionService
  ) {}

  // =========================================================================
  // 1. Declarative Custom Enterprise Skills CRUD
  // =========================================================================

  public listCustomSkills(options?: {
    enabledOnly?: boolean;
    departmentId?: string | null;
    isEnterpriseScope?: boolean;
  }): EnterpriseCustomSkill[] {
    const rows = this.db.db
      .prepare('SELECT * FROM enterprise_custom_skills ORDER BY updated_at DESC, id DESC')
      .all() as Record<string, unknown>[];

    return rows
      .map((r) => this.mapSkillRow(r))
      .filter((s) => {
        if (options?.enabledOnly && !s.enabled) return false;
        if (options && options.isEnterpriseScope === false && s.departmentId) {
          return s.departmentId === options.departmentId;
        }
        return true;
      });
  }

  public getCustomSkillById(id: string): EnterpriseCustomSkill | null {
    const row = this.db.db
      .prepare('SELECT * FROM enterprise_custom_skills WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSkillRow(row) : null;
  }

  public getCustomSkillByName(skillName: string): EnterpriseCustomSkill | null {
    const clean = skillName.startsWith('custom.') ? skillName.slice('custom.'.length) : skillName;
    const row = this.db.db
      .prepare('SELECT * FROM enterprise_custom_skills WHERE slug = ?')
      .get(clean) as Record<string, unknown> | undefined;
    return row ? this.mapSkillRow(row) : null;
  }

  private normalizeSlug(raw: string | undefined, fallbackName: string): string {
    const candidate = (raw || '')
      .trim()
      .toLowerCase()
      .replace(/^custom\./, '')
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (candidate && SLUG_PATTERN.test(candidate)) {
      return candidate;
    }
    const asciiFromName = fallbackName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 20);
    const base = asciiFromName && /^[a-z]/.test(asciiFromName) ? asciiFromName : 'skill';
    return `${base}_${crypto.randomBytes(3).toString('hex')}`;
  }

  private sanitizeInputFields(raw: unknown): CustomSkillInputField[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: CustomSkillInputField[] = [];
    for (const item of raw.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const key = String(obj.key || '')
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, '')
        .slice(0, 32);
      const label = String(obj.label || '').trim().slice(0, 48);
      if (!key || !label || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        label,
        required: Boolean(obj.required),
        placeholder: obj.placeholder ? String(obj.placeholder).trim().slice(0, 120) : undefined,
      });
    }
    return out;
  }

  public createCustomSkill(input: UpsertCustomSkillInput): EnterpriseCustomSkill {
    const displayName = String(input.displayName || '').trim();
    if (displayName.length < 2 || displayName.length > 60) {
      throw Object.assign(new Error('技能名称须为 2~60 个字符'), { statusCode: 400 });
    }
    const description = String(input.description || '').trim();
    if (description.length < 6 || description.length > 500) {
      throw Object.assign(new Error('技能业务说明须为 6~500 个字符'), { statusCode: 400 });
    }
    if (!VALID_SKILL_EXECUTION_MODES.includes(input.executionMode)) {
      throw Object.assign(new Error('无效的技能执行模式'), { statusCode: 400 });
    }

    const slug = this.normalizeSlug(input.slug, displayName);
    if (!SLUG_PATTERN.test(slug)) {
      throw Object.assign(new Error('技能标识仅允许以小写字母开头，含 3~41 位小写字母、数字或下划线'), {
        statusCode: 400,
      });
    }
    const dup = this.db.db
      .prepare('SELECT id FROM enterprise_custom_skills WHERE slug = ?')
      .get(slug) as { id: string } | undefined;
    if (dup) {
      throw Object.assign(new Error(`技能标识 custom.${slug} 已存在，请更换标识`), { statusCode: 409 });
    }

    const rawCategory = input.category || '企业自定义';
    const category: EnterpriseCustomSkill['category'] = VALID_SKILL_CATEGORIES.includes(rawCategory)
      ? rawCategory
      : '企业自定义';
    const riskLevel: 'standard' | 'high' =
      input.executionMode === 'proposed_action_guard' || input.riskLevel === 'high' ? 'high' : 'standard';
    const requiresHumanApproval =
      input.executionMode === 'proposed_action_guard' ? true : Boolean(input.requiresHumanApproval);

    const boundBuckets = Array.isArray(input.boundBuckets)
      ? Array.from(new Set(input.boundBuckets.filter((b) => VALID_BUCKETS.includes(b))))
      : [];
    const boundRuleScenarios = Array.isArray(input.boundRuleScenarios)
      ? Array.from(new Set(input.boundRuleScenarios.filter((s) => VALID_RULE_SCENARIOS.includes(s))))
      : [];
    const boundProfileKinds = Array.isArray(input.boundProfileKinds)
      ? Array.from(new Set(input.boundProfileKinds.filter((k) => VALID_PROFILE_KINDS.includes(k))))
      : [];
    const allowedRoleCodes = Array.isArray(input.allowedRoleCodes)
      ? Array.from(
          new Set(
            input.allowedRoleCodes
              .map((c) => String(c).trim().toUpperCase())
              .filter((c) => /^[A-Z0-9_]{2,32}$/.test(c))
          )
        )
      : [];

    const inputFields = this.sanitizeInputFields(input.inputFields);
    const id = makeId('SKL');
    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `INSERT INTO enterprise_custom_skills (
          id, slug, display_name, category, description, execution_mode,
          risk_level, requires_human_approval, enabled,
          input_fields_json, bound_buckets_json, bound_rule_scenarios_json, bound_profile_kinds_json,
          bound_template_id, include_ledger_context, instructions, output_requirements,
          allowed_role_codes_json, department_id, version, run_count, last_run_at,
          data_origin, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 'live_business', ?, ?, ?)`
      )
      .run(
        id,
        slug,
        displayName,
        category,
        description,
        input.executionMode,
        riskLevel,
        requiresHumanApproval ? 1 : 0,
        input.enabled === false ? 0 : 1,
        JSON.stringify(inputFields),
        JSON.stringify(boundBuckets),
        JSON.stringify(boundRuleScenarios),
        JSON.stringify(boundProfileKinds),
        input.boundTemplateId ? String(input.boundTemplateId).trim() : null,
        input.includeLedgerContext ? 1 : 0,
        String(input.instructions || '').trim().slice(0, 4000),
        String(input.outputRequirements || '').trim().slice(0, 2000),
        JSON.stringify(allowedRoleCodes),
        input.departmentId ? String(input.departmentId).trim() : null,
        String(input.version || 'v1.0').trim().slice(0, 20) || 'v1.0',
        input.actorName,
        ts,
        ts
      );

    if (this.connectorActions && Array.isArray(input.boundActionTemplateIds)) {
      this.connectorActions.setSkillActionBindings(id, input.boundActionTemplateIds);
    }

    return this.getCustomSkillById(id)!;
  }

  public updateCustomSkill(
    id: string,
    patch: Partial<UpsertCustomSkillInput>
  ): EnterpriseCustomSkill {
    const existing = this.getCustomSkillById(id);
    if (!existing) {
      throw Object.assign(new Error('未找到指定自定义业务技能'), { statusCode: 404 });
    }

    const displayName =
      patch.displayName !== undefined ? String(patch.displayName).trim() : existing.displayName;
    if (displayName.length < 2 || displayName.length > 60) {
      throw Object.assign(new Error('技能名称须为 2~60 个字符'), { statusCode: 400 });
    }
    const description =
      patch.description !== undefined ? String(patch.description).trim() : existing.description;
    if (description.length < 6 || description.length > 500) {
      throw Object.assign(new Error('技能业务说明须为 6~500 个字符'), { statusCode: 400 });
    }
    const executionMode =
      patch.executionMode !== undefined ? patch.executionMode : existing.executionMode;
    if (!VALID_SKILL_EXECUTION_MODES.includes(executionMode)) {
      throw Object.assign(new Error('无效的技能执行模式'), { statusCode: 400 });
    }

    const category =
      patch.category !== undefined && VALID_SKILL_CATEGORIES.includes(patch.category)
        ? patch.category
        : existing.category;
    const riskLevel: 'standard' | 'high' =
      executionMode === 'proposed_action_guard'
        ? 'high'
        : patch.riskLevel !== undefined
        ? patch.riskLevel === 'high'
          ? 'high'
          : 'standard'
        : existing.riskLevel;
    const requiresHumanApproval =
      executionMode === 'proposed_action_guard'
        ? true
        : patch.requiresHumanApproval !== undefined
        ? Boolean(patch.requiresHumanApproval)
        : existing.requiresHumanApproval;
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;

    const inputFields =
      patch.inputFields !== undefined ? this.sanitizeInputFields(patch.inputFields) : existing.inputFields;
    const boundBuckets =
      patch.boundBuckets !== undefined
        ? Array.from(new Set(patch.boundBuckets.filter((b) => VALID_BUCKETS.includes(b))))
        : existing.boundBuckets;
    const boundRuleScenarios =
      patch.boundRuleScenarios !== undefined
        ? Array.from(new Set(patch.boundRuleScenarios.filter((s) => VALID_RULE_SCENARIOS.includes(s))))
        : existing.boundRuleScenarios;
    const boundProfileKinds =
      patch.boundProfileKinds !== undefined
        ? Array.from(new Set(patch.boundProfileKinds.filter((k) => VALID_PROFILE_KINDS.includes(k))))
        : existing.boundProfileKinds;
    const allowedRoleCodes =
      patch.allowedRoleCodes !== undefined
        ? Array.from(
            new Set(
              patch.allowedRoleCodes
                .map((c) => String(c).trim().toUpperCase())
                .filter((c) => /^[A-Z0-9_]{2,32}$/.test(c))
            )
          )
        : existing.allowedRoleCodes;

    const boundTemplateId =
      patch.boundTemplateId !== undefined
        ? patch.boundTemplateId
          ? String(patch.boundTemplateId).trim()
          : null
        : existing.boundTemplateId;
    const includeLedgerContext =
      patch.includeLedgerContext !== undefined
        ? Boolean(patch.includeLedgerContext)
        : existing.includeLedgerContext;
    const instructions =
      patch.instructions !== undefined
        ? String(patch.instructions).trim().slice(0, 4000)
        : existing.instructions;
    const outputRequirements =
      patch.outputRequirements !== undefined
        ? String(patch.outputRequirements).trim().slice(0, 2000)
        : existing.outputRequirements;
    const departmentId =
      patch.departmentId !== undefined
        ? patch.departmentId
          ? String(patch.departmentId).trim()
          : null
        : existing.departmentId;
    const version =
      patch.version !== undefined
        ? String(patch.version).trim().slice(0, 20) || existing.version
        : existing.version;

    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `UPDATE enterprise_custom_skills
         SET display_name = ?, category = ?, description = ?, execution_mode = ?,
             risk_level = ?, requires_human_approval = ?, enabled = ?,
             input_fields_json = ?, bound_buckets_json = ?, bound_rule_scenarios_json = ?, bound_profile_kinds_json = ?,
             bound_template_id = ?, include_ledger_context = ?, instructions = ?, output_requirements = ?,
             allowed_role_codes_json = ?, department_id = ?, version = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        displayName,
        category,
        description,
        executionMode,
        riskLevel,
        requiresHumanApproval ? 1 : 0,
        enabled ? 1 : 0,
        JSON.stringify(inputFields),
        JSON.stringify(boundBuckets),
        JSON.stringify(boundRuleScenarios),
        JSON.stringify(boundProfileKinds),
        boundTemplateId,
        includeLedgerContext ? 1 : 0,
        instructions,
        outputRequirements,
        JSON.stringify(allowedRoleCodes),
        departmentId,
        version,
        ts,
        id
      );

    if (this.connectorActions && patch.boundActionTemplateIds !== undefined) {
      this.connectorActions.setSkillActionBindings(id, patch.boundActionTemplateIds);
    }

    return this.getCustomSkillById(id)!;
  }

  public deleteCustomSkill(id: string): EnterpriseCustomSkill {
    const existing = this.getCustomSkillById(id);
    if (!existing) {
      throw Object.assign(new Error('未找到指定自定义业务技能'), { statusCode: 404 });
    }
    this.db.db.prepare('DELETE FROM custom_skill_action_bindings WHERE skill_id = ?').run(id);
    this.db.db.prepare('DELETE FROM enterprise_custom_skills WHERE id = ?').run(id);
    return existing;
  }

  public recordCustomSkillRun(id: string): void {
    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `UPDATE enterprise_custom_skills
         SET run_count = run_count + 1, last_run_at = ?
         WHERE id = ?`
      )
      .run(ts, id);
  }

  // =========================================================================
  // 2. Agent Governance & Approval Policy (Singleton Persisted in SQLite)
  // =========================================================================

  public getGovernancePolicy(): AgentGovernancePolicy {
    const row = this.db.db
      .prepare("SELECT * FROM agent_governance_policies WHERE id = 'default'")
      .get() as Record<string, unknown> | undefined;

    if (row) {
      return this.mapPolicyRow(row);
    }

    const ts = nowTimestamp();
    this.db.db
      .prepare(
        `INSERT OR IGNORE INTO agent_governance_policies (
          id, max_autonomous_rounds, max_skills_per_mission,
          require_human_approval_for_high_risk, require_human_approval_for_external_write,
          enforce_strict_evidence_grounding, enforce_seven_elements_gate,
          approval_amount_threshold_wan, disabled_skill_names_json, role_skill_allowlist_json,
          governance_notes, updated_by, updated_at
        ) VALUES ('default', 3, 5, 1, 1, 1, 1, 50, '[]', '{}', ?, 'system', ?)`
      )
      .run(
        '涉及重大合同付款、跨系统写入与整改立项的动作必须经过人工审批并严格执行七要素与证据溯源门禁。',
        ts
      );

    const fresh = this.db.db
      .prepare("SELECT * FROM agent_governance_policies WHERE id = 'default'")
      .get() as Record<string, unknown>;
    return this.mapPolicyRow(fresh);
  }

  public updateGovernancePolicy(
    patch: Partial<{
      maxAutonomousRounds: number;
      maxSkillsPerMission: number;
      requireHumanApprovalForHighRisk: boolean;
      requireHumanApprovalForExternalWrite: boolean;
      enforceStrictEvidenceGrounding: boolean;
      approvalAmountThresholdWan: number;
      disabledSkillNames: string[];
      roleSkillAllowlist: Record<string, string[]>;
      governanceNotes: string;
    }>,
    actorName: string
  ): AgentGovernancePolicy {
    const current = this.getGovernancePolicy();

    const maxAutonomousRounds =
      patch.maxAutonomousRounds !== undefined
        ? Math.min(5, Math.max(1, Math.round(Number(patch.maxAutonomousRounds))))
        : current.maxAutonomousRounds;
    if (!Number.isFinite(maxAutonomousRounds)) {
      throw Object.assign(new Error('最大自主规划轮次必须为 1~5 之间的整数'), { statusCode: 400 });
    }

    const maxSkillsPerMission =
      patch.maxSkillsPerMission !== undefined
        ? Math.min(8, Math.max(1, Math.round(Number(patch.maxSkillsPerMission))))
        : current.maxSkillsPerMission;
    if (!Number.isFinite(maxSkillsPerMission)) {
      throw Object.assign(new Error('单次任务最大调用技能数必须为 1~8 之间的整数'), { statusCode: 400 });
    }

    const approvalAmountThresholdWan =
      patch.approvalAmountThresholdWan !== undefined
        ? Math.max(0, Math.min(100000, Number(patch.approvalAmountThresholdWan)))
        : current.approvalAmountThresholdWan;
    if (!Number.isFinite(approvalAmountThresholdWan)) {
      throw Object.assign(new Error('高风险审批金额阈值必须为有效非负数字（万元）'), { statusCode: 400 });
    }

    const requireHumanApprovalForHighRisk =
      patch.requireHumanApprovalForHighRisk !== undefined
        ? Boolean(patch.requireHumanApprovalForHighRisk)
        : current.requireHumanApprovalForHighRisk;

    const requireHumanApprovalForExternalWrite =
      patch.requireHumanApprovalForExternalWrite !== undefined
        ? Boolean(patch.requireHumanApprovalForExternalWrite)
        : current.requireHumanApprovalForExternalWrite;

    const enforceStrictEvidenceGrounding =
      patch.enforceStrictEvidenceGrounding !== undefined
        ? Boolean(patch.enforceStrictEvidenceGrounding)
        : current.enforceStrictEvidenceGrounding;

    const disabledSkillNames =
      patch.disabledSkillNames !== undefined && Array.isArray(patch.disabledSkillNames)
        ? Array.from(
            new Set(
              patch.disabledSkillNames
                .map((s) => String(s).trim())
                .filter((s) => s.length > 0 && s.length <= 80)
            )
          )
        : current.disabledSkillNames;

    let roleSkillAllowlist = current.roleSkillAllowlist;
    if (patch.roleSkillAllowlist && typeof patch.roleSkillAllowlist === 'object') {
      const cleaned: Record<string, string[]> = {};
      for (const [roleCode, skillNames] of Object.entries(patch.roleSkillAllowlist)) {
        const cleanRole = String(roleCode).trim().toUpperCase();
        if (!/^[A-Z0-9_]{2,32}$/.test(cleanRole) || !Array.isArray(skillNames)) continue;
        cleaned[cleanRole] = Array.from(
          new Set(
            skillNames
              .map((s) => String(s).trim())
              .filter((s) => s.length > 0 && s.length <= 80)
          )
        );
      }
      roleSkillAllowlist = cleaned;
    }

    const governanceNotes =
      patch.governanceNotes !== undefined
        ? String(patch.governanceNotes).trim().slice(0, 1500)
        : current.governanceNotes;

    const ts = nowTimestamp();

    this.db.db
      .prepare(
        `UPDATE agent_governance_policies
         SET max_autonomous_rounds = ?,
             max_skills_per_mission = ?,
             require_human_approval_for_high_risk = ?,
             require_human_approval_for_external_write = ?,
             enforce_strict_evidence_grounding = ?,
             enforce_seven_elements_gate = 1,
             approval_amount_threshold_wan = ?,
             disabled_skill_names_json = ?,
             role_skill_allowlist_json = ?,
             governance_notes = ?,
             updated_by = ?,
             updated_at = ?
         WHERE id = 'default'`
      )
      .run(
        maxAutonomousRounds,
        maxSkillsPerMission,
        requireHumanApprovalForHighRisk ? 1 : 0,
        requireHumanApprovalForExternalWrite ? 1 : 0,
        enforceStrictEvidenceGrounding ? 1 : 0,
        approvalAmountThresholdWan,
        JSON.stringify(disabledSkillNames),
        JSON.stringify(roleSkillAllowlist),
        governanceNotes,
        actorName,
        ts
      );

    return this.getGovernancePolicy();
  }

  // =========================================================================
  // 3. Unified Platform Admin Readiness & Overview (Zero Fake Metrics)
  // =========================================================================

  public getPlatformOverview(builtinSkillCount: number): PlatformAdminOverview {
    const departments = this.db.getDepartments();
    const users = this.db.getUsers();
    const roles = this.db.getRoles();
    const sources = this.db.getSources();
    const workflows = this.db.getWorkflows();
    const knowledgeOverview = this.knowledge.getOverview({
      isEnterpriseScope: true,
      userDepartmentId: '',
    });
    const customSkills = this.listCustomSkills();
    const policy = this.getGovernancePolicy();
    const llmStatus = this.llm.getStatus();
    const dbDiag = this.db.getPersistenceDiagnostics({ runIntegrityCheck: false });

    const missionRows = this.db.db
      .prepare('SELECT status, proposed_actions_json FROM agent_goal_missions')
      .all() as Array<{ status: string; proposed_actions_json: string }>;

    let pendingApprovalActionCount = 0;
    for (const row of missionRows) {
      const actions = safeJsonParse<Array<{ status?: string }>>(row.proposed_actions_json, []);
      pendingApprovalActionCount += actions.filter((a) => a.status === '待批准').length;
    }

    const auditCountRow = this.db.db
      .prepare('SELECT COUNT(*) as cnt FROM audit_logs')
      .get() as { cnt: number } | undefined;

    const liveConnectors = sources.filter(
      (s) => Boolean(s.endpoint && /^https?:\/\//i.test(s.endpoint.trim())) && s.connectionStatus === '已连接' && Boolean(s.externalEnvReady)
    );
    const actionTemplates = this.connectorActions ? this.connectorActions.listActionTemplates() : [];
    const actionTemplateReadCount = actionTemplates.filter((t) => t.actionKind === 'read_query').length;
    const actionTemplateWriteCount = actionTemplates.filter((t) => t.actionKind === 'write_action').length;
    const actionTemplateEnvReadyCount = actionTemplates.filter((t) => t.envVarConfigured).length;
    const activeUsersCount = users.filter((u) => u.active).length;
    const customEnabledCount = customSkills.filter((s) => s.enabled).length;

    const onboardingChecklist: PlatformAdminOverview['onboardingChecklist'] = [
      {
        key: 'organization',
        title: '1. 组织架构、部门隔离与 RBAC 角色授权',
        status: departments.length > 0 && activeUsersCount > 0 && roles.length > 0 ? '已就绪' : '待配置',
        summary: `已配置 ${departments.length} 个部门、${activeUsersCount} 名在职成员与 ${roles.length} 套权限角色（支持按部门隔离数据与细粒度审批权限）。`,
        targetTab: 'organization',
      },
      {
        key: 'knowledge',
        title: '2. 企业知识库、业务档案卡与合规规则',
        status:
          knowledgeOverview.activeDocumentCount > 0 &&
          knowledgeOverview.activeRuleCount > 0 &&
          knowledgeOverview.profileCount > 0
            ? '已就绪'
            : knowledgeOverview.activeDocumentCount > 0 || knowledgeOverview.activeRuleCount > 0
            ? '部分配置'
            : '待配置',
        summary: `现行制度/资料 ${knowledgeOverview.activeDocumentCount} 份、业务档案卡 ${knowledgeOverview.profileCount} 张、启用审查规则 ${knowledgeOverview.activeRuleCount} 条、标准文书模板 ${knowledgeOverview.activeTemplateCount} 套。`,
        targetTab: 'knowledge',
      },
      {
        key: 'integrations',
        title: '3. 外部 ERP / OA 连接器与零代码查询/动作模板',
        status:
          liveConnectors.length > 0 || actionTemplateEnvReadyCount > 0
            ? '已就绪'
            : sources.length > 0 || actionTemplates.length > 0
            ? '部分配置'
            : '待配置',
        summary:
          liveConnectors.length > 0 || actionTemplateEnvReadyCount > 0
            ? `实时通道就绪 ${liveConnectors.length}/${sources.length} 个；已编排 ${actionTemplates.length} 个外部查询/动作模板（凭据就绪 ${actionTemplateEnvReadyCount} 个）。`
            : `已登记 ${sources.length} 个外部连接器与 ${actionTemplates.length} 个查询/动作模板，尚待配置服务端生产凭据（严格 Fail-Closed，绝不伪造外部数据）。`,
        targetTab: 'integrations',
      },
      {
        key: 'skills',
        title: '4. 企业自定义业务技能编排（技能工厂）',
        status: customEnabledCount > 0 ? '已就绪' : '部分配置',
        summary:
          customEnabledCount > 0
            ? `已启用 ${builtinSkillCount} 项底座内置技能 + ${customEnabledCount} 项企业自定义技能，可由目标驱动智能体自主发现并调用。`
            : `当前已就绪 ${builtinSkillCount} 项底座内置技能；可按本公司业务在技能工厂零代码编排专属核验/取数/起草技能。`,
        targetTab: 'skills',
      },
      {
        key: 'governance',
        title: '5. 智能体治理护栏、审批阈值与大模型连通性',
        status: llmStatus.configured && dbDiag.ok ? '已就绪' : '部分配置',
        summary: llmStatus.configured
          ? `大模型通道（${llmStatus.provider} / ${llmStatus.model}）已就绪；自主规划上限 ${policy.maxAutonomousRounds} 轮、高风险审批阈值 ${policy.approvalAmountThresholdWan} 万元、七要素与人工审批门禁生效中。`
          : `安全护栏与审批策略已落库生效（高风险阈值 ${policy.approvalAmountThresholdWan} 万元），但服务端尚未配置大模型密钥（需配置后方可启用智能规划与研判）。`,
        targetTab: 'governance',
      },
    ];

    return {
      checkedAt: nowTimestamp(),
      organization: {
        departmentCount: departments.length,
        activeUserCount: activeUsersCount,
        roleCount: roles.length,
        customRoleCount: roles.filter((r) => !r.isSystem).length,
      },
      connectors: {
        totalCount: sources.length,
        liveConfiguredCount: liveConnectors.length,
        pendingEnvCount: Math.max(0, sources.length - liveConnectors.length),
        workflowCount: workflows.length,
        actionTemplateTotalCount: actionTemplates.length,
        actionTemplateReadCount,
        actionTemplateWriteCount,
        actionTemplateEnvReadyCount,
      },
      knowledge: {
        activeDocumentCount: knowledgeOverview.activeDocumentCount,
        profileCount: knowledgeOverview.profileCount,
        activeRuleCount: knowledgeOverview.activeRuleCount,
        activeTemplateCount: knowledgeOverview.activeTemplateCount,
      },
      skills: {
        builtinCount: builtinSkillCount,
        customTotalCount: customSkills.length,
        customEnabledCount,
        disabledCount: policy.disabledSkillNames.length + customSkills.filter((s) => !s.enabled).length,
        totalCustomRuns: customSkills.reduce((sum, s) => sum + s.runCount, 0),
      },
      governance: {
        maxAutonomousRounds: policy.maxAutonomousRounds,
        maxSkillsPerMission: policy.maxSkillsPerMission,
        approvalAmountThresholdWan: policy.approvalAmountThresholdWan,
        requireHumanApprovalForHighRisk: policy.requireHumanApprovalForHighRisk,
        requireHumanApprovalForExternalWrite: policy.requireHumanApprovalForExternalWrite,
        enforceStrictEvidenceGrounding: policy.enforceStrictEvidenceGrounding,
        enforceSevenElementsGate: true,
        missionCount: missionRows.length,
        pendingApprovalActionCount,
      },
      runtimeHealth: {
        llmConfigured: llmStatus.configured,
        llmProvider: llmStatus.provider,
        llmModel: llmStatus.model,
        dbOk: dbDiag.ok,
        latestMigration: dbDiag.latestMigration,
        auditCount: Number(auditCountRow?.cnt || 0),
      },
      onboardingChecklist,
    };
  }

  private mapSkillRow(r: Record<string, unknown>): EnterpriseCustomSkill {
    const slug = String(r.slug || '');
    const id = String(r.id);
    return {
      id,
      slug,
      skillName: `custom.${slug}`,
      displayName: String(r.display_name || ''),
      category: (VALID_SKILL_CATEGORIES.includes(String(r.category) as EnterpriseCustomSkill['category'])
        ? String(r.category)
        : '企业自定义') as EnterpriseCustomSkill['category'],
      description: String(r.description || ''),
      executionMode: (VALID_SKILL_EXECUTION_MODES.includes(
        String(r.execution_mode) as CustomSkillExecutionMode
      )
        ? String(r.execution_mode)
        : 'knowledge_evidence_check') as CustomSkillExecutionMode,
      riskLevel: String(r.risk_level) === 'high' ? 'high' : 'standard',
      requiresHumanApproval: Number(r.requires_human_approval) === 1,
      enabled: Number(r.enabled) === 1,
      inputFields: safeJsonParse<CustomSkillInputField[]>(r.input_fields_json, []),
      boundBuckets: safeJsonParse<KnowledgeBucket[]>(r.bound_buckets_json, []),
      boundRuleScenarios: safeJsonParse<KnowledgeRuleScenario[]>(r.bound_rule_scenarios_json, []),
      boundProfileKinds: safeJsonParse<KnowledgeProfileKind[]>(r.bound_profile_kinds_json, []),
      boundTemplateId: r.bound_template_id ? String(r.bound_template_id) : null,
      boundActionTemplateIds: this.connectorActions
        ? this.connectorActions.getBoundActionTemplateIdsForSkill(id)
        : [],
      includeLedgerContext: Number(r.include_ledger_context) === 1,
      instructions: String(r.instructions || ''),
      outputRequirements: String(r.output_requirements || ''),
      allowedRoleCodes: safeJsonParse<string[]>(r.allowed_role_codes_json, []),
      departmentId: r.department_id ? String(r.department_id) : null,
      version: String(r.version || 'v1.0'),
      runCount: Number(r.run_count || 0),
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      dataOrigin: String(r.data_origin || 'live_business') as 'live_business' | 'seed_demo',
      createdBy: String(r.created_by || 'system'),
      createdAt: String(r.created_at || ''),
      updatedAt: String(r.updated_at || ''),
    };
  }

  private mapPolicyRow(r: Record<string, unknown>): AgentGovernancePolicy {
    return {
      id: String(r.id || 'default'),
      maxAutonomousRounds: Math.min(5, Math.max(1, Number(r.max_autonomous_rounds || 3))),
      maxSkillsPerMission: Math.min(8, Math.max(1, Number(r.max_skills_per_mission || 5))),
      requireHumanApprovalForHighRisk: Number(r.require_human_approval_for_high_risk ?? 1) === 1,
      requireHumanApprovalForExternalWrite: Number(r.require_human_approval_for_external_write ?? 1) === 1,
      enforceStrictEvidenceGrounding: Number(r.enforce_strict_evidence_grounding ?? 1) === 1,
      enforceSevenElementsGate: true,
      approvalAmountThresholdWan: Number(r.approval_amount_threshold_wan ?? 50),
      disabledSkillNames: safeJsonParse<string[]>(r.disabled_skill_names_json, []),
      roleSkillAllowlist: safeJsonParse<Record<string, string[]>>(r.role_skill_allowlist_json, {}),
      governanceNotes: String(r.governance_notes || ''),
      updatedBy: String(r.updated_by || 'system'),
      updatedAt: String(r.updated_at || ''),
    };
  }
}
