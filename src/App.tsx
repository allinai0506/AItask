import { lazy, memo, Suspense, useDeferredValue, useEffect, useState } from 'react';
import { LoginView } from './components/auth/LoginView';
import { AppShell } from './components/layout/AppShell';
import { GlobalTooltipProvider } from './components/shared/GlobalTooltipProvider';
import { getMemoryAuthToken, setOnUnauthorizedHandler } from './services/apiClient';
import { useAppStore } from './store/useAppStore';
import { NavModule, Role, ViewportMode } from './types/domain';
import { isNavModuleEnabled } from './utils/capabilities';
import { LAZY_MODULE_COMPONENTS, preloadAllModuleChunks, preloadCoreWorkspaceModules } from './utils/modulePreload';
import { ModuleVisibilityProvider } from './utils/moduleVisibility';

const LazyEmbedApprovalCardView = lazy(() =>
  import('./components/embed/EmbedApprovalCardView').then((m) => ({ default: m.EmbedApprovalCardView }))
);

const LazyEmbedDocStudioCardView = lazy(() =>
  import('./components/embed/EmbedDocStudioCardView').then((m) => ({ default: m.EmbedDocStudioCardView }))
);

const LazyWeaverE9FormPreviewView = lazy(() =>
  import('./components/embed/WeaverE9FormPreviewView').then((m) => ({ default: m.WeaverE9FormPreviewView }))
);

function resolveEmbedRoute(): 'approval-card' | 'docstudio' | 'e9-forms' | null {
  if (typeof window === 'undefined') return null;
  const p = window.location.pathname.replace(/\/+$/, '');
  if (p === '/embed/approval-card') return 'approval-card';
  if (p === '/embed/docstudio') return 'docstudio';
  if (p === '/e9-forms') return 'e9-forms';
  return null;
}

const VALID_NAV_MODULES: ReadonlySet<NavModule> = new Set(
  Object.keys(LAZY_MODULE_COMPONENTS) as NavModule[]
);

const VALID_VIEWPORTS: ReadonlySet<ViewportMode> = new Set(['pc', 'mobile', 'pda']);

export function hasValidSessionState(params: {
  isAuthenticated: boolean;
  currentUserId: string;
  currentRole: Role | null;
  authToken: string | null;
}): boolean {
  return (
    params.isAuthenticated &&
    Boolean(params.currentUserId) &&
    Boolean(params.currentRole) &&
    Boolean(params.authToken)
  );
}

function ModuleLoadingFallback() {
  return (
    <div
      className="bg-white border border-border-hairline rounded-xl p-6 space-y-4"
      role="status"
      aria-live="polite"
    >
      <div className="h-5 w-48 rounded bg-[#E8EFF8]" />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="h-24 rounded-lg bg-[#F4F7FB] border border-[#E8EFF8]" />
        <div className="h-24 rounded-lg bg-[#F4F7FB] border border-[#E8EFF8]" />
        <div className="h-24 rounded-lg bg-[#F4F7FB] border border-[#E8EFF8]" />
      </div>
      <div className="text-[13px] text-slate-500">正在加载视图...</div>
    </div>
  );
}

const KeepAliveModuleSlot = memo(function KeepAliveModuleSlot({
  mod,
  isCurrent,
}: {
  mod: NavModule;
  isCurrent: boolean;
}) {
  const ViewComponent = LAZY_MODULE_COMPONENTS[mod] || LAZY_MODULE_COMPONENTS.dashboard;
  return (
    <div className={isCurrent ? undefined : 'hidden'} aria-hidden={!isCurrent}>
      <ModuleVisibilityProvider active={isCurrent}>
        <Suspense fallback={isCurrent ? <ModuleLoadingFallback /> : null}>
          <ViewComponent />
        </Suspense>
      </ModuleVisibilityProvider>
    </div>
  );
});

export default function App() {
  const embedRoute = resolveEmbedRoute();
  if (embedRoute === 'approval-card') {
    return (
      <Suspense
        fallback={
          <div className="min-h-dvh bg-[#F4F7FB] flex items-center justify-center p-4 text-[13px] text-[#697D9B]">
            正在加载审批副驾卡片...
          </div>
        }
      >
        <LazyEmbedApprovalCardView />
      </Suspense>
    );
  }
  if (embedRoute === 'docstudio') {
    return (
      <Suspense
        fallback={
          <div className="min-h-dvh bg-[#F4F7FB] flex items-center justify-center p-4 text-[13px] text-[#697D9B]">
            正在加载合规审查卡片...
          </div>
        }
      >
        <LazyEmbedDocStudioCardView />
      </Suspense>
    );
  }
  if (embedRoute === 'e9-forms') {
    return (
      <Suspense
        fallback={
          <div className="min-h-dvh bg-[#e9edf2] flex items-center justify-center p-4 text-[13px] text-[#555555]">
            正在加载泛微 E9 表单页面...
          </div>
        }
      >
        <LazyWeaverE9FormPreviewView />
      </Suspense>
    );
  }
  return <MainWorkspaceApp />;
}

function MainWorkspaceApp() {
  const activeModule = useAppStore((state) => state.activeModule);
  const deferredModule = useDeferredValue(activeModule);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const currentUserId = useAppStore((state) => state.currentUserId);
  const currentRole = useAppStore((state) => state.currentRole);
  const permissions = useAppStore((state) => state.permissions);
  const capabilities = useAppStore((state) => state.capabilities);
  const isBootstrapping = useAppStore((state) => state.isBootstrapping);
  const busyAction = useAppStore((state) => state.busyAction);
  const checkAuthStatus = useAppStore((state) => state.checkAuthStatus);
  const handleUnauthorized = useAppStore((state) => state.handleUnauthorized);
  const navigate = useAppStore((state) => state.navigate);
  const setViewportMode = useAppStore((state) => state.setViewportMode);

  // Keep visited modules mounted (CSS hidden when inactive) so tab & sidebar switches are instant (< 2ms),
  // zero Suspense flashes, and scroll/filter state stays intact. Visibility context keeps data fresh & pauses timers.
  const [visitedModules, setVisitedModules] = useState<NavModule[]>([]);

  const hasValidSession = hasValidSessionState({
    isAuthenticated,
    currentUserId,
    currentRole,
    authToken: getMemoryAuthToken(),
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const modParam = params.get('module') as NavModule | null;
    if (modParam && VALID_NAV_MODULES.has(modParam)) {
      navigate(modParam);
    }
    const vpParam = params.get('viewport') as ViewportMode | null;
    if (vpParam && VALID_VIEWPORTS.has(vpParam)) {
      setViewportMode(vpParam);
    }
  }, [navigate, setViewportMode]);

  useEffect(() => {
    setOnUnauthorizedHandler((msg) => {
      handleUnauthorized(msg);
    });
    void checkAuthStatus();
    return () => {
      setOnUnauthorizedHandler(null);
    };
  }, [checkAuthStatus, handleUnauthorized]);

  useEffect(() => {
    if (isBootstrapping || busyAction === 'auth:login' || busyAction === 'auth:wecom') {
      return;
    }
    if (isAuthenticated && !hasValidSession) {
      handleUnauthorized('登录会话状态已失效，请重新登录');
      return;
    }
    if (!isAuthenticated && (Boolean(currentUserId) || Boolean(currentRole) || Boolean(getMemoryAuthToken()))) {
      handleUnauthorized();
    }
  }, [isAuthenticated, hasValidSession, isBootstrapping, busyAction, currentUserId, currentRole, handleUnauthorized]);

  // Track visited modules for instant keep-alive switching; reset cleanly on user switch / logout / pack change
  const effectiveModule: NavModule = isNavModuleEnabled(capabilities.enabledPacks, deferredModule)
    ? deferredModule
    : capabilities.defaultModule;

  useEffect(() => {
    if (!hasValidSession) {
      setVisitedModules([]);
      return;
    }
    setVisitedModules((prev) => {
      const kept = prev.filter((m) => isNavModuleEnabled(capabilities.enabledPacks, m));
      return kept.includes(effectiveModule) ? kept : [...kept, effectiveModule];
    });
  }, [effectiveModule, hasValidSession, currentUserId, capabilities.enabledPacks]);

  // Warm enabled JS chunks silently on idle even while on LoginView (zero API calls);
  // once authenticated, warm all RBAC + capability-allowed API payloads immediately.
  useEffect(() => {
    if (!isBootstrapping) {
      preloadAllModuleChunks(capabilities.enabledPacks);
    }
  }, [isBootstrapping, capabilities.enabledPacks]);

  useEffect(() => {
    if (hasValidSession && !isBootstrapping) {
      preloadCoreWorkspaceModules(permissions, currentUserId, capabilities.enabledPacks);
    }
  }, [hasValidSession, isBootstrapping, permissions, currentUserId, capabilities.enabledPacks]);

  if (isBootstrapping) {
    return (
      <div className="min-h-dvh bg-canvas flex items-center justify-center">
        <div className="bg-white border border-border-hairline rounded-xl px-6 py-5 text-center space-y-2" role="status" aria-live="polite">
          <div className="text-sm font-semibold text-[#0D306F]">HAFlow 企业级任务调度中枢</div>
          <div className="text-[13px] text-slate-500">正在检查服务端认证配置...</div>
        </div>
      </div>
    );
  }

  if (!hasValidSession) {
    return (
      <>
        <LoginView />
        <GlobalTooltipProvider />
      </>
    );
  }

  const enabledVisited = visitedModules.filter((m) => isNavModuleEnabled(capabilities.enabledPacks, m));
  const mountedModules = enabledVisited.includes(effectiveModule)
    ? enabledVisited
    : [...enabledVisited, effectiveModule];

  return (
    <>
      <AppShell>
        {mountedModules.map((mod) => (
          <KeepAliveModuleSlot key={`${currentUserId}:${mod}`} mod={mod} isCurrent={mod === effectiveModule} />
        ))}
      </AppShell>
      <GlobalTooltipProvider />
    </>
  );
}
