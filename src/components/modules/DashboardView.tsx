import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  Gauge,
  Sparkles,
  Target,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import {
  getCrossDeptCollaboration,
  getDepartmentStats,
  getFrequentIssueDistribution,
  getProjectProgress,
  getStrategicDeviationTasks,
  getTodayStr,
  getUserWorkload,
  isApproaching,
  isDueToday,
  isOverdue,
} from '../../utils/metrics';
import { PriorityBadge, StatusBadge } from '../shared/StatusLabels';

type DashboardTab = 'personal' | 'department' | 'strategic' | 'diagnostics';

export function DashboardView() {
  const {
    organization,
    departments,
    users,
    workItems,
    projects,
    executions,
    approvals,
    riskAlerts,
    dependencies,
    currentUserId,
    personalSummaries,
    busyAction,
    generatePersonalSummaryWithAI,
    navigate,
  } = useAppStore();

  const [tab, setTab] = useState<DashboardTab>('personal');
  const todayStr = getTodayStr();
  const currentUser = users.find((u) => u.id === currentUserId) || users[0];
  const [selectedDeptId, setSelectedDeptId] = useState(currentUser?.departmentId || 'dept-prod');
  const personalReport = personalSummaries[currentUserId];

  // 1. Personal metrics
  const myItems = workItems.filter(
    (w) =>
      w.status !== '已取消' &&
      (w.ownerId === currentUserId || (w.assigneeType === 'human' && w.assigneeId === currentUserId))
  );
  const myActive = myItems.filter((w) => w.status !== '已完成');
  const myDueToday = myActive.filter((w) => isDueToday(w, todayStr));
  const myApproaching = myActive.filter((w) => isApproaching(w, todayStr));
  const myOverdue = myActive.filter((w) => isOverdue(w, todayStr));
  const myAgentRunning = workItems.filter(
    (w) => w.ownerId === currentUserId && w.assigneeType === 'agent' && (w.status === '进行中' || w.status === '待验收')
  );
  const myPendingApprovals = approvals.filter((a) => a.status === '待审批' && a.approverId === currentUserId);
  const myRecentCompleted = myItems.filter((w) => w.status === '已完成');
  const myWorkload = currentUser ? getUserWorkload(currentUser, workItems) : null;

  // 2. Department metrics
  const activeDept = departments.find((d) => d.id === selectedDeptId) || departments[0];
  const deptStats = getDepartmentStats(activeDept, workItems, users, executions);
  const deptMembers = users.filter((u) => u.departmentId === activeDept.id);
  const deptProjects = projects.filter((p) => p.departmentId === activeDept.id);
  const deptBlockedItems = workItems.filter(
    (w) => w.departmentId === activeDept.id && (w.status === '阻塞' || isOverdue(w, todayStr))
  );

  // 3. Enterprise Strategic metrics
  const validItems = workItems.filter((w) => w.status !== '已取消');
  const totalCompleted = validItems.filter((w) => w.status === '已完成').length;
  const totalOverdue = validItems.filter((w) => isOverdue(w, todayStr)).length;
  const activeRisks = riskAlerts.filter((r) => r.status !== '已缓解');
  const deviationTasks = getStrategicDeviationTasks(workItems, projects);
  const crossDept = getCrossDeptCollaboration(projects, workItems, departments);

  // 4. Org Value Diagnostics
  const personalRanking = users
    .map((u) => ({
      user: u,
      deptName: departments.find((d) => d.id === u.departmentId)?.name || u.departmentId,
      wl: getUserWorkload(u, workItems),
    }))
    .sort((a, b) => b.wl.valueContributionScore - a.wl.valueContributionScore);

  const deptRanking = departments
    .map((d) => ({
      dept: d,
      stats: getDepartmentStats(d, workItems, users, executions),
    }))
    .sort((a, b) => b.stats.efficiencyIndex - a.stats.efficiencyIndex);

  const frequentIssues = getFrequentIssueDistribution(riskAlerts);
  const crossDeptBottlenecks = dependencies
    .filter((d) => d.type === 'blocks')
    .map((d) => {
      const from = workItems.find((w) => w.id === d.fromWorkItemId);
      const to = workItems.find((w) => w.id === d.toWorkItemId);
      if (!from || !to || from.status === '已完成') return null;
      return { dep: d, from, to };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  return (
    <div className="space-y-5">
      {/* Header & 4 Dashboard Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900">四大管理看板 Dashboard</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            实时服务端日期 <span className="font-mono">{todayStr}</span> · 员工个人 / 部门管理 / 企业战略 / 组织价值诊断均直连统一 SQLite 数据模型
          </p>
        </div>

        <div className="inline-flex flex-wrap bg-white border border-slate-200 rounded-md p-1 gap-1 self-start">
          {[
            { id: 'personal', label: '1. 员工个人看板', icon: UserIcon },
            { id: 'department', label: '2. 部门管理看板', icon: Users },
            { id: 'strategic', label: '3. 企业战略看板', icon: Target },
            { id: 'diagnostics', label: '4. 组织价值诊断看板', icon: Gauge },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as DashboardTab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded transition-colors ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ================= 1. PERSONAL DASHBOARD ================= */}
      {tab === 'personal' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[
              { label: '我的活跃待办', value: myActive.length, sub: `总负荷 ${myWorkload?.loadPercent ?? 0}%`, tone: 'text-slate-900' },
              { label: '今日到期', value: myDueToday.length, sub: '需今日闭环', tone: 'text-blue-700' },
              { label: '即将到期 (3天)', value: myApproaching.length, sub: '提前排期', tone: 'text-amber-700' },
              { label: '已延期任务', value: myOverdue.length, sub: '需立即处置', tone: myOverdue.length > 0 ? 'text-red-600' : 'text-slate-900' },
              { label: 'Agent 协同执行', value: myAgentRunning.length, sub: '可随时干预', tone: 'text-indigo-700' },
              { label: '待我审批验收', value: myPendingApprovals.length, sub: '授权与终审', tone: 'text-emerald-700' },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">{k.label}</div>
                <div className={`text-2xl font-bold font-mono tabular-nums mt-1 ${k.tone}`}>{k.value}</div>
                <div className="text-[11px] text-slate-400 mt-1">{k.sub}</div>
              </div>
            ))}
          </div>

          {/* AI Personal Work Summary & Value Ledger */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  AI 个人工作总结与价值台账 — {currentUser?.name}（{currentUser?.title}）
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  基于库内真实任务完成记录、按期交付率与业务价值分类，由真实大模型实时提炼个人工作价值报告
                </p>
              </div>
              <button
                type="button"
                disabled={busyAction === 'personal-summary'}
                onClick={() => void generatePersonalSummaryWithAI(currentUserId)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 rounded-md"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{busyAction === 'personal-summary' ? 'AI 汇总中...' : '生成 AI 个人工作总结'}</span>
              </button>
            </div>

            {personalReport ? (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div className="bg-indigo-50/40 border border-indigo-200/80 rounded-md p-3.5 text-xs text-slate-800 leading-relaxed">
                  <div className="flex items-center justify-between mb-1 text-[11px] text-indigo-700 font-mono">
                    <span>生成时间：{personalReport.generatedAt}</span>
                    <span>模型：{personalReport.llmModel}</span>
                  </div>
                  {personalReport.summaryText}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="border border-slate-200 rounded-md p-3">
                    <div className="font-semibold text-emerald-800 mb-1.5">核心交付亮点</div>
                    <ul className="space-y-1 text-slate-600 list-disc pl-4">
                      {personalReport.highlights.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="border border-slate-200 rounded-md p-3">
                    <div className="font-semibold text-amber-800 mb-1.5">当前阻塞与风险</div>
                    <ul className="space-y-1 text-slate-600 list-disc pl-4">
                      {personalReport.risksAndBlockers.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="border border-slate-200 rounded-md p-3">
                    <div className="font-semibold text-blue-800 mb-1.5">下阶段重点建议</div>
                    <ul className="space-y-1 text-slate-600 list-disc pl-4">
                      {personalReport.nextPriorities.map((h, i) => (
                        <li key={i}>{h}</li>
                      ))}
                    </ul>
                  </div>
                </div>
                {personalReport.valueLedger.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-t border-slate-100">
                      <thead className="text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2">业务价值维度</th>
                          <th className="py-2 text-right">已完成任务</th>
                          <th className="py-2 text-right">投入工作点数</th>
                          <th className="py-2 text-right">按期交付率</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {personalReport.valueLedger.map((row) => (
                          <tr key={row.category}>
                            <td className="py-2 font-sans font-medium text-slate-800">{row.category}</td>
                            <td className="py-2 text-right">{row.completedCount}</td>
                            <td className="py-2 text-right">{row.effortPoints} pt</td>
                            <td className="py-2 text-right text-emerald-700">{row.onTimeRate}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-3">
                点击右上角「生成 AI 个人工作总结」，系统将基于当前库内 {myItems.length} 项个人关联工作事项调用服务端大模型输出可追溯价值总结。
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">我的待办工作事项 ({myActive.length})</span>
                <button
                  type="button"
                  onClick={() => navigate('workitems', { filterOwnerId: currentUserId })}
                  className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1"
                >
                  全部任务 <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {myActive.slice(0, 8).map((wi) => (
                  <button
                    key={wi.id}
                    type="button"
                    onClick={() => navigate('workitems', { workItemId: wi.id })}
                    className="w-full text-left px-4 py-3 hover:bg-slate-50 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono text-slate-400">{wi.id}</span>
                        <PriorityBadge priority={wi.priority} />
                        <span className="font-medium text-slate-900 truncate">{wi.title}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1">
                        {wi.startDate} ~ {wi.dueDate} · 价值：{wi.businessValueCategory}
                      </div>
                    </div>
                    <StatusBadge status={wi.status} />
                  </button>
                ))}
              </div>
            </div>

            <div className="xl:col-span-5 space-y-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-600" />
                  <span>等待我审批与验收 ({myPendingApprovals.length})</span>
                </div>
                {myPendingApprovals.length === 0 ? (
                  <div className="text-xs text-slate-400">当前无待审批事项</div>
                ) : (
                  <div className="space-y-2">
                    {myPendingApprovals.map((ap) => (
                      <div key={ap.id} className="border border-slate-200 rounded p-2.5 text-xs flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 line-clamp-1">{ap.title}</span>
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              ap.targetType === 'discovery'
                                ? 'discovery'
                                : ap.targetType === 'agent_plan'
                                  ? 'agents'
                                  : 'workitems',
                              ap.targetType === 'work_acceptance' ? { workItemId: ap.targetId } : undefined
                            )
                          }
                          className="text-blue-600 hover:underline shrink-0"
                        >
                          去处理
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>近期已完成交付 ({myRecentCompleted.length})</span>
                </div>
                {myRecentCompleted.slice(0, 4).map((wi) => (
                  <div key={wi.id} className="text-xs flex items-center justify-between text-slate-600">
                    <span className="truncate">{wi.title}</span>
                    <span className="font-mono text-[11px] text-slate-400 shrink-0 ml-2">
                      {wi.completedAt || todayStr}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 2. DEPARTMENT DASHBOARD ================= */}
      {tab === 'department' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4 text-slate-500" />
              <span className="text-xs font-semibold text-slate-800">选择观察部门：</span>
              <select
                value={activeDept.id}
                onChange={(e) => setSelectedDeptId(e.target.value)}
                className="text-xs border border-slate-300 rounded px-2.5 py-1 bg-white font-medium"
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-slate-500">{activeDept.description}</span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
            {[
              { label: '部门任务总量', value: deptStats.total },
              { label: '任务完成率', value: `${deptStats.completionRate}%` },
              { label: '活跃延期率', value: `${deptStats.overdueRate}%` },
              { label: '阻塞任务数', value: deptStats.blocked },
              { label: 'Agent 协同数', value: deptStats.agentCount },
              { label: '部门效能指数', value: deptStats.efficiencyIndex },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">{k.label}</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">{k.value}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-xs font-bold text-slate-900">部门成员负载与技能分布</h3>
              <div className="space-y-3">
                {deptMembers.map((m) => {
                  const wl = getUserWorkload(m, workItems);
                  return (
                    <div key={m.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">
                          {m.name} · <span className="text-slate-500">{m.title}</span>
                        </span>
                        <span
                          className={`font-mono tabular-nums ${
                            wl.loadPercent >= 100 ? 'text-red-600 font-bold' : 'text-slate-600'
                          }`}
                        >
                          {wl.activePoints}/{m.weeklyCapacityPoints} pt ({wl.loadPercent}%)
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${wl.loadPercent >= 100 ? 'bg-red-500' : wl.loadPercent >= 80 ? 'bg-amber-500' : 'bg-blue-600'}`}
                          style={{ width: `${Math.min(100, wl.loadPercent)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-xs font-bold text-slate-900">部门阻塞与延期任务 ({deptBlockedItems.length})</h3>
              <div className="space-y-2">
                {deptBlockedItems.length === 0 ? (
                  <div className="text-xs text-slate-400">本部门当前无阻塞或延期任务</div>
                ) : (
                  deptBlockedItems.map((wi) => (
                    <button
                      key={wi.id}
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: wi.id })}
                      className="w-full text-left border border-slate-200 rounded p-3 hover:bg-slate-50 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-slate-900 truncate">
                        {wi.id} · {wi.title}
                      </span>
                      <StatusBadge status={wi.status} />
                    </button>
                  ))
                )}
              </div>
              <div className="pt-2 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-700 mb-2">关联项目进度</div>
                {deptProjects.map((p) => {
                  const prog = getProjectProgress(p.id, workItems);
                  return (
                    <div key={p.id} className="flex items-center justify-between text-xs py-1">
                      <button
                        type="button"
                        onClick={() => navigate('projects', { projectId: p.id })}
                        className="text-blue-700 hover:underline truncate"
                      >
                        {p.code} {p.name}
                      </button>
                      <span className="font-mono tabular-nums text-slate-600">{prog.percent}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= 3. ENTERPRISE STRATEGIC DASHBOARD ================= */}
      {tab === 'strategic' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: '全企业活跃工作', value: validItems.length - totalCompleted },
              { label: '全企业完成率', value: `${Math.round((totalCompleted / Math.max(validItems.length, 1)) * 100)}%` },
              { label: '已延期高风险项', value: totalOverdue },
              { label: '战略偏离/受阻任务', value: deviationTasks.length },
              { label: '活跃风控预警', value: activeRisks.length },
            ].map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">{k.label}</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">{k.value}</div>
              </div>
            ))}
          </div>

          {/* Strategic Goals Progress */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">企业年度/季度战略目标落地追踪</h3>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {organization.strategicGoals.map((goal) => {
                const linkedProjects = projects.filter((p) => p.strategicGoalId === goal.id);
                const linkedItems = validItems.filter(
                  (w) => w.projectId && linkedProjects.some((p) => p.id === w.projectId)
                );
                const done = linkedItems.filter((w) => w.status === '已完成').length;
                const pct = linkedItems.length === 0 ? 0 : Math.round((done / linkedItems.length) * 100);
                return (
                  <div key={goal.id} className="border border-slate-200 rounded-md p-4 space-y-2">
                    <div className="text-[11px] font-mono text-blue-700">{goal.quarter}</div>
                    <div className="text-xs font-bold text-slate-900">{goal.title}</div>
                    <div className="text-[11px] text-slate-500">目标指标：{goal.targetMetric}</div>
                    <div className="pt-1">
                      <div className="flex justify-between text-xs font-mono tabular-nums mb-1">
                        <span>支撑项目 {linkedProjects.length} 个 / 任务 {linkedItems.length} 项</span>
                        <span className="font-bold text-slate-900">{pct}%</span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-600" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Strategic Deviation Tasks */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600" />
                <span>战略偏离与高优受阻任务识别 ({deviationTasks.length})</span>
              </h3>
              <span className="text-[11px] text-slate-500">判定规则：未关联战略项目的进行中任务 ∪ 阻塞/延期的 P0/P1 核心任务</span>
            </div>
            <div className="divide-y divide-slate-100">
              {deviationTasks.map((w) => (
                <div key={w.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-slate-400">{w.id}</span>
                    <PriorityBadge priority={w.priority} />
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: w.id })}
                      className="font-medium text-slate-900 hover:text-blue-700 truncate"
                    >
                      {w.title}
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-red-600">
                      {!w.projectId ? '未关联战略项目' : w.status === '阻塞' ? '战略核心任务阻塞' : '战略核心任务已延期'}
                    </span>
                    <StatusBadge status={w.status} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Cross-department collaboration */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-bold text-slate-900 mb-3">跨部门协同项目全景</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {crossDept.map((row) => (
                <div key={row.project.id} className="border border-slate-200 rounded-md p-3.5 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => navigate('projects', { projectId: row.project.id })}
                      className="font-bold text-slate-900 hover:text-blue-700"
                    >
                      {row.project.code} · {row.project.name}
                    </button>
                    <span className="font-mono font-bold text-blue-700 tabular-nums">{row.progress.percent}%</span>
                  </div>
                  <div className="text-slate-500">协同部门（{row.deptCount}）：{row.involvedDepartments.join(' / ')}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================= 4. ORGANIZATIONAL VALUE DIAGNOSTICS DASHBOARD ================= */}
      {tab === 'diagnostics' && (
        <div className="space-y-5">
          {/* Transparent Metric Formula Notice */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs text-slate-600 space-y-1">
            <div className="font-bold text-slate-900">组织价值诊断透明口径（所有指标均可下钻至原始任务与证据）</div>
            <div>• 个人价值贡献指数 = 已完成工作量点数 × 1.4 + 按期交付率 × 0.3 + 高复杂度完成数 × 10</div>
            <div>• 部门效能指数 = 部门任务完成率 × 55% + (100 - 活跃延期率) × 30% + min(Agent协同任务数 × 10, 15)</div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Personal Value Contribution Ranking */}
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-bold text-slate-900 mb-3">个人价值贡献排行（点击可下钻成员任务）</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2">排名</th>
                      <th className="py-2">成员 / 部门</th>
                      <th className="py-2 text-right">完成点数</th>
                      <th className="py-2 text-right">按期率</th>
                      <th className="py-2 text-right">Agent 协同</th>
                      <th className="py-2 text-right">价值贡献指数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {personalRanking.slice(0, 8).map((row, idx) => (
                      <tr
                        key={row.user.id}
                        onClick={() => navigate('workitems', { filterOwnerId: row.user.id })}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-2 font-mono text-slate-400">#{idx + 1}</td>
                        <td className="py-2">
                          <span className="font-semibold text-slate-900">{row.user.name}</span>
                          <span className="text-slate-500 ml-1.5">{row.deptName}</span>
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums">{row.wl.completedPoints} pt</td>
                        <td className="py-2 text-right font-mono tabular-nums text-emerald-700">{row.wl.onTimeRate}%</td>
                        <td className="py-2 text-right font-mono tabular-nums text-indigo-700">{row.wl.agentCollabRate}%</td>
                        <td className="py-2 text-right font-mono font-bold tabular-nums text-blue-700">
                          {row.wl.valueContributionScore}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Department Efficiency Ranking */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">部门综合效能排行</h3>
              <div className="space-y-3">
                {deptRanking.map((row, idx) => (
                  <button
                    key={row.dept.id}
                    type="button"
                    onClick={() => navigate('workitems', { filterDeptId: row.dept.id })}
                    className="w-full text-left space-y-1 hover:opacity-80"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900">
                        #{idx + 1} {row.dept.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-600">
                        完成 {row.stats.completionRate}% · 延期 {row.stats.overdueRate}% ·{' '}
                        <strong className="text-blue-700">效能 {row.stats.efficiencyIndex}</strong>
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-indigo-600" style={{ width: `${row.stats.efficiencyIndex}%` }} />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Frequent Issues Distribution */}
            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">高频问题与风险分布</h3>
              <div className="space-y-2.5">
                {frequentIssues.map((item) => (
                  <div key={item.type} className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
                    <span className="font-medium text-slate-800">{item.type}</span>
                    <span className="font-mono tabular-nums text-slate-600">
                      累计 {item.total} 起 · <span className="text-red-600 font-semibold">活跃 {item.active}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Organizational Collaboration Bottlenecks */}
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Bot className="w-4 h-4 text-red-600" />
                <span>组织跨部门协作阻塞瓶颈 ({crossDeptBottlenecks.length})</span>
              </h3>
              <div className="space-y-2">
                {crossDeptBottlenecks.map(({ dep, from, to }) => (
                  <div key={dep.id} className="border border-slate-200 rounded-md p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900">
                        阻塞源 {from.id} ({from.status}) → 受阻任务 {to.id} ({to.status})
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate('workitems', { workItemId: from.id })}
                        className="text-blue-600 hover:underline"
                      >
                        定位阻塞源
                      </button>
                    </div>
                    <div className="text-slate-600">
                      {from.title} → {to.title}
                    </div>
                    {dep.note && <div className="text-[11px] text-amber-700">瓶颈说明：{dep.note}</div>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
