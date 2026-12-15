import { CheckCircle2, Download, Layers, Monitor, Play, RefreshCw, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import { btnPrimary, btnSecondary, Card, KpiStrip, SectionHeader, TabStrip } from '../shared/ui';

interface VendorDomAdapter {
  id: string;
  vendorCode: string;
  vendorName: string;
  productVersions: string;
  urlPatterns: string[];
  domFingerprints: string[];
  iframeSelectors: string[];
  fieldAnchorAttrs: string[];
  tableRowSelectors: string[];
  writeButtonKeywords: string[];
  notes: string;
  enabled: boolean;
  isBuiltin: boolean;
  updatedBy: string;
  updatedAt: string;
}

interface ControlledBrowserPolicy {
  hubOrigin: string;
  allowedLegacyHosts: string[];
  defaultStartUrl: string;
  sidecarWidthPx: number;
  requireHitlForWrites: boolean;
  blockPasswordFields: boolean;
  enableWebMcpProbe: boolean;
  maxIframeDepth: number;
  updatedBy: string;
  updatedAt: string;
}

interface SimulationPresetSummary {
  id: string;
  vendorCode: string;
  title: string;
  description: string;
  frameCount: number;
}

interface M4OverviewResponse {
  adapters: VendorDomAdapter[];
  policy: ControlledBrowserPolicy;
  simulationPresets: SimulationPresetSummary[];
  controlledShellPackage: {
    directory: string;
    framework: string;
    securityInvariants: string[];
    windowsPackagingBoundary: string;
  };
}

interface UnifiedFrameControl {
  framePath: string;
  frameDepth: number;
  vendorFieldId?: string;
  tag: string;
  selector: string;
  label: string;
  valuePreview?: string;
  controlRole: string;
  isWriteControl: boolean;
  isPasswordMasked: boolean;
}

interface SimulationResult {
  preset: { id: string; title: string; vendorCode: string };
  dehydration: {
    matchedAdapter: {
      vendorCode: string;
      vendorName: string;
      matchScore: number;
      matchedSignals: string[];
      fallbackToGeneric: boolean;
    };
    frameCount: number;
    maxDepthObserved: number;
    totalControls: number;
    maskedPasswordCount: number;
    writeControlCount: number;
    piiRedactionCount: number;
    extractedDetailRows: number;
    controls: UnifiedFrameControl[];
    dehydratedSummary: string;
  };
  hitlProposal?: {
    id: string;
    status: string;
    actionType: string;
    targetSystem: string;
    targetSelector: string;
    summary: string;
  };
}

const HITL_STATUS_LABELS: Record<string, string> = {
  pending_confirmation: '待人工确认',
  approved: '已人工放行',
  rejected: '已驳回',
  executed: '已执行',
  blocked: '安全阻断',
};

function StatusTag({
  tone,
  children,
}: {
  tone: 'blue' | 'green' | 'amber' | 'red' | 'slate';
  children: string;
}) {
  const styles: Record<typeof tone, string> = {
    blue: 'bg-[#EAF1FB] text-[#17468A] border-[#C6D8EE]',
    green: 'bg-[#E9F7EF] text-[#146C43] border-[#B7E4C7]',
    amber: 'bg-[#FFF5E5] text-[#9A5B00] border-[#F6D59C]',
    red: 'bg-[#FDECEC] text-[#A61B1B] border-[#F5B8B8]',
    slate: 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${styles[tone]}`}>
      {children}
    </span>
  );
}

export function AiBaseM4Panel({
  canManage,
  onSuccess,
  onError,
}: {
  canManage: boolean;
  onSuccess: (msg: string) => void;
  onError: (err: unknown) => void;
}) {
  const [subTab, setSubTab] = useState<'simulator' | 'adapters' | 'shell'>('simulator');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [overview, setOverview] = useState<M4OverviewResponse | null>(null);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);
  const [exportedPolicyJson, setExportedPolicyJson] = useState<string | null>(null);

  // Adapter hot-tune editor state
  const [adapterForm, setAdapterForm] = useState({
    vendorCode: 'weaver_oa',
    vendorName: '',
    productVersions: '',
    urlPatterns: '',
    domFingerprints: '',
    iframeSelectors: '',
    fieldAnchorAttrs: '',
    tableRowSelectors: '',
    writeButtonKeywords: '',
    notes: '',
    enabled: true,
  });

  // Controlled browser policy editor state
  const [policyForm, setPolicyForm] = useState({
    hubOrigin: 'http://127.0.0.1:3000',
    allowedLegacyHosts: '',
    defaultStartUrl: '',
    sidecarWidthPx: 420,
    maxIframeDepth: 6,
    enableWebMcpProbe: true,
  });

  const fillAdapterForm = useCallback((adapter: VendorDomAdapter) => {
    setAdapterForm({
      vendorCode: adapter.vendorCode,
      vendorName: adapter.vendorName,
      productVersions: adapter.productVersions,
      urlPatterns: adapter.urlPatterns.join(', '),
      domFingerprints: adapter.domFingerprints.join(', '),
      iframeSelectors: adapter.iframeSelectors.join(', '),
      fieldAnchorAttrs: adapter.fieldAnchorAttrs.join(', '),
      tableRowSelectors: adapter.tableRowSelectors.join(', '),
      writeButtonKeywords: adapter.writeButtonKeywords.join(', '),
      notes: adapter.notes,
      enabled: adapter.enabled,
    });
  }, []);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const loadOverview = useCallback(async (preferredVendorCode?: string) => {
    setLoading(true);
    try {
      const data = await apiRequest<M4OverviewResponse>('/ai-base/m4/overview', { skipCache: true });
      setOverview(data);
      if (data.adapters.length > 0) {
        const picked =
          (preferredVendorCode && data.adapters.find((a) => a.vendorCode === preferredVendorCode)) ||
          data.adapters[0];
        fillAdapterForm(picked);
      }
      setPolicyForm({
        hubOrigin: data.policy.hubOrigin,
        allowedLegacyHosts: data.policy.allowedLegacyHosts.join('\n'),
        defaultStartUrl: data.policy.defaultStartUrl,
        sidecarWidthPx: data.policy.sidecarWidthPx,
        maxIframeDepth: data.policy.maxIframeDepth,
        enableWebMcpProbe: data.policy.enableWebMcpProbe,
      });
    } catch (err) {
      onErrorRef.current(err);
    } finally {
      setLoading(false);
    }
  }, [fillAdapterForm]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const runSimulation = async (presetId: string, triggerWriteHitl: boolean) => {
    setBusy(`sim_${presetId}`);
    try {
      const res = await apiRequest<SimulationResult>('/ai-base/m4/simulate-preset', {
        method: 'POST',
        body: { presetId, triggerWriteHitl },
      });
      setSimResult(res);
      onSuccess(
        triggerWriteHitl && res.hitlProposal
          ? `已完成多帧穿透，并将写控件 (${res.hitlProposal.targetSelector || res.hitlProposal.actionType}) 截停进入 HITL 人工确认卡 (${res.hitlProposal.id})`
          : `已完成「${res.dehydration.matchedAdapter.vendorName}」多层级 iframe 脱水演练`
      );
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const saveAdapter = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_adapter');
    try {
      const savedCode = adapterForm.vendorCode.trim().toLowerCase();
      await apiRequest('/ai-base/m4/adapters', {
        method: 'POST',
        body: {
          vendorCode: adapterForm.vendorCode,
          vendorName: adapterForm.vendorName,
          productVersions: adapterForm.productVersions,
          urlPatterns: adapterForm.urlPatterns,
          domFingerprints: adapterForm.domFingerprints,
          iframeSelectors: adapterForm.iframeSelectors,
          fieldAnchorAttrs: adapterForm.fieldAnchorAttrs,
          tableRowSelectors: adapterForm.tableRowSelectors,
          writeButtonKeywords: adapterForm.writeButtonKeywords,
          notes: adapterForm.notes,
          enabled: adapterForm.enabled,
        },
      });
      onSuccess(`已热更新 B/S 厂商适配器「${adapterForm.vendorName}」(${adapterForm.vendorCode})`);
      await loadOverview(savedCode);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const savePolicy = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save_policy');
    try {
      await apiRequest('/ai-base/m4/browser-policy', {
        method: 'PUT',
        body: {
          hubOrigin: policyForm.hubOrigin,
          allowedLegacyHosts: policyForm.allowedLegacyHosts,
          defaultStartUrl: policyForm.defaultStartUrl,
          sidecarWidthPx: Number(policyForm.sidecarWidthPx),
          maxIframeDepth: Number(policyForm.maxIframeDepth),
          enableWebMcpProbe: policyForm.enableWebMcpProbe,
        },
      });
      onSuccess('已保存受控桌面浏览器壳企业策略（HITL 与密码框拦截保持硬锁定）');
      await loadOverview();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const exportPolicy = async () => {
    setBusy('export_policy');
    try {
      const data = await apiRequest<{ fileName: string; policyConfig: Record<string, unknown> }>(
        '/ai-base/m4/browser-policy/export',
        { skipCache: true }
      );
      setExportedPolicyJson(JSON.stringify(data.policyConfig, null, 2));
      onSuccess(`已生成 ${data.fileName} 策略配置，可通过内网 GPO/终端软件分发下发`);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const adapters = overview?.adapters || [];
  const enabledCount = adapters.filter((a) => a.enabled).length;

  return (
    <div className="space-y-4">
      <Card className="p-5 space-y-4">
        <SectionHeader
          title="国产老系统 DOM 适配器库与受控桌面浏览器壳 (M4)"
          subtitle="沉淀泛微 OA / 金蝶云星空 / 用友 NC / 帆软多层级 iframe 语义适配器，并提供免插件 Electron 受控浏览器壳策略中心"
          icon={<Layers className="w-5 h-5 text-[#21569E] shrink-0" />}
          actions={
            <button type="button" disabled={loading} onClick={() => void loadOverview()} className={btnSecondary}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          }
        />

        <KpiStrip
          items={[
            { label: '已沉淀国产厂商适配器', value: `${enabledCount} / ${adapters.length}`, sub: '泛微 / 金蝶 / 用友 / 帆软' },
            { label: '最大 iframe 穿透层级', value: `${overview?.policy.maxIframeDepth ?? 6} 层`, sub: '自动回溯 framePath' },
            {
              label: '受控壳域名白名单',
              value: `${overview?.policy.allowedLegacyHosts.length ?? 0} 个`,
              sub: '仅放行 http/https 白名单',
            },
            {
              label: '安全护栏锁死状态',
              value: 'HITL + 密码屏蔽',
              sub: '代码级强制启用',
            },
          ]}
        />

        <TabStrip
          tabs={[
            { id: 'simulator', label: '老系统多 iframe 仿真演练' },
            { id: 'adapters', label: '国产厂商 DOM 适配器库' },
            { id: 'shell', label: 'Electron 受控桌面浏览器壳' },
          ]}
          active={subTab}
          onChange={(id) => setSubTab(id as 'simulator' | 'adapters' | 'shell')}
        />
      </Card>

      {subTab === 'simulator' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {(overview?.simulationPresets || []).map((preset) => (
              <Card key={preset.id} className="p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <StatusTag tone="blue">{preset.vendorCode}</StatusTag>
                    <span className="text-[11px] text-[#697D9B]">{preset.frameCount} 个嵌套帧</span>
                  </div>
                  <h3 className="text-[14px] font-semibold text-[#0F2544] leading-snug">{preset.title}</h3>
                  <p className="text-[12px] text-[#465B78] leading-relaxed">{preset.description}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#E6EEF8]">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void runSimulation(preset.id, false)}
                    className={btnSecondary}
                  >
                    <Play className="w-3.5 h-3.5 text-[#21569E]" />
                    <span>仅多帧脱水</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void runSimulation(preset.id, true)}
                    className={btnPrimary}
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>脱水并触发写拦截 HITL</span>
                  </button>
                </div>
              </Card>
            ))}
          </div>

          {simResult && (
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[15px] font-semibold text-[#0F2544]">
                    穿透结果：{simResult.dehydration.matchedAdapter.vendorName}
                  </h3>
                  <p className="text-[12px] text-[#465B78]">
                    命中信号：{simResult.dehydration.matchedAdapter.matchedSignals.join(' · ')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusTag tone="blue">{`嵌套深度 ${simResult.dehydration.maxDepthObserved} 层`}</StatusTag>
                  <StatusTag tone="green">{`明细行 ${simResult.dehydration.extractedDetailRows}`}</StatusTag>
                  <StatusTag tone="amber">{`PII 脱敏 ${simResult.dehydration.piiRedactionCount}`}</StatusTag>
                  <StatusTag tone="red">{`密码屏蔽 ${simResult.dehydration.maskedPasswordCount}`}</StatusTag>
                  <StatusTag tone="red">{`写控件截停 ${simResult.dehydration.writeControlCount}`}</StatusTag>
                </div>
              </div>

              {simResult.hitlProposal && (
                <div className="rounded-lg border border-[#F6D59C] bg-[#FFF9EE] p-3 text-[12px] text-[#7A4500] flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309]" />
                  <div>
                    <div className="font-semibold">
                      已生成受控浏览器壳 HITL 人工确认卡 ({simResult.hitlProposal.id} ·{' '}
                      {HITL_STATUS_LABELS[simResult.hitlProposal.status] || simResult.hitlProposal.status})
                    </div>
                    <div>
                      动作类型：{simResult.hitlProposal.actionType} · 目标控件定位：
                      <span className="font-mono">{simResult.hitlProposal.targetSelector || '—'}</span> · 摘要：
                      {simResult.hitlProposal.summary}（可前往 M1 控制台审阅与人工放行/驳回）
                    </div>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto border border-[#DCE5F2] rounded-lg">
                <table className="w-full text-left text-[12px]">
                  <thead className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Frame 路径</th>
                      <th className="px-3 py-2 font-semibold">厂商语义键</th>
                      <th className="px-3 py-2 font-semibold">控件标签</th>
                      <th className="px-3 py-2 font-semibold">脱敏后值</th>
                      <th className="px-3 py-2 font-semibold">安全策略</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6EEF8]">
                    {simResult.dehydration.controls.map((ctrl, idx) => (
                      <tr key={`${ctrl.framePath}-${ctrl.selector}-${idx}`} className="hover:bg-[#FAFBFD]">
                        <td className="px-3 py-2 font-mono text-[11px] text-[#334E68]">{ctrl.framePath}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-[#17468A]">
                          {ctrl.vendorFieldId || ctrl.selector}
                        </td>
                        <td className="px-3 py-2 font-medium text-[#0F2544]">{ctrl.label}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-[#465B78]">
                          {ctrl.valuePreview || '—'}
                        </td>
                        <td className="px-3 py-2">
                          {ctrl.isPasswordMasked ? (
                            <StatusTag tone="red">密码/UKey 硬屏蔽</StatusTag>
                          ) : ctrl.isWriteControl ? (
                            <StatusTag tone="amber">写操作 HITL 截停</StatusTag>
                          ) : (
                            <StatusTag tone="green">安全只读提取</StatusTag>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {subTab === 'adapters' && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <Card className="p-4 lg:col-span-2 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[#0F2544] flex items-center gap-1.5">
                <Wrench className="w-4 h-4 text-[#21569E]" />
                <span>已注册厂商适配器 ({adapters.length})</span>
              </h3>
              {canManage && (
                <button
                  type="button"
                  onClick={() =>
                    setAdapterForm({
                      vendorCode: '',
                      vendorName: '',
                      productVersions: '',
                      urlPatterns: '',
                      domFingerprints: '',
                      iframeSelectors: 'iframe',
                      fieldAnchorAttrs: 'name, aria-label, id',
                      tableRowSelectors: 'table tr',
                      writeButtonKeywords: '提交, 审批, 过账, 付款, 删除',
                      notes: '',
                      enabled: true,
                    })
                  }
                  className={btnSecondary}
                >
                  <span>+ 新增厂商</span>
                </button>
              )}
            </div>
            <div className="space-y-2">
              {adapters.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => fillAdapterForm(a)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                    adapterForm.vendorCode === a.vendorCode
                      ? 'border-[#21569E] bg-[#F0F6FF]'
                      : 'border-[#DCE5F2] bg-white hover:bg-[#F8FAFD]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[13px] text-[#0F2544]">{a.vendorName}</span>
                    <StatusTag tone={a.enabled ? 'green' : 'slate'}>{a.enabled ? '启用' : '停用'}</StatusTag>
                  </div>
                  <div className="text-[11px] text-[#697D9B] font-mono mt-0.5">
                    {a.vendorCode} · {a.productVersions || '通用版本'}
                  </div>
                  <div className="text-[11px] text-[#465B78] mt-1 line-clamp-2">{a.notes}</div>
                </button>
              ))}
            </div>
          </Card>

          <Card className="p-5 lg:col-span-3">
            <form onSubmit={(e) => void saveAdapter(e)} className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[14px] font-semibold text-[#0F2544]">热调优 / 新增国产系统 DOM 适配器</h3>
                <span className="text-[11px] text-[#697D9B]">无需发版即可响应客户现场老系统 DOM 差异</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">适配器编码 (vendorCode)</span>
                  <input
                    value={adapterForm.vendorCode}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, vendorCode: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                    placeholder="如 weaver_oa / sap_gui_web"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">厂商与系统名称</span>
                  <input
                    value={adapterForm.vendorName}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, vendorName: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE]"
                    placeholder="如 泛微 OA (Ecology E9)"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">适配版本范围</span>
                  <input
                    value={adapterForm.productVersions}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, productVersions: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">URL 特征（逗号分隔）</span>
                  <input
                    value={adapterForm.urlPatterns}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, urlPatterns: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">DOM 指纹（逗号分隔）</span>
                  <input
                    value={adapterForm.domFingerprints}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, domFingerprints: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">关键 iframe 选择器（逗号分隔）</span>
                  <input
                    value={adapterForm.iframeSelectors}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, iframeSelectors: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">字段稳定语义锚点属性</span>
                  <input
                    value={adapterForm.fieldAnchorAttrs}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, fieldAnchorAttrs: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#465B78] font-medium">写操作 HITL 截停关键词</span>
                  <input
                    value={adapterForm.writeButtonKeywords}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, writeButtonKeywords: e.target.value }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE]"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-[12px]">
                <span className="text-[#465B78] font-medium">现场适配说明</span>
                <textarea
                  rows={2}
                  value={adapterForm.notes}
                  onChange={(e) => setAdapterForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE]"
                />
              </label>
              <div className="flex items-center justify-between pt-2">
                <label className="inline-flex items-center gap-2 text-[12px] text-[#0F2544]">
                  <input
                    type="checkbox"
                    checked={adapterForm.enabled}
                    onChange={(e) => setAdapterForm((f) => ({ ...f, enabled: e.target.checked }))}
                  />
                  <span>启用该厂商适配器</span>
                </label>
                <button type="submit" disabled={!canManage || busy !== null} className={btnPrimary}>
                  <span>{canManage ? '保存热更新' : '仅管理员可编辑'}</span>
                </button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {subTab === 'shell' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-5 space-y-3">
            <h3 className="text-[14px] font-semibold text-[#0F2544] flex items-center gap-1.5">
              <Monitor className="w-4 h-4 text-[#21569E]" />
              <span>受控桌面浏览器壳企业策略配置</span>
            </h3>
            <p className="text-[12px] text-[#465B78] leading-relaxed">
              面向内网禁止安装 Chrome/Edge 浏览器插件的场景，使用双原生 WebContentsView 独立运行老系统与 HAFlow 副驾驶，彻底绕开 X-Frame-Options/CSP 拦截。
            </p>
            <form onSubmit={(e) => void savePolicy(e)} className="space-y-3 text-[12px]">
              <label className="block space-y-1">
                <span className="text-[#465B78] font-medium">HAFlow 指挥中枢地址 (仅 http/https)</span>
                <input
                  value={policyForm.hubOrigin}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, hubOrigin: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#465B78] font-medium">默认左侧老系统首页（可选，仅 http/https）</span>
                <input
                  value={policyForm.defaultStartUrl}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, defaultStartUrl: e.target.value }))}
                  placeholder="https://oa.corp.local/wui/index.html"
                  className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#465B78] font-medium">企业内网老系统域名白名单（每行或逗号分隔）</span>
                <textarea
                  rows={3}
                  value={policyForm.allowedLegacyHosts}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, allowedLegacyHosts: e.target.value }))}
                  className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[#465B78] font-medium">右侧副驾驶宽度 (px)</span>
                  <input
                    type="number"
                    min={320}
                    max={680}
                    value={policyForm.sidecarWidthPx}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, sidecarWidthPx: Number(e.target.value) }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[#465B78] font-medium">最大 iframe 穿透层级</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={policyForm.maxIframeDepth}
                    onChange={(e) => setPolicyForm((p) => ({ ...p, maxIframeDepth: Number(e.target.value) }))}
                    className="w-full px-2.5 py-1.5 rounded border border-[#C6D8EE] font-mono"
                  />
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-[#0F2544]">
                <input
                  type="checkbox"
                  checked={policyForm.enableWebMcpProbe}
                  onChange={(e) => setPolicyForm((p) => ({ ...p, enableWebMcpProbe: e.target.checked }))}
                />
                <span>优先探测 W3C WebMCP 原生能力，未命中时自动降级 DOM 适配器</span>
              </label>
              <div className="flex flex-wrap items-center gap-2 pt-2">
                <button type="submit" disabled={!canManage || busy !== null} className={btnPrimary}>
                  <span>{canManage ? '保存受控壳策略' : '仅管理员可修改'}</span>
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void exportPolicy()} className={btnSecondary}>
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 enterprise-policy.json</span>
                </button>
              </div>
            </form>
          </Card>

          <Card className="p-5 space-y-3">
            <h3 className="text-[14px] font-semibold text-[#0F2544] flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-[#146C43]" />
              <span>受控壳源码工程与安全基线</span>
            </h3>
            <div className="text-[12px] text-[#465B78] space-y-2">
              <div>
                <span className="font-semibold text-[#0F2544]">工程目录：</span>
                <span className="font-mono">{overview?.controlledShellPackage.directory}</span>
              </div>
              <div>
                <span className="font-semibold text-[#0F2544]">架构方案：</span>
                <span>{overview?.controlledShellPackage.framework}</span>
              </div>
              <div className="space-y-1">
                <div className="font-semibold text-[#0F2544]">强制安全红线（不可降级）：</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {(overview?.controlledShellPackage.securityInvariants || []).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-lg border border-[#DCE5F2] bg-[#F4F7FB] p-3 text-[#334E68]">
                <div className="font-semibold text-[#0F2544] mb-0.5">诚实交付边界说明</div>
                <div>{overview?.controlledShellPackage.windowsPackagingBoundary}</div>
              </div>
            </div>

            {exportedPolicyJson && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[12px] font-semibold text-[#0F2544]">
                    已生成 enterprise-policy.json（可随内网软件分发下发）
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([exportedPolicyJson], { type: 'application/json;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = 'enterprise-policy.json';
                        a.click();
                        URL.revokeObjectURL(url);
                        onSuccess('已触发下载 enterprise-policy.json');
                      }}
                      className={btnSecondary}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载文件</span>
                    </button>
                  </div>
                </div>
                <pre className="p-3 rounded-lg bg-[#0F172A] text-[#E2E8F0] text-[11px] overflow-x-auto max-h-56">
                  {exportedPolicyJson}
                </pre>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
