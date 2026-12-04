import { Bot } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { ApprovalTargetKind } from '../../types/domain';
import { PersonalApprovalAgentPanel } from './PersonalApprovalAgentPanel';

export function PersonalApprovalAgentView() {
  const navigate = useAppStore((s) => s.navigate);

  const handleInspectTarget = (
    _targetKey: string,
    targetKind: ApprovalTargetKind,
    targetId: string
  ) => {
    if (targetKind === 'work_acceptance') {
      navigate('workitems', { workItemId: targetId });
    } else if (targetKind === 'discovery') {
      navigate('discovery', { discoveryId: targetId });
    } else if (targetKind === 'agent_step') {
      navigate('agents', { executionId: targetId });
    } else {
      navigate('integrations');
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5 text-[#21569E] shrink-0" />
          <h1 className="text-xl font-bold tracking-tight text-[#0D306F]">我的审批代理</h1>
        </div>
        <p className="text-[13px] text-[#465B78]">
          按你的审批习惯与个人规则库自动将跨系统待办归类为「建议通过 / 建议退回 / 必须亲审」，支持一键批量签批与批复沉淀新规则
        </p>
      </div>

      <section className="bg-white border border-[#DCE5F2] rounded-xl p-5">
        <PersonalApprovalAgentPanel onInspectTarget={handleInspectTarget} />
      </section>
    </div>
  );
}
