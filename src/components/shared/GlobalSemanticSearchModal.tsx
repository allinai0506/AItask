import {
  Activity,
  Briefcase,
  CheckSquare,
  Compass,
  Database,
  FileCheck2,
  Inbox,
  Loader2,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiRequest, isSessionUnauthorizedError } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { GlobalSearchResponse, GlobalSearchResultItem } from '../../types/domain';

type SearchMode = 'semantic' | 'keyword';
type EntityFilter = 'all' | 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk';

const SUGGESTED_QUERIES = [
  'ERP 导出超时与网关限流相关的任务和会议',
  '临近逾期或阻塞的高优工作事项与风控告警',
  '华东大客户对账清单及验收交付证据',
  '等待人工确认的 AI 发现线索与多租户合规任务',
];

const ENTITY_TABS: { id: EntityFilter; label: string }[] = [
  { id: 'all', label: '全部结果' },
  { id: 'workitem', label: '工作事项' },
  { id: 'signal', label: '收件箱信号' },
  { id: 'evidence', label: '交付证据' },
  { id: 'discovery', label: 'AI 发现' },
  { id: 'project', label: '项目' },
  { id: 'risk', label: '风险告警' },
];

export function GlobalSemanticSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { navigate } = useAppStore();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('semantic');
  const [entityFilter, setEntityFilter] = useState<EntityFilter>('all');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [response, setResponse] = useState<GlobalSearchResponse | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setErrorMsg(null);
      const qs = new URLSearchParams({
        q: query.trim(),
        mode,
        entity: entityFilter,
        limit: query.trim() ? '30' : '12',
      });
      void apiRequest<GlobalSearchResponse>(`/search?${qs.toString()}`)
        .then((res) => {
          if (!cancelled) setResponse(res);
        })
        .catch((err) => {
          if (!cancelled && !isSessionUnauthorizedError(err)) {
            setErrorMsg(err instanceof Error ? err.message : '服务端检索失败');
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, mode, entityFilter]);

  if (!open) return null;

  const results: GlobalSearchResultItem[] = response?.results || [];
  const counts = response?.countsByEntity || {
    all: 0,
    workitem: 0,
    signal: 0,
    evidence: 0,
    discovery: 0,
    project: 0,
    risk: 0,
  };

  const renderEntityIcon = (type: Exclude<EntityFilter, 'all'>) => {
    switch (type) {
      case 'workitem':
        return <CheckSquare className="w-4 h-4 text-blue-700 shrink-0" />;
      case 'signal':
        return <Inbox className="w-4 h-4 text-indigo-600 shrink-0" />;
      case 'evidence':
        return <FileCheck2 className="w-4 h-4 text-emerald-700 shrink-0" />;
      case 'discovery':
        return <Compass className="w-4 h-4 text-violet-700 shrink-0" />;
      case 'project':
        return <Briefcase className="w-4 h-4 text-slate-700 shrink-0" />;
      case 'risk':
        return <Activity className="w-4 h-4 text-red-600 shrink-0" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/45 flex items-start justify-center pt-[8vh] px-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Bar */}
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center gap-3">
          {loading ? (
            <Loader2 className="w-5 h-5 text-blue-700 shrink-0 animate-spin" />
          ) : mode === 'semantic' ? (
            <Sparkles className="w-5 h-5 text-blue-700 shrink-0" />
          ) : (
            <Search className="w-5 h-5 text-slate-500 shrink-0" />
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === 'semantic'
                ? '用自然语言检索历史任务、会议纪要、交付证据与风险，例如：ERP 导出超时相关的会议和证据...'
                : '输入编号、标题或精确关键词检索...'
            }
            className="flex-1 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none bg-transparent"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-xs text-slate-500 hover:text-slate-800 px-1.5 py-0.5"
            >
              清空
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭检索窗口"
            className="p-1 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher & Entity Tabs */}
        <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {ENTITY_TABS.map((t) => {
              const count = counts[t.id] ?? 0;
              const active = entityFilter === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setEntityFilter(t.id)}
                  className={`px-2.5 py-1 text-[13px] rounded-md transition-colors tabular-nums ${
                    active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {t.label} ({count})
                </button>
              );
            })}
          </div>

          <div className="inline-flex border border-slate-200 bg-white rounded-md overflow-hidden text-[13px]">
            <button
              type="button"
              onClick={() => setMode('semantic')}
              className={`px-2.5 py-1 font-medium transition-colors ${
                mode === 'semantic' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              AI 语义混合
            </button>
            <button
              type="button"
              onClick={() => setMode('keyword')}
              className={`px-2.5 py-1 font-medium border-l border-slate-200 transition-colors ${
                mode === 'keyword' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              精准关键词
            </button>
          </div>
        </div>

        {/* Suggested Prompts when query is empty */}
        {!query.trim() && (
          <div className="px-4 py-3 border-b border-slate-100 bg-white space-y-2">
            <div className="text-[13px] font-medium text-slate-500">试试自然语言语义检索示例：</div>
            <div className="flex flex-wrap gap-2">
              {SUGGESTED_QUERIES.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    setMode('semantic');
                    setQuery(prompt);
                  }}
                  className="text-[13px] text-slate-700 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 hover:border-blue-200 rounded-md px-2.5 py-1 transition-colors text-left"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Results List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {errorMsg ? (
            <div className="px-6 py-10 text-center text-[13px] text-red-700">{errorMsg}</div>
          ) : results.length === 0 && !loading ? (
            <div className="px-6 py-12 text-center space-y-2">
              <div className="text-sm font-medium text-slate-700">当前权限范围内未检索到匹配记录</div>
              <p className="text-[13px] text-slate-500">
                {mode === 'keyword'
                  ? '可切换为「AI 语义混合」模式，自动按业务语义与同义概念扩展召回。'
                  : '请尝试更换关键词，或点击上方推荐的语义检索示例。'}
              </p>
            </div>
          ) : (
            results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  navigate(item.targetModule, item.navOpts);
                  onClose();
                }}
                className="w-full text-left px-4 py-3.5 hover:bg-blue-50/40 transition-colors flex items-start justify-between gap-4"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5">{renderEntityIcon(item.entityType)}</div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-slate-900">{item.title}</span>
                      <span className="text-[12px] text-slate-500 border border-slate-200 bg-slate-50 px-1.5 py-0.5 rounded">
                        {item.entityLabel}
                      </span>
                    </div>
                    <p className="text-[13px] text-slate-600 line-clamp-2 leading-relaxed">{item.snippet}</p>
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-500 tabular-nums">
                      <span>{item.meta}</span>
                      {item.matchedConcepts.length > 0 && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-blue-700 font-medium">
                            语义命中：{item.matchedConcepts.join(' / ')}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="shrink-0 text-right space-y-1">
                  <div className="text-[13px] font-semibold tabular-nums text-blue-700">
                    {item.score}% {mode === 'semantic' ? '语义匹配' : '相关'}
                  </div>
                  <div className="w-20 h-1.5 bg-slate-100 rounded-full overflow-hidden ml-auto">
                    <div
                      className="h-full bg-blue-600 rounded-full"
                      style={{ width: `${Math.min(100, item.score)}%` }}
                    />
                  </div>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Footer Architecture Provenance */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-500 tabular-nums">
          <div className="flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-slate-500" />
            <span>
              服务端 SQLite 实时索引：共 {response?.totalIndexedCount ?? 0} 条授权实体（任务 / 信号 / 证据正文 / 发现 / 项目 / 风险）
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>RBAC 隔离域：{response?.dataScope || '按服务端角色实时校验'}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
