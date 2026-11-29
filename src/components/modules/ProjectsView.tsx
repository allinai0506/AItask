import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  FileText,
  GitBranch,
  Kanban,
  List,
  Pencil,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Priority, Project, WorkItemStatus } from '../../types/domain';
import { addDaysStr, getProjectProgress, getTodayStr, isOverdue } from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';

type ProjectViewMode = 'list' | 'kanban' | 'timeline';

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
    selectedProjectId,
    permissions,
    busyAction,
    navigate,
    createProject,
    createProjectWorkItem,
    updateProjectStatus,
    updateProject,
    updateWorkItem,
    addDependency,
    removeDependency,
  } = useAppStore();

  const canWriteProject = permissions.includes('project:write');
  const canWriteWorkItem = permissions.includes('workitem:write');

  const [viewMode, setViewMode] = useState<ProjectViewMode>('list');
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newObj, setNewObj] = useState('');
  const [newDept, setNewDept] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newStartDate, setNewStartDate] = useState('');
  const [newEndDate, setNewEndDate] = useState('');
  const [newPriority, setNewPriority] = useState<string>('');
  const [newStrategicGoalId, setNewStrategicGoalId] = useState<string>('');

  // Project inline edit state
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editObj, setEditObj] = useState('');
  const [editOwner, setEditOwner] = useState('');
  const [editStartDate, setEditStartDate] = useState('');
  const [editEndDate, setEditEndDate] = useState('');
  const [editPriority, setEditPriority] = useState<Priority>('P1');
  const [editStrategicGoalId, setEditStrategicGoalId] = useState('');
  const [editRiskSummary, setEditRiskSummary] = useState('');

  // Project dependency inline add state
  const [showAddDep, setShowAddDep] = useState(false);
  const [depFromId, setDepFromId] = useState('');
  const [depToId, setDepToId] = useState('');
  const [depType, setDepType] = useState<'blocks' | 'relates_to'>('blocks');
  const [depNote, setDepNote] = useState('');

  // Project Subtask creation form (unified strict 7-element validation)
  const [showAddSubtask, setShowAddSubtask] = useState(false);
  const [subTitle, setSubTitle] = useState('');
  const [subObj, setSubObj] = useState('');
  const [subOwnerId, setSubOwnerId] = useState('');
  const [subStartDate, setSubStartDate] = useState('');
  const [subDueDate, setSubDueDate] = useState('');
  const [subPriority, setSubPriority] = useState<string>('');
  const [subCriteria, setSubCriteria] = useState('');

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;

  const openEditProject = (prj: Project) => {
    setEditingProjectId(prj.id);
    setEditName(prj.name);
    setEditObj(prj.objective);
    setEditOwner(prj.ownerId);
    setEditStartDate(prj.startDate);
    setEditEndDate(prj.endDate);
    setEditPriority(prj.priority);
    setEditStrategicGoalId(prj.strategicGoalId || '');
    setEditRiskSummary(prj.riskSummary || '');
  };

  const handleSaveProjectEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !editName.trim() || !editObj.trim() || editStartDate > editEndDate) return;
    const saved = await updateProject(selectedProject.id, {
      name: editName.trim(),
      objective: editObj.trim(),
      ownerId: editOwner,
      startDate: editStartDate,
      endDate: editEndDate,
      priority: editPriority,
      strategicGoalId: editStrategicGoalId,
      riskSummary: editRiskSummary.trim(),
    });
    if (saved) setEditingProjectId(null);
  };

  const handleAddProjectDependency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!depFromId || !depToId || depFromId === depToId) return;
    await addDependency(depFromId, depToId, depType, depNote.trim() || undefined);
    setDepFromId('');
    setDepToId('');
    setDepNote('');
    setShowAddDep(false);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newObj.trim() || !newOwner || !newDept || !newStartDate || !newEndDate || !newPriority) {
      return;
    }
    const p = await createProject({
      name: newName.trim(),
      objective: newObj.trim(),
      ownerId: newOwner,
      departmentId: newDept,
      startDate: newStartDate,
      endDate: newEndDate,
      priority: newPriority as Priority,
      strategicGoalId: newStrategicGoalId || organization.strategicGoals[0]?.id || '',
    });
    if (!p) return;
    setNewName('');
    setNewObj('');
    setNewOwner('');
    setNewDept('');
    setNewStartDate('');
    setNewEndDate('');
    setNewPriority('');
    setNewStrategicGoalId('');
    setShowCreate(false);
    navigate('projects', { projectId: p.id });
  };

  const handleCreateProjectSubtask = async (stageAsPending: boolean) => {
    if (!selectedProject || !subTitle.trim()) return;
    const created = await createProjectWorkItem(selectedProject.id, {
      title: subTitle.trim(),
      objective: subObj.trim(),
      ownerId: subOwnerId,
      assigneeType: 'human',
      assigneeId: subOwnerId,
      startDate: subStartDate,
      dueDate: subDueDate,
      priority: subPriority as Priority,
      acceptanceCriteria: subCriteria.trim(),
      status: stageAsPending ? '待确认' : '待开始',
      allowPendingConfirmation: stageAsPending,
    });
    if (created) {
      setSubTitle('');
      setSubObj('');
      setSubOwnerId('');
      setSubStartDate('');
      setSubDueDate('');
      setSubPriority('');
      setSubCriteria('');
      setShowAddSubtask(false);
    }
  };

  // ==================== PROJECT DETAIL VIEW ====================
  if (selectedProject) {
    const prog = getProjectProgress(selectedProject.id, workItems);
    const prjItems = workItems.filter((w) => w.projectId === selectedProject.id);
    const prjDeps = dependencies.filter(
      (d) => prjItems.some((w) => w.id === d.fromWorkItemId) || prjItems.some((w) => w.id === d.toWorkItemId)
    );
    const prjEvidence = evidence.filter(
      (ev) => ev.relatedProjectId === selectedProject.id || prjItems.some((w) => w.evidenceIds.includes(ev.id))
    );
    const prjExecs = executions.filter((ex) => prjItems.some((w) => w.id === ex.workItemId));
    const owner = users.find((u) => u.id === selectedProject.ownerId);
    const goal = organization.strategicGoals.find((g) => g.id === selectedProject.strategicGoalId);

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('projects', { projectId: null })}
              className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-600 hover:text-slate-900 px-3 py-1.5 border border-slate-200 bg-white rounded-md hover:bg-slate-50 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回项目列表
            </button>
            <span className="tabular-nums text-[13px] text-slate-500">{selectedProject.code}</span>
            <PriorityText priority={selectedProject.priority} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWriteProject && (
              <button
                type="button"
                onClick={() =>
                  editingProjectId === selectedProject.id
                    ? setEditingProjectId(null)
                    : openEditProject(selectedProject)
                }
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md px-3 py-1.5 transition-colors"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>{editingProjectId === selectedProject.id ? '取消编辑' : '编辑项目信息'}</span>
              </button>
            )}
            <label className="text-[13px] text-slate-500">项目状态</label>
            <select
              value={selectedProject.status}
              onChange={(e) => updateProjectStatus(selectedProject.id, e.target.value as Project['status'])}
              className="text-[13px] border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-medium text-slate-800"
            >
              <option value="规划中">规划中</option>
              <option value="进行中">进行中</option>
              <option value="有风险">有风险</option>
              <option value="已完成">已完成</option>
            </select>
          </div>
        </div>

        {/* Inline Project Edit Form */}
        {editingProjectId === selectedProject.id && (
          <form onSubmit={handleSaveProjectEdit} className="bg-white border border-blue-200 rounded-lg p-5 space-y-4 text-[13px]">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <span className="text-base font-semibold text-slate-900">编辑项目详情（{selectedProject.code}）</span>
              <span className="text-[12px] text-slate-500">修改将持久化至 SQLite 并写入审计日志</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">项目名称 *</label>
                <input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">项目负责人 *</label>
                <select
                  value={editOwner}
                  onChange={(e) => setEditOwner(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}（{u.title}）
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">优先级 *</label>
                <select
                  value={editPriority}
                  onChange={(e) => setEditPriority(e.target.value as Priority)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                  <option value="P3">P3</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">开始日期 *</label>
                <input
                  type="date"
                  required
                  value={editStartDate}
                  onChange={(e) => setEditStartDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">结束日期 *</label>
                <input
                  type="date"
                  required
                  value={editEndDate}
                  onChange={(e) => setEditEndDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">对齐企业战略目标</label>
                <select
                  value={editStrategicGoalId}
                  onChange={(e) => setEditStrategicGoalId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="">暂不关联战略目标</option>
                  {organization.strategicGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} ({g.targetMetric})
                    </option>
                  ))}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">项目目标 *</label>
                <textarea
                  rows={2}
                  required
                  value={editObj}
                  onChange={(e) => setEditObj(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">项目风险摘要</label>
                <textarea
                  rows={2}
                  value={editRiskSummary}
                  onChange={(e) => setEditRiskSummary(e.target.value)}
                  placeholder="记录当前关键风险点或缓解进展..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingProjectId(null)}
                className="px-3.5 py-2 text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={
                  busyAction === `project:update:${selectedProject.id}` ||
                  !editName.trim() ||
                  !editObj.trim() ||
                  editStartDate > editEndDate
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{busyAction === `project:update:${selectedProject.id}` ? '保存中...' : '保存项目修改'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Project Summary Header */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">{selectedProject.name}</h1>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{selectedProject.objective}</p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-slate-600 pt-3 border-t border-slate-100">
            <span>负责人：<strong className="text-slate-900">{owner?.name}</strong></span>
            <span>周期：<span className="tabular-nums">{selectedProject.startDate} ~ {selectedProject.endDate}</span></span>
            <span>战略目标：{goal?.title || '未关联'}</span>
            {selectedProject.originDiscoveryId && (
              <span className="text-blue-700 font-medium">
                来源：AI 工作发现 {selectedProject.originDiscoveryId} 自动立项
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="p-3.5 bg-slate-50/90 rounded-md">
              <div className="text-[13px] text-slate-500">任务推进进度</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold tabular-nums text-slate-900">{prog.percent}%</span>
                <span className="text-[13px] text-slate-600 tabular-nums">
                  完成 {prog.completed}/{prog.total} · 阻塞 {prog.blocked}
                </span>
              </div>
              <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden mt-2">
                <div className="h-full bg-blue-700 rounded-full" style={{ width: `${prog.percent}%` }} />
              </div>
            </div>
            <div className="p-3.5 bg-slate-50/90 rounded-md md:col-span-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-amber-800">
                <AlertTriangle className="w-4 h-4" />
                项目风险摘要
              </div>
              <p className="text-[13px] text-slate-600 mt-1 leading-relaxed">{selectedProject.riskSummary}</p>
            </div>
          </div>
        </div>

        {/* Project Tasks */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 tabular-nums">项目下的全部工作事项 ({prjItems.length})</h2>
              <span className="text-[13px] text-slate-500">点击任意任务可进入详情、调度 Agent 或查看验收证据</span>
            </div>
            <button
              type="button"
              onClick={() => setShowAddSubtask(!showAddSubtask)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              新建项目子任务（严格七要素）
            </button>
          </div>

          {showAddSubtask && (
            <div className="p-4 bg-slate-50/90 border-b border-slate-200 space-y-3 text-[13px]">
              <div className="font-semibold text-slate-900">
                在项目 {selectedProject.code} 下新建子任务（禁止自动填充，未齐可暂存为「待确认」）
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-[13px] text-slate-600 mb-1">子任务标题 *</label>
                  <input
                    value={subTitle}
                    onChange={(e) => setSubTitle(e.target.value)}
                    placeholder="填写项目子任务标题..."
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[13px] text-slate-600 mb-1">① 目标 *</label>
                  <input
                    value={subObj}
                    onChange={(e) => setSubObj(e.target.value)}
                    placeholder="填写明确目标（不得含待定/TBD）"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[13px] text-slate-600 mb-1">② 责任人 *</label>
                  <select
                    value={subOwnerId}
                    onChange={(e) => setSubOwnerId(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 请选择真实责任人 --</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}（{u.title}）
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] text-slate-600 mb-1">⑤ 优先级 *</label>
                  <select
                    value={subPriority}
                    onChange={(e) => setSubPriority(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 请选择优先级 --</option>
                    <option value="P0">P0</option>
                    <option value="P1">P1</option>
                    <option value="P2">P2</option>
                    <option value="P3">P3</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] text-slate-600 mb-1">③ 开始时间 *</label>
                  <input
                    type="date"
                    value={subStartDate}
                    onChange={(e) => setSubStartDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[13px] text-slate-600 mb-1">④ 截止时间 *</label>
                  <input
                    type="date"
                    value={subDueDate}
                    onChange={(e) => setSubDueDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[13px] text-slate-600 mb-1">⑥ 交付验收标准 *</label>
                  <input
                    value={subCriteria}
                    onChange={(e) => setSubCriteria(e.target.value)}
                    placeholder="填写可验收的交付标准..."
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAddSubtask(false)}
                  className="px-3 py-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!subTitle.trim()}
                  onClick={() => void handleCreateProjectSubtask(true)}
                  className="px-3 py-1.5 font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50 rounded-md"
                >
                  信息未齐，存为「待确认」
                </button>
                <button
                  type="button"
                  disabled={
                    !subTitle.trim() ||
                    !subObj.trim() ||
                    !subOwnerId ||
                    !subStartDate ||
                    !subDueDate ||
                    !subPriority ||
                    !subCriteria.trim() ||
                    subStartDate > subDueDate
                  }
                  onClick={() => void handleCreateProjectSubtask(false)}
                  className="px-3.5 py-1.5 font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                >
                  核验七要素并创建正式子任务
                </button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[13px] font-medium text-slate-600">
                  <th className="py-2.5 px-4">编号与标题</th>
                  <th className="py-2.5 px-3">来源</th>
                  <th className="py-2.5 px-3">执行者</th>
                  <th className="py-2.5 px-3">状态</th>
                  <th className="py-2.5 px-4 text-right">截止时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {prjItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      该项目下暂无关联工作事项
                    </td>
                  </tr>
                ) : (
                  prjItems.map((wi) => (
                    <tr
                      key={wi.id}
                      onClick={() => navigate('workitems', { workItemId: wi.id })}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="tabular-nums text-slate-500">{wi.id}</span>
                          <PriorityText priority={wi.priority} />
                          <span className="font-medium text-slate-900">{wi.title}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-500 tabular-nums">
                        {wi.sourceSystem} · {wi.sourceExternalId}
                      </td>
                      <td className="py-3 px-3">
                        <AssigneeDisplay
                          assigneeType={wi.assigneeType}
                          assigneeId={wi.assigneeId}
                          users={users}
                          agents={agents}
                        />
                      </td>
                      <td className="py-3 px-3">
                        <WorkItemStatusText status={wi.status} />
                      </td>
                      <td className={`py-3 px-4 text-right tabular-nums ${isOverdue(wi) ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
                        {wi.dueDate}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Bottom 3-column details: Dependencies, Deliverables, Evidence & Executions */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                <GitBranch className="w-4 h-4 text-slate-500" />
                任务依赖关系 ({prjDeps.length})
              </h3>
              {canWriteWorkItem && prjItems.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setShowAddDep(!showAddDep)}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-blue-700 hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{showAddDep ? '收起' : '新增依赖'}</span>
                </button>
              )}
            </div>

            {showAddDep && (
              <form onSubmit={handleAddProjectDependency} className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2 text-[12px]">
                <select
                  required
                  value={depFromId}
                  onChange={(e) => setDepFromId(e.target.value)}
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="">-- 前置/来源任务 --</option>
                  {prjItems.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.id} · {w.title}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={depType}
                    onChange={(e) => setDepType(e.target.value as 'blocks' | 'relates_to')}
                    className="px-2 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="blocks">阻塞 →</option>
                    <option value="relates_to">关联 →</option>
                  </select>
                  <select
                    required
                    value={depToId}
                    onChange={(e) => setDepToId(e.target.value)}
                    className="col-span-2 px-2 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">-- 目标/被阻塞任务 --</option>
                    {prjItems
                      .filter((w) => w.id !== depFromId)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.id} · {w.title}
                        </option>
                      ))}
                  </select>
                </div>
                <input
                  value={depNote}
                  onChange={(e) => setDepNote(e.target.value)}
                  placeholder="依赖说明（可选）"
                  className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowAddDep(false)}
                    className="px-2.5 py-1 text-slate-600 bg-white border border-slate-200 rounded"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!depFromId || !depToId || depFromId === depToId}
                    className="px-2.5 py-1 font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded"
                  >
                    添加依赖
                  </button>
                </div>
              </form>
            )}

            {prjDeps.length === 0 ? (
              <p className="text-[13px] text-slate-500">暂无显式任务依赖</p>
            ) : (
              <div className="divide-y divide-slate-200/70">
                {prjDeps.map((dep) => (
                  <div key={dep.id} className="py-2.5 first:pt-0 last:pb-0 text-[13px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="tabular-nums text-slate-800 font-medium">
                        {dep.fromWorkItemId}{' '}
                        <span className={dep.type === 'blocks' ? 'text-red-600' : 'text-blue-700'}>
                          {dep.type === 'blocks' ? '阻塞 →' : '关联 →'}
                        </span>{' '}
                        {dep.toWorkItemId}
                      </div>
                      {canWriteWorkItem && (
                        <button
                          type="button"
                          onClick={() => void removeDependency(dep.id)}
                          title="移除该依赖关系"
                          className="p-1 text-slate-400 hover:text-red-600 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {dep.note && <div className="text-slate-600">{dep.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <h3 className="text-base font-semibold text-slate-900">项目交付成果与 Agent 执行</h3>
            <div className="space-y-1.5">
              {selectedProject.deliverables.map((del) => (
                <div key={del.id} className="flex items-center justify-between text-[13px] py-1.5 border-b border-slate-100 last:border-0">
                  <span className="text-slate-800 font-medium truncate pr-2">{del.title}</span>
                  <span className={del.status === '已交付' ? 'text-emerald-700 font-medium shrink-0' : del.status === '编写中' ? 'text-blue-700 font-medium shrink-0' : 'text-slate-500 shrink-0'}>
                    {del.status}
                  </span>
                </div>
              ))}
            </div>
            {prjExecs.length > 0 && (
              <div className="pt-2 border-t border-slate-100">
                <div className="text-[13px] font-medium text-slate-500 mb-2">关联 Agent 执行批次</div>
                {prjExecs.map((ex) => (
                  <div key={ex.id} className="text-[13px] flex items-center justify-between py-1 tabular-nums">
                    <span className="text-slate-600">{ex.id} ({ex.workItemId})</span>
                    <span className="text-blue-700 font-medium">{ex.status} · {ex.progressPercent}%</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
              <FileText className="w-4 h-4 text-slate-500" />
              关联证据与文件 ({prjEvidence.length})
            </h3>
            {prjEvidence.length === 0 ? (
              <p className="text-[13px] text-slate-500">暂无归档证据</p>
            ) : (
              <div className="space-y-2.5">
                {prjEvidence.map((ev) => (
                  <div key={ev.id} className="text-[13px] border-b border-slate-100 pb-2.5 last:border-0">
                    <div className="font-medium text-slate-800">{ev.title}</div>
                    <div className="text-slate-600 mt-0.5">{ev.summary}</div>
                    <div className="tabular-nums text-[13px] text-slate-500 mt-1">
                      {ev.type} · {ev.sourceSystem} ({ev.sourceExternalId}) · {ev.createdAt}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  // ==================== PROJECT LIST / KANBAN / TIMELINE ====================
  const kanbanStatuses: WorkItemStatus[] = ['待开始', '进行中', '阻塞', '待验收', '已完成'];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">企业项目管理</h1>
          <p className="text-[13px] text-slate-500 mt-1 tabular-nums">
            共 {projects.length} 个项目 · 聚合关联任务进度、依赖阻塞与战略目标对齐
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
            {(
              [
                { id: 'list', label: '列表', icon: List },
                { id: 'kanban', label: '任务看板', icon: Kanban },
                { id: 'timeline', label: '时间线', icon: Calendar },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setViewMode(m.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium rounded-md whitespace-nowrap transition-colors ${
                    viewMode === m.id ? 'bg-blue-700 text-white' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowCreate(!showCreate)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            新建项目
          </button>
        </div>
      </div>

      {showCreate && (
        <form onSubmit={handleCreateProject} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="text-base font-semibold text-slate-900">新建企业项目（必须明确填写负责人与起止周期，禁止静默填充）</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">项目名称 *</label>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：华南区大客户交付自动化改造专项"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">归属部门 *</label>
                <select required value={newDept} onChange={(e) => setNewDept(e.target.value)} className="w-full px-2 py-2 text-[13px] border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">负责人 *</label>
                <select required value={newOwner} onChange={(e) => setNewOwner(e.target.value)} className="w-full px-2 py-2 text-[13px] border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">优先级 *</label>
                <select required value={newPriority} onChange={(e) => setNewPriority(e.target.value)} className="w-full px-2 py-2 text-[13px] border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                  <option value="P3">P3</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">开始日期 *</label>
              <input
                required
                type="date"
                value={newStartDate}
                onChange={(e) => setNewStartDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">结束日期 *</label>
              <input
                required
                type="date"
                value={newEndDate}
                onChange={(e) => setNewEndDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-[13px] font-medium text-slate-700 mb-1">项目目标 *</label>
              <input
                required
                value={newObj}
                onChange={(e) => setNewObj(e.target.value)}
                placeholder="简述可衡量的项目交付目标..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">对齐企业战略目标</label>
              <select
                value={newStrategicGoalId || organization.strategicGoals[0]?.id || ''}
                onChange={(e) => setNewStrategicGoalId(e.target.value)}
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-md bg-white"
              >
                {organization.strategicGoals.length === 0 ? (
                  <option value="">暂未配置战略目标</option>
                ) : (
                  organization.strategicGoals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} ({g.targetMetric})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreate(false)} className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-md">
              取消
            </button>
            <button
              type="submit"
              disabled={!newName.trim() || !newObj.trim() || !newOwner || !newDept || !newStartDate || !newEndDate || !newPriority || newStartDate > newEndDate}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
            >
              保存并立项
            </button>
          </div>
        </form>
      )}

      {/* LIST VIEW */}
      {viewMode === 'list' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[13px] font-medium text-slate-600">
                  <th className="py-3 px-4">项目名称与目标</th>
                  <th className="py-3 px-3">牵头部门 / 负责人</th>
                  <th className="py-3 px-3">优先级与状态</th>
                  <th className="py-3 px-3">关联任务进度</th>
                  <th className="py-3 px-4 text-right">起止周期</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {projects.map((p) => {
                  const prog = getProjectProgress(p.id, workItems);
                  const owner = users.find((u) => u.id === p.ownerId);
                  const dept = departments.find((d) => d.id === p.departmentId);
                  return (
                    <tr
                      key={p.id}
                      onClick={() => navigate('projects', { projectId: p.id })}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-3.5 px-4 max-w-md">
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className="tabular-nums text-slate-500">{p.code}</span>
                          <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                        </div>
                        <div className="text-slate-600 line-clamp-1">{p.objective}</div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{owner?.name}</div>
                        <div className="text-slate-500 tabular-nums">{dept?.name} · {p.memberIds.length} 人</div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <PriorityText priority={p.priority} />
                          <span className="text-slate-300">·</span>
                          <span className={p.status === '有风险' ? 'text-amber-700 font-medium' : p.status === '已完成' ? 'text-emerald-700 font-medium' : 'text-blue-700 font-medium'}>
                            {p.status}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 w-48">
                        <div className="flex justify-between tabular-nums mb-1">
                          <span className="text-slate-600">{prog.completed}/{prog.total} 完成</span>
                          <span className="font-medium text-slate-900">{prog.percent}%</span>
                        </div>
                        <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className={`h-full rounded-full ${p.status === '有风险' ? 'bg-amber-500' : 'bg-blue-700'}`} style={{ width: `${prog.percent}%` }} />
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right tabular-nums text-slate-600 whitespace-nowrap">
                        {p.startDate} ~ {p.endDate}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* KANBAN VIEW */}
      {viewMode === 'kanban' && (
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4 items-start">
          {kanbanStatuses.map((status) => {
            const colItems = workItems.filter((w) => w.projectId && w.status === status);
            return (
              <div key={status} className="bg-slate-100/80 border border-slate-200 rounded-lg p-3 space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <WorkItemStatusText status={status} />
                  <span className="tabular-nums text-[13px] text-slate-600 font-medium">{colItems.length}</span>
                </div>
                <div className="space-y-2">
                  {colItems.map((wi) => {
                    const prj = projects.find((p) => p.id === wi.projectId);
                    return (
                      <div
                        key={wi.id}
                        className="bg-white border border-slate-200 rounded-md p-3 space-y-2 hover:border-slate-300 transition-colors"
                      >
                        <div className="flex items-center justify-between text-[13px] text-slate-500 tabular-nums">
                          <span>{wi.id} · {prj?.code}</span>
                          <PriorityText priority={wi.priority} />
                        </div>
                        <div
                          onClick={() => navigate('workitems', { workItemId: wi.id })}
                          className="text-[13px] font-medium text-slate-900 hover:text-blue-700 cursor-pointer leading-snug"
                        >
                          {wi.title}
                        </div>
                        <div className="flex items-center justify-between pt-1.5 border-t border-slate-100 gap-1">
                          <AssigneeDisplay
                            assigneeType={wi.assigneeType}
                            assigneeId={wi.assigneeId}
                            users={users}
                            agents={agents}
                          />
                          <select
                            aria-label="变更任务状态"
                            value={wi.status}
                            onChange={(e) =>
                              updateWorkItem(wi.id, { status: e.target.value as WorkItemStatus }, `看板变更 ${wi.id} 状态为「${e.target.value}」`)
                            }
                            className="text-[13px] border border-slate-200 rounded px-1.5 py-0.5 text-slate-700 bg-white"
                          >
                            {kanbanStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TIMELINE VIEW */}
      {viewMode === 'timeline' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between text-[13px] text-slate-600 border-b border-slate-200 pb-3">
            <span className="text-base font-semibold text-slate-900">企业项目排期时间轴</span>
            <span className="tabular-nums">当前服务端基准日：{getTodayStr()}</span>
          </div>
          <div className="space-y-4">
            {projects.map((p) => {
              const prog = getProjectProgress(p.id, workItems);
              const baseAnchor = new Date(`${addDaysStr(-45)}T00:00:00Z`).getTime();
              const startDay = Math.max(0, Math.min(80, Math.round((new Date(p.startDate).getTime() - baseAnchor) / 86400000)));
              const endDay = Math.max(startDay + 10, Math.min(92, Math.round((new Date(p.endDate).getTime() - baseAnchor) / 86400000)));
              const leftPct = (startDay / 92) * 100;
              const widthPct = ((endDay - startDay) / 92) * 100;
              return (
                <div
                  key={p.id}
                  onClick={() => navigate('projects', { projectId: p.id })}
                  className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center hover:bg-slate-50 p-2 rounded cursor-pointer"
                >
                  <div className="lg:col-span-4 min-w-0">
                    <div className="text-sm font-semibold text-slate-900 truncate">
                      <span className="tabular-nums text-slate-500 mr-1.5">{p.code}</span>
                      {p.name}
                    </div>
                    <div className="text-[13px] text-slate-500 tabular-nums mt-0.5">
                      {p.startDate} → {p.endDate} · 完成 {prog.percent}%
                    </div>
                  </div>
                  <div className="lg:col-span-8 relative h-8 bg-slate-100 rounded overflow-hidden">
                    <div className="absolute top-0 bottom-0 left-[49%] w-px bg-red-500 z-10" title={`今日 ${getTodayStr()}`} />
                    <div
                      className={`absolute top-1 bottom-1 rounded px-2 flex items-center text-[13px] tabular-nums text-white font-medium ${
                        p.status === '有风险' ? 'bg-amber-600' : 'bg-blue-700'
                      }`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    >
                      <span className="truncate">{prog.completed}/{prog.total} 任务</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
