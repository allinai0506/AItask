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
import { setOnUnauthorizedHandler } from './services/apiClient';
import { useAppStore } from './store/useAppStore';

export default function App() {
  const activeModule = useAppStore((state) => state.activeModule);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const isBootstrapping = useAppStore((state) => state.isBootstrapping);
  const checkAuthStatus = useAppStore((state) => state.checkAuthStatus);
  const handleUnauthorized = useAppStore((state) => state.handleUnauthorized);

  useEffect(() => {
    setOnUnauthorizedHandler((msg) => {
      handleUnauthorized(msg);
    });
    void checkAuthStatus();
    return () => {
      setOnUnauthorizedHandler(null);
    };
  }, [checkAuthStatus, handleUnauthorized]);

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
      <div className="min-h-screen bg-[#F8F9FB] flex items-center justify-center">
        <div className="bg-white border border-slate-200 rounded-lg px-6 py-5 text-center space-y-2">
          <div className="text-sm font-semibold text-slate-900">HAFlow 企业级任务调度中枢</div>
          <div className="text-xs text-slate-500">正在检查服务端认证配置...</div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginView />;
  }

  return <AppShell>{renderModule()}</AppShell>;
}
