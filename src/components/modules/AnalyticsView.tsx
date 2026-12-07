import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest, isSessionUnauthorizedError, peekApiCache } from '../../services/apiClient';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { DashboardDataProvenance, MetricFormulaTransparency } from '../../types/domain';
import { buildExportWatermarkPreamble, downloadCsvFile, downloadJsonFile } from '../../utils/exportData';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { CompletionTrendChart, RootCauseBarChart, TeamLoadBarChart, TrendBucketItem, ValueShareDonutChart } from '../shared/AnalyticsCharts';
import { btnSecondary, Card, HelpTip, KpiStrip, SectionHeader, selectCls, TabStrip } from '../shared/ui';

type ScopeTab = 'personal' | 'department' | 'enterprise';
type AnalyticsPeriod = 'all' | 'week' | 'month' | 'quarter' | 'custom';

interface DiagPayload {
  dataProvenance: DashboardDataProvenance;
  completionTrend?: TrendBucketItem[];
  frequentIssues?: Array<{ type: string; total: number; active: number }>;
  summary: { totalWorkItems: number; completedCount: number; activeCount: number; overdueCount: number; completionRate: number | null; onTimeAcceptanceRate: number | null; agentSuccessRate: number | null; activeRiskCount: number; evidenceCount: number };
  formulas: MetricFormulaTransparency[];
  personalRanking: Array<{ userId: string; userName: string; title: string; departmentName: string; weeklyCapacityPoints: number; totalCount: number; completedCount: number; activePoints: number; highComplexityCount: number; loadPercent: number; onTimeRate: number | null; agentCollabRate: number }>;
  departmentRanking: Array<{ departmentId: string; departmentName: string; total: number; completionRate: number; overdueRate: number; blocked: number; agentCount: number; efficiencyIndex: number | null }>;
  valueBreakdown: Array<{ category: string; total: number; done: number; sharePercent: number }>;
}

interface StratPayload {
  dataProvenance: DashboardDataProvenance;
  completionTrend?: TrendBucketItem[];
  kpis: { totalValidItems: number; completedCount: number; strategicCoverageRate: number | null; onTimeAcceptanceRate: number | null; overdueCount: number; evidenceCount: number };
  strategicGoals: Array<{ id: string; title: string; targetMetric: string; projects: Array<{ id: string; code: string; name: string; percent: number }> }>;
  valueBreakdown: Array<{ category: string; total: number; done: number; sharePercent: number }>;
}

export function AnalyticsView() {
  const { permissions, currentUserId, users, dashboardIncludeDemo, setDashboardIncludeDemo, showToast } = useAppStore(
    useShallow((s) => ({
      permissions: s.permissions,
      currentUserId: s.currentUserId,
      users: s.users,
      dashboardIncludeDemo: s.dashboardIncludeDemo,
      setDashboardIncludeDemo: s.setDashboardIncludeDemo,
      showToast: s.showToast,
    }))
  );
  const canViewDept = permissions.includes('analytics:department');
  const canViewEnt = permissions.includes('analytics:enterprise');

  const initialQs = `includeDemo=${dashboardIncludeDemo}&period=all`;
  const [scope, setScope] = useState<ScopeTab>(canViewDept ? 'department' : 'personal');
  const [period, setPeriod] = useState<AnalyticsPeriod>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [diag, setDiag] = useState<DiagPayload | null>(() =>
    peekApiCache<DiagPayload>(`/dashboards/diagnostics?${initialQs}`)
  );
  const [strat, setStrat] = useState<StratPayload | null>(() =>
    canViewEnt ? peekApiCache<StratPayload>(`/dashboards/strategic?${initialQs}`) : null
  );
  const [loading, setLoading] = useState(false);

  const loadAnalytics = useCallback(async (opts?: { silent?: boolean }) => {
    if (period === 'custom' && (!customStart || !customEnd)) return;
    const qs = [`includeDemo=${dashboardIncludeDemo}`, `period=${period}`, ...(period === 'custom' ? [`startDate=${customStart}`, `endDate=${customEnd}`] : [])].join('&');
    const cachedDiag = peekApiCache<DiagPayload>(`/dashboards/diagnostics?${qs}`);
    const cachedStrat = canViewEnt ? peekApiCache<StratPayload>(`/dashboards/strategic?${qs}`) : null;
    if (cachedDiag && (!canViewEnt || cachedStrat)) {
      setDiag(cachedDiag);
      setStrat(cachedStrat);
      setLoading(false);
      return;
    }
    if (!opts?.silent) setLoading(true);
    try {
      const [nextDiag, nextStrat] = await Promise.all([
        apiRequest<DiagPayload>(`/dashboards/diagnostics?${qs}`),
        canViewEnt ? apiRequest<StratPayload>(`/dashboards/strategic?${qs}`) : Promise.resolve<StratPayload | null>(null),
      ]);
      setDiag(nextDiag);
      setStrat(nextStrat);
    } catch (err) {
      if (!opts?.silent && !isSessionUnauthorizedError(err)) {
        showToast(err instanceof Error ? err.message : '分析数据加载失败', 'warning');
      }
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [dashboardIncludeDemo, period, customStart, customEnd, canViewEnt, showToast]);

  useEffect(() => { void loadAnalytics(); }, [loadAnalytics, currentUserId]);
  useRefreshOnModuleReactivated(() => { void loadAnalytics({ silent: true }); });

  const exportCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const actor = users.find((u) => u.id === currentUserId);
    const preamble = buildExportWatermarkPreamble({
      actorName: actor?.name,
      actorEmail: actor?.email,
      classification: scope === 'enterprise' ? '企业战略机密' : '内部经营受控',
      scopeLabel: `分析视角=${scope}`,
    });
    if (scope === 'personal' && diag) {
      downloadCsvFile(`haflow-personal-${stamp}.csv`, ['成员', '部门', '负载率%', '已完成', '总数'], diag.personalRanking.map((r) => [r.userName, r.departmentName, r.loadPercent, r.completedCount, r.totalCount]), preamble);
    } else if (scope === 'department' && diag) {
      downloadCsvFile(`haflow-dept-${stamp}.csv`, ['部门', '任务总数', '完成率%', '延期率%', '效能指数'], diag.departmentRanking.map((d) => [d.departmentName, d.total, d.completionRate, d.overdueRate, d.efficiencyIndex ?? '-']), preamble);
    } else if (scope === 'enterprise' && strat) {
      downloadCsvFile(`haflow-enterprise-${stamp}.csv`, ['类别', '总数', '完成', '占比%'], strat.valueBreakdown.map((v) => [v.category, v.total, v.done, v.sharePercent]), preamble);
    }
    showToast('已导出带防泄密水印的分析报表 CSV', 'success');
  };

  const tabs: Array<{ id: ScopeTab; label: string }> = [
    { id: 'personal', label: '个人负载' },
    ...(canViewDept ? [{ id: 'department' as const, label: '部门效能' }] : []),
    ...(canViewEnt ? [{ id: 'enterprise' as const, label: '企业战略' }] : []),
  ];

  return (
    <div className="space-y-5">
      <SectionHeader
        title="多维组织与交付效能分析"
        subtitle="基于 SQLite 实时计算个人负载、部门交付效能与战略目标对齐率"
        icon={<BarChart3 className="w-5 h-5 text-blue-700" />}
        actions={
          <>
            <select value={period} onChange={(e) => setPeriod(e.target.value as AnalyticsPeriod)} className={selectCls}>
              <option value="all">全部周期</option>
              <option value="week">近 7 天</option>
              <option value="month">近 30 天</option>
              <option value="quarter">本季度</option>
              <option value="custom">自定义</option>
            </select>
            {period === 'custom' && (
              <>
                <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className={selectCls} />
                <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className={selectCls} />
              </>
            )}
            <label className="flex items-center gap-1.5 text-xs text-slate-600 px-2">
              <input type="checkbox" checked={dashboardIncludeDemo} onChange={(e) => setDashboardIncludeDemo(e.target.checked)} /> 含演示样本
            </label>
            <button type="button" onClick={() => void loadAnalytics()} className={btnSecondary}><RefreshCw className="w-4 h-4" /></button>
            <button type="button" onClick={exportCsv} className={btnSecondary}>
              <Download className="w-4 h-4" />
              <span>CSV</span>
              <HelpTip term="CSV" />
            </button>
            <button
              type="button"
              onClick={() => {
                const actor = users.find((u) => u.id === currentUserId);
                downloadJsonFile('haflow-analytics.json', { diag, strat }, {
                  actorName: actor?.name,
                  actorEmail: actor?.email,
                  classification: scope === 'enterprise' ? '企业战略机密' : '内部经营受控',
                  scopeLabel: `分析视角=${scope}`,
                });
              }}
              className={btnSecondary}
            >
              <span>JSON</span>
              <HelpTip term="JSON" />
            </button>
          </>
        }
      />

      <TabStrip tabs={tabs} active={scope} onChange={setScope} />

      {loading && !diag && <Card className="p-6 text-center text-sm text-slate-500">正在聚合实时统计...</Card>}

      {diag && (
        <>
          <KpiStrip
            items={[
              { label: '有效任务', value: diag.summary.totalWorkItems },
              { label: '完成率', value: diag.summary.completionRate !== null ? `${diag.summary.completionRate}%` : '暂无', tone: 'text-emerald-700' },
              { label: '按期验收率', value: diag.summary.onTimeAcceptanceRate !== null ? `${diag.summary.onTimeAcceptanceRate}%` : '暂无', tone: 'text-blue-700' },
              { label: '逾期 / 活跃风险', value: `${diag.summary.overdueCount} / ${diag.summary.activeRiskCount}`, tone: 'text-rose-600' },
            ]}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4"><CompletionTrendChart data={diag.completionTrend || []} /></Card>
            <Card className="p-4"><ValueShareDonutChart items={(scope === 'enterprise' ? strat?.valueBreakdown : diag.valueBreakdown) || []} /></Card>
          </div>

          {scope === 'personal' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card className="p-4">
                <TeamLoadBarChart
                  members={diag.personalRanking.map((r) => ({
                    userId: r.userId, name: r.userName, title: r.title, loadPercent: r.loadPercent,
                    activePoints: r.activePoints, weeklyCapacityPoints: r.weeklyCapacityPoints,
                  }))}
                />
              </Card>
              <Card className="overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">成员负载明细</div>
                <div className="divide-y divide-slate-100">
                  {diag.personalRanking.map((r) => (
                    <div key={r.userId} className="px-4 py-2.5 flex items-center justify-between text-[13px]">
                      <div><span className="font-medium text-slate-900">{r.userName}</span> <span className="text-xs text-slate-500">· {r.departmentName}</span></div>
                      <div className="text-xs text-slate-600 tabular-nums">负载 {r.loadPercent}% · 完成 {r.completedCount}/{r.totalCount}</div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}

          {scope === 'department' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card className="p-4"><RootCauseBarChart issues={diag.frequentIssues || []} /></Card>
              <Card className="overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">部门效能排行</div>
                <div className="divide-y divide-slate-100">
                  {diag.departmentRanking.map((d) => (
                    <div key={d.departmentId} className="px-4 py-2.5 flex items-center justify-between text-[13px]">
                      <span className="font-medium text-slate-900">{d.departmentName}</span>
                      <span className="text-xs text-slate-600 tabular-nums">完成 {d.completionRate}% · 延期 {d.overdueRate}% · 指数 {d.efficiencyIndex ?? '-'}</span>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}

          {scope === 'enterprise' && strat && (
            <Card className="p-4 space-y-3">
              <div className="text-sm font-semibold text-slate-900">战略目标项目覆盖（覆盖率 {strat.kpis.strategicCoverageRate ?? 0}%）</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {strat.strategicGoals.map((g) => (
                  <div key={g.id} className="border border-slate-200 rounded-md p-3 space-y-1.5">
                    <div className="text-sm font-semibold text-slate-900">{g.title}</div>
                    <div className="text-xs text-slate-500">目标：{g.targetMetric}</div>
                    {g.projects.map((p) => (
                      <div key={p.id} className="flex justify-between text-xs text-slate-700"><span>{p.name}</span><span className="tabular-nums font-medium">{p.percent}%</span></div>
                    ))}
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
