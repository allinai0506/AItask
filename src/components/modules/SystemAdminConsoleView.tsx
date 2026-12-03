import {
  Activity,
  ArrowRight,
  Bot,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  Edit3,
  ExternalLink,
  FileText,
  Lock,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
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
import { TencentMeetingConfigPanel } from './TencentMeetingConfigPanel';

const LazyIntegrationsView = lazy(() =>
  import('./IntegrationsView').then((m) => ({ default: m.IntegrationsView }))
);
const LazyOrganizationView = lazy(() =>
  import('./OrganizationView').then((m) => ({ default: m.OrganizationView }))
);
const LazyAgentsView = lazy(() =>
  import('./AgentsView').then((m) => ({ default: m.AgentsView }))
);

type AdminSection =
  | 'setup'
  | 'skills'
  | 'governance'
  | 'agents'
  | 'tencent_meeting'
  | 'action_templates'
  | 'channels'
  | 'organization';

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
  shortLabel: string;
  label: string;
  desc: string;
  tag: string;
  icon: typeof Search;
}> = [
  {
    value: 'knowledge_evidence_check',
    shortLabel: '查知识与档案',
    label: '查企业知识与档案（无需大模型）',
    desc: '按绑定知识库、业务档案与红线规则做精准核对，零幻觉，不消耗大模型额度。',
    tag: '最常用',
    icon: Search,
  },
  {
    value: 'llm_grounded_analysis',
    shortLabel: 'AI 结合知识研判',
    label: 'AI 结合企业知识深度研判',
    desc: '先拉取现行制度、档案与台账作为依据，再由大模型按您的要求做分析总结。',
    tag: '需配置大模型',
    icon: Sparkles,
  },
  {
    value: 'template_drafting',
    shortLabel: '套模板起草文书',
    label: '套公司标准模板起草文书',
    desc: '读取企业现行模板和真实家底信息直填生成文书底稿并归档。',
    tag: '合规零幻觉',
    icon: FileText,
  },
  {
    value: 'connector_action_query',
    shortLabel: 'ERP/OA 实时查数',
    label: '调 ERP / OA 实时查数并核验',
    desc: '直接调用已配置的外部查询接口读取实时余额、审批状态或单据并对照规则核查。',
    tag: '跨系统联动',
    icon: Database,
  },
  {
    value: 'proposed_action_guard',
    shortLabel: '发起高风险审批',
    label: '发起高风险审批提案（强制人审）',
    desc: '生成待人工审批的整改任务或冻结/预警提案，必须经人工确认与七要素校验。',
    tag: '强管控',
    icon: ShieldAlert,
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
  inputFields: [
    { key: 'query', label: '要核查的对象或关键词', required: true, placeholder: '输入项目名、客户名、单据号或条款摘要' },
  ],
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

const QUICK_SKILL_TEMPLATES: Array<{
  id: string;
  title: string;
  modeTag: string;
  summary: string;
  state: Partial<SkillFormState>;
}> = [
  {
    id: 'bid_score',
    title: '招标评分与资质核验',
    modeTag: '查知识与档案',
    summary: '核对公司家底证照与历史业绩原件，自动标出废标缺项风险。',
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
    id: 'supplier_risk',
    title: '供应商履约异常排查',
    modeTag: '查知识与档案 · 联台账',
    summary: '结合供应商历史踩坑记录、采购红线与在途延期任务评估履约风险。',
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
    id: 'payment_guard',
    title: '大额付款前合规复核',
    modeTag: '高风险审批提案',
    summary: '核查付款比例与质保金红线，自动生成强制人工审批提案。',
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
  {
    id: 'blank',
    title: '从空白自定义技能',
    modeTag: '自由搭配',
    summary: '按贵司独特业务场景，3 步选定运行方式、数据来源和执行要求。',
    state: EMPTY_SKILL_FORM,
  },
];

interface GovernancePreset {
  id: string;
  name: string;
  tag: string;
  desc: string;
  values: {
    maxAutonomousRounds: number;
    maxSkillsPerMission: number;
    approvalAmountThresholdWan: number;
    requireHumanApprovalForHighRisk: boolean;
    requireHumanApprovalForExternalWrite: boolean;
    enforceStrictEvidenceGrounding: boolean;
  };
}

const GOVERNANCE_PRESETS: GovernancePreset[] = [
  {
    id: 'balanced',
    name: '稳健合规（推荐）',
    tag: '多数企业适用',
    desc: '兼顾效率与风控：最多 4 轮深挖，≥ 50 万元及外部写入强制人工把关。',
    values: {
      maxAutonomousRounds: 4,
      maxSkillsPerMission: 6,
      approvalAmountThresholdWan: 50,
      requireHumanApprovalForHighRisk: true,
      requireHumanApprovalForExternalWrite: true,
      enforceStrictEvidenceGrounding: true,
    },
  },
  {
    id: 'strict',
    name: '严格风控',
    tag: '财务 / 法务 / 招投标优先',
    desc: '最小自主探索范围：最多 3 轮深挖，≥ 10 万元即触发人工复核，严格溯源。',
    values: {
      maxAutonomousRounds: 3,
      maxSkillsPerMission: 4,
      approvalAmountThresholdWan: 10,
      requireHumanApprovalForHighRisk: true,
      requireHumanApprovalForExternalWrite: true,
      enforceStrictEvidenceGrounding: true,
    },
  },
  {
    id: 'agile',
    name: '高效协同',
    tag: '内部高频排查提效',
    desc: '允许智能体多轮深挖（最多 6 轮、8 技能），仅 ≥ 100 万元与外部写入需人审。',
    values: {
      maxAutonomousRounds: 6,
      maxSkillsPerMission: 8,
      approvalAmountThresholdWan: 100,
      requireHumanApprovalForHighRisk: true,
      requireHumanApprovalForExternalWrite: true,
      enforceStrictEvidenceGrounding: true,
    },
  },
];

function executionModeShortLabel(mode?: CustomSkillExecutionMode): string {
  const found = EXECUTION_MODE_OPTIONS.find((m) => m.value === mode);
  return found ? found.shortLabel : '平台内置能力';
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

interface PolicyDraftState {
  maxAutonomousRounds: number;
  maxSkillsPerMission: number;
  approvalAmountThresholdWan: number;
  requireHumanApprovalForHighRisk: boolean;
  requireHumanApprovalForExternalWrite: boolean;
  enforceStrictEvidenceGrounding: boolean;
  disabledSkillNames: string[];
  roleSkillAllowlist: Record<string, string[]>;
  governanceNotes: string;
}

function arePolicyDraftsEqual(policy: AgentGovernancePolicy | null, draft: PolicyDraftState | null): boolean {
  if (!policy || !draft) return true;
  if (
    policy.maxAutonomousRounds !== draft.maxAutonomousRounds ||
    policy.maxSkillsPerMission !== draft.maxSkillsPerMission ||
    policy.approvalAmountThresholdWan !== draft.approvalAmountThresholdWan ||
    policy.requireHumanApprovalForHighRisk !== draft.requireHumanApprovalForHighRisk ||
    policy.requireHumanApprovalForExternalWrite !== draft.requireHumanApprovalForExternalWrite ||
    policy.enforceStrictEvidenceGrounding !== draft.enforceStrictEvidenceGrounding ||
    policy.governanceNotes !== draft.governanceNotes
  ) {
    return false;
  }
  const aDisabled = [...policy.disabledSkillNames].sort().join(',');
  const bDisabled = [...draft.disabledSkillNames].sort().join(',');
  if (aDisabled !== bDisabled) return false;

  const aKeys = Object.keys(policy.roleSkillAllowlist).sort();
  const bKeys = Object.keys(draft.roleSkillAllowlist).sort();
  if (aKeys.join(',') !== bKeys.join(',')) return false;
  for (const k of aKeys) {
    const aVal = [...(policy.roleSkillAllowlist[k] || [])].sort().join(',');
    const bVal = [...(draft.roleSkillAllowlist[k] || [])].sort().join(',');
    if (aVal !== bVal) return false;
  }
  return true;
}

export function SystemAdminConsoleView() {
  const navigate = useAppStore((s) => s.navigate);
  const currentPermissions = useAppStore((s) => s.permissions);
  const roles = useAppStore((s) => s.roles);
  const departments = useAppStore((s) => s.departments);
  const sources = useAppStore((s) => s.sources);

  const canManage = currentPermissions.includes('org:manage');

  const [activeSection, setActiveSection] = useState<AdminSection>('setup');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [overview, setOverview] = useState<PlatformAdminOverview | null>(null);
  const [catalog, setCatalog] = useState<EnterpriseSkillInfo[]>([]);
  const [customSkills, setCustomSkills] = useState<EnterpriseCustomSkill[]>([]);
  const [actionTemplates, setActionTemplates] = useState<ConnectorActionTemplate[]>([]);
  const [policy, setPolicy] = useState<AgentGovernancePolicy | null>(null);
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>([]);

  // Skills filter & search
  const [skillFilter, setSkillFilter] = useState<'all' | 'custom' | 'builtin'>('all');
  const [skillQuery, setSkillQuery] = useState('');
  const [confirmDeleteSkillId, setConfirmDeleteSkillId] = useState<string | null>(null);

  // 3-Step Guided Skill Wizard state
  const [editorOpen, setEditorOpen] = useState(false);
  const [skillWizardStep, setSkillWizardStep] = useState<1 | 2 | 3>(1);
  const [showSkillAdvanced, setShowSkillAdvanced] = useState(false);
  const [showOptionalConnectors, setShowOptionalConnectors] = useState(false);
  const [skillForm, setSkillForm] = useState<SkillFormState>(EMPTY_SKILL_FORM);

  // Sandbox dry-run drawer state
  const [sandboxSkill, setSandboxSkill] = useState<EnterpriseSkillInfo | null>(null);
  const [sandboxInputs, setSandboxInputs] = useState<Record<string, string>>({});
  const [sandboxResult, setSandboxResult] = useState<SandboxTestResult | null>(null);
  const [showSandboxRawJson, setShowSandboxRawJson] = useState(false);

  // Governance policy editable draft
  const [policyDraft, setPolicyDraft] = useState<PolicyDraftState | null>(null);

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

  const buildDraftFromPolicy = (gov: AgentGovernancePolicy): PolicyDraftState => ({
    maxAutonomousRounds: gov.maxAutonomousRounds,
    maxSkillsPerMission: gov.maxSkillsPerMission,
    approvalAmountThresholdWan: gov.approvalAmountThresholdWan,
    requireHumanApprovalForHighRisk: gov.requireHumanApprovalForHighRisk,
    requireHumanApprovalForExternalWrite: gov.requireHumanApprovalForExternalWrite,
    enforceStrictEvidenceGrounding: gov.enforceStrictEvidenceGrounding,
    disabledSkillNames: [...gov.disabledSkillNames],
    roleSkillAllowlist: Object.fromEntries(
      Object.entries(gov.roleSkillAllowlist).map(([k, v]) => [k, [...v]])
    ),
    governanceNotes: gov.governanceNotes,
  });

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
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
        apiRequest<{ items: ConnectorActionTemplate[] }>('/admin/platform/action-templates').catch(
          () => ({ items: [] })
        ),
      ]);
      setOverview(ov);
      setCatalog(skillResp.catalog || []);
      setCustomSkills(skillResp.customSkills || []);
      setActionTemplates(actionResp.items || []);
      setPolicy(gov);
      setTemplates(tplResp.templates || []);
      setPolicyDraft(buildDraftFromPolicy(gov));
    } catch (err) {
      if (!opts?.silent) showError(err);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const isPolicyDirty = useMemo(
    () => !arePolicyDraftsEqual(policy, policyDraft),
    [policy, policyDraft]
  );

  // Skill wizard openers
  const openCreateSkillWizard = (preset?: Partial<SkillFormState>) => {
    const base: SkillFormState = {
      ...EMPTY_SKILL_FORM,
      ...(preset || {}),
      id: null,
      inputFields: (preset?.inputFields || EMPTY_SKILL_FORM.inputFields).map((f) => ({ ...f })),
      boundBuckets: [...(preset?.boundBuckets || EMPTY_SKILL_FORM.boundBuckets)],
      boundRuleScenarios: [...(preset?.boundRuleScenarios || [])],
      boundProfileKinds: [...(preset?.boundProfileKinds || [])],
      boundActionTemplateIds: [...(preset?.boundActionTemplateIds || [])],
      allowedRoleCodes: [...(preset?.allowedRoleCodes || [])],
    };
    setSkillForm(base);
    setSkillWizardStep(1);
    setShowSkillAdvanced(false);
    setShowOptionalConnectors(base.boundActionTemplateIds.length > 0);
    setEditorOpen(true);
  };

  const openEditSkillWizard = (skill: EnterpriseCustomSkill) => {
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
    setSkillWizardStep(1);
    setShowSkillAdvanced(false);
    setShowOptionalConnectors((skill.boundActionTemplateIds || []).length > 0);
    setEditorOpen(true);
  };

  const toggleArrayValue = <T,>(arr: T[], value: T): T[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  const canProceedSkillStep1 = Boolean(
    skillForm.displayName.trim() && skillForm.description.trim()
  );

  const handleSaveSkill = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    if (skillWizardStep < 3) {
      if (skillWizardStep === 1 && !canProceedSkillStep1) return;
      setSkillWizardStep((prev) => (prev === 1 ? 2 : 3));
      return;
    }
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
        const updated = await apiRequest<EnterpriseCustomSkill>(
          `/admin/platform/skills/${skillForm.id}`,
          { method: 'PATCH', body: payload }
        );
        showSuccess(`已更新技能「${updated.displayName}」，目标自主智能体将实时按新配置运行`);
      } else {
        const created = await apiRequest<EnterpriseCustomSkill>('/admin/platform/skills', {
          method: 'POST',
          body: payload,
        });
        showSuccess(`已上线技能「${created.displayName}」，目标自主智能体已自动纳入技能池`);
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
      showSuccess(`已${skill.enabled ? '停用' : '启用'}技能「${skill.displayName}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleBuiltinSkillDisabled = async (
    skillName: string,
    displayName: string,
    currentlyEnabled: boolean
  ) => {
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
      showSuccess(`已${currentlyEnabled ? '停用' : '恢复启用'}平台技能「${displayName}」`);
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
      setConfirmDeleteSkillId(null);
      await loadAll();
      showSuccess(`已删除技能「${skill.displayName}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openSandboxDrawer = (skill: EnterpriseSkillInfo) => {
    setSandboxSkill(skill);
    setSandboxResult(null);
    setShowSandboxRawJson(false);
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

  const handleSaveGovernancePolicy = async (e?: FormEvent) => {
    if (e) e.preventDefault();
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
      showSuccess('已保存安全护栏与审批策略，新规则已实时生效');
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const applyGovernancePreset = (preset: GovernancePreset) => {
    if (!policyDraft || !canManage) return;
    setPolicyDraft({
      ...policyDraft,
      ...preset.values,
    });
    showSuccess(`已套用「${preset.name}」参数，请点击底部「保存并立即生效」正式启用`);
  };

  const toggleRoleSkillPermission = (roleCode: string, skillName: string) => {
    if (!policyDraft) return;
    const allSkillNames = catalog.map((s) => s.name);
    const current = policyDraft.roleSkillAllowlist[roleCode];
    const baseSet = new Set<string>(current !== undefined ? current : allSkillNames);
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

  const setRoleSkillsBatch = (roleCode: string, mode: 'all' | 'safe_only' | 'none') => {
    if (!policyDraft) return;
    const nextMap = { ...policyDraft.roleSkillAllowlist };
    if (mode === 'all') {
      delete nextMap[roleCode];
    } else if (mode === 'safe_only') {
      nextMap[roleCode] = catalog.filter((s) => s.riskLevel !== 'high').map((s) => s.name);
    } else {
      nextMap[roleCode] = [];
    }
    setPolicyDraft({
      ...policyDraft,
      roleSkillAllowlist: nextMap,
    });
  };

  // Unified skill rows for easy scanning & filtering
  const customSkillMap = useMemo(
    () => new Map(customSkills.map((s) => [s.id, s])),
    [customSkills]
  );

  const unifiedSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return catalog.filter((item) => {
      const isCustom = item.source === 'custom';
      if (skillFilter === 'custom' && !isCustom) return false;
      if (skillFilter === 'builtin' && isCustom) return false;
      if (!q) return true;
      return `${item.displayName} ${item.description} ${item.category}`.toLowerCase().includes(q);
    });
  }, [catalog, skillFilter, skillQuery]);

  const builtinCount = useMemo(() => catalog.filter((s) => s.source !== 'custom').length, [catalog]);
  const enabledTotalSkills = useMemo(() => {
    const disabledSet = new Set(policy?.disabledSkillNames || []);
    return catalog.filter((s) => {
      if (s.source === 'custom') return s.enabled !== false;
      return !disabledSet.has(s.name);
    }).length;
  }, [catalog, policy]);

  // 5-Step Guided Setup Roadmap derived cleanly from real overview data
  const setupSteps = useMemo(() => {
    const checklistMap = new Map((overview?.onboardingChecklist || []).map((c) => [c.targetTab, c]));
    const orgStatus = checklistMap.get('organization')?.status || '已就绪';
    const knowledgeStatus = checklistMap.get('knowledge')?.status || '部分配置';
    const connectorStatus = checklistMap.get('integrations')?.status || '待配置';
    const skillStatus =
      (overview?.skills.customEnabledCount || 0) > 0
        ? '已就绪'
        : checklistMap.get('skills')?.status || '部分配置';
    const govStatus = checklistMap.get('governance')?.status || '已就绪';

    return [
      {
        step: 1,
        title: '确认组织架构与岗位角色',
        why: '明确各部门成员和岗位权限，确保 AI 只在授权范围内读取与操作数据。',
        status: orgStatus,
        metric: overview
          ? `${overview.organization.departmentCount} 个部门 · ${overview.organization.activeUserCount} 名成员 · ${overview.organization.roleCount} 个角色`
          : '加载中...',
        primaryAction: { label: '管理部门与角色', onClick: () => setActiveSection('organization') },
      },
      {
        step: 2,
        title: '导入企业制度、档案与审查红线',
        why: '让 AI 审合同、核资质、写文书时只认公司现行有效文件，自动避开历史踩坑点。',
        status: knowledgeStatus,
        metric: overview
          ? `${overview.knowledge.activeDocumentCount} 份现行制度 · ${overview.knowledge.profileCount} 份业务档案 · ${overview.knowledge.activeRuleCount} 条审查红线`
          : '加载中...',
        primaryAction: { label: '去维护知识库', onClick: () => navigate('knowledge') },
      },
      {
        step: 3,
        title: '接通 ERP / OA 通道与外部取数接口',
        why: '配置外部系统的网关地址和取数模板，让 AI 能实时查余额、查合同审批进度。',
        status: connectorStatus,
        metric: overview
          ? `已实连 ${overview.connectors.liveConfiguredCount}/${overview.connectors.totalCount} 个系统 · ${overview.connectors.actionTemplateTotalCount} 个取数模板`
          : '加载中...',
        primaryAction: { label: '配置取数模板', onClick: () => setActiveSection('action_templates') },
        secondaryAction: { label: '管理连接器通道', onClick: () => setActiveSection('channels') },
      },
      {
        step: 4,
        title: '装配企业专属业务技能',
        why: '把贵司高频的资质核验、供应商排查、付款复核打包成标准技能，一键开放给智能体。',
        status: skillStatus,
        metric: overview
          ? `平台内置 ${overview.skills.builtinCount} 项 · 企业自建启用 ${overview.skills.customEnabledCount} 项`
          : '加载中...',
        primaryAction: {
          label: '直接新建技能',
          onClick: () => {
            setActiveSection('skills');
            if (canManage) openCreateSkillWizard();
          },
        },
        secondaryAction: { label: '管理全部技能', onClick: () => setActiveSection('skills') },
      },
      {
        step: 5,
        title: '设定 AI 安全护栏与审批红线',
        why: '规定大额审批金额门槛、高风险人工把关，以及不同岗位分别可以调用哪些技能。',
        status: govStatus,
        metric: overview
          ? `审批门槛 ≥ ${overview.governance.approvalAmountThresholdWan} 万元 · 最多 ${overview.governance.maxAutonomousRounds} 轮自主深挖`
          : '加载中...',
        primaryAction: { label: '设置安全护栏', onClick: () => setActiveSection('governance') },
      },
    ];
  }, [overview, canManage, navigate]);

  const readyStepCount = setupSteps.filter((s) => s.status === '已就绪').length;
  const nextStepIndex = setupSteps.findIndex((s) => s.status !== '已就绪');

  // Navigation structure for the flat left rail
  const navGroups: Array<{
    groupLabel: string;
    items: Array<{
      id: AdminSection;
      label: string;
      icon: typeof Compass;
      meta?: string;
      metaTone?: 'default' | 'amber' | 'emerald';
    }>;
  }> = [
    {
      groupLabel: '开始上手',
      items: [
        {
          id: 'setup',
          label: '快速配置向导',
          icon: Compass,
          meta: `${readyStepCount}/5`,
          metaTone: readyStepCount === 5 ? 'emerald' : 'default',
        },
      ],
    },
    {
      groupLabel: 'AI 能力与安全',
      items: [
        {
          id: 'skills',
          label: '业务技能配置',
          icon: Wrench,
          meta: `${enabledTotalSkills} 启用`,
        },
        {
          id: 'governance',
          label: '安全护栏与审批',
          icon: ShieldCheck,
          meta: isPolicyDirty
            ? '未保存'
            : policy
              ? `≥${policy.approvalAmountThresholdWan}万`
              : undefined,
          metaTone: isPolicyDirty ? 'amber' : 'default',
        },
        {
          id: 'agents',
          label: '智能体调度与规则',
          icon: Bot,
        },
      ],
    },
    {
      groupLabel: '外部系统接入',
      items: [
        {
          id: 'tencent_meeting',
          label: '腾讯会议云纪要',
          icon: Video,
        },
        {
          id: 'action_templates',
          label: '外部取数与动作',
          icon: Database,
          meta: actionTemplates.length > 0 ? `${actionTemplates.length}` : undefined,
        },
        {
          id: 'channels',
          label: '连接器与同步流程',
          icon: Plug,
          meta: overview
            ? `${overview.connectors.liveConfiguredCount}/${overview.connectors.totalCount}`
            : undefined,
        },
      ],
    },
    {
      groupLabel: '组织与合规',
      items: [
        {
          id: 'organization',
          label: '部门、角色与审计',
          icon: Building2,
        },
      ],
    },
  ];

  // Helper to check active governance preset match
  const matchedPresetId = useMemo(() => {
    if (!policyDraft) return null;
    const found = GOVERNANCE_PRESETS.find(
      (p) =>
        p.values.maxAutonomousRounds === policyDraft.maxAutonomousRounds &&
        p.values.maxSkillsPerMission === policyDraft.maxSkillsPerMission &&
        p.values.approvalAmountThresholdWan === policyDraft.approvalAmountThresholdWan &&
        p.values.requireHumanApprovalForHighRisk === policyDraft.requireHumanApprovalForHighRisk &&
        p.values.requireHumanApprovalForExternalWrite ===
          policyDraft.requireHumanApprovalForExternalWrite &&
        p.values.enforceStrictEvidenceGrounding === policyDraft.enforceStrictEvidenceGrounding
    );
    return found?.id || null;
  }, [policyDraft]);

  return (
    <div className="space-y-4">
      {/* Global Feedback Banner */}
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-[13px] ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="p-1 rounded hover:bg-black/5 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!canManage && (
        <div className="flex items-center gap-2.5 px-4 py-3 rounded-lg border border-amber-200 bg-amber-50 text-[13px] text-amber-900">
          <Lock className="w-4 h-4 shrink-0 text-amber-700" />
          <span>当前账号仅支持查看配置，如需修改请使用系统管理员账号登录。</span>
        </div>
      )}

      {/* Mobile / Tablet Compact Horizontal Navigation */}
      <div className="lg:hidden bg-white border border-slate-200 rounded-lg p-2 flex items-center gap-1 overflow-x-auto">
        {navGroups.flatMap((g) => g.items).map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveSection(item.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                active ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Main 2-Column Configuration Studio */}
      <div className="flex flex-col lg:flex-row items-start gap-5">
        {/* Desktop Flat Left Navigation Rail */}
        <aside
          aria-label="配置中心导航"
          className="hidden lg:block w-60 shrink-0 bg-white border border-slate-200 rounded-lg p-3 space-y-4 sticky top-4"
        >
          <div className="px-2 pt-1 pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-slate-900">配置中心</div>
              <div className="text-[12px] text-slate-500 mt-0.5">保存后全平台实时生效</div>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              title="刷新配置状态"
              aria-label="刷新配置状态"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          <nav className="space-y-4">
            {navGroups.map((group) => (
              <div key={group.groupLabel} className="space-y-1">
                <div className="px-2 text-[12px] font-medium text-slate-400">
                  {group.groupLabel}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveSection(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium transition-colors text-left ${
                        active
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            active ? 'text-blue-700' : 'text-slate-400'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.meta && (
                        <span
                          className={`text-[12px] tabular-nums shrink-0 ${
                            item.metaTone === 'amber'
                              ? 'text-amber-700 font-semibold'
                              : item.metaTone === 'emerald'
                                ? 'text-emerald-700 font-medium'
                                : active
                                  ? 'text-blue-700'
                                  : 'text-slate-400'
                          }`}
                        >
                          {item.meta}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Direct Shortcuts */}
          <div className="pt-3 border-t border-slate-100 space-y-1">
            <div className="px-2 text-[12px] font-medium text-slate-400">快捷直达</div>
            <button
              type="button"
              onClick={() => navigate('knowledge')}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-[13px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
            >
              <span>知识库与审查红线</span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400" />
            </button>
            <button
              type="button"
              onClick={() => navigate('goalagent')}
              className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-[13px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
            >
              <span>前往目标自主智能体</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
            </button>
          </div>
        </aside>

        {/* Right Focused Single-Level Workspace */}
        <div className="flex-1 min-w-0 w-full space-y-5">
          {/* ============================================================== */}
          {/* SECTION 1: 快速配置向导                                         */}
          {/* ============================================================== */}
          {activeSection === 'setup' && (
            <div className="space-y-5">
              {/* Clean Progress Header + Single-line Runtime Health */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <h2 className="text-base font-semibold text-slate-900">
                      企业初始化配置向导（已完成{' '}
                      <span className="tabular-nums text-blue-700">{readyStepCount} / 5</span> 步）
                    </h2>
                    <p className="text-[13px] text-slate-600">
                      按下方 5 个步骤逐项确认，就能让目标自主智能体结合贵司真实制度、业务数据和审批红线自动运转。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('goalagent')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>去体验目标自主智能体</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Progress Bar */}
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-700 rounded-full transition-all duration-300"
                    style={{ width: `${Math.round((readyStepCount / 5) * 100)}%` }}
                  />
                </div>

                {/* Concise Single-Line System Health Strip */}
                {overview && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-600 pt-1">
                    <span>
                      大模型通道：
                      <strong
                        className={`font-medium ${
                          overview.runtimeHealth.llmConfigured
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {overview.runtimeHealth.llmConfigured
                          ? `已就绪（${overview.runtimeHealth.llmModel}）`
                          : '待配置服务端密钥（基础检索与规则可正常使用）'}
                      </strong>
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span>
                      数据库：
                      <strong className="font-medium text-emerald-700">
                        {overview.runtimeHealth.dbOk ? '运行正常' : '异常'}
                      </strong>
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="tabular-nums">
                      防篡改审计存证 {overview.runtimeHealth.auditCount} 条
                    </span>
                  </div>
                )}
              </div>

              {/* 5-Step Guided Onboarding Checklist */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="divide-y divide-slate-200">
                  {setupSteps.map((item, idx) => {
                    const isReady = item.status === '已就绪';
                    const isNext = idx === nextStepIndex;
                    return (
                      <div
                        key={item.step}
                        className={`px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-colors ${
                          isNext ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <div
                            className={`w-7 h-7 rounded-full flex items-center justify-center text-[13px] font-semibold shrink-0 mt-0.5 tabular-nums ${
                              isReady
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : isNext
                                  ? 'bg-blue-700 text-white'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                            }`}
                          >
                            {isReady ? <Check className="w-4 h-4" /> : item.step}
                          </div>

                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              <span className="text-sm font-semibold text-slate-900">
                                {item.title}
                              </span>
                              <span
                                className={`text-[12px] font-medium ${
                                  isReady
                                    ? 'text-emerald-700'
                                    : item.status === '部分配置'
                                      ? 'text-amber-700'
                                      : 'text-slate-500'
                                }`}
                              >
                                {isReady ? '已就绪' : isNext ? '建议下一步配置' : item.status}
                              </span>
                            </div>
                            <p className="text-[13px] text-slate-600">{item.why}</p>
                            <div className="text-[12px] text-slate-500 tabular-nums">
                              当前状态：{item.metric}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0 pl-10 md:pl-0">
                          {item.secondaryAction && (
                            <button
                              type="button"
                              onClick={item.secondaryAction.onClick}
                              className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                            >
                              {item.secondaryAction.label}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={item.primaryAction.onClick}
                            className={`inline-flex items-center gap-1 px-3.5 py-1.5 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap ${
                              isNext
                                ? 'bg-blue-700 text-white hover:bg-blue-800'
                                : 'text-blue-700 bg-blue-50 hover:bg-blue-100'
                            }`}
                          >
                            <span>{item.primaryAction.label}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SECTION 2: 业务技能配置                                         */}
          {/* ============================================================== */}
          {activeSection === 'skills' && (
            <div className="space-y-5">
              {/* Header */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <h2 className="text-base font-semibold text-slate-900">业务技能配置</h2>
                  <p className="text-[13px] text-slate-600">
                    把企业高频核查、写文书、ERP 查数打包成标准技能；启用后，目标自主智能体会自动学会并在合适时机调用。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!canManage}
                  onClick={() => openCreateSkillWizard()}
                  aria-haspopup="dialog"
                  aria-expanded={editorOpen}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  <span>新建业务技能</span>
                </button>
              </div>

              {/* 1-Click Quick-Start Scenario Templates */}
              {canManage && (
                <div className="space-y-2.5">
                  <div className="text-[13px] font-medium text-slate-700">
                    一键套用常见场景（点选后直接进入 3 步向导，30 秒上线）
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    {QUICK_SKILL_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => openCreateSkillWizard(tpl.state)}
                        className="text-left bg-white border border-slate-200 hover:border-blue-500 rounded-lg p-4 transition-colors space-y-1.5 group"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                            {tpl.title}
                          </span>
                          <Plus className="w-4 h-4 text-slate-400 group-hover:text-blue-700 shrink-0" />
                        </div>
                        <div className="text-[12px] text-slate-500">{tpl.modeTag}</div>
                        <p className="text-[12px] text-slate-600 leading-relaxed">{tpl.summary}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Unified Searchable Skill Catalog */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md text-[13px]">
                    {(
                      [
                        { id: 'all', label: `全部 (${catalog.length})` },
                        { id: 'custom', label: `企业自建 (${customSkills.length})` },
                        { id: 'builtin', label: `平台内置 (${builtinCount})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setSkillFilter(f.id)}
                        className={`px-3 py-1 rounded font-medium transition-colors tabular-nums whitespace-nowrap ${
                          skillFilter === f.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={skillQuery}
                      onChange={(e) => setSkillQuery(e.target.value)}
                      placeholder="搜索技能名称或用途..."
                      className="w-full pl-8 pr-3 py-1.5 text-[13px] border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                {unifiedSkills.length === 0 ? (
                  <div className="px-6 py-10 text-center space-y-2">
                    <div className="text-sm font-medium text-slate-800">没有找到匹配的技能</div>
                    <p className="text-[13px] text-slate-500">
                      可清空筛选条件，或点上方场景卡片快速创建一个企业专属技能。
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {unifiedSkills.map((item) => {
                      const isCustom = item.source === 'custom';
                      const fullCustom = item.customSkillId
                        ? customSkillMap.get(item.customSkillId)
                        : undefined;
                      const isEnabled = isCustom
                        ? fullCustom
                          ? fullCustom.enabled
                          : item.enabled !== false
                        : !(policy?.disabledSkillNames || []).includes(item.name);
                      const isBusy = isCustom
                        ? busyKey === `toggle-${fullCustom?.id}`
                        : busyKey === `builtin-${item.name}`;
                      const isConfirmingDelete =
                        fullCustom && confirmDeleteSkillId === fullCustom.id;

                      return (
                        <div
                          key={item.name}
                          className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                        >
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            {/* Inline Toggle Switch */}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isEnabled}
                              aria-label={`${isEnabled ? '停用' : '启用'} ${item.displayName}`}
                              disabled={!canManage || isBusy}
                              onClick={() => {
                                if (isCustom && fullCustom) {
                                  void handleToggleCustomSkillEnabled(fullCustom);
                                } else if (!isCustom) {
                                  void handleToggleBuiltinSkillDisabled(
                                    item.name,
                                    item.displayName,
                                    isEnabled
                                  );
                                }
                              }}
                              className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 ${
                                isEnabled ? 'bg-blue-700' : 'bg-slate-300'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                  isEnabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                                }`}
                              />
                            </button>

                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span
                                  className={`text-sm font-semibold ${
                                    isEnabled ? 'text-slate-900' : 'text-slate-400'
                                  }`}
                                >
                                  {item.displayName}
                                </span>
                                <span className="text-[12px] text-slate-500">
                                  {isCustom ? '企业自建' : '平台内置'}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className="text-[12px] text-slate-600">
                                  {isCustom
                                    ? executionModeShortLabel(fullCustom?.executionMode || item.executionMode)
                                    : item.category}
                                </span>
                                {item.riskLevel === 'high' && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-300">·</span>
                                    <span className="text-[12px] font-medium text-red-700">
                                      高风险（强制人审）
                                    </span>
                                  </>
                                )}
                                {typeof item.runCount === 'number' && item.runCount > 0 && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-300">·</span>
                                    <span className="text-[12px] text-slate-500 tabular-nums">
                                      已调用 {item.runCount} 次
                                    </span>
                                  </>
                                )}
                              </div>
                              <p className="text-[13px] text-slate-600">{item.description}</p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0 pl-12 lg:pl-0">
                            <button
                              type="button"
                              disabled={!canManage}
                              onClick={() => openSandboxDrawer(item)}
                              aria-haspopup="dialog"
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>试运行</span>
                            </button>
                            {isCustom && fullCustom && (
                              <>
                                <button
                                  type="button"
                                  disabled={!canManage}
                                  onClick={() => openEditSkillWizard(fullCustom)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>编辑</span>
                                </button>
                                {isConfirmingDelete ? (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={busyKey === `delete-${fullCustom.id}`}
                                      onClick={() => void handleDeleteCustomSkill(fullCustom)}
                                      className="px-2.5 py-1.5 text-[13px] font-medium text-white bg-red-700 hover:bg-red-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                                    >
                                      确认删除
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSkillId(null)}
                                      className="px-2.5 py-1.5 text-[13px] font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                                    >
                                      取消
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!canManage}
                                    onClick={() => setConfirmDeleteSkillId(fullCustom.id)}
                                    aria-label={`删除技能 ${fullCustom.displayName}`}
                                    className="p-1.5 text-slate-400 hover:text-red-700 rounded-md transition-colors disabled:opacity-50"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* SECTION 3: 安全护栏与审批                                       */}
          {/* ============================================================== */}
          {activeSection === 'governance' && policyDraft && (
            <form onSubmit={handleSaveGovernancePolicy} className="space-y-5 pb-16">
              {/* Header + 3 One-Click Presets */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <h2 className="text-base font-semibold text-slate-900">安全护栏与审批策略</h2>
                    <p className="text-[13px] text-slate-600">
                      不知道怎么设？先选一套企业推荐方案一键填充，再按贵司实际情况微调并保存即可。
                    </p>
                  </div>
                  {canManage && (
                    <button
                      type="submit"
                      disabled={busyKey === 'save-policy' || !isPolicyDirty}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-45"
                    >
                      <Save className="w-4 h-4" />
                      <span>
                        {busyKey === 'save-policy'
                          ? '保存中...'
                          : isPolicyDirty
                            ? '保存并立即生效'
                            : '已同步生效'}
                      </span>
                    </button>
                  )}
                </div>

                {/* 3 Governance Presets */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {GOVERNANCE_PRESETS.map((preset) => {
                    const selected = matchedPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={!canManage}
                        onClick={() => applyGovernancePreset(preset)}
                        className={`text-left p-4 rounded-lg border transition-colors space-y-1 disabled:opacity-60 ${
                          selected
                            ? 'border-blue-700 bg-blue-50/60'
                            : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold text-slate-900">
                            {preset.name}
                          </span>
                          {selected && (
                            <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0" />
                          )}
                        </div>
                        <div className="text-[12px] text-slate-500">{preset.tag}</div>
                        <p className="text-[12px] text-slate-600 leading-relaxed">{preset.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Numeric Limits & Thresholds */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="text-sm font-semibold text-slate-900">自主探索边界与金额门槛</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      AI 最多自主深挖几轮（1–8）
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        max={8}
                        disabled={!canManage}
                        value={policyDraft.maxAutonomousRounds}
                        onChange={(e) =>
                          setPolicyDraft({
                            ...policyDraft,
                            maxAutonomousRounds: Math.min(8, Math.max(1, Number(e.target.value) || 1)),
                          })
                        }
                        className="w-24 px-3 py-2 text-sm font-medium tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                      />
                      <span className="text-[13px] text-slate-500">轮</span>
                    </div>
                    <span className="block text-[12px] text-slate-500">
                      达到上限自动收口汇报，避免死循环。
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      单次任务最多调用几个技能（1–12）
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        max={12}
                        disabled={!canManage}
                        value={policyDraft.maxSkillsPerMission}
                        onChange={(e) =>
                          setPolicyDraft({
                            ...policyDraft,
                            maxSkillsPerMission: Math.min(12, Math.max(1, Number(e.target.value) || 1)),
                          })
                        }
                        className="w-24 px-3 py-2 text-sm font-medium tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                      />
                      <span className="text-[13px] text-slate-500">个</span>
                    </div>
                    <span className="block text-[12px] text-slate-500">
                      控制单次分析成本与等待时间。
                    </span>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-[13px] font-medium text-slate-800">
                      多少万元以上必须人工审批
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        step={5}
                        disabled={!canManage}
                        value={policyDraft.approvalAmountThresholdWan}
                        onChange={(e) =>
                          setPolicyDraft({
                            ...policyDraft,
                            approvalAmountThresholdWan: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="w-28 px-3 py-2 text-sm font-medium tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                      />
                      <span className="text-[13px] text-slate-500">万元</span>
                    </div>
                    <span className="block text-[12px] text-slate-500">
                      涉及合同或付款超此金额，自动转人工把关。
                    </span>
                  </label>
                </div>
              </div>

              {/* 4 Safety Guardrail Switches */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 text-sm font-semibold text-slate-900">
                  四道核心安全红线
                </div>
                <div className="divide-y divide-slate-200">
                  {[
                    {
                      key: 'requireHumanApprovalForHighRisk' as const,
                      title: '高风险动作必须人工审批',
                      desc: '建单、改状态、催办或标记为高风险的技能，只能先生成待审提案，经人工点击批准后才真正执行。',
                      checked: policyDraft.requireHumanApprovalForHighRisk,
                    },
                    {
                      key: 'requireHumanApprovalForExternalWrite' as const,
                      title: '向 ERP / OA / 企微写入数据必须人工审批',
                      desc: '防止 AI 自动向外部业务系统写回错误信息，所有写回类接口强制经过人工复核。',
                      checked: policyDraft.requireHumanApprovalForExternalWrite,
                    },
                    {
                      key: 'enforceStrictEvidenceGrounding' as const,
                      title: '强证据溯源（无依据不乱编）',
                      desc: '要求 AI 每一条结论都附上知识库制度、档案或台账来源，找不到依据时直接如实提示。',
                      checked: policyDraft.enforceStrictEvidenceGrounding,
                    },
                  ].map((item) => (
                    <div
                      key={item.key}
                      className="px-5 py-4 flex items-center justify-between gap-4"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-[13px] font-semibold text-slate-900">{item.title}</div>
                        <div className="text-[13px] text-slate-600">{item.desc}</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.checked}
                        aria-label={item.title}
                        disabled={!canManage}
                        onClick={() =>
                          setPolicyDraft({
                            ...policyDraft,
                            [item.key]: !item.checked,
                          })
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1 disabled:opacity-50 ${
                          item.checked ? 'bg-blue-700' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                            item.checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </button>
                    </div>
                  ))}

                  {/* Locked System Invariant */}
                  <div className="px-5 py-4 flex items-center justify-between gap-4 bg-slate-50/70">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
                        <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span>任务七要素强门禁（系统永久锁定）</span>
                      </div>
                      <div className="text-[13px] text-slate-600">
                        任何 AI 建单或转单都必须具备目标、责任人、起止时间、优先级、交付标准与项目，缺项仅暂存待确认，不可关闭。
                      </div>
                    </div>
                    <span className="text-[12px] font-medium text-emerald-700 whitespace-nowrap shrink-0">
                      已强制开启
                    </span>
                  </div>
                </div>
              </div>

              {/* Role × Skill Authorization Matrix with 1-click Batch Controls */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 space-y-0.5">
                  <div className="text-sm font-semibold text-slate-900">
                    各岗位可用的技能范围
                  </div>
                  <p className="text-[13px] text-slate-600">
                    默认各岗位可使用全部已启用技能；可用每行右侧快捷按钮一键设为「仅只读」或逐项勾选。
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="py-2.5 px-4 font-medium whitespace-nowrap">岗位角色</th>
                        <th className="py-2.5 px-3 font-medium whitespace-nowrap">快捷设置</th>
                        {catalog.map((s) => (
                          <th
                            key={s.name}
                            className="py-2.5 px-3 font-medium text-center min-w-[104px]"
                          >
                            <div className="text-slate-800 leading-snug">{s.displayName}</div>
                            {s.riskLevel === 'high' && (
                              <div className="text-[11px] font-normal text-red-600">高风险</div>
                            )}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {roles.map((r) => {
                        const allowlist = policyDraft.roleSkillAllowlist[r.code];
                        const allowedCount =
                          allowlist === undefined ? catalog.length : allowlist.length;
                        return (
                          <tr key={r.code} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="font-medium text-slate-900">{r.name}</div>
                              <div className="text-[12px] text-slate-500 tabular-nums">
                                已开放 {allowedCount}/{catalog.length} 项
                              </div>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 text-[12px]">
                                <button
                                  type="button"
                                  disabled={!canManage}
                                  onClick={() => setRoleSkillsBatch(r.code, 'all')}
                                  className="px-2 py-1 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded disabled:opacity-40"
                                >
                                  全选
                                </button>
                                <button
                                  type="button"
                                  disabled={!canManage}
                                  onClick={() => setRoleSkillsBatch(r.code, 'safe_only')}
                                  className="px-2 py-1 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded disabled:opacity-40"
                                >
                                  仅低风险
                                </button>
                                <button
                                  type="button"
                                  disabled={!canManage}
                                  onClick={() => setRoleSkillsBatch(r.code, 'none')}
                                  className="px-2 py-1 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded disabled:opacity-40"
                                >
                                  清空
                                </button>
                              </div>
                            </td>
                            {catalog.map((s) => {
                              const allowed =
                                allowlist === undefined || allowlist.includes(s.name);
                              return (
                                <td key={s.name} className="py-3 px-3 text-center">
                                  <input
                                    type="checkbox"
                                    disabled={!canManage}
                                    checked={allowed}
                                    onChange={() => toggleRoleSkillPermission(r.code, s.name)}
                                    aria-label={`允许角色 ${r.name} 调用技能 ${s.displayName}`}
                                    className="h-4 w-4 accent-blue-700 cursor-pointer disabled:cursor-not-allowed"
                                  />
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Governance Charter Notes */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
                <label className="block space-y-1.5">
                  <span className="text-[13px] font-semibold text-slate-900">
                    企业补充治理说明（选填，将作为全局提示注入智能体）
                  </span>
                  <textarea
                    rows={2}
                    disabled={!canManage}
                    value={policyDraft.governanceNotes}
                    onChange={(e) =>
                      setPolicyDraft({ ...policyDraft, governanceNotes: e.target.value })
                    }
                    placeholder="例如：所有涉及招投标与大额采购付款的结论，均需优先标明对应制度版本并提醒法务复核。"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-50"
                  />
                </label>
              </div>

              {/* Sticky Unsaved Changes Bar */}
              {canManage && isPolicyDirty && (
                <div className="sticky bottom-4 z-20 bg-gradient-to-r from-[#174A8D] to-[#0D306F] text-white rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-md">
                  <div className="text-[13px] font-medium">
                    您已修改安全护栏或岗位权限，保存后立即对全部智能体生效。
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (policy) setPolicyDraft(buildDraftFromPolicy(policy));
                      }}
                      className="px-3.5 py-1.5 text-[13px] font-medium text-slate-200 hover:text-white hover:bg-white/10 rounded-md transition-colors whitespace-nowrap"
                    >
                      放弃修改
                    </button>
                    <button
                      type="submit"
                      disabled={busyKey === 'save-policy'}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-[13px] font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{busyKey === 'save-policy' ? '保存中...' : '保存并立即生效'}</span>
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          {/* ============================================================== */}
          {/* SECTION 4: 智能体调度与规则                                     */}
          {/* ============================================================== */}
          {activeSection === 'agents' && (
            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
                  正在加载智能体调度与规则库...
                </div>
              }
            >
              <LazyAgentsView />
            </Suspense>
          )}

          {/* ============================================================== */}
          {/* SECTION 4.5: 腾讯会议云纪要对接（官方 Open API + Webhook）        */}
          {/* ============================================================== */}
          {activeSection === 'tencent_meeting' && (
            <TencentMeetingConfigPanel
              canManage={canManage}
              onSuccess={showSuccess}
              onError={showError}
            />
          )}

          {/* ============================================================== */}
          {/* SECTION 5: 外部取数与动作模板                                   */}
          {/* ============================================================== */}
          {activeSection === 'action_templates' && (
            <ConnectorActionTemplatesPanel
              canManage={canManage}
              sources={sources}
              templates={actionTemplates}
              onRefresh={loadAll}
              onSuccess={showSuccess}
              onError={showError}
              onNavigateChannels={() => setActiveSection('channels')}
              onNavigateSkills={() => setActiveSection('skills')}
            />
          )}

          {/* ============================================================== */}
          {/* SECTION 6: 连接器与同步流程                                     */}
          {/* ============================================================== */}
          {activeSection === 'channels' && (
            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
                  正在加载连接器与同步工作流...
                </div>
              }
            >
              <LazyIntegrationsView />
            </Suspense>
          )}

          {/* ============================================================== */}
          {/* SECTION 7: 部门、角色与审计                                     */}
          {/* ============================================================== */}
          {activeSection === 'organization' && (
            <Suspense
              fallback={
                <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-[13px] text-slate-500">
                  正在加载组织权限与防篡改审计...
                </div>
              }
            >
              <LazyOrganizationView />
            </Suspense>
          )}
        </div>
      </div>

      {/* ==================================================================== */}
      {/* 3-Step Guided Skill Creation / Edit Modal                            */}
      {/* ==================================================================== */}
      <NativeDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel={skillForm.id ? '编辑业务技能' : '新建业务技能'}
        className="max-w-3xl max-h-[88dvh] overflow-y-auto rounded-lg bg-white border border-slate-200 p-0"
      >
        <form onSubmit={handleSaveSkill} className="divide-y divide-slate-200">
          {/* Sticky Header + 3-Step Progress Bar */}
          <div className="px-6 py-4 sticky top-0 bg-white z-10 border-b border-slate-200 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {skillForm.id ? `编辑技能 · ${skillForm.displayName}` : '新建企业专属业务技能'}
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  只需 3 步即可完成配置，保存后目标自主智能体会自动发现并调用。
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

            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              {(
                [
                  { step: 1 as const, label: '定义用途' },
                  { step: 2 as const, label: '绑定数据与输入' },
                  { step: 3 as const, label: '要求、权限与上线' },
                ]
              ).map((s, i) => {
                const active = skillWizardStep === s.step;
                const done = skillWizardStep > s.step;
                const clickable = s.step === 1 || canProceedSkillStep1 || Boolean(skillForm.id);
                return (
                  <div key={s.step} className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!clickable}
                      onClick={() => setSkillWizardStep(s.step)}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md font-medium transition-colors disabled:opacity-40 ${
                        active
                          ? 'bg-blue-50 text-blue-700'
                          : done
                            ? 'text-emerald-700 hover:bg-slate-100'
                            : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-full text-[12px] flex items-center justify-center tabular-nums ${
                          active
                            ? 'bg-blue-700 text-white'
                            : done
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {done ? <Check className="w-3 h-3" /> : s.step}
                      </span>
                      <span>{s.label}</span>
                    </button>
                    {i < 2 && <span className="text-slate-300">/</span>}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="p-6 space-y-5">
            {/* STEP 1: 定义用途 */}
            {skillWizardStep === 1 && (
              <>
                <div className="space-y-2">
                  <span className="block text-[13px] font-semibold text-slate-900">
                    1. 这个技能准备怎么干活？（选一种最贴近的方式）*
                  </span>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {EXECUTION_MODE_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const selected = skillForm.executionMode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            setSkillForm({
                              ...skillForm,
                              executionMode: opt.value,
                              riskLevel:
                                opt.value === 'proposed_action_guard'
                                  ? 'high'
                                  : skillForm.riskLevel,
                              requiresHumanApproval:
                                opt.value === 'proposed_action_guard'
                                  ? true
                                  : skillForm.requiresHumanApproval,
                            })
                          }
                          className={`p-3.5 rounded-lg border text-left transition-colors space-y-1 ${
                            selected
                              ? 'border-blue-700 bg-blue-50/70'
                              : 'border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
                              <Icon
                                className={`w-4 h-4 shrink-0 ${
                                  selected ? 'text-blue-700' : 'text-slate-400'
                                }`}
                              />
                              <span>{opt.label}</span>
                            </span>
                            <span className="text-[11px] text-slate-500 shrink-0">{opt.tag}</span>
                          </div>
                          <p className="text-[12px] text-slate-600 leading-relaxed pl-5">
                            {opt.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
                  <label className="block space-y-1 md:col-span-2">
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
                </div>

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">
                    什么时候应该用它？（用大白话写，AI 会据此自动挑选技能）*
                  </span>
                  <textarea
                    rows={2}
                    required
                    value={skillForm.description}
                    onChange={(e) => setSkillForm({ ...skillForm, description: e.target.value })}
                    placeholder="例如：当员工需要检查招标文件资质要求是否满足、排查公司历史业绩缺项时调用本技能。"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>
              </>
            )}

            {/* STEP 2: 绑定数据与输入（按第 1 步模式智能展示） */}
            {skillWizardStep === 2 && (
              <>
                {/* Mode-Specific Primary Data Binding */}
                {skillForm.executionMode === 'connector_action_query' && (
                  <div className="p-4 rounded-lg border border-blue-200 bg-blue-50/40 space-y-2.5">
                    <div className="text-[13px] font-semibold text-slate-900">
                      选择要调用的外部取数接口（必选）
                    </div>
                    {actionTemplates.length === 0 ? (
                      <div className="text-[13px] text-slate-600 space-y-2">
                        <p>还没有配置外部取数模板。先去创建一个 ERP/OA 查询模板，就能在这里勾选。</p>
                        <button
                          type="button"
                          onClick={() => {
                            setEditorOpen(false);
                            setActiveSection('action_templates');
                          }}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:text-blue-800"
                        >
                          <span>前往「外部取数与动作」配置</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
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
                              className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                                active
                                  ? 'bg-blue-700 text-white border-blue-700'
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
                )}

                {skillForm.executionMode === 'template_drafting' && (
                  <label className="block p-4 rounded-lg border border-blue-200 bg-blue-50/40 space-y-1.5">
                    <span className="text-[13px] font-semibold text-slate-900">
                      选择要套用的标准文书模板
                    </span>
                    <select
                      value={skillForm.boundTemplateId}
                      onChange={(e) =>
                        setSkillForm({ ...skillForm, boundTemplateId: e.target.value })
                      }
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

                {/* Knowledge & Enterprise Context Scope */}
                <div className="space-y-4">
                  <div className="text-[13px] font-semibold text-slate-900">
                    允许这个技能参考哪些企业知识与数据？（不勾选则默认查全部现行有效文档）
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[12px] font-medium text-slate-600">
                      企业知识库分类（自动屏蔽已废止版本）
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
                    <span className="block text-[12px] font-medium text-slate-600">
                      拉取哪些场景的审查红线规则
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
                                boundRuleScenarios: toggleArrayValue(
                                  skillForm.boundRuleScenarios,
                                  sc
                                ),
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
                    <span className="block text-[12px] font-medium text-slate-600">
                      关联企业业务档案（自动识别简称与历史踩坑提醒）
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
                                boundProfileKinds: toggleArrayValue(
                                  skillForm.boundProfileKinds,
                                  k
                                ),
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

                  <label className="inline-flex items-center gap-2.5 text-[13px] text-slate-800 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={skillForm.includeLedgerContext}
                      onChange={(e) =>
                        setSkillForm({ ...skillForm, includeLedgerContext: e.target.checked })
                      }
                      className="h-4 w-4 accent-blue-700"
                    />
                    <span>同时查看当前在途项目与延期/阻塞任务台账</span>
                  </label>

                  {/* Optional External Connector Binding for non-connector modes */}
                  {skillForm.executionMode !== 'connector_action_query' &&
                    actionTemplates.length > 0 && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setShowOptionalConnectors((v) => !v)}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-600 hover:text-slate-900"
                        >
                          {showOptionalConnectors ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                          <span>
                            附带调用外部 ERP / OA 取数接口（选填
                            {skillForm.boundActionTemplateIds.length > 0
                              ? `，已选 ${skillForm.boundActionTemplateIds.length} 项`
                              : ''}
                            ）
                          </span>
                        </button>
                        {showOptionalConnectors && (
                          <div className="mt-2.5 flex flex-wrap gap-2">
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
                                  className={`px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                                    active
                                      ? 'bg-blue-50 text-blue-700 border-blue-600'
                                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                  }`}
                                >
                                  {tpl.displayName}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                </div>

                {/* Simplified Input Fields Editor */}
                <div className="space-y-2.5 pt-4 border-t border-slate-200">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[13px] font-semibold text-slate-900">
                        使用时需要填写什么信息？
                      </span>
                      <span className="ml-2 text-[12px] text-slate-500">
                        默认已配好通用输入框，可按需增减
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setSkillForm({
                          ...skillForm,
                          inputFields: [
                            ...skillForm.inputFields,
                            {
                              key: `field_${skillForm.inputFields.length + 1}`,
                              label: '',
                              required: false,
                              placeholder: '',
                            },
                          ],
                        })
                      }
                      className="text-[13px] font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                    >
                      + 添加一项
                    </button>
                  </div>
                  <div className="space-y-2">
                    {skillForm.inputFields.map((field, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          value={field.label}
                          onChange={(e) => {
                            const next = skillForm.inputFields.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            );
                            setSkillForm({ ...skillForm, inputFields: next });
                          }}
                          placeholder="输入框名称（如：供应商名称）"
                          className="col-span-5 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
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
                          placeholder="填写提示（选填）"
                          className="col-span-4 px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md"
                        />
                        <label className="col-span-2 inline-flex items-center justify-center gap-1 text-[13px] text-slate-600">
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
                          aria-label="移除该项"
                          className="col-span-1 p-1.5 text-slate-400 hover:text-red-700 justify-self-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* STEP 3: 要求、权限与上线 */}
            {skillWizardStep === 3 && (
              <>
                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">
                    告诉 AI 具体的判断标准和注意事项（用大白话写即可）
                  </span>
                  <textarea
                    rows={3}
                    value={skillForm.instructions}
                    onChange={(e) => setSkillForm({ ...skillForm, instructions: e.target.value })}
                    placeholder="例如：优先核对公司现行有效资质证照与近三年合同业绩原件，若出现缺失或废止文档立即标红并给出补件建议。"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[13px] font-medium text-slate-800">
                    希望 AI 按什么结构汇报结果？（选填）
                  </span>
                  <input
                    type="text"
                    value={skillForm.outputRequirements}
                    onChange={(e) =>
                      setSkillForm({ ...skillForm, outputRequirements: e.target.value })
                    }
                    placeholder="例如：分条列出符合项、缺项清单、对应制度依据和整改责任人建议"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  <label className="block space-y-1">
                    <span className="text-[13px] font-medium text-slate-800">适用部门范围</span>
                    <select
                      value={skillForm.departmentId}
                      onChange={(e) =>
                        setSkillForm({ ...skillForm, departmentId: e.target.value })
                      }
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

                  <div className="space-y-2.5 pt-1">
                    <label className="flex items-center justify-between gap-3 text-[13px] text-slate-800 cursor-pointer">
                      <span>高风险技能（强制人工审批后才执行）</span>
                      <input
                        type="checkbox"
                        checked={skillForm.riskLevel === 'high'}
                        disabled={skillForm.executionMode === 'proposed_action_guard'}
                        onChange={(e) =>
                          setSkillForm({
                            ...skillForm,
                            riskLevel: e.target.checked ? 'high' : 'standard',
                            requiresHumanApproval: e.target.checked
                              ? true
                              : skillForm.requiresHumanApproval,
                          })
                        }
                        className="h-4 w-4 accent-blue-700"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-3 text-[13px] text-slate-800 cursor-pointer">
                      <span>保存后立即启用并开放给智能体</span>
                      <input
                        type="checkbox"
                        checked={skillForm.enabled}
                        onChange={(e) => setSkillForm({ ...skillForm, enabled: e.target.checked })}
                        className="h-4 w-4 accent-blue-700"
                      />
                    </label>
                  </div>
                </div>

                {/* Plain-language Live Summary Preview */}
                <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1 text-[13px]">
                  <div className="font-semibold text-slate-900">配置生效预览</div>
                  <p className="text-slate-600 leading-relaxed">
                    将上线「<strong className="text-slate-900">{skillForm.displayName || '未命名技能'}</strong>」，
                    以「{executionModeShortLabel(skillForm.executionMode)}」方式运行，
                    参考 {skillForm.boundBuckets.length > 0 ? skillForm.boundBuckets.join('、') : '全部现行知识'}
                    {skillForm.includeLedgerContext ? ' 及在途项目台账' : ''}
                    {skillForm.boundActionTemplateIds.length > 0
                      ? `，并联动 ${skillForm.boundActionTemplateIds.length} 个外部查询接口`
                      : ''}
                    ；{skillForm.riskLevel === 'high' ? '触发时强制人工审批。' : '低风险可直接自动执行。'}
                  </p>
                </div>

                {/* Collapsible Advanced Developer Parameters */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowSkillAdvanced((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-slate-600 hover:text-slate-900"
                  >
                    {showSkillAdvanced ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                    <span>高级参数（英文唯一标识与版本号，一般无需修改）</span>
                  </button>

                  {showSkillAdvanced && (
                    <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-slate-700">
                          唯一标识 slug（留空自动生成）
                        </span>
                        <input
                          type="text"
                          disabled={Boolean(skillForm.id)}
                          value={skillForm.slug}
                          onChange={(e) => setSkillForm({ ...skillForm, slug: e.target.value })}
                          placeholder="例如：bid_score_verify"
                          className="w-full px-3 py-1.5 text-[13px] border border-slate-300 rounded-md disabled:bg-slate-50"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-[12px] font-medium text-slate-700">版本号</span>
                        <input
                          type="text"
                          value={skillForm.version}
                          onChange={(e) => setSkillForm({ ...skillForm, version: e.target.value })}
                          placeholder="v1.0"
                          className="w-full px-3 py-1.5 text-[13px] border border-slate-300 rounded-md"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Sticky Wizard Footer */}
          <div className="px-6 py-4 bg-slate-50 flex items-center justify-between gap-2.5 sticky bottom-0 border-t border-slate-200">
            <div>
              {skillWizardStep > 1 && (
                <button
                  type="button"
                  onClick={() => setSkillWizardStep((prev) => (prev === 3 ? 2 : 1))}
                  className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                >
                  上一步
                </button>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
              >
                取消
              </button>
              {skillWizardStep < 3 ? (
                <button
                  type="button"
                  disabled={skillWizardStep === 1 && !canProceedSkillStep1}
                  onClick={() => setSkillWizardStep((prev) => (prev === 1 ? 2 : 3))}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  {skillWizardStep === 1 ? '下一步：绑定数据' : '下一步：要求与上线'}
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={busyKey === 'save-skill'}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors disabled:opacity-50"
                >
                  {busyKey === 'save-skill'
                    ? '保存中...'
                    : skillForm.id
                      ? '保存技能修改'
                      : '保存并立即上线'}
                </button>
              )}
            </div>
          </div>
        </form>
      </NativeDialog>

      {/* ==================================================================== */}
      {/* Sandbox Dry-Run Drawer                                               */}
      {/* ==================================================================== */}
      <NativeDialog
        open={Boolean(sandboxSkill)}
        onClose={() => setSandboxSkill(null)}
        variant="drawer-right"
        closedBy="any"
        ariaLabel="业务技能试运行"
        className="max-w-xl bg-white border-l border-slate-200 flex flex-col p-0"
      >
        {sandboxSkill && (
          <div className="flex flex-col h-dvh">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-slate-900 truncate">
                  试运行 · {sandboxSkill.displayName}
                </h3>
                <p className="text-[13px] text-slate-600 mt-0.5">
                  用真实企业知识库与台账马上测试效果，验证没问题再放心交给业务部门使用。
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
                  const label =
                    fieldDef?.label ||
                    (key === 'query'
                      ? '输入测试问题或关键词'
                      : key === 'keyword'
                        ? '项目 / 合同关键词'
                        : key === 'sourceText'
                          ? '待检查文本内容'
                          : key);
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
                        placeholder={fieldDef?.placeholder || '输入一个真实的业务问题或单据关键词'}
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
                  <span>{busyKey === 'sandbox-run' ? '试运行中...' : '立即试运行'}</span>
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
                      <span>{sandboxResult.status === 'succeeded' ? '试运行通过' : '试运行未通过'}</span>
                    </span>
                    <span className="text-slate-600 tabular-nums">
                      耗时 {sandboxResult.durationMs}ms · 命中依据 {sandboxResult.evidenceCount} 条
                    </span>
                  </div>
                  <div className="p-4 space-y-3 text-[13px]">
                    <div>
                      <div className="font-semibold text-slate-800 mb-1">执行结论</div>
                      <p className="text-slate-700 leading-relaxed">{sandboxResult.summary}</p>
                    </div>
                    {sandboxResult.evidenceRefs.length > 0 && (
                      <div>
                        <div className="font-semibold text-slate-800 mb-1">引用依据来源</div>
                        <ul className="list-disc pl-5 space-y-1 text-slate-700">
                          {sandboxResult.evidenceRefs.map((ref, idx) => (
                            <li key={idx}>{ref}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowSandboxRawJson((v) => !v)}
                        className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-600 hover:text-slate-900"
                      >
                        {showSandboxRawJson ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>{showSandboxRawJson ? '收起原始返回数据' : '查看原始返回数据 (JSON)'}</span>
                      </button>
                      {showSandboxRawJson && (
                        <pre className="mt-2 p-3 bg-slate-50 border border-slate-200 rounded-md text-[12px] text-slate-700 overflow-x-auto whitespace-pre-wrap break-words max-h-72 overflow-y-auto">
                          {JSON.stringify(sandboxResult.data, null, 2)}
                        </pre>
                      )}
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
