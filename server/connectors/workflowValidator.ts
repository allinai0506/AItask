import {
  Source,
  WORKFLOW_NODE_TYPES,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEdgeBranch,
  WorkflowNode,
  WorkflowNodeType,
} from '../../src/types/domain';

const VALID_NODE_TYPES = new Set<string>(WORKFLOW_NODE_TYPES);
const VALID_BRANCHES = new Set<WorkflowEdgeBranch>([
  'default',
  'true',
  'false',
  'on_error',
  'approved',
  'rejected',
]);
const VALID_OPERATORS = new Set([
  'eq',
  'neq',
  'in',
  'not_in',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'exists',
]);
const VALID_APPROVER_ROLES = new Set(['EXECUTIVE', 'DEPT_LEAD', 'INTEGRATION_ADMIN']);
const VALID_ACTION_TYPES = new Set(['create_signal', 'send_message', 'tag_context']);
const VALID_COMPENSATION_ACTIONS = new Set(['rollback_signal', 'create_risk_alert', 'rollback_all']);

export interface WorkflowValidationResult {
  valid: boolean;
  errors: string[];
  normalizedEdges: WorkflowEdge[];
}

export function buildSequentialFallbackEdges(nodes: WorkflowNode[]): WorkflowEdge[] {
  const edges: WorkflowEdge[] = [];
  const mainNodes = nodes.filter((n) => n.type !== 'exception');
  const exceptionNode = nodes.find((n) => n.type === 'exception');

  for (let i = 0; i < mainNodes.length - 1; i++) {
    edges.push({
      id: `e-auto-${i + 1}`,
      source: mainNodes[i].id,
      target: mainNodes[i + 1].id,
      branch: 'default',
    });
  }
  if (exceptionNode) {
    const lastActionOrTarget = [...mainNodes]
      .reverse()
      .find((n) => n.type === 'target' || n.type === 'action');
    if (lastActionOrTarget) {
      edges.push({
        id: `e-auto-err`,
        source: lastActionOrTarget.id,
        target: exceptionNode.id,
        branch: 'on_error',
        label: '失败触发补偿',
      });
    }
  }
  return edges;
}

export function validateWorkflowDefinition(
  wf: Pick<WorkflowDefinition, 'name' | 'sourceConnectorId' | 'targetConnectorId' | 'nodes' | 'edges'>,
  sources: Source[]
): WorkflowValidationResult {
  const errors: string[] = [];

  if (!wf.name || !wf.name.trim()) {
    errors.push('工作流名称不能为空');
  }
  if (!Array.isArray(wf.nodes) || wf.nodes.length === 0) {
    return { valid: false, errors: [...errors, '工作流至少需要包含 1 个编排节点'], normalizedEdges: [] };
  }

  const nodeIds = new Set<string>();
  const sourceIds = new Set(sources.map((s) => s.id));
  const sourceCodes = new Set(sources.map((s) => s.code || s.id));
  const hasConnector = (idOrCode: string) => sourceIds.has(idOrCode) || sourceCodes.has(idOrCode);

  for (const node of wf.nodes) {
    if (!node.id || !node.id.trim()) {
      errors.push('存在缺少唯一 id 的节点');
      continue;
    }
    if (nodeIds.has(node.id)) {
      errors.push(`节点 ID 重复：${node.id}`);
    }
    nodeIds.add(node.id);

    if (!VALID_NODE_TYPES.has(node.type)) {
      errors.push(
        `节点 ${node.id} 使用了非法类型 "${String(node.type)}"，允许类型：${WORKFLOW_NODE_TYPES.join(', ')}`
      );
    }
    if (!node.label || !node.label.trim()) {
      errors.push(`节点 ${node.id} 名称 (label) 不能为空`);
    }

    const cfg = node.config || {};
    if (node.type === 'condition') {
      const field = String(cfg.field || '').trim();
      const operator = String(cfg.operator || 'eq').trim();
      if (!field) {
        errors.push(`条件节点 ${node.id} (${node.label}) 必须配置判断字段 config.field`);
      }
      if (!VALID_OPERATORS.has(operator)) {
        errors.push(`条件节点 ${node.id} 的运算符 "${operator}" 非法`);
      }
      if (operator !== 'exists' && cfg.value === undefined) {
        errors.push(`条件节点 ${node.id} (${node.label}) 必须配置比较值 config.value`);
      }
    } else if (node.type === 'approval') {
      const role = String(cfg.approverRole || 'DEPT_LEAD');
      if (!VALID_APPROVER_ROLES.has(role) && !cfg.approverId) {
        errors.push(`审批节点 ${node.id} (${node.label}) 的审批角色 "${role}" 非法`);
      }
    } else if (node.type === 'target') {
      const connId = String(cfg.connectorId || wf.targetConnectorId || '');
      if (!connId || !hasConnector(connId)) {
        errors.push(`目标回写节点 ${node.id} (${node.label}) 未绑定有效的目标连接器 (${connId || '空'})`);
      }
    } else if (node.type === 'action') {
      const actionType = String(cfg.actionType || 'create_signal');
      if (!VALID_ACTION_TYPES.has(actionType)) {
        errors.push(`动作节点 ${node.id} 的 actionType "${actionType}" 非法`);
      }
      if (actionType === 'send_message') {
        const connId = String(cfg.connectorId || wf.targetConnectorId || '');
        if (!connId || !hasConnector(connId)) {
          errors.push(`消息动作节点 ${node.id} 未绑定有效通知连接器`);
        }
      }
    } else if (node.type === 'exception') {
      const maxRetries = cfg.maxRetries === undefined ? 2 : Number(cfg.maxRetries);
      if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 5) {
        errors.push(`异常补偿节点 ${node.id} 的 maxRetries 必须为 0~5 的整数`);
      }
      const compAction = String(cfg.compensationAction || 'rollback_all');
      if (!VALID_COMPENSATION_ACTIONS.has(compAction)) {
        errors.push(`异常补偿节点 ${node.id} 的补偿策略 "${compAction}" 非法`);
      }
    }
  }

  const triggers = wf.nodes.filter((n) => n.type === 'trigger');
  if (triggers.length === 0) {
    errors.push('工作流必须包含至少 1 个触发器节点 (type="trigger") 作为入口');
  }

  // Normalize edges: if edges are explicitly provided, validate every edge strictly
  const normalizedEdges: WorkflowEdge[] =
    Array.isArray(wf.edges) && wf.edges.length > 0
      ? wf.edges.map((e, idx) => ({
          id: e.id || `e-${idx + 1}`,
          source: e.source,
          target: e.target,
          branch: e.branch || 'default',
          label: e.label,
        }))
      : buildSequentialFallbackEdges(wf.nodes);

  const edgeIds = new Set<string>();
  const adjacency = new Map<string, string[]>();

  for (const edge of normalizedEdges) {
    if (edgeIds.has(edge.id)) {
      errors.push(`连线 ID 重复：${edge.id}`);
    }
    edgeIds.add(edge.id);

    if (!nodeIds.has(edge.source)) {
      errors.push(`连线 ${edge.id} 的起点节点 "${edge.source}" 不存在`);
    }
    if (!nodeIds.has(edge.target)) {
      errors.push(`连线 ${edge.id} 的终点节点 "${edge.target}" 不存在`);
    }
    if (edge.source === edge.target) {
      errors.push(`连线 ${edge.id} 不允许自环 (${edge.source} -> ${edge.target})`);
    }
    if (!VALID_BRANCHES.has(edge.branch)) {
      errors.push(`连线 ${edge.id} 的分支类型 "${String(edge.branch)}" 非法`);
    }

    if (edge.branch !== 'on_error') {
      const list = adjacency.get(edge.source) || [];
      list.push(edge.target);
      adjacency.set(edge.source, list);
    }
  }

  // Detect cycles in normal control-flow graph (DFS 3-color)
  const color = new Map<string, 0 | 1 | 2>();
  const hasCycle = (nodeId: string): boolean => {
    color.set(nodeId, 1);
    for (const next of adjacency.get(nodeId) || []) {
      const c = color.get(next) || 0;
      if (c === 1) return true;
      if (c === 0 && hasCycle(next)) return true;
    }
    color.set(nodeId, 2);
    return false;
  };
  for (const id of nodeIds) {
    if ((color.get(id) || 0) === 0 && hasCycle(id)) {
      errors.push('工作流节点关系存在循环依赖（环路），禁止保存与发布');
      break;
    }
  }

  return { valid: errors.length === 0, errors, normalizedEdges };
}

function getNestedValue(data: Record<string, unknown>, pathExpr: string): unknown {
  const parts = pathExpr.split('.');
  let curr: unknown = data;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string, unknown>)[part];
  }
  return curr;
}

/**
 * Safe deterministic condition evaluator — NEVER uses eval() or new Function().
 */
export function evaluateConditionConfig(
  config: Record<string, unknown>,
  data: Record<string, unknown>
): { matched: boolean; summary: string } {
  const field = String(config.field || '').trim();
  const operator = String(config.operator || 'eq').trim();
  const expected = config.value;
  const actual = getNestedValue(data, field);

  let matched = false;
  switch (operator) {
    case 'exists':
      matched = actual !== undefined && actual !== null && actual !== '';
      break;
    case 'eq':
      matched = String(actual) === String(expected) || actual === expected;
      break;
    case 'neq':
      matched = String(actual) !== String(expected) && actual !== expected;
      break;
    case 'in': {
      const arr = Array.isArray(expected)
        ? expected
        : String(expected ?? '')
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean);
      matched = arr.some((item) => item === actual || String(item) === String(actual));
      break;
    }
    case 'not_in': {
      const arr = Array.isArray(expected)
        ? expected
        : String(expected ?? '')
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean);
      matched = !arr.some((item) => item === actual || String(item) === String(actual));
      break;
    }
    case 'gt':
      matched = Number(actual) > Number(expected);
      break;
    case 'gte':
      matched = Number(actual) >= Number(expected);
      break;
    case 'lt':
      matched = Number(actual) < Number(expected);
      break;
    case 'lte':
      matched = Number(actual) <= Number(expected);
      break;
    case 'contains':
      matched = String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
      break;
    default:
      matched = false;
  }

  return {
    matched,
    summary: `条件 ${field} ${operator} ${JSON.stringify(expected)}（实际值=${JSON.stringify(actual)}）=> ${
      matched ? 'TRUE 分支' : 'FALSE 分支'
    }`,
  };
}

export function isCanonicalWorkflowNodeType(t: string): t is WorkflowNodeType {
  return VALID_NODE_TYPES.has(t);
}
