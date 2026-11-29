import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  GitCommit,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';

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
  promoted: boolean;
}

interface DistilledRule {
  id: string;
  title: string;
  targetAgent: string;
  condition: string;
  action: string;
  confidence: number;
  hitCount: number;
  status: '已发布生效' | '待人工审核' | '已停用';
  version: string;
}

const INITIAL_SAMPLES: CorrectionSample[] = [
  {
    id: 'CORR-201',
    targetSkill: 'FieldSight 现场采集 Skill',
    recordedAt: '2026-11-27 16:40',
    reviewer: '林致远（企业高管）',
    aiOriginal: '将含“尾差清单梳理”的会议纪要按默认 3 天后补齐截止日期并直接建单。',
    humanCorrection: '财务对账类事项未明确账期截止日时，必须保持「待确认」并指派财务经理补齐，不得推断日期。',
    proposedRuleTitle: '财务对账类任务强制七要素严检规则',
    proposedCondition: '关键词命中「对账 / 尾差 / 核销」且原文未显式出现截止日期',
    proposedAction: '锁定为「待确认」暂存单并自动 @财务部负责人补全截止日与验收口径',
    promoted: false,
  },
  {
    id: 'CORR-202',
    targetSkill: '任务调度推进 Skill · 选人匹配',
    recordedAt: '2026-11-26 11:15',
    reviewer: '周明远（部门负责人）',
    aiOriginal: 'ERP 网关 504 超时改造优先推荐了通用前端工程师（当前负载最低）。',
    humanCorrection: '改派给赵凯（具备用友/网关限流历史成功交付记录），并发接口类任务应提高历史同类交付权重。',
    proposedRuleTitle: '高并发网关与 ERP 集成类任务专家加权规则',
    proposedCondition: '任务涉及「网关 / 限流 / 504 / ERP 接口」且优先级为 P0 或 P1',
    proposedAction: '技能匹配权重由 0.45 提升至 0.65，优先召回近 90 天有同类交付记录的工程师',
    promoted: false,
  },
  {
    id: 'CORR-203',
    targetSkill: '交付物 AI 验收合规辅审',
    recordedAt: '2026-11-25 18:05',
    reviewer: '孙悦（安全合规）',
    aiOriginal: '交付说明写了“已压测通过”，AI 辅审给出 86 分「建议通过」。',
    humanCorrection: '驳回：性能改造类交付物必须附带并发数、错误率、P99 延迟三项量化指标，缺一不可。',
    proposedRuleTitle: '性能与压测类交付物量化指标硬校验',
    proposedCondition: '验收标准含「压测 / 并发 / 响应时间」',
    proposedAction: '若交付物缺少「并发数 + 错误率 + P99 延迟」任意一项，辅审最高结论降级为「需补充材料」',
    promoted: true,
  },
];

const INITIAL_RULES: DistilledRule[] = [
  {
    id: 'RULE-001',
    title: '性能与压测类交付物量化指标硬校验',
    targetAgent: '交付物 AI 验收辅审引擎',
    condition: '验收标准含「压测 / 并发 / 响应时间」',
    action: '缺少并发数、错误率或 P99 延迟任一指标时，结论强制降级为「需补充材料」',
    confidence: 96,
    hitCount: 19,
    status: '已发布生效',
    version: 'v1.2',
  },
  {
    id: 'RULE-002',
    title: '高风险写回 ERP 动作双人复核边界',
    targetAgent: 'Master Agent · DAG 调度器',
    condition: '执行步骤调用 SAP / 用友 / 金蝶 状态写回工具且涉及金额字段',
    action: '自动插入「人工审批卡点」节点，严禁 Agent 静默自动执行',
    confidence: 99,
    hitCount: 34,
    status: '已发布生效',
    version: 'v1.1',
  },
  {
    id: 'RULE-003',
    title: '跨部门依赖阻塞 24 小时自动升级策略',
    targetAgent: '风控巡检与自动催办 Agent',
    condition: 'P0/P1 任务处于「阻塞」状态超过 24 小时且催办未响应',
    action: '自动抄送关联部门负责人并生成风险升级简报',
    confidence: 91,
    hitCount: 12,
    status: '待人工审核',
    version: 'v1.3-rc',
  },
];

export function AgentRulesLearningPanel() {
  const { showToast } = useAppStore();
  const [samples, setSamples] = useState<CorrectionSample[]>(INITIAL_SAMPLES);
  const [rules, setRules] = useState<DistilledRule[]>(INITIAL_RULES);
  const [statusFilter, setStatusFilter] = useState<'全部' | DistilledRule['status']>('全部');
  const [evaluating, setEvaluating] = useState(false);
  const [evalReport, setEvalReport] = useState<{
    version: string;
    testedCases: number;
    sevenElementAcc: string;
    assigneeAcc: string;
    reviewConsistency: string;
    completedAt: string;
  } | null>(null);

  const activeRuleCount = rules.filter((r) => r.status === '已发布生效').length;
  const filteredRules = rules.filter((r) => statusFilter === '全部' || r.status === statusFilter);

  const handlePromoteSample = (sample: CorrectionSample) => {
    if (sample.promoted) return;
    const newRule: DistilledRule = {
      id: `RULE-00${rules.length + 1}`,
      title: sample.proposedRuleTitle,
      targetAgent: sample.targetSkill,
      condition: sample.proposedCondition,
      action: sample.proposedAction,
      confidence: 94,
      hitCount: 0,
      status: '待人工审核',
      version: 'v1.3-draft',
    };
    setSamples((prev) => prev.map((s) => (s.id === sample.id ? { ...s, promoted: true } : s)));
    setRules((prev) => [newRule, ...prev]);
    showToast(`已从纠偏样本 ${sample.id} 提炼规则「${newRule.title}」，进入待审核队列`);
  };

  const handleToggleRuleStatus = (ruleId: string, nextStatus: DistilledRule['status']) => {
    setRules((prev) => prev.map((r) => (r.id === ruleId ? { ...r, status: nextStatus } : r)));
    showToast(`规则 ${ruleId} 状态已切换为「${nextStatus}」（原型演示）`);
  };

  const handleRunEvaluation = () => {
    if (evaluating) return;
    setEvaluating(true);
    setTimeout(() => {
      setEvaluating(false);
      setEvalReport({
        version: `v1.3 (含 ${activeRuleCount} 条生效规则)`,
        testedCases: 128,
        sevenElementAcc: '93.8% (+2.1%)',
        assigneeAcc: '91.4% (+3.6%)',
        reviewConsistency: '96.1% (+1.4%)',
        completedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      });
      showToast('Agent 规则库离线回归评测完成（128 条历史样本全量回放）');
    }, 850);
  };

  return (
    <div className="space-y-5">
      {/* KPI & Benchmark Evolution Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-blue-700" />
              <span>Agent 策略演进与反馈闭环评测（v1.0 → v1.2）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              自动汇总历次人工纠偏、验收驳回与选人改派记录，沉淀为可审计的企业级业务规则，推动 Agent 越用越准（原型中心）
            </p>
          </div>
          <button
            type="button"
            disabled={evaluating}
            onClick={handleRunEvaluation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-md transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${evaluating ? 'animate-spin' : ''}`} />
            <span>{evaluating ? '历史样本回归评测中...' : '发起增量微调与回归评测'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[13px]">
          <div className="bg-slate-50/90 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
            <div className="text-slate-500">七要素提取一次采纳率</div>
            <div className="text-2xl font-bold tabular-nums text-emerald-700">91.7%</div>
            <div className="text-[12px] text-slate-500 tabular-nums">较 v1.0 (71.2%) 提升 +20.5%</div>
          </div>
          <div className="bg-slate-50/90 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
            <div className="text-slate-500">智能选人人工改派率</div>
            <div className="text-2xl font-bold tabular-nums text-blue-700">8.6%</div>
            <div className="text-[12px] text-slate-500 tabular-nums">较 v1.0 (28.0%) 下降 -19.4%</div>
          </div>
          <div className="bg-slate-50/90 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
            <div className="text-slate-500">AI 验收辅审与终审一致率</div>
            <div className="text-2xl font-bold tabular-nums text-emerald-700">94.7%</div>
            <div className="text-[12px] text-slate-500 tabular-nums">较 v1.0 (78.4%) 提升 +16.3%</div>
          </div>
          <div className="bg-slate-50/90 border border-slate-200/70 rounded-lg p-3.5 space-y-1">
            <div className="text-slate-500">已发布生效企业规则</div>
            <div className="text-2xl font-bold tabular-nums text-slate-900">
              {activeRuleCount} / {rules.length}
            </div>
            <div className="text-[12px] text-slate-500 tabular-nums">累计拦截偏差 65 次</div>
          </div>
        </div>

        {evalReport && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 text-[13px] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-emerald-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>回归评测报告 · {evalReport.version}</span>
              </span>
              <span className="text-[12px] text-emerald-800 tabular-nums">
                回放 {evalReport.testedCases} 条历史验收/纠偏用例 · {evalReport.completedAt}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-emerald-900 tabular-nums">
              <div>七要素提取准确率：<strong>{evalReport.sevenElementAcc}</strong></div>
              <div>智能选人命中率：<strong>{evalReport.assigneeAcc}</strong></div>
              <div>辅审与终审一致率：<strong>{evalReport.reviewConsistency}</strong></div>
            </div>
          </div>
        )}
      </section>

      {/* Human Correction Feedback Pool */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="pb-3 border-b border-slate-100">
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <GitCommit className="w-4 h-4 text-blue-700" />
            <span>历史人工纠偏与驳回样本池（Feedback Loop）</span>
          </h2>
          <p className="text-[13px] text-slate-500 mt-0.5">
            每次人工修正 AI 建议或驳回交付辅审后自动沉淀对比样本，支持一键提炼为企业可复用规则
          </p>
        </div>

        <div className="space-y-3">
          {samples.map((s) => (
            <div key={s.id} className="border border-slate-200 rounded-lg p-4 space-y-3 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-slate-900">{s.id}</span>
                  <span className="text-slate-300">·</span>
                  <span className="font-medium text-blue-700">{s.targetSkill}</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-slate-500">纠偏人：{s.reviewer}</span>
                </div>
                <span className="text-[12px] text-slate-500 tabular-nums">{s.recordedAt}</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-red-50/60 border border-red-100 rounded-md p-3 space-y-1">
                  <div className="text-[12px] font-semibold text-red-700">AI 原始输出</div>
                  <div className="text-slate-700 leading-relaxed">{s.aiOriginal}</div>
                </div>
                <div className="bg-emerald-50/60 border border-emerald-100 rounded-md p-3 space-y-1">
                  <div className="text-[12px] font-semibold text-emerald-700">人工纠偏结论</div>
                  <div className="text-slate-700 leading-relaxed">{s.humanCorrection}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-1.5 text-slate-700 min-w-0">
                  <Sparkles className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                  <span className="font-medium truncate">候选规则：{s.proposedRuleTitle}</span>
                </div>
                <button
                  type="button"
                  disabled={s.promoted}
                  onClick={() => handlePromoteSample(s)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors shrink-0"
                >
                  <span>{s.promoted ? '已提炼至规则库' : '一键提炼为企业规则'}</span>
                  {!s.promoted && <ArrowRight className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Distilled Enterprise Rules Repository */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-blue-700" />
              <span>企业级 Agent 经验规则沉淀库 ({rules.length})</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              所有提炼规则必须经人工审核发布后方可注入 Agent 系统提示词与校验护栏，支持随时灰度停用
            </p>
          </div>
          <div className="inline-flex bg-slate-100 rounded-md p-1 gap-1 text-[13px]">
            {(['全部', '已发布生效', '待人工审核', '已停用'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded font-medium transition-colors ${
                  statusFilter === st ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          {filteredRules.map((rule) => (
            <div key={rule.id} className="border border-slate-200 rounded-lg p-4 space-y-2.5 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-slate-900">{rule.id}</span>
                  <span className="font-semibold text-slate-900">{rule.title}</span>
                  <span className="text-[12px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                    {rule.version}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[12px] font-semibold ${
                      rule.status === '已发布生效'
                        ? 'text-emerald-700'
                        : rule.status === '待人工审核'
                          ? 'text-amber-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {rule.status}
                  </span>
                  {rule.status !== '已发布生效' ? (
                    <button
                      type="button"
                      onClick={() => handleToggleRuleStatus(rule.id, '已发布生效')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>审核并发布</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleToggleRuleStatus(rule.id, '已停用')}
                      className="px-2.5 py-1 text-[12px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                    >
                      暂停规则
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-slate-700 bg-slate-50/80 rounded-md p-3">
                <div>
                  <span className="text-slate-500 font-medium">触发条件：</span>
                  {rule.condition}
                </div>
                <div>
                  <span className="text-slate-500 font-medium">约束动作：</span>
                  {rule.action}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-500 tabular-nums">
                <span>生效范围：{rule.targetAgent}</span>
                <span>置信度 {rule.confidence}% · 历史命中 {rule.hitCount} 次</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
