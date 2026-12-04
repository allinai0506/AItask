import { CheckCircle2, Sparkles, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AgentDistilledRule, useAppStore } from '../../store/useAppStore';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, TabStrip } from '../shared/ui';

interface CorrectionSample {
  id: string;
  targetSkill: string;
  recordedAt: string;
  reviewer: string;
  aiOriginal: string;
  humanCorrection: string;
  proposedRuleTitle: string;
  proposedCondition: string;
  proposedAction: string;
}

const BASELINE_SAMPLES: CorrectionSample[] = [
  {
    id: 'CORR-201', targetSkill: '消息与纪要采集解析', recordedAt: '2026-11-27 16:40', reviewer: '林致远',
    aiOriginal: '含“尾差清单梳理”的纪要按默认 3 天后补齐截止日。',
    humanCorrection: '财务对账未明确截止日时必须保持「待确认」，不得推断日期。',
    proposedRuleTitle: '财务对账类任务强制七要素严检规则',
    proposedCondition: '关键词命中「对账 / 尾差 / 核销」且缺少截止日期',
    proposedAction: '锁定为「待确认」暂存单并通知财务负责人补齐',
  },
  {
    id: 'CORR-202', targetSkill: '任务分派与选人匹配', recordedAt: '2026-11-26 11:15', reviewer: '周明远',
    aiOriginal: 'ERP 网关 504 改造优先推荐了通用前端工程师。',
    humanCorrection: '高并发网关改造应优先召回有同类交付记录的工程师。',
    proposedRuleTitle: '高并发网关与 ERP 集成专家加权规则',
    proposedCondition: '任务涉及「网关 / 限流 / 504 / ERP 接口」且为 P0/P1',
    proposedAction: '技能匹配权重由 0.45 提升至 0.65',
  },
];

export function AgentRulesLearningPanel() {
  const {
    agentDistilledRules, promotedCorrectionIds, promoteCorrectionToRule, toggleDistilledRuleStatus,
    deleteDistilledRule, permissions, busyAction, events, workItems, evidence, approvals,
  } = useAppStore();

  const canManage = permissions.includes('execution:control') || permissions.includes('org:manage');
  const [filter, setFilter] = useState<'全部' | AgentDistilledRule['status']>('全部');

  const samples = useMemo<CorrectionSample[]>(() => {
    const live: CorrectionSample[] = [];
    for (const ev of evidence) {
      if (ev.type === 'AI验收辅审报告' && ev.reviewReport && ev.reviewReport.verdict !== '建议通过') {
        const wi = workItems.find((w) => w.id === (ev.relatedWorkItemId || ev.reviewReport?.workItemId));
        live.push({
          id: `LIVE-REV-${ev.id}`, targetSkill: '交付物 AI 验收辅审', recordedAt: ev.createdAt, reviewer: ev.createdBy || 'AI 辅审',
          aiOriginal: `任务「${wi?.title || ev.relatedWorkItemId}」得分 ${ev.reviewReport.complianceScore}（${ev.reviewReport.verdict}）`,
          humanCorrection: ev.reviewReport.missingItems.join('；') || ev.reviewReport.summary,
          proposedRuleTitle: `${(wi?.title || ev.id).slice(0, 12)} 交付物验收缺口校验`,
          proposedCondition: `验收标准含「${(wi?.acceptanceCriteria || '交付核验').slice(0, 20)}」`,
          proposedAction: `提交前核对缺失项：${ev.reviewReport.missingItems.slice(0, 2).join('、') || '关键证据'}`,
        });
      }
    }
    for (const ev of events.filter((e) => /驳回|退回|接管|改派/.test(e.action)).slice(0, 4)) {
      live.push({
        id: `LIVE-EVT-${ev.id}`, targetSkill: '任务调度与审批风控', recordedAt: ev.timestamp, reviewer: ev.actorName,
        aiOriginal: `${ev.entityType}:${ev.entityId} 触发「${ev.action}」`, humanCorrection: ev.detail,
        proposedRuleTitle: `基于 ${ev.actorName} 人工干预的「${ev.action}」护栏`,
        proposedCondition: `同类事项触发「${ev.action}」`, proposedAction: `提示复核并约束：${ev.detail.slice(0, 48)}`,
      });
    }
    for (const ap of approvals.filter((a) => a.status === '已驳回').slice(0, 2)) {
      live.push({
        id: `LIVE-APR-${ap.id}`, targetSkill: '高风险审批边界', recordedAt: ap.decidedAt || ap.createdAt, reviewer: ap.approverId,
        aiOriginal: `审批单 ${ap.id} 请求放行 ${ap.targetType}:${ap.targetId}`, humanCorrection: ap.comment || '已驳回',
        proposedRuleTitle: `高风险审批驳回沉淀护栏 (${ap.targetType})`,
        proposedCondition: `涉及 ${ap.targetType} 的同类高风险操作`, proposedAction: '强制暂停并要求二级审批',
      });
    }
    return [...live, ...BASELINE_SAMPLES];
  }, [evidence, workItems, events, approvals]);

  const rules = agentDistilledRules.filter((r) => filter === '全部' || r.status === filter);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900">已沉淀护栏规则（{rules.length}）</div>
        <TabStrip
          tabs={(['全部', '已发布生效', '待人工审核', '已停用'] as const).map((id) => ({ id, label: id }))}
          active={filter}
          onChange={setFilter}
        />
      </div>

      {rules.length === 0 ? <EmptyBox title="暂无匹配护栏规则" /> : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {rules.map((r) => (
            <Card key={r.id} className="p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs text-slate-500">{r.targetAgent} · {r.status}</div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">{r.title}</div>
                </div>
                {canManage && (
                  <div className="flex gap-1.5 shrink-0">
                    <button type="button" disabled={Boolean(busyAction)} onClick={() => void toggleDistilledRuleStatus(r.id, r.status === '已发布生效' ? '已停用' : '已发布生效')} className={btnSecondary}>
                      {r.status === '已发布生效' ? '停用' : '发布生效'}
                    </button>
                    <button type="button" disabled={Boolean(busyAction)} onClick={() => void deleteDistilledRule(r.id)} className={btnDanger}><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                )}
              </div>
              <div className="text-xs text-slate-600">触发条件：{r.condition}</div>
              <div className="text-xs text-blue-700">护栏动作：{r.action}</div>
            </Card>
          ))}
        </div>
      )}

      <Card className="p-4 space-y-3">
        <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5"><Sparkles className="w-4 h-4 text-blue-700" /> 人工纠偏样本池（一键提炼为护栏规则）</div>
        <div className="divide-y divide-slate-100">
          {samples.map((s) => {
            const promoted = promotedCorrectionIds.includes(s.id);
            return (
              <div key={s.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="text-xs text-slate-500">{s.targetSkill} · {s.reviewer} · {s.recordedAt.slice(0, 16)}</div>
                  <div className="text-sm font-medium text-slate-900">{s.proposedRuleTitle}</div>
                  <div className="text-xs text-slate-600">纠偏依据：{s.humanCorrection}</div>
                </div>
                {promoted ? (
                  <span className="text-xs text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> 已沉淀</span>
                ) : canManage ? (
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void promoteCorrectionToRule(s.id, {
                      title: s.proposedRuleTitle, targetAgent: s.targetSkill,
                      condition: s.proposedCondition, action: s.proposedAction,
                      confidence: 90, hitCount: 0, status: '待人工审核', version: 'v1.0',
                      sourceRef: s.humanCorrection, sourceSampleId: s.id,
                    })}
                    className={btnPrimary}
                  >
                    提炼为规则
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
