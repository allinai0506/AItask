import { ComponentType, LazyExoticComponent, lazy } from 'react';
import { prefetchApiGet } from '../services/apiClient';
import { NavModule } from '../types/domain';

type ModuleImporter = () => Promise<{ default: ComponentType }>;

export interface PrefetchEndpointSpec {
  path: string;
  requiredPermission?: string;
}

const wrap = <T extends Record<string, unknown>>(p: Promise<T>, key: keyof T): Promise<{ default: ComponentType }> =>
  p.then((m) => ({ default: m[key] as ComponentType }));

const MODULE_IMPORTERS: Record<NavModule, ModuleImporter> = {
  dashboard: () => wrap(import('../components/modules/DashboardView'), 'DashboardView'),
  inbox: () => wrap(import('../components/modules/InboxView'), 'InboxView'),
  discovery: () => wrap(import('../components/modules/DiscoveryView'), 'DiscoveryView'),
  projects: () => wrap(import('../components/modules/ProjectsView'), 'ProjectsView'),
  workitems: () => wrap(import('../components/modules/WorkItemsView'), 'WorkItemsView'),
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

export const MODULE_API_PREFETCH: Partial<Record<NavModule, PrefetchEndpointSpec[]>> = {
  approvalagent: [{ path: '/approval-agent/profile' }],
  inbox: [{ path: '/connectors/tencent-meeting/config' }],
  goalagent: [{ path: '/goal-agent/skills' }, { path: '/goal-agent/missions' }],
  docstudio: [{ path: '/doc-studio/overview' }, { path: '/doc-studio/reviews' }, { path: '/doc-studio/drafts' }],
  knowledge: [
    { path: '/knowledge/overview' },
    { path: '/knowledge/documents' },
    { path: '/knowledge/profiles' },
    { path: '/knowledge/rules' },
  ],
  admincenter: [
    { path: '/admin/platform/overview', requiredPermission: 'org:manage' },
    { path: '/admin/platform/skills', requiredPermission: 'org:manage' },
    { path: '/admin/platform/governance', requiredPermission: 'org:manage' },
  ],
  integrations: [
    { path: '/connectors/catalog', requiredPermission: 'connector:read' },
    { path: '/connectors/diagnostics', requiredPermission: 'connector:read' },
  ],
};

export function resolveAllowedPrefetchPaths(mod: NavModule, permissions: readonly string[] = []): string[] {
  const specs = MODULE_API_PREFETCH[mod];
  if (!specs?.length) return [];
  const permSet = new Set(permissions);
  return specs.filter((s) => !s.requiredPermission || permSet.has(s.requiredPermission)).map((s) => s.path);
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
  opts?: { prefetchData?: boolean; permissions?: readonly string[]; skipChunk?: boolean }
): void {
  if (!opts?.skipChunk) void loadModuleOnce(mod).catch(() => {});
  if (opts?.prefetchData !== false) {
    for (const path of resolveAllowedPrefetchPaths(mod, opts?.permissions || [])) prefetchApiGet(path);
  }
}

let coreWarmupScheduled = false;

export function preloadCoreWorkspaceModules(permissions: readonly string[] = []): void {
  if (coreWarmupScheduled || typeof window === 'undefined') return;
  coreWarmupScheduled = true;

  const scheduleIdle = (cb: () => void, fallbackMs: number) => {
    const ric = (window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout?: number }) => number })
      .requestIdleCallback;
    if (typeof ric === 'function') ric(cb, { timeout: fallbackMs + 800 });
    else window.setTimeout(cb, fallbackMs);
  };

  scheduleIdle(() => {
    preloadModule('approvalagent', { prefetchData: true, permissions });
    preloadModule('inbox', { prefetchData: true, permissions });
    preloadModule('workitems', { prefetchData: false, permissions });
    preloadModule('projects', { prefetchData: false, permissions });
  }, 180);

  window.setTimeout(() => {
    scheduleIdle(() => {
      preloadModule('goalagent', { prefetchData: true, permissions });
      for (const m of ['docstudio', 'knowledge', 'analytics', 'admincenter'] as NavModule[]) {
        preloadModule(m, { prefetchData: false, permissions });
      }
    }, 600);
  }, 650);
}
