import { RefreshCw, Sparkles, Sun } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { apiRequest, isSessionUnauthorizedError, peekApiCache } from '../../services/apiClient';
import { DemoPackId, useAppStore } from '../../store/useAppStore';
import { DashboardDataProvenance, Department, MetricFormulaTransparency, WorkItem } from '../../types/domain';
import {
  CompletionTrendChart,
  RootCauseBarChart,
  TeamLoadBarChart,
  TrendBucketItem,
  ValueShareDonutChart,
} from '../shared/AnalyticsCharts';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';
import { btnPrimary, btnSecondary, Card, KpiStrip, NoticeBar, selectCls, TabStrip } from '../shared/ui';
import { ExecutiveWorkspaceView } from './ExecutiveWorkspaceView';

type DashboardTab = 'personal' | 'department' | 'strategic' | 'diagnostics';
type DashboardPeriod = 'all' | 'week' | 'month' | 'quarter' | 'custom';

interface ScopeSummaryReport {
  scope: 'department' | 'enterprise';
  targetId: string;
  targetName: string;
  generatedAt: string;
  periodLabel: string;
  summaryText: string;
  highlights: string[];
  risksAndBlockers: string[];
  nextPriorities: string[];
  llmModel: string;
}

interface PersonalDashboardData {
  serverDate: string;
  dataProvenance: DashboardDataProvenance;
  user: { id: string; name: string; title: string; departmentName: string };
  kpis: {
    activeCount: number;
    overdueCount: number;
    pendingApprovalCount: number;
    completedCount: number;
    loadPercent: number;
    onTimeRate: number | null;
    agentCollabRate: number;
    valueContributionScore: number;
  };
  activeItems: WorkItem[];
  recentCompleted: WorkItem[];
  valueLedger: Array<{ category: string; totalCount: number; completedCount: number; effortPoints: number }>;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface DepartmentDashboardData {
  serverDate: string;
  dataProvenance: DashboardDataProvenance;
  department: Department;
  availableDepartments: Array<{ id: string; name: string }>;
  stats: {
    total: number;
    active: number;
    completed: number;
    overdue: number;
    blocked: number;
    completionRate: number;
    overdueRate: number;
  };
  memberWorkloads: Array<{
    userId: string;
    name: string;
    title: string;
    activeCount: number;
    activePoints: number;
    weeklyCapacityPoints: number;
    loadPercent: number;
    completedCount: number;
    valueContributionScore: number;
  }>;
  blockedOrOverdueItems: WorkItem[];
  projectProgress: Array<{
    id: string;
    code: string;
    name: string;
    status: string;
    progress: { total: number; completed: number; blocked: number; overdue: number; percent: number };
  }>;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface StrategicDashboardData {
  serverDate: string;
  dataProvenance: DashboardDataProvenance;
  kpis: {
    totalValidItems: number;
    activeWorkCount: number;
    completedCount: number;
    completionRate: number | null;
    strategicCoverageRate: number | null;
    onTimeAcceptanceRate: number | null;
    overdueCount: number;
    activeRiskCount: number;
  };
  strategicGoals: Array<{
    id: string;
    title: string;
    quarter: string;
    targetMetric: string;
    projectCount: number;
    taskCount: number;
    completedCount: number;
    progressPercent: number;
  }>;
  deviationTasks: Array<{
    id: string;
    title: string;
    priority: WorkItem['priority'];
    status: WorkItem['status'];
    dueDate: string;
    departmentName: string;
    reason: string;
  }>;
  valueBreakdown?: Array<{ category: string; total: number; done: number; sharePercent: number }>;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface DiagnosticsDashboardData {
  serverDate: string;
  dataProvenance: DashboardDataProvenance;
  summary: {
    totalWorkItems: number;
    completedCount: number;
    overdueCount: number;
    completionRate: number | null;
    onTimeAcceptanceRate: number | null;
    agentSuccessRate: number | null;
    activeRiskCount: number;
  };
  personalRanking: Array<{
    userId: string;
    userName: string;
    departmentName: string;
    completedCount: number;
    loadPercent: number;
    valueContributionScore: number;
  }>;
  departmentRanking: Array<{
    departmentId: string;
    departmentName: string;
    total: number;
    completionRate: number;
    overdueRate: number;
  }>;
  frequentIssues: Array<{ type: string; total: number; active: number }>;
  blockingBottlenecks: Array<{
    dependencyId: string;
    blockerTitle: string;
    blockedTitle: string;
    blockerDept: string;
    blockedDept: string;
  }>;
  formulas: MetricFormulaTransparency[];
}

function SolarCompactPortfolio({
  projects,
  workItems,
  onSelectProject,
}: {
  projects: Array<{ id: string; code?: string; name: string; status: string; endDate: string }>;
  workItems: WorkItem[];
  onSelectProject: (id: string) => void;
}) {
  const pvProjects = projects.filter((p) => p.code?.startsWith('PRJ-PV-') || p.name.includes('光伏') || p.name.includes('电站'));
  const list = pvProjects.length > 0 ? pvProjects : projects;
  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
          <Sun className="w-4 h-4 text-[#21569E]" />
          <span>光伏电站建设与运维进度总览（{list.length} 个项目）</span>
        </div>
      </div>
      <div className="divide-y divide-[#DCE5F2]">
        {list.map((p) => {
          const tasks = workItems.filter((w) => w.projectId === p.id && w.status !== '已取消');
          const done = tasks.filter((w) => w.status === '已完成').length;
          const pct = tasks.length > 0 ? Math.round((done / tasks.length) * 100) : 0;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectProject(p.id)}
              className="w-full py-2.5 flex items-center justify-between gap-4 text-left hover:bg-[#F4F7FB] px-2 rounded-lg transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#0F2544] truncate">{p.name}</div>
                <div className="text-[13px] text-[#697D9B]">
                  {p.status} · 计划完工 {p.endDate || '待定'}
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <div className="w-28 h-2 bg-[#E8EFF8] rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${pct >= 100 ? 'bg-[#0D9478]' : 'bg-gradient-to-r from-[#21569E] to-[#123E82]'}`}
                    style={{ width: `${Math.max(4, pct)}%` }}
                  />
                </div>
                <span className={`text-[13px] font-semibold tabular-nums w-20 text-right ${pct >= 100 ? 'text-[#0D9478]' : 'text-[#0D306F]'}`}>
                  {pct}% ({done}/{tasks.length})
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

export function DashboardView() {
  const {
    workspaceMode,
    currentUserId,
    permissions,
    authStatus,
    organization,
    personalSummaries,
    busyAction,
    workItems,
    projects,
    approvals,
    dashboardIncludeDemo,
    lastDemoPackDeploy,
    setDashboardIncludeDemo,
    deployDemoPack,
    generatePersonalSummaryWithAI,
    navigate,
  } = useAppStore(
    useShallow((s) => ({
      workspaceMode: s.workspaceMode,
      currentUserId: s.currentUserId,
      permissions: s.permissions,
      authStatus: s.authStatus,
      organization: s.organization,
      personalSummaries: s.personalSummaries,
      busyAction: s.busyAction,
      workItems: s.workItems,
      projects: s.projects,
      approvals: s.approvals,
      dashboardIncludeDemo: s.dashboardIncludeDemo,
      lastDemoPackDeploy: s.lastDemoPackDeploy,
      setDashboardIncludeDemo: s.setDashboardIncludeDemo,
      deployDemoPack: s.deployDemoPack,
      generatePersonalSummaryWithAI: s.generatePersonalSummaryWithAI,
      navigate: s.navigate,
    }))
  );

  const isSolarPvActive = useMemo(() => {
    if (lastDemoPackDeploy?.packId === 'solar_pv_ci') return true;
    if (lastDemoPackDeploy?.packId === 'enterprise_general') return false;
    return Boolean(organization?.name?.includes('光伏') || projects.some((p) => p.code?.startsWith('PRJ-PV-')));
  }, [lastDemoPackDeploy?.packId, organization?.name, projects]);

  const canViewDept = permissions.includes('analytics:department');
  const canViewEnterprise = permissions.includes('analytics:enterprise');
  const canDeployDemoPack = Boolean(
    permissions.includes('org:manage') && authStatus?.allowTestAccounts && authStatus?.demoResetAllowed !== false
  );

  const [tab, setTab] = useState<DashboardTab>('personal');
  const [period, setPeriod] = useState<DashboardPeriod>('all');
  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [personalData, setPersonalData] = useState<PersonalDashboardData | null>(null);
  const [deptData, setDeptData] = useState<DepartmentDashboardData | null>(null);
  const [strategicData, setStrategicData] = useState<StrategicDashboardData | null>(null);
  const [diagData, setDiagData] = useState<DiagnosticsDashboardData | null>(null);
  const [scopeReport, setScopeReport] = useState<ScopeSummaryReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [showFormulas, setShowFormulas] = useState(false);

  useEffect(() => {
    if (tab === 'department' && !canViewDept) setTab('personal');
    if (tab === 'strategic' && !canViewEnterprise) setTab('personal');
  }, [tab, canViewDept, canViewEnterprise]);

  const loadActiveDashboard = useCallback(async () => {
    setErrorMsg(null);
    const qs = `includeDemo=${dashboardIncludeDemo ? 'true' : 'false'}&period=${period}`;
    const dqs = selectedDeptId ? `&departmentId=${encodeURIComponent(selectedDeptId)}` : '';
    const targetPath =
      tab === 'personal'
        ? `/dashboards/personal?${qs}`
        : tab === 'department'
          ? `/dashboards/department?${qs}${dqs}`
          : tab === 'strategic'
            ? `/dashboards/strategic?${qs}`
            : `/dashboards/diagnostics?${qs}`;

    const cached = peekApiCache<unknown>(targetPath);
    if (cached) {
      if (tab === 'personal') setPersonalData(cached as PersonalDashboardData);
      else if (tab === 'department') {
        const res = cached as DepartmentDashboardData;
        setDeptData(res);
        if (!selectedDeptId && res.department?.id) setSelectedDeptId(res.department.id);
      } else if (tab === 'strategic') setStrategicData(cached as StrategicDashboardData);
      else setDiagData(cached as DiagnosticsDashboardData);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      if (tab === 'personal') {
        setPersonalData(await apiRequest<PersonalDashboardData>(targetPath));
      } else if (tab === 'department') {
        const res = await apiRequest<DepartmentDashboardData>(targetPath);
        setDeptData(res);
        if (!selectedDeptId && res.department?.id) setSelectedDeptId(res.department.id);
      } else if (tab === 'strategic') {
        setStrategicData(await apiRequest<StrategicDashboardData>(targetPath));
      } else {
        setDiagData(await apiRequest<DiagnosticsDashboardData>(targetPath));
      }
    } catch (err) {
      if (!isSessionUnauthorizedError(err)) {
        setErrorMsg(err instanceof Error ? err.message : '看板数据加载失败');
      }
    } finally {
      setLoading(false);
    }
  }, [tab, dashboardIncludeDemo, period, selectedDeptId]);

  useEffect(() => {
    void loadActiveDashboard();
  }, [loadActiveDashboard, currentUserId, workItems.length, projects.length, approvals.length, lastDemoPackDeploy?.deployedAt]);

  const handleGenerateScopeReport = async (scope: 'department' | 'enterprise') => {
    setReportLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ report: ScopeSummaryReport }>('/analytics/scope-report', {
        method: 'POST',
        body: {
          scope,
          departmentId: scope === 'department' ? selectedDeptId || deptData?.department?.id : undefined,
          period,
          includeDemo: dashboardIncludeDemo,
        },
      });
      setScopeReport(res.report);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成 AI 复盘摘要失败');
    } finally {
      setReportLoading(false);
    }
  };

  if (workspaceMode === 'executive') {
    return (
      <ExecutiveWorkspaceView
        serverDate={personalData?.serverDate || strategicData?.serverDate}
        isSolarPvActive={isSolarPvActive}
        canDeployDemoPack={canDeployDemoPack}
        deployingDemoPack={Boolean(busyAction?.startsWith('admin:deploy-demo-pack'))}
        onDeployDemoPack={async (packId) => { await deployDemoPack(packId); }}
        solarGanttNode={
          isSolarPvActive ? (
            <SolarCompactPortfolio
              projects={projects}
              workItems={workItems}
              onSelectProject={(id) => navigate('projects', { projectId: id })}
            />
          ) : undefined
        }
      />
    );
  }

  const tabs = [
    { id: 'personal' as const, label: '个人工作台' },
    ...(canViewDept ? [{ id: 'department' as const, label: '部门看板' }] : []),
    ...(canViewEnterprise ? [{ id: 'strategic' as const, label: '公司战略总览' }] : []),
    { id: 'diagnostics' as const, label: '效能诊断' },
  ];
  const activeFormulas =
    (tab === 'personal' ? personalData?.formulas : tab === 'department' ? deptData?.formulas : tab === 'strategic' ? strategicData?.formulas : diagData?.formulas) || [];
  const personalReport = personalSummaries[currentUserId];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabStrip tabs={tabs} active={tab} onChange={setTab} />
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="统计周期" value={period} onChange={(e) => setPeriod(e.target.value as DashboardPeriod)} className={selectCls}>
            <option value="all">全部周期</option>
            <option value="week">本周</option>
            <option value="month">本月</option>
            <option value="quarter">本季度</option>
          </select>
          {authStatus?.allowTestAccounts && (
            <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600 cursor-pointer px-2">
              <input type="checkbox" checked={dashboardIncludeDemo} onChange={(e) => setDashboardIncludeDemo(e.target.checked)} />
              <span>含演示数据</span>
            </label>
          )}
          {canDeployDemoPack && (
            <select
              aria-label="切换演示包"
              value={isSolarPvActive ? 'solar_pv_ci' : 'enterprise_general'}
              onChange={(e) => void deployDemoPack(e.target.value as DemoPackId)}
              className={selectCls}
            >
              <option value="solar_pv_ci">光伏电站演示包</option>
              <option value="enterprise_general">通用企业演示包</option>
            </select>
          )}
          <button type="button" onClick={() => setShowFormulas((v) => !v)} className={btnSecondary}>
            指标口径
          </button>
          <button type="button" disabled={loading} onClick={() => void loadActiveDashboard()} className={btnSecondary}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      <NoticeBar notice={errorMsg ? { type: 'error', text: errorMsg } : null} onClose={() => setErrorMsg(null)} />

      {showFormulas && activeFormulas.length > 0 && (
        <Card className="p-4 space-y-2">
          <div className="text-[13px] font-semibold text-slate-900">真实指标计算口径</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-slate-600">
            {activeFormulas.map((f) => (
              <div key={f.id} className="p-2.5 bg-slate-50 rounded border border-slate-200">
                <div className="font-medium text-slate-800">{f.name}：{f.currentValue}</div>
                <div className="mt-0.5 text-slate-500">{f.formula}</div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === 'personal' && personalData && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              { label: '在办任务', value: personalData.kpis.activeCount, sub: `逾期 ${personalData.kpis.overdueCount}` },
              { label: '待审批', value: personalData.kpis.pendingApprovalCount, tone: 'text-blue-700' },
              { label: '负荷率', value: `${personalData.kpis.loadPercent}%` },
              { label: '按期率', value: personalData.kpis.onTimeRate !== null ? `${personalData.kpis.onTimeRate}%` : '—' },
            ]}
          />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="p-4 lg:col-span-2 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">我的在办事项 ({personalData.activeItems.length})</h3>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void generatePersonalSummaryWithAI(currentUserId)}
                  className={btnPrimary}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  AI 个人复盘
                </button>
              </div>
              {personalReport && (
                <div className="p-3 bg-blue-50/50 border border-blue-200 rounded-md text-[13px] text-slate-700 whitespace-pre-wrap">
                  {personalReport.summaryText}
                </div>
              )}
              <div className="divide-y divide-slate-100">
                {personalData.activeItems.slice(0, 12).map((wi) => (
                  <button
                    key={wi.id}
                    type="button"
                    onClick={() => navigate('workitems', { workItemId: wi.id })}
                    className="w-full py-2.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 px-2 rounded cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-slate-900 truncate">{wi.title}</div>
                      <div className="text-xs text-slate-500">截止 {wi.dueDate || '待定'} · {wi.sourceSystem}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <PriorityBadge priority={wi.priority} />
                      <StatusBadge status={wi.status} />
                    </div>
                  </button>
                ))}
              </div>
            </Card>
            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">完工趋势</h3>
              {personalData.completionTrend && <CompletionTrendChart data={personalData.completionTrend} />}
            </Card>
          </div>
        </div>
      )}

      {tab === 'department' && deptData && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              aria-label="选择部门"
              value={selectedDeptId || deptData.department.id}
              onChange={(e) => setSelectedDeptId(e.target.value)}
              className={selectCls}
            >
              {deptData.availableDepartments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
            <button type="button" disabled={reportLoading} onClick={() => void handleGenerateScopeReport('department')} className={btnPrimary}>
              <Sparkles className="w-3.5 h-3.5" />
              {reportLoading ? '生成中...' : 'AI 部门周报'}
            </button>
          </div>
          <KpiStrip
            items={[
              { label: '部门总任务', value: deptData.stats.total, sub: `进行中 ${deptData.stats.active}` },
              { label: '完成率', value: `${deptData.stats.completionRate}%`, tone: 'text-emerald-700' },
              { label: '逾期/阻塞', value: `${deptData.stats.overdue}/${deptData.stats.blocked}`, tone: 'text-red-700' },
              { label: '关联项目', value: deptData.projectProgress.length },
            ]}
          />
          {scopeReport?.scope === 'department' && (
            <Card className="p-4 text-[13px] text-slate-700 space-y-1">
              <div className="font-semibold text-slate-900">{scopeReport.targetName} · AI 摘要</div>
              <p>{scopeReport.summaryText}</p>
            </Card>
          )}
          <Card className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">团队负荷分布</h3>
            <TeamLoadBarChart
              members={deptData.memberWorkloads.map((m) => ({
                userId: m.userId,
                name: m.name,
                title: m.title,
                loadPercent: m.loadPercent,
                activePoints: m.activePoints,
                weeklyCapacityPoints: m.weeklyCapacityPoints,
              }))}
            />
          </Card>
        </div>
      )}

      {tab === 'strategic' && strategicData && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button type="button" disabled={reportLoading} onClick={() => void handleGenerateScopeReport('enterprise')} className={btnPrimary}>
              <Sparkles className="w-3.5 h-3.5" />
              {reportLoading ? '生成中...' : 'AI 企业战略复盘'}
            </button>
          </div>
          <KpiStrip
            items={[
              { label: '全局任务', value: strategicData.kpis.totalValidItems, sub: `完成 ${strategicData.kpis.completedCount}` },
              { label: '按期验收率', value: strategicData.kpis.onTimeAcceptanceRate !== null ? `${strategicData.kpis.onTimeAcceptanceRate}%` : '—' },
              { label: '战略覆盖率', value: strategicData.kpis.strategicCoverageRate !== null ? `${strategicData.kpis.strategicCoverageRate}%` : '—' },
              { label: '活跃风险', value: strategicData.kpis.activeRiskCount, tone: 'text-red-700' },
            ]}
          />
          {scopeReport?.scope === 'enterprise' && (
            <Card className="p-4 text-[13px] text-slate-700 space-y-1">
              <div className="font-semibold text-slate-900">企业经营 AI 摘要</div>
              <p>{scopeReport.summaryText}</p>
            </Card>
          )}
          {isSolarPvActive && (
            <SolarCompactPortfolio
              projects={projects}
              workItems={workItems}
              onSelectProject={(id) => navigate('projects', { projectId: id })}
            />
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900">战略目标进度</h3>
              {strategicData.strategicGoals.map((g) => (
                <div key={g.id} className="space-y-1 text-[13px]">
                  <div className="flex justify-between">
                    <span className="font-medium text-slate-800">{g.title}</span>
                    <span className="tabular-nums text-slate-600">{g.progressPercent}%</span>
                  </div>
                  <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-blue-700 rounded-full" style={{ width: `${Math.max(3, g.progressPercent)}%` }} />
                  </div>
                </div>
              ))}
            </Card>
            <Card className="p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-slate-900">业务价值分布</h3>
              {strategicData.valueBreakdown && <ValueShareDonutChart items={strategicData.valueBreakdown} />}
            </Card>
          </div>
        </div>
      )}

      {tab === 'diagnostics' && diagData && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              { label: '全量事项', value: diagData.summary.totalWorkItems },
              { label: '完成率', value: diagData.summary.completionRate !== null ? `${diagData.summary.completionRate}%` : '—' },
              { label: '智能体成功率', value: diagData.summary.agentSuccessRate !== null ? `${diagData.summary.agentSuccessRate}%` : '—' },
              { label: '阻塞链路', value: diagData.blockingBottlenecks.length, tone: 'text-amber-700' },
            ]}
          />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">高频风险与根因</h3>
              <RootCauseBarChart issues={diagData.frequentIssues} />
            </Card>
            <Card className="p-4 space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">跨部门阻塞卡点</h3>
              {diagData.blockingBottlenecks.length === 0 ? (
                <p className="text-[13px] text-slate-500">当前无跨部门阻塞依赖</p>
              ) : (
                <div className="divide-y divide-slate-100 text-[13px]">
                  {diagData.blockingBottlenecks.map((b) => (
                    <div key={b.dependencyId} className="py-2">
                      <div className="font-medium text-slate-800">{b.blockerTitle} → {b.blockedTitle}</div>
                      <div className="text-xs text-slate-500">{b.blockerDept} → {b.blockedDept}</div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
