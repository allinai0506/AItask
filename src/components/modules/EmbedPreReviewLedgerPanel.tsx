import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import type {
  EmbedPreReviewFeedbackAction,
  EmbedPreReviewLedgerEntry,
  EmbedPreReviewLedgerResponse,
  PersonalApprovalDecision,
  PersonalApprovalRule,
} from '../../types/domain';
import { btnPrimary, btnSecondary, inputCls } from '../shared/ui';

const DECISION_META: Record<PersonalApprovalDecision, { label: string; badgeCls: string; icon: typeof CheckCircle2 }> = {
  suggest_approve: {
    label: '建议通过',
    badgeCls: 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]',
    icon: CheckCircle2,
  },
  suggest_reject: {
    label: '建议退回',
    badgeCls: 'bg-[#FFF1F2] border-[#FECDD3] text-[#9F1239]',
    icon: XCircle,
  },
  must_review: {
    label: '必须亲审',
    badgeCls: 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]',
    icon: AlertTriangle,
  },
};

const FEEDBACK_META: Record<EmbedPreReviewFeedbackAction | 'pending', { label: string; cls: string }> = {
  adopted_direct: { label: '直接采纳', cls: 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' },
  adopted_edited: { label: '改写采纳', cls: 'bg-[#EEF4FB] border-[#C7D9F1] text-[#174A8D]' },
  ignored: { label: '已忽略', cls: 'bg-[#F1F5F9] border-[#CBD5E1] text-[#475569]' },
  pending: { label: '待反馈', cls: 'bg-white border-[#DCE5F2] text-[#697D9B]' },
};

interface DistillDraftState {
  entry: EmbedPreReviewLedgerEntry;
  name: string;
  priority: number;
  decision: PersonalApprovalDecision;
  keyword: string;
  suggestedNote: string;
}

export function EmbedPreReviewLedgerPanel() {
  const currentUserId = useAppStore((s) => s.currentUserId);
  const [scope, setScope] = useState<'self' | 'enterprise'>('self');
  const [decisionFilter, setDecisionFilter] = useState<'' | PersonalApprovalDecision>('');
  const [feedbackFilter, setFeedbackFilter] = useState<'' | EmbedPreReviewFeedbackAction | 'pending'>('');
  const [data, setData] = useState<EmbedPreReviewLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [distillDraft, setDistillDraft] = useState<DistillDraftState | null>(null);
  const [distilling, setDistilling] = useState(false);
  const [distillError, setDistillError] = useState<string | null>(null);

  const loadLedger = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('scope', scope);
      params.set('limit', '100');
      if (decisionFilter) params.set('decision', decisionFilter);
      if (feedbackFilter) params.set('feedbackAction', feedbackFilter);
      const res = await apiRequest<EmbedPreReviewLedgerResponse>(`/approval-agent/embed-ledger?${params.toString()}`, {
        skipCache: true,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载副驾预审台账失败');
    } finally {
      setLoading(false);
    }
  }, [scope, decisionFilter, feedbackFilter]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  const openDistillModal = (entry: EmbedPreReviewLedgerEntry) => {
    setDistillError(null);
    setDistillDraft({
      entry,
      name: `${entry.sourceSystem} · ${entry.processType || entry.title}`.slice(0, 72),
      priority: 25,
      decision: entry.decision,
      keyword: (entry.processType || '').slice(0, 20),
      suggestedNote: (entry.finalOpinion || entry.suggestedNote || '').slice(0, 200),
    });
  };

  const handleConfirmDistill = async (e: FormEvent) => {
    e.preventDefault();
    if (!distillDraft) return;
    setDistilling(true);
    setDistillError(null);
    try {
      const kw = distillDraft.keyword.trim();
      const conditions = {
        sourceSystems: [distillDraft.entry.sourceSystem],
        ...(kw ? { keywords: [kw] } : {}),
      };
      const res = await apiRequest<{ rule: PersonalApprovalRule; entry: EmbedPreReviewLedgerEntry }>(
        `/approval-agent/embed-ledger/${encodeURIComponent(distillDraft.entry.id)}/distill-rule`,
        {
          method: 'POST',
          skipCache: true,
          body: {
            name: distillDraft.name.trim(),
            priority: Number(distillDraft.priority) || 25,
            decision: distillDraft.decision,
            conditions,
            suggestedNote: distillDraft.suggestedNote.trim(),
          },
        }
      );
      setDistillDraft(null);
      setNotice(`已沉淀新规则「${res.rule.name}」（优先级 ${res.rule.priority}），后续同源单据将自动套用。`);
      window.setTimeout(() => setNotice(null), 5000);
      await loadLedger();
    } catch (err) {
      setDistillError(err instanceof Error ? err.message : '规则沉淀失败');
    } finally {
      setDistilling(false);
    }
  };

  const stats = data?.stats;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {data?.canViewEnterprise && (
            <div className="inline-flex rounded-lg border border-[#DCE5F2] bg-[#F4F7FB] p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => setScope('self')}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  scope === 'self' ? 'bg-white text-[#0D306F] shadow-2xs' : 'text-[#465B78] hover:text-[#0D306F]'
                }`}
              >
                我的预审
              </button>
              <button
                type="button"
                onClick={() => setScope('enterprise')}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  scope === 'enterprise' ? 'bg-white text-[#0D306F] shadow-2xs' : 'text-[#465B78] hover:text-[#0D306F]'
                }`}
              >
                全企业汇总
              </button>
            </div>
          )}

          <select
            aria-label="按预审结论筛选"
            value={decisionFilter}
            onChange={(e) => setDecisionFilter(e.target.value as '' | PersonalApprovalDecision)}
            className="h-8 px-2.5 rounded-lg border border-[#DCE5F2] bg-white text-[12px] text-[#0F2544]"
          >
            <option value="">全部结论</option>
            <option value="must_review">必须亲审</option>
            <option value="suggest_reject">建议退回</option>
            <option value="suggest_approve">建议通过</option>
          </select>

          <select
            aria-label="按采纳反馈筛选"
            value={feedbackFilter}
            onChange={(e) => setFeedbackFilter(e.target.value as '' | EmbedPreReviewFeedbackAction | 'pending')}
            className="h-8 px-2.5 rounded-lg border border-[#DCE5F2] bg-white text-[12px] text-[#0F2544]"
          >
            <option value="">全部反馈状态</option>
            <option value="adopted_direct">直接采纳</option>
            <option value="adopted_edited">改写采纳</option>
            <option value="ignored">已忽略</option>
            <option value="pending">待反馈</option>
          </select>
        </div>

        <button type="button" onClick={() => void loadLedger()} disabled={loading} className={btnSecondary}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新台账</span>
        </button>
      </div>

      {notice && (
        <div role="status" className="px-3.5 py-2.5 rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] text-[12.5px] text-[#065F46]">
          {notice}
        </div>
      )}

      {error && (
        <div role="alert" className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-[12.5px] text-red-700">
          {error}
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl bg-[#F4F7FB] border border-[#DCE5F2] space-y-1">
          <div className="flex items-center justify-between text-[12px] text-[#465B78]">
            <span>累计预审单数</span>
            <BookOpen className="w-4 h-4 text-[#21569E]" />
          </div>
          <div className="text-2xl font-bold text-[#0D306F] tabular-nums">{stats ? stats.totalCount : '—'}</div>
          <div className="text-[11px] text-[#697D9B]">
            {stats ? `待反馈 ${stats.pendingFeedbackCount} 单` : '基于 SQLite 真实台账'}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#FFFBEB] border border-[#FDE68A] space-y-1">
          <div className="flex items-center justify-between text-[12px] text-[#92400E]">
            <span>拦截高风险单数</span>
            <ShieldAlert className="w-4 h-4 text-[#D97706]" />
          </div>
          <div className="text-2xl font-bold text-[#92400E] tabular-nums">{stats ? stats.highRiskCount : '—'}</div>
          <div className="text-[11px] text-[#92400E]/80">
            {stats ? `亲审 ${stats.mustReviewCount} · 建议退回 ${stats.suggestRejectCount}` : '含红线或风险标记单据'}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] space-y-1">
          <div className="flex items-center justify-between text-[12px] text-[#065F46]">
            <span>建议采纳率</span>
            <TrendingUp className="w-4 h-4 text-[#0D9478]" />
          </div>
          <div className="text-2xl font-bold text-[#065F46] tabular-nums">
            {stats ? (stats.feedbackCount > 0 ? `${stats.adoptionRate}%` : '—') : '—'}
          </div>
          <div className="text-[11px] text-[#065F46]/80">
            {stats ? `直接 ${stats.adoptedDirectCount} · 改写 ${stats.adoptedEditedCount} · 忽略 ${stats.ignoredCount}` : '暂无反馈样本'}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#EEF4FB] border border-[#C7D9F1] space-y-1">
          <div className="flex items-center justify-between text-[12px] text-[#174A8D]">
            <span>预估节省工时</span>
            <Clock className="w-4 h-4 text-[#21569E]" />
          </div>
          <div className="text-2xl font-bold text-[#0D306F] tabular-nums">
            {stats ? `${stats.estimatedMinutesSaved} 分钟` : '—'}
          </div>
          <div className="text-[11px] text-[#465B78]">
            {stats ? `已沉淀个人规则 ${stats.distilledCount} 条` : '启发式参考值'}
          </div>
        </div>
      </div>

      {/* Formula disclosure bar */}
      {stats && (
        <div className="px-3 py-2 rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#465B78]">
          <span>{stats.formulaLabel}</span>
          {stats.bySource.length > 0 && (
            <span className="text-[#697D9B]">
              来源分布：{stats.bySource.map((s) => `${s.sourceSystem} ${s.count}`).join(' · ')}
            </span>
          )}
        </div>
      )}

      {/* Ledger Table */}
      <div className="border border-[#DCE5F2] rounded-xl overflow-x-auto bg-white">
        <table className="w-full text-left border-collapse text-[12.5px] min-w-[780px]">
          <thead>
            <tr className="bg-[#F4F7FB] border-b border-[#DCE5F2] text-[#465B78] text-[11.5px] font-semibold">
              <th className="py-2.5 px-3">审批单 / 来源</th>
              <th className="py-2.5 px-3">预审结论与风险</th>
              <th className="py-2.5 px-3 w-24">金额</th>
              <th className="py-2.5 px-3">采纳反馈与最终意见</th>
              <th className="py-2.5 px-3 w-32 text-right">规则沉淀</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EEF2F7]">
            {loading && !data ? (
              <tr>
                <td colSpan={5} className="py-10 text-center text-[#697D9B]">
                  正在加载预审台账...
                </td>
              </tr>
            ) : !data || data.entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-10 text-center text-[#697D9B]">
                  暂无匹配的外部预审台账记录。在泛微 E9 嵌入卡片或伴生插件中执行预审后，将自动记录到此台账。
                </td>
              </tr>
            ) : (
              data.entries.map((entry) => {
                const dm = DECISION_META[entry.decision];
                const DmIcon = dm.icon;
                const fb = FEEDBACK_META[entry.feedbackAction || 'pending'];
                const isOwner = Boolean(currentUserId && entry.userId === currentUserId);
                return (
                  <tr key={entry.id} className="hover:bg-[#F7FAFE] align-top">
                    <td className="py-2.5 px-3 max-w-[260px]">
                      <div className="font-semibold text-[#0F2544] leading-snug">{entry.title}</div>
                      <div className="text-[11px] text-[#697D9B] mt-0.5 truncate">
                        {entry.sourceSystem}
                        {entry.externalId ? ` · #${entry.externalId}` : ''}
                        {entry.processType ? ` · ${entry.processType}` : ''}
                      </div>
                      <div className="text-[10.5px] text-[#8A9BB5] mt-0.5 font-mono">{entry.createdAt}</div>
                    </td>

                    <td className="py-2.5 px-3 max-w-[230px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${dm.badgeCls}`}>
                          <DmIcon className="w-3 h-3" />
                          {dm.label}
                        </span>
                        {entry.knowledgeRefsCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-[#EEF4FB] border border-[#C7D9F1] text-[#174A8D] text-[10.5px]">
                            制度依据 {entry.knowledgeRefsCount}
                          </span>
                        )}
                      </div>
                      {entry.riskFlags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {entry.riskFlags.slice(0, 3).map((flag) => (
                            <span
                              key={flag}
                              className="px-1.5 py-0.5 rounded bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[10.5px]"
                            >
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-3 tabular-nums text-[#0F2544]">
                      {entry.amountWan !== null ? `${entry.amountWan} 万` : '—'}
                    </td>

                    <td className="py-2.5 px-3 max-w-[240px]">
                      <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${fb.cls}`}>
                        {fb.label}
                      </span>
                      {(entry.finalOpinion || entry.suggestedNote) && (
                        <div className="text-[11.5px] text-[#465B78] mt-1 line-clamp-2" title={entry.finalOpinion || entry.suggestedNote}>
                          {entry.finalOpinion || entry.suggestedNote}
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {entry.distilledRuleId ? (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] text-[11px] font-medium">
                          <CheckCircle2 className="w-3 h-3" />
                          已沉淀
                        </span>
                      ) : isOwner ? (
                        <button
                          type="button"
                          onClick={() => openDistillModal(entry)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#C7D9F1] bg-[#EEF4FB] text-[#174A8D] hover:bg-[#DCEAF9] text-[11.5px] font-medium cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          沉淀为规则
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#8A9BB5]">他人记录</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Distill Rule Modal */}
      {distillDraft && (
        <div className="fixed inset-0 z-50 bg-[#0F2544]/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-[#DCE5F2] rounded-xl shadow-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#DCE5F2] flex items-center justify-between bg-[#F4F7FB]">
              <div className="flex items-center gap-1.5 text-[13.5px] font-bold text-[#0D306F]">
                <Sparkles className="w-4 h-4 text-[#21569E]" />
                <span>从预审记录沉淀个人规则</span>
              </div>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setDistillDraft(null)}
                className="p-1 rounded hover:bg-white text-[#697D9B] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleConfirmDistill(e)} className="p-4 space-y-3 text-[12.5px]">
              {distillError && (
                <div role="alert" className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-[12px] text-red-700">
                  {distillError}
                </div>
              )}
              <div className="space-y-1">
                <label className="block font-medium text-[#465B78]" htmlFor="distill-name">
                  规则名称
                </label>
                <input
                  id="distill-name"
                  required
                  maxLength={80}
                  value={distillDraft.name}
                  onChange={(e) => setDistillDraft({ ...distillDraft, name: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block font-medium text-[#465B78]" htmlFor="distill-decision">
                    命中判定
                  </label>
                  <select
                    id="distill-decision"
                    value={distillDraft.decision}
                    onChange={(e) =>
                      setDistillDraft({ ...distillDraft, decision: e.target.value as PersonalApprovalDecision })
                    }
                    className={inputCls}
                  >
                    <option value="must_review">必须亲审</option>
                    <option value="suggest_reject">建议退回</option>
                    <option value="suggest_approve">建议通过</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block font-medium text-[#465B78]" htmlFor="distill-prio">
                    优先级（越小越先）
                  </label>
                  <input
                    id="distill-prio"
                    type="number"
                    min={1}
                    max={999}
                    value={distillDraft.priority}
                    onChange={(e) => setDistillDraft({ ...distillDraft, priority: Number(e.target.value) || 25 })}
                    className={inputCls}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-[#465B78]" htmlFor="distill-kw">
                  触发关键词（可选，默认按来源系统「{distillDraft.entry.sourceSystem}」匹配）
                </label>
                <input
                  id="distill-kw"
                  maxLength={30}
                  value={distillDraft.keyword}
                  onChange={(e) => setDistillDraft({ ...distillDraft, keyword: e.target.value })}
                  placeholder="例如：采购合同、用印"
                  className={inputCls}
                />
              </div>
              <div className="space-y-1">
                <label className="block font-medium text-[#465B78]" htmlFor="distill-note">
                  默认建议审批意见
                </label>
                <textarea
                  id="distill-note"
                  rows={3}
                  maxLength={200}
                  value={distillDraft.suggestedNote}
                  onChange={(e) => setDistillDraft({ ...distillDraft, suggestedNote: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button type="button" onClick={() => setDistillDraft(null)} className={btnSecondary}>
                  取消
                </button>
                <button type="submit" disabled={distilling} className={btnPrimary}>
                  {distilling ? '沉淀中...' : '确认沉淀为规则'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
