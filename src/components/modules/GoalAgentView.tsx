import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  GitBranch,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import {
  EnterpriseSkillInfo,
  GoalAgentFocusArea,
  GoalAgentMission,
  GoalAgentProposedAction,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';

const FOCUS_AREAS: GoalAgentFocusArea[] = [
  '采购与合同体检',
  '跨系统异常排查',
  '招投标合规筹备',
  '综合经营专项',
];

const PRESET_GOALS: Array<{ label: string; focusArea: GoalAgentFocusArea; goalText: string }> = [
  {
    label: '本月采购项目全面体检',
    focusArea: '采购与合同体检',
    goalText:
      '帮我检查一下本月所有正在执行的采购项目，找出存在合同风险、付款异常和进度延期的项目，并给我一份带证据依据的处理建议和待批整改动作。',
  },
  {
    label: '核查高风险合同与踩坑供应商',
    focusArea: '采购与合同体检',
    goalText:
      '核查近期所有待处理的高风险合同审查记录，识别对应供应商的历史踩坑档案并对照企业现行付款红线制度，提出暂停用印或修订条款建议。',
  },
  {
    label: '梳理逾期阻塞与未落地跨系统信号',
    focusArea: '跨系统异常排查',
    goalText:
      '跨系统排查当前所有逾期、阻塞任务以及外部系统尚未转化为待办的紧急信号，找出卡点原因并准备督办与整改动作。',
  },
];

function downloadMarkdown(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function GoalAgentView() {
  const navigate = useAppStore((s) => s.navigate);
  const users = useAppStore((s) => s.users);
  const projects = useAppStore((s) => s.projects);
  const pendingGoalPrompt = useAppStore((s) => s.pendingGoalPrompt);
  const setPendingGoalPrompt = useAppStore((s) => s.setPendingGoalPrompt);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [skills, setSkills] = useState<EnterpriseSkillInfo[]>([]);
  const [boundaryNote, setBoundaryNote] = useState('');
  const [missions, setMissions] = useState<GoalAgentMission[]>([]);
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [showSkillsDrawer, setShowSkillsDrawer] = useState(false);

  // Command composer
  const [goalText, setGoalText] = useState('');
  const [focusArea, setFocusArea] = useState<GoalAgentFocusArea>('采购与合同体检');

  useEffect(() => {
    if (pendingGoalPrompt && pendingGoalPrompt.trim()) {
      setGoalText(pendingGoalPrompt.trim());
      setPendingGoalPrompt(null);
    }
  }, [pendingGoalPrompt, setPendingGoalPrompt]);

  // Human-in-the-loop approval modal for create_workitem_todo actions
  const [approveModal, setApproveModal] = useState<{
    missionId: string;
    action: GoalAgentProposedAction;
  } | null>(null);
  const [todoOwnerId, setTodoOwnerId] = useState('');
  const [todoProjectId, setTodoProjectId] = useState('');
  const [todoStartDate, setTodoStartDate] = useState('');
  const [todoDueDate, setTodoDueDate] = useState('');

  const showSuccess = (text: string) => setNotice({ type: 'success', text });
  const showError = (err: unknown) => {
    const msg =
      err instanceof ApiRequestError
        ? err.message
        : err instanceof Error
          ? err.message
          : '操作失败，请稍后重试';
    setNotice({ type: 'error', text: msg });
  };

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const [skillResp, missionResp] = await Promise.all([
        apiRequest<{
          skills: EnterpriseSkillInfo[];
          connectorBoundary: { boundaryNote: string };
        }>('/goal-agent/skills'),
        apiRequest<{ missions: GoalAgentMission[] }>('/goal-agent/missions'),
      ]);
      setSkills(skillResp.skills || []);
      setBoundaryNote(skillResp.connectorBoundary?.boundaryNote || '');
      const list = missionResp.missions || [];
      setMissions(list);
      setSelectedMissionId((prev) => (prev && list.some((m) => m.id === prev) ? prev : list[0]?.id || null));
    } catch (err) {
      if (!opts?.silent) showError(err);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const activeMission = missions.find((m) => m.id === selectedMissionId) || null;

  const handleRunMission = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = goalText.trim();
    if (trimmed.length < 6) {
      showError(new Error('请输入清晰的企业业务目标（至少 6 个字）'));
      return;
    }
    setBusyKey('run-mission');
    setNotice(null);
    try {
      const created = await apiRequest<GoalAgentMission>('/goal-agent/missions/run', {
        method: 'POST',
        body: { goalText: trimmed, focusArea },
      });
      setGoalText('');
      await loadAll();
      setSelectedMissionId(created.id);
      showSuccess(
        `自主排查完成：智能体共执行 ${created.steps.length} 轮业务技能调用，产出 ${created.findings.length} 项带证据发现与 ${created.proposedActions.length} 项待批准动作`
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const executeActionDecision = async (params: {
    missionId: string;
    actionId: string;
    decision: 'approve' | 'reject';
    ownerId?: string;
    projectId?: string;
    startDate?: string;
    dueDate?: string;
  }) => {
    setBusyKey(`act-${params.actionId}`);
    setNotice(null);
    try {
      const res = await apiRequest<{
        action: GoalAgentProposedAction;
        sevenElementsComplete?: boolean;
        missingFields?: string[];
      }>(
        `/goal-agent/missions/${encodeURIComponent(params.missionId)}/actions/${encodeURIComponent(params.actionId)}/decide`,
        {
          method: 'POST',
          body: {
            decision: params.decision,
            ownerId: params.ownerId || undefined,
            projectId: params.projectId || undefined,
            startDate: params.startDate || undefined,
            dueDate: params.dueDate || undefined,
          },
        }
      );
      setApproveModal(null);
      await loadAll();
      if (params.decision === 'reject') {
        showSuccess(`已驳回动作提案「${res.action.title}」`);
      } else if (res.action.status === '待配置外部连接器') {
        showSuccess(`已核准该预警动作，但${res.action.executionNote}`);
      } else {
        showSuccess(`已批准执行：${res.action.executionNote || res.action.title}`);
      }
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmTodoApproval = async (e: FormEvent) => {
    e.preventDefault();
    if (!approveModal) return;
    await executeActionDecision({
      missionId: approveModal.missionId,
      actionId: approveModal.action.id,
      decision: 'approve',
      ownerId: todoOwnerId,
      projectId: todoProjectId,
      startDate: todoStartDate,
      dueDate: todoDueDate,
    });
  };

  const pendingActionCount = missions.reduce(
    (sum, m) => sum + m.proposedActions.filter((a) => a.status === '待批准').length,
    0
  );

  return (
    <div className="space-y-5">
      {/* Top Goal Command Center */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-blue-600 shrink-0" />
              <h2 className="text-lg font-semibold text-slate-900">目标驱动自主智能体指挥台</h2>
            </div>
            <p className="text-[13px] text-slate-600">
              输入一句业务目标，智能体将自主规划、多轮调用企业业务技能（跨系统对账 / 知识库与别名档案 / 合规审查）、根据新发现动态追加排查，并把高风险执行动作交由人工一键批准。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSkillsDrawer((v) => !v)}
              aria-expanded={showSkillsDrawer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <Wrench className="w-4 h-4 text-blue-600" />
              已授权企业技能池 ({skills.length})
              {showSkillsDrawer ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Collapsible Registered Enterprise Skills Catalog */}
        {showSkillsDrawer && (
          <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-slate-900">
                服务端受控白名单业务技能（含系统内置与企业自建技能，严格遵循角色权限与治理策略）
              </div>
              <div className="flex items-center gap-3 text-[13px]">
                <span className="text-slate-600 tabular-nums">待人工批准动作合计：{pendingActionCount} 项</span>
                <button
                  type="button"
                  onClick={() => navigate('admincenter')}
                  className="font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap cursor-pointer"
                >
                  前往技能工厂配置 →
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {skills.map((sk) => (
                <div key={sk.name} className="bg-white border border-slate-200 rounded-md p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="font-semibold text-slate-900 truncate">{sk.displayName}</span>
                    <span
                      className={
                        sk.requiresHumanApproval
                          ? 'text-rose-700 font-medium shrink-0'
                          : sk.source === 'custom'
                            ? 'text-blue-700 font-medium shrink-0'
                            : 'text-emerald-700 font-medium shrink-0'
                      }
                    >
                      {sk.requiresHumanApproval
                        ? '高风险 · 批后执行'
                        : sk.source === 'custom'
                          ? '企业自建'
                          : sk.category}
                    </span>
                  </div>
                  <p className="text-[13px] text-slate-600 leading-relaxed">{sk.description}</p>
                </div>
              ))}
            </div>
            {boundaryNote && (
              <div className="text-[13px] text-slate-600 pt-1 border-t border-slate-200">{boundaryNote}</div>
            )}
          </div>
        )}

        {/* Goal Command Form */}
        <form onSubmit={handleRunMission} className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-medium text-slate-700">快速填入高管典型目标：</span>
            {PRESET_GOALS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setFocusArea(preset.focusArea);
                  setGoalText(preset.goalText);
                }}
                className="px-3 py-1 text-[13px] text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <select
              aria-label="选择专项领域"
              value={focusArea}
              onChange={(e) => setFocusArea(e.target.value as GoalAgentFocusArea)}
              className="sm:w-44 px-3 py-2.5 text-[13px] border border-slate-300 rounded-md bg-white text-slate-800"
            >
              {FOCUS_AREAS.map((area) => (
                <option key={area} value={area}>
                  {area}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleRunMission();
                }
              }}
              placeholder="输入一句管理目标，例如：帮我检查本月所有在执行采购项目，找出合同风险、付款异常和进度延期并给出处理建议..."
              className="flex-1 px-3.5 py-2.5 text-[13px] border border-slate-300 rounded-md bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={busyKey === 'run-mission'}
              className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Play className="w-4 h-4" />
              {busyKey === 'run-mission' ? '多轮自主排查中...' : '下达目标并自主执行'}
            </button>
          </div>
        </form>
      </section>

      {/* Inline Feedback Banner */}
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          aria-live={notice.type === 'error' ? 'assertive' : 'polite'}
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-md border text-[13px] ${
            notice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Split View: Mission History + Autonomous Trace / Report / Approvals */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[540px]">
        {/* Left List */}
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 p-4 space-y-2.5">
          <div className="text-[13px] font-semibold text-slate-800">目标执行记录 ({missions.length})</div>
          {missions.length === 0 ? (
            <div className="text-[13px] text-slate-500 py-10 text-center border border-dashed border-slate-300 rounded-md bg-white">
              暂无自主排查记录，请在上方下达第一条企业目标。
            </div>
          ) : (
            <div className="space-y-2">
              {missions.map((m) => {
                const selected = m.id === selectedMissionId;
                const pendingCnt = m.proposedActions.filter((a) => a.status === '待批准').length;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMissionId(m.id)}
                    className={`w-full text-left p-3.5 rounded-md border transition-colors cursor-pointer space-y-1.5 cv-auto ${
                      selected
                        ? 'bg-white border-blue-500 ring-1 ring-blue-100'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[13px] font-semibold text-slate-900 line-clamp-2">
                        {m.goalText}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                      <span className="text-slate-600">{m.focusArea}</span>
                      <span className="text-slate-500">{m.steps.length} 轮调用</span>
                      {pendingCnt > 0 ? (
                        <span className="text-amber-700 font-medium">待批准 {pendingCnt} 项</span>
                      ) : (
                        <span className="text-emerald-700 font-medium">{m.status}</span>
                      )}
                    </div>
                    <div className="text-[13px] text-slate-400">
                      {m.createdAt} · {m.createdBy}
                      {m.dataOrigin === 'seed_demo' ? ' · 演示示例' : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail */}
        <div className="lg:col-span-8 p-5 space-y-5">
          {!activeMission ? (
            <div className="py-16 text-center text-[13px] text-slate-500">
              请从左侧选择一条目标记录查看智能体自主规划轨迹与待批动作。
            </div>
          ) : (
            <>
              {/* Mission Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200">
                <div className="space-y-1 flex-1 min-w-[260px]">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="font-medium text-blue-700">{activeMission.focusArea}</span>
                    <span className="text-slate-400">·</span>
                    <span
                      className={
                        activeMission.status === '待人工批准动作'
                          ? 'text-amber-800 font-semibold'
                          : 'text-emerald-700 font-semibold'
                      }
                    >
                      {activeMission.status}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900">{activeMission.goalText}</h3>
                  <p className="text-[13px] text-slate-600">{activeMission.planSummary}</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadMarkdown(
                      `${activeMission.focusArea}-自主研判专报.md`,
                      activeMission.executiveReport
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer shrink-0"
                >
                  <Download className="w-4 h-4" />
                  导出研判专报
                </button>
              </div>

              {/* Honest Connector Boundary Notice */}
              {activeMission.connectorBoundaryNote && (
                <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-[13px] text-slate-600">
                  {activeMission.connectorBoundaryNote}
                </div>
              )}

              {/* Section 1: Autonomous Plan -> Execute Skill -> Observe -> Replan Trace */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-900">
                  <GitBranch className="w-4 h-4 text-blue-600" />
                  自主思考、技能调用与动态重规划轨迹（共 {activeMission.steps.length} 轮）
                </div>
                <div className="space-y-2.5">
                  {activeMission.steps.map((step) => (
                    <div
                      key={step.round}
                      className="border border-slate-200 rounded-md p-3.5 bg-white space-y-2 cv-auto"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            第 {step.round} 轮 · {step.skillDisplayName}
                          </span>
                          <span
                            className={
                              step.status === 'succeeded'
                                ? 'text-emerald-700 font-medium'
                                : 'text-rose-700 font-medium'
                            }
                          >
                            [{step.status === 'succeeded' ? '已获取证据' : '调用受限'}]
                          </span>
                        </div>
                        <span className="text-slate-500">
                          命中证据 {step.evidenceCount} 项 · 耗时 {step.durationMs}ms
                        </span>
                      </div>

                      {step.replanReason && (
                        <div className="bg-blue-50 border border-blue-200 rounded px-3 py-1.5 text-[13px] text-blue-900">
                          <span className="font-semibold">动态重规划触发：</span>
                          {step.replanReason}
                        </div>
                      )}

                      <div className="text-[13px] text-slate-700">
                        <span className="font-medium text-slate-900">决策思路：</span>
                        {step.thought}
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded px-3 py-2 text-[13px] text-slate-800">
                        <span className="font-medium text-slate-900">真实观察结果：</span>
                        {step.observationSummary}
                      </div>

                      {step.evidenceRefs.length > 0 && (
                        <div className="text-[13px] text-slate-500">
                          关联依据：{step.evidenceRefs.join(' ｜ ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Section 2: Evidence-Backed Findings */}
              {activeMission.findings.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-900">
                    <Compass className="w-4 h-4 text-blue-600" />
                    跨系统证据研判结论（{activeMission.findings.length} 项）
                  </div>
                  <div className="space-y-2.5">
                    {activeMission.findings.map((f) => {
                      const sevStyle =
                        f.severity === '高'
                          ? 'text-rose-700 bg-rose-50 border-rose-200'
                          : f.severity === '中'
                            ? 'text-amber-800 bg-amber-50 border-amber-200'
                            : 'text-blue-700 bg-blue-50 border-blue-200';
                      return (
                        <div key={f.id} className="border border-slate-200 rounded-md p-4 space-y-2 bg-white">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`px-2 py-0.5 text-[13px] font-medium border rounded ${sevStyle}`}>
                              {f.severity}风险
                            </span>
                            <span className="text-[13px] text-slate-500">{f.category}</span>
                            <h4 className="text-[14px] font-semibold text-slate-900">{f.title}</h4>
                          </div>
                          <div className="text-[13px] text-slate-700 leading-relaxed">
                            <span className="font-medium text-slate-900">证据依据：</span>
                            {f.evidenceSummary}
                          </div>
                          <div className="text-[13px] text-slate-800 leading-relaxed">
                            <span className="font-medium text-slate-900">建议措施：</span>
                            {f.recommendation}
                          </div>
                          {f.sources.length > 0 && (
                            <div className="text-[13px] text-slate-500">
                              数据来源：{f.sources.join(' / ')}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Section 3: Human-in-the-Loop Pending Actions */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-[14px] font-semibold text-slate-900">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  待人工批准执行动作台（高风险动作必须经人工确认后方可执行）
                </div>
                {activeMission.proposedActions.length === 0 ? (
                  <div className="text-[13px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md p-4">
                    本次排查未生成需人工审批的变更或外发动作。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeMission.proposedActions.map((act) => {
                      const isPending = act.status === '待批准';
                      return (
                        <div
                          key={act.id}
                          className={`border rounded-md p-4 space-y-2.5 ${
                            isPending ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200 bg-slate-50/70'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="space-y-1 flex-1 min-w-[240px]">
                              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                                <span className="font-semibold text-slate-900">{act.title}</span>
                                <span
                                  className={`font-medium ${
                                    act.status === '已批准执行'
                                      ? 'text-emerald-700'
                                      : act.status === '待批准'
                                        ? 'text-amber-800'
                                        : act.status === '待配置外部连接器'
                                          ? 'text-blue-700'
                                          : 'text-slate-500'
                                  }`}
                                >
                                  [{act.status}]
                                </span>
                              </div>
                              <p className="text-[13px] text-slate-700 leading-relaxed">{act.detail}</p>
                            </div>

                            {isPending && (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  disabled={busyKey === `act-${act.id}`}
                                  onClick={() => {
                                    if (act.actionType === 'create_workitem_todo') {
                                      setApproveModal({ missionId: activeMission.id, action: act });
                                    } else {
                                      void executeActionDecision({
                                        missionId: activeMission.id,
                                        actionId: act.id,
                                        decision: 'approve',
                                      });
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-3.5 py-1.5 text-[13px] font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                  批准执行
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `act-${act.id}`}
                                  onClick={() =>
                                    void executeActionDecision({
                                      missionId: activeMission.id,
                                      actionId: act.id,
                                      decision: 'reject',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <XCircle className="w-4 h-4" />
                                  驳回
                                </button>
                              </div>
                            )}
                          </div>

                          {act.executionNote && (
                            <div className="text-[13px] text-slate-700 bg-white border border-slate-200 rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                              <span>
                                执行回执：{act.executionNote}
                                {act.decidedBy ? `（审批人：${act.decidedBy} · ${act.decidedAt}）` : ''}
                              </span>
                              {act.linkedWorkItemId && (
                                <button
                                  type="button"
                                  onClick={() => navigate('workitems')}
                                  className="text-blue-700 font-medium hover:underline cursor-pointer"
                                >
                                  前往任务中心查看
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Section 4: Full Markdown Executive Report */}
              <div className="space-y-2">
                <div className="text-[14px] font-semibold text-slate-900">完整研判专报正文</div>
                <div className="bg-slate-50 border border-slate-200 rounded-md p-4 text-[13px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {activeMission.executiveReport}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Modal: Seven-Elements Confirmation before Creating WorkItem Todo */}
      <NativeDialog
        open={Boolean(approveModal)}
        onClose={() => setApproveModal(null)}
        ariaLabel="批准并核验整改待办七要素"
        className="max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        {approveModal && (
          <form onSubmit={handleConfirmTodoApproval} className="flex flex-col max-h-[85dvh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">批准下发整改待办（七要素核验）</h3>
              <button
                type="button"
                onClick={() => setApproveModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="关闭弹窗"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
              <div className="font-medium text-slate-900">{approveModal.action.title}</div>
              <p className="text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
                补齐责任人、归属项目与起止日期后将直接进入正式「待开始」任务队列；若暂不指定，系统将严格按七要素门禁暂存为「待确认」任务，绝不擅自填造默认值。
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">责任人（可选）</span>
                  <select
                    value={todoOwnerId}
                    onChange={(e) => setTodoOwnerId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">暂未指定（暂存待确认）</option>
                    {users
                      .filter((u) => u.active)
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}（{u.title}）
                        </option>
                      ))}
                  </select>
                </label>
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">归属项目（可选）</span>
                  <select
                    value={todoProjectId}
                    onChange={(e) => setTodoProjectId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">暂不关联（暂存待确认）</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">开始日期（可选）</span>
                  <input
                    type="date"
                    value={todoStartDate}
                    onChange={(e) => setTodoStartDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">截止日期（可选）</span>
                  <input
                    type="date"
                    value={todoDueDate}
                    onChange={(e) => setTodoDueDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </label>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                onClick={() => setApproveModal(null)}
                className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busyKey === `act-${approveModal.action.id}`}
                className="px-4 py-2 text-[13px] font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
              >
                {busyKey === `act-${approveModal.action.id}` ? '执行中...' : '确认批准并创建'}
              </button>
            </div>
          </form>
        )}
      </NativeDialog>
    </div>
  );
}
