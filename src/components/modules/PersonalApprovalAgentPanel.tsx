import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Edit3,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { useRefreshOnModuleReactivated } from '../../utils/moduleVisibility';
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
import { NativeDialog } from '../shared/NativeDialog';
import { PriorityBadge } from '../shared/StatusLabels';

const KIND_LABELS: Record<ApprovalTargetKind, string> = {
  work_acceptance: '成果验收',
  agent_step: '高风险放行',
  workflow_approval: '跨系统流程',
  discovery: '立项评估',
  standalone: '管理审批',
};

const DECISION_META: Record<
  PersonalApprovalDecision,
  { label: string; textClass: string; subtleBg: string; borderClass: string }
> = {
  suggest_approve: {
    label: '建议通过',
    textClass: 'text-emerald-700',
    subtleBg: 'bg-emerald-50/60',
    borderClass: 'border-emerald-200',
  },
  suggest_reject: {
    label: '建议退回',
    textClass: 'text-red-700',
    subtleBg: 'bg-red-50/60',
    borderClass: 'border-red-200',
  },
  must_review: {
    label: '必须亲审',
    textClass: 'text-amber-700',
    subtleBg: 'bg-amber-50/60',
    borderClass: 'border-amber-200',
  },
};

const ORIGIN_LABELS: Record<PersonalApprovalRule['sourceOrigin'], string> = {
  default_template: '默认模板',
  manual: '手动配置',
  distilled: '批复一键沉淀',
  ai_compiled: 'AI 习惯编译',
};

const QUICK_HABIT_TEMPLATES = [
  '常规 P2/P3 且已附佐证的验收单归入建议通过，方便我一键批量批复',
  '任何没有交付佐证附件的验收申请一律归入建议退回',
  '凡涉及付款、合同、采购预算或金额超过 5 万元的事项必须留给我亲审',
];

function splitKeywords(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[,，、;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

export function formatRuleConditionsSummary(c?: PersonalApprovalRuleConditions | null): string {
  if (!c || typeof c !== 'object') return '通用条件';
  const parts: string[] = [];
  if (Array.isArray(c.approvalKinds) && c.approvalKinds.length > 0) {
    parts.push(`类型：${c.approvalKinds.map((k) => KIND_LABELS[k] || k).join(' / ')}`);
  }
  if (c.priorities && c.priorities.length > 0) {
    parts.push(`优先级：${c.priorities.join(' / ')}`);
  }
  if (c.sourceSystems && c.sourceSystems.length > 0) {
    parts.push(`来源：${c.sourceSystems.join(' / ')}`);
  }
  if (c.amountMinWan !== null && c.amountMinWan !== undefined) {
    parts.push(`金额 ≥ ${c.amountMinWan} 万元`);
  }
  if (c.amountMaxWan !== null && c.amountMaxWan !== undefined) {
    parts.push(`金额 ≤ ${c.amountMaxWan} 万元`);
  }
  if (c.titleKeywords && c.titleKeywords.length > 0) {
    parts.push(`含关键词「${c.titleKeywords.slice(0, 4).join('、')}${c.titleKeywords.length > 4 ? '…' : ''}」`);
  }
  if (c.excludeKeywords && c.excludeKeywords.length > 0) {
    parts.push(`排除「${c.excludeKeywords.slice(0, 3).join('、')}${c.excludeKeywords.length > 3 ? '…' : ''}」`);
  }
  if (c.missingEvidenceOnly) parts.push('仅无佐证材料时触发');
  if (c.requireEvidence) parts.push('要求已附佐证材料');
  if (c.overdueOnly) parts.push('仅已超期事项');
  return parts.length > 0 ? parts.join(' · ') : '通用条件';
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
  const [keywordsText, setKeywordsText] = useState('');
  const [matchKind, setMatchKind] = useState(true);
  const [matchSource, setMatchSource] = useState(false);
  const [evidenceMode, setEvidenceMode] = useState<'any' | 'require' | 'missing'>('any');
  const [priorityOrder, setPriorityOrder] = useState(25);
  const [suggestedNote, setSuggestedNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !seed) return;
    const dec = seed.suggestedDecision || 'must_review';
    const shortTitle = seed.title.replace(/[（(].*?[）)]/g, '').trim().slice(0, 14);
    const kindLabel = KIND_LABELS[seed.targetKind] || '审批';
    setDecision(dec);
    setName(
      dec === 'suggest_approve'
        ? `同类${kindLabel}（${shortTitle}）建议通过`
        : dec === 'suggest_reject'
          ? `同类${kindLabel}（${shortTitle}）建议退回`
          : `同类${kindLabel}（${shortTitle}）必须亲审`
    );
    // Extract 1–2 concise default keywords from title
    const segments = seed.title
      .split(/[\s—\-：:【】()（）/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 12);
    setKeywordsText(segments.slice(0, 2).join('、'));
    setMatchKind(true);
    setMatchSource(Boolean(seed.sourceSystem && seed.sourceSystem !== '内部任务'));
    if (seed.targetKind === 'work_acceptance' && seed.evidenceCount === 0 && dec === 'suggest_reject') {
      setEvidenceMode('missing');
    } else if (seed.targetKind === 'work_acceptance' && dec === 'suggest_approve') {
      setEvidenceMode('require');
    } else {
      setEvidenceMode('any');
    }
    setPriorityOrder(dec === 'must_review' ? 18 : dec === 'suggest_reject' ? 22 : 45);
    setSuggestedNote(
      seed.suggestedNote ||
        (dec === 'suggest_approve'
          ? '符合我的审批标准，建议快速通过'
          : dec === 'suggest_reject'
            ? '不符合我的审批习惯，请补充完善后重提'
            : '')
    );
  }, [open, seed]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!seed) return;
    setSaving(true);
    try {
      const conditions: PersonalApprovalRuleConditions = {};
      if (matchKind) conditions.approvalKinds = [seed.targetKind];
      if (matchSource && seed.sourceSystem) conditions.sourceSystems = [seed.sourceSystem];
      const kws = splitKeywords(keywordsText);
      if (kws.length > 0) conditions.titleKeywords = kws;
      if (evidenceMode === 'require') conditions.requireEvidence = true;
      if (evidenceMode === 'missing') conditions.missingEvidenceOnly = true;

      const resp = await apiRequest<{ rule: PersonalApprovalRule }>('/approval-agent/distill-rule', {
        method: 'POST',
        body: {
          name: name.trim(),
          description: `从「${seed.title.slice(0, 32)}」的批复习惯一键沉淀`,
          priority: priorityOrder,
          decision,
          conditions,
          suggestedNote: suggestedNote.trim(),
        },
      });
      showToast(`已沉淀个人审批规则「${resp.rule.name}」`, 'success');
      onSaved(resp.rule);
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '沉淀规则失败', 'warning');
    } finally {
      setSaving(false);
    }
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      ariaLabel="将本次批复习惯一键沉淀为个人审批规则"
      className="max-w-xl"
    >
      {seed && (
        <form onSubmit={(e) => void handleSubmit(e)} className="bg-white rounded-lg border border-slate-200 shadow-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">一键沉淀为我的个人审批规则</h3>
              <p className="text-[13px] text-slate-500 mt-0.5">
                保存后，今后遇到同类审批事项时代理将自动按此规则预审分组
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭弹窗"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-4 text-[13px]">
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-slate-700">
              <div className="text-slate-500 text-xs">来源事项</div>
              <div className="font-medium text-slate-900 mt-0.5">{seed.title}</div>
              <div className="text-xs text-slate-500 mt-1">
                {KIND_LABELS[seed.targetKind]} · 来源 {seed.sourceSystem}
                {seed.priority ? ` · ${seed.priority}` : ''}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-slate-800">今后遇到同类事项，代理应判为</label>
              <div className="grid grid-cols-3 gap-2">
                {(['suggest_approve', 'suggest_reject', 'must_review'] as PersonalApprovalDecision[]).map((dec) => {
                  const active = decision === dec;
                  return (
                    <button
                      key={dec}
                      type="button"
                      onClick={() => setDecision(dec)}
                      className={`px-3 py-2 rounded-md border text-[13px] font-medium transition-colors whitespace-nowrap ${
                        active
                          ? dec === 'suggest_approve'
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : dec === 'suggest_reject'
                              ? 'bg-red-700 text-white border-red-700'
                              : 'bg-amber-600 text-white border-amber-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {DECISION_META[dec].label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2 space-y-1">
                <label className="block font-medium text-slate-800">规则名称</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:border-blue-700 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">匹配优先级（越小越优先）</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={priorityOrder}
                  onChange={(e) => setPriorityOrder(Number(e.target.value) || 25)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm tabular-nums focus:border-blue-700 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-slate-800">触发关键词（逗号或顿号分隔，命中其一即触发）</label>
              <input
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                placeholder="例如：采购、报价、付款、周报"
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={matchKind}
                  onChange={(e) => setMatchKind(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>限定审批类型：{KIND_LABELS[seed.targetKind]}</span>
              </label>
              <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={matchSource}
                  onChange={(e) => setMatchSource(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>限定来源系统：{seed.sourceSystem}</span>
              </label>
            </div>

            {seed.targetKind === 'work_acceptance' && (
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">交付佐证材料要求</label>
                <select
                  value={evidenceMode}
                  onChange={(e) => setEvidenceMode(e.target.value as 'any' | 'require' | 'missing')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm bg-white"
                >
                  <option value="any">不限是否提交佐证</option>
                  <option value="require">要求必须已提交交付佐证</option>
                  <option value="missing">仅当未提交交付佐证时触发</option>
                </select>
              </div>
            )}

            <div className="space-y-1">
              <label className="block font-medium text-slate-800">默认批示意见（批量签批时自动带入）</label>
              <input
                value={suggestedNote}
                onChange={(e) => setSuggestedNote(e.target.value)}
                placeholder="例如：符合标准，同意通过"
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:border-blue-700 focus:outline-none"
              />
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-200/70 rounded-md"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '确认沉淀到我的规则库'}</span>
            </button>
          </div>
        </form>
      )}
    </NativeDialog>
  );
}

interface RuleFormState {
  id: string | null;
  name: string;
  description: string;
  priority: number;
  decision: PersonalApprovalDecision;
  approvalKinds: ApprovalTargetKind[];
  priorities: Priority[];
  sourceSystemsText: string;
  titleKeywordsText: string;
  excludeKeywordsText: string;
  amountMinWan: string;
  amountMaxWan: string;
  evidenceMode: 'any' | 'require' | 'missing';
  overdueOnly: boolean;
  suggestedNote: string;
}

const EMPTY_RULE_FORM: RuleFormState = {
  id: null,
  name: '',
  description: '',
  priority: 40,
  decision: 'suggest_approve',
  approvalKinds: ['work_acceptance'],
  priorities: [],
  sourceSystemsText: '',
  titleKeywordsText: '',
  excludeKeywordsText: '',
  amountMinWan: '',
  amountMaxWan: '',
  evidenceMode: 'any',
  overdueOnly: false,
  suggestedNote: '',
};

export function PersonalApprovalAgentPanel({
  onInspectTarget,
  onPreReviewUpdated,
}: {
  onInspectTarget: (targetKey: string, targetKind: ApprovalTargetKind, targetId: string) => void;
  onPreReviewUpdated?: (data: PersonalApprovalPreReviewResponse) => void;
}) {
  const { llmStatus, showToast, refreshBootstrap, pendingSignature } = useAppStore(
    useShallow((s) => ({
      llmStatus: s.llmStatus,
      showToast: s.showToast,
      refreshBootstrap: s.refreshBootstrap,
      pendingSignature: `${s.workItems.filter((w) => w.status === '待验收').length}:${s.executions.length}:${s.workflowRuns.length}`,
    }))
  );

  const [subTab, setSubTab] = useState<'triage' | 'rules'>('triage');
  const [bucketFilter, setBucketFilter] = useState<'all' | PersonalApprovalDecision>('all');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [data, setData] = useState<PersonalApprovalPreReviewResponse | null>(null);

  // Batch sign-off state
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [batchNote, setBatchNote] = useState('');

  // Profile form state
  const [profileForm, setProfileForm] = useState<Omit<PersonalApprovalProfile, 'userId' | 'updatedAt'> | null>(null);
  const [compiledSummary, setCompiledSummary] = useState<string | null>(null);
  const [compiledDrafts, setCompiledDrafts] = useState<PersonalApprovalRuleDraft[]>([]);
  const [compileError, setCompileError] = useState<string | null>(null);

  // Rule editor dialog
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState<RuleFormState>(EMPTY_RULE_FORM);

  // Distill dialog
  const [distillSeed, setDistillSeed] = useState<DistillSeedItem | null>(null);

  const runPreReview = useCallback(
    async (opts?: { useAi?: boolean; silent?: boolean }) => {
      setBusyAction(opts?.useAi ? 'pre_review_ai' : 'pre_review');
      try {
        const resp = await apiRequest<PersonalApprovalPreReviewResponse>('/approval-agent/pre-review', {
          method: 'POST',
          body: { useAi: Boolean(opts?.useAi), persistHits: !opts?.silent },
        });
        const normalizedResp: PersonalApprovalPreReviewResponse = {
          ...resp,
          items: Array.isArray(resp?.items) ? resp.items : [],
          rules: Array.isArray(resp?.rules) ? resp.rules : [],
        };
        setData(normalizedResp);
        onPreReviewUpdated?.(normalizedResp);
        if (normalizedResp.profile) {
          setProfileForm({
            enabled: normalizedResp.profile.enabled,
            agentName: normalizedResp.profile.agentName,
            autonomyMode: normalizedResp.profile.autonomyMode,
            plainLanguagePreferences: normalizedResp.profile.plainLanguagePreferences,
            fallbackDecision: normalizedResp.profile.fallbackDecision,
            autoApproveMaxAmountWan: normalizedResp.profile.autoApproveMaxAmountWan,
            requireEvidenceForAcceptance: normalizedResp.profile.requireEvidenceForAcceptance,
            defaultApproveNote: normalizedResp.profile.defaultApproveNote,
            defaultRejectNote: normalizedResp.profile.defaultRejectNote,
          });
        }
        // Prune stale selections
        const validSet = new Set(normalizedResp.items.map((i) => i.targetKey));
        setSelectedKeys((prev) => {
          const next: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (v && validSet.has(k)) next[k] = true;
          }
          return next;
        });
        if (!opts?.silent && normalizedResp.summary) {
          showToast(
            opts?.useAi
              ? normalizedResp.summary.aiMessage
              : `预审完成：建议通过 ${normalizedResp.summary.suggestApproveCount} 项 · 建议退回 ${normalizedResp.summary.suggestRejectCount} 项 · 必须亲审 ${normalizedResp.summary.mustReviewCount} 项`,
            opts?.useAi && normalizedResp.summary.aiStatus === 'not_configured' ? 'warning' : 'success'
          );
        }
      } catch (err) {
        if (!opts?.silent) {
          showToast(err instanceof Error ? err.message : '加载个人审批代理失败', 'warning');
        }
      } finally {
        setLoading(false);
        setBusyAction(null);
      }
    },
    [onPreReviewUpdated, showToast]
  );

  useEffect(() => {
    void runPreReview({ useAi: false, silent: true });
  }, [runPreReview]);

  useRefreshOnModuleReactivated(() => {
    void runPreReview({ useAi: false, silent: true });
  }, pendingSignature);

  const items = Array.isArray(data?.items) ? data.items : [];
  const rules = Array.isArray(data?.rules) ? data.rules : [];
  const safeCompiledDrafts = Array.isArray(compiledDrafts) ? compiledDrafts : [];
  const summary = data?.summary;

  const visibleItems = useMemo(() => {
    const filtered =
      bucketFilter === 'all' ? items : items.filter((i) => i.decision === bucketFilter);
    const rank: Record<PersonalApprovalDecision, number> = {
      suggest_approve: 1,
      suggest_reject: 2,
      must_review: 3,
    };
    return filtered.toSorted((a, b) => rank[a.decision] - rank[b.decision]);
  }, [items, bucketFilter]);

  const selectableApproveItems = useMemo(
    () => items.filter((i) => i.decision === 'suggest_approve' && i.canDirectDecide),
    [items]
  );
  const selectableRejectItems = useMemo(
    () => items.filter((i) => i.decision === 'suggest_reject' && i.canDirectDecide),
    [items]
  );

  const selectedItems = useMemo(
    () => items.filter((i) => selectedKeys[i.targetKey] && i.canDirectDecide),
    [items, selectedKeys]
  );

  const toggleSelectAllBucket = (decision: 'suggest_approve' | 'suggest_reject') => {
    const pool = decision === 'suggest_approve' ? selectableApproveItems : selectableRejectItems;
    const allSelected = pool.length > 0 && pool.every((i) => selectedKeys[i.targetKey]);
    setSelectedKeys((prev) => {
      const next = { ...prev };
      for (const item of pool) {
        if (allSelected) delete next[item.targetKey];
        else next[item.targetKey] = true;
      }
      return next;
    });
  };

  const executeBatchDecision = async (
    action: 'approve' | 'reject',
    targetItems: PersonalApprovalPreReviewItem[]
  ) => {
    const actionable = targetItems.filter((i) => i.canDirectDecide);
    if (actionable.length === 0) {
      showToast('当前未勾选可直接签批的事项', 'warning');
      return;
    }
    setBusyAction(`batch_${action}`);
    try {
      const result = await apiRequest<PersonalApprovalBatchDecideResult>('/approval-agent/batch-decide', {
        method: 'POST',
        body: {
          action,
          noteOverride: batchNote.trim() || undefined,
          items: actionable.map((i) => ({
            targetKind: i.targetKind,
            targetId: i.targetId,
            stepId: i.stepId,
            note: batchNote.trim() || i.suggestedNote || undefined,
          })),
        },
      });
      await refreshBootstrap();
      setSelectedKeys({});
      setBatchNote('');
      await runPreReview({ useAi: false, silent: true });
      if (result.failedCount === 0) {
        showToast(
          `已完成批量${action === 'approve' ? '批准' : '退回'}：成功处理 ${result.succeededCount} 项并写入不可篡改审计日志`,
          'success'
        );
      } else {
        const firstErr = result.results.find((r) => !r.ok)?.message || '';
        showToast(
          `批量处理完成：成功 ${result.succeededCount} 项，失败 ${result.failedCount} 项（${firstErr}）`,
          'warning'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量签批失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profileForm) return;
    setBusyAction('save_profile');
    try {
      await apiRequest('/approval-agent/profile', {
        method: 'PUT',
        body: profileForm,
      });
      showToast('已保存我的审批代理偏好设置，正在重新预审待办', 'success');
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存偏好配置失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompilePreferences = async () => {
    if (!profileForm?.plainLanguagePreferences.trim()) {
      showToast('请先写下你的大白话审批习惯', 'warning');
      return;
    }
    setBusyAction('compile_ai');
    setCompileError(null);
    setCompiledDrafts([]);
    try {
      const resp = await apiRequest<{
        summary: string;
        drafts: PersonalApprovalRuleDraft[];
        modelUsed: string;
      }>('/approval-agent/compile-preference', {
        method: 'POST',
        body: { plainLanguagePreferences: profileForm.plainLanguagePreferences },
      });
      const drafts = Array.isArray(resp?.drafts) ? resp.drafts : [];
      const summaryText =
        typeof resp?.summary === 'string' && resp.summary.trim()
          ? resp.summary.trim()
          : '已完成个人审批偏好结构化拆解';
      const modelLabel = typeof resp?.modelUsed === 'string' && resp.modelUsed ? `（模型：${resp.modelUsed}）` : '';
      setCompiledSummary(`${summaryText}${modelLabel}`);
      setCompiledDrafts(drafts);
      if (drafts.length === 0) {
        showToast('未从描述中提取到可执行的条件规则，请补充更明确的类型、关键词或金额', 'warning');
      } else {
        showToast(`AI 已编译出 ${drafts.length} 条结构化规则草案，请核对后一键入库`, 'success');
      }
    } catch (err) {
      const msg =
        err instanceof ApiRequestError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'AI 规则编译失败';
      setCompileError(msg);
      showToast(msg, 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdoptDraft = async (draft: PersonalApprovalRuleDraft, idx: number) => {
    setBusyAction(`adopt_${idx}`);
    try {
      await apiRequest('/approval-agent/rules', {
        method: 'POST',
        body: {
          ...draft,
          sourceOrigin: 'ai_compiled',
        },
      });
      setCompiledDrafts((prev) => (Array.isArray(prev) ? prev.filter((_, i) => i !== idx) : []));
      showToast(`已采纳规则「${draft.name}」并加入个人规则库`, 'success');
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '采纳规则失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const openCreateRuleModal = () => {
    setRuleForm(EMPTY_RULE_FORM);
    setRuleDialogOpen(true);
  };

  const openEditRuleModal = (rule: PersonalApprovalRule) => {
    const c = rule.conditions || {};
    setRuleForm({
      id: rule.id,
      name: rule.name,
      description: rule.description,
      priority: rule.priority,
      decision: rule.decision,
      approvalKinds: c.approvalKinds || [],
      priorities: c.priorities || [],
      sourceSystemsText: (c.sourceSystems || []).join('、'),
      titleKeywordsText: (c.titleKeywords || []).join('、'),
      excludeKeywordsText: (c.excludeKeywords || []).join('、'),
      amountMinWan: c.amountMinWan !== null && c.amountMinWan !== undefined ? String(c.amountMinWan) : '',
      amountMaxWan: c.amountMaxWan !== null && c.amountMaxWan !== undefined ? String(c.amountMaxWan) : '',
      evidenceMode: c.missingEvidenceOnly ? 'missing' : c.requireEvidence ? 'require' : 'any',
      overdueOnly: Boolean(c.overdueOnly),
      suggestedNote: rule.suggestedNote,
    });
    setRuleDialogOpen(true);
  };

  const handleSaveRuleForm = async (e: FormEvent) => {
    e.preventDefault();
    const conditions: PersonalApprovalRuleConditions = {};
    if (ruleForm.approvalKinds.length > 0) conditions.approvalKinds = ruleForm.approvalKinds;
    if (ruleForm.priorities.length > 0) conditions.priorities = ruleForm.priorities;
    const sources = splitKeywords(ruleForm.sourceSystemsText);
    if (sources.length > 0) conditions.sourceSystems = sources;
    const kws = splitKeywords(ruleForm.titleKeywordsText);
    if (kws.length > 0) conditions.titleKeywords = kws;
    const exKws = splitKeywords(ruleForm.excludeKeywordsText);
    if (exKws.length > 0) conditions.excludeKeywords = exKws;
    if (ruleForm.amountMinWan.trim() !== '') conditions.amountMinWan = Number(ruleForm.amountMinWan);
    if (ruleForm.amountMaxWan.trim() !== '') conditions.amountMaxWan = Number(ruleForm.amountMaxWan);
    if (ruleForm.evidenceMode === 'require') conditions.requireEvidence = true;
    if (ruleForm.evidenceMode === 'missing') conditions.missingEvidenceOnly = true;
    if (ruleForm.overdueOnly) conditions.overdueOnly = true;

    setBusyAction('save_rule');
    try {
      if (ruleForm.id) {
        await apiRequest(`/approval-agent/rules/${ruleForm.id}`, {
          method: 'PUT',
          body: {
            name: ruleForm.name.trim(),
            description: ruleForm.description.trim(),
            priority: Number(ruleForm.priority) || 50,
            decision: ruleForm.decision,
            conditions,
            suggestedNote: ruleForm.suggestedNote.trim(),
          },
        });
        showToast(`已更新审批规则「${ruleForm.name.trim()}」`, 'success');
      } else {
        await apiRequest('/approval-agent/rules', {
          method: 'POST',
          body: {
            name: ruleForm.name.trim(),
            description: ruleForm.description.trim(),
            priority: Number(ruleForm.priority) || 50,
            decision: ruleForm.decision,
            conditions,
            suggestedNote: ruleForm.suggestedNote.trim(),
            sourceOrigin: 'manual',
          },
        });
        showToast(`已新增个人审批规则「${ruleForm.name.trim()}」`, 'success');
      }
      setRuleDialogOpen(false);
      await runPreReview({ useAi: false, silent: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存规则失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleRule = async (rule: PersonalApprovalRule) => {
    setBusyAction(`toggle_${rule.id}`);
    try {
      await apiRequest(`/approval-agent/rules/${rule.id}`, {
        method: 'PUT',
        body: { enabled: !rule.enabled },
      });
      await runPreReview({ useAi: false, silent: true });
      showToast(rule.enabled ? `已停用规则「${rule.name}」` : `已启用规则「${rule.name}」`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换规则状态失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteRule = async (rule: PersonalApprovalRule) => {
    setBusyAction(`del_${rule.id}`);
    try {
      await apiRequest(`/approval-agent/rules/${rule.id}`, { method: 'DELETE' });
      await runPreReview({ useAi: false, silent: true });
      showToast(`已删除规则「${rule.name}」`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除规则失败', 'warning');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Sub-Navigation & Engine Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-md text-[13px]">
            <button
              type="button"
              onClick={() => setSubTab('triage')}
              className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                subTab === 'triage'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              智能预审与批量签批 ({summary?.totalPending ?? items.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('rules')}
              className={`px-3 py-1.5 rounded font-medium transition-colors whitespace-nowrap tabular-nums ${
                subTab === 'rules'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              规则库与大白话偏好 ({rules.filter((r) => r.enabled).length}/{rules.length})
            </button>
          </div>

          {data?.profile && (
            <span className="text-[13px] text-slate-500">
              {data.profile.agentName} · {data.profile.enabled ? '已启用' : '已暂停'} · 免亲审上限{' '}
              <span className="font-medium text-slate-700 tabular-nums">
                {data.profile.autoApproveMaxAmountWan} 万元
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void runPreReview({ useAi: false })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'pre_review' ? 'animate-spin' : ''}`} />
            <span>按规则预审</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void runPreReview({ useAi: true })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap disabled:bg-blue-300"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{busyAction === 'pre_review_ai' ? 'AI 联合预审中...' : '规则 + AI 联合预审'}</span>
          </button>
        </div>
      </div>

      {/* Sub-Tab 1: Triage & Batch Sign-Off */}
      {subTab === 'triage' && (
        <div className="space-y-4">
          {/* 3-Bucket Interactive Triage Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border border-slate-200 rounded-lg bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setBucketFilter(bucketFilter === 'suggest_approve' ? 'all' : 'suggest_approve')}
              className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
                bucketFilter === 'suggest_approve' ? 'bg-emerald-50/50' : ''
              }`}
            >
              <div className="flex items-center justify-between text-[13px] font-medium text-slate-600">
                <span>建议通过</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-emerald-700 tabular-nums">
                  {summary?.suggestApproveCount ?? 0}
                </span>
                <span className="text-[13px] text-slate-500">项符合通过习惯，支持一键批复</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setBucketFilter(bucketFilter === 'suggest_reject' ? 'all' : 'suggest_reject')}
              className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
                bucketFilter === 'suggest_reject' ? 'bg-red-50/50' : ''
              }`}
            >
              <div className="flex items-center justify-between text-[13px] font-medium text-slate-600">
                <span>建议退回</span>
                <XCircle className="w-4 h-4 text-red-600 shrink-0" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-red-700 tabular-nums">
                  {summary?.suggestRejectCount ?? 0}
                </span>
                <span className="text-[13px] text-slate-500">项缺材料或触碰退回条件</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setBucketFilter(bucketFilter === 'must_review' ? 'all' : 'must_review')}
              className={`px-5 py-4 text-left transition-colors hover:bg-slate-50 ${
                bucketFilter === 'must_review' ? 'bg-amber-50/50' : ''
              }`}
            >
              <div className="flex items-center justify-between text-[13px] font-medium text-slate-600">
                <span>必须亲审</span>
                <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-amber-700 tabular-nums">
                  {summary?.mustReviewCount ?? 0}
                </span>
                <span className="text-[13px] text-slate-500">项高风险/大额/未命中规则需亲审</span>
              </div>
            </button>
          </div>

          {/* Honest AI Status Note when AI was invoked or unconfigured */}
          {summary && summary.aiStatus !== 'skipped' && (
            <div
              className={`px-4 py-2.5 rounded-md border text-[13px] flex items-center justify-between gap-3 ${
                summary.aiStatus === 'completed'
                  ? 'bg-blue-50/50 border-blue-200 text-slate-700'
                  : 'bg-amber-50/60 border-amber-200 text-amber-900'
              }`}
            >
              <span>{summary.aiMessage}</span>
              <span className="text-xs text-slate-500 tabular-nums shrink-0">
                规则命中 {summary.ruleMatchedCount} 项 · AI 补充 {summary.aiEvaluatedCount} 项
              </span>
            </div>
          )}

          {/* Quick Batch Action Bar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-4 py-3 rounded-lg border border-slate-200 bg-slate-50/70">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <button
                type="button"
                onClick={() => setBucketFilter('all')}
                className={`px-2.5 py-1 rounded-md transition-colors whitespace-nowrap ${
                  bucketFilter === 'all' ? 'bg-[#21569E] text-white font-medium shadow-xs' : 'text-slate-600 hover:bg-[#E8EFF8] hover:text-[#0D306F]'
                }`}
              >
                全部分组 ({items.length})
              </button>
              {selectableApproveItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => toggleSelectAllBucket('suggest_approve')}
                  className="px-2.5 py-1 rounded-md border border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50 font-medium whitespace-nowrap"
                >
                  {selectableApproveItems.every((i) => selectedKeys[i.targetKey])
                    ? '取消全选建议通过'
                    : `勾选全部建议通过 (${selectableApproveItems.length})`}
                </button>
              )}
              {selectableRejectItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => toggleSelectAllBucket('suggest_reject')}
                  className="px-2.5 py-1 rounded-md border border-red-200 bg-white text-red-700 hover:bg-red-50 font-medium whitespace-nowrap"
                >
                  {selectableRejectItems.every((i) => selectedKeys[i.targetKey])
                    ? '取消全选建议退回'
                    : `勾选全部建议退回 (${selectableRejectItems.length})`}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedItems.length > 0 && (
                <input
                  value={batchNote}
                  onChange={(e) => setBatchNote(e.target.value)}
                  placeholder="统一批量批示意见（留空则沿用规则默认意见）"
                  className="px-3 py-1.5 text-[13px] bg-white border border-slate-300 rounded-md w-64 focus:border-blue-700 focus:outline-none"
                />
              )}
              <button
                type="button"
                disabled={
                  busyAction !== null ||
                  (selectedItems.length === 0 && selectableApproveItems.length === 0)
                }
                onClick={() =>
                  void executeBatchDecision(
                    'approve',
                    selectedItems.length > 0 ? selectedItems : selectableApproveItems
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors whitespace-nowrap tabular-nums"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {busyAction === 'batch_approve'
                    ? '正在批量批准...'
                    : selectedItems.length > 0
                      ? `批量批准所选 (${selectedItems.length})`
                      : `一键批准全部建议通过 (${selectableApproveItems.length})`}
                </span>
              </button>
              {(selectedItems.length > 0 || selectableRejectItems.length > 0) && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void executeBatchDecision(
                      'reject',
                      selectedItems.length > 0 ? selectedItems : selectableRejectItems
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap tabular-nums"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === 'batch_reject'
                      ? '正在批量退回...'
                      : selectedItems.length > 0
                        ? `批量退回所选 (${selectedItems.length})`
                        : `一键退回全部建议退回 (${selectableRejectItems.length})`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Pending Approvals Triage List */}
          {loading ? (
            <div className="py-12 text-center text-[13px] text-slate-500">正在按个人审批规则预审待办事项...</div>
          ) : visibleItems.length === 0 ? (
            <div className="py-12 text-center border border-slate-200 rounded-lg bg-white space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
              <div className="text-sm font-semibold text-slate-900">当前分组暂无待审批事项</div>
              <p className="text-[13px] text-slate-500">
                所有符合该分组条件的审批已处理完毕，你可以切换到「规则库与大白话偏好」调整个人审批策略。
              </p>
            </div>
          ) : (
            <div className="border border-slate-200 rounded-lg bg-white divide-y divide-slate-200 overflow-hidden">
              {visibleItems.map((item) => {
                const decMeta = DECISION_META[item.decision];
                const isChecked = Boolean(selectedKeys[item.targetKey]);
                const canBatchCheck = item.canDirectDecide && item.decision !== 'must_review';
                return (
                  <div key={item.targetKey} className="px-5 py-4 hover:bg-slate-50/70 transition-colors">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div className="pt-0.5 shrink-0">
                          <input
                            type="checkbox"
                            disabled={!canBatchCheck}
                            checked={isChecked}
                            title={
                              canBatchCheck
                                ? '勾选加入批量签批'
                                : '「必须亲审」或需补齐要素的事项不可盲批，请点右侧查看详情后亲审'
                            }
                            onChange={(e) => {
                              setSelectedKeys((prev) => {
                                const next = { ...prev };
                                if (e.target.checked) next[item.targetKey] = true;
                                else delete next[item.targetKey];
                                return next;
                              });
                            }}
                            className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[13px] font-semibold ${decMeta.textClass}`}>
                              {decMeta.label}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-sm font-semibold text-slate-900">
                              {item.title}
                            </span>
                            {item.priority && <PriorityBadge priority={item.priority} />}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-slate-500">
                            <span>{KIND_LABELS[item.targetKind]}</span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span>来源 {item.sourceSystem}</span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span>责任人 <span className="text-slate-800">{item.ownerName}</span></span>
                            {item.targetKind === 'work_acceptance' && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className={item.evidenceCount === 0 ? 'text-red-700 font-medium' : 'tabular-nums'}>
                                  佐证 {item.evidenceCount} 份
                                </span>
                              </>
                            )}
                            {item.extractedAmountWan !== null && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className="text-amber-700 font-medium tabular-nums">
                                  识别金额 {item.extractedAmountWan} 万元
                                </span>
                              </>
                            )}
                            {item.dateLabel && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">·</span>
                                <span className="tabular-nums">{item.dateLabel}</span>
                              </>
                            )}
                          </div>

                          <div className={`px-3 py-2 rounded-md border text-[13px] leading-relaxed ${decMeta.subtleBg} ${decMeta.borderClass}`}>
                            <div className="text-slate-800">
                              <span className="font-medium">预审依据：</span>
                              {item.reason}
                            </div>
                            {Array.isArray(item.riskFlags) && item.riskFlags.length > 0 && (
                              <div className="text-xs text-slate-600 mt-1">
                                风险提示：{item.riskFlags.join(' · ')}
                              </div>
                            )}
                            {item.suggestedNote && (
                              <div className="text-xs text-slate-600 mt-0.5">
                                拟带入批示：{item.suggestedNote}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0 pl-7 lg:pl-0">
                        {item.canDirectDecide && (
                          <>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void executeBatchDecision('approve', [item])}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>批准</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void executeBatchDecision('reject', [item])}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>退回</span>
                            </button>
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
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>沉淀新规则</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onInspectTarget(item.targetKey, item.targetKind, item.targetId)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                        >
                          <span>亲审详情</span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Sub-Tab 2: Plain-Language Preferences + Personal Approval Rule Library */}
      {subTab === 'rules' && profileForm && (
        <div className="space-y-6">
          {/* A. Plain-Language Habits & Personal Safety Guardrails */}
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="border border-slate-200 rounded-lg bg-white p-5 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">大白话审批偏好与安全底线</h3>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  像交代秘书一样写下你的审批习惯；AI 联合预审会按你的习惯分类，并严格遵守你设定的金额与佐证底线
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={profileForm.enabled}
                  onChange={(e) => setProfileForm({ ...profileForm, enabled: e.target.checked })}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>启用我的审批代理</span>
              </label>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="plain-pref-input" className="text-[13px] font-medium text-slate-800">
                  我的大白话审批习惯（支持直接用自然语言描述）
                </label>
                <span className="text-xs text-slate-500">
                  {llmStatus?.configured
                    ? `已接入真实模型（${llmStatus.model}），支持一键编译为规则`
                    : '未配置大模型密钥时仅运行下方确定性规则库'}
                </span>
              </div>
              <textarea
                id="plain-pref-input"
                rows={4}
                value={profileForm.plainLanguagePreferences}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, plainLanguagePreferences: e.target.value })
                }
                placeholder="例如：1. 常规验收若已上传佐证材料且不涉及付款合同，归入建议通过；2. 没有交付佐证的验收申请直接归入建议退回；3. 涉及采购预算或超过 5 万元的一律留给我亲审。"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none leading-relaxed"
              />
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500">常用习惯快速追加：</span>
                {QUICK_HABIT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl}
                    type="button"
                    onClick={() =>
                      setProfileForm((prev) =>
                        prev
                          ? {
                              ...prev,
                              plainLanguagePreferences: prev.plainLanguagePreferences
                                ? `${prev.plainLanguagePreferences}\n- ${tpl}`
                                : `- ${tpl}`,
                            }
                          : prev
                      )
                    }
                    className="text-xs text-slate-600 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 px-2.5 py-1 rounded transition-colors text-left"
                  >
                    + {tpl.slice(0, 24)}…
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1 text-[13px]">
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">审批代理名称</label>
                <input
                  value={profileForm.agentName}
                  onChange={(e) => setProfileForm({ ...profileForm, agentName: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">个人免亲审金额上限（万元）</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={100000}
                  value={profileForm.autoApproveMaxAmountWan}
                  onChange={(e) =>
                    setProfileForm({
                      ...profileForm,
                      autoApproveMaxAmountWan: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">未命中规则时的兜底分类</label>
                <select
                  value={profileForm.fallbackDecision}
                  onChange={(e) =>
                    setProfileForm({
                      ...profileForm,
                      fallbackDecision: e.target.value as PersonalApprovalDecision,
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm bg-white"
                >
                  <option value="must_review">必须亲审（推荐，稳妥把关）</option>
                  <option value="suggest_approve">建议通过</option>
                  <option value="suggest_reject">建议退回</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[13px]">
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">批量批准默认批示语</label>
                <input
                  value={profileForm.defaultApproveNote}
                  onChange={(e) => setProfileForm({ ...profileForm, defaultApproveNote: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">批量退回默认批示语</label>
                <input
                  value={profileForm.defaultRejectNote}
                  onChange={(e) => setProfileForm({ ...profileForm, defaultRejectNote: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={profileForm.requireEvidenceForAcceptance}
                onChange={(e) =>
                  setProfileForm({
                    ...profileForm,
                    requireEvidenceForAcceptance: e.target.checked,
                  })
                }
                className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span>硬性底线：成果验收类审批未附任何交付佐证材料时，绝不归入「建议通过」（自动转为建议退回）</span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleCompilePreferences()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{busyAction === 'compile_ai' ? 'AI 解析中...' : 'AI 将大白话编译为结构化规则'}</span>
              </button>
              <button
                type="submit"
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md transition-colors whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{busyAction === 'save_profile' ? '保存中...' : '保存个人偏好配置'}</span>
              </button>
            </div>

            {compileError && (
              <div className="p-3 rounded-md border border-amber-200 bg-amber-50/70 text-[13px] text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>{compileError}</span>
              </div>
            )}

            {safeCompiledDrafts.length > 0 && (
              <div className="border border-blue-200 rounded-md bg-blue-50/40 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[13px] font-semibold text-slate-900">
                    AI 解析出的规则草案（{safeCompiledDrafts.length} 条）
                  </div>
                  <button
                    type="button"
                    onClick={() => setCompiledDrafts([])}
                    className="text-xs text-slate-500 hover:text-slate-800"
                  >
                    收起
                  </button>
                </div>
                {compiledSummary && <p className="text-xs text-slate-600">{compiledSummary}</p>}
                <div className="divide-y divide-blue-100 border border-blue-100 rounded-md bg-white">
                  {safeCompiledDrafts.map((d, idx) => {
                    const draftMeta = DECISION_META[d.decision] || DECISION_META.must_review;
                    return (
                    <div key={idx} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-[13px]">
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-slate-900">
                          <span className={draftMeta.textClass}>
                            {draftMeta.label}
                          </span>
                          {' · '}
                          {d.name}
                        </div>
                        <div className="text-xs text-slate-500">
                          优先级 #{d.priority} · {formatRuleConditionsSummary(d.conditions)}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleAdoptDraft(d, idx)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md whitespace-nowrap shrink-0"
                      >
                        采纳并入库
                      </button>
                    </div>
                    );
                  })}
                </div>
              </div>
            )}
          </form>

          {/* B. Personal Approval Rules Library */}
          <div className="border border-slate-200 rounded-lg bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  我的个人审批规则库（{rules.length} 条）
                </h3>
                <p className="text-[13px] text-slate-500 mt-0.5">
                  按优先级数字从小到大依次匹配，命中第一条启用规则即输出分类结论；完全确定性执行、可随时启停与追溯
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateRuleModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>新建审批规则</span>
              </button>
            </div>

            {rules.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-slate-500">
                暂无个人审批规则，点击右上角「新建审批规则」添加第一条规则。
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {rules.map((rule) => {
                  const meta = DECISION_META[rule.decision];
                  return (
                    <div
                      key={rule.id}
                      className={`px-5 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                        rule.enabled ? 'bg-white' : 'bg-slate-50/70 opacity-70'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-[13px]">
                          <span className="font-mono text-xs text-slate-500 tabular-nums">
                            #{rule.priority}
                          </span>
                          <span className={`font-semibold ${meta.textClass}`}>{meta.label}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="font-semibold text-slate-900">{rule.name}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-xs text-slate-500">{ORIGIN_LABELS[rule.sourceOrigin]}</span>
                        </div>
                        <div className="text-[13px] text-slate-600">
                          触发条件：{formatRuleConditionsSummary(rule.conditions)}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-500 tabular-nums">
                          <span>已命中 {rule.hitCount} 次</span>
                          {rule.suggestedNote && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span>默认批示：{rule.suggestedNote}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleToggleRule(rule)}
                          className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                            rule.enabled
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {rule.enabled ? '已启用' : '已停用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditRuleModal(rule)}
                          aria-label={`编辑规则 ${rule.name}`}
                          className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-slate-100 rounded-md"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleDeleteRule(rule)}
                          aria-label={`删除规则 ${rule.name}`}
                          className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md"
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
      )}

      {/* Rule Create / Edit Modal */}
      <NativeDialog
        open={ruleDialogOpen}
        onClose={() => setRuleDialogOpen(false)}
        ariaLabel={ruleForm.id ? '编辑个人审批规则' : '新建个人审批规则'}
        className="max-w-2xl"
      >
        <form
          onSubmit={(e) => void handleSaveRuleForm(e)}
          className="bg-white rounded-lg border border-slate-200 shadow-xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-blue-700" />
              <h3 className="text-base font-semibold text-slate-900">
                {ruleForm.id ? '编辑个人审批规则' : '新建个人审批规则'}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setRuleDialogOpen(false)}
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-[13px]">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div className="sm:col-span-3 space-y-1">
                <label className="block font-medium text-slate-800">规则名称 *</label>
                <input
                  required
                  value={ruleForm.name}
                  onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
                  placeholder="例如：5万以下常规验收且材料齐全建议通过"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">优先级（1-999）</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={ruleForm.priority}
                  onChange={(e) => setRuleForm({ ...ruleForm, priority: Number(e.target.value) || 50 })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-slate-800">命中后的预审判定 *</label>
              <div className="grid grid-cols-3 gap-2">
                {(['suggest_approve', 'suggest_reject', 'must_review'] as PersonalApprovalDecision[]).map((dec) => {
                  const active = ruleForm.decision === dec;
                  return (
                    <button
                      key={dec}
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, decision: dec })}
                      className={`px-3 py-2 rounded-md border font-medium transition-colors ${
                        active
                          ? dec === 'suggest_approve'
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : dec === 'suggest_reject'
                              ? 'bg-red-700 text-white border-red-700'
                              : 'bg-amber-600 text-white border-amber-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {DECISION_META[dec].label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-slate-800">适用审批类型（不选表示不限）</label>
              <div className="flex flex-wrap gap-2">
                {(['work_acceptance', 'agent_step', 'workflow_approval', 'discovery'] as ApprovalTargetKind[]).map(
                  (k) => {
                    const active = ruleForm.approvalKinds.includes(k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() =>
                          setRuleForm((prev) => ({
                            ...prev,
                            approvalKinds: active
                              ? prev.approvalKinds.filter((x) => x !== k)
                              : [...prev.approvalKinds, k],
                          }))
                        }
                        className={`px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                          active
                            ? 'bg-blue-700 text-white border-blue-700'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {KIND_LABELS[k]}
                      </button>
                    );
                  }
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-slate-800">适用优先级（不选表示不限）</label>
              <div className="flex flex-wrap gap-2">
                {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => {
                  const active = ruleForm.priorities.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() =>
                        setRuleForm((prev) => ({
                          ...prev,
                          priorities: active
                            ? prev.priorities.filter((x) => x !== p)
                            : [...prev.priorities, p],
                        }))
                      }
                      className={`px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                        active
                          ? 'bg-[#21569E] text-white border-[#21569E]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {p}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">命中关键词（逗号/顿号分隔）</label>
                <input
                  value={ruleForm.titleKeywordsText}
                  onChange={(e) => setRuleForm({ ...ruleForm, titleKeywordsText: e.target.value })}
                  placeholder="例如：合同、付款、采购、报价"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">排除敏感词（出现则不命中）</label>
                <input
                  value={ruleForm.excludeKeywordsText}
                  onChange={(e) => setRuleForm({ ...ruleForm, excludeKeywordsText: e.target.value })}
                  placeholder="例如：解约、赔付、删除"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">来源系统（选填）</label>
                <input
                  value={ruleForm.sourceSystemsText}
                  onChange={(e) => setRuleForm({ ...ruleForm, sourceSystemsText: e.target.value })}
                  placeholder="例如：金蝶云星空、泛微OA"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">最低金额（万元，选填）</label>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  value={ruleForm.amountMinWan}
                  onChange={(e) => setRuleForm({ ...ruleForm, amountMinWan: e.target.value })}
                  placeholder="如 10"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">最高金额（万元，选填）</label>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  value={ruleForm.amountMaxWan}
                  onChange={(e) => setRuleForm({ ...ruleForm, amountMaxWan: e.target.value })}
                  placeholder="如 5"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div className="space-y-1">
                <label className="block font-medium text-slate-800">交付佐证材料条件</label>
                <select
                  value={ruleForm.evidenceMode}
                  onChange={(e) =>
                    setRuleForm({ ...ruleForm, evidenceMode: e.target.value as 'any' | 'require' | 'missing' })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm bg-white"
                >
                  <option value="any">不限佐证状态</option>
                  <option value="require">必须已提交交付佐证</option>
                  <option value="missing">仅当缺少交付佐证时触发</option>
                </select>
              </div>
              <label className="flex items-center gap-2 pt-5 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ruleForm.overdueOnly}
                  onChange={(e) => setRuleForm({ ...ruleForm, overdueOnly: e.target.checked })}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <span>仅针对已超期事项触发</span>
              </label>
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-slate-800">命中后的默认批示意见（选填）</label>
              <input
                value={ruleForm.suggestedNote}
                onChange={(e) => setRuleForm({ ...ruleForm, suggestedNote: e.target.value })}
                placeholder="例如：交付佐证齐全，符合验收要求，批准通过"
                className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm"
              />
            </div>
          </div>

          <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setRuleDialogOpen(false)}
              className="px-3.5 py-2 text-[13px] font-medium text-slate-600 hover:bg-slate-200/70 rounded-md"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-300 rounded-md"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{busyAction === 'save_rule' ? '保存中...' : '保存规则'}</span>
            </button>
          </div>
        </form>
      </NativeDialog>

      {/* One-Click Distill Rule Modal */}
      <DistillApprovalRuleDialog
        open={Boolean(distillSeed)}
        seed={distillSeed}
        onClose={() => setDistillSeed(null)}
        onSaved={() => {
          void runPreReview({ useAi: false, silent: true });
        }}
      />
    </div>
  );
}
