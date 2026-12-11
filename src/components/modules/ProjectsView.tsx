import { ArrowLeft, Briefcase, CheckSquare, ChevronRight, GitBranch, Kanban, Pencil, Plus, Save, Search, Trash2 } from 'lucide-react';
import { FormEvent, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { Priority, Project, WorkItem, WorkItemStatus } from '../../types/domain';
import { getProjectProgress, getTodayStr, isOverdue } from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';
import { WorkItemDetailDrawer } from '../shared/WorkItemDetailDrawer';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { PortfolioGanttView } from './gantt/PortfolioGanttView';
import { ProjectGanttView } from './gantt/ProjectGanttView';

type ProjectDetailTab = 'list' | 'kanban' | 'gantt' | 'deps';
type TaskQuickScope = 'all' | 'mine' | 'accept' | 'risk';

const KANBAN_COLS: WorkItemStatus[] = ['待确认', '待开始', '进行中', '待验收', '阻塞', '已完成'];
const ALL_STATUSES: WorkItemStatus[] = ['待确认', '待开始', '进行中', '阻塞', '待验收', '已完成', '已取消'];

export function ProjectsView() {
  const {
    projects,
    workItems,
    users,
    agents,
    departments,
    dependencies,
    evidence,
    executions,
    organization,
    currentUserId,
    selectedProjectId,
    selectedWorkItemId,
    projectsWorkspaceView,
    workItemFilterProjectId,
    workItemFilterDeptId,
    workItemFilterOwnerId,
    permissions,
    busyAction,
    setProjectsWorkspaceView,
    selectProject,
    selectWorkItem,
    clearWorkItemFilters,
    createProject,
    createProjectWorkItem,
    updateProjectStatus,
    updateProject,
    updateWorkItem,
    addDependency,
    removeDependency,
  } = useAppStore(
    useShallow((s) => ({
      projects: s.projects,
      workItems: s.workItems,
      users: s.users,
      agents: s.agents,
      departments: s.departments,
      dependencies: s.dependencies,
      evidence: s.evidence,
      executions: s.executions,
      organization: s.organization,
      currentUserId: s.currentUserId,
      selectedProjectId: s.selectedProjectId,
      selectedWorkItemId: s.selectedWorkItemId,
      projectsWorkspaceView: s.projectsWorkspaceView,
      workItemFilterProjectId: s.workItemFilterProjectId,
      workItemFilterDeptId: s.workItemFilterDeptId,
      workItemFilterOwnerId: s.workItemFilterOwnerId,
      permissions: s.permissions,
      busyAction: s.busyAction,
      setProjectsWorkspaceView: s.setProjectsWorkspaceView,
      selectProject: s.selectProject,
      selectWorkItem: s.selectWorkItem,
      clearWorkItemFilters: s.clearWorkItemFilters,
      createProject: s.createProject,
      createProjectWorkItem: s.createProjectWorkItem,
      updateProjectStatus: s.updateProjectStatus,
      updateProject: s.updateProject,
      updateWorkItem: s.updateWorkItem,
      addDependency: s.addDependency,
      removeDependency: s.removeDependency,
    }))
  );

  const canWriteProject = permissions.includes('project:write');
  const canWriteWorkItem = permissions.includes('workitem:write');

  // Shared Kanban drag state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<WorkItemStatus | null>(null);

  // Global tasks / kanban filters
  const [taskScope, setTaskScope] = useState<TaskQuickScope>('all');
  const [localProjectFilter, setLocalProjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('全部');
  const [taskSearch, setTaskSearch] = useState('');
  const [kanbanProjectId, setKanbanProjectId] = useState('all');
  const [kanbanOnlyMine, setKanbanOnlyMine] = useState(false);

  // Project-level state
  const [detailTab, setDetailTab] = useState<ProjectDetailTab>('list');
  const [detailStatusFilter, setDetailStatusFilter] = useState<string>('全部');
  const [detailSearch, setDetailSearch] = useState('');

  // Forms state
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', obj: '', dept: '', owner: '', start: '', end: '', priority: '', goalId: '' });
  const [editing, setEditing] = useState<Project | null>(null);
  const [editForm, setEditForm] = useState({ name: '', obj: '', owner: '', start: '', end: '', priority: 'P1' as Priority, goalId: '', risk: '' });
  const [showDep, setShowDep] = useState(false);
  const [depForm, setDepForm] = useState({ from: '', to: '', type: 'blocks' as 'blocks' | 'relates_to', note: '' });
  const [showSub, setShowSub] = useState(false);
  const [sub, setSub] = useState({ title: '', obj: '', owner: '', start: '', due: '', priority: '', criteria: '' });

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;
  const userName = (id?: string | null) => users.find((u) => u.id === id)?.name || id || '待指定';
  const projectName = (id?: string | null) => (id ? projects.find((p) => p.id === id)?.name || id : '未关联项目');
  const isMine = (w: WorkItem) => w.ownerId === currentUserId || (w.assigneeType === 'human' && w.assigneeId === currentUserId);

  const effectiveProjectFilter = workItemFilterProjectId || localProjectFilter;
  const hasExternalFilter = Boolean(workItemFilterProjectId || workItemFilterDeptId || workItemFilterOwnerId);

  const activeWorkCount = useMemo(
    () => workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消').length,
    [workItems]
  );
  const riskWorkCount = useMemo(
    () => workItems.filter((w) => w.status === '阻塞' || isOverdue(w)).length,
    [workItems]
  );
  const pendingAcceptCount = useMemo(
    () => workItems.filter((w) => w.status === '待验收').length,
    [workItems]
  );
  const myWorkCount = useMemo(
    () => workItems.filter((w) => isMine(w) && w.status !== '已完成' && w.status !== '已取消').length,
    [workItems, currentUserId]
  );

  const filteredTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return workItems.filter((w) => {
      if (workItemFilterDeptId && w.departmentId !== workItemFilterDeptId) return false;
      if (workItemFilterOwnerId && w.ownerId !== workItemFilterOwnerId && w.assigneeId !== workItemFilterOwnerId) return false;
      if (effectiveProjectFilter === 'unlinked') {
        if (w.projectId) return false;
      } else if (effectiveProjectFilter !== 'all' && w.projectId !== effectiveProjectFilter) {
        return false;
      }
      if (taskScope === 'mine' && !isMine(w)) return false;
      if (taskScope === 'accept' && w.status !== '待验收') return false;
      if (taskScope === 'risk' && w.status !== '阻塞' && !isOverdue(w)) return false;
      if (statusFilter !== '全部' && w.status !== statusFilter) return false;
      if (q && !`${w.title} ${w.objective} ${w.id} ${projectName(w.projectId)}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [workItems, workItemFilterDeptId, workItemFilterOwnerId, effectiveProjectFilter, taskScope, statusFilter, taskSearch, currentUserId, projects]);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.obj.trim() || !form.owner || !form.dept || !form.start || !form.end || !form.priority) return;
    const p = await createProject({
      name: form.name.trim(), objective: form.obj.trim(), ownerId: form.owner, departmentId: form.dept,
      startDate: form.start, endDate: form.end, priority: form.priority as Priority,
      strategicGoalId: form.goalId || organization.strategicGoals[0]?.id || '',
    });
    if (!p) return;
    setForm({ name: '', obj: '', dept: '', owner: '', start: '', end: '', priority: '', goalId: '' });
    setShowCreate(false);
    selectProject(p.id);
    setDetailTab('list');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !editForm.name.trim() || !editForm.obj.trim() || editForm.start > editForm.end) return;
    const ok = await updateProject(selectedProject.id, {
      name: editForm.name.trim(), objective: editForm.obj.trim(), ownerId: editForm.owner,
      startDate: editForm.start, endDate: editForm.end, priority: editForm.priority,
      strategicGoalId: editForm.goalId, riskSummary: editForm.risk.trim(),
    });
    if (ok) setEditing(null);
  };

  const handleAddDep = async (e: FormEvent) => {
    e.preventDefault();
    if (!depForm.from || !depForm.to || depForm.from === depForm.to) return;
    await addDependency(depForm.from, depForm.to, depForm.type, depForm.note.trim() || undefined);
    setDepForm({ from: '', to: '', type: 'blocks', note: '' });
    setShowDep(false);
  };

  const handleAddSub = async (stageAsPending: boolean) => {
    if (!selectedProject || !sub.title.trim()) return;
    const ok = await createProjectWorkItem(selectedProject.id, {
      title: sub.title.trim(), objective: sub.obj.trim(), ownerId: sub.owner,
      assigneeType: 'human', assigneeId: sub.owner, startDate: sub.start, dueDate: sub.due,
      priority: sub.priority as Priority, acceptanceCriteria: sub.criteria.trim(),
      status: stageAsPending ? '待确认' : '待开始', allowPendingConfirmation: stageAsPending,
    });
    if (ok) {
      setSub({ title: '', obj: '', owner: '', start: '', due: '', priority: '', criteria: '' });
      setShowSub(false);
    }
  };

  const renderKanbanGrid = (items: WorkItem[]) => (
    <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-3">
      {KANBAN_COLS.map((col) => {
        const colItems = items.filter((w) => w.status === col);
        return (
          <div
            key={col}
            onDragOver={(e) => { e.preventDefault(); setDragOverCol(col); }}
            onDragLeave={() => setDragOverCol(null)}
            onDrop={async (e) => {
              e.preventDefault();
              setDragOverCol(null);
              if (draggingId && canWriteWorkItem) await updateWorkItem(draggingId, { status: col });
              setDraggingId(null);
            }}
            className={`rounded-lg border p-2.5 space-y-2 min-h-[280px] transition-colors ${
              dragOverCol === col ? 'bg-[#EEF4FB] border-[#21569E]' : 'bg-[#F8FAFD] border-[#DCE5F2]'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700 px-1">
              <span>{col}</span>
              <span className="tabular-nums text-slate-400">{colItems.length}</span>
            </div>
            {colItems.length === 0 ? (
              <div className="text-[11px] text-slate-400 px-1 py-4 text-center">暂无任务</div>
            ) : (
              colItems.map((w) => (
                <div
                  key={w.id}
                  draggable={canWriteWorkItem}
                  onDragStart={() => setDraggingId(w.id)}
                  onClick={() => selectWorkItem(w.id)}
                  className={`bg-white border rounded-md p-2.5 space-y-1.5 cursor-pointer transition-colors ${
                    selectedWorkItemId === w.id ? 'border-[#21569E] bg-[#EEF4FB]/40' : 'border-slate-200 hover:border-[#21569E]/60'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] tabular-nums">
                    <PriorityText priority={w.priority} />
                    <span className={isOverdue(w) ? 'text-rose-600 font-medium' : 'text-slate-400'}>
                      {w.dueDate || '未设'}
                    </span>
                  </div>
                  <div className="text-[13px] font-medium text-slate-900 line-clamp-2 leading-snug">{w.title}</div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 pt-0.5">
                    <span className="truncate">{userName(w.ownerId)}</span>
                    {!selectedProject && w.projectId && (
                      <span className="truncate max-w-[100px] text-slate-400">{projectName(w.projectId)}</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        );
      })}
    </div>
  );

  const renderDrawer = () => (
    <WorkItemDetailDrawer
      workItemId={selectedWorkItemId}
      onClose={() => selectWorkItem(null)}
      onOpenProject={(pid) => {
        selectWorkItem(null);
        selectProject(pid);
        setDetailTab('list');
      }}
    />
  );

  // =========================================================================
  // LEVEL B: Project-Scoped In-Place Workspace (when a project is selected)
  // =========================================================================
  if (selectedProject) {
    const prog = getProjectProgress(selectedProject.id, workItems);
    const prjItems = workItems.filter((w) => w.projectId === selectedProject.id);
    const prjFilteredItems = prjItems.filter((w) => {
      if (detailStatusFilter !== '全部' && w.status !== detailStatusFilter) return false;
      if (detailSearch.trim() && !`${w.title} ${w.objective} ${w.id}`.toLowerCase().includes(detailSearch.trim().toLowerCase())) return false;
      return true;
    });
    const prjDeps = dependencies.filter((d) => prjItems.some((w) => w.id === d.fromWorkItemId || w.id === d.toWorkItemId));
    const prjEvidence = evidence.filter((ev) => ev.relatedProjectId === selectedProject.id || prjItems.some((w) => w.evidenceIds.includes(ev.id)));
    const prjExecs = executions.filter((ex) => prjItems.some((w) => w.id === ex.workItemId));

    return (
      <>
        <div className="space-y-5">
          {/* Breadcrumb & Project Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  selectProject(null);
                  setEditing(null);
                  setShowSub(false);
                }}
                className={btnSecondary}
              >
                <ArrowLeft className="w-4 h-4" /> 返回项目与任务
              </button>
              <span className="hidden sm:inline text-xs text-slate-400">/</span>
              <span className="hidden sm:inline text-xs font-medium text-slate-600 truncate max-w-[320px]">{selectedProject.name}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canWriteProject && (
                <>
                  <select
                    aria-label="项目状态"
                    value={selectedProject.status}
                    onChange={(e) => void updateProjectStatus(selectedProject.id, e.target.value as Project['status'])}
                    className={selectCls}
                  >
                    {(['规划中', '进行中', '有风险', '已完成'] as const).map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(selectedProject);
                      setEditForm({
                        name: selectedProject.name, obj: selectedProject.objective, owner: selectedProject.ownerId,
                        start: selectedProject.startDate, end: selectedProject.endDate, priority: selectedProject.priority,
                        goalId: selectedProject.strategicGoalId || '', risk: selectedProject.riskSummary || '',
                      });
                    }}
                    className={btnSecondary}
                  >
                    <Pencil className="w-4 h-4" /> 编辑项目
                  </button>
                </>
              )}
              {canWriteWorkItem && (
                <button type="button" onClick={() => setShowSub((v) => !v)} className={btnPrimary}>
                  <Plus className="w-4 h-4" /> 新建项目任务
                </button>
              )}
            </div>
          </div>

          {/* Project Header Summary */}
          <Card className="p-5 space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                  <span className="font-mono">{selectedProject.id}</span>
                  <span aria-hidden="true">·</span>
                  <PriorityText priority={selectedProject.priority} />
                  <span aria-hidden="true">·</span>
                  <span className={selectedProject.status === '有风险' ? 'text-rose-600 font-medium' : 'text-slate-700 font-medium'}>
                    {selectedProject.status}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>负责人 {userName(selectedProject.ownerId)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{selectedProject.startDate} ~ {selectedProject.endDate}</span>
                </div>
                <h2 className="text-xl font-semibold text-slate-900">{selectedProject.name}</h2>
                <p className="text-[13px] text-slate-600 leading-relaxed">{selectedProject.objective}</p>
              </div>
              <div className="text-right space-y-1.5 shrink-0 min-w-[160px] tabular-nums">
                <div className="text-lg font-bold text-[#21569E]">{prog.percent}% 完成</div>
                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-full bg-[#21569E] rounded-full transition-all" style={{ width: `${prog.percent}%` }} />
                </div>
                <div className="text-xs text-slate-500">
                  已完成 {prog.completed}/{prog.total} 项 · 证据 {prjEvidence.length} · 执行 {prjExecs.length}
                </div>
              </div>
            </div>
            {selectedProject.riskSummary && (
              <div className="text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2">
                风险摘要：{selectedProject.riskSummary}
              </div>
            )}
          </Card>

          {editing && (
            <Card className="p-5">
              <form onSubmit={handleSaveEdit} className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="项目名称"><input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className={inputCls} required /></Field>
                <Field label="负责人">
                  <select value={editForm.owner} onChange={(e) => setEditForm({ ...editForm, owner: e.target.value })} className={selectCls + ' w-full'}>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}
                  </select>
                </Field>
                <Field label="开始日期"><input type="date" value={editForm.start} onChange={(e) => setEditForm({ ...editForm, start: e.target.value })} className={inputCls} required /></Field>
                <Field label="结束日期"><input type="date" value={editForm.end} onChange={(e) => setEditForm({ ...editForm, end: e.target.value })} className={inputCls} required /></Field>
                <Field label="优先级">
                  <select value={editForm.priority} onChange={(e) => setEditForm({ ...editForm, priority: e.target.value as Priority })} className={selectCls + ' w-full'}>
                    {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </Field>
                <Field label="战略目标">
                  <select value={editForm.goalId} onChange={(e) => setEditForm({ ...editForm, goalId: e.target.value })} className={selectCls + ' w-full'}>
                    <option value="">不关联</option>
                    {organization.strategicGoals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
                  </select>
                </Field>
                <div className="md:col-span-2">
                  <Field label="项目目标"><textarea rows={2} value={editForm.obj} onChange={(e) => setEditForm({ ...editForm, obj: e.target.value })} className={inputCls} required /></Field>
                </div>
                <div className="md:col-span-2">
                  <Field label="风险摘要"><input value={editForm.risk} onChange={(e) => setEditForm({ ...editForm, risk: e.target.value })} className={inputCls} /></Field>
                </div>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button type="button" onClick={() => setEditing(null)} className={btnSecondary}>取消</button>
                  <button type="submit" disabled={Boolean(busyAction)} className={btnPrimary}><Save className="w-4 h-4" /> 保存修改</button>
                </div>
              </form>
            </Card>
          )}

          {showSub && (
            <Card className="p-5 space-y-3">
              <div className="text-sm font-semibold text-slate-900">新建项目任务（严格七要素校验）</div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <Field label="任务标题 *"><input value={sub.title} onChange={(e) => setSub({ ...sub, title: e.target.value })} className={inputCls} /></Field>
                <Field label="责任人">
                  <select value={sub.owner} onChange={(e) => setSub({ ...sub, owner: e.target.value })} className={selectCls + ' w-full'}>
                    <option value="">请选择</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </Field>
                <Field label="优先级">
                  <select value={sub.priority} onChange={(e) => setSub({ ...sub, priority: e.target.value })} className={selectCls + ' w-full'}>
                    <option value="">请选择</option>
                    {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </Field>
                <Field label="开始日期"><input type="date" value={sub.start} onChange={(e) => setSub({ ...sub, start: e.target.value })} className={inputCls} /></Field>
                <Field label="截止日期"><input type="date" value={sub.due} onChange={(e) => setSub({ ...sub, due: e.target.value })} className={inputCls} /></Field>
                <Field label="验收标准"><input value={sub.criteria} onChange={(e) => setSub({ ...sub, criteria: e.target.value })} className={inputCls} /></Field>
                <div className="md:col-span-3"><Field label="明确目标"><input value={sub.obj} onChange={(e) => setSub({ ...sub, obj: e.target.value })} className={inputCls} /></Field></div>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowSub(false)} className={btnSecondary}>取消</button>
                <button type="button" onClick={() => void handleAddSub(true)} className={btnSecondary}>缺项暂存待确认</button>
                <button type="button" onClick={() => void handleAddSub(false)} className={btnPrimary}>校验七要素并创建</button>
              </div>
            </Card>
          )}

          {/* Project-Scoped View Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabStrip
              tabs={[
                { id: 'list' as const, label: '任务列表', count: prjItems.length },
                { id: 'kanban' as const, label: '项目看板' },
                { id: 'gantt' as const, label: '项目甘特图' },
                { id: 'deps' as const, label: '依赖关系', count: prjDeps.length },
              ]}
              active={detailTab}
              onChange={setDetailTab}
            />
            {detailTab === 'list' && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={detailSearch}
                    onChange={(e) => setDetailSearch(e.target.value)}
                    placeholder="搜索本项目任务..."
                    className={`${inputCls} pl-8 w-52`}
                  />
                </div>
                <select value={detailStatusFilter} onChange={(e) => setDetailStatusFilter(e.target.value)} className={selectCls}>
                  <option value="全部">全部状态 ({prjItems.length})</option>
                  {ALL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            )}
          </div>

          {detailTab === 'list' && (
            <Card className="overflow-hidden">
              {prjFilteredItems.length === 0 ? (
                <div className="p-6">
                  <EmptyBox
                    title={prjItems.length === 0 ? '本项目暂无任务' : '无匹配任务'}
                    desc={prjItems.length === 0 ? '点击上方「新建项目任务」拆分落地项。' : '尝试调整状态筛选或搜索关键词。'}
                  />
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {prjFilteredItems.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => selectWorkItem(w.id)}
                      className={`w-full text-left px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                        selectedWorkItemId === w.id ? 'bg-[#EEF4FB]/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-sm font-medium text-slate-900 truncate">{w.title}</div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                          <PriorityText priority={w.priority} />
                          <span aria-hidden="true">·</span>
                          <WorkItemStatusText status={w.status} />
                          {isOverdue(w) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-rose-600 font-medium">已超期</span>
                            </>
                          )}
                          {w.subtasks.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>子任务 {w.subtasks.filter((st) => st.done).length}/{w.subtasks.length}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-4 text-xs text-slate-500 shrink-0 tabular-nums">
                        <AssigneeDisplay assigneeType={w.assigneeType} assigneeId={w.assigneeId} users={users} agents={agents} />
                        <span>{w.dueDate || '未设截止'}</span>
                        <ChevronRight className="w-4 h-4 text-slate-300" />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Card>
          )}

          {detailTab === 'kanban' && (
            <div className="space-y-2">
              <div className="text-xs text-slate-500">拖拽任务卡片可原地流转状态，点击卡片在右侧展开完整详情与 AI 推进工具。</div>
              {renderKanbanGrid(prjItems)}
            </div>
          )}

          {detailTab === 'gantt' && (
            <ProjectGanttView
              project={selectedProject}
              projectItems={prjItems}
              allWorkItems={workItems}
              allProjects={projects}
              dependencies={dependencies}
              users={users}
              agents={agents}
              selectedWorkItemId={selectedWorkItemId}
              canWriteWorkItem={canWriteWorkItem}
              onSelectWorkItem={(wid) => selectWorkItem(wid)}
              onOpenDepsTab={() => setDetailTab('deps')}
              onRescheduleWorkItem={async (workItemId, startDate, dueDate, auditDetail) => {
                const patch: Partial<WorkItem> = startDate ? { startDate, dueDate } : { dueDate };
                await updateWorkItem(workItemId, patch, auditDetail);
              }}
              onAddDependency={(fromId, toId, type, note) => addDependency(fromId, toId, type, note)}
              onRemoveDependency={(depId) => removeDependency(depId)}
            />
          )}

          {detailTab === 'deps' && (
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                  <GitBranch className="w-4 h-4 text-[#21569E]" /> 任务依赖关系（{prjDeps.length}）
                </span>
                {canWriteWorkItem && (
                  <button type="button" onClick={() => setShowDep((v) => !v)} className={btnSecondary}>
                    <Plus className="w-3.5 h-3.5" /> 添加依赖
                  </button>
                )}
              </div>
              {showDep && (
                <form onSubmit={handleAddDep} className="grid grid-cols-1 md:grid-cols-4 gap-2 p-3 bg-slate-50 rounded-md">
                  <select value={depForm.from} onChange={(e) => setDepForm({ ...depForm, from: e.target.value })} className={selectCls}>
                    <option value="">前置任务</option>
                    {prjItems.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
                  </select>
                  <select value={depForm.to} onChange={(e) => setDepForm({ ...depForm, to: e.target.value })} className={selectCls}>
                    <option value="">受阻任务</option>
                    {prjItems.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
                  </select>
                  <input value={depForm.note} onChange={(e) => setDepForm({ ...depForm, note: e.target.value })} placeholder="说明（可选）" className={inputCls} />
                  <button type="submit" className={btnPrimary}>确认添加</button>
                </form>
              )}
              {prjDeps.length === 0 ? (
                <EmptyBox title="暂无任务依赖" desc="可添加任务之间的前置阻塞或关联关系。" />
              ) : (
                <div className="space-y-2">
                  {prjDeps.map((d) => (
                    <div key={d.id} className="flex items-center justify-between text-[13px] px-3 py-2 bg-slate-50 rounded-md">
                      <span>
                        {workItems.find((w) => w.id === d.fromWorkItemId)?.title || d.fromWorkItemId}
                        <strong className="mx-2 text-[#21569E]">{d.type === 'blocks' ? '阻塞 →' : '关联 →'}</strong>
                        {workItems.find((w) => w.id === d.toWorkItemId)?.title || d.toWorkItemId}
                        {d.note && <span className="text-slate-500 ml-2">({d.note})</span>}
                      </span>
                      {canWriteWorkItem && (
                        <button type="button" onClick={() => void removeDependency(d.id)} className={btnDanger}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
        {renderDrawer()}
      </>
    );
  }

  // =========================================================================
  // LEVEL A: Unified Projects & Tasks Workspace
  // =========================================================================
  const today = getTodayStr();
  const riskProjectCount = projects.filter((p) => p.status === '有风险').length;
  const activeProjectCount = projects.filter((p) => p.status === '进行中').length;
  const kanbanItems = workItems.filter((w) => {
    if (kanbanProjectId !== 'all' && w.projectId !== kanbanProjectId) return false;
    if (kanbanOnlyMine && !isMine(w)) return false;
    return true;
  });

  return (
    <>
      <div className="space-y-5">
        <SectionHeader
          title="项目与任务"
          subtitle="统一管理项目组合进度、跨项目任务台账、拖拽协作看板与多项目甘特图；点击任意任务右侧原地展开详情"
          icon={<Briefcase className="w-5 h-5 text-[#21569E]" />}
          actions={
            <>
              <TabStrip
                tabs={[
                  { id: 'overview' as const, label: '项目总览', count: projects.length },
                  { id: 'tasks' as const, label: '任务台账', count: activeWorkCount },
                  { id: 'kanban' as const, label: '协作看板' },
                  { id: 'timeline' as const, label: '多项目甘特图' },
                ]}
                active={projectsWorkspaceView}
                onChange={setProjectsWorkspaceView}
              />
              {canWriteProject && (
                <button type="button" onClick={() => setShowCreate((v) => !v)} className={btnPrimary}>
                  <Plus className="w-4 h-4" /> 新建项目
                </button>
              )}
            </>
          }
        />

        <KpiStrip
          items={[
            { label: '在管项目', value: projects.length, sub: `进行中 ${activeProjectCount}` },
            { label: '未完成任务', value: activeWorkCount, tone: 'text-[#21569E]', sub: `我负责 ${myWorkCount}` },
            { label: '待验收签批', value: pendingAcceptCount, tone: pendingAcceptCount > 0 ? 'text-amber-700' : 'text-slate-900', sub: `今日 ${today}` },
            {
              label: '风险与阻塞',
              value: riskProjectCount + riskWorkCount,
              tone: riskProjectCount + riskWorkCount > 0 ? 'text-rose-600' : 'text-slate-900',
              sub: `项目 ${riskProjectCount} · 任务 ${riskWorkCount}`,
            },
          ]}
        />

        {showCreate && (
          <Card className="p-5">
            <form onSubmit={handleCreateProject} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Field label="项目名称 *"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} required /></Field>
              <Field label="责任人 *">
                <select value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} className={selectCls + ' w-full'} required>
                  <option value="">请选择</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}
                </select>
              </Field>
              <Field label="归属部门 *">
                <select value={form.dept} onChange={(e) => setForm({ ...form, dept: e.target.value })} className={selectCls + ' w-full'} required>
                  <option value="">请选择</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </Field>
              <Field label="开始日期 *"><input type="date" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} className={inputCls} required /></Field>
              <Field label="结束日期 *"><input type="date" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} className={inputCls} required /></Field>
              <Field label="优先级 *">
                <select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} className={selectCls + ' w-full'} required>
                  <option value="">请选择</option>
                  {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </Field>
              <div className="md:col-span-3"><Field label="明确目标 *"><input value={form.obj} onChange={(e) => setForm({ ...form, obj: e.target.value })} className={inputCls} required /></Field></div>
              <div className="md:col-span-3 flex justify-end gap-2">
                <button type="button" onClick={() => setShowCreate(false)} className={btnSecondary}>取消</button>
                <button type="submit" disabled={Boolean(busyAction)} className={btnPrimary}>创建项目</button>
              </div>
            </form>
          </Card>
        )}

        {/* VIEW 1: Project Portfolio Overview */}
        {projectsWorkspaceView === 'overview' && (
          projects.length === 0 ? (
            <Card className="p-8">
              <EmptyBox title="暂无项目" desc="点击右上角「新建项目」创建第一个项目工作区。" />
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {projects.map((p) => {
                const prog = getProjectProgress(p.id, workItems);
                const pItems = workItems.filter((w) => w.projectId === p.id);
                const pBlocked = pItems.filter((w) => w.status === '阻塞' || isOverdue(w)).length;
                return (
                  <Card
                    key={p.id}
                    className="p-4 hover:border-[#21569E]/60 transition-colors cursor-pointer"
                  >
                    <div
                      onClick={() => {
                        selectProject(p.id);
                        setDetailTab('list');
                      }}
                      className="space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <div className="flex items-center gap-2 text-slate-600">
                          <PriorityText priority={p.priority} />
                          <span aria-hidden="true">·</span>
                          <span className={p.status === '有风险' ? 'text-rose-600 font-medium' : 'text-slate-600'}>{p.status}</span>
                          {pBlocked > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-rose-600 font-medium">{pBlocked} 项阻塞/超期</span>
                            </>
                          )}
                        </div>
                        <span className="text-slate-400">{p.startDate} ~ {p.endDate}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-base font-semibold text-slate-900 truncate">{p.name}</div>
                        <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
                      </div>
                      <p className="text-[13px] text-slate-600 line-clamp-2 leading-relaxed">{p.objective}</p>
                      <div className="space-y-1.5 pt-1">
                        <div className="flex justify-between text-xs text-slate-500 tabular-nums">
                          <span>负责人：{userName(p.ownerId)}</span>
                          <span>任务 {prog.completed}/{prog.total}（{prog.percent}%）</span>
                        </div>
                        <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-[#21569E] rounded-full" style={{ width: `${prog.percent}%` }} />
                        </div>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )
        )}

        {/* VIEW 2: Cross-Project Task Ledger */}
        {projectsWorkspaceView === 'tasks' && (
          <Card className="overflow-hidden">
            <div className="p-4 border-b border-slate-200 space-y-3 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {([
                    { id: 'all', label: `全部任务 (${workItems.length})` },
                    { id: 'mine', label: `我负责的 (${myWorkCount})` },
                    { id: 'accept', label: `待验收 (${pendingAcceptCount})` },
                    { id: 'risk', label: `阻塞/超期 (${riskWorkCount})` },
                  ] as const).map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => setTaskScope(sc.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                        taskScope === sc.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
                {hasExternalFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      clearWorkItemFilters();
                      setLocalProjectFilter('all');
                    }}
                    className={btnSecondary}
                  >
                    清除外部筛选条件
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[200px] max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={taskSearch}
                    onChange={(e) => setTaskSearch(e.target.value)}
                    placeholder="按标题、目标或项目搜索任务..."
                    className={`${inputCls} pl-8`}
                  />
                </div>
                <select
                  aria-label="按项目筛选"
                  value={effectiveProjectFilter}
                  onChange={(e) => {
                    if (workItemFilterProjectId) clearWorkItemFilters();
                    setLocalProjectFilter(e.target.value);
                  }}
                  className={`${selectCls} max-w-[220px]`}
                >
                  <option value="all">全部项目</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  <option value="unlinked">未关联项目</option>
                </select>
                <select
                  aria-label="按状态筛选"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className={selectCls}
                >
                  <option value="全部">全部状态</option>
                  {ALL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>

            {filteredTasks.length === 0 ? (
              <div className="p-8">
                <EmptyBox title="无匹配任务" desc="尝试切换筛选范围或清空搜索关键词。" />
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredTasks.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => selectWorkItem(w.id)}
                    className={`w-full text-left px-4 py-3 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                      selectedWorkItemId === w.id ? 'bg-[#EEF4FB]/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <CheckSquare className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="text-sm font-medium text-slate-900 truncate">{w.title}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 pl-5 tabular-nums">
                        <span className="truncate max-w-[220px]">{projectName(w.projectId)}</span>
                        <span aria-hidden="true">·</span>
                        <PriorityText priority={w.priority} />
                        <span aria-hidden="true">·</span>
                        <WorkItemStatusText status={w.status} />
                        {isOverdue(w) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-rose-600 font-medium">已超期</span>
                          </>
                        )}
                        {w.subtasks.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>子任务 {w.subtasks.filter((st) => st.done).length}/{w.subtasks.length}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-slate-500 shrink-0 tabular-nums">
                      <AssigneeDisplay assigneeType={w.assigneeType} assigneeId={w.assigneeId} users={users} agents={agents} />
                      <span className={isOverdue(w) ? 'text-rose-600 font-medium' : ''}>{w.dueDate || '未设截止'}</span>
                      <ChevronRight className="w-4 h-4 text-slate-300" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>
        )}

        {/* VIEW 3: Cross-Project Kanban */}
        {projectsWorkspaceView === 'kanban' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Kanban className="w-4 h-4 text-slate-500" />
                <select value={kanbanProjectId} onChange={(e) => setKanbanProjectId(e.target.value)} className={selectCls}>
                  <option value="all">全部项目任务（{workItems.length}）</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button
                  type="button"
                  onClick={() => setKanbanOnlyMine((v) => !v)}
                  className={kanbanOnlyMine ? btnPrimary : btnSecondary}
                >
                  仅看我负责
                </button>
              </div>
              <span className="text-xs text-slate-500">拖拽改状态，点击卡片在右侧原地查看与推进</span>
            </div>
            {renderKanbanGrid(kanbanItems)}
          </div>
        )}

        {/* VIEW 4: Multi-Project Portfolio Gantt Roadmap */}
        {projectsWorkspaceView === 'timeline' && (
          <PortfolioGanttView
            projects={projects}
            workItems={workItems}
            dependencies={dependencies}
            users={users}
            agents={agents}
            departments={departments}
            organization={organization}
            selectedWorkItemId={selectedWorkItemId}
            canWriteProject={canWriteProject}
            canWriteWorkItem={canWriteWorkItem}
            onSelectProjectGantt={(pid) => {
              selectProject(pid);
              setDetailTab('gantt');
            }}
            onSelectWorkItem={(wid) => selectWorkItem(wid)}
            onRescheduleProject={async (projectId, startDate, endDate) => {
              await updateProject(projectId, { startDate, endDate });
            }}
            onRescheduleWorkItem={async (workItemId, startDate, dueDate, auditDetail) => {
              const patch: Partial<WorkItem> = startDate ? { startDate, dueDate } : { dueDate };
              await updateWorkItem(workItemId, patch, auditDetail);
            }}
          />
        )}
      </div>
      {renderDrawer()}
    </>
  );
}
