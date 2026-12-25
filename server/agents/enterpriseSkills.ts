import {
  ConfidentialityLevel, ConnectorActionTestResult, EnterpriseCustomSkill, EnterpriseSkillInfo, KnowledgeRuleScenario,
} from '../../src/types/domain';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { DocStudioService } from '../docstudio/docStudioService';
import { KnowledgeHubService, VALID_RULE_SCENARIOS } from '../knowledge/knowledgeService';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { ConnectorActionService } from '../platform/connectorActionService';
import { PlatformAdminService } from '../platform/platformAdminService';
import { CONFIDENTIALITY_RANK, PermissionAction, SecurityService } from '../security/auditAndRbac';
import type { EnterpriseOntologyService } from '../aibase/enterpriseOntologyService';
import type { McpBridgeService } from '../aibase/mcpBridgeService';
import type { OntologyFederatedValidationResult, OntologyTraversalResult } from '../../src/types/domain';
import type { AuthContext } from '../security/auditAndRbac';
import { SandboxedToolExecutor } from './toolExecutor';

export interface EnterpriseSkillScope {
  isEnterpriseScope: boolean;
  userDepartmentId: string;
  actorId: string;
  actorName: string;
  roleCode?: string;
  maxConfidentialityLevel?: ConfidentialityLevel;
  readableDepartmentIds?: string[];
  isExternalContractor?: boolean;
  agentId?: string;
  agentName?: string;
  authContext?: AuthContext;
}
export interface EnterpriseSkillResult {
  status: 'succeeded' | 'failed'; summary: string; evidenceCount: number; evidenceRefs: string[]; data: Record<string, unknown>;
}

export const ENTERPRISE_SKILLS_CATALOG: EnterpriseSkillInfo[] = [
  { name: 'enterprise.cross_system_reconcile', displayName: '跨系统采购与项目异常对账', category: '跨系统核对', description: '跨项目台账、任务进度、合规审查报告、外部来源信号与风险预警进行关联排查，识别进度延期、合同踩红线、审批未落地等跨系统断层，并如实报告外部 ERP/OA 连接器实时连通边界。', riskLevel: 'standard', requiresHumanApproval: false, source: 'builtin' },
  { name: 'knowledge.search_and_resolve', displayName: '企业知识库与别名档案核验', category: '知识与档案', description: '对客户/供应商/项目口头简称执行别名映射并拉取历史踩坑提醒，同时跨桶检索现行有效制度、公司家底业绩与启用审查规则（默认彻底屏蔽已废止文档）。', riskLevel: 'standard', requiresHumanApproval: false, source: 'builtin' },
  { name: 'doc.compliance_review', displayName: '合同与标书红线合规审查', category: '合规与文书', description: '调用企业已启用自然语言审查规则与现行制度，对指定合同/标书正文执行逐条红线审查并返回标准改写建议。', riskLevel: 'standard', requiresHumanApproval: false, source: 'builtin' },
  { name: 'doc.zero_hallucination_draft', displayName: '零幻觉台账直填文书起草', category: '合规与文书', description: '按企业标准文书模板直填真实公司资质、业绩与客户档案，生成零幻觉文书底稿并持久化入库。', riskLevel: 'standard', requiresHumanApproval: false, source: 'builtin' },
  { name: 'action.propose_rectification', displayName: '高风险整改与催办动作提案', category: '受控动作', description: '将发现的风险整理为待人工批准的执行动作（建整改待办或发送外部预警），严格遵守人工审批与七要素门禁，绝不擅自落单或外发。', riskLevel: 'high', requiresHumanApproval: true, source: 'builtin' },
];

const failResult = (summary: string, data: Record<string, unknown>): EnterpriseSkillResult => ({
  status: 'failed', summary, evidenceCount: 0, evidenceRefs: [], data,
});

export type SkillExecutionTraceHook = (trace: {
  skillName: string;
  skillVersion: string;
  channel: string;
  actorId: string;
  actorName: string;
  roleCode: string;
  input: Record<string, unknown>;
  status: 'succeeded' | 'failed';
  summary: string;
  evidenceCount: number;
  durationMs: number;
}) => void;

export class EnterpriseSkillRegistry {
  private mcpBridge?: McpBridgeService;
  private enterpriseOntology?: EnterpriseOntologyService;
  private traceHook?: SkillExecutionTraceHook;

  constructor(
    private readonly db: HAFlowDatabase,
    private readonly knowledge: KnowledgeHubService,
    private readonly docStudio: DocStudioService,
    private readonly connectorManager?: ConnectorManager,
    private readonly platformAdmin?: PlatformAdminService,
    private readonly llm?: EnterpriseLLMClient,
    private readonly connectorActions?: ConnectorActionService,
    private readonly security?: SecurityService
  ) {}

  public attachMcpBridge(mcpBridge: McpBridgeService) {
    this.mcpBridge = mcpBridge;
  }

  public attachOntologyService(ontology: EnterpriseOntologyService) {
    this.enterpriseOntology = ontology;
  }

  public setTraceRecorder(hook: SkillExecutionTraceHook | undefined) {
    this.traceHook = hook;
  }

  public evaluateSkillPolicy(skill: EnterpriseSkillInfo, roleCode?: string): { allowed: boolean; reason?: string; ruleCode?: 'global_kill_switch' | 'skill_disabled' | 'skill_role_scope' | 'governance_role_allowlist' } {
    if (!this.platformAdmin) return { allowed: true };
    const policy = this.platformAdmin.getGovernancePolicy();
    if (policy.disabledSkillNames.includes(skill.name)) {
      return { allowed: false, ruleCode: 'global_kill_switch', reason: `技能「${skill.displayName}」已被 AI 治理全局急停开关熔断停用` };
    }
    if (skill.enabled === false) {
      return { allowed: false, ruleCode: 'skill_disabled', reason: `自定义技能「${skill.displayName}」当前处于停用状态` };
    }
    const cleanRole = (roleCode || '').trim().toUpperCase();
    if (cleanRole && cleanRole !== 'EXECUTIVE') {
      if (skill.allowedRoleCodes?.length && !skill.allowedRoleCodes.includes(cleanRole)) {
        return { allowed: false, ruleCode: 'skill_role_scope', reason: `技能本身仅向角色（${skill.allowedRoleCodes.join('、')}）开放，当前角色（${cleanRole}）无权调用「${skill.displayName}」` };
      }
      const roleAllowlist = policy.roleSkillAllowlist[cleanRole];
      if (roleAllowlist?.length && !roleAllowlist.includes(skill.name)) {
        return { allowed: false, ruleCode: 'governance_role_allowlist', reason: `AI 治理角色白名单未向角色（${cleanRole}）开放技能「${skill.displayName}」` };
      }
    }
    return { allowed: true };
  }

  private isSkillAllowedByPolicy(skill: EnterpriseSkillInfo, roleCode?: string): { allowed: boolean; reason?: string } {
    return this.evaluateSkillPolicy(skill, roleCode);
  }

  public listSkills(options?: { roleCode?: string; departmentId?: string; isEnterpriseScope?: boolean; includeDisabled?: boolean }): EnterpriseSkillInfo[] {
    const disabledSet = new Set<string>(this.platformAdmin?.getGovernancePolicy().disabledSkillNames || []);
    const builtins: EnterpriseSkillInfo[] = ENTERPRISE_SKILLS_CATALOG.map((s) => ({ ...s, source: 'builtin', enabled: !disabledSet.has(s.name) }));
    const customs: EnterpriseSkillInfo[] = this.platformAdmin
      ? this.platformAdmin.listCustomSkills({ enabledOnly: !options?.includeDisabled, departmentId: options?.departmentId, isEnterpriseScope: options?.isEnterpriseScope }).map((c) => ({
          name: c.skillName, displayName: c.displayName, category: c.category, description: c.description,
          riskLevel: c.riskLevel, requiresHumanApproval: c.requiresHumanApproval, source: 'custom' as const,
          customSkillId: c.id, enabled: c.enabled && !disabledSet.has(c.skillName), executionMode: c.executionMode,
          allowedRoleCodes: c.allowedRoleCodes, inputFields: c.inputFields, runCount: c.runCount, version: c.version,
        }))
      : [];
    const combined = [...builtins, ...customs];
    return options?.includeDisabled ? combined : combined.filter((skill) => this.isSkillAllowedByPolicy(skill, options?.roleCode).allowed);
  }

  public getSkillMeta(name: string, options?: { roleCode?: string; includeDisabled?: boolean }): EnterpriseSkillInfo | undefined {
    return this.listSkills({ roleCode: options?.roleCode, includeDisabled: options?.includeDisabled, isEnterpriseScope: true }).find((s) => s.name === name);
  }

  public registerOntoToolExecutor(toolExecutor: SandboxedToolExecutor) {
    const specs: Array<{ name: string; displayName: string; description: string; riskLevel: 'standard' | 'high'; requiredPermissions: PermissionAction[]; defaultTimeoutMs: number; mapInput?: (wiTitle: string, input: Record<string, unknown>) => Record<string, unknown> }> = [
      { name: 'knowledge.search_and_resolve', displayName: '企业知识库与别名档案核验', description: '跨桶检索现行有效制度/业绩并执行客户供应商简称别名识别', riskLevel: 'standard', requiredPermissions: ['workitem:read'], defaultTimeoutMs: 10_000, mapInput: (t, i) => ({ query: String(i.query || t || '').trim(), bucket: typeof i.bucket === 'string' ? i.bucket : undefined }) },
      { name: 'enterprise.cross_system_reconcile', displayName: '跨系统采购与项目异常对账', description: '关联项目、任务延期、合规审查红线与外部来源信号，输出跨系统异常清单与连接器边界', riskLevel: 'standard', requiredPermissions: ['workitem:read'], defaultTimeoutMs: 12_000, mapInput: (t, i) => ({ keyword: String(i.keyword || t || '').trim(), includeOverdue: true, includeReviews: true }) },
      { name: 'doc.compliance_review', displayName: '合同与标书红线合规审查', description: '调用企业审查规则与现行制度对指定合同/标书正文执行合规检查', riskLevel: 'standard', requiredPermissions: ['workitem:write'], defaultTimeoutMs: 30_000 },
      { name: 'doc.zero_hallucination_draft', displayName: '零幻觉台账直填文书起草', description: '使用企业标准模板与真实档案直填生成零幻觉文书底稿', riskLevel: 'standard', requiredPermissions: ['workitem:write'], defaultTimeoutMs: 15_000 },
      { name: 'action.propose_rectification', displayName: '高风险整改与催办动作提案', description: '产出待人工审批的整改任务或外部预警提案，绝不绕过人工审批与七要素门禁', riskLevel: 'high', requiredPermissions: ['workitem:write'], defaultTimeoutMs: 8_000 },
    ];
    for (const s of specs) {
      toolExecutor.registerAdapter({
        name: s.name, displayName: s.displayName, description: s.description, riskLevel: s.riskLevel,
        requiredPermissions: s.requiredPermissions, requiresExternalConnector: false, defaultTimeoutMs: s.defaultTimeoutMs,
        execute: async ({ workItem, input, actorId, actorName, actorAuth }) => {
          const effective = actorAuth && this.security ? this.security.resolveEffectiveDataAccess(actorAuth) : undefined;
          const res = await this.executeSkill(s.name, s.mapInput ? s.mapInput(workItem.title, input) : input, {
            isEnterpriseScope: Boolean(effective?.isEnterprise),
            userDepartmentId: actorAuth?.user.departmentId || workItem.departmentId,
            actorId: actorAuth?.user.id || actorId,
            actorName: actorAuth?.user.name || actorName,
            roleCode: actorAuth?.role.code || 'MEMBER',
            maxConfidentialityLevel: effective?.maxConfidentialityLevel || 'public',
            readableDepartmentIds: effective ? Array.from(effective.readDeptIds) : [workItem.departmentId],
            isExternalContractor: actorAuth?.user.employmentType === 'external',
            authContext: actorAuth,
          });
          if (res.status === 'failed' && (res.data?.error === 'SKILL_DISABLED_OR_FORBIDDEN' || res.data?.error === 'SKILL_NOT_WHITELISTED')) {
            return {
              status: 'failed',
              summary: res.summary,
              output: res.data,
              errorCode: String(res.data.error),
              errorMessage: res.summary,
              executorStatus: 'blocked_policy',
            };
          }
          return { status: res.status, summary: res.summary, output: res.data };
        },
      });
    }
  }

  public getConnectorBoundaryStatus(): { liveConnectors: string[]; unconfiguredConnectors: string[]; boundaryNote: string } {
    const liveConnectors: string[] = [];
    const unconfiguredConnectors: string[] = [];
    for (const s of this.db.getSources()) {
      const hasEndpoint = Boolean(s.endpoint && /^https?:\/\//i.test(s.endpoint.trim()));
      (hasEndpoint && s.connectionStatus === '已连接' && Boolean(s.externalEnvReady) ? liveConnectors : unconfiguredConnectors).push(s.name);
    }
    const boundaryNote = liveConnectors.length > 0
      ? `已接入实时外部通道：${liveConnectors.join('、')}；其余系统（${unconfiguredConnectors.slice(0, 4).join('、') || '无'}）尚未配置生产凭据，以本系统已同步台账为准。`
      : '说明：本次排查已覆盖系统内全部授权项目、任务、来源信号、合规审查与企业知识库现行台账；外部 ERP/OA/企微实时连接器尚未配置生产凭据，涉及外部单据以已同步台账为准（外部环境待验证）。';
    return { liveConnectors, unconfiguredConnectors, boundaryNote };
  }

  public async executeSkill(
    skillName: string,
    input: Record<string, unknown>,
    scope: EnterpriseSkillScope,
    options?: { bypassDisabledCheck?: boolean; channel?: string; skipTrace?: boolean }
  ): Promise<EnterpriseSkillResult> {
    const started = Date.now();
    const result = await this.executeSkillInner(skillName, input, scope, options);
    if (this.traceHook && !options?.skipTrace) {
      try {
        const meta = this.getSkillMeta(skillName, { includeDisabled: true });
        this.traceHook({
          skillName,
          skillVersion: meta?.version || (meta?.source === 'builtin' ? 'builtin' : 'v1.0'),
          channel: options?.channel || 'runtime',
          actorId: scope.actorId || 'system',
          actorName: scope.actorName || 'system',
          roleCode: scope.roleCode || 'MEMBER',
          input: input && typeof input === 'object' ? input : {},
          status: result.status,
          summary: result.summary,
          evidenceCount: result.evidenceCount,
          durationMs: Math.max(1, Date.now() - started),
        });
      } catch {
        // Trace persistence must never break skill execution
      }
    }
    return result;
  }

  private async executeSkillInner(skillName: string, input: Record<string, unknown>, scope: EnterpriseSkillScope, options?: { bypassDisabledCheck?: boolean }): Promise<EnterpriseSkillResult> {
    const effectiveMaxConf: ConfidentialityLevel = scope.maxConfidentialityLevel || 'public';
    const deptScope = {
      isEnterpriseScope: scope.isEnterpriseScope,
      userDepartmentId: scope.userDepartmentId,
      readableDepartmentIds: scope.readableDepartmentIds,
      maxConfidentialityLevel: effectiveMaxConf,
      isExternalContractor: scope.isExternalContractor,
    };
    const canSeeDept = (deptId?: string | null) =>
      !deptId || scope.isEnterpriseScope || deptId === scope.userDepartmentId || Boolean(scope.readableDepartmentIds?.includes(deptId));
    const canSeeConf = (level?: ConfidentialityLevel) =>
      CONFIDENTIALITY_RANK[level || 'public'] <= CONFIDENTIALITY_RANK[effectiveMaxConf];
    const meta = this.getSkillMeta(skillName, { includeDisabled: true });
    if (!meta) {
      this.security?.recordAudit({
        actorType: 'agent',
        actorId: scope.actorId || 'agent',
        actorName: scope.actorName || '智能体',
        category: 'Agent执行',
        entityType: 'System',
        entityId: skillName,
        action: 'AI治理策略拦截技能调用',
        result: '拒绝',
        detail: `拒绝执行未在白名单注册的技能：${skillName}（角色：${scope.roleCode || '未知'}）`,
      });
      return failResult(`拒绝执行未在白名单注册的技能：${skillName}`, { error: 'SKILL_NOT_WHITELISTED', skillName });
    }

    if (!options?.bypassDisabledCheck) {
      const policyCheck = this.evaluateSkillPolicy(meta, scope.roleCode);
      if (!policyCheck.allowed) {
        const reason = policyCheck.reason || `技能「${meta.displayName}」当前已被停用或未向该角色开放`;
        this.security?.recordAudit({
          actorType: 'agent',
          actorId: scope.actorId || 'agent',
          actorName: scope.actorName || '智能体',
          category: 'Agent执行',
          entityType: 'System',
          entityId: skillName,
          action: 'AI治理策略拦截技能调用',
          result: '拒绝',
          detail: `${reason}（触发规则：${policyCheck.ruleCode || 'policy'}，角色：${scope.roleCode || '未知'}）`,
        });
        return failResult(reason, { error: 'SKILL_DISABLED_OR_FORBIDDEN', ruleCode: policyCheck.ruleCode, skillName });
      }
    }

    if (skillName.startsWith('custom.') && this.platformAdmin) {
      const customSkill = this.platformAdmin.getCustomSkillByName(skillName);
      if (!customSkill) return failResult(`未找到自定义企业技能：${skillName}`, { error: 'CUSTOM_SKILL_NOT_FOUND', skillName });
      if (!scope.isEnterpriseScope && customSkill.departmentId && customSkill.departmentId !== scope.userDepartmentId) {
        const reason = `数据隔离拦截：当前账号无权执行归属其他部门的自定义技能「${customSkill.displayName}」`;
        this.security?.recordAudit({
          actorType: 'agent',
          actorId: scope.actorId || 'agent',
          actorName: scope.actorName || '智能体',
          category: 'Agent执行',
          entityType: 'System',
          entityId: skillName,
          action: 'AI治理策略拦截技能调用',
          result: '拒绝',
          detail: reason,
        });
        return failResult(reason, { error: 'SKILL_DEPARTMENT_FORBIDDEN', skillName });
      }
      return this.executeCustomSkill(customSkill, input, scope);
    }

    switch (skillName) {
      case 'enterprise.cross_system_reconcile': {
        const keyword = String(input.keyword || '').trim().toLowerCase();
        const today = new Date().toISOString().slice(0, 10);
        const deptUserIds = new Set(this.db.getUsers().filter((u) => canSeeDept(u.departmentId)).map((u) => u.id));
        const allProjects = this.db.getProjects().filter((p) => canSeeDept(p.departmentId) && canSeeConf(p.confidentialityLevel));
        const allWorkItems = this.db.getWorkItems().filter((w) => canSeeDept(w.departmentId) && canSeeConf(w.confidentialityLevel));
        const allSignals = this.db.getSignals().filter((s) => scope.isEnterpriseScope || s.relatedUserIds.length === 0 || s.relatedUserIds.some((uid) => deptUserIds.has(uid)));
        const allRisks = this.db.getRiskAlerts().filter((r) => scope.isEnterpriseScope || allWorkItems.some((w) => w.id === r.workItemId));
        const allReviews = this.docStudio.listReviews(deptScope);
        const matchKw = (text: string) => !keyword || keyword.split(/[\s,，、/]+/).filter(Boolean).some((t) => text.toLowerCase().includes(t));

        const matchedProjects = allProjects.filter((p) => matchKw(`${p.name} ${p.objective} ${p.status}`));
        const targetProjects = matchedProjects.length ? matchedProjects : allProjects.slice(0, 8);
        const matchedWorkItems = allWorkItems.filter((w) => matchKw(`${w.title} ${w.objective} ${w.description} ${w.status}`));
        const targetWorkItems = matchedWorkItems.length ? matchedWorkItems : allWorkItems.slice(0, 15);
        const overdueOrBlocked = targetWorkItems.filter((w) => w.status === '阻塞' || (w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消'));
        const stalledSignals = allSignals.filter((s) => (s.status === '待 AI 处理' || s.status === '待人工确认') && matchKw(`${s.title} ${s.summary} ${s.sourceSystem}`));
        const highRiskReviews = allReviews.filter((r) => r.riskLevel === '高风险' || r.findings.some((f) => f.severity === '红线必拦' && f.disposition === '待处理'));
        const openRisks = allRisks.filter((r) => r.status !== '已缓解');
        const evidenceRefs = [
          ...highRiskReviews.slice(0, 3).map((r) => `合规审查《${r.title}》(${r.riskLevel})`),
          ...overdueOrBlocked.slice(0, 4).map((w) => `异常任务《${w.title}》(${w.status})`),
          ...stalledSignals.slice(0, 3).map((s) => `待处理来源信号《${s.title}》(${s.sourceSystem})`),
        ];
        return {
          status: 'succeeded',
          summary: `跨系统对账完成（OBO 有效密级上限：${effectiveMaxConf}）：扫描 ${targetProjects.length} 个项目、${targetWorkItems.length} 项任务、${allReviews.length} 份合规审查与 ${allSignals.length} 条外部信号；识别出 ${highRiskReviews.length} 份高风险/红线合同、${overdueOrBlocked.length} 项延期或阻塞任务、${stalledSignals.length} 条未落地外部信号、${openRisks.length} 条未缓解风险预警。`,
          evidenceCount: highRiskReviews.length + overdueOrBlocked.length + stalledSignals.length + openRisks.length,
          evidenceRefs: evidenceRefs.length ? evidenceRefs : ['全量台账对账快照'],
          data: {
            oboBoundary: { effectiveMaxConfidentiality: effectiveMaxConf, agentId: scope.agentId || 'agt-master', isExternalContractor: Boolean(scope.isExternalContractor) },
            projects: targetProjects.slice(0, 8).map((p) => ({ id: p.id, name: p.name, status: p.status, endDate: p.endDate })),
            overdueOrBlockedWorkItems: overdueOrBlocked.slice(0, 10).map((w) => ({ id: w.id, title: w.title, status: w.status, priority: w.priority, dueDate: w.dueDate, projectId: w.projectId })),
            highRiskComplianceReviews: highRiskReviews.slice(0, 6).map((r) => ({
              id: r.id, title: r.title, scenario: r.scenario, riskLevel: r.riskLevel, summary: r.summary, matchedProfiles: r.matchedProfiles,
              pendingRedlines: r.findings.filter((f) => f.disposition === '待处理').map((f) => ({ severity: f.severity, ruleTitle: f.ruleTitle, quote: f.quote, riskAnalysis: f.riskAnalysis, suggestedRewrite: f.suggestedRewrite })),
            })),
            stalledSignals: stalledSignals.slice(0, 6).map((s) => ({ id: s.id, sourceSystem: s.sourceSystem, title: s.title, status: s.status, summary: s.summary.slice(0, 180) })),
            openRiskAlerts: openRisks.slice(0, 6).map((r) => ({ id: r.id, title: r.title, severity: r.severity, reason: r.reason })),
            connectorBoundary: this.getConnectorBoundaryStatus(),
          },
        };
      }

      case 'knowledge.search_and_resolve': {
        const query = String(input.query || '').trim();
        if (!query) return failResult('缺少检索关键词', { error: 'query is required' });
        const searchRes = this.knowledge.searchKnowledge({ query, scope: deptScope, includeObsolete: false });
        const aliasRes = this.knowledge.resolveAlias(query, deptScope);
        const evidenceRefs = [
          ...aliasRes.matches.slice(0, 3).map((m) => `业务档案「${m.profile.name}」`),
          ...searchRes.hits.slice(0, 4).map((h) => `${h.bucketOrCategory}《${h.title}》`),
        ];
        return {
          status: 'succeeded',
          summary: `知识库核验「${query}」：别名识别命中 ${aliasRes.matches.length} 张业务档案卡，跨桶检索命中 ${searchRes.hits.length} 条现行有效制度/规则片段（已自动排除所有废止版本）。`,
          evidenceCount: aliasRes.matches.length + searchRes.hits.length,
          evidenceRefs: evidenceRefs.length ? evidenceRefs : ['企业现行知识库检索'],
          data: {
            query, expandedAliases: searchRes.expandedAliases,
            matchedProfiles: aliasRes.matches.slice(0, 5).map((m) => ({ id: m.profile.id, kind: m.profile.kind, name: m.profile.name, matchedAlias: m.matchedAlias, summary: m.profile.summary, attributes: m.profile.attributes, pitfalls: m.profile.pitfalls })),
            hits: searchRes.hits.slice(0, 8),
          },
        };
      }

      case 'doc.compliance_review': {
        const sourceText = String(input.sourceText || '').trim();
        const rawScenario = String(input.scenario || '采购合同').trim() as KnowledgeRuleScenario;
        const scenario = VALID_RULE_SCENARIOS.includes(rawScenario) ? rawScenario : '采购合同';
        if (sourceText.length < 20) return failResult('缺少至少 20 字的合同或标书正文，无法执行合规审查', { error: 'sourceText too short' });
        const review = await this.docStudio.runComplianceReview({
          title: String(input.title || `${scenario}专项合规审查`).trim(), scenario,
          fileName: String(input.fileName || 'agent-inline-review.txt'), sourceText, scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId, createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `已完成《${review.title}》合规审查：综合评级「${review.riskLevel}」，检出 ${review.findings.length} 项风险点。`,
          evidenceCount: review.findings.length + review.matchedProfiles.length,
          evidenceRefs: [`合规审查报告《${review.title}》(${review.riskLevel})`],
          data: { reviewId: review.id, riskLevel: review.riskLevel, summary: review.summary, matchedProfiles: review.matchedProfiles, findings: review.findings },
        };
      }

      case 'doc.zero_hallucination_draft': {
        const templateId = String(input.templateId || this.knowledge.listTemplates(deptScope, { includeObsolete: false })[0]?.id || '').trim();
        if (!templateId) return failResult('知识库中暂无现行有效的标准文书模板', { error: 'no active template' });
        const draft = await this.docStudio.generateDraft({
          templateId, projectTitle: String(input.projectTitle || '专项文书底稿').trim(),
          targetProfileId: typeof input.targetProfileId === 'string' ? input.targetProfileId : undefined,
          requirementsText: typeof input.requirementsText === 'string' ? input.requirementsText : undefined,
          mode: 'zero_hallucination_only', scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId, createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `已基于《${draft.templateName}》生成零幻觉直填文书底稿《${draft.title}》。`,
          evidenceCount: draft.slots.length, evidenceRefs: [`文书底稿《${draft.title}》`],
          data: { draftId: draft.id, title: draft.title, docType: draft.docType, slotCount: draft.slots.length },
        };
      }

      case 'action.propose_rectification': {
        const title = String(input.title || '整改处理建议动作').trim();
        const detail = String(input.detail || '等待人工审核确认后执行').trim();
        return {
          status: 'succeeded',
          summary: `已登记高风险待批动作提案「${title}」（严格等待人工批准后方可执行）。`,
          evidenceCount: 1, evidenceRefs: [`待批动作提案：${title}`],
          data: { proposed: true, requiresHumanApproval: true, title, detail, actionType: input.actionType === 'send_external_reminder' ? 'send_external_reminder' : 'create_workitem_todo' },
        };
      }

      default:
        return failResult(`拒绝执行未在白名单注册的技能：${skillName}`, { error: 'SKILL_NOT_WHITELISTED', skillName });
    }
  }

  private async executeCustomSkill(skill: EnterpriseCustomSkill, input: Record<string, unknown>, scope: EnterpriseSkillScope): Promise<EnterpriseSkillResult> {
    const effectiveMaxConf: ConfidentialityLevel = scope.maxConfidentialityLevel || 'public';
    const deptScope = {
      isEnterpriseScope: scope.isEnterpriseScope,
      userDepartmentId: scope.userDepartmentId,
      readableDepartmentIds: scope.readableDepartmentIds,
      maxConfidentialityLevel: effectiveMaxConf,
      isExternalContractor: scope.isExternalContractor,
    };
    const missingInputs = skill.inputFields.filter((f) => f.required && (input[f.key] === undefined || input[f.key] === null || String(input[f.key]).trim().length === 0));
    if (missingInputs.length > 0 && Object.keys(input).length === 0) {
      return failResult(`自定义技能「${skill.displayName}」缺少必填输入参数：${missingInputs.map((f) => f.label).join('、')}`, {
        error: 'MISSING_REQUIRED_INPUTS', missingFields: missingInputs.map((f) => ({ key: f.key, label: f.label })),
      });
    }

    const combinedQuery = Object.values(input).map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '')).filter(Boolean).join(' ').trim();
    const aliasMatches = combinedQuery
      ? this.knowledge.resolveAlias(combinedQuery, deptScope).matches.filter((m) => !skill.boundProfileKinds.length || skill.boundProfileKinds.includes(m.profile.kind))
      : this.knowledge.listProfiles(deptScope, { includeInactive: false }).filter((p) => !skill.boundProfileKinds.length || skill.boundProfileKinds.includes(p.kind)).slice(0, 6).map((profile) => ({ profile, matchedAlias: profile.name }));
    const allRules = this.knowledge.listRules(deptScope, { includeInactive: false }).filter((r) => r.status === '已启用' && (!skill.boundRuleScenarios.length || skill.boundRuleScenarios.includes(r.scenario)));
    const searchHits = combinedQuery
      ? this.knowledge.searchKnowledge({ query: combinedQuery.slice(0, 300), scope: deptScope, includeObsolete: false }).hits.filter((h) => !skill.boundBuckets.length || h.kind !== 'document_chunk' || skill.boundBuckets.includes(h.bucketOrCategory as EnterpriseCustomSkill['boundBuckets'][number]))
      : this.knowledge.listDocuments(deptScope, { includeObsolete: false }).filter((d) => !skill.boundBuckets.length || skill.boundBuckets.includes(d.bucket)).slice(0, 6).map((d) => ({
          kind: 'document_chunk' as const, id: d.id, title: d.title, bucketOrCategory: d.bucket, status: d.status, version: d.version,
          snippet: d.chunks[0]?.content.slice(0, 240) || d.rawContent.slice(0, 240), matchedTerms: [], score: 1,
        }));

    let ledgerSnapshot: Record<string, unknown> | undefined;
    if (skill.includeLedgerContext) {
      const today = new Date().toISOString().slice(0, 10);
      const projects = this.db.getProjects().filter((p) => scope.isEnterpriseScope || p.departmentId === scope.userDepartmentId).slice(0, 6);
      const abnormal = this.db.getWorkItems().filter((w) => (scope.isEnterpriseScope || w.departmentId === scope.userDepartmentId) && (w.status === '阻塞' || (w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消'))).slice(0, 8);
      ledgerSnapshot = {
        activeProjects: projects.map((p) => ({ id: p.id, name: p.name, status: p.status, endDate: p.endDate })),
        abnormalWorkItems: abnormal.map((w) => ({ id: w.id, title: w.title, status: w.status, priority: w.priority, dueDate: w.dueDate })),
      };
    }

    const externalActionResults: ConnectorActionTestResult[] = [];
    if (this.connectorActions && skill.boundActionTemplateIds?.length) {
      for (const actionId of skill.boundActionTemplateIds.slice(0, 4)) {
        try {
          externalActionResults.push(await this.connectorActions.executeActionTemplate(actionId, input, { allowWriteExecution: false }));
        } catch (err) {
          externalActionResults.push({
            actionTemplateId: actionId, slug: actionId, displayName: actionId, actionKind: 'read_query',
            delivered: false, mode: 'error', latencyMs: 1, resolvedUrl: '', extractedFields: {}, rawPreview: '',
            message: err instanceof Error ? err.message : '连接器动作模板执行失败',
          });
        }
      }
    }

    const mcpToolResults: Array<{
      toolId: string;
      toolName: string;
      executed: boolean;
      externalEnvRequired?: boolean;
      requiresHumanConfirmation?: boolean;
      message: string;
      data?: unknown;
    }> = [];
    if (this.mcpBridge && skill.boundMcpToolIds?.length) {
      for (const mcpId of skill.boundMcpToolIds.slice(0, 4)) {
        const mcpTool = this.mcpBridge.getToolById(mcpId) || this.mcpBridge.getToolByName(mcpId, true);
        if (!mcpTool) {
          mcpToolResults.push({ toolId: mcpId, toolName: mcpId, executed: false, message: `未找到绑定的 MCP 工具：${mcpId}` });
          continue;
        }
        if (mcpTool.accessMode === 'write') {
          mcpToolResults.push({
            toolId: mcpTool.id, toolName: mcpTool.name, executed: false, requiresHumanConfirmation: true,
            message: `安全拦截：自定义技能只允许自动调用只读 MCP 工具，写工具「${mcpTool.name}」必须走人工审批。`,
          });
          continue;
        }
        if (!scope.authContext) {
          mcpToolResults.push({
            toolId: mcpTool.id, toolName: mcpTool.name, executed: false,
            message: `调用绑定 MCP 工具「${mcpTool.name}」需要经过验证的调用者身份（AuthContext），已按 Fail-Closed 跳过。`,
          });
          continue;
        }
        try {
          const mcpOut = await this.mcpBridge.invokeTool(mcpTool.name, input, scope.authContext, { skipBusCheck: true });
          mcpToolResults.push({
            toolId: mcpTool.id,
            toolName: mcpTool.name,
            executed: mcpOut.executed,
            externalEnvRequired: mcpOut.externalEnvRequired,
            requiresHumanConfirmation: mcpOut.requiresHumanConfirmation,
            message: mcpOut.message,
            data: mcpOut.data,
          });
        } catch (err) {
          mcpToolResults.push({
            toolId: mcpTool.id,
            toolName: mcpTool.name,
            executed: false,
            message: err instanceof Error ? err.message : '绑定 MCP 工具调用失败',
          });
        }
      }
    }

    // Auto-inject confidentiality-filtered Enterprise Ontology context into custom skills
    let ontologyFocusObjects: string[] = [];
    let ontologyContext = '';
    let ontologyTraversal: OntologyTraversalResult | undefined;
    let ontologyValidation: OntologyFederatedValidationResult | undefined;
    if (this.enterpriseOntology) {
      const explicitKeys = Array.isArray(input.ontologyObjectKeys)
        ? input.ontologyObjectKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
        : typeof input.objectKey === 'string' && input.objectKey.trim()
          ? [input.objectKey.trim().toLowerCase()]
          : [];
      const skillText = [
        skill.skillName,
        skill.displayName,
        skill.description,
        skill.instructions,
        ...skill.inputFields.map((f) => `${f.key} ${f.label}`),
        combinedQuery,
      ].join(' ');
      ontologyFocusObjects = explicitKeys.length > 0
        ? explicitKeys.slice(0, 5)
        : this.enterpriseOntology.inferFocusObjectKeys(skillText, scope.authContext);
      if (ontologyFocusObjects.length > 0) {
        ontologyContext = this.enterpriseOntology.buildPromptContext(scope.authContext, ontologyFocusObjects);
      }

      const entityCandidate = String(
        input.entityId ||
        input.contractNo ||
        input.paymentNo ||
        input.invoiceNo ||
        input.orderNo ||
        input.supplierCode ||
        input.requestId ||
        ''
      ).trim();
      const primaryObjectKey = explicitKeys[0] || ontologyFocusObjects[0];
      if (scope.authContext && primaryObjectKey && entityCandidate) {
        try {
          ontologyTraversal = this.enterpriseOntology.traverseObject(scope.authContext, {
            objectKey: primaryObjectKey,
            entityId: entityCandidate,
            maxDepth: 2,
          });
          if (ontologyTraversal.instanceLinks.length > 0) {
            ontologyValidation = await this.enterpriseOntology.validateFederated(scope.authContext, {
              objectKey: primaryObjectKey,
              entityId: entityCandidate,
              maxDepth: 2,
              invokeExternalBindings: false,
              inputParams: input,
            });
          }
        } catch {
          // Non-fatal: caller may lack access to the requested objectKey
        }
      }
    }

    const ontologyEvidenceRefs: string[] = [];
    if (ontologyContext && ontologyFocusObjects.length > 0) {
      ontologyEvidenceRefs.push(`企业本体语义(${ontologyFocusObjects.join('/')})`);
    }
    if (ontologyTraversal && ontologyTraversal.instanceLinks.length > 0) {
      ontologyEvidenceRefs.push(
        `本体多跳实例图(${ontologyTraversal.instanceNodes?.length ?? 0}节点/${ontologyTraversal.instanceLinks.length}边)`
      );
    }
    if (ontologyValidation) {
      ontologyEvidenceRefs.push(`本体联邦校验(${ontologyValidation.verdict})`);
    }

    const evidenceRefs = [
      ...externalActionResults.slice(0, 3).map((r) => `外部查询「${r.displayName}」(${r.delivered ? '实时返回' : r.mode})`),
      ...mcpToolResults.slice(0, 3).map((r) => `MCP 取数「${r.toolName}」(${r.executed ? '已返回' : r.externalEnvRequired ? '待配凭据' : '未执行'})`),
      ...aliasMatches.slice(0, 3).map((m) => `业务档案「${m.profile.name}」(${m.profile.kind})`),
      ...allRules.slice(0, 3).map((r) => `启用规则《${r.title}》(${r.severity})`),
      ...searchHits.slice(0, 3).map((h) => `${h.bucketOrCategory}《${h.title}》`),
      ...ontologyEvidenceRefs,
    ];
    this.platformAdmin?.recordCustomSkillRun(skill.id);

    switch (skill.executionMode) {
      case 'connector_action_query': {
        if (!this.connectorActions || !skill.boundActionTemplateIds.length) {
          return failResult(`企业技能「${skill.displayName}」尚未绑定任何连接器查询/动作模板，请先在「系统管理与配置后台 → 外部连接器」创建并绑定模板。`, {
            error: 'NO_BOUND_CONNECTOR_ACTIONS', customSkillId: skill.id, skillName: skill.skillName,
          });
        }
        const deliveredCount = externalActionResults.filter((r) => r.delivered).length;
        const pendingEnvCount = externalActionResults.filter((r) => r.mode === 'external_env_required').length;
        const blockedCount = externalActionResults.filter((r) => r.mode === 'url_blocked').length;
        const approvalCount = externalActionResults.filter((r) => r.mode === 'approval_required').length;
        const failedCount = externalActionResults.filter((r) => r.mode === 'error').length;
        const statusNotes = [
          deliveredCount && `实时取数成功 ${deliveredCount} 项`,
          pendingEnvCount && `待配置外部环境变量 ${pendingEnvCount} 项`,
          approvalCount && `高风险写入拦截待人工审批 ${approvalCount} 项`,
          blockedCount && `目标地址受安全策略拦截 ${blockedCount} 项`,
          failedCount && `外部接口返回错误 ${failedCount} 项`,
        ].filter(Boolean);
        return {
          status: 'succeeded',
          summary: `外部连接器取数技能「${skill.displayName}」执行完毕（共绑定 ${externalActionResults.length} 个模板${mcpToolResults.length ? `、${mcpToolResults.length} 个 MCP 工具` : ''}）：${statusNotes.join('，')}。${deliveredCount === 0 ? '严格遵循 Fail-Closed 原则，未伪造任何外部系统数据。' : ''}`,
          evidenceCount: deliveredCount + mcpToolResults.filter((m) => m.executed).length + aliasMatches.length + allRules.length,
          evidenceRefs: evidenceRefs.length ? evidenceRefs : [`外部连接器取数「${skill.displayName}」`],
          data: {
            customSkillId: skill.id, skillName: skill.skillName, executionMode: skill.executionMode, inputReceived: input,
            deliveredCount, pendingEnvCount, blockedCount, approvalCount, externalActionResults, mcpToolResults,
            matchedProfiles: aliasMatches.slice(0, 4).map((m) => ({ id: m.profile.id, kind: m.profile.kind, name: m.profile.name, pitfalls: m.profile.pitfalls })),
            applicableRules: allRules.slice(0, 6).map((r) => ({ id: r.id, title: r.title, severity: r.severity })),
            ledgerSnapshot,
            ontologyFocusObjects,
            ontologyContext: ontologyContext || undefined,
            ontologyTraversal,
            ontologyValidation,
          },
        };
      }

      case 'knowledge_evidence_check': {
        const deliveredExternal = externalActionResults.filter((r) => r.delivered).length;
        const executedMcp = mcpToolResults.filter((r) => r.executed).length;
        const verifiedOntologyLinks = ontologyTraversal?.instanceLinks.length ?? 0;
        const ontologyNote = ontologyFocusObjects.length
          ? `，并注入 ${ontologyFocusObjects.length} 类本体对象语义${verifiedOntologyLinks ? `（命中多跳实例边 ${verifiedOntologyLinks} 条${ontologyValidation ? `，联邦校验=${ontologyValidation.verdict}` : ''}）` : ''}`
          : '';
        return {
          status: 'succeeded',
          summary: `企业技能「${skill.displayName}」核验完成：匹配 ${aliasMatches.length} 张业务档案卡、${allRules.length} 条适用审查规则、${searchHits.length} 条现行知识证据${externalActionResults.length ? `，并调用 ${externalActionResults.length} 个外部连接器查询（实时返回 ${deliveredExternal} 项）` : ''}${mcpToolResults.length ? `，以及 ${mcpToolResults.length} 个绑定 MCP 工具（已返回 ${executedMcp} 项）` : ''}${ontologyNote}${skill.includeLedgerContext ? '（已关联项目与任务台账）' : ''}。`,
          evidenceCount: aliasMatches.length + allRules.length + searchHits.length + deliveredExternal + executedMcp + (verifiedOntologyLinks > 0 ? 1 : 0),
          evidenceRefs: evidenceRefs.length ? evidenceRefs : [`企业技能「${skill.displayName}」核验快照`],
          data: {
            customSkillId: skill.id, skillName: skill.skillName, executionMode: skill.executionMode,
            inputReceived: input, instructionsApplied: skill.instructions, externalActionResults, mcpToolResults,
            matchedProfiles: aliasMatches.slice(0, 6).map((m) => ({ id: m.profile.id, kind: m.profile.kind, name: m.profile.name, matchedAlias: m.matchedAlias, summary: m.profile.summary, attributes: m.profile.attributes, pitfalls: m.profile.pitfalls })),
            applicableRules: allRules.slice(0, 10).map((r) => ({ id: r.id, title: r.title, scenario: r.scenario, severity: r.severity, checkCriteria: r.checkCriteria, policyRef: r.policyRef })),
            knowledgeHits: searchHits.slice(0, 8), ledgerSnapshot,
            ontologyFocusObjects,
            ontologyContext: ontologyContext || undefined,
            ontologyTraversal,
            ontologyValidation,
          },
        };
      }

      case 'llm_grounded_analysis': {
        if (!this.llm) throw Object.assign(new Error('服务端大模型客户端未初始化，无法执行大模型研判技能'), { statusCode: 503, code: 'LLM_NOT_CONFIGURED' });
        const groundedPayload = {
          input,
          externalActionResults: externalActionResults.map((r) => ({ displayName: r.displayName, slug: r.slug, delivered: r.delivered, mode: r.mode, message: r.message, extractedFields: r.extractedFields })),
          mcpToolResults: mcpToolResults.map((r) => ({ toolName: r.toolName, executed: r.executed, externalEnvRequired: r.externalEnvRequired, message: r.message, data: r.data })),
          matchedProfiles: aliasMatches.slice(0, 6).map((m) => ({ kind: m.profile.kind, name: m.profile.name, summary: m.profile.summary, attributes: m.profile.attributes, pitfalls: m.profile.pitfalls })),
          applicableRules: allRules.slice(0, 10).map((r) => ({ title: r.title, severity: r.severity, checkCriteria: r.checkCriteria, policyRef: r.policyRef })),
          knowledgeHits: searchHits.slice(0, 8).map((h) => ({ title: h.title, bucket: h.bucketOrCategory, snippet: h.snippet })),
          ledgerSnapshot,
          ontologyFocusObjects,
          ontologyValidation: ontologyValidation
            ? { verdict: ontologyValidation.verdict, summary: ontologyValidation.summary, checks: ontologyValidation.checks }
            : undefined,
        };
        const aiOut = await this.llm.generateJson<{
          summary: string; verdict: '通过' | '需关注' | '高风险拦截';
          keyFindings: Array<{ title: string; detail: string; evidenceSource: string; recommendation: string }>;
        }>({
          systemInstruction: `你正在执行企业管理员配置的专业业务技能「${skill.displayName}」。\n【技能业务说明】${skill.description}\n【管理员编排的执行指令】${skill.instructions || '基于挂载的企业知识库、业务档案与审查红线进行严谨核验。'}\n【期望输出要点】${skill.outputRequirements || '给出明确研判结论、逐条证据来源与可执行建议。'}${ontologyContext ? `\n${ontologyContext}` : ''}\n铁律：所有结论必须严格来自下方真实挂载的档案、规则、文档片段、台账与企业本体校验结果，严禁编造任何未出现的数据。\n输出严格 JSON：{ "summary": "...", "verdict": "通过" | "需关注" | "高风险拦截", "keyFindings": [{ "title": "...", "detail": "...", "evidenceSource": "...", "recommendation": "..." }] }`,
          userPrompt: `本次技能调用输入与已挂载真实企业证据：\n${JSON.stringify(groundedPayload).slice(0, 12000)}`,
        });
        const keyFindings = Array.isArray(aiOut.data?.keyFindings) ? aiOut.data.keyFindings : [];
        return {
          status: 'succeeded',
          summary: String(aiOut.data?.summary || '').trim() || `企业技能「${skill.displayName}」研判完成（结论：${aiOut.data?.verdict || '需关注'}，检出 ${keyFindings.length} 项要点）。`,
          evidenceCount: keyFindings.length + aliasMatches.length + searchHits.length + mcpToolResults.filter((m) => m.executed).length + (ontologyTraversal?.instanceLinks.length ? 1 : 0),
          evidenceRefs: evidenceRefs.length ? evidenceRefs : [`技能「${skill.displayName}」大模型研判(${aiOut.model})`],
          data: {
            customSkillId: skill.id, skillName: skill.skillName, executionMode: skill.executionMode,
            llmModel: aiOut.model, verdict: aiOut.data?.verdict || '需关注', keyFindings, mcpToolResults,
            ontologyFocusObjects, ontologyValidation,
            groundedContextSummary: { profileCount: aliasMatches.length, ruleCount: allRules.length, docHitCount: searchHits.length, mcpToolCount: mcpToolResults.length, ontologyObjectCount: ontologyFocusObjects.length },
          },
        };
      }

      case 'template_drafting': {
        const templateId = skill.boundTemplateId || String(input.templateId || this.knowledge.listTemplates(deptScope, { includeObsolete: false })[0]?.id || '').trim();
        if (!templateId) return failResult(`企业技能「${skill.displayName}」未绑定有效标准文书模板，且知识库中暂无现行模板`, { error: 'NO_ACTIVE_TEMPLATE' });
        const projectTitle = String(input.projectTitle || input.title || combinedQuery.slice(0, 60) || `${skill.displayName}文书底稿`).trim();
        const draft = await this.docStudio.generateDraft({
          templateId, projectTitle,
          targetProfileId: typeof input.targetProfileId === 'string' ? input.targetProfileId : aliasMatches[0]?.profile.id,
          requirementsText: combinedQuery || skill.instructions, mode: 'zero_hallucination_only', scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId, createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `企业技能「${skill.displayName}」已基于模板《${draft.templateName}》生成零幻觉直填底稿《${draft.title}》。`,
          evidenceCount: draft.slots.length, evidenceRefs: [`文书底稿《${draft.title}》`, `模板《${draft.templateName}》`],
          data: { customSkillId: skill.id, skillName: skill.skillName, executionMode: skill.executionMode, draftId: draft.id, title: draft.title, docType: draft.docType, slotCount: draft.slots.length },
        };
      }

      case 'proposed_action_guard': {
        const actionTitle = String(input.title || `${skill.displayName}拟执行动作`).trim().slice(0, 120);
        const actionDetail = String(input.detail || combinedQuery || skill.instructions || '等待人工审批确认后执行').trim().slice(0, 800);
        return {
          status: 'succeeded',
          summary: `高风险自定义技能「${skill.displayName}」已登记待人工审批动作提案「${actionTitle}」（严格遵守人工审批与七要素门禁，未擅自落单或外发）。`,
          evidenceCount: Math.max(1, evidenceRefs.length),
          evidenceRefs: [`待批动作提案：${actionTitle}`, ...evidenceRefs.slice(0, 3)],
          data: {
            customSkillId: skill.id, skillName: skill.skillName, executionMode: skill.executionMode,
            proposed: true, requiresHumanApproval: true, title: actionTitle, detail: actionDetail,
            actionType: input.actionType === 'send_external_reminder' ? 'send_external_reminder' : 'create_workitem_todo',
          },
        };
      }
    }
  }
}
