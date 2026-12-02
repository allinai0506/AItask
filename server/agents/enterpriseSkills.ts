import {
  ConnectorActionTestResult,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  KnowledgeRuleScenario,
} from '../../src/types/domain';
import { ConnectorManager } from '../connectors/connectorAndWorkflowEngine';
import { HAFlowDatabase } from '../db/database';
import { DocStudioService } from '../docstudio/docStudioService';
import { KnowledgeHubService, VALID_RULE_SCENARIOS } from '../knowledge/knowledgeService';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { ConnectorActionService } from '../platform/connectorActionService';
import { PlatformAdminService } from '../platform/platformAdminService';
import { SandboxedToolExecutor } from './toolExecutor';

export interface EnterpriseSkillScope {
  isEnterpriseScope: boolean;
  userDepartmentId: string;
  actorId: string;
  actorName: string;
  roleCode?: string;
}

export interface EnterpriseSkillResult {
  status: 'succeeded' | 'failed';
  summary: string;
  evidenceCount: number;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

export const ENTERPRISE_SKILLS_CATALOG: EnterpriseSkillInfo[] = [
  {
    name: 'enterprise.cross_system_reconcile',
    displayName: '跨系统采购与项目异常对账',
    category: '跨系统核对',
    description:
      '跨项目台账、任务进度、合规审查报告、外部来源信号与风险预警进行关联排查，识别进度延期、合同踩红线、审批未落地等跨系统断层，并如实报告外部 ERP/OA 连接器实时连通边界。',
    riskLevel: 'standard',
    requiresHumanApproval: false,
    source: 'builtin',
  },
  {
    name: 'knowledge.search_and_resolve',
    displayName: '企业知识库与别名档案核验',
    category: '知识与档案',
    description:
      '对客户/供应商/项目口头简称执行别名映射并拉取历史踩坑提醒，同时跨桶检索现行有效制度、公司家底业绩与启用审查规则（默认彻底屏蔽已废止文档）。',
    riskLevel: 'standard',
    requiresHumanApproval: false,
    source: 'builtin',
  },
  {
    name: 'doc.compliance_review',
    displayName: '合同与标书红线合规审查',
    category: '合规与文书',
    description:
      '调用企业已启用自然语言审查规则与现行制度，对指定合同/标书正文执行逐条红线审查并返回标准改写建议。',
    riskLevel: 'standard',
    requiresHumanApproval: false,
    source: 'builtin',
  },
  {
    name: 'doc.zero_hallucination_draft',
    displayName: '零幻觉台账直填文书起草',
    category: '合规与文书',
    description:
      '按企业标准文书模板直填真实公司资质、业绩与客户档案，生成零幻觉文书底稿并持久化入库。',
    riskLevel: 'standard',
    requiresHumanApproval: false,
    source: 'builtin',
  },
  {
    name: 'action.propose_rectification',
    displayName: '高风险整改与催办动作提案',
    category: '受控动作',
    description:
      '将发现的风险整理为待人工批准的执行动作（建整改待办或发送外部预警），严格遵守人工审批与七要素门禁，绝不擅自落单或外发。',
    riskLevel: 'high',
    requiresHumanApproval: true,
    source: 'builtin',
  },
];

export class EnterpriseSkillRegistry {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly knowledge: KnowledgeHubService,
    private readonly docStudio: DocStudioService,
    private readonly connectorManager?: ConnectorManager,
    private readonly platformAdmin?: PlatformAdminService,
    private readonly llm?: EnterpriseLLMClient,
    private readonly connectorActions?: ConnectorActionService
  ) {}

  private isSkillAllowedByPolicy(
    skill: EnterpriseSkillInfo,
    roleCode?: string
  ): { allowed: boolean; reason?: string } {
    if (!this.platformAdmin) return { allowed: true };
    const policy = this.platformAdmin.getGovernancePolicy();
    if (policy.disabledSkillNames.includes(skill.name) || skill.enabled === false) {
      return { allowed: false, reason: `技能「${skill.displayName}」已被系统治理策略停用` };
    }

    const cleanRole = (roleCode || '').trim().toUpperCase();
    if (cleanRole) {
      if (
        Array.isArray(skill.allowedRoleCodes) &&
        skill.allowedRoleCodes.length > 0 &&
        !skill.allowedRoleCodes.includes(cleanRole) &&
        cleanRole !== 'EXECUTIVE'
      ) {
        return {
          allowed: false,
          reason: `当前角色（${cleanRole}）未被授权调用技能「${skill.displayName}」`,
        };
      }
      const roleAllowlist = policy.roleSkillAllowlist[cleanRole];
      if (
        Array.isArray(roleAllowlist) &&
        roleAllowlist.length > 0 &&
        !roleAllowlist.includes(skill.name) &&
        cleanRole !== 'EXECUTIVE'
      ) {
        return {
          allowed: false,
          reason: `智能体治理策略未向角色（${cleanRole}）开放技能「${skill.displayName}」`,
        };
      }
    }
    return { allowed: true };
  }

  private customToSkillInfo(c: EnterpriseCustomSkill, disabledSet: Set<string>): EnterpriseSkillInfo {
    return {
      name: c.skillName,
      displayName: c.displayName,
      category: c.category,
      description: c.description,
      riskLevel: c.riskLevel,
      requiresHumanApproval: c.requiresHumanApproval,
      source: 'custom',
      customSkillId: c.id,
      enabled: c.enabled && !disabledSet.has(c.skillName),
      executionMode: c.executionMode,
      allowedRoleCodes: c.allowedRoleCodes,
      inputFields: c.inputFields,
      runCount: c.runCount,
      version: c.version,
    };
  }

  public listSkills(options?: {
    roleCode?: string;
    departmentId?: string;
    isEnterpriseScope?: boolean;
    includeDisabled?: boolean;
  }): EnterpriseSkillInfo[] {
    const policy = this.platformAdmin?.getGovernancePolicy();
    const disabledSet = new Set<string>(policy?.disabledSkillNames || []);

    const builtins: EnterpriseSkillInfo[] = ENTERPRISE_SKILLS_CATALOG.map((s) => ({
      ...s,
      source: 'builtin',
      enabled: !disabledSet.has(s.name),
    }));

    const customs: EnterpriseSkillInfo[] = this.platformAdmin
      ? this.platformAdmin
          .listCustomSkills({
            enabledOnly: !options?.includeDisabled,
            departmentId: options?.departmentId,
            isEnterpriseScope: options?.isEnterpriseScope,
          })
          .map((c) => this.customToSkillInfo(c, disabledSet))
      : [];

    const combined = [...builtins, ...customs];
    if (options?.includeDisabled) {
      return combined;
    }

    return combined.filter((skill) => this.isSkillAllowedByPolicy(skill, options?.roleCode).allowed);
  }

  public getSkillMeta(
    name: string,
    options?: { roleCode?: string; includeDisabled?: boolean }
  ): EnterpriseSkillInfo | undefined {
    const all = this.listSkills({
      roleCode: options?.roleCode,
      includeDisabled: options?.includeDisabled,
      isEnterpriseScope: true,
    });
    return all.find((s) => s.name === name);
  }

  /**
   * Registers all Enterprise Business Skills into the existing SandboxedToolExecutor whitelist
   * so both DAG-based WorkItem Executions and Goal-Driven Missions share one governed tool layer.
   */
  public registerOntoToolExecutor(toolExecutor: SandboxedToolExecutor) {
    toolExecutor.registerAdapter({
      name: 'knowledge.search_and_resolve',
      displayName: '企业知识库与别名档案核验',
      description: '跨桶检索现行有效制度/业绩并执行客户供应商简称别名识别',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:read'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 10_000,
      execute: async ({ workItem, input, actorId, actorName }) => {
        const res = await this.executeSkill(
          'knowledge.search_and_resolve',
          {
            query: String(input.query || workItem.title || '').trim(),
            bucket: typeof input.bucket === 'string' ? input.bucket : undefined,
          },
          {
            isEnterpriseScope: false,
            userDepartmentId: workItem.departmentId,
            actorId,
            actorName,
          }
        );
        return {
          status: res.status,
          summary: res.summary,
          output: res.data,
        };
      },
    });

    toolExecutor.registerAdapter({
      name: 'enterprise.cross_system_reconcile',
      displayName: '跨系统采购与项目异常对账',
      description: '关联项目、任务延期、合规审查红线与外部来源信号，输出跨系统异常清单与连接器边界',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:read'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 12_000,
      execute: async ({ workItem, input, actorId, actorName }) => {
        const res = await this.executeSkill(
          'enterprise.cross_system_reconcile',
          {
            keyword: String(input.keyword || workItem.title || '').trim(),
            includeOverdue: true,
            includeReviews: true,
          },
          {
            isEnterpriseScope: false,
            userDepartmentId: workItem.departmentId,
            actorId,
            actorName,
          }
        );
        return {
          status: res.status,
          summary: res.summary,
          output: res.data,
        };
      },
    });

    toolExecutor.registerAdapter({
      name: 'doc.compliance_review',
      displayName: '合同与标书红线合规审查',
      description: '调用企业审查规则与现行制度对指定合同/标书正文执行合规检查',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:write'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 30_000,
      execute: async ({ workItem, input, actorId, actorName }) => {
        const res = await this.executeSkill(
          'doc.compliance_review',
          input,
          {
            isEnterpriseScope: false,
            userDepartmentId: workItem.departmentId,
            actorId,
            actorName,
          }
        );
        return {
          status: res.status,
          summary: res.summary,
          output: res.data,
        };
      },
    });

    toolExecutor.registerAdapter({
      name: 'doc.zero_hallucination_draft',
      displayName: '零幻觉台账直填文书起草',
      description: '使用企业标准模板与真实档案直填生成零幻觉文书底稿',
      riskLevel: 'standard',
      requiredPermissions: ['workitem:write'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 15_000,
      execute: async ({ workItem, input, actorId, actorName }) => {
        const res = await this.executeSkill(
          'doc.zero_hallucination_draft',
          input,
          {
            isEnterpriseScope: false,
            userDepartmentId: workItem.departmentId,
            actorId,
            actorName,
          }
        );
        return {
          status: res.status,
          summary: res.summary,
          output: res.data,
        };
      },
    });

    toolExecutor.registerAdapter({
      name: 'action.propose_rectification',
      displayName: '高风险整改与催办动作提案',
      description: '产出待人工审批的整改任务或外部预警提案，绝不绕过人工审批与七要素门禁',
      riskLevel: 'high',
      requiredPermissions: ['workitem:write'],
      requiresExternalConnector: false,
      defaultTimeoutMs: 8_000,
      execute: async ({ workItem, input, actorId, actorName }) => {
        const res = await this.executeSkill(
          'action.propose_rectification',
          input,
          {
            isEnterpriseScope: false,
            userDepartmentId: workItem.departmentId,
            actorId,
            actorName,
          }
        );
        return {
          status: res.status,
          summary: res.summary,
          output: res.data,
        };
      },
    });
  }

  /**
   * Computes honest external connector coverage note (live-configured vs synced-ledger-only).
   */
  public getConnectorBoundaryStatus(): {
    liveConnectors: string[];
    unconfiguredConnectors: string[];
    boundaryNote: string;
  } {
    const sources = this.db.getSources();
    const liveConnectors: string[] = [];
    const unconfiguredConnectors: string[] = [];

    for (const s of sources) {
      const hasEndpoint = Boolean(s.endpoint && /^https?:\/\//i.test(s.endpoint.trim()));
      const isLive = s.connectionStatus === '已连接' && Boolean(s.externalEnvReady);
      if (hasEndpoint && isLive) {
        liveConnectors.push(s.name);
      } else {
        unconfiguredConnectors.push(s.name);
      }
    }

    const boundaryNote =
      liveConnectors.length > 0
        ? `已接入实时外部通道：${liveConnectors.join('、')}；其余系统（${unconfiguredConnectors.slice(0, 4).join('、') || '无'}）尚未配置生产凭据，以本系统已同步台账为准。`
        : `说明：本次排查已覆盖系统内全部授权项目、任务、来源信号、合规审查与企业知识库现行台账；外部 ERP/OA/企微实时连接器尚未配置生产凭据，涉及外部单据以已同步台账为准（外部环境待验证）。`;

    return { liveConnectors, unconfiguredConnectors, boundaryNote };
  }

  /**
   * Executes a whitelisted Enterprise Business Skill (built-in or enterprise-configured custom skill)
   * with strict governance policy checks and department-scope isolation.
   */
  public async executeSkill(
    skillName: string,
    input: Record<string, unknown>,
    scope: EnterpriseSkillScope,
    options?: { bypassDisabledCheck?: boolean }
  ): Promise<EnterpriseSkillResult> {
    const deptScope = {
      isEnterpriseScope: scope.isEnterpriseScope,
      userDepartmentId: scope.userDepartmentId,
    };

    const meta = this.getSkillMeta(skillName, { includeDisabled: true });
    if (!meta) {
      return {
        status: 'failed',
        summary: `拒绝执行未在白名单注册的技能：${skillName}`,
        evidenceCount: 0,
        evidenceRefs: [],
        data: { error: 'SKILL_NOT_WHITELISTED', skillName },
      };
    }

    if (!options?.bypassDisabledCheck) {
      const policyCheck = this.isSkillAllowedByPolicy(meta, scope.roleCode);
      if (!policyCheck.allowed) {
        return {
          status: 'failed',
          summary: policyCheck.reason || `技能「${meta.displayName}」当前已被停用或未向该角色开放`,
          evidenceCount: 0,
          evidenceRefs: [],
          data: { error: 'SKILL_DISABLED_OR_FORBIDDEN', skillName },
        };
      }
    }

    if (skillName.startsWith('custom.') && this.platformAdmin) {
      const customSkill = this.platformAdmin.getCustomSkillByName(skillName);
      if (!customSkill) {
        return {
          status: 'failed',
          summary: `未找到自定义企业技能：${skillName}`,
          evidenceCount: 0,
          evidenceRefs: [],
          data: { error: 'CUSTOM_SKILL_NOT_FOUND', skillName },
        };
      }
      if (
        !scope.isEnterpriseScope &&
        customSkill.departmentId &&
        customSkill.departmentId !== scope.userDepartmentId
      ) {
        return {
          status: 'failed',
          summary: `数据隔离拦截：当前账号无权执行归属其他部门的自定义技能「${customSkill.displayName}」`,
          evidenceCount: 0,
          evidenceRefs: [],
          data: { error: 'SKILL_DEPARTMENT_FORBIDDEN', skillName },
        };
      }
      return this.executeCustomSkill(customSkill, input, scope);
    }

    switch (skillName) {
      case 'enterprise.cross_system_reconcile': {
        const keyword = String(input.keyword || '').trim().toLowerCase();
        const today = new Date().toISOString().slice(0, 10);

        const deptUserIds = new Set(
          this.db
            .getUsers()
            .filter((u) => u.departmentId === scope.userDepartmentId)
            .map((u) => u.id)
        );
        const allProjects = this.db
          .getProjects()
          .filter((p) => scope.isEnterpriseScope || p.departmentId === scope.userDepartmentId);
        const allWorkItems = this.db
          .getWorkItems()
          .filter((w) => scope.isEnterpriseScope || w.departmentId === scope.userDepartmentId);
        const allSignals = this.db
          .getSignals()
          .filter(
            (s) =>
              scope.isEnterpriseScope ||
              s.relatedUserIds.length === 0 ||
              s.relatedUserIds.some((uid) => deptUserIds.has(uid))
          );
        const allRisks = this.db.getRiskAlerts().filter((r) => {
          if (scope.isEnterpriseScope) return true;
          const wi = allWorkItems.find((w) => w.id === r.workItemId);
          return Boolean(wi);
        });
        const allReviews = this.docStudio.listReviews(deptScope);

        const matchKw = (text: string) => {
          if (!keyword) return true;
          const tokens = keyword.split(/[\s,，、/]+/).filter((t) => t.length >= 1);
          const hay = text.toLowerCase();
          return tokens.some((t) => hay.includes(t));
        };

        const matchedProjects = allProjects.filter((p) =>
          matchKw(`${p.name} ${p.objective} ${p.status}`)
        );
        const targetProjects = matchedProjects.length > 0 ? matchedProjects : allProjects.slice(0, 8);

        const matchedWorkItems = allWorkItems.filter((w) =>
          matchKw(`${w.title} ${w.objective} ${w.description} ${w.status}`)
        );
        const targetWorkItems = matchedWorkItems.length > 0 ? matchedWorkItems : allWorkItems.slice(0, 15);

        const overdueOrBlocked = targetWorkItems.filter(
          (w) =>
            w.status === '阻塞' ||
            (w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消')
        );

        const stalledSignals = allSignals.filter(
          (s) =>
            (s.status === '待 AI 处理' || s.status === '待人工确认') &&
            matchKw(`${s.title} ${s.summary} ${s.sourceSystem}`)
        );

        const highRiskReviews = allReviews.filter(
          (r) =>
            r.riskLevel === '高风险' ||
            r.findings.some((f) => f.severity === '红线必拦' && f.disposition === '待处理')
        );

        const openRisks = allRisks.filter((r) => r.status !== '已缓解');
        const boundary = this.getConnectorBoundaryStatus();

        const evidenceRefs: string[] = [
          ...highRiskReviews.slice(0, 3).map((r) => `合规审查《${r.title}》(${r.riskLevel})`),
          ...overdueOrBlocked.slice(0, 4).map((w) => `异常任务《${w.title}》(${w.status})`),
          ...stalledSignals.slice(0, 3).map((s) => `待处理来源信号《${s.title}》(${s.sourceSystem})`),
        ];

        const summary = `跨系统对账完成：扫描 ${targetProjects.length} 个项目、${targetWorkItems.length} 项任务、${allReviews.length} 份合规审查与 ${allSignals.length} 条外部信号；识别出 ${highRiskReviews.length} 份高风险/红线合同、${overdueOrBlocked.length} 项延期或阻塞任务、${stalledSignals.length} 条未落地外部信号、${openRisks.length} 条未缓解风险预警。`;

        return {
          status: 'succeeded',
          summary,
          evidenceCount:
            highRiskReviews.length + overdueOrBlocked.length + stalledSignals.length + openRisks.length,
          evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : ['全量台账对账快照'],
          data: {
            projects: targetProjects.slice(0, 8).map((p) => ({
              id: p.id,
              name: p.name,
              status: p.status,
              endDate: p.endDate,
            })),
            overdueOrBlockedWorkItems: overdueOrBlocked.slice(0, 10).map((w) => ({
              id: w.id,
              title: w.title,
              status: w.status,
              priority: w.priority,
              dueDate: w.dueDate,
              projectId: w.projectId,
            })),
            highRiskComplianceReviews: highRiskReviews.slice(0, 6).map((r) => ({
              id: r.id,
              title: r.title,
              scenario: r.scenario,
              riskLevel: r.riskLevel,
              summary: r.summary,
              matchedProfiles: r.matchedProfiles,
              pendingRedlines: r.findings
                .filter((f) => f.disposition === '待处理')
                .map((f) => ({
                  severity: f.severity,
                  ruleTitle: f.ruleTitle,
                  quote: f.quote,
                  riskAnalysis: f.riskAnalysis,
                  suggestedRewrite: f.suggestedRewrite,
                })),
            })),
            stalledSignals: stalledSignals.slice(0, 6).map((s) => ({
              id: s.id,
              sourceSystem: s.sourceSystem,
              title: s.title,
              status: s.status,
              summary: s.summary.slice(0, 180),
            })),
            openRiskAlerts: openRisks.slice(0, 6).map((r) => ({
              id: r.id,
              title: r.title,
              severity: r.severity,
              reason: r.reason,
            })),
            connectorBoundary: boundary,
          },
        };
      }

      case 'knowledge.search_and_resolve': {
        const query = String(input.query || '').trim();
        if (!query) {
          return {
            status: 'failed',
            summary: '缺少检索关键词',
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'query is required' },
          };
        }
        const searchRes = this.knowledge.searchKnowledge({
          query,
          scope: deptScope,
          includeObsolete: false,
        });
        const aliasRes = this.knowledge.resolveAlias(query, deptScope);

        const evidenceRefs = [
          ...aliasRes.matches.slice(0, 3).map((m) => `业务档案「${m.profile.name}」`),
          ...searchRes.hits.slice(0, 4).map((h) => `${h.bucketOrCategory}《${h.title}》`),
        ];

        const summary = `知识库核验「${query}」：别名识别命中 ${aliasRes.matches.length} 张业务档案卡，跨桶检索命中 ${searchRes.hits.length} 条现行有效制度/规则片段（已自动排除所有废止版本）。`;

        return {
          status: 'succeeded',
          summary,
          evidenceCount: aliasRes.matches.length + searchRes.hits.length,
          evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : ['企业现行知识库检索'],
          data: {
            query,
            expandedAliases: searchRes.expandedAliases,
            matchedProfiles: aliasRes.matches.slice(0, 5).map((m) => ({
              id: m.profile.id,
              kind: m.profile.kind,
              name: m.profile.name,
              matchedAlias: m.matchedAlias,
              summary: m.profile.summary,
              attributes: m.profile.attributes,
              pitfalls: m.profile.pitfalls,
            })),
            hits: searchRes.hits.slice(0, 8),
          },
        };
      }

      case 'doc.compliance_review': {
        const sourceText = String(input.sourceText || '').trim();
        const rawScenario = String(input.scenario || '采购合同').trim() as KnowledgeRuleScenario;
        const scenario = VALID_RULE_SCENARIOS.includes(rawScenario) ? rawScenario : '采购合同';
        if (sourceText.length < 20) {
          return {
            status: 'failed',
            summary: '缺少至少 20 字的合同或标书正文，无法执行合规审查',
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'sourceText too short' },
          };
        }
        const review = await this.docStudio.runComplianceReview({
          title: String(input.title || `${scenario}专项合规审查`).trim(),
          scenario,
          fileName: String(input.fileName || 'agent-inline-review.txt'),
          sourceText,
          scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId,
          createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `已完成《${review.title}》合规审查：综合评级「${review.riskLevel}」，检出 ${review.findings.length} 项风险点。`,
          evidenceCount: review.findings.length + review.matchedProfiles.length,
          evidenceRefs: [`合规审查报告《${review.title}》(${review.riskLevel})`],
          data: {
            reviewId: review.id,
            riskLevel: review.riskLevel,
            summary: review.summary,
            matchedProfiles: review.matchedProfiles,
            findings: review.findings,
          },
        };
      }

      case 'doc.zero_hallucination_draft': {
        const templates = this.knowledge.listTemplates(deptScope, { includeObsolete: false });
        const templateId = String(input.templateId || templates[0]?.id || '').trim();
        if (!templateId) {
          return {
            status: 'failed',
            summary: '知识库中暂无现行有效的标准文书模板',
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'no active template' },
          };
        }
        const draft = await this.docStudio.generateDraft({
          templateId,
          projectTitle: String(input.projectTitle || '专项文书底稿').trim(),
          targetProfileId: typeof input.targetProfileId === 'string' ? input.targetProfileId : undefined,
          requirementsText: typeof input.requirementsText === 'string' ? input.requirementsText : undefined,
          mode: 'zero_hallucination_only',
          scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId,
          createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `已基于《${draft.templateName}》生成零幻觉直填文书底稿《${draft.title}》。`,
          evidenceCount: draft.slots.length,
          evidenceRefs: [`文书底稿《${draft.title}》`],
          data: {
            draftId: draft.id,
            title: draft.title,
            docType: draft.docType,
            slotCount: draft.slots.length,
          },
        };
      }

      case 'action.propose_rectification': {
        const title = String(input.title || '整改处理建议动作').trim();
        const detail = String(input.detail || '等待人工审核确认后执行').trim();
        return {
          status: 'succeeded',
          summary: `已登记高风险待批动作提案「${title}」（严格等待人工批准后方可执行）。`,
          evidenceCount: 1,
          evidenceRefs: [`待批动作提案：${title}`],
          data: {
            proposed: true,
            requiresHumanApproval: true,
            title,
            detail,
            actionType:
              input.actionType === 'send_external_reminder'
                ? 'send_external_reminder'
                : 'create_workitem_todo',
          },
        };
      }

      default:
        return {
          status: 'failed',
          summary: `拒绝执行未在白名单注册的技能：${skillName}`,
          evidenceCount: 0,
          evidenceRefs: [],
          data: { error: 'SKILL_NOT_WHITELISTED', skillName },
        };
    }
  }

  /**
   * Executes a declarative, enterprise-configured custom skill safely with zero dynamic code execution.
   * Respects bound Knowledge Buckets, Business Profile Kinds, Review Rule Scenarios, Doc Templates,
   * optional Ledger context, and strict Fail-Closed LLM guarantees.
   */
  private async executeCustomSkill(
    skill: EnterpriseCustomSkill,
    input: Record<string, unknown>,
    scope: EnterpriseSkillScope
  ): Promise<EnterpriseSkillResult> {
    const deptScope = {
      isEnterpriseScope: scope.isEnterpriseScope,
      userDepartmentId: scope.userDepartmentId,
    };

    // Validate required declared input fields if present
    const missingInputs = skill.inputFields
      .filter((f) => f.required)
      .filter((f) => {
        const val = input[f.key];
        return val === undefined || val === null || String(val).trim().length === 0;
      });
    if (missingInputs.length > 0 && Object.keys(input).length === 0) {
      return {
        status: 'failed',
        summary: `自定义技能「${skill.displayName}」缺少必填输入参数：${missingInputs.map((f) => f.label).join('、')}`,
        evidenceCount: 0,
        evidenceRefs: [],
        data: {
          error: 'MISSING_REQUIRED_INPUTS',
          missingFields: missingInputs.map((f) => ({ key: f.key, label: f.label })),
        },
      };
    }

    // Gather normalized query string across all provided input fields
    const queryParts = Object.values(input)
      .map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''))
      .filter(Boolean);
    const combinedQuery = queryParts.join(' ').trim();

    // 1. Gather grounded context according to skill's declarative bindings
    const aliasMatches = combinedQuery
      ? this.knowledge
          .resolveAlias(combinedQuery, deptScope)
          .matches.filter(
            (m) =>
              skill.boundProfileKinds.length === 0 || skill.boundProfileKinds.includes(m.profile.kind)
          )
      : this.knowledge
          .listProfiles(deptScope, { includeInactive: false })
          .filter(
            (p) => skill.boundProfileKinds.length === 0 || skill.boundProfileKinds.includes(p.kind)
          )
          .slice(0, 6)
          .map((profile) => ({ profile, matchedAlias: profile.name }));

    const allRules = this.knowledge
      .listRules(deptScope, { includeInactive: false })
      .filter(
        (r) =>
          r.status === '已启用' &&
          (skill.boundRuleScenarios.length === 0 || skill.boundRuleScenarios.includes(r.scenario))
      );

    const searchHits = combinedQuery
      ? this.knowledge
          .searchKnowledge({
            query: combinedQuery.slice(0, 300),
            scope: deptScope,
            includeObsolete: false,
          })
          .hits.filter(
            (h) =>
              skill.boundBuckets.length === 0 ||
              h.kind !== 'document_chunk' ||
              skill.boundBuckets.includes(h.bucketOrCategory as EnterpriseCustomSkill['boundBuckets'][number])
          )
      : this.knowledge
          .listDocuments(deptScope, { includeObsolete: false })
          .filter(
            (d) => skill.boundBuckets.length === 0 || skill.boundBuckets.includes(d.bucket)
          )
          .slice(0, 6)
          .map((d) => ({
            kind: 'document_chunk' as const,
            id: d.id,
            title: d.title,
            bucketOrCategory: d.bucket,
            status: d.status,
            version: d.version,
            snippet: d.chunks[0]?.content.slice(0, 240) || d.rawContent.slice(0, 240),
            matchedTerms: [],
            score: 1,
          }));

    let ledgerSnapshot: Record<string, unknown> | undefined;
    if (skill.includeLedgerContext) {
      const projects = this.db
        .getProjects()
        .filter((p) => scope.isEnterpriseScope || p.departmentId === scope.userDepartmentId)
        .slice(0, 6);
      const workItems = this.db
        .getWorkItems()
        .filter((w) => scope.isEnterpriseScope || w.departmentId === scope.userDepartmentId);
      const today = new Date().toISOString().slice(0, 10);
      const abnormalItems = workItems
        .filter(
          (w) =>
            w.status === '阻塞' ||
            (w.dueDate && w.dueDate < today && w.status !== '已完成' && w.status !== '已取消')
        )
        .slice(0, 8);
      ledgerSnapshot = {
        activeProjects: projects.map((p) => ({ id: p.id, name: p.name, status: p.status, endDate: p.endDate })),
        abnormalWorkItems: abnormalItems.map((w) => ({
          id: w.id,
          title: w.title,
          status: w.status,
          priority: w.priority,
          dueDate: w.dueDate,
        })),
      };
    }

    // Execute bound Connector Action Templates (strictly read-only during autonomous execution; write actions return approval_required)
    const externalActionResults: ConnectorActionTestResult[] = [];
    if (this.connectorActions && Array.isArray(skill.boundActionTemplateIds) && skill.boundActionTemplateIds.length > 0) {
      for (const actionId of skill.boundActionTemplateIds.slice(0, 4)) {
        try {
          const actionRes = await this.connectorActions.executeActionTemplate(actionId, input, {
            allowWriteExecution: false,
          });
          externalActionResults.push(actionRes);
        } catch (err) {
          externalActionResults.push({
            actionTemplateId: actionId,
            slug: actionId,
            displayName: actionId,
            actionKind: 'read_query',
            delivered: false,
            mode: 'error',
            latencyMs: 1,
            resolvedUrl: '',
            extractedFields: {},
            rawPreview: '',
            message: err instanceof Error ? err.message : '连接器动作模板执行失败',
          });
        }
      }
    }

    const evidenceRefs: string[] = [
      ...externalActionResults
        .slice(0, 3)
        .map((r) => `外部查询「${r.displayName}」(${r.delivered ? '实时返回' : r.mode})`),
      ...aliasMatches.slice(0, 3).map((m) => `业务档案「${m.profile.name}」(${m.profile.kind})`),
      ...allRules.slice(0, 3).map((r) => `启用规则《${r.title}》(${r.severity})`),
      ...searchHits.slice(0, 3).map((h) => `${h.bucketOrCategory}《${h.title}》`),
    ];

    // Record skill usage count in SQLite
    this.platformAdmin?.recordCustomSkillRun(skill.id);

    // 2. Dispatch by declarative executionMode
    switch (skill.executionMode) {
      case 'connector_action_query': {
        if (!this.connectorActions || skill.boundActionTemplateIds.length === 0) {
          return {
            status: 'failed',
            summary: `企业技能「${skill.displayName}」尚未绑定任何连接器查询/动作模板，请先在「系统管理与配置后台 → 外部连接器」创建并绑定模板。`,
            evidenceCount: 0,
            evidenceRefs: [],
            data: {
              error: 'NO_BOUND_CONNECTOR_ACTIONS',
              customSkillId: skill.id,
              skillName: skill.skillName,
            },
          };
        }
        const deliveredCount = externalActionResults.filter((r) => r.delivered).length;
        const pendingEnvCount = externalActionResults.filter((r) => r.mode === 'external_env_required').length;
        const blockedCount = externalActionResults.filter((r) => r.mode === 'url_blocked').length;
        const approvalCount = externalActionResults.filter((r) => r.mode === 'approval_required').length;
        const failedCount = externalActionResults.filter((r) => r.mode === 'error').length;

        const statusNotes: string[] = [];
        if (deliveredCount > 0) statusNotes.push(`实时取数成功 ${deliveredCount} 项`);
        if (pendingEnvCount > 0) statusNotes.push(`待配置外部环境变量 ${pendingEnvCount} 项`);
        if (approvalCount > 0) statusNotes.push(`高风险写入拦截待人工审批 ${approvalCount} 项`);
        if (blockedCount > 0) statusNotes.push(`目标地址受安全策略拦截 ${blockedCount} 项`);
        if (failedCount > 0) statusNotes.push(`外部接口返回错误 ${failedCount} 项`);

        const summary = `外部连接器取数技能「${skill.displayName}」执行完毕（共绑定 ${externalActionResults.length} 个模板）：${statusNotes.join('，')}。${deliveredCount === 0 ? '严格遵循 Fail-Closed 原则，未伪造任何外部系统数据。' : ''}`;

        return {
          status: 'succeeded',
          summary,
          evidenceCount: deliveredCount + aliasMatches.length + allRules.length,
          evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : [`外部连接器取数「${skill.displayName}」`],
          data: {
            customSkillId: skill.id,
            skillName: skill.skillName,
            executionMode: skill.executionMode,
            inputReceived: input,
            deliveredCount,
            pendingEnvCount,
            blockedCount,
            approvalCount,
            externalActionResults,
            matchedProfiles: aliasMatches.slice(0, 4).map((m) => ({
              id: m.profile.id,
              kind: m.profile.kind,
              name: m.profile.name,
              pitfalls: m.profile.pitfalls,
            })),
            applicableRules: allRules.slice(0, 6).map((r) => ({
              id: r.id,
              title: r.title,
              severity: r.severity,
            })),
            ledgerSnapshot,
          },
        };
      }

      case 'knowledge_evidence_check': {
        const deliveredExternal = externalActionResults.filter((r) => r.delivered).length;
        const evidenceCount = aliasMatches.length + allRules.length + searchHits.length + deliveredExternal;
        const summary = `企业技能「${skill.displayName}」核验完成：匹配 ${aliasMatches.length} 张业务档案卡、${allRules.length} 条适用审查规则、${searchHits.length} 条现行知识证据${externalActionResults.length > 0 ? `，并调用 ${externalActionResults.length} 个外部连接器查询（实时返回 ${deliveredExternal} 项）` : ''}${skill.includeLedgerContext ? '（已关联项目与任务台账）' : ''}。`;
        return {
          status: 'succeeded',
          summary,
          evidenceCount,
          evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : [`企业技能「${skill.displayName}」核验快照`],
          data: {
            customSkillId: skill.id,
            skillName: skill.skillName,
            executionMode: skill.executionMode,
            inputReceived: input,
            instructionsApplied: skill.instructions,
            externalActionResults,
            matchedProfiles: aliasMatches.slice(0, 6).map((m) => ({
              id: m.profile.id,
              kind: m.profile.kind,
              name: m.profile.name,
              matchedAlias: m.matchedAlias,
              summary: m.profile.summary,
              attributes: m.profile.attributes,
              pitfalls: m.profile.pitfalls,
            })),
            applicableRules: allRules.slice(0, 10).map((r) => ({
              id: r.id,
              title: r.title,
              scenario: r.scenario,
              severity: r.severity,
              checkCriteria: r.checkCriteria,
              policyRef: r.policyRef,
            })),
            knowledgeHits: searchHits.slice(0, 8),
            ledgerSnapshot,
          },
        };
      }

      case 'llm_grounded_analysis': {
        if (!this.llm) {
          throw Object.assign(new Error('服务端大模型客户端未初始化，无法执行大模型研判技能'), {
            statusCode: 503,
            code: 'LLM_NOT_CONFIGURED',
          });
        }
        const groundedPayload = {
          input,
          externalActionResults: externalActionResults.map((r) => ({
            displayName: r.displayName,
            slug: r.slug,
            delivered: r.delivered,
            mode: r.mode,
            message: r.message,
            extractedFields: r.extractedFields,
          })),
          matchedProfiles: aliasMatches.slice(0, 6).map((m) => ({
            kind: m.profile.kind,
            name: m.profile.name,
            summary: m.profile.summary,
            attributes: m.profile.attributes,
            pitfalls: m.profile.pitfalls,
          })),
          applicableRules: allRules.slice(0, 10).map((r) => ({
            title: r.title,
            severity: r.severity,
            checkCriteria: r.checkCriteria,
            policyRef: r.policyRef,
          })),
          knowledgeHits: searchHits.slice(0, 8).map((h) => ({
            title: h.title,
            bucket: h.bucketOrCategory,
            snippet: h.snippet,
          })),
          ledgerSnapshot,
        };

        // Strictly Fail-Closed: throws LLMConfigurationError (503) if API key is not configured
        const aiOut = await this.llm.generateJson<{
          summary: string;
          verdict: '通过' | '需关注' | '高风险拦截';
          keyFindings: Array<{ title: string; detail: string; evidenceSource: string; recommendation: string }>;
        }>({
          systemInstruction: `你正在执行企业管理员配置的专业业务技能「${skill.displayName}」。
【技能业务说明】${skill.description}
【管理员编排的执行指令】${skill.instructions || '基于挂载的企业知识库、业务档案与审查红线进行严谨核验。'}
【期望输出要点】${skill.outputRequirements || '给出明确研判结论、逐条证据来源与可执行建议。'}
铁律：所有结论必须严格来自下方真实挂载的档案、规则、文档片段与台账，严禁编造任何未出现的数据。
输出严格 JSON：{ "summary": "...", "verdict": "通过" | "需关注" | "高风险拦截", "keyFindings": [{ "title": "...", "detail": "...", "evidenceSource": "...", "recommendation": "..." }] }`,
          userPrompt: `本次技能调用输入与已挂载真实企业证据：\n${JSON.stringify(groundedPayload).slice(0, 12000)}`,
        });

        const keyFindings = Array.isArray(aiOut.data?.keyFindings) ? aiOut.data.keyFindings : [];
        const summary =
          String(aiOut.data?.summary || '').trim() ||
          `企业技能「${skill.displayName}」研判完成（结论：${aiOut.data?.verdict || '需关注'}，检出 ${keyFindings.length} 项要点）。`;

        return {
          status: 'succeeded',
          summary,
          evidenceCount: keyFindings.length + aliasMatches.length + searchHits.length,
          evidenceRefs:
            evidenceRefs.length > 0 ? evidenceRefs : [`技能「${skill.displayName}」大模型研判(${aiOut.model})`],
          data: {
            customSkillId: skill.id,
            skillName: skill.skillName,
            executionMode: skill.executionMode,
            llmModel: aiOut.model,
            verdict: aiOut.data?.verdict || '需关注',
            keyFindings,
            groundedContextSummary: {
              profileCount: aliasMatches.length,
              ruleCount: allRules.length,
              docHitCount: searchHits.length,
            },
          },
        };
      }

      case 'template_drafting': {
        const templates = this.knowledge.listTemplates(deptScope, { includeObsolete: false });
        const templateId =
          skill.boundTemplateId || String(input.templateId || templates[0]?.id || '').trim();
        if (!templateId) {
          return {
            status: 'failed',
            summary: `企业技能「${skill.displayName}」未绑定有效标准文书模板，且知识库中暂无现行模板`,
            evidenceCount: 0,
            evidenceRefs: [],
            data: { error: 'NO_ACTIVE_TEMPLATE' },
          };
        }
        const projectTitle = String(
          input.projectTitle || input.title || combinedQuery.slice(0, 60) || `${skill.displayName}文书底稿`
        ).trim();
        const draft = await this.docStudio.generateDraft({
          templateId,
          projectTitle,
          targetProfileId:
            typeof input.targetProfileId === 'string'
              ? input.targetProfileId
              : aliasMatches[0]?.profile.id,
          requirementsText: combinedQuery || skill.instructions,
          mode: 'zero_hallucination_only',
          scope: deptScope,
          departmentId: scope.isEnterpriseScope ? null : scope.userDepartmentId,
          createdBy: scope.actorName,
        });
        return {
          status: 'succeeded',
          summary: `企业技能「${skill.displayName}」已基于模板《${draft.templateName}》生成零幻觉直填底稿《${draft.title}》。`,
          evidenceCount: draft.slots.length,
          evidenceRefs: [`文书底稿《${draft.title}》`, `模板《${draft.templateName}》`],
          data: {
            customSkillId: skill.id,
            skillName: skill.skillName,
            executionMode: skill.executionMode,
            draftId: draft.id,
            title: draft.title,
            docType: draft.docType,
            slotCount: draft.slots.length,
          },
        };
      }

      case 'proposed_action_guard': {
        const actionTitle = String(input.title || `${skill.displayName}拟执行动作`).trim().slice(0, 120);
        const actionDetail = String(
          input.detail || combinedQuery || skill.instructions || '等待人工审批确认后执行'
        )
          .trim()
          .slice(0, 800);
        return {
          status: 'succeeded',
          summary: `高风险自定义技能「${skill.displayName}」已登记待人工审批动作提案「${actionTitle}」（严格遵守人工审批与七要素门禁，未擅自落单或外发）。`,
          evidenceCount: Math.max(1, evidenceRefs.length),
          evidenceRefs: [`待批动作提案：${actionTitle}`, ...evidenceRefs.slice(0, 3)],
          data: {
            customSkillId: skill.id,
            skillName: skill.skillName,
            executionMode: skill.executionMode,
            proposed: true,
            requiresHumanApproval: true,
            title: actionTitle,
            detail: actionDetail,
            actionType:
              input.actionType === 'send_external_reminder'
                ? 'send_external_reminder'
                : 'create_workitem_todo',
          },
        };
      }
    }
  }
}
