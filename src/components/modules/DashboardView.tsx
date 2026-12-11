import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { ExecutiveWorkspaceView } from './ExecutiveWorkspaceView';

export function DashboardView() {
  const { organization, projects, lastDemoPackDeploy } = useAppStore(
    useShallow((s) => ({
      organization: s.organization,
      projects: s.projects,
      lastDemoPackDeploy: s.lastDemoPackDeploy,
    }))
  );

  const isSolarPvActive = useMemo(() => {
    if (lastDemoPackDeploy?.packId === 'solar_pv_ci') return true;
    if (lastDemoPackDeploy?.packId === 'enterprise_general') return false;
    return Boolean(organization?.name?.includes('光伏') || projects.some((p) => p.code?.startsWith('PRJ-PV-')));
  }, [lastDemoPackDeploy?.packId, organization?.name, projects]);

  return <ExecutiveWorkspaceView isSolarPvActive={isSolarPvActive} />;
}
