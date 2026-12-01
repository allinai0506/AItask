import { AlertCircle, CheckCircle2, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { AssigneeRecommendationResult, Priority, WorkItem } from '../../types/domain';
import { NativeDialog } from './NativeDialog';

export function CreateWorkItemModal({
  open,
  defaultProjectId,
  onClose,
}: {
  open: boolean;
  defaultProjectId?: string | null;
  onClose: () => void;
}) {
  const { users, agents, projects, createWorkItem, recommendAssigneesByDraft, navigate } = useAppStore();
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [assigneeType, setAssigneeType] = useState<'human' | 'agent'>('human');
  const [assigneeId, setAssigneeId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState<string>('');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [projectId, setProjectId] = useState<string>(defaultProjectId || '');
  const [complexity, setComplexity] = useState<WorkItem['complexity']>('中');
  const [requiredSkillsText, setRequiredSkillsText] = useState('');
  const [recommendation, setRecommendation] = useState<AssigneeRecommendationResult | null>(null);
  const [matchingBusy, setMatchingBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setProjectId(defaultProjectId || '');
    }
  }, [open, defaultProjectId]);

  if (!open) return null;

  const missingElements: string[] = [];
  if (!objective.trim()) missingElements.push('1.目标');
  if (!ownerId) missingElements.push('2.责任人');
  if (!startDate) missingElements.push('3.开始时间');
  if (!dueDate) missingElements.push('4.截止时间');
  if (!priority) missingElements.push('5.优先级');
  if (!acceptanceCriteria.trim()) missingElements.push('6.交付标准');
  if (!projectId) missingElements.push('7.关联项目');

  const dateInvalid = Boolean(startDate && dueDate && startDate > dueDate);
  const canCreateFormal = Boolean(title.trim()) && missingElements.length === 0 && !dateInvalid;

  const resetForm = () => {
    setTitle('');
    setObjective('');
    setOwnerId('');
    setAssigneeType('human');
    setAssigneeId('');
    setStartDate('');
    setDueDate('');
    setPriority('');
    setAcceptanceCriteria('');
    setProjectId(defaultProjectId || '');
    setRequiredSkillsText('');
    setRecommendation(null);
  };

  const handleSmartRecommend = async () => {
    setMatchingBusy(true);
    try {
      const skills = requiredSkillsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await recommendAssigneesByDraft({
        title,
        objective,
        requiredSkills: skills.length ? skills : undefined,
        projectId: projectId || null,
        estimatedEffortPoints: complexity === '高' ? 8 : complexity === '中' ? 5 : 3,
      });
      if (res) {
        setRecommendation(res);
      }
    } finally {
      setMatchingBusy(false);
    }
  };

  const submitWorkItem = async (allowPendingConfirmation: boolean) => {
    if (!title.trim() || dateInvalid) return;
    if (!allowPendingConfirmation && !canCreateFormal) return;
    const skills = requiredSkillsText
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const created = await createWorkItem({
      title: title.trim(),
      objective: objective.trim(),
      ownerId: ownerId || undefined,
      assigneeType,
      assigneeId: assigneeType === 'agent' ? assigneeId || 'agt-exec' : assigneeId || ownerId || undefined,
      startDate: startDate || undefined,
      dueDate: dueDate || undefined,
      priority: (priority || undefined) as Priority | undefined,
      acceptanceCriteria: acceptanceCriteria.trim(),
      projectId: projectId || null,
      complexity,
      requiredSkills: skills,
      effortPoints: complexity === '高' ? 8 : complexity === '中' ? 5 : 3,
      allowPendingConfirmation,
    });
    if (!created) return;
    resetForm();
    onClose();
    navigate('workitems', { workItemId: created.id });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitWorkItem(false);
  };

  return (
    <NativeDialog
      open={open}
      onClose={onClose}
      variant="center"
      closedBy="closerequest"
      ariaLabel="新建工作事项（严格七要素校验）"
      className="max-w-2xl"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">新建工作事项（严格七要素校验）</h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              严禁静默填充默认值：七要素齐全后可建正式任务，信息暂缺时可暂存为「待确认」
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {missingElements.length > 0 || dateInvalid ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2 bg-amber-50 rounded-md p-3 text-[13px] text-amber-900"
            >
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  当前缺失要素：{missingElements.length > 0 ? missingElements.join('、') : '无'}
                </div>
                <div className="mt-0.5">
                  未补齐全部七要素前禁止创建正式可执行任务，您可先点左下角「暂存为待确认」留痕待补齐。
                </div>
              </div>
            </div>
          ) : (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 bg-emerald-50 rounded-md px-3 py-2 text-[13px] text-emerald-800"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>严格七要素已全部齐全，可通过校验并创建正式任务。</span>
            </div>
          )}

          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">任务标题 *</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：完成华东大客户用友 ERP 对账冲红接口映射与回归"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">1. 目标 *</label>
            <textarea
              rows={2}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="明确可衡量的业务结果，禁止留空或填写“待定”"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[13px] font-medium text-slate-700">所需能力标签（用于智能匹配责任人）</label>
              <button
                type="button"
                disabled={matchingBusy}
                onClick={() => void handleSmartRecommend()}
                className="inline-flex items-center gap-1 text-[13px] font-medium text-blue-700 hover:text-blue-800"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{matchingBusy ? '计算评分中...' : '算法智能匹配责任人'}</span>
              </button>
            </div>
            <input
              value={requiredSkillsText}
              onChange={(e) => setRequiredSkillsText(e.target.value)}
              placeholder="如：财务对账、用友ERP、API网关（留空则按标题目标自动识别）"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          {recommendation && (
            <div
              className={`p-3.5 rounded-md text-[13px] space-y-2 ${
                recommendation.suitable ? 'bg-blue-50/60 text-slate-800' : 'bg-red-50 text-red-800'
              }`}
            >
              {recommendation.suitable ? (
                <>
                  <div className="font-semibold text-blue-900">
                    算法推荐候选排序（综合技能、职责、历史按期率、负载、部门与项目归属）：
                  </div>
                  <div className="bg-white rounded-md divide-y divide-slate-200/80 overflow-hidden">
                    {recommendation.candidates.slice(0, 3).map((c) => (
                      <div key={c.userId} className="flex items-center justify-between px-3 py-2">
                        <div>
                          <span className="font-semibold text-slate-900">{c.userName}</span>
                          <span className="text-slate-500 ml-1.5">
                            {c.title} · {c.departmentName} · 负载 {c.currentLoadPercent}%
                          </span>
                          <div className="text-[13px] text-slate-600 mt-0.5">{c.reasons.join(' ｜ ')}</div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-semibold text-blue-700 tabular-nums">{c.totalScore} 分</span>
                          <button
                            type="button"
                            onClick={() => {
                              setOwnerId(c.userId);
                              if (assigneeType === 'human') setAssigneeId(c.userId);
                            }}
                            className="px-2.5 py-1 text-[13px] font-medium bg-blue-700 hover:bg-blue-800 text-white rounded transition-colors"
                          >
                            {ownerId === c.userId ? '已选用' : '选用'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="font-medium">{recommendation.noSuitableReason}</div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">2. 责任人 *</label>
              <select
                value={ownerId}
                onChange={(e) => {
                  setOwnerId(e.target.value);
                  if (assigneeType === 'human') setAssigneeId(e.target.value);
                }}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">-- 请人工选择责任人 --</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} · {u.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">7. 关联项目 *</label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">-- 请选择关联项目（正式任务必填）--</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">3. 开始时间 *</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">4. 截止时间 *</label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
              />
            </div>
          </div>
          {dateInvalid && (
            <div className="text-[13px] text-red-600 font-medium">逻辑校验失败：开始时间不能晚于截止时间。</div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">5. 优先级 *</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="">-- 请选择优先级 --</option>
                <option value="P0">P0 紧急</option>
                <option value="P1">P1 高优</option>
                <option value="P2">P2 常规</option>
                <option value="P3">P3 低优</option>
              </select>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">执行者类型</label>
              <div className="flex border border-slate-300 rounded-md overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeType('human');
                    setAssigneeId(ownerId);
                  }}
                  className={`flex-1 py-2 text-[13px] font-medium transition-colors ${assigneeType === 'human' ? 'bg-blue-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  成员
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeType('agent');
                    setAssigneeId('agt-exec');
                  }}
                  className={`flex-1 py-2 text-[13px] font-medium transition-colors ${assigneeType === 'agent' ? 'bg-blue-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  Agent
                </button>
              </div>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">复杂度</label>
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
            <label className="block text-[13px] font-medium text-slate-700 mb-1">执行主体选择</label>
            <select
              value={assigneeId}
              onChange={(e) => setAssigneeId(e.target.value)}
              className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              {assigneeType === 'human' ? (
                <>
                  <option value="">-- 默认跟随责任人 --</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.title})
                    </option>
                  ))}
                </>
              ) : (
                agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">6. 交付标准 *</label>
            <textarea
              rows={2}
              value={acceptanceCriteria}
              onChange={(e) => setAcceptanceCriteria(e.target.value)}
              placeholder="明确可核验的验收条件（例如：回归测试通过率 100%，12 家客户核对零差异）"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
            <div>
              {!canCreateFormal && (
                <button
                  type="button"
                  disabled={!title.trim() || dateInvalid}
                  onClick={() => void submitWorkItem(true)}
                  className="px-3.5 py-2 text-[13px] font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 disabled:opacity-50 rounded-md transition-colors"
                >
                  暂存为「待确认」任务
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-[13px] font-medium text-slate-600 hover:text-slate-900 rounded-md border border-slate-200 hover:bg-slate-50 transition-colors"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!canCreateFormal}
                className="px-4 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                通过七要素校验并创建
              </button>
            </div>
          </div>
        </form>
      </div>
    </NativeDialog>
  );
}

