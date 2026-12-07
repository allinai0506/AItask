import { ArrowLeft, Calendar, Flag, GitBranch, Kanban, List, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { Priority, Project, WorkItemStatus } from '../../types/domain';
import { getProjectProgress, getTodayStr, isOverdue } from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, SectionHeader, selectCls, TabStrip } from '../shared/ui';

type ProjectViewMode = 'list' | 'kanban' | 'timeline';
const KANBAN_COLS: WorkItemStatus[] = ['待确认', '待开始', '进行中', '待验收', '阻塞', '已完成'];

export function ProjectsView() {
  const {
    projects, workItems, users, agents, departments, dependencies, evidence, executions, organization,
    selectedProjectId, permissions, busyAction, navigate, createProject, createProjectWorkItem,
    updateProjectStatus, updateProject, updateWorkItem, addDependency, removeDependency,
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
      selectedProjectId: s.selectedProjectId,
      permissions: s.permissions,
      busyAction: s.busyAction,
      navigate: s.navigate,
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

  const [viewMode, setViewMode] = useState<ProjectViewMode>('list');
  const [kanbanProjectId, setKanbanProjectId] = useState('all');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<WorkItemStatus | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', obj: '', dept: '', owner: '', start: '', end: '', priority: '', goalId: '' });
  const [editing, setEditing] = useState<Project | null>(null);
  const [editForm, setEditForm] = useState({ name: '', obj: '', owner: '', start: '', end: '', priority: 'P1' as Priority, goalId: '', risk: '' });
  const [showDep, setShowDep] = useState(false);
  const [depForm, setDepForm] = useState({ from: '', to: '', type: 'blocks' as 'blocks' | 'relates_to', note: '' });
  const [showSub, setShowSub] = useState(false);
  const [sub, setSub] = useState({ title: '', obj: '', owner: '', start: '', due: '', priority: '', criteria: '' });

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;
  const userName = (id: string) => users.find((u) => u.id === id)?.name || id || '未指定';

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
    navigate('projects', { projectId: p.id });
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

  if (selectedProject) {
    const prog = getProjectProgress(selectedProject.id, workItems);
    const prjItems = workItems.filter((w) => w.projectId === selectedProject.id);
    const prjDeps = dependencies.filter((d) => prjItems.some((w) => w.id === d.fromWorkItemId || w.id === d.toWorkItemId));
    const prjEvidence = evidence.filter((ev) => ev.relatedProjectId === selectedProject.id || prjItems.some((w) => w.evidenceIds.includes(ev.id)));
    const prjExecs = executions.filter((ex) => prjItems.some((w) => w.id === ex.workItemId));

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => navigate('projects')} className={btnSecondary}>
            <ArrowLeft className="w-4 h-4" /> 返回项目列表
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {canWriteProject && (
              <>
                <select value={selectedProject.status} onChange={(e) => void updateProjectStatus(selectedProject.id, e.target.value as Project['status'])} className={selectCls}>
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
                <Plus className="w-4 h-4" /> 新建子任务
              </button>
            )}
          </div>
        </div>

        <Card className="p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>{selectedProject.id}</span>
                <span>·</span>
                <PriorityText priority={selectedProject.priority} />
                <span>·</span>
                <span>{selectedProject.status}</span>
              </div>
              <h2 className="text-xl font-semibold text-slate-900 mt-1">{selectedProject.name}</h2>
              <p className="text-[13px] text-slate-600 mt-1">{selectedProject.objective}</p>
            </div>
            <div className="text-right text-xs text-slate-500 tabular-nums">
              <div>负责人：{userName(selectedProject.ownerId)}</div>
              <div>周期：{selectedProject.startDate} ~ {selectedProject.endDate}</div>
              <div className="text-base font-bold text-blue-700 mt-1">{prog.percent}% 完成（{prog.completed}/{prog.total}）</div>
            </div>
          </div>
          {selectedProject.riskSummary && (
            <div className="text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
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
            <div className="text-sm font-semibold text-slate-900">新建项目子任务（严格七要素校验）</div>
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

        <Card className="overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900">子任务清单（{prjItems.length}）</span>
            <span className="text-xs text-slate-500">证据 {prjEvidence.length} 条 · 智能体执行 {prjExecs.length} 次</span>
          </div>
          {prjItems.length === 0 ? (
            <div className="p-4"><EmptyBox title="暂无子任务" desc="可点击上方「新建子任务」分解项目目标。" /></div>
          ) : (
            <div className="divide-y divide-slate-100">
              {prjItems.map((w) => (
                <div key={w.id} onClick={() => navigate('workitems', { workItemId: w.id })} className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <PriorityText priority={w.priority} />
                      <WorkItemStatusText status={w.status} />
                      {isOverdue(w) && <span className="text-rose-600 font-medium">已超期</span>}
                    </div>
                    <div className="text-sm font-medium text-slate-900 truncate mt-0.5">{w.title}</div>
                  </div>
                  <div className="flex items-center gap-4 text-xs text-slate-500 shrink-0">
                    <AssigneeDisplay assigneeType={w.assigneeType} assigneeId={w.assigneeId} users={users} agents={agents} />
                    <span className="tabular-nums">{w.dueDate || '未设截止'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900 flex items-center gap-1.5"><GitBranch className="w-4 h-4 text-blue-600" /> 任务依赖关系（{prjDeps.length}）</span>
            {canWriteWorkItem && <button type="button" onClick={() => setShowDep((v) => !v)} className={btnSecondary}><Plus className="w-3.5 h-3.5" /> 添加依赖</button>}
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
          <div className="space-y-2">
            {prjDeps.map((d) => (
              <div key={d.id} className="flex items-center justify-between text-[13px] px-3 py-2 bg-slate-50 rounded-md">
                <span>
                  {workItems.find((w) => w.id === d.fromWorkItemId)?.title || d.fromWorkItemId}
                  <strong className="mx-2 text-blue-700">{d.type === 'blocks' ? '阻塞 →' : '关联 →'}</strong>
                  {workItems.find((w) => w.id === d.toWorkItemId)?.title || d.toWorkItemId}
                  {d.note && <span className="text-slate-500 ml-2">({d.note})</span>}
                </span>
                {canWriteWorkItem && (
                  <button type="button" onClick={() => void removeDependency(d.id)} className={btnDanger}><Trash2 className="w-3.5 h-3.5" /></button>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  const today = getTodayStr();
  const riskCount = projects.filter((p) => p.status === '有风险').length;
  const activeCount = projects.filter((p) => p.status === '进行中').length;
  const kanbanItems = workItems.filter((w) => kanbanProjectId === 'all' || w.projectId === kanbanProjectId);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="项目与里程碑管理"
        subtitle="按项目聚合任务进度、依赖关系与跨部门执行交付"
        icon={<Flag className="w-5 h-5 text-blue-700" />}
        actions={
          <>
            <TabStrip
              tabs={[
                { id: 'list' as const, label: '列表' },
                { id: 'kanban' as const, label: '看板' },
                { id: 'timeline' as const, label: '排期' },
              ]}
              active={viewMode}
              onChange={setViewMode}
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
          { label: '项目总数', value: projects.length },
          { label: '进行中', value: activeCount, tone: 'text-blue-700' },
          { label: '风险预警', value: riskCount, tone: riskCount > 0 ? 'text-rose-600' : 'text-slate-900' },
          { label: '纳管任务', value: workItems.length, sub: `今日 ${today}` },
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

      {viewMode === 'list' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((p) => {
            const prog = getProjectProgress(p.id, workItems);
            return (
              <Card key={p.id} className="p-4 hover:border-blue-300 transition-colors cursor-pointer">
                <div onClick={() => navigate('projects', { projectId: p.id })} className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <PriorityText priority={p.priority} />
                      <span className={p.status === '有风险' ? 'text-rose-600 font-medium' : 'text-slate-600'}>{p.status}</span>
                    </div>
                    <span className="text-slate-400 tabular-nums">{p.startDate} ~ {p.endDate}</span>
                  </div>
                  <div className="text-base font-semibold text-slate-900">{p.name}</div>
                  <p className="text-[13px] text-slate-600 line-clamp-2">{p.objective}</p>
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-slate-500 tabular-nums">
                      <span>负责人：{userName(p.ownerId)}</span>
                      <span>{prog.completed}/{prog.total} ({prog.percent}%)</span>
                    </div>
                    <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-blue-600 rounded-full" style={{ width: `${prog.percent}%` }} />
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {viewMode === 'kanban' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <Kanban className="w-4 h-4 text-slate-500" />
            <select value={kanbanProjectId} onChange={(e) => setKanbanProjectId(e.target.value)} className={selectCls}>
              <option value="all">全部项目任务（{workItems.length}）</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {KANBAN_COLS.map((col) => {
              const items = kanbanItems.filter((w) => w.status === col);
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
                  className={`rounded-lg border p-2.5 space-y-2 min-h-[260px] ${dragOverCol === col ? 'bg-blue-50 border-blue-400' : 'bg-slate-50/70 border-slate-200'}`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700 px-1">
                    <span>{col}</span>
                    <span className="tabular-nums text-slate-400">{items.length}</span>
                  </div>
                  {items.map((w) => (
                    <div
                      key={w.id}
                      draggable={canWriteWorkItem}
                      onDragStart={() => setDraggingId(w.id)}
                      onClick={() => navigate('workitems', { workItemId: w.id })}
                      className="bg-white border border-slate-200 rounded-md p-2.5 space-y-1 cursor-pointer hover:border-blue-300"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <PriorityText priority={w.priority} />
                        <span className="text-slate-400 tabular-nums">{w.dueDate || '未设'}</span>
                      </div>
                      <div className="text-[13px] font-medium text-slate-900 line-clamp-2">{w.title}</div>
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {viewMode === 'timeline' && (
        <Card className="divide-y divide-slate-100">
          <div className="px-4 py-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Calendar className="w-4 h-4 text-blue-600" /> 项目排期与关键里程碑
          </div>
          {projects.map((p) => {
            const prog = getProjectProgress(p.id, workItems);
            return (
              <div key={p.id} onClick={() => navigate('projects', { projectId: p.id })} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900">{p.name}</div>
                  <div className="text-xs text-slate-500">{userName(p.ownerId)} · {p.startDate} ~ {p.endDate}</div>
                </div>
                <div className="flex items-center gap-3 w-56">
                  <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-blue-600 rounded-full" style={{ width: `${prog.percent}%` }} />
                  </div>
                  <span className="text-xs font-medium text-slate-700 tabular-nums w-10 text-right">{prog.percent}%</span>
                </div>
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
