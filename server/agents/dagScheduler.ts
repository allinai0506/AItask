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

/**
 * Validates a DAG graph using Kahn's topological sort algorithm.
 * Detects: empty graph, duplicate IDs, self-dependencies, unknown prerequisites, cycles, and unsafe condition expressions.
 */
export function validateDagNodes(nodes: DagNodeLike[]): DagValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return {
      valid: false,
      errors: ['DAG 计划不能为空'],
      topologicalOrder: [],
      levelByNodeId: {},
      entryNodeIds: [],
    };
  }

  const idSet = new Set<string>();
  for (const n of nodes) {
    const id = String(n.nodeId || '').trim();
    if (!id) {
      errors.push(`节点「${n.title || '未命名'}」缺少唯一节点 ID`);
      continue;
    }
    if (idSet.has(id)) {
      errors.push(`DAG 存在重复节点 ID「${id}」`);
    }
    idSet.add(id);

    if (n.conditionExpr) {
      const condSafety = validateConditionExpressionSafety(n.conditionExpr);
      if (!condSafety.valid) {
        errors.push(`节点「${id}」条件表达式不合法：${condSafety.error}`);
      }
    }
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const levelByNodeId: Record<string, number> = {};

  for (const id of idSet) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
    levelByNodeId[id] = 0;
  }

  for (const n of nodes) {
    const id = String(n.nodeId || '').trim();
    if (!idSet.has(id)) continue;
    const seenDeps = new Set<string>();
    for (const rawDep of n.prerequisites || []) {
      const dep = String(rawDep || '').trim();
      if (!dep) continue;
      if (dep === id) {
        errors.push(`节点「${id}」不能依赖自身（自环）`);
        continue;
      }
      if (!idSet.has(dep)) {
        errors.push(`节点「${id}」引用了不存在的前置依赖「${dep}」`);
        continue;
      }
      if (seenDeps.has(dep)) continue;
      seenDeps.add(dep);
      adjacency.get(dep)!.push(id);
      inDegree.set(id, (inDegree.get(id) || 0) + 1);
    }
  }

  // Kahn's topological sort + longest-path level assignment
  const queue: string[] = [];
  const entryNodeIds: string[] = [];
  for (const id of idSet) {
    if ((inDegree.get(id) || 0) === 0) {
      queue.push(id);
      entryNodeIds.push(id);
    }
  }

  const topologicalOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    topologicalOrder.push(curr);
    const currLevel = levelByNodeId[curr] || 0;
    for (const next of adjacency.get(curr) || []) {
      levelByNodeId[next] = Math.max(levelByNodeId[next] || 0, currLevel + 1);
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  if (topologicalOrder.length < idSet.size) {
    const cyclicIds = Array.from(idSet).filter((id) => !topologicalOrder.includes(id));
    errors.push(`DAG 存在循环依赖环路，涉及节点：${cyclicIds.join('、')}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    topologicalOrder,
    levelByNodeId,
    entryNodeIds,
  };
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

/**
 * Resolves a prerequisite reference (either planNodeId or step.id) to its ExecutionStep.
 */
export function resolvePrerequisiteSteps(step: ExecutionStep, allSteps: ExecutionStep[]): ExecutionStep[] {
  const deps = step.dependsOnStepIds || [];
  const resolved: ExecutionStep[] = [];
  for (const depRef of deps) {
    const target = allSteps.find((s) => s.planNodeId === depRef || s.id === depRef);
    if (target) resolved.push(target);
  }
  return resolved;
}

/**
 * Checks whether ALL explicit prerequisites of `step` have reached a non-blocking terminal state
 * ('已完成' or '已跳过') and NONE are failed or blocked.
 */
export function areStepPrerequisitesSatisfied(step: ExecutionStep, allSteps: ExecutionStep[]): boolean {
  const deps = step.dependsOnStepIds || [];
  if (deps.length === 0) return true;

  for (const depRef of deps) {
    const target = allSteps.find((s) => s.planNodeId === depRef || s.id === depRef);
    if (!target) {
      // Unknown prerequisite cannot be satisfied
      return false;
    }
    if (target.status !== '已完成' && target.status !== '已跳过') {
      return false;
    }
  }
  return true;
}

/**
 * Propagates failure blocking transitively across the DAG:
 * Any pending step that depends (directly or transitively) on a '失败' or '已阻断' step
 * transitions to '已阻断' with `blockedByStepIds` recorded.
 * Completed ('已完成'), skipped ('已跳过'), and independent branches are NEVER altered.
 */
export function propagateFailureBlocking(
  steps: ExecutionStep[],
  ts: string
): { steps: ExecutionStep[]; newlyBlockedStepIds: string[] } {
  const cloned = steps.map((s) => ({ ...s }));
  const newlyBlockedStepIds: string[] = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '待执行') continue;

      const prereqs = resolvePrerequisiteSteps(step, cloned);
      const blockingParents = prereqs.filter((p) => p.status === '失败' || p.status === '已阻断');
      if (blockingParents.length === 0) continue;

      const rootBlockers = new Set<string>();
      for (const bp of blockingParents) {
        if (bp.status === '失败') {
          rootBlockers.add(bp.planNodeId || bp.id);
        } else if (bp.blockedByStepIds && bp.blockedByStepIds.length > 0) {
          for (const rb of bp.blockedByStepIds) rootBlockers.add(rb);
        } else {
          rootBlockers.add(bp.planNodeId || bp.id);
        }
      }

      const blockerList = Array.from(rootBlockers);
      const reason = `前置依赖节点 [${blockerList.join('、')}] 执行失败，当前节点已被依赖阻断`;
      cloned[i] = {
        ...step,
        status: '已阻断',
        timestamp: ts,
        blockedByStepIds: blockerList,
        errorCode: 'DEPENDENCY_BLOCKED',
        errorMessage: reason,
        outputSnippet: reason,
        logDetail: `${step.logDetail}｜[依赖阻断 @ ${ts}] ${reason}`,
      };
      newlyBlockedStepIds.push(step.id);
      changed = true;
    }
  }

  return { steps: cloned, newlyBlockedStepIds };
}

/**
 * When a failed step is retried or resumed, unblocks downstream '已阻断' steps whose upstream
 * dependencies no longer contain any '失败' or '已阻断' nodes.
 * Completed steps remain strictly immutable.
 */
export function unblockRecoveredSteps(steps: ExecutionStep[]): ExecutionStep[] {
  const cloned = steps.map((s) => ({ ...s }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '已阻断') continue;
      const prereqs = resolvePrerequisiteSteps(step, cloned);
      const stillBlocked = prereqs.some((p) => p.status === '失败' || p.status === '已阻断');
      if (!stillBlocked) {
        cloned[i] = {
          ...step,
          status: '待执行',
          blockedByStepIds: undefined,
          errorCode: undefined,
          errorMessage: undefined,
          outputSnippet: undefined,
        };
        changed = true;
      }
    }
  }
  return cloned;
}

/**
 * Cascading branch skip for conditional DAG subgraphs:
 * If a pending step has explicit prerequisites and ALL of them ended in '已跳过'
 * (meaning that conditional branch was not taken), the downstream step is also skipped.
 * Join/merge steps that have at least one '已完成' prerequisite remain eligible to execute.
 */
export function propagateConditionalSkips(
  steps: ExecutionStep[],
  ts: string
): { steps: ExecutionStep[]; cascadedSkippedIds: string[] } {
  const cloned = steps.map((s) => ({ ...s }));
  const cascadedSkippedIds: string[] = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < cloned.length; i++) {
      const step = cloned[i];
      if (step.status !== '待执行') continue;
      const prereqs = resolvePrerequisiteSteps(step, cloned);
      if (prereqs.length === 0) continue;

      const allSkipped = prereqs.every((p) => p.status === '已跳过');
      if (allSkipped) {
        const skippedRefs = prereqs.map((p) => p.planNodeId || p.id).join('、');
        const reason = `所有前置条件分支节点 [${skippedRefs}] 均未命中并跳过，当前下游节点自动级联跳过`;
        cloned[i] = {
          ...step,
          status: '已跳过',
          timestamp: ts,
          completedAt: ts,
          durationMs: 0,
          outputSnippet: reason,
          logDetail: `${step.logDetail}｜[分支级联跳过 @ ${ts}] ${reason}`,
        };
        cascadedSkippedIds.push(step.id);
        changed = true;
      }
    }
  }

  return { steps: cloned, cascadedSkippedIds };
}

/**
 * True dependency-driven DAG ready-batch selector (NEVER relies on raw array index order!).
 *
 * Rules:
 * 1. Only steps in '待执行' or '执行中' whose explicit prerequisites are ALL satisfied are eligible.
 *    Completed ('已完成'), skipped ('已跳过'), failed ('失败'), and blocked ('已阻断') steps are NEVER re-selected.
 * 2. Candidates are ordered by topological depth (`topoLevel`, ascending) so shallower DAG layers resolve first,
 *    regardless of how nodes were ordered in the input array.
 * 3. Parallel batching: if ready candidates include `parallel` nodes at the current frontier, ALL ready `parallel`
 *    nodes are dispatched concurrently in the same batch.
 * 4. Serial isolation: `serial` nodes run strictly one at a time.
 * 5. Conditional nodes run when their prerequisites are satisfied and evaluate their safe AST expression.
 */
export function selectNextDagReadyBatch(steps: ExecutionStep[]): ExecutionStep[] {
  const dag = validateExecutionStepsDag(steps);
  const levelMap = dag.levelByNodeId;

  const eligible = steps
    .filter((s) => (s.status === '待执行' || s.status === '执行中') && areStepPrerequisitesSatisfied(s, steps))
    .sort((a, b) => {
      const la = typeof a.topoLevel === 'number' ? a.topoLevel : (levelMap[a.planNodeId || a.id] ?? 0);
      const lb = typeof b.topoLevel === 'number' ? b.topoLevel : (levelMap[b.planNodeId || b.id] ?? 0);
      if (la !== lb) return la - lb;
      return a.stepOrder - b.stepOrder;
    });

  if (eligible.length === 0) return [];

  // If there are ready parallel nodes, execute ALL ready parallel nodes concurrently!
  const readyParallel = eligible.filter((s) => s.executionMode === 'parallel');
  const minLevel = typeof eligible[0].topoLevel === 'number'
    ? eligible[0].topoLevel
    : (levelMap[eligible[0].planNodeId || eligible[0].id] ?? 0);

  if (readyParallel.length > 0) {
    const parallelAtFrontier = readyParallel.filter((s) => {
      const lv = typeof s.topoLevel === 'number' ? s.topoLevel : (levelMap[s.planNodeId || s.id] ?? 0);
      return lv === minLevel;
    });
    if (parallelAtFrontier.length > 0) {
      return parallelAtFrontier;
    }
    // If all ready parallel nodes are ready (all prerequisites satisfied) and no serial/conditional precedes them
    if (eligible[0].executionMode === 'parallel') {
      return readyParallel;
    }
  }

  // Serial or conditional: run one node at a time cleanly
  return [eligible[0]];
}

/**
 * Single source of truth for execution progress consistency with actual node statuses.
 */
export function computeDagProgress(steps: ExecutionStep[]): DagProgressSummary {
  const total = steps.length;
  let completed = 0;
  let skipped = 0;
  let failed = 0;
  let blocked = 0;
  let pending = 0;
  let running = 0;
  let paused = 0;
  let waitingApproval = 0;
  let waitingExecutor = 0;

  for (const s of steps) {
    switch (s.status) {
      case '已完成':
        completed += 1;
        break;
      case '已跳过':
        skipped += 1;
        break;
      case '失败':
        failed += 1;
        break;
      case '已阻断':
        blocked += 1;
        break;
      case '待执行':
        pending += 1;
        break;
      case '执行中':
        running += 1;
        break;
      case '已暂停':
        paused += 1;
        break;
      case '待审批':
        waitingApproval += 1;
        break;
      case '等待执行器':
        waitingExecutor += 1;
        break;
    }
  }

  const terminalSuccess = completed + skipped;
  const progressPercent = total === 0 ? 0 : Math.round((terminalSuccess / total) * 100);
  const allTerminalSuccess = total > 0 && terminalSuccess === total;

  return {
    total,
    completed,
    skipped,
    failed,
    blocked,
    pending,
    running,
    paused,
    waitingApproval,
    waitingExecutor,
    progressPercent,
    allTerminalSuccess,
  };
}
