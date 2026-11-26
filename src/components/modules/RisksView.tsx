import {
  Activity,
  AlertOctagon,
  ArrowRight,
  Bell,
  CheckCircle2,
  Pause,
  RotateCcw,
  ShieldAlert,
  UserCheck,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { RiskType } from '../../types/domain';
import { AssigneeDisplay, WorkItemStatusText } from '../shared/StatusLabels';

const RISK_TYPES: ('全部' | RiskType)[] = [
  '全部',
  '已经延期',
  '即将延期',
  '执行失败',
  '依赖任务阻塞',
  '长时间无进展',
  '缺少负责人',
  '缺少交付标准',
];

export function RisksView() {
  const {
    riskAlerts,
    workItems,
    executions,
    users,
    agents,
    selectedRiskId,
    currentUserId,
    navigate,
    handleRiskAction,
  } = useAppStore();

  const [typeFilter, setTypeFilter] = useState<'全部' | RiskType>('全部');
  const [statusFilter, setStatusFilter] = useState<'全部' | '待处理' | '处理中' | '已缓解'>('全部');
  const [actionNote, setActionNote] = useState('');
  const [reassignUserId, setReassignUserId] = useState('usr-sun');
  const [newAcceptance, setNewAcceptance] = useState('');

  const filteredRisks = riskAlerts.filter((r) => {
    if (typeFilter !== '全部' && r.riskType !== typeFilter) return false;
    if (statusFilter !== '全部' && r.status !== statusFilter) return false;
    return true;
  });

  const activeRisk =
    riskAlerts.find((r) => r.id === selectedRiskId) || filteredRisks[0] || riskAlerts[0] || null;
  const linkedWi = activeRisk ? workItems.find((w) => w.id === activeRisk.workItemId) : null;
  const linkedExec = activeRisk?.executionId
    ? executions.find((e) => e.id === activeRisk.executionId)
    : linkedWi
      ? executions.find((e) => e.workItemId === linkedWi.id)
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">执行跟踪与风险中心</h1>
          <p className="text-xs text-slate-500 mt-1">
            实时监控任务进度、Agent 执行异常与 7 类组织交付风险 · 支持催办、重新分配、重试、暂停与人工接管
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          {(['全部', '待处理', '处理中', '已缓解'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Live Execution Tracking Strip */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-blue-600" />
            Agent 执行实时跟踪 ({executions.length})
          </h2>
          <button type="button" onClick={() => navigate('agents')} className="text-xs text-blue-600 hover:underline">
            打开调度中心
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4">执行批次 / 任务</th>
                <th className="py-2.5 px-3">执行 Agent</th>
                <th className="py-2.5 px-3">当前步骤</th>
                <th className="py-2.5 px-3">进度与状态</th>
                <th className="py-2.5 px-4 text-right">重试 / 人工干预</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {executions.map((ex) => {
                const ag = agents.find((a) => a.id === ex.agentId);
                return (
                  <tr
                    key={ex.id}
                    onClick={() => navigate('workitems', { workItemId: ex.workItemId })}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="py-2.5 px-4 font-mono">
                      <span className="font-semibold text-slate-900">{ex.id}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-blue-700">{ex.workItemId}</span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{ag?.name}</td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">{ex.currentStepTitle}</td>
                    <td className="py-2.5 px-3 font-mono">
                      <span
                        className={
                          ex.status === '失败'
                            ? 'text-red-700 font-semibold'
                            : ex.status === '待验收' || ex.status === '已完成'
                              ? 'text-emerald-700 font-medium'
                              : 'text-indigo-700'
                        }
                      >
                        {ex.status} ({ex.progressPercent}%)
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                      重试 {ex.retryCount} 次 · 干预 {ex.humanInterventions.length} 次
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Risk Type Filters */}
      <div className="flex flex-wrap items-center gap-1.5">
        {RISK_TYPES.map((rt) => {
          const count = rt === '全部' ? riskAlerts.length : riskAlerts.filter((r) => r.riskType === rt).length;
          return (
            <button
              key={rt}
              type="button"
              onClick={() => setTypeFilter(rt)}
              className={`px-2.5 py-1.5 text-xs rounded-md border whitespace-nowrap transition-colors ${
                typeFilter === rt
                  ? 'bg-slate-900 text-white border-slate-900 font-medium'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
              }`}
            >
              {rt} <span className="font-mono text-[11px] opacity-70">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Master-Detail Risk Workbench (Flow D) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-100">
          {filteredRisks.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">当前筛选条件下无风险告警</div>
          ) : (
            filteredRisks.map((r) => {
              const selected = activeRisk?.id === r.id;
              return (
                <div
                  key={r.id}
                  onClick={() => navigate('risks', { riskId: r.id })}
                  className={`p-4 cursor-pointer transition-colors space-y-1.5 ${
                    selected ? 'bg-red-50/40' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-mono text-slate-500">
                      {r.id} · {r.workItemId} ·{' '}
                      <strong className={r.severity === '高' ? 'text-red-700' : r.severity === '中' ? 'text-amber-700' : 'text-slate-600'}>
                        {r.riskType}
                      </strong>
                    </span>
                    <span
                      className={
                        r.status === '已缓解'
                          ? 'text-emerald-700 font-medium'
                          : r.status === '处理中'
                            ? 'text-blue-700 font-medium'
                            : 'text-red-700 font-semibold'
                      }
                    >
                      {r.status}
                    </span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 leading-snug">{r.title}</div>
                  <div className="text-[11px] text-slate-500 font-mono">
                    检出时间 {r.detectedAt} · 处置记录 {r.actionsTaken.length} 条
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right Risk Analysis & Intervention Panel */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {!activeRisk ? (
            <div className="p-12 text-center text-xs text-slate-400">请选择左侧风险项查看详情与处置</div>
          ) : (
            <div className="divide-y divide-slate-200">
              <div className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className={`w-4 h-4 ${activeRisk.severity === '高' ? 'text-red-600' : 'text-amber-600'}`} />
                    <span className="font-mono font-semibold text-slate-900">{activeRisk.id}</span>
                    <span className="text-slate-300">·</span>
                    <span className={activeRisk.severity === '高' ? 'text-red-700 font-semibold' : 'text-amber-700 font-medium'}>
                      {activeRisk.riskType}（{activeRisk.severity}风险）
                    </span>
                  </div>
                  <span className="font-mono text-slate-500">当前状态：{activeRisk.status}</span>
                </div>

                <h2 className="text-base font-semibold text-slate-900">{activeRisk.title}</h2>

                {linkedWi && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="space-y-1 min-w-0">
                      <div className="font-medium text-slate-900">
                        关联任务：<span className="font-mono mr-1.5">{linkedWi.id}</span>
                        {linkedWi.title}
                      </div>
                      <div className="flex items-center gap-3 text-slate-500">
                        <WorkItemStatusText status={linkedWi.status} />
                        <span>·</span>
                        <AssigneeDisplay
                          assigneeType={linkedWi.assigneeType}
                          assigneeId={linkedWi.assigneeId}
                          users={users}
                          agents={agents}
                        />
                        <span>·</span>
                        <span className="font-mono">截止 {linkedWi.dueDate}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('workitems', { workItemId: linkedWi.id })}
                      className="text-blue-600 hover:underline inline-flex items-center gap-1 font-medium whitespace-nowrap"
                    >
                      打开任务详情 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
                  <div className="p-3 bg-red-50/40 border border-red-200/70 rounded-md space-y-1">
                    <div className="font-semibold text-red-900 flex items-center gap-1.5">
                      <AlertOctagon className="w-3.5 h-3.5 text-red-600" />
                      风险根因分析
                    </div>
                    <p className="text-slate-700 leading-relaxed">{activeRisk.reason}</p>
                  </div>
                  <div className="p-3 bg-blue-50/40 border border-blue-200/70 rounded-md space-y-1">
                    <div className="font-semibold text-blue-950">AI 处理建议</div>
                    <p className="text-slate-700 leading-relaxed">{activeRisk.aiSuggestion}</p>
                  </div>
                </div>
              </div>

              {/* Risk Intervention Action Controls */}
              <div className="p-5 space-y-4">
                <div className="text-xs font-semibold text-slate-900">人工干预与风险处置</div>

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">处置说明 / 催办备注（将写入审计日志与处理记录）</label>
                  <input
                    value={actionNote}
                    onChange={(e) => setActionNote(e.target.value)}
                    placeholder="例如：已与研发负责人确认由孙悦协助完成 50 并发压测，明早 10 点前上线修复"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>

                {/* Reassign Selector */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Users className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-slate-600">重新分配 / 人工接管目标人：</span>
                  <select
                    value={reassignUserId}
                    onChange={(e) => setReassignUserId(e.target.value)}
                    className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white text-xs"
                  >
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {u.title}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Acceptance criteria quick fix if missing */}
                {activeRisk.riskType === '缺少交付标准' && (
                  <div className="flex items-center gap-2">
                    <input
                      value={newAcceptance}
                      onChange={(e) => setNewAcceptance(e.target.value)}
                      placeholder="补齐可量化交付标准（例如：P0 工单首响 ≤ 15 分钟并完成 2 次演练）"
                      className="flex-1 px-3 py-1.5 text-xs border border-amber-300 rounded-md"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newAcceptance.trim()) return;
                        handleRiskAction(activeRisk.id, '补齐标准', {
                          note: actionNote || `已补齐交付标准：${newAcceptance}`,
                          acceptanceCriteria: newAcceptance.trim(),
                        });
                        setNewAcceptance('');
                        setActionNote('');
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
                    >
                      保存并缓解风险
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleRiskAction(activeRisk.id, '催办', {
                        note: actionNote || `已通过钉钉与系统通知向责任人发送加急催办提醒`,
                      });
                      setActionNote('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
                  >
                    <Bell className="w-3.5 h-3.5" />
                    人工催办
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const target = users.find((u) => u.id === reassignUserId);
                      handleRiskAction(activeRisk.id, '重新分配', {
                        note: actionNote || `重新分配给 ${target?.name || reassignUserId} 分担推进`,
                        newAssigneeId: reassignUserId,
                      });
                      setActionNote('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                  >
                    <Users className="w-3.5 h-3.5" />
                    重新分配
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const target = users.find((u) => u.id === (reassignUserId || currentUserId));
                      handleRiskAction(activeRisk.id, '人工接管', {
                        note: actionNote || `由 ${target?.name || '人工'} 接管当前异常任务并接续交付`,
                        newAssigneeId: reassignUserId || currentUserId,
                      });
                      setActionNote('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 rounded-md"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    人工接管
                  </button>

                  {linkedExec && linkedExec.status === '失败' && (
                    <button
                      type="button"
                      onClick={() => {
                        handleRiskAction(activeRisk.id, 'Agent重试', {
                          note: actionNote || `对失败批次 ${linkedExec.id} 触发受控重试`,
                        });
                        setActionNote('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-md"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Agent 重试
                    </button>
                  )}

                  {linkedExec && linkedExec.status === '执行中' && (
                    <button
                      type="button"
                      onClick={() => {
                        handleRiskAction(activeRisk.id, '暂停执行', {
                          note: actionNote || `暂停执行批次 ${linkedExec.id} 等待人工核查`,
                        });
                        setActionNote('');
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      暂停执行
                    </button>
                  )}
                </div>
              </div>

              {/* Action History Log */}
              <div className="p-5 space-y-2.5 bg-slate-50/50">
                <div className="text-xs font-semibold text-slate-900">
                  处置与干预记录 ({activeRisk.actionsTaken.length})
                </div>
                {activeRisk.actionsTaken.length === 0 ? (
                  <p className="text-xs text-slate-400">尚未进行人工处置，点击上方按钮即可记录并联动更新任务状态</p>
                ) : (
                  <div className="space-y-2">
                    {activeRisk.actionsTaken.map((act) => (
                      <div key={act.id} className="p-2.5 bg-white border border-slate-200 rounded text-xs flex items-start justify-between gap-3">
                        <div>
                          <div className="font-medium text-slate-900 flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>{act.actionType}</span>
                            <span className="text-slate-400 font-normal">· 操作人 {act.actorName}</span>
                          </div>
                          <div className="text-slate-600 mt-0.5">{act.note}</div>
                        </div>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">{act.timestamp.slice(5)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
