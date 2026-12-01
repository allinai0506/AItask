import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { isOverdue } from '../../utils/metrics';
import { NativeDialog } from './NativeDialog';

export interface UnifiedNotificationItem {
  id: string;
  category: 'risk' | 'overdue' | 'inbox' | 'approval';
  severity: '高' | '中' | '低';
  title: string;
  detail: string;
  timestamp: string;
  onNavigate: () => void;
}

export interface UnifiedApprovalCard {
  id: string;
  kind: 'work_acceptance' | 'agent_step' | 'workflow_approval' | 'discovery';
  badge: string;
  title: string;
  subtitle: string;
  createdAt: string;
  canDirectDecide: boolean;
  onApprove?: () => Promise<void>;
  onReject?: () => Promise<void>;
  onOpenTarget: () => void;
}

function readStorageIds(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

export function useNotificationAndApprovalSummary() {
  const {
    currentUserId,
    approvals,
    executions,
    workflowRuns,
    workItems,
    riskAlerts,
    signals,
    discoveries,
  } = useAppStore();

  const storageKey = `haflow_read_notifs_${currentUserId || 'anon'}`;
  const [readIds, setReadIds] = useState<string[]>(() => readStorageIds(storageKey));

  useEffect(() => {
    setReadIds(readStorageIds(storageKey));
  }, [storageKey]);

  const markRead = (id: string) => {
    setReadIds((prev) => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };

  const markAllRead = (ids: string[]) => {
    const merged = Array.from(new Set([...readIds, ...ids]));
    setReadIds(merged);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(merged));
    } catch {
      // ignore storage quota
    }
  };

  // Pending approval items count (deduplicated across 4 approval sources)
  const pendingApprovalCount = useMemo(() => {
    const seen = new Set<string>();
    for (const ap of approvals) {
      if (ap.status === '待审批') seen.add(`${ap.targetType}:${ap.targetId}`);
    }
    for (const wi of workItems) {
      if (wi.status === '待验收') seen.add(`work_acceptance:${wi.id}`);
    }
    for (const ex of executions) {
      for (const st of ex.steps) {
        if (st.status === '待审批') seen.add(`agent_step:${ex.id}:${st.id}`);
      }
    }
    for (const run of workflowRuns) {
      if (run.status === '等待审批') seen.add(`workflow_approval:${run.id}`);
    }
    for (const d of discoveries) {
      if (d.status === '待评估') seen.add(`discovery:${d.id}`);
    }
    return seen.size;
  }, [approvals, workItems, executions, workflowRuns, discoveries]);

  // All live notification IDs
  const notificationIds = useMemo(() => {
    const ids: string[] = [];
    for (const r of riskAlerts) {
      if (r.status !== '已缓解') ids.push(`risk:${r.id}`);
    }
    for (const wi of workItems) {
      if (wi.status !== '已完成' && wi.status !== '已取消' && isOverdue(wi)) {
        ids.push(`overdue:${wi.id}`);
      }
    }
    for (const s of signals) {
      if (s.status === '待人工确认') ids.push(`sig:${s.id}`);
    }
    return ids;
  }, [riskAlerts, workItems, signals]);

  const unreadNotificationCount = useMemo(
    () => notificationIds.filter((id) => !readIds.includes(id)).length,
    [notificationIds, readIds]
  );

  return {
    readIds,
    markRead,
    markAllRead,
    pendingApprovalCount,
    unreadNotificationCount,
    totalBadgeCount: pendingApprovalCount + unreadNotificationCount,
  };
}

export function NotificationAndApprovalDrawer({
  open,
  onClose,
  initialTab = 'approvals',
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: 'approvals' | 'notifications';
}) {
  const {
    approvals,
    executions,
    workflowRuns,
    workflows,
    workItems,
    riskAlerts,
    signals,
    discoveries,
    permissions,
    busyAction,
    acceptWorkItem,
    approveExecutionStep,
    decideWorkflowApproval,
    navigate,
  } = useAppStore();

  const { readIds, markRead, markAllRead, pendingApprovalCount, unreadNotificationCount } =
    useNotificationAndApprovalSummary();

  const [tab, setTab] = useState<'approvals' | 'notifications'>(initialTab);
  const [decisionNote, setDecisionNote] = useState('');
  const [actingId, setActingId] = useState<string | null>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const canApproveWork = permissions.includes('workitem:accept');
  const canApproveHighRisk = permissions.includes('agent:execute_high_risk');
  const canManageWorkflow = permissions.includes('connector:manage') || permissions.includes('agent:execute_high_risk');

  const pendingCards = useMemo<UnifiedApprovalCard[]>(() => {
    const cards: UnifiedApprovalCard[] = [];
    const seen = new Set<string>();

    // 1. Work items awaiting acceptance
    for (const wi of workItems) {
      if (wi.status !== '待验收') continue;
      const key = `work_acceptance:${wi.id}`;
      seen.add(key);
      cards.push({
        id: key,
        kind: 'work_acceptance',
        badge: '成果交付验收',
        title: wi.title,
        subtitle: `交付标准：${(wi.acceptanceCriteria || '待核验').slice(0, 60)}`,
        createdAt: wi.dueDate,
        canDirectDecide: canApproveWork,
        onApprove: async () => {
          setActingId(key);
          try {
            await acceptWorkItem(wi.id, true, decisionNote.trim() || '经统一审批中心核验交付标准通过，确认完成');
            setDecisionNote('');
          } finally {
            setActingId(null);
          }
        },
        onReject: async () => {
          setActingId(key);
          try {
            await acceptWorkItem(wi.id, false, decisionNote.trim() || '交付材料未完全满足验收口径，退回继续完善');
            setDecisionNote('');
          } finally {
            setActingId(null);
          }
        },
        onOpenTarget: () => {
          onClose();
          navigate('workitems', { workItemId: wi.id });
        },
      });
    }

    // 2. Agent high-risk execution steps awaiting approval
    for (const ex of executions) {
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        const key = `agent_step:${ex.id}:${st.id}`;
        seen.add(key);
        const parentWi = workItems.find((w) => w.id === ex.workItemId);
        cards.push({
          id: key,
          kind: 'agent_step',
          badge: '自动执行放行',
          title: parentWi ? `${parentWi.title} — ${st.title}` : st.title,
          subtitle: '涉及关键外部系统写操作，需确认风险可控后批准放行',
          createdAt: st.timestamp,
          canDirectDecide: canApproveHighRisk,
          onApprove: async () => {
            setActingId(key);
            try {
              await approveExecutionStep(ex.id, st.id, true, decisionNote.trim() || '统一审批中心核验工具安全，批准执行');
              setDecisionNote('');
            } finally {
              setActingId(null);
            }
          },
          onReject: async () => {
            setActingId(key);
            try {
              await approveExecutionStep(ex.id, st.id, false, decisionNote.trim() || '统一审批中心驳回高风险步骤');
              setDecisionNote('');
            } finally {
              setActingId(null);
            }
          },
          onOpenTarget: () => {
            onClose();
            navigate('agents', { executionId: ex.id });
          },
        });
      }
    }

    // 3. Low-code workflow runs awaiting approval
    for (const run of workflowRuns) {
      if (run.status !== '等待审批') continue;
      const key = `workflow_approval:${run.id}`;
      seen.add(key);
      const wf = workflows.find((w) => w.id === run.workflowId);
      cards.push({
        id: key,
        kind: 'workflow_approval',
        badge: '跨系统流程审批',
        title: wf?.name || run.workflowName || '跨系统审批流程',
        subtitle: '流程已抵达人工审批节点，批准后将自动继续流转',
        createdAt: run.startedAt,
        canDirectDecide: canManageWorkflow,
        onApprove: async () => {
          setActingId(key);
          try {
            await decideWorkflowApproval(run.id, true, decisionNote.trim() || '统一审批中心批准恢复工作流');
            setDecisionNote('');
          } finally {
            setActingId(null);
          }
        },
        onReject: async () => {
          setActingId(key);
          try {
            await decideWorkflowApproval(run.id, false, decisionNote.trim() || '统一审批中心驳回工作流执行');
            setDecisionNote('');
          } finally {
            setActingId(null);
          }
        },
        onOpenTarget: () => {
          onClose();
          navigate('integrations');
        },
      });
    }

    // 4. AI Discoveries awaiting human review & 7-element project/task approval
    for (const d of discoveries) {
      if (d.status !== '待评估') continue;
      const key = `discovery:${d.id}`;
      seen.add(key);
      cards.push({
        id: key,
        kind: 'discovery',
        badge: '新增项目立项评估',
        title: d.title,
        subtitle: `${d.problemSummary.slice(0, 68)}（需确认七要素后正式立项）`,
        createdAt: d.createdAt,
        canDirectDecide: false,
        onOpenTarget: () => {
          onClose();
          navigate('discovery', { discoveryId: d.id });
        },
      });
    }

    // 5. Any remaining standalone pending approval rows
    for (const ap of approvals) {
      if (ap.status !== '待审批') continue;
      const key = `${ap.targetType}:${ap.targetId}`;
      if (seen.has(key)) continue;
      cards.push({
        id: ap.id,
        kind:
          ap.targetType === 'discovery'
            ? 'discovery'
            : ap.targetType === 'workflow_approval'
              ? 'workflow_approval'
              : ap.targetType === 'agent_plan'
                ? 'agent_step'
                : 'work_acceptance',
        badge:
          ap.targetType === 'discovery'
            ? '项目立项评估'
            : ap.targetType === 'workflow_approval'
              ? '流程审批'
              : ap.targetType === 'agent_plan'
                ? '自动执行放行'
                : '交付验收审批',
        title: ap.title,
        subtitle: '等待管理层核验并确认',
        createdAt: ap.createdAt,
        canDirectDecide: false,
        onOpenTarget: () => {
          onClose();
          if (ap.targetType === 'discovery') navigate('discovery', { discoveryId: ap.targetId });
          else if (ap.targetType === 'agent_plan') navigate('agents', { executionId: ap.targetId });
          else if (ap.targetType === 'workflow_approval') navigate('integrations');
          else navigate('workitems', { workItemId: ap.targetId });
        },
      });
    }

    return cards;
  }, [
    workItems,
    executions,
    workflowRuns,
    workflows,
    discoveries,
    approvals,
    canApproveWork,
    canApproveHighRisk,
    canManageWorkflow,
    acceptWorkItem,
    approveExecutionStep,
    decideWorkflowApproval,
    decisionNote,
    navigate,
    onClose,
  ]);

  const recentDecidedApprovals = useMemo(
    () => approvals.filter((a) => a.status !== '待审批').slice(0, 6),
    [approvals]
  );

  const notifications = useMemo<UnifiedNotificationItem[]>(() => {
    const items: UnifiedNotificationItem[] = [];
    for (const r of riskAlerts) {
      if (r.status === '已缓解') continue;
      const relatedTask = workItems.find((w) => w.id === r.workItemId);
      items.push({
        id: `risk:${r.id}`,
        category: 'risk',
        severity: r.severity,
        title: `[风险预警] ${r.title}`,
        detail: `${r.reason}${relatedTask ? `（关联任务：${relatedTask.title}）` : ''} · ${r.status}`,
        timestamp: r.detectedAt,
        onNavigate: () => {
          markRead(`risk:${r.id}`);
          onClose();
          navigate('risks');
        },
      });
    }
    for (const wi of workItems) {
      if (wi.status === '已完成' || wi.status === '已取消' || !isOverdue(wi)) continue;
      items.push({
        id: `overdue:${wi.id}`,
        category: 'overdue',
        severity: wi.priority === 'P0' || wi.priority === 'P1' ? '高' : '中',
        title: `[任务超期] ${wi.title}`,
        detail: `截止日 ${wi.dueDate} 已超期 · 当前状态 ${wi.status}（${wi.priority}）`,
        timestamp: wi.dueDate,
        onNavigate: () => {
          markRead(`overdue:${wi.id}`);
          onClose();
          navigate('workitems', { workItemId: wi.id });
        },
      });
    }
    for (const s of signals) {
      if (s.status !== '待人工确认') continue;
      items.push({
        id: `sig:${s.id}`,
        category: 'inbox',
        severity: '中',
        title: `[待拍板来源] ${s.title}`,
        detail: `来源渠道：${s.sourceSystem} · 待核验七要素并下发任务`,
        timestamp: s.receivedAt,
        onNavigate: () => {
          markRead(`sig:${s.id}`);
          onClose();
          navigate('inbox', { signalId: s.id });
        },
      });
    }
    return items;
  }, [riskAlerts, workItems, signals, markRead, navigate, onClose]);

  if (!open) return null;

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      variant="drawer-right"
      closedBy="any"
      backdropTone="subtle"
      ariaLabel="统一审批与消息通知中心"
      className="max-w-[480px]"
    >
      <div className="w-full h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-blue-700" />
            <h2 className="text-base font-bold text-slate-900">统一审批与消息通知中心</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-500 hover:text-slate-900 rounded"
            aria-label="关闭通知中心"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Switch Tabs */}
        <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="inline-flex bg-white border border-slate-200 rounded-md p-0.5 gap-1 text-[13px]">
            <button
              type="button"
              onClick={() => setTab('approvals')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium transition-colors ${
                tab === 'approvals' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              <span>统一审批 ({pendingApprovalCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('notifications')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded font-medium transition-colors ${
                tab === 'notifications' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>消息通知 ({unreadNotificationCount} 未读)</span>
            </button>
          </div>
          {tab === 'notifications' && unreadNotificationCount > 0 && (
            <button
              type="button"
              onClick={() => markAllRead(notifications.map((n) => n.id))}
              className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>全部标为已读</span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'approvals' ? (
            <>
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-slate-600">
                  快捷审批意见（可选，点击通过/驳回时一并写入审计日志）
                </label>
                <input
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value)}
                  placeholder="例如：交付证据已核验完整，批准通过..."
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                />
              </div>

              {pendingCards.length === 0 ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-6 text-center space-y-1">
                  <ShieldCheck className="w-6 h-6 text-emerald-600 mx-auto" />
                  <div className="text-sm font-semibold text-slate-900">当前无待审批事项</div>
                  <div className="text-[13px] text-slate-500">
                    任务终审验收、Agent 高风险步骤、低代码流程审批与 AI 发现立项均已闭环
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {pendingCards.map((card) => (
                    <div
                      key={card.id}
                      className="border border-slate-200 rounded-lg p-3.5 space-y-2.5 bg-white hover:border-blue-300 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="px-2 py-0.5 rounded font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          {card.badge}
                        </span>
                        <span className="text-slate-500 tabular-nums">{card.createdAt}</span>
                      </div>
                      <div className="text-sm font-semibold text-slate-900 leading-snug">{card.title}</div>
                      <div className="text-[13px] text-slate-600 leading-relaxed">{card.subtitle}</div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={card.onOpenTarget}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>查看详情</span>
                        </button>
                        <div className="flex items-center gap-1.5">
                          {card.canDirectDecide && card.onReject && (
                            <button
                              type="button"
                              disabled={actingId === card.id || Boolean(busyAction)}
                              onClick={() => void card.onReject?.()}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 rounded"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>驳回</span>
                            </button>
                          )}
                          {card.canDirectDecide && card.onApprove ? (
                            <button
                              type="button"
                              disabled={actingId === card.id || Boolean(busyAction)}
                              onClick={() => void card.onApprove?.()}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>{actingId === card.id ? '处理中...' : '批准通过'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={card.onOpenTarget}
                              className="px-2.5 py-1 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded"
                            >
                              前往核验审批
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {recentDecidedApprovals.length > 0 && (
                <div className="pt-3 border-t border-slate-200 space-y-2">
                  <div className="text-[13px] font-semibold text-slate-500">近期已办审批记录</div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                    {recentDecidedApprovals.map((ap) => (
                      <div key={ap.id} className="px-3 py-2 text-[13px] flex items-center justify-between gap-2 bg-slate-50/50">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 truncate">{ap.title}</div>
                          <div className="text-slate-500 truncate">{ap.comment || ap.targetId}</div>
                        </div>
                        <span
                          className={`font-semibold shrink-0 ${
                            ap.status === '已批准' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {ap.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2.5">
              {notifications.length === 0 ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-6 text-center text-[13px] text-slate-500">
                  当前暂无风控预警、逾期任务或待确认收件箱通知
                </div>
              ) : (
                notifications.map((n) => {
                  const isRead = readIds.includes(n.id);
                  return (
                    <div
                      key={n.id}
                      className={`border rounded-lg p-3.5 space-y-2 transition-colors ${
                        isRead
                          ? 'bg-slate-50/60 border-slate-200 opacity-80'
                          : 'bg-white border-blue-200 shadow-2xs'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {!isRead && <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />}
                          <span
                            className={`text-[13px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                              n.severity === '高'
                                ? 'bg-red-50 text-red-700'
                                : n.severity === '中'
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {n.severity}
                          </span>
                          <span className="text-[13px] font-semibold text-slate-900 truncate">{n.title}</span>
                        </div>
                        <span className="text-[13px] text-slate-500 tabular-nums shrink-0">{n.timestamp}</span>
                      </div>
                      <div className="text-[13px] text-slate-600 leading-relaxed">{n.detail}</div>
                      <div className="flex items-center justify-between pt-1.5 border-t border-slate-100">
                        {!isRead ? (
                          <button
                            type="button"
                            onClick={() => markRead(n.id)}
                            className="inline-flex items-center gap-1 text-[13px] text-slate-600 hover:text-slate-900"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>标为已读</span>
                          </button>
                        ) : (
                          <span className="text-[13px] text-slate-400">已读</span>
                        )}
                        <button
                          type="button"
                          onClick={n.onNavigate}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:underline"
                        >
                          <span>立即处置</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </NativeDialog>
  );
}
