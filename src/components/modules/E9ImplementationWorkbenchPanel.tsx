import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Layers,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiRequestError, apiRequest } from '../../services/apiClient';
import {
  allConflictsResolved,
  applyMappingMergePlan,
  applyRulesMergePlan,
  computeMappingMergePlan,
  computeRulesMergePlan,
  type ConflictChoice,
  type MappingMergePlan,
  type MappingSnapshot,
  type RulesMergePlan,
  type RulesSnapshot,
} from '../../utils/e9ConflictMerge';
import { registerUnsavedGuard } from '../../utils/unsavedGuard';
import type {
  E9AcceptanceCase,
  E9AmountUnit,
  E9CapabilityDiagnosticReport,
  E9DryRunResult,
  E9FieldMappingEntry,
  E9GlobalControlState,
  E9LegacyMigrationRecord,
  E9ProductionDataReadiness,
  E9RuleCoverageSummary,
  E9StructuredRuleItem,
  E9WorkflowBatch,
  E9WorkflowGroupSuggestion,
  E9WorkflowInventoryItem,
  E9WorkflowValidationRun,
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
type FormKind = 'expense_payment' | 'employee_expense' | 'generic';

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

interface TemplateLibraryItem {
  id: string;
  name: string;
  category: string;
  formKind: FormKind;
  description: string;
}

interface OrgDirectoryPayload {
  users: Array<{ id: string; name: string; email: string; title: string; departmentId: string; active: boolean }>;
  departments: Array<{ id: string; name: string; code: string; parentDepartmentId?: string | null }>;
}

interface WorkflowDetailPayload {
  inventory: E9WorkflowInventoryItem | null;
  formKind: FormKind;
  remarkFieldId: string;
  mappingEntries: E9FieldMappingEntry[];
  rules: E9StructuredRuleItem[];
  mappingAssetVersion: string | null;
  mappingContentHash: string | null;
  mappingPublishedVersion: string | null;
  ruleAssetVersion: string | null;
  ruleContentHash: string | null;
  rulePublishedVersion: string | null;
  processAssetVersion: string | null;
  processContentHash: string | null;
  processPublishedVersion: string | null;
  activeBinding: {
    processVersion: string;
    ruleVersion: string | null;
    mappingVersion: string;
    status: string;
  } | null;
  versionHistory: Array<{
    version: string;
    status: string;
    changeReason: string;
    createdAt: string;
    createdBy: string;
  }>;
  fieldCandidates: {
    workflowId: string;
    candidates: E9FieldMappingEntry[];
  };
}

interface DiscoverResponse {
  discovered: boolean;
  mode: 'authorized_api' | 'external_env_required';
  message: string;
  importedCount: number;
  updatedCount: number;
  totalDiscovered?: number;
  enrichedCount?: number;
  newlyEnrichedCount?: number;
  missingSchemaCount?: number;
  scannedPages?: number;
  scannedRequests?: number;
}

const STATUS_BADGE: Record<string, string> = {
  pass: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  published: 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]',
  gray: 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]',
  draft: 'bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]',
  warning: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
  missing: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]',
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
  missing: '待补项',
  fail: '阻断',
  unverified: '未核验',
  external_env_required: '外部环境待验证',
  published: '已发布锁定',
  gray: '灰度中',
  draft: '草稿',
  validated: '已验证',
  frozen: '已冻结',
  rolled_back: '已回滚',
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
    policyRef: '财务内控红线',
    description: '可读合同附件、文件名或大模型猜测均不得放行发票核验。',
    sourceOrigin: 'builtin',
  },
  {
    ruleCode: 'PAY_CONTRACT_CAP',
    name: '合同累计付款上限校验（缺失历史已付标未核验）',
    layer: 'workflow_node',
    enabled: true,
    action: 'must_review',
    policyRef: '合同付款管理规定',
    sourceOrigin: 'builtin',
  },
  {
    ruleCode: 'PARAM_APPROVAL_THRESHOLD',
    name: '大额付款升级复核阈值（元）',
    layer: 'global_fallback',
    enabled: true,
    action: 'warn',
    policyRef: '分级授权审批表',
    params: { threshold: 50000 },
    sourceOrigin: 'consultant',
  },
];

const RULE_OPERATORS: Array<{ value: NonNullable<E9StructuredRuleItem['operator']>; label: string; needsValue: boolean }> = [
  { value: 'gt', label: '大于', needsValue: true },
  { value: 'gte', label: '大于等于', needsValue: true },
  { value: 'lt', label: '小于', needsValue: true },
  { value: 'lte', label: '小于等于', needsValue: true },
  { value: 'eq', label: '等于', needsValue: true },
  { value: 'neq', label: '不等于', needsValue: true },
  { value: 'contains', label: '包含', needsValue: true },
  { value: 'is_empty', label: '为空', needsValue: false },
  { value: 'not_empty', label: '非空', needsValue: false },
  { value: 'is_true', label: '为真 / 是', needsValue: false },
  { value: 'is_false', label: '为假 / 否', needsValue: false },
];

const BUSINESS_FIELDS: Array<{ value: string; label: string }> = [
  { value: 'amount', label: '本次付款/报销金额' },
  { value: 'paymentType', label: '付款类型' },
  { value: 'hasContract', label: '是否有合同' },
  { value: 'contractAmountYuan', label: '合同总金额' },
  { value: 'historicalPaidYuan', label: '历史已付金额' },
  { value: 'bankAccount', label: '收款银行账号' },
  { value: 'paymentRemark', label: '付款备注' },
  { value: 'vendorName', label: '供应商/收款方' },
  { value: 'department', label: '申请部门' },
  { value: 'crmCode', label: 'CRM编号' },
];

export interface E9ImplementationWorkbenchPanelProps {
  canManage: boolean;
  onSuccess?: (msg: string) => void;
  onError?: (err: unknown) => void;
  onNavigateConfigAssets?: () => void;
  onLeaveGuardReady?: (guard: ((proceed: () => void, label?: string) => void) | null) => void;
}

export function E9ImplementationWorkbenchPanel({
  canManage,
  onSuccess,
  onError,
  onNavigateConfigAssets,
  onLeaveGuardReady,
}: E9ImplementationWorkbenchPanelProps) {
  const [tab, setTab] = useState<WorkbenchTab>('inventory');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [inventory, setInventory] = useState<E9WorkflowInventoryItem[]>([]);
  const [groups, setGroups] = useState<E9WorkflowGroupSuggestion[]>([]);
  const [templates, setTemplates] = useState<TemplateLibraryItem[]>([]);
  const [orgDir, setOrgDir] = useState<OrgDirectoryPayload>({ users: [], departments: [] });
  const [batches, setBatches] = useState<E9WorkflowBatch[]>([]);
  const [migrations, setMigrations] = useState<E9LegacyMigrationRecord[]>([]);
  const [dryRuns, setDryRuns] = useState<E9DryRunResult[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);

  // Inventory filters, discover & offline import
  const [search, setSearch] = useState('');
  const [driftOnly, setDriftOnly] = useState(false);
  const [discoverResult, setDiscoverResult] = useState<DiscoverResponse | null>(null);
  const [showOfflineImport, setShowOfflineImport] = useState(false);
  const [quickWfName, setQuickWfName] = useState('');
  const [quickWfCategory, setQuickWfCategory] = useState('财务资金');
  const [quickWfId, setQuickWfId] = useState('');
  const [quickWfStatus, setQuickWfStatus] = useState<'active' | 'disabled'>('active');
  const [manifestText, setManifestText] = useState(
    '301,差旅费对公支付申请,财务资金,-42,1,active\n302,采购预付款流程,采购管理,-43,1,active'
  );

  // Loader guide
  const [showLoaderGuide, setShowLoaderGuide] = useState(false);
  const [loaderData, setLoaderData] = useState<{
    script: string;
    guide: { installSteps: string[]; disableSteps: string[]; patchHonestyNote: string };
  } | null>(null);

  // Selected workflow detail & mapping editor
  const [selectedWfId, setSelectedWfId] = useState('');
  const [wfSearch, setWfSearch] = useState('');
  const [wfDetail, setWfDetail] = useState<WorkflowDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mappingDirty, setMappingDirty] = useState(false);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [pendingSwitchAction, setPendingSwitchAction] = useState<{
    targetWfId?: string;
    targetTab?: WorkbenchTab;
    onConfirm?: () => void;
    label: string;
  } | null>(null);
  const [switchModalSaving, setSwitchModalSaving] = useState(false);
  const [switchModalError, setSwitchModalError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<
    | { scope: 'field_mapping'; plan: MappingMergePlan; latest: MappingSnapshot; mine: MappingSnapshot }
    | { scope: 'rules'; plan: RulesMergePlan; latest: RulesSnapshot; mine: RulesSnapshot }
    | null
  >(null);
  const [conflictSaving, setConflictSaving] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [staleBatchErrors, setStaleBatchErrors] = useState<Record<string, string>>({});
  const [selectedTemplateId, setSelectedTemplateId] = useState('expense_payment');
  const [selectedTemplateWfIds, setSelectedTemplateWfIds] = useState<string[]>([]);
  const [formKind, setFormKind] = useState<FormKind>('expense_payment');
  const [mappingRows, setMappingRows] = useState<E9FieldMappingEntry[]>(DEFAULT_MAPPING_ROWS);
  const [remarkFieldId, setRemarkFieldId] = useState('remark');
  const [showAdvancedFieldInput, setShowAdvancedFieldInput] = useState(false);

  // Rules & custom rule builder
  const [rules, setRules] = useState<E9StructuredRuleItem[]>(DEFAULT_RULES);
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleField, setNewRuleField] = useState('amount');
  const [newRuleOp, setNewRuleOp] = useState<NonNullable<E9StructuredRuleItem['operator']>>('gt');
  const [newRuleVal, setNewRuleVal] = useState('50000');
  const [newRuleAction, setNewRuleAction] = useState<NonNullable<E9StructuredRuleItem['action']>>('warn');
  const [newRuleLayer, setNewRuleLayer] = useState<NonNullable<E9StructuredRuleItem['layer']>>('workflow_node');
  const [newRulePolicyRef, setNewRulePolicyRef] = useState('');
  const [newRuleNodeId, setNewRuleNodeId] = useState('');

  // Dry run
  const [dryMode, setDryMode] = useState<'synthetic' | 'masked_replay' | 'live_e9_readonly'>('synthetic');
  const [dryTargetMode, setDryTargetMode] = useState<'candidate' | 'active'>('candidate');
  const [dryRequestId, setDryRequestId] = useState('');
  const [dryAmount, setDryAmount] = useState('60000');
  const [dryPayType, setDryPayType] = useState('含票付款');
  const [dryHasContract, setDryHasContract] = useState<'yes' | 'no' | 'unknown'>('yes');
  const [dryContractAmt, setDryContractAmt] = useState('100000');
  const [dryHistPaid, setDryHistPaid] = useState('');
  const [dryResult, setDryResult] = useState<E9DryRunResult | null>(null);

  // Acceptance cases & release quality gate
  const [acceptanceCases, setAcceptanceCases] = useState<E9AcceptanceCase[]>([]);
  const [latestValidation, setLatestValidation] = useState<E9WorkflowValidationRun | null>(null);
  const [validationStale, setValidationStale] = useState(true);
  const [prodReadiness, setProdReadiness] = useState<E9ProductionDataReadiness | null>(null);
  const [ruleCoverage, setRuleCoverage] = useState<E9RuleCoverageSummary | null>(null);
  const [caseName, setCaseName] = useState('');
  const [caseExpectedAmt, setCaseExpectedAmt] = useState('');
  const [caseExpectedStatus, setCaseExpectedStatus] = useState<'' | 'pass' | 'needs_action' | 'unverified'>('');
  const [caseExpectedContractStatus, setCaseExpectedContractStatus] = useState<'' | 'pass' | 'warning' | 'unverified'>('');
  const [caseExpectedExceeded, setCaseExpectedExceeded] = useState('');
  const [caseExpectedHitRule, setCaseExpectedHitRule] = useState('');
  const [editingCaseId, setEditingCaseId] = useState<string | null>(null);
  const [editCaseExpectedAmt, setEditCaseExpectedAmt] = useState('');
  const [editCaseExpectedStatus, setEditCaseExpectedStatus] = useState<'' | 'pass' | 'needs_action' | 'unverified'>('');
  const [editCaseExpectedContractStatus, setEditCaseExpectedContractStatus] = useState<'' | 'pass' | 'warning' | 'unverified'>('');
  const [editCaseExpectedExceeded, setEditCaseExpectedExceeded] = useState('');

  // Batch freeze & real org directory picker
  const [batchName, setBatchName] = useState('第一批：对公付款试点流程');
  const [selectedBatchWfIds, setSelectedBatchWfIds] = useState<string[]>([]);
  const [selectedGrayUserIds, setSelectedGrayUserIds] = useState<string[]>([]);
  const [selectedGrayDeptIds, setSelectedGrayDeptIds] = useState<string[]>([]);

  // Keep parent callbacks and active workflow/dirty flags in refs so background refreshes
  // or parent re-renders NEVER trigger redundant /detail fetches or overwrite unsaved edits.
  const onErrorRef = useRef(onError);
  const onSuccessRef = useRef(onSuccess);
  const selectedWfIdRef = useRef(selectedWfId);
  const prevWfIdRef = useRef('');
  const detailRequestSeqRef = useRef(0);
  const mappingDirtyRef = useRef(false);
  const rulesDirtyRef = useRef(false);
  const mappingEditRevRef = useRef(0);
  const rulesEditRevRef = useRef(0);
  // Strictly isolated optimistic-concurrency baselines: saving mapping MUST NEVER update rulesBaseRef, and vice versa.
  const mappingBaseRef = useRef<MappingSnapshot | null>(null);
  const rulesBaseRef = useRef<RulesSnapshot | null>(null);

  useEffect(() => { onErrorRef.current = onError; }, [onError]);
  useEffect(() => { onSuccessRef.current = onSuccess; }, [onSuccess]);
  useEffect(() => { selectedWfIdRef.current = selectedWfId; }, [selectedWfId]);

  const markMappingDirty = useCallback(() => {
    mappingEditRevRef.current += 1;
    mappingDirtyRef.current = true;
    setMappingDirty(true);
  }, []);
  const clearMappingDirty = useCallback(() => {
    mappingEditRevRef.current += 1;
    mappingDirtyRef.current = false;
    setMappingDirty(false);
  }, []);
  const clearMappingDirtyIfUnchanged = useCallback((wfId: string, capturedRev: number): boolean => {
    if (selectedWfIdRef.current === wfId && mappingEditRevRef.current === capturedRev) {
      mappingDirtyRef.current = false;
      setMappingDirty(false);
      return true;
    }
    return false;
  }, []);
  const markRulesDirty = useCallback(() => {
    rulesEditRevRef.current += 1;
    rulesDirtyRef.current = true;
    setRulesDirty(true);
  }, []);
  const clearRulesDirty = useCallback(() => {
    rulesEditRevRef.current += 1;
    rulesDirtyRef.current = false;
    setRulesDirty(false);
  }, []);
  const clearRulesDirtyIfUnchanged = useCallback((wfId: string, capturedRev: number): boolean => {
    if (selectedWfIdRef.current === wfId && rulesEditRevRef.current === capturedRev) {
      rulesDirtyRef.current = false;
      setRulesDirty(false);
      return true;
    }
    return false;
  }, []);

  const executePendingSwitch = useCallback((action: {
    targetWfId?: string;
    targetTab?: WorkbenchTab;
    onConfirm?: () => void;
  }) => {
    if (action.targetWfId && action.targetWfId !== selectedWfIdRef.current) {
      clearMappingDirty();
      clearRulesDirty();
      setSelectedWfId(action.targetWfId);
    } else if (action.onConfirm) {
      clearMappingDirty();
      clearRulesDirty();
    }
    if (action.targetTab) {
      setTab(action.targetTab);
    }
    if (action.onConfirm) {
      action.onConfirm();
    }
  }, [clearMappingDirty, clearRulesDirty]);

  const requestSwitch = useCallback((action: {
    targetWfId?: string;
    targetTab?: WorkbenchTab;
    onConfirm?: () => void;
    label: string;
  }) => {
    const isWfChange = Boolean(action.targetWfId && action.targetWfId !== selectedWfIdRef.current);
    const isLeave = Boolean(action.onConfirm);
    if (!isWfChange && !isLeave) {
      if (action.targetTab) setTab(action.targetTab);
      return;
    }
    if (mappingDirtyRef.current || rulesDirtyRef.current) {
      setSwitchModalError(null);
      setPendingSwitchAction(action);
      return;
    }
    executePendingSwitch(action);
  }, [executePendingSwitch]);

  useEffect(() => {
    const guard = (proceed: () => void, label?: string) => {
      requestSwitch({ onConfirm: proceed, label: label || '离开当前实施工作台' });
    };
    const isDirty = () => Boolean(mappingDirtyRef.current || rulesDirtyRef.current);
    registerUnsavedGuard(guard, isDirty);
    onLeaveGuardReady?.(guard);
    return () => {
      registerUnsavedGuard(null);
      onLeaveGuardReady?.(null);
    };
  }, [onLeaveGuardReady, requestSwitch]);

  useEffect(() => {
    if (!mappingDirty && !rulesDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [mappingDirty, rulesDirty]);

  const showNotice = useCallback((tone: 'success' | 'warning' | 'error', text: string) => {
    setNotice({ tone, text });
    if (tone === 'success') onSuccessRef.current?.(text);
    if (tone === 'error') onErrorRef.current?.(new Error(text));
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [ov, inv, gr, tpl, bt, dr] = await Promise.all([
        apiRequest<OverviewPayload>('/e9-workbench/overview'),
        apiRequest<{ items: E9WorkflowInventoryItem[] }>(
          `/e9-workbench/inventory?driftOnly=${driftOnly ? 'true' : 'false'}${search ? `&search=${encodeURIComponent(search)}` : ''}`
        ),
        apiRequest<{ groups: E9WorkflowGroupSuggestion[] }>('/e9-workbench/groups/suggest'),
        apiRequest<{ templates: TemplateLibraryItem[] }>('/e9-workbench/templates'),
        apiRequest<{ items: E9WorkflowBatch[] }>('/e9-workbench/batches'),
        apiRequest<{ items: E9DryRunResult[] }>('/e9-workbench/dry-runs'),
      ]);
      setOverview(ov);
      setInventory(inv.items || []);
      setGroups(gr.groups || []);
      setTemplates(tpl.templates || []);
      setBatches(bt.items || []);
      setDryRuns(dr.items || []);
      if (!selectedWfIdRef.current && inv.items && inv.items.length > 0) {
        setSelectedWfId(inv.items[0].workflowId);
      }
      if (canManage) {
        const [mig, org] = await Promise.all([
          apiRequest<{ items: E9LegacyMigrationRecord[] }>('/e9-workbench/legacy-migrations'),
          apiRequest<OrgDirectoryPayload>('/e9-workbench/org-directory'),
        ]);
        setMigrations(mig.items || []);
        setOrgDir(org);
      }
    } catch (err) {
      onErrorRef.current?.(err);
    }
  }, [canManage, driftOnly, search]);

  const loadWorkflowDetail = useCallback(async (
    wfId: string,
    opts?: { forceHydrateMapping?: boolean; forceHydrateRules?: boolean; isWorkflowSwitch?: boolean }
  ) => {
    const seq = ++detailRequestSeqRef.current;
    if (!wfId) {
      mappingBaseRef.current = null;
      rulesBaseRef.current = null;
      setWfDetail(null);
      setDetailLoading(false);
      return;
    }
    if (opts?.isWorkflowSwitch) {
      mappingBaseRef.current = null;
      rulesBaseRef.current = null;
      clearMappingDirty();
      clearRulesDirty();
      setDetailLoading(true);
    }
    const mapRevAtReq = mappingEditRevRef.current;
    const ruleRevAtReq = rulesEditRevRef.current;
    try {
      const d = await apiRequest<WorkflowDetailPayload>(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/detail`);
      if (seq !== detailRequestSeqRef.current || wfId !== selectedWfIdRef.current) return;
      setWfDetail(d);
      if (
        (opts?.forceHydrateMapping && mappingEditRevRef.current === mapRevAtReq) ||
        (!mappingDirtyRef.current && mappingEditRevRef.current === mapRevAtReq)
      ) {
        const nextFormKind = d.formKind || 'expense_payment';
        const nextRemark = d.remarkFieldId || 'remark';
        const savedEntries = d.mappingAssetVersion ? (d.mappingEntries || []) : [];
        mappingBaseRef.current = {
          version: d.mappingAssetVersion ?? null,
          contentHash: d.mappingContentHash ?? null,
          formKind: nextFormKind,
          remarkFieldId: nextRemark,
          entries: JSON.parse(JSON.stringify(savedEntries)) as E9FieldMappingEntry[],
        };
        setFormKind(nextFormKind);
        setRemarkFieldId(nextRemark);
        if (d.mappingEntries && d.mappingEntries.length > 0) {
          setMappingRows(d.mappingEntries);
        } else if (d.fieldCandidates?.candidates?.length) {
          setMappingRows(d.fieldCandidates.candidates.filter((c) => c.required || Boolean(c.physicalFieldId)));
        } else {
          setMappingRows(DEFAULT_MAPPING_ROWS);
        }
      }
      if (
        (opts?.forceHydrateRules && rulesEditRevRef.current === ruleRevAtReq) ||
        (!rulesDirtyRef.current && rulesEditRevRef.current === ruleRevAtReq)
      ) {
        const savedRules = d.ruleAssetVersion ? (d.rules || []) : [];
        rulesBaseRef.current = {
          version: d.ruleAssetVersion ?? null,
          contentHash: d.ruleContentHash ?? null,
          formKind: d.formKind || 'expense_payment',
          rules: JSON.parse(JSON.stringify(savedRules)) as E9StructuredRuleItem[],
        };
        if (d.rules && d.rules.length > 0) {
          setRules(d.rules);
        } else {
          setRules(DEFAULT_RULES);
        }
      }
      const [caseRes, valRes] = await Promise.all([
        apiRequest<{ cases: E9AcceptanceCase[] }>(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/acceptance-cases`),
        apiRequest<{
          latestRun: E9WorkflowValidationRun | null;
          isStale: boolean;
          productionDataReadiness: E9ProductionDataReadiness;
          ruleCoverage?: E9RuleCoverageSummary;
        }>(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/validation/latest`),
      ]);
      if (seq !== detailRequestSeqRef.current || wfId !== selectedWfIdRef.current) return;
      setAcceptanceCases(caseRes.cases || []);
      setLatestValidation(valRes.latestRun || null);
      setValidationStale(Boolean(valRes.isStale));
      setProdReadiness(valRes.productionDataReadiness || null);
      setRuleCoverage(valRes.ruleCoverage || valRes.latestRun?.ruleCoverage || null);
    } catch (err) {
      if (seq === detailRequestSeqRef.current) {
        onErrorRef.current?.(err);
      }
    } finally {
      if (seq === detailRequestSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }, [clearMappingDirty, clearRulesDirty]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!selectedWfId) {
      prevWfIdRef.current = '';
      setWfDetail(null);
      setDetailLoading(false);
      return;
    }
    const isSwitch = prevWfIdRef.current !== selectedWfId;
    prevWfIdRef.current = selectedWfId;
    void loadWorkflowDetail(selectedWfId, isSwitch ? { isWorkflowSwitch: true, forceHydrateMapping: true, forceHydrateRules: true } : undefined);
  }, [selectedWfId, loadWorkflowDetail]);

  const loadedDetailWfId = wfDetail?.inventory?.workflowId || wfDetail?.fieldCandidates?.workflowId || '';
  const isDetailSwitching = Boolean(selectedWfId) && (detailLoading || (loadedDetailWfId !== '' && loadedDetailWfId !== selectedWfId));

  const runAction = async (
    key: string,
    fn: () => Promise<{ forceHydrateMapping?: boolean; forceHydrateRules?: boolean; skipDetailReload?: boolean } | void>
  ) => {
    setBusy(key);
    try {
      const reloadOpts = await fn();
      if (reloadOpts?.skipDetailReload) return;
      await loadAll();
      const targetWf = selectedWfIdRef.current;
      if (targetWf) {
        await loadWorkflowDetail(targetWf, reloadOpts || undefined);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice('error', msg);
    } finally {
      setBusy(null);
    }
  };

  const selectedWorkflow = useMemo(
    () => inventory.find((i) => i.workflowId === selectedWfId) || null,
    [inventory, selectedWfId]
  );

  const filteredWorkflowOptions = useMemo(() => {
    const q = wfSearch.trim().toLowerCase();
    if (!q) return inventory;
    return inventory.filter((it) =>
      `${it.workflowName} ${it.categoryName} ${it.workflowId}`.toLowerCase().includes(q)
    );
  }, [inventory, wfSearch]);

  const schemaFields = selectedWorkflow?.fieldsSnapshot || [];
  const schemaNodes = selectedWorkflow?.nodesSnapshot || [];

  // ---- Control Plane Handlers (NO JSON.stringify!) ----

  const handleToggleKillSwitch = () => runAction('kill', async () => {
    const next = !overview?.control.killSwitchEnabled;
    await apiRequest('/e9-workbench/kill-switch', {
      method: 'POST',
      body: {
        enabled: next,
        reason: next ? '实施工作台手动触发全局紧急停用' : '核查完毕，恢复下发锁定运行配置',
      },
    });
    showNotice('success', next ? '已启用全局紧急停用，全部运行配置立即停止下发' : '已解除全局紧急停用');
  });

  const handleOpenLoaderGuide = () => runAction('loader', async () => {
    const data = await apiRequest<{
      script: string;
      guide: { installSteps: string[]; disableSteps: string[]; patchHonestyNote: string };
    }>('/e9-workbench/loader');
    setLoaderData(data);
    setShowLoaderGuide((v) => !v);
  });

  const handleRunDiagnostics = () => runAction('diag', async () => {
    await apiRequest('/e9-workbench/diagnostics/run', { method: 'POST', body: {} });
    showNotice('success', '已完成分项能力体检（连通性就绪不代表全部业务能力已通过）');
  });

  const handleDiscoverWorkflows = (forceRefreshSchema = false) =>
    runAction(forceRefreshSchema ? 'discover-refresh' : 'discover', async () => {
      const res = await apiRequest<DiscoverResponse>('/e9-workbench/inventory/discover', {
        method: 'POST',
        body: { forceRefreshSchema },
      });
      setDiscoverResult(res);
      showNotice(res.mode === 'external_env_required' ? 'warning' : 'success', res.message);
    });

  const handleQuickAddWorkflow = () => runAction('quick-add', async () => {
    const name = quickWfName.trim();
    if (!name) throw new Error('请填写流程名称');
    const wfId = quickWfId.trim() || String(Date.now()).slice(-6);
    const res = await apiRequest<{ importedCount: number; updatedCount: number }>('/e9-workbench/inventory/import', {
      method: 'POST',
      body: {
        items: [
          {
            workflowId: wfId,
            workflowName: name,
            categoryName: quickWfCategory.trim() || '综合办公',
            e9Status: quickWfStatus,
          },
        ],
        sourceMode: 'manifest_import',
        hasAuthoritativeBaseline: false,
        reportedTotal: null,
      },
    });
    setQuickWfName('');
    setQuickWfId('');
    if (mappingDirtyRef.current || rulesDirtyRef.current) {
      showNotice(
        'warning',
        `已录入流程「${name}」（新增 ${res.importedCount} / 更新 ${res.updatedCount}）；当前流程存在未保存修改，未自动切换，请先保存或主动切换。`
      );
      return;
    }
    setSelectedWfId(wfId);
    showNotice(
      'success',
      `已录入流程「${name}」（新增 ${res.importedCount} / 更新 ${res.updatedCount}；离线录入不作为权威基线）`
    );
  });

  const handleImportManifest = () => runAction('import', async () => {
    const raw = manifestText.trim();
    if (!raw) throw new Error('请输入 CSV/TSV 清单或 JSON 完整流程定义');
    let items: Array<Record<string, unknown>> = [];
    if (raw.startsWith('[') || raw.startsWith('{')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('JSON 格式解析失败，请检查括号与引号');
      }
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown[] }).items)
          ? (parsed as { items: unknown[] }).items
          : [parsed];
      items = arr
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .map((obj) => ({
          workflowId: String(obj.workflowId || '').trim(),
          workflowName: String(obj.workflowName || obj.workflowId || '').trim(),
          categoryName: String(obj.categoryName || '未分类').trim(),
          formId: String(obj.formId || '').trim(),
          isBill: String(obj.isBill || '').trim(),
          e9Status: obj.e9Status === 'disabled' ? 'disabled' : obj.e9Status === 'historical' ? 'historical' : 'active',
          ...(Array.isArray(obj.fields) ? { fields: obj.fields } : {}),
          ...(Array.isArray(obj.nodes) ? { nodes: obj.nodes } : {}),
        }))
        .filter((x) => Boolean(x.workflowId));
    } else {
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      items = lines
        .map((line) => {
          const parts = line.split(/[,，\t]/).map((s) => s.trim());
          return {
            workflowId: parts[0] || '',
            workflowName: parts[1] || parts[0] || '',
            categoryName: parts[2] || '未分类',
            formId: parts[3] || '',
            isBill: parts[4] || '',
            e9Status: (parts[5] === 'disabled' ? 'disabled' : parts[5] === 'historical' ? 'historical' : 'active') as 'active' | 'disabled' | 'historical',
          };
        })
        .filter((x) => x.workflowId);
    }
    if (items.length === 0) throw new Error('未解析到有效的流程记录');
    const res = await apiRequest<{ importedCount: number; updatedCount: number; duplicateInBatchCount: number }>(
      '/e9-workbench/inventory/import',
      {
        method: 'POST',
        body: {
          items,
          sourceMode: 'manifest_import',
          hasAuthoritativeBaseline: false,
          reportedTotal: items.length,
        },
      }
    );
    showNotice(
      'success',
      `离线清单导入完成：新增 ${res.importedCount} 条，更新 ${res.updatedCount} 条，批内去重 ${res.duplicateInBatchCount} 条（非权威基线）`
    );
  });

  const handleApplyTemplate = () => runAction('apply-tpl', async () => {
    const targetIds = selectedTemplateWfIds.length > 0
      ? selectedTemplateWfIds
      : selectedWfId
        ? [selectedWfId]
        : [];
    if (targetIds.length === 0) throw new Error('请先选择至少一条目标流程');
    const wfIdAtApply = selectedWfIdRef.current;
    const mapRevAtApply = mappingEditRevRef.current;
    const ruleRevAtApply = rulesEditRevRef.current;
    const res = await apiRequest<{ template: TemplateLibraryItem; updatedCount: number }>(
      '/e9-workbench/templates/apply',
      {
        method: 'POST',
        body: { workflowIds: targetIds, templateId: selectedTemplateId },
      }
    );
    const affectsCurrent = targetIds.includes(wfIdAtApply);
    let keptLocalEdit = false;
    if (affectsCurrent) {
      const clearedMap = clearMappingDirtyIfUnchanged(wfIdAtApply, mapRevAtApply);
      const clearedRules = clearRulesDirtyIfUnchanged(wfIdAtApply, ruleRevAtApply);
      if (!clearedMap || !clearedRules) keptLocalEdit = true;
    }
    showNotice(
      keptLocalEdit ? 'warning' : 'success',
      keptLocalEdit
        ? `已将「${res.template.name}」模板应用至 ${res.updatedCount} 条流程，但执行期间您又有新的未保存修改，当前界面已保留您的最新编辑，请确认后再次保存。`
        : `已将「${res.template.name}」模板批量应用至 ${res.updatedCount} 条流程并推荐字段与默认规则（仅更新草稿）`
    );
  });

  const openMappingConflictModal = useCallback((latest: MappingSnapshot, mine: MappingSnapshot) => {
    const plan = computeMappingMergePlan(mappingBaseRef.current, mine, latest);
    setConflictError(null);
    setConflictState({ scope: 'field_mapping', plan, latest, mine });
  }, []);

  const openRulesConflictModal = useCallback((latest: RulesSnapshot, mine: RulesSnapshot) => {
    const plan = computeRulesMergePlan(rulesBaseRef.current, mine, latest);
    setConflictError(null);
    setConflictState({ scope: 'rules', plan, latest, mine });
  }, []);

  const updateConflictChoice = useCallback((conflictId: string, choice: ConflictChoice) => {
    setConflictState((prev) => {
      if (!prev) return prev;
      const nextConflicts = prev.plan.conflicts.map((c) => (c.id === conflictId ? { ...c, choice } : c));
      if (prev.scope === 'field_mapping') {
        return { ...prev, plan: { ...prev.plan, conflicts: nextConflicts } };
      }
      return { ...prev, plan: { ...prev.plan, conflicts: nextConflicts } };
    });
  }, []);

  const handleReloadLatestConflict = useCallback(() => {
    if (!conflictState) return;
    if (conflictState.scope === 'field_mapping') {
      const snap = JSON.parse(JSON.stringify(conflictState.latest)) as MappingSnapshot;
      mappingBaseRef.current = snap;
      setFormKind(snap.formKind);
      setRemarkFieldId(snap.remarkFieldId);
      setMappingRows(snap.entries.length > 0 ? snap.entries : DEFAULT_MAPPING_ROWS);
      clearMappingDirty();
      showNotice('warning', `已放弃本地字段映射修改并载入最新版本 ${snap.version || ''}`);
    } else {
      const snap = JSON.parse(JSON.stringify(conflictState.latest)) as RulesSnapshot;
      rulesBaseRef.current = snap;
      setRules(snap.rules.length > 0 ? snap.rules : DEFAULT_RULES);
      clearRulesDirty();
      showNotice('warning', `已放弃本地业务规则修改并载入最新版本 ${snap.version || ''}`);
    }
    setConflictState(null);
    setConflictError(null);
  }, [clearMappingDirty, clearRulesDirty, conflictState, showNotice]);

  const handleConfirmConflictMerge = async () => {
    if (!conflictState || !selectedWfId) return;
    if (!allConflictsResolved(conflictState.plan.conflicts)) {
      setConflictError('请先逐项明确选择「保留我的」或「采用最新」，再确认合并保存。');
      return;
    }
    setConflictSaving(true);
    setConflictError(null);
    const wfIdAtSave = selectedWfId;
    try {
      if (conflictState.scope === 'field_mapping') {
        const revAtSave = mappingEditRevRef.current;
        const merged = applyMappingMergePlan(conflictState.plan);
        const res = await apiRequest<{
          blockingIssues: string[];
          version?: string;
          contentHash?: string;
          snapshot?: MappingSnapshot;
        }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/field-mapping`, {
          method: 'POST',
          body: {
            workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
            formId: selectedWorkflow?.formId || '',
            isBill: selectedWorkflow?.isBill || '',
            formKind: merged.formKind,
            entries: merged.entries,
            remarkFieldId: merged.remarkFieldId,
            expectedVersion: conflictState.plan.latestVersion ?? null,
            expectedContentHash: conflictState.plan.latestContentHash ?? null,
          },
        });
        const nextSnap: MappingSnapshot = res.snapshot || {
          ...merged,
          version: res.version ?? null,
          contentHash: res.contentHash ?? null,
        };
        mappingBaseRef.current = JSON.parse(JSON.stringify(nextSnap)) as MappingSnapshot;
        setFormKind(nextSnap.formKind);
        setRemarkFieldId(nextSnap.remarkFieldId);
        setMappingRows(nextSnap.entries.length > 0 ? nextSnap.entries : DEFAULT_MAPPING_ROWS);
        clearMappingDirtyIfUnchanged(wfIdAtSave, revAtSave);
        setConflictState(null);
        showNotice('success', `已完成字段映射冲突合并并保存（版本 ${nextSnap.version || ''}）`);
      } else {
        const revAtSave = rulesEditRevRef.current;
        const merged = applyRulesMergePlan(conflictState.plan);
        const res = await apiRequest<{
          version?: string;
          contentHash?: string;
          snapshot?: RulesSnapshot;
        }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/rules`, {
          method: 'POST',
          body: {
            formKind: merged.formKind,
            rules: merged.rules,
            expectedVersion: conflictState.plan.latestVersion ?? null,
            expectedContentHash: conflictState.plan.latestContentHash ?? null,
          },
        });
        const nextSnap: RulesSnapshot = res.snapshot || {
          ...merged,
          version: res.version ?? null,
          contentHash: res.contentHash ?? null,
        };
        rulesBaseRef.current = JSON.parse(JSON.stringify(nextSnap)) as RulesSnapshot;
        setRules(nextSnap.rules.length > 0 ? nextSnap.rules : DEFAULT_RULES);
        clearRulesDirtyIfUnchanged(wfIdAtSave, revAtSave);
        setConflictState(null);
        showNotice('success', `已完成业务规则冲突合并并保存（版本 ${nextSnap.version || ''}）`);
      }
      await loadAll();
      await loadWorkflowDetail(wfIdAtSave);
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.status === 409 &&
        err.payload.code === 'CONFIG_VERSION_CONFLICT'
      ) {
        if (err.payload.scope === 'field_mapping' && err.payload.latest) {
          const freshLatest = err.payload.latest as MappingSnapshot;
          const freshMine: MappingSnapshot = {
            version: mappingBaseRef.current?.version ?? null,
            contentHash: mappingBaseRef.current?.contentHash ?? null,
            formKind,
            remarkFieldId,
            entries: mappingRows,
          };
          const recomputed = computeMappingMergePlan(mappingBaseRef.current, freshMine, freshLatest);
          setConflictState({ scope: 'field_mapping', plan: recomputed, latest: freshLatest, mine: freshMine });
          setConflictError('在您确认期间，又有其他顾问保存了新的字段映射版本，已重新比对并清空所有选择，请重新逐项确认。');
        } else if (err.payload.scope === 'rules' && err.payload.latest) {
          const freshLatest = err.payload.latest as RulesSnapshot;
          const freshMine: RulesSnapshot = {
            version: rulesBaseRef.current?.version ?? null,
            contentHash: rulesBaseRef.current?.contentHash ?? null,
            formKind,
            rules,
          };
          const recomputed = computeRulesMergePlan(rulesBaseRef.current, freshMine, freshLatest);
          setConflictState({ scope: 'rules', plan: recomputed, latest: freshLatest, mine: freshMine });
          setConflictError('在您确认期间，又有其他顾问保存了新的业务规则版本，已重新比对并清空所有选择，请重新逐项确认。');
        } else {
          setConflictError(err.message);
        }
      } else {
        setConflictError(err instanceof Error ? err.message : '合并保存失败，请重试');
      }
    } finally {
      setConflictSaving(false);
    }
  };

  const handleSaveMapping = () => runAction('save-map', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    if (isDetailSwitching) throw new Error('流程配置正在加载，请稍候再保存');
    const wfIdAtSave = selectedWfId;
    const revAtSave = mappingEditRevRef.current;
    const base = mappingBaseRef.current;
    const mineSnapshot: MappingSnapshot = {
      version: base?.version ?? null,
      contentHash: base?.contentHash ?? null,
      formKind,
      remarkFieldId,
      entries: mappingRows,
    };
    try {
      const res = await apiRequest<{
        blockingIssues: string[];
        createdNewVersion?: boolean;
        version?: string;
        contentHash?: string;
        publishedVersion?: string | null;
        snapshot?: MappingSnapshot;
      }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/field-mapping`, {
        method: 'POST',
        body: {
          workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
          formId: selectedWorkflow?.formId || '',
          isBill: selectedWorkflow?.isBill || '',
          formKind,
          entries: mappingRows,
          remarkFieldId,
          expectedVersion: base?.version ?? null,
          expectedContentHash: base?.contentHash ?? null,
        },
      });
      if (res.snapshot) {
        mappingBaseRef.current = JSON.parse(JSON.stringify(res.snapshot)) as MappingSnapshot;
      } else {
        mappingBaseRef.current = {
          ...mineSnapshot,
          version: res.version ?? null,
          contentHash: res.contentHash ?? null,
        };
      }
      const savedMatchesLatest = clearMappingDirtyIfUnchanged(wfIdAtSave, revAtSave);
      const verNote = res.createdNewVersion && res.publishedVersion
        ? `（已基于线上 ${res.publishedVersion} 自动创建新草稿版本 ${res.version}，发布前不影响线上版本）`
        : res.version ? `（草稿版本 ${res.version}）` : '';
      if (!savedMatchesLatest) {
        showNotice(
          'warning',
          `已保存请求发出前的字段映射草稿${verNote}，但保存期间您又有新的未保存修改，当前界面已保留最新编辑，请再次点击「保存字段映射草稿」`
        );
        return;
      }
      showNotice(
        res.blockingIssues.length > 0 ? 'warning' : 'success',
        res.blockingIssues.length > 0
          ? `已保存草稿${verNote}，但存在 ${res.blockingIssues.length} 项阻断提醒：${res.blockingIssues[0]}`
          : `已保存字段映射与流程配置草稿${verNote}`
      );
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.status === 409 &&
        err.payload.code === 'CONFIG_VERSION_CONFLICT' &&
        err.payload.latest
      ) {
        openMappingConflictModal(err.payload.latest as MappingSnapshot, mineSnapshot);
        showNotice('warning', '检测到字段映射存在多人并发修改冲突，未覆盖对方配置，请逐项确认合并后保存。');
        return { skipDetailReload: true };
      }
      throw err;
    }
  });

  const handleRunLegacyMigration = () => runAction('mig', async () => {
    const res = await apiRequest<{ migration: E9LegacyMigrationRecord }>('/e9-workbench/legacy-migrations/run', {
      method: 'POST',
      body: {},
    });
    showNotice(
      'success',
      `旧版映射迁移完成（仅生成候选草稿）：迁移 ${res.migration.migratedItems.length} 条，幂等跳过 ${res.migration.skippedItems.length} 条`
    );
  });

  const handleRollbackMigration = (id: string) => runAction(`mig-rb-${id}`, async () => {
    await apiRequest(`/e9-workbench/legacy-migrations/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: {},
    });
    showNotice('success', '已回滚候选草稿迁移，原旧版映射表保持完整未变');
  });

  const handleAddCustomRule = () => {
    const opMeta = RULE_OPERATORS.find((o) => o.value === newRuleOp);
    const label = newRuleName.trim() || `${BUSINESS_FIELDS.find((f) => f.value === newRuleField)?.label || newRuleField} ${opMeta?.label || ''} ${opMeta?.needsValue ? newRuleVal : ''}`.trim();
    const ruleCode = `CUSTOM_${Date.now().toString(36).toUpperCase()}`;
    const nextRule: E9StructuredRuleItem = {
      ruleCode,
      name: label,
      layer: newRuleLayer,
      enabled: true,
      action: newRuleAction,
      policyRef: newRulePolicyRef.trim() || undefined,
      conditionField: newRuleField,
      operator: newRuleOp,
      expectedValue: opMeta?.needsValue ? newRuleVal : undefined,
      nodeIds: newRuleNodeId ? [newRuleNodeId] : undefined,
      sourceOrigin: 'consultant',
    };
    setRules((prev) => [...prev, nextRule]);
    markRulesDirty();
    setNewRuleName('');
    setNewRulePolicyRef('');
    showNotice('warning', `已添加规则「${label}」到编辑区，请点击「保存规则包草稿」生效`);
  };

  const handleSaveRules = () => runAction('save-rules', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    if (isDetailSwitching) throw new Error('流程配置正在加载，请稍候再保存');
    const wfIdAtSave = selectedWfId;
    const revAtSave = rulesEditRevRef.current;
    const base = rulesBaseRef.current;
    const mineSnapshot: RulesSnapshot = {
      version: base?.version ?? null,
      contentHash: base?.contentHash ?? null,
      formKind,
      rules,
    };
    try {
      const res = await apiRequest<{
        createdNewVersion?: boolean;
        version?: string;
        contentHash?: string;
        publishedVersion?: string | null;
        snapshot?: RulesSnapshot;
      }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/rules`, {
        method: 'POST',
        body: {
          formKind,
          rules,
          expectedVersion: base?.version ?? null,
          expectedContentHash: base?.contentHash ?? null,
        },
      });
      if (res.snapshot) {
        rulesBaseRef.current = JSON.parse(JSON.stringify(res.snapshot)) as RulesSnapshot;
      } else {
        rulesBaseRef.current = {
          ...mineSnapshot,
          version: res.version ?? null,
          contentHash: res.contentHash ?? null,
        };
      }
      const savedMatchesLatest = clearRulesDirtyIfUnchanged(wfIdAtSave, revAtSave);
      const verNote = res.createdNewVersion && res.publishedVersion
        ? `（已基于线上 ${res.publishedVersion} 自动创建新草稿版本 ${res.version}，发布前不影响线上版本）`
        : res.version ? `（草稿版本 ${res.version}）` : '';
      if (!savedMatchesLatest) {
        showNotice(
          'warning',
          `已保存请求发出前的规则包草稿${verNote}，但保存期间您又有新的未保存修改，当前界面已保留最新编辑，请再次点击「保存规则包草稿」`
        );
        return;
      }
      showNotice('success', `已保存 3 层结构化业务规则包${verNote}`);
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.status === 409 &&
        err.payload.code === 'CONFIG_VERSION_CONFLICT' &&
        err.payload.latest
      ) {
        openRulesConflictModal(err.payload.latest as RulesSnapshot, mineSnapshot);
        showNotice('warning', '检测到业务规则存在多人并发修改冲突，未覆盖对方配置，请逐项确认合并后保存。');
        return { skipDetailReload: true };
      }
      throw err;
    }
  });

  const parseDryInputField = (raw: string): string | number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const cleaned = trimmed.replace(/[,，￥¥元\s]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) && /^[+-]?\d+(?:\.\d+)?$/.test(cleaned) ? n : trimmed;
  };

  const buildCurrentDryRawFields = (): Record<string, unknown> => {
    const amtVal = parseDryInputField(dryAmount);
    const out: Record<string, unknown> = {
      paymentType: dryPayType,
      hasContract: dryHasContract === 'yes' ? true : dryHasContract === 'no' ? false : 'unknown',
    };
    if (amtVal !== undefined) {
      out.amount = amtVal;
      out.currentPaymentYuan = amtVal;
    }
    if (dryHasContract === 'yes') {
      const cVal = parseDryInputField(dryContractAmt);
      if (cVal !== undefined) out.contractAmountYuan = cVal;
      const hVal = parseDryInputField(dryHistPaid);
      if (hVal !== undefined) out.historicalPaidYuan = hVal;
    }
    return out;
  };

  const handleDryRun = () => runAction('dry-run', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const isLive = dryMode === 'live_e9_readonly';
    const res = await apiRequest<{ result: E9DryRunResult }>('/e9-workbench/dry-run', {
      method: 'POST',
      body: {
        workflowId: selectedWfId,
        mode: dryMode,
        targetMode: dryTargetMode,
        requestId: isLive ? dryRequestId.trim() || undefined : undefined,
        formKind,
        sampleLabel: `${dryMode} · ${dryTargetMode === 'active' ? '生效锁定版本' : '候选草稿版本'}`,
        // STRICT LIVE DATA ISOLATION: never send synthetic sample fields during live E9 readonly dry-run!
        rawFields: isLive ? {} : buildCurrentDryRawFields(),
      },
    });
    setDryResult(res.result);
    showNotice('success', '试跑完成：严格隔离运行，未写入正式预审台账或 ROI');
  });

  const handleGenerateCases = () => runAction('gen-cases', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const res = await apiRequest<{ cases: E9AcceptanceCase[]; ruleCoverage?: E9RuleCoverageSummary }>(
      `/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/acceptance-cases/generate`,
      { method: 'POST', body: { mode: 'sync' } }
    );
    setAcceptanceCases(res.cases || []);
    if (res.ruleCoverage) setRuleCoverage(res.ruleCoverage);
    showNotice('success', `已按当前启用规则定义幂等同步 ${res.cases.length} 条验收用例（含边界与未核验用例）`);
  });

  const handleFillMissingCases = () => runAction('fill-missing-cases', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const res = await apiRequest<{ cases: E9AcceptanceCase[]; ruleCoverage?: E9RuleCoverageSummary }>(
      `/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/acceptance-cases/generate`,
      { method: 'POST', body: { mode: 'fill_missing' } }
    );
    setAcceptanceCases(res.cases || []);
    if (res.ruleCoverage) setRuleCoverage(res.ruleCoverage);
    showNotice(
      res.ruleCoverage?.complete ? 'success' : 'warning',
      res.ruleCoverage?.complete
        ? '已补齐全部可自动推导的缺失场景，请重新运行发布前验收校验'
        : `已补齐可推导场景，仍有 ${res.ruleCoverage?.missingScenarios.length || 0} 项自定义或不可推导场景需人工确认`
    );
  });

  const handleRunValidation = () => runAction('run-validation', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    if (mappingDirtyRef.current || rulesDirtyRef.current) {
      const parts = [
        mappingDirtyRef.current ? '字段映射' : '',
        rulesDirtyRef.current ? '业务规则' : '',
      ].filter(Boolean).join('、');
      throw new Error(`当前存在未保存的${parts}修改，请先保存草稿后再运行验收，以免误验旧版本。`);
    }
    const res = await apiRequest<{ run: E9WorkflowValidationRun }>(
      `/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/validation/run`,
      { method: 'POST', body: {} }
    );
    setLatestValidation(res.run);
    setValidationStale(false);
    if (res.run.ruleCoverage) setRuleCoverage(res.run.ruleCoverage);
    showNotice(
      res.run.overallGateStatus === 'passed' ? 'success' : 'warning',
      res.run.overallGateStatus === 'passed'
        ? `发布前验收通过：${res.run.passedCases}/${res.run.totalCases} 条通过，规则语义覆盖完整，可进入冻结与发布`
        : `发布前验收已阻断：${res.run.blockingReasons.join('；')}`
    );
  });

  const handleSaveSampleAsCase = () => runAction('save-case', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const rawAmt = caseExpectedAmt.trim();
    const rawExc = caseExpectedExceeded.trim();
    const parsedAmt = rawAmt !== '' ? Number(rawAmt) : null;
    const parsedExc = rawExc !== '' ? Number(rawExc) : null;
    if (parsedAmt !== null && (!Number.isFinite(parsedAmt) || parsedAmt < 0)) {
      throw new Error('预期金额必须为大于等于 0 的有效数字');
    }
    if (parsedExc !== null && (!Number.isFinite(parsedExc) || parsedExc < 0)) {
      throw new Error('预期合同超付金额必须为大于等于 0 的有效数字');
    }
    const hitCodes = caseExpectedHitRule.trim() ? [caseExpectedHitRule.trim()] : [];
    const hasAnyExpectation =
      parsedAmt !== null ||
      Boolean(caseExpectedStatus) ||
      Boolean(caseExpectedContractStatus) ||
      parsedExc !== null ||
      hitCodes.length > 0;
    if (!hasAnyExpectation) {
      throw new Error('请至少填写一项有效预期（预期金额、整体结论、合同结论、超付金额或预期触发规则），空预期用例禁止保存为必测用例。');
    }
    const name = caseName.trim() || `业务样本（金额 ${dryAmount || '空'} 元）`;
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/acceptance-cases`, {
      method: 'POST',
      body: {
        name,
        sourceBasis: 'standard_yuan',
        inputFields: buildCurrentDryRawFields(),
        expectedAmountYuan: parsedAmt,
        expectedStatus: caseExpectedStatus || null,
        expectedContractStatus: caseExpectedContractStatus || null,
        expectedContractExceededYuan: parsedExc,
        expectedHitRuleCodes: hitCodes,
        required: true,
      },
    });
    setCaseName('');
    setCaseExpectedAmt('');
    setCaseExpectedStatus('');
    setCaseExpectedContractStatus('');
    setCaseExpectedExceeded('');
    setCaseExpectedHitRule('');
    showNotice('success', `已保存必测验收用例「${name}」，请重新运行发布前验收校验`);
  });

  const handleStartEditCase = (c: E9AcceptanceCase) => {
    setEditingCaseId(c.id);
    setEditCaseExpectedAmt(c.expectedAmountYuan !== null ? String(c.expectedAmountYuan) : '');
    setEditCaseExpectedStatus(c.expectedStatus || '');
    setEditCaseExpectedContractStatus(c.expectedContractStatus || '');
    setEditCaseExpectedExceeded(c.expectedContractExceededYuan !== null ? String(c.expectedContractExceededYuan) : '');
  };

  const handleUpdateCase = (caseId: string) => runAction(`edit-case-${caseId}`, async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    const curCase = acceptanceCases.find((c) => c.id === caseId);
    const rawAmt = editCaseExpectedAmt.trim();
    const rawExc = editCaseExpectedExceeded.trim();
    const parsedAmt = rawAmt !== '' ? Number(rawAmt) : null;
    const parsedExc = rawExc !== '' ? Number(rawExc) : null;
    if (parsedAmt !== null && (!Number.isFinite(parsedAmt) || parsedAmt < 0)) {
      throw new Error('预期金额必须为大于等于 0 的有效数字');
    }
    if (parsedExc !== null && (!Number.isFinite(parsedExc) || parsedExc < 0)) {
      throw new Error('预期合同超付金额必须为大于等于 0 的有效数字');
    }
    const keepsRuleAssertions =
      Boolean(curCase?.expectedHitRuleCodes?.length) ||
      Boolean(curCase?.expectedNotHitRuleCodes?.length) ||
      Boolean(curCase?.expectedRuleStatuses && Object.keys(curCase.expectedRuleStatuses).length > 0);
    const hasAnyExpectation =
      parsedAmt !== null ||
      Boolean(editCaseExpectedStatus) ||
      Boolean(editCaseExpectedContractStatus) ||
      parsedExc !== null ||
      keepsRuleAssertions;
    if (!hasAnyExpectation) {
      throw new Error('至少须保留一项有效预期，禁止将必测用例清空为空预期。');
    }
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/acceptance-cases/${encodeURIComponent(caseId)}`, {
      method: 'PUT',
      body: {
        expectedAmountYuan: parsedAmt,
        expectedStatus: editCaseExpectedStatus || null,
        expectedContractStatus: editCaseExpectedContractStatus || null,
        expectedContractExceededYuan: parsedExc,
      },
    });
    setEditingCaseId(null);
    showNotice('success', '已更新验收用例预期值，旧校验结果已自动失效，请重新运行验收');
  });

  const handleDeleteCase = (caseId: string) => runAction(`del-case-${caseId}`, async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(selectedWfId)}/acceptance-cases/${encodeURIComponent(caseId)}`, {
      method: 'DELETE',
    });
    showNotice('success', '已删除验收用例，请重新运行发布前验收校验');
  });

  const handleFreezeBatch = () => runAction('freeze', async () => {
    const ids = selectedBatchWfIds.length > 0 ? selectedBatchWfIds : selectedWfId ? [selectedWfId] : [];
    if (ids.length === 0) throw new Error('请先勾选至少一条待发布流程');
    if ((mappingDirtyRef.current || rulesDirtyRef.current) && ids.includes(selectedWfIdRef.current)) {
      const parts = [
        mappingDirtyRef.current ? '字段映射' : '',
        rulesDirtyRef.current ? '业务规则' : '',
      ].filter(Boolean).join('、');
      throw new Error(
        `流程 #${selectedWfIdRef.current} 存在未保存的${parts}修改，已阻止直接冻结旧版本；请先保存草稿并重新运行验收。`
      );
    }
    const grayScope: { userIds?: string[]; departmentIds?: string[] } = {};
    if (selectedGrayUserIds.length > 0) grayScope.userIds = selectedGrayUserIds;
    if (selectedGrayDeptIds.length > 0) grayScope.departmentIds = selectedGrayDeptIds;
    const res = await apiRequest<{ batch: E9WorkflowBatch }>('/e9-workbench/batches/freeze', {
      method: 'POST',
      body: { batchName, workflowIds: ids, grayScope },
    });
    showNotice(
      res.batch.validationSummary.blocked > 0 ? 'warning' : 'success',
      `已冻结批次 ${res.batch.id}（通过 ${res.batch.validationSummary.passed} / 阻断 ${res.batch.validationSummary.blocked}）`
    );
  });

  const handleSaveAndContinueSwitch = async () => {
    if (!pendingSwitchAction || !selectedWfId) return;
    if (isDetailSwitching) {
      setSwitchModalError('流程配置正在加载，请稍候再保存。');
      return;
    }
    setSwitchModalSaving(true);
    setSwitchModalError(null);
    const wfIdAtSave = selectedWfId;
    try {
      if (mappingDirtyRef.current) {
        const revAtSave = mappingEditRevRef.current;
        const mapBase = mappingBaseRef.current;
        const mineMap: MappingSnapshot = {
          version: mapBase?.version ?? null,
          contentHash: mapBase?.contentHash ?? null,
          formKind,
          remarkFieldId,
          entries: mappingRows,
        };
        try {
          const mapRes = await apiRequest<{
            version?: string;
            contentHash?: string;
            snapshot?: MappingSnapshot;
          }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/field-mapping`, {
            method: 'POST',
            body: {
              workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
              formId: selectedWorkflow?.formId || '',
              isBill: selectedWorkflow?.isBill || '',
              formKind,
              entries: mappingRows,
              remarkFieldId,
              expectedVersion: mapBase?.version ?? null,
              expectedContentHash: mapBase?.contentHash ?? null,
            },
          });
          // Update ONLY mappingBaseRef — NEVER touch rulesBaseRef!
          mappingBaseRef.current = mapRes.snapshot
            ? (JSON.parse(JSON.stringify(mapRes.snapshot)) as MappingSnapshot)
            : { ...mineMap, version: mapRes.version ?? null, contentHash: mapRes.contentHash ?? null };
          const ok = clearMappingDirtyIfUnchanged(wfIdAtSave, revAtSave);
          if (!ok) {
            setSwitchModalError('保存字段映射期间产生了新的修改，已中止切换以保留最新编辑，请再次点击「保存并继续」。');
            return;
          }
        } catch (err) {
          if (
            err instanceof ApiRequestError &&
            err.status === 409 &&
            err.payload.code === 'CONFIG_VERSION_CONFLICT' &&
            err.payload.latest
          ) {
            setPendingSwitchAction(null);
            setSwitchModalError(null);
            openMappingConflictModal(err.payload.latest as MappingSnapshot, mineMap);
            showNotice('warning', '已中止离开：字段映射存在并发修改冲突，未覆盖他人配置，请先合并确认。');
            return;
          }
          throw err;
        }
      }
      if (rulesDirtyRef.current) {
        const revAtSave = rulesEditRevRef.current;
        const ruleBase = rulesBaseRef.current;
        const mineRules: RulesSnapshot = {
          version: ruleBase?.version ?? null,
          contentHash: ruleBase?.contentHash ?? null,
          formKind,
          rules,
        };
        try {
          const ruleRes = await apiRequest<{
            version?: string;
            contentHash?: string;
            snapshot?: RulesSnapshot;
          }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/rules`, {
            method: 'POST',
            body: {
              formKind,
              rules,
              expectedVersion: ruleBase?.version ?? null,
              expectedContentHash: ruleBase?.contentHash ?? null,
            },
          });
          // Update ONLY rulesBaseRef — NEVER touch mappingBaseRef!
          rulesBaseRef.current = ruleRes.snapshot
            ? (JSON.parse(JSON.stringify(ruleRes.snapshot)) as RulesSnapshot)
            : { ...mineRules, version: ruleRes.version ?? null, contentHash: ruleRes.contentHash ?? null };
          const ok = clearRulesDirtyIfUnchanged(wfIdAtSave, revAtSave);
          if (!ok) {
            setSwitchModalError('保存业务规则期间产生了新的修改，已中止切换以保留最新编辑，请再次点击「保存并继续」。');
            return;
          }
        } catch (err) {
          if (
            err instanceof ApiRequestError &&
            err.status === 409 &&
            err.payload.code === 'CONFIG_VERSION_CONFLICT' &&
            err.payload.latest
          ) {
            setPendingSwitchAction(null);
            setSwitchModalError(null);
            openRulesConflictModal(err.payload.latest as RulesSnapshot, mineRules);
            showNotice('warning', '已中止离开：业务规则存在并发修改冲突，未覆盖他人配置，请先合并确认。');
            return;
          }
          throw err;
        }
      }
      await loadAll();
      const actionToRun = pendingSwitchAction;
      setPendingSwitchAction(null);
      executePendingSwitch(actionToRun);
      showNotice('success', '已保存当前流程草稿并完成切换');
    } catch (err) {
      setSwitchModalError(err instanceof Error ? err.message : '保存草稿失败，请重试或取消切换');
    } finally {
      setSwitchModalSaving(false);
    }
  };

  const handlePublishBatch = (batch: E9WorkflowBatch) => runAction(`pub-${batch.id}`, async () => {
    if (batch.isStale || staleBatchErrors[batch.id]) {
      throw new Error(
        staleBatchErrors[batch.id] || batch.staleReason || '该冻结批次已过期，请重新验收并重新冻结后再发布。'
      );
    }
    if ((mappingDirtyRef.current || rulesDirtyRef.current) && batch.targetWorkflowIds.includes(selectedWfIdRef.current)) {
      const parts = [
        mappingDirtyRef.current ? '字段映射' : '',
        rulesDirtyRef.current ? '业务规则' : '',
      ].filter(Boolean).join('、');
      throw new Error(
        `流程 #${selectedWfIdRef.current} 存在未保存的${parts}修改，已阻止直接发布旧冻结版本；请先保存草稿、重新验收并重新冻结。`
      );
    }
    try {
      await apiRequest(`/e9-workbench/batches/${encodeURIComponent(batch.id)}/publish`, {
        method: 'POST',
        body: { expectedConcurrencyToken: batch.concurrencyToken },
      });
      setStaleBatchErrors((prev) => {
        if (!(batch.id in prev)) return prev;
        const next = { ...prev };
        delete next[batch.id];
        return next;
      });
      showNotice('success', `批次 ${batch.batchName} 已整批原子发布并锁定生效`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const errStatus = (err as { status?: number })?.status;
      if (errStatus === 409 || msg.includes('过期批次冲突') || msg.includes('BATCH_STALE_CONFLICT')) {
        setStaleBatchErrors((prev) => ({
          ...prev,
          [batch.id]: msg || '过期批次冲突：资产自冻结以来已发生变化，请重新验证并重新冻结。',
        }));
        void loadAll();
      }
      throw err;
    }
  });

  const handleRollbackBatch = (batchId: string) => runAction(`rb-${batchId}`, async () => {
    await apiRequest(`/e9-workbench/batches/${encodeURIComponent(batchId)}/rollback`, {
      method: 'POST',
      body: {},
    });
    showNotice('success', `已回滚批次 ${batchId}（不改动泛微业务数据）`);
  });

  const handleRollbackWorkflow = (wfId: string) => runAction(`rb-wf-${wfId}`, async () => {
    const res = await apiRequest<{ status: 'disabled' | 'restored'; binding?: { processVersion?: string } | null }>(
      `/e9-workbench/workflows/${encodeURIComponent(wfId)}/rollback`,
      { method: 'POST', body: {} }
    );
    showNotice(
      'success',
      res.status === 'restored'
        ? `已将流程 #${wfId} 回滚至上一稳定版本 ${res.binding?.processVersion || ''}`
        : `流程 #${wfId} 为首次发布，已回滚至停用状态`
    );
  });

  const handleStopWorkflow = (wfId: string) => runAction(`stop-${wfId}`, async () => {
    await apiRequest(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/stop`, {
      method: 'POST',
      body: { reason: '顾问在实施工作台执行单流程定向停用' },
    });
    showNotice('success', `已定向停用流程 #${wfId}`);
  });

  const m = overview?.metrics;

  const hasUnsavedChanges = mappingDirty || rulesDirty;
  const dirtyLabels = [mappingDirty ? '字段映射' : '', rulesDirty ? '业务规则' : ''].filter(Boolean).join('、');
  const effectiveBatchIds = selectedBatchWfIds.length > 0 ? selectedBatchWfIds : selectedWfId ? [selectedWfId] : [];
  const freezeBlockedByUnsaved = hasUnsavedChanges && effectiveBatchIds.includes(selectedWfId);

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
              {hasUnsavedChanges && (
                <span
                  data-testid="e9-global-unsaved-badge"
                  className="px-2 py-0.5 text-[11px] rounded border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] font-semibold"
                >
                  有未保存修改（{dirtyLabels}）· 禁止直接冻结
                </span>
              )}
              {overview?.control.killSwitchEnabled && (
                <span className="px-2 py-0.5 text-[11px] rounded border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] font-semibold">
                  全局紧急停用已开启
                </span>
              )}
            </div>
            <p className="text-xs text-[#465B78]">
              IT 一次性安装极简加载器后，顾问全程通过下拉与点选完成流程发现、映射、规则、试跑与灰度发布；仅做只读核验与人工确认回填意见草稿，绝不调用审批/付款/提交接口。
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

        {notice && (
          <div
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
              notice.tone === 'success'
                ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                : notice.tone === 'error'
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-[11px] underline shrink-0 cursor-pointer">
              关闭
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 pt-2 border-t border-[#E6EEF8] text-xs">
          <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] px-3 py-2">
            <div className="text-[#64748B]">已盘点流程</div>
            <div className="text-base font-semibold text-[#0F2544] tabular-nums">
              {m?.totalInventory ?? 0}
              {!m?.hasAuthoritativeBaseline && (
                <span className="ml-1 text-[10px] font-normal text-[#9A3412]">非权威基准</span>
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
                showNotice('success', '已复制统一极简加载器脚本 v2.0.0');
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
            { id: 'mapping', label: '分组、模板与字段映射' },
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
              <div className="text-sm font-semibold text-[#0D306F]">流程自动发现与盘点台账</div>
              <div className="flex flex-wrap items-center gap-2">
                {canManage && (
                  <>
                    <button type="button" onClick={() => void handleDiscoverWorkflows(false)} disabled={busy !== null} className={btnPrimary}>
                      <Search className="w-3.5 h-3.5" />
                      {busy === 'discover' ? '正在发现...' : '从 E9 自动发现授权流程'}
                    </button>
                    <button type="button" onClick={() => void handleDiscoverWorkflows(true)} disabled={busy !== null} className={btnSecondary} title="强制重新拉取已发现流程的最新样单字段结构">
                      <RefreshCw className="w-3.5 h-3.5" />
                      {busy === 'discover-refresh' ? '正在刷新...' : '重新获取字段结构'}
                    </button>
                  </>
                )}
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="按流程名称/分类检索..."
                  className={`${inputCls} w-48`}
                />
                <label className="text-xs text-[#465B78] flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={driftOnly} onChange={(e) => setDriftOnly(e.target.checked)} />
                  仅看漂移
                </label>
              </div>
            </div>

            {discoverResult && (
              <div className={`rounded-lg border px-3 py-2 text-xs ${discoverResult.mode === 'external_env_required' ? 'bg-[#FFF7ED] border-[#FDBA74] text-[#9A3412]' : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'}`}>
                <strong>{discoverResult.mode === 'external_env_required' ? '外部环境待验证：' : '已连接 E9：'}</strong>
                {discoverResult.message}
              </div>
            )}

            {canManage && (
              <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#334155]">快速新增单条流程（无需编写格式文本，离线录入不标记为权威基线）</span>
                  <button
                    type="button"
                    onClick={() => setShowOfflineImport((v) => !v)}
                    className="text-[11px] text-[#21569E] hover:underline cursor-pointer"
                  >
                    {showOfflineImport ? '收起批量离线清单导入' : '展开批量离线清单导入（非权威基线）'}
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-5 gap-2 items-end text-xs">
                  <Field label="流程名称">
                    <input value={quickWfName} onChange={(e) => setQuickWfName(e.target.value)} placeholder="如 对公合同付款申请" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="业务分类">
                    <select value={quickWfCategory} onChange={(e) => setQuickWfCategory(e.target.value)} className={`${selectCls} w-full`}>
                      <option value="财务资金">财务资金</option>
                      <option value="采购管理">采购管理</option>
                      <option value="法务合同">法务合同</option>
                      <option value="人力资源">人力资源</option>
                      <option value="综合办公">综合办公</option>
                    </select>
                  </Field>
                  <Field label="流程编号（可选）">
                    <input value={quickWfId} onChange={(e) => setQuickWfId(e.target.value)} placeholder="留空自动生成" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="E9 状态">
                    <select value={quickWfStatus} onChange={(e) => setQuickWfStatus(e.target.value as 'active' | 'disabled')} className={`${selectCls} w-full`}>
                      <option value="active">启用</option>
                      <option value="disabled">已停用</option>
                    </select>
                  </Field>
                  <button type="button" onClick={() => void handleQuickAddWorkflow()} disabled={busy !== null} className={btnSecondary}>
                    <Plus className="w-3.5 h-3.5" />
                    新增流程记录
                  </button>
                </div>

                {showOfflineImport && (
                  <div className="pt-2 border-t border-[#E2E8F0] space-y-2">
                    <div className="text-[11px] text-[#64748B]">
                      离线导入仅用于试点准备与对账预览，系统严格保持「非权威基线」标记，绝不冒充实机全库总数。支持每行 CSV/TSV（流程ID,流程名称,分类,formId,isBill,状态），或直接粘贴含 <code>fields</code>/<code>nodes</code> 的完整 JSON 流程定义数组。
                    </div>
                    <textarea
                      rows={3}
                      value={manifestText}
                      onChange={(e) => setManifestText(e.target.value)}
                      className={`${inputCls} w-full font-mono text-xs`}
                    />
                    <button type="button" onClick={() => void handleImportManifest()} disabled={busy !== null} className={btnPrimary}>
                      <Upload className="w-3.5 h-3.5" />
                      校验去重并导入离线清单
                    </button>
                  </div>
                )}
              </div>
            )}

            {inventory.length === 0 ? (
              <EmptyBox title="暂无流程清单" desc="请点击「从 E9 自动发现授权流程」或通过下方快速新增/离线导入开始配置。" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                      <th className="p-2">流程名称</th>
                      <th className="p-2">分类/分组</th>
                      <th className="p-2">来源</th>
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
                        <td className="p-2">
                          <div className="font-medium text-[#0F2544]">{wf.workflowName}</div>
                          <div className="text-[10px] text-[#94A3B8]">编号 #{wf.workflowId}</div>
                        </td>
                        <td className="p-2 text-[#465B78]">{wf.categoryName || wf.groupId || '未分组'}</td>
                        <td className="p-2 text-[#64748B]">
                          <div>
                            {wf.discoverySource === 'authorized_api'
                              ? 'E9自动发现'
                              : wf.discoverySource === 'instance_observed'
                                ? '样单观察'
                                : '离线导入'}
                          </div>
                          {wf.schemaCompleteness && (
                            <div
                              title={wf.schemaCompletenessNote || ''}
                              className={`text-[10px] ${
                                wf.schemaCompleteness === 'complete_definition'
                                  ? 'text-[#065F46]'
                                  : wf.schemaCompleteness === 'sample_observed'
                                    ? 'text-[#B45309]'
                                    : 'text-[#64748B]'
                              }`}
                            >
                              {wf.schemaSource === 'authorized_definition'
                                ? '授权定义结构'
                                : wf.schemaSource === 'manifest_import'
                                  ? '导入定义结构'
                                  : wf.schemaCompleteness === 'complete_definition'
                                    ? '完整定义'
                                    : wf.schemaCompleteness === 'sample_observed'
                                      ? '样单观察结构'
                                      : '待补结构'}
                            </div>
                          )}
                        </td>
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
                        <td className="p-2 whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => requestSwitch({ targetWfId: wf.workflowId, targetTab: 'mapping', label: `切换到流程「${wf.workflowName}」` })}
                            className="text-[#21569E] hover:underline cursor-pointer"
                          >
                            配置
                          </button>
                          {canManage && wf.activeBindingStatus === 'active' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleRollbackWorkflow(wf.workflowId)}
                                className="text-[#92400E] hover:underline cursor-pointer"
                              >
                                回滚
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleStopWorkflow(wf.workflowId)}
                                className="text-[#991B1B] hover:underline cursor-pointer"
                              >
                                停用
                              </button>
                            </>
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

      {/* Tab 2: Grouping, Templates & Field Mapping */}
      {tab === 'mapping' && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-[#0D306F]">模板库与聚类建议（7 类标准业务模板 · 不盲目复制物理字段 ID）</div>
              {canManage && (
                <button type="button" onClick={() => void handleRunLegacyMigration()} disabled={busy !== null} className={btnSecondary}>
                  迁移旧版字段映射为候选草稿
                </button>
              )}
            </div>
            {groups.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {groups.map((g) => (
                  <div key={g.groupId} className="rounded-lg border border-[#DCE5F2] p-2.5 bg-[#F8FAFC] space-y-0.5 text-xs">
                    <div className="font-semibold text-[#0D306F]">{g.groupName}（{g.workflowIds.length} 条）</div>
                    <div className="text-[11px] text-[#465B78]">{g.similarityReason}</div>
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
                      <button type="button" onClick={() => void handleRollbackMigration(mig.id)} className="text-[#991B1B] hover:underline inline-flex items-center gap-1 cursor-pointer">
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
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <Field label="筛选流程">
                <input value={wfSearch} onChange={(e) => setWfSearch(e.target.value)} placeholder="按名称/分类检索" className={`${inputCls} w-full`} />
              </Field>
              <Field label="选择目标流程">
                <select
                  value={selectedWfId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const nextName = inventory.find((w) => w.workflowId === nextId)?.workflowName || nextId;
                    requestSwitch({ targetWfId: nextId, label: `切换到流程「${nextName}」` });
                  }}
                  className={`${selectCls} w-full`}
                >
                  <option value="">请选择流程</option>
                  {filteredWorkflowOptions.map((it) => (
                    <option key={it.workflowId} value={it.workflowId}>
                      {it.workflowName}（{it.categoryName || '未分类'}）
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="套用业务模板（7 类）">
                <select value={selectedTemplateId} onChange={(e) => setSelectedTemplateId(e.target.value)} className={`${selectCls} w-full`}>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}（{t.category}）</option>
                  ))}
                </select>
              </Field>
              <div className="flex items-end gap-2">
                {canManage && (
                  <button
                    type="button"
                    onClick={() => void handleApplyTemplate()}
                    disabled={busy !== null || (selectedTemplateWfIds.length === 0 && !selectedWfId)}
                    className={`${btnSecondary} w-full justify-center`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {selectedTemplateWfIds.length > 1
                      ? `批量应用模板（${selectedTemplateWfIds.length} 条）`
                      : '应用模板并推荐字段'}
                  </button>
                )}
              </div>
            </div>

            {canManage && filteredWorkflowOptions.length > 1 && (
              <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] p-2.5 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between text-[#475569]">
                  <span>批量套用模板（可选多条，不勾选则仅应用于当前选中流程）</span>
                  {selectedTemplateWfIds.length > 0 && (
                    <button type="button" onClick={() => setSelectedTemplateWfIds([])} className="text-[#21569E] hover:underline cursor-pointer">
                      清空勾选（{selectedTemplateWfIds.length}）
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                  {filteredWorkflowOptions.slice(0, 40).map((it) => {
                    const checked = selectedTemplateWfIds.includes(it.workflowId);
                    return (
                      <label
                        key={it.workflowId}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border cursor-pointer ${
                          checked ? 'bg-[#EEF4FB] border-[#21569E] text-[#0D306F]' : 'bg-white border-[#DCE5F2] text-[#475569]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedTemplateWfIds((prev) =>
                              e.target.checked ? [...prev, it.workflowId] : prev.filter((id) => id !== it.workflowId)
                            )
                          }
                        />
                        {it.workflowName}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedWorkflow && (
              <div className="flex flex-wrap items-center gap-3 text-[11px] px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[#475569]">
                <span>已自动识别表单信息（只读）：</span>
                <span className="px-2 py-0.5 rounded bg-white border border-[#DCE5F2]">表单 {selectedWorkflow.formId || '待同步'}</span>
                <span className="px-2 py-0.5 rounded bg-white border border-[#DCE5F2]">单据标识 {selectedWorkflow.isBill === '1' ? '标准表单' : selectedWorkflow.isBill || '待识别'}</span>
                <span>草稿版本：<strong>{wfDetail?.mappingAssetVersion || '未保存'}</strong></span>
                <span>线上锁定版本：<strong>{wfDetail?.mappingPublishedVersion || '未发布'}</strong></span>
                <label className="ml-auto inline-flex items-center gap-1 cursor-pointer text-[#21569E]">
                  <input type="checkbox" checked={showAdvancedFieldInput} onChange={(e) => setShowAdvancedFieldInput(e.target.checked)} />
                  高级：手动输入字段编号
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <Field label="签批意见栏（优先从节点字段选择）">
                {schemaFields.length > 0 && !showAdvancedFieldInput ? (
                  <select value={remarkFieldId} disabled={isDetailSwitching} onChange={(e) => { setRemarkFieldId(e.target.value); markMappingDirty(); }} className={`${selectCls} w-full`}>
                    <option value="remark">默认签批意见栏（remark）</option>
                    {schemaFields.map((f) => (
                      <option key={f.fieldId} value={f.fieldId}>{f.fieldLabel || f.fieldName}（{f.fieldType}）</option>
                    ))}
                  </select>
                ) : (
                  <input value={remarkFieldId} disabled={isDetailSwitching} onChange={(e) => { setRemarkFieldId(e.target.value); markMappingDirty(); }} placeholder="默认为 remark" className={`${inputCls} w-full`} />
                )}
              </Field>
              <Field label="当前单据规则模板类型">
                <select value={formKind} disabled={isDetailSwitching} onChange={(e) => { setFormKind(e.target.value as FormKind); markMappingDirty(); }} className={`${selectCls} w-full`}>
                  <option value="expense_payment">费用款项支付</option>
                  <option value="employee_expense">员工通用费用报销</option>
                  <option value="generic">通用审批 / 其他流程</option>
                </select>
              </Field>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                    <th className="p-2">业务含义</th>
                    <th className="p-2">对应 E9 表单字段</th>
                    <th className="p-2">数据来源</th>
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
                        {schemaFields.length > 0 && !showAdvancedFieldInput ? (
                          <select
                            aria-label={`${row.semanticLabel}对应字段`}
                            value={row.physicalFieldId}
                            disabled={isDetailSwitching}
                            onChange={(e) => {
                              const fid = e.target.value;
                              const meta = schemaFields.find((f) => f.fieldId === fid);
                              const next = [...mappingRows];
                              next[idx] = {
                                ...row,
                                physicalFieldId: fid,
                                source: meta?.isDetail ? 'wfform_detail' : row.source,
                                tableMark: meta?.tableMark || row.tableMark,
                              };
                              setMappingRows(next);
                              markMappingDirty();
                            }}
                            className={`${selectCls} min-w-[180px]`}
                          >
                            <option value="">-- 请下拉选择表单字段 --</option>
                            {row.semanticKey === 'title' && <option value="requestname">单据标题（系统默认）</option>}
                            {schemaFields.map((f) => {
                              const typeLabel = f.fieldType === 'currency' ? '金额' : f.fieldType === 'attachment' ? '附件' : f.fieldType === 'select' ? '下拉选择' : f.fieldType === 'date' ? '日期' : f.fieldType === 'boolean' ? '是/否' : '文本';
                              return (
                                <option key={f.fieldId} value={f.fieldId}>
                                  {f.fieldLabel || f.fieldName}（{f.isDetail ? '明细' : '主表'} · {typeLabel}）
                                </option>
                              );
                            })}
                          </select>
                        ) : (
                          <input
                            aria-label={`${row.semanticLabel}对应字段`}
                            value={row.physicalFieldId}
                            disabled={isDetailSwitching}
                            onChange={(e) => {
                              const next = [...mappingRows];
                              next[idx] = { ...row, physicalFieldId: e.target.value };
                              setMappingRows(next);
                              markMappingDirty();
                            }}
                            placeholder={schemaFields.length === 0 ? '未同步字段结构，点选或填写' : '字段编号'}
                            className={`${inputCls} w-44 font-mono text-xs`}
                          />
                        )}
                      </td>
                      <td className="p-2">
                        <select
                          value={row.source}
                          disabled={isDetailSwitching}
                          onChange={(e) => {
                            const next = [...mappingRows];
                            next[idx] = { ...row, source: e.target.value as E9FieldMappingEntry['source'] };
                            setMappingRows(next);
                            markMappingDirty();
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
                            aria-label={`${row.semanticLabel}单位`}
                            value={row.unit || 'unknown'}
                            disabled={isDetailSwitching}
                            onChange={(e) => {
                              const next = [...mappingRows];
                              next[idx] = { ...row, unit: e.target.value as E9AmountUnit | 'unknown' };
                              setMappingRows(next);
                              markMappingDirty();
                            }}
                            className={selectCls}
                          >
                            <option value="yuan">元</option>
                            <option value="wan">万元</option>
                            <option value="unknown">未明确（阻断）</option>
                          </select>
                        ) : (
                          <span className="text-[#94A3B8]">-</span>
                        )}
                      </td>
                      <td className="p-2">
                        <select
                          value={row.visibility}
                          disabled={isDetailSwitching}
                          onChange={(e) => {
                            const next = [...mappingRows];
                            next[idx] = { ...row, visibility: e.target.value as E9FieldMappingEntry['visibility'] };
                            setMappingRows(next);
                            markMappingDirty();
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
              <div className="flex flex-wrap items-center justify-end gap-2">
                {mappingDirty && (
                  <span className="mr-auto px-2 py-0.5 rounded bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11px] font-medium">
                    有未保存修改（后台刷新不会覆盖当前编辑）
                  </span>
                )}
                {isDetailSwitching && (
                  <span className="mr-auto text-[11px] text-[#465B78]">正在加载所选流程配置...</span>
                )}
                <button
                  type="button"
                  disabled={busy !== null || isDetailSwitching}
                  onClick={() => {
                    if (wfDetail?.fieldCandidates?.candidates?.length) {
                      setMappingRows(wfDetail.fieldCandidates.candidates.filter((c) => c.required || Boolean(c.physicalFieldId)));
                      markMappingDirty();
                      showNotice('success', '已按字段中文语义自动推荐映射，请核对后保存');
                    }
                  }}
                  className={btnSecondary}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  智能推荐映射
                </button>
                <button type="button" onClick={() => void handleSaveMapping()} disabled={busy !== null || isDetailSwitching} className={btnPrimary}>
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
                <p className="text-xs text-[#465B78]">
                  编辑已发布流程的规则时，系统会自动基于线上版本创建新草稿版本，发布前绝不影响线上正在审批的单据。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  aria-label="规则目标流程"
                  value={selectedWfId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const nextName = inventory.find((w) => w.workflowId === nextId)?.workflowName || nextId;
                    requestSwitch({ targetWfId: nextId, label: `切换到流程「${nextName}」` });
                  }}
                  className={selectCls}
                >
                  <option value="">选择流程</option>
                  {inventory.map((it) => (
                    <option key={it.workflowId} value={it.workflowId}>{it.workflowName}</option>
                  ))}
                </select>
                {canManage && (
                  <>
                    {rulesDirty && (
                      <span className="px-2 py-0.5 rounded bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[11px] font-medium">
                        有未保存修改
                      </span>
                    )}
                    <button type="button" onClick={() => void handleSaveRules()} disabled={busy !== null || isDetailSwitching} className={btnPrimary}>
                      保存规则包草稿
                    </button>
                  </>
                )}
              </div>
            </div>

            {wfDetail && (
              <div className="flex flex-wrap items-center gap-3 text-[11px] px-3 py-2 rounded-lg bg-[#F4F7FB] border border-[#DCE5F2] text-[#1E3A5F]">
                <span>规则草稿版本：<strong>{wfDetail.ruleAssetVersion || '未保存'}</strong></span>
                <span>线上规则锁定版本：<strong>{wfDetail.rulePublishedVersion || '未发布'}</strong></span>
                <span>流程生效版本：<strong>{wfDetail.activeBinding?.processVersion || '未生效'}</strong></span>
                {wfDetail.rulePublishedVersion && wfDetail.ruleAssetVersion !== wfDetail.rulePublishedVersion && (
                  <span className="px-2 py-0.5 rounded bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] font-medium">
                    存在未发布草稿，不影响线上
                  </span>
                )}
              </div>
            )}

            <div className="space-y-2">
              {rules.map((r, idx) => (
                <div key={r.ruleCode} className="rounded-lg border border-[#DCE5F2] p-3 flex flex-wrap items-center justify-between gap-2 bg-white text-xs">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0F2544]">
                      {r.immutable ? <ShieldAlert className="w-3.5 h-3.5 text-[#991B1B]" /> : <ShieldCheck className="w-3.5 h-3.5 text-[#21569E]" />}
                      <span>{r.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[10px]">
                        {r.layer === 'hard_guardrail' ? '硬性护栏（不可改）' : r.layer === 'workflow_node' ? '流程节点规则' : '全局兜底'}
                      </span>
                      {r.policyRef && (
                        <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10px]">
                          依据：{r.policyRef}
                        </span>
                      )}
                    </div>
                    {r.conditionField && r.operator && (
                      <div className="text-[11px] text-[#465B78]">
                        条件：{BUSINESS_FIELDS.find((f) => f.value === r.conditionField)?.label || r.conditionField} {RULE_OPERATORS.find((o) => o.value === r.operator)?.label || r.operator} {r.expectedValue !== undefined ? String(r.expectedValue) : ''}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' && (
                      <>
                        <select
                          aria-label="阈值比较方式"
                          value={r.operator || 'gt'}
                          disabled={isDetailSwitching}
                          onChange={(e) => {
                            const next = [...rules];
                            next[idx] = { ...r, operator: e.target.value as E9StructuredRuleItem['operator'] };
                            setRules(next);
                            markRulesDirty();
                          }}
                          className={selectCls}
                        >
                          <option value="gt">大于(&gt;)</option>
                          <option value="gte">大于等于(&ge;)</option>
                        </select>
                        <label className="inline-flex items-center gap-1">
                          阈值(元)：
                          <input
                            aria-label="审批阈值(元)"
                            type="number"
                            disabled={isDetailSwitching}
                            value={Number(r.params?.threshold ?? 50000)}
                            onChange={(e) => {
                              const next = [...rules];
                              next[idx] = { ...r, params: { ...(r.params || {}), threshold: Number(e.target.value) || 0 } };
                              setRules(next);
                              markRulesDirty();
                            }}
                            className={`${inputCls} w-28`}
                          />
                        </label>
                        <input
                          aria-label="阈值制度依据"
                          value={r.policyRef || ''}
                          disabled={isDetailSwitching}
                          onChange={(e) => {
                            const next = [...rules];
                            next[idx] = { ...r, policyRef: e.target.value };
                            setRules(next);
                            markRulesDirty();
                          }}
                          placeholder="制度依据"
                          className={`${inputCls} w-32`}
                        />
                      </>
                    )}
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={r.immutable ? true : r.enabled}
                        disabled={r.immutable || isDetailSwitching}
                        onChange={(e) => {
                          const next = [...rules];
                          next[idx] = { ...r, enabled: e.target.checked };
                          setRules(next);
                          markRulesDirty();
                        }}
                      />
                      启用
                    </label>
                    {!r.immutable && r.sourceOrigin === 'consultant' && r.ruleCode !== 'PARAM_APPROVAL_THRESHOLD' && (
                      <button
                        type="button"
                        aria-label={`删除规则${r.name}`}
                        disabled={isDetailSwitching}
                        onClick={() => {
                          setRules((prev) => prev.filter((item) => item.ruleCode !== r.ruleCode));
                          markRulesDirty();
                        }}
                        className="p-1 text-[#991B1B] hover:bg-red-50 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {canManage && (
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2 text-xs">
                <div className="font-semibold text-[#0D306F]">零代码新增自定义业务规则（禁用脚本表达式）</div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                  <Field label="规则名称">
                    <input value={newRuleName} onChange={(e) => setNewRuleName(e.target.value)} placeholder="如 超额需法务会签" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="业务字段">
                    <select value={newRuleField} onChange={(e) => setNewRuleField(e.target.value)} className={`${selectCls} w-full`}>
                      {BUSINESS_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                    </select>
                  </Field>
                  <Field label="比较条件">
                    <select value={newRuleOp} onChange={(e) => setNewRuleOp(e.target.value as NonNullable<E9StructuredRuleItem['operator']>)} className={`${selectCls} w-full`}>
                      {RULE_OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </Field>
                  <Field label="比较值">
                    <input value={newRuleVal} onChange={(e) => setNewRuleVal(e.target.value)} disabled={!RULE_OPERATORS.find((o) => o.value === newRuleOp)?.needsValue} className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="命中动作">
                    <select value={newRuleAction} onChange={(e) => setNewRuleAction(e.target.value as NonNullable<E9StructuredRuleItem['action']>)} className={`${selectCls} w-full`}>
                      <option value="block">阻断并标记待补项</option>
                      <option value="must_review">强制人工亲审</option>
                      <option value="warn">关注提醒</option>
                      <option value="pass_note">说明并放行</option>
                    </select>
                  </Field>
                  <Field label="规则层级">
                    <select value={newRuleLayer} onChange={(e) => setNewRuleLayer(e.target.value as NonNullable<E9StructuredRuleItem['layer']>)} className={`${selectCls} w-full`}>
                      <option value="workflow_node">流程节点规则</option>
                      <option value="global_fallback">全局兜底</option>
                    </select>
                  </Field>
                  <Field label="制度依据（Policy Ref）">
                    <input value={newRulePolicyRef} onChange={(e) => setNewRulePolicyRef(e.target.value)} placeholder="如 财务管理制度第3章" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="适用节点（可选）">
                    <select value={newRuleNodeId} onChange={(e) => setNewRuleNodeId(e.target.value)} className={`${selectCls} w-full`}>
                      <option value="">全部节点</option>
                      {schemaNodes.map((n) => <option key={n.nodeId} value={n.nodeId}>{n.nodeName || n.nodeId}</option>)}
                    </select>
                  </Field>
                </div>
                <button type="button" onClick={handleAddCustomRule} className={btnSecondary}>
                  <Plus className="w-3.5 h-3.5" />
                  添加到规则清单
                </button>
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="text-sm font-semibold text-[#0D306F]">无副作用模拟试跑（绝不写入正式台账 / ROI / 通知 / OA）</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              <Field label="试跑版本目标">
                <select value={dryTargetMode} onChange={(e) => setDryTargetMode(e.target.value as 'candidate' | 'active')} className={`${selectCls} w-full`}>
                  <option value="candidate">试跑候选草稿</option>
                  <option value="active">试跑线上生效锁定版本</option>
                </select>
              </Field>
              <Field label="试跑模式">
                <select value={dryMode} onChange={(e) => setDryMode(e.target.value as 'synthetic' | 'masked_replay' | 'live_e9_readonly')} className={`${selectCls} w-full`}>
                  <option value="synthetic">合成样本</option>
                  <option value="masked_replay">脱敏回放</option>
                  <option value="live_e9_readonly">实机只读抽样（需 E9 凭据）</option>
                </select>
              </Field>
              {dryMode === 'live_e9_readonly' ? (
                <Field label="E9 真实流程单号">
                  <input value={dryRequestId} onChange={(e) => setDryRequestId(e.target.value)} placeholder="如 90001" className={`${inputCls} w-full`} />
                </Field>
              ) : (
                <>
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
                    <select
                      aria-label="试跑是否有合同"
                      value={dryHasContract}
                      onChange={(e) => setDryHasContract(e.target.value as 'yes' | 'no' | 'unknown')}
                      className={`${selectCls} w-full`}
                    >
                      <option value="yes">有合同</option>
                      <option value="no">无合同</option>
                      <option value="unknown">未知（未提供）</option>
                    </select>
                  </Field>
                  <Field label="合同总额(元)">
                    <input value={dryContractAmt} onChange={(e) => setDryContractAmt(e.target.value)} disabled={dryHasContract !== 'yes'} className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="历史已付(元，留空=缺失)">
                    <input value={dryHistPaid} onChange={(e) => setDryHistPaid(e.target.value)} disabled={dryHasContract !== 'yes'} placeholder="留空触发未核验" className={`${inputCls} w-full`} />
                  </Field>
                </>
              )}
            </div>
            {dryMode === 'live_e9_readonly' && (
              <div className="rounded-lg border border-[#BAE6FD] bg-[#F0F9FF] px-3 py-2 text-[11px] text-[#0369A1]">
                实机只读抽样严格采用泛微 E9 返回的真实单据字段值，界面不提交也不会用手工示例数据覆盖实机结果。
              </div>
            )}
            <button type="button" onClick={() => void handleDryRun()} disabled={busy !== null} className={btnPrimary}>
              <Play className="w-3.5 h-3.5" />
              运行只读试跑
            </button>

            {dryResult && (
              <div className="rounded-lg border border-[#C6D8EE] bg-[#F8FAFC] p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#0D306F]">
                    试跑结论：{dryResult.overallStatus === 'pass' ? '通过' : dryResult.overallStatus === 'unverified' ? '未核验' : '需人工复核'}
                    （LLM：{dryResult.llmStatus === 'unverified_not_configured' ? '未配置大模型（确定性规则正常运行）' : dryResult.llmStatus}）
                  </div>
                  <span className="text-[#065F46] font-medium">台账隔离：未写入正式台账</span>
                </div>

                {/* Amount Unit Reconciliation Breakdown */}
                {dryResult.amountReconciliation && Object.keys(dryResult.amountReconciliation).length > 0 && (
                  <div className="rounded border border-[#DCE5F2] bg-white px-2.5 py-2 space-y-1 text-[11px]">
                    <div className="font-semibold text-[#0F2544]">金额口径与换算核对</div>
                    {Object.values(dryResult.amountReconciliation).map((item) => (
                      <div key={item.fieldKey} className="flex flex-wrap items-center justify-between gap-2 text-[#334155]">
                        <span>{item.explanation}</span>
                        <span className={item.warning ? 'text-[#991B1B] font-medium' : 'text-[#065F46] font-medium'}>
                          {item.normalizedYuan !== null ? `规范化：${item.normalizedYuan.toFixed(2)} 元` : '未解析'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Contract Cumulative Reconciliation Breakdown */}
                {dryResult.contractReconciliation && (
                  <div className="rounded border border-[#DCE5F2] bg-white px-2.5 py-2 space-y-1 text-[11px]">
                    <div className="font-semibold text-[#0F2544]">合同累计付款勾稽核对</div>
                    <div className="text-[#334155]">{dryResult.contractReconciliation.explanation}</div>
                    {dryResult.contractReconciliation.hasContract === true && dryResult.contractReconciliation.cumulativeYuan !== null && (
                      <div className="flex flex-wrap gap-4 text-[#465B78]">
                        <span>合同总额：<strong>{dryResult.contractReconciliation.contractAmountYuan?.toFixed(2)} 元</strong></span>
                        <span>历史已付：<strong>{dryResult.contractReconciliation.historicalPaidYuan?.toFixed(2)} 元</strong></span>
                        <span>本次付款：<strong>{dryResult.contractReconciliation.currentPaymentYuan?.toFixed(2)} 元</strong></span>
                        <span>累计付款：<strong>{dryResult.contractReconciliation.cumulativeYuan?.toFixed(2)} 元</strong></span>
                        {dryResult.contractReconciliation.exceededYuan && dryResult.contractReconciliation.exceededYuan > 0 ? (
                          <span className="text-[#991B1B] font-semibold">超付：{dryResult.contractReconciliation.exceededYuan.toFixed(2)} 元</span>
                        ) : (
                          <span className="text-[#065F46]">剩余额度：<strong>{dryResult.contractReconciliation.remainingAfterYuan?.toFixed(2)} 元</strong></span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Production Data Readiness Warning */}
                {dryResult.productionDataReadiness && !dryResult.productionDataReadiness.ready && (
                  <div className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-2 space-y-1 text-[11px] text-[#92400E]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">模拟逻辑已验证，但正式表单数据来源尚未就绪</span>
                      <button type="button" onClick={() => setTab('mapping')} className="underline font-medium cursor-pointer">
                        前往补齐字段映射
                      </button>
                    </div>
                    <ul className="list-disc list-inside space-y-0.5">
                      {dryResult.productionDataReadiness.missingSources.map((ms) => (
                        <li key={ms.semanticKey}>{ms.label}：{ms.reason}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#465B78]">
                  <span>服务端解析节点：{dryResult.resolvedNodeId || '未返回（按 Fail-Closed 受限处理）'}</span>
                  {dryResult.strippedHiddenFields && dryResult.strippedHiddenFields.length > 0 && (
                    <span className="text-[#B45309] font-medium">
                      已拦截隐藏字段：{dryResult.strippedHiddenFields.join(', ')}
                    </span>
                  )}
                  {dryResult.nodePermissionConfirmed === false && (
                    <span className="text-[#991B1B] font-medium">节点权限未确认，受限字段已禁止读取</span>
                  )}
                </div>
                <div className="space-y-1">
                  {dryResult.findings.map((f) => {
                    const diffRow = dryResult.diff.ruleChanges.find((rc) => rc.code === f.code);
                    return (
                      <div key={f.code} className="flex items-start justify-between gap-2 rounded bg-white border border-[#E2E8F0] px-2.5 py-1.5">
                        <div className="space-y-0.5">
                          <div>
                            <span className="font-medium text-[#0F2544]">{f.label}</span>
                            <span className="ml-2 text-[#465B78]">{f.detail}</span>
                          </div>
                          {diffRow?.liveStatus && (
                            <div className="text-[10px] text-[#64748B]">
                              候选结果：{STATUS_LABEL[diffRow.candidateStatus] || diffRow.candidateStatus} · 线上生效结果：{STATUS_LABEL[diffRow.liveStatus] || diffRow.liveStatus}
                            </div>
                          )}
                        </div>
                        <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] ${STATUS_BADGE[f.status] || STATUS_BADGE.unverified}`}>
                          {STATUS_LABEL[f.status] || f.status}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Save current sample as acceptance case */}
            {canManage && dryMode !== 'live_e9_readonly' && (
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2 text-xs">
                <div className="font-semibold text-[#0D306F]">将当前试跑样本保存为必测验收用例</div>
                <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
                  <Field label="用例名称">
                    <input value={caseName} onChange={(e) => setCaseName(e.target.value)} placeholder="如 合同超付校验" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="预期金额(元)">
                    <input value={caseExpectedAmt} onChange={(e) => setCaseExpectedAmt(e.target.value)} placeholder="如 30000" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="预期整体结论">
                    <select value={caseExpectedStatus} onChange={(e) => setCaseExpectedStatus(e.target.value as '' | 'pass' | 'needs_action' | 'unverified')} className={`${selectCls} w-full`}>
                      <option value="">不限定</option>
                      <option value="pass">通过</option>
                      <option value="needs_action">需人工复核</option>
                      <option value="unverified">未核验</option>
                    </select>
                  </Field>
                  <Field label="预期合同结论">
                    <select value={caseExpectedContractStatus} onChange={(e) => setCaseExpectedContractStatus(e.target.value as '' | 'pass' | 'warning' | 'unverified')} className={`${selectCls} w-full`}>
                      <option value="">不限定</option>
                      <option value="pass">通过</option>
                      <option value="warning">超付预警</option>
                      <option value="unverified">未核验</option>
                    </select>
                  </Field>
                  <Field label="预期超付(元)">
                    <input value={caseExpectedExceeded} onChange={(e) => setCaseExpectedExceeded(e.target.value)} placeholder="如 20000" className={`${inputCls} w-full`} />
                  </Field>
                  <Field label="预期触发规则">
                    <select value={caseExpectedHitRule} onChange={(e) => setCaseExpectedHitRule(e.target.value)} className={`${selectCls} w-full`}>
                      <option value="">不限定</option>
                      <option value="PARAM_APPROVAL_THRESHOLD">审批阈值预警</option>
                      <option value="PAY_CONTRACT_CAP">合同累计超付</option>
                      <option value="PAY_TYPE_INVOICE">含票付款核验</option>
                    </select>
                  </Field>
                </div>
                <button type="button" onClick={() => void handleSaveSampleAsCase()} disabled={busy !== null} className={btnSecondary}>
                  <Plus className="w-3.5 h-3.5" />
                  保存为必测验收用例
                </button>
              </div>
            )}

            {dryRuns.length > 0 && (
              <div className="text-[11px] text-[#64748B]">历史试跑记录共 {dryRuns.length} 条（均与正式台账隔离存储）。</div>
            )}
          </Card>

          {/* Release Quality Gate Card */}
          <div data-testid="e9-release-gate-card">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[#0D306F]">发布前业务验收门禁（服务端强校验 · 刷新不丢失）</span>
                  {hasUnsavedChanges ? (
                    <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]">
                      存在未保存修改（{dirtyLabels}），待保存重验
                    </span>
                  ) : latestValidation && !validationStale && latestValidation.overallGateStatus === 'passed' ? (
                    <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]">
                      通过 · 可冻结发布
                    </span>
                  ) : validationStale && latestValidation ? (
                    <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]">
                      配置已变更，需重跑
                    </span>
                  ) : latestValidation ? (
                    <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]">
                      已阻断，禁止发布
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded border text-[11px] font-semibold bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]">
                      尚未运行验收
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#465B78]">
                  <span>必测用例：{acceptanceCases.filter((c) => c.required && c.enabled).length} 条</span>
                  {latestValidation && (
                    <span>最近结果：{latestValidation.passedCases}/{latestValidation.totalCases} 通过（失败 {latestValidation.failedCases}）{hasUnsavedChanges ? '（基于上次已保存版本）' : ''}</span>
                  )}
                  <span>
                    正式数据来源：
                    {prodReadiness?.ready ? (
                      <strong className="text-[#065F46]">已就绪</strong>
                    ) : (
                      <strong className="text-[#991B1B]">缺失 {prodReadiness?.missingSources.filter((m) => m.blocking).length || 0} 项</strong>
                    )}
                  </span>
                </div>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {ruleCoverage && !ruleCoverage.complete && (
                    <button type="button" onClick={() => void handleFillMissingCases()} disabled={busy !== null} className={btnSecondary}>
                      <Plus className="w-3.5 h-3.5" />
                      一键补齐缺失用例
                    </button>
                  )}
                  <button type="button" onClick={() => void handleGenerateCases()} disabled={busy !== null} className={btnSecondary}>
                    <Sparkles className="w-3.5 h-3.5" />
                    一键生成规则边界用例
                  </button>
                  <button type="button" onClick={() => void handleRunValidation()} disabled={busy !== null || hasUnsavedChanges} className={btnPrimary}>
                    <Play className="w-3.5 h-3.5" />
                    运行全部必测验收
                  </button>
                </div>
              )}
            </div>

            {hasUnsavedChanges && (
              <div
                data-testid="e9-gate-unsaved-warning"
                className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E] flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  当前流程（{selectedWorkflow?.workflowName || selectedWfId}）存在未保存的 <strong>{dirtyLabels}</strong> 修改。为避免误验或误发旧版本，已暂停验收与冻结；请先保存最新草稿后再重新验收。
                </span>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {mappingDirty && (
                    <button type="button" onClick={() => setTab('mapping')} className="underline font-semibold cursor-pointer">
                      前往保存字段映射
                    </button>
                  )}
                  {rulesDirty && (
                    <button type="button" onClick={() => void handleSaveRules()} disabled={busy !== null} className="underline font-semibold cursor-pointer">
                      保存规则包草稿
                    </button>
                  )}
                </div>
              </div>
            )}

            {ruleCoverage && (
              <div
                data-testid="e9-rule-coverage-panel"
                className={`rounded border px-3 py-2 text-xs space-y-1.5 ${
                  ruleCoverage.complete
                    ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                    : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                  <span>
                    规则语义覆盖状态：
                    {ruleCoverage.complete ? '全部已启用规则覆盖完整' : `尚缺 ${ruleCoverage.missingScenarios.length} 项必测场景`}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {ruleCoverage.rules.map((rc) => (
                      <span
                        key={rc.ruleCode}
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                          rc.status === 'covered'
                            ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]'
                            : rc.status === 'not_derivable'
                              ? 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]'
                              : 'bg-white text-[#92400E] border-[#FDE68A]'
                        }`}
                      >
                        {rc.ruleName}：{rc.status === 'covered' ? '已覆盖' : rc.status === 'not_derivable' ? '不可自动推导' : `缺 ${rc.missingScenarios.length} 项`}
                      </span>
                    ))}
                  </div>
                </div>
                {!ruleCoverage.complete && (
                  <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                    {ruleCoverage.missingScenarios.slice(0, 8).map((ms) => (
                      <li key={`${ms.ruleCode}-${ms.scenarioKey}`}>
                        <span className="font-medium">{ms.label}</span>：{ms.reason}
                      </li>
                    ))}
                    {ruleCoverage.missingScenarios.length > 8 && (
                      <li>其余 {ruleCoverage.missingScenarios.length - 8} 项场景请点击「一键补齐缺失用例」查看。</li>
                    )}
                  </ul>
                )}
              </div>
            )}

            {prodReadiness && !prodReadiness.ready && (
              <div className="rounded border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B] space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                  <span>正式数据来源缺失（阻断发布）</span>
                  <button type="button" onClick={() => setTab('mapping')} className="underline cursor-pointer">
                    检查字段映射
                  </button>
                </div>
                {prodReadiness.missingSources.map((ms) => (
                  <div key={ms.semanticKey}>{ms.label}：{ms.reason}</div>
                ))}
              </div>
            )}

            {latestValidation && latestValidation.blockingReasons.length > 0 && !validationStale && (
              <div className="rounded border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B] space-y-0.5">
                <div className="font-semibold">阻断原因</div>
                {latestValidation.blockingReasons.map((reason, i) => (
                  <div key={i}>• {reason}</div>
                ))}
              </div>
            )}

            {acceptanceCases.length === 0 ? (
              <EmptyBox title="暂无业务验收用例" desc="点击「一键生成规则边界用例」或保存当前试跑样本为必测用例，通过后方可冻结发布。" />
            ) : (
              <div className="space-y-2">
                {acceptanceCases.map((c) => {
                  const res = latestValidation?.results.find((r) => r.caseId === c.id);
                  const isEditing = editingCaseId === c.id;
                  return (
                    <div key={c.id} className="rounded-lg border border-[#DCE5F2] bg-white p-2.5 text-xs space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0F2544]">
                          <span>{c.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[#475569] text-[10px]">
                            {c.origin === 'auto_template' ? '规则边界自动生成' : '顾问自定义'}
                          </span>
                          {c.required && (
                            <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] text-[#1D4ED8] text-[10px]">必测</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {res && !validationStale && (
                            <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${res.passed ? STATUS_BADGE.pass : STATUS_BADGE.fail}`}>
                              {res.passed ? '通过' : '未通过'}
                            </span>
                          )}
                          {canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => (isEditing ? setEditingCaseId(null) : handleStartEditCase(c))}
                                className="text-[11px] text-[#21569E] underline cursor-pointer"
                              >
                                {isEditing ? '取消' : '编辑预期'}
                              </button>
                              <button
                                type="button"
                                aria-label={`删除用例${c.name}`}
                                onClick={() => void handleDeleteCase(c.id)}
                                className="p-1 text-[#991B1B] hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {res && (
                        <div className="text-[11px] text-[#465B78] space-y-0.5">
                          <div>预期：{res.expectedSummary}</div>
                          <div>实际：{res.actualSummary}</div>
                          {!res.passed && res.mismatches.length > 0 && (
                            <div className="text-[#991B1B] flex flex-wrap items-center gap-2">
                              <span>差异：{res.mismatches.join('；')}</span>
                              {res.fixTarget === 'mapping' && (
                                <button type="button" onClick={() => setTab('mapping')} className="underline font-medium cursor-pointer">
                                  检查金额/字段映射
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      {isEditing && (
                        <div className="rounded border border-[#C6D8EE] bg-[#F8FAFC] p-2 grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
                          <Field label="预期金额(元)">
                            <input aria-label="编辑预期金额" value={editCaseExpectedAmt} onChange={(e) => setEditCaseExpectedAmt(e.target.value)} className={`${inputCls} w-full`} />
                          </Field>
                          <Field label="预期整体结论">
                            <select value={editCaseExpectedStatus} onChange={(e) => setEditCaseExpectedStatus(e.target.value as '' | 'pass' | 'needs_action' | 'unverified')} className={`${selectCls} w-full`}>
                              <option value="">不限定</option>
                              <option value="pass">通过</option>
                              <option value="needs_action">需人工复核</option>
                              <option value="unverified">未核验</option>
                            </select>
                          </Field>
                          <Field label="预期合同结论">
                            <select value={editCaseExpectedContractStatus} onChange={(e) => setEditCaseExpectedContractStatus(e.target.value as '' | 'pass' | 'warning' | 'unverified')} className={`${selectCls} w-full`}>
                              <option value="">不限定</option>
                              <option value="pass">通过</option>
                              <option value="warning">超付预警</option>
                              <option value="unverified">未核验</option>
                            </select>
                          </Field>
                          <Field label="预期超付(元)">
                            <input value={editCaseExpectedExceeded} onChange={(e) => setEditCaseExpectedExceeded(e.target.value)} className={`${inputCls} w-full`} />
                          </Field>
                          <button type="button" onClick={() => void handleUpdateCase(c.id)} disabled={busy !== null} className={btnPrimary}>
                            保存修改
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
          </div>
        </div>
      )}

      {/* Tab 4: Batches & Gray Release */}
      {tab === 'batches' && (
        <div className="space-y-4">
          {canManage && (
            <Card className="p-4 space-y-3">
              <div className="text-sm font-semibold text-[#0D306F]">新建并冻结发布批次（原子事务 · 幂等重试 · 并发防覆盖）</div>
              <Field label="批次名称">
                <input value={batchName} onChange={(e) => setBatchName(e.target.value)} className={`${inputCls} w-full max-w-md`} />
              </Field>

              <div className="space-y-1.5 text-xs">
                <div className="font-medium text-[#334155]">勾选本次发布流程</div>
                <div className="flex flex-wrap gap-2">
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
                        {wf.workflowName}（{wf.activeBindingStatus === 'active' && wf.activeVersion
                          ? `线上 ${wf.activeVersion}`
                          : wf.activeBindingStatus === 'stopped' || wf.activeBindingStatus === 'disabled'
                            ? '已停用/回滚'
                            : wf.activeVersion
                              ? `历史 ${wf.activeVersion}`
                              : '未发布'}）
                        {hasUnsavedChanges && wf.workflowId === selectedWfId && (
                          <span className="ml-1.5 text-[#92400E] font-semibold">· 有未保存修改</span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-[#E2E8F0] p-2.5 space-y-1.5">
                  <div className="font-medium text-[#334155]">灰度人员范围（不勾选 = 全员）</div>
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {orgDir.users.map((u) => {
                      const checked = selectedGrayUserIds.includes(u.id);
                      return (
                        <label key={u.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#F8FAFC] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedGrayUserIds(e.target.checked
                                ? [...selectedGrayUserIds, u.id]
                                : selectedGrayUserIds.filter((id) => id !== u.id));
                            }}
                          />
                          <span className="font-medium text-[#0F2544]">{u.name}</span>
                          <span className="text-[#64748B]">{u.title || u.email}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className="rounded-lg border border-[#E2E8F0] p-2.5 space-y-1.5">
                  <div className="font-medium text-[#334155]">灰度部门范围（不勾选 = 全部门）</div>
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {orgDir.departments.map((d) => {
                      const checked = selectedGrayDeptIds.includes(d.id);
                      return (
                        <label key={d.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-[#F8FAFC] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedGrayDeptIds(e.target.checked
                                ? [...selectedGrayDeptIds, d.id]
                                : selectedGrayDeptIds.filter((id) => id !== d.id));
                            }}
                          />
                          <span className="font-medium text-[#0F2544]">{d.name}</span>
                          <span className="text-[#64748B]">{d.code}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              {freezeBlockedByUnsaved && (
                <div
                  data-testid="e9-freeze-unsaved-warning"
                  className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E] flex flex-wrap items-center justify-between gap-2"
                >
                  <span>
                    已阻止直接冻结：流程 <strong>{selectedWorkflow?.workflowName || selectedWfId}</strong> 存在未保存的 <strong>{dirtyLabels}</strong> 修改，请先保存草稿并重新运行验收，避免误将旧版本发布生效。
                  </span>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {mappingDirty && (
                      <button type="button" onClick={() => setTab('mapping')} className="underline font-semibold cursor-pointer">
                        前往保存字段映射
                      </button>
                    )}
                    {rulesDirty && (
                      <button type="button" onClick={() => setTab('rules')} className="underline font-semibold cursor-pointer">
                        前往保存规则
                      </button>
                    )}
                  </div>
                </div>
              )}

              <button type="button" onClick={() => void handleFreezeBatch()} disabled={busy !== null || freezeBlockedByUnsaved} className={btnPrimary}>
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
                {batches.map((bt) => {
                  const isLegacyBlockedFrozen = bt.status === 'frozen' && bt.validationSummary.blocked > 0;
                  const staleMessage = bt.status === 'frozen' && !isLegacyBlockedFrozen
                    ? (staleBatchErrors[bt.id] || (bt.isStale ? (bt.staleReason || '过期批次冲突：配置或线上版本自冻结以来已发生变化，请重新验证并重新冻结。') : ''))
                    : '';
                  const isStaleFrozen = Boolean(staleMessage);
                  const publishBlockedByUnsaved =
                    bt.status === 'frozen' &&
                    bt.validationSummary.blocked === 0 &&
                    hasUnsavedChanges &&
                    Boolean(selectedWfId) &&
                    bt.targetWorkflowIds.includes(selectedWfId);
                  const publishDisabled = busy !== null || publishBlockedByUnsaved || isStaleFrozen;
                  const recheckWfId = bt.staleWorkflowIds?.[0] || bt.targetWorkflowIds[0] || selectedWfId;
                  return (
                    <div
                      key={bt.id}
                      data-testid={`e9-batch-card-${bt.id}`}
                      className={`rounded-lg border p-3 space-y-2 text-xs ${
                        isLegacyBlockedFrozen || isStaleFrozen
                          ? 'border-[#FECACA] bg-[#FEF2F2]/60'
                          : publishBlockedByUnsaved
                            ? 'border-[#FDE68A] bg-[#FFFBEB]/60'
                            : 'border-[#DCE5F2] bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0F2544]">
                            <span>{bt.batchName}（{bt.id}）</span>
                            {isLegacyBlockedFrozen && (
                              <span className="px-2 py-0.5 rounded border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] text-[10px]">
                                历史异常冻结（已阻断，禁止发布）
                              </span>
                            )}
                            {isStaleFrozen && (
                              <span
                                data-testid="e9-batch-stale-badge"
                                className="px-2 py-0.5 rounded border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] text-[10px]"
                              >
                                已过期，需重新验收
                              </span>
                            )}
                            {publishBlockedByUnsaved && !isStaleFrozen && (
                              <span className="px-2 py-0.5 rounded border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] text-[10px]">
                                包含未保存修改 · 禁止发布旧版本
                              </span>
                            )}
                          </div>
                          <div className="text-[#465B78]">
                            状态：
                            {isLegacyBlockedFrozen
                              ? '异常冻结（已失效/不可发布）'
                              : isStaleFrozen
                                ? '已过期，需重新验收'
                                : (STATUS_LABEL[bt.status] || bt.status)}{' '}
                            · 流程数：{bt.targetWorkflowIds.length} · 通过：{bt.validationSummary.passed} · 阻断：{bt.validationSummary.blocked}
                          </div>
                          {bt.failureReason && (
                            <div className="text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded px-2 py-1 mt-1">
                              阻断原因：{bt.failureReason}
                            </div>
                          )}
                          {isStaleFrozen && staleMessage && (
                            <div
                              data-testid="e9-batch-stale-reason"
                              className="text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded px-2 py-1 mt-1"
                            >
                              {staleMessage}
                            </div>
                          )}
                        </div>
                        {canManage && (
                          <div className="flex items-center gap-2">
                            {(isLegacyBlockedFrozen || isStaleFrozen) && (
                              <button
                                type="button"
                                data-testid="e9-batch-recheck-btn"
                                onClick={() => {
                                  const targetName = inventory.find((w) => w.workflowId === recheckWfId)?.workflowName || recheckWfId;
                                  requestSwitch({
                                    targetWfId: recheckWfId,
                                    targetTab: 'rules',
                                    label: `切换到流程「${targetName}」`,
                                  });
                                }}
                                className={btnSecondary}
                              >
                                重新验收并重新冻结
                              </button>
                            )}
                            {bt.status === 'frozen' && bt.validationSummary.blocked === 0 && (
                              <button
                                type="button"
                                onClick={() => void handlePublishBatch(bt)}
                                disabled={publishDisabled}
                                className={btnPrimary}
                              >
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
                      {publishBlockedByUnsaved && (
                        <div
                          data-testid="e9-publish-unsaved-warning"
                          className="rounded border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E] flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            已阻止发布旧版本：流程 <strong>{selectedWorkflow?.workflowName || selectedWfId}</strong> 在冻结后存在未保存的 <strong>{dirtyLabels}</strong> 修改。直接发布将锁定冻结时的旧配置，请先保存草稿、重新验收并重新冻结。
                          </span>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {mappingDirty && (
                              <button type="button" onClick={() => setTab('mapping')} className="underline font-semibold cursor-pointer">
                                前往保存字段映射
                              </button>
                            )}
                            {rulesDirty && (
                              <button type="button" onClick={() => setTab('rules')} className="underline font-semibold cursor-pointer">
                                前往保存规则
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      )}

      {pendingSwitchAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F2544]/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="e9-unsaved-switch-title"
          data-testid="e9-unsaved-switch-modal"
        >
          <div className="w-full max-w-md rounded-xl border border-[#DCE5F2] bg-white p-5 shadow-xl space-y-4">
            <div className="space-y-1.5">
              <h5 id="e9-unsaved-switch-title" className="text-[15px] font-semibold text-[#0D306F]">
                当前流程存在未保存的修改，是否保存后继续？
              </h5>
              <p className="text-xs leading-5 text-[#465B78]">
                流程 <strong>{selectedWorkflow?.workflowName || selectedWfId}</strong> 尚有未保存的 <strong>{dirtyLabels}</strong> 修改。
                继续执行「{pendingSwitchAction.label}」前，请选择处理方式：
              </p>
            </div>
            {switchModalError && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {switchModalError}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="e9-switch-cancel"
                disabled={switchModalSaving}
                onClick={() => {
                  setPendingSwitchAction(null);
                  setSwitchModalError(null);
                }}
                className={btnSecondary}
              >
                取消切换
              </button>
              <button
                type="button"
                data-testid="e9-switch-discard"
                disabled={switchModalSaving}
                onClick={() => {
                  const actionToRun = pendingSwitchAction;
                  setPendingSwitchAction(null);
                  setSwitchModalError(null);
                  executePendingSwitch(actionToRun);
                }}
                className={btnDanger}
              >
                放弃修改
              </button>
              <button
                type="button"
                data-testid="e9-switch-save-continue"
                disabled={switchModalSaving}
                onClick={() => void handleSaveAndContinueSwitch()}
                className={btnPrimary}
              >
                {switchModalSaving ? '正在保存...' : '保存并继续'}
              </button>
            </div>
          </div>
        </div>
      )}
      {conflictState && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0F2544]/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="e9-conflict-merge-title"
          data-testid="e9-conflict-merge-modal"
        >
          <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-[#DCE5F2] bg-white shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#DCE5F2] bg-[#FFFBEB] space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h5 id="e9-conflict-merge-title" className="text-[15px] font-semibold text-[#92400E] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {conflictState.scope === 'field_mapping' ? '字段映射并发修改冲突' : '业务规则并发修改冲突'}
                </h5>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded border border-[#FDE68A] bg-white text-[#92400E]">
                  基线 {conflictState.plan.baseVersion || '未创建'} → 最新 {conflictState.plan.latestVersion || '未创建'}
                </span>
              </div>
              <p className="text-xs leading-5 text-[#78350F]">
                其他实施顾问已在您编辑期间保存了新版本。系统未覆盖任何一方配置，请核对自动合并项，并为每项同字段冲突<strong>明确选择</strong>「保留我的」或「采用最新」（默认不代您选边）。
              </p>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {(conflictState.plan.autoMergedMine.length > 0 || conflictState.plan.autoMergedLatest.length > 0) && (
                <div className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] p-3 space-y-2 text-xs text-[#1E3A8A]">
                  <div className="font-semibold">无冲突项将自动保留双方修改：</div>
                  {conflictState.plan.autoMergedMine.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="font-medium text-[#1D4ED8]">保留我的修改（{conflictState.plan.autoMergedMine.length} 项）：</div>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {conflictState.plan.autoMergedMine.map((txt, idx) => (
                          <li key={`mine-${idx}`}>{txt}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {conflictState.plan.autoMergedLatest.length > 0 && (
                    <div className="space-y-0.5">
                      <div className="font-medium text-[#065F46]">合并他人最新修改（{conflictState.plan.autoMergedLatest.length} 项）：</div>
                      <ul className="list-disc pl-4 space-y-0.5">
                        {conflictState.plan.autoMergedLatest.map((txt, idx) => (
                          <li key={`latest-${idx}`}>{txt}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {conflictState.plan.conflicts.length === 0 ? (
                <div
                  data-testid="e9-conflict-no-overlap"
                  className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-xs text-[#065F46]"
                >
                  未检测到同字段或增删冲突，上方所有双方修改可无损合并。请核对后点击「确认合并保存」。
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-[#0D306F]">
                    需人工裁决的冲突项（{conflictState.plan.conflicts.filter((c) => c.choice !== null).length}/{conflictState.plan.conflicts.length} 已选择）：
                  </div>
                  {conflictState.plan.conflicts.map((c) => (
                    <div
                      key={c.id}
                      data-testid={`e9-conflict-item-${c.id}`}
                      className={`rounded-lg border p-3 space-y-2 ${
                        c.choice === null ? 'border-[#FECACA] bg-[#FEF2F2]/60' : 'border-[#C6D8EE] bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#0D306F]">
                          {c.label} · {c.fieldLabel}
                        </span>
                        <span className="text-[11px] text-[#64748B]">原基线：{c.baseDisplay}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label
                          className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                            c.choice === 'mine'
                              ? 'border-[#21569E] bg-[#EFF6FF] text-[#0D306F] font-medium'
                              : 'border-[#DCE5F2] bg-white text-[#334155] hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`conflict-${c.id}`}
                            data-testid={`e9-conflict-mine-${c.id}`}
                            checked={c.choice === 'mine'}
                            onChange={() => updateConflictChoice(c.id, 'mine')}
                            className="mt-0.5 accent-[#21569E]"
                          />
                          <span>保留我的：{c.mineDisplay}</span>
                        </label>
                        <label
                          className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                            c.choice === 'latest'
                              ? 'border-[#065F46] bg-[#ECFDF5] text-[#065F46] font-medium'
                              : 'border-[#DCE5F2] bg-white text-[#334155] hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`conflict-${c.id}`}
                            data-testid={`e9-conflict-latest-${c.id}`}
                            checked={c.choice === 'latest'}
                            onChange={() => updateConflictChoice(c.id, 'latest')}
                            className="mt-0.5 accent-[#065F46]"
                          />
                          <span>采用最新：{c.latestDisplay}</span>
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {conflictError && (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                  {conflictError}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[#DCE5F2] bg-[#F8FAFC] flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                data-testid="e9-conflict-cancel-btn"
                disabled={conflictSaving}
                onClick={() => {
                  setConflictState(null);
                  setConflictError(null);
                }}
                className={btnSecondary}
              >
                取消并保留当前编辑
              </button>
              <button
                type="button"
                data-testid="e9-conflict-reload-latest-btn"
                disabled={conflictSaving}
                onClick={handleReloadLatestConflict}
                className={btnDanger}
              >
                放弃本地并采用最新
              </button>
              <button
                type="button"
                data-testid="e9-conflict-confirm-btn"
                disabled={conflictSaving || !allConflictsResolved(conflictState.plan.conflicts)}
                onClick={() => void handleConfirmConflictMerge()}
                className={btnPrimary}
              >
                {conflictSaving ? '正在合并保存...' : '确认合并保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
