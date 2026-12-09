import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  EnterpriseSkillInfo,
  GoalAgentFocusArea,
  GoalAgentMission,
  GoalAgentProposedAction,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { DemoSampleBar } from '../shared/DemoSampleBar';
import { NativeDialog } from '../shared/NativeDialog';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  KpiStrip,
  NoticeBar,
  SectionHeader,
  selectCls,
} from '../shared/ui';

interface ConnectorBoundaryStatus {
  liveConnectors: string[];
  unconfiguredConnectors: string[];
  boundaryNote: string;
}

interface SkillsApiResponse {
  skills: EnterpriseSkillInfo[];
  connectorBoundary?: ConnectorBoundaryStatus;
}

const FOCUS_AREAS: GoalAgentFocusArea[] = [
  '采购与合同体检',
  '跨系统异常排查',
  '招投标合规筹备',
  '综合经营专项',
];

const PRESETS: Array<{ label: string; focusArea: GoalAgentFocusArea; goalText: string }> = [
  {
    label: '本月采购项目体检',
    focusArea: '采购与合同体检',
    goalText:
      '检查本月所有正在执行的采购项目，找出合同风险、付款异常与进度延期项，给出证据依据与待批整改动作。',
  },
  {
    label: '高风险合同与供应商核查',
    focusArea: '采购与合同体检',
    goalText:
      '核查近期高风险合同审查记录与供应商历史踩坑档案，对照付款红线制度提出暂停用印或修订建议。',
  },
  {
    label: '逾期阻塞与跨系统信号排查',
    focusArea: '跨系统异常排查',
    goalText: '跨系统排查逾期阻塞任务及外部未转待办的紧急信号，找出卡点并生成督办动作。',
  },
];

const SEVERITY_STYLE: Record<'高' | '中' | '低', string> = {
  高: 'text-red-700 font-semibold',
  中: 'text-amber-700 font-semibold',
  低: 'text-[#465B78] font-medium',
};

const ACTION_STATUS_STYLE: Record<GoalAgentProposedAction['status'], string> = {
  待批准: 'text-amber-700 font-medium',
  已批准执行: 'text-emerald-700 font-medium',
  已驳回: 'text-[#697D9B]',
  待配置外部连接器: 'text-amber-700 font-medium',
};

const MISSION_STATUS_STYLE: Record<string, string> = {
  待人工批准动作: 'text-amber-700 font-medium',
  已完成: 'text-emerald-700 font-medium',
  执行中: 'text-[#21569E] font-medium',
  失败: 'text-red-700 font-medium',
};

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m} 分 ${String(s).padStart(2, '0')} 秒` : `${s} 秒`;
}

export function GoalAgentView() {
  const users = useAppStore((s) => s.users);
  const projects = useAppStore((s) => s.projects);
  const permissions = useAppStore((s) => s.permissions);
  const navigate = useAppStore((s) => s.navigate);
  const pendingGoalPrompt = useAppStore((s) => s.pendingGoalPrompt);
  const setPendingGoalPrompt = useAppStore((s) => s.setPendingGoalPrompt);

  const canDeleteMission = permissions.includes('project:write');

  const initialSkills = peekApiCache<SkillsApiResponse>('/goal-agent/skills');
  const initialMissions = peekApiCache<{ missions: GoalAgentMission[] }>('/goal-agent/missions');

  const [loading, setLoading] = useState(!(initialSkills && initialMissions));
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [runElapsedSec, setRunElapsedSec] = useState(0);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [skills, setSkills] = useState<EnterpriseSkillInfo[]>(() => initialSkills?.skills || []);
  const [connectorBoundary, setConnectorBoundary] = useState<ConnectorBoundaryStatus | null>(
    () => initialSkills?.connectorBoundary || null
  );
  const [missions, setMissions] = useState<GoalAgentMission[]>(() => initialMissions?.missions || []);
  const [selectedId, setSelectedId] = useState<string | null>(() => initialMissions?.missions?.[0]?.id || null);

  const [goalText, setGoalText] = useState('');
  const [focusArea, setFocusArea] = useState<GoalAgentFocusArea>('采购与合同体检');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'pending' | 'done'>('all');

  const [stepsExpanded, setStepsExpanded] = useState(true);
  const [skillsDialogOpen, setSkillsDialogOpen] = useState(false);

  const [approveModal, setApproveModal] = useState<{ missionId: string; action: GoalAgentProposedAction } | null>(null);
  const [approveModalErr, setApproveModalErr] = useState<string | null>(null);
  const [todoForm, setTodoForm] = useState({ ownerId: '', projectId: '', startDate: '', dueDate: '' });

  const [deleteTarget, setDeleteTarget] = useState<GoalAgentMission | null>(null);
  const [deleteModalErr, setDeleteModalErr] = useState<string | null>(null);

  useEffect(() => {
    if (pendingGoalPrompt?.trim()) {
      setGoalText(pendingGoalPrompt.trim());
      setPendingGoalPrompt(null);
    }
  }, [pendingGoalPrompt, setPendingGoalPrompt]);

  useEffect(() => {
    if (busyKey !== 'run') {
      setRunElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setRunElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [busyKey]);

  const showErr = (err: unknown) =>
    setNotice({
      type: 'error',
      text: err instanceof ApiRequestError || err instanceof Error ? err.message : '操作失败',
    });

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(peekApiCache('/goal-agent/skills') && peekApiCache('/goal-agent/missions'));
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const [sk, ms] = await Promise.all([
        apiRequest<SkillsApiResponse>('/goal-agent/skills', { skipCache: !opts?.silent }),
        apiRequest<{ missions: GoalAgentMission[] }>('/goal-agent/missions', { skipCache: !opts?.silent }),
      ]);
      setSkills(sk.skills || []);
      setConnectorBoundary(sk.connectorBoundary || null);
      const list = ms.missions || [];
      setMissions(list);
      setSelectedId((p) => (p && list.some((m) => m.id === p) ? p : list[0]?.id || null));
    } catch (err) {
      if (!opts?.silent) showErr(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll({ silent: Boolean(initialSkills && initialMissions) });
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const filteredMissions = useMemo(() => {
    const kw = historyQuery.trim().toLowerCase();
    return missions.filter((m) => {
      const pendingCount = m.proposedActions.filter((a) => a.status === '待批准').length;
      if (historyFilter === 'pending' && pendingCount === 0) return false;
      if (historyFilter === 'done' && pendingCount > 0) return false;
      if (!kw) return true;
      return `${m.goalText} ${m.focusArea} ${m.planSummary} ${m.createdBy}`.toLowerCase().includes(kw);
    });
  }, [missions, historyQuery, historyFilter]);

  const active = useMemo(() => {
    const direct = missions.find((m) => m.id === selectedId);
    if (direct) return direct;
    return filteredMissions[0] || missions[0] || null;
  }, [missions, filteredMissions, selectedId]);

  const pendingActionTotal = useMemo(
    () => missions.reduce((acc, m) => acc + m.proposedActions.filter((a) => a.status === '待批准').length, 0),
    [missions]
  );

  const handleRun = async (e: FormEvent) => {
    e.preventDefault();
    if (goalText.trim().length < 6) {
      showErr(new Error('请输入清晰的业务目标（至少 6 个字）'));
      return;
    }
    setBusyKey('run');
    setNotice(null);
    try {
      const created = await apiRequest<GoalAgentMission>('/goal-agent/missions/run', {
        method: 'POST',
        body: { goalText: goalText.trim(), focusArea },
      });
      setGoalText('');
      await loadAll();
      setSelectedId(created.id);
      setStepsExpanded(true);
      setNotice({
        type: 'success',
        text: `自主排查完成：执行 ${created.steps.length} 轮技能调用，产出 ${created.findings.length} 项证据发现与 ${created.proposedActions.length} 项待批整改动作。`,
      });
    } catch (err) {
      showErr(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openApproveModal = (missionId: string, action: GoalAgentProposedAction) => {
    setTodoForm({ ownerId: '', projectId: '', startDate: '', dueDate: '' });
    setApproveModalErr(null);
    setApproveModal({ missionId, action });
  };

  const decideAction = async (
    missionId: string,
    actionId: string,
    decision: 'approve' | 'reject',
    extra?: { ownerId?: string; projectId?: string; startDate?: string; dueDate?: string },
    fromModal = false
  ) => {
    setBusyKey(`act-${actionId}`);
    if (fromModal) setApproveModalErr(null);
    else setNotice(null);
    try {
      const res = await apiRequest<{ action: GoalAgentProposedAction }>(
        `/goal-agent/missions/${encodeURIComponent(missionId)}/actions/${encodeURIComponent(actionId)}/decide`,
        { method: 'POST', body: { decision, ...extra } }
      );
      setApproveModal(null);
      setApproveModalErr(null);
      await loadAll();
      setNotice({
        type: 'success',
        text:
          decision === 'reject'
            ? `已驳回「${res.action.title}」`
            : `已处理「${res.action.title}」：${res.action.executionNote || res.action.status}`,
      });
    } catch (err) {
      const msg = err instanceof ApiRequestError || err instanceof Error ? err.message : '操作失败';
      if (fromModal) setApproveModalErr(msg);
      else setNotice({ type: 'error', text: msg });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMission = async () => {
    if (!deleteTarget) return;
    setBusyKey(`del-${deleteTarget.id}`);
    setDeleteModalErr(null);
    try {
      await apiRequest<{ ok: boolean; id: string }>(
        `/goal-agent/missions/${encodeURIComponent(deleteTarget.id)}`,
        { method: 'DELETE' }
      );
      const removedTitle = deleteTarget.goalText.slice(0, 36);
      setDeleteTarget(null);
      await loadAll();
      setNotice({ type: 'success', text: `已删除排查记录「${removedTitle}」` });
    } catch (err) {
      setDeleteModalErr(err instanceof ApiRequestError || err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyKey(null);
    }
  };

  const exportBrief = (m: GoalAgentMission) => {
    const stepsMd =
      m.steps.length > 0
        ? m.steps
            .map(
              (s) =>
                `- 第 ${s.round} 轮 · ${s.skillDisplayName}（${s.status === 'succeeded' ? '成功' : '拦截/失败'}，${s.durationMs}ms，证据 ${s.evidenceCount} 项）\n  - 思路：${s.thought}\n  - 结果：${s.observationSummary}`
            )
            .join('\n')
        : '无技能调用记录';
    const findingsMd =
      m.findings.length > 0
        ? m.findings
            .map(
              (f, i) =>
                `${i + 1}. [${f.severity}] ${f.title}（${f.category}）\n   - 证据：${f.evidenceSummary}\n   - 建议：${f.recommendation || '无'}\n   - 来源：${f.sources.join('、') || '系统台账'}`
            )
            .join('\n')
        : '无异常发现';
    const actionsMd =
      m.proposedActions.length > 0
        ? m.proposedActions
            .map(
              (a, i) =>
                `${i + 1}. ${a.title}（${a.actionType === 'create_workitem_todo' ? '创建整改待办' : '发送外部预警'} / ${a.status}）\n   - 说明：${a.detail}${a.executionNote ? `\n   - 执行备注：${a.executionNote}` : ''}`
            )
            .join('\n')
        : '无待批整改动作';

    const md = `# AI 专项排查简报\n\n- 排查编号：${m.id}\n- 专项领域：${m.focusArea}\n- 发起人：${m.createdBy}\n- 时间：${m.createdAt.slice(0, 16)}\n- 模型：${m.llmModel || '服务端配置模型'}\n- 目标：${m.goalText}\n\n## 高管研判总结\n${m.executiveReport}\n\n## 自主排查步骤轨迹（${m.steps.length} 轮）\n${stepsMd}\n\n## 带证据发现（${m.findings.length}）\n${findingsMd}\n\n## 整改动作提案（${m.proposedActions.length}）\n${actionsMd}\n\n## 数据边界说明\n${m.connectorBoundaryNote || '以系统内已授权台账与现行知识库为准。'}\n`;
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${m.id}-专项排查简报.md` });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        title="AI 专项排查"
        subtitle="输入高层业务目标，智能体自动执行多轮企业技能核对，产出带证据发现与受控待批动作"
        icon={<Compass className="w-5 h-5 text-[#21569E]" />}
        actions={
          <>
            <button
              type="button"
              onClick={() => setSkillsDialogOpen(true)}
              className={btnSecondary}
            >
              <Wrench className="w-4 h-4 text-[#465B78]" />
              <span>已装配技能（{skills.length}）</span>
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading || busyKey === 'run'}
              className={btnSecondary}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </>
        }
      />

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      <KpiStrip
        items={[
          {
            label: '已装配业务技能',
            value: skills.length,
            sub: connectorBoundary
              ? `实时连接器 ${connectorBoundary.liveConnectors.length} 个`
              : '点击查看技能与数据边界',
            onClick: () => setSkillsDialogOpen(true),
            active: skillsDialogOpen,
          },
          {
            label: '历史排查任务',
            value: missions.length,
            tone: 'text-[#21569E]',
            onClick: () => setHistoryFilter('all'),
            active: historyFilter === 'all',
          },
          {
            label: '待批动作提案',
            value: pendingActionTotal,
            tone: pendingActionTotal > 0 ? 'text-amber-700' : 'text-[#0D306F]',
            sub: pendingActionTotal > 0 ? '点击筛选待处理' : '全部已处理',
            onClick: () => setHistoryFilter(historyFilter === 'pending' ? 'all' : 'pending'),
            active: historyFilter === 'pending',
          },
        ]}
      />

      <Card className="p-4 space-y-3">
        <DemoSampleBar
          sampleType="goal_mission"
          presets={PRESETS.map((p, idx) => ({
            id: `goal-${idx}`,
            label: p.label,
            badge: p.focusArea,
            title: p.label,
            content: p.goalText,
          }))}
          onApplyPreset={(p) => {
            const matched = PRESETS.find((x) => x.label === p.label);
            if (matched) setFocusArea(matched.focusArea);
            setGoalText(p.content);
          }}
          onApplyGenerated={(s) => {
            if (s.focusArea && FOCUS_AREAS.includes(s.focusArea as GoalAgentFocusArea)) {
              setFocusArea(s.focusArea as GoalAgentFocusArea);
            }
            setGoalText(s.content);
          }}
        />
        <form onSubmit={handleRun} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <select
              value={focusArea}
              onChange={(e) => setFocusArea(e.target.value as GoalAgentFocusArea)}
              disabled={busyKey === 'run'}
              aria-label="专项领域"
              className={selectCls}
            >
              {FOCUS_AREAS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
            <input
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
              disabled={busyKey === 'run'}
              placeholder="输入具体排查目标（至少 6 字），例如：核查本月延期项目与高风险采购合同，输出整改清单..."
              className={inputCls + ' flex-1 min-w-[260px]'}
            />
            <button type="submit" disabled={busyKey === 'run'} className={btnPrimary}>
              {busyKey === 'run' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>自主排查中...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>派发自主排查</span>
                </>
              )}
            </button>
          </div>

          {busyKey === 'run' && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-[#EEF4FB] border border-[#C6DAEF] text-[13px] text-[#0D306F]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin text-[#21569E] shrink-0" />
                <span>
                  正在执行多轮大模型规划、调用企业白名单技能检索台账与知识库并汇总证据，推理模型通常需要 1–3 分钟，请勿关闭页面…
                </span>
              </div>
              <span className="font-mono text-xs tabular-nums text-[#21569E] font-semibold shrink-0">
                已耗时 {formatElapsed(runElapsedSec)}
              </span>
            </div>
          )}
        </form>

        {connectorBoundary && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E8EFF8] text-xs text-[#465B78]">
            <span>{connectorBoundary.boundaryNote}</span>
            <button
              type="button"
              onClick={() => setSkillsDialogOpen(true)}
              className="text-[#21569E] hover:text-[#174A8D] hover:underline font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              查看技能与连接器明细
            </button>
          </div>
        )}
      </Card>

      {loading ? (
        <Card className="p-8 text-center text-sm text-[#697D9B] flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#21569E]" />
          <span>正在加载智能体排查记录...</span>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <Card className="lg:col-span-4 overflow-hidden">
            <div className="p-3.5 border-b border-[#DCE5F2] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#0D306F]">
                  排查历史（<span className="tabular-nums">{filteredMissions.length}</span>/{missions.length}）
                </span>
                <div className="inline-flex items-center gap-0.5 bg-[#E8EFF8] p-0.5 rounded-md text-xs">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'pending', label: '待批' },
                      { id: 'done', label: '已结' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setHistoryFilter(f.id)}
                      className={`px-2 py-1 rounded transition-colors whitespace-nowrap cursor-pointer ${
                        historyFilter === f.id
                          ? 'bg-white text-[#0D306F] font-semibold shadow-xs'
                          : 'text-[#465B78] hover:text-[#0F2544]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#697D9B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder="搜索目标、领域或发起人..."
                  className={inputCls + ' pl-8 py-1.5'}
                />
              </div>
            </div>

            <div className="divide-y divide-[#E8EFF8] max-h-[680px] overflow-y-auto">
              {filteredMissions.length === 0 ? (
                <div className="p-4">
                  <EmptyBox
                    title={missions.length === 0 ? '暂无排查记录' : '没有匹配的排查记录'}
                    desc={
                      missions.length === 0
                        ? '在上方输入业务目标或点击预设模板即可发起一次真实排查。'
                        : '请清空搜索条件或切换筛选状态。'
                    }
                  />
                </div>
              ) : (
                filteredMissions.map((m) => {
                  const isSelected = active?.id === m.id;
                  const pendingCount = m.proposedActions.filter((a) => a.status === '待批准').length;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedId(m.id)}
                      className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#EEF4FB]' : 'hover:bg-[#F4F7FB]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-[#697D9B]">
                        <span className="truncate">{m.focusArea}</span>
                        <span className={`shrink-0 ${MISSION_STATUS_STYLE[m.status] || 'text-[#465B78]'}`}>
                          {m.status}
                        </span>
                      </div>
                      <div className="text-[13px] font-medium text-[#0F2544] line-clamp-2 mt-1 leading-snug">
                        {m.goalText}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs text-[#697D9B] mt-1.5 tabular-nums">
                        <span>
                          {m.steps.length} 轮技能 · {m.findings.length} 发现 ·{' '}
                          {pendingCount > 0 ? (
                            <span className="text-amber-700 font-medium">{pendingCount} 待批</span>
                          ) : (
                            `${m.proposedActions.length} 动作`
                          )}
                        </span>
                        <span className="shrink-0">{m.createdAt.slice(5, 16)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </Card>

          <Card className="lg:col-span-8 p-5 space-y-5">
            {!active ? (
              <EmptyBox
                title="请选择一条排查任务"
                desc="在左侧选择历史任务查看证据链，或在上方派发新的自主排查。"
              />
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#E8EFF8]">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#697D9B] tabular-nums">
                      <span>{active.focusArea}</span>
                      <span aria-hidden="true">·</span>
                      <span className={MISSION_STATUS_STYLE[active.status] || 'text-[#465B78]'}>
                        {active.status}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>发起人：{active.createdBy}</span>
                      <span aria-hidden="true">·</span>
                      <span>{active.createdAt.slice(0, 16)}</span>
                      {active.llmModel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[11px]">{active.llmModel}</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-base font-semibold text-[#0D306F] leading-snug">
                      {active.goalText}
                    </h3>
                    {active.planSummary && (
                      <p className="text-[13px] text-[#465B78]">{active.planSummary}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => exportBrief(active)}
                      className={btnSecondary}
                    >
                      <Download className="w-4 h-4" />
                      <span>导出简报</span>
                    </button>
                    {canDeleteMission && (
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => {
                          setDeleteModalErr(null);
                          setDeleteTarget(active);
                        }}
                        className={btnDanger}
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>删除</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-sm font-semibold text-[#0D306F]">高管研判总结</div>
                  <div className="text-[13px] leading-relaxed text-[#0F2544] bg-[#F4F7FB] border border-[#DCE5F2] rounded-lg p-3.5 whitespace-pre-line">
                    {active.executiveReport}
                  </div>
                </div>

                <div className="border-t border-[#E8EFF8] pt-4 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setStepsExpanded((v) => !v)}
                    aria-expanded={stepsExpanded}
                    className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
                  >
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[#0D306F]">
                      {stepsExpanded ? (
                        <ChevronDown className="w-4 h-4 text-[#465B78]" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-[#465B78]" />
                      )}
                      <span>
                        自主排查步骤轨迹（<span className="tabular-nums">{active.steps.length}</span> 轮技能调用）
                      </span>
                    </div>
                    <span className="text-xs text-[#697D9B] group-hover:text-[#21569E] transition-colors">
                      {stepsExpanded ? '收起详情' : '展开查看 AI 思考与查数证据链'}
                    </span>
                  </button>

                  {stepsExpanded && (
                    <div className="space-y-2.5 pt-1">
                      {active.steps.length === 0 ? (
                        <div className="text-[13px] text-[#697D9B] py-2">
                          本次任务未调用外部或内部技能，直接输出了核查结论。
                        </div>
                      ) : (
                        active.steps.map((step, idx) => (
                          <div
                            key={`${step.round}-${step.skillName}-${idx}`}
                            className="border border-[#DCE5F2] rounded-lg p-3.5 bg-white space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[#0F2544]">
                                <span className="font-semibold text-[#0D306F] tabular-nums">
                                  第 {step.round} 轮
                                </span>
                                <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                                <span className="font-medium">{step.skillDisplayName}</span>
                                <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                                <span className="font-mono text-[11px] text-[#697D9B]">{step.skillName}</span>
                              </div>
                              <div className="flex items-center gap-2 tabular-nums text-[#697D9B]">
                                <span
                                  className={
                                    step.status === 'succeeded'
                                      ? 'text-emerald-700 font-medium'
                                      : 'text-red-700 font-medium'
                                  }
                                >
                                  {step.status === 'succeeded' ? '执行成功' : '拦截 / 失败'}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>证据 {step.evidenceCount} 项</span>
                                <span aria-hidden="true">·</span>
                                <span>{step.durationMs}ms</span>
                              </div>
                            </div>

                            {step.thought && (
                              <div className="text-[13px] text-[#465B78]">
                                <span className="font-medium text-[#0F2544]">规划思路：</span>
                                {step.thought}
                              </div>
                            )}

                            {step.replanReason && (
                              <div className="text-xs text-[#21569E]">
                                <span className="font-medium">动态追查原因：</span>
                                {step.replanReason}
                              </div>
                            )}

                            <div className="text-[13px] text-[#0F2544] bg-[#F4F7FB] rounded-md px-3 py-2">
                              {step.observationSummary}
                            </div>

                            {step.evidenceRefs.length > 0 && (
                              <div className="text-xs text-[#697D9B]">
                                命中证据：{step.evidenceRefs.join(' · ')}
                              </div>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <div className="border-t border-[#E8EFF8] pt-4 space-y-2.5">
                  <div className="text-sm font-semibold text-[#0D306F]">
                    带证据发现（<span className="tabular-nums">{active.findings.length}</span>）
                  </div>
                  {active.findings.length === 0 ? (
                    <div className="text-[13px] text-[#697D9B]">本次排查未检出需要特别告警的异常发现。</div>
                  ) : (
                    <div className="space-y-2.5">
                      {active.findings.map((f) => (
                        <div
                          key={f.id}
                          className="border border-[#DCE5F2] rounded-lg p-3.5 space-y-1.5"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="text-[13px] font-semibold text-[#0F2544]">
                              <span className={SEVERITY_STYLE[f.severity]}>[{f.severity}风险]</span>{' '}
                              {f.title}
                            </div>
                            <span className="text-xs text-[#697D9B]">{f.category}</span>
                          </div>
                          <div className="text-[13px] text-[#465B78] leading-relaxed">
                            {f.evidenceSummary}
                          </div>
                          {f.recommendation && (
                            <div className="text-[13px] text-[#21569E]">
                              建议：{f.recommendation}
                            </div>
                          )}
                          {f.sources.length > 0 && (
                            <div className="text-xs text-[#697D9B]">
                              证据来源：{f.sources.join(' · ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="border-t border-[#E8EFF8] pt-4 space-y-2.5">
                  <div className="text-sm font-semibold text-[#0D306F]">
                    待批整改动作（<span className="tabular-nums">{active.proposedActions.length}</span>）
                  </div>
                  {active.proposedActions.length === 0 ? (
                    <div className="text-[13px] text-[#697D9B]">本次排查未生成需要人工审批的整改动作。</div>
                  ) : (
                    <div className="space-y-2.5">
                      {active.proposedActions.map((act) => {
                        const isBusy = busyKey === `act-${act.id}`;
                        const typeLabel =
                          act.actionType === 'create_workitem_todo' ? '创建整改待办' : '发送外部预警';
                        return (
                          <div
                            key={act.id}
                            className="border border-[#DCE5F2] rounded-lg p-3.5 flex flex-wrap items-start justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#697D9B]">
                                <span>{typeLabel}</span>
                                <span aria-hidden="true">·</span>
                                <span className={ACTION_STATUS_STYLE[act.status]}>{act.status}</span>
                                {act.riskLevel === 'high' && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-red-700 font-medium">高风险受控动作</span>
                                  </>
                                )}
                              </div>
                              <div className="text-[13px] font-semibold text-[#0F2544]">{act.title}</div>
                              <div className="text-[13px] text-[#465B78]">{act.detail}</div>
                              {act.executionNote && (
                                <div className="text-xs text-emerald-700 pt-0.5">{act.executionNote}</div>
                              )}
                              {act.decidedBy && act.decidedAt && (
                                <div className="text-xs text-[#697D9B] tabular-nums">
                                  审批人：{act.decidedBy} · {act.decidedAt.slice(0, 16)}
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {act.linkedWorkItemId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate('workitems', { workItemId: act.linkedWorkItemId })
                                  }
                                  className={btnSecondary}
                                >
                                  <span>查看整改任务</span>
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {act.status === '待批准' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy || busyKey === 'run'}
                                    onClick={() =>
                                      act.actionType === 'create_workitem_todo'
                                        ? openApproveModal(active.id, act)
                                        : void decideAction(active.id, act.id, 'approve')
                                    }
                                    className={btnPrimary}
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>批准执行</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy || busyKey === 'run'}
                                    onClick={() => void decideAction(active.id, act.id, 'reject')}
                                    className={btnDanger}
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>驳回</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {active.connectorBoundaryNote && (
                  <div className="border-t border-[#E8EFF8] pt-3 text-xs text-[#697D9B]">
                    数据边界说明：{active.connectorBoundaryNote}
                  </div>
                )}
              </>
            )}
          </Card>
        </div>
      )}

      <NativeDialog
        open={skillsDialogOpen}
        onClose={() => setSkillsDialogOpen(false)}
        title={`已装配企业业务技能（${skills.length}）与数据边界`}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          {connectorBoundary && (
            <div className="bg-[#F4F7FB] border border-[#DCE5F2] rounded-lg p-3.5 space-y-1.5 text-[13px]">
              <div className="font-semibold text-[#0D306F]">外部连接器数据边界</div>
              <div className="text-[#465B78]">{connectorBoundary.boundaryNote}</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#697D9B] pt-1">
                <span>
                  实时连通：{connectorBoundary.liveConnectors.length > 0 ? connectorBoundary.liveConnectors.join('、') : '暂无'}
                </span>
                <span>
                  待配生产凭据：{connectorBoundary.unconfiguredConnectors.length} 项
                </span>
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            {skills.length === 0 ? (
              <EmptyBox title="当前角色暂无可用业务技能" desc="请联系管理员在系统管理与配置中心检查技能白名单。" />
            ) : (
              skills.map((sk) => (
                <div
                  key={sk.name}
                  className="border border-[#DCE5F2] rounded-lg p-3.5 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[13px] font-semibold text-[#0F2544]">{sk.displayName}</div>
                    <div className="flex items-center gap-2 text-xs text-[#697D9B]">
                      <span>{sk.source === 'custom' ? '企业自建' : '系统内置'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sk.category}</span>
                      {sk.requiresHumanApproval && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-700 font-medium">需人工审批</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-[#697D9B]">{sk.name}</div>
                  <div className="text-[13px] text-[#465B78] leading-relaxed">{sk.description}</div>
                </div>
              ))
            )}
          </div>

          <div className="flex justify-end pt-1">
            <button type="button" onClick={() => setSkillsDialogOpen(false)} className={btnSecondary}>
              关闭
            </button>
          </div>
        </div>
      </NativeDialog>

      <NativeDialog
        open={Boolean(approveModal)}
        onClose={() => {
          if (!busyKey) {
            setApproveModal(null);
            setApproveModalErr(null);
          }
        }}
        title="批准创建整改任务（七要素确认）"
        maxWidthClass="max-w-lg"
      >
        {approveModal && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void decideAction(
                approveModal.missionId,
                approveModal.action.id,
                'approve',
                {
                  ownerId: todoForm.ownerId || undefined,
                  projectId: todoForm.projectId || undefined,
                  startDate: todoForm.startDate || undefined,
                  dueDate: todoForm.dueDate || undefined,
                },
                true
              );
            }}
            className="space-y-3.5"
          >
            {approveModalErr && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-50 border border-red-200 text-[13px] text-red-700"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{approveModalErr}</span>
              </div>
            )}

            <div className="bg-[#F4F7FB] border border-[#DCE5F2] rounded-lg p-3 space-y-1">
              <div className="text-[13px] font-semibold text-[#0F2544]">{approveModal.action.title}</div>
              <div className="text-xs text-[#465B78]">{approveModal.action.detail}</div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="责任人">
                <select
                  value={todoForm.ownerId}
                  onChange={(e) => setTodoForm({ ...todoForm, ownerId: e.target.value })}
                  className={selectCls + ' w-full'}
                >
                  <option value="">留空则暂存「待确认」</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="归属项目">
                <select
                  value={todoForm.projectId}
                  onChange={(e) => setTodoForm({ ...todoForm, projectId: e.target.value })}
                  className={selectCls + ' w-full'}
                >
                  <option value="">留空则暂存「待确认」</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="开始日期">
                <input
                  type="date"
                  value={todoForm.startDate}
                  onChange={(e) => setTodoForm({ ...todoForm, startDate: e.target.value })}
                  className={inputCls}
                />
              </Field>
              <Field label="截止日期">
                <input
                  type="date"
                  value={todoForm.dueDate}
                  onChange={(e) => setTodoForm({ ...todoForm, dueDate: e.target.value })}
                  className={inputCls}
                />
              </Field>
            </div>

            <div className="text-xs text-[#697D9B]">
              严格遵循七要素门禁：补齐责任人、归属项目与起止日期将正式创建为「待开始」任务；若任意项留空，将暂存为「待确认」任务，系统绝不静默编造默认值。
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => setApproveModal(null)}
                className={btnSecondary}
              >
                取消
              </button>
              <button type="submit" disabled={Boolean(busyKey)} className={btnPrimary}>
                {busyKey === `act-${approveModal.action.id}` ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>创建中...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>确认批准</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </NativeDialog>

      <NativeDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!busyKey) {
            setDeleteTarget(null);
            setDeleteModalErr(null);
          }
        }}
        title="确认删除排查记录"
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            {deleteModalErr && (
              <div
                role="alert"
                className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-red-50 border border-red-200 text-[13px] text-red-700"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{deleteModalErr}</span>
              </div>
            )}
            <p className="text-[13px] text-[#465B78] leading-relaxed">
              确定要删除自主排查记录「<strong className="text-[#0F2544]">{deleteTarget.goalText}</strong>」吗？已批准生成的整改任务与审计日志不会受影响。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => setDeleteTarget(null)}
                className={btnSecondary}
              >
                取消
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => void handleDeleteMission()}
                className={btnDanger}
              >
                {busyKey === `del-${deleteTarget.id}` ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>删除中...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>确认删除</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
