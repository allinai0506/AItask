import { Check, ChevronRight, Plus, RefreshCw, Sparkles, Trash2, Wand2, X, XCircle } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ApprovalTargetKind,
  PersonalApprovalBatchDecideResult,
  PersonalApprovalDecision,
  PersonalApprovalPreReviewItem,
  PersonalApprovalPreReviewResponse,
  PersonalApprovalProfile,
  PersonalApprovalRule,
  PersonalApprovalRuleConditions,
  PersonalApprovalRuleDraft,
  Priority,
} from '../../types/domain';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, KpiStrip, NoticeBar, selectCls, TabStrip } from '../shared/ui';

const KIND_LABELS: Record<ApprovalTargetKind, string> = {
  work_acceptance: '成果验收',
  agent_step: '高风险放行',
  workflow_approval: '跨系统流程',
  discovery: '立项评估',
  standalone: '管理审批',
};

const DECISION_META: Record<PersonalApprovalDecision, { label: string; textClass: string }> = {
  suggest_approve: { label: '建议通过', textClass: 'text-emerald-700' },
  suggest_reject: { label: '建议退回', textClass: 'text-red-700' },
  must_review: { label: '必须亲审', textClass: 'text-amber-700' },
};

const splitKw = (s: string) => Array.from(new Set(s.split(/[,，、;\n]+/).map((x) => x.trim()).filter(Boolean)));

export function formatRuleConditionsSummary(c?: PersonalApprovalRuleConditions | null): string {
  if (!c || typeof c !== 'object') return '通用条件';
  const parts: string[] = [];
  if (Array.isArray(c.approvalKinds) && c.approvalKinds.length) parts.push(`类型：${c.approvalKinds.map((k) => KIND_LABELS[k] || k).join('/')}`);
  if (Array.isArray(c.priorities) && c.priorities.length) parts.push(`优先级：${c.priorities.join('/')}`);
  if (Array.isArray(c.sourceSystems) && c.sourceSystems.length) parts.push(`来源：${c.sourceSystems.join('/')}`);
  if (c.amountMinWan != null) parts.push(`金额 ≥ ${c.amountMinWan}万`);
  if (c.amountMaxWan != null) parts.push(`金额 ≤ ${c.amountMaxWan}万`);
  if (Array.isArray(c.titleKeywords) && c.titleKeywords.length) parts.push(`关键词「${c.titleKeywords.join('、')}」`);
  if (c.missingEvidenceOnly) parts.push('无佐证触发');
  if (c.requireEvidence) parts.push('需附佐证');
  if (c.overdueOnly) parts.push('仅超期');
  return parts.length ? parts.join(' · ') : '通用条件';
}

export interface DistillSeedItem {
  title: string;
  targetKind: ApprovalTargetKind;
  sourceSystem: string;
  priority?: Priority;
  evidenceCount?: number;
  suggestedDecision?: PersonalApprovalDecision;
  suggestedNote?: string;
}

export function DistillApprovalRuleDialog({
  open,
  seed,
  onClose,
  onSaved,
}: {
  open: boolean;
  seed: DistillSeedItem | null;
  onClose: () => void;
  onSaved: (rule: PersonalApprovalRule) => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const [name, setName] = useState('');
  const [decision, setDecision] = useState<PersonalApprovalDecision>('suggest_approve');
  const [keywords, setKeywords] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !seed) return;
    const dec = seed.suggestedDecision || 'must_review';
    setDecision(dec);
    setName(`同类${KIND_LABELS[seed.targetKind]}（${seed.title.slice(0, 12)}）${DECISION_META[dec].label}`);
    setKeywords(seed.title.split(/[\s—\-：:【】()（）/]+/).filter((s) => s.length >= 2).slice(0, 2).join('、'));
    setNote(seed.suggestedNote || '');
  }, [open, seed]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!seed) return;
    setSaving(true);
    try {
      const kws = splitKw(keywords);
      const conditions: PersonalApprovalRuleConditions = {
        approvalKinds: [seed.targetKind],
        ...(kws.length ? { titleKeywords: kws } : {}),
      };
      const resp = await apiRequest<{ rule: PersonalApprovalRule }>('/approval-agent/distill-rule', {
        method: 'POST',
        body: { name: name.trim(), description: `从「${seed.title.slice(0, 24)}」一键沉淀`, priority: 25, decision, conditions, suggestedNote: note.trim() },
      });
      showToast(`已沉淀个人审批规则「${resp.rule.name}」`, 'success');
      onSaved(resp.rule);
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '沉淀失败', 'warning');
    } finally {
      setSaving(false);
    }
  };

  return (
    <NativeDialog open={open} onClose={onClose} ariaLabel="沉淀个人审批规则" className="max-w-md">
      {seed && (
        <form onSubmit={(e) => void submit(e)} className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">一键沉淀个人审批规则</h3>
            <button type="button" onClick={onClose} className="p-1 text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <Field label="规则名称"><input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} /></Field>
            <Field label="命中动作">
              <select value={decision} onChange={(e) => setDecision(e.target.value as PersonalApprovalDecision)} className={`${selectCls} w-full`}>
                <option value="suggest_approve">建议通过</option>
                <option value="suggest_reject">建议退回</option>
                <option value="must_review">必须亲审</option>
              </select>
            </Field>
            <Field label="标题关键词"><input value={keywords} onChange={(e) => setKeywords(e.target.value)} className={inputCls} /></Field>
            <Field label="默认批示语"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={onClose} className={btnSecondary}>取消</button>
            <button type="submit" disabled={saving} className={btnPrimary}>保存规则</button>
          </div>
        </form>
      )}
    </NativeDialog>
  );
}

export function PersonalApprovalAgentPanel({
  onInspectTarget,
  onPreReviewUpdated,
}: {
  onInspectTarget: (targetKey: string, targetKind: ApprovalTargetKind, targetId: string) => void;
  onPreReviewUpdated?: (data: PersonalApprovalPreReviewResponse) => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);

  const initialPreReview = peekApiCache<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
    method: 'POST',
    body: { useAi: false, persistHits: false },
  });

  const [subTab, setSubTab] = useState<'triage' | 'rules'>('triage');
  const [bucket, setBucket] = useState<'all' | PersonalApprovalDecision>('all');
  const [loading, setLoading] = useState(!initialPreReview);
  const [busy, setBusy] = useState<string | null>(null);
  const [data, setData] = useState<PersonalApprovalPreReviewResponse | null>(() =>
    initialPreReview
      ? {
          ...initialPreReview,
          items: Array.isArray(initialPreReview.items) ? initialPreReview.items : [],
          rules: Array.isArray(initialPreReview.rules) ? initialPreReview.rules : [],
        }
      : null
  );
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [batchNote, setBatchNote] = useState('');
  const [profileForm, setProfileForm] = useState<Omit<PersonalApprovalProfile, 'userId' | 'updatedAt'> | null>(() => {
    if (!initialPreReview?.profile) return null;
    const { userId: _u, updatedAt: _t, ...rest } = initialPreReview.profile;
    return rest;
  });
  const [compiledDrafts, setCompiledDrafts] = useState<PersonalApprovalRuleDraft[]>([]);
  const [compileErr, setCompileErr] = useState<string | null>(null);
  const [distillSeed, setDistillSeed] = useState<DistillSeedItem | null>(null);
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState({
    id: '',
    name: '',
    priority: 30,
    decision: 'must_review' as PersonalApprovalDecision,
    keywords: '',
    amountMin: '',
    amountMax: '',
    requireEvidence: false,
    missingEvidenceOnly: false,
    suggestedNote: '',
  });

  const runPreReview = useCallback(
    async (opts?: { useAi?: boolean; silent?: boolean }) => {
      if (!opts?.silent) setBusy(opts?.useAi ? 'ai' : 'rule');
      try {
        const resp = await apiRequest<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
          method: 'POST',
          body: { useAi: Boolean(opts?.useAi), persistHits: !opts?.silent },
        });
        const norm: PersonalApprovalPreReviewResponse = {
          ...resp,
          items: Array.isArray(resp?.items) ? resp.items : [],
          rules: Array.isArray(resp?.rules) ? resp.rules : [],
        };
        setData(norm);
        onPreReviewUpdated?.(norm);
        if (norm.profile) {
          const { userId: _u, updatedAt: _t, ...rest } = norm.profile;
          setProfileForm(rest);
        }
        if (!opts?.silent && norm.summary) {
          showToast(
            opts?.useAi
              ? norm.summary.aiMessage
              : `预审完成：建议通过 ${norm.summary.suggestApproveCount} · 建议退回 ${norm.summary.suggestRejectCount} · 必须亲审 ${norm.summary.mustReviewCount}`,
            opts?.useAi && norm.summary.aiStatus === 'not_configured' ? 'warning' : 'success'
          );
        }
      } catch (err) {
        if (!opts?.silent) showToast(err instanceof Error ? err.message : '加载审批代理失败', 'warning');
      } finally {
        setLoading(false);
        setBusy(null);
      }
    },
    [onPreReviewUpdated, showToast]
  );

  useEffect(() => {
    void runPreReview({ useAi: false, silent: true });
  }, [runPreReview]);

  useRefreshOnModuleReactivated(() => {
    void runPreReview({ useAi: false, silent: true });
  });

  const items = Array.isArray(data?.items) ? data.items : [];
  const rules = Array.isArray(data?.rules) ? data.rules : [];
  const safeDrafts = Array.isArray(compiledDrafts) ? compiledDrafts : [];
  const visible = useMemo(
    () => (bucket === 'all' ? items : items.filter((i) => i.decision === bucket)),
    [items, bucket]
  );
  const approvePool = items.filter((i) => i.decision === 'suggest_approve' && i.canDirectDecide);
  const rejectPool = items.filter((i) => i.decision === 'suggest_reject' && i.canDirectDecide);
  const chosen = items.filter((i) => selected[i.targetKey] && i.canDirectDecide);

  const batchDecide = async (action: 'approve' | 'reject', targets: PersonalApprovalPreReviewItem[]) => {
    const actionable = targets.filter((t) => t.canDirectDecide);
    if (!actionable.length) return;
    setBusy(`batch_${action}`);
    try {
      const res = await apiRequest<PersonalApprovalBatchDecideResult>('/approval-agent/batch-decide', {
        method: 'POST',
        body: {
          action,
          noteOverride: batchNote.trim() || undefined,
          items: actionable.map((i) => ({ targetKey: i.targetKey, targetKind: i.targetKind, targetId: i.targetId, note: i.suggestedNote })),
        },
      });
      showToast(`批量${action === 'approve' ? '批准' : '退回'}完成：成功 ${res.succeededCount} 项`, 'success');
      setSelected({});
      setBatchNote('');
      await refreshBootstrap();
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量签批失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const compileAi = async () => {
    if (!profileForm?.plainLanguagePreferences.trim()) return;
    setBusy('compile');
    setCompileErr(null);
    setCompiledDrafts([]);
    try {
      const res = await apiRequest<{ summary: string; drafts: PersonalApprovalRuleDraft[]; modelUsed: string }>('/approval-agent/compile-preference', {
        method: 'POST',
        body: { plainLanguagePreferences: profileForm.plainLanguagePreferences },
      });
      const drafts = Array.isArray(res?.drafts) ? res.drafts : [];
      setCompiledDrafts(drafts);
      showToast(drafts.length ? `已编译 ${drafts.length} 条规则草案` : '未提取出明确条件，请补充描述', drafts.length ? 'success' : 'warning');
    } catch (err) {
      const msg = err instanceof ApiRequestError ? err.message : err instanceof Error ? err.message : 'AI 编译失败';
      setCompileErr(msg);
      showToast(msg, 'warning');
    } finally {
      setBusy(null);
    }
  };

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profileForm) return;
    setBusy('save_profile');
    try {
      await apiRequest('/approval-agent/profile', { method: 'PUT', body: profileForm });
      showToast('已保存个人审批偏好', 'success');
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  const saveRule = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_rule');
    try {
      const conditions: PersonalApprovalRuleConditions = {};
      const kws = splitKw(ruleForm.keywords);
      if (kws.length) conditions.titleKeywords = kws;
      if (ruleForm.amountMin !== '') conditions.amountMinWan = Number(ruleForm.amountMin);
      if (ruleForm.amountMax !== '') conditions.amountMaxWan = Number(ruleForm.amountMax);
      if (ruleForm.requireEvidence) conditions.requireEvidence = true;
      if (ruleForm.missingEvidenceOnly) conditions.missingEvidenceOnly = true;
      await apiRequest(ruleForm.id ? `/approval-agent/rules/${ruleForm.id}` : '/approval-agent/rules', {
        method: ruleForm.id ? 'PUT' : 'POST',
        body: {
          name: ruleForm.name.trim(),
          priority: Number(ruleForm.priority) || 30,
          decision: ruleForm.decision,
          conditions,
          suggestedNote: ruleForm.suggestedNote.trim(),
          enabled: true,
        },
      });
      setRuleModalOpen(false);
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存规则失败', 'warning');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <TabStrip
          active={subTab}
          onChange={setSubTab}
          tabs={[
            { id: 'triage', label: '智能预审与批量签批', count: data?.summary?.totalPending ?? items.length },
            { id: 'rules', label: '规则库与大白话偏好', count: rules.filter((r) => r.enabled).length },
          ]}
        />
        <div className="flex gap-2">
          <button type="button" disabled={busy !== null} onClick={() => void runPreReview({ useAi: false })} className={btnSecondary}>
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'rule' ? 'animate-spin' : ''}`} />
            按规则预审
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void runPreReview({ useAi: true })} className={btnPrimary}>
            <Sparkles className="w-3.5 h-3.5" />
            规则 + AI 预审
          </button>
        </div>
      </div>

      {subTab === 'triage' && (
        <div className="space-y-4">
          <KpiStrip
            items={[
              { label: '建议通过', value: data?.summary?.suggestApproveCount ?? 0, tone: 'text-emerald-700', active: bucket === 'suggest_approve', onClick: () => setBucket(bucket === 'suggest_approve' ? 'all' : 'suggest_approve') },
              { label: '建议退回', value: data?.summary?.suggestRejectCount ?? 0, tone: 'text-red-700', active: bucket === 'suggest_reject', onClick: () => setBucket(bucket === 'suggest_reject' ? 'all' : 'suggest_reject') },
              { label: '必须亲审', value: data?.summary?.mustReviewCount ?? 0, tone: 'text-amber-700', active: bucket === 'must_review', onClick: () => setBucket(bucket === 'must_review' ? 'all' : 'must_review') },
            ]}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <button type="button" onClick={() => setBucket('all')} className={btnSecondary}>全部分组 ({items.length})</button>
            <div className="flex flex-wrap items-center gap-2">
              {chosen.length > 0 && (
                <input value={batchNote} onChange={(e) => setBatchNote(e.target.value)} placeholder="统一批量批示意见..." className={`${inputCls} w-52`} />
              )}
              <button
                type="button"
                disabled={busy !== null || (chosen.length === 0 && approvePool.length === 0)}
                onClick={() => void batchDecide('approve', chosen.length ? chosen : approvePool)}
                className={btnPrimary}
              >
                <Check className="w-3.5 h-3.5" />
                {chosen.length ? `批量批准所选 (${chosen.length})` : `一键批准建议通过 (${approvePool.length})`}
              </button>
              {(chosen.length > 0 || rejectPool.length > 0) && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void batchDecide('reject', chosen.length ? chosen : rejectPool)}
                  className={btnDanger}
                >
                  <XCircle className="w-3.5 h-3.5" />
                  {chosen.length ? `批量退回所选 (${chosen.length})` : `一键退回建议退回 (${rejectPool.length})`}
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="py-10 text-center text-sm text-slate-500">正在按个人规则预审...</div>
          ) : visible.length === 0 ? (
            <EmptyBox title="当前分组暂无待审批事项" />
          ) : (
            <Card className="divide-y divide-slate-200 overflow-hidden">
              {visible.map((item) => {
                const meta = DECISION_META[item.decision] || DECISION_META.must_review;
                const canCheck = item.canDirectDecide && item.decision !== 'must_review';
                return (
                  <div key={item.targetKey} className="p-4 flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        disabled={!canCheck}
                        checked={Boolean(selected[item.targetKey])}
                        onChange={(e) => setSelected((p) => ({ ...p, [item.targetKey]: e.target.checked }))}
                        className="mt-1"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-[13px]">
                          <span className={`font-semibold ${meta.textClass}`}>{meta.label}</span>
                          <span className="font-semibold text-slate-900">{item.title}</span>
                          {item.priority && <PriorityBadge priority={item.priority} />}
                        </div>
                        <div className="text-xs text-slate-500">
                          {KIND_LABELS[item.targetKind]} · 来源 {item.sourceSystem} · 责任人 {item.ownerName}
                          {item.extractedAmountWan != null ? ` · 金额 ${item.extractedAmountWan}万` : ''}
                        </div>
                        <div className="text-xs text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200">
                          预审依据：{item.reason}
                          {Array.isArray(item.riskFlags) && item.riskFlags.length > 0 && `（风险：${item.riskFlags.join(' · ')}）`}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5 shrink-0">
                      {item.canDirectDecide && (
                        <>
                          <button type="button" disabled={busy !== null} onClick={() => void batchDecide('approve', [item])} className={btnPrimary}>批准</button>
                          <button type="button" disabled={busy !== null} onClick={() => void batchDecide('reject', [item])} className={btnDanger}>退回</button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setDistillSeed({
                            title: item.title,
                            targetKind: item.targetKind,
                            sourceSystem: item.sourceSystem,
                            priority: item.priority,
                            evidenceCount: item.evidenceCount,
                            suggestedDecision: item.decision,
                            suggestedNote: item.suggestedNote,
                          })
                        }
                        className={btnSecondary}
                      >
                        <Wand2 className="w-3.5 h-3.5" />
                        沉淀规则
                      </button>
                      <button type="button" onClick={() => onInspectTarget(item.targetKey, item.targetKind, item.targetId)} className={btnSecondary}>
                        详情<ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </Card>
          )}
        </div>
      )}

      {subTab === 'rules' && profileForm && (
        <div className="space-y-4">
          <Card className="p-4">
            <form onSubmit={(e) => void saveProfile(e)} className="space-y-3">
              <Field label="我的大白话审批习惯">
                <textarea
                  rows={4}
                  value={profileForm.plainLanguagePreferences}
                  onChange={(e) => setProfileForm({ ...profileForm, plainLanguagePreferences: e.target.value })}
                  className={inputCls}
                />
              </Field>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="免亲审金额上限（万元）">
                  <input
                    type="number"
                    min={0}
                    value={profileForm.autoApproveMaxAmountWan}
                    onChange={(e) => setProfileForm({ ...profileForm, autoApproveMaxAmountWan: Number(e.target.value) })}
                    className={inputCls}
                  />
                </Field>
                <Field label="批量批准默认意见">
                  <input value={profileForm.defaultApproveNote} onChange={(e) => setProfileForm({ ...profileForm, defaultApproveNote: e.target.value })} className={inputCls} />
                </Field>
                <Field label="批量退回默认意见">
                  <input value={profileForm.defaultRejectNote} onChange={(e) => setProfileForm({ ...profileForm, defaultRejectNote: e.target.value })} className={inputCls} />
                </Field>
              </div>
              <div className="flex flex-wrap justify-between gap-2 pt-2">
                <button type="button" disabled={busy !== null} onClick={() => void compileAi()} className={btnSecondary}>
                  <Sparkles className="w-3.5 h-3.5" />
                  AI 将大白话编译为规则
                </button>
                <button type="submit" disabled={busy !== null} className={btnPrimary}>保存个人偏好</button>
              </div>
              <NoticeBar notice={compileErr ? { type: 'error', text: compileErr } : null} onClose={() => setCompileErr(null)} />
              {safeDrafts.length > 0 && (
                <div className="p-3 bg-blue-50/50 border border-blue-200 rounded space-y-2 text-[13px]">
                  <div className="font-semibold text-slate-900">AI 编译出的规则草案（{safeDrafts.length}）</div>
                  {safeDrafts.map((d, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 bg-white p-2 rounded border border-blue-100">
                      <div>
                        <span className="font-medium">{d.name}</span>
                        <div className="text-xs text-slate-500">{formatRuleConditionsSummary(d.conditions)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest('/approval-agent/rules', { method: 'POST', body: { ...d, sourceOrigin: 'ai_compiled' } });
                          setCompiledDrafts((prev) => prev.filter((_, i) => i !== idx));
                          await runPreReview({ useAi: false, silent: true });
                        }}
                        className={btnPrimary}
                      >
                        采纳入库
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </form>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-slate-900">我的个人审批规则库（{rules.length}）</div>
              <button
                type="button"
                onClick={() => {
                  setRuleForm({ id: '', name: '', priority: 30, decision: 'must_review', keywords: '', amountMin: '', amountMax: '', requireEvidence: false, missingEvidenceOnly: false, suggestedNote: '' });
                  setRuleModalOpen(true);
                }}
                className={btnPrimary}
              >
                <Plus className="w-4 h-4" />
                新建审批规则
              </button>
            </div>
            <div className="divide-y divide-slate-200 text-[13px]">
              {rules.map((r) => {
                const m = DECISION_META[r.decision] || DECISION_META.must_review;
                return (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900">
                        <span className="text-xs text-slate-400 mr-1.5">#{r.priority}</span>
                        <span className={m.textClass}>{m.label}</span> · {r.name}
                      </div>
                      <div className="text-xs text-slate-500">{formatRuleConditionsSummary(r.conditions)} · 已命中 {r.hitCount} 次</div>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/approval-agent/rules/${r.id}`, { method: 'PUT', body: { enabled: !r.enabled } });
                          await runPreReview({ useAi: false, silent: true });
                        }}
                        className={btnSecondary}
                      >
                        {r.enabled ? '已启用' : '已停用'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/approval-agent/rules/${r.id}`, { method: 'DELETE' });
                          await runPreReview({ useAi: false, silent: true });
                        }}
                        className={btnDanger}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      <NativeDialog open={ruleModalOpen} onClose={() => setRuleModalOpen(false)} ariaLabel="配置审批规则" className="max-w-md">
        <form onSubmit={(e) => void saveRule(e)} className="bg-white rounded-lg border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">新建个人审批规则</h3>
            <button type="button" onClick={() => setRuleModalOpen(false)} className="p-1 text-slate-400 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-5 space-y-3">
            <Field label="规则名称 *"><input required value={ruleForm.name} onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })} className={inputCls} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="命中动作">
                <select value={ruleForm.decision} onChange={(e) => setRuleForm({ ...ruleForm, decision: e.target.value as PersonalApprovalDecision })} className={`${selectCls} w-full`}>
                  <option value="suggest_approve">建议通过</option>
                  <option value="suggest_reject">建议退回</option>
                  <option value="must_review">必须亲审</option>
                </select>
              </Field>
              <Field label="优先级（小优先）"><input type="number" value={ruleForm.priority} onChange={(e) => setRuleForm({ ...ruleForm, priority: Number(e.target.value) })} className={inputCls} /></Field>
            </div>
            <Field label="关键词（逗号分隔）"><input value={ruleForm.keywords} onChange={(e) => setRuleForm({ ...ruleForm, keywords: e.target.value })} placeholder="合同、付款、报销" className={inputCls} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="金额下限（万元）"><input type="number" value={ruleForm.amountMin} onChange={(e) => setRuleForm({ ...ruleForm, amountMin: e.target.value })} className={inputCls} /></Field>
              <Field label="金额上限（万元）"><input type="number" value={ruleForm.amountMax} onChange={(e) => setRuleForm({ ...ruleForm, amountMax: e.target.value })} className={inputCls} /></Field>
            </div>
            <Field label="默认批示语"><input value={ruleForm.suggestedNote} onChange={(e) => setRuleForm({ ...ruleForm, suggestedNote: e.target.value })} className={inputCls} /></Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
            <button type="button" onClick={() => setRuleModalOpen(false)} className={btnSecondary}>取消</button>
            <button type="submit" disabled={busy !== null} className={btnPrimary}>保存</button>
          </div>
        </form>
      </NativeDialog>

      <DistillApprovalRuleDialog
        open={Boolean(distillSeed)}
        seed={distillSeed}
        onClose={() => setDistillSeed(null)}
        onSaved={() => void runPreReview({ useAi: false, silent: true })}
      />
    </div>
  );
}
