import { AlertTriangle, Bell, CheckCircle2, Radar } from 'lucide-react';
import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../store/useAppStore';
import { RiskAlert } from '../../types/domain';
import { SeverityBadge } from '../shared/StatusLabels';
import { btnDanger, btnPrimary, btnSecondary, Card, EmptyBox, inputCls, KpiStrip, SectionHeader, selectCls, TabStrip } from '../shared/ui';

export function RisksView() {
  const { riskAlerts, workItems, users, sources, selectedRiskId, busyAction, navigate, scanRisksAutomated, handleRiskAction } = useAppStore(
    useShallow((s) => ({
      riskAlerts: s.riskAlerts,
      workItems: s.workItems,
      users: s.users,
      sources: s.sources,
      selectedRiskId: s.selectedRiskId,
      busyAction: s.busyAction,
      navigate: s.navigate,
      scanRisksAutomated: s.scanRisksAutomated,
      handleRiskAction: s.handleRiskAction,
    }))
  );
  const [filter, setFilter] = useState<'全部' | RiskAlert['status']>('全部');
  const [note, setNote] = useState('');
  const [assigneeId, setAssigneeId] = useState(users[1]?.id || 'usr-lin');
  const msgSources = sources.filter((s) => ['src-dingtalk', 'src-feishu', 'src-wecom'].includes(s.id));
  const [connectorId, setConnectorId] = useState(msgSources[0]?.id || 'src-dingtalk');

  const filtered = riskAlerts.filter((r) => filter === '全部' || r.status === filter);
  const selected = riskAlerts.find((r) => r.id === selectedRiskId) || filtered[0] || riskAlerts[0];
  const activeCount = riskAlerts.filter((r) => r.status !== '已缓解').length;

  return (
    <div className="space-y-5">
      <SectionHeader
        title="自动化跟进与风险闭环中心"
        subtitle="识别延期、阻塞、执行失败、依赖阻断与成员过载等 7 类风险，调用通知通道催办升级并留痕"
        icon={<AlertTriangle className="w-5 h-5 text-rose-600" />}
        actions={
          <>
            <select value={connectorId} onChange={(e) => setConnectorId(e.target.value)} className={selectCls}>
              {(msgSources.length ? msgSources : sources).map((s) => <option key={s.id} value={s.id}>{s.name} ({s.connectionStatus})</option>)}
            </select>
            <button type="button" disabled={busyAction === 'risk-scan'} onClick={() => void scanRisksAutomated(true, connectorId)} className={btnDanger}>
              <Radar className="w-4 h-4" /> 一键风控巡检 + 催办
            </button>
          </>
        }
      />

      <KpiStrip
        items={[
          { label: '活跃未缓解风险', value: activeCount, tone: 'text-rose-600' },
          { label: '高严重度预警', value: riskAlerts.filter((r) => r.status !== '已缓解' && r.severity === '高').length, tone: 'text-rose-700' },
          { label: '已闭环处置', value: riskAlerts.filter((r) => r.status === '已缓解').length, tone: 'text-emerald-700' },
          { label: '累计风控动作', value: riskAlerts.reduce((acc, r) => acc + r.actionsTaken.length, 0) },
        ]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-5 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900">预警队列（{filtered.length}）</span>
            <TabStrip tabs={(['全部', '待处理', '处理中', '已缓解'] as const).map((id) => ({ id, label: id }))} active={filter} onChange={setFilter} />
          </div>
          <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
            {filtered.length === 0 ? <div className="p-4"><EmptyBox title="暂无匹配风险预警" /></div> : filtered.map((r) => (
              <button key={r.id} type="button" onClick={() => navigate('risks', { riskId: r.id })} className={`w-full text-left px-4 py-3 hover:bg-slate-50 cursor-pointer ${selected?.id === r.id ? 'bg-blue-50/60' : ''}`}>
                <div className="flex items-center justify-between text-xs"><SeverityBadge severity={r.severity} /><span className="text-slate-500">{r.status}</span></div>
                <div className="text-sm font-medium text-slate-900 truncate mt-1">{r.title}</div>
                <div className="text-xs text-slate-500 truncate mt-0.5">{workItems.find((w) => w.id === r.workItemId)?.title || r.workItemId}</div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="lg:col-span-7 p-5 space-y-4">
          {!selected ? <EmptyBox title="请选择一条风险预警" /> : (
            <>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-xs"><SeverityBadge severity={selected.severity} /><span>{selected.riskType} · {selected.status}</span></div>
                  <h3 className="text-base font-semibold text-slate-900 mt-1">{selected.title}</h3>
                </div>
                <button type="button" onClick={() => navigate('workitems', { workItemId: selected.workItemId })} className={btnSecondary}>查看关联任务</button>
              </div>
              <p className="text-[13px] text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3">{selected.reason}</p>
              <div className="space-y-2">
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="处置备注或催办说明..." className={inputCls} />
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => void handleRiskAction(selected.id, '催办', { note: note.trim() || '发起风控催办', connectorId })} className={btnSecondary}><Bell className="w-3.5 h-3.5" /> 发起催办</button>
                  <button type="button" onClick={() => void handleRiskAction(selected.id, '升级通知', { note: note.trim() || '升级风险督办', connectorId })} className={btnDanger}>升级督办</button>
                  <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={selectCls + ' text-xs'}>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                  <button type="button" onClick={() => void handleRiskAction(selected.id, '重新分配', { newAssigneeId: assigneeId, note: note.trim() || '风控改派执行人' })} className={btnSecondary}>改派执行人</button>
                  <button type="button" onClick={() => void handleRiskAction(selected.id, '补齐标准', { note: note.trim() || '风险已处置缓解' })} className={btnPrimary}><CheckCircle2 className="w-3.5 h-3.5" /> 标记已缓解</button>
                </div>
              </div>
              {selected.actionsTaken.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="text-xs font-semibold text-slate-700">干预留痕（{selected.actionsTaken.length}）</div>
                  {selected.actionsTaken.map((a) => (
                    <div key={a.id} className="text-xs text-slate-600 bg-slate-50 px-3 py-1.5 rounded">
                      {a.timestamp} · {a.actorName} · {a.actionType}：{a.note}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
