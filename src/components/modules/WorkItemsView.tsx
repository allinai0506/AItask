import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  CheckSquare,
  FileText,
  GitBranch,
  History,
  MessageSquare,
  Paperclip,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { DynamicPlanDraft, useAppStore } from '../../store/useAppStore';
import { Priority, WorkItemStatus } from '../../types/domain';
import { isOverdue } from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';

const ALL_STATUSES: WorkItemStatus[] = [
  '待确认',
  '待开始',
  '进行中',
  '等待协作',
  '阻塞',
  '待验收',
  '已完成',
  '已取消',
];

export function WorkItemsView() {
  const {
    workItems,
    projects,
    users,
    agents,
    departments,
    dependencies,
    executions,
    evidence,
    events,
    selectedWorkItemId,
    workItemFilterDeptId,
    workItemFilterOwnerId,
    workItemFilterProjectId,
    currentUserId,
    navigate,
    clearWorkItemFilters,
    createWorkItem,
    updateWorkItem,
    deleteWorkItem,
    toggleSubtask,
    addSubtask,
    addWorkItemComment,
    addDependency,
    removeDependency,
    acceptWorkItem,
    startAgentExecution,
    advanceExecutionStep,
    pauseExecution,
    resumeExecution,
    retryExecution,
    humanTakeoverExecution,
    generateDynamicPlanForWorkItem,
    busyAction,
  } = useAppStore();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'全部' | WorkItemStatus>('全部');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [newComment, setNewComment] = useState('');
  const [newDepTarget, setNewDepTarget] = useState('');
  const [acceptNote, setAcceptNote] = useState('');

  // Strict 7-element creation form (zero fabricated defaults)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newObjective, setNewObjective] = useState('');
  const [newOwnerId, setNewOwnerId] = useState('');
  const [newStartDate, setNewStartDate] = useState('');
  const [newDueDate, setNewDueDate] = useState('');
  const [newPriority, setNewPriority] = useState<string>('');
  const [newProjectId, setNewProjectId] = useState('');
  const [newCriteria, setNewCriteria] = useState('');

  // Dynamic DAG Agent orchestration planner inside Task Detail (Real LLM)
  const [showAgentPlanner, setShowAgentPlanner] = useState(false);
  const [chosenAgentId, setChosenAgentId] = useState('agt-exec');
  const [plannedPreview, setPlannedPreview] = useState<DynamicPlanDraft | null>(null);
  const [autoRunActive, setAutoRunActive] = useState(false);

  const selectedWi = workItems.find((w) => w.id === selectedWorkItemId) || null;
  const wiExecutions = selectedWi ? executions.filter((e) => e.workItemId === selectedWi.id) : [];
  const latestExec = wiExecutions[0] || null;

  // Auto-advance running execution steps smoothly every 1.4s so Flow C feels alive & observable!
  useEffect(() => {
    if (!latestExec || latestExec.status !== '执行中' || !autoRunActive) return;
    const timer = setTimeout(() => {
      advanceExecutionStep(latestExec.id);
    }, 1400);
    return () => clearTimeout(timer);
  }, [latestExec?.id, latestExec?.status, latestExec?.progressPercent, autoRunActive, advanceExecutionStep]);

  useEffect(() => {
    setShowAgentPlanner(false);
    setPlannedPreview(null);
    setAcceptNote('');
  }, [selectedWi?.id]);

  // ==================== WORK ITEM DETAIL VIEW (Flow A Step 7-8 + Flow C) ====================
  if (selectedWi) {
    const wiEvidence = evidence.filter(
      (ev) => ev.relatedWorkItemId === selectedWi.id || selectedWi.evidenceIds.includes(ev.id)
    );
    const wiEvents = events.filter(
      (e) =>
        (e.entityType === 'WorkItem' && e.entityId === selectedWi.id) ||
        (e.entityType === 'Execution' && wiExecutions.some((ex) => ex.id === e.entityId))
    );
    const blockedBy = dependencies.filter((d) => d.toWorkItemId === selectedWi.id);
    const blocking = dependencies.filter((d) => d.fromWorkItemId === selectedWi.id);

    const handlePreparePlan = async () => {
      const plan = await generateDynamicPlanForWorkItem(selectedWi.id);
      if (plan) {
        setPlannedPreview(plan);
        setShowAgentPlanner(true);
      }
    };

    const handleConfirmStartAgent = async () => {
      if (!plannedPreview) return;
      const created = await startAgentExecution(selectedWi.id, chosenAgentId, plannedPreview);
      if (created) {
        setShowAgentPlanner(false);
        setPlannedPreview(null);
      }
    };

    return (
      <div className="space-y-5">
        {/* Top Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('workitems', { workItemId: null })}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 px-2.5 py-1.5 border border-slate-200 bg-white rounded-md"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回任务列表
            </button>
            <span className="font-mono text-xs text-slate-500 font-semibold">{selectedWi.id}</span>
            <span className="text-slate-300">·</span>
            <span className="font-mono text-xs text-slate-500">
              来源 {selectedWi.sourceSystem} ({selectedWi.sourceExternalId})
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyAction === `plan:${selectedWi.id}`}
              onClick={() => void handlePreparePlan()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 rounded-md whitespace-nowrap"
            >
              <Bot className="w-3.5 h-3.5" />
              {busyAction === `plan:${selectedWi.id}` ? 'FlowPilot AI 动态拆解中...' : 'AI 动态拆解并启动执行'}
            </button>
            <button
              type="button"
              onClick={() => deleteWorkItem(selectedWi.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-slate-500 hover:text-red-700 bg-white border border-slate-200 rounded-md"
              title="删除任务"
            >
              <Trash2 className="w-3.5 h-3.5" />
              删除
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Main Column (8 cols) */}
          <div className="lg:col-span-8 space-y-5">
            {/* Title, Objective, Acceptance Criteria */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <PriorityText priority={selectedWi.priority} />
                <span className="text-slate-300">·</span>
                <WorkItemStatusText status={selectedWi.status} />
                {isOverdue(selectedWi) && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="text-red-700 font-semibold">已延期（原截止 {selectedWi.dueDate}）</span>
                  </>
                )}
              </div>

              <h1 className="text-lg font-semibold text-slate-900 leading-snug">{selectedWi.title}</h1>

              {(() => {
                const miss: string[] = [];
                if (!selectedWi.objective?.trim()) miss.push('目标');
                if (!selectedWi.ownerId) miss.push('责任人');
                if (!selectedWi.startDate) miss.push('开始时间');
                if (!selectedWi.dueDate) miss.push('截止时间');
                if (!selectedWi.priority) miss.push('优先级');
                if (!selectedWi.acceptanceCriteria?.trim()) miss.push('交付标准');
                if (!selectedWi.projectId) miss.push('关联项目');
                if (miss.length === 0) return null;
                return (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">
                        严格七要素缺失（缺失：{miss.join('、')}）
                      </div>
                      <div className="text-[11px] text-amber-800 mt-0.5">
                        该任务处于待确认/未齐全状态，补齐全部七要素前服务端将拦截进入「待开始」「进行中」「待验收」等正式执行状态。
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-3 text-xs">
                <div>
                  <div className="text-slate-400 font-medium mb-1">预期工作目标</div>
                  <div className="text-slate-800 leading-relaxed bg-slate-50 border border-slate-200/70 rounded p-3">
                    {selectedWi.objective || '（尚未填写目标）'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400 font-medium mb-1">工作内容说明</div>
                  <div className="text-slate-700 whitespace-pre-line leading-relaxed">{selectedWi.description}</div>
                </div>
                <div>
                  <div className="text-slate-400 font-medium mb-1">交付验收标准（Acceptance Criteria）</div>
                  <textarea
                    rows={2}
                    value={selectedWi.acceptanceCriteria}
                    onChange={(e) =>
                      updateWorkItem(selectedWi.id, { acceptanceCriteria: e.target.value }, `更新 ${selectedWi.id} 交付验收标准`)
                    }
                    placeholder="请填写明确可核验的交付标准..."
                    className="w-full px-3 py-2 text-xs text-slate-800 border border-slate-200 rounded-md focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>
            </section>

            {/* ==================== FLOW C: AGENT EXECUTION PLANNER & LIVE RUNNER ==================== */}
            {showAgentPlanner && plannedPreview && (
              <section className="bg-white border border-indigo-300 rounded-lg p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-indigo-950">
                    <Bot className="w-4 h-4 text-indigo-600" />
                    Agent 任务拆解与执行计划确认
                  </div>
                  <button type="button" onClick={() => setShowAgentPlanner(false)} className="text-slate-400 hover:text-slate-700">
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">选择调度 Agent</label>
                    <select
                      value={chosenAgentId}
                      onChange={(e) => setChosenAgentId(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.role})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="text-xs text-slate-600 flex items-end pb-1">
                    动态 DAG 节点数：<strong className="font-mono mx-1">{plannedPreview.planNodes.length}</strong> 步
                    {plannedPreview.modelUsed && <span className="font-mono text-indigo-700 ml-2">({plannedPreview.modelUsed})</span>}
                  </div>
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 leading-relaxed">
                  <strong>执行计划摘要：</strong>
                  {plannedPreview.planSummary}
                </div>

                {plannedPreview.highRiskWarning && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-950 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong>高风险操作授权提示：</strong>
                      {plannedPreview.highRiskWarning}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-800">AI 动态拆解的子任务与 DAG 依赖步骤</div>
                  {plannedPreview.planNodes.map((st, idx) => (
                    <div key={st.id} className="p-2.5 border border-slate-200 rounded text-xs flex items-start justify-between gap-3">
                      <div>
                        <span className="font-mono text-slate-400 mr-2">0{idx + 1}. [{st.executionMode}]</span>
                        <span className="font-medium text-slate-900">{st.title}</span>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          目标：{st.objective} ｜ 预期产出：{st.expectedOutputs} ｜ 排期：{st.startDate} ~ {st.dueDate}
                        </div>
                      </div>
                      {st.isHighRisk && <span className="text-[11px] text-amber-700 font-medium shrink-0">需人工授权</span>}
                    </div>
                  ))}
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowAgentPlanner(false)}
                    className="px-3.5 py-2 text-xs text-slate-600 border border-slate-200 rounded-md"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmStartAgent}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md"
                  >
                    <Play className="w-3.5 h-3.5" />
                    确认执行计划并授权启动
                  </button>
                </div>
              </section>
            )}

            {/* Active / Historical Agent Execution Trajectory */}
            {latestExec && (
              <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <Bot className="w-4 h-4 text-indigo-600" />
                      <span>Agent 执行轨迹 · {latestExec.id}</span>
                      <span className="font-mono text-xs text-indigo-700">
                        {latestExec.status} ({latestExec.progressPercent}%)
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      执行 Agent：{agents.find((a) => a.id === latestExec.agentId)?.name} · 授权人：{latestExec.approvedBy || '林致远'} · 启动于 {latestExec.startedAt}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {latestExec.status === '执行中' && (
                      <>
                        <button
                          type="button"
                          onClick={() => advanceExecutionStep(latestExec.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                        >
                          <Play className="w-3 h-3" />
                          推进下一步
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAutoRunActive(false);
                            pauseExecution(latestExec.id, '任务详情页人工暂停');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                        >
                          <Pause className="w-3 h-3" />
                          暂停
                        </button>
                      </>
                    )}
                    {latestExec.status === '已暂停' && (
                      <button
                        type="button"
                        onClick={() => {
                          setAutoRunActive(true);
                          resumeExecution(latestExec.id);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md"
                      >
                        <Play className="w-3 h-3" />
                        恢复执行
                      </button>
                    )}
                    {latestExec.status === '失败' && (
                      <button
                        type="button"
                        onClick={() => {
                          setAutoRunActive(true);
                          retryExecution(latestExec.id);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Agent 重试
                      </button>
                    )}
                    {(latestExec.status === '执行中' || latestExec.status === '失败' || latestExec.status === '已暂停') && (
                      <button
                        type="button"
                        onClick={() => humanTakeoverExecution(latestExec.id, currentUserId, '从任务详情人工接管')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md"
                      >
                        <UserCheck className="w-3 h-3" />
                        人工接管
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      latestExec.status === '失败' ? 'bg-red-600' : latestExec.status === '待验收' || latestExec.status === '已完成' ? 'bg-emerald-600' : 'bg-indigo-600'
                    }`}
                    style={{ width: `${latestExec.progressPercent}%` }}
                  />
                </div>

                {/* Execution Steps Log */}
                <div className="space-y-2">
                  {latestExec.steps.map((st) => (
                    <div
                      key={st.id}
                      className={`p-3 rounded-md border text-xs ${
                        st.status === '失败'
                          ? 'bg-red-50/70 border-red-200'
                          : st.status === '执行中'
                            ? 'bg-blue-50/50 border-blue-200'
                            : 'bg-slate-50/70 border-slate-200/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-medium text-slate-900">
                          <span className="font-mono text-slate-400 mr-1.5">Step 0{st.stepOrder}</span>
                          {st.title}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 shrink-0">
                          {st.status} {st.timestamp && `· ${st.timestamp.slice(5)}`} ({st.durationMs}ms)
                        </div>
                      </div>
                      <div className="text-slate-600 mt-1">{st.logDetail}</div>
                      {st.outputSnippet && (
                        <div className="mt-1.5 font-mono text-[11px] text-slate-700 bg-white border border-slate-200/80 rounded px-2.5 py-1">
                          输出：{st.outputSnippet}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Deliverable Artifacts */}
                {latestExec.deliverableArtifacts && latestExec.deliverableArtifacts.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="text-xs font-semibold text-slate-800">Agent 交付产物与输出成果</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {latestExec.deliverableArtifacts.map((art) => (
                        <div key={art.id} className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs space-y-1">
                          <div className="font-medium text-slate-900 flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                            <span className="truncate">{art.title}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">{art.format}</div>
                          <div className="text-slate-600 leading-relaxed">{art.summary}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* ==================== HUMAN ACCEPTANCE PANEL (Flow C Step 8-9) ==================== */}
            {selectedWi.status === '待验收' && (
              <section className="bg-indigo-50/60 border border-indigo-200 rounded-lg p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-indigo-950">
                  <CheckCircle2 className="w-4 h-4 text-indigo-700" />
                  交付结果人工验收（请对照交付标准终审）
                </div>
                <div className="text-xs text-slate-700 bg-white border border-indigo-100 rounded p-3">
                  <span className="text-slate-400">验收标准：</span>
                  {selectedWi.acceptanceCriteria || '（缺失交付验收标准，禁止通过验收）'}
                </div>
                <textarea
                  rows={2}
                  value={acceptNote}
                  onChange={(e) => setAcceptNote(e.target.value)}
                  placeholder="填写验收意见（例如：已复核交付报告与 12 家客户差异明细，数据准确无误，准予验收通过）"
                  className="w-full px-3 py-2 text-xs bg-white border border-indigo-200 rounded-md"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => acceptWorkItem(selectedWi.id, false, acceptNote || '交付产物仍需补充，退回修改')}
                    className="px-3.5 py-2 text-xs font-medium text-amber-800 bg-white border border-amber-300 hover:bg-amber-50 rounded-md"
                  >
                    退回修改
                  </button>
                  <button
                    type="button"
                    onClick={() => acceptWorkItem(selectedWi.id, true, acceptNote || '对照交付标准核验通过，确认闭环完成。')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    验收通过并更新为「已完成」
                  </button>
                </div>
              </section>
            )}

            {selectedWi.status === '已完成' && selectedWi.acceptedBy && (
              <section className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-4 text-xs text-emerald-950 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  已完成验收 · 验收人 {selectedWi.acceptedBy} · {selectedWi.acceptedAt}
                </div>
                <div>{selectedWi.acceptanceNote}</div>
              </section>
            )}

            {/* Subtasks */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  子任务拆解 ({selectedWi.subtasks.filter((s) => s.done).length}/{selectedWi.subtasks.length})
                </h2>
              </div>
              <div className="divide-y divide-slate-100">
                {selectedWi.subtasks.map((st) => (
                  <div key={st.id} className="py-2.5 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleSubtask(selectedWi.id, st.id)}
                      className="flex items-center gap-2.5 text-left text-xs min-w-0 flex-1"
                    >
                      {st.done ? (
                        <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-300 shrink-0" />
                      )}
                      <span className={st.done ? 'line-through text-slate-400' : 'text-slate-800 font-medium'}>
                        {st.title}
                      </span>
                    </button>
                    <AssigneeDisplay assigneeType={st.assigneeType} assigneeId={st.assigneeId} users={users} agents={agents} />
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-2">
                <input
                  value={newSubtaskTitle}
                  onChange={(e) => setNewSubtaskTitle(e.target.value)}
                  placeholder="新增子任务..."
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-md"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newSubtaskTitle.trim()) return;
                    addSubtask(selectedWi.id, newSubtaskTitle.trim(), 'human', selectedWi.ownerId);
                    setNewSubtaskTitle('');
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加
                </button>
              </div>
            </section>

            {/* Evidence & Attachments */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-slate-400" />
                来源与执行证据链 ({wiEvidence.length})
              </h2>
              {wiEvidence.length === 0 ? (
                <p className="text-xs text-slate-400">暂无归档证据</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {wiEvidence.map((ev) => (
                    <div key={ev.id} className="py-2.5 text-xs space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900">{ev.title}</span>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">{ev.id} · {ev.type}</span>
                      </div>
                      <div className="text-slate-600">{ev.summary}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        来源 {ev.sourceSystem} ({ev.sourceExternalId}) · 创建人 {ev.createdBy} · {ev.createdAt}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {selectedWi.attachments.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1">
                    <Paperclip className="w-3 h-3" /> 附件 ({selectedWi.attachments.length})
                  </div>
                  {selectedWi.attachments.map((att) => (
                    <div key={att.id} className="flex items-center justify-between text-xs text-slate-700 bg-slate-50 px-3 py-2 rounded">
                      <span className="font-medium">{att.name}</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {att.size} · {att.uploadedBy} · {att.uploadedAt}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Comments */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-slate-400" />
                协作评论 ({selectedWi.comments.length})
              </h2>
              <div className="space-y-2.5">
                {selectedWi.comments.map((cm) => {
                  const name =
                    cm.authorType === 'agent'
                      ? agents.find((a) => a.id === cm.authorId)?.name
                      : users.find((u) => u.id === cm.authorId)?.name;
                  return (
                    <div key={cm.id} className="p-3 bg-slate-50 rounded-md text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className={`font-medium ${cm.authorType === 'agent' ? 'text-indigo-700' : 'text-slate-900'}`}>
                          {name || cm.authorId}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">{cm.createdAt}</span>
                      </div>
                      <div className="text-slate-700">{cm.content}</div>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <input
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  placeholder="发表协作意见或补充同步信息..."
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-md"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newComment.trim()) return;
                    addWorkItemComment(selectedWi.id, newComment.trim());
                    setNewComment('');
                  }}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                >
                  发送
                </button>
              </div>
            </section>
          </div>

          {/* Right Metadata & Properties Sidebar (4 cols) */}
          <div className="lg:col-span-4 space-y-5">
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3.5 text-xs">
              <div className="font-semibold text-slate-900 border-b border-slate-100 pb-2">核心工作属性（可实时修改）</div>

              <div>
                <label className="block text-[11px] text-slate-500 mb-1">当前状态</label>
                <select
                  value={selectedWi.status}
                  onChange={(e) =>
                    updateWorkItem(selectedWi.id, { status: e.target.value as WorkItemStatus }, `变更 ${selectedWi.id} 状态为「${e.target.value}」`)
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white font-medium"
                >
                  {ALL_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-slate-500 mb-1">关联项目（Flow A 关联项目）</label>
                <select
                  value={selectedWi.projectId || ''}
                  onChange={(e) => {
                    const pid = e.target.value || null;
                    const pName = projects.find((p) => p.id === pid)?.name;
                    updateWorkItem(
                      selectedWi.id,
                      { projectId: pid },
                      pid ? `将 ${selectedWi.id} 关联至项目 ${pid}（${pName}）` : `解除 ${selectedWi.id} 项目关联`
                    );
                  }}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">未关联项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </select>
                {selectedWi.projectId && (
                  <button
                    type="button"
                    onClick={() => navigate('projects', { projectId: selectedWi.projectId })}
                    className="text-[11px] text-blue-600 hover:underline mt-1 inline-block"
                  >
                    进入所属项目详情 →
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">负责人</label>
                  <select
                    value={selectedWi.ownerId || ''}
                    onChange={(e) => updateWorkItem(selectedWi.id, { ownerId: e.target.value }, `变更 ${selectedWi.id} 负责人`)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 未指定责任人 --</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">优先级</label>
                  <select
                    value={selectedWi.priority || ''}
                    onChange={(e) => updateWorkItem(selectedWi.id, { priority: e.target.value as Priority }, `变更 ${selectedWi.id} 优先级为 ${e.target.value}`)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 未指定优先级 --</option>
                    <option value="P0">P0 紧急</option>
                    <option value="P1">P1 高优</option>
                    <option value="P2">P2 常规</option>
                    <option value="P3">P3 低优</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-slate-500 mb-1">执行者（人或 Agent）</label>
                <select
                  value={`${selectedWi.assigneeType}:${selectedWi.assigneeId}`}
                  onChange={(e) => {
                    const [type, id] = e.target.value.split(':');
                    updateWorkItem(selectedWi.id, { assigneeType: type as 'human' | 'agent', assigneeId: id }, `指派执行者更新`);
                  }}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                >
                  <optgroup label="企业成员">
                    {users.map((u) => <option key={u.id} value={`human:${u.id}`}>{u.name} · {u.title}</option>)}
                  </optgroup>
                  <optgroup label="AI Agent">
                    {agents.map((a) => <option key={a.id} value={`agent:${a.id}`}>{a.name}</option>)}
                  </optgroup>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">开始时间</label>
                  <input
                    type="date"
                    value={selectedWi.startDate}
                    onChange={(e) => updateWorkItem(selectedWi.id, { startDate: e.target.value })}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">截止时间</label>
                  <input
                    type="date"
                    value={selectedWi.dueDate}
                    onChange={(e) => updateWorkItem(selectedWi.id, { dueDate: e.target.value }, `调整 ${selectedWi.id} 截止时间为 ${e.target.value}`)}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
                <div>归属部门：{departments.find((d) => d.id === selectedWi.departmentId)?.name}</div>
                <div>复杂度 / 价值维度：{selectedWi.complexity} ({selectedWi.effortPoints}pt) · {selectedWi.businessValueCategory}</div>
                {selectedWi.sourceSignalId && (
                  <button
                    type="button"
                    onClick={() => navigate('inbox', { signalId: selectedWi.sourceSignalId })}
                    className="text-blue-600 hover:underline block pt-0.5"
                  >
                    溯源至原始收件箱信号 {selectedWi.sourceSignalId} →
                  </button>
                )}
              </div>
            </section>

            {/* Dependencies Card */}
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 text-slate-400" />
                任务依赖关系
              </div>
              <div className="space-y-2">
                {blockedBy.map((d) => (
                  <div key={d.id} className="p-2 bg-red-50/50 border border-red-200/70 rounded flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: d.fromWorkItemId })}
                      className="text-left text-slate-800 hover:text-blue-700 truncate"
                    >
                      前置依赖：<span className="font-mono font-medium">{d.fromWorkItemId}</span>
                    </button>
                    <button type="button" onClick={() => removeDependency(d.id)} className="text-slate-400 hover:text-red-600">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
                {blocking.map((d) => (
                  <div key={d.id} className="p-2 bg-slate-50 border border-slate-200 rounded flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: d.toWorkItemId })}
                      className="text-left text-slate-800 hover:text-blue-700 truncate"
                    >
                      影响后续：<span className="font-mono font-medium">{d.toWorkItemId}</span>
                    </button>
                    <button type="button" onClick={() => removeDependency(d.id)} className="text-slate-400 hover:text-red-600">
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 pt-1">
                <select
                  value={newDepTarget}
                  onChange={(e) => setNewDepTarget(e.target.value)}
                  className="flex-1 px-2 py-1 border border-slate-200 rounded bg-white text-[11px]"
                >
                  <option value="">添加前置依赖任务...</option>
                  {workItems
                    .filter((w) => w.id !== selectedWi.id)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.id} · {w.title.slice(0, 18)}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    if (!newDepTarget) return;
                    addDependency(newDepTarget, selectedWi.id, 'blocks', '人工补充前置依赖');
                    setNewDepTarget('');
                  }}
                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded text-[11px] font-medium text-slate-700"
                >
                  添加
                </button>
              </div>
            </section>

            {/* Operation Audit Log */}
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5 text-xs">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-slate-400" />
                操作与状态流转记录
              </div>
              {wiEvents.length === 0 ? (
                <p className="text-slate-400">暂无近期变更记录</p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {wiEvents.map((ev) => (
                    <div key={ev.id} className="border-b border-slate-100 pb-2 last:border-0">
                      <div className="flex justify-between text-[11px] text-slate-400 font-mono">
                        <span className="text-slate-700 font-sans font-medium">{ev.actorName}</span>
                        <span>{ev.timestamp.slice(5)}</span>
                      </div>
                      <div className="text-slate-600 mt-0.5">{ev.detail}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    );
  }

  // ==================== WORK ITEMS LIST VIEW ====================
  const filtered = workItems.filter((w) => {
    if (statusFilter !== '全部' && w.status !== statusFilter) return false;
    if (workItemFilterDeptId && w.departmentId !== workItemFilterDeptId) return false;
    if (workItemFilterOwnerId && w.ownerId !== workItemFilterOwnerId && !(w.assigneeType === 'human' && w.assigneeId === workItemFilterOwnerId)) {
      return false;
    }
    if (workItemFilterProjectId && w.projectId !== workItemFilterProjectId) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        w.id.toLowerCase().includes(q) ||
        w.title.toLowerCase().includes(q) ||
        w.sourceExternalId.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const hasDrillFilter = Boolean(workItemFilterDeptId || workItemFilterOwnerId || workItemFilterProjectId);

  const newMissing: string[] = [];
  if (!newObjective.trim()) newMissing.push('目标');
  if (!newOwnerId) newMissing.push('责任人');
  if (!newStartDate) newMissing.push('开始时间');
  if (!newDueDate) newMissing.push('截止时间');
  if (!newPriority) newMissing.push('优先级');
  if (!newCriteria.trim()) newMissing.push('交付标准');
  if (!newProjectId) newMissing.push('关联项目');
  const newDateInvalid = Boolean(newStartDate && newDueDate && newStartDate > newDueDate);
  const canCreateFormal = Boolean(newTitle.trim()) && newMissing.length === 0 && !newDateInvalid;

  const handleSubmitNewWorkItem = async (stageAsPending: boolean) => {
    if (!newTitle.trim()) return;
    const created = await createWorkItem({
      title: newTitle.trim(),
      objective: newObjective.trim(),
      ownerId: newOwnerId,
      assigneeType: 'human',
      assigneeId: newOwnerId,
      startDate: newStartDate,
      dueDate: newDueDate,
      priority: newPriority as Priority,
      projectId: newProjectId || null,
      acceptanceCriteria: newCriteria.trim(),
      status: stageAsPending ? '待确认' : '待开始',
      allowPendingConfirmation: stageAsPending,
    });
    if (created) {
      setNewTitle('');
      setNewObjective('');
      setNewOwnerId('');
      setNewStartDate('');
      setNewDueDate('');
      setNewPriority('');
      setNewProjectId('');
      setNewCriteria('');
      setShowCreateForm(false);
      navigate('workitems', { workItemId: created.id });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">工作事项管理 Work Items</h1>
          <p className="text-xs text-slate-500 mt-1">
            共 {workItems.length} 项工作事项 · 严格执行七要素校验，未齐全项仅允许进入「待确认」状态
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索编号、标题或来源 ID..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCreateForm(!showCreateForm)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            新建工作事项
          </button>
        </div>
      </div>

      {showCreateForm && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <div>
              <div className="text-sm font-semibold text-slate-900">新建工作事项（严格七要素校验 · 零静默填充）</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                七要素齐全后方可创建为正式任务「待开始」；若信息尚不完整，请存为「待确认」待后续补齐。
              </div>
            </div>
            <button type="button" onClick={() => setShowCreateForm(false)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-slate-700 mb-1">任务标题 *</label>
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="填写清晰可执行的工作事项标题..."
                className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-slate-700 mb-1">① 明确目标 *</label>
              <textarea
                rows={2}
                value={newObjective}
                onChange={(e) => setNewObjective(e.target.value)}
                placeholder="简述可衡量的目标（禁止填写待定/TBD）"
                className="w-full px-3 py-1.5 border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">② 责任人 *</label>
              <select
                value={newOwnerId}
                onChange={(e) => setNewOwnerId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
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
              <label className="block text-[11px] font-medium text-slate-700 mb-1">⑦ 关联项目 *</label>
              <select
                value={newProjectId}
                onChange={(e) => setNewProjectId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              >
                <option value="">-- 请选择关联项目（不自动默认） --</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">③ 开始时间 *</label>
              <input
                type="date"
                value={newStartDate}
                onChange={(e) => setNewStartDate(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">④ 截止时间 *</label>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">⑤ 优先级 *</label>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
              >
                <option value="">-- 请选择优先级 --</option>
                <option value="P0">P0 紧急</option>
                <option value="P1">P1 高优</option>
                <option value="P2">P2 常规</option>
                <option value="P3">P3 低优</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">⑥ 交付验收标准 *</label>
              <input
                value={newCriteria}
                onChange={(e) => setNewCriteria(e.target.value)}
                placeholder="填写客观可核验的交付物与验收标准"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
              />
            </div>
          </div>
          {(newMissing.length > 0 || newDateInvalid) && (
            <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
              {newMissing.length > 0 && <span>当前缺失要素：{newMissing.join('、')}。</span>}
              {newDateInvalid && <span className="ml-2 text-red-700 font-medium">开始时间不能晚于截止时间！</span>}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-3 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-md"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!newTitle.trim() || newDateInvalid}
              onClick={() => void handleSubmitNewWorkItem(true)}
              className="px-3.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md"
            >
              信息未齐，存为「待确认」
            </button>
            <button
              type="button"
              disabled={!canCreateFormal}
              onClick={() => void handleSubmitNewWorkItem(false)}
              className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md"
            >
              核验七要素并创建正式任务
            </button>
          </div>
        </div>
      )}

      {/* Active drill-down context bar */}
      {hasDrillFilter && (
        <div className="bg-blue-50 border border-blue-200 rounded-md px-4 py-2.5 flex items-center justify-between text-xs text-blue-900">
          <div>
            当前下钻筛选：
            {workItemFilterDeptId && (
              <strong className="mx-1">部门={departments.find((d) => d.id === workItemFilterDeptId)?.name}</strong>
            )}
            {workItemFilterOwnerId && (
              <strong className="mx-1">成员={users.find((u) => u.id === workItemFilterOwnerId)?.name}</strong>
            )}
            {workItemFilterProjectId && (
              <strong className="mx-1">项目={workItemFilterProjectId}</strong>
            )}
          </div>
          <button
            type="button"
            onClick={clearWorkItemFilters}
            className="text-blue-700 font-medium hover:underline inline-flex items-center gap-1"
          >
            <X className="w-3.5 h-3.5" /> 清除筛选
          </button>
        </div>
      )}

      {/* Status Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
        {(['全部', ...ALL_STATUSES] as const).map((st) => {
          const cnt = st === '全部' ? workItems.length : workItems.filter((w) => w.status === st).length;
          return (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st} <span className="font-mono text-[11px] text-slate-400">{cnt}</span>
            </button>
          );
        })}
      </div>

      {/* High-Density WorkItems Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4">编号与工作事项</th>
                <th className="py-2.5 px-3">来源与业务 ID</th>
                <th className="py-2.5 px-3">所属项目</th>
                <th className="py-2.5 px-3">执行者</th>
                <th className="py-2.5 px-3">状态</th>
                <th className="py-2.5 px-4 text-right">截止时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-400">
                    当前筛选条件下无匹配的工作事项
                  </td>
                </tr>
              ) : (
                filtered.map((wi) => {
                  const prj = projects.find((p) => p.id === wi.projectId);
                  return (
                    <tr
                      key={wi.id}
                      onClick={() => navigate('workitems', { workItemId: wi.id })}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 max-w-md">
                        <div className="flex items-center gap-2 mb-0.5">
                          <span className="font-mono text-slate-500">{wi.id}</span>
                          <PriorityText priority={wi.priority} />
                          <span className="font-medium text-slate-900 truncate">{wi.title}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">{wi.objective}</div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {wi.sourceSystem} · {wi.sourceExternalId}
                      </td>
                      <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                        {prj ? <span className="font-mono">{prj.code}</span> : <span className="text-slate-400">未关联</span>}
                      </td>
                      <td className="py-3 px-3">
                        <AssigneeDisplay assigneeType={wi.assigneeType} assigneeId={wi.assigneeId} users={users} agents={agents} />
                      </td>
                      <td className="py-3 px-3">
                        <WorkItemStatusText status={wi.status} />
                      </td>
                      <td className={`py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap ${isOverdue(wi) ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
                        {wi.dueDate}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
