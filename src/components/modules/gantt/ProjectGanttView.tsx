import {
  AlertTriangle,
  Calendar,
  Crosshair,
  GitBranch,
  Link2,
} from 'lucide-react';
import { PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Agent, Project, TaskDependency, User, WorkItem, WorkItemStatus } from '../../../types/domain';
import { getTodayStr, isOverdue } from '../../../utils/metrics';
import { PriorityText } from '../../shared/StatusLabels';
import { btnSecondary, Card, EmptyBox, selectCls } from '../../shared/ui';
import {
  CascadeShiftDialog,
  InspectDependencyDialog,
  LinkDependencyDialog,
  PendingCascadeRequest,
  PendingLinkRequest,
} from './GanttActionModals';
import { GanttHoverInfo, GanttTooltip } from './GanttTooltip';
import {
  addUtcDays,
  buildTimelineHeaders,
  collectDependencyNeighborhood,
  computeCascadeShiftPlan,
  computeProjectDelayPropagation,
  computeTimelineWindow,
  dateToX,
  diffDays,
  GanttZoom,
  getWorkItemSchedule,
  getWorkItemSubtaskPercent,
  isTaskExceedingProjectEnd,
  isValidIsoDate,
  spanToBarGeometry,
  validateNewDependencyLink,
} from './ganttUtils';

type DepDisplayMode = 'hover' | 'all' | 'critical';
type BarDragMode = 'move' | 'resize-start' | 'resize-end' | 'milestone';

interface ActiveBarDrag {
  item: WorkItem;
  mode: BarDragMode;
  startClientX: number;
  origStart: string;
  origEnd: string;
  curStart: string;
  curEnd: string;
  deltaStartDays: number;
  deltaEndDays: number;
  hasMoved: boolean;
}

interface ActiveLinkDraft {
  fromItem: WorkItem;
  startX: number;
  startY: number;
  cursorX: number;
  cursorY: number;
  clientX: number;
  clientY: number;
  hoverTargetId: string | null;
}

interface ProjectGanttViewProps {
  project: Project;
  projectItems: WorkItem[];
  allWorkItems: WorkItem[];
  allProjects: Project[];
  dependencies: TaskDependency[];
  users: User[];
  agents: Agent[];
  selectedWorkItemId: string | null;
  canWriteWorkItem: boolean;
  onSelectWorkItem: (workItemId: string) => void;
  onOpenDepsTab: () => void;
  onRescheduleWorkItem: (workItemId: string, startDate: string, dueDate: string, auditDetail?: string) => Promise<void>;
  onAddDependency: (fromId: string, toId: string, type: 'blocks' | 'relates_to', note?: string) => Promise<void>;
  onRemoveDependency: (depId: string) => Promise<void>;
}

const LEFT_COL_W = 296;
const ROW_H = 44;
const ALL_STATUSES: WorkItemStatus[] = ['待确认', '待开始', '进行中', '阻塞', '待验收', '已完成', '已取消'];

export function ProjectGanttView({
  project,
  projectItems,
  allWorkItems,
  allProjects,
  dependencies,
  users,
  agents,
  selectedWorkItemId,
  canWriteWorkItem,
  onSelectWorkItem,
  onOpenDepsTab,
  onRescheduleWorkItem,
  onAddDependency,
  onRemoveDependency,
}: ProjectGanttViewProps) {
  const today = getTodayStr();
  const [zoom, setZoom] = useState<Extract<GanttZoom, 'day' | 'week' | 'month'>>('day');
  const [depMode, setDepMode] = useState<DepDisplayMode>('hover');
  const [onlyRiskChain, setOnlyRiskChain] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('全部');
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<GanttHoverInfo | null>(null);

  // Interactive Phase 2 states
  const [activeDrag, setActiveDrag] = useState<ActiveBarDrag | null>(null);
  const [linkDraft, setLinkDraft] = useState<ActiveLinkDraft | null>(null);
  const [cascadeReq, setCascadeReq] = useState<PendingCascadeRequest | null>(null);
  const [linkReq, setLinkReq] = useState<PendingLinkRequest | null>(null);
  const [inspectDep, setInspectDep] = useState<TaskDependency | null>(null);
  const [modalBusy, setModalBusy] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const activeDragRef = useRef<ActiveBarDrag | null>(null);
  const linkDraftRef = useRef<ActiveLinkDraft | null>(null);
  activeDragRef.current = activeDrag;
  linkDraftRef.current = linkDraft;

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const allWorkMap = useMemo(() => new Map(allWorkItems.map((w) => [w.id, w])), [allWorkItems]);
  const allProjectMap = useMemo(() => new Map(allProjects.map((p) => [p.id, p])), [allProjects]);

  const assigneeLabel = (w: WorkItem) => {
    if (w.assigneeType === 'agent') return agentMap.get(w.assigneeId)?.name || w.assigneeId || '智能体';
    return userMap.get(w.assigneeId || w.ownerId)?.name || w.assigneeId || w.ownerId || '待指定';
  };

  // Compute deterministic delay propagation across the project's tasks
  const propagation = useMemo(
    () => computeProjectDelayPropagation(projectItems, allWorkItems, dependencies, today),
    [projectItems, allWorkItems, dependencies, today]
  );

  // External cross-project dependencies touching tasks in this project
  const externalDepNotes = useMemo(() => {
    const projectItemIds = new Set(projectItems.map((w) => w.id));
    const map = new Map<string, string[]>();
    for (const d of dependencies) {
      const fromIn = projectItemIds.has(d.fromWorkItemId);
      const toIn = projectItemIds.has(d.toWorkItemId);
      if (fromIn === toIn) continue;
      if (toIn) {
        const ext = allWorkMap.get(d.fromWorkItemId);
        const extPrj = ext?.projectId ? allProjectMap.get(ext.projectId)?.name : '跨项目';
        const list = map.get(d.toWorkItemId) || [];
        list.push(`受外部前置${d.type === 'blocks' ? '阻塞' : '关联'}：${ext?.title || d.fromWorkItemId}（${extPrj || '未关联项目'} · ${ext?.status || ''}）`);
        map.set(d.toWorkItemId, list);
      } else if (fromIn) {
        const ext = allWorkMap.get(d.toWorkItemId);
        const extPrj = ext?.projectId ? allProjectMap.get(ext.projectId)?.name : '跨项目';
        const list = map.get(d.fromWorkItemId) || [];
        list.push(`影响外部任务：${ext?.title || d.toWorkItemId}（${extPrj || '未关联项目'}）`);
        map.set(d.fromWorkItemId, list);
      }
    }
    return map;
  }, [projectItems, dependencies, allWorkMap, allProjectMap]);

  // Filter & partition into scheduled vs unscheduled tasks
  const { scheduledRows, unscheduledRows, exceedCount } = useMemo(() => {
    const filtered = projectItems.filter((w) => {
      if (statusFilter !== '全部' && w.status !== statusFilter) return false;
      if (onlyRiskChain) {
        const inChain =
          propagation.rootRiskIds.has(w.id) ||
          propagation.downstreamImpactedIds.has(w.id) ||
          isTaskExceedingProjectEnd(w, project);
        if (!inChain) return false;
      }
      return true;
    });

    const sched: Array<{
      item: WorkItem;
      sched: { kind: 'bar'; startIso: string; endIso: string } | { kind: 'milestone'; dueIso: string };
    }> = [];
    const unsched: Array<{ item: WorkItem; reason: string }> = [];
    let exceed = 0;

    for (const w of filtered) {
      if (isTaskExceedingProjectEnd(w, project)) exceed += 1;
      const s = getWorkItemSchedule(w);
      if (s.kind === 'unscheduled') {
        unsched.push({ item: w, reason: s.reason });
      } else {
        sched.push({ item: w, sched: s });
      }
    }

    sched.sort((a, b) => {
      const aDate = a.sched.kind === 'bar' ? a.sched.startIso : a.sched.dueIso;
      const bDate = b.sched.kind === 'bar' ? b.sched.startIso : b.sched.dueIso;
      return aDate.localeCompare(bDate);
    });

    return { scheduledRows: sched, unscheduledRows: unsched, exceedCount: exceed };
  }, [projectItems, statusFilter, onlyRiskChain, propagation, project]);

  const scheduledIdSet = useMemo(() => new Set(scheduledRows.map((r) => r.item.id)), [scheduledRows]);
  const scheduledItemMap = useMemo(() => new Map(scheduledRows.map((r) => [r.item.id, r.item])), [scheduledRows]);

  const intraDeps = useMemo(
    () => dependencies.filter((d) => scheduledIdSet.has(d.fromWorkItemId) && scheduledIdSet.has(d.toWorkItemId)),
    [dependencies, scheduledIdSet]
  );

  // Timeline window encompasses project dates + all task dates + Today
  const timelineWindow = useMemo(() => {
    const dates: Array<string | null | undefined> = [today, project.startDate, project.endDate];
    for (const r of scheduledRows) {
      if (r.sched.kind === 'bar') dates.push(r.sched.startIso, r.sched.endIso);
      else dates.push(r.sched.dueIso);
    }
    return computeTimelineWindow(dates, zoom, today);
  }, [project.startDate, project.endDate, scheduledRows, zoom, today]);

  const headerModel = useMemo(
    () => buildTimelineHeaders(timelineWindow, zoom, today),
    [timelineWindow, zoom, today]
  );

  const todayX = useMemo(() => dateToX(today, timelineWindow), [today, timelineWindow]);
  const prjStartX = useMemo(
    () => (isValidIsoDate(project.startDate) ? dateToX(project.startDate, timelineWindow) : null),
    [project.startDate, timelineWindow]
  );
  const prjEndX = useMemo(
    () => (isValidIsoDate(project.endDate) ? dateToX(project.endDate, timelineWindow) + timelineWindow.dayWidth : null),
    [project.endDate, timelineWindow]
  );

  const scrollToFocus = (behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    const viewportW = el.clientWidth - LEFT_COL_W;
    const anchorX =
      prjStartX !== null && prjEndX !== null && (todayX < prjStartX - 100 || todayX > prjEndX + 200)
        ? prjStartX
        : todayX;
    el.scrollTo({ left: Math.max(0, anchorX - viewportW * 0.3), behavior });
  };

  useEffect(() => {
    scrollToFocus('auto');
  }, [zoom, project.id, timelineWindow.startIso]);

  // Precompute bar geometry per row, incorporating live drag preview so Bezier curves move at 60fps!
  const rowGeometryMap = useMemo(() => {
    const map = new Map<string, { rowIndex: number; left: number; right: number; centerY: number }>();
    scheduledRows.forEach((r, idx) => {
      const isDragged = activeDrag?.item.id === r.item.id;
      if (r.sched.kind === 'bar') {
        const sIso = isDragged ? activeDrag.curStart : r.sched.startIso;
        const eIso = isDragged ? activeDrag.curEnd : r.sched.endIso;
        const g = spanToBarGeometry(sIso, eIso, timelineWindow);
        map.set(r.item.id, {
          rowIndex: idx,
          left: g.left,
          right: g.left + g.width,
          centerY: idx * ROW_H + ROW_H / 2,
        });
      } else {
        const dIso = isDragged ? activeDrag.curEnd : r.sched.dueIso;
        const x = Math.round(dateToX(dIso, timelineWindow));
        map.set(r.item.id, {
          rowIndex: idx,
          left: x - 6,
          right: x + 6,
          centerY: idx * ROW_H + ROW_H / 2,
        });
      }
    });
    return map;
  }, [scheduledRows, timelineWindow, activeDrag]);

  // Global window listeners for smooth bar drag & edge resize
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

      // Distinguish crisp click from drag
      if (!cur.hasMoved) {
        onSelectWorkItem(cur.item.id);
        return;
      }
      if (cur.deltaStartDays === 0 && cur.deltaEndDays === 0) {
        return;
      }

      // Check for active downstream `blocks` dependents if due date moved later
      const downstream =
        cur.deltaEndDays > 0
          ? computeCascadeShiftPlan(cur.item, cur.curEnd, cur.deltaEndDays, allWorkItems, dependencies)
          : [];

      if (downstream.length > 0) {
        setCascadeReq({
          rootItem: cur.item,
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
          cur.item.id,
          cur.curStart,
          cur.curEnd,
          `甘特图拖拽调整「${cur.item.title}」排期为 ${rangeText}`
        );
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
  }, [Boolean(activeDrag), timelineWindow.dayWidth, allWorkItems, dependencies, onSelectWorkItem, onRescheduleWorkItem]);

  // Global window listeners for visual drag-to-link dependency creation
  useEffect(() => {
    if (!linkDraft) return;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const cur = linkDraftRef.current;
      const trackEl = tracksRef.current;
      if (!cur || !trackEl) return;
      const rect = trackEl.getBoundingClientRect();
      const cursorX = ev.clientX - rect.left;
      const cursorY = ev.clientY - rect.top;

      // Hit-test which task row the cursor is currently over
      const rowIdx = Math.floor(cursorY / ROW_H);
      const hoverTargetId =
        rowIdx >= 0 && rowIdx < scheduledRows.length ? scheduledRows[rowIdx].item.id : null;

      setLinkDraft({
        ...cur,
        cursorX,
        cursorY,
        clientX: ev.clientX,
        clientY: ev.clientY,
        hoverTargetId,
      });
    };

    const onUp = () => {
      const cur = linkDraftRef.current;
      setLinkDraft(null);
      if (!cur || !cur.hoverTargetId) return;
      const check = validateNewDependencyLink(cur.fromItem.id, cur.hoverTargetId, dependencies);
      if (!check.ok) return;
      const target = scheduledItemMap.get(cur.hoverTargetId);
      if (!target) return;
      setLinkReq({ fromItem: cur.fromItem, toItem: target });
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
  }, [Boolean(linkDraft), scheduledRows, dependencies, scheduledItemMap]);

  const startBarDrag = (
    e: ReactPointerEvent,
    item: WorkItem,
    mode: BarDragMode,
    origStart: string,
    origEnd: string
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (!canWriteWorkItem) {
      onSelectWorkItem(item.id);
      return;
    }
    setHoverInfo(null);
    setActiveDrag({
      item,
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

  const startLinkDrag = (e: ReactPointerEvent, item: WorkItem) => {
    if (e.button !== 0 || !canWriteWorkItem) return;
    e.stopPropagation();
    const geom = rowGeometryMap.get(item.id);
    if (!geom) return;
    setHoverInfo(null);
    setLinkDraft({
      fromItem: item,
      startX: geom.right,
      startY: geom.centerY,
      cursorX: geom.right + 16,
      cursorY: geom.centerY,
      clientX: e.clientX,
      clientY: e.clientY,
      hoverTargetId: null,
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
        `甘特图调期「${cascadeReq.rootItem.title}」为 ${rootRange}`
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

  const handleConfirmLink = async (type: 'blocks' | 'relates_to', note: string) => {
    if (!linkReq) return;
    setModalBusy(true);
    try {
      await onAddDependency(linkReq.fromItem.id, linkReq.toItem.id, type, note || undefined);
      setLinkReq(null);
    } finally {
      setModalBusy(false);
    }
  };

  const handleDeleteDep = async (depId: string) => {
    setModalBusy(true);
    try {
      await onRemoveDependency(depId);
      setInspectDep(null);
    } finally {
      setModalBusy(false);
    }
  };

  // Hover neighborhood for progressive dependency focus (zero spaghetti clutter!)
  const hoverFocus = useMemo(() => {
    if (!hoveredTaskId || activeDrag || linkDraft) return null;
    return collectDependencyNeighborhood(hoveredTaskId, intraDeps, scheduledIdSet);
  }, [hoveredTaskId, activeDrag, linkDraft, intraDeps, scheduledIdSet]);

  const visibleDeps = useMemo(() => {
    if (depMode === 'all') return intraDeps;
    if (depMode === 'critical') {
      return intraDeps.filter(
        (d) => propagation.criticalDepIds.has(d.id) || (hoverFocus ? hoverFocus.depIds.has(d.id) : false)
      );
    }
    return intraDeps.filter(
      (d) =>
        propagation.criticalDepIds.has(d.id) ||
        (hoverFocus ? hoverFocus.depIds.has(d.id) : false) ||
        (activeDrag
          ? d.fromWorkItemId === activeDrag.item.id || d.toWorkItemId === activeDrag.item.id
          : false)
    );
  }, [depMode, intraDeps, propagation.criticalDepIds, hoverFocus, activeDrag]);

  const totalCanvasHeight = scheduledRows.length * ROW_H;
  const riskCount = propagation.rootRiskIds.size;
  const downstreamCount = propagation.downstreamImpactedIds.size;

  const buildBezierPath = (from: { right: number; centerY: number }, to: { left: number; centerY: number }): string => {
    const x1 = from.right;
    const y1 = from.centerY;
    const x2 = to.left - 3;
    const y2 = to.centerY;

    if (x2 >= x1 + 14) {
      const dx = Math.min(48, Math.max(18, (x2 - x1) * 0.45));
      return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    }
    const midY = y1 < y2 ? y1 + ROW_H * 0.5 : y1 - ROW_H * 0.5;
    return `M ${x1} ${y1} L ${x1 + 12} ${y1} L ${x1 + 12} ${midY} L ${x2 - 14} ${midY} L ${x2 - 14} ${y2} L ${x2} ${y2}`;
  };

  // Validate active rubber-band link target in real time
  const linkValidation = useMemo(() => {
    if (!linkDraft || !linkDraft.hoverTargetId) return null;
    return validateNewDependencyLink(linkDraft.fromItem.id, linkDraft.hoverTargetId, dependencies);
  }, [linkDraft, dependencies]);

  return (
    <div className="space-y-3">
      {/* Project Gantt Toolbar */}
      <Card className="p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0D306F] pr-1">
              <Calendar className="w-4 h-4 text-[#21569E]" />
              <span>项目甘特图</span>
            </div>
            <div className="inline-flex items-center gap-0.5 bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-xs">
              {([
                { id: 'day', label: '日' },
                { id: 'week', label: '周' },
                { id: 'month', label: '月' },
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
            <button
              type="button"
              onClick={() => {
                const el = scrollRef.current;
                if (!el) return;
                const viewportW = el.clientWidth - LEFT_COL_W;
                el.scrollTo({ left: Math.max(0, todayX - viewportW * 0.35), behavior: 'smooth' });
              }}
              className={btnSecondary}
            >
              <Crosshair className="w-3.5 h-3.5 text-rose-600" />
              回到今天
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-0.5 bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-xs">
              {([
                { id: 'hover', label: '悬停聚焦连线' },
                { id: 'all', label: `全部连线 (${intraDeps.length})` },
                { id: 'critical', label: '仅阻塞传导' },
              ] as const).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setDepMode(m.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                    depMode === m.id ? 'bg-white text-[#0D306F] shadow-xs font-semibold' : 'text-[#465B78] hover:text-[#0F2544]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <select
              aria-label="按任务状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={`${selectCls} py-1.5 text-xs`}
            >
              <option value="全部">全部状态 ({projectItems.length})</option>
              {ALL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setOnlyRiskChain((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                onlyRiskChain
                  ? 'bg-rose-50 border-rose-300 text-rose-700'
                  : 'bg-white border-[#DCE5F2] text-[#0F2544] hover:bg-[#EEF4FB]'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              风险与波及链 ({riskCount + downstreamCount})
            </button>

            <button type="button" onClick={onOpenDepsTab} className={btnSecondary}>
              <GitBranch className="w-3.5 h-3.5" /> 管理依赖
            </button>
          </div>
        </div>

        {/* Project Schedule Health Summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#E8EFF8] text-xs">
          <div className="flex flex-wrap items-center gap-3 text-[#465B78] tabular-nums">
            <span>
              项目计划窗口：<strong className="text-[#0F2544] font-medium">{project.startDate || '未设'} ~ {project.endDate || '未设'}</strong>
            </span>
            {riskCount > 0 && <span className="text-rose-600 font-medium">· 阻塞/逾期根因 {riskCount} 项</span>}
            {downstreamCount > 0 && <span className="text-amber-700 font-medium">· 受阻塞波及下游 {downstreamCount} 项</span>}
            {exceedCount > 0 && <span className="text-rose-600 font-medium">· 超出项目截止日 {exceedCount} 项</span>}
          </div>
          <span className="text-[11px] text-[#697D9B] tabular-nums">
            今日基准：{today}
          </span>
        </div>
      </Card>

      {/* Main Split-Pane Single-Project Gantt */}
      <Card className="overflow-hidden">
        {scheduledRows.length === 0 ? (
          <div className="p-8">
            <EmptyBox
              title={projectItems.length === 0 ? '本项目暂无任务' : '当前筛选下无已排期任务'}
              desc={
                projectItems.length === 0
                  ? '点击右上角「新建项目任务」创建任务并设定起止日期后即可生成甘特图。'
                  : '可切换筛选条件，或在下方待补全区为任务补充起止日期。'
              }
              action={
                (onlyRiskChain || statusFilter !== '全部') && (
                  <button
                    type="button"
                    onClick={() => {
                      setOnlyRiskChain(false);
                      setStatusFilter('全部');
                    }}
                    className={btnSecondary}
                  >
                    显示全部任务
                  </button>
                )
              }
            />
          </div>
        ) : (
          <div ref={scrollRef} className="overflow-x-auto max-h-[600px] overflow-y-auto relative">
            <div style={{ width: LEFT_COL_W + timelineWindow.totalWidth }} className="relative">
              {/* Sticky Header */}
              <div className="sticky top-0 z-40 flex bg-[#F4F7FB] border-b border-[#DCE5F2]">
                <div
                  style={{ width: LEFT_COL_W }}
                  className="sticky left-0 z-50 shrink-0 bg-[#F4F7FB] border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] px-4 py-2 flex flex-col justify-center"
                >
                  <div className="text-xs font-semibold text-[#0D306F]">任务名称与执行人</div>
                  <div className="text-[11px] text-[#697D9B] tabular-nums">
                    已排期 {scheduledRows.length} 项 · {canWriteWorkItem ? '拖拽改期 / 拉线建依赖' : '点击查看详情'}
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
                        className={`absolute top-0 bottom-0 flex flex-col items-center justify-center leading-tight text-[10px] border-r border-[#E8EFF8] tabular-nums ${
                          t.isToday
                            ? 'bg-rose-50 text-rose-700 font-bold'
                            : t.isWeekend
                              ? 'bg-[#EEF4FB]/70 text-[#697D9B]'
                              : 'text-[#465B78]'
                        }`}
                      >
                        <span>{t.label}</span>
                        {t.subLabel && <span className="text-[9px] opacity-75">{t.subLabel}</span>}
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

              {/* Rows + Background Grid + SVG Dependency Overlay */}
              <div className="relative">
                {/* Right-pane Background Grid, Weekend Shading, Project Plan Boundaries & Today Line */}
                <div
                  ref={tracksRef}
                  style={{ left: LEFT_COL_W, width: timelineWindow.totalWidth, height: totalCanvasHeight }}
                  className="pointer-events-none absolute top-0 z-0 overflow-hidden"
                >
                  {zoom === 'day' &&
                    headerModel.bottomTicks
                      .filter((t) => t.isWeekend)
                      .map((t) => (
                        <div
                          key={`wknd-${t.key}`}
                          style={{ left: t.left, width: t.width }}
                          className="absolute top-0 bottom-0 bg-[#F4F7FB]/80"
                        />
                      ))}

                  {prjEndX !== null && prjEndX < timelineWindow.totalWidth && (
                    <div
                      style={{ left: prjEndX, width: timelineWindow.totalWidth - prjEndX }}
                      className="absolute top-0 bottom-0 bg-rose-50/35"
                    />
                  )}

                  {headerModel.gridLines.map((gl, idx) => (
                    <div
                      key={idx}
                      style={{ left: gl.left }}
                      className={`absolute top-0 bottom-0 border-l ${
                        gl.isMajor ? 'border-[#DCE5F2]' : 'border-[#EEF4FB]'
                      }`}
                    />
                  ))}

                  {prjStartX !== null && (
                    <div
                      style={{ left: prjStartX }}
                      className="absolute top-0 bottom-0 border-l border-dashed border-[#21569E]/60"
                    />
                  )}
                  {prjEndX !== null && (
                    <div
                      style={{ left: prjEndX }}
                      className="absolute top-0 bottom-0 border-l-[1.5px] border-dashed border-rose-500/70"
                    />
                  )}

                  {todayX >= 0 && todayX <= timelineWindow.totalWidth && (
                    <div
                      style={{ left: todayX }}
                      className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500/85 z-[5]"
                    />
                  )}
                </div>

                {/* SVG Bezier Dependency Curves + Live Rubber-Band Link Layer */}
                {(visibleDeps.length > 0 || linkDraft) && (
                  <svg
                    width={timelineWindow.totalWidth}
                    height={totalCanvasHeight}
                    style={{ left: LEFT_COL_W }}
                    className="pointer-events-none absolute top-0 z-[10] overflow-visible"
                  >
                    <defs>
                      <marker
                        id="gantt-arrow-normal"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#21569E" />
                      </marker>
                      <marker
                        id="gantt-arrow-critical"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#DC2626" />
                      </marker>
                      <marker
                        id="gantt-arrow-muted"
                        viewBox="0 0 10 10"
                        refX="8"
                        refY="5"
                        markerWidth="5"
                        markerHeight="5"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#94A3B8" />
                      </marker>
                    </defs>
                    {visibleDeps.map((d) => {
                      const fromG = rowGeometryMap.get(d.fromWorkItemId);
                      const toG = rowGeometryMap.get(d.toWorkItemId);
                      if (!fromG || !toG) return null;
                      const isCritical = propagation.criticalDepIds.has(d.id);
                      const isHoverHighlighted = Boolean(hoverFocus?.depIds.has(d.id));
                      const isDim = Boolean(hoverFocus && !isHoverHighlighted);
                      const stroke = isCritical
                        ? '#DC2626'
                        : isHoverHighlighted
                          ? '#21569E'
                          : d.type === 'blocks'
                            ? '#5A84BC'
                            : '#94A3B8';
                      const marker = isCritical
                        ? 'url(#gantt-arrow-critical)'
                        : isHoverHighlighted || d.type === 'blocks'
                          ? 'url(#gantt-arrow-normal)'
                          : 'url(#gantt-arrow-muted)';
                      const pathD = buildBezierPath(fromG, toG);

                      return (
                        <g key={d.id}>
                          <path
                            d={pathD}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={isCritical || isHoverHighlighted ? 2 : 1.3}
                            strokeDasharray={d.type === 'relates_to' ? '4 3' : undefined}
                            strokeOpacity={isDim ? 0.2 : isCritical || isHoverHighlighted ? 0.95 : 0.65}
                            markerEnd={marker}
                          />
                          {/* Transparent clickable hit-stroke for inspecting/removing dependency */}
                          {!activeDrag && !linkDraft && (
                            <path
                              d={pathD}
                              fill="none"
                              stroke="transparent"
                              strokeWidth={10}
                              className="pointer-events-auto cursor-pointer"
                              onClick={(e) => {
                                e.stopPropagation();
                                setInspectDep(d);
                              }}
                            >
                              <title>
                                {d.type === 'blocks' ? '前置阻塞' : '业务关联'}（点击查看或解除）
                              </title>
                            </path>
                          )}
                        </g>
                      );
                    })}

                    {/* Live rubber-band link arrow while dragging from a link port */}
                    {linkDraft && (() => {
                      const snappedTarget =
                        linkDraft.hoverTargetId && linkValidation?.ok
                          ? rowGeometryMap.get(linkDraft.hoverTargetId)
                          : null;
                      const targetX = snappedTarget ? snappedTarget.left : linkDraft.cursorX;
                      const targetY = snappedTarget ? snappedTarget.centerY : linkDraft.cursorY;
                      const isInvalid = Boolean(linkDraft.hoverTargetId && linkValidation && !linkValidation.ok);
                      const dx = Math.max(24, Math.abs(targetX - linkDraft.startX) * 0.4);
                      const dPath = `M ${linkDraft.startX} ${linkDraft.startY} C ${linkDraft.startX + dx} ${linkDraft.startY}, ${targetX - dx} ${targetY}, ${targetX} ${targetY}`;
                      return (
                        <path
                          d={dPath}
                          fill="none"
                          stroke={isInvalid ? '#DC2626' : '#21569E'}
                          strokeWidth={2}
                          strokeDasharray="5 3"
                          markerEnd={isInvalid ? 'url(#gantt-arrow-critical)' : 'url(#gantt-arrow-normal)'}
                        />
                      );
                    })()}
                  </svg>
                )}

                {/* Task Rows */}
                {scheduledRows.map(({ item: w, sched }) => {
                  const isDragged = activeDrag?.item.id === w.id;
                  const effectiveStart =
                    sched.kind === 'bar' ? (isDragged ? activeDrag.curStart : sched.startIso) : '';
                  const effectiveEnd =
                    sched.kind === 'bar'
                      ? isDragged
                        ? activeDrag.curEnd
                        : sched.endIso
                      : isDragged
                        ? activeDrag.curEnd
                        : sched.dueIso;

                  const overdueW = isOverdue({ ...w, dueDate: effectiveEnd }, today);
                  const isRootRisk = propagation.rootRiskIds.has(w.id);
                  const isDownstream = propagation.downstreamImpactedIds.has(w.id);
                  const exceedsPrj = isTaskExceedingProjectEnd({ ...w, dueDate: effectiveEnd }, project);
                  const extNotes = externalDepNotes.get(w.id) || [];
                  const subPct = getWorkItemSubtaskPercent(w);
                  const isSelected = selectedWorkItemId === w.id;
                  const isDimmed = Boolean(hoverFocus && !hoverFocus.nodeIds.has(w.id));

                  const isLinkTarget = linkDraft?.hoverTargetId === w.id;
                  const isLinkTargetValid = Boolean(isLinkTarget && linkValidation?.ok);
                  const isLinkTargetInvalid = Boolean(isLinkTarget && linkValidation && !linkValidation.ok);

                  let trackCls = 'bg-[#DCE8F8] border-[#96B8E5]';
                  let fillCls = 'bg-[#21569E]';
                  let textCls = 'text-[#0D306F]';
                  let tone: GanttHoverInfo['statusTone'] = 'normal';
                  let statusIcon = w.status === '进行中' ? '▸' : '○';
                  let statusTag: string = w.status;

                  if (w.status === '已完成') {
                    trackCls = 'bg-emerald-100 border-emerald-300';
                    fillCls = 'bg-emerald-600';
                    textCls = 'text-emerald-900';
                    tone = 'success';
                    statusIcon = '✓';
                    statusTag = '✓ 已完成';
                  } else if (isRootRisk) {
                    trackCls = 'bg-rose-100 border-rose-400';
                    fillCls = 'bg-rose-600';
                    textCls = 'text-rose-900';
                    tone = 'danger';
                    statusIcon = '!';
                    statusTag = w.status === '阻塞' ? '! 阻塞' : '! 已超期';
                  } else if (isDownstream || w.status === '待验收') {
                    trackCls = 'bg-amber-100 border-amber-400';
                    fillCls = 'bg-amber-500';
                    textCls = 'text-amber-900';
                    tone = 'warning';
                    statusIcon = isDownstream ? '⚠' : '◎';
                    statusTag = isDownstream ? '⚠ 受波及' : '待验收';
                  }

                  const buildHover = (x: number, y: number): GanttHoverInfo => {
                    const warnings: string[] = [];
                    if (overdueW) warnings.push(`任务截止日 ${effectiveEnd} 已超期`);
                    if (w.status === '阻塞') warnings.push('任务当前处于阻塞状态');
                    if (isDownstream) warnings.push('受上游阻塞或逾期任务传导影响，存在顺延风险');
                    if (exceedsPrj) warnings.push(`任务截止日（${effectiveEnd}）超出项目计划结束日（${project.endDate}）`);
                    for (const ext of extNotes) warnings.push(ext);
                    return {
                      x,
                      y,
                      kind: 'task',
                      title: w.title,
                      subtitle: w.objective,
                      statusLabel: overdueW ? `${w.status}（已超期）` : w.status,
                      statusTone: tone,
                      priority: w.priority,
                      ownerLabel: assigneeLabel(w),
                      dateRange:
                        sched.kind === 'bar'
                          ? `${effectiveStart} ~ ${effectiveEnd}`
                          : `截止 ${effectiveEnd}（缺开始日期）`,
                      progressText:
                        w.subtasks.length > 0
                          ? `子任务 ${w.subtasks.filter((st) => st.done).length}/${w.subtasks.length}（${subPct}%）`
                          : undefined,
                      warnings,
                      note: canWriteWorkItem
                        ? '点击展开详情 · 拖拽条块或左右边缘调期 · 拖右侧圆点建依赖'
                        : '点击任务条右侧原地展开详情',
                    };
                  };

                  return (
                    <div
                      key={w.id}
                      style={{ height: ROW_H }}
                      className={`group flex border-b border-[#EEF4FB] transition-opacity ${
                        isDimmed ? 'opacity-35' : 'opacity-100'
                      } ${
                        isLinkTargetValid
                          ? 'bg-[#EEF4FB]'
                          : isLinkTargetInvalid
                            ? 'bg-rose-50/70'
                            : isSelected
                              ? 'bg-[#EEF4FB]/70'
                              : 'hover:bg-[#F8FAFD]'
                      }`}
                      onMouseEnter={() => setHoveredTaskId(w.id)}
                      onMouseLeave={() => {
                        setHoveredTaskId(null);
                        setHoverInfo(null);
                      }}
                    >
                      {/* Sticky Left Task Label */}
                      <button
                        type="button"
                        onClick={() => onSelectWorkItem(w.id)}
                        style={{ width: LEFT_COL_W }}
                        className={`sticky left-0 z-30 shrink-0 border-r border-[#DCE5F2] shadow-[2px_0_6px_-2px_rgba(15,37,68,0.08)] px-3.5 flex items-center justify-between gap-2 text-left cursor-pointer ${
                          isSelected ? 'bg-[#EEF4FB]' : 'bg-white group-hover:bg-[#F8FAFD]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-medium text-[#0F2544] truncate">{w.title}</div>
                          <div className="flex items-center gap-1.5 text-[11px] text-[#697D9B] tabular-nums truncate">
                            <PriorityText priority={w.priority} />
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                isRootRisk
                                  ? 'text-rose-600 font-medium'
                                  : isDownstream
                                    ? 'text-amber-700 font-medium'
                                    : ''
                              }
                            >
                              {overdueW ? '已超期' : isDownstream && w.status !== '阻塞' ? `${w.status}·受波及` : w.status}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{assigneeLabel(w)}</span>
                          </div>
                        </div>
                        {extNotes.length > 0 && (
                          <span title={extNotes.join('\n')} className="text-[#21569E] shrink-0">
                            <Link2 className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </button>

                      {/* Right Task Bar */}
                      <div style={{ width: timelineWindow.totalWidth }} className="relative shrink-0 flex items-center">
                        {sched.kind === 'bar' ? (() => {
                          const g = spanToBarGeometry(effectiveStart, effectiveEnd, timelineWindow);
                          const deltaBadge =
                            isDragged && activeDrag.hasMoved
                              ? activeDrag.mode === 'resize-start'
                                ? `${activeDrag.deltaStartDays > 0 ? '+' : ''}${activeDrag.deltaStartDays}天`
                                : `${activeDrag.deltaEndDays > 0 ? '+' : ''}${activeDrag.deltaEndDays}天`
                              : '';

                          return (
                            <>
                              {/* Live Drag Date Preview HUD */}
                              {isDragged && activeDrag.hasMoved && (
                                <div
                                  style={{ left: g.left }}
                                  className={`absolute -top-6 z-[25] px-2 py-0.5 rounded-md text-[11px] font-semibold shadow-md whitespace-nowrap pointer-events-none tabular-nums ${
                                    exceedsPrj
                                      ? 'bg-rose-600 text-white'
                                      : 'bg-[#0D306F] text-white'
                                  }`}
                                >
                                  {effectiveStart} ~ {effectiveEnd} ({deltaBadge})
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
                                onPointerDown={(e) => startBarDrag(e, w, 'move', sched.startIso, sched.endIso)}
                                onMouseMove={(e) => {
                                  if (!activeDrag && !linkDraft) setHoverInfo(buildHover(e.clientX, e.clientY));
                                }}
                                onMouseLeave={() => setHoverInfo(null)}
                                style={{ left: g.left, width: g.width }}
                                className={`group/bar absolute h-[24px] rounded-md border select-none z-[15] text-left transition-shadow ${trackCls} ${
                                  canWriteWorkItem ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                } ${exceedsPrj ? 'border-dashed border-rose-600' : ''} ${
                                  isDragged && activeDrag.hasMoved
                                    ? 'ring-2 ring-[#21569E] shadow-md z-[18]'
                                    : isLinkTargetValid
                                      ? 'ring-2 ring-[#21569E]'
                                      : isLinkTargetInvalid
                                        ? 'ring-2 ring-rose-500'
                                        : isSelected
                                          ? 'ring-2 ring-[#21569E]'
                                          : 'hover:brightness-95'
                                }`}
                              >
                                <div className="absolute inset-0 rounded-md overflow-hidden pointer-events-none">
                                  <div style={{ width: `${subPct}%` }} className={`h-full opacity-25 ${fillCls}`} />
                                  <div style={{ width: `${subPct}%` }} className={`absolute top-0 left-0 h-[2.5px] ${fillCls}`} />
                                  <div
                                    className={`absolute inset-0 flex items-center text-[11px] leading-none ${
                                      g.width < 66 ? 'justify-center px-1' : 'px-2 gap-1'
                                    } ${textCls}`}
                                  >
                                    {g.width >= 152 ? (
                                      <>
                                        <span className="font-semibold shrink-0">{statusTag}</span>
                                        <span aria-hidden="true" className="opacity-45 shrink-0">·</span>
                                        <span className="truncate font-medium">{w.title}</span>
                                      </>
                                    ) : g.width >= 66 ? (
                                      <span className="font-semibold truncate">{statusTag}</span>
                                    ) : (
                                      <span className="font-bold">{statusIcon}</span>
                                    )}
                                  </div>
                                </div>

                                {/* Left & Right Edge Resize Handles */}
                                {canWriteWorkItem && (
                                  <>
                                    <div
                                      onPointerDown={(e) =>
                                        startBarDrag(e, w, 'resize-start', sched.startIso, sched.endIso)
                                      }
                                      title="拖动左边缘调整开始日期"
                                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[#21569E]/35 rounded-l-md"
                                    />
                                    <div
                                      onPointerDown={(e) =>
                                        startBarDrag(e, w, 'resize-end', sched.startIso, sched.endIso)
                                      }
                                      title="拖动右边缘调整截止日期"
                                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-[#21569E]/35 rounded-r-md"
                                    />

                                    {/* Visual Drag-to-Link Connector Dot on Right Side */}
                                    <button
                                      type="button"
                                      aria-label={`从「${w.title}」拖拽建立依赖`}
                                      title="按住向右拖拽至其他任务条，快速建立依赖连线"
                                      onPointerDown={(e) => startLinkDrag(e, w)}
                                      onClick={(e) => e.stopPropagation()}
                                      className={`absolute -right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#21569E] shadow-xs cursor-crosshair transition-opacity z-[19] ${
                                        linkDraft?.fromItem.id === w.id
                                          ? 'opacity-100 scale-110 bg-[#21569E]'
                                          : 'opacity-0 group-hover:opacity-100 group-hover/bar:opacity-100 hover:scale-110'
                                      }`}
                                    />
                                  </>
                                )}
                              </div>

                              {g.width < 152 && (
                                <span
                                  style={{ left: g.left + g.width + 14 }}
                                  className="absolute z-[12] text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none truncate max-w-[240px]"
                                >
                                  {g.width < 66 ? (
                                    <>
                                      <span className={`font-semibold ${textCls}`}>{statusTag}</span>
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
                          const mx = Math.round(dateToX(effectiveEnd, timelineWindow));
                          return (
                            <>
                              {isDragged && activeDrag.hasMoved && (
                                <div
                                  style={{ left: mx - 30 }}
                                  className="absolute -top-6 z-[25] px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#0D306F] text-white shadow-md whitespace-nowrap pointer-events-none tabular-nums"
                                >
                                  截止 {effectiveEnd} ({activeDrag.deltaEndDays > 0 ? '+' : ''}
                                  {activeDrag.deltaEndDays}天)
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
                                onPointerDown={(e) => startBarDrag(e, w, 'milestone', '', sched.dueIso)}
                                onMouseMove={(e) => {
                                  if (!activeDrag && !linkDraft) setHoverInfo(buildHover(e.clientX, e.clientY));
                                }}
                                onMouseLeave={() => setHoverInfo(null)}
                                style={{ left: mx - 7 }}
                                className={`absolute w-3.5 h-3.5 rotate-45 border border-white shadow-xs z-[15] ${fillCls} ${
                                  canWriteWorkItem ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                } ${isLinkTargetValid ? 'ring-2 ring-[#21569E]' : ''}`}
                                aria-label={`${w.title} 截止 ${effectiveEnd}`}
                              />
                              {canWriteWorkItem && (
                                <button
                                  type="button"
                                  aria-label={`从「${w.title}」拖拽建立依赖`}
                                  title="按住拖拽至其他任务条建立依赖"
                                  onPointerDown={(e) => startLinkDrag(e, w)}
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ left: mx + 10 }}
                                  className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white border-2 border-[#21569E] opacity-0 group-hover:opacity-100 cursor-crosshair z-[19]"
                                />
                              )}
                              <span
                                style={{ left: mx + 26 }}
                                className="absolute z-[12] text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none"
                              >
                                <span className={`font-semibold ${textCls}`}>{statusTag}</span>
                                <span aria-hidden="true" className="mx-1 opacity-50">·</span>
                                {w.title}（截止 {effectiveEnd.slice(5)}）
                              </span>
                            </>
                          );
                        })()}
                      </div>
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
            {canWriteWorkItem
              ? '拖拽条块或左右边缘可调期 · 悬停右侧圆点拉线建依赖 · 点击任务原地展开详情'
              : '悬停任务条查看完整排期与依赖链 · 点击任务原地展开详情'}
          </span>
          <div className="flex flex-wrap items-center gap-3.5">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-emerald-600" /> ✓ 已完成
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-[#21569E]" /> ▸ 正常推进
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-amber-500" /> ⚠ 波及下游/待验收
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-rose-600" /> ! 阻塞/超期
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 border-t border-dashed border-[#21569E]" /> 项目起止边界
            </span>
          </div>
        </div>
      </Card>

      {/* Floating Rubber-Band Link Status Tag near cursor */}
      {linkDraft && (
        <div
          style={{ left: linkDraft.clientX + 14, top: linkDraft.clientY - 12 }}
          className={`fixed z-[60] pointer-events-none px-2.5 py-1 rounded-lg text-xs font-medium shadow-lg border whitespace-nowrap ${
            linkDraft.hoverTargetId && linkValidation && !linkValidation.ok
              ? 'bg-rose-600 text-white border-rose-700'
              : linkDraft.hoverTargetId && linkValidation?.ok
                ? 'bg-[#21569E] text-white border-[#174A8D]'
                : 'bg-white text-[#0F2544] border-[#B8D0EC]'
          }`}
        >
          {!linkDraft.hoverTargetId
            ? `拖拽至目标任务条建立依赖（起点：${linkDraft.fromItem.title.slice(0, 14)}…）`
            : linkValidation?.ok
              ? `松手建立依赖 → ${scheduledItemMap.get(linkDraft.hoverTargetId)?.title.slice(0, 18) || ''}`
              : linkValidation?.reason}
        </div>
      )}

      {/* Honest Unscheduled Tasks Section */}
      {unscheduledRows.length > 0 && (
        <Card className="p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-amber-800">
              待补全排期任务（{unscheduledRows.length}）— 缺少有效截止日期或日期倒挂，未伪造时间条
            </div>
            <span className="text-[11px] text-[#697D9B]">点击任务在右侧抽屉补全日期后立即上轴</span>
          </div>
          <div className="divide-y divide-[#EEF4FB] border border-[#DCE5F2] rounded-lg overflow-hidden">
            {unscheduledRows.map(({ item: w, reason }) => (
              <button
                key={w.id}
                type="button"
                onClick={() => onSelectWorkItem(w.id)}
                className="w-full px-3.5 py-2 flex items-center justify-between gap-3 bg-white hover:bg-[#F8FAFD] text-left cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#0F2544] truncate">{w.title}</div>
                  <div className="text-[11px] text-amber-700">{reason}</div>
                </div>
                <span className="text-xs text-[#21569E] font-medium shrink-0">补全日期 →</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      <GanttTooltip info={!activeDrag && !linkDraft ? hoverInfo : null} />

      <CascadeShiftDialog
        request={cascadeReq}
        busy={modalBusy}
        onClose={() => setCascadeReq(null)}
        onConfirm={handleConfirmCascade}
      />

      <LinkDependencyDialog
        request={linkReq}
        busy={modalBusy}
        onClose={() => setLinkReq(null)}
        onConfirm={handleConfirmLink}
      />

      <InspectDependencyDialog
        dependency={inspectDep}
        fromItem={inspectDep ? allWorkMap.get(inspectDep.fromWorkItemId) : undefined}
        toItem={inspectDep ? allWorkMap.get(inspectDep.toWorkItemId) : undefined}
        canDelete={canWriteWorkItem}
        busy={modalBusy}
        onClose={() => setInspectDep(null)}
        onDelete={handleDeleteDep}
      />
    </div>
  );
}
