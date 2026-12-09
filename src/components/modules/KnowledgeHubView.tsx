import {
  AlertTriangle,
  BookOpen,
  Eye,
  FileSpreadsheet,
  FileUp,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import {
  ConfidentialityLevel,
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
  KnowledgeTemplateSlotPreview,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { NativeDialog } from '../shared/NativeDialog';
import {
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  KpiStrip,
  NoticeBar,
  SectionHeader,
  selectCls,
  TabStrip,
} from '../shared/ui';

type HubTab = 'documents' | 'profiles' | 'rules' | 'templates';

const BUCKETS: KnowledgeBucket[] = ['制度与红线', '公司家底与业绩', '优秀范本与片段', '项目过程文件'];
const PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];
const RULE_SCENARIOS: KnowledgeRuleScenario[] = ['采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书'];
const RULE_SEVERITIES: KnowledgeRuleSeverity[] = ['红线必拦', '高风险提示', '建议优化'];
const TEMPLATE_TYPES: KnowledgeTemplateDocType[] = ['投标文件', '招标文件', '标准合同', '项目周报', '专项汇报'];

const CONFIDENTIALITY_LABELS: Record<ConfidentialityLevel, string> = {
  public: '全员公开',
  confidential: '内部机密',
  top_secret: '核心绝密',
};

const SAMPLE_CSV = `名称,类型,简称别名,核心说明,历史踩坑提醒
精工重科集团有限公司,客户,精工重科|精工,年度核心装备制造大客户，订阅金额186万,签约前必查等保三级证书与180天审计日志证明
华东精密供应链有限公司,供应商,华东精密,核心工业网关硬件供应商,历史合同曾出现收货24小时自动视为验收合格霸王条款`;

const readFileAsBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = typeof reader.result === 'string' ? reader.result : '';
      resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);
    };
    reader.onerror = () => reject(new Error('文件读取失败，请重新选择'));
    reader.readAsDataURL(file);
  });

const readFileAsText = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('CSV 文件读取失败，请确认使用 UTF-8 编码'));
    reader.readAsText(file, 'utf-8');
  });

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

  // Create modal states
  const [modal, setModal] = useState<HubTab | null>(null);
  const [modalErr, setModalErr] = useState<string | null>(null);

  const [docForm, setDocForm] = useState({
    bucket: '制度与红线' as KnowledgeBucket,
    title: '',
    version: 'v1.0',
    confidentialityLevel: 'public' as ConfidentialityLevel,
    tags: '',
    rawContent: '',
  });
  const [docFile, setDocFile] = useState<{ name: string; base64: string } | null>(null);

  const [profForm, setProfForm] = useState({
    kind: '客户' as KnowledgeProfileKind,
    name: '',
    aliases: '',
    summary: '',
    pitfalls: '',
  });

  const [ruleForm, setRuleForm] = useState({
    title: '',
    scenario: '采购合同' as KnowledgeRuleScenario,
    severity: '红线必拦' as KnowledgeRuleSeverity,
    checkCriteria: '',
    suggestedClause: '',
    policyRef: '',
  });

  const [tplForm, setTplForm] = useState({
    name: '',
    docType: '标准合同' as KnowledgeTemplateDocType,
    version: 'v1.0',
    description: '',
    skeletonContent: '# {{项目名称}}\n\n甲方：{{客户名称}}\n\n## 一、公司资质与业绩\n{{公司家底与资质}}\n',
  });
  const [tplFile, setTplFile] = useState<{ name: string; base64: string } | null>(null);

  // CSV bulk import modal
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvErr, setCsvErr] = useState<string | null>(null);
  const [csvKind, setCsvKind] = useState<KnowledgeProfileKind>('客户');
  const [csvText, setCsvText] = useState('');

  // AI rule distillation modal
  const [distillOpen, setDistillOpen] = useState(false);
  const [distillErr, setDistillErr] = useState<string | null>(null);
  const [distillScenario, setDistillScenario] = useState<KnowledgeRuleScenario>('采购合同');
  const [distillTitle, setDistillTitle] = useState('');
  const [distillContent, setDistillContent] = useState('');
  const [distillFile, setDistillFile] = useState<{ name: string; base64: string } | null>(null);

  // Template slot preview modal
  const [previewTpl, setPreviewTpl] = useState<KnowledgeDocTemplate | null>(null);
  const [previewProjectTitle, setPreviewProjectTitle] = useState('华东某企业年度数字化采购项目');
  const [previewProfileId, setPreviewProfileId] = useState('');
  const [previewData, setPreviewData] = useState<{ renderedDocument: string; slots: KnowledgeTemplateSlotPreview[] } | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);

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
  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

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

  const openCreateModal = (target: HubTab) => {
    setModalErr(null);
    setModal(target);
  };

  const onPickDocFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const base64 = await readFileAsBase64(f);
      setDocFile({ name: f.name, base64 });
      setModalErr(null);
      if (!docForm.title.trim()) {
        setDocForm((prev) => ({ ...prev, title: f.name.replace(/\.[^.]+$/, '') }));
      }
    } catch (err) {
      setModalErr(err instanceof Error ? err.message : '文件读取失败');
    }
  };

  const onPickTplFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const base64 = await readFileAsBase64(f);
      setTplFile({ name: f.name, base64 });
      setModalErr(null);
      if (!tplForm.name.trim()) {
        setTplForm((prev) => ({ ...prev, name: f.name.replace(/\.[^.]+$/, '') }));
      }
    } catch (err) {
      setModalErr(err instanceof Error ? err.message : '模板文件读取失败');
    }
  };

  const onPickDistillFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const base64 = await readFileAsBase64(f);
      setDistillFile({ name: f.name, base64 });
      setDistillErr(null);
      if (!distillTitle.trim()) setDistillTitle(f.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      setDistillErr(err instanceof Error ? err.message : '文件读取失败');
    }
  };

  const onPickCsvFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await readFileAsText(f);
      setCsvText(text);
      setCsvErr(null);
    } catch (err) {
      setCsvErr(err instanceof Error ? err.message : 'CSV 读取失败');
    }
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    setModalErr(null);
    setBusy('create');
    try {
      if (modal === 'documents') {
        await apiRequest('/knowledge/documents', {
          method: 'POST',
          body: {
            bucket: docForm.bucket,
            title: docForm.title.trim(),
            version: docForm.version.trim() || 'v1.0',
            confidentialityLevel: docForm.confidentialityLevel,
            tags: docForm.tags
              .split(/[,，、\n]+/)
              .map((s) => s.trim())
              .filter(Boolean),
            rawContent: docFile ? undefined : docForm.rawContent.trim(),
            fileName: docFile?.name,
            fileBase64: docFile?.base64,
          },
        });
        setDocForm({
          bucket: docForm.bucket,
          title: '',
          version: 'v1.0',
          confidentialityLevel: 'public',
          tags: '',
          rawContent: '',
        });
        setDocFile(null);
      } else if (modal === 'profiles') {
        await apiRequest('/knowledge/profiles', {
          method: 'POST',
          body: {
            kind: profForm.kind,
            name: profForm.name.trim(),
            aliases: profForm.aliases
              .split(/[,，、\n]+/)
              .map((s) => s.trim())
              .filter(Boolean),
            summary: profForm.summary.trim(),
            pitfalls: profForm.pitfalls.trim(),
          },
        });
        setProfForm({ kind: profForm.kind, name: '', aliases: '', summary: '', pitfalls: '' });
      } else if (modal === 'rules') {
        await apiRequest('/knowledge/rules', {
          method: 'POST',
          body: {
            title: ruleForm.title.trim(),
            scenario: ruleForm.scenario,
            severity: ruleForm.severity,
            checkCriteria: ruleForm.checkCriteria.trim(),
            suggestedClause: ruleForm.suggestedClause.trim(),
            policyRef: ruleForm.policyRef.trim(),
            status: '已启用',
          },
        });
        setRuleForm({
          title: '',
          scenario: ruleForm.scenario,
          severity: '红线必拦',
          checkCriteria: '',
          suggestedClause: '',
          policyRef: '',
        });
      } else if (modal === 'templates') {
        await apiRequest('/knowledge/templates', {
          method: 'POST',
          body: {
            name: tplForm.name.trim(),
            docType: tplForm.docType,
            version: tplForm.version.trim() || 'v1.0',
            description: tplForm.description.trim(),
            skeletonContent: tplFile ? undefined : tplForm.skeletonContent,
            fileName: tplFile?.name,
            fileBase64: tplFile?.base64,
          },
        });
        setTplForm({
          name: '',
          docType: tplForm.docType,
          version: 'v1.0',
          description: '',
          skeletonContent: '# {{项目名称}}\n\n甲方：{{客户名称}}\n\n## 一、公司资质与业绩\n{{公司家底与资质}}\n',
        });
        setTplFile(null);
      }
      setModal(null);
      setModalErr(null);
      setNotice({ type: 'success', text: '保存成功，已入库生效' });
      await loadAll();
    } catch (err) {
      setModalErr(err instanceof Error ? err.message : '保存失败，请检查输入项');
    } finally {
      setBusy(null);
    }
  };

  const submitCsvImport = async (e: FormEvent) => {
    e.preventDefault();
    setCsvErr(null);
    setBusy('csv-import');
    try {
      const res = await apiRequest<{ imported: KnowledgeBusinessProfile[]; skippedRows: number }>('/knowledge/profiles/import-csv', {
        method: 'POST',
        body: { csvText: csvText.trim(), defaultKind: csvKind },
      });
      setCsvOpen(false);
      setCsvText('');
      setNotice({
        type: 'success',
        text: `CSV 批量导入完成：成功导入 ${res.imported.length} 条档案${res.skippedRows > 0 ? `（跳过空行 ${res.skippedRows} 条）` : ''}`,
      });
      await loadAll();
    } catch (err) {
      setCsvErr(err instanceof Error ? err.message : 'CSV 批量导入失败');
    } finally {
      setBusy(null);
    }
  };

  const submitDistillRules = async (e: FormEvent) => {
    e.preventDefault();
    setDistillErr(null);
    setBusy('distill-modal');
    try {
      const res = await apiRequest<{ createdRules: KnowledgeReviewRule[]; model: string }>('/knowledge/rules/distill-from-document', {
        method: 'POST',
        body: {
          scenario: distillScenario,
          sourceTitle: distillTitle.trim() || distillFile?.name || '历史批注合同样本',
          content: distillFile ? undefined : distillContent.trim(),
          fileName: distillFile?.name,
          fileBase64: distillFile?.base64,
        },
      });
      setDistillOpen(false);
      setDistillTitle('');
      setDistillContent('');
      setDistillFile(null);
      setTab('rules');
      setNotice({
        type: 'success',
        text: `AI 已反推生成 ${res.createdRules.length} 条「草稿待审」规则（请在规则列表中复核启用）`,
      });
      await loadAll();
    } catch (err) {
      setDistillErr(err instanceof Error ? err.message : 'AI 反推审查规则失败');
    } finally {
      setBusy(null);
    }
  };

  const distillFromExistingDoc = async (doc: KnowledgeDocument) => {
    setBusy(`distill-${doc.id}`);
    setNotice(null);
    try {
      const res = await apiRequest<{ createdRules: KnowledgeReviewRule[] }>('/knowledge/rules/distill-from-document', {
        method: 'POST',
        body: {
          scenario: '通用文书',
          sourceTitle: doc.title,
          content: doc.rawContent,
        },
      });
      setTab('rules');
      setNotice({
        type: 'success',
        text: `已从《${doc.title}》提炼 ${res.createdRules.length} 条审查规则草稿，请复核启用`,
      });
      await loadAll();
    } catch (e) {
      setNotice({ type: 'error', text: e instanceof Error ? e.message : '提炼规则失败' });
    } finally {
      setBusy(null);
    }
  };

  const openSlotPreview = async (tpl: KnowledgeDocTemplate, projectTitle = previewProjectTitle, targetProfileId = previewProfileId) => {
    setPreviewTpl(tpl);
    setPreviewErr(null);
    setBusy(`preview-${tpl.id}`);
    try {
      const res = await apiRequest<{ renderedDocument: string; slots: KnowledgeTemplateSlotPreview[] }>(
        `/knowledge/templates/${encodeURIComponent(tpl.id)}/preview-slots`,
        {
          method: 'POST',
          body: {
            projectTitle: projectTitle.trim() || undefined,
            targetProfileId: targetProfileId || undefined,
          },
        }
      );
      setPreviewData(res);
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : '加载填槽预览失败');
    } finally {
      setBusy(null);
    }
  };

  const toggleDocObsolete = async (doc: KnowledgeDocument) => {
    setBusy(`doc-${doc.id}`);
    try {
      await apiRequest(`/knowledge/documents/${encodeURIComponent(doc.id)}`, {
        method: 'PATCH',
        body: { status: doc.status === '现行有效' ? '已废止' : '现行有效' },
      });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '更新文档状态失败' });
    } finally {
      setBusy(null);
    }
  };

  const toggleRule = async (rule: KnowledgeReviewRule) => {
    setBusy(`rule-${rule.id}`);
    const nextStatus = rule.status === '已启用' ? '已停用' : '已启用';
    try {
      await apiRequest(`/knowledge/rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      setNotice({ type: 'success', text: `已将规则「${rule.title}」切换为「${nextStatus}」` });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err instanceof Error ? err.message : '更新规则状态失败' });
    } finally {
      setBusy(null);
    }
  };

  const visibleDocs = documents.filter((d) => bucketFilter === '全部' || d.bucket === bucketFilter);

  const modalTitle =
    modal === 'documents'
      ? '上传 / 新增企业知识文档'
      : modal === 'profiles'
        ? '新增企业业务档案卡'
        : modal === 'rules'
          ? '新增自然语言审查红线'
          : '新增标准文书模板';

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
            {
              label: '审查红线规则',
              value: overview?.activeRuleCount ?? rules.filter((r) => r.status === '已启用').length,
              sub: overview?.draftRuleCount ? `待审草稿 ${overview.draftRuleCount}` : undefined,
            },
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
          <button type="button" disabled={busy === 'search'} onClick={() => void runSearch()} className={btnPrimary}>
            {busy === 'search' ? <Loader2 className="w-4 h-4 animate-spin" /> : '检索'}
          </button>
        </div>
        {hits && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-[13px]">
            <div className="flex justify-between font-medium text-slate-800">
              <span>命中 {hits.length} 条结果</span>
              <button type="button" onClick={() => setHits(null)} className="text-xs text-slate-500 cursor-pointer">
                收起
              </button>
            </div>
            {hits.length === 0 ? (
              <div className="text-xs text-slate-500">未命中现行有效知识或业务档案</div>
            ) : (
              hits.slice(0, 6).map((h, i) => (
                <div key={i} className="text-xs text-slate-600">
                  <strong>{h.title}</strong>：{h.snippet}
                </div>
              ))
            )}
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
          <div className="flex flex-wrap items-center gap-2">
            {tab === 'profiles' && (
              <button
                type="button"
                onClick={() => {
                  setCsvErr(null);
                  setCsvOpen(true);
                }}
                className={btnSecondary}
              >
                <FileSpreadsheet className="w-4 h-4 text-[#21569E]" />
                CSV 批量导入
              </button>
            )}
            {tab === 'rules' && (
              <button
                type="button"
                onClick={() => {
                  setDistillErr(null);
                  setDistillOpen(true);
                }}
                className={btnSecondary}
              >
                <Sparkles className="w-4 h-4 text-[#21569E]" />
                AI 从合同反推规则
              </button>
            )}
            <button type="button" onClick={() => openCreateModal(tab)} className={btnPrimary}>
              {tab === 'documents' ? <FileUp className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
              {tab === 'documents' ? '上传 / 新增文档' : '新增'}
            </button>
          </div>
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
                  {visibleDocs.map((doc) => {
                    const isDistilling = busy === `distill-${doc.id}`;
                    const isToggling = busy === `doc-${doc.id}`;
                    return (
                      <div key={doc.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                            <span>{doc.title}</span>
                            <span className="text-xs font-normal text-slate-500">
                              · {doc.bucket} · {doc.version} ·{' '}
                              <span className={doc.status === '已废止' ? 'text-rose-600 font-medium' : 'text-emerald-700 font-medium'}>
                                {doc.status}
                              </span>
                            </span>
                            {doc.confidentialityLevel && doc.confidentialityLevel !== 'public' && (
                              <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                {CONFIDENTIALITY_LABELS[doc.confidentialityLevel]}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-1 line-clamp-2">{doc.rawContent}</div>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void distillFromExistingDoc(doc)}
                            className={btnSecondary}
                          >
                            {isDistilling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-[#21569E]" />}
                            {isDistilling ? '提炼中...' : '提炼规则'}
                          </button>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void toggleDocObsolete(doc)}
                            className={btnSecondary}
                          >
                            {isToggling ? '处理中...' : doc.status === '现行有效' ? '标为废止' : '恢复有效'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === 'profiles' && (
            profiles.length === 0 ? (
              <EmptyBox title="暂无企业业务档案卡" desc="可手动新增，或通过右上角「CSV 批量导入」一次导入客户、供应商与公司家底台账。" />
            ) : (
              <div className="divide-y divide-slate-200 text-[13px]">
                {profiles.map((p) => (
                  <div key={p.id} className="py-3 space-y-1">
                    <div className="font-semibold text-slate-900">
                      {p.name} <span className="text-xs font-normal text-slate-500">· {p.kind}</span>
                    </div>
                    <div className="text-xs text-slate-600">
                      别名：{p.aliases.join('、') || '无'}
                      {p.summary ? ` · ${p.summary}` : ''}
                    </div>
                    {p.pitfalls && (
                      <div className="inline-flex items-start gap-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 mt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                        <span>历史踩坑提醒：{p.pitfalls}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )
          )}

          {tab === 'rules' && (
            rules.length === 0 ? (
              <EmptyBox title="暂无自然语言审查规则" desc="可手动录入合同红线，或上传历史批注合同由 AI 自动反推生成。" />
            ) : (
              <div className="divide-y divide-slate-200 text-[13px]">
                {rules.map((r) => (
                  <div key={r.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span>{r.title}</span>
                        <span className="text-xs font-normal text-slate-500">· {r.scenario}</span>
                        <span
                          className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${
                            r.severity === '红线必拦'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : r.severity === '高风险提示'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-blue-50 text-blue-700 border-blue-200'
                          }`}
                        >
                          {r.severity}
                        </span>
                        {r.status === '草稿待审' && (
                          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200">
                            草稿待审
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600">{r.checkCriteria}</div>
                      {r.suggestedClause && (
                        <div className="text-xs text-emerald-800 bg-emerald-50/70 border border-emerald-200/80 rounded px-2.5 py-1">
                          参考改写：{r.suggestedClause}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy === `rule-${r.id}`}
                      onClick={() => void toggleRule(r)}
                      className={r.status === '草稿待审' ? btnPrimary : btnSecondary}
                    >
                      {r.status === '草稿待审' ? '审核启用' : r.status === '已启用' ? '已启用（点此停用）' : '已停用（点此启用）'}
                    </button>
                  </div>
                ))}
              </div>
            )
          )}

          {tab === 'templates' && (
            templates.length === 0 ? (
              <EmptyBox title="暂无标准文书模板" />
            ) : (
              <div className="divide-y divide-slate-200 text-[13px]">
                {templates.map((t) => (
                  <div key={t.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">
                        {t.name}{' '}
                        <span className="text-xs font-normal text-slate-500">
                          · {t.docType} · {t.version} · {t.status} · 含 {t.slots.length} 个填槽位
                        </span>
                      </div>
                      {t.description && <div className="text-xs text-slate-500 mt-0.5">{t.description}</div>}
                    </div>
                    <button
                      type="button"
                      disabled={busy === `preview-${t.id}`}
                      onClick={() => void openSlotPreview(t)}
                      className={btnSecondary}
                    >
                      {busy === `preview-${t.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5 text-[#21569E]" />}
                      填槽预览
                    </button>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      </Card>

      {/* 1. 新增条目弹窗（已与后端字段完全对齐，支持文件上传与踩坑提醒） */}
      <NativeDialog
        open={Boolean(modal)}
        onClose={() => {
          if (busy === 'create') return;
          setModal(null);
          setModalErr(null);
        }}
        ariaLabel={modalTitle}
        className="max-w-xl"
      >
        <form onSubmit={(e) => void submitCreate(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFD]">
            <h3 className="text-sm font-semibold text-[#0D306F]">{modalTitle}</h3>
            <button
              type="button"
              onClick={() => {
                setModal(null);
                setModalErr(null);
              }}
              aria-label="关闭弹窗"
              className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3 max-h-[75dvh] overflow-y-auto">
            {modalErr && (
              <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
                {modalErr}
              </div>
            )}

            {modal === 'documents' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="所属文档分类 *">
                    <select value={docForm.bucket} onChange={(e) => setDocForm({ ...docForm, bucket: e.target.value as KnowledgeBucket })} className={`${selectCls} w-full`}>
                      {BUCKETS.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="版本号">
                    <input value={docForm.version} onChange={(e) => setDocForm({ ...docForm, version: e.target.value })} placeholder="如 v2.0" className={inputCls} />
                  </Field>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="文档标题 *">
                    <input required value={docForm.title} onChange={(e) => setDocForm({ ...docForm, title: e.target.value })} placeholder="例如：2026 采购合同风控红线制度" className={inputCls} />
                  </Field>
                  <Field label="数据密级">
                    <select
                      value={docForm.confidentialityLevel}
                      onChange={(e) => setDocForm({ ...docForm, confidentialityLevel: e.target.value as ConfidentialityLevel })}
                      className={`${selectCls} w-full`}
                    >
                      <option value="public">全员公开</option>
                      <option value="confidential">内部机密</option>
                      <option value="top_secret">核心绝密</option>
                    </select>
                  </Field>
                </div>
                <Field label="上传文档文件（可选，支持 .docx / .pdf / .txt / .md / .csv）">
                  <input type="file" accept=".docx,.pdf,.txt,.md,.csv" onChange={(e) => void onPickDocFile(e)} className="text-xs text-slate-600" />
                  {docFile && (
                    <div className="flex items-center justify-between text-xs text-[#21569E] bg-[#EEF4FB] px-2.5 py-1.5 rounded mt-1">
                      <span>已选择：{docFile.name}</span>
                      <button type="button" onClick={() => setDocFile(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
                        移除
                      </button>
                    </div>
                  )}
                </Field>
                {!docFile && (
                  <Field label="或粘贴正文内容 *">
                    <textarea required rows={5} value={docForm.rawContent} onChange={(e) => setDocForm({ ...docForm, rawContent: e.target.value })} placeholder="粘贴制度条款、资质业绩说明或优秀范本正文..." className={inputCls} />
                  </Field>
                )}
                <Field label="检索标签（可选，逗号分隔）">
                  <input value={docForm.tags} onChange={(e) => setDocForm({ ...docForm, tags: e.target.value })} placeholder="例如：合同风控, 付款条款, 2026现行" className={inputCls} />
                </Field>
              </>
            )}

            {modal === 'profiles' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="档案类型 *">
                    <select value={profForm.kind} onChange={(e) => setProfForm({ ...profForm, kind: e.target.value as KnowledgeProfileKind })} className={`${selectCls} w-full`}>
                      {PROFILE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="标准全称 *">
                    <input required value={profForm.name} onChange={(e) => setProfForm({ ...profForm, name: e.target.value })} placeholder="例如：精工重科集团有限公司" className={inputCls} />
                  </Field>
                </div>
                <Field label="常用简称 / 别名（逗号分隔，合同审查自动识别）">
                  <input value={profForm.aliases} onChange={(e) => setProfForm({ ...profForm, aliases: e.target.value })} placeholder="例如：精工重科, 精工, JGZK" className={inputCls} />
                </Field>
                <Field label="核心背景与主数据说明">
                  <textarea rows={3} value={profForm.summary} onChange={(e) => setProfForm({ ...profForm, summary: e.target.value })} placeholder="记录资质编号、合作规模、账期口径等真实事实..." className={inputCls} />
                </Field>
                <Field label="历史踩坑提醒（合同时自动弹警）">
                  <textarea rows={2} value={profForm.pitfalls} onChange={(e) => setProfForm({ ...profForm, pitfalls: e.target.value })} placeholder="例如：该供应商曾多次在验收条款中隐藏24小时默认合格条款，必须人工复核" className={inputCls} />
                </Field>
              </>
            )}

            {modal === 'rules' && (
              <>
                <Field label="规则名称 *">
                  <input required value={ruleForm.title} onChange={(e) => setRuleForm({ ...ruleForm, title: e.target.value })} placeholder="例如：禁止单边无限额逾期违约金" className={inputCls} />
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="适用场景">
                    <select value={ruleForm.scenario} onChange={(e) => setRuleForm({ ...ruleForm, scenario: e.target.value as KnowledgeRuleScenario })} className={`${selectCls} w-full`}>
                      {RULE_SCENARIOS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="风险级别">
                    <select value={ruleForm.severity} onChange={(e) => setRuleForm({ ...ruleForm, severity: e.target.value as KnowledgeRuleSeverity })} className={`${selectCls} w-full`}>
                      {RULE_SEVERITIES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field label="大白话审查要点 *">
                  <textarea required rows={3} value={ruleForm.checkCriteria} onChange={(e) => setRuleForm({ ...ruleForm, checkCriteria: e.target.value })} placeholder="写清楚什么情况必须拦截或预警，例如：我方逾期付款违约金不得高于日万分之五且须设上限（不超过合同总额5%）" className={inputCls} />
                </Field>
                <Field label="标准参考改写条款（可选）">
                  <textarea rows={2} value={ruleForm.suggestedClause} onChange={(e) => setRuleForm({ ...ruleForm, suggestedClause: e.target.value })} placeholder="AI 审查命中后可直接推荐给业务方复制替换..." className={inputCls} />
                </Field>
                <Field label="依据制度文号（可选）">
                  <input value={ruleForm.policyRef} onChange={(e) => setRuleForm({ ...ruleForm, policyRef: e.target.value })} placeholder="例如：《2026 合同法务审批管理制度》第 4.2 条" className={inputCls} />
                </Field>
              </>
            )}

            {modal === 'templates' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="模板名称 *">
                    <input required value={tplForm.name} onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })} placeholder="例如：工业设备标准采购合同模板" className={inputCls} />
                  </Field>
                  <Field label="文书类型">
                    <select value={tplForm.docType} onChange={(e) => setTplForm({ ...tplForm, docType: e.target.value as KnowledgeTemplateDocType })} className={`${selectCls} w-full`}>
                      {TEMPLATE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field label="模板用途说明">
                  <input value={tplForm.description} onChange={(e) => setTplForm({ ...tplForm, description: e.target.value })} placeholder="说明适用项目类型与填写规范" className={inputCls} />
                </Field>
                <Field label="上传模板文件（可选，支持 .docx / .txt / .md，自动识别 {{槽位}}）">
                  <input type="file" accept=".docx,.txt,.md" onChange={(e) => void onPickTplFile(e)} className="text-xs text-slate-600" />
                  {tplFile && (
                    <div className="flex items-center justify-between text-xs text-[#21569E] bg-[#EEF4FB] px-2.5 py-1.5 rounded mt-1">
                      <span>已选择：{tplFile.name}</span>
                      <button type="button" onClick={() => setTplFile(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
                        移除
                      </button>
                    </div>
                  )}
                </Field>
                {!tplFile && (
                  <Field label="或编辑模板骨架正文 *（用 {{槽位名}} 标记自动填充区）">
                    <textarea required rows={6} value={tplForm.skeletonContent} onChange={(e) => setTplForm({ ...tplForm, skeletonContent: e.target.value })} className={`${inputCls} font-mono text-xs`} />
                  </Field>
                )}
              </>
            )}
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-[#F8FAFD]">
            <button type="button" disabled={busy === 'create'} onClick={() => { setModal(null); setModalErr(null); }} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busy === 'create'} className={btnPrimary}>
              {busy === 'create' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  保存中...
                </>
              ) : (
                '保存入库'
              )}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* 2. CSV 批量导入业务档案弹窗 */}
      <NativeDialog
        open={csvOpen}
        onClose={() => {
          if (busy === 'csv-import') return;
          setCsvOpen(false);
          setCsvErr(null);
        }}
        ariaLabel="CSV 批量导入业务档案"
        className="max-w-xl"
      >
        <form onSubmit={(e) => void submitCsvImport(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFD]">
            <h3 className="text-sm font-semibold text-[#0D306F]">CSV 批量导入企业台账档案</h3>
            <button type="button" onClick={() => { setCsvOpen(false); setCsvErr(null); }} aria-label="关闭" className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3">
            {csvErr && (
              <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
                {csvErr}
              </div>
            )}
            <div className="flex flex-wrap items-end justify-between gap-2">
              <Field label="默认档案类型">
                <select value={csvKind} onChange={(e) => setCsvKind(e.target.value as KnowledgeProfileKind)} className={selectCls}>
                  {PROFILE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </Field>
              <button
                type="button"
                onClick={() => {
                  setCsvText(SAMPLE_CSV);
                  setCsvErr(null);
                }}
                className={btnSecondary}
              >
                填入示例格式
              </button>
            </div>
            <Field label="上传 UTF-8 CSV 文件（可选）">
              <input type="file" accept=".csv,.txt" onChange={(e) => void onPickCsvFile(e)} className="text-xs text-slate-600" />
            </Field>
            <Field label="或粘贴 CSV 台账内容 *（首行为表头，支持名称/类型/简称别名/核心说明/历史踩坑提醒）">
              <textarea required rows={7} value={csvText} onChange={(e) => setCsvText(e.target.value)} placeholder={SAMPLE_CSV} className={`${inputCls} font-mono text-xs`} />
            </Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-[#F8FAFD]">
            <button type="button" disabled={busy === 'csv-import'} onClick={() => { setCsvOpen(false); setCsvErr(null); }} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busy === 'csv-import'} className={btnPrimary}>
              {busy === 'csv-import' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  导入中...
                </>
              ) : (
                '开始批量导入'
              )}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* 3. AI 从历史批注合同 / 制度反推审查规则弹窗 */}
      <NativeDialog
        open={distillOpen}
        onClose={() => {
          if (busy === 'distill-modal') return;
          setDistillOpen(false);
          setDistillErr(null);
        }}
        ariaLabel="AI 从合同反推审查规则"
        className="max-w-xl"
      >
        <form onSubmit={(e) => void submitDistillRules(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFD]">
            <h3 className="text-sm font-semibold text-[#0D306F]">AI 从历史批注合同 / 制度反推审查规则</h3>
            <button type="button" onClick={() => { setDistillOpen(false); setDistillErr(null); }} aria-label="关闭" className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3">
            {distillErr && (
              <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5 leading-relaxed">
                {distillErr}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="适用审查场景">
                <select value={distillScenario} onChange={(e) => setDistillScenario(e.target.value as KnowledgeRuleScenario)} className={`${selectCls} w-full`}>
                  {RULE_SCENARIOS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="来源样本名称">
                <input value={distillTitle} onChange={(e) => setDistillTitle(e.target.value)} placeholder="例如：法务历史退回采购合同批注集" className={inputCls} />
              </Field>
            </div>
            <Field label="上传历史批注文档（可选，支持 .docx / .pdf / .txt / .md）">
              <input type="file" accept=".docx,.pdf,.txt,.md" onChange={(e) => void onPickDistillFile(e)} className="text-xs text-slate-600" />
              {distillFile && (
                <div className="flex items-center justify-between text-xs text-[#21569E] bg-[#EEF4FB] px-2.5 py-1.5 rounded mt-1">
                  <span>已选择：{distillFile.name}</span>
                  <button type="button" onClick={() => setDistillFile(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer">
                    移除
                  </button>
                </div>
              )}
            </Field>
            {!distillFile && (
              <Field label="或粘贴法务批注 / 制度原文 *（至少 20 字）">
                <textarea required rows={6} value={distillContent} onChange={(e) => setDistillContent(e.target.value)} placeholder="粘贴历史法务修改意见、领导审批批示或现行风控制度段落，AI 将自动提炼 2~5 条「草稿待审」规则..." className={inputCls} />
              </Field>
            )}
            {busy === 'distill-modal' && (
              <div className="flex items-center gap-2 text-[12.5px] text-[#21569E] bg-[#EEF4FB] border border-[#C6D8F0] rounded-lg px-3 py-2">
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>AI 正在解析批注文本并提炼结构化审查红线，请稍候...</span>
              </div>
            )}
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-[#F8FAFD]">
            <button type="button" disabled={busy === 'distill-modal'} onClick={() => { setDistillOpen(false); setDistillErr(null); }} className={btnSecondary}>
              取消
            </button>
            <button type="submit" disabled={busy === 'distill-modal'} className={btnPrimary}>
              {busy === 'distill-modal' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  AI 提炼中...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  生成规则草稿
                </>
              )}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* 4. 模板零幻觉填槽预览弹窗 */}
      <NativeDialog
        open={Boolean(previewTpl)}
        onClose={() => {
          setPreviewTpl(null);
          setPreviewData(null);
          setPreviewErr(null);
        }}
        ariaLabel="模板填槽预览"
        className="max-w-3xl"
      >
        {previewTpl && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden flex flex-col max-h-[85dvh]">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-[#F8FAFD] shrink-0">
              <div>
                <h3 className="text-sm font-semibold text-[#0D306F]">零幻觉填槽预览：{previewTpl.name}</h3>
                <div className="text-xs text-slate-500">验证每个 {'{{槽位}}'} 的真实台账出处与直填效果</div>
              </div>
              <button type="button" onClick={() => setPreviewTpl(null)} aria-label="关闭" className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto flex-1 text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <Field label="模拟项目名称">
                  <input value={previewProjectTitle} onChange={(e) => setPreviewProjectTitle(e.target.value)} className={inputCls} />
                </Field>
                <Field label="模拟业务对象">
                  <select value={previewProfileId} onChange={(e) => setPreviewProfileId(e.target.value)} className={`${selectCls} w-full`}>
                    <option value="">自动匹配现行档案</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}（{p.kind}）
                      </option>
                    ))}
                  </select>
                </Field>
                <button
                  type="button"
                  disabled={busy === `preview-${previewTpl.id}`}
                  onClick={() => void openSlotPreview(previewTpl, previewProjectTitle, previewProfileId)}
                  className={btnSecondary}
                >
                  重新测算槽位
                </button>
              </div>

              {previewErr && (
                <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
                  {previewErr}
                </div>
              )}

              {previewData && (
                <>
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[#0D306F]">槽位溯源清单（{previewData.slots.length} 项）</div>
                    <div className="space-y-1.5">
                      {previewData.slots.map((slot) => (
                        <div key={slot.key} className="p-2.5 rounded-lg border border-[#DCE5F2] bg-[#F8FAFD] space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-[#0F2544]">
                              {slot.label} <span className="font-mono text-[#697D9B]">{`{{${slot.key}}}`}</span>
                            </span>
                            <span className={slot.zeroHallucination ? 'text-emerald-700 font-medium' : 'text-[#21569E] font-medium'}>
                              {slot.zeroHallucination ? '零幻觉台账直填' : 'AI 定向写作槽位'} · {slot.provenance}
                            </span>
                          </div>
                          <div className="text-xs text-slate-600 whitespace-pre-wrap line-clamp-3">{slot.filledContent}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-[#0D306F]">拼装正文预览</div>
                    <pre className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 whitespace-pre-wrap font-mono max-h-60 overflow-y-auto">
                      {previewData.renderedDocument}
                    </pre>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </NativeDialog>
    </div>
  );
}
