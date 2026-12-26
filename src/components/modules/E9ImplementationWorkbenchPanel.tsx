import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Layers,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiClient';
import type {
  E9AmountUnit,
  E9CapabilityDiagnosticReport,
  E9DryRunResult,
  E9FieldMappingEntry,
  E9GlobalControlState,
  E9LegacyMigrationRecord,
  E9StructuredRuleItem,
  E9WorkflowBatch,
  E9WorkflowGroupSuggestion,
  E9WorkflowInventoryItem,
} from '../../types/domain';
import {
  btnDanger,
  btnPrimary,
  btnSecondary,
  Card,
  EmptyBox,
  Field,
  inputCls,
  selectCls,
} from '../shared/ui';

type WorkbenchTab = 'inventory' | 'mapping' | 'rules' | 'batches';

interface OverviewPayload {
  control: E9GlobalControlState;
  loaderVersion: string;
  protocolVersion: string;
  canManageConfig: boolean;
  metrics: {
    totalInventory: number;
    hasAuthoritativeBaseline: boolean;
    reportedTotal: number | null;
    activePublished: number;
    grayCount: number;
    draftCount: number;
    driftBlockedCount: number;
    stoppedCount: number;
    batchCount: number;
  };
  latestDiagnostic: E9CapabilityDiagnosticReport | null;
}

const STATUS_BADGE: Record<string, string> = {
  pass: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  published: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  gray: 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]',
  draft: 'bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]',
  warning: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
  unverified: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
  external_env_required: 'bg-[#FFF7ED] text-[#9A3412] border-[#FDBA74]',
  fail: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  drift_blocked: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  stopped: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
  disabled: 'bg-[#F1F5F9] text-[#64748B] border-[#CBD5E1]',
  unconfigured: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]',
};

const STATUS_LABEL: Record<string, string> = {
  pass: '通过',
  warning: '关注',
  fail: '阻断',
  unverified: '未核验',
  external_env_required: '外部环境待验证',
  published: '已发布锁定',
  gray: '灰度中',
  draft: '草稿',
  validated: '已验证',
  stopped: '已停用',
  drift_blocked: '漂移已停用',
  disabled: '已禁用',
  unconfigured: '未配置',
};

const DEFAULT_MAPPING_ROWS: E9FieldMappingEntry[] = [
  { semanticKey: 'title', semanticLabel: '单据标题', physicalFieldId: 'requestname', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: true },
  { semanticKey: 'amount', semanticLabel: '本次付款金额', physicalFieldId: '', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: true },
  { semanticKey: 'paymentType', semanticLabel: '付款类型', physicalFieldId: '', fieldType: 'select', source: 'wfform_main', visibility: 'visible', required: true },
  { semanticKey: 'hasContract', semanticLabel: '是否有合同', physicalFieldId: '', fieldType: 'boolean', source: 'wfform_main', visibility: 'visible', required: false },
  { semanticKey: 'contractAmountYuan', semanticLabel: '合同总金额', physicalFieldId: '', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
  { semanticKey: 'historicalPaidYuan', semanticLabel: '历史已付金额', physicalFieldId: '', fieldType: 'currency', source: 'wfform_main', visibility: 'visible', unit: 'yuan', required: false },
  { semanticKey: 'bankAccount', semanticLabel: '收款银行账号', physicalFieldId: '', fieldType: 'text', source: 'wfform_main', visibility: 'visible', required: false },
];

const DEFAULT_RULES: E9StructuredRuleItem[] = [
  {
    ruleCode: 'PAY_TYPE_INVOICE',
    name: '含票付款须具备已核验发票（通用合同不可替代）',
    layer: 'hard_guardrail',
    enabled: true,
    immutable: true,
    action: 'block',
    description: '可读合同附件、文件名或大模型猜测均不得放行发票核验。',
    sourceOrigin: 'builtin',
  },
  {
    ruleCode: 'PAY_CONTRACT_CAP',
    name: '合同累计付款上限校验（缺失历史已付标未核验）',
    layer: 'workflow_node',
    enabled: true,
    action: 'must_review',
    sourceOrigin: 'builtin',
  },
  {
    ruleCode: 'PARAM_APPROVAL_THRESHOLD',
    name: '大额付款升级复核阈值（元）',
    layer: 'global_fallback',
    enabled: true,
    action: 'warn',
    params: { threshold: 50000 },
    sourceOrigin: 'consultant',
  },
];

export interface E9ImplementationWorkbenchPanelProps {
  canManage: boolean;
  onSuccess?: (msg: string) => void;
  onError?: (err: unknown) => void;
  onNavigateConfigAssets?: () => void;
}

export function E9ImplementationWorkbenchPanel({
  canManage,
  onSuccess,
  onError,
  onNavigateConfigAssets,
}: E9ImplementationWorkbenchPanelProps) {
  const [tab, setTab] = useState<WorkbenchTab>('inventory');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [inventory, setInventory] = useState<E9WorkflowInventoryItem[]>([]);
  const [groups, setGroups] = useState<E9WorkflowGroupSuggestion[]>([]);
  const [batches, setBatches] = useState<E9WorkflowBatch[]>([]);
  const [migrations, setMigrations] = useState<E9LegacyMigrationRecord[]>([]);
  const [dryRuns, setDryRuns] = useState<E9DryRunResult[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  // Inventory filters & import
  const [search, setSearch] = useState('');
  const [driftOnly, setDriftOnly] = useState(false);
  const [manifestText, setManifestText] = useState(
    '101,对公含票付款申请,财务资金,-42,1,active\n102,采购预付款流程,采购管理,-43,1,active'
  );

  // Loader guide modal/panel
  const [showLoaderGuide, setShowLoaderGuide] = useState(false);
  const [loaderData, setLoaderData] = useState<{ script: string; guide: { installSteps: string[]; disableSteps: string[]; patchHonestyNote: string } } | null>(null);

  // Mapping editor
  const [selectedWfId, setSelectedWfId] = useState('');
  const [formKind, setFormKind] = useState<'expense_payment' | 'employee_expense'>('expense_payment');
  const [mappingRows, setMappingRows] = useState<E9FieldMappingEntry[]>(DEFAULT_MAPPING_ROWS);
  const [remarkFieldId, setRemarkFieldId] = useState('remark');

  // Rules & dry run
  const [rules, setRules] = useState<E9StructuredRuleItem[]>(DEFAULT_RULES);
  const [dryMode, setDryMode] = useState<'synthetic' | 'masked_replay' | 'live_e9_readonly'>('synthetic');
  const [dryAmount, setDryAmount] = useState('68000');
  const [dryPayType, setDryPayType] = useState('含票付款');
  const [dryHasContract, setDryHasContract] = useState<'yes' | 'no'>('yes');
  const [dryContractAmt, setDryContractAmt] = useState('100000');
  const [dryHistPaid, setDryHistPaid] = useState('');
  const [dryResult, setDryResult] = useState<E9DryRunResult | null>(null);

  // Batch freeze
  const [batchName, setBatchName] = useState('第一批：对公付款试点流程');
  const [selectedBatchWfIds, setSelectedBatchWfIds] = useState<string[]>([]);
  const [grayUserIdsText, setGrayUserIdsText] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [ov, inv, gr, bt, dr] = await Promise.all([
        apiRequest<OverviewPayload>('/e9-workbench/overview'),
        apiRequest<{ items: E9WorkflowInventoryItem[] }>(`/e9-workbench/inventory?driftOnly=${driftOnly ? 'true' : 'false'}${search ? `&search=${encodeURIComponent(search)}` : ''}`),
        apiRequest<{ groups: E9WorkflowGroupSuggestion[] }>('/e9-workbench/groups/suggest'),
        apiRequest<{ items: E9WorkflowBatch[] }>('/e9-workbench/batches'),
        apiRequest<{ items: E9DryRunResult[] }>('/e9-workbench/dry-runs'),
      ]);
      setOverview(ov);
      setInventory(inv.items || []);
      setGroups(gr.groups || []);
      setBatches(bt.items || []);
      setDryRuns(dr.items || []);
      if (!selectedWfId && inv.items && inv.items.length > 0) {
        setSelectedWfId(inv.items[0].workflowId);
      }
      if (canManage) {
        const mig = await apiRequest<{ items: E9LegacyMigrationRecord[] }>('/e9-workbench/legacy-migrations');
        setMigrations(mig.items || []);
      }
    } catch (err) {
      onError?.(err);
    }
  }, [canManage, driftOnly, onError, search, selectedWfId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
      await loadAll();
    } catch (err) {
      onError?.(err);
    } finally {
      setBusy(null);
    }
  };

  const handleToggleKillSwitch = () => runAction('kill', async () => {
    const next = !overview?.control.killSwitchEnabled;
    await apiRequest('/e9-workbench/kill-switch', {
      method: 'POST',
      body: JSON.stringify({
        enabled: next,
        reason: next ? '实施工作台手动触发全局紧急停用' : '核查完毕，恢复下发锁定运行配置',
      }),
    });
    onSuccess?.(next ? '已启用全局紧急停用，全部运行配置立即停止下发' : '已解除全局紧急停用');
  });

  const handleOpenLoaderGuide = () => runAction('loader', async () => {
    const data = await apiRequest<{ script: string; guide: { installSteps: string[]; disableSteps: string[]; patchHonestyNote: string } }>('/e9-workbench/loader');
    setLoaderData(data);
    setShowLoaderGuide((v) => !v);
  });

  const handleRunDiagnostics = () => runAction('diag', async () => {
    await apiRequest('/e9-workbench/diagnostics/run', { method: 'POST', body: JSON.stringify({}) });
    onSuccess?.('已完成分项能力体检（连通性就绪不代表全部业务能力已通过）');
  });

  const handleImportManifest = () => runAction('import', async () => {
    const lines = manifestText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const items = lines.map((line) => {
      const parts = line.split(/[,，\t]/).map((s) => s.trim());
      return {
        workflowId: parts[0] || '',
        workflowName: parts[1] || parts[0] || '',
        categoryName: parts[2] || '未分类',
        formId: parts[3] || '',
        isBill: parts[4] || '',
        e9Status: (parts[5] === 'disabled' ? 'disabled' : parts[5] === 'historical' ? 'historical' : 'active') as 'active' | 'disabled' | 'historical',
      };
    }).filter((x) => x.workflowId);
    const res = await apiRequest<{ importedCount: number; updatedCount: number; duplicateInBatchCount: number }>('/e9-workbench/inventory/import', {
      method: 'POST',
      body: JSON.stringify({ items, sourceMode: 'manifest_import', hasAuthoritativeBaseline: true, reportedTotal: items.length }),
    });
    onSuccess?.(`清单导入完成：新增 ${res.importedCount} 条，更新 ${res.updatedCount} 条，批内去重 ${res.duplicateInBatchCount} 条`);
  });

  const handleSaveMapping = () => runAction('save-map', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const wf = inventory.find((i) => i.workflowId === selectedWfId);
    const res = await apiRequest<{ blockingIssues: string[] }>(`/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/field-mapping`, {
      method: 'POST',
      body: JSON.stringify({
        workflowName: wf?.workflowName || selectedWfId,
        formId: wf?.formId || '',
        isBill: wf?.isBill || '',
        formKind,
        entries: mappingRows,
        remarkFieldId,
      }),
    });
    onSuccess?.(
      res.blockingIssues.length > 0
        ? `已保存草稿，但存在 ${res.blockingIssues.length} 项阻断提醒：${res.blockingIssues[0]}`
        : '已保存字段映射与流程配置草稿'
    );
  });

  const handleRunLegacyMigration = () => runAction('mig', async () => {
    const res = await apiRequest<{ migration: E9LegacyMigrationRecord }>('/e9-workbench/legacy-migrations/run', { method: 'POST', body: JSON.stringify({}) });
    onSuccess?.(`旧版映射迁移完成（仅生成候选草稿）：迁移 ${res.migration.migratedItems.length} 条，幂等跳过 ${res.migration.skippedItems.length} 条`);
  });

  const handleRollbackMigration = (id: string) => runAction(`mig-rb-${id}`, async () => {
    await apiRequest(`/e9-workbench/legacy-migrations/${encodeURIComponent(id)}/rollback`, { method: 'POST', body: JSON.stringify({}) });
    onSuccess?.('已回滚候选草稿迁移，原旧版映射表保持完整未变');
  });

  const handleSaveRules = () => runAction('save-rules', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/rules`, {
      method: 'POST',
      body: JSON.stringify({ formKind, rules }),
    });
    onSuccess?.('已保存 3 层结构化业务规则包（硬性护栏不可关闭或降级）');
  });

  const handleDryRun = () => runAction('dry-run', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const res = await apiRequest<{ result: E9DryRunResult }>('/e9-workbench/dry-run', {
      method: 'POST',
      body: JSON.stringify({
        workflowId: selectedWfId,
        mode: dryMode,
        formKind,
        sampleLabel: `${dryMode} · 界面试跑`,
        rawFields: {
          amount: Number(dryAmount) || 0,
          currentPaymentYuan: Number(dryAmount) || 0,
          paymentType: dryPayType,
          hasContract: dryHasContract === 'yes',
          contractAmountYuan: dryHasContract === 'yes' ? Number(dryContractAmt) || 0 : undefined,
          historicalPaidYuan: dryHistPaid.trim() !== '' ? Number(dryHistPaid) : undefined,
        },
      }),
    });
    setDryResult(res.result);
    onSuccess?.('试跑完成：严格隔离运行，未写入正式预审台账或 ROI');
  });

  const handleFreezeBatch = () => runAction('freeze', async () => {
    const ids = selectedBatchWfIds.length > 0 ? selectedBatchWfIds : selectedWfId ? [selectedWfId] : [];
    if (ids.length === 0) throw new Error('请先勾选至少一条待发布流程');
    const grayUserIds = grayUserIdsText.split(/[,，;\s]+/).map((s) => s.trim()).filter(Boolean);
    const res = await apiRequest<{ batch: E9WorkflowBatch }>('/e9-workbench/batches/freeze', {
      method: 'POST',
      body: JSON.stringify({
        batchName,
        workflowIds: ids,
        grayScope: grayUserIds.length > 0 ? { userIds: grayUserIds } : {},
      }),
    });
    onSuccess?.(`已冻结批次 ${res.batch.id}（通过 ${res.batch.validationSummary.passed} / 阻断 ${res.batch.validationSummary.blocked}）`);
  });

  const handlePublishBatch = (batch: E9WorkflowBatch) => runAction(`pub-${batch.id}`, async () => {
    await apiRequest(`/e9-workbench/batches/${encodeURIComponent(batch.id)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedConcurrencyToken: batch.concurrencyToken }),
    });
    onSuccess?.(`批次 ${batch.batchName} 已整批原子发布并锁定生效`);
  });

  const handleRollbackBatch = (batchId: string) => runAction(`rb-${batchId}`, async () => {
    await apiRequest(`/e9-workbench/batches/${encodeURIComponent(batchId)}/rollback`, { method: 'POST', body: JSON.stringify({}) });
    onSuccess?.(`已回滚批次 ${batchId}（首次发布回滚至停用状态，不改动泛微业务数据）`);
  });

  const handleStopWorkflow = (wfId: string) => runAction(`stop-${wfId}`, async () => {
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/stop`, {
      method: 'POST',
      body: JSON.stringify({ reason: '顾问在实施工作台执行单流程定向停用' }),
    });
    onSuccess?.(`已定向停用流程 #${wfId}`);
  });

  const m = overview?.metrics;

  return (
    <div className="space-y-4">
      {/* Header & Control Plane */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-[15px] font-semibold text-[#0D306F]">泛微 E9 零代码实施工作台</h4>
              <span className="px-2 py-0.5 text-[11px] rounded border border-[#C6D8EE] bg-[#F4F7FB] text-[#21569E] font-medium">
                统一加载器 v{overview?.loaderVersion || '2.0.0'} · 协议 v{overview?.protocolVersion || '2.0'}
              </span>
              {overview?.control.killSwitchEnabled && (
                <span className="px-2 py-0.5 text-[11px] rounded border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] font-semibold">
                  全局紧急停用已开启
                </span>
              )}
            </div>
            <p className="text-xs text-[#465B78]">
              IT 一次性安装极简加载器后，顾问全程通过界面完成 300+ 条流程盘点、映射、规则、试跑与灰度发布；仅做只读核验与人工确认回填意见草稿，绝不调用审批/付款/提交接口。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <button type="button" onClick={() => void handleOpenLoaderGuide()} disabled={busy !== null} className={btnSecondary}>
                <ClipboardCopy className="w-3.5 h-3.5" />
                安装/停用指引
              </button>
            )}
            {onNavigateConfigAssets && (
              <button type="button" onClick={onNavigateConfigAssets} className={btnSecondary}>
                <Layers className="w-3.5 h-3.5" />
                配置资产与复用
              </button>
            )}
            {canManage && (
              <button
                type="button"
                onClick={() => void handleToggleKillSwitch()}
                disabled={busy !== null}
                className={overview?.control.killSwitchEnabled ? btnPrimary : btnDanger}
              >
                <Power className="w-3.5 h-3.5" />
                {overview?.control.killSwitchEnabled ? '解除全局停用' : '全局紧急停用'}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 pt-2 border-t border-[#E6EEF8] text-xs">
          <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2">
            <div className="text-[#64748B]">已盘点流程</div>
            <div className="text-base font-semibold text-[#0F2544] tabular-nums">
              {m?.totalInventory ?? 0}
              {!m?.hasAuthoritativeBaseline && (
                <span className="ml-1 text-[10px] font-normal text-[#9A3412]">基准未知</span>
              )}
            </div>
          </div>
          <div className="rounded-lg bg-[#ECFDF5] border border-[#A7F3D0] px-3 py-2">
            <div className="text-[#065F46]">已发布锁定</div>
            <div className="text-base font-semibold text-[#065F46] tabular-nums">{m?.activePublished ?? 0}</div>
          </div>
          <div className="rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] px-3 py-2">
            <div className="text-[#1D4ED8]">灰度验证中</div>
            <div className="text-base font-semibold text-[#1D4ED8] tabular-nums">{m?.grayCount ?? 0}</div>
          </div>
          <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2">
            <div className="text-[#475569]">候选草稿</div>
            <div className="text-base font-semibold text-[#334155] tabular-nums">{m?.draftCount ?? 0}</div>
          </div>
          <div className="rounded-lg bg-[#FEF2F2] border border-[#FECACA] px-3 py-2">
            <div className="text-[#991B1B]">漂移阻断</div>
            <div className="text-base font-semibold text-[#991B1B] tabular-nums">{m?.driftBlockedCount ?? 0}</div>
          </div>
          <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2">
            <div className="text-[#475569]">已停用/回滚</div>
            <div className="text-base font-semibold text-[#334155] tabular-nums">{m?.stoppedCount ?? 0}</div>
          </div>
        </div>

        {showLoaderGuide && loaderData && (
          <div className="rounded-lg border border-[#C6D8EE] bg-[#F4F7FB] p-3 space-y-2 text-xs text-[#1E3A5F]">
            <div className="font-semibold">统一单版本极简加载器安装与停用指引（零业务规则 / 零字段映射 / 零密钥）</div>
            <ol className="list-decimal list-inside space-y-1">
              {loaderData.guide.installSteps.map((s, idx) => <li key={idx}>{s}</li>)}
            </ol>
            <div className="font-semibold pt-1">紧急停用与物理卸载</div>
            <ul className="list-disc list-inside space-y-1">
              {loaderData.guide.disableSteps.map((s, idx) => <li key={idx}>{s}</li>)}
            </ul>
            <p className="text-[#9A3412] bg-[#FFF7ED] border border-[#FDBA74] rounded px-2.5 py-1.5">{loaderData.guide.patchHonestyNote}</p>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(loaderData.script);
                onSuccess?.('已复制统一极简加载器脚本 v2.0.0');
              }}
              className={btnPrimary}
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              复制加载器脚本 v2.0.0
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {([
            { id: 'inventory', label: '体检与盘点' },
            { id: 'mapping', label: '分组与字段映射' },
            { id: 'rules', label: '规则与试跑' },
            { id: 'batches', label: '批次与灰度发布' },
          ] as const).map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => setTab(it.id)}
              className={`px-3 py-1.5 rounded-md text-[13px] cursor-pointer ${
                tab === it.id
                  ? 'bg-[#0D306F] text-white font-semibold'
                  : 'bg-[#F4F7FB] text-[#465B78] hover:text-[#0D306F]'
              }`}
            >
              {it.label}
            </button>
          ))}
        </div>
      </Card>

      {/* Tab 1: Diagnostics & Inventory */}
      {tab === 'inventory' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[#0D306F]">分项能力体检（连通性就绪 ≠ 业务能力已验证）</div>
              {canManage && (
                <button type="button" onClick={() => void handleRunDiagnostics()} disabled={busy !== null} className={btnSecondary}>
                  <RefreshCw className="w-3.5 h-3.5" />
                  重新执行体检
                </button>
              )}
            </div>
            {!overview?.latestDiagnostic ? (
              <EmptyBox title="尚未执行能力体检" desc="点击右上角「重新执行体检」，查看加载器覆盖、SSO 来源、身份映射、节点可见性与附件解析准备度。" />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {overview.latestDiagnostic.checks.map((ck) => (
                  <div key={ck.id} className="rounded-lg border border-[#E2E8F0] p-2.5 flex items-start justify-between gap-2 bg-white">
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-xs font-semibold text-[#0F2544]">{ck.label}</div>
                      <div className="text-[11px] text-[#465B78]">{ck.detail}</div>
                    </div>
                    <span className={`shrink-0 px-2 py-0.5 text-[10px] rounded border font-medium ${STATUS_BADGE[ck.status] || STATUS_BADGE.unverified}`}>
                      {STATUS_LABEL[ck.status] || ck.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[#0D306F]">流程清单导入与台账（支持 300+ 条稳定 ID 对账）</div>
              <div className="flex items-center gap-2">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="按流程名/编号检索..."
                  className={`${inputCls} w-48`}
                />
                <label className="text-xs text-[#465B78] flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={driftOnly} onChange={(e) => setDriftOnly(e.target.checked)} />
                  仅看漂移
                </label>
              </div>
            </div>

            {canManage && (
              <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-3 space-y-2">
                <div className="text-xs font-medium text-[#334155]">快速导入标准流程清单（每行：流程ID,流程名称,分类,formId,isBill,状态）</div>
                <textarea
                  rows={3}
                  value={manifestText}
                  onChange={(e) => setManifestText(e.target.value)}
                  className={`${inputCls} w-full font-mono text-xs`}
                />
                <button type="button" onClick={() => void handleImportManifest()} disabled={busy !== null} className={btnPrimary}>
                  <Upload className="w-3.5 h-3.5" />
                  校验去重并导入清单
                </button>
              </div>
            )}

            {inventory.length === 0 ? (
              <EmptyBox title="暂无流程清单" desc="请通过标准流程清单导入（严禁按实例列表推测总流程数）。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                      <th className="p-2">流程 ID</th>
                      <th className="p-2">流程名称</th>
                      <th className="p-2">分类/分组</th>
                      <th className="p-2">状态</th>
                      <th className="p-2">漂移</th>
                      <th className="p-2">线上版本</th>
                      <th className="p-2">下一步建议</th>
                      <th className="p-2">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.map((wf) => (
                      <tr key={wf.workflowId} className="border-b border-[#EEF2F6] hover:bg-[#F8FAFC]">
                        <td className="p-2 font-mono">{wf.workflowId}</td>
                        <td className="p-2 font-medium text-[#0F2544]">{wf.workflowName}</td>
                        <td className="p-2 text-[#465B78]">{wf.categoryName || wf.groupId || '未分组'}</td>
                        <td className="p-2">
                          <span className={`px-2 py-0.5 text-[10px] rounded border ${STATUS_BADGE[wf.publishStatus] || STATUS_BADGE.unconfigured}`}>
                            {STATUS_LABEL[wf.publishStatus] || wf.publishStatus}
                          </span>
                        </td>
                        <td className="p-2">
                          {wf.driftStatus === 'none' ? (
                            <span className="text-[#065F46]">正常</span>
                          ) : (
                            <span className="text-[#991B1B] inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" />
                              {wf.driftStatus === 'blocking' ? '阻断漂移' : '提醒'}
                            </span>
                          )}
                        </td>
                        <td className="p-2 font-mono">{wf.activeVersion || '-'}</td>
                        <td className="p-2 text-[#465B78]">{wf.exceptionReason || wf.nextStepHint}</td>
                        <td className="p-2 whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => { setSelectedWfId(wf.workflowId); setTab('mapping'); }}
                            className="text-[#21569E] hover:underline"
                          >
                            配置
                          </button>
                          {canManage && wf.activeBindingStatus === 'active' && (
                            <button
                              type="button"
                              onClick={() => void handleStopWorkflow(wf.workflowId)}
                              className="text-[#991B1B] hover:underline"
                            >
                              停用
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Tab 2: Grouping & Field Mapping */}
      {tab === 'mapping' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[#0D306F]">模板优先聚类建议（仅推荐模板，绝不跨流程盲目复制字段 ID）</div>
              {canManage && (
                <button type="button" onClick={() => void handleRunLegacyMigration()} disabled={busy !== null} className={btnSecondary}>
                  迁移旧版字段映射为候选草稿
                </button>
              )}
            </div>
            {groups.length === 0 ? (
              <EmptyBox title="暂无分组建议" desc="请先在「体检与盘点」导入流程清单。" />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {groups.map((g) => (
                  <div key={g.groupId} className="rounded-lg border border-[#DCE5F2] p-3 bg-[#F8FAFC] space-y-1 text-xs">
                    <div className="font-semibold text-[#0D306F]">{g.groupName}（{g.workflowIds.length} 条）</div>
                    <div className="text-[#465B78]">{g.similarityReason}</div>
                  </div>
                ))}
              </div>
            )}
            {migrations.length > 0 && (
              <div className="pt-2 border-t border-[#E2E8F0] space-y-1.5 text-xs">
                <div className="font-semibold text-[#334155]">历史旧版映射迁移记录</div>
                {migrations.slice(0, 3).map((mig) => (
                  <div key={mig.id} className="flex items-center justify-between rounded border border-[#E2E8F0] px-2.5 py-1.5">
                    <span>{mig.id} · 迁移 {mig.migratedItems.length} 条 · 状态：{mig.status === 'applied' ? '已生成草稿' : '已回滚'}</span>
                    {canManage && mig.status === 'applied' && (
                      <button type="button" onClick={() => void handleRollbackMigration(mig.id)} className="text-[#991B1B] hover:underline inline-flex items-center gap-1">
                        <RotateCcw className="w-3 h-3" />
                        回滚草稿
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <Field label="选择目标流程">
                <select value={selectedWfId} onChange={(e) => setSelectedWfId(e.target.value)} className={`${selectCls} w-full`}>
                  <option value="">请选择流程</option>
                  {inventory.map((it) => (
                    <option key={it.workflowId} value={it.workflowId}>{it.workflowId} · {it.workflowName}</option>
                  ))}
                </select>
              </Field>
              <Field label="业务单据模板">
                <select value={formKind} onChange={(e) => setFormKind(e.target.value as 'expense_payment' | 'employee_expense')} className={`${selectCls} w-full`}>
                  <option value="expense_payment">费用款项支付</option>
                  <option value="employee_expense">员工通用费用报销</option>
                </select>
              </Field>
              <Field label="签批意见栏字段编号">
                <input value={remarkFieldId} onChange={(e) => setRemarkFieldId(e.target.value)} className={`${inputCls} w-full`} />
              </Field>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                    <th className="p-2">业务语义</th>
                    <th className="p-2">泛微字段编号</th>
                    <th className="p-2">来源</th>
                    <th className="p-2">金额单位</th>
                    <th className="p-2">可见性</th>
                    <th className="p-2">必填</th>
                  </tr>
                </thead>
                <tbody>
                  {mappingRows.map((row, idx) => (
                    <tr key={row.semanticKey} className="border-b border-[#EEF2F6]">
                      <td className="p-2 font-medium text-[#0F2544]">{row.semanticLabel}</td>
                      <td className="p-2">
                        <input
                          value={row.physicalFieldId}
                          onChange={(e) => {
                            const next = [...mappingRows];
                            next[idx] = { ...row, physicalFieldId: e.target.value };
                            setMappingRows(next);
                          }}
                          placeholder="如 field10004"
                          className={`${inputCls} w-36 font-mono text-xs`}
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={row.source}
                          onChange={(e) => {
                            const next = [...mappingRows];
                            next[idx] = { ...row, source: e.target.value as E9FieldMappingEntry['source'] };
                            setMappingRows(next);
                          }}
                          className={selectCls}
                        >
                          <option value="wfform_main">主表</option>
                          <option value="wfform_detail">明细表</option>
                          <option value="attachment_field">附件字段</option>
                        </select>
                      </td>
                      <td className="p-2">
                        {row.fieldType === 'currency' ? (
                          <select
                            value={row.unit || 'unknown'}
                            onChange={(e) => {
                              const next = [...mappingRows];
                              next[idx] = { ...row, unit: e.target.value as E9AmountUnit | 'unknown' };
                              setMappingRows(next);
                            }}
                            className={selectCls}
                          >
                            <option value="yuan">元</option>
                            <option value="wan">万元</option>
                            <option value="unknown">未明确（阻断）</option>
                          </select>
                        ) : <span className="text-[#94A3B8]">-</span>}
                      </td>
                      <td className="p-2">
                        <select
                          value={row.visibility}
                          onChange={(e) => {
                            const next = [...mappingRows];
                            next[idx] = { ...row, visibility: e.target.value as E9FieldMappingEntry['visibility'] };
                            setMappingRows(next);
                          }}
                          className={selectCls}
                        >
                          <option value="visible">可见</option>
                          <option value="readonly">只读</option>
                          <option value="hidden">隐藏</option>
                        </select>
                      </td>
                      <td className="p-2">{row.required ? '是' : '否'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {canManage && (
              <div className="flex justify-end">
                <button type="button" onClick={() => void handleSaveMapping()} disabled={busy !== null} className={btnPrimary}>
                  保存字段映射草稿
                </button>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Tab 3: Rules & Dry Run */}
      {tab === 'rules' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-[#0D306F]">3 层结构化业务规则（硬性护栏 &gt; 流程节点规则 &gt; 全局默认）</div>
                <p className="text-xs text-[#465B78]">红线护栏不可关闭或降级；未知规则编码按 Fail-Closed 标为「未核验」，禁用脚本表达式。</p>
              </div>
              {canManage && (
                <button type="button" onClick={() => void handleSaveRules()} disabled={busy !== null} className={btnPrimary}>
                  保存规则包草稿
                </button>
              )}
            </div>
            <div className="space-y-2">
              {rules.map((r, idx) => (
                <div key={r.ruleCode} className="rounded-lg border border-[#DCE5F2] p-3 flex flex-wrap items-center justify-between gap-2 bg-white text-xs">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-semibold text-[#0F2544]">
                      {r.immutable ? <ShieldAlert className="w-3.5 h-3.5 text-[#991B1B]" /> : <ShieldCheck className="w-3.5 h-3.5 text-[#21569E]" />}
                      <span>{r.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[10px]">
                        {r.layer === 'hard_guardrail' ? '硬性护栏（不可改）' : r.layer === 'workflow_node' ? '流程节点规则' : '全局兜底'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B] font-mono">{r.ruleCode}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' && (
                      <label className="inline-flex items-center gap-1">
                        阈值(元)：
                        <input
                          type="number"
                          value={Number(r.params?.threshold ?? 50000)}
                          onChange={(e) => {
                            const next = [...rules];
                            next[idx] = { ...r, params: { ...(r.params || {}), threshold: Number(e.target.value) || 0 } };
                            setRules(next);
                          }}
                          className={`${inputCls} w-28`}
                        />
                      </label>
                    )}
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={r.immutable ? true : r.enabled}
                        disabled={r.immutable}
                        onChange={(e) => {
                          const next = [...rules];
                          next[idx] = { ...r, enabled: e.target.checked };
                          setRules(next);
                        }}
                      />
                      启用
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="text-sm font-semibold text-[#0D306F]">无副作用模拟试跑（绝不写入正式台账 / ROI / 通知 / OA）</div>
            <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
              <Field label="试跑模式">
                <select value={dryMode} onChange={(e) => setDryMode(e.target.value as 'synthetic' | 'masked_replay' | 'live_e9_readonly')} className={`${selectCls} w-full`}>
                  <option value="synthetic">合成样本</option>
                  <option value="masked_replay">脱敏回放</option>
                  <option value="live_e9_readonly">实机只读抽样</option>
                </select>
              </Field>
              <Field label="本次金额(元)">
                <input value={dryAmount} onChange={(e) => setDryAmount(e.target.value)} className={`${inputCls} w-full`} />
              </Field>
              <Field label="付款类型">
                <select value={dryPayType} onChange={(e) => setDryPayType(e.target.value)} className={`${selectCls} w-full`}>
                  <option value="含票付款">含票付款</option>
                  <option value="预付款">预付款</option>
                  <option value="支付保证金/押金">支付保证金/押金</option>
                </select>
              </Field>
              <Field label="是否有合同">
                <select value={dryHasContract} onChange={(e) => setDryHasContract(e.target.value as 'yes' | 'no')} className={`${selectCls} w-full`}>
                  <option value="yes">有合同</option>
                  <option value="no">无合同</option>
                </select>
              </Field>
              <Field label="合同总额(元)">
                <input value={dryContractAmt} onChange={(e) => setDryContractAmt(e.target.value)} className={`${inputCls} w-full`} />
              </Field>
              <Field label="历史已付(元，留空=缺失)">
                <input value={dryHistPaid} onChange={(e) => setDryHistPaid(e.target.value)} placeholder="留空触发未核验" className={`${inputCls} w-full`} />
              </Field>
            </div>
            <button type="button" onClick={() => void handleDryRun()} disabled={busy !== null} className={btnPrimary}>
              <Play className="w-3.5 h-3.5" />
              运行只读试跑
            </button>

            {dryResult && (
              <div className="rounded-lg border border-[#C6D8EE] bg-[#F8FAFC] p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#0D306F]">
                    试跑结论：{dryResult.overallStatus === 'pass' ? '通过' : dryResult.overallStatus === 'unverified' ? '未核验' : '需人工复核'}
                    （LLM 状态：{dryResult.llmStatus === 'unverified_not_configured' ? '未配置大模型（确定性规则正常运行）' : dryResult.llmStatus}）
                  </div>
                  <span className="text-[#065F46] font-medium">台账隔离：未写入正式台账</span>
                </div>
                <div className="space-y-1">
                  {dryResult.findings.map((f) => (
                    <div key={f.code} className="flex items-start justify-between gap-2 rounded bg-white border border-[#E2E8F0] px-2.5 py-1.5">
                      <div>
                        <span className="font-medium text-[#0F2544]">{f.label}</span>
                        <span className="ml-2 text-[#465B78]">{f.detail}</span>
                      </div>
                      <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] ${STATUS_BADGE[f.status] || STATUS_BADGE.unverified}`}>
                        {STATUS_LABEL[f.status] || f.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {dryRuns.length > 0 && (
              <div className="text-[11px] text-[#64748B]">历史试跑记录共 {dryRuns.length} 条（均与正式台账隔离存储）。</div>
            )}
          </Card>
        </div>
      )}

      {/* Tab 4: Batches & Gray Release */}
      {tab === 'batches' && (
        <div className="space-y-4">
          {canManage && (
            <Card className="p-4 space-y-3">
              <div className="text-sm font-semibold text-[#0D306F]">新建并冻结发布批次（原子事务 · 幂等重试 · 并发防覆盖）</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <Field label="批次名称">
                  <input value={batchName} onChange={(e) => setBatchName(e.target.value)} className={`${inputCls} w-full`} />
                </Field>
                <Field label="灰度用户 ID（留空=全量）">
                  <input value={grayUserIdsText} onChange={(e) => setGrayUserIdsText(e.target.value)} placeholder="如 u-exec,u-fin（逗号分隔）" className={`${inputCls} w-full`} />
                </Field>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                {inventory.map((wf) => {
                  const checked = selectedBatchWfIds.includes(wf.workflowId);
                  return (
                    <label key={wf.workflowId} className={`px-2.5 py-1 rounded border cursor-pointer ${checked ? 'border-[#0D306F] bg-[#EFF6FF] text-[#0D306F]' : 'border-[#CBD5E1] bg-white'}`}>
                      <input
                        type="checkbox"
                        className="mr-1.5"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedBatchWfIds(e.target.checked
                            ? [...selectedBatchWfIds, wf.workflowId]
                            : selectedBatchWfIds.filter((x) => x !== wf.workflowId));
                        }}
                      />
                      {wf.workflowId} · {wf.workflowName}
                    </label>
                  );
                })}
              </div>
              <button type="button" onClick={() => void handleFreezeBatch()} disabled={busy !== null} className={btnPrimary}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                校验并冻结批次
              </button>
            </Card>
          )}

          <Card className="p-4 space-y-3">
            <div className="text-sm font-semibold text-[#0D306F]">发布批次台账</div>
            {batches.length === 0 ? (
              <EmptyBox title="暂无发布批次" desc="在上方勾选已验证通过的流程，冻结后可一键原子发布与整批回滚。" />
            ) : (
              <div className="space-y-2">
                {batches.map((bt) => (
                  <div key={bt.id} className="rounded-lg border border-[#DCE5F2] p-3 flex flex-wrap items-center justify-between gap-2 bg-white text-xs">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#0F2544]">{bt.batchName}（{bt.id}）</div>
                      <div className="text-[#465B78]">
                        状态：{bt.status} · 流程数：{bt.targetWorkflowIds.length} · 通过：{bt.validationSummary.passed} · 阻断：{bt.validationSummary.blocked}
                      </div>
                      {bt.failureReason && <div className="text-[#991B1B]">{bt.failureReason}</div>}
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2">
                        {bt.status === 'frozen' && bt.validationSummary.blocked === 0 && (
                          <button type="button" onClick={() => void handlePublishBatch(bt)} disabled={busy !== null} className={btnPrimary}>
                            发布并锁定
                          </button>
                        )}
                        {bt.status === 'published' && (
                          <button type="button" onClick={() => void handleRollbackBatch(bt.id)} disabled={busy !== null} className={btnDanger}>
                            <RotateCcw className="w-3.5 h-3.5" />
                            整批回滚
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
