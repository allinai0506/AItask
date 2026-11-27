import { Schema, Type } from '@google/genai';
import { PersonalSummaryReport } from '../../src/types/domain';
import {
  getCrossDeptCollaboration,
  getDepartmentStats,
  getFrequentIssueDistribution,
  getStrategicDeviationTasks,
  getUserWorkload,
  isOverdue,
} from '../../src/utils/metrics';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp } from '../db/seedBootstrap';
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

export class AnalyticsService {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient
  ) {}

  public getDiagnosticsSnapshot(authCtx?: { user: { id: string; departmentId: string }; role: { code: string } }) {
    const org = this.db.getOrganization();
    const allDepartments = this.db.getDepartments();
    const allUsers = this.db.getUsers();
    const allProjects = this.db.getProjects();
    const allWorkItems = this.db.getWorkItems();
    const allExecutions = this.db.getExecutions();
    const allRiskAlerts = this.db.getRiskAlerts();
    const allDependencies = this.db.getDependencies();

    const isEnterprise = !authCtx || authCtx.role.code === 'EXECUTIVE';
    const isDeptLead = authCtx?.role.code === 'DEPT_LEAD';
    const userDeptId = authCtx?.user.departmentId;

    const departments = isEnterprise
      ? allDepartments
      : allDepartments.filter((d) => d.id === userDeptId);
    const projects = isEnterprise
      ? allProjects
      : allProjects.filter((p) => p.departmentId === userDeptId);
    const workItems = isEnterprise
      ? allWorkItems
      : allWorkItems.filter((w) => w.departmentId === userDeptId);
    const workItemIds = new Set(workItems.map((w) => w.id));
    const executions = isEnterprise
      ? allExecutions
      : allExecutions.filter((e) => workItemIds.has(e.workItemId));
    const riskAlerts = isEnterprise
      ? allRiskAlerts
      : allRiskAlerts.filter((r) => workItemIds.has(r.workItemId));
    const dependencies = isEnterprise
      ? allDependencies
      : allDependencies.filter((d) => workItemIds.has(d.fromWorkItemId) && workItemIds.has(d.toWorkItemId));

    // Personal performance data isolation:
    // EXECUTIVE -> all users; DEPT_LEAD -> own dept users; MEMBER / INTEGRATION_ADMIN -> self ONLY
    const visibleUsersForPersonalMetrics = isEnterprise
      ? allUsers
      : isDeptLead
        ? allUsers.filter((u) => u.departmentId === userDeptId)
        : allUsers.filter((u) => u.id === authCtx?.user.id);

    const activeItems = workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消');
    const completedItems = workItems.filter((w) => w.status === '已完成');
    const overdueItems = activeItems.filter((w) => isOverdue(w));

    // 1. Personal Value Contribution Ranking (strictly scoped)
    const personalRanking = visibleUsersForPersonalMetrics
      .map((u) => {
        const wl = getUserWorkload(u, workItems);
        const dept = allDepartments.find((d) => d.id === u.departmentId);
        return {
          userId: u.id,
          userName: u.name,
          title: u.title,
          departmentId: u.departmentId,
          departmentName: dept?.name || u.departmentId,
          completedCount: wl.completedCount,
          completedPoints: wl.completedPoints,
          activeCount: wl.activeCount,
          loadPercent: wl.loadPercent,
          onTimeRate: wl.onTimeRate,
          agentCollabRate: wl.agentCollabRate,
          valueContributionScore: wl.valueContributionScore,
        };
      })
      .sort((a, b) => b.valueContributionScore - a.valueContributionScore);

    // 2. Department Efficiency Ranking (strictly scoped)
    const deptUsersPool = isEnterprise ? allUsers : allUsers.filter((u) => u.departmentId === userDeptId);
    const departmentRanking = departments
      .map((d) => ({
        departmentId: d.id,
        departmentName: d.name,
        ...getDepartmentStats(d, workItems, deptUsersPool, executions),
      }))
      .sort((a, b) => b.efficiencyIndex - a.efficiencyIndex);

    // 3. Frequent Issue Distribution
    const frequentIssues = getFrequentIssueDistribution(riskAlerts);

    // 4. Strategic Alignment & Deviation Tasks
    const strategicGoals = org.strategicGoals
      .filter((goal) => isEnterprise || goal.ownerDeptId === userDeptId || projects.some((p) => p.strategicGoalId === goal.id))
      .map((goal) => {
        const linkedProjects = projects.filter((p) => p.strategicGoalId === goal.id);
        const linkedItems = workItems.filter(
          (w) => w.status !== '已取消' && w.projectId && linkedProjects.some((p) => p.id === w.projectId)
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

    const deviationTasks = getStrategicDeviationTasks(workItems, projects).map((w) => ({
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

    // 5. Cross-Department Collaboration Bottlenecks (only visible within authorized scope)
    const crossDeptCollab = isEnterprise ? getCrossDeptCollaboration(projects, workItems, departments) : [];
    const blockingBottlenecks = dependencies
      .filter((d) => d.type === 'blocks')
      .map((d) => {
        const from = workItems.find((w) => w.id === d.fromWorkItemId);
        const to = workItems.find((w) => w.id === d.toWorkItemId);
        if (!from || !to || from.status === '已完成') return null;
        return {
          dependencyId: d.id,
          blockerId: from.id,
          blockerTitle: from.title,
          blockerDept: allDepartments.find((dp) => dp.id === from.departmentId)?.name || from.departmentId,
          blockedId: to.id,
          blockedTitle: to.title,
          blockedDept: allDepartments.find((dp) => dp.id === to.departmentId)?.name || to.departmentId,
          crossDepartment: from.departmentId !== to.departmentId,
          note: d.note || '前置阻塞依赖未释放',
        };
      })
      .filter(Boolean);

    const execTotal = executions.length;
    const execSuccess = executions.filter((e) => e.status === '已完成' || e.status === '待验收').length;

    return {
      generatedAt: nowTimestamp(),
      dataScope: isEnterprise ? 'enterprise' : isDeptLead ? 'department' : 'self',
      summary: {
        totalWorkItems: workItems.filter((w) => w.status !== '已取消').length,
        completedCount: completedItems.length,
        activeCount: activeItems.length,
        overdueCount: overdueItems.length,
        completionRate:
          workItems.length === 0 ? 0 : Math.round((completedItems.length / Math.max(workItems.length, 1)) * 100),
        agentSuccessRate: execTotal === 0 ? 100 : Math.round((execSuccess / execTotal) * 100),
        activeRiskCount: riskAlerts.filter((r) => r.status !== '已缓解').length,
      },
      formulas: [
        {
          name: '个人价值贡献指数',
          formula: '已完成工作量点数 × 1.4 + 按期交付率 × 0.3 + 高复杂度完成任务数 × 10',
        },
        {
          name: '部门综合效能指数',
          formula: '部门任务完成率 × 55% + (100 - 活跃任务延期率) × 30% + min(Agent协同任务数 × 10, 15)',
        },
        {
          name: '战略偏离任务判定',
          formula: '未关联战略项目的进行中任务 ∪ 处于阻塞/延期状态的 P0/P1 战略任务',
        },
      ],
      personalRanking,
      departmentRanking,
      frequentIssues,
      strategicGoals,
      deviationTasks,
      crossDeptCollab,
      blockingBottlenecks,
    };
  }

  public async generatePersonalSummaryWithLLM(userId: string): Promise<PersonalSummaryReport> {
    const user = this.db.getUsers().find((u) => u.id === userId);
    if (!user) throw new Error(`未找到成员 ${userId}`);

    const workItems = this.db.getWorkItems().filter(
      (w) =>
        w.status !== '已取消' &&
        (w.ownerId === userId || (w.assigneeType === 'human' && w.assigneeId === userId))
    );
    const categories = ['营收增长', '客户留存', '研发效能', '合规风控', '成本优化'] as const;
    const valueLedger = categories
      .map((cat) => {
        const items = workItems.filter((w) => w.businessValueCategory === cat);
        const done = items.filter((w) => w.status === '已完成');
        const onTime = done.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
        return {
          category: cat,
          completedCount: done.length,
          effortPoints: items.reduce((acc, w) => acc + w.effortPoints, 0),
          onTimeRate: done.length === 0 ? 100 : Math.round((onTime.length / done.length) * 100),
        };
      })
      .filter((row) => row.effortPoints > 0 || row.completedCount > 0);

    const llmRes = await this.llm.generateJson<{
      summaryText: string;
      highlights: string[];
      risksAndBlockers: string[];
      nextPriorities: string[];
    }>({
      systemInstruction:
        '你是 HAFlow 企业任务中枢的 AI 价值分析助手。请基于成员真实的工作事项记录，生成客观、数据化、可追溯的个人周期工作总结与下阶段行动重点，严禁捏造未在记录中出现的成果。',
      userPrompt: `成员：${user.name}（${user.title}，历史按期率 ${user.historicalOnTimeRate ?? 92}%）
关联工作事项列表（共 ${workItems.length} 项）：
${workItems
  .map(
    (w) =>
      `- ${w.id} [${w.status}][${w.priority}][${w.businessValueCategory}][${w.effortPoints}pt] ${w.title} | 截止:${w.dueDate} | 目标:${w.objective}`
  )
  .join('\n')}`,
      responseSchema: PERSONAL_SUMMARY_SCHEMA,
    });

    return {
      userId,
      generatedAt: nowTimestamp(),
      periodLabel: '当前周期（实时数据库统计）',
      summaryText: llmRes.data.summaryText,
      highlights: llmRes.data.highlights || [],
      risksAndBlockers: llmRes.data.risksAndBlockers || [],
      nextPriorities: llmRes.data.nextPriorities || [],
      valueLedger,
      llmModel: llmRes.model,
    };
  }
}
