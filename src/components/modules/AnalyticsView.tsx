import {
  ArrowUpRight,
  BarChart3,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ApiRequestError, apiRequest, isSessionUnauthorizedError, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { DashboardDataProvenance, MetricFormulaTransparency } from '../../types/domain';
import { buildExportWatermarkPreamble, downloadCsvFile, downloadJsonFile } from '../../utils/exportData';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import {
  CompletionTrendChart,
  RootCauseBarChart,
  TeamLoadBarChart,
  TrendBucketItem,
  ValueShareDonutChart,
} from '../shared/AnalyticsCharts';
import {
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  HelpTip,
  KpiStrip,
  NoticeBar,
  SectionHeader,
  selectCls,
  TabStrip,
} from '../shared/ui';

type ScopeTab = 'personal' | 'department' | 'enterprise';
type AnalyticsPeriod = 'all' | 'week' | 'month' | 'quarter' | 'custom';

interface DeviationTaskItem {
  id: string;
  title: string;
  priority: string;
  status: string;
  dueDate: string;
  departmentId: string;
  departmentName?: string;
  reason: string;
}

interface BlockingBottleneckItem {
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
}

interface DiagPayload {
  dataProvenance: DashboardDataProvenance;
  completionTrend?: TrendBucketItem[];
  frequentIssues?: Array<{ type: string; total: number; active: number }>;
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
  deviationTasks?: DeviationTaskItem[];
  blockingBottlenecks?: BlockingBottleneckItem[];
  valueBreakdown: Array<{ category: string; total: number; done: number; sharePercent: number }>;
}

interface StratPayload {
  dataProvenance: DashboardDataProvenance;
  completionTrend?: TrendBucketItem[];
  kpis: {
    totalValidItems: number;
    completedCount: number;
    strategicCoverageRate: number | null;
    onTimeAcceptanceRate: number | null;
    overdueCount: number;
    deviationTaskCount?: number;
    evidenceCount: number;
  };
  strategicGoals: Array<{
    id: string;
    title: string;
    targetMetric: string;
    progressPercent?: number;
    projects: Array<{ id: string; code: string; name: string; percent: number }>;
  }>;
  deviationTasks?: DeviationTaskItem[];
  formulas?: MetricFormulaTransparency[];
  valueBreakdown: Array<{ category: string; total: number; done: number; sharePercent: number }>;
}

interface UnifiedAiSummary {
  scope: ScopeTab;
  targetName: string;
  generatedAt: string;
  periodLabel: string;
  summaryText: string;
  highlights: string[];
  risksAndBlockers: string[];
  nextPriorities: string[];
  llmModel: string;
}

const SCOPE_LABELS: Record<ScopeTab, string> = {
  personal: '个人工作复盘',
  department: '部门经营复盘',
  enterprise: '企业战略复盘',
};

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m} 分 ${String(s).padStart(2, '0')} 秒` : `${s} 秒`;
}

export function AnalyticsView() {
  const {
    permissions,
    currentUserId,
    users,
    departments,
    dashboardIncludeDemo,
    setDashboardIncludeDemo,
    showToast,
    navigate,
  } = useAppStore(
    useShallow((s) => ({
      permissions: s.permissions,
      currentUserId: s.currentUserId,
      users: s.users,
      departments: s.departments,
      dashboardIncludeDemo: s.dashboardIncludeDemo,
      setDashboardIncludeDemo: s.setDashboardIncludeDemo,
      showToast: s.showToast,
      navigate: s.navigate,
    }))
  );
  const canViewDept = permissions.includes('analytics:department');
  const canViewEnt = permissions.includes('analytics:enterprise');

  const initialQs = `includeDemo=${dashboardIncludeDemo}&period=all`;
  const [scope, setScope] = useState<ScopeTab>(canViewDept ? 'department' : 'personal');
  const [period, setPeriod] = useState<AnalyticsPeriod>('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [selectedReportDeptId, setSelectedReportDeptId] = useState('');

  const [diag, setDiag] = useState<DiagPayload | null>(() =>
    peekApiCache<DiagPayload>(`/dashboards/diagnostics?${initialQs}`)
  );
  const [strat, setStrat] = useState<StratPayload | null>(() =>
    canViewEnt ? peekApiCache<StratPayload>(`/dashboards/strategic?${initialQs}`) : null
  );
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [aiBusy, setAiBusy] = useState(false);
  const [aiElapsedSec, setAiElapsedSec] = useState(0);
  const [aiReports, setAiReports] = useState<Partial<Record<ScopeTab, UnifiedAiSummary>>>({});
  const [formulasOpen, setFormulasOpen] = useState(false);

  const currentUser = useMemo(() => users.find((u) => u.id === currentUserId) || null, [users, currentUserId]);
  const deptNameMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  useEffect(() => {
    if (!aiBusy) {
      setAiElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setAiElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [aiBusy]);

  useEffect(() => {
    if (!selectedReportDeptId && diag?.departmentRanking?.length) {
      const ownDept = currentUser?.departmentId;
      const preferred = diag.departmentRanking.find((d) => d.departmentId === ownDept) || diag.departmentRanking[0];
      if (preferred) setSelectedReportDeptId(preferred.departmentId);
    }
  }, [diag, currentUser, selectedReportDeptId]);

  const loadAnalytics = useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      if (period === 'custom' && (!customStart || !customEnd)) return;
      const qs = [
        `includeDemo=${dashboardIncludeDemo}`,
        `period=${period}`,
        ...(period === 'custom' ? [`startDate=${customStart}`, `endDate=${customEnd}`] : []),
      ].join('&');

      if (!opts?.force) {
        const cachedDiag = peekApiCache<DiagPayload>(`/dashboards/diagnostics?${qs}`);
        const cachedStrat = canViewEnt ? peekApiCache<StratPayload>(`/dashboards/strategic?${qs}`) : null;
        if (cachedDiag && (!canViewEnt || cachedStrat)) {
          setDiag(cachedDiag);
          setStrat(cachedStrat);
          setLoading(false);
          return;
        }
      }

      if (!opts?.silent) setLoading(true);
      try {
        const reqOpts = opts?.force ? { skipCache: true } : undefined;
        const [nextDiag, nextStrat] = await Promise.all([
          apiRequest<DiagPayload>(`/dashboards/diagnostics?${qs}`, reqOpts),
          canViewEnt
            ? apiRequest<StratPayload>(`/dashboards/strategic?${qs}`, reqOpts)
            : Promise.resolve<StratPayload | null>(null),
        ]);
        setDiag(nextDiag);
        setStrat(nextStrat);
        if (opts?.force) {
          showToast('已重新拉取最新实时经营数据', 'success');
        }
      } catch (err) {
        if (!opts?.silent && !isSessionUnauthorizedError(err)) {
          const msg = err instanceof ApiRequestError || err instanceof Error ? err.message : '分析数据加载失败';
          setNotice({ type: 'error', text: msg });
        }
      } finally {
        if (!opts?.silent) setLoading(false);
      }
    },
    [dashboardIncludeDemo, period, customStart, customEnd, canViewEnt, showToast]
  );

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics, currentUserId]);

  useRefreshOnModuleReactivated(() => {
    void loadAnalytics({ silent: true });
  });

  const handleGenerateAiSummary = async () => {
    if (period === 'custom' && (!customStart || !customEnd)) {
      setNotice({ type: 'error', text: '请先选择自定义统计周期的开始与结束日期' });
      return;
    }
    setAiBusy(true);
    setNotice(null);
    try {
      if (scope === 'personal') {
        const res = await apiRequest<{
          generatedAt: string;
          periodLabel: string;
          summaryText: string;
          highlights: string[];
          risksAndBlockers: string[];
          nextPriorities: string[];
          llmModel: string;
        }>('/analytics/personal-summary', {
          method: 'POST',
          body: { userId: currentUserId, includeDemo: dashboardIncludeDemo },
        });
        setAiReports((prev) => ({
          ...prev,
          personal: {
            scope: 'personal',
            targetName: currentUser?.name || '当前成员',
            generatedAt: res.generatedAt,
            periodLabel: res.periodLabel,
            summaryText: res.summaryText,
            highlights: res.highlights || [],
            risksAndBlockers: res.risksAndBlockers || [],
            nextPriorities: res.nextPriorities || [],
            llmModel: res.llmModel,
          },
        }));
      } else {
        const res = await apiRequest<{
          targetName: string;
          generatedAt: string;
          periodLabel: string;
          summaryText: string;
          highlights: string[];
          risksAndBlockers: string[];
          nextPriorities: string[];
          llmModel: string;
        }>('/analytics/scope-report', {
          method: 'POST',
          body: {
            scope,
            ...(scope === 'department' && selectedReportDeptId ? { departmentId: selectedReportDeptId } : {}),
            includeDemo: dashboardIncludeDemo,
            period,
            ...(period === 'custom' ? { startDate: customStart, endDate: customEnd } : {}),
          },
        });
        setAiReports((prev) => ({
          ...prev,
          [scope]: {
            scope,
            targetName: res.targetName,
            generatedAt: res.generatedAt,
            periodLabel: res.periodLabel,
            summaryText: res.summaryText,
            highlights: res.highlights || [],
            risksAndBlockers: res.risksAndBlockers || [],
            nextPriorities: res.nextPriorities || [],
            llmModel: res.llmModel,
          },
        }));
      }
      setNotice({ type: 'success', text: `已生成「${SCOPE_LABELS[scope]}」AI 总结报告` });
    } catch (err) {
      if (!isSessionUnauthorizedError(err)) {
        const msg = err instanceof ApiRequestError || err instanceof Error ? err.message : 'AI 复盘总结生成失败';
        setNotice({ type: 'error', text: msg });
      }
    } finally {
      setAiBusy(false);
    }
  };

  const exportAiSummaryMarkdown = (report: UnifiedAiSummary) => {
    const md = [
      `# ${SCOPE_LABELS[report.scope]} · ${report.targetName}`,
      '',
      `- 统计周期：${report.periodLabel}`,
      `- 生成时间：${report.generatedAt.slice(0, 16)}`,
      `- 研判模型：${report.llmModel}`,
      '',
      '## 总体复盘结论',
      report.summaryText,
      '',
      '## 核心成果与亮点',
      ...(report.highlights.length > 0 ? report.highlights.map((x, i) => `${i + 1}. ${x}`) : ['暂无']),
      '',
      '## 风险与阻塞卡点',
      ...(report.risksAndBlockers.length > 0 ? report.risksAndBlockers.map((x, i) => `${i + 1}. ${x}`) : ['暂无']),
      '',
      '## 下阶段行动重点',
      ...(report.nextPriorities.length > 0 ? report.nextPriorities.map((x, i) => `${i + 1}. ${x}`) : ['暂无']),
      '',
    ].join('\n');
    const stamp = new Date().toISOString().slice(0, 10);
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: `haflow-${report.scope}-summary-${stamp}.md`,
    });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const exportCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const preamble = buildExportWatermarkPreamble({
      actorName: currentUser?.name,
      actorEmail: currentUser?.email,
      classification: scope === 'enterprise' ? '企业战略机密' : '内部经营受控',
      scopeLabel: `分析视角=${scope}`,
    });
    if (scope === 'personal' && diag) {
      downloadCsvFile(
        `haflow-personal-${stamp}.csv`,
        ['成员', '部门', '负载率%', '已完成', '总数'],
        diag.personalRanking.map((r) => [r.userName, r.departmentName, r.loadPercent, r.completedCount, r.totalCount]),
        preamble
      );
    } else if (scope === 'department' && diag) {
      downloadCsvFile(
        `haflow-dept-${stamp}.csv`,
        ['部门', '任务总数', '完成率%', '延期率%', '效能指数'],
        diag.departmentRanking.map((d) => [
          d.departmentName,
          d.total,
          d.completionRate,
          d.overdueRate,
          d.efficiencyIndex ?? '-',
        ]),
        preamble
      );
    } else if (scope === 'enterprise' && strat) {
      downloadCsvFile(
        `haflow-enterprise-${stamp}.csv`,
        ['类别', '总数', '完成', '占比%'],
        strat.valueBreakdown.map((v) => [v.category, v.total, v.done, v.sharePercent]),
        preamble
      );
    }
    showToast('已导出带防泄密水印的分析报表 CSV', 'success');
  };

  const tabs: Array<{ id: ScopeTab; label: string }> = [
    { id: 'personal', label: '个人负载' },
    ...(canViewDept ? [{ id: 'department' as const, label: '部门效能' }] : []),
    ...(canViewEnt ? [{ id: 'enterprise' as const, label: '企业战略' }] : []),
  ];

  const activeAiReport = aiReports[scope] || null;
  const activeFormulas = useMemo(() => {
    if (scope === 'enterprise' && strat?.formulas?.length) return strat.formulas;
    return diag?.formulas || [];
  }, [scope, strat, diag]);

  const activeDeviationTasks = useMemo(() => {
    if (scope === 'enterprise' && strat?.deviationTasks) return strat.deviationTasks;
    return diag?.deviationTasks || [];
  }, [scope, strat, diag]);

  const activeBlockingBottlenecks = diag?.blockingBottlenecks || [];
  const provenanceDisclaimer =
    (scope === 'enterprise' ? strat?.dataProvenance?.disclaimer : diag?.dataProvenance?.disclaimer) || '';

  return (
    <div className="space-y-5">
      <SectionHeader
        title="经营复盘与报表"
        subtitle="基于真实台账实时计算个人负载、部门交付效能与战略目标对齐率，支持 AI 一键复盘总结"
        icon={<BarChart3 className="w-5 h-5 text-[#21569E]" />}
        actions={
          <>
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value as AnalyticsPeriod)}
              aria-label="统计周期"
              className={selectCls}
            >
              <option value="all">全部周期</option>
              <option value="week">近 7 天</option>
              <option value="month">近 30 天</option>
              <option value="quarter">本季度</option>
              <option value="custom">自定义</option>
            </select>
            {period === 'custom' && (
              <>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  aria-label="开始日期"
                  className={selectCls}
                />
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  aria-label="结束日期"
                  className={selectCls}
                />
              </>
            )}
            <label className="flex items-center gap-1.5 text-xs text-[#465B78] px-2 cursor-pointer whitespace-nowrap">
              <input
                type="checkbox"
                checked={dashboardIncludeDemo}
                onChange={(e) => setDashboardIncludeDemo(e.target.checked)}
              />
              <span>含演示样本</span>
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAnalytics({ force: true })}
              aria-label="强制刷新实时统计"
              className={btnSecondary}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
            <button type="button" onClick={exportCsv} className={btnSecondary}>
              <Download className="w-4 h-4" />
              <span>CSV</span>
              <HelpTip term="CSV" />
            </button>
            <button
              type="button"
              onClick={() => {
                downloadJsonFile(
                  'haflow-analytics.json',
                  { diag, strat, aiReport: activeAiReport },
                  {
                    actorName: currentUser?.name,
                    actorEmail: currentUser?.email,
                    classification: scope === 'enterprise' ? '企业战略机密' : '内部经营受控',
                    scopeLabel: `分析视角=${scope}`,
                  }
                );
              }}
              className={btnSecondary}
            >
              <span>JSON</span>
              <HelpTip term="JSON" />
            </button>
          </>
        }
      />

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabStrip tabs={tabs} active={scope} onChange={setScope} />

        <div className="flex flex-wrap items-center gap-2">
          {scope === 'department' && diag && diag.departmentRanking.length > 1 && (
            <select
              value={selectedReportDeptId}
              onChange={(e) => setSelectedReportDeptId(e.target.value)}
              aria-label="选择复盘部门"
              className={selectCls}
            >
              {diag.departmentRanking.map((d) => (
                <option key={d.departmentId} value={d.departmentId}>
                  复盘部门：{d.departmentName}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={aiBusy || loading}
            onClick={() => void handleGenerateAiSummary()}
            className={btnPrimary}
          >
            {aiBusy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>AI 复盘生成中...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>AI 生成{SCOPE_LABELS[scope]}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {aiBusy && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[#EEF4FB] border border-[#C6DAEF] text-[13px] text-[#0D306F]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Loader2 className="w-4 h-4 animate-spin text-[#21569E] shrink-0" />
            <span>
              正在依据当前实时指标与台账明细调用大模型生成「{SCOPE_LABELS[scope]}」，请稍候…
            </span>
          </div>
          <span className="font-mono text-xs tabular-nums font-semibold text-[#21569E] shrink-0">
            已耗时 {formatElapsed(aiElapsedSec)}
          </span>
        </div>
      )}

      {activeAiReport && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#E8EFF8]">
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold text-[#0D306F]">
                {SCOPE_LABELS[activeAiReport.scope]} · {activeAiReport.targetName}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#697D9B] tabular-nums">
                <span>{activeAiReport.periodLabel}</span>
                <span aria-hidden="true">·</span>
                <span>生成于 {activeAiReport.generatedAt.slice(0, 16)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[11px]">{activeAiReport.llmModel}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => exportAiSummaryMarkdown(activeAiReport)}
                className={btnSecondary}
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出周报 MD</span>
              </button>
              <button
                type="button"
                aria-label="收起 AI 复盘摘要"
                onClick={() =>
                  setAiReports((prev) => {
                    const next = { ...prev };
                    delete next[scope];
                    return next;
                  })
                }
                className="p-1.5 text-[#697D9B] hover:text-[#0F2544] rounded-lg hover:bg-[#F4F7FB] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <p className="text-[13px] leading-relaxed text-[#0F2544] bg-[#F4F7FB] border border-[#DCE5F2] rounded-lg p-3.5 whitespace-pre-line">
            {activeAiReport.summaryText}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-emerald-700">核心成果与亮点</div>
              {activeAiReport.highlights.length === 0 ? (
                <div className="text-xs text-[#697D9B]">暂无记录</div>
              ) : (
                <ul className="space-y-1.5 text-[13px] text-[#0F2544] list-disc pl-4">
                  {activeAiReport.highlights.map((item, idx) => (
                    <li key={idx} className="leading-snug">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="space-y-2">
              <div className="text-xs font-semibold text-red-700">风险与阻塞卡点</div>
              {activeAiReport.risksAndBlockers.length === 0 ? (
                <div className="text-xs text-[#697D9B]">当前未发现明显阻塞</div>
              ) : (
                <ul className="space-y-1.5 text-[13px] text-[#0F2544] list-disc pl-4">
                  {activeAiReport.risksAndBlockers.map((item, idx) => (
                    <li key={idx} className="leading-snug">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#21569E]">下阶段行动重点</div>
              {activeAiReport.nextPriorities.length === 0 ? (
                <div className="text-xs text-[#697D9B]">暂无建议</div>
              ) : (
                <ul className="space-y-1.5 text-[13px] text-[#0F2544] list-disc pl-4">
                  {activeAiReport.nextPriorities.map((item, idx) => (
                    <li key={idx} className="leading-snug">
                      {item}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Card>
      )}

      {loading && !diag && (
        <Card className="p-6 text-center text-sm text-[#697D9B] flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#21569E]" />
          <span>正在聚合实时统计...</span>
        </Card>
      )}

      {diag && (
        <>
          <KpiStrip
            items={[
              { label: '有效任务', value: diag.summary.totalWorkItems },
              {
                label: '完成率',
                value: diag.summary.completionRate !== null ? `${diag.summary.completionRate}%` : '暂无',
                tone: 'text-emerald-700',
              },
              {
                label: '按期验收率',
                value: diag.summary.onTimeAcceptanceRate !== null ? `${diag.summary.onTimeAcceptanceRate}%` : '暂无',
                tone: 'text-[#21569E]',
              },
              {
                label: '逾期 / 活跃风险',
                value: `${diag.summary.overdueCount} / ${diag.summary.activeRiskCount}`,
                tone: 'text-red-700',
              },
            ]}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4">
              <CompletionTrendChart data={diag.completionTrend || []} />
            </Card>
            <Card className="p-4">
              <ValueShareDonutChart
                items={(scope === 'enterprise' ? strat?.valueBreakdown : diag.valueBreakdown) || []}
              />
            </Card>
          </div>

          {scope === 'personal' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card className="p-4">
                <TeamLoadBarChart
                  members={diag.personalRanking.map((r) => ({
                    userId: r.userId,
                    name: r.userName,
                    title: r.title,
                    loadPercent: r.loadPercent,
                    activePoints: r.activePoints,
                    weeklyCapacityPoints: r.weeklyCapacityPoints,
                  }))}
                />
              </Card>
              <Card className="overflow-hidden">
                <div className="px-4 py-3 border-b border-[#DCE5F2] text-sm font-semibold text-[#0D306F]">
                  成员负载明细
                </div>
                <div className="divide-y divide-[#E8EFF8]">
                  {diag.personalRanking.map((r) => (
                    <div
                      key={r.userId}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-[13px]"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-medium text-[#0F2544]">{r.userName}</span>{' '}
                        <span className="text-xs text-[#697D9B]">· {r.departmentName}</span>
                      </div>
                      <div className="text-xs text-[#465B78] tabular-nums shrink-0">
                        负载 {r.loadPercent}% · 完成 {r.completedCount}/{r.totalCount}
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}

          {scope === 'department' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <Card className="p-4">
                <RootCauseBarChart issues={diag.frequentIssues || []} />
              </Card>
              <Card className="overflow-hidden">
                <div className="px-4 py-3 border-b border-[#DCE5F2] text-sm font-semibold text-[#0D306F]">
                  部门效能排行
                </div>
                <div className="divide-y divide-[#E8EFF8]">
                  {diag.departmentRanking.map((d) => (
                    <div
                      key={d.departmentId}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-[13px]"
                    >
                      <span className="font-medium text-[#0F2544] truncate">{d.departmentName}</span>
                      <span className="text-xs text-[#465B78] tabular-nums shrink-0">
                        完成 {d.completionRate}% · 延期 {d.overdueRate}% · 指数 {d.efficiencyIndex ?? '-'}
                      </span>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          )}

          {scope === 'enterprise' && strat && (
            <Card className="p-4 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-sm font-semibold text-[#0D306F]">
                  战略目标项目覆盖（覆盖率{' '}
                  <span className="tabular-nums">{strat.kpis.strategicCoverageRate ?? 0}%</span>）
                </div>
                <span className="text-xs text-[#697D9B] tabular-nums">
                  有效任务 {strat.kpis.totalValidItems} · 已完成 {strat.kpis.completedCount}
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {strat.strategicGoals.map((g) => (
                  <div key={g.id} className="border border-[#DCE5F2] rounded-lg p-3.5 space-y-1.5">
                    <div className="text-sm font-semibold text-[#0F2544]">{g.title}</div>
                    <div className="text-xs text-[#697D9B]">目标：{g.targetMetric}</div>
                    {g.projects.map((p) => (
                      <div key={p.id} className="flex justify-between text-xs text-[#465B78]">
                        <span className="truncate">{p.name}</span>
                        <span className="tabular-nums font-medium text-[#0F2544] shrink-0">
                          {p.percent}%
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </Card>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="overflow-hidden">
              <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#0D306F]">
                  战略偏离与高优受阻任务（<span className="tabular-nums">{activeDeviationTasks.length}</span>）
                </span>
                <span className="text-xs text-[#697D9B]">未关联战略或高优延期/阻塞</span>
              </div>
              {activeDeviationTasks.length === 0 ? (
                <div className="p-4">
                  <EmptyBox title="当前无战略偏离或受阻任务" desc="所有进行中核心任务均按节奏推进。" />
                </div>
              ) : (
                <div className="divide-y divide-[#E8EFF8] max-h-[340px] overflow-y-auto">
                  {activeDeviationTasks.map((t) => (
                    <div
                      key={t.id}
                      className="px-4 py-3 flex items-start justify-between gap-3 hover:bg-[#F4F7FB] transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-[13px] font-medium text-[#0F2544] truncate">{t.title}</div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#697D9B] tabular-nums">
                          <span className={t.priority === 'P0' ? 'text-red-700 font-semibold' : 'text-[#465B78] font-medium'}>
                            {t.priority}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{t.status}</span>
                          <span aria-hidden="true">·</span>
                          <span>{t.departmentName || deptNameMap.get(t.departmentId) || t.departmentId}</span>
                          {t.dueDate && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>截止 {t.dueDate}</span>
                            </>
                          )}
                        </div>
                        <div className="text-xs text-amber-700">{t.reason}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: t.id })}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#21569E] hover:text-[#174A8D] hover:underline whitespace-nowrap shrink-0 cursor-pointer pt-0.5"
                      >
                        <span>查看任务</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="overflow-hidden">
              <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#0D306F]">
                  依赖阻塞链路（<span className="tabular-nums">{activeBlockingBottlenecks.length}</span>）
                </span>
                <span className="text-xs text-[#697D9B]">前置未完成导致下游卡点</span>
              </div>
              {activeBlockingBottlenecks.length === 0 ? (
                <div className="p-4">
                  <EmptyBox title="当前无依赖阻塞链路" desc="跨部门与项目内任务依赖流转正常。" />
                </div>
              ) : (
                <div className="divide-y divide-[#E8EFF8] max-h-[340px] overflow-y-auto">
                  {activeBlockingBottlenecks.map((b) => (
                    <div
                      key={b.dependencyId}
                      className="px-4 py-3 flex items-start justify-between gap-3 hover:bg-[#F4F7FB] transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-[13px] font-medium text-[#0F2544]">
                          {b.blockerTitle} <span className="text-[#697D9B]">→</span> {b.blockedTitle}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#697D9B]">
                          <span>
                            {b.blockerDept} → {b.blockedDept}
                          </span>
                          {b.crossDepartment && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 font-medium">跨部门阻塞</span>
                            </>
                          )}
                        </div>
                        <div className="text-xs text-[#465B78]">{b.note}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: b.blockerId })}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#21569E] hover:text-[#174A8D] hover:underline whitespace-nowrap shrink-0 cursor-pointer pt-0.5"
                      >
                        <span>排查前置</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {activeFormulas.length > 0 && (
            <Card className="p-4 space-y-3">
              <button
                type="button"
                onClick={() => setFormulasOpen((v) => !v)}
                aria-expanded={formulasOpen}
                className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
              >
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                  {formulasOpen ? (
                    <ChevronDown className="w-4 h-4 text-[#465B78]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[#465B78]" />
                  )}
                  <BookOpen className="w-4 h-4 text-[#21569E]" />
                  <span>
                    指标口径与计算公式说明（<span className="tabular-nums">{activeFormulas.length}</span> 项）
                  </span>
                </div>
                <span className="text-xs text-[#697D9B] group-hover:text-[#21569E] transition-colors">
                  {formulasOpen ? '收起公式说明' : '展开核验每项指标的数据来源与公式'}
                </span>
              </button>

              {formulasOpen && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  {activeFormulas.map((f) => (
                    <div key={f.id} className="border border-[#DCE5F2] rounded-lg p-3.5 space-y-1.5 bg-[#F4F7FB]">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[#0F2544]">{f.name}</span>
                        <span className="text-xs font-semibold text-[#21569E] tabular-nums shrink-0">
                          {f.currentValue}
                        </span>
                      </div>
                      <div className="text-xs text-[#0F2544] font-mono leading-relaxed">{f.formula}</div>
                      <div className="text-xs text-[#465B78]">样本代入：{f.inputsSummary}</div>
                      <div className="text-xs text-[#697D9B]">
                        数据表：{f.sourceTable}
                        {f.caveat ? ` · ${f.caveat}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}

          {provenanceDisclaimer && (
            <div className="text-xs text-[#697D9B] px-1">数据口径说明：{provenanceDisclaimer}</div>
          )}
        </>
      )}
    </div>
  );
}
