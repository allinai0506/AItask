import { CheckCircle2, Compass, Link2, Sparkles, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Priority } from '../../types/domain';
import { PriorityText } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, Field, inputCls, SectionHeader, selectCls, TabStrip } from '../shared/ui';

export function DiscoveryView() {
  const {
    discoveries, workItems, projects, users, permissions, selectedDiscoveryId,
    approveDiscoveryCreateProject, approveDiscoveryCreateTask, approveDiscoveryLinkExisting,
    ignoreDiscovery, synthesizeDiscoveriesWithAI, busyAction,
  } = useAppStore();

  const canApprove = permissions.includes('discovery:approve');
  const [filter, setFilter] = useState<'全部' | '待评估' | '已批准' | '已忽略'>('全部');
  const [linkId, setLinkId] = useState(workItems[0]?.id || '');
  const [ignoreReason, setIgnoreReason] = useState('');
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [task, setTask] = useState({ title: '', objective: '', ownerId: '', startDate: '', dueDate: '', priority: 'P1' as Priority, projectId: '', acceptance: '', allowPending: false });

  const filtered = discoveries.filter((d) => filter === '全部' || d.status === filter);
  const active = discoveries.find((d) => d.id === selectedDiscoveryId) || filtered[0] || discoveries[0] || null;

  useEffect(() => {
    if (!active) return;
    setShowTaskForm(false);
    setIgnoreReason('');
    const wd = active.suggestedWorkItemDraft;
    setTask({
      title: wd?.title || active.title, objective: wd?.objective || active.problemSummary,
      ownerId: wd?.ownerId || '', startDate: wd?.startDate || '', dueDate: wd?.dueDate || '',
      priority: (wd?.priority || active.priority) as Priority, projectId: wd?.projectId || '',
      acceptance: wd?.acceptanceCriteria || '', allowPending: false,
    });
  }, [active?.id]);

  return (
    <div className="space-y-5">
      <SectionHeader
        title="AI 工作发现中心"
        subtitle="基于真实数据库多源信号、工作事项与依赖图谱聚类潜在阻塞与重复问题，须人工确认立项"
        icon={<Compass className="w-5 h-5 text-blue-700" />}
        actions={
          <>
            <button type="button" disabled={busyAction === 'synthesize-discoveries'} onClick={() => void synthesizeDiscoveriesWithAI()} className={btnPrimary}>
              <Sparkles className="w-4 h-4" /> AI 实时聚类新发现
            </button>
            <TabStrip
              tabs={(['全部', '待评估', '已批准', '已忽略'] as const).map((id) => ({ id, label: id }))}
              active={filter}
              onChange={setFilter}
            />
          </>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-4 divide-y divide-slate-100 overflow-hidden">
          <div className="px-4 py-3 text-sm font-semibold text-slate-900">发现列表（{filtered.length}）</div>
          {filtered.length === 0 ? <div className="p-4"><EmptyBox title="暂无匹配发现" /></div> : filtered.map((d) => (
            <button key={d.id} type="button" onClick={() => useAppStore.getState().navigate('discovery', { discoveryId: d.id })} className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${active?.id === d.id ? 'bg-blue-50/60' : ''}`}>
              <div className="flex justify-between text-xs"><PriorityText priority={d.priority} /><span className="text-slate-500">{d.status}</span></div>
              <div className="text-sm font-medium text-slate-900 line-clamp-2 mt-1">{d.title}</div>
              <div className="text-xs text-slate-400 mt-0.5">置信度 {Math.round(d.confidence * 100)}% · 证据 {(d.evidenceChain || []).length} 条</div>
            </button>
          ))}
        </Card>

        <Card className="lg:col-span-8 p-5 space-y-4">
          {!active ? <EmptyBox title="请选择一条工作发现" /> : (
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <PriorityText priority={active.priority} />
                    <span>{active.status}</span>
                    <span>置信度 {Math.round(active.confidence * 100)}%</span>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 mt-1">{active.title}</h3>
                </div>
              </div>
              <p className="text-[13px] text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3">{active.problemSummary}</p>
              {active.counterEvidenceDetail && (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2.5">反证/风险提示：{active.counterEvidenceDetail}</div>
              )}

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-slate-700">关联证据（{(active.evidenceChain || []).length}）</div>
                {(active.evidenceChain || []).map((ev, i) => (
                  <div key={`${ev.id}-${i}`} className="text-xs text-slate-600 bg-slate-50 px-3 py-1.5 rounded">[{ev.kind}] {ev.title}：{ev.excerpt}</div>
                ))}
              </div>

              {active.status === '待评估' && canApprove && (
                <div className="pt-3 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {active.suggestedProjectDraft && (
                      <button type="button" onClick={() => void approveDiscoveryCreateProject(active.id, active.suggestedProjectDraft!, false)} className={btnPrimary}>
                        <CheckCircle2 className="w-4 h-4" /> 批准立项
                      </button>
                    )}
                    <button type="button" onClick={() => setShowTaskForm((v) => !v)} className={btnPrimary}>批准转单任务（七要素）</button>
                    <div className="flex items-center gap-1.5">
                      <select value={linkId} onChange={(e) => setLinkId(e.target.value)} className={selectCls + ' text-xs'}>
                        {workItems.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
                      </select>
                      <button type="button" onClick={() => linkId && void approveDiscoveryLinkExisting(active.id, linkId, '审批关联已有任务')} className={btnSecondary}><Link2 className="w-3.5 h-3.5" /> 关联已有任务</button>
                    </div>
                  </div>

                  {showTaskForm && (
                    <div className="border border-blue-200 bg-blue-50/30 rounded-md p-3.5 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <Field label="标题 *"><input value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} className={inputCls} /></Field>
                        <Field label="责任人">
                          <select value={task.ownerId} onChange={(e) => setTask({ ...task, ownerId: e.target.value })} className={selectCls + ' w-full'}>
                            <option value="">请选择</option>
                            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                          </select>
                        </Field>
                        <Field label="归属项目">
                          <select value={task.projectId} onChange={(e) => setTask({ ...task, projectId: e.target.value })} className={selectCls + ' w-full'}>
                            <option value="">请选择</option>
                            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </select>
                        </Field>
                        <Field label="优先级">
                          <select value={task.priority} onChange={(e) => setTask({ ...task, priority: e.target.value as Priority })} className={selectCls + ' w-full'}>
                            {(['P0', 'P1', 'P2', 'P3'] as Priority[]).map((p) => <option key={p} value={p}>{p}</option>)}
                          </select>
                        </Field>
                        <Field label="开始日期"><input type="date" value={task.startDate} onChange={(e) => setTask({ ...task, startDate: e.target.value })} className={inputCls} /></Field>
                        <Field label="截止日期"><input type="date" value={task.dueDate} onChange={(e) => setTask({ ...task, dueDate: e.target.value })} className={inputCls} /></Field>
                      </div>
                      <Field label="验收标准"><input value={task.acceptance} onChange={(e) => setTask({ ...task, acceptance: e.target.value })} className={inputCls} /></Field>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 text-xs text-slate-600">
                          <input type="checkbox" checked={task.allowPending} onChange={(e) => setTask({ ...task, allowPending: e.target.checked })} /> 缺项时暂存待确认
                        </label>
                        <button
                          type="button"
                          onClick={() => void approveDiscoveryCreateTask(active.id, {
                            title: task.title.trim(), objective: task.objective.trim(), ownerId: task.ownerId,
                            assigneeType: 'human', assigneeId: task.ownerId, startDate: task.startDate, dueDate: task.dueDate,
                            priority: task.priority, projectId: task.projectId || null, acceptanceCriteria: task.acceptance.trim(),
                          }, task.allowPending)}
                          className={btnPrimary}
                        >
                          确认立项转单
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <input value={ignoreReason} onChange={(e) => setIgnoreReason(e.target.value)} placeholder="忽略理由（可选）" className={inputCls + ' max-w-xs'} />
                    <button type="button" onClick={() => void ignoreDiscovery(active.id, ignoreReason.trim() || '经人工核验暂不立项')} className={btnDanger}>
                      <XCircle className="w-3.5 h-3.5" /> 忽略此发现
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
