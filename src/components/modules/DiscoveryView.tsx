import {
  ArrowRight,
  CheckCircle2,
  Compass,
  Edit3,
  FileSearch,
  GitBranch,
  Layers,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Priority } from '../../types/domain';
import { PriorityText } from '../shared/StatusLabels';

export function DiscoveryView() {
  const {
    discoveries,
    signals,
    workItems,
    projects,
    dependencies,
    users,
    agents,
    permissions,
    selectedDiscoveryId,
    navigate,
    approveDiscoveryCreateProject,
    approveDiscoveryCreateTask,
    approveDiscoveryLinkExisting,
    ignoreDiscovery,
    synthesizeDiscoveriesWithAI,
    busyAction,
  } = useAppStore();

  const canApproveDiscovery = permissions.includes('discovery:approve');

  const [statusFilter, setStatusFilter] = useState<'全部' | '待评估' | '已批准' | '已忽略'>('全部');
  const [editingDraft, setEditingDraft] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectObj, setProjectObj] = useState('');
  const [projectStartDate, setProjectStartDate] = useState('');
  const [projectEndDate, setProjectEndDate] = useState('');
  const [allowProjectPendingConfirm, setAllowProjectPendingConfirm] = useState(false);
  const [linkWorkItemId, setLinkWorkItemId] = useState(workItems[0]?.id || '');
  const [ignoreReason, setIgnoreReason] = useState('');
  const [showIgnoreInput, setShowIgnoreInput] = useState(false);

  // Human 7-element confirmation drawer before approving a single WorkItem
  const [showTaskApprovalForm, setShowTaskApprovalForm] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskObjective, setTaskObjective] = useState('');
  const [taskOwnerId, setTaskOwnerId] = useState('');
  const [taskStartDate, setTaskStartDate] = useState('');
  const [taskDueDate, setTaskDueDate] = useState('');
  const [taskPriority, setTaskPriority] = useState<Priority>('P1');
  const [taskProjectId, setTaskProjectId] = useState('');
  const [taskAcceptance, setTaskAcceptance] = useState('');
  const [allowPendingConfirm, setAllowPendingConfirm] = useState(false);

  const filtered = discoveries.filter((d) => (statusFilter === '全部' ? true : d.status === statusFilter));
  const activeDisc = discoveries.find((d) => d.id === selectedDiscoveryId) || filtered[0] || discoveries[0] || null;

  useEffect(() => {
    if (!activeDisc) return;
    setEditingDraft(false);
    setShowIgnoreInput(false);
    setShowTaskApprovalForm(false);
    setIgnoreReason('');
    setAllowPendingConfirm(false);
    setAllowProjectPendingConfirm(false);

    if (activeDisc.suggestedProjectDraft) {
      setProjectName(activeDisc.suggestedProjectDraft.name);
      setProjectObj(activeDisc.suggestedProjectDraft.objective);
      setProjectStartDate(activeDisc.suggestedProjectDraft.startDate || '');
      setProjectEndDate(activeDisc.suggestedProjectDraft.endDate || '');
    }

    const wd = activeDisc.suggestedWorkItemDraft;
    setTaskTitle(wd?.title || activeDisc.title);
    setTaskObjective(wd?.objective || activeDisc.problemSummary);
    setTaskOwnerId(wd?.ownerId || '');
    setTaskStartDate(wd?.startDate || '');
    setTaskDueDate(wd?.dueDate || '');
    setTaskPriority((wd?.priority || activeDisc.priority) as Priority);
    setTaskProjectId(wd?.projectId || '');
    setTaskAcceptance(wd?.acceptanceCriteria || '');
  }, [activeDisc?.id]);

  const handleApproveProject = () => {
    if (!activeDisc || !activeDisc.suggestedProjectDraft) return;
    void approveDiscoveryCreateProject(
      activeDisc.id,
      {
        ...activeDisc.suggestedProjectDraft,
        name: projectName.trim() || activeDisc.suggestedProjectDraft.name,
        objective: projectObj.trim() || activeDisc.suggestedProjectDraft.objective,
        startDate: projectStartDate || activeDisc.suggestedProjectDraft.startDate || '',
        endDate: projectEndDate || activeDisc.suggestedProjectDraft.endDate || '',
      },
      allowProjectPendingConfirm
    );
  };

  const handleApproveSingleTask = async () => {
    if (!activeDisc) return;
    const created = await approveDiscoveryCreateTask(
      activeDisc.id,
      {
        title: taskTitle.trim(),
        objective: taskObjective.trim(),
        ownerId: taskOwnerId,
        assigneeType: 'human',
        assigneeId: taskOwnerId,
        startDate: taskStartDate,
        dueDate: taskDueDate,
        priority: taskPriority,
        projectId: taskProjectId || null,
        acceptanceCriteria: taskAcceptance.trim(),
      },
      allowPendingConfirm
    );
    if (created) {
      setShowTaskApprovalForm(false);
    }
  };

  const linkedDeps = activeDisc
    ? (activeDisc.relatedDependencyIds || [])
        .map((id) => dependencies.find((dep) => dep.id === id))
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">AI 工作发现中心</h1>
          <p className="text-[13px] text-slate-500 mt-1">
            基于真实数据库中的多源信号、工作事项与任务依赖图谱执行关联分析与重复问题识别 · 所有建议均附可核验证据链与反证提示，须人工审批生效
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            disabled={busyAction === 'synthesize-discoveries'}
            onClick={() => void synthesizeDiscoveriesWithAI()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md whitespace-nowrap transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{busyAction === 'synthesize-discoveries' ? '主 Agent 真实库内分析中...' : 'AI 实时聚类新发现'}</span>
          </button>
          <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
            {(['全部', '待评估', '已批准', '已忽略'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 text-[13px] font-medium rounded-md whitespace-nowrap transition-colors ${
                  statusFilter === tab ? 'bg-blue-700 text-white' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Discovery List */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-100">
          {filtered.map((d) => {
            const selected = activeDisc?.id === d.id;
            return (
              <div
                key={d.id}
                onClick={() => navigate('discovery', { discoveryId: d.id })}
                className={`p-4 cursor-pointer transition-colors space-y-1.5 ${
                  selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[13px] text-slate-500">
                  <span className="tabular-nums">
                    {d.id} · {d.category}
                  </span>
                  <PriorityText priority={d.priority} />
                </div>
                <div className="text-sm font-semibold text-slate-900 leading-snug">{d.title}</div>
                {d.sourceSystems && d.sourceSystems.length > 0 && (
                  <div className="text-[13px] text-slate-500 truncate">
                    多源关联：{d.sourceSystems.join(' · ')}
                  </div>
                )}
                <div className="flex items-center justify-between text-[13px] pt-1">
                  <span className="tabular-nums text-slate-600">
                    置信度 {Math.round(d.confidence * 100)}%
                    {d.hasCounterEvidence && <span className="text-amber-700 ml-1.5">· 含反证提示</span>}
                  </span>
                  <span
                    className={
                      d.status === '已批准'
                        ? 'text-emerald-700 font-medium'
                        : d.status === '已忽略'
                          ? 'text-slate-500'
                          : 'text-blue-700 font-medium'
                    }
                  >
                    {d.status}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Right Discovery Evidence & Approval Workbench */}
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {!activeDisc ? (
            <div className="p-12 text-center text-[13px] text-slate-500">请选择左侧发现项查看证据链与建议行动</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {/* Top Summary */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-slate-500">
                  <div className="flex items-center gap-2">
                    <Compass className="w-4 h-4 text-blue-700" />
                    <span className="tabular-nums text-slate-800 font-semibold">{activeDisc.id}</span>
                    <span>·</span>
                    <span>{activeDisc.category}</span>
                    <span>·</span>
                    <PriorityText priority={activeDisc.priority} />
                  </div>
                  <div className="tabular-nums text-[13px] text-slate-600">
                    AI 置信度 <strong>{Math.round(activeDisc.confidence * 100)}%</strong> · 状态{' '}
                    <strong className={activeDisc.status === '已批准' ? 'text-emerald-700' : 'text-blue-700'}>
                      {activeDisc.status}
                    </strong>
                  </div>
                </div>

                <h2 className="text-base font-semibold text-slate-900">{activeDisc.title}</h2>
                <p className="text-sm text-slate-700 leading-relaxed">{activeDisc.problemSummary}</p>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-600 pt-1">
                  <span>
                    影响范围：<strong className="text-slate-900">{activeDisc.impactScope}</strong>
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    发现时间：<span className="tabular-nums">{activeDisc.createdAt}</span>
                  </span>
                  {activeDisc.sourceSystems && activeDisc.sourceSystems.length > 0 && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="inline-flex items-center gap-1 text-slate-700">
                        <Layers className="w-3.5 h-3.5 text-blue-700" />
                        关联来源：{activeDisc.sourceSystems.join(' / ')}
                      </span>
                    </>
                  )}
                </div>

                {activeDisc.factVerification && (
                  <div className="p-3 bg-emerald-50/70 rounded-md text-[13px] text-emerald-950 flex flex-wrap items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="font-medium">真实数据库事实核验通过：</span>
                    <span className="tabular-nums">
                      已核验 {activeDisc.factVerification.verifiedSignalCount} 条信号 ·{' '}
                      {activeDisc.factVerification.verifiedWorkItemCount} 项任务 ·{' '}
                      {activeDisc.factVerification.verifiedDependencyCount} 条依赖 ·{' '}
                      {activeDisc.factVerification.distinctSourceCount} 个渠道
                    </span>
                    {activeDisc.factVerification.strippedHallucinatedIds.length > 0 && (
                      <span className="text-amber-800">
                        （已自动剔除 {activeDisc.factVerification.strippedHallucinatedIds.length} 个未命中库内记录的引用）
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Reasoning & Counter-evidence Disclosure */}
              <div className="p-5 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 bg-slate-50/90 rounded-md space-y-1.5">
                    <div className="text-[13px] font-semibold text-slate-900 flex items-center gap-1.5">
                      <FileSearch className="w-3.5 h-3.5 text-slate-500" />
                      证据摘要
                    </div>
                    <p className="text-[13px] text-slate-600 leading-relaxed">{activeDisc.evidenceSummary}</p>
                  </div>
                  <div className="p-3.5 bg-slate-50/90 rounded-md space-y-1.5">
                    <div className="text-[13px] font-semibold text-slate-900">AI 判断理由</div>
                    <p className="text-[13px] text-slate-600 leading-relaxed">{activeDisc.aiReasoning}</p>
                  </div>
                </div>

                <div
                  className={`p-3.5 rounded-md text-[13px] flex items-start gap-2.5 ${
                    activeDisc.hasCounterEvidence
                      ? 'bg-amber-50 text-amber-950'
                      : 'bg-slate-50/90 text-slate-600'
                  }`}
                >
                  <ShieldAlert
                    className={`w-4 h-4 shrink-0 mt-0.5 ${activeDisc.hasCounterEvidence ? 'text-amber-700' : 'text-slate-500'}`}
                  />
                  <div>
                    <div className="font-semibold mb-0.5">
                      反证与边界核查：{activeDisc.hasCounterEvidence ? '存在反证或边界限制（请人工审慎评估）' : '库内暂未检索到明确反对记录'}
                    </div>
                    {activeDisc.counterEvidenceDetail && (
                      <div className="leading-relaxed">{activeDisc.counterEvidenceDetail}</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Structured Verifiable Evidence Chain + Linked Dependencies */}
              <div className="p-5 space-y-4">
                <div className="text-[13px] font-semibold text-slate-900">
                  可追溯证据链（均来自真实数据库记录，点击可溯源）
                </div>

                {activeDisc.evidenceChain && activeDisc.evidenceChain.length > 0 && (
                  <div className="divide-y divide-slate-200/70 bg-slate-50/60 rounded-md overflow-hidden">
                    {activeDisc.evidenceChain.map((node, idx) => {
                      const canJumpSignal = node.kind === 'signal';
                      const canJumpWorkItem = node.kind === 'work_item';
                      const kindLabel =
                        node.kind === 'signal'
                          ? '原始信号'
                          : node.kind === 'work_item'
                            ? '库内任务'
                            : node.kind === 'dependency'
                              ? '依赖链路'
                              : '归档证据';
                      return (
                        <div
                          key={`${node.kind}-${node.id}-${idx}`}
                          onClick={() => {
                            if (canJumpSignal) navigate('inbox', { signalId: node.id });
                            else if (canJumpWorkItem) navigate('workitems', { workItemId: node.id });
                          }}
                          className={`p-3 text-[13px] space-y-1 ${
                            canJumpSignal || canJumpWorkItem ? 'cursor-pointer hover:bg-slate-100/80 transition-colors' : ''
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-slate-500">
                            <span className="tabular-nums">
                              [{kindLabel}] {node.id} · {node.sourceSystem}
                              {node.sourceExternalId ? ` (${node.sourceExternalId})` : ''}
                            </span>
                            <span className="tabular-nums">
                              {node.status ? `${node.status}` : ''}
                              {node.timestamp ? ` · ${node.timestamp}` : ''}
                            </span>
                          </div>
                          <div className="font-medium text-slate-900">{node.title}</div>
                          {node.excerpt && <div className="text-[13px] text-slate-600">{node.excerpt}</div>}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1.5">
                    <div className="text-[13px] font-medium text-slate-500 tabular-nums">关联收件箱信号 ({activeDisc.relatedSignalIds.length})</div>
                    <div className="divide-y divide-slate-200/70 bg-slate-50/70 rounded-md overflow-hidden">
                      {activeDisc.relatedSignalIds.map((sid) => {
                        const sig = signals.find((s) => s.id === sid);
                        return (
                          <button
                            key={sid}
                            type="button"
                            onClick={() => navigate('inbox', { signalId: sid })}
                            className="w-full text-left p-2.5 hover:bg-slate-100/80 text-[13px] transition-colors"
                          >
                            <div className="tabular-nums text-[13px] text-slate-500">
                              {sig?.sourceSystem} · {sig?.sourceExternalId || sid}
                            </div>
                            <div className="font-medium text-slate-800 truncate">{sig?.title || sid}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[13px] font-medium text-slate-500 tabular-nums">关联已有任务 ({activeDisc.relatedWorkItemIds.length})</div>
                    <div className="divide-y divide-slate-200/70 bg-slate-50/70 rounded-md overflow-hidden">
                      {activeDisc.relatedWorkItemIds.map((wid) => {
                        const wi = workItems.find((w) => w.id === wid);
                        return (
                          <button
                            key={wid}
                            type="button"
                            onClick={() => navigate('workitems', { workItemId: wid })}
                            className="w-full text-left p-2.5 hover:bg-slate-100/80 text-[13px] transition-colors"
                          >
                            <div className="tabular-nums text-[13px] text-slate-500">
                              {wid} · {wi?.status}
                            </div>
                            <div className="font-medium text-slate-800 truncate">{wi?.title || wid}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {linkedDeps.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[13px] font-medium text-slate-500 flex items-center gap-1 tabular-nums">
                      <GitBranch className="w-3.5 h-3.5" />
                      关联任务依赖关系 ({linkedDeps.length})
                    </div>
                    <div className="divide-y divide-slate-200/70 bg-slate-50/80 rounded-md overflow-hidden">
                      {linkedDeps.map((dep) => {
                        const fromWi = workItems.find((w) => w.id === dep.fromWorkItemId);
                        const toWi = workItems.find((w) => w.id === dep.toWorkItemId);
                        return (
                          <div
                            key={dep.id}
                            className="p-2.5 text-[13px] flex flex-wrap items-center justify-between gap-2"
                          >
                            <span className="tabular-nums text-slate-800 font-medium">
                              {dep.fromWorkItemId}（{fromWi?.status || '未知'}） → [{dep.type}] → {dep.toWorkItemId}（
                              {toWi?.status || '未知'}）
                            </span>
                            {dep.note && <span className="text-[13px] text-slate-600">{dep.note}</span>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Proposed Action Blueprint & Human Approval Controls */}
              <div className="p-5 space-y-4 bg-slate-50/40">
                <div className="flex items-center justify-between">
                  <div className="text-[13px] font-semibold text-slate-900">
                    AI 建议行动：{activeDisc.suggestedActionLabel}
                  </div>
                  {activeDisc.status === '待评估' && activeDisc.suggestedProjectDraft && canApproveDiscovery && (
                    <button
                      type="button"
                      onClick={() => setEditingDraft(!editingDraft)}
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      {editingDraft ? '收起修改' : '修改立项方案'}
                    </button>
                  )}
                </div>

                {/* Project Proposal Preview / Editor */}
                {activeDisc.suggestedProjectDraft && (
                  <div className="bg-white border border-slate-200/80 rounded-md p-4 space-y-3">
                    {editingDraft ? (
                      <div className="space-y-2.5">
                        <div>
                          <label className="block text-[13px] text-slate-600 mb-1">立项项目名称</label>
                          <input
                            value={projectName}
                            onChange={(e) => setProjectName(e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label className="block text-[13px] text-slate-600 mb-1">项目目标</label>
                          <textarea
                            rows={2}
                            value={projectObj}
                            onChange={(e) => setProjectObj(e.target.value)}
                            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">项目开始日期 *</label>
                            <input
                              type="date"
                              value={projectStartDate}
                              onChange={(e) => setProjectStartDate(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">项目结束日期 *</label>
                            <input
                              type="date"
                              value={projectEndDate}
                              onChange={(e) => setProjectEndDate(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                            />
                          </div>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600">
                          <input
                            type="checkbox"
                            checked={allowProjectPendingConfirm}
                            onChange={(e) => setAllowProjectPendingConfirm(e.target.checked)}
                          />
                          <span>允许七要素未齐全的子任务暂存为「待确认」（禁止进入正式执行）</span>
                        </label>
                      </div>
                    ) : (
                      <div>
                        <div className="text-sm font-semibold text-slate-900">
                          {projectName || activeDisc.suggestedProjectDraft.name}
                        </div>
                        <div className="text-[13px] text-slate-600 mt-1">
                          {projectObj || activeDisc.suggestedProjectDraft.objective}
                        </div>
                        <div className="text-[13px] text-slate-500 tabular-nums mt-1.5">
                          项目周期：{projectStartDate || activeDisc.suggestedProjectDraft.startDate || '未填写'} ~{' '}
                          {projectEndDate || activeDisc.suggestedProjectDraft.endDate || '未填写'}
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <div className="text-[13px] font-medium text-slate-600">
                        人工审批通过后将生成的协同子任务（服务端将逐项校验严格七要素并建立前置依赖）：
                      </div>
                      <div className="divide-y divide-slate-200/70 bg-slate-50/80 rounded-md overflow-hidden">
                        {activeDisc.suggestedProjectDraft.subtasks.map((st, idx) => {
                          const assigneeName =
                            st.assigneeType === 'agent'
                              ? agents.find((a) => a.id === st.assigneeId)?.name
                              : users.find((u) => u.id === st.assigneeId)?.name;
                          return (
                            <div key={idx} className="p-2.5 text-[13px]">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-slate-900 tabular-nums">
                                  0{idx + 1}. {st.title}
                                </span>
                                <span className="tabular-nums text-[13px] text-slate-500 shrink-0">
                                  {assigneeName || '待指定'} · 截止 {st.dueDate || '待定'}
                                </span>
                              </div>
                              <div className="text-[13px] text-slate-600 mt-1">交付标准：{st.acceptanceCriteria}</div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Decision Result if already processed */}
                {activeDisc.status !== '待评估' ? (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md flex flex-wrap items-center justify-between gap-3">
                    <div className="text-[13px] text-emerald-950">
                      <strong>人工审批处置记录：</strong>
                      {activeDisc.decisionNote}
                    </div>
                    {activeDisc.createdProjectId && (
                      <button
                        type="button"
                        onClick={() => navigate('projects', { projectId: activeDisc.createdProjectId })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap transition-colors"
                      >
                        查看已创建的项目 {activeDisc.createdProjectId}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(activeDisc.createdWorkItemId || activeDisc.linkedWorkItemId) && (
                      <button
                        type="button"
                        onClick={() =>
                          navigate('workitems', {
                            workItemId: activeDisc.createdWorkItemId || activeDisc.linkedWorkItemId,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap transition-colors"
                      >
                        查看{activeDisc.createdWorkItemId ? '已创建' : '已关联'}的任务{' '}
                        {activeDisc.createdWorkItemId || activeDisc.linkedWorkItemId}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {!canApproveDiscovery && (
                      <div className="p-3 bg-amber-50 rounded-md text-[13px] text-amber-900">
                        当前账号不具备「AI 发现审批」权限，需由部门负责人或企业高管完成人工审批后方可创建项目或任务。
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2.5">
                      {activeDisc.suggestedProjectDraft && (
                        <button
                          type="button"
                          disabled={!canApproveDiscovery}
                          onClick={handleApproveProject}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          人工批准创建项目并生成子任务
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!canApproveDiscovery}
                        onClick={() => setShowTaskApprovalForm(!showTaskApprovalForm)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors"
                      >
                        {showTaskApprovalForm ? '收起建单审批表单' : '核对七要素并批准创建任务'}
                      </button>
                      <button
                        type="button"
                        disabled={!canApproveDiscovery}
                        onClick={() => setShowIgnoreInput(!showIgnoreInput)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        驳回/忽略建议
                      </button>
                    </div>

                    {/* 7-Element Human Confirmation Form before approving task creation */}
                    {showTaskApprovalForm && (
                      <div className="p-4 bg-white border border-blue-200 rounded-md space-y-3">
                        <div className="text-[13px] font-semibold text-slate-900">
                          人工审批建单 · 严格七要素确认（严禁系统自动编造缺失要素）
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                          <div className="md:col-span-2">
                            <label className="block text-[13px] text-slate-600 mb-1">任务标题 *</label>
                            <input
                              value={taskTitle}
                              onChange={(e) => setTaskTitle(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-[13px] text-slate-600 mb-1">① 明确目标 *</label>
                            <textarea
                              rows={2}
                              value={taskObjective}
                              onChange={(e) => setTaskObjective(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                            />
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">② 责任人 *</label>
                            <select
                              value={taskOwnerId}
                              onChange={(e) => setTaskOwnerId(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                            >
                              <option value="">-- 请人工指定责任人 --</option>
                              {users.map((u) => (
                                <option key={u.id} value={u.id}>
                                  {u.name}（{u.title}）
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">⑦ 归属项目 *</label>
                            <select
                              value={taskProjectId}
                              onChange={(e) => setTaskProjectId(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                            >
                              <option value="">-- 请人工选择归属项目 --</option>
                              {projects.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.id} · {p.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">③ 开始时间 *</label>
                            <input
                              type="date"
                              value={taskStartDate}
                              onChange={(e) => setTaskStartDate(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">④ 截止时间 *</label>
                            <input
                              type="date"
                              value={taskDueDate}
                              onChange={(e) => setTaskDueDate(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[13px] text-slate-600 mb-1">⑤ 优先级 *</label>
                            <select
                              value={taskPriority}
                              onChange={(e) => setTaskPriority(e.target.value as Priority)}
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                            >
                              {(['P0', 'P1', 'P2', 'P3'] as const).map((p) => (
                                <option key={p} value={p}>
                                  {p}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-[13px] text-slate-600 mb-1">⑥ 交付验收标准 *</label>
                            <input
                              value={taskAcceptance}
                              onChange={(e) => setTaskAcceptance(e.target.value)}
                              placeholder="填写可客观核验的交付物与验收标准"
                              className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md"
                            />
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                          <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600">
                            <input
                              type="checkbox"
                              checked={allowPendingConfirm}
                              onChange={(e) => setAllowPendingConfirm(e.target.checked)}
                            />
                            信息暂不完整时允许先以「待确认」状态建单（不进入正式执行）
                          </label>
                          <button
                            type="button"
                            onClick={() => void handleApproveSingleTask()}
                            className="px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                          >
                            确认审批并创建任务
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Link to existing work option */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70">
                      <Link2 className="w-3.5 h-3.5 text-slate-500" />
                      <span className="text-[13px] text-slate-600">或审批归并至现有任务（挂载证据链）：</span>
                      <select
                        value={linkWorkItemId}
                        onChange={(e) => setLinkWorkItemId(e.target.value)}
                        className="text-[13px] border border-slate-300 bg-white rounded-md px-2.5 py-1.5 max-w-xs"
                      >
                        {workItems.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.id} · {w.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!canApproveDiscovery || !linkWorkItemId}
                        onClick={() =>
                          void approveDiscoveryLinkExisting(activeDisc.id, linkWorkItemId, '归并至既有任务跟踪')
                        }
                        className="px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-md transition-colors"
                      >
                        审批并关联证据
                      </button>
                    </div>

                    {showIgnoreInput && (
                      <div className="flex items-center gap-2 pt-2">
                        <input
                          value={ignoreReason}
                          onChange={(e) => setIgnoreReason(e.target.value)}
                          placeholder="说明驳回/忽略此 AI 建议的原因（例如：已有其他专项覆盖）"
                          className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          onClick={() => void ignoreDiscovery(activeDisc.id, ignoreReason)}
                          className="px-3.5 py-1.5 text-[13px] font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors"
                        >
                          确认驳回
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
