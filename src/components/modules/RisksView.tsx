import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Pause,
  Radar,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { RiskAlert } from '../../types/domain';
import { SeverityBadge, StatusBadge } from '../shared/StatusLabels';

export function RisksView() {
  const {
    riskAlerts,
    workItems,
    users,
    sources,
    selectedRiskId,
    busyAction,
    navigate,
    scanRisksAutomated,
    handleRiskAction,
  } = useAppStore();

  const [statusFilter, setStatusFilter] = useState<'全部' | RiskAlert['status']>('全部');
  const [note, setNote] = useState('');
  const [newAssigneeId, setNewAssigneeId] = useState(users[1]?.id || 'usr-lin');
  const [newCriteria, setNewCriteria] = useState('');
  const messagingSources = sources.filter((s) => ['src-dingtalk', 'src-feishu', 'src-wecom'].includes(s.id));
  const [notifyConnectorId, setNotifyConnectorId] = useState(messagingSources[0]?.id || 'src-dingtalk');

  const filtered = riskAlerts.filter((r) => statusFilter === '全部' || r.status === statusFilter);
  const selected = riskAlerts.find((r) => r.id === selectedRiskId) || filtered[0] || riskAlerts[0];
  const linkedWi = selected ? workItems.find((w) => w.id === selected.workItemId) : undefined;

  const activeCount = riskAlerts.filter((r) => r.status !== '已缓解').length;
  const highCount = riskAlerts.filter((r) => r.status !== '已缓解' && r.severity === '高').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-[-0.025em]">自动化跟进与风险闭环中心</h1>
          <p className="text-[13px] text-slate-500 mt-1">
            自动识别 7 类异常（延期、阻塞、执行失败、前置依赖、交付物缺失、验收退回、成员过载），真实调用通知连接器催办升级并防重留痕
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={notifyConnectorId}
            onChange={(e) => setNotifyConnectorId(e.target.value)}
            className="px-2.5 py-2 text-[13px] border border-slate-300 rounded-md bg-white"
            title="选择催办与升级通知连接器"
          >
            {(messagingSources.length > 0 ? messagingSources : sources).map((s) => (
              <option key={s.id} value={s.id}>
                通知通道：{s.name} ({s.connectionStatus})
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busyAction === 'risk-scan'}
            onClick={() => void scanRisksAutomated(true, notifyConnectorId)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-red-600 hover:bg-red-700 disabled:bg-red-300 rounded-md transition-colors"
          >
            <Radar className="w-4 h-4" />
            <span>{busyAction === 'risk-scan' ? '扫描巡检中...' : '一键自动风控巡检 + 真实催办升级'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: '活跃未缓解风险', value: activeCount, tone: 'text-red-600' },
          { label: '高严重度预警', value: highCount, tone: 'text-red-700' },
          { label: '累计已处置闭环', value: riskAlerts.filter((r) => r.status === '已缓解').length, tone: 'text-emerald-700' },
          { label: '累计风控干预动作', value: riskAlerts.reduce((acc, r) => acc + r.actionsTaken.length, 0), tone: 'text-slate-900' },
        ].map((k) => (
          <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-[13px] text-slate-500">{k.label}</div>
            <div className={`text-2xl font-bold tabular-nums mt-1 ${k.tone}`}>{k.value}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-slate-800 tabular-nums">风控预警队列 ({filtered.length})</span>
            <div className="flex gap-1">
              {(['全部', '待处理', '处理中', '已缓解'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStatusFilter(s)}
                  className={`px-2 py-1 text-[13px] rounded transition-colors ${
                    statusFilter === s ? 'bg-blue-700 text-white font-medium' : 'text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
            {filtered.map((r) => {
              const active = selected?.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => navigate('risks', { riskId: r.id })}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[13px] mb-1">
                    <div className="flex items-center gap-2">
                      <SeverityBadge severity={r.severity} />
                      <span className="text-[13px] text-slate-600">{r.riskType}</span>
                    </div>
                    <span
                      className={`text-[13px] font-semibold ${
                        r.status === '已缓解' ? 'text-emerald-700' : r.status === '处理中' ? 'text-blue-700' : 'text-red-600'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-slate-900 line-clamp-1">{r.title}</div>
                  <div className="flex items-center justify-between mt-1.5 text-[13px] text-slate-500 tabular-nums">
                    <span>{r.workItemId}</span>
                    <span>{r.detectedAt}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {selected && (
          <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[13px]">
                  <span className="tabular-nums text-slate-500">{selected.id}</span>
                  <SeverityBadge severity={selected.severity} />
                  <span className="font-semibold text-slate-700">{selected.riskType}</span>
                </div>
                <h2 className="text-base font-semibold text-slate-900">{selected.title}</h2>
              </div>
              {linkedWi && (
                <button
                  type="button"
                  onClick={() => navigate('workitems', { workItemId: linkedWi.id })}
                  className="text-[13px] font-medium text-blue-700 hover:underline"
                >
                  查看关联任务 {linkedWi.id} →
                </button>
              )}
            </div>

            {linkedWi && (
              <div className="bg-slate-50/90 rounded-md p-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <div>
                  <span className="tabular-nums text-slate-500 mr-2">{linkedWi.id}</span>
                  <span className="font-semibold text-slate-900">{linkedWi.title}</span>
                </div>
                <StatusBadge status={linkedWi.status} />
              </div>
            )}

            <div className="space-y-2 text-[13px]">
              <div>
                <span className="font-semibold text-slate-800">风险成因：</span>
                <span className="text-slate-600">{selected.reason}</span>
              </div>
              <div className="bg-blue-50/60 rounded-md p-3 text-slate-700">
                <strong className="text-blue-900">AI 处置建议：</strong>
                {selected.aiSuggestion}
              </div>
            </div>

            {/* Action Console */}
            <div className="border-t border-slate-100 pt-4 space-y-3">
              <div className="text-[13px] font-semibold text-slate-800">执行干预闭环（所有动作写入服务端审计日志）</div>
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="输入催办/升级/接管说明备注..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void handleRiskAction(selected.id, '催办', {
                      note: note || '请尽快更新当前进展并确认按期交付',
                      connectorId: notifyConnectorId,
                    });
                    setNote('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                >
                  <Bell className="w-3.5 h-3.5" /> 发送催办
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleRiskAction(selected.id, '升级通知', {
                      note: note || '已升级抄送部门主管介入协调',
                      connectorId: notifyConnectorId,
                    });
                    setNote('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-md transition-colors"
                >
                  <ShieldAlert className="w-3.5 h-3.5" /> 升级至部门主管
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleRiskAction(selected.id, '重新分配', { note: note || '触发智能算法重新分配' });
                    setNote('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                >
                  <Users className="w-3.5 h-3.5" /> 算法自动重派
                </button>
                {selected.executionId && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRiskAction(selected.id, 'Agent重试', { note: note || '重试失败步骤' })}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Agent 重试
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRiskAction(selected.id, '暂停执行', { note: note || '暂停异常执行' })}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 rounded-md transition-colors"
                    >
                      <Pause className="w-3.5 h-3.5" /> 暂停执行
                    </button>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2 text-[13px]">
                <select
                  value={newAssigneeId}
                  onChange={(e) => setNewAssigneeId(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                >
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.title})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    void handleRiskAction(selected.id, '人工接管', {
                      note: note || '由指定成员人工接管推进',
                      newAssigneeId,
                    });
                    setNote('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md transition-colors"
                >
                  <UserCheck className="w-3.5 h-3.5" /> 指定人工接管
                </button>
              </div>

              {selected.riskType === '缺少交付标准' && (
                <div className="flex gap-2 pt-2">
                  <input
                    value={newCriteria}
                    onChange={(e) => setNewCriteria(e.target.value)}
                    placeholder="输入补齐后的可量化交付标准..."
                    className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                  <button
                    type="button"
                    disabled={!newCriteria.trim()}
                    onClick={() => {
                      void handleRiskAction(selected.id, '补齐标准', {
                        note: '补齐交付标准',
                        acceptanceCriteria: newCriteria,
                      });
                      setNewCriteria('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 rounded-md transition-colors"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> 补齐并缓解
                  </button>
                </div>
              )}
            </div>

            {/* Action History & Real Notification Delivery Ledger */}
            <div className="border-t border-slate-100 pt-3 space-y-2">
              <div className="text-[13px] font-semibold text-slate-800 flex items-center gap-1.5 tabular-nums">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>干预处置与真实通知回执留痕 ({selected.actionsTaken.length})</span>
              </div>
              {selected.actionsTaken.length === 0 ? (
                <div className="text-[13px] text-slate-500">暂无人工或自动处置记录</div>
              ) : (
                selected.actionsTaken.map((a) => (
                  <div key={a.id} className="text-[13px] border-b border-slate-100 pb-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums text-slate-500 shrink-0">{a.sentAt || a.timestamp}</span>
                        <span className="font-semibold text-slate-800 shrink-0">{a.actorName}</span>
                        <span className="text-[13px] font-medium text-blue-700">[{a.actionType}]</span>
                        {a.recipientName && (
                          <span className="text-slate-600">→ 对象：{a.recipientName}</span>
                        )}
                        {a.connectorName && (
                          <span className="text-slate-500">（通道：{a.connectorName}）</span>
                        )}
                      </div>
                      {a.deliveryStatus && (
                        <span
                          className={`text-[13px] font-semibold ${
                            a.deliveryStatus === '发送成功'
                              ? 'text-emerald-700'
                              : a.deliveryStatus === '待配置连接器'
                                ? 'text-amber-700'
                                : a.deliveryStatus === '已跳过(防重)'
                                  ? 'text-slate-600'
                                  : 'text-red-600'
                          }`}
                        >
                          {a.deliveryStatus}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-600">{a.note}</div>
                    {a.failureReason && (
                      <div className="text-[13px] text-red-700 bg-red-50/80 rounded px-2.5 py-1">
                        原因：{a.failureReason}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
