import { BookOpen, Plus, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import {
  KnowledgeBucket,
  KnowledgeBusinessProfile,
  KnowledgeDocTemplate,
  KnowledgeDocument,
  KnowledgeOverview,
  KnowledgeProfileKind,
  KnowledgeReviewRule,
  KnowledgeRuleScenario,
  KnowledgeRuleSeverity,
  KnowledgeSearchHit,
  KnowledgeTemplateDocType,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, NoticeBar, SectionHeader, selectCls, TabStrip } from '../shared/ui';

type HubTab = 'documents' | 'profiles' | 'rules' | 'templates';
const BUCKETS: KnowledgeBucket[] = ['制度与红线', '公司家底与业绩', '优秀范本与片段', '项目过程文件'];
const PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];
const RULE_SCENARIOS: KnowledgeRuleScenario[] = ['采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书'];
const RULE_SEVERITIES: KnowledgeRuleSeverity[] = ['红线必拦', '高风险提示', '建议优化'];
const TEMPLATE_TYPES: KnowledgeTemplateDocType[] = ['投标文件', '招标文件', '标准合同', '项目周报', '专项汇报'];

export function KnowledgeHubView() {
  const initOv = peekApiCache<KnowledgeOverview>('/knowledge/overview');
  const initDocs = peekApiCache<{ documents: KnowledgeDocument[] }>('/knowledge/documents?includeObsolete=true');
  const initProfs = peekApiCache<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=true');
  const initRules = peekApiCache<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=true');
  const initTpls = peekApiCache<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=true');
  const hasWarmInit = Boolean(initOv && initDocs);

  const [tab, setTab] = useState<HubTab>('documents');
  const [loading, setLoading] = useState(!hasWarmInit);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [overview, setOverview] = useState<KnowledgeOverview | null>(() => initOv);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>(() => initDocs?.documents || []);
  const [profiles, setProfiles] = useState<KnowledgeBusinessProfile[]>(() => initProfs?.profiles || []);
  const [rules, setRules] = useState<KnowledgeReviewRule[]>(() => initRules?.rules || []);
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>(() => initTpls?.templates || []);
  const [bucketFilter, setBucketFilter] = useState<KnowledgeBucket | '全部'>('全部');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<KnowledgeSearchHit[] | null>(null);
  const [modal, setModal] = useState<HubTab | null>(null);

  const [docForm, setDocForm] = useState({ bucket: '制度与红线' as KnowledgeBucket, title: '', version: 'v1.0', content: '' });
  const [profForm, setProfForm] = useState({ kind: '客户' as KnowledgeProfileKind, canonicalName: '', aliases: '', summary: '' });
  const [ruleForm, setRuleForm] = useState({
    name: '',
    scenario: '采购合同' as KnowledgeRuleScenario,
    severity: '红线必拦' as KnowledgeRuleSeverity,
    naturalLanguageRule: '',
  });
  const [tplForm, setTplForm] = useState({
    name: '',
    docType: '标准合同' as KnowledgeTemplateDocType,
    description: '',
    bodyMarkdown: '# {{项目名称}}\n\n甲方：{{客户名称}}\n',
  });

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(peekApiCache('/knowledge/overview') && peekApiCache('/knowledge/documents?includeObsolete=true'));
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const [ov, d, p, r, t] = await Promise.all([
        apiRequest<KnowledgeOverview>('/knowledge/overview'),
        apiRequest<{ documents: KnowledgeDocument[] }>('/knowledge/documents?includeObsolete=true'),
        apiRequest<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=true'),
        apiRequest<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=true'),
        apiRequest<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=true'),
      ]);
      setOverview(ov);
      setDocuments(d.documents || []);
      setProfiles(p.profiles || []);
      setRules(r.rules || []);
      setTemplates(t.templates || []);
    } catch (err) {
      if (!opts?.silent) setNotice({ type: 'error', text: err instanceof ApiRequestError ? err.message : '加载知识库失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll({ silent: hasWarmInit });
  }, [loadAll]);
  useRefreshOnModuleReactivated(() => { void loadAll({ silent: true }); });

  const runSearch = async () => {
    if (!query.trim()) return setHits(null);
    setBusy('search');
    try {
      const qs = new URLSearchParams({ q: query.trim() });
      const res = await apiRequest<{ hits: KnowledgeSearchHit[] }>(`/knowledge/search?${qs.toString()}`);
      setHits(res.hits || []);
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '检索失败' });
    } finally {
      setBusy(null);
    }
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('create');
    try {
      if (modal === 'documents') {
        await apiRequest('/knowledge/documents', {
          method: 'POST',
          body: { bucket: docForm.bucket, title: docForm.title.trim(), version: docForm.version.trim(), content: docForm.content.trim() },
        });
      } else if (modal === 'profiles') {
        await apiRequest('/knowledge/profiles', {
          method: 'POST',
          body: {
            kind: profForm.kind,
            canonicalName: profForm.canonicalName.trim(),
            aliases: profForm.aliases.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean),
            summary: profForm.summary.trim(),
          },
        });
      } else if (modal === 'rules') {
        await apiRequest('/knowledge/rules', {
          method: 'POST',
          body: {
            name: ruleForm.name.trim(),
            scenario: ruleForm.scenario,
            severity: ruleForm.severity,
            naturalLanguageRule: ruleForm.naturalLanguageRule.trim(),
            status: '已启用',
          },
        });
      } else if (modal === 'templates') {
        await apiRequest('/knowledge/templates', {
          method: 'POST',
          body: {
            name: tplForm.name.trim(),
            docType: tplForm.docType,
            description: tplForm.description.trim(),
            bodyMarkdown: tplForm.bodyMarkdown,
            slots: [],
          },
        });
      }
      setModal(null);
      setNotice({ type: 'success', text: '保存成功' });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setBusy(null);
    }
  };

  const toggleDocObsolete = async (doc: KnowledgeDocument) => {
    await apiRequest(`/knowledge/documents/${encodeURIComponent(doc.id)}`, {
      method: 'PATCH',
      body: { status: doc.status === '现行有效' ? '已废止' : '现行有效' },
    });
    await loadAll();
  };

  const toggleRule = async (rule: KnowledgeReviewRule) => {
    await apiRequest(`/knowledge/rules/${encodeURIComponent(rule.id)}`, {
      method: 'PATCH',
      body: { status: rule.status === '已启用' ? '已停用' : '已启用' },
    });
    await loadAll();
  };

  const visibleDocs = documents.filter((d) => bucketFilter === '全部' || d.bucket === bucketFilter);

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <SectionHeader
          title="企业知识库与规则/模板中心"
          subtitle="以「5类业务档案卡 + 4类现行知识 + 自然语言审查红线 + 零幻觉填槽模板」让智能中枢读懂企业真实家底与风控底线"
          icon={<BookOpen className="w-5 h-5 text-blue-700 shrink-0" />}
          actions={
            <button type="button" disabled={loading} onClick={() => void loadAll()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新台账
            </button>
          }
        />
        <KpiStrip
          items={[
            { label: '现行有效文档', value: overview?.activeDocumentCount ?? documents.length, sub: `废止 ${overview?.obsoleteDocumentCount ?? 0}` },
            { label: '业务档案卡', value: overview?.profileCount ?? profiles.length, sub: `别名 ${overview?.aliasCount ?? 0}` },
            { label: '审查红线规则', value: overview?.activeRuleCount ?? rules.length },
            { label: '标准文书模板', value: overview?.activeTemplateCount ?? templates.length },
          ]}
        />
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
              placeholder="检索企业简称、制度条款、历史业绩或合同红线..."
              className={`${inputCls} pl-9`}
            />
          </div>
          <button type="button" disabled={busy === 'search'} onClick={() => void runSearch()} className={btnPrimary}>检索</button>
        </div>
        {hits && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-[13px]">
            <div className="flex justify-between font-medium text-slate-800">
              <span>命中 {hits.length} 条结果</span>
              <button type="button" onClick={() => setHits(null)} className="text-xs text-slate-500 cursor-pointer">收起</button>
            </div>
            {hits.slice(0, 6).map((h, i) => (
              <div key={i} className="text-xs text-slate-600">
                <strong>{h.title}</strong>：{h.snippet}
              </div>
            ))}
          </div>
        )}
      </Card>

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      <Card className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <TabStrip
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'documents', label: '分类知识文档库', count: overview?.activeDocumentCount ?? documents.length },
              { id: 'profiles', label: '业务档案与别名表', count: overview?.profileCount ?? profiles.length },
              { id: 'rules', label: '自然语言审查规则', count: overview?.activeRuleCount ?? rules.length },
              { id: 'templates', label: '标准模板与填槽预览', count: overview?.activeTemplateCount ?? templates.length },
            ]}
          />
          <button type="button" onClick={() => setModal(tab)} className={btnPrimary}>
            <Plus className="w-4 h-4" />
            新增
          </button>
        </div>

        <div className="p-4 space-y-3">
          {tab === 'documents' && (
            <>
              <div className="flex flex-wrap gap-1.5 text-[13px]">
                {(['全部', ...BUCKETS] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setBucketFilter(b)}
                    className={`px-3 py-1 rounded-lg border transition-colors cursor-pointer ${
                      bucketFilter === b
                        ? 'bg-[#21569E] text-white border-[#21569E] font-semibold'
                        : 'bg-white text-[#465B78] border-[#DCE5F2] hover:bg-[#EEF4FB] hover:text-[#0F2544]'
                    }`}
                  >
                    {b === '全部' ? '全部分类' : b}
                  </button>
                ))}
              </div>
              {visibleDocs.length === 0 ? (
                <EmptyBox title="当前分类暂无文档" />
              ) : (
                <div className="divide-y divide-slate-200 text-[13px]">
                  {visibleDocs.map((doc) => (
                    <div key={doc.id} className="py-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900">
                          {doc.title} <span className="text-xs font-normal text-slate-500">· {doc.bucket} · {doc.version} · {doc.status}</span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">{doc.rawContent}</div>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiRequest('/knowledge/rules/distill-from-document', { method: 'POST', body: { documentId: doc.id } });
                              setNotice({ type: 'success', text: '已从制度提炼审查规则' });
                              await loadAll();
                            } catch (e) {
                              setNotice({ type: 'error', text: e instanceof Error ? e.message : '提炼失败' });
                            }
                          }}
                          className={btnSecondary}
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          提炼规则
                        </button>
                        <button type="button" onClick={() => void toggleDocObsolete(doc)} className={btnSecondary}>
                          {doc.status === '现行有效' ? '标为废止' : '恢复有效'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'profiles' && (
            <div className="divide-y divide-slate-200 text-[13px]">
              {profiles.map((p) => (
                <div key={p.id} className="py-2.5">
                  <div className="font-semibold text-slate-900">{p.name} <span className="text-xs font-normal text-slate-500">· {p.kind}</span></div>
                  <div className="text-xs text-slate-500">别名：{p.aliases.join('、') || '无'} · {p.summary}</div>
                </div>
              ))}
            </div>
          )}

          {tab === 'rules' && (
            <div className="divide-y divide-slate-200 text-[13px]">
              {rules.map((r) => (
                <div key={r.id} className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900">{r.title} <span className="text-xs font-normal text-slate-500">· {r.scenario} · {r.severity}</span></div>
                    <div className="text-xs text-slate-600 mt-0.5">{r.checkCriteria}</div>
                  </div>
                  <button type="button" onClick={() => void toggleRule(r)} className={btnSecondary}>{r.status}</button>
                </div>
              ))}
            </div>
          )}

          {tab === 'templates' && (
            <div className="divide-y divide-slate-200 text-[13px]">
              {templates.map((t) => (
                <div key={t.id} className="py-2.5">
                  <div className="font-semibold text-slate-900">{t.name} <span className="text-xs font-normal text-slate-500">· {t.docType} · {t.status}</span></div>
                  <div className="text-xs text-slate-500">{t.description}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      <NativeDialog open={Boolean(modal)} onClose={() => setModal(null)} ariaLabel="新增知识条目" className="max-w-lg">
        <form onSubmit={(e) => void submitCreate(e)} className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">新增知识条目</h3>
            <button type="button" onClick={() => setModal(null)} className="p-1 text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            {modal === 'documents' && (
              <>
                <Field label="所属文档分类 *">
                  <select value={docForm.bucket} onChange={(e) => setDocForm({ ...docForm, bucket: e.target.value as KnowledgeBucket })} className={`${selectCls} w-full`}>
                    {BUCKETS.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                </Field>
                <Field label="文档标题 *"><input required value={docForm.title} onChange={(e) => setDocForm({ ...docForm, title: e.target.value })} className={inputCls} /></Field>
                <Field label="正文内容 *"><textarea required rows={5} value={docForm.content} onChange={(e) => setDocForm({ ...docForm, content: e.target.value })} className={inputCls} /></Field>
              </>
            )}
            {modal === 'profiles' && (
              <>
                <Field label="档案类型">
                  <select value={profForm.kind} onChange={(e) => setProfForm({ ...profForm, kind: e.target.value as KnowledgeProfileKind })} className={`${selectCls} w-full`}>
                    {PROFILE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                </Field>
                <Field label="标准全称 *"><input required value={profForm.canonicalName} onChange={(e) => setProfForm({ ...profForm, canonicalName: e.target.value })} className={inputCls} /></Field>
                <Field label="简称别名（逗号分隔）"><input value={profForm.aliases} onChange={(e) => setProfForm({ ...profForm, aliases: e.target.value })} className={inputCls} /></Field>
                <Field label="核心说明"><textarea rows={3} value={profForm.summary} onChange={(e) => setProfForm({ ...profForm, summary: e.target.value })} className={inputCls} /></Field>
              </>
            )}
            {modal === 'rules' && (
              <>
                <Field label="规则名称 *"><input required value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} className={inputCls} /></Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="适用场景">
                    <select value={ruleForm.scenario} onChange={(e) => setRuleForm({ ...ruleForm, scenario: e.target.value as KnowledgeRuleScenario })} className={`${selectCls} w-full`}>
                      {RULE_SCENARIOS.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </Field>
                  <Field label="风险级别">
                    <select value={ruleForm.severity} onChange={(e) => setRuleForm({ ...ruleForm, severity: e.target.value as KnowledgeRuleSeverity })} className={`${selectCls} w-full`}>
                      {RULE_SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </Field>
                </div>
                <Field label="自然语言审查规则 *"><textarea required rows={4} value={ruleForm.naturalLanguageRule} onChange={(e) => setRuleForm({ ...ruleForm, naturalLanguageRule: e.target.value })} className={inputCls} /></Field>
              </>
            )}
            {modal === 'templates' && (
              <>
                <Field label="模板名称 *"><input required value={tplForm.name} onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })} className={inputCls} /></Field>
                <Field label="文书类型">
                  <select value={tplForm.docType} onChange={(e) => setTplForm({ ...tplForm, docType: e.target.value as KnowledgeTemplateDocType })} className={`${selectCls} w-full`}>
                    {TEMPLATE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </Field>
                <Field label="模板正文 *"><textarea required rows={5} value={tplForm.bodyMarkdown} onChange={(e) => setTplForm({ ...tplForm, bodyMarkdown: e.target.value })} className={`${inputCls} font-mono`} /></Field>
              </>
            )}
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={() => setModal(null)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busy !== null} className={btnPrimary}>保存</button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}
