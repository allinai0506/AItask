import { Schema, Type } from '@google/genai';
import {
  Approval,
  DiscoveryEvidenceItem,
  Evidence,
  Priority,
  Signal,
  TaskDependency,
  WorkDiscovery,
  WorkItem,
} from '../../src/types/domain';
import { HAFlowDatabase } from '../db/database';
import { nowTimestamp, todayIso } from '../db/seedBootstrap';
import { EnterpriseLLMClient } from '../llm/llmClient';
import { AuthContext, SecurityService } from '../security/auditAndRbac';

const VALID_CATEGORIES: WorkDiscovery['category'][] = [
  '潜在专项项目',
  '重复问题聚簇',
  '关联需求发现',
  '未解决问题识别',
  '依赖与阻塞风险',
];

const VALID_ACTION_TYPES: WorkDiscovery['suggestedActionType'][] = [
  '创建项目',
  '创建任务',
  '关联现有工作',
];

const VALID_PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

const DISCOVERY_LLM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    discoveries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            description: '潜在专项项目 | 重复问题聚簇 | 关联需求发现 | 未解决问题识别 | 依赖与阻塞风险',
          },
          title: { type: Type.STRING },
          problemSummary: { type: Type.STRING },
          relatedSignalIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          relatedWorkItemIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          relatedDependencyIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          evidenceSummary: { type: Type.STRING },
          aiReasoning: { type: Type.STRING },
          suggestedActionType: { type: Type.STRING, description: '创建项目 | 创建任务 | 关联现有工作' },
          suggestedActionLabel: { type: Type.STRING },
          impactScope: { type: Type.STRING },
          priority: { type: Type.STRING, description: 'P0 | P1 | P2 | P3' },
          confidence: { type: Type.NUMBER },
          hasCounterEvidence: { type: Type.BOOLEAN },
          counterEvidenceDetail: { type: Type.STRING, nullable: true },
        },
        required: [
          'category',
          'title',
          'problemSummary',
          'relatedSignalIds',
          'relatedWorkItemIds',
          'relatedDependencyIds',
          'evidenceSummary',
          'aiReasoning',
          'suggestedActionType',
          'suggestedActionLabel',
          'impactScope',
          'priority',
          'confidence',
          'hasCounterEvidence',
        ],
      },
    },
  },
  required: ['discoveries'],
};

const DOMAIN_KEY_TERMS = [
  '504',
  '超时',
  '对账',
  '冲红',
  '税率',
  '尾差',
  '导出',
  '异步',
  '等保',
  '审计日志',
  '冷备',
  '权限隔离',
  '多租户',
  '回款',
  '续费',
  '结算',
  '开票',
  '账期',
  '库存',
  '审批',
  '网关',
  '压测',
  '慢查询',
  '阻塞',
  '延期',
  '回归',
  '接口',
  '凭证',
  '主数据',
  'sap',
  'erp',
  'odata',
  'csv',
  'sla',
  'crm',
  'github',
  'webhook',
  '用友',
  '金蝶',
  '泛微',
  '钉钉',
  '飞书',
  '企微',
  '华东',
  '华南',
  '华北',
  '恒瑞',
  '立讯',
  '精工',
];

const STOP_WORDS = new Set([
  '问题',
  '任务',
  '工作',
  '项目',
  '系统',
  '处理',
  '确认',
  '完成',
  '需要',
  '建议',
  '目前',
  '当前',
  '相关',
  '进行',
  '已经',
  '客户',
  '部门',
  '人员',
  '数据',
  '异常',
  '支持',
  '安排',
  '尽快',
  '同步',
]);

export interface MultiSourceCorrelationCluster {
  clusterKey: string;
  matchedTerms: string[];
  sourceSystems: string[];
  signalIds: string[];
  workItemIds: string[];
  dependencyIds: string[];
}

export interface RecurringIssueCluster {
  clusterKey: string;
  sharedTerms: string[];
  signalIds: string[];
  workItemIds: string[];
  sourceSystems: string[];
  occurrenceCount: number;
  earliestAt?: string;
  latestAt?: string;
}

export interface DependencyRiskChain {
  rootWorkItemId: string;
  rootTitle: string;
  rootStatus: string;
  rootDueDate: string;
  isOverdue: boolean;
  isBlockedOrFailed: boolean;
  downstreamWorkItemIds: string[];
  dependencyIds: string[];
  relatedSignalIds: string[];
  departmentsInvolved: string[];
}

export interface DiscoveryGraphAnalysis {
  analyzedAt: string;
  totals: {
    signals: number;
    workItems: number;
    dependencies: number;
    projects: number;
  };
  multiSourceCorrelations: MultiSourceCorrelationCluster[];
  recurringIssues: RecurringIssueCluster[];
  dependencyChains: DependencyRiskChain[];
}

export interface RejectedHallucinationRecord {
  title: string;
  reason: string;
  hallucinatedIds: string[];
}

export interface DiscoverySynthesisResult {
  created: WorkDiscovery[];
  rejectedHallucinations: RejectedHallucinationRecord[];
  skippedDuplicates: string[];
  dbAnalysis: DiscoveryGraphAnalysis;
  modelUsed: string;
}

function extractTokens(text: string): Set<string> {
  const normalized = (text || '').toLowerCase();
  const tokens = new Set<string>();

  // 1. Explicit high-signal domain terms
  for (const term of DOMAIN_KEY_TERMS) {
    if (normalized.includes(term)) {
      tokens.add(term);
    }
  }

  // 2. Alphanumeric identifiers/codes (e.g., 504, erp, prj-101, wi-1004, opp-7719)
  const latinMatches = normalized.match(/[a-z]{2,}[0-9a-z_-]*|[0-9]{3,}/g) || [];
  for (const m of latinMatches) {
    if (m.length >= 3 && !/^(202\d|1000|http|https|json)$/.test(m)) {
      tokens.add(m);
    }
  }

  // 3. Meaningful Chinese 2-4 char segments around punctuation
  const cnChunks = normalized.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const chunk of cnChunks) {
    if (chunk.length <= 4 && !STOP_WORDS.has(chunk)) {
      tokens.add(chunk);
    }
    for (let i = 0; i <= chunk.length - 2; i++) {
      const bi = chunk.slice(i, i + 2);
      if (!STOP_WORDS.has(bi)) {
        // Keep bigrams only when they match known terms or short focused phrases
        if (DOMAIN_KEY_TERMS.includes(bi)) {
          tokens.add(bi);
        }
      }
    }
  }

  return tokens;
}

function intersectSets(a: Set<string>, b: Set<string>): string[] {
  const out: string[] = [];
  for (const v of a) {
    if (b.has(v)) out.push(v);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const v of a) {
    if (b.has(v)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export class WorkDiscoveryEngine {
  constructor(
    private readonly db: HAFlowDatabase,
    private readonly llm: EnterpriseLLMClient,
    private readonly security: SecurityService
  ) {}

  /**
   * Pure deterministic analysis of real SQLite signals, work items, and task dependencies.
   * Produces factual multi-source correlations, recurring issue clusters, and dependency chains.
   */
  public analyzeRealDatabase(authCtx?: AuthContext): DiscoveryGraphAnalysis {
    const allSignals = this.db.getSignals();
    const allWorkItems = this.db.getWorkItems();
    const allDependencies = this.db.getDependencies();
    const allProjects = this.db.getProjects();
    const allExecutions = this.db.getExecutions();
    const allUsers = this.db.getUsers();
    const isEnterprise = !authCtx || authCtx.role.code === 'EXECUTIVE';
    const workItems = isEnterprise
      ? allWorkItems
      : allWorkItems.filter((w) => this.security.canReadWorkItem(authCtx!, w));
    const wiIds = new Set(workItems.map((w) => w.id));
    const projects = isEnterprise
      ? allProjects
      : allProjects.filter((p) => this.security.canReadProject(authCtx!, p));
    const signals = isEnterprise
      ? allSignals
      : allSignals.filter((s) => this.security.canReadSignal(authCtx!, s, allUsers, allWorkItems, allProjects));
    const dependencies = isEnterprise
      ? allDependencies
      : allDependencies.filter((d) => wiIds.has(d.fromWorkItemId) && wiIds.has(d.toWorkItemId));
    const executions = isEnterprise
      ? allExecutions
      : allExecutions.filter((e) => wiIds.has(e.workItemId));
    const today = todayIso();

    const sigTokens = new Map<string, Set<string>>();
    for (const s of signals) {
      sigTokens.set(s.id, extractTokens(`${s.title} ${s.summary} ${s.rawContent} ${s.sourceExternalId}`));
    }

    const wiTokens = new Map<string, Set<string>>();
    for (const w of workItems) {
      wiTokens.set(
        w.id,
        extractTokens(`${w.title} ${w.objective} ${w.description} ${w.sourceExternalId} ${(w.requiredSkills || []).join(' ')}`)
      );
    }

    // 1. Recurring Issues Detection (signals with strong overlap or pointing to same task/problem)
    const sigAdj = new Map<string, Set<string>>();
    const pairTerms = new Map<string, string[]>();
    for (const s of signals) sigAdj.set(s.id, new Set());

    for (let i = 0; i < signals.length; i++) {
      for (let j = i + 1; j < signals.length; j++) {
        const a = signals[i];
        const b = signals[j];
        const tA = sigTokens.get(a.id)!;
        const tB = sigTokens.get(b.id)!;
        const shared = intersectSets(tA, tB);
        const sim = jaccard(tA, tB);
        const sameTargetWorkItem =
          Boolean(a.linkedWorkItemId && a.linkedWorkItemId === b.linkedWorkItemId) ||
          Boolean(a.convertedWorkItemId && a.convertedWorkItemId === b.convertedWorkItemId);
        const sameExternal = Boolean(a.sourceExternalId && a.sourceExternalId === b.sourceExternalId);

        if (sameTargetWorkItem || sameExternal || shared.length >= 2 || sim >= 0.28) {
          sigAdj.get(a.id)!.add(b.id);
          sigAdj.get(b.id)!.add(a.id);
          pairTerms.set(`${a.id}|${b.id}`, shared);
        }
      }
    }

    const visitedSig = new Set<string>();
    const recurringIssues: RecurringIssueCluster[] = [];
    const multiSourceCorrelations: MultiSourceCorrelationCluster[] = [];
    const sigById = new Map(signals.map((s) => [s.id, s]));

    for (const s of signals) {
      if (visitedSig.has(s.id)) continue;
      const queue = [s.id];
      visitedSig.add(s.id);
      const comp: string[] = [];
      const termCounts = new Map<string, number>();

      while (queue.length > 0) {
        const cur = queue.shift()!;
        comp.push(cur);
        for (const nxt of sigAdj.get(cur) || []) {
          const k1 = `${cur}|${nxt}`;
          const k2 = `${nxt}|${cur}`;
          for (const t of pairTerms.get(k1) || pairTerms.get(k2) || []) {
            termCounts.set(t, (termCounts.get(t) || 0) + 1);
          }
          if (!visitedSig.has(nxt)) {
            visitedSig.add(nxt);
            queue.push(nxt);
          }
        }
      }

      if (comp.length >= 2) {
        const compSignals = comp.map((id) => sigById.get(id)!).filter(Boolean);
        const sharedTerms = Array.from(termCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([t]) => t);
        const sharedSet = new Set(sharedTerms);

        // Find related work items (explicit link OR ≥2 shared terms)
        const relatedWiIds = new Set<string>();
        for (const cs of compSignals) {
          if (cs.linkedWorkItemId) relatedWiIds.add(cs.linkedWorkItemId);
          if (cs.convertedWorkItemId) relatedWiIds.add(cs.convertedWorkItemId);
        }
        for (const w of workItems) {
          if (w.sourceSignalId && comp.includes(w.sourceSignalId)) {
            relatedWiIds.add(w.id);
            continue;
          }
          const overlap = intersectSets(wiTokens.get(w.id)!, sharedSet);
          if (overlap.length >= 2) {
            relatedWiIds.add(w.id);
          }
        }

        // Dependencies touching these work items
        const relatedDepIds = dependencies
          .filter((d) => relatedWiIds.has(d.fromWorkItemId) || relatedWiIds.has(d.toWorkItemId))
          .map((d) => d.id);

        const sourceSystems: string[] = Array.from(
          new Set<string>([
            ...compSignals.map((cs) => cs.sourceSystem),
            ...Array.from(relatedWiIds)
              .map((wid) => workItems.find((w) => w.id === wid)?.sourceSystem)
              .filter((v): v is NonNullable<typeof v> => Boolean(v)),
          ])
        );

        const timestamps = compSignals.map((cs) => cs.receivedAt).filter(Boolean).sort();
        const clusterKey = sharedTerms.slice(0, 3).join('+') || comp.slice(0, 2).join('+');

        recurringIssues.push({
          clusterKey,
          sharedTerms,
          signalIds: comp,
          workItemIds: Array.from(relatedWiIds),
          sourceSystems,
          occurrenceCount: comp.length,
          earliestAt: timestamps[0],
          latestAt: timestamps[timestamps.length - 1],
        });

        if (sourceSystems.length >= 2) {
          multiSourceCorrelations.push({
            clusterKey,
            matchedTerms: sharedTerms,
            sourceSystems,
            signalIds: comp,
            workItemIds: Array.from(relatedWiIds),
            dependencyIds: relatedDepIds,
          });
        }
      }
    }

    // 2. Also detect multi-source correlations anchored on a single WorkItem with signals from different sources
    for (const w of workItems) {
      const linkedSigs = signals.filter(
        (s) =>
          s.linkedWorkItemId === w.id ||
          s.convertedWorkItemId === w.id ||
          w.sourceSignalId === s.id
      );
      const sources = Array.from(new Set([w.sourceSystem, ...linkedSigs.map((s) => s.sourceSystem)]));
      if (sources.length >= 2 && linkedSigs.length >= 1) {
        const alreadyCovered = multiSourceCorrelations.some(
          (c) => c.workItemIds.includes(w.id) && linkedSigs.every((ls) => c.signalIds.includes(ls.id))
        );
        if (!alreadyCovered) {
          const depIds = dependencies
            .filter((d) => d.fromWorkItemId === w.id || d.toWorkItemId === w.id)
            .map((d) => d.id);
          multiSourceCorrelations.push({
            clusterKey: `WI:${w.id}`,
            matchedTerms: Array.from(wiTokens.get(w.id) || []).slice(0, 5),
            sourceSystems: sources,
            signalIds: linkedSigs.map((s) => s.id),
            workItemIds: [w.id],
            dependencyIds: depIds,
          });
        }
      }
    }

    // 3. Dependency Graph & Cascade Blocker Chains
    const wiById = new Map(workItems.map((w) => [w.id, w]));
    const outDeps = new Map<string, TaskDependency[]>();
    for (const d of dependencies) {
      const list = outDeps.get(d.fromWorkItemId) || [];
      list.push(d);
      outDeps.set(d.fromWorkItemId, list);
    }

    const dependencyChains: DependencyRiskChain[] = [];
    for (const [rootId, directDeps] of outDeps.entries()) {
      const rootWi = wiById.get(rootId);
      if (!rootWi) continue;
      if (rootWi.status === '已完成' || rootWi.status === '已取消') continue;

      const isOverdue = Boolean(rootWi.dueDate && rootWi.dueDate < today);
      const hasFailedExec = executions.some((e) => e.workItemId === rootId && e.status === '失败');
      const isBlockedOrFailed = rootWi.status === '阻塞' || hasFailedExec;

      // BFS downstream through blocking / dependency edges
      const downstreamIds = new Set<string>();
      const depIds = new Set<string>();
      const queue = [...directDeps];
      const seenDeps = new Set<string>();

      while (queue.length > 0) {
        const edge = queue.shift()!;
        if (seenDeps.has(edge.id)) continue;
        seenDeps.add(edge.id);
        depIds.add(edge.id);
        if (wiById.has(edge.toWorkItemId) && edge.toWorkItemId !== rootId) {
          downstreamIds.add(edge.toWorkItemId);
          for (const nextEdge of outDeps.get(edge.toWorkItemId) || []) {
            if (!seenDeps.has(nextEdge.id)) queue.push(nextEdge);
          }
        }
      }

      if (downstreamIds.size === 0) continue;
      const anyDownstreamBlocked = Array.from(downstreamIds).some((id) => wiById.get(id)?.status === '阻塞');

      if (isOverdue || isBlockedOrFailed || anyDownstreamBlocked || downstreamIds.size >= 2) {
        const chainWiSet = new Set([rootId, ...downstreamIds]);
        const relatedSignalIds = signals
          .filter(
            (s) =>
              (s.linkedWorkItemId && chainWiSet.has(s.linkedWorkItemId)) ||
              (s.convertedWorkItemId && chainWiSet.has(s.convertedWorkItemId)) ||
              Array.from(chainWiSet).some((wid) => wiById.get(wid)?.sourceSignalId === s.id)
          )
          .map((s) => s.id);
        const depts = Array.from(
          new Set(
            Array.from(chainWiSet)
              .map((wid) => wiById.get(wid)?.departmentId)
              .filter((v): v is string => Boolean(v))
          )
        );
        dependencyChains.push({
          rootWorkItemId: rootId,
          rootTitle: rootWi.title,
          rootStatus: rootWi.status,
          rootDueDate: rootWi.dueDate,
          isOverdue,
          isBlockedOrFailed,
          downstreamWorkItemIds: Array.from(downstreamIds),
          dependencyIds: Array.from(depIds),
          relatedSignalIds,
          departmentsInvolved: depts,
        });
      }
    }

    return {
      analyzedAt: nowTimestamp(),
      totals: {
        signals: signals.length,
        workItems: workItems.length,
        dependencies: dependencies.length,
        projects: projects.length,
      },
      multiSourceCorrelations,
      recurringIssues,
      dependencyChains,
    };
  }

  /**
   * Builds a strictly verifiable evidence chain hydrated exclusively from real SQLite rows.
   */
  public buildEvidenceChain(params: {
    signalIds: string[];
    workItemIds: string[];
    dependencyIds: string[];
    signalsMap: Map<string, Signal>;
    workItemsMap: Map<string, WorkItem>;
    dependenciesMap: Map<string, TaskDependency>;
    evidenceList: Evidence[];
  }): { evidenceChain: DiscoveryEvidenceItem[]; sourceSystems: string[] } {
    const chain: DiscoveryEvidenceItem[] = [];
    const sources = new Set<string>();

    for (const sid of params.signalIds) {
      const s = params.signalsMap.get(sid);
      if (!s) continue;
      sources.add(s.sourceSystem);
      chain.push({
        kind: 'signal',
        id: s.id,
        sourceSystem: s.sourceSystem,
        sourceExternalId: s.sourceExternalId,
        title: s.title,
        excerpt: (s.summary || s.rawContent || '').slice(0, 140),
        status: s.status,
        timestamp: s.receivedAt,
      });
    }

    for (const wid of params.workItemIds) {
      const w = params.workItemsMap.get(wid);
      if (!w) continue;
      sources.add(w.sourceSystem);
      chain.push({
        kind: 'work_item',
        id: w.id,
        sourceSystem: w.sourceSystem,
        sourceExternalId: w.sourceExternalId,
        title: w.title,
        excerpt: `状态:${w.status} | 优先级:${w.priority} | 截止:${w.dueDate || '未设'} | 目标:${w.objective.slice(0, 80)}`,
        status: w.status,
        timestamp: w.lastUpdatedAt,
      });
    }

    for (const did of params.dependencyIds) {
      const dep = params.dependenciesMap.get(did);
      if (!dep) continue;
      const fromWi = params.workItemsMap.get(dep.fromWorkItemId);
      const toWi = params.workItemsMap.get(dep.toWorkItemId);
      const relLabel = dep.type === 'blocks' ? '阻塞' : '关联';
      chain.push({
        kind: 'dependency',
        id: dep.id,
        sourceSystem: '任务依赖图谱',
        title: `${dep.fromWorkItemId}（${fromWi?.status || '未知'}）—[${relLabel}]→ ${dep.toWorkItemId}（${toWi?.status || '未知'}）`,
        excerpt: dep.note || `${fromWi?.title || dep.fromWorkItemId} ${relLabel} ${toWi?.title || dep.toWorkItemId}`,
      });
    }

    // Include up to 3 directly linked real Evidence records from DB
    const wiSet = new Set(params.workItemIds);
    const linkedEv = params.evidenceList.filter(
      (ev) => ev.relatedWorkItemId && wiSet.has(ev.relatedWorkItemId)
    );
    for (const ev of linkedEv.slice(0, 3)) {
      sources.add(ev.sourceSystem);
      chain.push({
        kind: 'evidence',
        id: ev.id,
        sourceSystem: ev.sourceSystem,
        sourceExternalId: ev.sourceExternalId,
        title: ev.title,
        excerpt: ev.summary.slice(0, 140),
        timestamp: ev.createdAt,
      });
    }

    return {
      evidenceChain: chain,
      sourceSystems: Array.from(sources),
    };
  }

  /**
   * Evaluates real database counter-evidence (never fabricates fictional facts).
   */
  public evaluateDatabaseCounterEvidence(params: {
    verifiedSignals: Signal[];
    verifiedWorkItems: WorkItem[];
    allWorkItems: WorkItem[];
    distinctSourceCount: number;
  }): { hasCounterEvidence: boolean; notes: string[] } {
    const today = todayIso();
    const notes: string[] = [];

    const completedOrReview = params.verifiedWorkItems.filter(
      (w) => w.status === '已完成' || w.status === '待验收'
    );
    if (completedOrReview.length > 0) {
      notes.push(
        `库内反证：关联任务中已有 ${completedOrReview.length} 项处于「${completedOrReview
          .map((w) => `${w.id}:${w.status}`)
          .join('、')}」，部分问题可能已进入收尾或解决阶段，立项/建单前需核实最新进展。`
      );
    }

    const handledSignals = params.verifiedSignals.filter(
      (s) => s.status === '已忽略' || s.status === '已转化为任务' || s.status === '已关联现有任务'
    );
    if (handledSignals.length > 0) {
      notes.push(
        `库内反证：${handledSignals.length} 条关联信号已被处置（${handledSignals
          .slice(0, 3)
          .map((s) => `${s.id}:${s.status}`)
          .join('、')}），需避免与既有跟踪事项重复立项。`
      );
    }

    const projectIds = Array.from(
      new Set(params.verifiedWorkItems.map((w) => w.projectId).filter((v): v is string => Boolean(v)))
    );
    if (projectIds.length > 0) {
      const verifiedWiSet = new Set(params.verifiedWorkItems.map((w) => w.id));
      const healthySiblings = params.allWorkItems.filter(
        (w) =>
          w.projectId &&
          projectIds.includes(w.projectId) &&
          !verifiedWiSet.has(w.id) &&
          (w.status === '已完成' || (w.status === '进行中' && (!w.dueDate || w.dueDate >= today)))
      );
      if (healthySiblings.length > 0) {
        notes.push(
          `库内对照样本：同属项目（${projectIds.join('/')}）下仍有 ${healthySiblings.length} 项任务运行正常或已完成（如 ${healthySiblings
            .slice(0, 2)
            .map((w) => `${w.id}:${w.status}`)
            .join('、')}），说明影响可能局部存在，建议先明确边界再决策范围。`
        );
      }
    }

    if (params.distinctSourceCount <= 1 && params.verifiedSignals.length > 0) {
      notes.push(
        `证据边界提示：当前仅关联到 ${params.distinctSourceCount} 个信息来源渠道，尚未形成跨系统交叉印证，建议人工复核后再决定是否扩大范围。`
      );
    }

    return {
      hasCounterEvidence: notes.length > 0,
      notes,
    };
  }

  /**
   * Hydrates legacy/seeded discoveries with real SQLite evidenceChain and sourceSystems
   * if not already persisted, without fabricating any records.
   */
  public hydrateDiscoveriesFromDb(discoveries: WorkDiscovery[]): WorkDiscovery[] {
    const signals = this.db.getSignals();
    const workItems = this.db.getWorkItems();
    const dependencies = this.db.getDependencies();
    const evidenceList = this.db.getEvidence();

    const signalsMap = new Map(signals.map((s) => [s.id, s]));
    const workItemsMap = new Map(workItems.map((w) => [w.id, w]));
    const dependenciesMap = new Map(dependencies.map((d) => [d.id, d]));

    return discoveries.map((d) => {
      if (d.evidenceChain && d.evidenceChain.length > 0 && d.sourceSystems && d.sourceSystems.length > 0) {
        return d;
      }
      const verifiedSignalIds = d.relatedSignalIds.filter((id) => signalsMap.has(id));
      const verifiedWorkItemIds = d.relatedWorkItemIds.filter((id) => workItemsMap.has(id));
      const wiSet = new Set(verifiedWorkItemIds);
      const inferredDepIds =
        d.relatedDependencyIds && d.relatedDependencyIds.length > 0
          ? d.relatedDependencyIds.filter((id) => dependenciesMap.has(id))
          : dependencies
              .filter((dep) => wiSet.has(dep.fromWorkItemId) && wiSet.has(dep.toWorkItemId))
              .map((dep) => dep.id);

      const { evidenceChain, sourceSystems } = this.buildEvidenceChain({
        signalIds: verifiedSignalIds,
        workItemIds: verifiedWorkItemIds,
        dependencyIds: inferredDepIds,
        signalsMap,
        workItemsMap,
        dependenciesMap,
        evidenceList,
      });

      return {
        ...d,
        relatedDependencyIds: inferredDepIds,
        sourceSystems,
        evidenceChain,
      };
    });
  }

  /**
   * Real-DB Grounded AI Proactive Work Discovery:
   * 1. Pre-analyzes real SQLite signals, work items, and task dependencies.
   * 2. Calls real EnterpriseLLMClient (fail-closed 503 if unconfigured) with full DB facts.
   * 3. Strictly grounds & verifies EVERY returned ID against SQLite; rejects fabricated discoveries.
   * 4. Hydrates verifiable evidenceChain + DB counter-evidence; never fabricates 7-element drafts.
   * 5. Creates pending Approval records requiring human approval before any Project/WorkItem is created.
   */
  public async synthesizeDiscoveriesWithLLM(
    actorId: string,
    actorName: string,
    authCtx?: AuthContext
  ): Promise<DiscoverySynthesisResult> {
    const allSignals = this.db.getSignals();
    const allWorkItems = this.db.getWorkItems();
    const allDependencies = this.db.getDependencies();
    const allProjects = this.db.getProjects();
    const evidenceList = this.db.getEvidence();
    const existingDiscoveries = this.db.getDiscoveries();
    const users = this.db.getUsers();
    const roles = this.db.getRoles();
    const isEnterprise = !authCtx || authCtx.role.code === 'EXECUTIVE';
    const workItems = isEnterprise
      ? allWorkItems
      : allWorkItems.filter((w) => this.security.canReadWorkItem(authCtx!, w));
    const wiIds = new Set(workItems.map((w) => w.id));
    const projects = isEnterprise
      ? allProjects
      : allProjects.filter((p) => this.security.canReadProject(authCtx!, p));
    const signals = isEnterprise
      ? allSignals
      : allSignals.filter((s) => this.security.canReadSignal(authCtx!, s, users, allWorkItems, allProjects));
    const dependencies = isEnterprise
      ? allDependencies
      : allDependencies.filter((d) => wiIds.has(d.fromWorkItemId) && wiIds.has(d.toWorkItemId));

    const dbAnalysis = this.analyzeRealDatabase(authCtx);

    const signalsMap = new Map(signals.map((s) => [s.id, s]));
    const workItemsMap = new Map(workItems.map((w) => [w.id, w]));
    const dependenciesMap = new Map(dependencies.map((d) => [d.id, d]));

    // Ensure all signals/workItems mentioned in graph findings are included in prompt context
    const prioritizedSigIds = new Set<string>();
    for (const c of dbAnalysis.multiSourceCorrelations) c.signalIds.forEach((id) => prioritizedSigIds.add(id));
    for (const r of dbAnalysis.recurringIssues) r.signalIds.forEach((id) => prioritizedSigIds.add(id));
    for (const ch of dbAnalysis.dependencyChains) ch.relatedSignalIds.forEach((id) => prioritizedSigIds.add(id));
    for (const s of signals.slice(0, 30)) prioritizedSigIds.add(s.id);

    const prioritizedWiIds = new Set<string>();
    for (const c of dbAnalysis.multiSourceCorrelations) c.workItemIds.forEach((id) => prioritizedWiIds.add(id));
    for (const ch of dbAnalysis.dependencyChains) {
      prioritizedWiIds.add(ch.rootWorkItemId);
      ch.downstreamWorkItemIds.forEach((id) => prioritizedWiIds.add(id));
    }
    for (const w of workItems.slice(0, 30)) prioritizedWiIds.add(w.id);

    const promptSignals = Array.from(prioritizedSigIds)
      .map((id) => signalsMap.get(id))
      .filter((s): s is Signal => Boolean(s));
    const promptWorkItems = Array.from(prioritizedWiIds)
      .map((id) => workItemsMap.get(id))
      .filter((w): w is WorkItem => Boolean(w));

    const systemInstruction = `你是 HAFlow「全局调度主 Agent」，负责基于真实数据库中的多源信号、工作事项和任务依赖图谱，执行「AI 主动工作发现（Work Discovery）」。
【铁律 — 严禁编造任何事实】：
1. 你输出的所有 relatedSignalIds、relatedWorkItemIds、relatedDependencyIds 必须 100% 严格来自下方提供的真实数据库 ID 列表，严禁捏造任何不存在的 ID、客户数、金额、百分比或时间。
2. 必须综合分析：多源信息关联（跨渠道交叉印证）、重复问题聚簇、以及任务依赖阻塞链路。
3. 每条发现必须提供清晰可追溯的 evidenceSummary（引用真实 ID 与来源渠道），并在 hasCounterEvidence / counterEvidenceDetail 中客观提示反证、已解决项、正常对照样本或证据边界限制（严禁虚构不存在的反证故事）。
4. 不要与【已有发现】重复；如果库内确实没有可证实的新发现，请返回空数组 discoveries: []，绝不强行编造。
5. 你只能输出「待评估」的发现建议，不得假定项目或任务已自动创建，最终创建必须交由人工审批。`;

    const userPrompt = `【真实数据库预分析事实（供重点参考，均来自 SQLite）】
- 多源信息关联聚簇 (${dbAnalysis.multiSourceCorrelations.length}):
${
  dbAnalysis.multiSourceCorrelations
    .map(
      (c) =>
        `  * 主题[${c.clusterKey}] 渠道:[${c.sourceSystems.join('+')}] 信号:[${c.signalIds.join(',')}] 任务:[${c.workItemIds.join(',')}] 依赖:[${c.dependencyIds.join(',')}]`
    )
    .join('\n') || '  (无)'
}
- 重复问题识别 (${dbAnalysis.recurringIssues.length}):
${
  dbAnalysis.recurringIssues
    .map(
      (r) =>
        `  * 主题[${r.clusterKey}] 重复次数:${r.occurrenceCount} 渠道:[${r.sourceSystems.join(',')}] 信号:[${r.signalIds.join(',')}] 任务:[${r.workItemIds.join(',')}]`
    )
    .join('\n') || '  (无)'
}
- 依赖关系与阻塞链路 (${dbAnalysis.dependencyChains.length}):
${
  dbAnalysis.dependencyChains
    .map(
      (ch) =>
        `  * 上游 ${ch.rootWorkItemId}(${ch.rootStatus}, 截止:${ch.rootDueDate}${ch.isOverdue ? ', 已延期' : ''}) -> 下游[${ch.downstreamWorkItemIds.join(',')}] 依赖边:[${ch.dependencyIds.join(',')}] 关联信号:[${ch.relatedSignalIds.join(',')}]`
    )
    .join('\n') || '  (无)'
}

【真实库内信号列表 (${promptSignals.length}/${signals.length})】
${promptSignals.map((s) => `${s.id} | 来源:${s.sourceSystem} | 外部ID:${s.sourceExternalId} | 状态:${s.status} | 时间:${s.receivedAt} | 标题:${s.title} | 摘要:${s.summary}`).join('\n')}

【真实库内工作事项列表 (${promptWorkItems.length}/${workItems.length})】
${promptWorkItems.map((w) => `${w.id} | 状态:${w.status} | 优先级:${w.priority} | 部门:${w.departmentId} | 项目:${w.projectId || '无'} | 截止:${w.dueDate || '未设'} | 来源:${w.sourceSystem} | 标题:${w.title}`).join('\n')}

【真实库内任务依赖关系 (${dependencies.length})】
${dependencies.map((d) => `${d.id} | ${d.fromWorkItemId} --(${d.type})--> ${d.toWorkItemId} | 备注:${d.note || '无'}`).join('\n') || '(无)'}

【已有发现（严禁重复）】
${existingDiscoveries.map((d) => `${d.id}: ${d.title} (信号:${d.relatedSignalIds.join(',')} / 任务:${d.relatedWorkItemIds.join(',')})`).join('\n') || '(无)'}`;

    const llmRes = await this.llm.generateJson<{
      discoveries: Array<
        Partial<WorkDiscovery> & {
          relatedDependencyIds?: string[];
          evidenceSignalIds?: string[];
        }
      >;
    }>({
      systemInstruction,
      userPrompt,
      responseSchema: DISCOVERY_LLM_SCHEMA,
    });

    const ts = nowTimestamp();
    const created: WorkDiscovery[] = [];
    const rejectedHallucinations: RejectedHallucinationRecord[] = [];
    const skippedDuplicates: string[] = [];

    // Find an authorized default approver (DEPT_LEAD or EXECUTIVE) for pending approval records
    const approverRoleIds = new Set(roles.filter((r) => r.canApproveDiscovery).map((r) => r.id));
    const defaultApprover =
      users.find((u) => u.id === actorId && approverRoleIds.has(u.roleId)) ||
      users.find((u) => approverRoleIds.has(u.roleId)) ||
      users[0];

    const existingTitleSet = new Set(existingDiscoveries.map((d) => d.title.trim().toLowerCase()));
    const existingEntitySigs = new Set(
      existingDiscoveries.map((d) =>
        [
          ...[...d.relatedSignalIds].sort(),
          ...[...d.relatedWorkItemIds].sort(),
        ].join('|')
      )
    );

    for (const [idx, raw] of (llmRes.data.discoveries || []).entries()) {
      const title = String(raw.title || '').trim();
      if (!title) {
        rejectedHallucinations.push({
          title: '(空标题)',
          reason: '模型输出缺少有效标题，已拦截',
          hallucinatedIds: [],
        });
        continue;
      }

      // Ground every cited ID strictly against real SQLite primary keys
      const rawSigIds = Array.from(
        new Set([...(raw.relatedSignalIds || []), ...(raw.evidenceSignalIds || [])].map(String))
      );
      const rawWiIds = Array.from(new Set((raw.relatedWorkItemIds || []).map(String)));
      const rawDepIds = Array.from(new Set((raw.relatedDependencyIds || []).map(String)));

      const verifiedSignalIds: string[] = [];
      const verifiedWorkItemIds: string[] = [];
      const verifiedDepIds: string[] = [];
      const strippedHallucinatedIds: string[] = [];

      for (const id of rawSigIds) {
        if (signalsMap.has(id)) verifiedSignalIds.push(id);
        else strippedHallucinatedIds.push(id);
      }
      for (const id of rawWiIds) {
        if (workItemsMap.has(id)) verifiedWorkItemIds.push(id);
        else strippedHallucinatedIds.push(id);
      }
      for (const id of rawDepIds) {
        if (dependenciesMap.has(id)) verifiedDepIds.push(id);
        else strippedHallucinatedIds.push(id);
      }

      // Auto-include dependency endpoints if a verified dependency edge is cited, and auto-attach connecting edges between verified work items
      const wiSet = new Set(verifiedWorkItemIds);
      for (const depId of verifiedDepIds) {
        const dep = dependenciesMap.get(depId)!;
        if (workItemsMap.has(dep.fromWorkItemId)) wiSet.add(dep.fromWorkItemId);
        if (workItemsMap.has(dep.toWorkItemId)) wiSet.add(dep.toWorkItemId);
      }
      const finalWorkItemIds = Array.from(wiSet);
      const depSet = new Set(verifiedDepIds);
      for (const dep of dependencies) {
        if (wiSet.has(dep.fromWorkItemId) && wiSet.has(dep.toWorkItemId)) {
          depSet.add(dep.id);
        }
      }
      const finalDepIds = Array.from(depSet);

      // STRICT ANTI-FABRICATION GATE:
      // Reject any discovery that lacks verifiable real-DB backing (must cite >= 2 real DB records, or >= 1 verified dependency chain)
      const verifiedTotal = verifiedSignalIds.length + finalWorkItemIds.length + finalDepIds.length;
      if (verifiedTotal < 2) {
        rejectedHallucinations.push({
          title,
          reason: `仅命中 ${verifiedTotal} 条真实数据库记录（需至少 2 条真实信号/任务/依赖交叉印证），疑似模型编造，已拒绝入库`,
          hallucinatedIds: strippedHallucinatedIds,
        });
        continue;
      }

      // Deduplication against existing discoveries (exact title or identical verified evidence set)
      const entitySig = [...[...verifiedSignalIds].sort(), ...[...finalWorkItemIds].sort()].join('|');
      if (existingTitleSet.has(title.toLowerCase()) || (entitySig && existingEntitySigs.has(entitySig))) {
        skippedDuplicates.push(title);
        continue;
      }
      existingTitleSet.add(title.toLowerCase());
      if (entitySig) existingEntitySigs.add(entitySig);

      const verifiedSignals = verifiedSignalIds.map((id) => signalsMap.get(id)!);
      const verifiedWorkItems = finalWorkItemIds.map((id) => workItemsMap.get(id)!);

      // Build 100% SQLite-hydrated evidence chain & real source systems
      const { evidenceChain, sourceSystems } = this.buildEvidenceChain({
        signalIds: verifiedSignalIds,
        workItemIds: finalWorkItemIds,
        dependencyIds: finalDepIds,
        signalsMap,
        workItemsMap,
        dependenciesMap,
        evidenceList,
      });

      // Evaluate real-DB counter-evidence and combine honestly with LLM counter-evidence hint
      const dbCounter = this.evaluateDatabaseCounterEvidence({
        verifiedSignals,
        verifiedWorkItems,
        allWorkItems: workItems,
        distinctSourceCount: sourceSystems.length,
      });

      const llmCounterText = String(raw.counterEvidenceDetail || '').trim();
      const combinedCounterParts: string[] = [];
      if (raw.hasCounterEvidence && llmCounterText) {
        combinedCounterParts.push(llmCounterText);
      }
      for (const note of dbCounter.notes) {
        if (!combinedCounterParts.some((p) => p.includes(note.slice(0, 18)))) {
          combinedCounterParts.push(note);
        }
      }
      const hasCounterEvidence = combinedCounterParts.length > 0;
      const counterEvidenceDetail = hasCounterEvidence
        ? combinedCounterParts.join('；')
        : '已检索关联任务、信号及同项目任务状态，暂未发现明确相反记录；人工审批前仍请结合一线业务最新口径复核。';

      const category = VALID_CATEGORIES.includes(raw.category as WorkDiscovery['category'])
        ? (raw.category as WorkDiscovery['category'])
        : finalDepIds.length > 0
          ? '依赖与阻塞风险'
          : verifiedSignalIds.length >= 2
            ? '重复问题聚簇'
            : '关联需求发现';

      const suggestedActionType = VALID_ACTION_TYPES.includes(
        raw.suggestedActionType as WorkDiscovery['suggestedActionType']
      )
        ? (raw.suggestedActionType as WorkDiscovery['suggestedActionType'])
        : '创建任务';

      const priority = VALID_PRIORITIES.includes(raw.priority as Priority)
        ? (raw.priority as Priority)
        : 'P1';

      const confidenceRaw = Number(raw.confidence);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.max(0.1, Math.min(0.99, confidenceRaw > 1 ? confidenceRaw / 100 : confidenceRaw))
        : 0.75;

      // Grounded non-fabricating draft: only inherit unambiguous project/department from verified DB tasks;
      // NEVER fabricate ownerId, startDate, dueDate, or acceptanceCriteria!
      const uniqueProjects = Array.from(
        new Set(verifiedWorkItems.map((w) => w.projectId).filter((v): v is string => Boolean(v)))
      );
      const uniqueDepts = Array.from(new Set(verifiedWorkItems.map((w) => w.departmentId).filter(Boolean)));
      const groundedProjectId = uniqueProjects.length === 1 ? uniqueProjects[0] : null;
      const groundedDeptId = uniqueDepts.length === 1 ? uniqueDepts[0] : '';

      const id = `DISC-${Date.now().toString().slice(-4)}-${idx + 1}`;
      const factVerification = {
        verifiedSignalCount: verifiedSignalIds.length,
        verifiedWorkItemCount: finalWorkItemIds.length,
        verifiedDependencyCount: finalDepIds.length,
        distinctSourceCount: sourceSystems.length,
        strippedHallucinatedIds,
        analyzedAt: ts,
        modelUsed: llmRes.model,
      };

      const groundedEvidenceSummary =
        String(raw.evidenceSummary || '').trim() ||
        `关联 ${verifiedSignalIds.length} 条真实信号（${sourceSystems.join('、') || '内部记录'}）、${finalWorkItemIds.length} 项任务与 ${finalDepIds.length} 条依赖关系。`;

      const disc: WorkDiscovery = {
        id,
        category,
        title,
        problemSummary: String(raw.problemSummary || title).trim(),
        relatedSignalIds: verifiedSignalIds,
        relatedWorkItemIds: finalWorkItemIds,
        relatedDependencyIds: finalDepIds,
        sourceSystems,
        evidenceChain,
        factVerification,
        evidenceSummary: groundedEvidenceSummary,
        aiReasoning: `${String(raw.aiReasoning || '').trim()}（由全局调度主 Agent · ${llmRes.model} 基于真实库内信号/任务/依赖分析生成，已核验 ${verifiedSignalIds.length} 信号 / ${finalWorkItemIds.length} 任务 / ${finalDepIds.length} 依赖${
          strippedHallucinatedIds.length > 0
            ? `，并剔除 ${strippedHallucinatedIds.length} 个未命中库内记录的引用`
            : ''
        }）`,
        suggestedActionType,
        suggestedActionLabel:
          String(raw.suggestedActionLabel || '').trim() || '请人工审批并补齐七要素后创建工作事项',
        impactScope:
          String(raw.impactScope || '').trim() ||
          (uniqueDepts.length > 0 ? `涉及部门：${uniqueDepts.join(' · ')}` : '待审批人确认影响范围'),
        priority,
        confidence,
        hasCounterEvidence,
        counterEvidenceDetail,
        status: '待评估',
        createdAt: ts,
        suggestedWorkItemDraft: {
          title,
          objective: String(raw.problemSummary || '').trim(),
          departmentId: groundedDeptId,
          ownerId: '', // Never fabricate owner; approver must confirm
          assigneeType: 'human',
          assigneeId: '',
          startDate: '', // Never fabricate startDate; approver must confirm
          dueDate: '', // Never fabricate dueDate; approver must confirm
          priority,
          acceptanceCriteria: '', // Never fabricate acceptanceCriteria; approver must confirm
          projectId: groundedProjectId,
        },
      };

      this.db.upsertDiscovery(disc);

      // Create mandatory human approval request before any Project or WorkItem can be created
      if (defaultApprover) {
        const approval: Approval = {
          id: `APR-DISC-${Date.now().toString().slice(-5)}-${idx + 1}`,
          targetType: 'discovery',
          targetId: disc.id,
          title: `AI 工作发现人工审批：${disc.title}`,
          requesterType: 'agent',
          requesterId: 'agt-master',
          approverId: defaultApprover.id,
          status: '待审批',
          createdAt: ts,
        };
        this.db.upsertApproval(approval);
      }

      created.push(disc);
    }

    this.security.recordAudit({
      actorType: 'agent',
      actorId: 'agt-master',
      actorName: `Orchestrator 主 Agent (触发人:${actorName})`,
      category: 'Agent执行',
      entityType: 'Discovery',
      entityId: created.map((c) => c.id).join(',') || 'NONE',
      action: 'AI 主动工作发现聚类（真实数据核验）',
      result: '成功',
      detail: `使用 ${llmRes.model} 分析库内 ${signals.length} 信号、${workItems.length} 任务与 ${dependencies.length} 依赖（发现 ${dbAnalysis.multiSourceCorrelations.length} 组多源关联、${dbAnalysis.recurringIssues.length} 组重复问题、${dbAnalysis.dependencyChains.length} 条依赖链路）；新生成 ${created.length} 条已核验发现，拦截 ${rejectedHallucinations.length} 条无事实依据建议，跳过 ${skippedDuplicates.length} 条重复建议。`,
    });

    return {
      created,
      rejectedHallucinations,
      skippedDuplicates,
      dbAnalysis,
      modelUsed: llmRes.model,
    };
  }
}
