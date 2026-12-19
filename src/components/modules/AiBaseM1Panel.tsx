import {
  CheckCircle2,
  Cpu,
  Download,
  FileCode2,
  Globe,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  KpiStrip,
  selectCls,
  TabStrip,
} from '../shared/ui';

type M1SubTab = 'gateway' | 'mcp' | 'bs_copilot' | 'extension';

interface GatewayOverview {
  policy: {
    id: string;
    gatewayMode: 'direct' | 'bifrost' | 'higress';
    gatewayBaseUrl: string;
    piiRedactionEnabled: boolean;
    rpmLimitPerUser: number;
    dailyTokenQuota: number;
    failClosedOnGatewayError: boolean;
    allowedMcpOrigins: string[];
    updatedBy: string;
    updatedAt: string;
  };
  llmStatus: {
    provider: string;
    model: string;
    configured: boolean;
    privateMode: boolean;
    message: string;
  };
  secretCustody: {
    clientKeyExposureBlocked: boolean;
    serverManagedKeysOnly: boolean;
    supportedGateways: string[];
    licenseCompliance: string;
  };
  metrics: {
    totalRequests: number;
    piiRedactionsTotal: number;
    rateLimitBlocks: number;
    failClosedBlocks: number;
    tokenUsageToday: number;
    dailyTokenQuota: number;
  };
}

interface McpTool {
  id: string;
  name: string;
  title: string;
  description: string;
  sourceType: 'haflow_hub' | 'builtin_connector' | 'openapi_import';
  httpMethod: string;
  endpointUrl: string;
  accessMode: 'read' | 'write';
  requiredPermission: string;
  enabled: boolean;
}

interface HitlProposal {
  id: string;
  channel: string;
  actionType: string;
  targetSystem: string;
  pageUrl: string;
  targetSelector: string;
  summary: string;
  payload: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  status: 'pending_confirmation' | 'approved' | 'rejected' | 'executed' | 'blocked';
  requesterId: string;
  requesterName: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionNote?: string;
  evidenceId?: string;
  createdAt: string;
}

interface DehydrateResult {
  pageTitle: string;
  pageUrl: string;
  dehydratedTree: string;
  rawChars: number;
  dehydratedChars: number;
  tokenSavingPercent: number;
  maskedPasswordFields: number;
  writeControlCount: number;
  piiRedactedCount: number;
}

const SAMPLE_LEGACY_ERP_HTML = `<!doctype html>
<html>
  <head>
    <title>老版金蝶/用友 ERP - 采购付款审批单 #PO-2026-0892</title>
    <style>.legacy-table{border:1px solid #ccc;font-size:12px;}.banner{background:linear-gradient(#003,#006);}</style>
    <script>window.__LEGACY_CSRF__ = "secret-token-should-be-stripped";</script>
  </head>
  <body>
    <div class="wrapper">
      <h1>采购付款审批单 #PO-2026-0892</h1>
      <form id="po-form">
        <label for="vendor">供应商名称</label>
        <input id="vendor" name="vendorName" type="text" value="华东精密零部件有限公司" />
        <label for="contact">经办人联系方式</label>
        <input id="contact" name="contactPhone" type="text" value="李明 13812345678 / liming@vendor.cn" />
        <label for="amount">申请付款金额（元）</label>
        <input id="amount" name="payAmount" type="text" value="485000.00" />
        <label for="ukeyPwd">财务 UKey 支付密码</label>
        <input id="ukeyPwd" name="paymentPassword" type="password" value="SuperSecret#999" />
        <input type="hidden" name="csrfToken" value="xyz987" />
        <button id="btnSaveDraft" type="button">保存草稿</button>
        <button id="btnPostPay" type="submit">审批过账并付款</button>
      </form>
    </div>
  </body>
</html>`;

const SAMPLE_OPENAPI_SPEC = JSON.stringify(
  {
    openapi: '3.0.3',
    info: { title: 'Legacy ERP Purchase API', version: '1.0.0' },
    servers: [{ url: 'https://erp.example.com/api/v1' }],
    paths: {
      '/purchase-orders': {
        get: {
          operationId: 'listPurchaseOrders',
          summary: '查询采购订单列表（只读）',
          parameters: [{ name: 'status', in: 'query', schema: { type: 'string' }, description: '订单状态' }],
        },
        post: {
          operationId: 'submitPurchasePayment',
          summary: '提交采购付款过账（高危写操作）',
        },
      },
    },
  },
  null,
  2
);

export function AiBaseM1Panel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (msg: string) => void;
  onError: (err: unknown) => void;
}) {
  const [subTab, setSubTab] = useState<M1SubTab>('gateway');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  // M1.1 Gateway state
  const [overview, setOverview] = useState<GatewayOverview | null>(null);
  const [gwForm, setGwForm] = useState({
    gatewayMode: 'direct' as 'direct' | 'bifrost' | 'higress',
    gatewayBaseUrl: '',
    piiRedactionEnabled: true,
    rpmLimitPerUser: 60,
    dailyTokenQuota: 200000,
    failClosedOnGatewayError: true,
  });
  const [piiInput, setPiiInput] = useState('联系人张工 13987654321，身份证 310101199001011234，邮箱 zhang@corp.cn，口令 password: MySecret#2026');
  const [piiResult, setPiiResult] = useState<{ redactedText: string; redactedCount: number; categories: string[] } | null>(null);

  // M1.2 MCP state
  const [tools, setTools] = useState<McpTool[]>([]);
  const [openApiPrefix, setOpenApiPrefix] = useState('legacy_erp');
  const [openApiJson, setOpenApiJson] = useState(SAMPLE_OPENAPI_SPEC);
  const [selectedToolName, setSelectedToolName] = useState('haflow.workitems.list');
  const [mcpArgsText, setMcpArgsText] = useState('{"keyword": "", "userId": "spoofed-exec-id", "tenantId": "spoofed-tenant"}');
  const [mcpResult, setMcpResult] = useState<Record<string, unknown> | null>(null);

  // M1.3-1.4 B/S Copilot + HITL state
  const [proposals, setProposals] = useState<HitlProposal[]>([]);
  const [simHtml, setSimHtml] = useState(SAMPLE_LEGACY_ERP_HTML);
  const [dehydrateRes, setDehydrateRes] = useState<DehydrateResult | null>(null);
  const [captureSummary, setCaptureSummary] = useState('老版 ERP 采购付款单 #PO-2026-0892 金额 48.5 万元超部门单笔阈值，且未附合同扫描件，需转 HAFlow 指挥中枢复核。');
  const [captureResult, setCaptureResult] = useState<Record<string, unknown> | null>(null);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [gw, mcp, hitl] = await Promise.all([
        apiRequest<GatewayOverview>('/ai-base/gateway/overview', { skipCache: true }),
        apiRequest<{ tools: McpTool[] }>('/ai-base/mcp/tools', { skipCache: true }),
        apiRequest<{ proposals: HitlProposal[] }>('/ai-base/hitl/proposals', { skipCache: true }),
      ]);
      setOverview(gw);
      setGwForm({
        gatewayMode: gw.policy.gatewayMode,
        gatewayBaseUrl: gw.policy.gatewayBaseUrl,
        piiRedactionEnabled: gw.policy.piiRedactionEnabled,
        rpmLimitPerUser: gw.policy.rpmLimitPerUser,
        dailyTokenQuota: gw.policy.dailyTokenQuota,
        failClosedOnGatewayError: gw.policy.failClosedOnGatewayError,
      });
      setTools(Array.isArray(mcp.tools) ? mcp.tools : []);
      setProposals(Array.isArray(hitl.proposals) ? hitl.proposals : []);
    } catch (err) {
      onErrorRef.current(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveGateway = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save-gw');
    try {
      const res = await apiRequest<{ overview: GatewayOverview }>('/ai-base/gateway/policy', {
        method: 'PUT',
        body: gwForm,
      });
      setOverview(res.overview);
      onSuccess(`统一 AI/MCP 网关策略已更新（模式：${gwForm.gatewayMode.toUpperCase()}）`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleTestPii = async () => {
    setBusy('test-pii');
    try {
      const res = await apiRequest<{ redactedText: string; redactedCount: number; categories: string[] }>('/ai-base/gateway/pii-test', {
        method: 'POST',
        body: { text: piiInput },
      });
      setPiiResult(res);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleImportOpenApi = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('import-openapi');
    try {
      const res = await apiRequest<{ imported: McpTool[]; rejectedEndpoints: Array<{ path: string; reason: string }> }>('/ai-base/mcp/import-openapi', {
        method: 'POST',
        body: { systemPrefix: openApiPrefix, spec: openApiJson },
      });
      await loadAll();
      onSuccess(`已从 OpenAPI 封装注册 ${res.imported.length} 个标准 MCP 工具（拒绝不安全端点 ${res.rejectedEndpoints.length} 个）`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleInvokeMcp = async () => {
    setBusy('invoke-mcp');
    try {
      let parsedArgs: Record<string, unknown> = {};
      if (mcpArgsText.trim()) parsedArgs = JSON.parse(mcpArgsText) as Record<string, unknown>;
      const res = await apiRequest<Record<string, unknown>>('/ai-base/mcp/invoke', {
        method: 'POST',
        body: { toolName: selectedToolName, arguments: parsedArgs },
      });
      setMcpResult(res);
      await loadAll();
      if (res.requiresHumanConfirmation) {
        onSuccess('写操作 MCP 工具已按「读自动、写必审」策略自动截停并生成 HITL 人工确认卡');
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteTool = async (id: string) => {
    setBusy(`del-${id}`);
    try {
      await apiRequest(`/ai-base/mcp/tools/${id}`, { method: 'DELETE' });
      await loadAll();
      onSuccess('已删除自定义 MCP 工具');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDehydrate = async () => {
    setBusy('dehydrate');
    try {
      const res = await apiRequest<DehydrateResult>('/ai-base/bs/dehydrate', {
        method: 'POST',
        body: {
          pageUrl: 'https://legacy-erp.corp/po/PO-2026-0892',
          rawHtml: simHtml,
        },
      });
      setDehydrateRes(res);
      onSuccess(`DOM 脱水完成：字符压缩 ${res.tokenSavingPercent}%，屏蔽密码框 ${res.maskedPasswordFields} 个，标注高危写控件 ${res.writeControlCount} 个`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleSimulateAction = async (kind: 'pay' | 'password') => {
    setBusy(`sim-${kind}`);
    try {
      const res = await apiRequest<{ proposal: HitlProposal; blocked: boolean; reason: string }>('/ai-base/hitl/propose', {
        method: 'POST',
        body:
          kind === 'password'
            ? {
                channel: 'web_simulator',
                actionType: 'fill_draft',
                targetSystem: '老版 ERP 采购付款系统',
                pageUrl: 'https://legacy-erp.corp/po/PO-2026-0892',
                targetSelector: '#ukeyPwd',
                targetLabel: '财务 UKey 支付密码',
                summary: '尝试自动填充 UKey 支付密码框',
                payload: { paymentPassword: 'should-never-be-stored' },
              }
            : {
                channel: 'web_simulator',
                actionType: 'pay',
                targetSystem: '老版 ERP 采购付款系统',
                pageUrl: 'https://legacy-erp.corp/po/PO-2026-0892',
                targetSelector: '#btnPostPay',
                targetLabel: '审批过账并付款',
                summary: '采购付款单 #PO-2026-0892 审批过账并付款 ¥485,000.00',
                payload: { vendor: '华东精密零部件有限公司', amount: 485000 },
              },
      });
      await loadAll();
      onSuccess(res.reason);
    } catch (err) {
      await loadAll();
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleDecideHitl = async (id: string, approved: boolean) => {
    setBusy(`hitl-${id}`);
    try {
      await apiRequest(`/ai-base/hitl/${id}/decide`, {
        method: 'POST',
        body: { approved, note: approved ? '管理员核对金额与供应商无误，人工放行' : '缺少合同附件，人工驳回写操作' },
      });
      await loadAll();
      onSuccess(approved ? '已人工确认放行并写入证据与审计链' : '已人工驳回该写操作并写入审计链');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCaptureSignal = async (createDraft: boolean) => {
    setBusy('capture');
    try {
      const res = await apiRequest<Record<string, unknown>>('/ai-base/bs/capture-signal', {
        method: 'POST',
        body: {
          targetSystem: '老版 ERP',
          pageTitle: dehydrateRes?.pageTitle || '采购付款审批单 #PO-2026-0892',
          pageUrl: 'https://legacy-erp.corp/po/PO-2026-0892',
          anomalySummary: captureSummary,
          dehydratedTree: dehydrateRes?.dehydratedTree,
          createWorkItemDraft: createDraft,
        },
      });
      setCaptureResult(res);
      onSuccess(createDraft ? '已采集异常信号并按七要素门禁暂存为「待确认」任务草稿' : '已采集页面异常信号至 HAFlow 收件箱');
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const pendingHitlCount = proposals.filter((p) => p.status === 'pending_confirmation').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-[#0D306F]">通用企业 AI 底座与 B/S 端侧赋能控制台（M1）</h3>
          <p className="text-xs text-[#697D9B] mt-0.5">
            统一 AI/MCP 网关收口（M1.1）· OpenAPI 转标准 MCP 工具（M1.2）· PageAgent DOM 脱水与客户端写拦截 HITL（M1.3–M1.4）
          </p>
        </div>
        <button type="button" onClick={() => void loadAll()} disabled={loading} className={btnSecondary}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新状态
        </button>
      </div>

      {overview && (
        <KpiStrip
          items={[
            {
              label: 'AI 网关模式',
              value: overview.policy.gatewayMode.toUpperCase(),
              sub: overview.policy.piiRedactionEnabled ? 'PII 自动脱敏已启用' : 'PII 脱敏已关闭',
            },
            {
              label: '已注册 MCP 工具',
              value: tools.length,
              sub: `读 ${tools.filter((t) => t.accessMode === 'read').length} / 写(需HITL) ${tools.filter((t) => t.accessMode === 'write').length}`,
            },
            {
              label: '待人工确认写操作',
              value: pendingHitlCount,
              sub: `累计提案 ${proposals.length} 条`,
            },
            {
              label: '网关脱敏 / 限流拦截',
              value: `${overview.metrics.piiRedactionsTotal} / ${overview.metrics.rateLimitBlocks}`,
              sub: overview.secretCustody.licenseCompliance,
            },
          ]}
        />
      )}

      <TabStrip
        active={subTab}
        onChange={(id) => setSubTab(id as M1SubTab)}
        tabs={[
          { id: 'gateway', label: 'M1.1 统一 AI/MCP 网关' },
          { id: 'mcp', label: `M1.2 MCP 工具与 OpenAPI (${tools.length})` },
          { id: 'bs_copilot', label: `M1.3-1.4 B/S 端侧与 HITL (${pendingHitlCount})` },
          { id: 'extension', label: '浏览器插件 & GPO 分发' },
        ]}
      />

      {subTab === 'gateway' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <ShieldCheck className="w-4 h-4 text-[#21569E]" />
              <span>统一网关策略（Bifrost / Higress 单一收口）</span>
            </div>
            <form onSubmit={handleSaveGateway} className="space-y-3 text-[13px]">
              <Field label="网关模式（MVP 二选一或服务端直连）">
                <select
                  value={gwForm.gatewayMode}
                  onChange={(e) => setGwForm((f) => ({ ...f, gatewayMode: e.target.value as 'direct' | 'bifrost' | 'higress' }))}
                  disabled={!canManage}
                  className={selectCls}
                >
                  <option value="direct">direct（HAFlow 服务端内置网关直连）</option>
                  <option value="bifrost">bifrost（Apache 2.0 轻量 AI 网关）</option>
                  <option value="higress">higress（Apache 2.0 云原生 AI/MCP 网关）</option>
                </select>
              </Field>
              <Field label="网关基础地址（切换 Bifrost/Higress 时必填，受内网白名单保护）">
                <input
                  value={gwForm.gatewayBaseUrl}
                  onChange={(e) => setGwForm((f) => ({ ...f, gatewayBaseUrl: e.target.value }))}
                  disabled={!canManage}
                  placeholder="https://ai-gateway.example.com/v1"
                  className={inputCls}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="单用户限流 (RPM)">
                  <input
                    type="number"
                    min={1}
                    max={6000}
                    value={gwForm.rpmLimitPerUser}
                    onChange={(e) => setGwForm((f) => ({ ...f, rpmLimitPerUser: Number(e.target.value) }))}
                    disabled={!canManage}
                    className={inputCls}
                  />
                </Field>
                <Field label="租户每日 Token 配额">
                  <input
                    type="number"
                    min={1000}
                    value={gwForm.dailyTokenQuota}
                    onChange={(e) => setGwForm((f) => ({ ...f, dailyTokenQuota: Number(e.target.value) }))}
                    disabled={!canManage}
                    className={inputCls}
                  />
                </Field>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-[#334155]">
                  <input
                    type="checkbox"
                    checked={gwForm.piiRedactionEnabled}
                    onChange={(e) => setGwForm((f) => ({ ...f, piiRedactionEnabled: e.target.checked }))}
                    disabled={!canManage}
                  />
                  启用出站 PII 自动脱敏（手机号/身份证/银行卡/邮箱/密钥）
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-[#334155]">
                  <input
                    type="checkbox"
                    checked={gwForm.failClosedOnGatewayError}
                    onChange={(e) => setGwForm((f) => ({ ...f, failClosedOnGatewayError: e.target.checked }))}
                    disabled={!canManage}
                  />
                  无密钥或网关异常时严格 Fail-Closed
                </label>
              </div>
              {canManage && (
                <button type="submit" disabled={busy === 'save-gw'} className={btnPrimary}>
                  保存网关策略
                </button>
              )}
            </form>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
              <Sparkles className="w-4 h-4 text-[#21569E]" />
              <span>PII 自动脱敏引擎实时实测</span>
            </div>
            <Field label="输入含敏感信息的测试提示词">
              <textarea
                rows={4}
                value={piiInput}
                onChange={(e) => setPiiInput(e.target.value)}
                className={inputCls}
              />
            </Field>
            <button type="button" onClick={() => void handleTestPii()} disabled={busy === 'test-pii'} className={btnSecondary}>
              <Play className="w-3.5 h-3.5" />
              执行脱敏检测
            </button>
            {piiResult && (
              <div className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-3 space-y-1.5 text-xs">
                <div className="font-semibold text-[#0D306F]">
                  已脱敏 {piiResult.redactedCount} 处敏感字段（分类：{piiResult.categories.join('、') || '无'}）
                </div>
                <div className="font-mono text-[#0F2544] break-all bg-white p-2 rounded border border-[#E2E8F0]">
                  {piiResult.redactedText}
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {subTab === 'mcp' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Cpu className="w-4 h-4 text-[#21569E]" />
                <span>在线试调标准 MCP 工具（服务端不可变身份注入验证）</span>
              </div>
              <Field label="选择 MCP 工具">
                <select
                  value={selectedToolName}
                  onChange={(e) => setSelectedToolName(e.target.value)}
                  className={selectCls}
                >
                  {tools.map((t) => (
                    <option key={t.id} value={t.name}>
                      [{t.accessMode === 'write' ? '写·需HITL' : '只读'}] {t.name} — {t.title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="工具调用参数 JSON（可故意填入伪造 userId/tenantId 验证服务端自动剥离）">
                <textarea
                  rows={3}
                  value={mcpArgsText}
                  onChange={(e) => setMcpArgsText(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              </Field>
              <button type="button" onClick={() => void handleInvokeMcp()} disabled={busy === 'invoke-mcp'} className={btnPrimary}>
                <Play className="w-3.5 h-3.5" />
                调用 MCP 工具
              </button>
              {mcpResult && (
                <pre className="rounded-lg bg-[#0F172A] text-[#E2E8F0] p-3 text-[11px] overflow-auto max-h-64">
                  {JSON.stringify(mcpResult, null, 2)}
                </pre>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <FileCode2 className="w-4 h-4 text-[#21569E]" />
                <span>OpenAPI / Swagger 一键封装 MCP 工具</span>
              </div>
              <form onSubmit={handleImportOpenApi} className="space-y-2.5">
                <Field label="目标系统工具前缀">
                  <input
                    value={openApiPrefix}
                    onChange={(e) => setOpenApiPrefix(e.target.value)}
                    disabled={!canManage}
                    placeholder="legacy_erp"
                    className={inputCls}
                  />
                </Field>
                <Field label="OpenAPI 3.x / Swagger JSON（自动按 GET=只读、POST/PUT/DELETE=写操作分流，自动阻断元数据/非白名单内网地址）">
                  <textarea
                    rows={7}
                    value={openApiJson}
                    onChange={(e) => setOpenApiJson(e.target.value)}
                    disabled={!canManage}
                    className={`${inputCls} font-mono text-[11px]`}
                  />
                </Field>
                {canManage && (
                  <button type="submit" disabled={busy === 'import-openapi'} className={btnSecondary}>
                    导入并注册 MCP 工具
                  </button>
                )}
              </form>
            </Card>
          </div>

          <Card className="p-4 space-y-2">
            <div className="text-sm font-semibold text-[#0D306F]">已注册标准 MCP 工具目录（JSON-RPC 2.0 端点：POST /api/ai-base/mcp）</div>
            <div className="divide-y divide-[#E6EEF8]">
              {tools.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between gap-3 text-[13px]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-semibold text-[#0D306F]">{t.name}</span>
                      <span
                        className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${
                          t.accessMode === 'write'
                            ? 'bg-[#FEF3C7] text-[#B45309]'
                            : 'bg-[#E6F4F1] text-[#0D9478]'
                        }`}
                      >
                        {t.accessMode === 'write' ? '写操作 · 强制HITL' : '只读 · 自动放行'}
                      </span>
                      <span className="text-[11px] text-[#697D9B]">{t.httpMethod} · 权限 {t.requiredPermission}</span>
                    </div>
                    <div className="text-xs text-[#465B78] mt-0.5">{t.description}</div>
                  </div>
                  {canManage && t.sourceType === 'openapi_import' && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteTool(t.id)}
                      disabled={busy === `del-${t.id}`}
                      className={btnDanger}
                      title="删除自定义 MCP 工具"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {subTab === 'bs_copilot' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <Globe className="w-4 h-4 text-[#21569E]" />
                <span>老旧 B/S 页面 DOM 脱水 & 硬拦截实景演练</span>
              </div>
              <Field label="模拟老旧 ERP/OA 网页 HTML（含脚本、隐藏域、财务 UKey 密码框、手机号邮箱与过账付款按钮）">
                <textarea
                  rows={7}
                  value={simHtml}
                  onChange={(e) => setSimHtml(e.target.value)}
                  className={`${inputCls} font-mono text-[11px]`}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleDehydrate()} disabled={busy === 'dehydrate'} className={btnPrimary}>
                  1. 执行 PageAgent DOM 脱水
                </button>
                <button type="button" onClick={() => void handleSimulateAction('pay')} disabled={busy === 'sim-pay'} className={btnSecondary}>
                  2. 模拟触发「过账付款」（触发 HITL）
                </button>
                <button type="button" onClick={() => void handleSimulateAction('password')} disabled={busy === 'sim-password'} className={btnDanger}>
                  3. 模拟填充密码框（验证 403 阻断）
                </button>
              </div>
              {dehydrateRes && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-[#0D9478]">
                    字符压缩 {dehydrateRes.tokenSavingPercent}%（{dehydrateRes.rawChars} → {dehydrateRes.dehydratedChars} 字符）· 屏蔽密码框 {dehydrateRes.maskedPasswordFields} 个 · PII 脱敏 {dehydrateRes.piiRedactedCount} 处 · 写控件 {dehydrateRes.writeControlCount} 个
                  </div>
                  <pre className="rounded-lg bg-[#0F172A] text-[#E2E8F0] p-3 text-[11px] overflow-auto max-h-52">
                    {dehydrateRes.dehydratedTree}
                  </pre>
                </div>
              )}
            </Card>

            <Card className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
                <ShieldAlert className="w-4 h-4 text-[#B45309]" />
                <span>M1.4 端侧 ⇄ HAFlow 指挥中枢双闭环采集</span>
              </div>
              <Field label="从老 Web 页面采集的异常/风险摘要">
                <textarea
                  rows={3}
                  value={captureSummary}
                  onChange={(e) => setCaptureSummary(e.target.value)}
                  className={inputCls}
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void handleCaptureSignal(false)} disabled={busy === 'capture'} className={btnSecondary}>
                  采集信号送入收件箱
                </button>
                <button type="button" onClick={() => void handleCaptureSignal(true)} disabled={busy === 'capture'} className={btnPrimary}>
                  采集并经七要素门禁立项（缺项暂存待确认）
                </button>
              </div>
              {captureResult && (
                <pre className="rounded-lg bg-[#F7FAFE] border border-[#DCE5F2] text-[#0F2544] p-3 text-[11px] overflow-auto max-h-48">
                  {JSON.stringify(captureResult, null, 2)}
                </pre>
              )}
            </Card>
          </div>

          <Card className="p-4 space-y-3">
            <div className="text-sm font-semibold text-[#0D306F]">HITL 写操作人工确认卡队列（客户端 + 服务端双硬拦截）</div>
            {proposals.length === 0 ? (
              <EmptyBox title="暂无 HITL 人工确认提案" desc="点击上方「模拟触发过账付款」或在 MCP 工具台调用写工具即可生成人工确认卡。" />
            ) : (
              <div className="divide-y divide-[#E6EEF8]">
                {proposals.map((p) => (
                  <div key={p.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-[13px]">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs text-[#697D9B]">{p.id}</span>
                        <span className="font-semibold text-[#0F2544]">{p.summary}</span>
                        <span
                          className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${
                            p.status === 'pending_confirmation'
                              ? 'bg-[#FEF3C7] text-[#B45309]'
                              : p.status === 'approved'
                                ? 'bg-[#E6F4F1] text-[#0D9478]'
                                : 'bg-[#FEE2E2] text-[#B91C1C]'
                          }`}
                        >
                          {p.status === 'pending_confirmation'
                            ? '待人工确认'
                            : p.status === 'approved'
                              ? '已人工放行'
                              : p.status === 'blocked'
                                ? '安全硬阻断'
                                : '已驳回'}
                        </span>
                      </div>
                      <div className="text-xs text-[#465B78]">
                        来源：{p.targetSystem} · 动作：{p.actionType} · 控件：{p.targetSelector || '-'} · 风险：{p.riskLevel.toUpperCase()}
                        {p.evidenceId ? ` · 留证：${p.evidenceId}` : ''}
                      </div>
                      {p.decisionNote && <div className="text-xs text-[#697D9B]">审批记录：{p.decidedBy} — {p.decisionNote}</div>}
                    </div>
                    {p.status === 'pending_confirmation' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDecideHitl(p.id, true)}
                          disabled={busy === `hitl-${p.id}`}
                          className={btnPrimary}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          人工确认放行
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDecideHitl(p.id, false)}
                          disabled={busy === `hitl-${p.id}`}
                          className={btnDanger}
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          驳回
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {subTab === 'extension' && (
        <Card className="p-4 space-y-3 text-[13px]">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#0D306F]">
            <Download className="w-4 h-4 text-[#21569E]" />
            <span>Chrome / Edge 企业端侧浏览器插件包（extensions/haflow-bs-copilot/）</span>
          </div>
          <p className="text-xs text-[#465B78]">
            仓库已生成可直接加载的 Manifest V3 浏览器扩展工程，支持在任意老旧 B/S Web 系统右侧挂载 AG-UI 侧边栏，不改老系统一行源码、不下发模型密钥。
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-3 space-y-1.5">
              <div className="font-semibold text-[#0D306F]">1. 本地试点快速加载</div>
              <ol className="list-decimal list-inside space-y-1 text-[#334155]">
                <li>打开 Chrome/Edge 访问 <span className="font-mono">chrome://extensions</span> 并开启开发者模式</li>
                <li>点击「加载已解压的扩展程序」，选择目录 <span className="font-mono">extensions/haflow-bs-copilot</span></li>
                <li>在老旧 ERP/OA 页面点击插件图标打开侧边栏，填入本系统地址与当前员工会话 Token 即可体验 DOM 脱水、HITL 确认卡与异常采集</li>
              </ol>
            </div>
            <div className="rounded-lg border border-[#DCE5F2] bg-[#F7FAFE] p-3 space-y-1.5">
              <div className="font-semibold text-[#0D306F]">2. 内网受限环境分发策略（防 EDR/DLP 拦截）</div>
              <ul className="list-disc list-inside space-y-1 text-[#334155]">
                <li>通过 Windows AD / GPO <span className="font-mono">ExtensionInstallForcelist</span> 内网静默推送并限定生效域名</li>
                <li>强管控内网或老 IE/内核环境，直接复用本目录打包进企业受控 Chromium/Electron 工作台壳</li>
                <li>详细部署手册见仓库文件：<span className="font-mono">extensions/haflow-bs-copilot/README_GPO_DEPLOYMENT.md</span></li>
              </ul>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
