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

export interface ProjectProgressSummary {
  total: number;
  completed: number;
  blocked: number;
  overdue: number;
  percent: number;
}

export interface UserWorkloadSummary {
  activeCount: number;
  activePoints: number;
  completedPoints: number;
  loadPercent: number;
  totalCount: number;
  completedCount: number;
  onTimeCompletedCount: number;
  onTimeRate: number | null;
  agentCollabCount: number;
  agentCollabRate: number;
  highComplexityCount: number;
  highComplexityCompletedCount: number;
  valueContributionScore: number;
}

export interface DepartmentStatsSummary {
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
}

function summarizeProjectItems(valid: WorkItem[], today: string): ProjectProgressSummary {
  let completed = 0;
  let blocked = 0;
  let overdue = 0;
  for (const w of valid) {
    if (w.status === '已完成') {
      completed += 1;
    } else {
      if (w.status === '阻塞') blocked += 1;
      if (w.dueDate && w.dueDate < today) overdue += 1;
    }
  }
  const total = valid.length;
  return {
    total,
    completed,
    blocked,
    overdue,
    percent: total === 0 ? 0 : Math.round((completed / total) * 100),
  };
}

export function getProjectProgress(projectId: string, workItems: WorkItem[], today = getTodayStr()): ProjectProgressSummary {
  const valid = workItems.filter((w) => w.projectId === projectId && w.status !== '已取消');
  return summarizeProjectItems(valid, today);
}

export function computeAllProjectProgress(
  projects: Project[],
  workItems: WorkItem[],
  today = getTodayStr()
): Map<string, ProjectProgressSummary> {
  const byProject = new Map<string, WorkItem[]>();
  for (const w of workItems) {
    if (!w.projectId || w.status === '已取消') continue;
    let bucket = byProject.get(w.projectId);
    if (!bucket) {
      bucket = [];
      byProject.set(w.projectId, bucket);
    }
    bucket.push(w);
  }
  const result = new Map<string, ProjectProgressSummary>();
  for (const p of projects) {
    result.set(p.id, summarizeProjectItems(byProject.get(p.id) || [], today));
  }
  return result;
}

function finalizeUserWorkload(
  user: User,
  acc: {
    activeCount: number;
    activePoints: number;
    totalCount: number;
    completedCount: number;
    completedPoints: number;
    onTimeCompletedCount: number;
    agentCollabCount: number;
    highComplexityCount: number;
    highComplexityCompletedCount: number;
  }
): UserWorkloadSummary {
  const onTimeRate = acc.completedCount === 0 ? null : Math.round((acc.onTimeCompletedCount / acc.completedCount) * 100);
  return {
    activeCount: acc.activeCount,
    activePoints: acc.activePoints,
    completedPoints: acc.completedPoints,
    loadPercent: Math.round((acc.activePoints / Math.max(user.weeklyCapacityPoints, 1)) * 100),
    totalCount: acc.totalCount,
    completedCount: acc.completedCount,
    onTimeCompletedCount: acc.onTimeCompletedCount,
    onTimeRate,
    agentCollabCount: acc.agentCollabCount,
    agentCollabRate: acc.totalCount === 0 ? 0 : Math.round((acc.agentCollabCount / acc.totalCount) * 100),
    highComplexityCount: acc.highComplexityCount,
    highComplexityCompletedCount: acc.highComplexityCompletedCount,
    valueContributionScore: Math.round(acc.completedPoints * 1.4 + (onTimeRate ?? 0) * 0.3 + acc.highComplexityCompletedCount * 10),
  };
}

export function computeAllUserWorkloads(users: User[], workItems: WorkItem[]): Map<string, UserWorkloadSummary> {
  type Acc = {
    activeCount: number;
    activePoints: number;
    totalCount: number;
    completedCount: number;
    completedPoints: number;
    onTimeCompletedCount: number;
    agentCollabCount: number;
    highComplexityCount: number;
    highComplexityCompletedCount: number;
  };
  const emptyAcc = (): Acc => ({
    activeCount: 0,
    activePoints: 0,
    totalCount: 0,
    completedCount: 0,
    completedPoints: 0,
    onTimeCompletedCount: 0,
    agentCollabCount: 0,
    highComplexityCount: 0,
    highComplexityCompletedCount: 0,
  });
  const accMap = new Map<string, Acc>();
  for (const u of users) accMap.set(u.id, emptyAcc());

  for (const w of workItems) {
    if (w.status === '已取消') continue;
    const isCompleted = w.status === '已完成';
    const isActive = !isCompleted;
    const isOnTime = isCompleted && (!w.completedAt || w.completedAt <= w.dueDate);
    const isHigh = w.complexity === '高';
    const isAgentCollab = w.assigneeType === 'agent' || w.subtasks.some((s) => s.assigneeType === 'agent');
    const humanAssigneeId = w.assigneeType === 'human' ? w.assigneeId : null;

    // Active workload: human assignee OR owner of agent-assigned item
    if (isActive) {
      const activeTargetId = humanAssigneeId || (w.assigneeType === 'agent' ? w.ownerId : null);
      if (activeTargetId) {
        const a = accMap.get(activeTargetId);
        if (a) {
          a.activeCount += 1;
          a.activePoints += w.effortPoints;
        }
      }
    }

    // Owned or human-assigned items (avoid double-counting when ownerId === assigneeId)
    const addOwnedOrAssigned = (uid: string | null) => {
      if (!uid) return;
      const a = accMap.get(uid);
      if (!a) return;
      a.totalCount += 1;
      if (isAgentCollab) a.agentCollabCount += 1;
      if (isHigh) a.highComplexityCount += 1;
      if (isCompleted) {
        a.completedCount += 1;
        a.completedPoints += w.effortPoints;
        if (isOnTime) a.onTimeCompletedCount += 1;
        if (isHigh) a.highComplexityCompletedCount += 1;
      }
    };
    addOwnedOrAssigned(w.ownerId);
    if (humanAssigneeId && humanAssigneeId !== w.ownerId) {
      addOwnedOrAssigned(humanAssigneeId);
    }
  }

  const out = new Map<string, UserWorkloadSummary>();
  for (const u of users) {
    out.set(u.id, finalizeUserWorkload(u, accMap.get(u.id) || emptyAcc()));
  }
  return out;
}

export function getUserWorkload(user: User, workItems: WorkItem[]): UserWorkloadSummary {
  return computeAllUserWorkloads([user], workItems).get(user.id)!;
}

export function computeAllDepartmentStats(
  departments: Department[],
  workItems: WorkItem[],
  users: User[],
  executions: Execution[],
  today = getTodayStr()
): Map<string, DepartmentStatsSummary> {
  type DeptAcc = {
    total: number;
    active: number;
    completed: number;
    overdue: number;
    blocked: number;
    agentCount: number;
    memberCount: number;
    executionCount: number;
  };
  const accMap = new Map<string, DeptAcc>();
  for (const d of departments) {
    accMap.set(d.id, { total: 0, active: 0, completed: 0, overdue: 0, blocked: 0, agentCount: 0, memberCount: 0, executionCount: 0 });
  }
  const wiDeptById = new Map<string, string>();

  for (const w of workItems) {
    if (w.status === '已取消') continue;
    const acc = accMap.get(w.departmentId);
    if (!acc) continue;
    wiDeptById.set(w.id, w.departmentId);
    acc.total += 1;
    if (w.assigneeType === 'agent') acc.agentCount += 1;
    if (w.status === '已完成') {
      acc.completed += 1;
    } else {
      acc.active += 1;
      if (w.status === '阻塞') acc.blocked += 1;
      if (w.dueDate && w.dueDate < today) acc.overdue += 1;
    }
  }

  for (const u of users) {
    const acc = accMap.get(u.departmentId);
    if (acc) acc.memberCount += 1;
  }

  for (const ex of executions) {
    const deptId = wiDeptById.get(ex.workItemId);
    if (deptId) {
      const acc = accMap.get(deptId);
      if (acc) acc.executionCount += 1;
    }
  }

  const result = new Map<string, DepartmentStatsSummary>();
  for (const d of departments) {
    const acc = accMap.get(d.id)!;
    const completionRate = acc.total === 0 ? 0 : Math.round((acc.completed / acc.total) * 100);
    const overdueRate = acc.active === 0 ? 0 : Math.round((acc.overdue / acc.active) * 100);
    const efficiencyIndex = acc.total === 0
      ? null
      : Math.max(0, Math.min(100, Math.round(completionRate * 0.55 + (100 - overdueRate) * 0.3 + Math.min(acc.agentCount * 10, 15))));
    result.set(d.id, {
      total: acc.total,
      active: acc.active,
      completed: acc.completed,
      overdue: acc.overdue,
      blocked: acc.blocked,
      agentCount: acc.agentCount,
      completionRate,
      overdueRate,
      efficiencyIndex,
      memberCount: acc.memberCount,
      executionCount: acc.executionCount,
    });
  }
  return result;
}

export function getDepartmentStats(dept: Department, workItems: WorkItem[], users: User[], executions: Execution[], today = getTodayStr()): DepartmentStatsSummary {
  return computeAllDepartmentStats([dept], workItems, users, executions, today).get(dept.id)!;
}

export function getCrossDeptCollaboration(projects: Project[], workItems: WorkItem[], departments: Department[], today = getTodayStr()) {
  const deptNameById = new Map(departments.map((d) => [d.id, d.name]));
  const itemsByProject = new Map<string, WorkItem[]>();
  for (const w of workItems) {
    if (!w.projectId || w.status === '已取消') continue;
    let bucket = itemsByProject.get(w.projectId);
    if (!bucket) {
      bucket = [];
      itemsByProject.set(w.projectId, bucket);
    }
    bucket.push(w);
  }
  return projects.map((prj) => {
    const items = itemsByProject.get(prj.id) || [];
    const deptIds = new Set<string>();
    for (const w of items) deptIds.add(w.departmentId);
    const deptNames = Array.from(deptIds, (id) => deptNameById.get(id) || id);
    return {
      project: prj,
      involvedDepartments: deptNames,
      deptCount: deptNames.length,
      progress: summarizeProjectItems(items, today),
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
