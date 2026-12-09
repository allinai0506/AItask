import { ArrowUpRight, Bell, Check, CheckCheck, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { getTodayStr, isOverdue } from '../../utils/metrics';
import { NativeDialog } from './NativeDialog';

export interface UnifiedNotificationItem {
  id: string;
  channel: 'notice' | 'alert';
  category: 'risk' | 'overdue' | 'inbox' | 'approval' | 'workflow';
  categoryLabel: string;
  severity: '高' | '中' | '低';
  title: string;
  detail: string;
  timestamp: string;
  onNavigate: () => void;
}

function readStoredIds(key: string): string[] {
  try {
    const p = JSON.parse(window.localStorage.getItem(key) || '[]');
    return Array.isArray(p) ? p.map(String) : [];
  } catch {
    return [];
  }
}

function formatCompactTime(ts: string): string {
  const clean = (ts || '').trim();
  if (!clean) return '刚刚';
  // Convert "2026-12-08 15:40:11" -> "12-08 15:40"
  const m = clean.match(/^\d{4}-(\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (m) return m[2] ? `${m[1]} ${m[2]}` : m[1];
  return clean.slice(0, 16);
}

function isTodayTimestamp(ts: string, today: string): boolean {
  const clean = (ts || '').trim();
  return Boolean(clean && clean.startsWith(today));
}

function formatBadgeCount(n: number): string {
  return n > 99 ? '99+' : String(n);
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

  useEffect(() => {
    setReadIds(readStoredIds(storageKey));
  }, [storageKey]);

  // Sync read state across multiple hook callers (AppShell bell badge & open drawer)
  useEffect(() => {
    const sync = () => setReadIds(readStoredIds(storageKey));
    window.addEventListener('haflow-notifs-updated', sync);
    return () => window.removeEventListener('haflow-notifs-updated', sync);
  }, [storageKey]);

  const persist = (next: string[]) => {
    setReadIds(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event('haflow-notifs-updated'));
    } catch {
      /* ignore */
    }
  };

  const markRead = (id: string) => {
    if (!readIds.includes(id)) persist([...readIds, id]);
  };
  const markAllRead = (ids: string[]) => {
    const merged = Array.from(new Set([...readIds, ...ids]));
    if (merged.length !== readIds.length) persist(merged);
  };

  const pendingApprovalCount = useMemo(() => {
    const seen = new Set<string>();
    approvals.forEach((a) => {
      if (a.status === '待审批') seen.add(`${a.targetType}:${a.targetId}`);
    });
    workItems.forEach((w) => {
      if (w.status === '待验收') seen.add(`work_acceptance:${w.id}`);
    });
    executions.forEach((e) =>
      e.steps.forEach((s) => {
        if (s.status === '待审批') seen.add(`agent_step:${e.id}:${s.id}`);
      })
    );
    workflowRuns.forEach((r) => {
      if (r.status === '等待审批') seen.add(`workflow_approval:${r.id}`);
    });
    discoveries.forEach((d) => {
      if (d.status === '待评估') seen.add(`discovery:${d.id}`);
    });
    return seen.size;
  }, [approvals, workItems, executions, workflowRuns, discoveries]);

  const allNotificationIds = useMemo(() => {
    const noticeIds: string[] = [
      ...signals.filter((s) => s.status === '待人工确认' || s.status === '待 AI 处理').map((s) => `sig:${s.id}`),
      ...workItems.filter((w) => w.status === '待验收').map((w) => `accept:${w.id}`),
      ...executions.flatMap((ex) =>
        ex.steps.filter((st) => st.status === '待审批').map((st) => `ag_step:${ex.id}:${st.id}`)
      ),
      ...workflowRuns.filter((r) => r.status === '等待审批').map((r) => `wf_approve:${r.id}`),
      ...discoveries.filter((d) => d.status === '待评估').map((d) => `disc:${d.id}`),
    ];
    const alertIds: string[] = [
      ...riskAlerts.filter((r) => r.status !== '已缓解').map((r) => `risk:${r.id}`),
      ...workItems
        .filter((w) => w.status !== '已完成' && w.status !== '已取消' && (w.status === '阻塞' || isOverdue(w)))
        .map((w) => `overdue:${w.id}`),
      ...workflowRuns.filter((r) => r.status === '失败').map((r) => `wf_fail:${r.id}`),
    ];
    return { noticeIds, alertIds };
  }, [signals, workItems, executions, workflowRuns, discoveries, riskAlerts]);

  const readSet = useMemo(() => new Set(readIds), [readIds]);
  const unreadNoticeCount = useMemo(
    () => allNotificationIds.noticeIds.filter((id) => !readSet.has(id)).length,
    [allNotificationIds.noticeIds, readSet]
  );
  const unreadAlertCount = useMemo(
    () => allNotificationIds.alertIds.filter((id) => !readSet.has(id)).length,
    [allNotificationIds.alertIds, readSet]
  );
  const unreadNotificationCount = unreadNoticeCount + unreadAlertCount;

  return {
    readIds,
    readSet,
    markRead,
    markAllRead,
    pendingApprovalCount,
    unreadNoticeCount,
    unreadAlertCount,
    unreadNotificationCount,
    totalBadgeCount: unreadNotificationCount,
  };
}

export function NotificationAndApprovalDrawer({
  open,
  onClose,
  initialTab = 'notice',
}: {
  open: boolean;
  onClose: () => void;
  initialTab?: 'notice' | 'alert';
}) {
  const { executions, workflowRuns, workflows, workItems, riskAlerts, signals, discoveries, navigate } = useAppStore(
    useShallow((s) => ({
      executions: s.executions,
      workflowRuns: s.workflowRuns,
      workflows: s.workflows,
      workItems: s.workItems,
      riskAlerts: s.riskAlerts,
      signals: s.signals,
      discoveries: s.discoveries,
      navigate: s.navigate,
    }))
  );
  const { readSet, markRead, markAllRead, unreadNoticeCount, unreadAlertCount } = useNotificationAndApprovalSummary();

  const [tab, setTab] = useState<'notice' | 'alert'>(initialTab);
  const [unreadOnly, setUnreadOnly] = useState(false);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const today = getTodayStr();

  const allItems = useMemo<UnifiedNotificationItem[]>(() => {
    const list: UnifiedNotificationItem[] = [];

    // 1. Business Notices (待确认信号、待验收提醒、工作流审批提醒、AI 业务发现)
    for (const s of signals) {
      if (s.status !== '待人工确认' && s.status !== '待 AI 处理') continue;
      list.push({
        id: `sig:${s.id}`,
        channel: 'notice',
        category: 'inbox',
        categoryLabel: s.sourceSystem || '会议与消息',
        severity: '中',
        title: `待处理${s.sourceSystem === '会议纪要' ? '会议纪要' : '业务信号'}：${s.title}`,
        detail: s.aiReasoning || s.summary || '来自外部协作渠道的新消息，点击进入收件箱核验并转任务。',
        timestamp: s.receivedAt || today,
        onNavigate: () => {
          onClose();
          navigate('inbox', { signalId: s.id });
        },
      });
    }

    for (const w of workItems) {
      if (w.status !== '待验收') continue;
      list.push({
        id: `accept:${w.id}`,
        channel: 'notice',
        category: 'approval',
        categoryLabel: '成果验收通知',
        severity: w.priority === 'P0' ? '高' : '中',
        title: `待验收交付：${w.title}`,
        detail: w.acceptanceCriteria || '任务成果已提交验收，点击前往工作事项详情核验材料。',
        timestamp: w.dueDate || w.startDate || today,
        onNavigate: () => {
          onClose();
          navigate('workitems', { workItemId: w.id });
        },
      });
    }

    for (const ex of executions) {
      for (const st of ex.steps) {
        if (st.status !== '待审批') continue;
        list.push({
          id: `ag_step:${ex.id}:${st.id}`,
          channel: 'notice',
          category: 'approval',
          categoryLabel: '智能体放行通知',
          severity: '高',
          title: `智能体执行待放行：${st.title}`,
          detail: st.logDetail || `执行实例 ${ex.id} 抵达外部写入确认节点，点击前往审阅。`,
          timestamp: st.timestamp || ex.startedAt || today,
          onNavigate: () => {
            onClose();
            navigate('agents', { executionId: ex.id });
          },
        });
      }
    }

    for (const r of workflowRuns) {
      if (r.status !== '等待审批') continue;
      const wfName = workflows.find((w) => w.id === r.workflowId)?.name || r.workflowName || r.workflowId;
      list.push({
        id: `wf_approve:${r.id}`,
        channel: 'notice',
        category: 'workflow',
        categoryLabel: '跨系统流程',
        severity: '中',
        title: `流程待审批：${wfName}`,
        detail: `流程实例 ${r.id} 已流转至人工审批节点，点击查看流程详情或前往审批代理处理。`,
        timestamp: r.startedAt || today,
        onNavigate: () => {
          onClose();
          navigate('approvalagent', { approvalTab: 'triage', approvalBucket: 'must_review' });
        },
      });
    }

    for (const d of discoveries) {
      if (d.status !== '待评估') continue;
      list.push({
        id: `disc:${d.id}`,
        channel: 'notice',
        category: 'approval',
        categoryLabel: 'AI 业务发现',
        severity: '低',
        title: `新立项建议：${d.title}`,
        detail: d.problemSummary || '系统聚合多源异常信号形成专项立项建议，点击评估。',
        timestamp: d.createdAt || today,
        onNavigate: () => {
          onClose();
          navigate('discovery', { discoveryId: d.id });
        },
      });
    }

    // 2. System & Risk Alerts (风险预警、逾期/阻塞卡点、流程执行失败)
    for (const r of riskAlerts) {
      if (r.status === '已缓解') continue;
      list.push({
        id: `risk:${r.id}`,
        channel: 'alert',
        category: 'risk',
        categoryLabel: r.severity === '高' ? '高危风控告警' : '风险告警',
        severity: r.severity === '高' ? '高' : '中',
        title: r.title,
        detail: r.reason || '检测到业务推进异常，建议尽快介入核查。',
        timestamp: r.detectedAt || today,
        onNavigate: () => {
          onClose();
          navigate('risks', { riskId: r.id });
        },
      });
    }

    for (const w of workItems) {
      if (w.status === '已完成' || w.status === '已取消') continue;
      const blocked = w.status === '阻塞';
      const overdue = Boolean(w.dueDate) && isOverdue(w, today);
      if (!blocked && !overdue) continue;
      list.push({
        id: `overdue:${w.id}`,
        channel: 'alert',
        category: 'overdue',
        categoryLabel: blocked ? '阻塞卡点告警' : '任务逾期告警',
        severity: '高',
        title: `${blocked ? '任务已阻塞' : '任务已逾期'}：${w.title}`,
        detail: `${w.dueDate ? `计划截止 ${w.dueDate}，` : ''}${w.objective || '进度滞后于基线，请及时跟进协调。'}`,
        timestamp: w.dueDate || w.startDate || today,
        onNavigate: () => {
          onClose();
          navigate('workitems', { workItemId: w.id });
        },
      });
    }

    for (const r of workflowRuns) {
      if (r.status !== '失败') continue;
      const wfName = workflows.find((w) => w.id === r.workflowId)?.name || r.workflowName || r.workflowId;
      list.push({
        id: `wf_fail:${r.id}`,
        channel: 'alert',
        category: 'workflow',
        categoryLabel: '连接器/流程异常',
        severity: '高',
        title: `跨系统流程执行失败：${wfName}`,
        detail: `实例 ${r.id} 执行中断，请前往集成中心排查外部凭据或目标接口状态。`,
        timestamp: r.startedAt || today,
        onNavigate: () => {
          onClose();
          navigate('integrations');
        },
      });
    }

    return list.toSorted((a, b) => b.timestamp.localeCompare(a.timestamp));
  }, [signals, workItems, executions, workflowRuns, workflows, discoveries, riskAlerts, today, navigate, onClose]);

  const tabItems = useMemo(() => allItems.filter((item) => item.channel === tab), [allItems, tab]);
  const visibleItems = useMemo(
    () => (unreadOnly ? tabItems.filter((item) => !readSet.has(item.id)) : tabItems),
    [tabItems, unreadOnly, readSet]
  );

  const grouped = useMemo(() => {
    const todayList: UnifiedNotificationItem[] = [];
    const earlierList: UnifiedNotificationItem[] = [];
    for (const item of visibleItems) {
      if (isTodayTimestamp(item.timestamp, today)) todayList.push(item);
      else earlierList.push(item);
    }
    return { todayList, earlierList };
  }, [visibleItems, today]);

  const currentTabUnreadIds = useMemo(
    () => tabItems.filter((item) => !readSet.has(item.id)).map((item) => item.id),
    [tabItems, readSet]
  );

  const renderCard = (item: UnifiedNotificationItem) => {
    const isUnread = !readSet.has(item.id);
    const isAlert = item.channel === 'alert';
    const dotColor = !isUnread
      ? 'bg-transparent'
      : isAlert
        ? item.severity === '高'
          ? 'bg-red-500'
          : 'bg-amber-500'
        : 'bg-[#21569E]';

    return (
      <div
        key={item.id}
        role="button"
        tabIndex={0}
        onClick={() => {
          markRead(item.id);
          item.onNavigate();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            markRead(item.id);
            item.onNavigate();
          }
        }}
        className={`group relative rounded-xl border px-4 py-3.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#21569E] ${
          isUnread
            ? 'bg-white border-[#DCE5F2] hover:border-[#B8D0EC] hover:shadow-xs'
            : 'bg-white/65 border-[#E6EDF7] hover:bg-white hover:border-[#DCE5F2]'
        }`}
      >
        <div className="flex items-start gap-2.5">
          <span
            aria-hidden="true"
            className={`mt-1.5 w-2 h-2 rounded-full shrink-0 transition-colors ${dotColor}`}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <div
                className={`text-[13.5px] leading-snug line-clamp-2 ${
                  isUnread ? 'font-semibold text-[#0F2544]' : 'font-medium text-[#465B78]'
                }`}
              >
                {item.title}
              </div>
              <div
                className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity"
                onClick={(e) => e.stopPropagation()}
              >
                {isUnread && (
                  <button
                    type="button"
                    onClick={() => markRead(item.id)}
                    title="标为已读"
                    aria-label="标为已读"
                    className="p-1 rounded-md text-[#697D9B] hover:text-[#21569E] hover:bg-[#EEF4FB] cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    markRead(item.id);
                    item.onNavigate();
                  }}
                  title="前往处理"
                  aria-label="前往处理"
                  className="p-1 rounded-md text-[#697D9B] hover:text-[#21569E] hover:bg-[#EEF4FB] cursor-pointer"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[12px] text-[#697D9B] tabular-nums">
              <span className="font-mono">{formatCompactTime(item.timestamp)}</span>
              <span aria-hidden="true">·</span>
              <span className={isAlert && isUnread ? 'text-red-700 font-medium' : ''}>{item.categoryLabel}</span>
            </div>

            <p className={`text-[13px] leading-relaxed line-clamp-3 ${isUnread ? 'text-[#465B78]' : 'text-[#697D9B]'}`}>
              {item.detail}
            </p>
          </div>
        </div>
      </div>
    );
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      variant="drawer-right"
      backdropTone="subtle"
      ariaLabel="通知中心"
      className="max-w-[440px]"
    >
      <div className="h-full w-full flex flex-col bg-white border-l border-[#DCE5F2] shadow-2xl">
        {/* 顶栏：图标 + 标题 + 全部已读 + 关闭 */}
        <div className="px-5 py-4 border-b border-[#E8EFF8] flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[#EEF4FB] text-[#21569E] flex items-center justify-center shrink-0">
              <Bell className="w-[18px] h-[18px]" />
            </div>
            <h2 className="text-[16px] font-semibold text-[#0F2544] truncate">通知中心</h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={currentTabUnreadIds.length === 0}
              onClick={() => markAllRead(currentTabUnreadIds)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[13px] font-medium text-[#21569E] hover:bg-[#EEF4FB] disabled:text-[#8EA3C0] disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-default"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>全部已读</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭通知中心"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[#697D9B] hover:text-[#0F2544] hover:bg-[#F4F7FB] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 次级下划线 Tab 栏 + 仅看未读开关 */}
        <div className="px-5 border-b border-[#E8EFF8] flex items-center justify-between gap-3 shrink-0 bg-white">
          <div role="tablist" aria-label="通知分类" className="flex items-center gap-6">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'notice'}
              onClick={() => setTab('notice')}
              className={`relative py-3 text-[13.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'notice' ? 'font-semibold text-[#21569E]' : 'font-medium text-[#465B78] hover:text-[#0F2544]'
              }`}
            >
              <span>通知</span>
              {unreadNoticeCount > 0 && (
                <span className="tabular-nums text-[12px] font-semibold text-[#21569E]">
                  {formatBadgeCount(unreadNoticeCount)}
                </span>
              )}
              {tab === 'notice' && (
                <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#21569E]" />
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={tab === 'alert'}
              onClick={() => setTab('alert')}
              className={`relative py-3 text-[13.5px] inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'alert' ? 'font-semibold text-[#21569E]' : 'font-medium text-[#465B78] hover:text-[#0F2544]'
              }`}
            >
              <span>系统告警</span>
              {unreadAlertCount > 0 && (
                <span className="tabular-nums text-[12px] font-semibold text-red-600">
                  {formatBadgeCount(unreadAlertCount)}
                </span>
              )}
              {tab === 'alert' && (
                <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#21569E]" />
              )}
            </button>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={unreadOnly}
            onClick={() => setUnreadOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
              unreadOnly
                ? 'bg-[#EEF4FB] text-[#21569E]'
                : 'text-[#697D9B] hover:text-[#0F2544] hover:bg-[#F4F7FB]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full ${unreadOnly ? 'bg-[#21569E]' : 'bg-[#B8D0EC]'}`}
            />
            仅看未读
          </button>
        </div>

        {/* 滚动消息流：按今天 / 更早分组 */}
        <div className="flex-1 overflow-y-auto bg-[#F7F9FC] px-4 py-3.5 space-y-4">
          {visibleItems.length === 0 ? (
            <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center px-6 space-y-2">
              <div className="w-11 h-11 rounded-xl bg-white border border-[#E6EDF7] flex items-center justify-center text-[#8EA3C0]">
                <Bell className="w-5 h-5" />
              </div>
              <div className="text-[14px] font-medium text-[#0F2544]">
                {unreadOnly ? '当前没有未读消息' : tab === 'alert' ? '暂无活跃系统告警' : '暂无新通知'}
              </div>
              <p className="text-[12.5px] text-[#697D9B]">
                {unreadOnly ? '你已处理完该分组的全部未读提醒，可关闭“仅看未读”查看历史记录。' : '所有业务动态与风险提醒都会实时汇聚于此。'}
              </p>
            </div>
          ) : (
            <>
              {grouped.todayList.length > 0 && (
                <div className="space-y-2.5">
                  <div className="px-1 text-[12px] font-medium text-[#697D9B]">今天</div>
                  <div className="space-y-2.5">{grouped.todayList.map(renderCard)}</div>
                </div>
              )}
              {grouped.earlierList.length > 0 && (
                <div className="space-y-2.5">
                  {grouped.todayList.length > 0 && (
                    <div className="px-1 text-[12px] font-medium text-[#697D9B]">更早</div>
                  )}
                  <div className="space-y-2.5">{grouped.earlierList.map(renderCard)}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </NativeDialog>
  );
}
