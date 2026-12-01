import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  GitBranch,
  Layers,
  Loader2,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { useMemo } from 'react';
import type { ExecutionPlanNode, ExecutionStep, ExecutionStepStatus } from '../../types/domain';

interface DagGraphNode {
  id: string;
  keyId: string;
  title: string;
  mode: 'serial' | 'parallel' | 'conditional';
  toolName?: string;
  prerequisites: string[];
  conditionExpr?: string;
  status?: ExecutionStepStatus;
  durationMs?: number;
  evidenceId?: string;
  requiresApproval?: boolean;
  topoLevel?: number;
  subtitle?: string;
}

interface TaskDagGraphProps {
  mode: 'plan' | 'execution';
  planNodes?: ExecutionPlanNode[];
  steps?: ExecutionStep[];
  selectedId?: string | null;
  onSelectNode?: (id: string) => void;
  compact?: boolean;
  title?: string;
}

const NODE_W = 216;
const NODE_H = 88;
const COL_GAP = 64;
const ROW_GAP = 28;
const PAD_X = 24;
const PAD_Y = 24;

function computeLevels(nodes: DagGraphNode[]): Map<string, number> {
  const idSet = new Set(nodes.map((n) => n.id));
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const levelMap = new Map<string, number>();

  for (const n of nodes) {
    incoming.set(n.id, 0);
    outgoing.set(n.id, []);
  }

  for (const n of nodes) {
    for (const pre of n.prerequisites) {
      if (idSet.has(pre) && pre !== n.id) {
        incoming.set(n.id, (incoming.get(n.id) || 0) + 1);
        outgoing.get(pre)!.push(n.id);
      }
    }
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((incoming.get(n.id) || 0) === 0) {
      levelMap.set(n.id, typeof n.topoLevel === 'number' ? n.topoLevel : 0);
      queue.push(n.id);
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLvl = levelMap.get(cur) || 0;
    for (const next of outgoing.get(cur) || []) {
      const prev = levelMap.get(next);
      if (prev === undefined || curLvl + 1 > prev) {
        levelMap.set(next, curLvl + 1);
      }
      const rem = (incoming.get(next) || 1) - 1;
      incoming.set(next, rem);
      if (rem === 0) queue.push(next);
    }
  }

  // Fallback for any disconnected/cyclic nodes
  nodes.forEach((n, idx) => {
    if (!levelMap.has(n.id)) {
      levelMap.set(n.id, typeof n.topoLevel === 'number' ? n.topoLevel : idx);
    }
  });

  return levelMap;
}

function getStatusVisual(status?: ExecutionStepStatus) {
  switch (status) {
    case '已完成':
      return {
        border: 'border-emerald-500',
        bg: 'bg-emerald-50/75',
        headerBg: 'bg-emerald-100/80 text-emerald-900',
        edgeColor: '#059669',
        icon: CheckCircle2,
      };
    case '执行中':
      return {
        border: 'border-blue-600 ring-2 ring-blue-100',
        bg: 'bg-blue-50/80',
        headerBg: 'bg-blue-100 text-blue-900',
        edgeColor: '#1d4ed8',
        icon: Loader2,
      };
    case '待审批':
    case '等待执行器':
      return {
        border: 'border-amber-500 ring-2 ring-amber-100',
        bg: 'bg-amber-50/80',
        headerBg: 'bg-amber-100 text-amber-900',
        edgeColor: '#d97706',
        icon: ShieldAlert,
      };
    case '失败':
    case '已阻断':
      return {
        border: 'border-red-500 ring-2 ring-red-100',
        bg: 'bg-red-50/80',
        headerBg: 'bg-red-100 text-red-900',
        edgeColor: '#dc2626',
        icon: AlertTriangle,
      };
    case '已跳过':
      return {
        border: 'border-slate-300 border-dashed',
        bg: 'bg-slate-50/80 opacity-75',
        headerBg: 'bg-slate-100 text-slate-600',
        edgeColor: '#94a3b8',
        icon: Clock,
      };
    default:
      return {
        border: 'border-slate-300',
        bg: 'bg-white',
        headerBg: 'bg-slate-100/90 text-slate-700',
        edgeColor: '#64748b',
        icon: Clock,
      };
  }
}

const MODE_LABELS: Record<'serial' | 'parallel' | 'conditional', string> = {
  serial: '串行',
  parallel: '并行',
  conditional: '条件',
};

export function TaskDagGraph({
  mode,
  planNodes,
  steps,
  selectedId,
  onSelectNode,
  compact = false,
  title,
}: TaskDagGraphProps) {
  const nodes: DagGraphNode[] = useMemo(() => {
    if (mode === 'plan' && planNodes) {
      return planNodes.map((n) => ({
        id: n.id,
        keyId: n.id,
        title: n.title,
        mode: n.executionMode || 'serial',
        toolName: n.toolName,
        prerequisites: n.prerequisites || [],
        conditionExpr: n.conditionExpr,
        requiresApproval: Boolean(n.requiresApproval || n.isHighRisk),
        subtitle: n.objective,
      }));
    }
    if (mode === 'execution' && steps) {
      // Build lookup so step.dependsOnStepIds can reference either step.id or planNodeId
      const byStepId = new Map(steps.map((s) => [s.id, s.planNodeId || s.id]));
      return steps.map((st, idx) => {
        const canonicalId = st.planNodeId || st.id;
        const explicitDeps = (st.dependsOnStepIds || []).map((d) => byStepId.get(d) || d);
        const inferredDeps =
          explicitDeps.length > 0
            ? explicitDeps
            : idx > 0 && st.executionMode !== 'parallel'
              ? [steps[idx - 1].planNodeId || steps[idx - 1].id]
              : [];
        return {
          id: canonicalId,
          keyId: st.id,
          title: st.title,
          mode: st.executionMode || 'serial',
          toolName: st.toolName,
          prerequisites: inferredDeps,
          conditionExpr: st.conditionExpr,
          status: st.status,
          durationMs: st.durationMs,
          evidenceId: st.evidenceId,
          requiresApproval: Boolean(st.requiresApproval || st.isHighRisk),
          topoLevel: st.topoLevel,
          subtitle: st.logDetail,
        };
      });
    }
    return [];
  }, [mode, planNodes, steps]);

  const layout = useMemo(() => {
    if (nodes.length === 0) {
      return { positions: new Map<string, { x: number; y: number }>(), width: 420, height: 140, edges: [] as Array<{ from: string; to: string; color: string; dashed: boolean }> };
    }
    const levelMap = computeLevels(nodes);
    const cols = new Map<number, DagGraphNode[]>();
    for (const n of nodes) {
      const lvl = levelMap.get(n.id) || 0;
      const list = cols.get(lvl) || [];
      list.push(n);
      cols.set(lvl, list);
    }

    const sortedLevels = Array.from(cols.keys()).sort((a, b) => a - b);
    let maxRows = 1;
    sortedLevels.forEach((lvl) => {
      maxRows = Math.max(maxRows, (cols.get(lvl) || []).length);
    });

    const nodeH = compact ? 76 : NODE_H;
    const totalHeight = PAD_Y * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * ROW_GAP;
    const totalWidth = PAD_X * 2 + sortedLevels.length * NODE_W + Math.max(0, sortedLevels.length - 1) * COL_GAP;

    const positions = new Map<string, { x: number; y: number }>();
    sortedLevels.forEach((lvl, colIdx) => {
      const list = cols.get(lvl) || [];
      const colHeight = list.length * nodeH + Math.max(0, list.length - 1) * ROW_GAP;
      const offsetY = Math.max(PAD_Y, Math.round((totalHeight - colHeight) / 2));
      list.forEach((n, rowIdx) => {
        positions.set(n.id, {
          x: PAD_X + colIdx * (NODE_W + COL_GAP),
          y: offsetY + rowIdx * (nodeH + ROW_GAP),
        });
      });
    });

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const edges: Array<{ from: string; to: string; color: string; dashed: boolean }> = [];
    for (const n of nodes) {
      for (const pre of n.prerequisites) {
        if (!positions.has(pre)) continue;
        const srcNode = nodeById.get(pre);
        const visual = mode === 'execution' ? getStatusVisual(n.status) : null;
        const color =
          mode === 'execution'
            ? srcNode?.status === '已完成' && n.status === '已完成'
              ? '#059669'
              : n.status === '执行中'
                ? '#1d4ed8'
                : n.status === '失败' || n.status === '已阻断'
                  ? '#dc2626'
                  : visual?.edgeColor || '#94a3b8'
            : n.mode === 'conditional'
              ? '#d97706'
              : n.mode === 'parallel'
                ? '#2563eb'
                : '#64748b';
        edges.push({
          from: pre,
          to: n.id,
          color,
          dashed: n.mode === 'conditional' || n.status === '已跳过',
        });
      }
    }

    return { positions, width: Math.max(460, totalWidth), height: Math.max(132, totalHeight), edges };
  }, [nodes, mode, compact]);

  if (nodes.length === 0) return null;

  const nodeH = compact ? 76 : NODE_H;

  return (
    <div className="border border-slate-200 rounded-lg bg-slate-50/70 overflow-hidden">
      <div className="px-3.5 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[13px]">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
          <GitBranch className="w-3.5 h-3.5 text-blue-700" />
          <span>{title || (mode === 'plan' ? '任务 DAG 拓扑预览图（实时联动编辑）' : '任务执行 DAG 实时拓扑轨迹')}</span>
          <span className="font-normal text-slate-500 tabular-nums">· {nodes.length} 个节点</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-slate-600">
          {mode === 'execution' ? (
            <>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> 已完成
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-blue-600" /> 执行中
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-amber-500" /> 待审批/等待执行器
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-red-500" /> 失败/阻断
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1">
                <Layers className="w-3 h-3 text-slate-600" /> 串行/并行按拓扑层级自动排布
              </span>
              <span className="inline-flex items-center gap-1 text-amber-700">
                <ShieldAlert className="w-3 h-3" /> 虚线为条件分支
              </span>
            </>
          )}
        </div>
      </div>

      <div
        className="overflow-x-auto relative"
        style={{
          backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
          backgroundSize: '16px 16px',
        }}
      >
        <div style={{ width: layout.width, height: layout.height, position: 'relative' }}>
          <svg
            width={layout.width}
            height={layout.height}
            className="absolute inset-0 pointer-events-none"
          >
            <defs>
              {['#059669', '#1d4ed8', '#2563eb', '#d97706', '#dc2626', '#64748b', '#94a3b8'].map((hex) => (
                <marker
                  key={hex}
                  id={`dag-arr-${hex.slice(1)}`}
                  markerWidth="9"
                  markerHeight="9"
                  refX="7"
                  refY="4.5"
                  orient="auto"
                >
                  <path d="M 0 1 L 7 4.5 L 0 8 z" fill={hex} />
                </marker>
              ))}
            </defs>

            {layout.edges.map((e, i) => {
              const p1 = layout.positions.get(e.from);
              const p2 = layout.positions.get(e.to);
              if (!p1 || !p2) return null;
              const x1 = p1.x + NODE_W;
              const y1 = p1.y + nodeH / 2;
              const x2 = p2.x;
              const y2 = p2.y + nodeH / 2;
              const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
              const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
              return (
                <path
                  key={`${e.from}-${e.to}-${i}`}
                  d={d}
                  fill="none"
                  stroke={e.color}
                  strokeWidth={2}
                  strokeDasharray={e.dashed ? '5 4' : undefined}
                  markerEnd={`url(#dag-arr-${e.color.slice(1)})`}
                />
              );
            })}
          </svg>

          {nodes.map((node) => {
            const pos = layout.positions.get(node.id);
            if (!pos) return null;
            const visual = mode === 'execution' ? getStatusVisual(node.status) : null;
            const StatusIcon = visual?.icon;
            const isSelected = selectedId === node.keyId || selectedId === node.id;

            return (
              <button
                key={node.keyId}
                type="button"
                onClick={() => onSelectNode?.(node.keyId)}
                style={{
                  left: pos.x,
                  top: pos.y,
                  width: NODE_W,
                  height: nodeH,
                }}
                className={`absolute text-left rounded-md border transition-[border-color,box-shadow] flex flex-col justify-between overflow-hidden ${
                  mode === 'execution'
                    ? `${visual!.bg} ${visual!.border}`
                    : node.requiresApproval
                      ? 'bg-amber-50/40 border-amber-300 hover:border-amber-500'
                      : 'bg-white border-slate-300 hover:border-blue-500'
                } ${isSelected ? 'ring-2 ring-blue-600 shadow-md z-20' : 'shadow-2xs z-10'}`}
              >
                <div
                  className={`px-2 py-1 text-[13px] font-semibold flex items-center justify-between gap-1 border-b border-slate-200/70 ${
                    mode === 'execution'
                      ? visual!.headerBg
                      : node.mode === 'parallel'
                        ? 'bg-blue-50 text-blue-800'
                        : node.mode === 'conditional'
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  <span className="inline-flex items-center gap-1 truncate">
                    {StatusIcon && (
                      <StatusIcon
                        className={`w-3 h-3 shrink-0 ${node.status === '执行中' ? 'animate-spin' : ''}`}
                      />
                    )}
                    <span className="tabular-nums">{node.id}</span>
                    <span>· {MODE_LABELS[node.mode]}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {mode === 'execution'
                      ? node.status
                      : node.requiresApproval
                        ? '需审批'
                        : '就绪'}
                  </span>
                </div>

                <div className="px-2.5 py-1.5 flex-1 flex flex-col justify-between min-w-0">
                  <div className="text-[13px] font-semibold text-slate-900 truncate" title={node.title}>
                    {node.title}
                  </div>
                  <div className="flex items-center justify-between gap-1 text-[13px] text-slate-500">
                    <span className="inline-flex items-center gap-1 truncate tabular-nums">
                      <Wrench className="w-2.5 h-2.5 shrink-0 text-slate-400" />
                      <span className="truncate">{node.toolName || '未绑定工具'}</span>
                    </span>
                    {mode === 'execution' && typeof node.durationMs === 'number' && node.durationMs > 0 && (
                      <span className="shrink-0 tabular-nums text-slate-500">{node.durationMs}ms</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
