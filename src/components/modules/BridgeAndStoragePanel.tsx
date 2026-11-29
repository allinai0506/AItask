import {
  CheckCircle2,
  Database,
  HardDrive,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';

type JdbcDriver = 'sqlserver' | 'oracle' | 'mysql' | 'dm8';
type StorageEngine = 'sqlite' | 'postgres_pgvector';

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
  schedule: string;
  status: '就绪' | '采集中' | '最近成功';
  lastRunAt: string;
  extractedCount: number;
  steps: string[];
}

const INITIAL_RPA_JOBS: RpaBotJob[] = [
  {
    id: 'rpa-weaver-oa',
    name: '老版泛微 OA 待办与签报无头采集',
    targetSystem: '泛微 Ecology 8.0（无开放 REST API）',
    schedule: '每 10 分钟定时轮询',
    status: '最近成功',
    lastRunAt: '2026-11-28 06:10:04',
    extractedCount: 14,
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
    schedule: '每日 08:30 / 17:30 巡检',
    status: '就绪',
    lastRunAt: '2026-11-27 17:30:19',
    extractedCount: 6,
    steps: [
      '1. 通过内网桥接代理建立加密隧道访问财务门户',
      '2. 切换账套至「华东区主账套」并筛选未核销尾差记录',
      '3. 自动脱敏银行账号并导出结构化 JSON 明细',
      '4. 推送至风控与 AI 工作发现引擎自动聚簇建项',
    ],
  },
];

export function BridgeAndStoragePanel() {
  const { workItems, signals, evidence, discoveries, showToast } = useAppStore();

  // 1. JDBC Bridge Agent state
  const [jdbcDriver, setJdbcDriver] = useState<JdbcDriver>('sqlserver');
  const [jdbcHost, setJdbcHost] = useState('10.20.4.18:1433/Kingdee_EAS_Prod');
  const [jdbcSql, setJdbcSql] = useState(
    'SELECT TOP 20 fnumber AS doc_no, fmodule AS system_mod, fcreator AS owner_name, famount AS amount_masked, fmodifytime AS updated_at FROM t_ar_reconcile WHERE fmodifytime > :last_cursor ORDER BY fmodifytime ASC'
  );
  const [jdbcTesting, setJdbcTesting] = useState(false);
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

  // 2. RPA Headless Collector state
  const [rpaJobs, setRpaJobs] = useState<RpaBotJob[]>(INITIAL_RPA_JOBS);
  const [selectedRpaId, setSelectedRpaId] = useState<string>(INITIAL_RPA_JOBS[0].id);
  const [runningStepIdx, setRunningStepIdx] = useState<number>(-1);
  const [rpaOutputPreview, setRpaOutputPreview] = useState<string | null>(null);

  // 3. External PostgreSQL + pgvector Storage Architecture state
  const [storageEngine, setStorageEngine] = useState<StorageEngine>('postgres_pgvector');
  const [pgHost, setPgHost] = useState('pg-ha-cluster.xinghai.internal:5432');
  const [pgDatabase, setPgDatabase] = useState('haflow_enterprise_prod');
  const [pgPoolSize, setPgPoolSize] = useState('32');
  const [pgReadReplica, setPgReadReplica] = useState(true);
  const [embeddingModel, setEmbeddingModel] = useState('text-embedding-004 (768d)');
  const [reindexing, setReindexing] = useState(false);
  const [reindexProgress, setReindexProgress] = useState(0);
  const [pgCheckMessage, setPgCheckMessage] = useState<string | null>(null);

  const selectedRpa = rpaJobs.find((j) => j.id === selectedRpaId) || rpaJobs[0];
  const totalVectors = workItems.length + signals.length + evidence.length + discoveries.length;

  const handleJdbcSample = () => {
    setJdbcTesting(true);
    setTimeout(() => {
      setJdbcTesting(false);
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      setJdbcRows([
        {
          doc_no: `${jdbcDriver.toUpperCase()}-20261128-091`,
          system_mod: '应收尾差核销',
          owner_name: '宋雪',
          amount_masked: '¥ 8*,200.00 (已脱敏)',
          updated_at: now,
        },
        {
          doc_no: `${jdbcDriver.toUpperCase()}-20261128-092`,
          system_mod: 'ERP 导出超时工单',
          owner_name: '赵凯',
          amount_masked: '—',
          updated_at: now,
        },
        {
          doc_no: `${jdbcDriver.toUpperCase()}-20261128-093`,
          system_mod: '等保三期合规签报',
          owner_name: '孙悦',
          amount_masked: '—',
          updated_at: now,
        },
      ]);
      showToast(`JDBC 只读代理 (${jdbcDriver.toUpperCase()}) 采样成功（原型演示），返回 3 条脱敏记录`);
    }, 600);
  };

  const handleRunRpaPreview = () => {
    if (runningStepIdx >= 0) return;
    setRpaOutputPreview(null);
    setRpaJobs((prev) =>
      prev.map((j) => (j.id === selectedRpa.id ? { ...j, status: '采集中' } : j))
    );
    setRunningStepIdx(0);
    setTimeout(() => setRunningStepIdx(1), 380);
    setTimeout(() => setRunningStepIdx(2), 760);
    setTimeout(() => setRunningStepIdx(3), 1140);
    setTimeout(() => {
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      setRunningStepIdx(-1);
      setRpaJobs((prev) =>
        prev.map((j) =>
          j.id === selectedRpa.id
            ? { ...j, status: '最近成功', lastRunAt: now, extractedCount: j.extractedCount + 2 }
            : j
        )
      );
      setRpaOutputPreview(
        `[${now}] 无头采集完成：新捕获 2 条待办事项（单号 OA-2026-1182《华东大客户信用额度复核》、OA-2026-1185《ERP 导出网关扩容审批》），已完成敏感字段脱敏并排队等待进入收件箱。`
      );
      showToast(`${selectedRpa.name} 试运行完成（原型回放）`);
    }, 1550);
  };

  const handleReindexVectors = () => {
    if (reindexing) return;
    setReindexing(true);
    setReindexProgress(22);
    setPgCheckMessage(null);
    setTimeout(() => setReindexProgress(58), 350);
    setTimeout(() => setReindexProgress(89), 700);
    setTimeout(() => {
      setReindexProgress(100);
      setReindexing(false);
      setPgCheckMessage(
        storageEngine === 'postgres_pgvector'
          ? `配置校验通过（原型预览）：PostgreSQL 16 + pgvector (HNSW m=16, ef_construction=64) 已模拟索引 ${totalVectors} 条企业实体的 768 维语义向量。生产环境配置 DATABASE_URL 后即可无缝切换。`
          : `当前运行模式：单机内置 node:sqlite (WAL 模式)，已完成 ${totalVectors} 条实体本地混合检索快照校准。`
      );
      showToast('存储配置校验与向量索引重建演示完成');
    }, 1050);
  };

  return (
    <div className="space-y-5">
      {/* ==================== SECTION 1: NATIVE JDBC BRIDGE AGENT ==================== */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Server className="w-4 h-4 text-blue-700" />
              <span>原生 JDBC 内网采集桥接代理（金蝶 / 用友 / 老旧 ERP 直连）</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              通过部署在企业内网的只读 JDBC Bridge Agent，在零公网暴露前提下安全拉取 ERP/财务表增量数据并自动脱敏（原型控制台）
            </p>
          </div>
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

        {/* Edge Bridge Nodes */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
          <div className="border border-emerald-200 bg-emerald-50/40 rounded-lg p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900 font-mono">hz-idc-bridge-01.xinghai.internal</div>
              <div className="text-[12px] text-slate-600 mt-0.5">
                杭州主数据中心 · 只读连接池 8/16 · 支持 SQL Server / Oracle / DM8
              </div>
            </div>
            <span className="text-[12px] font-semibold text-emerald-700 whitespace-nowrap">桥接节点在线（原型）</span>
          </div>
          <div className="border border-slate-200 bg-slate-50/70 rounded-lg p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900 font-mono">sh-factory-bridge-02.xinghai.internal</div>
              <div className="text-[12px] text-slate-600 mt-0.5">
                上海工厂 MES/ERP 隔离网段 · 出站白名单 mTLS 双向认证
              </div>
            </div>
            <span className="text-[12px] font-medium text-amber-700 whitespace-nowrap">待内网部署探针</span>
          </div>
        </div>

        {/* Driver & SQL Polling Config */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[13px]">
          <div>
            <label className="block font-medium text-slate-700 mb-1">数据库驱动协议</label>
            <select
              value={jdbcDriver}
              onChange={(e) => setJdbcDriver(e.target.value as JdbcDriver)}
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
              value={jdbcHost}
              onChange={(e) => setJdbcHost(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
            />
          </div>
          <div className="md:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="font-medium text-slate-700">参数化增量只读 SQL 模板（禁止 DDL / DML 写入）</label>
              <span className="text-[12px] text-slate-500">自动脱敏字段：bank_account, id_card, famount</span>
            </div>
            <textarea
              rows={2}
              value={jdbcSql}
              onChange={(e) => setJdbcSql(e.target.value)}
              className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-md bg-slate-50/70"
            />
          </div>
        </div>

        {/* JDBC Sample Rows */}
        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-[13px] text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2 px-3.5 font-medium">单据编号 (doc_no)</th>
                <th className="py-2 px-3.5 font-medium">业务模块</th>
                <th className="py-2 px-3.5 font-medium">责任人</th>
                <th className="py-2 px-3.5 font-medium">金额（自动脱敏）</th>
                <th className="py-2 px-3.5 font-medium">增量游标时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jdbcRows.map((row) => (
                <tr key={row.doc_no}>
                  <td className="py-2 px-3.5 font-mono text-slate-900 font-medium">{row.doc_no}</td>
                  <td className="py-2 px-3.5 text-slate-700">{row.system_mod}</td>
                  <td className="py-2 px-3.5 text-slate-700">{row.owner_name}</td>
                  <td className="py-2 px-3.5 tabular-nums text-slate-600">{row.amount_masked}</td>
                  <td className="py-2 px-3.5 tabular-nums text-slate-500">{row.updated_at}</td>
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
              针对无开放接口的传统 Web 门户，通过沙箱无头浏览器按脚本定时提取待办与签报，全程留痕审计（原型回放）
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
            {rpaJobs.map((job) => {
              const active = job.id === selectedRpa.id;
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
                      className={`text-[12px] font-medium ${
                        job.status === '采集中'
                          ? 'text-blue-700'
                          : job.status === '最近成功'
                            ? 'text-emerald-700'
                            : 'text-slate-600'
                      }`}
                    >
                      {job.status}
                    </span>
                  </div>
                  <div className="text-[12px] text-slate-600">{job.targetSystem}</div>
                  <div className="flex items-center justify-between text-[12px] text-slate-500 tabular-nums pt-1 border-t border-slate-100">
                    <span>{job.schedule}</span>
                    <span>累计捕获 {job.extractedCount} 条</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="xl:col-span-7 bg-slate-50/80 border border-slate-200 rounded-lg p-4 space-y-3 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">RPA 编排执行步骤 · {selectedRpa.name}</span>
              <span className="text-[12px] text-slate-500 tabular-nums">上次运行：{selectedRpa.lastRunAt}</span>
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
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-md px-3.5 py-2.5 text-[12px] leading-relaxed">
                {rpaOutputPreview}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== SECTION 3: POSTGRESQL + PGVECTOR STORAGE ARCHITECTURE ==================== */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-700" />
              <span>数据持久化引擎与 pgvector 向量存储架构</span>
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              当前原型运行于内置单机 SQLite（WAL 模式）；企业级高可用与大规模语义向量检索支持平滑切换至外置 PostgreSQL + pgvector
            </p>
          </div>
          <button
            type="button"
            disabled={reindexing}
            onClick={handleReindexVectors}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 rounded-md transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{reindexing ? `向量索引重建中 ${reindexProgress}%...` : '校验存储配置并重建向量索引'}</span>
          </button>
        </div>

        {/* Engine Switcher Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
          <button
            type="button"
            onClick={() => setStorageEngine('sqlite')}
            className={`text-left rounded-lg border p-4 space-y-1.5 transition-colors ${
              storageEngine === 'sqlite' ? 'border-blue-700 bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-slate-700" />
                <span>内置单机模式 · Node.js 原生 SQLite (WAL)</span>
              </span>
              <span className="text-[12px] font-semibold text-emerald-700">当前运行中</span>
            </div>
            <p className="text-slate-600">
              零外部依赖、开箱即用、支持热备快照与只追加审计触发器，适合中小团队及 POC 原型快速交付。
            </p>
          </button>

          <button
            type="button"
            onClick={() => setStorageEngine('postgres_pgvector')}
            className={`text-left rounded-lg border p-4 space-y-1.5 transition-colors ${
              storageEngine === 'postgres_pgvector'
                ? 'border-blue-700 bg-blue-50/40'
                : 'border-slate-200 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                <Database className="w-4 h-4 text-blue-700" />
                <span>企业集群模式 · PostgreSQL 16 + pgvector</span>
              </span>
              <span className="text-[12px] font-medium text-blue-700">企业高可用架构（原型配置）</span>
            </div>
            <p className="text-slate-600">
              支持多节点无状态水平扩展、主从读写分离与百万级 HNSW 语义向量检索，满足大型集团私有化部署要求。
            </p>
          </button>
        </div>

        {/* PostgreSQL + pgvector Form */}
        {storageEngine === 'postgres_pgvector' && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 bg-slate-50/80 border border-slate-200 rounded-lg p-4 text-[13px]">
            <div>
              <label className="block font-medium text-slate-700 mb-1">PostgreSQL 主库地址</label>
              <input
                value={pgHost}
                onChange={(e) => setPgHost(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">数据库名称</label>
              <input
                value={pgDatabase}
                onChange={(e) => setPgDatabase(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Embedding 向量模型与维度</label>
              <select
                value={embeddingModel}
                onChange={(e) => setEmbeddingModel(e.target.value)}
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
                  value={pgPoolSize}
                  onChange={(e) => setPgPoolSize(e.target.value)}
                  className="w-20 px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white tabular-nums"
                />
                <label className="flex items-center gap-1.5 text-slate-700">
                  <input
                    type="checkbox"
                    checked={pgReadReplica}
                    onChange={(e) => setPgReadReplica(e.target.checked)}
                  />
                  <span>看板走只读副本</span>
                </label>
              </div>
            </div>
          </div>
        )}

        {/* Vector Index Progress & Diagnostics */}
        {reindexing && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px] text-slate-600 tabular-nums">
              <span>正在对任务、会议纪要、交付证据与 AI 发现生成向量嵌入并构建 HNSW 索引...</span>
              <span>{reindexProgress}%</span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-700 transition-all duration-300"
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
