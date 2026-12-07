import { Check, CheckCheck, ExternalLink, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { isOverdue } from '../../utils/metrics';
import { NativeDialog } from './NativeDialog';
import { btnDanger, btnPrimary, btnSecondary, EmptyBox, inputCls, TabStrip } from './ui';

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

function readStoredIds(key: string): string[] {
  try {
    const p = JSON.parse(window.localStorage.getItem(key) || '[]');
    return Array.isArray(p) ? p.map(String) : [];
  } catch { return []; }
}

export function useNotificationAndApprovalSummary() {
  const { currentUserId, approvals, executions, workflowRuns, workItems, riskAlerts, signals, discoveries } = useAppStore(
    useShallow((s) => ({
      currentUserId: s.currentUserId,
      approvals: s.approvals,
      executions: s.executions,
      workflowRuns: s.workflowRuns,
      workItems: s.workItems,
      riskAlerts: s.riskAlerts,
      signals: s.signals,
      discoveries: s.discoveries,
    }))
  );
  const storageKey = `haflow_read_notifs_${currentUserId || 'anon'}`;
  const [readIds, setReadIds] = useState<string[]>(() => readStoredIds(storageKey));

  useEffect(() => { setReadIds(readStoredIds(storageKey)); }, [storageKey]);

  const persist = (next: string[]) => {
    setReadIds(next);
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const markRead = (id: string) => { if (!readIds.includes(id)) persist([...readIds, id]); };
  const markAllRead = (ids: string[]) => persist(Array.from(new Set([...readIds, ...ids])));

  const pendingApprovalCount = useMemo(() => {
    const seen = new Set<string>();
    approvals.forEach((a) => { if (a.status === '待审批') seen.add(`${a.targetType}:${a.targetId}`); });
    workItems.forEach((w) => { if (w.status === '待验收') seen.add(`work_acceptance:${w.id}`); });
    executions.forEach((e) => e.steps.forEach((s) => { if (s.status === '待审批') seen.add(`agent_step:${e.id}:${s.id}`); }));
    workflowRuns.forEach((r) => { if (r.status === '等待审批') seen.add(`workflow_approval:${r.id}`); });
    discoveries.forEach((d) => { if (d.status === '待评估') seen.add(`discovery:${d.id}`); });
    return seen.size;
  }, [approvals, workItems, executions, workflowRuns, discoveries]);

  const notificationIds = useMemo(() => [
    ...riskAlerts.filter((r) => r.status !== '已缓解').map((r) => `risk:${r.id}`),
    ...workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消' && isOverdue(w)).map((w) => `overdue:${w.id}`),
    ...signals.filter((s) => s.status === '待人工确认').map((s) => `sig:${s.id}`),
  ], [riskAlerts, workItems, signals]);

  const unreadNotificationCount = useMemo(() => notificationIds.filter((id) => !readIds.includes(id)).length, [notificationIds, readIds]);

  return { readIds, markRead, markAllRead, pendingApprovalCount, unreadNotificationCount, totalBadgeCount: pendingApprovalCount + unreadNotificationCount };
}

export function NotificationAndApprovalDrawer({
  open, onClose, initialTab = 'approvals',
}: { open: boolean; onClose: () => void; initialTab?: 'approvals' | 'notifications' }) {
  const {
    executions, workflowRuns, workflows, workItems, riskAlerts, signals, discoveries, permissions,
    acceptWorkItem, approveExecutionStep, decideWorkflowApproval, navigate,
  } = useAppStore(
    useShallow((s) => ({
      executions: s.executions,
      workflowRuns: s.workflowRuns,
      workflows: s.workflows,
      workItems: s.workItems,
      riskAlerts: s.riskAlerts,
      signals: s.signals,
      discoveries: s.discoveries,
      permissions: s.permissions,
      acceptWorkItem: s.acceptWorkItem,
      approveExecutionStep: s.approveExecutionStep,
      decideWorkflowApproval: s.decideWorkflowApproval,
      navigate: s.navigate,
    }))
  );
  const { readIds, markRead, markAllRead, pendingApprovalCount, unreadNotificationCount } = useNotificationAndApprovalSummary();

  const [tab, setTab] = useState<'approvals' | 'notifications'>(initialTab);
  const [note, setNote] = useState('');
  const [actingId, setActingId] = useState<string | null>(null);

  useEffect(() => { if (open) setTab(initialTab); }, [open, initialTab]);

  const canWork = permissions.includes('workitem:accept');
  const canRisk = permissions.includes('agent:execute_high_risk');
  const canWf = permissions.includes('connector:manage') || canRisk;

  const cards = useMemo<UnifiedApprovalCard[]>(() => {
    const out: UnifiedApprovalCard[] = [];
    workItems.filter((w) => w.status === '待验收').forEach((w) => out.push({
      id: `work:${w.id}`, kind: 'work_acceptance', badge: '成果验收', title: w.title,
      subtitle: w.acceptanceCriteria || '待核验交付成果', createdAt: w.dueDate, canDirectDecide: canWork,
      onApprove: async () => { setActingId(`work:${w.id}`); try { await acceptWorkItem(w.id, true, note.trim() || '验收通过'); } finally { setActingId(null); } },
      onReject: async () => { setActingId(`work:${w.id}`); try { await acceptWorkItem(w.id, false, note.trim() || '退回修改'); } finally { setActingId(null); } },
      onOpenTarget: () => { onClose(); navigate('workitems', { workItemId: w.id }); },
    }));
    executions.forEach((ex) => ex.steps.filter((s) => s.status === '待审批').forEach((s) => out.push({
      id: `ag:${ex.id}:${s.id}`, kind: 'agent_step', badge: '智能体高风险', title: s.title,
      subtitle: `执行实例 ${ex.id}`, createdAt: ex.startedAt, canDirectDecide: canRisk,
      onApprove: async () => { setActingId(`ag:${ex.id}:${s.id}`); try { await approveExecutionStep(ex.id, s.id, true); } finally { setActingId(null); } },
      onOpenTarget: () => { onClose(); navigate('agents', { executionId: ex.id }); },
    })));
    workflowRuns.filter((r) => r.status === '等待审批').forEach((r) => out.push({
      id: `wf:${r.id}`, kind: 'workflow_approval', badge: '工作流审批',
      title: workflows.find((w) => w.id === r.workflowId)?.name || r.workflowId,
      subtitle: `运行号 ${r.id}`, createdAt: r.startedAt, canDirectDecide: canWf,
      onApprove: async () => { setActingId(`wf:${r.id}`); try { await decideWorkflowApproval(r.id, true, note.trim() || '同意放行'); } finally { setActingId(null); } },
      onReject: async () => { setActingId(`wf:${r.id}`); try { await decideWorkflowApproval(r.id, false, note.trim() || '驳回'); } finally { setActingId(null); } },
      onOpenTarget: () => { onClose(); navigate('integrations'); },
    }));
    discoveries.filter((d) => d.status === '待评估').forEach((d) => out.push({
      id: `disc:${d.id}`, kind: 'discovery', badge: 'AI 发现立项', title: d.title,
      subtitle: d.problemSummary.slice(0, 70), createdAt: d.createdAt, canDirectDecide: false,
      onOpenTarget: () => { onClose(); navigate('discovery', { discoveryId: d.id }); },
    }));
    return out;
  }, [workItems, executions, workflowRuns, workflows, discoveries, canWork, canRisk, canWf, note, acceptWorkItem, approveExecutionStep, decideWorkflowApproval, navigate, onClose]);

  const notifs = useMemo<UnifiedNotificationItem[]>(() => [
    ...riskAlerts.filter((r) => r.status !== '已缓解').map((r) => ({
      id: `risk:${r.id}`, category: 'risk' as const, severity: r.severity === '高' ? '高' as const : '中' as const,
      title: r.title, detail: r.reason, timestamp: r.detectedAt, onNavigate: () => { onClose(); navigate('risks'); },
    })),
    ...workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消' && isOverdue(w)).map((w) => ({
      id: `overdue:${w.id}`, category: 'overdue' as const, severity: '高' as const,
      title: `任务已逾期：${w.title}`, detail: `截止 ${w.dueDate}`, timestamp: w.dueDate,
      onNavigate: () => { onClose(); navigate('workitems', { workItemId: w.id }); },
    })),
    ...signals.filter((s) => s.status === '待人工确认').map((s) => ({
      id: `sig:${s.id}`, category: 'inbox' as const, severity: '中' as const,
      title: `待确认信号：${s.title}`, detail: s.sourceSystem, timestamp: s.receivedAt,
      onNavigate: () => { onClose(); navigate('inbox', { signalId: s.id }); },
    })),
  ], [riskAlerts, workItems, signals, navigate, onClose]);

  return (
    <NativeDialog open={open} onClose={onClose} title="待审批与实时通知中心" maxWidthClass="max-w-2xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabStrip
            tabs={[
              { id: 'approvals' as const, label: '待我审批', count: pendingApprovalCount },
              { id: 'notifications' as const, label: '系统通知', count: unreadNotificationCount },
            ]}
            active={tab}
            onChange={setTab}
          />
          {tab === 'notifications' && notifs.length > 0 && (
            <button type="button" onClick={() => markAllRead(notifs.map((n) => n.id))} className={btnSecondary}>
              <CheckCheck className="w-3.5 h-3.5" /> 全部已读
            </button>
          )}
        </div>

        {tab === 'approvals' ? (
          <div className="space-y-3">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="审批备注（可选）" className={inputCls} />
            {cards.length === 0 ? <EmptyBox title="当前无待处理审批" /> : cards.map((c) => (
              <div key={c.id} className="border border-slate-200 rounded-md p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-medium text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">{c.badge}</span>
                    <div className="text-sm font-semibold text-slate-900 mt-1">{c.title}</div>
                    <div className="text-xs text-slate-500">{c.subtitle}</div>
                  </div>
                  <button type="button" onClick={c.onOpenTarget} className={btnSecondary}><ExternalLink className="w-3.5 h-3.5" /></button>
                </div>
                {c.canDirectDecide && (c.onApprove || c.onReject) && (
                  <div className="flex gap-2">
                    {c.onApprove && <button type="button" disabled={actingId === c.id} onClick={() => void c.onApprove!()} className={btnPrimary}><Check className="w-3.5 h-3.5" /> 批准</button>}
                    {c.onReject && <button type="button" disabled={actingId === c.id} onClick={() => void c.onReject!()} className={btnDanger}><XCircle className="w-3.5 h-3.5" /> 驳回</button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : notifs.length === 0 ? (
          <EmptyBox title="暂无未读预警通知" />
        ) : (
          <div className="space-y-2">
            {notifs.map((n) => {
              const read = readIds.includes(n.id);
              return (
                <div key={n.id} onClick={() => { markRead(n.id); n.onNavigate(); }} className={`border rounded-md p-3 cursor-pointer hover:border-blue-300 ${read ? 'border-slate-200 opacity-70' : 'border-blue-200 bg-blue-50/30'}`}>
                  <div className="flex justify-between text-xs text-slate-500"><span>[{n.severity}] {n.category}</span><span>{n.timestamp.slice(0, 16)}</span></div>
                  <div className="text-sm font-medium text-slate-900 mt-0.5">{n.title}</div>
                  <div className="text-xs text-slate-600">{n.detail}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </NativeDialog>
  );
}
