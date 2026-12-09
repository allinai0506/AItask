import { ClipboardCheck, Copy, Download, FileCheck2, FilePenLine, Loader2, Plus, RefreshCw, Save, Send, ShieldAlert, Sparkles } from 'lucide-react';
import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  DocComplianceReview, DocDraftGenerationMode, DocDraftStatus, DocFindingDisposition,
  DocGeneratedDraft, DocRiskLevel, DocStudioOverview, KnowledgeBusinessProfile,
  KnowledgeDocTemplate, KnowledgeReviewRule, KnowledgeRuleScenario,
} from '../../types/domain';
import { getContractReviewSamples, getDocDraftSamples } from '../../utils/demoSampleLibrary';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { DemoSampleBar } from '../shared/DemoSampleBar';
import { NativeDialog } from '../shared/NativeDialog';
import { btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, NoticeBar, SectionHeader, selectCls, TabStrip } from '../shared/ui';

const SCENARIOS: KnowledgeRuleScenario[] = ['采购合同', '销售合同', 'EPC工程合同', '招标文件核查', '标书合规检查', '通用文书'];
const RISK_STYLE: Record<DocRiskLevel, string> = {
  高风险: 'text-rose-700 bg-rose-50 border-rose-200',
  中风险: 'text-amber-800 bg-amber-50 border-amber-200',
  低风险: 'text-blue-700 bg-blue-50 border-blue-200',
  合规通过: 'text-emerald-700 bg-emerald-50 border-emerald-200',
};

const readFileAsBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = typeof r.result === 'string' ? r.result : '';
      resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);
    };
    r.onerror = () => reject(new Error('文件读取失败，请重新选择'));
    r.readAsDataURL(file);
  });

const downloadMd = (filename: string, content: string) => {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

export function DocStudioView() {
  const navigate = useAppStore((s) => s.navigate);
  const users = useAppStore((s) => s.users);
  const projects = useAppStore((s) => s.projects);

  const initOv = peekApiCache<DocStudioOverview>('/doc-studio/overview');
  const initRev = peekApiCache<{ reviews: DocComplianceReview[] }>('/doc-studio/reviews');
  const initDrf = peekApiCache<{ drafts: DocGeneratedDraft[] }>('/doc-studio/drafts');
  const initRul = peekApiCache<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=false');
  const initTpl = peekApiCache<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false');
  const initProf = peekApiCache<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=false');
  const hasWarmInit = Boolean(initOv && initRev && initDrf);

  const [activeTab, setActiveTab] = useState<'review' | 'draft'>('review');
  const [loading, setLoading] = useState(!hasWarmInit);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [overview, setOverview] = useState<DocStudioOverview | null>(() => initOv);
  const [reviews, setReviews] = useState<DocComplianceReview[]>(() => initRev?.reviews || []);
  const [drafts, setDrafts] = useState<DocGeneratedDraft[]>(() => initDrf?.drafts || []);
  const [rules, setRules] = useState<KnowledgeReviewRule[]>(() =>
    (initRul?.rules || []).filter((r) => r.status === '已启用')
  );
  const [templates, setTemplates] = useState<KnowledgeDocTemplate[]>(() => initTpl?.templates || []);
  const [profiles, setProfiles] = useState<KnowledgeBusinessProfile[]>(() => initProf?.profiles || []);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(() => initRev?.reviews?.[0]?.id || null);
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(() => initDrf?.drafts?.[0]?.id || null);
  const [editingTitle, setEditingTitle] = useState('');
  const [editingContent, setEditingContent] = useState('');
  const [editingDirty, setEditingDirty] = useState(false);

  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [revScenario, setRevScenario] = useState<KnowledgeRuleScenario>('采购合同');
  const [revTitle, setRevTitle] = useState('');
  const [revText, setRevText] = useState('');
  const [revFile, setRevFile] = useState<{ name: string; base64: string } | null>(null);

  const [todoOpen, setTodoOpen] = useState(false);
  const [todoErr, setTodoErr] = useState<string | null>(null);
  const [todoForm, setTodoForm] = useState({ ownerId: '', projectId: '', startDate: '', dueDate: '' });

  const [draftOpen, setDraftOpen] = useState(false);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  const [genForm, setGenForm] = useState({
    templateId: initTpl?.templates?.[0]?.id || '', projectTitle: '', targetProfileId: '', requirements: '', mode: 'zero_hallucination_only' as DocDraftGenerationMode,
  });
  const [genFile, setGenFile] = useState<{ name: string; base64: string } | null>(null);
  const contractSamples = useMemo(() => getContractReviewSamples(), []);
  const draftSamples = useMemo(() => getDocDraftSamples(), []);

  const showErr = (err: unknown) =>
    setNotice({ type: 'error', text: err instanceof ApiRequestError || err instanceof Error ? err.message : '操作失败，请稍后重试' });

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    const hasWarm = Boolean(peekApiCache('/doc-studio/overview') && peekApiCache('/doc-studio/reviews'));
    if (!opts?.silent && !hasWarm) setLoading(true);
    try {
      const [ov, rev, drf, rul, tpl, prof] = await Promise.all([
        apiRequest<DocStudioOverview>('/doc-studio/overview'),
        apiRequest<{ reviews: DocComplianceReview[] }>('/doc-studio/reviews'),
        apiRequest<{ drafts: DocGeneratedDraft[] }>('/doc-studio/drafts'),
        apiRequest<{ rules: KnowledgeReviewRule[] }>('/knowledge/rules?includeInactive=false'),
        apiRequest<{ templates: KnowledgeDocTemplate[] }>('/knowledge/templates?includeObsolete=false'),
        apiRequest<{ profiles: KnowledgeBusinessProfile[] }>('/knowledge/profiles?includeInactive=false'),
      ]);
      setOverview(ov);
      const revList = rev.reviews || [];
      const drfList = drf.drafts || [];
      setReviews(revList);
      setDrafts(drfList);
      setRules((rul.rules || []).filter((r) => r.status === '已启用'));
      setTemplates(tpl.templates || []);
      setProfiles(prof.profiles || []);
      if (tpl.templates?.length) setGenForm((prev) => (prev.templateId ? prev : { ...prev, templateId: tpl.templates[0].id }));
      setSelectedReviewId((p) => (p && revList.some((r) => r.id === p) ? p : revList[0]?.id || null));
      setSelectedDraftId((p) => (p && drfList.some((d) => d.id === p) ? p : drfList[0]?.id || null));
    } catch (err) {
      if (!opts?.silent) showErr(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll({ silent: hasWarmInit }); }, [loadAll]);
  useRefreshOnModuleReactivated(() => { void loadAll({ silent: true }); });

  const activeReview = reviews.find((r) => r.id === selectedReviewId) || null;
  const activeDraft = drafts.find((d) => d.id === selectedDraftId) || null;

  useEffect(() => {
    if (activeDraft) {
      setEditingTitle(activeDraft.title);
      setEditingContent(activeDraft.renderedContent);
      setEditingDirty(false);
    }
  }, [activeDraft?.id, activeDraft?.updatedAt]);

  const runAction = async (key: string, fn: () => Promise<void>, onError?: (msg: string) => void) => {
    setBusyKey(key);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof ApiRequestError || err instanceof Error ? err.message : '操作失败，请稍后重试';
      if (onError) onError(msg);
      else showErr(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunReview = (e: FormEvent) => {
    e.preventDefault();
    setReviewErr(null);
    void runAction(
      'run-review',
      async () => {
        const created = await apiRequest<DocComplianceReview>('/doc-studio/reviews/run', {
          method: 'POST',
          body: { scenario: revScenario, title: revTitle.trim(), sourceText: revFile ? undefined : revText, fileName: revFile?.name, fileBase64: revFile?.base64 },
        });
        setReviewOpen(false);
        setReviewErr(null);
        setRevTitle('');
        setRevText('');
        setRevFile(null);
        await loadAll();
        setSelectedReviewId(created.id);
        setActiveTab('review');
        setNotice({ type: 'success', text: `合规审查完成：《${created.title}》评级「${created.riskLevel}」，检出 ${created.findings.length} 项关注点` });
      },
      (msg) => setReviewErr(msg)
    );
  };

  const handleDisposition = (reviewId: string, findingId: string, disposition: DocFindingDisposition) =>
    void runAction(`disp-${findingId}`, async () => {
      await apiRequest(`/doc-studio/reviews/${encodeURIComponent(reviewId)}/findings/${encodeURIComponent(findingId)}`, {
        method: 'PATCH', body: { disposition },
      });
      await loadAll();
      setNotice({ type: 'success', text: `已将条款处置状态更新为「${disposition}」` });
    });

  const handleCreateTodo = (e: FormEvent) => {
    e.preventDefault();
    if (!activeReview) return;
    setTodoErr(null);
    void runAction(
      'create-todo',
      async () => {
        const res = await apiRequest<{ sevenElementsComplete: boolean; missingFields: string[] }>(
          `/doc-studio/reviews/${encodeURIComponent(activeReview.id)}/create-todo`,
          { method: 'POST', body: { ownerId: todoForm.ownerId || undefined, projectId: todoForm.projectId || undefined, startDate: todoForm.startDate || undefined, dueDate: todoForm.dueDate || undefined } }
        );
        setTodoOpen(false);
        setTodoErr(null);
        await loadAll();
        setNotice({
          type: 'success',
          text: res.sevenElementsComplete
            ? '已核验七要素并正式创建合规整改任务'
            : `已按七要素门禁暂存为「待确认」整改任务（尚缺：${res.missingFields.join('、')}）`,
        });
      },
      (msg) => setTodoErr(msg)
    );
  };

  const handleGenerateDraft = (e: FormEvent) => {
    e.preventDefault();
    setDraftErr(null);
    void runAction(
      'gen-draft',
      async () => {
        const created = await apiRequest<DocGeneratedDraft>('/doc-studio/drafts/generate', {
          method: 'POST',
          body: {
            templateId: genForm.templateId, projectTitle: genForm.projectTitle.trim(),
            targetProfileId: genForm.targetProfileId || undefined, requirementsText: genForm.requirements.trim(),
            requirementsFileName: genFile?.name, requirementsFileBase64: genFile?.base64, mode: genForm.mode,
          },
        });
        setDraftOpen(false);
        setDraftErr(null);
        setGenForm((p) => ({ ...p, projectTitle: '', requirements: '' }));
        setGenFile(null);
        await loadAll();
        setSelectedDraftId(created.id);
        setActiveTab('draft');
        setNotice({ type: 'success', text: `已生成文书底稿：《${created.title}》` });
      },
      (msg) => setDraftErr(msg)
    );
  };

  const handleSaveDraft = (status?: DocDraftStatus) => {
    if (!activeDraft) return;
    void runAction('save-draft', async () => {
      await apiRequest(`/doc-studio/drafts/${encodeURIComponent(activeDraft.id)}`, {
        method: 'PATCH', body: { title: editingTitle.trim() || activeDraft.title, renderedContent: editingContent, status },
      });
      setEditingDirty(false);
      await loadAll();
      setNotice({ type: 'success', text: status ? `文书已保存并标记为「${status}」` : '文书修订已保存' });
    });
  };

  const handleSendToReview = () => {
    if (!activeDraft) return;
    const scenario: KnowledgeRuleScenario =
      activeDraft.docType === '投标文件' ? '标书合规检查'
        : activeDraft.docType === '招标文件' ? '招标文件核查'
          : activeDraft.docType === '标准合同' ? '采购合同' : '通用文书';
    void runAction('draft-to-review', async () => {
      const rev = await apiRequest<DocComplianceReview>('/doc-studio/reviews/run', {
        method: 'POST',
        body: { title: `${editingTitle || activeDraft.title}（成稿送审）`, scenario, sourceText: editingContent, sourceDraftId: activeDraft.id },
      });
      await loadAll();
      setSelectedReviewId(rev.id); setActiveTab('review');
      setNotice({ type: 'success', text: `已送审完成：评级「${rev.riskLevel}」，检出 ${rev.findings.length} 项关注点` });
    });
  };

  const onFilePick = async (e: ChangeEvent<HTMLInputElement>, target: 'rev' | 'gen') => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const base64 = await readFileAsBase64(f);
      if (target === 'rev') {
        setRevFile({ name: f.name, base64 });
        if (!revTitle.trim()) setRevTitle(f.name.replace(/\.[^.]+$/, ''));
      } else setGenFile({ name: f.name, base64 });
    } catch (err) { showErr(err); }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        title="合同合规审查与文书起草工作台"
        subtitle="基于企业审查规则与主数据台账执行合同/标书审查与零幻觉底稿生成"
        icon={<FileCheck2 className="w-5 h-5 text-blue-700" />}
        actions={
          <>
            <button type="button" onClick={() => navigate('knowledge')} className={btnSecondary}>知识库规则 ({rules.length})</button>
            <button type="button" onClick={() => void loadAll()} className={btnSecondary}><RefreshCw className="w-4 h-4" /> 刷新</button>
            <button type="button" onClick={() => setReviewOpen(true)} className={btnPrimary}><ShieldAlert className="w-4 h-4" /> 发起合规审查</button>
            <button type="button" onClick={() => setDraftOpen(true)} className={btnSecondary}><FilePenLine className="w-4 h-4" /> 智能文书起草</button>
          </>
        }
      />

      <NoticeBar notice={notice} onClose={() => setNotice(null)} />

      <KpiStrip
        items={[
          { label: '累计合规审查', value: overview?.totalReviews ?? reviews.length },
          { label: '高风险拦截', value: overview?.highRiskReviews ?? reviews.filter((r) => r.riskLevel === '高风险').length, tone: 'text-rose-600' },
          { label: '已生成文书', value: overview?.totalDrafts ?? drafts.length, tone: 'text-blue-700' },
          { label: '生效规则 / 模板', value: `${rules.length} / ${templates.length}` },
        ]}
      />

      <TabStrip
        tabs={[
          { id: 'review' as const, label: '合同/标书合规审查', count: reviews.length },
          { id: 'draft' as const, label: '零幻觉文书起草', count: drafts.length },
        ]}
        active={activeTab}
        onChange={setActiveTab}
      />

      {loading ? (
        <Card className="p-8 text-center text-sm text-slate-500">正在加载文书与审查工作台...</Card>
      ) : activeTab === 'review' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-4 divide-y divide-slate-100 overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold text-slate-900">审查记录（{reviews.length}）</div>
            {reviews.length === 0 ? (
              <div className="p-4"><EmptyBox title="暂无审查记录" action={<button type="button" onClick={() => setReviewOpen(true)} className={btnPrimary}>发起首次审查</button>} /></div>
            ) : reviews.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSelectedReviewId(r.id)}
                className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${selectedReviewId === r.id ? 'bg-blue-50/60' : ''}`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-500">{r.scenario}</span>
                  <span className={`px-1.5 py-0.5 rounded border text-[11px] ${RISK_STYLE[r.riskLevel]}`}>{r.riskLevel}</span>
                </div>
                <div className="text-sm font-medium text-slate-900 truncate mt-1">{r.title}</div>
                <div className="text-xs text-slate-400 mt-0.5">{r.findings.length} 项发现 · {r.createdAt.slice(0, 16)}</div>
              </button>
            ))}
          </Card>

          <Card className="lg:col-span-8 p-5 space-y-4">
            {!activeReview ? (
              <EmptyBox title="请选择一条审查记录" />
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`px-2 py-0.5 rounded border font-medium ${RISK_STYLE[activeReview.riskLevel]}`}>{activeReview.riskLevel}</span>
                      <span className="text-slate-500">{activeReview.scenario} · {activeReview.createdBy}</span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-900 mt-1">{activeReview.title}</h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setTodoOpen(true)} className={btnSecondary}><ClipboardCheck className="w-4 h-4" /> 转整改任务</button>
                    <button
                      type="button"
                      onClick={() => downloadMd(`${activeReview.title}-审查意见书.md`, `# ${activeReview.title}\n\n${activeReview.summary}\n\n${activeReview.findings.map((f, i) => `## ${i + 1}. [${f.severity}] ${f.ruleTitle}\n- 原文：${f.quote}\n- 分析：${f.riskAnalysis}\n- 建议：${f.suggestedRewrite || '无'}`).join('\n\n')}`)}
                      className={btnSecondary}
                    >
                      <Download className="w-4 h-4" /> 导出意见书
                    </button>
                  </div>
                </div>
                <div className="text-[13px] text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3">{activeReview.summary}</div>
                <div className="space-y-3">
                  {activeReview.findings.map((f) => (
                    <div key={f.id} className="border border-slate-200 rounded-md p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-medium text-slate-900">[{f.severity}] {f.ruleTitle}</div>
                        <div className="flex items-center gap-1.5">
                          {(['待处理', '已采纳改写', '已忽略说明'] as DocFindingDisposition[]).map((d) => (
                            <button
                              key={d}
                              type="button"
                              disabled={busyKey === `disp-${f.id}`}
                              onClick={() => handleDisposition(activeReview.id, f.id, d)}
                              className={`px-2 py-1 text-xs rounded border cursor-pointer ${f.disposition === d ? 'bg-blue-700 text-white border-blue-700' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                            >
                              {d}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="text-xs text-slate-500">原文：{f.quote}</div>
                      <div className="text-[13px] text-slate-700">{f.riskAnalysis}</div>
                      {f.suggestedRewrite && (
                        <div className="text-xs bg-emerald-50 border border-emerald-200 rounded p-2.5 flex items-start justify-between gap-2">
                          <span className="text-emerald-900">建议改写：{f.suggestedRewrite}</span>
                          <button type="button" onClick={() => void navigator.clipboard?.writeText(f.suggestedRewrite || '')} className="text-emerald-700 shrink-0 cursor-pointer"><Copy className="w-3.5 h-3.5" /></button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-4 divide-y divide-slate-100 overflow-hidden">
            <div className="px-4 py-3 text-sm font-semibold text-slate-900">文书底稿（{drafts.length}）</div>
            {drafts.length === 0 ? (
              <div className="p-4"><EmptyBox title="暂无文书底稿" action={<button type="button" onClick={() => setDraftOpen(true)} className={btnPrimary}><Plus className="w-4 h-4" /> 生成底稿</button>} /></div>
            ) : drafts.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedDraftId(d.id)}
                className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${selectedDraftId === d.id ? 'bg-blue-50/60' : ''}`}
              >
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{d.docType}</span>
                  <span>{d.status}</span>
                </div>
                <div className="text-sm font-medium text-slate-900 truncate mt-1">{d.title}</div>
                <div className="text-xs text-slate-400 mt-0.5">{d.updatedAt.slice(0, 16)}</div>
              </button>
            ))}
          </Card>

          <Card className="lg:col-span-8 p-5 space-y-3">
            {!activeDraft ? (
              <EmptyBox title="请选择一份文书底稿" />
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input value={editingTitle} onChange={(e) => { setEditingTitle(e.target.value); setEditingDirty(true); }} className={inputCls + ' max-w-md font-semibold'} />
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busyKey === 'save-draft'} onClick={() => handleSaveDraft()} className={btnSecondary}><Save className="w-4 h-4" /> 保存{editingDirty ? '*' : ''}</button>
                    <button type="button" disabled={busyKey === 'save-draft'} onClick={() => handleSaveDraft('已定稿')} className={btnSecondary}>标记定稿</button>
                    <button type="button" disabled={busyKey === 'draft-to-review'} onClick={handleSendToReview} className={btnPrimary}><Send className="w-4 h-4" /> 一键送审</button>
                    <button type="button" onClick={() => downloadMd(`${editingTitle || activeDraft.title}.md`, editingContent)} className={btnSecondary}><Download className="w-4 h-4" /> 导出</button>
                  </div>
                </div>
                <textarea rows={18} value={editingContent} onChange={(e) => { setEditingContent(e.target.value); setEditingDirty(true); }} className={inputCls + ' font-mono text-xs leading-relaxed'} />
              </>
            )}
          </Card>
        </div>
      )}

      <NativeDialog
        open={reviewOpen}
        onClose={() => {
          if (busyKey === 'run-review') return;
          setReviewOpen(false);
          setReviewErr(null);
        }}
        title="发起合同/标书合规审查"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleRunReview} className="space-y-3">
          {reviewErr && (
            <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5 leading-relaxed">
              {reviewErr}
            </div>
          )}
          <DemoSampleBar
            sampleType="contract_review"
            presets={contractSamples}
            allowDownload
            currentTitle={revTitle}
            currentContent={revText}
            defaultFileName="合同合规审查样例.md"
            onApplyPreset={(p) => {
              setReviewErr(null);
              if (p.scenario) setRevScenario(p.scenario);
              setRevTitle(p.title);
              setRevText(p.content);
              setRevFile(null);
            }}
            onApplyGenerated={(s) => {
              setReviewErr(null);
              if (s.scenario && SCENARIOS.includes(s.scenario as KnowledgeRuleScenario)) {
                setRevScenario(s.scenario as KnowledgeRuleScenario);
              }
              setRevTitle(s.title);
              setRevText(s.content);
              setRevFile(null);
            }}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="审查场景">
              <select value={revScenario} onChange={(e) => setRevScenario(e.target.value as KnowledgeRuleScenario)} className={selectCls + ' w-full'}>
                {SCENARIOS.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="文件标题 *"><input value={revTitle} onChange={(e) => setRevTitle(e.target.value)} className={inputCls} required /></Field>
          </div>
          <Field label="上传文档（可选，支持 .docx/.pdf/.txt/.md）">
            <input type="file" accept=".docx,.pdf,.txt,.md" onChange={(e) => void onFilePick(e, 'rev')} className="text-xs text-slate-600" />
            {revFile && <span className="text-xs text-blue-700">已选择：{revFile.name}</span>}
          </Field>
          {!revFile && (
            <Field label="或粘贴正文内容 *">
              <textarea rows={7} value={revText} onChange={(e) => setRevText(e.target.value)} className={inputCls} required />
            </Field>
          )}
          {busyKey === 'run-review' && (
            <div className="flex items-center gap-2 text-[12.5px] text-[#21569E] bg-[#EEF4FB] border border-[#C6D8F0] rounded-lg px-3 py-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>AI 正在对照企业启用规则与制度红线逐条核查，通常需要 15～45 秒，请稍候...</span>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" disabled={busyKey === 'run-review'} onClick={() => { setReviewOpen(false); setReviewErr(null); }} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyKey === 'run-review'} className={btnPrimary}>
              {busyKey === 'run-review' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  AI 审查中...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  开始审查
                </>
              )}
            </button>
          </div>
        </form>
      </NativeDialog>

      <NativeDialog open={todoOpen} onClose={() => { setTodoOpen(false); setTodoErr(null); }} title="合规审查转整改任务（七要素门禁）" maxWidthClass="max-w-lg">
        <form onSubmit={handleCreateTodo} className="space-y-3">
          {todoErr && (
            <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5">
              {todoErr}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="责任人">
              <select value={todoForm.ownerId} onChange={(e) => setTodoForm({ ...todoForm, ownerId: e.target.value })} className={selectCls + ' w-full'}>
                <option value="">留空则暂存待确认</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
            <Field label="归属项目">
              <select value={todoForm.projectId} onChange={(e) => setTodoForm({ ...todoForm, projectId: e.target.value })} className={selectCls + ' w-full'}>
                <option value="">留空则暂存待确认</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="开始日期"><input type="date" value={todoForm.startDate} onChange={(e) => setTodoForm({ ...todoForm, startDate: e.target.value })} className={inputCls} /></Field>
            <Field label="截止日期"><input type="date" value={todoForm.dueDate} onChange={(e) => setTodoForm({ ...todoForm, dueDate: e.target.value })} className={inputCls} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => { setTodoOpen(false); setTodoErr(null); }} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyKey === 'create-todo'} className={btnPrimary}>
              {busyKey === 'create-todo' ? (<><Loader2 className="w-4 h-4 animate-spin" /> 创建中...</>) : '确认创建'}
            </button>
          </div>
        </form>
      </NativeDialog>

      <NativeDialog open={draftOpen} onClose={() => { if (busyKey === 'gen-draft') return; setDraftOpen(false); setDraftErr(null); }} title="零幻觉文书起草" maxWidthClass="max-w-2xl">
        <form onSubmit={handleGenerateDraft} className="space-y-3">
          {draftErr && (
            <div role="alert" className="text-[13px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3.5 py-2.5 leading-relaxed">
              {draftErr}
            </div>
          )}
          <DemoSampleBar
            sampleType="doc_draft"
            presets={draftSamples}
            onApplyPreset={(p) => {
              setDraftErr(null);
              setGenForm((prev) => ({ ...prev, projectTitle: p.title, requirements: p.content }));
            }}
            onApplyGenerated={(s) => {
              setDraftErr(null);
              setGenForm((prev) => ({ ...prev, projectTitle: s.title, requirements: s.content }));
            }}
          />
          <Field label="文书模板 *">
            <select value={genForm.templateId} onChange={(e) => setGenForm({ ...genForm, templateId: e.target.value })} className={selectCls + ' w-full'} required>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}（{t.docType}）</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="项目/文书标题 *"><input value={genForm.projectTitle} onChange={(e) => setGenForm({ ...genForm, projectTitle: e.target.value })} className={inputCls} required /></Field>
            <Field label="关联业务对象（可选）">
              <select value={genForm.targetProfileId} onChange={(e) => setGenForm({ ...genForm, targetProfileId: e.target.value })} className={selectCls + ' w-full'}>
                <option value="">不指定</option>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}（{p.kind}）</option>)}
              </select>
            </Field>
          </div>
          <Field label="生成模式">
            <select value={genForm.mode} onChange={(e) => setGenForm({ ...genForm, mode: e.target.value as DocDraftGenerationMode })} className={selectCls + ' w-full'}>
              <option value="zero_hallucination_only">仅台账直填底稿（零幻觉）</option>
              <option value="ai_assisted">台账直填 + 大模型定向起草</option>
            </select>
          </Field>
          <Field label="业务需求说明"><textarea rows={4} value={genForm.requirements} onChange={(e) => setGenForm({ ...genForm, requirements: e.target.value })} className={inputCls} /></Field>
          <Field label="补充需求附件（可选）">
            <input type="file" accept=".docx,.pdf,.txt,.md" onChange={(e) => void onFilePick(e, 'gen')} className="text-xs text-slate-600" />
            {genFile && <span className="text-xs text-blue-700">已选择：{genFile.name}</span>}
          </Field>
          {busyKey === 'gen-draft' && (
            <div className="flex items-center gap-2 text-[12.5px] text-[#21569E] bg-[#EEF4FB] border border-[#C6D8F0] rounded-lg px-3 py-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>正在套用企业主数据台账与模板生成文书底稿，请稍候...</span>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" disabled={busyKey === 'gen-draft'} onClick={() => { setDraftOpen(false); setDraftErr(null); }} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busyKey === 'gen-draft'} className={btnPrimary}>
              {busyKey === 'gen-draft' ? (<><Loader2 className="w-4 h-4 animate-spin" /> 生成中...</>) : '生成文书'}
            </button>
          </div>
        </form>
      </NativeDialog>
    </div>
  );
}
