import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Gauge,
  Info,
  Lock,
  PackagePlus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Sun,
  Target,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest, isSessionUnauthorizedError } from '../../services/apiClient';
import { DemoPackId, useAppStore } from '../../store/useAppStore';
import {
  Approval,
  DashboardDataProvenance,
  Department,
  MetricFormulaTransparency,
  WorkItem,
} from '../../types/domain';
import {
  CompletionTrendChart,
  RootCauseBarChart,
  TeamLoadBarChart,
  TrendBucketItem,
  ValueShareDonutChart,
} from '../shared/AnalyticsCharts';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';

type DashboardTab = 'personal' | 'department' | 'strategic' | 'diagnostics';
type DashboardPeriod = 'all' | 'week' | 'month' | 'quarter' | 'custom';

interface PeriodFilterInfo {
  period: DashboardPeriod;
  startDate: string | null;
  endDate: string | null;
  label: string;
}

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
  dashboard: 'personal';
  generatedAt: string;
  serverDate: string;
  dataScope: 'self';
  dataProvenance: DashboardDataProvenance;
  user: {
    id: string;
    name: string;
    title: string;
    departmentId: string;
    departmentName: string;
    weeklyCapacityPoints: number;
  };
  kpis: {
    activeCount: number;
    dueTodayCount: number;
    approachingCount: number;
    overdueCount: number;
    agentRunningCount: number;
    pendingApprovalCount: number;
    completedCount: number;
    totalScopedCount: number;
    evidenceCount: number;
    loadPercent: number;
    activePoints: number;
    completedPoints: number;
    onTimeRate: number | null;
    agentCollabRate: number;
    valueContributionScore: number;
  };
  activeItems: WorkItem[];
  pendingApprovals: Approval[];
  recentCompleted: WorkItem[];
  valueLedger: Array<{
    category: string;
    totalCount: number;
    completedCount: number;
    effortPoints: number;
    onTimeRate: number | null;
  }>;
  periodFilter?: PeriodFilterInfo;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface DepartmentDashboardData {
  dashboard: 'department';
  generatedAt: string;
  serverDate: string;
  dataScope: 'enterprise' | 'department';
  dataProvenance: DashboardDataProvenance;
  department: Department;
  availableDepartments: Array<{ id: string; code: string; name: string; description: string }>;
  stats: {
    total: number;
    active: number;
    completed: number;
    overdue: number;
    blocked: number;
    agentCount: number;
    completionRate: number;
    overdueRate: number;
    efficiencyIndex: number | null;
    memberCount: number;
    executionCount: number;
  };
  memberWorkloads: Array<{
    userId: string;
    name: string;
    title: string;
    weeklyCapacityPoints: number;
    activeCount: number;
    activePoints: number;
    loadPercent: number;
    completedCount: number;
    completedPoints: number;
    onTimeRate: number | null;
    agentCollabRate: number;
    valueContributionScore: number;
  }>;
  blockedOrOverdueItems: WorkItem[];
  projectProgress: Array<{
    id: string;
    code: string;
    name: string;
    status: string;
    priority: string;
    progress: { total: number; completed: number; blocked: number; overdue: number; percent: number };
  }>;
  periodFilter?: PeriodFilterInfo;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface StrategicDashboardData {
  dashboard: 'strategic';
  generatedAt: string;
  serverDate: string;
  dataScope: 'enterprise';
  dataProvenance: DashboardDataProvenance;
  organization: { id: string; name: string; code: string; industry: string };
  kpis: {
    totalValidItems: number;
    activeWorkCount: number;
    completedCount: number;
    completionRate: number | null;
    strategicCoverageRate: number | null;
    strategicLinkedCount: number;
    onTimeAcceptanceRate: number | null;
    onTimeCompletedCount: number;
    overdueCount: number;
    deviationTaskCount: number;
    activeRiskCount: number;
    evidenceCount: number;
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
    departmentId: string;
    departmentName: string;
    reason: string;
  }>;
  crossDeptCollab: Array<{
    project: { id: string; code: string; name: string };
    involvedDepartments: string[];
    deptCount: number;
    progress: { total: number; completed: number; percent: number };
  }>;
  valueBreakdown?: Array<{
    category: string;
    total: number;
    done: number;
    sharePercent: number;
  }>;
  periodFilter?: PeriodFilterInfo;
  completionTrend?: TrendBucketItem[];
  formulas: MetricFormulaTransparency[];
}

interface DiagnosticsDashboardData {
  dashboard: 'diagnostics';
  generatedAt: string;
  serverDate: string;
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
    weeklyCapacityPoints?: number;
    activePoints?: number;
    completedCount: number;
    completedPoints: number;
    activeCount: number;
    loadPercent: number;
    onTimeRate: number | null;
    agentCollabRate: number;
    valueContributionScore: number;
  }>;
  departmentRanking: Array<{
    departmentId: string;
    departmentName: string;
    total: number;
    completionRate: number;
    overdueRate: number;
    efficiencyIndex: number | null;
  }>;
  frequentIssues: Array<{ type: string; total: number; active: number }>;
  blockingBottlenecks: Array<{
    dependencyId: string;
    blockerId: string;
    blockerTitle: string;
    blockerStatus: string;
    blockerDept: string;
    blockedId: string;
    blockedTitle: string;
    blockedStatus: string;
    blockedDept: string;
    crossDepartment: boolean;
    note: string;
  }>;
  periodFilter?: PeriodFilterInfo;
  completionTrend?: TrendBucketItem[];
}

const SCOPE_LABELS: Record<'enterprise' | 'department' | 'self', string> = {
  enterprise: '全企业授权视图',
  department: '所属部门授权视图',
  self: '仅本人数据视图',
};

function ProvenanceBanner({
  provenance,
  includeDemo,
  onToggleDemo,
  canDeployDemoPack,
  deployingDemoPack,
  activePackId,
  onDeployDemoPack,
}: {
  provenance: DashboardDataProvenance;
  includeDemo: boolean;
  onToggleDemo: () => void;
  canDeployDemoPack: boolean;
  deployingDemoPack: boolean;
  activePackId?: DemoPackId;
  onDeployDemoPack: (packId: DemoPackId) => void;
}) {
  const isDemoVisible = provenance.containsDemoSeedData;
  const toneClass = isDemoVisible
    ? 'bg-amber-50 border-amber-300 text-amber-900'
    : provenance.mode === 'empty'
      ? 'bg-slate-50 border-slate-200 text-slate-700'
      : 'bg-emerald-50/70 border-emerald-200 text-emerald-900';

  return (
    <div className={`border rounded-lg px-4 py-3 text-[13px] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 ${toneClass}`}>
      <div className="flex items-start gap-2.5">
        {isDemoVisible ? (
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        ) : (
          <Database className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
        )}
        <div className="space-y-0.5">
          <div className="font-semibold">
            {isDemoVisible
              ? '演示种子样本预览（首次登录自动开启可视预览，非真实经营结果）'
              : provenance.mode === 'empty'
                ? '真实业务数据模式（当前权限范围内暂无真实新增业务记录）'
                : '真实数据库统计模式（已隔离初始化演示种子数据）'}
          </div>
          <div className="opacity-90">{provenance.disclaimer}</div>
          <div className="text-[13px] tabular-nums opacity-85">
            数据源：{provenance.databaseSource} · 真实任务 {provenance.liveWorkItemCount} 条 · 演示种子任务{' '}
            {provenance.seedDemoWorkItemCount} 条（{includeDemo ? '当前已纳入预览' : '已严格排除'}）
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {canDeployDemoPack && (
          <>
            <button
              type="button"
              disabled={deployingDemoPack}
              onClick={() => onDeployDemoPack('solar_pv_ci')}
              title="一键切换为工商业分布式光伏电站投资开发运营真实业务场景（宁夏100MW并网、华东屋顶集群运维、N型组件与EPC对账）"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[13px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
                activePackId === 'solar_pv_ci'
                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                  : 'bg-amber-500 text-white hover:bg-amber-600'
              }`}
            >
              <Sun className="w-3.5 h-3.5 shrink-0" />
              <span>{deployingDemoPack ? '正在切换演示包...' : '工商业光伏演示包'}</span>
            </button>
            <button
              type="button"
              disabled={deployingDemoPack}
              onClick={() => onDeployDemoPack('enterprise_general')}
              title="一键切换为通用企业数字化协同演示数据包"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[13px] font-semibold bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <PackagePlus className="w-3.5 h-3.5 shrink-0" />
              <span>{deployingDemoPack ? '部署中...' : '通用企业演示包'}</span>
            </button>
          </>
        )}
        {provenance.demoPreviewAllowed && provenance.seedDemoWorkItemCount > 0 && (
          <button
            type="button"
            onClick={onToggleDemo}
            className={`px-3.5 py-2 rounded-md text-[13px] font-medium border transition-colors whitespace-nowrap ${
              includeDemo
                ? 'bg-amber-700 text-white border-amber-700 hover:bg-amber-800'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
            }`}
          >
            {includeDemo ? '切回纯真实业务数据' : '预览初始化演示样本'}
          </button>
        )}
      </div>
    </div>
  );
}

function FormulaAuditPanel({ formulas }: { formulas: MetricFormulaTransparency[] }) {
  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
        <Info className="w-4 h-4 text-blue-700 shrink-0" />
        <span>透明指标计算口径与实时分子分母核验</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {formulas.map((f) => (
          <div key={f.id} className="rounded-md p-3.5 bg-slate-50/90 text-[13px] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">{f.name}</span>
              <span className="tabular-nums font-bold text-blue-700">{f.currentValue}</span>
            </div>
            <div className="text-slate-700">公式：{f.formula}</div>
            <div className="tabular-nums text-slate-600">
              实时口径代入：{f.inputsSummary}（表：{f.sourceTable}）
            </div>
            {f.caveat && <div className="text-slate-500">说明：{f.caveat}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DashboardView() {
  const {
    currentUserId,
    currentRole,
    permissions,
    authStatus,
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
    showToast,
  } = useAppStore();

  const canViewDept = permissions.includes('analytics:department');
  const canViewEnterprise = permissions.includes('analytics:enterprise');
  const canDeployDemoPack = Boolean(
    permissions.includes('org:manage') && authStatus?.allowTestAccounts && authStatus?.demoResetAllowed !== false
  );
  const deployingDemoPack = busyAction === 'admin:deploy-demo-pack';

  const [tab, setTab] = useState<DashboardTab>('personal');
  const includeDemo = dashboardIncludeDemo;
  const [period, setPeriod] = useState<DashboardPeriod>('all');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [selectedDeptId, setSelectedDeptId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [personalData, setPersonalData] = useState<PersonalDashboardData | null>(null);
  const [deptData, setDeptData] = useState<DepartmentDashboardData | null>(null);
  const [strategicData, setStrategicData] = useState<StrategicDashboardData | null>(null);
  const [diagData, setDiagData] = useState<DiagnosticsDashboardData | null>(null);
  const [scopeReports, setScopeReports] = useState<Record<string, ScopeSummaryReport>>({});
  const [scopeReportLoading, setScopeReportLoading] = useState<string | null>(null);
  const [scopeReportError, setScopeReportError] = useState<string | null>(null);

  // If user switches account/role and current tab is no longer authorized, fall back to personal
  useEffect(() => {
    if (tab === 'department' && !canViewDept) setTab('personal');
    if (tab === 'strategic' && !canViewEnterprise) setTab('personal');
  }, [tab, canViewDept, canViewEnterprise]);

  const buildPeriodQs = useCallback(() => {
    const parts = [`includeDemo=${includeDemo ? 'true' : 'false'}`, `period=${period}`];
    if (period === 'custom' && customStart && customEnd) {
      parts.push(`startDate=${encodeURIComponent(customStart)}`);
      parts.push(`endDate=${encodeURIComponent(customEnd)}`);
    }
    return parts.join('&');
  }, [includeDemo, period, customStart, customEnd]);

  const loadActiveDashboard = useCallback(async () => {
    if (period === 'custom' && (!customStart || !customEnd)) {
      return;
    }
    if (period === 'custom' && customStart > customEnd) {
      setErrorMsg('自定义周期起始日期不得晚于结束日期');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    const qsBase = buildPeriodQs();
    try {
      if (tab === 'personal') {
        const res = await apiRequest<PersonalDashboardData>(`/dashboards/personal?${qsBase}`);
        setPersonalData(res);
      } else if (tab === 'department') {
        const deptQs = selectedDeptId ? `&departmentId=${encodeURIComponent(selectedDeptId)}` : '';
        const res = await apiRequest<DepartmentDashboardData>(`/dashboards/department?${qsBase}${deptQs}`);
        setDeptData(res);
        if (!selectedDeptId && res.department?.id) {
          setSelectedDeptId(res.department.id);
        }
      } else if (tab === 'strategic') {
        const res = await apiRequest<StrategicDashboardData>(`/dashboards/strategic?${qsBase}`);
        setStrategicData(res);
      } else {
        const res = await apiRequest<DiagnosticsDashboardData>(`/dashboards/diagnostics?${qsBase}`);
        setDiagData(res);
      }
    } catch (err) {
      if (!isSessionUnauthorizedError(err)) {
        setErrorMsg(err instanceof Error ? err.message : '看板数据加载失败');
      }
    } finally {
      setLoading(false);
    }
  }, [tab, buildPeriodQs, selectedDeptId, period, customStart, customEnd]);

  useEffect(() => {
    void loadActiveDashboard();
  }, [loadActiveDashboard, currentUserId, workItems.length, projects.length, approvals.length, lastDemoPackDeploy?.deployedAt]);

  useEffect(() => {
    if (lastDemoPackDeploy?.deployedAt && canViewEnterprise) {
      setTab('strategic');
    }
  }, [lastDemoPackDeploy?.deployedAt, canViewEnterprise]);

  const personalReport = personalSummaries[currentUserId];

  const generateScopeReport = async (scope: 'department' | 'enterprise', departmentId?: string) => {
    const key = scope === 'enterprise' ? 'enterprise' : `dept:${departmentId || 'own'}`;
    setScopeReportLoading(key);
    setScopeReportError(null);
    try {
      const report = await apiRequest<ScopeSummaryReport>('/analytics/scope-report', {
        method: 'POST',
        body: {
          scope,
          departmentId: scope === 'department' ? departmentId : undefined,
          includeDemo,
          period,
          startDate: period === 'custom' ? customStart : undefined,
          endDate: period === 'custom' ? customEnd : undefined,
        },
      });
      setScopeReports((prev) => ({ ...prev, [key]: report }));
      showToast(`已生成${scope === 'enterprise' ? '企业战略' : '部门运营'} AI 总结报告`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 总结生成失败';
      setScopeReportError(msg);
      showToast(msg, 'warning');
    } finally {
      setScopeReportLoading(null);
    }
  };

  const buildWeeklyMarkdown = (targetTab: 'personal' | 'department' | 'strategic'): string => {
    const today = activeServerDate || new Date().toISOString().slice(0, 10);
    const periodText = activePeriodFilter?.label || '全部周期';
    const dataModeLabel = activeProvenance?.containsDemoSeedData
      ? '演示种子预览样本（非真实经营结果）'
      : 'SQLite 真实业务统计';

    if (targetTab === 'personal' && personalData) {
      const lines = [
        `# 个人工作周报 · ${personalData.user.name}（${personalData.user.title}）`,
        `- 统计日期：${today} | 周期口径：${periodText} | 数据来源：${dataModeLabel}`,
        '',
        '## 一、核心交付指标（实时数据库汇总）',
        `- 活跃待办：${personalData.kpis.activeCount} 项（负荷 ${personalData.kpis.loadPercent}%，${personalData.kpis.activePoints}/${personalData.user.weeklyCapacityPoints} pt）`,
        `- 已完成：${personalData.kpis.completedCount} 项 | 逾期风险：${personalData.kpis.overdueCount} 项 | Agent 协同率：${personalData.kpis.agentCollabRate}%`,
        `- 实测按期交付率：${personalData.kpis.onTimeRate === null ? '暂无已验收样本' : `${personalData.kpis.onTimeRate}%`}`,
        '',
        '## 二、近期已完成与当前重点任务',
        ...(personalData.recentCompleted.length > 0
          ? personalData.recentCompleted.slice(0, 6).map((w) => `- [已完成] ${w.id} ${w.title}（${w.completedAt || w.dueDate}）`)
          : ['- 当前周期暂无已完成任务']),
        ...personalData.activeItems.slice(0, 6).map((w) => `- [${w.status}/${w.priority}] ${w.id} ${w.title}（截止 ${w.dueDate}）`),
      ];
      if (personalReport) {
        lines.push('', '## 三、AI 总结提炼', personalReport.summaryText);
        if (personalReport.nextPriorities.length > 0) {
          lines.push('', '### 下阶段建议', ...personalReport.nextPriorities.map((p) => `- ${p}`));
        }
      }
      return lines.join('\n');
    }

    if (targetTab === 'department' && deptData) {
      const deptKey = `dept:${deptData.department.id}`;
      const deptAi = scopeReports[deptKey];
      const lines = [
        `# 部门管理周报 · ${deptData.department.name}（${deptData.department.code}）`,
        `- 统计日期：${today} | 周期口径：${periodText} | 数据来源：${dataModeLabel}`,
        '',
        '## 一、部门核心指标',
        `- 有效任务：${deptData.stats.total} 项 | 已完成：${deptData.stats.completed} 项（完成率 ${deptData.stats.total === 0 ? '暂无样本' : `${deptData.stats.completionRate}%`}）`,
        `- 活跃延期率：${deptData.stats.overdueRate}% | 阻塞任务：${deptData.stats.blocked} 项 | 部门效能指数：${deptData.stats.efficiencyIndex ?? '暂无样本'}`,
        '',
        '## 二、成员负载概览',
        ...deptData.memberWorkloads.map(
          (m) => `- ${m.name}（${m.title}）：负荷 ${m.loadPercent}% (${m.activePoints}/${m.weeklyCapacityPoints} pt)，已完成 ${m.completedCount} 项`
        ),
        '',
        '## 三、需关注阻塞/延期事项',
        ...(deptData.blockedOrOverdueItems.length > 0
          ? deptData.blockedOrOverdueItems.slice(0, 8).map((w) => `- [${w.status}] ${w.id} ${w.title}（截止 ${w.dueDate}）`)
          : ['- 本周期无阻塞或延期事项']),
      ];
      if (deptAi) {
        lines.push('', '## 四、AI 部门运营总结', deptAi.summaryText);
        if (deptAi.nextPriorities.length > 0) {
          lines.push('', '### 下周管理建议', ...deptAi.nextPriorities.map((p) => `- ${p}`));
        }
      }
      return lines.join('\n');
    }

    if (targetTab === 'strategic' && strategicData) {
      const entAi = scopeReports.enterprise;
      const lines = [
        `# 企业战略运营周报 · ${strategicData.organization.name}`,
        `- 统计日期：${today} | 周期口径：${periodText} | 数据来源：${dataModeLabel}`,
        '',
        '## 一、企业级核心指标',
        `- 全企业活跃工作：${strategicData.kpis.activeWorkCount} 项 | 全企业完成率：${strategicData.kpis.completionRate === null ? '暂无样本' : `${strategicData.kpis.completionRate}%`}`,
        `- 战略目标覆盖率：${strategicData.kpis.strategicCoverageRate === null ? '暂无样本' : `${strategicData.kpis.strategicCoverageRate}%`} | 逾期高风险：${strategicData.kpis.overdueCount} 项 | 战略偏离/受阻：${strategicData.kpis.deviationTaskCount} 项`,
        '',
        '## 二、战略目标落地进度',
        ...strategicData.strategicGoals.map(
          (g) => `- [${g.quarter}] ${g.title}：${g.progressPercent}%（${g.completedCount}/${g.taskCount} 任务，支撑项目 ${g.projectCount} 个）`
        ),
      ];
      if (entAi) {
        lines.push('', '## 三、AI 企业战略总结', entAi.summaryText);
        if (entAi.nextPriorities.length > 0) {
          lines.push('', '### 高管重点调度建议', ...entAi.nextPriorities.map((p) => `- ${p}`));
        }
      }
      return lines.join('\n');
    }
    return '';
  };

  const handleCopyWeeklyReport = async (targetTab: 'personal' | 'department' | 'strategic') => {
    const md = buildWeeklyMarkdown(targetTab);
    if (!md) return;
    try {
      await navigator.clipboard.writeText(md);
      showToast('已复制 Markdown 周报到剪贴板（基于真实数据库指标）', 'success');
    } catch {
      showToast('剪贴板写入受限，请改用「导出 .md」下载周报文件', 'warning');
    }
  };

  const handleDownloadWeeklyReport = (targetTab: 'personal' | 'department' | 'strategic') => {
    const md = buildWeeklyMarkdown(targetTab);
    if (!md) return;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `haflow-weekly-report-${targetTab}-${activeServerDate || new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('已导出 Markdown 结构化周报文件', 'success');
  };

  const activeProvenance = useMemo(() => {
    if (tab === 'personal') return personalData?.dataProvenance || null;
    if (tab === 'department') return deptData?.dataProvenance || null;
    if (tab === 'strategic') return strategicData?.dataProvenance || null;
    return diagData?.dataProvenance || null;
  }, [tab, personalData, deptData, strategicData, diagData]);

  const activePeriodFilter = useMemo(() => {
    if (tab === 'personal') return personalData?.periodFilter || null;
    if (tab === 'department') return deptData?.periodFilter || null;
    if (tab === 'strategic') return strategicData?.periodFilter || null;
    return diagData?.periodFilter || null;
  }, [tab, personalData, deptData, strategicData, diagData]);

  const activeServerDate =
    (tab === 'personal' && personalData?.serverDate) ||
    (tab === 'department' && deptData?.serverDate) ||
    (tab === 'strategic' && strategicData?.serverDate) ||
    (tab === 'diagnostics' && diagData?.serverDate) ||
    '';

  const tabs: Array<{
    id: DashboardTab;
    label: string;
    icon: typeof UserIcon;
    allowed: boolean;
    requiredRoleHint?: string;
  }> = [
    { id: 'personal', label: '个人工作台', icon: UserIcon, allowed: true },
    {
      id: 'department',
      label: '部门管理看板',
      icon: Users,
      allowed: canViewDept,
      requiredRoleHint: '需部门负责人或企业高管权限',
    },
    {
      id: 'strategic',
      label: '企业战略看板',
      icon: Target,
      allowed: canViewEnterprise,
      requiredRoleHint: '仅企业高管可访问',
    },
    { id: 'diagnostics', label: '瓶颈与组织诊断', icon: Gauge, allowed: true },
  ];

  return (
    <div className="space-y-5">
      {/* Header & 4 Dashboard Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900">四大管理看板</h1>
          <p className="text-sm text-slate-600 mt-1">
            当前角色：<span className="font-semibold text-slate-800">{currentRole?.name || '未登录'}</span>
            {activeServerDate && (
              <>
                {' '}
                · 统计日期 <span className="tabular-nums font-medium">{activeServerDate}</span>
              </>
            )}{' '}
            · 按当前角色权限实时汇总最新业务指标
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
          <div className="inline-flex flex-wrap bg-white border border-slate-200 rounded-md p-1 gap-1">
            {tabs.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!item.allowed}
                  title={item.allowed ? item.label : item.requiredRoleHint}
                  onClick={() => item.allowed && setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] rounded transition-colors whitespace-nowrap ${
                    !item.allowed
                      ? 'text-slate-500 cursor-not-allowed bg-slate-50 opacity-70'
                      : active
                        ? 'bg-blue-700 text-white font-semibold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 font-medium'
                  }`}
                >
                  {item.allowed ? <Icon className="w-3.5 h-3.5 shrink-0" /> : <Lock className="w-3.5 h-3.5 shrink-0" />}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => void loadActiveDashboard()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium bg-white border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      {/* Period Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-700">
            <Calendar className="w-3.5 h-3.5 text-blue-700" />
            统计周期：
          </span>
          <div className="inline-flex flex-wrap bg-slate-100 rounded-md p-0.5 gap-0.5 text-[12px]">
            {(
              [
                { id: 'all', label: '全部周期' },
                { id: 'week', label: '本周' },
                { id: 'month', label: '本月' },
                { id: 'quarter', label: '本季' },
                { id: 'custom', label: '自定义' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`px-2.5 py-1 rounded font-medium transition-colors ${
                  period === opt.id ? 'bg-white text-blue-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {period === 'custom' && (
            <div className="flex items-center gap-1.5 text-[12px]">
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                aria-label="开始日期"
                className="px-2 py-1 border border-slate-300 rounded bg-white tabular-nums"
              />
              <span className="text-slate-400">至</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                aria-label="结束日期"
                className="px-2 py-1 border border-slate-300 rounded bg-white tabular-nums"
              />
              {(!customStart || !customEnd) && (
                <span className="text-amber-700">请选择起止日期</span>
              )}
            </div>
          )}
        </div>
        <div className="text-[12px] text-slate-500 tabular-nums">
          {activePeriodFilter ? `当前生效口径：${activePeriodFilter.label}` : '按 SQLite 任务起止周期实时聚合'}
        </div>
      </div>

      {/* Explicit Data Provenance Banner */}
      {activeProvenance && (
        <ProvenanceBanner
          provenance={activeProvenance}
          includeDemo={includeDemo}
          onToggleDemo={() => setDashboardIncludeDemo(!includeDemo)}
          canDeployDemoPack={canDeployDemoPack}
          deployingDemoPack={deployingDemoPack}
          activePackId={lastDemoPackDeploy?.packId}
          onDeployDemoPack={(packId) => {
            void deployDemoPack(packId).then((res) => {
              if (res && canViewEnterprise) {
                setTab('strategic');
              }
            });
          }}
        />
      )}

      {/* Deployed Demo Pack Quick Summary Strip */}
      {lastDemoPackDeploy && (
        <div
          className={`rounded-lg px-4 py-3 text-[13px] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 border ${
            lastDemoPackDeploy.packId === 'solar_pv_ci'
              ? 'bg-amber-50/75 border-amber-200'
              : 'bg-blue-50/70 border-blue-200'
          }`}
        >
          <div
            className={`flex items-start gap-2 ${
              lastDemoPackDeploy.packId === 'solar_pv_ci' ? 'text-amber-950' : 'text-blue-950'
            }`}
          >
            {lastDemoPackDeploy.packId === 'solar_pv_ci' ? (
              <Sun className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5">
              <div className="font-semibold">
                当前演示场景：【{lastDemoPackDeploy.packName}】（{lastDemoPackDeploy.deployedAt}）：
                {lastDemoPackDeploy.projectsCount} 个跨部门项目 · {lastDemoPackDeploy.meetingTasksCount} 条合规任务 ·{' '}
                {lastDemoPackDeploy.strategicGoalsCount} 项战略目标 · {lastDemoPackDeploy.memberProfilesCount}{' '}
                名岗位技能画像
                {lastDemoPackDeploy.discoveriesCount ? ` · ${lastDemoPackDeploy.discoveriesCount} 条 AI 业务发现` : ''}
              </div>
              <div className="text-[12px] opacity-85">
                {lastDemoPackDeploy.packId === 'solar_pv_ci'
                  ? '已全面切换为宁夏 100MW 集中式并网、N 型组件采购与 EPC 对账、华东工商业分布式屋顶集群运维真实业务场景，通用测试种子已隔离清空。'
                  : '所有案例已按真实业务数据口径入库，四大看板、项目甘特图、收件箱与智能选人推荐现已全面可视。'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => navigate('projects')}
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[12px] font-medium"
            >
              查看 {lastDemoPackDeploy.projectsCount} 个跨部门项目
            </button>
            <button
              type="button"
              onClick={() => navigate('inbox')}
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[12px] font-medium"
            >
              查看 {lastDemoPackDeploy.signalIds.length} 条会议/商机信号
            </button>
            <button
              type="button"
              onClick={() => navigate('organization')}
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[12px] font-medium"
            >
              核验战略目标与技能画像
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-[13px] text-red-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* ================= 1. PERSONAL WORKBENCH DASHBOARD ================= */}
      {tab === 'personal' && personalData && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[
              {
                label: '我的活跃待办',
                value: personalData.kpis.activeCount,
                sub: `负荷 ${personalData.kpis.loadPercent}% (${personalData.kpis.activePoints}/${personalData.user.weeklyCapacityPoints} pt)`,
                tone: 'text-slate-900',
              },
              { label: '今日到期', value: personalData.kpis.dueTodayCount, sub: '需今日闭环', tone: 'text-blue-700' },
              {
                label: '即将到期 (3天)',
                value: personalData.kpis.approachingCount,
                sub: '提前排期',
                tone: 'text-amber-700',
              },
              {
                label: '已延期任务',
                value: personalData.kpis.overdueCount,
                sub: '需立即处置',
                tone: personalData.kpis.overdueCount > 0 ? 'text-red-700' : 'text-slate-900',
              },
              {
                label: 'Agent 协同执行',
                value: personalData.kpis.agentRunningCount,
                sub: `协同率 ${personalData.kpis.agentCollabRate}%`,
                tone: 'text-blue-700',
              },
              {
                label: '待我审批验收',
                value: personalData.kpis.pendingApprovalCount,
                sub: `实测按期率 ${personalData.kpis.onTimeRate === null ? '暂无样本' : `${personalData.kpis.onTimeRate}%`}`,
                tone: 'text-emerald-700',
              },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-[13px] font-medium text-slate-600">{k.label}</div>
                <div className={`text-2xl font-bold tabular-nums tracking-tight mt-1.5 ${k.tone}`}>{k.value}</div>
                <div className="text-[13px] tabular-nums text-slate-500 mt-1">{k.sub}</div>
              </div>
            ))}
          </div>

          {/* Personal Visualizations: Trend + Value Share */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7">
              <CompletionTrendChart
                data={personalData.completionTrend || []}
                title="个人任务完成与活跃趋势"
                subtitle={personalData.periodFilter?.label || '按周分段实时统计'}
              />
            </div>
            <div className="xl:col-span-5">
              <ValueShareDonutChart
                title="个人业务价值投入占比"
                subtitle="按任务所属业务价值类别分布"
                items={(() => {
                  const total = personalData.valueLedger.reduce((acc, r) => acc + r.totalCount, 0);
                  return personalData.valueLedger.map((r) => ({
                    category: r.category,
                    total: r.totalCount,
                    done: r.completedCount,
                    sharePercent: total > 0 ? Math.round((r.totalCount / total) * 100) : 0,
                  }));
                })()}
              />
            </div>
          </div>

          <FormulaAuditPanel formulas={personalData.formulas} />

          {/* AI Personal Work Summary & Real DB Value Ledger */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  AI 个人工作总结与价值台账 · {personalData.user.name}（{personalData.user.title} ·{' '}
                  {personalData.user.departmentName}）
                </h2>
                <p className="text-[13px] text-slate-600 mt-0.5 tabular-nums">
                  严格基于当前筛选口径下的 {personalData.kpis.totalScopedCount} 条关联工作事项实时统计与提炼
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyWeeklyReport('personal')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制周报</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadWeeklyReport('personal')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 .md</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'personal-summary'}
                  onClick={() => void generatePersonalSummaryWithAI(currentUserId, includeDemo)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>{busyAction === 'personal-summary' ? 'AI 汇总中...' : '生成 AI 个人工作总结'}</span>
                </button>
              </div>
            </div>

            {personalData.valueLedger.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px] text-left border-t border-slate-200">
                  <thead className="text-slate-600 border-b border-slate-200 bg-slate-50/70">
                    <tr>
                      <th className="py-2.5 px-2 font-semibold">业务价值维度</th>
                      <th className="py-2.5 px-2 text-right font-semibold">任务总数</th>
                      <th className="py-2.5 px-2 text-right font-semibold">已完成任务</th>
                      <th className="py-2.5 px-2 text-right font-semibold">投入工作点数</th>
                      <th className="py-2.5 px-2 text-right font-semibold">实测按期交付率</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 tabular-nums">
                    {personalData.valueLedger.map((row) => (
                      <tr key={row.category} className="hover:bg-slate-50/60">
                        <td className="py-2.5 px-2 font-medium text-slate-900">{row.category}</td>
                        <td className="py-2.5 px-2 text-right text-slate-700">{row.totalCount}</td>
                        <td className="py-2.5 px-2 text-right text-slate-700">{row.completedCount}</td>
                        <td className="py-2.5 px-2 text-right text-slate-700">{row.effortPoints} pt</td>
                        <td className="py-2.5 px-2 text-right font-medium text-emerald-700">
                          {row.onTimeRate === null ? '暂无已验收项' : `${row.onTimeRate}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {personalReport ? (
              <div className="space-y-3 pt-2 border-t border-slate-200/80">
                <div className="bg-blue-50/60 rounded-md p-4 text-sm text-slate-800 leading-relaxed">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[13px] text-blue-800 tabular-nums">
                    <span>
                      生成时间：{personalReport.generatedAt} · 口径：{personalReport.periodLabel}
                    </span>
                    <span>模型：{personalReport.llmModel}</span>
                  </div>
                  {personalReport.summaryText}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
                  <div className="bg-slate-50/80 rounded-md p-3.5">
                    <div className="font-semibold text-emerald-800 mb-1.5">核心交付亮点</div>
                    <ul className="space-y-1 text-slate-700 list-disc pl-4">
                      {personalReport.highlights.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="bg-slate-50/80 rounded-md p-3.5">
                    <div className="font-semibold text-amber-800 mb-1.5">当前阻塞与风险</div>
                    <ul className="space-y-1 text-slate-700 list-disc pl-4">
                      {personalReport.risksAndBlockers.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="bg-slate-50/80 rounded-md p-3.5">
                    <div className="font-semibold text-blue-800 mb-1.5">下阶段重点建议</div>
                    <ul className="space-y-1 text-slate-700 list-disc pl-4">
                      {personalReport.nextPriorities.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-[13px] text-slate-600 bg-slate-50/90 rounded-md px-4 py-3">
                点击右上角「生成 AI 个人工作总结」，系统将基于当前口径下 {personalData.kpis.totalScopedCount} 项个人工作事项调用服务端大模型输出可追溯价值总结。
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900 tabular-nums">
                  我的待办工作事项 ({personalData.kpis.activeCount})
                </span>
                <button
                  type="button"
                  onClick={() => navigate('workitems', { filterOwnerId: currentUserId })}
                  className="text-[13px] font-medium text-blue-700 hover:underline inline-flex items-center gap-1"
                >
                  全部任务 <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              {personalData.activeItems.length === 0 ? (
                <div className="px-4 py-8 text-center text-[13px] text-slate-500">
                  当前口径下暂无本人待办工作事项
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70">
                  {personalData.activeItems.slice(0, 8).map((wi) => (
                    <button
                      key={wi.id}
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: wi.id })}
                      className="w-full text-left px-4 py-3 hover:bg-slate-50 flex items-center justify-between gap-3 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm">
                          <span className="tabular-nums text-[13px] text-slate-500 shrink-0">{wi.id}</span>
                          <PriorityBadge priority={wi.priority} />
                          <span className="font-medium text-slate-900 truncate">{wi.title}</span>
                        </div>
                        <div className="text-[13px] tabular-nums text-slate-500 mt-1">
                          {wi.startDate} ~ {wi.dueDate} · 价值：{wi.businessValueCategory} · 来源：
                          {wi.dataOrigin === 'seed_demo' ? '演示种子' : '真实业务'}
                        </div>
                      </div>
                      <StatusBadge status={wi.status} />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="xl:col-span-5 space-y-4">
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3.5 border-b border-slate-200 text-sm font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                  <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>等待我审批与验收 ({personalData.pendingApprovals.length})</span>
                </div>
                {personalData.pendingApprovals.length === 0 ? (
                  <div className="px-4 py-6 text-[13px] text-slate-500">当前无待审批事项</div>
                ) : (
                  <div className="divide-y divide-slate-200/70">
                    {personalData.pendingApprovals.map((ap) => (
                      <div key={ap.id} className="px-4 py-3 text-[13px] flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 line-clamp-1">{ap.title}</span>
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              ap.targetType === 'discovery'
                                ? 'discovery'
                                : ap.targetType === 'agent_plan'
                                  ? 'agents'
                                  : 'workitems',
                              ap.targetType === 'work_acceptance'
                                ? { workItemId: ap.targetId }
                                : ap.targetType === 'discovery'
                                  ? { discoveryId: ap.targetId }
                                  : ap.targetType === 'agent_plan'
                                    ? { executionId: ap.targetId }
                                    : undefined
                            )
                          }
                          className="text-blue-700 font-medium hover:underline shrink-0"
                        >
                          去处理
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>近期已完成交付 ({personalData.recentCompleted.length})</span>
                </div>
                {personalData.recentCompleted.length === 0 ? (
                  <div className="text-[13px] text-slate-500">当前口径下暂无已完成交付记录</div>
                ) : (
                  <div className="divide-y divide-slate-200/60">
                    {personalData.recentCompleted.slice(0, 5).map((wi) => (
                      <div key={wi.id} className="py-2 text-[13px] flex items-center justify-between text-slate-700 gap-2">
                        <span className="truncate">{wi.title}</span>
                        <span className="tabular-nums text-slate-500 shrink-0">
                          {wi.completedAt || wi.dueDate}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 2. DEPARTMENT MANAGEMENT DASHBOARD ================= */}
      {tab === 'department' && canViewDept && deptData && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Building2 className="w-4 h-4 text-slate-600" />
              <span className="text-[13px] font-semibold text-slate-800">授权观察部门：</span>
              {deptData.availableDepartments.length > 1 ? (
                <select
                  value={deptData.department.id}
                  onChange={(e) => setSelectedDeptId(e.target.value)}
                  className="text-[13px] border border-slate-300 rounded-md px-2.5 py-1.5 bg-white font-medium text-slate-900"
                >
                  {deptData.availableDepartments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.code})
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-[13px] font-semibold text-slate-900">
                  {deptData.department.name} ({deptData.department.code})
                </span>
              )}
              <span className="text-[13px] text-blue-700 font-medium">
                · {SCOPE_LABELS[deptData.dataScope]}
              </span>
            </div>
            <span className="text-[13px] text-slate-600">{deptData.department.description}</span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[
              { label: '部门有效任务', value: deptData.stats.total },
              {
                label: '任务完成率',
                value: deptData.stats.total === 0 ? '暂无样本' : `${deptData.stats.completionRate}%`,
              },
              { label: '活跃延期率', value: `${deptData.stats.overdueRate}%` },
              { label: '阻塞任务数', value: deptData.stats.blocked },
              { label: 'Agent 协同数', value: deptData.stats.agentCount },
              {
                label: '部门效能指数',
                value: deptData.stats.efficiencyIndex === null ? '暂无样本' : deptData.stats.efficiencyIndex,
              },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-[13px] font-medium text-slate-600">{k.label}</div>
                <div className="text-2xl font-bold tabular-nums tracking-tight text-slate-900 mt-1.5">{k.value}</div>
              </div>
            ))}
          </div>

          {/* Department Visualizations: Trend + Team Load Bar Chart */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-6">
              <CompletionTrendChart
                data={deptData.completionTrend || []}
                title={`${deptData.department.name} · 任务完成趋势`}
                subtitle={deptData.periodFilter?.label || '按时间分段统计'}
              />
            </div>
            <div className="xl:col-span-6">
              <TeamLoadBarChart
                members={deptData.memberWorkloads}
                title="部门成员负荷对比图（点击下钻任务）"
                onSelectUser={(uid) => navigate('workitems', { filterOwnerId: uid })}
              />
            </div>
          </div>

          {/* Department AI Operational Summary & Markdown Weekly Export */}
          {(() => {
            const deptReportKey = `dept:${deptData.department.id}`;
            const deptReport = scopeReports[deptReportKey];
            const isLoadingReport = scopeReportLoading === deptReportKey;
            return (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      部门 AI 运营复盘与周报导出 · {deptData.department.name}
                    </h3>
                    <p className="text-[13px] text-slate-600 mt-0.5">
                      支持一键复制/下载结构化 Markdown 周报，或调用大模型生成部门级执行复盘（未配置 LLM 密钥时严格返回 503，绝不伪造）
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyWeeklyReport('department')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>复制周报</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadWeeklyReport('department')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出 .md</span>
                    </button>
                    <button
                      type="button"
                      disabled={isLoadingReport}
                      onClick={() => void generateScopeReport('department', deptData.department.id)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>{isLoadingReport ? 'AI 复盘生成中...' : '生成部门 AI 总结'}</span>
                    </button>
                  </div>
                </div>
                {scopeReportError && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5 text-[13px] text-amber-900">
                    {scopeReportError}（仍可使用上方「复制周报 / 导出 .md」导出真实数据库周报）
                  </div>
                )}
                {deptReport && (
                  <div className="space-y-3 pt-2 border-t border-slate-200/80">
                    <div className="bg-blue-50/60 rounded-md p-4 text-sm text-slate-800 leading-relaxed">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[12px] text-blue-800 tabular-nums">
                        <span>生成时间：{deptReport.generatedAt} · 口径：{deptReport.periodLabel}</span>
                        <span>模型：{deptReport.llmModel}</span>
                      </div>
                      {deptReport.summaryText}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-emerald-800 mb-1.5">核心交付亮点</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {deptReport.highlights.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-amber-800 mb-1.5">负载与风险瓶颈</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {deptReport.risksAndBlockers.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-blue-800 mb-1.5">下阶段调度建议</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {deptReport.nextPriorities.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <FormulaAuditPanel formulas={deptData.formulas} />

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
              <h3 className="text-base font-semibold text-slate-900">部门成员实时负载与交付分布</h3>
              <div className="space-y-3.5">
                {deptData.memberWorkloads.map((m) => (
                  <div key={m.userId} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <span className="font-medium text-slate-900">
                        {m.name} · <span className="text-slate-600 font-normal">{m.title}</span>
                      </span>
                      <span
                        className={`tabular-nums ${
                          m.loadPercent >= 100 ? 'text-red-700 font-semibold' : 'text-slate-600'
                        }`}
                      >
                        {m.activePoints}/{m.weeklyCapacityPoints} pt ({m.loadPercent}%) · 按期率{' '}
                        {m.onTimeRate === null ? '暂无' : `${m.onTimeRate}%`}
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${m.loadPercent >= 100 ? 'bg-red-600' : m.loadPercent >= 80 ? 'bg-amber-500' : 'bg-blue-700'}`}
                        style={{ width: `${Math.min(100, m.loadPercent)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="space-y-2.5">
                <h3 className="text-base font-semibold text-slate-900 tabular-nums">
                  部门阻塞与延期任务 ({deptData.blockedOrOverdueItems.length})
                </h3>
                {deptData.blockedOrOverdueItems.length === 0 ? (
                  <div className="text-[13px] text-slate-500">当前口径下本部门无阻塞或延期任务</div>
                ) : (
                  <div className="divide-y divide-slate-200/70">
                    {deptData.blockedOrOverdueItems.map((wi) => (
                      <button
                        key={wi.id}
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: wi.id })}
                        className="w-full text-left py-2.5 hover:bg-slate-50 flex items-center justify-between gap-2 text-[13px] transition-colors"
                      >
                        <span className="font-medium text-slate-900 truncate tabular-nums">
                          {wi.id} · {wi.title}
                        </span>
                        <StatusBadge status={wi.status} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="pt-3 border-t border-slate-200/80">
                <div className="text-sm font-semibold text-slate-800 mb-2 tabular-nums">
                  部门关联项目进度 ({deptData.projectProgress.length})
                </div>
                {deptData.projectProgress.length === 0 ? (
                  <div className="text-[13px] text-slate-500">当前口径下暂无部门项目</div>
                ) : (
                  <div className="divide-y divide-slate-200/60">
                    {deptData.projectProgress.map((p) => (
                      <div key={p.id} className="flex items-center justify-between text-[13px] py-2 gap-2">
                        <button
                          type="button"
                          onClick={() => navigate('projects', { projectId: p.id })}
                          className="text-blue-700 font-medium hover:underline truncate"
                        >
                          {p.code} {p.name}
                        </button>
                        <span className="tabular-nums text-slate-600 shrink-0">
                          {p.progress.completed}/{p.progress.total} ({p.progress.percent}%)
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 3. ENTERPRISE STRATEGIC DASHBOARD ================= */}
      {tab === 'strategic' && canViewEnterprise && strategicData && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: '全企业活跃工作', value: strategicData.kpis.activeWorkCount },
              {
                label: '全企业完成率',
                value:
                  strategicData.kpis.completionRate === null ? '暂无样本' : `${strategicData.kpis.completionRate}%`,
              },
              { label: '已延期高风险项', value: strategicData.kpis.overdueCount },
              { label: '战略偏离/受阻任务', value: strategicData.kpis.deviationTaskCount },
              { label: '活跃风控预警', value: strategicData.kpis.activeRiskCount },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-[13px] font-medium text-slate-600">{k.label}</div>
                <div className="text-2xl font-bold tabular-nums tracking-tight text-slate-900 mt-1.5">{k.value}</div>
              </div>
            ))}
          </div>

          {/* Strategic Visualizations: Enterprise Trend + Value Share Donut */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7">
              <CompletionTrendChart
                data={strategicData.completionTrend || []}
                title="全企业任务推进与风险趋势"
                subtitle={strategicData.periodFilter?.label || '按周期实时汇总'}
              />
            </div>
            <div className="xl:col-span-5">
              <ValueShareDonutChart
                items={strategicData.valueBreakdown || []}
                title="全企业业务价值结构分布"
                subtitle="按战略价值维度统计占比与完成数"
              />
            </div>
          </div>

          {/* Enterprise AI Strategic Summary & Weekly Export */}
          {(() => {
            const entReport = scopeReports.enterprise;
            const isLoadingEnt = scopeReportLoading === 'enterprise';
            return (
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      企业战略 AI 经营复盘与高管周报导出 · {strategicData.organization.name}
                    </h3>
                    <p className="text-[13px] text-slate-600 mt-0.5">
                      基于全企业真实数据库指标生成结构化周报，支持高管一键触发大模型战略复盘
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyWeeklyReport('strategic')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>复制周报</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadWeeklyReport('strategic')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出 .md</span>
                    </button>
                    <button
                      type="button"
                      disabled={isLoadingEnt}
                      onClick={() => void generateScopeReport('enterprise')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>{isLoadingEnt ? 'AI 复盘生成中...' : '生成企业 AI 战略总结'}</span>
                    </button>
                  </div>
                </div>
                {scopeReportError && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5 text-[13px] text-amber-900">
                    {scopeReportError}（仍可使用上方「复制周报 / 导出 .md」导出真实数据库周报）
                  </div>
                )}
                {entReport && (
                  <div className="space-y-3 pt-2 border-t border-slate-200/80">
                    <div className="bg-blue-50/60 rounded-md p-4 text-sm text-slate-800 leading-relaxed">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[12px] text-blue-800 tabular-nums">
                        <span>生成时间：{entReport.generatedAt} · 口径：{entReport.periodLabel}</span>
                        <span>模型：{entReport.llmModel}</span>
                      </div>
                      {entReport.summaryText}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-emerald-800 mb-1.5">战略落地亮点</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {entReport.highlights.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-amber-800 mb-1.5">偏离与核心风险</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {entReport.risksAndBlockers.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                      <div className="bg-slate-50/80 rounded-md p-3.5">
                        <div className="font-semibold text-blue-800 mb-1.5">跨部门资源调度建议</div>
                        <ul className="space-y-1 text-slate-700 list-disc pl-4">
                          {entReport.nextPriorities.map((h, i) => <li key={i}>{h}</li>)}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <FormulaAuditPanel formulas={strategicData.formulas} />

          {/* Strategic Goals Progress */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
            <h3 className="text-base font-semibold text-slate-900">企业年度/季度战略目标落地追踪</h3>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {strategicData.strategicGoals.map((goal) => (
                <div key={goal.id} className="bg-slate-50/90 rounded-md p-4 space-y-2">
                  <div className="text-[13px] font-semibold tabular-nums text-blue-700">{goal.quarter}</div>
                  <div className="text-sm font-semibold text-slate-900">{goal.title}</div>
                  <div className="text-[13px] text-slate-600">目标指标：{goal.targetMetric}</div>
                  <div className="pt-1">
                    <div className="flex justify-between text-[13px] tabular-nums mb-1.5 text-slate-700">
                      <span>
                        支撑项目 {goal.projectCount} 个 / 任务 {goal.completedCount}/{goal.taskCount} 项
                      </span>
                      <span className="font-bold text-slate-900">{goal.progressPercent}%</span>
                    </div>
                    <div className="h-2 bg-slate-200/80 rounded-full overflow-hidden">
                      <div className="h-full bg-blue-700" style={{ width: `${goal.progressPercent}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Strategic Deviation Tasks */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2 tabular-nums">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>战略偏离与高优受阻任务识别 ({strategicData.deviationTasks.length})</span>
              </h3>
              <span className="text-[13px] text-slate-600">
                判定规则：未关联战略项目的进行中任务 ∪ 阻塞/延期的 P0/P1 核心任务
              </span>
            </div>
            {strategicData.deviationTasks.length === 0 ? (
              <div className="text-[13px] text-slate-500 py-3">当前口径下未检出战略偏离或高优受阻任务</div>
            ) : (
              <div className="divide-y divide-slate-200/70">
                {strategicData.deviationTasks.map((w) => (
                  <div key={w.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="tabular-nums text-slate-500">{w.id}</span>
                      <PriorityBadge priority={w.priority} />
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: w.id })}
                        className="font-medium text-slate-900 hover:text-blue-700 truncate"
                      >
                        {w.title}
                      </button>
                      <span className="text-slate-500">({w.departmentName})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-red-700 font-medium">{w.reason}</span>
                      <StatusBadge status={w.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Cross-department collaboration */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-base font-semibold text-slate-900 mb-3 tabular-nums">
              跨部门协同项目全景 ({strategicData.crossDeptCollab.length})
            </h3>
            {strategicData.crossDeptCollab.length === 0 ? (
              <div className="text-[13px] text-slate-500">当前口径下暂无项目记录</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {strategicData.crossDeptCollab.map((row) => (
                  <div key={row.project.id} className="bg-slate-50/90 rounded-md p-3.5 text-[13px] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => navigate('projects', { projectId: row.project.id })}
                        className="font-semibold text-slate-900 hover:text-blue-700 text-left"
                      >
                        {row.project.code} · {row.project.name}
                      </button>
                      <span className="font-bold text-blue-700 tabular-nums shrink-0">{row.progress.percent}%</span>
                    </div>
                    <div className="text-slate-600">
                      协同部门（{row.deptCount}）：
                      {row.involvedDepartments.length > 0 ? row.involvedDepartments.join(' / ') : '暂无关联任务'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= 4. ORGANIZATIONAL VALUE DIAGNOSTICS DASHBOARD ================= */}
      {tab === 'diagnostics' && diagData && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg px-4 py-3 text-[13px]">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-900">诊断数据权限范围：</span>
              <span className="text-blue-700 font-medium">
                {SCOPE_LABELS[diagData.dataScope]}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-4 tabular-nums text-slate-700">
              <span>有效任务 {diagData.summary.totalWorkItems}</span>
              <span>
                完成率 {diagData.summary.completionRate === null ? '暂无样本' : `${diagData.summary.completionRate}%`}
              </span>
              <span>
                Agent 成功率{' '}
                {diagData.summary.agentSuccessRate === null ? '暂无样本' : `${diagData.summary.agentSuccessRate}%`}
              </span>
              <span>活跃风险 {diagData.summary.activeRiskCount}</span>
            </div>
          </div>

          {/* Diagnostics Visualizations: Trend + Risk Root Cause Bar */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7">
              <CompletionTrendChart
                data={diagData.completionTrend || []}
                title="授权范围任务交付与逾期趋势"
                subtitle={diagData.periodFilter?.label || '按周期实时汇总'}
              />
            </div>
            <div className="xl:col-span-5">
              <RootCauseBarChart
                issues={diagData.frequentIssues}
                title="阻塞与风控根因分布（活跃 / 累计）"
              />
            </div>
          </div>

          <FormulaAuditPanel formulas={diagData.formulas} />

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Personal Value Contribution Ranking (RBAC-scoped) */}
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-base font-semibold text-slate-900 mb-3">
                个人价值贡献排行（{SCOPE_LABELS[diagData.dataScope]} · 点击下钻成员任务）
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px] text-left">
                  <thead className="text-slate-600 border-b border-slate-200 bg-slate-50/70">
                    <tr>
                      <th className="py-2.5 px-2 font-semibold">排名</th>
                      <th className="py-2.5 px-2 font-semibold">成员 / 部门</th>
                      <th className="py-2.5 px-2 text-right font-semibold">完成点数</th>
                      <th className="py-2.5 px-2 text-right font-semibold">实测按期率</th>
                      <th className="py-2.5 px-2 text-right font-semibold">Agent 协同</th>
                      <th className="py-2.5 px-2 text-right font-semibold">价值贡献指数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {diagData.personalRanking.slice(0, 8).map((row, idx) => (
                      <tr
                        key={row.userId}
                        onClick={() => navigate('workitems', { filterOwnerId: row.userId })}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-2.5 px-2 tabular-nums text-slate-500">#{idx + 1}</td>
                        <td className="py-2.5 px-2">
                          <span className="font-semibold text-slate-900">{row.userName}</span>
                          <span className="text-slate-600 ml-1.5">{row.departmentName}</span>
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-slate-700">{row.completedPoints} pt</td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-emerald-700 font-medium">
                          {row.onTimeRate === null ? '暂无样本' : `${row.onTimeRate}%`}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-blue-700">
                          {row.agentCollabRate}%
                        </td>
                        <td className="py-2.5 px-2 text-right font-bold tabular-nums text-blue-700">
                          {row.valueContributionScore}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Department Efficiency Ranking (RBAC-scoped) */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
              <h3 className="text-base font-semibold text-slate-900">部门综合效能排行</h3>
              {diagData.departmentRanking.length === 0 ? (
                <div className="text-[13px] text-slate-500 py-4">
                  当前角色仅授权查看本人个人诊断数据，不包含部门综合排行。
                </div>
              ) : (
                <div className="space-y-3.5">
                  {diagData.departmentRanking.map((row, idx) => (
                    <button
                      key={row.departmentId}
                      type="button"
                      onClick={() => navigate('workitems', { filterDeptId: row.departmentId })}
                      className="w-full text-left space-y-1.5 hover:opacity-85 transition-opacity"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                        <span className="font-semibold text-slate-900 tabular-nums">
                          #{idx + 1} {row.departmentName}
                        </span>
                        <span className="tabular-nums text-slate-600">
                          完成 {row.total === 0 ? '暂无' : `${row.completionRate}%`} · 延期 {row.overdueRate}% ·{' '}
                          <strong className="text-blue-700">
                            效能 {row.efficiencyIndex === null ? '暂无样本' : row.efficiencyIndex}
                          </strong>
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-700" style={{ width: `${row.efficiencyIndex ?? 0}%` }} />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Frequent Issues Distribution */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-base font-semibold text-slate-900">高频问题与风险分布</h3>
              {diagData.frequentIssues.length === 0 ? (
                <div className="text-[13px] text-slate-500">当前口径下暂无风险告警分布记录</div>
              ) : (
                <div className="divide-y divide-slate-200/70">
                  {diagData.frequentIssues.map((item) => (
                    <div
                      key={item.type}
                      className="flex items-center justify-between text-[13px] py-2.5"
                    >
                      <span className="font-medium text-slate-900">{item.type}</span>
                      <span className="tabular-nums text-slate-600">
                        累计 {item.total} 起 · <span className="text-red-700 font-semibold">活跃 {item.active}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Organizational Collaboration Bottlenecks */}
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2 tabular-nums">
                <Bot className="w-4 h-4 text-red-600 shrink-0" />
                <span>协作阻塞瓶颈 ({diagData.blockingBottlenecks.length})</span>
              </h3>
              {diagData.blockingBottlenecks.length === 0 ? (
                <div className="text-[13px] text-slate-500">当前口径下暂无未释放的前置阻塞依赖</div>
              ) : (
                <div className="divide-y divide-slate-200/70">
                  {diagData.blockingBottlenecks.map((b) => (
                    <div key={b.dependencyId} className="py-3 text-[13px] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 tabular-nums">
                          阻塞源 {b.blockerId} ({b.blockerStatus} · {b.blockerDept}) → 受阻任务 {b.blockedId} (
                          {b.blockedStatus} · {b.blockedDept})
                        </span>
                        <button
                          type="button"
                          onClick={() => navigate('workitems', { workItemId: b.blockerId })}
                          className="text-blue-700 font-medium hover:underline shrink-0"
                        >
                          定位阻塞源
                        </button>
                      </div>
                      <div className="text-slate-600">
                        {b.blockerTitle} → {b.blockedTitle}
                      </div>
                      {b.note && <div className="text-amber-700">瓶颈说明：{b.note}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
