import {
  Activity,
  BarChart3,
  Bot,
  Briefcase,
  Building2,
  CheckSquare,
  Compass,
  Inbox,
  LayoutDashboard,
  Menu,
  Plug,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { ReactNode, useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { NavModule } from '../../types/domain';
import { CreateWorkItemModal } from '../shared/CreateWorkItemModal';

const NAV_GROUPS: {
  label: string;
  items: { id: NavModule; label: string; icon: typeof LayoutDashboard }[];
}[] = [
  {
    label: '工作与信号入口',
    items: [
      { id: 'dashboard', label: '工作台', icon: LayoutDashboard },
      { id: 'inbox', label: '统一收件箱', icon: Inbox },
      { id: 'discovery', label: 'AI 工作发现', icon: Compass },
    ],
  },
  {
    label: '组织与协同执行',
    items: [
      { id: 'projects', label: '项目管理', icon: Briefcase },
      { id: 'workitems', label: '任务管理', icon: CheckSquare },
      { id: 'agents', label: 'Agent 调度中心', icon: Bot },
      { id: 'risks', label: '执行跟踪与风险', icon: Activity },
    ],
  },
  {
    label: '价值与企业治理',
    items: [
      { id: 'analytics', label: '结果与价值分析', icon: BarChart3 },
      { id: 'integrations', label: '系统集成中心', icon: Plug },
      { id: 'organization', label: '组织与权限', icon: Building2 },
    ],
  },
];

const MODULE_TITLES: Record<NavModule, string> = {
  dashboard: '工作台 Dashboard',
  inbox: '统一工作收件箱 Inbox',
  discovery: 'AI 工作发现中心',
  projects: '企业项目管理',
  workitems: '工作事项 Work Items',
  agents: 'AI Agent 调度中心',
  risks: '执行跟踪与风险中心',
  analytics: '结果分析与工作价值',
  integrations: '企业系统集成中心',
  organization: '组织架构与权限治理',
};

export function AppShell({ children }: { children: ReactNode }) {
  const {
    activeModule,
    navigate,
    signals,
    discoveries,
    riskAlerts,
    users,
    currentUserId,
    setCurrentUser,
    selectedWorkItemId,
    selectedProjectId,
    toastMessage,
    clearToast,
    resetDemoData,
  } = useAppStore();

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const pendingInboxCount = signals.filter(
    (s) => s.status === '待 AI 处理' || s.status === '待人工确认'
  ).length;
  const pendingDiscoveryCount = discoveries.filter((d) => d.status === '待评估').length;
  const activeRiskCount = riskAlerts.filter((r) => r.status !== '已缓解').length;
  const currentUser = users.find((u) => u.id === currentUserId) || users[1];

  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => clearToast(), 3800);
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

  const renderNav = () => (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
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
            <div className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-400">
              {group.label}
            </div>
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
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-[13px] transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 text-blue-700 font-semibold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {count !== null && (
                      <span
                        className={`font-mono text-[11px] tabular-nums ${
                          item.id === 'risks' ? 'text-red-600 font-semibold' : 'text-slate-500'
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

      <div className="p-3 border-t border-slate-200 space-y-2.5 shrink-0 bg-slate-50/60">
        <div className="px-2">
          <label className="block text-[11px] text-slate-400 mb-1">当前视角成员</label>
          <select
            value={currentUserId}
            onChange={(e) => setCurrentUser(e.target.value)}
            className="w-full text-xs text-slate-800 bg-white border border-slate-200 rounded px-2 py-1.5 font-medium"
          >
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} · {u.title}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center justify-between px-2 pt-1">
          <span className="text-[11px] text-slate-400 truncate">{currentUser?.email}</span>
          <button
            type="button"
            onClick={resetDemoData}
            title="重置为初始模拟数据集"
            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>重置数据</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F8F9FB] text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[240px] shrink-0 sticky top-0 h-screen">
        {renderNav()}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-[248px] h-full shadow-xl">{renderNav()}</div>
          <div className="flex-1 bg-slate-950/30" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-20 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100"
              aria-label="打开菜单"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 truncate">
              {breadcrumbTrail().map((part, idx, arr) => (
                <span key={part} className="flex items-center gap-2 min-w-0">
                  {idx > 0 && <span className="text-slate-300">/</span>}
                  <span
                    className={
                      idx === arr.length - 1
                        ? 'font-semibold text-slate-900 truncate'
                        : 'text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap'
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

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建工作事项</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 max-w-md bg-slate-900 text-white px-4 py-3 rounded-lg shadow-lg border border-slate-700 flex items-center justify-between gap-4">
          <span className="text-xs leading-relaxed">{toastMessage.text}</span>
          <button
            type="button"
            onClick={clearToast}
            className="text-slate-400 hover:text-white shrink-0"
            aria-label="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <CreateWorkItemModal
        open={createModalOpen}
        defaultProjectId={activeModule === 'projects' ? selectedProjectId : null}
        onClose={() => setCreateModalOpen(false)}
      />
    </div>
  );
}
