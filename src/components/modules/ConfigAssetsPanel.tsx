import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  GitBranch,
  History,
  Layers,
  Lock,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import {
  ConfigAsset,
  ConfigAssetDependency,
  ConfigAssetScopeTier,
  ConfigAssetStatus,
  ConfigAssetType,
  ConfigAssetVersion,
  ConfigDiffResult,
  ConfigImpactReport,
  ConfigPackageBundle,
  ConfigPackageImportPreview,
  ConfigPackageSummary,
  ConfigValidationRun,
} from '../../types/domain';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  KpiStrip,
  SectionHeader,
} from '../shared/ui';

interface ConfigAssetsPanelProps {
  canManage: boolean;
  onSuccess: (msg: string) => void;
  onError: (err: unknown) => void;
}

const ASSET_TYPE_LABELS: Record<ConfigAssetType, string> = {
  workflow_template: '工作流模板',
  process_config: '流程配置',
  field_mapping: '字段映射',
  business_rule: '业务规则',
  rule_bundle: '规则组合',
  skill: '技能配置',
  knowledge_policy: '知识策略',
  connector_config: '连接器配置',
  execution_policy: '执行策略',
  permission_policy: '权限策略',
  acceptance_rule: '验收规则',
};

const SCOPE_LABELS: Record<ConfigAssetScopeTier, string> = {
  platform_common: '平台通用',
  industry_template: '行业模板',
  customer_specific: '客户专属',
};

const STATUS_META: Record<ConfigAssetStatus, { label: string; cls: string }> = {
  draft: { label: '草稿', cls: 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]' },
  validated: { label: '已验证', cls: 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]' },
  published: { label: '已发布', cls: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]' },
  deprecated: { label: '已废弃', cls: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]' },
};

interface AssetDetailPayload {
  asset: ConfigAsset;
  versions: ConfigAssetVersion[];
  dependencies: ConfigAssetDependency[];
  dependents: ConfigAssetDependency[];
  validationRuns: ConfigValidationRun[];
  impact: ConfigImpactReport;
}

export function ConfigAssetsPanel({ canManage, onSuccess, onError }: ConfigAssetsPanelProps) {
  const [assets, setAssets] = useState<ConfigAsset[]>([]);
  const [packages, setPackages] = useState<ConfigPackageSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [scopeFilter, setScopeFilter] = useState<'all' | ConfigAssetScopeTier>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ConfigAssetType>('all');
  const [searchText, setSearchText] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AssetDetailPayload | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'versions' | 'deps' | 'validation'>('overview');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Version diff state
  const [diffLeft, setDiffLeft] = useState('');
  const [diffRight, setDiffRight] = useState('');
  const [diffResult, setDiffResult] = useState<ConfigDiffResult | null>(null);

  // Create modal / Import modal / Export modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState('');
  const [importTenant, setImportTenant] = useState('customer-b');
  const [importBindingsJson, setImportBindingsJson] = useState('{\n  "amount_field": "total_amount",\n  "contract_amount_field": "contract_amt",\n  "has_contract_field": "has_contract_flag",\n  "approval_threshold_yuan": 10000\n}');
  const [importPreview, setImportPreview] = useState<ConfigPackageImportPreview | null>(null);
  const [exportedBundle, setExportedBundle] = useState<ConfigPackageBundle | null>(null);
  const [showCreateVersion, setShowCreateVersion] = useState(false);
  const [newVersionReason, setNewVersionReason] = useState('');
  const [newVersionContent, setNewVersionContent] = useState('');

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const [assetRes, pkgRes] = await Promise.all([
        apiRequest<{ items: ConfigAsset[] }>('/config-assets'),
        apiRequest<{ items: ConfigPackageSummary[] }>('/config-assets/packages'),
      ]);
      setAssets(assetRes.items || []);
      setPackages(pkgRes.items || []);
    } catch (err) {
      onError(err);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  const loadDetail = useCallback(async (assetId: string) => {
    try {
      const data = await apiRequest<AssetDetailPayload>(`/config-assets/${encodeURIComponent(assetId)}`);
      setDetail(data);
      if (data.versions.length >= 2) {
        setDiffLeft(data.versions[1].version);
        setDiffRight(data.versions[0].version);
      } else if (data.versions.length === 1) {
        setDiffLeft(data.versions[0].version);
        setDiffRight(data.versions[0].version);
      }
      setDiffResult(null);
      setNewVersionContent(JSON.stringify(data.asset.content, null, 2));
    } catch (err) {
      onError(err);
    }
  }, [onError]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  const filteredAssets = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return assets.filter((a) => {
      if (scopeFilter !== 'all' && a.scopeTier !== scopeFilter) return false;
      if (typeFilter !== 'all' && a.assetType !== typeFilter) return false;
      if (q && !`${a.name} ${a.assetKey} ${a.category} ${a.tenantKey} ${a.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [assets, scopeFilter, typeFilter, searchText]);

  const kpis = useMemo(() => {
    const total = assets.length;
    const published = assets.filter((a) => a.status === 'published').length;
    const templates = assets.filter((a) => a.isTemplate).length;
    const drafts = assets.filter((a) => a.status === 'draft').length;
    return [
      { id: 'total', label: '配置资产总数', value: total, note: '统一标识与摘要' },
      { id: 'published', label: '已通过门禁发布', value: published, note: '含不可变快照' },
      { id: 'templates', label: '可复用模板资产', value: templates, note: `${packages.length} 个配置包` },
      { id: 'drafts', label: '待验证草稿', value: drafts, note: '验证通过方可发布' },
    ];
  }, [assets, packages.length]);

  const handleSyncDomain = async () => {
    setSyncing(true);
    try {
      const res = await apiRequest<{ syncedCount: number; skippedCount: number }>('/config-assets/sync-domain', {
        method: 'POST',
      });
      onSuccess(`已完成现有系统配置同步：新纳入 ${res.syncedCount} 项，跳过已存在 ${res.skippedCount} 项`);
      await loadList();
    } catch (err) {
      onError(err);
    } finally {
      setSyncing(false);
    }
  };

  const handleValidate = async (assetId: string) => {
    setBusyAction('validate');
    try {
      const run = await apiRequest<ConfigValidationRun>(`/config-assets/${encodeURIComponent(assetId)}/validate`, {
        method: 'POST',
        body: JSON.stringify({ targetEnv: 'production' }),
      });
      setDetailTab('validation');
      await Promise.all([loadList(), loadDetail(assetId)]);
      if (run.passed) {
        onSuccess(`五层自动验证通过（${run.summary.passedLayers}/${run.summary.totalLayers} 层通过）`);
      } else {
        onError(new Error(`验证未通过：共 ${run.summary.errorCount} 项阻断错误，请查看详情`));
      }
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublish = async (assetId: string, validationRunId?: string) => {
    setBusyAction('publish');
    try {
      const res = await apiRequest<{ asset: ConfigAsset; snapshot: { snapshotId: string } }>(
        `/config-assets/${encodeURIComponent(assetId)}/publish`,
        { method: 'POST', body: JSON.stringify({ validationRunId }) }
      );
      await Promise.all([loadList(), loadDetail(assetId)]);
      onSuccess(`已发布「${res.asset.name}」${res.asset.publishedVersion}，运行快照 ${res.snapshot.snapshotId}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateVersion = async () => {
    if (!detail) return;
    if (!newVersionReason.trim()) {
      onError(new Error('请填写本次版本变更原因'));
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(newVersionContent) as Record<string, unknown>;
    } catch {
      onError(new Error('配置正文 JSON 格式不正确'));
      return;
    }
    setBusyAction('version');
    try {
      const res = await apiRequest<{ asset: ConfigAsset; version: ConfigAssetVersion }>(
        `/config-assets/${encodeURIComponent(detail.asset.assetId)}/versions`,
        {
          method: 'POST',
          body: JSON.stringify({ content: parsed, changeReason: newVersionReason.trim(), bumpKind: 'patch' }),
        }
      );
      setShowCreateVersion(false);
      setNewVersionReason('');
      await Promise.all([loadList(), loadDetail(res.asset.assetId)]);
      onSuccess(`已创建新版本 ${res.version.version}（需重新执行五层验证后方可发布）`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleFreeze = async (assetId: string, version: string) => {
    setBusyAction('freeze');
    try {
      await apiRequest(`/config-assets/${encodeURIComponent(assetId)}/freeze`, {
        method: 'POST',
        body: JSON.stringify({ version }),
      });
      await loadDetail(assetId);
      onSuccess(`版本 ${version} 已冻结，不可再修改或删除`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollback = async (assetId: string, targetVersion: string) => {
    setBusyAction('rollback');
    try {
      const res = await apiRequest<{ restoredVersion: ConfigAssetVersion }>(
        `/config-assets/${encodeURIComponent(assetId)}/rollback`,
        { method: 'POST', body: JSON.stringify({ targetVersion, reason: `界面回滚至 ${targetVersion}` }) }
      );
      await Promise.all([loadList(), loadDetail(assetId)]);
      onSuccess(`已从 ${targetVersion} 恢复生成新草稿版本 ${res.restoredVersion.version}`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompareDiff = async () => {
    if (!detail || !diffLeft || !diffRight) return;
    try {
      const r = await apiRequest<ConfigDiffResult>(
        `/config-assets/${encodeURIComponent(detail.asset.assetId)}/diff?left=${encodeURIComponent(diffLeft)}&right=${encodeURIComponent(diffRight)}`
      );
      setDiffResult(r);
    } catch (err) {
      onError(err);
    }
  };

  const handleExportAssetPackage = async (asset: ConfigAsset) => {
    setBusyAction('export');
    try {
      const bundle = await apiRequest<ConfigPackageBundle>('/config-assets/packages/export', {
        method: 'POST',
        body: JSON.stringify({
          packageKey: `${asset.assetKey}-kit`,
          name: `${asset.name} 配置包`,
          version: asset.publishedVersion || asset.currentVersion,
          category: asset.category,
          tags: asset.tags,
          scopeTier: asset.isTemplate ? asset.scopeTier : 'industry_template',
          rootAssetIds: [asset.assetId],
          mode: 'with_dependencies',
          saveToLibrary: true,
        }),
      });
      setExportedBundle(bundle);
      await loadList();
      onSuccess(`已导出无凭据配置包「${bundle.name}」（含 ${bundle.assets.length} 项资产）`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPackageJson = (bundle: ConfigPackageBundle) => {
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bundle.packageKey}-${bundle.version}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDeleteAsset = async (assetId: string) => {
    setBusyAction('delete');
    try {
      await apiRequest(`/config-assets/${encodeURIComponent(assetId)}`, { method: 'DELETE' });
      setSelectedId(null);
      await loadList();
      onSuccess('已删除无引用的草稿配置资产');
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportPreview = async () => {
    let parsedBundle: unknown;
    let parsedBindings: Record<string, unknown> = {};
    try {
      parsedBundle = JSON.parse(importText);
    } catch {
      onError(new Error('配置包 JSON 格式非法'));
      return;
    }
    try {
      if (importBindingsJson.trim()) parsedBindings = JSON.parse(importBindingsJson) as Record<string, unknown>;
    } catch {
      onError(new Error('参数绑定 JSON 格式非法'));
      return;
    }
    setBusyAction('import_preview');
    try {
      const preview = await apiRequest<ConfigPackageImportPreview>('/config-assets/packages/import-preview', {
        method: 'POST',
        body: JSON.stringify({ bundle: parsedBundle, tenantKey: importTenant.trim() || 'default', parameterBindings: parsedBindings }),
      });
      setImportPreview(preview);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportApply = async () => {
    let parsedBundle: unknown;
    let parsedBindings: Record<string, unknown> = {};
    try {
      parsedBundle = JSON.parse(importText);
      if (importBindingsJson.trim()) parsedBindings = JSON.parse(importBindingsJson) as Record<string, unknown>;
    } catch {
      onError(new Error('JSON 解析失败'));
      return;
    }
    setBusyAction('import_apply');
    try {
      const res = await apiRequest<{ importedAssets: ConfigAsset[]; skippedKeys: string[] }>(
        '/config-assets/packages/import',
        {
          method: 'POST',
          body: JSON.stringify({
            bundle: parsedBundle,
            tenantKey: importTenant.trim() || 'default',
            parameterBindings: parsedBindings,
            conflictStrategy: 'new_version',
          }),
        }
      );
      setShowImportModal(false);
      setImportPreview(null);
      await loadList();
      onSuccess(`已向租户「${importTenant}」导入 ${res.importedAssets.length} 项配置资产，请执行五层验证后再发布`);
    } catch (err) {
      onError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenTemplateBundle = async (pkgId: string) => {
    try {
      const bundle = await apiRequest<ConfigPackageBundle>(`/config-assets/packages/${encodeURIComponent(pkgId)}`);
      setImportText(JSON.stringify(bundle, null, 2));
      setImportPreview(null);
      setShowImportModal(true);
    } catch (err) {
      onError(err);
    }
  };

  const latestVal = detail?.validationRuns?.[0] || null;

  return (
    <div className="space-y-4">
      <SectionHeader
        title="配置资产化与跨客户复用"
        subtitle="将流程配置、字段映射、业务规则、技能与策略沉淀为可版本化、可自动验证、可安全导出的独立软件资产，彻底告别「一客一版」。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void loadList()} className={btnSecondary} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
            </button>
            {canManage && (
              <>
                <button type="button" onClick={() => void handleSyncDomain()} className={btnSecondary} disabled={syncing}>
                  <Layers className="w-3.5 h-3.5" /> {syncing ? '同步中...' : '同步现有系统配置'}
                </button>
                <button type="button" onClick={() => { setImportPreview(null); setShowImportModal(true); }} className={btnPrimary}>
                  <Upload className="w-3.5 h-3.5" /> 导入配置包
                </button>
              </>
            )}
          </div>
        }
      />

      <KpiStrip items={kpis} />

      {/* Local template library strip */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-[#21569E]" />
            <h3 className="text-[14px] font-semibold text-[#0F2544]">本地配置包与标准模板库</h3>
            <span className="text-[12px] text-[#64748B]">私有化离线可用 · 严禁包含凭据与客户运行数据</span>
          </div>
        </div>
        {packages.length === 0 ? (
          <div className="text-[13px] text-[#64748B] py-2">暂无已保存配置包，可在下方资产详情中点击「导出配置包」。</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {packages.map((pkg) => (
              <div key={pkg.packageId} className="rounded-lg border border-[#D8E2F0] bg-[#F8FAFD] p-3 flex flex-col justify-between gap-2">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[13px] font-semibold text-[#0D306F] truncate">{pkg.name}</div>
                    <span className="text-[11px] font-mono text-[#465B78] shrink-0">{pkg.version}</span>
                  </div>
                  <div className="text-[12px] text-[#526580] mt-1 line-clamp-2">{pkg.description || pkg.packageKey}</div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[11px] text-[#465B78]">
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#D8E2F0]">{SCOPE_LABELS[pkg.scopeTier]}</span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#D8E2F0]">含 {pkg.assetCount} 项资产</span>
                    <span className="font-mono text-[#64748B]">#{pkg.contentHash.slice(0, 8)}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => void handleOpenTemplateBundle(pkg.packageId)}
                      className="text-[12px] font-medium text-[#21569E] hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" /> 复用到新客户
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Main split workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <Card className="lg:col-span-5 p-3 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜索资产名称、标识、租户或标签..."
              className="flex-1 px-2.5 py-1.5 text-[13px] rounded-md border border-[#CBD8EA] bg-white focus:outline-none focus:border-[#21569E]"
            />
            <select
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as 'all' | ConfigAssetScopeTier)}
              className="px-2 py-1.5 text-[12px] rounded-md border border-[#CBD8EA] bg-white"
            >
              <option value="all">全部作用域</option>
              <option value="platform_common">平台通用</option>
              <option value="industry_template">行业模板</option>
              <option value="customer_specific">客户专属</option>
            </select>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | ConfigAssetType)}
              className="px-2 py-1.5 text-[12px] rounded-md border border-[#CBD8EA] bg-white"
            >
              <option value="all">全部类型</option>
              {Object.entries(ASSET_TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>

          {loading ? (
            <div className="py-8 text-center text-[13px] text-[#64748B]">正在加载配置资产...</div>
          ) : filteredAssets.length === 0 ? (
            <EmptyBox title="未找到匹配的配置资产" desc="点击「同步现有系统配置」可将泛微 E9 字段映射、自定义技能、工作流与治理策略一键纳入管理。" />
          ) : (
            <div className="space-y-1.5 max-h-[600px] overflow-y-auto pr-1">
              {filteredAssets.map((a) => {
                const st = STATUS_META[a.status];
                const active = selectedId === a.assetId;
                return (
                  <button
                    key={a.assetId}
                    type="button"
                    onClick={() => { setSelectedId(a.assetId); setDetailTab('overview'); }}
                    className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                      active ? 'bg-[#EFF6FF] border-[#93C5FD]' : 'bg-white border-[#E2E8F0] hover:bg-[#F8FAFD]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[13px] font-semibold text-[#0F2544] leading-snug">{a.name}</div>
                      <span className={`text-[11px] px-1.5 py-0.5 rounded border shrink-0 ${st.cls}`}>{st.label}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px] text-[#526580]">
                      <span>{ASSET_TYPE_LABELS[a.assetType]}</span>
                      <span>·</span>
                      <span>{SCOPE_LABELS[a.scopeTier]}</span>
                      <span>·</span>
                      <span className="font-mono">{a.currentVersion}</span>
                      <span>·</span>
                      <span className="text-[#64748B]">租户：{a.tenantKey}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="lg:col-span-7 p-4 min-h-[420px]">
          {!detail ? (
            <EmptyBox title="请选择左侧配置资产" desc="查看资产详情、版本历史与对比、依赖与影响分析，以及五层自动验证与发布门禁结果。" />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-[#0D306F]">{detail.asset.name}</h3>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded border ${STATUS_META[detail.asset.status].cls}`}>
                      {STATUS_META[detail.asset.status].label}
                    </span>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#334155]">
                      {detail.asset.currentVersion}
                    </span>
                  </div>
                  <div className="text-[12px] text-[#526580] mt-1">
                    {detail.asset.assetId} · {ASSET_TYPE_LABELS[detail.asset.assetType]} · 租户 {detail.asset.tenantKey} · SHA-256:{' '}
                    <span className="font-mono">{detail.asset.contentHash.slice(0, 12)}</span>
                  </div>
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => void handleValidate(detail.asset.assetId)} className={btnSecondary} disabled={busyAction !== null}>
                      <ShieldCheck className="w-3.5 h-3.5" /> 五层验证
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePublish(detail.asset.assetId, latestVal?.runId)}
                      className={btnPrimary}
                      disabled={busyAction !== null}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> 发布生产
                    </button>
                    <button type="button" onClick={() => void handleExportAssetPackage(detail.asset)} className={btnSecondary} disabled={busyAction !== null}>
                      <Download className="w-3.5 h-3.5" /> 导出配置包
                    </button>
                    <button type="button" onClick={() => void handleDeleteAsset(detail.asset.assetId)} className={btnDanger} disabled={busyAction !== null} title={detail.impact.canDelete ? '删除草稿' : detail.impact.blockingReasons.join('；')}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1 border-b border-[#E2E8F0]">
                {[
                  { id: 'overview' as const, label: '概览与参数', icon: Layers },
                  { id: 'versions' as const, label: `版本与对比 (${detail.versions.length})`, icon: History },
                  { id: 'deps' as const, label: `依赖与影响 (${detail.dependencies.length}/${detail.dependents.length})`, icon: GitBranch },
                  { id: 'validation' as const, label: `验证与门禁 (${detail.validationRuns.length})`, icon: ShieldCheck },
                ].map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setDetailTab(t.id)}
                      className={`px-3 py-1.5 text-[12px] flex items-center gap-1.5 border-b-2 transition-colors cursor-pointer ${
                        detailTab === t.id
                          ? 'border-[#21569E] text-[#0D306F] font-semibold'
                          : 'border-transparent text-[#526580] hover:text-[#0F2544]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" /> {t.label}
                    </button>
                  );
                })}
              </div>

              {detailTab === 'overview' && (
                <div className="space-y-3">
                  <p className="text-[13px] text-[#334155]">{detail.asset.description || '暂无用途说明'}</p>
                  <div className="grid grid-cols-2 gap-2 text-[12px]">
                    <div className="rounded border border-[#E2E8F0] p-2 bg-[#F8FAFD]">
                      <div className="text-[#64748B]">已发布版本</div>
                      <div className="font-mono text-[#0F2544] mt-0.5">{detail.asset.publishedVersion || '尚未发布'}</div>
                    </div>
                    <div className="rounded border border-[#E2E8F0] p-2 bg-[#F8FAFD]">
                      <div className="text-[#64748B]">来源模板溯源</div>
                      <div className="font-mono text-[#0F2544] mt-0.5">
                        {detail.asset.originTemplateId ? `${detail.asset.originTemplateId} (${detail.asset.originTemplateVersion})` : '独立资产'}
                      </div>
                    </div>
                  </div>

                  {detail.asset.parameters.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[12px] font-semibold text-[#0F2544]">参数化定义与当前绑定</div>
                      <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                        {detail.asset.parameters.map((p) => {
                          const bound = detail.asset.parameterBindings[p.key];
                          return (
                            <div key={p.key} className="px-3 py-2 flex items-center justify-between text-[12px] gap-2">
                              <div>
                                <span className="font-medium text-[#0F2544]">{p.label}</span>{' '}
                                <span className="font-mono text-[#64748B]">({p.key})</span>
                                {p.required && <span className="ml-1 text-[#DC2626]">*</span>}
                              </div>
                              <div className="font-mono text-[#1E3A8A]">
                                {bound !== undefined && bound !== '' ? String(bound) : p.defaultValue !== undefined ? `默认: ${String(p.defaultValue)}` : '未绑定'}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#0F2544]">配置正文 (JSON)</span>
                      {canManage && (
                        <button type="button" onClick={() => setShowCreateVersion(true)} className="text-[12px] text-[#21569E] hover:underline flex items-center gap-1 cursor-pointer">
                          <Plus className="w-3 h-3" /> 基于当前创建新版本
                        </button>
                      )}
                    </div>
                    <pre className="p-3 rounded-lg bg-[#0F172A] text-[#E2E8F0] text-[11px] font-mono overflow-x-auto max-h-60">
                      {JSON.stringify(detail.asset.content, null, 2)}
                    </pre>
                  </div>
                </div>
              )}

              {detailTab === 'versions' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 bg-[#F8FAFD] border border-[#E2E8F0] rounded-lg p-2.5 text-[12px]">
                    <select value={diffLeft} onChange={(e) => setDiffLeft(e.target.value)} className="px-2 py-1 border border-[#CBD8EA] rounded bg-white">
                      {detail.versions.map((v) => <option key={v.versionId} value={v.version}>{v.version} ({v.status})</option>)}
                    </select>
                    <ArrowRight className="w-3.5 h-3.5 text-[#64748B]" />
                    <select value={diffRight} onChange={(e) => setDiffRight(e.target.value)} className="px-2 py-1 border border-[#CBD8EA] rounded bg-white">
                      {detail.versions.map((v) => <option key={v.versionId} value={v.version}>{v.version} ({v.status})</option>)}
                    </select>
                    <button type="button" onClick={() => void handleCompareDiff()} className={btnSecondary}>对比差异</button>
                  </div>

                  {diffResult && (
                    <div className="border border-[#BFDBFE] bg-[#EFF6FF] rounded-lg p-3 space-y-1.5 text-[12px]">
                      <div className="font-semibold text-[#1E3A8A]">
                        {diffResult.identical ? '两个版本内容完全一致' : `检测到 ${diffResult.entries.length} 处字段变更`}
                      </div>
                      {diffResult.entries.map((entry, idx) => (
                        <div key={idx} className="font-mono text-[11px] bg-white rounded px-2 py-1 border border-[#DBEAFE]">
                          <span className="font-semibold text-[#0F2544]">{entry.path}</span> [{entry.kind}]:{' '}
                          <span className="text-[#B91C1C]">{JSON.stringify(entry.before)}</span> →{' '}
                          <span className="text-[#047857]">{JSON.stringify(entry.after)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                    {detail.versions.map((v) => (
                      <div key={v.versionId} className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-[#0D306F]">{v.version}</span>
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569]">{v.status}</span>
                            <span className="font-mono text-[11px] text-[#64748B]">#{v.contentHash.slice(0, 8)}</span>
                          </div>
                          <div className="text-[#526580] mt-0.5">{v.changeReason || '无变更说明'} · {v.createdBy} · {v.createdAt}</div>
                        </div>
                        {canManage && (
                          <div className="flex items-center gap-1.5">
                            {v.status !== 'frozen' && (
                              <button type="button" onClick={() => void handleFreeze(detail.asset.assetId, v.version)} className="text-[11px] text-[#475569] hover:text-[#0F2544] flex items-center gap-1 cursor-pointer">
                                <Lock className="w-3 h-3" /> 冻结
                              </button>
                            )}
                            <button type="button" onClick={() => void handleRollback(detail.asset.assetId, v.version)} className="text-[11px] text-[#21569E] hover:underline flex items-center gap-1 cursor-pointer">
                              <RotateCcw className="w-3 h-3" /> 回滚恢复
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detailTab === 'deps' && (
                <div className="space-y-3 text-[12px]">
                  {!detail.impact.canDelete && (
                    <div className="rounded-lg border border-[#FCD34D] bg-[#FFFBEB] p-2.5 flex items-start gap-2 text-[#92400E]">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold">删除保护已生效</div>
                        <div>{detail.impact.blockingReasons.join('；')}</div>
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="font-semibold text-[#0F2544] mb-1.5">当前资产依赖（出向）</div>
                    {detail.dependencies.length === 0 ? (
                      <div className="text-[#64748B]">无外部依赖资产</div>
                    ) : (
                      <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                        {detail.dependencies.map((d) => (
                          <div key={`${d.toAssetId}-${d.dependencyKind}`} className="px-3 py-2 flex items-center justify-between">
                            <div>
                              <span className="font-medium text-[#0F2544]">{d.targetName || d.toAssetId}</span>
                              <span className="ml-2 text-[#64748B]">[{d.dependencyKind}]</span>
                            </div>
                            <span className="font-mono text-[#475569]">{d.targetVersion || '未知'}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="font-semibold text-[#0F2544] mb-1.5">被以下资产引用（影响范围：{detail.impact.impactedAssets.length} 项）</div>
                    {detail.impact.impactedAssets.length === 0 ? (
                      <div className="text-[#64748B]">当前没有下游资产引用此配置</div>
                    ) : (
                      <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                        {detail.impact.impactedAssets.map((imp) => (
                          <div key={imp.assetId} className="px-3 py-2 flex items-center justify-between">
                            <div>
                              <span className="font-medium text-[#0F2544]">{imp.name}</span>
                              <span className="ml-2 text-[#64748B]">（深度 {imp.depth} · 需重新验证）</span>
                            </div>
                            <span className={`text-[11px] px-1.5 py-0.5 rounded border ${STATUS_META[imp.status].cls}`}>
                              {STATUS_META[imp.status].label}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {detailTab === 'validation' && (
                <div className="space-y-3 text-[12px]">
                  {!latestVal ? (
                    <EmptyBox title="尚未执行五层自动验证" desc="点击右上角「五层验证」，验证全部通过后才能发布至生产环境。" />
                  ) : (
                    <>
                      <div className={`p-3 rounded-lg border flex items-center justify-between ${latestVal.passed ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'}`}>
                        <div className="font-semibold">
                          {latestVal.passed ? '五层校验通过 · 允许发布生产' : `验证阻断 · 共 ${latestVal.summary.errorCount} 项错误`}
                        </div>
                        <div className="font-mono text-[11px]">{latestVal.assetVersion} · #{latestVal.contentHash.slice(0, 8)}</div>
                      </div>
                      <div className="space-y-2">
                        {latestVal.layers.map((layer) => (
                          <div key={layer.layer} className="border border-[#E2E8F0] rounded-lg p-2.5 space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-[#0F2544]">{layer.label}</span>
                              <span className={`text-[11px] font-medium ${layer.passed ? (layer.warnings.length > 0 ? 'text-[#B45309]' : 'text-[#047857]') : 'text-[#B91C1C]'}`}>
                                {layer.passed ? (layer.warnings.length > 0 ? `通过（${layer.warnings.length} 提醒）` : '通过') : `失败（${layer.errors.length} 错误）`}
                              </span>
                            </div>
                            <div className="text-[#526580]">{layer.summary}</div>
                            {layer.errors.map((err, i) => (
                              <div key={i} className="text-[#B91C1C] bg-[#FEF2F2] rounded px-2 py-1 text-[11px]">[{err.code}] {err.message}</div>
                            ))}
                            {layer.warnings.map((w, i) => (
                              <div key={i} className="text-[#92400E] bg-[#FFFBEB] rounded px-2 py-1 text-[11px]">[{w.code}] {w.message}</div>
                            ))}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Exported Bundle Modal */}
      {exportedBundle && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-2xl w-full p-5 space-y-3 shadow-xl border border-[#CBD8EA]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-[#0D306F]">
                <Archive className="w-4 h-4" /> 配置包已生成（不含任何凭据）
              </div>
              <button type="button" onClick={() => setExportedBundle(null)} className="text-[#64748B] hover:text-[#0F2544] cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="text-[12px] text-[#465B78]">
              包名：{exportedBundle.name} · 版本 {exportedBundle.version} · 完整性摘要：<span className="font-mono">{exportedBundle.manifestHash.slice(0, 16)}...</span>
            </div>
            <pre className="p-3 rounded-lg bg-[#0F172A] text-[#E2E8F0] text-[11px] font-mono max-h-72 overflow-auto">
              {JSON.stringify(exportedBundle, null, 2)}
            </pre>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setExportedBundle(null)} className={btnSecondary}>关闭</button>
              <button type="button" onClick={() => handleDownloadPackageJson(exportedBundle)} className={btnPrimary}>
                <Download className="w-3.5 h-3.5" /> 下载 JSON 配置包
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Version Modal */}
      {showCreateVersion && detail && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-2xl w-full p-5 space-y-3 shadow-xl border border-[#CBD8EA]">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-[#0D306F]">创建新版本（不会覆盖已发布历史）</div>
              <button type="button" onClick={() => setShowCreateVersion(false)} className="text-[#64748B] cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <input
              type="text"
              value={newVersionReason}
              onChange={(e) => setNewVersionReason(e.target.value)}
              placeholder="必填：本次修改原因（例如：调整审批阈值或更新字段映射）"
              className="w-full px-3 py-2 text-[13px] border border-[#CBD8EA] rounded-md"
            />
            <textarea
              value={newVersionContent}
              onChange={(e) => setNewVersionContent(e.target.value)}
              rows={10}
              className="w-full px-3 py-2 text-[12px] font-mono border border-[#CBD8EA] rounded-md bg-[#F8FAFD]"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreateVersion(false)} className={btnSecondary}>取消</button>
              <button type="button" onClick={() => void handleCreateVersion()} className={btnPrimary} disabled={busyAction !== null}>保存新版本</button>
            </div>
          </div>
        </div>
      )}

      {/* Import Package Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-3xl w-full p-5 space-y-3 shadow-xl border border-[#CBD8EA] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="font-semibold text-[#0D306F] flex items-center gap-2"><Upload className="w-4 h-4" /> 导入跨客户配置包（两阶段预检查）</div>
              <button type="button" onClick={() => setShowImportModal(false)} className="text-[#64748B] cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
              <div>
                <label className="font-medium text-[#334155]">目标客户租户标识 (tenantKey)</label>
                <input type="text" value={importTenant} onChange={(e) => setImportTenant(e.target.value)} className="w-full mt-1 px-2.5 py-1.5 border border-[#CBD8EA] rounded-md" />
              </div>
              <div>
                <label className="font-medium text-[#334155]">目标客户参数绑定 (JSON)</label>
                <textarea rows={3} value={importBindingsJson} onChange={(e) => setImportBindingsJson(e.target.value)} className="w-full mt-1 px-2.5 py-1.5 font-mono text-[11px] border border-[#CBD8EA] rounded-md" />
              </div>
            </div>
            <div className="text-[12px]">
              <label className="font-medium text-[#334155]">配置包 JSON 内容</label>
              <textarea rows={8} value={importText} onChange={(e) => { setImportText(e.target.value); setImportPreview(null); }} placeholder="粘贴 haflow-config-package JSON..." className="w-full mt-1 px-2.5 py-1.5 font-mono text-[11px] border border-[#CBD8EA] rounded-md bg-[#F8FAFD]" />
            </div>

            {importPreview && (
              <div className={`p-3 rounded-lg border text-[12px] space-y-1 ${importPreview.valid ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]' : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'}`}>
                <div className="font-semibold">
                  预检查结果：{importPreview.valid ? `通过（新增 ${importPreview.assetsToCreate} 项 / 冲突待升版 ${importPreview.assetsToUpdate} 项）` : '未通过，禁止导入'}
                </div>
                {importPreview.securityErrors.map((e, i) => <div key={i}>安全拦截：{e}</div>)}
                {importPreview.formatErrors.map((e, i) => <div key={i}>格式错误：{e}</div>)}
                {importPreview.unboundParameters.length > 0 && (
                  <div className="text-[#92400E]">待绑定必需参数：{importPreview.unboundParameters.join('、')}</div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowImportModal(false)} className={btnSecondary}>取消</button>
              <button type="button" onClick={() => void handleImportPreview()} className={btnSecondary} disabled={busyAction !== null || !importText.trim()}>先执行预检查</button>
              <button type="button" onClick={() => void handleImportApply()} className={btnPrimary} disabled={busyAction !== null || !importPreview?.valid}>确认导入</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
