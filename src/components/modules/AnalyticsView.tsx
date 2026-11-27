import { ArrowRight, Database, Info, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { DashboardDataProvenance, MetricFormulaTransparency } from '../../types/domain';

type ScopeTab = 'personal' | 'department' | 'enterprise';

interface AnalyticsDiagnosticsPayload {
  dataScope: 'enterprise' | 'department' | 'self';
  dataProvenance: DashboardDataProvenance;
  summary: {
    totalWorkItems: number;
    completedCount: number;
    activeCount: number;
    overdueCount: number;
    completionRate: number | null;
    onTimeAcceptanceRate: number | null;
    agentSuccessRate: number | null;
    activeRiskCount: number;
    evidenceCount: number;
  };
  formulas: MetricFormulaTransparency[];
  personalRanking: Array<{
    userId: string;
    userName: string;
    title: string;
    departmentId: string;
    departmentName: string;
    weeklyCapacityPoints: number;
    totalCount: number;
    completedCount: number;
    activePoints: number;
    highComplexityCount: number;
    loadPercent: number;
    onTimeRate: number | null;
    agentCollabRate: number;
  }>;
  departmentRanking: Array<{
    departmentId: string;
    departmentName: string;
    total: number;
    completionRate: number;
    overdueRate: number;
    blocked: number;
    agentCount: number;
    efficiencyIndex: number | null;
  }>;
  dynamicBusinessIssues: Array<{
    id: string;
    sourceType: 'discovery' | 'risk' | 'overload';
    title: string;
    summary: string;
    severity: '高' | '中' | '低';
    relatedEntityId: string;
  }>;
  crossDeptCollab: Array<{
    project: { id: string; code: string; name: string };
    involvedDepartments: string[];
    progress: { completed: number; total: number; percent: number };
  }>;
  valueBreakdown: Array<{
    category: string;
    total: number;
    done: number;
    sharePercent: number;
  }>;
}

interface StrategicPayload {
  dataProvenance: DashboardDataProvenance;
  kpis: {
    totalValidItems: number;
    completedCount: number;
    strategicCoverageRate: number | null;
    strategicLinkedCount: number;
    onTimeAcceptanceRate: number | null;
    onTimeCompletedCount: number;
    overdueCount: number;
    evidenceCount: number;
  };
  strategicGoals: Array<{
    id: string;
    title: string;
    targetMetric: string;
    projects: Array<{ id: string; code: string; name: string; percent: number }>;
  }>;
  valueBreakdown: Array<{
    category: string;
    total: number;
    done: number;
    sharePercent: number;
  }>;
}

export function AnalyticsView() {
  const { metricDefinitions, permissions, currentUserId, navigate } = useAppStore();

  const canViewDept = permissions.includes('analytics:department');
  const canViewEnterprise = permissions.includes('analytics:enterprise');

  const [scope, setScope] = useState<ScopeTab>(canViewDept ? 'department' : 'personal');
  const [includeDemo, setIncludeDemo] = useState(false);
  const [loading, setLoading] = useState(false);
  const [diag, setDiag] = useState<AnalyticsDiagnosticsPayload | null>(null);
  const [strategic, setStrategic] = useState<StrategicPayload | null>(null);

  useEffect(() => {
    if (scope === 'department' && !canViewDept) setScope('personal');
    if (scope === 'enterprise' && !canViewEnterprise) setScope(canViewDept ? 'department' : 'personal');
  }, [scope, canViewDept, canViewEnterprise]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    const qs = `includeDemo=${includeDemo ? 'true' : 'false'}`;
    try {
      const diagRes = await apiRequest<AnalyticsDiagnosticsPayload>(`/dashboards/diagnostics?${qs}`);
      setDiag(diagRes);
      if (canViewEnterprise) {
        const stratRes = await apiRequest<StrategicPayload>(`/dashboards/strategic?${qs}`);
        setStrategic(stratRes);
      } else {
        setStrategic(null);
      }
    } finally {
      setLoading(false);
    }
  }, [includeDemo, canViewEnterprise]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, currentUserId]);

  const scopedMetrics = metricDefinitions.filter((m) => m.scope === scope);
  const provenance = (scope === 'enterprise' ? strategic?.dataProvenance : diag?.dataProvenance) || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">结果分析与工作价值</h1>
          <p className="text-xs text-slate-500 mt-1">
            严格区分「工作投入 · 执行过程 · 交付结果 · 业务价值」四个维度，所有指标由服务端直连 SQLite 实时计算并公开计算口径
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                { id: 'personal', label: '个人分析', allowed: true },
                { id: 'department', label: '部门分析', allowed: canViewDept },
                { id: 'enterprise', label: '企业价值分析', allowed: canViewEnterprise },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                disabled={!t.allowed}
                onClick={() => t.allowed && setScope(t.id)}
                className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  !t.allowed
                    ? 'text-slate-400 cursor-not-allowed'
                    : scope === t.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {!t.allowed && <Lock className="w-3 h-3" />}
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAnalytics()}
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Provenance & Metric Governance Banner */}
      {provenance && (
        <div
          className={`border rounded-lg p-4 text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
            provenance.containsDemoSeedData
              ? 'bg-amber-50 border-amber-300 text-amber-900'
              : 'bg-slate-100/80 border-slate-200 text-slate-700'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {provenance.containsDemoSeedData ? (
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            ) : (
              <Database className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                {provenance.containsDemoSeedData
                  ? '演示种子数据预览模式（非真实经营结果）'
                  : '指标口径与真实数据库来源声明'}
              </div>
              <div>{provenance.disclaimer}</div>
              <div className="text-[11px] font-mono opacity-80">
                统计范围：{diag?.summary.totalWorkItems ?? 0} 条有效任务 · {diag?.summary.evidenceCount ?? 0} 条客观证据 · 严禁以静态演示数据或 AI 臆断冒充真实经营绩效
              </div>
            </div>
          </div>

          {provenance.demoPreviewAllowed && provenance.seedDemoWorkItemCount > 0 && (
            <button
              type="button"
              onClick={() => setIncludeDemo((v) => !v)}
              className={`shrink-0 px-3 py-1.5 rounded text-xs font-medium border ${
                includeDemo
                  ? 'bg-amber-700 text-white border-amber-700 hover:bg-amber-800'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              {includeDemo ? '切回纯真实业务数据' : '预览初始化演示样本（非经营结果）'}
            </button>
          )}
        </div>
      )}

      {/* ==================== PERSONAL ANALYTICS ==================== */}
      {scope === 'personal' && diag && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">成员多维工作特征表（按授权范围严格隔离）</h2>
              <span className="text-xs text-slate-500">点击任意成员下钻查看任务与验收证据</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-4">成员 / 部门</th>
                    <th className="py-2.5 px-3 text-right">【投入】活跃复杂度点数</th>
                    <th className="py-2.5 px-3 text-right">【投入】高复杂度任务</th>
                    <th className="py-2.5 px-3 text-right">【过程】Agent 协同率</th>
                    <th className="py-2.5 px-3 text-right">【交付】已完成数</th>
                    <th className="py-2.5 px-4 text-right">【交付】实测按期验收率</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {diag.personalRanking.map((row) => (
                    <tr
                      key={row.userId}
                      onClick={() => navigate('workitems', { filterOwnerId: row.userId, filterDeptId: null })}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">
                          {row.userName} · {row.title}
                        </div>
                        <div className="text-[11px] text-slate-400">{row.departmentName}</div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                        {row.activePoints} / {row.weeklyCapacityPoints} pt ({row.loadPercent}%)
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                        {row.highComplexityCount} 项
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-700">
                        {row.agentCollabRate}%
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                        {row.completedCount} / {row.totalCount}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 font-medium">
                        {row.onTimeRate === null ? '暂无已验收项' : `${row.onTimeRate}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ==================== DEPARTMENT ANALYTICS ==================== */}
      {scope === 'department' && canViewDept && diag && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">部门交付结果与负载健康度对比（点击下钻部门任务）</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-4">部门</th>
                    <th className="py-2.5 px-3 text-right">有效任务总量</th>
                    <th className="py-2.5 px-3 text-right">完成率</th>
                    <th className="py-2.5 px-3 text-right">延期率</th>
                    <th className="py-2.5 px-3 text-right">阻塞任务</th>
                    <th className="py-2.5 px-3 text-right">Agent 协同事项</th>
                    <th className="py-2.5 px-3 text-right">效能指数</th>
                    <th className="py-2.5 px-4 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {diag.departmentRanking.map((st) => (
                    <tr
                      key={st.departmentId}
                      onClick={() => navigate('workitems', { filterDeptId: st.departmentId, filterOwnerId: null })}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-3 px-4 font-semibold text-slate-900">{st.departmentName}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">{st.total}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium">
                        {st.total === 0 ? '暂无样本' : `${st.completionRate}%`}
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums ${
                          st.overdueRate > 0 ? 'text-red-700 font-semibold' : 'text-slate-600'
                        }`}
                      >
                        {st.overdueRate}%
                      </td>
                      <td
                        className={`py-3 px-3 text-right font-mono tabular-nums ${
                          st.blocked > 0 ? 'text-red-700' : 'text-slate-500'
                        }`}
                      >
                        {st.blocked}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-700">{st.agentCount}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-blue-700">
                        {st.efficiencyIndex === null ? '暂无样本' : st.efficiencyIndex}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <span className="text-blue-600 inline-flex items-center gap-0.5">
                          下钻 <ArrowRight className="w-3 h-3" />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">跨部门项目交付情况</h3>
              {diag.crossDeptCollab.length === 0 ? (
                <div className="text-xs text-slate-400">
                  {canViewEnterprise ? '当前口径下暂无跨部门项目记录' : '跨部门项目全景仅企业高管视角可见'}
                </div>
              ) : (
                <div className="space-y-3">
                  {diag.crossDeptCollab.map(({ project, involvedDepartments, progress }) => (
                    <div
                      key={project.id}
                      onClick={() => navigate('projects', { projectId: project.id })}
                      className="p-3 bg-slate-50 hover:bg-slate-100/80 rounded border border-slate-200/70 cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-slate-900 truncate">
                          {project.code} · {project.name}
                        </span>
                        <span className="font-mono text-slate-700 shrink-0">
                          {progress.completed}/{progress.total} ({progress.percent}%)
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        协作部门：{involvedDepartments.length > 0 ? involvedDepartments.join(' / ') : '暂无关联任务'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 100% Real SQLite Dynamic Business Issues (zero hardcoded demo text!) */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                高频共性业务问题归因（实时聚合 SQLite 发现、风险与过载数据）
              </h3>
              {diag.dynamicBusinessIssues.length === 0 ? (
                <div className="text-xs text-slate-400 py-4">
                  当前授权口径与数据模式下暂无高频业务异常记录（系统严禁使用写死的演示案例替代真实诊断结果）。
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {diag.dynamicBusinessIssues.map((issue, idx) => (
                    <div key={issue.id} className="p-3 bg-slate-50 rounded border border-slate-200/70">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-medium text-slate-900">
                          {idx + 1}. {issue.title}
                        </div>
                        <span
                          className={`font-mono text-[11px] font-semibold shrink-0 ${
                            issue.severity === '高'
                              ? 'text-red-600'
                              : issue.severity === '中'
                                ? 'text-amber-700'
                                : 'text-slate-500'
                          }`}
                        >
                          [{issue.severity}]
                        </span>
                      </div>
                      <div className="text-slate-500 mt-0.5">{issue.summary}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ==================== ENTERPRISE VALUE ANALYTICS ==================== */}
      {scope === 'enterprise' && canViewEnterprise && strategic && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">战略目标关联覆盖率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-700">
                {strategic.kpis.strategicCoverageRate === null ? '暂无样本' : `${strategic.kpis.strategicCoverageRate}%`}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                {strategic.kpis.strategicLinkedCount}/{strategic.kpis.totalValidItems} 项有效任务关联战略目标
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">已验收任务按期率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
                {strategic.kpis.onTimeAcceptanceRate === null ? '暂无样本' : `${strategic.kpis.onTimeAcceptanceRate}%`}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                按期 {strategic.kpis.onTimeCompletedCount} / 已完成 {strategic.kpis.completedCount}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">可追溯证据归档总数</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {strategic.kpis.evidenceCount}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">含原始信号 / Agent 产物 / 验收单</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">当前逾期风险任务</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-red-700">
                {strategic.kpis.overdueCount}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">需重点协调跨部门资源解阻</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">工作事项业务价值分布（按价值类别）</h3>
              <div className="space-y-3">
                {strategic.valueBreakdown.map((vb) => (
                  <div key={vb.category} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-slate-800">{vb.category}</span>
                      <span className="font-mono tabular-nums text-slate-600">
                        共 {vb.total} 项（已完成 {vb.done}）· 占比 {vb.sharePercent}%
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-blue-600 rounded-full" style={{ width: `${vb.sharePercent}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">战略目标与项目交付映射</h3>
              <div className="space-y-2.5">
                {strategic.strategicGoals.map((sg) => (
                  <div key={sg.id} className="p-3 bg-slate-50 rounded border border-slate-200/70 text-xs space-y-1">
                    <div className="font-semibold text-slate-900">{sg.title}</div>
                    <div className="text-slate-500">衡量标准：{sg.targetMetric}</div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {sg.projects.length === 0 ? (
                        <span className="text-[11px] text-slate-400">当前口径下暂无关联项目</span>
                      ) : (
                        sg.projects.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => navigate('projects', { projectId: p.id })}
                            className="font-mono text-[11px] text-blue-700 hover:underline"
                          >
                            {p.code} ({p.percent}%)
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Explicit Formula Dictionary */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-1.5">
          <Info className="w-4 h-4 text-blue-600" />
          <h2 className="text-sm font-semibold text-slate-900">当前视图指标计算口径字典（Metric Definitions）</h2>
        </div>
        <div className="divide-y divide-slate-100">
          {scopedMetrics.map((m) => (
            <div key={m.id} className="p-4 text-xs grid grid-cols-1 md:grid-cols-12 gap-2">
              <div className="md:col-span-3">
                <div className="font-semibold text-slate-900">{m.name}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  维度：{m.category} · 单位 {m.unit}
                </div>
              </div>
              <div className="md:col-span-5 font-mono text-[11px] text-slate-700 bg-slate-50 rounded p-2 border border-slate-200/60">
                {m.formula}
              </div>
              <div className="md:col-span-4 text-slate-500 leading-relaxed">说明：{m.caveat}</div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
