import { Department, Execution, Project, RiskAlert, User, WorkItem } from '../types/domain';

export function getTodayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDaysStr(days: number, baseDate?: string): string {
  const d = baseDate ? new Date(`${baseDate}T00:00:00Z`) : new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isOverdue(wi: WorkItem, today = getTodayStr()): boolean {
  if (wi.status === '已完成' || wi.status === '已取消' || !wi.dueDate) return false;
  return wi.dueDate < today;
}

export function isDueToday(wi: WorkItem, today = getTodayStr()): boolean {
  if (wi.status === '已完成' || wi.status === '已取消' || !wi.dueDate) return false;
  return wi.dueDate === today;
}

export function isApproaching(wi: WorkItem, today = getTodayStr()): boolean {
  if (wi.status === '已完成' || wi.status === '已取消' || !wi.dueDate) return false;
  const horizon = addDaysStr(3, today);
  return wi.dueDate > today && wi.dueDate <= horizon;
}

export function getProjectProgress(projectId: string, workItems: WorkItem[], today = getTodayStr()) {
  const valid = workItems.filter((w) => w.projectId === projectId && w.status !== '已取消');
  const completed = valid.filter((w) => w.status === '已完成').length;
  const blocked = valid.filter((w) => w.status === '阻塞').length;
  const overdue = valid.filter((w) => isOverdue(w, today)).length;
  const percent = valid.length === 0 ? 0 : Math.round((completed / valid.length) * 100);
  return { total: valid.length, completed, blocked, overdue, percent };
}

export function getUserWorkload(user: User, workItems: WorkItem[]) {
  const active = workItems.filter(
    (w) =>
      w.status !== '已完成' &&
      w.status !== '已取消' &&
      ((w.assigneeType === 'human' && w.assigneeId === user.id) ||
        (w.ownerId === user.id && w.assigneeType === 'agent'))
  );
  const ownedOrAssigned = workItems.filter(
    (w) =>
      w.status !== '已取消' &&
      (w.ownerId === user.id || (w.assigneeType === 'human' && w.assigneeId === user.id))
  );
  const completed = ownedOrAssigned.filter((w) => w.status === '已完成');
  const onTimeCompleted = completed.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
  const agentAssisted = ownedOrAssigned.filter(
    (w) => w.assigneeType === 'agent' || w.subtasks.some((s) => s.assigneeType === 'agent')
  );
  const activePoints = active.reduce((acc, w) => acc + w.effortPoints, 0);
  const loadPercent = Math.round((activePoints / Math.max(user.weeklyCapacityPoints, 1)) * 100);
  const completedPoints = completed.reduce((acc, w) => acc + w.effortPoints, 0);
  const highComplexityCompletedCount = completed.filter((w) => w.complexity === '高').length;

  // Honest DB-only onTimeRate: NEVER substitute static historical seed rate or fake 100% when completed === 0
  const onTimeRate =
    completed.length === 0 ? null : Math.round((onTimeCompleted.length / completed.length) * 100);

  // Strictly matches disclosed formula:
  // 已完成工作量点数 × 1.4 + (实测按期交付率 ?? 0) × 0.3 + 高复杂度完成任务数 × 10
  const valueContributionScore = Math.round(
    completedPoints * 1.4 + (onTimeRate ?? 0) * 0.3 + highComplexityCompletedCount * 10
  );

  return {
    activeCount: active.length,
    activePoints,
    completedPoints,
    loadPercent,
    totalCount: ownedOrAssigned.length,
    completedCount: completed.length,
    onTimeCompletedCount: onTimeCompleted.length,
    onTimeRate,
    agentCollabCount: agentAssisted.length,
    agentCollabRate:
      ownedOrAssigned.length === 0 ? 0 : Math.round((agentAssisted.length / ownedOrAssigned.length) * 100),
    highComplexityCount: ownedOrAssigned.filter((w) => w.complexity === '高').length,
    highComplexityCompletedCount,
    valueContributionScore,
  };
}

export function getDepartmentStats(
  dept: Department,
  workItems: WorkItem[],
  users: User[],
  executions: Execution[],
  today = getTodayStr()
) {
  const deptItems = workItems.filter((w) => w.departmentId === dept.id && w.status !== '已取消');
  const activeItems = deptItems.filter((w) => w.status !== '已完成');
  const completedItems = deptItems.filter((w) => w.status === '已完成');
  const overdueItems = activeItems.filter((w) => isOverdue(w, today));
  const blockedItems = activeItems.filter((w) => w.status === '阻塞');
  const agentItems = deptItems.filter((w) => w.assigneeType === 'agent');
  const deptUsers = users.filter((u) => u.departmentId === dept.id);
  const deptExecs = executions.filter((ex) => deptItems.some((w) => w.id === ex.workItemId));

  const completionRate =
    deptItems.length === 0 ? 0 : Math.round((completedItems.length / deptItems.length) * 100);
  const overdueRate =
    activeItems.length === 0 ? 0 : Math.round((overdueItems.length / activeItems.length) * 100);

  // Honest DB-only efficiencyIndex: when department has 0 valid work items, return null instead of a fabricated 30
  const efficiencyIndex =
    deptItems.length === 0
      ? null
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(completionRate * 0.55 + (100 - overdueRate) * 0.3 + Math.min(agentItems.length * 10, 15))
          )
        );

  return {
    total: deptItems.length,
    active: activeItems.length,
    completed: completedItems.length,
    overdue: overdueItems.length,
    blocked: blockedItems.length,
    agentCount: agentItems.length,
    completionRate,
    overdueRate,
    efficiencyIndex,
    memberCount: deptUsers.length,
    executionCount: deptExecs.length,
  };
}

export function getCrossDeptCollaboration(
  projects: Project[],
  workItems: WorkItem[],
  departments: Department[],
  today = getTodayStr()
) {
  return projects.map((prj) => {
    const items = workItems.filter((w) => w.projectId === prj.id && w.status !== '已取消');
    const deptIds = Array.from(new Set(items.map((w) => w.departmentId)));
    const deptNames = deptIds.map((id) => departments.find((d) => d.id === id)?.name || id);
    const prog = getProjectProgress(prj.id, workItems, today);
    return {
      project: prj,
      involvedDepartments: deptNames,
      deptCount: deptNames.length,
      progress: prog,
    };
  });
}

export function getStrategicDeviationTasks(workItems: WorkItem[], projects: Project[], today = getTodayStr()) {
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  return workItems.filter((w) => {
    if (w.status === '已完成' || w.status === '已取消') return false;
    const unaligned = !w.projectId || !projectMap.get(w.projectId)?.strategicGoalId;
    const criticalRisk = (w.priority === 'P0' || w.priority === 'P1') && (isOverdue(w, today) || w.status === '阻塞');
    return unaligned || criticalRisk;
  });
}

export function getFrequentIssueDistribution(riskAlerts: RiskAlert[]) {
  const counts = new Map<string, { type: string; total: number; active: number }>();
  for (const r of riskAlerts) {
    const entry = counts.get(r.riskType) || { type: r.riskType, total: 0, active: 0 };
    entry.total += 1;
    if (r.status !== '已缓解') entry.active += 1;
    counts.set(r.riskType, entry);
  }
  return Array.from(counts.values()).sort((a, b) => b.total - a.total);
}
