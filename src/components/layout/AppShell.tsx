import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  Camera,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Compass,
  FileCheck2,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  Monitor,
  PackagePlus,
  Plug,
  Plus,
  QrCode,
  Radio,
  RotateCcw,
  ScanLine,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { ChangeEvent, FormEvent, ReactNode, startTransition, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { NavModule, ViewportMode } from '../../types/domain';
import { preloadModule } from '../../utils/modulePreload';
import { CreateWorkItemModal } from '../shared/CreateWorkItemModal';
import { GlobalSemanticSearchModal } from '../shared/GlobalSemanticSearchModal';
import { NativeDialog } from '../shared/NativeDialog';
import {
  NotificationAndApprovalDrawer,
  useNotificationAndApprovalSummary,
} from '../shared/NotificationAndApprovalDrawer';
import { TopLayerToast } from '../shared/TopLayerToast';

const NAV_GROUPS: {
  label: string;
  items: { id: NavModule; label: string; icon: typeof LayoutDashboard }[];
}[] = [
  {
    label: '工作与消息入口',
    items: [
      { id: 'goalagent', label: '目标自主智能体', icon: Sparkles },
      { id: 'dashboard', label: '经营管理看板', icon: LayoutDashboard },
      { id: 'approvalagent', label: '我的审批代理', icon: Bot },
      { id: 'inbox', label: '会议与消息待办', icon: Inbox },
      { id: 'discovery', label: '智能洞察立项', icon: Compass },
    ],
  },
  {
    label: '组织与协同执行',
    items: [
      { id: 'projects', label: '项目管理', icon: Briefcase },
      { id: 'workitems', label: '任务管理', icon: CheckSquare },
      { id: 'agents', label: '智能执行与规则', icon: Bot },
      { id: 'risks', label: '风险预警与催办', icon: Activity },
    ],
  },
  {
    label: '报表与系统治理',
    items: [
      { id: 'admincenter', label: '系统管理与配置中心', icon: SlidersHorizontal },
      { id: 'docstudio', label: '合规审查与文书', icon: FileCheck2 },
      { id: 'knowledge', label: '知识与规则库', icon: BookOpen },
      { id: 'analytics', label: '经营复盘与报表', icon: BarChart3 },
      { id: 'integrations', label: '系统集成与流程', icon: Plug },
      { id: 'organization', label: '组织权限与审计', icon: Building2 },
    ],
  },
];

const WORKBENCH_MODULES: NavModule[] = [
  'dashboard',
  'approvalagent',
  'inbox',
  'workitems',
  'projects',
];

const EXECUTIVE_NAV_GROUPS: {
  label: string;
  items: {
    id: NavModule;
    label: string;
    icon: typeof LayoutDashboard;
    matches?: NavModule[];
  }[];
}[] = [
  {
    label: '日常工作',
    items: [
      {
        id: 'dashboard',
        label: '工作台',
        icon: LayoutDashboard,
        matches: WORKBENCH_MODULES,
      },
      {
        id: 'goalagent',
        label: 'AI 智能体',
        icon: Sparkles,
        matches: ['goalagent'],
      },
    ],
  },
  {
    label: '专业能力',
    items: [
      {
        id: 'docstudio',
        label: '合规与文书',
        icon: FileCheck2,
        matches: ['docstudio'],
      },
      {
        id: 'knowledge',
        label: '知识与规则',
        icon: BookOpen,
        matches: ['knowledge'],
      },
      {
        id: 'analytics',
        label: '经营复盘',
        icon: BarChart3,
        matches: ['analytics'],
      },
    ],
  },
];

const EXECUTIVE_NAV_ITEMS = EXECUTIVE_NAV_GROUPS.flatMap((g) => g.items);

const EXECUTIVE_MODULE_TITLES: Record<NavModule, string> = {
  goalagent: 'AI 智能体指挥台',
  dashboard: '今日焦点',
  approvalagent: '审批处理',
  inbox: '会议与消息',
  workitems: '任务台账',
  projects: '项目进度',
  docstudio: '合规与文书',
  knowledge: '知识与规则',
  analytics: '经营复盘',
  admincenter: '系统管理与配置',
  discovery: '系统后台 · 智能洞察立项',
  agents: '系统后台 · 智能执行与规则',
  risks: '系统后台 · 风险预警与催办',
  integrations: '系统后台 · 系统集成与流程',
  organization: '系统后台 · 组织权限与审计',
};

const MODULE_TITLES: Record<NavModule, string> = {
  goalagent: '目标驱动自主智能体指挥台',
  dashboard: '经营管理看板',
  approvalagent: '我的审批代理',
  inbox: '会议与消息待办中心',
  discovery: '智能洞察立项',
  projects: '企业项目管理',
  workitems: '任务管理',
  agents: '智能执行与规则调度',
  risks: '风险预警与督办闭环',
  docstudio: '智能合规审查与文书工作台',
  knowledge: '企业知识与规则模板中心',
  analytics: '经营复盘与报表导出',
  admincenter: '系统管理与配置中心',
  integrations: '系统集成与流程编排',
  organization: '组织权限与合规审计',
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
    busyAction,
    selectedWorkItemId,
    selectedProjectId,
    toastMessage,
    clearToast,
    deployDemoPack,
    lastDemoPackDeploy,
    resetDemoData,
    updateWorkItem,
    submitManualSignal,
    uploadWorkItemDeliverable,
    addWorkItemComment,
    acceptWorkItem,
    showToast,
    permissions,
  } = useAppStore(
    useShallow((s) => ({
      activeModule: s.activeModule,
      viewportMode: s.viewportMode,
      setViewportMode: s.setViewportMode,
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
      busyAction: s.busyAction,
      selectedWorkItemId: s.selectedWorkItemId,
      selectedProjectId: s.selectedProjectId,
      toastMessage: s.toastMessage,
      clearToast: s.clearToast,
      deployDemoPack: s.deployDemoPack,
      lastDemoPackDeploy: s.lastDemoPackDeploy,
      resetDemoData: s.resetDemoData,
      updateWorkItem: s.updateWorkItem,
      submitManualSignal: s.submitManualSignal,
      uploadWorkItemDeliverable: s.uploadWorkItemDeliverable,
      addWorkItemComment: s.addWorkItemComment,
      acceptWorkItem: s.acceptWorkItem,
      showToast: s.showToast,
      permissions: s.permissions,
    }))
  );

  const fastNavigate: typeof navigate = (module, opts) => {
    preloadModule(module, { permissions });
    startTransition(() => {
      navigate(module, opts);
    });
  };

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [demoPackMenuOpen, setDemoPackMenuOpen] = useState(false);

  const notifSummary = useNotificationAndApprovalSummary();
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [notifDrawerTab, setNotifDrawerTab] = useState<'approvals' | 'notifications'>('approvals');

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileQuickCaptureOpen, setMobileQuickCaptureOpen] = useState(false);
  const [mobileCaptureTitle, setMobileCaptureTitle] = useState('');
  const [mobileCaptureNote, setMobileCaptureNote] = useState('');
  const [mobileCapturePhotoName, setMobileCapturePhotoName] = useState<string | null>(null);
  const [mobileCapturePhotoPreview, setMobileCapturePhotoPreview] = useState<string | null>(null);
  const [mobileVoiceListening, setMobileVoiceListening] = useState(false);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdError, setPwdError] = useState<string | null>(null);

  const [pdaNote, setPdaNote] = useState('');
  const [pdaScannerOpen, setPdaScannerOpen] = useState(false);
  const [pdaWedgeInput, setPdaWedgeInput] = useState('');
  const [pdaScannedWorkItemId, setPdaScannedWorkItemId] = useState<string | null>(null);
  const [pdaLastScanLabel, setPdaLastScanLabel] = useState<string | null>(null);
  const [pdaTab, setPdaTab] = useState<'active' | 'acceptance'>('active');
  const [pdaExpandedTaskId, setPdaExpandedTaskId] = useState<string | null>(null);
  const [pdaCommentDrafts, setPdaCommentDrafts] = useState<Record<string, string>>({});
  const [pdaUploadingTaskId, setPdaUploadingTaskId] = useState<string | null>(null);
  const [toastPaused, setToastPaused] = useState(false);

  const handlePdaPhotoUpload = async (workItemId: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      showToast('照片文件超过 8 MB 限制，请压缩后再上传', 'warning');
      return;
    }
    setPdaUploadingTaskId(workItemId);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取现场照片失败'));
        reader.readAsDataURL(file);
      });
      await uploadWorkItemDeliverable(workItemId, {
        title: `PDA 现场拍照证据：${file.name}`,
        summary: `由 ${currentUser?.name || '现场操作员'} 通过工业 PDA 上传现场照片（${Math.max(1, Math.round(file.size / 1024))} KB）`,
        fileName: file.name,
        fileBase64: dataUrl,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '照片上传失败', 'warning');
    } finally {
      setPdaUploadingTaskId(null);
    }
  };

  const handleMobileVoiceInput = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
      };
    };
    const Rec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Rec) {
      showToast('当前浏览器未开启 Web Speech 语音识别接口，请直接键盘或系统语音输入法录入', 'warning');
      return;
    }
    try {
      const rec = new Rec();
      rec.lang = 'zh-CN';
      rec.interimResults = false;
      setMobileVoiceListening(true);
      rec.onresult = (ev) => {
        const text = ev.results?.[0]?.[0]?.transcript || '';
        if (text) {
          setMobileCaptureNote((prev) => (prev ? `${prev} ${text}` : text));
        }
      };
      rec.onerror = () => {
        setMobileVoiceListening(false);
        showToast('浏览器语音识别未授权或不可用，可直接文字录入', 'warning');
      };
      rec.onend = () => setMobileVoiceListening(false);
      rec.start();
    } catch {
      setMobileVoiceListening(false);
      showToast('语音采集启动失败，请直接输入现场说明', 'warning');
    }
  };

  const handleMobilePhotoSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMobileCapturePhotoName(file.name);
    const reader = new FileReader();
    reader.onload = () => setMobileCapturePhotoPreview(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.isComposing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }
      if (
        !e.isComposing &&
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        workspaceMode === 'executive' &&
        WORKBENCH_MODULES.includes(activeModule)
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const tabMap: Record<string, NavModule> = {
          '1': 'dashboard',
          '2': 'approvalagent',
          '3': 'inbox',
          '4': 'workitems',
        };
        const target = tabMap[e.key];
        if (target) {
          e.preventDefault();
          navigate(target, {
            workItemId: target === 'workitems' ? null : undefined,
            projectId: undefined,
          });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workspaceMode, activeModule, navigate]);

  const pendingInboxCount = signals.filter(
    (s) => s.status === '待 AI 处理' || s.status === '待人工确认'
  ).length;
  const pendingDiscoveryCount = discoveries.filter((d) => d.status === '待评估').length;
  const activeRiskCount = riskAlerts.filter((r) => r.status !== '已缓解').length;
  const currentUser = users.find((u) => u.id === currentUserId) || users[0];

  useEffect(() => {
    setToastPaused(false);
  }, [toastMessage?.id]);

  useEffect(() => {
    if (!toastMessage || toastPaused) return;
    const timer = setTimeout(() => clearToast(), 4200);
    return () => clearTimeout(timer);
  }, [toastMessage, toastPaused, clearToast]);

  const todayIso = new Date().toISOString().slice(0, 10);
  const activeWorkItemsCount = workItems.filter(
    (w) => w.status !== '已完成' && w.status !== '已取消'
  ).length;
  const riskyWorkItemsCount = workItems.filter(
    (w) =>
      w.status !== '已完成' &&
      w.status !== '已取消' &&
      (w.status === '阻塞' || (Boolean(w.dueDate) && w.dueDate < todayIso))
  ).length;
  const focusUrgentCount = notifSummary.pendingApprovalCount + riskyWorkItemsCount;
  const workbenchTotalPending = notifSummary.pendingApprovalCount + pendingInboxCount;

  const getCounter = (id: NavModule): number | null => {
    if (workspaceMode === 'executive' && id === 'dashboard' && workbenchTotalPending > 0) {
      return workbenchTotalPending;
    }
    if (id === 'approvalagent' && notifSummary.pendingApprovalCount > 0) {
      return notifSummary.pendingApprovalCount;
    }
    if (id === 'inbox' && pendingInboxCount > 0) return pendingInboxCount;
    if (id === 'discovery' && pendingDiscoveryCount > 0) return pendingDiscoveryCount;
    if (id === 'risks' && activeRiskCount > 0) return activeRiskCount;
    return null;
  };

  const breadcrumbTrail = () => {
    if (workspaceMode === 'executive') {
      const parts: string[] = [];
      if (WORKBENCH_MODULES.includes(activeModule)) {
        parts.push('工作台');
        parts.push(EXECUTIVE_MODULE_TITLES[activeModule]);
      } else {
        parts.push(EXECUTIVE_MODULE_TITLES[activeModule]);
      }
      if (activeModule === 'workitems' && selectedWorkItemId) {
        const wi = workItems.find((w) => w.id === selectedWorkItemId);
        parts.push(wi ? wi.title : '任务详情');
      }
      if (activeModule === 'projects' && selectedProjectId) {
        const prj = projects.find((p) => p.id === selectedProjectId);
        parts.push(prj ? prj.name : '项目详情');
      }
      return parts;
    }
    const parts = [MODULE_TITLES[activeModule]];
    if (activeModule === 'workitems' && selectedWorkItemId) {
      const wi = workItems.find((w) => w.id === selectedWorkItemId);
      parts.push(wi ? wi.title : '任务详情');
    }
    if (activeModule === 'projects' && selectedProjectId) {
      const prj = projects.find((p) => p.id === selectedProjectId);
      parts.push(prj ? prj.name : '项目详情');
    }
    return parts;
  };

  // Dedicated Industrial PDA Field Operation Mode (High-Contrast, Large Touch Targets, Live SQLite Sync)
  if (viewportMode === 'pda') {
    const myFieldTasks = workItems.filter(
      (w) =>
        w.status !== '已完成' &&
        w.status !== '已取消' &&
        w.status !== '待验收' &&
        (w.ownerId === currentUserId || (w.assigneeType === 'human' && w.assigneeId === currentUserId))
    );
    const acceptanceTasks = workItems.filter((w) => w.status === '待验收');
    const visiblePdaTasks = pdaTab === 'active' ? myFieldTasks : acceptanceTasks;
    const canApproveWork = permissions.includes('workitem:accept');

    const scannedTask =
      pdaScannedWorkItemId
        ? workItems.find((w) => w.id === pdaScannedWorkItemId) || null
        : null;

    const handlePdaBarcodeDecode = (rawCode: string, presetNote?: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const matchedTask = workItems.find((w) => w.id.toLowerCase() === code.toLowerCase());
      if (matchedTask) {
        setPdaScannedWorkItemId(matchedTask.id);
        setPdaExpandedTaskId(matchedTask.id);
        setPdaLastScanLabel(`已扫码定位工单 ${matchedTask.id}`);
      } else {
        setPdaScannedWorkItemId(null);
        setPdaLastScanLabel(`已扫入设备/物料条码 ${code}`);
        setPdaNote(presetNote || `[扫码 ${code}] 现场巡检发现异常，请及时核查`);
      }
      setPdaWedgeInput('');
      setPdaScannerOpen(false);
    };

    const presetFieldBarcodes = [
      ...myFieldTasks.slice(0, 2).map((wi) => ({
        code: wi.id,
        badge: '工单二维码',
        label: `${wi.id} · ${wi.title.slice(0, 14)}`,
        note: undefined,
      })),
      {
        code: 'EQ-LINE3-PLC-09',
        badge: '设备资产码',
        label: 'EQ-LINE3-PLC-09 · 3号产线PLC网关',
        note: '[扫码 EQ-LINE3-PLC-09] 3号产线PLC采集网关通讯中断，现场需优先排查',
      },
      {
        code: 'MAT-202611-8841',
        badge: '批次物料码',
        label: 'MAT-202611-8841 · 华东仓出库批次',
        note: '[扫码 MAT-202611-8841] 华东仓出库复核发现批次数量差异，已触发异常上报',
      },
    ];

    return (
      <div className="min-h-dvh bg-slate-950 text-white flex flex-col items-center p-3">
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

          {/* Hardware Infrared Scanner Status & Quick Trigger */}
          <div className="px-4 py-2.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] text-emerald-300 min-w-0">
              <Radio className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {pdaLastScanLabel || '扫码输入就绪 · 支持键盘扫码枪 / Web 拍照证据'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPdaScannerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md shrink-0"
            >
              <ScanLine className="w-4 h-4" />
              <span>启动扫码</span>
            </button>
          </div>

          <div className="p-4 space-y-4 flex-1 overflow-y-auto">
            {/* Scanned Work Item Quick Action Card */}
            {scannedTask && (
              <div className="bg-amber-500/15 border-2 border-amber-400 rounded-lg p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="font-bold text-amber-300 inline-flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5" />
                    <span>扫码命中工单 · 快捷执行</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setPdaScannedWorkItemId(null)}
                    className="text-slate-300 hover:text-white"
                    aria-label="关闭扫码定位卡"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="text-sm font-bold text-white leading-snug">
                  {scannedTask.id} · {scannedTask.title}
                </div>
                <div className="text-[13px] text-slate-200 tabular-nums">
                  状态：{scannedTask.status} · 优先级 {scannedTask.priority} · 截止 {scannedTask.dueDate}
                </div>
                {scannedTask.acceptanceCriteria && (
                  <div className="text-[13px] text-amber-100 bg-slate-950/60 rounded p-2">
                    验收标准：{scannedTask.acceptanceCriteria}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {scannedTask.status === '待开始' && (
                    <button
                      type="button"
                      onClick={() => void updateWorkItem(scannedTask.id, { status: '进行中' }, 'PDA 扫码开工')}
                      className="py-2.5 text-[13px] font-bold bg-blue-600 hover:bg-blue-500 text-white rounded-md"
                    >
                      扫码开工
                    </button>
                  )}
                  {scannedTask.status === '进行中' && (
                    <button
                      type="button"
                      onClick={() => void updateWorkItem(scannedTask.id, { status: '待验收' }, 'PDA 扫码完工提验')}
                      className="py-2.5 text-[13px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-md"
                    >
                      扫码完工提验
                    </button>
                  )}
                  {scannedTask.status === '待验收' && canApproveWork && (
                    <button
                      type="button"
                      onClick={() => void acceptWorkItem(scannedTask.id, true, 'PDA 现场核验验收通过')}
                      className="py-2.5 text-[13px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-md"
                    >
                      通过验收
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void updateWorkItem(scannedTask.id, { status: '阻塞' }, 'PDA 扫码上报阻塞')}
                    className="py-2.5 text-[13px] font-bold bg-red-600 hover:bg-red-500 text-white rounded-md"
                  >
                    上报阻塞
                  </button>
                </div>
              </div>
            )}

            <div className="bg-slate-800/80 border border-slate-700 rounded-lg p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[13px] font-semibold text-amber-300">现场异常快速上报（直连统一收件箱）</div>
                <button
                  type="button"
                  onClick={() => setPdaScannerOpen(true)}
                  className="text-[13px] font-semibold text-amber-400 hover:text-amber-300 inline-flex items-center gap-1"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>扫条码填入</span>
                </button>
              </div>
              <input
                value={pdaNote}
                onChange={(e) => setPdaNote(e.target.value)}
                placeholder="扫描设备/物料码或输入现场巡检异常记录..."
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

            {/* PDA Mode Switcher: Active Field Tasks vs Pending Acceptance */}
            <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800 text-[13px] font-bold">
              <button
                type="button"
                onClick={() => setPdaTab('active')}
                className={`py-2 rounded-md transition-colors tabular-nums ${
                  pdaTab === 'active' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                待执行工单 ({myFieldTasks.length})
              </button>
              <button
                type="button"
                onClick={() => setPdaTab('acceptance')}
                className={`py-2 rounded-md transition-colors tabular-nums ${
                  pdaTab === 'acceptance' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                现场待验收 ({acceptanceTasks.length})
              </button>
            </div>

            <div className="space-y-2.5">
              {visiblePdaTasks.length === 0 && (
                <div className="bg-slate-800/60 border border-slate-700 rounded-lg p-5 text-center text-[13px] text-slate-400">
                  {pdaTab === 'active' ? '当前无分配给本人的待执行工单' : '当前无待验收工单'}
                </div>
              )}
              {visiblePdaTasks.map((wi) => {
                const isExpanded = pdaExpandedTaskId === wi.id;
                const commentVal = pdaCommentDrafts[wi.id] || '';
                const isUploading = pdaUploadingTaskId === wi.id;
                return (
                  <div
                    key={wi.id}
                    className={`bg-slate-800 rounded-lg p-3.5 space-y-2.5 border ${
                      pdaScannedWorkItemId === wi.id ? 'border-amber-400' : 'border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[13px] tabular-nums">
                      <span className="text-amber-300 font-bold">{wi.id} · {wi.priority}</span>
                      <span className="text-slate-300">截止 {wi.dueDate}</span>
                    </div>
                    <div className="text-sm font-semibold text-white leading-snug">{wi.title}</div>
                    <div className="flex items-center justify-between text-[13px] text-slate-300">
                      <span>状态：{wi.status} · 证据 {wi.evidenceIds.length} · 评论 {wi.comments.length}</span>
                      <button
                        type="button"
                        onClick={() => setPdaExpandedTaskId(isExpanded ? null : wi.id)}
                        className="inline-flex items-center gap-1 text-amber-300 font-semibold"
                      >
                        <span>{isExpanded ? '收起详情' : '详情/拍照/评论'}</span>
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    </div>

                    {/* Expandable Field Detail: Objective, Acceptance Criteria, Real Photo Upload, Real Comments */}
                    {isExpanded && (
                      <div className="bg-slate-950/75 border border-slate-700 rounded-md p-3 space-y-3 text-[13px]">
                        <div>
                          <div className="text-slate-400 font-semibold">任务目标</div>
                          <div className="text-slate-100 mt-0.5 leading-relaxed">{wi.objective || '—'}</div>
                        </div>
                        <div>
                          <div className="text-amber-300 font-semibold">交付验收标准</div>
                          <div className="text-slate-100 mt-0.5 leading-relaxed">{wi.acceptanceCriteria || '待补充'}</div>
                        </div>

                        {/* Real Camera / File Photo Evidence Upload */}
                        <div className="pt-2 border-t border-slate-800 space-y-1.5">
                          <label className="w-full py-2.5 px-3 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-md text-white font-semibold flex items-center justify-center gap-2 cursor-pointer">
                            <Camera className="w-4 h-4 text-amber-400" />
                            <span>{isUploading ? '照片证据上传归档中...' : '拍照 / 选择现场照片上传归档'}</span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              capture="environment"
                              disabled={isUploading}
                              onChange={(e) => void handlePdaPhotoUpload(wi.id, e)}
                              className="hidden"
                            />
                          </label>
                        </div>

                        {/* Real Field Comment Box */}
                        <div className="pt-2 border-t border-slate-800 space-y-2">
                          <div className="text-slate-300 font-semibold inline-flex items-center gap-1">
                            <MessageSquare className="w-3.5 h-3.5 text-blue-400" />
                            <span>现场沟通记录 ({wi.comments.length})</span>
                          </div>
                          {wi.comments.slice(-2).map((c) => {
                            const authorLabel =
                              users.find((u) => u.id === c.authorId)?.name ||
                              (c.authorType === 'agent' ? `Agent (${c.authorId})` : c.authorId);
                            return (
                              <div key={c.id} className="bg-slate-900 border border-slate-800 rounded p-2 text-slate-200">
                                <div className="text-[13px] text-slate-400 tabular-nums">{authorLabel} · {c.createdAt}</div>
                                <div className="mt-0.5">{c.content}</div>
                              </div>
                            );
                          })}
                          <div className="flex items-center gap-1.5">
                            <input
                              value={commentVal}
                              onChange={(e) =>
                                setPdaCommentDrafts((prev) => ({ ...prev, [wi.id]: e.target.value }))
                              }
                              placeholder="录入现场进度或核验备注..."
                              className="flex-1 px-2.5 py-2 bg-slate-900 border border-slate-600 rounded text-white placeholder:text-slate-400"
                            />
                            <button
                              type="button"
                              disabled={!commentVal.trim()}
                              onClick={async () => {
                                if (!commentVal.trim()) return;
                                await addWorkItemComment(wi.id, `[PDA现场] ${commentVal.trim()}`);
                                setPdaCommentDrafts((prev) => ({ ...prev, [wi.id]: '' }));
                              }}
                              className="px-3 py-2 font-bold bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded shrink-0"
                            >
                              发送
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Large High-Contrast Action Buttons */}
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      {wi.status === '待开始' && (
                        <button
                          type="button"
                          onClick={() => void updateWorkItem(wi.id, { status: '进行中' }, 'PDA 现场开工')}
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
                      {wi.status === '待验收' && canApproveWork && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void acceptWorkItem(
                                wi.id,
                                true,
                                commentVal.trim() || 'PDA 现场核验交付标准与照片证据通过'
                              )
                            }
                            className="py-2.5 text-[13px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded-md inline-flex items-center justify-center gap-1"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>通过验收</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void acceptWorkItem(
                                wi.id,
                                false,
                                commentVal.trim() || 'PDA 现场核验未达交付标准，退回整改'
                              )
                            }
                            className="py-2.5 text-[13px] font-bold bg-red-600/90 hover:bg-red-500 text-white rounded-md inline-flex items-center justify-center gap-1"
                          >
                            <XCircle className="w-4 h-4" />
                            <span>退回整改</span>
                          </button>
                        </>
                      )}
                      {wi.status !== '待验收' && (
                        <button
                          type="button"
                          onClick={() => void updateWorkItem(wi.id, { status: '阻塞' }, 'PDA 现场上报阻塞')}
                          className="py-2.5 text-[13px] font-bold bg-red-600/90 hover:bg-red-500 text-white rounded-md"
                        >
                          上报阻塞
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Industrial PDA Hardware / Camera Barcode Scanner Modal */}
        <NativeDialog
          open={pdaScannerOpen}
          onClose={() => setPdaScannerOpen(false)}
          variant="center"
          closedBy="any"
          backdropTone="dark"
          ariaLabel="PDA 红外扫码与摄像头取景框"
          className="max-w-[390px]"
        >
          <div className="w-full bg-slate-900 text-white border border-slate-600 rounded-xl overflow-hidden shadow-2xl">
              <div className="px-4 py-3 bg-slate-950 border-b border-slate-700 flex items-center justify-between">
                <div className="flex items-center gap-2 text-amber-400 font-bold text-sm">
                  <ScanLine className="w-4 h-4" />
                  <span>PDA 红外扫码 / 摄像头取景框</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPdaScannerOpen(false)}
                  className="text-slate-400 hover:text-white p-1"
                  aria-label="关闭扫码框"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-4">
                {/* Simulated Laser Viewfinder */}
                <div className="relative h-40 rounded-lg bg-slate-950 border border-slate-700 flex flex-col items-center justify-center overflow-hidden">
                  <div className="w-48 h-24 border-2 border-amber-400/80 rounded-md relative flex items-center justify-center">
                    <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 h-0.5 bg-red-500" />
                    <QrCode className="w-10 h-10 text-slate-600" />
                  </div>
                  <span className="text-[13px] text-slate-400 mt-2">
                    对准工单二维码或按下 PDA 侧边红外扫描键（原型模拟）
                  </span>
                </div>

                {/* Hardware Wedge Keyboard Input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handlePdaBarcodeDecode(pdaWedgeInput);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    value={pdaWedgeInput}
                    onChange={(e) => setPdaWedgeInput(e.target.value)}
                    placeholder="扫码枪键盘输入或手输条码回车..."
                    autoFocus
                    className="flex-1 px-3 py-2 text-sm bg-slate-950 border border-slate-600 rounded-md text-white placeholder:text-slate-400 tabular-nums"
                  />
                  <button
                    type="submit"
                    className="px-3 py-2 text-[13px] font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-md shrink-0"
                  >
                    识别
                  </button>
                </form>

                {/* Preset One-Tap Barcode Simulation Chips */}
                <div className="space-y-2">
                  <div className="text-[13px] font-semibold text-slate-300">点击下方现场示例码一键模拟扫入：</div>
                  <div className="space-y-1.5">
                    {presetFieldBarcodes.map((item) => (
                      <button
                        key={item.code}
                        type="button"
                        onClick={() => handlePdaBarcodeDecode(item.code, item.note)}
                        className="w-full text-left px-3 py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-amber-400/70 rounded-md flex items-center justify-between gap-2 transition-colors"
                      >
                        <span className="text-[13px] font-medium text-white truncate">{item.label}</span>
                        <span className="text-[13px] font-medium text-amber-300 shrink-0">
                          {item.badge}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
        </NativeDialog>

        {toastMessage && (
          <TopLayerToast
            text={toastMessage.text}
            tone={toastMessage.tone}
            variant="pda"
            onClose={clearToast}
            onPauseChange={setToastPaused}
          />
        )}
      </div>
    );
  }

  const renderNav = () => (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-14 px-5 flex items-center justify-between border-b border-border-hairline shrink-0">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="text-[21px] font-bold tracking-[-0.035em] text-[#0D306F] hover:text-[#174A8D] transition-colors whitespace-nowrap shrink-0"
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

      <nav className="flex-1 overflow-y-auto px-3 pt-4 pb-4 lg:pt-6 space-y-5">
        {workspaceMode === 'executive' ? (
          <div className="flex flex-col h-full justify-between">
            <div className="space-y-6">
              {EXECUTIVE_NAV_GROUPS.map((group, groupIndex) => (
                <div key={group.label}>
                  {groupIndex > 0 && (
                    <div className="px-3 mb-1.5 text-[13px] font-medium text-slate-400">
                      {group.label}
                    </div>
                  )}
                  <div className="space-y-1">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = item.matches
                        ? item.matches.includes(activeModule)
                        : activeModule === item.id;
                      const count = getCounter(item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => preloadModule(item.id, { permissions })}
                          onFocus={() => preloadModule(item.id, { permissions })}
                          onClick={() => {
                            fastNavigate(item.id, {
                              workItemId: item.id === 'workitems' ? null : undefined,
                              projectId: item.id === 'projects' ? null : undefined,
                            });
                            setMobileNavOpen(false);
                          }}
                          className={`w-full h-[42px] flex items-center justify-between gap-2 px-3 rounded-xl text-left transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 font-medium'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-500'}`}
                            />
                            <span className="text-sm truncate">{item.label}</span>
                          </span>
                          {count !== null && (
                            <span
                              className={`text-[13px] font-semibold tabular-nums shrink-0 ${
                                active ? 'text-blue-700' : 'text-slate-500'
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
            </div>

            <div className="pt-3 border-t border-slate-100 mt-4">
              <button
                type="button"
                onMouseEnter={() => preloadModule('admincenter', { permissions })}
                onFocus={() => preloadModule('admincenter', { permissions })}
                onClick={() => {
                  startTransition(() => {
                    setWorkspaceMode('full');
                    navigate('admincenter');
                  });
                  setMobileNavOpen(false);
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left text-[13px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap"
              >
                <SlidersHorizontal className="w-4 h-4 text-slate-500 shrink-0" />
                <span>系统管理与配置</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="pb-3 border-b border-slate-200">
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('executive');
                  navigate('dashboard');
                  setMobileNavOpen(false);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-blue-700 bg-blue-50/70 hover:bg-blue-100/70 transition-colors"
              >
                <LayoutDashboard className="w-4 h-4 shrink-0" />
                <span className="truncate">返回今日工作台</span>
              </button>
            </div>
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
                        onMouseEnter={() => preloadModule(item.id, { permissions })}
                        onFocus={() => preloadModule(item.id, { permissions })}
                        onClick={() => {
                          fastNavigate(item.id, {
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
          </>
        )}
      </nav>

      <div className="relative p-2.5 border-t border-slate-200 shrink-0 bg-slate-50/60">
        {accountMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={() => {
                setAccountMenuOpen(false);
                setDemoPackMenuOpen(false);
              }}
            />
            <div
              role="menu"
              aria-label="账号与低频操作"
              className="absolute bottom-full left-2.5 right-2.5 mb-2 z-50 bg-white border border-slate-200 rounded-lg shadow-lg p-1.5 space-y-1"
            >
              <div className="px-2.5 py-2 border-b border-slate-100 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-slate-900 truncate">
                    {currentUser?.name || '已认证用户'}
                  </span>
                  <span className="text-[12px] text-blue-700 font-medium shrink-0">
                    {currentRole?.name || '成员'}
                  </span>
                </div>
                {currentUser?.title && (
                  <div className="text-[12px] text-slate-600 truncate">{currentUser.title}</div>
                )}
                {currentUser?.email && (
                  <div className="text-[12px] tabular-nums text-slate-500 truncate">{currentUser.email}</div>
                )}
              </div>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setDemoPackMenuOpen(false);
                  setPwdError(null);
                  setCurrPwd('');
                  setNewPwd('');
                  setConfirmPwd('');
                  setPasswordModalOpen(true);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>修改密码</span>
              </button>

              {workspaceMode === 'full' &&
                permissions.includes('org:manage') &&
                authStatus?.allowTestAccounts &&
                authStatus?.demoResetAllowed !== false && (
                <div className="pt-1 border-t border-slate-100 space-y-1">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={busyAction === 'admin:deploy-demo-pack'}
                    onClick={() => setDemoPackMenuOpen((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-blue-700 hover:bg-blue-50/70 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2 truncate">
                      {lastDemoPackDeploy?.packId === 'solar_pv_ci' ? (
                        <Sun className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      ) : (
                        <PackagePlus className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{busyAction === 'admin:deploy-demo-pack' ? '切换中...' : '切换演示数据包'}</span>
                    </span>
                    {demoPackMenuOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>

                  {demoPackMenuOpen && (
                    <div className="pl-2 space-y-1">
                      <button
                        type="button"
                        disabled={busyAction === 'admin:deploy-demo-pack'}
                        onClick={() => {
                          setDemoPackMenuOpen(false);
                          setAccountMenuOpen(false);
                          void deployDemoPack('solar_pv_ci');
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-md transition-colors flex items-start gap-2 cursor-pointer ${
                          lastDemoPackDeploy?.packId === 'solar_pv_ci'
                            ? 'bg-amber-50 text-amber-950 border border-amber-200'
                            : 'hover:bg-amber-50/70 text-slate-700'
                        }`}
                      >
                        <Sun className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-[12px] font-medium leading-snug">工商业分布式光伏电站</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === 'admin:deploy-demo-pack'}
                        onClick={() => {
                          setDemoPackMenuOpen(false);
                          setAccountMenuOpen(false);
                          void deployDemoPack('enterprise_general');
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-md transition-colors flex items-start gap-2 cursor-pointer ${
                          lastDemoPackDeploy?.packId === 'enterprise_general'
                            ? 'bg-blue-50 text-blue-950 border border-blue-200'
                            : 'hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <PackagePlus className="w-3.5 h-3.5 text-blue-700 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-[12px] font-medium leading-snug">通用企业数字化协同</div>
                        </div>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setDemoPackMenuOpen(false);
                      void resetDemoData();
                    }}
                    title="重置开发测试环境业务数据（受只追加保护，历史审计日志不会删除）"
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>重置演示库</span>
                  </button>
                </div>
              )}

              <div className="pt-1 border-t border-slate-100">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setDemoPackMenuOpen(false);
                    void logout();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-red-700 hover:bg-red-50 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>退出登录</span>
                </button>
              </div>
            </div>
          </>
        )}

        <button
          type="button"
          onClick={() => setAccountMenuOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={accountMenuOpen}
          title="账号信息与设置"
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer ${
            accountMenuOpen ? 'bg-blue-50/90' : 'hover:bg-blue-50/60'
          }`}
        >
          <div className="w-8 h-8 rounded-full bg-gradient-to-b from-[#21569E] via-[#174A8D] to-[#0D306F] text-white text-[13px] font-semibold flex items-center justify-center shrink-0 shadow-xs">
            {(currentUser?.name || '用').slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-semibold text-[#0D306F] truncate">
                {currentUser?.name || '已认证用户'}
              </span>
              <span className="text-[12px] text-[#21569E] font-medium shrink-0">
                {currentRole?.name || '成员'}
              </span>
            </div>
            <div className="text-[12px] text-slate-500 truncate">
              {currentUser?.title || currentUser?.email || '账号设置'}
            </div>
          </div>
          <ChevronUp
            className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
              accountMenuOpen ? 'rotate-180 text-[#21569E]' : ''
            }`}
          />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-canvas text-ink">
      <aside className={`${viewportMode === 'mobile' ? 'hidden' : 'hidden lg:block'} w-[248px] shrink-0 sticky top-0 h-dvh`}>
        {renderNav()}
      </aside>

      <NativeDialog
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        variant="drawer-left"
        closedBy="any"
        backdropTone="subtle"
        ariaLabel="主导航菜单"
        className="w-[260px]"
      >
        <div className="w-full h-full shadow-xl">{renderNav()}</div>
      </NativeDialog>

      <div
        className={`flex-1 min-w-0 flex flex-col ${
          viewportMode === 'mobile' ? 'max-w-[430px] mx-auto border-x border-border-hairline bg-canvas shadow-sm' : ''
        }`}
      >
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-3 sticky top-0 z-20 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-expanded={mobileNavOpen}
              aria-haspopup="dialog"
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
                        if (workspaceMode === 'executive' && WORKBENCH_MODULES.includes(activeModule)) {
                          navigate('dashboard', { workItemId: null, projectId: null });
                        } else {
                          navigate(activeModule, { workItemId: null, projectId: null });
                        }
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
            {/* Clean Return Button when in System Admin Mode */}
            {workspaceMode === 'full' && (
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMode('executive');
                  navigate('dashboard');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md whitespace-nowrap transition-colors shrink-0"
              >
                <LayoutDashboard className="w-3.5 h-3.5 shrink-0" />
                <span>返回今日工作台</span>
              </button>
            )}

            {/* Global Search Trigger */}
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={searchOpen}
              className="inline-flex items-center gap-2 px-2.5 py-1.5 text-[13px] text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors whitespace-nowrap"
              title="全局搜索 (⌘K / Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 text-blue-700 shrink-0" />
              <span className="hidden md:inline">搜索项目 / 待办</span>
              <kbd className="hidden xl:inline-block text-[13px] tabular-nums text-slate-500">
                ⌘K
              </kbd>
            </button>

            {/* PC / Mobile / Industrial PDA Switcher (visible in Professional Backend mode) */}
            {workspaceMode === 'full' && (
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
            )}

            {/* Unified Approval & Notification Trigger (inline tabular count, zero micro-pill) */}
            <button
              type="button"
              onClick={() => {
                setNotifDrawerTab(notifSummary.pendingApprovalCount > 0 ? 'approvals' : 'notifications');
                setNotifDrawerOpen(true);
              }}
              aria-label="打开统一审批与消息通知中心"
              aria-haspopup="dialog"
              aria-expanded={notifDrawerOpen}
              title={`待审批 ${notifSummary.pendingApprovalCount} · 未读消息 ${notifSummary.unreadNotificationCount}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[13px] text-slate-700 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors shrink-0 whitespace-nowrap"
            >
              <Bell className="w-4 h-4 shrink-0" />
              {notifSummary.totalBadgeCount > 0 && (
                <span className="font-semibold tabular-nums text-red-700">
                  {notifSummary.totalBadgeCount > 99 ? '99+' : notifSummary.totalBadgeCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={createModalOpen}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span className={viewportMode === 'mobile' ? 'hidden' : 'inline'}>
                {workspaceMode === 'executive' ? '新建待办' : '新建工作事项'}
              </span>
            </button>
          </div>
        </header>

        <main className={`flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto ${viewportMode === 'mobile' ? 'pb-24' : ''}`}>
          {/* Unified Executive Workbench Switcher: 2026 Tactile Segmented Dock + Signal-First Counters + Alt+1~4 */}
          {workspaceMode === 'executive' && WORKBENCH_MODULES.includes(activeModule) && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <nav
                role="tablist"
                aria-label="工作台视图切换"
                className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#E8EFF8] border border-[#D4E1F2] overflow-x-auto max-w-full"
              >
                {(
                  [
                    {
                      id: 'dashboard' as NavModule,
                      label: '今日焦点',
                      shortcut: 'Alt+1',
                      icon: LayoutDashboard,
                      active: activeModule === 'dashboard',
                      signalText: focusUrgentCount > 0 ? String(focusUrgentCount) : null,
                      signalTone: 'text-[#526B8F]',
                    },
                    {
                      id: 'approvalagent' as NavModule,
                      label: '审批处理',
                      shortcut: 'Alt+2',
                      icon: Bot,
                      active: activeModule === 'approvalagent',
                      signalText:
                        notifSummary.pendingApprovalCount > 0
                          ? String(notifSummary.pendingApprovalCount)
                          : null,
                      signalTone: 'text-[#21569E] font-semibold',
                    },
                    {
                      id: 'inbox' as NavModule,
                      label: '会议与消息',
                      shortcut: 'Alt+3',
                      icon: Inbox,
                      active: activeModule === 'inbox',
                      signalText: pendingInboxCount > 0 ? String(pendingInboxCount) : null,
                      signalTone: 'text-amber-700 font-semibold',
                    },
                    {
                      id: 'workitems' as NavModule,
                      label: '项目与任务',
                      shortcut: 'Alt+4',
                      icon: CheckSquare,
                      active: activeModule === 'workitems' || activeModule === 'projects',
                      signalText:
                        riskyWorkItemsCount > 0
                          ? `${riskyWorkItemsCount} 异常`
                          : activeWorkItemsCount > 0
                            ? String(activeWorkItemsCount)
                            : null,
                      signalTone:
                        riskyWorkItemsCount > 0 ? 'text-red-700 font-semibold' : 'text-[#526B8F]',
                    },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={tab.active}
                      title={`${tab.label}（快捷键 ${tab.shortcut}）`}
                      onMouseEnter={() => preloadModule(tab.id, { permissions })}
                      onFocus={() => preloadModule(tab.id, { permissions })}
                      onClick={() =>
                        fastNavigate(tab.id, {
                          workItemId: tab.id === 'workitems' ? null : undefined,
                          projectId: undefined,
                        })
                      }
                      className={`group h-8 inline-flex items-center gap-2 px-3.5 text-sm rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        tab.active
                          ? 'bg-white text-[#0D306F] font-semibold shadow-[0_1px_2px_rgba(13,48,111,0.10)] ring-1 ring-[#21569E]/12'
                          : 'text-[#465B78] hover:text-[#0D306F] hover:bg-white/65 font-medium'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          tab.active ? 'text-[#21569E]' : 'text-[#697D9B] group-hover:text-[#174A8D]'
                        }`}
                      />
                      <span>{tab.label}</span>
                      {tab.signalText !== null && (
                        <span className={`text-[13px] tabular-nums ${tab.signalTone}`}>
                          {tab.signalText}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>

              {activeModule === 'workitems' || activeModule === 'projects' ? (
                <div
                  role="tablist"
                  aria-label="项目与任务视角切换"
                  className="inline-flex items-center gap-0.5 p-1 rounded-xl bg-[#E8EFF8] border border-[#D4E1F2] text-[13px]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeModule === 'workitems'}
                    onMouseEnter={() => preloadModule('workitems', { permissions })}
                    onFocus={() => preloadModule('workitems', { permissions })}
                    onClick={() => fastNavigate('workitems', { workItemId: null })}
                    className={`h-8 inline-flex items-center px-3 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      activeModule === 'workitems'
                        ? 'bg-white text-[#0D306F] font-semibold shadow-[0_1px_2px_rgba(13,48,111,0.10)] ring-1 ring-[#21569E]/12'
                        : 'text-[#465B78] hover:text-[#0D306F] font-medium'
                    }`}
                  >
                    任务台账
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeModule === 'projects'}
                    onMouseEnter={() => preloadModule('projects', { permissions })}
                    onFocus={() => preloadModule('projects', { permissions })}
                    onClick={() => fastNavigate('projects', { projectId: null })}
                    className={`h-8 inline-flex items-center px-3 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                      activeModule === 'projects'
                        ? 'bg-white text-[#0D306F] font-semibold shadow-[0_1px_2px_rgba(13,48,111,0.10)] ring-1 ring-[#21569E]/12'
                        : 'text-[#465B78] hover:text-[#0D306F] font-medium'
                    }`}
                  >
                    项目进度
                  </button>
                </div>
              ) : (
                <span className="hidden xl:inline text-[13px] text-[#7A8FA9] tabular-nums select-none">
                  快捷键 Alt + 1~4 快速切换
                </span>
              )}
            </div>
          )}

          {/* Contextual Banner when deep-linked into an advanced backend view while in Executive Mode */}
          {workspaceMode === 'executive' &&
            !EXECUTIVE_NAV_ITEMS.some((item) =>
              item.matches ? item.matches.includes(activeModule) : item.id === activeModule
            ) && (
              <div className="mb-4 px-4 py-2.5 bg-white border border-slate-200 rounded-md flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <span className="text-slate-600">
                  当前正查看系统后台页面：<strong className="text-slate-900">{MODULE_TITLES[activeModule]}</strong>
                </span>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => navigate('dashboard')}
                    className="font-medium text-blue-700 hover:underline whitespace-nowrap"
                  >
                    返回今日工作台
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceMode('full')}
                    className="font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
                  >
                    展开完整后台菜单
                  </button>
                </div>
              </div>
            )}

          {children}
        </main>

        {/* Mobile Sticky Bottom Navigation Bar */}
        {viewportMode === 'mobile' && (
          <nav
            aria-label="移动端底部快捷导航"
            className="sticky bottom-0 z-30 bg-white border-t border-slate-200 px-2 py-1.5 grid grid-cols-5 gap-1"
          >
            {(
              [
                { id: 'dashboard', label: '看板', icon: LayoutDashboard },
                { id: 'inbox', label: '收件箱', icon: Inbox },
                { id: 'workitems', label: '任务', icon: CheckSquare },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`flex flex-col items-center justify-center py-1 rounded-md text-[13px] font-medium ${
                    active ? 'text-blue-700 bg-blue-50/80' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4 mb-0.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setNotifDrawerTab('approvals');
                setNotifDrawerOpen(true);
              }}
              className="flex flex-col items-center justify-center py-1 rounded-md text-[13px] font-medium text-slate-600 hover:bg-slate-50"
            >
              <Bell className="w-4 h-4 mb-0.5" />
              <span className="tabular-nums">
                通知{notifSummary.totalBadgeCount > 0 ? `(${notifSummary.totalBadgeCount > 99 ? '99+' : notifSummary.totalBadgeCount})` : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMobileQuickCaptureOpen(true)}
              className="flex flex-col items-center justify-center py-1 rounded-md text-[13px] font-semibold text-white bg-blue-700 hover:bg-blue-800"
            >
              <Camera className="w-4 h-4 mb-0.5" />
              <span>采集</span>
            </button>
          </nav>
        )}
      </div>

      {toastMessage && (
        <TopLayerToast
          text={toastMessage.text}
          tone={toastMessage.tone}
          variant="desktop"
          onClose={clearToast}
          onPauseChange={setToastPaused}
        />
      )}

      <CreateWorkItemModal
        open={createModalOpen}
        defaultProjectId={activeModule === 'projects' ? selectedProjectId : null}
        onClose={() => setCreateModalOpen(false)}
      />

      <GlobalSemanticSearchModal open={searchOpen} onClose={() => setSearchOpen(false)} />

      <NotificationAndApprovalDrawer
        open={notifDrawerOpen}
        initialTab={notifDrawerTab}
        onClose={() => setNotifDrawerOpen(false)}
      />

      {/* Mobile Quick Voice / Photo Signal Intake Modal */}
      <NativeDialog
        open={mobileQuickCaptureOpen}
        onClose={() => setMobileQuickCaptureOpen(false)}
        variant="bottom-sheet"
        closedBy="any"
        ariaLabel="移动端快捷语音与拍照采集"
        className="max-w-[420px]"
      >
        <div className="w-full bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div className="font-semibold text-slate-900 text-sm flex items-center gap-1.5">
              <Camera className="w-4 h-4 text-blue-700" />
              <span>移动端快捷语音 / 拍照采集</span>
            </div>
            <button
              type="button"
              aria-label="关闭采集弹窗"
              onClick={() => setMobileQuickCaptureOpen(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!mobileCaptureNote.trim()) return;
                const title =
                  mobileCaptureTitle.trim() || `移动端现场采集：${mobileCaptureNote.trim().slice(0, 22)}`;
                const photoSuffix = mobileCapturePhotoName ? `\n[附现场照片：${mobileCapturePhotoName}]` : '';
                await submitManualSignal(title, `${mobileCaptureNote.trim()}${photoSuffix}`, 'P1', '人工提交');
                setMobileCaptureTitle('');
                setMobileCaptureNote('');
                setMobileCapturePhotoName(null);
                setMobileCapturePhotoPreview(null);
                setMobileQuickCaptureOpen(false);
                navigate('inbox');
              }}
              className="p-4 space-y-3 text-[13px]"
            >
              <div>
                <label className="block font-medium text-slate-700 mb-1">事项主题（可选）</label>
                <input
                  value={mobileCaptureTitle}
                  onChange={(e) => setMobileCaptureTitle(e.target.value)}
                  placeholder="例如：客户现场巡检异常记录"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium text-slate-700">现场说明 / 语音转写内容 *</label>
                  <button
                    type="button"
                    onClick={handleMobileVoiceInput}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[13px] font-medium ${
                      mobileVoiceListening
                        ? 'bg-red-100 text-red-700'
                        : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                    }`}
                  >
                    <Mic className="w-3.5 h-3.5" />
                    <span>{mobileVoiceListening ? '正在听写...' : '语音转文字'}</span>
                  </button>
                </div>
                <textarea
                  rows={3}
                  required
                  value={mobileCaptureNote}
                  onChange={(e) => setMobileCaptureNote(e.target.value)}
                  placeholder="口述或输入现场发现的问题、责任线索与截止诉求..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="w-full py-2.5 px-3 border border-dashed border-slate-300 hover:border-blue-400 rounded-md flex items-center justify-center gap-2 text-slate-700 font-medium cursor-pointer bg-slate-50">
                  <Upload className="w-4 h-4 text-blue-700" />
                  <span>{mobileCapturePhotoName ? `已选照片：${mobileCapturePhotoName}` : '调用摄像头拍照 / 上传现场图片'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleMobilePhotoSelect}
                    className="hidden"
                  />
                </label>
                {mobileCapturePhotoPreview && (
                  <img
                    src={mobileCapturePhotoPreview}
                    alt="现场采集照片预览"
                    className="mt-2 h-28 w-full object-cover rounded-md border border-slate-200"
                  />
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setMobileQuickCaptureOpen(false)}
                  className="px-3 py-2 text-slate-600 border border-slate-200 rounded-md"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!mobileCaptureNote.trim()}
                  className="px-4 py-2 font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md"
                >
                  提交至统一收件箱
                </button>
              </div>
            </form>
          </div>
      </NativeDialog>

      <NativeDialog
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
        variant="center"
        closedBy="closerequest"
        ariaLabel="修改登录密码"
        className="max-w-sm"
      >
        <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">修改登录密码</h3>
              <button
                type="button"
                aria-label="关闭修改密码弹窗"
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
                <div
                  role="alert"
                  aria-live="assertive"
                  className="bg-red-50 border border-red-200 text-red-700 text-[13px] rounded px-3 py-2"
                >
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
      </NativeDialog>
    </div>
  );
}
