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

const DEFAULT_PROFILE_LABELS: Record<string, string> = {
  full: '全量企业版',
  'e9-lite': 'E9 智能审批 Lite 版',
  'approval-only': '极简审批版',
  'knowledge-only': '知识与文书版',
  custom: '自定义能力包组合',
};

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
