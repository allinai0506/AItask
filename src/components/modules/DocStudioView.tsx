import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileCheck2,
  FilePenLine,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import {
  DocComplianceReview,
  DocDraftGenerationMode,
  DocDraftStatus,
  DocFindingDisposition,
  DocGeneratedDraft,
  DocRiskLevel,
  DocStudioOverview,
  KnowledgeBusinessProfile,
  KnowledgeDocTemplate,
  KnowledgeReviewRule,
  KnowledgeRuleScenario,
} from '../../types/domain';
import { NativeDialog } from '../shared/NativeDialog';

type StudioTab = 'review' | 'draft';

const SCENARIOS: KnowledgeRuleScenario[] = [
  '采购合同',
  '销售合同',
  'EPC工程合同',
  '招标文件核查',
  '标书合规检查',
  '通用文书',
];

const RISK_STYLE: Record<DocRiskLevel, string> = {
  高风险: 'text-rose-700 bg-rose-50 border-rose-200',
  中风险: 'text-amber-800 bg-amber-50 border-amber-200',
  低风险: 'text-blue-700 bg-blue-50 border-blue-200',
  合规通过: 'text-emerald-700 bg-emerald-50 border-emerald-200',
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('文件读取失败，请重新选择'));
    reader.readAsDataURL(file);
  });
}

function downloadMarkdownFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function DocStudioView() {
  const navigate = useAppStore((s) => s.navigate);
  const users = useAppStore((s) => s.users);
  const projects = useAppStore((s) => s.projects);

  const [activeTab, setActiveTab] = useState<StudioTab>('review');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [overview, setOverview] = useState<DocStudioOverview | null>(null);
  const [reviews, setReviews] = useState<DocComplianceReview[]>([]);
  const [drafts, setDrafts] = useState<DocGeneratedDraft[]>([]);
  const [rules, setRules] = useState<KnowledgeReviewRule[]>([]);
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>([]);
  const [profiles, setProfiles] = useState<KnowledgeBusinessProfile[]>([]);

  // Active selected review & draft
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');
  const [editingTitle, setEditingTitle] = useState('');
  const [editingDirty, setEditingDirty] = useState(false);

  // Modal: New Compliance Review
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [revScenario, setRevScenario] = useState<KnowledgeRuleScenario>('采购合同');
  const [revTitle, setRevTitle] = useState('');
  const [revText, setRevText] = useState('');
  const [revFile, setRevFile] = useState<{ name: string; base64: string } | null>(null);

  // Modal: Convert Review to Rectification Todo (Seven Elements aware)
  const [todoModalOpen, setTodoModalOpen] = useState(false);
  const [todoOwnerId, setTodoOwnerId] = useState('');
  const [todoProjectId, setTodoProjectId] = useState('');
  const [todoStartDate, setTodoStartDate] = useState('');
  const [todoDueDate, setTodoDueDate] = useState('');

  // Modal: Generate Document Draft
  const [draftModalOpen, setDraftModalOpen] = useState(false);
  const [genTemplateId, setGenTemplateId] = useState('');
  const [genProjectTitle, setGenProjectTitle] = useState('');
  const [genTargetProfileId, setGenTargetProfileId] = useState('');
  const [genRequirements, setGenRequirements] = useState('');
  const [genReqFile, setGenReqFile] = useState<{ name: string; base64: string } | null>(null);
  const [genMode, setGenMode] = useState<DocDraftGenerationMode>('zero_hallucination_only');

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
      const [ov, revResp, drfResp, ruleResp, tplResp, profResp] = await Promise.all([
        apiRequest<DocStudioOverview>('/doc-studio/overview'),
        apiRequest<{ reviews: DocComplianceReview[] }>('/doc-studio/reviews'),
        apiRequest<{ drafts: DocGeneratedDraft[] }>('/doc-studio/drafts'),
        apiRequest<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=false'),
        apiRequest<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false'),
        apiRequest<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=false'),
      ]);
      setOverview(ov);
      const revList = revResp.reviews || [];
      const drfList = drfResp.drafts || [];
      setReviews(revList);
      setDrafts(drfList);
      setRules((ruleResp.rules || []).filter((r) => r.status === '已启用'));
      setTemplates(tplResp.templates || []);
      setProfiles(profResp.profiles || []);

      if (tplResp.templates?.length && !genTemplateId) {
        setGenTemplateId(tplResp.templates[0].id);
      }
      setSelectedReviewId((prev) => (prev && revList.some((r) => r.id === prev) ? prev : revList[0]?.id || null));
      setSelectedDraftId((prev) => (prev && drfList.some((d) => d.id === prev) ? prev : drfList[0]?.id || null));
    } catch (err) {
      if (!opts?.silent) showError(err);
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [genTemplateId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRefreshOnModuleReactivated(() => {
    void loadAll({ silent: true });
  });

  const activeReview = reviews.find((r) => r.id === selectedReviewId) || null;
  const activeDraft = drafts.find((d) => d.id === selectedDraftId) || null;

  useEffect(() => {
    if (activeDraft) {
      setEditingTitle(activeDraft.title);
      setEditingContent(activeDraft.renderedContent);
      setEditingDirty(false);
    }
  }, [activeDraft?.id, activeDraft?.updatedAt]);

  const activeScenarioRuleCount = rules.filter(
    (r) => r.scenario === revScenario || r.scenario === '通用文书'
  ).length;

  const handleReviewFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await readFileAsBase64(file);
      setRevFile({ name: file.name, base64 });
      if (!revTitle.trim()) setRevTitle(file.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      showError(err);
    }
  };

  const handleRunReview = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('run-review');
    setNotice(null);
    try {
      const created = await apiRequest<DocComplianceReview>('/doc-studio/reviews/run', {
        method: 'POST',
        body: {
          scenario: revScenario,
          title: revTitle.trim(),
          sourceText: revFile ? undefined : revText,
          fileName: revFile?.name,
          fileBase64: revFile?.base64,
        },
      });
      setReviewModalOpen(false);
      setRevTitle('');
      setRevText('');
      setRevFile(null);
      await loadAll();
      setSelectedReviewId(created.id);
      setActiveTab('review');
      showSuccess(`合规审查已完成：《${created.title}》综合评级「${created.riskLevel}」，共检出 ${created.findings.length} 项关注点`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleFindingDisposition = async (
    reviewId: string,
    findingId: string,
    disposition: DocFindingDisposition
  ) => {
    setBusyKey(`disp-${findingId}`);
    setNotice(null);
    try {
      await apiRequest<DocComplianceReview>(
        `/doc-studio/reviews/${encodeURIComponent(reviewId)}/findings/${encodeURIComponent(findingId)}`,
        {
          method: 'PATCH',
          body: { disposition },
        }
      );
      await loadAll();
      showSuccess(`已将条款处置状态更新为「${disposition}」`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showSuccess(`已复制${label}到剪贴板`);
    } catch {
      showError(new Error('剪贴板复制失败，请手动选中复制'));
    }
  };

  const exportReviewReport = (review: DocComplianceReview) => {
    const lines: string[] = [
      `# 合规审查意见书：${review.title}`,
      '',
      `- 审查场景：${review.scenario}`,
      `- 综合风险等级：${review.riskLevel}`,
      `- 审查时间：${review.createdAt}`,
      `- 发起人：${review.createdBy}`,
      '',
      `## 一、总体审查结论`,
      review.summary,
      '',
    ];
    if (review.matchedProfiles.length > 0) {
      lines.push(`## 二、自动识别的业务对象与踩坑提醒`);
      for (const p of review.matchedProfiles) {
        lines.push(`- **${p.name}**（${p.kind} · 文中称呼：${p.matchedAlias}）：${p.pitfalls || '无特殊提醒'}`);
      }
      lines.push('');
    }
    lines.push(`## 三、逐条风险发现与标准改写建议（共 ${review.findings.length} 项）`);
    review.findings.forEach((f, idx) => {
      lines.push(`### ${idx + 1}. [${f.severity}] ${f.ruleTitle}（${f.disposition}）`);
      lines.push(`- **原文摘录**：${f.quote}`);
      lines.push(`- **风险分析**：${f.riskAnalysis}`);
      if (f.suggestedRewrite) lines.push(`- **标准改写建议**：${f.suggestedRewrite}`);
      if (f.policyRef) lines.push(`- **依据制度**：${f.policyRef}`);
      lines.push('');
    });
    downloadMarkdownFile(`${review.title}-合规审查意见书.md`, lines.join('\n'));
  };

  const handleCreateRectificationTodo = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeReview) return;
    setBusyKey('create-todo');
    setNotice(null);
    try {
      const res = await apiRequest<{
        sevenElementsComplete: boolean;
        missingFields: string[];
      }>(`/doc-studio/reviews/${encodeURIComponent(activeReview.id)}/create-todo`, {
        method: 'POST',
        body: {
          ownerId: todoOwnerId || undefined,
          projectId: todoProjectId || undefined,
          startDate: todoStartDate || undefined,
          dueDate: todoDueDate || undefined,
        },
      });
      setTodoModalOpen(false);
      await loadAll();
      showSuccess(
        res.sevenElementsComplete
          ? '已核验七要素并正式创建合规整改任务，可在「任务管理」中追踪进度'
          : `已严格按七要素门禁暂存为「待确认」整改任务（尚缺：${res.missingFields.join('、')}），请到任务管理补齐确认后启动`
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReqFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const base64 = await readFileAsBase64(file);
      setGenReqFile({ name: file.name, base64 });
    } catch (err) {
      showError(err);
    }
  };

  const handleGenerateDraft = async (e: FormEvent) => {
    e.preventDefault();
    setBusyKey('gen-draft');
    setNotice(null);
    try {
      const created = await apiRequest<DocGeneratedDraft>('/doc-studio/drafts/generate', {
        method: 'POST',
        body: {
          templateId: genTemplateId,
          projectTitle: genProjectTitle.trim(),
          targetProfileId: genTargetProfileId || undefined,
          requirementsText: genRequirements.trim(),
          requirementsFileName: genReqFile?.name,
          requirementsFileBase64: genReqFile?.base64,
          mode: genMode,
        },
      });
      setDraftModalOpen(false);
      setGenProjectTitle('');
      setGenRequirements('');
      setGenReqFile(null);
      await loadAll();
      setSelectedDraftId(created.id);
      setActiveTab('draft');
      showSuccess(
        created.generationMode === 'ai_assisted'
          ? `已完成零幻觉台账直填与智能定向起草：《${created.title}》，请复核定稿`
          : `已完成零幻觉台账直填底稿：《${created.title}》，可直接在线编辑完善`
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveDraft = async (nextStatus?: DocDraftStatus) => {
    if (!activeDraft) return;
    setBusyKey('save-draft');
    setNotice(null);
    try {
      await apiRequest<DocGeneratedDraft>(`/doc-studio/drafts/${encodeURIComponent(activeDraft.id)}`, {
        method: 'PATCH',
        body: {
          title: editingTitle.trim() || activeDraft.title,
          renderedContent: editingContent,
          status: nextStatus,
        },
      });
      setEditingDirty(false);
      await loadAll();
      showSuccess(nextStatus ? `文书已保存并标记为「${nextStatus}」` : '文书修订内容已保存');
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendDraftToReview = async () => {
    if (!activeDraft) return;
    const scenario: KnowledgeRuleScenario =
      activeDraft.docType === '投标文件'
        ? '标书合规检查'
        : activeDraft.docType === '招标文件'
          ? '招标文件核查'
          : activeDraft.docType === '标准合同'
            ? '采购合同'
            : '通用文书';

    setBusyKey('draft-to-review');
    setNotice(null);
    try {
      const review = await apiRequest<DocComplianceReview>('/doc-studio/reviews/run', {
        method: 'POST',
        body: {
          title: `${editingTitle || activeDraft.title}（成稿送审）`,
          scenario,
          sourceText: editingContent,
          sourceDraftId: activeDraft.id,
        },
      });
      await loadAll();
      setSelectedReviewId(review.id);
      setActiveTab('review');
      showSuccess(`文书已一键送审完成：综合评级「${review.riskLevel}」，共检出 ${review.findings.length} 项关注点`);
    } catch (err) {
      showError(err);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header + Summary Metrics */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-5 h-5 text-blue-600 shrink-0" />
              <h2 className="text-lg font-semibold text-slate-900">智能合规审查与文书生成工作台</h2>
            </div>
            <p className="text-[13px] text-slate-600">
              直接调用企业知识库中的现行制度、业务档案踩坑提醒、自然语言审查红线与零幻觉填槽模板，闭环完成「查合同 / 查招标 / 写标书 / 发起整改」。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('knowledge')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
            >
              管理规则与模板库
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-4">
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">累计合规审查报告</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.totalReviews ?? 0}
              </span>
              <span className="text-[13px] text-rose-700">
                其中高风险 {overview?.highRiskReviews ?? 0} 份
              </span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">待处置红线必拦项</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-rose-700 tabular-nums">
                {overview?.pendingRedlineFindings ?? 0}
              </span>
              <span className="text-[13px] text-slate-500">条待改写或确认</span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">已启用审查规则库</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">{rules.length}</span>
              <span className="text-[13px] text-slate-500">条实时生效</span>
            </div>
          </div>
          <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
            <div className="text-[13px] text-slate-600">已生成标书/文书稿件</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold text-slate-900 tabular-nums">
                {overview?.totalDrafts ?? 0}
              </span>
              <span className="text-[13px] text-emerald-700">
                已定稿 {overview?.finalizedDrafts ?? 0} 份
              </span>
            </div>
          </div>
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

      {/* Main Two-Pillar Studio Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 pr-4">
          <div className="flex flex-wrap" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'review'}
              onClick={() => setActiveTab('review')}
              className={`inline-flex items-center gap-2 px-5 py-3 text-[13px] font-medium border-b-2 transition-colors cursor-pointer ${
                activeTab === 'review'
                  ? 'border-blue-600 text-blue-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
              }`}
            >
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>智能合规审查（合同 / 招标 / 标书）</span>
              <span className="text-slate-500 tabular-nums">({reviews.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'draft'}
              onClick={() => setActiveTab('draft')}
              className={`inline-flex items-center gap-2 px-5 py-3 text-[13px] font-medium border-b-2 transition-colors cursor-pointer ${
                activeTab === 'draft'
                  ? 'border-blue-600 text-blue-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
              }`}
            >
              <FilePenLine className="w-4 h-4 shrink-0" />
              <span>智能文书与标书生成（零幻觉填槽）</span>
              <span className="text-slate-500 tabular-nums">({drafts.length})</span>
            </button>
          </div>

          <div className="py-2 flex items-center gap-2">
            {activeTab === 'review' ? (
              <button
                type="button"
                onClick={() => setReviewModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                上传合同 / 标书发起审查
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setDraftModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                新建标书 / 文书生成
              </button>
            )}
          </div>
        </div>

        {/* ==================== TAB 1: COMPLIANCE REVIEW WORKSPACE ==================== */}
        {activeTab === 'review' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[520px]">
            {/* Left Sidebar: Review History */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 p-4 space-y-2.5">
              <div className="text-[13px] font-medium text-slate-700">历史合规审查记录</div>
              {reviews.length === 0 ? (
                <div className="text-[13px] text-slate-500 py-8 text-center border border-dashed border-slate-300 rounded-md bg-white">
                  暂无审查记录，点击右上角上传合同或招标文件即可开始。
                </div>
              ) : (
                <div className="space-y-2">
                  {reviews.map((rev) => {
                    const selected = rev.id === selectedReviewId;
                    const redlineCount = rev.findings.filter((f) => f.severity === '红线必拦').length;
                    return (
                      <button
                        key={rev.id}
                        type="button"
                        onClick={() => setSelectedReviewId(rev.id)}
                        className={`w-full text-left p-3.5 rounded-md border transition-colors cursor-pointer space-y-1.5 cv-auto ${
                          selected
                            ? 'bg-white border-blue-500 ring-1 ring-blue-100'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[13px] font-semibold text-slate-900 line-clamp-2">
                            {rev.title}
                          </span>
                          <span
                            className={`px-2 py-0.5 text-[13px] font-medium border rounded shrink-0 ${RISK_STYLE[rev.riskLevel]}`}
                          >
                            {rev.riskLevel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-500">
                          <span>{rev.scenario}</span>
                          <span>检出 {rev.findings.length} 项</span>
                          {redlineCount > 0 && (
                            <span className="text-rose-700 font-medium">红线 {redlineCount} 条</span>
                          )}
                        </div>
                        <div className="text-[13px] text-slate-400">
                          {rev.createdAt} · {rev.createdBy}
                          {rev.dataOrigin === 'seed_demo' ? ' · 演示示例' : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right Detail: Review Findings & Actions */}
            <div className="lg:col-span-8 p-5 space-y-4">
              {!activeReview ? (
                <div className="py-16 text-center text-[13px] text-slate-500">
                  请从左侧选择一份合规审查记录查看逐条风险分析与改写建议。
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-slate-900">{activeReview.title}</h3>
                        <span
                          className={`px-2 py-0.5 text-[13px] font-medium border rounded ${RISK_STYLE[activeReview.riskLevel]}`}
                        >
                          {activeReview.riskLevel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500">
                        <span>场景：{activeReview.scenario}</span>
                        <span>对照规则：{activeReview.appliedRuleIds.length} 条</span>
                        <span>审查时间：{activeReview.createdAt}</span>
                        {activeReview.linkedWorkItemId && (
                          <button
                            type="button"
                            onClick={() => navigate('workitems')}
                            className="text-blue-700 font-medium hover:underline cursor-pointer"
                          >
                            已关联整改任务（点击前往追踪）
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => exportReviewReport(activeReview)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        导出意见书
                      </button>
                      <button
                        type="button"
                        onClick={() => setTodoModalOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-[#21569E] rounded-md hover:bg-[#174A8D] transition-colors cursor-pointer"
                      >
                        <ClipboardCheck className="w-4 h-4" />
                        转交整改待办
                      </button>
                    </div>
                  </div>

                  {/* Overall Summary */}
                  <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-1.5">
                    <div className="text-[13px] font-semibold text-slate-900">审查总评</div>
                    <p className="text-[13px] text-slate-700 leading-relaxed">{activeReview.summary}</p>
                  </div>

                  {/* Auto-detected Business Profile Pitfalls */}
                  {activeReview.matchedProfiles.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-md p-4 space-y-2">
                      <div className="text-[13px] font-semibold text-amber-900">
                        自动识别到的客户/供应商档案与历史踩坑预警
                      </div>
                      <div className="space-y-1.5 text-[13px] text-amber-900">
                        {activeReview.matchedProfiles.map((mp) => (
                          <div key={mp.profileId}>
                            <span className="font-semibold">{mp.name}</span>
                            <span className="text-amber-800">（{mp.kind} · 文中称呼「{mp.matchedAlias}」）：</span>
                            <span>{mp.pitfalls || '档案暂无历史踩坑记录'}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Findings List */}
                  <div className="space-y-3">
                    <div className="text-[13px] font-semibold text-slate-900">
                      逐条风险清单与标准改写建议（共 {activeReview.findings.length} 项）
                    </div>
                    {activeReview.findings.length === 0 ? (
                      <div className="p-6 text-center text-[13px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md">
                        未发现违反当前已启用红线规则的条款。
                      </div>
                    ) : (
                      activeReview.findings.map((finding, idx) => {
                        const sevClass =
                          finding.severity === '红线必拦'
                            ? 'text-rose-700 bg-rose-50 border-rose-200'
                            : finding.severity === '高风险提示'
                              ? 'text-amber-800 bg-amber-50 border-amber-200'
                              : 'text-blue-700 bg-blue-50 border-blue-200';
                        const isResolved = finding.disposition !== '待处理';
                        return (
                          <div
                            key={finding.id}
                            className={`border rounded-md p-4 space-y-2.5 cv-auto ${
                              isResolved ? 'border-slate-200 bg-slate-50/70' : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`px-2 py-0.5 text-[13px] font-medium border rounded ${sevClass}`}>
                                  {finding.severity}
                                </span>
                                <h4 className="text-[14px] font-semibold text-slate-900">
                                  {idx + 1}. {finding.ruleTitle}
                                </h4>
                                <span
                                  className={`text-[13px] font-medium ${
                                    finding.disposition === '已采纳改写'
                                      ? 'text-emerald-700'
                                      : finding.disposition === '已忽略说明'
                                        ? 'text-slate-500'
                                        : 'text-amber-700'
                                  }`}
                                >
                                  [{finding.disposition}]
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5">
                                {finding.disposition !== '已采纳改写' && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `disp-${finding.id}`}
                                    onClick={() =>
                                      void handleFindingDisposition(activeReview.id, finding.id, '已采纳改写')
                                    }
                                    className="px-2.5 py-1 text-[13px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded hover:bg-emerald-100 transition-colors cursor-pointer"
                                  >
                                    标记已采纳
                                  </button>
                                )}
                                {finding.disposition !== '已忽略说明' && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `disp-${finding.id}`}
                                    onClick={() =>
                                      void handleFindingDisposition(activeReview.id, finding.id, '已忽略说明')
                                    }
                                    className="px-2.5 py-1 text-[13px] text-slate-600 bg-white border border-slate-300 rounded hover:bg-slate-50 transition-colors cursor-pointer"
                                  >
                                    暂忽略
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="bg-slate-50 border-l-2 border-slate-400 pl-3 py-1.5 text-[13px] text-slate-700">
                              <span className="font-medium text-slate-900">原文定位：</span>
                              {finding.quote}
                            </div>

                            <div className="text-[13px] text-slate-800 leading-relaxed">
                              <span className="font-medium text-slate-900">风险分析：</span>
                              {finding.riskAnalysis}
                            </div>

                            {finding.suggestedRewrite && (
                              <div className="bg-blue-50/70 border border-blue-200 rounded-md p-3 space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[13px] font-semibold text-blue-900">标准改写建议条款</span>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyText(finding.suggestedRewrite, '改写条款')}
                                    className="inline-flex items-center gap-1 text-[13px] text-blue-700 hover:underline cursor-pointer"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                    复制条款
                                  </button>
                                </div>
                                <p className="text-[13px] text-slate-800 leading-relaxed">
                                  {finding.suggestedRewrite}
                                </p>
                              </div>
                            )}

                            {finding.policyRef && (
                              <div className="text-[13px] text-slate-500">依据制度：{finding.policyRef}</div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB 2: SMART DRAFTING WORKSPACE ==================== */}
        {activeTab === 'draft' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[520px]">
            {/* Left Sidebar: Draft List */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 p-4 space-y-2.5">
              <div className="text-[13px] font-medium text-slate-700">已生成标书与文书底稿</div>
              {drafts.length === 0 ? (
                <div className="text-[13px] text-slate-500 py-8 text-center border border-dashed border-slate-300 rounded-md bg-white">
                  暂无文书底稿，点击右上角选择标准模板即可生成。
                </div>
              ) : (
                <div className="space-y-2">
                  {drafts.map((drf) => {
                    const selected = drf.id === selectedDraftId;
                    return (
                      <button
                        key={drf.id}
                        type="button"
                        onClick={() => setSelectedDraftId(drf.id)}
                        className={`w-full text-left p-3.5 rounded-md border transition-colors cursor-pointer space-y-1.5 cv-auto ${
                          selected
                            ? 'bg-white border-blue-500 ring-1 ring-blue-100'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[13px] font-semibold text-slate-900 line-clamp-2">
                            {drf.title}
                          </span>
                          <span
                            className={`text-[13px] font-medium shrink-0 ${
                              drf.status === '已定稿'
                                ? 'text-emerald-700'
                                : drf.status === '已送审'
                                  ? 'text-blue-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {drf.status}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 text-[13px] text-slate-500">
                          <span>{drf.docType}</span>
                          <span>
                            {drf.generationMode === 'ai_assisted' ? '零幻觉直填 + 智能起草' : '纯零幻觉台账直填'}
                          </span>
                        </div>
                        <div className="text-[13px] text-slate-400">
                          {drf.updatedAt} · {drf.createdBy}
                          {drf.dataOrigin === 'seed_demo' ? ' · 演示示例' : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right Detail: Slot Provenance + Live Editor + One-Click Review */}
            <div className="lg:col-span-8 p-5 space-y-4">
              {!activeDraft ? (
                <div className="py-16 text-center text-[13px] text-slate-500">
                  请从左侧选择一份文书底稿，或点击右上角「新建标书 / 文书生成」。
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200">
                    <div className="space-y-1 flex-1 min-w-[240px]">
                      <input
                        type="text"
                        aria-label="文书标题"
                        value={editingTitle}
                        onChange={(e) => {
                          setEditingTitle(e.target.value);
                          setEditingDirty(true);
                        }}
                        className="w-full text-base font-semibold text-slate-900 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-500 focus:outline-none pb-0.5"
                      />
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500">
                        <span>类型：{activeDraft.docType}</span>
                        <span>母版：{activeDraft.templateName}</span>
                        {activeDraft.targetProfileName && <span>面向对象：{activeDraft.targetProfileName}</span>}
                        <span className="font-medium text-slate-700">状态：{activeDraft.status}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyKey === 'save-draft'}
                        onClick={() => void handleSaveDraft()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-4 h-4" />
                        {editingDirty ? '保存修订*' : '保存'}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey === 'draft-to-review'}
                        onClick={() => void handleSendDraftToReview()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-4 h-4" />
                        {busyKey === 'draft-to-review' ? '送审分析中...' : '一键送审合规检查'}
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadMarkdownFile(`${editingTitle || activeDraft.title}.md`, editingContent)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        导出文书
                      </button>
                      {activeDraft.status !== '已定稿' && (
                        <button
                          type="button"
                          disabled={busyKey === 'save-draft'}
                          onClick={() => void handleSaveDraft('已定稿')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          确认定稿
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Slot Provenance Strip */}
                  {activeDraft.slots.length > 0 && (
                    <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 space-y-2">
                      <div className="text-[13px] font-semibold text-slate-900">
                        防幻觉数据溯源校验（{activeDraft.slots.filter((s) => s.zeroHallucination).length}/{activeDraft.slots.length} 个槽位来自真实台账或人工锁定）
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {activeDraft.slots.map((slot) => (
                          <div
                            key={slot.key}
                            className="bg-white border border-slate-200 rounded px-3 py-2 text-[13px] space-y-0.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-slate-900">{slot.label}</span>
                              <span
                                className={
                                  slot.zeroHallucination
                                    ? 'text-emerald-700 font-medium'
                                    : 'text-amber-800 font-medium'
                                }
                              >
                                {slot.zeroHallucination ? '零幻觉直填' : '智能起草区'}
                              </span>
                            </div>
                            <div className="text-slate-500">{slot.provenance}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Editable Markdown Document Body */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="doc-draft-editor" className="text-[13px] font-semibold text-slate-900">
                        文书正文（可直接在线修改润色）
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleCopyText(editingContent, '文书全文')}
                        className="inline-flex items-center gap-1 text-[13px] text-blue-700 hover:underline cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        复制全文
                      </button>
                    </div>
                    <textarea
                      id="doc-draft-editor"
                      rows={16}
                      value={editingContent}
                      onChange={(e) => {
                        setEditingContent(e.target.value);
                        setEditingDirty(true);
                      }}
                      className="w-full p-4 text-[13px] text-slate-900 border border-slate-300 rounded-md bg-white leading-relaxed focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ==================== MODAL 1: LAUNCH COMPLIANCE REVIEW ==================== */}
      <NativeDialog
        open={reviewModalOpen}
        onClose={() => setReviewModalOpen(false)}
        ariaLabel="发起智能合规审查"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleRunReview} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">上传合同 / 招标文件 / 标书发起合规审查</h3>
            <button
              type="button"
              onClick={() => setReviewModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
            <div className="bg-blue-50 border border-blue-200 rounded-md px-3.5 py-2.5 text-slate-700">
              系统将自动加载「{revScenario}」及通用场景下的 <strong className="text-blue-800">{activeScenarioRuleCount} 条现行启用规则</strong>、企业现行有效制度，并自动识别正文中涉及的客户/供应商历史踩坑提醒。若服务端尚未配置大模型密钥，将如实提示配置要求，绝不伪造审查结论。
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">审查场景 *</span>
                <select
                  value={revScenario}
                  onChange={(e) => setRevScenario(e.target.value as KnowledgeRuleScenario)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {SCENARIOS.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">审查文件标题</span>
                <input
                  type="text"
                  value={revTitle}
                  onChange={(e) => setRevTitle(e.target.value)}
                  placeholder="例如：华东园区逆变器采购合同（二审稿）"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-slate-700 block">上传本地合同/标书文档（支持 .docx / .pdf / .txt / .md）</span>
              <input
                type="file"
                accept=".docx,.pdf,.txt,.md"
                onChange={handleReviewFileChange}
                className="block w-full text-[13px] text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50"
              />
              {revFile && <div className="text-emerald-700">已选择文件：{revFile.name}</div>}
            </div>

            {!revFile && (
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">或直接粘贴合同/招标/标书正文（至少 20 字）*</span>
                <textarea
                  rows={7}
                  required
                  value={revText}
                  onChange={(e) => setRevText(e.target.value)}
                  placeholder="粘贴合同条款，例如付款节点、质保期、违约金上限、争议管辖条款等..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md leading-relaxed"
                />
              </label>
            )}
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setReviewModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'run-review'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              {busyKey === 'run-review' ? '正在逐条对照审查...' : '开始智能合规审查'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 2: CONVERT REVIEW TO RECTIFICATION TODO ==================== */}
      <NativeDialog
        open={todoModalOpen}
        onClose={() => setTodoModalOpen(false)}
        ariaLabel="转交合规整改待办任务"
        className="max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleCreateRectificationTodo} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">转交合规整改待办（严格七要素门禁）</h3>
            <button
              type="button"
              onClick={() => setTodoModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-3.5 text-[13px]">
            <p className="text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5">
              填齐责任人、归属项目与起止日期将直接创建正式「待开始」任务；若暂未确定，留空提交将按企业规范暂存为「待确认」任务，绝不擅自编造默认责任人或截止日期。
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">整改责任人（可选）</span>
                <select
                  value={todoOwnerId}
                  onChange={(e) => setTodoOwnerId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">暂未确定（暂存待确认）</option>
                  {users
                    .filter((u) => u.active)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}（{u.title}）
                      </option>
                    ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">关联项目（可选）</span>
                <select
                  value={todoProjectId}
                  onChange={(e) => setTodoProjectId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">暂未关联（暂存待确认）</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">计划开始日期（可选）</span>
                <input
                  type="date"
                  value={todoStartDate}
                  onChange={(e) => setTodoStartDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">整改截止日期（可选）</span>
                <input
                  type="date"
                  value={todoDueDate}
                  onChange={(e) => setTodoDueDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setTodoModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'create-todo'}
              className="px-4 py-2 text-[13px] font-medium text-white bg-[#21569E] rounded-md hover:bg-[#174A8D] cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'create-todo' ? '创建中...' : '确认转交整改待办'}
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* ==================== MODAL 3: GENERATE DOCUMENT DRAFT ==================== */}
      <NativeDialog
        open={draftModalOpen}
        onClose={() => setDraftModalOpen(false)}
        ariaLabel="新建标书或文书生成"
        className="max-w-2xl rounded-lg border border-slate-200 bg-white shadow-xl p-0"
      >
        <form onSubmit={handleGenerateDraft} className="flex flex-col max-h-[85dvh]">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-base font-semibold text-slate-900">新建标书 / 招标 / 合同文书生成</h3>
            <button
              type="button"
              onClick={() => setDraftModalOpen(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="关闭弹窗"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-5 overflow-y-auto space-y-4 text-[13px]">
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">选择标准文书模板 *</span>
              <select
                required
                value={genTemplateId}
                onChange={(e) => setGenTemplateId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    [{t.docType}] {t.name}（{t.version} · {t.slots.length} 个槽位）
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">本次项目 / 文书名称 *</span>
                <input
                  type="text"
                  required
                  value={genProjectTitle}
                  onChange={(e) => setGenProjectTitle(e.target.value)}
                  placeholder="例如：2026年江苏工业园15MW分布式光伏EPC项目"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </label>
              <label className="space-y-1 block">
                <span className="font-medium text-slate-700">绑定目标客户 / 供应商档案（可选）</span>
                <select
                  value={genTargetProfileId}
                  onChange={(e) => setGenTargetProfileId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">自动匹配对应类型现行档案</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.kind}] {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="space-y-2">
              <span className="font-medium text-slate-700 block">生成模式</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setGenMode('zero_hallucination_only')}
                  className={`text-left p-3 rounded-md border transition-colors cursor-pointer space-y-1 ${
                    genMode === 'zero_hallucination_only'
                      ? 'border-blue-600 bg-blue-50/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                    <Layers className="w-4 h-4 text-emerald-600" />
                    纯零幻觉台账直填底稿
                  </div>
                  <div className="text-slate-600">
                    不调用大模型，秒级将企业真实资质、业绩与现行范本原样直填落库，适合人工快速定稿。
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setGenMode('ai_assisted')}
                  className={`text-left p-3 rounded-md border transition-colors cursor-pointer space-y-1 ${
                    genMode === 'ai_assisted'
                      ? 'border-blue-600 bg-blue-50/70'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                    <Sparkles className="w-4 h-4 text-blue-600" />
                    零幻觉直填 + 智能定向起草
                  </div>
                  <div className="text-slate-600">
                    事实数据仍由程序原样锁定，仅由大模型结合下方招标要求定向撰写方案章节（需配置模型密钥）。
                  </div>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="font-medium text-slate-700 block">上传招标文件 / 需求说明附件（可选，.docx / .pdf / .txt）</span>
              <input
                type="file"
                accept=".docx,.pdf,.txt,.md"
                onChange={handleReqFileChange}
                className="block w-full text-[13px] text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:bg-slate-50"
              />
              {genReqFile && <div className="text-emerald-700">已附加需求文件：{genReqFile.name}</div>}
            </div>

            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">本次项目关键要求 / 评分重点（可选）</span>
              <textarea
                rows={4}
                value={genRequirements}
                onChange={(e) => setGenRequirements(e.target.value)}
                placeholder="例如：要求工期 90 天内并网，重点强调屋顶防渗漏工艺与本地化运维响应时效..."
                className="w-full px-3 py-2 border border-slate-300 rounded-md leading-relaxed"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 bg-slate-50">
            <button
              type="button"
              onClick={() => setDraftModalOpen(false)}
              className="px-4 py-2 text-[13px] text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyKey === 'gen-draft'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-4 h-4" />
              {busyKey === 'gen-draft' ? '正在生成底稿...' : '生成并进入编辑'}
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}
