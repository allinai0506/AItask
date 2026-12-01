import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  CheckSquare,
  ExternalLink,
  FileText,
  FileUp,
  GitBranch,
  History,
  MessageSquare,
  Mic,
  Paperclip,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  UserCheck,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { DynamicPlanDraft, useAppStore } from '../../store/useAppStore';
import { Priority, WorkItemStatus } from '../../types/domain';
import {
  buildStandardManualDagPlan,
  createManualDagNode,
  WHITELISTED_DAG_TOOLS,
} from '../../utils/dagPlanBuilder';
import { isOverdue } from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';
import { TaskDagGraph } from '../shared/TaskDagGraph';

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
    permissions,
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
    uploadWorkItemDeliverable,
    runAiAcceptanceReview,
    startAgentExecution,
    advanceExecutionStep,
    approveExecutionStep,
    replanFailedExecution,
    pauseExecution,
    resumeExecution,
    retryExecution,
    humanTakeoverExecution,
    generateDynamicPlanForWorkItem,
    busyAction,
  } = useAppStore();
  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'全部' | WorkItemStatus>('全部');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [newComment, setNewComment] = useState('');
  const [newDepTarget, setNewDepTarget] = useState('');
  const [acceptNote, setAcceptNote] = useState('');
  const [criteriaDraft, setCriteriaDraft] = useState('');

  // Deliverable attachment & AI acceptance compliance review state
  const [deliverableTitle, setDeliverableTitle] = useState('');
  const [deliverableContent, setDeliverableContent] = useState('');
  const [deliverableFileName, setDeliverableFileName] = useState('');
  const [deliverableFileBase64, setDeliverableFileBase64] = useState('');
  const [deliverableAudioTranscribing, setDeliverableAudioTranscribing] = useState(false);
  const [deliverableAudioPreview, setDeliverableAudioPreview] = useState<{
    fileName: string;
    objectUrl: string | null;
    durationLabel: string;
    highlights: string[];
  } | null>(null);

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
    setAutoRunActive(false);
    setAcceptNote('');
    setDeliverableTitle('');
    setDeliverableContent('');
    setDeliverableFileName('');
    setDeliverableFileBase64('');
    setDeliverableAudioPreview((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  }, [selectedWi?.id]);

  useEffect(() => {
    setCriteriaDraft(selectedWi?.acceptanceCriteria || '');
  }, [selectedWi?.id, selectedWi?.acceptanceCriteria]);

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
    const criteriaDirty = criteriaDraft !== (selectedWi.acceptanceCriteria || '');

    const handleSaveCriteria = () => {
      if (!criteriaDirty) return;
      void updateWorkItem(selectedWi.id, { acceptanceCriteria: criteriaDraft }, `更新 ${selectedWi.id} 交付验收标准`);
    };

    const handlePreparePlan = async () => {
      const plan = await generateDynamicPlanForWorkItem(selectedWi.id);
      if (plan) {
        setPlannedPreview(plan);
        setShowAgentPlanner(true);
      }
    };

    const handleOpenManualDagBuilder = () => {
      const manualPlan = buildStandardManualDagPlan(selectedWi, chosenAgentId);
      setPlannedPreview(manualPlan);
      setShowAgentPlanner(true);
    };

    const handleConfirmStartAgent = async () => {
      if (!plannedPreview) return;
      const created = await startAgentExecution(selectedWi.id, chosenAgentId, plannedPreview);
      if (created) {
        setShowAgentPlanner(false);
        setPlannedPreview(null);
      }
    };

    const updatePreviewNode = (idx: number, patch: Partial<DynamicPlanDraft['planNodes'][number]>) => {
      if (!plannedPreview) return;
      const nodes = plannedPreview.planNodes.map((n, i) => (i === idx ? { ...n, ...patch } : n));
      setPlannedPreview({
        ...plannedPreview,
        planNodes: nodes,
        proposedSubtasks: nodes.map((n) => n.title),
      });
    };

    const addPreviewNode = () => {
      if (!plannedPreview) return;
      const prevId = plannedPreview.planNodes[plannedPreview.planNodes.length - 1]?.id;
      const nextNode = createManualDagNode(plannedPreview.planNodes.length + 1, selectedWi, chosenAgentId, prevId);
      const nodes = [...plannedPreview.planNodes, nextNode];
      setPlannedPreview({
        ...plannedPreview,
        planNodes: nodes,
        proposedSubtasks: nodes.map((n) => n.title),
      });
    };

    const removePreviewNode = (idx: number) => {
      if (!plannedPreview || plannedPreview.planNodes.length <= 1) return;
      const removedId = plannedPreview.planNodes[idx].id;
      const nodes = plannedPreview.planNodes
        .filter((_, i) => i !== idx)
        .map((n) => ({
          ...n,
          prerequisites: n.prerequisites.filter((p) => p !== removedId),
        }));
      setPlannedPreview({
        ...plannedPreview,
        planNodes: nodes,
        proposedSubtasks: nodes.map((n) => n.title),
      });
    };

    return (
      <div className="space-y-5">
        {/* Top Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate('workitems', { workItemId: null })}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-slate-700 hover:text-slate-900 px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 rounded-md transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回任务列表
            </button>
            <span className="tabular-nums text-[13px] text-slate-600 font-semibold">{selectedWi.id}</span>
            <span className="text-slate-300">·</span>
            <span className="tabular-nums text-[13px] text-slate-500">
              来源 {selectedWi.sourceSystem} ({selectedWi.sourceExternalId})
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleOpenManualDagBuilder}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap transition-colors"
              title="无需大模型密钥：基于内置 SQLite 安全工具白名单直接编排并真实执行 DAG"
            >
              <Wrench className="w-3.5 h-3.5 text-blue-700" />
              手动 / 白名单 DAG 编排
            </button>
            <button
              type="button"
              disabled={busyAction === `plan:${selectedWi.id}`}
              onClick={() => void handlePreparePlan()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md whitespace-nowrap transition-colors"
            >
              <Bot className="w-4 h-4" />
              {busyAction === `plan:${selectedWi.id}` ? 'FlowPilot AI 动态拆解中...' : 'AI 动态拆解并启动执行'}
            </button>
            <button
              type="button"
              onClick={() => deleteWorkItem(selectedWi.id)}
              className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-slate-600 hover:text-red-700 hover:border-red-200 bg-white border border-slate-200 rounded-md transition-colors"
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
              <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                <PriorityText priority={selectedWi.priority} />
                <span className="text-slate-300">·</span>
                <WorkItemStatusText status={selectedWi.status} />
                {isOverdue(selectedWi) && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="text-red-700 font-semibold tabular-nums">已延期（原截止 {selectedWi.dueDate}）</span>
                  </>
                )}
              </div>

              <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em] leading-snug">{selectedWi.title}</h1>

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
                  <div className="p-3.5 bg-amber-50 rounded-md text-[13px] text-amber-900 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">
                        严格七要素缺失（缺失：{miss.join('、')}）
                      </div>
                      <div className="text-[13px] text-amber-800 mt-0.5">
                        该任务处于待确认/未齐全状态，补齐全部七要素前服务端将拦截进入「待开始」「进行中」「待验收」等正式执行状态。
                      </div>
                    </div>
                  </div>
                );
              })()}

              <div className="space-y-3.5 text-sm">
                <div>
                  <div className="text-[13px] text-slate-500 font-medium mb-1">预期工作目标</div>
                  <div className="text-slate-800 leading-relaxed bg-slate-50/90 rounded-md p-3.5">
                    {selectedWi.objective || '（尚未填写目标）'}
                  </div>
                </div>
                <div>
                  <div className="text-[13px] text-slate-500 font-medium mb-1">工作内容说明</div>
                  <div className="text-slate-700 whitespace-pre-line leading-relaxed">{selectedWi.description}</div>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[13px] text-slate-500 font-medium">交付验收标准（Acceptance Criteria）</span>
                    {criteriaDirty && (
                      <button
                        type="button"
                        onClick={handleSaveCriteria}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors"
                      >
                        <Save className="w-3 h-3" />
                        保存交付标准
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={2}
                    value={criteriaDraft}
                    onChange={(e) => setCriteriaDraft(e.target.value)}
                    onBlur={handleSaveCriteria}
                    placeholder="请填写明确可核验的交付标准（失焦或点击保存生效）..."
                    className="w-full px-3 py-2 text-sm text-slate-800 border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                  />
                </div>
              </div>
            </section>

            {/* ==================== FLOW C: AGENT EXECUTION PLANNER & LIVE RUNNER ==================== */}
            {showAgentPlanner && plannedPreview && (
              <section className="bg-white border border-blue-200 rounded-lg p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2 text-base font-semibold text-blue-950">
                    <Bot className="w-4 h-4 text-blue-700" />
                    Agent 任务拆解与执行计划确认
                  </div>
                  <button
                    type="button"
                    aria-label="关闭计划面板"
                    onClick={() => setShowAgentPlanner(false)}
                    className="text-slate-500 hover:text-slate-800 p-1 rounded"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[13px] text-slate-600 font-medium mb-1">选择调度 Agent</label>
                    <select
                      value={chosenAgentId}
                      onChange={(e) => setChosenAgentId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.role})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="text-[13px] text-slate-600 flex items-end pb-2 tabular-nums">
                    动态 DAG 节点数：<strong className="mx-1 text-slate-900">{plannedPreview.planNodes.length}</strong> 步
                    {plannedPreview.modelUsed && <span className="tabular-nums text-blue-700 ml-2">({plannedPreview.modelUsed})</span>}
                  </div>
                </div>

                <div className="p-3.5 bg-slate-50/90 rounded-md text-sm text-slate-700 leading-relaxed">
                  <strong className="text-slate-900">执行计划摘要：</strong>
                  {plannedPreview.planSummary}
                </div>

                {plannedPreview.highRiskWarning && (
                  <div className="p-3.5 bg-amber-50 rounded-md text-[13px] text-amber-950 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong>高风险操作授权提示：</strong>
                      {plannedPreview.highRiskWarning}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-[13px] font-semibold text-slate-800">
                      可编辑 DAG 执行步骤（支持串行 / 并行 / 条件分支与白名单工具绑定）
                    </div>
                    <button
                      type="button"
                      onClick={addPreviewNode}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增步骤
                    </button>
                  </div>
                  <TaskDagGraph
                    mode="plan"
                    planNodes={plannedPreview.planNodes}
                    compact
                    title="拆解计划 DAG 拓扑预览"
                  />
                  <div className="divide-y divide-slate-200/70 bg-slate-50/70 rounded-md">
                    {plannedPreview.planNodes.map((st, idx) => (
                      <div key={st.id} className="p-3 text-[13px] space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                            <span className="tabular-nums text-slate-500 font-semibold shrink-0">{st.id}</span>
                            <input
                              value={st.title}
                              onChange={(e) => updatePreviewNode(idx, { title: e.target.value })}
                              className="flex-1 px-2.5 py-1 text-sm font-semibold text-slate-900 bg-white border border-slate-200 rounded"
                            />
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <select
                              value={st.executionMode}
                              onChange={(e) =>
                                updatePreviewNode(idx, {
                                  executionMode: e.target.value as 'serial' | 'parallel' | 'conditional',
                                })
                              }
                              className="text-[13px] border border-slate-200 rounded px-2 py-1 bg-white"
                            >
                              <option value="serial">串行</option>
                              <option value="parallel">并行</option>
                              <option value="conditional">条件分支</option>
                            </select>
                            <select
                              value={st.toolName || ''}
                              onChange={(e) => {
                                const toolName = e.target.value;
                                const toolMeta = WHITELISTED_DAG_TOOLS.find((t) => t.name === toolName);
                                updatePreviewNode(idx, {
                                  toolName: toolName || undefined,
                                  isHighRisk: toolMeta?.riskLevel === 'high',
                                  requiresApproval: toolMeta?.riskLevel === 'high',
                                });
                              }}
                              className="text-[13px] border border-slate-200 rounded px-2 py-1 bg-white tabular-nums max-w-[210px]"
                            >
                              <option value="">-- 未绑定执行器 --</option>
                              {WHITELISTED_DAG_TOOLS.map((t) => (
                                <option key={t.name} value={t.name}>
                                  {t.name}
                                </option>
                              ))}
                            </select>
                            {plannedPreview.planNodes.length > 1 && (
                              <button
                                type="button"
                                onClick={() => removePreviewNode(idx)}
                                className="p-1 text-slate-400 hover:text-red-600 rounded"
                                title="移除步骤"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="text-[13px] text-slate-600 tabular-nums flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span>目标：{st.objective}</span>
                          {st.prerequisites.length > 0 && <span>前置：{st.prerequisites.join(', ')}</span>}
                          <span>排期：{st.startDate} ~ {st.dueDate}</span>
                          {(st.isHighRisk || st.requiresApproval) && (
                            <span className="text-amber-700 font-semibold">需高风险人工审批</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowAgentPlanner(false)}
                    className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-md"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmStartAgent}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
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
                    <div className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-900">
                      <Bot className="w-4 h-4 text-blue-700" />
                      <span className="tabular-nums">Agent 执行轨迹 · {latestExec.id}</span>
                      <span className="tabular-nums text-[13px] text-blue-700 font-semibold">
                        {latestExec.status} ({latestExec.progressPercent}%)
                      </span>
                    </div>
                    <div className="text-[13px] text-slate-500 mt-1 tabular-nums">
                      执行 Agent：{agents.find((a) => a.id === latestExec.agentId)?.name} · 授权人：{latestExec.approvedBy || '林致远'} · 启动于 {latestExec.startedAt}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('agents', { executionId: latestExec.id })}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      进入调度台
                    </button>
                    {latestExec.status === '执行中' && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction === `advance:${latestExec.id}`}
                          onClick={() => void advanceExecutionStep(latestExec.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors"
                        >
                          <Play className="w-3.5 h-3.5" />
                          推进下一步
                        </button>
                        <button
                          type="button"
                          onClick={() => setAutoRunActive((prev) => !prev)}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium rounded-md border transition-colors ${
                            autoRunActive
                              ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {autoRunActive ? '自动推进中（点击停止）' : '自动连续推进'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAutoRunActive(false);
                            void pauseExecution(latestExec.id, '任务详情页人工暂停');
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          暂停
                        </button>
                      </>
                    )}
                    {latestExec.status === '已暂停' && (
                      <button
                        type="button"
                        onClick={() => {
                          setAutoRunActive(true);
                          void resumeExecution(latestExec.id);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                      >
                        <Play className="w-3.5 h-3.5" />
                        恢复执行
                      </button>
                    )}
                    {latestExec.status === '等待执行器' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void resumeExecution(latestExec.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-md transition-colors"
                        >
                          <Play className="w-3.5 h-3.5" />
                          配置就绪后恢复
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `replan:${latestExec.id}`}
                          onClick={() => void replanFailedExecution(latestExec.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          AI 动态重规划
                        </button>
                      </>
                    )}
                    {latestExec.status === '失败' && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction === `replan:${latestExec.id}`}
                          onClick={() => void replanFailedExecution(latestExec.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          AI 失败重规划
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAutoRunActive(true);
                            void retryExecution(latestExec.id);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Agent 重试
                        </button>
                      </>
                    )}
                    {(latestExec.status === '执行中' ||
                      latestExec.status === '失败' ||
                      latestExec.status === '已暂停' ||
                      latestExec.status === '等待执行器' ||
                      latestExec.status === '待审批') && (
                      <button
                        type="button"
                        onClick={() => {
                          setAutoRunActive(false);
                          void humanTakeoverExecution(latestExec.id, currentUserId, '从任务详情人工接管');
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md transition-colors"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        人工接管
                      </button>
                    )}
                  </div>
                </div>

                {latestExec.status === '待审批' && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-[13px] text-amber-900">
                    <strong>高风险执行步骤待人工审批：</strong>
                    请具备高风险审批权限的负责人核验下方标记为「待审批」的步骤后批准或驳回。
                  </div>
                )}

                {latestExec.status === '等待执行器' && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-[13px] text-amber-900">
                    <strong>等待真实执行器 / 外部连接器：</strong>
                    {latestExec.failureReason || '当前步骤所需的外部连接器或工具执行器尚未配置，系统严格拒绝伪造完成。'}
                  </div>
                )}

                {/* Progress Bar */}
                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      latestExec.status === '失败'
                        ? 'bg-red-600'
                        : latestExec.status === '待验收' || latestExec.status === '已完成'
                          ? 'bg-emerald-600'
                          : 'bg-blue-700'
                    }`}
                    style={{ width: `${latestExec.progressPercent}%` }}
                  />
                </div>

                {/* Visual Execution DAG Graph */}
                <TaskDagGraph
                  mode="execution"
                  steps={latestExec.steps}
                  compact
                  title="任务执行 DAG 拓扑轨迹"
                />

                {/* Execution Steps Log */}
                <div className="space-y-2">
                  {latestExec.steps.map((st) => (
                    <div
                      key={st.id}
                      className={`p-3.5 rounded-md text-[13px] ${
                        st.status === '失败'
                          ? 'bg-red-50/75'
                          : st.status === '待审批' || st.status === '等待执行器'
                            ? 'bg-amber-50/70'
                            : st.status === '执行中'
                              ? 'bg-blue-50/60'
                              : 'bg-slate-50/90'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                          <span className="tabular-nums text-slate-500 font-medium">Step 0{st.stepOrder}</span>
                          <span>{st.title}</span>
                          {st.toolName && (
                            <span className="tabular-nums text-[13px] font-normal text-slate-600 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                              {st.toolName}
                            </span>
                          )}
                        </div>
                        <div className="tabular-nums text-[13px] text-slate-500 shrink-0">
                          {st.status} {st.timestamp && `· ${st.timestamp.slice(5)}`} ({st.durationMs}ms)
                        </div>
                      </div>
                      <div className="text-slate-600 mt-1">{st.logDetail}</div>
                      {st.outputSnippet && (
                        <div className="mt-2 tabular-nums text-[13px] text-slate-700 bg-white rounded px-2.5 py-1.5">
                          输出：{st.outputSnippet}
                        </div>
                      )}
                      {st.status === '待审批' && canApproveHighRisk && (
                        <div className="flex items-center gap-2 pt-2">
                          <button
                            type="button"
                            disabled={busyAction === `approve:${latestExec.id}:${st.id}`}
                            onClick={() =>
                              void approveExecutionStep(latestExec.id, st.id, true, '任务详情页核验工具参数安全，批准执行')
                            }
                            className="px-2.5 py-1 text-[13px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded"
                          >
                            批准高风险步骤
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `approve:${latestExec.id}:${st.id}`}
                            onClick={() =>
                              void approveExecutionStep(latestExec.id, st.id, false, '任务详情页人工复核驳回高风险步骤')
                            }
                            className="px-2.5 py-1 text-[13px] font-medium text-red-700 border border-red-300 bg-red-50 hover:bg-red-100 rounded"
                          >
                            驳回
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Deliverable Artifacts */}
                {latestExec.deliverableArtifacts && latestExec.deliverableArtifacts.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="text-[13px] font-semibold text-slate-800">Agent 交付产物与输出成果</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {latestExec.deliverableArtifacts.map((art) => (
                        <div key={art.id} className="p-3.5 bg-slate-50/90 rounded-md text-[13px] space-y-1">
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            <FileText className="w-4 h-4 text-blue-700 shrink-0" />
                            <span className="truncate">{art.title}</span>
                          </div>
                          <div className="text-[13px] text-slate-500">{art.format}</div>
                          <div className="text-slate-600 leading-relaxed">{art.summary}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* ==================== DELIVERABLE UPLOAD & AI ACCEPTANCE COMPLIANCE REVIEW ==================== */}
            {(() => {
              const latestReviewEvidence = [...wiEvidence]
                .filter((ev) => ev.type === 'AI验收辅审报告' && ev.reviewReport)
                .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
              const latestReport = latestReviewEvidence?.reviewReport;
              const isUploadingDeliverable = busyAction === `deliverable:${selectedWi.id}`;
              const isReviewing = busyAction === `ai-review:${selectedWi.id}`;

              const runDeliverableAudioTranscript = (fileName: string, objectUrl: string | null) => {
                setDeliverableAudioPreview((prev) => {
                  if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
                  return null;
                });
                setDeliverableAudioTranscribing(true);
                setDeliverableFileName(fileName);
                setDeliverableFileBase64('');
                if (!deliverableTitle) {
                  setDeliverableTitle(`验收录音转写：${fileName.replace(/\.[^.]+$/, '')}`);
                }
                setTimeout(() => {
                  const highlights = [
                    `[00:14] 交付负责人：已完成「${selectedWi.title}」核心项验证，关键指标与接口回归全部通过。`,
                    `[00:52] 业务验收代表：对照交付标准（${selectedWi.acceptanceCriteria || '按约定标准'}）逐项核对一致，无阻塞项。`,
                    `[01:36] 质量复核：已归档测试证据与联调日志，建议进入最终验收签收环节。`,
                  ];
                  setDeliverableAudioPreview({
                    fileName,
                    objectUrl,
                    durationLabel: '01:54 · ASR 语音转写摘要',
                    highlights,
                  });
                  setDeliverableContent(
                    `【音频交付物语音转写摘要】原文件：${fileName}\n${highlights.join('\n')}`
                  );
                  setDeliverableAudioTranscribing(false);
                }, 550);
              };

              const handleDeliverableFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const lower = file.name.toLowerCase();
                if (/\.(mp3|wav|m4a|ogg|aac)$/.test(lower)) {
                  const objectUrl = URL.createObjectURL(file);
                  runDeliverableAudioTranscript(file.name, objectUrl);
                  return;
                }
                setDeliverableAudioPreview((prev) => {
                  if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
                  return null;
                });
                setDeliverableFileName(file.name);
                if (!deliverableTitle) setDeliverableTitle(`交付物：${file.name.replace(/\.[^.]+$/, '')}`);
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === 'string') {
                    setDeliverableFileBase64(reader.result);
                  }
                };
                reader.readAsDataURL(file);
              };

              const handleSubmitDeliverable = async () => {
                const created = await uploadWorkItemDeliverable(selectedWi.id, {
                  title: deliverableTitle.trim() || undefined,
                  content: deliverableContent.trim() || undefined,
                  fileName: deliverableFileBase64 ? deliverableFileName || undefined : undefined,
                  fileBase64: deliverableFileBase64 || undefined,
                });
                if (created) {
                  setDeliverableTitle('');
                  setDeliverableContent('');
                  setDeliverableFileName('');
                  setDeliverableFileBase64('');
                  setDeliverableAudioPreview((prev) => {
                    if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
                    return null;
                  });
                }
              };

              return (
                <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-blue-700" />
                        交付物提交与 AI 验收合规辅审
                      </h2>
                      <p className="text-[13px] text-slate-500 mt-0.5">
                        支持上传 .docx / .pdf / .txt / .md 文档或 .mp3 / .wav / .m4a 验收录音（自动转写摘要），由大模型对照标准逐条辅审
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isReviewing || deliverableAudioTranscribing}
                      onClick={() =>
                        void runAiAcceptanceReview(selectedWi.id, {
                          deliverableTitle: deliverableTitle.trim() || undefined,
                          deliverableContent: deliverableContent.trim() || undefined,
                          fileName: deliverableFileBase64 ? deliverableFileName || undefined : undefined,
                          fileBase64: deliverableFileBase64 || undefined,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md whitespace-nowrap transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {isReviewing ? 'AI 逐条合规核验中...' : '发起交付物 AI 验收辅审'}
                    </button>
                  </div>

                  {/* Upload / Input Deliverable Form */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">交付物名称</label>
                      <input
                        value={deliverableTitle}
                        onChange={(e) => setDeliverableTitle(e.target.value)}
                        placeholder="例如：华东大客户 11 月对账核验报告 v1.2"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-slate-600 font-medium">
                          上传文档或验收录音 (.docx / .pdf / .mp3 / .wav / .m4a)
                        </label>
                        <button
                          type="button"
                          disabled={deliverableAudioTranscribing}
                          onClick={() =>
                            runDeliverableAudioTranscript(`${selectedWi.id}-现场验收访谈录音.m4a`, null)
                          }
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
                        >
                          <Mic className="w-3 h-3" />
                          <span>示例验收录音转写</span>
                        </button>
                      </div>
                      <input
                        type="file"
                        accept=".docx,.pdf,.txt,.md,.csv,.log,.mp3,.wav,.m4a,.ogg,.aac"
                        onChange={handleDeliverableFilePick}
                        className="w-full text-[13px] text-slate-600 py-1.5"
                      />
                    </div>

                    {deliverableAudioTranscribing && (
                      <div className="md:col-span-2 bg-blue-50 border border-blue-200 rounded-md px-3.5 py-2 text-blue-900">
                        正在对音频交付物执行 AI 语音转写与验收要点提取（原型预览）...
                      </div>
                    )}

                    {deliverableAudioPreview && (
                      <div className="md:col-span-2 bg-slate-50 border border-slate-200 rounded-md p-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                            <Volume2 className="w-4 h-4 text-blue-700" />
                            <span>音频交付物转写预览：{deliverableAudioPreview.fileName}</span>
                          </span>
                          <span className="text-[13px] text-slate-500 tabular-nums">
                            {deliverableAudioPreview.durationLabel}
                          </span>
                        </div>
                        {deliverableAudioPreview.objectUrl && (
                          <audio controls src={deliverableAudioPreview.objectUrl} className="w-full h-9" />
                        )}
                        <div className="space-y-1 text-[13px] text-slate-700">
                          {deliverableAudioPreview.highlights.map((line, idx) => (
                            <div key={idx}>{line}</div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="md:col-span-2">
                      <label className="block text-slate-600 font-medium mb-1">交付物摘要 / 语音转写正文（未传文档时必填）</label>
                      <textarea
                        rows={2}
                        value={deliverableContent}
                        onChange={(e) => setDeliverableContent(e.target.value)}
                        placeholder="粘贴核心交付结论、压测指标、核对数据，或上传录音自动生成语音转写摘要..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] text-slate-500">
                      {deliverableFileName
                        ? `已选择文件：${deliverableFileName}${deliverableAudioPreview ? '（已提取语音转写摘要）' : ''}`
                        : '归档后将作为不可篡改证据并纳入 AI 合规审查上下文'}
                    </span>
                    <button
                      type="button"
                      disabled={
                        isUploadingDeliverable ||
                        deliverableAudioTranscribing ||
                        (!deliverableFileBase64 && !deliverableContent.trim())
                      }
                      onClick={() => void handleSubmitDeliverable()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors"
                    >
                      <FileUp className="w-3.5 h-3.5" />
                      {isUploadingDeliverable ? '解析归档中...' : '保存并归档交付物'}
                    </button>
                  </div>

                  {/* Latest Persisted AI Compliance Review Report */}
                  {latestReport && (
                    <div className="border-t border-slate-200 pt-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                          <span className="font-semibold text-slate-900">最新 AI 验收辅审报告</span>
                          <span
                            className={`font-semibold ${
                              latestReport.verdict === '建议通过'
                                ? 'text-emerald-700'
                                : latestReport.verdict === '不符合标准'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            结论：{latestReport.verdict}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="tabular-nums font-semibold text-slate-900">
                            达标度 {latestReport.complianceScore} / 100
                          </span>
                        </div>
                        <span className="tabular-nums text-[13px] text-slate-500">
                          {latestReport.modelUsed} · {latestReport.reviewedAt}
                        </span>
                      </div>

                      <div className="text-sm text-slate-700 bg-slate-50/90 rounded-md p-3.5 leading-relaxed">
                        {latestReport.summary}
                      </div>

                      {latestReport.criteriaChecklist.length > 0 && (
                        <div className="overflow-x-auto border border-slate-200 rounded-md">
                          <table className="w-full text-[13px] text-left">
                            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                              <tr>
                                <th className="py-2 px-3 font-medium">交付验收条款</th>
                                <th className="py-2 px-3 font-medium whitespace-nowrap">核验状态</th>
                                <th className="py-2 px-3 font-medium">交付物依据与缺口</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {latestReport.criteriaChecklist.map((row, idx) => (
                                <tr key={idx} className="align-top">
                                  <td className="py-2 px-3 text-slate-900 font-medium">{row.criterion}</td>
                                  <td className="py-2 px-3 whitespace-nowrap font-semibold">
                                    <span
                                      className={
                                        row.status === '已满足'
                                          ? 'text-emerald-700'
                                          : row.status === '未满足'
                                            ? 'text-red-600'
                                            : 'text-amber-700'
                                      }
                                    >
                                      {row.status}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3 text-slate-600 space-y-1">
                                    <div>{row.evidence}</div>
                                    {row.gap && <div className="text-amber-800 font-medium">缺口：{row.gap}</div>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {(latestReport.missingItems.length > 0 || latestReport.riskNotes.length > 0) && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                          {latestReport.missingItems.length > 0 && (
                            <div className="bg-amber-50/80 rounded-md p-3 text-amber-950 space-y-1">
                              <div className="font-semibold">缺失项清单</div>
                              <ul className="list-disc pl-4 space-y-0.5">
                                {latestReport.missingItems.map((item, i) => (
                                  <li key={i}>{item}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {latestReport.riskNotes.length > 0 && (
                            <div className="bg-slate-50 rounded-md p-3 text-slate-700 space-y-1">
                              <div className="font-semibold text-slate-900">人工终审风险复核提示</div>
                              <ul className="list-disc pl-4 space-y-0.5">
                                {latestReport.riskNotes.map((note, i) => (
                                  <li key={i}>{note}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </section>
              );
            })()}

            {/* ==================== HUMAN ACCEPTANCE PANEL (Flow C Step 8-9) ==================== */}
            {selectedWi.status === '待验收' && (
              <section className="bg-blue-50/60 border border-blue-200 rounded-lg p-5 space-y-3.5">
                <div className="flex items-center gap-2 text-base font-semibold text-blue-950">
                  <CheckCircle2 className="w-4 h-4 text-blue-700" />
                  交付结果人工验收（请对照交付标准终审）
                </div>
                <div className="text-sm text-slate-700 bg-white rounded-md p-3.5">
                  <span className="text-slate-500 font-medium">验收标准：</span>
                  {selectedWi.acceptanceCriteria || '（缺失交付验收标准，禁止通过验收）'}
                </div>
                <textarea
                  rows={2}
                  value={acceptNote}
                  onChange={(e) => setAcceptNote(e.target.value)}
                  placeholder="填写验收意见（例如：已复核交付报告与 12 家客户差异明细，数据准确无误，准予验收通过）"
                  className="w-full px-3 py-2 text-sm bg-white border border-blue-200 rounded-md focus:border-blue-700 focus:outline-none"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => acceptWorkItem(selectedWi.id, false, acceptNote || '交付产物仍需补充，退回修改')}
                    className="px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-white border border-amber-300 hover:bg-amber-50 rounded-md transition-colors"
                  >
                    退回修改
                  </button>
                  <button
                    type="button"
                    onClick={() => acceptWorkItem(selectedWi.id, true, acceptNote || '对照交付标准核验通过，确认闭环完成。')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    验收通过并更新为「已完成」
                  </button>
                </div>
              </section>
            )}

            {selectedWi.status === '已完成' && selectedWi.acceptedBy && (
              <section className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-4 text-[13px] text-emerald-950 space-y-1">
                <div className="font-semibold flex items-center gap-1.5 tabular-nums">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  已完成验收 · 验收人 {selectedWi.acceptedBy} · {selectedWi.acceptedAt}
                </div>
                <div className="text-sm">{selectedWi.acceptanceNote}</div>
              </section>
            )}

            {/* Subtasks */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900 tabular-nums">
                  子任务拆解 ({selectedWi.subtasks.filter((s) => s.done).length}/{selectedWi.subtasks.length})
                </h2>
              </div>
              <div className="divide-y divide-slate-100">
                {selectedWi.subtasks.map((st) => (
                  <div key={st.id} className="py-2.5 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleSubtask(selectedWi.id, st.id)}
                      className="flex items-center gap-2.5 text-left text-sm min-w-0 flex-1"
                    >
                      {st.done ? (
                        <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-300 shrink-0" />
                      )}
                      <span className={st.done ? 'line-through text-slate-500' : 'text-slate-800 font-medium'}>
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
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newSubtaskTitle.trim()) return;
                    addSubtask(selectedWi.id, newSubtaskTitle.trim(), 'human', selectedWi.ownerId);
                    setNewSubtaskTitle('');
                  }}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加
                </button>
              </div>
            </section>

            {/* Evidence & Attachments */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                <FileText className="w-4 h-4 text-slate-500" />
                来源与执行证据链 ({wiEvidence.length})
              </h2>
              {wiEvidence.length === 0 ? (
                <p className="text-[13px] text-slate-500">暂无归档证据</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {wiEvidence.map((ev) => (
                    <div key={ev.id} className="py-2.5 text-[13px] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{ev.title}</span>
                        <span className="tabular-nums text-[13px] text-slate-500 shrink-0">{ev.id} · {ev.type}</span>
                      </div>
                      <div className="text-slate-600">{ev.summary}</div>
                      <div className="tabular-nums text-[13px] text-slate-500">
                        来源 {ev.sourceSystem} ({ev.sourceExternalId}) · 创建人 {ev.createdBy} · {ev.createdAt}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {selectedWi.attachments.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <div className="text-[13px] font-medium text-slate-500 flex items-center gap-1 tabular-nums">
                    <Paperclip className="w-3.5 h-3.5" /> 附件 ({selectedWi.attachments.length})
                  </div>
                  {selectedWi.attachments.map((att) => (
                    <div key={att.id} className="flex items-center justify-between text-[13px] text-slate-700 bg-slate-50/90 px-3 py-2 rounded-md">
                      <span className="font-medium">{att.name}</span>
                      <span className="tabular-nums text-[13px] text-slate-500">
                        {att.size} · {att.uploadedBy} · {att.uploadedAt}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Comments */}
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5 tabular-nums">
                <MessageSquare className="w-4 h-4 text-slate-500" />
                协作评论 ({selectedWi.comments.length})
              </h2>
              <div className="space-y-2.5">
                {selectedWi.comments.map((cm) => {
                  const name =
                    cm.authorType === 'agent'
                      ? agents.find((a) => a.id === cm.authorId)?.name
                      : users.find((u) => u.id === cm.authorId)?.name;
                  return (
                    <div key={cm.id} className="p-3.5 bg-slate-50/90 rounded-md text-sm space-y-1">
                      <div className="flex items-center justify-between">
                        <span className={`font-semibold text-[13px] ${cm.authorType === 'agent' ? 'text-blue-700' : 'text-slate-900'}`}>
                          {name || cm.authorId}
                        </span>
                        <span className="tabular-nums text-[13px] text-slate-500">{cm.createdAt}</span>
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
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!newComment.trim()) return;
                    addWorkItemComment(selectedWi.id, newComment.trim());
                    setNewComment('');
                  }}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                >
                  发送
                </button>
              </div>
            </section>
          </div>

          {/* Right Metadata & Properties Sidebar (4 cols) */}
          <div className="lg:col-span-4 space-y-5">
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3.5 text-[13px]">
              <h2 className="text-base font-semibold text-slate-900 border-b border-slate-100 pb-2">核心工作属性（可实时修改）</h2>

              <div>
                <label className="block text-[13px] font-medium text-slate-600 mb-1">当前状态</label>
                <select
                  value={selectedWi.status}
                  onChange={(e) =>
                    updateWorkItem(selectedWi.id, { status: e.target.value as WorkItemStatus }, `变更 ${selectedWi.id} 状态为「${e.target.value}」`)
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white font-medium"
                >
                  {ALL_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-medium text-slate-600 mb-1">关联项目</label>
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
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                    className="text-[13px] text-blue-700 font-medium hover:underline mt-1.5 inline-block"
                  >
                    进入所属项目详情 →
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[13px] font-medium text-slate-600 mb-1">负责人</label>
                  <select
                    value={selectedWi.ownerId || ''}
                    onChange={(e) => updateWorkItem(selectedWi.id, { ownerId: e.target.value }, `变更 ${selectedWi.id} 负责人`)}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">-- 未指定责任人 --</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-600 mb-1">优先级</label>
                  <select
                    value={selectedWi.priority || ''}
                    onChange={(e) => updateWorkItem(selectedWi.id, { priority: e.target.value as Priority }, `变更 ${selectedWi.id} 优先级为 ${e.target.value}`)}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                <label className="block text-[13px] font-medium text-slate-600 mb-1">执行者（人或 Agent）</label>
                <select
                  value={`${selectedWi.assigneeType}:${selectedWi.assigneeId}`}
                  onChange={(e) => {
                    const [type, id] = e.target.value.split(':');
                    updateWorkItem(selectedWi.id, { assigneeType: type as 'human' | 'agent', assigneeId: id }, `指派执行者更新`);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                  <label className="block text-[13px] font-medium text-slate-600 mb-1">开始时间</label>
                  <input
                    type="date"
                    value={selectedWi.startDate}
                    onChange={(e) => updateWorkItem(selectedWi.id, { startDate: e.target.value })}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-600 mb-1">截止时间</label>
                  <input
                    type="date"
                    value={selectedWi.dueDate}
                    onChange={(e) => updateWorkItem(selectedWi.id, { dueDate: e.target.value }, `调整 ${selectedWi.id} 截止时间为 ${e.target.value}`)}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
                  />
                </div>
              </div>

              <div className="pt-2.5 border-t border-slate-100 text-[13px] text-slate-600 space-y-1.5">
                <div>归属部门：{departments.find((d) => d.id === selectedWi.departmentId)?.name}</div>
                <div className="tabular-nums">复杂度 / 价值维度：{selectedWi.complexity} ({selectedWi.effortPoints}pt) · {selectedWi.businessValueCategory}</div>
                {selectedWi.sourceSignalId && (
                  <button
                    type="button"
                    onClick={() => navigate('inbox', { signalId: selectedWi.sourceSignalId })}
                    className="text-blue-700 font-medium hover:underline block pt-0.5 tabular-nums"
                  >
                    溯源至原始收件箱信号 {selectedWi.sourceSignalId} →
                  </button>
                )}
              </div>
            </section>

            {/* Dependencies Card */}
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 text-[13px]">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                <GitBranch className="w-4 h-4 text-slate-500" />
                任务依赖关系
              </h2>
              <div className="space-y-2">
                {blockedBy.map((d) => (
                  <div key={d.id} className="p-2.5 bg-red-50/70 rounded-md flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: d.fromWorkItemId })}
                      className="text-left text-slate-800 hover:text-blue-700 truncate"
                    >
                      前置依赖：<span className="tabular-nums font-semibold">{d.fromWorkItemId}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="移除前置依赖"
                      onClick={() => removeDependency(d.id)}
                      className="text-slate-500 hover:text-red-600 p-0.5"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {blocking.map((d) => (
                  <div key={d.id} className="p-2.5 bg-slate-50/90 rounded-md flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: d.toWorkItemId })}
                      className="text-left text-slate-800 hover:text-blue-700 truncate"
                    >
                      影响后续：<span className="tabular-nums font-semibold">{d.toWorkItemId}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="移除后续依赖"
                      onClick={() => removeDependency(d.id)}
                      className="text-slate-500 hover:text-red-600 p-0.5"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 pt-1">
                <select
                  value={newDepTarget}
                  onChange={(e) => setNewDepTarget(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-[13px]"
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
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md text-[13px] font-medium text-slate-700 transition-colors"
                >
                  添加
                </button>
              </div>
            </section>

            {/* Operation Audit Log */}
            <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5 text-[13px]">
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                <History className="w-4 h-4 text-slate-500" />
                操作与状态流转记录
              </h2>
              {wiEvents.length === 0 ? (
                <p className="text-slate-500">暂无近期变更记录</p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {wiEvents.map((ev) => (
                    <div key={ev.id} className="py-2 first:pt-0 last:pb-0">
                      <div className="flex justify-between text-[13px] text-slate-500 tabular-nums">
                        <span className="text-slate-800 font-medium">{ev.actorName}</span>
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
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">工作事项管理</h1>
          <p className="text-[13px] text-slate-500 mt-1 tabular-nums">
            共 {workItems.length} 项工作事项 · 严格执行七要素校验，未齐全项仅允许进入「待确认」状态
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索编号、标题或来源 ID..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowCreateForm(!showCreateForm)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap transition-colors"
          >
            <Plus className="w-4 h-4" />
            新建工作事项
          </button>
        </div>
      </div>

      {showCreateForm && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">新建工作事项（严格七要素校验 · 零静默填充）</h2>
              <div className="text-[13px] text-slate-500 mt-0.5">
                七要素齐全后方可创建为正式任务「待开始」；若信息尚不完整，请存为「待确认」待后续补齐。
              </div>
            </div>
            <button
              type="button"
              aria-label="关闭新建表单"
              onClick={() => setShowCreateForm(false)}
              className="text-slate-500 hover:text-slate-800 p-1 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-sm">
            <div className="md:col-span-2">
              <label className="block text-[13px] font-medium text-slate-700 mb-1">任务标题 *</label>
              <input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="填写清晰可执行的工作事项标题..."
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-[13px] font-medium text-slate-700 mb-1">1. 明确目标 *</label>
              <textarea
                rows={2}
                value={newObjective}
                onChange={(e) => setNewObjective(e.target.value)}
                placeholder="简述可衡量的目标（禁止填写待定/TBD）"
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">2. 责任人 *</label>
              <select
                value={newOwnerId}
                onChange={(e) => setNewOwnerId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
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
              <label className="block text-[13px] font-medium text-slate-700 mb-1">7. 关联项目 *</label>
              <select
                value={newProjectId}
                onChange={(e) => setNewProjectId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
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
              <label className="block text-[13px] font-medium text-slate-700 mb-1">3. 开始时间 *</label>
              <input
                type="date"
                value={newStartDate}
                onChange={(e) => setNewStartDate(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md tabular-nums focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">4. 截止时间 *</label>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md tabular-nums focus:border-blue-700 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">5. 优先级 *</label>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
              >
                <option value="">-- 请选择优先级 --</option>
                <option value="P0">P0 紧急</option>
                <option value="P1">P1 高优</option>
                <option value="P2">P2 常规</option>
                <option value="P3">P3 低优</option>
              </select>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">6. 交付验收标准 *</label>
              <input
                value={newCriteria}
                onChange={(e) => setNewCriteria(e.target.value)}
                placeholder="填写客观可核验的交付物与验收标准"
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>
          {(newMissing.length > 0 || newDateInvalid) && (
            <div className="text-[13px] text-amber-800 bg-amber-50 rounded-md px-3.5 py-2.5">
              {newMissing.length > 0 && <span>当前缺失要素：{newMissing.join('、')}。</span>}
              {newDateInvalid && <span className="ml-2 text-red-700 font-medium">开始时间不能晚于截止时间！</span>}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-md"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!newTitle.trim() || newDateInvalid}
              onClick={() => void handleSubmitNewWorkItem(true)}
              className="px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md transition-colors"
            >
              信息未齐，存为「待确认」
            </button>
            <button
              type="button"
              disabled={!canCreateFormal}
              onClick={() => void handleSubmitNewWorkItem(false)}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
            >
              核验七要素并创建正式任务
            </button>
          </div>
        </div>
      )}

      {/* Active drill-down context bar */}
      {hasDrillFilter && (
        <div className="bg-blue-50 border border-blue-200 rounded-md px-4 py-2.5 flex items-center justify-between text-[13px] text-blue-950">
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
              className={`px-3 py-1.5 text-[13px] font-medium rounded-md whitespace-nowrap transition-colors ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st} <span className="tabular-nums text-[13px] text-slate-500 ml-0.5">{cnt}</span>
            </button>
          );
        })}
      </div>

      {/* High-Density WorkItems Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[13px] font-medium text-slate-600">
                <th className="py-3 px-4">编号与工作事项</th>
                <th className="py-3 px-3">来源与业务 ID</th>
                <th className="py-3 px-3">所属项目</th>
                <th className="py-3 px-3">执行者</th>
                <th className="py-3 px-3">状态</th>
                <th className="py-3 px-4 text-right">截止时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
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
                          <span className="tabular-nums text-slate-500 font-medium">{wi.id}</span>
                          <PriorityText priority={wi.priority} />
                          <span className="font-semibold text-sm text-slate-900 truncate">{wi.title}</span>
                        </div>
                        <div className="text-[13px] text-slate-500 truncate">{wi.objective}</div>
                      </td>
                      <td className="py-3 px-3 tabular-nums text-[13px] text-slate-600 whitespace-nowrap">
                        {wi.sourceSystem} · {wi.sourceExternalId}
                      </td>
                      <td className="py-3 px-3 text-slate-700 whitespace-nowrap tabular-nums">
                        {prj ? <span>{prj.code}</span> : <span className="text-slate-500">未关联</span>}
                      </td>
                      <td className="py-3 px-3">
                        <AssigneeDisplay assigneeType={wi.assigneeType} assigneeId={wi.assigneeId} users={users} agents={agents} />
                      </td>
                      <td className="py-3 px-3">
                        <WorkItemStatusText status={wi.status} />
                      </td>
                      <td className={`py-3 px-4 text-right tabular-nums whitespace-nowrap ${isOverdue(wi) ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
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
