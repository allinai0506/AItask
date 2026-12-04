import {
  Check,
  Code2,
  Copy,
  FileCode2,
  GitBranch,
  Plus,
  ShieldAlert,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { FormEvent, useMemo, useState } from 'react';
import {
  ConnectorActionTemplate,
  CustomSkillExecutionMode,
  CustomSkillInputField,
  Department,
  EnterpriseCustomSkill,
  KnowledgeBucket,
  KnowledgeDocTemplate,
  KnowledgeProfileKind,
  KnowledgeRuleScenario,
  Role,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls, selectCls } from '../shared/ui';

export interface SkillStudioFormState {
  id: string;
  slug: string;
  displayName: string;
  version: string;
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
}

export const EMPTY_SKILL_FORM: SkillStudioFormState = {
  id: '',
  slug: '',
  displayName: '',
  version: 'v1.0',
  category: '企业自定义',
  description: '',
  executionMode: 'knowledge_evidence_check',
  riskLevel: 'standard',
  requiresHumanApproval: false,
  enabled: true,
  inputFields: [
    { key: 'query', label: '核查对象或关键词', required: true, placeholder: '例如：华东智造组件 / 光伏 EPC 预付款' },
  ],
  boundBuckets: ['制度与红线', '公司家底与业绩'],
  boundRuleScenarios: [],
  boundProfileKinds: ['客户', '供应商'],
  boundTemplateId: '',
  boundActionTemplateIds: [],
  includeLedgerContext: true,
  instructions: '',
  outputRequirements: '',
  allowedRoleCodes: [],
  departmentId: '',
};

export function customSkillToFormState(custom: EnterpriseCustomSkill): SkillStudioFormState {
  return {
    id: custom.id,
    slug: custom.slug,
    displayName: custom.displayName,
    version: custom.version || 'v1.0',
    category: custom.category,
    description: custom.description,
    executionMode: custom.executionMode,
    riskLevel: custom.riskLevel,
    requiresHumanApproval: custom.requiresHumanApproval,
    enabled: custom.enabled,
    inputFields: custom.inputFields || [],
    boundBuckets: custom.boundBuckets || [],
    boundRuleScenarios: custom.boundRuleScenarios || [],
    boundProfileKinds: custom.boundProfileKinds || [],
    boundTemplateId: custom.boundTemplateId || '',
    boundActionTemplateIds: custom.boundActionTemplateIds || [],
    includeLedgerContext: custom.includeLedgerContext,
    instructions: custom.instructions || '',
    outputRequirements: custom.outputRequirements || '',
    allowedRoleCodes: custom.allowedRoleCodes || [],
    departmentId: custom.departmentId || '',
  };
}

const SKILL_CATEGORIES: EnterpriseCustomSkill['category'][] = [
  '企业自定义',
  '知识与档案',
  '跨系统核对',
  '合规与文书',
  '受控动作',
];

const KNOWLEDGE_BUCKETS: KnowledgeBucket[] = [
  '制度与红线',
  '公司家底与业绩',
  '优秀范本与片段',
  '项目过程文件',
];

const PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];

const RULE_SCENARIOS: KnowledgeRuleScenario[] = [
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
];

const EXECUTION_MODES: Array<{
  value: CustomSkillExecutionMode;
  title: string;
  summary: string;
  boundary: string;
}> = [
  {
    value: 'knowledge_evidence_check',
    title: '确定性知识与规则核验',
    summary: '自动解析别名档案、检索现行制度桶、拉取审查红线与项目台账（可叠加外部查询模板）',
    boundary: '无需大模型密钥，纯确定性证据溯源',
  },
  {
    value: 'llm_grounded_analysis',
    title: '大模型循证深度研判',
    summary: '将挂载的知识文档、规则红线、台账与外部接口返回值注入服务端大模型做结构化研判',
    boundary: '依赖服务端大模型（未配置时 Fail-Closed 503）',
  },
  {
    value: 'connector_action_query',
    title: '外部系统连接器实时取数',
    summary: '通过已绑定的连接器动作模板向 ERP / OA / 财务系统发起参数化查询并提取关键字段',
    boundary: '凭据仅读服务端环境变量，未配置时 Fail-Closed',
  },
  {
    value: 'template_drafting',
    title: '零幻觉标准文书直填起草',
    summary: '基于绑定的企业标准文书模板直填公司资质、业绩与客户档案，生成可入库文书底稿',
    boundary: '严格禁止编造未入库事实数据',
  },
  {
    value: 'proposed_action_guard',
    title: '高风险整改与审批提案门禁',
    summary: '生成待人工批准的执行动作提案（建整改待办或外发预警），强制执行七要素与人工审批',
    boundary: '永久锁定高风险 + 强制人工审批',
  },
];

interface SkillBlueprint {
  id: string;
  label: string;
  hint: string;
  patch: Partial<SkillStudioFormState>;
}

const SKILL_BLUEPRINTS: SkillBlueprint[] = [
  {
    id: 'epc_contract_audit',
    label: 'EPC 合同红线核查',
    hint: '知识检索 + 规则匹配',
    patch: {
      slug: 'epc_contract_audit',
      displayName: '光伏 EPC 合同条款红线核验',
      category: '合规与文书',
      executionMode: 'knowledge_evidence_check',
      description:
        '当需要核查光伏 EPC 工程或采购合同中的预付款比例、质保金期限、违约金上限及供应商历史履约风险时调用本技能。自动匹配企业现行制度与供应商档案卡，屏蔽已废止制度。',
      inputFields: [
        { key: 'supplierName', label: '供应商名称或简称', required: true, placeholder: '例如：华东智造 / 隆基组件' },
        { key: 'contractClause', label: '待核查条款摘要', required: true, placeholder: '例如：预付款 40%，质保金 3%，无违约金上限' },
      ],
      boundBuckets: ['制度与红线', '公司家底与业绩'],
      boundRuleScenarios: ['EPC工程合同', '采购合同'],
      boundProfileKinds: ['供应商', '合同'],
      includeLedgerContext: true,
      instructions:
        '1. 对 supplierName 执行别名映射，优先暴露该供应商历史踩坑与违约记录。\n2. 对照「制度与红线」桶及 EPC/采购合同审查规则，逐项核验预付款、质保金、违约金上限。\n3. 关联项目台账检查该供应商当前在手项目是否存在阻塞或延期任务。\n4. 严禁引用已废止制度版本。',
      outputRequirements:
        '输出必须包含：风险等级（通过/需关注/高风险拦截）、命中的现行制度与条款原文、供应商历史踩坑提示，以及可直接替换的标准条款改写建议。',
      riskLevel: 'standard',
      requiresHumanApproval: false,
    },
  },
  {
    id: 'erp_payable_check',
    label: 'ERP 应付余额跨系统核对',
    hint: '外部连接器工具调用',
    patch: {
      slug: 'erp_payable_check',
      displayName: '供应商 ERP 应付余额与逾期核对',
      category: '跨系统核对',
      executionMode: 'connector_action_query',
      description:
        '在审批大额付款、采购对账或排查供应商催款异常时调用本技能。通过已绑定的 ERP 只读查询模板拉取实时应付余额与逾期天数，并与系统内合同/台账交叉核对。',
      inputFields: [
        { key: 'supplier', label: '供应商编码或简称', required: true, placeholder: '例如：huadong' },
        { key: 'contractNo', label: '关联合同编号（可选）', required: false, placeholder: '例如：HT-2026-0089' },
      ],
      boundBuckets: ['制度与红线'],
      boundRuleScenarios: ['采购合同'],
      boundProfileKinds: ['供应商', '合同'],
      includeLedgerContext: true,
      instructions:
        '1. 调用已绑定的外部连接器只读动作模板获取供应商实时应付余额与逾期天数。\n2. 若外部环境变量未配置，如实返回待配置凭据状态，严禁估算或伪造外部金额。\n3. 将返回余额与系统内供应商档案及逾期任务台账交叉比对，标注异常差额。',
      outputRequirements:
        '返回结构化核对表：外部接口实时状态、应付余额、逾期天数、关联项目状态，以及是否触发高风险付款审批阈值。',
      riskLevel: 'standard',
      requiresHumanApproval: false,
    },
  },
  {
    id: 'bid_draft_zero_hallucination',
    label: '零幻觉标书资质直填',
    hint: '标准模板直填起草',
    patch: {
      slug: 'bid_qualification_draft',
      displayName: '招投标资质与业绩零幻觉直填起草',
      category: '合规与文书',
      executionMode: 'template_drafting',
      description:
        '当需要起草投标资质响应函、公司业绩汇总表或项目汇报底稿时调用本技能。直接从企业标准模板与现行家底业绩档案直填，杜绝大模型编造资质证书号或合同金额。',
      inputFields: [
        { key: 'projectTitle', label: '拟投标项目名称', required: true, placeholder: '例如：华能 100MW 分布式光伏 EPC 项目' },
        { key: 'requirementsText', label: '招标文件关键资质要求', required: false, placeholder: '例如：近三年 50MW 以上光伏 EPC 业绩不少于 2 项' },
      ],
      boundBuckets: ['公司家底与业绩', '优秀范本与片段'],
      boundRuleScenarios: ['标书合规检查'],
      boundProfileKinds: ['公司家底', '客户', '项目'],
      includeLedgerContext: false,
      instructions:
        '1. 仅使用现行有效的「公司家底与业绩」档案卡与绑定标准文书模板直填。\n2. 凡档案中缺失的证书号、业绩金额或日期必须显式留空并标「待人工补填」，严禁补造。',
      outputRequirements: '产出持久化文书底稿 ID、已直填槽位数量与待人工复核的空缺槽位清单。',
      riskLevel: 'standard',
      requiresHumanApproval: false,
    },
  },
  {
    id: 'high_risk_payment_guard',
    label: '超额付款人工审批拦截',
    hint: '高风险受控提案',
    patch: {
      slug: 'payment_freeze_proposal',
      displayName: '异常合同付款冻结与整改提案',
      category: '受控动作',
      executionMode: 'proposed_action_guard',
      description:
        '当发现合同踩红线、供应商存在重大违约或付款超预算阈值需要发起整改待办/冻结预警时调用本技能。严格生成待人工批准提案，绝不绕过人工审批自动外发或落单。',
      inputFields: [
        { key: 'title', label: '提案标题', required: true, placeholder: '例如：暂停华东组件 320 万预付款并启动法务复核' },
        { key: 'detail', label: '异常事实与证据摘要', required: true, placeholder: '列出命中的红线条款、金额与来源单据' },
      ],
      boundBuckets: ['制度与红线'],
      boundRuleScenarios: ['采购合同', 'EPC工程合同'],
      boundProfileKinds: ['供应商', '合同'],
      includeLedgerContext: true,
      instructions:
        '1. 核验异常事实是否具备明确证据引用。\n2. 生成符合七要素门禁的待批提案，明确整改目标、建议责任岗位与截止时间要求。\n3. 所有外部写入或通知动作必须交由人工审批后方可触发。',
      outputRequirements: '输出待批提案卡片（提案标题、证据引用列表、建议动作类型、需人工确认项）。',
      riskLevel: 'high',
      requiresHumanApproval: true,
    },
  },
];

type StudioTab = 'identity' | 'grounding' | 'schema' | 'sop' | 'governance';
type InspectorTab = 'tool_call' | 'skill_md' | 'pipeline';

function buildSkillMarkdown(
  form: SkillStudioFormState,
  boundActions: ConnectorActionTemplate[],
  boundTemplate?: KnowledgeDocTemplate
): string {
  const effectiveSlug = form.slug.trim() || 'your_skill_slug';
  const skillName = `custom.${effectiveSlug.replace(/^custom\./, '')}`;
  const inputLines =
    form.inputFields.length > 0
      ? form.inputFields
          .map(
            (f) =>
              `- \`${f.key}\` (${f.required ? 'required' : 'optional'}): ${f.label}${f.placeholder ? ` — e.g. "${f.placeholder}"` : ''}`
          )
          .join('\n')
      : '- (无显式入参，支持上下文自动提取)';

  const toolLines =
    boundActions.length > 0
      ? boundActions
          .map(
            (a) =>
              `- \`${a.slug}\` (${a.httpMethod} ${a.pathTemplate}) · ${a.actionKind === 'write_action' ? '受控写入/需审批' : '只读查询'}${a.responseExtractPaths.length ? ` · 提取: ${a.responseExtractPaths.join(', ')}` : ''}`
          )
          .join('\n')
      : '- 未绑定外部连接器动作模板';

  const sampleInput: Record<string, string> = {};
  for (const f of form.inputFields) {
    if (!f.key.trim()) continue;
    sampleInput[f.key.trim()] = f.placeholder?.replace(/^例如[：:]\s*/, '') || `<${f.label || f.key}>`;
  }

  return [
    '---',
    `name: ${skillName}`,
    `display_name: "${form.displayName.replace(/"/g, '\\"') || '未命名企业技能'}"`,
    `version: "${form.version || 'v1.0'}"`,
    `category: "${form.category}"`,
    `execution_mode: ${form.executionMode}`,
    `risk_level: ${form.executionMode === 'proposed_action_guard' ? 'high' : form.riskLevel}`,
    `requires_human_approval: ${form.executionMode === 'proposed_action_guard' || form.requiresHumanApproval}`,
    `description: "${(form.description || '描述技能业务用途与触发条件').replace(/"/g, '\\"').replace(/\n+/g, ' ')}"`,
    '---',
    '',
    `# ${form.displayName || '企业业务技能'}`,
    '',
    '## Input Schema',
    inputLines,
    '',
    '## Grounded Knowledge & Tools',
    `- Knowledge Buckets: ${form.boundBuckets.length ? form.boundBuckets.join(', ') : '全部现行知识桶'}`,
    `- Profile Kinds: ${form.boundProfileKinds.length ? form.boundProfileKinds.join(', ') : '全部业务档案'}`,
    `- Compliance Rules: ${form.boundRuleScenarios.length ? form.boundRuleScenarios.join(', ') : '全部已启用规则'}`,
    `- Live Ledger Context: ${form.includeLedgerContext ? 'enabled' : 'disabled'}`,
    ...(boundTemplate ? [`- Standard Doc Template: ${boundTemplate.name} (${boundTemplate.id})`] : []),
    '',
    '### Bound Connector Action Templates',
    toolLines,
    '',
    '## Execution SOP',
    form.instructions.trim() || '1. 按绑定知识库与外部查询模板收集真实证据。\n2. 严禁编造未出现的金额、日期或主体信息。',
    '',
    '## Output Contract',
    form.outputRequirements.trim() || '输出明确研判结论、逐条证据来源与可执行建议。',
    '',
    '## Tool Call Example',
    '```json',
    JSON.stringify(
      {
        decision: 'call_skill',
        skillName,
        skillInput: sampleInput,
      },
      null,
      2
    ),
    '```',
  ].join('\n');
}

function parseSkillMarkdownImport(raw: string): Partial<SkillStudioFormState> | null {
  const text = raw.trim();
  if (!text) return null;
  const patch: Partial<SkillStudioFormState> = {};

  const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---/);
  let body = text;
  if (fmMatch) {
    body = text.slice(fmMatch[0].length).trim();
    const lines = fmMatch[1].split('\n');
    for (const line of lines) {
      const m = line.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/);
      if (!m) continue;
      const key = m[1].trim();
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (key === 'name') patch.slug = val.replace(/^custom\./, '').replace(/[^a-z0-9_]+/gi, '_').toLowerCase();
      if (key === 'display_name') patch.displayName = val;
      if (key === 'version') patch.version = val;
      if (key === 'description') patch.description = val;
      if (key === 'category' && SKILL_CATEGORIES.includes(val as EnterpriseCustomSkill['category'])) {
        patch.category = val as EnterpriseCustomSkill['category'];
      }
      if (key === 'execution_mode' && EXECUTION_MODES.some((e) => e.value === val)) {
        patch.executionMode = val as CustomSkillExecutionMode;
      }
      if (key === 'risk_level' && (val === 'standard' || val === 'high')) {
        patch.riskLevel = val;
      }
      if (key === 'requires_human_approval') {
        patch.requiresHumanApproval = val === 'true';
      }
    }
  }

  const sopMatch = body.match(/##\s*(?:Execution SOP|执行指令|核验步骤)\s*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (sopMatch) patch.instructions = sopMatch[1].trim();

  const outMatch = body.match(/##\s*(?:Output Contract|输出契约|输出要求)\s*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (outMatch) patch.outputRequirements = outMatch[1].trim();

  const schemaMatch = body.match(/##\s*(?:Input Schema|输入参数)\s*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (schemaMatch) {
    const parsedFields: CustomSkillInputField[] = [];
    for (const line of schemaMatch[1].split('\n')) {
      const m = line.match(/^-\s*`?([a-zA-Z0-9_]+)`?\s*(?:\(([^)]+)\))?\s*[:：]\s*(.+)$/);
      if (!m) continue;
      const key = m[1].trim();
      const flags = (m[2] || '').toLowerCase();
      const [labelPart, examplePart] = m[3].split(/\s+[—-]+\s*e\.g\.\s*/i);
      parsedFields.push({
        key,
        label: labelPart.trim().slice(0, 48),
        required: flags.includes('required') || flags.includes('必填'),
        placeholder: examplePart ? examplePart.trim().replace(/^["']|["']$/g, '').slice(0, 120) : undefined,
      });
    }
    if (parsedFields.length > 0) patch.inputFields = parsedFields;
  }

  if (!patch.instructions && body && !sopMatch) {
    patch.instructions = body.slice(0, 3800);
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

interface SkillStudioDialogProps {
  open: boolean;
  onClose: () => void;
  form: SkillStudioFormState;
  onChange: (next: SkillStudioFormState) => void;
  onSubmit: (e: FormEvent) => void;
  busy: boolean;
  error?: string | null;
  actionTemplates: ConnectorActionTemplate[];
  docTemplates: KnowledgeDocTemplate[];
  roles: Role[];
  departments: Department[];
  onNavigateActionTemplates: () => void;
}

export function SkillStudioDialog({
  open,
  onClose,
  form,
  onChange,
  onSubmit,
  busy,
  error,
  actionTemplates,
  docTemplates,
  roles,
  departments,
  onNavigateActionTemplates,
}: SkillStudioDialogProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>('identity');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('tool_call');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleFormSubmit = (e: FormEvent) => {
    const nameLen = form.displayName.trim().length;
    const descLen = form.description.trim().length;
    if (nameLen < 2 || nameLen > 60) {
      e.preventDefault();
      setActiveTab('identity');
      setLocalError('请先在「1. 发现元数据」填写 2~60 字的技能展示名称');
      return;
    }
    if (descLen < 6 || descLen > 500) {
      e.preventDefault();
      setActiveTab('identity');
      setLocalError('请先在「1. 发现元数据」填写 6~500 字的发现说明（描述业务用途与触发场景）');
      return;
    }
    setLocalError(null);
    onSubmit(e);
  };

  const boundActions = useMemo(
    () => actionTemplates.filter((t) => form.boundActionTemplateIds.includes(t.id)),
    [actionTemplates, form.boundActionTemplateIds]
  );

  const boundTemplate = useMemo(
    () => docTemplates.find((t) => t.id === form.boundTemplateId),
    [docTemplates, form.boundTemplateId]
  );

  const effectiveSkillName = `custom.${(form.slug.trim() || 'your_skill_slug').replace(/^custom\./, '')}`;

  const sampleInputObj = useMemo(() => {
    const obj: Record<string, string> = {};
    for (const f of form.inputFields) {
      if (!f.key.trim()) continue;
      obj[f.key.trim()] = f.placeholder?.replace(/^例如[：:]\s*/, '') || `<${f.label || f.key}>`;
    }
    return obj;
  }, [form.inputFields]);

  const jsonSchemaPreview = useMemo(() => {
    const properties: Record<string, { type: string; description: string; examples?: string[] }> = {};
    const required: string[] = [];
    for (const f of form.inputFields) {
      const k = f.key.trim();
      if (!k) continue;
      properties[k] = {
        type: 'string',
        description: f.label || k,
        ...(f.placeholder ? { examples: [f.placeholder.replace(/^例如[：:]\s*/, '')] } : {}),
      };
      if (f.required) required.push(k);
    }
    return {
      type: 'object',
      properties,
      required,
    };
  }, [form.inputFields]);

  const toolCallPreview = useMemo(
    () =>
      JSON.stringify(
        {
          decision: 'call_skill',
          thought: `根据业务场景调用 ${form.displayName || effectiveSkillName}`,
          skillName: effectiveSkillName,
          skillInput: sampleInputObj,
        },
        null,
        2
      ),
    [form.displayName, effectiveSkillName, sampleInputObj]
  );

  const skillMdPreview = useMemo(
    () => buildSkillMarkdown(form, boundActions, boundTemplate),
    [form, boundActions, boundTemplate]
  );

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    });
  };

  const toggleArrayItem = <T extends string>(list: T[], item: T): T[] =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  const updateInputField = (index: number, patch: Partial<CustomSkillInputField>) => {
    const next = form.inputFields.map((f, i) => (i === index ? { ...f, ...patch } : f));
    onChange({ ...form, inputFields: next });
  };

  const addInputField = (preset?: CustomSkillInputField) => {
    if (form.inputFields.length >= 12) return;
    const nextField: CustomSkillInputField = preset || {
      key: `param_${form.inputFields.length + 1}`,
      label: '',
      required: false,
      placeholder: '',
    };
    if (preset && form.inputFields.some((f) => f.key === preset.key)) return;
    onChange({ ...form, inputFields: [...form.inputFields, nextField] });
  };

  const removeInputField = (index: number) => {
    onChange({ ...form, inputFields: form.inputFields.filter((_, i) => i !== index) });
  };

  const syncParamsFromBoundActions = () => {
    const existingKeys = new Set(form.inputFields.map((f) => f.key));
    const additions: CustomSkillInputField[] = [];
    for (const tpl of boundActions) {
      for (const qp of tpl.queryParams || []) {
        if (qp.key && !existingKeys.has(qp.key)) {
          existingKeys.add(qp.key);
          additions.push({ ...qp });
        }
      }
      const matches = `${tpl.pathTemplate} ${tpl.bodyTemplate || ''}`.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g);
      for (const m of matches) {
        const key = m[1];
        if (key && !existingKeys.has(key)) {
          existingKeys.add(key);
          additions.push({ key, label: `${tpl.displayName}参数 ${key}`, required: true, placeholder: '' });
        }
      }
    }
    if (additions.length > 0) {
      onChange({ ...form, inputFields: [...form.inputFields, ...additions].slice(0, 12) });
    }
  };

  const applyBlueprint = (bp: SkillBlueprint) => {
    onChange({
      ...form,
      ...bp.patch,
      id: form.id,
      slug: form.id ? form.slug : bp.patch.slug || form.slug,
    });
  };

  const handleImportSkillMd = () => {
    const parsed = parseSkillMarkdownImport(importDraft);
    if (!parsed) {
      setImportError('未识别到有效的 SKILL.md Frontmatter 或章节，请检查格式');
      return;
    }
    onChange({
      ...form,
      ...parsed,
      id: form.id,
      slug: form.id ? form.slug : parsed.slug || form.slug,
    });
    setImportOpen(false);
    setImportDraft('');
    setImportError(null);
  };

  const isLockedHighRisk = form.executionMode === 'proposed_action_guard';

  const navTabs: Array<{ id: StudioTab; label: string; count?: number }> = [
    { id: 'identity', label: '1. 发现元数据' },
    {
      id: 'grounding',
      label: '2. 知识与工具绑定',
      count:
        form.boundBuckets.length +
        form.boundProfileKinds.length +
        form.boundRuleScenarios.length +
        form.boundActionTemplateIds.length,
    },
    { id: 'schema', label: '3. 工具入参契约', count: form.inputFields.length },
    { id: 'sop', label: '4. SOP 与输出契约' },
    { id: 'governance', label: '5. 权限与审批门禁' },
  ];

  const pipelineSteps = [
    {
      step: '01',
      title: '入参契约校验',
      detail:
        form.inputFields.length > 0
          ? `校验 ${form.inputFields.length} 个参数字段（必填 ${form.inputFields.filter((f) => f.required).length} 项）`
          : '接受自由上下文参数',
    },
    {
      step: '02',
      title: '确定性知识与台账挂载',
      detail: `知识桶 ${form.boundBuckets.length || '全部'} · 档案 ${form.boundProfileKinds.length || '全部'} · 规则 ${form.boundRuleScenarios.length || '全部'}${form.includeLedgerContext ? ' · 含项目台账' : ''}`,
    },
    ...(boundActions.length > 0
      ? [
          {
            step: '03',
            title: '外部连接器工具调用（Fail-Closed）',
            detail: boundActions.map((a) => `${a.httpMethod} ${a.displayName}`).join('、'),
          },
        ]
      : []),
    {
      step: boundActions.length > 0 ? '04' : '03',
      title: EXECUTION_MODES.find((m) => m.value === form.executionMode)?.title || form.executionMode,
      detail: EXECUTION_MODES.find((m) => m.value === form.executionMode)?.boundary || '',
    },
    {
      step: boundActions.length > 0 ? '05' : '04',
      title: 'RBAC 审计与结果回传',
      detail: `${isLockedHighRisk || form.requiresHumanApproval ? '需人工审批门禁 · ' : ''}写入只追加审计日志并向规划智能体返回证据链`,
    },
  ];

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      closedBy="closerequest"
      ariaLabel="企业技能编排工作台"
      className="max-w-6xl"
    >
      <form
        onSubmit={handleFormSubmit}
        className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden flex flex-col max-h-[90dvh]"
      >
        {/* Top Header */}
        <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex flex-wrap items-center justify-between gap-3 bg-[#F4F7FB]">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#0D306F]">
              {form.id ? `编辑企业技能 · ${form.displayName}` : '企业技能编排工作台（Agent Skill Studio）'}
            </h3>
            <p className="text-[12px] text-[#465B78] mt-0.5">
              按 Agent Skills 开放标准（SKILL.md + 强类型入参契约 + 知识/连接器工具绑定 + RBAC 治理）构建可被智能体发现和执行的真实技能
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setImportOpen((v) => !v);
              }}
              className={btnSecondary}
            >
              <Upload className="w-3.5 h-3.5 text-[#21569E]" />
              导入 SKILL.md
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="p-1.5 text-[#697D9B] hover:text-[#0F2544] rounded-md hover:bg-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Optional SKILL.md Importer Drawer */}
        {importOpen && (
          <div className="px-5 py-3 bg-[#EEF4FB] border-b border-[#B8D0EC] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-medium text-[#0D306F]">
                粘贴标准 SKILL.md（含 YAML Frontmatter、Input Schema、Execution SOP、Output Contract）
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="text-[12px] text-[#465B78] hover:text-[#0F2544] cursor-pointer"
              >
                收起
              </button>
            </div>
            <textarea
              rows={5}
              value={importDraft}
              onChange={(e) => setImportDraft(e.target.value)}
              placeholder={'---\nname: custom.contract_audit\ndisplay_name: "合同红线核验"\nexecution_mode: knowledge_evidence_check\ndescription: "当需要核验采购合同条款红线时触发"\n---\n## Execution SOP\n1. ...'}
              className={`${inputCls} font-mono text-[12px]`}
            />
            {importError && <div className="text-[12px] text-[#DC2626]">{importError}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setImportOpen(false)} className={btnSecondary}>
                取消
              </button>
              <button type="button" onClick={handleImportSkillMd} className={btnPrimary}>
                解析并回填表单
              </button>
            </div>
          </div>
        )}

        {(localError || error) && (
          <div className="px-5 py-2.5 bg-red-50 border-b border-red-200 text-[13px] text-[#B91C1C]">
            {localError || error}
          </div>
        )}

        {/* Section Tabs Bar */}
        <div className="px-5 py-2.5 border-b border-[#DCE5F2] bg-white flex items-center gap-1.5 overflow-x-auto">
          {navTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === t.id
                  ? 'bg-[#EEF4FB] text-[#0D306F] border border-[#B8D0EC]'
                  : 'text-[#465B78] hover:text-[#0F2544] hover:bg-[#F4F7FB] border border-transparent'
              }`}
            >
              {t.label}
              {t.count !== undefined && t.count > 0 && (
                <span className="ml-1.5 text-[12px] text-[#697D9B] tabular-nums">{t.count}</span>
              )}
            </button>
          ))}
        </div>

        {/* Main 2-Column Workspace */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Left Form Column */}
          <div className="lg:col-span-7 p-5 overflow-y-auto space-y-4 border-b lg:border-b-0 lg:border-r border-[#DCE5F2]">
            {activeTab === 'identity' && (
              <div className="space-y-4">
                {!form.id && (
                  <div className="space-y-2">
                    <div className="text-[13px] font-medium text-[#0D306F]">
                      从典型企业技能蓝图起步（一键填充五层完整规范）
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {SKILL_BLUEPRINTS.map((bp) => (
                        <button
                          key={bp.id}
                          type="button"
                          onClick={() => applyBlueprint(bp)}
                          className="text-left p-2.5 rounded-lg border border-[#DCE5F2] bg-[#F4F7FB] hover:border-[#21569E] hover:bg-[#EEF4FB] transition-colors cursor-pointer"
                        >
                          <div className="text-[13px] font-semibold text-[#0F2544]">{bp.label}</div>
                          <div className="text-[12px] text-[#465B78] mt-0.5">{bp.hint}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Field label="技能标识（Slug）" hint="自动加 custom. 前缀">
                    <input
                      disabled={Boolean(form.id)}
                      value={form.slug}
                      onChange={(e) => onChange({ ...form, slug: e.target.value })}
                      placeholder="epc_contract_audit"
                      className={`${inputCls} font-mono`}
                    />
                  </Field>
                  <Field label="所属分类">
                    <select
                      value={form.category}
                      onChange={(e) =>
                        onChange({ ...form, category: e.target.value as EnterpriseCustomSkill['category'] })
                      }
                      className={`${selectCls} w-full`}
                    >
                      {SKILL_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="语义版本号">
                    <input
                      value={form.version}
                      onChange={(e) => onChange({ ...form, version: e.target.value })}
                      placeholder="v1.0"
                      className={`${inputCls} font-mono`}
                    />
                  </Field>
                </div>

                <Field label="技能展示名称（2~60 字）">
                  <input
                    required
                    minLength={2}
                    maxLength={60}
                    value={form.displayName}
                    onChange={(e) => onChange({ ...form, displayName: e.target.value })}
                    placeholder="例如：光伏 EPC 合同条款红线核验"
                    className={inputCls}
                  />
                </Field>

                <Field
                  label="渐进式发现说明（Discovery Description · 6~500 字）"
                  hint="遵循 2026 Agent Skills 标准：规划智能体启动时仅加载名称与本段说明。请用第三人称写清「做什么 + 何时触发 + 关键业务词」。"
                >
                  <textarea
                    required
                    minLength={6}
                    maxLength={500}
                    rows={4}
                    value={form.description}
                    onChange={(e) => onChange({ ...form, description: e.target.value })}
                    placeholder="例如：当需要核查采购/EPC 合同中的预付款、质保金、违约金条款或供应商历史履约风险时调用本技能..."
                    className={inputCls}
                  />
                </Field>
              </div>
            )}

            {activeTab === 'grounding' && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="text-[13px] font-medium text-[#0F2544]">执行引擎模式</div>
                  <div className="space-y-2">
                    {EXECUTION_MODES.map((m) => {
                      const active = form.executionMode === m.value;
                      return (
                        <label
                          key={m.value}
                          className={`block p-3 rounded-lg border cursor-pointer transition-colors ${
                            active
                              ? 'border-[#21569E] bg-[#EEF4FB]'
                              : 'border-[#DCE5F2] bg-white hover:bg-[#F4F7FB]'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="radio"
                              name="executionMode"
                              checked={active}
                              onChange={() =>
                                onChange({
                                  ...form,
                                  executionMode: m.value,
                                  riskLevel: m.value === 'proposed_action_guard' ? 'high' : form.riskLevel,
                                  requiresHumanApproval:
                                    m.value === 'proposed_action_guard' ? true : form.requiresHumanApproval,
                                })
                              }
                              className="mt-1"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[13px] font-semibold text-[#0F2544]">{m.title}</span>
                                <span className="text-[12px] text-[#465B78]">{m.boundary}</span>
                              </div>
                              <div className="text-[12px] text-[#465B78] mt-0.5">{m.summary}</div>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {form.executionMode === 'template_drafting' && (
                  <Field
                    label="绑定标准文书模板"
                    hint="留空则默认选用知识库中首套现行有效模板"
                  >
                    <select
                      value={form.boundTemplateId}
                      onChange={(e) => onChange({ ...form, boundTemplateId: e.target.value })}
                      className={`${selectCls} w-full`}
                    >
                      <option value="">自动选用现行有效模板</option>
                      {docTemplates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} · {tpl.docType} ({tpl.version})
                        </option>
                      ))}
                    </select>
                  </Field>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div className="space-y-1.5">
                    <div className="text-[13px] font-medium text-[#0F2544]">限定企业知识桶（不选则检索全部现行桶）</div>
                    <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-1.5">
                      {KNOWLEDGE_BUCKETS.map((b) => (
                        <label key={b} className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.boundBuckets.includes(b)}
                            onChange={() =>
                              onChange({ ...form, boundBuckets: toggleArrayItem(form.boundBuckets, b) })
                            }
                          />
                          {b}
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[13px] font-medium text-[#0F2544]">别名解析档案卡（自动带出历史踩坑）</div>
                    <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] grid grid-cols-2 gap-1.5">
                      {PROFILE_KINDS.map((k) => (
                        <label key={k} className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.boundProfileKinds.includes(k)}
                            onChange={() =>
                              onChange({ ...form, boundProfileKinds: toggleArrayItem(form.boundProfileKinds, k) })
                            }
                          />
                          {k}
                        </label>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[13px] font-medium text-[#0F2544]">挂载合规审查红线场景（仅加载已启用规则）</div>
                  <div className="p-2.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {RULE_SCENARIOS.map((sc) => (
                      <label key={sc} className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.boundRuleScenarios.includes(sc)}
                          onChange={() =>
                            onChange({
                              ...form,
                              boundRuleScenarios: toggleArrayItem(form.boundRuleScenarios, sc),
                            })
                          }
                        />
                        {sc}
                      </label>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.includeLedgerContext}
                    onChange={(e) => onChange({ ...form, includeLedgerContext: e.target.checked })}
                  />
                  自动挂载当前授权范围内的在建项目与阻塞/逾期任务台账快照
                </label>

                {/* External Connector Action Templates (MCP/HTTP Tool Binding) */}
                <div className="space-y-2 pt-2 border-t border-[#DCE5F2]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-medium text-[#0D306F]">
                        绑定外部连接器工具 / 动作模板（最多 4 个）
                      </div>
                      <div className="text-[12px] text-[#465B78]">
                        让技能具备真实 ERP / OA / 财务接口取数能力，凭据仅从服务端环境变量注入
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {boundActions.length > 0 && (
                        <button
                          type="button"
                          onClick={syncParamsFromBoundActions}
                          className={btnSecondary}
                        >
                          <Wrench className="w-3.5 h-3.5 text-[#21569E]" />
                          同步模板入参到契约
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigateActionTemplates();
                        }}
                        className={btnSecondary}
                      >
                        去管理动作模板
                      </button>
                    </div>
                  </div>

                  {actionTemplates.length === 0 ? (
                    <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[13px] text-[#465B78]">
                      当前尚未创建外部连接器动作模板。如需对接金蝶/用友/泛微/企业微信 API，可点击右上角「去管理动作模板」先编排只读查询或受控写入模板。
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {actionTemplates.map((tpl) => {
                        const checked = form.boundActionTemplateIds.includes(tpl.id);
                        return (
                          <label
                            key={tpl.id}
                            className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                              checked
                                ? 'border-[#21569E] bg-[#EEF4FB]'
                                : 'border-[#DCE5F2] bg-white hover:bg-[#F4F7FB]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={!checked && form.boundActionTemplateIds.length >= 4}
                              onChange={() =>
                                onChange({
                                  ...form,
                                  boundActionTemplateIds: toggleArrayItem(form.boundActionTemplateIds, tpl.id),
                                })
                              }
                              className="mt-1"
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                                <span className="font-semibold text-[#0F2544]">{tpl.displayName}</span>
                                <span className="text-[12px] text-[#465B78]">
                                  {tpl.connectorName} · {tpl.actionKind === 'write_action' ? '受控写入' : '只读查询'} ·{' '}
                                  <span className={tpl.envVarConfigured ? 'text-[#0D9478]' : 'text-amber-700'}>
                                    {tpl.envVarConfigured ? '凭据就绪' : '待配环境变量'}
                                  </span>
                                </span>
                              </div>
                              <div className="text-[12px] font-mono text-[#465B78] truncate">
                                {tpl.httpMethod} {tpl.pathTemplate}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'schema' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-medium text-[#0D306F]">
                      强类型工具入参字段（最多 12 个）
                    </div>
                    <div className="text-[12px] text-[#465B78]">
                      这些字段会实时注入规划智能体的工具目录，并在执行时触发必填校验及外部连接器路径变量替换（如 {'{{supplier}}'}）。
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={form.inputFields.length >= 12}
                    onClick={() => addInputField()}
                    className={btnSecondary}
                  >
                    <Plus className="w-3.5 h-3.5 text-[#21569E]" />
                    新增参数字段
                  </button>
                </div>

                {/* Quick preset fields */}
                <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                  <span className="text-[#697D9B]">常用业务入参快添：</span>
                  {[
                    { key: 'supplier', label: '供应商名称/编码', required: true, placeholder: '例如：华东智造组件' },
                    { key: 'contractNo', label: '合同编号', required: false, placeholder: '例如：HT-2026-0089' },
                    { key: 'bidRequirement', label: '招标/合规核查要求', required: true, placeholder: '例如：预付款与质保金红线' },
                    { key: 'projectTitle', label: '项目名称', required: false, placeholder: '例如：华能 100MW 光伏 EPC' },
                    { key: 'amountWan', label: '涉及金额（万元）', required: false, placeholder: '例如：120' },
                  ].map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() => addInputField(preset)}
                      className="px-2 py-1 rounded border border-[#DCE5F2] bg-[#F4F7FB] text-[#21569E] hover:bg-[#EEF4FB] cursor-pointer"
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>

                {form.inputFields.length === 0 ? (
                  <div className="p-4 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[13px] text-[#465B78] text-center">
                    当前未定义结构化入参，智能体调用时将按自由上下文传参。建议至少定义 1~3 个核心业务参数以提升调用准确率。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {form.inputFields.map((field, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <div className="sm:col-span-4">
                            <input
                              value={field.key}
                              onChange={(e) =>
                                updateInputField(idx, {
                                  key: e.target.value.replace(/[^a-zA-Z0-9_]/g, ''),
                                })
                              }
                              placeholder="参数英文键名 (如 supplier)"
                              className={`${inputCls} font-mono text-[12px]`}
                            />
                          </div>
                          <div className="sm:col-span-5">
                            <input
                              value={field.label}
                              onChange={(e) => updateInputField(idx, { label: e.target.value })}
                              placeholder="中文含义（展示给智能体与沙箱）"
                              className={`${inputCls} text-[12px]`}
                            />
                          </div>
                          <div className="sm:col-span-3 flex items-center justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-[12px] text-[#0F2544] cursor-pointer whitespace-nowrap">
                              <input
                                type="checkbox"
                                checked={field.required}
                                onChange={(e) => updateInputField(idx, { required: e.target.checked })}
                              />
                              必填
                            </label>
                            <button
                              type="button"
                              onClick={() => removeInputField(idx)}
                              aria-label="删除参数字段"
                              className="p-1 text-[#697D9B] hover:text-[#DC2626] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <input
                          value={field.placeholder || ''}
                          onChange={(e) => updateInputField(idx, { placeholder: e.target.value })}
                          placeholder="示例值（会同时用于生成右侧工具调用示例与沙箱默认提示）"
                          className={`${inputCls} text-[12px]`}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'sop' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[13px] font-medium text-[#0D306F]">
                    标准化执行规程（Procedural SOP · 对应 SKILL.md 正文）
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...form,
                        instructions:
                          form.instructions.trim() ||
                          '1. 【前置核验】解析入参中的实体简称并映射标准企业档案，暴露历史踩坑记录。\n2. 【证据交叉比对】仅基于现行有效制度、审查规则与外部接口返回值做交叉核对，屏蔽废止文档。\n3. 【异常处理】当外部凭据缺失或台账无记录时，严格 Fail-Closed 如实披露，严禁推算编造。\n4. 【治理门禁】涉及超阈值金额或外部写入动作时，转入待人工批准提案队列。',
                      })
                    }
                    className={btnSecondary}
                  >
                    插入标准四步 SOP 框架
                  </button>
                </div>

                <Field
                  label="执行指令 / 核验步骤（最多 4000 字）"
                  hint="只写企业专属业务口径、异常判定标准与禁止事项，不浪费上下文解释通用常识。"
                >
                  <textarea
                    rows={7}
                    maxLength={4000}
                    value={form.instructions}
                    onChange={(e) => onChange({ ...form, instructions: e.target.value })}
                    placeholder="1. 检查前置条件与别名映射...\n2. 对照现行制度红线与外部接口数据...\n3. 发现违约/超额风险时的判定口径..."
                    className={inputCls}
                  />
                </Field>

                <Field
                  label="结构化输出契约（Output Requirements · 最多 2000 字）"
                  hint="明确要求返回的研判分级、必填证据来源字段及建议动作格式（大模型循证模式下会直接注入系统指令）。"
                >
                  <textarea
                    rows={4}
                    maxLength={2000}
                    value={form.outputRequirements}
                    onChange={(e) => onChange({ ...form, outputRequirements: e.target.value })}
                    placeholder="例如：必须输出 1）综合结论（通过/需关注/高风险拦截）；2）逐条证据来源（制度名称/单据号）；3）可直接落地的整改或条款改写建议。"
                    className={inputCls}
                  />
                </Field>
              </div>
            )}

            {activeTab === 'governance' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="技能风险等级">
                    <select
                      disabled={isLockedHighRisk}
                      value={isLockedHighRisk ? 'high' : form.riskLevel}
                      onChange={(e) =>
                        onChange({ ...form, riskLevel: e.target.value as 'standard' | 'high' })
                      }
                      className={`${selectCls} w-full`}
                    >
                      <option value="standard">标准风险（常规核查 / 查询 / 起草）</option>
                      <option value="high">高风险（受控动作 / 敏感决策）</option>
                    </select>
                  </Field>

                  <Field label="部门数据隔离范围">
                    <select
                      value={form.departmentId}
                      onChange={(e) => onChange({ ...form, departmentId: e.target.value })}
                      className={`${selectCls} w-full`}
                    >
                      <option value="">全公司通用（所有授权部门可见）</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          仅限「{d.name}」部门使用
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>

                <div className="p-3.5 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] space-y-2.5 text-[13px] text-[#0F2544]">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isLockedHighRisk}
                      checked={isLockedHighRisk || form.requiresHumanApproval}
                      onChange={(e) => onChange({ ...form, requiresHumanApproval: e.target.checked })}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-medium">执行敏感结果前必须经人工审批</div>
                      <div className="text-[12px] text-[#465B78]">
                        {isLockedHighRisk
                          ? '当前为「高风险动作提案门禁」模式，服务端强制锁定人工审批与七要素校验。'
                          : '开启后智能体将把该技能标记为需人工把关，严格禁止静默外发或自动落单。'}
                      </div>
                    </div>
                  </label>

                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.enabled}
                      onChange={(e) => onChange({ ...form, enabled: e.target.checked })}
                    />
                    <span className="font-medium">保存后立即启用并注册到「AI 专项排查」技能池</span>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[13px] font-medium text-[#0F2544]">
                    RBAC 角色调用白名单（不勾选则向所有符合全局策略的角色开放）
                  </div>
                  {roles.length === 0 ? (
                    <div className="text-[12px] text-[#697D9B]">暂未加载角色列表，默认遵循全局治理策略。</div>
                  ) : (
                    <div className="p-3 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {roles.map((r) => (
                        <label key={r.id} className="flex items-center gap-2 text-[13px] text-[#0F2544] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.allowedRoleCodes.includes(r.code)}
                            onChange={() =>
                              onChange({
                                ...form,
                                allowedRoleCodes: toggleArrayItem(form.allowedRoleCodes, r.code),
                              })
                            }
                          />
                          <span className="truncate">
                            {r.name} <span className="text-[12px] font-mono text-[#697D9B]">({r.code})</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {isLockedHighRisk && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-[12px] text-amber-900 flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                    <span>
                      高风险技能受全局 AI 治理底线保护：始终强制执行七要素门禁、证据溯源与只追加审计留痕。
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Live Inspector Column: Tool-Calling Examples, SKILL.md, Pipeline */}
          <div className="lg:col-span-5 bg-[#F4F7FB] flex flex-col min-h-0 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#DCE5F2] flex items-center justify-between gap-2 bg-white">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'tool_call', label: '工具调用示例', icon: Code2 },
                    { id: 'skill_md', label: 'SKILL.md 规范', icon: FileCode2 },
                    { id: 'pipeline', label: '执行链路', icon: GitBranch },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setInspectorTab(item.id)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer transition-colors ${
                        inspectorTab === item.id
                          ? 'bg-[#EEF4FB] text-[#0D306F]'
                          : 'text-[#465B78] hover:text-[#0F2544]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
              {inspectorTab !== 'pipeline' && (
                <button
                  type="button"
                  onClick={() =>
                    copyText(inspectorTab, inspectorTab === 'tool_call' ? toolCallPreview : skillMdPreview)
                  }
                  className="inline-flex items-center gap-1 text-[12px] text-[#21569E] hover:text-[#174A8D] cursor-pointer"
                >
                  {copiedKey === inspectorTab ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey === inspectorTab ? '已复制' : '复制'}
                </button>
              )}
            </div>

            <div className="p-4 overflow-y-auto flex-1 space-y-3 text-[12px]">
              {inspectorTab === 'tool_call' && (
                <>
                  <div className="space-y-1">
                    <div className="font-semibold text-[#0D306F]">1. 智能体规划器工具调用示例</div>
                    <p className="text-[#465B78]">
                      「AI 专项排查」智能体将看到技能名称、描述及入参字段，并按下方 JSON 契约发起真实调用：
                    </p>
                    <pre className="p-3 rounded-lg bg-[#0F2544] text-[#E6EEF9] font-mono text-[11.5px] leading-relaxed overflow-x-auto">
                      {toolCallPreview}
                    </pre>
                  </div>

                  <div className="space-y-1">
                    <div className="font-semibold text-[#0D306F]">2. 工具入参 JSON Schema</div>
                    <pre className="p-3 rounded-lg bg-white border border-[#DCE5F2] text-[#0F2544] font-mono text-[11.5px] leading-relaxed overflow-x-auto">
                      {JSON.stringify(jsonSchemaPreview, null, 2)}
                    </pre>
                  </div>

                  <div className="space-y-1">
                    <div className="font-semibold text-[#0D306F]">3. 外部连接器 HTTP 调用映射</div>
                    {boundActions.length === 0 ? (
                      <div className="p-3 rounded-lg bg-white border border-[#DCE5F2] text-[#465B78]">
                        当前未绑定外部连接器动作模板。可在「2. 知识与工具绑定」勾选 ERP/OA 查询模板，此处将实时预览参数化 HTTP 请求与字段提取路径。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {boundActions.map((tpl) => {
                          const renderedPath = tpl.pathTemplate.replace(
                            /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
                            (_m, k) => encodeURIComponent(sampleInputObj[k] || `<${k}>`)
                          );
                          return (
                            <div
                              key={tpl.id}
                              className="p-2.5 rounded-lg bg-white border border-[#DCE5F2] space-y-1"
                            >
                              <div className="font-medium text-[#0F2544]">
                                {tpl.displayName} · <span className="text-[#465B78]">{tpl.connectorName}</span>
                              </div>
                              <div className="font-mono text-[11px] text-[#21569E] break-all">
                                {tpl.httpMethod} {renderedPath}
                              </div>
                              {tpl.responseExtractPaths.length > 0 && (
                                <div className="text-[#465B78]">
                                  提取字段：<span className="font-mono">{tpl.responseExtractPaths.join(', ')}</span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}

              {inspectorTab === 'skill_md' && (
                <div className="space-y-2">
                  <div className="text-[#465B78]">
                    实时同步为 2026 Agent Skills 开放标准格式（YAML Frontmatter + Markdown SOP + Tool Call 示例），支持团队 Git 版本评审与跨环境导入导出：
                  </div>
                  <pre className="p-3 rounded-lg bg-[#0F2544] text-[#E6EEF9] font-mono text-[11.5px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-words">
                    {skillMdPreview}
                  </pre>
                </div>
              )}

              {inspectorTab === 'pipeline' && (
                <div className="space-y-2.5">
                  <div className="text-[#465B78]">
                    点击保存并触发执行时，后端执行引擎（EnterpriseSkillRegistry）将按以下确定性链路运行：
                  </div>
                  <div className="space-y-2">
                    {pipelineSteps.map((s) => (
                      <div key={s.step} className="p-3 rounded-lg bg-white border border-[#DCE5F2]">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-semibold text-[#21569E] tabular-nums">
                            {s.step}
                          </span>
                          <span className="font-semibold text-[#0F2544] text-[13px]">{s.title}</span>
                        </div>
                        <div className="text-[#465B78] mt-1 leading-relaxed">{s.detail}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3 border-t border-[#DCE5F2] flex flex-wrap items-center justify-between gap-3 bg-[#F4F7FB]">
          <div className="text-[12px] text-[#465B78] tabular-nums">
            标识 <span className="font-mono text-[#0F2544]">{effectiveSkillName}</span> · 入参 {form.inputFields.length} 项 · 绑定外部工具{' '}
            {form.boundActionTemplateIds.length} 个
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busy} className={btnPrimary}>
              {busy ? '保存中...' : form.id ? '更新企业技能' : '保存并注册到技能池'}
            </button>
          </div>
        </div>
      </form>
    </NativeDialog>
  );
}
