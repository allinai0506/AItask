import { ArrowRight, Bot, CheckCircle2, Clock, Compass, Inbox, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { TODAY_STR } from '../../data/seedOrgAndSources';
import { useAppStore } from '../../store/useAppStore';
import {
  getCrossDeptCollaboration,
  getDepartmentStats,
  getProjectProgress,
  getUserWorkload,
  isApproaching,
  isDueToday,
  isOverdue,
} from '../../utils/metrics';
import { AssigneeDisplay, PriorityText, WorkItemStatusText } from '../shared/StatusLabels';

type DashboardTab = 'personal' | 'department' | 'enterprise';

export function DashboardView() {
  const {
    organization,
    departments,
    users,
    agents,
    workItems,
    projects,
    executions,
    approvals,
    signals,
    discoveries,
    riskAlerts,
    currentUserId,
    navigate,
  } = useAppStore();

  const currentUser = users.find((u) => u.id === currentUserId) || users[1];
  const [tab, setTab] = useState<DashboardTab>('personal');
  const [selectedDeptId, setSelectedDeptId] = useState<string>(currentUser.departmentId);

  const validItems = workItems.filter((w) => w.status !== '已取消');
  const myItems = validItems.filter(
    (w) => w.ownerId === currentUser.id || (w.assigneeType === 'human' && w.assigneeId === currentUser.id)
  );
  const myTodo = myItems.filter((w) => w.status !== '已完成');
  const myToday = myItems.filter((w) => isDueToday(w));
  const myApproaching = myItems.filter((w) => isApproaching(w));
  const myOverdue = validItems.filter((w) => isOverdue(w));
  const myRecentDone = validItems.filter((w) => w.status === '已完成').slice(0, 5);
  const activeAgentExecs = executions.filter((e) => e.status === '执行中' || e.status === '待验收');
  const pendingApprovals = approvals.filter((a) => a.status === '待审批');

  const selectedDept = departments.find((d) => d.id === selectedDeptId) || departments[1];
  const deptStats = getDepartmentStats(selectedDept, workItems, users, executions);
  const deptMembers = users.filter((u) => u.departmentId === selectedDept.id);
  const deptProjects = projects.filter(
    (p) => p.departmentId === selectedDept.id || workItems.some((w) => w.projectId === p.id && w.departmentId === selectedDept.id)
  );
  const deptBlocked = validItems.filter((w) => w.departmentId === selectedDept.id && (w.status === '阻塞' || isOverdue(w)));

  const totalCompleted = validItems.filter((w) => w.status === '已完成').length;
  const totalCompletionRate = validItems.length === 0 ? 0 : Math.round((totalCompleted / validItems.length) * 100);
  const totalActive = validItems.filter((w) => w.status !== '已完成').length;
  const totalOverdue = validItems.filter((w) => isOverdue(w)).length;
  const totalOverdueRate = totalActive === 0 ? 0 : Math.round((totalOverdue / totalActive) * 100);
  const crossDept = getCrossDeptCollaboration(projects, workItems, departments);

  return (
    <div className="space-y-6">
      {/* Header & Role View Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            {tab === 'personal'
              ? `${currentUser.name}的工作台`
              : tab === 'department'
                ? `${selectedDept.name} · 部门工作台`
                : `${organization.name} · 企业管理驾驶舱`}
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            基准日期 <span className="font-mono">{TODAY_STR}</span> · 所有统计均实时聚合自统一 WorkItem 数据模型
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          {(
            [
              { id: 'personal', label: '个人工作台' },
              { id: 'department', label: '部门工作台' },
              { id: 'enterprise', label: '企业驾驶舱' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Quick Closed-Loop Workflow Banner (Compact, functional shortcuts for all 5 flows) */}
      <div className="bg-white border border-slate-200 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            <span className="font-semibold text-slate-900">AI 工作闭环待办入口</span>
            <span className="mx-2 text-slate-300">·</span>
            <span>
              收件箱待处理 <strong className="font-mono text-slate-900">{signals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length}</strong> 条
            </span>
            <span className="mx-2 text-slate-300">·</span>
            <span>
              AI 主动发现待评估 <strong className="font-mono text-slate-900">{discoveries.filter((d) => d.status === '待评估').length}</strong> 项
            </span>
            <span className="mx-2 text-slate-300">·</span>
            <span>
              待处置风险 <strong className="font-mono text-red-700">{riskAlerts.filter((r) => r.status !== '已缓解').length}</strong> 项
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('inbox', { signalId: 'SIG-2026-091' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
            >
              <Inbox className="w-3.5 h-3.5" />
              处理会议纪要信号
            </button>
            <button
              type="button"
              onClick={() => navigate('discovery', { discoveryId: 'DISC-301' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap"
            >
              <Compass className="w-3.5 h-3.5" />
              审核 AI 立项发现
            </button>
            <button
              type="button"
              onClick={() => navigate('risks', { riskId: 'RISK-401' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 rounded-md whitespace-nowrap"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              处置延期与阻塞
            </button>
          </div>
        </div>
      </div>

      {/* ==================== PERSONAL WORKSPACE ==================== */}
      {tab === 'personal' && (
        <div className="space-y-6">
          {/* 4-column KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">我的待办 / 今日到期</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">{myTodo.length}</span>
                <span className="text-xs text-amber-700 font-mono">今日 {myToday.length} · 即将到期 {myApproaching.length}</span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">全局已延期任务</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-semibold font-mono tabular-nums text-red-700">{myOverdue.length}</span>
                <button
                  type="button"
                  onClick={() => navigate('risks')}
                  className="text-xs text-red-600 hover:underline"
                >
                  前往风险中心
                </button>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Agent 正在执行 / 待验收</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-semibold font-mono tabular-nums text-indigo-700">{activeAgentExecs.length}</span>
                <button
                  type="button"
                  onClick={() => navigate('agents')}
                  className="text-xs text-indigo-600 hover:underline"
                >
                  查看执行轨迹
                </button>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">等待我审批与验收</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-2xl font-semibold font-mono tabular-nums text-blue-700">{pendingApprovals.length}</span>
                <span className="text-xs text-slate-500">含立项 / 验收 / 授权</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 cols: My Tasks + Overdue / Approaching */}
            <div className="lg:col-span-2 space-y-6">
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">我的待办与重点推进任务</h2>
                  <button
                    type="button"
                    onClick={() => navigate('workitems', { filterOwnerId: currentUser.id })}
                    className="text-xs text-blue-600 hover:text-blue-800 inline-flex items-center gap-1"
                  >
                    查看全部 <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {myTodo.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-500">当前视角下暂无待办任务</div>
                  ) : (
                    myTodo.map((wi) => (
                      <div
                        key={wi.id}
                        onClick={() => navigate('workitems', { workItemId: wi.id })}
                        className="px-4 py-3 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-4 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs text-slate-500 mb-0.5">
                            <span className="font-mono text-slate-600">{wi.id}</span>
                            <span>·</span>
                            <PriorityText priority={wi.priority} />
                            <span>·</span>
                            <span>来源 {wi.sourceSystem} ({wi.sourceExternalId})</span>
                          </div>
                          <div className="text-sm font-medium text-slate-900 truncate">{wi.title}</div>
                        </div>
                        <div className="flex items-center gap-4 shrink-0">
                          <AssigneeDisplay
                            assigneeType={wi.assigneeType}
                            assigneeId={wi.assigneeId}
                            users={users}
                            agents={agents}
                          />
                          <WorkItemStatusText status={wi.status} />
                          <span
                            className={`font-mono text-xs tabular-nums ${
                              isOverdue(wi) ? 'text-red-700 font-semibold' : isDueToday(wi) ? 'text-amber-700 font-medium' : 'text-slate-500'
                            }`}
                          >
                            {wi.dueDate}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* Agent Executing Tasks */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Agent 正在执行与待验收任务</h2>
                  <button
                    type="button"
                    onClick={() => navigate('agents')}
                    className="text-xs text-blue-600 hover:text-blue-800 inline-flex items-center gap-1"
                  >
                    进入调度中心 <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {activeAgentExecs.map((ex) => {
                    const wi = workItems.find((w) => w.id === ex.workItemId);
                    const ag = agents.find((a) => a.id === ex.agentId);
                    return (
                      <div
                        key={ex.id}
                        onClick={() => navigate('workitems', { workItemId: ex.workItemId })}
                        className="px-4 py-3 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-xs text-slate-500 mb-0.5">
                            <Bot className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <span className="font-medium text-indigo-700">{ag?.name}</span>
                            <span>·</span>
                            <span className="font-mono">{ex.id}</span>
                          </div>
                          <div className="text-sm font-medium text-slate-900 truncate">{wi?.title || ex.workItemId}</div>
                          <div className="text-xs text-slate-500 mt-0.5 truncate">当前步骤：{ex.currentStepTitle}</div>
                        </div>
                        <div className="w-32 shrink-0 text-right">
                          <div className="text-xs font-mono tabular-nums text-slate-700 mb-1">
                            {ex.status} · {ex.progressPercent}%
                          </div>
                          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${ex.status === '待验收' ? 'bg-indigo-600' : 'bg-blue-600'}`}
                              style={{ width: `${ex.progressPercent}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>

            {/* Right Col: Pending Approvals + Recently Completed */}
            <div className="space-y-6">
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">等待我审批与验收</h2>
                  <span className="font-mono text-xs text-slate-500">{pendingApprovals.length} 项</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {pendingApprovals.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">所有待审批事项已处理完毕</div>
                  ) : (
                    pendingApprovals.map((ap) => (
                      <div key={ap.id} className="p-4 space-y-2">
                        <div className="text-xs text-slate-500 flex items-center justify-between">
                          <span>
                            {ap.targetType === 'work_acceptance'
                              ? '交付验收终审'
                              : ap.targetType === 'discovery'
                                ? 'AI 发现立项审批'
                                : 'Agent 高风险授权'}
                          </span>
                          <span className="font-mono">{ap.createdAt.slice(5)}</span>
                        </div>
                        <div className="text-sm font-medium text-slate-900 leading-snug">{ap.title}</div>
                        <button
                          type="button"
                          onClick={() => {
                            if (ap.targetType === 'discovery') navigate('discovery', { discoveryId: ap.targetId });
                            else navigate('workitems', { workItemId: ap.targetId });
                          }}
                          className="text-xs font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1"
                        >
                          前往审核处理 <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-slate-900">最近完成与已验收工作</h2>
                </div>
                <div className="divide-y divide-slate-100">
                  {myRecentDone.map((wi) => (
                    <div
                      key={wi.id}
                      onClick={() => navigate('workitems', { workItemId: wi.id })}
                      className="px-4 py-3 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 text-xs text-emerald-700 mb-0.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span className="font-mono">{wi.id}</span>
                        <span className="text-slate-400">· 验收于 {wi.completedAt || TODAY_STR}</span>
                      </div>
                      <div className="text-xs font-medium text-slate-800 line-clamp-1">{wi.title}</div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ==================== DEPARTMENT WORKSPACE (Flow E) ==================== */}
      {tab === 'department' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            {departments.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedDeptId(d.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                  selectedDeptId === d.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
                }`}
              >
                {d.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">部门任务总量</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">{deptStats.total}</div>
              <div className="text-[11px] text-slate-400 mt-1">进行中 {deptStats.active} · 已完成 {deptStats.completed}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">任务完成率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">{deptStats.completionRate}%</div>
              <div className="text-[11px] text-slate-400 mt-1">口径：已完成 ÷ 非取消任务</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">部门延期率</div>
              <div className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${deptStats.overdueRate > 0 ? 'text-red-700' : 'text-slate-900'}`}>
                {deptStats.overdueRate}%
              </div>
              <div className="text-[11px] text-slate-400 mt-1">已延期 {deptStats.overdue} 项</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">阻塞任务数</div>
              <div className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${deptStats.blocked > 0 ? 'text-red-700' : 'text-slate-900'}`}>
                {deptStats.blocked}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">点击右侧列表可下钻处置</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">Agent 协同执行</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-indigo-700">{deptStats.agentCount}</div>
              <div className="text-[11px] text-slate-400 mt-1">累计执行批次 {deptStats.executionCount}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Member Workload Drill-down */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">部门成员任务负载（点击下钻任务）</h2>
                  <p className="text-[11px] text-slate-500">按复杂度加权点数 ÷ 周标准容量计算，避免按条数片面衡量</p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('workitems', { filterDeptId: selectedDept.id, filterOwnerId: null })}
                  className="text-xs text-blue-600 hover:underline whitespace-nowrap"
                >
                  查看部门全部任务
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {deptMembers.map((member) => {
                  const wl = getUserWorkload(member, workItems);
                  const barWidth = Math.min(wl.loadPercent, 100);
                  const over = wl.loadPercent > 90;
                  return (
                    <div
                      key={member.id}
                      onClick={() => navigate('workitems', { filterOwnerId: member.id, filterDeptId: null })}
                      className="px-4 py-3.5 hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-6 h-6 rounded text-[11px] font-medium text-white inline-flex items-center justify-center"
                            style={{ backgroundColor: member.avatarColor }}
                          >
                            {member.initials}
                          </span>
                          <span className="font-medium text-slate-900">{member.name}</span>
                          <span className="text-slate-400">· {member.title}</span>
                        </div>
                        <div className="font-mono tabular-nums text-slate-600">
                          活跃 {wl.activeCount} 项 · {wl.activePoints}/{member.weeklyCapacityPoints} pt ·{' '}
                          <span className={over ? 'text-red-700 font-semibold' : 'text-slate-900 font-medium'}>
                            {wl.loadPercent}%
                          </span>
                        </div>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${over ? 'bg-red-600' : wl.loadPercent > 70 ? 'bg-amber-500' : 'bg-blue-600'}`}
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Department Projects & Blocked Tasks */}
            <div className="space-y-6">
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-slate-900">关联项目进度（点击进入项目详情）</h2>
                </div>
                <div className="divide-y divide-slate-100">
                  {deptProjects.map((prj) => {
                    const prog = getProjectProgress(prj.id, workItems);
                    return (
                      <div
                        key={prj.id}
                        onClick={() => navigate('projects', { projectId: prj.id })}
                        className="px-4 py-3 hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-3 mb-1.5">
                          <div className="text-sm font-medium text-slate-900 truncate">
                            <span className="font-mono text-xs text-slate-500 mr-2">{prj.code}</span>
                            {prj.name}
                          </div>
                          <span className="font-mono text-xs tabular-nums text-slate-700 shrink-0">
                            {prog.completed}/{prog.total} ({prog.percent}%)
                          </span>
                        </div>
                        <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${prj.status === '有风险' ? 'bg-amber-500' : 'bg-blue-600'}`}
                            style={{ width: `${prog.percent}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-slate-900">部门阻塞与延期关注事项</h2>
                </div>
                <div className="divide-y divide-slate-100">
                  {deptBlocked.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">当前部门无阻塞或延期任务</div>
                  ) : (
                    deptBlocked.map((wi) => (
                      <div
                        key={wi.id}
                        onClick={() => navigate('workitems', { workItemId: wi.id })}
                        className="px-4 py-3 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-mono text-slate-500">
                            {wi.id} · 截止 {wi.dueDate}
                          </div>
                          <div className="text-sm font-medium text-slate-900 truncate">{wi.title}</div>
                        </div>
                        <WorkItemStatusText status={wi.status} />
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ==================== ENTERPRISE EXECUTIVE COCKPIT ==================== */}
      {tab === 'enterprise' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">企业有效工作事项</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-slate-900">{validItems.length}</div>
              <div className="text-[11px] text-slate-400 mt-1">已完成 {totalCompleted} · 活跃 {totalActive}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">企业整体完成率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-emerald-700">{totalCompletionRate}%</div>
              <div className="text-[11px] text-slate-400 mt-1">统一 WorkItem 实时口径</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">活跃任务延期率</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-red-700">{totalOverdueRate}%</div>
              <div className="text-[11px] text-slate-400 mt-1">延期 {totalOverdue} 项 · 风险告警 {riskAlerts.filter((r) => r.status !== '已缓解').length} 项</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">活跃专项项目</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-blue-700">{projects.length}</div>
              <div className="text-[11px] text-slate-400 mt-1">覆盖 3 项 Q4 战略目标</div>
            </div>
          </div>

          {/* Strategic Goals Alignment */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Q4 战略目标关联与项目进度</h2>
            </div>
            <div className="divide-y divide-slate-100">
              {organization.strategicGoals.map((sg) => {
                const linkedProjects = projects.filter((p) => p.strategicGoalId === sg.id);
                const linkedItems = validItems.filter((w) => linkedProjects.some((p) => p.id === w.projectId));
                const doneCount = linkedItems.filter((w) => w.status === '已完成').length;
                const pct = linkedItems.length === 0 ? 0 : Math.round((doneCount / linkedItems.length) * 100);
                return (
                  <div key={sg.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1 flex-1">
                      <div className="text-xs text-slate-500">
                        {sg.quarter} · 牵头部门 {departments.find((d) => d.id === sg.ownerDeptId)?.name} · 关联项目 {linkedProjects.length} 个
                      </div>
                      <div className="text-sm font-semibold text-slate-900">{sg.title}</div>
                      <div className="text-xs text-slate-500">目标衡量：{sg.targetMetric}</div>
                    </div>
                    <div className="lg:w-64 shrink-0">
                      <div className="flex justify-between text-xs font-mono tabular-nums mb-1">
                        <span className="text-slate-600">关联任务 {doneCount}/{linkedItems.length}</span>
                        <span className="font-semibold text-slate-900">{pct}%</span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* All Departments Status Table */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">各部门工作状态总览（点击下钻）</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-4">部门</th>
                      <th className="py-2.5 px-3 text-right">任务数</th>
                      <th className="py-2.5 px-3 text-right">完成率</th>
                      <th className="py-2.5 px-3 text-right">延期 / 阻塞</th>
                      <th className="py-2.5 px-4 text-right">Agent 协同</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {departments.map((d) => {
                      const st = getDepartmentStats(d, workItems, users, executions);
                      return (
                        <tr
                          key={d.id}
                          onClick={() => {
                            setSelectedDeptId(d.id);
                            setTab('department');
                          }}
                          className="hover:bg-slate-50 cursor-pointer"
                        >
                          <td className="py-2.5 px-4 font-medium text-slate-900">{d.name}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">{st.total}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">{st.completionRate}%</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-700">
                            {st.overdue} / {st.blocked}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-indigo-700">{st.agentCount}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Cross-department Collaboration */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">跨部门协同项目矩阵</h2>
              </div>
              <div className="divide-y divide-slate-100">
                {crossDept.map(({ project, involvedDepartments, progress }) => (
                  <div
                    key={project.id}
                    onClick={() => navigate('projects', { projectId: project.id })}
                    className="px-4 py-3 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">{project.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        协同部门（{involvedDepartments.length}）：{involvedDepartments.join(' · ') || '待拆解'}
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-mono text-xs tabular-nums">
                      <div className="text-slate-900 font-medium">{progress.percent}%</div>
                      <div className={project.status === '有风险' ? 'text-amber-700' : 'text-slate-400'}>{project.status}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
