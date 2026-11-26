import { X } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Priority, WorkItem } from '../../types/domain';

export function CreateWorkItemModal({
  open,
  defaultProjectId,
  onClose,
}: {
  open: boolean;
  defaultProjectId?: string | null;
  onClose: () => void;
}) {
  const { users, agents, projects, currentUserId, createWorkItem, navigate } = useAppStore();
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [ownerId, setOwnerId] = useState(currentUserId);
  const [assigneeType, setAssigneeType] = useState<'human' | 'agent'>('human');
  const [assigneeId, setAssigneeId] = useState(currentUserId);
  const [dueDate, setDueDate] = useState('2026-12-02');
  const [priority, setPriority] = useState<Priority>('P1');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [projectId, setProjectId] = useState<string>(defaultProjectId || '');
  const [complexity, setComplexity] = useState<WorkItem['complexity']>('中');

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !objective.trim()) return;
    const created = createWorkItem({
      title: title.trim(),
      objective: objective.trim(),
      ownerId,
      assigneeType,
      assigneeId,
      dueDate,
      priority,
      acceptanceCriteria: acceptanceCriteria.trim() || '按期完成交付并经负责人验收通过。',
      projectId: projectId || null,
      complexity,
      effortPoints: complexity === '高' ? 8 : complexity === '中' ? 5 : 3,
    });
    setTitle('');
    setObjective('');
    setAcceptanceCriteria('');
    onClose();
    navigate('workitems', { workItemId: created.id });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">新建正式工作事项 (WorkItem)</h2>
            <p className="text-xs text-slate-500 mt-0.5">请明确目标、责任主体、截止时间与可核验交付标准</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">任务标题 *</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：补齐华东大客户 ERP 对账冲红字段映射"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">预期工作目标 *</label>
            <textarea
              required
              rows={2}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="说明该工作事项要达成的具体业务结果..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">责任负责人（人）</label>
              <select
                value={ownerId}
                onChange={(e) => setOwnerId(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} · {u.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">执行者类型</label>
              <div className="flex border border-slate-300 rounded-md overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeType('human');
                    setAssigneeId(ownerId);
                  }}
                  className={`flex-1 py-2 text-xs font-medium ${assigneeType === 'human' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'}`}
                >
                  企业成员
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeType('agent');
                    setAssigneeId('agt-exec');
                  }}
                  className={`flex-1 py-2 text-xs font-medium ${assigneeType === 'agent' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600'}`}
                >
                  AI Agent
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                具体执行者（{assigneeType === 'agent' ? 'Agent' : '人员'}）
              </label>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {assigneeType === 'human'
                  ? users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.title})
                      </option>
                    ))
                  : agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">关联项目</label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">暂不关联项目</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">截止时间</label>
              <input
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">优先级</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="P0">P0 紧急</option>
                <option value="P1">P1 高优</option>
                <option value="P2">P2 常规</option>
                <option value="P3">P3 低优</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">复杂度</label>
              <select
                value={complexity}
                onChange={(e) => setComplexity(e.target.value as WorkItem['complexity'])}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="低">低 (3pt)</option>
                <option value="中">中 (5pt)</option>
                <option value="高">高 (8pt)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">交付验收标准</label>
            <textarea
              rows={2}
              value={acceptanceCriteria}
              onChange={(e) => setAcceptanceCriteria(e.target.value)}
              placeholder="明确可验证的验收条件（例如：压测 P99 ≤ 2s、12 家客户核对零差异）"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-md border border-slate-200 hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
            >
              创建工作事项
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
