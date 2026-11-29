import {
  Activity,
  Briefcase,
  CheckSquare,
  Compass,
  Database,
  FileCheck2,
  Inbox,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { NavModule } from '../../types/domain';

type SearchMode = 'semantic' | 'keyword';
type EntityFilter = 'all' | 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk';

interface SemanticResultItem {
  id: string;
  entityType: Exclude<EntityFilter, 'all'>;
  entityLabel: string;
  title: string;
  snippet: string;
  meta: string;
  score: number;
  matchedConcepts: string[];
  targetModule: NavModule;
  navOpts: {
    workItemId?: string | null;
    projectId?: string | null;
    signalId?: string | null;
    discoveryId?: string | null;
    riskId?: string | null;
  };
}

const CONCEPT_CLUSTERS: { label: string; terms: string[] }[] = [
  { label: 'ERP 与网关性能', terms: ['erp', '用友', '金蝶', 'sap', '网关', '超时', '504', '限流', '并发', '压测', '导出', '接口'] },
  { label: '财务对账与回款', terms: ['财务', '对账', '尾差', '回款', '发票', '预算', '大客户', '华东', '结算', '账期'] },
  { label: '风险逾期与阻塞', terms: ['风险', '逾期', '阻塞', '延期', '告警', '催办', '升级', '卡点', '停滞', '预警'] },
  { label: '安全合规与权限', terms: ['安全', '等保', '权限', 'rbac', '多租户', '隔离', '审计', '合规', '密码', '认证'] },
  { label: '交付物与验收证据', terms: ['交付', '验收', '证据', '附件', '报告', '辅审', '标准', '文档', '签收', '录音'] },
  { label: '会议纪要与工作发现', terms: ['会议', '纪要', '转写', '腾讯会议', '录音', '发现', '线索', '邮件', '钉钉', '企微', '飞书'] },
  { label: 'AI 调度与自动化', terms: ['agent', 'skill', 'dag', '拆解', '自动', '编排', '工作流', '低代码', '调度'] },
];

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

function tokenizeQuery(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawParts = cleaned.split(/\s+/).filter(Boolean);
  const tokens = new Set<string>();
  for (const part of rawParts) {
    tokens.add(part);
    if (/[\u4e00-\u9fa5]/.test(part) && part.length > 2) {
      for (let i = 0; i < part.length - 1; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens);
}

function scoreText(
  query: string,
  title: string,
  body: string,
  mode: SearchMode
): { score: number; matchedConcepts: string[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, matchedConcepts: [] };
  const haystack = `${title} ${body}`.toLowerCase();
  const titleLower = title.toLowerCase();

  let score = 0;
  const matchedConcepts: string[] = [];

  // Direct phrase match
  if (titleLower.includes(q)) score += 62;
  else if (haystack.includes(q)) score += 46;

  // Token overlap
  const tokens = tokenizeQuery(q);
  let hitTokens = 0;
  for (const tk of tokens) {
    if (tk.length < 2) continue;
    if (titleLower.includes(tk)) {
      score += 14;
      hitTokens++;
    } else if (haystack.includes(tk)) {
      score += 8;
      hitTokens++;
    }
  }

  // Semantic concept cluster expansion (only in semantic mode)
  if (mode === 'semantic') {
    for (const cluster of CONCEPT_CLUSTERS) {
      const queryHitsCluster = cluster.terms.some((t) => q.includes(t));
      if (!queryHitsCluster) continue;
      const docHits = cluster.terms.filter((t) => haystack.includes(t));
      if (docHits.length > 0) {
        score += 24 + Math.min(20, docHits.length * 7);
        matchedConcepts.push(cluster.label);
      }
    }
  } else if (hitTokens === 0 && !haystack.includes(q)) {
    return { score: 0, matchedConcepts: [] };
  }

  if (score === 0) return { score: 0, matchedConcepts: [] };
  const normalized = Math.min(99, Math.max(52, Math.round(48 + Math.min(51, score * 0.62))));
  return { score: normalized, matchedConcepts: matchedConcepts.slice(0, 3) };
}

export function GlobalSemanticSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { workItems, signals, evidence, discoveries, projects, riskAlerts, navigate } = useAppStore();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('semantic');
  const [entityFilter, setEntityFilter] = useState<EntityFilter>('all');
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

  const totalIndexedCount =
    workItems.length + signals.length + evidence.length + discoveries.length + projects.length + riskAlerts.length;

  const allResults = useMemo<SemanticResultItem[]>(() => {
    const trimmed = query.trim();
    const list: SemanticResultItem[] = [];

    for (const wi of workItems) {
      const body = `${wi.id} ${wi.objective} ${wi.acceptanceCriteria} ${wi.status} ${wi.priority} ${wi.sourceSystem || ''}`;
      const scored = trimmed
        ? scoreText(trimmed, wi.title, body, mode)
        : {
            score: wi.status === '阻塞' ? 95 : wi.priority === 'P0' ? 91 : 84,
            matchedConcepts: wi.status === '阻塞' ? ['风险逾期与阻塞'] : ['近期活跃事项'],
          };
      if (trimmed && scored.score === 0) continue;
      list.push({
        id: `wi:${wi.id}`,
        entityType: 'workitem',
        entityLabel: '工作事项',
        title: `${wi.id} · ${wi.title}`,
        snippet: wi.objective || wi.acceptanceCriteria || '暂无目标描述',
        meta: `${wi.priority} · ${wi.status} · 截止 ${wi.dueDate || '未定'}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule: 'workitems',
        navOpts: { workItemId: wi.id },
      });
    }

    for (const sig of signals) {
      const body = `${sig.id} ${sig.rawContent} ${sig.sourceSystem} ${sig.aiRecognizedIntent || ''} ${sig.status}`;
      const scored = trimmed
        ? scoreText(trimmed, sig.title, body, mode)
        : { score: 82, matchedConcepts: [sig.sourceSystem] };
      if (trimmed && scored.score === 0) continue;
      list.push({
        id: `sig:${sig.id}`,
        entityType: 'signal',
        entityLabel: '收件箱信号',
        title: `${sig.id} · ${sig.title}`,
        snippet: sig.rawContent.slice(0, 140),
        meta: `${sig.sourceSystem} · ${sig.status} · ${sig.receivedAt}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule: 'inbox',
        navOpts: { signalId: sig.id },
      });
    }

    for (const ev of evidence) {
      const body = `${ev.id} ${ev.summary} ${ev.extractedText || ''} ${ev.type} ${ev.relatedWorkItemId || ''} ${ev.relatedProjectId || ''} ${ev.fileName || ''} ${ev.reviewReport?.summary || ''}`;
      const scored = trimmed
        ? scoreText(trimmed, ev.title, body, mode)
        : { score: 80, matchedConcepts: ['交付物与验收证据'] };
      if (trimmed && scored.score === 0) continue;
      const targetModule: NavModule = ev.relatedWorkItemId
        ? 'workitems'
        : ev.relatedProjectId
          ? 'projects'
          : ev.relatedDiscoveryId
            ? 'discovery'
            : 'workitems';
      list.push({
        id: `ev:${ev.id}`,
        entityType: 'evidence',
        entityLabel: '交付证据',
        title: ev.title,
        snippet: ev.reviewReport?.summary || ev.summary,
        meta: `${ev.type}${ev.relatedWorkItemId ? ` · 关联 ${ev.relatedWorkItemId}` : ev.relatedProjectId ? ` · 项目 ${ev.relatedProjectId}` : ''} · ${ev.createdAt}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule,
        navOpts: ev.relatedWorkItemId
          ? { workItemId: ev.relatedWorkItemId }
          : ev.relatedProjectId
            ? { projectId: ev.relatedProjectId }
            : ev.relatedDiscoveryId
              ? { discoveryId: ev.relatedDiscoveryId }
              : {},
      });
    }

    for (const disc of discoveries) {
      const body = `${disc.id} ${disc.problemSummary} ${disc.evidenceSummary} ${disc.aiReasoning} ${disc.category} ${disc.status}`;
      const scored = trimmed
        ? scoreText(trimmed, disc.title, body, mode)
        : { score: 83, matchedConcepts: ['会议纪要与工作发现'] };
      if (trimmed && scored.score === 0) continue;
      list.push({
        id: `disc:${disc.id}`,
        entityType: 'discovery',
        entityLabel: 'AI 发现',
        title: disc.title,
        snippet: disc.problemSummary || disc.aiReasoning,
        meta: `${disc.category} · 置信度 ${disc.confidence}% · ${disc.status}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule: 'discovery',
        navOpts: { discoveryId: disc.id },
      });
    }

    for (const prj of projects) {
      const body = `${prj.id} ${prj.code} ${prj.objective} ${prj.riskSummary} ${prj.status} ${prj.priority}`;
      const scored = trimmed
        ? scoreText(trimmed, prj.name, body, mode)
        : { score: 78, matchedConcepts: ['战略项目'] };
      if (trimmed && scored.score === 0) continue;
      list.push({
        id: `prj:${prj.id}`,
        entityType: 'project',
        entityLabel: '项目',
        title: `${prj.code || prj.id} · ${prj.name}`,
        snippet: prj.objective,
        meta: `${prj.priority} · ${prj.status} · 截止 ${prj.endDate}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule: 'projects',
        navOpts: { projectId: prj.id },
      });
    }

    for (const risk of riskAlerts) {
      const body = `${risk.id} ${risk.title} ${risk.reason} ${risk.aiSuggestion} ${risk.riskType} ${risk.severity} ${risk.status}`;
      const scored = trimmed
        ? scoreText(trimmed, risk.title, body, mode)
        : { score: risk.severity === '高' ? 92 : 79, matchedConcepts: ['风险逾期与阻塞'] };
      if (trimmed && scored.score === 0) continue;
      list.push({
        id: `risk:${risk.id}`,
        entityType: 'risk',
        entityLabel: '风险告警',
        title: risk.title,
        snippet: risk.reason,
        meta: `${risk.severity}风险 · ${risk.riskType} · ${risk.status}`,
        score: scored.score,
        matchedConcepts: scored.matchedConcepts,
        targetModule: 'risks',
        navOpts: { riskId: risk.id },
      });
    }

    return list.sort((a, b) => b.score - a.score).slice(0, trimmed ? 30 : 10);
  }, [query, mode, workItems, signals, evidence, discoveries, projects, riskAlerts]);

  const filteredResults = useMemo(
    () => (entityFilter === 'all' ? allResults : allResults.filter((r) => r.entityType === entityFilter)),
    [allResults, entityFilter]
  );

  if (!open) return null;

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
          {mode === 'semantic' ? (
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
              const count =
                t.id === 'all' ? allResults.length : allResults.filter((r) => r.entityType === t.id).length;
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
          {filteredResults.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-2">
              <div className="text-sm font-medium text-slate-700">未检索到匹配的记录</div>
              <p className="text-[13px] text-slate-500">
                {mode === 'keyword'
                  ? '可切换为「AI 语义混合」模式，自动按业务语义与同义概念扩展召回。'
                  : '请尝试更换关键词，或点击上方推荐的语义检索示例。'}
              </p>
            </div>
          ) : (
            filteredResults.map((item) => (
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
              索引范围：共 {totalIndexedCount} 条企业实体（任务 / 纪要信号 / 交付证据 / AI 发现 / 项目 / 风险）
            </span>
          </div>
          <span>向量检索原型 · 生产环境对接 pgvector / text-embedding-004</span>
        </div>
      </div>
    </div>
  );
}
