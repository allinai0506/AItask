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
import { E9MappingProof, type MappingProofStatus } from './E9MappingProof';
import { apiRequest, ApiRequestError } from '../../services/apiClient';
import {
  analyzeMappingMerge,
  analyzeRuleMerge,
  buildExpectedRevision,
  deriveE9ValidationState,
  formatConflictValue,
  getUnresolvedMergeConflictRows,
  isConflictMergeRow,
  mergeRevisionBaselineForScope,
  type MergeChoice,
  type MergeDiffRow,
} from '../../utils/e9RevisionState';
import { registerUnsavedGuard } from '../../utils/unsavedGuard';
import type {
  E9AcceptanceCase,
  E9AmountUnit,
  E9CapabilityDiagnosticReport,
  E9ChangedFieldDiff,
  E9DraftExpectedRevision,
  E9DryRunResult,
  E9ExpectedFreezeConfig,
  E9FieldMappingEntry,
  E9FrozenConfigSummary,
  E9GlobalControlState,
  E9LegacyMigrationRecord,
  E9ProductionDataReadiness,
  E9RuleCoverageSummary,
  E9StructuredRuleItem,
  E9WorkflowBatch,
  E9WorkflowConfigRevision,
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
  mappingPublishedVersion: string | null;
  ruleAssetVersion: string | null;
  rulePublishedVersion: string | null;
  processAssetVersion: string | null;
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
  revision?: E9WorkflowConfigRevision;
  acceptanceCases?: E9AcceptanceCase[];
  latestValidation?: E9WorkflowValidationRun | null;
  validationStale?: boolean;
  currentFingerprint?: string;
  mappingProof?: MappingProofStatus;
  productionDataReadiness?: E9ProductionDataReadiness;
  ruleCoverage?: E9RuleCoverageSummary;
}

interface ConflictWorkflowItem {
  workflowId: string;
  workflowName: string;
  reason: string;
  changedFields: E9ChangedFieldDiff[];
  currentRevision: E9WorkflowConfigRevision;
  currentRules: E9StructuredRuleItem[];
  currentMapping: E9FieldMappingEntry[];
}

interface ConflictModalState {
  scope: 'mapping' | 'rules' | 'both' | 'freeze' | 'template';
  /** 顾问原本准备保存的范围，独立于本次冲突范围；联合保存后续冲突仍须整体提交 */
  saveScope?: 'mapping' | 'rules' | 'both';
  workflowId: string;
  message: string;
  changedFields: E9ChangedFieldDiff[];
  currentRevision: E9WorkflowConfigRevision | null;
  currentMapping?: E9FieldMappingEntry[];
  currentRemarkFieldId?: string;
  currentFormKind?: FormKind;
  currentRules?: E9StructuredRuleItem[];
  conflictWorkflows?: ConflictWorkflowItem[];
  showLatestPreview: boolean;
  showMergePanel: boolean;
  mergeRows: MergeDiffRow[];
  mergeChoices: Record<string, MergeChoice | undefined>;
  hasSameFieldConflict: boolean;
  hasStructuralConflict: boolean;
  reapplying?: boolean;
  error?: string | null;
}

interface FreezeConfirmItem {
  workflowId: string;
  workflowName: string;
  revision: E9WorkflowConfigRevision;
  validationRun: E9WorkflowValidationRun;
  casesHash: string;
  summary: E9FrozenConfigSummary;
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

function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `e9-drafts-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** /drafts 联合保存请求体（保留实际发送内容，供响应丢失后原样重放验证） */
interface DraftsSaveRequest {
  mapping: Record<string, unknown>;
  rules: Record<string, unknown>;
}

/**
 * 业务内容指纹：镜像后端 canonicalizeDraftsBusinessContent + computeDraftsRequestHash 的语义——
 * 剥离五个基线字段（expectedRevision/baseEntries/baseRemarkFieldId/baseFormKind/baseRules），
 * 仅对业务内容做键排序稳定 JSON。基线变化不影响指纹：同一业务内容重试复用旧幂等键。
 */
function draftsBusinessFingerprint(req: DraftsSaveRequest): string {
  const stripBaseline = (obj: Record<string, unknown> | null | undefined): Record<string, unknown> | null => {
    if (!obj) return null;
    const {
      expectedRevision: _expectedRevision,
      baseEntries: _baseEntries,
      baseRemarkFieldId: _baseRemarkFieldId,
      baseFormKind: _baseFormKind,
      baseRules: _baseRules,
      ...business
    } = obj;
    return business;
  };
  const stable = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(stable);
    if (v && typeof v === 'object') {
      const rec = v as Record<string, unknown>;
      return Object.fromEntries(Object.keys(rec).sort().map((k) => [k, stable(rec[k])]));
    }
    return v;
  };
  return JSON.stringify(stable({ mapping: stripBaseline(req.mapping), rules: stripBaseline(req.rules) }));
}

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
  // 独立保存操作的幂等键：网络超时/响应丢失/重复点击重试时复用，成功后或开启新操作时重置
  const atomicDraftKeyRef = useRef<string | null>(null);
  const mergeDraftKeyRef = useRef<string | null>(null);
  // 与幂等键同生命周期的业务内容指纹与已发送原始请求体：
  // 内容未变重试复用旧键；内容变更换新键；响应丢失时先用旧键+原始请求体验证服务端结果
  const atomicDraftFingerprintRef = useRef<string | null>(null);
  const atomicDraftPendingRef = useRef<DraftsSaveRequest | null>(null);
  const mergeDraftFingerprintRef = useRef<string | null>(null);
  const mergeDraftPendingRef = useRef<DraftsSaveRequest | null>(null);
  // 响应丢失后的"先验证再提交"状态：verify 阶段展示确认横幅，'verified' 阶段阻止自动重发
  const [draftVerifyState, setDraftVerifyState] = useState<{
    flow: 'atomic' | 'merge';
    phase: 'verifying' | 'verified' | 'confirm' | 'error';
    message: string;
  } | null>(null);
  // 镜像 ref：保存处理器同步读取，避免异步闭包读到过期 state
  const draftVerifyStateRef = useRef<typeof draftVerifyState>(null);
  const applyDraftVerifyState = (next: typeof draftVerifyState) => {
    draftVerifyStateRef.current = next;
    setDraftVerifyState(next);
  };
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

  // R22 revision baseline, conflict modal, confirmation gate & freeze confirmation modal
  const [baseRevision, setBaseRevision] = useState<E9WorkflowConfigRevision | null>(null);
  const [versionNeedsConfirmation, setVersionNeedsConfirmation] = useState(false);
  const [lastReloadChanges, setLastReloadChanges] = useState<E9ChangedFieldDiff[]>([]);
  const [detailLoadFailed, setDetailLoadFailed] = useState(false);
  const [remoteChangedWhileDirty, setRemoteChangedWhileDirty] = useState(false);
  const [conflictState, setConflictState] = useState<ConflictModalState | null>(null);
  const [freezeConfirmItems, setFreezeConfirmItems] = useState<FreezeConfirmItem[] | null>(null);
  const [freezeConfirmBusy, setFreezeConfirmBusy] = useState(false);
  const [freezeConfirmError, setFreezeConfirmError] = useState<string | null>(null);
  const [freezeExpectedConfigs, setFreezeExpectedConfigs] = useState<E9ExpectedFreezeConfig[]>([]);
  const [freezePendingGrayScope, setFreezePendingGrayScope] = useState<{ userIds?: string[]; departmentIds?: string[] }>({});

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
  const baseRevisionRef = useRef<E9WorkflowConfigRevision | null>(null);
  const baseMappingRevisionRef = useRef<E9WorkflowConfigRevision | null>(null);
  const baseRulesRevisionRef = useRef<E9WorkflowConfigRevision | null>(null);
  const baseMappingRowsRef = useRef<E9FieldMappingEntry[]>([]);
  const baseRemarkFieldIdRef = useRef('remark');
  const baseMappingFormKindRef = useRef<FormKind>('expense_payment');
  const baseRulesFormKindRef = useRef<FormKind>('expense_payment');
  const baseRulesRef = useRef<E9StructuredRuleItem[]>([]);
  const latestValidationRef = useRef<E9WorkflowValidationRun | null>(null);
  const batchIdsInFreezeRef = useRef<string[]>([]);

  useEffect(() => { onErrorRef.current = onError; }, [onError]);
  useEffect(() => { onSuccessRef.current = onSuccess; }, [onSuccess]);
  useEffect(() => { selectedWfIdRef.current = selectedWfId; }, [selectedWfId]);
  useEffect(() => { latestValidationRef.current = latestValidation; }, [latestValidation]);

  const setBaselineSnapshot = useCallback((params: {
    revision: E9WorkflowConfigRevision | null;
    mappingEntries: E9FieldMappingEntry[];
    remarkFieldId: string;
    formKind: FormKind;
    rules: E9StructuredRuleItem[];
  }) => {
    baseRevisionRef.current = params.revision;
    baseMappingRevisionRef.current = params.revision;
    baseRulesRevisionRef.current = params.revision;
    baseMappingRowsRef.current = JSON.parse(JSON.stringify(params.mappingEntries || []));
    baseRemarkFieldIdRef.current = params.remarkFieldId || 'remark';
    baseMappingFormKindRef.current = params.formKind || 'expense_payment';
    baseRulesFormKindRef.current = params.formKind || 'expense_payment';
    baseRulesRef.current = JSON.parse(JSON.stringify(params.rules || []));
    setBaseRevision(params.revision);
  }, []);

  const updateMappingBaseline = useCallback((
    nextRevision: E9WorkflowConfigRevision,
    mappingEntries: E9FieldMappingEntry[],
    nextRemarkFieldId: string,
    nextFormKind: FormKind
  ): { otherScopeChangedRemotely: boolean } => {
    const mergedMap = mergeRevisionBaselineForScope(baseMappingRevisionRef.current, nextRevision, 'mapping');
    const mergedCombined = mergeRevisionBaselineForScope(baseRevisionRef.current, nextRevision, 'mapping');
    baseMappingRevisionRef.current = mergedMap.nextScopeRevision;
    baseMappingRowsRef.current = JSON.parse(JSON.stringify(mappingEntries || []));
    baseRemarkFieldIdRef.current = nextRemarkFieldId || 'remark';
    baseMappingFormKindRef.current = nextFormKind || 'expense_payment';
    baseRevisionRef.current = mergedCombined.nextCombinedRevision;
    setBaseRevision(mergedCombined.nextCombinedRevision);
    return { otherScopeChangedRemotely: mergedMap.otherScopeChangedRemotely || mergedCombined.otherScopeChangedRemotely };
  }, []);

  const updateRulesBaseline = useCallback((
    nextRevision: E9WorkflowConfigRevision,
    nextRules: E9StructuredRuleItem[],
    nextFormKind: FormKind
  ): { otherScopeChangedRemotely: boolean } => {
    const mergedRule = mergeRevisionBaselineForScope(baseRulesRevisionRef.current, nextRevision, 'rules');
    const mergedCombined = mergeRevisionBaselineForScope(baseRevisionRef.current, nextRevision, 'rules');
    baseRulesRevisionRef.current = mergedRule.nextScopeRevision;
    baseRulesRef.current = JSON.parse(JSON.stringify(nextRules || []));
    baseRulesFormKindRef.current = nextFormKind || 'expense_payment';
    baseRevisionRef.current = mergedCombined.nextCombinedRevision;
    setBaseRevision(mergedCombined.nextCombinedRevision);
    return { otherScopeChangedRemotely: mergedRule.otherScopeChangedRemotely || mergedCombined.otherScopeChangedRemotely };
  }, []);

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
        apiRequest<OverviewPayload>('/e9-workbench/overview', { skipCache: true }),
        apiRequest<{ items: E9WorkflowInventoryItem[] }>(
          `/e9-workbench/inventory?driftOnly=${driftOnly ? 'true' : 'false'}${search ? `&search=${encodeURIComponent(search)}` : ''}`,
          { skipCache: true }
        ),
        apiRequest<{ groups: E9WorkflowGroupSuggestion[] }>('/e9-workbench/groups/suggest', { skipCache: true }),
        apiRequest<{ templates: TemplateLibraryItem[] }>('/e9-workbench/templates', { skipCache: true }),
        apiRequest<{ items: E9WorkflowBatch[] }>('/e9-workbench/batches', { skipCache: true }),
        apiRequest<{ items: E9DryRunResult[] }>('/e9-workbench/dry-runs', { skipCache: true }),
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
          apiRequest<{ items: E9LegacyMigrationRecord[] }>('/e9-workbench/legacy-migrations', { skipCache: true }),
          apiRequest<OrgDirectoryPayload>('/e9-workbench/org-directory', { skipCache: true }),
        ]);
        setMigrations(mig.items || []);
        setOrgDir(org);
      }
    } catch (err) {
      onErrorRef.current?.(err);
    }
  }, [canManage, driftOnly, search]);

  const computeQuickDiffs = useCallback((
    oldRules: E9StructuredRuleItem[],
    newRules: E9StructuredRuleItem[],
    oldMap: E9FieldMappingEntry[],
    oldRemark: string,
    newMap: E9FieldMappingEntry[],
    newRemark: string
  ): E9ChangedFieldDiff[] => {
    const out: E9ChangedFieldDiff[] = [];
    const rMerge = analyzeRuleMerge(oldRules, oldRules, newRules);
    for (const row of rMerge.rows) {
      if (row.kind === 'remote_only') {
        out.push({ key: row.fieldKey, label: row.label, oldValue: row.baseValue, currentValue: row.remoteValue, kind: 'modified' });
      }
    }
    const mMerge = analyzeMappingMerge(oldMap, oldRemark, oldMap, oldRemark, newMap, newRemark);
    for (const row of mMerge.rows) {
      if (row.kind === 'remote_only') {
        out.push({ key: row.fieldKey, label: row.label, oldValue: row.baseValue, currentValue: row.remoteValue, kind: 'modified' });
      }
    }
    return out;
  }, []);

  const loadWorkflowDetail = useCallback(async (
    wfId: string,
    opts?: {
      forceHydrateMapping?: boolean;
      forceHydrateRules?: boolean;
      isWorkflowSwitch?: boolean;
      skipConfirmOnRemoteChange?: boolean;
      forceRequireConfirmationOnChange?: boolean;
    }
  ) => {
    const seq = ++detailRequestSeqRef.current;
    if (!wfId) {
      setWfDetail(null);
      setDetailLoading(false);
      setDetailLoadFailed(false);
      setBaselineSnapshot({ revision: null, mappingEntries: [], remarkFieldId: 'remark', formKind: 'expense_payment', rules: [] });
      return;
    }
    if (opts?.isWorkflowSwitch) {
      clearMappingDirty();
      clearRulesDirty();
      setVersionNeedsConfirmation(false);
      setLastReloadChanges([]);
      setRemoteChangedWhileDirty(false);
      setDetailLoading(true);
    }
    const mapRevAtReq = mappingEditRevRef.current;
    const ruleRevAtReq = rulesEditRevRef.current;
    const prevBaseRev = !opts?.isWorkflowSwitch ? baseRevisionRef.current : null;
    const prevRulesSnap = prevBaseRev ? baseRulesRef.current : [];
    const prevMapSnap = prevBaseRev ? baseMappingRowsRef.current : [];
    const prevRemarkSnap = prevBaseRev ? baseRemarkFieldIdRef.current : 'remark';
    try {
      // Single atomic /detail request (skipCache: true bypasses both responseCache and ETag 304)
      const d = await apiRequest<WorkflowDetailPayload>(
        `/e9-workbench/workflows/${encodeURIComponent(wfId)}/detail`,
        { skipCache: true }
      );
      if (seq !== detailRequestSeqRef.current || wfId !== selectedWfIdRef.current) return;
      setDetailLoadFailed(false);
      setWfDetail(d);

      const resolvedMapEntries =
        d.mappingEntries && d.mappingEntries.length > 0
          ? d.mappingEntries
          : d.fieldCandidates?.candidates?.length
            ? d.fieldCandidates.candidates.filter((c) => c.required || Boolean(c.physicalFieldId))
            : DEFAULT_MAPPING_ROWS;
      const resolvedRules = d.rules && d.rules.length > 0 ? d.rules : DEFAULT_RULES;
      const resolvedFormKind = d.formKind || 'expense_payment';
      const resolvedRemark = d.remarkFieldId || 'remark';
      const serverToken = d.revision?.revisionToken || '';
      const prevToken = prevBaseRev?.revisionToken || '';
      const tokenChanged = Boolean(
        prevBaseRev &&
          prevBaseRev.workflowId === wfId &&
          serverToken &&
          prevToken &&
          serverToken !== prevToken
      );

      const anyDirty = mappingDirtyRef.current || rulesDirtyRef.current;
      const canHydrateMapping =
        (opts?.forceHydrateMapping && mappingEditRevRef.current === mapRevAtReq) ||
        (!anyDirty && !mappingDirtyRef.current && mappingEditRevRef.current === mapRevAtReq);
      const canHydrateRules =
        (opts?.forceHydrateRules && rulesEditRevRef.current === ruleRevAtReq) ||
        (!anyDirty && !rulesDirtyRef.current && rulesEditRevRef.current === ruleRevAtReq);

      if (canHydrateMapping) {
        setFormKind(resolvedFormKind);
        setRemarkFieldId(resolvedRemark);
        setMappingRows(resolvedMapEntries);
      }
      if (canHydrateRules) {
        setRules(resolvedRules);
      }

      // NEVER advance baseRevision silently while user holds unsaved edits!
      if (!anyDirty && canHydrateMapping && canHydrateRules) {
        setRemoteChangedWhileDirty(false);
        setBaselineSnapshot({
          revision: d.revision || null,
          mappingEntries: resolvedMapEntries,
          remarkFieldId: resolvedRemark,
          formKind: resolvedFormKind,
          rules: resolvedRules,
        });
        if (tokenChanged && !opts?.skipConfirmOnRemoteChange) {
          const diffs = computeQuickDiffs(
            prevRulesSnap,
            resolvedRules,
            prevMapSnap,
            prevRemarkSnap,
            resolvedMapEntries,
            resolvedRemark
          );
          if (diffs.length > 0) {
            setLastReloadChanges(diffs);
          } else {
            setLastReloadChanges([
              {
                key: 'revision',
                label: '配置版本已更新',
                oldValue: prevBaseRev?.ruleVersion || prevBaseRev?.mappingVersion || '旧版本',
                currentValue: d.revision?.ruleVersion || d.revision?.mappingVersion || '新版本',
                kind: 'modified',
              },
            ]);
          }
          setVersionNeedsConfirmation(true);
        } else if (opts?.forceRequireConfirmationOnChange && tokenChanged) {
          setVersionNeedsConfirmation(true);
        }
      } else if (tokenChanged) {
        setRemoteChangedWhileDirty(true);
      }

      // Hydrate acceptance cases, latest validation, readiness & coverage atomically from the same /detail snapshot
      if (Array.isArray(d.acceptanceCases)) {
        setAcceptanceCases(d.acceptanceCases);
      }
      if ('latestValidation' in d) {
        setLatestValidation(d.latestValidation || null);
      }
      if (typeof d.validationStale === 'boolean') {
        setValidationStale(d.validationStale);
      }
      if (d.productionDataReadiness) {
        setProdReadiness(d.productionDataReadiness);
      }
      if (d.ruleCoverage) {
        setRuleCoverage(d.ruleCoverage);
      }
    } catch (err) {
      if (seq === detailRequestSeqRef.current) {
        setDetailLoadFailed(true);
        onErrorRef.current?.(err);
      }
    } finally {
      if (seq === detailRequestSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }, [clearMappingDirty, clearRulesDirty, computeQuickDiffs, setBaselineSnapshot]);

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
    fn: () => Promise<{
      forceHydrateMapping?: boolean;
      forceHydrateRules?: boolean;
      skipReload?: boolean;
      skipConfirmOnRemoteChange?: boolean;
    } | void>
  ) => {
    setBusy(key);
    try {
      const reloadOpts = await fn();
      if (reloadOpts?.skipReload) return;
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

  const openConflictFromError = useCallback((
    err: unknown,
    fallbackScope: 'mapping' | 'rules' | 'both' | 'freeze' | 'template',
    fallbackWfId: string,
    originalSaveScope?: 'mapping' | 'rules' | 'both'
  ): boolean => {
    if (!(err instanceof ApiRequestError)) return false;
    const code = String(err.payload?.code || '');
    if (
      err.status !== 409 &&
      err.status !== 428 &&
      code !== 'E9_DRAFT_VERSION_CONFLICT' &&
      code !== 'E9_FREEZE_VERSION_CONFLICT' &&
      code !== 'E9_REVISION_PRECONDITION_REQUIRED' &&
      code !== 'E9_FREEZE_PRECONDITION_REQUIRED'
    ) {
      return false;
    }
    const payload = err.payload || {};
    const scope = (payload.conflictScope as ConflictModalState['scope']) || fallbackScope;
    const wfId = String(payload.workflowId || fallbackWfId || selectedWfIdRef.current);
    const currentRevision = (payload.currentRevision as E9WorkflowConfigRevision | undefined) || null;
    const currentRules = Array.isArray(payload.currentRules) ? (payload.currentRules as E9StructuredRuleItem[]) : undefined;
    const currentMapping = Array.isArray(payload.currentMapping) ? (payload.currentMapping as E9FieldMappingEntry[]) : undefined;
    const currentRemarkFieldId = typeof payload.currentRemarkFieldId === 'string' ? payload.currentRemarkFieldId : undefined;
    const currentFormKind = typeof payload.currentFormKind === 'string' ? (payload.currentFormKind as FormKind) : undefined;
    const changedFields = Array.isArray(payload.changedFields) ? (payload.changedFields as E9ChangedFieldDiff[]) : [];
    const conflictWorkflows = Array.isArray(payload.conflictWorkflows) ? (payload.conflictWorkflows as ConflictWorkflowItem[]) : undefined;

    let mergeRows: MergeDiffRow[] = [];
    let hasSameFieldConflict = false;
    let hasStructuralConflict = false;
    const showBothScopes = originalSaveScope === 'both' || scope === 'both';
    if (showBothScopes) {
      const m = currentMapping
        ? analyzeMappingMerge(
            baseMappingRowsRef.current,
            baseRemarkFieldIdRef.current,
            mappingRows,
            remarkFieldId,
            currentMapping,
            currentRemarkFieldId || 'remark'
          )
        : null;
      const r = currentRules ? analyzeRuleMerge(baseRulesRef.current, rules, currentRules) : null;
      mergeRows = [...(m?.rows || []), ...(r?.rows || [])];
      hasSameFieldConflict = Boolean(m?.hasSameFieldConflict || r?.hasSameFieldConflict);
      hasStructuralConflict = Boolean(m?.hasStructuralConflict || r?.hasStructuralConflict);
    } else if (scope === 'rules' && currentRules) {
      const m = analyzeRuleMerge(baseRulesRef.current, rules, currentRules);
      mergeRows = m.rows;
      hasSameFieldConflict = m.hasSameFieldConflict;
      hasStructuralConflict = m.hasStructuralConflict;
    } else if (scope === 'mapping' && currentMapping) {
      const m = analyzeMappingMerge(
        baseMappingRowsRef.current,
        baseRemarkFieldIdRef.current,
        mappingRows,
        remarkFieldId,
        currentMapping,
        currentRemarkFieldId || 'remark'
      );
      mergeRows = m.rows;
      hasSameFieldConflict = m.hasSameFieldConflict;
      hasStructuralConflict = m.hasStructuralConflict;
    }
    const mergeChoices: Record<string, MergeChoice | undefined> = {};
    for (const r of mergeRows) {
      if (!isConflictMergeRow(r) && r.defaultChoice) {
        mergeChoices[r.id] = r.defaultChoice;
      }
    }

    setRemoteChangedWhileDirty(true);
    setConflictState({
      scope,
      saveScope: originalSaveScope || (scope === 'both' ? 'both' : undefined),
      workflowId: wfId,
      message: err.message,
      changedFields,
      currentRevision,
      currentMapping,
      currentRemarkFieldId,
      currentFormKind,
      currentRules,
      conflictWorkflows,
      showLatestPreview: false,
      showMergePanel: false,
      mergeRows,
      mergeChoices,
      hasSameFieldConflict,
      hasStructuralConflict,
      error: null,
    });
    return true;
  }, [mappingRows, remarkFieldId, rules]);

  /**
   * 响应丢失后的"先验证再提交"：用原幂等键做只读结果查询（GET /drafts/idempotency-result，
   * 零写入：无审计、无修订推进、无幂等记录新增），绝不重放 POST /drafts。
   * - found：服务端已保存上次内容。仅推进基线修订令牌至该次保存落库时的修订
   *   （合并流同步推进 conflictState.currentRevision）；清除 pending 但保留键+指纹：
   *   内容未变的下次重试仍复用原键，内容变更则换新键。
   * - not-found：服务端无记录（首次请求可能未送达）。明确提示并进入 confirm 阶段等待
   *   用户确认；确认前不发生任何写入，本地编辑保留。
   * - error/未知：暂停提交，允许重查。
   * 验证完成后绝不自动重发业务内容，必须由顾问显式确认后再提交。
   */
  const verifyLostDraftsSave = useCallback(async (
    flow: 'atomic' | 'merge',
    wfId: string,
    key: string
  ): Promise<void> => {
    applyDraftVerifyState({ flow, phase: 'verifying', message: '上次保存响应丢失，正在只读查询服务端保存结果，请稍候…' });
    try {
      const res = await apiRequest<{
        found: boolean;
        requestHash: string | null;
        result: unknown | null;
        storedRevision: E9WorkflowConfigRevision | null;
        currentRevision: E9WorkflowConfigRevision;
      }>(
        `/e9-workbench/workflows/${encodeURIComponent(wfId)}/drafts/idempotency-result?key=${encodeURIComponent(key)}`,
        { skipCache: true }
      );
      if (res.found) {
        const stored = res.storedRevision || null;
        if (stored) {
          // 仅推进修订令牌至该次保存落库时的修订；基线内容保持本地编辑基线，待下次保存成功后整体重写
          baseMappingRevisionRef.current = stored;
          baseRulesRevisionRef.current = stored;
          baseRevisionRef.current = stored;
          setBaseRevision(stored);
        }
        if (flow === 'merge') {
          // 合并流 expectedRevision 取自 conflictState.currentRevision，须同步推进，否则重提必撞版本
          setConflictState((prev) => (prev && stored ? { ...prev, currentRevision: stored } : prev));
        }
        if (flow === 'atomic') atomicDraftPendingRef.current = null;
        else mergeDraftPendingRef.current = null;
        applyDraftVerifyState({
          flow,
          phase: 'verified',
          message: `已验证：上次保存已在服务端生效${stored ? `（修订已推进至 seq ${stored.mappingRevisionSeq}/${stored.ruleRevisionSeq}）` : ''}。您的本地编辑已保留；内容未变重试将复用原幂等键，内容已变更将使用新幂等键重新提交。`,
        });
        return;
      }
      // 服务端无记录：首次请求可能未送达。明确提示并等待用户确认，确认前不发生任何写入
      if (flow === 'atomic') atomicDraftPendingRef.current = null;
      else mergeDraftPendingRef.current = null;
      applyDraftVerifyState({
        flow,
        phase: 'confirm',
        message: '查询结果：服务端未找到上次保存的记录（首次请求可能未送达）。本地编辑已保留；请点击「确认并继续保存」重新提交（将使用新幂等键），或取消/关闭页面。确认前不会写入任何数据。',
      });
    } catch (err) {
      // 验证查询自身失败（网络/异常）：暂停提交，保留键/指纹/pending，允许重查
      applyDraftVerifyState({ flow, phase: 'error', message: '验证查询未能送达服务端（网络不可用或服务异常）。本地编辑已保留，请点击「重试验证」或修改内容后重新提交。' });
    }
  }, []);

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
  const omittedMappings = (wfDetail?.fieldCandidates?.candidates || []).filter(
    candidate => !mappingRows.some(row => row.semanticKey === candidate.semanticKey)
  );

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
    // Fetch fresh revision baseline for every target workflow except currently loaded one (which uses our baseRevision)
    const expectedRevisions: Record<string, E9DraftExpectedRevision> = {};
    for (const id of targetIds) {
      if (id === wfIdAtApply && (baseMappingRevisionRef.current || baseRevisionRef.current)) {
        expectedRevisions[id] = buildExpectedRevision('mapping', baseMappingRevisionRef.current || baseRevisionRef.current);
      } else {
        const d = await apiRequest<WorkflowDetailPayload>(
          `/e9-workbench/workflows/${encodeURIComponent(id)}/detail`,
          { skipCache: true }
        );
        expectedRevisions[id] = buildExpectedRevision('mapping', d.revision || null);
      }
    }
    try {
      const res = await apiRequest<{ template: TemplateLibraryItem; updatedCount: number }>(
        '/e9-workbench/templates/apply',
        {
          method: 'POST',
          body: { workflowIds: targetIds, templateId: selectedTemplateId, expectedRevisions },
        }
      );
      const affectsCurrent = targetIds.includes(wfIdAtApply);
      let keptLocalEdit = false;
      if (affectsCurrent) {
        const clearedMap = clearMappingDirtyIfUnchanged(wfIdAtApply, mapRevAtApply);
        const clearedRules = clearRulesDirtyIfUnchanged(wfIdAtApply, ruleRevAtApply);
        if (!clearedMap || !clearedRules) keptLocalEdit = true;
      }
      setVersionNeedsConfirmation(false);
      setLastReloadChanges([]);
      showNotice(
        keptLocalEdit ? 'warning' : 'success',
        keptLocalEdit
          ? `已将「${res.template.name}」模板应用至 ${res.updatedCount} 条流程，但执行期间您又有新的未保存修改，当前界面已保留您的最新编辑，请确认后再次保存。`
          : `已将「${res.template.name}」模板批量应用至 ${res.updatedCount} 条流程并推荐字段与默认规则（仅更新草稿）`
      );
      return { skipConfirmOnRemoteChange: true, forceHydrateMapping: !keptLocalEdit, forceHydrateRules: !keptLocalEdit };
    } catch (err) {
      if (openConflictFromError(err, 'template', wfIdAtApply)) {
        showNotice('warning', '套用模板已暂停：目标流程配置已被其他窗口修改，请查看最新配置后决定是否重新应用。');
        return { skipReload: true };
      }
      throw err;
    }
  });

  const handleSaveMapping = () => runAction('save-map', async () => {
    if (!selectedWfId) throw new Error('请先选择一条流程');
    if (isDetailSwitching) throw new Error('流程配置正在加载，请稍候再保存');
    const wfIdAtSave = selectedWfId;
    const revAtSave = mappingEditRevRef.current;
    try {
      const res = await apiRequest<{
        blockingIssues: string[];
        createdNewVersion?: boolean;
        version?: string;
        publishedVersion?: string | null;
        revision?: E9WorkflowConfigRevision;
      }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/field-mapping`, {
        method: 'POST',
        body: {
          workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
          formId: selectedWorkflow?.formId || '',
          isBill: selectedWorkflow?.isBill || '',
          formKind,
          entries: mappingRows,
          remarkFieldId,
          expectedRevision: buildExpectedRevision('mapping', baseMappingRevisionRef.current),
          baseEntries: baseMappingRowsRef.current,
          baseRemarkFieldId: baseRemarkFieldIdRef.current,
          baseFormKind: baseMappingFormKindRef.current,
        },
      });
      const savedMatchesLatest = clearMappingDirtyIfUnchanged(wfIdAtSave, revAtSave);
      let otherScopeChangedRemotely = false;
      if (res.revision) {
        otherScopeChangedRemotely = updateMappingBaseline(res.revision, mappingRows, remarkFieldId, formKind).otherScopeChangedRemotely;
      }
      if (!otherScopeChangedRemotely && !rulesDirtyRef.current) {
        setRemoteChangedWhileDirty(false);
        setVersionNeedsConfirmation(false);
        setLastReloadChanges([]);
      } else if (otherScopeChangedRemotely) {
        setRemoteChangedWhileDirty(true);
      }
      const verNote = res.createdNewVersion && res.publishedVersion
        ? `（已基于线上 ${res.publishedVersion} 自动创建新草稿版本 ${res.version}，发布前不影响线上版本）`
        : res.version ? `（草稿版本 ${res.version}）` : '';
      if (!savedMatchesLatest) {
        showNotice(
          'warning',
          `已保存请求发出前的字段映射草稿${verNote}，但保存期间您又有新的未保存修改，当前界面已保留最新编辑，请再次点击「保存字段映射草稿」`
        );
        return { skipReload: true };
      }
      showNotice(
        res.blockingIssues.length > 0 || otherScopeChangedRemotely ? 'warning' : 'success',
        otherScopeChangedRemotely
          ? `已保存字段映射草稿${verNote}；检测到另一窗口已更新业务规则，请刷新核对最新规则后再继续验收或保存规则`
          : res.blockingIssues.length > 0
            ? `已保存草稿${verNote}，但存在 ${res.blockingIssues.length} 项阻断提醒：${res.blockingIssues[0]}`
            : `已保存字段映射与流程配置草稿${verNote}`
      );
      return { skipConfirmOnRemoteChange: !otherScopeChangedRemotely };
    } catch (err) {
      if (openConflictFromError(err, 'mapping', wfIdAtSave)) {
        showNotice('warning', '该流程字段映射已被其他窗口修改，为避免覆盖最新配置，您的修改仍已保留。');
        return { skipReload: true };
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
    try {
      const res = await apiRequest<{
        createdNewVersion?: boolean;
        version?: string;
        publishedVersion?: string | null;
        revision?: E9WorkflowConfigRevision;
      }>(`/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/rules`, {
        method: 'POST',
        body: {
          formKind,
          rules,
          expectedRevision: buildExpectedRevision('rules', baseRulesRevisionRef.current),
          baseRules: baseRulesRef.current,
          baseFormKind: baseRulesFormKindRef.current,
        },
      });
      const savedMatchesLatest = clearRulesDirtyIfUnchanged(wfIdAtSave, revAtSave);
      let otherScopeChangedRemotely = false;
      if (res.revision) {
        otherScopeChangedRemotely = updateRulesBaseline(res.revision, rules, formKind).otherScopeChangedRemotely;
      }
      if (!otherScopeChangedRemotely && !mappingDirtyRef.current) {
        setRemoteChangedWhileDirty(false);
        setVersionNeedsConfirmation(false);
        setLastReloadChanges([]);
      } else if (otherScopeChangedRemotely) {
        setRemoteChangedWhileDirty(true);
      }
      const verNote = res.createdNewVersion && res.publishedVersion
        ? `（已基于线上 ${res.publishedVersion} 自动创建新草稿版本 ${res.version}，发布前不影响线上版本）`
        : res.version ? `（草稿版本 ${res.version}）` : '';
      if (!savedMatchesLatest) {
        showNotice(
          'warning',
          `已保存请求发出前的规则包草稿${verNote}，但保存期间您又有新的未保存修改，当前界面已保留最新编辑，请再次点击「保存规则包草稿」`
        );
        return { skipReload: true };
      }
      showNotice(
        otherScopeChangedRemotely ? 'warning' : 'success',
        otherScopeChangedRemotely
          ? `已保存 3 层结构化业务规则包${verNote}；检测到另一窗口已更新字段映射，请核对最新映射后再继续验收或保存映射`
          : `已保存 3 层结构化业务规则包${verNote}`
      );
      return { skipConfirmOnRemoteChange: !otherScopeChangedRemotely };
    } catch (err) {
      if (openConflictFromError(err, 'rules', wfIdAtSave)) {
        showNotice('warning', '该流程业务规则已被其他窗口修改，为避免覆盖最新配置，您的修改仍已保留。');
        return { skipReload: true };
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
    const wfIdAtRun = selectedWfId;
    const expectedToken = baseRevisionRef.current?.revisionToken || '';
    const res = await apiRequest<{ run: E9WorkflowValidationRun }>(
      `/e9-workbench/workflows/${encodeURIComponent(wfIdAtRun)}/validation/run`,
      { method: 'POST', body: {} }
    );
    const runChangedMidway = Boolean(expectedToken && res.run.revisionToken && res.run.revisionToken !== expectedToken);
    setLatestValidation(res.run);
    setValidationStale(Boolean(res.run.isStale) || runChangedMidway);
    if (res.run.ruleCoverage) setRuleCoverage(res.run.ruleCoverage);
    if (runChangedMidway || res.run.isStale) {
      setVersionNeedsConfirmation(true);
      showNotice(
        'warning',
        '验收执行期间检测到其他窗口更新了配置，本轮结果仅对应旧版本并已立即标为过期，请刷新核对最新配置后重新验收。'
      );
      return;
    }
    setVersionNeedsConfirmation(false);
    setLastReloadChanges([]);
    showNotice(
      res.run.overallGateStatus === 'passed' ? 'success' : 'warning',
      res.run.overallGateStatus === 'passed'
        ? `发布前验收通过：${res.run.passedCases}/${res.run.totalCases} 条通过，规则语义覆盖完整，可进入冻结与发布`
        : `发布前验收已阻断：${res.run.blockingReasons.join('；')}`
    );
    return { skipConfirmOnRemoteChange: true };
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
    if (versionNeedsConfirmation && ids.includes(selectedWfIdRef.current)) {
      throw new Error('当前流程检测到新版本变更，请先核对业务规则并点击「确认当前最新配置」后再冻结。');
    }

    const grayScope: { userIds?: string[]; departmentIds?: string[] } = {};
    if (selectedGrayUserIds.length > 0) grayScope.userIds = selectedGrayUserIds;
    if (selectedGrayDeptIds.length > 0) grayScope.departmentIds = selectedGrayDeptIds;
    const grayUsers = grayScope.userIds?.length || 0;
    const grayDepts = grayScope.departmentIds?.length || 0;
    const grayScopeLabel =
      grayUsers > 0 || grayDepts > 0
        ? `指定灰度（${grayUsers > 0 ? `${grayUsers} 人` : ''}${grayUsers > 0 && grayDepts > 0 ? ' / ' : ''}${grayDepts > 0 ? `${grayDepts} 部门` : ''}）`
        : '全员发布';

    // Pull authoritative fresh detail for every target workflow before opening freeze confirmation
    const confirmItems: FreezeConfirmItem[] = [];
    const expectedConfigs: E9ExpectedFreezeConfig[] = [];
    for (const wfId of ids) {
      const d = await apiRequest<WorkflowDetailPayload>(
        `/e9-workbench/workflows/${encodeURIComponent(wfId)}/detail`,
        { skipCache: true }
      );
      if (!d.revision) {
        throw new Error(`无法获取流程 #${wfId} 的最新配置版本，请刷新页面后重试。`);
      }
      // For currently selected workflow, verify it matches what advisor actually viewed/confirmed!
      if (wfId === selectedWfIdRef.current && baseRevisionRef.current) {
        const viewedToken = baseRevisionRef.current.revisionToken;
        const viewedValId = latestValidationRef.current?.id || '';
        const serverValId = d.latestValidation?.id || '';
        if (viewedToken && d.revision.revisionToken !== viewedToken) {
          const diffs = computeQuickDiffs(
            baseRulesRef.current,
            d.rules || [],
            baseMappingRowsRef.current,
            baseRemarkFieldIdRef.current,
            d.mappingEntries || [],
            d.remarkFieldId || 'remark'
          );
          setLastReloadChanges(diffs);
          setVersionNeedsConfirmation(true);
          setWfDetail(d);
          setFormKind(d.formKind || 'expense_payment');
          setRemarkFieldId(d.remarkFieldId || 'remark');
          if (d.mappingEntries?.length) setMappingRows(d.mappingEntries);
          if (d.rules?.length) setRules(d.rules);
          setAcceptanceCases(d.acceptanceCases || []);
          setLatestValidation(d.latestValidation || null);
          setValidationStale(Boolean(d.validationStale));
          setBaselineSnapshot({
            revision: d.revision,
            mappingEntries: d.mappingEntries || [],
            remarkFieldId: d.remarkFieldId || 'remark',
            formKind: d.formKind || 'expense_payment',
            rules: d.rules || [],
          });
          setConflictState({
            scope: 'freeze',
            workflowId: wfId,
            message: `冻结已阻止：流程 #${wfId}（${d.inventory?.workflowName || wfId}）在您页面停留期间已被其他窗口修改，请核对最新配置并重新确认后再冻结。`,
            changedFields: diffs,
            currentRevision: d.revision,
            currentRules: d.rules,
            currentMapping: d.mappingEntries,
            showLatestPreview: true,
            showMergePanel: false,
            mergeRows: [],
            mergeChoices: {},
            hasSameFieldConflict: false,
            hasStructuralConflict: false,
          });
          showNotice('warning', `检测到流程 #${wfId} 配置已更新，已阻止按旧页面信息直接冻结。`);
          return { skipReload: true };
        }
        if (viewedValId && serverValId && viewedValId !== serverValId) {
          setVersionNeedsConfirmation(true);
          setLatestValidation(d.latestValidation || null);
          setValidationStale(Boolean(d.validationStale));
          showNotice('warning', `流程 #${wfId} 的验收记录已更新，请重新确认当前结果后再冻结。`);
          return { skipReload: true };
        }
      }

      if (!d.latestValidation || d.validationStale || d.latestValidation.overallGateStatus !== 'passed') {
        throw new Error(
          `流程 #${wfId}（${d.inventory?.workflowName || wfId}）${!d.latestValidation ? '尚未运行业务验收' : d.validationStale ? '配置已变更、验收结果已失效' : '验收未通过'}，禁止冻结。`
        );
      }

      const mapSpecs: Record<string, Record<string, unknown>> = {};
      for (const e of d.mappingEntries || []) {
        mapSpecs[e.semanticKey] = { unit: e.unit || 'unknown' };
      }
      const thrRule = (d.rules || []).find((r) => r.ruleCode === 'PARAM_APPROVAL_THRESHOLD' && r.enabled !== false);
      const rawThr = thrRule?.params?.threshold;
      const thresholdYuan = typeof rawThr === 'number' && Number.isFinite(rawThr) ? rawThr : null;
      const summary: E9FrozenConfigSummary = {
        workflowName: d.inventory?.workflowName || wfId,
        formKind: d.formKind || 'expense_payment',
        approvalThresholdYuan: thresholdYuan,
        thresholdOperator: thrRule?.operator || 'gt',
        amountUnit: (mapSpecs.amount?.unit as E9AmountUnit | 'unknown') || 'yuan',
        contractCapEnabled: (d.rules || []).some((r) => r.ruleCode === 'PAY_CONTRACT_CAP' && r.enabled !== false),
        invoiceCheckEnabled: (d.rules || []).some((r) => (r.ruleCode === 'PAY_TYPE_INVOICE' || r.ruleCode === 'PAY_INVOICE_MATCH') && r.enabled !== false),
        enabledRulesCount: (d.rules || []).filter((r) => r.enabled !== false).length,
        totalRulesCount: (d.rules || []).length,
        validationSummaryText: `${d.latestValidation.passedCases}/${d.latestValidation.totalCases} 通过`,
        grayScopeLabel,
        highlights: [],
      };
      confirmItems.push({
        workflowId: wfId,
        workflowName: d.inventory?.workflowName || wfId,
        revision: d.revision,
        validationRun: d.latestValidation,
        casesHash: (d as { testCaseSetFingerprint?: string }).testCaseSetFingerprint || d.latestValidation.casesHash || '',
        summary,
      });
      expectedConfigs.push({
        workflowId: wfId,
        revisionToken: d.revision.revisionToken,
        configFingerprint: d.revision.configFingerprint,
        validationRunId: d.latestValidation.id,
        testCaseSetFingerprint: (d as { testCaseSetFingerprint?: string }).testCaseSetFingerprint || d.latestValidation.casesHash || '',
      });
    }

    batchIdsInFreezeRef.current = ids;
    setFreezePendingGrayScope(grayScope);
    setFreezeExpectedConfigs(expectedConfigs);
    setFreezeConfirmError(null);
    setFreezeConfirmItems(confirmItems);
    return { skipReload: true };
  });

  const handleConfirmFreezeSubmit = async () => {
    if (!freezeConfirmItems || freezeConfirmItems.length === 0) return;
    setFreezeConfirmBusy(true);
    setFreezeConfirmError(null);
    try {
      const res = await apiRequest<{ batch: E9WorkflowBatch }>('/e9-workbench/batches/freeze', {
        method: 'POST',
        body: {
          batchName,
          workflowIds: batchIdsInFreezeRef.current,
          grayScope: freezePendingGrayScope,
          expectedConfigurations: freezeExpectedConfigs,
        },
      });
      setFreezeConfirmItems(null);
      setVersionNeedsConfirmation(false);
      setLastReloadChanges([]);
      await loadAll();
      if (selectedWfIdRef.current) {
        await loadWorkflowDetail(selectedWfIdRef.current, { skipConfirmOnRemoteChange: true });
      }
      showNotice(
        res.batch.validationSummary.blocked > 0 ? 'warning' : 'success',
        `已冻结批次 ${res.batch.id}（通过 ${res.batch.validationSummary.passed} / 阻断 ${res.batch.validationSummary.blocked}）`
      );
    } catch (err) {
      setFreezeConfirmItems(null);
      if (openConflictFromError(err, 'freeze', batchIdsInFreezeRef.current[0] || selectedWfIdRef.current)) {
        setVersionNeedsConfirmation(true);
        showNotice('warning', '确认期间检测到流程配置或验收结果再次变更，已阻止冻结，请查看最新变更。');
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      setFreezeConfirmError(msg);
      showNotice('error', msg);
    } finally {
      setFreezeConfirmBusy(false);
    }
  };

  const handleSaveAndContinueSwitch = async () => {
    if (!pendingSwitchAction || !selectedWfId) return;
    if (isDetailSwitching) {
      setSwitchModalError('流程配置正在加载，请稍候再保存。');
      return;
    }
    // 响应丢失"先验证再提交"门禁：验证进行中/已验证未确认时，禁止绕过横幅直接重发
    const atomicVerifyGate = draftVerifyStateRef.current;
    if (atomicVerifyGate && atomicVerifyGate.flow === 'atomic' && (atomicVerifyGate.phase === 'verifying' || atomicVerifyGate.phase === 'verified')) {
      setSwitchModalError(
        atomicVerifyGate.phase === 'verifying'
          ? '正在验证上次保存的服务端结果，请稍候，勿重复提交。'
          : '上次保存结果已验证生效。请点击确认横幅中的「确认并继续保存」按钮提交：内容未变将复用原幂等键，内容已变更将使用新幂等键。'
      );
      return;
    }
    setSwitchModalSaving(true);
    setSwitchModalError(null);
    const wfIdAtSave = selectedWfId;
    let atomicDraftSave = false;
    try {
      const saveMapping = mappingDirtyRef.current;
      const saveRules = rulesDirtyRef.current;
      if (saveMapping && saveRules) {
        atomicDraftSave = true;
        const mapRevAtSave = mappingEditRevRef.current;
        const ruleRevAtSave = rulesEditRevRef.current;
        const atomicBody: DraftsSaveRequest = {
          mapping: {
            workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
            formId: selectedWorkflow?.formId || '',
            isBill: selectedWorkflow?.isBill || '',
            formKind,
            entries: mappingRows,
            remarkFieldId,
            expectedRevision: buildExpectedRevision('mapping', baseMappingRevisionRef.current),
            baseEntries: baseMappingRowsRef.current,
            baseRemarkFieldId: baseRemarkFieldIdRef.current,
            baseFormKind: baseMappingFormKindRef.current,
          },
          rules: {
            formKind,
            rules,
            expectedRevision: buildExpectedRevision('rules', baseRulesRevisionRef.current),
            baseRules: baseRulesRef.current,
            baseFormKind: baseRulesFormKindRef.current,
          },
        };
        // 幂等键生命周期：内容未变（指纹一致）重试复用原键；内容已变且上次响应未验证 → 先验证旧请求；否则换新键
        let saveKey = atomicDraftKeyRef.current;
        const atomicFp = draftsBusinessFingerprint(atomicBody);
        if (saveKey && atomicDraftFingerprintRef.current === atomicFp) {
          // 内容未变：复用原幂等键，后端按键重放首次结果，不产生重复 revision/审计
        } else if (saveKey && atomicDraftPendingRef.current) {
          // 内容已变但上次响应丢失未验证：先只读验证旧请求落库结果，阻止本次提交，避免双重保存
          await verifyLostDraftsSave('atomic', wfIdAtSave, saveKey);
          return;
        } else {
          saveKey = newIdempotencyKey();
          atomicDraftKeyRef.current = saveKey;
          atomicDraftFingerprintRef.current = atomicFp;
        }
        atomicDraftPendingRef.current = atomicBody;
        const atomicRes = await apiRequest<{ revision?: E9WorkflowConfigRevision }>(
          `/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/drafts`,
          {
            method: 'POST',
            headers: { 'Idempotency-Key': saveKey },
            body: atomicBody,
          }
        );
        atomicDraftKeyRef.current = null;
        atomicDraftFingerprintRef.current = null;
        atomicDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        if (atomicRes.revision) {
          setBaselineSnapshot({
            revision: atomicRes.revision,
            mappingEntries: mappingRows,
            remarkFieldId,
            formKind,
            rules,
          });
        }
        const mapOk = clearMappingDirtyIfUnchanged(wfIdAtSave, mapRevAtSave);
        const ruleOk = clearRulesDirtyIfUnchanged(wfIdAtSave, ruleRevAtSave);
        if (!mapOk || !ruleOk) {
          setSwitchModalError('保存期间产生了新的修改，已中止切换以保留最新编辑，请再次点击「保存并继续」。');
          return;
        }
      } else if (saveMapping) {
        const revAtSave = mappingEditRevRef.current;
        const mapRes = await apiRequest<{ revision?: E9WorkflowConfigRevision }>(
          `/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/field-mapping`,
          {
            method: 'POST',
            body: {
              workflowName: selectedWorkflow?.workflowName || wfIdAtSave,
              formId: selectedWorkflow?.formId || '',
              isBill: selectedWorkflow?.isBill || '',
              formKind,
              entries: mappingRows,
              remarkFieldId,
              expectedRevision: buildExpectedRevision('mapping', baseMappingRevisionRef.current),
              baseEntries: baseMappingRowsRef.current,
              baseRemarkFieldId: baseRemarkFieldIdRef.current,
              baseFormKind: baseMappingFormKindRef.current,
            },
          }
        );
        if (mapRes.revision) {
          updateMappingBaseline(mapRes.revision, mappingRows, remarkFieldId, formKind);
        }
        const ok = clearMappingDirtyIfUnchanged(wfIdAtSave, revAtSave);
        if (!ok) {
          setSwitchModalError('保存字段映射期间产生了新的修改，已中止切换以保留最新编辑，请再次点击「保存并继续」。');
          return;
        }
      } else if (saveRules) {
        const revAtSave = rulesEditRevRef.current;
        const ruleRes = await apiRequest<{ revision?: E9WorkflowConfigRevision }>(
          `/e9-workbench/workflows/${encodeURIComponent(wfIdAtSave)}/rules`,
          {
            method: 'POST',
            body: {
              formKind,
              rules,
              expectedRevision: buildExpectedRevision('rules', baseRulesRevisionRef.current),
              baseRules: baseRulesRef.current,
              baseFormKind: baseRulesFormKindRef.current,
            },
          }
        );
        if (ruleRes.revision) {
          updateRulesBaseline(ruleRes.revision, rules, formKind);
        }
        const ok = clearRulesDirtyIfUnchanged(wfIdAtSave, revAtSave);
        if (!ok) {
          setSwitchModalError('保存业务规则期间产生了新的修改，已中止切换以保留最新编辑，请再次点击「保存并继续」。');
          return;
        }
      }
      await loadAll();
      const actionToRun = pendingSwitchAction;
      setPendingSwitchAction(null);
      executePendingSwitch(actionToRun);
      showNotice('success', '已保存当前流程草稿并完成切换');
    } catch (err) {
      // 幂等键冲突（409 + E9_IDEMPOTENCY_CONFLICT）：键对应内容不一致，必须独立报错，严禁误报为"其他窗口修改"
      if (err instanceof ApiRequestError && err.status === 409 && String(err.payload?.code || '') === 'E9_IDEMPOTENCY_CONFLICT') {
        atomicDraftKeyRef.current = null;
        atomicDraftFingerprintRef.current = null;
        atomicDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        setSwitchModalError('幂等键校验失败：本次提交内容与该幂等键首次请求的业务内容不一致，已重置幂等键，请重试保存。');
        return;
      }
      // 响应丢失（网络层错误而非 ApiRequestError）：联合保存已发出——保留全部幂等记录并提示用户重试。
      // 此处不自动验证：重试决策交回保存函数入口的幂等键生命周期——
      // 内容未变 → 复用原键直接重发（服务端按键重放首次结果）；内容已变 → 先验证再提交。
      if (atomicDraftSave && !(err instanceof ApiRequestError)) {
        setSwitchModalError('本次保存的网络响应丢失（请求可能已到达服务端）。请再次点击「保存并继续」：内容未变将复用原幂等键重放服务端保存结果；内容已变更将先验证服务端保存结果再重新提交。');
        return;
      }
      // On 409/428 conflict, HALT pending navigation and keep local edits intact!
      if (openConflictFromError(err, mappingDirtyRef.current ? 'mapping' : 'rules', wfIdAtSave, atomicDraftSave ? 'both' : undefined)) {
        atomicDraftKeyRef.current = null;
        atomicDraftFingerprintRef.current = null;
        atomicDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        setSwitchModalError('当前流程已被其他窗口修改，已暂停切换并保留您的编辑，请先在冲突窗口中处理。');
        return;
      }
      setSwitchModalError(err instanceof Error ? err.message : '保存草稿失败，请重试或取消切换');
    } finally {
      setSwitchModalSaving(false);
    }
  };

  const handleDiscardConflictAndReload = async () => {
    if (!conflictState) return;
    atomicDraftKeyRef.current = null;
    mergeDraftKeyRef.current = null;
    atomicDraftFingerprintRef.current = null;
    atomicDraftPendingRef.current = null;
    mergeDraftFingerprintRef.current = null;
    mergeDraftPendingRef.current = null;
    applyDraftVerifyState(null);
    const wfId = conflictState.workflowId;
    setConflictState(null);
    setPendingSwitchAction(null);
    setSwitchModalError(null);
    clearMappingDirty();
    clearRulesDirty();
    setRemoteChangedWhileDirty(false);
    await loadWorkflowDetail(wfId, {
      forceHydrateMapping: true,
      forceHydrateRules: true,
      skipConfirmOnRemoteChange: true,
    });
    setVersionNeedsConfirmation(false);
    setLastReloadChanges([]);
    showNotice('success', '已放弃本地未保存修改并加载最新服务端配置');
  };

  const handleConfirmReapplyMerge = async () => {
    if (!conflictState || !conflictState.currentRevision) return;
    // 响应丢失"先验证再提交"门禁：验证进行中/已验证未确认时，禁止绕过横幅直接重发
    const mergeVerifyGate = draftVerifyStateRef.current;
    if (mergeVerifyGate && mergeVerifyGate.flow === 'merge' && (mergeVerifyGate.phase === 'verifying' || mergeVerifyGate.phase === 'verified')) {
      setConflictState((prev) =>
        prev
          ? {
              ...prev,
              error:
                mergeVerifyGate.phase === 'verifying'
                  ? '正在验证上次保存的服务端结果，请稍候，勿重复提交。'
                  : '上次保存结果已验证生效。请点击确认横幅中的「确认并保存」按钮提交：内容未变将复用原幂等键，内容已变更将使用新幂等键。',
            }
          : prev
      );
      return;
    }
    const unresolved = getUnresolvedMergeConflictRows(conflictState.mergeRows, conflictState.mergeChoices);
    if (unresolved.length > 0) {
      setConflictState((prev) =>
        prev
          ? {
              ...prev,
              showMergePanel: true,
              error: `还有 ${unresolved.length} 项冲突尚未选择，请先逐项明确选择「保留我的」或「采用最新」后再保存。`,
            }
          : null
      );
      return;
    }
    setConflictState((prev) => (prev ? { ...prev, reapplying: true, error: null } : null));
    const wfId = conflictState.workflowId;
    try {
      if (conflictState.saveScope !== 'both' && conflictState.scope === 'rules' && conflictState.currentRules) {
        const analysis = analyzeRuleMerge(baseRulesRef.current, rules, conflictState.currentRules);
        const mergedRules = analysis.buildMergedRules(conflictState.mergeChoices);
        const res = await apiRequest<{ revision?: E9WorkflowConfigRevision; version?: string }>(
          `/e9-workbench/workflows/${encodeURIComponent(wfId)}/rules`,
          {
            method: 'POST',
            body: {
              formKind: conflictState.currentFormKind || formKind,
              rules: mergedRules,
              expectedRevision: buildExpectedRevision('rules', conflictState.currentRevision),
              baseRules: conflictState.currentRules,
              baseFormKind: conflictState.currentFormKind || formKind,
            },
          }
        );
        setRules(mergedRules);
        clearRulesDirty();
        const { otherScopeChangedRemotely } = updateRulesBaseline(
          res.revision || conflictState.currentRevision,
          mergedRules,
          conflictState.currentFormKind || formKind
        );
        const mappingStillDirty = mappingDirtyRef.current;
        if (!otherScopeChangedRemotely && !mappingStillDirty) {
          setRemoteChangedWhileDirty(false);
          setVersionNeedsConfirmation(false);
          setLastReloadChanges([]);
        }
        setConflictState(null);
        setPendingSwitchAction(null);
        await loadAll();
        await loadWorkflowDetail(wfId, { skipConfirmOnRemoteChange: !otherScopeChangedRemotely });
        showNotice(
          mappingStillDirty ? 'warning' : 'success',
          mappingStillDirty
            ? `已按您的合并选择保存规则草稿${res.version ? `（${res.version}）` : ''}；字段映射仍有未保存修改，请核对后继续保存`
            : `已按您的合并选择保存规则草稿${res.version ? `（${res.version}）` : ''}，请重新运行验收`
        );
        return;
      }

      if (conflictState.saveScope !== 'both' && conflictState.scope === 'mapping' && conflictState.currentMapping) {
        const analysis = analyzeMappingMerge(
          baseMappingRowsRef.current,
          baseRemarkFieldIdRef.current,
          mappingRows,
          remarkFieldId,
          conflictState.currentMapping,
          conflictState.currentRemarkFieldId || 'remark'
        );
        const merged = analysis.buildMergedMapping(conflictState.mergeChoices);
        const res = await apiRequest<{ revision?: E9WorkflowConfigRevision; version?: string }>(
          `/e9-workbench/workflows/${encodeURIComponent(wfId)}/field-mapping`,
          {
            method: 'POST',
            body: {
              workflowName: selectedWorkflow?.workflowName || wfId,
              formId: selectedWorkflow?.formId || '',
              isBill: selectedWorkflow?.isBill || '',
              formKind: conflictState.currentFormKind || formKind,
              entries: merged.entries,
              remarkFieldId: merged.remarkFieldId,
              expectedRevision: buildExpectedRevision('mapping', conflictState.currentRevision),
              baseEntries: conflictState.currentMapping,
              baseRemarkFieldId: conflictState.currentRemarkFieldId || 'remark',
              baseFormKind: conflictState.currentFormKind || formKind,
            },
          }
        );
        setMappingRows(merged.entries);
        setRemarkFieldId(merged.remarkFieldId);
        clearMappingDirty();
        const { otherScopeChangedRemotely } = updateMappingBaseline(
          res.revision || conflictState.currentRevision,
          merged.entries,
          merged.remarkFieldId,
          conflictState.currentFormKind || formKind
        );
        const rulesStillDirty = rulesDirtyRef.current;
        if (!otherScopeChangedRemotely && !rulesStillDirty) {
          setRemoteChangedWhileDirty(false);
          setVersionNeedsConfirmation(false);
          setLastReloadChanges([]);
        }
        setConflictState(null);
        setPendingSwitchAction(null);
        await loadAll();
        await loadWorkflowDetail(wfId, { skipConfirmOnRemoteChange: !otherScopeChangedRemotely });
        showNotice(
          rulesStillDirty ? 'warning' : 'success',
          rulesStillDirty
            ? `已按您的合并选择保存字段映射草稿${res.version ? `（${res.version}）` : ''}；业务规则仍有未保存修改，请核对后继续保存`
            : `已按您的合并选择保存字段映射草稿${res.version ? `（${res.version}）` : ''}，请重新运行验收`
        );
        return;
      }

      if ((conflictState.saveScope === 'both' || conflictState.scope === 'both') && conflictState.currentRevision && conflictState.currentMapping) {
        const mappingAnalysis = analyzeMappingMerge(
          baseMappingRowsRef.current,
          baseRemarkFieldIdRef.current,
          mappingRows,
          remarkFieldId,
          conflictState.currentMapping,
          conflictState.currentRemarkFieldId || 'remark'
        );
        const rulesAnalysis = conflictState.currentRules
          ? analyzeRuleMerge(baseRulesRef.current, rules, conflictState.currentRules)
          : null;
        const mergedMapping = mappingAnalysis.buildMergedMapping(conflictState.mergeChoices);
        const mergedRules = rulesAnalysis ? rulesAnalysis.buildMergedRules(conflictState.mergeChoices) : rules;
        const currentFormKind = conflictState.currentFormKind || formKind;
        const mergeBody: DraftsSaveRequest = {
          mapping: {
            workflowName: selectedWorkflow?.workflowName || wfId,
            formId: selectedWorkflow?.formId || '',
            isBill: selectedWorkflow?.isBill || '',
            formKind: currentFormKind,
            entries: mergedMapping.entries,
            remarkFieldId: mergedMapping.remarkFieldId,
            expectedRevision: buildExpectedRevision('mapping', conflictState.currentRevision),
            baseEntries: conflictState.currentMapping,
            baseRemarkFieldId: conflictState.currentRemarkFieldId || 'remark',
            baseFormKind: currentFormKind,
          },
          rules: {
            formKind: currentFormKind,
            rules: mergedRules,
            expectedRevision: buildExpectedRevision('rules', conflictState.currentRevision),
            baseRules: conflictState.currentRules,
            baseFormKind: currentFormKind,
          },
        };
        // 幂等键生命周期：与原子联合保存完全一致（内容未变复用原键 / 未验证先验证 / 否则换新键）
        let mergeSaveKey = mergeDraftKeyRef.current;
        const mergeFp = draftsBusinessFingerprint(mergeBody);
        if (mergeSaveKey && mergeDraftFingerprintRef.current === mergeFp) {
          // 内容未变：复用原幂等键，后端按键重放首次结果，不产生重复 revision/审计
        } else if (mergeSaveKey && mergeDraftPendingRef.current) {
          // 内容已变但上次响应丢失未验证：先只读验证旧请求落库结果，阻止本次提交
          setConflictState((prev) => (prev ? { ...prev, reapplying: false } : prev));
          await verifyLostDraftsSave('merge', wfId, mergeSaveKey);
          return;
        } else {
          mergeSaveKey = newIdempotencyKey();
          mergeDraftKeyRef.current = mergeSaveKey;
          mergeDraftFingerprintRef.current = mergeFp;
        }
        mergeDraftPendingRef.current = mergeBody;
        const res = await apiRequest<{
          revision?: E9WorkflowConfigRevision;
          version?: string;
          mapping?: { version?: string };
          rules?: { version?: string };
        }>(`/e9-workbench/workflows/${encodeURIComponent(wfId)}/drafts`, {
          method: 'POST',
          headers: { 'Idempotency-Key': mergeSaveKey },
          body: mergeBody,
        });
        mergeDraftKeyRef.current = null;
        mergeDraftFingerprintRef.current = null;
        mergeDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        setMappingRows(mergedMapping.entries);
        setRemarkFieldId(mergedMapping.remarkFieldId);
        setRules(mergedRules);
        clearMappingDirty();
        clearRulesDirty();
        const nextRevision = res.revision || conflictState.currentRevision;
        updateMappingBaseline(nextRevision, mergedMapping.entries, mergedMapping.remarkFieldId, currentFormKind);
        updateRulesBaseline(nextRevision, mergedRules, currentFormKind);
        setRemoteChangedWhileDirty(false);
        setVersionNeedsConfirmation(false);
        setLastReloadChanges([]);
        setConflictState(null);
        setPendingSwitchAction(null);
        await loadAll();
        await loadWorkflowDetail(wfId, { skipConfirmOnRemoteChange: true });
        showNotice('success', `已按您的合并选择整体保存字段映射与业务规则草稿${res.version ? `（${res.version}）` : ''}，请重新运行验收`);
        return;
      }

      // Freeze conflict or template conflict: reload latest for explicit review
      await handleDiscardConflictAndReload();
    } catch (err) {
      // 幂等键冲突（409 + E9_IDEMPOTENCY_CONFLICT）：必须独立报错，严禁误报为"其他窗口修改"
      if (err instanceof ApiRequestError && err.status === 409 && String(err.payload?.code || '') === 'E9_IDEMPOTENCY_CONFLICT') {
        mergeDraftKeyRef.current = null;
        mergeDraftFingerprintRef.current = null;
        mergeDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        setConflictState((prev) =>
          prev
            ? { ...prev, reapplying: false, error: '幂等键校验失败：本次提交内容与该幂等键首次请求的业务内容不一致，已重置幂等键，请重试保存。' }
            : prev
        );
        return;
      }
      // 响应丢失（网络层错误而非 ApiRequestError）：联合合并保存已发出——保留全部幂等记录并提示用户重试。
      // 此处不自动验证：重试决策交回保存函数入口的幂等键生命周期——
      // 内容未变 → 复用原键直接重发（服务端按键重放首次结果）；内容已变 → 先验证再提交。
      if (!(err instanceof ApiRequestError) && mergeDraftPendingRef.current && mergeDraftKeyRef.current) {
        setConflictState((prev) =>
          prev
            ? {
                ...prev,
                reapplying: false,
                error: '本次合并保存的网络响应丢失（请求可能已到达服务端）。请再次点击「确认合并并保存」：内容未变将复用原幂等键重放服务端保存结果；内容已变更将先验证服务端保存结果再重新提交。',
              }
            : prev
        );
        return;
      }
      if (openConflictFromError(err, conflictState.scope, wfId, conflictState.saveScope)) {
        mergeDraftKeyRef.current = null;
        mergeDraftFingerprintRef.current = null;
        mergeDraftPendingRef.current = null;
        applyDraftVerifyState(null);
        showNotice('warning', '合并保存期间又检测到新的版本更新，已为您刷新最新差异，请再次确认。');
        return;
      }
      setConflictState((prev) =>
        prev ? { ...prev, reapplying: false, error: err instanceof Error ? err.message : String(err) } : null
      );
    }
  };

  const handleRecheckStaleWorkflow = useCallback(async (recheckWfId: string) => {
    const targetName = inventory.find((w) => w.workflowId === recheckWfId)?.workflowName || recheckWfId;
    if (mappingDirtyRef.current || rulesDirtyRef.current) {
      requestSwitch({
        targetWfId: recheckWfId,
        targetTab: 'rules',
        label: `切换到流程「${targetName}」并重新验收`,
      });
      return;
    }
    setTab('rules');
    // Immediately revoke ready-to-freeze status on the UI while fetching authoritative state
    setVersionNeedsConfirmation(true);
    setValidationStale(true);
    if (recheckWfId !== selectedWfIdRef.current) {
      setSelectedWfId(recheckWfId);
      // After switching, still pull latest detail in effect; show guidance banner
      return;
    }
    // Same-workflow recheck: ALWAYS force fresh /detail reload (fixes P1-02 root cause!)
    await loadWorkflowDetail(recheckWfId, {
      forceHydrateMapping: true,
      forceHydrateRules: true,
      forceRequireConfirmationOnChange: true,
    });
    showNotice('warning', `已重新加载流程「${targetName}」最新配置，请核对变更后点击「确认当前最新配置」并重新验收。`);
  }, [inventory, loadWorkflowDetail, requestSwitch]);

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
  const selectedInStaleBatch = useMemo(
    () =>
      Boolean(
        selectedWfId &&
          batches.some(
            (b) =>
              b.status === 'frozen' &&
              (b.isStale || Boolean(staleBatchErrors[b.id])) &&
              b.targetWorkflowIds.includes(selectedWfId)
          )
      ),
    [batches, selectedWfId, staleBatchErrors]
  );
  const validationMeta = useMemo(
    () =>
      deriveE9ValidationState({
        hasWorkflow: Boolean(selectedWfId),
        dirty: hasUnsavedChanges,
        validating: busy === 'run-validation',
        latestValidation,
        validationStale,
        versionNeedsConfirmation,
        inStaleBatch: selectedInStaleBatch,
        currentRevisionToken: baseRevision?.revisionToken || wfDetail?.revision?.revisionToken || null,
        loadFailed: detailLoadFailed,
      }),
    [
      baseRevision?.revisionToken,
      busy,
      detailLoadFailed,
      hasUnsavedChanges,
      latestValidation,
      selectedInStaleBatch,
      selectedWfId,
      validationStale,
      versionNeedsConfirmation,
      wfDetail?.revision?.revisionToken,
    ]
  );
  const freezeBlockedByConfirmation =
    (versionNeedsConfirmation || detailLoadFailed) && effectiveBatchIds.includes(selectedWfId);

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

        {remoteChangedWhileDirty && hasUnsavedChanges && (
          <div
            data-testid="e9-remote-changed-dirty-banner"
            className="px-3 py-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] text-xs flex flex-wrap items-center justify-between gap-2"
          >
            <span>检测到其他窗口已保存新版本配置。您的本地未保存修改已完整保留；保存时系统将展示差异供您核对合并。</span>
            <button
              type="button"
              onClick={() => void loadWorkflowDetail(selectedWfId)}
              className="underline font-semibold shrink-0 cursor-pointer"
            >
              重新检查最新版本
            </button>
          </div>
        )}

        {versionNeedsConfirmation && !hasUnsavedChanges && (
          <div
            data-testid="e9-version-changed-banner"
            className="px-3 py-2.5 rounded-lg border border-[#F59E0B] bg-[#FFFBEB] text-[#92400E] text-xs space-y-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="inline-flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                检测到最新配置版本，已暂停冻结；请核对以下变更后确认
              </strong>
              <button
                type="button"
                data-testid="e9-confirm-latest-config-btn"
                onClick={() => {
                  setVersionNeedsConfirmation(false);
                  setLastReloadChanges([]);
                  showNotice('success', '已确认当前最新配置。如验收状态已失效，请重新运行验收后再冻结。');
                }}
                className="px-2.5 py-1 rounded bg-[#B45309] text-white font-medium hover:bg-[#92400E] cursor-pointer"
              >
                确认当前最新配置
              </button>
            </div>
            {lastReloadChanges.length > 0 && (
              <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                {lastReloadChanges.slice(0, 6).map((ch) => (
                  <li key={ch.key}>
                    <strong>{ch.label}</strong>：{formatConflictValue(ch.key, ch.oldValue)} → {formatConflictValue(ch.key, ch.currentValue)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {detailLoadFailed && (
          <div
            data-testid="e9-detail-load-failed-banner"
            className="px-3 py-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] text-xs flex items-center justify-between gap-2"
          >
            <span>未能拉取最新配置或验收状态，已暂停冻结操作。</span>
            <button
              type="button"
              onClick={() => void loadWorkflowDetail(selectedWfId)}
              className="underline font-semibold shrink-0 cursor-pointer"
            >
              重试加载
            </button>
          </div>
        )}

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
                {omittedMappings.length > 0 && (
                  <select
                    aria-label="补回单个映射"
                    className={selectCls}
                    disabled={busy !== null || isDetailSwitching}
                    value=""
                    onChange={(e) => {
                      const candidate = omittedMappings.find(row => row.semanticKey === e.target.value);
                      if (!candidate) return;
                      setMappingRows([...mappingRows, { ...candidate, physicalFieldId: '' }]);
                      markMappingDirty();
                      showNotice('warning', '已补回「' + candidate.semanticLabel + '」，请选择对应字段并核对单位后保存');
                    }}
                  >
                    <option value="">补回单个映射</option>
                    {omittedMappings.map(row => (
                      <option key={row.semanticKey} value={row.semanticKey}>{row.semanticLabel}</option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={busy !== null || isDetailSwitching}
                  onClick={() => {
                    const candidates = wfDetail?.fieldCandidates?.candidates || [];
                    const missing = candidates.filter(c => c.physicalFieldId &&
                      !mappingRows.some(row => row.semanticKey === c.semanticKey && row.physicalFieldId.trim()));
                    if (!missing.length) {
                      showNotice('warning', '没有可自动补齐的映射，已保留当前配置');
                      return;
                    }
                    const next = [...mappingRows];
                    for (const candidate of missing) {
                      const index = next.findIndex(row => row.semanticKey === candidate.semanticKey);
                      if (index < 0) next.push(candidate);
                      else next[index] = {
                        ...next[index], physicalFieldId: candidate.physicalFieldId,
                        source: candidate.source, tableMark: candidate.tableMark,
                      };
                    }
                    setMappingRows(next);
                    markMappingDirty();
                    showNotice('success', '已补齐：' + missing.map(c => c.semanticLabel).join('、') + '。请核对字段和金额单位后保存');
                  }}
                  className={btnSecondary}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  智能推荐映射（仅补齐缺失项）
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

          {canManage && wfDetail?.mappingProof?.roles.length && wfDetail.revision && loadedDetailWfId === selectedWfId ? (
            <E9MappingProof
              key={selectedWfId + ':' + wfDetail.revision.revisionToken + ':' + hasUnsavedChanges}
              workflowId={selectedWfId}
              revisionToken={wfDetail.revision.revisionToken}
              status={wfDetail.mappingProof}
              disabled={hasUnsavedChanges || isDetailSwitching || busy !== null || versionNeedsConfirmation}
              refresh={async () => {
                if (selectedWfIdRef.current === selectedWfId) await loadWorkflowDetail(selectedWfId);
              }}
            />
          ) : null}

          {/* Release Quality Gate Card */}
          <div data-testid="e9-release-gate-card">
          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[#0D306F]">发布前业务验收门禁（服务端强校验 · 刷新不丢失）</span>
                  <span
                    data-testid="e9-version-status-badge"
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                      validationMeta.tone === 'emerald'
                        ? 'bg-[#ECFDF5] text-[#065F46] border-[#A7F3D0]'
                        : validationMeta.tone === 'amber'
                          ? 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]'
                          : validationMeta.tone === 'blue'
                            ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]'
                            : validationMeta.tone === 'rose'
                              ? 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]'
                              : 'bg-[#F8FAFC] text-[#475569] border-[#CBD5E1]'
                    }`}
                  >
                    {validationMeta.label}
                  </span>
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

              {freezeBlockedByConfirmation && !freezeBlockedByUnsaved && (
                <div className="rounded border border-[#F59E0B] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E] flex items-center justify-between gap-2">
                  <span>{detailLoadFailed ? '最新配置加载失败，已暂停冻结。' : '当前流程有新的配置变更尚未确认，已暂停冻结。'}</span>
                  <button type="button" onClick={() => setTab('rules')} className="underline font-semibold cursor-pointer">
                    前往查看并确认
                  </button>
                </div>
              )}

              {freezeConfirmError && (
                <div className="rounded border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                  {freezeConfirmError}
                </div>
              )}

              <button
                type="button"
                data-testid="e9-freeze-batch-btn"
                onClick={() => void handleFreezeBatch()}
                disabled={busy !== null || freezeBlockedByUnsaved || freezeBlockedByConfirmation}
                className={btnPrimary}
              >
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
                                onClick={() => void handleRecheckStaleWorkflow(recheckWfId)}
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
                      {bt.frozenManifest.some((item) => item.configSummary) && (
                        <div
                          data-testid="e9-batch-snapshot-summary"
                          className="rounded bg-[#F8FAFC] border border-[#E2E8F0] px-2.5 py-2 space-y-1 text-[11px] text-[#334155]"
                        >
                          <div className="font-semibold text-[#0D306F]">不可变冻结配置摘要（按冻结时刻记录，不受后续草稿影响）</div>
                          {bt.frozenManifest.map((item) => (
                            <div key={item.workflowId} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                              <span className="font-medium text-[#0F2544]">{item.workflowName}（{item.processVersion}）</span>
                              {item.configSummary ? (
                                <>
                                  <span>
                                    审批阈值：{item.configSummary.approvalThresholdYuan !== null
                                      ? `${item.configSummary.approvalThresholdYuan.toLocaleString('zh-CN')} 元`
                                      : '未启用'}
                                  </span>
                                  <span>单位：{item.configSummary.amountUnit === 'wan' ? '万元' : item.configSummary.amountUnit === 'yuan' ? '元' : '未明确'}</span>
                                  <span>合同上限：{item.configSummary.contractCapEnabled ? '启用' : '未启用'}</span>
                                  <span>发票红线：{item.configSummary.invoiceCheckEnabled ? '启用' : '未启用'}</span>
                                  <span>验收：{item.configSummary.validationSummaryText}</span>
                                  <span>范围：{item.configSummary.grayScopeLabel}</span>
                                </>
                              ) : (
                                <span className="text-[#64748B]">历史批次（无结构化摘要）</span>
                              )}
                            </div>
                          ))}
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
            {draftVerifyState?.flow === 'atomic' && (
              <div
                data-testid="e9-atomic-verify-banner"
                data-phase={draftVerifyState.phase}
                className={
                  draftVerifyState.phase === 'error'
                    ? 'rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]'
                    : 'rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-xs text-[#1D4ED8]'
                }
              >
                <div className="leading-5">{draftVerifyState.message}</div>
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                  {(draftVerifyState.phase === 'verified' || draftVerifyState.phase === 'confirm') && (
                    <>
                      <button
                        type="button"
                        data-testid="e9-atomic-verify-confirm"
                        disabled={switchModalSaving}
                        onClick={() => {
                          applyDraftVerifyState(null);
                          void handleSaveAndContinueSwitch();
                        }}
                        className={btnPrimary}
                      >
                        确认并继续保存
                      </button>
                      <button
                        type="button"
                        data-testid="e9-atomic-verify-dismiss"
                        disabled={switchModalSaving}
                        onClick={() => applyDraftVerifyState(null)}
                        className={btnSecondary}
                      >
                        稍后处理
                      </button>
                    </>
                  )}
                  {draftVerifyState.phase === 'error' && (
                    <button
                      type="button"
                      data-testid="e9-atomic-verify-retry"
                      disabled={switchModalSaving}
                      onClick={() => {
                        // 只读重查：验证查询失败后仅重新 GET 结果，不直接重发业务内容
                        const key = atomicDraftKeyRef.current;
                        if (key && atomicDraftPendingRef.current) {
                          void verifyLostDraftsSave('atomic', selectedWfId || '', key);
                        } else {
                          void handleSaveAndContinueSwitch();
                        }
                      }}
                      className={btnPrimary}
                    >
                      重试验证
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="e9-switch-cancel"
                disabled={switchModalSaving}
                onClick={() => {
                  atomicDraftKeyRef.current = null;
                  atomicDraftFingerprintRef.current = null;
                  atomicDraftPendingRef.current = null;
                  applyDraftVerifyState(null);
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
                  atomicDraftKeyRef.current = null;
                  atomicDraftFingerprintRef.current = null;
                  atomicDraftPendingRef.current = null;
                  applyDraftVerifyState(null);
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
          data-testid="e9-version-conflict-modal"
        >
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#DCE5F2] bg-white p-5 shadow-xl space-y-4">
            <div className="space-y-1.5">
              <h5 className="text-[15px] font-semibold text-[#92400E] flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[#B45309]" />
                {conflictState.scope === 'freeze'
                  ? '冻结已阻止：流程配置或验收结果已变更'
                  : '保存已暂停：该流程配置已被其他窗口修改'}
              </h5>
              <p className="text-xs leading-5 text-[#465B78]">{conflictState.message}</p>
            </div>

            {conflictState.changedFields.length > 0 && (
              <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 space-y-1.5 text-xs text-[#92400E]">
                <div className="font-semibold">检测到的变更摘要</div>
                <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                  {conflictState.changedFields.map((ch) => (
                    <li key={ch.key}>
                      <strong>{ch.label}</strong>：{formatConflictValue(ch.key, ch.oldValue)} → {formatConflictValue(ch.key, ch.currentValue)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {conflictState.conflictWorkflows && conflictState.conflictWorkflows.length > 0 && (
              <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2 text-xs">
                <div className="font-semibold text-[#0D306F]">受影响的流程</div>
                {conflictState.conflictWorkflows.map((cw) => (
                  <div key={cw.workflowId} className="space-y-0.5 border-b last:border-b-0 border-[#E2E8F0] pb-1.5 last:pb-0">
                    <div className="font-medium text-[#0F2544]">{cw.workflowName}（#{cw.workflowId}）</div>
                    <div className="text-[11px] text-[#465B78]">{cw.reason}</div>
                    {cw.changedFields.map((f) => (
                      <div key={f.key} className="text-[11px] text-[#92400E]">
                        • {f.label}：{formatConflictValue(f.key, f.oldValue)} → {formatConflictValue(f.key, f.currentValue)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            {conflictState.showLatestPreview && (
              <div
                data-testid="e9-conflict-latest-preview"
                className="rounded-lg border border-[#C6D8EE] bg-[#F4F7FB] p-3 space-y-1.5 text-xs text-[#1E3A5F]"
              >
                <div className="font-semibold">当前服务端最新配置预览（不影响您保留的本地编辑）</div>
                {conflictState.currentRevision && (
                  <div className="text-[11px] text-[#465B78]">
                    当前规则版本：{conflictState.currentRevision.ruleVersion || '未创建'} · 当前映射版本：{conflictState.currentRevision.mappingVersion || '未创建'}
                  </div>
                )}
                {conflictState.currentRules && (
                  <div className="space-y-1 text-[11px]">
                    {conflictState.currentRules.map((r) => (
                      <div key={r.ruleCode} className="flex flex-wrap gap-2">
                        <span className="font-medium">{r.name}</span>
                        <span>{r.enabled ? '启用' : '停用'}</span>
                        {r.params?.threshold !== undefined && (
                          <span>阈值：{Number(r.params.threshold).toLocaleString('zh-CN')} 元</span>
                        )}
                        {r.policyRef && <span>依据：{r.policyRef}</span>}
                      </div>
                    ))}
                  </div>
                )}
                {conflictState.currentMapping && (
                  <div className="space-y-1 text-[11px]">
                    <div>审批意见字段：{conflictState.currentRemarkFieldId || 'remark'}</div>
                    {conflictState.currentMapping.map((e) => (
                      <div key={e.semanticKey}>
                        {e.semanticLabel}：{e.physicalFieldId || '未绑定'}（{e.unit === 'wan' ? '万元' : e.unit === 'yuan' ? '元' : '默认'}）
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {conflictState.showMergePanel && conflictState.mergeRows.length > 0 && (() => {
              const unresolvedRows = getUnresolvedMergeConflictRows(conflictState.mergeRows, conflictState.mergeChoices);
              return (
                <div
                  data-testid="e9-conflict-merge-panel"
                  className="rounded-lg border border-[#DCE5F2] bg-white p-3 space-y-2 text-xs"
                >
                  <div className="font-semibold text-[#0D306F]">
                    请逐项确认最终要保存的值
                    {conflictState.hasSameFieldConflict || conflictState.hasStructuralConflict
                      ? '（含同字段或结构冲突，默认不选中，请明确选择）'
                      : '（无同字段冲突，默认保留两边各自修改）'}
                  </div>
                  <div className="space-y-2">
                    {conflictState.mergeRows.map((row) => {
                      const isConflict = isConflictMergeRow(row);
                      const selectedChoice = conflictState.mergeChoices[row.id];
                      const needsPick = isConflict && selectedChoice !== 'local' && selectedChoice !== 'remote';
                      return (
                        <div
                          key={row.id}
                          className={`rounded border p-2 space-y-1 ${
                            isConflict
                              ? needsPick
                                ? 'border-[#D97706] bg-[#FFFBEB]'
                                : 'border-[#F59E0B] bg-[#FFFDF5]'
                              : 'border-[#E2E8F0] bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-[#0F2544]">{row.label}</span>
                            <div className="flex items-center gap-1.5">
                              {needsPick && (
                                <span
                                  data-testid={`e9-conflict-unselected-${row.id}`}
                                  className="text-[10px] px-1.5 py-0.5 rounded bg-[#FEF3C7] border border-[#F59E0B] text-[#92400E] font-medium"
                                >
                                  待选择
                                </span>
                              )}
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white border border-[#DCE5F2] text-[#465B78]">
                                {row.kind === 'remote_only'
                                  ? '仅另一窗口修改'
                                  : row.kind === 'local_only'
                                    ? '仅您修改'
                                    : row.kind === 'structural_conflict'
                                      ? '结构冲突'
                                      : '同字段冲突'}
                              </span>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-4 text-[11px]">
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="radio"
                                name={`merge-${row.id}`}
                                checked={selectedChoice === 'local'}
                                onChange={() =>
                                  setConflictState((prev) =>
                                    prev ? { ...prev, error: null, mergeChoices: { ...prev.mergeChoices, [row.id]: 'local' } } : null
                                  )
                                }
                              />
                              <span>保留我的：{formatConflictValue(row.fieldKey, row.localValue)}</span>
                            </label>
                            <label className="inline-flex items-center gap-1 cursor-pointer">
                              <input
                                type="radio"
                                name={`merge-${row.id}`}
                                checked={selectedChoice === 'remote'}
                                onChange={() =>
                                  setConflictState((prev) =>
                                    prev ? { ...prev, error: null, mergeChoices: { ...prev.mergeChoices, [row.id]: 'remote' } } : null
                                  )
                                }
                              />
                              <span>采用最新：{formatConflictValue(row.fieldKey, row.remoteValue)}</span>
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {unresolvedRows.length > 0 && (
                    <div
                      data-testid="e9-conflict-pending-hint"
                      className="rounded border border-[#F59E0B] bg-[#FFFBEB] px-2.5 py-1.5 text-[11px] text-[#92400E]"
                    >
                      还有 {unresolvedRows.length} 项冲突未选择，请逐项明确选择「保留我的」或「采用最新」后再提交合并。
                    </div>
                  )}
                </div>
              );
            })()}

            {conflictState.error && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {conflictState.error}
              </div>
            )}

            {draftVerifyState?.flow === 'merge' && (
              <div
                data-testid="e9-merge-verify-banner"
                data-phase={draftVerifyState.phase}
                className={
                  draftVerifyState.phase === 'error'
                    ? 'rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]'
                    : 'rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-xs text-[#1D4ED8]'
                }
              >
                <div className="leading-5">{draftVerifyState.message}</div>
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                  {(draftVerifyState.phase === 'verified' || draftVerifyState.phase === 'confirm') && (
                    <>
                      <button
                        type="button"
                        data-testid="e9-merge-verify-confirm"
                        disabled={Boolean(conflictState.reapplying)}
                        onClick={() => {
                          applyDraftVerifyState(null);
                          void handleConfirmReapplyMerge();
                        }}
                        className={btnPrimary}
                      >
                        确认并重新应用合并
                      </button>
                      <button
                        type="button"
                        data-testid="e9-merge-verify-dismiss"
                        disabled={Boolean(conflictState.reapplying)}
                        onClick={() => applyDraftVerifyState(null)}
                        className={btnSecondary}
                      >
                        稍后处理
                      </button>
                    </>
                  )}
                  {draftVerifyState.phase === 'error' && (
                    <button
                      type="button"
                      data-testid="e9-merge-verify-retry"
                      disabled={Boolean(conflictState.reapplying)}
                      onClick={() => {
                        // 只读重查：验证查询失败后仅重新 GET 结果，不直接重发业务内容
                        const key = mergeDraftKeyRef.current;
                        if (key && mergeDraftPendingRef.current) {
                          void verifyLostDraftsSave('merge', conflictState.workflowId, key);
                        } else {
                          void handleConfirmReapplyMerge();
                        }
                      }}
                      className={btnPrimary}
                    >
                      重试验证
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                data-testid="e9-conflict-view-latest"
                disabled={Boolean(conflictState.reapplying)}
                onClick={() =>
                  setConflictState((prev) => (prev ? { ...prev, showLatestPreview: !prev.showLatestPreview } : null))
                }
                className={btnSecondary}
              >
                {conflictState.showLatestPreview ? '收起最新配置' : '查看最新配置'}
              </button>
              <button
                type="button"
                data-testid="e9-conflict-return-edit"
                disabled={Boolean(conflictState.reapplying)}
                onClick={() => {
                  mergeDraftKeyRef.current = null;
                  mergeDraftFingerprintRef.current = null;
                  mergeDraftPendingRef.current = null;
                  applyDraftVerifyState(null);
                  setConflictState(null);
                }}
                className={btnSecondary}
              >
                返回当前编辑
              </button>
              <button
                type="button"
                data-testid="e9-conflict-discard-reload"
                disabled={Boolean(conflictState.reapplying)}
                onClick={() => void handleDiscardConflictAndReload()}
                className={btnDanger}
              >
                放弃我的修改并加载最新配置
              </button>
              {(conflictState.scope === 'rules' || conflictState.scope === 'mapping' || conflictState.scope === 'both') && conflictState.currentRevision && (
                conflictState.showMergePanel ? (
                  <button
                    type="button"
                    data-testid="e9-conflict-confirm-merge-save"
                    disabled={
                      Boolean(conflictState.reapplying) ||
                      getUnresolvedMergeConflictRows(conflictState.mergeRows, conflictState.mergeChoices).length > 0
                    }
                    onClick={() => void handleConfirmReapplyMerge()}
                    className={btnPrimary}
                  >
                    {conflictState.reapplying ? '正在保存合并结果...' : '确认合并并保存'}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="e9-conflict-reapply-merge"
                    disabled={Boolean(conflictState.reapplying)}
                    onClick={() =>
                      setConflictState((prev) => (prev ? { ...prev, showMergePanel: true } : null))
                    }
                    className={btnPrimary}
                  >
                    确认差异后重新应用我的修改
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {freezeConfirmItems && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0F2544]/50 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="e9-freeze-confirm-modal"
        >
          <div className="w-full max-w-2xl rounded-xl border border-[#DCE5F2] bg-white p-5 shadow-xl space-y-4">
            <div className="space-y-1">
              <h5 className="text-[15px] font-semibold text-[#0D306F]">请确认即将冻结的业务配置摘要</h5>
              <p className="text-xs text-[#465B78]">
                冻结将锁定以下经您确认的配置与验收结果。如确认期间其他窗口修改了任一流程，系统将自动阻止冻结。
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-[#F4F7FB] text-[#465B78] border-b border-[#DCE5F2]">
                    <th className="p-2">流程名称</th>
                    <th className="p-2">审批阈值</th>
                    <th className="p-2">金额单位</th>
                    <th className="p-2">合同上限</th>
                    <th className="p-2">发票红线</th>
                    <th className="p-2">验收结果</th>
                    <th className="p-2">发布范围</th>
                  </tr>
                </thead>
                <tbody>
                  {freezeConfirmItems.map((it) => (
                    <tr key={it.workflowId} className="border-b border-[#EEF2F6]">
                      <td className="p-2 font-medium text-[#0F2544]">{it.summary.workflowName}</td>
                      <td className="p-2 font-semibold text-[#0D306F]">
                        {it.summary.approvalThresholdYuan !== null
                          ? `${it.summary.approvalThresholdYuan.toLocaleString('zh-CN')} 元`
                          : '未启用'}
                      </td>
                      <td className="p-2">{it.summary.amountUnit === 'wan' ? '万元' : it.summary.amountUnit === 'yuan' ? '元' : '未明确'}</td>
                      <td className="p-2">{it.summary.contractCapEnabled ? '启用' : '未启用'}</td>
                      <td className="p-2">{it.summary.invoiceCheckEnabled ? '启用' : '未启用'}</td>
                      <td className="p-2 text-[#065F46]">{it.summary.validationSummaryText}</td>
                      <td className="p-2">{it.summary.grayScopeLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {freezeConfirmError && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {freezeConfirmError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={freezeConfirmBusy}
                onClick={() => setFreezeConfirmItems(null)}
                className={btnSecondary}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="e9-freeze-confirm-submit"
                disabled={freezeConfirmBusy}
                onClick={() => void handleConfirmFreezeSubmit()}
                className={btnPrimary}
              >
                {freezeConfirmBusy ? '正在冻结...' : '确认并冻结批次'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
