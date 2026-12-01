import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  FlaskConical,
  GitBranch,
  Layers,
  Link2,
  PauseCircle,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Server,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ConnectorDomainSyncPolicies,
  ConnectorProtocol,
  ConsistencyCheckReport,
  DomainSyncDirection,
  FieldMapping,
  TransactionRecord,
  WORKFLOW_NODE_TYPES,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEdgeBranch,
  WorkflowNode,
  WorkflowNodeType,
} from '../../types/domain';
import { BridgeAndStoragePanel } from './BridgeAndStoragePanel';
import { ConnectorOption, WorkflowCanvas, WorkflowRunTraceOverlay } from './WorkflowCanvas';

interface ConnectorDiagnostic {
  id: string;
  code: string;
  authScheme: string;
  isIntranetSystem: boolean;
  credentialCheck: {
    ready: boolean;
    productionVerified: boolean;
    missingEnvVars: string[];
    hasWebhookSecret: boolean;
    detail: string;
  };
  urlPolicy: {
    allowed: boolean;
    targetType: string;
    matchedRule?: string;
    reason: string;
  };
}

type IntegrationTab = 'connectors' | 'workflows' | 'mapping' | 'transactions' | 'bridge_storage';

const NODE_TYPE_LABELS: Record<WorkflowNodeType, string> = {
  trigger: '触发器',
  source: '源系统拉取',
  mapping: '字段映射转换',
  condition: '条件分支',
  approval: '人工审批',
  action: '执行动作',
  exception: '异常重试与补偿',
  target: '目标系统回写',
};

const BRANCH_LABELS: Record<WorkflowEdgeBranch, string> = {
  default: '默认流转 (default)',
  true: '条件成立 (true)',
  false: '条件不成立 (false)',
  approved: '审批通过 (approved)',
  rejected: '审批驳回 (rejected)',
  on_error: '异常补偿 (on_error)',
};

const PROTOCOLS: ConnectorProtocol[] = [
  'REST API',
  'Web Service (SOAP)',
  'JDBC',
  '非侵入式 UI 适配',
  'Webhook',
  '文件上传',
];

export function IntegrationsView() {
  const {
    sources,
    workflows,
    workflowRuns,
    transactions,
    permissions,
    busyAction,
    triggerConnectorSync,
    createConnector,
    updateConnectorConfig,
    deleteConnector,
    testConnectorMapping,
    ingestConnectorWebhook,
    saveWorkflow,
    publishWorkflow,
    pauseWorkflow,
    resumeWorkflow,
    runWorkflow,
    decideWorkflowApproval,
    showToast,
  } = useAppStore();

  interface SandboxWorkflowRun {
    id: string;
    workflowId: string;
    workflowName: string;
    status: '沙箱演练通过' | '沙箱等待审批' | '沙箱已驳回';
    durationMs: number;
    nodeLogs: Array<{ nodeId: string; nodeLabel: string; status: string; detail: string }>;
    pendingNodeId?: string;
    payload: Record<string, unknown>;
  }

  const [tab, setTab] = useState<IntegrationTab>('connectors');
  const [selectedSourceId, setSelectedSourceId] = useState(sources[0]?.id || 'src-dingtalk');
  const selectedSource = sources.find((s) => s.id === selectedSourceId) || sources[0];
  const [diagnostics, setDiagnostics] = useState<Record<string, ConnectorDiagnostic>>({});
  const [catalogConnectors, setCatalogConnectors] = useState<ConnectorOption[]>([]);
  const [liveTransactions, setLiveTransactions] = useState<TransactionRecord[]>(transactions);
  const [consistencyReport, setConsistencyReport] = useState<ConsistencyCheckReport | null>(null);
  const [consistencyBusy, setConsistencyBusy] = useState(false);
  const [reconcilingTxId, setReconcilingTxId] = useState<string | null>(null);
  const [txNotice, setTxNotice] = useState<string | null>(null);
  const [sandboxRuns, setSandboxRuns] = useState<SandboxWorkflowRun[]>([]);
  const [selectedTraceRunId, setSelectedTraceRunId] = useState<string | null>(null);

  // Custom connector creation state
  const [createConnectorOpen, setCreateConnectorOpen] = useState(false);
  const [newConnName, setNewConnName] = useState('');
  const [newConnVendor, setNewConnVendor] = useState('');
  const [newConnProtocol, setNewConnProtocol] = useState<ConnectorProtocol>('REST API');
  const [newConnEndpoint, setNewConnEndpoint] = useState('https://api.enterprise.example.com/v1/tasks');
  const [newConnWriteback, setNewConnWriteback] = useState(true);
  const [newConnInterval, setNewConnInterval] = useState(15);

  // Visual mapping line view state
  const [mappingViewMode, setMappingViewMode] = useState<'table' | 'visual'>('table');
  const [selectedExtFieldForLink, setSelectedExtFieldForLink] = useState<string | null>(null);

  const canManageWorkflow = permissions.includes('workflow:manage');
  const canManageConnector = permissions.includes('connector:manage');

  const handleCreateCustomConnector = async () => {
    if (!newConnName.trim() || !newConnVendor.trim() || !newConnEndpoint.trim()) {
      showToast('请完整填写自定义连接器名称、所属厂商/系统及端点地址', 'warning');
      return;
    }
    const created = await createConnector({
      name: newConnName.trim(),
      vendor: newConnVendor.trim(),
      protocol: newConnProtocol,
      endpoint: newConnEndpoint.trim(),
      supportsWriteback: newConnWriteback,
      syncIntervalMinutes: newConnInterval,
    });
    if (created) {
      setSelectedSourceId(created.id);
      setCreateConnectorOpen(false);
      setNewConnName('');
      setNewConnVendor('');
    }
  };

  const handleUpdateDomainSync = async (
    domainKey: keyof ConnectorDomainSyncPolicies,
    patch: Partial<ConnectorDomainSyncPolicies[keyof ConnectorDomainSyncPolicies]>
  ) => {
    if (!selectedSource || !canManageConnector) return;
    const base: ConnectorDomainSyncPolicies = selectedSource.domainSyncPolicies || {
      organization: { enabled: false, direction: 'inbound', intervalMinutes: 60 },
      messaging: { enabled: true, direction: 'bidirectional', intervalMinutes: selectedSource.syncIntervalMinutes || 15 },
      approvals: { enabled: false, direction: 'bidirectional', intervalMinutes: selectedSource.syncIntervalMinutes || 15 },
    };
    const nextPolicies: ConnectorDomainSyncPolicies = {
      ...base,
      [domainKey]: {
        ...base[domainKey],
        ...patch,
      },
    };
    await updateConnectorConfig(selectedSource.id, { domainSyncPolicies: nextPolicies });
  };

  // Always load least-privilege enterprise system directory when full connector list is restricted by RBAC
  useEffect(() => {
    if (sources.length > 0) return;
    let active = true;
    apiRequest<{ connectors: ConnectorOption[] }>('/connectors/catalog')
      .then((res) => {
        if (!active) return;
        setCatalogConnectors(res.connectors || []);
      })
      .catch(() => {
        // Non-blocking catalog load
      });
    return () => {
      active = false;
    };
  }, [sources.length]);

  const connectorOptions: ConnectorOption[] = useMemo(() => {
    if (sources.length > 0) {
      return sources.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        vendor: s.vendor,
        protocol: s.protocol || 'REST API',
      }));
    }
    return catalogConnectors;
  }, [sources, catalogConnectors]);

  useEffect(() => {
    setLiveTransactions(transactions);
  }, [transactions]);

  useEffect(() => {
    if (tab !== 'transactions') return;
    let active = true;
    apiRequest<{ transactions: TransactionRecord[]; consistency: ConsistencyCheckReport }>('/transactions')
      .then((res) => {
        if (!active) return;
        setLiveTransactions(res.transactions || []);
        setConsistencyReport(res.consistency || null);
      })
      .catch(() => {
        // Non-blocking refresh
      });
    return () => {
      active = false;
    };
  }, [tab]);

  const handleRunConsistencyCheck = async (autoRecoverStaleLocks = false) => {
    setConsistencyBusy(true);
    setTxNotice(null);
    try {
      const res = await apiRequest<{ transactions: TransactionRecord[]; consistency: ConsistencyCheckReport }>(
        '/transactions/consistency-check',
        {
          method: 'POST',
          body: JSON.stringify({ autoRecoverStaleLocks }),
        }
      );
      setLiveTransactions(res.transactions || []);
      setConsistencyReport(res.consistency);
      setTxNotice(
        res.consistency.healthy
          ? `巡检完成：跨系统事务状态一致（共检查 ${res.consistency.totalTransactions} 条事务${
              res.consistency.recoveredStaleLocks > 0 ? `，已回收 ${res.consistency.recoveredStaleLocks} 个超时租约` : ''
            }）。`
          : `巡检发现 ${res.consistency.issues.length} 项待关注异常，请按下方建议核查处置。`
      );
    } catch (err) {
      setTxNotice(err instanceof Error ? err.message : '一致性巡检失败');
    } finally {
      setConsistencyBusy(false);
    }
  };

  const handleReconcileCompensation = async (txId: string) => {
    setReconcilingTxId(txId);
    setTxNotice(null);
    try {
      const res = await apiRequest<{
        transaction: TransactionRecord;
        transactions: TransactionRecord[];
        consistency: ConsistencyCheckReport;
      }>(`/transactions/${txId}/reconcile-compensation`, {
        method: 'POST',
        body: JSON.stringify({ note: '控制台管理员人工核验并执行补偿对账' }),
      });
      setLiveTransactions(res.transactions || []);
      setConsistencyReport(res.consistency);
      setTxNotice(`事务 ${res.transaction.id} 已完成真实补偿对账并落盘核验凭证。`);
    } catch (err) {
      setTxNotice(err instanceof Error ? err.message : '补偿对账失败');
    } finally {
      setReconcilingTxId(null);
    }
  };

  useEffect(() => {
    let active = true;
    apiRequest<{ connectors: ConnectorDiagnostic[] }>('/connectors/diagnostics')
      .then((res) => {
        if (!active) return;
        const map: Record<string, ConnectorDiagnostic> = {};
        for (const item of res.connectors || []) map[item.id] = item;
        setDiagnostics(map);
      })
      .catch(() => {
        // Non-blocking diagnostics load
      });
    return () => {
      active = false;
    };
  }, [sources]);

  const selectedDiag = selectedSource ? diagnostics[selectedSource.id] : undefined;

  // Mapping Test Bench State
  const [samplePayload, setSamplePayload] = useState(
    JSON.stringify(
      {
        billNo: 'YB-2026-8891',
        billTitle: '华东大客户 11 月对账差异单',
        exceptionDesc: '含税尾差 ¥128.40，需核对冲红凭证',
        severityLevel: '1',
      },
      null,
      2
    )
  );
  const [mappingResult, setMappingResult] = useState<{
    success: boolean;
    mapped: Record<string, unknown>;
    errors: string[];
    warnings: string[];
    appliedRuleCount: number;
  } | null>(null);
  const [mappingDrafts, setMappingDrafts] = useState<FieldMapping[]>([]);
  const [enumMapTexts, setEnumMapTexts] = useState<Record<number, string>>({});
  const [mappingDirty, setMappingDirty] = useState(false);
  const [mappingSaving, setMappingSaving] = useState(false);

  const syncMappingDraftsFromSource = (source?: typeof selectedSource) => {
    const list = source?.fieldMappings ? structuredClone(source.fieldMappings) : [];
    setMappingDrafts(list);
    const nextTexts: Record<number, string> = {};
    list.forEach((m, i) => {
      nextTexts[i] = m.enumMap ? JSON.stringify(m.enumMap) : '';
    });
    setEnumMapTexts(nextTexts);
    setMappingDirty(false);
  };

  useEffect(() => {
    syncMappingDraftsFromSource(selectedSource);
    setMappingResult(null);
  }, [selectedSource?.id, selectedSource?.fieldMappings]);

  const handleUpdateMappingRow = (idx: number, patch: Partial<FieldMapping>) => {
    setMappingDrafts((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
    setMappingDirty(true);
  };

  const handleAddMappingRow = () => {
    const nextIdx = mappingDrafts.length;
    setMappingDrafts((prev) => [
      ...prev,
      {
        externalField: '',
        externalType: 'string',
        internalField: 'title',
        targetType: 'string',
        required: false,
        defaultValue: '',
        transformRule: '直接映射',
        onError: 'skip',
      },
    ]);
    setEnumMapTexts((prev) => ({ ...prev, [nextIdx]: '' }));
    setMappingDirty(true);
  };

  const handleRemoveMappingRow = (idx: number) => {
    const nextList = mappingDrafts.filter((_, i) => i !== idx);
    setMappingDrafts(nextList);
    const nextTexts: Record<number, string> = {};
    nextList.forEach((m, i) => {
      nextTexts[i] = m.enumMap ? JSON.stringify(m.enumMap) : '';
    });
    setEnumMapTexts(nextTexts);
    setMappingDirty(true);
  };

  const buildValidatedMappingDrafts = (): FieldMapping[] | null => {
    const result: FieldMapping[] = [];
    for (let i = 0; i < mappingDrafts.length; i += 1) {
      const m = mappingDrafts[i];
      if (!m.externalField.trim() || !m.internalField.trim()) {
        showToast(`第 ${i + 1} 条映射规则缺少「源字段路径」或「目标内部字段」`, 'warning');
        return null;
      }
      const rawEnum = (enumMapTexts[i] ?? '').trim();
      let parsedEnum: Record<string, string> | undefined;
      if (rawEnum) {
        try {
          const obj = JSON.parse(rawEnum);
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            showToast(`第 ${i + 1} 条映射规则的枚举映射必须是 JSON 对象（如 {"1":"P0"}）`, 'warning');
            return null;
          }
          parsedEnum = Object.fromEntries(
            Object.entries(obj as Record<string, unknown>).map(([k, v]) => [String(k), String(v)])
          );
        } catch {
          showToast(`第 ${i + 1} 条映射规则的枚举映射 JSON 语法错误`, 'warning');
          return null;
        }
      }
      const validTargetTypes: Array<NonNullable<FieldMapping['targetType']>> = [
        'string',
        'number',
        'boolean',
        'date',
        'array',
      ];
      const targetType: NonNullable<FieldMapping['targetType']> = validTargetTypes.includes(
        m.targetType as NonNullable<FieldMapping['targetType']>
      )
        ? (m.targetType as NonNullable<FieldMapping['targetType']>)
        : 'string';
      result.push({
        ...m,
        externalField: m.externalField.trim(),
        internalField: m.internalField.trim(),
        externalType: m.externalType || targetType,
        targetType,
        defaultValue: m.defaultValue?.trim() || undefined,
        transformRule: m.transformRule?.trim() || '直接映射',
        enumMap: parsedEnum,
        onError: m.onError || 'skip',
      });
    }
    return result;
  };

  const handleSaveMappingRules = async () => {
    if (!selectedSource) return;
    const validated = buildValidatedMappingDrafts();
    if (!validated) return;
    setMappingSaving(true);
    try {
      await updateConnectorConfig(selectedSource.id, { fieldMappings: validated });
      setMappingDirty(false);
    } finally {
      setMappingSaving(false);
    }
  };

  // Low-Code Workflow Designer State
  const [selectedWfId, setSelectedWfId] = useState(workflows[0]?.id || '');
  const activeWf = workflows.find((w) => w.id === selectedWfId) || workflows[0];
  const [editingWf, setEditingWf] = useState<WorkflowDefinition | null>(null);
  const [designerViewMode, setDesignerViewMode] = useState<'canvas' | 'list'>('canvas');
  const [newNodeType, setNewNodeType] = useState<WorkflowNodeType>('action');
  const [newNodeLabel, setNewNodeLabel] = useState('');
  const [newEdgeSource, setNewEdgeSource] = useState('');
  const [newEdgeTarget, setNewEdgeTarget] = useState('');
  const [newEdgeBranch, setNewEdgeBranch] = useState<WorkflowEdgeBranch>('default');
  const [newEdgeLabel, setNewEdgeLabel] = useState('');
  const [wfTestPayload, setWfTestPayload] = useState(
    JSON.stringify(
      {
        billNo: 'ERP-WF-TEST-01',
        billTitle: '低代码测试：ERP 结算差异自动建单',
        exceptionDesc: '测试低代码编排流程入站映射、条件判断、人工审批与回写补偿',
        severityLevel: '1',
      },
      null,
      2
    )
  );

  const currentWf = editingWf || activeWf;

  const activeRunTrace: WorkflowRunTraceOverlay | null = useMemo(() => {
    if (!selectedTraceRunId || !currentWf) return null;
    const sbx = sandboxRuns.find((r) => r.id === selectedTraceRunId);
    if (sbx && (sbx.workflowId === currentWf.id || (!currentWf.id && sbx.workflowId === 'draft'))) {
      return {
        runId: sbx.id,
        status: sbx.status,
        isSandbox: true,
        nodeLogs: sbx.nodeLogs,
      };
    }
    const realRun = workflowRuns.find((r) => r.id === selectedTraceRunId);
    if (realRun && realRun.workflowId === currentWf.id) {
      return {
        runId: realRun.id,
        status: realRun.status,
        isSandbox: false,
        nodeLogs: realRun.nodeLogs,
      };
    }
    return null;
  }, [selectedTraceRunId, currentWf, sandboxRuns, workflowRuns]);

  const ensureEditCopy = (): WorkflowDefinition | null => {
    if (!currentWf) return null;
    if (!editingWf) {
      const copy = structuredClone(currentWf);
      copy.edges = copy.edges || [];
      setEditingWf(copy);
      return copy;
    }
    return editingWf;
  };

  const defaultConfigForType = (type: WorkflowNodeType, wf: WorkflowDefinition): Record<string, unknown> => {
    switch (type) {
      case 'condition':
        return { field: 'priority', operator: 'in', value: ['P0', 'P1'] };
      case 'approval':
        return { approverRole: 'DEPT_LEAD' };
      case 'action':
        return { actionType: 'create_signal' };
      case 'exception':
        return { maxRetries: 2, compensationAction: 'rollback_all' };
      case 'target':
        return { connectorId: wf.targetConnectorId || 'src-dingtalk', writebackStatus: '已同步' };
      case 'mapping':
        return { useConnectorMapping: true };
      case 'source':
        return { connectorId: wf.sourceConnectorId || 'src-yonyou' };
      default:
        return {};
    }
  };

  const handleAddNode = () => {
    const wf = ensureEditCopy();
    if (!wf) return;
    const node: WorkflowNode = {
      id: `n-${Date.now().toString().slice(-5)}`,
      type: newNodeType,
      label: newNodeLabel.trim() || `${NODE_TYPE_LABELS[newNodeType]}节点`,
      config: defaultConfigForType(newNodeType, wf),
    };
    const nextNodes = [...wf.nodes, node];
    const nextEdges = [...(wf.edges || [])];
    const prevMain = wf.nodes.findLast((n) => n.type !== 'exception');
    if (prevMain) {
      nextEdges.push({
        id: `e-${Date.now().toString().slice(-5)}`,
        source: prevMain.id,
        target: node.id,
        branch: newNodeType === 'exception' ? 'on_error' : 'default',
      });
    }
    setEditingWf({ ...wf, nodes: nextNodes, edges: nextEdges });
    setNewNodeLabel('');
  };

  const handleUpdateNodeConfig = (nodeId: string, patch: Record<string, unknown>) => {
    const wf = ensureEditCopy();
    if (!wf) return;
    setEditingWf({
      ...wf,
      nodes: wf.nodes.map((n) => (n.id === nodeId ? { ...n, config: { ...n.config, ...patch } } : n)),
    });
  };

  const handleMoveNode = (idx: number, dir: -1 | 1) => {
    const wf = ensureEditCopy();
    if (!wf) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= wf.nodes.length) return;
    const nodes = [...wf.nodes];
    [nodes[idx], nodes[nextIdx]] = [nodes[nextIdx], nodes[idx]];
    setEditingWf({ ...wf, nodes });
  };

  const handleRemoveNode = (idx: number) => {
    const wf = ensureEditCopy();
    if (!wf) return;
    const removed = wf.nodes[idx];
    setEditingWf({
      ...wf,
      nodes: wf.nodes.filter((_, i) => i !== idx),
      edges: (wf.edges || []).filter((e) => e.source !== removed.id && e.target !== removed.id),
    });
  };

  const handleAddEdge = () => {
    const wf = ensureEditCopy();
    if (!wf || !newEdgeSource || !newEdgeTarget || newEdgeSource === newEdgeTarget) return;
    const edge: WorkflowEdge = {
      id: `e-${Date.now().toString().slice(-5)}`,
      source: newEdgeSource,
      target: newEdgeTarget,
      branch: newEdgeBranch,
      label: newEdgeLabel.trim() || undefined,
    };
    setEditingWf({ ...wf, edges: [...(wf.edges || []), edge] });
    setNewEdgeLabel('');
  };

  const handleRemoveEdge = (edgeId: string) => {
    const wf = ensureEditCopy();
    if (!wf) return;
    setEditingWf({ ...wf, edges: (wf.edges || []).filter((e) => e.id !== edgeId) });
  };

  const handleSaveWf = async () => {
    if (!currentWf) return;
    const saved = await saveWorkflow(currentWf);
    if (saved) {
      setSelectedWfId(saved.id);
      setEditingWf(null);
    }
  };

  const handleRunMappingTest = async () => {
    if (!selectedSource) return;
    const validatedRules = buildValidatedMappingDrafts();
    if (!validatedRules) return;
    try {
      const parsed = JSON.parse(samplePayload) as Record<string, unknown>;
      const res = await testConnectorMapping(selectedSource.id, parsed, validatedRules);
      if (res) setMappingResult(res);
    } catch {
      setMappingResult({
        success: false,
        mapped: {},
        errors: ['输入 JSON 格式非法，请检查语法'],
        warnings: [],
        appliedRuleCount: 0,
      });
    }
  };

  const handleTriggerWebhookIngest = async () => {
    if (!selectedSource) return;
    try {
      const parsed = JSON.parse(samplePayload) as Record<string, unknown>;
      await ingestConnectorWebhook(selectedSource.code || selectedSource.id, parsed);
    } catch {
      // Invalid JSON handled by toast
    }
  };

  const evaluateSandboxCondition = (node: WorkflowNode, payload: Record<string, unknown>): boolean => {
    const field = String(node.config.field || '').trim();
    const op = String(node.config.operator || 'eq');
    const expected = node.config.value;
    const actual = field ? payload[field] : undefined;
    if (op === 'exists') return actual !== undefined && actual !== null && actual !== '';
    if (op === 'eq') return String(actual ?? '') === String(expected ?? '');
    if (op === 'neq') return String(actual ?? '') !== String(expected ?? '');
    if (op === 'in') {
      const list = Array.isArray(expected) ? expected.map(String) : String(expected ?? '').split(',');
      return list.includes(String(actual ?? ''));
    }
    if (op === 'not_in') {
      const list = Array.isArray(expected) ? expected.map(String) : String(expected ?? '').split(',');
      return !list.includes(String(actual ?? ''));
    }
    if (op === 'contains') return String(actual ?? '').includes(String(expected ?? ''));
    const numA = Number(actual);
    const numB = Number(expected);
    if (op === 'gt') return numA > numB;
    if (op === 'gte') return numA >= numB;
    if (op === 'lt') return numA < numB;
    if (op === 'lte') return numA <= numB;
    return true;
  };

  const executeSandboxTraversal = (
    wf: WorkflowDefinition,
    payload: Record<string, unknown>,
    startNodeId?: string,
    existingLogs: SandboxWorkflowRun['nodeLogs'] = []
  ): Omit<SandboxWorkflowRun, 'id' | 'workflowId' | 'workflowName' | 'payload'> => {
    const logs = [...existingLogs];
    const edges = wf.edges || [];
    const visited = new Set<string>(existingLogs.map((l) => l.nodeId));
    let current: WorkflowNode | undefined = startNodeId
      ? wf.nodes.find((n) => n.id === startNodeId)
      : wf.nodes.find((n) => n.type === 'trigger' || n.type === 'source') || wf.nodes[0];

    let guard = 0;
    while (current && guard < 25) {
      guard += 1;
      if (visited.has(current.id)) break;
      visited.add(current.id);

      if (current.type === 'exception') break;

      if (current.type === 'approval') {
        logs.push({
          nodeId: current.id,
          nodeLabel: current.label,
          status: '等待沙箱审批',
          detail: `等待角色 ${String(current.config.approverRole || 'DEPT_LEAD')} 在沙箱中模拟审批`,
        });
        return {
          status: '沙箱等待审批',
          durationMs: 12 + logs.length * 9,
          nodeLogs: logs,
          pendingNodeId: current.id,
        };
      }

      let nextBranch: WorkflowEdgeBranch = 'default';
      if (current.type === 'condition') {
        const matched = evaluateSandboxCondition(current, payload);
        nextBranch = matched ? 'true' : 'false';
        logs.push({
          nodeId: current.id,
          nodeLabel: current.label,
          status: matched ? '条件成立(true)' : '条件不成立(false)',
          detail: `字段 ${String(current.config.field || '-')} 判定为 ${matched ? 'true' : 'false'}`,
        });
      } else if (current.type === 'target') {
        logs.push({
          nodeId: current.id,
          nodeLabel: current.label,
          status: '沙箱模拟回执成功',
          detail: `【沙箱演练 · 非真实外呼】模拟目标系统返回 200 OK（状态：${String(current.config.writebackStatus || '已同步')}）`,
        });
      } else {
        logs.push({
          nodeId: current.id,
          nodeLabel: current.label,
          status: '沙箱通过',
          detail: `${NODE_TYPE_LABELS[current.type]}节点演练完成`,
        });
      }

      const outgoing = edges.filter((e) => e.source === current!.id && e.branch !== 'on_error');
      const matchedEdge =
        outgoing.find((e) => e.branch === nextBranch) ||
        (current.type !== 'condition' ? outgoing.find((e) => e.branch === 'default') || outgoing[0] : undefined);
      if (matchedEdge) {
        current = wf.nodes.find((n) => n.id === matchedEdge.target);
      } else if (edges.length === 0) {
        const idx = wf.nodes.findIndex((n) => n.id === current!.id);
        current = wf.nodes[idx + 1];
      } else {
        current = undefined;
      }
    }

    return {
      status: '沙箱演练通过',
      durationMs: 18 + logs.length * 11,
      nodeLogs: logs,
    };
  };

  const handleRunSandboxDryRun = () => {
    if (!currentWf) return;
    try {
      const parsed = JSON.parse(wfTestPayload) as Record<string, unknown>;
      const result = executeSandboxTraversal(currentWf, parsed);
      const run: SandboxWorkflowRun = {
        id: `SBX-${Date.now().toString().slice(-6)}`,
        workflowId: currentWf.id || 'draft',
        workflowName: currentWf.name,
        payload: parsed,
        ...result,
      };
      setSandboxRuns((prev) => [run, ...prev.slice(0, 9)]);
      setSelectedTraceRunId(run.id);
      showToast(
        run.status === '沙箱等待审批'
          ? `前端沙箱演练 (${run.id}) 已挂起在人工审批节点，画布已高亮运行轨迹`
          : `前端沙箱演练 (${run.id}) 完整跑通，画布已高亮运行轨迹（模拟外部回执，未真实调用外部系统）`,
        'info'
      );
    } catch {
      showToast('测试报文 JSON 格式非法，请检查语法后再演练', 'warning');
    }
  };

  const handleDecideSandboxApproval = (runId: string, approved: boolean) => {
    const targetRun = sandboxRuns.find((r) => r.id === runId);
    if (!targetRun || !targetRun.pendingNodeId) return;
    const wf =
      workflows.find((w) => w.id === targetRun.workflowId) ||
      (currentWf && (currentWf.id === targetRun.workflowId || targetRun.workflowId === 'draft') ? currentWf : null);
    if (!wf) return;

    const updatedLogs = targetRun.nodeLogs.map((nl) =>
      nl.nodeId === targetRun.pendingNodeId
        ? {
            ...nl,
            status: approved ? '沙箱已批准' : '沙箱已驳回',
            detail: approved ? '人工在沙箱中批准继续流转' : '人工在沙箱中驳回终止',
          }
        : nl
    );

    if (!approved) {
      setSandboxRuns((prev) =>
        prev.map((r) =>
          r.id === runId
            ? { ...r, status: '沙箱已驳回', pendingNodeId: undefined, nodeLogs: updatedLogs }
            : r
        )
      );
      return;
    }

    const outgoing = (wf.edges || []).filter((e) => e.source === targetRun.pendingNodeId && e.branch !== 'on_error');
    const nextEdge = outgoing.find((e) => e.branch === 'approved') || outgoing.find((e) => e.branch === 'default') || outgoing[0];
    if (!nextEdge) {
      setSandboxRuns((prev) =>
        prev.map((r) =>
          r.id === runId
            ? { ...r, status: '沙箱演练通过', pendingNodeId: undefined, nodeLogs: updatedLogs }
            : r
        )
      );
      return;
    }

    const continuation = executeSandboxTraversal(wf, targetRun.payload, nextEdge.target, updatedLogs);
    setSandboxRuns((prev) =>
      prev.map((r) =>
        r.id === runId
          ? {
              ...r,
              ...continuation,
              durationMs: r.durationMs + continuation.durationMs,
            }
          : r
      )
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">企业连接器、数据映射与低代码集成中枢</h1>
          <p className="text-[13px] text-slate-500 mt-1">
            支持钉钉/飞书/企微/SAP/用友/金蝶/泛微OA/腾讯会议多协议接入、可视化低代码编排、字段映射转换与跨系统事务补偿
          </p>
        </div>

        <div className="inline-flex flex-wrap bg-white border border-slate-200 rounded-md p-1 gap-1 self-start">
          {[
            { id: 'connectors', label: '企业连接器与监控', icon: Plug },
            { id: 'workflows', label: '低代码流程编排', icon: GitBranch },
            { id: 'mapping', label: '字段映射测试台', icon: Layers },
            { id: 'transactions', label: '事务一致性与补偿', icon: Activity },
            { id: 'bridge_storage', label: 'JDBC/RPA 桥接与存储', icon: Server },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as IntegrationTab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] rounded-md transition-colors ${
                  active ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {tab === 'bridge_storage' && <BridgeAndStoragePanel />}

      {/* ================= TAB 1: CONNECTORS & OBSERVABILITY ================= */}
      {tab === 'connectors' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-slate-700 tabular-nums">
                企业业务系统连接器 ({sources.length})
              </span>
              {canManageConnector && (
                <button
                  type="button"
                  onClick={() => setCreateConnectorOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{createConnectorOpen ? '收起新建' : '新增自定义连接器'}</span>
                </button>
              )}
            </div>

            {createConnectorOpen && canManageConnector && (
              <div className="p-4 bg-blue-50/40 border-b border-slate-200 space-y-2.5 text-[13px]">
                <div className="font-semibold text-slate-900">注册自定义企业系统连接器（持久化至 SQLite）</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    value={newConnName}
                    onChange={(e) => setNewConnName(e.target.value)}
                    placeholder="连接器名称（如：CRM 商机中心 / MES 产线）"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <input
                    value={newConnVendor}
                    onChange={(e) => setNewConnVendor(e.target.value)}
                    placeholder="厂商/系统（如：Salesforce / 自研 MES）"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  />
                  <select
                    value={newConnProtocol}
                    onChange={(e) => setNewConnProtocol(e.target.value as ConnectorProtocol)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={newConnInterval}
                    onChange={(e) => setNewConnInterval(Number(e.target.value) || 15)}
                    placeholder="默认同步周期（分钟）"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white tabular-nums"
                  />
                </div>
                <input
                  value={newConnEndpoint}
                  onChange={(e) => setNewConnEndpoint(e.target.value)}
                  placeholder="服务端点 URL（如 https://api.corp.com/v1/hook）"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white tabular-nums text-[13px]"
                />
                <div className="flex items-center justify-between gap-2 pt-1">
                  <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-700">
                    <input
                      type="checkbox"
                      checked={newConnWriteback}
                      onChange={(e) => setNewConnWriteback(e.target.checked)}
                    />
                    <span>支持状态反向回写</span>
                  </label>
                  <button
                    type="button"
                    disabled={busyAction === 'connector:create'}
                    onClick={() => void handleCreateCustomConnector()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{busyAction === 'connector:create' ? '创建中...' : '确认创建连接器'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="divide-y divide-slate-100">
              {sources.map((src) => {
                const active = selectedSource?.id === src.id;
                const enabledDomains = src.domainSyncPolicies
                  ? [
                      src.domainSyncPolicies.organization.enabled ? '组织' : null,
                      src.domainSyncPolicies.messaging.enabled ? '待办' : null,
                      src.domainSyncPolicies.approvals.enabled ? '审批' : null,
                    ].filter(Boolean)
                  : [];
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSelectedSourceId(src.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-sm mb-1 gap-2">
                      <span className="font-semibold text-slate-900 truncate">
                        {src.name}
                        {src.isCustom && (
                          <span className="ml-1.5 text-[13px] font-medium text-blue-700">
                            · 自定义
                          </span>
                        )}
                      </span>
                      <span
                        className={`text-[13px] font-semibold shrink-0 ${
                          src.connectionStatus === '已连接'
                            ? 'text-emerald-700'
                            : src.connectionStatus === '同步异常'
                              ? 'text-red-600'
                              : 'text-amber-700'
                        }`}
                      >
                        {src.connectionStatus}
                      </span>
                    </div>
                    <div className="text-[13px] text-slate-500 flex items-center justify-between gap-2">
                      <span className="truncate">{src.protocol || 'REST API'} · {src.vendor}</span>
                      <span className="tabular-nums shrink-0">
                        {enabledDomains.length > 0 ? `同步域：${enabledDomains.join('/')}` : '全暂停'} · {src.syncSuccessRate}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedSource && (
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {selectedSource.name} · {selectedSource.vendor}
                    {selectedSource.isCustom && (
                      <span className="ml-2 text-[13px] font-medium text-blue-700">
                        · 自定义连接器
                      </span>
                    )}
                  </h2>
                  <p className="text-[13px] text-slate-500 mt-0.5">{selectedSource.integrationMode}</p>
                </div>
                <div className="flex items-center gap-2">
                  {selectedSource.isCustom && canManageConnector && (
                    <button
                      type="button"
                      disabled={busyAction === `connector:delete:${selectedSource.id}`}
                      onClick={() => void deleteConnector(selectedSource.id)}
                      className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除自定义连接器</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void triggerConnectorSync(selectedSource.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>校验协议与状态回写</span>
                  </button>
                </div>
              </div>

              {/* Honest External Environment Dependency Banner */}
              {!selectedSource.externalEnvReady && selectedSource.requiredEnvVars && selectedSource.requiredEnvVars.length > 0 && (
                <div className="flex items-start gap-2.5 bg-amber-50 rounded-md p-3.5 text-[13px] text-amber-900">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">外部环境依赖标注（严禁伪造外部真实连接成功）</div>
                    <div className="mt-0.5">
                      当前适配器协议、字段映射与本地入站 Webhook 已完全可测试；如需连接真实生产实例，请在服务端环境变量中配置：
                      <span className="tabular-nums ml-1">{selectedSource.requiredEnvVars.join(', ')}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[13px]">
                <div className="bg-slate-50/90 rounded-md p-3.5">
                  <div className="text-slate-500">同步成功率</div>
                  <div className="text-2xl font-bold tabular-nums text-emerald-700 mt-1">
                    {selectedSource.syncSuccessRate}%
                  </div>
                </div>
                <div className="bg-slate-50/90 rounded-md p-3.5">
                  <div className="text-slate-500">平均耗时</div>
                  <div className="text-2xl font-bold tabular-nums text-slate-900 mt-1">
                    {selectedSource.avgLatencyMs ?? 120} ms
                  </div>
                </div>
                <div className="bg-slate-50/90 rounded-md p-3.5">
                  <div className="text-slate-500">累计入站事件</div>
                  <div className="text-2xl font-bold tabular-nums text-slate-900 mt-1">
                    {selectedSource.syncedEventCount}
                  </div>
                </div>
                <div className="bg-slate-50/90 rounded-md p-3.5">
                  <div className="text-slate-500">异常失败次数</div>
                  <div className="text-2xl font-bold tabular-nums text-red-600 mt-1">
                    {selectedSource.failedEventCount}
                  </div>
                </div>
              </div>

              {selectedDiag && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-[13px] bg-slate-50/90 rounded-md p-3.5">
                  <div>
                    <div className="text-slate-500 font-medium">厂商认证与验签机制</div>
                    <div className="tabular-nums text-slate-800 mt-1 break-all">{selectedDiag.authScheme}</div>
                    <div className="text-[13px] text-slate-500 mt-1.5">
                      网络边界：{selectedDiag.isIntranetSystem ? '企业内网系统（支持 CONNECTOR_INTRANET_ALLOWLIST 白名单）' : '公网 SaaS 平台'} · 生产联调状态：
                      <span className={selectedDiag.credentialCheck.productionVerified ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {selectedDiag.credentialCheck.productionVerified ? '已通过实时联调验证' : '尚未完成生产联调验证'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-medium">出站地址与内网白名单策略</div>
                    <div className={`mt-1 font-medium ${selectedDiag.urlPolicy.allowed ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {selectedDiag.urlPolicy.reason}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">接入协议类型</label>
                  <select
                    value={selectedSource.protocol || 'REST API'}
                    onChange={(e) =>
                      void updateConnectorConfig(selectedSource.id, { protocol: e.target.value as ConnectorProtocol })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    {PROTOCOLS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">入站 Webhook 端点（支持厂商加密验签）</label>
                  <div className="px-3 py-2 rounded-md bg-slate-50/90 tabular-nums text-[13px] text-slate-700 truncate">
                    POST /api/webhooks/{selectedSource.code || selectedSource.id}
                  </div>
                </div>
              </div>

              {/* Per-Domain Bi-Directional Sync & Frequency Controls */}
              <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">分业务域双向同步与调度频率配置</h3>
                    <p className="text-[13px] text-slate-500">
                      按「组织架构 / 消息待办 / 审批流」独立启停双向同步方向与轮询周期，实时持久化至 SQLite
                    </p>
                  </div>
                  <span className="text-[13px] text-slate-500 tabular-nums">
                    端点：{selectedSource.endpoint}
                  </span>
                </div>
                <div className="divide-y divide-slate-200/80 bg-white border border-slate-200 rounded-md">
                  {(
                    [
                      { key: 'organization', label: '组织架构同步', desc: '部门树、成员档案、离职停用状态' },
                      { key: 'messaging', label: '消息待办同步', desc: '群待办信号采集、催办提醒、任务状态回写' },
                      { key: 'approvals', label: '审批流双向同步', desc: 'OA/ERP 审批单拉取与验收结果回写' },
                    ] as const
                  ).map((domain) => {
                    const policy = selectedSource.domainSyncPolicies?.[domain.key] || {
                      enabled: domain.key === 'messaging',
                      direction: 'bidirectional' as DomainSyncDirection,
                      intervalMinutes: selectedSource.syncIntervalMinutes || 15,
                    };
                    return (
                      <div
                        key={domain.key}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[13px]"
                      >
                        <div className="min-w-[180px]">
                          <label className="inline-flex items-center gap-2 font-semibold text-slate-900 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!canManageConnector}
                              checked={policy.enabled}
                              onChange={(e) =>
                                void handleUpdateDomainSync(domain.key, { enabled: e.target.checked })
                              }
                            />
                            <span>{domain.label}</span>
                          </label>
                          <div className="text-[13px] text-slate-500 pl-5">{domain.desc}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`${domain.label}同步方向`}
                            disabled={!canManageConnector || !policy.enabled}
                            value={policy.direction}
                            onChange={(e) =>
                              void handleUpdateDomainSync(domain.key, {
                                direction: e.target.value as DomainSyncDirection,
                              })
                            }
                            className="px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md bg-white disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <option value="bidirectional">双向同步 (入站 + 回写)</option>
                            <option value="inbound">仅入站拉取</option>
                            <option value="outbound">仅出站回写</option>
                          </select>
                          <select
                            aria-label={`${domain.label}同步频率`}
                            disabled={!canManageConnector || !policy.enabled}
                            value={policy.intervalMinutes}
                            onChange={(e) =>
                              void handleUpdateDomainSync(domain.key, {
                                intervalMinutes: Number(e.target.value),
                              })
                            }
                            className="px-2.5 py-1.5 text-[13px] border border-slate-300 rounded-md bg-white tabular-nums disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <option value={5}>每 5 分钟</option>
                            <option value={15}>每 15 分钟</option>
                            <option value={30}>每 30 分钟</option>
                            <option value={60}>每 1 小时</option>
                            <option value={120}>每 2 小时</option>
                            <option value={1440}>每日一次</option>
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h3 className="text-base font-semibold text-slate-900 mb-2">最近调用与可观测运行日志</h3>
                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                  {selectedSource.recentSyncLogs.map((log) => (
                    <div key={log.id} className="py-2.5 first:pt-0 last:pb-0 text-[13px] flex items-start justify-between gap-2">
                      <div>
                        <span className="tabular-nums text-slate-500 mr-2">{log.timestamp}</span>
                        <span className="text-slate-800">{log.message}</span>
                      </div>
                      <span
                        className={`shrink-0 font-semibold ${
                          log.status === '成功' ? 'text-emerald-700' : log.status === '失败' ? 'text-red-600' : 'text-amber-700'
                        }`}
                      >
                        {log.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: LOW-CODE VISUAL WORKFLOW DESIGNER (FULL-WIDTH STUDIO) ================= */}
      {tab === 'workflows' && (
        <div className="space-y-4">
          {/* Compact Top Workflow Switcher Bar (frees 100% horizontal width for the visual canvas) */}
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="text-[13px] font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                集成流程 ({workflows.length})：
              </span>
              {workflows.length === 0 ? (
                <span className="text-[13px] text-slate-500">
                  {editingWf ? '正在编辑新建草稿流程' : '暂无已保存流程，可点击右侧「新建流程」开始编排'}
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {workflows.map((wf) => {
                    const isActive = currentWf?.id === wf.id;
                    return (
                      <button
                        key={wf.id}
                        type="button"
                        onClick={() => {
                          setSelectedWfId(wf.id);
                          setEditingWf(null);
                        }}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-[13px] transition-colors ${
                          isActive
                            ? 'bg-blue-50/90 border-blue-600 text-blue-900 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span className="truncate max-w-[220px]">{wf.name}</span>
                        <span className="tabular-nums text-[13px] text-slate-500">
                          v{wf.version} · {wf.nodes.length}节点
                        </span>
                        <span
                          className={`text-[13px] font-medium ${
                            wf.status === '已发布'
                              ? 'text-emerald-700'
                              : wf.status === '已暂停'
                                ? 'text-slate-500'
                                : 'text-amber-700'
                          }`}
                        >
                          {wf.status}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                const defaultSrc =
                  connectorOptions.find((c) => c.id === 'src-yonyou')?.id ||
                  connectorOptions[0]?.id ||
                  'src-yonyou';
                const defaultTgt =
                  connectorOptions.find((c) => c.id === 'src-dingtalk')?.id ||
                  connectorOptions[1]?.id ||
                  connectorOptions[0]?.id ||
                  'src-dingtalk';
                setEditingWf({
                  id: '',
                  name: '新建跨系统协同集成流程',
                  description: '自定义源系统→字段映射→动作→目标系统回写',
                  status: '草稿',
                  triggerType: 'webhook',
                  sourceConnectorId: defaultSrc,
                  targetConnectorId: defaultTgt,
                  version: 1,
                  updatedAt: '',
                  createdBy: '',
                  nodes: [
                    { id: 'n-new-1', type: 'trigger', label: 'Webhook 触发器', config: { eventType: 'custom.event' } },
                    { id: 'n-new-2', type: 'mapping', label: '字段映射与校验', config: { useConnectorMapping: true } },
                    {
                      id: 'n-new-3',
                      type: 'condition',
                      label: '优先级条件判断',
                      config: { field: 'priority', operator: 'in', value: ['P0', 'P1'] },
                    },
                    { id: 'n-new-4', type: 'action', label: '写入统一收件箱', config: { actionType: 'create_signal' } },
                    {
                      id: 'n-new-5',
                      type: 'target',
                      label: '目标系统状态回写',
                      config: { connectorId: defaultTgt, writebackStatus: '已同步' },
                    },
                    {
                      id: 'n-new-6',
                      type: 'exception',
                      label: '失败自动回滚补偿',
                      config: { maxRetries: 2, compensationAction: 'rollback_all' },
                    },
                  ],
                  edges: [
                    { id: 'e-new-1', source: 'n-new-1', target: 'n-new-2', branch: 'default' },
                    { id: 'e-new-2', source: 'n-new-2', target: 'n-new-3', branch: 'default' },
                    { id: 'e-new-3', source: 'n-new-3', target: 'n-new-4', branch: 'true', label: '高优执行' },
                    { id: 'e-new-4', source: 'n-new-4', target: 'n-new-5', branch: 'default' },
                    { id: 'e-new-5', source: 'n-new-5', target: 'n-new-6', branch: 'on_error', label: '失败补偿' },
                  ],
                });
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> 新建流程
            </button>
          </div>

          {!canManageWorkflow && (
            <div className="bg-amber-50 border border-amber-200 rounded-md px-4 py-2.5 text-[13px] text-amber-900">
              当前角色仅具备画布预览权限；保存、发布或运行低代码集成流程需具备 <code>workflow:manage</code> 权限（如系统集成管理员或企业高管）。
            </div>
          )}

          {currentWf && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              {/* Workflow Metadata & Actions Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
                <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
                  <input
                    value={currentWf.name}
                    onChange={(e) => {
                      const wf = ensureEditCopy();
                      if (wf) setEditingWf({ ...wf, name: e.target.value });
                    }}
                    placeholder="输入集成流程名称"
                    className="flex-1 min-w-[240px] max-w-[420px] text-base font-semibold text-slate-900 border border-slate-300 rounded-md px-3 py-1.5 focus:border-blue-700 focus:outline-none"
                  />
                  <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600 whitespace-nowrap">
                    <span className="font-medium text-slate-700">源系统：</span>
                    <select
                      value={currentWf.sourceConnectorId}
                      onChange={(e) => {
                        const wf = ensureEditCopy();
                        if (wf) setEditingWf({ ...wf, sourceConnectorId: e.target.value });
                      }}
                      className="min-w-[168px] border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-[13px] text-slate-900 focus:border-blue-700 focus:outline-none"
                    >
                      {!connectorOptions.some((s) => s.id === currentWf.sourceConnectorId) &&
                        currentWf.sourceConnectorId && (
                          <option value={currentWf.sourceConnectorId}>{currentWf.sourceConnectorId}</option>
                        )}
                      {connectorOptions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {s.protocol || 'REST API'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[13px] text-slate-600 whitespace-nowrap">
                    <span className="font-medium text-slate-700">目标系统：</span>
                    <select
                      value={currentWf.targetConnectorId}
                      onChange={(e) => {
                        const wf = ensureEditCopy();
                        if (wf) setEditingWf({ ...wf, targetConnectorId: e.target.value });
                      }}
                      className="min-w-[168px] border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-[13px] text-slate-900 focus:border-blue-700 focus:outline-none"
                    >
                      {!connectorOptions.some((s) => s.id === currentWf.targetConnectorId) &&
                        currentWf.targetConnectorId && (
                          <option value={currentWf.targetConnectorId}>{currentWf.targetConnectorId}</option>
                        )}
                      {connectorOptions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {s.protocol || 'REST API'}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="inline-flex bg-slate-100 rounded-md p-0.5 text-[13px]">
                    <button
                      type="button"
                      onClick={() => setDesignerViewMode('canvas')}
                      className={`px-3 py-1 rounded transition-colors whitespace-nowrap ${
                        designerViewMode === 'canvas'
                          ? 'bg-white text-blue-700 font-semibold shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      可视化拖拽画布
                    </button>
                    <button
                      type="button"
                      onClick={() => setDesignerViewMode('list')}
                      className={`px-3 py-1 rounded transition-colors whitespace-nowrap ${
                        designerViewMode === 'list'
                          ? 'bg-white text-blue-700 font-semibold shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      表单列表视图
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSaveWf()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" /> 保存
                  </button>
                  {currentWf.id && currentWf.status !== '已发布' && (
                    <button
                      type="button"
                      onClick={() =>
                        void (currentWf.status === '已暂停'
                          ? resumeWorkflow(currentWf.id)
                          : publishWorkflow(currentWf.id))
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {currentWf.status === '已暂停' ? '恢复发布' : '发布上线'}
                    </button>
                  )}
                  {currentWf.id && currentWf.status === '已发布' && (
                    <button
                      type="button"
                      onClick={() => void pauseWorkflow(currentWf.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md transition-colors whitespace-nowrap"
                    >
                      <PauseCircle className="w-3.5 h-3.5" /> 暂停流程
                    </button>
                  )}
                </div>
              </div>

              {designerViewMode === 'canvas' ? (
                <WorkflowCanvas
                  workflow={currentWf}
                  connectors={connectorOptions}
                  onChange={(nextWf) => setEditingWf(nextWf)}
                  activeRunTrace={activeRunTrace}
                  onClearTrace={() => setSelectedTraceRunId(null)}
                />
              ) : (
                <>
              {/* Visual Node List with Per-Node Parameter Editor */}
              <div className="space-y-2.5">
                <div className="text-[13px] font-semibold text-slate-800">
                  编排节点与参数配置（严格按统一节点类型校验）
                </div>
                {currentWf.nodes.map((node, idx) => (
                  <div
                    key={node.id}
                    className="rounded-md p-3.5 space-y-2.5 bg-slate-50/90"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="tabular-nums text-[13px] text-slate-500">{node.id}</span>
                        <span className="text-[13px] font-semibold text-blue-700 shrink-0">
                          [{NODE_TYPE_LABELS[node.type]}]
                        </span>
                        <span className="text-sm font-semibold text-slate-900 truncate">{node.label}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleMoveNode(idx, -1)}
                          className="p-1 text-slate-500 hover:text-slate-900"
                          title="上移节点"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveNode(idx, 1)}
                          className="p-1 text-slate-500 hover:text-slate-900"
                          title="下移节点"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveNode(idx)}
                          className="p-1 text-slate-500 hover:text-red-600"
                          title="删除节点"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Type-specific structured config editors */}
                    {node.type === 'condition' && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[13px] pt-1">
                        <input
                          value={String(node.config.field || '')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { field: e.target.value })}
                          placeholder="字段名 (如 priority)"
                          className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white tabular-nums"
                        />
                        <select
                          value={String(node.config.operator || 'eq')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { operator: e.target.value })}
                          className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white tabular-nums"
                        >
                          {['eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists'].map((op) => (
                            <option key={op} value={op}>
                              运算符: {op}
                            </option>
                          ))}
                        </select>
                        <input
                          value={
                            Array.isArray(node.config.value)
                              ? node.config.value.join(',')
                              : String(node.config.value ?? '')
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            const op = String(node.config.operator || 'eq');
                            const parsedVal =
                              op === 'in' || op === 'not_in'
                                ? raw.split(',').map((s) => s.trim()).filter(Boolean)
                                : raw;
                            handleUpdateNodeConfig(node.id, { value: parsedVal });
                          }}
                          placeholder="比较值 (in 用逗号分隔)"
                          className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white tabular-nums"
                        />
                      </div>
                    )}

                    {node.type === 'approval' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] pt-1">
                        <span className="text-slate-600">审批要求角色：</span>
                        <select
                          value={String(node.config.approverRole || 'DEPT_LEAD')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { approverRole: e.target.value })}
                          className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white tabular-nums"
                        >
                          <option value="DEPT_LEAD">DEPT_LEAD (部门负责人)</option>
                          <option value="EXECUTIVE">EXECUTIVE (企业管理者)</option>
                          <option value="INTEGRATION_ADMIN">INTEGRATION_ADMIN (集成管理员)</option>
                        </select>
                        <span className="text-slate-500">运行至此节点将挂起并生成真实审批单</span>
                      </div>
                    )}

                    {node.type === 'action' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] pt-1">
                        <span className="text-slate-600">执行动作：</span>
                        <select
                          value={String(node.config.actionType || 'create_signal')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { actionType: e.target.value })}
                          className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white tabular-nums"
                        >
                          <option value="create_signal">create_signal (写入收件箱信号)</option>
                          <option value="send_message">send_message (调用连接器发消息)</option>
                          <option value="tag_context">tag_context (写入分支业务标记)</option>
                        </select>
                      </div>
                    )}

                    {node.type === 'exception' && (
                      <div className="flex flex-wrap items-center gap-3 text-[13px] pt-1">
                        <label className="flex items-center gap-1.5 text-slate-600">
                          最大重试:
                          <input
                            type="number"
                            min={0}
                            max={5}
                            value={Number(node.config.maxRetries ?? 2)}
                            onChange={(e) => handleUpdateNodeConfig(node.id, { maxRetries: Number(e.target.value) })}
                            className="w-16 border border-slate-300 rounded-md px-2 py-1 bg-white tabular-nums"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-slate-600">
                          真实补偿动作:
                          <select
                            value={String(node.config.compensationAction || 'rollback_all')}
                            onChange={(e) => handleUpdateNodeConfig(node.id, { compensationAction: e.target.value })}
                            className="border border-slate-300 rounded-md px-2.5 py-1 bg-white tabular-nums"
                          >
                            <option value="rollback_all">rollback_all (回滚信号+记补偿事务)</option>
                            <option value="rollback_signal">rollback_signal (回滚本流程新建信号)</option>
                            <option value="create_risk_alert">create_risk_alert (生成风控告警+记事务)</option>
                          </select>
                        </label>
                      </div>
                    )}

                    {node.type === 'source' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] pt-1">
                        <span className="text-slate-600">源连接器：</span>
                        <select
                          value={String(node.config.connectorId || currentWf.sourceConnectorId)}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { connectorId: e.target.value })}
                          className="border border-slate-300 rounded-md px-2.5 py-1 bg-white"
                        >
                          {connectorOptions.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} · {s.protocol || 'REST API'}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {node.type === 'target' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] pt-1">
                        <span className="text-slate-600">目标连接器：</span>
                        <select
                          value={String(node.config.connectorId || currentWf.targetConnectorId)}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { connectorId: e.target.value })}
                          className="border border-slate-300 rounded-md px-2.5 py-1 bg-white"
                        >
                          {connectorOptions.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} · {s.protocol || 'REST API'}
                            </option>
                          ))}
                        </select>
                        <input
                          value={String(node.config.writebackStatus || '已同步')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { writebackStatus: e.target.value })}
                          placeholder="回写状态值"
                          className="border border-slate-300 rounded-md px-2.5 py-1 bg-white"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Add Node Toolbar */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                <select
                  value={newNodeType}
                  onChange={(e) => setNewNodeType(e.target.value as WorkflowNodeType)}
                  className="text-[13px] border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                >
                  {WORKFLOW_NODE_TYPES.map((k) => (
                    <option key={k} value={k}>
                      {NODE_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
                <input
                  value={newNodeLabel}
                  onChange={(e) => setNewNodeLabel(e.target.value)}
                  placeholder="输入新节点名称..."
                  className="flex-1 min-w-[160px] text-sm border border-slate-300 rounded-md px-3 py-2"
                />
                <button
                  type="button"
                  onClick={handleAddNode}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" /> 追加节点
                </button>
              </div>

              {/* Explicit Edge & Branch Relationship Editor */}
              <div className="border-t border-slate-200 pt-4 space-y-2.5">
                <div className="text-[13px] font-semibold text-slate-800 tabular-nums">
                  节点关系与分支连线定义 ({(currentWf.edges || []).length} 条边)
                </div>
                <div className="space-y-1.5">
                  {(currentWf.edges || []).map((edge) => {
                    const srcNode = currentWf.nodes.find((n) => n.id === edge.source);
                    const tgtNode = currentWf.nodes.find((n) => n.id === edge.target);
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between gap-2 text-[13px] rounded-md px-3 py-2 bg-slate-50/90"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-800">
                            {srcNode?.label || edge.source}
                          </span>
                          <span className="tabular-nums text-blue-700 font-semibold">
                            -[{edge.branch}{edge.label ? `: ${edge.label}` : ''}]→
                          </span>
                          <span className="font-semibold text-slate-800">
                            {tgtNode?.label || edge.target}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveEdge(edge.id)}
                          className="text-slate-500 hover:text-red-600 p-0.5"
                          title="删除连线"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-[13px]">
                  <select
                    value={newEdgeSource}
                    onChange={(e) => setNewEdgeSource(e.target.value)}
                    className="border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="">选择起点节点...</option>
                    {currentWf.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.id}: {n.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newEdgeBranch}
                    onChange={(e) => setNewEdgeBranch(e.target.value as WorkflowEdgeBranch)}
                    className="border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    {(Object.keys(BRANCH_LABELS) as WorkflowEdgeBranch[]).map((b) => (
                      <option key={b} value={b}>
                        {BRANCH_LABELS[b]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newEdgeTarget}
                    onChange={(e) => setNewEdgeTarget(e.target.value)}
                    className="border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="">选择终点节点...</option>
                    {currentWf.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.id}: {n.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleAddEdge}
                    className="inline-flex items-center justify-center gap-1 px-3 py-2 text-[13px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> 添加连线
                  </button>
                </div>
              </div>
                </>
              )}

            </div>
          )}

          {/* Bottom 2-Column Workspace: Online Test Bench + Run Logs & Human Approvals */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="text-base font-semibold text-slate-900">流程在线试运行与异常补偿验证</div>
              <p className="text-[13px] text-slate-500">
                外部连接器返回 delivered=false 时将如实判定失败或触发补偿，绝不伪造成功。
              </p>
              <textarea
                rows={5}
                value={wfTestPayload}
                onChange={(e) => setWfTestPayload(e.target.value)}
                className="w-full tabular-nums text-[13px] border border-slate-300 rounded-md p-3 bg-slate-50"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!currentWf?.id || currentWf.status === '已暂停'}
                  onClick={async () => {
                    if (!currentWf?.id) return;
                    try {
                      const run = await runWorkflow(currentWf.id, JSON.parse(wfTestPayload), false);
                      if (run) setSelectedTraceRunId(run.id);
                    } catch {
                      showToast('测试报文 JSON 格式非法，请检查语法', 'warning');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md transition-colors"
                >
                  <Play className="w-3.5 h-3.5" /> 真实运行流程
                </button>
                <button
                  type="button"
                  disabled={!currentWf}
                  onClick={handleRunSandboxDryRun}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors"
                  title="无外部企业凭据时：在前端模拟外部系统返回 200 回执以演练完整分支与审批路径，绝不伪造服务端真实送达"
                >
                  <FlaskConical className="w-3.5 h-3.5" /> 前端沙箱演练（模拟外部成功回执）
                </button>
                <button
                  type="button"
                  disabled={!currentWf?.id || currentWf.status === '已暂停'}
                  onClick={async () => {
                    if (!currentWf?.id) return;
                    try {
                      const run = await runWorkflow(currentWf.id, JSON.parse(wfTestPayload), true);
                      if (run) setSelectedTraceRunId(run.id);
                    } catch {
                      showToast('测试报文 JSON 格式非法，请检查语法', 'warning');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50 rounded-md transition-colors"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> 模拟目标故障并验证真实回滚补偿
                </button>
              </div>
              {currentWf && !currentWf.id && (
                <div className="text-[13px] text-slate-500">
                  提示：草稿流程可直接点击「前端沙箱演练」验证路径；如需落库真实运行，请先点击上方「保存」。
                </div>
              )}
            </div>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <h3 className="text-base font-semibold text-slate-900 tabular-nums">
                流程运行日志与人工审批 ({workflowRuns.length + sandboxRuns.length})
              </h3>
              {workflowRuns.length === 0 && sandboxRuns.length === 0 ? (
                <div className="text-[13px] text-slate-500 py-6 text-center bg-slate-50/70 rounded-md">
                  尚未运行流程，请在左侧输入测试报文并点击「真实运行流程」或「前端沙箱演练」验证。
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[340px] overflow-y-auto">
                  {sandboxRuns.map((sr) => {
                    const isTraced = selectedTraceRunId === sr.id;
                    return (
                    <div
                      key={sr.id}
                      className={`border rounded-md p-3 text-[13px] space-y-1.5 transition-colors ${
                        isTraced ? 'bg-blue-50 border-blue-600 ring-1 ring-blue-200' : 'bg-blue-50/50 border-blue-200/80'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-blue-950">{sr.id}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-[13px] font-medium text-blue-700">
                            前端沙箱演练（非真实外呼）
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-slate-600">{sr.workflowName}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDesignerViewMode('canvas');
                              setSelectedTraceRunId(isTraced ? null : sr.id);
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[13px] font-medium transition-colors ${
                              isTraced
                                ? 'bg-blue-700 text-white'
                                : 'bg-white text-blue-700 border border-blue-200 hover:bg-blue-50'
                            }`}
                          >
                            <Eye className="w-3 h-3" />
                            <span>{isTraced ? '画布高亮中' : '画布高亮'}</span>
                          </button>
                          <span
                            className={
                              sr.status === '沙箱演练通过'
                                ? 'text-emerald-700 font-semibold'
                                : sr.status === '沙箱等待审批'
                                  ? 'text-blue-700 font-semibold'
                                  : 'text-red-600 font-semibold'
                            }
                          >
                            {sr.status} ({sr.durationMs}ms)
                          </span>
                        </div>
                      </div>
                      <div className="text-[13px] text-slate-700 leading-relaxed">
                        {sr.nodeLogs.map((nl) => `${nl.nodeLabel}[${nl.status}]`).join(' → ')}
                      </div>
                      {sr.status === '沙箱等待审批' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleDecideSandboxApproval(sr.id, true)}
                            className="inline-flex items-center gap-1 px-3 py-1 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> 沙箱批准并继续
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDecideSandboxApproval(sr.id, false)}
                            className="inline-flex items-center gap-1 px-3 py-1 text-[13px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded transition-colors"
                          >
                            <XCircle className="w-3.5 h-3.5" /> 沙箱驳回
                          </button>
                        </div>
                      )}
                    </div>
                    );
                  })}

                  {workflowRuns.map((r) => {
                    const isTraced = selectedTraceRunId === r.id;
                    const matchesCurrentWf = currentWf?.id === r.workflowId;
                    return (
                    <div
                      key={r.id}
                      className={`rounded-md p-3 text-[13px] space-y-1.5 border transition-colors ${
                        isTraced ? 'bg-blue-50/70 border-blue-600 ring-1 ring-blue-200' : 'bg-slate-50/90 border-transparent'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums">
                        <span className="font-semibold text-slate-800">{r.id}</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (!matchesCurrentWf) {
                                setSelectedWfId(r.workflowId);
                                setEditingWf(null);
                              }
                              setDesignerViewMode('canvas');
                              setSelectedTraceRunId(isTraced ? null : r.id);
                            }}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[13px] font-medium transition-colors ${
                              isTraced
                                ? 'bg-blue-700 text-white'
                                : 'bg-white text-slate-700 border border-slate-200 hover:border-blue-300 hover:text-blue-700'
                            }`}
                          >
                            <Eye className="w-3 h-3" />
                            <span>{isTraced ? '画布高亮中' : '画布高亮'}</span>
                          </button>
                          <span
                            className={
                              r.status === '成功'
                                ? 'text-emerald-700 font-semibold'
                                : r.status === '等待审批'
                                  ? 'text-blue-700 font-semibold'
                                  : r.status === '已补偿'
                                    ? 'text-amber-700 font-semibold'
                                    : 'text-red-600 font-semibold'
                            }
                          >
                            {r.status} ({r.durationMs}ms)
                          </span>
                        </div>
                      </div>
                      <div className="text-[13px] text-slate-600 leading-relaxed">
                        {r.nodeLogs.map((nl) => `${nl.nodeLabel}[${nl.status}]`).join(' → ')}
                      </div>
                      {r.errorMessage && (
                        <div className="text-[13px] text-red-700 bg-red-50/80 rounded px-2.5 py-1.5">
                          异常：{r.errorMessage}
                        </div>
                      )}
                      {r.compensationSummary && (
                        <div className="text-[13px] text-amber-800 bg-amber-50/80 rounded px-2.5 py-1.5">
                          补偿执行：{r.compensationSummary}
                        </div>
                      )}
                      {r.status === '等待审批' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={async () => {
                              const updated = await decideWorkflowApproval(r.id, true, '控制台复核批准继续执行');
                              if (updated) setSelectedTraceRunId(updated.id);
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> 批准并继续
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const updated = await decideWorkflowApproval(r.id, false, '控制台人工复核驳回');
                              if (updated) setSelectedTraceRunId(updated.id);
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-md transition-colors"
                          >
                            <XCircle className="w-3.5 h-3.5" /> 驳回
                          </button>
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 3: DATA MAPPING ENGINE ================= */}
      {tab === 'mapping' && selectedSource && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">数据映射与转换引擎测试台（可在线增删改并持久化落库）</h2>
              <p className="text-[13px] text-slate-500 mt-0.5">
                支持源字段路径提取、类型转换、默认值、必填校验、枚举映射与异常处理；修改草稿即可直接测试，保存后落盘 SQLite 并生效于 Webhook 与工作流
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex bg-slate-100 rounded-md p-0.5 text-[13px]">
                <button
                  type="button"
                  onClick={() => setMappingViewMode('table')}
                  className={`px-2.5 py-1.5 rounded transition-colors ${
                    mappingViewMode === 'table' ? 'bg-white text-blue-700 font-semibold shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  表单精编视图
                </button>
                <button
                  type="button"
                  onClick={() => setMappingViewMode('visual')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded transition-colors ${
                    mappingViewMode === 'visual' ? 'bg-white text-blue-700 font-semibold shadow-2xs' : 'text-slate-600'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5" /> 连线绑定视图
                </button>
              </div>
              <select
                value={selectedSource.id}
                onChange={(e) => setSelectedSourceId(e.target.value)}
                className="text-[13px] border border-slate-300 rounded-md px-3 py-2 bg-white font-medium"
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.fieldMappings.length} 条规则)
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleAddMappingRow}
                className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md transition-colors"
              >
                <Plus className="w-3.5 h-3.5" /> 新增映射规则
              </button>
              {mappingDirty && (
                <button
                  type="button"
                  onClick={() => syncMappingDraftsFromSource(selectedSource)}
                  className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> 还原
                </button>
              )}
              <button
                type="button"
                disabled={!mappingDirty || !canManageConnector || mappingSaving}
                onClick={() => void handleSaveMappingRules()}
                title={!canManageConnector ? '当前角色缺少 connector:manage 权限，仅可在线试算' : '将字段映射规则持久化保存到数据库'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{mappingSaving ? '保存中...' : mappingDirty ? '保存映射规则 *' : '已同步数据库'}</span>
              </button>
            </div>
          </div>

          {!canManageConnector && (
            <div className="bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2 text-[13px] text-amber-900">
              当前角色无 <code>connector:manage</code> 权限，您仍可在下方增删改映射草稿并点击「执行映射校验」实时试算，但持久化落库需由集成管理员或企业高管保存。
            </div>
          )}

          {mappingViewMode === 'visual' && (
            <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-slate-600">
                <span>
                  操作方式：先点击左侧「外部源字段」，再点击右侧「HAFlow 标准内部字段」即可快速连线绑定（同步更新下方映射表）。
                </span>
                {selectedExtFieldForLink && (
                  <span className="font-semibold text-blue-700">
                    已选中源字段：{selectedExtFieldForLink} → 请点击右侧目标字段建立连线
                  </span>
                )}
              </div>
              {(() => {
                const standardInternalFields = [
                  'externalId',
                  'title',
                  'rawContent',
                  'priority',
                  'dueDate',
                  'ownerName',
                  'projectCode',
                  'status',
                ];
                const externalFields = Array.from(
                  new Set([
                    ...mappingDrafts.map((m) => m.externalField).filter(Boolean),
                    'data.id',
                    'data.title',
                    'data.content',
                    'data.priority',
                    'data.dueDate',
                  ])
                );
                const internalFields = Array.from(
                  new Set([...standardInternalFields, ...mappingDrafts.map((m) => m.internalField).filter(Boolean)])
                );
                const rowHeight = 40;
                const svgHeight = Math.max(externalFields.length, internalFields.length) * rowHeight + 16;
                return (
                  <div className="grid grid-cols-12 gap-2 items-start">
                    <div className="col-span-4 space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-500 px-1">外部源系统字段</div>
                      {externalFields.map((ef) => {
                        const isPicked = selectedExtFieldForLink === ef;
                        const isLinked = mappingDrafts.some((m) => m.externalField === ef);
                        return (
                          <button
                            key={ef}
                            type="button"
                            onClick={() => setSelectedExtFieldForLink(isPicked ? null : ef)}
                            className={`w-full text-left px-3 py-1.5 h-8.5 rounded border tabular-nums text-[13px] flex items-center justify-between transition-colors ${
                              isPicked
                                ? 'bg-blue-700 text-white border-blue-700 font-semibold'
                                : isLinked
                                  ? 'bg-white border-blue-300 text-slate-900 hover:bg-blue-50'
                                  : 'bg-white border-slate-200 text-slate-600 hover:border-slate-400'
                            }`}
                          >
                            <span className="truncate">{ef}</span>
                            <span className={`w-2 h-2 rounded-full ${isLinked ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                          </button>
                        );
                      })}
                    </div>

                    <div className="col-span-4 pt-6">
                      <svg
                        viewBox={`0 0 220 ${svgHeight}`}
                        className="w-full"
                        style={{ height: `${svgHeight}px` }}
                        aria-label="字段映射连线图"
                      >
                        {mappingDrafts.map((m, i) => {
                          const sIdx = externalFields.indexOf(m.externalField);
                          const tIdx = internalFields.indexOf(m.internalField);
                          if (sIdx < 0 || tIdx < 0) return null;
                          const y1 = sIdx * rowHeight + 17;
                          const y2 = tIdx * rowHeight + 17;
                          return (
                            <g key={`${m.externalField}-${m.internalField}-${i}`}>
                              <path
                                d={`M 4 ${y1} C 85 ${y1}, 135 ${y2}, 216 ${y2}`}
                                fill="none"
                                stroke="#1D4ED8"
                                strokeWidth={2}
                                strokeOpacity={0.75}
                              />
                              <circle cx={4} cy={y1} r={3.5} fill="#1D4ED8" />
                              <circle cx={216} cy={y2} r={3.5} fill="#059669" />
                            </g>
                          );
                        })}
                      </svg>
                    </div>

                    <div className="col-span-4 space-y-1.5">
                      <div className="text-[13px] font-semibold text-slate-500 px-1">HAFlow 标准内部字段</div>
                      {internalFields.map((inf) => {
                        const existingIdx = mappingDrafts.findIndex((m) => m.internalField === inf);
                        const isLinked = existingIdx >= 0;
                        return (
                          <button
                            key={inf}
                            type="button"
                            onClick={() => {
                              if (!selectedExtFieldForLink) {
                                showToast('请先点击左侧的外部源字段，再点击此处建立连线', 'info');
                                return;
                              }
                              const idxByExt = mappingDrafts.findIndex(
                                (m) => m.externalField === selectedExtFieldForLink
                              );
                              if (idxByExt >= 0) {
                                handleUpdateMappingRow(idxByExt, { internalField: inf });
                              } else {
                                setMappingDrafts((prev) => [
                                  ...prev,
                                  {
                                    externalField: selectedExtFieldForLink,
                                    externalType: 'string',
                                    internalField: inf,
                                    transformRule: '可视化连线直出映射',
                                    targetType: inf === 'dueDate' ? 'date' : 'string',
                                    required: inf === 'title' || inf === 'externalId',
                                    onError: 'skip',
                                  },
                                ]);
                                setMappingDirty(true);
                              }
                              showToast(`已连线绑定：${selectedExtFieldForLink} → ${inf}`, 'success');
                              setSelectedExtFieldForLink(null);
                            }}
                            className={`w-full text-left px-3 py-1.5 h-8.5 rounded border tabular-nums text-[13px] flex items-center justify-between transition-colors ${
                              selectedExtFieldForLink
                                ? 'bg-blue-50/70 border-blue-400 text-blue-900 hover:bg-blue-100'
                                : isLinked
                                  ? 'bg-emerald-50/50 border-emerald-300 text-emerald-900'
                                  : 'bg-white border-slate-200 text-slate-600'
                            }`}
                          >
                            <span className="truncate">{inf}</span>
                            <span className="text-[13px] text-slate-500 truncate max-w-[90px]">
                              {isLinked ? `← ${mappingDrafts[existingIdx].externalField}` : '未绑定'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          <div className="overflow-x-auto rounded-md border border-slate-200 cv-auto">
            <table className="w-full text-[13px] text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-2.5 py-2.5 font-medium">源字段路径 *</th>
                  <th className="px-2.5 py-2.5 font-medium">目标内部字段 *</th>
                  <th className="px-2.5 py-2.5 font-medium">目标类型</th>
                  <th className="px-2.5 py-2.5 font-medium">必填</th>
                  <th className="px-2.5 py-2.5 font-medium">默认值</th>
                  <th className="px-2.5 py-2.5 font-medium">转换说明</th>
                  <th className="px-2.5 py-2.5 font-medium">枚举映射 (JSON)</th>
                  <th className="px-2.5 py-2.5 font-medium">异常策略</th>
                  <th className="px-2.5 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mappingDrafts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-6 text-center text-slate-500">
                      当前连接器暂无字段映射规则，可点击上方「新增映射规则」添加。
                    </td>
                  </tr>
                ) : (
                  mappingDrafts.map((m, idx) => (
                    <tr key={idx} className="align-middle hover:bg-slate-50/60">
                      <td className="px-2.5 py-2 min-w-[140px]">
                        <input
                          value={m.externalField}
                          onChange={(e) => handleUpdateMappingRow(idx, { externalField: e.target.value })}
                          placeholder="如 data.billNo"
                          className="w-full tabular-nums text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2 min-w-[130px]">
                        <input
                          value={m.internalField}
                          onChange={(e) => handleUpdateMappingRow(idx, { internalField: e.target.value })}
                          placeholder="如 priority / title"
                          className="w-full tabular-nums text-[13px] text-blue-700 px-2 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={m.targetType || 'string'}
                          onChange={(e) =>
                            handleUpdateMappingRow(idx, {
                              targetType: e.target.value as FieldMapping['targetType'],
                            })
                          }
                          className="tabular-nums text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          <option value="string">string</option>
                          <option value="number">number</option>
                          <option value="boolean">boolean</option>
                          <option value="date">date</option>
                          <option value="array">array</option>
                        </select>
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={Boolean(m.required)}
                          onChange={(e) => handleUpdateMappingRow(idx, { required: e.target.checked })}
                          aria-label={`第 ${idx + 1} 行必填`}
                        />
                      </td>
                      <td className="px-2.5 py-2 min-w-[96px]">
                        <input
                          value={m.defaultValue || ''}
                          onChange={(e) => handleUpdateMappingRow(idx, { defaultValue: e.target.value })}
                          placeholder="留空不补默认"
                          className="w-full text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2 min-w-[120px]">
                        <input
                          value={m.transformRule || ''}
                          onChange={(e) => handleUpdateMappingRow(idx, { transformRule: e.target.value })}
                          placeholder="转换规则说明"
                          className="w-full text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2 min-w-[170px]">
                        <input
                          value={enumMapTexts[idx] ?? ''}
                          onChange={(e) => {
                            setEnumMapTexts((prev) => ({ ...prev, [idx]: e.target.value }));
                            setMappingDirty(true);
                          }}
                          placeholder='{"1":"P0","2":"P1"}'
                          className="w-full tabular-nums text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-2">
                        <select
                          value={m.onError || 'skip'}
                          onChange={(e) =>
                            handleUpdateMappingRow(idx, { onError: e.target.value as FieldMapping['onError'] })
                          }
                          className="tabular-nums text-[13px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          <option value="skip">skip (跳过告警)</option>
                          <option value="fail">fail (严格阻断)</option>
                          <option value="default">default (使用默认)</option>
                        </select>
                      </td>
                      <td className="px-2.5 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveMappingRow(idx)}
                          className="p-1 text-slate-400 hover:text-red-600 rounded"
                          title="删除此映射规则"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2.5">
              <label className="block text-[13px] font-semibold text-slate-700">输入原始 JSON 报文</label>
              <textarea
                rows={7}
                value={samplePayload}
                onChange={(e) => setSamplePayload(e.target.value)}
                className="w-full tabular-nums text-[13px] border border-slate-300 rounded-md p-3 bg-slate-50"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunMappingTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  <Play className="w-3.5 h-3.5" /> 执行映射校验
                </button>
                <button
                  type="button"
                  onClick={() => void handleTriggerWebhookIngest()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                >
                  <Send className="w-3.5 h-3.5" /> 推送入站 Webhook 写入收件箱
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              <label className="block text-[13px] font-semibold text-slate-700">转换引擎输出结果</label>
              <div className="rounded-md p-3.5 bg-slate-50/90 min-h-[180px] text-[13px] tabular-nums space-y-2">
                {mappingResult ? (
                  <>
                    <div className={`font-sans ${mappingResult.success ? 'text-emerald-700 font-semibold' : 'text-red-600 font-semibold'}`}>
                      状态：{mappingResult.success ? '映射成功' : '映射校验失败'}（命中 {mappingResult.appliedRuleCount} 条规则）
                    </div>
                    {mappingResult.errors.length > 0 && (
                      <div className="text-red-600 font-sans">错误：{mappingResult.errors.join('；')}</div>
                    )}
                    {mappingResult.warnings.length > 0 && (
                      <div className="text-amber-700 font-sans">提示：{mappingResult.warnings.join('；')}</div>
                    )}
                    <pre className="whitespace-pre-wrap text-slate-800">
                      {JSON.stringify(mappingResult.mapped, null, 2)}
                    </pre>
                  </>
                ) : (
                  <span className="text-slate-500 font-sans">点击「执行映射校验」查看字段转换、类型强转与枚举映射结果。</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 4: CROSS-SYSTEM TRANSACTIONS ================= */}
      {tab === 'transactions' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 tabular-nums">
                跨系统事务一致性、原子幂等占位与真实补偿日志 ({liveTransactions.length})
              </h2>
              <p className="text-[13px] text-slate-500 mt-0.5">
                执行前原子占位防并发重入、指数退避限次重试、外部送达状态如实落盘，且仅经验证的真实补偿动作才允许标记已回滚
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={consistencyBusy}
                onClick={() => handleRunConsistencyCheck(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${consistencyBusy ? 'animate-spin' : ''}`} />
                执行跨系统一致性巡检
              </button>
              <button
                type="button"
                disabled={consistencyBusy}
                onClick={() => handleRunConsistencyCheck(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                巡检并回收超时租约
              </button>
            </div>
          </div>

          {txNotice && (
            <div className="text-[13px] px-3.5 py-2.5 rounded-md bg-slate-50/90 text-slate-700">
              {txNotice}
            </div>
          )}

          {consistencyReport && (
            <div
              className={`rounded-md p-4 space-y-2.5 ${
                consistencyReport.healthy
                  ? 'bg-emerald-50/60'
                  : 'bg-amber-50/70'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
                  {consistencyReport.healthy ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-600" />
                  )}
                  <span className={consistencyReport.healthy ? 'text-emerald-800' : 'text-amber-900'}>
                    {consistencyReport.healthy
                      ? '跨系统一致性巡检通过'
                      : `跨系统一致性巡检发现 ${consistencyReport.issues.length} 项异常`}
                  </span>
                  <span className="text-[13px] font-normal text-slate-500 tabular-nums">
                    巡检时间：{consistencyReport.checkedAt}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[13px] tabular-nums text-slate-700">
                  <span>已完成: {consistencyReport.completedCount}</span>
                  <span>待外部配置: {consistencyReport.pendingConfigCount}</span>
                  <span>已验证回滚: {consistencyReport.compensatedCount}</span>
                  <span className={consistencyReport.compensationFailedCount > 0 ? 'text-red-700 font-semibold' : ''}>
                    补偿失败: {consistencyReport.compensationFailedCount}
                  </span>
                  <span className={consistencyReport.staleInFlightCount > 0 ? 'text-amber-700 font-semibold' : ''}>
                    超时未结: {consistencyReport.staleInFlightCount}
                  </span>
                  <span className={consistencyReport.externalMismatchCount > 0 ? 'text-red-700 font-semibold' : ''}>
                    外部状态漂移: {consistencyReport.externalMismatchCount}
                  </span>
                </div>
              </div>

              {consistencyReport.issues.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-amber-200/70">
                  {consistencyReport.issues.slice(0, 8).map((issue) => (
                    <div key={issue.id} className="text-[13px] flex items-start justify-between gap-3">
                      <div className="text-slate-800">
                        <span
                          className={`inline-block font-semibold mr-1.5 ${
                            issue.severity === '高'
                              ? 'text-red-700'
                              : issue.severity === '中'
                                ? 'text-amber-700'
                                : 'text-slate-600'
                          }`}
                        >
                          [{issue.severity}]
                        </span>
                        {issue.summary}
                      </div>
                      <span className="text-[13px] text-slate-500 shrink-0">{issue.suggestedAction}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {liveTransactions.length === 0 ? (
            <div className="text-[13px] text-slate-500 py-8 text-center">
              暂无跨系统事务流水；请在「低代码流程编排」或「字段映射测试台」触发运行后观察实时事务记录。
            </div>
          ) : (
            <div className="overflow-x-auto cv-auto">
              <table className="w-full text-[13px] text-left">
                <thead className="text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2.5 font-medium">事务 ID / 幂等键</th>
                    <th className="py-2.5 font-medium">操作链路</th>
                    <th className="py-2.5 font-medium">事务与外部送达状态</th>
                    <th className="py-2.5 font-medium text-right">重试 / 退避</th>
                    <th className="py-2.5 font-medium">补偿校验与异常详情</th>
                    <th className="py-2.5 font-medium text-right">对账操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {liveTransactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-3">
                        <div className="tabular-nums font-semibold text-slate-900">{tx.id}</div>
                        <div className="tabular-nums text-[13px] text-slate-500 break-all max-w-[220px]">{tx.idempotencyKey}</div>
                      </td>
                      <td className="py-3">
                        <div className="font-medium text-slate-800">{tx.operation}</div>
                        <div className="text-[13px] text-slate-500 tabular-nums">
                          {tx.sourceSystem} → {tx.targetSystem} ({tx.entityId})
                        </div>
                      </td>
                      <td className="py-3">
                        <div className="font-semibold">
                          <span
                            className={
                              tx.status === '已完成'
                                ? 'text-emerald-700'
                                : tx.status === '待外部配置' || tx.status === '执行中' || tx.status === '重试中'
                                  ? 'text-blue-700'
                                  : tx.status === '已补偿回滚'
                                    ? 'text-amber-700'
                                    : 'text-red-600'
                            }
                          >
                            {tx.status}
                          </span>
                        </div>
                        <div className="text-[13px] text-slate-500">
                          {tx.externalDelivered === true
                            ? `外部已送达${tx.externalReceiptId ? ` (${tx.externalReceiptId})` : ''}`
                            : tx.externalDelivered === false
                              ? `外部未送达${tx.externalMode ? ` [${tx.externalMode}]` : ''}`
                              : '内部持久化事务'}
                        </div>
                      </td>
                      <td className="py-3 text-right tabular-nums">
                        <div className="font-medium text-slate-900">
                          {tx.retryCount}/{tx.maxRetries}
                        </div>
                        <div className="text-[13px] text-slate-500">{tx.backoffMsTotal || 0} ms</div>
                      </td>
                      <td className="py-3 text-slate-600 max-w-xs">
                        {tx.status === '已补偿回滚' && (
                          <div className="text-[13px] font-medium text-emerald-700 mb-0.5">
                            {tx.compensationVerified ? '真实补偿已核验' : '未验证回滚'}
                          </div>
                        )}
                        {tx.status === '补偿失败' && tx.compensationError && (
                          <div className="text-[13px] font-medium text-red-600 mb-0.5">
                            补偿异常：{tx.compensationError}
                          </div>
                        )}
                        <div>{tx.compensationAction || tx.errorDetail || '一致落盘'}</div>
                      </td>
                      <td className="py-3 text-right">
                        {(tx.status === '补偿失败' || tx.status === '失败') && (
                          <button
                            type="button"
                            disabled={reconcilingTxId === tx.id}
                            onClick={() => handleReconcileCompensation(tx.id)}
                            className="px-3 py-1.5 text-[13px] font-medium rounded-md border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-50 transition-colors"
                          >
                            {reconcilingTxId === tx.id ? '对账中...' : '执行补偿对账'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
