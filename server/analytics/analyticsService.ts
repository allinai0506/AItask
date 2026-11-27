import { Schema, Type } from '@google/genai';
import {
  DashboardDataProvenance,
  MetricFormulaTransparency,
  PersonalSummaryReport,
  Project,
  WorkItem,
} from '../../src/types/domain';
import {
  getCrossDeptCollaboration,
  getDepartmentStats,
  getFrequentIssueDistribution,
  getProjectProgress,
  getStrategicDeviationTasks,
  getUserWorkload,
  isApproaching,
  isDueToday,
  isOverdue,
} from '../../src/utils/metrics';
import { HAFlowDatabase, isProductionRuntime } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';

const PERSONAL_SUMMARY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summaryText: { type: Type.STRING },
    highlights: { type: Type.ARRAY, items: { type: Type.STRING } },
    risksAndBlockers: { type: Type.ARRAY, items: { type: Type.STRING } },
    nextPriorities: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['summaryText', 'highlights', 'risksAndBlockers', 'nextPriorities'],
};

export interface AnalyticsAuthContext {
  user: { id: string; name: string; departmentId: string; title?: string };
  role: { code: string; name?: string };
}

export interface DashboardQueryOptions {
  includeDemo?: boolean;
  departmentId?: string;
}

const VALUE_CATEGORIES = ['营收增长', '客户留存', '研发效能', '合规风控', '成本优化'] as const;

export class AnalyticsService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient
  ) {}

  private buildProvenance(
    scopedAllWorkItems: WorkItem[],
    scopedAllProjects: Project[],
    requestedIncludeDemo: boolean
  ): {
    effectiveIncludeDemo: boolean;
    provenance: DashboardDataProvenance;
  } {
    const demoPreviewAllowed = !isProductionRuntime();
    const effectiveIncludeDemo = demoPreviewAllowed && Boolean(requestedIncludeDemo);

    const validWorkItems = scopedAllWorkItems.filter((w) => w.status !== '已取消');
    const seedDemoWorkItemCount = validWorkItems.filter((w) => w.dataOrigin === 'seed_demo').length;
    const liveWorkItemCount = validWorkItems.length - seedDemoWorkItemCount;
    const seedDemoProjectCount = scopedAllProjects.filter((p) => p.dataOrigin === 'seed_demo').length;
    const liveProjectCount = scopedAllProjects.length - seedDemoProjectCount;

    const includedSeed = effectiveIncludeDemo ? seedDemoWorkItemCount : 0;
    const excludedSeedDemoCount = effectiveIncludeDemo ? 0 : seedDemoWorkItemCount;

    let mode: DashboardDataProvenance['mode'];
    if (liveWorkItemCount === 0 && includedSeed === 0) {
      mode = 'empty';
    } else if (includedSeed === 0) {
      mode = 'live_business_only';
    } else if (liveWorkItemCount === 0) {
      mode = 'demo_seed_only';
    } else {
      mode = 'mixed_with_demo';
    }

    let disclaimer: string;
    if (mode === 'live_business_only') {
      disclaimer = `当前全部指标仅统计 SQLite 数据库中的 ${liveWorkItemCount} 条真实业务任务与 ${liveProjectCount} 个真实项目${
        excludedSeedDemoCount > 0 ? `（已自动隔离 ${excludedSeedDemoCount} 条初始化演示种子记录）` : ''
      }。`;
    } else if (mode === 'empty') {
      disclaimer =
        seedDemoWorkItemCount > 0
          ? `当前权限范围内暂无真实新增业务数据（库内存在 ${seedDemoWorkItemCount} 条初始化演示种子样本，系统默认已隔离，严禁以演示数据冒充真实经营结果）。`
          : '当前权限范围内暂无业务记录，创建真实任务或接入外部系统数据后将实时统计。';
    } else if (mode === 'demo_seed_only') {
      disclaimer = `注意：当前处于非生产演示预览模式，指标来源于 ${seedDemoWorkItemCount} 条初始化演示种子数据，仅供系统体验，不代表真实经营结果。`;
    } else {
      disclaimer = `注意：当前处于非生产演示预览模式，包含 ${liveWorkItemCount} 条真实业务任务与 ${seedDemoWorkItemCount} 条初始化演示种子样本，不代表纯真实经营结果。`;
    }

    return {
      effectiveIncludeDemo,
      provenance: {
        mode,
        includeDemoData: effectiveIncludeDemo,
        demoPreviewAllowed,
        containsDemoSeedData: includedSeed > 0 || (effectiveIncludeDemo && seedDemoProjectCount > 0),
        liveWorkItemCount,
        seedDemoWorkItemCount,
        excludedSeedDemoCount,
        liveProjectCount,
        seedDemoProjectCount,
        databaseSource: 'SQLite (work_items, projects, executions, risk_alerts, evidence, approvals)',
        disclaimer,
      },
    };
  }

  private filterByOrigin<T extends { dataOrigin?: string }>(items: T[], includeDemo: boolean): T[] {
    if (includeDemo) return items;
    return items.filter((item) => item.dataOrigin !== 'seed_demo');
  }

  // ==================== 1. PERSONAL WORKBENCH DASHBOARD ====================
  public getPersonalDashboard(authCtx: AnalyticsAuthContext, options?: DashboardQueryOptions) {
    const today = todayIso();
    const user = this.db.getUsers().find((u) => u.id === authCtx.user.id);
    if (!user) throw new Error(`未找到当前用户 ${authCtx.user.id}`);
    const dept = this.db.getDepartments().find((d) => d.id === user.departmentId);

    const allMyWorkItems = this.db
      .getWorkItems()
      .filter((w) => w.ownerId === user.id || (w.assigneeType === 'human' && w.assigneeId === user.id));
    const allMyProjects = this.db
      .getProjects()
      .filter((p) => p.ownerId === user.id || p.memberIds.includes(user.id));

    const { effectiveIncludeDemo, provenance } = this.buildProvenance(
      allMyWorkItems,
      allMyProjects,
      Boolean(options?.includeDemo)
    );

    const myItems = this.filterByOrigin(allMyWorkItems, effectiveIncludeDemo).filter((w) => w.status !== '已取消');
    const myItemIds = new Set(myItems.map((w) => w.id));
    const myActive = myItems.filter((w) => w.status !== '已完成');
    const myDueToday = myActive.filter((w) => isDueToday(w, today));
    const myApproaching = myActive.filter((w) => isApproaching(w, today));
    const myOverdue = myActive.filter((w) => isOverdue(w, today));
    const myAgentRunning = myItems.filter(
      (w) => w.ownerId === user.id && w.assigneeType === 'agent' && (w.status === '进行中' || w.status === '待验收')
    );
    const myRecentCompleted = myItems.filter((w) => w.status === '已完成');
    const myPendingApprovals = this.db
      .getApprovals()
      .filter((a) => a.status === '待审批' && a.approverId === user.id);
    const myEvidenceCount = this.filterByOrigin(this.db.getEvidence(), effectiveIncludeDemo).filter(
      (ev) => (ev.relatedWorkItemId && myItemIds.has(ev.relatedWorkItemId)) || ev.createdBy === user.name
    ).length;

    const workload = getUserWorkload(user, myItems);

    const valueLedger = VALUE_CATEGORIES.map((cat) => {
      const catItems = myItems.filter((w) => w.businessValueCategory === cat);
      const done = catItems.filter((w) => w.status === '已完成');
      const onTime = done.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
      return {
        category: cat,
        totalCount: catItems.length,
        completedCount: done.length,
        effortPoints: catItems.reduce((acc, w) => acc + w.effortPoints, 0),
        onTimeRate: done.length === 0 ? null : Math.round((onTime.length / done.length) * 100),
      };
    }).filter((row) => row.totalCount > 0);

    const formulas: MetricFormulaTransparency[] = [
      {
        id: 'personal-load',
        name: '个人当前负荷率',
        formula: '本人活跃任务复杂度点数之和 ÷ 周容量点数 × 100%',
        currentValue: `${workload.loadPercent}%`,
        inputsSummary: `${workload.activePoints} pt ÷ ${Math.max(user.weeklyCapacityPoints, 1)} pt`,
        sourceTable: 'work_items, users',
        caveat: '仅统计未完成且未取消任务（含本人负责的 Agent 协同任务）。',
      },
      {
        id: 'personal-ontime',
        name: '实测按期交付率',
        formula: '按期已完成任务数 (completed_at <= due_date) ÷ 已完成任务总数 × 100%',
        currentValue: workload.onTimeRate === null ? '暂无已验收样本' : `${workload.onTimeRate}%`,
        inputsSummary: `${workload.onTimeCompletedCount} ÷ ${workload.completedCount}`,
        sourceTable: 'work_items',
        caveat: '当已完成任务为 0 时显示为「暂无已验收样本」，严禁使用静态历史值或伪造 100%。',
      },
      {
        id: 'personal-value-score',
        name: '个人价值贡献指数',
        formula: '已完成工作量点数 × 1.4 + (实测按期交付率 ?? 0) × 0.3 + 高复杂度已完成任务数 × 10',
        currentValue: String(workload.valueContributionScore),
        inputsSummary: `${workload.completedPoints} × 1.4 + ${workload.onTimeRate ?? 0} × 0.3 + ${workload.highComplexityCompletedCount} × 10`,
        sourceTable: 'work_items',
        caveat: '全部因子取自数据库实时统计，可逐项下钻至任务与验收证据。',
      },
    ];

    return {
      dashboard: 'personal' as const,
      generatedAt: nowTimestamp(),
      serverDate: today,
      dataScope: 'self' as const,
      dataProvenance: provenance,
      user: {
        id: user.id,
        name: user.name,
        title: user.title,
        departmentId: user.departmentId,
        departmentName: dept?.name || user.departmentId,
        weeklyCapacityPoints: user.weeklyCapacityPoints,
      },
      kpis: {
        activeCount: myActive.length,
        dueTodayCount: myDueToday.length,
        approachingCount: myApproaching.length,
        overdueCount: myOverdue.length,
        agentRunningCount: myAgentRunning.length,
        pendingApprovalCount: myPendingApprovals.length,
        completedCount: myRecentCompleted.length,
        totalScopedCount: myItems.length,
        evidenceCount: myEvidenceCount,
        loadPercent: workload.loadPercent,
        activePoints: workload.activePoints,
        completedPoints: workload.completedPoints,
        onTimeRate: workload.onTimeRate,
        agentCollabRate: workload.agentCollabRate,
        valueContributionScore: workload.valueContributionScore,
      },
      activeItems: myActive.slice(0, 12),
      pendingApprovals: myPendingApprovals,
      recentCompleted: myRecentCompleted.slice(0, 8),
      valueLedger,
      formulas,
    };
  }

  // ==================== 2. DEPARTMENT MANAGEMENT DASHBOARD ====================
  public getDepartmentDashboard(authCtx: AnalyticsAuthContext, options?: DashboardQueryOptions) {
    const today = todayIso();
    const isEnterprise = authCtx.role.code === 'EXECUTIVE';
    const allDepartments = this.db.getDepartments();

    const targetDeptId = isEnterprise
      ? options?.departmentId || authCtx.user.departmentId || allDepartments[0]?.id
      : authCtx.user.departmentId;

    const department = allDepartments.find((d) => d.id === targetDeptId);
    if (!department) {
      throw new Error(`未找到目标部门 ${targetDeptId || ''}`);
    }

    const availableDepartments = isEnterprise ? allDepartments : [department];
    const allDeptWorkItems = this.db.getWorkItems().filter((w) => w.departmentId === department.id);
    const allDeptProjects = this.db.getProjects().filter((p) => p.departmentId === department.id);

    const { effectiveIncludeDemo, provenance } = this.buildProvenance(
      allDeptWorkItems,
      allDeptProjects,
      Boolean(options?.includeDemo)
    );

    const workItems = this.filterByOrigin(allDeptWorkItems, effectiveIncludeDemo);
    const projects = this.filterByOrigin(allDeptProjects, effectiveIncludeDemo);
    const deptWorkItemIds = new Set(workItems.map((w) => w.id));
    const executions = this.filterByOrigin(this.db.getExecutions(), effectiveIncludeDemo).filter((ex) =>
      deptWorkItemIds.has(ex.workItemId)
    );
    const deptMembers = this.db.getUsers().filter((u) => u.departmentId === department.id);

    const stats = getDepartmentStats(department, workItems, deptMembers, executions, today);
    const blockedOrOverdueItems = workItems.filter(
      (w) => w.status !== '已取消' && w.status !== '已完成' && (w.status === '阻塞' || isOverdue(w, today))
    );

    const memberWorkloads = deptMembers.map((m) => {
      const wl = getUserWorkload(m, workItems);
      return {
        userId: m.id,
        name: m.name,
        title: m.title,
        weeklyCapacityPoints: m.weeklyCapacityPoints,
        activeCount: wl.activeCount,
        activePoints: wl.activePoints,
        loadPercent: wl.loadPercent,
        completedCount: wl.completedCount,
        completedPoints: wl.completedPoints,
        onTimeRate: wl.onTimeRate,
        agentCollabRate: wl.agentCollabRate,
        valueContributionScore: wl.valueContributionScore,
      };
    });

    const projectProgress = projects.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      status: p.status,
      priority: p.priority,
      dataOrigin: p.dataOrigin,
      progress: getProjectProgress(p.id, workItems, today),
    }));

    const formulas: MetricFormulaTransparency[] = [
      {
        id: 'dept-completion',
        name: '部门任务完成率',
        formula: '部门已完成任务数 ÷ 部门有效任务总数 (不含已取消) × 100%',
        currentValue: stats.total === 0 ? '暂无有效任务' : `${stats.completionRate}%`,
        inputsSummary: `${stats.completed} ÷ ${stats.total}`,
        sourceTable: 'work_items',
      },
      {
        id: 'dept-overdue',
        name: '活跃任务延期率',
        formula: '部门活跃任务中 due_date < 当前服务端日期 的任务数 ÷ 活跃任务数 × 100%',
        currentValue: `${stats.overdueRate}%`,
        inputsSummary: `${stats.overdue} ÷ ${stats.active}`,
        sourceTable: 'work_items',
      },
      {
        id: 'dept-efficiency',
        name: '部门综合效能指数',
        formula: '任务完成率 × 55% + (100 - 活跃延期率) × 30% + min(Agent协同任务数 × 10, 15)',
        currentValue: stats.efficiencyIndex === null ? '暂无样本' : String(stats.efficiencyIndex),
        inputsSummary:
          stats.efficiencyIndex === null
            ? '有效任务数为 0，不计算虚假基准分'
            : `${stats.completionRate} × 0.55 + (100 - ${stats.overdueRate}) × 0.30 + min(${stats.agentCount} × 10, 15)`,
        sourceTable: 'work_items, executions',
        caveat: '当部门有效任务数为 0 时返回「暂无样本」，避免空部门出现 30 分虚假效能分。',
      },
    ];

    return {
      dashboard: 'department' as const,
      generatedAt: nowTimestamp(),
      serverDate: today,
      dataScope: isEnterprise ? ('enterprise' as const) : ('department' as const),
      dataProvenance: provenance,
      department,
      availableDepartments: availableDepartments.map((d) => ({
        id: d.id,
        code: d.code,
        name: d.name,
        description: d.description,
      })),
      stats,
      memberWorkloads,
      blockedOrOverdueItems,
      projectProgress,
      formulas,
    };
  }

  // ==================== 3. ENTERPRISE STRATEGIC DASHBOARD ====================
  public getStrategicDashboard(authCtx: AnalyticsAuthContext, options?: DashboardQueryOptions) {
    if (authCtx.role.code !== 'EXECUTIVE') {
      throw new Error('权限不足：仅企业高管可访问企业战略看板');
    }
    const today = todayIso();
    const org = this.db.getOrganization();
    const departments = this.db.getDepartments();
    const allWorkItems = this.db.getWorkItems();
    const allProjects = this.db.getProjects();

    const { effectiveIncludeDemo, provenance } = this.buildProvenance(
      allWorkItems,
      allProjects,
      Boolean(options?.includeDemo)
    );

    const workItems = this.filterByOrigin(allWorkItems, effectiveIncludeDemo);
    const projects = this.filterByOrigin(allProjects, effectiveIncludeDemo);
    const workItemIds = new Set(workItems.map((w) => w.id));
    const riskAlerts = this.filterByOrigin(this.db.getRiskAlerts(), effectiveIncludeDemo).filter((r) =>
      workItemIds.has(r.workItemId)
    );
    const evidence = this.filterByOrigin(this.db.getEvidence(), effectiveIncludeDemo);

    const validItems = workItems.filter((w) => w.status !== '已取消');
    const completedItems = validItems.filter((w) => w.status === '已完成');
    const onTimeCompleted = completedItems.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
    const activeItems = validItems.filter((w) => w.status !== '已完成');
    const overdueItems = activeItems.filter((w) => isOverdue(w, today));
    const activeRisks = riskAlerts.filter((r) => r.status !== '已缓解');

    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const strategicLinkedItems = validItems.filter((w) => Boolean(w.projectId && projectMap.get(w.projectId)?.strategicGoalId));

    const strategicGoals = org.strategicGoals.map((goal) => {
      const linkedProjects = projects.filter((p) => p.strategicGoalId === goal.id);
      const linkedItems = validItems.filter(
        (w) => w.projectId && linkedProjects.some((p) => p.id === w.projectId)
      );
      const done = linkedItems.filter((w) => w.status === '已完成').length;
      return {
        ...goal,
        projectCount: linkedProjects.length,
        taskCount: linkedItems.length,
        completedCount: done,
        progressPercent: linkedItems.length === 0 ? 0 : Math.round((done / linkedItems.length) * 100),
        projects: linkedProjects.map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          percent: getProjectProgress(p.id, validItems, today).percent,
        })),
      };
    });

    const deviationTasks = getStrategicDeviationTasks(workItems, projects, today).map((w) => ({
      id: w.id,
      title: w.title,
      priority: w.priority,
      status: w.status,
      dueDate: w.dueDate,
      departmentId: w.departmentId,
      departmentName: departments.find((d) => d.id === w.departmentId)?.name || w.departmentId,
      reason: !w.projectId
        ? '未关联任何战略项目（存在战略偏离风险）'
        : w.status === '阻塞'
          ? '核心战略高优任务处于阻塞状态'
          : '核心战略高优任务已延期',
    }));

    const crossDeptCollab = getCrossDeptCollaboration(projects, workItems, departments, today);

    const valueBreakdown = VALUE_CATEGORIES.map((cat) => {
      const items = validItems.filter((w) => w.businessValueCategory === cat);
      const done = items.filter((w) => w.status === '已完成').length;
      return {
        category: cat,
        total: items.length,
        done,
        sharePercent: validItems.length === 0 ? 0 : Math.round((items.length / validItems.length) * 100),
      };
    });

    const completionRate =
      validItems.length === 0 ? null : Math.round((completedItems.length / validItems.length) * 100);
    const strategicCoverageRate =
      validItems.length === 0 ? null : Math.round((strategicLinkedItems.length / validItems.length) * 100);
    const onTimeAcceptanceRate =
      completedItems.length === 0 ? null : Math.round((onTimeCompleted.length / completedItems.length) * 100);

    const formulas: MetricFormulaTransparency[] = [
      {
        id: 'ent-completion',
        name: '全企业任务完成率',
        formula: '已完成工作事项数 ÷ 有效工作事项总数 (不含已取消) × 100%',
        currentValue: completionRate === null ? '暂无有效样本' : `${completionRate}%`,
        inputsSummary: `${completedItems.length} ÷ ${validItems.length}`,
        sourceTable: 'work_items',
      },
      {
        id: 'ent-strategic-coverage',
        name: '战略目标关联覆盖率',
        formula: '关联至已绑定战略目标项目的有效任务数 ÷ 有效任务总数 × 100%',
        currentValue: strategicCoverageRate === null ? '暂无有效样本' : `${strategicCoverageRate}%`,
        inputsSummary: `${strategicLinkedItems.length} ÷ ${validItems.length}`,
        sourceTable: 'work_items, projects, organizations',
      },
      {
        id: 'ent-ontime',
        name: '已验收任务按期率',
        formula: '按期已完成任务数 (completed_at <= due_date) ÷ 已完成任务总数 × 100%',
        currentValue: onTimeAcceptanceRate === null ? '暂无已验收样本' : `${onTimeAcceptanceRate}%`,
        inputsSummary: `${onTimeCompleted.length} ÷ ${completedItems.length}`,
        sourceTable: 'work_items',
        caveat: '样本为 0 时不伪造 100%。',
      },
      {
        id: 'ent-deviation',
        name: '战略偏离/受阻任务判定',
        formula: '未关联战略项目的进行中任务 ∪ 处于阻塞或延期状态的 P0/P1 核心任务',
        currentValue: `${deviationTasks.length} 项`,
        inputsSummary: `在 ${activeItems.length} 项活跃任务中检出 ${deviationTasks.length} 项`,
        sourceTable: 'work_items, projects',
      },
    ];

    return {
      dashboard: 'strategic' as const,
      generatedAt: nowTimestamp(),
      serverDate: today,
      dataScope: 'enterprise' as const,
      dataProvenance: provenance,
      organization: {
        id: org.id,
        name: org.name,
        code: org.code,
        industry: org.industry,
      },
      kpis: {
        totalValidItems: validItems.length,
        activeWorkCount: activeItems.length,
        completedCount: completedItems.length,
        completionRate,
        strategicCoverageRate,
        strategicLinkedCount: strategicLinkedItems.length,
        onTimeAcceptanceRate,
        onTimeCompletedCount: onTimeCompleted.length,
        overdueCount: overdueItems.length,
        deviationTaskCount: deviationTasks.length,
        activeRiskCount: activeRisks.length,
        evidenceCount: evidence.length,
      },
      strategicGoals,
      deviationTasks,
      crossDeptCollab,
      valueBreakdown,
      formulas,
    };
  }

  // ==================== 4. ORGANIZATIONAL VALUE DIAGNOSTICS DASHBOARD ====================
  public getDiagnosticsSnapshot(authCtx?: AnalyticsAuthContext, options?: DashboardQueryOptions) {
    const today = todayIso();
    const org = this.db.getOrganization();
    const allDepartments = this.db.getDepartments();
    const allUsers = this.db.getUsers();
    const allProjects = this.db.getProjects();
    const allWorkItems = this.db.getWorkItems();
    const allExecutions = this.db.getExecutions();
    const allRiskAlerts = this.db.getRiskAlerts();
    const allDependencies = this.db.getDependencies();
    const allDiscoveries = this.db.getDiscoveries();
    const allEvidence = this.db.getEvidence();

    const isEnterprise = !authCtx || authCtx.role.code === 'EXECUTIVE';
    const isDeptLead = authCtx?.role.code === 'DEPT_LEAD';
    const isSelfOnly = Boolean(authCtx) && !isEnterprise && !isDeptLead;
    const userDeptId = authCtx?.user.departmentId;
    const userId = authCtx?.user.id;

    // 1. Strict RBAC data scoping BEFORE provenance filtering
    const scopedAllProjects = isEnterprise
      ? allProjects
      : isDeptLead
        ? allProjects.filter((p) => p.departmentId === userDeptId)
        : allProjects.filter((p) => p.ownerId === userId || (userId ? p.memberIds.includes(userId) : false));

    const scopedAllWorkItems = isEnterprise
      ? allWorkItems
      : isDeptLead
        ? allWorkItems.filter((w) => w.departmentId === userDeptId)
        : allWorkItems.filter(
            (w) => w.ownerId === userId || (w.assigneeType === 'human' && w.assigneeId === userId)
          );

    const { effectiveIncludeDemo, provenance } = this.buildProvenance(
      scopedAllWorkItems,
      scopedAllProjects,
      Boolean(options?.includeDemo)
    );

    // 2. Apply data provenance filter (default: exclude demo seed data!)
    const projects = this.filterByOrigin(scopedAllProjects, effectiveIncludeDemo);
    const workItems = this.filterByOrigin(scopedAllWorkItems, effectiveIncludeDemo);
    const workItemIds = new Set(workItems.map((w) => w.id));
    const projectIds = new Set(projects.map((p) => p.id));

    const executions = this.filterByOrigin(allExecutions, effectiveIncludeDemo).filter((e) =>
      workItemIds.has(e.workItemId)
    );
    const riskAlerts = this.filterByOrigin(allRiskAlerts, effectiveIncludeDemo).filter((r) =>
      workItemIds.has(r.workItemId)
    );
    const dependencies = allDependencies.filter(
      (d) => workItemIds.has(d.fromWorkItemId) && workItemIds.has(d.toWorkItemId)
    );
    const discoveries = this.filterByOrigin(allDiscoveries, effectiveIncludeDemo).filter((d) => {
      if (isEnterprise) return true;
      if (isSelfOnly) return false;
      return (
        d.relatedWorkItemIds.some((id) => workItemIds.has(id)) ||
        (d.createdProjectId ? projectIds.has(d.createdProjectId) : false)
      );
    });
    const evidence = this.filterByOrigin(allEvidence, effectiveIncludeDemo).filter((ev) => {
      if (isEnterprise) return true;
      if (ev.relatedWorkItemId && workItemIds.has(ev.relatedWorkItemId)) return true;
      if (ev.relatedProjectId && projectIds.has(ev.relatedProjectId)) return true;
      return ev.createdBy === authCtx?.user.name;
    });

    const departments = isEnterprise
      ? allDepartments
      : isDeptLead
        ? allDepartments.filter((d) => d.id === userDeptId)
        : [];

    // Personal performance data isolation:
    // EXECUTIVE -> all users; DEPT_LEAD -> own dept users; MEMBER / INTEGRATION_ADMIN -> self ONLY
    const visibleUsersForPersonalMetrics = isEnterprise
      ? allUsers
      : isDeptLead
        ? allUsers.filter((u) => u.departmentId === userDeptId)
        : allUsers.filter((u) => u.id === userId);

    const validWorkItems = workItems.filter((w) => w.status !== '已取消');
    const activeItems = validWorkItems.filter((w) => w.status !== '已完成');
    const completedItems = validWorkItems.filter((w) => w.status === '已完成');
    const onTimeCompleted = completedItems.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
    const overdueItems = activeItems.filter((w) => isOverdue(w, today));

    // 1. Personal Value Contribution Ranking (strictly scoped)
    const personalRanking = visibleUsersForPersonalMetrics
      .map((u) => {
        const wl = getUserWorkload(u, validWorkItems);
        const dept = allDepartments.find((d) => d.id === u.departmentId);
        return {
          userId: u.id,
          userName: u.name,
          title: u.title,
          departmentId: u.departmentId,
          departmentName: dept?.name || u.departmentId,
          weeklyCapacityPoints: u.weeklyCapacityPoints,
          totalCount: wl.totalCount,
          completedCount: wl.completedCount,
          completedPoints: wl.completedPoints,
          activeCount: wl.activeCount,
          activePoints: wl.activePoints,
          highComplexityCount: wl.highComplexityCount,
          highComplexityCompletedCount: wl.highComplexityCompletedCount,
          loadPercent: wl.loadPercent,
          onTimeRate: wl.onTimeRate,
          agentCollabRate: wl.agentCollabRate,
          valueContributionScore: wl.valueContributionScore,
        };
      })
      .sort((a, b) => b.valueContributionScore - a.valueContributionScore);

    // 2. Department Efficiency Ranking (strictly scoped; empty for self-only roles)
    const deptUsersPool = isEnterprise ? allUsers : allUsers.filter((u) => u.departmentId === userDeptId);
    const departmentRanking = departments
      .map((d) => ({
        departmentId: d.id,
        departmentName: d.name,
        ...getDepartmentStats(d, validWorkItems, deptUsersPool, executions, today),
      }))
      .sort((a, b) => (b.efficiencyIndex ?? -1) - (a.efficiencyIndex ?? -1));

    // 3. Frequent Issue Distribution (from real scoped riskAlerts)
    const frequentIssues = getFrequentIssueDistribution(riskAlerts);

    // 4. Dynamic Top Business Issues aggregated directly from SQLite (replaces hardcoded JSX in AnalyticsView!)
    const dynamicBusinessIssues: Array<{
      id: string;
      sourceType: 'discovery' | 'risk' | 'overload';
      title: string;
      summary: string;
      severity: '高' | '中' | '低';
      relatedEntityId: string;
    }> = [];

    for (const d of discoveries.slice(0, 3)) {
      dynamicBusinessIssues.push({
        id: `dyn-disc-${d.id}`,
        sourceType: 'discovery',
        title: d.title,
        summary: `${d.problemSummary}（关联信号 ${d.relatedSignalIds.length} 条、任务 ${d.relatedWorkItemIds.length} 项，来源记录 ${d.id}）`,
        severity: d.priority === 'P0' ? '高' : d.priority === 'P1' ? '中' : '低',
        relatedEntityId: d.id,
      });
    }

    if (dynamicBusinessIssues.length < 3) {
      const topRisks = riskAlerts.filter((r) => r.status !== '已缓解').slice(0, 3 - dynamicBusinessIssues.length);
      for (const r of topRisks) {
        dynamicBusinessIssues.push({
          id: `dyn-risk-${r.id}`,
          sourceType: 'risk',
          title: r.title,
          summary: `${r.reason}（风险编号 ${r.id}，关联任务 ${r.workItemId}）`,
          severity: r.severity,
          relatedEntityId: r.workItemId,
        });
      }
    }

    if (dynamicBusinessIssues.length < 3) {
      const overloaded = personalRanking.filter((p) => p.loadPercent >= 100).slice(0, 3 - dynamicBusinessIssues.length);
      for (const p of overloaded) {
        dynamicBusinessIssues.push({
          id: `dyn-load-${p.userId}`,
          sourceType: 'overload',
          title: `单点负载过载预警：${p.userName}（${p.departmentName}）当前负载 ${p.loadPercent}%`,
          summary: `活跃复杂度点数 ${p.activePoints}/${p.weeklyCapacityPoints} pt（活跃任务 ${p.activeCount} 项），建议通过团队协作或 Agent 分担。`,
          severity: '高',
          relatedEntityId: p.userId,
        });
      }
    }

    // 5. Strategic Alignment & Deviation Tasks (hidden for self-only roles)
    const strategicGoals = isSelfOnly
      ? []
      : org.strategicGoals
          .filter(
            (goal) =>
              isEnterprise || goal.ownerDeptId === userDeptId || projects.some((p) => p.strategicGoalId === goal.id)
          )
          .map((goal) => {
            const linkedProjects = projects.filter((p) => p.strategicGoalId === goal.id);
            const linkedItems = validWorkItems.filter(
              (w) => w.projectId && linkedProjects.some((p) => p.id === w.projectId)
            );
            const done = linkedItems.filter((w) => w.status === '已完成').length;
            return {
              ...goal,
              projectCount: linkedProjects.length,
              taskCount: linkedItems.length,
              completedCount: done,
              progressPercent: linkedItems.length === 0 ? 0 : Math.round((done / linkedItems.length) * 100),
            };
          });

    const deviationTasks = getStrategicDeviationTasks(validWorkItems, projects, today).map((w) => ({
      id: w.id,
      title: w.title,
      priority: w.priority,
      status: w.status,
      dueDate: w.dueDate,
      departmentId: w.departmentId,
      reason: !w.projectId
        ? '未关联任何战略项目（存在战略偏离风险）'
        : w.status === '阻塞'
          ? '核心战略高优任务处于阻塞状态'
          : '核心战略高优任务已延期',
    }));

    // 6. Cross-Department Collaboration Bottlenecks (only visible within authorized scope)
    const crossDeptCollab = isEnterprise ? getCrossDeptCollaboration(projects, validWorkItems, departments, today) : [];
    const blockingBottlenecks = dependencies
      .filter((d) => d.type === 'blocks')
      .map((d) => {
        const from = validWorkItems.find((w) => w.id === d.fromWorkItemId);
        const to = validWorkItems.find((w) => w.id === d.toWorkItemId);
        if (!from || !to || from.status === '已完成') return null;
        return {
          dependencyId: d.id,
          blockerId: from.id,
          blockerTitle: from.title,
          blockerStatus: from.status,
          blockerDept: allDepartments.find((dp) => dp.id === from.departmentId)?.name || from.departmentId,
          blockedId: to.id,
          blockedTitle: to.title,
          blockedStatus: to.status,
          blockedDept: allDepartments.find((dp) => dp.id === to.departmentId)?.name || to.departmentId,
          crossDepartment: from.departmentId !== to.departmentId,
          note: d.note || '前置阻塞依赖未释放',
        };
      })
      .filter(Boolean);

    const execTotal = executions.length;
    const execSuccess = executions.filter((e) => e.status === '已完成' || e.status === '待验收').length;
    const completionRate =
      validWorkItems.length === 0 ? null : Math.round((completedItems.length / validWorkItems.length) * 100);
    const onTimeAcceptanceRate =
      completedItems.length === 0 ? null : Math.round((onTimeCompleted.length / completedItems.length) * 100);
    const agentSuccessRate = execTotal === 0 ? null : Math.round((execSuccess / execTotal) * 100);

    const valueBreakdown = VALUE_CATEGORIES.map((cat) => {
      const items = validWorkItems.filter((w) => w.businessValueCategory === cat);
      const done = items.filter((w) => w.status === '已完成').length;
      return {
        category: cat,
        total: items.length,
        done,
        sharePercent: validWorkItems.length === 0 ? 0 : Math.round((items.length / validWorkItems.length) * 100),
      };
    });

    const formulas: MetricFormulaTransparency[] = [
      {
        id: 'diag-personal-value',
        name: '个人价值贡献指数',
        formula: '已完成工作量点数 × 1.4 + (实测按期交付率 ?? 0) × 0.3 + 高复杂度完成任务数 × 10',
        currentValue: personalRanking[0] ? `最高 ${personalRanking[0].valueContributionScore}` : '暂无样本',
        inputsSummary: `统计范围：${visibleUsersForPersonalMetrics.length} 名授权可见成员，${validWorkItems.length} 项有效任务`,
        sourceTable: 'work_items, users',
        caveat: '无已完成任务时不代入静态历史按期率，严格按数据库实时完成记录计算。',
      },
      {
        id: 'diag-dept-eff',
        name: '部门综合效能指数',
        formula: '部门任务完成率 × 55% + (100 - 活跃任务延期率) × 30% + min(Agent协同任务数 × 10, 15)',
        currentValue:
          departmentRanking.length > 0 && departmentRanking[0].efficiencyIndex !== null
            ? `最高 ${departmentRanking[0].efficiencyIndex}`
            : '暂无样本',
        inputsSummary: `统计范围：${departments.length} 个授权可见部门`,
        sourceTable: 'work_items, executions, departments',
        caveat: '有效任务为 0 的部门显示为「暂无样本」，不输出虚假基准分。',
      },
      {
        id: 'diag-agent-success',
        name: 'Agent 执行成功率',
        formula: '(已完成 + 待验收) Agent 执行记录数 ÷ 执行记录总数 × 100%',
        currentValue: agentSuccessRate === null ? '暂无执行样本' : `${agentSuccessRate}%`,
        inputsSummary: `${execSuccess} ÷ ${execTotal}`,
        sourceTable: 'executions',
        caveat: '执行记录为 0 时返回「暂无执行样本」，绝不伪造 100%。',
      },
      {
        id: 'diag-strategic-deviation',
        name: '战略偏离任务判定',
        formula: '未关联战略项目的进行中任务 ∪ 处于阻塞/延期状态的 P0/P1 战略任务',
        currentValue: `${deviationTasks.length} 项`,
        inputsSummary: `基于 ${validWorkItems.length} 项有效任务与 ${projects.length} 个项目实时检出`,
        sourceTable: 'work_items, projects',
      },
    ];

    return {
      dashboard: 'diagnostics' as const,
      generatedAt: nowTimestamp(),
      serverDate: today,
      dataScope: isEnterprise ? ('enterprise' as const) : isDeptLead ? ('department' as const) : ('self' as const),
      dataProvenance: provenance,
      summary: {
        totalWorkItems: validWorkItems.length,
        completedCount: completedItems.length,
        activeCount: activeItems.length,
        overdueCount: overdueItems.length,
        completionRate,
        onTimeAcceptanceRate,
        agentSuccessRate,
        activeRiskCount: riskAlerts.filter((r) => r.status !== '已缓解').length,
        evidenceCount: evidence.length,
      },
      formulas,
      personalRanking,
      departmentRanking,
      frequentIssues,
      dynamicBusinessIssues,
      strategicGoals,
      deviationTasks,
      crossDeptCollab,
      blockingBottlenecks,
      valueBreakdown,
    };
  }

  public async generatePersonalSummaryWithLLM(
    userId: string,
    options?: { includeDemo?: boolean }
  ): Promise<PersonalSummaryReport> {
    const user = this.db.getUsers().find((u) => u.id === userId);
    if (!user) throw new Error(`未找到成员 ${userId}`);

    const allMyWorkItems = this.db
      .getWorkItems()
      .filter((w) => w.ownerId === userId || (w.assigneeType === 'human' && w.assigneeId === userId));
    const allMyProjects = this.db
      .getProjects()
      .filter((p) => p.ownerId === userId || p.memberIds.includes(userId));

    const { effectiveIncludeDemo, provenance } = this.buildProvenance(
      allMyWorkItems,
      allMyProjects,
      Boolean(options?.includeDemo)
    );

    const workItems = this.filterByOrigin(allMyWorkItems, effectiveIncludeDemo).filter((w) => w.status !== '已取消');
    const valueLedger = VALUE_CATEGORIES.map((cat) => {
      const items = workItems.filter((w) => w.businessValueCategory === cat);
      const done = items.filter((w) => w.status === '已完成');
      const onTime = done.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
      return {
        category: cat,
        completedCount: done.length,
        effortPoints: items.reduce((acc, w) => acc + w.effortPoints, 0),
        onTimeRate: done.length === 0 ? null : Math.round((onTime.length / done.length) * 100),
      };
    }).filter((row) => row.effortPoints > 0 || row.completedCount > 0);

    const llmRes = await this.llm.generateJson<{
      summaryText: string;
      highlights: string[];
      risksAndBlockers: string[];
      nextPriorities: string[];
    }>({
      systemInstruction:
        '你是 HAFlow 企业任务中枢的 AI 价值分析助手。请基于成员真实的工作事项记录，生成客观、数据化、可追溯的个人周期工作总结与下阶段行动重点，严禁捏造未在记录中出现的成果；当任务记录为 0 时请如实说明当前暂无工作事项记录。',
      userPrompt: `成员：${user.name}（${user.title}）
数据来源模式：${provenance.disclaimer}
关联工作事项列表（共 ${workItems.length} 项）：
${
  workItems.length === 0
    ? '（当前筛选范围内无工作事项记录）'
    : workItems
        .map(
          (w) =>
            `- ${w.id} [${w.status}][${w.priority}][${w.businessValueCategory}][${w.effortPoints}pt] ${w.title} | 截止:${w.dueDate} | 目标:${w.objective}`
        )
        .join('\n')
}`,
      responseSchema: PERSONAL_SUMMARY_SCHEMA,
    });

    return {
      userId,
      generatedAt: nowTimestamp(),
      periodLabel: provenance.containsDemoSeedData
        ? '演示预览样本（非真实经营结果）'
        : '当前周期（实时 SQLite 真实业务统计）',
      summaryText: llmRes.data.summaryText,
      highlights: llmRes.data.highlights || [],
      risksAndBlockers: llmRes.data.risksAndBlockers || [],
      nextPriorities: llmRes.data.nextPriorities || [],
      valueLedger,
      llmModel: llmRes.model,
      dataProvenance: provenance,
    };
  }
}
