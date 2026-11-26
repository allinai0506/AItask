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
import { useAppStore } from './store/useAppStore';

export default function App() {
  const activeModule = useAppStore((state) => state.activeModule);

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

  return <AppShell>{renderModule()}</AppShell>;
}
