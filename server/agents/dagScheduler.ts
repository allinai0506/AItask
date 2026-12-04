import { ExecutionPlanNode, ExecutionStep } from '../../src/types/domain';
import { validateConditionExpressionSafety } from './dagConditionParser';

export interface DagNodeLike {
  nodeId: string;
  title: string;
  prerequisites: string[];
  conditionExpr?: string;
}

export interface DagValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
  levelByNodeId: Record<string, number>;
  entryNodeIds: string[];
}

export interface DagProgressSummary {
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  blocked: number;
  pending: number;
  running: number;
  paused: number;
  waitingApproval: number;
  waitingExecutor: number;
  progressPercent: number;
  allTerminalSuccess: boolean;
}

export function validateDagNodes(nodes: DagNodeLike[]): DagValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { valid: false, errors: ['DAG 计划不能为空'], topologicalOrder: [], levelByNodeId: {}, entryNodeIds: [] };
  }

  const idSet = new Set<string>();
  for (const n of nodes) {
    const id = String(n.nodeId || '').trim();
    if (!id) { errors.push(`节点「${n.title || '未命名'}」缺少唯一节点 ID`); continue; }
    if (idSet.has(id)) errors.push(`DAG 存在重复节点 ID「${id}」`);
    idSet.add(id);
    if (n.conditionExpr) {
      const condSafety = validateConditionExpressionSafety(n.conditionExpr);
      if (!condSafety.valid) errors.push(`节点「${id}」条件表达式不合法：${condSafety.error}`);
    }
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const levelByNodeId: Record<string, number> = {};
  for (const id of idSet) { inDegree.set(id, 0); adjacency.set(id, []); levelByNodeId[id] = 0; }

  for (const n of nodes) {
    const id = String(n.nodeId || '').trim();
    if (!idSet.has(id)) continue;
    const seenDeps = new Set<string>();
    for (const rawDep of n.prerequisites || []) {
      const dep = String(rawDep || '').trim();
      if (!dep) continue;
      if (dep === id) { errors.push(`节点「${id}」不能依赖自身（自环）`); continue; }
      if (!idSet.has(dep)) { errors.push(`节点「${id}」引用了不存在的前置依赖「${dep}」`); continue; }
      if (seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      adjacency.get(dep)!.push(id);
      inDegree.set(id, (inDegree.get(id) || 0) + 1);
    }
  }

  const queue: string[] = [];
  const entryNodeIds: string[] = [];
  for (const id of idSet) {
    if ((inDegree.get(id) || 0) === 0) { queue.push(id); entryNodeIds.push(id); }
  }

  const topologicalOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const curr = queue[head];
    topologicalOrder.push(curr);
    const currLevel = levelByNodeId[curr] || 0;
    for (const next of adjacency.get(curr) || []) {
      levelByNodeId[next] = Math.max(levelByNodeId[next] || 0, currLevel + 1);
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length < idSet.size) {
    const cyclicIds = Array.from(idSet).filter((id) => !topologicalOrder.includes(id));
    errors.push(`DAG 存在循环依赖环路，涉及节点：${cyclicIds.join('、')}`);
  }

  return { valid: errors.length === 0, errors, topologicalOrder, levelByNodeId, entryNodeIds };
}

export function validateExecutionPlanDag(nodes: ExecutionPlanNode[]): DagValidationResult {
  return validateDagNodes(
    nodes.map((n, idx) => ({
      nodeId: (n.id || `STEP-${idx + 1}`).trim(),
      title: n.title,
      prerequisites: Array.isArray(n.prerequisites) ? n.prerequisites : [],
      conditionExpr: n.conditionExpr,
    }))
  );
}

export function validateExecutionStepsDag(steps: ExecutionStep[]): DagValidationResult {
  const idToPlanId = new Map<string, string>();
  for (const s of steps) {
    const canonical = (s.planNodeId || s.id).trim();
    idToPlanId.set(s.id, canonical);
    idToPlanId.set(canonical, canonical);
  }
  return validateDagNodes(
    steps.map((s) => ({
      nodeId: (s.planNodeId || s.id).trim(),
      title: s.title,
      prerequisites: (s.dependsOnStepIds || []).map((dep) => idToPlanId.get(dep) || dep),
      conditionExpr: s.conditionExpr,
    }))
  );
}

export function resolvePrerequisiteSteps(step: ExecutionStep, allSteps: ExecutionStep[]): ExecutionStep[] {
  const resolved: ExecutionStep[] = [];
  for (const depRef of step.dependsOnStepIds || []) {
    const target = allSteps.find((s) => s.planNodeId === depRef || s.id === depRef);
    if (target) resolved.push(target);
  }
  return resolved;
}

export function areStepPrerequisitesSatisfied(step: ExecutionStep, allSteps: ExecutionStep[]): boolean {
  const deps = step.dependsOnStepIds || [];
  for (const depRef of deps) {
    const target = allSteps.find((s) => s.planNodeId === depRef || s.id === depRef);
    if (!target || (target.status !== '已完成' && target.status !== '已跳过')) return false;
  }
  return true;
}

export function propagateFailureBlocking(steps: ExecutionStep[], ts: string): { steps: ExecutionStep[]; newlyBlockedStepIds: string[] } {
  const cloned = steps.map((s) => ({ ...s }));
  const newlyBlockedStepIds: string[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '待执行') continue;
      const blockingParents = resolvePrerequisiteSteps(step, cloned).filter((p) => p.status === '失败' || p.status === '已阻断');
      if (blockingParents.length === 0) continue;

      const rootBlockers = new Set<string>();
      for (const bp of blockingParents) {
        if (bp.status === '失败' || !bp.blockedByStepIds?.length) rootBlockers.add(bp.planNodeId || bp.id);
        else bp.blockedByStepIds.forEach((rb) => rootBlockers.add(rb));
      }
      const blockerList = Array.from(rootBlockers);
      const reason = `前置依赖节点 [${blockerList.join('、')}] 执行失败，当前节点已被依赖阻断`;
      cloned[i] = {
        ...step, status: '已阻断', timestamp: ts, blockedByStepIds: blockerList,
        errorCode: 'DEPENDENCY_BLOCKED', errorMessage: reason, outputSnippet: reason,
        logDetail: `${step.logDetail}｜[依赖阻断 @ ${ts}] ${reason}`,
      };
      newlyBlockedStepIds.push(step.id);
      changed = true;
    }
  }
  return { steps: cloned, newlyBlockedStepIds };
}

export function unblockRecoveredSteps(steps: ExecutionStep[]): ExecutionStep[] {
  const cloned = steps.map((s) => ({ ...s }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '已阻断') continue;
      if (!resolvePrerequisiteSteps(step, cloned).some((p) => p.status === '失败' || p.status === '已阻断')) {
        cloned[i] = { ...step, status: '待执行', blockedByStepIds: undefined, errorCode: undefined, errorMessage: undefined, outputSnippet: undefined };
        changed = true;
      }
    }
  }
  return cloned;
}

export function propagateConditionalSkips(steps: ExecutionStep[], ts: string): { steps: ExecutionStep[]; cascadedSkippedIds: string[] } {
  const cloned = steps.map((s) => ({ ...s }));
  const cascadedSkippedIds: string[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '待执行') continue;
      const prereqs = resolvePrerequisiteSteps(step, cloned);
      if (prereqs.length === 0 || !prereqs.every((p) => p.status === '已跳过')) continue;

      const reason = `所有前置条件分支节点 [${prereqs.map((p) => p.planNodeId || p.id).join('、')}] 均未命中并跳过，当前下游节点自动级联跳过`;
      cloned[i] = {
        ...step, status: '已跳过', timestamp: ts, completedAt: ts, durationMs: 0,
        outputSnippet: reason, logDetail: `${step.logDetail}｜[分支级联跳过 @ ${ts}] ${reason}`,
      };
      cascadedSkippedIds.push(step.id);
      changed = true;
    }
  }
  return { steps: cloned, cascadedSkippedIds };
}

export function selectNextDagReadyBatch(steps: ExecutionStep[]): ExecutionStep[] {
  const levelMap = validateExecutionStepsDag(steps).levelByNodeId;
  const getLevel = (s: ExecutionStep) => (typeof s.topoLevel === 'number' ? s.topoLevel : (levelMap[s.planNodeId || s.id] ?? 0));

  const eligible = steps
    .filter((s) => (s.status === '待执行' || s.status === '执行中') && areStepPrerequisitesSatisfied(s, steps))
    .sort((a, b) => getLevel(a) - getLevel(b) || a.stepOrder - b.stepOrder);

  if (eligible.length === 0) return [];

  const readyParallel = eligible.filter((s) => s.executionMode === 'parallel');
  if (readyParallel.length > 0) {
    const minLevel = getLevel(eligible[0]);
    const parallelAtFrontier = readyParallel.filter((s) => getLevel(s) === minLevel);
    if (parallelAtFrontier.length > 0) return parallelAtFrontier;
    if (eligible[0].executionMode === 'parallel') return readyParallel;
  }
  return [eligible[0]];
}

export function computeDagProgress(steps: ExecutionStep[]): DagProgressSummary {
  const counts: Record<string, number> = {};
  for (const s of steps) counts[s.status] = (counts[s.status] || 0) + 1;

  const total = steps.length;
  const completed = counts['已完成'] || 0;
  const skipped = counts['已跳过'] || 0;
  const terminalSuccess = completed + skipped;
  return {
    total,
    completed,
    skipped,
    failed: counts['失败'] || 0,
    blocked: counts['已阻断'] || 0,
    pending: counts['待执行'] || 0,
    running: counts['执行中'] || 0,
    paused: counts['已暂停'] || 0,
    waitingApproval: counts['待审批'] || 0,
    waitingExecutor: counts['等待执行器'] || 0,
    progressPercent: total === 0 ? 0 : Math.round((terminalSuccess / total) * 100),
    allTerminalSuccess: total > 0 && terminalSuccess === total,
  };
}
