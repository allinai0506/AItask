import {
  CheckCircle2, Database, GitBranch, Layers, LayoutGrid, Play, Plus, Send, ShieldAlert, Trash2, Zap, ZoomIn, ZoomOut,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import {
  WORKFLOW_NODE_TYPES, WorkflowDefinition, WorkflowEdge, WorkflowEdgeBranch, WorkflowNode, WorkflowNodeType,
} from '../../types/domain';
import { btnDanger, btnSecondary, inputCls, selectCls } from '../shared/ui';

export interface ConnectorOption {
  id: string;
  name: string;
  code?: string;
  vendor?: string;
  protocol?: string;
}

export interface WorkflowRunTraceOverlay {
  runId: string;
  status: string;
  isSandbox?: boolean;
  nodeLogs: Array<{ nodeId: string; nodeLabel: string; status: string; detail: string; durationMs?: number }>;
}

interface WorkflowCanvasProps {
  workflow: WorkflowDefinition;
  connectors: ConnectorOption[];
  onChange: (next: WorkflowDefinition) => void;
  activeRunTrace?: WorkflowRunTraceOverlay | null;
  onClearTrace?: () => void;
}

const NODE_W = 210;
const NODE_H = 74;
const NODE_META: Record<WorkflowNodeType, { label: string; bg: string; icon: React.ComponentType<{ className?: string }> }> = {
  trigger: { label: '触发器', bg: 'bg-blue-50 text-blue-700', icon: Zap },
  source: { label: '源系统拉取', bg: 'bg-slate-100 text-slate-700', icon: Database },
  mapping: { label: '字段映射', bg: 'bg-indigo-50 text-indigo-700', icon: Layers },
  condition: { label: '条件分支', bg: 'bg-amber-50 text-amber-700', icon: GitBranch },
  approval: { label: '人工审批', bg: 'bg-violet-50 text-violet-700', icon: CheckCircle2 },
  action: { label: '执行动作', bg: 'bg-emerald-50 text-emerald-700', icon: Play },
  exception: { label: '异常补偿', bg: 'bg-rose-50 text-rose-700', icon: ShieldAlert },
  target: { label: '目标回写', bg: 'bg-sky-50 text-sky-700', icon: Send },
};

const BRANCHES: Array<{ value: WorkflowEdgeBranch; label: string; stroke: string }> = [
  { value: 'default', label: '默认流转', stroke: '#64748b' },
  { value: 'true', label: '条件成立', stroke: '#059669' },
  { value: 'false', label: '条件不成立', stroke: '#d97706' },
  { value: 'approved', label: '审批通过', stroke: '#059669' },
  { value: 'rejected', label: '审批驳回', stroke: '#dc2626' },
  { value: 'on_error', label: '异常补偿', stroke: '#dc2626' },
];

function autoLayout(nodes: WorkflowNode[], edges: WorkflowEdge[]) {
  const incoming = new Map(nodes.map((n) => [n.id, 0]));
  const outgoing = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  edges.forEach((e) => {
    if (incoming.has(e.target) && outgoing.has(e.source)) {
      incoming.set(e.target, (incoming.get(e.target) || 0) + 1);
      outgoing.get(e.source)!.push(e.target);
    }
  });
  const depth = new Map<string, number>();
  const q = nodes.filter((n) => (incoming.get(n.id) || 0) === 0).map((n) => { depth.set(n.id, 0); return n.id; });
  while (q.length) {
    const cur = q.shift()!;
    const d = depth.get(cur) || 0;
    for (const nxt of outgoing.get(cur) || []) {
      depth.set(nxt, Math.max(depth.get(nxt) ?? 0, d + 1));
      const rem = (incoming.get(nxt) || 1) - 1;
      incoming.set(nxt, rem);
      if (rem === 0) q.push(nxt);
    }
  }
  const cols = new Map<number, WorkflowNode[]>();
  nodes.forEach((n, idx) => {
    const c = depth.get(n.id) ?? idx;
    cols.set(c, [...(cols.get(c) || []), n]);
  });
  const pos: Record<string, { x: number; y: number }> = {};
  for (const [c, list] of cols.entries()) {
    list.forEach((n, r) => { pos[n.id] = { x: 40 + c * 256, y: 48 + r * 120 }; });
  }
  return pos;
}

export function WorkflowCanvas({ workflow, connectors, onChange, activeRunTrace, onClearTrace }: WorkflowCanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(workflow.nodes[0]?.id || null);
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [newEdgeBranch, setNewEdgeBranch] = useState<WorkflowEdgeBranch>('default');

  useEffect(() => {
    if (selectedNodeId && !workflow.nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(workflow.nodes[0]?.id || null);
    }
  }, [workflow.id, workflow.nodes, selectedNodeId]);

  const positions = useMemo(() => {
    const fallback = autoLayout(workflow.nodes, workflow.edges);
    const out: Record<string, { x: number; y: number }> = {};
    workflow.nodes.forEach((n) => {
      out[n.id] = n.position && typeof n.position.x === 'number' && typeof n.position.y === 'number' ? n.position : fallback[n.id] || { x: 40, y: 48 };
    });
    return out;
  }, [workflow.nodes, workflow.edges]);

  const selectedNode = workflow.nodes.find((n) => n.id === selectedNodeId) || null;
  const traceByNode = useMemo(() => new Map((activeRunTrace?.nodeLogs || []).map((l) => [l.nodeId, l])), [activeRunTrace]);

  const addNode = (type: WorkflowNodeType) => {
    const id = `n-${type}-${Date.now().toString(36)}`;
    const maxX = Math.max(40, ...workflow.nodes.map((n) => positions[n.id]?.x ?? 40));
    const node: WorkflowNode = {
      id, type, label: `${NODE_META[type].label} ${workflow.nodes.length + 1}`,
      position: { x: maxX + 240, y: 64 }, config: type === 'source' ? { connectorId: workflow.sourceConnectorId } : type === 'target' ? { connectorId: workflow.targetConnectorId } : {},
    };
    const nextEdges = selectedNodeId
      ? [...workflow.edges, { id: `e-${Date.now().toString(36)}`, source: selectedNodeId, target: id, branch: newEdgeBranch }]
      : workflow.edges;
    onChange({ ...workflow, nodes: [...workflow.nodes, node], edges: nextEdges });
    setSelectedNodeId(id);
  };

  const updateNode = (id: string, patch: Partial<WorkflowNode>) =>
    onChange({ ...workflow, nodes: workflow.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });

  const deleteNode = (id: string) => {
    onChange({
      ...workflow,
      nodes: workflow.nodes.filter((n) => n.id !== id),
      edges: workflow.edges.filter((e) => e.source !== id && e.target !== id),
    });
    if (selectedNodeId === id) setSelectedNodeId(null);
  };

  const applyAutoLayout = () => {
    const pos = autoLayout(workflow.nodes, workflow.edges);
    onChange({ ...workflow, nodes: workflow.nodes.map((n) => ({ ...n, position: pos[n.id] })) });
  };

  const connectTarget = (targetId: string) => {
    if (!connectFromId || connectFromId === targetId) return setConnectFromId(null);
    if (!workflow.edges.some((e) => e.source === connectFromId && e.target === targetId && (e.branch || 'default') === newEdgeBranch)) {
      onChange({ ...workflow, edges: [...workflow.edges, { id: `e-${Date.now().toString(36)}`, source: connectFromId, target: targetId, branch: newEdgeBranch }] });
    }
    setConnectFromId(null);
  };

  const canvasW = Math.max(820, ...Object.values(positions).map((p) => p.x + NODE_W + 80));
  const canvasH = Math.max(360, ...Object.values(positions).map((p) => p.y + NODE_H + 80));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {WORKFLOW_NODE_TYPES.map((t) => (
            <button key={t} type="button" onClick={() => addNode(t)} className="px-2 py-1 text-xs bg-white border border-slate-200 rounded hover:border-blue-400 cursor-pointer flex items-center gap-1">
              <Plus className="w-3 h-3" /> {NODE_META[t].label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={applyAutoLayout} className={btnSecondary}><LayoutGrid className="w-3.5 h-3.5" /> 自动布局</button>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.1).toFixed(1)))} className={btnSecondary}><ZoomOut className="w-3.5 h-3.5" /></button>
          <button type="button" onClick={() => setZoom((z) => Math.min(1.4, +(z + 0.1).toFixed(1)))} className={btnSecondary}><ZoomIn className="w-3.5 h-3.5" /></button>
          {activeRunTrace && onClearTrace && <button type="button" onClick={onClearTrace} className={btnSecondary}>清除追踪</button>}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-3">
        <div className="xl:col-span-8 border border-slate-200 rounded-lg bg-slate-50/70 overflow-auto max-h-[460px]">
          <div className="relative origin-top-left" style={{ width: canvasW, height: canvasH, transform: `scale(${zoom})` }}>
            <svg className="absolute inset-0 pointer-events-none" width={canvasW} height={canvasH}>
              {workflow.edges.map((e) => {
                const s = positions[e.source];
                const t = positions[e.target];
                if (!s || !t) return null;
                const x1 = s.x + NODE_W;
                const y1 = s.y + NODE_H / 2;
                const x2 = t.x;
                const y2 = t.y + NODE_H / 2;
                const mx = (x1 + x2) / 2;
                const stroke = BRANCHES.find((b) => b.value === (e.branch || 'default'))?.stroke || '#64748b';
                return <path key={e.id} d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`} fill="none" stroke={stroke} strokeWidth={2} />;
              })}
            </svg>

            {workflow.nodes.map((n) => {
              const pos = positions[n.id] || { x: 40, y: 48 };
              const meta = NODE_META[n.type];
              const Icon = meta.icon;
              const trace = traceByNode.get(n.id);
              const selected = selectedNodeId === n.id;
              return (
                <div
                  key={n.id}
                  onClick={() => (connectFromId ? connectTarget(n.id) : setSelectedNodeId(n.id))}
                  style={{ left: pos.x, top: pos.y, width: NODE_W, height: NODE_H }}
                  className={`absolute rounded-md bg-white border shadow-xs cursor-pointer overflow-hidden ${selected ? 'border-blue-600 ring-2 ring-blue-100' : 'border-slate-200'}`}
                >
                  <div className={`px-2.5 py-1 text-[11px] font-medium flex items-center justify-between ${meta.bg}`}>
                    <span className="flex items-center gap-1"><Icon className="w-3 h-3" /> {meta.label}</span>
                    {trace && <span className="font-semibold">{trace.status}</span>}
                  </div>
                  <div className="px-2.5 py-2 text-xs font-medium text-slate-900 truncate">{n.label}</div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="xl:col-span-4 border border-slate-200 rounded-lg bg-white p-4 space-y-3">
          {!selectedNode ? (
            <div className="text-xs text-slate-500">点击左侧节点以编辑名称、参数或连线。</div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">节点属性：{NODE_META[selectedNode.type].label}</span>
                <button type="button" onClick={() => deleteNode(selectedNode.id)} className={btnDanger}><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
              <label className="block space-y-1 text-xs">
                <span className="text-slate-600">节点名称</span>
                <input value={selectedNode.label} onChange={(e) => updateNode(selectedNode.id, { label: e.target.value })} className={inputCls} />
              </label>
              {(selectedNode.type === 'source' || selectedNode.type === 'target') && (
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-600">绑定连接器</span>
                  <select
                    value={String(selectedNode.config?.connectorId || '')}
                    onChange={(e) => updateNode(selectedNode.id, { config: { ...selectedNode.config, connectorId: e.target.value } })}
                    className={selectCls + ' w-full'}
                  >
                    {connectors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
              )}
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="text-xs font-medium text-slate-700">创建连线</div>
                <div className="flex items-center gap-2">
                  <select value={newEdgeBranch} onChange={(e) => setNewEdgeBranch(e.target.value as WorkflowEdgeBranch)} className={selectCls + ' flex-1 text-xs'}>
                    {BRANCHES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
                  </select>
                  <button type="button" onClick={() => setConnectFromId(connectFromId ? null : selectedNode.id)} className={btnSecondary}>
                    {connectFromId === selectedNode.id ? '取消连线' : '连向目标节点'}
                  </button>
                </div>
                {connectFromId && <div className="text-xs text-blue-700">请点击画布中的目标节点完成连线。</div>}
              </div>
              {workflow.edges.filter((e) => e.source === selectedNode.id).length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-1">
                  <div className="text-xs font-medium text-slate-700">出边列表</div>
                  {workflow.edges.filter((e) => e.source === selectedNode.id).map((e) => (
                    <div key={e.id} className="flex items-center justify-between text-xs bg-slate-50 px-2 py-1 rounded">
                      <span>→ {workflow.nodes.find((n) => n.id === e.target)?.label || e.target} ({e.branch || 'default'})</span>
                      <button type="button" onClick={() => onChange({ ...workflow, edges: workflow.edges.filter((x) => x.id !== e.id) })} className="text-rose-600 cursor-pointer">删</button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
