import { Project, TaskDependency, WorkItem } from '../../../types/domain';
import { getTodayStr, isOverdue } from '../../../utils/metrics';

export type GanttZoom = 'day' | 'week' | 'month' | 'quarter';

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(val?: string | null): val is string {
  if (!val || !ISO_DATE_RE.test(val)) return false;
  const ms = Date.parse(`${val}T00:00:00Z`);
  return Number.isFinite(ms);
}

export function parseUtcDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addUtcDays(iso: string, days: number): string {
  const dt = parseUtcDate(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcDate(dt);
}

export function diffDays(fromIso: string, toIso: string): number {
  const a = parseUtcDate(fromIso).getTime();
  const b = parseUtcDate(toIso).getTime();
  return Math.round((b - a) / 86400000);
}

export function getDayWidth(zoom: GanttZoom): number {
  switch (zoom) {
    case 'day':
      return 34;
    case 'week':
      return 16;
    case 'month':
      return 6.5;
    case 'quarter':
      return 2.6;
  }
}

export interface TimelineWindow {
  startIso: string;
  endIso: string;
  totalDays: number;
  dayWidth: number;
  totalWidth: number;
}

export function computeTimelineWindow(
  dateStrings: Array<string | null | undefined>,
  zoom: GanttZoom,
  today = getTodayStr()
): TimelineWindow {
  const valid = dateStrings.filter(isValidIsoDate);
  let minIso = today;
  let maxIso = today;
  for (const d of valid) {
    if (d < minIso) minIso = d;
    if (d > maxIso) maxIso = d;
  }

  // Pad cleanly around min/max depending on zoom
  const padBefore = zoom === 'day' ? 5 : zoom === 'week' ? 10 : zoom === 'month' ? 20 : 40;
  const padAfter = zoom === 'day' ? 10 : zoom === 'week' ? 18 : zoom === 'month' ? 35 : 60;

  let startIso = addUtcDays(minIso, -padBefore);
  let endIso = addUtcDays(maxIso, padAfter);

  // Align startIso to Monday (week) or 1st of month (month/quarter) for clean tick headers
  const startDt = parseUtcDate(startIso);
  if (zoom === 'week') {
    const dow = startDt.getUTCDay(); // 0=Sun..6=Sat
    const offset = dow === 0 ? -6 : 1 - dow;
    startDt.setUTCDate(startDt.getUTCDate() + offset);
    startIso = formatUtcDate(startDt);
  } else if (zoom === 'month') {
    startDt.setUTCDate(1);
    startIso = formatUtcDate(startDt);
  } else if (zoom === 'quarter') {
    const qMonth = Math.floor(startDt.getUTCMonth() / 3) * 3;
    startDt.setUTCMonth(qMonth, 1);
    startIso = formatUtcDate(startDt);
  }

  // Ensure minimum readable span
  const minSpan = zoom === 'day' ? 28 : zoom === 'week' ? 63 : zoom === 'month' ? 150 : 300;
  if (diffDays(startIso, endIso) < minSpan) {
    endIso = addUtcDays(startIso, minSpan);
  }

  const totalDays = Math.max(1, diffDays(startIso, endIso) + 1);
  const dayWidth = getDayWidth(zoom);
  return {
    startIso,
    endIso,
    totalDays,
    dayWidth,
    totalWidth: Math.round(totalDays * dayWidth),
  };
}

export interface TimelineTick {
  key: string;
  label: string;
  subLabel?: string;
  left: number;
  width: number;
  isWeekend?: boolean;
  isToday?: boolean;
}

export interface TimelineHeaderModel {
  topTicks: TimelineTick[];
  bottomTicks: TimelineTick[];
  gridLines: Array<{ left: number; isMajor?: boolean }>;
}

const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

export function buildTimelineHeaders(win: TimelineWindow, zoom: GanttZoom, today = getTodayStr()): TimelineHeaderModel {
  const topTicks: TimelineTick[] = [];
  const bottomTicks: TimelineTick[] = [];
  const gridLines: Array<{ left: number; isMajor?: boolean }> = [];

  if (zoom === 'day') {
    // Top: YYYY年M月, Bottom: D + weekday
    let curMonthKey = '';
    let monthStartIdx = 0;
    for (let i = 0; i < win.totalDays; i++) {
      const iso = addUtcDays(win.startIso, i);
      const dt = parseUtcDate(iso);
      const y = dt.getUTCFullYear();
      const m = dt.getUTCMonth() + 1;
      const d = dt.getUTCDate();
      const dow = dt.getUTCDay();
      const monthKey = `${y}-${m}`;

      if (monthKey !== curMonthKey) {
        if (curMonthKey) {
          topTicks.push({
            key: `m-${curMonthKey}`,
            label: `${curMonthKey.split('-')[0]}年${curMonthKey.split('-')[1]}月`,
            left: monthStartIdx * win.dayWidth,
            width: (i - monthStartIdx) * win.dayWidth,
          });
        }
        curMonthKey = monthKey;
        monthStartIdx = i;
      }

      const left = i * win.dayWidth;
      bottomTicks.push({
        key: iso,
        label: String(d),
        subLabel: WEEKDAY_ZH[dow],
        left,
        width: win.dayWidth,
        isWeekend: dow === 0 || dow === 6,
        isToday: iso === today,
      });
      gridLines.push({ left, isMajor: dow === 1 });
    }
    if (curMonthKey) {
      topTicks.push({
        key: `m-${curMonthKey}`,
        label: `${curMonthKey.split('-')[0]}年${curMonthKey.split('-')[1]}月`,
        left: monthStartIdx * win.dayWidth,
        width: (win.totalDays - monthStartIdx) * win.dayWidth,
      });
    }
    return { topTicks, bottomTicks, gridLines };
  }

  if (zoom === 'week') {
    // Top: YYYY年M月, Bottom: Monday M/D (7-day chunks)
    let curMonthKey = '';
    let monthStartIdx = 0;
    for (let i = 0; i < win.totalDays; i++) {
      const iso = addUtcDays(win.startIso, i);
      const dt = parseUtcDate(iso);
      const monthKey = `${dt.getUTCFullYear()}-${dt.getUTCMonth() + 1}`;
      if (monthKey !== curMonthKey) {
        if (curMonthKey) {
          topTicks.push({
            key: `m-${curMonthKey}`,
            label: `${curMonthKey.split('-')[0]}年${curMonthKey.split('-')[1]}月`,
            left: monthStartIdx * win.dayWidth,
            width: (i - monthStartIdx) * win.dayWidth,
          });
        }
        curMonthKey = monthKey;
        monthStartIdx = i;
      }
    }
    if (curMonthKey) {
      topTicks.push({
        key: `m-${curMonthKey}`,
        label: `${curMonthKey.split('-')[0]}年${curMonthKey.split('-')[1]}月`,
        left: monthStartIdx * win.dayWidth,
        width: (win.totalDays - monthStartIdx) * win.dayWidth,
      });
    }

    for (let i = 0; i < win.totalDays; i += 7) {
      const iso = addUtcDays(win.startIso, i);
      const dt = parseUtcDate(iso);
      const span = Math.min(7, win.totalDays - i);
      const left = i * win.dayWidth;
      bottomTicks.push({
        key: `w-${iso}`,
        label: `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`,
        left,
        width: span * win.dayWidth,
      });
      gridLines.push({ left, isMajor: dt.getUTCDate() <= 7 });
    }
    return { topTicks, bottomTicks, gridLines };
  }

  if (zoom === 'month') {
    // Top: YYYY年, Bottom: M月
    let cursor = parseUtcDate(win.startIso);
    const endDt = parseUtcDate(win.endIso);
    let curYear = -1;
    let yearStartLeft = 0;

    while (cursor <= endDt) {
      const y = cursor.getUTCFullYear();
      const m = cursor.getUTCMonth();
      const monthStartIso = formatUtcDate(cursor);
      const nextMonth = new Date(Date.UTC(y, m + 1, 1));
      const nextMonthIso = formatUtcDate(nextMonth);

      const startOffset = Math.max(0, diffDays(win.startIso, monthStartIso));
      const endOffset = Math.min(win.totalDays, diffDays(win.startIso, nextMonthIso));
      const left = startOffset * win.dayWidth;
      const width = Math.max(0, (endOffset - startOffset) * win.dayWidth);

      if (y !== curYear) {
        if (curYear !== -1) {
          topTicks.push({
            key: `y-${curYear}`,
            label: `${curYear}年`,
            left: yearStartLeft,
            width: left - yearStartLeft,
          });
        }
        curYear = y;
        yearStartLeft = left;
      }

      if (width > 0) {
        bottomTicks.push({
          key: `mo-${y}-${m + 1}`,
          label: `${m + 1}月`,
          left,
          width,
        });
        gridLines.push({ left, isMajor: m === 0 });
      }
      cursor = nextMonth;
    }
    if (curYear !== -1) {
      topTicks.push({
        key: `y-${curYear}`,
        label: `${curYear}年`,
        left: yearStartLeft,
        width: win.totalWidth - yearStartLeft,
      });
    }
    return { topTicks, bottomTicks, gridLines };
  }

  // Quarter view: Top YYYY年, Bottom Q1..Q4
  let cursor = parseUtcDate(win.startIso);
  const endDt = parseUtcDate(win.endIso);
  let curYear = -1;
  let yearStartLeft = 0;

  while (cursor <= endDt) {
    const y = cursor.getUTCFullYear();
    const q = Math.floor(cursor.getUTCMonth() / 3);
    const qStart = new Date(Date.UTC(y, q * 3, 1));
    const qNext = new Date(Date.UTC(y, (q + 1) * 3, 1));

    const startOffset = Math.max(0, diffDays(win.startIso, formatUtcDate(qStart)));
    const endOffset = Math.min(win.totalDays, diffDays(win.startIso, formatUtcDate(qNext)));
    const left = startOffset * win.dayWidth;
    const width = Math.max(0, (endOffset - startOffset) * win.dayWidth);

    if (y !== curYear) {
      if (curYear !== -1) {
        topTicks.push({
          key: `y-${curYear}`,
          label: `${curYear}年`,
          left: yearStartLeft,
          width: left - yearStartLeft,
        });
      }
      curYear = y;
      yearStartLeft = left;
    }

    if (width > 0) {
      bottomTicks.push({
        key: `q-${y}-${q + 1}`,
        label: `Q${q + 1}`,
        left,
        width,
      });
      gridLines.push({ left, isMajor: q === 0 });
    }
    cursor = qNext;
  }
  if (curYear !== -1) {
    topTicks.push({
      key: `y-${curYear}`,
      label: `${curYear}年`,
      left: yearStartLeft,
      width: win.totalWidth - yearStartLeft,
    });
  }
  return { topTicks, bottomTicks, gridLines };
}

export function dateToX(iso: string, win: TimelineWindow): number {
  return diffDays(win.startIso, iso) * win.dayWidth;
}

export function spanToBarGeometry(
  startIso: string,
  endIso: string,
  win: TimelineWindow
): { left: number; width: number } {
  const left = diffDays(win.startIso, startIso) * win.dayWidth;
  const days = Math.max(1, diffDays(startIso, endIso) + 1);
  const width = Math.max(Math.round(days * win.dayWidth), 12);
  return { left: Math.round(left), width };
}

export function getWorkItemSchedule(w: WorkItem):
  | { kind: 'bar'; startIso: string; endIso: string }
  | { kind: 'milestone'; dueIso: string }
  | { kind: 'unscheduled'; reason: string } {
  const hasStart = isValidIsoDate(w.startDate);
  const hasDue = isValidIsoDate(w.dueDate);
  if (hasStart && hasDue) {
    if (w.startDate <= w.dueDate) {
      return { kind: 'bar', startIso: w.startDate, endIso: w.dueDate };
    }
    return { kind: 'unscheduled', reason: `开始日期（${w.startDate}）晚于截止日期（${w.dueDate}）` };
  }
  if (hasDue && !hasStart) {
    return { kind: 'milestone', dueIso: w.dueDate };
  }
  return { kind: 'unscheduled', reason: hasStart ? '缺少截止日期' : '缺少开始与截止日期' };
}

export function isProjectOverdue(p: Project, today = getTodayStr()): boolean {
  return p.status !== '已完成' && isValidIsoDate(p.endDate) && p.endDate < today;
}

export function isTaskExceedingProjectEnd(w: WorkItem, p?: Project | null): boolean {
  if (!p || !isValidIsoDate(p.endDate) || !isValidIsoDate(w.dueDate)) return false;
  if (w.status === '已完成' || w.status === '已取消') return false;
  return w.dueDate > p.endDate;
}

export function getWorkItemSubtaskPercent(w: WorkItem): number {
  if (w.status === '已完成') return 100;
  if (w.subtasks.length === 0) {
    if (w.status === '待验收') return 85;
    if (w.status === '进行中') return 45;
    return 0;
  }
  const done = w.subtasks.filter((s) => s.done).length;
  return Math.round((done / w.subtasks.length) * 100);
}

/**
 * Deterministic delay-propagation graph for a single project:
 * Seeds from blocked/overdue tasks (or tasks blocked by an uncompleted external task)
 * and propagates downstream along `blocks` dependencies.
 */
export function computeProjectDelayPropagation(
  projectItems: WorkItem[],
  allWorkItems: WorkItem[],
  dependencies: TaskDependency[],
  today = getTodayStr()
): {
  rootRiskIds: Set<string>;
  downstreamImpactedIds: Set<string>;
  criticalDepIds: Set<string>;
  externalBlockedIds: Set<string>;
} {
  const projectItemMap = new Map(projectItems.map((w) => [w.id, w]));
  const allMap = new Map(allWorkItems.map((w) => [w.id, w]));

  const rootRiskIds = new Set<string>();
  const externalBlockedIds = new Set<string>();

  for (const w of projectItems) {
    if (w.status === '阻塞' || isOverdue(w, today)) {
      rootRiskIds.add(w.id);
    }
  }

  // Check cross-project incoming `blocks` edges where external predecessor isn't completed
  for (const d of dependencies) {
    if (d.type !== 'blocks') continue;
    const toItem = projectItemMap.get(d.toWorkItemId);
    if (!toItem || toItem.status === '已完成' || toItem.status === '已取消') continue;
    if (!projectItemMap.has(d.fromWorkItemId)) {
      const extFrom = allMap.get(d.fromWorkItemId);
      if (extFrom && extFrom.status !== '已完成') {
        externalBlockedIds.add(toItem.id);
        rootRiskIds.add(toItem.id);
      }
    }
  }

  // Build adjacency for intra-project `blocks` edges
  const outEdges = new Map<string, TaskDependency[]>();
  for (const d of dependencies) {
    if (d.type !== 'blocks') continue;
    if (projectItemMap.has(d.fromWorkItemId) && projectItemMap.has(d.toWorkItemId)) {
      const list = outEdges.get(d.fromWorkItemId) || [];
      list.push(d);
      outEdges.set(d.fromWorkItemId, list);
    }
  }

  const downstreamImpactedIds = new Set<string>();
  const criticalDepIds = new Set<string>();
  const queue = Array.from(rootRiskIds);
  const visited = new Set<string>(rootRiskIds);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curItem = projectItemMap.get(cur);
    if (curItem && curItem.status === '已完成') continue;
    for (const dep of outEdges.get(cur) || []) {
      const target = projectItemMap.get(dep.toWorkItemId);
      if (!target || target.status === '已完成' || target.status === '已取消') continue;
      criticalDepIds.add(dep.id);
      if (!rootRiskIds.has(target.id)) {
        downstreamImpactedIds.add(target.id);
      }
      if (!visited.has(target.id)) {
        visited.add(target.id);
        queue.push(target.id);
      }
    }
  }

  return { rootRiskIds, downstreamImpactedIds, criticalDepIds, externalBlockedIds };
}

/**
 * Given a hovered task ID, collect all upstream & downstream connected task IDs and dependency IDs.
 */
export function collectDependencyNeighborhood(
  focusId: string,
  dependencies: TaskDependency[],
  allowedIds: Set<string>
): { nodeIds: Set<string>; depIds: Set<string> } {
  const nodeIds = new Set<string>([focusId]);
  const depIds = new Set<string>();

  const relevantDeps = dependencies.filter(
    (d) => allowedIds.has(d.fromWorkItemId) && allowedIds.has(d.toWorkItemId)
  );

  // Downstream BFS
  const downQ = [focusId];
  while (downQ.length > 0) {
    const cur = downQ.shift()!;
    for (const d of relevantDeps) {
      if (d.fromWorkItemId === cur) {
        depIds.add(d.id);
        if (!nodeIds.has(d.toWorkItemId)) {
          nodeIds.add(d.toWorkItemId);
          downQ.push(d.toWorkItemId);
        }
      }
    }
  }

  // Upstream BFS
  const upQ = [focusId];
  const upVisited = new Set<string>([focusId]);
  while (upQ.length > 0) {
    const cur = upQ.shift()!;
    for (const d of relevantDeps) {
      if (d.toWorkItemId === cur) {
        depIds.add(d.id);
        nodeIds.add(d.fromWorkItemId);
        if (!upVisited.has(d.fromWorkItemId)) {
          upVisited.add(d.fromWorkItemId);
          upQ.push(d.fromWorkItemId);
        }
      }
    }
  }

  return { nodeIds, depIds };
}

/**
 * Checks whether adding a directed edge `fromId -> toId` would create a cycle
 * in the existing dependency graph (or duplicate an existing edge).
 */
export function validateNewDependencyLink(
  fromId: string,
  toId: string,
  dependencies: TaskDependency[]
): { ok: true } | { ok: false; reason: string } {
  if (fromId === toId) {
    return { ok: false, reason: '不能将任务连接到自身' };
  }
  if (dependencies.some((d) => d.fromWorkItemId === fromId && d.toWorkItemId === toId)) {
    return { ok: false, reason: '这两项任务之间已存在该方向依赖' };
  }
  // BFS starting from toId along existing directed edges to see if fromId is reachable
  const adj = new Map<string, string[]>();
  for (const d of dependencies) {
    const arr = adj.get(d.fromWorkItemId) || [];
    arr.push(d.toWorkItemId);
    adj.set(d.fromWorkItemId, arr);
  }
  const visited = new Set<string>([toId]);
  const queue = [toId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nxt of adj.get(cur) || []) {
      if (nxt === fromId) {
        return { ok: false, reason: '该连线会形成循环依赖，已拦截' };
      }
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return { ok: true };
}

export interface CascadeShiftItem {
  workItem: WorkItem;
  originalStart: string;
  originalDue: string;
  nextStart: string;
  nextDue: string;
  deltaDays: number;
  collidesWithUpstream: boolean;
  depth: number;
}

/**
 * Computes downstream active `blocks` tasks that should be offered for cascade shifting
 * when a predecessor task's dueDate moves later by `deltaDueDays > 0`.
 */
export function computeCascadeShiftPlan(
  rootItem: WorkItem,
  nextRootDue: string,
  deltaDueDays: number,
  allWorkItems: WorkItem[],
  dependencies: TaskDependency[]
): CascadeShiftItem[] {
  if (deltaDueDays <= 0 || !isValidIsoDate(nextRootDue)) return [];

  const itemMap = new Map(allWorkItems.map((w) => [w.id, w]));
  const outBlocks = new Map<string, string[]>();
  for (const d of dependencies) {
    if (d.type !== 'blocks') continue;
    const arr = outBlocks.get(d.fromWorkItemId) || [];
    arr.push(d.toWorkItemId);
    outBlocks.set(d.fromWorkItemId, arr);
  }

  const results: CascadeShiftItem[] = [];
  const visited = new Set<string>([rootItem.id]);
  const queue: Array<{ id: string; parentNewDue: string; depth: number }> = [
    { id: rootItem.id, parentNewDue: nextRootDue, depth: 0 },
  ];

  while (queue.length > 0) {
    const { id, parentNewDue, depth } = queue.shift()!;
    for (const childId of outBlocks.get(id) || []) {
      if (visited.has(childId)) continue;
      visited.add(childId);

      const child = itemMap.get(childId);
      if (!child || child.status === '已完成' || child.status === '已取消') continue;

      const hasStart = isValidIsoDate(child.startDate);
      const hasDue = isValidIsoDate(child.dueDate);
      if (!hasDue) continue;

      const nextStart = hasStart ? addUtcDays(child.startDate, deltaDueDays) : '';
      const nextDue = addUtcDays(child.dueDate, deltaDueDays);
      const childAnchorStart = hasStart ? child.startDate : child.dueDate;
      const collidesWithUpstream = childAnchorStart <= parentNewDue;

      results.push({
        workItem: child,
        originalStart: hasStart ? child.startDate : '',
        originalDue: child.dueDate,
        nextStart,
        nextDue,
        deltaDays: deltaDueDays,
        collidesWithUpstream,
        depth: depth + 1,
      });

      queue.push({ id: childId, parentNewDue: nextDue, depth: depth + 1 });
    }
  }

  return results;
}

