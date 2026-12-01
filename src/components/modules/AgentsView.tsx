import {
  AlertTriangle,
  BookOpen,
  Bot,
  CheckCircle2,
  GitBranch,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  Users,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DynamicPlanDraft, useAppStore } from '../../store/useAppStore';
import { AssigneeRecommendationResult } from '../../types/domain';
import {
  applyActiveRulesToDagPlan,
  isRuleRelevantToScope,
  matchActiveAgentRules,
} from '../../utils/agentRulesMatcher';
import {
  buildStandardManualDagPlan,
  createManualDagNode,
  WHITELISTED_DAG_TOOLS,
} from '../../utils/dagPlanBuilder';
import { AgentStatusBadge, PriorityBadge } from '../shared/StatusLabels';
import { TaskDagGraph } from '../shared/TaskDagGraph';
import { AgentRulesLearningPanel } from './AgentRulesLearningPanel';

export function AgentsView() {
  const {
    agents,
    agentDistilledRules,
    workItems,
    executions,
    users,
    permissions,
    busyAction,
    llmStatus,
    selectedExecutionId,
    updateWorkItem,
    generateDynamicPlanForWorkItem,
    recommendAssigneesForWorkItem,
    startAgentExecution,
    advanceExecutionStep,
    approveExecutionStep,
    failExecutionStep,
    replanFailedExecution,
    pauseExecution,
    resumeExecution,
    retryExecution,
    humanTakeoverExecution,
    navigate,
    showToast,
  } = useAppStore();
  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');

  const dispatchableWorkItems = workItems.filter(
    (w) => w.status === '待开始' || w.status === '进行中' || w.status === '阻塞'
  );
  const [agentTab, setAgentTab] = useState<'dispatch' | 'rules'>('dispatch');
  const [selectedWorkItemId, setSelectedWorkItemId] = useState(dispatchableWorkItems[0]?.id || workItems[0]?.id || '');
  const [selectedAgentId, setSelectedAgentId] = useState('agt-exec');
  const [planPreview, setPlanPreview] = useState<DynamicPlanDraft | null>(null);
  const [recommendation, setRecommendation] = useState<AssigneeRecommendationResult | null>(null);
  const [selectedExecId, setSelectedExecId] = useState(selectedExecutionId || executions[0]?.id || '');
  const [takeoverUserId, setTakeoverUserId] = useState(users[1]?.id || 'usr-lin');
  const [assigningUserId, setAssigningUserId] = useState<string | null>(null);
  const [highlightedStepId, setHighlightedStepId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedExecutionId && executions.some((e) => e.id === selectedExecutionId)) {
      setSelectedExecId(selectedExecutionId);
      setAgentTab('dispatch');
    }
  }, [selectedExecutionId, executions]);

  const masterAgent = agents.find((a) => a.tier === 'master');
  const skillAgents = agents.filter((a) => a.tier === 'skill');
  const specialistAgents = agents.filter((a) => a.tier !== 'master' && a.tier !== 'skill');
  const activeExec = executions.find((e) => e.id === selectedExecId) || executions[0];
  const selectedWorkItem = workItems.find((w) => w.id === selectedWorkItemId);

  const activeSchedulerRuleCount = useMemo(
    () =>
      agentDistilledRules.filter((r) => r.status === '已发布生效' && isRuleRelevantToScope(r, 'scheduler')).length,
    [agentDistilledRules]
  );

  const matchedSchedulerRules = useMemo(() => {
    if (!selectedWorkItem) return [];
    const combinedText = [
      selectedWorkItem.title,
      selectedWorkItem.objective,
      selectedWorkItem.acceptanceCriteria,
      selectedWorkItem.sourceSystem,
    ].join('\n');
    return matchActiveAgentRules(agentDistilledRules, {
      scope: 'scheduler',
      text: combinedText,
      priority: selectedWorkItem.priority,
      status: selectedWorkItem.status,
    });
  }, [agentDistilledRules, selectedWorkItem]);

  const handleGeneratePlan = async () => {
    if (!selectedWorkItemId) return;
    const plan = await generateDynamicPlanForWorkItem(selectedWorkItemId);
    if (plan) {
      const { plan: guardedPlan, appliedRuleIds } = applyActiveRulesToDagPlan(plan, matchedSchedulerRules);
      setPlanPreview(guardedPlan);
      if (appliedRuleIds.length > 0) {
        showToast(`已自动向 AI DAG 计划挂载生效护栏规则：${appliedRuleIds.join('、')}`, 'info');
      }
    }
  };

  const handleBuildManualDag = () => {
    if (!selectedWorkItem) return;
    const basePlan = buildStandardManualDagPlan(selectedWorkItem, selectedAgentId);
    const { plan: guardedPlan, appliedRuleIds } = applyActiveRulesToDagPlan(basePlan, matchedSchedulerRules);
    setPlanPreview(guardedPlan);
    if (appliedRuleIds.length > 0) {
      showToast(`已基于命中规则 ${appliedRuleIds.join('、')} 为白名单 DAG 自动注入高风险审批护栏`, 'info');
    }
  };

  const handleApplyRulesToCurrentPlan = () => {
    if (!planPreview || matchedSchedulerRules.length === 0) return;
    const { plan: guardedPlan, appliedRuleIds } = applyActiveRulesToDagPlan(planPreview, matchedSchedulerRules);
    setPlanPreview(guardedPlan);
    showToast(`已将 ${appliedRuleIds.join('、')} 规则约束应用至当前 DAG 草案`, 'success');
  };

  const handleMatchAssignee = async () => {
    if (!selectedWorkItemId) return;
    const rec = await recommendAssigneesForWorkItem(selectedWorkItemId);
    if (rec) setRecommendation(rec);
  };

  const handleAssignRecommendedUser = async (userId: string, userName: string) => {
    if (!selectedWorkItemId) return;
    setAssigningUserId(userId);
    try {
      await updateWorkItem(
        selectedWorkItemId,
        { ownerId: userId, assigneeType: 'human', assigneeId: userId },
        `采纳智能选人推荐，将 ${selectedWorkItemId} 责任人/执行人指派为 ${userName}`
      );
    } finally {
      setAssigningUserId(null);
    }
  };

  const handleAuthorizeAndStart = async () => {
    if (!selectedWorkItemId || !planPreview) return;
    const created = await startAgentExecution(selectedWorkItemId, selectedAgentId, planPreview);
    if (created) {
      setSelectedExecId(created.id);
      setPlanPreview(null);
    }
  };

  const updatePlanNodeTitle = (idx: number, title: string) => {
    if (!planPreview) return;
    const nodes = planPreview.planNodes.map((n, i) => (i === idx ? { ...n, title } : n));
    setPlanPreview({ ...planPreview, planNodes: nodes, proposedSubtasks: nodes.map((n) => n.title) });
  };

  const updatePlanNodeMode = (idx: number, mode: 'serial' | 'parallel' | 'conditional') => {
    if (!planPreview) return;
    const nodes = planPreview.planNodes.map((n, i) => (i === idx ? { ...n, executionMode: mode } : n));
    setPlanPreview({ ...planPreview, planNodes: nodes });
  };

  const updatePlanNodeTool = (idx: number, toolName: string) => {
    if (!planPreview) return;
    const meta = WHITELISTED_DAG_TOOLS.find((t) => t.name === toolName);
    const nodes = planPreview.planNodes.map((n, i) =>
      i === idx
        ? {
            ...n,
            toolName: toolName || undefined,
            isHighRisk: meta?.riskLevel === 'high',
            requiresApproval: meta?.riskLevel === 'high',
          }
        : n
    );
    setPlanPreview({ ...planPreview, planNodes: nodes });
  };

  const handleAddPlanNode = () => {
    if (!planPreview || !selectedWorkItem) return;
    const prevId = planPreview.planNodes[planPreview.planNodes.length - 1]?.id;
    const node = createManualDagNode(planPreview.planNodes.length + 1, selectedWorkItem, selectedAgentId, prevId);
    const nodes = [...planPreview.planNodes, node];
    setPlanPreview({ ...planPreview, planNodes: nodes, proposedSubtasks: nodes.map((n) => n.title) });
  };

  const handleRemovePlanNode = (idx: number) => {
    if (!planPreview || planPreview.planNodes.length <= 1) return;
    const removedId = planPreview.planNodes[idx].id;
    const nodes = planPreview.planNodes
      .filter((_, i) => i !== idx)
      .map((n) => ({ ...n, prerequisites: n.prerequisites.filter((p) => p !== removedId) }));
    setPlanPreview({ ...planPreview, planNodes: nodes, proposedSubtasks: nodes.map((n) => n.title) });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">Master Agent & Skill 调度中心</h1>
          <p className="text-[13px] text-slate-500 mt-1">
            全局调度主 Agent 统筹两大核心 Skill（现场信息采集 / 任务调度推进）与 7 类专业 Agent，支持真实 LLM 动态 DAG 拆解、算法选人与失败重规划
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 self-start">
          <div className="inline-flex bg-white border border-slate-200 rounded-md p-1 gap-1">
            <button
              type="button"
              onClick={() => setAgentTab('dispatch')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] rounded-md transition-colors ${
                agentTab === 'dispatch' ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span>Agent 调度与 DAG 工作台</span>
            </button>
            <button
              type="button"
              onClick={() => setAgentTab('rules')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] rounded-md transition-colors ${
                agentTab === 'rules' ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>经验规则沉淀与自学习</span>
            </button>
          </div>
          {llmStatus && (
            <div
              className={`px-3 py-1.5 rounded-md border text-[13px] ${
                llmStatus.configured
                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              模型引擎：{llmStatus.model}（{llmStatus.configured ? '服务端已就绪' : '待配置服务端密钥'}）
            </div>
          )}
        </div>
      </div>

      {agentTab === 'rules' ? (
        <AgentRulesLearningPanel />
      ) : (
        <>
      {/* Tier 1 & Tier 2: Master Agent + 2 Core Skill Agents */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {[masterAgent, ...skillAgents].filter(Boolean).map((ag) => (
          <div key={ag!.id} className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[13px] text-blue-700 font-semibold">
                  {ag!.tier === 'master' ? '主调度器' : '核心技能'} · <span className="tabular-nums">{ag!.code}</span>
                </div>
                <div className="text-base font-semibold text-slate-900 mt-0.5">{ag!.name}</div>
              </div>
              <AgentStatusBadge status={ag!.status} />
            </div>
            <p className="text-[13px] text-slate-600 leading-relaxed">{ag!.responsibility}</p>
            <div className="pt-2 border-t border-slate-100 text-[13px] text-slate-600 space-y-1">
              <div>
                <span className="text-slate-500">输入边界：</span>
                {ag!.inputBoundary || '标准化业务上下文'}
              </div>
              <div>
                <span className="text-slate-500">输出边界：</span>
                {ag!.outputBoundary || '结构化可审计产物'}
              </div>
              <div className="flex items-center justify-between pt-1 tabular-nums text-slate-600">
                <span>累计调度：{ag!.totalExecutions} 次</span>
                <span>成功率：{Math.round((ag!.successCount / Math.max(ag!.totalExecutions, 1)) * 100)}%</span>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Interactive Dynamic DAG Planning + Smart Assignee Matching Workbench */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900">任务调度推进 Skill · 动态 DAG 拆解与智能匹配工作台</h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              严禁固定模板：先核验任务严格七要素，再由真实大模型生成含串行/并行/条件分支的 DAG 计划，并由人工审核修改后授权启动
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-5">
            <label className="block text-[13px] font-medium text-slate-700 mb-1">选择待调度工作事项</label>
            <select
              value={selectedWorkItemId}
              onChange={(e) => {
                setSelectedWorkItemId(e.target.value);
                setPlanPreview(null);
                setRecommendation(null);
              }}
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-md bg-white"
            >
              {dispatchableWorkItems.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.id} [{w.priority}/{w.status}] {w.title}
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-3">
            <label className="block text-[13px] font-medium text-slate-700 mb-1">执行 Agent 角色</label>
            <select
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-md bg-white"
            >
              {specialistAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="lg:col-span-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleMatchAssignee()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
            >
              <Users className="w-3.5 h-3.5" />
              <span>智能选人</span>
            </button>
            <button
              type="button"
              disabled={!selectedWorkItem}
              onClick={handleBuildManualDag}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors"
              title="无需大模型密钥：基于内置白名单 SQLite 工具构建可编辑 DAG 并真实执行"
            >
              <Wrench className="w-3.5 h-3.5 text-blue-700" />
              <span>白名单 DAG</span>
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void handleGeneratePlan()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{busyAction?.startsWith('plan:') ? 'AI 拆解中...' : 'AI 动态 DAG 拆解'}</span>
            </button>
          </div>
        </div>

        {/* Active Distilled Scheduler Guardrail Rules Banner */}
        <div className="border border-slate-200 rounded-md bg-slate-50/80 p-3 space-y-2 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-slate-800">
              <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
              <span>
                已生效调度护栏规则（生效 {activeSchedulerRuleCount} 条 · 命中当前任务{' '}
                {matchedSchedulerRules.length} 条）
              </span>
            </div>
            <div className="flex items-center gap-2">
              {planPreview && matchedSchedulerRules.length > 0 && (
                <button
                  type="button"
                  onClick={handleApplyRulesToCurrentPlan}
                  className="px-2.5 py-1 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded"
                >
                  重算并应用护栏至当前草案
                </button>
              )}
              <button
                type="button"
                onClick={() => setAgentTab('rules')}
                className="text-[13px] font-medium text-blue-700 hover:underline"
              >
                管理/启停规则库 →
              </button>
            </div>
          </div>
          {matchedSchedulerRules.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {matchedSchedulerRules.map((m) => (
                <div
                  key={m.rule.id}
                  className="bg-white border border-blue-200/80 rounded-md px-3 py-2 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                    <span className="tabular-nums font-semibold text-blue-800">{m.rule.id}</span>
                    <span className="font-semibold text-slate-900">{m.rule.title}</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="text-blue-700">
                      命中：{m.matchedKeywords.join(' / ')}
                    </span>
                    {m.requiresApprovalGuard && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-amber-700 font-medium">
                          自动插卡高风险审批
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-[13px] text-slate-600">{m.rule.action}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[13px] text-slate-500">
              当前任务未命中已发布的调度专项拦截规则；若需对当前业务场景加严审批或选人约束，可在「经验规则沉淀与自学习」页审核发布对应规则。
            </div>
          )}
        </div>

        {/* Smart Assignee Match Panel */}
        {recommendation && (
          <div className="rounded-md p-4 bg-slate-50/90 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-slate-900">
                智能责任人匹配算法评估结果（识别所需技能：{recommendation.requiredSkillsDetected.join('、') || '综合能力'}）
              </div>
              {!recommendation.suitable && (
                <span className="text-[13px] font-semibold text-red-600">无合适人员（拒绝随机派单）</span>
              )}
            </div>
            {!recommendation.suitable ? (
              <div className="text-[13px] text-red-700 bg-red-50 rounded-md p-3">
                {recommendation.noSuitableReason}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {recommendation.candidates.slice(0, 3).map((c, idx) => {
                  const isCurrentOwner = selectedWorkItem?.ownerId === c.userId;
                  return (
                    <div key={c.userId} className="bg-white border border-slate-200/80 rounded-md p-3 text-[13px] flex flex-col justify-between gap-2.5">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-900">
                            #{idx + 1} {c.userName}
                          </span>
                          <span className="font-semibold text-blue-700 tabular-nums">{c.totalScore} 分</span>
                        </div>
                        <div className="text-[13px] text-slate-500 tabular-nums">
                          {c.title} · {c.departmentName} · 负载 {c.currentLoadPercent}%
                        </div>
                        <div className="text-[13px] text-slate-600 leading-relaxed">{c.reasons.join('；')}</div>
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <span className="text-[13px] text-slate-500">
                          {isCurrentOwner ? '当前已指派为负责人' : '可一键采纳并落库派发'}
                        </span>
                        <button
                          type="button"
                          disabled={isCurrentOwner || assigningUserId === c.userId}
                          onClick={() => void handleAssignRecommendedUser(c.userId, c.userName)}
                          className={`px-2.5 py-1 text-[13px] font-medium rounded transition-colors ${
                            isCurrentOwner
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                              : 'bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-50'
                          }`}
                        >
                          {isCurrentOwner
                            ? '当前负责人'
                            : assigningUserId === c.userId
                              ? '指派中...'
                              : '一键采纳并指派'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Editable DAG Execution Plan Preview */}
        {planPreview && (
          <div className="bg-blue-50/50 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-blue-950">
                  动态拆解计划草案（人工可编辑节点后再授权启动）
                </div>
                <p className="text-[13px] text-slate-700 mt-0.5">{planPreview.planSummary}</p>
              </div>
              {planPreview.modelUsed && (
                <span className="tabular-nums text-[13px] text-blue-700">模型：{planPreview.modelUsed}</span>
              )}
            </div>

            {planPreview.highRiskWarning && (
              <div className="flex items-center gap-2 text-[13px] text-amber-900 bg-amber-50 rounded-md px-3 py-2">
                <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                <span>高风险授权边界提示：{planPreview.highRiskWarning}</span>
              </div>
            )}

            <TaskDagGraph
              mode="plan"
              planNodes={planPreview.planNodes}
              title="DAG 拓扑执行图预览（随下方编辑实时刷新）"
            />

            <div className="bg-white rounded-md divide-y divide-slate-200/80 overflow-hidden">
              {planPreview.planNodes.map((node, idx) => (
                <div key={node.id} className="p-3.5 space-y-2 text-[13px]">
                  <div className="flex flex-wrap items-center gap-2 justify-between">
                    <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                      <span className="tabular-nums text-slate-500 font-medium">{node.id}</span>
                      <input
                        value={node.title}
                        onChange={(e) => updatePlanNodeTitle(idx, e.target.value)}
                        className="flex-1 px-2.5 py-1 text-sm font-semibold text-slate-900 border border-slate-200 rounded"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <GitBranch className="w-3.5 h-3.5 text-slate-500" />
                      <select
                        value={node.executionMode}
                        onChange={(e) =>
                          updatePlanNodeMode(idx, e.target.value as 'serial' | 'parallel' | 'conditional')
                        }
                        className="text-[13px] border border-slate-200 rounded px-2 py-1 bg-slate-50"
                      >
                        <option value="serial">串行 (serial)</option>
                        <option value="parallel">并行 (parallel)</option>
                        <option value="conditional">条件分支 (conditional)</option>
                      </select>
                      <select
                        value={node.toolName || ''}
                        onChange={(e) => updatePlanNodeTool(idx, e.target.value)}
                        className="text-[13px] tabular-nums border border-slate-200 rounded px-2 py-1 bg-white max-w-[210px]"
                      >
                        <option value="">-- 未绑定工具 --</option>
                        {WHITELISTED_DAG_TOOLS.map((t) => (
                          <option key={t.name} value={t.name}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                      <span className="tabular-nums text-[13px] text-slate-500">
                        {node.startDate} ~ {node.dueDate}
                      </span>
                      {planPreview.planNodes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemovePlanNode(idx)}
                          className="p-1 text-slate-400 hover:text-red-600 rounded"
                          title="删除此步骤"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[13px] text-slate-600">
                    <div>
                      <strong className="text-slate-700">目标：</strong>
                      {node.objective}
                    </div>
                    <div>
                      <strong className="text-slate-700">预期产出：</strong>
                      {node.expectedOutputs}
                    </div>
                    <div>
                      <strong className="text-slate-700">验收标准：</strong>
                      {node.acceptanceCriteria}
                    </div>
                  </div>
                  {(node.prerequisites.length > 0 || node.toolName || node.requiresApproval) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-600">
                      {node.toolName && (
                        <span>
                          绑定白名单工具：<code className="tabular-nums">{node.toolName}</code>
                        </span>
                      )}
                      {node.requiresApproval && <span className="text-amber-700 font-semibold">需高风险审批</span>}
                      {node.prerequisites.length > 0 && (
                        <span className="tabular-nums">前置依赖：{node.prerequisites.join(', ')}</span>
                      )}
                      {node.conditionExpr && (
                        <span>
                          分支条件：<code className="tabular-nums">{node.conditionExpr}</code>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={handleAddPlanNode}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>追加 DAG 节点</span>
              </button>
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPlanPreview(null)}
                className="px-3 py-1.5 text-[13px] text-slate-600 border border-slate-200 bg-white hover:bg-slate-50 rounded-md"
              >
                取消草案
              </button>
              <button
                type="button"
                onClick={() => void handleAuthorizeAndStart()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                <span>审批批准计划并启动执行</span>
              </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Live Execution Observability & Intervention Console */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/60 text-[13px] font-semibold text-slate-800 tabular-nums">
            执行批次台账 ({executions.length})
          </div>
          <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
            {executions.map((ex) => {
              const wi = workItems.find((w) => w.id === ex.workItemId);
              const active = activeExec?.id === ex.id;
              return (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => setSelectedExecId(ex.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[13px] tabular-nums mb-1">
                    <span className="font-semibold text-slate-700">{ex.id}</span>
                    <span
                      className={
                        ex.status === '失败'
                          ? 'text-red-600 font-semibold'
                          : ex.status === '等待执行器' || ex.status === '待审批'
                            ? 'text-amber-700 font-semibold'
                            : ex.status === '已完成' || ex.status === '待验收'
                              ? 'text-emerald-700 font-semibold'
                              : 'text-blue-700 font-semibold'
                      }
                    >
                      {ex.status} · {ex.progressPercent}%
                    </span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 line-clamp-1">
                    {wi ? `${wi.id} ${wi.title}` : ex.workItemId}
                  </div>
                  <div className="text-[13px] text-slate-500 mt-1 line-clamp-1">{ex.currentStepTitle}</div>
                </button>
              );
            })}
          </div>
        </div>

        {activeExec && (
          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-[13px] tabular-nums">
                  <span className="font-semibold text-slate-900">{activeExec.id}</span>
                  <button
                    type="button"
                    onClick={() => navigate('workitems', { workItemId: activeExec.workItemId })}
                    className="text-blue-700 font-medium hover:underline"
                  >
                    关联任务 {activeExec.workItemId}
                  </button>
                  <span className="text-slate-600">进度 {activeExec.progressPercent}%</span>
                  {(activeExec.replanCount || 0) > 0 && (
                    <span className="text-blue-700">已动态重规划 {activeExec.replanCount} 次</span>
                  )}
                  {(activeExec.recoveredCount || 0) > 0 && (
                    <span className="text-emerald-700">重启恢复 {activeExec.recoveredCount} 次</span>
                  )}
                </div>
                <p className="text-[13px] text-slate-600 mt-1">{activeExec.planSummary}</p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {activeExec.status === '执行中' && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction === `advance:${activeExec.id}`}
                      onClick={() => void advanceExecutionStep(activeExec.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>推进当前步骤</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void pauseExecution(activeExec.id, '人工暂停核验')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>暂停</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void failExecutionStep(activeExec.id, '外部 ERP 对账网关返回 504 超时')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] text-red-700 border border-red-200 bg-red-50/50 rounded-md hover:bg-red-50"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>注入步骤失败测试</span>
                    </button>
                  </>
                )}
                {activeExec.status === '已暂停' && (
                  <button
                    type="button"
                    onClick={() => void resumeExecution(activeExec.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>恢复执行</span>
                  </button>
                )}
                {activeExec.status === '等待执行器' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void resumeExecution(activeExec.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-md transition-colors"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>配置就绪后恢复执行</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction === `replan:${activeExec.id}`}
                      onClick={() => void replanFailedExecution(activeExec.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>AI 动态重规划</span>
                    </button>
                  </>
                )}
                {activeExec.status === '失败' && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction === `replan:${activeExec.id}`}
                      onClick={() => void replanFailedExecution(activeExec.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{busyAction === `replan:${activeExec.id}` ? 'AI 重规划中...' : 'AI 失败动态重规划'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void retryExecution(activeExec.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>重试原步骤</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {activeExec.status === '等待执行器' && (
              <div className="bg-amber-50 rounded-md p-3 text-[13px] text-amber-900">
                <strong>等待真实执行器 / 外部连接器：</strong>
                {activeExec.failureReason || '当前步骤所需的工具执行器或外部系统连接尚未配置，系统严格拒绝伪造完成状态。'}
              </div>
            )}

            {activeExec.status === '待审批' && (
              <div className="bg-amber-50 rounded-md p-3 text-[13px] text-amber-900">
                <strong>高风险执行步骤待人工审批：</strong>
                请具备高风险审批权限的负责人核验下方待审批步骤的绑定工具与影响范围后批准或驳回。
              </div>
            )}

            {activeExec.failureReason && activeExec.status !== '等待执行器' && (
              <div className="bg-red-50 rounded-md p-3 text-[13px] text-red-800">
                <strong>异常中断原因：</strong>
                {activeExec.failureReason}
              </div>
            )}

            {/* Visual DAG Execution Topology */}
            <TaskDagGraph
              mode="execution"
              steps={activeExec.steps}
              selectedId={highlightedStepId}
              onSelectNode={(id) => setHighlightedStepId((prev) => (prev === id ? null : id))}
              title="实时执行 DAG 拓扑与状态轨迹（点击节点定位下方步骤详情）"
            />

            {/* Step-by-Step Trace */}
            <div className="divide-y divide-slate-200/80 border-t border-slate-100">
              {activeExec.steps.map((st) => {
                const isSelected = highlightedStepId === st.id || (st.planNodeId && highlightedStepId === st.planNodeId);
                return (
                <div
                  key={st.id}
                  onClick={() => setHighlightedStepId(st.id)}
                  className={`py-3 px-2.5 flex items-start justify-between gap-3 text-[13px] rounded-md cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-blue-50/80 ring-1 ring-blue-300 my-1'
                      : st.status === '已阻断'
                        ? 'bg-rose-50/50 my-1'
                        : st.status === '已跳过'
                          ? 'bg-slate-50/70 my-1'
                          : ''
                  }`}
                >
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums text-slate-500 font-medium">
                        {st.planNodeId || `#${st.stepOrder}`}
                      </span>
                      <span className="font-semibold text-slate-900">{st.title}</span>
                      {st.executionMode && (
                        <span className="text-[13px] text-blue-700 font-medium">{st.executionMode}</span>
                      )}
                      {typeof st.topoLevel === 'number' && (
                        <span className="tabular-nums text-[13px] text-slate-500">L{st.topoLevel}</span>
                      )}
                      {st.toolName && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="tabular-nums text-[13px] text-slate-700 font-medium">
                            {st.toolName}
                          </span>
                        </>
                      )}
                      {st.evidenceId && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="tabular-nums text-[13px] text-emerald-700 font-medium">
                            证据 {st.evidenceId}
                          </span>
                        </>
                      )}
                    </div>
                    {((st.dependsOnStepIds && st.dependsOnStepIds.length > 0) || st.conditionExpr) && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-slate-500">
                        {st.dependsOnStepIds && st.dependsOnStepIds.length > 0 && (
                          <span className="tabular-nums">前置依赖：{st.dependsOnStepIds.join(', ')}</span>
                        )}
                        {st.conditionExpr && (
                          <span>
                            条件：<code className="tabular-nums">{st.conditionExpr}</code>
                          </span>
                        )}
                      </div>
                    )}
                    <p className="text-slate-600">{st.logDetail}</p>
                    {st.blockedByStepIds && st.blockedByStepIds.length > 0 && (
                      <p className="text-rose-700 tabular-nums text-[13px]">
                        依赖阻断来源：{st.blockedByStepIds.join('、')}
                      </p>
                    )}
                    {st.outputSnippet && (
                      <p
                        className={`tabular-nums text-[13px] ${
                          st.status === '失败' || st.status === '已阻断'
                            ? 'text-red-700'
                            : st.status === '等待执行器'
                              ? 'text-amber-700'
                              : st.status === '已跳过'
                                ? 'text-slate-600'
                                : 'text-emerald-700'
                        }`}
                      >
                        {st.outputSnippet}
                      </p>
                    )}
                    {st.errorMessage && st.status !== '已阻断' && (
                      <p className="text-red-700 tabular-nums text-[13px]">
                        [{st.errorCode || 'ERROR'}] {st.errorMessage}
                      </p>
                    )}
                    {st.status === '待审批' && canApproveHighRisk && (
                      <div className="flex items-center gap-2 pt-1.5">
                        <button
                          type="button"
                          disabled={busyAction === `approve:${activeExec.id}:${st.id}`}
                          onClick={() =>
                            void approveExecutionStep(activeExec.id, st.id, true, '核验工具白名单与参数安全，批准执行')
                          }
                          className="px-2.5 py-1 text-[13px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded"
                        >
                          批准高风险步骤
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `approve:${activeExec.id}:${st.id}`}
                          onClick={() =>
                            void approveExecutionStep(activeExec.id, st.id, false, '高风险操作风险未消除，驳回执行')
                          }
                          className="px-2.5 py-1 text-[13px] font-medium text-red-700 border border-red-300 bg-red-50 hover:bg-red-100 rounded"
                        >
                          驳回
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0 tabular-nums text-[13px]">
                    <div
                      className={
                        st.status === '已完成'
                          ? 'text-emerald-700 font-semibold'
                          : st.status === '失败'
                            ? 'text-red-600 font-semibold'
                            : st.status === '已阻断'
                              ? 'text-rose-700 font-semibold'
                              : st.status === '等待执行器' || st.status === '待审批'
                                ? 'text-amber-700 font-semibold'
                                : st.status === '执行中'
                                  ? 'text-blue-700 font-semibold'
                                  : 'text-slate-500'
                      }
                    >
                      {st.status}
                    </div>
                    <div className="text-slate-500 mt-0.5">{st.timestamp}</div>
                    {st.durationMs > 0 && <div className="text-slate-500 mt-0.5">{st.durationMs}ms</div>}
                  </div>
                </div>
                );
              })}
            </div>

            {activeExec.resultSummary && (
              <div className="bg-emerald-50/70 rounded-md p-3.5 space-y-2 text-[13px]">
                <div className="font-semibold text-emerald-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>执行结果总结与交付产物（待人类终审验收）</span>
                </div>
                <p className="text-slate-700 leading-relaxed">{activeExec.resultSummary}</p>
              </div>
            )}

            {/* Human Takeover Strip */}
            {(activeExec.status === '执行中' ||
              activeExec.status === '失败' ||
              activeExec.status === '已暂停' ||
              activeExec.status === '等待执行器' ||
              activeExec.status === '待审批') && (
              <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100 text-[13px]">
                <UserCheck className="w-4 h-4 text-slate-500" />
                <span className="text-slate-600">人工接管：</span>
                <select
                  value={takeoverUserId}
                  onChange={(e) => setTakeoverUserId(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-[13px]"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.title})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void humanTakeoverExecution(activeExec.id, takeoverUserId, '由人工接管并继续推进交付')}
                  className="px-3 py-1.5 text-[13px] font-medium text-slate-800 border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                >
                  确认接管此任务
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 7 Specialist Agents Registry */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="text-base font-semibold text-slate-900 mb-3 flex items-center gap-2">
          <Bot className="w-4 h-4 text-blue-700" />
          <span>7 类专业协同 Agent 职责与权限边界</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {specialistAgents.map((ag) => (
            <div key={ag.id} className="bg-slate-50/80 rounded-md p-3.5 space-y-2 text-[13px]">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900">{ag.name}</div>
                  <div className="text-[13px] tabular-nums text-slate-500">{ag.code}</div>
                </div>
                <AgentStatusBadge status={ag.status} />
              </div>
              <p className="text-[13px] text-slate-600 leading-relaxed line-clamp-3">{ag.responsibility}</p>
              <div className="flex items-center justify-between text-[13px] text-slate-600 pt-1.5 border-t border-slate-200/70 tabular-nums">
                <span>高风险审批：{ag.requiresApprovalForHighRisk ? '强制' : '免审'}</span>
                <span>{ag.totalExecutions} 次</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Keep PriorityBadge reference clean */}
      <span className="hidden">
        <PriorityBadge priority="P1" />
      </span>
        </>
      )}
    </div>
  );
}
