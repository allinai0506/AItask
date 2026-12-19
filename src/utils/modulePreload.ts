import { ComponentType, LazyExoticComponent, lazy } from 'react';
import { prefetchApiGet, prefetchReadOnlyPreReview } from '../services/apiClient';
import { CapabilityPackId, NavModule } from '../types/domain';
import { isNavModuleEnabled, isPackEnabled } from './capabilities';

type ModuleImporter = () => Promise<{ default: ComponentType }>;

export interface PrefetchEndpointSpec {
  path: string;
  requiredPermission?: string;
  requiredPack?: CapabilityPackId;
}

const wrap = <T extends Record<string, unknown>>(p: Promise<T>, key: keyof T): Promise<{ default: ComponentType }> =>
  p.then((m) => ({ default: m[key] as ComponentType }));

const MODULE_IMPORTERS: Record<NavModule, ModuleImporter> = {
  dashboard: () => wrap(import('../components/modules/DashboardView'), 'DashboardView'),
  inbox: () => wrap(import('../components/modules/InboxView'), 'InboxView'),
  discovery: () => wrap(import('../components/modules/DiscoveryView'), 'DiscoveryView'),
  projects: () => wrap(import('../components/modules/ProjectsView'), 'ProjectsView'),
  workitems: () => wrap(import('../components/modules/ProjectsView'), 'ProjectsView'),
  agents: () => wrap(import('../components/modules/AgentsView'), 'AgentsView'),
  risks: () => wrap(import('../components/modules/RisksView'), 'RisksView'),
  analytics: () => wrap(import('../components/modules/AnalyticsView'), 'AnalyticsView'),
  integrations: () => wrap(import('../components/modules/IntegrationsView'), 'IntegrationsView'),
  organization: () => wrap(import('../components/modules/OrganizationView'), 'OrganizationView'),
  knowledge: () => wrap(import('../components/modules/KnowledgeHubView'), 'KnowledgeHubView'),
  docstudio: () => wrap(import('../components/modules/DocStudioView'), 'DocStudioView'),
  goalagent: () => wrap(import('../components/modules/GoalAgentView'), 'GoalAgentView'),
  approvalagent: () => wrap(import('../components/modules/PersonalApprovalAgentView'), 'PersonalApprovalAgentView'),
  admincenter: () => wrap(import('../components/modules/SystemAdminConsoleView'), 'SystemAdminConsoleView'),
};

// Exact query strings matching each module's mount fetches, strictly RBAC-gated (I8)
export const MODULE_API_PREFETCH: Partial<Record<NavModule, PrefetchEndpointSpec[]>> = {
  approvalagent: [{ path: '/approval-agent/profile' }],
  inbox: [{ path: '/connectors/tencent-meeting/config' }],
  goalagent: [{ path: '/goal-agent/skills' }, { path: '/goal-agent/missions' }],
  docstudio: [
    { path: '/doc-studio/overview' },
    { path: '/doc-studio/reviews' },
    { path: '/doc-studio/drafts' },
    { path: '/knowledge/rules?includeInactive=false' },
    { path: '/knowledge/templates?includeObsolete=false' },
    { path: '/knowledge/profiles?includeInactive=false' },
  ],
  knowledge: [
    { path: '/knowledge/overview' },
    { path: '/knowledge/documents?includeObsolete=true' },
    { path: '/knowledge/profiles?includeInactive=true' },
    { path: '/knowledge/rules?includeInactive=true' },
    { path: '/knowledge/templates?includeObsolete=true' },
  ],
  analytics: [
    { path: '/dashboards/diagnostics?includeDemo=false&period=all' },
    { path: '/dashboards/strategic?includeDemo=false&period=all', requiredPermission: 'analytics:enterprise' },
  ],
  admincenter: [
    { path: '/admin/platform/overview', requiredPermission: 'org:manage' },
    { path: '/admin/platform/skills', requiredPermission: 'org:manage', requiredPack: 'pack-agents' },
    { path: '/admin/platform/governance', requiredPermission: 'org:manage' },
    { path: '/admin/platform/governance/dashboard', requiredPermission: 'org:manage' },
    { path: '/admin/platform/action-templates', requiredPermission: 'org:manage', requiredPack: 'pack-agents' },
    { path: '/admin/db/status', requiredPermission: 'org:manage' },
  ],
  integrations: [
    { path: '/connectors/catalog', requiredPermission: 'connector:read' },
    { path: '/connectors/diagnostics', requiredPermission: 'connector:read' },
    { path: '/transactions', requiredPermission: 'transaction:read', requiredPack: 'pack-agents' },
    { path: '/admin/platform/action-templates', requiredPermission: 'org:manage', requiredPack: 'pack-agents' },
  ],
};

export function resolveAllowedPrefetchPaths(
  mod: NavModule,
  permissions: readonly string[] = [],
  enabledPacks?: readonly CapabilityPackId[]
): string[] {
  if (!isNavModuleEnabled(enabledPacks, mod)) return [];
  const specs = MODULE_API_PREFETCH[mod];
  if (!specs?.length) return [];
  const permSet = new Set(permissions);
  return specs
    .filter((s) => !s.requiredPermission || permSet.has(s.requiredPermission))
    .filter((s) => !s.requiredPack || isPackEnabled(enabledPacks, s.requiredPack))
    .map((s) => s.path);
}

const loadedPromises = new Map<NavModule, Promise<{ default: ComponentType }>>();

function loadModuleOnce(mod: NavModule): Promise<{ default: ComponentType }> {
  const existing = loadedPromises.get(mod);
  if (existing) return existing;
  const promise = MODULE_IMPORTERS[mod]().catch((err) => {
    loadedPromises.delete(mod);
    throw err;
  });
  loadedPromises.set(mod, promise);
  return promise;
}

export const LAZY_MODULE_COMPONENTS = Object.fromEntries(
  (Object.keys(MODULE_IMPORTERS) as NavModule[]).map((mod) => [mod, lazy(() => loadModuleOnce(mod))])
) as Record<NavModule, LazyExoticComponent<ComponentType>>;

export function preloadModule(
  mod: NavModule,
  opts?: {
    prefetchData?: boolean;
    permissions?: readonly string[];
    skipChunk?: boolean;
    enabledPacks?: readonly CapabilityPackId[];
  }
): void {
  if (!isNavModuleEnabled(opts?.enabledPacks, mod)) return;
  if (!opts?.skipChunk) void loadModuleOnce(mod).catch(() => {});
  if (opts?.prefetchData !== false) {
    if (mod === 'approvalagent') {
      prefetchReadOnlyPreReview();
    }
    for (const path of resolveAllowedPrefetchPaths(mod, opts?.permissions || [], opts?.enabledPacks)) {
      prefetchApiGet(path);
    }
  }
}

let lastWarmedUserKey = '';
let lastWarmedChunkKey = '';

/**
 * Warms enabled module JS chunks in idle time (zero API calls; safe to run on LoginView before authentication).
 */
export function preloadAllModuleChunks(enabledPacks?: readonly CapabilityPackId[]): void {
  if (typeof window === 'undefined') return;
  const chunkKey = enabledPacks && enabledPacks.length > 0 ? enabledPacks.join(',') : 'all';
  if (lastWarmedChunkKey === chunkKey) return;
  lastWarmedChunkKey = chunkKey;

  const scheduleIdle = (cb: () => void, fallbackMs: number) => {
    const ric = (window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout?: number }) => number })
      .requestIdleCallback;
    if (typeof ric === 'function') ric(cb, { timeout: fallbackMs + 400 });
    else window.setTimeout(cb, fallbackMs);
  };

  scheduleIdle(() => {
    for (const m of ['dashboard', 'approvalagent', 'inbox', 'workitems', 'projects', 'goalagent'] as NavModule[]) {
      if (isNavModuleEnabled(enabledPacks, m)) void loadModuleOnce(m).catch(() => {});
    }
  }, 60);

  window.setTimeout(() => {
    scheduleIdle(() => {
      for (const m of [
        'docstudio',
        'knowledge',
        'analytics',
        'admincenter',
        'integrations',
        'organization',
        'discovery',
        'agents',
        'risks',
      ] as NavModule[]) {
        if (isNavModuleEnabled(enabledPacks, m)) void loadModuleOnce(m).catch(() => {});
      }
      void import('../components/modules/AiGovernancePanel').catch(() => {});
    }, 200);
  }, 180);
}

export function preloadCoreWorkspaceModules(
  permissions: readonly string[] = [],
  userKey = 'default',
  enabledPacks?: readonly CapabilityPackId[]
): void {
  if (typeof window === 'undefined') return;
  preloadAllModuleChunks(enabledPacks);

  const packKey = enabledPacks && enabledPacks.length > 0 ? enabledPacks.join(',') : 'all';
  const warmKey = `${userKey}::${packKey}::${permissions.join(',')}`;
  if (lastWarmedUserKey === warmKey) return;
  lastWarmedUserKey = warmKey;

  // Wave 1 (immediate): Workbench tabs + primary executive sidebar data (enabled packs only)
  for (const m of ['approvalagent', 'inbox', 'goalagent', 'docstudio', 'knowledge'] as NavModule[]) {
    preloadModule(m, { prefetchData: true, permissions, skipChunk: true, enabledPacks });
  }

  // Wave 2 (~120ms): Analytics, admin center, integrations data (enabled packs only)
  window.setTimeout(() => {
    for (const m of ['analytics', 'admincenter', 'integrations'] as NavModule[]) {
      preloadModule(m, { prefetchData: true, permissions, skipChunk: true, enabledPacks });
    }
  }, 120);
}
