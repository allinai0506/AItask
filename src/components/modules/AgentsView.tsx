import { Bot, CheckCircle2, Pause, Play, Plus, RefreshCw, ShieldAlert, Sparkles, Trash2, UserCheck, Wrench } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DynamicPlanDraft, useAppStore } from '../../store/useAppStore';
import { AssigneeRecommendationResult } from '../../types/domain';
import { applyActiveRulesToDagPlan, isRuleRelevantToScope, matchActiveAgentRules } from '../../utils/agentRulesMatcher';
import { buildStandardManualDagPlan, createManualDagNode, WHITELISTED_DAG_TOOLS } from '../../utils/dagPlanBuilder';
import { PriorityBadge } from '../shared/StatusLabels';
import { TaskDagGraph } from '../shared/TaskDagGraph';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, HelpTip, inputCls, KpiStrip, SectionHeader, selectCls, TabStrip } from '../shared/ui';
import { AgentRulesLearningPanel } from './AgentRulesLearningPanel';

export type AgentViewTab = 'dispatch' | 'rules';

export interface AgentsViewProps {
  embedded?: boolean;
  controlledTab?: AgentViewTab;
  onTabChange?: (tab: AgentViewTab) => void;
}

export function AgentsView({ embedded = false, controlledTab, onTabChange }: AgentsViewProps = {}) {
  const {
    agents, agentDistilledRules, workItems, executions, users, permissions, busyAction, selectedExecutionId,
    updateWorkItem, generateDynamicPlanForWorkItem, recommendAssigneesForWorkItem, startAgentExecution,
    advanceExecutionStep, approveExecutionStep, failExecutionStep, replanFailedExecution,
    pauseExecution, resumeExecution, retryExecution, humanTakeoverExecution, showToast,
  } = useAppStore();

  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');
  const dispatchable = workItems.filter((w) => w.status === '待开始' || w.status === '进行中' || w.status === '阻塞');
  const [internalAgentTab, setInternalAgentTab] = useState<AgentViewTab>('dispatch');
  const agentTab = controlledTab ?? internalAgentTab;
  const setAgentTab = (next: AgentViewTab) => {
    setInternalAgentTab(next);
    onTabChange?.(next);
  };
  const [selectedWorkItemId, setSelectedWorkItemId] = useState(dispatchable[0]?.id || workItems[0]?.id || '');
  const [selectedAgentId, setSelectedAgentId] = useState('agt-exec');
  const [planPreview, setPlanPreview] = useState<DynamicPlanDraft | null>(null);
  const [recommendation, setRecommendation] = useState<AssigneeRecommendationResult | null>(null);
  const [selectedExecId, setSelectedExecId] = useState(selectedExecutionId || executions[0]?.id || '');
  const [takeoverUserId, setTakeoverUserId] = useState(users[1]?.id || 'usr-lin');

  useEffect(() => {
    if (selectedExecutionId && executions.some((e) => e.id === selectedExecutionId)) {
      setSelectedExecId(selectedExecutionId);
      setAgentTab('dispatch');
    }
  }, [selectedExecutionId, executions]);

  const activeExec = executions.find((e) => e.id === selectedExecId) || executions[0];
  const selectedWorkItem = workItems.find((w) => w.id === selectedWorkItemId);
  const activeRuleCount = useMemo(
    () => agentDistilledRules.filter((r) => r.status === '已发布生效' && isRuleRelevantToScope(r, 'scheduler')).length,
    [agentDistilledRules]
  );

  const matchedRules = useMemo(() => {
    if (!selectedWorkItem) return [];
    return matchActiveAgentRules(agentDistilledRules, {
      scope: 'scheduler',
      text: [selectedWorkItem.title, selectedWorkItem.objective, selectedWorkItem.acceptanceCriteria, selectedWorkItem.sourceSystem].join('\n'),
      priority: selectedWorkItem.priority,
      status: selectedWorkItem.status,
    });
  }, [agentDistilledRules, selectedWorkItem]);

  const handleGeneratePlan = async () => {
    if (!selectedWorkItemId) return;
    const plan = await generateDynamicPlanForWorkItem(selectedWorkItemId);
    if (plan) {
      const { plan: guarded, appliedRuleIds } = applyActiveRulesToDagPlan(plan, matchedRules);
      setPlanPreview(guarded);
      if (appliedRuleIds.length) showToast(`已挂载护栏规则：${appliedRuleIds.join('、')}`, 'info');
    }
  };

  const handleBuildManual = () => {
    if (!selectedWorkItem) return;
    const { plan: guarded } = applyActiveRulesToDagPlan(buildStandardManualDagPlan(selectedWorkItem, selectedAgentId), matchedRules);
    setPlanPreview(guarded);
  };

  const handleAuthorizeAndStart = async () => {
    if (!selectedWorkItemId || !planPreview) return;
    const created = await startAgentExecution(selectedWorkItemId, selectedAgentId, planPreview);
    if (created) {
      setSelectedExecId(created.id);
      setPlanPreview(null);
    }
  };

  const updateNode = (idx: number, patch: Record<string, unknown>) => {
    if (!planPreview) return;
    const nodes = planPreview.planNodes.map((n, i) => (i === idx ? { ...n, ...patch } : n));
    setPlanPreview({ ...planPreview, planNodes: nodes, proposedSubtasks: nodes.map((n) => n.title) });
  };

  return (
    <div className="space-y-4">
      {!embedded && (
        <SectionHeader
          title="任务调度中心与智能体执行引擎"
          subtitle="AI / 白名单执行步骤编排、高风险步骤审批、暂停接管与规则护栏学习"
          icon={<Bot className="w-5 h-5 text-blue-700" />}
          actions={
            <TabStrip
              tabs={[
                {
                  id: 'dispatch' as const,
                  label: '执行步骤编排',
                  count: executions.length,
                  tooltip: '将复杂任务拆解为带先后顺序和并行关系的执行步骤，按依赖自动推进并在高风险动作前拦截等待人工审批。',
                },
                { id: 'rules' as const, label: '护栏规则学习', count: activeRuleCount },
              ]}
              active={agentTab}
              onChange={setAgentTab}
            />
          }
        />
      )}

      {(!embedded || agentTab === 'dispatch') && (
        <KpiStrip
          items={[
            { label: '注册智能体', value: agents.length },
            { label: '执行实例', value: executions.length, tone: 'text-blue-700' },
            { label: '待审批/暂停', value: executions.filter((e) => e.status === '待审批' || e.status === '已暂停').length, tone: 'text-amber-700' },
            { label: '生效护栏规则', value: activeRuleCount },
          ]}
        />
      )}

      {agentTab === 'rules' ? (
        <AgentRulesLearningPanel />
      ) : (
        <div className="space-y-5">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900">新建智能体执行方案</div>
              <HelpTip
                title="什么是执行步骤方案？"
                content="把复杂任务拆成带先后顺序和并行关系的多个执行步骤，按依赖自动推进，高风险步骤默认暂停等待人工审批。"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <select value={selectedWorkItemId} onChange={(e) => { setSelectedWorkItemId(e.target.value); setPlanPreview(null); }} className={selectCls}>
                {workItems.map((w) => <option key={w.id} value={w.id}>[{w.priority}] {w.title} ({w.status})</option>)}
              </select>
              <select value={selectedAgentId} onChange={(e) => setSelectedAgentId(e.target.value)} className={selectCls}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.tier})</option>)}
              </select>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={Boolean(busyAction)} onClick={() => void handleGeneratePlan()} className={btnPrimary}>
                  <Sparkles className="w-4 h-4" />
                  <span>AI 拆解执行步骤</span>
                  <HelpTip
                    invert
                    title="AI 自动拆解执行步骤"
                    content="按白名单工具与当前护栏规则自动生成带先后依赖与并行关系的执行步骤方案；高风险步骤默认暂停等待人工放行。"
                  />
                </button>
                <button type="button" onClick={handleBuildManual} className={btnSecondary}>
                  <Wrench className="w-4 h-4" /> 白名单模板
                </button>
                <button type="button" disabled={Boolean(busyAction)} onClick={async () => { const r = await recommendAssigneesForWorkItem(selectedWorkItemId); if (r) setRecommendation(r); }} className={btnSecondary}>
                  <UserCheck className="w-4 h-4" /> 智能选人
                </button>
              </div>
            </div>

            {recommendation && (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
                <div className="text-xs font-semibold text-slate-700">推荐责任人（点击采纳指派）</div>
                <div className="flex flex-wrap gap-2">
                  {recommendation.candidates.map((rec) => (
                    <button
                      key={rec.userId}
                      type="button"
                      onClick={() => void updateWorkItem(selectedWorkItemId, { ownerId: rec.userId, assigneeType: 'human', assigneeId: rec.userId }, `智能选人指派给 ${rec.userName}`)}
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded hover:border-blue-400 cursor-pointer"
                    >
                      {rec.userName} · 匹配 {rec.totalScore}分
                    </button>
                  ))}
                </div>
              </div>
            )}

            {planPreview && (
              <div className="border border-blue-200 bg-blue-50/30 rounded-md p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-900">执行步骤草案预览（共 {planPreview.planNodes.length} 步）</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => selectedWorkItem && setPlanPreview({
                        ...planPreview,
                        planNodes: [...planPreview.planNodes, createManualDagNode(planPreview.planNodes.length + 1, selectedWorkItem, selectedAgentId, planPreview.planNodes.at(-1)?.id)],
                      })}
                      className={btnSecondary}
                    >
                      <Plus className="w-3.5 h-3.5" /> 加步骤
                    </button>
                    <button type="button" disabled={Boolean(busyAction)} onClick={() => void handleAuthorizeAndStart()} className={btnPrimary}>
                      <Play className="w-4 h-4" /> 授权启动执行
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  {planPreview.planNodes.map((n, idx) => (
                    <div key={n.id} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-white border border-slate-200 rounded p-2">
                      <input value={n.title} onChange={(e) => updateNode(idx, { title: e.target.value })} className={inputCls + ' md:col-span-5'} />
                      <select value={n.executionMode || 'serial'} onChange={(e) => updateNode(idx, { executionMode: e.target.value })} className={selectCls + ' md:col-span-2'}>
                        <option value="serial">串行</option>
                        <option value="parallel">并行</option>
                        <option value="conditional">条件</option>
                      </select>
                      <select
                        value={n.toolName || ''}
                        onChange={(e) => {
                          const meta = WHITELISTED_DAG_TOOLS.find((t) => t.name === e.target.value);
                          updateNode(idx, { toolName: e.target.value || undefined, isHighRisk: meta?.riskLevel === 'high', requiresApproval: meta?.riskLevel === 'high' });
                        }}
                        className={selectCls + ' md:col-span-4'}
                      >
                        <option value="">无外部工具</option>
                        {WHITELISTED_DAG_TOOLS.map((t) => <option key={t.name} value={t.name}>{t.label} ({t.riskLevel})</option>)}
                      </select>
                      <button
                        type="button"
                        onClick={() => setPlanPreview({ ...planPreview, planNodes: planPreview.planNodes.filter((_, i) => i !== idx) })}
                        className={btnDanger + ' md:col-span-1'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Card className="lg:col-span-4 divide-y divide-slate-100 overflow-hidden">
              <div className="px-4 py-3 text-sm font-semibold text-slate-900">执行实例（{executions.length}）</div>
              {executions.length === 0 ? (
                <div className="p-4"><EmptyBox title="暂无执行实例" /></div>
              ) : executions.map((ex) => {
                const wi = workItems.find((w) => w.id === ex.workItemId);
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSelectedExecId(ex.id)}
                    className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${activeExec?.id === ex.id ? 'bg-blue-50/60' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded">{ex.status}</span>
                      {wi && <PriorityBadge priority={wi.priority} />}
                    </div>
                    <div className="text-sm font-medium text-slate-900 truncate mt-1">{wi?.title || ex.workItemId}</div>
                    <div className="text-xs text-slate-400 mt-0.5">{ex.id} · {ex.steps.length} 步骤</div>
                  </button>
                );
              })}
            </Card>

            <Card className="lg:col-span-8 p-4 space-y-4">
              {!activeExec ? (
                <EmptyBox title="请选择一个执行实例" />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded">{activeExec.status}</span>
                      <span className="text-sm font-semibold text-slate-900">{activeExec.id}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button type="button" disabled={Boolean(busyAction)} onClick={() => void advanceExecutionStep(activeExec.id)} className={btnPrimary}><Play className="w-3.5 h-3.5" /> 推进下一步</button>
                      {activeExec.status === '已暂停' ? (
                        <button type="button" onClick={() => void resumeExecution(activeExec.id)} className={btnSecondary}>恢复</button>
                      ) : (
                        <button type="button" onClick={() => void pauseExecution(activeExec.id)} className={btnSecondary}><Pause className="w-3.5 h-3.5" /> 暂停</button>
                      )}
                      <button type="button" onClick={() => void retryExecution(activeExec.id)} className={btnSecondary}><RefreshCw className="w-3.5 h-3.5" /> 重试</button>
                      <button type="button" onClick={() => void replanFailedExecution(activeExec.id)} className={btnSecondary}>AI 重规划</button>
                    </div>
                  </div>

                  <TaskDagGraph steps={activeExec.steps} />

                  <div className="space-y-2">
                    {activeExec.steps.map((st) => (
                      <div key={st.id} className="border border-slate-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900">{st.title}</div>
                          <div className="text-xs text-slate-500">状态：{st.status}{st.toolName ? ` · 工具：${st.toolName}` : ''}{st.outputSnippet ? ` · ${st.outputSnippet}` : ''}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {st.status === '待审批' && canApproveHighRisk && (
                            <button type="button" onClick={() => void approveExecutionStep(activeExec.id, st.id, true)} className={btnPrimary}>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>审批放行</span>
                              <HelpTip
                                invert
                                title="批准放行高风险步骤"
                                content="确认该步骤参数与影响范围无误后放行继续执行，审批记录写入不可篡改审计日志。"
                              />
                            </button>
                          )}
                          {(st.status === '执行中' || st.status === '待执行') && (
                            <button type="button" onClick={() => void failExecutionStep(activeExec.id, '模拟步骤异常')} className={btnDanger}>
                              <ShieldAlert className="w-3.5 h-3.5" />
                              <span>标记失败</span>
                              <HelpTip
                                tone="caution"
                                title="注意 · 标记步骤执行失败"
                                content="将当前步骤置为失败状态以中断后续依赖节点，可用于异常处理演练或触发 AI 重规划与人工接管。"
                              />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-600">人工接管指派：</span>
                    <select value={takeoverUserId} onChange={(e) => setTakeoverUserId(e.target.value)} className={selectCls + ' text-xs'}>
                      {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}
                    </select>
                    <button type="button" onClick={() => void humanTakeoverExecution(activeExec.id, takeoverUserId, '人工接管')} className={btnSecondary}>人工接管</button>
                  </div>
                </>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
