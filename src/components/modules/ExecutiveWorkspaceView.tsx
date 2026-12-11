import {
  AlignJustify,
  ArrowRight,
  BarChart3,
  BellRing,
  Bot,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileUp,
  List,
  Search,
  Send,
  Sun,
  Wand2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ApprovalTargetKind,
  PersonalApprovalBatchDecideResult,
  PersonalApprovalPreReviewItem,
  PersonalApprovalPreReviewResponse,
  Priority,
  Signal,
  WorkItem,
} from '../../types/domain';
import { getTodayStr, isOverdue } from '../../utils/metrics';
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, inputCls, selectCls } from '../shared/ui';
import { DistillApprovalRuleDialog, DistillSeedItem } from './PersonalApprovalAgentPanel';

type ActionCategory = 'all' | 'approval' | 'alert' | 'decision';
type SortMode = 'urgency' | 'due_date' | 'project';
type ListDensity = 'comfortable' | 'compact';

interface ExecutiveActionItem {
  id: string;
  category: 'approval' | 'alert' | 'decision';
  badgeLabel: string;
  title: string;
  subtitle: string;
  sourceSystem: string;
  ownerName: string;
  projectName: string;
  dateLabel: string;
  sortDateKey: string;
  priority?: Priority;
  urgencyRank: number;
  workItem?: WorkItem;
  signal?: Signal;
  approvalMeta?: {
    kind: ApprovalTargetKind;
    canDirectDecide: boolean;
    detailText: string;
    onApprove?: (note: string) => Promise<void>;
    onReject?: (note: string) => Promise<void>;
    onOpenTarget: () => void;
  };
}

const DENSITY_STORAGE_KEY = 'haflow_exec_density_v1';
const ROUTINE_PREVIEW_LIMIT = 5;

function readInitialDensity(): ListDensity {
  try {
    return window.localStorage.getItem(DENSITY_STORAGE_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

function getGreeting(): string {
  const h = new Date().getHours();
  return h < 12 ? '早安' : h < 14 ? '中午好' : h < 19 ? '下午好' : '晚上好';
}

function progressBarClass(pct: number): string {
  return pct >= 100 ? 'bg-[#0D9478]' : 'bg-gradient-to-r from-[#21569E] to-[#123E82]';
}

export function ExecutiveWorkspaceView({
  serverDate,
  isSolarPvActive,
}: {
  serverDate?: string;
  isSolarPvActive: boolean;
}) {
  const {
    currentUserId,
    users,
    projects,
    workItems,
    signals,
    approvals,
    executions,
    workflowRuns,
    workflows,
    discoveries,
    evidence,
    permissions,
    navigate,
    showToast,
    refreshBootstrap,
    acceptWorkItem,
    approveExecutionStep,
    decideWorkflowApproval,
    addWorkItemComment,
    transferSignalToHuman,
    ignoreSignal,
  } = useAppStore(
    useShallow((s) => ({
      currentUserId: s.currentUserId,
      users: s.users,
      projects: s.projects,
      workItems: s.workItems,
      signals: s.signals,
      approvals: s.approvals,
      executions: s.executions,
      workflowRuns: s.workflowRuns,
      workflows: s.workflows,
      discoveries: s.discoveries,
      evidence: s.evidence,
      permissions: s.permissions,
      navigate: s.navigate,
      showToast: s.showToast,
      refreshBootstrap: s.refreshBootstrap,
      acceptWorkItem: s.acceptWorkItem,
      approveExecutionStep: s.approveExecutionStep,
      decideWorkflowApproval: s.decideWorkflowApproval,
      addWorkItemComment: s.addWorkItemComment,
      transferSignalToHuman: s.transferSignalToHuman,
      ignoreSignal: s.ignoreSignal,
    }))
  );

  const [categoryFilter, setCategoryFilter] = useState<ActionCategory>('all');
  const [sourceFilter, setSourceFilter] = useState('全部');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('urgency');
  const [density, setDensity] = useState<ListDensity>(() => readInitialDensity());
  const [priorityGroupOpen, setPriorityGroupOpen] = useState(true);
  const [routineGroupOpen, setRoutineGroupOpen] = useState(true);
  const [showAllRoutine, setShowAllRoutine] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [batchBusy, setBatchBusy] = useState<string | null>(null);
  const [aiBatchConfirmOpen, setAiBatchConfirmOpen] = useState(false);
  const [aiBatchNote, setAiBatchNote] = useState('');

  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [noteInput, setNoteInput] = useState('');
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [transferReviewerId, setTransferReviewerId] = useState('');
  const [preReviewMap, setPreReviewMap] = useState<Record<string, PersonalApprovalPreReviewItem>>({});
  const [drawerDistillSeed, setDrawerDistillSeed] = useState<DistillSeedItem | null>(null);
  const [hoverPreview, setHoverPreview] = useState<{
    item: ExecutiveActionItem;
    top: number;
    left: number;
    placement: 'bottom' | 'top';
  } | null>(null);
  const hoverOpenTimerRef = useRef<number | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const hideHoverPreviewImmediate = useCallback(() => {
    clearHoverTimers();
    setHoverPreview(null);
  }, [clearHoverTimers]);

  const scheduleOpenHoverPreview = useCallback(
    (item: ExecutiveActionItem, targetEl: HTMLElement) => {
      clearHoverTimers();
      const rect = targetEl.getBoundingClientRect();
      hoverOpenTimerRef.current = window.setTimeout(() => {
        const popoverWidth = Math.min(520, window.innerWidth - 24);
        const spaceBelow = window.innerHeight - rect.bottom;
        const placement: 'bottom' | 'top' = spaceBelow < 220 && rect.top > 240 ? 'top' : 'bottom';
        const left = Math.max(12, Math.min(rect.left, window.innerWidth - popoverWidth - 12));
        const top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;
        setHoverPreview({ item, top, left, placement });
      }, 150);
    },
    [clearHoverTimers]
  );

  const scheduleCloseHoverPreview = useCallback(() => {
    clearHoverTimers();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoverPreview(null);
    }, 120);
  }, [clearHoverTimers]);

  useEffect(() => {
    if (!hoverPreview) return;
    const onScroll = () => setHoverPreview(null);
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [hoverPreview]);

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers]);

  const syncPreReviewMap = useCallback((resp: PersonalApprovalPreReviewResponse) => {
    const next: Record<string, PersonalApprovalPreReviewItem> = {};
    for (const it of resp.items || []) next[it.targetKey] = it;
    setPreReviewMap(next);
  }, []);

  const reloadPreReview = useCallback(async () => {
    try {
      const resp = await apiRequest<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
        method: 'POST',
        body: { useAi: false, persistHits: false },
      });
      syncPreReviewMap(resp);
    } catch {
      // Ignore transient pre-review fetch errors on initial load
    }
  }, [syncPreReviewMap]);

  useEffect(() => {
    void reloadPreReview();
  }, [reloadPreReview, workItems.length, executions.length, workflowRuns.length]);

  const changeDensity = (next: ListDensity) => {
    setDensity(next);
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const today = serverDate || getTodayStr();
  const currentUser = users.find((u) => u.id === currentUserId) || users[0];
  const userNameById = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users]);
  const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const workItemById = useMemo(() => new Map(workItems.map((w) => [w.id, w])), [workItems]);

  const canApproveWork = permissions.includes('workitem:accept');
  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');
  const canManageWorkflow = permissions.includes('connector:manage') || canApproveHighRisk;

  const allActionItems = useMemo<ExecutiveActionItem[]>(() => {
    const list: ExecutiveActionItem[] = [];
    const seen = new Set<string>();

    for (const wi of workItems) {
      if (wi.status !== '待验收') continue;
      const key = `work_acceptance:${wi.id}`;
      seen.add(key);
      list.push({
        id: `approval:${key}`,
        category: 'approval',
        badgeLabel: '成果验收',
        title: wi.title,
        subtitle: wi.acceptanceCriteria || '已提交交付成果，待最终验收确认',
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: (wi.ownerId && userNameById.get(wi.ownerId)) || '未指定',
        projectName: (wi.projectId && projectNameById.get(wi.projectId)) || '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '待验收',
        sortDateKey: wi.dueDate || '9999-12-31',
        priority: wi.priority,
        urgencyRank: wi.priority === 'P0' ? 6 : 10,
        workItem: wi,
        approvalMeta: {
          kind: 'work_acceptance',
          canDirectDecide: canApproveWork,
          detailText: wi.acceptanceCriteria || '核验交付材料是否满足目标与验收标准。',
          onApprove: (n) => acceptWorkItem(wi.id, true, n || '经领导工作台核验通过'),
          onReject: (n) => acceptWorkItem(wi.id, false, n || '退回责任人补充完善后重提'),
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('workitems', { workItemId: wi.id });
          },
        },
      });
    }

    for (const ex of executions) {
      const parentWi = workItemById.get(ex.workItemId);
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        const key = `agent_step:${ex.id}:${st.id}`;
        seen.add(key);
        list.push({
          id: `approval:${key}`,
          category: 'approval',
          badgeLabel: '放行审批',
          title: parentWi ? `${parentWi.title} — ${st.title}` : st.title,
          subtitle: '涉及关键外部系统写操作，需确认放行',
          sourceSystem: parentWi?.sourceSystem || '自动流程',
          ownerName: (parentWi?.ownerId && userNameById.get(parentWi.ownerId)) || '系统协作',
          projectName: (parentWi?.projectId && projectNameById.get(parentWi.projectId)) || '',
          dateLabel: st.timestamp ? st.timestamp.slice(5, 16) : '待审批',
          sortDateKey: parentWi?.dueDate || (st.timestamp ? st.timestamp.slice(0, 10) : '9999-12-31'),
          priority: parentWi?.priority,
          urgencyRank: 8,
          workItem: parentWi,
          approvalMeta: {
            kind: 'agent_step',
            canDirectDecide: canApproveHighRisk,
            detailText: st.logDetail || '外部系统写入放行节点。',
            onApprove: (n) => approveExecutionStep(ex.id, st.id, true, n || '批准放行'),
            onReject: (n) => approveExecutionStep(ex.id, st.id, false, n || '暂缓驳回'),
            onOpenTarget: () => {
              setActiveItemId(null);
              navigate('agents', { executionId: ex.id });
            },
          },
        });
      }
    }

    for (const run of workflowRuns) {
      if (run.status !== '等待审批') continue;
      const key = `workflow_approval:${run.id}`;
      seen.add(key);
      const wf = workflows.find((w) => w.id === run.workflowId);
      list.push({
        id: `approval:${key}`,
        category: 'approval',
        badgeLabel: '流程审批',
        title: wf?.name || run.workflowName || '跨系统审批流程',
        subtitle: '流程抵达审批节点，批准后自动流转',
        sourceSystem: '跨系统流程',
        ownerName: '流程触发',
        projectName: '',
        dateLabel: run.startedAt ? run.startedAt.slice(5, 16) : '待审批',
        sortDateKey: run.startedAt ? run.startedAt.slice(0, 10) : '9999-12-31',
        urgencyRank: 12,
        approvalMeta: {
          kind: 'workflow_approval',
          canDirectDecide: canManageWorkflow,
          detailText: '跨系统流程等待人工放行。',
          onApprove: async (n) => {
            await decideWorkflowApproval(run.id, true, n || '批准恢复流程');
          },
          onReject: async (n) => {
            await decideWorkflowApproval(run.id, false, n || '驳回终止流程');
          },
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('integrations');
          },
        },
      });
    }

    for (const d of discoveries) {
      if (d.status !== '待评估') continue;
      const key = `discovery:${d.id}`;
      seen.add(key);
      list.push({
        id: `approval:${key}`,
        category: 'approval',
        badgeLabel: '立项评估',
        title: d.title,
        subtitle: d.problemSummary,
        sourceSystem: '智能洞察',
        ownerName: '待定负责人',
        projectName: '',
        dateLabel: d.createdAt ? d.createdAt.slice(5, 16) : '待评估',
        sortDateKey: d.createdAt ? d.createdAt.slice(0, 10) : '9999-12-31',
        urgencyRank: 14,
        approvalMeta: {
          kind: 'discovery',
          canDirectDecide: false,
          detailText: d.problemSummary,
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('discovery', { discoveryId: d.id });
          },
        },
      });
    }

    for (const ap of approvals) {
      if (ap.status !== '待审批' || seen.has(`${ap.targetType}:${ap.targetId}`)) continue;
      list.push({
        id: `approval:${ap.id}`,
        category: 'approval',
        badgeLabel: '管理审批',
        title: ap.title,
        subtitle: '等待管理层核验确认',
        sourceSystem: '审批中心',
        ownerName: '待审批',
        projectName: '',
        dateLabel: ap.createdAt ? ap.createdAt.slice(5, 16) : '待审批',
        sortDateKey: ap.createdAt ? ap.createdAt.slice(0, 10) : '9999-12-31',
        urgencyRank: 15,
        approvalMeta: {
          kind: 'standalone',
          canDirectDecide: false,
          detailText: '前往业务详情页核验完整材料。',
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('workitems', { workItemId: ap.targetId });
          },
        },
      });
    }

    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消' || wi.status === '待验收') continue;
      const blocked = wi.status === '阻塞';
      const overdue = Boolean(wi.dueDate) && isOverdue(wi, today);
      if (!blocked && !overdue) continue;
      list.push({
        id: `alert:${wi.id}`,
        category: 'alert',
        badgeLabel: blocked ? '阻塞卡点' : '已超期',
        title: wi.title,
        subtitle: wi.objective || '进度异常，需重点督办',
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: (wi.ownerId && userNameById.get(wi.ownerId)) || '待指定',
        projectName: (wi.projectId && projectNameById.get(wi.projectId)) || '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '未设截止日',
        sortDateKey: wi.dueDate || '9999-12-31',
        priority: wi.priority,
        urgencyRank: blocked ? 18 : 24,
        workItem: wi,
      });
    }

    for (const sig of signals) {
      if (sig.status !== '待 AI 处理' && sig.status !== '待人工确认') continue;
      list.push({
        id: `decision:sig:${sig.id}`,
        category: 'decision',
        badgeLabel: '待拍板来源',
        title: sig.title,
        subtitle: sig.aiReasoning || sig.summary,
        sourceSystem: sig.sourceSystem,
        ownerName: (sig.assignedReviewerId && userNameById.get(sig.assignedReviewerId)) || '待分派',
        projectName: (sig.suggestedTargetProjectId && projectNameById.get(sig.suggestedTargetProjectId)) || '',
        dateLabel: sig.receivedAt ? sig.receivedAt.slice(5, 16) : '',
        sortDateKey: sig.receivedAt ? sig.receivedAt.slice(0, 10) : '9999-12-31',
        urgencyRank: 30,
        signal: sig,
      });
    }

    return list.toSorted((a, b) => a.urgencyRank - b.urgencyRank);
  }, [
    workItems, executions, workflowRuns, workflows, discoveries, approvals, signals,
    today, userNameById, projectNameById, workItemById,
    canApproveWork, canApproveHighRisk, canManageWorkflow,
    acceptWorkItem, approveExecutionStep, decideWorkflowApproval, navigate,
  ]);

  const isMustHandleItem = useCallback(
    (item: ExecutiveActionItem): boolean => {
      if (item.priority === 'P0') return true;
      if (item.category === 'alert') return true;
      if (item.id.startsWith('approval:')) {
        const pre = preReviewMap[item.id.slice(9)];
        if (pre?.decision === 'must_review' || pre?.decision === 'suggest_reject') return true;
        if (pre?.decision === 'suggest_approve') return false;
      }
      return item.urgencyRank <= 10;
    },
    [preReviewMap]
  );

  const approvalCount = allActionItems.filter((i) => i.category === 'approval').length;
  const alertCount = allActionItems.filter((i) => i.category === 'alert').length;
  const decisionCount = allActionItems.filter((i) => i.category === 'decision').length;
  const totalMustHandleCount = useMemo(
    () => allActionItems.filter(isMustHandleItem).length,
    [allActionItems, isMustHandleItem]
  );

  const validItems = workItems.filter((w) => w.status !== '已取消');
  const doneCount = validItems.filter((w) => w.status === '已完成').length;
  const completionPct = validItems.length > 0 ? Math.round((doneCount / validItems.length) * 100) : 0;

  const uniqueSources = useMemo(
    () => Array.from(new Set(allActionItems.map((i) => i.sourceSystem))).filter(Boolean),
    [allActionItems]
  );

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = allActionItems.filter((i) => {
      if (categoryFilter !== 'all' && i.category !== categoryFilter) return false;
      if (sourceFilter !== '全部' && i.sourceSystem !== sourceFilter) return false;
      if (q) {
        const hay = `${i.title} ${i.subtitle} ${i.ownerName} ${i.projectName} ${i.sourceSystem} ${i.badgeLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortMode === 'due_date') {
      return filtered.toSorted((a, b) => a.sortDateKey.localeCompare(b.sortDateKey) || a.urgencyRank - b.urgencyRank);
    }
    if (sortMode === 'project') {
      return filtered.toSorted((a, b) => (a.projectName || 'zzzz').localeCompare(b.projectName || 'zzzz', 'zh-CN') || a.urgencyRank - b.urgencyRank);
    }
    return filtered;
  }, [allActionItems, categoryFilter, sourceFilter, searchQuery, sortMode]);

  const { priorityItems, routineItems } = useMemo(() => {
    const priority: ExecutiveActionItem[] = [];
    const routine: ExecutiveActionItem[] = [];
    for (const item of visibleItems) {
      if (isMustHandleItem(item)) priority.push(item);
      else routine.push(item);
    }
    return { priorityItems: priority, routineItems: routine };
  }, [visibleItems, isMustHandleItem]);

  const orderedVisibleItems = useMemo(
    () => [...priorityItems, ...routineItems],
    [priorityItems, routineItems]
  );

  const routineLimit = priorityItems.length === 0 ? 8 : ROUTINE_PREVIEW_LIMIT;
  const displayedRoutineItems = showAllRoutine ? routineItems : routineItems.slice(0, routineLimit);
  const hiddenRoutineCount = Math.max(0, routineItems.length - displayedRoutineItems.length);

  const renderedItems = useMemo(() => {
    const out: ExecutiveActionItem[] = [];
    if (priorityGroupOpen) out.push(...priorityItems);
    if (routineGroupOpen) out.push(...displayedRoutineItems);
    return out;
  }, [priorityGroupOpen, routineGroupOpen, priorityItems, displayedRoutineItems]);

  const activeItemIndex = activeItemId ? orderedVisibleItems.findIndex((i) => i.id === activeItemId) : -1;
  const activeItem = activeItemIndex >= 0 ? orderedVisibleItems[activeItemIndex] : null;

  useEffect(() => {
    if (!activeItem) return;
    setTransferReviewerId(
      activeItem.signal?.assignedReviewerId || users.find((u) => u.id !== currentUserId)?.id || users[0]?.id || ''
    );
  }, [activeItem, users, currentUserId]);

  const selectedVisibleItems = useMemo(
    () => visibleItems.filter((i) => selectedIds[i.id]),
    [visibleItems, selectedIds]
  );
  const allRenderedSelected =
    renderedItems.length > 0 && renderedItems.every((i) => Boolean(selectedIds[i.id]));

  const toggleSelectItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });
  };

  const toggleSelectAllRendered = () => {
    if (allRenderedSelected) {
      setSelectedIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const it of renderedItems) next[it.id] = true;
    setSelectedIds(next);
  };

  const selectedDirectApprovals = useMemo(
    () => selectedVisibleItems.filter((i) => i.category === 'approval' && i.approvalMeta?.canDirectDecide && i.approvalMeta?.onApprove),
    [selectedVisibleItems]
  );
  const selectedAlerts = useMemo(
    () => selectedVisibleItems.filter((i) => i.category === 'alert' && i.workItem),
    [selectedVisibleItems]
  );
  const selectedSignals = useMemo(
    () => selectedVisibleItems.filter((i) => i.category === 'decision' && i.signal),
    [selectedVisibleItems]
  );

  const preReviewSummary = useMemo(() => {
    const vals = Object.values(preReviewMap);
    const directApproveTargets = vals.filter((v) => v.decision === 'suggest_approve' && v.canDirectDecide);
    return {
      total: vals.length,
      approve: vals.filter((v) => v.decision === 'suggest_approve').length,
      reject: vals.filter((v) => v.decision === 'suggest_reject').length,
      review: vals.filter((v) => v.decision === 'must_review').length,
      directApproveTargets,
    };
  }, [preReviewMap]);

  const projectSummaries = useMemo(
    () =>
      projects.map((p) => {
        const pTasks = workItems.filter((w) => w.projectId === p.id && w.status !== '已取消');
        const pDone = pTasks.filter((w) => w.status === '已完成').length;
        const pBlocked = pTasks.filter(
          (w) => w.status === '阻塞' || (Boolean(w.dueDate) && isOverdue(w, today) && w.status !== '已完成')
        ).length;
        const pct = pTasks.length ? Math.round((pDone / pTasks.length) * 100) : 0;
        return { project: p, total: pTasks.length, done: pDone, blocked: pBlocked, pct };
      }),
    [projects, workItems, today]
  );

  const openDrawer = (item: ExecutiveActionItem) => {
    setActiveItemId(item.id);
    setNoteInput('');
  };

  const stepDrawer = (delta: -1 | 1) => {
    if (activeItemIndex < 0 || orderedVisibleItems.length <= 1) return;
    const nextIndex = activeItemIndex + delta;
    if (nextIndex < 0 || nextIndex >= orderedVisibleItems.length) return;
    setActiveItemId(orderedVisibleItems[nextIndex].id);
    setNoteInput('');
  };

  const runItemAction = async (key: string, fn: () => Promise<void>, opts?: { allowAdvance?: boolean }) => {
    const isFromDrawer = activeItemId === key;
    const allowAdvance = opts?.allowAdvance ?? isFromDrawer;
    let nextCandidateId: string | null = null;
    if (isFromDrawer && allowAdvance && autoAdvance) {
      const idx = orderedVisibleItems.findIndex((i) => i.id === key);
      if (idx >= 0) {
        nextCandidateId = orderedVisibleItems[idx + 1]?.id || orderedVisibleItems[idx - 1]?.id || null;
      }
    }

    setActingKey(key);
    try {
      await fn();
      setSelectedIds((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setNoteInput('');
      if (isFromDrawer) {
        if (allowAdvance && autoAdvance && nextCandidateId) {
          setActiveItemId(nextCandidateId);
        } else {
          setActiveItemId(null);
          if (allowAdvance && autoAdvance && !nextCandidateId) {
            showToast('当前列表已全部处理完成', 'success');
          }
        }
      }
    } finally {
      setActingKey(null);
    }
  };

  const handleAiBatchApprove = async () => {
    const targets = preReviewSummary.directApproveTargets;
    if (!targets.length) return;
    setBatchBusy('ai_approve');
    try {
      const res = await apiRequest<PersonalApprovalBatchDecideResult>('/approval-agent/batch-decide', {
        method: 'POST',
        body: {
          action: 'approve',
          noteOverride: aiBatchNote.trim() || '经 AI 预审确认，领导工作台一键批量放行',
          items: targets.map((i) => ({
            targetKey: i.targetKey,
            targetKind: i.targetKind,
            targetId: i.targetId,
            note: i.suggestedNote,
          })),
        },
      });
      showToast(`已一键放行 ${res.succeededCount} 项建议通过审批`, 'success');
      setAiBatchConfirmOpen(false);
      setAiBatchNote('');
      setSelectedIds({});
      await refreshBootstrap();
      await reloadPreReview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量放行失败', 'warning');
    } finally {
      setBatchBusy(null);
    }
  };

  const handleBatchApproveSelected = async () => {
    if (!selectedDirectApprovals.length) return;
    setBatchBusy('sel_approve');
    let ok = 0;
    try {
      for (const item of selectedDirectApprovals) {
        try {
          await item.approvalMeta!.onApprove!('领导工作台批量批准');
          ok += 1;
        } catch {
          // Continue remaining items and report exact succeeded count
        }
      }
      showToast(`批量批准完成：成功 ${ok}/${selectedDirectApprovals.length} 项`, ok > 0 ? 'success' : 'warning');
      setSelectedIds({});
      await reloadPreReview();
    } finally {
      setBatchBusy(null);
    }
  };

  const handleBatchUrgeSelected = async () => {
    if (!selectedAlerts.length) return;
    setBatchBusy('sel_urge');
    let ok = 0;
    try {
      for (const item of selectedAlerts) {
        try {
          await addWorkItemComment(item.workItem!.id, '[领导批量督办批示] 请今日下班前同步卡点与预计闭环时间。');
          ok += 1;
        } catch {
          // Continue remaining alerts
        }
      }
      showToast(`已向 ${ok} 项异常任务下发督办批示`, ok > 0 ? 'success' : 'warning');
      setSelectedIds({});
    } finally {
      setBatchBusy(null);
    }
  };

  const handleBatchIgnoreSelected = async () => {
    if (!selectedSignals.length) return;
    setBatchBusy('sel_ignore');
    let ok = 0;
    try {
      for (const item of selectedSignals) {
        try {
          await ignoreSignal(item.signal!.id, '领导工作台批量忽略归档');
          ok += 1;
        } catch {
          // Continue remaining signals
        }
      }
      showToast(`已批量忽略归档 ${ok} 条消息来源`, ok > 0 ? 'success' : 'warning');
      setSelectedIds({});
    } finally {
      setBatchBusy(null);
    }
  };

  const renderPrimaryQuickAction = (item: ExecutiveActionItem, compact = false) => {
    const isBusy = actingKey === item.id || batchBusy !== null;
    if (item.category === 'approval' && item.approvalMeta?.canDirectDecide) {
      return (
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runItemAction(item.id, () => item.approvalMeta!.onApprove!(''), { allowAdvance: false })}
          className={compact ? `${btnSecondary} !px-2.5 !py-1 !text-[12px]` : btnPrimary}
        >
          <Check className="w-3.5 h-3.5" />
          {compact ? '批准' : '一键批准'}
        </button>
      );
    }
    if (item.category === 'alert' && item.workItem) {
      return (
        <button
          type="button"
          disabled={isBusy}
          onClick={() =>
            void runItemAction(
              item.id,
              async () => {
                await addWorkItemComment(item.workItem!.id, '[领导督办批示] 请今日下班前同步卡点与预计闭环时间。');
                showToast('已下发督办批示', 'success');
              },
              { allowAdvance: false }
            )
          }
          className={compact ? `${btnSecondary} !px-2.5 !py-1 !text-[12px]` : btnPrimary}
        >
          <BellRing className="w-3.5 h-3.5" />
          {compact ? '催办' : '立即督办'}
        </button>
      );
    }
    return null;
  };

  const renderActionRow = (item: ExecutiveActionItem, isLeadPriority: boolean) => {
    const isSelected = Boolean(selectedIds[item.id]);
    const tone =
      item.category === 'approval'
        ? 'text-[#21569E]'
        : item.category === 'alert'
          ? 'text-red-700'
          : 'text-amber-700';
    const pre = item.id.startsWith('approval:') ? preReviewMap[item.id.slice(9)] : undefined;
    const isCompact = density === 'compact';

    if (isCompact) {
      return (
        <div
          key={item.id}
          onClick={() => {
            hideHoverPreviewImmediate();
            openDrawer(item);
          }}
          className={`px-4 py-2 hover:bg-[#F4F7FB] transition-colors flex items-center justify-between gap-3 cursor-pointer ${
            isSelected ? 'bg-[#EEF4FB]/80' : isLeadPriority ? 'bg-[#F5F9FF]/60 border-l-[3px] border-l-[#21569E]' : ''
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <input
              type="checkbox"
              aria-label={`选择 ${item.title}`}
              checked={isSelected}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleSelectItem(item.id)}
              className="w-4 h-4 rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E] shrink-0 cursor-pointer"
            />
            <span className={`text-[12px] font-semibold whitespace-nowrap shrink-0 ${tone}`}>{item.badgeLabel}</span>
            <span
              className="text-[13px] font-medium text-[#0F2544] truncate"
              onMouseEnter={(e) => scheduleOpenHoverPreview(item, e.currentTarget)}
              onMouseLeave={scheduleCloseHoverPreview}
            >
              {item.title}
            </span>
            {item.priority && <PriorityBadge priority={item.priority} />}
            {pre && (
              <span
                className={`hidden md:inline text-[11.5px] font-medium whitespace-nowrap shrink-0 ${
                  pre.decision === 'suggest_approve'
                    ? 'text-[#0D9478]'
                    : pre.decision === 'suggest_reject'
                      ? 'text-red-700'
                      : 'text-[#21569E]'
                }`}
              >
                · {pre.decision === 'suggest_approve' ? 'AI建议通过' : pre.decision === 'suggest_reject' ? 'AI建议退回' : '必须亲审'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="hidden lg:inline text-[12px] text-[#697D9B] whitespace-nowrap tabular-nums">
              {item.ownerName}
              {item.dateLabel ? ` · ${item.dateLabel}` : ''}
            </span>
            <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
              {renderPrimaryQuickAction(item, true)}
              <button
                type="button"
                onClick={() => openDrawer(item)}
                aria-label="打开处置抽屉"
                className="p-1 text-[#697D9B] hover:text-[#0D306F] hover:bg-[#E8EFF8] rounded cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
        <div
          key={item.id}
          onClick={() => {
            hideHoverPreviewImmediate();
            openDrawer(item);
          }}
        className={`px-4 py-3 hover:bg-[#F4F7FB] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer ${
          isSelected ? 'bg-[#EEF4FB]/80' : isLeadPriority ? 'bg-[#F5F9FF]/70 border-l-[3px] border-l-[#21569E]' : ''
        }`}
      >
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <input
            type="checkbox"
            aria-label={`选择 ${item.title}`}
            checked={isSelected}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleSelectItem(item.id)}
            className="w-4 h-4 mt-1 rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E] shrink-0 cursor-pointer"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {isLeadPriority && (
                <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[#21569E] text-white whitespace-nowrap">
                  优先处理
                </span>
              )}
              <span className={`text-[13px] font-semibold whitespace-nowrap ${tone}`}>{item.badgeLabel}</span>
              <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
              <span
                className="text-sm font-semibold text-[#0F2544] truncate"
                onMouseEnter={(e) => scheduleOpenHoverPreview(item, e.currentTarget)}
                onMouseLeave={scheduleCloseHoverPreview}
              >
                {item.title}
              </span>
              {item.priority && <PriorityBadge priority={item.priority} />}
              {pre && (
                <span
                  className={`text-[12px] font-medium ${
                    pre.decision === 'suggest_approve'
                      ? 'text-[#0D9478]'
                      : pre.decision === 'suggest_reject'
                        ? 'text-red-700'
                        : 'text-[#21569E]'
                  }`}
                >
                  · AI：{pre.decision === 'suggest_approve' ? '建议通过' : pre.decision === 'suggest_reject' ? '建议退回' : '必须亲审'}
                </span>
              )}
            </div>
            <p
              className="text-[13px] text-[#465B78] line-clamp-1"
              onMouseEnter={(e) => scheduleOpenHoverPreview(item, e.currentTarget)}
              onMouseLeave={scheduleCloseHoverPreview}
            >
              {item.subtitle}
            </p>
            <div className="text-[12.5px] text-[#697D9B] tabular-nums">
              {item.ownerName}
              <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
              {item.sourceSystem}
              {item.projectName ? (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                  {item.projectName}
                </>
              ) : null}
              {item.dateLabel ? (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-[#B8D0EC]">·</span>
                  {item.dateLabel}
                </>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0" onClick={(e) => e.stopPropagation()}>
          {renderPrimaryQuickAction(item, !isLeadPriority)}
          <button type="button" onClick={() => openDrawer(item)} className={btnSecondary}>
            处置
            <ChevronRight className="w-3.5 h-3.5 text-[#697D9B]" />
          </button>
        </div>
      </div>
    );
  };

  const showApprovalPreReviewBar = categoryFilter === 'all' || categoryFilter === 'approval';
  const totalBlockedTasks = projectSummaries.reduce((sum, p) => sum + p.blocked, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[#0D306F]">
            {getGreeting()}，{currentUser?.name || '管理者'}
          </h1>
          <p className="text-[13px] text-[#465B78] tabular-nums">
            {today}
            <span aria-hidden="true" className="mx-2 text-[#B8D0EC]">·</span>
            今日必办 <strong className="text-[#21569E] font-semibold">{totalMustHandleCount}</strong> 项
            <span aria-hidden="true" className="mx-2 text-[#B8D0EC]">·</span>
            待处理共 <strong className="text-[#0D306F] font-semibold">{allActionItems.length}</strong> 项
            <span aria-hidden="true" className="mx-2 text-[#B8D0EC]">·</span>
            在管项目整体进度 <strong className="text-[#0D306F] font-semibold">{completionPct}%</strong>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => navigate('analytics')} className={btnSecondary}>
            <BarChart3 className="w-4 h-4" />
            经营复盘与报表
          </button>
          <button type="button" onClick={() => navigate('inbox')} className={btnPrimary}>
            <FileUp className="w-4 h-4" />
            上传会议纪要
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* 左栏：高管分诊待办与审批工作区 */}
        <div className="xl:col-span-8 min-w-0">
          <Card className="overflow-hidden">
            {/* 第一层工具栏：分类切换 + 视图密度 */}
            <div className="px-4 py-3 border-b border-[#DCE5F2] bg-[#F8FAFD] flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-[13px] overflow-x-auto max-w-full">
                {(
                  [
                    ['all', `全部待办 (${allActionItems.length})`],
                    ['approval', `待我审批 (${approvalCount})`],
                    ['alert', `红灯督办 (${alertCount})`],
                    ['decision', `消息待确认 (${decisionCount})`],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setCategoryFilter(id);
                      setSelectedIds({});
                    }}
                    className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                      categoryFilter === id
                        ? 'bg-[#21569E] text-white font-semibold'
                        : 'text-[#465B78] hover:text-[#0F2544] font-medium'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="inline-flex items-center bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg shrink-0" role="group" aria-label="列表显示密度">
                <button
                  type="button"
                  onClick={() => changeDensity('comfortable')}
                  title="舒适双行视图"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] transition-colors cursor-pointer ${
                    density === 'comfortable' ? 'bg-white text-[#0D306F] font-semibold shadow-xs' : 'text-[#697D9B] hover:text-[#0F2544]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">舒适</span>
                </button>
                <button
                  type="button"
                  onClick={() => changeDensity('compact')}
                  title="紧凑单行视图（适合大量待办）"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] transition-colors cursor-pointer ${
                    density === 'compact' ? 'bg-white text-[#0D306F] font-semibold shadow-xs' : 'text-[#697D9B] hover:text-[#0F2544]'
                  }`}
                >
                  <AlignJustify className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">紧凑</span>
                </button>
              </div>
            </div>

            {/* 第二层工具栏：全选 + 框内快搜 + 来源 + 排序 */}
            <div className="px-4 py-2 border-b border-[#E8EFF8] bg-white flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 text-[12.5px] text-[#465B78] select-none cursor-pointer pr-1">
                <input
                  type="checkbox"
                  checked={allRenderedSelected}
                  onChange={toggleSelectAllRendered}
                  disabled={renderedItems.length === 0}
                  className="w-4 h-4 rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E] cursor-pointer"
                />
                <span className="whitespace-nowrap">全选</span>
              </label>

              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-[#8EA3C0] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="按标题、负责人、项目快速筛选..."
                  aria-label="在待办列表中搜索"
                  className="w-full h-8 pl-8 pr-7 text-[12.5px] bg-[#F4F7FB] border border-[#DCE5F2] rounded-md text-[#0F2544] placeholder:text-[#8EA3C0] focus:bg-white focus:border-[#21569E] focus:outline-none transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="清空筛选词"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#697D9B] hover:text-[#0F2544] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                aria-label="来源渠道"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="h-8 px-2.5 text-[12.5px] bg-[#F4F7FB] border border-[#DCE5F2] rounded-md text-[#0F2544] focus:border-[#21569E] focus:outline-none cursor-pointer"
              >
                <option value="全部">全部来源</option>
                {uniqueSources.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                aria-label="排序方式"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                className="h-8 px-2.5 text-[12.5px] bg-[#F4F7FB] border border-[#DCE5F2] rounded-md text-[#0F2544] focus:border-[#21569E] focus:outline-none cursor-pointer"
              >
                <option value="urgency">按紧急度优先</option>
                <option value="due_date">按截止时间</option>
                <option value="project">按所属项目</option>
              </select>
            </div>

            {/* AI 审批预审与一键批量放行条 */}
            {showApprovalPreReviewBar && (
              <div className="px-4 py-2.5 border-b border-[#DCE5F2] bg-[#EEF4FB]/70 flex flex-wrap items-center justify-between gap-2.5 text-[13px]">
                <div className="flex flex-wrap items-center gap-2 tabular-nums">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#0D306F]">
                    <Bot className="w-4 h-4 text-[#21569E]" />
                    AI 审批预审
                  </span>
                  <span aria-hidden="true" className="text-[#B8D0EC]">|</span>
                  <button
                    type="button"
                    onClick={() => navigate('approvalagent', { approvalTab: 'triage', approvalBucket: 'suggest_approve' })}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 border border-[#CFE4DF] text-[#0D9478] hover:bg-[#E6F4F0] font-medium transition-colors cursor-pointer"
                    title="直接查看「建议通过」的待审批流程"
                  >
                    建议通过 <strong>{preReviewSummary.approve}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('approvalagent', { approvalTab: 'triage', approvalBucket: 'must_review' })}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 border border-[#C6D8F0] text-[#21569E] hover:bg-[#E5EFFB] font-medium transition-colors cursor-pointer"
                    title="直接查看「必须亲审」的待审批流程"
                  >
                    必须亲审 <strong>{preReviewSummary.review}</strong>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('approvalagent', { approvalTab: 'triage', approvalBucket: 'suggest_reject' })}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 border border-red-200 text-red-700 hover:bg-red-50 font-medium transition-colors cursor-pointer"
                    title="直接查看「建议退回」的待审批流程"
                  >
                    建议退回 <strong>{preReviewSummary.reject}</strong>
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  {preReviewSummary.directApproveTargets.length > 0 && (
                    <button
                      type="button"
                      disabled={batchBusy !== null}
                      onClick={() => setAiBatchConfirmOpen(true)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0D9478] hover:bg-[#0B7D65] text-white text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      一键放行建议通过 ({preReviewSummary.directApproveTargets.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('approvalagent', { approvalTab: 'rules' })}
                    className="text-[12.5px] font-medium text-[#21569E] hover:text-[#174A8D] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    管理审批规则
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* 多选浮动批量操作条 */}
            {selectedVisibleItems.length > 0 && (
              <div className="px-4 py-2.5 bg-[#0D306F] text-white flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <div className="flex items-center gap-3">
                  <span className="font-semibold tabular-nums">已选 {selectedVisibleItems.length} 项</span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds({})}
                    className="text-[12px] text-[#B8D0EC] hover:text-white underline cursor-pointer"
                  >
                    取消选择
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedDirectApprovals.length > 0 && (
                    <button
                      type="button"
                      disabled={batchBusy !== null}
                      onClick={() => void handleBatchApproveSelected()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#0D9478] hover:bg-[#0B7D65] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {batchBusy === 'sel_approve' ? '批准中...' : `批量批准 (${selectedDirectApprovals.length})`}
                    </button>
                  )}
                  {selectedAlerts.length > 0 && (
                    <button
                      type="button"
                      disabled={batchBusy !== null}
                      onClick={() => void handleBatchUrgeSelected()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#21569E] hover:bg-[#174A8D] border border-[#5589CB] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <BellRing className="w-3.5 h-3.5" />
                      {batchBusy === 'sel_urge' ? '催办中...' : `批量督办 (${selectedAlerts.length})`}
                    </button>
                  )}
                  {selectedSignals.length > 0 && (
                    <button
                      type="button"
                      disabled={batchBusy !== null}
                      onClick={() => void handleBatchIgnoreSelected()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {batchBusy === 'sel_ignore' ? '处理中...' : `批量忽略 (${selectedSignals.length})`}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 分级待办列表主体 */}
            {visibleItems.length === 0 ? (
              <div className="p-8">
                <EmptyBox
                  title={searchQuery.trim() ? '未找到匹配的待办事项' : '当前分组已全部清零'}
                  desc={searchQuery.trim() ? '试试调整搜索关键词或清空来源筛选。' : '暂无待审批、红灯督办或消息待确认事项，团队运行平稳。'}
                />
              </div>
            ) : (
              <div>
                {/* 分组 1：优先必办 */}
                {priorityItems.length > 0 && (
                  <div className="border-b border-[#DCE5F2] last:border-b-0">
                    <button
                      type="button"
                      onClick={() => setPriorityGroupOpen((v) => !v)}
                      className="w-full px-4 py-2 bg-[#F8FAFD] hover:bg-[#EEF4FB]/60 border-b border-[#E8EFF8] flex items-center justify-between text-[12.5px] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 font-semibold text-[#0D306F]">
                        <ChevronDown className={`w-3.5 h-3.5 text-[#465B78] transition-transform ${priorityGroupOpen ? '' : '-rotate-90'}`} />
                        <span>优先必办</span>
                        <span className="text-[#21569E] tabular-nums">({priorityItems.length})</span>
                        <span className="hidden sm:inline font-normal text-[#697D9B]">P0 紧急 · 红灯阻塞 · 必须亲审</span>
                      </span>
                      <span className="text-[12px] text-[#697D9B]">{priorityGroupOpen ? '收起' : '展开'}</span>
                    </button>
                    {priorityGroupOpen && (
                      <div className="divide-y divide-[#E8EFF8]">
                        {priorityItems.map((item, idx) => renderActionRow(item, idx === 0))}
                      </div>
                    )}
                  </div>
                )}

                {/* 分组 2：常规待办（默认预览前 5 条，支持一键展开） */}
                {routineItems.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setRoutineGroupOpen((v) => !v)}
                      className="w-full px-4 py-2 bg-[#F8FAFD] hover:bg-[#EEF4FB]/60 border-b border-[#E8EFF8] flex items-center justify-between text-[12.5px] cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 font-semibold text-[#465B78]">
                        <ChevronDown className={`w-3.5 h-3.5 text-[#697D9B] transition-transform ${routineGroupOpen ? '' : '-rotate-90'}`} />
                        <span>常规待办</span>
                        <span className="text-[#697D9B] tabular-nums">({routineItems.length})</span>
                        <span className="hidden sm:inline font-normal text-[#8EA3C0]">AI 建议通过 · 常规流转与消息确认</span>
                      </span>
                      <span className="text-[12px] text-[#697D9B]">{routineGroupOpen ? '收起' : '展开'}</span>
                    </button>
                    {routineGroupOpen && (
                      <>
                        <div className="divide-y divide-[#E8EFF8]">
                          {displayedRoutineItems.map((item) => renderActionRow(item, false))}
                        </div>
                        {routineItems.length > routineLimit && (
                          <div className="px-4 py-2.5 bg-[#FAFBFD] border-t border-[#E8EFF8] flex items-center justify-center">
                            <button
                              type="button"
                              onClick={() => setShowAllRoutine((v) => !v)}
                              className="text-[12.5px] font-medium text-[#21569E] hover:text-[#0D306F] inline-flex items-center gap-1 cursor-pointer"
                            >
                              {showAllRoutine ? `收起常规待办（保留前 ${routineLimit} 项）` : `展开其余 ${hiddenRoutineCount} 项常规待办`}
                              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAllRoutine ? 'rotate-180' : ''}`} />
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>

        {/* 右栏：唯一项目进展总览区（Sticky 吸顶跟随滚动） */}
        <div className="xl:col-span-4 space-y-4 xl:sticky xl:top-20">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                {isSolarPvActive && <Sun className="w-4 h-4 text-[#21569E]" />}
                <h3>{isSolarPvActive ? '光伏电站项目进展' : '在管项目进展'}</h3>
              </div>
              <button
                type="button"
                onClick={() => navigate('projects')}
                className="text-[13px] font-medium text-[#21569E] hover:text-[#174A8D] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                全部 ({projects.length})
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 divide-x divide-[#DCE5F2] border border-[#DCE5F2] rounded-lg bg-[#F4F7FB] text-center py-2 tabular-nums">
              <div>
                <div className={`text-base font-bold ${completionPct >= 100 ? 'text-[#0D9478]' : 'text-[#0D306F]'}`}>{completionPct}%</div>
                <div className="text-[12px] text-[#465B78]">整体进度</div>
              </div>
              <div>
                <div className="text-base font-bold text-[#0D306F]">{doneCount}/{validItems.length}</div>
                <div className="text-[12px] text-[#465B78]">完成任务</div>
              </div>
              <div>
                <div className={`text-base font-bold ${totalBlockedTasks > 0 ? 'text-red-700' : 'text-[#0D9478]'}`}>{totalBlockedTasks}</div>
                <div className="text-[12px] text-[#465B78]">异常项</div>
              </div>
            </div>

            {projectSummaries.length === 0 ? (
              <EmptyBox title="暂无在管项目" desc="可在「项目集」中新建并管理项目。" />
            ) : (
              <div className="divide-y divide-[#E8EFF8] max-h-[calc(100dvh-260px)] overflow-y-auto pr-0.5">
                {projectSummaries.slice(0, 8).map(({ project, done, total, blocked, pct }) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => navigate('projects', { projectId: project.id })}
                    className="w-full py-2.5 text-left space-y-1.5 hover:bg-[#F4F7FB] px-1 rounded-lg transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-[#0F2544] truncate">{project.name}</span>
                      <span className={`text-[13px] font-semibold tabular-nums shrink-0 ${pct >= 100 ? 'text-[#0D9478]' : 'text-[#0D306F]'}`}>
                        {pct}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#E8EFF8] rounded-full overflow-hidden">
                      <div className={`h-full rounded-full transition-[width] ${progressBarClass(pct)}`} style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                    <div className="text-[12px] text-[#697D9B] tabular-nums flex items-center justify-between gap-2">
                      <span className="truncate">
                        {project.status} · 计划完工 {project.endDate || '待定'} · {done}/{total}
                      </span>
                      {blocked > 0 ? <span className="text-red-700 font-medium shrink-0">{blocked} 异常</span> : <span className="shrink-0">正常</span>}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* 一键放行 AI 建议通过审批的二次确认弹窗 */}
      <NativeDialog
        open={aiBatchConfirmOpen}
        onClose={() => setAiBatchConfirmOpen(false)}
        ariaLabel="确认一键批量放行"
        className="max-w-md"
      >
        <div className="bg-white rounded-xl border border-[#DCE5F2] shadow-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex items-center justify-between bg-[#F8FAFD]">
            <h3 className="text-sm font-semibold text-[#0D306F]">确认一键放行 AI 建议通过项</h3>
            <button
              type="button"
              onClick={() => setAiBatchConfirmOpen(false)}
              aria-label="关闭"
              className="p-1 text-[#697D9B] hover:text-[#0F2544] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3 text-[13px]">
            <p className="text-[#0F2544] leading-relaxed">
              即将批量批准 <strong className="text-[#0D9478]">{preReviewSummary.directApproveTargets.length}</strong> 项经审批规则预审为「建议通过」的单据。所有操作均记入审计日志。
            </p>
            <textarea
              rows={2}
              value={aiBatchNote}
              onChange={(e) => setAiBatchNote(e.target.value)}
              placeholder="可选：填写统一批示意见（留空则使用默认放行说明）..."
              className={inputCls}
            />
          </div>
          <div className="px-5 py-3 border-t border-[#DCE5F2] bg-[#F8FAFD] flex items-center justify-end gap-2">
            <button type="button" onClick={() => setAiBatchConfirmOpen(false)} className={btnSecondary}>
              取消
            </button>
            <button
              type="button"
              disabled={batchBusy !== null}
              onClick={() => void handleAiBatchApprove()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0D9478] hover:bg-[#0B7D65] text-white text-[13px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              <CheckCheck className="w-4 h-4" />
              {batchBusy === 'ai_approve' ? '批量放行中...' : `确认放行 (${preReviewSummary.directApproveTargets.length})`}
            </button>
          </div>
        </div>
      </NativeDialog>

      {/* 连续审阅右侧满高处置抽屉 */}
      <NativeDialog
        open={Boolean(activeItem)}
        onClose={() => setActiveItemId(null)}
        variant="drawer-right"
        ariaLabel="事项连续处置抽屉"
        className="max-w-lg"
      >
        {activeItem && (
          <div className="h-full flex flex-col bg-white">
            {/* 抽屉顶栏：连续审阅进度 + 上下切换 */}
            <div className="px-5 py-3.5 border-b border-[#DCE5F2] bg-[#F8FAFD] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-[12px] text-[#465B78] tabular-nums">
                  <span className="font-semibold text-[#0D306F]">
                    第 {activeItemIndex + 1} / {orderedVisibleItems.length} 项
                  </span>
                  <div className="inline-flex items-center border border-[#DCE5F2] rounded-md bg-white overflow-hidden">
                    <button
                      type="button"
                      disabled={activeItemIndex <= 0}
                      onClick={() => stepDrawer(-1)}
                      aria-label="上一条待办"
                      className="p-1 text-[#465B78] hover:bg-[#EEF4FB] hover:text-[#0D306F] disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={activeItemIndex >= orderedVisibleItems.length - 1}
                      onClick={() => stepDrawer(1)}
                      aria-label="下一条待办"
                      className="p-1 text-[#465B78] hover:bg-[#EEF4FB] hover:text-[#0D306F] border-l border-[#DCE5F2] disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-[#465B78] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoAdvance}
                      onChange={(e) => setAutoAdvance(e.target.checked)}
                      className="w-3.5 h-3.5 rounded border-[#B8D0EC] text-[#21569E] focus:ring-[#21569E] cursor-pointer"
                    />
                    <span>处理后自动下一条</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setActiveItemId(null)}
                    aria-label="关闭抽屉"
                    className="p-1 text-[#697D9B] hover:text-[#0F2544] rounded hover:bg-[#E8EFF8] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[#21569E]">{activeItem.badgeLabel}</div>
                <h3 className="text-base font-bold text-[#0D306F] truncate">{activeItem.title}</h3>
              </div>
            </div>

            <div className="p-5 flex-1 overflow-y-auto space-y-4 text-[13px]">
              <div className="text-[#0F2544] leading-relaxed">{activeItem.approvalMeta?.detailText || activeItem.subtitle}</div>
              <div className="text-[13px] text-[#697D9B] tabular-nums">
                责任人 {activeItem.ownerName} · 来源 {activeItem.sourceSystem} {activeItem.dateLabel ? `· ${activeItem.dateLabel}` : ''}
              </div>

              {activeItem.workItem && (
                <div className="space-y-1.5 pt-2 border-t border-[#E8EFF8]">
                  <div className="font-semibold text-[#0D306F]">佐证材料</div>
                  {evidence.filter((e) => e.relatedWorkItemId === activeItem.workItem?.id).length === 0 ? (
                    <div className="text-[13px] text-[#697D9B]">暂无佐证附件</div>
                  ) : (
                    evidence
                      .filter((e) => e.relatedWorkItemId === activeItem.workItem?.id)
                      .slice(0, 4)
                      .map((ev) => (
                        <div key={ev.id} className="text-[13px] text-[#465B78] flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-[#0D9478] shrink-0" />
                          <span>{ev.title}</span>
                        </div>
                      ))
                  )}
                </div>
              )}

              <textarea
                rows={3}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="输入批示意见或督办要求..."
                className={inputCls}
              />

              {activeItem.signal && (
                <div className="space-y-2">
                  <select value={transferReviewerId} onChange={(e) => setTransferReviewerId(e.target.value)} className={`${selectCls} w-full`}>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        转交：{u.name}（{u.title}）
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={actingKey !== null}
                      onClick={() =>
                        void runItemAction(activeItem.id, async () => {
                          await transferSignalToHuman(activeItem.signal!.id, transferReviewerId, noteInput.trim() || '请核验补齐要素后推进');
                          showToast('已转交负责人处理', 'success');
                        })
                      }
                      className={btnPrimary}
                    >
                      <Send className="w-3.5 h-3.5" />
                      转交负责人
                    </button>
                    <button
                      type="button"
                      disabled={actingKey !== null}
                      onClick={() => void runItemAction(activeItem.id, () => ignoreSignal(activeItem.signal!.id, noteInput.trim() || '暂无需立项'))}
                      className={btnSecondary}
                    >
                      忽略归档
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2 bg-[#F4F7FB] shrink-0">
              {activeItem.approvalMeta ? (
                <>
                  <div className="flex gap-2">
                    {activeItem.approvalMeta.canDirectDecide && (
                      <>
                        <button
                          type="button"
                          disabled={actingKey !== null}
                          onClick={() => void runItemAction(activeItem.id, () => activeItem.approvalMeta!.onApprove!(noteInput))}
                          className={btnPrimary}
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          disabled={actingKey !== null}
                          onClick={() => void runItemAction(activeItem.id, () => activeItem.approvalMeta!.onReject!(noteInput))}
                          className={btnDanger}
                        >
                          退回
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerDistillSeed({
                          title: activeItem.title,
                          targetKind: activeItem.approvalMeta!.kind,
                          sourceSystem: activeItem.sourceSystem,
                          priority: activeItem.priority,
                          suggestedDecision: 'must_review',
                          suggestedNote: noteInput,
                        })
                      }
                      className={btnSecondary}
                    >
                      <Wand2 className="w-3.5 h-3.5 text-[#21569E]" />
                      沉淀规则
                    </button>
                  </div>
                  <button type="button" onClick={activeItem.approvalMeta.onOpenTarget} className={btnSecondary}>
                    前往完整详情
                  </button>
                </>
              ) : activeItem.workItem ? (
                <>
                  <button
                    type="button"
                    disabled={actingKey !== null}
                    onClick={() =>
                      void runItemAction(activeItem.id, async () => {
                        await addWorkItemComment(activeItem.workItem!.id, `[领导督办批示] ${noteInput.trim() || '请加快推进并同步节点'}`);
                        showToast('督办批示已发送', 'success');
                      })
                    }
                    className={btnPrimary}
                  >
                    发送督办批示
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const wid = activeItem.workItem!.id;
                      setActiveItemId(null);
                      navigate('workitems', { workItemId: wid });
                    }}
                    className={btnSecondary}
                  >
                    查看任务详情
                  </button>
                </>
              ) : null}
            </div>
          </div>
        )}
      </NativeDialog>

      <DistillApprovalRuleDialog
        open={Boolean(drawerDistillSeed)}
        seed={drawerDistillSeed}
        onClose={() => setDrawerDistillSeed(null)}
        onSaved={() => {
          void reloadPreReview();
        }}
      />

      {hoverPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          (() => {
            const { item, top, left, placement } = hoverPreview;
            const extraDetail = [
              item.workItem?.objective && item.workItem.objective !== item.subtitle ? `任务目标：${item.workItem.objective}` : '',
              item.approvalMeta?.detailText &&
              item.approvalMeta.detailText !== item.subtitle &&
              item.approvalMeta.detailText !== item.workItem?.objective
                ? item.approvalMeta.detailText
                : '',
              item.signal?.rawContent && item.signal.rawContent !== item.subtitle ? item.signal.rawContent : '',
            ].filter(Boolean);
            return (
              <div
                role="tooltip"
                onMouseEnter={clearHoverTimers}
                onMouseLeave={scheduleCloseHoverPreview}
                style={{
                  position: 'fixed',
                  top: `${top}px`,
                  left: `${left}px`,
                  transform: placement === 'top' ? 'translateY(-100%)' : undefined,
                  maxWidth: 'min(520px, calc(100vw - 24px))',
                }}
                className="z-50 w-max rounded-xl bg-white border border-[#C6DAF3] shadow-lg p-3.5 space-y-2 text-[13px] text-[#0F2544]"
              >
                <div className="font-semibold text-[#0D306F] leading-snug break-words">{item.title}</div>
                <div className="text-[#334B6B] leading-relaxed whitespace-pre-wrap break-words max-h-[260px] overflow-y-auto space-y-2">
                  <div>{item.subtitle}</div>
                  {extraDetail.map((block, idx) => (
                    <div key={idx} className="pt-2 border-t border-[#E8EFF8] text-[12.5px] text-[#465B78]">
                      {block}
                    </div>
                  ))}
                </div>
                <div className="pt-1.5 border-t border-[#E8EFF8] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#697D9B] tabular-nums">
                  <span>
                    {item.badgeLabel} · {item.ownerName} · {item.sourceSystem}
                    {item.projectName ? ` · ${item.projectName}` : ''}
                    {item.dateLabel ? ` · ${item.dateLabel}` : ''}
                  </span>
                </div>
              </div>
            );
          })(),
          document.body
        )}
    </div>
  );
}
