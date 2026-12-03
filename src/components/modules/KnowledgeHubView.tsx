import {
  AlertTriangle,
  Archive,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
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
  KnowledgeTemplateSlotPreview,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';

type HubTab = 'documents' | 'profiles' | 'rules' | 'templates';

const BUCKETS: KnowledgeBucket[] = ['制度与红线', '公司家底与业绩', '优秀范本与片段', '项目过程文件'];
const PROFILE_KINDS: KnowledgeProfileKind[] = ['客户', '供应商', '项目', '合同', '公司家底'];
const RULE_SCENARIOS: KnowledgeRuleScenario[] = [
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
];
const RULE_SEVERITIES: KnowledgeRuleSeverity[] = ['红线必拦', '高风险提示', '建议优化'];
const TEMPLATE_DOC_TYPES: KnowledgeTemplateDocType[] = ['投标文件', '招标文件', '标准合同', '项目周报', '专项汇报'];

const BUCKET_DESC: Record<KnowledgeBucket, string> = {
  制度与红线: '采购/审批/法务红线与报价底线，按条款切块，废止版本默认屏蔽',
  公司家底与业绩: '资质证书、历史中标业绩与核心人员清单，写标书时原样直取',
  优秀范本与片段: '标准合同范本、投标技术应答库与常用公文优秀段落',
  项目过程文件: '会议纪要、验收单、变更函与现场复盘材料',
};

const SOURCE_TYPE_META: Record<
  KnowledgeTemplateSlotPreview['sourceType'],
  { label: string; className: string }
> = {
  fact_profile: { label: '真实台账直填 · 零幻觉', className: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  knowledge_bucket: { label: '现行知识直引 · 零幻觉', className: 'text-blue-700 bg-blue-50 border-blue-200' },
  manual_input: { label: '人工填写项', className: 'text-slate-700 bg-slate-100 border-slate-200' },
  llm_generate: { label: '智能定向起草 · 需人工复核', className: 'text-amber-800 bg-amber-50 border-amber-200' },
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = res.indexOf(',');
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(new Error('文件读取失败，请重新选择'));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('文本文件读取失败'));
    reader.readAsText(file, 'utf-8');
  });
}

export function KnowledgeHubView() {
  const [activeTab, setActiveTab] = useState<HubTab>('documents');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [overview, setOverview] = useState<KnowledgeOverview | null>(null);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [profiles, setProfiles] = useState<KnowledgeBusinessProfile[]>([]);
  const [rules, setRules] = useState<KnowledgeReviewRule[]>([]);
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>([]);

  // Filters
  const [selectedBucket, setSelectedBucket] = useState<KnowledgeBucket | '全部'>('全部');
  const [showObsoleteDocs, setShowObsoleteDocs] = useState(true);
  const [expandedDocId, setExpandedDocId] = useState<string | null>(null);

  const [selectedProfileKind, setSelectedProfileKind] = useState<KnowledgeProfileKind | '全部'>('全部');
  const [selectedScenario, setSelectedScenario] = useState<KnowledgeRuleScenario | '全部'>('全部');
  const [selectedTemplateType, setSelectedTemplateType] = useState<KnowledgeTemplateDocType | '全部'>('全部');

  // Unified hybrid search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchBucket, setSearchBucket] = useState<KnowledgeBucket | ''>('');
  const [searchIncludeObsolete, setSearchIncludeObsolete] = useState(false);
  const [searchResult, setSearchResult] = useState<{
    query: string;
    expandedAliases: string[];
    includeObsolete: boolean;
    hits: KnowledgeSearchHit[];
  } | null>(null);

  // Alias tester
  const [aliasInput, setAliasInput] = useState('');
  const [aliasResult, setAliasResult] = useState<{
    query: string;
    matches: { profile: KnowledgeBusinessProfile; matchedAlias: string; score: number }[];
  } | null>(null);

  // Modals
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docBucket, setDocBucket] = useState<KnowledgeBucket>('制度与红线');
  const [docVersion, setDocVersion] = useState('v1.0');
  const [docTags, setDocTags] = useState('');
  const [docEffectiveDate, setDocEffectiveDate] = useState('');
  const [docContent, setDocContent] = useState('');
  const [docFile, setDocFile] = useState<{ name: string; base64: string } | null>(null);

  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileKind, setProfileKind] = useState<KnowledgeProfileKind>('客户');
  const [profileName, setProfileName] = useState('');
  const [profileAliases, setProfileAliases] = useState('');
  const [profileSummary, setProfileSummary] = useState('');
  const [profileAttributesText, setProfileAttributesText] = useState('');
  const [profilePitfalls, setProfilePitfalls] = useState('');

  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvKind, setCsvKind] = useState<KnowledgeProfileKind>('客户');
  const [csvText, setCsvText] = useState(
    '名称,别名,简介,关键属性,踩坑提醒\n华东绿能科技有限公司,华东绿能/绿能科技,长三角分布式光伏大客户,授信额度:500万;账期:月结60天,验收需附第三方并网测试报告'
  );

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleScenario, setRuleScenario] = useState<KnowledgeRuleScenario>('采购合同');
  const [ruleSeverity, setRuleSeverity] = useState<KnowledgeRuleSeverity>('红线必拦');
  const [ruleCriteria, setRuleCriteria] = useState('');
  const [ruleClause, setRuleClause] = useState('');
  const [rulePolicyRef, setRulePolicyRef] = useState('');

  const [distillModalOpen, setDistillModalOpen] = useState(false);
  const [distillScenario, setDistillScenario] = useState<KnowledgeRuleScenario>('采购合同');
  const [distillTitle, setDistillTitle] = useState('');
  const [distillContent, setDistillContent] = useState('');
  const [distillFile, setDistillFile] = useState<{ name: string; base64: string } | null>(null);

  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDocType, setTplDocType] = useState<KnowledgeTemplateDocType>('投标文件');
  const [tplDescription, setTplDescription] = useState('');
  const [tplVersion, setTplVersion] = useState('v1.0');
  const [tplSkeleton, setTplSkeleton] = useState(
    '# {{项目名称}} 商务响应文件\n\n## 一、企业核心资质与业绩\n{{公司资质与业绩}}\n\n## 二、面向客户专项说明\n{{客户档案}}\n\n## 三、项目实施与服务承诺\n{{实施服务方案}}'
  );

  // Template Slot Preview Drawer
  const [previewTemplate, setPreviewTemplate] = useState<KnowledgeDocTemplate | null>(null);
  const [previewProjectTitle, setPreviewProjectTitle] = useState('2026年园区分布式光伏EPC总包项目');
  const [previewTargetProfileId, setPreviewTargetProfileId] = useState('');
  const [previewData, setPreviewData] = useState<{
    renderedDocument: string;
    slots: KnowledgeTemplateSlotPreview[];
  } | null>(null);

  const showSuccess = (text: string) => setNotice({ type: 'success', text });
  const showError = (err: unknown) => {
    const msg =
      err instanceof ApiRequestError
        ? err.message
        : err instanceof Error
          ? err.message
          : '操作失败，请稍后重试';
    setNotice({ type: 'error', text: msg });
  };

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const [ov, docResp, profResp, ruleResp, tplResp] = await Promise.all([
        apiRequest<KnowledgeOverview>('/knowledge/overview'),
        apiRequest<{ documents: KnowledgeDocument[] }>('/knowledge/documents?includeObsolete=true'),
        apiRequest<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=true'),
        apiRequest<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=true'),
        apiRequest<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=true'),
      ]);
      setOverview(ov);
      setDocuments(docResp.documents || []);
      setProfiles(profResp.profiles || []);
      setRules(ruleResp.rules || []);
      setTemplates(tplResp.templates || []);
    } catch (err) {
      if (!opts?.silent) showError(err);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const runSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResult(null);
      return;
    }
    setBusyKey('search');
    setNotice(null);
    try {
      const qs = new URLSearchParams({ q });
      if (searchBucket) qs.set('bucket', searchBucket);
      if (searchIncludeObsolete) qs.set('includeObsolete', 'true');
      const res = await apiRequest<{
        query: string;
        expandedAliases: string[];
        includeObsolete: boolean;
        hits: KnowledgeSearchHit[];
      }>(`/knowledge/search?${qs.toString()}`);
      setSearchResult(res);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const runAliasTest = async () => {
    const text = aliasInput.trim();
    if (!text) return;
    setBusyKey('alias');
    setNotice(null);
    try {
      const res = await apiRequest<{
        query: string;
        matches: { profile: KnowledgeBusinessProfile; matchedAlias: string; score: number }[];
      }>('/knowledge/profiles/resolve-alias', {
        method: 'POST',
        body: { text },
      });
      setAliasResult(res);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDocFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await readFileAsBase64(file);
      setDocFile({ name: file.name, base64 });
      if (!docTitle.trim()) {
        setDocTitle(file.name.replace(/\.[^.]+$/, ''));
      }
    } catch (err) {
      showError(err);
    }
  };

  const handleCreateDocument = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('create-doc');
    setNotice(null);
    try {
      const created = await apiRequest<KnowledgeDocument>('/knowledge/documents', {
        method: 'POST',
        body: {
          bucket: docBucket,
          title: docTitle.trim(),
          version: docVersion.trim() || 'v1.0',
          tags: docTags
            .split(/[,，、;\s]+/)
            .map((t) => t.trim())
            .filter(Boolean),
          effectiveDate: docEffectiveDate.trim(),
          rawContent: docFile ? undefined : docContent,
          fileName: docFile?.name,
          fileBase64: docFile?.base64,
        },
      });
      setDocModalOpen(false);
      setDocTitle('');
      setDocContent('');
      setDocTags('');
      setDocFile(null);
      await loadAll();
      setExpandedDocId(created.id);
      showSuccess(`文档《${created.title}》已入库，自动切分为 ${created.chunks.length} 个条款/数据块`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const toggleDocStatus = async (doc: KnowledgeDocument) => {
    const nextStatus = doc.status === '现行有效' ? '已废止' : '现行有效';
    setBusyKey(`doc-status-${doc.id}`);
    setNotice(null);
    try {
      await apiRequest<KnowledgeDocument>(`/knowledge/documents/${encodeURIComponent(doc.id)}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await loadAll();
      showSuccess(
        nextStatus === '已废止'
          ? `《${doc.title}》已标记为「已废止」，后续检索与模板填槽将默认屏蔽该版本`
          : `《${doc.title}》已恢复为「现行有效」`
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateProfile = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('create-profile');
    setNotice(null);
    try {
      const attributes: Record<string, string> = {};
      for (const line of profileAttributesText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const idx = trimmed.search(/[:：]/);
        if (idx > 0) {
          const k = trimmed.slice(0, idx).trim();
          const v = trimmed.slice(idx + 1).trim();
          if (k && v) attributes[k] = v;
        }
      }
      const created = await apiRequest<KnowledgeBusinessProfile>('/knowledge/profiles', {
        method: 'POST',
        body: {
          kind: profileKind,
          name: profileName.trim(),
          aliases: profileAliases
            .split(/[,，、/;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          summary: profileSummary.trim(),
          attributes,
          pitfalls: profilePitfalls.trim(),
        },
      });
      setProfileModalOpen(false);
      setProfileName('');
      setProfileAliases('');
      setProfileSummary('');
      setProfileAttributesText('');
      setProfilePitfalls('');
      await loadAll();
      showSuccess(`已新增「${created.kind}」业务档案：${created.name}`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportCsv = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('import-csv');
    setNotice(null);
    try {
      const res = await apiRequest<{ imported: KnowledgeBusinessProfile[]; skippedRows: number }>(
        '/knowledge/profiles/import-csv',
        {
          method: 'POST',
          body: {
            defaultKind: csvKind,
            csvText,
          },
        }
      );
      setCsvModalOpen(false);
      await loadAll();
      showSuccess(`台账导入完成：成功入库 ${res.imported.length} 条「${csvKind}」档案`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCsvFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      setCsvText(text);
    } catch (err) {
      showError(err);
    }
  };

  const handleCreateRule = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('create-rule');
    setNotice(null);
    try {
      const created = await apiRequest<KnowledgeReviewRule>('/knowledge/rules', {
        method: 'POST',
        body: {
          title: ruleTitle.trim(),
          scenario: ruleScenario,
          severity: ruleSeverity,
          checkCriteria: ruleCriteria.trim(),
          suggestedClause: ruleClause.trim(),
          policyRef: rulePolicyRef.trim(),
        },
      });
      setRuleModalOpen(false);
      setRuleTitle('');
      setRuleCriteria('');
      setRuleClause('');
      setRulePolicyRef('');
      await loadAll();
      showSuccess(`审查规则「${created.title}」已保存并生效`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const updateRuleStatus = async (rule: KnowledgeReviewRule, nextStatus: KnowledgeReviewRule['status']) => {
    setBusyKey(`rule-status-${rule.id}`);
    setNotice(null);
    try {
      await apiRequest<KnowledgeReviewRule>(`/knowledge/rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await loadAll();
      showSuccess(`规则「${rule.title}」状态已更新为「${nextStatus}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDistillFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await readFileAsBase64(file);
      setDistillFile({ name: file.name, base64 });
      if (!distillTitle.trim()) setDistillTitle(file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      showError(err);
    }
  };

  const handleDistillRules = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('distill-rules');
    setNotice(null);
    try {
      const res = await apiRequest<{ createdRules: KnowledgeReviewRule[]; model: string }>(
        '/knowledge/rules/distill-from-document',
        {
          method: 'POST',
          body: {
            scenario: distillScenario,
            sourceTitle: distillTitle.trim() || '历史批注合同样本',
            content: distillFile ? undefined : distillContent,
            fileName: distillFile?.name,
            fileBase64: distillFile?.base64,
          },
        }
      );
      setDistillModalOpen(false);
      setDistillTitle('');
      setDistillContent('');
      setDistillFile(null);
      await loadAll();
      showSuccess(`已从历史批注中反推 ${res.createdRules.length} 条规则草稿，请法务/业务复核后一键启用`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateTemplate = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('create-template');
    setNotice(null);
    try {
      const created = await apiRequest<KnowledgeDocTemplate>('/knowledge/templates', {
        method: 'POST',
        body: {
          name: tplName.trim(),
          docType: tplDocType,
          description: tplDescription.trim(),
          version: tplVersion.trim() || 'v1.0',
          skeletonContent: tplSkeleton,
        },
      });
      setTemplateModalOpen(false);
      setTplName('');
      setTplDescription('');
      await loadAll();
      showSuccess(`模板《${created.name}》已入库，自动识别 ${created.slots.length} 个填槽位`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const runTemplatePreview = async (
    tpl: KnowledgeDocTemplate,
    projectTitleVal: string,
    targetProfileIdVal: string
  ) => {
    setBusyKey(`preview-${tpl.id}`);
    setNotice(null);
    try {
      const res = await apiRequest<{
        renderedDocument: string;
        slots: KnowledgeTemplateSlotPreview[];
      }>(`/knowledge/templates/${encodeURIComponent(tpl.id)}/preview-slots`, {
        method: 'POST',
        body: {
          projectTitle: projectTitleVal.trim(),
          targetProfileId: targetProfileIdVal || undefined,
        },
      });
      setPreviewData(res);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const openTemplatePreview = (tpl: KnowledgeDocTemplate) => {
    setPreviewTemplate(tpl);
    setPreviewData(null);
    void runTemplatePreview(tpl, previewProjectTitle, previewTargetProfileId);
  };

  const downloadPreviewMarkdown = () => {
    if (!previewTemplate || !previewData) return;
    const blob = new Blob([previewData.renderedDocument], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${previewTemplate.name}-试填预览.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const visibleDocuments = documents.filter((d) => {
    if (selectedBucket !== '全部' && d.bucket !== selectedBucket) return false;
    if (!showObsoleteDocs && d.status === '已废止') return false;
    return true;
  });

  const visibleProfiles = profiles.filter((p) => {
    if (selectedProfileKind !== '全部' && p.kind !== selectedProfileKind) return false;
    return true;
  });

  const visibleRules = rules.filter((r) => {
    if (selectedScenario !== '全部' && r.scenario !== selectedScenario) return false;
    return true;
  });

  const visibleTemplates = templates.filter((t) => {
    if (selectedTemplateType !== '全部' && t.docType !== selectedTemplateType) return false;
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Header + 4-Pillar Overview Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-blue-600 shrink-0" />
              <h2 className="text-lg font-semibold text-slate-900">企业知识库与规则/模板中心</h2>
            </div>
            <p className="text-[13px] text-slate-600">
              以「5类业务档案卡 + 4类现行知识 + 自然语言审查红线 + 零幻觉填槽模板」让智能中枢读懂企业真实家底、简称暗语与风控底线。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            刷新台账
          </button>
        </div>

        {/* 4 Summary Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">现行有效知识文档</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.activeDocumentCount ?? 0}
              </span>
              <span className="text-[13px] text-slate-500">
                份（已屏蔽废止 {overview?.obsoleteDocumentCount ?? 0} 份）
              </span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">结构化业务档案卡</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.profileCount ?? 0}
              </span>
              <span className="text-[13px] text-slate-500">
                张（已建简称别名 {overview?.aliasCount ?? 0} 个）
              </span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">自然语言审查规则</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.activeRuleCount ?? 0}
              </span>
              <span className="text-[13px] text-slate-500">
                条已启用（待审草稿 {overview?.draftRuleCount ?? 0} 条）
              </span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">标准文书填槽模板</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.activeTemplateCount ?? 0}
              </span>
              <span className="text-[13px] text-slate-500">套现行可用</span>
            </div>
          </div>
        </div>

        {/* Cross-bucket Hybrid Search Bar */}
        <div className="mt-4 pt-4 border-t border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="试一试检索：输入公司简称（如“国网华北”“中电投”）、制度关键词（如“质保金”“预付款”）或业绩资质..."
                className="w-full pl-9 pr-3 py-2 text-[13px] border border-slate-300 rounded-md bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
              />
            </div>
            <select
              aria-label="限定检索知识分类"
              value={searchBucket}
              onChange={(e) => setSearchBucket(e.target.value as KnowledgeBucket | '')}
              className="px-3 py-2 text-[13px] border border-slate-300 rounded-md bg-white text-slate-700"
            >
              <option value="">全部知识与台账</option>
              {BUCKETS.map((b) => (
                <option key={b} value={b}>
                  仅查：{b}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-700 cursor-pointer select-none px-2">
              <input
                type="checkbox"
                checked={!searchIncludeObsolete}
                onChange={(e) => setSearchIncludeObsolete(!e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              仅查现行有效（屏蔽已废止）
            </label>
            <button
              type="button"
              onClick={() => void runSearch()}
              disabled={busyKey === 'search'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Search className="w-4 h-4" />
              {busyKey === 'search' ? '检索中...' : '跨库检测试测'}
            </button>
            {searchResult && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResult(null);
                }}
                className="px-3 py-2 text-[13px] text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
              >
                清除结果
              </button>
            )}
          </div>

          {searchResult && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[13px] font-medium text-slate-900">
                  检索「{searchResult.query}」共命中 {searchResult.hits.length} 条
                  {!searchResult.includeObsolete ? '（已自动过滤所有废止文档与停用规则）' : '（包含历史废止版本）'}
                </div>
                {searchResult.expandedAliases.length > 0 && (
                  <div className="text-[13px] text-blue-700">
                    别名自动扩展：{searchResult.expandedAliases.join('；')}
                  </div>
                )}
              </div>
              {searchResult.hits.length === 0 ? (
                <div className="text-[13px] text-slate-500">未检索到匹配条款或档案，请尝试其他关键词。</div>
              ) : (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-md bg-white">
                  {searchResult.hits.slice(0, 8).map((hit, idx) => (
                    <div key={`${hit.id}-${idx}`} className="p-3.5 space-y-1 cv-auto">
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className="font-semibold text-slate-900">{hit.title}</span>
                        <span className="text-slate-500">· {hit.bucketOrCategory}</span>
                        {hit.version && <span className="text-slate-500">· {hit.version}</span>}
                        <span
                          className={
                            hit.status === '已废止' || hit.status === '已停用'
                              ? 'text-rose-700 font-medium'
                              : 'text-emerald-700 font-medium'
                          }
                        >
                          [{hit.status}]
                        </span>
                      </div>
                      {hit.heading && <div className="text-[13px] text-slate-600">{hit.heading}</div>}
                      <p className="text-[13px] text-slate-700 leading-relaxed">{hit.snippet}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Inline Feedback Banner */}
      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          aria-live={notice.type === 'error' ? 'assertive' : 'polite'}
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-md border text-[13px] ${
            notice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4-Pillar Tab Bar */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="flex flex-wrap border-b border-slate-200 bg-slate-50/70" role="tablist">
          {(
            [
              { id: 'documents', label: '分类知识文档库', count: overview?.activeDocumentCount ?? documents.length, icon: FolderOpen },
              { id: 'profiles', label: '业务档案与别名表', count: overview?.profileCount ?? profiles.length, icon: Building2 },
              { id: 'rules', label: '自然语言审查规则', count: overview?.activeRuleCount ?? rules.length, icon: ShieldCheck },
              { id: 'templates', label: '标准模板与填槽预览', count: overview?.activeTemplateCount ?? templates.length, icon: Layers },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-5 py-3 text-[13px] font-medium border-b-2 transition-colors cursor-pointer ${
                  active
                    ? 'border-blue-600 text-blue-700 bg-white'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{tab.label}</span>
                <span className="text-slate-500 tabular-nums">({tab.count})</span>
              </button>
            );
          })}
        </div>

        <div className="p-5">
          {/* ==================== TAB 1: 4-BUCKET DOCUMENTS ==================== */}
          {activeTab === 'documents' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedBucket('全部')}
                    className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                      selectedBucket === '全部'
                        ? 'bg-[#21569E] text-white border-[#21569E]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    全部分类 ({documents.filter((d) => showObsoleteDocs || d.status === '现行有效').length})
                  </button>
                  {BUCKETS.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setSelectedBucket(b)}
                      className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                        selectedBucket === b
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {b} ({overview?.bucketCounts?.[b] ?? 0})
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showObsoleteDocs}
                      onChange={(e) => setShowObsoleteDocs(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    显示已废止历史版本
                  </label>
                  <button
                    type="button"
                    onClick={() => setDocModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    上传 / 录入知识文档
                  </button>
                </div>
              </div>

              {selectedBucket !== '全部' && (
                <div className="text-[13px] text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
                  <span className="font-medium text-slate-900">{selectedBucket}：</span>
                  {BUCKET_DESC[selectedBucket]}
                </div>
              )}

              {visibleDocuments.length === 0 ? (
                <div className="text-center py-10 text-[13px] text-slate-500 border border-dashed border-slate-300 rounded-md">
                  当前分类暂无文档，点击右上角上传 Word / PDF / 表格 / 文本即可自动按条款切块入库。
                </div>
              ) : (
                <div className="space-y-3">
                  {visibleDocuments.map((doc) => {
                    const isExpanded = expandedDocId === doc.id;
                    const isObsolete = doc.status === '已废止';
                    return (
                      <div
                        key={doc.id}
                        className={`border rounded-md p-4 cv-auto ${
                          isObsolete ? 'border-slate-200 bg-slate-50/80 opacity-85' : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                              <h3 className="text-[14px] font-semibold text-slate-900">{doc.title}</h3>
                              <span className="text-[13px] text-slate-600">{doc.version}</span>
                              <span className="text-[13px] text-slate-500">· {doc.bucket}</span>
                              <span
                                className={`text-[13px] font-medium ${
                                  isObsolete ? 'text-rose-700' : 'text-emerald-700'
                                }`}
                              >
                                {isObsolete ? '已废止（检索默认屏蔽）' : '现行有效'}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500">
                              <span>已切分 {doc.chunks.length} 个条款/数据块</span>
                              {doc.effectiveDate && <span>生效日期：{doc.effectiveDate}</span>}
                              <span>维护人：{doc.createdBy}</span>
                              {doc.tags.length > 0 && <span>标签：{doc.tags.join(' / ')}</span>}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setExpandedDocId(isExpanded ? null : doc.id)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              {isExpanded ? '收起条款切块' : '查看条款切块'}
                            </button>
                            <button
                              type="button"
                              disabled={busyKey === `doc-status-${doc.id}`}
                              onClick={() => void toggleDocStatus(doc)}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                                isObsolete
                                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                                  : 'text-amber-800 bg-amber-50 border-amber-200 hover:bg-amber-100'
                              }`}
                            >
                              {isObsolete ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                              {isObsolete ? '恢复现行有效' : '设为已废止'}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="mt-3 pt-3 border-t border-slate-200 space-y-2">
                            {doc.chunks.map((chunk) => (
                              <div
                                key={chunk.index}
                                className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-1"
                              >
                                <div className="text-[13px] font-medium text-slate-800">
                                  第 {chunk.index + 1} 块 · {chunk.heading}
                                </div>
                                <div className="text-[13px] text-slate-700 whitespace-pre-wrap leading-relaxed">
                                  {chunk.content}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 2: BUSINESS PROFILES & ALIASES ==================== */}
          {activeTab === 'profiles' && (
            <div className="space-y-4">
              {/* Inline Alias Resolver Tester */}
              <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-2.5">
                <div className="text-[13px] font-medium text-slate-900">
                  简称与别名对照试测（解决 ERP 全称、合同抬头与微信口头简称对不上的痛点）
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void runAliasTest();
                      }
                    }}
                    placeholder="输入微信/会议里的口头简称或 ERP 编码，例如：国网华北、中电投、隆基绿能..."
                    className="flex-1 min-w-[260px] px-3 py-1.5 text-[13px] border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => void runAliasTest()}
                    disabled={busyKey === 'alias'}
                    className="px-3.5 py-1.5 text-[13px] font-medium text-white bg-[#21569E] rounded-md hover:bg-[#174A8D] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyKey === 'alias' ? '识别中...' : '识别标准对象'}
                  </button>
                </div>
                {aliasResult && (
                  <div className="pt-1 text-[13px]">
                    {aliasResult.matches.length === 0 ? (
                      <span className="text-slate-600">未命中已知档案，可点击下方「新建业务档案卡」补充别名。</span>
                    ) : (
                      <div className="space-y-1.5">
                        {aliasResult.matches.map((m) => (
                          <div
                            key={m.profile.id}
                            className="bg-white border border-blue-200 rounded-md px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div>
                              <span className="font-semibold text-blue-700">{m.profile.name}</span>
                              <span className="text-slate-600">（{m.profile.kind} · 命中「{m.matchedAlias}」）</span>
                              {m.profile.pitfalls && (
                                <span className="text-amber-800 ml-2">注意：{m.profile.pitfalls}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Filter & Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedProfileKind('全部')}
                    className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                      selectedProfileKind === '全部'
                        ? 'bg-[#21569E] text-white border-[#21569E]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    全部档案 ({profiles.length})
                  </button>
                  {PROFILE_KINDS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setSelectedProfileKind(k)}
                      className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                        selectedProfileKind === k
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {k} ({overview?.profileKindCounts?.[k] ?? 0})
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCsvModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    CSV 台账批量导入
                  </button>
                  <button
                    type="button"
                    onClick={() => setProfileModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    新建业务档案卡
                  </button>
                </div>
              </div>

              {/* Profiles Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                {visibleProfiles.map((p) => (
                  <div key={p.id} className="border border-slate-200 rounded-md p-4 bg-white space-y-2.5 cv-auto">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[13px] text-blue-700 font-medium">{p.kind}</div>
                        <h3 className="text-[15px] font-semibold text-slate-900 mt-0.5">{p.name}</h3>
                      </div>
                      <span
                        className={`text-[13px] font-medium ${
                          p.status === '现行有效' ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>

                    {p.aliases.length > 0 && (
                      <div className="text-[13px] text-slate-600">
                        <span className="font-medium text-slate-800">简称/别名：</span>
                        {p.aliases.join(' / ')}
                      </div>
                    )}

                    {p.summary && <p className="text-[13px] text-slate-700 leading-relaxed">{p.summary}</p>}

                    {Object.keys(p.attributes).length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 bg-slate-50 border border-slate-200 rounded-md p-2.5 text-[13px]">
                        {Object.entries(p.attributes).map(([k, v]) => (
                          <div key={k} className="truncate">
                            <span className="text-slate-500">{k}：</span>
                            <span className="text-slate-900 font-medium">{v}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {p.pitfalls && (
                      <div className="bg-amber-50 border border-amber-200 rounded-md px-3 py-2 text-[13px] text-amber-900">
                        <span className="font-medium">历史踩坑提醒：</span>
                        {p.pitfalls}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ==================== TAB 3: NATURAL-LANGUAGE REVIEW RULES ==================== */}
          {activeTab === 'rules' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedScenario('全部')}
                    className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                      selectedScenario === '全部'
                        ? 'bg-[#21569E] text-white border-[#21569E]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    全部场景 ({rules.length})
                  </button>
                  {RULE_SCENARIOS.map((sc) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setSelectedScenario(sc)}
                      className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                        selectedScenario === sc
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {sc}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDistillModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    从历史批注合同反推规则
                  </button>
                  <button
                    type="button"
                    onClick={() => setRuleModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    新增大白话审查规则
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {visibleRules.map((rule) => {
                  const severityClass =
                    rule.severity === '红线必拦'
                      ? 'text-rose-700 bg-rose-50 border-rose-200'
                      : rule.severity === '高风险提示'
                        ? 'text-amber-800 bg-amber-50 border-amber-200'
                        : 'text-blue-700 bg-blue-50 border-blue-200';
                  return (
                    <div
                      key={rule.id}
                      className={`border rounded-md p-4 space-y-2.5 cv-auto ${
                        rule.status === '已停用' ? 'border-slate-200 bg-slate-50/70 opacity-75' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`px-2 py-0.5 text-[13px] font-medium border rounded ${severityClass}`}>
                            {rule.severity}
                          </span>
                          <h3 className="text-[14px] font-semibold text-slate-900">{rule.title}</h3>
                          <span className="text-[13px] text-slate-500">· {rule.scenario}</span>
                          <span
                            className={`text-[13px] font-medium ${
                              rule.status === '已启用'
                                ? 'text-emerald-700'
                                : rule.status === '草稿待审'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            [{rule.status}]
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {rule.status !== '已启用' ? (
                            <button
                              type="button"
                              disabled={busyKey === `rule-status-${rule.id}`}
                              onClick={() => void updateRuleStatus(rule, '已启用')}
                              className="px-3 py-1 text-[13px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 transition-colors cursor-pointer"
                            >
                              审核启用
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey === `rule-status-${rule.id}`}
                              onClick={() => void updateRuleStatus(rule, '已停用')}
                              className="px-3 py-1 text-[13px] text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                              停用规则
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="text-[13px] text-slate-800 leading-relaxed">
                        <span className="font-medium text-slate-900">审查判定要点：</span>
                        {rule.checkCriteria}
                      </div>

                      {rule.suggestedClause && (
                        <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-[13px] text-slate-700 leading-relaxed">
                          <span className="font-medium text-slate-900">标准改写参考条款：</span>
                          {rule.suggestedClause}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500">
                        {rule.policyRef && <span>依据制度：{rule.policyRef}</span>}
                        <span>维护人：{rule.createdBy}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ==================== TAB 4: TEMPLATES & ZERO-HALLUCINATION SLOTS ==================== */}
          {activeTab === 'templates' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedTemplateType('全部')}
                    className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                      selectedTemplateType === '全部'
                        ? 'bg-[#21569E] text-white border-[#21569E]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    全部文书 ({templates.length})
                  </button>
                  {TEMPLATE_DOC_TYPES.map((dt) => (
                    <button
                      key={dt}
                      type="button"
                      onClick={() => setSelectedTemplateType(dt)}
                      className={`px-3 py-1.5 text-[13px] rounded-md border transition-colors cursor-pointer ${
                        selectedTemplateType === dt
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {dt}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setTemplateModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  新建标准文书模板
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {visibleTemplates.map((tpl) => (
                  <div key={tpl.id} className="border border-slate-200 rounded-md p-4 bg-white flex flex-col justify-between gap-3 cv-auto">
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[13px] text-blue-700 font-medium">
                            {tpl.docType} · {tpl.version}
                          </div>
                          <h3 className="text-[15px] font-semibold text-slate-900 mt-0.5">{tpl.name}</h3>
                        </div>
                        <span className="text-[13px] font-medium text-emerald-700">{tpl.status}</span>
                      </div>

                      {tpl.description && <p className="text-[13px] text-slate-600">{tpl.description}</p>}

                      <div className="space-y-1.5 pt-1">
                        <div className="text-[13px] font-medium text-slate-800">
                          已绑定内容槽位（{tpl.slots.length} 个）：
                        </div>
                        <div className="space-y-1.5">
                          {tpl.slots.map((slot) => {
                            const meta = SOURCE_TYPE_META[slot.sourceType];
                            return (
                              <div
                                key={slot.key}
                                className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-[13px]"
                              >
                                <span className="font-medium text-slate-900">{slot.label}</span>
                                <span className={`px-2 py-0.5 border rounded text-[13px] ${meta.className}`}>
                                  {meta.label}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
                      <span className="text-[13px] text-slate-500">维护人：{tpl.createdBy}</span>
                      <button
                        type="button"
                        onClick={() => openTemplatePreview(tpl)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
                      >
                        <Layers className="w-4 h-4" />
                        一键试填与溯源预览
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ==================== MODAL 1: UPLOAD / CREATE DOCUMENT ==================== */}
      <NativeDialog
        open={docModalOpen}
        onClose={() => setDocModalOpen(false)}
        ariaLabel="上传或录入企业知识文档"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleCreateDocument} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">上传 / 录入企业知识文档</h3>
            <button
              type="button"
              onClick={() => setDocModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">所属文档分类 *</span>
                <select
                  value={docBucket}
                  onChange={(e) => setDocBucket(e.target.value as KnowledgeBucket)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white text-slate-900"
                >
                  {BUCKETS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">版本号</span>
                <input
                  type="text"
                  value={docVersion}
                  onChange={(e) => setDocVersion(e.target.value)}
                  placeholder="例如：v2026.1"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>

            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">文档标题 *</span>
              <input
                type="text"
                required={!docFile}
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                placeholder="例如：2026年物资采购与付款红线管理办法"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">标签（逗号分隔）</span>
                <input
                  type="text"
                  value={docTags}
                  onChange={(e) => setDocTags(e.target.value)}
                  placeholder="采购, 付款红线, 法务"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">生效日期</span>
                <input
                  type="date"
                  value={docEffectiveDate}
                  onChange={(e) => setDocEffectiveDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-slate-700 block">上传本地文件（支持 .docx / .pdf / .txt / .md / .csv）</span>
              <input
                type="file"
                accept=".docx,.pdf,.txt,.md,.csv"
                onChange={handleDocFileChange}
                className="block w-full text-[13px] text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50 file:text-slate-700 hover:file:bg-slate-100"
              />
              {docFile && (
                <div className="text-emerald-700">
                  已选文件：{docFile.name}（提交后将自动解析正文并按章节条款/表格行切块）
                </div>
              )}
            </div>

            {!docFile && (
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">或直接粘贴文档正文 *</span>
                <textarea
                  rows={6}
                  required
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  placeholder="支持按“第一条 / 一、 / ## 标题”自动识别条款切块，也支持直接粘贴 CSV 业绩/资质表..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md leading-relaxed"
                />
              </label>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setDocModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'create-doc'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-doc' ? '解析入库中...' : '确认解析并入库'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 2: CREATE BUSINESS PROFILE ==================== */}
      <NativeDialog
        open={profileModalOpen}
        onClose={() => setProfileModalOpen(false)}
        ariaLabel="新建企业业务档案卡"
        className="max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleCreateProfile} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">新建企业业务档案卡</h3>
            <button
              type="button"
              onClick={() => setProfileModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">档案类型 *</span>
                <select
                  value={profileKind}
                  onChange={(e) => setProfileKind(e.target.value as KnowledgeProfileKind)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {PROFILE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">标准全称 *</span>
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="例如：国网华北电力工程有限公司"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">简称 / 微信口头叫法 / ERP 编码（逗号或斜杠分隔）</span>
              <input
                type="text"
                value={profileAliases}
                onChange={(e) => setProfileAliases(e.target.value)}
                placeholder="例如：国网华北 / 华北电力 / 客户编码-C008"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">核心简介</span>
              <textarea
                rows={2}
                value={profileSummary}
                onChange={(e) => setProfileSummary(e.target.value)}
                placeholder="简述客户合作背景、主营产品、或资质有效期等"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">关键结构化属性（每行一条，格式：字段名：字段值）</span>
              <textarea
                rows={3}
                value={profileAttributesText}
                onChange={(e) => setProfileAttributesText(e.target.value)}
                placeholder={'授信额度：800万元\n结算账期：验收后60天\n合作等级：核心A级'}
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">历史踩坑 / 风控提醒</span>
              <textarea
                rows={2}
                value={profilePitfalls}
                onChange={(e) => setProfilePitfalls(e.target.value)}
                placeholder="例如：该客户要求必须提供原厂质保函，否则延期付款"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setProfileModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'create-profile'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-profile' ? '保存中...' : '保存档案卡'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 3: CSV BATCH IMPORT ==================== */}
      <NativeDialog
        open={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        ariaLabel="CSV 台账批量导入"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleImportCsv} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">CSV 台账批量导入（从金蝶/用友/Excel一键导入）</h3>
            <button
              type="button"
              onClick={() => setCsvModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">导入目标档案类型</span>
                <select
                  value={csvKind}
                  onChange={(e) => setCsvKind(e.target.value as KnowledgeProfileKind)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {PROFILE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">或选择本地 .csv 文件</span>
                <input
                  type="file"
                  accept=".csv,.txt"
                  onChange={handleCsvFileUpload}
                  className="block w-full text-[13px] text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50"
                />
              </label>
            </div>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">CSV 内容（首行为表头，支持：名称、别名、简介、关键属性、踩坑提醒及任意扩展列）</span>
              <textarea
                rows={7}
                required
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md leading-relaxed"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setCsvModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'import-csv'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'import-csv' ? '正在批量入库...' : '开始导入台账'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 4: CREATE REVIEW RULE ==================== */}
      <NativeDialog
        open={ruleModalOpen}
        onClose={() => setRuleModalOpen(false)}
        ariaLabel="新增自然语言审查规则"
        className="max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleCreateRule} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">新增大白话审查规则</h3>
            <button
              type="button"
              onClick={() => setRuleModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">规则名称 *</span>
              <input
                type="text"
                required
                value={ruleTitle}
                onChange={(e) => setRuleTitle(e.target.value)}
                placeholder="例如：采购合同预付款比例上限控制"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">适用审查场景</span>
                <select
                  value={ruleScenario}
                  onChange={(e) => setRuleScenario(e.target.value as KnowledgeRuleScenario)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {RULE_SCENARIOS.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">风险等级</span>
                <select
                  value={ruleSeverity}
                  onChange={(e) => setRuleSeverity(e.target.value as KnowledgeRuleSeverity)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {RULE_SEVERITIES.map((sv) => (
                    <option key={sv} value={sv}>
                      {sv}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">大白话审查判定要点 *</span>
              <textarea
                rows={3}
                required
                value={ruleCriteria}
                onChange={(e) => setRuleCriteria(e.target.value)}
                placeholder="用业务和法务都能看懂的大白话描述：什么情况下必须拦截或预警？"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">标准改写建议条款</span>
              <textarea
                rows={3}
                value={ruleClause}
                onChange={(e) => setRuleClause(e.target.value)}
                placeholder="触发该条红线时，系统可直接给出的标准改写话术"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">依据制度条款</span>
              <input
                type="text"
                value={rulePolicyRef}
                onChange={(e) => setRulePolicyRef(e.target.value)}
                placeholder="例如：《2026年采购管理办法》第四条"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setRuleModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'create-rule'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-rule' ? '保存中...' : '保存并启用'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 5: DISTILL RULES FROM REDLINED CONTRACT ==================== */}
      <NativeDialog
        open={distillModalOpen}
        onClose={() => setDistillModalOpen(false)}
        ariaLabel="从历史批注合同反推审查规则"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleDistillRules} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">从历史批注合同反推审查规则（冷启动利器）</h3>
            <button
              type="button"
              onClick={() => setDistillModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <p className="text-slate-600 bg-blue-50 border border-blue-200 rounded-md px-3.5 py-2.5">
              上传法务/老板改过的历史合同或制度文本，大模型将自动提炼 2~5 条「草稿待审」规则供人工复核。若当前未配置真实大模型密钥，系统将明确提示配置要求，绝不伪造结果。
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">目标审查场景</span>
                <select
                  value={distillScenario}
                  onChange={(e) => setDistillScenario(e.target.value as KnowledgeRuleScenario)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {RULE_SCENARIOS.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">样本来源名称</span>
                <input
                  type="text"
                  value={distillTitle}
                  onChange={(e) => setDistillTitle(e.target.value)}
                  placeholder="例如：2025年组件采购法务批注稿"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>
            <div className="space-y-1">
              <span className="font-medium text-slate-700 block">上传合同/批注文档（.docx / .pdf / .txt）</span>
              <input
                type="file"
                accept=".docx,.pdf,.txt,.md"
                onChange={handleDistillFileChange}
                className="block w-full text-[13px] text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50"
              />
              {distillFile && <div className="text-emerald-700">已选样本文件：{distillFile.name}</div>}
            </div>
            {!distillFile && (
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">或粘贴历史批注正文（至少 20 字）*</span>
                <textarea
                  rows={6}
                  required
                  value={distillContent}
                  onChange={(e) => setDistillContent(e.target.value)}
                  placeholder="粘贴合同条款及法务修改批注，例如：【法务批注：违约金不得上不封顶，必须封顶在合同总额10%以内；管辖法院必须改为我方所在地】"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setDistillModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'distill-rules'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {busyKey === 'distill-rules' ? '提炼分析中...' : '开始反推规则草稿'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 6: CREATE TEMPLATE ==================== */}
      <NativeDialog
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        ariaLabel="新建标准文书模板"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleCreateTemplate} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">新建标准文书模板</h3>
            <button
              type="button"
              onClick={() => setTemplateModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 block sm:col-span-2">
                <span className="font-medium text-slate-700">模板名称 *</span>
                <input
                  type="text"
                  required
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="例如：分布式光伏EPC投标文件标准骨架"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">文书类型</span>
                <select
                  value={tplDocType}
                  onChange={(e) => setTplDocType(e.target.value as KnowledgeTemplateDocType)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {TEMPLATE_DOC_TYPES.map((dt) => (
                    <option key={dt} value={dt}>
                      {dt}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 block sm:col-span-2">
                <span className="font-medium text-slate-700">用途说明</span>
                <input
                  type="text"
                  value={tplDescription}
                  onChange={(e) => setTplDescription(e.target.value)}
                  placeholder="说明适用项目类型与防幻觉直填要求"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">版本号</span>
                <input
                  type="text"
                  value={tplVersion}
                  onChange={(e) => setTplVersion(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">
                模板骨架正文（用 {'{{槽位名}}'} 标记动态内容，含“资质/业绩/客户/供应商”的槽位将自动绑定真实台账零幻觉直填）*
              </span>
              <textarea
                rows={8}
                required
                value={tplSkeleton}
                onChange={(e) => setTplSkeleton(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md leading-relaxed"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setTemplateModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'create-template'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-template' ? '保存中...' : '保存文书模板'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== DRAWER: ZERO-HALLUCINATION SLOT PREVIEW ==================== */}
      <NativeDialog
        open={Boolean(previewTemplate)}
        onClose={() => setPreviewTemplate(null)}
        variant="drawer-right"
        ariaLabel="模板零幻觉填槽预览"
        className="max-w-3xl bg-white border-l border-slate-200 shadow-2xl p-0"
      >
        {previewTemplate && (
          <div className="flex flex-col h-dvh">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-semibold text-slate-900">{previewTemplate.name}</h3>
                <p className="text-[13px] text-slate-500">
                  先由程序把真实资质/业绩/现行制度原样填进槽位，再将定向写作区交给大模型，杜绝编造企业数据。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewTemplate(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="关闭抽屉"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 flex-1 text-[13px]">
              {/* Controls */}
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">本次项目 / 文书名称</span>
                  <input
                    type="text"
                    value={previewProjectTitle}
                    onChange={(e) => setPreviewProjectTitle(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="font-medium text-slate-700">绑定目标客户 / 供应商档案（可选）</span>
                  <select
                    value={previewTargetProfileId}
                    onChange={(e) => setPreviewTargetProfileId(e.target.value)}
                    className="w-full px-3 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="">自动匹配对应类型现行档案</option>
                    {profiles
                      .filter((p) => p.status === '现行有效')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          [{p.kind}] {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="sm:col-span-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busyKey === `preview-${previewTemplate.id}`}
                    onClick={() =>
                      void runTemplatePreview(previewTemplate, previewProjectTitle, previewTargetProfileId)
                    }
                    className="px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyKey === `preview-${previewTemplate.id}` ? '正在填充...' : '重新按当前档案试填'}
                  </button>
                </div>
              </div>

              {previewData && (
                <>
                  {/* Provenance Breakdown */}
                  <div className="space-y-2">
                    <h4 className="font-semibold text-slate-900">各槽位数据来源与防幻觉校验</h4>
                    <div className="space-y-2">
                      {previewData.slots.map((s) => {
                        const meta = SOURCE_TYPE_META[s.sourceType];
                        return (
                          <div key={s.key} className="border border-slate-200 rounded-md p-3 space-y-1 bg-white">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-medium text-slate-900">{s.label}</span>
                              <span className={`px-2 py-0.5 border rounded ${meta.className}`}>{meta.label}</span>
                            </div>
                            <div className="text-slate-600">溯源依据：{s.provenance}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Rendered Document Preview */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="font-semibold text-slate-900">完整成稿骨架预览</h4>
                      <button
                        type="button"
                        onClick={downloadPreviewMarkdown}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        导出 Markdown 稿件
                      </button>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-4 whitespace-pre-wrap leading-relaxed text-slate-800">
                      {previewData.renderedDocument}
                    </div>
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
