import {
  Evidence,
  GlobalSearchResponse,
  GlobalSearchResultItem,
  NavModule,
  Project,
  RiskAlert,
  Signal,
  WorkDiscovery,
  WorkItem,
} from '../../src/types/domain';

export type SearchMode = 'semantic' | 'keyword';
export type SearchEntityFilter = 'all' | 'workitem' | 'signal' | 'evidence' | 'discovery' | 'project' | 'risk';

const CONCEPT_CLUSTERS: { label: string; terms: string[] }[] = [
  { label: 'ERP 与网关性能', terms: ['erp', '用友', '金蝶', 'sap', '网关', '超时', '504', '限流', '并发', '压测', '导出', '接口'] },
  { label: '财务对账与回款', terms: ['财务', '对账', '尾差', '回款', '发票', '预算', '大客户', '华东', '结算', '账期'] },
  { label: '风险逾期与阻塞', terms: ['风险', '逾期', '阻塞', '延期', '告警', '催办', '升级', '卡点', '停滞', '预警'] },
  { label: '安全合规与权限', terms: ['安全', '等保', '权限', 'rbac', '多租户', '隔离', '审计', '合规', '密码', '认证'] },
  { label: '交付物与验收证据', terms: ['交付', '验收', '证据', '附件', '报告', '辅审', '标准', '文档', '签收', '录音'] },
  { label: '会议纪要与工作发现', terms: ['会议', '纪要', '转写', '腾讯会议', '录音', '发现', '线索', '邮件', '钉钉', '企微', '飞书'] },
  { label: 'AI 调度与自动化', terms: ['agent', 'skill', 'dag', '拆解', '自动', '编排', '工作流', '低代码', '调度'] },
];

function tokenizeQuery(query: string): string[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9\s-]/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawParts = cleaned.split(/\s+/).filter(Boolean);
  const tokens = new Set<string>();
  for (const part of rawParts) {
    tokens.add(part);
    if (/[\u4e00-\u9fa5]/.test(part) && part.length > 2) {
      for (let i = 0; i < part.length - 1; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens);
}

function scoreText(
  query: string,
  title: string,
  body: string,
  mode: SearchMode
): { score: number; matchedConcepts: string[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { score: 0, matchedConcepts: [] };
  const haystack = `${title} ${body}`.toLowerCase();
  const titleLower = title.toLowerCase();

  let score = 0;
  const matchedConcepts: string[] = [];

  if (titleLower.includes(q)) score += 62;
  else if (haystack.includes(q)) score += 46;

  const tokens = tokenizeQuery(q);
  let hitTokens = 0;
  for (const tk of tokens) {
    if (tk.length < 2) continue;
    if (titleLower.includes(tk)) {
      score += 14;
      hitTokens++;
    } else if (haystack.includes(tk)) {
      score += 8;
      hitTokens++;
    }
  }

  if (mode === 'semantic') {
    for (const cluster of CONCEPT_CLUSTERS) {
      const queryHitsCluster = cluster.terms.some((t) => q.includes(t));
      if (!queryHitsCluster) continue;
      const docHits = cluster.terms.filter((t) => haystack.includes(t));
      if (docHits.length > 0) {
        score += 24 + Math.min(20, docHits.length * 7);
        matchedConcepts.push(cluster.label);
      }
    }
  } else if (hitTokens === 0 && !haystack.includes(q)) {
    return { score: 0, matchedConcepts: [] };
  }

  if (score === 0) return { score: 0, matchedConcepts: [] };
  const normalized = Math.min(99, Math.max(52, Math.round(48 + Math.min(51, score * 0.62))));
  return { score: normalized, matchedConcepts: matchedConcepts.slice(0, 3) };
}

export function runScopedHybridSearch(params: {
  query: string;
  mode: SearchMode;
  entity: SearchEntityFilter;
  dataScope: string;
  limit?: number;
  workItems: WorkItem[];
  signals: Signal[];
  evidence: Evidence[];
  discoveries: WorkDiscovery[];
  projects: Project[];
  riskAlerts: RiskAlert[];
}): GlobalSearchResponse {
  const trimmed = params.query.trim().slice(0, 200);
  const mode: SearchMode = params.mode === 'keyword' ? 'keyword' : 'semantic';
  const entity: SearchEntityFilter = (
    ['all', 'workitem', 'signal', 'evidence', 'discovery', 'project', 'risk'] as const
  ).includes(params.entity)
    ? params.entity
    : 'all';
  const limit = Math.min(50, Math.max(1, params.limit || (trimmed ? 30 : 12)));

  const totalIndexedCount =
    params.workItems.length +
    params.signals.length +
    params.evidence.length +
    params.discoveries.length +
    params.projects.length +
    params.riskAlerts.length;

  const list: GlobalSearchResultItem[] = [];

  for (const wi of params.workItems) {
    const body = `${wi.id} ${wi.objective} ${wi.acceptanceCriteria} ${wi.status} ${wi.priority} ${wi.sourceSystem || ''}`;
    const scored = trimmed
      ? scoreText(trimmed, wi.title, body, mode)
      : {
          score: wi.status === '阻塞' ? 95 : wi.priority === 'P0' ? 91 : 84,
          matchedConcepts: wi.status === '阻塞' ? ['风险逾期与阻塞'] : ['近期活跃事项'],
        };
    if (trimmed && scored.score === 0) continue;
    list.push({
      id: `wi:${wi.id}`,
      entityType: 'workitem',
      entityLabel: '工作事项',
      title: `${wi.id} · ${wi.title}`,
      snippet: wi.objective || wi.acceptanceCriteria || '暂无目标描述',
      meta: `${wi.priority} · ${wi.status} · 截止 ${wi.dueDate || '未定'}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule: 'workitems',
      navOpts: { workItemId: wi.id },
    });
  }

  for (const sig of params.signals) {
    const body = `${sig.id} ${sig.rawContent} ${sig.sourceSystem} ${sig.aiRecognizedIntent || ''} ${sig.status}`;
    const scored = trimmed
      ? scoreText(trimmed, sig.title, body, mode)
      : { score: 82, matchedConcepts: [sig.sourceSystem] };
    if (trimmed && scored.score === 0) continue;
    list.push({
      id: `sig:${sig.id}`,
      entityType: 'signal',
      entityLabel: '收件箱信号',
      title: `${sig.id} · ${sig.title}`,
      snippet: sig.rawContent.slice(0, 140),
      meta: `${sig.sourceSystem} · ${sig.status} · ${sig.receivedAt}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule: 'inbox',
      navOpts: { signalId: sig.id },
    });
  }

  const visibleWorkItemIds = new Set(params.workItems.map((w) => w.id));
  const visibleProjectIds = new Set(params.projects.map((p) => p.id));
  const visibleDiscoveryIds = new Set(params.discoveries.map((d) => d.id));

  for (const ev of params.evidence) {
    const safeWorkItemId =
      ev.relatedWorkItemId && visibleWorkItemIds.has(ev.relatedWorkItemId) ? ev.relatedWorkItemId : undefined;
    const safeProjectId =
      ev.relatedProjectId && visibleProjectIds.has(ev.relatedProjectId) ? ev.relatedProjectId : undefined;
    const safeDiscoveryId =
      ev.relatedDiscoveryId && visibleDiscoveryIds.has(ev.relatedDiscoveryId) ? ev.relatedDiscoveryId : undefined;

    const body = `${ev.id} ${ev.summary} ${ev.extractedText || ''} ${ev.type} ${safeWorkItemId || ''} ${safeProjectId || ''} ${ev.fileName || ''} ${ev.reviewReport?.summary || ''}`;
    const scored = trimmed
      ? scoreText(trimmed, ev.title, body, mode)
      : { score: 80, matchedConcepts: ['交付物与验收证据'] };
    if (trimmed && scored.score === 0) continue;
    const targetModule: NavModule = safeWorkItemId
      ? 'workitems'
      : safeProjectId
        ? 'projects'
        : safeDiscoveryId
          ? 'discovery'
          : 'workitems';
    list.push({
      id: `ev:${ev.id}`,
      entityType: 'evidence',
      entityLabel: '交付证据',
      title: ev.title,
      snippet: ev.reviewReport?.summary || ev.summary,
      meta: `${ev.type}${safeWorkItemId ? ` · 关联 ${safeWorkItemId}` : safeProjectId ? ` · 项目 ${safeProjectId}` : ''} · ${ev.createdAt}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule,
      navOpts: safeWorkItemId
        ? { workItemId: safeWorkItemId }
        : safeProjectId
          ? { projectId: safeProjectId }
          : safeDiscoveryId
            ? { discoveryId: safeDiscoveryId }
            : {},
    });
  }

  for (const disc of params.discoveries) {
    const body = `${disc.id} ${disc.problemSummary} ${disc.evidenceSummary} ${disc.aiReasoning} ${disc.category} ${disc.status}`;
    const scored = trimmed
      ? scoreText(trimmed, disc.title, body, mode)
      : { score: 83, matchedConcepts: ['会议纪要与工作发现'] };
    if (trimmed && scored.score === 0) continue;
    list.push({
      id: `disc:${disc.id}`,
      entityType: 'discovery',
      entityLabel: 'AI 发现',
      title: disc.title,
      snippet: disc.problemSummary || disc.aiReasoning,
      meta: `${disc.category} · 置信度 ${disc.confidence}% · ${disc.status}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule: 'discovery',
      navOpts: { discoveryId: disc.id },
    });
  }

  for (const prj of params.projects) {
    const body = `${prj.id} ${prj.code} ${prj.objective} ${prj.riskSummary} ${prj.status} ${prj.priority}`;
    const scored = trimmed
      ? scoreText(trimmed, prj.name, body, mode)
      : { score: 78, matchedConcepts: ['战略项目'] };
    if (trimmed && scored.score === 0) continue;
    list.push({
      id: `prj:${prj.id}`,
      entityType: 'project',
      entityLabel: '项目',
      title: `${prj.code || prj.id} · ${prj.name}`,
      snippet: prj.objective,
      meta: `${prj.priority} · ${prj.status} · 截止 ${prj.endDate}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule: 'projects',
      navOpts: { projectId: prj.id },
    });
  }

  for (const risk of params.riskAlerts) {
    const body = `${risk.id} ${risk.title} ${risk.reason} ${risk.aiSuggestion} ${risk.riskType} ${risk.severity} ${risk.status}`;
    const scored = trimmed
      ? scoreText(trimmed, risk.title, body, mode)
      : { score: risk.severity === '高' ? 92 : 79, matchedConcepts: ['风险逾期与阻塞'] };
    if (trimmed && scored.score === 0) continue;
    list.push({
      id: `risk:${risk.id}`,
      entityType: 'risk',
      entityLabel: '风险告警',
      title: risk.title,
      snippet: risk.reason,
      meta: `${risk.severity}风险 · ${risk.riskType} · ${risk.status}`,
      score: scored.score,
      matchedConcepts: scored.matchedConcepts,
      targetModule: 'risks',
      navOpts: { riskId: risk.id },
    });
  }

  const sorted = list.sort((a, b) => b.score - a.score);
  const countsByEntity: GlobalSearchResponse['countsByEntity'] = {
    all: sorted.length,
    workitem: 0,
    signal: 0,
    evidence: 0,
    discovery: 0,
    project: 0,
    risk: 0,
  };
  for (const item of sorted) {
    countsByEntity[item.entityType] += 1;
  }

  const filtered = entity === 'all' ? sorted : sorted.filter((item) => item.entityType === entity);

  return {
    query: trimmed,
    mode,
    entity,
    dataScope: params.dataScope,
    totalIndexedCount,
    countsByEntity,
    results: filtered.slice(0, limit),
  };
}
