import {
  AlertTriangle,
  Calendar,
  Crosshair,
  GitBranch,
  Link2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Agent, Project, TaskDependency, User, WorkItem, WorkItemStatus } from '../../../types/domain';
import { getTodayStr, isOverdue } from '../../../utils/metrics';
import { PriorityText } from '../../shared/StatusLabels';
import { btnSecondary, Card, EmptyBox, selectCls } from '../../shared/ui';
import { GanttHoverInfo, GanttTooltip } from './GanttTooltip';
import {
  buildTimelineHeaders,
  collectDependencyNeighborhood,
  computeProjectDelayPropagation,
  computeTimelineWindow,
  dateToX,
  GanttZoom,
  getWorkItemSchedule,
  getWorkItemSubtaskPercent,
  isTaskExceedingProjectEnd,
  isValidIsoDate,
  spanToBarGeometry,
} from './ganttUtils';

type DepDisplayMode = 'hover' | 'all' | 'critical';

interface ProjectGanttViewProps {
  project: Project;
  projectItems: WorkItem[];
  allWorkItems: WorkItem[];
  allProjects: Project[];
  dependencies: TaskDependency[];
  users: User[];
  agents: Agent[];
  selectedWorkItemId: string | null;
  onSelectWorkItem: (workItemId: string) => void;
  onOpenDepsTab: () => void;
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
  onSelectWorkItem,
  onOpenDepsTab,
}: ProjectGanttViewProps) {
  const today = getTodayStr();
  const [zoom, setZoom] = useState<Extract<GanttZoom, 'day' | 'week' | 'month'>>('day');
  const [depMode, setDepMode] = useState<DepDisplayMode>('hover');
  const [onlyRiskChain, setOnlyRiskChain] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('全部');
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<GanttHoverInfo | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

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

  // Intra-project dependencies among currently scheduled visible rows
  const scheduledIdSet = useMemo(() => new Set(scheduledRows.map((r) => r.item.id)), [scheduledRows]);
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
    // Focus on Today if within project span, else project start
    const anchorX =
      prjStartX !== null && prjEndX !== null && (todayX < prjStartX - 100 || todayX > prjEndX + 200)
        ? prjStartX
        : todayX;
    el.scrollTo({ left: Math.max(0, anchorX - viewportW * 0.3), behavior });
  };

  useEffect(() => {
    scrollToFocus('auto');
  }, [zoom, project.id, timelineWindow.startIso]);

  // Precompute bar geometry per row for crisp SVG Bezier curve routing
  const rowGeometryMap = useMemo(() => {
    const map = new Map<string, { rowIndex: number; left: number; right: number; centerY: number }>();
    scheduledRows.forEach((r, idx) => {
      if (r.sched.kind === 'bar') {
        const g = spanToBarGeometry(r.sched.startIso, r.sched.endIso, timelineWindow);
        map.set(r.item.id, {
          rowIndex: idx,
          left: g.left,
          right: g.left + g.width,
          centerY: idx * ROW_H + ROW_H / 2,
        });
      } else {
        const x = Math.round(dateToX(r.sched.dueIso, timelineWindow));
        map.set(r.item.id, {
          rowIndex: idx,
          left: x - 6,
          right: x + 6,
          centerY: idx * ROW_H + ROW_H / 2,
        });
      }
    });
    return map;
  }, [scheduledRows, timelineWindow]);

  // Hover neighborhood for progressive dependency focus (zero spaghetti clutter!)
  const hoverFocus = useMemo(() => {
    if (!hoveredTaskId) return null;
    return collectDependencyNeighborhood(hoveredTaskId, intraDeps, scheduledIdSet);
  }, [hoveredTaskId, intraDeps, scheduledIdSet]);

  // Determine which dependency curves are visible right now
  const visibleDeps = useMemo(() => {
    if (depMode === 'all') return intraDeps;
    if (depMode === 'critical') {
      return intraDeps.filter(
        (d) => propagation.criticalDepIds.has(d.id) || (hoverFocus ? hoverFocus.depIds.has(d.id) : false)
      );
    }
    // 'hover': always show critical delay-propagation chains lightly + hovered task's full chain
    return intraDeps.filter(
      (d) => propagation.criticalDepIds.has(d.id) || (hoverFocus ? hoverFocus.depIds.has(d.id) : false)
    );
  }, [depMode, intraDeps, propagation.criticalDepIds, hoverFocus]);

  const totalCanvasHeight = scheduledRows.length * ROW_H;
  const riskCount = propagation.rootRiskIds.size;
  const downstreamCount = propagation.downstreamImpactedIds.size;

  const buildBezierPath = (from: { right: number; centerY: number }, to: { left: number; centerY: number }): string => {
    const x1 = from.right;
    const y1 = from.centerY;
    const x2 = to.left - 3; // slight inset for crisp arrowhead
    const y2 = to.centerY;

    if (x2 >= x1 + 14) {
      const dx = Math.min(48, Math.max(18, (x2 - x1) * 0.45));
      return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    }
    // Clean S-curve wrap when downstream task starts before/at upstream end
    const midY = y1 < y2 ? y1 + ROW_H * 0.5 : y1 - ROW_H * 0.5;
    return `M ${x1} ${y1} L ${x1 + 12} ${y1} L ${x1 + 12} ${midY} L ${x2 - 14} ${midY} L ${x2 - 14} ${y2} L ${x2} ${y2}`;
  };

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
            {/* Dependency Line Mode */}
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

        {/* Project Schedule Health & Legend Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#E8EFF8] text-xs">
          <div className="flex flex-wrap items-center gap-3 text-[#465B78] tabular-nums">
            <span>
              项目计划窗口：<strong className="text-[#0F2544] font-medium">{project.startDate || '未设'} ~ {project.endDate || '未设'}</strong>
            </span>
            {riskCount > 0 && (
              <span className="text-rose-600 font-medium">
                · 阻塞/逾期根因 {riskCount} 项
              </span>
            )}
            {downstreamCount > 0 && (
              <span className="text-amber-700 font-medium">
                · 受阻塞波及下游 {downstreamCount} 项
              </span>
            )}
            {exceedCount > 0 && (
              <span className="text-rose-600 font-medium">
                · 超出项目截止日 {exceedCount} 项
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#697D9B]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-[#21569E]" /> 正常
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-rose-600" /> 阻塞/超期
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-amber-500" /> 波及下游
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-xs bg-emerald-600" /> 已完成
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 border-t border-dashed border-[#21569E]" /> 项目起止边界
            </span>
          </div>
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
              <div className="sticky top-0 z-30 flex bg-[#F4F7FB] border-b border-[#DCE5F2]">
                <div
                  style={{ width: LEFT_COL_W }}
                  className="sticky left-0 z-30 shrink-0 bg-[#F4F7FB] border-r border-[#DCE5F2] px-4 py-2 flex flex-col justify-center"
                >
                  <div className="text-xs font-semibold text-[#0D306F]">任务名称与执行人</div>
                  <div className="text-[11px] text-[#697D9B] tabular-nums">
                    已排期 {scheduledRows.length} 项 · 悬停高亮上下游依赖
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
                  style={{ left: LEFT_COL_W, width: timelineWindow.totalWidth, height: totalCanvasHeight }}
                  className="pointer-events-none absolute top-0 z-0 overflow-hidden"
                >
                  {/* Day-zoom weekend columns */}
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

                  {/* Out-of-plan zone past project endDate */}
                  {prjEndX !== null && prjEndX < timelineWindow.totalWidth && (
                    <div
                      style={{ left: prjEndX, width: timelineWindow.totalWidth - prjEndX }}
                      className="absolute top-0 bottom-0 bg-rose-50/35"
                    />
                  )}

                  {/* Vertical Gridlines */}
                  {headerModel.gridLines.map((gl, idx) => (
                    <div
                      key={idx}
                      style={{ left: gl.left }}
                      className={`absolute top-0 bottom-0 border-l ${
                        gl.isMajor ? 'border-[#DCE5F2]' : 'border-[#EEF4FB]'
                      }`}
                    />
                  ))}

                  {/* Project Start / End Boundary Dashed Lines */}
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

                  {/* Today Line */}
                  {todayX >= 0 && todayX <= timelineWindow.totalWidth && (
                    <div
                      style={{ left: todayX }}
                      className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500/85 z-10"
                    />
                  )}
                </div>

                {/* SVG Bezier Dependency Curves Layer */}
                {visibleDeps.length > 0 && (
                  <svg
                    width={timelineWindow.totalWidth}
                    height={totalCanvasHeight}
                    style={{ left: LEFT_COL_W }}
                    className="pointer-events-none absolute top-0 z-10 overflow-visible"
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

                      return (
                        <path
                          key={d.id}
                          d={buildBezierPath(fromG, toG)}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={isCritical || isHoverHighlighted ? 2 : 1.3}
                          strokeDasharray={d.type === 'relates_to' ? '4 3' : undefined}
                          strokeOpacity={isDim ? 0.2 : isCritical || isHoverHighlighted ? 0.95 : 0.65}
                          markerEnd={marker}
                        />
                      );
                    })}
                  </svg>
                )}

                {/* Task Rows */}
                {scheduledRows.map(({ item: w, sched }) => {
                  const overdueW = isOverdue(w, today);
                  const isRootRisk = propagation.rootRiskIds.has(w.id);
                  const isDownstream = propagation.downstreamImpactedIds.has(w.id);
                  const exceedsPrj = isTaskExceedingProjectEnd(w, project);
                  const extNotes = externalDepNotes.get(w.id) || [];
                  const subPct = getWorkItemSubtaskPercent(w);
                  const isSelected = selectedWorkItemId === w.id;
                  const isDimmed = Boolean(hoverFocus && !hoverFocus.nodeIds.has(w.id));

                  let trackCls = 'bg-[#DCE8F8] border-[#96B8E5]';
                  let fillCls = 'bg-[#21569E]';
                  let textCls = 'text-[#0D306F]';
                  let tone: GanttHoverInfo['statusTone'] = 'normal';

                  if (w.status === '已完成') {
                    trackCls = 'bg-emerald-100 border-emerald-300';
                    fillCls = 'bg-emerald-600';
                    textCls = 'text-emerald-900';
                    tone = 'success';
                  } else if (isRootRisk) {
                    trackCls = 'bg-rose-100 border-rose-400';
                    fillCls = 'bg-rose-600';
                    textCls = 'text-rose-900';
                    tone = 'danger';
                  } else if (isDownstream || w.status === '待验收') {
                    trackCls = 'bg-amber-100 border-amber-400';
                    fillCls = 'bg-amber-500';
                    textCls = 'text-amber-900';
                    tone = 'warning';
                  }

                  const buildHover = (x: number, y: number): GanttHoverInfo => {
                    const warnings: string[] = [];
                    if (overdueW) warnings.push(`任务截止日 ${w.dueDate} 已超期`);
                    if (w.status === '阻塞') warnings.push('任务当前处于阻塞状态');
                    if (isDownstream) warnings.push('受上游阻塞或逾期任务传导影响，存在顺延风险');
                    if (exceedsPrj) warnings.push(`任务截止日（${w.dueDate}）超出项目计划结束日（${project.endDate}）`);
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
                          ? `${sched.startIso} ~ ${sched.endIso}`
                          : `截止 ${sched.dueIso}（缺开始日期）`,
                      progressText:
                        w.subtasks.length > 0
                          ? `子任务 ${w.subtasks.filter((st) => st.done).length}/${w.subtasks.length}（${subPct}%）`
                          : undefined,
                      warnings,
                      note: '点击任务条右侧原地展开详情、催办或验收',
                    };
                  };

                  return (
                    <div
                      key={w.id}
                      style={{ height: ROW_H }}
                      className={`flex border-b border-[#EEF4FB] transition-opacity ${
                        isDimmed ? 'opacity-35' : 'opacity-100'
                      } ${isSelected ? 'bg-[#EEF4FB]/70' : 'hover:bg-[#F8FAFD]'}`}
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
                        className={`sticky left-0 z-20 shrink-0 border-r border-[#DCE5F2] px-3.5 flex items-center justify-between gap-2 text-left cursor-pointer ${
                          isSelected ? 'bg-[#EEF4FB]' : 'bg-white hover:bg-[#F8FAFD]'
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
                          const g = spanToBarGeometry(sched.startIso, sched.endIso, timelineWindow);
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => onSelectWorkItem(w.id)}
                                onMouseMove={(e) => setHoverInfo(buildHover(e.clientX, e.clientY))}
                                onMouseLeave={() => setHoverInfo(null)}
                                style={{ left: g.left, width: g.width }}
                                className={`absolute h-[24px] rounded-md border overflow-hidden cursor-pointer z-20 text-left transition-transform hover:brightness-95 ${trackCls} ${
                                  exceedsPrj ? 'border-dashed border-rose-600' : ''
                                } ${isSelected ? 'ring-2 ring-[#21569E]' : ''}`}
                              >
                                <div style={{ width: `${subPct}%` }} className={`h-full opacity-25 ${fillCls}`} />
                                <div style={{ width: `${subPct}%` }} className={`absolute top-0 left-0 h-[2.5px] ${fillCls}`} />
                                <div className="absolute inset-0 px-2 flex items-center text-[11px] font-medium truncate">
                                  <span className={`truncate ${textCls}`}>{g.width > 84 ? w.title : ''}</span>
                                </div>
                              </button>
                              {g.width <= 84 && (
                                <span
                                  style={{ left: g.left + g.width + 6 }}
                                  className="absolute text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none truncate max-w-[200px]"
                                >
                                  {w.title}
                                </span>
                              )}
                            </>
                          );
                        })() : (() => {
                          const mx = Math.round(dateToX(sched.dueIso, timelineWindow));
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => onSelectWorkItem(w.id)}
                                onMouseMove={(e) => setHoverInfo(buildHover(e.clientX, e.clientY))}
                                onMouseLeave={() => setHoverInfo(null)}
                                style={{ left: mx - 7 }}
                                className={`absolute w-3.5 h-3.5 rotate-45 border border-white shadow-xs cursor-pointer z-20 ${fillCls}`}
                                aria-label={`${w.title} 截止 ${sched.dueIso}`}
                              />
                              <span
                                style={{ left: mx + 12 }}
                                className="absolute text-[11px] text-[#465B78] whitespace-nowrap pointer-events-none"
                              >
                                {w.title}（截止 {sched.dueIso.slice(5)}）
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
      </Card>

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

      <GanttTooltip info={hoverInfo} />
    </div>
  );
}
