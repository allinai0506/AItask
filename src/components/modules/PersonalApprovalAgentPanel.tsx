import {
  Check,
  ChevronRight,
  FolderTree,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, apiRequest, peekApiCache } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ApprovalFieldOperator,
  ApprovalFieldPredicate,
  ApprovalRuleTier,
  ApprovalSystemCatalogEntry,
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
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  KpiStrip,
  NoticeBar,
  selectCls,
  TabStrip,
} from '../shared/ui';
import { ApprovalRuleEditorModal, ApprovalRulePrefillScope } from './ApprovalRuleEditorModal';

const KIND_LABELS: Record<ApprovalTargetKind, string> = {
  work_acceptance: '成果验收',
  agent_step: '高风险放行',
  workflow_approval: '跨系统流程',
  weaver_e9_workflow: '泛微 E9 流程',
  discovery: '立项评估',
  standalone: '管理审批',
};

const DECISION_META: Record<PersonalApprovalDecision, { label: string; textClass: string }> = {
  suggest_approve: { label: '建议通过', textClass: 'text-emerald-700' },
  suggest_reject: { label: '建议退回', textClass: 'text-red-700' },
  must_review: { label: '必须亲审', textClass: 'text-amber-700' },
};

const OP_SHORT_LABEL: Record<ApprovalFieldOperator, string> = {
  eq: '=',
  neq: '≠',
  in: '属于',
  not_in: '不属于',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: '含',
  not_contains: '不含',
  is_true: '为是',
  is_false: '为否',
};

const splitKw = (s: string) => Array.from(new Set(s.split(/[,，、;\n]+/).map((x) => x.trim()).filter(Boolean)));

function inferRuleTier(rule: Pick<PersonalApprovalRule, 'decision' | 'priority' | 'conditions'>): ApprovalRuleTier {
  const c = rule.conditions || {};
  if (c.ruleTier === 'hard_guardrail' || c.ruleTier === 'process_scoped' || c.ruleTier === 'global_fallback') {
    return c.ruleTier;
  }
  if (rule.decision === 'must_review' && rule.priority <= 20) return 'hard_guardrail';
  if (c.sourceSystems?.length || c.processIds?.length || c.processNames?.length) return 'process_scoped';
  return 'global_fallback';
}

function formatPredicateShort(p: ApprovalFieldPredicate): string {
  const label = p.fieldLabel || p.fieldKey;
  if (p.operator === 'is_true' || p.operator === 'is_false') {
    return `${label}${OP_SHORT_LABEL[p.operator]}`;
  }
  const val = Array.isArray(p.value) ? p.value.join('/') : String(p.value ?? '');
  return `${label} ${OP_SHORT_LABEL[p.operator] || p.operator} ${val}`;
}

export function formatRuleConditionsSummary(c?: PersonalApprovalRuleConditions | null): string {
  if (!c || typeof c !== 'object') return '通用条件';
  const parts: string[] = [];
  if (Array.isArray(c.sourceSystems) && c.sourceSystems.length) {
    const sysText = c.sourceSystems.join('/');
    const procText = Array.isArray(c.processNames) && c.processNames.length ? ` → ${c.processNames.join('/')}` : '';
    parts.push(`系统：${sysText}${procText}`);
  } else if (Array.isArray(c.processNames) && c.processNames.length) {
    parts.push(`流程：${c.processNames.join('/')}`);
  }
  if (Array.isArray(c.fieldPredicates) && c.fieldPredicates.length) {
    const sep = c.fieldLogic === 'any' ? ' 或 ' : ' 且 ';
    parts.push(`表单字段：${c.fieldPredicates.map(formatPredicateShort).join(sep)}`);
  }
  if (Array.isArray(c.approvalKinds) && c.approvalKinds.length && !c.processNames?.length) {
    parts.push(`类型：${c.approvalKinds.map((k) => KIND_LABELS[k] || k).join('/')}`);
  }
  if (Array.isArray(c.priorities) && c.priorities.length) parts.push(`优先级：${c.priorities.join('/')}`);
  if (c.amountMinWan != null) parts.push(`金额 ≥ ${c.amountMinWan}万`);
  if (c.amountMaxWan != null) parts.push(`金额 ≤ ${c.amountMaxWan}万`);
  if (Array.isArray(c.titleKeywords) && c.titleKeywords.length) parts.push(`关键词「${c.titleKeywords.join('、')}」`);
  if (Array.isArray(c.excludeKeywords) && c.excludeKeywords.length) parts.push(`排除「${c.excludeKeywords.join('、')}」`);
  if (c.missingEvidenceOnly) parts.push('无佐证触发');
  if (c.requireEvidence) parts.push('需附佐证');
  if (c.overdueOnly) parts.push('仅超期');
  return parts.length ? parts.join(' · ') : '通用条件';
}

export interface DistillSeedItem {
  title: string;
  targetKind: ApprovalTargetKind;
  sourceSystem: string;
  processId?: string;
  processName?: string;
  formName?: string;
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
  onOpenAdvancedEditor,
}: {
  open: boolean;
  seed: DistillSeedItem | null;
  onClose: () => void;
  onSaved: (rule: PersonalApprovalRule) => void;
  onOpenAdvancedEditor?: (scope: ApprovalRulePrefillScope) => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const [name, setName] = useState('');
  const [decision, setDecision] = useState<PersonalApprovalDecision>('suggest_approve');
  const [bindProcessScope, setBindProcessScope] = useState(true);
  const [keywords, setKeywords] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !seed) return;
    const dec = seed.suggestedDecision || 'must_review';
    setDecision(dec);
    setBindProcessScope(Boolean(seed.sourceSystem));
    const scopeTitle = seed.processName
      ? `${seed.sourceSystem}·${seed.processName}`
      : `${seed.sourceSystem || KIND_LABELS[seed.targetKind]}`;
    setName(`${scopeTitle}（${seed.title.slice(0, 12)}）${DECISION_META[dec].label}`);
    setKeywords(seed.processName ? '' : seed.title.split(/[\s—\-：:【】()（）/]+/).filter((s) => s.length >= 2).slice(0, 2).join('、'));
    setNote(seed.suggestedNote || '');
  }, [open, seed]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!seed) return;
    setSaving(true);
    try {
      const kws = splitKw(keywords);
      const conditions: PersonalApprovalRuleConditions = {
        ruleTier: bindProcessScope && seed.sourceSystem ? 'process_scoped' : 'global_fallback',
        ...(bindProcessScope && seed.sourceSystem ? { sourceSystems: [seed.sourceSystem] } : {}),
        ...(bindProcessScope && seed.processId ? { processIds: [seed.processId] } : {}),
        ...(bindProcessScope && seed.processName ? { processNames: [seed.processName] } : {}),
        ...(bindProcessScope && seed.formName ? { formName: seed.formName } : {}),
        ...(!seed.processName ? { approvalKinds: [seed.targetKind] } : {}),
        ...(kws.length ? { titleKeywords: kws } : {}),
      };
      const resp = await apiRequest<{ rule: PersonalApprovalRule }>('/approval-agent/distill-rule', {
        method: 'POST',
        body: {
          name: name.trim(),
          description: `从「${seed.title.slice(0, 24)}」一键沉淀`,
          priority: 25,
          decision,
          conditions,
          suggestedNote: note.trim(),
        },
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
            <button type="button" onClick={onClose} className="p-1 text-slate-400 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 space-y-3">
            <div className="p-2.5 rounded-lg bg-blue-50/70 border border-blue-200 text-xs text-slate-700 space-y-1">
              <div className="font-semibold text-slate-900">
                绑定作用域：{seed.sourceSystem}
                {seed.processName ? ` → ${seed.processName}` : `（${KIND_LABELS[seed.targetKind]}）`}
              </div>
              {seed.formName && <div className="text-[11px] text-slate-500">关联表单：{seed.formName}</div>}
              <label className="inline-flex items-center gap-1.5 text-[11px] text-blue-800 pt-0.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bindProcessScope}
                  onChange={(e) => setBindProcessScope(e.target.checked)}
                />
                限定仅在该系统及流程下生效（避免跨流程关键词误命中）
              </label>
            </div>
            <Field label="规则名称">
              <input required value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
            </Field>
            <Field label="命中动作">
              <select value={decision} onChange={(e) => setDecision(e.target.value as PersonalApprovalDecision)} className={`${selectCls} w-full`}>
                <option value="suggest_approve">建议通过</option>
                <option value="suggest_reject">建议退回</option>
                <option value="must_review">必须亲审</option>
              </select>
            </Field>
            <Field label="补充关键词（可选，逗号分隔）">
              <input
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="已锁定流程时可留空，或补充细分关键词"
                className={inputCls}
              />
            </Field>
            <Field label="默认批示语">
              <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
            </Field>
          </div>
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
            {onOpenAdvancedEditor ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAdvancedEditor({
                    ruleTier: 'process_scoped',
                    sourceSystem: seed.sourceSystem,
                    processId: seed.processId,
                    processName: seed.processName,
                    formName: seed.formName,
                    decision,
                    titleKeywords: splitKw(keywords),
                    suggestedNote: note.trim(),
                  });
                }}
                className="text-xs text-blue-700 hover:underline cursor-pointer font-medium"
              >
                按表单字段微调 →
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className={btnSecondary}>取消</button>
              <button type="submit" disabled={saving} className={btnPrimary}>保存规则</button>
            </div>
          </div>
        </form>
      )}
    </NativeDialog>
  );
}

type TreeSelection =
  | { kind: 'all' }
  | { kind: 'tier'; tier: ApprovalRuleTier }
  | { kind: 'system'; systemKey: string }
  | { kind: 'process'; systemKey: string; processId?: string; processName: string };

export function PersonalApprovalAgentPanel({
  onInspectTarget,
  onPreReviewUpdated,
}: {
  onInspectTarget: (targetKey: string, targetKind: ApprovalTargetKind, targetId: string) => void;
  onPreReviewUpdated?: (data: PersonalApprovalPreReviewResponse) => void;
}) {
  const showToast = useAppStore((s) => s.showToast);
  const refreshBootstrap = useAppStore((s) => s.refreshBootstrap);
  const approvalAgentBucket = useAppStore((s) => s.approvalAgentBucket);
  const approvalAgentTab = useAppStore((s) => s.approvalAgentTab);
  const approvalAgentJumpSeq = useAppStore((s) => s.approvalAgentJumpSeq);

  const initialPreReview = peekApiCache<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
    method: 'POST',
    body: { useAi: false, persistHits: false },
  });
  const initialCatalog = peekApiCache<{ systems: ApprovalSystemCatalogEntry[] }>('/approval-agent/catalog');

  const [subTab, setSubTab] = useState<'triage' | 'rules'>(approvalAgentTab);
  const [bucket, setBucket] = useState<'all' | PersonalApprovalDecision>(approvalAgentBucket);

  useEffect(() => {
    if (approvalAgentJumpSeq > 0) {
      setSubTab(approvalAgentTab);
      setBucket(approvalAgentBucket);
    }
  }, [approvalAgentJumpSeq, approvalAgentTab, approvalAgentBucket]);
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
  const [catalog, setCatalog] = useState<ApprovalSystemCatalogEntry[]>(() =>
    Array.isArray(initialCatalog?.systems) ? initialCatalog.systems : []
  );
  const [treeSelection, setTreeSelection] = useState<TreeSelection>({ kind: 'all' });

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
  const [editingRule, setEditingRule] = useState<PersonalApprovalRule | null>(null);
  const [prefillScope, setPrefillScope] = useState<ApprovalRulePrefillScope | null>(null);

  const loadCatalog = useCallback(async () => {
    try {
      const resp = await apiRequest<{ systems: ApprovalSystemCatalogEntry[] }>('/approval-agent/catalog');
      if (Array.isArray(resp?.systems)) setCatalog(resp.systems);
    } catch {
      // Non-fatal: catalog stays at cached/empty list
    }
  }, []);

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
    void loadCatalog();
  }, [runPreReview, loadCatalog]);

  useRefreshOnModuleReactivated(() => {
    void runPreReview({ useAi: false, silent: true });
    void loadCatalog();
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

  // Build rule counts & filtered rules for the System -> Process tree
  const ruleStats = useMemo(() => {
    let guardrailCount = 0;
    let globalCount = 0;
    const bySystem = new Map<string, number>();
    const byProcess = new Map<string, number>();

    for (const r of rules) {
      const tier = inferRuleTier(r);
      if (tier === 'hard_guardrail') guardrailCount += 1;
      else if (tier === 'global_fallback') globalCount += 1;
      for (const sys of r.conditions?.sourceSystems || []) {
        bySystem.set(sys, (bySystem.get(sys) || 0) + 1);
        for (const pName of r.conditions?.processNames || []) {
          byProcess.set(`${sys}::${pName}`, (byProcess.get(`${sys}::${pName}`) || 0) + 1);
        }
      }
    }
    return { guardrailCount, globalCount, bySystem, byProcess };
  }, [rules]);

  const filteredRules = useMemo(() => {
    if (treeSelection.kind === 'all') return rules;
    if (treeSelection.kind === 'tier') {
      return rules.filter((r) => inferRuleTier(r) === treeSelection.tier);
    }
    if (treeSelection.kind === 'system') {
      return rules.filter((r) => (r.conditions?.sourceSystems || []).includes(treeSelection.systemKey));
    }
    return rules.filter((r) => {
      const sysMatch = (r.conditions?.sourceSystems || []).includes(treeSelection.systemKey);
      const procIdMatch = treeSelection.processId
        ? (r.conditions?.processIds || []).includes(treeSelection.processId)
        : false;
      const procNameMatch = (r.conditions?.processNames || []).includes(treeSelection.processName);
      return sysMatch && (procIdMatch || procNameMatch);
    });
  }, [rules, treeSelection]);

  const openCreateRuleModal = (scope?: ApprovalRulePrefillScope | null) => {
    setEditingRule(null);
    if (scope !== undefined) {
      setPrefillScope(scope);
    } else if (treeSelection.kind === 'process') {
      setPrefillScope({
        ruleTier: 'process_scoped',
        sourceSystem: treeSelection.systemKey,
        processId: treeSelection.processId,
        processName: treeSelection.processName,
      });
    } else if (treeSelection.kind === 'system') {
      setPrefillScope({
        ruleTier: 'process_scoped',
        sourceSystem: treeSelection.systemKey,
      });
    } else if (treeSelection.kind === 'tier') {
      setPrefillScope({ ruleTier: treeSelection.tier });
    } else {
      setPrefillScope(null);
    }
    setRuleModalOpen(true);
  };

  const openEditRuleModal = (rule: PersonalApprovalRule) => {
    setEditingRule(rule);
    setPrefillScope(null);
    setRuleModalOpen(true);
  };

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
                          来源 <span className="text-slate-700 font-medium">{item.sourceSystem}</span>
                          {item.processName ? (
                            <>
                              {' · '}流程 <span className="text-slate-700 font-medium">{item.processName}</span>
                            </>
                          ) : (
                            <> · {KIND_LABELS[item.targetKind]}</>
                          )}
                          {' · '}责任人 {item.ownerName}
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
                            processId: item.processId,
                            processName: item.processName,
                            formName: item.formName,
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
              <Field label="我的大白话审批习惯（支持直接按系统、流程和字段描述，如「泛微OA的新建合同审批非标准模板一律亲审」）">
                <textarea
                  rows={3}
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
                  AI 将大白话编译为流程规则
                </button>
                <button type="submit" disabled={busy !== null} className={btnPrimary}>保存个人偏好</button>
              </div>
              <NoticeBar notice={compileErr ? { type: 'error', text: compileErr } : null} onClose={() => setCompileErr(null)} />
              {safeDrafts.length > 0 && (
                <div className="p-3 bg-blue-50/50 border border-blue-200 rounded space-y-2 text-[13px]">
                  <div className="font-semibold text-slate-900">AI 编译出的规则草案（{safeDrafts.length}）</div>
                  {safeDrafts.map((d, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 bg-white p-2.5 rounded border border-blue-100">
                      <div className="min-w-0">
                        <span className="font-medium text-slate-900">{d.name}</span>
                        <div className="text-xs text-slate-500 mt-0.5">{formatRuleConditionsSummary(d.conditions)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest('/approval-agent/rules', { method: 'POST', body: { ...d, sourceOrigin: 'ai_compiled' } });
                          setCompiledDrafts((prev) => prev.filter((_, i) => i !== idx));
                          await runPreReview({ useAi: false, silent: true });
                        }}
                        className={`${btnPrimary} shrink-0`}
                      >
                        采纳入库
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </form>
          </Card>

          {/* System -> Process Tree + Rule List */}
          <Card className="overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
              <div className="flex items-center gap-2">
                <FolderTree className="w-4 h-4 text-blue-600" />
                <div className="text-sm font-semibold text-slate-900">
                  我的个人审批规则库（{rules.length}）
                </div>
                <span className="text-xs text-slate-500 hidden sm:inline">
                  按「业务系统 → 业务流程 → 表单字段」分层管理
                </span>
              </div>
              <button
                type="button"
                onClick={() => openCreateRuleModal()}
                className={btnPrimary}
              >
                <Plus className="w-4 h-4" />
                {treeSelection.kind === 'process'
                  ? `新建「${treeSelection.processName}」规则`
                  : treeSelection.kind === 'system'
                  ? `新建「${treeSelection.systemKey}」规则`
                  : '新建审批规则'}
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12">
              {/* Left Sidebar: Tier & System -> Process Tree */}
              <aside className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/40 p-3 space-y-2">
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setTreeSelection({ kind: 'all' })}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                      treeSelection.kind === 'all' ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-200/60'
                    }`}
                  >
                    <span>全部规则</span>
                    <span className={treeSelection.kind === 'all' ? 'text-blue-100' : 'text-slate-400'}>{rules.length}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTreeSelection({ kind: 'tier', tier: 'hard_guardrail' })}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                      treeSelection.kind === 'tier' && treeSelection.tier === 'hard_guardrail'
                        ? 'bg-amber-600 text-white'
                        : 'text-amber-800 hover:bg-amber-50'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      L0 硬红线护栏（最高优先）
                    </span>
                    <span>{ruleStats.guardrailCount}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTreeSelection({ kind: 'tier', tier: 'global_fallback' })}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                      treeSelection.kind === 'tier' && treeSelection.tier === 'global_fallback'
                        ? 'bg-slate-700 text-white'
                        : 'text-slate-600 hover:bg-slate-200/60'
                    }`}
                  >
                    <span>L2 全局通用兜底</span>
                    <span>{ruleStats.globalCount}</span>
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-200 space-y-2">
                  <div className="px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    L1 业务系统 → 业务流程
                  </div>
                  {catalog.map((sys) => {
                    const sysCount = ruleStats.bySystem.get(sys.systemKey) || 0;
                    const sysActive = treeSelection.kind === 'system' && treeSelection.systemKey === sys.systemKey;
                    return (
                      <div key={sys.systemKey} className="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => setTreeSelection({ kind: 'system', systemKey: sys.systemKey })}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                            sysActive ? 'bg-blue-50 text-blue-800 border border-blue-200' : 'text-slate-800 hover:bg-slate-200/50'
                          }`}
                        >
                          <span className="truncate flex items-center gap-1.5">
                            <span>{sys.displayName}</span>
                            {sys.connected && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="已接入" />}
                          </span>
                          <span className="text-[11px] font-normal text-slate-400">{sysCount}</span>
                        </button>
                        <div className="pl-3 space-y-0.5">
                          {sys.processes.map((proc) => {
                            const procCount = ruleStats.byProcess.get(`${sys.systemKey}::${proc.processName}`) || 0;
                            const procActive =
                              treeSelection.kind === 'process' &&
                              treeSelection.systemKey === sys.systemKey &&
                              (treeSelection.processId === proc.id || treeSelection.processName === proc.processName);
                            return (
                              <button
                                key={proc.id}
                                type="button"
                                onClick={() =>
                                  setTreeSelection({
                                    kind: 'process',
                                    systemKey: sys.systemKey,
                                    processId: proc.id,
                                    processName: proc.processName,
                                  })
                                }
                                className={`w-full flex items-center justify-between px-2.5 py-1 rounded text-xs cursor-pointer ${
                                  procActive
                                    ? 'bg-blue-600 text-white font-medium'
                                    : 'text-slate-600 hover:bg-slate-200/50'
                                }`}
                              >
                                <span className="truncate">{proc.processName}</span>
                                {procCount > 0 && (
                                  <span className={`text-[11px] ${procActive ? 'text-blue-100' : 'text-blue-600 font-medium'}`}>
                                    {procCount}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </aside>

              {/* Right Panel: Filtered Rules */}
              <div className="lg:col-span-8 p-4">
                {filteredRules.length === 0 ? (
                  <div className="py-10 text-center space-y-3">
                    <div className="text-sm text-slate-500">当前分组下尚未配置专属审批规则</div>
                    <button type="button" onClick={() => openCreateRuleModal()} className={btnPrimary}>
                      <Plus className="w-4 h-4" />
                      为此分组新建规则
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 text-[13px]">
                    {filteredRules.map((r) => {
                      const m = DECISION_META[r.decision] || DECISION_META.must_review;
                      const tier = inferRuleTier(r);
                      const tierBadge =
                        tier === 'hard_guardrail'
                          ? { text: 'L0 红线', cls: 'bg-amber-100 text-amber-800' }
                          : tier === 'process_scoped'
                          ? { text: 'L1 流程', cls: 'bg-blue-100 text-blue-800' }
                          : { text: 'L2 全局', cls: 'bg-slate-100 text-slate-600' };
                      return (
                        <div key={r.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900">
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${tierBadge.cls}`}>
                                {tierBadge.text}
                              </span>
                              <span className="text-xs text-slate-400 font-normal">#{r.priority}</span>
                              <span className={m.textClass}>{m.label}</span>
                              <span className="text-slate-300">·</span>
                              <span className={!r.enabled ? 'line-through text-slate-400' : ''}>{r.name}</span>
                            </div>
                            <div className="text-xs text-slate-600">
                              {formatRuleConditionsSummary(r.conditions)}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              已命中 {r.hitCount} 次
                              {r.conditions?.formName ? ` · 表单「${r.conditions.formName}」` : ''}
                              {r.suggestedNote ? ` · 默认批示：${r.suggestedNote}` : ''}
                            </div>
                          </div>
                          <div className="flex gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditRuleModal(r)}
                              className={btnSecondary}
                              title="编辑规则"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              编辑
                            </button>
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
                              title="删除规则"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}

      <ApprovalRuleEditorModal
        open={ruleModalOpen}
        catalog={catalog}
        editingRule={editingRule}
        prefillScope={prefillScope}
        onClose={() => {
          setRuleModalOpen(false);
          setEditingRule(null);
          setPrefillScope(null);
        }}
        onSaved={() => void runPreReview({ useAi: false, silent: true })}
      />

      <DistillApprovalRuleDialog
        open={Boolean(distillSeed)}
        seed={distillSeed}
        onClose={() => setDistillSeed(null)}
        onSaved={() => void runPreReview({ useAi: false, silent: true })}
        onOpenAdvancedEditor={(scope) => {
          setSubTab('rules');
          openCreateRuleModal(scope);
        }}
      />
    </div>
  );
}

