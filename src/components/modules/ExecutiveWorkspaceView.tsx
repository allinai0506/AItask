import {
  AlertTriangle,
  ArrowRight,
  BellRing,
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
  Sparkles,
  UserCheck,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { apiRequest } from '../../services/apiClient';
import { DemoPackId, useAppStore } from '../../store/useAppStore';
import {
  PersonalApprovalPreReviewItem,
  PersonalApprovalPreReviewResponse,
  Priority,
  Signal,
  WorkItem,
} from '../../types/domain';
import { getTodayStr, isOverdue } from '../../utils/metrics';
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';
import { DistillApprovalRuleDialog, DistillSeedItem } from './PersonalApprovalAgentPanel';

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
  '请今日下班前同步卡点原因与预计闭环时间',
  '此项为重点优先事项，请加急协调推进',
  '如有跨部门阻塞，请立即上报需要协调的资源',
];

const QUICK_GOAL_SUGGESTIONS = [
  {
    label: '本月采购与合同全面体检',
    prompt:
      '帮我检查一下本月所有正在执行的采购项目，找出存在合同风险、付款异常和进度延期的项目，并给我一份带证据依据的处理建议和待批整改动作。',
  },
  {
    label: '排查当前逾期阻塞与未落地信号',
    prompt:
      '跨系统排查当前所有逾期、阻塞任务以及外部系统尚未转化为待办的紧急信号，找出卡点原因并准备督办与整改动作。',
  },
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

function getCategoryTextTone(category: ExecutiveActionItem['category']): string {
  if (category === 'approval') return 'text-blue-700';
  if (category === 'alert') return 'text-red-700';
  return 'text-amber-700';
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
    setPendingGoalPrompt,
    showToast,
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
      setPendingGoalPrompt: s.setPendingGoalPrompt,
      showToast: s.showToast,
      acceptWorkItem: s.acceptWorkItem,
      approveExecutionStep: s.approveExecutionStep,
      decideWorkflowApproval: s.decideWorkflowApproval,
      addWorkItemComment: s.addWorkItemComment,
      transferSignalToHuman: s.transferSignalToHuman,
      ignoreSignal: s.ignoreSignal,
    }))
  );

  const [categoryFilter, setCategoryFilter] = useState<ActionCategory>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('全部');
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [showSolarGantt, setShowSolarGantt] = useState(false);

  // Focus card & inline action state
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [inlineNote, setInlineNote] = useState('');
  const [inlineTransferOwnerId, setInlineTransferOwnerId] = useState('');
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [quickGoalInput, setQuickGoalInput] = useState('');

  // Deep inspection drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerNote, setDrawerNote] = useState('');
  const [drawerTransferReviewerId, setDrawerTransferReviewerId] = useState('');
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

  // Build unified prioritized executive queue (Approvals -> Red-Light Alerts -> Pending Decisions)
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
        urgencyRank: wi.priority === 'P0' ? 8 : 10,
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
            setDrawerOpen(false);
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
              setDrawerOpen(false);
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
            setDrawerOpen(false);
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
            setDrawerOpen(false);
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
            setDrawerOpen(false);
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
        badgeLabel: blocked ? '阻塞卡点' : `超期 ${overdueDays} 天`,
        title: wi.title,
        subtitle: wi.objective || '当前推进受阻或超出计划节点，需重点督办协调',
        sourceSystem: wi.sourceSystem || '内部任务',
        ownerName: wi.ownerId ? userNameById.get(wi.ownerId) || '待指定' : '待指定',
        projectName: wi.projectId ? projectNameById.get(wi.projectId) || '' : '',
        dateLabel: wi.dueDate ? `截止 ${wi.dueDate}` : '未设截止日',
        priority: wi.priority,
        urgencyRank: blocked ? (wi.priority === 'P0' ? 9 : 20) : 25,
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
        badgeLabel: draftCount > 1 ? `拆出 ${draftCount} 项待办` : '待拍板消息',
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

    // 8. Work items staged as '待确认' (missing 7 elements)
    for (const wi of workItems) {
      if (wi.status !== '待确认') continue;
      if (list.some((i) => i.id === `alert:${wi.id}`)) continue;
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

  const preReviewSummary = useMemo(() => {
    let suggestApprove = 0;
    let mustReview = 0;
    let suggestReject = 0;
    for (const item of allActionItems) {
      if (item.category !== 'approval') continue;
      const v = preReviewMap[item.id.replace(/^approval:/, '')];
      if (!v) continue;
      if (v.decision === 'suggest_approve') suggestApprove += 1;
      else if (v.decision === 'suggest_reject') suggestReject += 1;
      else mustReview += 1;
    }
    return { suggestApprove, mustReview, suggestReject, total: suggestApprove + mustReview + suggestReject };
  }, [allActionItems, preReviewMap]);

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

  // Portfolio progress & visual workload breakdown
  const portfolioStats = useMemo(() => {
    const valid = workItems.filter((w) => w.status !== '已取消');
    const done = valid.filter((w) => w.status === '已完成');
    const active = valid.filter((w) => w.status !== '已完成');
    const completionPct = valid.length > 0 ? Math.round((done.length / valid.length) * 100) : 0;

    // Project progress list (sorted by risk / active volume)
    const projectRows = projects
      .map((p) => {
        const pTasks = valid.filter((w) => w.projectId === p.id);
        const doneCnt = pTasks.filter((w) => w.status === '已完成').length;
        const blockedCnt = pTasks.filter((w) => w.status === '阻塞').length;
        const overdueCnt = pTasks.filter(
          (w) => w.status !== '已完成' && w.dueDate && isOverdue(w, today)
        ).length;
        const pct = pTasks.length > 0 ? Math.round((doneCnt / pTasks.length) * 100) : 0;
        return {
          id: p.id,
          name: p.name,
          ownerName: userNameById.get(p.ownerId) || '待指定',
          endDate: p.endDate || '—',
          total: pTasks.length,
          done: doneCnt,
          blocked: blockedCnt,
          overdue: overdueCnt,
          pct,
        };
      })
      .toSorted((a, b) => {
        const riskA = a.blocked * 10 + a.overdue * 5;
        const riskB = b.blocked * 10 + b.overdue * 5;
        if (riskB !== riskA) return riskB - riskA;
        return b.total - a.total;
      });

    // Team active load list (top 4)
    const loadMap = new Map<string, { active: number; risk: number }>();
    for (const w of active) {
      if (!w.ownerId) continue;
      const cur = loadMap.get(w.ownerId) || { active: 0, risk: 0 };
      cur.active += 1;
      if (w.status === '阻塞' || (w.dueDate && isOverdue(w, today))) {
        cur.risk += 1;
      }
      loadMap.set(w.ownerId, cur);
    }
    const teamLoads = Array.from(loadMap.entries())
      .map(([uid, stats]) => ({
        userId: uid,
        name: userNameById.get(uid) || '成员',
        active: stats.active,
        risk: stats.risk,
      }))
      .toSorted((a, b) => b.active - a.active || b.risk - a.risk)
      .slice(0, 4);
    const maxLoad = Math.max(1, ...teamLoads.map((t) => t.active));

    return {
      totalValid: valid.length,
      doneCount: done.length,
      activeCount: active.length,
      completionPct,
      projectRows,
      teamLoads,
      maxLoad,
    };
  }, [workItems, projects, today, userNameById]);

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

  // Always keep a valid focused item in the Hero Focus Decision Card
  const focusedIndex = useMemo(() => {
    if (visibleActionItems.length === 0) return -1;
    if (focusedItemId) {
      const idx = visibleActionItems.findIndex((i) => i.id === focusedItemId);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [visibleActionItems, focusedItemId]);

  const focusedItem: ExecutiveActionItem | null =
    focusedIndex >= 0 ? visibleActionItems[focusedIndex] : null;

  // Keep transfer owner default synced with focused signal
  useEffect(() => {
    if (!focusedItem) return;
    const defaultOwner =
      focusedItem.signal?.assignedReviewerId ||
      users.find((u) => u.id !== currentUserId)?.id ||
      users[0]?.id ||
      '';
    setInlineTransferOwnerId(defaultOwner);
    setInlineNote('');
  }, [focusedItem?.id, users, currentUserId]);

  const focusedEvidence = useMemo(() => {
    if (!focusedItem?.workItem) return [];
    return evidence.filter((e) => e.relatedWorkItemId === focusedItem.workItem?.id).slice(0, 4);
  }, [focusedItem, evidence]);

  const focusedPreReview = useMemo(() => {
    if (!focusedItem || focusedItem.category !== 'approval') return null;
    return preReviewMap[focusedItem.id.replace(/^approval:/, '')] || null;
  }, [focusedItem, preReviewMap]);

  const selectFocusItem = (item: ExecutiveActionItem) => {
    setFocusedItemId(item.id);
    setInlineNote('');
  };

  const openDeepDrawer = (item: ExecutiveActionItem) => {
    setFocusedItemId(item.id);
    setDrawerNote(inlineNote);
    setDrawerTransferReviewerId(
      item.signal?.assignedReviewerId ||
        inlineTransferOwnerId ||
        users.find((u) => u.id !== currentUserId)?.id ||
        users[0]?.id ||
        ''
    );
    setDrawerOpen(true);
  };

  const advanceFocusAfterAction = (completedId: string) => {
    const idx = visibleActionItems.findIndex((i) => i.id === completedId);
    const nextItem =
      idx >= 0 && idx + 1 < visibleActionItems.length
        ? visibleActionItems[idx + 1]
        : idx > 0
          ? visibleActionItems[idx - 1]
          : null;
    setInlineNote('');
    setDrawerNote('');
    setFocusedItemId(nextItem ? nextItem.id : null);
    if (!nextItem) setDrawerOpen(false);
  };

  const handleQuickApprove = async (item: ExecutiveActionItem, approve: boolean, customNote?: string) => {
    if (!item.approvalMeta) return;
    const handler = approve ? item.approvalMeta.onApprove : item.approvalMeta.onReject;
    if (!handler) return;
    setActingKey(item.id);
    try {
      await handler((customNote ?? '').trim());
      advanceFocusAfterAction(item.id);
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
      setInlineNote('');
      setDrawerNote('');
      if (focusedIndex >= 0 && focusedIndex + 1 < visibleActionItems.length) {
        setFocusedItemId(visibleActionItems[focusedIndex + 1].id);
      }
    } finally {
      setActingKey(null);
    }
  };

  const handleTransferSignal = async (sig: Signal, reviewerId: string, customNote?: string) => {
    if (!reviewerId) return;
    const key = `decision:sig:${sig.id}`;
    setActingKey(key);
    try {
      const targetName = userNameById.get(reviewerId) || '负责人';
      await transferSignalToHuman(
        sig.id,
        reviewerId,
        (customNote ?? '').trim() || `请${targetName}尽快核验补齐任务要素并推进落地`
      );
      showToast(`已转交 ${targetName} 处理`, 'success');
      advanceFocusAfterAction(key);
    } finally {
      setActingKey(null);
    }
  };

  const handleIgnoreSignal = async (sig: Signal, customNote?: string) => {
    const key = `decision:sig:${sig.id}`;
    setActingKey(key);
    try {
      await ignoreSignal(sig.id, (customNote ?? '').trim() || '经领导确认暂无需转为正式任务');
      advanceFocusAfterAction(key);
    } finally {
      setActingKey(null);
    }
  };

  const handleDispatchQuickGoal = (e: FormEvent) => {
    e.preventDefault();
    const prompt = quickGoalInput.trim();
    if (!prompt) {
      navigate('goalagent');
      return;
    }
    setPendingGoalPrompt(prompt);
    setQuickGoalInput('');
    navigate('goalagent');
  };

  const queueSlice = queueExpanded ? visibleActionItems : visibleActionItems.slice(0, 6);

  return (
    <div className="space-y-6">
      {/* 1. Calm Executive Header (Single-Row, Zero Clutter) */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-[22px] font-bold tracking-[-0.025em] text-[#0D306F]">
            {getTimeGreeting()}，{currentUser?.name || '管理者'}
          </h1>
          <p className="text-[13px] text-slate-500 tabular-nums">
            {formatChineseDate(today)} ·{' '}
            {allActionItems.length > 0
              ? `优先为您排定了 ${allActionItems.length} 项待决焦点，逐项拍板即可清零`
              : '今日高优审批与异常卡点均已清零，可聚焦中长期项目推进'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canDeployDemoPack && (
            <select
              aria-label="切换行业场景"
              disabled={deployingDemoPack}
              value={isSolarPvActive ? 'solar_pv_ci' : 'enterprise_general'}
              onChange={(e) => void onDeployDemoPack(e.target.value as DemoPackId)}
              className="px-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-700 text-[13px] font-medium focus:outline-none focus:ring-2 focus:ring-blue-700 disabled:opacity-50"
            >
              <option value="solar_pv_ci">行业场景：工商业光伏电站</option>
              <option value="enterprise_general">行业场景：通用企业协同</option>
            </select>
          )}
          <button
            type="button"
            onClick={() => navigate('inbox')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <FileUp className="w-4 h-4 text-blue-700 shrink-0" />
            <span>上传会议纪要</span>
          </button>
        </div>
      </div>

      {/* 2. Compact 4-Indicator Executive Pulse Bar (Visual, Non-Redundant, Click-to-Focus) */}
      <section
        aria-label="核心经营脉搏"
        className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 bg-white border border-slate-200 rounded-xl overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setCategoryFilter(categoryFilter === 'approval' ? 'all' : 'approval')}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            categoryFilter === 'approval' ? 'bg-blue-50/50' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>待批放行</span>
            <ClipboardCheck className="w-4 h-4 text-blue-700 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span
              className={`text-[26px] leading-none font-bold tabular-nums ${
                approvalCount > 0 ? 'text-blue-700' : 'text-emerald-700'
              }`}
            >
              {approvalCount}
            </span>
            <span className="text-[13px] text-slate-500 truncate tabular-nums">
              {approvalCount === 0
                ? '已清零'
                : preReviewSummary.total > 0
                  ? `建议过 ${preReviewSummary.suggestApprove} · 亲审 ${preReviewSummary.mustReview}`
                  : '项待签批'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setCategoryFilter(categoryFilter === 'alert' ? 'all' : 'alert')}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            categoryFilter === 'alert' ? 'bg-red-50/45' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>红灯督办</span>
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span
              className={`text-[26px] leading-none font-bold tabular-nums ${
                alertCount > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {alertCount}
            </span>
            <span className="text-[13px] text-slate-500 truncate tabular-nums">
              {alertCount > 0 ? `阻塞 ${blockedCount} · 超期 ${overdueCount}` : '无异常卡点'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setCategoryFilter(categoryFilter === 'decision' ? 'all' : 'decision')}
          className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
            categoryFilter === 'decision' ? 'bg-amber-50/45' : ''
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>会议与待拍板</span>
            <Inbox className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span
              className={`text-[26px] leading-none font-bold tabular-nums ${
                decisionCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {decisionCount}
            </span>
            <span className="text-[13px] text-slate-500 truncate">
              {decisionCount > 0 ? '条待确认转派' : '全部已处置'}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('projects')}
          className="px-5 py-4 text-left transition-colors hover:bg-slate-50"
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-slate-500">
            <span>项目整体完工</span>
            <FolderKanban className="w-4 h-4 text-slate-500 shrink-0" />
          </div>
          <div className="mt-2 flex items-center gap-3">
            <span className="text-[26px] leading-none font-bold tabular-nums text-slate-900">
              {portfolioStats.completionPct}%
            </span>
            <div className="flex-1 min-w-0 space-y-1">
              <div className="h-1.5 w-full bg-[#E8EFF8] rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#21569E] to-[#123E82] rounded-full transition-[width]"
                  style={{ width: `${Math.max(portfolioStats.completionPct > 0 ? 6 : 0, portfolioStats.completionPct)}%` }}
                />
              </div>
              <div className="text-[13px] text-slate-500 tabular-nums truncate">
                {portfolioStats.doneCount}/{portfolioStats.totalValid} 项 · {projects.length} 个项目
              </div>
            </div>
          </div>
        </button>
      </section>

      {/* 3. Asymmetric 12-Column Executive Operating Cockpit */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT PRIMARY ZONE (8 Cols): Focus Decision Stage + Scannable Queue */}
        <div className="xl:col-span-8 space-y-5 min-w-0">
          {/* A. Hero Focus Decision Card — Single Undisputed Focal Anchor */}
          <section
            aria-label="当前聚焦待决事项"
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            {!focusedItem ? (
              <div className="px-6 py-14 text-center space-y-3">
                <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
                <div className="text-base font-semibold text-slate-900">当前筛选分组已全部清零</div>
                <p className="text-[13px] text-slate-500 max-w-md mx-auto">
                  暂时没有需要您立即拍板或督办的事项。您可以查看全盘项目推进节奏，或直接向 AI 智能体下达专项排查目标。
                </p>
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                  {categoryFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setCategoryFilter('all')}
                      className="px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors"
                    >
                      查看全部待办
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('goalagent')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>向 AI 智能体下达目标</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Focus Card Header Strip */}
                <div className="px-6 py-3.5 bg-slate-50/75 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                    <span className="font-semibold text-slate-500">当前焦点</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className={`font-semibold ${getCategoryTextTone(focusedItem.category)}`}>
                      {focusedItem.badgeLabel}
                    </span>
                    {focusedItem.priority && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <PriorityBadge priority={focusedItem.priority} />
                      </>
                    )}
                    {focusedPreReview && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={`font-semibold ${
                            focusedPreReview.decision === 'suggest_approve'
                              ? 'text-emerald-700'
                              : focusedPreReview.decision === 'suggest_reject'
                                ? 'text-red-700'
                                : 'text-amber-700'
                          }`}
                        >
                          AI 预审：
                          {focusedPreReview.decision === 'suggest_approve'
                            ? '建议通过'
                            : focusedPreReview.decision === 'suggest_reject'
                              ? '建议退回'
                              : '必须亲审'}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[13px] text-slate-500 tabular-nums mr-1">
                      {focusedIndex + 1} / {visibleActionItems.length}
                    </span>
                    <button
                      type="button"
                      disabled={focusedIndex <= 0}
                      onClick={() => {
                        if (focusedIndex > 0) selectFocusItem(visibleActionItems[focusedIndex - 1]);
                      }}
                      aria-label="上一条焦点"
                      className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-35 transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={focusedIndex >= visibleActionItems.length - 1}
                      onClick={() => {
                        if (focusedIndex < visibleActionItems.length - 1) {
                          selectFocusItem(visibleActionItems[focusedIndex + 1]);
                        }
                      }}
                      aria-label="下一条焦点"
                      className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-35 transition-colors"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Focus Card Body */}
                <div className="p-6 space-y-5">
                  <div className="space-y-2">
                    <h2 className="text-[19px] font-bold tracking-[-0.015em] text-slate-900 leading-snug">
                      {focusedItem.title}
                    </h2>
                    <p className="text-sm text-slate-600 leading-relaxed line-clamp-2">
                      {focusedItem.approvalMeta?.detailText || focusedItem.subtitle}
                    </p>
                  </div>

                  {/* Structured 4-Fact Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 px-4 py-3.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[13px]">
                    <div className="min-w-0">
                      <div className="text-slate-500">责任人</div>
                      <div className="font-semibold text-slate-900 mt-0.5 truncate">
                        {focusedItem.ownerName}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-slate-500">关联项目</div>
                      <div className="font-medium text-slate-800 mt-0.5 truncate">
                        {focusedItem.projectName || '暂未关联'}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-slate-500">来源渠道</div>
                      <div className="font-medium text-slate-800 mt-0.5 truncate">
                        {focusedItem.sourceSystem}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-slate-500">时间节点</div>
                      <div
                        className={`font-semibold mt-0.5 tabular-nums truncate ${
                          focusedItem.category === 'alert' ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {focusedItem.dateLabel || '待定'}
                      </div>
                    </div>
                  </div>

                  {/* Contextual AI Basis / Evidence Signal (Single Calm Callout) */}
                  {focusedPreReview ? (
                    <div
                      className={`px-4 py-3 rounded-lg border text-[13px] leading-relaxed flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                        focusedPreReview.decision === 'suggest_approve'
                          ? 'bg-emerald-50/55 border-emerald-200 text-emerald-950'
                          : focusedPreReview.decision === 'suggest_reject'
                            ? 'bg-red-50/55 border-red-200 text-red-950'
                            : 'bg-amber-50/55 border-amber-200 text-amber-950'
                      }`}
                    >
                      <span className="line-clamp-2">
                        <strong className="font-semibold">审批代理依据：</strong>
                        {focusedPreReview.reason}
                        {focusedEvidence.length > 0 && `（已附 ${focusedEvidence.length} 份交付佐证）`}
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate('approvalagent')}
                        className="text-[13px] font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
                      >
                        批量预审处理 →
                      </button>
                    </div>
                  ) : focusedEvidence.length > 0 ? (
                    <div className="px-4 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[13px] text-slate-700 flex items-center justify-between gap-2">
                      <span className="truncate">
                        已提交 <strong className="text-slate-900 tabular-nums">{focusedEvidence.length}</strong> 份交付佐证：{focusedEvidence[0].title}
                      </span>
                      <button
                        type="button"
                        onClick={() => openDeepDrawer(focusedItem)}
                        className="text-blue-700 font-medium hover:underline whitespace-nowrap shrink-0"
                      >
                        核验材料
                      </button>
                    </div>
                  ) : focusedItem.signal?.extractedDrafts && focusedItem.signal.extractedDrafts.length > 0 ? (
                    <div className="px-4 py-2.5 rounded-lg bg-blue-50/50 border border-blue-200/70 text-[13px] text-slate-700 flex items-center justify-between gap-2">
                      <span className="truncate">
                        AI 已拆出{' '}
                        <strong className="text-slate-900 tabular-nums">
                          {focusedItem.signal.extractedDrafts.length}
                        </strong>{' '}
                        条行动项：{focusedItem.signal.extractedDrafts[0]?.title || '待命名事项'}
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate('inbox', { signalId: focusedItem.signal!.id })}
                        className="text-blue-700 font-medium hover:underline whitespace-nowrap shrink-0"
                      >
                        前往逐条确认 →
                      </button>
                    </div>
                  ) : null}

                  {/* Direct 1-Click Executive Decision Controls */}
                  <div className="pt-2 border-t border-slate-100 space-y-3">
                    {focusedItem.category === 'approval' && focusedItem.approvalMeta && (
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        {focusedItem.approvalMeta.canDirectDecide ? (
                          <>
                            <input
                              value={inlineNote}
                              onChange={(e) => setInlineNote(e.target.value)}
                              placeholder="选填批示意见（直接点右侧按钮即可快速签批并切下一条）"
                              className="flex-1 min-w-0 px-3.5 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                            />
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={actingKey === focusedItem.id}
                                onClick={() => void handleQuickApprove(focusedItem, false, inlineNote)}
                                className="inline-flex items-center gap-1 px-3.5 py-2 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <XCircle className="w-4 h-4 shrink-0" />
                                <span>退回</span>
                              </button>
                              <button
                                type="button"
                                disabled={actingKey === focusedItem.id}
                                onClick={() => void handleQuickApprove(focusedItem, true, inlineNote)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-lg transition-colors whitespace-nowrap"
                              >
                                <Check className="w-4 h-4 shrink-0" />
                                <span>{actingKey === focusedItem.id ? '提交中...' : '批准放行'}</span>
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="w-full flex items-center justify-between gap-3">
                            <span className="text-[13px] text-slate-500">
                              需核验完整评估材料后正式立项
                            </span>
                            <button
                              type="button"
                              onClick={focusedItem.approvalMeta.onOpenTarget}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
                            >
                              <span>前往核验立项</span>
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {focusedItem.category === 'alert' && focusedItem.workItem && (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {QUICK_INSTRUCTIONS.map((phrase) => (
                            <button
                              key={phrase}
                              type="button"
                              onClick={() => setInlineNote(phrase)}
                              className={`px-2.5 py-1 text-[13px] rounded-md border transition-colors ${
                                inlineNote === phrase
                                  ? 'bg-blue-50 border-blue-200 text-blue-700 font-medium'
                                  : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {phrase}
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                          <input
                            value={inlineNote}
                            onChange={(e) => setInlineNote(e.target.value)}
                            placeholder="输入督办批示或点击上方常用指令，一键通知责任人..."
                            className="flex-1 min-w-0 px-3.5 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                          />
                          <button
                            type="button"
                            disabled={actingKey === focusedItem.id}
                            onClick={() => void handleNudgeWorkItem(focusedItem.workItem!, inlineNote)}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
                          >
                            <BellRing className="w-4 h-4 shrink-0" />
                            <span>{actingKey === focusedItem.id ? '发送中...' : '发送督办催办'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {focusedItem.category === 'decision' && focusedItem.signal && (
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        <select
                          value={inlineTransferOwnerId}
                          onChange={(e) => setInlineTransferOwnerId(e.target.value)}
                          aria-label="选择转交负责人"
                          className="sm:w-52 px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
                        >
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              转交：{u.name}（{u.title}）
                            </option>
                          ))}
                        </select>
                        <input
                          value={inlineNote}
                          onChange={(e) => setInlineNote(e.target.value)}
                          placeholder="选填批示说明..."
                          className="flex-1 min-w-0 px-3.5 py-2 text-[13px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                        />
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={actingKey === focusedItem.id}
                            onClick={() => void handleIgnoreSignal(focusedItem.signal!, inlineNote)}
                            className="px-3 py-2 text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
                          >
                            暂不处理
                          </button>
                          <button
                            type="button"
                            disabled={actingKey === focusedItem.id || !inlineTransferOwnerId}
                            onClick={() =>
                              void handleTransferSignal(
                                focusedItem.signal!,
                                inlineTransferOwnerId,
                                inlineNote
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <UserCheck className="w-4 h-4 shrink-0" />
                            <span>{actingKey === focusedItem.id ? '转交中...' : '一键转派'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {focusedItem.category === 'decision' && !focusedItem.signal && focusedItem.workItem && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[13px] text-amber-800">
                          该事项缺少必填要素（责任人、截止日期或交付标准），暂存待确认
                        </span>
                        <button
                          type="button"
                          onClick={() => navigate('workitems', { workItemId: focusedItem.workItem!.id })}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                        >
                          <span>前往补全要素</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[13px] pt-0.5">
                      <button
                        type="button"
                        onClick={() => openDeepDrawer(focusedItem)}
                        className="text-slate-500 hover:text-blue-700 font-medium inline-flex items-center gap-1 transition-colors"
                      >
                        <span>查看完整上下文、佐证材料与历史动态</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                      {focusedItem.category === 'approval' && focusedItem.approvalMeta && (
                        <button
                          type="button"
                          onClick={() =>
                            setDrawerDistillSeed({
                              title: focusedItem.title,
                              targetKind: focusedItem.approvalMeta!.kind,
                              sourceSystem: focusedItem.sourceSystem,
                              priority: focusedItem.priority,
                              evidenceCount: focusedEvidence.length,
                              suggestedDecision: focusedPreReview?.decision || 'suggest_approve',
                              suggestedNote: inlineNote.trim() || focusedPreReview?.suggestedNote,
                            })
                          }
                          className="text-slate-500 hover:text-blue-700 font-medium inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>沉淀为审批规则</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* B. Compact Single-Line Priority Queue (Click Any Row to Promote into Focus) */}
          <section
            aria-label="待办优先队列"
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'all', label: '全部焦点', count: allActionItems.length },
                    { id: 'approval', label: '待批', count: approvalCount },
                    { id: 'alert', label: '红灯', count: alertCount },
                    { id: 'decision', label: '待拍板', count: decisionCount },
                  ] as const
                ).map((f) => {
                  const active = categoryFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(f.id);
                        setFocusedItemId(null);
                      }}
                      className={`px-3 py-1.5 text-[13px] rounded-md transition-colors whitespace-nowrap tabular-nums ${
                        active
                          ? 'bg-[#21569E] text-white font-semibold shadow-xs'
                          : 'text-slate-600 hover:bg-[#E8EFF8] hover:text-[#0D306F] font-medium'
                      }`}
                    >
                      {f.label} {f.count}
                    </button>
                  );
                })}
              </div>

              <select
                value={sourceFilter}
                onChange={(e) => {
                  setSourceFilter(e.target.value);
                  setFocusedItemId(null);
                }}
                aria-label="按来源筛选"
                className="px-3 py-1.5 text-[13px] bg-slate-50 border border-slate-200 rounded-md text-slate-700"
              >
                <option value="全部">全部来源</option>
                {uniqueSources.map((src) => (
                  <option key={src} value={src}>
                    {src}
                  </option>
                ))}
              </select>
            </div>

            {visibleActionItems.length === 0 ? (
              <div className="px-5 py-8 text-center text-[13px] text-slate-500">
                当前条件下暂无待处理事项
              </div>
            ) : (
              <>
                <div className="divide-y divide-slate-100">
                  {queueSlice.map((item, idx) => {
                    const isFocused = focusedItem?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectFocusItem(item)}
                        className={`w-full px-5 py-3 flex items-center justify-between gap-4 text-left transition-colors ${
                          isFocused ? 'bg-blue-50/70' : 'bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <span className="text-[13px] tabular-nums text-slate-400 w-5 shrink-0">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span
                            className={`text-[13px] font-semibold w-24 shrink-0 truncate ${getCategoryTextTone(
                              item.category
                            )}`}
                          >
                            {item.badgeLabel}
                          </span>
                          <span
                            className={`text-sm truncate ${
                              isFocused ? 'font-semibold text-blue-950' : 'font-medium text-slate-900'
                            }`}
                          >
                            {item.title}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 text-[13px]">
                          <span className="hidden sm:inline text-slate-600">{item.ownerName}</span>
                          <span
                            className={`hidden md:inline tabular-nums ${
                              item.category === 'alert' ? 'text-red-700 font-medium' : 'text-slate-500'
                            }`}
                          >
                            {item.dateLabel}
                          </span>
                          {isFocused ? (
                            <span className="text-blue-700 font-semibold whitespace-nowrap">当前聚焦</span>
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400" />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {visibleActionItems.length > 6 && (
                  <div className="px-5 py-2.5 border-t border-slate-100 bg-slate-50/60 flex items-center justify-center">
                    <button
                      type="button"
                      onClick={() => setQueueExpanded((prev) => !prev)}
                      className="text-[13px] font-medium text-slate-600 hover:text-blue-700 transition-colors tabular-nums"
                    >
                      {queueExpanded
                        ? '收起队列'
                        : `展开全部 ${visibleActionItems.length} 项待办（还有 ${visibleActionItems.length - 6} 项）`}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        {/* RIGHT SITUATION RAIL (4 Cols): Visual Awareness & AI Command */}
        <aside aria-label="经营态势与快捷指挥" className="xl:col-span-4 space-y-5 min-w-0">
          {/* 1. Quick AI Goal Command */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-700 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-900">向 AI 智能体下达目标</h3>
              </div>
              <button
                type="button"
                onClick={() => navigate('goalagent')}
                className="text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                进入指挥台 →
              </button>
            </div>
            <form onSubmit={handleDispatchQuickGoal} className="flex items-center gap-2">
              <input
                value={quickGoalInput}
                onChange={(e) => setQuickGoalInput(e.target.value)}
                placeholder="输入经营目标，AI 跨系统排查..."
                className="flex-1 min-w-0 px-3 py-2 text-[13px] bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-700"
              />
              <button
                type="submit"
                className="px-3.5 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                下达
              </button>
            </form>
            <div className="space-y-1.5">
              {QUICK_GOAL_SUGGESTIONS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setPendingGoalPrompt(item.prompt);
                    navigate('goalagent');
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg bg-slate-50 hover:bg-blue-50/70 text-[13px] text-slate-700 hover:text-blue-700 flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="truncate">{item.label}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0 opacity-60" />
                </button>
              ))}
            </div>
          </section>

          {/* 2. Visual Project Progress Bars */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">重点项目进度</h3>
              <button
                type="button"
                onClick={() => navigate('projects')}
                className="text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                全部 {projects.length} 个 →
              </button>
            </div>

            {portfolioStats.projectRows.length === 0 ? (
              <div className="text-[13px] text-slate-500 py-4 text-center">暂无活跃项目</div>
            ) : (
              <div className="space-y-4">
                {portfolioStats.projectRows.slice(0, 4).map((p) => {
                  const barTone =
                    p.blocked > 0
                      ? 'bg-red-600'
                      : p.overdue > 0
                        ? 'bg-amber-500'
                        : p.pct >= 100
                          ? 'bg-[#0D9478]'
                          : 'bg-gradient-to-r from-[#21569E] to-[#123E82]';
                  const healthText =
                    p.blocked > 0
                      ? `阻塞 ${p.blocked} 项`
                      : p.overdue > 0
                        ? `超期 ${p.overdue} 项`
                        : '推进正常';
                  const healthColor =
                    p.blocked > 0
                      ? 'text-red-700 font-semibold'
                      : p.overdue > 0
                        ? 'text-amber-700 font-medium'
                        : 'text-emerald-700 font-medium';

                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => navigate('projects', { projectId: p.id })}
                      className="w-full text-left space-y-1.5 group"
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="font-semibold text-slate-900 group-hover:text-blue-700 truncate transition-colors">
                          {p.name}
                        </span>
                        <span className="font-bold text-slate-800 tabular-nums shrink-0">{p.pct}%</span>
                      </div>
                      <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-[width] ${barTone}`}
                          style={{ width: `${Math.max(p.pct > 0 ? 5 : 2, p.pct)}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[13px] text-slate-500 tabular-nums">
                        <span className="truncate">
                          {p.ownerName} · {p.done}/{p.total} 项
                        </span>
                        <span className={`shrink-0 ${healthColor}`}>{healthText}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {isSolarPvActive && solarGanttNode && (
              <div className="pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowSolarGantt((prev) => !prev)}
                  className="w-full py-2 px-3 rounded-lg bg-slate-50 hover:bg-slate-100 text-[13px] font-medium text-slate-700 transition-colors"
                >
                  {showSolarGantt ? '收起光伏电站进度甘特图' : '展开光伏电站全景甘特图'}
                </button>
              </div>
            )}
          </section>

          {/* 3. Visual Team Load Mini-Bars */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">成员在办负荷</h3>
              <button
                type="button"
                onClick={() => navigate('analytics')}
                className="text-[13px] font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                经营复盘 →
              </button>
            </div>

            {portfolioStats.teamLoads.length === 0 ? (
              <div className="text-[13px] text-slate-500 py-3 text-center">当前团队无在办负荷</div>
            ) : (
              <div className="space-y-3">
                {portfolioStats.teamLoads.map((m) => {
                  const pct = Math.round((m.active / portfolioStats.maxLoad) * 100);
                  return (
                    <button
                      key={m.userId}
                      type="button"
                      onClick={() => navigate('workitems', { filterOwnerId: m.userId })}
                      className="w-full text-left space-y-1 group"
                    >
                      <div className="flex items-center justify-between text-[13px] tabular-nums">
                        <span className="font-medium text-slate-800 group-hover:text-blue-700 transition-colors">
                          {m.name}
                        </span>
                        <span className="text-slate-600">
                          <strong className="text-slate-900">{m.active}</strong> 项在办
                          {m.risk > 0 && <span className="text-red-700 font-semibold ml-1.5">· {m.risk} 异常</span>}
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-[#E8EFF8] rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            m.risk > 0 ? 'bg-amber-500' : 'bg-gradient-to-r from-[#21569E] to-[#0D306F]'
                          }`}
                          style={{ width: `${Math.max(12, pct)}%` }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>

      {/* Optional Expandable Solar PV Gantt Section */}
      {isSolarPvActive && solarGanttNode && showSolarGantt && (
        <section className="bg-white border border-slate-200 rounded-xl p-5">{solarGanttNode}</section>
      )}

      {/* 4. Right-Side Deep Inspection Drawer (Full Evidence, History & Rule Distillation) */}
      <NativeDialog
        open={drawerOpen && Boolean(focusedItem)}
        onClose={() => setDrawerOpen(false)}
        variant="drawer-right"
        closedBy="any"
        backdropTone="subtle"
        ariaLabel="事项详情与快捷批示抽屉"
        className="max-w-[580px]"
      >
        {focusedItem && (
          <div className="relative w-full h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 bg-white shrink-0 flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className={`font-semibold ${getCategoryTextTone(focusedItem.category)}`}>
                    {focusedItem.badgeLabel}
                  </span>
                  {focusedIndex >= 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-500 tabular-nums">
                        第 {focusedIndex + 1} / 共 {visibleActionItems.length} 项
                      </span>
                    </>
                  )}
                  {focusedItem.priority && <PriorityBadge priority={focusedItem.priority} />}
                </div>
                <h2 className="text-base font-semibold text-slate-900 leading-snug">{focusedItem.title}</h2>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="关闭抽屉"
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 border border-slate-200/80 p-3.5 text-[13px]">
                <div>
                  <div className="text-slate-500">责任人</div>
                  <div className="font-semibold text-slate-900 mt-0.5">{focusedItem.ownerName}</div>
                </div>
                <div>
                  <div className="text-slate-500">来源渠道</div>
                  <div className="font-medium text-slate-800 mt-0.5">{focusedItem.sourceSystem}</div>
                </div>
                <div>
                  <div className="text-slate-500">时间节点</div>
                  <div
                    className={`font-medium mt-0.5 tabular-nums ${
                      focusedItem.category === 'alert' ? 'text-red-700' : 'text-slate-800'
                    }`}
                  >
                    {focusedItem.dateLabel || '待定'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">关联项目</div>
                  <div className="font-medium text-slate-800 mt-0.5 truncate">
                    {focusedItem.projectName || '暂未关联'}
                  </div>
                </div>
              </div>

              {focusedItem.category === 'approval' && focusedItem.approvalMeta && (
                <div className="space-y-4">
                  {focusedPreReview && (
                    <div
                      className={`rounded-lg border p-3.5 text-[13px] space-y-1 ${
                        focusedPreReview.decision === 'suggest_approve'
                          ? 'bg-emerald-50/60 border-emerald-200'
                          : focusedPreReview.decision === 'suggest_reject'
                            ? 'bg-red-50/60 border-red-200'
                            : 'bg-amber-50/60 border-amber-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          审批代理预审：
                          <span
                            className={
                              focusedPreReview.decision === 'suggest_approve'
                                ? 'text-emerald-700'
                                : focusedPreReview.decision === 'suggest_reject'
                                  ? 'text-red-700'
                                  : 'text-amber-700'
                            }
                          >
                            {focusedPreReview.decision === 'suggest_approve'
                              ? '建议通过'
                              : focusedPreReview.decision === 'suggest_reject'
                                ? '建议退回'
                                : '必须亲审'}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setDrawerDistillSeed({
                              title: focusedItem.title,
                              targetKind: focusedItem.approvalMeta!.kind,
                              sourceSystem: focusedItem.sourceSystem,
                              priority: focusedItem.priority,
                              evidenceCount: focusedEvidence.length,
                              suggestedDecision: focusedPreReview.decision,
                              suggestedNote: drawerNote.trim() || focusedPreReview.suggestedNote,
                            })
                          }
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline shrink-0"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>沉淀新规则</span>
                        </button>
                      </div>
                      <p className="text-slate-700 leading-relaxed">{focusedPreReview.reason}</p>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[13px] font-semibold text-slate-800">审批核验要点</div>
                    <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                      {focusedItem.approvalMeta.detailText}
                    </div>
                  </div>

                  {focusedEvidence.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800 tabular-nums">
                        已提交交付佐证（{focusedEvidence.length} 份）
                      </div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
                        {focusedEvidence.map((ev) => (
                          <div key={ev.id} className="px-3.5 py-2.5 text-[13px] space-y-0.5">
                            <div className="font-medium text-slate-900">{ev.title}</div>
                            <div className="text-slate-600 line-clamp-2">{ev.summary}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {focusedItem.approvalMeta.canDirectDecide && (
                    <div className="space-y-1.5">
                      <label htmlFor="exec-drawer-approval-note" className="block text-[13px] font-semibold text-slate-800">
                        批示意见（选填）
                      </label>
                      <textarea
                        id="exec-drawer-approval-note"
                        rows={2}
                        value={drawerNote}
                        onChange={(e) => setDrawerNote(e.target.value)}
                        placeholder="可输入同意备注或退回修改要求..."
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:border-blue-700 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              {focusedItem.category === 'alert' && focusedItem.workItem && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-semibold text-slate-800">任务目标与现状</span>
                    <StatusBadge status={focusedItem.workItem.status} />
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed space-y-2">
                    <p>{focusedItem.workItem.objective || '暂无详细目标说明'}</p>
                    {focusedItem.workItem.acceptanceCriteria && (
                      <div className="pt-2 border-t border-slate-100 text-[13px] text-slate-600">
                        <span className="font-medium text-slate-800">交付标准：</span>
                        {focusedItem.workItem.acceptanceCriteria}
                      </div>
                    )}
                  </div>

                  {focusedItem.workItem.comments.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800">最近进展与督办记录</div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/50">
                        {focusedItem.workItem.comments.slice(-3).toReversed().map((c) => (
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
                    <label htmlFor="exec-drawer-nudge-note" className="block text-[13px] font-semibold text-slate-800">
                      领导批示 / 督办指令
                    </label>
                    <textarea
                      id="exec-drawer-nudge-note"
                      rows={3}
                      value={drawerNote}
                      onChange={(e) => setDrawerNote(e.target.value)}
                      placeholder="输入具体督办要求，发送后将立即记入任务动态并提醒责任人..."
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:border-blue-700 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {focusedItem.category === 'decision' && focusedItem.signal && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-blue-50/60 border border-blue-100 p-3.5 space-y-1 text-[13px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-blue-950">
                        智能研判：{focusedItem.signal.aiRecognizedIntent}
                      </span>
                      <span className="text-blue-700 font-medium">
                        建议：{focusedItem.signal.aiSuggestedAction}
                      </span>
                    </div>
                    <p className="text-slate-700 leading-relaxed">{focusedItem.signal.aiReasoning}</p>
                  </div>

                  {focusedItem.signal.extractedDrafts && focusedItem.signal.extractedDrafts.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-800 tabular-nums">
                        已识别行动项预览（{focusedItem.signal.extractedDrafts.length} 条）
                      </div>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
                        {focusedItem.signal.extractedDrafts.slice(0, 5).map((d, idx) => (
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

                  <details className="group rounded-lg border border-slate-200 bg-slate-50/50">
                    <summary className="list-none cursor-pointer px-3.5 py-2.5 flex items-center justify-between text-[13px] font-medium text-slate-700 select-none">
                      <span>查看原始纪要 / 消息全文</span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="px-3.5 pb-3.5 pt-1 text-sm text-slate-700 whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto border-t border-slate-200/70">
                      {focusedItem.signal.rawContent}
                    </div>
                  </details>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-800">
                      <UserCheck className="w-4 h-4 text-blue-700" />
                      <span>一键转派负责人补齐要素并落地</span>
                    </div>
                    <select
                      value={drawerTransferReviewerId}
                      onChange={(e) => setDrawerTransferReviewerId(e.target.value)}
                      aria-label="选择转派负责人"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {u.title}
                        </option>
                      ))}
                    </select>
                    <input
                      value={drawerNote}
                      onChange={(e) => setDrawerNote(e.target.value)}
                      placeholder="批示说明（选填）"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    />
                    <button
                      type="button"
                      disabled={actingKey === focusedItem.id || !drawerTransferReviewerId}
                      onClick={() =>
                        void handleTransferSignal(focusedItem.signal!, drawerTransferReviewerId, drawerNote)
                      }
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>{actingKey === focusedItem.id ? '正在转派...' : '确认转交该负责人处理'}</span>
                    </button>
                  </div>
                </div>
              )}

              {focusedItem.category === 'decision' && !focusedItem.signal && focusedItem.workItem && (
                <div className="space-y-3">
                  <div className="rounded-lg bg-amber-50 border border-amber-200/80 p-3.5 text-[13px] text-amber-900 leading-relaxed">
                    该任务尚处于「待确认」状态，存在未明确的核心要素（如责任人、截止日期或交付标准）。您可前往任务页直接补全。
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed">
                    {focusedItem.workItem.objective || '暂未填写目标说明'}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/90 shrink-0 flex flex-wrap items-center justify-between gap-2">
              {focusedItem.category === 'approval' && focusedItem.approvalMeta && (
                <>
                  <button
                    type="button"
                    onClick={focusedItem.approvalMeta.onOpenTarget}
                    className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
                  >
                    <span>打开原业务页面</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  {focusedItem.approvalMeta.canDirectDecide ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={actingKey === focusedItem.id}
                        onClick={() => void handleQuickApprove(focusedItem, false, drawerNote)}
                        className="inline-flex items-center gap-1 px-3.5 py-2 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>退回驳回</span>
                      </button>
                      <button
                        type="button"
                        disabled={actingKey === focusedItem.id}
                        onClick={() => void handleQuickApprove(focusedItem, true, drawerNote)}
                        className="inline-flex items-center gap-1 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-lg transition-colors"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{actingKey === focusedItem.id ? '提交中...' : '批准通过'}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={focusedItem.approvalMeta.onOpenTarget}
                      className="inline-flex items-center gap-1 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
                    >
                      <span>前往核验立项</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}

              {focusedItem.category === 'alert' && focusedItem.workItem && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const id = focusedItem.workItem!.id;
                      setDrawerOpen(false);
                      navigate('workitems', { workItemId: id });
                    }}
                    className="text-[13px] font-medium text-slate-600 hover:text-blue-700 inline-flex items-center gap-1"
                  >
                    <span>查看完整任务</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={actingKey === focusedItem.id}
                    onClick={() => void handleNudgeWorkItem(focusedItem.workItem!, drawerNote)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-lg transition-colors"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{actingKey === focusedItem.id ? '发送中...' : '发送督办催办'}</span>
                  </button>
                </>
              )}

              {focusedItem.category === 'decision' && focusedItem.signal && (
                <>
                  <button
                    type="button"
                    disabled={actingKey === focusedItem.id}
                    onClick={() => void handleIgnoreSignal(focusedItem.signal!, drawerNote)}
                    className="px-3 py-2 text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors"
                  >
                    标记无需处理
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const sigId = focusedItem.signal!.id;
                      setDrawerOpen(false);
                      navigate('inbox', { signalId: sigId });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors"
                  >
                    <span>前往拆单下发</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}

              {focusedItem.category === 'decision' && !focusedItem.signal && focusedItem.workItem && (
                <>
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    className="px-3 py-2 text-[13px] text-slate-600 hover:text-slate-900 rounded-lg"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = focusedItem.workItem!.id;
                      setDrawerOpen(false);
                      navigate('workitems', { workItemId: id });
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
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
