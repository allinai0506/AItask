import { Bot, CheckCircle2, CheckSquare, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { Priority, WorkItem, WorkItemStatus } from '../../types/domain';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';
import { TaskDagGraph } from '../shared/TaskDagGraph';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, inputCls, SectionHeader, selectCls } from '../shared/ui';

const STATUSES: WorkItemStatus[] = ['待确认', '待开始', '进行中', '阻塞', '待验收', '已完成', '已取消'];

export function WorkItemsView() {
  const {
    workItems,
    projects,
    users,
    executions,
    evidence,
    selectedWorkItemId,
    workItemFilterProjectId,
    permissions,
    clearWorkItemFilters,
    updateWorkItem,
    deleteWorkItem,
    toggleSubtask,
    addSubtask,
    addWorkItemComment,
    acceptWorkItem,
    runAiAcceptanceReview,
    startAgentExecution,
    generateDynamicPlanForWorkItem,
    busyAction,
  } = useAppStore(
    useShallow((s) => ({
      workItems: s.workItems,
      projects: s.projects,
      users: s.users,
      executions: s.executions,
      evidence: s.evidence,
      selectedWorkItemId: s.selectedWorkItemId,
      workItemFilterProjectId: s.workItemFilterProjectId,
      permissions: s.permissions,
      clearWorkItemFilters: s.clearWorkItemFilters,
      updateWorkItem: s.updateWorkItem,
      deleteWorkItem: s.deleteWorkItem,
      toggleSubtask: s.toggleSubtask,
      addSubtask: s.addSubtask,
      addWorkItemComment: s.addWorkItemComment,
      acceptWorkItem: s.acceptWorkItem,
      runAiAcceptanceReview: s.runAiAcceptanceReview,
      startAgentExecution: s.startAgentExecution,
      generateDynamicPlanForWorkItem: s.generateDynamicPlanForWorkItem,
      busyAction: s.busyAction,
    }))
  );

  const [statusFilter, setStatusFilter] = useState<string>('全部');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(selectedWorkItemId || workItems[0]?.id || '');
  const [commentText, setCommentText] = useState('');
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [acceptNote, setAcceptNote] = useState('');

  useEffect(() => {
    if (selectedWorkItemId) setSelectedId(selectedWorkItemId);
  }, [selectedWorkItemId]);

  const userName = (id?: string | null) => users.find((u) => u.id === id)?.name || '待指定';
  const filtered = workItems.filter((w) => {
    if (workItemFilterProjectId && w.projectId !== workItemFilterProjectId) return false;
    if (statusFilter !== '全部' && w.status !== statusFilter) return false;
    if (search.trim() && !`${w.title} ${w.objective}`.toLowerCase().includes(search.trim().toLowerCase())) return false;
    return true;
  });
  const active: WorkItem | undefined = filtered.find((w) => w.id === selectedId) || filtered[0];
  const activeExec = active ? executions.find((e) => e.workItemId === active.id) : undefined;
  const activeEvidence = active ? evidence.filter((e) => e.relatedWorkItemId === active.id) : [];

  const canWrite = permissions.includes('workitem:write');
  const canAccept = permissions.includes('workitem:accept');

  const handleAddComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!active || !commentText.trim()) return;
    await addWorkItemComment(active.id, commentText.trim());
    setCommentText('');
  };

  const handleAddSubtask = async (e: FormEvent) => {
    e.preventDefault();
    if (!active || !subtaskTitle.trim()) return;
    await addSubtask(active.id, subtaskTitle.trim(), 'human', active.ownerId || users[0]?.id || '');
    setSubtaskTitle('');
  };

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <SectionHeader
          title="项目与任务追踪"
          subtitle="全量业务任务台账，支持状态推进、子任务拆解、智能体 DAG 编排、佐证与验收闭环"
          icon={<CheckSquare className="w-5 h-5 text-blue-700 shrink-0" />}
          actions={
            workItemFilterProjectId ? (
              <button type="button" onClick={clearWorkItemFilters} className={btnSecondary}>清除项目筛选</button>
            ) : undefined
          }
        />
        <div className="flex flex-wrap gap-2">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="按标题或目标搜索任务..." className={`${inputCls} max-w-xs`} />
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={selectCls}>
            <option value="全部">全部状态 ({workItems.length})</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-5 divide-y divide-slate-200 max-h-[72vh] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="p-6"><EmptyBox title="无匹配任务" /></div>
          ) : (
            filtered.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setSelectedId(w.id)}
                className={`w-full text-left p-3.5 space-y-1 cursor-pointer ${active?.id === w.id ? 'bg-blue-50/60' : 'hover:bg-slate-50'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 truncate">{w.title}</span>
                  <PriorityBadge priority={w.priority} />
                </div>
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{userName(w.ownerId)} · 截止 {w.dueDate || '待定'}</span>
                  <StatusBadge status={w.status} />
                </div>
              </button>
            ))
          )}
        </Card>

        <Card className="lg:col-span-7 p-4 space-y-4">
          {!active ? (
            <EmptyBox title="请选择左侧任务查看详情" />
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200">
                <div className="space-y-1 min-w-0">
                  <h3 className="text-base font-semibold text-slate-900">{active.title}</h3>
                  <div className="text-xs text-slate-500">
                    责任人 {userName(active.ownerId)} · 周期 {active.startDate || '待定'} ~ {active.dueDate || '待定'} · 来源 {active.sourceSystem}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canWrite && (
                    <>
                      <select
                        aria-label="状态"
                        value={active.status}
                        onChange={(e) => void updateWorkItem(active.id, { status: e.target.value as WorkItemStatus })}
                        className={selectCls}
                      >
                        {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                      <select
                        aria-label="优先级"
                        value={active.priority}
                        onChange={(e) => void updateWorkItem(active.id, { priority: e.target.value as Priority })}
                        className={selectCls}
                      >
                        {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                      </select>
                      <button type="button" onClick={() => void deleteWorkItem(active.id)} className={btnDanger} aria-label="删除任务">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <div className="text-xs font-medium text-slate-500">任务目标</div>
                  <div className="text-slate-800 mt-1">{active.objective || active.description}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded border border-slate-200">
                  <div className="text-xs font-medium text-slate-500">验收标准</div>
                  <div className="text-slate-800 mt-1">{active.acceptanceCriteria || '未填写'}</div>
                </div>
              </div>

              {canWrite && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busyAction !== null} onClick={() => void generateDynamicPlanForWorkItem(active.id)} className={btnSecondary}>
                    <Sparkles className="w-3.5 h-3.5" />
                    AI 生成 DAG 计划
                  </button>
                  <button type="button" disabled={busyAction !== null} onClick={() => void startAgentExecution(active.id, 'agent-exec')} className={btnSecondary}>
                    <Bot className="w-3.5 h-3.5" />
                    启动智能体执行
                  </button>
                  <button type="button" disabled={busyAction !== null} onClick={() => void runAiAcceptanceReview(active.id)} className={btnSecondary}>
                    AI 验收预检
                  </button>
                  <select
                    aria-label="项目"
                    value={active.projectId || ''}
                    onChange={(e) => void updateWorkItem(active.id, { projectId: e.target.value || null })}
                    className={selectCls}
                  >
                    <option value="">未关联项目</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              )}

              {activeExec && <TaskDagGraph steps={activeExec.steps} />}

              {active.status === '待验收' && canAccept && (
                <div className="p-3.5 bg-blue-50/50 border border-blue-200 rounded-md space-y-2">
                  <div className="text-[13px] font-semibold text-slate-900">成果验收签批（佐证 {activeEvidence.length} 份）</div>
                  <input value={acceptNote} onChange={(e) => setAcceptNote(e.target.value)} placeholder="验收意见..." className={inputCls} />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => void acceptWorkItem(active.id, true, acceptNote || '验收通过')} className={btnPrimary}>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      验收通过
                    </button>
                    <button type="button" onClick={() => void acceptWorkItem(active.id, false, acceptNote || '退回完善')} className={btnDanger}>
                      退回整改
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-slate-900">子任务（{active.subtasks.length}）</div>
                {active.subtasks.map((st) => (
                  <label key={st.id} className="flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={st.done} onChange={() => void toggleSubtask(active.id, st.id)} />
                    <span className={st.done ? 'line-through text-slate-400' : ''}>{st.title}</span>
                  </label>
                ))}
                {canWrite && (
                  <form onSubmit={(e) => void handleAddSubtask(e)} className="flex gap-2">
                    <input value={subtaskTitle} onChange={(e) => setSubtaskTitle(e.target.value)} placeholder="添加子任务..." className={inputCls} />
                    <button type="submit" className={btnSecondary}><Plus className="w-3.5 h-3.5" />添加</button>
                  </form>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-[13px] font-semibold text-slate-900">协作进展与督办记录（{active.comments.length}）</div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {active.comments.map((c) => (
                    <div key={c.id} className="text-xs bg-slate-50 p-2 rounded border border-slate-100">
                      <span className="font-medium text-slate-800">{userName(c.authorId)}</span>
                      <span className="text-slate-400 ml-2">{c.createdAt}</span>
                      <div className="text-slate-700 mt-0.5">{c.content}</div>
                    </div>
                  ))}
                </div>
                <form onSubmit={(e) => void handleAddComment(e)} className="flex gap-2">
                  <input value={commentText} onChange={(e) => setCommentText(e.target.value)} placeholder="记录进展或下发批示..." className={inputCls} />
                  <button type="submit" className={btnPrimary}><Send className="w-3.5 h-3.5" />发送</button>
                </form>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
