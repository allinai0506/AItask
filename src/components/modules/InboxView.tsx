import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileUp,
  Layers,
  ListChecks,
  Mic,
  Pause,
  Pencil,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Video,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { useIsModuleActive } from '../../utils/moduleVisibility';
import {
  AssigneeRecommendationResult,
  Priority,
  SevenElementsDraft,
  Signal,
  TencentMeetingConfigResponse,
  TencentMeetingPullResult,
} from '../../types/domain';
import { matchActiveAgentRules } from '../../utils/agentRulesMatcher';
import { extractDraftsByLocalRules } from '../../utils/dagPlanBuilder';
import { addDaysStr, getTodayStr } from '../../utils/metrics';
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge, SignalStatusBadge, StatusBadge } from '../shared/StatusLabels';

type FilterGroup = 'all' | 'pending' | 'converted' | 'archived';

const FILTER_GROUPS: { id: FilterGroup; label: string; match: (s: Signal) => boolean }[] = [
  { id: 'all', label: '全部', match: () => true },
  {
    id: 'pending',
    label: '待处理',
    match: (s) => s.status === '待 AI 处理' || s.status === '待人工确认',
  },
  {
    id: 'converted',
    label: '已转任务',
    match: (s) => s.status === '已转化为任务',
  },
  {
    id: 'archived',
    label: '已归档',
    match: (s) => s.status === '已关联现有任务' || s.status === '已忽略' || s.status === '处理失败',
  },
];

type DisposalMode = 'create_task' | 'link_task' | 'link_project' | 'merge' | 'ignore' | 'transfer';

const DISPOSAL_OPTIONS: { id: DisposalMode; label: string }[] = [
  { id: 'create_task', label: '拆解并下发任务' },
  { id: 'link_task', label: '关联已有任务' },
  { id: 'link_project', label: '归档至项目' },
  { id: 'merge', label: '合并重复记录' },
  { id: 'ignore', label: '标记无需处理' },
  { id: 'transfer', label: '转交他人研判' },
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
    batchConvertSignalToWorkItems,
    recommendAssigneesByDraft,
    linkSignalToWorkItem,
    linkSignalToProject,
    mergeDuplicateSignal,
    ignoreSignal,
    transferSignalToHuman,
    submitManualSignal,
    refreshBootstrap,
  } = useAppStore();

  const [statusFilter, setStatusFilter] = useState<FilterGroup>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('全部');
  const [actionMode, setActionMode] = useState<DisposalMode>('create_task');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeDraftIndex, setActiveDraftIndex] = useState(0);
  const [localSplitDraftsBySignal, setLocalSplitDraftsBySignal] = useState<Record<string, SevenElementsDraft[]>>({});
  const [customAddedDraftsBySignal, setCustomAddedDraftsBySignal] = useState<Record<string, SevenElementsDraft[]>>({});
  const [removedDraftKeys, setRemovedDraftKeys] = useState<Record<string, boolean>>({});
  const [selectedDraftKeys, setSelectedDraftKeys] = useState<Record<string, boolean>>({});
  const [allowPendingOnBatch, setAllowPendingOnBatch] = useState(true);
  const [batchProjectPick, setBatchProjectPick] = useState('');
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

  // Unified intake modal (Meeting minutes / Pull Tencent Meeting / Manual entry)
  const [manualOpen, setManualOpen] = useState(false);
  const [intakeTab, setIntakeTab] = useState<'minutes' | 'tencent_pull' | 'manual'>('minutes');
  const [tmConfigInfo, setTmConfigInfo] = useState<TencentMeetingConfigResponse | null>(null);
  const [tmMeetingCode, setTmMeetingCode] = useState('');
  const [tmOperatorId, setTmOperatorId] = useState('');
  const [tmDaysBack, setTmDaysBack] = useState(14);
  const [tmPulling, setTmPulling] = useState(false);
  const [tmPullResult, setTmPullResult] = useState<TencentMeetingPullResult | null>(null);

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

  useEffect(() => {
    if (!manualOpen || intakeTab !== 'tencent_pull') return;
    let active = true;
    void apiRequest<TencentMeetingConfigResponse>('/connectors/tencent-meeting/config')
      .then((resp) => {
        if (!active) return;
        setTmConfigInfo(resp);
        setTmDaysBack(resp.config.defaultLookbackDays);
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      active = false;
    };
  }, [manualOpen, intakeTab]);

  const handlePullTencentMeeting = async () => {
    if (!tmMeetingCode.trim()) return;
    setTmPulling(true);
    setTmPullResult(null);
    try {
      const res = await apiRequest<TencentMeetingPullResult>(
        '/connectors/tencent-meeting/pull-minutes',
        {
          method: 'POST',
          body: {
            meetingCode: tmMeetingCode.trim(),
            operatorId: tmOperatorId.trim() || undefined,
            daysBack: tmDaysBack,
            autoAnalyze: autoAnalyzeMinutes,
          },
        }
      );
      setTmPullResult(res);
      if (res.ok && res.signal) {
        await refreshBootstrap();
        showToast(res.message);
        navigate('inbox', { signalId: res.signal.id });
        setManualOpen(false);
        setTmMeetingCode('');
        setTmPullResult(null);
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.payload) {
        setTmPullResult(err.payload as unknown as TencentMeetingPullResult);
      } else {
        showToast(err instanceof Error ? err.message : '拉取腾讯会议纪要失败', 'warning');
      }
    } finally {
      setTmPulling(false);
    }
  };

  // Audio upload & speech-to-text preview state
  const [audioTranscribing, setAudioTranscribing] = useState(false);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioProgressPct, setAudioProgressPct] = useState(18);
  const [activeAudioSegmentIdx, setActiveAudioSegmentIdx] = useState(0);
  const [audioSegments, setAudioSegments] = useState<
    { time: string; speaker: string; role: string; text: string; pct: number }[]
  >([]);

  const isModuleActive = useIsModuleActive();

  useEffect(() => {
    if (!isModuleActive && audioPlaying) {
      setAudioPlaying(false);
    }
  }, [isModuleActive, audioPlaying]);

  useEffect(() => {
    if (!isModuleActive || !audioPlaying || audioPreviewUrl) return;
    const timer = setInterval(() => {
      setAudioProgressPct((prev) => (prev >= 100 ? 0 : prev + 4));
    }, 500);
    return () => clearInterval(timer);
  }, [isModuleActive, audioPlaying, audioPreviewUrl]);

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
      text: `今天同步三件事。第一，用友 ERP 导出网关超时问题必须在 ${addDaysStr(3)} 前彻底解决，赵凯你牵头做限流改造，定为 P0 紧急任务。`,
      pct: 12,
    },
    {
      time: '00:46',
      speaker: '赵凯',
      role: '后端架构师',
      text: '收到，我会把导出接口改为异步队列加 50 并发限流，验收标准就定为 50 并发压测零超时错误并出具压测报告。',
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
        `【会议录音转写】文件：${fileName}`,
        `会议日期：${getTodayStr()} · 识别发言人：4 位（林致远、赵凯、宋雪、孙悦）`,
        '',
        ...segments.map((s) => `[${s.time}] ${s.speaker}（${s.role}）：${s.text}`),
      ].join('\n');

      setAudioSegments(segments);
      setActiveAudioSegmentIdx(0);
      setAudioProgressPct(segments[0]?.pct ?? 12);
      setManualContent(transcriptText);
      setParsedDocMeta({
        fileName,
        format: (fileName.split('.').pop() || 'MP3').toUpperCase() + ' · 语音转写',
        fileSize,
        charCount: transcriptText.length,
      });
      setAudioTranscribing(false);
    }, 650);
  };

  const activeGroupMatcher = FILTER_GROUPS.find((g) => g.id === statusFilter)?.match ?? (() => true);

  const filteredSignals = signals.filter((s) => {
    const matchStatus = activeGroupMatcher(s);
    const matchSource = sourceFilter === '全部' || s.sourceSystem === sourceFilter;
    return matchStatus && matchSource;
  });

  const pendingQueueCount = useMemo(
    () => filteredSignals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length,
    [filteredSignals]
  );

  const selectedSignal: Signal | undefined =
    signals.find((s) => s.id === selectedSignalId) || filteredSignals[0] || signals[0];

  const baseDraftList: SevenElementsDraft[] = selectedSignal
    ? selectedSignal.extractedDrafts?.length
      ? selectedSignal.extractedDrafts
      : localSplitDraftsBySignal[selectedSignal.id]?.length
        ? localSplitDraftsBySignal[selectedSignal.id]
        : selectedSignal.sevenElementsDraft
          ? [selectedSignal.sevenElementsDraft]
          : []
    : [];

  const signalDraftList: SevenElementsDraft[] = selectedSignal
    ? [...baseDraftList, ...(customAddedDraftsBySignal[selectedSignal.id] || [])]
    : [];

  const signalLinkedWorkItems = useMemo(
    () => (selectedSignal ? workItems.filter((w) => w.sourceSignalId === selectedSignal.id) : []),
    [selectedSignal, workItems]
  );

  const userNameById = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const agentNameById = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  const linkedCountBySignalId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of workItems) {
      if (w.sourceSignalId) {
        counts.set(w.sourceSignalId, (counts.get(w.sourceSignalId) || 0) + 1);
      }
    }
    return counts;
  }, [workItems]);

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
    setDrawerOpen(false);
  }, [selectedSignal?.id]);

  useEffect(() => {
    if (!selectedSignal) return;
    setActiveDraftIndex(0);
    setAssigneeRecommendation(null);
    const primary = getEffectiveDraft(selectedSignal, 0);
    setDraft(primary);

    // Default-check all unconverted drafts for this signal so leaders can review & dispatch in 1 click
    if (signalDraftList.length > 0) {
      setSelectedDraftKeys((prev) => {
        const next = { ...prev };
        signalDraftList.forEach((_d, idx) => {
          const key = getDraftKey(selectedSignal.id, idx);
          if (next[key] === undefined && !convertedDraftWorkItems[key]) {
            next[key] = true;
          }
        });
        return next;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedSignal?.id,
    selectedSignal?.status,
    selectedSignal?.extractedDrafts?.length,
    selectedSignal ? (localSplitDraftsBySignal[selectedSignal.id]?.length || 0) : 0,
  ]);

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

  const openDraftDrawer = (idx: number) => {
    if (!selectedSignal) return;
    handleSelectDraftTab(idx);
    setDrawerOpen(true);
  };

  const handleAddManualChecklistRow = () => {
    if (!selectedSignal) return;
    const newIndex = signalDraftList.length;
    const blankDraft: SevenElementsDraft = {
      title: '',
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
    };
    setCustomAddedDraftsBySignal((prev) => ({
      ...prev,
      [selectedSignal.id]: [...(prev[selectedSignal.id] || []), blankDraft],
    }));
    const key = getDraftKey(selectedSignal.id, newIndex);
    setSelectedDraftKeys((prev) => ({ ...prev, [key]: true }));
    setActiveDraftIndex(newIndex);
    setAssigneeRecommendation(null);
    setDraft(blankDraft);
    setDrawerOpen(true);
  };

  const handleRemoveChecklistRow = (idx: number) => {
    if (!selectedSignal) return;
    const key = getDraftKey(selectedSignal.id, idx);
    setRemovedDraftKeys((prev) => ({ ...prev, [key]: true }));
    setSelectedDraftKeys((prev) => ({ ...prev, [key]: false }));
    if (drawerOpen && activeDraftIndex === idx) {
      setDrawerOpen(false);
    }
  };

  const handleApplyBatchProject = (projectId: string) => {
    setBatchProjectPick(projectId);
    if (!selectedSignal || !projectId) return;
    let applied = 0;
    const updates: Record<string, SevenElementsDraft> = {};
    signalDraftList.forEach((_d, idx) => {
      const key = getDraftKey(selectedSignal.id, idx);
      if (removedDraftKeys[key] || convertedDraftWorkItems[key] || !selectedDraftKeys[key]) return;
      const eff = getEffectiveDraft(selectedSignal, idx);
      if (!eff.projectId) {
        updates[key] = { ...eff, projectId };
        applied += 1;
      }
    });
    if (applied > 0) {
      setEditedDraftsByKey((prev) => ({ ...prev, ...updates }));
      if (updates[getDraftKey(selectedSignal.id, activeDraftIndex)]) {
        setDraft(updates[getDraftKey(selectedSignal.id, activeDraftIndex)]);
      }
      showToast(`已为 ${applied} 条已勾选待办补齐关联项目`, 'success');
    } else {
      showToast('已勾选待办均已有关联项目，无需重复覆盖', 'info');
    }
  };

  const handleApplyTodayStartDate = () => {
    if (!selectedSignal) return;
    const today = getTodayStr();
    let applied = 0;
    const updates: Record<string, SevenElementsDraft> = {};
    signalDraftList.forEach((_d, idx) => {
      const key = getDraftKey(selectedSignal.id, idx);
      if (removedDraftKeys[key] || convertedDraftWorkItems[key] || !selectedDraftKeys[key]) return;
      const eff = getEffectiveDraft(selectedSignal, idx);
      if (!eff.startDate) {
        updates[key] = { ...eff, startDate: today };
        applied += 1;
      }
    });
    if (applied > 0) {
      setEditedDraftsByKey((prev) => ({ ...prev, ...updates }));
      if (updates[getDraftKey(selectedSignal.id, activeDraftIndex)]) {
        setDraft(updates[getDraftKey(selectedSignal.id, activeDraftIndex)]);
      }
      showToast(`已为 ${applied} 条已勾选待办统一设置开始日期为今日`, 'success');
    } else {
      showToast('已勾选待办均已设置开始日期', 'info');
    }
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
      setSelectedDraftKeys((prev) => ({
        ...prev,
        ...Object.fromEntries(extracted.map((_d, idx) => [getDraftKey(selectedSignal.id, idx), true])),
      }));
    }
    setActionMode('create_task');
    showToast(
      `已按原文条目拆分出 ${extracted.length} 条待办（未提及的七要素保持留空，绝不自动编造）`,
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
    if (!d.objective.trim()) miss.push('目标');
    if (!d.ownerId) miss.push('责任人');
    if (!d.startDate) miss.push('开始时间');
    if (!d.dueDate) miss.push('截止时间');
    if (!d.priority) miss.push('优先级');
    if (!d.acceptanceCriteria.trim()) miss.push('交付标准');
    if (!d.projectId) miss.push('关联项目');
    return miss;
  };
  const liveMissing = checkDraftMissing(draft);
  const dateConflict = Boolean(draft.startDate && draft.dueDate && draft.startDate > draft.dueDate);
  const canConvert = liveMissing.length === 0 && !dateConflict && Boolean(draft.title.trim());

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

  const handleApplyRuleToCriteria = (ruleTitle: string, snippet: string) => {
    if (draft.acceptanceCriteria.includes(snippet)) return;
    const nextCriteria = draft.acceptanceCriteria.trim()
      ? `${draft.acceptanceCriteria.trim()}\n${snippet}`
      : snippet;
    updateCurrentDraft({ ...draft, acceptanceCriteria: nextCriteria });
    showToast(`已将企业规则「${ruleTitle}」写入当前交付标准`, 'success');
  };

  const currentDraftKey = selectedSignal ? getDraftKey(selectedSignal.id, activeDraftIndex) : '';
  const currentDraftConvertedId = currentDraftKey ? convertedDraftWorkItems[currentDraftKey] : undefined;

  const advanceOrNavigateAfterConvert = (signal: Signal, createdId: string) => {
    const nextMap = { ...convertedDraftWorkItems, [getDraftKey(signal.id, activeDraftIndex)]: createdId };
    setConvertedDraftWorkItems(nextMap);

    if (signalDraftList.length > 1) {
      const nextUnconvertedIdx = signalDraftList.findIndex(
        (_d, idx) =>
          idx !== activeDraftIndex &&
          !removedDraftKeys[getDraftKey(signal.id, idx)] &&
          !nextMap[getDraftKey(signal.id, idx)]
      );
      if (nextUnconvertedIdx >= 0) {
        setActiveDraftIndex(nextUnconvertedIdx);
        setAssigneeRecommendation(null);
        setDraft(getEffectiveDraft(signal, nextUnconvertedIdx));
        showToast(
          `第 ${activeDraftIndex + 1} 条待办已下发，已自动切换至下一条待处理项`,
          'success'
        );
        return;
      }
    }
    setDrawerOpen(false);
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

  const handleBatchConvertSelected = async (stageIncompleteOverride?: boolean) => {
    if (!selectedSignal) return;
    const stageIncomplete =
      stageIncompleteOverride !== undefined ? stageIncompleteOverride : allowPendingOnBatch;

    const payloadItems: Array<{
      draftIndex: number;
      draft: SevenElementsDraft;
      allowPendingConfirmation: boolean;
    }> = [];

    signalDraftList.forEach((_d, idx) => {
      const key = getDraftKey(selectedSignal.id, idx);
      if (removedDraftKeys[key] || convertedDraftWorkItems[key] || !selectedDraftKeys[key]) return;
      const itemDraft = getEffectiveDraft(selectedSignal, idx);
      if (!itemDraft.title.trim()) return;
      const miss = checkDraftMissing(itemDraft);
      const isComplete = miss.length === 0;
      if (!isComplete && !stageIncomplete) return;
      payloadItems.push({
        draftIndex: idx,
        draft: itemDraft,
        allowPendingConfirmation: !isComplete && stageIncomplete,
      });
    });

    if (payloadItems.length === 0) {
      showToast(
        stageIncomplete
          ? '请先勾选至少 1 条包含标题的待办项'
          : '已勾选项中暂无七要素全部齐全的条目；请打开右侧抽屉补齐或开启「缺项暂存为待确认」',
        'warning'
      );
      return;
    }

    setBatchConverting(true);
    try {
      const res = await batchConvertSignalToWorkItems(selectedSignal.id, payloadItems);
      if (res) {
        const nextConverted = { ...convertedDraftWorkItems };
        const nextChecked = { ...selectedDraftKeys };
        for (const item of res.createdDraftIndices) {
          const key = getDraftKey(selectedSignal.id, item.draftIndex);
          nextConverted[key] = item.workItemId;
          nextChecked[key] = false;
        }
        setConvertedDraftWorkItems(nextConverted);
        setSelectedDraftKeys(nextChecked);
      }
    } finally {
      setBatchConverting(false);
    }
  };

  const uniqueSources = Array.from(new Set(signals.map((s) => s.sourceSystem)));
  const isAnalyzing = Boolean(selectedSignal && busyAction === `analyze:${selectedSignal.id}`);

  const activeChecklistRows = selectedSignal
    ? signalDraftList
        .map((_base, idx) => ({
          idx,
          key: getDraftKey(selectedSignal.id, idx),
          eff: getEffectiveDraft(selectedSignal, idx),
          convertedId: convertedDraftWorkItems[getDraftKey(selectedSignal.id, idx)],
        }))
        .filter((row) => !removedDraftKeys[row.key])
    : [];

  const activeRowPosition = activeChecklistRows.findIndex((r) => r.idx === activeDraftIndex);
  const currentDisposalLabel =
    DISPOSAL_OPTIONS.find((opt) => opt.id === actionMode)?.label || '拆解并下发任务';

  return (
    <div className="space-y-4">
      {/* Focused Header: One Clear Purpose, One Primary Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">会议与消息待办中心</h1>
          <p className="text-[13px] text-slate-500 mt-1">
            汇集各渠道会议纪要与工作消息，智能拆解行动项并核验七要素后一键下发执行
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
          <button
            type="button"
            onClick={() => {
              setIntakeTab('tencent_pull');
              setTmPullResult(null);
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Video className="w-4 h-4" />
            <span>按会议号拉取纪要</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setIntakeTab('minutes');
              setManualOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4" />
            <span>上传纪要 / 新建录入</span>
          </button>
        </div>
      </div>

      {/* Streamlined Filter Strip (4 Executive Views + Source Channel) */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {FILTER_GROUPS.map((group) => {
            const count = signals.filter(group.match).length;
            const active = statusFilter === group.id;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => setStatusFilter(group.id)}
                className={`px-3 py-1.5 text-[13px] rounded-md transition-colors ${
                  active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {group.label} <span className="tabular-nums opacity-80 ml-0.5">{count}</span>
              </button>
            );
          })}
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          aria-label="按来源渠道筛选"
          className="text-[13px] bg-slate-50 border border-slate-200 rounded-md px-3 py-1.5 text-slate-700"
        >
          <option value="全部">全部来源渠道</option>
          {uniqueSources.map((src) => (
            <option key={src} value={src}>
              {src}
            </option>
          ))}
        </select>
      </div>

      {/* Equal-Height Split Master-Detail Workbench (Aligned Top & Bottom on Desktop) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch xl:h-[calc(100dvh-13.5rem)] xl:min-h-[620px]">
        {/* Left Queue */}
        <div className="xl:col-span-4 flex flex-col h-full min-h-0 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between text-[13px] shrink-0">
            <span className="tabular-nums font-semibold text-slate-800">
              待处理来源 ({filteredSignals.length})
            </span>
            <span className="tabular-nums text-slate-500">
              {pendingQueueCount > 0 ? `需决策 ${pendingQueueCount} 项` : '当前队列已清零'}
            </span>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100">
            {filteredSignals.length === 0 ? (
              <div className="px-5 py-12 text-center text-[13px] text-slate-500">
                当前筛选条件下暂无待处理记录
              </div>
            ) : (
              filteredSignals.map((sig) => {
                const active = selectedSignal?.id === sig.id;
                const linkedCount = linkedCountBySignalId.get(sig.id) || 0;
                const draftCount = sig.extractedDrafts?.length || 0;
                return (
                  <button
                    key={sig.id}
                    type="button"
                    onClick={() => navigate('inbox', { signalId: sig.id })}
                    className={`w-full text-left px-4 py-3.5 transition-colors border-l-2 ${
                      active
                        ? 'bg-blue-50/70 border-l-blue-700'
                        : 'border-l-transparent hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[13px] font-medium text-slate-500 truncate">
                        {sig.sourceSystem}
                      </span>
                      <SignalStatusBadge status={sig.status} />
                    </div>
                    <div
                      className={`text-sm font-semibold line-clamp-1 ${
                        active ? 'text-blue-950' : 'text-slate-900'
                      }`}
                    >
                      {sig.title}
                    </div>
                    <p className="text-[13px] text-slate-600 line-clamp-1 mt-1">{sig.summary}</p>
                    <div className="flex items-center justify-between gap-2 mt-2 text-[13px] text-slate-500">
                      <span className="truncate font-medium text-slate-600">
                        {linkedCount > 0
                          ? `已下发 ${linkedCount} 条任务`
                          : draftCount > 1
                            ? `待确认 ${draftCount} 条待办`
                            : sig.aiRecognizedIntent}
                      </span>
                      <span className="tabular-nums shrink-0 text-slate-400">{sig.receivedAt.slice(5, 16)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Executive Detail & Action Workbench */}
        {selectedSignal ? (
          <div className="xl:col-span-8 flex flex-col h-full min-h-0 bg-white border border-slate-200 rounded-lg overflow-hidden">
            {/* Fixed Top Decision Header */}
            <div className="px-5 py-4 border-b border-slate-200 bg-white shrink-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-slate-500">
                    <span className="font-medium text-slate-700">{selectedSignal.sourceSystem}</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <SignalStatusBadge status={selectedSignal.status} />
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="tabular-nums">{selectedSignal.receivedAt}</span>
                  </div>
                  <h2 className="text-base font-semibold text-slate-900 leading-snug">
                    {selectedSignal.title}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleLocalRuleSplit}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                    title="按原文编号与发言快速拆分多条可编辑待办，缺失七要素保持留空"
                  >
                    <Layers className="w-3.5 h-3.5 text-slate-600" />
                    <span>快速按条拆分</span>
                  </button>
                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={() => void runAiAnalysisOnSignal(selectedSignal.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{isAnalyzing ? '智能拆解中...' : '智能拆解待办'}</span>
                  </button>
                </div>
              </div>

              {/* Concise AI Decision Brief */}
              <div className="bg-blue-50/55 border border-blue-100 rounded-md px-3.5 py-2.5 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="font-semibold text-blue-950">
                    智能研判：{selectedSignal.aiRecognizedIntent}
                  </span>
                  <span className="text-blue-700 font-medium tabular-nums">
                    建议：{selectedSignal.aiSuggestedAction} · 置信度 {Math.round(selectedSignal.aiConfidence * 100)}%
                  </span>
                </div>
                <p className="text-[13px] text-slate-700 leading-relaxed line-clamp-2">
                  {selectedSignal.aiReasoning}
                </p>
              </div>
            </div>

            {/* Scrollable Workbench Body */}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
              {/* Collapsible Raw Source Content (Default Collapsed to Spotlight Action Items) */}
              <details className="group rounded-md border border-slate-200 bg-slate-50/60">
                <summary className="list-none cursor-pointer px-3.5 py-2.5 flex items-center justify-between gap-3 text-[13px] select-none hover:bg-slate-100/70 transition-colors rounded-md">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-slate-800 shrink-0">原始纪要与消息正文</span>
                    <span className="text-slate-500 truncate">
                      {selectedSignal.rawContent.replace(/\s+/g, ' ').slice(0, 72)}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-blue-700 font-medium shrink-0">
                    <span className="group-open:hidden">展开全文</span>
                    <span className="hidden group-open:inline">收起全文</span>
                    <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
                  </span>
                </summary>
                <div className="px-3.5 pb-3.5 pt-1 border-t border-slate-200/70">
                  <div className="bg-white border border-slate-200/70 rounded-md p-3.5 text-sm text-slate-700 whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                    {selectedSignal.rawContent}
                  </div>
                </div>
              </details>

              {/* Already-Dispatched Tasks Strip */}
              {signalLinkedWorkItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="font-semibold text-slate-900 tabular-nums">
                      本次来源已下发任务（{signalLinkedWorkItems.length} 条）
                    </span>
                    <span className="text-slate-500">点击条目查看执行进度</span>
                  </div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md bg-white overflow-hidden">
                    {signalLinkedWorkItems.map((wi) => (
                      <button
                        key={wi.id}
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: wi.id })}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors flex flex-wrap items-center justify-between gap-2 text-[13px]"
                      >
                        <span className="font-medium text-slate-900 truncate flex-1 min-w-[200px]">
                          {wi.title}
                        </span>
                        <div className="flex items-center gap-2.5 shrink-0 text-slate-500 tabular-nums">
                          <span>责任人：{wi.ownerId ? userNameById.get(wi.ownerId) || '待定' : '待定'}</span>
                          <span>截止：{wi.dueDate || '待补齐'}</span>
                          <StatusBadge status={wi.status} />
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Primary Focus: Actionable Task Checklist + Compact Secondary Disposal Selector */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {actionMode === 'create_task' ? '待下发任务清单' : currentDisposalLabel}
                    </h3>
                    {actionMode === 'create_task' && (
                      <span className="text-[13px] text-slate-500 tabular-nums">
                        共 {activeChecklistRows.length} 条
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {actionMode === 'create_task' && (
                      <button
                        type="button"
                        onClick={handleAddManualChecklistRow}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md transition-colors whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>新增待办</span>
                      </button>
                    )}
                    <div className="inline-flex items-center gap-1.5 text-[13px]">
                      <label htmlFor="disposal-mode-select" className="text-slate-500 whitespace-nowrap">
                        处理方式：
                      </label>
                      <select
                        id="disposal-mode-select"
                        value={actionMode}
                        onChange={(e) => setActionMode(e.target.value as DisposalMode)}
                        className="px-2.5 py-1.5 text-[13px] font-medium bg-slate-50 border border-slate-200 rounded-md text-slate-700"
                      >
                        {DISPOSAL_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {actionMode === 'create_task' && (() => {
                  const pendingRows = activeChecklistRows.filter((r) => !r.convertedId);
                  const checkedPendingRows = pendingRows.filter((r) => Boolean(selectedDraftKeys[r.key]));
                  const readyCheckedCount = checkedPendingRows.filter(
                    (r) =>
                      Boolean(r.eff.title.trim()) &&
                      checkDraftMissing(r.eff).length === 0 &&
                      !(r.eff.startDate && r.eff.dueDate && r.eff.startDate > r.eff.dueDate)
                  ).length;
                  const incompleteCheckedCount = checkedPendingRows.length - readyCheckedCount;
                  const allPendingChecked =
                    pendingRows.length > 0 && checkedPendingRows.length === pendingRows.length;

                  return (
                    <div className="space-y-3">
                      {/* Batch Quick-Fill & Dispatch Bar */}
                      <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={allPendingChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setSelectedDraftKeys((prev) => {
                                  const next = { ...prev };
                                  pendingRows.forEach((r) => {
                                    next[r.key] = checked;
                                  });
                                  return next;
                                });
                              }}
                              className="rounded border-slate-300"
                            />
                            <span className="tabular-nums">
                              全选（已选 {checkedPendingRows.length} 条 · 要素齐全 {readyCheckedCount} 条
                              {incompleteCheckedCount > 0 ? ` · 待补全 ${incompleteCheckedCount} 条` : ''}）
                            </span>
                          </label>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600 cursor-pointer whitespace-nowrap">
                              <input
                                type="checkbox"
                                checked={allowPendingOnBatch}
                                onChange={(e) => setAllowPendingOnBatch(e.target.checked)}
                                className="rounded border-slate-300"
                              />
                              <span>缺项暂存为待确认</span>
                            </label>
                            <button
                              type="button"
                              disabled={batchConverting || checkedPendingRows.length === 0}
                              onClick={() => void handleBatchConvertSelected()}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums"
                            >
                              <ListChecks className="w-3.5 h-3.5" />
                              <span>
                                {batchConverting
                                  ? '正在下发...'
                                  : `一键下发已选任务 (${checkedPendingRows.length})`}
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 text-[13px]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-slate-500 shrink-0">批量补齐：</span>
                            <select
                              value={batchProjectPick}
                              onChange={(e) => handleApplyBatchProject(e.target.value)}
                              aria-label="批量套用关联项目"
                              className="px-2.5 py-1 text-[13px] bg-white border border-slate-300 rounded text-slate-700"
                            >
                              <option value="">统一套用关联项目...</option>
                              {projects.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={handleApplyTodayStartDate}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded transition-colors whitespace-nowrap"
                            >
                              <Calendar className="w-3.5 h-3.5 text-slate-500" />
                              <span>开始时间设为今日</span>
                            </button>
                          </div>
                          <span className="text-slate-500">点击任意待办打开右侧详情编辑</span>
                        </div>
                      </div>

                      {/* Hairline-Divided Clickable Summary Checklist Rows */}
                      {activeChecklistRows.length === 0 ? (
                        <div className="rounded-md border border-dashed border-slate-300 p-8 text-center space-y-1.5 text-[13px] text-slate-500">
                          <div className="font-medium text-slate-700">暂未拆解出待办项</div>
                          <div>请点击右上角「智能拆解待办」或「快速按条拆分」，也可手动新增待办。</div>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-200 border border-slate-200 rounded-md bg-white overflow-hidden">
                          {activeChecklistRows.map(({ idx, key, eff, convertedId }, displayIdx) => {
                            const rowMissing = checkDraftMissing(eff);
                            const rowDateConflict = Boolean(
                              eff.startDate && eff.dueDate && eff.startDate > eff.dueDate
                            );
                            const isChecked = Boolean(selectedDraftKeys[key]);
                            const isRowComplete =
                              Boolean(eff.title.trim()) && rowMissing.length === 0 && !rowDateConflict;
                            const isRowActive = drawerOpen && activeDraftIndex === idx;
                            const ownerName = eff.ownerId ? userNameById.get(eff.ownerId) : '';
                            const proj = eff.projectId ? projectById.get(eff.projectId) : undefined;
                            const executorAgent =
                              eff.assigneeType === 'agent' && eff.assigneeId
                                ? agentNameById.get(eff.assigneeId)
                                : '';

                            return (
                              <div
                                key={key}
                                role="button"
                                tabIndex={0}
                                onClick={() => openDraftDrawer(idx)}
                                onKeyDown={(e) => {
                                  if (!e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === ' ')) {
                                    e.preventDefault();
                                    openDraftDrawer(idx);
                                  }
                                }}
                                className={`group px-4 py-3.5 transition-colors cursor-pointer focus:outline-none focus-visible:bg-blue-50/70 ${
                                  isRowActive
                                    ? 'bg-blue-50/60 border-l-2 border-l-blue-700'
                                    : convertedId
                                      ? 'bg-emerald-50/35 hover:bg-emerald-50/60'
                                      : isChecked
                                        ? 'bg-white hover:bg-slate-50/90'
                                        : 'bg-slate-50/50 hover:bg-slate-100/70 opacity-80'
                                }`}
                              >
                                <div className="flex items-start gap-3">
                                  <div
                                    className="pt-0.5 shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {convertedId ? (
                                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                                    ) : (
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={(e) =>
                                          setSelectedDraftKeys((prev) => ({
                                            ...prev,
                                            [key]: e.target.checked,
                                          }))
                                        }
                                        aria-label={`勾选第 ${displayIdx + 1} 条待办`}
                                        className="rounded border-slate-300 cursor-pointer"
                                      />
                                    )}
                                  </div>

                                  <div className="flex-1 min-w-0 space-y-1.5">
                                    {/* Top Line: Index + Title + Priority + Status + Actions */}
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0 flex-1">
                                        <span className="text-[13px] tabular-nums font-medium text-slate-400 shrink-0">
                                          {String(displayIdx + 1).padStart(2, '0')}
                                        </span>
                                        <span
                                          className={`text-sm font-semibold truncate ${
                                            eff.title.trim() ? 'text-slate-900' : 'text-amber-700'
                                          }`}
                                        >
                                          {eff.title.trim() || '未命名待办（点击补充完整信息）'}
                                        </span>
                                        {eff.priority ? (
                                          <PriorityBadge priority={eff.priority} />
                                        ) : (
                                          <span className="text-[13px] font-medium text-amber-700 shrink-0">
                                            优先级待定
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-3 shrink-0">
                                        {convertedId ? (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              navigate('workitems', { workItemId: convertedId });
                                            }}
                                            className="inline-flex items-center gap-1 text-[13px] font-semibold text-emerald-700 hover:underline whitespace-nowrap"
                                          >
                                            <span>已下发 · 查看任务</span>
                                            <ArrowRight className="w-3.5 h-3.5" />
                                          </button>
                                        ) : (
                                          <>
                                            <span
                                              className={`text-[13px] font-medium whitespace-nowrap ${
                                                rowDateConflict
                                                  ? 'text-red-700'
                                                  : isRowComplete
                                                    ? 'text-emerald-700'
                                                    : 'text-amber-700'
                                              }`}
                                            >
                                              {rowDateConflict
                                                ? '日期冲突'
                                                : isRowComplete
                                                  ? '七要素齐全'
                                                  : `缺 ${rowMissing.length} 项：${rowMissing.slice(0, 2).join('、')}${
                                                      rowMissing.length > 2 ? '等' : ''
                                                    }`}
                                            </span>
                                            <span className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-500 group-hover:text-blue-700 transition-colors whitespace-nowrap">
                                              <Pencil className="w-3.5 h-3.5" />
                                              <span>编辑</span>
                                              <ChevronRight className="w-3.5 h-3.5" />
                                            </span>
                                            {activeChecklistRows.length > 1 && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  handleRemoveChecklistRow(idx);
                                                }}
                                                aria-label="移除该条待办"
                                                className="text-slate-400 hover:text-red-600 p-0.5 rounded transition-colors"
                                              >
                                                <Trash2 className="w-3.5 h-3.5" />
                                              </button>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    </div>

                                    {/* Objective & Optional Excerpt */}
                                    <div className="space-y-1">
                                      {eff.objective.trim() ? (
                                        <p className="text-[13px] text-slate-700 line-clamp-1 leading-relaxed">
                                          <span className="text-slate-500">目标：</span>
                                          {eff.objective}
                                        </p>
                                      ) : (
                                        <p className="text-[13px] text-amber-700/90 leading-relaxed">
                                          目标待补充 · 点击打开右侧抽屉填写具体目标与验收标准
                                        </p>
                                      )}
                                      {eff.sourceExcerpt && (
                                        <div className="border-l-2 border-slate-200 pl-2.5 text-[13px] text-slate-500 line-clamp-1 leading-relaxed">
                                          原文摘录：「{eff.sourceExcerpt}」
                                        </div>
                                      )}
                                    </div>

                                    {/* Clean Metadata Line */}
                                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-slate-600 pt-0.5">
                                      <span>
                                        <span className="text-slate-400">责任人 </span>
                                        <span
                                          className={
                                            ownerName ? 'font-medium text-slate-800' : 'text-amber-700 font-medium'
                                          }
                                        >
                                          {ownerName || '待指定'}
                                        </span>
                                      </span>
                                      {executorAgent && (
                                        <>
                                          <span aria-hidden="true" className="text-slate-300">·</span>
                                          <span className="text-blue-700 font-medium">协作：{executorAgent}</span>
                                        </>
                                      )}
                                      <span aria-hidden="true" className="text-slate-300">·</span>
                                      <span className="truncate max-w-[260px]">
                                        <span className="text-slate-400">项目 </span>
                                        <span className={proj ? 'text-slate-800' : 'text-amber-700 font-medium'}>
                                          {proj ? proj.name : '待关联'}
                                        </span>
                                      </span>
                                      <span aria-hidden="true" className="text-slate-300">·</span>
                                      <span className="tabular-nums">
                                        <span className="text-slate-400">排期 </span>
                                        <span
                                          className={
                                            rowDateConflict
                                              ? 'text-red-700 font-medium'
                                              : eff.startDate && eff.dueDate
                                                ? 'text-slate-800'
                                                : 'text-amber-700 font-medium'
                                          }
                                        >
                                          {eff.startDate || '待定'} 至 {eff.dueDate || '待定'}
                                        </span>
                                      </span>
                                      <span aria-hidden="true" className="text-slate-300">·</span>
                                      <span>
                                        <span className="text-slate-400">交付标准 </span>
                                        <span
                                          className={
                                            eff.acceptanceCriteria.trim()
                                              ? 'text-slate-700'
                                              : 'text-amber-700 font-medium'
                                          }
                                        >
                                          {eff.acceptanceCriteria.trim() ? '已明确' : '待补充'}
                                        </span>
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {actionMode === 'link_task' && (
                  <div className="rounded-md border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <label className="block text-[13px] font-medium text-slate-700">
                      选择要关联的现有任务（当前记录将挂接为只读背景材料）
                    </label>
                    <select
                      value={targetWorkItemId}
                      onChange={(e) => setTargetWorkItemId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {workItems.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.title}（{w.status}）
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void linkSignalToWorkItem(selectedSignal.id, targetWorkItemId)}
                      className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      确认关联至该任务
                    </button>
                  </div>
                )}

                {actionMode === 'link_project' && (
                  <div className="rounded-md border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <label className="block text-[13px] font-medium text-slate-700">
                      选择要归档的目标项目
                    </label>
                    <select
                      value={targetProjectId}
                      onChange={(e) => setTargetProjectId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void linkSignalToProject(selectedSignal.id, targetProjectId)}
                      className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      确认归档至项目
                    </button>
                  </div>
                )}

                {actionMode === 'merge' && (
                  <div className="rounded-md border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <label className="block text-[13px] font-medium text-slate-700">
                      选择要并入的主记录
                    </label>
                    <select
                      value={mergeTargetId}
                      onChange={(e) => setMergeTargetId(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">请选择要并入的主记录...</option>
                      {signals
                        .filter((s) => s.id !== selectedSignal.id)
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}（{s.sourceSystem}）
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!mergeTargetId}
                      onClick={() => void mergeDuplicateSignal(selectedSignal.id, mergeTargetId)}
                      className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                    >
                      确认合并重复记录
                    </button>
                  </div>
                )}

                {actionMode === 'ignore' && (
                  <div className="rounded-md border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <label className="block text-[13px] font-medium text-slate-700">
                      无需处理说明
                    </label>
                    <input
                      value={ignoreReason}
                      onChange={(e) => setIgnoreReason(e.target.value)}
                      placeholder="填写无需转化为正式任务的原因..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => void ignoreSignal(selectedSignal.id, ignoreReason)}
                      className="px-4 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                    >
                      标记无需处理
                    </button>
                  </div>
                )}

                {actionMode === 'transfer' && (
                  <div className="rounded-md border border-slate-200 bg-slate-50/50 p-4 space-y-3">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">
                        指派研判负责人
                      </label>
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
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1">
                        转交说明
                      </label>
                      <input
                        value={transferNote}
                        onChange={(e) => setTransferNote(e.target.value)}
                        placeholder="填写需要对方确认或决策的重点..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void transferSignalToHuman(selectedSignal.id, reviewerId, transferNote)}
                      className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      确认转交研判
                    </button>
                  </div>
                )}
              </div>

              {/* Collapsible Processing History & Source Archive (Cleanly Tucked at Bottom) */}
              <details className="group rounded-md border border-slate-200 bg-slate-50/40">
                <summary className="list-none cursor-pointer px-3.5 py-2.5 flex items-center justify-between gap-2 text-[13px] select-none hover:bg-slate-100/60 transition-colors rounded-md">
                  <span className="font-medium text-slate-700 tabular-nums">
                    处理记录与来源档案（{selectedSignal.processingHistory.length} 条记录）
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 transition-transform group-open:rotate-180" />
                </summary>
                <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200/70 space-y-3">
                  <div className="divide-y divide-slate-100">
                    {selectedSignal.processingHistory.map((h) => (
                      <div key={h.id} className="py-2 first:pt-0 last:pb-0 flex items-start gap-3 text-[13px]">
                        <span className="text-slate-500 shrink-0 tabular-nums">{h.timestamp}</span>
                        <span className="font-medium text-slate-800 shrink-0">{h.actor}</span>
                        <span className="text-slate-600">
                          <strong className="text-slate-900">{h.action}</strong>：{h.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="pt-2 border-t border-slate-200/70 text-[13px] text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                    <span>来源渠道：{selectedSignal.sourceSystem}</span>
                    <span>外部流水参考：{selectedSignal.sourceExternalId}</span>
                  </div>
                </div>
              </details>
            </div>
          </div>
        ) : (
          <div className="xl:col-span-8 flex items-center justify-center bg-white border border-slate-200 rounded-lg p-12 text-sm text-slate-500">
            请从左侧选择一条会议纪要或消息记录查看详情
          </div>
        )}
      </div>

      {/* Right-Side Slide-Over Drawer for Checklist Item Detail & 7-Element Editing */}
      <NativeDialog
        open={Boolean(drawerOpen && selectedSignal)}
        onClose={() => setDrawerOpen(false)}
        variant="drawer-right"
        closedBy="any"
        backdropTone="subtle"
        ariaLabel="待办详情与七要素编辑抽屉"
        className="max-w-[600px]"
      >
        {selectedSignal && (
          <div className="relative w-full h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col">
            {/* Sticky Drawer Header */}
            <div className="px-6 py-4 border-b border-slate-200 bg-white shrink-0 flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="font-semibold text-blue-700 tabular-nums">
                    第 {(activeRowPosition >= 0 ? activeRowPosition : activeDraftIndex) + 1} / 共 {Math.max(1, activeChecklistRows.length)} 条待办
                  </span>
                  <span aria-hidden="true" className="text-slate-300">·</span>
                  {currentDraftConvertedId ? (
                    <span className="font-medium text-emerald-700">已生成正式任务</span>
                  ) : dateConflict ? (
                    <span className="font-medium text-red-700">日期冲突</span>
                  ) : liveMissing.length === 0 && draft.title.trim() ? (
                    <span className="font-medium text-emerald-700">七要素齐全</span>
                  ) : (
                    <span className="font-medium text-amber-700">缺 {liveMissing.length} 项必填要素</span>
                  )}
                </div>
                <h3 className="text-base font-semibold text-slate-900 truncate">
                  {draft.title.trim() || '未命名待办事项'}
                </h3>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {activeChecklistRows.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={activeRowPosition <= 0}
                      onClick={() => {
                        if (activeRowPosition > 0) {
                          handleSelectDraftTab(activeChecklistRows[activeRowPosition - 1].idx);
                        }
                      }}
                      aria-label="上一条待办"
                      title="上一条待办"
                      className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent rounded-md transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={activeRowPosition < 0 || activeRowPosition >= activeChecklistRows.length - 1}
                      onClick={() => {
                        if (activeRowPosition >= 0 && activeRowPosition < activeChecklistRows.length - 1) {
                          handleSelectDraftTab(activeChecklistRows[activeRowPosition + 1].idx);
                        }
                      }}
                      aria-label="下一条待办"
                      title="下一条待办"
                      className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent rounded-md transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="关闭抽屉"
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md transition-colors ml-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Scrollable Drawer Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {/* Source & Meeting Quote Context */}
              <div className="rounded-md bg-slate-50 border border-slate-200/80 p-3.5 space-y-2 text-[13px]">
                <div className="font-medium text-slate-800">
                  来源：{selectedSignal.sourceSystem} · {selectedSignal.title}
                </div>
                {draft.sourceExcerpt && (
                  <div className="border-l-2 border-blue-600/60 pl-3 text-slate-700 leading-relaxed">
                    <span className="font-medium text-slate-900">原文摘录：</span>
                    「{draft.sourceExcerpt}」
                  </div>
                )}
              </div>

              {/* Already Converted Banner */}
              {currentDraftConvertedId && (
                <div className="flex items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-md px-3.5 py-2.5 text-[13px] text-emerald-900">
                  <span>该待办已转化为正式工作事项（当前为只读回溯视图）。</span>
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      navigate('workitems', { workItemId: currentDraftConvertedId });
                    }}
                    className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
                  >
                    前往任务详情 →
                  </button>
                </div>
              )}

              {/* Strict 7-Element Completeness Indicator */}
              {!currentDraftConvertedId &&
                (liveMissing.length > 0 || dateConflict ? (
                  <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-200/80 rounded-md p-3.5 text-[13px] text-amber-900">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-semibold">
                        七要素核验提示：未补齐前仅可暂存为「待确认」，系统绝不自动编造
                      </div>
                      {liveMissing.length > 0 && <div>当前缺失：{liveMissing.join('、')}</div>}
                      {dateConflict && (
                        <div className="text-red-700 font-medium">逻辑冲突：开始时间晚于截止时间</div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200/80 rounded-md px-3.5 py-2.5 text-[13px] text-emerald-800">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>七要素全部核验通过，可直接生成此条任务或返回清单批量下发。</span>
                  </div>
                ))}

              {/* Matched Enterprise Rules Guardrail */}
              {matchedInboxRules.length > 0 && !currentDraftConvertedId && (
                <div className="border border-slate-200 rounded-md bg-slate-50/70 p-3.5 space-y-2.5 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" />
                      <span>命中已生效企业规则（{matchedInboxRules.length} 条）</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerOpen(false);
                        navigate('agents');
                      }}
                      className="text-[13px] font-medium text-blue-700 hover:underline"
                    >
                      管理规则 →
                    </button>
                  </div>
                  <div className="space-y-2">
                    {matchedInboxRules.map((m) => {
                      const alreadyApplied =
                        draft.acceptanceCriteria.includes(m.recommendedCriteriaSnippet) ||
                        draft.acceptanceCriteria.includes(m.rule.id);
                      return (
                        <div
                          key={m.rule.id}
                          className="bg-white border border-blue-200/80 rounded-md px-3 py-2.5 flex flex-wrap items-start justify-between gap-2"
                        >
                          <div className="space-y-0.5 flex-1 min-w-[200px]">
                            <div className="font-semibold text-slate-900">{m.rule.title}</div>
                            <div className="text-slate-600">约束：{m.rule.action}</div>
                          </div>
                          <button
                            type="button"
                            disabled={alreadyApplied}
                            onClick={() => handleApplyRuleToCriteria(m.rule.title, m.recommendedCriteriaSnippet)}
                            className={`px-2.5 py-1 text-[13px] font-medium rounded transition-colors shrink-0 ${
                              alreadyApplied
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                : 'bg-blue-700 hover:bg-blue-800 text-white'
                            }`}
                          >
                            {alreadyApplied ? '已写入标准' : '写入交付标准'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Full 7-Element Editable Form */}
              <div className="space-y-4">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1.5">任务标题 *</label>
                  <input
                    value={draft.title}
                    disabled={Boolean(currentDraftConvertedId)}
                    onChange={(e) => updateCurrentDraft({ ...draft, title: e.target.value })}
                    placeholder="请输入独立、清晰的任务标题"
                    className={`w-full px-3 py-2 text-sm border rounded-md focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                      !draft.title.trim() ? 'border-amber-400 bg-amber-50/30' : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1.5">1. 任务目标 *</label>
                  <textarea
                    rows={3}
                    value={draft.objective}
                    disabled={Boolean(currentDraftConvertedId)}
                    onChange={(e) => updateCurrentDraft({ ...draft, objective: e.target.value })}
                    placeholder="明确本次任务需解决的问题或达成的业务结果"
                    className={`w-full px-3 py-2 text-sm border rounded-md focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                      !draft.objective.trim() ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[13px] font-medium text-slate-700">2. 责任人 *</label>
                      {!currentDraftConvertedId && (
                        <button
                          type="button"
                          disabled={recommendingAssignee}
                          onClick={() => void handleSmartRecommendOwner()}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>{recommendingAssignee ? '匹配中...' : '智能匹配责任人'}</span>
                        </button>
                      )}
                    </div>
                    <select
                      value={draft.ownerId}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) =>
                        updateCurrentDraft({
                          ...draft,
                          ownerId: e.target.value,
                          assigneeId: draft.assigneeType === 'human' ? e.target.value : draft.assigneeId,
                        })
                      }
                      className={`w-full px-3 py-2 text-sm border rounded-md bg-white focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                        !draft.ownerId ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300'
                      }`}
                    >
                      <option value="">请选择责任人...</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {u.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1.5">7. 关联项目 *</label>
                    <select
                      value={draft.projectId || ''}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) => updateCurrentDraft({ ...draft, projectId: e.target.value || null })}
                      className={`w-full px-3 py-2 text-sm border rounded-md bg-white focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                        !draft.projectId ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300'
                      }`}
                    >
                      <option value="">请选择关联项目...</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Smart Owner Recommendation Panel */}
                {assigneeRecommendation && !currentDraftConvertedId && (
                  <div
                    className={`p-3.5 rounded-md text-[13px] space-y-2 border ${
                      assigneeRecommendation.suitable
                        ? 'bg-blue-50/60 border-blue-200/80 text-slate-800'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    {assigneeRecommendation.suitable ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-blue-950">
                            推荐人选（匹配能力：{assigneeRecommendation.requiredSkillsDetected.join('、') || '综合执行'}）
                          </span>
                          <button
                            type="button"
                            onClick={() => setAssigneeRecommendation(null)}
                            className="text-slate-500 hover:text-slate-800"
                          >
                            收起
                          </button>
                        </div>
                        <div className="bg-white rounded-md divide-y divide-slate-200/80 border border-slate-200/80 overflow-hidden">
                          {assigneeRecommendation.candidates.slice(0, 3).map((c) => (
                            <div key={c.userId} className="flex items-center justify-between gap-2 px-3 py-2">
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-900">{c.userName}</span>
                                <span className="text-slate-500 ml-1.5 tabular-nums">
                                  {c.title} · 负载 {c.currentLoadPercent}%
                                </span>
                                <div className="text-slate-600 mt-0.5">{c.reasons.join(' ｜ ')}</div>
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
                                  className="px-2.5 py-1 text-[13px] font-medium bg-blue-700 hover:bg-blue-800 text-white rounded transition-colors"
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

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[13px] font-medium text-slate-700">3. 开始时间 *</label>
                      {!currentDraftConvertedId && !draft.startDate && (
                        <button
                          type="button"
                          onClick={() => updateCurrentDraft({ ...draft, startDate: getTodayStr() })}
                          className="text-[13px] font-medium text-blue-700 hover:underline"
                        >
                          设为今日
                        </button>
                      )}
                    </div>
                    <input
                      type="date"
                      value={draft.startDate}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) => updateCurrentDraft({ ...draft, startDate: e.target.value })}
                      className={`w-full px-3 py-2 text-sm border rounded-md tabular-nums focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                        !draft.startDate ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300 bg-white'
                      }`}
                    />
                  </div>

                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1.5">4. 截止时间 *</label>
                    <input
                      type="date"
                      value={draft.dueDate}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) => updateCurrentDraft({ ...draft, dueDate: e.target.value })}
                      className={`w-full px-3 py-2 text-sm border rounded-md tabular-nums focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                        !draft.dueDate || dateConflict ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300 bg-white'
                      }`}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1.5">5. 优先级 *</label>
                    <select
                      value={draft.priority}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) => updateCurrentDraft({ ...draft, priority: e.target.value as Priority })}
                      className={`w-full px-3 py-2 text-sm border rounded-md bg-white focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                        !draft.priority ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300'
                      }`}
                    >
                      <option value="">请选择优先级...</option>
                      <option value="P0">P0 紧急</option>
                      <option value="P1">P1 高优</option>
                      <option value="P2">P2 常规</option>
                      <option value="P3">P3 低优</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-1.5">执行方式（成员或智能体）</label>
                    <select
                      value={`${draft.assigneeType}:${draft.assigneeId}`}
                      disabled={Boolean(currentDraftConvertedId)}
                      onChange={(e) => {
                        const [t, id] = e.target.value.split(':');
                        updateCurrentDraft({ ...draft, assigneeType: t as 'human' | 'agent', assigneeId: id });
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
                    >
                      <optgroup label="企业成员">
                        {users.map((u) => (
                          <option key={u.id} value={`human:${u.id}`}>
                            {u.name}（{u.title}）
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="自动执行助手">
                        {agents.map((a) => (
                          <option key={a.id} value={`agent:${a.id}`}>
                            {a.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1.5">6. 交付与验收标准 *</label>
                  <textarea
                    rows={3}
                    value={draft.acceptanceCriteria}
                    disabled={Boolean(currentDraftConvertedId)}
                    onChange={(e) => updateCurrentDraft({ ...draft, acceptanceCriteria: e.target.value })}
                    placeholder="请明确可核验的交付物、签章回执或测试指标"
                    className={`w-full px-3 py-2 text-sm border rounded-md focus:border-blue-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-500 ${
                      !draft.acceptanceCriteria.trim() ? 'border-amber-300 bg-amber-50/30' : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>
              </div>
            </div>

            {/* Sticky Drawer Footer */}
            <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/90 shrink-0 flex flex-wrap items-center justify-between gap-2">
              {!currentDraftConvertedId ? (
                <label className="inline-flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedDraftKeys[currentDraftKey])}
                    onChange={(e) =>
                      setSelectedDraftKeys((prev) => ({
                        ...prev,
                        [currentDraftKey]: e.target.checked,
                      }))
                    }
                    className="rounded border-slate-300"
                  />
                  <span>纳入批量下发清单</span>
                </label>
              ) : (
                <span className="text-[13px] text-emerald-700 font-medium">已完成任务转化</span>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                >
                  完成并返回清单
                </button>
                {!currentDraftConvertedId && !canConvert && (
                  <button
                    type="button"
                    disabled={!draft.title.trim()}
                    onClick={() => void handleStagePendingConvert()}
                    className="px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md transition-colors"
                  >
                    暂存为待确认
                  </button>
                )}
                {!currentDraftConvertedId && (
                  <button
                    type="button"
                    disabled={!canConvert}
                    onClick={() => void handleConfirmConvert()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>下发此条正式任务</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </NativeDialog>

      {/* Unified Intake Modal: Upload Minutes/Audio or Manual Entry */}
      <NativeDialog
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel="上传会议纪要与手动录入"
        className="max-w-xl"
      >
        <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIntakeTab('minutes')}
                className={`px-3 py-1.5 text-[13px] rounded-md font-medium transition-colors whitespace-nowrap ${
                  intakeTab === 'minutes' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                上传纪要 / 录音
              </button>
              <button
                type="button"
                onClick={() => {
                  setIntakeTab('tencent_pull');
                  setTmPullResult(null);
                }}
                className={`px-3 py-1.5 text-[13px] rounded-md font-medium transition-colors whitespace-nowrap ${
                  intakeTab === 'tencent_pull'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                按腾讯会议号拉取
              </button>
              <button
                type="button"
                onClick={() => setIntakeTab('manual')}
                className={`px-3 py-1.5 text-[13px] rounded-md font-medium transition-colors whitespace-nowrap ${
                  intakeTab === 'manual' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                手动录入事项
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

          <div className="p-5 space-y-3.5 max-h-[82dvh] overflow-y-auto">
            {intakeTab === 'tencent_pull' && (
              <div className="space-y-4">
                <div
                  className={`p-3.5 rounded-md border text-[13px] flex flex-wrap items-center justify-between gap-2 ${
                    tmConfigInfo?.envStatus.restApiReady
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="min-w-0">
                    {tmConfigInfo?.envStatus.restApiReady
                      ? `腾讯会议官方 API 已就绪（网关：${tmConfigInfo.effective.apiBaseUrl}）`
                      : `尚未配齐腾讯会议服务端密钥（缺少：${(tmConfigInfo?.envStatus.missingForRestPull || ['TENCENT_MEETING_SECRET_ID', 'TENCENT_MEETING_SECRET_KEY']).join('、')}）`}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setManualOpen(false);
                      navigate('admincenter');
                    }}
                    className="text-[12px] font-medium text-blue-700 hover:text-blue-800 underline whitespace-nowrap shrink-0"
                  >
                    去配置中心设置
                  </button>
                </div>

                <div className="space-y-3">
                  <label className="block space-y-1">
                    <span className="text-[13px] font-medium text-slate-800">腾讯会议号（9 位数字）*</span>
                    <input
                      type="text"
                      value={tmMeetingCode}
                      onChange={(e) => setTmMeetingCode(e.target.value)}
                      placeholder="例如：123-456-789 或 123456789"
                      className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-[13px] font-medium text-slate-800">
                        查询操作人 ID（留空用默认）
                      </span>
                      <input
                        type="text"
                        value={tmOperatorId}
                        onChange={(e) => setTmOperatorId(e.target.value)}
                        placeholder={tmConfigInfo?.effective.defaultOperatorId || '企业用户 userid'}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[13px] font-medium text-slate-800">回溯查询范围</span>
                      <select
                        value={tmDaysBack}
                        onChange={(e) => setTmDaysBack(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                      >
                        <option value={7}>最近 7 天</option>
                        <option value={14}>最近 14 天</option>
                        <option value={31}>最近 31 天</option>
                      </select>
                    </label>
                  </div>

                  <label className="flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoAnalyzeMinutes}
                      onChange={(e) => setAutoAnalyzeMinutes(e.target.checked)}
                      className="h-4 w-4 accent-blue-700"
                    />
                    <span>拉取云端逐字稿后自动调用 AI 拆解任务并校验七要素</span>
                  </label>
                </div>

                {tmPullResult && !tmPullResult.ok && (
                  <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 text-[13px] text-amber-950 space-y-1.5">
                    <div className="font-medium">{tmPullResult.message}</div>
                    {tmPullResult.missingItems && tmPullResult.missingItems.length > 0 && (
                      <ul className="list-disc pl-5 text-[12px] space-y-0.5">
                        {tmPullResult.missingItems.map((m, idx) => (
                          <li key={idx}>{m}</li>
                        ))}
                      </ul>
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
                    disabled={tmPulling || !tmMeetingCode.trim()}
                    onClick={() => void handlePullTencentMeeting()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    <span>{tmPulling ? '正在拉取云端纪要...' : '立即拉取云端纪要'}</span>
                  </button>
                </div>
              </div>
            )}

            {intakeTab !== 'tencent_pull' && (
            <>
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
                    <option value="会议纪要">线下会议纪要文档（Word / PDF / 文本）</option>
                    <option value="本地录音">本地会议录音文件（MP3 / WAV / M4A）</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">
                    选择文档或录音文件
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
                  <span>支持上传会议录音，自动区分发言人并转写为会议文字</span>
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
                  className="px-2.5 py-1 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md whitespace-nowrap"
                >
                  {audioTranscribing ? '正在转写录音...' : '体验示例录音转写'}
                </button>
              </div>
            )}

            {intakeTab === 'minutes' && (busyAction === 'parse-document' || audioTranscribing) && (
              <div className="bg-blue-50/70 rounded-md px-3.5 py-2.5 text-[13px] text-blue-900">
                {audioTranscribing
                  ? '正在识别会议发言人并将语音转写为文字，请稍候...'
                  : '正在解析文档正文，请稍候...'}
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

            {/* Audio Player & Speaker Timeline Preview */}
            {intakeTab === 'minutes' && audioSegments.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
                <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Volume2 className="w-4 h-4 text-blue-700" />
                      <span>录音转写时间轴（4 位发言人）</span>
                    </span>
                    <span className="text-[13px] text-slate-500 tabular-nums">时长 02:48</span>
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
                          className="h-full bg-blue-600 transition-[width] duration-300"
                          style={{ width: `${audioProgressPct}%` }}
                        />
                      </div>
                      <span className="text-[13px] tabular-nums text-slate-600 shrink-0">
                        {audioSegments[activeAudioSegmentIdx]?.time || '00:08'} / 02:48
                      </span>
                    </div>
                  )}
                </div>

                <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto text-[13px]">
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
                      <span className="tabular-nums text-blue-700 font-semibold shrink-0 mt-0.5">
                        {seg.time}
                      </span>
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900">{seg.speaker}</span>
                        <span className="text-slate-500 ml-1">（{seg.role}）：</span>
                        <span className="text-slate-700">{seg.text}</span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={intakeTab === 'manual' ? 'grid grid-cols-1 sm:grid-cols-3 gap-3' : ''}>
              <div className={intakeTab === 'manual' ? 'sm:col-span-2' : ''}>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">主题标题 *</label>
                <input
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="例如：Q4 华东交付周会纪要"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              {intakeTab === 'manual' && (
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">紧急程度</label>
                  <select
                    value={manualPriority}
                    onChange={(e) => setManualPriority(e.target.value as Priority)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value="P0">P0 紧急</option>
                    <option value="P1">P1 高优</option>
                    <option value="P2">P2 常规</option>
                    <option value="P3">P3 低优</option>
                  </select>
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[13px] font-medium text-slate-700">
                  {intakeTab === 'minutes' ? '会议纪要 / 转写正文 *' : '事项详情说明 *'}
                </label>
                {intakeTab === 'minutes' && (
                  <button
                    type="button"
                    onClick={() => {
                      const hasSolarPack = projects.some((p) => p.id === 'PRJ-PACK-01' || p.name.includes('光伏'));
                      if (hasSolarPack) {
                        setManualTitle('工商业光伏在建项目周度调度会纪要（4 项决议）');
                        setManualContent(
                          `会议时间：${getTodayStr()}\n参会人：沈明哲、林致远、何思敏、陈墨\n会议决议与待办：\n1. 林致远负责在 ${addDaysStr(4)} 前完成宁夏 100MW 集中式电站 AGC/AVC 涉网试验备案资料补齐与电网调度联调，开始时间 ${getTodayStr()}，交付标准为取得宁夏电网调度备案回执并具备全容量并网条件，关联项目 PRJ-PACK-01，优先级 P0。\n2. 何思敏负责在 ${addDaysStr(5)} 前完成 6 家 EPC 承包商 ¥186.4 万结算价差平账复核并提交融资提款终审单，开始时间 ${getTodayStr()}，交付标准为六方签章平账确认函与财务终审通过，关联项目 PRJ-PACK-02，优先级 P1。\n3. 陈墨负责梳理宁波石化 BIPV 屋顶首批 48 台组串逆变器 35kV 开关柜调试清单并跟进 C 区防水压条验收（截止日期与交付标准待现场监理确认）。\n4. 华东工商业屋顶集群秋季逆变器清洗与 PR 能效复核排期需尽快明确责任人与具体排期后下发。`
                        );
                      } else {
                        setManualTitle('Q4 供应链对账专项评审会纪要');
                        setManualContent(
                          `会议时间：${getTodayStr()}\n参会人：林致远、赵凯、宋雪、孙悦\n决议事项：\n1. 赵凯负责在 ${addDaysStr(3)} 前完成用友 ERP 导出网关超时限流改造，开始时间 ${getTodayStr()}，交付标准为 50 并发压测零 504 错误，关联项目 PRJ-101，优先级 P0。\n2. 宋雪负责梳理华东区 12 家大客户 11 月尾差清单（截止日期与交付标准待财务经理复核确认）。\n3. 孙悦在 ${addDaysStr(5)} 前完成等保三级多租户隔离回归用例验收，开始时间 ${getTodayStr()}，交付标准为输出回归测试通过报告并归档证据，优先级 P1。`
                        );
                      }
                    }}
                    className="text-[13px] text-blue-700 font-medium hover:underline"
                  >
                    填充示例纪要（一键体验多任务拆解）
                  </button>
                )}
              </div>
              <textarea
                rows={6}
                value={manualContent}
                onChange={(e) => setManualContent(e.target.value)}
                placeholder={
                  intakeTab === 'minutes'
                    ? '粘贴会议纪要全文、上传文档或会议录音，系统将自动提取多条行动项并核验七要素...'
                    : '输入需要跟进的工作事项、背景说明、期望完成时间与交付要求...'
                }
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
                  <span>提交后自动智能拆解多条待办事项</span>
                </label>
                {!llmStatus?.configured && (
                  <div className="text-[13px] text-amber-700 pl-5">
                    当前未配置大模型服务，已默认取消勾选；提交后可使用右侧「快速按条拆分」整理待办清单。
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
                    ? '智能拆解中...'
                    : audioTranscribing
                      ? '录音转写中...'
                      : busyAction === 'parse-document'
                        ? '文档解析中...'
                        : '提交入库'}
                </button>
              </div>
            </>
            )}
          </div>
        </div>
      </NativeDialog>
    </div>
  );
}
