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
  FileUp,
  Gauge,
  Info,
  Lock,
  PackagePlus,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Target,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest, isSessionUnauthorizedError } from '../../services/apiClient';
import { DemoPackId, useAppStore } from '../../store/useAppStore';
import {
  Approval,
  DashboardDataProvenance,
  Department,
  MetricFormulaTransparency,
  Project,
  WorkItem,
} from '../../types/domain';
import {
  CompletionTrendChart,
  RootCauseBarChart,
  TeamLoadBarChart,
  TrendBucketItem,
  ValueShareDonutChart,
} from '../shared/AnalyticsCharts';
import { PriorityBadge, SourceBadge, StatusBadge } from '../shared/StatusLabels';
import { getTodayStr, isOverdue } from '../../utils/metrics';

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

interface SolarGenerationPoint {
  month: string;
  expectedMwh: number;
  actualOrForecastMwh: number;
  prPercent: number;
}

interface SolarMilestoneItem {
  id: string;
  stage: string;
  plannedPct: number;
  actualPct: number;
  statusLabel: '已完成' | '推进中' | '待验收' | '阻塞预警' | '计划中';
  dueNote: string;
  linkedWorkItemId?: string;
}

interface SolarProjectInsightConfig {
  shortTitle: string;
  capacityLabel: string;
  annualOutputLabel: string;
  targetMetricLabel: string;
  targetPr: number;
  generationChartTitle: string;
  generationChartSubtitle: string;
  milestoneChartTitle: string;
  milestoneChartSubtitle: string;
  insightSummary: string;
  generationSeries: SolarGenerationPoint[];
  milestones: SolarMilestoneItem[];
}

const SOLAR_PROJECT_INSIGHTS: Record<string, SolarProjectInsightConfig> = {
  'PRJ-PACK-01': {
    shortTitle: '宁夏 100MW 集中式并网',
    capacityLabel: '100 MW 集中式',
    annualOutputLabel: '16,820 万 kWh / 年',
    targetMetricLabel: '目标 PR 84.0%',
    targetPr: 84.0,
    generationChartTitle: '宁夏 100MW 预期月度发电量与 PR 能效曲线',
    generationChartSubtitle: '结合西北辐照资源与 110kV 升压站并网窗口，跟踪预期发电量（万 kWh）与系统综合 PR（%）',
    milestoneChartTitle: '并网工程关键里程碑进度（联动实时任务状态）',
    milestoneChartSubtitle: '计划进度 vs 当前进度，实时映射 SQLite 任务闭环状态',
    insightSummary:
      '110kV 升压站倒送电与 480 点 SCADA 联调已提前 1 天闭环；当前关键路径聚焦 AGC/AVC 涉网试验备案，全容量并网后首年预计贡献绿电 1.68 亿 kWh。',
    generationSeries: [
      { month: '1月', expectedMwh: 960, actualOrForecastMwh: 985, prPercent: 85.1 },
      { month: '2月', expectedMwh: 1080, actualOrForecastMwh: 1105, prPercent: 84.8 },
      { month: '3月', expectedMwh: 1420, actualOrForecastMwh: 1455, prPercent: 84.6 },
      { month: '4月', expectedMwh: 1640, actualOrForecastMwh: 1660, prPercent: 84.3 },
      { month: '5月', expectedMwh: 1860, actualOrForecastMwh: 1890, prPercent: 83.9 },
      { month: '6月', expectedMwh: 1920, actualOrForecastMwh: 1935, prPercent: 83.4 },
      { month: '7月', expectedMwh: 1890, actualOrForecastMwh: 1910, prPercent: 83.2 },
      { month: '8月', expectedMwh: 1740, actualOrForecastMwh: 1765, prPercent: 83.6 },
      { month: '9月', expectedMwh: 1460, actualOrForecastMwh: 1480, prPercent: 84.2 },
      { month: '10月', expectedMwh: 1210, actualOrForecastMwh: 1235, prPercent: 84.7 },
      { month: '11月', expectedMwh: 920, actualOrForecastMwh: 940, prPercent: 85.0 },
      { month: '12月', expectedMwh: 820, actualOrForecastMwh: 840, prPercent: 85.3 },
    ],
    milestones: [
      { id: 'ms-nx-1', stage: '土地与接入批复', plannedPct: 100, actualPct: 100, statusLabel: '已完成', dueNote: '已获国网批复' },
      { id: 'ms-nx-2', stage: 'N型组件与支架安装', plannedPct: 100, actualPct: 100, statusLabel: '已完成', dueNote: '100MW 全部吊装完毕' },
      {
        id: 'ms-nx-3',
        stage: '升压站倒送电&SCADA',
        plannedPct: 100,
        actualPct: 100,
        statusLabel: '已完成',
        dueNote: '联动任务 WI-PACK-01',
        linkedWorkItemId: 'WI-PACK-01',
      },
      { id: 'ms-nx-4', stage: 'AGC/AVC涉网备案', plannedPct: 85, actualPct: 72, statusLabel: '推进中', dueNote: '调度测试排期中' },
      { id: 'ms-nx-5', stage: '全容量并网移交', plannedPct: 50, actualPct: 40, statusLabel: '计划中', dueNote: '预计本月底投运' },
    ],
  },
  'PRJ-PACK-02': {
    shortTitle: 'N 型组件采购与 EPC 对账',
    capacityLabel: '42 MW N 型集采',
    annualOutputLabel: '5,040 万 kWh 等效装机',
    targetMetricLabel: '对账自动化 78.5%',
    targetPr: 83.0,
    generationChartTitle: 'N 型 TOPCon 集采装机等效发电与 PR 增益趋势',
    generationChartSubtitle: '对比 N 型 580W+ 双面组件与常规组件月度等效发电（万 kWh）及实测系统 PR（%）',
    milestoneChartTitle: '组件集采与 EPC 业财对账里程碑（联动实时任务状态）',
    milestoneChartSubtitle: '覆盖 SAP 集采订单、EL 隐裂抽检、用友 EPC 核销与无追索融资提款',
    insightSummary:
      '42MW N 型组件价差与 6 家 EPC 承包商 11 月结算差异（¥186.4 万）已平账待总裁终审；SAP-用友自动对账闭环上线后预计缩短核销周期 45%。',
    generationSeries: [
      { month: '1月', expectedMwh: 295, actualOrForecastMwh: 308, prPercent: 83.5 },
      { month: '2月', expectedMwh: 330, actualOrForecastMwh: 344, prPercent: 83.4 },
      { month: '3月', expectedMwh: 430, actualOrForecastMwh: 448, prPercent: 83.8 },
      { month: '4月', expectedMwh: 490, actualOrForecastMwh: 512, prPercent: 83.6 },
      { month: '5月', expectedMwh: 550, actualOrForecastMwh: 576, prPercent: 83.2 },
      { month: '6月', expectedMwh: 540, actualOrForecastMwh: 562, prPercent: 82.9 },
      { month: '7月', expectedMwh: 565, actualOrForecastMwh: 590, prPercent: 82.8 },
      { month: '8月', expectedMwh: 535, actualOrForecastMwh: 558, prPercent: 83.1 },
      { month: '9月', expectedMwh: 445, actualOrForecastMwh: 465, prPercent: 83.5 },
      { month: '10月', expectedMwh: 375, actualOrForecastMwh: 392, prPercent: 83.7 },
      { month: '11月', expectedMwh: 290, actualOrForecastMwh: 304, prPercent: 83.9 },
      { month: '12月', expectedMwh: 260, actualOrForecastMwh: 274, prPercent: 84.0 },
    ],
    milestones: [
      { id: 'ms-epc-1', stage: 'N型组件框架集采', plannedPct: 100, actualPct: 100, statusLabel: '已完成', dueNote: '580W+ 锁价协议生效' },
      { id: 'ms-epc-2', stage: '批次到货与EL抽检', plannedPct: 100, actualPct: 92, statusLabel: '推进中', dueNote: '末批 EL 隐裂复检中' },
      {
        id: 'ms-epc-3',
        stage: 'SAP-用友自动对账',
        plannedPct: 80,
        actualPct: 68,
        statusLabel: '推进中',
        dueNote: '联动任务 WI-PACK-02',
        linkedWorkItemId: 'WI-PACK-02',
      },
      {
        id: 'ms-epc-4',
        stage: '6家EPC结算终审',
        plannedPct: 95,
        actualPct: 90,
        statusLabel: '待验收',
        dueNote: '联动任务 WI-PACK-03',
        linkedWorkItemId: 'WI-PACK-03',
      },
      { id: 'ms-epc-5', stage: '无追索融资提款', plannedPct: 55, actualPct: 45, statusLabel: '计划中', dueNote: '待终审报告签发' },
    ],
  },
  'PRJ-PACK-03': {
    shortTitle: '华东工商业屋顶集群运维',
    capacityLabel: '800 MW+ 屋顶集群',
    annualOutputLabel: '82,400 万 kWh / 年',
    targetMetricLabel: '集群红线 PR ≥ 82.5%',
    targetPr: 82.5,
    generationChartTitle: '华东工商业屋顶集群预期 vs 实测发电量与 PR 趋势',
    generationChartSubtitle: '苏浙沪皖 800MW+ 在运彩钢瓦 / TPO 屋顶集群月度发电表现（万 kWh）与综合 PR（%）',
    milestoneChartTitle: '集群运维与 PR 能效保卫里程碑（联动实时任务状态）',
    milestoneChartSubtitle: '实时暴露 3 号屋顶组串阻塞点与年度 PPA 电费回款闭环进度',
    insightSummary:
      '华东 800MW+ 集群全年 PR 均值 82.9%（达标）；当前 3 号彩钢瓦屋顶 4 路组串 PR 下跌 9.4% 且 PDA 弱网回传阻塞（WI-PACK-04），已触发 P0 级升级督办。',
    generationSeries: [
      { month: '1月', expectedMwh: 4650, actualOrForecastMwh: 4720, prPercent: 83.6 },
      { month: '2月', expectedMwh: 5180, actualOrForecastMwh: 5240, prPercent: 83.4 },
      { month: '3月', expectedMwh: 6820, actualOrForecastMwh: 6910, prPercent: 83.2 },
      { month: '4月', expectedMwh: 7850, actualOrForecastMwh: 7940, prPercent: 83.0 },
      { month: '5月', expectedMwh: 8620, actualOrForecastMwh: 8740, prPercent: 82.8 },
      { month: '6月', expectedMwh: 7480, actualOrForecastMwh: 7310, prPercent: 81.9 },
      { month: '7月', expectedMwh: 9240, actualOrForecastMwh: 9380, prPercent: 82.7 },
      { month: '8月', expectedMwh: 8960, actualOrForecastMwh: 9090, prPercent: 82.9 },
      { month: '9月', expectedMwh: 7320, actualOrForecastMwh: 7410, prPercent: 83.1 },
      { month: '10月', expectedMwh: 6180, actualOrForecastMwh: 6250, prPercent: 83.3 },
      { month: '11月', expectedMwh: 5120, actualOrForecastMwh: 4940, prPercent: 81.8 },
      { month: '12月', expectedMwh: 4980, actualOrForecastMwh: 5060, prPercent: 83.4 },
    ],
    milestones: [
      { id: 'ms-ec-1', stage: '800MW SCADA全接入', plannedPct: 100, actualPct: 100, statusLabel: '已完成', dueNote: '苏浙沪皖电站全覆盖' },
      {
        id: 'ms-ec-2',
        stage: 'Q4 PR与人效基线发布',
        plannedPct: 100,
        actualPct: 100,
        statusLabel: '已完成',
        dueNote: '联动任务 WI-PACK-05',
        linkedWorkItemId: 'WI-PACK-05',
      },
      {
        id: 'ms-ec-3',
        stage: '3号屋顶组串&PDA消缺',
        plannedPct: 95,
        actualPct: 42,
        statusLabel: '阻塞预警',
        dueNote: '联动任务 WI-PACK-04',
        linkedWorkItemId: 'WI-PACK-04',
      },
      { id: 'ms-ec-4', stage: '彩钢瓦防水夹具排查', plannedPct: 70, actualPct: 55, statusLabel: '推进中', dueNote: '已由 AI 发现聚簇风险' },
      { id: 'ms-ec-5', stage: 'PPA电费回款≥98%', plannedPct: 90, actualPct: 88, statusLabel: '推进中', dueNote: '月结对账零误差' },
    ],
  },
};

function mapWorkItemStatusToMilestone(
  status: WorkItem['status'],
  fallbackPct: number,
  fallbackStatus: SolarMilestoneItem['statusLabel']
): { actualPct: number; statusLabel: SolarMilestoneItem['statusLabel'] } {
  switch (status) {
    case '已完成':
      return { actualPct: 100, statusLabel: '已完成' };
    case '待验收':
      return { actualPct: 90, statusLabel: '待验收' };
    case '进行中':
      return { actualPct: Math.max(60, Math.min(82, fallbackPct)), statusLabel: '推进中' };
    case '阻塞':
      return { actualPct: Math.min(45, fallbackPct), statusLabel: '阻塞预警' };
    case '待开始':
    case '待确认':
      return { actualPct: 20, statusLabel: '计划中' };
    default:
      return { actualPct: fallbackPct, statusLabel: fallbackStatus };
  }
}

function milestoneBarColor(statusLabel: SolarMilestoneItem['statusLabel']): string {
  switch (statusLabel) {
    case '已完成':
      return '#059669';
    case '待验收':
      return '#D97706';
    case '阻塞预警':
      return '#DC2626';
    case '推进中':
      return '#1D4ED8';
    default:
      return '#64748B';
  }
}

type SolarLifecycleStage = '已投产' | '在建' | '规划中';

interface SolarGanttMilestoneNode {
  id: string;
  title: string;
  window: string;
  owner: string;
  plannedPct: number;
  actualPct: number;
  status: SolarMilestoneItem['statusLabel'];
  deliverable: string;
  linkedWorkItemId?: string;
}

interface SolarGanttSeedItem {
  id: string;
  projectId?: string;
  code: string;
  label: string;
  fullName: string;
  stage: SolarLifecycleStage;
  capacityMw: number;
  annualOutputLabel: string;
  investmentLabel: string;
  gridVoltage: string;
  ownerName: string;
  startMonth: number; // 0 = Jan 1, 11 = Dec 1
  endMonth: number; // 1..12
  baseProgressPct: number;
  keyMilestone: string;
  nextGateDate: string;
  riskNote: string;
  region: string;
  milestones: SolarGanttMilestoneNode[];
}

interface SolarGanttChartRow extends SolarGanttSeedItem {
  actualPct: number;
  offsetMonths: number;
  completedMonths: number;
  remainingMonths: number;
  scheduleLabel: string;
  liveTaskNote: string;
  liveMilestones: SolarGanttMilestoneNode[];
}

const SOLAR_STAGE_META: Record<
  SolarLifecycleStage,
  { solid: string; track: string; textClass: string; desc: string }
> = {
  已投产: {
    solid: '#059669',
    track: '#A7F3D0',
    textClass: 'text-emerald-700',
    desc: '并网发电与 PR 能效稳态运维',
  },
  在建: {
    solid: '#2563EB',
    track: '#BFDBFE',
    textClass: 'text-blue-700',
    desc: 'EPC 吊装、倒送电与涉网验收',
  },
  规划中: {
    solid: '#D97706',
    track: '#FDE68A',
    textClass: 'text-amber-700',
    desc: '屋顶荷载复核、立项与接入批复',
  },
};

const SOLAR_GANTT_PORTFOLIO: SolarGanttSeedItem[] = [
  {
    id: 'gantt-op-1',
    projectId: 'PRJ-PACK-03',
    code: 'PRJ-PV-EC',
    label: '华东屋顶集群运维 (800MW)',
    fullName: '华东工商业分布式屋顶集群运维（苏浙沪皖）',
    stage: '已投产',
    capacityMw: 800,
    annualOutputLabel: '8.24 亿 kWh / 年',
    investmentLabel: '在运资产 ¥29.6 亿',
    gridVoltage: '10kV / 35kV 自发自用',
    ownerName: '陈墨',
    startMonth: 0,
    endMonth: 12,
    baseProgressPct: 86,
    keyMilestone: 'SCADA 全接入与 PR ≥ 82.5% 保卫闭环',
    nextGateDate: '持续在运 · Q4 消缺闭环',
    riskNote: '3 号彩钢瓦屋顶 4 路组串 PR 下跌 9.4% 且 PDA 弱网回传受阻，已升级 P0 督办。',
    region: '苏浙沪皖',
    milestones: [
      {
        id: 'gm-ec-1',
        title: '800MW SCADA 全量点表接入',
        window: '1月至3月',
        owner: '陈墨',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '苏浙沪皖 168 座屋顶逆变器实时遥测全接入',
      },
      {
        id: 'gm-ec-2',
        title: 'Q4 集群 PR 能效与人效基线发布',
        window: '7月至10月',
        owner: '何思敏',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '季度 PR 82.9% 达标复盘与运维工单 SLA 基线',
        linkedWorkItemId: 'WI-PACK-05',
      },
      {
        id: 'gm-ec-3',
        title: '3 号屋顶组串衰减与 PDA 弱网消缺',
        window: '10月至11月',
        owner: '陈墨',
        plannedPct: 95,
        actualPct: 42,
        status: '阻塞预警',
        deliverable: '4 路组串热斑排查与离线巡检队列补传验证',
        linkedWorkItemId: 'WI-PACK-04',
      },
      {
        id: 'gm-ec-4',
        title: '年度 PPA 电费抄表核销与回款 ≥98%',
        window: '11月至12月',
        owner: '沈明哲',
        plannedPct: 90,
        actualPct: 88,
        status: '推进中',
        deliverable: '月结峰谷平分时电费自动核销与零误差对账',
      },
    ],
  },
  {
    id: 'gantt-op-2',
    code: 'PRJ-PV-SZ01',
    label: '苏州工业园一期 (18.5MW)',
    fullName: '苏州工业园高端制造屋顶一期光伏电站',
    stage: '已投产',
    capacityMw: 18.5,
    annualOutputLabel: '1,960 万 kWh / 年',
    investmentLabel: '已决算 ¥6,480 万',
    gridVoltage: '10kV 园区专变并网',
    ownerName: '林致远',
    startMonth: 0,
    endMonth: 7,
    baseProgressPct: 100,
    keyMilestone: '全容量并网与首年 PPA 电费自动结算',
    nextGateDate: '已于 7 月全容量投产',
    riskNote: '投产 4 个月综合 PR 达 84.4%，高于可行性测算 1.4 个百分点，运行稳健。',
    region: '江苏苏州',
    milestones: [
      {
        id: 'gm-sz-1',
        title: '屋顶荷载加固与支架安装完工',
        window: '1月至3月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '12 万㎡ 彩钢瓦无穿透夹具验收合格报告',
      },
      {
        id: 'gm-sz-2',
        title: 'N 型双面组件吊装与直流汇流测试',
        window: '3月至5月',
        owner: '陈墨',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '组串绝缘与 IV 曲线全检零隐裂签收',
      },
      {
        id: 'gm-sz-3',
        title: '10kV 并网柜倒送电与质监验收',
        window: '5月至6月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '国网苏州供电公司并网验收意见书',
      },
      {
        id: 'gm-sz-4',
        title: '首期 PPA 电费结算与资产移交',
        window: '6月至7月',
        owner: '沈明哲',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '首月 198 万 kWh 绿电消纳回款入账',
      },
    ],
  },
  {
    id: 'gantt-build-1',
    projectId: 'PRJ-PACK-01',
    code: 'PRJ-PV-NX100',
    label: '宁夏 100MW 集中式并网',
    fullName: '宁夏 100MW 集中式光伏电站并网工程',
    stage: '在建',
    capacityMw: 100,
    annualOutputLabel: '1.68 亿 kWh / 年',
    investmentLabel: '概算 ¥3.42 亿',
    gridVoltage: '110kV 升压站接入',
    ownerName: '林致远',
    startMonth: 2,
    endMonth: 11.5,
    baseProgressPct: 82,
    keyMilestone: '110kV 倒送电完成 → AGC/AVC 涉网试验备案',
    nextGateDate: '12 月全容量并网移交',
    riskNote: '110kV 升压站倒送电已提前 1 天闭环，关键路径聚焦 AGC/AVC 调度测试窗口。',
    region: '宁夏中卫',
    milestones: [
      {
        id: 'gm-nx-1',
        title: '土地合规审批与 110kV 接入批复',
        window: '3月至5月',
        owner: '沈明哲',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '国网宁夏电力接入系统评审正式批复',
      },
      {
        id: 'gm-nx-2',
        title: '100MW N 型组件与跟踪支架安装',
        window: '5月至9月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '32 个方阵机械完工与 EL 抽检归档',
      },
      {
        id: 'gm-nx-3',
        title: '110kV 升压站倒送电与 480 点 SCADA 联调',
        window: '9月至11月',
        owner: '陈墨',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '倒送电一次成功与调度主站四遥对点确认',
        linkedWorkItemId: 'WI-PACK-01',
      },
      {
        id: 'gm-nx-4',
        title: 'AGC/AVC 涉网试验备案与全容量并网',
        window: '11月至12月',
        owner: '林致远',
        plannedPct: 85,
        actualPct: 72,
        status: '推进中',
        deliverable: '西北能监局并网试验报告与 240 小时试运行',
      },
    ],
  },
  {
    id: 'gantt-build-2',
    projectId: 'PRJ-PACK-02',
    code: 'PRJ-PV-EPC42',
    label: 'N型组件集采与EPC (42MW)',
    fullName: '42MW N 型 TOPCon 组件集采与 EPC 业财对账专项',
    stage: '在建',
    capacityMw: 42,
    annualOutputLabel: '5,040 万 kWh / 年',
    investmentLabel: '合同总额 ¥1.38 亿',
    gridVoltage: '10kV / 35kV 分布式集群',
    ownerName: '何思敏',
    startMonth: 3,
    endMonth: 11.8,
    baseProgressPct: 79,
    keyMilestone: 'EL 隐裂抽检 → SAP-用友自动核销与结算终审',
    nextGateDate: '12 月无追索融资提款',
    riskNote: '6 家 EPC 承包商 ¥186.4 万结算价差已平账待终审，需防止跨年融资提款延误。',
    region: '华东多园区',
    milestones: [
      {
        id: 'gm-epc-1',
        title: 'N 型 580W+ 组件年度框架集采锁价',
        window: '4月至6月',
        owner: '沈明哲',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: '42MW 组件框架协议签署与锁价基准落地',
      },
      {
        id: 'gm-epc-2',
        title: '批次到货质检与 EL 隐裂抽检',
        window: '6月至9月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 92,
        status: '推进中',
        deliverable: '前 5 批合格入库，末批 4MW 抽检复核中',
      },
      {
        id: 'gm-epc-3',
        title: 'SAP 集采订单与用友 EPC 自动对账闭环',
        window: '9月至11月',
        owner: '陈墨',
        plannedPct: 80,
        actualPct: 68,
        status: '推进中',
        deliverable: '跨系统业财自动勾稽规则上线与凭证核销',
        linkedWorkItemId: 'WI-PACK-02',
      },
      {
        id: 'gm-epc-4',
        title: '6 家 EPC 承包商结算终审与融资提款',
        window: '11月至12月',
        owner: '何思敏',
        plannedPct: 95,
        actualPct: 90,
        status: '待验收',
        deliverable: '¥186.4 万差异平账报告提交总裁终审放款',
        linkedWorkItemId: 'WI-PACK-03',
      },
    ],
  },
  {
    id: 'gantt-build-3',
    code: 'PRJ-PV-NB26',
    label: '宁波石化BIPV屋顶 (26MW)',
    fullName: '宁波石化园区彩钢瓦 BIPV 工商业分布式电站',
    stage: '在建',
    capacityMw: 26,
    annualOutputLabel: '2,730 万 kWh / 年',
    investmentLabel: '概算 ¥9,360 万',
    gridVoltage: '35kV 园区变电站并网',
    ownerName: '林致远',
    startMonth: 5,
    endMonth: 12,
    baseProgressPct: 62,
    keyMilestone: '屋顶夹具加固与组串逆变器并网调试',
    nextGateDate: '12 月底机械完工验收',
    riskNote: '临海防腐蚀 BIPV 防水压块刚完成抽检，需确保台风季前全部紧固验收。',
    region: '浙江宁波',
    milestones: [
      {
        id: 'gm-nb-1',
        title: '化工园区防爆与防腐专项设计评审',
        window: '6月至7月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 100,
        status: '已完成',
        deliverable: 'C5 级防腐支架与防爆电气安全审查批复',
      },
      {
        id: 'gm-nb-2',
        title: 'BIPV 一体化防水屋面铺设',
        window: '8月至10月',
        owner: '林致远',
        plannedPct: 90,
        actualPct: 78,
        status: '推进中',
        deliverable: 'A/B 区 18MW 铺设完成，C 区防水压条施工中',
      },
      {
        id: 'gm-nb-3',
        title: '组串逆变器安装与 35kV 开关柜调试',
        window: '10月至12月',
        owner: '陈墨',
        plannedPct: 60,
        actualPct: 48,
        status: '推进中',
        deliverable: '首批 48 台逆变器就位与保护定值整定',
      },
      {
        id: 'gm-nb-4',
        title: '机械完工验收与并网试运行',
        window: '12月',
        owner: '林致远',
        plannedPct: 25,
        actualPct: 20,
        status: '计划中',
        deliverable: '三方竣工资料归档与质监并网申请',
      },
    ],
  },
  {
    id: 'gantt-plan-1',
    code: 'PRJ-PV-CS35',
    label: '长三角光储充示范园 (35MW)',
    fullName: '长三角零碳园区光储充一体化分布式项目',
    stage: '规划中',
    capacityMw: 35,
    annualOutputLabel: '3,780 万 kWh / 年',
    investmentLabel: '拟投资 ¥1.45 亿（含储能）',
    gridVoltage: '10kV 光储充微网',
    ownerName: '何思敏',
    startMonth: 8.5,
    endMonth: 12,
    baseProgressPct: 28,
    keyMilestone: '屋顶结构荷载复核与电网接入系统评审',
    nextGateDate: 'Q1 施工图会审与招标',
    riskNote: '配套 10MW/20MWh 储能消防间距正与园区安监沟通，预计下月确定终版方案。',
    region: '江苏无锡',
    milestones: [
      {
        id: 'gm-cs-1',
        title: '园区屋顶踏勘与荷载第三方复核',
        window: '9月至10月',
        owner: '林致远',
        plannedPct: 100,
        actualPct: 80,
        status: '推进中',
        deliverable: '6 栋厂房结构荷载计算书（4 栋已出报告）',
      },
      {
        id: 'gm-cs-2',
        title: '光储充微网接入方案与 EMS 测算',
        window: '10月至11月',
        owner: '陈墨',
        plannedPct: 50,
        actualPct: 30,
        status: '推进中',
        deliverable: '峰谷套利 IRR 测算模型与电网接入预审稿',
      },
      {
        id: 'gm-cs-3',
        title: '投资决策委员会立项审批',
        window: '11月至12月',
        owner: '沈明哲',
        plannedPct: 20,
        actualPct: 10,
        status: '计划中',
        deliverable: '投委会可研评审与全投资 IRR ≥ 8.8% 签批',
      },
      {
        id: 'gm-cs-4',
        title: 'EPC 与储能系统联合招标启动',
        window: '12月至次年Q1',
        owner: '何思敏',
        plannedPct: 0,
        actualPct: 0,
        status: '计划中',
        deliverable: '技术规范书定稿与合格供应商短名单',
      },
    ],
  },
  {
    id: 'gantt-plan-2',
    code: 'PRJ-PV-GBA60',
    label: '粤港澳屋顶集群 (60MW)',
    fullName: '粤港澳大湾区制造业屋顶光伏开发储备包',
    stage: '规划中',
    capacityMw: 60,
    annualOutputLabel: '6,540 万 kWh / 年',
    investmentLabel: '拟投资 ¥2.16 亿',
    gridVoltage: '10kV 多点分布式接入',
    ownerName: '沈明哲',
    startMonth: 9.5,
    endMonth: 12,
    baseProgressPct: 16,
    keyMilestone: 'EMC 屋顶能源管理协议签约与投委会立项',
    nextGateDate: 'Q1 完成前期合规备案',
    riskNote: '佛山与东莞 8 家核心用电大户正在比对电价折扣条款，目标 12 月锁定首批 35MW。',
    region: '广东佛山/东莞',
    milestones: [
      {
        id: 'gm-gba-1',
        title: '大湾区高耗能制造业客户屋顶初筛',
        window: '10月',
        owner: '沈明哲',
        plannedPct: 100,
        actualPct: 65,
        status: '推进中',
        deliverable: '14 家意向工厂用电负荷曲线与屋顶产权初核',
      },
      {
        id: 'gm-gba-2',
        title: 'EMC 能源管理协议与电价折扣谈判',
        window: '11月至12月',
        owner: '沈明哲',
        plannedPct: 40,
        actualPct: 15,
        status: '推进中',
        deliverable: '85 折电价与 25 年屋顶使用权框架协议草案',
      },
      {
        id: 'gm-gba-3',
        title: '发改委分布式项目备案与并网初审',
        window: '12月至次年Q1',
        owner: '何思敏',
        plannedPct: 10,
        actualPct: 0,
        status: '计划中',
        deliverable: '首批 35MW 能源备案证与南网接入意向函',
      },
      {
        id: 'gm-gba-4',
        title: '项目公司设立与绿债融资方案对接',
        window: '次年Q1',
        owner: '沈明哲',
        plannedPct: 0,
        actualPct: 0,
        status: '计划中',
        deliverable: 'SPV 公司工商注册与银行项目贷款授信',
      },
    ],
  },
];

function formatMonthTick(val: number): string {
  const m = Math.round(val);
  if (m >= 12) return '12月底';
  return `${m + 1}月`;
}

function formatScheduleWindow(startMonth: number, endMonth: number): string {
  const startM = Math.floor(startMonth) + 1;
  const endM = Math.min(12, Math.ceil(endMonth));
  return `${startM}月至${endM}月`;
}

function milestoneStatusTextClass(status: SolarMilestoneItem['statusLabel']): string {
  switch (status) {
    case '已完成':
      return 'text-emerald-700';
    case '待验收':
      return 'text-amber-700';
    case '阻塞预警':
      return 'text-red-700';
    case '推进中':
      return 'text-blue-700';
    default:
      return 'text-slate-500';
  }
}

function SolarGanttTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: SolarGanttChartRow }>;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  const stageStyle = SOLAR_STAGE_META[row.stage];
  const doneMs = row.liveMilestones.filter((m) => m.status === '已完成').length;

  return (
    <div className="bg-white border border-slate-300 rounded-md px-3.5 py-2.5 shadow-md text-[13px] max-w-[320px] space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-900 leading-snug">{row.fullName}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-slate-600 tabular-nums">
        <span className={`font-semibold ${stageStyle.textClass}`}>{row.stage}</span>
        <span aria-hidden="true">·</span>
        <span>{row.code}</span>
        <span aria-hidden="true">·</span>
        <span>{row.capacityMw} MW</span>
        <span aria-hidden="true">·</span>
        <span>{row.region}</span>
      </div>
      <div className="pt-1.5 border-t border-slate-100 grid grid-cols-2 gap-x-3 gap-y-1 text-slate-700">
        <div>
          <span className="text-slate-500">责任人：</span>
          <span className="font-medium">{row.ownerName}</span>
        </div>
        <div>
          <span className="text-slate-500">年发电：</span>
          <span className="tabular-nums font-medium">{row.annualOutputLabel}</span>
        </div>
        <div>
          <span className="text-slate-500">排期：</span>
          <span className="tabular-nums font-medium">{row.scheduleLabel}</span>
        </div>
        <div>
          <span className="text-slate-500">里程碑：</span>
          <span className="tabular-nums font-medium">
            {doneMs}/{row.liveMilestones.length} 已闭环
          </span>
        </div>
      </div>
      <div className="pt-1 border-t border-slate-100 space-y-1 text-slate-700">
        <div>
          <span className="text-slate-500">关键节点：</span>
          <span>{row.keyMilestone}</span>
        </div>
        <div>
          <span className="text-slate-500">进度完成：</span>
          <span className={`tabular-nums font-semibold ${stageStyle.textClass}`}>{row.actualPct}%</span>
          <span className="text-slate-500 ml-1.5">（{row.nextGateDate}）</span>
        </div>
        {row.liveTaskNote && (
          <div className="text-[13px] text-slate-500">{row.liveTaskNote}</div>
        )}
      </div>
    </div>
  );
}

interface SolarWeeklyLagItem {
  projectName: string;
  milestoneTitle: string;
  lagPct: number;
  plannedVsActual: string;
  causeAndImpact: string;
  mitigationAction: string;
}

interface SolarWeeklyInsightReport {
  generatedAt: string;
  llmModel: string;
  analyzedProjectCount: number;
  laggingMilestoneCount: number;
  headline: string;
  lagDiagnostics: SolarWeeklyLagItem[];
  clientSummary: string;
  nextWeekActions: string[];
}

function SolarPvPortfolioGanttPanel({
  projects,
  workItems,
  onOpenProject,
  onOpenWorkItem,
}: {
  projects: Project[];
  workItems: WorkItem[];
  onOpenProject: (projectId: string) => void;
  onOpenWorkItem: (workItemId: string) => void;
}) {
  const [stageFilter, setStageFilter] = useState<'all' | SolarLifecycleStage>('all');
  const [hoveredRowId, setHoveredRowId] = useState<string | null>(null);
  const [pinnedRowId, setPinnedRowId] = useState<string>(SOLAR_GANTT_PORTFOLIO[0].id);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightError, setInsightError] = useState<string | null>(null);
  const [weeklyInsight, setWeeklyInsight] = useState<SolarWeeklyInsightReport | null>(null);
  const [insightCollapsed, setInsightCollapsed] = useState(false);
  const [copiedClientBrief, setCopiedClientBrief] = useState(false);

  const ganttRows = useMemo<SolarGanttChartRow[]>(() => {
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const workItemMap = new Map(workItems.map((w) => [w.id, w]));

    return SOLAR_GANTT_PORTFOLIO.map((seed) => {
      const liveProject = seed.projectId ? projectMap.get(seed.projectId) : undefined;
      const linkedTasks = seed.projectId ? workItems.filter((w) => w.projectId === seed.projectId) : [];

      const liveMilestones: SolarGanttMilestoneNode[] = seed.milestones.map((ms) => {
        if (!ms.linkedWorkItemId) return ms;
        const liveTask = workItemMap.get(ms.linkedWorkItemId);
        if (!liveTask) return ms;
        const mapped = mapWorkItemStatusToMilestone(liveTask.status, ms.actualPct, ms.status);
        return {
          ...ms,
          actualPct: mapped.actualPct,
          status: mapped.statusLabel,
          deliverable: `${ms.deliverable}（实时任务状态：${liveTask.status}）`,
        };
      });

      let actualPct = seed.baseProgressPct;
      let liveTaskNote = '';

      if (linkedTasks.length > 0) {
        const doneCount = linkedTasks.filter((t) => t.status === '已完成').length;
        const reviewCount = linkedTasks.filter((t) => t.status === '待验收').length;
        const activeCount = linkedTasks.filter((t) => t.status === '进行中').length;
        const blockedCount = linkedTasks.filter((t) => t.status === '阻塞').length;
        const taskScore = Math.round(
          (doneCount * 100 + reviewCount * 88 + activeCount * 62 + blockedCount * 35) /
            linkedTasks.length
        );
        actualPct = Math.max(10, Math.min(100, Math.round(seed.baseProgressPct * 0.55 + taskScore * 0.45)));
        liveTaskNote = `联动实时任务：${doneCount}/${linkedTasks.length} 已完成${
          blockedCount > 0 ? ` · ${blockedCount} 项阻塞预警` : ''
        }`;
      }

      const span = Math.max(0.5, seed.endMonth - seed.startMonth);
      const completedMonths = Number(((span * actualPct) / 100).toFixed(2));
      const remainingMonths = Number(Math.max(0, span - completedMonths).toFixed(2));

      return {
        ...seed,
        code: liveProject?.code || seed.code,
        actualPct,
        offsetMonths: seed.startMonth,
        completedMonths,
        remainingMonths,
        scheduleLabel: formatScheduleWindow(seed.startMonth, seed.endMonth),
        liveTaskNote,
        liveMilestones,
      };
    });
  }, [projects, workItems]);

  const stageSummaries = useMemo(() => {
    const stages: SolarLifecycleStage[] = ['已投产', '在建', '规划中'];
    return stages.map((stage) => {
      const items = ganttRows.filter((r) => r.stage === stage);
      const totalMw = items.reduce((acc, item) => acc + item.capacityMw, 0);
      const avgPct =
        items.length > 0 ? Math.round(items.reduce((acc, item) => acc + item.actualPct, 0) / items.length) : 0;
      return {
        stage,
        count: items.length,
        totalMw,
        avgPct,
        meta: SOLAR_STAGE_META[stage],
      };
    });
  }, [ganttRows]);

  const filteredRows = useMemo(
    () => (stageFilter === 'all' ? ganttRows : ganttRows.filter((r) => r.stage === stageFilter)),
    [ganttRows, stageFilter]
  );

  useEffect(() => {
    if (filteredRows.length > 0 && !filteredRows.some((r) => r.id === pinnedRowId)) {
      setPinnedRowId(filteredRows[0].id);
    }
  }, [filteredRows, pinnedRowId]);

  const activeRowId = hoveredRowId ?? pinnedRowId;
  const activeDetailRow = useMemo(
    () => filteredRows.find((r) => r.id === activeRowId) || filteredRows[0] || ganttRows[0],
    [filteredRows, activeRowId, ganttRows]
  );

  const isHoverPreviewing = hoveredRowId !== null;
  const chartHeight = Math.max(260, filteredRows.length * 48 + 44);
  const currentMonthCutoff = 10.65; // Late November milestone reference line

  const handleChartMouseMove = useCallback(
    (state: { activeTooltipIndex?: number | string | null; activeLabel?: string | number }) => {
      if (state && typeof state.activeLabel === 'string') {
        const matched = filteredRows.find((r) => r.label === state.activeLabel);
        if (matched) {
          setHoveredRowId(matched.id);
          return;
        }
      }
      if (state && state.activeTooltipIndex !== undefined && state.activeTooltipIndex !== null) {
        const idx = Number(state.activeTooltipIndex);
        if (Number.isInteger(idx) && idx >= 0 && idx < filteredRows.length) {
          setHoveredRowId(filteredRows[idx].id);
        }
      }
    },
    [filteredRows]
  );

  const handleBarSelect = useCallback((rowId?: string) => {
    if (rowId) {
      setPinnedRowId(rowId);
    }
  }, []);

  const inConstructionCount = useMemo(
    () => ganttRows.filter((r) => r.stage === '在建').length,
    [ganttRows]
  );

  const handleGenerateWeeklyInsight = useCallback(async () => {
    setInsightLoading(true);
    setInsightError(null);
    setInsightCollapsed(false);
    setCopiedClientBrief(false);
    try {
      const payloadProjects = ganttRows.map((row) => ({
        code: row.code,
        name: row.fullName,
        stage: row.stage,
        capacityMw: row.capacityMw,
        ownerName: row.ownerName,
        actualPct: row.actualPct,
        nextGateDate: row.nextGateDate,
        riskNote: row.riskNote,
        milestones: row.liveMilestones.map((ms) => ({
          title: ms.title,
          window: ms.window,
          owner: ms.owner,
          plannedPct: ms.plannedPct,
          actualPct: ms.actualPct,
          status: ms.status,
          deliverable: ms.deliverable,
        })),
      }));
      const report = await apiRequest<SolarWeeklyInsightReport>('/analytics/solar-weekly-insight', {
        method: 'POST',
        body: {
          focusedProjectName: activeDetailRow?.fullName,
          projects: payloadProjects,
        },
      });
      setWeeklyInsight(report);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成本周进度洞察失败，请稍后重试';
      setInsightError(msg);
    } finally {
      setInsightLoading(false);
    }
  }, [ganttRows, activeDetailRow]);

  const handleCopyClientBrief = useCallback(async () => {
    if (!weeklyInsight?.clientSummary) return;
    try {
      await navigator.clipboard.writeText(weeklyInsight.clientSummary);
      setCopiedClientBrief(true);
      window.setTimeout(() => setCopiedClientBrief(false), 2200);
    } catch {
      setInsightError('当前浏览器环境限制剪贴板写入，请手动选中客户沟通摘要复制。');
    }
  }, [weeklyInsight]);

  const activeStageMeta = activeDetailRow ? SOLAR_STAGE_META[activeDetailRow.stage] : SOLAR_STAGE_META['在建'];
  const completedMilestoneCount = activeDetailRow
    ? activeDetailRow.liveMilestones.filter((m) => m.status === '已完成').length
    : 0;

  return (
    <section
      aria-label="工商业光伏项目关键节点甘特图监控面板"
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Calendar className="w-4 h-4 text-blue-700 shrink-0" />
            <span className="truncate">光伏资产项目关键节点甘特图 · 已投产 / 在建 / 规划中进度对比</span>
          </div>
          <div className="text-[13px] text-slate-500 flex flex-wrap items-center gap-2 tabular-nums">
            <span>全组合监测 {ganttRows.length} 个工商业及集中式光伏项目</span>
            <span aria-hidden="true">·</span>
            <span>
              总装机规模 {ganttRows.reduce((acc, r) => acc + r.capacityMw, 0).toLocaleString()} MW
            </span>
            <span aria-hidden="true">·</span>
            <span>悬停节点实时高亮并在右侧联动查看具体里程碑，点击可锁定节点</span>
          </div>
        </div>

        {/* Interactive Lifecycle Stage Filter Tabs */}
        <div className="inline-flex items-center bg-slate-100 p-1 rounded-md text-[13px] shrink-0 self-start xl:self-auto">
          {(
            [
              { id: 'all', label: `全部阶段 (${ganttRows.length})` },
              { id: '已投产', label: `已投产 (${stageSummaries[0].count})` },
              { id: '在建', label: `在建 (${stageSummaries[1].count})` },
              { id: '规划中', label: `规划中 (${stageSummaries[2].count})` },
            ] as const
          ).map((tabOpt) => (
            <button
              key={tabOpt.id}
              type="button"
              onClick={() => setStageFilter(tabOpt.id)}
              className={`px-2.5 py-1.5 rounded font-medium transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                stageFilter === tabOpt.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tabOpt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Hairline-divided 3-Stage Comparison Strip (no nested cards, no color-only signals) */}
      <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 border border-slate-200 rounded-md bg-slate-50/60">
        {stageSummaries.map((s) => (
          <button
            key={s.stage}
            type="button"
            onClick={() => setStageFilter((prev) => (prev === s.stage ? 'all' : s.stage))}
            className={`px-4 py-3 text-left transition-colors hover:bg-slate-100/70 ${
              stageFilter === s.stage ? 'bg-white' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span className={`font-semibold ${s.meta.textClass}`}>{s.stage}项目</span>
              <span className="text-slate-500 tabular-nums">
                {s.count} 个项目 · {s.totalMw.toLocaleString()} MW
              </span>
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="text-lg font-bold text-slate-900 tabular-nums">平均进度 {s.avgPct}%</span>
              <span className="text-[13px] text-slate-500 truncate">{s.meta.desc}</span>
            </div>
          </button>
        ))}
      </div>

      {/* Main Split: Left Recharts Gantt Chart (8 cols) + Right Linked Milestone Detail Sidebar (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Left 8 Columns: Interactive Recharts Gantt */}
        <div className="xl:col-span-8 flex flex-col space-y-3 min-w-0">
          {/* Legend Row (clean text + subtle bar swatch, zero pills) */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-slate-600">
            <div className="flex flex-wrap items-center gap-4">
              {(['已投产', '在建', '规划中'] as const).map((st) => (
                <span key={st} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    aria-hidden="true"
                    className="inline-block w-3 h-2 rounded-[2px]"
                    style={{ backgroundColor: SOLAR_STAGE_META[st].solid }}
                  />
                  <span className={`font-medium ${SOLAR_STAGE_META[st].textClass}`}>{st}</span>
                  <span className="text-slate-400">（已完成 / 计划）</span>
                </span>
              ))}
            </div>
            <div className="text-slate-500 tabular-nums">虚线标尺：当前基准（11 月下旬）</div>
          </div>

          <div
            className="w-full min-w-0 flex-1"
            style={{ minHeight: `${chartHeight}px` }}
            onMouseLeave={() => setHoveredRowId(null)}
          >
            <ResponsiveContainer width="100%" height={chartHeight} minWidth={0}>
              <BarChart
                data={filteredRows}
                layout="vertical"
                margin={{ top: 20, right: 24, left: 6, bottom: 8 }}
                barCategoryGap="26%"
                onMouseMove={handleChartMouseMove}
                onMouseLeave={() => setHoveredRowId(null)}
                onClick={(state) => {
                  if (state && typeof state.activeLabel === 'string') {
                    const matched = filteredRows.find((r) => r.label === state.activeLabel);
                    if (matched) handleBarSelect(matched.id);
                  }
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                <XAxis
                  type="number"
                  domain={[0, 12]}
                  ticks={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]}
                  tickFormatter={formatMonthTick}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={{ stroke: '#CBD5E1' }}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={186}
                  tick={{ fontSize: 12, fill: '#1E293B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: '#EFF6FF', fillOpacity: 0.72 }}
                  content={<SolarGanttTooltip />}
                />
                <ReferenceLine
                  x={currentMonthCutoff}
                  stroke="#DC2626"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  label={{
                    value: '当前基准 (11月)',
                    position: 'top',
                    fill: '#B91C1C',
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                />
                {/* Transparent offset bar to position each project at its start month */}
                <Bar
                  dataKey="offsetMonths"
                  stackId="gantt"
                  fill="transparent"
                  isAnimationActive={false}
                />
                {/* Completed progress segment with hover highlight & non-hovered dimming */}
                <Bar
                  dataKey="completedMonths"
                  stackId="gantt"
                  barSize={20}
                  radius={[3, 0, 0, 3]}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(data) => {
                    const rowId = (data as { id?: string; payload?: { id?: string } })?.payload?.id ??
                      (data as { id?: string })?.id;
                    if (rowId) setHoveredRowId(rowId);
                  }}
                  onClick={(data) => {
                    const rowId = (data as { id?: string; payload?: { id?: string } })?.payload?.id ??
                      (data as { id?: string })?.id;
                    handleBarSelect(rowId);
                  }}
                >
                  {filteredRows.map((row) => {
                    const isFocused = activeDetailRow?.id === row.id;
                    const dimmed = isHoverPreviewing && !isFocused;
                    return (
                      <Cell
                        key={`${row.id}-done`}
                        fill={SOLAR_STAGE_META[row.stage].solid}
                        fillOpacity={dimmed ? 0.35 : 1}
                        stroke={isFocused ? '#0F172A' : 'none'}
                        strokeWidth={isFocused ? 1.5 : 0}
                      />
                    );
                  })}
                </Bar>
                {/* Remaining scheduled window segment */}
                <Bar
                  dataKey="remainingMonths"
                  stackId="gantt"
                  barSize={20}
                  radius={[0, 3, 3, 0]}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={(data) => {
                    const rowId = (data as { id?: string; payload?: { id?: string } })?.payload?.id ??
                      (data as { id?: string })?.id;
                    if (rowId) setHoveredRowId(rowId);
                  }}
                  onClick={(data) => {
                    const rowId = (data as { id?: string; payload?: { id?: string } })?.payload?.id ??
                      (data as { id?: string })?.id;
                    handleBarSelect(rowId);
                  }}
                >
                  {filteredRows.map((row) => {
                    const isFocused = activeDetailRow?.id === row.id;
                    const dimmed = isHoverPreviewing && !isFocused;
                    return (
                      <Cell
                        key={`${row.id}-rem`}
                        fill={SOLAR_STAGE_META[row.stage].track}
                        fillOpacity={dimmed ? 0.32 : 0.95}
                        stroke={isFocused ? SOLAR_STAGE_META[row.stage].solid : 'none'}
                        strokeWidth={isFocused ? 1.2 : 0}
                      />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Right 4 Columns: Linked Milestone Detail Sidebar (hairline divider, no nested card box) */}
        {activeDetailRow && (
          <aside
            aria-label="项目关键里程碑联动侧边栏"
            className="xl:col-span-4 xl:border-l xl:border-slate-200 xl:pl-5 pt-4 xl:pt-0 border-t xl:border-t-0 flex flex-col justify-between space-y-4 min-w-0"
          >
            <div className="space-y-3.5">
              {/* Top of Gantt Sidebar: AI Weekly Progress Insight Action & Client Summary */}
              <div className="pb-3.5 border-b border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleGenerateWeeklyInsight}
                    disabled={insightLoading || inConstructionCount === 0}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 text-white text-[13px] font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    {insightLoading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {insightLoading
                        ? 'AI 正在分析滞后...'
                        : weeklyInsight
                        ? '重新生成本周进度洞察'
                        : '生成本周进度洞察'}
                    </span>
                  </button>

                  {weeklyInsight && (
                    <button
                      type="button"
                      onClick={() => setInsightCollapsed((prev) => !prev)}
                      className="text-[13px] font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap shrink-0"
                    >
                      {insightCollapsed ? '展开洞察' : '收起洞察'}
                    </button>
                  )}
                </div>

                {!weeklyInsight && !insightError && (
                  <p className="text-[13px] text-slate-500 leading-relaxed tabular-nums">
                    AI 自动诊断当前 {inConstructionCount} 个在建光伏项目的里程碑滞后情况，并生成可直接发送给客户的简洁沟通摘要。
                  </p>
                )}

                {insightError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50/70 px-2.5 py-2 text-[13px] text-red-800 leading-snug"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                    <span>{insightError}</span>
                  </div>
                )}

                {weeklyInsight && !insightCollapsed && (
                  <div className="space-y-3 pt-1">
                    {/* Headline & Grounded Metadata */}
                    <div className="space-y-1">
                      <div className="text-[13px] font-semibold text-slate-900 leading-snug">
                        {weeklyInsight.headline}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-slate-500 tabular-nums">
                        <span>分析在建 {weeklyInsight.analyzedProjectCount} 项</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-700 font-medium">
                          识别滞后节点 {weeklyInsight.laggingMilestoneCount} 处
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{weeklyInsight.llmModel}</span>
                      </div>
                    </div>

                    {/* Lagging Milestones Diagnostics */}
                    {weeklyInsight.lagDiagnostics.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[13px] font-semibold text-slate-700">
                          在建项目里程碑滞后诊断
                        </div>
                        <ul className="divide-y divide-slate-100 border-y border-slate-200">
                          {weeklyInsight.lagDiagnostics.map((item, idx) => (
                            <li key={`${item.projectName}-${idx}`} className="py-2 space-y-1 text-[13px]">
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-medium text-slate-900 leading-snug">
                                  {item.projectName} · {item.milestoneTitle}
                                </span>
                                <span className="text-red-700 font-semibold whitespace-nowrap shrink-0 tabular-nums">
                                  滞后 -{item.lagPct}%
                                </span>
                              </div>
                              <div className="text-slate-500 tabular-nums">{item.plannedVsActual}</div>
                              <div className="text-slate-600 leading-relaxed">{item.causeAndImpact}</div>
                              <div className="text-blue-800 leading-relaxed">
                                <span className="font-medium">纠偏：</span>
                                {item.mitigationAction}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Client-Facing Concise Communication Summary (hairline divider, no nested card box) */}
                    <div className="border-y border-slate-200 bg-slate-50/70 py-3 px-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-slate-800">
                          面向客户的简洁沟通摘要
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyClientBrief}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          {copiedClientBrief ? (
                            <>
                              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                              <span className="text-emerald-700">已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>复制摘要</span>
                            </>
                          )}
                        </button>
                      </div>
                      <p className="text-[13px] text-slate-700 leading-relaxed whitespace-pre-line">
                        {weeklyInsight.clientSummary}
                      </p>
                    </div>

                    {/* Next-Week Key Actions */}
                    {weeklyInsight.nextWeekActions.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[13px] font-semibold text-slate-700">下周重点推进</div>
                        <ol className="space-y-1 text-[13px] text-slate-600 leading-relaxed">
                          {weeklyInsight.nextWeekActions.map((act, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <span className="text-slate-400 tabular-nums shrink-0">{idx + 1}.</span>
                              <span>{act}</span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Kicker & Project Title */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[13px] text-slate-500">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={isHoverPreviewing ? 'text-blue-700 font-medium' : 'text-slate-600 font-medium'}>
                      {isHoverPreviewing ? '悬停高亮联动' : '当前聚焦项目'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums truncate">{activeDetailRow.code}</span>
                  </div>
                  <span className={`font-semibold whitespace-nowrap ${activeStageMeta.textClass}`}>
                    {activeDetailRow.stage} · {activeDetailRow.actualPct}%
                  </span>
                </div>

                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                    {activeDetailRow.fullName}
                  </h3>
                  {activeDetailRow.projectId && (
                    <button
                      type="button"
                      onClick={() => onOpenProject(activeDetailRow.projectId!)}
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 mt-0.5"
                    >
                      <span>项目详情</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Highlighted Node Attributes Spec Strip (flat 2x2 grid separated by hairlines) */}
              <div className="grid grid-cols-2 border-y border-slate-200 divide-x divide-slate-200 text-[13px] bg-slate-50/50">
                <div className="px-3 py-2 space-y-1">
                  <div className="text-slate-500">装机与年发电</div>
                  <div className="font-semibold text-slate-900 tabular-nums">
                    {activeDetailRow.capacityMw.toLocaleString()} MW · {activeDetailRow.annualOutputLabel}
                  </div>
                  <div className="text-slate-500 tabular-nums">{activeDetailRow.investmentLabel}</div>
                </div>
                <div className="px-3 py-2 space-y-1">
                  <div className="text-slate-500">接入与责任人</div>
                  <div className="font-semibold text-slate-900">
                    {activeDetailRow.ownerName} · {activeDetailRow.region}
                  </div>
                  <div className="text-slate-500 truncate" title={activeDetailRow.gridVoltage}>
                    {activeDetailRow.gridVoltage}
                  </div>
                </div>
              </div>

              {/* Linked Concrete Milestone Node List */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-semibold text-slate-800">具体里程碑节点列表</span>
                  <span className="text-slate-500 tabular-nums">
                    已闭环 {completedMilestoneCount}/{activeDetailRow.liveMilestones.length} · {activeDetailRow.scheduleLabel}
                  </span>
                </div>

                <ol className="divide-y divide-slate-100">
                  {activeDetailRow.liveMilestones.map((ms, idx) => (
                    <li key={ms.id} className="py-2.5 first:pt-1 last:pb-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-2 text-[13px]">
                        <div className="min-w-0">
                          <span className="text-slate-400 tabular-nums mr-1.5">
                            {String(idx + 1).padStart(2, '0')}.
                          </span>
                          <span className="font-medium text-slate-900">{ms.title}</span>
                        </div>
                        <span
                          className={`font-semibold whitespace-nowrap shrink-0 tabular-nums ${milestoneStatusTextClass(
                            ms.status
                          )}`}
                        >
                          {ms.status} · {ms.actualPct}%
                        </span>
                      </div>

                      <div className="w-full h-1 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-[width] duration-150"
                          style={{
                            width: `${Math.max(4, Math.min(100, ms.actualPct))}%`,
                            backgroundColor: milestoneBarColor(ms.status),
                          }}
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[13px] text-slate-500">
                        <span className="tabular-nums">
                          {ms.window} · 负责：{ms.owner}
                        </span>
                        {ms.linkedWorkItemId && (
                          <button
                            type="button"
                            onClick={() => onOpenWorkItem(ms.linkedWorkItemId!)}
                            className="inline-flex items-center gap-0.5 text-blue-700 hover:underline font-medium whitespace-nowrap tabular-nums"
                          >
                            <span>{ms.linkedWorkItemId}</span>
                            <ArrowRight className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                      <p className="text-[13px] text-slate-600 leading-relaxed">{ms.deliverable}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            {/* Bottom Risk & Next Gate Callout (clean hairline top border, no thick left bar) */}
            <div className="pt-2.5 border-t border-slate-200 text-[13px] space-y-1">
              <div className="flex items-center justify-between gap-2 text-slate-600">
                <span className="font-medium text-slate-800">下一关口：{activeDetailRow.nextGateDate}</span>
                {activeDetailRow.liveTaskNote && (
                  <span className="text-[13px] text-slate-500 tabular-nums">{activeDetailRow.liveTaskNote}</span>
                )}
              </div>
              <p className="text-slate-600 leading-relaxed">{activeDetailRow.riskNote}</p>
            </div>
          </aside>
        )}
      </div>

      {/* Compact Milestone Comparison Ledger (hover/click synced with Gantt & Sidebar) */}
      <div className="pt-3 border-t border-slate-200 overflow-x-auto">
        <table className="w-full text-left border-collapse text-[13px]">
          <thead>
            <tr className="text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-3 font-medium">项目名称</th>
              <th className="py-2 px-3 font-medium whitespace-nowrap">建设阶段</th>
              <th className="py-2 px-3 font-medium whitespace-nowrap text-right">装机规模</th>
              <th className="py-2 px-3 font-medium">当前关键节点</th>
              <th className="py-2 px-3 font-medium whitespace-nowrap">排期窗口</th>
              <th className="py-2 pl-3 font-medium whitespace-nowrap text-right">实际进度</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRows.map((row) => {
              const isRowHighlighted = activeDetailRow?.id === row.id;
              return (
                <tr
                  key={row.id}
                  onMouseEnter={() => setHoveredRowId(row.id)}
                  onMouseLeave={() => setHoveredRowId(null)}
                  onClick={() => setPinnedRowId(row.id)}
                  className={`cursor-pointer transition-colors ${
                    isRowHighlighted ? 'bg-blue-50/70' : 'hover:bg-slate-50/80'
                  }`}
                >
                  <td className="py-2 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    {row.projectId ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPinnedRowId(row.id);
                          onOpenProject(row.projectId!);
                        }}
                        className="text-blue-700 hover:underline inline-flex items-center gap-1 font-medium"
                      >
                        <span>{row.label}</span>
                        <ArrowRight className="w-3 h-3 shrink-0" />
                      </button>
                    ) : (
                      <span>{row.label}</span>
                    )}
                  </td>
                  <td className={`py-2 px-3 font-semibold whitespace-nowrap ${SOLAR_STAGE_META[row.stage].textClass}`}>
                    {row.stage}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                    {row.capacityMw.toLocaleString()} MW
                  </td>
                  <td className="py-2 px-3 text-slate-700">
                    <span>{row.keyMilestone}</span>
                    {row.liveTaskNote && (
                      <span className="ml-2 text-slate-400 tabular-nums">· {row.liveTaskNote}</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-slate-600 tabular-nums whitespace-nowrap">{row.scheduleLabel}</td>
                  <td
                    className={`py-2 pl-3 text-right font-semibold tabular-nums whitespace-nowrap ${SOLAR_STAGE_META[row.stage].textClass}`}
                  >
                    {row.actualPct}%
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SolarPvInsightsPanel({
  projects,
  workItems,
  onOpenProject,
  onOpenWorkItem,
}: {
  projects: Project[];
  workItems: WorkItem[];
  onOpenProject: (projectId: string) => void;
  onOpenWorkItem: (workItemId: string) => void;
}) {
  const solarProjects = useMemo(() => {
    const matched = projects.filter(
      (p) => Boolean(SOLAR_PROJECT_INSIGHTS[p.id]) || p.code?.startsWith('PRJ-PV-')
    );
    return matched.length > 0 ? matched : projects.slice(0, 3);
  }, [projects]);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => solarProjects[0]?.id || 'PRJ-PACK-01');
  const [chartView, setChartView] = useState<'both' | 'generation' | 'milestones'>('both');

  useEffect(() => {
    if (solarProjects.length > 0 && !solarProjects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(solarProjects[0].id);
    }
  }, [solarProjects, selectedProjectId]);

  const activeProject = solarProjects.find((p) => p.id === selectedProjectId) || solarProjects[0];
  const config =
    (activeProject && SOLAR_PROJECT_INSIGHTS[activeProject.id]) || SOLAR_PROJECT_INSIGHTS['PRJ-PACK-01'];

  const workItemById = useMemo(() => {
    const map = new Map<string, WorkItem>();
    for (const w of workItems) map.set(w.id, w);
    return map;
  }, [workItems]);

  const projectTasks = useMemo(
    () => (activeProject ? workItems.filter((w) => w.projectId === activeProject.id) : []),
    [workItems, activeProject]
  );

  const completedProjectTaskCount = projectTasks.filter((t) => t.status === '已完成').length;
  const blockedProjectTaskCount = projectTasks.filter((t) => t.status === '阻塞').length;

  const liveMilestones = useMemo(() => {
    return config.milestones.map((ms) => {
      if (!ms.linkedWorkItemId) return ms;
      const liveTask = workItemById.get(ms.linkedWorkItemId);
      if (!liveTask) return ms;
      const mapped = mapWorkItemStatusToMilestone(liveTask.status, ms.actualPct, ms.statusLabel);
      return {
        ...ms,
        actualPct: mapped.actualPct,
        statusLabel: mapped.statusLabel,
        dueNote: `${liveTask.id} · 实时状态：${liveTask.status}`,
      };
    });
  }, [config.milestones, workItemById]);

  const avgMilestoneProgress = useMemo(() => {
    if (liveMilestones.length === 0) return 0;
    const sum = liveMilestones.reduce((acc, item) => acc + item.actualPct, 0);
    return Math.round(sum / liveMilestones.length);
  }, [liveMilestones]);

  if (!activeProject) return null;

  return (
    <section
      aria-label="工商业光伏资产业务洞察联动面板"
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-5"
    >
      {/* Header Row: Title + Project Switcher + View Mode Switcher */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Sun className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="truncate">光伏业务洞察联动面板 · 发电量趋势与项目里程碑</span>
          </div>
          <div className="text-[13px] text-slate-500 flex flex-wrap items-center gap-2">
            <span>{activeProject.code}</span>
            <span aria-hidden="true">·</span>
            <span>{config.capacityLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">实时关联任务 {completedProjectTaskCount}/{projectTasks.length} 已完成</span>
            {blockedProjectTaskCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-red-700 font-medium tabular-nums">
                  {blockedProjectTaskCount} 项阻塞待督办
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Interactive Chart Focus Segmented Control */}
          <div className="inline-flex items-center bg-slate-100 p-1 rounded-md text-[13px]">
            {(
              [
                { id: 'both', label: '双图联动' },
                { id: 'generation', label: '发电量趋势' },
                { id: 'milestones', label: '进度里程碑' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setChartView(opt.id)}
                className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap shrink-0 ${
                  chartView === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onOpenProject(activeProject.id)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[13px] font-medium text-slate-700 whitespace-nowrap shrink-0 transition-colors"
          >
            <span>进入项目详情</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Interactive Solar Project Selector Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100/90 rounded-lg">
        {solarProjects.map((prj) => {
          const itemCfg = SOLAR_PROJECT_INSIGHTS[prj.id];
          const isSelected = prj.id === activeProject.id;
          return (
            <button
              key={prj.id}
              type="button"
              onClick={() => setSelectedProjectId(prj.id)}
              className={`px-3.5 py-2 rounded-md text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                isSelected
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {itemCfg ? itemCfg.shortTitle : prj.name}
            </button>
          );
        })}
      </div>

      {/* Single Flat KPI Strip separated by subtle dividers (no nested cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border border-slate-200 rounded-md bg-slate-50/60">
        <div className="px-4 py-3 space-y-0.5">
          <div className="text-[13px] text-slate-500">装机 / 资产管理规模</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums">{config.capacityLabel}</div>
        </div>
        <div className="px-4 py-3 space-y-0.5">
          <div className="text-[13px] text-slate-500">预期年度发电规模</div>
          <div className="text-lg font-bold text-amber-700 tabular-nums">{config.annualOutputLabel}</div>
        </div>
        <div className="px-4 py-3 space-y-0.5">
          <div className="text-[13px] text-slate-500">能效 / 业财核心红线</div>
          <div className="text-lg font-bold text-blue-700 tabular-nums">{config.targetMetricLabel}</div>
        </div>
        <div className="px-4 py-3 space-y-0.5">
          <div className="text-[13px] text-slate-500">项目综合里程碑进度</div>
          <div className="text-lg font-bold text-emerald-700 tabular-nums">
            {avgMilestoneProgress}%
            <span className="ml-2 text-[13px] font-medium text-slate-500">
              （{activeProject.status}）
            </span>
          </div>
        </div>
      </div>

      {/* Recharts Visualizations */}
      <div
        className={`grid grid-cols-1 gap-6 ${
          chartView === 'both' ? 'xl:grid-cols-2' : ''
        }`}
      >
        {/* Chart 1: Expected vs Actual/Forecast Generation & PR Trend */}
        {(chartView === 'both' || chartView === 'generation') && (
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{config.generationChartTitle}</h3>
                <p className="text-[13px] text-slate-500 mt-0.5">{config.generationChartSubtitle}</p>
              </div>
              <div className="flex items-center gap-3 text-[13px] text-slate-600 whitespace-nowrap">
                <span>预期发电（万 kWh）</span>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 font-medium">实测/预测（万 kWh）</span>
                <span aria-hidden="true">·</span>
                <span className="text-blue-700 font-medium">PR（%）</span>
              </div>
            </div>

            <div className="w-full h-[270px] min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <ComposedChart
                  data={config.generationSeries}
                  margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="month"
                    tick={{ fontSize: 12, fill: '#64748B' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    width={46}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    domain={[78, 88]}
                    tick={{ fontSize: 11, fill: '#1D4ED8' }}
                    axisLine={false}
                    tickLine={false}
                    width={40}
                    tickFormatter={(v: number) => `${v}%`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                    formatter={(value: unknown, name: unknown) => {
                      const num = Number(value ?? 0);
                      const label = String(name ?? '');
                      if (label === 'prPercent') return [`${num.toFixed(1)}%`, '综合 PR 能效'];
                      if (label === 'expectedMwh') return [`${num.toLocaleString()} 万 kWh`, '预期发电量'];
                      return [`${num.toLocaleString()} 万 kWh`, '实测 / 目标等效发电量'];
                    }}
                  />
                  <ReferenceLine
                    yAxisId="right"
                    y={config.targetPr}
                    stroke="#D97706"
                    strokeDasharray="4 4"
                    label={{
                      value: `红线 ${config.targetPr}%`,
                      position: 'insideTopRight',
                      fill: '#B45309',
                      fontSize: 11,
                    }}
                  />
                  <Area
                    yAxisId="left"
                    type="monotone"
                    dataKey="actualOrForecastMwh"
                    fill="#10B981"
                    fillOpacity={0.12}
                    stroke="#059669"
                    strokeWidth={2}
                  />
                  <Bar
                    yAxisId="left"
                    dataKey="expectedMwh"
                    fill="#F59E0B"
                    fillOpacity={0.82}
                    radius={[3, 3, 0, 0]}
                    barSize={16}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="prPercent"
                    stroke="#1D4ED8"
                    strokeWidth={2.2}
                    dot={{ r: 3, fill: '#1D4ED8', strokeWidth: 0 }}
                    activeDot={{ r: 5 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Chart 2: Project Milestone Progress BarChart (live-bound to SQLite WorkItems) */}
        {(chartView === 'both' || chartView === 'milestones') && (
          <div className="space-y-3 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{config.milestoneChartTitle}</h3>
                <p className="text-[13px] text-slate-500 mt-0.5">{config.milestoneChartSubtitle}</p>
              </div>
              <div className="flex items-center gap-2.5 text-[13px] text-slate-600 whitespace-nowrap">
                <span className="text-emerald-700 font-medium">已完成</span>
                <span aria-hidden="true">·</span>
                <span className="text-blue-700 font-medium">推进中</span>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium">待验收</span>
                <span aria-hidden="true">·</span>
                <span className="text-red-700 font-medium">阻塞预警</span>
              </div>
            </div>

            <div className="w-full h-[270px] min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <BarChart
                  data={liveMilestones}
                  layout="vertical"
                  margin={{ top: 6, right: 20, left: 6, bottom: 6 }}
                  barGap={4}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" horizontal={false} />
                  <XAxis
                    type="number"
                    domain={[0, 100]}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                    tickFormatter={(v: number) => `${v}%`}
                  />
                  <YAxis
                    type="category"
                    dataKey="stage"
                    width={126}
                    tick={{ fontSize: 12, fill: '#334155' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                    formatter={(value: unknown, name: unknown) => {
                      const pct = Number(value ?? 0);
                      return [
                        `${pct}%`,
                        String(name) === 'plannedPct' ? '计划节点进度' : '当前实际进度',
                      ];
                    }}
                  />
                  <Bar
                    dataKey="plannedPct"
                    fill="#E2E8F0"
                    radius={[0, 3, 3, 0]}
                    barSize={10}
                  />
                  <Bar dataKey="actualPct" radius={[0, 3, 3, 0]} barSize={14}>
                    {liveMilestones.map((entry) => (
                      <Cell key={entry.id} fill={milestoneBarColor(entry.statusLabel)} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Insight Summary & Live Clickable Milestone Links */}
      <div className="pt-3.5 border-t border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-[13px]">
        <p className="text-slate-700 leading-relaxed">{config.insightSummary}</p>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {liveMilestones
            .filter((ms) => Boolean(ms.linkedWorkItemId))
            .map((ms) => (
              <button
                key={ms.id}
                type="button"
                onClick={() => ms.linkedWorkItemId && onOpenWorkItem(ms.linkedWorkItemId)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[13px] font-medium text-slate-800 whitespace-nowrap transition-colors"
              >
                <span className="tabular-nums">{ms.linkedWorkItemId}</span>
                <span aria-hidden="true" className="text-slate-400">·</span>
                <span
                  className={
                    ms.statusLabel === '阻塞预警'
                      ? 'text-red-700'
                      : ms.statusLabel === '已完成'
                        ? 'text-emerald-700'
                        : ms.statusLabel === '待验收'
                          ? 'text-amber-700'
                          : 'text-blue-700'
                  }
                >
                  {ms.statusLabel}
                </span>
                <ArrowRight className="w-3 h-3 text-slate-500" />
              </button>
            ))}
        </div>
      </div>
    </section>
  );
}

export function DashboardView() {
  const {
    workspaceMode,
    setWorkspaceMode,
    currentUserId,
    currentRole,
    permissions,
    authStatus,
    organization,
    personalSummaries,
    busyAction,
    signals,
    users,
    workItems,
    projects,
    approvals,
    dashboardIncludeDemo,
    lastDemoPackDeploy,
    setDashboardIncludeDemo,
    deployDemoPack,
    generatePersonalSummaryWithAI,
    addWorkItemComment,
    navigate,
    showToast,
  } = useAppStore();

  const [execTaskFilter, setExecTaskFilter] = useState<'all' | 'alert' | 'review'>('all');
  const [execSourceFilter, setExecSourceFilter] = useState<string>('全部');
  const [showSolarEnergyChart, setShowSolarEnergyChart] = useState(false);
  const [nudgingTaskId, setNudgingTaskId] = useState<string | null>(null);

  const isSolarPvActive = useMemo(() => {
    if (lastDemoPackDeploy?.packId === 'solar_pv_ci') return true;
    if (lastDemoPackDeploy?.packId === 'enterprise_general') return false;
    if (organization?.name?.includes('光伏')) return true;
    return projects.some((p) => p.code?.startsWith('PRJ-PV-'));
  }, [lastDemoPackDeploy?.packId, organization?.name, projects]);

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

  const execToday = activeServerDate || getTodayStr();
  const userNameById = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users]);
  const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

  const activeWorkItems = useMemo(
    () => workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消'),
    [workItems]
  );
  const execBlockedItems = useMemo(
    () => activeWorkItems.filter((w) => w.status === '阻塞'),
    [activeWorkItems]
  );
  const execOverdueItems = useMemo(
    () => activeWorkItems.filter((w) => w.dueDate && isOverdue(w, execToday)),
    [activeWorkItems, execToday]
  );
  const execReviewPendingItems = useMemo(
    () => activeWorkItems.filter((w) => w.status === '待验收' || w.status === '待确认'),
    [activeWorkItems]
  );
  const execPendingApprovalCount = useMemo(
    () => approvals.filter((a) => a.status === '待审批').length,
    [approvals]
  );
  const execPendingSignalCount = useMemo(
    () => signals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length,
    [signals]
  );
  const execUniqueSources = useMemo(
    () => Array.from(new Set(activeWorkItems.map((w) => w.sourceSystem))).filter(Boolean),
    [activeWorkItems]
  );

  const execFilteredTasks = useMemo(() => {
    return activeWorkItems
      .filter((w) => {
        if (execSourceFilter !== '全部' && w.sourceSystem !== execSourceFilter) return false;
        if (execTaskFilter === 'alert') {
          return w.status === '阻塞' || (Boolean(w.dueDate) && isOverdue(w, execToday));
        }
        if (execTaskFilter === 'review') {
          return w.status === '待验收' || w.status === '待确认';
        }
        return true;
      })
      .sort((a, b) => {
        const score = (w: WorkItem) => {
          if (w.status === '阻塞') return 0;
          if (w.dueDate && isOverdue(w, execToday)) return 1;
          if (w.status === '待验收') return 2;
          if (w.status === '待确认') return 3;
          return 4;
        };
        return score(a) - score(b);
      });
  }, [activeWorkItems, execSourceFilter, execTaskFilter, execToday]);

  const handleExecutiveNudge = async (wi: WorkItem) => {
    setNudgingTaskId(wi.id);
    try {
      await addWorkItemComment(
        wi.id,
        `[领导一键催办] 请责任人尽快同步最新进展与预计闭环时间（来源：${wi.sourceSystem} · 截止：${wi.dueDate || '待补齐'}）。`
      );
      showToast(`已向「${wi.title.slice(0, 18)}」发送督办催办记录`, 'success');
    } finally {
      setNudgingTaskId(null);
    }
  };

  if (workspaceMode === 'executive') {
    return (
      <div className="space-y-5">
        {/* Clean Executive Header */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900">
              {isSolarPvActive ? '工商业光伏项目进度总览' : '跨系统进度总览'}
            </h1>
            <p className="text-[13px] text-slate-500">
              将会议纪要、企微、OA 与 ERP 待办统一汇于一屏，30 秒看清项目节奏、卡点与责任人
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {canDeployDemoPack && (
              <select
                aria-label="切换演示行业数据包"
                disabled={deployingDemoPack}
                value={isSolarPvActive ? 'solar_pv_ci' : 'enterprise_general'}
                onChange={(e) => void deployDemoPack(e.target.value as DemoPackId)}
                className="px-3 py-1.5 rounded-md bg-white border border-slate-200 text-slate-700 text-[13px] font-medium focus:outline-none focus:ring-2 focus:ring-blue-700 disabled:opacity-50"
              >
                <option value="solar_pv_ci">行业数据：工商业分布式光伏电站</option>
                <option value="enterprise_general">行业数据：通用企业数字化协同</option>
              </select>
            )}

            <button
              type="button"
              onClick={() => navigate('inbox')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-[13px] font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <FileUp className="w-4 h-4 shrink-0" />
              <span>会议纪要一键拆单</span>
            </button>
          </div>
        </div>

        {/* 1. Executive Red / Amber / Action Strip (Single flat hairline-divided strip) */}
        <section
          aria-label="领导关键异常与待办指标条"
          className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-white border border-slate-200 rounded-lg overflow-hidden"
        >
          <button
            type="button"
            onClick={() => setExecTaskFilter('alert')}
            className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
              execTaskFilter === 'alert' ? 'bg-red-50/40' : ''
            }`}
          >
            <div className="text-[13px] font-medium text-slate-500">阻塞卡点（红灯）</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-red-700">{execBlockedItems.length}</span>
              <span className="text-[13px] text-slate-500">项需优先督办</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setExecTaskFilter('alert')}
            className="px-5 py-4 text-left transition-colors hover:bg-slate-50"
          >
            <div className="text-[13px] font-medium text-slate-500">已逾期 / 进度滞后（黄灯）</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-amber-700">{execOverdueItems.length}</span>
              <span className="text-[13px] text-slate-500">项超期未闭环</span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setExecTaskFilter('review')}
            className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
              execTaskFilter === 'review' ? 'bg-blue-50/40' : ''
            }`}
          >
            <div className="text-[13px] font-medium text-slate-500">待验收 / 待我拍板</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-blue-700">
                {execReviewPendingItems.length + execPendingApprovalCount}
              </span>
              <span className="text-[13px] text-slate-500 tabular-nums">
                待验收 {execReviewPendingItems.length} · 审批 {execPendingApprovalCount}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => navigate('inbox')}
            className="px-5 py-4 text-left transition-colors hover:bg-slate-50"
          >
            <div className="text-[13px] font-medium text-slate-500">待拆解会议与外部待办</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold tabular-nums text-slate-900">{execPendingSignalCount}</span>
              <span className="text-[13px] text-blue-700 font-medium inline-flex items-center gap-0.5">
                <span>前往拆单</span>
                <ArrowRight className="w-3 h-3" />
              </span>
            </div>
          </button>
        </section>

        {/* 2. Primary Visual Focal Point: Solar PV Gantt (+ AI Weekly Insight) OR General Project Progress Table */}
        {isSolarPvActive ? (
          <div className="space-y-3">
            <SolarPvPortfolioGanttPanel
              projects={projects}
              workItems={workItems}
              onOpenProject={(projectId) => navigate('projects', { projectId })}
              onOpenWorkItem={(workItemId) => navigate('workitems', { workItemId })}
            />
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowSolarEnergyChart((prev) => !prev)}
                className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
              >
                <Sun className="w-3.5 h-3.5 text-amber-600" />
                <span>{showSolarEnergyChart ? '收起电站发电量趋势与 PR 能效洞察' : '展开电站发电量趋势与 PR 能效洞察'}</span>
              </button>
            </div>
            {showSolarEnergyChart && (
              <SolarPvInsightsPanel
                projects={projects}
                workItems={workItems}
                onOpenProject={(projectId) => navigate('projects', { projectId })}
                onOpenWorkItem={(workItemId) => navigate('workitems', { workItemId })}
              />
            )}
          </div>
        ) : (
          <section
            aria-label="核心项目进度总览"
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">核心项目进度总览</h2>
                <p className="text-[13px] text-slate-500 mt-0.5 tabular-nums">
                  当前监测 {projects.length} 个重点项目 · 点击任意项目查看详细里程碑与任务清单
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('projects')}
                className="text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                查看全部项目 →
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="text-[13px] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3 font-medium">项目名称</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">责任人</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">完成进度</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">风险状态</th>
                    <th className="py-2 pl-3 font-medium whitespace-nowrap text-right">计划完工</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {projects.map((p) => {
                    const pTasks = workItems.filter((w) => w.projectId === p.id && w.status !== '已取消');
                    const doneCnt = pTasks.filter((w) => w.status === '已完成').length;
                    const blockedCnt = pTasks.filter((w) => w.status === '阻塞').length;
                    const pct = pTasks.length > 0 ? Math.round((doneCnt / pTasks.length) * 100) : 0;
                    return (
                      <tr
                        key={p.id}
                        onClick={() => navigate('projects', { projectId: p.id })}
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-slate-900">{p.name}</div>
                          <div className="text-[13px] text-slate-500 tabular-nums">{p.code}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                          {userNameById.get(p.ownerId) || p.ownerId}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-blue-700 rounded-full"
                                style={{ width: `${Math.max(4, pct)}%` }}
                              />
                            </div>
                            <span className="text-[13px] font-semibold text-slate-800 tabular-nums">
                              {pct}% ({doneCnt}/{pTasks.length})
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap text-[13px] tabular-nums">
                          {blockedCnt > 0 ? (
                            <span className="font-semibold text-red-700">阻塞 {blockedCnt} 项</span>
                          ) : (
                            <span className="text-emerald-700 font-medium">推进正常</span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-[13px] text-slate-600 tabular-nums whitespace-nowrap">
                          {p.endDate || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* 3. Unified Cross-System To-Do Tracker */}
        <section
          aria-label="跨系统汇聚待办追踪表"
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-base font-semibold text-slate-900">跨系统待办统一追踪</h2>
              <p className="text-[13px] text-slate-500 mt-0.5 tabular-nums">
                实时聚合会议纪要、企微、OA 与 ERP 待办（当前活跃 {activeWorkItems.length} 项，阻塞与超期自动置顶）
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-md text-[13px]">
                {(
                  [
                    { id: 'all', label: `全部活跃 (${activeWorkItems.length})` },
                    { id: 'alert', label: `红黄灯异常 (${new Set([...execBlockedItems, ...execOverdueItems].map((w) => w.id)).size})` },
                    { id: 'review', label: `待验收/待确认 (${execReviewPendingItems.length})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExecTaskFilter(opt.id)}
                    className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                      execTaskFilter === opt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <select
                value={execSourceFilter}
                onChange={(e) => setExecSourceFilter(e.target.value)}
                aria-label="按来源系统筛选"
                className="px-2.5 py-1 text-[13px] bg-white border border-slate-200 rounded-md text-slate-700"
              >
                <option value="全部">全部来源系统</option>
                {execUniqueSources.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {execFilteredTasks.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-slate-500">
              当前筛选条件下暂无待处理事项。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="text-[13px] text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-3 font-medium whitespace-nowrap">来源系统</th>
                    <th className="py-2 px-3 font-medium">待办事项与关联项目</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">责任人</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">截止时间</th>
                    <th className="py-2 px-3 font-medium whitespace-nowrap">当前状态</th>
                    <th className="py-2 pl-3 font-medium whitespace-nowrap text-right">快捷操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {execFilteredTasks.slice(0, 12).map((wi) => {
                    const overdue = Boolean(wi.dueDate) && isOverdue(wi, execToday);
                    return (
                      <tr key={wi.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <SourceBadge source={wi.sourceSystem} />
                        </td>
                        <td className="py-2.5 px-3 min-w-[240px]">
                          <button
                            type="button"
                            onClick={() => navigate('workitems', { workItemId: wi.id })}
                            className="font-medium text-slate-900 hover:text-blue-700 text-left leading-snug"
                          >
                            {wi.title}
                          </button>
                          <div className="text-[13px] text-slate-500 mt-0.5 tabular-nums">
                            {wi.id}
                            {wi.projectId && projectNameById.get(wi.projectId)
                              ? ` · ${projectNameById.get(wi.projectId)}`
                              : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                          {wi.ownerId ? userNameById.get(wi.ownerId) || wi.ownerId : <span className="text-amber-700">待指定</span>}
                        </td>
                        <td
                          className={`py-2.5 px-3 tabular-nums whitespace-nowrap text-[13px] ${
                            overdue ? 'text-red-700 font-semibold' : 'text-slate-600'
                          }`}
                        >
                          {wi.dueDate || '待定'}
                          {overdue && <span className="ml-1">（超期）</span>}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <StatusBadge status={wi.status} />
                        </td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            disabled={nudgingTaskId === wi.id}
                            onClick={() => void handleExecutiveNudge(wi)}
                            className="text-[13px] font-medium text-amber-700 hover:underline disabled:opacity-50"
                          >
                            {nudgingTaskId === wi.id ? '发送中' : '一键催办'}
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate('workitems', { workItemId: wi.id })}
                            className="text-[13px] font-medium text-blue-700 hover:underline"
                          >
                            详情 →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {execFilteredTasks.length > 12 && (
                <div className="pt-3 text-right">
                  <button
                    type="button"
                    onClick={() => navigate('workitems')}
                    className="text-[13px] font-medium text-blue-700 hover:underline tabular-nums"
                  >
                    查看全部 {execFilteredTasks.length} 条待办 →
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    );
  }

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
          <div className="inline-flex flex-wrap bg-slate-100 rounded-md p-0.5 gap-0.5 text-[13px]">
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
            <div className="flex items-center gap-1.5 text-[13px]">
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
        <div className="text-[13px] text-slate-500 tabular-nums">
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
              <div className="text-[13px] opacity-85">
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
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[13px] font-medium"
            >
              查看 {lastDemoPackDeploy.projectsCount} 个跨部门项目
            </button>
            <button
              type="button"
              onClick={() => navigate('inbox')}
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[13px] font-medium"
            >
              查看 {lastDemoPackDeploy.signalIds.length} 条会议/商机信号
            </button>
            <button
              type="button"
              onClick={() => navigate('organization')}
              className="px-2.5 py-1.5 rounded bg-white border border-slate-200 text-slate-800 hover:bg-slate-50 text-[13px] font-medium"
            >
              核验战略目标与技能画像
            </button>
          </div>
        </div>
      )}

      {/* Linked Solar PV Portfolio Gantt & Business Insights (auto-rendered when Solar PV demo pack is active) */}
      {isSolarPvActive && (
        <div className="space-y-5">
          <SolarPvPortfolioGanttPanel
            projects={projects}
            workItems={workItems}
            onOpenProject={(projectId) => navigate('projects', { projectId })}
            onOpenWorkItem={(workItemId) => navigate('workitems', { workItemId })}
          />
          <SolarPvInsightsPanel
            projects={projects}
            workItems={workItems}
            onOpenProject={(projectId) => navigate('projects', { projectId })}
            onOpenWorkItem={(workItemId) => navigate('workitems', { workItemId })}
          />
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
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[13px] text-blue-800 tabular-nums">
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
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[13px] text-blue-800 tabular-nums">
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
