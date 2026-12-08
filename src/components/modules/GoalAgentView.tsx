import { CheckCircle2, Compass, Download, Play, RefreshCw, Sparkles, XCircle } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { EnterpriseSkillInfo, GoalAgentFocusArea, GoalAgentMission, GoalAgentProposedAction } from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { DemoSampleBar } from '../shared/DemoSampleBar';
import { NativeDialog } from '../shared/NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, NoticeBar, SectionHeader, selectCls } from '../shared/ui';

const FOCUS_AREAS: GoalAgentFocusArea[] = ['采购与合同体检', '跨系统异常排查', '招投标合规筹备', '综合经营专项'];
const PRESETS: Array<{ label: string; focusArea: GoalAgentFocusArea; goalText: string }> = [
  { label: '本月采购项目体检', focusArea: '采购与合同体检', goalText: '检查本月所有正在执行的采购项目，找出合同风险、付款异常与进度延期项，给出证据依据与待批整改动作。' },
  { label: '高风险合同与供应商核查', focusArea: '采购与合同体检', goalText: '核查近期高风险合同审查记录与供应商历史踩坑档案，对照付款红线制度提出暂停用印或修订建议。' },
  { label: '逾期阻塞与跨系统信号排查', focusArea: '跨系统异常排查', goalText: '跨系统排查逾期阻塞任务及外部未转待办的紧急信号，找出卡点并生成督办动作。' },
];

export function GoalAgentView() {
  const users = useAppStore((s) => s.users);
  const projects = useAppStore((s) => s.projects);
  const pendingGoalPrompt = useAppStore((s) => s.pendingGoalPrompt);
  const setPendingGoalPrompt = useAppStore((s) => s.setPendingGoalPrompt);

  const initialSkills = peekApiCache<{ skills: EnterpriseSkillInfo[] }>('/goal-agent/skills');
  const initialMissions = peekApiCache<{ missions: GoalAgentMission[] }>('/goal-agent/missions');

  const [loading, setLoading] = useState(!(initialSkills && initialMissions));
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [skills, setSkills] = useState<EnterpriseSkillInfo[]>(() => initialSkills?.skills || []);
  const [missions, setMissions] = useState<GoalAgentMission[]>(() => initialMissions?.missions || []);
  const [selectedId, setSelectedId] = useState<string | null>(() => initialMissions?.missions?.[0]?.id || null);
  const [goalText, setGoalText] = useState('');
  const [focusArea, setFocusArea] = useState<GoalAgentFocusArea>('采购与合同体检');
  const [approveModal, setApproveModal] = useState<{ missionId: string; action: GoalAgentProposedAction } | null>(null);
  const [todoForm, setTodoForm] = useState({ ownerId: '', projectId: '', startDate: '', dueDate: '' });

  useEffect(() => {
    if (pendingGoalPrompt?.trim()) {
      setGoalText(pendingGoalPrompt.trim());
      setPendingGoalPrompt(null);
    }
  }, [pendingGoalPrompt, setPendingGoalPrompt]);

  const showErr = (err: unknown) =>
    setNotice({ type: 'error', text: err instanceof ApiRequestError || err instanceof Error ? err.message : '操作失败' });

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(peekApiCache('/goal-agent/skills') && peekApiCache('/goal-agent/missions'));
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const [sk, ms] = await Promise.all([
        apiRequest<{ skills: EnterpriseSkillInfo[] }>('/goal-agent/skills'),
        apiRequest<{ missions: GoalAgentMission[] }>('/goal-agent/missions'),
      ]);
      setSkills(sk.skills || []);
      const list = ms.missions || [];
      setMissions(list);
      setSelectedId((p) => (p && list.some((m) => m.id === p) ? p : list[0]?.id || null));
    } catch (err) {
      if (!opts?.silent) showErr(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll({ silent: Boolean(initialSkills && initialMissions) }); }, [loadAll]);
  useRefreshOnModuleReactivated(() => { void loadAll({ silent: true }); });

  const active = missions.find((m) => m.id === selectedId) || null;

  const handleRun = async (e: FormEvent) => {
    e.preventDefault();
    if (goalText.trim().length < 6) return showErr(new Error('请输入清晰的业务目标（至少 6 个字）'));
    setBusyKey('run');
    setNotice(null);
    try {
      const created = await apiRequest<GoalAgentMission>('/goal-agent/missions/run', {
        method: 'POST', body: { goalText: goalText.trim(), focusArea },
      });
      setGoalText('');
      await loadAll();
      setSelectedId(created.id);
      setNotice({ type: 'success', text: `自主排查完成：执行 ${created.steps.length} 轮技能，产出 ${created.findings.length} 项发现与 ${created.proposedActions.length} 项待批动作` });
    } catch (err) { showErr(err); } finally { setBusyKey(null); }
  };

  const decideAction = async (
    missionId: string,
    actionId: string,
    decision: 'approve' | 'reject',
    extra?: { ownerId?: string; projectId?: string; startDate?: string; dueDate?: string }
  ) => {
    setBusyKey(`act-${actionId}`);
    setNotice(null);
    try {
      const res = await apiRequest<{ action: GoalAgentProposedAction }>(
        `/goal-agent/missions/${encodeURIComponent(missionId)}/actions/${encodeURIComponent(actionId)}/decide`,
        { method: 'POST', body: { decision, ...extra } }
      );
      setApproveModal(null);
      await loadAll();
      setNotice({ type: 'success', text: decision === 'reject' ? `已驳回「${res.action.title}」` : `已批准执行：${res.action.executionNote || res.action.title}` });
    } catch (err) { showErr(err); } finally { setBusyKey(null); }
  };

  const exportBrief = (m: GoalAgentMission) => {
    const md = `# 自主智能体排查简报\n\n目标：${m.goalText}\n\n## 总结\n${m.executiveReport}\n\n## 发现\n${m.findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.title}：${f.evidenceSummary}`).join('\n')}`;
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${m.id}-简报.md` });
    document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        title="目标驱动自主智能体指挥台"
        subtitle="输入高层业务目标，智能体自动调用企业技能排查并产出带证据发现与待批动作"
        icon={<Compass className="w-5 h-5 text-blue-700" />}
        actions={<button type="button" onClick={() => void loadAll()} className={btnSecondary}><RefreshCw className="w-4 h-4" /> 刷新</button>}
      />

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      <KpiStrip
        items={[
          { label: '已装配业务技能', value: skills.length },
          { label: '历史排查任务', value: missions.length, tone: 'text-blue-700' },
          { label: '待批动作提案', value: missions.reduce((acc, m) => acc + m.proposedActions.filter((a) => a.status === '待批准').length, 0), tone: 'text-amber-700' },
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
        <form onSubmit={handleRun} className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <select value={focusArea} onChange={(e) => setFocusArea(e.target.value as GoalAgentFocusArea)} className={selectCls}>
              {FOCUS_AREAS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <input value={goalText} onChange={(e) => setGoalText(e.target.value)} placeholder="描述需要排查的经营目标或异常..." className={inputCls + ' flex-1 min-w-[260px]'} />
            <button type="submit" disabled={busyKey === 'run'} className={btnPrimary}><Sparkles className="w-4 h-4" /> 派发自主排查</button>
          </div>
        </form>
      </Card>

      {loading ? (
        <Card className="p-8 text-center text-sm text-slate-500">正在加载智能体排查记录...</Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-4 divide-y divide-slate-100 overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold text-slate-900">排查历史（{missions.length}）</div>
            {missions.length === 0 ? <div className="p-4"><EmptyBox title="暂无排查记录" /></div> : missions.map((m) => (
              <button key={m.id} type="button" onClick={() => setSelectedId(m.id)} className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${selectedId === m.id ? 'bg-blue-50/60' : ''}`}>
                <div className="flex justify-between text-xs text-slate-500"><span>{m.focusArea}</span><span>{m.status}</span></div>
                <div className="text-sm font-medium text-slate-900 line-clamp-2 mt-1">{m.goalText}</div>
                <div className="text-xs text-slate-400 mt-0.5">{m.findings.length} 发现 · {m.proposedActions.length} 动作</div>
              </button>
            ))}
          </Card>

          <Card className="lg:col-span-8 p-5 space-y-4">
            {!active ? <EmptyBox title="请选择一条排查任务" /> : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs text-slate-500">{active.focusArea} · {active.createdAt.slice(0, 16)}</div>
                    <h3 className="text-base font-semibold text-slate-900 mt-0.5">{active.goalText}</h3>
                  </div>
                  <button type="button" onClick={() => exportBrief(active)} className={btnSecondary}><Download className="w-4 h-4" /> 导出简报</button>
                </div>
                <div className="text-[13px] text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3 whitespace-pre-line">{active.executiveReport}</div>

                <div className="space-y-2">
                  <div className="text-sm font-semibold text-slate-900">带证据发现（{active.findings.length}）</div>
                  {active.findings.map((f) => (
                    <div key={f.id} className="border border-slate-200 rounded-md p-3 space-y-1">
                      <div className="text-sm font-medium text-slate-900">[{f.severity}] {f.title}</div>
                      <div className="text-xs text-slate-600">{f.evidenceSummary}</div>
                      {f.recommendation && <div className="text-xs text-blue-700">建议：{f.recommendation}</div>}
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="text-sm font-semibold text-slate-900">待批整改动作（{active.proposedActions.length}）</div>
                  {active.proposedActions.map((act) => (
                    <div key={act.id} className="border border-slate-200 rounded-md p-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900">{act.title} <span className="text-xs text-slate-500">({act.status})</span></div>
                        <div className="text-xs text-slate-500">{act.detail}</div>
                        {act.executionNote && <div className="text-xs text-emerald-700 mt-0.5">{act.executionNote}</div>}
                      </div>
                      {act.status === '待批准' && (
                        <div className="flex gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyKey === `act-${act.id}`}
                            onClick={() => act.actionType === 'create_workitem_todo'
                              ? setApproveModal({ missionId: active.id, action: act })
                              : void decideAction(active.id, act.id, 'approve')}
                            className={btnPrimary}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> 批准执行
                          </button>
                          <button type="button" disabled={busyKey === `act-${act.id}`} onClick={() => void decideAction(active.id, act.id, 'reject')} className={btnDanger}>
                            <XCircle className="w-3.5 h-3.5" /> 驳回
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      <NativeDialog open={Boolean(approveModal)} onClose={() => setApproveModal(null)} title="批准创建整改任务（七要素确认）" maxWidthClass="max-w-lg">
        {approveModal && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void decideAction(approveModal.missionId, approveModal.action.id, 'approve', {
                ownerId: todoForm.ownerId || undefined, projectId: todoForm.projectId || undefined,
                startDate: todoForm.startDate || undefined, dueDate: todoForm.dueDate || undefined,
              });
            }}
            className="space-y-3"
          >
            <div className="text-xs text-slate-600">{approveModal.action.title}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="责任人">
                <select value={todoForm.ownerId} onChange={(e) => setTodoForm({ ...todoForm, ownerId: e.target.value })} className={selectCls + ' w-full'}>
                  <option value="">留空则暂存待确认</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </Field>
              <Field label="归属项目">
                <select value={todoForm.projectId} onChange={(e) => setTodoForm({ ...todoForm, projectId: e.target.value })} className={selectCls + ' w-full'}>
                  <option value="">留空则暂存待确认</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="开始日期"><input type="date" value={todoForm.startDate} onChange={(e) => setTodoForm({ ...todoForm, startDate: e.target.value })} className={inputCls} /></Field>
              <Field label="截止日期"><input type="date" value={todoForm.dueDate} onChange={(e) => setTodoForm({ ...todoForm, dueDate: e.target.value })} className={inputCls} /></Field>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setApproveModal(null)} className={btnSecondary}>取消</button>
              <button type="submit" disabled={Boolean(busyKey)} className={btnPrimary}><Play className="w-3.5 h-3.5" /> 确认批准</button>
            </div>
          </form>
        )}
      </NativeDialog>
    </div>
  );
}
