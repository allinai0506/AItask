import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Pause,
  Play,
  RotateCcw,
  UserCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { simulatedHAFlowRuntime } from '../../runtime/haflowRuntime';
import { useAppStore } from '../../store/useAppStore';

const PIPELINE_STAGES = [
  '1. 接收任务',
  '2. 分析任务',
  '3. 判断拆解',
  '4. 生成子任务',
  '5. 推荐执行者',
  '6. 审批与授权',
  '7. 受控执行',
  '8. 反馈与验收',
];

export function AgentsView() {
  const {
    agents,
    workItems,
    executions,
    departments,
    currentUserId,
    navigate,
    startAgentExecution,
    advanceExecutionStep,
    pauseExecution,
    resumeExecution,
    retryExecution,
    humanTakeoverExecution,
  } = useAppStore();

  const dispatchableTasks = workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消');
  const [selectedTaskId, setSelectedTaskId] = useState<string>(dispatchableTasks[2]?.id || dispatchableTasks[0]?.id || '');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('agt-exec');
  const [planPreview, setPlanPreview] = useState<ReturnType<typeof simulatedHAFlowRuntime.generateExecutionPlan> | null>(null);

  const runningExec = executions.find((e) => e.status === '执行中');

  useEffect(() => {
    if (!runningExec) return;
    const timer = setTimeout(() => {
      advanceExecutionStep(runningExec.id);
    }, 1500);
    return () => clearTimeout(timer);
  }, [runningExec?.id, runningExec?.progressPercent, advanceExecutionStep]);

  const handleGeneratePlan = () => {
    const wi = workItems.find((w) => w.id === selectedTaskId);
    const ag = agents.find((a) => a.id === selectedAgentId);
    if (!wi || !ag) return;
    setPlanPreview(simulatedHAFlowRuntime.generateExecutionPlan(wi, ag));
  };

  const handleLaunch = () => {
    if (!planPreview || !selectedTaskId) return;
    startAgentExecution(selectedTaskId, selectedAgentId, planPreview);
    setPlanPreview(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 tracking-tight">AI Agent 调度中心</h1>
        <p className="text-xs text-slate-500 mt-1">
          7 类企业级协同 Agent · 严格遵循「先拆解计划 → 高风险人工授权 → 过程可观察 → 交付人工验收」治理闭环
        </p>
      </div>

      {/* 8-Stage Orchestration Pipeline Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="text-xs font-semibold text-slate-900 mb-3">标准 Agent 调度流程（HAFlow Runtime 编排规范）</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          {PIPELINE_STAGES.map((stage, idx) => (
            <div
              key={stage}
              className={`px-2.5 py-2 rounded border text-[11px] font-medium text-center ${
                idx === 5
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : idx === 6
                    ? 'bg-indigo-50 border-indigo-200 text-indigo-900'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {stage}
            </div>
          ))}
        </div>
      </section>

      {/* Interactive Dispatch Studio */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">交互式 Agent 任务调度台</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              选择任意未完成工作事项，由拆解/调度 Agent 生成子任务与执行计划，经人工确认授权后实时模拟执行
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">选择待调度工作事项</label>
            <select
              value={selectedTaskId}
              onChange={(e) => {
                setSelectedTaskId(e.target.value);
                setPlanPreview(null);
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              {dispatchableTasks.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.id} · [{w.status}] {w.title}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-4">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">推荐 / 指派 Agent</label>
            <select
              value={selectedAgentId}
              onChange={(e) => {
                setSelectedAgentId(e.target.value);
                setPlanPreview(null);
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.role})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <button
              type="button"
              onClick={handleGeneratePlan}
              className="w-full px-3 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md whitespace-nowrap"
            >
              生成拆解与计划
            </button>
          </div>
        </div>

        {/* Plan Preview & Approval Gate */}
        {planPreview && (
          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded p-3">
              <strong>拆解与执行方案：</strong>
              {planPreview.planSummary}
            </div>

            {planPreview.highRiskWarning && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-950 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>高风险操作授权闸门：</strong>
                  {planPreview.highRiskWarning}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">生成子任务清单</div>
                {planPreview.proposedSubtasks.map((st, idx) => (
                  <div key={idx} className="text-xs text-slate-800 bg-slate-50 px-3 py-2 rounded border border-slate-200/70">
                    0{idx + 1}. {st}
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">预期交付产物</div>
                {planPreview.deliverablePreview.map((d, idx) => (
                  <div key={idx} className="text-xs text-slate-800 bg-slate-50 px-3 py-2 rounded border border-slate-200/70">
                    <div className="font-medium">{d.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{d.summary}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPlanPreview(null)}
                className="px-3 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-md"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleLaunch}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
              >
                <Play className="w-3.5 h-3.5" />
                批准授权并启动模拟执行
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Active & Recent Executions */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">实时执行队列与轨迹 ({executions.length})</h2>
          <span className="text-xs text-slate-500">点击任务编号进入详情页查看完整日志与验收交付物</span>
        </div>
        <div className="divide-y divide-slate-100">
          {executions.map((ex) => {
            const wi = workItems.find((w) => w.id === ex.workItemId);
            const ag = agents.find((a) => a.id === ex.agentId);
            return (
              <div key={ex.id} className="p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono font-semibold text-slate-800">{ex.id}</span>
                      <span>·</span>
                      <span className="text-indigo-700 font-medium">{ag?.name}</span>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: ex.workItemId })}
                        className="font-mono text-blue-600 hover:underline"
                      >
                        {ex.workItemId}
                      </button>
                    </div>
                    <div className="text-sm font-medium text-slate-900 mt-0.5 truncate">{wi?.title || ex.workItemId}</div>
                    <div className="text-xs text-slate-500 mt-0.5">当前步骤：{ex.currentStepTitle}</div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <span
                      className={`font-mono text-xs font-medium ${
                        ex.status === '失败'
                          ? 'text-red-700'
                          : ex.status === '待验收' || ex.status === '已完成'
                            ? 'text-emerald-700'
                            : 'text-indigo-700'
                      }`}
                    >
                      {ex.status} · {ex.progressPercent}%
                    </span>

                    {ex.status === '执行中' && (
                      <>
                        <button
                          type="button"
                          onClick={() => advanceExecutionStep(ex.id)}
                          className="px-2.5 py-1 text-xs font-medium text-white bg-blue-600 rounded"
                        >
                          推进
                        </button>
                        <button
                          type="button"
                          onClick={() => pauseExecution(ex.id)}
                          className="px-2.5 py-1 text-xs text-slate-700 bg-slate-100 rounded inline-flex items-center gap-1"
                        >
                          <Pause className="w-3 h-3" /> 暂停
                        </button>
                      </>
                    )}
                    {ex.status === '已暂停' && (
                      <button
                        type="button"
                        onClick={() => resumeExecution(ex.id)}
                        className="px-2.5 py-1 text-xs text-white bg-blue-600 rounded"
                      >
                        恢复
                      </button>
                    )}
                    {ex.status === '失败' && (
                      <button
                        type="button"
                        onClick={() => retryExecution(ex.id)}
                        className="px-2.5 py-1 text-xs text-white bg-blue-600 rounded inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" /> 重试
                      </button>
                    )}
                    {(ex.status === '失败' || ex.status === '执行中') && (
                      <button
                        type="button"
                        onClick={() => humanTakeoverExecution(ex.id, currentUserId, '从调度中心人工接管')}
                        className="px-2.5 py-1 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded inline-flex items-center gap-1"
                      >
                        <UserCheck className="w-3 h-3" /> 人工接管
                      </button>
                    )}
                    {ex.status === '待验收' && (
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: ex.workItemId })}
                        className="px-3 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3 h-3" /> 进入任务验收
                      </button>
                    )}
                  </div>
                </div>

                <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      ex.status === '失败' ? 'bg-red-600' : ex.status === '待验收' || ex.status === '已完成' ? 'bg-emerald-600' : 'bg-indigo-600'
                    }`}
                    style={{ width: `${ex.progressPercent}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 7 Enterprise Agent Directory */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">企业 Agent 角色目录 (7)</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {agents.map((ag) => {
            const successRate =
              ag.totalExecutions === 0 ? 100 : ((ag.successCount / ag.totalExecutions) * 100).toFixed(1);
            const dept = departments.find((d) => d.id === ag.departmentId);
            return (
              <div key={ag.id} className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Bot className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span className="text-sm font-semibold text-slate-900 truncate">{ag.name}</span>
                    </div>
                    <span
                      className={`text-xs font-medium shrink-0 ${
                        ag.status === '异常'
                          ? 'text-red-700'
                          : ag.status === '运行中'
                            ? 'text-blue-700'
                            : ag.status === '等待审批'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                      }`}
                    >
                      {ag.status}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {ag.code} · {ag.role} · 归属 {dept?.name}
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">{ag.responsibility}</p>
                  <div className="text-[11px] text-slate-500">
                    能力：{ag.capabilities.join(' · ')}
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between font-mono tabular-nums text-slate-600">
                    <span>执行 {ag.totalExecutions} 次</span>
                    <span className="text-emerald-700 font-medium">成功率 {successRate}%</span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>最近执行 {ag.lastExecutedAt.slice(5)}</span>
                    {ag.currentWorkItemId && (
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: ag.currentWorkItemId })}
                        className="text-blue-600 hover:underline inline-flex items-center gap-0.5 font-mono"
                      >
                        {ag.currentWorkItemId} <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
