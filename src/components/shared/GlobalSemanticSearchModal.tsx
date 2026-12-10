import {
  Activity,
  BarChart3,
  Bot,
  Briefcase,
  CheckSquare,
  Clock,
  Compass,
  CornerDownLeft,
  FileCheck2,
  Inbox,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest, isSessionUnauthorizedError } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { GlobalSearchResponse, GlobalSearchResultItem, NavModule } from '../../types/domain';
import { NativeDialog } from './NativeDialog';

type EntityFilter = 'all' | 'workitem' | 'project' | 'signal' | 'risk' | 'discovery' | 'evidence';
type EntityType = GlobalSearchResultItem['entityType'];

interface GlobalSemanticSearchModalProps {
  open: boolean;
  onClose: () => void;
  onCreateTask?: () => void;
}

interface QuickCommand {
  id: string;
  title: string;
  subtitle: string;
  keywords: string;
  icon: typeof Plus;
  action: () => void;
}

interface RecentEntry {
  key: string;
  title: string;
  subtitle: string;
  meta: string;
  entityType: EntityType;
  targetModule: NavModule;
  navOpts: GlobalSearchResultItem['navOpts'];
}

interface PaletteRow {
  key: string;
  kind: 'command' | 'recent' | 'result';
  title: string;
  subtitle?: string;
  meta?: string;
  icon: typeof Search;
  iconTone: string;
  onSelect: () => void;
}

interface PaletteSection {
  id: string;
  label: string;
  rows: PaletteRow[];
}

const RECENT_STORAGE_KEY = 'haflow_command_recent_v1';

const SCOPE_TABS: Array<{ id: EntityFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'workitem', label: '任务' },
  { id: 'project', label: '项目' },
  { id: 'signal', label: '会议与信号' },
  { id: 'risk', label: '风险' },
  { id: 'discovery', label: '洞察' },
  { id: 'evidence', label: '证据' },
];

const GROUP_ORDER: EntityType[] = ['workitem', 'project', 'signal', 'risk', 'discovery', 'evidence'];

const ENTITY_META: Record<EntityType, { label: string; icon: typeof Search; tone: string }> = {
  workitem: { label: '任务', icon: CheckSquare, tone: 'bg-[#EEF4FB] text-[#21569E]' },
  project: { label: '项目', icon: Briefcase, tone: 'bg-[#E9F6F3] text-[#0D9478]' },
  signal: { label: '会议与信号', icon: Inbox, tone: 'bg-[#EFF3FF] text-[#3B5BDB]' },
  risk: { label: '风险告警', icon: Activity, tone: 'bg-[#FEF2F2] text-[#C81E1E]' },
  discovery: { label: '智能洞察', icon: Compass, tone: 'bg-[#F5F3FF] text-[#6D28D9]' },
  evidence: { label: '交付证据', icon: FileCheck2, tone: 'bg-[#F1F5F9] text-[#475569]' },
};

function readRecentEntries(): RecentEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 4);
  } catch {
    return [];
  }
}

function saveRecentEntry(entry: RecentEntry): RecentEntry[] {
  const prev = readRecentEntries();
  const next = [entry, ...prev.filter((item) => item.key !== entry.key)].slice(0, 4);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private mode errors
  }
  return next;
}

export function GlobalSemanticSearchModal({ open, onClose, onCreateTask }: GlobalSemanticSearchModalProps) {
  const navigate = useAppStore((s) => s.navigate);
  const [query, setQuery] = useState('');
  const [entity, setEntity] = useState<EntityFilter>('all');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [response, setResponse] = useState<GlobalSearchResponse | null>(null);
  const [recentItems, setRecentItems] = useState<RecentEntry[]>(() => readRecentEntries());
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setEntity('all');
      setActiveIndex(0);
      setErrorMsg(null);
      return;
    }
    setRecentItems(readRecentEntries());
    const t = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let dead = false;
    const trimmed = query.trim();
    const delay = trimmed ? 120 : 0;
    const t = window.setTimeout(() => {
      setLoading(true);
      setErrorMsg(null);
      const qs = new URLSearchParams({
        q: trimmed,
        mode: 'semantic',
        entity,
        limit: trimmed ? '30' : '8',
      });
      void apiRequest<GlobalSearchResponse>(`/search?${qs.toString()}`)
        .then((res) => {
          if (!dead) setResponse(res);
        })
        .catch((err) => {
          if (!dead && !isSessionUnauthorizedError(err)) {
            setErrorMsg(err instanceof Error ? err.message : '检索服务暂时不可用');
          }
        })
        .finally(() => {
          if (!dead) setLoading(false);
        });
    }, delay);
    return () => {
      dead = true;
      window.clearTimeout(t);
    };
  }, [open, query, entity]);

  const quickCommands = useMemo<QuickCommand[]>(
    () => [
      {
        id: 'cmd-create-task',
        title: '新建工作任务',
        subtitle: '打开七要素建单面板，快速发起任务',
        keywords: '新建 创建 任务 task workitem 建单',
        icon: Plus,
        action: () => {
          onClose();
          if (onCreateTask) onCreateTask();
          else navigate('workitems');
        },
      },
      {
        id: 'cmd-inbox',
        title: '会议与消息待办',
        subtitle: '导入会议纪要或确认 AI 拆解的任务草稿',
        keywords: '会议 纪要 消息 待办 inbox signal 导入 上传',
        icon: Inbox,
        action: () => {
          onClose();
          navigate('inbox');
        },
      },
      {
        id: 'cmd-approval',
        title: '我的审批代理',
        subtitle: '处理待审批单据与管理自动放行规则',
        keywords: '审批 代理 规则 报销 请假 approval agent',
        icon: Bot,
        action: () => {
          onClose();
          navigate('approvalagent');
        },
      },
      {
        id: 'cmd-goalagent',
        title: 'AI 专项排查',
        subtitle: '下达跨模块经营排查目标，自动归因汇报',
        keywords: 'ai 排查 智能体 目标 专项 goal agent',
        icon: Sparkles,
        action: () => {
          onClose();
          navigate('goalagent');
        },
      },
      {
        id: 'cmd-projects',
        title: '项目与任务',
        subtitle: '查看项目总览、任务台账、协作看板与里程碑排期',
        keywords: '项目 任务 管理 总览 看板 进度 里程碑 project task',
        icon: Briefcase,
        action: () => {
          onClose();
          navigate('projects');
        },
      },
      {
        id: 'cmd-analytics',
        title: '经营复盘与报表',
        subtitle: '浏览经营效能指标、趋势与周期复盘',
        keywords: '报表 复盘 周报 分析 经营 analytics',
        icon: BarChart3,
        action: () => {
          onClose();
          navigate('analytics');
        },
      },
    ],
    [navigate, onClose, onCreateTask]
  );

  const openSearchResult = (item: GlobalSearchResultItem) => {
    const key = `${item.entityType}:${item.id}`;
    setRecentItems(
      saveRecentEntry({
        key,
        title: item.title,
        subtitle: item.snippet || '',
        meta: item.meta || '',
        entityType: item.entityType,
        targetModule: item.targetModule,
        navOpts: item.navOpts || {},
      })
    );
    onClose();
    navigate(item.targetModule, item.navOpts || {});
  };

  const openRecentItem = (entry: RecentEntry) => {
    setRecentItems(saveRecentEntry(entry));
    onClose();
    navigate(entry.targetModule, entry.navOpts || {});
  };

  const trimmedQuery = query.trim();
  const isIdleMode = !trimmedQuery && entity === 'all';
  const results = response?.results || [];
  const countsByEntity = response?.countsByEntity;

  const sections = useMemo<PaletteSection[]>(() => {
    const list: PaletteSection[] = [];
    const lowerQ = trimmedQuery.toLowerCase();

    if (isIdleMode) {
      list.push({
        id: 'quick-commands',
        label: '快捷指令',
        rows: quickCommands.map((cmd) => ({
          key: cmd.id,
          kind: 'command',
          title: cmd.title,
          subtitle: cmd.subtitle,
          icon: cmd.icon,
          iconTone: 'bg-[#EEF4FB] text-[#21569E]',
          onSelect: cmd.action,
        })),
      });

      if (recentItems.length > 0) {
        list.push({
          id: 'recent-items',
          label: '最近访问',
          rows: recentItems.map((entry) => ({
            key: `recent:${entry.key}`,
            kind: 'recent',
            title: entry.title,
            subtitle: entry.subtitle,
            meta: entry.meta || ENTITY_META[entry.entityType]?.label,
            icon: Clock,
            iconTone: 'bg-[#F4F7FB] text-[#697D9B]',
            onSelect: () => openRecentItem(entry),
          })),
        });
      }

      const recentKeys = new Set(recentItems.map((r) => r.key));
      const focusRows = results
        .filter((r) => !recentKeys.has(`${r.entityType}:${r.id}`))
        .slice(0, 5)
        .map((r) => {
          const metaCfg = ENTITY_META[r.entityType];
          return {
            key: `focus:${r.entityType}:${r.id}`,
            kind: 'result' as const,
            title: r.title,
            subtitle: r.snippet,
            meta: r.meta || metaCfg.label,
            icon: metaCfg.icon,
            iconTone: metaCfg.tone,
            onSelect: () => openSearchResult(r),
          };
        });

      if (focusRows.length > 0) {
        list.push({
          id: 'recent-focus',
          label: '近期活跃事项',
          rows: focusRows,
        });
      }
      return list;
    }

    if (entity === 'all' && lowerQ) {
      const matchedCmds = quickCommands.filter((cmd) =>
        `${cmd.title} ${cmd.subtitle} ${cmd.keywords}`.toLowerCase().includes(lowerQ)
      );
      if (matchedCmds.length > 0) {
        list.push({
          id: 'matched-commands',
          label: '快捷指令',
          rows: matchedCmds.map((cmd) => ({
            key: cmd.id,
            kind: 'command',
            title: cmd.title,
            subtitle: cmd.subtitle,
            icon: cmd.icon,
            iconTone: 'bg-[#EEF4FB] text-[#21569E]',
            onSelect: cmd.action,
          })),
        });
      }
    }

    if (entity === 'all') {
      for (const groupType of GROUP_ORDER) {
        const grouped = results.filter((r) => r.entityType === groupType);
        if (grouped.length === 0) continue;
        const metaCfg = ENTITY_META[groupType];
        list.push({
          id: `group-${groupType}`,
          label: metaCfg.label,
          rows: grouped.map((r) => ({
            key: `${r.entityType}:${r.id}`,
            kind: 'result',
            title: r.title,
            subtitle: r.snippet,
            meta: r.meta,
            icon: metaCfg.icon,
            iconTone: metaCfg.tone,
            onSelect: () => openSearchResult(r),
          })),
        });
      }
    } else if (results.length > 0) {
      const metaCfg = ENTITY_META[entity];
      list.push({
        id: `group-${entity}`,
        label: metaCfg.label,
        rows: results.map((r) => ({
          key: `${r.entityType}:${r.id}`,
          kind: 'result',
          title: r.title,
          subtitle: r.snippet,
          meta: r.meta,
          icon: metaCfg.icon,
          iconTone: metaCfg.tone,
          onSelect: () => openSearchResult(r),
        })),
      });
    }

    return list;
  }, [entity, isIdleMode, quickCommands, recentItems, results, trimmedQuery]);

  const flatRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, entity, open]);

  useEffect(() => {
    if (flatRows.length === 0) return;
    if (activeIndex >= flatRows.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, flatRows.length]);

  useEffect(() => {
    const activeEl = rowRefs.current[activeIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      if (flatRows.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatRows.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (flatRows.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatRows.length) % flatRows.length);
      return;
    }
    if (e.key === 'Enter') {
      const target = flatRows[activeIndex];
      if (!target) return;
      e.preventDefault();
      target.onSelect();
    }
  };

  if (!open) return null;

  let runningIdx = 0;

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      variant="command"
      backdropTone="subtle"
      ariaLabel="全局搜索与快捷命令"
      maxWidthClass="max-w-[640px]"
      className="haflow-dialog--command"
    >
      <div
        onKeyDown={handleKeyDown}
        className="w-full bg-white rounded-2xl border border-[#DCE5F2] shadow-[0_24px_64px_-12px_rgba(13,48,111,0.22),0_4px_16px_-4px_rgba(13,48,111,0.08)] overflow-hidden flex flex-col max-h-[72dvh]"
      >
        {/* Borderless top command input */}
        <div className="h-14 px-4 flex items-center gap-3 border-b border-[#E8EFF8] shrink-0">
          {loading ? (
            <Loader2 className="w-4.5 h-4.5 text-[#21569E] animate-spin shrink-0" />
          ) : (
            <Search className="w-4.5 h-4.5 text-[#697D9B] shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务、项目、会议纪要、风险，或输入快捷指令..."
            aria-label="全局搜索与快捷命令"
            className="flex-1 min-w-0 bg-transparent text-[15px] text-[#0F2544] placeholder:text-[#8EA3C0] outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="清空搜索词"
              className="p-1 text-[#697D9B] hover:text-[#0F2544] hover:bg-[#F4F7FB] rounded-md transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium text-[#697D9B] bg-[#F4F7FB] hover:bg-[#E8EFF8] border border-[#DCE5F2] rounded cursor-pointer"
          >
            ESC
          </button>
        </div>

        {/* Lightweight scope filter bar */}
        <div className="px-3 py-1.5 border-b border-[#EEF3FA] flex items-center gap-1 overflow-x-auto shrink-0 bg-[#FAFBFD]">
          {SCOPE_TABS.map((tab) => {
            const active = entity === tab.id;
            const count = trimmedQuery && countsByEntity ? countsByEntity[tab.id] : undefined;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setEntity(tab.id);
                  inputRef.current?.focus();
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#EEF4FB] text-[#21569E] font-semibold'
                    : 'text-[#697D9B] hover:text-[#0F2544] hover:bg-[#F1F5FA] font-medium'
                }`}
              >
                <span>{tab.label}</span>
                {typeof count === 'number' && count > 0 && (
                  <span className={`tabular-nums text-[11px] ${active ? 'text-[#21569E]' : 'text-[#8EA3C0]'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Scrollable results & commands body */}
        <div role="listbox" aria-label="搜索结果与快捷指令" className="flex-1 overflow-y-auto px-2 py-2">
          {errorMsg && (
            <div className="mx-2 mb-2 px-3 py-2 text-[12.5px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
              {errorMsg}
            </div>
          )}

          {flatRows.length === 0 ? (
            <div className="py-12 px-4 text-center">
              <div className="text-[14px] font-medium text-[#0F2544]">
                {loading ? '正在检索...' : '未找到匹配的任务、项目或指令'}
              </div>
              {!loading && (
                <div className="text-[12.5px] text-[#697D9B] mt-1">
                  试试更换关键词，或切换到「全部」范围检索
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {sections.map((section) => (
                <div key={section.id}>
                  <div className="px-2.5 pb-1 text-[11.5px] font-semibold text-[#697D9B] tracking-wide">
                    {section.label}
                  </div>
                  <div className="space-y-0.5">
                    {section.rows.map((row) => {
                      const itemIndex = runningIdx++;
                      const isActive = itemIndex === activeIndex;
                      const Icon = row.icon;
                      return (
                        <button
                          key={row.key}
                          ref={(el) => {
                            rowRefs.current[itemIndex] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseMove={() => {
                            if (activeIndex !== itemIndex) setActiveIndex(itemIndex);
                          }}
                          onClick={row.onSelect}
                          className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                            isActive ? 'bg-[#EEF4FB]' : 'hover:bg-[#F4F7FB]'
                          }`}
                        >
                          <span
                            className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${row.iconTone}`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-[13.5px] truncate ${
                                  isActive ? 'font-semibold text-[#0D306F]' : 'font-medium text-[#0F2544]'
                                }`}
                              >
                                {row.title}
                              </span>
                              {row.meta && (
                                <span className="text-[11.5px] text-[#697D9B] whitespace-nowrap shrink-0">
                                  {row.meta}
                                </span>
                              )}
                            </div>
                            {row.subtitle && (
                              <div className="text-[12px] text-[#697D9B] truncate mt-0.5">{row.subtitle}</div>
                            )}
                          </div>
                          {isActive && (
                            <CornerDownLeft className="w-3.5 h-3.5 text-[#21569E] shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Compact keyboard hint footer */}
        <div className="px-4 py-2 border-t border-[#E8EFF8] bg-[#F8FAFD] flex items-center justify-between gap-3 text-[11.5px] text-[#697D9B] shrink-0">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1 py-0.5 bg-white border border-[#DCE5F2] rounded text-[10.5px] font-mono text-[#465B78]">
                ↑↓
              </kbd>
              <span>切换</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1 py-0.5 bg-white border border-[#DCE5F2] rounded text-[10.5px] font-mono text-[#465B78]">
                ↵
              </kbd>
              <span>打开</span>
            </span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <kbd className="px-1 py-0.5 bg-white border border-[#DCE5F2] rounded text-[10.5px] font-mono text-[#465B78]">
                ESC
              </kbd>
              <span>关闭</span>
            </span>
          </div>
          <span className="truncate">
            {trimmedQuery ? `共 ${flatRows.length} 条匹配` : '支持任务、项目、纪要全局搜索与快捷指令'}
          </span>
        </div>
      </div>
    </NativeDialog>
  );
}
