import { useEffect } from 'react';
import { LoginView } from './components/auth/LoginView';
import { AppShell } from './components/layout/AppShell';
import { AgentsView } from './components/modules/AgentsView';
import { AnalyticsView } from './components/modules/AnalyticsView';
import { DashboardView } from './components/modules/DashboardView';
import { DiscoveryView } from './components/modules/DiscoveryView';
import { InboxView } from './components/modules/InboxView';
import { IntegrationsView } from './components/modules/IntegrationsView';
import { OrganizationView } from './components/modules/OrganizationView';
import { ProjectsView } from './components/modules/ProjectsView';
import { RisksView } from './components/modules/RisksView';
import { WorkItemsView } from './components/modules/WorkItemsView';
import { getMemoryAuthToken, setOnUnauthorizedHandler } from './services/apiClient';
import { useAppStore } from './store/useAppStore';
import { Role } from './types/domain';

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
      default:
        return <DashboardView />;
    }
  };

  if (isBootstrapping) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center">
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-5 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900">HAFlow 企业级任务调度中枢</div>
          <div className="text-[13px] text-slate-500">正在检查服务端认证配置...</div>
        </div>
      </div>
    );
  }

  if (!hasValidSession) {
    return <LoginView />;
  }

  return <AppShell>{renderModule()}</AppShell>;
}
