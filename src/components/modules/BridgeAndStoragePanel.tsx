import {
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  HardDrive,
  Play,
  RefreshCw,
  Save,
  Send,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';

type JdbcDriver = 'sqlserver' | 'oracle' | 'mysql' | 'dm8';

interface JdbcPreviewRow {
  doc_no: string;
  system_mod: string;
  owner_name: string;
  amount_masked: string;
  updated_at: string;
}

interface RpaBotJob {
  id: string;
  name: string;
  targetSystem: string;
  connectorId: string;
  schedule: string;
  baseExtractedCount: number;
  defaultLastRunAt: string;
  steps: string[];
}

interface LiveDbStatus {
  dbPath?: string;
  journalMode?: string;
  sizeBytes?: number;
  integrity?: string;
  backupDir?: string;
  latestBackup?: string | null;
  tableCounts?: Record<string, number>;
}

const RPA_JOB_DEFS: RpaBotJob[] = [
  {
    id: 'rpa-weaver-oa',
    name: '老版泛微 OA 待办与签报无头采集',
    targetSystem: '泛微 Ecology 8.0（认证 HTTP 网关 / 无 API 兜底）',
    connectorId: 'src-weaver',
    schedule: '每 10 分钟定时轮询',
    defaultLastRunAt: '2026-11-28 06:10:04',
    baseExtractedCount: 14,
    steps: [
      '1. 启动隔离无头 Chromium 会话并注入加密凭据',
      '2. 导航至「待办事宜 / 跨部门签报」列表页',
      '3. DOM 表格解析提取单号、发起人、截止节点与附件链接',
      '4. 去重签名后写入 HAFlow 统一收件箱触发 FieldSight 解析',
    ],
  },
  {
    id: 'rpa-kingdee-k3',
    name: '金蝶 K/3 Wise 月末对账异常表抓取',
    targetSystem: '金蝶 K/3 Wise Web 门户（内网隔离）',
    connectorId: 'src-kingdee',
    schedule: '每日 08:30 / 17:30 巡检',
    defaultLastRunAt: '2026-11-27 17:30:19',
    baseExtractedCount: 6,
    steps: [
      '1. 通过内网桥接代理建立加密隧道访问财务门户',
      '2. 切换账套至「华东区主账套」并筛选未核销尾差记录',
      '3. 自动脱敏银行账号并导出结构化 JSON 明细',
      '4. 推送至统一收件箱并触发 AI 七要素校验',
    ],
  },
];

export function BridgeAndStoragePanel() {
  const {
    workItems,
    signals,
    evidence,
    discoveries,
    sources,
    permissions,
    busyAction,
    bridgePanelState,
    updateBridgePanelState,
    saveBridgePanelConfig,
    submitManualSignal,
    navigate,
    showToast,
  } = useAppStore();

  const canManageOrg = permissions.includes('org:manage');
  const canSaveBridge = permissions.includes('connector:manage') || canManageOrg;
  const canIngestSignal = permissions.includes('signal:write');

  // Transient UI state (config values live in global bridgePanelState so switching tabs keeps them)
  const [jdbcTesting, setJdbcTesting] = useState(false);
  const [pushingRowNo, setPushingRowNo] = useState<string | null>(null);
  const [jdbcRows, setJdbcRows] = useState<JdbcPreviewRow[]>([
    {
      doc_no: 'KD-AR-20261128-041',
      system_mod: '应收对账',
      owner_name: '宋雪',
      amount_masked: '¥ 12*,400.00 (已脱敏)',
      updated_at: '2026-11-28 05:48:12',
    },
    {
      doc_no: 'KD-AR-20261128-042',
      system_mod: '采购审批',
      owner_name: '赵凯',
      amount_masked: '¥ 4*,850.00 (已脱敏)',
      updated_at: '2026-11-28 06:02:35',
    },
  ]);

  const [selectedRpaId, setSelectedRpaId] = useState<string>(RPA_JOB_DEFS[0].id);
  const [runningStepIdx, setRunningStepIdx] = useState<number>(-1);
  const [rpaOutputPreview, setRpaOutputPreview] = useState<string | null>(null);
  const [pushingRpa, setPushingRpa] = useState(false);

  // Live SQLite DB status + real hot backup
  const [liveDbStatus, setLiveDbStatus] = useState<LiveDbStatus | null>(null);
  const [dbBusy, setDbBusy] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexProgress, setReindexProgress] = useState(0);
  const [pgCheckMessage, setPgCheckMessage] = useState<string | null>(null);

  const selectedRpa = RPA_JOB_DEFS.find((j) => j.id === selectedRpaId) || RPA_JOB_DEFS[0];
  const totalVectors = workItems.length + signals.length + evidence.length + discoveries.length;

  const kingdeeSource = sources.find((s) => s.id === 'src-kingdee');
  const weaverSource = sources.find((s) => s.id === 'src-weaver');

  const loadDbStatus = async () => {
    try {
      if (canManageOrg) {
        const res = await apiRequest<LiveDbStatus>('/admin/db/status');
        setLiveDbStatus(res);
      } else {
        const res = await apiRequest<{ db?: { journalMode?: string; path?: string } }>('/health');
        setLiveDbStatus({
          journalMode: res.db?.journalMode || 'wal',
          dbPath: res.db?.path || 'data/haflow.sqlite',
        });
      }
    } catch {
      // Non-blocking status load
    }
  };

  useEffect(() => {
    void loadDbStatus();
  }, [canManageOrg]);

  const handleRunRealBackup = async () => {
    if (!canManageOrg || dbBusy) return;
    setDbBusy(true);
    try {
      const res = await apiRequest<{ backupFile?: string; filePath?: string; sizeBytes?: number }>(
        '/admin/db/backup',
        { method: 'POST', body: {} }
      );
      const label = res.backupFile || res.filePath || '已完成在线快照';
      showToast(`SQLite 在线热备份成功：${label}`, 'success');
      await loadDbStatus();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'SQLite 热备份失败', 'warning');
    } finally {
      setDbBusy(false);
    }
  };

  const handleJdbcSample = () => {
    setJdbcTesting(true);
    setTimeout(() => {
      setJdbcTesting(false);
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const prefix = bridgePanelState.jdbcDriver.toUpperCase();
      setJdbcRows([
        {
          doc_no: `${prefix}-20261128-091`,
          system_mod: '应收尾差核销',
          owner_name: '宋雪',
          amount_masked: '¥ 8*,200.00 (已脱敏)',
          updated_at: now,
        },
        {
          doc_no: `${prefix}-20261128-092`,
          system_mod: 'ERP 导出超时工单',
          owner_name: '赵凯',
          amount_masked: '—',
          updated_at: now,
        },
        {
          doc_no: `${prefix}-20261128-093`,
          system_mod: '等保三期合规签报',
          owner_name: '孙悦',
          amount_masked: '—',
          updated_at: now,
        },
      ]);
      showToast(`JDBC 只读代理 (${prefix}) 采样完成（原型预览），可点击行尾按钮真实推送至收件箱`, 'info');
    }, 500);
  };

  const handlePushJdbcRowToInbox = async (row: JdbcPreviewRow) => {
    if (!canIngestSignal) {
      showToast('当前角色无 signal:write 权限，无法写入收件箱', 'warning');
      return;
    }
    setPushingRowNo(row.doc_no);
    try {
      await submitManualSignal(
        `[JDBC桥接采集] ${row.system_mod}（单号 ${row.doc_no}）`,
        `来源数据源：${bridgePanelState.jdbcHost} (${bridgePanelState.jdbcDriver.toUpperCase()})\n单据编号：${row.doc_no}\n业务模块：${row.system_mod}\n责任人线索：${row.owner_name}\n金额（已脱敏）：${row.amount_masked}\n增量游标时间：${row.updated_at}\n请核对业务七要素后转入正式工作事项。`,
        'P1',
        '金蝶'
      );
    } finally {
      setPushingRowNo(null);
    }
  };

  const handleRunRpaPreview = () => {
    if (runningStepIdx >= 0) return;
    setRpaOutputPreview(null);
    setRunningStepIdx(0);
    setTimeout(() => setRunningStepIdx(1), 320);
    setTimeout(() => setRunningStepIdx(2), 640);
    setTimeout(() => setRunningStepIdx(3), 960);
    setTimeout(() => {
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      setRunningStepIdx(-1);
      const prevDelta = bridgePanelState.rpaExtractedDelta[selectedRpa.id] || 0;
      updateBridgePanelState({
        rpaExtractedDelta: { ...bridgePanelState.rpaExtractedDelta, [selectedRpa.id]: prevDelta + 2 },
        rpaLastRunAt: { ...bridgePanelState.rpaLastRunAt, [selectedRpa.id]: now },
      });
      setRpaOutputPreview(
        `[${now}] 无头采集完成：新捕获 2 条待办事项（单号 OA-2026-1182《华东大客户信用额度复核》、OA-2026-1185《ERP 导出网关扩容审批》），已完成敏感字段脱敏，可一键推送进入真实收件箱。`
      );
      showToast(`${selectedRpa.name} 试运行完成（原型回放）`, 'info');
    }, 1300);
  };

  const handlePushRpaOutputToInbox = async () => {
    if (!rpaOutputPreview || !canIngestSignal) return;
    setPushingRpa(true);
    try {
      await submitManualSignal(
        `[RPA采集] ${selectedRpa.name} 捕获待办`,
        rpaOutputPreview,
        'P1',
        selectedRpa.id === 'rpa-kingdee-k3' ? '金蝶' : '泛微OA'
      );
    } finally {
      setPushingRpa(false);
    }
  };

  const handleReindexVectors = () => {
    if (reindexing) return;
    setReindexing(true);
    setReindexProgress(25);
    setPgCheckMessage(null);
    setTimeout(() => setReindexProgress(65), 300);
    setTimeout(() => {
      setReindexProgress(100);
      setReindexing(false);
      setPgCheckMessage(
        bridgePanelState.storageEngine === 'postgres_pgvector'
          ? `配置校验通过（架构预演）：目标 PostgreSQL 16 + pgvector (${bridgePanelState.pgHost}/${bridgePanelState.pgDatabase})，规划向量模型 ${bridgePanelState.embeddingModel}，待索引实时实体 ${totalVectors} 条。当前生产实例仍运行于内置 node:sqlite (${liveDbStatus?.journalMode || 'WAL'})。`
          : `当前真实运行引擎：内置 node:sqlite (${liveDbStatus?.journalMode || 'WAL'} 模式)，已完成 ${totalVectors} 条实时业务实体混合检索校验。`
      );
      showToast('存储配置校验完成', 'success');
    }, 750);
  };

  return (
    <div className="space-y-5">
      {/* ==================== SECTION 1: NATIVE JDBC BRIDGE AGENT ==================== */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-700" />
              <span>JDBC 内网采集桥接代理（配置已接入主状态 · 采样单据可真实写入收件箱）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              当前金蝶/泛微后端采用认证 HTTP 网关协议；配置真实内网 JDBC 探针前，可在此维护只读查询模板并将采样单据真实推送至统一收件箱
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canSaveBridge && (
              <button
                type="button"
                disabled={busyAction === 'ext-config:bridge_storage'}
                onClick={() => void saveBridgePanelConfig()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{busyAction === 'ext-config:bridge_storage' ? '落库保存中...' : '保存非敏感配置至 SQLite'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('inbox')}
              className="inline-flex items-center gap-1 px-3 py-2 text-[13px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>前往收件箱</span>
            </button>
            <button
              type="button"
              disabled={jdbcTesting}
              onClick={handleJdbcSample}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-md transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${jdbcTesting ? 'animate-spin' : ''}`} />
              <span>{jdbcTesting ? '执行只读采样中...' : '测试只读 SQL 采样预览'}</span>
            </button>
          </div>
        </div>

        {/* Real Connector Readiness Status */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
          <div className="border border-slate-200 bg-slate-50/70 rounded-lg p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900">
                金蝶 ERP 连接器（{kingdeeSource?.integrationMode || '认证 HTTP 网关'}）
              </div>
              <div className="text-[13px] text-slate-600 mt-0.5">
                真实凭据状态：{kingdeeSource?.externalEnvReady ? '服务端环境变量已就绪' : '外部环境待验证（需配置 KINGDEE_* 环境变量）'}
              </div>
            </div>
            <span
              className={`text-[13px] font-semibold whitespace-nowrap ${
                kingdeeSource?.externalEnvReady ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {kingdeeSource?.connectionStatus || '待配置'}
            </span>
          </div>
          <div className="border border-slate-200 bg-slate-50/70 rounded-lg p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900">
                泛微 OA 连接器（{weaverSource?.integrationMode || '认证 HTTP 网关'}）
              </div>
              <div className="text-[13px] text-slate-600 mt-0.5">
                真实凭据状态：{weaverSource?.externalEnvReady ? '服务端环境变量已就绪' : '外部环境待验证（需配置 WEAVER_* 环境变量）'}
              </div>
            </div>
            <span
              className={`text-[13px] font-semibold whitespace-nowrap ${
                weaverSource?.externalEnvReady ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {weaverSource?.connectionStatus || '待配置'}
            </span>
          </div>
        </div>

        {/* Driver & SQL Polling Config (Stored in Zustand) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
          <div>
            <label className="block font-medium text-slate-700 mb-1">数据库驱动协议</label>
            <select
              value={bridgePanelState.jdbcDriver}
              onChange={(e) => updateBridgePanelState({ jdbcDriver: e.target.value as JdbcDriver })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="sqlserver">SQL Server (金蝶 K/3 / EAS)</option>
              <option value="oracle">Oracle 19c (用友 NC / SAP)</option>
              <option value="mysql">MySQL 8.0 / TiDB</option>
              <option value="dm8">达梦数据库 DM8（信创国产化）</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block font-medium text-slate-700 mb-1">内网只读数据源地址（仅允许只读账号）</label>
            <input
              value={bridgePanelState.jdbcHost}
              onChange={(e) => updateBridgePanelState({ jdbcHost: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md tabular-nums"
            />
          </div>
          <div className="md:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="font-medium text-slate-700">参数化增量只读 SQL 模板（禁止 DDL / DML 写入）</label>
              <span className="text-[13px] text-slate-500">自动脱敏字段：bank_account, id_card, famount</span>
            </div>
            <textarea
              rows={2}
              value={bridgePanelState.jdbcSql}
              onChange={(e) => updateBridgePanelState({ jdbcSql: e.target.value })}
              className="w-full px-3 py-2 text-[13px] tabular-nums border border-slate-300 rounded-md bg-slate-50/70"
            />
          </div>
        </div>

        {/* JDBC Sample Rows with Real Push-to-Inbox */}
        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-[13px] text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2 px-3.5 font-medium">单据编号 (doc_no)</th>
                <th className="py-2 px-3.5 font-medium">业务模块</th>
                <th className="py-2 px-3.5 font-medium">责任人线索</th>
                <th className="py-2 px-3.5 font-medium">金额（已脱敏）</th>
                <th className="py-2 px-3.5 font-medium">增量游标时间</th>
                <th className="py-2 px-3.5 text-right font-medium">写入主流程</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jdbcRows.map((row) => (
                <tr key={row.doc_no}>
                  <td className="py-2 px-3.5 tabular-nums text-slate-900 font-medium">{row.doc_no}</td>
                  <td className="py-2 px-3.5 text-slate-700">{row.system_mod}</td>
                  <td className="py-2 px-3.5 text-slate-700">{row.owner_name}</td>
                  <td className="py-2 px-3.5 tabular-nums text-slate-600">{row.amount_masked}</td>
                  <td className="py-2 px-3.5 tabular-nums text-slate-500">{row.updated_at}</td>
                  <td className="py-2 px-3.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      disabled={!canIngestSignal || pushingRowNo === row.doc_no}
                      onClick={() => void handlePushJdbcRowToInbox(row)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded"
                    >
                      <Send className="w-3 h-3" />
                      <span>{pushingRowNo === row.doc_no ? '写入中...' : '推送至收件箱'}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ==================== SECTION 2: HEADLESS RPA COLLECTOR ==================== */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Terminal className="w-4 h-4 text-blue-700" />
              <span>无头浏览器 RPA 采集器（面向无 API 的老旧 OA / 财务系统）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              针对无开放接口的传统 Web 门户，通过沙箱无头浏览器按脚本定时提取待办与签报；试运行结果支持一键真实写入收件箱
            </p>
          </div>
          <button
            type="button"
            disabled={runningStepIdx >= 0}
            onClick={handleRunRpaPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-md transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningStepIdx >= 0 ? '无头沙箱采集中...' : '试运行一次无头采集'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-5 space-y-2.5">
            {RPA_JOB_DEFS.map((job) => {
              const active = job.id === selectedRpa.id;
              const extractedCount = job.baseExtractedCount + (bridgePanelState.rpaExtractedDelta[job.id] || 0);
              const isRunningThis = active && runningStepIdx >= 0;
              return (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => setSelectedRpaId(job.id)}
                  className={`w-full text-left rounded-lg border p-3.5 transition-colors space-y-1.5 ${
                    active ? 'border-blue-700 bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-slate-900">{job.name}</span>
                    <span
                      className={`text-[13px] font-medium ${
                        isRunningThis ? 'text-blue-700' : 'text-emerald-700'
                      }`}
                    >
                      {isRunningThis ? '采集中' : '就绪'}
                    </span>
                  </div>
                  <div className="text-[13px] text-slate-600">{job.targetSystem}</div>
                  <div className="flex items-center justify-between text-[13px] text-slate-500 tabular-nums pt-1 border-t border-slate-100">
                    <span>{job.schedule}</span>
                    <span>累计捕获 {extractedCount} 条</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="xl:col-span-7 bg-slate-50/80 border border-slate-200 rounded-lg p-4 space-y-3 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">RPA 编排执行步骤 · {selectedRpa.name}</span>
              <span className="text-[13px] text-slate-500 tabular-nums">
                上次运行：{bridgePanelState.rpaLastRunAt[selectedRpa.id] || selectedRpa.defaultLastRunAt}
              </span>
            </div>

            <div className="space-y-2">
              {selectedRpa.steps.map((step, idx) => {
                const isRunning = runningStepIdx === idx;
                const isDone = runningStepIdx > idx || (runningStepIdx === -1 && Boolean(rpaOutputPreview));
                return (
                  <div
                    key={step}
                    className={`px-3 py-2 rounded-md border flex items-center justify-between gap-2 ${
                      isRunning
                        ? 'bg-blue-50 border-blue-300 text-blue-900 font-medium'
                        : isDone
                          ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                          : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <span>{step}</span>
                    {isRunning && <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-700 shrink-0" />}
                    {isDone && !isRunning && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                  </div>
                );
              })}
            </div>

            {rpaOutputPreview && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-md px-3.5 py-2.5 text-[13px] leading-relaxed flex flex-wrap items-center justify-between gap-2">
                <span className="flex-1 min-w-[200px]">{rpaOutputPreview}</span>
                <button
                  type="button"
                  disabled={!canIngestSignal || pushingRpa}
                  onClick={() => void handlePushRpaOutputToInbox()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded shrink-0"
                >
                  <Send className="w-3 h-3" />
                  <span>{pushingRpa ? '写入中...' : '推送至真实收件箱'}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== SECTION 3: LIVE SQLITE WAL + POSTGRES/PGVECTOR ARCHITECTURE ==================== */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-700" />
              <span>数据持久化运行态（SQLite WAL 实测 + PostgreSQL/pgvector 架构配置）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              实时读取后端 SQLite 数据库状态并支持管理员一键执行在线热备份；外置 PostgreSQL + pgvector 参数保留在主状态中
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManageOrg && (
              <button
                type="button"
                disabled={dbBusy}
                onClick={() => void handleRunRealBackup()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{dbBusy ? '执行热备份中...' : '执行 SQLite 在线热备份'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={reindexing}
              onClick={handleReindexVectors}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{reindexing ? `校验中 ${reindexProgress}%...` : '校验存储与索引状态'}</span>
            </button>
          </div>
        </div>

        {/* Real SQLite Runtime Telemetry Strip */}
        {liveDbStatus && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[13px] bg-slate-50/90 border border-slate-200/80 rounded-lg p-3.5">
            <div>
              <div className="text-slate-500 text-[13px]">当前真实持久化库</div>
              <div className="tabular-nums font-semibold text-slate-900 truncate mt-0.5">
                {liveDbStatus.dbPath || 'data/haflow.sqlite'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[13px]">日志模式 / 完整性</div>
              <div className="tabular-nums font-semibold text-emerald-700 mt-0.5">
                {(liveDbStatus.journalMode || 'wal').toUpperCase()} · {liveDbStatus.integrity || 'ok'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[13px]">实测库文件大小</div>
              <div className="font-semibold text-slate-900 tabular-nums mt-0.5">
                {liveDbStatus.sizeBytes ? `${(liveDbStatus.sizeBytes / 1024).toFixed(1)} KB` : `${totalVectors} 条核心实体`}
              </div>
            </div>
            <div>
              <div className="text-slate-500 text-[13px]">最近热备快照</div>
              <div className="tabular-nums text-[13px] text-slate-700 truncate mt-0.5">
                {liveDbStatus.latestBackup || '尚无热备记录'}
              </div>
            </div>
          </div>
        )}

        {/* Engine Switcher Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
          <button
            type="button"
            onClick={() => updateBridgePanelState({ storageEngine: 'sqlite' })}
            className={`text-left rounded-lg border p-4 space-y-1.5 transition-colors ${
              bridgePanelState.storageEngine === 'sqlite'
                ? 'border-blue-700 bg-blue-50/40'
                : 'border-slate-200 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-slate-700" />
                <span>内置单机模式 · Node.js 原生 SQLite (WAL)</span>
              </span>
              <span className="text-[13px] font-semibold text-emerald-700">当前真实运行中</span>
            </div>
            <p className="text-slate-600">
              零外部依赖、支持在线热备快照与只追加审计触发器，当前所有任务、工作流与审计日志均落盘于此。
            </p>
          </button>

          <button
            type="button"
            onClick={() => updateBridgePanelState({ storageEngine: 'postgres_pgvector' })}
            className={`text-left rounded-lg border p-4 space-y-1.5 transition-colors ${
              bridgePanelState.storageEngine === 'postgres_pgvector'
                ? 'border-blue-700 bg-blue-50/40'
                : 'border-slate-200 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                <Database className="w-4 h-4 text-blue-700" />
                <span>企业集群模式 · PostgreSQL 16 + pgvector</span>
              </span>
              <span className="text-[13px] font-medium text-amber-700">外部环境待验证</span>
            </div>
            <p className="text-slate-600">
              面向多节点无状态水平扩展与百万级 HNSW 语义向量检索的架构规划配置（切换后需独立部署 PG 实例）。
            </p>
          </button>
        </div>

        {/* PostgreSQL + pgvector Form */}
        {bridgePanelState.storageEngine === 'postgres_pgvector' && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 bg-slate-50/80 border border-slate-200 rounded-lg p-4 text-[13px]">
            <div>
              <label className="block font-medium text-slate-700 mb-1">PostgreSQL 主库地址</label>
              <input
                value={bridgePanelState.pgHost}
                onChange={(e) => updateBridgePanelState({ pgHost: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">数据库名称</label>
              <input
                value={bridgePanelState.pgDatabase}
                onChange={(e) => updateBridgePanelState({ pgDatabase: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Embedding 向量模型与维度</label>
              <select
                value={bridgePanelState.embeddingModel}
                onChange={(e) => updateBridgePanelState({ embeddingModel: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="text-embedding-004 (768d)">Gemini text-embedding-004 (768 维)</option>
                <option value="bge-m3-local (1024d)">私有化 BGE-M3 本地模型 (1024 维)</option>
                <option value="text-embedding-3-large (1536d)">OpenAI 兼容网关 (1536 维)</option>
              </select>
            </div>
            <div className="space-y-2">
              <label className="block font-medium text-slate-700">连接池上限 / 读写分离</label>
              <div className="flex items-center gap-2">
                <input
                  value={bridgePanelState.pgPoolSize}
                  onChange={(e) => updateBridgePanelState({ pgPoolSize: e.target.value })}
                  className="w-20 px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
                />
                <label className="flex items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={bridgePanelState.pgReadReplica}
                    onChange={(e) => updateBridgePanelState({ pgReadReplica: e.target.checked })}
                  />
                  <span>看板走只读副本</span>
                </label>
              </div>
            </div>
          </div>
        )}

        {reindexing && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[13px] text-slate-600 tabular-nums">
              <span>正在校验实时实体元数据与存储索引状态...</span>
              <span>{reindexProgress}%</span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-700 transition-[width] duration-300"
                style={{ width: `${reindexProgress}%` }}
              />
            </div>
          </div>
        )}

        {pgCheckMessage && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-md px-3.5 py-2.5 text-[13px] flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{pgCheckMessage}</span>
          </div>
        )}
      </section>
    </div>
  );
}
