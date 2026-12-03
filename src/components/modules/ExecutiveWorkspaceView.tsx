import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileUp,
  FolderKanban,
  Inbox,
  Send,
  UserCheck,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { DemoPackId, useAppStore } from '../../store/useAppStore';
import {
  ApprovalTargetKind,
  PersonalApprovalPreReviewItem,
  PersonalApprovalPreReviewResponse,
  Priority,
  Signal,
  WorkItem,
} from '../../types/domain';
import { getTodayStr, isOverdue } from '../../utils/metrics';
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';
import {
  DistillApprovalRuleDialog,
  DistillSeedItem,
  PersonalApprovalAgentPanel,
} from './PersonalApprovalAgentPanel';

type MainViewTab = 'actions' | 'approval_agent' | 'projects';
type ActionCategory = 'all' | 'approval' | 'alert' | 'decision';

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
  priority?: Priority;
  urgencyRank: number;
  overdueDays?: number;
  // Underlying payloads for rich in-place drawer actions
  workItem?: WorkItem;
  signal?: Signal;
  approvalMeta?: {
    kind: 'work_acceptance' | 'agent_step' | 'workflow_approval' | 'discovery' | 'standalone';
    canDirectDecide: boolean;
    detailText: string;
    onApprove?: (note: string) => Promise<void>;
    onReject?: (note: string) => Promise<void>;
    onOpenTarget: () => void;
  };
}

const QUICK_INSTRUCTIONS = [
  '请今日下班前同步卡点原因与最新预计完成时间',
  '此项为重点优先事项，请协调相关负责人加急推进',
  '如存在跨部门阻塞，请立即上报需要我协调的资源',
];

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return '早安';
  if (hour >= 12 && hour < 14) return '中午好';
  if (hour >= 14 && hour < 19) return '下午好';
  return '晚上好';
}

function formatChineseDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!year || !month || !day) return isoDate;
  return `${year}年${month}月${day}日`;
}

function calcOverdueDays(dueDate: string, today: string): number {
  const d1 = Date.parse(`${dueDate}T00:00:00`);
  const d2 = Date.parse(`${today}T00:00:00`);
  if (Number.isNaN(d1) || Number.isNaN(d2) || d2 <= d1) return 0;
  return Math.max(1, Math.round((d2 - d1) / 86_400_000));
}

export function ExecutiveWorkspaceView({
  serverDate,
  isSolarPvActive,
  canDeployDemoPack,
  deployingDemoPack,
  onDeployDemoPack,
  solarGanttNode,
}: {
  serverDate?: string;
  isSolarPvActive: boolean;
  canDeployDemoPack: boolean;
  deployingDemoPack: boolean;
  onDeployDemoPack: (packId: DemoPackId) => Promise<void>;
  solarGanttNode?: ReactNode;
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
    acceptWorkItem,
    approveExecutionStep,
    decideWorkflowApproval,
    addWorkItemComment,
    transferSignalToHuman,
    ignoreSignal,
  } = useAppStore();

  const [mainTab, setMainTab] = useState<MainViewTab>('actions');
  const [categoryFilter, setCategoryFilter] = useState<ActionCategory>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('全部');

  // In-place right drawer state
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [transferReviewerId, setTransferReviewerId] = useState<string>('');
  const [preReviewMap, setPreReviewMap] = useState<Record<string, PersonalApprovalPreReviewItem>>({});
  const [drawerDistillSeed, setDrawerDistillSeed] = useState<DistillSeedItem | null>(null);

  const syncPreReviewMap = useCallback((resp: PersonalApprovalPreReviewResponse) => {
    const next: Record<string, PersonalApprovalPreReviewItem> = {};
    for (const it of resp.items) {
      next[it.targetKey] = it;
    }
    setPreReviewMap(next);
  }, []);

  const refreshPreReviewSilent = useCallback(async () => {
    try {
      const resp = await apiRequest<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
        method: 'POST',
        body: { useAi: false, persistHits: false },
      });
      syncPreReviewMap(resp);
    } catch {
      // non-blocking
    }
  }, [syncPreReviewMap]);

  useEffect(() => {
    void refreshPreReviewSilent();
  }, [refreshPreReviewSilent, workItems.length, executions.length, workflowRuns.length]);

  const today = serverDate || getTodayStr();
  const currentUser = useMemo(
    () => users.find((u) => u.id === currentUserId) || users[0],
    [users, currentUserId]
  );
  const userNameById = useMemo(() => new Map(users.map((u) => [u.id, u.name])), [users]);
  const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const workItemById = useMemo(() => new Map(workItems.map((w) => [w.id, w])), [workItems]);

  const canApproveWork = permissions.includes('workitem:accept');
  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');
  const canManageWorkflow =
    permissions.includes('connector:manage') || permissions.includes('agent:execute_high_risk');

  // Build unified executive action queue (Approvals -> Red-Light Alerts -> Pending Decisions)
  const allActionItems = useMemo<ExecutiveActionItem[]>(() => {
    const list: ExecutiveActionItem[] = [];
    const seenApprovalKeys = new Set<string>();

    // 1. Approvals: Work item acceptance
    for (const wi of workItems) {
      if (wi.status !== '待验收') continue;
      const key = `work_acceptance:${wi.id}`;
      seenApprovalKeys.add(key);
      list.push({
        id: `approval:${key}`,
        category: 'approval',
        badgeLabel: '成果验收',
        title: wi.title,
        subtitle: wi.acceptanceCriteria || '已完成并提交交付成果，等待最终验收确认',
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: wi.ownerId ? userNameById.get(wi.ownerId) || '未指定' : '未指定',
        projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '待验收',
        priority: wi.priority,
        urgencyRank: 10,
        workItem: wi,
        approvalMeta: {
          kind: 'work_acceptance',
          canDirectDecide: canApproveWork,
          detailText: wi.acceptanceCriteria || '请核验交付材料是否满足既定目标与验收标准。',
          onApprove: async (note) => {
            await acceptWorkItem(wi.id, true, note || '经领导工作台核验交付标准通过，批准完成');
          },
          onReject: async (note) => {
            await acceptWorkItem(wi.id, false, note || '交付材料尚需完善，退回责任人补充后重提');
          },
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('workitems', { workItemId: wi.id });
          },
        },
      });
    }

    // 2. Approvals: Automated execution high-risk step gates
    for (const ex of executions) {
      const parentWi = workItemById.get(ex.workItemId);
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        const key = `agent_step:${ex.id}:${st.id}`;
        seenApprovalKeys.add(key);
        list.push({
          id: `approval:${key}`,
          category: 'approval',
          badgeLabel: '放行审批',
          title: parentWi ? `${parentWi.title} — ${st.title}` : st.title,
          subtitle: '涉及关键外部系统写操作，需您审批确认后继续自动推进',
          sourceSystem: parentWi?.sourceSystem || '自动流程',
          ownerName: parentWi?.ownerId ? userNameById.get(parentWi.ownerId) || '系统协作' : '系统协作',
          projectName: parentWi?.projectId ? projectNameById.get(parentWi.projectId) || '' : '',
          dateLabel: st.timestamp ? st.timestamp.slice(5, 16) : '待审批',
          priority: parentWi?.priority,
          urgencyRank: 11,
          workItem: parentWi,
          approvalMeta: {
            kind: 'agent_step',
            canDirectDecide: canApproveHighRisk,
            detailText: st.logDetail || '该执行节点将对外推送或变更业务数据，请确认风险可控后批准放行。',
            onApprove: async (note) => {
              await approveExecutionStep(ex.id, st.id, true, note || '经工作台核验风险可控，批准放行执行');
            },
            onReject: async (note) => {
              await approveExecutionStep(ex.id, st.id, false, note || '暂缓执行，驳回本次自动操作申请');
            },
            onOpenTarget: () => {
              setActiveItemId(null);
              navigate('agents', { executionId: ex.id });
            },
          },
        });
      }
    }

    // 3. Approvals: Cross-system workflow runs waiting for sign-off
    for (const run of workflowRuns) {
      if (run.status !== '等待审批') continue;
      const key = `workflow_approval:${run.id}`;
      seenApprovalKeys.add(key);
      const wf = workflows.find((w) => w.id === run.workflowId);
      list.push({
        id: `approval:${key}`,
        category: 'approval',
        badgeLabel: '流程审批',
        title: wf?.name || run.workflowName || '跨系统审批流程',
        subtitle: '流程已抵达管理审批节点，批准后将自动触发后续系统流转',
        sourceSystem: '跨系统流程',
        ownerName: '流程触发',
        projectName: '',
        dateLabel: run.startedAt ? run.startedAt.slice(5, 16) : '待审批',
        urgencyRank: 12,
        approvalMeta: {
          kind: 'workflow_approval',
          canDirectDecide: canManageWorkflow,
          detailText: '该跨系统业务流程正在等待人工放行，批准后将继续执行下游同步动作。',
          onApprove: async (note) => {
            await decideWorkflowApproval(run.id, true, note || '经工作台批准，恢复流程执行');
          },
          onReject: async (note) => {
            await decideWorkflowApproval(run.id, false, note || '经工作台驳回，终止本次流程');
          },
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('integrations');
          },
        },
      });
    }

    // 4. Approvals: Strategic discoveries awaiting executive go/no-go
    for (const d of discoveries) {
      if (d.status !== '待评估') continue;
      const key = `discovery:${d.id}`;
      seenApprovalKeys.add(key);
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
        urgencyRank: 14,
        approvalMeta: {
          kind: 'discovery',
          canDirectDecide: false,
          detailText: `${d.problemSummary}（需确认项目目标、责任人与排期后正式立项）`,
          onOpenTarget: () => {
            setActiveItemId(null);
            navigate('discovery', { discoveryId: d.id });
          },
        },
      });
    }

    // 5. Remaining standalone pending approvals
    for (const ap of approvals) {
      if (ap.status !== '待审批') continue;
      const key = `${ap.targetType}:${ap.targetId}`;
      if (seenApprovalKeys.has(key)) continue;
      list.push({
        id: `approval:${ap.id}`,
        category: 'approval',
        badgeLabel: '管理审批',
        title: ap.title,
        subtitle: '等待管理层核验并确认',
        sourceSystem: '审批中心',
        ownerName: '待审批',
        projectName: '',
        dateLabel: ap.createdAt ? ap.createdAt.slice(5, 16) : '待审批',
        urgencyRank: 15,
        approvalMeta: {
          kind: 'standalone',
          canDirectDecide: false,
          detailText: '请前往关联业务详情页核验完整材料并完成审批。',
          onOpenTarget: () => {
            setActiveItemId(null);
            if (ap.targetType === 'discovery') navigate('discovery', { discoveryId: ap.targetId });
            else if (ap.targetType === 'agent_plan') navigate('agents', { executionId: ap.targetId });
            else if (ap.targetType === 'workflow_approval') navigate('integrations');
            else navigate('workitems', { workItemId: ap.targetId });
          },
        },
      });
    }

    // 6. Red-Light Supervision: Blocked or Overdue active work items
    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消' || wi.status === '待验收') continue;
      const blocked = wi.status === '阻塞';
      const overdue = Boolean(wi.dueDate) && isOverdue(wi, today);
      if (!blocked && !overdue) continue;
      const overdueDays = overdue && wi.dueDate ? calcOverdueDays(wi.dueDate, today) : 0;
      list.push({
        id: `alert:${wi.id}`,
        category: 'alert',
        badgeLabel: blocked ? '阻塞卡点' : `已超期 ${overdueDays} 天`,
        title: wi.title,
        subtitle: wi.objective || '当前推进受阻或超出计划节点，需重点督办协调',
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: wi.ownerId ? userNameById.get(wi.ownerId) || '待指定' : '待指定',
        projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '未设截止日',
        priority: wi.priority,
        urgencyRank: blocked ? 20 : 25,
        overdueDays,
        workItem: wi,
      });
    }

    // 7. Pending Executive Decisions: Unprocessed meeting minutes / cross-system messages
    for (const sig of signals) {
      if (sig.status !== '待 AI 处理' && sig.status !== '待人工确认') continue;
      const draftCount = sig.extractedDrafts?.length || 0;
      list.push({
        id: `decision:sig:${sig.id}`,
        category: 'decision',
        badgeLabel: draftCount > 1 ? `待确认 ${draftCount} 项待办` : '待拍板来源',
        title: sig.title,
        subtitle: sig.aiReasoning || sig.summary,
        sourceSystem: sig.sourceSystem,
        ownerName: sig.assignedReviewerId
          ? userNameById.get(sig.assignedReviewerId) || '待分派'
          : '待分派',
        projectName: sig.suggestedTargetProjectId
          ? projectNameById.get(sig.suggestedTargetProjectId) || ''
          : '',
        dateLabel: sig.receivedAt ? sig.receivedAt.slice(5, 16) : '',
        urgencyRank: 30,
        signal: sig,
      });
    }

    // Also include work items staged as '待确认' (missing 7 elements)
    for (const wi of workItems) {
      if (wi.status !== '待确认') continue;
      const alreadyInAlert = list.some((i) => i.id === `alert:${wi.id}`);
      if (alreadyInAlert) continue;
      list.push({
        id: `decision:wi:${wi.id}`,
        category: 'decision',
        badgeLabel: '缺项待补全',
        title: wi.title,
        subtitle: wi.objective || '要素尚未补齐，需确认责任人或截止时间后正式下发',
        sourceSystem: wi.sourceSystem || '会议待办',
        ownerName: wi.ownerId ? userNameById.get(wi.ownerId) || '待指定' : '待指定',
        projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '截止日待定',
        priority: wi.priority,
        urgencyRank: 32,
        workItem: wi,
      });
    }

    return list.toSorted((a, b) => a.urgencyRank - b.urgencyRank);
  }, [
    workItems,
    executions,
    workflowRuns,
    workflows,
    discoveries,
    approvals,
    signals,
    today,
    userNameById,
    projectNameById,
    workItemById,
    canApproveWork,
    canApproveHighRisk,
    canManageWorkflow,
    acceptWorkItem,
    approveExecutionStep,
    decideWorkflowApproval,
    navigate,
  ]);

  const approvalCount = useMemo(
    () => allActionItems.filter((i) => i.category === 'approval').length,
    [allActionItems]
  );
  const alertCount = useMemo(
    () => allActionItems.filter((i) => i.category === 'alert').length,
    [allActionItems]
  );
  const decisionCount = useMemo(
    () => allActionItems.filter((i) => i.category === 'decision').length,
    [allActionItems]
  );

  const blockedCount = useMemo(
    () => workItems.filter((w) => w.status === '阻塞').length,
    [workItems]
  );
  const overdueCount = useMemo(
    () =>
      workItems.filter(
        (w) => w.status !== '已完成' && w.status !== '已取消' && w.dueDate && isOverdue(w, today)
      ).length,
    [workItems, today]
  );

  // Overall progress & morning brief insights
  const portfolioStats = useMemo(() => {
    const valid = workItems.filter((w) => w.status !== '已取消');
    const done = valid.filter((w) => w.status === '已完成');
    const active = valid.filter((w) => w.status !== '已完成');
    const completionPct = valid.length > 0 ? Math.round((done.length / valid.length) * 100) : 0;

    // Top risk item
    const topAlert = allActionItems.find((i) => i.category === 'alert') || null;

    // Busiest owner
    const loadMap = new Map<string, number>();
    for (const w of active) {
      if (!w.ownerId) continue;
      loadMap.set(w.ownerId, (loadMap.get(w.ownerId) || 0) + 1);
    }
    let busiestOwnerId = '';
    let busiestCount = 0;
    for (const [uid, cnt] of loadMap.entries()) {
      if (cnt > busiestCount) {
        busiestOwnerId = uid;
        busiestCount = cnt;
      }
    }
    const busiestOwnerName = busiestOwnerId ? userNameById.get(busiestOwnerId) || '' : '';

    return {
      totalValid: valid.length,
      doneCount: done.length,
      activeCount: active.length,
      completionPct,
      latestDoneTitle: done[0]?.title || '',
      topAlert,
      busiestOwnerName,
      busiestCount,
    };
  }, [workItems, allActionItems, userNameById]);

  const uniqueSources = useMemo(
    () => Array.from(new Set(allActionItems.map((i) => i.sourceSystem))).filter(Boolean),
    [allActionItems]
  );

  const visibleActionItems = useMemo(() => {
    return allActionItems.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (sourceFilter !== '全部' && item.sourceSystem !== sourceFilter) return false;
      return true;
    });
  }, [allActionItems, categoryFilter, sourceFilter]);

  const activeItemIndex = activeItemId
    ? visibleActionItems.findIndex((i) => i.id === activeItemId)
    : -1;
  const activeItem: ExecutiveActionItem | null =
    activeItemIndex >= 0
      ? visibleActionItems[activeItemIndex]
      : activeItemId
        ? allActionItems.find((i) => i.id === activeItemId) || null
        : null;

  const openItemDrawer = (item: ExecutiveActionItem) => {
    setActiveItemId(item.id);
    setNoteInput('');
    setTransferReviewerId(
      item.signal?.assignedReviewerId ||
        users.find((u) => u.id !== currentUserId)?.id ||
        users[0]?.id ||
        ''
    );
  };

  const advanceAfterAction = (completedId: string) => {
    const idx = visibleActionItems.findIndex((i) => i.id === completedId);
    const nextItem =
      idx >= 0 && idx + 1 < visibleActionItems.length
        ? visibleActionItems[idx + 1]
        : idx > 0
          ? visibleActionItems[idx - 1]
          : null;
    setNoteInput('');
    setActiveItemId(nextItem ? nextItem.id : null);
  };

  const handleQuickApprove = async (item: ExecutiveActionItem, approve: boolean, customNote?: string) => {
    if (!item.approvalMeta) return;
    const handler = approve ? item.approvalMeta.onApprove : item.approvalMeta.onReject;
    if (!handler) return;
    setActingKey(item.id);
    try {
      await handler((customNote ?? '').trim());
      if (activeItemId === item.id) {
        advanceAfterAction(item.id);
      }
    } finally {
      setActingKey(null);
    }
  };

  const handleNudgeWorkItem = async (wi: WorkItem, customInstruction?: string) => {
    const key = `alert:${wi.id}`;
    setActingKey(key);
    try {
      const instruction =
        customInstruction?.trim() ||
        `请责任人尽快同步最新进展与预计闭环时间（截止：${wi.dueDate || '待补齐'}）。`;
      await addWorkItemComment(wi.id, `[领导督办批示] ${instruction}`);
      showToast(`已向「${wi.title.slice(0, 18)}」下发督办批示`, 'success');
      setNoteInput('');
    } finally {
      setActingKey(null);
    }
  };

  const handleTransferSignal = async (sig: Signal) => {
    if (!transferReviewerId) return;
    const key = `decision:sig:${sig.id}`;
    setActingKey(key);
    try {
      const targetName = userNameById.get(transferReviewerId) || '负责人';
      await transferSignalToHuman(
        sig.id,
        transferReviewerId,
        noteInput.trim() || `请${targetName}尽快核验补齐任务要素并推进落地`
      );
      showToast(`已转交 ${targetName} 处理`, 'success');
      if (activeItemId === key) {
        advanceAfterAction(key);
      }
    } finally {
      setActingKey(null);
    }
  };

  const handleIgnoreSignal = async (sig: Signal) => {
    const key = `decision:sig:${sig.id}`;
    setActingKey(key);
    try {
      await ignoreSignal(sig.id, noteInput.trim() || '经领导确认暂无需转为正式任务');
      if (activeItemId === key) {
        advanceAfterAction(key);
      }
    } finally {
      setActingKey(null);
    }
  };

  // Summary sentence in header
  const headerBriefText = useMemo(() => {
    const parts: string[] = [];
    if (approvalCount > 0) parts.push(`${approvalCount} 项待审批`);
    if (alertCount > 0) parts.push(`${alertCount} 项红灯督办`);
    if (decisionCount > 0) parts.push(`${decisionCount} 项待拍板`);
    if (parts.length === 0) {
      return `${formatChineseDate(today)} · 今日待审批与异常事项均已清零，整体推进平稳`;
    }
    return `${formatChineseDate(today)} · 今日共有 ${parts.join('、')} 需要您重点关注`;
  }, [today, approvalCount, alertCount, decisionCount]);

  // Evidence for currently inspected work item in drawer
  const activeWorkItemEvidence = useMemo(() => {
    if (!activeItem?.workItem) return [];
    return evidence.filter((e) => e.relatedWorkItemId === activeItem.workItem?.id).slice(0, 4);
  }, [activeItem, evidence]);

  return (
    <div className="space-y-5">
      {/* 1. Personalized Executive Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-[-0.025em] text-slate-900">
            {getTimeGreeting()}，{currentUser?.name || '管理者'}
          </h1>
          <p className="text-[13px] text-slate-500 tabular-nums">{headerBriefText}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canDeployDemoPack && (
            <select
              aria-label="切换行业场景"
              disabled={deployingDemoPack}
              value={isSolarPvActive ? 'solar_pv_ci' : 'enterprise_general'}
              onChange={(e) => void onDeployDemoPack(e.target.value as DemoPackId)}
              className="px-3 py-2 rounded-md bg-white border border-slate-200 text-slate-700 text-[13px] font-medium focus:outline-none focus:ring-2 focus:ring-blue-700 disabled:opacity-50"
            >
              <option value="solar_pv_ci">行业场景：工商业光伏电站</option>
              <option value="enterprise_general">行业场景：通用企业协同</option>
            </select>
          )}
          <button
            type="button"
            onClick={() => setMainTab('approval_agent')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              mainTab === 'approval_agent'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
            }`}
          >
            <Bot className="w-4 h-4 shrink-0" />
            <span>我的审批代理</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('inbox')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-[13px] font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4 shrink-0" />
            <span>上传会议纪要</span>
          </button>
        </div>
      </div>

      {/* 2. Four-Question Decision Strip */}
      <section
        aria-label="今日待办与经营总览"
        className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-white border border-slate-200 rounded-lg overflow-hidden"
      >
        <button
          type="button"
          onClick={() => {
            setMainTab('actions');
            setCategoryFilter('approval');
          }}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            mainTab === 'actions' && categoryFilter === 'approval' ? 'bg-blue-50/50' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>待我审批</span>
            <ClipboardCheck className="w-4 h-4 text-blue-700 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold tabular-nums ${
                approvalCount > 0 ? 'text-blue-700' : 'text-emerald-700'
              }`}
            >
              {approvalCount}
            </span>
            <span className="text-[13px] text-slate-500">
              {approvalCount > 0 ? '项待拍板放行' : '已全部清零'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setMainTab('actions');
            setCategoryFilter('alert');
          }}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            mainTab === 'actions' && categoryFilter === 'alert' ? 'bg-red-50/45' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>红灯督办</span>
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold tabular-nums ${
                alertCount > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {alertCount}
            </span>
            <span className="text-[13px] text-slate-500 tabular-nums">
              {alertCount > 0 ? `阻塞 ${blockedCount} · 逾期 ${overdueCount}` : '暂无异常卡点'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setMainTab('actions');
            setCategoryFilter('decision');
          }}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            mainTab === 'actions' && categoryFilter === 'decision' ? 'bg-amber-50/45' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>待拍板事项</span>
            <Inbox className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold tabular-nums ${
                decisionCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {decisionCount}
            </span>
            <span className="text-[13px] text-slate-500">
              {decisionCount > 0 ? '条会议与外部消息' : '已全部处置'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setMainTab('projects')}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            mainTab === 'projects' ? 'bg-slate-50' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>全局项目进度</span>
            <FolderKanban className="w-4 h-4 text-slate-600 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-slate-900">
              {portfolioStats.completionPct}%
            </span>
            <span className="text-[13px] text-slate-500 tabular-nums">
              {projects.length} 个项目 · 完成 {portfolioStats.doneCount}/{portfolioStats.totalValid}
            </span>
          </div>
        </button>
      </section>

      {/* 3. Concise 3-Column Morning Brief (30-Second Executive Scan) */}
      <section
        aria-label="今日经营简报"
        className="bg-white border border-slate-200 rounded-lg grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200"
      >
        <div className="px-5 py-3.5 space-y-1">
          <div className="text-[13px] font-semibold text-slate-800">进展速览</div>
          <p className="text-[13px] text-slate-600 leading-relaxed tabular-nums">
            累计闭环 <strong className="text-slate-900">{portfolioStats.doneCount}</strong> 项工作，当前推进中{' '}
            <strong className="text-slate-900">{portfolioStats.activeCount}</strong> 项
            {portfolioStats.latestDoneTitle
              ? `；近期已完成「${portfolioStats.latestDoneTitle.slice(0, 18)}${
                  portfolioStats.latestDoneTitle.length > 18 ? '…' : ''
                }」。`
              : '。'}
          </p>
        </div>

        <div className="px-5 py-3.5 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-slate-800">首要风险</span>
            {portfolioStats.topAlert && (
              <button
                type="button"
                onClick={() => openItemDrawer(portfolioStats.topAlert!)}
                className="text-[13px] font-medium text-red-700 hover:underline shrink-0"
              >
                立即督办 →
              </button>
            )}
          </div>
          {portfolioStats.topAlert ? (
            <p className="text-[13px] text-slate-600 leading-relaxed line-clamp-2">
              <strong className="text-red-700">{portfolioStats.topAlert.badgeLabel}</strong>：
              {portfolioStats.topAlert.title}（责任人：{portfolioStats.topAlert.ownerName}）
            </p>
          ) : (
            <p className="text-[13px] text-emerald-700 leading-relaxed">
              当前无阻塞或超期任务，各重点项目按计划节点正常推进。
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 space-y-1">
          <div className="text-[13px] font-semibold text-slate-800">负荷与待办来源</div>
          <p className="text-[13px] text-slate-600 leading-relaxed tabular-nums">
            {portfolioStats.busiestOwnerName
              ? `当前 ${portfolioStats.busiestOwnerName} 承接在办事项最多（${portfolioStats.busiestCount} 项）`
              : '团队当前负载均衡'}
            ；跨系统待处理来源 <strong className="text-slate-900">{decisionCount}</strong> 条。
          </p>
        </div>
      </section>

      {/* 4. Unified Executive Workbench (Action Stream OR Project Progress) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Workbench Top Bar */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-md text-[13px]">
              <button
                type="button"
                onClick={() => setMainTab('actions')}
                className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                  mainTab === 'actions'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                需我处理 ({allActionItems.length})
              </button>
              <button
                type="button"
                onClick={() => setMainTab('approval_agent')}
                className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                  mainTab === 'approval_agent'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                我的审批代理 ({approvalCount})
              </button>
              <button
                type="button"
                onClick={() => setMainTab('projects')}
                className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                  mainTab === 'projects'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                项目进度 ({projects.length})
              </button>
            </div>

            {mainTab === 'actions' && (
              <div className="flex flex-wrap items-center gap-1 pl-1">
                {(
                  [
                    { id: 'all', label: '全部', count: allActionItems.length },
                    { id: 'approval', label: '待我审批', count: approvalCount },
                    { id: 'alert', label: '红灯督办', count: alertCount },
                    { id: 'decision', label: '待拍板', count: decisionCount },
                  ] as const
                ).map((f) => {
                  const active = categoryFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCategoryFilter(f.id)}
                      className={`px-2.5 py-1 text-[13px] rounded-md transition-colors whitespace-nowrap tabular-nums ${
                        active
                          ? 'bg-blue-700 text-white font-medium'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {f.label} {f.count}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {mainTab === 'actions' ? (
            <div className="flex items-center gap-2 shrink-0">
              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                aria-label="按来源渠道筛选"
                className="px-3 py-1.5 text-[13px] bg-slate-50 border border-slate-200 rounded-md text-slate-700"
              >
                <option value="全部">全部来源渠道</option>
                {uniqueSources.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </select>
            </div>
          ) : mainTab === 'approval_agent' ? (
            <div className="text-[13px] text-slate-500 whitespace-nowrap">
              按您的审批习惯自动分组预审 · 敏感与大额事项绝不越权放行
            </div>
          ) : (
            <button
              type="button"
              onClick={() => navigate('projects')}
              className="text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              进入完整项目视图 →
            </button>
          )}
        </div>

        {/* Tab 1: Unified Prioritized Action Stream / Tab 2: Personal Approval Agent / Tab 3: Projects */}
        {mainTab === 'approval_agent' ? (
          <div className="p-5">
            <PersonalApprovalAgentPanel
              onPreReviewUpdated={syncPreReviewMap}
              onInspectTarget={(targetKey: string, targetKind: ApprovalTargetKind, targetId: string) => {
                const matched =
                  allActionItems.find((a) => a.id === `approval:${targetKey}`) ||
                  allActionItems.find((a) => a.id === `approval:${targetId}`);
                if (matched) {
                  openItemDrawer(matched);
                } else if (targetKind === 'work_acceptance') {
                  navigate('workitems', { workItemId: targetId });
                } else if (targetKind === 'discovery') {
                  navigate('discovery', { discoveryId: targetId });
                } else if (targetKind === 'agent_step') {
                  navigate('agents', { executionId: targetId });
                } else {
                  navigate('integrations');
                }
              }}
            />
          </div>
        ) : mainTab === 'actions' ? (
          visibleActionItems.length === 0 ? (
            <div className="px-6 py-14 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
              <div className="text-sm font-semibold text-slate-900">当前分组已全部清零</div>
              <p className="text-[13px] text-slate-500">
                暂无需要您立即审批、督办或拍板的事项，可切换「项目进度」查看全局节奏。
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {visibleActionItems.map((item) => {
                const isSelected = activeItemId === item.id;
                const isBusy = actingKey === item.id;
                const accentBorder =
                  item.category === 'approval'
                    ? 'border-l-blue-700'
                    : item.category === 'alert'
                      ? 'border-l-red-600'
                      : 'border-l-amber-500';
                const badgeColor =
                  item.category === 'approval'
                    ? 'text-blue-700'
                    : item.category === 'alert'
                      ? 'text-red-700'
                      : 'text-amber-700';

                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openItemDrawer(item)}
                    onKeyDown={(e) => {
                      if (!e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        openItemDrawer(item);
                      }
                    }}
                    className={`group px-5 py-4 border-l-2 transition-colors cursor-pointer focus:outline-none focus-visible:bg-blue-50/70 ${accentBorder} ${
                      isSelected ? 'bg-blue-50/60' : 'bg-white hover:bg-slate-50/90'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      {/* Left 4-Signal Summary */}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`text-[13px] font-semibold shrink-0 ${badgeColor}`}>
                            {item.badgeLabel}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-sm font-semibold text-slate-900 truncate max-w-[540px]">
                            {item.title}
                          </span>
                          {item.priority && <PriorityBadge priority={item.priority} />}
                        </div>

                        <p className="text-[13px] text-slate-600 line-clamp-1">{item.subtitle}</p>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-slate-500">
                          <span>
                            责任人 <span className="text-slate-800 font-medium">{item.ownerName}</span>
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span>来源 {item.sourceSystem}</span>
                          {item.projectName && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="truncate max-w-[240px]">项目 {item.projectName}</span>
                            </>
                          )}
                          {item.dateLabel && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span
                                className={`tabular-nums ${
                                  item.category === 'alert' ? 'text-red-700 font-medium' : ''
                                }`}
                              >
                                {item.dateLabel}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Right Direct Inline Action */}
                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {item.category === 'approval' && item.approvalMeta?.canDirectDecide && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleQuickApprove(item, true)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{isBusy ? '处理中' : '批准'}</span>
                          </button>
                        )}
                        {item.category === 'alert' && item.workItem && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleNudgeWorkItem(item.workItem!)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                          >
                            <BellRing className="w-3.5 h-3.5" />
                            <span>{isBusy ? '发送中' : '一键催办'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openItemDrawer(item)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap"
                        >
                          <span>{item.category === 'decision' ? '查看处置' : '详情批示'}</span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          /* Tab 2: Clean Executive Project Progress Overview */
          <div className="p-5">
            {isSolarPvActive && solarGanttNode ? (
              solarGanttNode
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="text-[13px] text-slate-500 border-b border-slate-200">
                      <th className="py-2.5 pr-3 font-medium">项目名称</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">项目负责人</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">完成进度</th>
                      <th className="py-2.5 px-3 font-medium whitespace-nowrap">健康状态</th>
                      <th className="py-2.5 pl-3 font-medium whitespace-nowrap text-right">计划完工</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {projects.map((p) => {
                      const pTasks = workItems.filter((w) => w.projectId === p.id && w.status !== '已取消');
                      const doneCnt = pTasks.filter((w) => w.status === '已完成').length;
                      const blockedCnt = pTasks.filter((w) => w.status === '阻塞').length;
                      const overdueCnt = pTasks.filter(
                        (w) => w.status !== '已完成' && w.dueDate && isOverdue(w, today)
                      ).length;
                      const pct = pTasks.length > 0 ? Math.round((doneCnt / pTasks.length) * 100) : 0;
                      return (
                        <tr
                          key={p.id}
                          onClick={() => navigate('projects', { projectId: p.id })}
                          className="hover:bg-slate-50 cursor-pointer transition-colors"
                        >
                          <td className="py-3 pr-3 font-medium text-slate-900">{p.name}</td>
                          <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                            {userNameById.get(p.ownerId) || '待指定'}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2.5">
                              <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-blue-700 rounded-full transition-[width]"
                                  style={{ width: `${Math.max(4, pct)}%` }}
                                />
                              </div>
                              <span className="font-semibold text-slate-800 tabular-nums">
                                {pct}% ({doneCnt}/{pTasks.length})
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap tabular-nums">
                            {blockedCnt > 0 ? (
                              <span className="font-semibold text-red-700">阻塞 {blockedCnt} 项</span>
                            ) : overdueCnt > 0 ? (
                              <span className="font-medium text-amber-700">超期 {overdueCnt} 项</span>
                            ) : (
                              <span className="font-medium text-emerald-700">推进正常</span>
                            )}
                          </td>
                          <td className="py-3 pl-3 text-right text-slate-600 tabular-nums whitespace-nowrap">
                            {p.endDate || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 5. Right-Side In-Place Executive Action Drawer (Continuous Queue Clearing) */}
      <NativeDialog
        open={Boolean(activeItem)}
        onClose={() => setActiveItemId(null)}
        variant="drawer-right"
        closedBy="any"
        backdropTone="subtle"
        ariaLabel="事项详情与快捷批示抽屉"
        className="max-w-[580px]"
      >
        {activeItem && (
          <div className="relative w-full h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col">
            {/* Drawer Header */}
            <div className="px-6 py-4 border-b border-slate-200 bg-white shrink-0 flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span
                    className={`font-semibold ${
                      activeItem.category === 'approval'
                        ? 'text-blue-700'
                        : activeItem.category === 'alert'
                          ? 'text-red-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {activeItem.badgeLabel}
                  </span>
                  {activeItemIndex >= 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-500 tabular-nums">
                        第 {activeItemIndex + 1} / 共 {visibleActionItems.length} 项
                      </span>
                    </>
                  )}
                  {activeItem.priority && <PriorityBadge priority={activeItem.priority} />}
                </div>
                <h2 className="text-base font-semibold text-slate-900 leading-snug">
                  {activeItem.title}
                </h2>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {activeItemIndex >= 0 && visibleActionItems.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={activeItemIndex <= 0}
                      onClick={() => {
                        if (activeItemIndex > 0) openItemDrawer(visibleActionItems[activeItemIndex - 1]);
                      }}
                      aria-label="上一项"
                      title="上一项"
                      className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent rounded-md transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={activeItemIndex >= visibleActionItems.length - 1}
                      onClick={() => {
                        if (activeItemIndex < visibleActionItems.length - 1) {
                          openItemDrawer(visibleActionItems[activeItemIndex + 1]);
                        }
                      }}
                      aria-label="下一项"
                      title="下一项"
                      className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent rounded-md transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setActiveItemId(null)}
                  aria-label="关闭抽屉"
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md transition-colors ml-1"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {/* Key Fact Grid (Max 4 core executive facts) */}
              <div className="grid grid-cols-2 gap-3 rounded-md bg-slate-50 border border-slate-200/80 p-3.5 text-[13px]">
                <div>
                  <div className="text-slate-500">责任人</div>
                  <div className="font-semibold text-slate-900 mt-0.5">{activeItem.ownerName}</div>
                </div>
                <div>
                  <div className="text-slate-500">来源渠道</div>
                  <div className="font-medium text-slate-800 mt-0.5">{activeItem.sourceSystem}</div>
                </div>
                <div>
                  <div className="text-slate-500">时间节点</div>
                  <div
                    className={`font-medium mt-0.5 tabular-nums ${
                      activeItem.category === 'alert' ? 'text-red-700' : 'text-slate-800'
                    }`}
                  >
                    {activeItem.dateLabel || '待定'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">关联项目</div>
                  <div className="font-medium text-slate-800 mt-0.5 truncate">
                    {activeItem.projectName || '暂未关联'}
                  </div>
                </div>
              </div>

              {/* A. Approval Context */}
              {activeItem.category === 'approval' && activeItem.approvalMeta && (() => {
                const targetKey = activeItem.id.replace(/^approval:/, '');
                const agentVerdict = preReviewMap[targetKey];
                return (
                <div className="space-y-4">
                  {agentVerdict && (
                    <div
                      className={`rounded-md border p-3.5 text-[13px] space-y-1 ${
                        agentVerdict.decision === 'suggest_approve'
                          ? 'bg-emerald-50/60 border-emerald-200'
                          : agentVerdict.decision === 'suggest_reject'
                            ? 'bg-red-50/60 border-red-200'
                            : 'bg-amber-50/60 border-amber-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          我的审批代理预审：
                          <span
                            className={
                              agentVerdict.decision === 'suggest_approve'
                                ? 'text-emerald-700'
                                : agentVerdict.decision === 'suggest_reject'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }
                          >
                            {agentVerdict.decision === 'suggest_approve'
                              ? '建议通过'
                              : agentVerdict.decision === 'suggest_reject'
                                ? '建议退回'
                                : '必须亲审'}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setDrawerDistillSeed({
                              title: activeItem.title,
                              targetKind: activeItem.approvalMeta!.kind,
                              sourceSystem: activeItem.sourceSystem,
                              priority: activeItem.priority,
                              evidenceCount: activeWorkItemEvidence.length,
                              suggestedDecision: agentVerdict.decision,
                              suggestedNote: noteInput.trim() || agentVerdict.suggestedNote,
                            })
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline shrink-0"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>沉淀新规则</span>
                        </button>
                      </div>
                      <p className="text-slate-700 leading-relaxed">{agentVerdict.reason}</p>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[13px] font-semibold text-slate-800">审批核验要点</div>
                    <div className="rounded-md border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                      {activeItem.approvalMeta.detailText}
                    </div>
                  </div>

                  {activeWorkItemEvidence.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800">
                        已提交交付佐证（{activeWorkItemEvidence.length} 份）
                      </div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-md bg-white">
                        {activeWorkItemEvidence.map((ev) => (
                          <div key={ev.id} className="px-3.5 py-2.5 text-[13px] space-y-0.5">
                            <div className="font-medium text-slate-900">{ev.title}</div>
                            <div className="text-slate-600 line-clamp-2">{ev.summary}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeItem.approvalMeta.canDirectDecide && (
                    <div className="space-y-1.5">
                      <label htmlFor="exec-approval-note" className="block text-[13px] font-semibold text-slate-800">
                        批示意见（选填）
                      </label>
                      <textarea
                        id="exec-approval-note"
                        rows={2}
                        value={noteInput}
                        onChange={(e) => setNoteInput(e.target.value)}
                        placeholder="可输入同意备注或退回修改要求..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
                );
              })()}

              {/* B. Red-Light Supervision Context */}
              {activeItem.category === 'alert' && activeItem.workItem && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-semibold text-slate-800">任务目标与现状</span>
                    <StatusBadge status={activeItem.workItem.status} />
                  </div>
                  <div className="rounded-md border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed space-y-2">
                    <p>{activeItem.workItem.objective || '暂无详细目标说明'}</p>
                    {activeItem.workItem.acceptanceCriteria && (
                      <div className="pt-2 border-t border-slate-100 text-[13px] text-slate-600">
                        <span className="font-medium text-slate-800">交付标准：</span>
                        {activeItem.workItem.acceptanceCriteria}
                      </div>
                    )}
                  </div>

                  {activeItem.workItem.comments.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800">最近进展与督办记录</div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-md bg-slate-50/50">
                        {activeItem.workItem.comments.slice(-3).toReversed().map((c) => (
                          <div key={c.id} className="px-3.5 py-2.5 text-[13px] space-y-0.5">
                            <div className="flex items-center justify-between text-slate-500">
                              <span className="font-medium text-slate-800">
                                {userNameById.get(c.authorId) || '系统记录'}
                              </span>
                              <span className="tabular-nums">{c.createdAt.slice(5, 16)}</span>
                            </div>
                            <p className="text-slate-700 leading-relaxed">{c.content}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label htmlFor="exec-nudge-note" className="block text-[13px] font-semibold text-slate-800">
                      领导批示 / 督办指令
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_INSTRUCTIONS.map((phrase) => (
                        <button
                          key={phrase}
                          type="button"
                          onClick={() => setNoteInput(phrase)}
                          className="text-left px-2.5 py-1 text-[13px] text-slate-600 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 rounded transition-colors"
                        >
                          {phrase}
                        </button>
                      ))}
                    </div>
                    <textarea
                      id="exec-nudge-note"
                      rows={3}
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="输入具体督办要求，发送后将立即记入任务动态并提醒责任人..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {/* C. Pending Signal / Meeting Decision Context */}
              {activeItem.category === 'decision' && activeItem.signal && (
                <div className="space-y-4">
                  <div className="rounded-md bg-blue-50/60 border border-blue-100 p-3.5 space-y-1 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-blue-950">
                        智能研判：{activeItem.signal.aiRecognizedIntent}
                      </span>
                      <span className="text-blue-700 font-medium">
                        建议：{activeItem.signal.aiSuggestedAction}
                      </span>
                    </div>
                    <p className="text-slate-700 leading-relaxed">{activeItem.signal.aiReasoning}</p>
                  </div>

                  {activeItem.signal.extractedDrafts && activeItem.signal.extractedDrafts.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800 tabular-nums">
                        已识别行动项预览（{activeItem.signal.extractedDrafts.length} 条）
                      </div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-md bg-white">
                        {activeItem.signal.extractedDrafts.slice(0, 5).map((d, idx) => (
                          <div key={idx} className="px-3.5 py-2.5 text-[13px] flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-900 truncate">
                              {idx + 1}. {d.title || '待命名事项'}
                            </span>
                            <span className="text-slate-500 shrink-0">
                              {d.ownerId ? userNameById.get(d.ownerId) || '已指定' : '待指定责任人'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <details className="group rounded-md border border-slate-200 bg-slate-50/50">
                    <summary className="list-none cursor-pointer px-3.5 py-2.5 flex items-center justify-between text-[13px] font-medium text-slate-700 select-none">
                      <span>查看原始纪要 / 消息全文</span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="px-3.5 pb-3.5 pt-1 text-sm text-slate-700 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto border-t border-slate-200/70">
                      {activeItem.signal.rawContent}
                    </div>
                  </details>

                  {/* Executive Delegation: Hand off form-filling to an owner */}
                  <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
                      <UserCheck className="w-4 h-4 text-blue-700" />
                      <span>一键转派负责人补齐要素并落地</span>
                    </div>
                    <select
                      value={transferReviewerId}
                      onChange={(e) => setTransferReviewerId(e.target.value)}
                      aria-label="选择转派负责人"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {u.title}
                        </option>
                      ))}
                    </select>
                    <input
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                      placeholder="批示说明（选填，例如：请本周内补齐排期并下发执行）"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                    />
                    <button
                      type="button"
                      disabled={actingKey === activeItem.id || !transferReviewerId}
                      onClick={() => void handleTransferSignal(activeItem.signal!)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>{actingKey === activeItem.id ? '正在转派...' : '确认转交该负责人处理'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* D. Pending Confirmation Work Item (Missing 7 elements) */}
              {activeItem.category === 'decision' && !activeItem.signal && activeItem.workItem && (
                <div className="space-y-3">
                  <div className="rounded-md bg-amber-50 border border-amber-200/80 p-3.5 text-[13px] text-amber-900 leading-relaxed">
                    该任务尚处于「待确认」状态，存在未明确的核心要素（如责任人、截止日期或交付标准）。您可前往任务页直接补全，或下发批示要求责任人补充。
                  </div>
                  <div className="rounded-md border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed">
                    {activeItem.workItem.objective || '暂未填写目标说明'}
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Drawer Footer */}
            <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/90 shrink-0 flex flex-wrap items-center justify-between gap-2">
              {activeItem.category === 'approval' && activeItem.approvalMeta && (
                <>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={activeItem.approvalMeta.onOpenTarget}
                      className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
                    >
                      <span>查看完整详情</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerDistillSeed({
                          title: activeItem.title,
                          targetKind: activeItem.approvalMeta!.kind,
                          sourceSystem: activeItem.sourceSystem,
                          priority: activeItem.priority,
                          evidenceCount: activeWorkItemEvidence.length,
                          suggestedDecision: 'suggest_approve',
                          suggestedNote: noteInput.trim() || undefined,
                        })
                      }
                      className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>沉淀为规则</span>
                    </button>
                  </div>
                  {activeItem.approvalMeta.canDirectDecide ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={actingKey === activeItem.id}
                        onClick={() => void handleQuickApprove(activeItem, false, noteInput)}
                        className="inline-flex items-center gap-1 px-3.5 py-2 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-md transition-colors"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>退回驳回</span>
                      </button>
                      <button
                        type="button"
                        disabled={actingKey === activeItem.id}
                        onClick={() => void handleQuickApprove(activeItem, true, noteInput)}
                        className="inline-flex items-center gap-1 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{actingKey === activeItem.id ? '提交中...' : '批准通过'}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={activeItem.approvalMeta.onOpenTarget}
                      className="inline-flex items-center gap-1 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                    >
                      <span>前往核验立项</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}

              {activeItem.category === 'alert' && activeItem.workItem && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const id = activeItem.workItem!.id;
                      setActiveItemId(null);
                      navigate('workitems', { workItemId: id });
                    }}
                    className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
                  >
                    <span>查看完整任务</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={actingKey === activeItem.id}
                    onClick={() => void handleNudgeWorkItem(activeItem.workItem!, noteInput)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{actingKey === activeItem.id ? '发送中...' : '发送督办催办'}</span>
                  </button>
                </>
              )}

              {activeItem.category === 'decision' && activeItem.signal && (
                <>
                  <button
                    type="button"
                    disabled={actingKey === activeItem.id}
                    onClick={() => void handleIgnoreSignal(activeItem.signal!)}
                    className="px-3 py-2 text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded-md transition-colors"
                  >
                    标记无需处理
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const sigId = activeItem.signal!.id;
                      setActiveItemId(null);
                      navigate('inbox', { signalId: sigId });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-md transition-colors"
                  >
                    <span>前往拆单下发</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}

              {activeItem.category === 'decision' && !activeItem.signal && activeItem.workItem && (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveItemId(null)}
                    className="px-3 py-2 text-[13px] text-slate-600 hover:text-slate-900 rounded-md"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = activeItem.workItem!.id;
                      setActiveItemId(null);
                      navigate('workitems', { workItemId: id });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                  >
                    <span>前往补全要素</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </NativeDialog>

      <DistillApprovalRuleDialog
        open={Boolean(drawerDistillSeed)}
        seed={drawerDistillSeed}
        onClose={() => setDrawerDistillSeed(null)}
        onSaved={() => {
          void refreshPreReviewSilent();
        }}
      />
    </div>
  );
}
