import {
  Calculator,
  Cpu,
  Database,
  FileSearch,
  Monitor,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Upload,
} from 'lucide-react';
import { FormEvent, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import {
  btnPrimary,
  btnSecondary,
  Card,
  KpiStrip,
  TabStrip,
} from '../shared/ui';

function Badge(props: { tone: 'green' | 'amber' | 'blue' | 'gray'; children: ReactNode }) {
  const cls =
    props.tone === 'green'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : props.tone === 'amber'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : props.tone === 'blue'
      ? 'bg-[#EEF4FC] text-[#1D4E89] border-[#C9DCF5]'
      : 'bg-slate-100 text-slate-600 border-slate-200';
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>
      {props.children}
    </span>
  );
}

type M2SubTab = 'sandbox' | 'semantic' | 'hybrid_rag' | 'cs_agent';
type SandboxDriver = 'local_isolated_python' | 'docker_restricted' | 'e2b_firecracker';
type SandboxTask = 'attribution' | 'anomaly_detection' | 'trend_forecast' | 'custom_safe_python';

interface SandboxOverview {
  activeDriver: SandboxDriver;
  drivers: Array<{
    id: SandboxDriver;
    name: string;
    license: string;
    ready: boolean;
    requiresKvm: boolean;
    externalEnvRequired?: boolean;
    isolation: string;
  }>;
  metrics: {
    totalRuns: number;
    blockedRuns: number;
    runnerCodeHash: string;
  };
  recentRuns: Array<{
    id: string;
    driver: string;
    taskType: string;
    inputHash: string;
    codeHash: string;
    status: string;
    durationMs: number;
    errorMessage?: string;
    actorName: string;
    createdAt: string;
  }>;
}

interface SemanticOverview {
  cubeLayer: {
    engine: string;
    license: string;
    gitRulesRepo: string;
    oltpDirectQueryBlocked: boolean;
  };
  analyticalMirror: {
    engine: string;
    snapshotRowCount: number;
    latestSync: {
      batchId: string;
      rowCount: number;
      durationMs: number;
      triggeredBy: string;
      syncedAt: string;
    } | null;
    clickhouseStatus: string;
  };
  metrics: Array<{
    id: string;
    metricKey: string;
    name: string;
    cubeName: string;
    version: string;
    gitRuleRef: string;
    formulaDesc: string;
    aggregationType: string;
    allowedDimensions: string[];
    unit: string;
    ownerDept: string;
  }>;
}

interface HybridRagOverview {
  engine: {
    parserCompat: string;
    retrievalMode: string;
    wideTableMode: string;
    externalOcrService: string;
    licenseCompliance: string;
  };
  stats: {
    activeChunks: number;
    supersededChunks: number;
    wideRowCount: number;
  };
  documents: Array<{
    docKey: string;
    title: string;
    version: string;
    sha256: string;
    status: string;
    confidentialityLevel: string;
    chunkCount: number;
    updatedAt: string;
  }>;
}

interface CsOverview {
  engine: {
    framework: string;
    visualFallbackModels: Array<{ id: string; name: string; license: string }>;
    windowsHostDaemonStatus: string;
    hitlHardEnforced: boolean;
    targetAccuracyGatePct: number;
  };
  deliveryTiers: Record<string, { label: string; applicableScenarios: string; writePolicy: string }>;
  stats: {
    scriptCount: number;
    totalRuns: number;
    avgAccuracyPct: number;
    meetsAccuracyGate: boolean;
  };
  scripts: Array<{
    id: string;
    appName: string;
    appKind: string;
    deliveryTier: string;
    name: string;
    description: string;
    visualFallbackModel: string;
    version: string;
    hitlEnforced: boolean;
    runCount: number;
    successCount: number;
    accuracyRate: number;
    uiaSteps: Array<{
      stepNo: number;
      label: string;
      controlAutomationId: string;
      controlType: string;
      action: string;
      isWriteAction: boolean;
    }>;
  }>;
}

const DEFAULT_ATTRIBUTION_PAYLOAD = JSON.stringify(
  {
    title: 'Q2 交付延期工时归因拆解',
    items: [
      { name: '供应链备件延期', baseline: 120, current: 198 },
      { name: '跨部门审批等待', baseline: 85, current: 112 },
      { name: '现场施工变更', baseline: 60, current: 54 },
      { name: 'ERP对账异常', baseline: 45, current: 78 },
    ],
  },
  null,
  2
);

const DEFAULT_ANOMALY_PAYLOAD = JSON.stringify(
  {
    title: '日均逾期工单异常检测',
    zThreshold: 2.0,
    series: [
      { label: 'W1', value: 12 },
      { label: 'W2', value: 14 },
      { label: 'W3', value: 11 },
      { label: 'W4', value: 13 },
      { label: 'W5', value: 15 },
      { label: 'W6', value: 49 },
      { label: 'W7', value: 13 },
    ],
  },
  null,
  2
);

const DEFAULT_FORECAST_PAYLOAD = JSON.stringify(
  {
    title: '未来 3 周完成率趋势预测',
    horizon: 3,
    series: [
      { label: 'W1', value: 71.2 },
      { label: 'W2', value: 74.5 },
      { label: 'W3', value: 77.8 },
      { label: 'W4', value: 80.1 },
      { label: 'W5', value: 83.4 },
    ],
  },
  null,
  2
);

const DEFAULT_CUSTOM_PYTHON_CODE = `# 仅允许 math / statistics / 纯数值计算，禁止 os / subprocess / open / 网络
vals = [185, 92, 50, 128]
result = {
    "contractTotalWan": round(sum(vals), 2),
    "meanWan": round(statistics.mean(vals), 2),
    "stdevWan": round(statistics.pstdev(vals), 2),
}`;

export function AiBaseM2Panel(props: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const { canManage, onSuccess, onError } = props;
  const [subTab, setSubTab] = useState<M2SubTab>('sandbox');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [sandboxOv, setSandboxOv] = useState<SandboxOverview | null>(null);
  const [semanticOv, setSemanticOv] = useState<SemanticOverview | null>(null);
  const [ragOv, setRagOv] = useState<HybridRagOverview | null>(null);
  const [csOv, setCsOv] = useState<CsOverview | null>(null);

  // M2.1 Sandbox form
  const [sbDriver, setSbDriver] = useState<SandboxDriver>('local_isolated_python');
  const [sbTask, setSbTask] = useState<SandboxTask>('attribution');
  const [sbPayloadText, setSbPayloadText] = useState(DEFAULT_ATTRIBUTION_PAYLOAD);
  const [sbCustomCode, setSbCustomCode] = useState(DEFAULT_CUSTOM_PYTHON_CODE);
  const [sbResult, setSbResult] = useState<Record<string, unknown> | null>(null);

  // M2.2 Semantic query form
  const [selectedMetricKey, setSelectedMetricKey] = useState('workitem_completion_rate');
  const [selectedGroupBy, setSelectedGroupBy] = useState('department_name');
  const [semanticResult, setSemanticResult] = useState<Record<string, unknown> | null>(null);

  // M2.3 Hybrid RAG & Wide table form
  const [ragQuery, setRagQuery] = useState('采购审批 50万元 SLA');
  const [ragHits, setRagHits] = useState<Array<Record<string, unknown>>>([]);
  const [wideMetricKey, setWideMetricKey] = useState('contract_amount_wan');
  const [wideResult, setWideResult] = useState<Record<string, unknown> | null>(null);
  const [ingestDocKey, setIngestDocKey] = useState('policy-procurement-approval');
  const [ingestVersion, setIngestVersion] = useState('v2.1');
  const [ingestTitle, setIngestTitle] = useState('集团采购审批分级与资金限额管理办法（2026 修订版）');
  const [ingestContent, setIngestContent] = useState(
    '第 1 条 审批阈值：单笔生产物资采购金额达到 80 万元及以上，须经部门负责人、财务总监与副总裁三级审批。\n\n第 4 条 SLA 响应时效：2 小时内响应，违约金比例：2.5%。'
  );

  // M2.4 C/S Pilot
  const [csDryRunResult, setCsDryRunResult] = useState<Record<string, unknown> | null>(null);
  const [simulateDrift, setSimulateDrift] = useState(true);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sb, sem, rag, cs] = await Promise.all([
        apiRequest<SandboxOverview>('/ai-base/m2/sandbox/overview', { skipCache: true }),
        apiRequest<SemanticOverview>('/ai-base/m2/semantic/overview', { skipCache: true }),
        apiRequest<HybridRagOverview>('/ai-base/m2/hybrid-rag/overview', { skipCache: true }),
        apiRequest<CsOverview>('/ai-base/m2/cs-agent/overview', { skipCache: true }),
      ]);
      setSandboxOv(sb);
      setSemanticOv(sem);
      setRagOv(rag);
      setCsOv(cs);
    } catch (err) {
      onErrorRef.current(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleTaskPresetChange = (nextTask: SandboxTask) => {
    setSbTask(nextTask);
    if (nextTask === 'attribution') setSbPayloadText(DEFAULT_ATTRIBUTION_PAYLOAD);
    else if (nextTask === 'anomaly_detection') setSbPayloadText(DEFAULT_ANOMALY_PAYLOAD);
    else if (nextTask === 'trend_forecast') setSbPayloadText(DEFAULT_FORECAST_PAYLOAD);
  };

  const handleRunSandbox = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('sandbox');
    try {
      let payload: Record<string, unknown> = {};
      if (sbTask === 'custom_safe_python') {
        payload = { code: sbCustomCode };
      } else {
        payload = JSON.parse(sbPayloadText) as Record<string, unknown>;
      }
      const res = await apiRequest<{
        run?: { status?: string; errorMessage?: string };
        externalEnvRequired?: boolean;
      }>('/ai-base/m2/sandbox/run', {
        method: 'POST',
        body: { driver: sbDriver, taskType: sbTask, payload },
      });
      setSbResult(res as Record<string, unknown>);
      if (res.externalEnvRequired || res.run?.status === 'external_env_required') {
        onError(new Error(res.run?.errorMessage || '所选外部沙箱驱动未配置（external_env_required），严禁伪造执行成功'));
      } else if (res.run?.status && res.run.status !== 'succeeded' && res.run.status !== 'completed') {
        onError(new Error(res.run?.errorMessage || `沙箱执行未完成（状态：${res.run.status}）`));
      } else {
        onSuccess('隔离 Python 沙箱计算完成，已生成可复现输入/代码 SHA-256 哈希');
      }
      await loadAll();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        onError(new Error(`安全硬拦截：${err.message}`));
      } else {
        onError(err);
      }
      await loadAll();
    } finally {
      setBusy(null);
    }
  };

  const handleSyncRoMirror = async () => {
    setBusy('sync_ro');
    try {
      const res = await apiRequest<{ batchId: string; rowCount: number; durationMs: number }>(
        '/ai-base/m2/semantic/sync',
        { method: 'POST', body: {} }
      );
      onSuccess(`只读分析镜像库同步完成（批次 ${res.batchId}，共 ${res.rowCount} 条，耗时 ${res.durationMs}ms）`);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleQuerySemantic = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('sem_query');
    try {
      const res = await apiRequest<Record<string, unknown>>('/ai-base/m2/semantic/query', {
        method: 'POST',
        body: {
          metricKey: selectedMetricKey,
          groupBy: selectedGroupBy === 'none' ? undefined : selectedGroupBy,
        },
      });
      setSemanticResult(res);
      onSuccess('已按轻语义层锁定口径从只读分析库完成查数');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleHybridSearch = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('rag_search');
    try {
      const res = await apiRequest<{ hits: Array<Record<string, unknown>> }>('/ai-base/m2/hybrid-rag/search', {
        method: 'POST',
        body: { query: ragQuery, topK: 6 },
      });
      setRagHits(res.hits || []);
      onSuccess(`混合检索完成，命中 ${res.hits?.length || 0} 条带 BBox 坐标的现行有效切片（0 废止召回）`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleWideQuery = async () => {
    setBusy('wide_query');
    try {
      const res = await apiRequest<Record<string, unknown>>('/ai-base/m2/hybrid-rag/wide-query', {
        method: 'POST',
        body: { metricKey: wideMetricKey },
      });
      setWideResult(res);
      onSuccess('跨文档结构化宽表精确 SQL 汇总完成');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleIngestDoc = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('rag_ingest');
    try {
      const res = await apiRequest<{
        deduplicated: boolean;
        supersededCount: number;
        insertedChunks: number;
        extractedWideRows: number;
      }>('/ai-base/m2/hybrid-rag/ingest', {
        method: 'POST',
        body: {
          docKey: ingestDocKey,
          title: ingestTitle,
          version: ingestVersion,
          content: ingestContent,
          confidentialityLevel: 'public',
        },
      });
      onSuccess(
        res.deduplicated
          ? 'SHA-256 哈希完全一致，已自动防重复入库'
          : `新版入库完成：新增 ${res.insertedChunks} 切片，旧版 ${res.supersededCount} 切片自动标为 superseded，抽取宽表 ${res.extractedWideRows} 行`
      );
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSimulateCsRun = async (scriptId: string, driftControlId?: string) => {
    setBusy(`cs_${scriptId}`);
    try {
      const res = await apiRequest<Record<string, unknown>>(`/ai-base/m2/cs-agent/scripts/${scriptId}/simulate-run`, {
        method: 'POST',
        body: {
          fieldValues: { materialCode: 'MAT-SOLAR-450W', quantity: 200, debitAmount: 58000 },
          simulateDriftedAutomationIds: simulateDrift && driftControlId ? [driftControlId] : [],
        },
      });
      setCsDryRunResult(res);
      onSuccess('C/S 固化脚本演练完成：写操作已 100% 截停并生成 HITL 人工确认卡');
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !sandboxOv) {
    return <Card className="p-6 text-sm text-[#465B78]">加载 M2 计算沙箱、轻语义层与 C/S 代理试点控制台...</Card>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#0F2544]">
            通用企业 AI 底座 · 阶段 2（M2：隔离计算沙箱 + 轻语义层 + BBox 混合检索 + C/S 试点）
          </h3>
          <p className="text-[12px] text-[#5B708E] mt-0.5">
            解决“跨系统算准数、不心算”与“无 API 老桌面端”两块硬骨头，全部计算与写操作均留痕可复现且不绕过 HITL 确认。
          </p>
        </div>
        <button type="button" onClick={() => void loadAll()} className={btnSecondary} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新状态</span>
        </button>
      </div>

      <KpiStrip
        items={[
          {
            label: 'M2.1 隔离沙箱运行 / 拦截',
            value: `${sandboxOv?.metrics.totalRuns ?? 0} / ${sandboxOv?.metrics.blockedRuns ?? 0}`,
            sub: 'Python 3 -I 无网受限',
          },
          {
            label: 'M2.2 锁定口径 / 只读镜像行',
            value: `${semanticOv?.metrics.length ?? 0} / ${semanticOv?.analyticalMirror.snapshotRowCount ?? 0}`,
            sub: '解耦生产 OLTP 表',
          },
          {
            label: 'M2.3 有效切片 / 废止覆盖 / 宽表',
            value: `${ragOv?.stats.activeChunks ?? 0} / ${ragOv?.stats.supersededChunks ?? 0} / ${ragOv?.stats.wideRowCount ?? 0}`,
            sub: 'SHA-256 + BBox 溯源',
          },
          {
            label: 'M2.4 C/S 固化脚本准确率',
            value: `${csOv?.stats.avgAccuracyPct ?? 100}%`,
            sub: csOv?.stats.meetsAccuracyGate ? '达标 (≥ 96% 门禁)' : '待优化 (< 96%)',
          },
        ]}
      />

      <TabStrip
        active={subTab}
        onChange={(id) => setSubTab(id as M2SubTab)}
        tabs={[
          { id: 'sandbox', label: 'M2.1 隔离 Python 计算沙箱' },
          { id: 'semantic', label: 'M2.2 只读分析库 & 轻语义层' },
          { id: 'hybrid_rag', label: 'M2.3 BBox 混合检索 & 宽表' },
          { id: 'cs_agent', label: 'M2.4 C/S 桌面代理试点 (UFO²)' },
        ]}
      />

      {/* ---- M2.1 Sandbox ---- */}
      {subTab === 'sandbox' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <Calculator className="w-4 h-4 text-[#21569E]" />
              <span>隔离 Python 沙箱计算（杜绝大模型心算）</span>
            </div>
            <form onSubmit={handleRunSandbox} className="space-y-3 text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">沙箱驱动抽象接口</span>
                  <select
                    value={sbDriver}
                    onChange={(e) => setSbDriver(e.target.value as SandboxDriver)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-white px-2.5 py-1.5 text-[13px]"
                  >
                    <option value="local_isolated_python">本地隔离 Python 3（MVP 零 KVM 默认）</option>
                    <option value="docker_restricted">无网只读 Docker / nsjail（需外部配置）</option>
                    <option value="e2b_firecracker">E2B Firecracker MicroVM（需 KVM 集群）</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">计算任务类型</span>
                  <select
                    value={sbTask}
                    onChange={(e) => handleTaskPresetChange(e.target.value as SandboxTask)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-white px-2.5 py-1.5 text-[13px]"
                  >
                    <option value="attribution">多维归因拆解 (Attribution)</option>
                    <option value="anomaly_detection">Z-Score + IQR 异常检测</option>
                    <option value="trend_forecast">OLS 趋势预测 + 95% 置信区间</option>
                    <option value="custom_safe_python">受限 AST 白名单自定义公式</option>
                  </select>
                </label>
              </div>

              {sbTask === 'custom_safe_python' ? (
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">
                    Python 计算代码（AST 白名单拦截 os/subprocess/open/网络）
                  </span>
                  <textarea
                    rows={7}
                    value={sbCustomCode}
                    onChange={(e) => setSbCustomCode(e.target.value)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-[#F8FAFD] px-2.5 py-2 font-mono text-[12px]"
                  />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">结构化 JSON 输入数据</span>
                  <textarea
                    rows={7}
                    value={sbPayloadText}
                    onChange={(e) => setSbPayloadText(e.target.value)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-[#F8FAFD] px-2.5 py-2 font-mono text-[12px]"
                  />
                </label>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button type="submit" className={btnPrimary} disabled={busy === 'sandbox'}>
                  <Play className="w-3.5 h-3.5" />
                  <span>{busy === 'sandbox' ? '沙箱执行中...' : '在隔离沙箱中计算'}</span>
                </button>
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => {
                    setSbTask('custom_safe_python');
                    setSbCustomCode('import os\nresult = os.listdir("/")');
                  }}
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                  <span>填入高危注入测试样例</span>
                </button>
              </div>
            </form>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <Cpu className="w-4 h-4 text-[#21569E]" />
              <span>可复现计算结果与驱动状态</span>
            </div>
            {sandboxOv && (
              <div className="space-y-1.5 text-[12px]">
                {sandboxOv.drivers.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-2 rounded border border-[#E2EBF6] bg-[#F9FBFE] px-2.5 py-1.5"
                  >
                    <div>
                      <div className="font-medium text-[#0F2544]">{d.name}</div>
                      <div className="text-[11px] text-[#5B708E]">{d.isolation}</div>
                    </div>
                    <Badge tone={d.ready ? 'green' : 'amber'}>
                      {d.ready ? '就绪' : '外部环境待验证'}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            {sbResult && (
              <pre className="max-h-64 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-3 text-[11px] text-[#E6F0FF]">
                {JSON.stringify(sbResult, null, 2)}
              </pre>
            )}
          </Card>
        </div>
      )}

      {/* ---- M2.2 Semantic Layer ---- */}
      {subTab === 'semantic' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Database className="w-4 h-4 text-[#21569E]" />
                <span>轻语义层锁定口径问数（Cube Core + Git 规则）</span>
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => void handleSyncRoMirror()}
                  className={btnSecondary}
                  disabled={busy === 'sync_ro'}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy === 'sync_ro' ? 'animate-spin' : ''}`} />
                  <span>同步只读分析镜像</span>
                </button>
              )}
            </div>

            {semanticOv && (
              <div className="rounded border border-[#DCE7F5] bg-[#F6F9FE] p-2.5 text-[12px] text-[#354B6B] space-y-1">
                <div>分析引擎：{semanticOv.analyticalMirror.engine}</div>
                <div>
                  最近同步：
                  {semanticOv.analyticalMirror.latestSync
                    ? `${semanticOv.analyticalMirror.latestSync.batchId}（${semanticOv.analyticalMirror.latestSync.rowCount} 行 · ${semanticOv.analyticalMirror.latestSync.syncedAt}）`
                    : '尚未手动同步（首次问数时自动同步）'}
                </div>
                <div>ClickHouse 大表扩展：{semanticOv.analyticalMirror.clickhouseStatus === 'configured' ? '已配置' : '外部环境待验证 (external_env_required)'}</div>
              </div>
            )}

            <form onSubmit={handleQuerySemantic} className="space-y-3 text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">锁定口径指标</span>
                  <select
                    value={selectedMetricKey}
                    onChange={(e) => setSelectedMetricKey(e.target.value)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-white px-2.5 py-1.5 text-[13px]"
                  >
                    {(semanticOv?.metrics || []).map((m) => (
                      <option key={m.metricKey} value={m.metricKey}>
                        {m.name} ({m.metricKey})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#354B6B]">切分维度（白名单）</span>
                  <select
                    value={selectedGroupBy}
                    onChange={(e) => setSelectedGroupBy(e.target.value)}
                    className="w-full rounded-md border border-[#CBD8EA] bg-white px-2.5 py-1.5 text-[13px]"
                  >
                    <option value="department_name">按部门 (department_name)</option>
                    <option value="priority">按优先级 (priority)</option>
                    <option value="project_name">按项目 (project_name)</option>
                    <option value="source_system">按来源系统 (source_system)</option>
                    <option value="none">不分组（全授权汇总）</option>
                  </select>
                </label>
              </div>
              <button type="submit" className={btnPrimary} disabled={busy === 'sem_query'}>
                <Play className="w-3.5 h-3.5" />
                <span>{busy === 'sem_query' ? '查询只读镜像库...' : '按锁定口径实时查数'}</span>
              </button>
            </form>

            {semanticResult && (
              <pre className="max-h-60 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-3 text-[11px] text-[#E6F0FF]">
                {JSON.stringify(semanticResult, null, 2)}
              </pre>
            )}
          </Card>

          <Card className="p-4 space-y-2.5">
            <div className="text-sm font-semibold text-[#0D306F]">Git 口径规则清单（已同步暴露为 MCP 工具 `haflow.semantic.query`）</div>
            <div className="divide-y divide-[#E6EEF8] text-[12px]">
              {(semanticOv?.metrics || []).map((m) => (
                <div key={m.id} className="py-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F2544]">{m.name}</span>
                    <Badge tone="blue">{m.version}</Badge>
                  </div>
                  <div className="font-mono text-[11px] text-[#21569E]">{m.gitRuleRef} · {m.cubeName}</div>
                  <div className="text-[#465B78]">{m.formulaDesc}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* ---- M2.3 Hybrid RAG & Wide Table ---- */}
      {subTab === 'hybrid_rag' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <FileSearch className="w-4 h-4 text-[#21569E]" />
              <span>BBox 溯源混合检索（BM25 + 向量 + RRF，0 废止召回）</span>
            </div>
            <form onSubmit={handleHybridSearch} className="flex gap-2">
              <input
                type="text"
                value={ragQuery}
                onChange={(e) => setRagQuery(e.target.value)}
                placeholder="输入制度、合同条款或 SLA 检索词..."
                className="flex-1 rounded-md border border-[#CBD8EA] px-2.5 py-1.5 text-[13px]"
              />
              <button type="submit" className={btnPrimary} disabled={busy === 'rag_search'}>
                检索
              </button>
            </form>

            {ragHits.length > 0 && (
              <div className="space-y-2 max-h-56 overflow-auto">
                {ragHits.map((h) => (
                  <div key={String(h.chunkId)} className="rounded border border-[#DDE8F6] bg-[#F9FBFE] p-2.5 text-[12px] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F2544]">
                        {String(h.title)} ({String(h.version)})
                      </span>
                      <Badge tone="blue">P.{String(h.pageNum)} · BBox {JSON.stringify(h.bbox)}</Badge>
                    </div>
                    <div className="text-[#354B6B]">{String(h.snippet)}</div>
                    <div className="font-mono text-[11px] text-[#5B708E]">
                      RRF={String(h.rrfScore)} · BM25={String(h.bm25Score)} · Vec={String(h.vectorScore)} · SHA256={String(h.sha256).slice(0, 10)}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-[#E6EEF8] pt-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0D306F]">
                  <Table2 className="w-4 h-4 text-[#21569E]" />
                  <span>跨文档结构化宽表精确 SQL 聚合（替代 GraphRAG）</span>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={wideMetricKey}
                    onChange={(e) => setWideMetricKey(e.target.value)}
                    className="rounded border border-[#CBD8EA] bg-white px-2 py-1 text-[12px]"
                  >
                    <option value="contract_amount_wan">合同/采购金额 (万元)</option>
                    <option value="sla_hours">SLA 响应时效</option>
                    <option value="penalty_rate_pct">违约/质保比例 (%)</option>
                    <option value="all">全部宽表字段</option>
                  </select>
                  <button type="button" onClick={() => void handleWideQuery()} className={btnSecondary} disabled={busy === 'wide_query'}>
                    精确汇总
                  </button>
                </div>
              </div>
              {wideResult && (
                <pre className="max-h-44 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-2.5 text-[11px] text-[#E6F0FF]">
                  {JSON.stringify(wideResult, null, 2)}
                </pre>
              )}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <Upload className="w-4 h-4 text-[#21569E]" />
              <span>文档版本入库与 SHA-256 防冲突（自动覆盖旧切片为 superseded）</span>
            </div>
            <form onSubmit={handleIngestDoc} className="space-y-2.5 text-[12px]">
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={ingestDocKey}
                  onChange={(e) => setIngestDocKey(e.target.value)}
                  placeholder="docKey"
                  className="rounded border border-[#CBD8EA] px-2.5 py-1.5"
                />
                <input
                  value={ingestVersion}
                  onChange={(e) => setIngestVersion(e.target.value)}
                  placeholder="版本号 v2.1"
                  className="rounded border border-[#CBD8EA] px-2.5 py-1.5"
                />
              </div>
              <input
                value={ingestTitle}
                onChange={(e) => setIngestTitle(e.target.value)}
                placeholder="文档标题"
                className="w-full rounded border border-[#CBD8EA] px-2.5 py-1.5"
              />
              <textarea
                rows={4}
                value={ingestContent}
                onChange={(e) => setIngestContent(e.target.value)}
                className="w-full rounded border border-[#CBD8EA] bg-[#F8FAFD] px-2.5 py-1.5"
              />
              <button type="submit" className={btnPrimary} disabled={!canManage || busy === 'rag_ingest'}>
                {canManage ? '入库并验证 SHA-256 / 旧版覆盖' : '需要连接器管理权限'}
              </button>
            </form>

            <div className="border-t border-[#E6EEF8] pt-2.5 space-y-1.5 text-[12px]">
              <div className="font-semibold text-[#0F2544]">已索引版本台账（含 active / superseded 状态）</div>
              <div className="max-h-44 overflow-auto space-y-1">
                {(ragOv?.documents || []).map((d) => (
                  <div key={`${d.docKey}-${d.sha256}-${d.status}`} className="flex items-center justify-between gap-2 rounded border border-[#E6EEF8] px-2.5 py-1.5">
                    <div className="min-w-0">
                      <div className="font-medium text-[#0F2544] truncate">{d.title} ({d.version})</div>
                      <div className="font-mono text-[11px] text-[#5B708E]">{d.docKey} · {d.sha256.slice(0, 12)}</div>
                    </div>
                    <Badge tone={d.status === 'active' ? 'green' : 'gray'}>
                      {d.status === 'active' ? '现行 active' : '已覆盖 superseded'}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* ---- M2.4 C/S Desktop Pilot ---- */}
      {subTab === 'cs_agent' && (
        <div className="space-y-4">
          {csOv && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {Object.entries(csOv.deliveryTiers).map(([tierKey, info]) => (
                <Card key={tierKey} className="p-3.5 space-y-1 text-[12px]">
                  <div className="font-semibold text-[#0D306F]">{info.label}</div>
                  <div className="text-[#465B78]">{info.applicableScenarios}</div>
                  <div className="text-[#1F4E8C] font-medium pt-1">{info.writePolicy}</div>
                </Card>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                  <Monitor className="w-4 h-4 text-[#21569E]" />
                  <span>UFO² 固化脚本试点清单（UIA 优先 + 视觉自愈 + 写必 HITL）</span>
                </div>
                <label className="flex items-center gap-1.5 text-[12px] text-[#354B6B]">
                  <input
                    type="checkbox"
                    checked={simulateDrift}
                    onChange={(e) => setSimulateDrift(e.target.checked)}
                  />
                  <span>模拟控件漂移触发视觉自愈</span>
                </label>
              </div>

              <div className="space-y-2.5">
                {(csOv?.scripts || []).map((s) => (
                  <div key={s.id} className="rounded-md border border-[#DCE7F5] bg-[#F9FBFE] p-3 space-y-2 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#0F2544]">{s.name}</div>
                        <div className="text-[11px] text-[#5B708E]">
                          {s.appName} · 视觉自愈：{s.visualFallbackModel} · 历史准确率 {s.accuracyRate}% ({s.successCount}/{s.runCount})
                        </div>
                      </div>
                      <Badge tone={s.accuracyRate >= 96 ? 'green' : 'amber'}>{s.deliveryTier}</Badge>
                    </div>
                    <div className="text-[#465B78]">{s.description}</div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-[#21569E] flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        共 {s.uiaSteps.length} 步 · HITL 写操作 100% 强制拦截
                      </span>
                      <button
                        type="button"
                        className={btnPrimary}
                        disabled={busy === `cs_${s.id}`}
                        onClick={() => void handleSimulateCsRun(s.id, s.uiaSteps[1]?.controlAutomationId)}
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>演练固化脚本并触发 HITL</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-[#0D306F]">脚本步骤回放与 HITL 截停详情</span>
                <Badge tone="amber">Windows 宿主执行器：外部环境待验证</Badge>
              </div>
              {csDryRunResult ? (
                <pre className="max-h-80 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-3 text-[11px] text-[#E6F0FF]">
                  {JSON.stringify(csDryRunResult, null, 2)}
                </pre>
              ) : (
                <div className="rounded border border-dashed border-[#CBD8EA] p-6 text-center text-[12px] text-[#5B708E]">
                  点击左侧任意 C/S 固化脚本的「演练固化脚本并触发 HITL」，查看 UIA 控件树命中、视觉自愈回放与自动生成的 HITL 人工确认卡（可同步在 M1 标签页的 HITL 队列审批放行）。
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
