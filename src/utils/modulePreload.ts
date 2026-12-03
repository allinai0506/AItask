import { ComponentType, LazyExoticComponent, lazy } from 'react';
import { prefetchApiGet } from '../services/apiClient';
import { NavModule } from '../types/domain';

type ModuleImporter = () => Promise<{ default: ComponentType }>;

export interface PrefetchEndpointSpec {
  path: string;
  /** If set, prefetch is skipped unless the current user holds this RBAC permission (fixes I8). */
  requiredPermission?: string;
}

const MODULE_IMPORTERS: Record<NavModule, ModuleImporter> = {
  dashboard: () => import('../components/modules/DashboardView').then((m) => ({ default: m.DashboardView })),
  inbox: () => import('../components/modules/InboxView').then((m) => ({ default: m.InboxView })),
  discovery: () => import('../components/modules/DiscoveryView').then((m) => ({ default: m.DiscoveryView })),
  projects: () => import('../components/modules/ProjectsView').then((m) => ({ default: m.ProjectsView })),
  workitems: () => import('../components/modules/WorkItemsView').then((m) => ({ default: m.WorkItemsView })),
  agents: () => import('../components/modules/AgentsView').then((m) => ({ default: m.AgentsView })),
  risks: () => import('../components/modules/RisksView').then((m) => ({ default: m.RisksView })),
  analytics: () => import('../components/modules/AnalyticsView').then((m) => ({ default: m.AnalyticsView })),
  integrations: () => import('../components/modules/IntegrationsView').then((m) => ({ default: m.IntegrationsView })),
  organization: () => import('../components/modules/OrganizationView').then((m) => ({ default: m.OrganizationView })),
  knowledge: () => import('../components/modules/KnowledgeHubView').then((m) => ({ default: m.KnowledgeHubView })),
  docstudio: () => import('../components/modules/DocStudioView').then((m) => ({ default: m.DocStudioView })),
  goalagent: () => import('../components/modules/GoalAgentView').then((m) => ({ default: m.GoalAgentView })),
  approvalagent: () =>
    import('../components/modules/PersonalApprovalAgentView').then((m) => ({
      default: m.PersonalApprovalAgentView,
    })),
  admincenter: () =>
    import('../components/modules/SystemAdminConsoleView').then((m) => ({
      default: m.SystemAdminConsoleView,
    })),
};

// Primary read-only GET endpoints warmed alongside module hover/focus, strictly gated by RBAC permissions
// so hovering a higher-privilege menu NEVER triggers 403 responses or pollutes append-only audit_logs (I8).
export const MODULE_API_PREFETCH: Partial<Record<NavModule, PrefetchEndpointSpec[]>> = {
  approvalagent: [{ path: '/approval-agent/profile' }],
  inbox: [{ path: '/connectors/tencent-meeting/config' }],
  goalagent: [{ path: '/goal-agent/skills' }, { path: '/goal-agent/missions' }],
  docstudio: [
    { path: '/doc-studio/overview' },
    { path: '/doc-studio/reviews' },
    { path: '/doc-studio/drafts' },
  ],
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
  if (!specs || specs.length === 0) return [];
  const permSet = new Set(permissions);
  return specs
    .filter((spec) => !spec.requiredPermission || permSet.has(spec.requiredPermission))
    .map((spec) => spec.path);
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

export const LAZY_MODULE_COMPONENTS: Record<NavModule, LazyExoticComponent<ComponentType>> = {
  dashboard: lazy(() => loadModuleOnce('dashboard')),
  inbox: lazy(() => loadModuleOnce('inbox')),
  discovery: lazy(() => loadModuleOnce('discovery')),
  projects: lazy(() => loadModuleOnce('projects')),
  workitems: lazy(() => loadModuleOnce('workitems')),
  agents: lazy(() => loadModuleOnce('agents')),
  risks: lazy(() => loadModuleOnce('risks')),
  analytics: lazy(() => loadModuleOnce('analytics')),
  integrations: lazy(() => loadModuleOnce('integrations')),
  organization: lazy(() => loadModuleOnce('organization')),
  knowledge: lazy(() => loadModuleOnce('knowledge')),
  docstudio: lazy(() => loadModuleOnce('docstudio')),
  goalagent: lazy(() => loadModuleOnce('goalagent')),
  approvalagent: lazy(() => loadModuleOnce('approvalagent')),
  admincenter: lazy(() => loadModuleOnce('admincenter')),
};

/**
 * Warms a module's JS bundle and (optionally) its authorized GET endpoints on hover/focus.
 * RBAC-protected API endpoints are only prefetched when `permissions` includes their required permission.
 */
export function preloadModule(
  mod: NavModule,
  opts?: { prefetchData?: boolean; permissions?: readonly string[]; skipChunk?: boolean }
): void {
  if (!opts?.skipChunk) {
    void loadModuleOnce(mod).catch(() => {
      // Non-blocking background chunk warm
    });
  }
  if (opts?.prefetchData !== false) {
    const allowedPaths = resolveAllowedPrefetchPaths(mod, opts?.permissions || []);
    for (const path of allowedPaths) {
      prefetchApiGet(path);
    }
  }
}

let coreWarmupScheduled = false;

/**
 * Staggered idle warmup of core executive workbench + primary capability modules right after login.
 */
export function preloadCoreWorkspaceModules(permissions: readonly string[] = []): void {
  if (coreWarmupScheduled || typeof window === 'undefined') return;
  coreWarmupScheduled = true;

  const scheduleIdle = (cb: () => void, fallbackMs: number) => {
    const w = window as unknown as {
      requestIdleCallback?: (fn: () => void, opts?: { timeout?: number }) => number;
    };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(cb, { timeout: fallbackMs + 800 });
    } else {
      window.setTimeout(cb, fallbackMs);
    }
  };

  // Tier 1: Workbench tabs (most frequently clicked immediately after login)
  scheduleIdle(() => {
    preloadModule('approvalagent', { prefetchData: true, permissions });
    preloadModule('inbox', { prefetchData: true, permissions });
    preloadModule('workitems', { prefetchData: false, permissions });
    preloadModule('projects', { prefetchData: false, permissions });
  }, 180);

  // Tier 2: Primary sidebar capabilities
  window.setTimeout(() => {
    scheduleIdle(() => {
      preloadModule('goalagent', { prefetchData: true, permissions });
      preloadModule('docstudio', { prefetchData: false, permissions });
      preloadModule('knowledge', { prefetchData: false, permissions });
      preloadModule('analytics', { prefetchData: false, permissions });
      preloadModule('admincenter', { prefetchData: false, permissions });
    }, 600);
  }, 650);
}
