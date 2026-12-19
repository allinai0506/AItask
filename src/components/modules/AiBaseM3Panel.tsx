import {
  Activity,
  Building2,
  CheckCircle2,
  Globe,
  Package,
  Play,
  RefreshCw,
  ShieldCheck,
  UserX,
} from 'lucide-react';
import { FormEvent, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { useAppStore } from '../../store/useAppStore';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  KpiStrip,
  TabStrip,
} from '../shared/ui';

function Badge(props: { tone: 'green' | 'amber' | 'blue' | 'gray' | 'red'; children: ReactNode }) {
  const cls =
    props.tone === 'green'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : props.tone === 'amber'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : props.tone === 'red'
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : props.tone === 'blue'
      ? 'bg-[#EEF4FC] text-[#1D4E89] border-[#C9DCF5]'
      : 'bg-slate-100 text-slate-600 border-slate-200';
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>
      {props.children}
    </span>
  );
}

type M3SubTab = 'multitenant' | 'observability' | 'webmcp_deploy';

interface MultitenantOverview {
  engine: {
    name: string;
    license: string;
    externalOpenFgaStatus: string;
    hrSyncPipeline: string;
  };
  stats: {
    subsidiaryCount: number;
    activeTupleCount: number;
    revokedTupleCount: number;
    hrRevocationCount: number;
  };
  subsidiaries: Array<{
    id: string;
    code: string;
    name: string;
    isolationMode: string;
    status: string;
  }>;
  tuples: Array<{
    id: string;
    tenantId: string;
    subject: string;
    relation: string;
    objectRef: string;
    effect: string;
    status: string;
    createdAt: string;
    revokedReason?: string;
  }>;
  revocations: Array<{
    id: string;
    eventType: string;
    userId: string;
    userName: string;
    sessionsRevoked: number;
    tuplesRevoked: number;
    elapsedMs: number;
    rbacVersionAfter: number;
    createdAt: string;
  }>;
}

interface ObservabilityOverview {
  otel: {
    protocol: string;
    otlpCollectorStatus: string;
    slaTargets: { retrievalP95Ms: number; firstResponseP95Ms: number };
  };
  stageStats: Array<{
    stage: string;
    count: number;
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    slaTargetMs: number;
    slaPassed: boolean;
  }>;
  recentGates: Array<{
    id: string;
    triggerSource: string;
    passed: boolean;
    ragas: { faithfulness: number; contextPrecision: number; answerRelevancy: number; passed: boolean };
    privilegeEscalationCanary: { leaks: number; passed: boolean; detail: string };
    obsoleteDocumentGuard: { obsoleteRecalls: number; passed: boolean; detail: string };
    metricFormulaRegression: { regressions: number; checkedMetrics: number; passed: boolean; detail: string };
    latencySla: { retrievalP95Ms: number; firstResponseP95Ms: number; passed: boolean };
    triggeredBy: string;
    createdAt: string;
  }>;
}

interface DeploymentCatalog {
  tiers: Array<{
    id: string;
    name: string;
    path: string;
    hardwareBaseline: string;
    units?: string[];
    optionalExtensions?: string[];
    verifyScript: string;
    licenseCompliance: string;
  }>;
}

export function AiBaseM3Panel(props: {
  canManage: boolean;
  onSuccess: (text: string) => void;
  onError: (err: unknown) => void;
}) {
  const { canManage, onSuccess, onError } = props;
  const users = useAppStore((s) => s.users);
  const currentUserId = useAppStore((s) => s.currentUserId);
  const [subTab, setSubTab] = useState<M3SubTab>('multitenant');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [mtOv, setMtOv] = useState<MultitenantOverview | null>(null);
  const [obsOv, setObsOv] = useState<ObservabilityOverview | null>(null);
  const [webMcp, setWebMcp] = useState<Record<string, unknown> | null>(null);
  const [deployCatalog, setDeployCatalog] = useState<DeploymentCatalog | null>(null);

  // M3.1 Tuple & Check form
  const [tenantId, setTenantId] = useState('sub-east');
  const [subject, setSubject] = useState('user:usr-shen');
  const [relation, setRelation] = useState('approver');
  const [objectRef, setObjectRef] = useState('subsidiary:sub-east');
  const [effect, setEffect] = useState<'allow' | 'deny'>('allow');
  const [checkResult, setCheckResult] = useState<Record<string, unknown> | null>(null);

  // M3.1 HR revocation target (never pre-select current admin)
  const [hrTargetUserId, setHrTargetUserId] = useState('');
  const [hrEventType, setHrEventType] = useState<'suspend' | 'offboard'>('suspend');

  // M3.2 Latest quality gate result
  const [latestGate, setLatestGate] = useState<Record<string, unknown> | null>(null);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mt, obs, wm, dep] = await Promise.all([
        apiRequest<MultitenantOverview>('/ai-base/m3/multitenant/overview', { skipCache: true }),
        apiRequest<ObservabilityOverview>('/ai-base/m3/observability/overview', { skipCache: true }),
        apiRequest<Record<string, unknown>>('/ai-base/m3/webmcp/manifest', { skipCache: true }),
        apiRequest<DeploymentCatalog>('/ai-base/m3/deployment/packages', { skipCache: true }),
      ]);
      setMtOv(mt);
      setObsOv(obs);
      setWebMcp(wm);
      setDeployCatalog(dep);
    } catch (err) {
      onErrorRef.current(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!hrTargetUserId && users.length > 0) {
      const candidate = users.find((u) => u.active && u.id !== currentUserId);
      if (candidate) setHrTargetUserId(candidate.id);
    }
  }, [users, currentUserId, hrTargetUserId]);

  const handleGrantTuple = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('grant_tuple');
    try {
      await apiRequest('/ai-base/m3/multitenant/tuples', {
        method: 'POST',
        body: { tenantId, subject, relation, objectRef, effect },
      });
      onSuccess(`已写入 ReBAC 关系元组：${subject} --[${relation}/${effect}]--> ${objectRef}`);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCheckRebac = async () => {
    setBusy('check_rebac');
    try {
      const res = await apiRequest<Record<string, unknown>>('/ai-base/m3/multitenant/check', {
        method: 'POST',
        body: { tenantId, subject, relation, objectRef },
      });
      setCheckResult(res);
      onSuccess(`实时鉴权结果：${res.allowed ? '允许放行 (allow)' : `拦截拒绝 (${String(res.decision)})`}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleTriggerHrRevocation = async () => {
    if (!hrTargetUserId) return;
    setBusy('hr_revoke');
    try {
      const res = await apiRequest<{ sessionsRevoked: number; tuplesRevoked: number; elapsedMs: number }>(
        '/ai-base/m3/multitenant/hr-lifecycle',
        {
          method: 'POST',
          body: {
            eventType: hrEventType,
            userId: hrTargetUserId,
            reason: '管理台演练 HR 离职/停用实时失效管道',
          },
        }
      );
      onSuccess(
        `HR 实时失效完成（耗时 ${res.elapsedMs}ms）：吊销会话 ${res.sessionsRevoked} 个、ReBAC 元组 ${res.tuplesRevoked} 条`
      );
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleRunQualityGate = async () => {
    setBusy('run_gate');
    try {
      const report = await apiRequest<{ passed: boolean; id: string }>('/ai-base/m3/quality-gate/run', {
        method: 'POST',
        body: { triggerSource: 'manual' },
      });
      setLatestGate(report as unknown as Record<string, unknown>);
      onSuccess(`自动化质量门禁 ${report.id} 执行完成：${report.passed ? '全部通过' : '存在未通过项，请排查'}`);
      await loadAll();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !mtOv) {
    return <Card className="p-6 text-sm text-[#465B78]">加载 M3 多租户治理、可观测与私有化交付控制台...</Card>;
  }

  const retrievalStat = obsOv?.stageStats.find((s) => s.stage === 'retrieval');
  const lastGate = obsOv?.recentGates[0];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#0F2544]">
            通用企业 AI 底座 · 阶段 3（M3：集团多租户 OpenFGA + OpenTelemetry/CI 质量门禁 + W3C WebMCP & 私有化一键包）
          </h3>
          <p className="text-[12px] text-[#5B708E] mt-0.5">
            具备跨子公司隔离、HR 离职秒级权限失效、分阶段 P95 延迟监控、RAGAS/越权/废止/口径门禁与单机 30 分钟离线交付能力。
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
            label: 'M3.1 子公司 / 活跃 ReBAC 元组',
            value: `${mtOv?.stats.subsidiaryCount ?? 0} / ${mtOv?.stats.activeTupleCount ?? 0}`,
            sub: `HR 实时吊销 ${mtOv?.stats.hrRevocationCount ?? 0} 次`,
          },
          {
            label: 'M3.2 检索阶段 P95 延迟',
            value: `${retrievalStat?.p95Ms ?? 0} ms`,
            sub: `红线 < 200ms (${retrievalStat?.slaPassed !== false ? '达标' : '超标'})`,
          },
          {
            label: 'M3.2 最新自动化质量门禁',
            value: lastGate ? (lastGate.passed ? 'PASS' : 'FAIL') : '待运行',
            sub: lastGate ? `RAGAS 忠实度 ${lastGate.ragas.faithfulness}` : '含 RAGAS/越权/废止/口径',
          },
          {
            label: 'M3.3 W3C WebMCP 工具数',
            value: Array.isArray(webMcp?.tools) ? webMcp.tools.length : 0,
            sub: '配套 Docker 5 件套 + Helm',
          },
        ]}
      />

      <TabStrip
        active={subTab}
        onChange={(id) => setSubTab(id as M3SubTab)}
        tabs={[
          { id: 'multitenant', label: 'M3.1 集团多租户 & OpenFGA / HR 失效' },
          { id: 'observability', label: 'M3.2 OpenTelemetry & CI 质量门禁' },
          { id: 'webmcp_deploy', label: 'M3.3 W3C WebMCP & 私有化一键交付包' },
        ]}
      />

      {/* ---- M3.1 Multi-tenant & OpenFGA & HR Revocation ---- */}
      {subTab === 'multitenant' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Building2 className="w-4 h-4 text-[#21569E]" />
                <span>OpenFGA 兼容关系元组授权 & 实时二次鉴权</span>
              </div>
              <Badge tone="amber">外部 OpenFGA 集群：外部环境待验证</Badge>
            </div>

            <form onSubmit={handleGrantTuple} className="space-y-2.5 text-[12px]">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="font-medium text-[#354B6B]">子公司租户 (tenantId)</span>
                  <select
                    value={tenantId}
                    onChange={(e) => setTenantId(e.target.value)}
                    className="w-full rounded border border-[#CBD8EA] bg-white px-2.5 py-1.5"
                  >
                    {(mtOv?.subsidiaries || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[#354B6B]">关系 & 效果</span>
                  <div className="flex gap-1.5">
                    <select
                      value={relation}
                      onChange={(e) => setRelation(e.target.value)}
                      className="flex-1 rounded border border-[#CBD8EA] bg-white px-2 py-1.5"
                    >
                      <option value="viewer">viewer</option>
                      <option value="editor">editor</option>
                      <option value="approver">approver</option>
                      <option value="owner">owner</option>
                      <option value="auditor">auditor</option>
                    </select>
                    <select
                      value={effect}
                      onChange={(e) => setEffect(e.target.value as 'allow' | 'deny')}
                      className="w-24 rounded border border-[#CBD8EA] bg-white px-2 py-1.5"
                    >
                      <option value="allow">allow</option>
                      <option value="deny">deny</option>
                    </select>
                  </div>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="主体 user:usr-shen"
                  className="rounded border border-[#CBD8EA] px-2.5 py-1.5 font-mono"
                />
                <input
                  value={objectRef}
                  onChange={(e) => setObjectRef(e.target.value)}
                  placeholder="客体 subsidiary:sub-east"
                  className="rounded border border-[#CBD8EA] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={btnPrimary} disabled={!canManage || busy === 'grant_tuple'}>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>写入关系元组</span>
                </button>
                <button type="button" className={btnSecondary} onClick={() => void handleCheckRebac()} disabled={busy === 'check_rebac'}>
                  <Play className="w-3.5 h-3.5" />
                  <span>实时二次鉴权校验 (Check)</span>
                </button>
              </div>
            </form>

            {checkResult && (
              <pre className="rounded-md border border-[#D7E3F3] bg-[#0F2544] p-2.5 text-[11px] text-[#E6F0FF] overflow-auto">
                {JSON.stringify(checkResult, null, 2)}
              </pre>
            )}

            <div className="border-t border-[#E6EEF8] pt-3 space-y-2 text-[12px]">
              <div className="flex items-center gap-1.5 font-semibold text-[#991B1B]">
                <UserX className="w-4 h-4" />
                <span>HR 组织/离职秒级失效管道（原子吊销会话 + ReBAC 元组 + 委派）</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={hrTargetUserId}
                  onChange={(e) => setHrTargetUserId(e.target.value)}
                  className="flex-1 min-w-[180px] rounded border border-[#CBD8EA] bg-white px-2.5 py-1.5"
                >
                  {users
                    .filter((u) => u.id !== currentUserId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email}) {u.active ? '' : '[已停用]'}
                      </option>
                    ))}
                </select>
                <select
                  value={hrEventType}
                  onChange={(e) => setHrEventType(e.target.value as 'suspend' | 'offboard')}
                  className="rounded border border-[#CBD8EA] bg-white px-2.5 py-1.5"
                >
                  <option value="suspend">临时冻结 (suspend)</option>
                  <option value="offboard">离职注销 (offboard)</option>
                </select>
                <button
                  type="button"
                  className={btnDanger}
                  disabled={!canManage || !hrTargetUserId || busy === 'hr_revoke'}
                  onClick={() => void handleTriggerHrRevocation()}
                >
                  <span>触发秒级失效</span>
                </button>
              </div>
            </div>
          </Card>

          <Card className="p-4 space-y-3 text-[12px]">
            <div className="text-sm font-semibold text-[#0D306F]">ReBAC 元组与 HR 失效台账</div>
            <div className="space-y-1.5 max-h-56 overflow-auto">
              {(mtOv?.tuples || []).map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 rounded border border-[#E6EEF8] px-2.5 py-1.5">
                  <div className="font-mono text-[11px] text-[#0F2544] truncate">
                    [{t.tenantId}] {t.subject} —{t.relation}→ {t.objectRef}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Badge tone={t.effect === 'deny' ? 'red' : 'blue'}>{t.effect}</Badge>
                    <Badge tone={t.status === 'active' ? 'green' : 'gray'}>{t.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
            {(mtOv?.revocations || []).length > 0 && (
              <div className="border-t border-[#E6EEF8] pt-2.5 space-y-1">
                <div className="font-semibold text-[#0F2544]">最近 HR 实时失效事件</div>
                {mtOv!.revocations.slice(0, 5).map((r) => (
                  <div key={r.id} className="rounded bg-[#FFF8F6] border border-[#F5D0C5] px-2.5 py-1.5 text-[11px] text-[#7C2D12]">
                    {r.userName} ({r.eventType}) · 吊销会话 {r.sessionsRevoked} / 元组 {r.tuplesRevoked} · 耗时 {r.elapsedMs}ms · {r.createdAt}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ---- M3.2 OpenTelemetry & Quality Gate ---- */}
      {subTab === 'observability' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Activity className="w-4 h-4 text-[#21569E]" />
                <span>OpenTelemetry 分阶段延迟 SLA 监控</span>
              </div>
              <Badge tone="amber">远端 OTLP Collector：外部环境待验证</Badge>
            </div>
            <div className="space-y-2 text-[12px]">
              {(obsOv?.stageStats || []).map((st) => (
                <div key={st.stage} className="flex items-center justify-between rounded border border-[#E2EBF6] bg-[#F9FBFE] px-3 py-2">
                  <div>
                    <div className="font-semibold text-[#0F2544] font-mono">{st.stage}</div>
                    <div className="text-[11px] text-[#5B708E]">
                      样本 {st.count} · P50={st.p50Ms}ms · P95={st.p95Ms}ms · Max={st.maxMs}ms
                    </div>
                  </div>
                  <Badge tone={st.slaPassed ? 'green' : 'red'}>
                    SLA ≤ {st.slaTargetMs}ms ({st.slaPassed ? '达标' : '告警'})
                  </Badge>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <CheckCircle2 className="w-4 h-4 text-[#21569E]" />
                <span>自动化质量门禁（已接入 GitHub Actions CI）</span>
              </div>
              <button type="button" className={btnPrimary} onClick={() => void handleRunQualityGate()} disabled={busy === 'run_gate'}>
                <Play className="w-3.5 h-3.5" />
                <span>{busy === 'run_gate' ? '评测中...' : '一键运行全量门禁'}</span>
              </button>
            </div>
            <div className="text-[12px] text-[#465B78]">
              覆盖 4 项核心红线：RAGAS 检索忠实度/精确度 ≥ 0.85、MCP 越权金丝雀 0 泄漏、废止文档 0 召回、轻语义层+沙箱口径 0 回归，以及检索 P95 &lt; 200ms。
            </div>
            {(latestGate || lastGate) && (
              <pre className="max-h-72 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-3 text-[11px] text-[#E6F0FF]">
                {JSON.stringify(latestGate || lastGate, null, 2)}
              </pre>
            )}
          </Card>
        </div>
      )}

      {/* ---- M3.3 W3C WebMCP & Private Deployment Packages ---- */}
      {subTab === 'webmcp_deploy' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Globe className="w-4 h-4 text-[#21569E]" />
                <span>W3C WebMCP 原生工具发现清单 (`/.well-known/webmcp.json`)</span>
              </div>
              <Badge tone="green">Draft 0.1 已预留</Badge>
            </div>
            <div className="text-[12px] text-[#465B78]">
              浏览器插件已内置 `navigator.modelContext` 与 `&lt;meta name="webmcp-manifest"&gt;` 探测钩子：支持原生 WebMCP 的新系统直连发现，老系统自动无感回退至 PageAgent DOM 脱水。
            </div>
            {webMcp && (
              <pre className="max-h-72 overflow-auto rounded-md border border-[#D7E3F3] bg-[#0F2544] p-3 text-[11px] text-[#E6F0FF]">
                {JSON.stringify(webMcp, null, 2)}
              </pre>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <Package className="w-4 h-4 text-[#21569E]" />
              <span>标准私有化一键部署包（Docker Compose 5 件套 + Helm Chart）</span>
            </div>
            <div className="space-y-3 text-[12px]">
              {(deployCatalog?.tiers || []).map((tier) => (
                <div key={tier.id} className="rounded-md border border-[#DCE7F5] bg-[#F9FBFE] p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-semibold text-[#0F2544]">{tier.name}</span>
                    <Badge tone="blue">{tier.licenseCompliance}</Badge>
                  </div>
                  <div className="font-mono text-[11px] text-[#21569E]">路径：{tier.path}</div>
                  <div className="text-[#465B78]">硬件基线：{tier.hardwareBaseline}</div>
                  {tier.units && (
                    <ul className="list-disc pl-4 text-[11px] text-[#354B6B] space-y-0.5">
                      {tier.units.map((u) => (
                        <li key={u}>{u}</li>
                      ))}
                    </ul>
                  )}
                  {tier.optionalExtensions && (
                    <ul className="list-disc pl-4 text-[11px] text-[#354B6B] space-y-0.5">
                      {tier.optionalExtensions.map((ext) => (
                        <li key={ext}>{ext}</li>
                      ))}
                    </ul>
                  )}
                  <div className="font-mono text-[11px] text-[#5B708E] pt-1">验收：{tier.verifyScript}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
