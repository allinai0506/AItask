import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Edit3,
  FileSearch,
  Link2,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { PriorityText } from '../shared/StatusLabels';

export function DiscoveryView() {
  const {
    discoveries,
    signals,
    workItems,
    projects,
    users,
    agents,
    selectedDiscoveryId,
    navigate,
    approveDiscoveryCreateProject,
    approveDiscoveryCreateTask,
    approveDiscoveryLinkExisting,
    ignoreDiscovery,
    synthesizeDiscoveriesWithAI,
    busyAction,
  } = useAppStore();

  const [statusFilter, setStatusFilter] = useState<'全部' | '待评估' | '已批准' | '已忽略'>('全部');
  const [editingDraft, setEditingDraft] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectObj, setProjectObj] = useState('');
  const [linkWorkItemId, setLinkWorkItemId] = useState(workItems[0]?.id || '');
  const [ignoreReason, setIgnoreReason] = useState('');
  const [showIgnoreInput, setShowIgnoreInput] = useState(false);

  const filtered = discoveries.filter((d) => (statusFilter === '全部' ? true : d.status === statusFilter));
  const activeDisc = discoveries.find((d) => d.id === selectedDiscoveryId) || filtered[0] || discoveries[0] || null;

  useEffect(() => {
    if (!activeDisc) return;
    setEditingDraft(false);
    setShowIgnoreInput(false);
    setIgnoreReason('');
    if (activeDisc.suggestedProjectDraft) {
      setProjectName(activeDisc.suggestedProjectDraft.name);
      setProjectObj(activeDisc.suggestedProjectDraft.objective);
    }
  }, [activeDisc?.id]);

  const handleApproveProject = () => {
    if (!activeDisc || !activeDisc.suggestedProjectDraft) return;
    approveDiscoveryCreateProject(activeDisc.id, {
      ...activeDisc.suggestedProjectDraft,
      name: projectName.trim() || activeDisc.suggestedProjectDraft.name,
      objective: projectObj.trim() || activeDisc.suggestedProjectDraft.objective,
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">AI 工作发现中心 Work Discovery</h1>
          <p className="text-xs text-slate-500 mt-1">
            AI 持续关联收件箱信号与现有任务，主动识别共性问题、潜在项目与依赖风险 · 所有建议均附证据与反证，须人工审批生效
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            disabled={busyAction === 'synthesize-discoveries'}
            onClick={() => void synthesizeDiscoveriesWithAI()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 rounded-md whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{busyAction === 'synthesize-discoveries' ? '主 Agent 实时聚类中...' : 'AI 实时聚类新发现'}</span>
          </button>
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(['全部', '待评估', '已批准', '已忽略'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                  statusFilter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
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
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-mono">{d.id} · {d.category}</span>
                  <PriorityText priority={d.priority} />
                </div>
                <div className="text-sm font-medium text-slate-900 leading-snug">{d.title}</div>
                <div className="flex items-center justify-between text-[11px] pt-1">
                  <span className="font-mono text-slate-500">
                    置信度 {Math.round(d.confidence * 100)}%
                    {d.hasCounterEvidence && <span className="text-amber-700 ml-1.5">· 含反对证据</span>}
                  </span>
                  <span
                    className={
                      d.status === '已批准'
                        ? 'text-emerald-700 font-medium'
                        : d.status === '已忽略'
                          ? 'text-slate-400'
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
            <div className="p-12 text-center text-xs text-slate-400">请选择左侧发现项查看证据链与建议行动</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {/* Top Summary */}
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <div className="flex items-center gap-2">
                    <Compass className="w-4 h-4 text-blue-600" />
                    <span className="font-mono text-slate-800 font-semibold">{activeDisc.id}</span>
                    <span>·</span>
                    <span>{activeDisc.category}</span>
                    <span>·</span>
                    <PriorityText priority={activeDisc.priority} />
                  </div>
                  <div className="font-mono text-xs text-slate-600">
                    AI 置信度 <strong>{Math.round(activeDisc.confidence * 100)}%</strong> · 状态{' '}
                    <strong className={activeDisc.status === '已批准' ? 'text-emerald-700' : 'text-blue-700'}>
                      {activeDisc.status}
                    </strong>
                  </div>
                </div>

                <h2 className="text-base font-semibold text-slate-900">{activeDisc.title}</h2>
                <p className="text-xs text-slate-700 leading-relaxed">{activeDisc.problemSummary}</p>

                <div className="text-xs text-slate-500 pt-1">
                  影响范围：<strong className="text-slate-800">{activeDisc.impactScope}</strong>
                  <span className="mx-2 text-slate-300">·</span>
                  发现时间：<span className="font-mono">{activeDisc.createdAt}</span>
                </div>
              </div>

              {/* Counter-evidence Disclosure (Critical Principle: Do not treat AI as blind fact) */}
              <div className="p-5 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-md space-y-1.5">
                    <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                      <FileSearch className="w-3.5 h-3.5 text-slate-500" />
                      证据摘要
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{activeDisc.evidenceSummary}</p>
                  </div>
                  <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-md space-y-1.5">
                    <div className="text-xs font-semibold text-slate-900">AI 判断理由</div>
                    <p className="text-xs text-slate-600 leading-relaxed">{activeDisc.aiReasoning}</p>
                  </div>
                </div>

                <div
                  className={`p-3.5 rounded-md border text-xs flex items-start gap-2.5 ${
                    activeDisc.hasCounterEvidence
                      ? 'bg-amber-50 border-amber-200 text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                  }`}
                >
                  <ShieldAlert
                    className={`w-4 h-4 shrink-0 mt-0.5 ${activeDisc.hasCounterEvidence ? 'text-amber-700' : 'text-slate-400'}`}
                  />
                  <div>
                    <div className="font-semibold mb-0.5">
                      是否存在反对证据：{activeDisc.hasCounterEvidence ? '存在部分反对证据（请人工审慎评估）' : '暂未检索到明确反对证据'}
                    </div>
                    {activeDisc.counterEvidenceDetail && (
                      <div className="leading-relaxed">{activeDisc.counterEvidenceDetail}</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Linked Sources & Existing WorkItems */}
              <div className="p-5 space-y-3">
                <div className="text-xs font-semibold text-slate-900">关联原始信号与现有工作（点击溯源）</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400">关联收件箱信号 ({activeDisc.relatedSignalIds.length})</div>
                    {activeDisc.relatedSignalIds.map((sid) => {
                      const sig = signals.find((s) => s.id === sid);
                      return (
                        <button
                          key={sid}
                          type="button"
                          onClick={() => navigate('inbox', { signalId: sid })}
                          className="w-full text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 text-xs transition-colors"
                        >
                          <div className="font-mono text-[11px] text-slate-500">
                            {sig?.sourceSystem} · {sig?.sourceExternalId || sid}
                          </div>
                          <div className="font-medium text-slate-800 truncate">{sig?.title || sid}</div>
                        </button>
                      );
                    })}
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400">关联已有任务 ({activeDisc.relatedWorkItemIds.length})</div>
                    {activeDisc.relatedWorkItemIds.map((wid) => {
                      const wi = workItems.find((w) => w.id === wid);
                      return (
                        <button
                          key={wid}
                          type="button"
                          onClick={() => navigate('workitems', { workItemId: wid })}
                          className="w-full text-left p-2.5 rounded border border-slate-200 hover:bg-slate-50 text-xs transition-colors"
                        >
                          <div className="font-mono text-[11px] text-slate-500">
                            {wid} · {wi?.status}
                          </div>
                          <div className="font-medium text-slate-800 truncate">{wi?.title || wid}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Proposed Action Blueprint & Human Approval Controls */}
              <div className="p-5 space-y-4 bg-slate-50/40">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-slate-900">
                    AI 建议行动：{activeDisc.suggestedActionLabel}
                  </div>
                  {activeDisc.status === '待评估' && activeDisc.suggestedProjectDraft && (
                    <button
                      type="button"
                      onClick={() => setEditingDraft(!editingDraft)}
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      {editingDraft ? '收起修改' : '修改建议方案'}
                    </button>
                  )}
                </div>

                {/* Project Proposal Preview / Editor (Flow B) */}
                {activeDisc.suggestedProjectDraft && (
                  <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
                    {editingDraft ? (
                      <div className="space-y-2.5">
                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">立项项目名称</label>
                          <input
                            value={projectName}
                            onChange={(e) => setProjectName(e.target.value)}
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">项目目标</label>
                          <textarea
                            rows={2}
                            value={projectObj}
                            onChange={(e) => setProjectObj(e.target.value)}
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div className="text-sm font-semibold text-slate-900">{projectName || activeDisc.suggestedProjectDraft.name}</div>
                        <div className="text-xs text-slate-600 mt-1">{projectObj || activeDisc.suggestedProjectDraft.objective}</div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <div className="text-[11px] font-medium text-slate-500">
                        批准后将自动生成的协同子任务（含前置依赖链路）：
                      </div>
                      {activeDisc.suggestedProjectDraft.subtasks.map((st, idx) => {
                        const assigneeName =
                          st.assigneeType === 'agent'
                            ? agents.find((a) => a.id === st.assigneeId)?.name
                            : users.find((u) => u.id === st.assigneeId)?.name;
                        return (
                          <div key={idx} className="p-2.5 bg-slate-50 rounded border border-slate-200/70 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-900">
                                0{idx + 1}. {st.title}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                {assigneeName} · 截止 {st.dueDate}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-1">交付标准：{st.acceptanceCriteria}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Decision Result if already processed */}
                {activeDisc.status !== '待评估' ? (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-emerald-950">
                      <strong>人工处置记录：</strong>
                      {activeDisc.decisionNote}
                    </div>
                    {activeDisc.createdProjectId && (
                      <button
                        type="button"
                        onClick={() => navigate('projects', { projectId: activeDisc.createdProjectId })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                      >
                        查看已创建的项目 {activeDisc.createdProjectId} 及自动生成的子任务
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {activeDisc.createdWorkItemId && (
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: activeDisc.createdWorkItemId })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                      >
                        查看已创建的任务 {activeDisc.createdWorkItemId}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {activeDisc.suggestedProjectDraft && (
                        <button
                          type="button"
                          onClick={handleApproveProject}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          批准创建项目并生成子任务
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => approveDiscoveryCreateTask(activeDisc.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                      >
                        创建单个任务
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowIgnoreInput(!showIgnoreInput)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        忽略建议
                      </button>
                    </div>

                    {/* Link to existing work option */}
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70">
                      <Link2 className="w-3.5 h-3.5 text-slate-400" />
                      <span className="text-xs text-slate-500">或直接关联至现有任务：</span>
                      <select
                        value={linkWorkItemId}
                        onChange={(e) => setLinkWorkItemId(e.target.value)}
                        className="text-xs border border-slate-300 bg-white rounded px-2 py-1 max-w-xs"
                      >
                        {workItems.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.id} · {w.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => approveDiscoveryLinkExisting(activeDisc.id, linkWorkItemId, '归并至既有任务跟踪')}
                        className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                      >
                        确认关联
                      </button>
                    </div>

                    {showIgnoreInput && (
                      <div className="flex items-center gap-2 pt-2">
                        <input
                          value={ignoreReason}
                          onChange={(e) => setIgnoreReason(e.target.value)}
                          placeholder="说明忽略此 AI 建议的原因（例如：已有其他专项覆盖）"
                          className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                        />
                        <button
                          type="button"
                          onClick={() => ignoreDiscovery(activeDisc.id, ignoreReason)}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-slate-800 rounded-md"
                        >
                          确认忽略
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
