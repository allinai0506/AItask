import { Suspense, lazy, useEffect } from 'react';
import { LoginView } from './components/auth/LoginView';
import { AppShell } from './components/layout/AppShell';
import { getMemoryAuthToken, setOnUnauthorizedHandler } from './services/apiClient';
import { useAppStore } from './store/useAppStore';
import { Role } from './types/domain';

const DashboardView = lazy(() =>
  import('./components/modules/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const InboxView = lazy(() =>
  import('./components/modules/InboxView').then((m) => ({ default: m.InboxView }))
);
const DiscoveryView = lazy(() =>
  import('./components/modules/DiscoveryView').then((m) => ({ default: m.DiscoveryView }))
);
const ProjectsView = lazy(() =>
  import('./components/modules/ProjectsView').then((m) => ({ default: m.ProjectsView }))
);
const WorkItemsView = lazy(() =>
  import('./components/modules/WorkItemsView').then((m) => ({ default: m.WorkItemsView }))
);
const AgentsView = lazy(() =>
  import('./components/modules/AgentsView').then((m) => ({ default: m.AgentsView }))
);
const RisksView = lazy(() =>
  import('./components/modules/RisksView').then((m) => ({ default: m.RisksView }))
);
const AnalyticsView = lazy(() =>
  import('./components/modules/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const IntegrationsView = lazy(() =>
  import('./components/modules/IntegrationsView').then((m) => ({ default: m.IntegrationsView }))
);
const OrganizationView = lazy(() =>
  import('./components/modules/OrganizationView').then((m) => ({ default: m.OrganizationView }))
);
const KnowledgeHubView = lazy(() =>
  import('./components/modules/KnowledgeHubView').then((m) => ({ default: m.KnowledgeHubView }))
);
const DocStudioView = lazy(() =>
  import('./components/modules/DocStudioView').then((m) => ({ default: m.DocStudioView }))
);
const GoalAgentView = lazy(() =>
  import('./components/modules/GoalAgentView').then((m) => ({ default: m.GoalAgentView }))
);
const PersonalApprovalAgentView = lazy(() =>
  import('./components/modules/PersonalApprovalAgentView').then((m) => ({
    default: m.PersonalApprovalAgentView,
  }))
);
const SystemAdminConsoleView = lazy(() =>
  import('./components/modules/SystemAdminConsoleView').then((m) => ({
    default: m.SystemAdminConsoleView,
  }))
);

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

export default function App() {
  const activeModule = useAppStore((state) => state.activeModule);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const currentUserId = useAppStore((state) => state.currentUserId);
  const currentRole = useAppStore((state) => state.currentRole);
  const isBootstrapping = useAppStore((state) => state.isBootstrapping);
  const busyAction = useAppStore((state) => state.busyAction);
  const checkAuthStatus = useAppStore((state) => state.checkAuthStatus);
  const handleUnauthorized = useAppStore((state) => state.handleUnauthorized);

  const hasValidSession = hasValidSessionState({
    isAuthenticated,
    currentUserId,
    currentRole,
    authToken: getMemoryAuthToken(),
  });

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

  const renderModule = () => {
    switch (activeModule) {
      case 'dashboard':
        return <DashboardView />;
      case 'inbox':
        return <InboxView />;
      case 'discovery':
        return <DiscoveryView />;
      case 'projects':
        return <ProjectsView />;
      case 'workitems':
        return <WorkItemsView />;
      case 'agents':
        return <AgentsView />;
      case 'risks':
        return <RisksView />;
      case 'analytics':
        return <AnalyticsView />;
      case 'integrations':
        return <IntegrationsView />;
      case 'organization':
        return <OrganizationView />;
      case 'knowledge':
        return <KnowledgeHubView />;
      case 'docstudio':
        return <DocStudioView />;
      case 'goalagent':
        return <GoalAgentView />;
      case 'approvalagent':
        return <PersonalApprovalAgentView />;
      case 'admincenter':
        return <SystemAdminConsoleView />;
      default:
        return <DashboardView />;
    }
  };

  if (isBootstrapping) {
    return (
      <div className="min-h-dvh bg-[#F7F8FA] flex items-center justify-center">
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-5 text-center space-y-2" role="status" aria-live="polite">
          <div className="text-sm font-semibold text-slate-900">HAFlow 企业级任务调度中枢</div>
          <div className="text-[13px] text-slate-500">正在检查服务端认证配置...</div>
        </div>
      </div>
    );
  }

  if (!hasValidSession) {
    return <LoginView />;
  }

  return (
    <AppShell>
      <Suspense
        fallback={
          <div className="bg-white border border-slate-200 rounded-lg px-6 py-12 text-center text-[13px] text-slate-500" role="status" aria-live="polite">
            正在按需加载功能模块...
          </div>
        }
      >
        {renderModule()}
      </Suspense>
    </AppShell>
  );
}
