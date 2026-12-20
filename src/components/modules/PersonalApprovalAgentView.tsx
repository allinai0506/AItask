import { Bot, LineChart } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { ApprovalTargetKind } from '../../types/domain';
import { EmbedPreReviewLedgerPanel } from './EmbedPreReviewLedgerPanel';
import { PersonalApprovalAgentPanel } from './PersonalApprovalAgentPanel';

export function PersonalApprovalAgentView() {
  const navigate = useAppStore((s) => s.navigate);
  const [activeTab, setActiveTab] = useState<'agent' | 'ledger'>('agent');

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
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Bot className="w-5 h-5 text-[#21569E] shrink-0" />
            <h1 className="text-xl font-bold tracking-tight text-[#0D306F]">我的审批代理</h1>
          </div>
          <p className="text-[13px] text-[#465B78]">
            按你的审批习惯与个人规则库自动将跨系统待办归类为「建议通过 / 建议退回 / 必须亲审」，并持续追踪嵌入副驾预审 ROI 与采纳闭环
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-[#DCE5F2] bg-[#F4F7FB] p-0.5 text-[12.5px] shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('agent')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
              activeTab === 'agent' ? 'bg-white text-[#0D306F] shadow-2xs' : 'text-[#465B78] hover:text-[#0D306F]'
            }`}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>我的审批代理</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
              activeTab === 'ledger' ? 'bg-white text-[#0D306F] shadow-2xs' : 'text-[#465B78] hover:text-[#0D306F]'
            }`}
          >
            <LineChart className="w-3.5 h-3.5" />
            <span>副驾预审台账与 ROI</span>
          </button>
          <a
            href="/e9-forms"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md font-medium text-[#21569E] hover:bg-white/70 transition-colors"
          >
            <span>E9 真实表单</span>
          </a>
        </div>
      </div>

      <section className="bg-white border border-[#DCE5F2] rounded-xl p-5">
        {activeTab === 'agent' ? (
          <PersonalApprovalAgentPanel onInspectTarget={handleInspectTarget} />
        ) : (
          <EmbedPreReviewLedgerPanel />
        )}
      </section>
    </div>
  );
}
