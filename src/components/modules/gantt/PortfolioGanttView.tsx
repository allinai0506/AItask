import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  GitBranch,
  Layers,
} from 'lucide-react';
import { PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Agent, Department, Organization, Project, TaskDependency, User, WorkItem } from '../../../types/domain';
import { computeAllProjectProgress, getTodayStr, isOverdue } from '../../../utils/metrics';
import { PriorityText } from '../../shared/StatusLabels';
import { btnSecondary, Card, EmptyBox, selectCls } from '../../shared/ui';
import { CascadeShiftDialog, PendingCascadeRequest } from './GanttActionModals';
import { GanttHoverInfo, GanttTooltip } from './GanttTooltip';
import {
  addUtcDays,
  buildTimelineHeaders,
  computeCascadeShiftPlan,
  computeTimelineWindow,
  dateToX,
  diffDays,
  GanttZoom,
  getWorkItemSchedule,
  getWorkItemSubtaskPercent,
  isProjectOverdue,
  isTaskExceedingProjectEnd,
  isValidIsoDate,
  spanToBarGeometry,
} from './ganttUtils';

type PortfolioGroupBy = 'none' | 'goal' | 'department' | 'owner' | 'health';
type AnomalyFilter = 'none' | 'overdue_project' | 'risk_project' | 'exceed_end' | 'cross_block';
type PortfolioDragMode = 'move' | 'resize-start' | 'resize-end' | 'milestone';

interface ActivePortfolioDrag {
  kind: 'project' | 'task';
  id: string;
  project?: Project;
  workItem?: WorkItem;
  mode: PortfolioDragMode;
  startClientX: number;
  origStart: string;
  origEnd: string;
  curStart: string;
  curEnd: string;
  deltaStartDays: number;
  deltaEndDays: number;
  hasMoved: boolean;
}

interface PortfolioGanttViewProps {
  projects: Project[];
  workItems: WorkItem[];
  dependencies: TaskDependency[];
  users: User[];
  agents: Agent[];
  departments: Department[];
  organization: Organization;
  selectedWorkItemId: string | null;
  canWriteProject: boolean;
  canWriteWorkItem: boolean;
  onSelectProjectGantt: (projectId: string) => void;
  onSelectWorkItem: (workItemId: string) => void;
  onRescheduleProject: (projectId: string, startDate: string, endDate: string) => Promise<void>;
  onRescheduleWorkItem: (workItemId: string, startDate: string, dueDate: string, auditDetail?: string) => Promise<void>;
}

const LEFT_COL_W = 320;
const PROJECT_ROW_H = 52;
const TASK_ROW_H = 40;

export function PortfolioGanttView({
  projects,
  workItems,
  dependencies,
  users,
  agents,
  departments,
  organization,
  selectedWorkItemId,
  canWriteProject,
  canWriteWorkItem,
  onSelectProjectGantt,
  onSelectWorkItem,
  onRescheduleProject,
  onRescheduleWorkItem,
}: PortfolioGanttViewProps) {
  const today = getTodayStr();
  const [zoom, setZoom] = useState<Extract<GanttZoom, 'week' | 'month' | 'quarter'>>('week');
  const [groupBy, setGroupBy] = useState<PortfolioGroupBy>('none');
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('none');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [hoveredProjectId, setHoveredProjectId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<GanttHoverInfo | null>(null);

  // Interactive Phase 2 states
  const [activeDrag, setActiveDrag] = useState<ActivePortfolioDrag | null>(null);
  const [cascadeReq, setCascadeReq] = useState<PendingCascadeRequest | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const activeDragRef = useRef<ActivePortfolioDrag | null>(null);
  activeDragRef.current = activeDrag;

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);
  const goalMap = useMemo(
    () => new Map(organization.strategicGoals.map((g) => [g.id, g])),
    [organization.strategicGoals]
  );
  const workItemMap = useMemo(() => new Map(workItems.map((w) => [w.id, w])), [workItems]);
  const progressMap = useMemo(() => computeAllProjectProgress(projects, workItems, today), [projects, workItems, today]);

  const userName = (id?: string | null) => (id ? userMap.get(id)?.name || id : '待指定');
  const assigneeLabel = (w: WorkItem) => {
    if (w.assigneeType === 'agent') return agentMap.get(w.assigneeId)?.name || w.assigneeId || '智能体';
    return userName(w.assigneeId || w.ownerId);
  };

  // Partition projects into scheduled vs unscheduled (strict honesty: never fake dates)
  const { scheduledProjects, unscheduledProjects } = useMemo(() => {
    const sched: Project[] = [];
    const unsched: Project[] = [];
    for (const p of projects) {
      if (isValidIsoDate(p.startDate) && isValidIsoDate(p.endDate) && p.startDate <= p.endDate) {
        sched.push(p);
      } else {
        unsched.push(p);
      }
    }
    return { scheduledProjects: sched, unscheduledProjects: unsched };
  }, [projects]);

  // Group work items by project
  const itemsByProject = useMemo(() => {
    const map = new Map<string, WorkItem[]>();
    for (const w of workItems) {
      if (!w.projectId || w.status === '已取消') continue;
      const arr = map.get(w.projectId) || [];
      arr.push(w);
      map.set(w.projectId, arr);
    }
    for (const [, arr] of map) {
      arr.sort((a, b) => (a.startDate || a.dueDate || '9999').localeCompare(b.startDate || b.dueDate || '9999'));
    }
    return map;
  }, [workItems]);

  // Detect real schedule anomalies across the portfolio
  const anomalies = useMemo(() => {
    const overdueProjectIds = new Set<string>();
    const riskProjectIds = new Set<string>();
    const exceedEndProjectIds = new Set<string>();
    let exceedTaskCount = 0;

    for (const p of scheduledProjects) {
      const prog = progressMap.get(p.id);
      if (isProjectOverdue(p, today)) overdueProjectIds.add(p.id);
      if (p.status === '有风险' || isProjectOverdue(p, today) || (prog && (prog.blocked > 0 || prog.overdue > 0))) {
        riskProjectIds.add(p.id);
      }
      const pItems = itemsByProject.get(p.id) || [];
      for (const w of pItems) {
        if (isTaskExceedingProjectEnd(w, p)) {
          exceedEndProjectIds.add(p.id);
          exceedTaskCount += 1;
        }
      }
    }

    const crossBlockPairs = new Map<string, Set<string>>();
    const crossBlockProjectIds = new Set<string>();
    let crossBlockCount = 0;
    for (const d of dependencies) {
      if (d.type !== 'blocks') continue;
      const fromW = workItemMap.get(d.fromWorkItemId);
      const toW = workItemMap.get(d.toWorkItemId);
      if (!fromW?.projectId || !toW?.projectId || fromW.projectId === toW.projectId) continue;
      if (fromW.status === '已完成' || toW.status === '已完成' || toW.status === '已取消') continue;
      crossBlockCount += 1;
      crossBlockProjectIds.add(fromW.projectId);
      crossBlockProjectIds.add(toW.projectId);
      if (!crossBlockPairs.has(fromW.projectId)) crossBlockPairs.set(fromW.projectId, new Set());
      if (!crossBlockPairs.has(toW.projectId)) crossBlockPairs.set(toW.projectId, new Set());
      crossBlockPairs.get(fromW.projectId)!.add(toW.projectId);
      crossBlockPairs.get(toW.projectId)!.add(fromW.projectId);
    }

    return {
      overdueProjectIds,
      riskProjectIds,
      exceedEndProjectIds,
      exceedTaskCount,
      crossBlockProjectIds,
      crossBlockPairs,
      crossBlockCount,
    };
  }, [scheduledProjects, progressMap, itemsByProject, dependencies, workItemMap, today]);

  const visibleProjects = useMemo(() => {
    return scheduledProjects.filter((p) => {
      if (onlyRisk && !anomalies.riskProjectIds.has(p.id)) return false;
      if (anomalyFilter === 'overdue_project' && !anomalies.overdueProjectIds.has(p.id)) return false;
      if (anomalyFilter === 'risk_project' && !anomalies.riskProjectIds.has(p.id)) return false;
      if (anomalyFilter === 'exceed_end' && !anomalies.exceedEndProjectIds.has(p.id)) return false;
      if (anomalyFilter === 'cross_block' && !anomalies.crossBlockProjectIds.has(p.id)) return false;
      return true;
    });
  }, [scheduledProjects, onlyRisk, anomalyFilter, anomalies]);

  const groupedProjects = useMemo(() => {
    const groups = new Map<string, { id: string; label: string; projects: Project[] }>();
    const pushTo = (id: string, label: string, p: Project) => {
      let g = groups.get(id);
      if (!g) {
        g = { id, label, projects: [] };
        groups.set(id, g);
      }
      g.projects.push(p);
    };

    const sorted = [...visibleProjects].sort((a, b) => a.startDate.localeCompare(b.startDate));
    if (groupBy === 'none') {
      return [{ id: 'all', label: '', projects: sorted }];
    }
    for (const p of sorted) {
      if (groupBy === 'goal') {
        const g = p.strategicGoalId ? goalMap.get(p.strategicGoalId) : undefined;
        pushTo(g ? g.id : '__none__', g ? `${g.quarter} · ${g.title}` : '未关联战略目标', p);
      } else if (groupBy === 'department') {
        const d = deptMap.get(p.departmentId);
        pushTo(d ? d.id : '__none__', d ? d.name : '未分配部门', p);
      } else if (groupBy === 'owner') {
        pushTo(p.ownerId || '__none__', userName(p.ownerId), p);
      } else if (groupBy === 'health') {
        const prog = progressMap.get(p.id);
        const healthKey =
          p.status === '已完成'
            ? '3_done'
            : isProjectOverdue(p, today) || (prog && (prog.overdue > 0 || prog.blocked > 0))
              ? '0_critical'
              : p.status === '有风险'
                ? '1_warning'
                : '2_ontrack';
        const healthLabel =
          healthKey === '0_critical'
            ? '超期或存在阻塞'
            : healthKey === '1_warning'
              ? '有风险待关注'
              : healthKey === '2_ontrack'
                ? '按计划推进'
                : '已完成';
        pushTo(healthKey, healthLabel, p);
      }
    }
    return Array.from(groups.values()).sort((a, b) => a.id.localeCompare(b.id));
  }, [visibleProjects, groupBy, goalMap, deptMap, userMap, progressMap, today]);

  const timelineWindow = useMemo(() => {
    const dates: Array<string | null | undefined> = [today];
    for (const p of visibleProjects) {
      dates.push(p.startDate, p.endDate);
      if (expandedIds.has(p.id)) {
        for (const w of itemsByProject.get(p.id) || []) {
          dates.push(w.startDate, w.dueDate);
        }
      }
    }
    return computeTimelineWindow(dates, zoom, today);
  }, [visibleProjects, expandedIds, itemsByProject, zoom, today]);

  const headerModel = useMemo(
    () => buildTimelineHeaders(timelineWindow, zoom, today),
    [timelineWindow, zoom, today]
  );

  const todayX = useMemo(() => dateToX(today, timelineWindow), [today, timelineWindow]);

  const scrollToToday = (behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    const viewportW = el.clientWidth - LEFT_COL_W;
    const targetLeft = Math.max(0, todayX - viewportW * 0.35);
    el.scrollTo({ left: targetLeft, behavior });
  };

  useEffect(() => {
    scrollToToday('auto');
  }, [zoom, timelineWindow.startIso]);

  const toggleExpand = (projectId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  // Global drag listeners for Project bars & Expanded Task bars
  useEffect(() => {
    if (!activeDrag) return;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const cur = activeDragRef.current;
      if (!cur) return;
      const dx = ev.clientX - cur.startClientX;
      const hasMoved = cur.hasMoved || Math.abs(dx) >= 4;
      const rawDelta = Math.round(dx / timelineWindow.dayWidth);

      let nextStart = cur.origStart;
      let nextEnd = cur.origEnd;

      if (cur.mode === 'move') {
        nextStart = addUtcDays(cur.origStart, rawDelta);
        nextEnd = addUtcDays(cur.origEnd, rawDelta);
      } else if (cur.mode === 'resize-start') {
        const candidate = addUtcDays(cur.origStart, rawDelta);
        nextStart = candidate <= cur.origEnd ? candidate : cur.origEnd;
      } else if (cur.mode === 'resize-end') {
        const candidate = addUtcDays(cur.origEnd, rawDelta);
        nextEnd = candidate >= cur.origStart ? candidate : cur.origStart;
      } else if (cur.mode === 'milestone') {
        nextEnd = addUtcDays(cur.origEnd, rawDelta);
      }

      const deltaStartDays = cur.origStart ? diffDays(cur.origStart, nextStart) : 0;
      const deltaEndDays = diffDays(cur.origEnd, nextEnd);

      setActiveDrag({
        ...cur,
        curStart: nextStart,
        curEnd: nextEnd,
        deltaStartDays,
        deltaEndDays,
        hasMoved,
      });
    };

    const onUp = () => {
      const cur = activeDragRef.current;
      setActiveDrag(null);
      if (!cur) return;

      if (!cur.hasMoved) {
        if (cur.kind === 'project') toggleExpand(cur.id);
        else onSelectWorkItem(cur.id);
        return;
      }
      if (cur.deltaStartDays === 0 && cur.deltaEndDays === 0) return;

      if (cur.kind === 'project') {
        void onRescheduleProject(cur.id, cur.curStart, cur.curEnd);
        return;
      }

      if (cur.workItem) {
        const downstream =
          cur.deltaEndDays > 0
            ? computeCascadeShiftPlan(cur.workItem, cur.curEnd, cur.deltaEndDays, workItems, dependencies)
            : [];

        if (downstream.length > 0) {
          setCascadeReq({
            rootItem: cur.workItem,
            originalStart: cur.origStart,
            originalDue: cur.origEnd,
            nextStart: cur.curStart,
            nextDue: cur.curEnd,
            deltaDueDays: cur.deltaEndDays,
            downstream,
          });
        } else {
          const rangeText = cur.curStart ? `${cur.curStart} ~ ${cur.curEnd}` : `截止 ${cur.curEnd}`;
          void onRescheduleWorkItem(
            cur.workItem.id,
            cur.curStart,
            cur.curEnd,
            `多项目甘特图拖拽调整「${cur.workItem.title}」排期为 ${rangeText}`
          );
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [
    Boolean(activeDrag),
    timelineWindow.dayWidth,
    workItems,
    dependencies,
    onSelectWorkItem,
    onRescheduleProject,
    onRescheduleWorkItem,
  ]);

  const startProjectDrag = (e: ReactPointerEvent, p: Project, mode: PortfolioDragMode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!canWriteProject) {
      toggleExpand(p.id);
      return;
    }
    setHoverInfo(null);
    setActiveDrag({
      kind: 'project',
      id: p.id,
      project: p,
      mode,
      startClientX: e.clientX,
      origStart: p.startDate,
      origEnd: p.endDate,
      curStart: p.startDate,
      curEnd: p.endDate,
      deltaStartDays: 0,
      deltaEndDays: 0,
      hasMoved: false,
    });
  };

  const startTaskDrag = (
    e: ReactPointerEvent,
    w: WorkItem,
    mode: PortfolioDragMode,
    origStart: string,
    origEnd: string
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!canWriteWorkItem) {
      onSelectWorkItem(w.id);
      return;
    }
    setHoverInfo(null);
    setActiveDrag({
      kind: 'task',
      id: w.id,
      workItem: w,
      mode,
      startClientX: e.clientX,
      origStart,
      origEnd,
      curStart: origStart,
      curEnd: origEnd,
      deltaStartDays: 0,
      deltaEndDays: 0,
      hasMoved: false,
    });
  };

  const handleConfirmCascade = async (selectedDownstreamIds: string[]) => {
    if (!cascadeReq) return;
    setModalBusy(true);
    try {
      const rootRange = cascadeReq.nextStart
        ? `${cascadeReq.nextStart} ~ ${cascadeReq.nextDue}`
        : `截止 ${cascadeReq.nextDue}`;
      await onRescheduleWorkItem(
        cascadeReq.rootItem.id,
        cascadeReq.nextStart,
        cascadeReq.nextDue,
        `多项目甘特图调期「${cascadeReq.rootItem.title}」为 ${rootRange}`
      );
      const selectedSet = new Set(selectedDownstreamIds);
      for (const ds of cascadeReq.downstream) {
        if (!selectedSet.has(ds.workItem.id)) continue;
        await onRescheduleWorkItem(
          ds.workItem.id,
          ds.nextStart,
          ds.nextDue,
          `因前置任务「${cascadeReq.rootItem.title}」顺延 +${ds.deltaDays} 天，联动顺延排期`
        );
      }
      setCascadeReq(null);
    } finally {
      setModalBusy(false);
    }
  };

  const allExpanded = visibleProjects.length > 0 && visibleProjects.every((p) => expandedIds.has(p.id));
  const toggleExpandAll = () => {
    if (allExpanded) setExpandedIds(new Set());
    else setExpandedIds(new Set(visibleProjects.map((p) => p.id)));
  };

  const hoveredCrossPartners = hoveredProjectId ? anomalies.crossBlockPairs.get(hoveredProjectId) : undefined;

  const hasAnomalies =
    anomalies.overdueProjectIds.size > 0 ||
    anomalies.exceedTaskCount > 0 ||
    anomalies.crossBlockCount > 0 ||
    anomalies.riskProjectIds.size > 0;

  return (
    <div className="space-y-3">
      {/* Executive Control Bar */}
      <Card className="p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0D306F] pr-1">
              <Calendar className="w-4 h-4 text-[#21569E]" />
              <span>多项目组合甘特图</span>
            </div>
            <div className="inline-flex items-center gap-0.5 bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-xs">
              {([
                { id: 'week', label: '周' },
                { id: 'month', label: '月' },
                { id: 'quarter', label: '季度' },
              ] as const).map((z) => (
                <button
                  key={z.id}
                  type="button"
                  onClick={() => setZoom(z.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    zoom === z.id ? 'bg-white text-[#0D306F] shadow-xs font-semibold' : 'text-[#465B78] hover:text-[#0F2544]'
                  }`}
                >
                  {z.label}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => scrollToToday('smooth')} className={btnSecondary}>
              <Crosshair className="w-3.5 h-3.5 text-rose-600" />
              回到今天
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-[#465B78]">
              <Layers className="w-3.5 h-3.5 text-[#697D9B]" />
              <span>分组</span>
              <select
                aria-label="泳道分组维度"
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as PortfolioGroupBy)}
                className={`${selectCls} py-1.5 text-xs`}
              >
                <option value="none">不分组</option>
                <option value="goal">按战略目标</option>
                <option value="department">按归属部门</option>
                <option value="owner">按项目负责人</option>
                <option value="health">按健康状态</option>
              </select>
            </label>

            <button
              type="button"
              onClick={() => setOnlyRisk((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                onlyRisk
                  ? 'bg-rose-50 border-rose-300 text-rose-700'
                  : 'bg-white border-[#DCE5F2] text-[#0F2544] hover:bg-[#EEF4FB]'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              仅看风险项目 ({anomalies.riskProjectIds.size})
            </button>

            <button type="button" onClick={toggleExpandAll} className={btnSecondary}>
              {allExpanded ? <ChevronsDownUp className="w-3.5 h-3.5" /> : <ChevronsUpDown className="w-3.5 h-3.5" />}
              {allExpanded ? '全部收起' : '全部展开任务'}
            </button>
          </div>
        </div>

        {/* Real-Data Schedule Anomaly Strip */}
        {hasAnomalies && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#E8EFF8] text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[#465B78] font-medium mr-1">排期异常速览：</span>
              {anomalies.overdueProjectIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setAnomalyFilter((f) => (f === 'overdue_project' ? 'none' : 'overdue_project'))}
                  className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer tabular-nums ${
                    anomalyFilter === 'overdue_project'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-rose-50/70 text-rose-700 border-rose-200 hover:bg-rose-100/70'
                  }`}
                >
                  超期未完成项目 {anomalies.overdueProjectIds.size}
                </button>
              )}
              {anomalies.exceedTaskCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const next = anomalyFilter === 'exceed_end' ? 'none' : 'exceed_end';
                    setAnomalyFilter(next);
                    if (next === 'exceed_end') {
                      setExpandedIds(new Set(anomalies.exceedEndProjectIds));
                    }
                  }}
                  className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer tabular-nums ${
                    anomalyFilter === 'exceed_end'
                      ? 'bg-amber-600 text-white border-amber-600'
                      : 'bg-amber-50/80 text-amber-800 border-amber-200 hover:bg-amber-100/80'
                  }`}
                >
                  超出项目截止日任务 {anomalies.exceedTaskCount}
                </button>
              )}
              {anomalies.crossBlockCount > 0 && (
                <button
                  type="button"
                  onClick={() => setAnomalyFilter((f) => (f === 'cross_block' ? 'none' : 'cross_block'))}
                  className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer tabular-nums ${
                    anomalyFilter === 'cross_block'
                      ? 'bg-[#21569E] text-white border-[#21569E]'
                      : 'bg-[#EEF4FB] text-[#21569E] border-[#B8D0EC] hover:bg-[#DCE8F8]'
                  }`}
                >
                  跨项目阻塞依赖 {anomalies.crossBlockCount}
                </button>
              )}
              {anomalyFilter !== 'none' && (
                <button
                  type="button"
                  onClick={() => setAnomalyFilter('none')}
                  className="text-[#465B78] hover:text-[#0F2544] underline underline-offset-2 ml-1 cursor-pointer"
                >
                  重置筛选
                </button>
              )}
            </div>
            <span className="text-[11px] text-[#697D9B] tabular-nums">今日基准：{today}</span>
          </div>
        )}
      </Card>

      {/* Main Split-Pane Gantt Canvas */}
      <Card className="overflow-hidden">
        {visibleProjects.length === 0 ? (
          <div className="p-8">
            <EmptyBox
              title={scheduledProjects.length === 0 ? '暂无已排期项目' : '当前筛选条件下无匹配项目'}
              desc={
                scheduledProjects.length === 0
                  ? '请先创建包含起止日期的项目，系统将自动绘制多项目组合甘特图。'
                  : '点击重置筛选或关闭「仅看风险项目」查看全部排期。'
              }
              action={
                (onlyRisk || anomalyFilter !== 'none') && (
                  <button
                    type="button"
                    onClick={() => {
                      setOnlyRisk(false);
                      setAnomalyFilter('none');
                    }}
                    className={btnSecondary}
                  >
                    显示全部项目
                  </button>
                )
              }
            />
          </div>
        ) : (
          <div ref={scrollRef} className="overflow-x-auto max-h-[660px] overflow-y-auto relative">
            <div style={{ width: LEFT_COL_W + timelineWindow.totalWidth }} className="relative">
              {/* Sticky 2-tier Calendar Header */}
              <div className="sticky top-0 z-40 flex bg-[#F4F7FB] border-b border-[#DCE5F2]">
                <div
                  style={{ width: LEFT_COL_W }}
                  className="sticky left-0 z-50 shrink-0 bg-[#F4F7FB] border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] px-4 py-2 flex flex-col justify-center"
                >
                  <div className="text-xs font-semibold text-[#0D306F]">项目 / 展开任务明细</div>
                  <div className="text-[11px] text-[#697D9B] tabular-nums">
                    共 {visibleProjects.length} 个项目 · 点击箭头展开，拖拽条块调期
                  </div>
                </div>

                <div style={{ width: timelineWindow.totalWidth }} className="relative h-[50px] shrink-0 select-none">
                  <div className="relative h-[24px] border-b border-[#DCE5F2]">
                    {headerModel.topTicks.map((t) => (
                      <div
                        key={t.key}
                        style={{ left: t.left, width: t.width }}
                        className="absolute top-0 bottom-0 px-2 flex items-center text-[11px] font-semibold text-[#0F2544] border-r border-[#DCE5F2]/80 truncate tabular-nums"
                      >
                        {t.label}
                      </div>
                    ))}
                  </div>
                  <div className="relative h-[26px]">
                    {headerModel.bottomTicks.map((t) => (
                      <div
                        key={t.key}
                        style={{ left: t.left, width: t.width }}
                        className="absolute top-0 bottom-0 px-1.5 flex items-center justify-center text-[11px] text-[#465B78] border-r border-[#E8EFF8] truncate tabular-nums"
                      >
                        {t.label}
                      </div>
                    ))}
                  </div>
                  {todayX >= 0 && todayX <= timelineWindow.totalWidth && (
                    <div
                      style={{ left: todayX }}
                      className="absolute bottom-0 -translate-x-1/2 px-1.5 py-0.5 text-[10px] font-semibold bg-rose-600 text-white rounded-t-sm pointer-events-none tabular-nums"
                    >
                      今日
                    </div>
                  )}
                </div>
              </div>

              {/* Body Rows */}
              <div className="relative">
                <div
                  style={{ left: LEFT_COL_W, width: timelineWindow.totalWidth }}
                  className="pointer-events-none absolute top-0 bottom-0 z-0"
                >
                  {headerModel.gridLines.map((gl, idx) => (
                    <div
                      key={idx}
                      style={{ left: gl.left }}
                      className={`absolute top-0 bottom-0 border-l ${
                        gl.isMajor ? 'border-[#DCE5F2]' : 'border-[#EEF4FB]'
                      }`}
                    />
                  ))}
                  {todayX >= 0 && todayX <= timelineWindow.totalWidth && (
                    <div
                      style={{ left: todayX }}
                      className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500/80 z-[5]"
                    />
                  )}
                </div>

                {groupedProjects.map((grp) => {
                  const avgPct =
                    grp.projects.length === 0
                      ? 0
                      : Math.round(
                          grp.projects.reduce((sum, p) => sum + (progressMap.get(p.id)?.percent || 0), 0) /
                            grp.projects.length
                        );
                  return (
                    <div key={grp.id}>
                      {groupBy !== 'none' && (
                        <div className="flex items-center bg-[#F4F7FB]/90 border-b border-[#DCE5F2] h-9">
                          <div
                            style={{ width: LEFT_COL_W }}
                            className="sticky left-0 z-30 shrink-0 bg-[#F4F7FB] border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] px-4 h-full flex items-center justify-between gap-2"
                          >
                            <span className="text-xs font-semibold text-[#0D306F] truncate">{grp.label}</span>
                            <span className="text-[11px] text-[#697D9B] shrink-0 tabular-nums">
                              {grp.projects.length} 项 · 均进 {avgPct}%
                            </span>
                          </div>
                          <div style={{ width: timelineWindow.totalWidth }} className="shrink-0 h-full" />
                        </div>
                      )}

                      {grp.projects.map((p) => {
                        const prog = progressMap.get(p.id) || { total: 0, completed: 0, blocked: 0, overdue: 0, percent: 0 };
                        const pItems = itemsByProject.get(p.id) || [];
                        const isExpanded = expandedIds.has(p.id);
                        const isPrjDragged = activeDrag?.kind === 'project' && activeDrag.id === p.id;
                        const effStart = isPrjDragged ? activeDrag.curStart : p.startDate;
                        const effEnd = isPrjDragged ? activeDrag.curEnd : p.endDate;
                        const overduePrj = isProjectOverdue({ ...p, endDate: effEnd }, today);
                        const hasBlockOrOverdue = overduePrj || prog.blocked > 0 || prog.overdue > 0;
                        const hasCrossBlock = anomalies.crossBlockProjectIds.has(p.id);
                        const isCrossPartner = Boolean(hoveredCrossPartners?.has(p.id));
                        const isDimmed =
                          !activeDrag &&
                          hoveredProjectId !== null &&
                          hoveredProjectId !== p.id &&
                          hoveredCrossPartners &&
                          hoveredCrossPartners.size > 0 &&
                          !isCrossPartner;

                        const barGeom = spanToBarGeometry(effStart, effEnd, timelineWindow);

                        let trackBg = 'bg-[#DCE8F8] border-[#96B8E5]';
                        let fillBg = 'bg-[#21569E]';
                        let labelColor = 'text-[#0D306F]';
                        let healthStatus = p.status as string;
                        let healthIcon = p.status === '进行中' ? '▸' : '○';
                        let hoverTone: GanttHoverInfo['statusTone'] = 'normal';

                        if (p.status === '已完成') {
                          trackBg = 'bg-emerald-100 border-emerald-300';
                          fillBg = 'bg-emerald-600';
                          labelColor = 'text-emerald-900';
                          healthIcon = '✓';
                          hoverTone = 'success';
                        } else if (overduePrj || prog.blocked > 0) {
                          trackBg = 'bg-rose-100 border-rose-300';
                          fillBg = 'bg-rose-600';
                          labelColor = 'text-rose-900';
                          healthStatus = overduePrj ? '已超期' : '含阻塞项';
                          healthIcon = '!';
                          hoverTone = 'danger';
                        } else if (p.status === '有风险' || prog.overdue > 0) {
                          trackBg = 'bg-amber-100 border-amber-300';
                          fillBg = 'bg-amber-500';
                          labelColor = 'text-amber-900';
                          healthStatus = '有风险';
                          healthIcon = '⚠';
                          hoverTone = 'warning';
                        }

                        const scheduledChildTasks: Array<{
                          item: WorkItem;
                          sched: { kind: 'bar'; startIso: string; endIso: string } | { kind: 'milestone'; dueIso: string };
                        }> = [];
                        const unscheduledChildTasks: Array<{ item: WorkItem; reason: string }> = [];
                        if (isExpanded) {
                          for (const w of pItems) {
                            const s = getWorkItemSchedule(w);
                            if (s.kind === 'unscheduled') unscheduledChildTasks.push({ item: w, reason: s.reason });
                            else scheduledChildTasks.push({ item: w, sched: s });
                          }
                        }

                        const prjDeltaBadge =
                          isPrjDragged && activeDrag.hasMoved
                            ? activeDrag.mode === 'resize-start'
                              ? `${activeDrag.deltaStartDays > 0 ? '+' : ''}${activeDrag.deltaStartDays}天`
                              : `${activeDrag.deltaEndDays > 0 ? '+' : ''}${activeDrag.deltaEndDays}天`
                            : '';

                        return (
                          <div key={p.id}>
                            {/* Project Roll-up Row */}
                            <div
                              style={{ height: PROJECT_ROW_H }}
                              className={`flex border-b border-[#E8EFF8] transition-opacity ${
                                isDimmed ? 'opacity-40' : 'opacity-100'
                              } ${isCrossPartner ? 'bg-[#EEF4FB]/70' : 'hover:bg-[#F8FAFD]'}`}
                              onMouseEnter={() => setHoveredProjectId(p.id)}
                              onMouseLeave={() => {
                                setHoveredProjectId(null);
                                setHoverInfo(null);
                              }}
                            >
                              {/* Left Sticky Column */}
                              <div
                                style={{ width: LEFT_COL_W }}
                                className={`sticky left-0 z-30 shrink-0 border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] px-3 flex items-center gap-2 ${
                                  isCrossPartner ? 'bg-[#EEF4FB]' : 'bg-white'
                                }`}
                              >
                                <button
                                  type="button"
                                  aria-label={isExpanded ? `收起 ${p.name}` : `展开 ${p.name}`}
                                  onClick={() => toggleExpand(p.id)}
                                  className="w-6 h-6 inline-flex items-center justify-center rounded-md text-[#465B78] hover:bg-[#EEF4FB] hover:text-[#0D306F] shrink-0 cursor-pointer"
                                >
                                  {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                                </button>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => onSelectProjectGantt(p.id)}
                                      className="text-[13px] font-semibold text-[#0F2544] hover:text-[#21569E] truncate text-left cursor-pointer"
                                      title={`进入「${p.name}」单项目甘特图`}
                                    >
                                      {p.name}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onSelectProjectGantt(p.id)}
                                      title="打开单项目甘特图"
                                      className="text-[#697D9B] hover:text-[#21569E] shrink-0 p-0.5 rounded cursor-pointer"
                                    >
                                      <ArrowUpRight className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[11px] text-[#697D9B] tabular-nums truncate">
                                    <PriorityText priority={p.priority} />
                                    <span aria-hidden="true">·</span>
                                    <span>{userName(p.ownerId)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className={hasBlockOrOverdue ? 'text-rose-600 font-medium' : 'text-[#465B78]'}>
                                      {prog.completed}/{prog.total} ({prog.percent}%)
                                    </span>
                                    {hasCrossBlock && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="inline-flex items-center gap-0.5 text-[#21569E] font-medium">
                                          <GitBranch className="w-3 h-3" /> 跨项依赖
                                        </span>
                                      </>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {/* Right Timeline Track */}
                              <div
                                style={{ width: timelineWindow.totalWidth }}
                                className="relative shrink-0 flex items-center"
                              >
                                {isPrjDragged && activeDrag.hasMoved && (
                                  <div
                                    style={{ left: barGeom.left }}
                                    className="absolute -top-5 z-[25] px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#0D306F] text-white shadow-md whitespace-nowrap pointer-events-none tabular-nums"
                                  >
                                    {effStart} ~ {effEnd} ({prjDeltaBadge})
                                  </div>
                                )}

                                <div
                                  role="button"
                                  tabIndex={0}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      toggleExpand(p.id);
                                    }
                                  }}
                                  onPointerDown={(e) => startProjectDrag(e, p, 'move')}
                                  onMouseMove={(e) => {
                                    if (activeDrag) return;
                                    const warnings: string[] = [];
                                    if (overduePrj) warnings.push(`项目计划截止 ${effEnd} 已超期`);
                                    if (prog.blocked > 0) warnings.push(`包含 ${prog.blocked} 项阻塞任务`);
                                    if (prog.overdue > 0) warnings.push(`包含 ${prog.overdue} 项逾期任务`);
                                    if (hasCrossBlock) warnings.push('存在跨项目前置阻塞依赖，悬停高亮关联项目');
                                    setHoverInfo({
                                      x: e.clientX,
                                      y: e.clientY,
                                      kind: 'project',
                                      title: p.name,
                                      subtitle: p.objective,
                                      statusLabel: healthStatus,
                                      statusTone: hoverTone,
                                      priority: p.priority,
                                      ownerLabel: userName(p.ownerId),
                                      dateRange: `${effStart} ~ ${effEnd}`,
                                      progressText: `${prog.percent}%（${prog.completed}/${prog.total} 项）`,
                                      warnings,
                                      note: canWriteProject
                                        ? '点击展开任务 · 拖拽条块或左右边缘调整项目周期'
                                        : '点击项目条原地展开任务，点击右上箭头进入单项目甘特图',
                                    });
                                  }}
                                  onMouseLeave={() => setHoverInfo(null)}
                                  style={{ left: barGeom.left, width: barGeom.width }}
                                  className={`absolute h-[26px] rounded-md border overflow-hidden select-none z-[15] text-left transition-shadow ${trackBg} ${
                                    canWriteProject ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                  } ${
                                    isPrjDragged && activeDrag.hasMoved
                                      ? 'ring-2 ring-[#21569E] shadow-md z-[18]'
                                      : isCrossPartner
                                        ? 'ring-2 ring-[#21569E]/60'
                                        : 'hover:brightness-95'
                                  }`}
                                >
                                  <div
                                    style={{ width: `${prog.percent}%` }}
                                    className={`h-full transition-all opacity-30 pointer-events-none ${fillBg}`}
                                  />
                                  <div
                                    style={{ width: `${prog.percent}%` }}
                                    className={`absolute top-0 left-0 h-[3px] pointer-events-none ${fillBg}`}
                                  />
                                  <div className="absolute inset-0 px-2.5 flex items-center justify-between gap-1 text-[11px] font-semibold tabular-nums pointer-events-none">
                                    <span className={`truncate ${labelColor}`}>
                                      {barGeom.width > 105
                                        ? `${healthIcon} ${healthStatus} · ${prog.percent}%`
                                        : `${healthIcon} ${prog.percent}%`}
                                    </span>
                                  </div>
                                  {canWriteProject && (
                                    <>
                                      <div
                                        onPointerDown={(e) => startProjectDrag(e, p, 'resize-start')}
                                        title="拖动左边缘调整项目开始日期"
                                        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[#21569E]/35"
                                      />
                                      <div
                                        onPointerDown={(e) => startProjectDrag(e, p, 'resize-end')}
                                        title="拖动右边缘调整项目结束日期"
                                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[#21569E]/35"
                                      />
                                    </>
                                  )}
                                </div>

                                {barGeom.width <= 105 && (
                                  <span
                                    style={{ left: barGeom.left + barGeom.width + 8 }}
                                    className="absolute z-[12] text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none tabular-nums"
                                  >
                                    {healthIcon} {healthStatus} · {prog.percent}%
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Accordion Expanded Child Task Rows */}
                            {isExpanded && (
                              <>
                                {scheduledChildTasks.map(({ item: w, sched }) => {
                                  const isTaskDragged = activeDrag?.kind === 'task' && activeDrag.id === w.id;
                                  const tEffStart =
                                    sched.kind === 'bar'
                                      ? isTaskDragged
                                        ? activeDrag.curStart
                                        : sched.startIso
                                      : '';
                                  const tEffEnd =
                                    sched.kind === 'bar'
                                      ? isTaskDragged
                                        ? activeDrag.curEnd
                                        : sched.endIso
                                      : isTaskDragged
                                        ? activeDrag.curEnd
                                        : sched.dueIso;

                                  const overdueW = isOverdue({ ...w, dueDate: tEffEnd }, today);
                                  const exceedsPrj = isTaskExceedingProjectEnd(
                                    { ...w, dueDate: tEffEnd },
                                    { ...p, endDate: effEnd }
                                  );
                                  const subPct = getWorkItemSubtaskPercent(w);

                                  let tTrack = 'bg-[#EEF4FB] border-[#B8D0EC]';
                                  let tFill = 'bg-[#21569E]';
                                  let tText = 'text-[#0F2544]';
                                  let tTone: GanttHoverInfo['statusTone'] = 'normal';
                                  let tStatusIcon = w.status === '进行中' ? '▸' : '○';
                                  let tStatusTag: string = w.status;

                                  if (w.status === '已完成') {
                                    tTrack = 'bg-emerald-50 border-emerald-300';
                                    tFill = 'bg-emerald-600';
                                    tText = 'text-emerald-900';
                                    tTone = 'success';
                                    tStatusIcon = '✓';
                                    tStatusTag = '✓ 已完成';
                                  } else if (w.status === '阻塞' || overdueW) {
                                    tTrack = 'bg-rose-50 border-rose-300';
                                    tFill = 'bg-rose-600';
                                    tText = 'text-rose-900';
                                    tTone = 'danger';
                                    tStatusIcon = '!';
                                    tStatusTag = w.status === '阻塞' ? '! 阻塞' : '! 已超期';
                                  } else if (w.status === '待验收') {
                                    tTrack = 'bg-amber-50 border-amber-300';
                                    tFill = 'bg-amber-500';
                                    tText = 'text-amber-900';
                                    tTone = 'warning';
                                    tStatusIcon = '◎';
                                    tStatusTag = '待验收';
                                  }

                                  const isSelected = selectedWorkItemId === w.id;

                                  return (
                                    <div
                                      key={w.id}
                                      style={{ height: TASK_ROW_H }}
                                      className={`flex border-b border-[#EEF4FB] ${
                                        isSelected ? 'bg-[#EEF4FB]/80' : 'bg-[#FAFBFD] hover:bg-[#F4F7FB]'
                                      }`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => onSelectWorkItem(w.id)}
                                        style={{ width: LEFT_COL_W }}
                                        className={`sticky left-0 z-30 shrink-0 border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] pl-10 pr-3 flex items-center justify-between gap-2 text-left cursor-pointer ${
                                          isSelected ? 'bg-[#EEF4FB]' : 'bg-[#FAFBFD] hover:bg-[#F4F7FB]'
                                        }`}
                                      >
                                        <div className="min-w-0">
                                          <div className="text-[12px] font-medium text-[#0F2544] truncate">{w.title}</div>
                                          <div className="flex items-center gap-1.5 text-[11px] text-[#697D9B] tabular-nums truncate">
                                            <span className={w.status === '阻塞' || overdueW ? 'text-rose-600 font-medium' : ''}>
                                              {overdueW ? '已超期' : w.status}
                                            </span>
                                            <span aria-hidden="true">·</span>
                                            <span>{assigneeLabel(w)}</span>
                                            {exceedsPrj && (
                                              <>
                                                <span aria-hidden="true">·</span>
                                                <span className="text-rose-600 font-medium">超项目截止日</span>
                                              </>
                                            )}
                                          </div>
                                        </div>
                                        <span className="text-[11px] text-[#697D9B] shrink-0 tabular-nums">
                                          {tEffEnd ? tEffEnd.slice(5) : ''}
                                        </span>
                                      </button>

                                      <div
                                        style={{ width: timelineWindow.totalWidth }}
                                        className="relative shrink-0 flex items-center"
                                      >
                                        {sched.kind === 'bar' ? (() => {
                                          const g = spanToBarGeometry(tEffStart, tEffEnd, timelineWindow);
                                          const tDeltaBadge =
                                            isTaskDragged && activeDrag.hasMoved
                                              ? activeDrag.mode === 'resize-start'
                                                ? `${activeDrag.deltaStartDays > 0 ? '+' : ''}${activeDrag.deltaStartDays}天`
                                                : `${activeDrag.deltaEndDays > 0 ? '+' : ''}${activeDrag.deltaEndDays}天`
                                              : '';
                                          return (
                                            <>
                                              {isTaskDragged && activeDrag.hasMoved && (
                                                <div
                                                  style={{ left: g.left }}
                                                  className={`absolute -top-5 z-[25] px-2 py-0.5 rounded-md text-[11px] font-semibold shadow-md whitespace-nowrap pointer-events-none tabular-nums ${
                                                    exceedsPrj ? 'bg-rose-600 text-white' : 'bg-[#0D306F] text-white'
                                                  }`}
                                                >
                                                  {tEffStart} ~ {tEffEnd} ({tDeltaBadge})
                                                  {exceedsPrj ? ' · 超项目截止日' : ''}
                                                </div>
                                              )}
                                              <div
                                                role="button"
                                                tabIndex={0}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    onSelectWorkItem(w.id);
                                                  }
                                                }}
                                                onPointerDown={(e) =>
                                                  startTaskDrag(e, w, 'move', sched.startIso, sched.endIso)
                                                }
                                                onMouseMove={(e) => {
                                                  if (activeDrag) return;
                                                  const warnings: string[] = [];
                                                  if (overdueW) warnings.push(`任务截止日 ${tEffEnd} 已超期`);
                                                  if (w.status === '阻塞') warnings.push('任务当前处于阻塞状态');
                                                  if (exceedsPrj) {
                                                    warnings.push(`任务截止日（${tEffEnd}）超出所属项目结束日（${effEnd}）`);
                                                  }
                                                  setHoverInfo({
                                                    x: e.clientX,
                                                    y: e.clientY,
                                                    kind: 'task',
                                                    title: w.title,
                                                    subtitle: w.objective,
                                                    statusLabel: overdueW ? `${w.status}（已超期）` : w.status,
                                                    statusTone: tTone,
                                                    priority: w.priority,
                                                    ownerLabel: assigneeLabel(w),
                                                    dateRange: `${tEffStart} ~ ${tEffEnd}`,
                                                    progressText:
                                                      w.subtasks.length > 0
                                                        ? `子任务 ${w.subtasks.filter((st) => st.done).length}/${w.subtasks.length}（${subPct}%）`
                                                        : undefined,
                                                    warnings,
                                                    note: canWriteWorkItem
                                                      ? '点击展开详情 · 拖拽条块或边缘调期（有下游阻塞将提示顺延）'
                                                      : '点击任务条右侧原地展开详情抽屉',
                                                  });
                                                }}
                                                onMouseLeave={() => setHoverInfo(null)}
                                                style={{ left: g.left, width: g.width }}
                                                className={`absolute h-[20px] rounded-sm border overflow-hidden select-none z-[15] text-left transition-shadow ${tTrack} ${
                                                  canWriteWorkItem ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                                } ${exceedsPrj ? 'border-dashed border-rose-500 ring-1 ring-rose-300' : ''} ${
                                                  isTaskDragged && activeDrag.hasMoved
                                                    ? 'ring-2 ring-[#21569E] shadow-md z-[18]'
                                                    : isSelected
                                                      ? 'ring-2 ring-[#21569E]'
                                                      : 'hover:brightness-95'
                                                }`}
                                              >
                                                <div
                                                  style={{ width: `${subPct}%` }}
                                                  className={`h-full opacity-25 pointer-events-none ${tFill}`}
                                                />
                                                <div
                                                  className={`absolute inset-0 flex items-center text-[11px] leading-none pointer-events-none ${
                                                    g.width < 60 ? 'justify-center px-0.5' : 'px-1.5 gap-1'
                                                  } ${tText}`}
                                                >
                                                  {g.width >= 140 ? (
                                                    <>
                                                      <span className="font-semibold shrink-0">{tStatusTag}</span>
                                                      <span aria-hidden="true" className="opacity-45 shrink-0">·</span>
                                                      <span className="truncate font-medium">{w.title}</span>
                                                    </>
                                                  ) : g.width >= 60 ? (
                                                    <span className="font-semibold truncate">{tStatusTag}</span>
                                                  ) : (
                                                    <span className="font-bold">{tStatusIcon}</span>
                                                  )}
                                                </div>
                                                {canWriteWorkItem && (
                                                  <>
                                                    <div
                                                      onPointerDown={(e) =>
                                                        startTaskDrag(e, w, 'resize-start', sched.startIso, sched.endIso)
                                                      }
                                                      title="拖动左边缘调整开始日期"
                                                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-[#21569E]/35"
                                                    />
                                                    <div
                                                      onPointerDown={(e) =>
                                                        startTaskDrag(e, w, 'resize-end', sched.startIso, sched.endIso)
                                                      }
                                                      title="拖动右边缘调整截止日期"
                                                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-[#21569E]/35"
                                                    />
                                                  </>
                                                )}
                                              </div>
                                              {g.width < 140 && (
                                                <span
                                                  style={{ left: g.left + g.width + 8 }}
                                                  className="absolute z-[12] text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none truncate max-w-[220px]"
                                                >
                                                  {g.width < 60 ? (
                                                    <>
                                                      <span className={`font-semibold ${tText}`}>{tStatusTag}</span>
                                                      <span aria-hidden="true" className="mx-1 opacity-50">·</span>
                                                      <span>{w.title}</span>
                                                    </>
                                                  ) : (
                                                    w.title
                                                  )}
                                                </span>
                                              )}
                                            </>
                                          );
                                        })() : (() => {
                                          const mx = dateToX(tEffEnd, timelineWindow);
                                          return (
                                            <div
                                              role="button"
                                              tabIndex={0}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                  e.preventDefault();
                                                  onSelectWorkItem(w.id);
                                                }
                                              }}
                                              onPointerDown={(e) => startTaskDrag(e, w, 'milestone', '', sched.dueIso)}
                                              onMouseMove={(e) => {
                                                if (activeDrag) return;
                                                setHoverInfo({
                                                  x: e.clientX,
                                                  y: e.clientY,
                                                  kind: 'task',
                                                  title: w.title,
                                                  subtitle: w.objective,
                                                  statusLabel: overdueW ? `${w.status}（已超期）` : w.status,
                                                  statusTone: tTone,
                                                  priority: w.priority,
                                                  ownerLabel: assigneeLabel(w),
                                                  dateRange: `截止 ${tEffEnd}（缺开始日期）`,
                                                  warnings: exceedsPrj ? [`截止日超出所属项目结束日（${effEnd}）`] : undefined,
                                                  note: '缺少开始日期，按截止日标记；可拖拽改期或点击补全',
                                                });
                                              }}
                                              onMouseLeave={() => setHoverInfo(null)}
                                              style={{ left: mx - 6 }}
                                              className={`absolute w-3 h-3 rotate-45 bg-[#21569E] border border-white shadow-xs z-[15] ${
                                                canWriteWorkItem ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                              }`}
                                              aria-label={`${w.title} 截止 ${tEffEnd}`}
                                            />
                                          );
                                        })()}
                                      </div>
                                    </div>
                                  );
                                })}

                                {unscheduledChildTasks.length > 0 && (
                                  <div className="flex items-center bg-amber-50/40 border-b border-[#E8EFF8] min-h-[34px]">
                                    <div
                                      style={{ width: LEFT_COL_W }}
                                      className="sticky left-0 z-30 shrink-0 bg-[#FFFDF7] border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] pl-10 pr-3 py-1.5 text-[11px] text-amber-800"
                                    >
                                      {unscheduledChildTasks.length} 项任务缺少完整排期日期（未在时间轴绘制）
                                    </div>
                                    <div className="px-3 py-1 flex flex-wrap items-center gap-2 text-[11px]">
                                      {unscheduledChildTasks.map(({ item: w, reason }) => (
                                        <button
                                          key={w.id}
                                          type="button"
                                          onClick={() => onSelectWorkItem(w.id)}
                                          className="text-[#21569E] hover:underline cursor-pointer"
                                          title={reason}
                                        >
                                          {w.title}（补全日期）
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {pItems.length === 0 && (
                                  <div className="flex items-center bg-[#FAFBFD] border-b border-[#E8EFF8] h-9">
                                    <div
                                      style={{ width: LEFT_COL_W }}
                                      className="sticky left-0 z-30 shrink-0 bg-[#FAFBFD] border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] pl-10 pr-3 text-[11px] text-[#697D9B]"
                                    >
                                      该项目暂无关联任务
                                    </div>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Bottom-Right Status Legend & Interaction Hint Strip (outside canvas — zero occlusion) */}
        <div className="border-t border-[#DCE5F2] bg-[#F8FAFD] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#465B78]">
          <span className="text-[#697D9B]">
            {canWriteProject || canWriteWorkItem
              ? '点击项目条可就地展开任务 · 拖拽条块或左右边缘可直接调期 · 点击右上箭头进入单项目甘特图'
              : '点击项目条可就地展开任务 · 点击右上箭头进入单项目甘特图'}
          </span>
          <div className="flex flex-wrap items-center gap-3.5">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-emerald-600" /> ✓ 已完成
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-[#21569E]" /> ▸ 正常推进
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-amber-500" /> ⚠ 有风险
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-rose-600" /> ! 超期/阻塞
            </span>
          </div>
        </div>
      </Card>

      {unscheduledProjects.length > 0 && (
        <Card className="p-4 space-y-2">
          <div className="text-xs font-semibold text-amber-800">
            待补全排期项目（{unscheduledProjects.length}）— 缺少有效起止日期，未强行绘制到时间轴
          </div>
          <div className="flex flex-wrap gap-2">
            {unscheduledProjects.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProjectGantt(p.id)}
                className="text-xs px-3 py-1.5 rounded-lg border border-[#DCE5F2] bg-[#F8FAFD] hover:border-[#21569E] text-[#0F2544] cursor-pointer"
              >
                {p.name}（前往补全日期）
              </button>
            ))}
          </div>
        </Card>
      )}

      <GanttTooltip info={!activeDrag ? hoverInfo : null} />

      <CascadeShiftDialog
        request={cascadeReq}
        busy={modalBusy}
        onClose={() => setCascadeReq(null)}
        onConfirm={handleConfirmCascade}
      />
    </div>
  );
}
