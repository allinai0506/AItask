import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  GitBranch,
  Layers,
  PauseCircle,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  ConnectorProtocol,
  WORKFLOW_NODE_TYPES,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEdgeBranch,
  WorkflowNode,
  WorkflowNodeType,
} from '../../types/domain';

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

type IntegrationTab = 'connectors' | 'workflows' | 'mapping' | 'transactions';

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
    triggerConnectorSync,
    updateConnectorConfig,
    testConnectorMapping,
    ingestConnectorWebhook,
    saveWorkflow,
    publishWorkflow,
    pauseWorkflow,
    resumeWorkflow,
    runWorkflow,
    decideWorkflowApproval,
  } = useAppStore();

  const [tab, setTab] = useState<IntegrationTab>('connectors');
  const [selectedSourceId, setSelectedSourceId] = useState(sources[0]?.id || 'src-dingtalk');
  const selectedSource = sources.find((s) => s.id === selectedSourceId) || sources[0];
  const [diagnostics, setDiagnostics] = useState<Record<string, ConnectorDiagnostic>>({});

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

  // Low-Code Workflow Designer State
  const [selectedWfId, setSelectedWfId] = useState(workflows[0]?.id || '');
  const activeWf = workflows.find((w) => w.id === selectedWfId) || workflows[0];
  const [editingWf, setEditingWf] = useState<WorkflowDefinition | null>(null);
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
    const prevMain = [...wf.nodes].reverse().find((n) => n.type !== 'exception');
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
    try {
      const parsed = JSON.parse(samplePayload) as Record<string, unknown>;
      const res = await testConnectorMapping(selectedSource.id, parsed);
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

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-slate-900">企业连接器、数据映射与低代码集成中枢</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            支持钉钉/飞书/企微/SAP/用友/金蝶/泛微OA/腾讯会议多协议接入、可视化低代码编排、字段映射转换与跨系统事务补偿
          </p>
        </div>

        <div className="inline-flex flex-wrap bg-white border border-slate-200 rounded-md p-1 gap-1 self-start">
          {[
            { id: 'connectors', label: '1. 企业连接器与监控', icon: Plug },
            { id: 'workflows', label: '2. 低代码流程编排', icon: GitBranch },
            { id: 'mapping', label: '3. 字段映射测试台', icon: Layers },
            { id: 'transactions', label: '4. 事务一致性与补偿', icon: Activity },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as IntegrationTab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded transition-colors ${
                  active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ================= TAB 1: CONNECTORS & OBSERVABILITY ================= */}
      {tab === 'connectors' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-200 text-xs font-semibold text-slate-700">
              主流业务系统连接器 ({sources.length})
            </div>
            <div className="divide-y divide-slate-100">
              {sources.map((src) => {
                const active = selectedSource?.id === src.id;
                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => setSelectedSourceId(src.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-bold text-slate-900">{src.name}</span>
                      <span
                        className={`font-mono text-[11px] font-semibold ${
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
                    <div className="text-[11px] text-slate-500 flex items-center justify-between">
                      <span>{src.protocol || 'REST API'} · {src.vendor}</span>
                      <span className="font-mono tabular-nums">{src.syncSuccessRate}% / {src.avgLatencyMs ?? 120}ms</span>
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
                  <h2 className="text-base font-bold text-slate-900">
                    {selectedSource.name} · {selectedSource.vendor}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">{selectedSource.integrationMode}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void triggerConnectorSync(selectedSource.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>校验协议与状态回写</span>
                </button>
              </div>

              {/* Honest External Environment Dependency Banner */}
              {!selectedSource.externalEnvReady && selectedSource.requiredEnvVars && selectedSource.requiredEnvVars.length > 0 && (
                <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">外部环境依赖标注（严禁伪造外部真实连接成功）</div>
                    <div className="mt-0.5">
                      当前适配器协议、字段映射与本地入站 Webhook 已完全可测试；如需连接真实生产实例，请在服务端环境变量中配置：
                      <span className="font-mono ml-1">{selectedSource.requiredEnvVars.join(', ')}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="border border-slate-200 rounded p-3">
                  <div className="text-slate-500">同步成功率</div>
                  <div className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
                    {selectedSource.syncSuccessRate}%
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-3">
                  <div className="text-slate-500">平均耗时</div>
                  <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                    {selectedSource.avgLatencyMs ?? 120} ms
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-3">
                  <div className="text-slate-500">累计入站事件</div>
                  <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                    {selectedSource.syncedEventCount}
                  </div>
                </div>
                <div className="border border-slate-200 rounded p-3">
                  <div className="text-slate-500">异常失败次数</div>
                  <div className="text-lg font-bold font-mono tabular-nums text-red-600 mt-0.5">
                    {selectedSource.failedEventCount}
                  </div>
                </div>
              </div>

              {selectedDiag && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3">
                  <div>
                    <div className="text-slate-500 font-medium">厂商认证与验签机制</div>
                    <div className="font-mono text-slate-800 mt-0.5 break-all">{selectedDiag.authScheme}</div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      网络边界：{selectedDiag.isIntranetSystem ? '企业内网系统（支持 CONNECTOR_INTRANET_ALLOWLIST 白名单）' : '公网 SaaS 平台'} · 生产联调状态：
                      <span className={selectedDiag.credentialCheck.productionVerified ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {selectedDiag.credentialCheck.productionVerified ? '已通过实时联调验证' : '尚未完成生产联调验证'}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-medium">出站地址与内网白名单策略</div>
                    <div className={`mt-0.5 font-medium ${selectedDiag.urlPolicy.allowed ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {selectedDiag.urlPolicy.reason}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-slate-600 mb-1 font-medium">接入协议类型</label>
                  <select
                    value={selectedSource.protocol || 'REST API'}
                    onChange={(e) =>
                      void updateConnectorConfig(selectedSource.id, { protocol: e.target.value as ConnectorProtocol })
                    }
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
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
                  <div className="px-2.5 py-1.5 border border-slate-200 rounded bg-slate-50 font-mono text-slate-700 truncate">
                    POST /api/webhooks/{selectedSource.code || selectedSource.id}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-800 mb-2">最近调用与可观测运行日志</div>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {selectedSource.recentSyncLogs.map((log) => (
                    <div key={log.id} className="border border-slate-200 rounded p-2.5 text-xs flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-slate-400 mr-2">{log.timestamp}</span>
                        <span className="text-slate-800">{log.message}</span>
                      </div>
                      <span
                        className={`font-mono shrink-0 font-semibold ${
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

      {/* ================= TAB 2: LOW-CODE VISUAL WORKFLOW DESIGNER ================= */}
      {tab === 'workflows' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
          <div className="xl:col-span-4 space-y-3">
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">低代码集成流程 ({workflows.length})</span>
                <button
                  type="button"
                  onClick={() =>
                    setEditingWf({
                      id: '',
                      name: '新建跨系统协同集成流程',
                      description: '自定义源系统→字段映射→动作→目标系统回写',
                      status: '草稿',
                      triggerType: 'webhook',
                      sourceConnectorId: 'src-yonyou',
                      targetConnectorId: 'src-dingtalk',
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
                          config: { connectorId: 'src-dingtalk', writebackStatus: '已同步' },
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
                    })
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline"
                >
                  <Plus className="w-3 h-3" /> 新建流程
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {workflows.map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => {
                      setSelectedWfId(wf.id);
                      setEditingWf(null);
                    }}
                    className={`w-full text-left px-4 py-3 text-xs ${
                      currentWf?.id === wf.id ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-mono text-slate-500">{wf.id} · v{wf.version}</span>
                      <span
                        className={
                          wf.status === '已发布'
                            ? 'text-emerald-700 font-semibold'
                            : wf.status === '已暂停'
                              ? 'text-slate-600 font-semibold'
                              : 'text-amber-700'
                        }
                      >
                        {wf.status}
                      </span>
                    </div>
                    <div className="font-bold text-slate-900">{wf.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {wf.nodes.length} 个节点 · {(wf.edges || []).length} 条连线
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Recent Workflow Runs */}
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
              <div className="text-xs font-bold text-slate-900">流程运行日志与人工审批 ({workflowRuns.length})</div>
              {workflowRuns.length === 0 ? (
                <div className="text-xs text-slate-400">尚未运行流程，请在右侧点击「运行流程」测试</div>
              ) : (
                <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
                  {workflowRuns.map((r) => (
                    <div key={r.id} className="border border-slate-200 rounded p-2.5 text-xs space-y-1.5">
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-semibold text-slate-800">{r.id}</span>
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
                      <div className="text-[11px] text-slate-600 leading-relaxed">
                        {r.nodeLogs.map((nl) => `${nl.nodeLabel}[${nl.status}]`).join(' → ')}
                      </div>
                      {r.errorMessage && (
                        <div className="text-[11px] text-red-600 bg-red-50/70 border border-red-100 rounded px-2 py-1">
                          异常：{r.errorMessage}
                        </div>
                      )}
                      {r.compensationSummary && (
                        <div className="text-[11px] text-amber-800 bg-amber-50/70 border border-amber-200 rounded px-2 py-1">
                          补偿执行：{r.compensationSummary}
                        </div>
                      )}
                      {r.status === '等待审批' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => void decideWorkflowApproval(r.id, true, '控制台复核批准继续执行')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded"
                          >
                            <CheckCircle2 className="w-3 h-3" /> 批准并继续
                          </button>
                          <button
                            type="button"
                            onClick={() => void decideWorkflowApproval(r.id, false, '控制台人工复核驳回')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded"
                          >
                            <XCircle className="w-3 h-3" /> 驳回
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {currentWf && (
            <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="flex-1 min-w-[240px] space-y-1.5">
                  <input
                    value={currentWf.name}
                    onChange={(e) => {
                      const wf = ensureEditCopy();
                      if (wf) setEditingWf({ ...wf, name: e.target.value });
                    }}
                    className="w-full text-sm font-bold text-slate-900 border border-slate-200 rounded px-2.5 py-1"
                  />
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                    <span>
                      源系统：
                      <select
                        value={currentWf.sourceConnectorId}
                        onChange={(e) => {
                          const wf = ensureEditCopy();
                          if (wf) setEditingWf({ ...wf, sourceConnectorId: e.target.value });
                        }}
                        className="ml-1 border border-slate-200 rounded px-1.5 py-0.5 bg-white"
                      >
                        {sources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </span>
                    <span>
                      目标系统：
                      <select
                        value={currentWf.targetConnectorId}
                        onChange={(e) => {
                          const wf = ensureEditCopy();
                          if (wf) setEditingWf({ ...wf, targetConnectorId: e.target.value });
                        }}
                        className="ml-1 border border-slate-200 rounded px-1.5 py-0.5 bg-white"
                      >
                        {sources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveWf()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md"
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
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {currentWf.status === '已暂停' ? '恢复发布' : '发布上线'}
                    </button>
                  )}
                  {currentWf.id && currentWf.status === '已发布' && (
                    <button
                      type="button"
                      onClick={() => void pauseWorkflow(currentWf.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md"
                    >
                      <PauseCircle className="w-3.5 h-3.5" /> 暂停流程
                    </button>
                  )}
                </div>
              </div>

              {/* Visual Node Canvas with Per-Node Parameter Editor */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700">
                  编排节点与参数配置（严格按统一节点类型校验）
                </div>
                {currentWf.nodes.map((node, idx) => (
                  <div
                    key={node.id}
                    className="border border-slate-200 rounded-md p-3 space-y-2 bg-slate-50/40"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono text-[11px] text-slate-400">{node.id}</span>
                        <span className="text-[11px] font-mono font-semibold text-indigo-700 shrink-0">
                          [{NODE_TYPE_LABELS[node.type]}]
                        </span>
                        <span className="text-xs font-semibold text-slate-900 truncate">{node.label}</span>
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
                          className="p-1 text-slate-400 hover:text-red-600"
                          title="删除节点"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Type-specific structured config editors */}
                    {node.type === 'condition' && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] pt-1">
                        <input
                          value={String(node.config.field || '')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { field: e.target.value })}
                          placeholder="字段名 (如 priority)"
                          className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
                        />
                        <select
                          value={String(node.config.operator || 'eq')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { operator: e.target.value })}
                          className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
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
                          className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
                        />
                      </div>
                    )}

                    {node.type === 'approval' && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px] pt-1">
                        <span className="text-slate-500">审批要求角色：</span>
                        <select
                          value={String(node.config.approverRole || 'DEPT_LEAD')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { approverRole: e.target.value })}
                          className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
                        >
                          <option value="DEPT_LEAD">DEPT_LEAD (部门负责人)</option>
                          <option value="EXECUTIVE">EXECUTIVE (企业管理者)</option>
                          <option value="INTEGRATION_ADMIN">INTEGRATION_ADMIN (集成管理员)</option>
                        </select>
                        <span className="text-slate-400">运行至此节点将挂起并生成真实审批单</span>
                      </div>
                    )}

                    {node.type === 'action' && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px] pt-1">
                        <span className="text-slate-500">执行动作：</span>
                        <select
                          value={String(node.config.actionType || 'create_signal')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { actionType: e.target.value })}
                          className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
                        >
                          <option value="create_signal">create_signal (写入收件箱信号)</option>
                          <option value="send_message">send_message (调用连接器发消息)</option>
                          <option value="tag_context">tag_context (写入分支业务标记)</option>
                        </select>
                      </div>
                    )}

                    {node.type === 'exception' && (
                      <div className="flex flex-wrap items-center gap-3 text-[11px] pt-1">
                        <label className="flex items-center gap-1 text-slate-600">
                          最大重试:
                          <input
                            type="number"
                            min={0}
                            max={5}
                            value={Number(node.config.maxRetries ?? 2)}
                            onChange={(e) => handleUpdateNodeConfig(node.id, { maxRetries: Number(e.target.value) })}
                            className="w-14 border border-slate-200 rounded px-1.5 py-0.5 bg-white font-mono"
                          />
                        </label>
                        <label className="flex items-center gap-1 text-slate-600">
                          真实补偿动作:
                          <select
                            value={String(node.config.compensationAction || 'rollback_all')}
                            onChange={(e) => handleUpdateNodeConfig(node.id, { compensationAction: e.target.value })}
                            className="border border-slate-200 rounded px-2 py-0.5 bg-white font-mono"
                          >
                            <option value="rollback_all">rollback_all (回滚信号+记补偿事务)</option>
                            <option value="rollback_signal">rollback_signal (回滚本流程新建信号)</option>
                            <option value="create_risk_alert">create_risk_alert (生成风控告警+记事务)</option>
                          </select>
                        </label>
                      </div>
                    )}

                    {node.type === 'target' && (
                      <div className="flex flex-wrap items-center gap-2 text-[11px] pt-1">
                        <span className="text-slate-500">目标连接器：</span>
                        <select
                          value={String(node.config.connectorId || currentWf.targetConnectorId)}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { connectorId: e.target.value })}
                          className="border border-slate-200 rounded px-2 py-0.5 bg-white"
                        >
                          {sources.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                        <input
                          value={String(node.config.writebackStatus || '已同步')}
                          onChange={(e) => handleUpdateNodeConfig(node.id, { writebackStatus: e.target.value })}
                          placeholder="回写状态值"
                          className="border border-slate-200 rounded px-2 py-0.5 bg-white"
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
                  className="text-xs border border-slate-300 rounded px-2 py-1.5 bg-white"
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
                  className="flex-1 min-w-[160px] text-xs border border-slate-300 rounded px-2.5 py-1.5"
                />
                <button
                  type="button"
                  onClick={handleAddNode}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                >
                  <Plus className="w-3.5 h-3.5" /> 追加节点
                </button>
              </div>

              {/* Explicit Edge & Branch Relationship Editor */}
              <div className="border-t border-slate-200 pt-4 space-y-2.5">
                <div className="text-xs font-semibold text-slate-800">
                  节点关系与分支连线定义 ({(currentWf.edges || []).length} 条边)
                </div>
                <div className="space-y-1.5">
                  {(currentWf.edges || []).map((edge) => {
                    const srcNode = currentWf.nodes.find((n) => n.id === edge.source);
                    const tgtNode = currentWf.nodes.find((n) => n.id === edge.target);
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between gap-2 text-xs border border-slate-200 rounded px-3 py-1.5 bg-white"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                          <span className="font-semibold text-slate-800">
                            {srcNode?.label || edge.source}
                          </span>
                          <span className="text-indigo-700 font-semibold">
                            —[{edge.branch}{edge.label ? `: ${edge.label}` : ''}]→
                          </span>
                          <span className="font-semibold text-slate-800">
                            {tgtNode?.label || edge.target}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveEdge(edge.id)}
                          className="text-slate-400 hover:text-red-600 p-0.5"
                          title="删除连线"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
                  <select
                    value={newEdgeSource}
                    onChange={(e) => setNewEdgeSource(e.target.value)}
                    className="border border-slate-300 rounded px-2 py-1.5 bg-white"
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
                    className="border border-slate-300 rounded px-2 py-1.5 bg-white"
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
                    className="border border-slate-300 rounded px-2 py-1.5 bg-white"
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
                    className="inline-flex items-center justify-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded"
                  >
                    <Plus className="w-3.5 h-3.5" /> 添加连线
                  </button>
                </div>
              </div>

              {/* Execute Workflow Test Bench */}
              {currentWf.id && (
                <div className="border-t border-slate-200 pt-4 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800">
                    流程在线试运行与异常补偿验证（外部连接器返回 delivered=false 时将如实判定失败或触发补偿）
                  </div>
                  <textarea
                    rows={4}
                    value={wfTestPayload}
                    onChange={(e) => setWfTestPayload(e.target.value)}
                    className="w-full font-mono text-xs border border-slate-300 rounded p-2.5 bg-slate-50"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={currentWf.status === '已暂停'}
                      onClick={() => {
                        try {
                          void runWorkflow(currentWf.id, JSON.parse(wfTestPayload), false);
                        } catch {
                          // handled
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md"
                    >
                      <Play className="w-3.5 h-3.5" /> 运行流程
                    </button>
                    <button
                      type="button"
                      disabled={currentWf.status === '已暂停'}
                      onClick={() => {
                        try {
                          void runWorkflow(currentWf.id, JSON.parse(wfTestPayload), true);
                        } catch {
                          // handled
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50 rounded-md"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" /> 模拟目标故障并验证真实回滚补偿
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 3: DATA MAPPING ENGINE ================= */}
      {tab === 'mapping' && selectedSource && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">数据映射与转换引擎测试台</h2>
              <p className="text-xs text-slate-500">
                支持源字段路径提取、类型转换、默认值、必填校验、枚举映射与异常处理，并可一键以真实 Webhook 写入收件箱
              </p>
            </div>
            <select
              value={selectedSource.id}
              onChange={(e) => setSelectedSourceId(e.target.value)}
              className="text-xs border border-slate-300 rounded px-2.5 py-1.5 bg-white font-medium"
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.fieldMappings.length} 条规则)
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border border-slate-200">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2">源字段路径</th>
                  <th className="px-3 py-2">目标内部字段</th>
                  <th className="px-3 py-2">目标类型</th>
                  <th className="px-3 py-2">必填 / 默认值</th>
                  <th className="px-3 py-2">转换与枚举规则</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {selectedSource.fieldMappings.map((m, idx) => (
                  <tr key={idx}>
                    <td className="px-3 py-2 text-slate-800">{m.externalField}</td>
                    <td className="px-3 py-2 text-blue-700">{m.internalField}</td>
                    <td className="px-3 py-2 text-slate-500">{m.targetType || m.externalType}</td>
                    <td className="px-3 py-2 text-slate-600">
                      {m.required ? '必填' : '可选'} {m.defaultValue ? `/ 默认: ${m.defaultValue}` : ''}
                    </td>
                    <td className="px-3 py-2 font-sans text-slate-600">
                      {m.transformRule}
                      {m.enumMap ? ` (${JSON.stringify(m.enumMap)})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">输入原始 JSON 报文</label>
              <textarea
                rows={7}
                value={samplePayload}
                onChange={(e) => setSamplePayload(e.target.value)}
                className="w-full font-mono text-xs border border-slate-300 rounded p-3 bg-slate-50"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunMappingTest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
                >
                  <Play className="w-3.5 h-3.5" /> 执行映射校验
                </button>
                <button
                  type="button"
                  onClick={() => void handleTriggerWebhookIngest()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                >
                  <Send className="w-3.5 h-3.5" /> 推送入站 Webhook 写入收件箱
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">转换引擎输出结果</label>
              <div className="border border-slate-200 rounded p-3 bg-slate-50 min-h-[168px] text-xs font-mono space-y-2">
                {mappingResult ? (
                  <>
                    <div className={mappingResult.success ? 'text-emerald-700 font-bold' : 'text-red-600 font-bold'}>
                      状态：{mappingResult.success ? '映射成功' : '映射校验失败'}（命中 {mappingResult.appliedRuleCount} 条规则）
                    </div>
                    {mappingResult.errors.length > 0 && (
                      <div className="text-red-600">错误：{mappingResult.errors.join('；')}</div>
                    )}
                    {mappingResult.warnings.length > 0 && (
                      <div className="text-amber-700">提示：{mappingResult.warnings.join('；')}</div>
                    )}
                    <pre className="whitespace-pre-wrap text-slate-800">
                      {JSON.stringify(mappingResult.mapped, null, 2)}
                    </pre>
                  </>
                ) : (
                  <span className="text-slate-400 font-sans">点击「执行映射校验」查看字段转换、类型强转与枚举映射结果。</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 4: CROSS-SYSTEM TRANSACTIONS ================= */}
      {tab === 'transactions' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">跨系统事务一致性、幂等防重与补偿日志 ({transactions.length})</h2>
              <p className="text-xs text-slate-500">
                所有外部 Webhook 入站与状态回写均受 Idempotency-Key 幂等保护，重试耗尽自动触发补偿回滚并留存事务流水
              </p>
            </div>
          </div>
          {transactions.length === 0 ? (
            <div className="text-xs text-slate-400 py-8 text-center">
              暂无跨系统事务流水；请在「低代码流程编排」或「字段映射测试台」触发运行后观察实时事务记录。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2">事务 ID / 幂等键</th>
                    <th className="py-2">操作链路</th>
                    <th className="py-2">状态</th>
                    <th className="py-2 text-right">重试</th>
                    <th className="py-2">补偿/异常详情</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2.5 font-mono">
                        <div className="font-semibold text-slate-900">{tx.id}</div>
                        <div className="text-[11px] text-slate-400">{tx.idempotencyKey}</div>
                      </td>
                      <td className="py-2.5">
                        <div className="font-medium text-slate-800">{tx.operation}</div>
                        <div className="text-[11px] text-slate-500">
                          {tx.sourceSystem} → {tx.targetSystem} ({tx.entityId})
                        </div>
                      </td>
                      <td className="py-2.5 font-mono font-semibold">
                        <span
                          className={
                            tx.status === '已完成'
                              ? 'text-emerald-700'
                              : tx.status === '已补偿回滚'
                                ? 'text-amber-700'
                                : 'text-red-600'
                          }
                        >
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {tx.retryCount}/{tx.maxRetries}
                      </td>
                      <td className="py-2.5 text-slate-600 max-w-xs">
                        {tx.compensationAction || tx.errorDetail || '一致落盘'}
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
