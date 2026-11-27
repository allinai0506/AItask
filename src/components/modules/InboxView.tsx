import {
  AlertCircle,
  CheckCircle2,
  FileUp,
  GitMerge,
  Link2,
  Plus,
  Send,
  Sparkles,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Priority, SevenElementsDraft, Signal, SignalStatus } from '../../types/domain';
import { addDaysStr, getTodayStr } from '../../utils/metrics';
import { PriorityBadge, SignalStatusBadge, SourceBadge } from '../shared/StatusLabels';

const STATUS_TABS: ('全部' | SignalStatus)[] = [
  '全部',
  '待 AI 处理',
  '待人工确认',
  '已转化为任务',
  '已关联现有任务',
  '已忽略',
  '处理失败',
];

export function InboxView() {
  const {
    signals,
    workItems,
    projects,
    users,
    agents,
    selectedSignalId,
    busyAction,
    navigate,
    runAiAnalysisOnSignal,
    uploadMeetingMinutes,
    convertSignalToWorkItem,
    linkSignalToWorkItem,
    linkSignalToProject,
    mergeDuplicateSignal,
    ignoreSignal,
    transferSignalToHuman,
    submitManualSignal,
  } = useAppStore();

  const [statusFilter, setStatusFilter] = useState<'全部' | SignalStatus>('全部');
  const [sourceFilter, setSourceFilter] = useState<string>('全部');
  const [actionMode, setActionMode] = useState<
    'create_task' | 'link_task' | 'link_project' | 'merge' | 'ignore' | 'transfer'
  >('create_task');

  const [activeDraftIndex, setActiveDraftIndex] = useState(0);
  const [draft, setDraft] = useState<SevenElementsDraft>({
    title: '',
    objective: '',
    ownerId: '',
    assigneeType: 'human',
    assigneeId: '',
    startDate: '',
    dueDate: '',
    priority: '' as Priority,
    acceptanceCriteria: '',
    projectId: null,
    missingFields: [],
  });
  const [targetWorkItemId, setTargetWorkItemId] = useState(workItems[0]?.id || '');
  const [targetProjectId, setTargetProjectId] = useState(projects[0]?.id || '');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [ignoreReason, setIgnoreReason] = useState('');
  const [reviewerId, setReviewerId] = useState(users[1]?.id || 'usr-lin');
  const [transferNote, setTransferNote] = useState('');

  // Manual intake / Meeting minutes upload modal
  const [manualOpen, setManualOpen] = useState(false);
  const [intakeTab, setIntakeTab] = useState<'minutes' | 'manual'>('minutes');
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [manualPriority, setManualPriority] = useState<Priority>('P1');
  const [minutesSource, setMinutesSource] = useState<'腾讯会议' | '会议纪要'>('腾讯会议');
  const [minutesFileName, setMinutesFileName] = useState('meeting-minutes.txt');
  const [autoAnalyzeMinutes, setAutoAnalyzeMinutes] = useState(true);

  const filteredSignals = signals.filter((s) => {
    const matchStatus = statusFilter === '全部' || s.status === statusFilter;
    const matchSource = sourceFilter === '全部' || s.sourceSystem === sourceFilter;
    return matchStatus && matchSource;
  });

  const selectedSignal: Signal | undefined =
    signals.find((s) => s.id === selectedSignalId) || filteredSignals[0] || signals[0];

  useEffect(() => {
    if (!selectedSignal) return;
    setActiveDraftIndex(0);
    const list = selectedSignal.extractedDrafts?.length
      ? selectedSignal.extractedDrafts
      : selectedSignal.sevenElementsDraft
        ? [selectedSignal.sevenElementsDraft]
        : [];
    const primary = list[0];
    if (primary) {
      setDraft({
        ...primary,
        startDate: primary.startDate || '',
        dueDate: primary.dueDate || '',
        projectId: primary.projectId ?? selectedSignal.suggestedTargetProjectId ?? null,
      });
    } else {
      setDraft({
        title: selectedSignal.title,
        objective: '',
        ownerId: '',
        assigneeType: 'human',
        assigneeId: '',
        startDate: '',
        dueDate: '',
        priority: '' as Priority,
        acceptanceCriteria: '',
        projectId: selectedSignal.suggestedTargetProjectId || null,
        missingFields: ['目标', '责任人', '开始时间', '截止时间', '优先级', '交付标准', '关联项目'],
      });
    }
    if (selectedSignal.suggestedTargetWorkItemId) {
      setTargetWorkItemId(selectedSignal.suggestedTargetWorkItemId);
    }
    if (selectedSignal.suggestedTargetProjectId) {
      setTargetProjectId(selectedSignal.suggestedTargetProjectId);
    }
    if (selectedSignal.duplicateOfSignalId) {
      setMergeTargetId(selectedSignal.duplicateOfSignalId);
    }
    if (selectedSignal.aiSuggestedAction === '关联已有任务') setActionMode('link_task');
    else if (selectedSignal.aiSuggestedAction === '合并重复信息') setActionMode('merge');
    else if (selectedSignal.aiSuggestedAction === '无需处理') setActionMode('ignore');
    else setActionMode('create_task');
  }, [selectedSignal?.id, selectedSignal?.status, selectedSignal?.extractedDrafts?.length]);

  const handleSelectDraftTab = (idx: number) => {
    setActiveDraftIndex(idx);
    const d = selectedSignal?.extractedDrafts?.[idx];
    if (d) setDraft({ ...d });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMinutesFileName(file.name);
    if (!manualTitle) setManualTitle(`会议纪要：${file.name.replace(/\.[^.]+$/, '')}`);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setManualContent(reader.result);
    };
    reader.readAsText(file, 'utf-8');
  };

  const missingCheck = () => {
    const miss: string[] = [];
    if (!draft.objective.trim()) miss.push('1.目标');
    if (!draft.ownerId) miss.push('2.责任人');
    if (!draft.startDate) miss.push('3.开始时间');
    if (!draft.dueDate) miss.push('4.截止时间');
    if (!draft.priority) miss.push('5.优先级');
    if (!draft.acceptanceCriteria.trim()) miss.push('6.交付标准');
    if (!draft.projectId) miss.push('7.关联项目');
    return miss;
  };
  const liveMissing = missingCheck();
  const dateConflict = Boolean(draft.startDate && draft.dueDate && draft.startDate > draft.dueDate);
  const canConvert = liveMissing.length === 0 && !dateConflict && Boolean(draft.title.trim());

  const handleConfirmConvert = async () => {
    if (!selectedSignal || !canConvert) return;
    const created = await convertSignalToWorkItem(selectedSignal.id, draft, draft.projectId, false);
    if (created) {
      navigate('workitems', { workItemId: created.id });
    }
  };

  const handleStagePendingConvert = async () => {
    if (!selectedSignal || !draft.title.trim()) return;
    const created = await convertSignalToWorkItem(selectedSignal.id, draft, draft.projectId, true);
    if (created) {
      navigate('workitems', { workItemId: created.id });
    }
  };

  const uniqueSources = Array.from(new Set(signals.map((s) => s.sourceSystem)));
  const isAnalyzing = Boolean(selectedSignal && busyAction === `analyze:${selectedSignal.id}`);

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900">统一工作收件箱 & 现场信息采集 Skill</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            多源信号先经 FieldSight 采集 Skill 真实大模型提取多任务与严格七要素，人工核验齐全后方准转化为正式工作事项
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setIntakeTab('minutes');
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>上传会议纪要 / 腾讯会议转写</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIntakeTab('manual');
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>人工录入信号</span>
          </button>
        </div>
      </div>

      {/* Status Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {STATUS_TABS.map((tab) => {
            const count = tab === '全部' ? signals.length : signals.filter((s) => s.status === tab).length;
            const active = statusFilter === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-2.5 py-1 text-xs rounded-md transition-colors ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab} <span className="font-mono opacity-75 ml-0.5">{count}</span>
              </button>
            );
          })}
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="text-xs bg-slate-50 border border-slate-200 rounded px-2.5 py-1 text-slate-700"
        >
          <option value="全部">全部来源系统</option>
          {uniqueSources.map((src) => (
            <option key={src} value={src}>
              {src}
            </option>
          ))}
        </select>
      </div>

      {/* Split Master-Detail */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left Signal List */}
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs text-slate-500">
            <span>工作信号队列 ({filteredSignals.length})</span>
            <span>保留原始外部 ID</span>
          </div>
          <div className="divide-y divide-slate-100 max-h-[720px] overflow-y-auto">
            {filteredSignals.map((sig) => {
              const active = selectedSignal?.id === sig.id;
              return (
                <button
                  key={sig.id}
                  type="button"
                  onClick={() => navigate('inbox', { signalId: sig.id })}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SourceBadge source={sig.sourceSystem} />
                      <span className="font-mono text-[11px] text-slate-400 truncate">{sig.sourceExternalId}</span>
                    </div>
                    <SignalStatusBadge status={sig.status} />
                  </div>
                  <div className={`text-xs font-semibold line-clamp-1 ${active ? 'text-blue-900' : 'text-slate-900'}`}>
                    {sig.title}
                  </div>
                  <p className="text-[11px] text-slate-500 line-clamp-2 mt-1">{sig.summary}</p>
                  <div className="flex items-center justify-between mt-2 text-[11px] text-slate-400">
                    <span>{sig.aiRecognizedIntent}</span>
                    <span className="font-mono tabular-nums">{sig.receivedAt.slice(5)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Detail & Strict 7-Element Workbench */}
        {selectedSignal ? (
          <div className="xl:col-span-8 space-y-4">
            {/* Raw Source & AI Reasoning Card */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-mono font-semibold text-slate-500">{selectedSignal.id}</span>
                    <SourceBadge source={selectedSignal.sourceSystem} />
                    <span className="font-mono text-slate-500">原始 ID: {selectedSignal.sourceExternalId}</span>
                    <SignalStatusBadge status={selectedSignal.status} />
                  </div>
                  <h2 className="text-base font-bold text-slate-900">{selectedSignal.title}</h2>
                </div>
                <button
                  type="button"
                  disabled={isAnalyzing}
                  onClick={() => void runAiAnalysisOnSignal(selectedSignal.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 rounded-md"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{isAnalyzing ? 'FieldSight 真实大模型解析中...' : '调用现场采集 Skill 真实 AI 解析'}</span>
                </button>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">原始业务信息（只读留痕）</div>
                <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 text-xs text-slate-700 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                  {selectedSignal.rawContent}
                </div>
              </div>

              <div className="bg-indigo-50/40 border border-indigo-200/80 rounded-md p-3.5 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-indigo-900">
                    FieldSight 现场信息采集 Skill 识别结论：{selectedSignal.aiRecognizedIntent}
                  </span>
                  <span className="font-mono text-indigo-700 tabular-nums">
                    建议动作：{selectedSignal.aiSuggestedAction} · 置信度 {Math.round(selectedSignal.aiConfidence * 100)}%
                  </span>
                </div>
                <p className="text-xs text-slate-700 leading-relaxed">{selectedSignal.aiReasoning}</p>
                {selectedSignal.convertedWorkItemId && (
                  <button
                    type="button"
                    onClick={() => navigate('workitems', { workItemId: selectedSignal.convertedWorkItemId })}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    → 查看已转化正式任务 {selectedSignal.convertedWorkItemId}
                  </button>
                )}
              </div>
            </div>

            {/* 6 Disposal Modes */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3">
                {[
                  { id: 'create_task', label: '1. 核验七要素并创建任务', icon: CheckCircle2 },
                  { id: 'link_task', label: '2. 关联已有任务', icon: Link2 },
                  { id: 'link_project', label: '3. 关联已有项目', icon: Link2 },
                  { id: 'merge', label: '4. 合并重复信息', icon: GitMerge },
                  { id: 'ignore', label: '5. 标记无需处理', icon: XCircle },
                  { id: 'transfer', label: '6. 转交人工判断', icon: UserCheck },
                ].map((m) => {
                  const Icon = m.icon;
                  const active = actionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setActionMode(m.id as typeof actionMode)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md transition-colors ${
                        active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>

              {actionMode === 'create_task' && (
                <div className="space-y-3.5">
                  {/* Multi-task extracted drafts switcher */}
                  {selectedSignal.extractedDrafts && selectedSignal.extractedDrafts.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 bg-blue-50/50 border border-blue-200 rounded-md p-2.5">
                      <span className="text-xs font-semibold text-blue-900 mr-1">
                        一次提取出 {selectedSignal.extractedDrafts.length} 条独立任务草案：
                      </span>
                      {selectedSignal.extractedDrafts.map((d, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleSelectDraftTab(idx)}
                          className={`px-2.5 py-1 text-xs rounded ${
                            activeDraftIndex === idx
                              ? 'bg-blue-600 text-white font-medium'
                              : 'bg-white border border-blue-200 text-blue-800 hover:bg-blue-100'
                          }`}
                        >
                          任务 #{idx + 1}：{d.title.slice(0, 14)}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Strict 7-element completeness indicator */}
                  {liveMissing.length > 0 || dateConflict ? (
                    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">
                          严格七要素阻断提示：未补齐前禁止转化为正式可执行任务（系统绝不自动编造缺失项）
                        </div>
                        {liveMissing.length > 0 && (
                          <div className="mt-1">当前缺失要素：{liveMissing.join('、')}</div>
                        )}
                        {dateConflict && <div className="mt-1 text-red-700">逻辑冲突：开始时间晚于截止时间</div>}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2 text-xs text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>严格七要素（目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目）全部核验通过，可转为正式任务。</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">任务标题 *</label>
                      <input
                        value={draft.title}
                        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">1. 目标 *</label>
                      <textarea
                        rows={2}
                        value={draft.objective}
                        onChange={(e) => setDraft({ ...draft, objective: e.target.value })}
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">2. 责任人 *</label>
                      <select
                        value={draft.ownerId}
                        onChange={(e) => setDraft({ ...draft, ownerId: e.target.value, assigneeId: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">-- 原文未明确，请人工指定 --</option>
                        {users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} · {u.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">7. 关联项目 *</label>
                      <select
                        value={draft.projectId || ''}
                        onChange={(e) => setDraft({ ...draft, projectId: e.target.value || null })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">-- 请选择关联项目 --</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} · {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">3. 开始时间 *</label>
                      <input
                        type="date"
                        value={draft.startDate}
                        onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">4. 截止时间 *</label>
                      <input
                        type="date"
                        value={draft.dueDate}
                        onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">5. 优先级 *</label>
                      <select
                        value={draft.priority}
                        onChange={(e) => setDraft({ ...draft, priority: e.target.value as Priority })}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="P0">P0 紧急</option>
                        <option value="P1">P1 高优</option>
                        <option value="P2">P2 常规</option>
                        <option value="P3">P3 低优</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">执行者（可选人或 Agent）</label>
                      <select
                        value={`${draft.assigneeType}:${draft.assigneeId}`}
                        onChange={(e) => {
                          const [t, id] = e.target.value.split(':');
                          setDraft({ ...draft, assigneeType: t as 'human' | 'agent', assigneeId: id });
                        }}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <optgroup label="企业成员">
                          {users.map((u) => (
                            <option key={u.id} value={`human:${u.id}`}>
                              {u.name} ({u.title})
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="AI Agent">
                          {agents.map((a) => (
                            <option key={a.id} value={`agent:${a.id}`}>
                              {a.name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">6. 交付标准 *</label>
                      <textarea
                        rows={2}
                        value={draft.acceptanceCriteria}
                        onChange={(e) => setDraft({ ...draft, acceptanceCriteria: e.target.value })}
                        placeholder="原文未提及则留空，请人工明确可验收交付标准"
                        className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      {draft.priority ? <PriorityBadge priority={draft.priority} /> : <span className="text-amber-700">优先级未定</span>}
                      <span>将保留原系统来源 {selectedSignal.sourceSystem} ({selectedSignal.sourceExternalId})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {!canConvert && (
                        <button
                          type="button"
                          disabled={!draft.title.trim()}
                          onClick={() => void handleStagePendingConvert()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md"
                        >
                          <span>暂存为「待确认」任务</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!canConvert}
                        onClick={() => void handleConfirmConvert()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>确认七要素并创建正式任务</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {actionMode === 'link_task' && (
                <div className="space-y-3">
                  <select
                    value={targetWorkItemId}
                    onChange={(e) => setTargetWorkItemId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {workItems.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.id} · {w.title} ({w.status})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void linkSignalToWorkItem(selectedSignal.id, targetWorkItemId)}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                  >
                    关联并挂接为只读证据
                  </button>
                </div>
              )}

              {actionMode === 'link_project' && (
                <div className="space-y-3">
                  <select
                    value={targetProjectId}
                    onChange={(e) => setTargetProjectId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} · {p.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void linkSignalToProject(selectedSignal.id, targetProjectId)}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                  >
                    归档关联至项目
                  </button>
                </div>
              )}

              {actionMode === 'merge' && (
                <div className="space-y-3">
                  <select
                    value={mergeTargetId}
                    onChange={(e) => setMergeTargetId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">选择要并入的主信号...</option>
                    {signals
                      .filter((s) => s.id !== selectedSignal.id)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.id} · {s.title}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!mergeTargetId}
                    onClick={() => void mergeDuplicateSignal(selectedSignal.id, mergeTargetId)}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 disabled:bg-slate-300 rounded-md"
                  >
                    确认合并重复信号
                  </button>
                </div>
              )}

              {actionMode === 'ignore' && (
                <div className="space-y-3">
                  <input
                    value={ignoreReason}
                    onChange={(e) => setIgnoreReason(e.target.value)}
                    placeholder="填写无需转化为正式任务的原因..."
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => void ignoreSignal(selectedSignal.id, ignoreReason)}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-700 hover:bg-slate-800 rounded-md"
                  >
                    标记无需处理
                  </button>
                </div>
              )}

              {actionMode === 'transfer' && (
                <div className="space-y-3">
                  <select
                    value={reviewerId}
                    onChange={(e) => setReviewerId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {u.title}
                      </option>
                    ))}
                  </select>
                  <input
                    value={transferNote}
                    onChange={(e) => setTransferNote(e.target.value)}
                    placeholder="填写研判说明..."
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => void transferSignalToHuman(selectedSignal.id, reviewerId, transferNote)}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                  >
                    转交人工判断
                  </button>
                </div>
              )}
            </div>

            {/* Processing History */}
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <div className="text-xs font-semibold text-slate-800 mb-3">信号处理与审计轨迹</div>
              <div className="space-y-2.5">
                {selectedSignal.processingHistory.map((h) => (
                  <div key={h.id} className="flex items-start gap-3 text-xs">
                    <span className="font-mono text-slate-400 shrink-0 tabular-nums">{h.timestamp}</span>
                    <span className="font-medium text-slate-800 shrink-0">{h.actor}</span>
                    <span className="text-slate-600">
                      <strong className="text-slate-900">{h.action}</strong>：{h.detail}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Upload Meeting Minutes / Manual Signal Modal */}
      {manualOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIntakeTab('minutes')}
                  className={`px-3 py-1 text-xs rounded-md font-medium ${
                    intakeTab === 'minutes' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  会议纪要文件 / 腾讯会议转写上传
                </button>
                <button
                  type="button"
                  onClick={() => setIntakeTab('manual')}
                  className={`px-3 py-1 text-xs rounded-md font-medium ${
                    intakeTab === 'manual' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  人工录入信号
                </button>
              </div>
              <button type="button" onClick={() => setManualOpen(false)} className="text-slate-400 hover:text-slate-800">
                ✕
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {intakeTab === 'minutes' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">纪要来源</label>
                    <select
                      value={minutesSource}
                      onChange={(e) => setMinutesSource(e.target.value as '腾讯会议' | '会议纪要')}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="腾讯会议">腾讯会议云转写</option>
                      <option value="会议纪要">线下会议纪要文件</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">导入 .txt / .md 文件</label>
                    <input
                      type="file"
                      accept=".txt,.md,.csv,.log"
                      onChange={handleFileChange}
                      className="w-full text-xs text-slate-600"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">主题标题 *</label>
                <input
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="例如：Q4 华东交付周会纪要（含 3 项行动项）"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700">原始纪要 / 转写正文 *</label>
                  <button
                    type="button"
                    onClick={() => {
                      setManualTitle('Q4 供应链对账专项评审会纪要');
                      setManualContent(
                        `会议时间：${getTodayStr()}\n参会人：林致远、赵凯、宋雪、孙悦\n决议事项：\n1. 赵凯负责在 ${addDaysStr(3)} 前完成用友 ERP 导出网关超时限流改造，交付标准为 50 并发压测零 504 错误，关联项目 PRJ-101，优先级 P0。\n2. 宋雪负责梳理华东区 12 家大客户 11 月尾差清单（截止日期与交付标准待财务经理复核确认）。\n3. 孙悦在 ${addDaysStr(5)} 前完成等保三级多租户隔离回归用例验收。`
                      );
                    }}
                    className="text-[11px] text-blue-600 hover:underline"
                  >
                    填充含多任务与缺失项的真实示例纪要
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  placeholder="粘贴腾讯会议转写全文或线下会议纪要，FieldSight 采集 Skill 将真实提取多条任务并严格标识缺失要素..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              {intakeTab === 'minutes' && (
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={autoAnalyzeMinutes}
                    onChange={(e) => setAutoAnalyzeMinutes(e.target.checked)}
                  />
                  <span>上传后立即调用 FieldSight 现场信息采集 Skill 执行真实 AI 多任务提取</span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setManualOpen(false)}
                  className="px-3.5 py-2 text-xs text-slate-600 border border-slate-200 rounded-md"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'upload-minutes' || !manualTitle.trim() || !manualContent.trim()}
                  onClick={async () => {
                    if (intakeTab === 'minutes') {
                      await uploadMeetingMinutes({
                        fileName: minutesFileName,
                        title: manualTitle.trim(),
                        content: manualContent.trim(),
                        sourceSystem: minutesSource,
                        autoAnalyze: autoAnalyzeMinutes,
                      });
                    } else {
                      await submitManualSignal(manualTitle.trim(), manualContent.trim(), manualPriority);
                    }
                    setManualTitle('');
                    setManualContent('');
                    setManualOpen(false);
                  }}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md"
                >
                  {busyAction === 'upload-minutes' ? 'AI 解析中...' : '提交采集'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
