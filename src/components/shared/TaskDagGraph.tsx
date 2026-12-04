import { AlertTriangle, CheckCircle2, Clock, Loader2, ShieldAlert } from 'lucide-react';
import { useMemo } from 'react';
import type { ExecutionPlanNode, ExecutionStep, ExecutionStepStatus } from '../../types/domain';

interface TaskDagGraphProps {
  mode?: 'plan' | 'execution';
  planNodes?: ExecutionPlanNode[];
  steps?: ExecutionStep[];
  selectedId?: string | null;
  onSelectNode?: (id: string) => void;
  compact?: boolean;
  title?: string;
}

const NODE_W = 200;
const NODE_H = 74;
const COL_GAP = 48;
const ROW_GAP = 20;

function statusVisual(status?: ExecutionStepStatus) {
  if (status === '已完成') return { border: 'border-emerald-500 bg-emerald-50/70', stroke: '#059669', Icon: CheckCircle2 };
  if (status === '执行中') return { border: 'border-blue-600 bg-blue-50/70', stroke: '#1d4ed8', Icon: Loader2 };
  if (status === '待审批' || status === '等待执行器') return { border: 'border-amber-500 bg-amber-50/70', stroke: '#d97706', Icon: ShieldAlert };
  if (status === '失败' || status === '已阻断') return { border: 'border-rose-500 bg-rose-50/70', stroke: '#dc2626', Icon: AlertTriangle };
  return { border: 'border-slate-300 bg-white', stroke: '#64748b', Icon: Clock };
}

export function TaskDagGraph({ mode = 'execution', planNodes, steps, selectedId, onSelectNode, title }: TaskDagGraphProps) {
  const nodes = useMemo(() => {
    if (mode === 'plan' && planNodes) {
      return planNodes.map((n, idx) => ({
        id: n.id, title: n.title, mode: n.executionMode || 'serial',
        prerequisites: n.prerequisites || [], status: undefined as ExecutionStepStatus | undefined, topoLevel: idx,
      }));
    }
    return (steps || []).map((s, idx) => ({
      id: s.planNodeId || s.id, keyId: s.id, title: s.title, mode: s.executionMode || 'serial',
      prerequisites: s.dependsOnStepIds || [], status: s.status, topoLevel: typeof s.topoLevel === 'number' ? s.topoLevel : idx,
    }));
  }, [mode, planNodes, steps]);

  const layout = useMemo(() => {
    const cols = new Map<number, typeof nodes>();
    nodes.forEach((n, idx) => {
      const col = n.prerequisites.length === 0 ? 0 : Math.min(idx, Math.max(1, n.topoLevel));
      cols.set(col, [...(cols.get(col) || []), n]);
    });
    const pos: Record<string, { x: number; y: number }> = {};
    let maxW = 500;
    let maxH = 140;
    for (const [c, list] of cols.entries()) {
      list.forEach((n, r) => {
        const x = 16 + c * (NODE_W + COL_GAP);
        const y = 16 + r * (NODE_H + ROW_GAP);
        pos[n.id] = { x, y };
        maxW = Math.max(maxW, x + NODE_W + 24);
        maxH = Math.max(maxH, y + NODE_H + 24);
      });
    }
    return { pos, maxW, maxH };
  }, [nodes]);

  if (nodes.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {title && <div className="text-xs font-semibold text-slate-700">{title}</div>}
      <div className="border border-slate-200 rounded-md bg-slate-50/70 overflow-auto">
        <div className="relative" style={{ width: layout.maxW, height: layout.maxH }}>
          <svg className="absolute inset-0 pointer-events-none" width={layout.maxW} height={layout.maxH}>
            {nodes.flatMap((n) =>
              n.prerequisites.map((pre) => {
                const s = layout.pos[pre];
                const t = layout.pos[n.id];
                if (!s || !t) return null;
                const x1 = s.x + NODE_W;
                const y1 = s.y + NODE_H / 2;
                const x2 = t.x;
                const y2 = t.y + NODE_H / 2;
                const mx = (x1 + x2) / 2;
                return <path key={`${pre}-${n.id}`} d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`} fill="none" stroke={statusVisual(n.status).stroke} strokeWidth={1.8} />;
              })
            )}
          </svg>
          {nodes.map((n) => {
            const p = layout.pos[n.id];
            const vis = statusVisual(n.status);
            const Icon = vis.Icon;
            return (
              <div
                key={n.id}
                onClick={() => onSelectNode?.(n.id)}
                style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H }}
                className={`absolute rounded-md border p-2.5 flex flex-col justify-between ${vis.border} ${selectedId === n.id ? 'ring-2 ring-blue-400' : ''} ${onSelectNode ? 'cursor-pointer' : ''}`}
              >
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span className="flex items-center gap-1"><Icon className="w-3 h-3" /> {n.status || n.mode}</span>
                  <span>{n.id}</span>
                </div>
                <div className="text-xs font-medium text-slate-900 line-clamp-2">{n.title}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
