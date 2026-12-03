import {
  AlertTriangle,
  CheckCircle2,
  Database,
  GitBranch,
  Layers,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Scan,
  Send,
  ShieldAlert,
  Trash2,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  WORKFLOW_NODE_TYPES,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowEdgeBranch,
  WorkflowNode,
  WorkflowNodeType,
} from '../../types/domain';
import { useIsModuleActive } from '../../utils/moduleVisibility';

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
  nodeLogs: Array<{
    nodeId: string;
    nodeLabel: string;
    status: string;
    detail: string;
    durationMs?: number;
  }>;
}

interface WorkflowCanvasProps {
  workflow: WorkflowDefinition;
  connectors: ConnectorOption[];
  onChange: (next: WorkflowDefinition) => void;
  activeRunTrace?: WorkflowRunTraceOverlay | null;
  onClearTrace?: () => void;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 82;
const GRID_SIZE = 16;

const NODE_META: Record<
  WorkflowNodeType,
  { label: string; accent: string; headerBg: string; icon: React.ComponentType<{ className?: string }> }
> = {
  trigger: { label: '触发器', accent: 'text-blue-700', headerBg: 'bg-blue-50', icon: Zap },
  source: { label: '源系统拉取', accent: 'text-slate-700', headerBg: 'bg-slate-100', icon: Database },
  mapping: { label: '字段映射', accent: 'text-indigo-700', headerBg: 'bg-indigo-50', icon: Layers },
  condition: { label: '条件分支', accent: 'text-amber-700', headerBg: 'bg-amber-50', icon: GitBranch },
  approval: { label: '人工审批', accent: 'text-violet-700', headerBg: 'bg-violet-50', icon: CheckCircle2 },
  action: { label: '执行动作', accent: 'text-emerald-700', headerBg: 'bg-emerald-50', icon: Play },
  exception: { label: '异常补偿', accent: 'text-red-700', headerBg: 'bg-red-50', icon: ShieldAlert },
  target: { label: '目标回写', accent: 'text-sky-700', headerBg: 'bg-sky-50', icon: Send },
};

const BRANCH_LABELS: Record<WorkflowEdgeBranch, string> = {
  default: '默认流转 (default)',
  true: '条件成立 (true)',
  false: '条件不成立 (false)',
  approved: '审批通过 (approved)',
  rejected: '审批驳回 (rejected)',
  on_error: '异常补偿 (on_error)',
};

const BRANCH_STROKE: Record<WorkflowEdgeBranch, string> = {
  default: '#64748b',
  true: '#059669',
  false: '#d97706',
  approved: '#059669',
  rejected: '#dc2626',
  on_error: '#dc2626',
};

function snapToGrid(v: number): number {
  return Math.max(16, Math.round(v / GRID_SIZE) * GRID_SIZE);
}

function defaultConfigForNode(
  type: WorkflowNodeType,
  wf: WorkflowDefinition,
  connectors: ConnectorOption[]
): Record<string, unknown> {
  const fallbackSource = wf.sourceConnectorId || connectors[0]?.id || 'src-yonyou';
  const fallbackTarget = wf.targetConnectorId || connectors[1]?.id || connectors[0]?.id || 'src-dingtalk';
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
      return { connectorId: fallbackTarget, writebackStatus: '已同步' };
    case 'mapping':
      return { useConnectorMapping: true };
    case 'source':
      return { connectorId: fallbackSource };
    case 'trigger':
      return { eventType: 'webhook.received' };
  }
}

/**
 * Deterministic layered DAG layout for nodes missing explicit positions or when user clicks Auto-Layout.
 */
function computeAutoLayoutPositions(nodes: WorkflowNode[], edges: WorkflowEdge[]): Record<string, { x: number; y: number }> {
  const depthMap = new Map<string, number>();
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const n of nodes) {
    incoming.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    if (incoming.has(e.target) && outgoing.has(e.source)) {
      incoming.set(e.target, (incoming.get(e.target) || 0) + 1);
      outgoing.get(e.source)!.push(e.target);
    }
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((incoming.get(n.id) || 0) === 0) {
      depthMap.set(n.id, 0);
      queue.push(n.id);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curDepth = depthMap.get(cur) || 0;
    for (const next of outgoing.get(cur) || []) {
      const prev = depthMap.get(next);
      if (prev === undefined || curDepth + 1 > prev) {
        depthMap.set(next, curDepth + 1);
      }
      const rem = (incoming.get(next) || 1) - 1;
      incoming.set(next, rem);
      if (rem === 0) queue.push(next);
    }
  }

  const mainColumns = new Map<number, WorkflowNode[]>();
  const exceptionNodes: WorkflowNode[] = [];
  nodes.forEach((n, idx) => {
    const col = depthMap.get(n.id) ?? idx;
    if (n.type === 'exception') {
      exceptionNodes.push(n);
    } else {
      const arr = mainColumns.get(col) || [];
      arr.push(n);
      mainColumns.set(col, arr);
    }
  });

  const positions: Record<string, { x: number; y: number }> = {};
  const colSpacing = 272;
  const rowSpacing = 144;

  for (const [col, list] of mainColumns.entries()) {
    list.forEach((n, rowIdx) => {
      positions[n.id] = {
        x: snapToGrid(48 + col * colSpacing),
        y: snapToGrid(64 + rowIdx * rowSpacing),
      };
    });
  }

  exceptionNodes.forEach((n, idx) => {
    const parentEdge = edges.find((e) => e.target === n.id);
    const parentPos = parentEdge ? positions[parentEdge.source] : undefined;
    positions[n.id] = {
      x: snapToGrid(parentPos ? parentPos.x + 64 : 64 + idx * colSpacing),
      y: snapToGrid(288 + idx * 112),
    };
  });

  return positions;
}

function classifyTraceStatus(status: string): 'ok' | 'waiting' | 'error' | 'compensated' | 'skipped' {
  if (/失败|驳回|异常|error/i.test(status)) return 'error';
  if (/补偿|回滚/i.test(status)) return 'compensated';
  if (/等待|挂起/i.test(status)) return 'waiting';
  if (/跳过/i.test(status)) return 'skipped';
  return 'ok';
}

export function WorkflowCanvas({
  workflow,
  connectors,
  onChange,
  activeRunTrace,
  onClearTrace,
}: WorkflowCanvasProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(workflow.nodes[0]?.id || null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  // Active node pointer drag state
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  // Active canvas background pan state
  const [panning, setPanning] = useState<{
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
    moved: boolean;
  } | null>(null);

  // Active port-to-port wiring state
  const [wiringFrom, setWiringFrom] = useState<{
    sourceId: string;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  const isModuleActive = useIsModuleActive();

  // Exit fullscreen if module becomes hidden while kept alive, and only bind Escape when visible (I4c)
  useEffect(() => {
    if (!isModuleActive && isFullscreen) {
      setIsFullscreen(false);
    }
  }, [isModuleActive, isFullscreen]);

  useEffect(() => {
    if (!isFullscreen || !isModuleActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.isComposing && e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, isModuleActive]);

  // Sync selectedNodeId if workflow switches
  useEffect(() => {
    if (selectedNodeId && !workflow.nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(workflow.nodes[0]?.id || null);
    }
  }, [workflow.id, workflow.nodes, selectedNodeId]);

  const edges = workflow.edges || [];

  const connectorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of connectors) map.set(c.id, c.name);
    return map;
  }, [connectors]);

  const traceNodeMap = useMemo(() => {
    const map = new Map<
      string,
      {
        order: number;
        status: string;
        detail: string;
        durationMs?: number;
        kind: 'ok' | 'waiting' | 'error' | 'compensated' | 'skipped';
      }
    >();
    if (!activeRunTrace) return map;
    activeRunTrace.nodeLogs.forEach((nl, idx) => {
      map.set(nl.nodeId, {
        order: idx + 1,
        status: nl.status,
        detail: nl.detail,
        durationMs: nl.durationMs,
        kind: classifyTraceStatus(nl.status),
      });
    });
    return map;
  }, [activeRunTrace]);

  const traversedEdgeIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeRunTrace || activeRunTrace.nodeLogs.length < 2) return set;
    for (let i = 0; i < activeRunTrace.nodeLogs.length - 1; i += 1) {
      const fromId = activeRunTrace.nodeLogs[i].nodeId;
      const toId = activeRunTrace.nodeLogs[i + 1].nodeId;
      const matching = edges.filter((e) => e.source === fromId && e.target === toId);
      for (const m of matching) set.add(m.id);
    }
    return set;
  }, [activeRunTrace, edges]);

  const autoPositions = useMemo(
    () => computeAutoLayoutPositions(workflow.nodes, edges),
    [workflow.nodes, edges]
  );

  const getNodePos = (node: WorkflowNode) => node.position || autoPositions[node.id] || { x: 48, y: 64 };

  const canvasBounds = useMemo(() => {
    let maxX = 1280;
    let maxY = 620;
    for (const n of workflow.nodes) {
      const p = getNodePos(n);
      if (p.x + NODE_WIDTH + 160 > maxX) maxX = p.x + NODE_WIDTH + 160;
      if (p.y + NODE_HEIGHT + 160 > maxY) maxY = p.y + NODE_HEIGHT + 160;
    }
    return { width: maxX, height: maxY };
  }, [workflow.nodes, autoPositions]);

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const el = canvasRef.current;
    if (!el) return { x: 48, y: 64 };
    const rect = el.getBoundingClientRect();
    return {
      x: (clientX - rect.left + el.scrollLeft) / zoom,
      y: (clientY - rect.top + el.scrollTop) / zoom,
    };
  };

  const addNodeAtPosition = (type: WorkflowNodeType, pos?: { x: number; y: number }) => {
    const fallbackX = snapToGrid(64 + workflow.nodes.length * 64);
    const fallbackY = snapToGrid(64 + (workflow.nodes.length % 3) * 128);
    const node: WorkflowNode = {
      id: `n-${Date.now().toString(36).slice(-4)}`,
      type,
      label: `${NODE_META[type].label}节点`,
      config: defaultConfigForNode(type, workflow, connectors),
      position: pos ? { x: snapToGrid(pos.x), y: snapToGrid(pos.y) } : { x: fallbackX, y: fallbackY },
    };
    onChange({
      ...workflow,
      nodes: [...workflow.nodes, node],
    });
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    setInspectorOpen(true);
  };

  const handlePaletteDragStart = (e: React.DragEvent, type: WorkflowNodeType) => {
    e.dataTransfer.setData('application/haflow-node-type', type);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleCanvasDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/haflow-node-type') as WorkflowNodeType;
    if (!type || !WORKFLOW_NODE_TYPES.includes(type)) return;
    const pt = toCanvasCoords(e.clientX, e.clientY);
    addNodeAtPosition(type, { x: pt.x - NODE_WIDTH / 2, y: pt.y - NODE_HEIGHT / 2 });
  };

  const handleCanvasBackgroundPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const el = canvasRef.current;
    if (!el) return;
    setPanning({
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      moved: false,
    });
  };

  const handleNodePointerDown = (e: React.PointerEvent, node: WorkflowNode) => {
    e.stopPropagation();
    const pt = toCanvasCoords(e.clientX, e.clientY);
    const pos = getNodePos(node);
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    setInspectorOpen(true);
    setDraggingNode({
      id: node.id,
      offsetX: pt.x - pos.x,
      offsetY: pt.y - pos.y,
    });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent) => {
    if (draggingNode) {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      const nextPos = {
        x: snapToGrid(pt.x - draggingNode.offsetX),
        y: snapToGrid(pt.y - draggingNode.offsetY),
      };
      onChange({
        ...workflow,
        nodes: workflow.nodes.map((n) => (n.id === draggingNode.id ? { ...n, position: nextPos } : n)),
      });
      return;
    }
    if (wiringFrom) {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      setWiringFrom((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
      return;
    }
    if (panning && canvasRef.current) {
      const dx = e.clientX - panning.startX;
      const dy = e.clientY - panning.startY;
      if (!panning.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
        setPanning((prev) => (prev ? { ...prev, moved: true } : null));
      }
      canvasRef.current.scrollLeft = panning.scrollLeft - dx;
      canvasRef.current.scrollTop = panning.scrollTop - dy;
    }
  };

  const handleCanvasPointerUp = () => {
    if (draggingNode) setDraggingNode(null);
    if (wiringFrom) setWiringFrom(null);
    if (panning) {
      if (!panning.moved) {
        setSelectedNodeId(null);
        setSelectedEdgeId(null);
      }
      setPanning(null);
    }
  };

  const handleStartWire = (e: React.PointerEvent, node: WorkflowNode) => {
    e.stopPropagation();
    const pos = getNodePos(node);
    const startX = pos.x + NODE_WIDTH;
    const startY = pos.y + NODE_HEIGHT / 2;
    setWiringFrom({
      sourceId: node.id,
      startX,
      startY,
      curX: startX + 24,
      curY: startY,
    });
  };

  const handleCompleteWire = (e: React.PointerEvent, targetNode: WorkflowNode) => {
    if (!wiringFrom) return;
    e.stopPropagation();
    if (wiringFrom.sourceId === targetNode.id) {
      setWiringFrom(null);
      return;
    }
    const sourceNode = workflow.nodes.find((n) => n.id === wiringFrom.sourceId);
    const inferredBranch: WorkflowEdgeBranch =
      targetNode.type === 'exception'
        ? 'on_error'
        : sourceNode?.type === 'condition'
          ? 'true'
          : sourceNode?.type === 'approval'
            ? 'approved'
            : 'default';

    const alreadyExists = edges.some(
      (ed) => ed.source === wiringFrom.sourceId && ed.target === targetNode.id && ed.branch === inferredBranch
    );
    if (!alreadyExists) {
      const nextEdge: WorkflowEdge = {
        id: `e-${Date.now().toString(36).slice(-5)}`,
        source: wiringFrom.sourceId,
        target: targetNode.id,
        branch: inferredBranch,
      };
      onChange({
        ...workflow,
        edges: [...edges, nextEdge],
      });
      setSelectedEdgeId(nextEdge.id);
      setSelectedNodeId(null);
      setInspectorOpen(true);
    }
    setWiringFrom(null);
  };

  const handleAutoLayout = () => {
    const computed = computeAutoLayoutPositions(workflow.nodes, edges);
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((n) => ({ ...n, position: computed[n.id] || getNodePos(n) })),
    });
  };

  const handleFitToView = () => {
    const el = canvasRef.current;
    if (!el || workflow.nodes.length === 0) {
      setZoom(1);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = 0;
    let maxY = 0;
    for (const n of workflow.nodes) {
      const p = getNodePos(n);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_WIDTH);
      maxY = Math.max(maxY, p.y + NODE_HEIGHT);
    }
    const contentW = Math.max(320, maxX - minX + 96);
    const contentH = Math.max(240, maxY - minY + 96);
    const fitZoom = Math.min(el.clientWidth / contentW, el.clientHeight / contentH, 1.1);
    const clamped = Math.max(0.5, Math.min(1.25, Number(fitZoom.toFixed(2))));
    setZoom(clamped);
    requestAnimationFrame(() => {
      if (!canvasRef.current) return;
      canvasRef.current.scrollLeft = Math.max(0, (minX - 32) * clamped);
      canvasRef.current.scrollTop = Math.max(0, (minY - 32) * clamped);
    });
  };

  const updateSelectedNode = (patch: Partial<WorkflowNode>) => {
    if (!selectedNodeId) return;
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n)),
    });
  };

  const updateSelectedNodeConfig = (configPatch: Record<string, unknown>) => {
    if (!selectedNodeId) return;
    onChange({
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === selectedNodeId ? { ...n, config: { ...n.config, ...configPatch } } : n
      ),
    });
  };

  const removeSelectedNode = () => {
    if (!selectedNodeId) return;
    onChange({
      ...workflow,
      nodes: workflow.nodes.filter((n) => n.id !== selectedNodeId),
      edges: edges.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId),
    });
    setSelectedNodeId(null);
  };

  const updateSelectedEdge = (patch: Partial<WorkflowEdge>) => {
    if (!selectedEdgeId) return;
    onChange({
      ...workflow,
      edges: edges.map((e) => (e.id === selectedEdgeId ? { ...e, ...patch } : e)),
    });
  };

  const removeSelectedEdge = () => {
    if (!selectedEdgeId) return;
    onChange({
      ...workflow,
      edges: edges.filter((e) => e.id !== selectedEdgeId),
    });
    setSelectedEdgeId(null);
  };

  const selectedNode = workflow.nodes.find((n) => n.id === selectedNodeId) || null;
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) || null;

  const buildBezierPath = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  };

  const renderConnectorSelectOptions = (currentId: string) => {
    const hasCurrent = currentId && connectors.some((c) => c.id === currentId);
    return (
      <>
        {!hasCurrent && currentId && (
          <option value={currentId}>{currentId}</option>
        )}
        {connectors.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.protocol ? ` · ${c.protocol}` : ''}
          </option>
        ))}
      </>
    );
  };

  const studioContent = (
    <div
      className={
        isFullscreen
          ? 'fixed inset-4 z-50 bg-white border border-slate-300 rounded-lg shadow-2xl flex flex-col overflow-hidden'
          : 'border border-slate-200 rounded-lg bg-white overflow-hidden flex flex-col'
      }
    >
      {/* Top Canvas Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border-b border-slate-200 px-3.5 py-2.5 text-[13px] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          {isFullscreen && (
            <span className="font-semibold text-slate-900 truncate max-w-[260px]">
              {workflow.name}
            </span>
          )}
          <span className="text-slate-600 truncate">
            拖入下方节点组件 · 拖拽空白区域平移画布 · 从节点右侧圆点拖至目标节点连线
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleAutoLayout}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            一键拓扑排布
          </button>
          <button
            type="button"
            onClick={handleFitToView}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            title="自动缩放使全部节点完整可见"
          >
            <Scan className="w-3.5 h-3.5" />
            适应画布
          </button>

          <div className="inline-flex items-center bg-white border border-slate-300 rounded-md overflow-hidden">
            <button
              type="button"
              aria-label="缩小画布"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
              className="p-1.5 text-slate-600 hover:bg-slate-100"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="重置缩放至 100%"
              className="px-2 tabular-nums text-slate-700 font-medium hover:bg-slate-50"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="放大画布"
              onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
              className="p-1.5 text-slate-600 hover:bg-slate-100"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
            title={inspectorOpen ? '收起右侧属性面板以扩大画布' : '展开右侧属性面板'}
          >
            {inspectorOpen ? (
              <>
                <PanelRightClose className="w-3.5 h-3.5" />
                收起属性
              </>
            ) : (
              <>
                <PanelRightOpen className="w-3.5 h-3.5" />
                展开属性
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap ${
              isFullscreen
                ? 'bg-blue-700 text-white hover:bg-blue-800'
                : 'text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100'
            }`}
            title={isFullscreen ? '退出全屏画布 (Esc)' : '全屏展开画布'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5" />
                退出全屏
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                全屏画布
              </>
            )}
          </button>
        </div>
      </div>

      {/* Horizontal Top Draggable Node Palette Strip (gives 100% horizontal space to canvas + inspector) */}
      <div className="flex items-center gap-2 overflow-x-auto bg-white border-b border-slate-200 px-3.5 py-2 shrink-0">
        <span className="text-[13px] font-semibold text-slate-500 whitespace-nowrap shrink-0">
          节点组件：
        </span>
        {WORKFLOW_NODE_TYPES.map((type) => {
          const meta = NODE_META[type];
          const Icon = meta.icon;
          return (
            <div
              key={type}
              draggable
              onDragStart={(e) => handlePaletteDragStart(e, type)}
              onClick={() => addNodeAtPosition(type)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-50/90 hover:bg-blue-50/70 border border-slate-200 hover:border-blue-400 rounded-md cursor-grab active:cursor-grabbing text-[13px] transition-colors select-none whitespace-nowrap shrink-0"
              title="拖拽到画布指定位置，或单击追加节点"
            >
              <Icon className={`w-3.5 h-3.5 shrink-0 ${meta.accent}`} />
              <span className="font-medium text-slate-800">{meta.label}</span>
              <Plus className="w-3 h-3 text-slate-400 shrink-0" />
            </div>
          );
        })}
      </div>

      {/* Live Run Trace Highlight Banner */}
      {activeRunTrace && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-blue-50/90 border-b border-blue-200 px-3.5 py-2 text-[13px] shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-blue-950">
            <span className="font-semibold">运行轨迹高亮：</span>
            <span className="tabular-nums font-semibold">{activeRunTrace.runId}</span>
            {activeRunTrace.isSandbox && (
              <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 font-medium">
                前端沙箱演练
              </span>
            )}
            <span className="font-semibold text-blue-800">[{activeRunTrace.status}]</span>
            <span className="text-slate-600 tabular-nums">
              已高亮 {activeRunTrace.nodeLogs.length} 个经过节点（点击节点可在右侧查看轨迹详情）
            </span>
          </div>
          {onClearTrace && (
            <button
              type="button"
              onClick={onClearTrace}
              className="px-2 py-0.5 text-[13px] font-medium text-blue-800 bg-white border border-blue-200 hover:bg-blue-100 rounded transition-colors"
            >
              清除高亮
            </button>
          )}
        </div>
      )}

      {/* Main Workspace: Expansive Canvas + Collapsible Right Inspector */}
      <div
        className={`flex flex-col lg:flex-row min-h-0 ${
          isFullscreen ? 'flex-1' : 'min-h-[580px] h-[66dvh] max-h-[800px]'
        }`}
      >
        {/* Interactive Drag-and-Drop SVG + Node Canvas */}
        <div
          ref={canvasRef}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={handleCanvasDrop}
          onPointerDown={handleCanvasBackgroundPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onPointerLeave={() => {
            if (panning) setPanning(null);
          }}
          className={`flex-1 min-w-0 min-h-[460px] lg:min-h-0 relative overflow-auto bg-slate-50/70 select-none ${
            panning ? 'cursor-grabbing' : 'cursor-grab'
          }`}
          style={{
            backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
            backgroundSize: `${GRID_SIZE * zoom}px ${GRID_SIZE * zoom}px`,
          }}
        >
          <div
            style={{
              width: canvasBounds.width * zoom,
              height: canvasBounds.height * zoom,
              position: 'relative',
            }}
          >
            <div
              style={{
                width: canvasBounds.width,
                height: canvasBounds.height,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
                position: 'relative',
              }}
            >
              {/* SVG Edges Layer */}
              <svg
                width={canvasBounds.width}
                height={canvasBounds.height}
                className="absolute inset-0 pointer-events-none"
              >
                <defs>
                  {(['default', 'true', 'false', 'approved', 'rejected', 'on_error'] as WorkflowEdgeBranch[]).map(
                    (b) => (
                      <marker
                        key={b}
                        id={`wf-arrow-${b}`}
                        markerWidth="10"
                        markerHeight="10"
                        refX="8"
                        refY="5"
                        orient="auto"
                      >
                        <path d="M 0 1 L 8 5 L 0 9 z" fill={BRANCH_STROKE[b]} />
                      </marker>
                    )
                  )}
                </defs>

                {edges.map((edge) => {
                  const src = workflow.nodes.find((n) => n.id === edge.source);
                  const tgt = workflow.nodes.find((n) => n.id === edge.target);
                  if (!src || !tgt) return null;
                  const sp = getNodePos(src);
                  const tp = getNodePos(tgt);
                  const x1 = sp.x + NODE_WIDTH;
                  const y1 = sp.y + NODE_HEIGHT / 2;
                  const x2 = tp.x;
                  const y2 = tp.y + NODE_HEIGHT / 2;
                  const pathD = buildBezierPath(x1, y1, x2, y2);
                  const midX = (x1 + x2) / 2;
                  const midY = (y1 + y2) / 2 - 10;
                  const isSelected = selectedEdgeId === edge.id;
                  const isTraversed = traversedEdgeIds.has(edge.id);
                  const hasTrace = Boolean(activeRunTrace);
                  const stroke = isSelected
                    ? '#1d4ed8'
                    : isTraversed
                      ? edge.branch === 'on_error'
                        ? '#dc2626'
                        : '#059669'
                      : BRANCH_STROKE[edge.branch] || '#64748b';
                  const edgeOpacity = hasTrace && !isTraversed && !isSelected ? 0.28 : 1;
                  const textLabel = edge.label || (edge.branch === 'default' ? '' : edge.branch);
                  const pillWidth = Math.max(76, Math.min(148, textLabel.length * 10 + 18));

                  return (
                    <g key={edge.id} opacity={edgeOpacity} className="pointer-events-auto cursor-pointer">
                      <path
                        d={pathD}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={16}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEdgeId(edge.id);
                          setSelectedNodeId(null);
                          setInspectorOpen(true);
                        }}
                      />
                      <path
                        d={pathD}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isSelected ? 3 : isTraversed ? 3 : 1.75}
                        strokeDasharray={edge.branch === 'on_error' ? '5 4' : undefined}
                        markerEnd={`url(#wf-arrow-${edge.branch})`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedEdgeId(edge.id);
                          setSelectedNodeId(null);
                          setInspectorOpen(true);
                        }}
                      />
                      {textLabel && (
                        <g
                          transform={`translate(${midX}, ${midY})`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedEdgeId(edge.id);
                            setSelectedNodeId(null);
                            setInspectorOpen(true);
                          }}
                        >
                          <rect
                            x={-pillWidth / 2}
                            y={-10}
                            width={pillWidth}
                            height={20}
                            rx={3}
                            fill="#ffffff"
                            stroke={isSelected ? '#1d4ed8' : '#cbd5e1'}
                            strokeWidth={1}
                          />
                          <text
                            textAnchor="middle"
                            y={4}
                            fontSize={11}
                            fontWeight={600}
                            fill={stroke}
                          >
                            {textLabel.slice(0, 14)}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* Active Wiring Preview Line */}
                {wiringFrom && (
                  <path
                    d={buildBezierPath(wiringFrom.startX, wiringFrom.startY, wiringFrom.curX, wiringFrom.curY)}
                    fill="none"
                    stroke="#1d4ed8"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                )}
              </svg>

              {/* Draggable HTML Node Cards */}
              {workflow.nodes.map((node) => {
                const pos = getNodePos(node);
                const meta = NODE_META[node.type] || NODE_META.action;
                const Icon = meta.icon;
                const isSelected = selectedNodeId === node.id;

                const subline =
                  node.type === 'condition'
                    ? `${String(node.config.field || 'priority')} ${String(node.config.operator || 'eq')} ${
                        Array.isArray(node.config.value)
                          ? node.config.value.join(',')
                          : String(node.config.value ?? '')
                      }`
                    : node.type === 'approval'
                      ? `审批角色: ${String(node.config.approverRole || 'DEPT_LEAD')}`
                      : node.type === 'action'
                        ? `动作: ${String(node.config.actionType || 'create_signal')}`
                        : node.type === 'exception'
                          ? `重试 ${Number(node.config.maxRetries ?? 2)} 次 · ${String(
                              node.config.compensationAction || 'rollback_all'
                            )}`
                          : node.type === 'source'
                            ? `源系统: ${
                                connectorNameById.get(
                                  String(node.config.connectorId || workflow.sourceConnectorId)
                                ) || String(node.config.connectorId || workflow.sourceConnectorId)
                              }`
                            : node.type === 'target'
                              ? `目标: ${
                                  connectorNameById.get(
                                    String(node.config.connectorId || workflow.targetConnectorId)
                                  ) || String(node.config.connectorId || workflow.targetConnectorId)
                                } · ${String(node.config.writebackStatus || '已同步')}`
                              : `坐标 (${pos.x}, ${pos.y})`;

                const traceHit = traceNodeMap.get(node.id);
                const hasTrace = Boolean(activeRunTrace);
                const traceBorderClass = traceHit
                  ? traceHit.kind === 'error'
                    ? 'border-red-500 ring-2 ring-red-200 shadow-md z-20'
                    : traceHit.kind === 'waiting'
                      ? 'border-blue-600 ring-2 ring-blue-200 shadow-md z-20'
                      : traceHit.kind === 'compensated'
                        ? 'border-amber-500 ring-2 ring-amber-200 shadow-md z-20'
                        : 'border-emerald-500 ring-2 ring-emerald-200 shadow-md z-20'
                  : hasTrace
                    ? 'border-slate-200 opacity-50 shadow-none z-10'
                    : 'border-slate-300 hover:border-slate-400 shadow-xs z-10';

                return (
                  <div
                    key={node.id}
                    onPointerDown={(e) => handleNodePointerDown(e, node)}
                    onPointerUp={(e) => {
                      if (wiringFrom) handleCompleteWire(e, node);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: NODE_WIDTH,
                      height: NODE_HEIGHT,
                    }}
                    className={`absolute bg-white rounded-md border transition-[border-color,box-shadow] cursor-move flex flex-col justify-between ${
                      isSelected
                        ? 'border-blue-700 ring-2 ring-blue-200 shadow-md z-30'
                        : traceBorderClass
                    }`}
                  >
                    {/* Live Execution Step Badge */}
                    {traceHit && (
                      <div
                        className={`absolute -top-2.5 right-2 px-1.5 py-0.5 rounded text-[13px] font-semibold shadow-2xs tabular-nums ${
                          traceHit.kind === 'error'
                            ? 'bg-red-600 text-white'
                            : traceHit.kind === 'waiting'
                              ? 'bg-blue-700 text-white'
                              : traceHit.kind === 'compensated'
                                ? 'bg-amber-600 text-white'
                                : 'bg-emerald-600 text-white'
                        }`}
                      >
                        #{traceHit.order} · {traceHit.status}
                      </div>
                    )}

                    {/* Input Port (Left) */}
                    <div
                      onPointerUp={(e) => handleCompleteWire(e, node)}
                      title="输入连线端口"
                      className="absolute -left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-slate-400 hover:border-blue-700 hover:scale-125 transition-transform cursor-crosshair"
                    />

                    {/* Output Port (Right) */}
                    <div
                      onPointerDown={(e) => handleStartWire(e, node)}
                      title="按住拖拽至目标节点创建连线"
                      className="absolute -right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-blue-700 border-2 border-white shadow-xs hover:scale-125 transition-transform cursor-crosshair"
                    />

                    <div
                      className={`px-2.5 py-1.5 rounded-t-[5px] border-b border-slate-200/80 flex items-center justify-between gap-1.5 ${meta.headerBg}`}
                    >
                      <div className={`flex items-center gap-1.5 text-[13px] font-semibold ${meta.accent}`}>
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span>{meta.label}</span>
                      </div>
                      <span className="tabular-nums text-[13px] text-slate-500">{node.id}</span>
                    </div>

                    <div className="px-2.5 py-1.5 flex-1 flex flex-col justify-center min-w-0">
                      <div className="text-[13px] font-semibold text-slate-900 truncate">{node.label}</div>
                      <div className="text-[13px] text-slate-500 truncate tabular-nums">
                        {traceHit ? traceHit.detail : subline}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Quiet Floating Stats Overlay (Bottom-Left) */}
          <div className="sticky bottom-3 left-3 inline-flex items-center gap-2.5 px-3 py-1.5 bg-white/95 border border-slate-200 rounded-md text-[13px] text-slate-600 tabular-nums pointer-events-none ml-3 mb-3">
            <span>节点 {workflow.nodes.length}</span>
            <span aria-hidden="true">·</span>
            <span>连线 {edges.length}</span>
            <span aria-hidden="true">·</span>
            <span>缩放 {Math.round(zoom * 100)}%</span>
          </div>
        </div>

        {/* Collapsible Right Property Inspector */}
        {inspectorOpen && (
          <div className="w-full lg:w-[310px] shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 bg-white p-4 space-y-3 text-[13px] overflow-y-auto">
            {selectedNode ? (
              <>
                <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                  <span className="font-semibold text-slate-900">
                    节点属性 · {NODE_META[selectedNode.type].label}
                  </span>
                  <button
                    type="button"
                    onClick={removeSelectedNode}
                    className="text-slate-500 hover:text-red-600 p-1 rounded hover:bg-red-50 transition-colors"
                    title="删除选中节点"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div>
                  <label className="block text-slate-600 font-medium mb-1">节点名称</label>
                  <input
                    value={selectedNode.label}
                    onChange={(e) => updateSelectedNode({ label: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md focus:border-blue-700 focus:outline-none"
                  />
                </div>

                {activeRunTrace && traceNodeMap.has(selectedNode.id) && (() => {
                  const hit = traceNodeMap.get(selectedNode.id)!;
                  return (
                    <div className="rounded-md border border-blue-200 bg-blue-50/70 p-2.5 space-y-1 text-[13px]">
                      <div className="flex items-center justify-between font-semibold text-blue-950">
                        <span>轨迹节点 #{hit.order}</span>
                        <span>{hit.status}</span>
                      </div>
                      <div className="text-slate-700 leading-relaxed">{hit.detail}</div>
                    </div>
                  );
                })()}

                {selectedNode.type === 'trigger' && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">触发事件类型</label>
                    <input
                      value={String(selectedNode.config.eventType || 'webhook.received')}
                      onChange={(e) => updateSelectedNodeConfig({ eventType: e.target.value })}
                      className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md"
                    />
                  </div>
                )}

                {selectedNode.type === 'source' && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">源系统连接器</label>
                    <select
                      value={String(selectedNode.config.connectorId || workflow.sourceConnectorId)}
                      onChange={(e) => updateSelectedNodeConfig({ connectorId: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                    >
                      {renderConnectorSelectOptions(
                        String(selectedNode.config.connectorId || workflow.sourceConnectorId)
                      )}
                    </select>
                  </div>
                )}

                {selectedNode.type === 'mapping' && (
                  <label className="flex items-center gap-2 text-slate-700 pt-1">
                    <input
                      type="checkbox"
                      checked={selectedNode.config.useConnectorMapping !== false}
                      onChange={(e) => updateSelectedNodeConfig({ useConnectorMapping: e.target.checked })}
                      className="rounded border-slate-300"
                    />
                    <span>复用源系统连接器已配置的字段映射规则</span>
                  </label>
                )}

                {selectedNode.type === 'condition' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">判断字段</label>
                      <input
                        value={String(selectedNode.config.field || '')}
                        onChange={(e) => updateSelectedNodeConfig({ field: e.target.value })}
                        className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">运算符</label>
                      <select
                        value={String(selectedNode.config.operator || 'eq')}
                        onChange={(e) => updateSelectedNodeConfig({ operator: e.target.value })}
                        className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md bg-white"
                      >
                        {['eq', 'neq', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists'].map((op) => (
                          <option key={op} value={op}>
                            {op}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">比较值（in 逗号分隔）</label>
                      <input
                        value={
                          Array.isArray(selectedNode.config.value)
                            ? selectedNode.config.value.join(',')
                            : String(selectedNode.config.value ?? '')
                        }
                        onChange={(e) => {
                          const op = String(selectedNode.config.operator || 'eq');
                          const val =
                            op === 'in' || op === 'not_in'
                              ? e.target.value.split(',').map((s) => s.trim()).filter(Boolean)
                              : e.target.value;
                          updateSelectedNodeConfig({ value: val });
                        }}
                        className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                )}

                {selectedNode.type === 'approval' && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">审批要求角色</label>
                    <select
                      value={String(selectedNode.config.approverRole || 'DEPT_LEAD')}
                      onChange={(e) => updateSelectedNodeConfig({ approverRole: e.target.value })}
                      className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md bg-white"
                    >
                      <option value="DEPT_LEAD">DEPT_LEAD (部门负责人)</option>
                      <option value="EXECUTIVE">EXECUTIVE (企业管理者)</option>
                      <option value="INTEGRATION_ADMIN">INTEGRATION_ADMIN (集成管理员)</option>
                    </select>
                  </div>
                )}

                {selectedNode.type === 'action' && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">执行动作类型</label>
                    <select
                      value={String(selectedNode.config.actionType || 'create_signal')}
                      onChange={(e) => updateSelectedNodeConfig({ actionType: e.target.value })}
                      className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md bg-white"
                    >
                      <option value="create_signal">create_signal (写入收件箱)</option>
                      <option value="send_message">send_message (发送通知)</option>
                      <option value="tag_context">tag_context (标记上下文)</option>
                    </select>
                  </div>
                )}

                {selectedNode.type === 'exception' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">最大重试次数</label>
                      <input
                        type="number"
                        min={0}
                        max={5}
                        value={Number(selectedNode.config.maxRetries ?? 2)}
                        onChange={(e) => updateSelectedNodeConfig({ maxRetries: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">真实补偿策略</label>
                      <select
                        value={String(selectedNode.config.compensationAction || 'rollback_all')}
                        onChange={(e) => updateSelectedNodeConfig({ compensationAction: e.target.value })}
                        className="w-full px-2.5 py-1.5 tabular-nums border border-slate-300 rounded-md bg-white"
                      >
                        <option value="rollback_all">rollback_all (全量回滚)</option>
                        <option value="rollback_signal">rollback_signal (回滚信号)</option>
                        <option value="create_risk_alert">create_risk_alert (风控告警)</option>
                      </select>
                    </div>
                  </div>
                )}

                {selectedNode.type === 'target' && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">目标系统连接器</label>
                      <select
                        value={String(selectedNode.config.connectorId || workflow.targetConnectorId)}
                        onChange={(e) => updateSelectedNodeConfig({ connectorId: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                      >
                        {renderConnectorSelectOptions(
                          String(selectedNode.config.connectorId || workflow.targetConnectorId)
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-600 font-medium mb-1">回写状态值</label>
                      <input
                        value={String(selectedNode.config.writebackStatus || '已同步')}
                        onChange={(e) => updateSelectedNodeConfig({ writebackStatus: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                )}

                <div className="pt-2.5 border-t border-slate-100 text-[13px] text-slate-500 tabular-nums">
                  画布坐标：X={getNodePos(selectedNode).x} · Y={getNodePos(selectedNode).y}
                </div>
              </>
            ) : selectedEdge ? (
              <>
                <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                  <span className="font-semibold text-slate-900">连线分支属性</span>
                  <button
                    type="button"
                    onClick={removeSelectedEdge}
                    className="text-slate-500 hover:text-red-600 p-1 rounded hover:bg-red-50 transition-colors"
                    title="删除选中连线"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="bg-slate-50 rounded-md p-2.5 text-slate-700 space-y-1">
                  <div>起点：{workflow.nodes.find((n) => n.id === selectedEdge.source)?.label || selectedEdge.source}</div>
                  <div>终点：{workflow.nodes.find((n) => n.id === selectedEdge.target)?.label || selectedEdge.target}</div>
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">路由分支类型</label>
                  <select
                    value={selectedEdge.branch}
                    onChange={(e) => updateSelectedEdge({ branch: e.target.value as WorkflowEdgeBranch })}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                  >
                    {(Object.keys(BRANCH_LABELS) as WorkflowEdgeBranch[]).map((b) => (
                      <option key={b} value={b}>
                        {BRANCH_LABELS[b]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 font-medium mb-1">连线显示标签（可选）</label>
                  <input
                    value={selectedEdge.label || ''}
                    onChange={(e) => updateSelectedEdge({ label: e.target.value || undefined })}
                    placeholder="例如：高优直通 / 失败补偿"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                  />
                </div>
              </>
            ) : (
              <div className="space-y-2.5 text-slate-600">
                <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-blue-700" />
                  画布属性检查器
                </div>
                <p className="leading-relaxed">
                  单击画布上的任意<strong>节点</strong>或<strong>连线</strong>即可在此编辑参数与分支条件；可随时点击顶部「收起属性」或「全屏画布」获得更大操作视野。
                </p>
                <div className="pt-2 border-t border-slate-100 tabular-nums space-y-1 text-slate-500">
                  <div>当前节点数：{workflow.nodes.length}</div>
                  <div>当前连线数：{edges.length}</div>
                  <div>可选系统数：{connectors.length}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (isFullscreen) {
    return (
      <>
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setIsFullscreen(false)}
        />
        {studioContent}
      </>
    );
  }

  return studioContent;
}
