import { Loader2, Search, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiRequest, isSessionUnauthorizedError } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { GlobalSearchResponse } from '../../types/domain';
import { NativeDialog } from './NativeDialog';
import { EmptyBox, TabStrip } from './ui';

type EntityFilter = 'all' | 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk';
const TABS: Array<{ id: EntityFilter; label: string }> = [
  { id: 'all', label: '全部' }, { id: 'workitem', label: '任务' }, { id: 'signal', label: '信号' },
  { id: 'evidence', label: '证据' }, { id: 'discovery', label: '发现' }, { id: 'project', label: '项目' }, { id: 'risk', label: '风险' },
];

export function GlobalSemanticSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useAppStore((s) => s.navigate);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'semantic' | 'keyword'>('semantic');
  const [entity, setEntity] = useState<EntityFilter>('all');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [response, setResponse] = useState<GlobalSearchResponse | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let dead = false;
    const t = setTimeout(() => {
      setLoading(true); setErrorMsg(null);
      const qs = new URLSearchParams({ q: query.trim(), mode, entity, limit: query.trim() ? '30' : '12' });
      void apiRequest<GlobalSearchResponse>(`/search?${qs.toString()}`)
        .then((res) => { if (!dead) setResponse(res); })
        .catch((err) => { if (!dead && !isSessionUnauthorizedError(err)) setErrorMsg(err instanceof Error ? err.message : '检索失败'); })
        .finally(() => { if (!dead) setLoading(false); });
    }, 140);
    return () => { dead = true; clearTimeout(t); };
  }, [open, query, mode, entity]);

  if (!open) return null;
  const results = response?.results || [];

  return (
    <NativeDialog open={open} onClose={onClose} variant="top" title="全局语义与关键词检索" maxWidthClass="max-w-3xl">
      <div className="space-y-3">
        <div className="flex items-center gap-2 border border-slate-300 rounded-md px-3 py-2">
          {loading ? <Loader2 className="w-4 h-4 text-blue-700 animate-spin" /> : mode === 'semantic' ? <Sparkles className="w-4 h-4 text-blue-700" /> : <Search className="w-4 h-4 text-slate-500" />}
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索任务、会议纪要、交付证据、风险与项目..." className="flex-1 text-sm outline-none" />
          <button type="button" onClick={() => setMode((m) => (m === 'semantic' ? 'keyword' : 'semantic'))} className="text-xs px-2 py-1 rounded bg-slate-100 text-slate-700 cursor-pointer">
            {mode === 'semantic' ? '语义模式' : '关键词模式'}
          </button>
        </div>

        <TabStrip tabs={TABS} active={entity} onChange={setEntity} />
        {errorMsg && <div className="text-xs text-rose-700">{errorMsg}</div>}

        <div className="divide-y divide-slate-100 max-h-[50dvh] overflow-y-auto">
          {results.length === 0 ? <EmptyBox title={loading ? '正在检索...' : '未找到匹配结果'} /> : results.map((r) => (
            <button
              key={`${r.entityType}-${r.id}`}
              type="button"
              onClick={() => {
                onClose();
                if (r.entityType === 'workitem') navigate('workitems', { workItemId: r.id });
                else if (r.entityType === 'signal') navigate('inbox', { signalId: r.id });
                else if (r.entityType === 'project') navigate('projects', { projectId: r.id });
                else if (r.entityType === 'discovery') navigate('discovery', { discoveryId: r.id });
                else if (r.entityType === 'risk') navigate('risks', { riskId: r.id });
                else navigate('workitems');
              }}
              className="w-full text-left py-2.5 px-2 hover:bg-slate-50 rounded cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>{r.entityLabel || r.entityType}{r.meta ? ` · ${r.meta}` : ''}</span>
                <span>匹配 {Math.round(r.score * 100)}%</span>
              </div>
              <div className="text-sm font-medium text-slate-900 mt-0.5">{r.title}</div>
              <div className="text-xs text-slate-500 line-clamp-1">{r.snippet}</div>
            </button>
          ))}
        </div>
      </div>
    </NativeDialog>
  );
}
