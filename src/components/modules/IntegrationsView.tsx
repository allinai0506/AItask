import { ArrowRight, CheckCircle2, Plug, RefreshCw, Settings2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Source } from '../../types/domain';

export function IntegrationsView() {
  const { sources, triggerConnectorSync, updateConnectorConfig, navigate } = useAppStore();
  const [selectedSourceId, setSelectedSourceId] = useState<string>(sources[0]?.id || 'src-dingtalk');
  const [editingConfig, setEditingConfig] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState('');
  const [intervalDraft, setIntervalDraft] = useState(5);
  const [modeDraft, setModeDraft] = useState<Source['integrationMode']>('Webhook + REST API');

  const activeSource = sources.find((s) => s.id === selectedSourceId) || sources[0];

  const openConfig = () => {
    setEndpointDraft(activeSource.endpoint);
    setIntervalDraft(activeSource.syncIntervalMinutes);
    setModeDraft(activeSource.integrationMode);
    setEditingConfig(true);
  };

  const saveConfig = () => {
    updateConnectorConfig(activeSource.id, {
      endpoint: endpointDraft.trim() || activeSource.endpoint,
      syncIntervalMinutes: intervalDraft,
      integrationMode: modeDraft,
    });
    setEditingConfig(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">企业系统集成中心</h1>
          <p className="text-xs text-slate-500 mt-1">
            预置 8 类企业系统连接器（支持 REST API / Webhook / 定时同步 / 自定义 Connector Schema）· 严格保留来源系统与原始业务 ID
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('inbox')}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md self-start whitespace-nowrap"
        >
          查看同步入库的收件箱信号 <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 8 Connectors Overview Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {sources.map((src) => {
          const selected = src.id === activeSource.id;
          return (
            <div
              key={src.id}
              onClick={() => {
                setSelectedSourceId(src.id);
                setEditingConfig(false);
              }}
              className={`p-4 rounded-lg border cursor-pointer transition-colors space-y-2.5 ${
                selected ? 'bg-white border-blue-600 ring-1 ring-blue-600/20' : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Plug className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="text-sm font-semibold text-slate-900 truncate">{src.name}</span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 ${
                    src.connectionStatus === '已连接' ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {src.connectionStatus === '已连接' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  {src.connectionStatus}
                </span>
              </div>

              <div className="text-[11px] text-slate-500 truncate">{src.integrationMode}</div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-slate-400">已同步事件</div>
                  <div className="text-slate-900 font-semibold">{src.syncedEventCount}</div>
                </div>
                <div>
                  <div className="text-slate-400">成功率 / 失败</div>
                  <div className={src.failedEventCount > 5 ? 'text-red-700 font-semibold' : 'text-slate-800'}>
                    {src.syncSuccessRate}% ({src.failedEventCount})
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-slate-400 font-mono">最近同步 {src.lastSyncAt.slice(5)}</div>
            </div>
          );
        })}
      </div>

      {/* Selected Connector Detail, Sync Trigger & Unified Field Mapping */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-200">
        <div className="p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">{activeSource.name} 连接器</h2>
              <span className="text-xs text-slate-400">· {activeSource.vendor}</span>
            </div>
            <div className="text-xs text-slate-500 font-mono mt-1">
              Endpoint: {activeSource.endpoint} · 同步周期 {activeSource.syncIntervalMinutes} 分钟
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openConfig}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Settings2 className="w-3.5 h-3.5" />
              配置连接参数
            </button>
            <button
              type="button"
              onClick={() => triggerConnectorSync(activeSource.id)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              模拟增量同步（写入 Inbox）
            </button>
          </div>
        </div>

        {/* Inline Config Editor */}
        {editingConfig && (
          <div className="p-5 bg-slate-50 space-y-3 text-xs">
            <div className="font-semibold text-slate-900">连接器接入配置（预留 REST API / Webhook / 定时同步接口）</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label className="block text-[11px] text-slate-500 mb-1">API / Webhook Endpoint</label>
                <input
                  value={endpointDraft}
                  onChange={(e) => setEndpointDraft(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-md bg-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">接入方式</label>
                <select
                  value={modeDraft}
                  onChange={(e) => setModeDraft(e.target.value as Source['integrationMode'])}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
                >
                  <option value="Webhook + REST API">Webhook + REST API</option>
                  <option value="定时轮询 (5min)">定时轮询 (5min)</option>
                  <option value="IMAP / Webhook">IMAP / Webhook</option>
                  <option value="OAuth2 + Webhook">OAuth2 + Webhook</option>
                </select>
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <div className="flex items-center gap-2">
                <span className="text-slate-500">轮询兜底间隔（分钟）：</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={intervalDraft}
                  onChange={(e) => setIntervalDraft(Number(e.target.value))}
                  className="w-20 px-2 py-1 border border-slate-300 rounded bg-white font-mono"
                />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditingConfig(false)} className="px-3 py-1.5 border border-slate-300 bg-white rounded-md text-slate-600">
                  取消
                </button>
                <button type="button" onClick={saveConfig} className="px-3.5 py-1.5 bg-slate-900 text-white rounded-md font-medium">
                  保存配置
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Unified Field Mapping Table */}
        <div className="p-5 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">统一字段映射规则（外部系统 → 内部 Signal / WorkItem）</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              强制保留外部系统名称与原始业务 ID（sourceExternalId），禁止覆盖或丢失源业务上下文
            </p>
          </div>
          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">外部系统字段</th>
                  <th className="py-2.5 px-3">数据类型</th>
                  <th className="py-2.5 px-3">映射至 HAFlow 内部对象字段</th>
                  <th className="py-2.5 px-4">转换与保留规则</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {activeSource.fieldMappings.map((fm) => (
                  <tr key={fm.externalField}>
                    <td className="py-2.5 px-4 font-mono text-slate-900 font-medium">{fm.externalField}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-500">{fm.externalType}</td>
                    <td className="py-2.5 px-3 font-mono text-blue-700 font-medium">{fm.internalField}</td>
                    <td className="py-2.5 px-4 text-slate-600">{fm.transformRule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent Sync Event Logs */}
        <div className="p-5 space-y-2.5 bg-slate-50/40">
          <h3 className="text-xs font-semibold text-slate-900">最近同步记录</h3>
          <div className="space-y-2">
            {activeSource.recentSyncLogs.map((log) => (
              <div key={log.id} className="p-2.5 bg-white border border-slate-200 rounded text-xs flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <span className={log.status === '成功' ? 'text-emerald-700 font-medium mr-2' : 'text-red-700 font-semibold mr-2'}>
                    [{log.status}]
                  </span>
                  <span className="text-slate-700">{log.message}</span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 shrink-0">
                  {log.timestamp} · +{log.eventsFetched} 事件
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
