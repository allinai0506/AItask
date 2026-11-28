import {
  Activity,
  BarChart3,
  Bot,
  Briefcase,
  Building2,
  CheckSquare,
  Compass,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Plug,
  Plus,
  RotateCcw,
  ScanLine,
  Smartphone,
  X,
} from 'lucide-react';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { NavModule, ViewportMode } from '../../types/domain';
import { CreateWorkItemModal } from '../shared/CreateWorkItemModal';

const NAV_GROUPS: {
  label: string;
  items: { id: NavModule; label: string; icon: typeof LayoutDashboard }[];
}[] = [
  {
    label: '工作与信号入口',
    items: [
      { id: 'dashboard', label: '四大管理看板', icon: LayoutDashboard },
      { id: 'inbox', label: '统一收件箱 & 采集', icon: Inbox },
      { id: 'discovery', label: 'AI 工作发现', icon: Compass },
    ],
  },
  {
    label: '组织与协同执行',
    items: [
      { id: 'projects', label: '项目管理', icon: Briefcase },
      { id: 'workitems', label: '任务管理', icon: CheckSquare },
      { id: 'agents', label: 'Agent 与 Skill 调度', icon: Bot },
      { id: 'risks', label: '自动风控与催办', icon: Activity },
    ],
  },
  {
    label: '价值与企业治理',
    items: [
      { id: 'analytics', label: '组织价值诊断', icon: BarChart3 },
      { id: 'integrations', label: '连接器与低代码流', icon: Plug },
      { id: 'organization', label: '组织、RBAC 与审计', icon: Building2 },
    ],
  },
];

const MODULE_TITLES: Record<NavModule, string> = {
  dashboard: '四大管理看板 Dashboard',
  inbox: '统一收件箱 & 现场信息采集',
  discovery: 'AI 工作发现中心',
  projects: '企业项目管理',
  workitems: '工作事项 Work Items',
  agents: 'Master Agent & Skill 调度中心',
  risks: '自动风控与跟进催办闭环',
  analytics: '组织价值诊断与结果分析',
  integrations: '企业连接器、映射与低代码编排',
  organization: '组织架构、服务端 RBAC 与审计',
};

const VIEWPORT_OPTIONS: { id: ViewportMode; label: string; icon: typeof Monitor }[] = [
  { id: 'pc', label: 'PC 桌面', icon: Monitor },
  { id: 'mobile', label: '移动端', icon: Smartphone },
  { id: 'pda', label: '工业 PDA', icon: ScanLine },
];

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeModule,
    viewportMode,
    setViewportMode,
    navigate,
    signals,
    discoveries,
    riskAlerts,
    workItems,
    users,
    currentUserId,
    currentRole,
    authStatus,
    logout,
    changePassword,
    busyAction,
    selectedWorkItemId,
    selectedProjectId,
    toastMessage,
    clearToast,
    resetDemoData,
    updateWorkItem,
    submitManualSignal,
    permissions,
  } = useAppStore();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [pdaNote, setPdaNote] = useState('');

  const pendingInboxCount = signals.filter(
    (s) => s.status === '待 AI 处理' || s.status === '待人工确认'
  ).length;
  const pendingDiscoveryCount = discoveries.filter((d) => d.status === '待评估').length;
  const activeRiskCount = riskAlerts.filter((r) => r.status !== '已缓解').length;
  const currentUser = users.find((u) => u.id === currentUserId) || users[0];

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => clearToast(), 4200);
    return () => clearTimeout(timer);
  }, [toastMessage, clearToast]);

  const getCounter = (id: NavModule): number | null => {
    if (id === 'inbox' && pendingInboxCount > 0) return pendingInboxCount;
    if (id === 'discovery' && pendingDiscoveryCount > 0) return pendingDiscoveryCount;
    if (id === 'risks' && activeRiskCount > 0) return activeRiskCount;
    return null;
  };

  const breadcrumbTrail = () => {
    const parts = [MODULE_TITLES[activeModule]];
    if (activeModule === 'workitems' && selectedWorkItemId) parts.push(selectedWorkItemId);
    if (activeModule === 'projects' && selectedProjectId) parts.push(selectedProjectId);
    return parts;
  };

  // Dedicated Industrial PDA Field Operation Mode (High-Contrast, Large Touch Targets, Live SQLite Sync)
  if (viewportMode === 'pda') {
    const myFieldTasks = workItems.filter(
      (w) =>
        w.status !== '已完成' &&
        w.status !== '已取消' &&
        (w.ownerId === currentUserId || (w.assigneeType === 'human' && w.assigneeId === currentUserId))
    );
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center p-3">
        <div className="w-full max-w-[420px] bg-slate-900 border border-slate-700 rounded-xl overflow-hidden flex flex-col min-h-[760px]">
          <header className="px-4 py-3.5 bg-slate-950 border-b border-slate-700 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-base font-bold tracking-[-0.02em] text-amber-400">HAFlow · 工业 PDA 现场端</div>
              <div className="text-[13px] text-slate-300 truncate">
                操作员：{currentUser?.name}（{currentRole?.name || '成员'}）
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewportMode('pc')}
                className="px-2.5 py-2 text-[13px] font-semibold bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-md text-white whitespace-nowrap"
              >
                返回 PC 端
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="px-2.5 py-2 text-[13px] font-semibold bg-red-950/70 hover:bg-red-900 border border-red-800 rounded-md text-red-200 whitespace-nowrap"
              >
                退出
              </button>
            </div>
          </header>

          <div className="p-4 space-y-4 flex-1 overflow-y-auto">
            <div className="bg-slate-800/80 border border-slate-700 rounded-lg p-3.5 space-y-2.5">
              <div className="text-[13px] font-semibold text-amber-300">现场异常快速上报（直连统一收件箱）</div>
              <input
                value={pdaNote}
                onChange={(e) => setPdaNote(e.target.value)}
                placeholder="输入扫码单号、产线异常或现场巡检记录..."
                className="w-full px-3 py-3 text-sm bg-slate-950 border border-slate-600 rounded-md text-white placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={async () => {
                  if (!pdaNote.trim()) return;
                  await submitManualSignal(`PDA现场上报：${pdaNote.slice(0, 24)}`, pdaNote.trim(), 'P1', '人工提交');
                  setPdaNote('');
                }}
                className="w-full py-3 text-sm font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md"
              >
                一键采集至收件箱
              </button>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[13px] text-slate-300">
                <span className="font-semibold tabular-nums">我的现场待执行任务（{myFieldTasks.length}）</span>
                <span className="text-amber-400 font-medium">实时同步中</span>
              </div>
              {myFieldTasks.map((wi) => (
                <div key={wi.id} className="bg-slate-800 border border-slate-700 rounded-lg p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-[13px] tabular-nums">
                    <span className="text-amber-300 font-bold">{wi.id} · {wi.priority}</span>
                    <span className="text-slate-300">截止 {wi.dueDate}</span>
                  </div>
                  <div className="text-sm font-semibold text-white leading-snug">{wi.title}</div>
                  <div className="text-[13px] text-slate-300">当前状态：{wi.status}</div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {wi.status === '待开始' && (
                      <button
                        type="button"
                        onClick={() => void updateWorkItem(wi.id, { status: '进行中' }, 'PDA 现场扫码开工')}
                        className="py-2.5 text-[13px] font-bold bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                      >
                        开工执行
                      </button>
                    )}
                    {wi.status === '进行中' && (
                      <button
                        type="button"
                        onClick={() => void updateWorkItem(wi.id, { status: '待验收' }, 'PDA 现场完工提交验收')}
                        className="py-2.5 text-[13px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-md"
                      >
                        完工提验
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void updateWorkItem(wi.id, { status: '阻塞' }, 'PDA 现场上报阻塞')}
                      className="py-2.5 text-[13px] font-bold bg-red-600/90 hover:bg-red-500 text-white rounded-md"
                    >
                      上报阻塞
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {toastMessage && (
          <div className="fixed bottom-4 inset-x-4 max-w-[400px] mx-auto bg-amber-400 text-slate-950 px-4 py-3 rounded-lg font-semibold text-[13px] flex items-center justify-between gap-3">
            <span>{toastMessage.text}</span>
            <button type="button" onClick={clearToast}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    );
  }

  const renderNav = () => (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="text-lg font-bold tracking-[-0.03em] text-slate-900 whitespace-nowrap shrink-0"
        >
          HAFlow
        </button>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
          aria-label="关闭侧边栏"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="px-2.5 mb-1.5 text-[13px] font-medium text-slate-500">{group.label}</div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeModule === item.id;
                const count = getCounter(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      navigate(item.id, {
                        workItemId: item.id === 'workitems' ? null : undefined,
                        projectId: item.id === 'projects' ? null : undefined,
                      });
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-sm transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-500'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {count !== null && (
                      <span
                        className={`text-[13px] tabular-nums ${
                          item.id === 'risks' ? 'text-red-700 font-semibold' : 'text-slate-600'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-3.5 border-t border-slate-200 space-y-2.5 shrink-0 bg-slate-50/70">
        <div className="px-1.5 space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-slate-900 truncate">
              {currentUser?.name || '已认证用户'}
            </span>
            <span className="text-[13px] text-blue-700 font-medium shrink-0">
              {currentRole?.name || '成员'}
            </span>
          </div>
          <div className="text-[13px] text-slate-600 truncate">{currentUser?.title}</div>
          <div className="text-[13px] tabular-nums text-slate-500 truncate">{currentUser?.email}</div>
        </div>

        <div className="flex items-center justify-between gap-1.5 px-1.5 pt-2 border-t border-slate-200/80">
          <button
            type="button"
            onClick={() => {
              setPwdError(null);
              setCurrPwd('');
              setNewPwd('');
              setConfirmPwd('');
              setPasswordModalOpen(true);
            }}
            className="inline-flex items-center gap-1 text-[13px] text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>改密</span>
          </button>

          {permissions.includes('org:manage') && authStatus?.allowTestAccounts && authStatus?.demoResetAllowed !== false && (
            <button
              type="button"
              onClick={() => void resetDemoData()}
              title="重置开发测试环境业务数据（受只追加保护，历史审计日志不会删除）"
              className="inline-flex items-center gap-1 text-[13px] text-slate-600 hover:text-slate-900 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置库</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-red-700 hover:text-red-800 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>退出</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F7F8FA] text-slate-900">
      <aside className={`${viewportMode === 'mobile' ? 'hidden' : 'hidden lg:block'} w-[248px] shrink-0 sticky top-0 h-screen`}>
        {renderNav()}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div className="w-[260px] h-full shadow-xl">{renderNav()}</div>
          <div className="flex-1 bg-slate-950/30" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      <div
        className={`flex-1 min-w-0 flex flex-col ${
          viewportMode === 'mobile' ? 'max-w-[430px] mx-auto border-x border-slate-200 bg-[#F7F8FA] shadow-sm' : ''
        }`}
      >
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-3 sticky top-0 z-20 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className={`${viewportMode === 'mobile' ? 'inline-flex' : 'lg:hidden'} p-1.5 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100`}
              aria-label="打开菜单"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-[13px] min-w-0 truncate">
              {breadcrumbTrail().map((part, idx, arr) => (
                <span key={part} className="flex items-center gap-2 min-w-0">
                  {idx > 0 && <span className="text-slate-400">/</span>}
                  <span
                    className={
                      idx === arr.length - 1
                        ? 'font-medium text-slate-700 truncate'
                        : 'text-slate-500 hover:text-slate-900 cursor-pointer whitespace-nowrap'
                    }
                    onClick={() => {
                      if (idx === 0 && arr.length > 1) {
                        navigate(activeModule, { workItemId: null, projectId: null });
                      }
                    }}
                  >
                    {part}
                  </span>
                </span>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* PC / Mobile / Industrial PDA Switcher */}
            <div className="hidden sm:flex items-center border border-slate-200 rounded-md overflow-hidden bg-slate-50">
              {VIEWPORT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = viewportMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setViewportMode(opt.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
                      active ? 'bg-blue-700 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>新建工作事项</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>

      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 text-white px-4 py-3 rounded-lg shadow-lg border border-slate-700 flex items-center justify-between gap-4">
          <span className="text-[13px] leading-relaxed">{toastMessage.text}</span>
          <button
            type="button"
            onClick={clearToast}
            className="text-slate-300 hover:text-white shrink-0"
            aria-label="关闭提示"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <CreateWorkItemModal
        open={createModalOpen}
        defaultProjectId={activeModule === 'projects' ? selectedProjectId : null}
        onClose={() => setCreateModalOpen(false)}
      />

      {passwordModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg w-full max-w-sm shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">修改登录密码</h3>
              <button
                type="button"
                onClick={() => setPasswordModalOpen(false)}
                className="text-slate-500 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={async (e: FormEvent) => {
                e.preventDefault();
                setPwdError(null);
                if (newPwd !== confirmPwd) {
                  setPwdError('两次输入的新密码不一致');
                  return;
                }
                const res = await changePassword(currPwd, newPwd);
                if (res.ok) {
                  setPasswordModalOpen(false);
                } else {
                  setPwdError(res.error || '修改密码失败');
                }
              }}
              className="p-5 space-y-4"
            >
              {pwdError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded px-3 py-2">
                  {pwdError}
                </div>
              )}
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1.5">当前密码</label>
                <input
                  type="password"
                  value={currPwd}
                  onChange={(e) => setCurrPwd(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1.5">新密码（至少 8 位，含字母和数字）</label>
                <input
                  type="password"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  required
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1.5">确认新密码</label>
                <input
                  type="password"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                  required
                  autoComplete="new-password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPasswordModalOpen(false)}
                  className="px-3.5 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-100 rounded-md"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'auth:change-password'}
                  className="px-4 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                >
                  {busyAction === 'auth:change-password' ? '提交中...' : '确认修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
