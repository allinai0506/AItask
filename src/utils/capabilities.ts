import type {
  CapabilityPackId,
  CapabilityPackMeta,
  NavModule,
  SystemCapabilitiesPayload,
} from '../types/domain';

export const ALL_CAPABILITY_PACKS: readonly CapabilityPackId[] = [
  'core',
  'pack-approval',
  'pack-tasks',
  'pack-knowledge',
  'pack-agents',
  'pack-aibase',
] as const;

export const CAPABILITY_PACK_CATALOG: Record<CapabilityPackId, CapabilityPackMeta> = {
  core: {
    id: 'core',
    name: '核心底座 (Core)',
    description: '身份认证与企微免登、RBAC/部门权限隔离、不可变审计日志、统一 LLM 网关与系统配置（必选）。',
    mandatory: true,
    modules: ['organization', 'admincenter'],
  },
  'pack-approval': {
    id: 'pack-approval',
    name: '泛微 E9 智能审批副驾',
    description: '个人审批代理（预审归类 / 批量签批 / 规则编译）与泛微 OA E9 原生 RSA / paService 连接器。',
    mandatory: false,
    modules: ['approvalagent'],
  },
  'pack-tasks': {
    id: 'pack-tasks',
    name: '任务中枢与战略看板',
    description: '七要素强门禁、多源会议采集收件箱、项目与甘特图、风险预警催办、AI 主动发现与经营复盘报表。',
    mandatory: false,
    modules: ['dashboard', 'inbox', 'projects', 'workitems', 'risks', 'discovery', 'analytics'],
  },
  'pack-knowledge': {
    id: 'pack-knowledge',
    name: '知识库与合规文书',
    description: '分类制度文档库、业务档案、合规审查与 DocStudio 智能起草（支撑审批与风控依据溯源）。',
    mandatory: false,
    modules: ['knowledge', 'docstudio'],
  },
  'pack-agents': {
    id: 'pack-agents',
    name: '智能体编排与全量集成',
    description: 'DAG 多智能体执行中心、AI 专项排查（Goal Agent）、企业技能工厂、8 大连接器与低代码工作流。',
    mandatory: false,
    modules: ['agents', 'goalagent', 'integrations'],
  },
  'pack-aibase': {
    id: 'pack-aibase',
    name: '通用企业 AI 底座 (M1–M4)',
    description: '统一 AI/MCP 网关、OpenAPI→MCP、隔离 Python 沙箱、轻语义层、BBox 混合检索、C/S 试点、多租户与老系统 DOM 适配器。',
    mandatory: false,
    modules: [],
  },
};

export const CAPABILITY_PRESETS: Record<string, readonly CapabilityPackId[]> = {
  full: ALL_CAPABILITY_PACKS,
  all: ALL_CAPABILITY_PACKS,
  'ai-hub': ['core', 'pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase'],
  ai_hub: ['core', 'pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase'],
  'e9-ai-hub': ['core', 'pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase'],
  'standard-hub': ['core', 'pack-approval', 'pack-knowledge', 'pack-agents', 'pack-aibase'],
  'e9-lite': ['core', 'pack-approval', 'pack-knowledge'],
  e9_lite: ['core', 'pack-approval', 'pack-knowledge'],
  lite: ['core', 'pack-approval', 'pack-knowledge'],
  'approval-only': ['core', 'pack-approval'],
  approval_only: ['core', 'pack-approval'],
  'knowledge-only': ['core', 'pack-knowledge'],
  knowledge_only: ['core', 'pack-knowledge'],
};

export const MODULE_CAPABILITY_PACK: Record<NavModule, CapabilityPackId> = {
  organization: 'core',
  admincenter: 'core',
  approvalagent: 'pack-approval',
  dashboard: 'pack-tasks',
  inbox: 'pack-tasks',
  projects: 'pack-tasks',
  workitems: 'pack-tasks',
  risks: 'pack-tasks',
  discovery: 'pack-tasks',
  analytics: 'pack-tasks',
  knowledge: 'pack-knowledge',
  docstudio: 'pack-knowledge',
  agents: 'pack-agents',
  goalagent: 'pack-agents',
  integrations: 'pack-agents',
};

const VALID_PACK_SET = new Set<string>(ALL_CAPABILITY_PACKS);

export const AI_HUB_REQUIRED_PACKS: readonly CapabilityPackId[] = [
  'core',
  'pack-approval',
  'pack-knowledge',
  'pack-agents',
  'pack-aibase',
] as const;

export const DEFAULT_PROFILE_LABELS: Record<string, string> = {
  full: '全量企业版',
  'ai-hub': '标准化企业 AI 智能中枢版',
  'e9-lite': 'E9 智能审批副驾版 (Lite)',
  'approval-only': '极简审批场景包',
  'knowledge-only': '知识与文书场景包',
  custom: '自定义能力包组合',
};

export interface DeliveryProfileDefinition {
  profileId: 'approval-only' | 'knowledge-only' | 'e9-lite' | 'ai-hub' | 'full';
  profileLabel: string;
  tier: 'scenario_copilot' | 'ai_hub' | 'full_suite';
  positioning: string;
  recommendedFor: string;
  enabledPacks: readonly CapabilityPackId[];
  upgradeTargetProfile: string | null;
  highlights: string[];
  limitations: string[];
}

export const DELIVERY_PROFILE_DEFINITIONS: readonly DeliveryProfileDefinition[] = [
  {
    profileId: 'approval-only',
    profileLabel: DEFAULT_PROFILE_LABELS['approval-only'],
    tier: 'scenario_copilot',
    positioning: '单一审批副驾场景包（不含知识库检索、Agent 编排与通用 AI 底座）',
    recommendedFor: '仅需验证泛微 E9 表单读取与审批意见草稿回填的极简 PoC',
    enabledPacks: CAPABILITY_PRESETS['approval-only'],
    upgradeTargetProfile: 'e9-lite',
    highlights: ['泛微 E9 嵌入审批卡与基础预审', '最小部署面与权限审计'],
    limitations: ['无知识库制度溯源', '无技能工厂、MCP 网关、企业本体与自主 Agent'],
  },
  {
    profileId: 'knowledge-only',
    profileLabel: DEFAULT_PROFILE_LABELS['knowledge-only'],
    tier: 'scenario_copilot',
    positioning: '制度知识库与合规文书场景包',
    recommendedFor: '法务/招投标部门独立部署合同审查与零幻觉文书起草',
    enabledPacks: CAPABILITY_PRESETS['knowledge-only'],
    upgradeTargetProfile: 'ai-hub',
    highlights: ['四桶制度文档库与别名档案', '合规红线审查与模板直填起草'],
    limitations: ['无审批代理与泛微 E9 集成', '无技能工厂、MCP 网关与自主 Agent'],
  },
  {
    profileId: 'e9-lite',
    profileLabel: DEFAULT_PROFILE_LABELS['e9-lite'],
    tier: 'scenario_copilot',
    positioning: '泛微 E9 智能审批副驾场景包（非完整企业 AI 智能中枢）',
    recommendedFor: '一期快速试点泛微 E9 审批预审、制度依据溯源与意见草稿回填',
    enabledPacks: CAPABILITY_PRESETS['e9-lite'],
    upgradeTargetProfile: 'ai-hub',
    highlights: ['个人审批代理 + 授权电子围栏内核', '知识库制度溯源与 DocStudio 合规审查', 'L1/L2/L3 三档泛微 E9 集成交付包'],
    limitations: ['未启用 pack-agents（技能工厂 / Goal Agent / DAG 编排 / 连接器中心）', '未启用 pack-aibase（MCP 网关 / 企业本体 / Python 沙箱 / 混合检索）'],
  },
  {
    profileId: 'ai-hub',
    profileLabel: DEFAULT_PROFILE_LABELS['ai-hub'],
    tier: 'ai_hub',
    positioning: '标准化企业 AI 智能中枢（保留客户现有 OA/任务系统，补齐统一能力总线与治理底座）',
    recommendedFor: '购买统一技能→MCP→电子围栏→本体→自主审批闭环的企业客户',
    enabledPacks: CAPABILITY_PRESETS['ai-hub'],
    upgradeTargetProfile: 'full',
    highlights: ['统一能力总线（Skills + MCP + 连接器动作 + DAG/Goal Agent）', '统一电子围栏与正式授权代理审批', '轻量企业本体层与技能评估/回放/回滚闭环'],
    limitations: ['未启用 HAFlow 独立任务中枢与经营看板（pack-tasks）'],
  },
  {
    profileId: 'full',
    profileLabel: DEFAULT_PROFILE_LABELS.full,
    tier: 'full_suite',
    positioning: '全量企业 AI 任务中枢（完整智能底座 + 任务协作与战略经营看板）',
    recommendedFor: '同时需要 AI 智能中枢与七要素任务协作、项目甘特图、经营复盘看板的企业',
    enabledPacks: ALL_CAPABILITY_PACKS,
    upgradeTargetProfile: null,
    highlights: ['包含标准化企业 AI 智能中枢全部能力', '包含七要素门禁、项目协同、风险预警与战略看板'],
    limitations: ['涉及真实外部 ERP/OA/LLM 的能力需客户现场注入生产凭据验收'],
  },
];

const DEFAULT_MODULE_PRIORITY: readonly NavModule[] = [
  'dashboard',
  'approvalagent',
  'knowledge',
  'docstudio',
  'goalagent',
  'agents',
  'integrations',
  'admincenter',
];

export function resolveDefaultModule(enabledPacks: readonly CapabilityPackId[]): NavModule {
  const packSet = new Set<CapabilityPackId>(enabledPacks);
  for (const mod of DEFAULT_MODULE_PRIORITY) {
    if (packSet.has(MODULE_CAPABILITY_PACK[mod])) return mod;
  }
  return 'admincenter';
}

export function isAiHubComplete(enabledPacks: readonly CapabilityPackId[]): boolean {
  const packSet = new Set<CapabilityPackId>(enabledPacks);
  return AI_HUB_REQUIRED_PACKS.every((p) => packSet.has(p));
}

function buildDeliveryMeta(
  profileId: string,
  enabledPacks: readonly CapabilityPackId[]
): NonNullable<SystemCapabilitiesPayload['delivery']> {
  const aiHubComplete = isAiHubComplete(enabledPacks);
  const def = DELIVERY_PROFILE_DEFINITIONS.find((d) => d.profileId === profileId);
  if (def) {
    return {
      tier: def.tier,
      positioning: def.positioning,
      recommendedFor: def.recommendedFor,
      aiHubComplete,
      upgradeTargetProfile: def.upgradeTargetProfile,
    };
  }
  return {
    tier: 'custom',
    positioning: aiHubComplete
      ? '自定义组合（已满足标准化企业 AI 智能中枢最小能力集）'
      : '自定义场景包组合（未启用完整企业 AI 智能中枢必需能力包）',
    recommendedFor: '按客户合同定制裁剪的模块组合',
    aiHubComplete,
    upgradeTargetProfile: aiHubComplete ? 'full' : 'ai-hub',
  };
}

export function resolveEnabledCapabilityPacks(rawEnv?: string | null): SystemCapabilitiesPayload {
  const rawInput = String(rawEnv ?? '').trim();
  const enabledSet = new Set<CapabilityPackId>(['core']);
  const unknownTokens: string[] = [];
  let profileId = 'full';

  if (!rawInput || rawInput.toLowerCase() === 'all' || rawInput.toLowerCase() === 'full') {
    for (const p of ALL_CAPABILITY_PACKS) enabledSet.add(p);
    profileId = 'full';
  } else {
    const tokens = rawInput
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);

    if (tokens.length === 1 && CAPABILITY_PRESETS[tokens[0]]) {
      const presetKey = tokens[0];
      for (const p of CAPABILITY_PRESETS[presetKey]) enabledSet.add(p);
      profileId = presetKey.replace(/_/g, '-');
      if (profileId === 'all') profileId = 'full';
      if (profileId === 'lite') profileId = 'e9-lite';
      if (profileId === 'e9-ai-hub' || profileId === 'standard-hub') profileId = 'ai-hub';
    } else {
      for (const token of tokens) {
        if (CAPABILITY_PRESETS[token]) {
          for (const p of CAPABILITY_PRESETS[token]) enabledSet.add(p);
        } else if (VALID_PACK_SET.has(token)) {
          enabledSet.add(token as CapabilityPackId);
        } else {
          unknownTokens.push(token);
        }
      }
      const isAll = ALL_CAPABILITY_PACKS.every((p) => enabledSet.has(p));
      if (isAll) {
        profileId = 'full';
      } else if (
        enabledSet.size === 5 &&
        AI_HUB_REQUIRED_PACKS.every((p) => enabledSet.has(p))
      ) {
        profileId = 'ai-hub';
      } else if (
        enabledSet.size === 3 &&
        enabledSet.has('core') &&
        enabledSet.has('pack-approval') &&
        enabledSet.has('pack-knowledge')
      ) {
        profileId = 'e9-lite';
      } else if (enabledSet.size === 2 && enabledSet.has('core') && enabledSet.has('pack-approval')) {
        profileId = 'approval-only';
      } else if (enabledSet.size === 2 && enabledSet.has('core') && enabledSet.has('pack-knowledge')) {
        profileId = 'knowledge-only';
      } else {
        profileId = 'custom';
      }
    }
  }

  const enabledPacks = ALL_CAPABILITY_PACKS.filter((p) => enabledSet.has(p));
  const disabledPacks = ALL_CAPABILITY_PACKS.filter((p) => !enabledSet.has(p));
  const enabledModules = (Object.keys(MODULE_CAPABILITY_PACK) as NavModule[]).filter((mod) =>
    enabledSet.has(MODULE_CAPABILITY_PACK[mod])
  );
  const isLite = disabledPacks.length > 0;
  const profileLabel = DEFAULT_PROFILE_LABELS[profileId] || DEFAULT_PROFILE_LABELS.custom;
  const defaultModule = resolveDefaultModule(enabledPacks);

  return {
    profileId,
    profileLabel,
    isLite,
    enabledPacks,
    disabledPacks,
    enabledModules,
    defaultModule,
    unknownTokens,
    packs: ALL_CAPABILITY_PACKS.map((id) => ({
      ...CAPABILITY_PACK_CATALOG[id],
      enabled: enabledSet.has(id),
    })),
    delivery: buildDeliveryMeta(profileId, enabledPacks),
  };
}

export const FULL_CAPABILITIES_DEFAULT: SystemCapabilitiesPayload = resolveEnabledCapabilityPacks('full');

export function isPackEnabled(
  enabledPacks: readonly CapabilityPackId[] | undefined | null,
  pack: CapabilityPackId
): boolean {
  if (pack === 'core') return true;
  if (!enabledPacks || enabledPacks.length === 0) return true;
  return enabledPacks.includes(pack);
}

export function isNavModuleEnabled(
  enabledPacks: readonly CapabilityPackId[] | undefined | null,
  mod: NavModule
): boolean {
  return isPackEnabled(enabledPacks, MODULE_CAPABILITY_PACK[mod]);
}
