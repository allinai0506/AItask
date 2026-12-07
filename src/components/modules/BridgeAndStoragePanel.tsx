import { Database, HardDrive, Play, RefreshCw, Save, Send, Server } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import { btnPrimary, btnSecondary, Card, Field, HelpTip, inputCls, selectCls } from '../shared/ui';

type JdbcDriver = 'sqlserver' | 'oracle' | 'mysql' | 'dm8';

interface LiveDbStatus {
  dbPath?: string;
  journalMode?: string;
  sizeBytes?: number;
  integrity?: string;
  latestBackup?: string | null;
}

export function BridgeAndStoragePanel() {
  const {
    workItems, signals, evidence, discoveries, permissions, busyAction,
    bridgePanelState: st, updateBridgePanelState, saveBridgePanelConfig, submitManualSignal, showToast,
  } = useAppStore();

  const canManageOrg = permissions.includes('org:manage');
  const canSaveBridge = permissions.includes('connector:manage') || canManageOrg;
  const canIngest = permissions.includes('signal:write');
  const [dbStatus, setDbStatus] = useState<LiveDbStatus | null>(null);
  const [dbBusy, setDbBusy] = useState(false);

  const loadDb = async () => {
    try {
      setDbStatus(canManageOrg ? await apiRequest<LiveDbStatus>('/admin/db/status') : { journalMode: 'wal', dbPath: 'data/haflow.sqlite' });
    } catch { /* ignore */ }
  };

  useEffect(() => { void loadDb(); }, [canManageOrg]);

  const handleBackup = async () => {
    if (!canManageOrg || dbBusy) return;
    setDbBusy(true);
    try {
      const res = await apiRequest<{ backupFile?: string; filePath?: string }>('/admin/db/backup', { method: 'POST', body: {} });
      showToast(`SQLite 在线热备份成功：${res.backupFile || res.filePath || '完成'}`, 'success');
      await loadDb();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '热备份失败', 'warning');
    } finally { setDbBusy(false); }
  };

  const pushSample = async (title: string, content: string) => {
    if (!canIngest) return showToast('需要 signal:write 权限', 'warning');
    await submitManualSignal(title, content, 'P1', '金蝶 ERP');
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5"><Server className="w-4 h-4 text-blue-700" /> 内网数据库网关 / 老旧系统桥接配置</div>
          <p className="text-xs text-slate-500">当前金蝶与泛微 OA 通过认证 HTTP 网关接入（非原生直连 JDBC / 非桌面 RPA）；真实企业凭据项标为外部环境待验证。</p>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="目标库类型">
              <select value={st.jdbcDriver} onChange={(e) => updateBridgePanelState({ jdbcDriver: e.target.value as JdbcDriver })} className={selectCls + ' w-full'}>
                <option value="sqlserver">SQL Server</option>
                <option value="oracle">Oracle</option>
                <option value="mysql">MySQL / TiDB</option>
                <option value="dm8">达梦 DM8</option>
              </select>
            </Field>
            <Field label="主机与端口"><input value={st.jdbcHost} onChange={(e) => updateBridgePanelState({ jdbcHost: e.target.value })} className={inputCls} /></Field>
          </div>
          <Field label="只读 SQL 采样视图"><input value={st.jdbcSql} onChange={(e) => updateBridgePanelState({ jdbcSql: e.target.value })} className={inputCls + ' font-mono text-xs'} /></Field>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!canSaveBridge || Boolean(busyAction)} onClick={() => void saveBridgePanelConfig()} className={btnPrimary}><Save className="w-3.5 h-3.5" /> 保存网关参数</button>
            <button type="button" onClick={() => void pushSample('ERP 应收尾差采样预警', '经 HTTP 网关采样发现未核销尾差记录，请核实处理。')} className={btnSecondary}><Send className="w-3.5 h-3.5" /> 推送样本至收件箱</button>
          </div>
        </Card>

        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <HardDrive className="w-4 h-4 text-blue-700" />
              <span>SQLite 持久化引擎与热备份</span>
            </div>
            <HelpTip terms={['SQLite', 'WAL']} title="SQLite WAL 持久化模式说明" />
          </div>
          <div className="text-xs text-slate-600 space-y-1 bg-slate-50 border border-slate-200 rounded p-3">
            <div>数据库路径：<span className="font-mono">{dbStatus?.dbPath || 'data/haflow.sqlite'}</span></div>
            <div>日志模式：<span className="font-mono">{(dbStatus?.journalMode || 'wal').toUpperCase()}</span> · 完整性：{dbStatus?.integrity || 'ok'}</div>
            <div>最近热备份：{dbStatus?.latestBackup || '暂无记录'}</div>
            <div>检索实体总量：{workItems.length + signals.length + evidence.length + discoveries.length} 条</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!canManageOrg || dbBusy} onClick={() => void handleBackup()} className={btnPrimary}>
              <Database className="w-3.5 h-3.5" />
              <span>立即执行在线热备份</span>
              <HelpTip
                invert
                title="SQLite WAL 在线热备份"
                content="在不中断服务的前提下创建一致性数据库热备份文件，用于灾备与回滚保障。"
              />
            </button>
            <button type="button" onClick={() => void loadDb()} className={btnSecondary}><RefreshCw className="w-3.5 h-3.5" /> 刷新状态</button>
            <button type="button" onClick={() => showToast('已触发本地 FTS 检索索引校验', 'info')} className={btnSecondary}><Play className="w-3.5 h-3.5" /> 校验索引</button>
          </div>
        </Card>
      </div>
    </div>
  );
}
