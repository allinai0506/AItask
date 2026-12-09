import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  CheckSquare,
  ChevronUp,
  Compass,
  FileCheck2,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Play,
  Plug,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { FormEvent, ReactNode, startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { NavModule } from '../../types/domain';
import { preloadModule } from '../../utils/modulePreload';
import { CreateWorkItemModal } from '../shared/CreateWorkItemModal';
import { DemoScriptLauncherModal } from '../shared/DemoScriptLauncherModal';
import { GlobalSemanticSearchModal } from '../shared/GlobalSemanticSearchModal';
import { JitAccessModal } from '../shared/JitAccessModal';
import { NativeDialog } from '../shared/NativeDialog';
import {
  NotificationAndApprovalDrawer,
  useNotificationAndApprovalSummary,
} from '../shared/NotificationAndApprovalDrawer';
import { SecurityWatermarkOverlay } from '../shared/SecurityWatermarkOverlay';
import { TopLayerToast } from '../shared/TopLayerToast';
import { btnPrimary, btnSecondary, Field, HelpTip, inputCls } from '../shared/ui';

const NAV_GROUPS: Array<{ label: string; items: Array<{ id: NavModule; label: string; icon: typeof LayoutDashboard }> }> = [
  {
    label: '工作与消息入口',
    items: [
      { id: 'dashboard', label: '经营管理看板', icon: LayoutDashboard },
      { id: 'approvalagent', label: '我的审批代理', icon: Bot },
      { id: 'inbox', label: '会议与消息待办', icon: Inbox },
      { id: 'goalagent', label: '目标自主智能体', icon: Sparkles },
      { id: 'discovery', label: '智能洞察立项', icon: Compass },
    ],
  },
  {
    label: '任务执行与风控',
    items: [
      { id: 'workitems', label: '任务管理', icon: CheckSquare },
      { id: 'projects', label: '项目管理', icon: Briefcase },
      { id: 'agents', label: '智能体执行中心', icon: Bot },
      { id: 'risks', label: '风险监控与催办', icon: Activity },
    ],
  },
  {
    label: '报表与系统治理',
    items: [
      { id: 'admincenter', label: '系统管理与配置中心', icon: SlidersHorizontal },
      { id: 'docstudio', label: '合规审查与文书', icon: FileCheck2 },
      { id: 'knowledge', label: '分类知识文档库', icon: BookOpen },
      { id: 'analytics', label: '经营复盘与报表', icon: BarChart3 },
      { id: 'integrations', label: '系统集成与流程', icon: Plug },
      { id: 'organization', label: '组织权限与审计', icon: Building2 },
    ],
  },
];

const WORKBENCH_MODULES: NavModule[] = ['dashboard', 'approvalagent', 'inbox', 'workitems', 'projects'];

const WORKBENCH_TABS: Array<{ id: NavModule; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: '今日聚焦', icon: LayoutDashboard },
  { id: 'approvalagent', label: '我的审批代理', icon: Bot },
  { id: 'inbox', label: '会议与消息待办', icon: Inbox },
  { id: 'workitems', label: '任务追踪', icon: CheckSquare },
  { id: 'projects', label: '项目总览', icon: Briefcase },
];

const EXECUTIVE_NAV_ITEMS: Array<{ id: NavModule; label: string; icon: typeof LayoutDashboard; matches?: NavModule[] }> = [
  { id: 'dashboard', label: '今日工作台', icon: LayoutDashboard, matches: WORKBENCH_MODULES },
  { id: 'docstudio', label: '合规审查与文书', icon: FileCheck2, matches: ['docstudio'] },
  { id: 'knowledge', label: '分类知识文档库', icon: BookOpen, matches: ['knowledge'] },
  { id: 'goalagent', label: 'AI 专项排查', icon: Sparkles, matches: ['goalagent'] },
  { id: 'analytics', label: '经营复盘周报', icon: BarChart3, matches: ['analytics'] },
];

const MODULE_TITLES: Record<NavModule, string> = {
  goalagent: 'AI 专项排查 · 目标自主智能体',
  dashboard: '今日工作台',
  approvalagent: '我的审批代理',
  inbox: '会议与消息待办',
  discovery: '智能洞察立项',
  workitems: '任务追踪',
  projects: '项目总览',
  agents: '智能体执行中心',
  risks: '风险监控与催办',
  analytics: '经营复盘周报',
  integrations: '系统集成与流程',
  organization: '组织权限与审计',
  knowledge: '分类知识文档库',
  docstudio: '合规审查与文书',
  admincenter: '系统管理与配置中心',
};

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeModule,
    workspaceMode,
    setWorkspaceMode,
    navigate,
    signals,
    discoveries,
    riskAlerts,
    workItems,
    projects,
    users,
    currentUserId,
    currentRole,
    authStatus,
    logout,
    changePassword,
    toastMessage,
    clearToast,
    permissions,
  } = useAppStore(
    useShallow((s) => ({
      activeModule: s.activeModule,
      workspaceMode: s.workspaceMode,
      setWorkspaceMode: s.setWorkspaceMode,
      navigate: s.navigate,
      signals: s.signals,
      discoveries: s.discoveries,
      riskAlerts: s.riskAlerts,
      workItems: s.workItems,
      projects: s.projects,
      users: s.users,
      currentUserId: s.currentUserId,
      currentRole: s.currentRole,
      authStatus: s.authStatus,
      logout: s.logout,
      changePassword: s.changePassword,
      toastMessage: s.toastMessage,
      clearToast: s.clearToast,
      permissions: s.permissions,
    }))
  );

  const notifSummary = useNotificationAndApprovalSummary();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [demoLauncherOpen, setDemoLauncherOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [jitOpen, setJitOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [toastPaused, setToastPaused] = useState(false);
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdErr, setPwdErr] = useState<string | null>(null);

  const canOpenDemoConsole = Boolean(authStatus?.allowTestAccounts && authStatus?.demoResetAllowed !== false);
  const logoClickRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const isMacPlatform = useMemo(
    () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent),
    []
  );

  const handleBrandLogoClick = () => {
    const now = Date.now();
    if (canOpenDemoConsole && now - logoClickRef.current.lastAt < 900) {
      const next = logoClickRef.current.count + 1;
      logoClickRef.current = { count: next, lastAt: now };
      if (next >= 3) {
        logoClickRef.current = { count: 0, lastAt: 0 };
        setDemoLauncherOpen(true);
        return;
      }
    } else {
      logoClickRef.current = { count: 1, lastAt: now };
    }
    navigate('dashboard');
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if (canOpenDemoConsole && (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDemoLauncherOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canOpenDemoConsole]);

  useEffect(() => {
    if (!toastMessage || toastPaused) return;
    const t = setTimeout(() => clearToast(), 4200);
    return () => clearTimeout(t);
  }, [toastMessage, toastPaused, clearToast]);

  const currentUser = useMemo(() => users.find((u) => u.id === currentUserId) || users[0], [users, currentUserId]);
  const pendingInbox = useMemo(
    () => signals.filter((s) => s.status === '待 AI 处理' || s.status === '待人工确认').length,
    [signals]
  );
  const pendingDisc = useMemo(() => discoveries.filter((d) => d.status === '待评估').length, [discoveries]);
  const activeRisks = useMemo(() => riskAlerts.filter((r) => r.status !== '已缓解').length, [riskAlerts]);
  const activeWorkCount = useMemo(
    () => workItems.filter((w) => w.status !== '已完成' && w.status !== '已取消').length,
    [workItems]
  );
  const workbenchPendingTotal = notifSummary.pendingApprovalCount + pendingInbox;

  const getCounter = (id: NavModule): number | null => {
    if (id === 'dashboard' && workspaceMode === 'executive' && workbenchPendingTotal > 0) return workbenchPendingTotal;
    if (id === 'approvalagent' && notifSummary.pendingApprovalCount > 0) return notifSummary.pendingApprovalCount;
    if (id === 'inbox' && pendingInbox > 0) return pendingInbox;
    if (id === 'workitems' && activeWorkCount > 0) return activeWorkCount;
    if (id === 'projects' && projects.length > 0) return projects.length;
    if (id === 'discovery' && pendingDisc > 0) return pendingDisc;
    if (id === 'risks' && activeRisks > 0) return activeRisks;
    return null;
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwdErr(null);
    const res = await changePassword(currPwd, newPwd);
    if (!res.ok) setPwdErr(res.error || '修改密码失败');
    else {
      setPwdOpen(false);
      setCurrPwd('');
      setNewPwd('');
    }
  };

  const isInExecutiveWorkbench = workspaceMode === 'executive' && WORKBENCH_MODULES.includes(activeModule);
  const isExecutiveCore = EXECUTIVE_NAV_ITEMS.some((it) =>
    it.matches ? it.matches.includes(activeModule) : it.id === activeModule
  );

  const renderNavBtn = (item: { id: NavModule; label: string; icon: typeof LayoutDashboard; matches?: NavModule[] }) => {
    const Icon = item.icon;
    const active = item.matches ? item.matches.includes(activeModule) : activeModule === item.id;
    const count = getCounter(item.id);
    return (
      <button
        key={item.id}
        type="button"
        onPointerDown={() => preloadModule(item.id, { permissions })}
        onMouseEnter={() => preloadModule(item.id, { permissions })}
        onFocus={() => preloadModule(item.id, { permissions })}
        onClick={() => {
          startTransition(() => navigate(item.id));
          setMobileNavOpen(false);
        }}
        className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-[13px] transition-colors cursor-pointer ${
          active
            ? 'bg-[#EEF4FB] text-[#21569E] font-semibold'
            : 'text-[#0F2544] hover:bg-[#F4F7FB] font-medium'
        }`}
      >
        <span className="flex items-center gap-2.5 truncate">
          <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#21569E]' : 'text-[#697D9B]'}`} />
          <span className="truncate">{item.label}</span>
        </span>
        {count !== null && (
          <span className={`text-[13px] tabular-nums font-semibold ${active ? 'text-[#21569E]' : 'text-[#465B78]'}`}>
            {count}
          </span>
        )}
      </button>
    );
  };

  const renderNav = () => (
    <div className="flex flex-col h-full bg-white border-r border-[#DCE5F2]">
      <div className="h-14 px-5 flex items-center justify-between border-b border-[#DCE5F2] shrink-0">
        <button
          type="button"
          onClick={handleBrandLogoClick}
          className="flex items-center gap-2.5 text-[20px] font-bold tracking-tight text-[#0D306F] cursor-pointer whitespace-nowrap"
        >
          <span className="w-2.5 h-2.5 rounded-sm bg-gradient-to-br from-[#21569E] to-[#0D306F] shrink-0" aria-hidden="true" />
          HAFlow
        </button>
        <button type="button" onClick={() => setMobileNavOpen(false)} aria-label="关闭导航" className="lg:hidden p-1 text-[#697D9B]">
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
        {workspaceMode === 'executive' ? (
          <div className="flex flex-col h-full justify-between">
            <div className="space-y-1">
              {EXECUTIVE_NAV_ITEMS.map(renderNavBtn)}
            </div>
            <div className="pt-3 mt-3 border-t border-[#DCE5F2] space-y-1">
              <button
                type="button"
                onClick={() => {
                  navigate('admincenter');
                  setMobileNavOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] transition-colors cursor-pointer ${
                  activeModule === 'admincenter'
                    ? 'bg-[#EEF4FB] text-[#21569E] font-semibold'
                    : 'text-[#465B78] hover:bg-[#F4F7FB] hover:text-[#0F2544] font-medium'
                }`}
              >
                <SlidersHorizontal className="w-4 h-4 shrink-0" />
                <span>系统管理与配置中心</span>
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceMode('full')}
                className="w-full text-left px-3 py-1.5 text-[13px] text-[#697D9B] hover:text-[#21569E] transition-colors cursor-pointer"
              >
                展开全部专业菜单 →
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => setWorkspaceMode('executive')}
              className="w-full px-3 py-2 rounded-lg text-[13px] font-semibold text-[#21569E] bg-[#EEF4FB] hover:bg-[#DCE8F6] text-left transition-colors cursor-pointer"
            >
              ← 返回精简高管工作台
            </button>
            {NAV_GROUPS.map((g) => (
              <div key={g.label} className="space-y-0.5">
                <div className="px-3 mb-1 text-[13px] font-medium text-[#697D9B]">{g.label}</div>
                {g.items.map(renderNavBtn)}
              </div>
            ))}
          </div>
        )}
      </nav>

      <div className="relative p-2.5 border-t border-[#DCE5F2] shrink-0 bg-[#F4F7FB]">
        {accountMenuOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setAccountMenuOpen(false)} />
            <div role="menu" className="absolute bottom-full left-2.5 right-2.5 mb-2 z-50 bg-white border border-[#DCE5F2] rounded-xl shadow-lg p-1.5 space-y-1 text-[13px]">
              <div className="px-2.5 py-2 border-b border-[#E8EFF8]">
                <div className="font-semibold text-[#0F2544]">
                  {currentUser?.name} · <span className="text-[#21569E] font-medium">{currentRole?.name}</span>
                </div>
                <div className="text-[13px] text-[#697D9B] truncate">{currentUser?.email}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setJitOpen(true);
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#F4F7FB] text-[#0F2544] cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#21569E]" />
                  <span>JIT 临时提权申请</span>
                </span>
                <HelpTip term="JIT" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setPwdOpen(true);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[#F4F7FB] text-[#0F2544] cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#465B78]" />
                修改密码
              </button>
              {canOpenDemoConsole && (
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setDemoLauncherOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-[#F4F7FB] text-[#0F2544] cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Play className="w-3.5 h-3.5 text-[#21569E]" />
                    <span>演示控制台</span>
                  </span>
                  <span className="text-[11px] text-[#697D9B] font-mono">⇧⌘D</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  void logout();
                }}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-red-50 text-red-700 font-medium cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </span>
                <HelpTip
                  tone="caution"
                  title="退出当前账号会话"
                  content="吊销当前服务端登录令牌并清除安全 Cookie，返回登录页面。"
                />
              </button>
            </div>
          </>
        )}
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={accountMenuOpen}
          onClick={() => setAccountMenuOpen((v) => !v)}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[#E8EFF8] text-left transition-colors cursor-pointer"
        >
          <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#21569E] via-[#174A8D] to-[#0D306F] text-white text-[13px] font-semibold flex items-center justify-center shrink-0">
            {(currentUser?.name || '用').slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-[#0F2544] truncate">{currentUser?.name}</div>
            <div className="text-[13px] text-[#697D9B] truncate">{currentRole?.name || '成员'}</div>
          </div>
          <ChevronUp className={`w-4 h-4 text-[#697D9B] transition-transform ${accountMenuOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-canvas text-ink">
      <aside className="hidden lg:block w-[240px] shrink-0 sticky top-0 h-dvh">{renderNav()}</aside>
      <NativeDialog open={mobileNavOpen} onClose={() => setMobileNavOpen(false)} variant="drawer-left" ariaLabel="导航菜单" className="w-[250px]">
        <div className="w-full h-full">{renderNav()}</div>
      </NativeDialog>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 lg:px-6 bg-white border-b border-[#DCE5F2] flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button type="button" onClick={() => setMobileNavOpen(true)} aria-label="打开菜单" className="lg:hidden p-1.5 text-[#465B78]">
              <Menu className="w-5 h-5" />
            </button>
            {isInExecutiveWorkbench ? (
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="font-semibold text-[#0D306F] whitespace-nowrap">今日工作台</span>
                {activeModule !== 'dashboard' && (
                  <>
                    <span aria-hidden="true" className="text-[#B8D0EC]">/</span>
                    <span className="text-[#465B78] font-medium truncate">{MODULE_TITLES[activeModule]}</span>
                  </>
                )}
              </div>
            ) : (
              <span className="text-sm font-semibold text-[#0D306F] truncate">{MODULE_TITLES[activeModule]}</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="全局搜索与快捷命令"
              className="inline-flex items-center justify-between gap-2 h-9 w-9 sm:w-56 md:w-64 px-2.5 bg-[#F4F7FB] hover:bg-[#EEF4FB] border border-[#DCE5F2] hover:border-[#B8D0EC] rounded-lg text-[13px] text-[#697D9B] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Search className="w-3.5 h-3.5 text-[#697D9B] shrink-0" />
                <span className="hidden sm:inline truncate">搜索任务、项目或指令...</span>
              </span>
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium font-mono text-[#697D9B] bg-white border border-[#DCE5F2] rounded shrink-0">
                {isMacPlatform ? '⌘K' : 'Ctrl K'}
              </kbd>
            </button>
            <button type="button" onClick={() => setNotifOpen(true)} aria-label="通知与审批中心" className={btnSecondary}>
              <Bell className="w-3.5 h-3.5 text-[#465B78]" />
              {notifSummary.totalBadgeCount > 0 && (
                <span className="tabular-nums text-[#21569E] font-semibold">{notifSummary.totalBadgeCount}</span>
              )}
            </button>
            <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimary}>
              <Plus className="w-4 h-4" />
              <span>新建任务</span>
              <HelpTip
                invert
                title="新建工作事项（严格七要素校验）"
                content="正式任务需补齐目标、责任人、起止时间、优先级、验收标准与所属项目，缺项仅可暂存「待确认」。"
              />
            </button>
          </div>
        </header>

        {isInExecutiveWorkbench && (
          <div className="bg-white border-b border-[#DCE5F2] px-4 lg:px-6 py-2.5">
            <div className="max-w-[1440px] mx-auto overflow-x-auto">
              <div
                role="tablist"
                aria-label="今日工作台视图切换"
                className="inline-flex items-center gap-1 bg-[#E8EFF8] border border-[#D4E1F2] p-1 rounded-lg"
              >
                {WORKBENCH_TABS.map((t) => {
                  const Icon = t.icon;
                  const active = activeModule === t.id;
                  const count = t.id === 'dashboard' ? null : getCounter(t.id);
                  return (
                    <button
                      key={t.id}
                      role="tab"
                      type="button"
                      aria-selected={active}
                      onPointerDown={() => preloadModule(t.id, { permissions })}
                      onMouseEnter={() => preloadModule(t.id, { permissions })}
                      onFocus={() => preloadModule(t.id, { permissions })}
                      onClick={() => startTransition(() => navigate(t.id))}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-[13px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-white text-[#0D306F] font-semibold shadow-xs'
                          : 'text-[#465B78] hover:text-[#0F2544] font-medium'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#21569E]' : 'text-[#697D9B]'}`} />
                      <span>{t.label}</span>
                      {count !== null && (
                        <span
                          className={`tabular-nums text-[13px] ${
                            active ? 'text-[#21569E] font-semibold' : 'text-[#697D9B]'
                          }`}
                        >
                          ({count})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {workspaceMode === 'executive' && !isExecutiveCore && (
            <div className="mb-4 px-4 py-2.5 bg-white border border-[#DCE5F2] rounded-lg flex items-center justify-between text-[13px]">
              <span className="text-[#465B78]">
                当前正查看系统管理页面：<strong className="text-[#0D306F]">{MODULE_TITLES[activeModule]}</strong>
              </span>
              <button type="button" onClick={() => navigate('dashboard')} className="text-[#21569E] font-medium hover:text-[#174A8D] hover:underline cursor-pointer">
                返回今日工作台
              </button>
            </div>
          )}
          {children}
        </main>
      </div>

      {toastMessage && (
        <TopLayerToast
          text={toastMessage.text}
          tone={toastMessage.tone}
          onClose={clearToast}
          onPauseChange={setToastPaused}
        />
      )}
      <SecurityWatermarkOverlay
        visible={['organization', 'admincenter', 'docstudio', 'knowledge', 'analytics'].includes(activeModule)}
        actorName={currentUser?.name || '受控用户'}
        actorIdentity={currentUser?.email || currentRole?.code || 'HAFlow'}
        classification={
          activeModule === 'organization' || activeModule === 'admincenter'
            ? '治理机密视图 · 严禁截屏外传'
            : '企业受控文档视图 · 防泄密水印'
        }
      />
      {createOpen && <CreateWorkItemModal open={createOpen} onClose={() => setCreateOpen(false)} />}
      {demoLauncherOpen && <DemoScriptLauncherModal open={demoLauncherOpen} onClose={() => setDemoLauncherOpen(false)} />}
      {searchOpen && (
        <GlobalSemanticSearchModal
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          onCreateTask={() => setCreateOpen(true)}
        />
      )}
      {notifOpen && <NotificationAndApprovalDrawer open={notifOpen} onClose={() => setNotifOpen(false)} />}
      {jitOpen && <JitAccessModal open={jitOpen} onClose={() => setJitOpen(false)} />}

      <NativeDialog open={pwdOpen} onClose={() => setPwdOpen(false)} closedBy="closerequest" ariaLabel="修改密码" className="max-w-sm">
        <form onSubmit={(e) => void handlePasswordSubmit(e)} className="bg-white rounded-xl border border-[#DCE5F2] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#DCE5F2] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0D306F]">修改登录密码</h3>
            <button type="button" onClick={() => setPwdOpen(false)} aria-label="关闭弹窗" className="p-1 text-[#697D9B] hover:text-[#0F2544] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3">
            {pwdErr && <div role="alert" className="text-[13px] text-red-700 bg-red-50 p-2.5 rounded-lg border border-red-200">{pwdErr}</div>}
            <Field label="当前密码">
              <input type="password" required autoComplete="current-password" value={currPwd} onChange={(e) => setCurrPwd(e.target.value)} className={inputCls} />
            </Field>
            <Field label="新密码">
              <input type="password" required autoComplete="new-password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <div className="px-5 py-3 border-t border-[#DCE5F2] flex justify-end gap-2 bg-[#F4F7FB]">
            <button type="button" onClick={() => setPwdOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" className={btnPrimary}>确认修改</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}
