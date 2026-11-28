import {
  AlertOctagon,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Circle,
  Clock,
  Eye,
  PauseCircle,
  PlayCircle,
  XCircle,
} from 'lucide-react';
import { Agent, Priority, SignalStatus, User, WorkItemStatus } from '../../types/domain';

export function PriorityText({ priority }: { priority: Priority }) {
  const map: Record<Priority, { label: string; cls: string }> = {
    P0: { label: 'P0 紧急', cls: 'text-red-700 font-semibold' },
    P1: { label: 'P1 高优', cls: 'text-amber-700 font-semibold' },
    P2: { label: 'P2 常规', cls: 'text-slate-600 font-medium' },
    P3: { label: 'P3 低优', cls: 'text-slate-500 font-normal' },
  };
  const cfg = map[priority];
  return <span className={`tabular-nums text-[13px] whitespace-nowrap shrink-0 ${cfg.cls}`}>{cfg.label}</span>;
}

export function WorkItemStatusText({ status }: { status: WorkItemStatus }) {
  const map: Record<WorkItemStatus, { icon: typeof Circle; cls: string }> = {
    待确认: { icon: Circle, cls: 'text-slate-600' },
    待开始: { icon: Clock, cls: 'text-slate-600' },
    进行中: { icon: PlayCircle, cls: 'text-blue-700 font-medium' },
    等待协作: { icon: PauseCircle, cls: 'text-amber-700 font-medium' },
    阻塞: { icon: AlertOctagon, cls: 'text-red-700 font-semibold' },
    待验收: { icon: Eye, cls: 'text-blue-800 font-medium' },
    已完成: { icon: CheckCircle2, cls: 'text-emerald-700 font-medium' },
    已取消: { icon: XCircle, cls: 'text-slate-500 line-through' },
  };
  const { icon: Icon, cls } = map[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap shrink-0 ${cls}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{status}</span>
    </span>
  );
}

export function SignalStatusText({ status }: { status: SignalStatus }) {
  const map: Record<SignalStatus, { icon: typeof Circle; cls: string }> = {
    '待 AI 处理': { icon: Clock, cls: 'text-blue-700 font-medium' },
    待人工确认: { icon: AlertTriangle, cls: 'text-amber-700 font-medium' },
    已转化为任务: { icon: CheckCircle2, cls: 'text-emerald-700 font-medium' },
    已关联现有任务: { icon: CheckCircle2, cls: 'text-slate-600' },
    已忽略: { icon: XCircle, cls: 'text-slate-500' },
    处理失败: { icon: AlertOctagon, cls: 'text-red-700 font-semibold' },
  };
  const { icon: Icon, cls } = map[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap shrink-0 ${cls}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{status}</span>
    </span>
  );
}

export function AssigneeDisplay({
  assigneeType,
  assigneeId,
  users,
  agents,
}: {
  assigneeType: 'human' | 'agent';
  assigneeId: string;
  users: User[];
  agents: Agent[];
}) {
  if (assigneeType === 'agent') {
    const agent = agents.find((a) => a.id === assigneeId);
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] text-blue-700 font-medium whitespace-nowrap">
        <Bot className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate max-w-[140px]">{agent?.name.split(' · ')[0] || assigneeId} (Agent)</span>
      </span>
    );
  }
  const user = users.find((u) => u.id === assigneeId);
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-slate-700 whitespace-nowrap">
      <span
        className="w-6 h-6 rounded text-[13px] font-semibold text-white inline-flex items-center justify-center shrink-0"
        style={{ backgroundColor: user?.avatarColor || '#475569' }}
      >
        {user?.initials || '?'}
      </span>
      <span className="truncate max-w-[110px]">{user?.name || assigneeId}</span>
    </span>
  );
}

export const PriorityBadge = PriorityText;
export const StatusBadge = WorkItemStatusText;
export const SignalStatusBadge = SignalStatusText;

export function SourceBadge({ source }: { source: string }) {
  return (
    <span className="text-[13px] font-medium text-slate-600 whitespace-nowrap shrink-0">
      [{source}]
    </span>
  );
}

export function AgentStatusBadge({ status }: { status: Agent['status'] }) {
  const cls =
    status === '运行中'
      ? 'text-blue-700 font-semibold'
      : status === '异常'
        ? 'text-red-700 font-semibold'
        : status === '等待审批'
          ? 'text-amber-700 font-medium'
          : 'text-slate-600';
  return <span className={`text-[13px] whitespace-nowrap shrink-0 ${cls}`}>{status}</span>;
}

export function SeverityBadge({ severity }: { severity: '高' | '中' | '低' }) {
  const cls =
    severity === '高'
      ? 'text-red-700 font-semibold'
      : severity === '中'
        ? 'text-amber-700 font-semibold'
        : 'text-slate-600 font-medium';
  return <span className={`text-[13px] whitespace-nowrap shrink-0 ${cls}`}>{severity}风险</span>;
}

