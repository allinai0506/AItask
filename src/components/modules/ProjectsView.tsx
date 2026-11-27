import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  FileText,
  GitBranch,
  Kanban,
  List,
  Plus,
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
    navigate,
    createProject,
    createProjectWorkItem,
    updateProjectStatus,
    updateWorkItem,
  } = useAppStore();

  const [viewMode, setViewMode] = useState<ProjectViewMode>('list');
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newObj, setNewObj] = useState('');
  const [newDept, setNewDept] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [newStartDate, setNewStartDate] = useState('');
  const [newEndDate, setNewEndDate] = useState('');
  const [newPriority, setNewPriority] = useState<string>('');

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
      strategicGoalId: organization.strategicGoals[0].id,
    });
    if (!p) return;
    setNewName('');
    setNewObj('');
    setNewOwner('');
    setNewDept('');
    setNewStartDate('');
    setNewEndDate('');
    setNewPriority('');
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
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1.5 border border-slate-200 bg-white rounded-md"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回项目列表
            </button>
            <span className="font-mono text-xs text-slate-500">{selectedProject.code}</span>
            <PriorityText priority={selectedProject.priority} />
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs text-slate-500">项目状态</label>
            <select
              value={selectedProject.status}
              onChange={(e) => updateProjectStatus(selectedProject.id, e.target.value as Project['status'])}
              className="text-xs border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-medium text-slate-800"
            >
              <option value="规划中">规划中</option>
              <option value="进行中">进行中</option>
              <option value="有风险">有风险</option>
              <option value="已完成">已完成</option>
            </select>
          </div>
        </div>

        {/* Project Summary Header */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">{selectedProject.name}</h1>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{selectedProject.objective}</p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600 pt-3 border-t border-slate-100">
            <span>负责人：<strong className="text-slate-900">{owner?.name}</strong></span>
            <span>周期：<span className="font-mono">{selectedProject.startDate} ~ {selectedProject.endDate}</span></span>
            <span>战略目标：{goal?.title || '未关联'}</span>
            {selectedProject.originDiscoveryId && (
              <span className="text-indigo-700 font-medium">
                来源：AI 工作发现 {selectedProject.originDiscoveryId} 自动立项
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="p-3 bg-slate-50 rounded-md border border-slate-200/70">
              <div className="text-xs text-slate-500">任务推进进度</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900">{prog.percent}%</span>
                <span className="text-xs text-slate-500 font-mono">
                  完成 {prog.completed}/{prog.total} · 阻塞 {prog.blocked}
                </span>
              </div>
              <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden mt-2">
                <div className="h-full bg-blue-600 rounded-full" style={{ width: `${prog.percent}%` }} />
              </div>
            </div>
            <div className="p-3 bg-slate-50 rounded-md border border-slate-200/70 md:col-span-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-amber-800">
                <AlertTriangle className="w-3.5 h-3.5" />
                项目风险摘要
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">{selectedProject.riskSummary}</p>
            </div>
          </div>
        </div>

        {/* Project Tasks */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">项目下的全部工作事项 ({prjItems.length})</h2>
              <span className="text-xs text-slate-500">点击任意任务可进入详情、调度 Agent 或查看验收证据</span>
            </div>
            <button
              type="button"
              onClick={() => setShowAddSubtask(!showAddSubtask)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              新建项目子任务（严格七要素）
            </button>
          </div>

          {showAddSubtask && (
            <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-3 text-xs">
              <div className="font-semibold text-slate-900">
                在项目 {selectedProject.code} 下新建子任务（禁止自动填充，未齐可暂存为「待确认」）
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-slate-600 mb-1">子任务标题 *</label>
                  <input
                    value={subTitle}
                    onChange={(e) => setSubTitle(e.target.value)}
                    placeholder="填写项目子任务标题..."
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-slate-600 mb-1">① 目标 *</label>
                  <input
                    value={subObj}
                    onChange={(e) => setSubObj(e.target.value)}
                    placeholder="填写明确目标（不得含待定/TBD）"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">② 责任人 *</label>
                  <select
                    value={subOwnerId}
                    onChange={(e) => setSubOwnerId(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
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
                  <label className="block text-[11px] text-slate-600 mb-1">⑤ 优先级 *</label>
                  <select
                    value={subPriority}
                    onChange={(e) => setSubPriority(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">-- 请选择优先级 --</option>
                    <option value="P0">P0</option>
                    <option value="P1">P1</option>
                    <option value="P2">P2</option>
                    <option value="P3">P3</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">③ 开始时间 *</label>
                  <input
                    type="date"
                    value={subStartDate}
                    onChange={(e) => setSubStartDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">④ 截止时间 *</label>
                  <input
                    type="date"
                    value={subDueDate}
                    onChange={(e) => setSubDueDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-slate-600 mb-1">⑥ 交付验收标准 *</label>
                  <input
                    value={subCriteria}
                    onChange={(e) => setSubCriteria(e.target.value)}
                    placeholder="填写可验收的交付标准..."
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAddSubtask(false)}
                  className="px-3 py-1.5 text-slate-600 bg-white border border-slate-200 rounded"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!subTitle.trim()}
                  onClick={() => void handleCreateProjectSubtask(true)}
                  className="px-3 py-1.5 font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50 rounded"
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
                  className="px-3.5 py-1.5 font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded"
                >
                  核验七要素并创建正式子任务
                </button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">编号与标题</th>
                  <th className="py-2.5 px-3">来源</th>
                  <th className="py-2.5 px-3">执行者</th>
                  <th className="py-2.5 px-3">状态</th>
                  <th className="py-2.5 px-4 text-right">截止时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {prjItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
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
                          <span className="font-mono text-slate-500">{wi.id}</span>
                          <PriorityText priority={wi.priority} />
                          <span className="font-medium text-slate-900">{wi.title}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-slate-500 font-mono">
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
                      <td className={`py-3 px-4 text-right font-mono tabular-nums ${isOverdue(wi) ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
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
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <GitBranch className="w-4 h-4 text-slate-400" />
              任务依赖关系 ({prjDeps.length})
            </h3>
            {prjDeps.length === 0 ? (
              <p className="text-xs text-slate-400">暂无显式任务依赖</p>
            ) : (
              <div className="space-y-2.5">
                {prjDeps.map((dep) => (
                  <div key={dep.id} className="p-2.5 bg-slate-50 rounded border border-slate-200/70 text-xs space-y-1">
                    <div className="font-mono text-slate-800 font-medium">
                      {dep.fromWorkItemId}{' '}
                      <span className={dep.type === 'blocks' ? 'text-red-600' : 'text-blue-600'}>
                        {dep.type === 'blocks' ? '阻塞 →' : '关联 →'}
                      </span>{' '}
                      {dep.toWorkItemId}
                    </div>
                    {dep.note && <div className="text-slate-500">{dep.note}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">项目交付成果与 Agent 执行</h3>
            <div className="space-y-2">
              {selectedProject.deliverables.map((del) => (
                <div key={del.id} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-0">
                  <span className="text-slate-800 font-medium truncate pr-2">{del.title}</span>
                  <span className={del.status === '已交付' ? 'text-emerald-700 shrink-0' : del.status === '编写中' ? 'text-blue-700 shrink-0' : 'text-slate-400 shrink-0'}>
                    {del.status}
                  </span>
                </div>
              ))}
            </div>
            {prjExecs.length > 0 && (
              <div className="pt-2 border-t border-slate-100">
                <div className="text-[11px] font-medium text-slate-400 mb-2">关联 Agent 执行批次</div>
                {prjExecs.map((ex) => (
                  <div key={ex.id} className="text-xs flex items-center justify-between py-1">
                    <span className="font-mono text-slate-600">{ex.id} ({ex.workItemId})</span>
                    <span className="text-indigo-700 font-mono">{ex.status} · {ex.progressPercent}%</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-slate-400" />
              关联证据与文件 ({prjEvidence.length})
            </h3>
            {prjEvidence.length === 0 ? (
              <p className="text-xs text-slate-400">暂无归档证据</p>
            ) : (
              <div className="space-y-2.5">
                {prjEvidence.map((ev) => (
                  <div key={ev.id} className="text-xs border-b border-slate-100 pb-2 last:border-0">
                    <div className="font-medium text-slate-800">{ev.title}</div>
                    <div className="text-slate-500 mt-0.5">{ev.summary}</div>
                    <div className="font-mono text-[11px] text-slate-400 mt-1">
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
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">企业项目管理</h1>
          <p className="text-xs text-slate-500 mt-1">
            共 {projects.length} 个项目 · 聚合关联任务进度、依赖阻塞与战略目标对齐
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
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
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    viewMode === m.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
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
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            新建项目
          </button>
        </div>
      </div>

      {showCreate && (
        <form onSubmit={handleCreateProject} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="text-sm font-semibold text-slate-900">新建企业项目（必须明确填写负责人与起止周期，禁止静默填充）</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">项目名称 *</label>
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
                <label className="block text-xs font-medium text-slate-700 mb-1">归属部门 *</label>
                <select required value={newDept} onChange={(e) => setNewDept(e.target.value)} className="w-full px-2 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">负责人 *</label>
                <select required value={newOwner} onChange={(e) => setNewOwner(e.target.value)} className="w-full px-2 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">优先级 *</label>
                <select required value={newPriority} onChange={(e) => setNewPriority(e.target.value)} className="w-full px-2 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">-- 请选择 --</option>
                  <option value="P0">P0</option>
                  <option value="P1">P1</option>
                  <option value="P2">P2</option>
                  <option value="P3">P3</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">开始日期 *</label>
              <input
                required
                type="date"
                value={newStartDate}
                onChange={(e) => setNewStartDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">结束日期 *</label>
              <input
                required
                type="date"
                value={newEndDate}
                onChange={(e) => setNewEndDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">项目目标 *</label>
            <input
              required
              value={newObj}
              onChange={(e) => setNewObj(e.target.value)}
              placeholder="简述可衡量的项目交付目标..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-md">
              取消
            </button>
            <button
              type="submit"
              disabled={!newName.trim() || !newObj.trim() || !newOwner || !newDept || !newStartDate || !newEndDate || !newPriority || newStartDate > newEndDate}
              className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md"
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
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-3 px-4">项目名称与目标</th>
                  <th className="py-3 px-3">牵头部门 / 负责人</th>
                  <th className="py-3 px-3">优先级与状态</th>
                  <th className="py-3 px-3">关联任务进度</th>
                  <th className="py-3 px-4 text-right">起止周期</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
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
                          <span className="font-mono text-slate-500">{p.code}</span>
                          <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                        </div>
                        <div className="text-slate-500 line-clamp-1">{p.objective}</div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{owner?.name}</div>
                        <div className="text-slate-400">{dept?.name} · {p.memberIds.length} 人</div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <PriorityText priority={p.priority} />
                          <span className="text-slate-300">·</span>
                          <span className={p.status === '有风险' ? 'text-amber-700 font-medium' : p.status === '已完成' ? 'text-emerald-700' : 'text-blue-700'}>
                            {p.status}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 w-48">
                        <div className="flex justify-between font-mono tabular-nums mb-1">
                          <span className="text-slate-600">{prog.completed}/{prog.total} 完成</span>
                          <span className="font-medium text-slate-900">{prog.percent}%</span>
                        </div>
                        <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className={`h-full rounded-full ${p.status === '有风险' ? 'bg-amber-500' : 'bg-blue-600'}`} style={{ width: `${prog.percent}%` }} />
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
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
                  <span className="font-mono text-xs text-slate-500">{colItems.length}</span>
                </div>
                <div className="space-y-2">
                  {colItems.map((wi) => {
                    const prj = projects.find((p) => p.id === wi.projectId);
                    return (
                      <div
                        key={wi.id}
                        className="bg-white border border-slate-200 rounded-md p-3 space-y-2 hover:border-slate-300 transition-colors"
                      >
                        <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
                          <span>{wi.id} · {prj?.code}</span>
                          <PriorityText priority={wi.priority} />
                        </div>
                        <div
                          onClick={() => navigate('workitems', { workItemId: wi.id })}
                          className="text-xs font-medium text-slate-900 hover:text-blue-700 cursor-pointer leading-snug"
                        >
                          {wi.title}
                        </div>
                        <div className="flex items-center justify-between pt-1.5 border-t border-slate-100">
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
                            className="text-[11px] border border-slate-200 rounded px-1 py-0.5 text-slate-600 bg-white"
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
          <div className="flex items-center justify-between text-xs text-slate-500 border-b border-slate-200 pb-3">
            <span className="font-semibold text-slate-900">企业项目排期时间轴</span>
            <span className="font-mono">当前服务端基准日：{getTodayStr()}</span>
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
                    <div className="text-xs font-semibold text-slate-900 truncate">
                      <span className="font-mono text-slate-400 mr-1.5">{p.code}</span>
                      {p.name}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                      {p.startDate} → {p.endDate} · 完成 {prog.percent}%
                    </div>
                  </div>
                  <div className="lg:col-span-8 relative h-7 bg-slate-100 rounded overflow-hidden">
                    <div className="absolute top-0 bottom-0 left-[49%] w-px bg-red-400 z-10" title={`今日 ${getTodayStr()}`} />
                    <div
                      className={`absolute top-1 bottom-1 rounded px-2 flex items-center text-[11px] font-mono text-white ${
                        p.status === '有风险' ? 'bg-amber-600' : 'bg-blue-600'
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
