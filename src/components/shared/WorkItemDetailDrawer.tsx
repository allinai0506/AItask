import { ArrowUpRight, Bot, CheckCircle2, Plus, Send, Sparkles, Trash2, X } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { Priority, WorkItemStatus } from '../../types/domain';
import { isOverdue } from '../../utils/metrics';
import { NativeDialog } from './NativeDialog';
import { PriorityText, WorkItemStatusText } from './StatusLabels';
import { TaskDagGraph } from './TaskDagGraph';
import { btnDanger, btnPrimary, btnSecondary, inputCls, selectCls } from './ui';

const STATUSES: WorkItemStatus[] = ['待确认', '待开始', '进行中', '阻塞', '待验收', '已完成', '已取消'];

interface WorkItemDetailDrawerProps {
  workItemId: string | null;
  onClose: () => void;
  onOpenProject?: (projectId: string) => void;
}

export function WorkItemDetailDrawer({ workItemId, onClose, onOpenProject }: WorkItemDetailDrawerProps) {
  const {
    workItems,
    projects,
    users,
    executions,
    evidence,
    permissions,
    busyAction,
    updateWorkItem,
    deleteWorkItem,
    toggleSubtask,
    addSubtask,
    addWorkItemComment,
    acceptWorkItem,
    runAiAcceptanceReview,
    startAgentExecution,
    generateDynamicPlanForWorkItem,
  } = useAppStore(
    useShallow((s) => ({
      workItems: s.workItems,
      projects: s.projects,
      users: s.users,
      executions: s.executions,
      evidence: s.evidence,
      permissions: s.permissions,
      busyAction: s.busyAction,
      updateWorkItem: s.updateWorkItem,
      deleteWorkItem: s.deleteWorkItem,
      toggleSubtask: s.toggleSubtask,
      addSubtask: s.addSubtask,
      addWorkItemComment: s.addWorkItemComment,
      acceptWorkItem: s.acceptWorkItem,
      runAiAcceptanceReview: s.runAiAcceptanceReview,
      startAgentExecution: s.startAgentExecution,
      generateDynamicPlanForWorkItem: s.generateDynamicPlanForWorkItem,
    }))
  );

  const [commentText, setCommentText] = useState('');
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [acceptNote, setAcceptNote] = useState('');

  useEffect(() => {
    setCommentText('');
    setSubtaskTitle('');
    setAcceptNote('');
  }, [workItemId]);

  const active = workItemId ? workItems.find((w) => w.id === workItemId) || null : null;
  const project = active?.projectId ? projects.find((p) => p.id === active.projectId) || null : null;
  const activeExec = active ? executions.find((e) => e.workItemId === active.id) : undefined;
  const activeEvidence = active ? evidence.filter((e) => e.relatedWorkItemId === active.id) : [];

  const canWrite = permissions.includes('workitem:write');
  const canAccept = permissions.includes('workitem:accept');
  const userName = (id?: string | null) => users.find((u) => u.id === id)?.name || '待指定';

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

  const handleDelete = async () => {
    if (!active) return;
    await deleteWorkItem(active.id);
  };

  return (
    <NativeDialog
      open={Boolean(active)}
      onClose={onClose}
      variant="drawer-right"
      ariaLabel={active ? `任务详情：${active.title}` : '任务详情'}
      className="max-w-2xl"
    >
      {active && (
        <div className="h-dvh w-full bg-white border-l border-[#DCE5F2] flex flex-col">
          {/* Top Breadcrumb & Close Header */}
          <div className="px-6 py-4 border-b border-[#DCE5F2] flex items-start justify-between gap-4 shrink-0">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                {project ? (
                  <button
                    type="button"
                    onClick={() => onOpenProject?.(project.id)}
                    className="inline-flex items-center gap-1 font-medium text-[#21569E] hover:underline cursor-pointer"
                  >
                    <span className="truncate max-w-[240px]">{project.name}</span>
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                  </button>
                ) : (
                  <span>未关联项目</span>
                )}
                <span aria-hidden="true">/</span>
                <span className="font-mono tabular-nums text-slate-400">{active.id}</span>
                {isOverdue(active) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-rose-600 font-semibold">已超期</span>
                  </>
                )}
              </div>
              <h2 className="text-lg font-semibold text-slate-900 leading-snug">{active.title}</h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <PriorityText priority={active.priority} />
                <span aria-hidden="true">·</span>
                <WorkItemStatusText status={active.status} />
                <span aria-hidden="true">·</span>
                <span>责任人 {userName(active.ownerId)}</span>
                <span aria-hidden="true">·</span>
                <span>周期 {active.startDate || '待定'} ~ {active.dueDate || '待定'}</span>
                <span aria-hidden="true">·</span>
                <span>来源 {active.sourceSystem}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭任务详情"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Content */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
            {/* Quick Controls Row */}
            {canWrite && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-5 border-b border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="任务状态"
                    value={active.status}
                    onChange={(e) => void updateWorkItem(active.id, { status: e.target.value as WorkItemStatus })}
                    className={selectCls}
                  >
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  <select
                    aria-label="任务优先级"
                    value={active.priority}
                    onChange={(e) => void updateWorkItem(active.id, { priority: e.target.value as Priority })}
                    className={selectCls}
                  >
                    {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                  <select
                    aria-label="所属项目"
                    value={active.projectId || ''}
                    onChange={(e) => void updateWorkItem(active.id, { projectId: e.target.value || null })}
                    className={`${selectCls} max-w-[220px]`}
                  >
                    <option value="">未关联项目</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className={btnDanger}
                  aria-label="删除任务"
                  title="删除任务"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除</span>
                </button>
              </div>
            )}

            {/* Objective & Acceptance Criteria */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[13px]">
              <div className="p-3.5 bg-[#F8FAFD] rounded-lg border border-[#E6EEF8] space-y-1">
                <div className="text-xs font-medium text-slate-500">任务目标</div>
                <div className="text-slate-800 leading-relaxed">{active.objective || active.description || '未填写'}</div>
              </div>
              <div className="p-3.5 bg-[#F8FAFD] rounded-lg border border-[#E6EEF8] space-y-1">
                <div className="text-xs font-medium text-slate-500">验收标准</div>
                <div className="text-slate-800 leading-relaxed">{active.acceptanceCriteria || '未填写'}</div>
              </div>
            </div>

            {/* AI & Agent Actions */}
            {canWrite && (
              <div className="space-y-3">
                <div className="text-[13px] font-semibold text-slate-900">智能协同与推进</div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void generateDynamicPlanForWorkItem(active.id)}
                    title="由 AI 自动把当前任务拆解为带先后顺序与并行关系的执行步骤方案"
                    className={btnSecondary}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    AI 拆解执行步骤
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void startAgentExecution(active.id, 'agent-exec')}
                    className={btnSecondary}
                  >
                    <Bot className="w-3.5 h-3.5" />
                    启动智能体执行
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAiAcceptanceReview(active.id)}
                    className={btnSecondary}
                  >
                    AI 验收预检
                  </button>
                </div>
              </div>
            )}

            {/* Execution Graph */}
            {activeExec && (
              <div className="pt-1">
                <TaskDagGraph title="智能体执行步骤追踪" steps={activeExec.steps} />
              </div>
            )}

            {/* Acceptance Review Section */}
            {active.status === '待验收' && canAccept && (
              <div className="p-4 bg-[#EEF4FB] border border-[#C6DAF3] rounded-lg space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900">成果验收签批</span>
                  <span className="text-xs text-slate-500 tabular-nums">已关联佐证 {activeEvidence.length} 份</span>
                </div>
                <input
                  value={acceptNote}
                  onChange={(e) => setAcceptNote(e.target.value)}
                  placeholder="填写验收意见或整改要求..."
                  className={inputCls}
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void acceptWorkItem(active.id, true, acceptNote || '验收通过')}
                    className={btnPrimary}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    验收通过
                  </button>
                  <button
                    type="button"
                    onClick={() => void acceptWorkItem(active.id, false, acceptNote || '退回完善')}
                    className={btnDanger}
                  >
                    退回整改
                  </button>
                </div>
              </div>
            )}

            {/* Subtasks Checklist */}
            <div className="pt-5 border-t border-slate-100 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-semibold text-slate-900">子任务清单</div>
                <span className="text-xs text-slate-500 tabular-nums">
                  已完成 {active.subtasks.filter((st) => st.done).length}/{active.subtasks.length}
                </span>
              </div>
              {active.subtasks.length === 0 ? (
                <div className="text-xs text-slate-400">暂无子任务，可在下方快速添加或点击「AI 拆解执行步骤」。</div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
                  {active.subtasks.map((st) => (
                    <label
                      key={st.id}
                      className="flex items-center gap-2.5 px-3 py-2.5 text-[13px] text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={st.done}
                        onChange={() => void toggleSubtask(active.id, st.id)}
                        className="rounded border-slate-300"
                      />
                      <span className={st.done ? 'line-through text-slate-400' : 'text-slate-800'}>{st.title}</span>
                    </label>
                  ))}
                </div>
              )}
              {canWrite && (
                <form onSubmit={(e) => void handleAddSubtask(e)} className="flex gap-2">
                  <input
                    value={subtaskTitle}
                    onChange={(e) => setSubtaskTitle(e.target.value)}
                    placeholder="添加子任务..."
                    className={inputCls}
                  />
                  <button type="submit" className={btnSecondary}>
                    <Plus className="w-3.5 h-3.5" />
                    添加
                  </button>
                </form>
              )}
            </div>

            {/* Comments & Supervision Log */}
            <div className="pt-5 border-t border-slate-100 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-semibold text-slate-900">协作进展与督办记录</div>
                <span className="text-xs text-slate-500 tabular-nums">{active.comments.length} 条</span>
              </div>
              {active.comments.length === 0 ? (
                <div className="text-xs text-slate-400">暂无进展记录，可在下方同步最新进度或批示。</div>
              ) : (
                <div className="space-y-2">
                  {active.comments.map((c) => (
                    <div key={c.id} className="text-[13px] bg-[#F8FAFD] px-3.5 py-2.5 rounded-lg border border-[#E6EEF8]">
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span className="font-medium text-slate-800">{userName(c.authorId)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{c.createdAt}</span>
                      </div>
                      <div className="text-slate-700 mt-1 leading-relaxed">{c.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Sticky Bottom Comment Input */}
          <div className="px-6 py-3.5 border-t border-[#DCE5F2] bg-[#F8FAFD] shrink-0">
            <form onSubmit={(e) => void handleAddComment(e)} className="flex gap-2">
              <input
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="记录任务进展或下发督办批示..."
                className={inputCls}
              />
              <button type="submit" disabled={!commentText.trim()} className={btnPrimary}>
                <Send className="w-3.5 h-3.5" />
                发送
              </button>
            </form>
          </div>
        </div>
      )}
    </NativeDialog>
  );
}
