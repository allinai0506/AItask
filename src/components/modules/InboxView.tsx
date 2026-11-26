import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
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
import { Priority, SevenElementsDraft, SignalStatus } from '../../types/domain';
import { PriorityText, SignalStatusText } from '../shared/StatusLabels';

const INBOX_TABS: ('全部' | SignalStatus)[] = [
  '全部',
  '待 AI 处理',
  '待人工确认',
  '已转化为任务',
  '已关联现有任务',
  '已忽略',
  '处理失败',
];

type ActionMode = 'create' | 'link_task' | 'link_project' | 'merge' | 'ignore' | 'transfer';

export function InboxView() {
  const {
    signals,
    workItems,
    projects,
    users,
    agents,
    selectedSignalId,
    navigate,
    runAiAnalysisOnSignal,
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
  const [actionMode, setActionMode] = useState<ActionMode>('create');
  const [showSubmitForm, setShowSubmitForm] = useState(false);

  // Manual signal submit state
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [manualPriority, setManualPriority] = useState<Priority>('P1');

  // 7-elements draft editing state for Flow A
  const [draft, setDraft] = useState<SevenElementsDraft | null>(null);
  const [createProjectId, setCreateProjectId] = useState<string>('');
  const [targetWorkItemId, setTargetWorkItemId] = useState<string>('');
  const [targetProjectId, setTargetProjectId] = useState<string>('');
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [ignoreReason, setIgnoreReason] = useState<string>('');
  const [reviewerId, setReviewerId] = useState<string>('usr-chen');
  const [transferNote, setTransferNote] = useState<string>('');
  const [formError, setFormError] = useState<string>('');

  const filteredSignals = signals.filter((s) => {
    if (statusFilter !== '全部' && s.status !== statusFilter) return false;
    if (sourceFilter !== '全部' && s.sourceSystem !== sourceFilter) return false;
    return true;
  });

  const activeSignal =
    signals.find((s) => s.id === selectedSignalId) || filteredSignals[0] || signals[0] || null;

  useEffect(() => {
    if (!activeSignal) return;
    setFormError('');
    if (activeSignal.sevenElementsDraft) {
      setDraft({ ...activeSignal.sevenElementsDraft });
    } else {
      setDraft({
        title: activeSignal.title,
        objective: activeSignal.summary,
        ownerId: 'usr-lin',
        assigneeType: 'human',
        assigneeId: 'usr-lin',
        dueDate: '',
        priority: 'P1',
        acceptanceCriteria: '',
        missingFields: ['截止时间', '交付标准'],
      });
    }
    setCreateProjectId(activeSignal.suggestedTargetProjectId || '');
    setTargetWorkItemId(activeSignal.suggestedTargetWorkItemId || workItems[0]?.id || '');
    setTargetProjectId(activeSignal.suggestedTargetProjectId || projects[0]?.id || '');
    setMergeTargetId(
      activeSignal.duplicateOfSignalId ||
        signals.find((s) => s.id !== activeSignal.id)?.id ||
        ''
    );

    if (activeSignal.aiSuggestedAction === '关联已有任务') setActionMode('link_task');
    else if (activeSignal.aiSuggestedAction === '合并重复信息') setActionMode('merge');
    else if (activeSignal.aiSuggestedAction === '无需处理') setActionMode('ignore');
    else if (activeSignal.aiSuggestedAction === '转交人工判断') setActionMode('transfer');
    else setActionMode('create');
  }, [activeSignal?.id, activeSignal?.status]);

  const handleConfirmCreateTask = () => {
    if (!activeSignal || !draft) return;
    if (!draft.title.trim() || !draft.objective.trim()) {
      setFormError('请填写完整的任务标题与工作目标。');
      return;
    }
    if (!draft.dueDate) {
      setFormError('七要素核验未通过：请补全「截止时间」后再创建正式任务。');
      return;
    }
    if (!draft.acceptanceCriteria.trim()) {
      setFormError('七要素核验未通过：请补全「交付标准」，确保后续可客观验收。');
      return;
    }
    setFormError('');
    const created = convertSignalToWorkItem(activeSignal.id, draft, createProjectId || null);
    if (created) {
      // Allow user to either stay or jump — we immediately show prominent link + allow click
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim() || !manualContent.trim()) return;
    submitManualSignal(manualTitle.trim(), manualContent.trim(), manualPriority);
    setManualTitle('');
    setManualContent('');
    setShowSubmitForm(false);
  };

  const sourcesList = ['全部', '会议纪要', '钉钉', '企业微信', 'OA', 'ERP', 'CRM', '邮件', 'GitHub', '人工提交'];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">统一工作收件箱 Inbox</h1>
          <p className="text-xs text-slate-500 mt-1">
            原始业务信号不等于正式任务 · 经 AI 理解、查重、七要素核验后转化为可追踪 WorkItem
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowSubmitForm(!showSubmitForm)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap self-start"
        >
          <Plus className="w-3.5 h-3.5" />
          人工提交信号
        </button>
      </div>

      {/* Manual Signal Form */}
      {showSubmitForm && (
        <form onSubmit={handleManualSubmit} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
          <div className="text-xs font-semibold text-slate-900">人工提交原始工作信号</div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <input
              required
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="信号标题（例如：客户现场反馈报表导出字段错位）"
              className="md:col-span-3 px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
            <select
              value={manualPriority}
              onChange={(e) => setManualPriority(e.target.value as Priority)}
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="P0">P0 紧急</option>
              <option value="P1">P1 高优</option>
              <option value="P2">P2 常规</option>
            </select>
          </div>
          <textarea
            required
            rows={2}
            value={manualContent}
            onChange={(e) => setManualContent(e.target.value)}
            placeholder="输入原始背景、涉及客户或系统上下文..."
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowSubmitForm(false)} className="px-3 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-md">
              取消
            </button>
            <button type="submit" className="px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md">
              提交至收件箱
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {INBOX_TABS.map((tab) => {
            const count = tab === '全部' ? signals.length : signals.filter((s) => s.status === tab).length;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab} <span className="font-mono text-[11px] text-slate-400 ml-0.5">{count}</span>
              </button>
            );
          })}
        </div>

        <select
          aria-label="按来源系统筛选"
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="text-xs border border-slate-300 bg-white rounded-md px-2.5 py-1.5 text-slate-700"
        >
          {sourcesList.map((src) => (
            <option key={src} value={src}>
              来源：{src}
            </option>
          ))}
        </select>
      </div>

      {/* Master-Detail Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Signal List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-100">
          {filteredSignals.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">当前筛选条件下暂无信号</div>
          ) : (
            filteredSignals.map((sig) => {
              const isSelected = activeSignal?.id === sig.id;
              return (
                <div
                  key={sig.id}
                  onClick={() => navigate('inbox', { signalId: sig.id })}
                  className={`p-4 cursor-pointer transition-colors ${
                    isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 mb-1">
                    <span className="font-mono truncate">
                      {sig.sourceSystem} · {sig.sourceExternalId}
                    </span>
                    <span className="font-mono tabular-nums shrink-0">{sig.receivedAt.slice(5)}</span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 leading-snug mb-1.5">{sig.title}</div>
                  <div className="text-xs text-slate-500 line-clamp-2 mb-2">{sig.summary}</div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <SignalStatusText status={sig.status} />
                    <span className="text-[11px] text-slate-500 truncate max-w-[180px]">
                      {sig.aiConfidence > 0 ? `AI 建议：${sig.aiSuggestedAction}` : '等待 AI 解析'}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right Signal Detail & Processing Workbench */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {!activeSignal ? (
            <div className="p-12 text-center text-xs text-slate-400">请选择左侧信号查看原始信息与 AI 分析</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {/* Signal Metadata Header */}
              <div className="p-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <div className="flex items-center gap-2 font-mono">
                    <span className="text-slate-800 font-semibold">{activeSignal.id}</span>
                    <span>·</span>
                    <span>来源系统：{activeSignal.sourceSystem}</span>
                    <span>·</span>
                    <span>原始 ID：{activeSignal.sourceExternalId}</span>
                  </div>
                  <SignalStatusText status={activeSignal.status} />
                </div>
                <h2 className="text-base font-semibold text-slate-900">{activeSignal.title}</h2>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                  <span>接收时间：<span className="font-mono">{activeSignal.receivedAt}</span></span>
                  <span>
                    相关人员：
                    {activeSignal.relatedUserIds
                      .map((id) => users.find((u) => u.id === id)?.name || id)
                      .join('、')}
                  </span>
                </div>
              </div>

              {/* Raw Content (Original System Record) */}
              <div className="p-5 space-y-2">
                <div className="text-xs font-semibold text-slate-800">原始业务信息（保留原系统原文）</div>
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 bg-slate-50 border border-slate-200/80 rounded-md p-3.5 leading-relaxed">
                  {activeSignal.rawContent}
                </pre>
                {activeSignal.failureReason && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-3 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>解析异常：{activeSignal.failureReason}</div>
                  </div>
                )}
              </div>

              {/* AI Analysis Box */}
              <div className="p-5 space-y-3 bg-slate-50/50">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                    AI 理解与判断结果
                  </div>
                  {activeSignal.status === '待 AI 处理' ? (
                    <button
                      type="button"
                      onClick={() => runAiAnalysisOnSignal(activeSignal.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      运行 AI 理解与七要素提取
                    </button>
                  ) : (
                    <span className="font-mono text-xs text-slate-500">
                      置信度 {Math.round(activeSignal.aiConfidence * 100)}% · 建议：{activeSignal.aiSuggestedAction}
                    </span>
                  )}
                </div>

                <div className="text-xs text-slate-700 space-y-1">
                  <div><span className="text-slate-500">识别意图：</span><span className="font-medium text-slate-900">{activeSignal.aiRecognizedIntent}</span></div>
                  <div className="leading-relaxed"><span className="text-slate-500">判断理由：</span>{activeSignal.aiReasoning}</div>
                </div>

                {/* Already converted / linked quick jump */}
                {activeSignal.convertedWorkItemId && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md flex items-center justify-between gap-3">
                    <div className="text-xs text-emerald-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span>已转化为正式工作事项 <strong className="font-mono">{activeSignal.convertedWorkItemId}</strong></span>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: activeSignal.convertedWorkItemId })}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                    >
                      进入任务详情并关联项目 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {activeSignal.linkedWorkItemId && (
                  <div className="p-3 bg-slate-100 border border-slate-200 rounded-md flex items-center justify-between gap-3">
                    <div className="text-xs text-slate-700">
                      已关联至已有任务 <strong className="font-mono text-slate-900">{activeSignal.linkedWorkItemId}</strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: activeSignal.linkedWorkItemId })}
                      className="text-xs font-medium text-blue-600 hover:underline inline-flex items-center gap-1"
                    >
                      查看任务 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {/* 6 Handling Actions Workbench */}
              {activeSignal.status !== '已转化为任务' && (
                <div className="p-5 space-y-4">
                  <div className="text-xs font-semibold text-slate-900">人工处置方式（6 种标准流转）</div>

                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'create', label: '1. 创建新任务', icon: Plus },
                        { id: 'link_task', label: '2. 关联已有任务', icon: Link2 },
                        { id: 'link_project', label: '3. 关联已有项目', icon: Link2 },
                        { id: 'merge', label: '4. 合并重复信息', icon: GitMerge },
                        { id: 'ignore', label: '5. 无需处理', icon: XCircle },
                        { id: 'transfer', label: '6. 转交人工判断', icon: UserCheck },
                      ] as const
                    ).map((m) => {
                      const Icon = m.icon;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setActionMode(m.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            actionMode === m.id
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {m.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Mode 1: Create New Task with 7-Elements Verification (Flow A) */}
                  {actionMode === 'create' && draft && (
                    <div className="space-y-3.5 pt-2 border-t border-slate-100">
                      {(!draft.dueDate || !draft.acceptanceCriteria.trim()) && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                          <div>
                            <strong>七要素完整性检查：</strong>检测到缺失字段（
                            {[
                              !draft.dueDate ? '截止时间' : null,
                              !draft.acceptanceCriteria.trim() ? '交付标准' : null,
                            ]
                              .filter(Boolean)
                              .join('、')}
                            ）。请补充确认后再转化为正式任务。
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">① 任务标题</label>
                          <input
                            value={draft.title}
                            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">② 工作目标</label>
                          <textarea
                            rows={2}
                            value={draft.objective}
                            onChange={(e) => setDraft({ ...draft, objective: e.target.value })}
                            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">③ 负责人</label>
                            <select
                              value={draft.ownerId}
                              onChange={(e) => setDraft({ ...draft, ownerId: e.target.value })}
                              className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                            >
                              {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">④ 执行者</label>
                            <select
                              value={`${draft.assigneeType}:${draft.assigneeId}`}
                              onChange={(e) => {
                                const [type, id] = e.target.value.split(':');
                                setDraft({ ...draft, assigneeType: type as 'human' | 'agent', assigneeId: id });
                              }}
                              className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                            >
                              <optgroup label="企业成员">
                                {users.map((u) => <option key={u.id} value={`human:${u.id}`}>{u.name}</option>)}
                              </optgroup>
                              <optgroup label="AI Agent">
                                {agents.map((a) => <option key={a.id} value={`agent:${a.id}`}>{a.name.split(' · ')[0]} (Agent)</option>)}
                              </optgroup>
                            </select>
                          </div>
                          <div>
                            <label className={`block text-[11px] font-medium mb-1 ${!draft.dueDate ? 'text-amber-700 font-semibold' : 'text-slate-600'}`}>
                              ⑤ 截止时间 {!draft.dueDate && '* 缺失'}
                            </label>
                            <input
                              type="date"
                              value={draft.dueDate}
                              onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })}
                              className={`w-full px-2 py-1.5 text-xs border rounded-md font-mono ${
                                !draft.dueDate ? 'border-amber-400 bg-amber-50/40' : 'border-slate-300'
                              }`}
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">⑥ 优先级</label>
                            <select
                              value={draft.priority}
                              onChange={(e) => setDraft({ ...draft, priority: e.target.value as Priority })}
                              className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                            >
                              <option value="P0">P0 紧急</option>
                              <option value="P1">P1 高优</option>
                              <option value="P2">P2 常规</option>
                              <option value="P3">P3 低优</option>
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className={`block text-[11px] font-medium mb-1 ${!draft.acceptanceCriteria.trim() ? 'text-amber-700 font-semibold' : 'text-slate-600'}`}>
                            ⑦ 交付验收标准 {!draft.acceptanceCriteria.trim() && '* 缺失（请补充）'}
                          </label>
                          <textarea
                            rows={2}
                            value={draft.acceptanceCriteria}
                            onChange={(e) => setDraft({ ...draft, acceptanceCriteria: e.target.value })}
                            placeholder="例如：完成 ERP 冲红原单号字段透传，12 家华东样本客户月结回归核对零尾差并经财务部签收"
                            className={`w-full px-3 py-1.5 text-xs border rounded-md ${
                              !draft.acceptanceCriteria.trim() ? 'border-amber-400 bg-amber-50/40' : 'border-slate-300'
                            }`}
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">预关联项目（也可创建后在任务详情页关联）</label>
                          <select
                            value={createProjectId}
                            onChange={(e) => setCreateProjectId(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">暂不关联项目（稍后在任务详情关联）</option>
                            {projects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.code} · {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {formError && <div className="text-xs text-red-700 font-medium">{formError}</div>}

                      <div className="flex items-center justify-between pt-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDraft({
                              ...draft,
                              dueDate: draft.dueDate || '2026-12-01',
                              acceptanceCriteria:
                                draft.acceptanceCriteria ||
                                'ERP 网关新增退货冲红原单号透传字段，12 家华东大客户 11 月对账样本回归核验零金额偏差并经财务部吴静确认。',
                            })
                          }
                          className="text-xs text-blue-600 hover:underline"
                        >
                          一键填入推荐缺失项
                        </button>
                        <button
                          type="button"
                          onClick={handleConfirmCreateTask}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          确认创建正式任务
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Mode 2: Link to existing WorkItem */}
                  {actionMode === 'link_task' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <label className="block text-xs text-slate-600">选择要关联的已有工作事项（本信号将作为原始证据挂接，不重复建单）</label>
                      <select
                        value={targetWorkItemId}
                        onChange={(e) => setTargetWorkItemId(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {workItems.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.id} · [{w.status}] {w.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => linkSignalToWorkItem(activeSignal.id, targetWorkItemId)}
                        className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                      >
                        确认关联并追加证据
                      </button>
                    </div>
                  )}

                  {/* Mode 3: Link to existing Project */}
                  {actionMode === 'link_project' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <label className="block text-xs text-slate-600">归档至已有项目作为上下文材料</label>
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
                        onClick={() => linkSignalToProject(activeSignal.id, targetProjectId)}
                        className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                      >
                        确认关联至项目
                      </button>
                    </div>
                  )}

                  {/* Mode 4: Merge duplicate Signal */}
                  {actionMode === 'merge' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <label className="block text-xs text-slate-600">将本信号合并入主信号（保留外部系统 ID 追溯记录）</label>
                      <select
                        value={mergeTargetId}
                        onChange={(e) => setMergeTargetId(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {signals
                          .filter((s) => s.id !== activeSignal.id)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.id} · [{s.sourceSystem}] {s.title}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => mergeDuplicateSignal(activeSignal.id, mergeTargetId)}
                        className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                      >
                        确认合并重复信息
                      </button>
                    </div>
                  )}

                  {/* Mode 5: Ignore */}
                  {actionMode === 'ignore' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <input
                        value={ignoreReason}
                        onChange={(e) => setIgnoreReason(e.target.value)}
                        placeholder="请输入无需处理的理由（例如：属于纯知会类公告，无业务动作）"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                      />
                      <button
                        type="button"
                        onClick={() => ignoreSignal(activeSignal.id, ignoreReason)}
                        className="px-4 py-2 text-xs font-medium text-white bg-slate-700 hover:bg-slate-800 rounded-md"
                      >
                        标记为无需处理
                      </button>
                    </div>
                  )}

                  {/* Mode 6: Transfer to Human */}
                  {actionMode === 'transfer' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select
                          value={reviewerId}
                          onChange={(e) => setReviewerId(e.target.value)}
                          className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              转交：{u.name} · {u.title}
                            </option>
                          ))}
                        </select>
                        <input
                          value={transferNote}
                          onChange={(e) => setTransferNote(e.target.value)}
                          placeholder="研判说明或建议..."
                          className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => transferSignalToHuman(activeSignal.id, reviewerId, transferNote)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                      >
                        <Send className="w-3.5 h-3.5" />
                        确认转交人工判断
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Processing History */}
              <div className="p-5 space-y-2.5 bg-slate-50/40">
                <div className="text-xs font-semibold text-slate-800">信号处理历史（完整留痕）</div>
                <div className="space-y-2">
                  {activeSignal.processingHistory.map((h) => (
                    <div key={h.id} className="text-xs flex items-start gap-3">
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">{h.timestamp.slice(5)}</span>
                      <div className="min-w-0">
                        <span className="font-medium text-slate-800">{h.actor}</span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span className="text-slate-700 font-medium">{h.action}</span>
                        <div className="text-slate-500 mt-0.5">{h.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
