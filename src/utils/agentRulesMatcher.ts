import type { AgentDistilledRule, DynamicPlanDraft } from '../store/useAppStore';

export type AgentRuleScope = 'inbox' | 'scheduler' | 'all';

export interface RuleMatchContext {
  scope: AgentRuleScope;
  text: string;
  priority?: string;
  status?: string;
  missingDueDate?: boolean;
}

export interface MatchedAgentRule {
  rule: AgentDistilledRule;
  matchedKeywords: string[];
  requiresApprovalGuard: boolean;
  requiresPendingGuard: boolean;
  recommendedCriteriaSnippet: string;
}

const KNOWN_DOMAIN_TOKENS = [
  'ERP',
  'SAP',
  'OA',
  'CRM',
  'MES',
  'PDA',
  'P99',
  '504',
  'P0',
  'P1',
  '用友',
  '金蝶',
  '泛微',
  '企微',
  '钉钉',
  '飞书',
  '压测',
  '并发',
  '响应时间',
  '性能',
  '对账',
  '尾差',
  '核销',
  '财务',
  '金额',
  '写回',
  '网关',
  '限流',
  '阻塞',
  '延期',
  '审批',
  '高风险',
  '等保',
  '合规',
  '隔离',
  '交付物',
  '验收',
  '导出',
  '超时',
  '采购',
  '付款',
  '合同',
];

export function extractRuleKeywords(rule: Pick<AgentDistilledRule, 'title' | 'condition' | 'action'>): string[] {
  const found = new Set<string>();
  const source = `${rule.title} ${rule.condition}`;

  // 1. Extract explicitly quoted terms inside 「...」 or “...”
  const quoteRegex = /[「“]([^」”]{1,40})[」”]/g;
  let match: RegExpExecArray | null;
  while ((match = quoteRegex.exec(source)) !== null) {
    const raw = match[1];
    for (const part of raw.split(/[\/、，,+|\s]+/)) {
      const token = part.trim();
      if (token.length >= 2 && token !== '任意一项' && token !== '需补充材料') {
        found.add(token);
      }
    }
  }

  // 2. Extract known enterprise domain tokens appearing in title or condition
  const lowerSource = source.toLowerCase();
  for (const token of KNOWN_DOMAIN_TOKENS) {
    if (lowerSource.includes(token.toLowerCase())) {
      found.add(token);
    }
  }

  return Array.from(found);
}

export function isRuleRelevantToScope(
  rule: Pick<AgentDistilledRule, 'targetAgent' | 'condition' | 'action'>,
  scope: AgentRuleScope
): boolean {
  if (scope === 'all') return true;
  const target = `${rule.targetAgent} ${rule.condition} ${rule.action}`;
  if (scope === 'inbox') {
    return /采集|FieldSight|验收|辅审|七要素|待确认|截止|对账|交付物|全部|全局/.test(target);
  }
  return /调度|Master|DAG|选人|审批|风控|催办|写回|ERP|高风险|网关|阻塞|接管|全部|全局/.test(target);
}

export function matchActiveAgentRules(
  rules: AgentDistilledRule[],
  context: RuleMatchContext
): MatchedAgentRule[] {
  const haystack = `${context.text} ${context.priority || ''} ${context.status || ''}`.toLowerCase();
  const activeRules = rules.filter((r) => r.status === '已发布生效' && isRuleRelevantToScope(r, context.scope));

  const matched: MatchedAgentRule[] = [];
  for (const rule of activeRules) {
    const keywords = extractRuleKeywords(rule);
    const hits = keywords.filter((kw) => haystack.includes(kw.toLowerCase()));
    if (hits.length === 0) continue;

    const actionAndTitle = `${rule.title} ${rule.action}`;
    const requiresApprovalGuard = /审批|复核|拦截|双签|高风险|严禁.*自动执行/.test(actionAndTitle);
    const requiresPendingGuard =
      Boolean(context.missingDueDate) && /待确认|截止/.test(`${rule.condition} ${rule.action}`);

    matched.push({
      rule,
      matchedKeywords: hits.slice(0, 5),
      requiresApprovalGuard,
      requiresPendingGuard,
      recommendedCriteriaSnippet: `【规则 ${rule.id}：${rule.title}】${rule.action}`,
    });
  }

  return matched;
}

export function applyActiveRulesToDagPlan(
  plan: DynamicPlanDraft,
  matchedRules: MatchedAgentRule[]
): { plan: DynamicPlanDraft; appliedRuleIds: string[] } {
  if (matchedRules.length === 0) {
    return { plan, appliedRuleIds: [] };
  }

  const approvalRules = matchedRules.filter((m) => m.requiresApprovalGuard);
  const appliedRuleIds = matchedRules.map((m) => m.rule.id);

  let nextNodes = plan.planNodes.map((node) => ({ ...node }));
  if (approvalRules.length > 0 && nextNodes.length > 0) {
    let flaggedAny = false;
    nextNodes = nextNodes.map((node) => {
      const nodeText = `${node.title} ${node.objective} ${node.toolName || ''}`.toLowerCase();
      const hitsNode = approvalRules.some((m) =>
        m.matchedKeywords.some((kw) => nodeText.includes(kw.toLowerCase()))
      );
      if (hitsNode) {
        flaggedAny = true;
        return {
          ...node,
          isHighRisk: true,
          requiresApproval: true,
          acceptanceCriteria: node.acceptanceCriteria.includes(approvalRules[0].rule.id)
            ? node.acceptanceCriteria
            : `${node.acceptanceCriteria}；触发护栏 ${approvalRules[0].rule.id}（需人工复核审批）`,
        };
      }
      return node;
    });

    if (!flaggedAny) {
      const lastIdx = nextNodes.length - 1;
      const lastNode = nextNodes[lastIdx];
      nextNodes[lastIdx] = {
        ...lastNode,
        isHighRisk: true,
        requiresApproval: true,
        acceptanceCriteria: lastNode.acceptanceCriteria.includes(approvalRules[0].rule.id)
          ? lastNode.acceptanceCriteria
          : `${lastNode.acceptanceCriteria}；触发护栏 ${approvalRules[0].rule.id}（需人工复核审批）`,
      };
    }
  }

  const guardWarningText =
    approvalRules.length > 0
      ? approvalRules.map((m) => `${m.rule.id}「${m.rule.title}」：${m.rule.action}`).join('；')
      : '';

  const mergedWarning = [plan.highRiskWarning, guardWarningText]
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join(' ｜ ');

  const ruleTag = `已自动挂载 ${appliedRuleIds.length} 条生效规则（${appliedRuleIds.join('、')}）`;
  const mergedSummary = plan.planSummary.includes(ruleTag)
    ? plan.planSummary
    : `${plan.planSummary}（${ruleTag}）`;

  return {
    plan: {
      ...plan,
      planSummary: mergedSummary,
      highRiskWarning: mergedWarning || undefined,
      planNodes: nextNodes,
    },
    appliedRuleIds,
  };
}
