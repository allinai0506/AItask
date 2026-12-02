import {
  Activity,
  Bot,
  Building2,
  CheckCircle2,
  Edit3,
  Layers,
  Lock,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  AgentGovernancePolicy,
  ConnectorActionTemplate,
  CustomSkillExecutionMode,
  CustomSkillInputField,
  EnterpriseCustomSkill,
  EnterpriseSkillInfo,
  KnowledgeBucket,
  KnowledgeDocTemplate,
  KnowledgeProfileKind,
  KnowledgeRuleScenario,
  PlatformAdminOverview,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { ConnectorActionTemplatesPanel } from './ConnectorActionTemplatesPanel';

const LazyIntegrationsView = lazy(() =>
  import('./IntegrationsView').then((m) => ({ default: m.IntegrationsView }))
);
const LazyOrganizationView = lazy(() =>
  import('./OrganizationView').then((m) => ({ default: m.OrganizationView }))
);
const LazyAgentsView = lazy(() =>
  import('./AgentsView').then((m) => ({ default: m.AgentsView }))
);

type AdminConsoleTab = 'overview' | 'skills' | 'governance' | 'integrations' | 'organization';

const KNOWLEDGE_BUCKETS: KnowledgeBucket[] = [
  '制度与红线',
  '公司家底与业绩',
  '优秀范本与片段',
  '项目过程文件',
];

const RULE_SCENARIOS: KnowledgeRuleScenario[] = [
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
];

const PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];

const SKILL_CATEGORIES: EnterpriseCustomSkill['category'][] = [
  '企业自定义',
  '知识与档案',
  '跨系统核对',
  '合规与文书',
  '受控动作',
];

const EXECUTION_MODE_OPTIONS: Array<{
  value: CustomSkillExecutionMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'knowledge_evidence_check',
    label: '知识与档案联合核验（确定性检索）',
    desc: '按绑定知识桶、业务档案与启用红线规则执行零幻觉证据检索与关联核对，无需大模型即可运行。',
  },
  {
    value: 'llm_grounded_analysis',
    label: '挂载知识的大模型专项研判',
    desc: '先拉取绑定档案、现行制度、审查规则与台账作为依据，再按管理员指令调用大模型深度研判（无密钥严格 503 Fail-Closed）。',
  },
  {
    value: 'template_drafting',
    label: '标准模板零幻觉文书起草',
    desc: '调用指定现行文书模板与企业真实家底档案直填生成文书底稿并入库。',
  },
  {
    value: 'connector_action_query',
    label: '外部连接器实时取数与核验（零代码接 ERP/OA）',
    desc: '直接调用已绑定的外部连接器只读查询模板获取实时单据/余额/审批状态，并关联知识库规则核验（无凭据严格 Fail-Closed，绝不伪造数据）。',
  },
  {
    value: 'proposed_action_guard',
    label: '高风险受控动作提案（强制人工审批）',
    desc: '生成待人工审批的整改任务或外部预警提案，强制经过人工审批与七要素门禁。',
  },
];

interface SkillFormState {
  id: string | null;
  slug: string;
  displayName: string;
  category: EnterpriseCustomSkill['category'];
  description: string;
  executionMode: CustomSkillExecutionMode;
  riskLevel: 'standard' | 'high';
  requiresHumanApproval: boolean;
  enabled: boolean;
  inputFields: CustomSkillInputField[];
  boundBuckets: KnowledgeBucket[];
  boundRuleScenarios: KnowledgeRuleScenario[];
  boundProfileKinds: KnowledgeProfileKind[];
  boundTemplateId: string;
  boundActionTemplateIds: string[];
  includeLedgerContext: boolean;
  instructions: string;
  outputRequirements: string;
  allowedRoleCodes: string[];
  departmentId: string;
  version: string;
}

const EMPTY_SKILL_FORM: SkillFormState = {
  id: null,
  slug: '',
  displayName: '',
  category: '企业自定义',
  description: '',
  executionMode: 'knowledge_evidence_check',
  riskLevel: 'standard',
  requiresHumanApproval: false,
  enabled: true,
  inputFields: [{ key: 'query', label: '核查关键词或业务对象', required: true, placeholder: '输入项目/客户/单据或条款摘要' }],
  boundBuckets: ['制度与红线', '公司家底与业绩'],
  boundRuleScenarios: [],
  boundProfileKinds: [],
  boundTemplateId: '',
  boundActionTemplateIds: [],
  includeLedgerContext: false,
  instructions: '',
  outputRequirements: '',
  allowedRoleCodes: [],
  departmentId: '',
  version: 'v1.0',
};

const STARTER_PRESETS: Array<{ label: string; state: Partial<SkillFormState> }> = [
  {
    label: '空白自定义技能',
    state: EMPTY_SKILL_FORM,
  },
  {
    label: '样例：招标评分项与资质核验',
    state: {
      slug: 'bid_score_evidence_verify',
      displayName: '招标评分项与资质原件核验',
      category: '合规与文书',
      description: '对照招标评分标准与废标红线，自动核验公司家底资质、历史业绩原件与缺项风险。',
      executionMode: 'knowledge_evidence_check',
      riskLevel: 'standard',
      requiresHumanApproval: false,
      inputFields: [
        { key: 'bidRequirement', label: '招标评分项或资格要求', required: true, placeholder: '例如：需具备电子与智能化一级资质及近三年千万级业绩' },
        { key: 'projectName', label: '拟投标项目名称', required: false, placeholder: '输入项目名称' },
      ],
      boundBuckets: ['公司家底与业绩', '制度与红线'],
      boundRuleScenarios: ['招标文件核查', '标书合规检查'],
      boundProfileKinds: ['公司家底', '项目'],
      includeLedgerContext: false,
      instructions: '逐条核对招标资格条件与评分细则，匹配公司现行有效资质证照与业绩档案，严禁引用已废止文件，明确标注缺项风险。',
      outputRequirements: '输出满足项、缺项清单、对应家底档案依据及补件建议。',
    },
  },
  {
    label: '样例：供应商交付与来料异常排查',
    state: {
      slug: 'supplier_delivery_risk_check',
      displayName: '供应商交付与履约异常排查',
      category: '跨系统核对',
      description: '结合供应商历史踩坑档案、采购合同红线与在途项目阻塞任务，评估供应商履约与索赔风险。',
      executionMode: 'knowledge_evidence_check',
      riskLevel: 'standard',
      requiresHumanApproval: false,
      inputFields: [
        { key: 'supplierName', label: '供应商名称或简称', required: true, placeholder: '输入供应商全称或内部简称' },
      ],
      boundBuckets: ['制度与红线', '项目过程文件'],
      boundRuleScenarios: ['采购合同'],
      boundProfileKinds: ['供应商', '合同'],
      includeLedgerContext: true,
      instructions: '先通过别名档案识别供应商历史踩坑记录，再结合当前逾期/阻塞任务与采购红线制度评估断供或违约风险。',
      outputRequirements: '列出供应商历史踩坑提示、关联异常任务及整改或备选供应商建议。',
    },
  },
  {
    label: '样例：高风险财务付款前复核提案',
    state: {
      slug: 'payment_precheck_approval_guard',
      displayName: '大额付款前合规复核与审批提案',
      category: '受控动作',
      description: '大额付款或超比例预付前核查合同红线与供应商信用，生成强制人工审批动作提案。',
      executionMode: 'proposed_action_guard',
      riskLevel: 'high',
      requiresHumanApproval: true,
      inputFields: [
        { key: 'title', label: '付款复核事项标题', required: true, placeholder: '例如：华东项目二期预付款复核' },
        { key: 'detail', label: '付款比例、金额及背景说明', required: true, placeholder: '说明合同金额、预付比例及审批依据' },
      ],
      boundBuckets: ['制度与红线'],
      boundRuleScenarios: ['采购合同', 'EPC工程合同'],
      boundProfileKinds: ['供应商', '合同'],
      includeLedgerContext: true,
      instructions: '检查预付款比例与质保金条款是否触及企业红线，仅产出待人工审批的整改或暂停付款提案，严禁绕过人工审批。',
      outputRequirements: '明确审批动作标题、红线冲突依据与人工复核要点。',
    },
  },
];

function executionModeLabel(mode?: CustomSkillExecutionMode): string {
  const found = EXECUTION_MODE_OPTIONS.find((m) => m.value === mode);
  return found ? found.label : '系统内置执行器';
}

interface SandboxTestResult {
  skillName: string;
  durationMs: number;
  status: 'succeeded' | 'failed';
  summary: string;
  evidenceCount: number;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

export function SystemAdminConsoleView() {
  const navigate = useAppStore((s) => s.navigate);
  const currentPermissions = useAppStore((s) => s.permissions);
  const roles = useAppStore((s) => s.roles);
  const departments = useAppStore((s) => s.departments);
  const sources = useAppStore((s) => s.sources);

  const canManage = currentPermissions.includes('org:manage');

  const [activeTab, setActiveTab] = useState<AdminConsoleTab>('overview');
  const [governanceSubView, setGovernanceSubView] = useState<'policy' | 'runtime_agents'>('policy');
  const [integrationsSubView, setIntegrationsSubView] = useState<'action_templates' | 'channels'>('action_templates');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [overview, setOverview] = useState<PlatformAdminOverview | null>(null);
  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>([]);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>([]);
  const [actionTemplates, setActionTemplates] = useState<ConnectorActionTemplate[]>([]);
  const [policy, setPolicy] = useState<AgentGovernancePolicy | null>(null);
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>([]);

  // Skill Studio editor modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [skillForm, setSkillForm] = useState<SkillFormState>(EMPTY_SKILL_FORM);

  // Sandbox dry-run drawer state
  const [sandboxSkill, setSandboxSkill] = useState<EnterpriseSkillInfo | null>(null);
  const [sandboxInputs, setSandboxInputs] = useState<Record<string, string>>({});
  const [sandboxResult, setSandboxResult] = useState<SandboxTestResult | null>(null);

  // Governance policy editable draft
  const [policyDraft, setPolicyDraft] = useState<{
    maxAutonomousRounds: number;
    maxSkillsPerMission: number;
    approvalAmountThresholdWan: number;
    requireHumanApprovalForHighRisk: boolean;
    requireHumanApprovalForExternalWrite: boolean;
    enforceStrictEvidenceGrounding: boolean;
    disabledSkillNames: string[];
    roleSkillAllowlist: Record<string, string[]>;
    governanceNotes: string;
  } | null>(null);

  const showSuccess = (text: string) => setNotice({ type: 'success', text });
  const showError = (err: unknown) => {
    const msg =
      err instanceof ApiRequestError
        ? err.message
        : err instanceof Error
          ? err.message
          : '操作失败，请稍后重试';
    setNotice({ type: 'error', text: msg });
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, skillResp, gov, tplResp, actionResp] = await Promise.all([
        apiRequest<PlatformAdminOverview>('/admin/platform/overview'),
        apiRequest<{ catalog: EnterpriseSkillInfo[]; customSkills: EnterpriseCustomSkill[] }>(
          '/admin/platform/skills'
        ),
        apiRequest<AgentGovernancePolicy>('/admin/platform/governance'),
        apiRequest<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates').catch(() => ({
          templates: [],
        })),
        apiRequest<{ items: ConnectorActionTemplate[] }>('/admin/platform/action-templates').catch(() => ({
          items: [],
        })),
      ]);
      setOverview(ov);
      setCatalog(skillResp.catalog || []);
      setCustomSkills(skillResp.customSkills || []);
      setActionTemplates(actionResp.items || []);
      setPolicy(gov);
      setTemplates(tplResp.templates || []);
      setPolicyDraft({
        maxAutonomousRounds: gov.maxAutonomousRounds,
        maxSkillsPerMission: gov.maxSkillsPerMission,
        approvalAmountThresholdWan: gov.approvalAmountThresholdWan,
        requireHumanApprovalForHighRisk: gov.requireHumanApprovalForHighRisk,
        requireHumanApprovalForExternalWrite: gov.requireHumanApprovalForExternalWrite,
        enforceStrictEvidenceGrounding: gov.enforceStrictEvidenceGrounding,
        disabledSkillNames: [...gov.disabledSkillNames],
        roleSkillAllowlist: { ...gov.roleSkillAllowlist },
        governanceNotes: gov.governanceNotes,
      });
    } catch (err) {
      showError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openCreateSkillModal = () => {
    setSkillForm({
      ...EMPTY_SKILL_FORM,
      inputFields: [...EMPTY_SKILL_FORM.inputFields],
      boundBuckets: [...EMPTY_SKILL_FORM.boundBuckets],
    });
    setEditorOpen(true);
  };

  const openEditSkillModal = (skill: EnterpriseCustomSkill) => {
    setSkillForm({
      id: skill.id,
      slug: skill.slug,
      displayName: skill.displayName,
      category: skill.category,
      description: skill.description,
      executionMode: skill.executionMode,
      riskLevel: skill.riskLevel,
      requiresHumanApproval: skill.requiresHumanApproval,
      enabled: skill.enabled,
      inputFields:
        skill.inputFields.length > 0
          ? skill.inputFields.map((f) => ({ ...f }))
          : [{ key: 'query', label: '核查关键词或业务对象', required: false, placeholder: '' }],
      boundBuckets: [...skill.boundBuckets],
      boundRuleScenarios: [...skill.boundRuleScenarios],
      boundProfileKinds: [...skill.boundProfileKinds],
      boundTemplateId: skill.boundTemplateId || '',
      boundActionTemplateIds: [...(skill.boundActionTemplateIds || [])],
      includeLedgerContext: skill.includeLedgerContext,
      instructions: skill.instructions,
      outputRequirements: skill.outputRequirements,
      allowedRoleCodes: [...skill.allowedRoleCodes],
      departmentId: skill.departmentId || '',
      version: skill.version,
    });
    setEditorOpen(true);
  };

  const applyStarterPreset = (preset: Partial<SkillFormState>) => {
    setSkillForm((prev) => ({
      ...EMPTY_SKILL_FORM,
      ...preset,
      id: prev.id,
      inputFields: preset.inputFields ? preset.inputFields.map((f) => ({ ...f })) : EMPTY_SKILL_FORM.inputFields,
      boundBuckets: preset.boundBuckets ? [...preset.boundBuckets] : [],
      boundRuleScenarios: preset.boundRuleScenarios ? [...preset.boundRuleScenarios] : [],
      boundProfileKinds: preset.boundProfileKinds ? [...preset.boundProfileKinds] : [],
      boundActionTemplateIds: preset.boundActionTemplateIds ? [...preset.boundActionTemplateIds] : [],
      allowedRoleCodes: preset.allowedRoleCodes ? [...preset.allowedRoleCodes] : [],
    }));
  };

  const toggleArrayValue = <T,>(arr: T[], value: T): T[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  const handleSaveSkill = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setBusyKey('save-skill');
    setNotice(null);
    try {
      const payload = {
        slug: skillForm.slug.trim() || undefined,
        displayName: skillForm.displayName.trim(),
        category: skillForm.category,
        description: skillForm.description.trim(),
        executionMode: skillForm.executionMode,
        riskLevel: skillForm.riskLevel,
        requiresHumanApproval: skillForm.requiresHumanApproval,
        enabled: skillForm.enabled,
        inputFields: skillForm.inputFields.filter((f) => f.key.trim() && f.label.trim()),
        boundBuckets: skillForm.boundBuckets,
        boundRuleScenarios: skillForm.boundRuleScenarios,
        boundProfileKinds: skillForm.boundProfileKinds,
        boundTemplateId: skillForm.boundTemplateId || null,
        boundActionTemplateIds: skillForm.boundActionTemplateIds,
        includeLedgerContext: skillForm.includeLedgerContext,
        instructions: skillForm.instructions.trim(),
        outputRequirements: skillForm.outputRequirements.trim(),
        allowedRoleCodes: skillForm.allowedRoleCodes,
        departmentId: skillForm.departmentId || null,
        version: skillForm.version.trim() || 'v1.0',
      };

      if (skillForm.id) {
        const updated = await apiRequest<EnterpriseCustomSkill>(`/admin/platform/skills/${skillForm.id}`, {
          method: 'PATCH',
          body: payload,
        });
        showSuccess(`已更新自定义技能「${updated.displayName}」，目标自主智能体将实时按新配置调用`);
      } else {
        const created = await apiRequest<EnterpriseCustomSkill>('/admin/platform/skills', {
          method: 'POST',
          body: payload,
        });
        showSuccess(`已创建自定义技能「${created.displayName}」，目标自主智能体已自动发现并纳入技能池`);
      }
      setEditorOpen(false);
      await loadAll();
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleCustomSkillEnabled = async (skill: EnterpriseCustomSkill) => {
    if (!canManage) return;
    setBusyKey(`toggle-${skill.id}`);
    setNotice(null);
    try {
      await apiRequest<EnterpriseCustomSkill>(`/admin/platform/skills/${skill.id}`, {
        method: 'PATCH',
        body: { enabled: !skill.enabled },
      });
      await loadAll();
      showSuccess(`已${skill.enabled ? '停用' : '启用'}自定义技能「${skill.displayName}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleBuiltinSkillDisabled = async (skillName: string, displayName: string, currentlyEnabled: boolean) => {
    if (!canManage || !policyDraft) return;
    setBusyKey(`builtin-${skillName}`);
    setNotice(null);
    try {
      const nextDisabled = currentlyEnabled
        ? Array.from(new Set([...policyDraft.disabledSkillNames, skillName]))
        : policyDraft.disabledSkillNames.filter((n) => n !== skillName);
      await apiRequest<AgentGovernancePolicy>('/admin/platform/governance', {
        method: 'PATCH',
        body: { disabledSkillNames: nextDisabled },
      });
      await loadAll();
      showSuccess(`已在全局治理策略中${currentlyEnabled ? '停用' : '恢复启用'}系统技能「${displayName}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCustomSkill = async (skill: EnterpriseCustomSkill) => {
    if (!canManage) return;
    setBusyKey(`delete-${skill.id}`);
    setNotice(null);
    try {
      await apiRequest(`/admin/platform/skills/${skill.id}`, { method: 'DELETE' });
      await loadAll();
      showSuccess(`已删除自定义技能「${skill.displayName}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openSandboxDrawer = (skill: EnterpriseSkillInfo) => {
    setSandboxSkill(skill);
    setSandboxResult(null);
    const initial: Record<string, string> = {};
    if (skill.inputFields && skill.inputFields.length > 0) {
      for (const f of skill.inputFields) {
        initial[f.key] = '';
      }
    } else if (skill.name === 'knowledge.search_and_resolve') {
      initial.query = '';
    } else if (skill.name === 'enterprise.cross_system_reconcile') {
      initial.keyword = '';
    } else if (skill.name === 'doc.compliance_review') {
      initial.sourceText = '';
    } else {
      initial.query = '';
    }
    setSandboxInputs(initial);
  };

  const handleRunSandbox = async (e: FormEvent) => {
    e.preventDefault();
    if (!sandboxSkill || !canManage) return;
    setBusyKey('sandbox-run');
    setNotice(null);
    try {
      const res = await apiRequest<SandboxTestResult>('/admin/platform/skills/test', {
        method: 'POST',
        body: {
          skillName: sandboxSkill.name,
          input: sandboxInputs,
        },
      });
      setSandboxResult(res);
      await loadAll();
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveGovernancePolicy = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage || !policyDraft) return;
    setBusyKey('save-policy');
    setNotice(null);
    try {
      const updated = await apiRequest<AgentGovernancePolicy>('/admin/platform/governance', {
        method: 'PATCH',
        body: policyDraft,
      });
      setPolicy(updated);
      await loadAll();
      showSuccess('已保存智能体治理与审批策略，新的轮次上限、审批红线与角色技能白名单已实时生效');
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const toggleRoleSkillPermission = (roleCode: string, skillName: string) => {
    if (!policyDraft) return;
    const allSkillNames = catalog.map((s) => s.name);
    const current = policyDraft.roleSkillAllowlist[roleCode];
    // If no allowlist is configured for this role yet, all skills were allowed by default
    const baseSet = new Set<string>(current && current.length > 0 ? current : allSkillNames);
    if (baseSet.has(skillName)) {
      baseSet.delete(skillName);
    } else {
      baseSet.add(skillName);
    }
    const nextList = Array.from(baseSet);
    const nextMap = { ...policyDraft.roleSkillAllowlist };
    if (nextList.length >= allSkillNames.length) {
      delete nextMap[roleCode];
    } else {
      nextMap[roleCode] = nextList;
    }
    setPolicyDraft({
      ...policyDraft,
      roleSkillAllowlist: nextMap,
    });
  };

  const builtinSkills = catalog.filter((s) => s.source === 'builtin');

  const TABS: Array<{ id: AdminConsoleTab; label: string; icon: typeof Layers }> = [
    { id: 'overview', label: '配置总览与就绪度', icon: Layers },
    { id: 'skills', label: '业务技能工厂', icon: Wrench },
    { id: 'governance', label: '智能体治理与审批策略', icon: ShieldCheck },
    { id: 'integrations', label: '连接器与流程', icon: Plug },
    { id: 'organization', label: '组织权限与审计', icon: Building2 },
  ];

  return (
    <div className="space-y-5">
      {/* Header & Unified Tab Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <h2 className="text-base font-semibold text-slate-900">
              企业 AI 中枢 · 统一系统管理与配置中心
            </h2>
            <p className="text-[13px] text-slate-600">
              企业专属能力不硬编码：在此按需配置自定义业务技能、审批红线、角色授权边界、外部连接器与组织权限，配置保存后实时生效。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('goalagent')}
              className="px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              前往目标自主智能体
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新状态</span>
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="系统管理与配置中心模块切换"
          className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto"
        >
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {!canManage && (
          <div
            role="status"
            aria-live="polite"
            className="px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-md text-[13px] text-amber-800"
          >
            当前账号为只读查看视图：新增/编辑自定义技能、调整智能体治理策略与权限变更需要具备「组织与系统管理（org:manage）」权限。
          </div>
        )}

        {notice && (
          <div
            role={notice.type === 'error' ? 'alert' : 'status'}
            aria-live={notice.type === 'error' ? 'assertive' : 'polite'}
            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-md border text-[13px] ${
              notice.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
              className="p-1 hover:opacity-75 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: Overview & Enterprise Readiness */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {loading && !overview ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-[13px] text-slate-500">
              正在读取系统底座实时就绪度...
            </div>
          ) : overview ? (
            <>
              {/* 5-item Readiness Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">1. 业务技能工厂</span>
                      <span className="text-[13px] font-medium text-blue-700 tabular-nums">
                        {overview.skills.builtinCount + overview.skills.customEnabledCount} 项可用
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      系统内置 {overview.skills.builtinCount} 项
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      企业自建 {overview.skills.customTotalCount} 项（已启用 {overview.skills.customEnabledCount} 项）
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      累计调用 <span className="tabular-nums">{overview.skills.totalCustomRuns}</span> 次
                    </p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setActiveTab('skills')}
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      进入技能工厂配置 →
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">2. 智能体治理与审批护栏</span>
                      <span className="text-[13px] font-medium text-emerald-700 tabular-nums">
                        上限 {overview.governance.maxAutonomousRounds} 轮
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      金额审批红线 ≥ <span className="tabular-nums">{overview.governance.approvalAmountThresholdWan}</span> 万元
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      已执行自主任务 <span className="tabular-nums">{overview.governance.missionCount}</span> 次
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      待批动作 <span className="tabular-nums">{overview.governance.pendingApprovalActionCount}</span> 项
                    </p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setActiveTab('governance')}
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      调整护栏与授权矩阵 →
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">3. 企业知识与规则底座</span>
                      <span className="text-[13px] font-medium text-slate-700 tabular-nums">
                        {overview.knowledge.activeRuleCount} 条红线规则
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      现行文档 <span className="tabular-nums">{overview.knowledge.activeDocumentCount}</span> 份
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      业务档案 <span className="tabular-nums">{overview.knowledge.profileCount}</span> 张
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      标准模板 <span className="tabular-nums">{overview.knowledge.activeTemplateCount}</span> 套
                    </p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => navigate('knowledge')}
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      维护知识桶、档案与模板 →
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">4. 外部系统连接器</span>
                      <span
                        className={`text-[13px] font-medium tabular-nums ${
                          overview.connectors.liveConfiguredCount > 0 ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        实连 {overview.connectors.liveConfiguredCount} / {overview.connectors.totalCount}
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      查询/动作模板 <span className="tabular-nums">{overview.connectors.actionTemplateTotalCount}</span> 个（只读 {overview.connectors.actionTemplateReadCount} · 写入 {overview.connectors.actionTemplateWriteCount}）
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      待配置凭据 <span className="tabular-nums">{overview.connectors.pendingEnvCount}</span> 个
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      流程 <span className="tabular-nums">{overview.connectors.workflowCount}</span> 条
                    </p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setActiveTab('integrations')}
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      配置连接器与查询模板 →
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">5. 组织架构与 RBAC 权限</span>
                      <span className="text-[13px] font-medium text-slate-700 tabular-nums">
                        {overview.organization.activeUserCount} 名活跃成员
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      部门 <span className="tabular-nums">{overview.organization.departmentCount}</span> 个
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      权限角色 <span className="tabular-nums">{overview.organization.roleCount}</span> 个（含自建 {overview.organization.customRoleCount} 个）
                    </p>
                  </div>
                  <div className="flex items-center gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setActiveTab('organization')}
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      管理组织、角色与审计链 →
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">6. 模型通道与运行健康</span>
                      <span
                        className={`text-[13px] font-medium ${
                          overview.runtimeHealth.llmConfigured ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {overview.runtimeHealth.llmConfigured ? '大模型已就绪' : '待配置大模型密钥'}
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600">
                      模型通道：{overview.runtimeHealth.llmProvider === 'openai_compatible' ? '私有化兼容接口' : 'Gemini 服务端通道'}（{overview.runtimeHealth.llmModel}）
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      防篡改审计记录 <span className="tabular-nums">{overview.runtimeHealth.auditCount}</span> 条
                    </p>
                  </div>
                  <div className="text-[13px] text-slate-500 pt-3 border-t border-slate-100 tabular-nums">
                    数据库状态：{overview.runtimeHealth.dbOk ? '正常（WAL 持久化）' : '异常'} · 迁移 {overview.runtimeHealth.latestMigration || '—'}
                  </div>
                </div>
              </div>

              {/* Real-Time Onboarding Readiness Checklist */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      企业 AI 中枢上线就绪度检查清单（基于当前真实库表与运行态计算）
                    </h3>
                    <p className="text-[13px] text-slate-600 mt-0.5">
                      按以下 5 步完成组织权限、知识规则、外部接口取数、专属技能与治理护栏配置，零代码落地企业自主智能体。
                    </p>
                  </div>
                  <span className="text-[13px] font-medium text-slate-700 tabular-nums">
                    已完全就绪 {(overview.onboardingChecklist || []).filter((i) => i.status === '已就绪').length} / {(overview.onboardingChecklist || []).length} 项
                  </span>
                </div>
                <div className="divide-y divide-slate-200">
                  {(overview.onboardingChecklist || []).map((step) => {
                    const actionLabel =
                      step.targetTab === 'organization'
                        ? '管理组织与角色'
                        : step.targetTab === 'knowledge'
                        ? '前往知识库中心'
                        : step.targetTab === 'integrations'
                        ? '配置连接器与查询模板'
                        : step.targetTab === 'skills'
                        ? '打开技能工厂'
                        : '配置治理与审批护栏';
                    return (
                      <div
                        key={step.key}
                        className="px-5 py-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                            <span className="text-sm font-semibold text-slate-900">{step.title}</span>
                            <span
                              className={`text-[13px] font-medium ${
                                step.status === '已就绪'
                                  ? 'text-emerald-700'
                                  : step.status === '部分配置'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {step.status === '部分配置' ? '部分配置（可继续完善）' : step.status}
                            </span>
                          </div>
                          <p className="text-[13px] text-slate-600">{step.summary}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (step.targetTab === 'knowledge') {
                              navigate('knowledge');
                            } else {
                              setActiveTab(step.targetTab);
                            }
                          }}
                          className="px-3.5 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0 self-start md:self-center"
                        >
                          {actionLabel} →
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* TAB 2: Declarative Enterprise Skill Studio */}
      {activeTab === 'skills' && (
        <div className="space-y-5">
          {/* Custom Enterprise Skills List */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  企业自建业务技能（声明式零代码扩展）
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  按本公司业务流程自由装配技能：绑定知识桶、审查规则、业务档案与执行指令；启用后「目标自主智能体」自动发现并按权限调用。
                </p>
              </div>
              <button
                type="button"
                disabled={!canManage}
                onClick={openCreateSkillModal}
                aria-haspopup="dialog"
                aria-expanded={editorOpen}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                <span>新建企业自定义技能</span>
              </button>
            </div>

            {customSkills.length === 0 ? (
              <div className="px-6 py-10 text-center space-y-3">
                <div className="text-sm font-medium text-slate-800">
                  暂未配置企业自建技能
                </div>
                <p className="text-[13px] text-slate-600 max-w-xl mx-auto">
                  不同企业的业务场景各不相同——系统不硬编码具体行业技能。您可以点击下方按钮，3 分钟配置出适合贵公司的「招标评分项核验」「供应商履约排查」「大额付款前复核」等专属技能，并当场沙箱试跑。
                </p>
                {canManage && (
                  <button
                    type="button"
                    onClick={openCreateSkillModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>立即创建第一个企业技能</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {customSkills.map((skill) => {
                  const isGloballyDisabled = policy?.disabledSkillNames.includes(skill.skillName);
                  const effectiveEnabled = skill.enabled && !isGloballyDisabled;
                  const skillInfo = catalog.find((c) => c.name === skill.skillName);
                  return (
                    <div
                      key={skill.id}
                      className="px-5 py-4 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className="text-sm font-semibold text-slate-900">{skill.displayName}</span>
                          <span
                            className={`text-[13px] font-medium ${
                              effectiveEnabled ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {effectiveEnabled ? '已启用' : '已停用'}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-[13px] text-slate-600">{skill.category}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span
                            className={`text-[13px] font-medium ${
                              skill.riskLevel === 'high' ? 'text-red-700' : 'text-slate-600'
                            }`}
                          >
                            {skill.riskLevel === 'high' ? '高风险（强制审批）' : '标准只读/研判'}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-[13px] text-slate-500 tabular-nums">
                            {skill.version} · 已调用 {skill.runCount} 次
                          </span>
                        </div>
                        <p className="text-[13px] text-slate-700">{skill.description}</p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-slate-500">
                          <span>执行模式：{executionModeLabel(skill.executionMode)}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span>
                            挂载知识：{skill.boundBuckets.length > 0 ? skill.boundBuckets.join('、') : '全部现行桶'}
                          </span>
                          {skill.boundProfileKinds.length > 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span>档案：{skill.boundProfileKinds.join('、')}</span>
                            </>
                          )}
                          {skill.boundRuleScenarios.length > 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span>红线场景：{skill.boundRuleScenarios.join('、')}</span>
                            </>
                          )}
                          {skill.boundActionTemplateIds && skill.boundActionTemplateIds.length > 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="text-blue-700 font-medium tabular-nums">
                                绑定外部取数模板 {skill.boundActionTemplateIds.length} 个
                              </span>
                            </>
                          )}
                          {skill.allowedRoleCodes.length > 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span>限定角色：{skill.allowedRoleCodes.join('、')}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={!canManage}
                          onClick={() =>
                            openSandboxDrawer(
                              skillInfo || {
                                name: skill.skillName,
                                displayName: skill.displayName,
                                category: skill.category,
                                description: skill.description,
                                riskLevel: skill.riskLevel,
                                requiresHumanApproval: skill.requiresHumanApproval,
                                source: 'custom',
                                inputFields: skill.inputFields,
                              }
                            )
                          }
                          aria-haspopup="dialog"
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>沙箱试运行</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canManage}
                          onClick={() => openEditSkillModal(skill)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>编辑</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canManage || busyKey === `toggle-${skill.id}`}
                          onClick={() => void handleToggleCustomSkillEnabled(skill)}
                          className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          {skill.enabled ? '停用' : '启用'}
                        </button>
                        <button
                          type="button"
                          disabled={!canManage || busyKey === `delete-${skill.id}`}
                          onClick={() => void handleDeleteCustomSkill(skill)}
                          aria-label={`删除技能 ${skill.displayName}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>删除</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Built-in Platform Foundation Skills */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                平台内置通用底座技能（可按企业策略启停与授权）
              </h3>
              <p className="text-[13px] text-slate-600 mt-0.5">
                系统内置的通用跨系统核对、知识检索、合规审查与文书直填原子能力；可在下方直接试运行或按公司治理策略停用。
              </p>
            </div>
            <div className="divide-y divide-slate-200">
              {builtinSkills.map((skill) => {
                const enabled = skill.enabled !== false;
                return (
                  <div
                    key={skill.name}
                    className="px-5 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-sm font-semibold text-slate-900">{skill.displayName}</span>
                        <span
                          className={`text-[13px] font-medium ${
                            enabled ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {enabled ? '已启用' : '已在治理策略停用'}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-[13px] text-slate-600">{skill.category}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={`text-[13px] ${
                            skill.requiresHumanApproval ? 'text-red-700 font-medium' : 'text-slate-500'
                          }`}
                        >
                          {skill.requiresHumanApproval ? '强制人工审批' : '自动只读/分析'}
                        </span>
                      </div>
                      <p className="text-[13px] text-slate-600">{skill.description}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={!canManage}
                        onClick={() => openSandboxDrawer(skill)}
                        aria-haspopup="dialog"
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>试运行</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canManage || busyKey === `builtin-${skill.name}`}
                        onClick={() => void handleToggleBuiltinSkillDisabled(skill.name, skill.displayName, enabled)}
                        className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                      >
                        {enabled ? '全局停用' : '恢复启用'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Agent Governance & Approval Policy */}
      {activeTab === 'governance' && (
        <div className="space-y-5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setGovernanceSubView('policy')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                governanceSubView === 'policy'
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>自主边界、审批红线与角色技能矩阵</span>
            </button>
            <button
              type="button"
              onClick={() => setGovernanceSubView('runtime_agents')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                governanceSubView === 'runtime_agents'
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Bot className="w-4 h-4" />
              <span>智能体执行调度与提炼规则库</span>
            </button>
          </div>

          {governanceSubView === 'policy' && policyDraft ? (
            <form onSubmit={handleSaveGovernancePolicy} className="space-y-5">
              {/* Execution Boundaries & Approval Redlines */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      目标自主智能体执行边界与人工审批门禁
                    </h3>
                    <p className="text-[13px] text-slate-600 mt-0.5">
                      以下配置直接注入目标自主智能体的多轮规划引擎与工具沙箱，控制智能体的自主深度与风控底线。
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={!canManage || busyKey === 'save-policy'}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{busyKey === 'save-policy' ? '保存中...' : '保存治理策略'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      最大自主规划轮次（1 ~ 5 轮）
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      disabled={!canManage}
                      value={policyDraft.maxAutonomousRounds}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          maxAutonomousRounds: Math.min(5, Math.max(1, Number(e.target.value) || 1)),
                        })
                      }
                      className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                    />
                    <span className="block text-[13px] text-slate-500">
                      控制智能体在发现新线索后最多自动追加排查的轮数。
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      单次任务最多调用技能数（1 ~ 8 次）
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      disabled={!canManage}
                      value={policyDraft.maxSkillsPerMission}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          maxSkillsPerMission: Math.min(8, Math.max(1, Number(e.target.value) || 1)),
                        })
                      }
                      className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                    />
                    <span className="block text-[13px] text-slate-500">
                      防止复杂目标无限递归调用外部接口或模型。
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      金额审批触发红线（万元）
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={100000}
                      step={5}
                      disabled={!canManage}
                      value={policyDraft.approvalAmountThresholdWan}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          approvalAmountThresholdWan: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                    />
                    <span className="block text-[13px] text-slate-500">
                      涉及合同/付款/预算达此金额及以上一律转为人工审批动作。
                    </span>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                  <label className="flex items-start gap-3 p-3.5 rounded-md border border-slate-200 hover:bg-slate-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={policyDraft.requireHumanApprovalForHighRisk}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          requireHumanApprovalForHighRisk: e.target.checked,
                        })
                      }
                      className="mt-1 h-4 w-4 accent-blue-700"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-[13px] font-semibold text-slate-900">
                        高风险技能与整改落单强制人工审批
                      </span>
                      <span className="block text-[13px] text-slate-600">
                        凡涉及建单整改、冻结付款或高风险标签技能，智能体仅生成提案等待人工点击批准。
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-3 p-3.5 rounded-md border border-slate-200 hover:bg-slate-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={policyDraft.requireHumanApprovalForExternalWrite}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          requireHumanApprovalForExternalWrite: e.target.checked,
                        })
                      }
                      className="mt-1 h-4 w-4 accent-blue-700"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-[13px] font-semibold text-slate-900">
                        外部系统消息与写回操作强制人工审批
                      </span>
                      <span className="block text-[13px] text-slate-600">
                        向钉钉、飞书、企微、ERP/OA 发起外发或写回动作必须经人工复核，且无凭据绝不伪造成功。
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-3 p-3.5 rounded-md border border-slate-200 hover:bg-slate-50/70 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canManage}
                      checked={policyDraft.enforceStrictEvidenceGrounding}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          enforceStrictEvidenceGrounding: e.target.checked,
                        })
                      }
                      className="mt-1 h-4 w-4 accent-blue-700"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-[13px] font-semibold text-slate-900">
                        严格证据溯源与反幻觉约束
                      </span>
                      <span className="block text-[13px] text-slate-600">
                        要求每条结论必须注明对应知识库制度、档案卡或台账来源，自动屏蔽已废止制度版本。
                      </span>
                    </span>
                  </label>

                  <div className="flex items-start gap-3 p-3.5 rounded-md border border-emerald-200 bg-emerald-50/60">
                    <Lock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="text-[13px] font-semibold text-emerald-900">
                        七要素入库硬门禁（系统不可关闭红线）
                      </div>
                      <div className="text-[13px] text-emerald-800">
                        任何经审批创建的任务若缺少责任人、日期、目标或验收标准，强制暂存「待确认」，严禁静默补默认值。
                      </div>
                    </div>
                  </div>
                </div>

                <label className="block space-y-1.5">
                  <span className="text-[13px] font-medium text-slate-800">
                    企业 AI 治理补充章程（自动注入目标自主智能体系统指令）
                  </span>
                  <textarea
                    rows={3}
                    disabled={!canManage}
                    value={policyDraft.governanceNotes}
                    onChange={(e) =>
                      setPolicyDraft({ ...policyDraft, governanceNotes: e.target.value })
                    }
                    placeholder="例如：涉及跨部门采购变更必须抄送法务与财务负责人；涉及国有单位投标资质缺失一律标记为高风险。"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                  />
                </label>
              </div>

              {/* Per-Role Skill Authorization Matrix */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    角色 — 业务技能授权矩阵（按角色控制智能体可调技能白名单）
                  </h3>
                  <p className="text-[13px] text-slate-600 mt-0.5">
                    勾选表示该角色在「目标自主智能体」中允许调度对应技能（企业高管默认拥有全部已启用技能权限）。修改后请点击上方「保存治理策略」。
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[13px] font-semibold text-slate-700">
                        <th className="px-4 py-3 whitespace-nowrap">业务技能</th>
                        {roles
                          .filter((r) => r.code !== 'EXECUTIVE')
                          .map((r) => (
                            <th key={r.id} className="px-3 py-3 text-center whitespace-nowrap">
                              {r.name}
                            </th>
                          ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-[13px]">
                      {catalog.map((skill) => (
                        <tr key={skill.name} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900">{skill.displayName}</div>
                            <div className="text-[13px] text-slate-500">
                              {skill.source === 'custom' ? '企业自建' : '系统内置'}
                              <span aria-hidden="true" className="mx-1 text-slate-300">·</span>
                              {skill.category}
                            </div>
                          </td>
                          {roles
                            .filter((r) => r.code !== 'EXECUTIVE')
                            .map((role) => {
                              const allowlist = policyDraft.roleSkillAllowlist[role.code];
                              const checked =
                                !allowlist || allowlist.length === 0
                                  ? true
                                  : allowlist.includes(skill.name);
                              return (
                                <td key={`${skill.name}-${role.id}`} className="px-3 py-2.5 text-center">
                                  <input
                                    type="checkbox"
                                    disabled={!canManage}
                                    checked={checked}
                                    aria-label={`授权 ${role.name} 使用 ${skill.displayName}`}
                                    onChange={() => toggleRoleSkillPermission(role.code, skill.name)}
                                    className="h-4 w-4 accent-blue-700 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                </td>
                              );
                            })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </form>
          ) : governanceSubView === 'runtime_agents' ? (
            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
                  正在加载智能体调度监控与提炼规则模块...
                </div>
              }
            >
              <LazyAgentsView />
            </Suspense>
          ) : null}
        </div>
      )}

      {/* TAB 4: Integrations, Declarative Action Templates & Workflows */}
      {activeTab === 'integrations' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIntegrationsSubView('action_templates')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                integrationsSubView === 'action_templates'
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Wrench className="w-4 h-4" />
              <span>外部查询与动作模板（零代码取数 · {actionTemplates.length}）</span>
            </button>
            <button
              type="button"
              onClick={() => setIntegrationsSubView('channels')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md border transition-colors whitespace-nowrap ${
                integrationsSubView === 'channels'
                  ? 'bg-blue-700 text-white border-blue-700'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Plug className="w-4 h-4" />
              <span>连接器通道、Webhook 与同步工作流</span>
            </button>
          </div>

          {integrationsSubView === 'action_templates' ? (
            <ConnectorActionTemplatesPanel
              canManage={canManage}
              sources={sources}
              templates={actionTemplates}
              onRefresh={loadAll}
              onSuccess={showSuccess}
              onError={showError}
            />
          ) : (
            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
                  正在加载外部连接器与业务流程模块...
                </div>
              }
            >
              <LazyIntegrationsView />
            </Suspense>
          )}
        </div>
      )}

      {/* TAB 5: Organization, RBAC & Audit (Embedded Unified Entry) */}
      {activeTab === 'organization' && (
        <Suspense
          fallback={
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
              正在加载组织架构、角色权限与审计模块...
            </div>
          }
        >
          <LazyOrganizationView />
        </Suspense>
      )}

      {/* Custom Skill Studio Create / Edit Modal */}
      <NativeDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={skillForm.id ? '编辑企业自定义业务技能' : '新建企业自定义业务技能'}
        className="max-w-3xl max-h-[88dvh] overflow-y-auto rounded-lg bg-white border border-slate-200 p-0"
      >
        <form onSubmit={handleSaveSkill} className="divide-y divide-slate-200">
          <div className="px-6 py-4 flex items-center justify-between gap-4 sticky top-0 bg-white z-10 border-b border-slate-200">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                {skillForm.id ? '编辑企业自定义业务技能' : '新建企业自定义业务技能'}
              </h3>
              <p className="text-[13px] text-slate-600 mt-0.5">
                通过声明式配置挂载知识库、规则与执行模式，保存后无需发版即可被目标自主智能体调用。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              aria-label="关闭弹窗"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-6 space-y-5">
            {!skillForm.id && (
              <div className="space-y-2">
                <div className="text-[13px] font-medium text-slate-700">
                  快速参考配置样例（一键预填表单，可按本公司实际情况任意修改）：
                </div>
                <div className="flex flex-wrap gap-2">
                  {STARTER_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => applyStarterPreset(p.state)}
                      className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Basic Metadata */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">技能名称 *</span>
                <input
                  type="text"
                  required
                  value={skillForm.displayName}
                  onChange={(e) => setSkillForm({ ...skillForm, displayName: e.target.value })}
                  placeholder="例如：招标评分项与资质原件核验"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">
                  技能唯一标识（选填，留空自动生成）
                </span>
                <input
                  type="text"
                  disabled={Boolean(skillForm.id)}
                  value={skillForm.slug}
                  onChange={(e) => setSkillForm({ ...skillForm, slug: e.target.value })}
                  placeholder="例如：bid_score_verify（小写字母与下划线）"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">业务分类</span>
                <select
                  value={skillForm.category}
                  onChange={(e) =>
                    setSkillForm({
                      ...skillForm,
                      category: e.target.value as EnterpriseCustomSkill['category'],
                    })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {SKILL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">归属部门范围</span>
                <select
                  value={skillForm.departmentId}
                  onChange={(e) => setSkillForm({ ...skillForm, departmentId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">全企业通用</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      仅限 {d.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[13px] font-medium text-slate-800">
                业务用途说明（目标自主智能体据此决定何时调用本技能）*
              </span>
              <textarea
                rows={2}
                required
                value={skillForm.description}
                onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })}
                placeholder="用自然语言写清楚：这个技能解决什么业务问题、在什么场景下应该被调用。"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </label>

            {/* Execution Mode & Risk */}
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-slate-800">执行引擎模式 *</span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {EXECUTION_MODE_OPTIONS.map((opt) => {
                  const selected = skillForm.executionMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        setSkillForm({
                          ...skillForm,
                          executionMode: opt.value,
                          riskLevel: opt.value === 'proposed_action_guard' ? 'high' : skillForm.riskLevel,
                          requiresHumanApproval:
                            opt.value === 'proposed_action_guard' ? true : skillForm.requiresHumanApproval,
                        })
                      }
                      className={`p-3 rounded-md border text-left transition-colors ${
                        selected
                          ? 'border-blue-700 bg-blue-50/70'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[13px] font-semibold text-slate-900">{opt.label}</div>
                      <div className="text-[13px] text-slate-600 mt-1">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Knowledge & Context Bindings */}
            <div className="space-y-4 pt-2 border-t border-slate-100">
              <div className="text-sm font-semibold text-slate-900">数据与知识库挂载范围</div>

              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-slate-700">
                  绑定知识库分类（不选则检索全部现行有效文档，自动屏蔽废止版）
                </span>
                <div className="flex flex-wrap gap-2">
                  {KNOWLEDGE_BUCKETS.map((b) => {
                    const active = skillForm.boundBuckets.includes(b);
                    return (
                      <button
                        key={b}
                        type="button"
                        onClick={() =>
                          setSkillForm({
                            ...skillForm,
                            boundBuckets: toggleArrayValue(skillForm.boundBuckets, b),
                          })
                        }
                        className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                          active
                            ? 'bg-blue-50 text-blue-700 border-blue-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {b}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-slate-700">
                  绑定审查红线场景（拉取该场景已启用的自然语言审查规则）
                </span>
                <div className="flex flex-wrap gap-2">
                  {RULE_SCENARIOS.map((sc) => {
                    const active = skillForm.boundRuleScenarios.includes(sc);
                    return (
                      <button
                        key={sc}
                        type="button"
                        onClick={() =>
                          setSkillForm({
                            ...skillForm,
                            boundRuleScenarios: toggleArrayValue(skillForm.boundRuleScenarios, sc),
                          })
                        }
                        className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                          active
                            ? 'bg-blue-50 text-blue-700 border-blue-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {sc}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-slate-700">
                  绑定企业业务档案类型（自动执行口头简称别名识别与历史踩坑预警）
                </span>
                <div className="flex flex-wrap gap-2">
                  {PROFILE_KINDS.map((k) => {
                    const active = skillForm.boundProfileKinds.includes(k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() =>
                          setSkillForm({
                            ...skillForm,
                            boundProfileKinds: toggleArrayValue(skillForm.boundProfileKinds, k),
                          })
                        }
                        className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                          active
                            ? 'bg-blue-50 text-blue-700 border-blue-600'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {k}
                      </button>
                    );
                  })}
                </div>
              </div>

              {skillForm.executionMode === 'template_drafting' && (
                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">
                    绑定标准文书模板
                  </span>
                  <select
                    value={skillForm.boundTemplateId}
                    onChange={(e) => setSkillForm({ ...skillForm, boundTemplateId: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="">自动选用知识库最新现行模板</option>
                    {templates
                      .filter((t) => t.status === '现行有效')
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}（{t.docType} · {t.version}）
                        </option>
                      ))}
                  </select>
                </label>
              )}

              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-slate-700">
                  绑定外部连接器查询 / 动作模板（执行本技能时自动按模板拉取外部系统实时数据；写入动作默认拦截待审批）
                </span>
                {actionTemplates.length === 0 ? (
                  <p className="text-[13px] text-slate-500">
                    暂无已配置的连接器查询模板。可前往「连接器与流程 → 外部查询与动作模板」零代码新建后再回来绑定。
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {actionTemplates.map((tpl) => {
                      const active = skillForm.boundActionTemplateIds.includes(tpl.id);
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() =>
                            setSkillForm({
                              ...skillForm,
                              boundActionTemplateIds: toggleArrayValue(
                                skillForm.boundActionTemplateIds,
                                tpl.id
                              ),
                            })
                          }
                          className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors text-left ${
                            active
                              ? 'bg-blue-50 text-blue-700 border-blue-600'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {tpl.displayName}（{tpl.actionKind === 'write_action' ? '受控写入' : '只读查询'}）
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <label className="inline-flex items-center gap-2.5 text-[13px] text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={skillForm.includeLedgerContext}
                  onChange={(e) =>
                    setSkillForm({ ...skillForm, includeLedgerContext: e.target.checked })
                  }
                  className="h-4 w-4 accent-blue-700"
                />
                <span>同时挂载当前授权范围的在途项目与延期/阻塞任务台账</span>
              </label>
            </div>

            {/* Dynamic Input Fields */}
            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">技能输入参数定义</span>
                <button
                  type="button"
                  onClick={() =>
                    setSkillForm({
                      ...skillForm,
                      inputFields: [
                        ...skillForm.inputFields,
                        { key: `param_${skillForm.inputFields.length + 1}`, label: '', required: false, placeholder: '' },
                      ],
                    })
                  }
                  className="text-[13px] font-medium text-blue-700 hover:text-blue-800"
                >
                  + 添加参数字段
                </button>
              </div>
              <div className="space-y-2">
                {skillForm.inputFields.map((field, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={field.key}
                      onChange={(e) => {
                        const next = skillForm.inputFields.map((item, i) =>
                          i === idx ? { ...item, key: e.target.value } : item
                        );
                        setSkillForm({ ...skillForm, inputFields: next });
                      }}
                      placeholder="参数键名"
                      className="col-span-3 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      value={field.label}
                      onChange={(e) => {
                        const next = skillForm.inputFields.map((item, i) =>
                          i === idx ? { ...item, label: e.target.value } : item
                        );
                        setSkillForm({ ...skillForm, inputFields: next });
                      }}
                      placeholder="中文名称（如：供应商名称）"
                      className="col-span-4 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <input
                      type="text"
                      value={field.placeholder || ''}
                      onChange={(e) => {
                        const next = skillForm.inputFields.map((item, i) =>
                          i === idx ? { ...item, placeholder: e.target.value } : item
                        );
                        setSkillForm({ ...skillForm, inputFields: next });
                      }}
                      placeholder="填写提示"
                      className="col-span-3 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                    />
                    <label className="col-span-1 inline-flex items-center justify-center gap-1 text-[13px] text-slate-600">
                      <input
                        type="checkbox"
                        checked={field.required}
                        onChange={(e) => {
                          const next = skillForm.inputFields.map((item, i) =>
                            i === idx ? { ...item, required: e.target.checked } : item
                          );
                          setSkillForm({ ...skillForm, inputFields: next });
                        }}
                        className="h-3.5 w-3.5 accent-blue-700"
                      />
                      <span>必填</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSkillForm({
                          ...skillForm,
                          inputFields: skillForm.inputFields.filter((_, i) => i !== idx),
                        })
                      }
                      aria-label="移除该参数"
                      className="col-span-1 p-1.5 text-slate-400 hover:text-red-700 justify-self-center"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Business Instructions & Risk/Role Settings */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">
                  业务核查/分析指令（大白话写清判断标准与注意事项）
                </span>
                <textarea
                  rows={3}
                  value={skillForm.instructions}
                  onChange={(e) => setSkillForm({ ...skillForm, instructions: e.target.value })}
                  placeholder="例如：优先核对公司现行有效资质证照与近三年合同业绩原件，若出现缺失或废止文档立即标注高风险并给出补件动作建议。"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[13px] font-medium text-slate-800">
                  输出结构与要点要求（选填）
                </span>
                <input
                  type="text"
                  value={skillForm.outputRequirements}
                  onChange={(e) => setSkillForm({ ...skillForm, outputRequirements: e.target.value })}
                  placeholder="例如：分条列出符合项、缺项清单、对应制度依据和整改责任人建议"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>

              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="inline-flex items-center gap-2 text-[13px] text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skillForm.riskLevel === 'high'}
                    disabled={skillForm.executionMode === 'proposed_action_guard'}
                    onChange={(e) =>
                      setSkillForm({
                        ...skillForm,
                        riskLevel: e.target.checked ? 'high' : 'standard',
                        requiresHumanApproval: e.target.checked ? true : skillForm.requiresHumanApproval,
                      })
                    }
                    className="h-4 w-4 accent-blue-700"
                  />
                  <span>标记为高风险技能（触发强制人工审批门禁）</span>
                </label>

                <label className="inline-flex items-center gap-2 text-[13px] text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skillForm.enabled}
                    onChange={(e) => setSkillForm({ ...skillForm, enabled: e.target.checked })}
                    className="h-4 w-4 accent-blue-700"
                  />
                  <span>保存后立即启用并开放给目标自主智能体</span>
                </label>
              </div>
            </div>
          </div>

          <div className="px-6 py-4 bg-slate-50 flex items-center justify-end gap-2.5 sticky bottom-0 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'save-skill'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
            >
              {busyKey === 'save-skill' ? '保存中...' : skillForm.id ? '保存技能配置' : '创建并注册技能'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* Sandbox Dry-Run Drawer */}
      <NativeDialog
        open={Boolean(sandboxSkill)}
        onClose={() => setSandboxSkill(null)}
        variant="drawer-right"
        closedBy="any"
        ariaLabel="业务技能沙箱试运行"
        className="max-w-xl bg-white border-l border-slate-200 flex flex-col p-0"
      >
        {sandboxSkill && (
          <div className="flex flex-col h-dvh">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900 truncate">
                  沙箱试运行 · {sandboxSkill.displayName}
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  直接读取当前企业真实知识库、档案与台账执行验证，并记录审计轨迹。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSandboxSkill(null)}
                aria-label="关闭试运行抽屉"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <form onSubmit={handleRunSandbox} className="space-y-4">
                {Object.keys(sandboxInputs).map((key) => {
                  const fieldDef = sandboxSkill.inputFields?.find((f) => f.key === key);
                  const label = fieldDef?.label || (key === 'query' ? '测试检索词或业务文本' : key === 'keyword' ? '项目/合同关键词' : key);
                  return (
                    <label key={key} className="block space-y-1">
                      <span className="text-[13px] font-medium text-slate-800">
                        {label}
                        {fieldDef?.required ? ' *' : ''}
                      </span>
                      <textarea
                        rows={2}
                        value={sandboxInputs[key] || ''}
                        onChange={(e) =>
                          setSandboxInputs((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        placeholder={fieldDef?.placeholder || '输入测试业务场景或关键词'}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </label>
                  );
                })}

                <button
                  type="submit"
                  disabled={busyKey === 'sandbox-run'}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  <span>{busyKey === 'sandbox-run' ? '沙箱执行中...' : '立即试运行'}</span>
                </button>
              </form>

              {sandboxResult && (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-200">
                  <div className="px-4 py-3 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <span
                      className={`inline-flex items-center gap-1.5 font-semibold ${
                        sandboxResult.status === 'succeeded' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {sandboxResult.status === 'succeeded' ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Activity className="w-4 h-4" />
                      )}
                      <span>{sandboxResult.status === 'succeeded' ? '试运行成功' : '试运行失败'}</span>
                    </span>
                    <span className="text-slate-600 tabular-nums">
                      耗时 {sandboxResult.durationMs}ms · 命中证据 {sandboxResult.evidenceCount} 条
                    </span>
                  </div>
                  <div className="p-4 space-y-3 text-[13px]">
                    <div>
                      <div className="font-semibold text-slate-800 mb-1">执行摘要</div>
                      <p className="text-slate-700 leading-relaxed">{sandboxResult.summary}</p>
                    </div>
                    {sandboxResult.evidenceRefs.length > 0 && (
                      <div>
                        <div className="font-semibold text-slate-800 mb-1">命中依据来源</div>
                        <ul className="list-disc pl-5 space-y-1 text-slate-700">
                          {sandboxResult.evidenceRefs.map((ref, idx) => (
                            <li key={idx}>{ref}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div>
                      <div className="font-semibold text-slate-800 mb-1">结构化返回详情</div>
                      <pre className="p-3 bg-slate-50 border border-slate-200 rounded-md text-[13px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
                        {JSON.stringify(sandboxResult.data, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
