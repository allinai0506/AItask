import {
  ArrowRight,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  FileUp,
  Inbox,
  Send,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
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
import { PriorityBadge } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, inputCls, KpiStrip, selectCls } from '../shared/ui';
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
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [transferReviewerId, setTransferReviewerId] = useState('');
  const [preReviewMap, setPreReviewMap] = useState<Record<string, PersonalApprovalPreReviewItem>>({});
  const [drawerDistillSeed, setDrawerDistillSeed] = useState<DistillSeedItem | null>(null);

  const syncPreReviewMap = useCallback((resp: PersonalApprovalPreReviewResponse) => {
    const next: Record<string, PersonalApprovalPreReviewItem> = {};
    for (const it of resp.items || []) next[it.targetKey] = it;
    setPreReviewMap(next);
  }, []);

  useEffect(() => {
    void apiRequest<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
      method: 'POST',
      body: { useAi: false, persistHits: false },
    })
      .then(syncPreReviewMap)
      .catch(() => {});
  }, [syncPreReviewMap, workItems.length, executions.length, workflowRuns.length]);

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

  const approvalCount = allActionItems.filter((i) => i.category === 'approval').length;
  const alertCount = allActionItems.filter((i) => i.category === 'alert').length;
  const decisionCount = allActionItems.filter((i) => i.category === 'decision').length;
  const validItems = workItems.filter((w) => w.status !== '已取消');
  const doneCount = validItems.filter((w) => w.status === '已完成').length;
  const completionPct = validItems.length > 0 ? Math.round((doneCount / validItems.length) * 100) : 0;

  const uniqueSources = useMemo(
    () => Array.from(new Set(allActionItems.map((i) => i.sourceSystem))).filter(Boolean),
    [allActionItems]
  );
  const visibleItems = allActionItems.filter(
    (i) => (categoryFilter === 'all' || i.category === categoryFilter) && (sourceFilter === '全部' || i.sourceSystem === sourceFilter)
  );
  const focusItem = visibleItems[0] || null;
  const queueItems = focusItem ? visibleItems.slice(1) : [];
  const activeItem = activeItemId ? allActionItems.find((i) => i.id === activeItemId) || null : null;

  const preReviewSummary = useMemo(() => {
    const vals = Object.values(preReviewMap);
    return {
      total: vals.length,
      approve: vals.filter((v) => v.decision === 'suggest_approve').length,
      reject: vals.filter((v) => v.decision === 'suggest_reject').length,
      review: vals.filter((v) => v.decision === 'must_review').length,
    };
  }, [preReviewMap]);

  const projectSummaries = useMemo(
    () =>
      projects.map((p) => {
        const pTasks = workItems.filter((w) => w.projectId === p.id && w.status !== '已取消');
        const pDone = pTasks.filter((w) => w.status === '已完成').length;
        const pBlocked = pTasks.filter((w) => w.status === '阻塞' || (Boolean(w.dueDate) && isOverdue(w, today) && w.status !== '已完成')).length;
        const pct = pTasks.length ? Math.round((pDone / pTasks.length) * 100) : 0;
        return { project: p, total: pTasks.length, done: pDone, blocked: pBlocked, pct };
      }),
    [projects, workItems, today]
  );

  const openDrawer = (item: ExecutiveActionItem) => {
    setActiveItemId(item.id);
    setNoteInput('');
    setTransferReviewerId(item.signal?.assignedReviewerId || users.find((u) => u.id !== currentUserId)?.id || users[0]?.id || '');
  };

  const runItemAction = async (key: string, fn: () => Promise<void>) => {
    setActingKey(key);
    try {
      await fn();
      if (activeItemId === key) setActiveItemId(null);
      setNoteInput('');
    } finally {
      setActingKey(null);
    }
  };

  const renderPrimaryQuickAction = (item: ExecutiveActionItem, compact = false) => {
    const isBusy = actingKey === item.id;
    if (item.category === 'approval' && item.approvalMeta?.canDirectDecide) {
      return (
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void runItemAction(item.id, () => item.approvalMeta!.onApprove!(''))}
          className={btnPrimary}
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
            void runItemAction(item.id, async () => {
              await addWorkItemComment(item.workItem!.id, '[领导督办批示] 请今日下班前同步卡点与预计闭环时间。');
              showToast('已下发督办批示', 'success');
            })
          }
          className={compact ? btnSecondary : btnPrimary}
        >
          <BellRing className="w-3.5 h-3.5" />
          {compact ? '催办' : '立即督办'}
        </button>
      );
    }
    return null;
  };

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
            待审批 <strong className="text-[#21569E] font-semibold">{approvalCount}</strong> 项
            <span aria-hidden="true" className="mx-2 text-[#B8D0EC]">·</span>
            红灯督办 <strong className="text-red-700 font-semibold">{alertCount}</strong> 项
            <span aria-hidden="true" className="mx-2 text-[#B8D0EC]">·</span>
            待拍板 <strong className="text-amber-700 font-semibold">{decisionCount}</strong> 项
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canDeployDemoPack && (
            <select
              aria-label="切换行业场景"
              disabled={deployingDemoPack}
              value={isSolarPvActive ? 'solar_pv_ci' : 'enterprise_general'}
              onChange={(e) => void onDeployDemoPack(e.target.value as DemoPackId)}
              className={selectCls}
            >
              <option value="solar_pv_ci">场景：工商业光伏电站</option>
              <option value="enterprise_general">场景：通用企业协同</option>
            </select>
          )}
          <button type="button" onClick={() => navigate('approvalagent')} className={btnSecondary}>
            <Bot className="w-4 h-4 text-[#21569E]" />
            我的审批代理
          </button>
          <button type="button" onClick={() => navigate('inbox')} className={btnPrimary}>
            <FileUp className="w-4 h-4" />
            上传会议纪要
          </button>
        </div>
      </div>

      <KpiStrip
        items={[
          {
            label: '待我审批',
            value: approvalCount,
            sub: approvalCount ? '需确认放行' : '已清零',
            tone: 'text-[#21569E]',
            active: categoryFilter === 'approval',
            onClick: () => setCategoryFilter(categoryFilter === 'approval' ? 'all' : 'approval'),
          },
          {
            label: '红灯督办',
            value: alertCount,
            sub: alertCount ? '阻塞或逾期' : '运行平稳',
            tone: alertCount > 0 ? 'text-red-700' : 'text-[#0D9478]',
            active: categoryFilter === 'alert',
            onClick: () => setCategoryFilter(categoryFilter === 'alert' ? 'all' : 'alert'),
          },
          {
            label: '待拍板消息',
            value: decisionCount,
            sub: '会议与跨系统',
            tone: 'text-amber-700',
            active: categoryFilter === 'decision',
            onClick: () => setCategoryFilter(categoryFilter === 'decision' ? 'all' : 'decision'),
          },
          {
            label: '全局项目进度',
            value: `${completionPct}%`,
            sub: `${projects.length} 个在管项目`,
            tone: completionPct >= 100 ? 'text-[#0D9478]' : 'text-[#0D306F]',
            onClick: () => navigate('projects'),
          },
        ]}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center bg-[#E8EFF8] border border-[#D4E1F2] p-0.5 rounded-lg text-[13px]">
          {(
            [
              ['all', `全部聚焦 (${allActionItems.length})`],
              ['approval', `待审批 (${approvalCount})`],
              ['alert', `红灯督办 (${alertCount})`],
              ['decision', `待拍板 (${decisionCount})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setCategoryFilter(id)}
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
        <select aria-label="来源渠道" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)} className={selectCls}>
          <option value="全部">全部来源</option>
          {uniqueSources.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 space-y-4 min-w-0">
            {!focusItem ? (
              <Card className="p-6">
                <EmptyBox title="当前分组已全部清零" desc="暂无待审批、红灯督办或待拍板事项，团队运行平稳。" />
              </Card>
            ) : (
              <>
                <section className="bg-[#EEF4FB] border border-[#B8D0EC] rounded-xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-semibold text-[#0D306F]">首要处理焦点</span>
                      <span aria-hidden="true" className="text-[#87B0DF]">·</span>
                      <span
                        className={`font-semibold ${
                          focusItem.category === 'approval'
                            ? 'text-[#21569E]'
                            : focusItem.category === 'alert'
                              ? 'text-red-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {focusItem.badgeLabel}
                      </span>
                      {focusItem.priority && (
                        <>
                          <span aria-hidden="true" className="text-[#87B0DF]">·</span>
                          <PriorityBadge priority={focusItem.priority} />
                        </>
                      )}
                    </div>
                    <span className="text-[13px] text-[#465B78] tabular-nums">{focusItem.dateLabel}</span>
                  </div>

                  <div className="space-y-1">
                    <h2 className="text-base font-bold text-[#0D306F] leading-snug">{focusItem.title}</h2>
                    <p className="text-[13px] text-[#465B78] line-clamp-2 leading-relaxed">{focusItem.subtitle}</p>
                  </div>

                  <div className="pt-2 border-t border-[#D4E1F2] flex flex-wrap items-center justify-between gap-3">
                    <div className="text-[13px] text-[#465B78] tabular-nums">
                      责任人 <span className="text-[#0F2544] font-medium">{focusItem.ownerName}</span>
                      <span aria-hidden="true" className="mx-1.5 text-[#87B0DF]">·</span>
                      {focusItem.sourceSystem}
                      {focusItem.projectName ? (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-[#87B0DF]">·</span>
                          {focusItem.projectName}
                        </>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {renderPrimaryQuickAction(focusItem, false)}
                      <button type="button" onClick={() => openDrawer(focusItem)} className={btnSecondary}>
                        展开处置
                        <ChevronRight className="w-4 h-4 text-[#465B78]" />
                      </button>
                    </div>
                  </div>
                </section>

                {queueItems.length > 0 && (
                  <Card className="overflow-hidden">
                    <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between bg-[#F4F7FB]/60">
                      <span className="text-[13px] font-semibold text-[#0D306F]">其余待办队列（{queueItems.length}）</span>
                      <span className="text-[13px] text-[#697D9B]">点击任意行打开右侧快速处置抽屉</span>
                    </div>
                    <div className="divide-y divide-[#DCE5F2]">
                      {queueItems.map((item) => {
                        const tone =
                          item.category === 'approval'
                            ? 'text-[#21569E]'
                            : item.category === 'alert'
                              ? 'text-red-700'
                              : 'text-amber-700';
                        const pre = item.id.startsWith('approval:') ? preReviewMap[item.id.slice(9)] : undefined;
                        return (
                          <div
                            key={item.id}
                            onClick={() => openDrawer(item)}
                            className="px-4 py-3.5 hover:bg-[#F4F7FB] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`text-[13px] font-semibold whitespace-nowrap ${tone}`}>{item.badgeLabel}</span>
                                <span aria-hidden="true" className="text-[#B8D0EC]">·</span>
                                <span className="text-sm font-semibold text-[#0F2544] truncate">{item.title}</span>
                                {item.priority && <PriorityBadge priority={item.priority} />}
                                {pre && (
                                  <span
                                    className={`text-[13px] font-medium ${
                                      pre.decision === 'suggest_approve'
                                        ? 'text-[#0D9478]'
                                        : pre.decision === 'suggest_reject'
                                          ? 'text-red-700'
                                          : 'text-[#21569E]'
                                    }`}
                                  >
                                    · 代理：{pre.decision === 'suggest_approve' ? '建议通过' : pre.decision === 'suggest_reject' ? '建议退回' : '必须亲审'}
                                  </span>
                                )}
                              </div>
                              <p className="text-[13px] text-[#465B78] line-clamp-1">{item.subtitle}</p>
                              <div className="text-[13px] text-[#697D9B] tabular-nums">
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
                            <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                              {renderPrimaryQuickAction(item, true)}
                              <button type="button" onClick={() => openDrawer(item)} className={btnSecondary}>
                                详情
                                <ChevronRight className="w-3.5 h-3.5 text-[#697D9B]" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                )}
              </>
            )}
          </div>

          <div className="xl:col-span-4 space-y-4">
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                  <Bot className="w-4 h-4 text-[#21569E]" />
                  <span>审批代理预审脉搏</span>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('approvalagent')}
                  className="text-[13px] font-medium text-[#21569E] hover:text-[#174A8D] inline-flex items-center gap-1 cursor-pointer"
                >
                  管理规则
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-3 divide-x divide-[#DCE5F2] border border-[#DCE5F2] rounded-lg bg-[#F4F7FB] text-center py-2.5 tabular-nums">
                <div>
                  <div className="text-lg font-bold text-[#0D9478]">{preReviewSummary.approve}</div>
                  <div className="text-[13px] text-[#465B78]">建议通过</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-[#21569E]">{preReviewSummary.review}</div>
                  <div className="text-[13px] text-[#465B78]">必须亲审</div>
                </div>
                <div>
                  <div className="text-lg font-bold text-red-700">{preReviewSummary.reject}</div>
                  <div className="text-[13px] text-[#465B78]">建议退回</div>
                </div>
              </div>
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#0D306F]">重点项目进度</h3>
                <button
                  type="button"
                  onClick={() => navigate('projects')}
                  className="text-[13px] font-medium text-[#21569E] hover:text-[#174A8D] inline-flex items-center gap-1 cursor-pointer"
                >
                  全部 ({projects.length})
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-[#E8EFF8]">
                {projectSummaries.slice(0, 5).map(({ project, done, total, blocked, pct }) => (
                  <button
                    key={project.id}
                    type="button"
                    onClick={() => navigate('projects', { projectId: project.id })}
                    className="w-full py-2.5 text-left space-y-1.5 hover:bg-[#F4F7FB] -mx-1 px-1 rounded-lg transition-colors cursor-pointer"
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
                    <div className="text-[13px] text-[#697D9B] tabular-nums flex items-center justify-between">
                      <span>已完成 {done}/{total}</span>
                      {blocked > 0 ? <span className="text-red-700 font-medium">{blocked} 项异常</span> : <span>进度正常</span>}
                    </div>
                  </button>
                ))}
              </div>
            </Card>

            <Card className="p-4 space-y-2">
              <h3 className="text-sm font-semibold text-[#0D306F]">高频指挥通道</h3>
              <button
                type="button"
                onClick={() => navigate('inbox')}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg bg-[#F4F7FB] hover:bg-[#EEF4FB] border border-[#DCE5F2] text-left transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2 text-[13px] font-medium text-[#0F2544]">
                  <Inbox className="w-4 h-4 text-[#21569E]" />
                  会议纪要与消息待办
                </span>
                <ChevronRight className="w-4 h-4 text-[#697D9B]" />
              </button>
              <button
                type="button"
                onClick={() => navigate('goalagent')}
                className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg bg-[#F4F7FB] hover:bg-[#EEF4FB] border border-[#DCE5F2] text-left transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2 text-[13px] font-medium text-[#0F2544]">
                  <Sparkles className="w-4 h-4 text-[#21569E]" />
                  AI 专项排查与对账
                </span>
                <ChevronRight className="w-4 h-4 text-[#697D9B]" />
              </button>
            </Card>
          </div>
        </div>

      {isSolarPvActive && solarGanttNode ? <div>{solarGanttNode}</div> : null}

      <NativeDialog open={Boolean(activeItem)} onClose={() => setActiveItemId(null)} variant="drawer-right" ariaLabel="事项处置抽屉" className="max-w-lg">
        {activeItem && (
          <div className="h-full flex flex-col bg-white">
            <div className="px-5 py-4 border-b border-[#DCE5F2] flex items-center justify-between gap-2 bg-[#F4F7FB]">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#21569E]">{activeItem.badgeLabel}</div>
                <h3 className="text-base font-bold text-[#0D306F] truncate">{activeItem.title}</h3>
              </div>
              <button type="button" onClick={() => setActiveItemId(null)} aria-label="关闭抽屉" className="p-1 text-[#697D9B] hover:text-[#0F2544] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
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

            <div className="px-5 py-3.5 border-t border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2 bg-[#F4F7FB]">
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
        onSaved={() => {}}
      />
    </div>
  );
}
