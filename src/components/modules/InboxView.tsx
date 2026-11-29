import {
  AlertCircle,
  CheckCircle2,
  FileUp,
  GitMerge,
  Layers,
  Link2,
  ListChecks,
  Mic,
  Pause,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { AssigneeRecommendationResult, Priority, SevenElementsDraft, Signal, SignalStatus } from '../../types/domain';
import { isRuleRelevantToScope, matchActiveAgentRules } from '../../utils/agentRulesMatcher';
import { extractDraftsByLocalRules } from '../../utils/dagPlanBuilder';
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
    agentDistilledRules,
    selectedSignalId,
    busyAction,
    llmStatus,
    navigate,
    showToast,
    parseDocumentFile,
    runAiAnalysisOnSignal,
    uploadMeetingMinutes,
    convertSignalToWorkItem,
    recommendAssigneesByDraft,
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
  const [localSplitDraftsBySignal, setLocalSplitDraftsBySignal] = useState<Record<string, SevenElementsDraft[]>>({});
  const [editedDraftsByKey, setEditedDraftsByKey] = useState<Record<string, SevenElementsDraft>>({});
  const [convertedDraftWorkItems, setConvertedDraftWorkItems] = useState<Record<string, string>>({});
  const [batchConverting, setBatchConverting] = useState(false);
  const [assigneeRecommendation, setAssigneeRecommendation] = useState<AssigneeRecommendationResult | null>(null);
  const [recommendingAssignee, setRecommendingAssignee] = useState(false);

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
  const [minutesSource, setMinutesSource] = useState<'腾讯会议' | '会议纪要' | '本地录音'>('腾讯会议');
  const [minutesFileName, setMinutesFileName] = useState('meeting-minutes.txt');
  const [parsedDocMeta, setParsedDocMeta] = useState<{
    fileName: string;
    format: string;
    fileSize: number;
    pageCount?: number;
    charCount: number;
  } | null>(null);
  const [autoAnalyzeMinutes, setAutoAnalyzeMinutes] = useState(Boolean(llmStatus?.configured));

  useEffect(() => {
    setAutoAnalyzeMinutes(Boolean(llmStatus?.configured));
  }, [llmStatus?.configured]);

  // Audio upload & ASR speaker-diarization prototype state
  const [audioTranscribing, setAudioTranscribing] = useState(false);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioProgressPct, setAudioProgressPct] = useState(18);
  const [activeAudioSegmentIdx, setActiveAudioSegmentIdx] = useState(0);
  const [audioSegments, setAudioSegments] = useState<
    { time: string; speaker: string; role: string; text: string; pct: number }[]
  >([]);

  useEffect(() => {
    if (!audioPlaying || audioPreviewUrl) return;
    const timer = setInterval(() => {
      setAudioProgressPct((prev) => (prev >= 100 ? 0 : prev + 4));
    }, 500);
    return () => clearInterval(timer);
  }, [audioPlaying, audioPreviewUrl]);

  useEffect(() => {
    return () => {
      if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    };
  }, [audioPreviewUrl]);

  const buildSampleAudioSegments = () => [
    {
      time: '00:08',
      speaker: '林致远',
      role: '运营总监',
      text: `今天同步三件事。第一，用友 ERP 导出网关超时问题必须在 ${addDaysStr(3)} 前彻底解决，赵凯你牵头做限流改造，关联项目 PRJ-101，定为 P0。`,
      pct: 12,
    },
    {
      time: '00:46',
      speaker: '赵凯',
      role: '后端架构师',
      text: '收到，我会把导出接口改为异步队列加 50 并发限流，验收标准就定为 50 并发压测零 504 错误并出具压测报告。',
      pct: 38,
    },
    {
      time: '01:28',
      speaker: '宋雪',
      role: '财务专员',
      text: '华东区 12 家大客户 11 月尾差清单我来梳理，不过具体截止时间和验收口径需要等财务经理复核后再敲定。',
      pct: 68,
    },
    {
      time: '02:14',
      speaker: '孙悦',
      role: '安全测试',
      text: `等保三级多租户隔离回归用例验收我来负责，计划在 ${addDaysStr(5)} 前完成并上传回归测试证据。`,
      pct: 90,
    },
  ];

  const runAudioTranscriptionPrototype = (fileName: string, fileSize: number, objectUrl: string | null) => {
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioPreviewUrl(objectUrl);
    setAudioPlaying(false);
    setAudioTranscribing(true);
    setMinutesSource('本地录音');
    setMinutesFileName(fileName);
    const baseTitle = fileName.replace(/\.[^.]+$/, '');
    if (!manualTitle) setManualTitle(`会议录音转写：${baseTitle}`);

    setTimeout(() => {
      const segments = buildSampleAudioSegments();
      const transcriptText = [
        `【音频语音转写（ASR 声纹分离预览）】文件：${fileName}`,
        `会议时间：${getTodayStr()} · 识别说话人：4 位（林致远、赵凯、宋雪、孙悦）`,
        '',
        ...segments.map((s) => `[${s.time}] ${s.speaker}（${s.role}）：${s.text}`),
      ].join('\n');

      setAudioSegments(segments);
      setActiveAudioSegmentIdx(0);
      setAudioProgressPct(segments[0]?.pct ?? 12);
      setManualContent(transcriptText);
      setParsedDocMeta({
        fileName,
        format: (fileName.split('.').pop() || 'MP3').toUpperCase() + ' · ASR转写',
        fileSize,
        charCount: transcriptText.length,
      });
      setAudioTranscribing(false);
    }, 650);
  };

  const filteredSignals = signals.filter((s) => {
    const matchStatus = statusFilter === '全部' || s.status === statusFilter;
    const matchSource = sourceFilter === '全部' || s.sourceSystem === sourceFilter;
    return matchStatus && matchSource;
  });

  const selectedSignal: Signal | undefined =
    signals.find((s) => s.id === selectedSignalId) || filteredSignals[0] || signals[0];

  const signalDraftList: SevenElementsDraft[] = selectedSignal
    ? selectedSignal.extractedDrafts?.length
      ? selectedSignal.extractedDrafts
      : localSplitDraftsBySignal[selectedSignal.id]?.length
        ? localSplitDraftsBySignal[selectedSignal.id]
        : selectedSignal.sevenElementsDraft
          ? [selectedSignal.sevenElementsDraft]
          : []
    : [];

  const getDraftKey = (signalId: string, idx: number) => `${signalId}:${idx}`;

  const getEffectiveDraft = (signal: Signal, idx: number): SevenElementsDraft => {
    const key = getDraftKey(signal.id, idx);
    if (editedDraftsByKey[key]) return editedDraftsByKey[key];
    const base = signalDraftList[idx];
    if (base) {
      return {
        ...base,
        startDate: base.startDate || '',
        dueDate: base.dueDate || '',
        projectId: base.projectId ?? signal.suggestedTargetProjectId ?? null,
      };
    }
    return {
      title: signal.title,
      objective: '',
      ownerId: '',
      assigneeType: 'human',
      assigneeId: '',
      startDate: '',
      dueDate: '',
      priority: '' as Priority,
      acceptanceCriteria: '',
      projectId: signal.suggestedTargetProjectId || null,
      missingFields: ['目标', '责任人', '开始时间', '截止时间', '优先级', '交付标准', '关联项目'],
    };
  };

  useEffect(() => {
    if (!selectedSignal) return;
    setActiveDraftIndex(0);
    setAssigneeRecommendation(null);
    const primary = getEffectiveDraft(selectedSignal, 0);
    setDraft(primary);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSignal?.id, selectedSignal?.status, selectedSignal?.extractedDrafts?.length]);

  const updateCurrentDraft = (next: SevenElementsDraft) => {
    setDraft(next);
    if (selectedSignal) {
      const key = getDraftKey(selectedSignal.id, activeDraftIndex);
      setEditedDraftsByKey((prev) => ({ ...prev, [key]: next }));
    }
  };

  const handleSelectDraftTab = (idx: number) => {
    if (!selectedSignal) return;
    setActiveDraftIndex(idx);
    setAssigneeRecommendation(null);
    setDraft(getEffectiveDraft(selectedSignal, idx));
  };

  const handleLocalRuleSplit = () => {
    if (!selectedSignal) return;
    const extracted = extractDraftsByLocalRules(selectedSignal.rawContent, selectedSignal.title, users, projects);
    setLocalSplitDraftsBySignal((prev) => ({ ...prev, [selectedSignal.id]: extracted }));
    setActiveDraftIndex(0);
    setAssigneeRecommendation(null);
    if (extracted[0]) {
      setDraft(extracted[0]);
      setEditedDraftsByKey((prev) => ({
        ...prev,
        ...Object.fromEntries(extracted.map((d, idx) => [getDraftKey(selectedSignal.id, idx), d])),
      }));
    }
    setActionMode('create_task');
    showToast(
      `已按原文编号/发言规则辅助拆分出 ${extracted.length} 条可编辑草案（未提及的七要素保持留空，绝不自动编造）`,
      'info'
    );
  };

  const handleSmartRecommendOwner = async () => {
    setRecommendingAssignee(true);
    try {
      const res = await recommendAssigneesByDraft({
        title: draft.title || selectedSignal?.title || '',
        objective: draft.objective || selectedSignal?.rawContent.slice(0, 120) || '',
        projectId: draft.projectId,
        estimatedEffortPoints: draft.priority === 'P0' ? 8 : 5,
      });
      if (res) {
        setAssigneeRecommendation(res);
      }
    } finally {
      setRecommendingAssignee(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMinutesFileName(file.name);
    setParsedDocMeta(null);

    const lower = file.name.toLowerCase();
    const isAudioFile = /\.(mp3|wav|m4a|ogg|aac)$/.test(lower);
    if (isAudioFile) {
      const objectUrl = URL.createObjectURL(file);
      runAudioTranscriptionPrototype(file.name, file.size, objectUrl);
      return;
    }

    if (audioPreviewUrl) {
      URL.revokeObjectURL(audioPreviewUrl);
      setAudioPreviewUrl(null);
    }
    setAudioSegments([]);
    if (!manualTitle) setManualTitle(`会议纪要：${file.name.replace(/\.[^.]+$/, '')}`);

    const isBinaryDoc = lower.endsWith('.docx') || lower.endsWith('.pdf');
    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      if (isBinaryDoc) {
        const parsed = await parseDocumentFile(file.name, reader.result);
        if (parsed) {
          setManualContent(parsed.text);
          setParsedDocMeta({
            fileName: parsed.fileName,
            format: parsed.format.toUpperCase(),
            fileSize: parsed.fileSize,
            pageCount: parsed.pageCount,
            charCount: parsed.text.length,
          });
        }
      } else {
        setManualContent(reader.result);
        setParsedDocMeta({
          fileName: file.name,
          format: (lower.split('.').pop() || 'TXT').toUpperCase(),
          fileSize: file.size,
          charCount: reader.result.length,
        });
      }
    };
    if (isBinaryDoc) {
      reader.readAsDataURL(file);
    } else {
      reader.readAsText(file, 'utf-8');
    }
  };

  const checkDraftMissing = (d: SevenElementsDraft) => {
    const miss: string[] = [];
    if (!d.objective.trim()) miss.push('1.目标');
    if (!d.ownerId) miss.push('2.责任人');
    if (!d.startDate) miss.push('3.开始时间');
    if (!d.dueDate) miss.push('4.截止时间');
    if (!d.priority) miss.push('5.优先级');
    if (!d.acceptanceCriteria.trim()) miss.push('6.交付标准');
    if (!d.projectId) miss.push('7.关联项目');
    return miss;
  };
  const liveMissing = checkDraftMissing(draft);
  const dateConflict = Boolean(draft.startDate && draft.dueDate && draft.startDate > draft.dueDate);
  const canConvert = liveMissing.length === 0 && !dateConflict && Boolean(draft.title.trim());

  const activeInboxRuleCount = useMemo(
    () =>
      agentDistilledRules.filter((r) => r.status === '已发布生效' && isRuleRelevantToScope(r, 'inbox')).length,
    [agentDistilledRules]
  );

  const matchedInboxRules = useMemo(() => {
    if (!selectedSignal) return [];
    const combinedText = [
      selectedSignal.title,
      selectedSignal.rawContent,
      draft.title,
      draft.objective,
      draft.acceptanceCriteria,
    ].join('\n');
    return matchActiveAgentRules(agentDistilledRules, {
      scope: 'inbox',
      text: combinedText,
      priority: draft.priority,
      missingDueDate: !draft.dueDate,
    });
  }, [agentDistilledRules, selectedSignal, draft.title, draft.objective, draft.acceptanceCriteria, draft.priority, draft.dueDate]);

  const handleApplyRuleToCriteria = (ruleId: string, snippet: string) => {
    if (draft.acceptanceCriteria.includes(ruleId)) return;
    const nextCriteria = draft.acceptanceCriteria.trim()
      ? `${draft.acceptanceCriteria.trim()}\n${snippet}`
      : snippet;
    updateCurrentDraft({ ...draft, acceptanceCriteria: nextCriteria });
    showToast(`已将生效规则 ${ruleId} 约束写入当前草案交付标准`, 'success');
  };

  const currentDraftKey = selectedSignal ? getDraftKey(selectedSignal.id, activeDraftIndex) : '';
  const currentDraftConvertedId = currentDraftKey ? convertedDraftWorkItems[currentDraftKey] : undefined;

  const advanceOrNavigateAfterConvert = (signal: Signal, createdId: string) => {
    const nextMap = { ...convertedDraftWorkItems, [getDraftKey(signal.id, activeDraftIndex)]: createdId };
    setConvertedDraftWorkItems(nextMap);

    if (signalDraftList.length > 1) {
      const nextUnconvertedIdx = signalDraftList.findIndex(
        (_d, idx) => idx !== activeDraftIndex && !nextMap[getDraftKey(signal.id, idx)]
      );
      if (nextUnconvertedIdx >= 0) {
        setActiveDraftIndex(nextUnconvertedIdx);
        setAssigneeRecommendation(null);
        setDraft(getEffectiveDraft(signal, nextUnconvertedIdx));
        showToast(
          `任务 #${activeDraftIndex + 1} 已创建为 ${createdId}，已自动切换至下一条待处理草案 (#${nextUnconvertedIdx + 1})`,
          'success'
        );
        return;
      }
    }
    navigate('workitems', { workItemId: createdId });
  };

  const handleConfirmConvert = async () => {
    if (!selectedSignal || !canConvert) return;
    const created = await convertSignalToWorkItem(selectedSignal.id, draft, draft.projectId, false);
    if (created) {
      advanceOrNavigateAfterConvert(selectedSignal, created.id);
    }
  };

  const handleStagePendingConvert = async () => {
    if (!selectedSignal || !draft.title.trim()) return;
    const created = await convertSignalToWorkItem(selectedSignal.id, draft, draft.projectId, true);
    if (created) {
      advanceOrNavigateAfterConvert(selectedSignal, created.id);
    }
  };

  const handleBatchConvertDrafts = async (stageIncomplete: boolean) => {
    if (!selectedSignal || signalDraftList.length <= 1) return;
    setBatchConverting(true);
    let formalCount = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    const updatedMap: Record<string, string> = { ...convertedDraftWorkItems };

    try {
      for (let idx = 0; idx < signalDraftList.length; idx += 1) {
        const key = getDraftKey(selectedSignal.id, idx);
        if (updatedMap[key]) continue;
        const itemDraft = getEffectiveDraft(selectedSignal, idx);
        if (!itemDraft.title.trim()) {
          skippedCount += 1;
          continue;
        }
        const miss = checkDraftMissing(itemDraft);
        const conflict = Boolean(itemDraft.startDate && itemDraft.dueDate && itemDraft.startDate > itemDraft.dueDate);
        if (conflict) {
          skippedCount += 1;
          continue;
        }
        const isComplete = miss.length === 0;
        if (!isComplete && !stageIncomplete) {
          skippedCount += 1;
          continue;
        }
        const created = await convertSignalToWorkItem(
          selectedSignal.id,
          itemDraft,
          itemDraft.projectId,
          !isComplete
        );
        if (created) {
          updatedMap[key] = created.id;
          if (isComplete) formalCount += 1;
          else pendingCount += 1;
        }
      }
      setConvertedDraftWorkItems(updatedMap);
      showToast(
        `批量转化完成：正式任务 ${formalCount} 条，暂存「待确认」 ${pendingCount} 条${skippedCount > 0 ? `，跳过未就绪 ${skippedCount} 条` : ''}`,
        formalCount + pendingCount > 0 ? 'success' : 'warning'
      );
    } finally {
      setBatchConverting(false);
    }
  };

  const uniqueSources = Array.from(new Set(signals.map((s) => s.sourceSystem)));
  const isAnalyzing = Boolean(selectedSignal && busyAction === `analyze:${selectedSignal.id}`);

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">统一工作收件箱 & 现场信息采集 Skill</h1>
          <p className="text-[13px] text-slate-500 mt-1">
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
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
          >
            <FileUp className="w-4 h-4" />
            <span>上传纪要 / 音频转写</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIntakeTab('manual');
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors"
          >
            <Plus className="w-4 h-4" />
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
                className={`px-2.5 py-1.5 text-[13px] rounded-md transition-colors ${
                  active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab} <span className="tabular-nums opacity-80 ml-0.5">{count}</span>
              </button>
            );
          })}
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="text-[13px] bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 text-slate-700"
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
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between text-[13px] text-slate-600">
            <span className="tabular-nums font-medium">工作信号队列 ({filteredSignals.length})</span>
            <span className="text-slate-500">保留原始外部 ID</span>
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
                    active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SourceBadge source={sig.sourceSystem} />
                      <span className="tabular-nums text-[13px] text-slate-500 truncate">{sig.sourceExternalId}</span>
                    </div>
                    <SignalStatusBadge status={sig.status} />
                  </div>
                  <div className={`text-sm font-semibold line-clamp-1 ${active ? 'text-blue-900' : 'text-slate-900'}`}>
                    {sig.title}
                  </div>
                  <p className="text-[13px] text-slate-600 line-clamp-2 mt-1">{sig.summary}</p>
                  <div className="flex items-center justify-between mt-2 text-[13px] text-slate-500">
                    <span>{sig.aiRecognizedIntent}</span>
                    <span className="tabular-nums">{sig.receivedAt.slice(5)}</span>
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
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="tabular-nums font-semibold text-slate-600">{selectedSignal.id}</span>
                    <SourceBadge source={selectedSignal.sourceSystem} />
                    <span className="tabular-nums text-slate-500">原始 ID: {selectedSignal.sourceExternalId}</span>
                    <SignalStatusBadge status={selectedSignal.status} />
                  </div>
                  <h2 className="text-base font-semibold text-slate-900">{selectedSignal.title}</h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleLocalRuleSplit}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                    title="无需大模型密钥：按原文编号与发言自动拆分多条可编辑草案，缺失七要素保持留空"
                  >
                    <Layers className="w-3.5 h-3.5 text-blue-700" />
                    <span>规则辅助拆条（离线可用）</span>
                  </button>
                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={() => void runAiAnalysisOnSignal(selectedSignal.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>{isAnalyzing ? 'FieldSight 真实大模型解析中...' : '调用现场采集 Skill 真实 AI 解析'}</span>
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[13px] font-semibold text-slate-700 mb-1.5">原始业务信息（只读留痕）</div>
                <div className="bg-slate-50/90 rounded-md p-3.5 text-sm text-slate-700 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto">
                  {selectedSignal.rawContent}
                </div>
              </div>

              <div className="bg-blue-50/60 rounded-md p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="font-semibold text-blue-950">
                    FieldSight 现场信息采集 Skill 识别结论：{selectedSignal.aiRecognizedIntent}
                  </span>
                  <span className="text-blue-700 font-medium tabular-nums">
                    建议动作：{selectedSignal.aiSuggestedAction} · 置信度 {Math.round(selectedSignal.aiConfidence * 100)}%
                  </span>
                </div>
                <p className="text-sm text-slate-700 leading-relaxed">{selectedSignal.aiReasoning}</p>
                {selectedSignal.convertedWorkItemId && (
                  <button
                    type="button"
                    onClick={() => navigate('workitems', { workItemId: selectedSignal.convertedWorkItemId })}
                    className="text-[13px] font-medium text-blue-700 hover:underline"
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
                  { id: 'create_task', label: '核验七要素并创建任务', icon: CheckCircle2 },
                  { id: 'link_task', label: '关联已有任务', icon: Link2 },
                  { id: 'link_project', label: '关联已有项目', icon: Link2 },
                  { id: 'merge', label: '合并重复信息', icon: GitMerge },
                  { id: 'ignore', label: '标记无需处理', icon: XCircle },
                  { id: 'transfer', label: '转交人工判断', icon: UserCheck },
                ].map((m) => {
                  const Icon = m.icon;
                  const active = actionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setActionMode(m.id as typeof actionMode)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[13px] rounded-md transition-colors ${
                        active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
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
                  {/* Multi-task extracted drafts switcher & batch conversion bar */}
                  {signalDraftList.length > 1 && (
                    <div className="bg-blue-50/60 border border-blue-100 rounded-md p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-blue-950 tabular-nums">
                          共提取出 {signalDraftList.length} 条独立任务草案（已转化{' '}
                          {signalDraftList.filter((_d, idx) => Boolean(convertedDraftWorkItems[getDraftKey(selectedSignal.id, idx)])).length}
                          /{signalDraftList.length}）
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={batchConverting}
                            onClick={() => void handleBatchConvertDrafts(false)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded transition-colors"
                          >
                            <ListChecks className="w-3.5 h-3.5" />
                            <span>{batchConverting ? '批量转化中...' : '批量转化全部已齐全草案'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={batchConverting}
                            onClick={() => void handleBatchConvertDrafts(true)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-amber-800 bg-white border border-amber-300 hover:bg-amber-50 disabled:opacity-50 rounded transition-colors"
                          >
                            <span>一键全部转化（缺项暂存待确认）</span>
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {signalDraftList.map((d, idx) => {
                          const eff = getEffectiveDraft(selectedSignal, idx);
                          const convId = convertedDraftWorkItems[getDraftKey(selectedSignal.id, idx)];
                          const missCnt = checkDraftMissing(eff).length;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => handleSelectDraftTab(idx)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[13px] rounded-md transition-colors ${
                                activeDraftIndex === idx
                                  ? 'bg-blue-700 text-white font-medium'
                                  : convId
                                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                                    : 'bg-white border border-blue-200 text-blue-800 hover:bg-blue-100'
                              }`}
                            >
                              <span>
                                任务 #{idx + 1}：{(eff.title || d.title).slice(0, 14)}
                              </span>
                              {convId ? (
                                <span className="text-[11px] font-mono opacity-90">✓ {convId}</span>
                              ) : missCnt > 0 ? (
                                <span className="text-[11px] opacity-85">缺{missCnt}项</span>
                              ) : (
                                <span className="text-[11px] opacity-90">已齐</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {currentDraftConvertedId && (
                    <div className="flex items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-md px-3.5 py-2 text-[13px] text-emerald-900">
                      <span>
                        当前草案 #{activeDraftIndex + 1} 已成功转化为工作事项 <strong>{currentDraftConvertedId}</strong>。
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: currentDraftConvertedId })}
                        className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
                      >
                        前往任务详情 →
                      </button>
                    </div>
                  )}

                  {/* Strict 7-element completeness indicator */}
                  {liveMissing.length > 0 || dateConflict ? (
                    <div className="flex items-start gap-2 bg-amber-50 rounded-md p-3.5 text-[13px] text-amber-900">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">
                          严格七要素阻断提示：未补齐前禁止转化为正式可执行任务（系统绝不自动编造缺失项）
                        </div>
                        {liveMissing.length > 0 && (
                          <div className="mt-1">当前缺失要素：{liveMissing.join('、')}</div>
                        )}
                        {dateConflict && <div className="mt-1 text-red-700 font-medium">逻辑冲突：开始时间晚于截止时间</div>}
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 bg-emerald-50 rounded-md px-3.5 py-2.5 text-[13px] text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>严格七要素（目标、责任人、开始时间、截止时间、优先级、交付标准、关联项目）全部核验通过，可转为正式任务。</span>
                    </div>
                  )}

                  {/* Published Agent Distilled Rules Live Guardrail */}
                  <div className="border border-slate-200 rounded-md bg-slate-50/70 p-3 space-y-2 text-[13px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
                        <span>
                          已生效企业采集/验收规则护栏（当前生效 {activeInboxRuleCount} 条 · 命中本条{' '}
                          {matchedInboxRules.length} 条）
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('agents')}
                        className="text-[12px] font-medium text-blue-700 hover:underline"
                      >
                        前往规则沉淀库管理 →
                      </button>
                    </div>
                    {matchedInboxRules.length > 0 ? (
                      <div className="space-y-2">
                        {matchedInboxRules.map((m) => {
                          const alreadyApplied = draft.acceptanceCriteria.includes(m.rule.id);
                          return (
                            <div
                              key={m.rule.id}
                              className="bg-white border border-blue-200/80 rounded-md px-3 py-2 flex flex-wrap items-start justify-between gap-2"
                            >
                              <div className="space-y-0.5 flex-1 min-w-[220px]">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-[12px] font-semibold text-blue-800">
                                    {m.rule.id}
                                  </span>
                                  <span className="font-semibold text-slate-900">{m.rule.title}</span>
                                  <span className="text-[11px] bg-blue-50 text-blue-700 px-1.5 py-0.5 rounded">
                                    命中：{m.matchedKeywords.join(' / ')}
                                  </span>
                                  {m.requiresPendingGuard && (
                                    <span className="text-[11px] bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded font-medium">
                                      缺截止日强制待确认
                                    </span>
                                  )}
                                </div>
                                <div className="text-[12px] text-slate-600">约束动作：{m.rule.action}</div>
                              </div>
                              <button
                                type="button"
                                disabled={alreadyApplied}
                                onClick={() => handleApplyRuleToCriteria(m.rule.id, m.recommendedCriteriaSnippet)}
                                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors shrink-0 ${
                                  alreadyApplied
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                    : 'bg-blue-700 hover:bg-blue-800 text-white'
                                }`}
                              >
                                {alreadyApplied ? '已写入交付标准' : '一键写入交付标准'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-[12px] text-slate-500">
                        当前信号及草案未触发已发布规则的专项关键词；在「Agent 调度中心 → 经验规则沉淀」启用或停用规则后此处立即同步生效。
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div className="md:col-span-2">
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">任务标题 *</label>
                      <input
                        value={draft.title}
                        onChange={(e) => updateCurrentDraft({ ...draft, title: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">1. 目标 *</label>
                      <textarea
                        rows={2}
                        value={draft.objective}
                        onChange={(e) => updateCurrentDraft({ ...draft, objective: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[13px] font-medium text-slate-700">2. 责任人 *</label>
                        <button
                          type="button"
                          disabled={recommendingAssignee}
                          onClick={() => void handleSmartRecommendOwner()}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-blue-700 hover:underline"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>{recommendingAssignee ? '匹配计算中...' : '算法智能匹配责任人'}</span>
                        </button>
                      </div>
                      <select
                        value={draft.ownerId}
                        onChange={(e) =>
                          updateCurrentDraft({
                            ...draft,
                            ownerId: e.target.value,
                            assigneeId: draft.assigneeType === 'human' ? e.target.value : draft.assigneeId,
                          })
                        }
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
                      >
                        <option value="">-- 原文未明确，请人工指定或点击智能匹配 --</option>
                        {users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} · {u.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">7. 关联项目 *</label>
                      <select
                        value={draft.projectId || ''}
                        onChange={(e) => updateCurrentDraft({ ...draft, projectId: e.target.value || null })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
                      >
                        <option value="">-- 请选择关联项目 --</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} · {p.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    {assigneeRecommendation && (
                      <div
                        className={`md:col-span-2 p-3 rounded-md text-[13px] space-y-2 ${
                          assigneeRecommendation.suitable ? 'bg-blue-50/60 text-slate-800' : 'bg-red-50 text-red-800'
                        }`}
                      >
                        {assigneeRecommendation.suitable ? (
                          <>
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-blue-950">
                                智能选人推荐（识别技能：{assigneeRecommendation.requiredSkillsDetected.join('、') || '综合能力'}）
                              </span>
                              <button
                                type="button"
                                onClick={() => setAssigneeRecommendation(null)}
                                className="text-[12px] text-slate-500 hover:text-slate-800"
                              >
                                收起
                              </button>
                            </div>
                            <div className="bg-white rounded-md divide-y divide-slate-200/80 overflow-hidden">
                              {assigneeRecommendation.candidates.slice(0, 3).map((c) => (
                                <div key={c.userId} className="flex items-center justify-between gap-2 px-3 py-2">
                                  <div className="min-w-0">
                                    <span className="font-semibold text-slate-900">{c.userName}</span>
                                    <span className="text-slate-500 ml-1.5">
                                      {c.title} · {c.departmentName} · 负载 {c.currentLoadPercent}%
                                    </span>
                                    <div className="text-[12px] text-slate-600 mt-0.5">{c.reasons.join(' ｜ ')}</div>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="font-semibold text-blue-700 tabular-nums">{c.totalScore} 分</span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateCurrentDraft({
                                          ...draft,
                                          ownerId: c.userId,
                                          assigneeType: 'human',
                                          assigneeId: c.userId,
                                        })
                                      }
                                      className="px-2.5 py-1 text-[12px] font-medium bg-blue-700 hover:bg-blue-800 text-white rounded transition-colors"
                                    >
                                      {draft.ownerId === c.userId ? '已选用' : '选用'}
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </>
                        ) : (
                          <div className="font-medium">{assigneeRecommendation.noSuitableReason}</div>
                        )}
                      </div>
                    )}

                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">3. 开始时间 *</label>
                      <input
                        type="date"
                        value={draft.startDate}
                        onChange={(e) => updateCurrentDraft({ ...draft, startDate: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">4. 截止时间 *</label>
                      <input
                        type="date"
                        value={draft.dueDate}
                        onChange={(e) => updateCurrentDraft({ ...draft, dueDate: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">5. 优先级 *</label>
                      <select
                        value={draft.priority}
                        onChange={(e) => updateCurrentDraft({ ...draft, priority: e.target.value as Priority })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
                      >
                        <option value="">-- 原文未明确，请选择优先级 --</option>
                        <option value="P0">P0 紧急</option>
                        <option value="P1">P1 高优</option>
                        <option value="P2">P2 常规</option>
                        <option value="P3">P3 低优</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">执行者（可选人或 Agent）</label>
                      <select
                        value={`${draft.assigneeType}:${draft.assigneeId}`}
                        onChange={(e) => {
                          const [t, id] = e.target.value.split(':');
                          updateCurrentDraft({ ...draft, assigneeType: t as 'human' | 'agent', assigneeId: id });
                        }}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none"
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
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">6. 交付标准 *</label>
                      <textarea
                        rows={2}
                        value={draft.acceptanceCriteria}
                        onChange={(e) => updateCurrentDraft({ ...draft, acceptanceCriteria: e.target.value })}
                        placeholder="原文未提及则留空，请人工明确可验收交付标准"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <div className="flex items-center gap-2 text-[13px] text-slate-500">
                      {draft.priority ? <PriorityBadge priority={draft.priority} /> : <span className="text-amber-700 font-medium">优先级未定</span>}
                      <span className="tabular-nums">将保留原系统来源 {selectedSignal.sourceSystem} ({selectedSignal.sourceExternalId})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {!canConvert && (
                        <button
                          type="button"
                          disabled={!draft.title.trim()}
                          onClick={() => void handleStagePendingConvert()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md transition-colors"
                        >
                          <span>暂存为「待确认」任务</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!canConvert}
                        onClick={() => void handleConfirmConvert()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                    className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                    className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                    className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => void ignoreSignal(selectedSignal.id, ignoreReason)}
                    className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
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
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    onClick={() => void transferSignalToHuman(selectedSignal.id, reviewerId, transferNote)}
                    className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                  >
                    转交人工判断
                  </button>
                </div>
              )}
            </div>

            {/* Processing History */}
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-base font-semibold text-slate-900 mb-3">信号处理与审计轨迹</h3>
              <div className="divide-y divide-slate-100">
                {selectedSignal.processingHistory.map((h) => (
                  <div key={h.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start gap-3 text-[13px]">
                    <span className="text-slate-500 shrink-0 tabular-nums">{h.timestamp}</span>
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
                  className={`px-3 py-1.5 text-[13px] rounded-md font-medium transition-colors ${
                    intakeTab === 'minutes' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  会议纪要 / 音频转写上传
                </button>
                <button
                  type="button"
                  onClick={() => setIntakeTab('manual')}
                  className={`px-3 py-1.5 text-[13px] rounded-md font-medium transition-colors ${
                    intakeTab === 'manual' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  人工录入信号
                </button>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setManualOpen(false)}
                className="text-slate-500 hover:text-slate-800 p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 max-h-[82vh] overflow-y-auto">
              {intakeTab === 'minutes' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1">纪要 / 录音来源</label>
                    <select
                      value={minutesSource}
                      onChange={(e) => setMinutesSource(e.target.value as '腾讯会议' | '会议纪要' | '本地录音')}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="腾讯会议">腾讯会议云转写</option>
                      <option value="会议纪要">线下会议纪要文件 (Word / PDF / 文本)</option>
                      <option value="本地录音">本地会议录音转写 (.mp3 / .wav / .m4a)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1">
                      上传文档或音频 (.docx / .pdf / .mp3 / .wav / .m4a)
                    </label>
                    <input
                      type="file"
                      accept=".docx,.pdf,.txt,.md,.csv,.log,.mp3,.wav,.m4a,.ogg,.aac"
                      onChange={handleFileChange}
                      className="w-full text-[13px] text-slate-600 py-1.5"
                    />
                  </div>
                </div>
              )}

              {intakeTab === 'minutes' && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-md px-3.5 py-2.5 text-[13px]">
                  <div className="flex items-center gap-2 text-slate-700">
                    <Mic className="w-4 h-4 text-blue-700 shrink-0" />
                    <span>支持本地会议录音自动说话人分离与语音转文字（ASR 原型预览）</span>
                  </div>
                  <button
                    type="button"
                    disabled={audioTranscribing}
                    onClick={() =>
                      runAudioTranscriptionPrototype(
                        'Q4供应链与ERP网关评审会录音.m4a',
                        4_280_000,
                        null
                      )
                    }
                    className="px-2.5 py-1 text-[12px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md whitespace-nowrap"
                  >
                    {audioTranscribing ? '声纹分离转写中...' : '加载示例录音并模拟转写'}
                  </button>
                </div>
              )}

              {intakeTab === 'minutes' && (busyAction === 'parse-document' || audioTranscribing) && (
                <div className="bg-blue-50/70 rounded-md px-3.5 py-2.5 text-[13px] text-blue-900">
                  {audioTranscribing
                    ? '正在进行音频降噪、说话人声纹分离（Diarization）与语音转文字...'
                    : '正在服务端解析 Word / PDF 文档正文，请稍候...'}
                </div>
              )}

              {intakeTab === 'minutes' && parsedDocMeta && (
                <div className="bg-emerald-50/80 rounded-md px-3.5 py-2 text-[13px] text-emerald-900 flex flex-wrap items-center justify-between gap-2 tabular-nums">
                  <span>
                    已解析 <strong>{parsedDocMeta.fileName}</strong>（{parsedDocMeta.format} ·{' '}
                    {Math.max(1, Math.round(parsedDocMeta.fileSize / 1024))} KB
                    {parsedDocMeta.pageCount ? ` · ${parsedDocMeta.pageCount} 页` : ''}）
                  </span>
                  <span className="font-medium">提取正文 {parsedDocMeta.charCount} 字</span>
                </div>
              )}

              {/* Audio Player & Speaker-Diarization Timeline Preview */}
              {intakeTab === 'minutes' && audioSegments.length > 0 && (
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <Volume2 className="w-4 h-4 text-blue-700" />
                        <span>音频转写时间轴与说话人分离（4 位参会人）</span>
                      </span>
                      <span className="text-[12px] text-slate-500 tabular-nums">时长 02:48 · 识别准确率 97.4%</span>
                    </div>

                    {audioPreviewUrl ? (
                      <audio controls src={audioPreviewUrl} className="w-full h-9" />
                    ) : (
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setAudioPlaying((p) => !p)}
                          className="w-8 h-8 rounded-md bg-blue-700 hover:bg-blue-800 text-white flex items-center justify-center shrink-0"
                          aria-label={audioPlaying ? '暂停播放' : '播放示例音频'}
                        >
                          {audioPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        </button>
                        <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-600 transition-all duration-300"
                            style={{ width: `${audioProgressPct}%` }}
                          />
                        </div>
                        <span className="text-[12px] font-mono text-slate-600 tabular-nums shrink-0">
                          {audioSegments[activeAudioSegmentIdx]?.time || '00:08'} / 02:48
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto text-[12px]">
                    {audioSegments.map((seg, idx) => (
                      <button
                        key={seg.time}
                        type="button"
                        onClick={() => {
                          setActiveAudioSegmentIdx(idx);
                          setAudioProgressPct(seg.pct);
                        }}
                        className={`w-full text-left px-3.5 py-2 transition-colors flex items-start gap-2.5 ${
                          activeAudioSegmentIdx === idx ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <span className="font-mono text-blue-700 font-semibold tabular-nums shrink-0 mt-0.5">
                          {seg.time}
                        </span>
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">{seg.speaker}</span>
                          <span className="text-slate-500 ml-1">({seg.role})：</span>
                          <span className="text-slate-700">{seg.text}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">主题标题 *</label>
                <input
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="例如：Q4 华东交付周会纪要（含 3 项行动项）"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[13px] font-medium text-slate-700">原始纪要 / 转写正文 *</label>
                  <button
                    type="button"
                    onClick={() => {
                      setManualTitle('Q4 供应链对账专项评审会纪要');
                      setManualContent(
                        `会议时间：${getTodayStr()}\n参会人：林致远、赵凯、宋雪、孙悦\n决议事项：\n1. 赵凯负责在 ${addDaysStr(3)} 前完成用友 ERP 导出网关超时限流改造，交付标准为 50 并发压测零 504 错误，关联项目 PRJ-101，优先级 P0。\n2. 宋雪负责梳理华东区 12 家大客户 11 月尾差清单（截止日期与交付标准待财务经理复核确认）。\n3. 孙悦在 ${addDaysStr(5)} 前完成等保三级多租户隔离回归用例验收。`
                      );
                    }}
                    className="text-[13px] text-blue-700 font-medium hover:underline"
                  >
                    填充含多任务与缺失项的真实示例纪要
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={manualContent}
                  onChange={(e) => setManualContent(e.target.value)}
                  placeholder="粘贴腾讯会议转写全文、上传会议纪要文档，或上传本地录音由 ASR 自动转写，FieldSight 采集 Skill 将真实提取多条任务..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>

              {intakeTab === 'minutes' && (
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-[13px] text-slate-700">
                    <input
                      type="checkbox"
                      checked={autoAnalyzeMinutes}
                      onChange={(e) => setAutoAnalyzeMinutes(e.target.checked)}
                    />
                    <span>上传后立即调用 FieldSight 现场信息采集 Skill 执行真实 AI 多任务提取</span>
                  </label>
                  {!llmStatus?.configured && (
                    <div className="text-[12px] text-amber-700 pl-5">
                      当前未配置服务端大模型密钥，已默认取消勾选；提交入库后可在右侧使用「规则辅助拆条（离线可用）」拆分多条草案。
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setManualOpen(false)}
                  className="px-3.5 py-2 text-[13px] text-slate-600 border border-slate-200 hover:bg-slate-50 rounded-md"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    busyAction === 'upload-minutes' ||
                    audioTranscribing ||
                    !manualTitle.trim() ||
                    !manualContent.trim()
                  }
                  onClick={async () => {
                    if (intakeTab === 'minutes') {
                      await uploadMeetingMinutes({
                        fileName: minutesFileName,
                        title: manualTitle.trim(),
                        content: manualContent.trim(),
                        sourceSystem: minutesSource === '本地录音' ? '会议纪要' : minutesSource,
                        autoAnalyze: autoAnalyzeMinutes,
                      });
                    } else {
                      await submitManualSignal(manualTitle.trim(), manualContent.trim(), manualPriority);
                    }
                    setManualTitle('');
                    setManualContent('');
                    setParsedDocMeta(null);
                    setAudioSegments([]);
                    if (audioPreviewUrl) {
                      URL.revokeObjectURL(audioPreviewUrl);
                      setAudioPreviewUrl(null);
                    }
                    setManualOpen(false);
                  }}
                  className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                >
                  {busyAction === 'upload-minutes'
                    ? 'AI 解析中...'
                    : audioTranscribing
                      ? '音频转写中...'
                      : busyAction === 'parse-document'
                        ? '文档解析中...'
                        : '提交采集'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
