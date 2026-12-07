import { AlertCircle, Sparkles } from 'lucide-react';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { AssigneeRecommendationResult, Priority, WorkItem } from '../../types/domain';
import { NativeDialog } from './NativeDialog';
import { btnPrimary, btnSecondary, Field, inputCls, selectCls } from './ui';

export function CreateWorkItemModal({
  open, defaultProjectId, onClose,
}: { open: boolean; defaultProjectId?: string | null; onClose: () => void }) {
  const { users, agents, projects, createWorkItem, recommendAssigneesByDraft, navigate } = useAppStore(
    useShallow((s) => ({
      users: s.users,
      agents: s.agents,
      projects: s.projects,
      createWorkItem: s.createWorkItem,
      recommendAssigneesByDraft: s.recommendAssigneesByDraft,
      navigate: s.navigate,
    }))
  );
  const [f, setF] = useState({
    title: '', objective: '', ownerId: '', assigneeType: 'human' as 'human' | 'agent', assigneeId: '',
    startDate: '', dueDate: '', priority: '', acceptanceCriteria: '', projectId: defaultProjectId || '',
    complexity: '中' as WorkItem['complexity'], requiredSkills: '',
  });
  const [rec, setRec] = useState<AssigneeRecommendationResult | null>(null);
  const [matching, setMatching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submissionInFlight = useRef(false);

  useEffect(() => {
    if (open) setF((prev) => ({ ...prev, projectId: defaultProjectId || '' }));
  }, [open, defaultProjectId]);

  if (!open) return null;

  const missing: string[] = [];
  if (!f.objective.trim()) missing.push('1.目标');
  if (!f.ownerId) missing.push('2.责任人');
  if (!f.startDate) missing.push('3.开始时间');
  if (!f.dueDate) missing.push('4.截止时间');
  if (!f.priority) missing.push('5.优先级');
  if (!f.acceptanceCriteria.trim()) missing.push('6.交付标准');
  if (!f.projectId) missing.push('7.关联项目');
  const dateInvalid = Boolean(f.startDate && f.dueDate && f.startDate > f.dueDate);
  const canFormal = Boolean(f.title.trim()) && missing.length === 0 && !dateInvalid;

  const submit = async (allowPendingConfirmation: boolean) => {
    if (submissionInFlight.current || !f.title.trim() || dateInvalid) return;
    if (!allowPendingConfirmation && !canFormal) return;
    // Guard synchronously, before React has rendered the disabled buttons.
    submissionInFlight.current = true;
    setSubmitting(true);
    try {
      const skills = f.requiredSkills.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
      const created = await createWorkItem({
        title: f.title.trim(), objective: f.objective.trim(), ownerId: f.ownerId || undefined,
        assigneeType: f.assigneeType,
        assigneeId: f.assigneeType === 'agent' ? f.assigneeId || 'agt-exec' : f.assigneeId || f.ownerId || undefined,
        startDate: f.startDate || undefined, dueDate: f.dueDate || undefined,
        priority: (f.priority || undefined) as Priority | undefined,
        acceptanceCriteria: f.acceptanceCriteria.trim(), projectId: f.projectId || null,
        complexity: f.complexity, requiredSkills: skills,
        effortPoints: f.complexity === '高' ? 8 : f.complexity === '中' ? 5 : 3,
        allowPendingConfirmation,
      });
      if (!created) return;
      setF({ title: '', objective: '', ownerId: '', assigneeType: 'human', assigneeId: '', startDate: '', dueDate: '', priority: '', acceptanceCriteria: '', projectId: defaultProjectId || '', complexity: '中', requiredSkills: '' });
      setRec(null);
      onClose();
      navigate('workitems', { workItemId: created.id });
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  };

  const handleRecommend = async () => {
    setMatching(true);
    try {
      const skills = f.requiredSkills.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
      const r = await recommendAssigneesByDraft({ title: f.title, objective: f.objective, requiredSkills: skills.length ? skills : undefined, projectId: f.projectId || null });
      if (r) setRec(r);
    } finally { setMatching(false); }
  };

  return (
    <NativeDialog open={open} onClose={onClose} title="新建待办任务（七要素校验）" maxWidthClass="max-w-2xl" closedBy="closerequest">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void submit(false); }} className="space-y-3">
        {(missing.length > 0 || dateInvalid) && (
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{dateInvalid ? '开始日期不得晚于截止日期' : `尚缺要素：${missing.join('、')}（可先暂存为「待确认」）`}</span>
          </div>
        )}
        <Field label="任务标题 *"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} className={inputCls} required /></Field>
        <Field label="1. 明确目标"><textarea rows={2} value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })} className={inputCls} /></Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="2. 责任人">
            <select value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })} className={selectCls + ' w-full'}>
              <option value="">请选择责任人</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.title}</option>)}
            </select>
          </Field>
          <Field label="执行方式">
            <div className="flex gap-2">
              <select value={f.assigneeType} onChange={(e) => setF({ ...f, assigneeType: e.target.value as 'human' | 'agent' })} className={selectCls}>
                <option value="human">人工执行</option>
                <option value="agent">智能体协同</option>
              </select>
              {f.assigneeType === 'agent' && (
                <select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })} className={selectCls + ' flex-1'}>
                  {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              )}
            </div>
          </Field>
          <Field label="3. 开始日期"><input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} className={inputCls} /></Field>
          <Field label="4. 截止日期"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} className={inputCls} /></Field>
          <Field label="5. 优先级">
            <select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} className={selectCls + ' w-full'}>
              <option value="">请选择优先级</option>
              {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="7. 关联项目">
            <select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} className={selectCls + ' w-full'}>
              <option value="">请选择归属项目</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="6. 交付与验收标准"><input value={f.acceptanceCriteria} onChange={(e) => setF({ ...f, acceptanceCriteria: e.target.value })} className={inputCls} /></Field>
        <div className="flex items-center justify-between gap-2">
          <input value={f.requiredSkills} onChange={(e) => setF({ ...f, requiredSkills: e.target.value })} placeholder="所需技能标签（可选，逗号分隔）" className={inputCls + ' max-w-sm'} />
          <button type="button" disabled={matching} onClick={() => void handleRecommend()} className={btnSecondary}><Sparkles className="w-3.5 h-3.5" /> 智能选人</button>
        </div>
        {rec && (
          <div className="flex flex-wrap gap-1.5 bg-slate-50 border border-slate-200 rounded p-2">
            {rec.candidates.map((r) => (
              <button key={r.userId} type="button" onClick={() => setF({ ...f, ownerId: r.userId, assigneeId: r.userId })} className="px-2 py-1 text-xs bg-white border border-slate-200 rounded hover:border-blue-400 cursor-pointer">
                {r.userName} ({r.totalScore}分)
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button type="button" onClick={onClose} className={btnSecondary}>取消</button>
          <button type="button" disabled={submitting || !f.title.trim() || dateInvalid} onClick={() => void submit(true)} className={btnSecondary}>缺项暂存待确认</button>
          <button type="submit" disabled={submitting || !canFormal} className={btnPrimary}>校验七要素并创建</button>
        </div>
      </form>
    </NativeDialog>
  );
}
