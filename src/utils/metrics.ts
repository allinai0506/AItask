import { Department, Execution, Project, RiskAlert, User, WorkItem } from '../types/domain';

export const getTodayStr = (): string => new Date().toISOString().slice(0, 10);

export function addDaysStr(days: number, baseDate?: string): string {
  const d = baseDate ? new Date(`${baseDate}T00:00:00Z`) : new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const isActiveDated = (wi: WorkItem) => wi.status !== '已完成' && wi.status !== '已取消' && Boolean(wi.dueDate);
export const isOverdue = (wi: WorkItem, today = getTodayStr()): boolean => isActiveDated(wi) && wi.dueDate < today;
export const isDueToday = (wi: WorkItem, today = getTodayStr()): boolean => isActiveDated(wi) && wi.dueDate === today;
export const isApproaching = (wi: WorkItem, today = getTodayStr()): boolean => isActiveDated(wi) && wi.dueDate > today && wi.dueDate <= addDaysStr(3, today);

export function getProjectProgress(projectId: string, workItems: WorkItem[], today = getTodayStr()) {
  const valid = workItems.filter((w) => w.projectId === projectId && w.status !== '已取消');
  const completed = valid.filter((w) => w.status === '已完成').length;
  return {
    total: valid.length,
    completed,
    blocked: valid.filter((w) => w.status === '阻塞').length,
    overdue: valid.filter((w) => isOverdue(w, today)).length,
    percent: valid.length === 0 ? 0 : Math.round((completed / valid.length) * 100),
  };
}

export function getUserWorkload(user: User, workItems: WorkItem[]) {
  const active = workItems.filter(
    (w) => w.status !== '已完成' && w.status !== '已取消' &&
      ((w.assigneeType === 'human' && w.assigneeId === user.id) || (w.ownerId === user.id && w.assigneeType === 'agent'))
  );
  const ownedOrAssigned = workItems.filter(
    (w) => w.status !== '已取消' && (w.ownerId === user.id || (w.assigneeType === 'human' && w.assigneeId === user.id))
  );
  const completed = ownedOrAssigned.filter((w) => w.status === '已完成');
  const onTimeCompleted = completed.filter((w) => !w.completedAt || w.completedAt <= w.dueDate);
  const agentAssisted = ownedOrAssigned.filter((w) => w.assigneeType === 'agent' || w.subtasks.some((s) => s.assigneeType === 'agent'));
  const activePoints = active.reduce((acc, w) => acc + w.effortPoints, 0);
  const completedPoints = completed.reduce((acc, w) => acc + w.effortPoints, 0);
  const highComplexityCompletedCount = completed.filter((w) => w.complexity === '高').length;
  const onTimeRate = completed.length === 0 ? null : Math.round((onTimeCompleted.length / completed.length) * 100);

  return {
    activeCount: active.length,
    activePoints,
    completedPoints,
    loadPercent: Math.round((activePoints / Math.max(user.weeklyCapacityPoints, 1)) * 100),
    totalCount: ownedOrAssigned.length,
    completedCount: completed.length,
    onTimeCompletedCount: onTimeCompleted.length,
    onTimeRate,
    agentCollabCount: agentAssisted.length,
    agentCollabRate: ownedOrAssigned.length === 0 ? 0 : Math.round((agentAssisted.length / ownedOrAssigned.length) * 100),
    highComplexityCount: ownedOrAssigned.filter((w) => w.complexity === '高').length,
    highComplexityCompletedCount,
    valueContributionScore: Math.round(completedPoints * 1.4 + (onTimeRate ?? 0) * 0.3 + highComplexityCompletedCount * 10),
  };
}

export function getDepartmentStats(dept: Department, workItems: WorkItem[], users: User[], executions: Execution[], today = getTodayStr()) {
  const deptItems = workItems.filter((w) => w.departmentId === dept.id && w.status !== '已取消');
  const activeItems = deptItems.filter((w) => w.status !== '已完成');
  const completedItems = deptItems.filter((w) => w.status === '已完成');
  const overdueItems = activeItems.filter((w) => isOverdue(w, today));
  const agentItems = deptItems.filter((w) => w.assigneeType === 'agent');
  const completionRate = deptItems.length === 0 ? 0 : Math.round((completedItems.length / deptItems.length) * 100);
  const overdueRate = activeItems.length === 0 ? 0 : Math.round((overdueItems.length / activeItems.length) * 100);
  const efficiencyIndex = deptItems.length === 0
    ? null
    : Math.max(0, Math.min(100, Math.round(completionRate * 0.55 + (100 - overdueRate) * 0.3 + Math.min(agentItems.length * 10, 15))));

  return {
    total: deptItems.length,
    active: activeItems.length,
    completed: completedItems.length,
    overdue: overdueItems.length,
    blocked: activeItems.filter((w) => w.status === '阻塞').length,
    agentCount: agentItems.length,
    completionRate,
    overdueRate,
    efficiencyIndex,
    memberCount: users.filter((u) => u.departmentId === dept.id).length,
    executionCount: executions.filter((ex) => deptItems.some((w) => w.id === ex.workItemId)).length,
  };
}

export function getCrossDeptCollaboration(projects: Project[], workItems: WorkItem[], departments: Department[], today = getTodayStr()) {
  return projects.map((prj) => {
    const items = workItems.filter((w) => w.projectId === prj.id && w.status !== '已取消');
    const deptNames = Array.from(new Set(items.map((w) => w.departmentId))).map((id) => departments.find((d) => d.id === id)?.name || id);
    return { project: prj, involvedDepartments: deptNames, deptCount: deptNames.length, progress: getProjectProgress(prj.id, workItems, today) };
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
